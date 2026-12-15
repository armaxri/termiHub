//! Tests for the SSH key details that travel with the trusted-host-keys
//! section (#6976): best-effort, never a reason for a backup or restore to fail.

use std::path::Path;

use serde_json::{json, Value};

use super::restore;
use super::tests_trust::{backup_of, encrypted_backup, restore_one, PASSPHRASE};
use super::*;
use crate::credential::vault::ConflictStrategy;
use crate::session::ssh_trust_store::{SshTrustStore, TrustedKey};

const SSH_FILE: &str = "ssh_known_hosts.json";
const META_FILE: &str = "ssh_known_hosts.meta.json";
const HOST: &str = "a.example:22";

fn write(dir: &Path, file: &str, doc: &Value) {
    std::fs::write(dir.join(file), serde_json::to_string_pretty(doc).unwrap()).unwrap();
}

fn details(key_type: &str, added_at: &str) -> Value {
    json!({ "key_type": key_type, "added_at": added_at })
}

fn key(fp: &str, key_type: Option<&str>, added_at: Option<&str>) -> TrustedKey {
    TrustedKey {
        fingerprint: fp.into(),
        key_type: key_type.map(str::to_string),
        added_at: added_at.map(str::to_string),
    }
}

/// The keys the real store shows for `HOST` after a restart.
fn shown(dir: &Path) -> Vec<TrustedKey> {
    SshTrustStore::open(dir.to_path_buf()).keys_for(HOST)
}

/// The backed-up SSH section's details.
fn backed_up_details(json: &str) -> Option<Value> {
    let opened = restore::open(json, Some(PASSPHRASE)).unwrap();
    opened
        .sections
        .into_iter()
        .find(|s| s.id == "sshKnownHosts")
        .unwrap()
        .details
}

fn replace(json: &str, dir: &Path) {
    restore_one(
        json,
        dir,
        "sshKnownHosts",
        RestoreMode::Replace,
        ConflictStrategy::Skip,
    )
    .unwrap();
}

#[test]
fn key_details_round_trip_with_the_trusted_keys() {
    let src = tempfile::tempdir().unwrap();
    write(src.path(), SSH_FILE, &json!({ HOST: ["SHA256:A1"] }));
    write(
        src.path(),
        META_FILE,
        &json!({ HOST: { "SHA256:A1": details("ssh-ed25519", "2026-12-01T10:00:00Z") } }),
    );
    let json = backup_of(src.path(), &["sshKnownHosts"], true).unwrap();
    assert!(
        !json.contains("ssh-ed25519"),
        "details leaked into the ciphertext"
    );

    let dst = tempfile::tempdir().unwrap();
    replace(&json, dst.path());
    assert_eq!(
        shown(dst.path()),
        vec![key(
            "SHA256:A1",
            Some("ssh-ed25519"),
            Some("2026-12-01T10:00:00Z")
        )]
    );
}

#[test]
fn a_backup_without_details_restores_as_before() {
    // A backup made before #6976 has no `details` in its section.
    let section: BackupSection = serde_json::from_value(json!({
        "id": "sshKnownHosts",
        "schemaVersion": 1,
        "data": { HOST: ["SHA256:A1"] },
    }))
    .unwrap();
    assert!(section.details.is_none());
    let json = encrypted_backup(vec![section]);

    let dst = tempfile::tempdir().unwrap();
    replace(&json, dst.path());
    assert_eq!(shown(dst.path()), vec![key("SHA256:A1", None, None)]);
    assert!(!dst.path().join(META_FILE).exists());
}

#[test]
fn a_missing_or_unreadable_details_file_never_fails_a_backup() {
    for meta in [None, Some("not json"), Some("[1, 2]")] {
        let src = tempfile::tempdir().unwrap();
        write(src.path(), SSH_FILE, &json!({ HOST: ["SHA256:A1"] }));
        if let Some(text) = meta {
            std::fs::write(src.path().join(META_FILE), text).unwrap();
        }
        let json = backup_of(src.path(), &["sshKnownHosts"], true).unwrap();
        assert_eq!(backed_up_details(&json), None, "meta {meta:?}");

        let dst = tempfile::tempdir().unwrap();
        replace(&json, dst.path());
        assert_eq!(shown(dst.path()), vec![key("SHA256:A1", None, None)]);
    }
}

#[test]
fn unusable_details_in_a_backup_never_fail_a_restore() {
    let json = encrypted_backup(vec![BackupSection {
        id: "sshKnownHosts".into(),
        schema_version: 1,
        data: json!({ HOST: ["SHA256:A1"] }),
        details: Some(json!("garbage")),
    }]);
    let dst = tempfile::tempdir().unwrap();
    // An unreadable details file here does not stop the restore either.
    std::fs::write(dst.path().join(META_FILE), "not json").unwrap();
    replace(&json, dst.path());
    assert_eq!(shown(dst.path()), vec![key("SHA256:A1", None, None)]);
}

#[test]
fn details_never_add_or_change_a_trusted_key() {
    let long = "x".repeat(10_000);
    let json = encrypted_backup(vec![BackupSection {
        id: "sshKnownHosts".into(),
        schema_version: 1,
        data: json!({ HOST: ["SHA256:A1"] }),
        details: Some(json!({
            HOST: {
                "SHA256:A1": { "key_type": long, "added_at": "2026-12-01T10:00:00Z" },
                "SHA256:INJECTED": details("ssh-rsa", "2026-12-01T10:00:00Z"),
            },
            "other.example:22": { "SHA256:B": details("ssh-rsa", "2026-12-01T10:00:00Z") },
        })),
    }]);
    let dst = tempfile::tempdir().unwrap();
    replace(&json, dst.path());

    let store = SshTrustStore::open(dst.path().to_path_buf());
    assert_eq!(
        store.entries(),
        [(HOST.to_string(), vec!["SHA256:A1".to_string()])].into()
    );
    // The oversized key type is dropped; the date is kept.
    assert_eq!(
        store.keys_for(HOST),
        vec![key("SHA256:A1", None, Some("2026-12-01T10:00:00Z"))]
    );
    let meta: Value =
        serde_json::from_str(&std::fs::read_to_string(dst.path().join(META_FILE)).unwrap())
            .unwrap();
    assert_eq!(meta.as_object().unwrap().len(), 1);
    assert_eq!(meta[HOST].as_object().unwrap().len(), 1);
}

#[test]
fn merge_keeps_this_machines_details_and_adds_the_backups() {
    let src = tempfile::tempdir().unwrap();
    write(
        src.path(),
        SSH_FILE,
        &json!({ HOST: ["SHA256:A1"], "b.example:22": ["SHA256:B1"] }),
    );
    write(
        src.path(),
        META_FILE,
        &json!({
            HOST: { "SHA256:A1": details("ssh-rsa", "2020-01-01T00:00:00Z") },
            "b.example:22": { "SHA256:B1": details("ecdsa-sha2-nistp256", "2021-01-01T00:00:00Z") },
        }),
    );
    let json = backup_of(src.path(), &["sshKnownHosts"], true).unwrap();

    let dst = tempfile::tempdir().unwrap();
    write(dst.path(), SSH_FILE, &json!({ HOST: ["SHA256:A1"] }));
    write(
        dst.path(),
        META_FILE,
        &json!({ HOST: { "SHA256:A1": details("ssh-ed25519", "2026-12-01T10:00:00Z") } }),
    );
    restore_one(
        &json,
        dst.path(),
        "sshKnownHosts",
        RestoreMode::Merge,
        ConflictStrategy::Overwrite,
    )
    .unwrap();

    let store = SshTrustStore::open(dst.path().to_path_buf());
    assert_eq!(
        store.keys_for(HOST),
        vec![key(
            "SHA256:A1",
            Some("ssh-ed25519"),
            Some("2026-12-01T10:00:00Z")
        )]
    );
    assert_eq!(
        store.keys_for("b.example:22"),
        vec![key(
            "SHA256:B1",
            Some("ecdsa-sha2-nistp256"),
            Some("2021-01-01T00:00:00Z")
        )]
    );
}

#[test]
fn replace_drops_details_of_keys_no_longer_trusted() {
    let src = tempfile::tempdir().unwrap();
    write(src.path(), SSH_FILE, &json!({ HOST: ["SHA256:NEW"] }));
    let json = backup_of(src.path(), &["sshKnownHosts"], true).unwrap();

    let dst = tempfile::tempdir().unwrap();
    write(dst.path(), SSH_FILE, &json!({ HOST: ["SHA256:OLD"] }));
    write(
        dst.path(),
        META_FILE,
        &json!({ HOST: { "SHA256:OLD": details("ssh-rsa", "2020-01-01T00:00:00Z") } }),
    );
    replace(&json, dst.path());
    assert_eq!(shown(dst.path()), vec![key("SHA256:NEW", None, None)]);
    let meta: Value =
        serde_json::from_str(&std::fs::read_to_string(dst.path().join(META_FILE)).unwrap())
            .unwrap();
    assert_eq!(meta, json!({}));
}
