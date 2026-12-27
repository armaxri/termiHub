use super::*;

#[derive(Debug, Clone, PartialEq)]
struct Item {
    id: String,
    folder: Option<String>,
}

impl FolderedEntry for Item {
    fn foldered_id(&self) -> &str {
        &self.id
    }
    fn folder_id(&self) -> Option<&str> {
        self.folder.as_deref()
    }
    fn set_folder_id(&mut self, folder_id: Option<String>) {
        self.folder = folder_id;
    }
}

fn item(id: &str, folder: Option<&str>) -> Item {
    Item {
        id: id.to_string(),
        folder: folder.map(str::to_string),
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

#[test]
fn a_folder_without_is_expanded_loads_open() {
    let parsed: ListFolder = serde_json::from_str(r#"{"id":"f","name":"Lab"}"#).unwrap();
    assert!(parsed.is_expanded);
    assert_eq!(parsed.parent_id, None);
}

#[test]
fn unknown_folder_keys_round_trip() {
    let parsed: ListFolder =
        serde_json::from_str(r#"{"id":"f","name":"Lab","color":"red"}"#).unwrap();
    let back = serde_json::to_value(&parsed).unwrap();
    assert_eq!(back["color"], "red");
}

#[test]
fn validate_refuses_cycles_missing_parents_and_twin_names() {
    assert!(validate_folders(&[folder("a", "A", None), folder("b", "B", Some("a"))]).is_ok());
    assert!(
        validate_folders(&[folder("a", "A", Some("b")), folder("b", "B", Some("a"))])
            .unwrap_err()
            .contains("inside itself")
    );
    assert!(validate_folders(&[folder("a", "A", Some("x"))])
        .unwrap_err()
        .contains("does not exist"));
    assert!(
        validate_folders(&[folder("a", "A", None), folder("b", "A", None)])
            .unwrap_err()
            .contains("named “A”")
    );
    assert!(validate_folders(&[folder("a", " ", None)]).is_err());
    assert!(validate_folders(&[folder("a", "A", None), folder("a", "B", None)]).is_err());
}

#[test]
fn replacing_folders_moves_entries_of_a_dropped_folder_to_the_top() {
    let mut folders = vec![folder("a", "A", None), folder("b", "B", None)];
    let mut entries = vec![item("1", Some("a")), item("2", Some("b"))];
    replace_folders(&mut folders, &mut entries, vec![folder("a", "A", None)]).unwrap();
    assert_eq!(entries, vec![item("1", Some("a")), item("2", None)]);
}

#[test]
fn a_refused_folder_list_changes_nothing() {
    let mut folders = vec![folder("a", "A", None)];
    let mut entries = vec![item("1", Some("a"))];
    let bad = vec![folder("a", "A", None), folder("b", "A", None)];
    assert!(replace_folders(&mut folders, &mut entries, bad).is_err());
    assert_eq!(folders, vec![folder("a", "A", None)]);
    assert_eq!(entries, vec![item("1", Some("a"))]);
}

#[test]
fn deleting_a_folder_moves_what_is_in_it_to_its_parent() {
    let mut folders = vec![
        folder("a", "A", None),
        folder("b", "B", Some("a")),
        folder("c", "C", Some("b")),
    ];
    let mut entries = vec![item("1", Some("b")), item("2", Some("c"))];
    delete_folder(&mut folders, &mut entries, "b").unwrap();
    assert_eq!(
        folders,
        vec![folder("a", "A", None), folder("c", "C", Some("a"))]
    );
    assert_eq!(entries, vec![item("1", Some("a")), item("2", Some("c"))]);
    assert!(delete_folder(&mut folders, &mut entries, "zz").is_err());
}

#[test]
fn deleting_a_folder_tells_twin_names_apart() {
    let mut folders = vec![
        folder("a", "Lab", None),
        folder("b", "Box", None),
        folder("c", "Lab", Some("b")),
    ];
    let mut entries: Vec<Item> = Vec::new();
    delete_folder(&mut folders, &mut entries, "b").unwrap();
    let names: Vec<&str> = folders.iter().map(|f| f.name.as_str()).collect();
    assert_eq!(names, vec!["Lab", "Lab (1)"]);
}

#[test]
fn moving_to_a_folder_skips_unknown_ids_and_refuses_an_unknown_folder() {
    let folders = vec![folder("a", "A", None)];
    let mut entries = vec![item("1", None), item("2", None)];
    let ids = vec!["1".to_string(), "nope".to_string()];
    assert!(move_to_folder(&folders, &mut entries, &ids, Some("a")).unwrap());
    assert_eq!(entries, vec![item("1", Some("a")), item("2", None)]);
    // Already there: nothing changes.
    assert!(!move_to_folder(&folders, &mut entries, &ids, Some("a")).unwrap());
    assert!(move_to_folder(&folders, &mut entries, &ids, Some("x")).is_err());
    assert!(move_to_folder(&folders, &mut entries, &ids, None).unwrap());
    assert_eq!(entries[0], item("1", None));
}

#[test]
fn a_broken_loaded_folder_list_is_flattened_and_dangling_entries_go_to_the_top() {
    let mut folders = vec![
        folder("a", "A", Some("b")),
        folder("b", "A", Some("a")),
        folder("", "Nameless id", None),
    ];
    let mut entries = vec![item("1", Some("a")), item("2", Some("gone"))];
    repair_loaded(&mut folders, &mut entries);
    assert_eq!(folders.len(), 2);
    assert!(folders.iter().all(|f| f.parent_id.is_none()));
    assert!(validate_folders(&folders).is_ok());
    assert_eq!(entries, vec![item("1", Some("a")), item("2", None)]);
}

#[test]
fn a_folder_path_names_the_folders_from_the_top_down() {
    let folders = vec![folder("a", "Acme", None), folder("b", "Prod", Some("a"))];
    assert_eq!(folder_path(&folders, Some("b")), ["Acme", "Prod"]);
    assert_eq!(folder_path(&folders, Some("a")), ["Acme"]);
    assert!(folder_path(&folders, None).is_empty());
    assert!(folder_path(&folders, Some("gone")).is_empty());
}

#[test]
fn a_looping_folder_path_stops() {
    let folders = vec![folder("a", "A", Some("b")), folder("b", "B", Some("a"))];
    assert!(folder_path(&folders, Some("a")).len() <= 2);
}

#[test]
fn ensure_folder_path_reuses_what_is_there_and_makes_the_rest() {
    let mut folders = vec![folder("a", "Acme", None)];
    let mut n = 0;
    let id = ensure_folder_path(
        &mut folders,
        &["Acme".to_string(), "Prod".to_string()],
        || {
            n += 1;
            format!("new-{n}")
        },
    );
    assert_eq!(id.as_deref(), Some("new-1"));
    assert_eq!(folders.len(), 2);
    assert_eq!(folders[1].parent_id.as_deref(), Some("a"));
    assert_eq!(folders[1].name, "Prod");
    assert!(validate_folders(&folders).is_ok());
    // The same path again makes nothing new.
    let again = ensure_folder_path(
        &mut folders,
        &["Acme".to_string(), "Prod".to_string()],
        || unreachable!(),
    );
    assert_eq!(again.as_deref(), Some("new-1"));
}

#[test]
fn ensure_folder_path_of_nothing_is_the_top_level() {
    let mut folders = Vec::new();
    assert_eq!(ensure_folder_path(&mut folders, &[], || "x".into()), None);
    assert_eq!(
        ensure_folder_path(&mut folders, &["  ".to_string()], || "x".into()),
        None
    );
    assert!(folders.is_empty());
}
