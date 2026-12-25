//! Tests for the RDP certificate details that travel with the
//! trusted-certificates section (#8656): best-effort, like the SSH key details.

use std::path::Path;

use serde_json::{json, Value};

use super::tests_trust::{backup_of, encrypted_backup, restore_one};
use super::*;
use crate::credential::vault::ConflictStrategy;
use crate::session::rdp_trust_store::{RdpTrustStore, TrustedCert};

const RDP_FILE: &str = "rdp_known_hosts.json";
const META_FILE: &str = "rdp_known_hosts.meta.json";
const HOST: &str = "a.example:3389";

fn write(dir: &Path, file: &str, doc: &Value) {
    std::fs::write(dir.join(file), serde_json::to_string_pretty(doc).unwrap()).unwrap();
}

fn cert(fp: &str, subject: Option<&str>, added_at: Option<&str>) -> TrustedCert {
    TrustedCert {
        fingerprint: fp.into(),
        subject: subject.map(str::to_string),
        added_at: added_at.map(str::to_string),
    }
}

/// The certificates the real store shows for `HOST` after a restart.
fn shown(dir: &Path) -> Vec<TrustedCert> {
    RdpTrustStore::open(dir.to_path_buf()).certs_for(HOST)
}

fn replace(json: &str, dir: &Path) {
    restore_one(
        json,
        dir,
        "rdpKnownHosts",
        RestoreMode::Replace,
        ConflictStrategy::Skip,
    )
    .unwrap();
}

#[test]
fn certificate_details_round_trip_with_the_trusted_certificates() {
    let src = tempfile::tempdir().unwrap();
    {
        let store = RdpTrustStore::open(src.path().to_path_buf())
            .with_clock(|| "2026-12-25T10:00:00Z".to_string());
        store.remember_cert(HOST, "sha256:A1", Some("CN=a.example"));
        store.remember(HOST, "sha256:A2");
    }
    let json = backup_of(src.path(), &["rdpKnownHosts"], true).unwrap();
    assert!(
        !json.contains("CN=a.example"),
        "details leaked into the ciphertext"
    );

    let dst = tempfile::tempdir().unwrap();
    replace(&json, dst.path());
    assert_eq!(
        shown(dst.path()),
        vec![
            cert(
                "sha256:A1",
                Some("CN=a.example"),
                Some("2026-12-25T10:00:00Z")
            ),
            cert("sha256:A2", None, Some("2026-12-25T10:00:00Z")),
        ]
    );
}

#[test]
fn an_rdp_backup_without_details_restores_as_before() {
    let section: BackupSection = serde_json::from_value(json!({
        "id": "rdpKnownHosts",
        "schemaVersion": 1,
        "data": { HOST: ["sha256:A1"] },
    }))
    .unwrap();
    let json = encrypted_backup(vec![section]);

    let dst = tempfile::tempdir().unwrap();
    replace(&json, dst.path());
    assert_eq!(shown(dst.path()), vec![cert("sha256:A1", None, None)]);
    assert!(!dst.path().join(META_FILE).exists());
}

#[test]
fn rdp_details_never_add_a_trusted_certificate() {
    let json = encrypted_backup(vec![BackupSection {
        id: "rdpKnownHosts".into(),
        schema_version: 1,
        data: json!({ HOST: ["sha256:A1"] }),
        details: Some(json!({
            HOST: {
                "sha256:A1": { "added_at": "2026-12-01T10:00:00Z", "key_type": "ssh-rsa" },
                "sha256:INJECTED": { "added_at": "2026-12-01T10:00:00Z" },
            },
        })),
    }]);
    let dst = tempfile::tempdir().unwrap();
    replace(&json, dst.path());
    // Only the trusted certificate keeps details, and only RDP's own fields.
    assert_eq!(
        shown(dst.path()),
        vec![cert("sha256:A1", None, Some("2026-12-01T10:00:00Z"))]
    );
    let meta: Value =
        serde_json::from_str(&std::fs::read_to_string(dst.path().join(META_FILE)).unwrap())
            .unwrap();
    assert_eq!(
        meta,
        json!({ HOST: { "sha256:A1": { "added_at": "2026-12-01T10:00:00Z" } } })
    );
}

#[test]
fn rdp_merge_keeps_this_machines_details() {
    let src = tempfile::tempdir().unwrap();
    write(src.path(), RDP_FILE, &json!({ HOST: ["sha256:A1"] }));
    write(
        src.path(),
        META_FILE,
        &json!({ HOST: { "sha256:A1": { "added_at": "2020-01-01T00:00:00Z" } } }),
    );
    let json = backup_of(src.path(), &["rdpKnownHosts"], true).unwrap();

    let dst = tempfile::tempdir().unwrap();
    write(dst.path(), RDP_FILE, &json!({ HOST: ["sha256:A1"] }));
    write(
        dst.path(),
        META_FILE,
        &json!({ HOST: { "sha256:A1": { "added_at": "2026-12-01T10:00:00Z" } } }),
    );
    restore_one(
        &json,
        dst.path(),
        "rdpKnownHosts",
        RestoreMode::Merge,
        ConflictStrategy::Overwrite,
    )
    .unwrap();
    assert_eq!(
        shown(dst.path()),
        vec![cert("sha256:A1", None, Some("2026-12-01T10:00:00Z"))]
    );
}
