//! Tests for the safety copy taken before a restore and undoing a restore
//! (#6811). Everything runs in temp dirs with in-memory key slots and
//! credential stores; nothing touches the real config dir or keychain.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

use anyhow::Result;
use serde_json::Value;
use zeroize::Zeroizing;

use super::commit::{apply_with, ApplyExtras};
use super::deferred::apply_deferred_import;
use super::pending::apply_pending_restore;
use super::restore::{self, MANIFEST_FILE, PENDING_DIR};
use super::safety_copy::{self, SafetyKeys, SafetyNoticeKind, INDEX_FILE, NOTICE_FILE, SAFETY_DIR};
use super::tests::{
    build, choice, mp_manager, options, populate, read_doc, request, sealed_vault, walk, write_doc,
    PASSPHRASE,
};
use super::tests_deferred_import::{key, KeychainStore};
use super::*;
use crate::credential::biometric_slot::SecretSlot;
use crate::credential::vault::{self, ConflictStrategy};
use crate::credential::CredentialStore;

pub(super) const PREVIOUS_SECRET: &str = "previous-6811-secret-value";
pub(super) const BACKUP_SECRET: &str = "from-backup-6811-secret-value";
pub(super) const ADDED_SECRET: &str = "added-6811-secret-value";

type Map = Arc<Mutex<HashMap<String, String>>>;

/// In-memory safety-copy key slots.
#[derive(Default, Clone)]
pub(super) struct Keys {
    pub(super) map: Map,
    pub(super) fail_writes: bool,
}

struct Slot {
    id: String,
    map: Map,
    fail_writes: bool,
}

impl SecretSlot for Slot {
    fn read(&self) -> Result<Option<Zeroizing<String>>> {
        Ok(self
            .map
            .lock()
            .unwrap()
            .get(&self.id)
            .cloned()
            .map(Zeroizing::new))
    }
    fn write(&self, value: &str) -> Result<()> {
        if self.fail_writes {
            anyhow::bail!("no system credential store");
        }
        self.map
            .lock()
            .unwrap()
            .insert(self.id.clone(), value.to_string());
        Ok(())
    }
    fn delete(&self) -> Result<()> {
        self.map.lock().unwrap().remove(&self.id);
        Ok(())
    }
}

impl SafetyKeys for Keys {
    fn slot(&self, id: &str) -> Box<dyn SecretSlot> {
        Box::new(Slot {
            id: id.to_string(),
            map: Arc::clone(&self.map),
            fail_writes: self.fail_writes,
        })
    }
}

impl Keys {
    pub(super) fn count(&self) -> usize {
        self.map.lock().unwrap().len()
    }
}

/// The macros store as this build loads it (normalization fills defaults).
fn macros(doc: Value) -> Value {
    sections::spec("macros").unwrap().normalize(doc).unwrap()["macros"].clone()
}

pub(super) fn macro_names(dir: &Path) -> Vec<String> {
    read_doc(dir, "macros.json")["macros"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["name"].as_str().unwrap().to_string())
        .collect()
}

/// A backup whose macros are only "Backup macro" (id m9), with `vault`.
pub(super) fn backup_json(vault: Option<vault::VaultExportFile>) -> String {
    let src = tempfile::tempdir().unwrap();
    populate(src.path());
    let mut macros = read_doc(src.path(), "macros.json");
    macros["macros"] = serde_json::json!([
        {"id": "m9", "name": "Backup macro", "tags": [], "steps": []}
    ]);
    write_doc(src.path(), "macros.json", &macros);
    let ids = ["macros", "workspaces"];
    build(src.path(), &options(&ids, true, vault.is_some()), vault)
}

pub(super) fn restore_with_copy(
    dir: &Path,
    json: &str,
    req: &BackupRestoreRequest,
    store: Option<&dyn CredentialStore>,
    keys: &dyn SafetyKeys,
) -> Result<BackupRestoreResult, vault::VaultError> {
    let opened = restore::open(json, Some(PASSPHRASE)).unwrap();
    apply_with(
        &opened,
        dir,
        req,
        store,
        ApplyExtras {
            safety_copy: Some((keys, "old-laptop.json".to_string())),
            ..ApplyExtras::default()
        },
    )
}

pub(super) fn replace_macros() -> BackupRestoreRequest {
    request(vec![choice(
        "macros",
        RestoreMode::Replace,
        ConflictStrategy::Skip,
    )])
}

pub(super) fn boot(dir: &Path) {
    assert!(
        apply_pending_restore(dir).is_none(),
        "the swap must succeed"
    );
}

pub(super) fn copies(dir: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir.join(SAFETY_DIR)) else {
        return Vec::new();
    };
    entries
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| n.starts_with(safety_copy::FILE_PREFIX))
        .collect()
}

fn notice_kind(dir: &Path, keys: &Keys) -> Option<SafetyNoticeKind> {
    safety_copy::notice(dir, keys).map(|n| n.kind)
}

#[test]
fn replace_saves_an_encrypted_copy_and_undo_puts_it_back() {
    let dir = tempfile::tempdir().unwrap();
    populate(dir.path());
    let before = read_doc(dir.path(), "macros.json");
    let keys = Keys::default();

    let result = restore_with_copy(
        dir.path(),
        &backup_json(None),
        &replace_macros(),
        None,
        &keys,
    )
    .unwrap();
    assert!(result.restart_required);
    let path = result.safety_copy.expect("a safety copy is reported");
    let text = std::fs::read_to_string(&path).unwrap();
    // An ordinary, encrypted backup: no macro name is readable.
    assert!(restore::header(&text).unwrap().encrypted);
    assert!(!text.contains("\"Deploy\""));
    // Nothing is offered before the restore was applied.
    assert_eq!(notice_kind(dir.path(), &keys), None);
    assert_eq!(copies(dir.path()).len(), 1);

    boot(dir.path());
    assert_eq!(macro_names(dir.path()), vec!["Backup macro"]);
    let notice = safety_copy::notice(dir.path(), &keys).unwrap();
    assert_eq!(notice.kind, SafetyNoticeKind::Restored);
    assert_eq!(notice.record.source, "old-laptop.json");
    assert_eq!(notice.record.sections, vec!["Macros"]);
    assert!(!notice.record.credentials);
    assert_eq!(notice.path, path);

    let undo = safety_copy::undo(dir.path(), None, &keys).unwrap();
    assert!(undo.restart_required);
    boot(dir.path());
    let restored = read_doc(dir.path(), "macros.json");
    assert_eq!(macros(restored), macros(before));
    assert_eq!(
        notice_kind(dir.path(), &keys),
        Some(SafetyNoticeKind::Undone)
    );
    assert!(
        copies(dir.path()).is_empty(),
        "an applied undo drops the copy"
    );
    assert_eq!(keys.count(), 0, "and its key");
    // Undone once: nothing left to undo.
    safety_copy::dismiss(dir.path()).unwrap();
    assert!(safety_copy::undo(dir.path(), None, &keys).is_err());
}

#[test]
fn undo_removes_a_store_the_restore_created() {
    let dir = tempfile::tempdir().unwrap();
    populate(dir.path());
    std::fs::remove_file(dir.path().join("workspaces.json")).unwrap();
    let keys = Keys::default();
    let req = request(vec![choice(
        "workspaces",
        RestoreMode::Replace,
        ConflictStrategy::Skip,
    )]);
    restore_with_copy(dir.path(), &backup_json(None), &req, None, &keys).unwrap();
    boot(dir.path());
    assert!(!read_doc(dir.path(), "workspaces.json")["workspaces"]
        .as_array()
        .unwrap()
        .is_empty());

    safety_copy::undo(dir.path(), None, &keys).unwrap();
    boot(dir.path());
    let doc: Value = read_doc(dir.path(), "workspaces.json");
    assert!(doc["workspaces"].as_array().unwrap().is_empty());
}

#[test]
fn undo_takes_a_merge_back() {
    let dir = tempfile::tempdir().unwrap();
    populate(dir.path());
    let before = macro_names(dir.path());
    let keys = Keys::default();
    let req = request(vec![choice(
        "macros",
        RestoreMode::Merge,
        ConflictStrategy::Skip,
    )]);
    restore_with_copy(dir.path(), &backup_json(None), &req, None, &keys).unwrap();
    boot(dir.path());
    assert_eq!(macro_names(dir.path()).len(), before.len() + 1);

    safety_copy::undo(dir.path(), None, &keys).unwrap();
    boot(dir.path());
    assert_eq!(macro_names(dir.path()), before);
}

pub(super) fn credential_request() -> BackupRestoreRequest {
    BackupRestoreRequest {
        sections: replace_macros().sections,
        credentials: Some(ConflictStrategy::Overwrite),
    }
}

pub(super) fn credential_backup() -> String {
    backup_json(Some(sealed_vault(&[
        ("Local", BACKUP_SECRET),
        ("Other", ADDED_SECRET),
    ])))
}

pub(super) fn assert_no_plaintext_secret(dir: &Path) {
    for path in walk(dir) {
        let text = String::from_utf8_lossy(&std::fs::read(&path).unwrap()).to_string();
        for secret in [PREVIOUS_SECRET, BACKUP_SECRET, ADDED_SECRET] {
            assert!(!text.contains(secret), "{} holds a secret", path.display());
        }
    }
}

#[test]
fn undo_puts_master_password_credentials_back_and_removes_added_ones() {
    let dir = tempfile::tempdir().unwrap();
    populate(dir.path());
    let mgr = mp_manager(dir.path());
    mgr.set(&key("Local"), PREVIOUS_SECRET).unwrap();
    let keys = Keys::default();

    restore_with_copy(
        dir.path(),
        &credential_backup(),
        &credential_request(),
        Some(&mgr),
        &keys,
    )
    .unwrap();
    boot(dir.path());
    assert_eq!(
        mgr.get(&key("Local")).unwrap().as_deref(),
        Some(BACKUP_SECRET)
    );
    assert_eq!(
        mgr.get(&key("Other")).unwrap().as_deref(),
        Some(ADDED_SECRET)
    );
    assert!(
        safety_copy::notice(dir.path(), &keys)
            .unwrap()
            .record
            .credentials
    );
    assert_no_plaintext_secret(dir.path());

    safety_copy::undo(dir.path(), Some(&mgr), &keys).unwrap();
    boot(dir.path());
    assert_eq!(
        mgr.get(&key("Local")).unwrap().as_deref(),
        Some(PREVIOUS_SECRET)
    );
    assert_eq!(mgr.get(&key("Other")).unwrap(), None);
    assert_no_plaintext_secret(dir.path());
}

#[test]
fn undo_into_a_keychain_store_is_deferred_and_removes_added_ones() {
    let dir = tempfile::tempdir().unwrap();
    populate(dir.path());
    let store = KeychainStore::default();
    store.set(&key("Local"), PREVIOUS_SECRET).unwrap();
    let keys = Keys::default();

    restore_with_copy(
        dir.path(),
        &credential_backup(),
        &credential_request(),
        Some(&store),
        &keys,
    )
    .unwrap();
    boot(dir.path());
    assert!(apply_deferred_import(dir.path(), &store).is_none());
    assert_eq!(store.value("Local").as_deref(), Some(BACKUP_SECRET));
    assert_eq!(store.value("Other").as_deref(), Some(ADDED_SECRET));

    safety_copy::undo(dir.path(), Some(&store), &keys).unwrap();
    // Deferred: nothing changes before the stores were swapped in.
    assert_eq!(store.value("Local").as_deref(), Some(BACKUP_SECRET));
    boot(dir.path());
    assert!(apply_deferred_import(dir.path(), &store).is_none());
    assert_eq!(store.value("Local").as_deref(), Some(PREVIOUS_SECRET));
    assert_eq!(store.value("Other"), None);
    assert_no_plaintext_secret(dir.path());
}

#[test]
fn a_copy_that_cannot_be_saved_refuses_the_restore() {
    let dir = tempfile::tempdir().unwrap();
    populate(dir.path());
    let before = read_doc(dir.path(), "macros.json");
    let keys = Keys {
        fail_writes: true,
        ..Keys::default()
    };
    let err = restore_with_copy(
        dir.path(),
        &backup_json(None),
        &replace_macros(),
        None,
        &keys,
    )
    .unwrap_err();
    assert!(err.to_string().contains("safety copy"), "{err}");
    assert!(!dir.path().join(PENDING_DIR).exists());
    assert!(copies(dir.path()).is_empty());
    assert!(read_doc(dir.path(), &format!("{SAFETY_DIR}/{INDEX_FILE}"))
        .as_array()
        .unwrap()
        .is_empty());
    assert_eq!(read_doc(dir.path(), "macros.json"), before);
}

fn break_pending(dir: &Path) {
    std::fs::write(dir.join(PENDING_DIR).join(MANIFEST_FILE), "{ damaged").unwrap();
}

#[test]
fn a_failed_restore_swap_drops_its_copy() {
    let dir = tempfile::tempdir().unwrap();
    populate(dir.path());
    let keys = Keys::default();
    restore_with_copy(
        dir.path(),
        &backup_json(None),
        &replace_macros(),
        None,
        &keys,
    )
    .unwrap();
    break_pending(dir.path());
    assert!(apply_pending_restore(dir.path()).is_some());
    assert_eq!(notice_kind(dir.path(), &keys), None);
    assert!(copies(dir.path()).is_empty());
    assert_eq!(keys.count(), 0);
}

#[test]
fn an_interrupted_undo_can_be_undone_again() {
    let dir = tempfile::tempdir().unwrap();
    populate(dir.path());
    let before = read_doc(dir.path(), "macros.json");
    let keys = Keys::default();
    restore_with_copy(
        dir.path(),
        &backup_json(None),
        &replace_macros(),
        None,
        &keys,
    )
    .unwrap();
    boot(dir.path());

    // The undo is committed, then its swap fails at the next start.
    safety_copy::undo(dir.path(), None, &keys).unwrap();
    break_pending(dir.path());
    assert!(apply_pending_restore(dir.path()).is_some());
    assert_eq!(macro_names(dir.path()), vec!["Backup macro"]);
    assert_eq!(
        notice_kind(dir.path(), &keys),
        Some(SafetyNoticeKind::Restored)
    );
    assert_eq!(copies(dir.path()).len(), 1);

    // A start that dies before the swap still finds the committed undo.
    safety_copy::undo(dir.path(), None, &keys).unwrap();
    assert_eq!(copies(dir.path()).len(), 1, "the copy waits for the swap");
    boot(dir.path());
    assert_eq!(macros(read_doc(dir.path(), "macros.json")), macros(before));
}

#[test]
fn only_the_newest_copy_is_kept() {
    let dir = tempfile::tempdir().unwrap();
    populate(dir.path());
    let keys = Keys::default();
    let json = backup_json(None);
    restore_with_copy(dir.path(), &json, &replace_macros(), None, &keys).unwrap();
    boot(dir.path());
    let first = safety_copy::notice(dir.path(), &keys).unwrap().record;
    restore_with_copy(dir.path(), &json, &replace_macros(), None, &keys).unwrap();
    boot(dir.path());
    let second = safety_copy::notice(dir.path(), &keys).unwrap().record;
    assert_ne!(first.id, second.id);
    assert_eq!(copies(dir.path()), vec![second.file_name]);
    assert_eq!(keys.count(), 1);
}

#[test]
fn a_copy_older_than_the_retention_period_is_removed() {
    let dir = tempfile::tempdir().unwrap();
    populate(dir.path());
    let keys = Keys::default();
    restore_with_copy(
        dir.path(),
        &backup_json(None),
        &replace_macros(),
        None,
        &keys,
    )
    .unwrap();
    boot(dir.path());
    let notice_path = format!("{SAFETY_DIR}/{NOTICE_FILE}");
    let mut notice = read_doc(dir.path(), &notice_path);
    let old = chrono::Utc::now() - chrono::Duration::days(safety_copy::RETENTION_DAYS + 1);
    notice["record"]["createdAt"] = Value::String(old.to_rfc3339());
    write_doc(dir.path(), &notice_path, &notice);

    assert_eq!(notice_kind(dir.path(), &keys), None);
    assert!(copies(dir.path()).is_empty());
    assert_eq!(keys.count(), 0);
}

#[test]
fn dismissing_the_notice_keeps_the_copy_and_delete_removes_it() {
    let dir = tempfile::tempdir().unwrap();
    populate(dir.path());
    let keys = Keys::default();
    restore_with_copy(
        dir.path(),
        &backup_json(None),
        &replace_macros(),
        None,
        &keys,
    )
    .unwrap();
    boot(dir.path());
    safety_copy::dismiss(dir.path()).unwrap();
    assert_eq!(notice_kind(dir.path(), &keys), None);
    assert_eq!(
        copies(dir.path()).len(),
        1,
        "a closed notice keeps the copy"
    );
    assert!(safety_copy::undoable(dir.path()).is_some());

    safety_copy::delete(dir.path(), &keys);
    assert!(copies(dir.path()).is_empty());
    assert_eq!(keys.count(), 0);
    assert!(safety_copy::undoable(dir.path()).is_none());
}
