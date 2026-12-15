//! Duplicating a connection (#6841): the copy sits after its original and
//! keeps the original's stored secrets. Every test uses an in-memory store.

use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Arc;

use super::super::*;
use super::*;
use crate::connection::credential_scope::owner_id;
use crate::connection::recording_credential_store::RecordingStore;
use crate::terminal::backend::ConnectionConfig;

const PW: CredentialType = CredentialType::Password;
const PASSPHRASE: CredentialType = CredentialType::KeyPassphrase;

fn ssh(id: &str, name: &str, folder_id: Option<&str>) -> SavedConnection {
    SavedConnection {
        favorite: false,
        extra: Default::default(),
        icon: None,
        icon_color: None,
        icon_emoji: None,
        description: None,
        last_used_at: None,
        id: id.to_string(),
        name: name.to_string(),
        config: ConnectionConfig {
            type_id: "ssh".to_string(),
            settings: serde_json::json!({
                "host": "h", "username": "u", "authMethod": "password", "savePassword": true
            }),
        },
        folder_id: folder_id.map(String::from),
        terminal_options: None,
        source_file: None,
    }
}

fn local(id: &str, name: &str) -> SavedConnection {
    let mut c = ssh(id, name, None);
    c.config = ConnectionConfig {
        type_id: "local".to_string(),
        settings: serde_json::json!({"shell": "bash"}),
    };
    c
}

fn folder(id: &str, name: &str) -> ConnectionFolder {
    ConnectionFolder {
        icon_color: None,
        icon_emoji: None,
        extra: Default::default(),
        id: id.to_string(),
        name: name.to_string(),
        parent_id: None,
        is_expanded: true,
    }
}

/// The copy the frontend sends: a fresh id, a new name, no password.
fn copy_of(original: &SavedConnection, folder_id: Option<&str>) -> SavedConnection {
    let mut copy = original.clone();
    copy.id = "conn-new".to_string();
    copy.name = format!("Copy of {}", original.name);
    copy.folder_id = folder_id.map(String::from);
    copy
}

fn manager(dir: &Path, store: Arc<RecordingStore>) -> ConnectionManager {
    ConnectionManager::new_for_test(dir, store).unwrap()
}

fn main_order(mgr: &ConnectionManager) -> Vec<String> {
    mgr.get_all()
        .unwrap()
        .connections
        .into_iter()
        .map(|c| c.id)
        .collect()
}

/// The behaviour #6841 reported, verified: a copy saved under a new id has
/// none of the original's stored secrets, because they are keyed by id.
#[test]
fn a_plain_save_of_a_copy_leaves_its_secrets_behind() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::with(&[("web01", PW, "secret")]));
    let mgr = manager(dir.path(), store.clone());
    let original = ssh("web01", "web01", None);
    mgr.save_connection(original.clone()).unwrap();

    let id = mgr.save_connection(copy_of(&original, None)).unwrap();

    assert_eq!(id, "Copy of web01");
    assert_eq!(store.value(&id, PW), None);
}

#[test]
fn a_duplicate_sits_after_its_original_and_keeps_its_secrets() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::with(&[
        ("web01", PW, "secret"),
        ("web01", PASSPHRASE, "phrase"),
    ]));
    let mgr = manager(dir.path(), store.clone());
    let original = ssh("web01", "web01", None);
    mgr.save_connection(original.clone()).unwrap();
    mgr.save_connection(ssh("web02", "web02", None)).unwrap();
    mgr.save_connection(ssh("web03", "web03", None)).unwrap();

    let result = mgr
        .duplicate_connection(copy_of(&original, None), "web01", None)
        .unwrap();

    assert_eq!(result.id, "Copy of web01");
    assert_eq!(result.secrets, DuplicateSecrets::Copied);
    assert_eq!(
        main_order(&mgr),
        ["web01", "Copy of web01", "web02", "web03"]
    );
    assert_eq!(store.value("Copy of web01", PW).as_deref(), Some("secret"));
    assert_eq!(
        store.value("Copy of web01", PASSPHRASE).as_deref(),
        Some("phrase")
    );
    // The original keeps its own.
    assert_eq!(store.value("web01", PW).as_deref(), Some("secret"));
}

#[test]
fn a_second_duplicate_gets_a_free_name_next_to_the_original() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::with(&[("a", PW, "A")]));
    let mgr = manager(dir.path(), store.clone());
    let original = ssh("a", "a", None);
    mgr.save_connection(original.clone()).unwrap();
    mgr.save_connection(ssh("b", "b", None)).unwrap();

    mgr.duplicate_connection(copy_of(&original, None), "a", None)
        .unwrap();
    let second = mgr
        .duplicate_connection(copy_of(&original, None), "a", None)
        .unwrap();

    assert_eq!(second.id, "Copy of a (1)");
    assert_eq!(main_order(&mgr), ["a", "Copy of a (1)", "Copy of a", "b"]);
    assert_eq!(store.value("Copy of a (1)", PW).as_deref(), Some("A"));
}

#[test]
fn a_copy_pasted_into_another_folder_goes_there_with_its_secrets() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::with(&[("web01", PW, "secret")]));
    let mgr = manager(dir.path(), store.clone());
    mgr.save_folder(folder("Prod", "Prod")).unwrap();
    let original = ssh("web01", "web01", None);
    mgr.save_connection(original.clone()).unwrap();
    mgr.save_connection(ssh("Prod/db", "db", Some("Prod")))
        .unwrap();

    let mut copy = copy_of(&original, Some("Prod"));
    copy.name = "web01".to_string();
    let result = mgr.duplicate_connection(copy, "web01", None).unwrap();

    assert_eq!(result.id, "Prod/web01");
    let in_prod: Vec<String> = main_order(&mgr)
        .into_iter()
        .filter(|id| id.starts_with("Prod/"))
        .collect();
    assert_eq!(in_prod, ["Prod/db", "Prod/web01"]);
    assert_eq!(store.value("Prod/web01", PW).as_deref(), Some("secret"));
}

#[test]
fn a_locked_store_still_duplicates_but_reports_the_secrets_not_copied() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::with(&[("web01", PW, "secret")]));
    let mgr = manager(dir.path(), store.clone());
    let original = ssh("web01", "web01", None);
    mgr.save_connection(original.clone()).unwrap();
    store.locked.store(true, Ordering::SeqCst);

    let result = mgr
        .duplicate_connection(copy_of(&original, None), "web01", None)
        .unwrap();

    assert_eq!(result.secrets, DuplicateSecrets::NotCopied);
    assert_eq!(main_order(&mgr), ["web01", "Copy of web01"]);
    assert_eq!(store.value("Copy of web01", PW), None);
}

#[test]
fn a_failed_secret_write_still_duplicates() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore {
        fail_sets: true,
        ..RecordingStore::with(&[("web01", PW, "secret")])
    });
    let mgr = manager(dir.path(), store.clone());
    let original = ssh("web01", "web01", None);
    mgr.save_connection(original.clone()).unwrap();

    let result = mgr
        .duplicate_connection(copy_of(&original, None), "web01", None)
        .unwrap();

    assert_eq!(result.secrets, DuplicateSecrets::NotCopied);
    assert_eq!(main_order(&mgr), ["web01", "Copy of web01"]);
}

#[test]
fn a_connection_without_secrets_never_touches_the_store() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let mgr = manager(dir.path(), store.clone());
    let original = local("sh", "sh");
    mgr.save_connection(original.clone()).unwrap();
    let calls_before = store.calls().len();

    let result = mgr
        .duplicate_connection(copy_of(&original, None), "sh", None)
        .unwrap();

    assert_eq!(result.secrets, DuplicateSecrets::None);
    assert_eq!(store.calls().len(), calls_before, "{:?}", store.calls());
}

#[test]
fn an_original_without_stored_secrets_reports_none() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let mgr = manager(dir.path(), store.clone());
    let original = ssh("web01", "web01", None);
    mgr.save_connection(original.clone()).unwrap();

    let result = mgr
        .duplicate_connection(copy_of(&original, None), "web01", None)
        .unwrap();

    assert_eq!(result.secrets, DuplicateSecrets::None);
}

#[test]
fn an_unknown_original_is_an_error() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager(dir.path(), Arc::new(RecordingStore::default()));
    let original = ssh("gone", "gone", None);
    assert!(mgr
        .duplicate_connection(copy_of(&original, None), "gone", None)
        .is_err());
    assert!(main_order(&mgr).is_empty());
}

#[test]
fn an_external_duplicate_sits_after_its_original_with_scoped_secrets() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let mgr = manager(dir.path(), store.clone());
    let file = dir.path().join("shared.json").to_str().unwrap().to_string();
    let mut settings = mgr.get_settings();
    settings.external_connection_files = vec![crate::connection::settings::ExternalFileConfig {
        path: file.clone(),
        enabled: true,
    }];
    mgr.save_settings(settings).unwrap();
    for name in ["a", "b"] {
        let mut c = ssh(name, name, None);
        c.source_file = Some(file.clone());
        mgr.save_connection_routed(c).unwrap();
    }
    let scope = mgr.file_scope(&file);
    store.values.lock().unwrap().insert(
        CredentialKey::new(&owner_id("a", Some(&scope)), PW).to_string(),
        "A".into(),
    );

    let mut original = ssh("a", "a", None);
    original.source_file = Some(file.clone());
    let result = mgr
        .duplicate_connection(copy_of(&original, None), "a", Some(&file))
        .unwrap();

    assert_eq!(result.id, "Copy of a");
    assert_eq!(result.secrets, DuplicateSecrets::Copied);
    let (conns, _) = flatten_tree(&read_external_store(&file).unwrap().children, None);
    let ids: Vec<&str> = conns.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(ids, ["a", "Copy of a", "b"]);
    assert_eq!(
        store
            .value(&owner_id("Copy of a", Some(&scope)), PW)
            .as_deref(),
        Some("A")
    );
}
