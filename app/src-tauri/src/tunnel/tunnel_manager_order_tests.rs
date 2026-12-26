//! The user's order of the saved tunnels (#9278): stored, reloaded, and absent
//! from a file written before it existed.

use std::sync::Arc;

use serde_json::{json, Value};
use tauri::test::{mock_app, MockRuntime};
use tauri::Manager;

use super::{LoadedTunnels, TunnelManager};
use crate::tunnel::config::TunnelConfig;
use crate::utils::config_paths::ConfigDirOverride;

/// A tunnel as a file holds it.
fn tunnel_json(id: &str, name: &str) -> Value {
    json!({
        "id": id, "name": name, "sshConnectionId": "ssh",
        "tunnelType": {"type": "local", "config": {"localHost": "127.0.0.1", "localPort": 0,
                       "remoteHost": "127.0.0.1", "remotePort": 80}},
    })
}

/// A manager over `tunnels.json` holding `doc`, in `dir`.
fn boot(dir: &tempfile::TempDir, doc: &Value) -> Arc<TunnelManager<MockRuntime>> {
    std::fs::write(dir.path().join("tunnels.json"), doc.to_string()).unwrap();
    load(dir)
}

/// A manager over what `dir` holds now (a restart).
fn load(dir: &tempfile::TempDir) -> Arc<TunnelManager<MockRuntime>> {
    let app = mock_app();
    app.manage(ConfigDirOverride(dir.path().to_path_buf()));
    let loaded = LoadedTunnels::load(app.handle()).unwrap();
    Arc::new(TunnelManager::from_loaded(app.handle(), loaded))
}

fn ids(manager: &TunnelManager<MockRuntime>) -> Vec<String> {
    manager
        .get_tunnels()
        .unwrap()
        .into_iter()
        .map(|t| t.id)
        .collect()
}

fn on_disk(dir: &tempfile::TempDir) -> Value {
    serde_json::from_str(&std::fs::read_to_string(dir.path().join("tunnels.json")).unwrap())
        .unwrap()
}

fn strings(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

#[test]
fn a_file_from_before_the_users_order_loads_unordered_as_it_was() {
    let dir = tempfile::tempdir().unwrap();
    let doc =
        json!({"version": "1", "tunnels": [tunnel_json("b", "Beta"), tunnel_json("a", "Alpha")]});
    let manager = boot(&dir, &doc);
    // The sidebar shows such a list by name until the user moves a tunnel.
    assert!(!manager.user_order());
    assert_eq!(ids(&manager), strings(&["b", "a"]));
}

#[test]
fn a_reorder_is_stored_and_survives_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let doc = json!({"version": "1", "tunnels": [
        tunnel_json("a", "Alpha"), tunnel_json("b", "Beta"), tunnel_json("c", "Gamma")
    ]});
    let manager = boot(&dir, &doc);
    manager.reorder_tunnels(&strings(&["c", "a", "b"])).unwrap();
    assert!(manager.user_order());
    assert_eq!(ids(&manager), strings(&["c", "a", "b"]));
    assert_eq!(on_disk(&dir)["userOrder"], json!(true));

    let again = load(&dir);
    assert!(again.user_order());
    assert_eq!(ids(&again), strings(&["c", "a", "b"]));
}

#[test]
fn the_first_reorder_in_the_order_stored_still_records_the_users_order() {
    let dir = tempfile::tempdir().unwrap();
    let doc =
        json!({"version": "1", "tunnels": [tunnel_json("b", "Beta"), tunnel_json("a", "Alpha")]});
    let manager = boot(&dir, &doc);
    // The sidebar showed them by name, a then b; the user's move made that the order.
    manager.reorder_tunnels(&strings(&["b", "a"])).unwrap();
    assert!(manager.user_order());
}

#[test]
fn a_new_tunnel_goes_to_the_end_and_an_edit_keeps_its_place() {
    let dir = tempfile::tempdir().unwrap();
    let doc =
        json!({"version": "1", "tunnels": [tunnel_json("a", "Alpha"), tunnel_json("b", "Beta")]});
    let manager = boot(&dir, &doc);
    manager.reorder_tunnels(&strings(&["b", "a"])).unwrap();
    let new: TunnelConfig = serde_json::from_value(tunnel_json("c", "Aardvark")).unwrap();
    manager.save_tunnel(new).unwrap();
    let mut edited: TunnelConfig = serde_json::from_value(tunnel_json("b", "Beta 2")).unwrap();
    edited.description = Some("renamed".to_string());
    manager.save_tunnel(edited).unwrap();
    assert_eq!(ids(&manager), strings(&["b", "a", "c"]));
}
