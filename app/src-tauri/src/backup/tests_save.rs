//! Saving the backup file to the user's chosen path (#7671): atomic, verified
//! by reading it back, and never at the cost of the backup already there.

use std::path::Path;

use serde_json::json;

use super::save::{ensure_dialog_path, save_backup_file, save_backup_file_with, verify_written};
use crate::credential::vault::VaultError;

/// A minimal unencrypted backup that `restore::parse` accepts.
fn plain_backup() -> String {
    json!({
        "format": "termihub-backup",
        "formatVersion": 1,
        "createdAt": "2026-12-15T10:00:00+00:00",
        "appVersion": "0.1.0",
        "encrypted": false,
        "contents": {
            "format": "termihub-backup",
            "formatVersion": 1,
            "createdAt": "2026-12-15T10:00:00+00:00",
            "sections": [],
        },
    })
    .to_string()
}

/// A minimal encrypted backup header that `restore::parse` accepts (the
/// envelope is never opened when saving).
#[cfg(unix)]
fn encrypted_backup() -> String {
    json!({
        "format": "termihub-backup",
        "formatVersion": 1,
        "createdAt": "2026-12-15T10:00:00+00:00",
        "appVersion": "0.1.0",
        "encrypted": true,
        "envelope": {
            "version": 1,
            "kdf": {
                "algorithm": "argon2id",
                "memoryCost": 65536,
                "timeCost": 3,
                "parallelism": 1,
                "salt": "c2FsdA==",
            },
            "nonce": "bm9uY2U=",
            "data": "ZGF0YQ==",
        },
    })
    .to_string()
}

/// The user's one existing backup: arbitrary bytes that must survive.
fn old_backup_bytes() -> Vec<u8> {
    let mut bytes = b"{\"format\":\"termihub-backup\",\"old\":\"".to_vec();
    bytes.extend((0..8192).map(|i| b'a' + (i % 26) as u8));
    bytes.extend(b"\"}");
    bytes
}

fn names_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

#[test]
fn saves_a_backup_and_it_reads_back_identical() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("termihub-backup.json");
    let json = plain_backup();

    save_backup_file(&path, &json).unwrap();

    assert_eq!(std::fs::read_to_string(&path).unwrap(), json);
    assert_eq!(names_in(dir.path()), vec!["termihub-backup.json"]);
}

#[test]
fn replaces_an_existing_backup() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("termihub-backup.json");
    std::fs::write(&path, old_backup_bytes()).unwrap();
    let json = plain_backup();

    save_backup_file(&path, &json).unwrap();

    assert_eq!(std::fs::read_to_string(&path).unwrap(), json);
    assert_eq!(names_in(dir.path()), vec!["termihub-backup.json"]);
}

/// A write torn mid-way (the share dropped, the stick filled up) is caught by
/// the read-back before the rename, so the old backup is still there.
#[test]
fn a_write_torn_mid_way_leaves_the_old_backup_byte_identical() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("termihub-backup.json");
    let old = old_backup_bytes();
    std::fs::write(&path, &old).unwrap();
    let json = plain_backup();

    let err = save_backup_file_with(&path, &json, |written, expected| {
        // Simulate the medium losing the second half of the file.
        let full = std::fs::read(written).unwrap();
        std::fs::write(written, &full[..full.len() / 2]).unwrap();
        verify_written(written, expected)
    })
    .unwrap_err();

    assert!(
        err.to_string().contains("left unchanged"),
        "the error must say the old file is intact: {err}"
    );
    assert_eq!(std::fs::read(&path).unwrap(), old);
    assert_eq!(names_in(dir.path()), vec!["termihub-backup.json"]);
}

/// The write itself failing (here: the folder cannot be written) leaves the
/// old backup byte-identical too.
#[cfg(unix)]
#[test]
fn a_failed_write_leaves_the_old_backup_byte_identical() {
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("termihub-backup.json");
    let old = old_backup_bytes();
    std::fs::write(&path, &old).unwrap();
    std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o555)).unwrap();
    // Root ignores directory permissions; the scenario cannot be staged then.
    let probe = dir.path().join("probe");
    if std::fs::write(&probe, b"x").is_ok() {
        let _ = std::fs::remove_file(&probe);
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o755)).unwrap();
        return;
    }

    let result = save_backup_file(&path, &plain_backup());
    std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o755)).unwrap();

    let err = result.unwrap_err();
    assert!(err.to_string().contains("left unchanged"), "{err}");
    assert_eq!(std::fs::read(&path).unwrap(), old);
    assert_eq!(names_in(dir.path()), vec!["termihub-backup.json"]);
}

#[test]
fn the_read_back_detects_a_mismatch() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("termihub-backup.json");
    let json = plain_backup();

    std::fs::write(&path, &json).unwrap();
    verify_written(&path, &json).unwrap();

    // Truncated.
    std::fs::write(&path, &json[..json.len() - 5]).unwrap();
    let err = verify_written(&path, &json).unwrap_err();
    assert!(matches!(err, VaultError::Other { .. }), "{err:?}");

    // Same length, different bytes.
    let flipped = json.replacen("0.1.0", "0.1.1", 1);
    assert_eq!(flipped.len(), json.len());
    std::fs::write(&path, &flipped).unwrap();
    assert!(verify_written(&path, &json).is_err());

    // Missing.
    std::fs::remove_file(&path).unwrap();
    assert!(verify_written(&path, &json).is_err());
}

#[test]
fn refuses_text_that_is_not_a_backup_and_keeps_the_old_file() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("termihub-backup.json");
    let old = old_backup_bytes();
    std::fs::write(&path, &old).unwrap();

    assert!(save_backup_file(&path, "{\"not\":\"a backup\"}").is_err());
    assert!(save_backup_file(&path, "").is_err());

    assert_eq!(std::fs::read(&path).unwrap(), old);
    assert_eq!(names_in(dir.path()), vec!["termihub-backup.json"]);
}

/// An encrypted backup is private to the user even when it replaces a file
/// others could read; a plain one keeps the mode of the file it replaces.
#[cfg(unix)]
#[test]
fn file_mode_follows_whether_the_backup_is_encrypted() {
    use std::os::unix::fs::PermissionsExt;
    let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("termihub-backup.json");
    std::fs::write(&path, b"old").unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();

    save_backup_file(&path, &plain_backup()).unwrap();
    assert_eq!(mode(&path), 0o644);

    save_backup_file(&path, &encrypted_backup()).unwrap();
    assert_eq!(mode(&path), 0o600);

    let fresh = dir.path().join("fresh.json");
    save_backup_file(&fresh, &plain_backup()).unwrap();
    assert_eq!(mode(&fresh), 0o600, "a new backup file starts private");
}

#[test]
fn only_the_path_the_save_dialog_granted_is_written() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("termihub-backup.json");

    ensure_dialog_path(&path, true).unwrap();
    assert!(ensure_dialog_path(&path, false).is_err());
    assert!(ensure_dialog_path(Path::new("relative/backup.json"), true).is_err());
}
