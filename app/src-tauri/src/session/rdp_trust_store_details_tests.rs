//! Tests for the RDP trust store's certificate details (#8656).

use super::*;

const HOST: &str = "server.example:3389";
const FP_A: &str = "sha256:AA:BB:CC";
const FP_B: &str = "sha256:11:22:33";
const SUBJECT: &str = "CN=server.example";

fn fixed_now() -> String {
    "2026-12-25T10:00:00Z".to_string()
}

fn cert(fp: &str, subject: Option<&str>, added_at: Option<&str>) -> TrustedCert {
    TrustedCert {
        fingerprint: fp.into(),
        subject: subject.map(str::to_string),
        added_at: added_at.map(str::to_string),
    }
}

fn meta_on_disk(dir: &Path) -> serde_json::Value {
    serde_json::from_str(&std::fs::read_to_string(dir.join(META_FILE_NAME)).unwrap()).unwrap()
}

#[test]
fn trusting_a_certificate_records_its_subject_and_date() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().to_path_buf();
    {
        let store = RdpTrustStore::open(dir.clone()).with_clock(fixed_now);
        store.remember_cert(HOST, FP_A, Some(SUBJECT));
        store.remember(HOST, FP_B);
    }
    // The trust file keeps its old shape: host -> fingerprints only.
    let trust: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(dir.join(FILE_NAME)).unwrap()).unwrap();
    assert_eq!(trust, serde_json::json!({ HOST: [FP_A, FP_B] }));

    // A fresh instance reads the details back from the side file.
    let reopened = RdpTrustStore::open(dir);
    assert_eq!(
        reopened.certs_for(HOST),
        vec![
            cert(FP_A, Some(SUBJECT), Some("2026-12-25T10:00:00Z")),
            cert(FP_B, None, Some("2026-12-25T10:00:00Z")),
        ]
    );
}

#[test]
fn remembering_again_keeps_the_date_and_fills_a_missing_subject() {
    let store = RdpTrustStore::in_memory().with_clock(fixed_now);
    store.remember(HOST, FP_A);
    let store = store.with_clock(|| "2027-01-01T00:00:00Z".to_string());
    store.remember_cert(HOST, FP_A, Some(SUBJECT));
    // An empty subject never replaces or invents one.
    store.remember_cert(HOST, FP_A, Some(""));
    assert_eq!(
        store.certs_for(HOST),
        vec![cert(FP_A, Some(SUBJECT), Some("2026-12-25T10:00:00Z"))]
    );
}

#[test]
fn forgetting_a_certificate_drops_its_details() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().to_path_buf();
    let store = RdpTrustStore::open(dir.clone()).with_clock(fixed_now);
    store.remember_cert(HOST, FP_A, Some(SUBJECT));
    store.remember(HOST, FP_B);
    assert!(store.forget_fingerprint(HOST, FP_A));

    assert_eq!(
        meta_on_disk(&dir),
        serde_json::json!({ HOST: { FP_B: { "added_at": "2026-12-25T10:00:00Z" } } })
    );
    // Trusting the forgotten certificate again starts fresh, with today's date.
    let store = store.with_clock(|| "2027-01-01T00:00:00Z".to_string());
    store.remember(HOST, FP_A);
    assert_eq!(
        store.certs_for(HOST)[1],
        cert(FP_A, None, Some("2027-01-01T00:00:00Z"))
    );
}

#[test]
fn revoking_a_host_drops_all_its_details() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().to_path_buf();
    let store = RdpTrustStore::open(dir.clone()).with_clock(fixed_now);
    store.remember_cert(HOST, FP_A, Some(SUBJECT));
    store.remember(HOST, FP_B);
    store.remember("other:3389", FP_A);
    assert!(store.forget_host(HOST));

    assert_eq!(
        meta_on_disk(&dir),
        serde_json::json!({ "other:3389": { FP_A: { "added_at": "2026-12-25T10:00:00Z" } } })
    );
    assert!(store.certs_for(HOST).is_empty());
}

#[test]
fn an_in_memory_store_drops_details_on_forget_too() {
    let store = RdpTrustStore::in_memory().with_clock(fixed_now);
    store.remember_cert(HOST, FP_A, Some(SUBJECT));
    assert!(store.forget_host(HOST));
    let store = store.with_clock(|| "2027-01-01T00:00:00Z".to_string());
    store.remember(HOST, FP_A);
    assert_eq!(
        store.certs_for(HOST),
        vec![cert(FP_A, None, Some("2027-01-01T00:00:00Z"))]
    );
}

#[test]
fn a_store_without_details_loads_unchanged() {
    // A trust file written before #8656 has no details file beside it.
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().to_path_buf();
    std::fs::write(
        dir.join(FILE_NAME),
        serde_json::to_string(&serde_json::json!({ HOST: [FP_A] })).unwrap(),
    )
    .unwrap();
    let store = RdpTrustStore::open(dir);
    assert_eq!(store.lookup(HOST, FP_A), TrustLookup::Trusted);
    assert_eq!(store.certs_for(HOST), vec![cert(FP_A, None, None)]);
}

#[test]
fn an_unreadable_details_file_never_affects_trust() {
    for text in ["not json", "[1, 2]"] {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().to_path_buf();
        std::fs::write(
            dir.join(FILE_NAME),
            serde_json::to_string(&serde_json::json!({ HOST: [FP_A] })).unwrap(),
        )
        .unwrap();
        std::fs::write(dir.join(META_FILE_NAME), text).unwrap();
        let store = RdpTrustStore::open(dir);
        assert_eq!(store.lookup(HOST, FP_A), TrustLookup::Trusted, "{text}");
        assert_eq!(store.certs_for(HOST), vec![cert(FP_A, None, None)]);
    }
}

/// #10126: Undo of a forget on Settings ▸ Trusted hosts puts the exact
/// certificates back, with their subject and original trusted-on date.
#[test]
fn restore_certs_puts_forgotten_certificates_back_with_their_details() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().to_path_buf();
    let store = RdpTrustStore::open(dir.clone()).with_clock(fixed_now);
    store.remember_cert(HOST, FP_A, Some(SUBJECT));
    store.remember(HOST, FP_B);
    let before = store.certs_for(HOST);
    assert!(store.forget_host(HOST));
    assert_eq!(store.lookup(HOST, FP_A), TrustLookup::Unknown);

    let store = store.with_clock(|| "2027-01-02T00:00:00Z".to_string());
    assert!(store.restore_certs(HOST, &before));
    assert_eq!(store.certs_for(HOST), before);

    let reopened = RdpTrustStore::open(dir);
    assert_eq!(reopened.certs_for(HOST), before);
}

/// #10126: restoring adds only missing certificates and keeps the details of
/// one trusted already.
#[test]
fn restore_certs_adds_only_missing_certificates() {
    let store = RdpTrustStore::in_memory().with_clock(fixed_now);
    store.remember_cert(HOST, FP_A, Some(SUBJECT));
    store.remember(HOST, FP_B);
    assert!(store.forget_fingerprint(HOST, FP_B));

    assert!(store.restore_certs(HOST, &[cert(FP_B, None, None)]));
    assert_eq!(
        store.certs_for(HOST),
        vec![
            cert(FP_A, Some(SUBJECT), Some("2026-12-25T10:00:00Z")),
            cert(FP_B, None, None),
        ]
    );
    assert!(!store.restore_certs(HOST, &[cert(FP_A, Some("CN=other"), None)]));
    assert_eq!(
        store.certs_for(HOST)[0],
        cert(FP_A, Some(SUBJECT), Some("2026-12-25T10:00:00Z"))
    );
    assert!(!store.restore_certs(HOST, &[]));
}
