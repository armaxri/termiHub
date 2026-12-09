//! `apply_folder_move` (#6839): re-parent and reorder folders, ids follow,
//! cycles and name clashes are refused without changing anything.

use super::*;
use crate::terminal::backend::ConnectionConfig;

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

fn conn(name: &str, folder_id: Option<&str>) -> SavedConnection {
    let id = folder_id.map_or(name.to_string(), |f| format!("{f}/{name}"));
    SavedConnection {
        favorite: false,
        extra: Default::default(),
        icon: None,
        icon_color: None,
        icon_emoji: None,
        description: None,
        last_used_at: None,
        id,
        name: name.to_string(),
        config: ConnectionConfig {
            type_id: "local".to_string(),
            settings: serde_json::json!({"shell": "bash"}),
        },
        folder_id: folder_id.map(String::from),
        terminal_options: None,
        source_file: None,
    }
}

/// Customers, Customers/A, Prod, Prod/Db, Staging.
fn tree() -> (Vec<ConnectionFolder>, Vec<SavedConnection>) {
    (
        vec![
            folder("Customers", "Customers", None),
            folder("Customers/A", "A", Some("Customers")),
            folder("Prod", "Prod", None),
            folder("Prod/Db", "Db", Some("Prod")),
            folder("Staging", "Staging", None),
        ],
        vec![conn("web", Some("Prod")), conn("pg", Some("Prod/Db"))],
    )
}

fn ids(folders: &[ConnectionFolder]) -> Vec<&str> {
    folders.iter().map(|f| f.id.as_str()).collect()
}

/// Each folder's parent and id, siblings in their order (what the on-disk tree
/// keeps; the flat array may interleave parents differently).
fn layout(folders: &[ConnectionFolder]) -> Vec<(Option<String>, String)> {
    let mut out: Vec<_> = folders
        .iter()
        .map(|f| (f.parent_id.clone(), f.id.clone()))
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

fn to(parent_id: Option<&str>, index: Option<usize>) -> FolderMoveTarget<'_> {
    FolderMoveTarget { parent_id, index }
}

#[test]
fn reparenting_moves_the_folder_and_its_descendants_ids() {
    let (mut folders, mut connections) = tree();
    let new_id = apply_folder_move(
        &mut folders,
        &mut connections,
        "Prod",
        &to(Some("Customers"), None),
    )
    .unwrap();
    assert_eq!(new_id, "Customers/Prod");
    let prod = folders.iter().find(|f| f.id == "Customers/Prod").unwrap();
    assert_eq!(prod.parent_id.as_deref(), Some("Customers"));
    let db = folders.iter().find(|f| f.name == "Db").unwrap();
    assert_eq!(db.id, "Customers/Prod/Db");
    assert_eq!(db.parent_id.as_deref(), Some("Customers/Prod"));
    let conn_ids: Vec<&str> = connections.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(conn_ids, ["Customers/Prod/web", "Customers/Prod/Db/pg"]);
    // Last among Customers' children.
    let children: Vec<&str> = folders
        .iter()
        .filter(|f| f.parent_id.as_deref() == Some("Customers"))
        .map(|f| f.name.as_str())
        .collect();
    assert_eq!(children, ["A", "Prod"]);
}

#[test]
fn reordering_within_a_parent_keeps_ids() {
    let (mut folders, mut connections) = tree();
    // Staging to the top of the root folders.
    let id = apply_folder_move(
        &mut folders,
        &mut connections,
        "Staging",
        &to(None, Some(0)),
    )
    .unwrap();
    assert_eq!(id, "Staging");
    let roots: Vec<&str> = folders
        .iter()
        .filter(|f| f.parent_id.is_none())
        .map(|f| f.id.as_str())
        .collect();
    assert_eq!(roots, ["Staging", "Customers", "Prod"]);
    // Prod before Customers.
    apply_folder_move(&mut folders, &mut connections, "Prod", &to(None, Some(1))).unwrap();
    let roots: Vec<&str> = folders
        .iter()
        .filter(|f| f.parent_id.is_none())
        .map(|f| f.id.as_str())
        .collect();
    assert_eq!(roots, ["Staging", "Prod", "Customers"]);
    assert_eq!(connections[0].id, "Prod/web");
}

#[test]
fn moving_out_to_the_top_level() {
    let (mut folders, mut connections) = tree();
    let id = apply_folder_move(&mut folders, &mut connections, "Prod/Db", &to(None, None)).unwrap();
    assert_eq!(id, "Db");
    assert_eq!(connections[1].id, "Db/pg");
    assert_eq!(connections[1].folder_id.as_deref(), Some("Db"));
}

#[test]
fn moving_into_itself_or_a_descendant_is_refused_unchanged() {
    for target in ["Prod", "Prod/Db"] {
        let (mut folders, mut connections) = tree();
        let before = (ids(&folders).join(","), connections[0].id.clone());
        let err = apply_folder_move(
            &mut folders,
            &mut connections,
            "Prod",
            &to(Some(target), None),
        )
        .unwrap_err();
        assert!(err
            .to_string()
            .contains("into itself or one of its subfolders"));
        assert_eq!((ids(&folders).join(","), connections[0].id.clone()), before);
    }
}

#[test]
fn a_sibling_name_clash_is_refused_with_the_place() {
    let (mut folders, mut connections) = tree();
    folders.push(folder("Customers/Prod", "Prod", Some("Customers")));
    let err = apply_folder_move(
        &mut folders,
        &mut connections,
        "Prod",
        &to(Some("Customers"), None),
    )
    .unwrap_err();
    assert_eq!(
        err.to_string(),
        "A folder named \u{201c}Prod\u{201d} already exists in \u{201c}Customers\u{201d}"
    );
    assert_eq!(connections[0].id, "Prod/web");
}

#[test]
fn unknown_folder_or_target_is_refused() {
    let (mut folders, mut connections) = tree();
    assert!(apply_folder_move(&mut folders, &mut connections, "Nope", &to(None, None)).is_err());
    assert!(apply_folder_move(
        &mut folders,
        &mut connections,
        "Prod",
        &to(Some("Nope"), None)
    )
    .is_err());
}

#[test]
fn a_move_and_its_reverse_restore_the_tree_exactly() {
    let (orig_folders, orig_connections) = tree();
    let (mut folders, mut connections) = tree();
    let id = apply_folder_move(
        &mut folders,
        &mut connections,
        "Prod",
        &to(Some("Customers"), Some(0)),
    )
    .unwrap();
    // Prod was the second root folder.
    apply_folder_move(&mut folders, &mut connections, &id, &to(None, Some(1))).unwrap();
    assert_eq!(layout(&folders), layout(&orig_folders));
    let back: Vec<_> = connections.iter().map(|c| c.id.clone()).collect();
    let orig: Vec<_> = orig_connections.iter().map(|c| c.id.clone()).collect();
    assert_eq!(back, orig);
}

#[test]
fn is_self_or_descendant_walks_the_parent_chain() {
    let (folders, _) = tree();
    assert!(is_self_or_descendant(&folders, "Prod", "Prod"));
    assert!(is_self_or_descendant(&folders, "Prod", "Prod/Db"));
    assert!(!is_self_or_descendant(&folders, "Prod", "Customers/A"));
    assert!(!is_self_or_descendant(&folders, "Prod/Db", "Prod"));
}
