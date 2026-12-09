//! `ConnectionManager::move_folder` (#6839): the move persists (parent and
//! order survive a reload), credentials and id changes follow, and a refused
//! move writes nothing.

use std::path::Path;
use std::sync::{Arc, Mutex};

use super::*;
use crate::connection::recording_credential_store::RecordingStore;
use crate::terminal::backend::ConnectionConfig;

const PW: CredentialType = CredentialType::Password;

type Recorded = Arc<Mutex<Vec<ConnectionIdChange>>>;

fn manager(dir: &Path, store: Arc<dyn CredentialStore>) -> (ConnectionManager, Recorded) {
    let mgr = ConnectionManager::new_for_test(dir, store).unwrap();
    let recorded: Recorded = Arc::default();
    let sink = recorded.clone();
    mgr.set_id_change_listener(Arc::new(move |changes| {
        let mut batch = changes.to_vec();
        batch.sort_by(|a, b| a.old_id.cmp(&b.old_id));
        sink.lock().unwrap().extend(batch);
    }));
    (mgr, recorded)
}

fn ssh(name: &str, folder_id: Option<&str>) -> SavedConnection {
    SavedConnection {
        favorite: false,
        extra: Default::default(),
        icon: None,
        icon_color: None,
        icon_emoji: None,
        description: None,
        last_used_at: None,
        id: name.to_string(),
        name: name.to_string(),
        config: ConnectionConfig {
            type_id: "ssh".to_string(),
            settings: serde_json::json!({"host": "h", "username": "u", "authMethod": "password"}),
        },
        folder_id: folder_id.map(String::from),
        terminal_options: None,
        source_file: None,
    }
}

fn folder(id: &str, name: &str, parent_id: Option<&str>) -> ConnectionFolder {
    ConnectionFolder {
        icon_color: None,
        icon_emoji: None,
        extra: Default::default(),
        id: id.to_string(),
        name: name.to_string(),
        parent_id: parent_id.map(String::from),
        is_expanded: true,
    }
}

/// Root folders Customers, Prod (with Prod/Db), Staging; connections in Prod and Prod/Db.
fn seed(mgr: &ConnectionManager) {
    mgr.save_folder(folder("Customers", "Customers", None))
        .unwrap();
    mgr.save_folder(folder("Prod", "Prod", None)).unwrap();
    mgr.save_folder(folder("Prod/Db", "Db", Some("Prod")))
        .unwrap();
    mgr.save_folder(folder("Staging", "Staging", None)).unwrap();
    mgr.save_connection(ssh("web", Some("Prod"))).unwrap();
    mgr.save_connection(ssh("pg", Some("Prod/Db"))).unwrap();
}

fn root_names(mgr: &ConnectionManager) -> Vec<String> {
    mgr.get_all()
        .unwrap()
        .folders
        .into_iter()
        .filter(|f| f.parent_id.is_none())
        .map(|f| f.name)
        .collect()
}

#[test]
fn a_reparent_persists_and_ids_and_credentials_follow() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::with(&[
        ("Prod/web", PW, "W"),
        ("Prod/Db/pg", PW, "P"),
    ]));
    let (mgr, recorded) = manager(dir.path(), store.clone());
    seed(&mgr);
    recorded.lock().unwrap().clear();

    let id = mgr.move_folder("Prod", Some("Customers"), None).unwrap();
    assert_eq!(id, "Customers/Prod");

    // Credentials follow the new connection ids; the old keys are gone.
    assert_eq!(store.value("Customers/Prod/web", PW).as_deref(), Some("W"));
    assert_eq!(
        store.value("Customers/Prod/Db/pg", PW).as_deref(),
        Some("P")
    );
    assert_eq!(store.value("Prod/web", PW), None);
    // Open tabs etc. hear about the id changes.
    let changes = std::mem::take(&mut *recorded.lock().unwrap());
    assert_eq!(
        changes,
        vec![
            ConnectionIdChange::new("Prod/Db/pg", "Customers/Prod/Db/pg"),
            ConnectionIdChange::new("Prod/web", "Customers/Prod/web"),
        ]
    );

    // A fresh manager on the same directory reads the moved tree from disk.
    let (reloaded, _) = manager(dir.path(), Arc::new(RecordingStore::default()));
    let flat = reloaded.get_all().unwrap();
    let prod = flat.folders.iter().find(|f| f.name == "Prod").unwrap();
    assert_eq!(prod.parent_id.as_deref(), Some("Customers"));
    let mut ids: Vec<&str> = flat.connections.iter().map(|c| c.id.as_str()).collect();
    ids.sort_unstable();
    assert_eq!(ids, ["Customers/Prod/Db/pg", "Customers/Prod/web"]);
}

#[test]
fn the_order_persists_across_a_reload() {
    let dir = tempfile::tempdir().unwrap();
    let (mgr, _) = manager(dir.path(), Arc::new(RecordingStore::default()));
    seed(&mgr);
    mgr.move_folder("Staging", None, Some(0)).unwrap();
    assert_eq!(root_names(&mgr), ["Staging", "Customers", "Prod"]);

    let (reloaded, _) = manager(dir.path(), Arc::new(RecordingStore::default()));
    assert_eq!(root_names(&reloaded), ["Staging", "Customers", "Prod"]);
}

#[test]
fn a_refused_move_writes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::with(&[("Prod/web", PW, "W")]));
    let (mgr, recorded) = manager(dir.path(), store.clone());
    seed(&mgr);
    recorded.lock().unwrap().clear();
    let before = std::fs::read_to_string(dir.path().join("connections.json")).unwrap();

    let err = mgr.move_folder("Prod", Some("Prod/Db"), None).unwrap_err();
    assert!(err.to_string().contains("into itself"));

    assert_eq!(
        std::fs::read_to_string(dir.path().join("connections.json")).unwrap(),
        before
    );
    assert_eq!(store.value("Prod/web", PW).as_deref(), Some("W"));
    assert!(recorded.lock().unwrap().is_empty());
}
