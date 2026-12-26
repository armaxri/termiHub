//! The user's order and folders of the saved tunnels (#9278): stored,
//! reloaded, and absent from a file written before they existed.

use std::sync::Arc;

use serde_json::{json, Value};
use tauri::test::{mock_app, MockRuntime};
use tauri::Manager;

use super::{LoadedTunnels, TunnelManager};
use crate::tunnel::config::TunnelConfig;
use crate::utils::config_paths::ConfigDirOverride;
use termihub_core::util::list_folders::ListFolder;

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

// ── Folders (#9278) ──────────────────────────────────────────────────────────

fn folder(id: &str, name: &str, parent: Option<&str>) -> ListFolder {
    serde_json::from_value(json!({ "id": id, "name": name, "parentId": parent })).unwrap()
}

fn folder_of(manager: &TunnelManager<MockRuntime>, id: &str) -> Option<String> {
    manager
        .get_tunnels()
        .unwrap()
        .into_iter()
        .find(|t| t.id == id)
        .and_then(|t| t.folder_id)
}

#[test]
fn a_file_from_before_folders_loads_with_every_tunnel_at_the_top_level() {
    let dir = tempfile::tempdir().unwrap();
    let doc = json!({"version": "1", "tunnels": [tunnel_json("a", "Alpha")]});
    let manager = boot(&dir, &doc);
    assert!(manager.folders().is_empty());
    assert_eq!(folder_of(&manager, "a"), None);
}

#[test]
fn folders_and_what_is_in_them_are_stored_and_survive_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let doc =
        json!({"version": "1", "tunnels": [tunnel_json("a", "Alpha"), tunnel_json("b", "Beta")]});
    let manager = boot(&dir, &doc);
    manager
        .save_folders(vec![
            folder("lab", "Lab", None),
            folder("db", "Databases", Some("lab")),
        ])
        .unwrap();
    manager
        .move_to_folder(&strings(&["a"]), Some("db"))
        .unwrap();
    assert_eq!(on_disk(&dir)["folders"][1]["parentId"], json!("lab"));
    assert_eq!(on_disk(&dir)["tunnels"][0]["folderId"], json!("db"));

    let again = load(&dir);
    assert_eq!(again.folders().len(), 2);
    assert_eq!(folder_of(&again, "a").as_deref(), Some("db"));
    assert_eq!(folder_of(&again, "b"), None);
}

#[test]
fn an_edit_keeps_the_folder_and_only_the_folder_intents_move_a_tunnel() {
    let dir = tempfile::tempdir().unwrap();
    let doc = json!({"version": "1", "tunnels": [tunnel_json("a", "Alpha")]});
    let manager = boot(&dir, &doc);
    manager
        .save_folders(vec![folder("lab", "Lab", None)])
        .unwrap();
    manager
        .move_to_folder(&strings(&["a"]), Some("lab"))
        .unwrap();
    // The editor's copy has no folder.
    let edited: TunnelConfig = serde_json::from_value(tunnel_json("a", "Alpha 2")).unwrap();
    manager.save_tunnel(edited).unwrap();
    assert_eq!(folder_of(&manager, "a").as_deref(), Some("lab"));
    manager.move_to_folder(&strings(&["a"]), None).unwrap();
    assert_eq!(folder_of(&manager, "a"), None);
}

#[test]
fn deleting_a_folder_moves_its_tunnels_up_and_a_bad_list_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let doc = json!({"version": "1", "tunnels": [tunnel_json("a", "Alpha")]});
    let manager = boot(&dir, &doc);
    manager
        .save_folders(vec![
            folder("lab", "Lab", None),
            folder("db", "Db", Some("lab")),
        ])
        .unwrap();
    manager
        .move_to_folder(&strings(&["a"]), Some("db"))
        .unwrap();
    manager.delete_folder("db").unwrap();
    assert_eq!(folder_of(&manager, "a").as_deref(), Some("lab"));

    let twins = vec![folder("x", "Same", None), folder("y", "Same", None)];
    assert!(manager.save_folders(twins).is_err());
    assert_eq!(manager.folders().len(), 1);
    assert!(manager
        .move_to_folder(&strings(&["a"]), Some("gone"))
        .is_err());
}

#[test]
fn a_broken_folder_list_on_disk_hides_no_tunnel() {
    let dir = tempfile::tempdir().unwrap();
    let mut gone = tunnel_json("a", "Alpha");
    gone["folderId"] = json!("nowhere");
    let doc = json!({
        "version": "1",
        "tunnels": [gone],
        "folders": [
            {"id": "p", "name": "P", "parentId": "q"},
            {"id": "q", "name": "Q", "parentId": "p"}
        ]
    });
    let manager = boot(&dir, &doc);
    assert!(manager.folders().iter().all(|f| f.parent_id.is_none()));
    assert_eq!(folder_of(&manager, "a"), None);
}
