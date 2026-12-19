//! A pick of connections to export (#8203): the file holds the picked
//! connections and only the folders they are in; the whole list keeps every
//! folder, the empty ones included.

use std::sync::Arc;

use super::*;
use crate::credential::null::NullStore;
use crate::terminal::backend::ConnectionConfig;

fn local(id: &str, folder: Option<&str>) -> SavedConnection {
    SavedConnection {
        id: id.to_string(),
        name: id.to_string(),
        config: ConnectionConfig {
            type_id: "local".to_string(),
            settings: serde_json::json!({"shell": "bash"}),
        },
        folder_id: folder.map(str::to_string),
        terminal_options: None,
        icon: None,
        icon_color: None,
        icon_emoji: None,
        description: None,
        last_used_at: None,
        favorite: false,
        source_file: None,
        extra: Default::default(),
    }
}

/// A folder of `path` ("Lab/Switches"): folder ids follow the tree path.
fn folder(path: &str, parent: Option<&str>) -> ConnectionFolder {
    let name = path.rsplit('/').next().unwrap_or(path);
    ConnectionFolder {
        id: path.to_string(),
        name: name.to_string(),
        parent_id: parent.map(str::to_string),
        is_expanded: true,
        icon_color: None,
        icon_emoji: None,
        extra: Default::default(),
    }
}

/// Lab / Switches holds "sw1", Office holds "printer", Empty holds nothing.
fn library(dir: &std::path::Path) -> ConnectionManager {
    let mgr = ConnectionManager::new_for_test(dir, Arc::new(NullStore)).unwrap();
    mgr.save_folder(folder("Lab", None)).unwrap();
    mgr.save_folder(folder("Lab/Switches", Some("Lab")))
        .unwrap();
    mgr.save_folder(folder("Office", None)).unwrap();
    mgr.save_folder(folder("Empty", None)).unwrap();
    mgr.save_connection(local("sw1", Some("Lab/Switches")))
        .unwrap();
    mgr.save_connection(local("printer", Some("Office")))
        .unwrap();
    mgr.save_connection(local("top", None)).unwrap();
    mgr
}

/// The id the manager gave the connection of `name` (ids follow the tree path).
fn id_of(mgr: &ConnectionManager, name: &str) -> String {
    let all = mgr.get_all().unwrap();
    let connection = all.connections.into_iter().find(|c| c.name == name);
    connection.map(|c| c.id).unwrap()
}

fn imported(json: &str) -> (Vec<String>, Vec<String>) {
    let dir = tempfile::tempdir().unwrap();
    let target = ConnectionManager::new_for_test(dir.path(), Arc::new(NullStore)).unwrap();
    target.import_encrypted_json(json, None).unwrap();
    let all = target.get_all().unwrap();
    let mut connections: Vec<String> = all.connections.into_iter().map(|c| c.name).collect();
    let mut folders: Vec<String> = all.folders.into_iter().map(|f| f.name).collect();
    connections.sort();
    folders.sort();
    (connections, folders)
}

#[test]
fn a_pick_exports_the_picked_connections_and_the_folders_they_are_in() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = library(dir.path());
    let json = mgr
        .export_encrypted_json(None, Some(&[id_of(&mgr, "sw1")]))
        .unwrap();
    let (connections, folders) = imported(&json);
    assert_eq!(connections, vec!["sw1"]);
    assert_eq!(folders, vec!["Lab", "Switches"]);
}

#[test]
fn the_whole_list_keeps_every_folder() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = library(dir.path());
    let json = mgr.export_encrypted_json(None, None).unwrap();
    let (connections, folders) = imported(&json);
    assert_eq!(connections, vec!["printer", "sw1", "top"]);
    assert_eq!(folders, vec!["Empty", "Lab", "Office", "Switches"]);
}

#[test]
fn a_pick_at_the_top_level_takes_no_folder() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = library(dir.path());
    let json = mgr
        .export_encrypted_json(None, Some(&[id_of(&mgr, "top")]))
        .unwrap();
    let (connections, folders) = imported(&json);
    assert_eq!(connections, vec!["top"]);
    assert!(folders.is_empty(), "{folders:?}");
}
