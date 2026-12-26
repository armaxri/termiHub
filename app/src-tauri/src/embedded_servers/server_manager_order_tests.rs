//! The user's order of the saved file servers (#9278): stored, shown in the
//! `services` region, reloaded, and absent from a file written before it
//! existed.

use std::sync::Arc;

use serde_json::{json, Value};
use tauri::test::{mock_app, MockRuntime};
use tauri::Manager;

use super::EmbeddedServerManager;
use crate::commands::projection::ProjectionState;
use crate::embedded_servers::projection::build_services_view;
use crate::embedded_servers::secrets::tests::{http, FakeStore, UNLOCKED};
use crate::utils::config_paths::ConfigDirOverride;

/// A server as a file holds it (no passwords).
fn server_json(id: &str, name: &str) -> Value {
    json!({
        "id": id, "name": name, "serverType": "http", "rootDirectory": "/tmp",
        "bindHost": "127.0.0.1", "port": 0,
    })
}

/// A manager over `embedded_servers.json` holding `doc`, in `dir`.
fn boot(dir: &tempfile::TempDir, doc: &Value) -> Arc<EmbeddedServerManager<MockRuntime>> {
    std::fs::write(dir.path().join("embedded_servers.json"), doc.to_string()).unwrap();
    load(dir)
}

/// A manager over what `dir` holds now (a restart).
fn load(dir: &tempfile::TempDir) -> Arc<EmbeddedServerManager<MockRuntime>> {
    let app = mock_app();
    app.manage(ConfigDirOverride(dir.path().to_path_buf()));
    app.manage(ProjectionState::new());
    Arc::new(EmbeddedServerManager::new(app.handle(), FakeStore::new(UNLOCKED)).unwrap())
}

fn ids(manager: &EmbeddedServerManager<MockRuntime>) -> Vec<String> {
    manager
        .get_configs()
        .unwrap()
        .into_iter()
        .map(|s| s.id)
        .collect()
}

fn on_disk(dir: &tempfile::TempDir) -> Value {
    let text = std::fs::read_to_string(dir.path().join("embedded_servers.json")).unwrap();
    serde_json::from_str(&text).unwrap()
}

fn strings(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

#[test]
fn a_file_from_before_the_users_order_loads_unordered_as_it_was() {
    let dir = tempfile::tempdir().unwrap();
    let doc =
        json!({"version": "2", "servers": [server_json("b", "Beta"), server_json("a", "Alpha")]});
    let manager = boot(&dir, &doc);
    // The sidebar shows such a list by name until the user moves a server.
    assert!(!manager.user_order());
    assert_eq!(ids(&manager), strings(&["b", "a"]));
    assert_eq!(build_services_view(&manager)["userOrder"], json!(false));
}

#[test]
fn a_reorder_is_stored_shown_and_survives_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let doc = json!({"version": "2", "servers": [
        server_json("a", "Alpha"), server_json("b", "Beta"), server_json("c", "Gamma")
    ]});
    let manager = boot(&dir, &doc);
    manager.reorder_configs(&strings(&["c", "a", "b"])).unwrap();
    assert_eq!(ids(&manager), strings(&["c", "a", "b"]));
    assert_eq!(on_disk(&dir)["userOrder"], json!(true));
    let view = build_services_view(&manager);
    assert_eq!(view["userOrder"], json!(true));
    assert_eq!(view["servers"][0]["id"], json!("c"));

    let again = load(&dir);
    assert!(again.user_order());
    assert_eq!(ids(&again), strings(&["c", "a", "b"]));
}

#[test]
fn a_new_server_goes_to_the_end_and_an_edit_keeps_its_place() {
    let dir = tempfile::tempdir().unwrap();
    let doc =
        json!({"version": "2", "servers": [server_json("a", "Alpha"), server_json("b", "Beta")]});
    let manager = boot(&dir, &doc);
    manager.reorder_configs(&strings(&["b", "a"])).unwrap();
    manager.save_config(http("c", "pw")).unwrap();
    let mut edited = manager.get_configs().unwrap()[0].clone();
    edited.name = "Beta 2".to_string();
    manager.save_config(edited).unwrap();
    assert_eq!(ids(&manager), strings(&["b", "a", "c"]));
}
