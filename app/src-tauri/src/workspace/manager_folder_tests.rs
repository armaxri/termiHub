//! The folders of the Workspaces list (#9419): stored with the workspaces,
//! moved only by the folder intents, carried by export and import.

use std::collections::HashMap;

use tempfile::TempDir;
use termihub_core::util::list_folders::ListFolder;

use super::WorkspaceManager;
use crate::workspace::config::{
    WorkspaceDefinition, WorkspaceImportChoice, WorkspaceImportOptions,
};

fn definition(id: &str, name: &str) -> WorkspaceDefinition {
    WorkspaceDefinition {
        id: id.to_string(),
        name: name.to_string(),
        description: None,
        tab_groups: Vec::new(),
        windows: None,
        settings: None,
        folder_id: None,
    }
}

fn folder(id: &str, name: &str, parent: Option<&str>) -> ListFolder {
    ListFolder {
        id: id.to_string(),
        name: name.to_string(),
        parent_id: parent.map(str::to_string),
        is_expanded: true,
        extra: serde_json::Map::new(),
    }
}

fn folder_of(mgr: &WorkspaceManager, id: &str) -> Option<String> {
    mgr.load_workspace(id).unwrap().folder_id
}

/// A manager with "Prod" and "Home" and the folder "Acme" holding nothing.
fn manager(dir: &TempDir) -> WorkspaceManager {
    let mgr = WorkspaceManager::new_test(dir.path());
    mgr.save_workspace(definition("ws-1", "Prod")).unwrap();
    mgr.save_workspace(definition("ws-2", "Home")).unwrap();
    mgr.save_folders(vec![folder("f1", "Acme", None)]).unwrap();
    mgr
}

#[test]
fn a_workspace_moves_into_a_folder_and_back_and_it_is_stored() {
    let dir = TempDir::new().unwrap();
    let mgr = manager(&dir);
    mgr.move_to_folder(&["ws-1".to_string()], Some("f1"))
        .unwrap();
    assert_eq!(folder_of(&mgr, "ws-1").as_deref(), Some("f1"));
    assert_eq!(
        mgr.get_workspaces().unwrap()[0].folder_id.as_deref(),
        Some("f1"),
        "the summary names the folder"
    );

    // What is on disk loads the same.
    let reloaded = WorkspaceManager::new_for_test(dir.path());
    assert_eq!(folder_of(&reloaded, "ws-1").as_deref(), Some("f1"));
    assert_eq!(reloaded.folders().unwrap()[0].name, "Acme");

    mgr.move_to_folder(&["ws-1".to_string()], None).unwrap();
    assert_eq!(folder_of(&mgr, "ws-1"), None);
}

#[test]
fn a_move_into_an_unknown_folder_is_refused() {
    let dir = TempDir::new().unwrap();
    let mgr = manager(&dir);
    assert!(mgr
        .move_to_folder(&["ws-1".to_string()], Some("gone"))
        .is_err());
    assert_eq!(folder_of(&mgr, "ws-1"), None);
}

#[test]
fn saving_an_edited_workspace_keeps_its_folder() {
    let dir = TempDir::new().unwrap();
    let mgr = manager(&dir);
    mgr.move_to_folder(&["ws-1".to_string()], Some("f1"))
        .unwrap();
    // The editor's definition, read before the move, names no folder.
    let mut edited = definition("ws-1", "Prod renamed");
    edited.description = Some("new".into());
    mgr.save_workspace(edited).unwrap();
    assert_eq!(folder_of(&mgr, "ws-1").as_deref(), Some("f1"));
}

#[test]
fn a_new_workspace_may_start_in_a_folder_but_not_in_a_missing_one() {
    let dir = TempDir::new().unwrap();
    let mgr = manager(&dir);
    let mut inside = definition("ws-3", "Staging");
    inside.folder_id = Some("f1".into());
    mgr.save_workspace(inside).unwrap();
    assert_eq!(folder_of(&mgr, "ws-3").as_deref(), Some("f1"));

    let mut lost = definition("ws-4", "Lost");
    lost.folder_id = Some("gone".into());
    mgr.save_workspace(lost).unwrap();
    assert_eq!(folder_of(&mgr, "ws-4"), None);
}

#[test]
fn a_duplicate_sits_in_the_original_s_folder() {
    let dir = TempDir::new().unwrap();
    let mgr = manager(&dir);
    mgr.move_to_folder(&["ws-1".to_string()], Some("f1"))
        .unwrap();
    let copy = mgr.duplicate_workspace("ws-1").unwrap();
    assert_eq!(folder_of(&mgr, &copy).as_deref(), Some("f1"));
}

#[test]
fn deleting_a_folder_keeps_its_workspaces_in_its_parent() {
    let dir = TempDir::new().unwrap();
    let mgr = manager(&dir);
    mgr.save_folders(vec![
        folder("f1", "Acme", None),
        folder("f2", "Prod", Some("f1")),
    ])
    .unwrap();
    mgr.move_to_folder(&["ws-1".to_string()], Some("f2"))
        .unwrap();
    mgr.delete_folder("f2").unwrap();
    assert_eq!(folder_of(&mgr, "ws-1").as_deref(), Some("f1"));
    assert_eq!(mgr.get_workspaces().unwrap().len(), 2, "nothing is deleted");
    assert!(
        mgr.delete_folder("f2").is_err(),
        "an unknown folder is an error"
    );
}

#[test]
fn a_folder_list_that_does_not_hold_together_is_refused() {
    let dir = TempDir::new().unwrap();
    let mgr = manager(&dir);
    let err = mgr
        .save_folders(vec![
            folder("a", "A", Some("b")),
            folder("b", "B", Some("a")),
        ])
        .unwrap_err();
    assert!(err.to_string().contains("inside itself"), "{err}");
    assert_eq!(mgr.folders().unwrap()[0].id, "f1", "the stored list stays");
}

#[test]
fn a_folder_removed_from_the_list_puts_its_workspaces_at_the_top() {
    let dir = TempDir::new().unwrap();
    let mgr = manager(&dir);
    mgr.move_to_folder(&["ws-1".to_string()], Some("f1"))
        .unwrap();
    mgr.save_folders(Vec::new()).unwrap();
    assert_eq!(folder_of(&mgr, "ws-1"), None);
}

#[test]
fn a_hand_edited_dangling_folder_id_loads_at_the_top() {
    let dir = TempDir::new().unwrap();
    std::fs::write(
        dir.path().join("workspaces.json"),
        r#"{"version":"3","workspaces":[{"id":"ws-1","name":"Prod","tabGroups":[],"folderId":"gone"}]}"#,
    )
    .unwrap();
    let mgr = WorkspaceManager::new_for_test(dir.path());
    assert_eq!(folder_of(&mgr, "ws-1"), None);
}

#[test]
fn export_and_import_carry_the_folder_path() {
    let dir = TempDir::new().unwrap();
    let mgr = manager(&dir);
    mgr.save_folders(vec![
        folder("f1", "Acme", None),
        folder("f2", "Prod", Some("f1")),
    ])
    .unwrap();
    mgr.move_to_folder(&["ws-1".to_string()], Some("f2"))
        .unwrap();
    let json = mgr.export_json(&HashMap::new().into()).unwrap().json;
    let doc: serde_json::Value = serde_json::from_str(&json).unwrap();
    assert_eq!(
        doc["workspaces"][0]["folderPath"],
        serde_json::json!(["Acme", "Prod"])
    );
    assert!(
        doc["workspaces"][1].get("folderPath").is_none(),
        "a workspace at the top level writes no path"
    );

    // Into an empty store: the folders are made, the workspace goes back in.
    let other = TempDir::new().unwrap();
    let target = WorkspaceManager::new_test(other.path());
    let result = target.import_json(&json, &HashMap::new().into()).unwrap();
    assert_eq!(result.imported_count, 2);
    let folders = target.folders().unwrap();
    assert_eq!(folders.len(), 2);
    let summaries = target.get_workspaces().unwrap();
    let prod = summaries.iter().find(|w| w.name == "Prod").unwrap();
    let inner = folders.iter().find(|f| f.name == "Prod").unwrap();
    assert_eq!(prod.folder_id.as_deref(), Some(inner.id.as_str()));
    let home = summaries.iter().find(|w| w.name == "Home").unwrap();
    assert_eq!(home.folder_id, None);

    // Imported again with Keep both: the existing folders are reused.
    let both = WorkspaceImportOptions {
        dry_run: false,
        choices: vec![WorkspaceImportChoice::KeepBoth, WorkspaceImportChoice::Skip],
    };
    target
        .import_json_with(&json, &HashMap::new().into(), &both)
        .unwrap();
    assert_eq!(target.folders().unwrap().len(), 2, "no twin folders");
}

#[test]
fn a_dry_run_import_makes_no_folders() {
    let dir = TempDir::new().unwrap();
    let mgr = manager(&dir);
    let json =
        r#"{"version":"1","workspaces":[{"name":"New","tabGroups":[],"folderPath":["Lab"]}]}"#;
    let dry = WorkspaceImportOptions {
        dry_run: true,
        choices: Vec::new(),
    };
    mgr.import_json_with(json, &HashMap::new().into(), &dry)
        .unwrap();
    assert_eq!(mgr.folders().unwrap().len(), 1);
}

#[test]
fn a_replacing_import_without_a_path_keeps_the_workspace_s_folder() {
    let dir = TempDir::new().unwrap();
    let mgr = manager(&dir);
    mgr.move_to_folder(&["ws-1".to_string()], Some("f1"))
        .unwrap();
    let json = r#"{"version":"1","workspaces":[{"name":"Prod","tabGroups":[]}]}"#;
    let replace = WorkspaceImportOptions {
        dry_run: false,
        choices: vec![WorkspaceImportChoice::Replace],
    };
    mgr.import_json_with(json, &HashMap::new().into(), &replace)
        .unwrap();
    assert_eq!(folder_of(&mgr, "ws-1").as_deref(), Some("f1"));
}
