//! Where a restore safety copy's key is kept (#7673).
//!
//! In master-password mode the key is wrapped with the vault key and kept
//! beside the copy, never in the OS keychain, so the copy cannot be opened
//! without the master password and a machine with no OS keychain can still
//! restore with a safety copy. Keychain mode keeps the key in the OS keychain
//! as before, and copies saved by older versions (key in the keychain) can
//! still be undone. Everything runs in temp dirs with an in-memory keychain;
//! nothing touches the real one.

use std::path::Path;

use super::pending::apply_pending_restore;
use super::safety_copy::{self, SafetyKeys, SAFETY_DIR};
use super::safety_keys::{SafetyKeyHome, StoredSafetyKeys, KEYS_DIR};
use super::tests::{mp_manager, populate, walk};
use super::tests_deferred_import::key;
use super::tests_safety_copy::{
    backup_json, boot, copies, credential_backup, credential_request, macro_names, replace_macros,
    restore_with_copy, Keys, ADDED_SECRET, BACKUP_SECRET, PREVIOUS_SECRET,
};
use crate::credential::biometric_slot::MemorySlot;
use crate::credential::{CredentialManager, CredentialStore, StorageMode};

const MASTER: &str = "master-pw";

/// A master-password manager whose biometric slot is in memory, so a
/// master-password change never reaches the real keychain.
fn manager(dir: &Path) -> CredentialManager {
    drop(mp_manager(dir));
    let mgr = CredentialManager::new(StorageMode::MasterPassword, dir.to_path_buf())
        .with_biometric_slot(Box::new(MemorySlot::default()));
    mgr.with_master_password_store(|s| s.unlock(MASTER))
        .unwrap()
        .unwrap();
    mgr
}

fn lock(mgr: &CredentialManager) {
    mgr.with_master_password_store(|s| s.lock()).unwrap();
}

fn unlock(mgr: &CredentialManager, password: &str) {
    mgr.with_master_password_store(|s| s.unlock(password))
        .unwrap()
        .unwrap();
}

fn vault_keys(dir: &Path, mgr: &CredentialManager, keychain: &Keys) -> StoredSafetyKeys {
    StoredSafetyKeys::for_store(dir, mgr, Box::new(keychain.clone()))
}

fn key_files(dir: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir.join(SAFETY_DIR).join(KEYS_DIR)) else {
        return Vec::new();
    };
    entries
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .collect()
}

fn notice_id(dir: &Path, keys: &dyn SafetyKeys) -> String {
    safety_copy::notice(dir, keys).unwrap().record.id
}

/// Restore credentials into `mgr` (holding `PREVIOUS_SECRET` for "Local")
/// with a safety copy, and boot so the restore is applied.
fn restore_credentials(dir: &Path, mgr: &CredentialManager, keys: &dyn SafetyKeys) {
    mgr.set(&key("Local"), PREVIOUS_SECRET).unwrap();
    restore_with_copy(
        dir,
        &credential_backup(),
        &credential_request(),
        Some(mgr),
        keys,
    )
    .unwrap();
    boot(dir);
    assert_eq!(
        mgr.get(&key("Local")).unwrap().as_deref(),
        Some(BACKUP_SECRET)
    );
}

fn assert_undone(dir: &Path, mgr: &CredentialManager) {
    boot(dir);
    assert_eq!(
        mgr.get(&key("Local")).unwrap().as_deref(),
        Some(PREVIOUS_SECRET)
    );
    assert_eq!(mgr.get(&key("Other")).unwrap(), None);
}

#[test]
fn master_password_mode_keeps_the_key_out_of_the_keychain() {
    let dir = tempfile::tempdir().unwrap();
    populate(dir.path());
    let mgr = manager(dir.path());
    let keychain = Keys::default();
    let keys = vault_keys(dir.path(), &mgr, &keychain);

    restore_credentials(dir.path(), &mgr, &keys);
    assert_eq!(keychain.count(), 0, "no keychain item is written");
    let id = notice_id(dir.path(), &keys);
    assert_eq!(key_files(dir.path()), vec![format!("{id}.json")]);
    super::tests_safety_copy::assert_no_plaintext_secret(dir.path());

    // The wrapped key is no passphrase in plaintext.
    let passphrase = keys.slot(&id).read().unwrap().unwrap();
    for path in walk(dir.path()) {
        let text = String::from_utf8_lossy(&std::fs::read(&path).unwrap()).to_string();
        assert!(
            !text.contains(passphrase.as_str()),
            "{} holds the key",
            path.display()
        );
    }

    safety_copy::undo(dir.path(), Some(&mgr), &keys).unwrap();
    assert_undone(dir.path(), &mgr);
    assert!(safety_copy::notice(dir.path(), &keys).is_some());
    assert!(
        key_files(dir.path()).is_empty(),
        "the applied undo drops the key"
    );
    assert_eq!(keychain.count(), 0);
}

#[test]
fn the_copy_cannot_be_opened_without_the_master_password() {
    let dir = tempfile::tempdir().unwrap();
    populate(dir.path());
    let mgr = manager(dir.path());
    let keychain = Keys::default();
    restore_credentials(dir.path(), &mgr, &vault_keys(dir.path(), &mgr, &keychain));
    let id = notice_id(dir.path(), &keychain);

    lock(&mgr);
    let locked = vault_keys(dir.path(), &mgr, &keychain);
    let err = locked.slot(&id).read().unwrap_err();
    assert!(err.to_string().contains("master password"), "{err:#}");
    assert!(safety_copy::undo(dir.path(), Some(&mgr), &locked).is_err());

    // Another vault's key does not open it either.
    let other = StoredSafetyKeys::new(
        dir.path(),
        SafetyKeyHome::Vault(Some(zeroize::Zeroizing::new(vec![7u8; 32]))),
        Box::new(keychain.clone()),
    );
    assert!(other.slot(&id).read().is_err());
    // Nor does the keychain, which holds nothing.
    assert_eq!(keychain.count(), 0);

    unlock(&mgr, MASTER);
    let keys = vault_keys(dir.path(), &mgr, &keychain);
    safety_copy::undo(dir.path(), Some(&mgr), &keys).unwrap();
    assert_undone(dir.path(), &mgr);
}

#[test]
fn a_machine_without_a_keychain_restores_with_a_safety_copy() {
    let dir = tempfile::tempdir().unwrap();
    populate(dir.path());
    let mgr = manager(dir.path());
    let keychain = Keys {
        fail_writes: true,
        ..Keys::default()
    };
    let keys = vault_keys(dir.path(), &mgr, &keychain);

    restore_credentials(dir.path(), &mgr, &keys);
    assert_eq!(copies(dir.path()).len(), 1);
    safety_copy::undo(dir.path(), Some(&mgr), &keys).unwrap();
    assert_undone(dir.path(), &mgr);
}

#[test]
fn a_locked_vault_refuses_the_copy_without_using_the_keychain() {
    let dir = tempfile::tempdir().unwrap();
    populate(dir.path());
    let mgr = manager(dir.path());
    lock(&mgr);
    let keychain = Keys::default();
    let keys = vault_keys(dir.path(), &mgr, &keychain);
    let before = macro_names(dir.path());

    let err = restore_with_copy(
        dir.path(),
        &backup_json(None),
        &replace_macros(),
        None,
        &keys,
    )
    .unwrap_err();
    assert!(err.to_string().contains("master password"), "{err}");
    assert_eq!(keychain.count(), 0);
    assert!(copies(dir.path()).is_empty());
    assert!(key_files(dir.path()).is_empty());
    assert!(apply_pending_restore(dir.path()).is_none());
    assert_eq!(macro_names(dir.path()), before);
}

#[test]
fn keychain_mode_still_keeps_the_key_in_the_keychain() {
    let dir = tempfile::tempdir().unwrap();
    populate(dir.path());
    let before = macro_names(dir.path());
    let keychain = Keys::default();
    let keys = StoredSafetyKeys::new(
        dir.path(),
        SafetyKeyHome::Keychain,
        Box::new(keychain.clone()),
    );

    restore_with_copy(
        dir.path(),
        &backup_json(None),
        &replace_macros(),
        None,
        &keys,
    )
    .unwrap();
    boot(dir.path());
    assert_eq!(keychain.count(), 1);
    assert!(key_files(dir.path()).is_empty());

    safety_copy::undo(dir.path(), None, &keys).unwrap();
    boot(dir.path());
    assert_eq!(macro_names(dir.path()), before);
    safety_copy::notice(dir.path(), &keys);
    assert_eq!(keychain.count(), 0, "the undo deletes the keychain key");
}

#[test]
fn an_older_copy_with_a_keychain_key_can_still_be_undone() {
    let dir = tempfile::tempdir().unwrap();
    populate(dir.path());
    let mgr = manager(dir.path());
    let keychain = Keys::default();
    // Saved by an older version: the key went to the keychain.
    restore_credentials(dir.path(), &mgr, &keychain);
    assert_eq!(keychain.count(), 1);

    let keys = vault_keys(dir.path(), &mgr, &keychain);
    safety_copy::undo(dir.path(), Some(&mgr), &keys).unwrap();
    assert_undone(dir.path(), &mgr);
    safety_copy::notice(dir.path(), &keys);
    assert_eq!(keychain.count(), 0, "its keychain key is deleted");
}

#[test]
fn an_older_copy_with_a_keychain_key_expires_with_its_key() {
    let dir = tempfile::tempdir().unwrap();
    populate(dir.path());
    let mgr = manager(dir.path());
    let keychain = Keys::default();
    restore_credentials(dir.path(), &mgr, &keychain);

    let keys = vault_keys(dir.path(), &mgr, &keychain);
    safety_copy::delete(dir.path(), &keys);
    assert!(copies(dir.path()).is_empty());
    assert_eq!(keychain.count(), 0);
}

#[test]
fn a_master_password_change_keeps_the_copy_usable() {
    let dir = tempfile::tempdir().unwrap();
    populate(dir.path());
    let mgr = manager(dir.path());
    let keychain = Keys::default();
    restore_credentials(dir.path(), &mgr, &vault_keys(dir.path(), &mgr, &keychain));

    mgr.change_master_password(MASTER, "new-master-pw").unwrap();
    lock(&mgr);
    unlock(&mgr, "new-master-pw");
    let keys = vault_keys(dir.path(), &mgr, &keychain);
    safety_copy::undo(dir.path(), Some(&mgr), &keys).unwrap();
    assert_undone(dir.path(), &mgr);
    assert_eq!(keychain.count(), 0);
}

#[test]
fn a_dropped_copy_drops_its_wrapped_key() {
    let dir = tempfile::tempdir().unwrap();
    populate(dir.path());
    let mgr = manager(dir.path());
    let keychain = Keys::default();
    let keys = vault_keys(dir.path(), &mgr, &keychain);
    let json = backup_json(None);
    restore_with_copy(dir.path(), &json, &replace_macros(), None, &keys).unwrap();
    boot(dir.path());
    restore_with_copy(dir.path(), &json, &replace_macros(), None, &keys).unwrap();
    boot(dir.path());
    let id = notice_id(dir.path(), &keys);
    assert_eq!(key_files(dir.path()), vec![format!("{id}.json")]);

    // A key no copy names (its record was lost) is swept too.
    let stray = dir
        .path()
        .join(SAFETY_DIR)
        .join(KEYS_DIR)
        .join(format!("{}.json", uuid::Uuid::new_v4()));
    std::fs::write(&stray, "{}").unwrap();
    safety_copy::notice(dir.path(), &keys);
    assert_eq!(key_files(dir.path()), vec![format!("{id}.json")]);

    safety_copy::delete(dir.path(), &keys);
    assert!(key_files(dir.path()).is_empty());
    assert_eq!(keychain.count(), 0);
}

#[test]
fn an_added_credential_is_still_removed_by_the_undo() {
    let dir = tempfile::tempdir().unwrap();
    populate(dir.path());
    let mgr = manager(dir.path());
    let keychain = Keys::default();
    let keys = vault_keys(dir.path(), &mgr, &keychain);
    restore_credentials(dir.path(), &mgr, &keys);
    assert_eq!(
        mgr.get(&key("Other")).unwrap().as_deref(),
        Some(ADDED_SECRET)
    );
    safety_copy::undo(dir.path(), Some(&mgr), &keys).unwrap();
    assert_undone(dir.path(), &mgr);
}
