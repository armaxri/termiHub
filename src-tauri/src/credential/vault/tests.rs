//! Tests for the credential-vault export/import (PROD-063).

use std::path::Path;
use std::sync::{Arc, Mutex};

use anyhow::Result;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;

use std::collections::HashMap;

use zeroize::Zeroizing;

use super::import::{check_format_version, open, parse};
use super::*;
use crate::credential::crypto::{encrypt_with_password, Argon2Cost};
use crate::credential::os_auth::mock::{MockOutcome, MockVerifier};
use crate::credential::os_auth::{OsAuthError, OsAuthPurpose};
use crate::credential::store_name::{credential_store_name, StorePlatform};
use crate::credential::types::CredentialType;
use crate::credential::{CredentialStore, MasterPasswordStore};

const PASSPHRASE: &str = "correct horse battery staple";
const SECRET_A: &str = "sentinel-secret-alpha-7f3c";
const SECRET_B: &str = "sentinel-secret-bravo-19ad";

fn key(id: &str, t: CredentialType) -> CredentialKey {
    CredentialKey::new(id, t)
}

fn unlocked_store(dir: &Path) -> MasterPasswordStore {
    let store = MasterPasswordStore::new(dir.join("credentials.enc"));
    store.setup("master-pw").unwrap();
    store
}

fn sample_export() -> String {
    let entries: Vec<VaultSecret> = vec![
        (
            key("conn-a", CredentialType::Password),
            Zeroizing::new(SECRET_A.to_string()),
        ),
        (
            key("conn-b", CredentialType::KeyPassphrase),
            Zeroizing::new(SECRET_B.to_string()),
        ),
    ];
    to_json(&seal(&entries, PASSPHRASE, "2026-09-26T00:00:00+00:00".into()).unwrap()).unwrap()
}

/// Every file under `dir`, recursively, must not contain any of `needles`.
fn assert_no_plaintext_on_disk(dir: &Path, needles: &[&str]) {
    for entry in walk(dir) {
        let bytes = std::fs::read(&entry).unwrap();
        let text = String::from_utf8_lossy(&bytes);
        for needle in needles {
            assert!(
                !text.contains(needle),
                "plaintext secret found on disk in {}",
                entry.display()
            );
        }
    }
}

fn walk(dir: &Path) -> Vec<std::path::PathBuf> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            out.extend(walk(&path));
        } else {
            out.push(path);
        }
    }
    out
}

#[test]
fn round_trip_export_then_import_into_empty_store() {
    let src_dir = tempfile::tempdir().unwrap();
    let src = unlocked_store(src_dir.path());
    src.set(&key("conn-a", CredentialType::Password), SECRET_A)
        .unwrap();
    src.set(&key("conn-b", CredentialType::SudoPassword), SECRET_B)
        .unwrap();

    let entries = collect_entries(&src, &[]).unwrap();
    assert_eq!(entries.len(), 2);
    let json = to_json(&seal(&entries, PASSPHRASE, "t".into()).unwrap()).unwrap();
    assert!(!json.contains(SECRET_A) && !json.contains(SECRET_B));

    let dst_dir = tempfile::tempdir().unwrap();
    let dst = unlocked_store(dst_dir.path());
    let vault = open_json(&json, PASSPHRASE).unwrap();
    let result = apply_import(&vault, &dst, ConflictStrategy::Skip).unwrap();
    assert_eq!(result.imported_count, 2);

    dst.lock();
    dst.unlock("master-pw").unwrap();
    assert_eq!(
        dst.get(&key("conn-a", CredentialType::Password)).unwrap(),
        Some(SECRET_A.to_string())
    );
    assert_eq!(
        dst.get(&key("conn-b", CredentialType::SudoPassword))
            .unwrap(),
        Some(SECRET_B.to_string())
    );
}

#[test]
fn export_file_has_versioned_header_and_envelope() {
    let json = sample_export();
    let value: serde_json::Value = serde_json::from_str(&json).unwrap();
    assert_eq!(value["format"], VAULT_FORMAT_ID);
    assert_eq!(value["formatVersion"], VAULT_FORMAT_VERSION);
    assert_eq!(value["envelope"]["kdf"]["algorithm"], "argon2id");
    assert!(value["envelope"]["kdf"]["salt"].is_string());
    assert!(value["envelope"]["nonce"].is_string());
    assert!(value["envelope"]["version"].is_number());
    // No secret metadata in the clear.
    assert!(!json.contains("conn-a"));
    assert!(!json.contains(SECRET_A));
}

#[test]
fn export_is_sealed_with_the_current_argon2_cost() {
    // Outside cfg(test), `current()` is compile-time pinned to production.
    let file = parse(&sample_export()).unwrap();
    assert_eq!(
        Argon2Cost::from_kdf(&file.envelope.kdf).unwrap(),
        Argon2Cost::current()
    );
}

#[test]
fn wrong_passphrase_is_a_clear_typed_error() {
    let result = open_json(&sample_export(), "not the right passphrase");
    assert!(matches!(result, Err(VaultError::WrongPassphrase { .. })));
}

#[test]
fn tampered_ciphertext_fails_authentication() {
    let mut file = parse(&sample_export()).unwrap();
    let mut data = BASE64.decode(&file.envelope.data).unwrap();
    data[0] ^= 0x01;
    file.envelope.data = BASE64.encode(data);
    assert!(matches!(
        open(&file, PASSPHRASE),
        Err(VaultError::WrongPassphrase { .. })
    ));
}

#[test]
fn tampered_header_is_detected() {
    // A header bumped to an unreadable version is rejected up-front ...
    let mut value: serde_json::Value = serde_json::from_str(&sample_export()).unwrap();
    value["formatVersion"] = serde_json::json!(VAULT_FORMAT_VERSION + 1);
    assert!(matches!(
        open_json(&value.to_string(), PASSPHRASE),
        Err(VaultError::UnsupportedVersion { .. })
    ));

    // ... and a header whose format id no longer matches is not a vault.
    let mut value: serde_json::Value = serde_json::from_str(&sample_export()).unwrap();
    value["format"] = serde_json::json!("something-else");
    assert!(matches!(
        open_json(&value.to_string(), PASSPHRASE),
        Err(VaultError::InvalidFile { .. })
    ));
}

/// Seal an arbitrary payload JSON into an otherwise-valid v1 file.
fn file_with_payload(payload: serde_json::Value) -> VaultExportFile {
    VaultExportFile {
        format: VAULT_FORMAT_ID.into(),
        format_version: VAULT_FORMAT_VERSION,
        created_at: "t".into(),
        envelope: encrypt_with_password(PASSPHRASE, payload.to_string().as_bytes()).unwrap(),
    }
}

#[test]
fn header_payload_mismatch_is_rejected() {
    // The header is in the clear; the sealed payload repeats the format
    // version, so a header that disagrees with it means the file was edited.
    let file = file_with_payload(serde_json::json!({
        "format": VAULT_FORMAT_ID,
        "formatVersion": VAULT_FORMAT_VERSION + 7,
        "entries": []
    }));
    assert!(matches!(
        open(&file, PASSPHRASE),
        Err(VaultError::InvalidFile { .. })
    ));
}

#[test]
fn newer_and_too_old_format_versions_are_rejected() {
    assert!(matches!(
        check_format_version(VAULT_FORMAT_VERSION + 1),
        Err(VaultError::UnsupportedVersion { ref message }) if message.contains("newer")
    ));
    assert!(matches!(
        check_format_version(MIN_SUPPORTED_VAULT_FORMAT_VERSION - 1),
        Err(VaultError::UnsupportedVersion { ref message }) if message.contains("no longer")
    ));
    assert!(check_format_version(VAULT_FORMAT_VERSION).is_ok());
}

#[test]
fn newer_envelope_version_is_reported_as_unsupported() {
    let mut file = parse(&sample_export()).unwrap();
    file.envelope.version += 1;
    assert!(matches!(
        open(&file, PASSPHRASE),
        Err(VaultError::UnsupportedVersion { .. })
    ));
}

#[test]
fn non_vault_json_is_invalid_file() {
    assert!(matches!(
        parse("{\"version\":\"2\",\"children\":[]}"),
        Err(VaultError::InvalidFile { .. })
    ));
    assert!(matches!(
        parse("not json"),
        Err(VaultError::InvalidFile { .. })
    ));
}

#[test]
fn oversized_file_is_rejected_before_parsing() {
    let huge = " ".repeat(MAX_VAULT_FILE_BYTES + 1);
    assert!(matches!(parse(&huge), Err(VaultError::InvalidFile { .. })));
}

fn store_with_existing(dir: &Path) -> MasterPasswordStore {
    let store = unlocked_store(dir);
    store
        .set(&key("conn-a", CredentialType::Password), "existing-a")
        .unwrap();
    store
        .set(&key("conn-b", CredentialType::KeyPassphrase), SECRET_B)
        .unwrap();
    store
}

#[test]
fn preview_reports_new_unchanged_conflicts_and_unknown_owners() {
    let dir = tempfile::tempdir().unwrap();
    let store = store_with_existing(dir.path());
    let mut extra_entries = open_json(&sample_export(), PASSPHRASE).unwrap();
    extra_entries.entries.push((
        key("conn-c", CredentialType::Password),
        Zeroizing::new("brand-new".to_string()),
    ));

    let owners: HashMap<String, String> = [
        ("conn-a".to_string(), "Prod DB".to_string()),
        ("conn-b".to_string(), "Router".to_string()),
    ]
    .into_iter()
    .collect();
    let preview = plan_import(
        &extra_entries,
        &store,
        &StorageMode::MasterPassword,
        &owners,
    )
    .unwrap();

    assert_eq!(preview.total_count, 3);
    assert_eq!(preview.new_count, 1);
    assert_eq!(preview.unchanged_count, 1);
    assert_eq!(preview.conflict_count, 1);
    assert_eq!(
        preview.conflicts,
        vec![VaultConflict {
            connection_id: "conn-a".into(),
            credential_type: "password".into(),
            owner_name: Some("Prod DB".into()),
        }]
    );
    assert_eq!(preview.unknown_owner_count, 1);
    assert_eq!(preview.target_mode, "master_password");
    // The preview must not carry any secret value.
    let json = serde_json::to_string(&preview).unwrap();
    assert!(!json.contains(SECRET_A) && !json.contains("existing-a"));
}

#[test]
fn skip_strategy_keeps_existing_values() {
    let dir = tempfile::tempdir().unwrap();
    let store = store_with_existing(dir.path());
    let vault = open_json(&sample_export(), PASSPHRASE).unwrap();

    let result = apply_import(&vault, &store, ConflictStrategy::Skip).unwrap();
    assert_eq!(
        result,
        VaultImportResult {
            imported_count: 0,
            overwritten_count: 0,
            skipped_count: 1,
            unchanged_count: 1,
        }
    );
    assert_eq!(
        store.get(&key("conn-a", CredentialType::Password)).unwrap(),
        Some("existing-a".to_string())
    );
}

#[test]
fn overwrite_strategy_replaces_conflicts() {
    let dir = tempfile::tempdir().unwrap();
    let store = store_with_existing(dir.path());
    let vault = open_json(&sample_export(), PASSPHRASE).unwrap();

    let result = apply_import(&vault, &store, ConflictStrategy::Overwrite).unwrap();
    assert_eq!(result.overwritten_count, 1);
    assert_eq!(result.unchanged_count, 1);
    assert_eq!(
        store.get(&key("conn-a", CredentialType::Password)).unwrap(),
        Some(SECRET_A.to_string())
    );
}

#[test]
fn wrong_passphrase_writes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let store = unlocked_store(dir.path());
    let before = std::fs::read(dir.path().join("credentials.enc")).unwrap();

    assert!(open_json(&sample_export(), "wrong wrong wrong").is_err());

    assert!(store.list_keys().unwrap().is_empty());
    assert_eq!(
        std::fs::read(dir.path().join("credentials.enc")).unwrap(),
        before
    );
}

/// A store whose `set` fails on a chosen key, to prove the batch is
/// all-or-nothing through the default `set_many` rollback.
struct FlakyStore {
    map: Mutex<HashMap<String, String>>,
    fail_on: String,
}

impl CredentialStore for FlakyStore {
    fn get(&self, key: &CredentialKey) -> Result<Option<String>> {
        Ok(self.map.lock().unwrap().get(&key.to_string()).cloned())
    }
    fn set(&self, key: &CredentialKey, value: &str) -> Result<()> {
        if key.to_string() == self.fail_on {
            anyhow::bail!("simulated write failure");
        }
        self.map
            .lock()
            .unwrap()
            .insert(key.to_string(), value.to_string());
        Ok(())
    }
    fn remove(&self, key: &CredentialKey) -> Result<()> {
        self.map.lock().unwrap().remove(&key.to_string());
        Ok(())
    }
    fn remove_all_for_connection(&self, _connection_id: &str) -> Result<()> {
        Ok(())
    }
    fn list_keys(&self) -> Result<Vec<CredentialKey>> {
        Ok(Vec::new())
    }
    fn status(&self) -> CredentialStoreStatus {
        CredentialStoreStatus::Unlocked
    }
}

#[test]
fn failed_write_mid_import_rolls_back_everything() {
    let store = FlakyStore {
        map: Mutex::new(
            [("conn-a:password".to_string(), "existing-a".to_string())]
                .into_iter()
                .collect(),
        ),
        fail_on: "conn-b:key_passphrase".to_string(),
    };
    let vault = open_json(&sample_export(), PASSPHRASE).unwrap();

    let result = apply_import(&vault, &store, ConflictStrategy::Overwrite);
    assert!(result.is_err());
    let map = store.map.lock().unwrap();
    assert_eq!(
        map.get("conn-a:password").map(String::as_str),
        Some("existing-a"),
        "the already-overwritten entry must be restored"
    );
    assert!(!map.contains_key("conn-b:key_passphrase"));
}

#[test]
fn no_plaintext_reaches_disk_during_export_and_import() {
    let src_dir = tempfile::tempdir().unwrap();
    let src = unlocked_store(src_dir.path());
    src.set(&key("conn-a", CredentialType::Password), SECRET_A)
        .unwrap();
    let entries = collect_entries(&src, &[]).unwrap();
    let before: Vec<_> = walk(src_dir.path());
    let json = to_json(&seal(&entries, PASSPHRASE, "t".into()).unwrap()).unwrap();
    // Export produces text only — no new files, no temp artifacts.
    assert_eq!(walk(src_dir.path()), before);
    assert!(!json.contains(SECRET_A));
    assert_no_plaintext_on_disk(src_dir.path(), &[SECRET_A]);

    let dst_dir = tempfile::tempdir().unwrap();
    let dst = unlocked_store(dst_dir.path());
    let vault = open_json(&json, PASSPHRASE).unwrap();
    apply_import(&vault, &dst, ConflictStrategy::Overwrite).unwrap();
    // Only the encrypted store file exists afterwards (no leftover temp).
    assert_eq!(
        walk(dst_dir.path()),
        vec![dst_dir.path().join("credentials.enc")]
    );
    assert_no_plaintext_on_disk(dst_dir.path(), &[SECRET_A]);
}

#[test]
fn collect_entries_probes_known_owner_ids() {
    // The OS keychain lists no keys; saved connection/agent ids are probed.
    let store = FlakyStore {
        map: Mutex::new(
            [
                ("conn-x:password".to_string(), "x".to_string()),
                ("agent-1:key_passphrase".to_string(), "y".to_string()),
            ]
            .into_iter()
            .collect(),
        ),
        fail_on: String::new(),
    };
    let entries = collect_entries(&store, &["conn-x".to_string(), "agent-1".to_string()]).unwrap();
    let keys: Vec<String> = entries.iter().map(|(k, _)| k.to_string()).collect();
    assert_eq!(keys, vec!["agent-1:key_passphrase", "conn-x:password"]);
}

#[test]
fn keychain_export_includes_non_connection_credentials() {
    // #3434: the file editor saves `sudo_password` under a host label, which
    // is no saved connection id. The keychain lists it from its key index.
    let _mock = crate::credential::os_keychain::test_support::install_mock();
    let dir = tempfile::tempdir().unwrap();
    let store = crate::credential::OsKeychainStore::with_index_file(
        dir.path()
            .join(crate::credential::keychain_index::FILE_NAME),
    );
    store
        .set(&key("conn-x", CredentialType::Password), "conn-secret")
        .unwrap();
    store
        .set(
            &key("db.example.com", CredentialType::SudoPassword),
            "sudo-secret",
        )
        .unwrap();
    store
        .set(
            &key("agent-graphical:agent-1:rdp-1", CredentialType::Password),
            "rdp-secret",
        )
        .unwrap();

    let entries = collect_entries(&store, &["conn-x".to_string()]).unwrap();
    let keys: Vec<String> = entries.iter().map(|(k, _)| k.to_string()).collect();
    assert_eq!(
        keys,
        vec![
            "agent-graphical:agent-1:rdp-1:password",
            "conn-x:password",
            "db.example.com:sudo_password",
        ]
    );
}

#[test]
fn keychain_export_seeds_items_that_predate_the_index() {
    // The export triggers the on-demand seed: items written before the index
    // existed (a known owner's key, and an agent graphical secret recorded as
    // a candidate when its agent was listed) are exported and indexed.
    let _mock = crate::credential::os_keychain::test_support::install_mock();
    let dir = tempfile::tempdir().unwrap();
    let store = crate::credential::OsKeychainStore::with_index_file(
        dir.path()
            .join(crate::credential::keychain_index::FILE_NAME),
    );
    let conn = key("conn-x", CredentialType::KeyPassphrase);
    let graphical = key("agent-graphical:agent-1:vnc-1", CredentialType::Password);
    store.set(&conn, "phrase").unwrap();
    store.set(&graphical, "vnc-secret").unwrap();
    store.forget_index_for_test();
    store.note_key_candidates(std::slice::from_ref(&graphical));

    let entries = collect_entries(&store, &["conn-x".to_string()]).unwrap();
    let keys: Vec<String> = entries.iter().map(|(k, _)| k.to_string()).collect();
    assert_eq!(keys, vec![graphical.to_string(), conn.to_string()]);

    let mut indexed: Vec<String> = store
        .list_keys()
        .unwrap()
        .iter()
        .map(ToString::to_string)
        .collect();
    indexed.sort();
    assert_eq!(indexed, keys);
}

#[test]
fn export_passphrase_rules() {
    assert!(matches!(
        validate_export_passphrase("short", None),
        Err(VaultError::WeakPassphrase { .. })
    ));
    assert!(matches!(
        validate_export_passphrase("same-as-master-pw", Some("same-as-master-pw")),
        Err(VaultError::WeakPassphrase { .. })
    ));
    assert!(validate_export_passphrase(PASSPHRASE, Some("master-pw")).is_ok());
}

#[test]
fn duplicate_and_unknown_type_entries_are_rejected() {
    let file = file_with_payload(serde_json::json!({
        "format": VAULT_FORMAT_ID,
        "formatVersion": VAULT_FORMAT_VERSION,
        "entries": [
            {"connectionId": "c", "credentialType": "password", "value": "1"},
            {"connectionId": "c", "credentialType": "password", "value": "2"}
        ]
    }));
    assert!(matches!(
        open(&file, PASSPHRASE),
        Err(VaultError::InvalidFile { .. })
    ));

    let file = file_with_payload(serde_json::json!({
        "format": VAULT_FORMAT_ID,
        "formatVersion": VAULT_FORMAT_VERSION,
        "entries": [{"connectionId": "c", "credentialType": "totp_seed", "value": "1"}]
    }));
    assert!(matches!(
        open(&file, PASSPHRASE),
        Err(VaultError::UnsupportedVersion { .. })
    ));
}

// --- authorization (re-auth, locked store) ---

fn mp_manager(dir: &Path) -> CredentialManager {
    let mgr = CredentialManager::new(StorageMode::MasterPassword, dir.to_path_buf());
    mgr.with_master_password_store(|s| s.setup("master-pw"))
        .unwrap()
        .unwrap();
    mgr
}

#[test]
fn export_refused_when_store_locked() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = mp_manager(dir.path());
    mgr.with_master_password_store(|s| s.lock()).unwrap();
    assert!(matches!(
        authorize_export(&mgr, Some("master-pw")),
        Err(VaultError::StoreLocked { .. })
    ));
}

#[test]
fn export_requires_correct_master_password() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = mp_manager(dir.path());
    assert!(matches!(
        authorize_export(&mgr, None),
        Err(VaultError::WrongMasterPassword { .. })
    ));
    assert!(matches!(
        authorize_export(&mgr, Some("nope")),
        Err(VaultError::WrongMasterPassword { .. })
    ));
    assert!(authorize_export(&mgr, Some("master-pw")).is_ok());
}

#[test]
fn export_and_import_refused_without_a_store() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = CredentialManager::new(StorageMode::None, dir.path().to_path_buf());
    assert!(matches!(
        authorize_export(&mgr, None),
        Err(VaultError::StoreUnavailable { .. })
    ));
    assert!(matches!(
        authorize_import(&mgr),
        Err(VaultError::StoreUnavailable { .. })
    ));
}

// --- OS-keychain export re-authentication (#3433) ---

fn keychain_manager(dir: &Path, verifier: Arc<MockVerifier>) -> CredentialManager {
    CredentialManager::new(StorageMode::OsKeychain, dir.to_path_buf())
        .with_os_auth(Box::new(verifier))
}

#[test]
fn keychain_export_refused_when_os_verification_unavailable() {
    // No OS verification (e.g. Linux AppImage) → the export stays blocked, with the
    // OS reason, and no prompt is attempted (#3433).
    let dir = tempfile::tempdir().unwrap();
    let verifier = Arc::new(MockVerifier::unavailable());
    let mgr = keychain_manager(dir.path(), verifier.clone());
    let err = authorize_export(&mgr, None).unwrap_err();
    let VaultError::ReauthUnavailable { message } = err else {
        panic!("expected reauthUnavailable, got {err:?}");
    };
    // Names this platform's store and only the mock's method (#7192).
    assert!(
        message.starts_with(&keychain_export_unavailable_message(
            "Mock ID",
            system_store_name()
        )),
        "{message}"
    );
    assert!(!message.contains(" OS Keychain"), "{message}");
    assert!(!message.contains("polkit"), "{message}");
    assert!(message.contains("mock verifier is unavailable"));
    assert!(
        verifier.calls().is_empty(),
        "must not prompt when unavailable"
    );
    // Supplying some password does not bypass the refusal.
    assert!(matches!(
        authorize_export(&mgr, Some("anything")),
        Err(VaultError::ReauthUnavailable { .. })
    ));
}

#[test]
fn the_default_verifier_keeps_keychain_export_blocked_in_tests() {
    // The platform verifier is never live in unit tests: keychain export
    // fails closed rather than prompting or silently succeeding.
    let dir = tempfile::tempdir().unwrap();
    let mgr = CredentialManager::new(StorageMode::OsKeychain, dir.path().to_path_buf());
    assert!(matches!(
        authorize_export(&mgr, None),
        Err(VaultError::ReauthUnavailable { .. })
    ));
}

#[test]
fn keychain_export_allowed_after_successful_os_verification() {
    let dir = tempfile::tempdir().unwrap();
    let verifier = Arc::new(MockVerifier::succeeding(1, None));
    let mgr = keychain_manager(dir.path(), verifier.clone());
    assert_eq!(authorize_export(&mgr, None), Ok(()));
    assert_eq!(
        verifier.calls(),
        vec![(
            OsAuthPurpose::ReauthExport,
            EXPORT_REAUTH_REASON.to_string()
        )]
    );
}

#[test]
fn keychain_export_prompts_every_time_without_caching() {
    let dir = tempfile::tempdir().unwrap();
    let verifier = Arc::new(MockVerifier::succeeding(1, None));
    let mgr = keychain_manager(dir.path(), verifier.clone());
    assert!(authorize_export(&mgr, None).is_ok());
    // The first success must not authorize a second export.
    verifier.push(MockOutcome::Error(OsAuthError::Cancelled));
    assert!(matches!(
        authorize_export(&mgr, None),
        Err(VaultError::ReauthFailed { .. })
    ));
    assert_eq!(verifier.calls().len(), 2);
}

#[test]
fn keychain_export_refused_when_os_verification_cancelled_or_failed() {
    let dir = tempfile::tempdir().unwrap();
    let verifier = Arc::new(MockVerifier::new([
        MockOutcome::Error(OsAuthError::Cancelled),
        MockOutcome::Error(OsAuthError::Failed("wrong finger".into())),
        MockOutcome::Error(OsAuthError::Other("boom".into())),
        MockOutcome::Error(OsAuthError::Unavailable("lid closed".into())),
    ]));
    let mgr = keychain_manager(dir.path(), verifier.clone());

    let cancelled = authorize_export(&mgr, None).unwrap_err();
    assert!(
        matches!(&cancelled, VaultError::ReauthFailed { message } if message.contains("cancelled"))
    );
    let failed = authorize_export(&mgr, None).unwrap_err();
    assert!(
        matches!(&failed, VaultError::ReauthFailed { message } if message.contains("wrong finger"))
    );
    let other = authorize_export(&mgr, None).unwrap_err();
    assert!(matches!(other, VaultError::ReauthFailed { .. }));
    let unavailable = authorize_export(&mgr, None).unwrap_err();
    assert!(
        matches!(&unavailable, VaultError::ReauthUnavailable { message } if message.contains("lid closed"))
    );
    // With no scripted outcome left the mock fails — never a silent success.
    assert!(authorize_export(&mgr, None).is_err());
}

#[test]
fn master_password_export_never_uses_os_verification() {
    let dir = tempfile::tempdir().unwrap();
    let verifier = Arc::new(MockVerifier::succeeding(5, None));
    let mgr = CredentialManager::new(StorageMode::MasterPassword, dir.path().to_path_buf())
        .with_os_auth(Box::new(verifier.clone()));
    mgr.with_master_password_store(|s| s.setup("master-pw"))
        .unwrap()
        .unwrap();
    // OS verification cannot stand in for the master password.
    assert!(matches!(
        authorize_export(&mgr, None),
        Err(VaultError::WrongMasterPassword { .. })
    ));
    assert!(authorize_export(&mgr, Some("master-pw")).is_ok());
    assert!(verifier.calls().is_empty());
}

#[test]
fn keychain_export_message_names_each_platform_store_and_method() {
    // Word-for-word with the frontend's keychainExportUnavailableReason (#7192).
    assert_eq!(
        keychain_export_unavailable_message(
            "Touch ID",
            credential_store_name(StorePlatform::MacOs)
        ),
        "Exporting from the macOS Keychain requires Touch ID, which is not available on this \
         computer."
    );
    assert_eq!(
        keychain_export_unavailable_message(
            "Windows Hello",
            credential_store_name(StorePlatform::Windows)
        ),
        "Exporting from Windows Credential Manager requires Windows Hello, which is not \
         available on this computer."
    );
    assert_eq!(
        keychain_export_unavailable_message("polkit", credential_store_name(StorePlatform::Other)),
        "Exporting from the Secret Service keyring requires polkit, which is not available on \
         this computer."
    );
}

#[test]
fn keychain_export_message_falls_back_when_the_method_is_unnamed() {
    assert_eq!(
        keychain_export_unavailable_message("  ", credential_store_name(StorePlatform::Other)),
        "Exporting from the Secret Service keyring requires system authentication, which is \
         not available on this computer."
    );
}

#[test]
fn keychain_export_unavailable_mid_prompt_names_the_store_and_method() {
    // The capability changes between the check and the prompt (#7192).
    let dir = tempfile::tempdir().unwrap();
    let verifier = Arc::new(MockVerifier::new([MockOutcome::Error(
        OsAuthError::Unavailable("lid closed".into()),
    )]));
    let mgr = keychain_manager(dir.path(), verifier);
    let VaultError::ReauthUnavailable { message } = authorize_export(&mgr, None).unwrap_err()
    else {
        panic!("expected reauthUnavailable");
    };
    let expected = format!(
        "{} lid closed",
        keychain_export_unavailable_message("Mock ID", system_store_name())
    );
    assert_eq!(message, expected);
}

#[test]
fn import_refusal_names_this_platforms_store() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = CredentialManager::new(StorageMode::None, dir.path().to_path_buf());
    let Err(VaultError::StoreUnavailable { message }) = authorize_import(&mgr) else {
        panic!("expected storeUnavailable");
    };
    assert!(message.contains(system_store_name().label), "{message}");
    assert!(!message.contains(" OS Keychain"), "{message}");
}

#[test]
fn reauth_failed_serializes_with_stable_kind() {
    let value = serde_json::to_value(VaultError::ReauthFailed {
        message: "m".into(),
    })
    .unwrap();
    assert_eq!(value["kind"], "reauthFailed");
}

#[test]
fn import_allowed_in_os_keychain_mode() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = CredentialManager::new(StorageMode::OsKeychain, dir.path().to_path_buf());
    assert!(authorize_import(&mgr).is_ok());
}

#[test]
fn reauth_unavailable_serializes_with_stable_kind() {
    let value = serde_json::to_value(VaultError::ReauthUnavailable {
        message: "m".into(),
    })
    .unwrap();
    assert_eq!(value["kind"], "reauthUnavailable");
}

#[test]
fn import_refused_when_store_locked() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = mp_manager(dir.path());
    mgr.with_master_password_store(|s| s.lock()).unwrap();
    assert!(matches!(
        authorize_import(&mgr),
        Err(VaultError::StoreLocked { .. })
    ));
}

#[test]
fn import_into_manager_goes_to_current_mode() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = mp_manager(dir.path());
    authorize_import(&mgr).unwrap();
    let vault = open_json(&sample_export(), PASSPHRASE).unwrap();
    apply_import(&vault, &mgr, ConflictStrategy::Skip).unwrap();
    assert_eq!(
        mgr.get(&key("conn-a", CredentialType::Password)).unwrap(),
        Some(SECRET_A.to_string())
    );
}

#[test]
fn vault_error_serializes_with_stable_kind() {
    let value = serde_json::to_value(VaultError::WrongPassphrase {
        message: "m".into(),
    })
    .unwrap();
    assert_eq!(value["kind"], "wrongPassphrase");
    assert_eq!(value["message"], "m");
}

/// An export file made by an older termiHub (Settings ▸ Security ▸ Export vault,
/// removed by #5860) still restores: Backup & restore keeps a way to read it.
#[test]
fn an_export_made_by_an_older_termihub_still_opens() {
    let json = include_str!("../../../../tests/fixtures/credentials/older-export.json");
    let vault = open_json(json, "older export passphrase 5860").unwrap();
    assert_eq!(vault.entries.len(), 1);
    assert_eq!(
        vault.entries[0].0,
        key("named-credential:nc-older-export", CredentialType::Password)
    );
    assert_eq!(vault.entries[0].1.as_str(), "older-export-secret-5860");
}
