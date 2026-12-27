//! The Undo of a tunnel delete (#9553): the tunnel comes back at its place, in
//! its folder and with the fields a newer termiHub wrote, its companion hop
//! with it, and only within the undo window.

use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::test::{mock_app, MockRuntime};
use tauri::Manager;

use super::{LoadedTunnels, TunnelManager, UNDO_KEPT};
use crate::utils::config_paths::ConfigDirOverride;

fn tunnel_json(id: &str) -> Value {
    json!({
        "id": id, "name": id, "sshConnectionId": "ssh",
        "tunnelType": {"type": "local", "config": {"localHost": "127.0.0.1", "localPort": 0,
                       "remoteHost": "127.0.0.1", "remotePort": 80}},
    })
}

fn boot(dir: &tempfile::TempDir, doc: &Value) -> Arc<TunnelManager<MockRuntime>> {
    std::fs::write(dir.path().join("tunnels.json"), doc.to_string()).unwrap();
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

#[test]
fn an_undone_delete_puts_the_tunnel_back_at_its_place_with_its_unknown_fields_and_folder() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = tunnel_json("b");
    b["fromNewerVersion"] = json!({"keep": true});
    b["folderId"] = json!("lab");
    let doc = json!({"version": "1", "userOrder": true,
        "folders": [{"id": "lab", "name": "Lab"}],
        "tunnels": [tunnel_json("a"), b, tunnel_json("c")]});
    let manager = boot(&dir, &doc);

    manager.delete_tunnel("b").unwrap();
    assert_eq!(ids(&manager), ["a", "c"]);
    manager.restore_deleted("b").unwrap();

    assert_eq!(ids(&manager), ["a", "b", "c"]);
    let stored = &on_disk(&dir)["tunnels"][1];
    assert_eq!(stored["id"], json!("b"));
    assert_eq!(stored["fromNewerVersion"], json!({"keep": true}));
    assert_eq!(stored["folderId"], json!("lab"));
}

#[test]
fn a_chained_companion_comes_back_with_its_parent_each_at_its_place() {
    let dir = tempfile::tempdir().unwrap();
    let mut hop = tunnel_json("hop");
    hop["companionOf"] = json!("p");
    let doc = json!({"version": "1", "userOrder": true,
        "tunnels": [tunnel_json("a"), tunnel_json("p"), tunnel_json("b"), hop, tunnel_json("c")]});
    let manager = boot(&dir, &doc);

    manager.delete_tunnel("p").unwrap();
    assert_eq!(ids(&manager), ["a", "b", "c"]);
    manager.restore_deleted("p").unwrap();

    assert_eq!(ids(&manager), ["a", "p", "b", "hop", "c"]);
}

#[test]
fn a_tunnel_whose_folder_was_deleted_meanwhile_comes_back_at_the_top_level() {
    let dir = tempfile::tempdir().unwrap();
    let mut a = tunnel_json("a");
    a["folderId"] = json!("lab");
    let doc = json!({"version": "1", "folders": [{"id": "lab", "name": "Lab"}],
        "tunnels": [a, tunnel_json("b")]});
    let manager = boot(&dir, &doc);

    manager.delete_tunnel("a").unwrap();
    manager.delete_folder("lab").unwrap();
    manager.restore_deleted("a").unwrap();

    assert_eq!(ids(&manager), ["a", "b"]);
    assert!(on_disk(&dir)["tunnels"][0].get("folderId").is_none());
}

#[test]
fn a_restore_is_refused_once_the_window_has_passed_or_when_used_twice() {
    let dir = tempfile::tempdir().unwrap();
    let doc = json!({"version": "1", "tunnels": [tunnel_json("a"), tunnel_json("b")]});
    let manager = boot(&dir, &doc);

    manager.delete_tunnel("a").unwrap();
    let late = Instant::now() + UNDO_KEPT + Duration::from_secs(1);
    let err = manager.restore_deleted_at("a", late).unwrap_err();
    assert!(err.to_string().contains("no longer"), "{err}");
    assert_eq!(ids(&manager), ["b"]);

    manager.delete_tunnel("b").unwrap();
    manager.restore_deleted("b").unwrap();
    assert!(manager.restore_deleted("b").is_err());
    assert_eq!(ids(&manager), ["b"]);
}
