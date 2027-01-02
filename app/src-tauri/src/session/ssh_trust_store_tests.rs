//! Tests for the SSH trust store (#1959) and its key details (#6968).

use super::*;

const FP_A: &str = "SHA256:AABBCC";
const FP_B: &str = "SHA256:112233";

#[test]
fn unknown_host_prompts() {
    let store = SshTrustStore::in_memory();
    assert_eq!(store.lookup("host:22", FP_A), TrustLookup::Unknown);
}

/// Regression: a thread that panics while holding the
/// entries mutex poisons it, but the store must keep serving by recovering
/// the inner guard rather than panicking on every subsequent operation —
/// otherwise one localized panic cascades into a permanently unusable
/// host-key trust path.
#[test]
fn poisoned_lock_recovers_instead_of_cascading() {
    use std::sync::Arc;

    let store = Arc::new(SshTrustStore::in_memory());
    store.remember("host:22", FP_A);

    // Poison the entries mutex by panicking while its guard is held.
    let poisoner = Arc::clone(&store);
    let joined = std::thread::spawn(move || {
        let _guard = poisoner.entries.lock().unwrap();
        panic!("intentional panic while holding the entries lock");
    })
    .join();
    assert!(joined.is_err(), "poisoning thread should have panicked");
    assert!(
        store.entries.is_poisoned(),
        "entries mutex should now be poisoned"
    );

    // Every public operation must still work via the recovered guard.
    assert_eq!(store.lookup("host:22", FP_A), TrustLookup::Trusted);
    assert_eq!(store.lookup("host:22", FP_B), TrustLookup::Changed);
    store.remember("host:22", FP_B);
    assert_eq!(store.lookup("host:22", FP_B), TrustLookup::Trusted);
    assert_eq!(store.entries(), {
        let mut expected = BTreeMap::new();
        expected.insert(
            "host:22".to_string(),
            vec![FP_A.to_string(), FP_B.to_string()],
        );
        expected
    });
    assert!(store.forget_host("host:22"));
    assert_eq!(store.lookup("host:22", FP_A), TrustLookup::Unknown);
}

#[test]
fn remembered_fingerprint_is_trusted_silently() {
    let store = SshTrustStore::in_memory();
    store.remember("host:22", FP_A);
    assert_eq!(store.lookup("host:22", FP_A), TrustLookup::Trusted);
    // A different host is still unknown.
    assert_eq!(store.lookup("other:22", FP_A), TrustLookup::Unknown);
}

#[test]
fn changed_fingerprint_is_flagged_as_mitm() {
    let store = SshTrustStore::in_memory();
    store.remember("host:22", FP_A);
    // Same host, different key → the changed/MITM case, not "unknown".
    assert_eq!(store.lookup("host:22", FP_B), TrustLookup::Changed);
}

#[test]
fn remember_is_idempotent_and_allows_rotation() {
    let store = SshTrustStore::in_memory();
    store.remember("host:22", FP_A);
    store.remember("host:22", FP_A); // idempotent
    store.remember("host:22", FP_B); // rotation: both now trusted
    assert_eq!(store.lookup("host:22", FP_A), TrustLookup::Trusted);
    assert_eq!(store.lookup("host:22", FP_B), TrustLookup::Trusted);
}

#[test]
fn persists_and_reloads_across_instances() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().to_path_buf();
    {
        let store = SshTrustStore::open(dir.clone());
        store.remember("host:22", FP_A);
        assert_eq!(store.lookup("host:22", FP_A), TrustLookup::Trusted);
    }
    // A fresh instance over the same directory sees the remembered trust.
    let reopened = SshTrustStore::open(dir);
    assert_eq!(reopened.lookup("host:22", FP_A), TrustLookup::Trusted);
    assert_eq!(reopened.lookup("host:22", FP_B), TrustLookup::Changed);
}

/// The atomic write must leave only the store files behind — no leftover
/// temporary write artifacts in the config directory.
#[test]
fn persist_leaves_no_stray_files() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().to_path_buf();
    let store = SshTrustStore::open(dir.clone());
    store.remember("host:22", FP_A);
    store.remember("host:22", FP_B);

    let mut names: Vec<String> = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    // The store file, its format-version sidecar (#2745) and the key
    // details (#6968), nothing else.
    assert_eq!(
        names,
        vec![
            FILE_NAME.to_string(),
            format!("{FILE_NAME}.version"),
            META_FILE_NAME.to_string(),
        ],
        "atomic persist must leave only the store file and its sidecar, got {names:?}"
    );
}

#[test]
fn corrupt_file_starts_empty() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().to_path_buf();
    std::fs::write(dir.join(FILE_NAME), b"not json").unwrap();
    let store = SshTrustStore::open(dir);
    assert_eq!(store.lookup("host:22", FP_A), TrustLookup::Unknown);
}

#[test]
fn entries_returns_snapshot_of_all_hosts() {
    let store = SshTrustStore::in_memory();
    store.remember("a:22", FP_A);
    store.remember("a:22", FP_B);
    store.remember("b:22", FP_A);
    let entries = store.entries();
    assert_eq!(entries.len(), 2);
    assert_eq!(
        entries.get("a:22").unwrap(),
        &vec![FP_A.to_string(), FP_B.to_string()]
    );
    assert_eq!(entries.get("b:22").unwrap(), &vec![FP_A.to_string()]);
}

#[test]
fn fingerprints_for_returns_stored_keys_or_empty() {
    let store = SshTrustStore::in_memory();
    store.remember("a:22", FP_A);
    store.remember("a:22", FP_B);
    assert_eq!(
        store.fingerprints_for("a:22"),
        vec![FP_A.to_string(), FP_B.to_string()]
    );
    // A host with nothing remembered has no prior fingerprints.
    assert!(store.fingerprints_for("missing:22").is_empty());
}

#[test]
fn forget_fingerprint_removes_one_and_keeps_others() {
    let store = SshTrustStore::in_memory();
    store.remember("a:22", FP_A);
    store.remember("a:22", FP_B);
    assert!(store.forget_fingerprint("a:22", FP_A));
    // The revoked key is now the changed/MITM case; the sibling still trusts.
    assert_eq!(store.lookup("a:22", FP_A), TrustLookup::Changed);
    assert_eq!(store.lookup("a:22", FP_B), TrustLookup::Trusted);
}

#[test]
fn forgetting_last_fingerprint_drops_host_and_reprompts() {
    let store = SshTrustStore::in_memory();
    store.remember("a:22", FP_A);
    assert!(store.forget_fingerprint("a:22", FP_A));
    // Host is gone entirely: the next contact is first contact, not "changed".
    assert_eq!(store.lookup("a:22", FP_A), TrustLookup::Unknown);
    assert!(store.entries().is_empty());
}

#[test]
fn forget_fingerprint_returns_false_when_absent() {
    let store = SshTrustStore::in_memory();
    store.remember("a:22", FP_A);
    assert!(!store.forget_fingerprint("a:22", FP_B));
    assert!(!store.forget_fingerprint("missing:22", FP_A));
    // The untouched entry is still trusted.
    assert_eq!(store.lookup("a:22", FP_A), TrustLookup::Trusted);
}

#[test]
fn forget_host_removes_all_fingerprints() {
    let store = SshTrustStore::in_memory();
    store.remember("a:22", FP_A);
    store.remember("a:22", FP_B);
    assert!(store.forget_host("a:22"));
    assert_eq!(store.lookup("a:22", FP_A), TrustLookup::Unknown);
    // Idempotent: forgetting an already-forgotten host removes nothing.
    assert!(!store.forget_host("a:22"));
}

#[test]
fn revocations_persist_across_instances() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().to_path_buf();
    {
        let store = SshTrustStore::open(dir.clone());
        store.remember("a:22", FP_A);
        store.remember("a:22", FP_B);
        store.remember("b:22", FP_A);
        assert!(store.forget_fingerprint("a:22", FP_A));
        assert!(store.forget_host("b:22"));
    }
    // A fresh instance over the same directory sees the revocations.
    let reopened = SshTrustStore::open(dir);
    assert_eq!(reopened.lookup("a:22", FP_A), TrustLookup::Changed);
    assert_eq!(reopened.lookup("a:22", FP_B), TrustLookup::Trusted);
    assert_eq!(reopened.lookup("b:22", FP_A), TrustLookup::Unknown);
}

/// #4852: a bulk import adds a key only for a host with nothing remembered,
/// and never beside a different trusted key.
#[test]
fn remember_if_unknown_never_adds_beside_a_different_key() {
    let tmp = tempfile::tempdir().unwrap();
    let store = SshTrustStore::open(tmp.path().to_path_buf());
    assert_eq!(
        store.remember_if_unknown("a:22", FP_A, None),
        TrustLookup::Unknown
    );
    assert_eq!(store.lookup("a:22", FP_A), TrustLookup::Trusted);
    assert_eq!(
        store.remember_if_unknown("a:22", FP_A, None),
        TrustLookup::Trusted
    );
    assert_eq!(
        store.remember_if_unknown("a:22", FP_B, None),
        TrustLookup::Changed
    );
    assert_eq!(store.fingerprints_for("a:22"), vec![FP_A.to_string()]);
    // Persisted: a fresh instance sees the added key.
    let reopened = SshTrustStore::open(tmp.path().to_path_buf());
    assert_eq!(reopened.lookup("a:22", FP_A), TrustLookup::Trusted);
}

fn fixed_now() -> String {
    "2026-12-08T10:00:00Z".to_string()
}

/// #6968: a store written before key details existed loads unchanged —
/// same trust, keys without details — and stays byte-identical until a
/// decision changes it.
#[test]
fn a_store_without_details_loads_unchanged() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().to_path_buf();
    let legacy = "{\n  \"a:22\": [\n    \"SHA256:AABBCC\"\n  ]\n}";
    std::fs::write(dir.join(FILE_NAME), legacy).unwrap();

    let store = SshTrustStore::open(dir.clone());
    assert_eq!(store.lookup("a:22", FP_A), TrustLookup::Trusted);
    assert_eq!(
        store.keys_for("a:22"),
        vec![TrustedKey {
            fingerprint: FP_A.to_string(),
            key_type: None,
            added_at: None,
        }]
    );
    assert!(store.take_load_warnings().is_empty());
    assert_eq!(
        std::fs::read_to_string(dir.join(FILE_NAME)).unwrap(),
        legacy
    );
    assert!(!dir.join(META_FILE_NAME).exists());
}

/// #6968: the key type and the date a key was trusted are kept across
/// restarts; the trust file itself keeps its flat host → fingerprints shape.
#[test]
fn key_details_persist_beside_the_unchanged_trust_file() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().to_path_buf();
    {
        let store = SshTrustStore::open(dir.clone()).with_clock(fixed_now);
        store.remember_key("a:22", FP_A, Some("ssh-ed25519"));
        store.remember("a:22", FP_B);
    }
    let trust: BTreeMap<String, Vec<String>> =
        serde_json::from_str(&std::fs::read_to_string(dir.join(FILE_NAME)).unwrap()).unwrap();
    assert_eq!(
        trust.get("a:22").unwrap(),
        &vec![FP_A.to_string(), FP_B.to_string()]
    );

    let reopened = SshTrustStore::open(dir);
    assert_eq!(
        reopened.keys_for("a:22"),
        vec![
            TrustedKey {
                fingerprint: FP_A.to_string(),
                key_type: Some("ssh-ed25519".to_string()),
                added_at: Some(fixed_now()),
            },
            TrustedKey {
                fingerprint: FP_B.to_string(),
                key_type: None,
                added_at: Some(fixed_now()),
            },
        ]
    );
}

/// #6968: remembering a key again keeps its date and fills only a missing
/// key type; replacing a key restamps it; forgetting drops its details.
#[test]
fn details_follow_remember_replace_and_forget() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().to_path_buf();
    let store = SshTrustStore::open(dir.clone()).with_clock(fixed_now);
    store.remember("a:22", FP_A);
    let store = store.with_clock(|| "2027-01-01T00:00:00Z".to_string());
    store.remember_key("a:22", FP_A, Some("ssh-rsa"));
    let key = &store.keys_for("a:22")[0];
    assert_eq!(key.added_at.as_deref(), Some("2026-12-08T10:00:00Z"));
    assert_eq!(key.key_type.as_deref(), Some("ssh-rsa"));

    store.replace("a:22", FP_B, Some("ssh-ed25519"));
    let keys = store.keys_for("a:22");
    assert_eq!(keys.len(), 1);
    assert_eq!(keys[0].fingerprint, FP_B);
    assert_eq!(keys[0].added_at.as_deref(), Some("2027-01-01T00:00:00Z"));

    store.remember("b:22", FP_A);
    assert!(store.forget_host("b:22"));
    let meta = load_meta(&dir.join(META_FILE_NAME));
    assert!(
        !meta.contains_key("b:22"),
        "forgotten host keeps no details"
    );
    assert!(
        !meta["a:22"].contains_key(FP_A),
        "replaced key keeps no details"
    );
}

/// #6968: an unreadable details file never blocks trust — keys load
/// without details.
#[test]
fn unreadable_details_file_loads_keys_without_details() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().to_path_buf();
    std::fs::write(dir.join(FILE_NAME), r#"{"a:22":["SHA256:AABBCC"]}"#).unwrap();
    std::fs::write(dir.join(META_FILE_NAME), "not json").unwrap();
    let store = SshTrustStore::open(dir);
    assert_eq!(store.lookup("a:22", FP_A), TrustLookup::Trusted);
    assert_eq!(store.keys_for("a:22")[0].added_at, None);
}

/// #7770: the key types remembered for a host, in stored order and each once;
/// keys remembered without a type are skipped.
#[test]
fn key_types_for_lists_each_recorded_type_once() {
    let store = SshTrustStore::in_memory();
    assert!(store.key_types_for("host:22").is_empty(), "unknown host");

    store.remember_key("host:22", FP_A, Some("ssh-ed25519"));
    store.remember_key("host:22", FP_B, None);
    store.remember_key("host:22", "SHA256:CCDDEE", Some("ecdsa-sha2-nistp256"));
    store.remember_key("host:22", "SHA256:FFEEDD", Some("ssh-ed25519"));
    store.remember_key("other:22", "SHA256:OTHER", Some("ssh-rsa"));

    assert_eq!(
        store.key_types_for("host:22"),
        vec!["ssh-ed25519".to_string(), "ecdsa-sha2-nistp256".to_string()]
    );
    assert_eq!(store.key_types_for("host:2222"), Vec::<String>::new());
}

/// #7770: the key types survive a reload from the metadata file.
#[test]
fn key_types_for_survives_a_reload() {
    let dir = tempfile::tempdir().unwrap();
    SshTrustStore::open(dir.path().to_path_buf()).remember_key(
        "host:22",
        FP_A,
        Some("ssh-ed25519"),
    );
    let reloaded = SshTrustStore::open(dir.path().to_path_buf());
    assert_eq!(reloaded.key_types_for("host:22"), vec!["ssh-ed25519"]);
}

fn key(fp: &str, key_type: Option<&str>, added_at: Option<&str>) -> TrustedKey {
    TrustedKey {
        fingerprint: fp.to_string(),
        key_type: key_type.map(str::to_string),
        added_at: added_at.map(str::to_string),
    }
}

/// #10126: Undo of a forget on Settings ▸ Trusted hosts puts the exact keys
/// back, with the key type and the original trusted-on date, and persists them.
#[test]
fn restore_keys_puts_forgotten_keys_back_with_their_details() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().to_path_buf();
    let store = SshTrustStore::open(dir.clone()).with_clock(fixed_now);
    store.remember_key("a:22", FP_A, Some("ssh-ed25519"));
    store.remember_key("a:22", FP_B, Some("ssh-rsa"));
    let before = store.keys_for("a:22");
    assert!(store.forget_host("a:22"));
    assert_eq!(store.lookup("a:22", FP_A), TrustLookup::Unknown);

    // Restored later: the clock must not restamp the original dates.
    let store = store.with_clock(|| "2027-01-02T00:00:00Z".to_string());
    assert!(store.restore_keys("a:22", &before));
    assert_eq!(store.keys_for("a:22"), before);

    let reopened = SshTrustStore::open(dir);
    assert_eq!(reopened.keys_for("a:22"), before);
}

/// #10126: restoring one forgotten key of a host keeps the host's other keys,
/// is a no-op for a key that is trusted already, and keeps a key without
/// recorded details without inventing any.
#[test]
fn restore_keys_adds_only_missing_keys() {
    let store = SshTrustStore::in_memory().with_clock(fixed_now);
    store.remember_key("a:22", FP_A, Some("ssh-ed25519"));
    store.remember("a:22", FP_B);
    assert!(store.forget_fingerprint("a:22", FP_B));

    assert!(store.restore_keys("a:22", &[key(FP_B, None, None)]));
    assert_eq!(
        store.keys_for("a:22"),
        vec![
            key(FP_A, Some("ssh-ed25519"), Some("2026-12-08T10:00:00Z")),
            key(FP_B, None, None),
        ]
    );
    // Already trusted: nothing changes, its details stay.
    assert!(!store.restore_keys("a:22", &[key(FP_A, Some("ssh-rsa"), None)]));
    assert_eq!(
        store.keys_for("a:22")[0],
        key(FP_A, Some("ssh-ed25519"), Some("2026-12-08T10:00:00Z"))
    );
    assert!(!store.restore_keys("a:22", &[]));
}
