//! FTP honours the shared "Save credentials" option (#10054): a typed
//! password goes to the desktop credential store when the option is on, and
//! never into `connections.json` either way. The connect and the transfer
//! relaunch (#3876) read it back from the same store entry.

use std::path::Path;
use std::sync::Arc;

use super::*;
use crate::connection::recording_credential_store::RecordingStore;
use crate::files::transfer::relaunch_credentials::unattended_settings;
use crate::terminal::backend::ConnectionConfig;

const SECRET: &str = "ftp-s3cret-do-not-leak";

fn manager(dir: &Path, store: Arc<RecordingStore>) -> ConnectionManager {
    ConnectionManager::new_for_test(dir, store).unwrap()
}

fn ftp(name: &str, settings: serde_json::Value) -> SavedConnection {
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
            type_id: "ftp".to_string(),
            settings,
        },
        folder_id: None,
        terminal_options: None,
        source_file: None,
    }
}

fn connections_file(dir: &Path) -> String {
    std::fs::read_to_string(dir.join("connections.json")).unwrap()
}

#[test]
fn an_ftp_password_with_save_credentials_goes_to_the_store_only() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let mgr = manager(dir.path(), store.clone());

    let id = mgr
        .save_connection(ftp(
            "Files",
            serde_json::json!({ "host": "h", "username": "u", "password": SECRET,
                                "savePassword": true }),
        ))
        .unwrap();

    assert_eq!(
        store.value(&id, CredentialType::Password).as_deref(),
        Some(SECRET),
        "the password is kept in the credential store"
    );
    let file = connections_file(dir.path());
    assert!(!file.contains(SECRET), "secret on disk: {file}");
    assert!(!file.contains("\"password\""), "{file}");
    assert!(file.contains("\"savePassword\": true"), "{file}");
}

#[test]
fn an_ftp_password_without_save_credentials_is_not_kept() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let mgr = manager(dir.path(), store.clone());

    mgr.save_connection(ftp(
        "Files",
        serde_json::json!({ "host": "h", "username": "u", "password": SECRET,
                            "savePassword": false }),
    ))
    .unwrap();

    assert!(store.snapshot().is_empty());
    assert!(!connections_file(dir.path()).contains(SECRET));
}

#[test]
fn a_saved_ftp_password_is_found_again_by_the_transfer_relaunch() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let mgr = manager(dir.path(), store.clone());
    let id = mgr
        .save_connection(ftp(
            "Files",
            serde_json::json!({ "host": "h", "username": "u", "password": SECRET,
                                "savePassword": true }),
        ))
        .unwrap();

    let saved = mgr
        .get_all()
        .unwrap()
        .connections
        .into_iter()
        .find(|c| c.id == id)
        .unwrap();
    // The relaunch reads under the owner the save wrote (main store: the id).
    let owner = owner_id(&saved.id, None);
    let settings = unattended_settings(&saved, Some(&owner), store.as_ref(), |_| false)
        .expect("the stored FTP password resolves unattended");
    assert_eq!(settings["password"], serde_json::json!(SECRET));
}

#[test]
fn deleting_an_ftp_connection_clears_its_password() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let mgr = manager(dir.path(), store.clone());
    let id = mgr
        .save_connection(ftp(
            "Files",
            serde_json::json!({ "host": "h", "password": SECRET, "savePassword": true }),
        ))
        .unwrap();
    assert!(store.value(&id, CredentialType::Password).is_some());

    mgr.delete_connection(&id).unwrap();

    assert!(store.value(&id, CredentialType::Password).is_none());
}
