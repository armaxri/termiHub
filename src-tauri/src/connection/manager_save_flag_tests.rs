//! "Save credentials" has one meaning (#6963): the flag decides whether a
//! stored password / key passphrase exists and is used. Unticking removes the
//! secret, a prompt-saved secret turns the flag on, and connections that hold
//! a secret without the flag are migrated to have it.

use std::path::Path;
use std::sync::Arc;

use serde_json::json;

use super::*;
use crate::connection::recording_credential_store::RecordingStore;
use crate::connection::settings::ExternalFileConfig;
use crate::terminal::backend::ConnectionConfig;

const SECRET: &str = "s3cret-never-logged";
const AUTH_METHODS: [&str; 2] = ["password", "key"];

fn manager(dir: &Path, store: &Arc<RecordingStore>) -> ConnectionManager {
    ConnectionManager::new_for_test(dir, store.clone()).unwrap()
}

fn ssh(name: &str, auth: &str, save: Option<bool>) -> SavedConnection {
    let mut settings = json!({"host": "h", "username": "u", "authMethod": auth});
    if let Some(save) = save {
        settings["savePassword"] = json!(save);
    }
    SavedConnection {
        favorite: false,
        extra: Default::default(),
        icon: None,
        icon_color: None,
        icon_emoji: None,
        description: None,
        last_used_at: None,
        id: format!("conn-{name}"),
        name: name.to_string(),
        config: ConnectionConfig {
            type_id: "ssh".to_string(),
            settings,
        },
        folder_id: None,
        terminal_options: None,
        source_file: None,
    }
}

fn secret_type(auth: &str) -> CredentialType {
    if auth == "key" {
        CredentialType::KeyPassphrase
    } else {
        CredentialType::Password
    }
}

fn stored_flag(mgr: &ConnectionManager, id: &str) -> Option<bool> {
    mgr.get_all()
        .unwrap()
        .connections
        .iter()
        .find(|c| c.id == id)
        .and_then(|c| c.config.settings.get("savePassword"))
        .and_then(|v| v.as_bool())
}

/// Save `name` with the flag on and a typed secret; returns its id.
fn save_with_secret(mgr: &ConnectionManager, name: &str, auth: &str) -> String {
    let mut conn = ssh(name, auth, Some(true));
    conn.config.settings["password"] = json!(SECRET);
    mgr.save_connection(conn).unwrap()
}

fn resave(mgr: &ConnectionManager, id: &str, save: bool) {
    let mut conn = mgr
        .get_all()
        .unwrap()
        .connections
        .into_iter()
        .find(|c| c.id == id)
        .unwrap();
    conn.config.settings["savePassword"] = json!(save);
    mgr.save_connection(conn).unwrap();
}

// ── unticking forgets ───────────────────────────────────────────────────────

#[test]
fn unticking_save_removes_the_stored_secret_for_every_auth_method() {
    for auth in AUTH_METHODS {
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(RecordingStore::default());
        let mgr = manager(dir.path(), &store);
        let id = save_with_secret(&mgr, "a", auth);
        assert_eq!(
            store.value(&id, secret_type(auth)).as_deref(),
            Some(SECRET),
            "{auth}"
        );

        resave(&mgr, &id, false);

        assert_eq!(store.value(&id, CredentialType::Password), None, "{auth}");
        assert_eq!(
            store.value(&id, CredentialType::KeyPassphrase),
            None,
            "{auth}"
        );
        assert_eq!(stored_flag(&mgr, &id), Some(false), "{auth}");
    }
}

#[test]
fn saving_with_the_flag_still_on_keeps_the_stored_secret() {
    for auth in AUTH_METHODS {
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(RecordingStore::default());
        let mgr = manager(dir.path(), &store);
        let id = save_with_secret(&mgr, "a", auth);

        resave(&mgr, &id, true);

        assert_eq!(
            store.value(&id, secret_type(auth)).as_deref(),
            Some(SECRET),
            "{auth}"
        );
    }
}

#[test]
fn a_copy_without_the_flag_key_is_no_untick() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let mgr = manager(dir.path(), &store);
    let id = save_with_secret(&mgr, "a", "password");

    let mut conn = ssh("a", "password", None);
    conn.id = id.clone();
    mgr.save_connection(conn).unwrap();

    assert_eq!(
        store.value(&id, CredentialType::Password).as_deref(),
        Some(SECRET)
    );
}

#[test]
fn a_connection_that_never_had_the_flag_removes_nothing_on_save() {
    // Not an untick: a secret the migration has not flagged yet stays.
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let mgr = manager(dir.path(), &store);
    let id = mgr
        .save_connection(ssh("a", "password", Some(false)))
        .unwrap();
    store
        .set(&CredentialKey::new(&id, CredentialType::Password), SECRET)
        .unwrap();

    resave(&mgr, &id, false);

    assert_eq!(
        store.value(&id, CredentialType::Password).as_deref(),
        Some(SECRET)
    );
}

#[test]
fn unticking_while_the_store_cannot_remove_fails_the_save_and_keeps_the_flag() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let mgr = manager(dir.path(), &store);
    let id = save_with_secret(&mgr, "a", "password");
    let locked = Arc::new(RecordingStore {
        fail_removes: true,
        ..Default::default()
    });
    *locked.values.lock().unwrap() = store.snapshot();
    let mgr = manager(dir.path(), &locked);

    let mut conn = ssh("a", "password", Some(false));
    conn.id = id.clone();
    assert!(mgr.save_connection(conn).is_err());

    assert_eq!(stored_flag(&mgr, &id), Some(true));
    assert_eq!(
        locked.value(&id, CredentialType::Password).as_deref(),
        Some(SECRET)
    );
}

#[test]
fn unticking_a_connection_with_a_shared_credential_leaves_the_store_alone() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let mgr = manager(dir.path(), &store);
    let id = save_with_secret(&mgr, "a", "password");

    let mut conn = ssh("a", "password", Some(false));
    conn.id = id.clone();
    conn.config.settings["credentialRef"] = json!("shared-1");
    mgr.save_connection(conn).unwrap();

    assert_eq!(
        store.value(&id, CredentialType::Password).as_deref(),
        Some(SECRET)
    );
}

#[test]
fn unticking_an_external_connection_removes_its_file_scoped_secret() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let mgr = manager(dir.path(), &store);
    let file = dir.path().join("team.json").to_str().unwrap().to_string();
    configure(&mgr, &[&file]);
    let mut conn = ssh("a", "password", Some(true));
    conn.config.settings["password"] = json!(SECRET);
    conn.source_file = Some(file.clone());
    let id = mgr.save_external_connection(conn, &file, None).unwrap();
    let owner = owner_id(&id, Some(&mgr.file_scope(&file)));
    assert_eq!(
        store.value(&owner, CredentialType::Password).as_deref(),
        Some(SECRET)
    );

    let mut conn = ssh("a", "password", Some(false));
    conn.id = id;
    mgr.save_external_connection(conn, &file, None).unwrap();

    assert_eq!(store.value(&owner, CredentialType::Password), None);
}

// ── a prompt-saved secret turns the flag on ─────────────────────────────────

#[test]
fn mark_secret_saved_turns_the_flag_on_for_every_auth_method_and_prior_flag() {
    for auth in AUTH_METHODS {
        for prior in [None, Some(false)] {
            let dir = tempfile::tempdir().unwrap();
            let store = Arc::new(RecordingStore::default());
            let mgr = manager(dir.path(), &store);
            let id = mgr.save_connection(ssh("a", auth, prior)).unwrap();

            assert!(
                mgr.mark_secret_saved(&id, None).unwrap(),
                "{auth} {prior:?}"
            );

            assert_eq!(stored_flag(&mgr, &id), Some(true), "{auth} {prior:?}");
        }
    }
}

#[test]
fn mark_secret_saved_leaves_flagged_shared_and_unknown_ids_alone() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let mgr = manager(dir.path(), &store);
    let flagged = mgr.save_connection(ssh("a", "key", Some(true))).unwrap();
    let mut shared = ssh("b", "password", Some(false));
    shared.config.settings["credentialRef"] = json!("shared-1");
    let shared = mgr.save_connection(shared).unwrap();

    assert!(!mgr.mark_secret_saved(&flagged, None).unwrap());
    assert!(!mgr.mark_secret_saved(&shared, None).unwrap());
    assert!(!mgr.mark_secret_saved("agent-1", None).unwrap());
    assert_eq!(stored_flag(&mgr, &shared), Some(false));
}

#[test]
fn mark_secret_saved_flags_an_external_connection_in_its_file() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let mgr = manager(dir.path(), &store);
    let file = dir.path().join("team.json").to_str().unwrap().to_string();
    configure(&mgr, &[&file]);
    let mut conn = ssh("a", "key", Some(false));
    conn.source_file = Some(file.clone());
    let id = mgr.save_external_connection(conn, &file, None).unwrap();

    assert!(mgr.mark_secret_saved(&id, Some(&file)).unwrap());

    let on_disk = mgr.read_connection(&id, Some(&file)).unwrap();
    assert_eq!(on_disk.config.settings["savePassword"], json!(true));
}

// ── one-time migration ──────────────────────────────────────────────────────

#[test]
fn migration_flags_connections_holding_a_secret_for_every_auth_method() {
    for auth in AUTH_METHODS {
        for prior in [None, Some(false)] {
            let dir = tempfile::tempdir().unwrap();
            let store = Arc::new(RecordingStore::default());
            let mgr = manager(dir.path(), &store);
            let with_secret = mgr.save_connection(ssh("a", auth, prior)).unwrap();
            let without = mgr.save_connection(ssh("b", auth, prior)).unwrap();
            store
                .set(&CredentialKey::new(&with_secret, secret_type(auth)), SECRET)
                .unwrap();

            assert!(mgr.migrate_save_password_flags(), "{auth} {prior:?}");

            assert_eq!(stored_flag(&mgr, &with_secret), Some(true), "{auth}");
            assert_eq!(stored_flag(&mgr, &without), prior, "{auth}");
            // Once per run.
            assert!(!mgr.migrate_save_password_flags());
        }
    }
}

#[test]
fn migration_waits_for_a_locked_store() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let mgr = manager(dir.path(), &store);
    let id = mgr
        .save_connection(ssh("a", "password", Some(false)))
        .unwrap();
    store
        .set(&CredentialKey::new(&id, CredentialType::Password), SECRET)
        .unwrap();
    store
        .locked
        .store(true, std::sync::atomic::Ordering::SeqCst);

    assert!(!mgr.migrate_save_password_flags());
    assert_eq!(stored_flag(&mgr, &id), Some(false));

    store
        .locked
        .store(false, std::sync::atomic::Ordering::SeqCst);
    assert!(mgr.migrate_save_password_flags());
    assert_eq!(stored_flag(&mgr, &id), Some(true));
}

#[test]
fn migration_skips_shared_credentials_and_flags_external_files() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let mgr = manager(dir.path(), &store);
    let file = dir.path().join("team.json").to_str().unwrap().to_string();
    configure(&mgr, &[&file]);
    let mut shared = ssh("s", "password", Some(false));
    shared.config.settings["credentialRef"] = json!("shared-1");
    let shared = mgr.save_connection(shared).unwrap();
    store
        .set(
            &CredentialKey::new(&shared, CredentialType::Password),
            SECRET,
        )
        .unwrap();
    let mut ext = ssh("e", "key", Some(false));
    ext.source_file = Some(file.clone());
    let ext = mgr.save_external_connection(ext, &file, None).unwrap();
    let owner = owner_id(&ext, Some(&mgr.file_scope(&file)));
    store
        .set(
            &CredentialKey::new(&owner, CredentialType::KeyPassphrase),
            SECRET,
        )
        .unwrap();

    assert!(mgr.migrate_save_password_flags());

    assert_eq!(stored_flag(&mgr, &shared), Some(false));
    let on_disk = mgr.read_connection(&ext, Some(&file)).unwrap();
    assert_eq!(on_disk.config.settings["savePassword"], json!(true));
}

fn configure(mgr: &ConnectionManager, files: &[&str]) {
    let mut settings = mgr.get_settings();
    settings.external_connection_files = files
        .iter()
        .map(|path| ExternalFileConfig {
            path: path.to_string(),
            enabled: true,
        })
        .collect();
    mgr.save_settings(settings).unwrap();
}
