//! Tests for keying RDP certificate trust per host and port (#10137), the way
//! SSH's trust store keys its host keys.

use super::*;

const FP_A: &str = "sha256:AA:BB:CC";
const FP_B: &str = "sha256:11:22:33";

#[test]
fn the_default_port_keys_by_the_bare_host() {
    assert_eq!(trust_key("desk.example", DEFAULT_RDP_PORT), "desk.example");
    assert_eq!(trust_key("desk.example", 3389), "desk.example");
}

#[test]
fn a_non_default_port_keys_by_host_and_port_like_ssh() {
    // The SSH trust store writes `host:port` (see `HostKeyInfo::host_port`).
    assert_eq!(trust_key("desk.example", 3390), "desk.example:3390");
    assert_eq!(trust_key("10.0.0.5", 13389), "10.0.0.5:13389");
}

#[test]
fn the_port_comes_from_the_settings_or_defaults() {
    use serde_json::json;
    assert_eq!(settings_port(&json!({ "host": "h" })), DEFAULT_RDP_PORT);
    assert_eq!(settings_port(&json!({ "host": "h", "port": 3390 })), 3390);
    assert_eq!(settings_port(&json!({ "host": "h", "port": "3391" })), 3391);
    // An unusable port never invents one: the default, as the connect uses.
    assert_eq!(settings_port(&json!({ "port": "x" })), DEFAULT_RDP_PORT);
    assert_eq!(settings_port(&json!({ "port": 0 })), DEFAULT_RDP_PORT);
    assert_eq!(settings_port(&json!({ "port": 70000 })), DEFAULT_RDP_PORT);
}

#[test]
fn a_different_port_on_the_same_host_asks_again() {
    let store = RdpTrustStore::in_memory();
    store.remember(&trust_key("desk", 3389), FP_A);
    assert_eq!(
        store.lookup(&trust_key("desk", 3389), FP_A),
        TrustLookup::Trusted
    );
    // Another port is another server: first contact, not a changed key.
    assert_eq!(
        store.lookup(&trust_key("desk", 3390), FP_A),
        TrustLookup::Unknown
    );
    store.remember(&trust_key("desk", 3390), FP_B);
    assert_eq!(
        store.lookup(&trust_key("desk", 3390), FP_A),
        TrustLookup::Changed
    );
    assert_eq!(
        store.lookup(&trust_key("desk", 3389), FP_A),
        TrustLookup::Trusted
    );
}

#[test]
fn an_explicit_default_port_is_the_same_key_as_the_bare_host() {
    let store = RdpTrustStore::in_memory();
    store.remember("desk:3389", FP_A);
    assert_eq!(store.lookup("desk", FP_A), TrustLookup::Trusted);
    assert_eq!(
        store.entries().keys().collect::<Vec<_>>(),
        vec!["desk"],
        "one key per server"
    );
    assert!(store.forget_host("desk:3389"));
    assert_eq!(store.lookup("desk", FP_A), TrustLookup::Unknown);
}

#[test]
fn an_ipv6_address_is_never_cut_at_its_last_group() {
    // `2001:db8::3389` is an address, not `2001:db8:` on port 3389.
    assert_eq!(canonical_key("2001:db8::3389"), "2001:db8::3389");
    assert_eq!(canonical_key("desk:3389"), "desk");
    assert_eq!(canonical_key("desk:3390"), "desk:3390");
    assert_eq!(canonical_key("desk"), "desk");
}

/// A store written before #10137 keyed every certificate by the bare host
/// (some by `host:3389`). Its entries stay trusted on the default port, and
/// only there.
#[test]
fn an_old_file_migrates_and_stays_trusted_on_the_default_port() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().to_path_buf();
    std::fs::write(
        dir.join(FILE_NAME),
        serde_json::json!({
            "desk.example": [FP_A],
            "farm.example:3389": [FP_A],
            "farm.example": [FP_B],
        })
        .to_string(),
    )
    .unwrap();
    std::fs::write(
        dir.join(META_FILE_NAME),
        serde_json::json!({
            "farm.example:3389": { FP_A: { "subject": "CN=farm", "added_at": "2026-01-01T00:00:00Z" } }
        })
        .to_string(),
    )
    .unwrap();

    let store = RdpTrustStore::open(dir.clone());
    assert!(store.take_load_warnings().is_empty(), "a clean migration");
    assert_eq!(
        store.lookup(&trust_key("desk.example", 3389), FP_A),
        TrustLookup::Trusted
    );
    assert_eq!(
        store.lookup(&trust_key("desk.example", 3390), FP_A),
        TrustLookup::Unknown,
        "an old per-host entry no longer covers other ports"
    );
    // `host:3389` and `host` were one server: merged under the bare host.
    assert_eq!(
        store.entries().get("farm.example"),
        Some(&vec![FP_B.to_string(), FP_A.to_string()])
    );
    assert!(!store.entries().contains_key("farm.example:3389"));
    let certs = store.certs_for("farm.example");
    let farm_a = certs.iter().find(|c| c.fingerprint == FP_A).unwrap();
    assert_eq!(farm_a.subject.as_deref(), Some("CN=farm"));

    // The next write stores the migrated keys; a reopen reads them the same.
    store.remember(&trust_key("desk.example", 3390), FP_B);
    let trust: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(dir.join(FILE_NAME)).unwrap()).unwrap();
    assert_eq!(
        trust,
        serde_json::json!({
            "desk.example": [FP_A],
            "desk.example:3390": [FP_B],
            "farm.example": [FP_B, FP_A],
        })
    );
    let reopened = RdpTrustStore::open(dir);
    assert_eq!(reopened.lookup("desk.example", FP_A), TrustLookup::Trusted);
    assert_eq!(
        reopened.lookup("desk.example:3390", FP_B),
        TrustLookup::Trusted
    );
}
