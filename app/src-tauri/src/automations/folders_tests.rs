//! Folders of the Automations list (#7907): storage, migration and reload.

use std::fs;

use serde_json::json;
use tempfile::TempDir;
use termihub_core::util::list_folders::{self, FolderedEntry, ListFolder};

use super::config::{Automation, AutomationFolder};
use super::manager::AutomationManager;
use super::storage::StoreFile;

fn manager(dir: &TempDir) -> AutomationManager {
    AutomationManager::with_storage(StoreFile::in_dir(dir.path())).unwrap()
}

fn automation(id: &str, name: &str) -> Automation {
    serde_json::from_value(json!({ "id": id, "name": name })).unwrap()
}

fn folder(id: &str, name: &str, parent: Option<&str>) -> AutomationFolder {
    serde_json::from_value(json!({ "id": id, "name": name, "parentId": parent })).unwrap()
}

fn folder_of(mgr: &AutomationManager, id: &str) -> Option<String> {
    mgr.get(id).unwrap().folder_id
}

#[test]
fn a_store_from_before_folders_loads_with_every_automation_at_the_top_level() {
    let dir = TempDir::new().unwrap();
    fs::write(
        dir.path().join("automations.json"),
        json!({
            "version": "1",
            "automations": [
                { "id": "a", "name": "A" },
                { "id": "b", "name": "B", "tags": ["x"] }
            ]
        })
        .to_string(),
    )
    .unwrap();
    let mgr = manager(&dir);
    assert!(mgr.folders().unwrap().is_empty());
    let all = mgr.list().unwrap();
    assert_eq!(all.len(), 2, "nothing is lost");
    assert!(all.iter().all(|a| a.folder_id.is_none()));
}

#[test]
fn folders_and_membership_survive_a_restart() {
    let dir = TempDir::new().unwrap();
    let mgr = manager(&dir);
    mgr.save(automation("a", "A")).unwrap();
    mgr.save(automation("b", "B")).unwrap();
    let mut closed = folder("f2", "Nested", Some("f1"));
    closed.is_expanded = false;
    mgr.save_folders(vec![folder("f1", "Deploy", None), closed])
        .unwrap();
    mgr.move_to_folder(&["a".to_string()], Some("f2")).unwrap();

    let reloaded = manager(&dir);
    let folders = reloaded.folders().unwrap();
    assert_eq!(folders.len(), 2);
    assert_eq!(folders[1].parent_id.as_deref(), Some("f1"));
    assert!(!folders[1].is_expanded, "the collapse state is remembered");
    assert!(folders[0].is_expanded);
    assert_eq!(folder_of(&reloaded, "a").as_deref(), Some("f2"));
    assert_eq!(folder_of(&reloaded, "b"), None);
}

#[test]
fn an_empty_store_writes_no_folders_key() {
    let dir = TempDir::new().unwrap();
    let mgr = manager(&dir);
    mgr.save(automation("a", "A")).unwrap();
    let raw = fs::read_to_string(dir.path().join("automations.json")).unwrap();
    assert!(!raw.contains("folders"), "{raw}");
    assert!(!raw.contains("folderId"), "{raw}");
}

#[test]
fn a_save_from_the_editor_keeps_the_stored_folder() {
    let dir = TempDir::new().unwrap();
    let mgr = manager(&dir);
    mgr.save(automation("a", "A")).unwrap();
    mgr.save_folders(vec![folder("f1", "Deploy", None)])
        .unwrap();
    mgr.move_to_folder(&["a".to_string()], Some("f1")).unwrap();
    // The editor's copy was loaded before the move: it has no folder.
    mgr.save(automation("a", "A renamed")).unwrap();
    assert_eq!(folder_of(&mgr, "a").as_deref(), Some("f1"));
}

#[test]
fn a_new_automation_lands_in_its_folder_only_when_the_folder_exists() {
    let dir = TempDir::new().unwrap();
    let mgr = manager(&dir);
    mgr.save_folders(vec![folder("f1", "Deploy", None)])
        .unwrap();
    let mut inside = automation("a", "A");
    inside.folder_id = Some("f1".to_string());
    mgr.save(inside).unwrap();
    let mut lost = automation("b", "B");
    lost.folder_id = Some("gone".to_string());
    mgr.save(lost).unwrap();
    assert_eq!(folder_of(&mgr, "a").as_deref(), Some("f1"));
    assert_eq!(folder_of(&mgr, "b"), None);
}

#[test]
fn deleting_a_folder_keeps_its_contents_in_its_parent() {
    let dir = TempDir::new().unwrap();
    let mgr = manager(&dir);
    mgr.save(automation("a", "A")).unwrap();
    mgr.save_folders(vec![
        folder("top", "Top", None),
        folder("mid", "Mid", Some("top")),
        folder("low", "Low", Some("mid")),
    ])
    .unwrap();
    mgr.move_to_folder(&["a".to_string()], Some("mid")).unwrap();
    mgr.delete_folder("mid").unwrap();

    let reloaded = manager(&dir);
    assert_eq!(folder_of(&reloaded, "a").as_deref(), Some("top"));
    let folders = reloaded.folders().unwrap();
    assert_eq!(folders.len(), 2);
    assert_eq!(folders[1].id, "low");
    assert_eq!(folders[1].parent_id.as_deref(), Some("top"));
    assert!(mgr.delete_folder("mid").is_err(), "deleting twice fails");
}

#[test]
fn deleting_a_folder_renames_a_subfolder_that_would_clash() {
    let dir = TempDir::new().unwrap();
    let mgr = manager(&dir);
    mgr.save_folders(vec![
        folder("x", "Same", None),
        folder("outer", "Outer", None),
        folder("y", "Same", Some("outer")),
    ])
    .unwrap();
    mgr.delete_folder("outer").unwrap();
    let names: Vec<String> = mgr.folders().unwrap().into_iter().map(|f| f.name).collect();
    assert_eq!(names, ["Same", "Same (1)"]);
}

#[test]
fn a_folder_list_with_a_cycle_a_missing_parent_or_twin_names_is_refused() {
    let dir = TempDir::new().unwrap();
    let mgr = manager(&dir);
    let cycle = vec![folder("a", "A", Some("b")), folder("b", "B", Some("a"))];
    assert!(mgr.save_folders(cycle).is_err());
    assert!(mgr
        .save_folders(vec![folder("a", "A", Some("nope"))])
        .is_err());
    assert!(mgr
        .save_folders(vec![folder("a", "Same", None), folder("b", "Same", None)])
        .is_err());
    assert!(mgr.save_folders(vec![folder("a", " ", None)]).is_err());
    assert!(mgr.folders().unwrap().is_empty(), "nothing was stored");
}

#[test]
fn removing_a_folder_from_the_list_moves_its_automations_to_the_top_level() {
    let dir = TempDir::new().unwrap();
    let mgr = manager(&dir);
    mgr.save(automation("a", "A")).unwrap();
    mgr.save_folders(vec![folder("f1", "Deploy", None)])
        .unwrap();
    mgr.move_to_folder(&["a".to_string()], Some("f1")).unwrap();
    mgr.save_folders(Vec::new()).unwrap();
    assert_eq!(folder_of(&manager(&dir), "a"), None);
}

#[test]
fn moving_into_an_unknown_folder_is_refused() {
    let dir = TempDir::new().unwrap();
    let mgr = manager(&dir);
    mgr.save(automation("a", "A")).unwrap();
    assert!(mgr
        .move_to_folder(&["a".to_string()], Some("nope"))
        .is_err());
    mgr.move_to_folder(&["a".to_string()], None).unwrap();
    assert_eq!(folder_of(&mgr, "a"), None);
}

#[test]
fn an_automation_whose_folder_is_gone_reads_as_top_level() {
    let dir = TempDir::new().unwrap();
    fs::write(
        dir.path().join("automations.json"),
        json!({
            "version": "1",
            "folders": [{ "id": "f1", "name": "Kept" }],
            "automations": [
                { "id": "a", "name": "A", "folderId": "f1" },
                { "id": "b", "name": "B", "folderId": "missing" }
            ]
        })
        .to_string(),
    )
    .unwrap();
    let mgr = manager(&dir);
    assert_eq!(folder_of(&mgr, "a").as_deref(), Some("f1"));
    assert_eq!(folder_of(&mgr, "b"), None);
    assert!(mgr.folders().unwrap()[0].is_expanded, "open by default");
}

// ── The shared list-folder rules (#9311) ───────────────────────────────────

#[test]
fn automation_folders_are_the_shared_list_folders() {
    // One type for every foldered list: a folder the manager hands out is a
    // `ListFolder`, so tunnels, file servers and automations share one rule set.
    let shared: ListFolder = folder("f1", "Deploy", None);
    let dir = TempDir::new().unwrap();
    let mgr = manager(&dir);
    mgr.save_folders(vec![shared.clone()]).unwrap();
    let stored: Vec<ListFolder> = mgr.folders().unwrap();
    assert_eq!(stored, vec![shared]);
}

#[test]
fn an_automation_is_a_foldered_entry_of_the_shared_rules() {
    // `delete_folder` from `list_folders` works on automations directly: what
    // was in the deleted folder moves up to its parent.
    let mut folders = vec![
        folder("top", "Top", None),
        folder("mid", "Mid", Some("top")),
    ];
    let mut inside = automation("a", "A");
    inside.set_folder_id(Some("mid".to_string()));
    let mut entries = vec![inside, automation("b", "B")];
    list_folders::delete_folder(&mut folders, &mut entries, "mid").unwrap();
    assert_eq!(entries[0].folder_id(), Some("top"));
    assert_eq!(entries[1].folder_id(), None);
    assert_eq!(entries[0].foldered_id(), "a");
}

#[test]
fn a_broken_folder_list_on_disk_loads_flattened_and_nothing_hides() {
    let dir = TempDir::new().unwrap();
    fs::write(
        dir.path().join("automations.json"),
        json!({
            "version": "1",
            "folders": [
                { "id": "a", "name": "Loop A", "parentId": "b" },
                { "id": "b", "name": "Loop B", "parentId": "a" },
                { "id": "a", "name": "Twin id" },
                { "id": "c", "name": "Loop A" },
                { "id": "", "name": "No id" }
            ],
            "automations": [
                { "id": "x", "name": "X", "folderId": "a" },
                { "id": "y", "name": "Y", "folderId": "gone" }
            ]
        })
        .to_string(),
    )
    .unwrap();
    let mgr = manager(&dir);
    let folders = mgr.folders().unwrap();
    let ids: Vec<&str> = folders.iter().map(|f| f.id.as_str()).collect();
    assert_eq!(ids, ["a", "b", "c"], "unusable folders are dropped");
    assert!(folders.iter().all(|f| f.parent_id.is_none()), "no loops");
    let names: Vec<&str> = folders.iter().map(|f| f.name.as_str()).collect();
    assert_eq!(names, ["Loop A", "Loop B", "Loop A (1)"]);
    assert_eq!(folder_of(&mgr, "x").as_deref(), Some("a"));
    assert_eq!(folder_of(&mgr, "y"), None);
}

#[test]
fn a_saved_folder_list_keeps_its_stored_bytes_and_unknown_keys() {
    let dir = TempDir::new().unwrap();
    fs::write(
        dir.path().join("automations.json"),
        json!({
            "version": "1",
            "folders": [
                { "id": "f1", "name": "Deploy", "parentId": null,
                  "isExpanded": false, "colour": "teal" }
            ],
            "automations": [{ "id": "a", "name": "A", "folderId": "f1" }]
        })
        .to_string(),
    )
    .unwrap();
    let mgr = manager(&dir);
    mgr.save(automation("b", "B")).unwrap();
    let raw: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(dir.path().join("automations.json")).unwrap())
            .unwrap();
    assert_eq!(
        raw["folders"],
        json!([{ "id": "f1", "name": "Deploy", "parentId": null,
                 "isExpanded": false, "colour": "teal" }])
    );
    assert_eq!(raw["automations"][0]["folderId"], "f1");
}
