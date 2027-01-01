//! Safety copy of what a restore changes, and undoing a restore (#6811).
//!
//! Before a restore is applied, everything it is about to change is saved as an
//! ordinary backup file, `termihub-before-restore-<date>-<id>.json` in the
//! [`SAFETY_DIR`] folder of the config directory:
//!
//! - every chosen section as it is now (a section whose store does not exist
//!   yet is saved as the store's empty document, so undo removes it again);
//! - the current value of every credential the restore can write, and the keys
//!   of the ones that do not exist yet ([`super::BackupContents::absent_credentials`]),
//!   so undo removes what the restore added.
//!
//! The file is always **encrypted** like any backup and the credential vault
//! inside it is sealed like a vault export (Argon2id + AES-256-GCM). The
//! passphrase is a random 256-bit key ([`SafetyKeys`]): in master-password
//! mode it is wrapped with the vault key and kept beside the copy, so opening
//! the copy needs the master password; otherwise it is kept in the OS
//! credential store (see [`super::safety_keys`], #7673). No secret is ever on
//! disk in plaintext. The restore is refused when the copy cannot be saved,
//! unless the user turned it off.
//!
//! Crash safety reuses the restore's own commit (see [`super::commit`] and
//! [`super::pending`]):
//!
//! 1. The copy and its key are written before anything changes, and listed in
//!    an index ([`INDEX_FILE`]) first, so a crash never leaves one untracked.
//! 2. The committed restore names its copy ([`STAGED_RECORD_FILE`]). Only a
//!    successful swap at the next start turns it into the notice that offers
//!    **Undo restore**; a failed swap changed nothing and drops the copy.
//! 3. Undo is an ordinary restore of the copy, with Replace for the same parts,
//!    committed the same all-or-nothing way and naming the copy it undoes
//!    ([`STAGED_UNDO_FILE`]). Only its successful swap deletes the copy; an
//!    interrupted or failed undo leaves the copy and the notice in place, so
//!    the user can undo again.
//!
//! Retention: the newest copy is kept until the next restore is applied, or for
//! [`RETENTION_DAYS`] days, whichever comes first. Copies no notice refers to
//! (an abandoned restore, a superseded one) are deleted the next time the
//! notice is read, and so are their keys.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use termihub_core::util::quote_name::quote_name;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use tracing::{info, warn};
use zeroize::Zeroizing;

use super::commit::{apply_with, ApplyExtras, PENDING_DIR};
use super::restore::{self, OpenedBackup, PreparedRestore};
use super::{
    export, plugins, sections, BackupContents, BackupFile, BackupRestoreRequest,
    BackupRestoreResult, BackupSection, RestoreMode, SectionRestoreChoice, BACKUP_FORMAT_ID,
    BACKUP_FORMAT_VERSION, MAX_BACKUP_FILE_BYTES,
};
use crate::credential::biometric_slot::{KeyringSlot, SecretSlot};
use crate::credential::crypto::encrypt_with_password;
use crate::credential::keychain_namespace::KeychainNamespace;
use crate::credential::types::CredentialKey;
use crate::credential::vault::{self, ConflictStrategy, VaultError, VaultSecret};
use crate::credential::{CredentialStore, CredentialStoreStatus};
use crate::utils::fs::write_atomic;

pub use super::safety_keys::StoredSafetyKeys;

/// Folder in the config directory that holds the safety copies.
pub const SAFETY_DIR: &str = "restore-safety";
/// Every safety copy that exists (records only, no secrets).
pub const INDEX_FILE: &str = "copies.json";
/// The notice to show after a restart: a restore that can be undone, or an
/// undo that is done.
pub const NOTICE_FILE: &str = "notice.json";
/// Ids of safety-copy keys still to delete from the OS credential store.
pub const KEY_CLEANUP_FILE: &str = "key-cleanup.json";
/// A committed restore's record of its safety copy, in the pending directory.
pub const STAGED_RECORD_FILE: &str = "safety-copy.json";
/// A committed undo's record of the copy it puts back, in the pending directory.
pub const STAGED_UNDO_FILE: &str = "undo-of.json";
/// How long a safety copy is kept at most.
pub const RETENTION_DAYS: i64 = 30;
/// File-name prefix of every safety copy.
pub const FILE_PREFIX: &str = "termihub-before-restore-";

/// Base OS credential-store service of the safety-copy keys, namespaced per
/// build like every other termiHub keychain entry.
const KEYRING_SERVICE: &str = "termiHub-restore-safety-copy";
const KEY_LEN: usize = 32;

/// One saved safety copy. Names and labels only, no content and no secret.
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SafetyCopyRecord {
    /// Random id (a UUID); it also names the copy's key.
    pub id: String,
    /// The copy's file name in [`SAFETY_DIR`].
    pub file_name: String,
    /// RFC 3339 time the copy was saved.
    pub created_at: String,
    /// The backup that was restored (its file name), for the notice.
    pub source: String,
    /// Labels of the parts the copy holds.
    pub sections: Vec<String>,
    /// The copy also puts credentials back.
    pub credentials: bool,
}

/// What the notice after a restart is about.
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SafetyNoticeKind {
    /// A restore was applied and can be undone.
    Restored,
    /// A restore was undone.
    Undone,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredNotice {
    kind: SafetyNoticeKind,
    record: SafetyCopyRecord,
    /// The user closed the notice; the copy is kept all the same.
    #[serde(default)]
    dismissed: bool,
}

/// The one-time notice after a restore or an undo.
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RestoreSafetyNotice {
    pub kind: SafetyNoticeKind,
    pub record: SafetyCopyRecord,
    /// The folder that holds the safety copy ("Show safety copy").
    pub folder: String,
    /// The safety copy's full path; it is gone once a restore was undone.
    pub path: String,
    /// RFC 3339 time the retention rule deletes the safety copy (#7895).
    pub expires_at: String,
}

/// Where the safety-copy keys are kept. Abstracted so tests never touch the
/// real OS credential store.
pub trait SafetyKeys: Send + Sync {
    /// The slot of the key named `id`.
    fn slot(&self, id: &str) -> Box<dyn SecretSlot>;
}

/// The OS credential store (macOS Keychain, Windows Credential Manager,
/// Secret Service) as [`SafetyKeys`]. The shipped keys are
/// [`StoredSafetyKeys`], which use it outside master-password mode and for
/// copies saved before #7673.
pub struct KeyringSafetyKeys;

impl SafetyKeys for KeyringSafetyKeys {
    fn slot(&self, id: &str) -> Box<dyn SecretSlot> {
        Box::new(KeyringSlot::new(
            &KeychainNamespace::current().name(KEYRING_SERVICE),
            id,
        ))
    }
}

fn other(message: impl Into<String>) -> VaultError {
    VaultError::Other {
        message: message.into(),
    }
}

fn safety_dir(config_dir: &Path) -> PathBuf {
    config_dir.join(SAFETY_DIR)
}

/// A record is only trusted when its id is a UUID and its file a plain name of
/// a safety copy, so a damaged record can never point anywhere else.
fn valid(record: &SafetyCopyRecord) -> bool {
    uuid::Uuid::parse_str(&record.id).is_ok() && valid_file_name(&record.file_name)
}

fn valid_file_name(name: &str) -> bool {
    name.starts_with(FILE_PREFIX)
        && name.ends_with(".json")
        && Path::new(name).file_name().and_then(|n| n.to_str()) == Some(name)
}

/// The full path of a record's safety copy.
pub fn copy_path(config_dir: &Path, record: &SafetyCopyRecord) -> PathBuf {
    safety_dir(config_dir).join(&record.file_name)
}

fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    let text = std::fs::read_to_string(path).ok()?;
    match serde_json::from_str(&text) {
        Ok(value) => Some(value),
        Err(e) => {
            warn!("{} cannot be read: {e}", path.display());
            None
        }
    }
}

fn write_json<T: Serialize>(path: &Path, value: &T) -> anyhow::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    write_atomic(path, serde_json::to_string_pretty(value)?)
}

fn remove_file(path: &Path) {
    match std::fs::remove_file(path) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => warn!("Could not remove {}: {e}", path.display()),
    }
}

fn read_record(path: &Path) -> Option<SafetyCopyRecord> {
    read_json::<SafetyCopyRecord>(path).filter(valid)
}

/// Held across every read-modify-write of [`INDEX_FILE`], so two at once (an
/// undo and a delete, #10041) cannot save an older list over each other. The
/// locked sections only touch the index file and never call each other.
static INDEX_WRITES: Mutex<()> = Mutex::new(());
/// The same for [`KEY_CLEANUP_FILE`], so a queued key id is never lost.
static KEY_CLEANUP_WRITES: Mutex<()> = Mutex::new(());

/// Take `lock`. It guards nothing but a file, so a poisoned lock is safe to
/// reuse.
fn hold(lock: &'static Mutex<()>) -> MutexGuard<'static, ()> {
    lock.lock().unwrap_or_else(PoisonError::into_inner)
}

fn read_index(config_dir: &Path) -> Vec<SafetyCopyRecord> {
    read_json::<Vec<SafetyCopyRecord>>(&safety_dir(config_dir).join(INDEX_FILE))
        .unwrap_or_default()
        .into_iter()
        .filter(valid)
        .collect()
}

fn write_index(config_dir: &Path, records: &[SafetyCopyRecord]) -> anyhow::Result<()> {
    write_json(&safety_dir(config_dir).join(INDEX_FILE), &records)
}

fn read_notice(config_dir: &Path) -> Option<StoredNotice> {
    read_json::<StoredNotice>(&safety_dir(config_dir).join(NOTICE_FILE))
        .filter(|n| valid(&n.record))
}

fn write_notice(config_dir: &Path, kind: SafetyNoticeKind, record: &SafetyCopyRecord) {
    let notice = StoredNotice {
        kind,
        record: record.clone(),
        dismissed: false,
    };
    if let Err(e) = write_json(&safety_dir(config_dir).join(NOTICE_FILE), &notice) {
        warn!("Could not save the restore notice: {e:#}");
    }
}

fn queue_key_cleanup(config_dir: &Path, id: &str) {
    let path = safety_dir(config_dir).join(KEY_CLEANUP_FILE);
    let written = {
        let _writing = hold(&KEY_CLEANUP_WRITES);
        let mut ids: Vec<String> = read_json(&path).unwrap_or_default();
        if !ids.iter().any(|known| known == id) {
            ids.push(id.to_string());
        }
        write_json(&path, &ids)
    };
    if let Err(e) = written {
        warn!(
            key_id = id,
            "Could not queue a safety-copy key for deletion: {e:#}"
        );
    }
}

/// Delete a copy: its key is deleted or queued for deletion first, then the file goes,
/// then the record. Each step is idempotent.
fn retire(config_dir: &Path, record: &SafetyCopyRecord) {
    // A vault-wrapped key is a file and goes now; a keychain key is queued.
    if !super::safety_keys::remove_wrapped(config_dir, &record.id) {
        queue_key_cleanup(config_dir, &record.id);
    }
    drop_record(config_dir, record);
}

/// Delete a copy's file and record, leaving its key alone.
fn drop_record(config_dir: &Path, record: &SafetyCopyRecord) {
    remove_file(&copy_path(config_dir, record));
    let written = {
        let _writing = hold(&INDEX_WRITES);
        let index: Vec<SafetyCopyRecord> = read_index(config_dir)
            .into_iter()
            .filter(|r| r.id != record.id)
            .collect();
        write_index(config_dir, &index)
    };
    if let Err(e) = written {
        warn!("Could not update the list of safety copies: {e:#}");
    }
    info!(file = %record.file_name, "Removed a restore safety copy");
}

/// Delete every queued key the slots can reach; keep the rest queued.
fn run_key_cleanup(config_dir: &Path, keys: &dyn SafetyKeys) {
    let path = safety_dir(config_dir).join(KEY_CLEANUP_FILE);
    let _writing = hold(&KEY_CLEANUP_WRITES);
    let Some(ids) = read_json::<Vec<String>>(&path) else {
        return;
    };
    let remaining: Vec<String> = ids
        .into_iter()
        .filter(|id| uuid::Uuid::parse_str(id).is_ok())
        .filter(|id| match keys.slot(id).delete() {
            Ok(()) => false,
            Err(e) => {
                warn!(key_id = %id, "Could not delete a safety-copy key: {e:#}");
                true
            }
        })
        .collect();
    let outcome = if remaining.is_empty() {
        std::fs::remove_file(&path).map_err(anyhow::Error::from)
    } else {
        write_json(&path, &remaining)
    };
    if let Err(e) = outcome {
        warn!("Could not update the safety-copy key cleanup list: {e:#}");
    }
}

#[cfg(unix)]
fn owner_only(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    if let Err(e) = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)) {
        warn!("Could not restrict {}: {e}", path.display());
    }
}

#[cfg(not(unix))]
fn owner_only(_path: &Path) {}

fn not_saved(reason: impl std::fmt::Display) -> VaultError {
    other(format!(
        "termiHub could not save a safety copy of your current setup, so nothing was restored: \
         {reason}. To restore without a way back, turn off \"Save a safety copy first\"."
    ))
}

/// Every chosen section as it is now.
fn current_sections(
    config_dir: &Path,
    request: &BackupRestoreRequest,
) -> Result<(Vec<BackupSection>, Vec<String>), VaultError> {
    let mut out = Vec::new();
    let mut labels = Vec::new();
    for choice in &request.sections {
        if choice.id == plugins::SECTION_ID {
            match plugins::export_section(config_dir).map_err(not_saved)? {
                // A plugin left out would be removed by an undo.
                Some((_, warnings)) if !warnings.is_empty() => {
                    return Err(not_saved(warnings.join(" ")))
                }
                Some((section, _)) => out.push(section),
                None => out.push(plugins::empty_section()),
            }
            labels.push(plugins::LABEL.to_string());
            continue;
        }
        let spec = sections::spec(&choice.id)
            .ok_or_else(|| not_saved(format!("{} is not known", quote_name(&choice.id))))?;
        let mut warnings = Vec::new();
        let section = export::read_section(spec, config_dir, &mut warnings)
            .map_err(|e| not_saved(e.to_string()))?;
        // Something left out (a password still waiting for the credential
        // store) could not be put back by an undo.
        if !warnings.is_empty() {
            return Err(not_saved(warnings.join(" ")));
        }
        out.push(section.unwrap_or_else(|| BackupSection {
            id: spec.id.to_string(),
            schema_version: spec.current_version,
            data: spec.default_doc(),
            details: None,
        }));
        labels.push(spec.label.to_string());
    }
    Ok((out, labels))
}

/// The current values of every credential the restore can write, and the keys
/// it would add.
fn current_credentials(
    opened: &OpenedBackup,
    request: &BackupRestoreRequest,
    prepared: &PreparedRestore,
    store: Option<&dyn CredentialStore>,
) -> Result<(Vec<VaultSecret>, Vec<String>), VaultError> {
    let mut keys: Vec<CredentialKey> = Vec::new();
    if request.credentials.is_some() {
        if let Some(vault) = &opened.credentials {
            keys.extend(vault.entries.iter().map(|(key, _)| key.clone()));
        }
    }
    keys.extend(prepared.secrets.iter().map(|s| s.key.clone()));
    let mut previous: Vec<VaultSecret> = Vec::new();
    let mut absent: Vec<String> = Vec::new();
    if keys.is_empty() {
        return Ok((previous, absent));
    }
    // The restore writes no credential into a store that is not unlocked.
    let Some(store) = store.filter(|s| s.status() == CredentialStoreStatus::Unlocked) else {
        return Ok((previous, absent));
    };
    let mut seen = std::collections::HashSet::new();
    for key in keys {
        if !seen.insert(key.to_string()) {
            continue;
        }
        match store
            .get(&key)
            .map_err(|e| not_saved(format!("saved passwords could not be read: {e:#}")))?
        {
            Some(value) => previous.push((key, Zeroizing::new(value))),
            None => absent.push(key.to_string()),
        }
    }
    Ok((previous, absent))
}

/// Save the safety copy of everything `request` changes. Nothing is changed
/// yet; on error nothing is left behind.
pub(super) fn create(
    config_dir: &Path,
    opened: &OpenedBackup,
    request: &BackupRestoreRequest,
    prepared: &PreparedRestore,
    store: Option<&dyn CredentialStore>,
    keys: &dyn SafetyKeys,
    source: &str,
) -> Result<SafetyCopyRecord, VaultError> {
    let (backup_sections, labels) = current_sections(config_dir, request)?;
    let (previous, absent) = current_credentials(opened, request, prepared, store)?;

    let id = uuid::Uuid::new_v4().to_string();
    let mut raw = Zeroizing::new([0u8; KEY_LEN]);
    OsRng.fill_bytes(raw.as_mut());
    let passphrase = Zeroizing::new(BASE64.encode(raw.as_ref()));
    let now = chrono::Utc::now();
    let created_at = now.to_rfc3339();
    let has_credentials = !previous.is_empty() || !absent.is_empty();
    let credentials = if previous.is_empty() {
        None
    } else {
        Some(vault::seal(&previous, &passphrase, created_at.clone()).map_err(not_saved)?)
    };
    drop(previous);
    let contents = BackupContents {
        format: BACKUP_FORMAT_ID.to_string(),
        format_version: BACKUP_FORMAT_VERSION,
        created_at: created_at.clone(),
        sections: backup_sections,
        credentials,
        absent_credentials: absent,
    };
    let plaintext = Zeroizing::new(serde_json::to_vec(&contents).map_err(not_saved)?);
    drop(contents);
    let envelope = encrypt_with_password(&passphrase, &plaintext).map_err(not_saved)?;
    drop(plaintext);
    let file = BackupFile {
        format: BACKUP_FORMAT_ID.to_string(),
        format_version: BACKUP_FORMAT_VERSION,
        created_at: created_at.clone(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        platform: Some(super::current_platform().to_string()),
        encrypted: true,
        envelope: Some(envelope),
        contents: None,
    };
    let json = serde_json::to_string_pretty(&file).map_err(not_saved)?;
    if json.len() > MAX_BACKUP_FILE_BYTES {
        return Err(not_saved("it would be too large"));
    }

    let record = SafetyCopyRecord {
        file_name: format!(
            "{FILE_PREFIX}{}-{}.json",
            now.format("%Y-%m-%d-%H%M%S"),
            &id[..8]
        ),
        id,
        created_at,
        source: source.to_string(),
        sections: labels,
        credentials: has_credentials,
    };
    // Listed first, so a crash below never leaves an untracked copy or key.
    {
        let _writing = hold(&INDEX_WRITES);
        let mut index = read_index(config_dir);
        index.push(record.clone());
        write_index(config_dir, &index).map_err(|e| not_saved(format!("{e:#}")))?;
    }
    let slot = keys.slot(&record.id);
    if let Err(e) = slot.write(&passphrase) {
        // No key was kept, so there is none to delete.
        drop_record(config_dir, &record);
        return Err(not_saved(format!("its key could not be kept ({e:#})")));
    }
    let path = copy_path(config_dir, &record);
    if let Err(e) = write_atomic(&path, &json) {
        abandon(config_dir, &record, keys);
        return Err(not_saved(format!("{e:#}")));
    }
    owner_only(&path);
    info!(file = %record.file_name, "Saved a safety copy before restoring");
    Ok(record)
}

/// The restore did not go ahead: delete its safety copy and key now.
pub(super) fn abandon(config_dir: &Path, record: &SafetyCopyRecord, keys: &dyn SafetyKeys) {
    retire(config_dir, record);
    run_key_cleanup(config_dir, keys);
}

/// Name the safety copy in a staged restore, committed together with it.
pub(super) fn stage(staging: &Path, record: &SafetyCopyRecord) -> Result<(), VaultError> {
    write_json(&staging.join(STAGED_RECORD_FILE), record)
        .map_err(|e| other(format!("Could not stage the safety copy: {e:#}")))
}

/// Name the copy a staged undo puts back, committed together with it.
pub(super) fn stage_undo(staging: &Path, record: &SafetyCopyRecord) -> Result<(), VaultError> {
    write_json(&staging.join(STAGED_UNDO_FILE), record)
        .map_err(|e| other(format!("Could not stage the undo: {e:#}")))
}

/// A restore with a safety copy is applied: offer to undo it, and drop every
/// older copy (only the newest restore can be undone).
pub(super) fn restored(config_dir: &Path, record: &SafetyCopyRecord) {
    write_notice(config_dir, SafetyNoticeKind::Restored, record);
    for older in read_index(config_dir) {
        if older.id != record.id {
            retire(config_dir, &older);
        }
    }
}

/// A restore was undone: say so once, and drop the copy it put back.
pub(super) fn undone(config_dir: &Path, record: &SafetyCopyRecord) {
    write_notice(config_dir, SafetyNoticeKind::Undone, record);
    retire(config_dir, record);
}

/// Successful swap of a committed restore: hand its safety copy (or undo) on.
pub(super) fn promote(config_dir: &Path, pending: &Path) {
    if let Some(record) = read_record(&pending.join(STAGED_RECORD_FILE)) {
        restored(config_dir, &record);
    }
    if let Some(record) = read_record(&pending.join(STAGED_UNDO_FILE)) {
        undone(config_dir, &record);
    }
}

/// Failed swap: nothing changed, so a restore's safety copy is not needed. A
/// failed undo keeps its copy and notice, so the user can undo again.
pub(super) fn discard(config_dir: &Path, pending: &Path) {
    if let Some(record) = read_record(&pending.join(STAGED_RECORD_FILE)) {
        retire(config_dir, &record);
    }
}

/// When the retention rule deletes the copy; `None` for an unreadable date.
fn expires_at(record: &SafetyCopyRecord) -> Option<chrono::DateTime<chrono::Utc>> {
    chrono::DateTime::parse_from_rfc3339(&record.created_at)
        .ok()
        .map(|at| at.with_timezone(&chrono::Utc) + chrono::Duration::days(RETENTION_DAYS))
}

fn expired(record: &SafetyCopyRecord) -> bool {
    expires_at(record).is_none_or(|at| chrono::Utc::now() > at)
}

fn to_notice(config_dir: &Path, n: StoredNotice) -> RestoreSafetyNotice {
    RestoreSafetyNotice {
        kind: n.kind,
        folder: safety_dir(config_dir).display().to_string(),
        path: copy_path(config_dir, &n.record).display().to_string(),
        expires_at: expires_at(&n.record)
            .map(|at| at.to_rfc3339())
            .unwrap_or_default(),
        record: n.record,
    }
}

/// Apply the retention rule: keep only the copy the notice offers (while it is
/// younger than [`RETENTION_DAYS`]) and one a committed restore still names.
fn sweep(config_dir: &Path) {
    let notice = read_notice(config_dir);
    let mut keep: Vec<String> = Vec::new();
    if let Some(n) = &notice {
        if n.kind == SafetyNoticeKind::Restored {
            if expired(&n.record) || !copy_path(config_dir, &n.record).is_file() {
                remove_file(&safety_dir(config_dir).join(NOTICE_FILE));
            } else {
                keep.push(n.record.id.clone());
            }
        }
    }
    let pending = config_dir.join(PENDING_DIR);
    for staged in [STAGED_RECORD_FILE, STAGED_UNDO_FILE] {
        if let Some(record) = read_record(&pending.join(staged)) {
            keep.push(record.id);
        }
    }
    let index = read_index(config_dir);
    for record in &index {
        if !keep.contains(&record.id) {
            retire(config_dir, record);
        }
    }
    // Files and wrapped keys no record names (the index was lost) are
    // dropped too.
    let remaining = read_index(config_dir);
    let ids: Vec<String> = remaining.iter().map(|r| r.id.clone()).collect();
    super::safety_keys::sweep_wrapped(config_dir, &ids);
    let known: Vec<String> = remaining.into_iter().map(|r| r.file_name).collect();
    if let Ok(entries) = std::fs::read_dir(safety_dir(config_dir)) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if valid_file_name(&name) && !known.contains(&name) {
                remove_file(&entry.path());
            }
        }
    }
}

/// The notice to show after a restart, if any. Applies the retention rule and
/// deletes the keys of copies that are gone first.
pub fn notice(config_dir: &Path, keys: &dyn SafetyKeys) -> Option<RestoreSafetyNotice> {
    sweep(config_dir);
    run_key_cleanup(config_dir, keys);
    let n = read_notice(config_dir).filter(|n| !n.dismissed)?;
    Some(to_notice(config_dir, n))
}

/// The kept safety copy of the last restore, whether or not its notice was
/// closed, for Settings ▸ Backup & restore (#7895): the restore it undoes stays
/// undoable there until the retention rule removes the copy. Applies the
/// retention rule and deletes the keys of copies that are gone first, like
/// [`notice`].
pub fn kept(config_dir: &Path, keys: &dyn SafetyKeys) -> Option<RestoreSafetyNotice> {
    sweep(config_dir);
    run_key_cleanup(config_dir, keys);
    let n = read_notice(config_dir).filter(|n| n.kind == SafetyNoticeKind::Restored)?;
    Some(to_notice(config_dir, n))
}

/// The user has seen the notice. A restore's copy stays until the next
/// restore is applied or the retention period ends.
pub fn dismiss(config_dir: &Path) -> anyhow::Result<()> {
    let path = safety_dir(config_dir).join(NOTICE_FILE);
    match read_notice(config_dir) {
        Some(mut n) if n.kind == SafetyNoticeKind::Restored => {
            n.dismissed = true;
            write_json(&path, &n)
        }
        _ => match std::fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        },
    }
}

/// The user does not want the copy kept: delete it, its key and the notice.
pub fn delete(config_dir: &Path, keys: &dyn SafetyKeys) {
    if let Some(n) = read_notice(config_dir) {
        remove_file(&safety_dir(config_dir).join(NOTICE_FILE));
        retire(config_dir, &n.record);
    }
    run_key_cleanup(config_dir, keys);
}

/// The record of the restore the notice offers to undo.
pub fn undoable(config_dir: &Path) -> Option<SafetyCopyRecord> {
    read_notice(config_dir)
        .filter(|n| n.kind == SafetyNoticeKind::Restored)
        .map(|n| n.record)
}

/// Undo the last restore: restore its safety copy with Replace for the same
/// parts, put back the credentials it changed and remove the ones it added.
///
/// All-or-nothing like any restore; when `restartRequired` is set the stores
/// are swapped in at the next start, and the copy is deleted only once that
/// worked. `store` must be authorized for an import when the copy carries
/// credentials ([`SafetyCopyRecord::credentials`]).
pub fn undo(
    config_dir: &Path,
    store: Option<&dyn CredentialStore>,
    keys: &dyn SafetyKeys,
) -> Result<BackupRestoreResult, VaultError> {
    let record = undoable(config_dir).ok_or_else(|| other("There is no restore to undo."))?;
    let path = copy_path(config_dir, &record);
    let json = std::fs::read_to_string(&path)
        .map_err(|e| other(format!("The safety copy could not be read: {e}")))?;
    let passphrase = keys
        .slot(&record.id)
        .read()
        .map_err(|e| {
            other(format!(
                "The key of the safety copy could not be read: {e:#}"
            ))
        })?
        .ok_or_else(|| other("The key of the safety copy is missing."))?;
    let opened = restore::open(&json, Some(&passphrase))?;
    drop(passphrase);
    let request = BackupRestoreRequest {
        sections: opened
            .sections
            .iter()
            .map(|s| SectionRestoreChoice {
                id: s.id.clone(),
                mode: RestoreMode::Replace,
                conflicts: ConflictStrategy::Overwrite,
            })
            .collect(),
        credentials: opened
            .credentials
            .as_ref()
            .map(|_| ConflictStrategy::Overwrite),
    };
    let remove_credentials = opened
        .absent_credentials
        .iter()
        .filter_map(|k| CredentialKey::from_map_key(k))
        .collect();
    info!(file = %record.file_name, "Undoing the last backup restore");
    apply_with(
        &opened,
        config_dir,
        &request,
        store,
        ApplyExtras {
            safety_copy: None,
            undo_of: Some(record),
            remove_credentials,
        },
    )
}
