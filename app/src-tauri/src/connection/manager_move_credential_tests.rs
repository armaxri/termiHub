//! Moving connections between files never loses them (#3577), and stored
//! credentials follow every persisted id change (#3578).

use std::path::Path;
use std::sync::{Arc, Mutex};

use super::*;
use crate::connection::recording_credential_store::RecordingStore;
use crate::credential::null::NullStore;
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

fn take(recorded: &Recorded) -> Vec<ConnectionIdChange> {
    std::mem::take(&mut *recorded.lock().unwrap())
}

fn ssh(id: &str, name: &str, folder_id: Option<&str>) -> SavedConnection {
    SavedConnection {
        favorite: false,
        extra: Default::default(),
        icon: None,
        icon_color: None,
        icon_emoji: None,
        description: None,
        last_used_at: None,
        id: id.to_string(),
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

/// `c` with a typed password it saves.
fn with_password(mut c: SavedConnection, password: &str) -> SavedConnection {
    c.config.settings["password"] = serde_json::json!(password);
    c.config.settings["savePassword"] = serde_json::json!(true);
    c
}

fn local(id: &str, name: &str, folder_id: Option<&str>) -> SavedConnection {
    let mut c = ssh(id, name, folder_id);
    c.config = ConnectionConfig {
        type_id: "local".to_string(),
        settings: serde_json::json!({"shell": "bash"}),
    };
    c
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

fn main_ids(mgr: &ConnectionManager) -> Vec<String> {
    let mut ids: Vec<String> = mgr
        .get_all()
        .unwrap()
        .connections
        .into_iter()
        .map(|c| c.id)
        .collect();
    ids.sort();
    ids
}

/// Ids in an external file, as the file itself places them.
fn file_ids(path: &str) -> Vec<String> {
    let store = read_external_store(path).unwrap();
    let (conns, _) = flatten_tree(&store.children, None);
    let mut ids: Vec<String> = conns.into_iter().map(|c| c.id).collect();
    ids.sort();
    ids
}

fn external_path(dir: &Path, name: &str) -> String {
    dir.join(name).to_str().unwrap().to_string()
}

fn change(old: &str, new: &str) -> ConnectionIdChange {
    ConnectionIdChange::new(old, new)
}

// ── #3577: moves between files ─────────────────────────────────────────────

#[test]
fn moving_a_foldered_external_connection_into_the_main_store_keeps_it() {
    let dir = tempfile::tempdir().unwrap();
    let (mgr, recorded) = manager(dir.path(), Arc::new(NullStore));
    let file = external_path(dir.path(), "shared.json");
    save_external_file(
        &file,
        "shared",
        vec![folder("X", "X", None)],
        vec![local("X/n", "n", Some("X"))],
        &NullStore,
    )
    .unwrap();

    let moved = mgr
        .move_connection_to_file("X/n", Some(&file), None)
        .unwrap();

    // The main store has no folder `X`, so the connection lands at its root.
    assert_eq!(main_ids(&mgr), vec!["n"]);
    assert!(file_ids(&file).is_empty());
    assert_eq!(moved.id, "n");
    assert_eq!(moved.folder_id, None);
    assert_eq!(take(&recorded), vec![change("X/n", "n")]);
}

#[test]
fn moving_a_foldered_main_connection_into_an_external_file_keeps_its_folder() {
    let dir = tempfile::tempdir().unwrap();
    let (mgr, recorded) = manager(dir.path(), Arc::new(NullStore));
    mgr.save_folder(folder("F", "F", None)).unwrap();
    mgr.save_folder(folder("F/G", "G", Some("F"))).unwrap();
    mgr.save_connection(local("a", "a", Some("F/G"))).unwrap();
    take(&recorded);
    let file = external_path(dir.path(), "shared.json");

    mgr.move_connection_to_file("F/G/a", None, Some(file.clone()))
        .unwrap();

    // The file gets the connection's folder chain, so the id is unchanged.
    assert!(main_ids(&mgr).is_empty());
    assert_eq!(file_ids(&file), vec!["F/G/a"]);
    assert!(take(&recorded).is_empty());
}

#[test]
fn a_move_that_cannot_be_written_leaves_the_source_intact() {
    let dir = tempfile::tempdir().unwrap();
    let (mgr, _recorded) = manager(dir.path(), Arc::new(NullStore));
    mgr.save_connection(local("a", "a", None)).unwrap();
    let unwritable = external_path(&dir.path().join("missing-dir"), "x.json");

    assert!(mgr
        .move_connection_to_file("a", None, Some(unwritable))
        .is_err());
    assert_eq!(main_ids(&mgr), vec!["a"]);
}

#[test]
fn moving_onto_a_same_named_connection_keeps_both() {
    let dir = tempfile::tempdir().unwrap();
    let (mgr, recorded) = manager(dir.path(), Arc::new(NullStore));
    mgr.save_connection(local("n", "n", None)).unwrap();
    take(&recorded);
    let file = external_path(dir.path(), "shared.json");
    save_external_file(
        &file,
        "shared",
        vec![],
        vec![local("n", "n", None)],
        &NullStore,
    )
    .unwrap();

    let moved = mgr.move_connection_to_file("n", Some(&file), None).unwrap();

    assert_eq!(main_ids(&mgr), vec!["n", "n (1)"]);
    assert_eq!(moved.id, "n (1)");
    assert_eq!(take(&recorded), vec![change("n", "n (1)")]);
}

#[test]
fn saving_an_external_connection_into_a_folder_the_file_lacks_keeps_it() {
    let dir = tempfile::tempdir().unwrap();
    let (mgr, _recorded) = manager(dir.path(), Arc::new(NullStore));
    let file = external_path(dir.path(), "shared.json");
    let mut c = local("x", "x", None);
    c.source_file = Some(file.clone());
    mgr.save_connection_routed(c.clone()).unwrap();

    // A folder id the file does not have (e.g. deleted meanwhile).
    c.folder_id = Some("Gone".to_string());
    mgr.save_connection_routed(c).unwrap();
    assert_eq!(file_ids(&file), vec!["x"]);
}

// ── #3578: credentials follow every id change ──────────────────────────────

#[test]
fn a_dedup_renamed_sibling_keeps_its_own_credentials() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::with(&[("a", PW, "A"), ("b", PW, "B")]));
    let (mgr, _recorded) = manager(dir.path(), store.clone());
    mgr.save_connection(ssh("a", "a", None)).unwrap();
    mgr.save_connection(ssh("b", "b", None)).unwrap();

    // `a` takes the name `b`; the old `b` becomes `b (1)`.
    mgr.save_connection(ssh("a", "b", None)).unwrap();

    assert_eq!(store.value("a", PW), None);
    assert_eq!(store.value("b", PW).as_deref(), Some("A"));
    assert_eq!(store.value("b (1)", PW).as_deref(), Some("B"));
}

#[test]
fn renaming_an_external_connection_migrates_its_credentials() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let (mgr, _recorded) = manager(dir.path(), store.clone());
    let file = external_path(dir.path(), "shared.json");
    let mut c = with_password(ssh("x", "x", None), "X");
    c.source_file = Some(file.clone());
    mgr.save_connection_routed(c.clone()).unwrap();

    c.name = "y".to_string();
    c.config
        .settings
        .as_object_mut()
        .unwrap()
        .remove("password");
    mgr.save_connection_routed(c).unwrap();

    let scope = mgr.file_scope(&file);
    assert_eq!(store.value(&owner_id("x", Some(&scope)), PW), None);
    assert_eq!(
        store.value(&owner_id("y", Some(&scope)), PW).as_deref(),
        Some("X")
    );
}

#[test]
fn a_rehoming_move_migrates_credentials() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::with(&[("X/n", PW, "N")]));
    let (mgr, _recorded) = manager(dir.path(), store.clone());
    let file = external_path(dir.path(), "shared.json");
    save_external_file(
        &file,
        "shared",
        vec![folder("X", "X", None)],
        vec![ssh("X/n", "n", Some("X"))],
        &NullStore,
    )
    .unwrap();

    mgr.move_connection_to_file("X/n", Some(&file), None)
        .unwrap();

    assert_eq!(store.value("n", PW).as_deref(), Some("N"));
    assert_eq!(store.value("X/n", PW), None);
}

#[test]
fn moving_onto_a_same_named_connection_keeps_the_resident_credentials() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::with(&[("n", PW, "N")]));
    let (mgr, _recorded) = manager(dir.path(), store.clone());
    mgr.save_connection(ssh("n", "n", None)).unwrap();
    let file = external_path(dir.path(), "shared.json");
    save_external_file(
        &file,
        "shared",
        vec![],
        vec![ssh("n", "n", None)],
        &NullStore,
    )
    .unwrap();

    mgr.move_connection_to_file("n", Some(&file), None).unwrap();

    // Ids are only unique per file, so the resident `n` keeps its secret.
    assert_eq!(store.value("n", PW).as_deref(), Some("N"));
    assert_eq!(store.value("n (1)", PW).as_deref(), Some("N"));
}

#[test]
fn a_folder_rename_migrates_every_descendant() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::with(&[
        ("W/x", PW, "X"),
        ("W/D/y", PW, "Y"),
    ]));
    let (mgr, _recorded) = manager(dir.path(), store.clone());
    mgr.save_folder(folder("W", "W", None)).unwrap();
    mgr.save_folder(folder("W/D", "D", Some("W"))).unwrap();
    mgr.save_connection(ssh("x", "x", Some("W"))).unwrap();
    mgr.save_connection(ssh("y", "y", Some("W/D"))).unwrap();

    mgr.save_folder(folder("W", "J", None)).unwrap();

    assert_eq!(store.value("J/x", PW).as_deref(), Some("X"));
    assert_eq!(store.value("J/D/y", PW).as_deref(), Some("Y"));
    assert_eq!(store.value("W/x", PW), None);
    assert_eq!(store.value("W/D/y", PW), None);
}

#[test]
fn deleting_a_folder_migrates_rehomed_connections_without_clobbering() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::with(&[("F/a", PW, "FA"), ("a", PW, "RA")]));
    let (mgr, _recorded) = manager(dir.path(), store.clone());
    mgr.save_folder(folder("F", "F", None)).unwrap();
    let mut root = ssh("a", "a", None);
    root.config.settings["host"] = serde_json::json!("root-host");
    mgr.save_connection(root).unwrap();
    mgr.save_connection(ssh("new-a", "a", Some("F"))).unwrap();
    assert_eq!(main_ids(&mgr), vec!["F/a", "a"]);

    mgr.delete_folder("F").unwrap();

    // Both end up at the root as `a` and `a (1)`; whichever name each gets,
    // its own secret follows it and neither is clobbered.
    assert_eq!(main_ids(&mgr), vec!["a", "a (1)"]);
    let all = mgr.get_all().unwrap();
    let root_id = &all
        .connections
        .iter()
        .find(|c| c.config.settings["host"] == "root-host")
        .unwrap()
        .id;
    let other_id = if root_id == "a" { "a (1)" } else { "a" };
    assert_eq!(store.value(root_id, PW).as_deref(), Some("RA"));
    assert_eq!(store.value(other_id, PW).as_deref(), Some("FA"));
    assert_eq!(store.value("F/a", PW), None);
}

#[test]
fn id_changes_of_connections_without_auth_never_touch_the_store() {
    let dir = tempfile::tempdir().unwrap();
    let locked = RecordingStore {
        fail_gets: true,
        ..Default::default()
    };
    let store = Arc::new(locked);
    let (mgr, _recorded) = manager(dir.path(), store.clone());
    mgr.save_folder(folder("W", "W", None)).unwrap();
    mgr.save_connection(local("x", "x", Some("W"))).unwrap();
    mgr.save_folder(folder("W", "J", None)).unwrap();
    mgr.delete_folder("J").unwrap();
    assert!(store.calls().is_empty(), "{:?}", store.calls());
}

#[test]
fn a_named_credential_is_untouched_by_a_rename() {
    // A `credentialRef` (#3557/#3566) points at the credential's own id.
    let dir = tempfile::tempdir().unwrap();
    let named_key = crate::credential::named::owner_id("cred-1");
    let store = Arc::new(RecordingStore::with(&[(&named_key, PW, "shared")]));
    let (mgr, _recorded) = manager(dir.path(), store.clone());
    let mut c = ssh("a", "a", None);
    c.config.settings["credentialRef"] = serde_json::json!("cred-1");
    c.config.settings["password"] = serde_json::json!("typed");
    c.config.settings["savePassword"] = serde_json::json!(true);
    mgr.save_connection(c.clone()).unwrap();
    c.name = "b".to_string();
    mgr.save_connection(c).unwrap();

    assert_eq!(store.value(&named_key, PW).as_deref(), Some("shared"));
    assert!(store
        .calls()
        .iter()
        .all(|call| !call.contains("named-credential:") || call.starts_with("get")));
    let snapshot = store.snapshot();
    assert_eq!(snapshot.len(), 1, "{snapshot:?}");
}

#[test]
fn renaming_an_external_connection_leaves_a_main_connections_same_id_secret_alone() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let (mgr, _recorded) = manager(dir.path(), store.clone());
    mgr.save_connection(with_password(ssh("x", "x", None), "MAIN"))
        .unwrap();
    let file = external_path(dir.path(), "shared.json");
    let mut c = with_password(ssh("x", "x", None), "EXT");
    c.source_file = Some(file.clone());
    mgr.save_connection_routed(c.clone()).unwrap();

    c.name = "y".to_string();
    c.config
        .settings
        .as_object_mut()
        .unwrap()
        .remove("password");
    mgr.save_connection_routed(c).unwrap();

    let scope = mgr.file_scope(&file);
    assert_eq!(store.value("x", PW).as_deref(), Some("MAIN"));
    assert_eq!(
        store.value(&owner_id("y", Some(&scope)), PW).as_deref(),
        Some("EXT")
    );
    assert_eq!(store.value(&owner_id("x", Some(&scope)), PW), None);
}

// ── #3689: automated manual-corpus items ───────────────────────────────────

fn enable_external_file(mgr: &ConnectionManager, file: &str) {
    let mut settings = mgr.get_settings();
    settings.external_connection_files = vec![crate::connection::settings::ExternalFileConfig {
        path: file.to_string(),
        enabled: true,
    }];
    mgr.save_settings(settings).unwrap();
}

/// MT-CONN-24: dragging an external-file connection into a local (main-store)
/// folder persists that folder, and it survives a reload of the external file.
#[test]
fn an_external_connection_dropped_into_a_main_folder_keeps_it_across_reload() {
    let dir = tempfile::tempdir().unwrap();
    let (mgr, _recorded) = manager(dir.path(), Arc::new(NullStore));
    mgr.save_folder(folder("Local", "Local", None)).unwrap();
    let file = external_path(dir.path(), "shared.json");
    enable_external_file(&mgr, &file);
    let mut c = local("x", "x", None);
    c.source_file = Some(file.clone());
    mgr.save_connection_routed(c.clone()).unwrap();

    // The drop: same connection, now with the main store's folder id.
    c.folder_id = Some("Local".to_string());
    mgr.save_connection_routed(c).unwrap();

    let sources = mgr.load_external_sources();
    assert_eq!(sources.len(), 1);
    assert_eq!(sources[0].error, None);
    let conns = &sources[0].connections;
    assert_eq!(conns.len(), 1, "{conns:?}");
    assert_eq!(conns[0].name, "x");
    assert_eq!(conns[0].folder_id.as_deref(), Some("Local"));
    assert_eq!(conns[0].source_file.as_deref(), Some(file.as_str()));
}

/// The gap behind the guided MT-CONN-13: an encrypted export carries a saved
/// password into a fresh install, and the import reports it.
#[test]
fn an_encrypted_export_round_trips_a_saved_password() {
    let src_dir = tempfile::tempdir().unwrap();
    let src_store = Arc::new(RecordingStore::default());
    let (src, _r) = manager(src_dir.path(), src_store.clone());
    src.save_connection(with_password(ssh("a", "a", None), "s3cret"))
        .unwrap();
    assert_eq!(src_store.value("a", PW).as_deref(), Some("s3cret"));

    let json = src.export_encrypted_json(Some("export-pw"), None).unwrap();
    assert!(
        !json.contains("s3cret"),
        "the export must not carry plaintext"
    );

    let dst_dir = tempfile::tempdir().unwrap();
    let dst_store = Arc::new(RecordingStore::default());
    let (dst, _r) = manager(dst_dir.path(), dst_store.clone());
    let result = dst.import_encrypted_json(&json, Some("export-pw")).unwrap();

    assert_eq!(result.connections_imported, 1);
    assert_eq!(result.connections_skipped, 0);
    assert_eq!(result.credentials_imported, 1);
    assert_eq!(main_ids(&dst), vec!["a"]);
    assert_eq!(dst_store.value("a", PW).as_deref(), Some("s3cret"));
}

#[test]
fn an_encrypted_import_with_the_wrong_password_imports_nothing() {
    let src_dir = tempfile::tempdir().unwrap();
    let (src, _r) = manager(src_dir.path(), Arc::new(RecordingStore::default()));
    src.save_connection(with_password(ssh("a", "a", None), "s3cret"))
        .unwrap();
    let json = src.export_encrypted_json(Some("export-pw"), None).unwrap();

    let dst_dir = tempfile::tempdir().unwrap();
    let dst_store = Arc::new(RecordingStore::default());
    let (dst, _r) = manager(dst_dir.path(), dst_store.clone());
    assert!(dst.import_encrypted_json(&json, Some("wrong")).is_err());
    assert!(main_ids(&dst).is_empty());
    assert!(dst_store.snapshot().is_empty());
}

/// Importing a connection whose id already exists skips it — and must not
/// overwrite that existing connection's own saved password either.
#[test]
fn an_encrypted_import_does_not_clobber_a_skipped_connections_password() {
    let src_dir = tempfile::tempdir().unwrap();
    let (src, _r) = manager(src_dir.path(), Arc::new(RecordingStore::default()));
    src.save_connection(with_password(ssh("a", "a", None), "FROM-EXPORT"))
        .unwrap();
    src.save_connection(with_password(ssh("b", "b", None), "B"))
        .unwrap();
    let json = src.export_encrypted_json(Some("export-pw"), None).unwrap();

    let dst_dir = tempfile::tempdir().unwrap();
    let dst_store = Arc::new(RecordingStore::default());
    let (dst, _r) = manager(dst_dir.path(), dst_store.clone());
    dst.save_connection(with_password(ssh("a", "a", None), "LOCAL"))
        .unwrap();

    let result = dst.import_encrypted_json(&json, Some("export-pw")).unwrap();

    assert_eq!(main_ids(&dst), vec!["a", "b"]);
    assert_eq!(dst_store.value("a", PW).as_deref(), Some("LOCAL"));
    assert_eq!(dst_store.value("b", PW).as_deref(), Some("B"));
    assert_eq!(result.credentials_imported, 1);
    assert_eq!(result.connections_imported, 1);
    assert_eq!(result.connections_skipped, 1);
}

/// Re-importing an export into the store that wrote it adds nothing, so it
/// must report nothing imported — not every connection in the file (#4210).
#[test]
fn re_importing_an_export_into_the_same_store_reports_nothing_imported() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let (mgr, _r) = manager(dir.path(), store.clone());
    mgr.save_connection(with_password(ssh("a", "a", None), "A"))
        .unwrap();
    mgr.save_connection(with_password(ssh("b", "b", None), "B"))
        .unwrap();
    let json = mgr.export_encrypted_json(Some("export-pw"), None).unwrap();

    let result = mgr.import_encrypted_json(&json, Some("export-pw")).unwrap();

    assert_eq!(result.connections_imported, 0);
    assert_eq!(result.connections_skipped, 2);
    assert_eq!(result.credentials_imported, 0);
    assert_eq!(main_ids(&mgr), vec!["a", "b"]);
}

/// A partial overlap counts only the connections actually added (#4210).
#[test]
fn an_encrypted_import_counts_only_the_connections_it_added() {
    let src_dir = tempfile::tempdir().unwrap();
    let (src, _r) = manager(src_dir.path(), Arc::new(RecordingStore::default()));
    src.save_connection(ssh("a", "a", None)).unwrap();
    src.save_connection(ssh("b", "b", None)).unwrap();
    src.save_connection(ssh("c", "c", None)).unwrap();
    let json = src.export_encrypted_json(None, None).unwrap();

    let dst_dir = tempfile::tempdir().unwrap();
    let (dst, _r) = manager(dst_dir.path(), Arc::new(RecordingStore::default()));
    dst.save_connection(ssh("a", "a", None)).unwrap();

    let result = dst.import_encrypted_json(&json, None).unwrap();

    assert_eq!(result.connections_imported, 2);
    assert_eq!(result.connections_skipped, 1);
    assert_eq!(main_ids(&dst), vec!["a", "b", "c"]);
}

/// The preview counts and names what the store already holds, so the dialog
/// can say what the import will skip before it runs (#8700).
#[test]
fn the_import_preview_counts_what_the_store_already_holds() {
    let src_dir = tempfile::tempdir().unwrap();
    let (src, _r) = manager(src_dir.path(), Arc::new(RecordingStore::default()));
    src.save_connection(ssh("a", "a", None)).unwrap();
    src.save_connection(ssh("b", "b", None)).unwrap();
    src.save_connection(ssh("c", "c", None)).unwrap();
    src.save_agent(agent("a1")).unwrap();
    src.save_agent(agent("a2")).unwrap();
    let json = src.export_encrypted_json(None, None).unwrap();

    let dst_dir = tempfile::tempdir().unwrap();
    let (dst, _r) = manager(dst_dir.path(), Arc::new(RecordingStore::default()));
    dst.save_connection(ssh("a", "a", None)).unwrap();
    dst.save_connection(ssh("c", "c", None)).unwrap();
    dst.save_agent(agent("a2")).unwrap();

    let preview = dst.preview_import(&json).unwrap();

    assert_eq!(preview.connection_count, 3);
    assert_eq!(preview.connections_present, 2);
    assert_eq!(preview.present_connection_names, vec!["a", "c"]);
    assert_eq!(preview.agent_count, 2);
    assert_eq!(preview.agents_present, 1);
    // The preview writes nothing.
    assert_eq!(main_ids(&dst), vec!["a", "c"]);

    // The import then skips exactly what the preview named.
    let result = dst.import_encrypted_json(&json, None).unwrap();
    assert_eq!(result.connections_skipped, preview.connections_present);
    assert_eq!(result.agents_skipped, preview.agents_present);
    assert_eq!(result.imported_connection_ids, vec!["b"]);
}

/// A fresh store holds none of the file, so nothing is marked as present.
#[test]
fn the_import_preview_marks_nothing_present_in_an_empty_store() {
    let src_dir = tempfile::tempdir().unwrap();
    let (src, _r) = manager(src_dir.path(), Arc::new(RecordingStore::default()));
    src.save_connection(ssh("a", "a", None)).unwrap();
    let json = src.export_encrypted_json(None, None).unwrap();

    let dst_dir = tempfile::tempdir().unwrap();
    let (dst, _r) = manager(dst_dir.path(), Arc::new(RecordingStore::default()));
    let preview = dst.preview_import(&json).unwrap();

    assert_eq!(preview.connection_count, 1);
    assert_eq!(preview.connections_present, 0);
    assert!(preview.present_connection_names.is_empty());
    assert_eq!(preview.agents_present, 0);
}

/// The result names the folders the import created, parents first, and the
/// connections it added, so Undo removes exactly those (#8700).
#[test]
fn an_import_names_the_folders_and_connections_it_created() {
    let dir = tempfile::tempdir().unwrap();
    let (mgr, _r) = manager(dir.path(), Arc::new(RecordingStore::default()));
    mgr.save_connection(ssh("old", "old", None)).unwrap();
    let json = r#"{
        "version": "2",
        "children": [
            {"type": "folder", "name": "Work", "children": [
                {"type": "folder", "name": "Lab", "children": [
                    {"type": "connection", "name": "web",
                     "config": {"type": "local", "config": {"shell": "bash"}}}
                ]}
            ]},
            {"type": "connection", "name": "old",
             "config": {"type": "local", "config": {"shell": "bash"}}}
        ],
        "agents": []
    }"#;

    let result = mgr.import_encrypted_json(json, None).unwrap();

    assert_eq!(result.created_folder_ids, vec!["Work", "Work/Lab"]);
    assert_eq!(result.imported_connection_ids, vec!["Work/Lab/web"]);
    assert_eq!(result.connections_skipped, 1);
}

fn agent(id: &str) -> SavedRemoteAgent {
    serde_json::from_value(serde_json::json!({
        "id": id,
        "name": id,
        "config": { "host": "agent.example.com", "port": 22, "username": "u" },
    }))
    .expect("valid agent fixture")
}

/// Agents are counted like connections: added ones as imported, ones the
/// store already holds as skipped — so a file with only agents is not
/// reported as "Nothing imported" (#4380).
#[test]
fn an_import_counts_the_agents_it_added_and_skipped() {
    let src_dir = tempfile::tempdir().unwrap();
    let (src, _r) = manager(src_dir.path(), Arc::new(RecordingStore::default()));
    src.save_agent(agent("a1")).unwrap();
    src.save_agent(agent("a2")).unwrap();
    src.save_agent(agent("a3")).unwrap();
    let json = src.export_encrypted_json(None, None).unwrap();

    let dst_dir = tempfile::tempdir().unwrap();
    let (dst, _r) = manager(dst_dir.path(), Arc::new(RecordingStore::default()));
    dst.save_agent(agent("a2")).unwrap();

    let result = dst.import_encrypted_json(&json, None).unwrap();

    assert_eq!(result.connections_imported, 0);
    assert_eq!(result.connections_skipped, 0);
    assert_eq!(result.agents_imported, 2);
    assert_eq!(result.agents_skipped, 1);
    let mut agent_ids: Vec<String> = dst
        .get_all()
        .unwrap()
        .agents
        .into_iter()
        .map(|a| a.id)
        .collect();
    agent_ids.sort();
    assert_eq!(agent_ids, vec!["a1", "a2", "a3"]);
}

/// The per-connection icon colour and emoji (#5008) survive a restart (a
/// fresh manager on the same directory) and an export → import round trip.
#[test]
fn icon_color_and_emoji_survive_restart_and_export_import() {
    let src_dir = tempfile::tempdir().unwrap();
    let (src, _r) = manager(src_dir.path(), Arc::new(RecordingStore::default()));
    let mut conn = ssh("prod", "prod", None);
    conn.icon_color = Some("red".to_string());
    conn.icon_emoji = Some("\u{1F680}".to_string());
    src.save_connection(conn).unwrap();

    let find = |m: &ConnectionManager| {
        m.get_all()
            .unwrap()
            .connections
            .into_iter()
            .find(|c| c.id == "prod")
            .expect("prod connection")
    };

    let (restarted, _r) = manager(src_dir.path(), Arc::new(RecordingStore::default()));
    let reloaded = find(&restarted);
    assert_eq!(reloaded.icon_color.as_deref(), Some("red"));
    assert_eq!(reloaded.icon_emoji.as_deref(), Some("\u{1F680}"));

    let json = src.export_encrypted_json(None, None).unwrap();
    let dst_dir = tempfile::tempdir().unwrap();
    let (dst, _r) = manager(dst_dir.path(), Arc::new(RecordingStore::default()));
    dst.import_encrypted_json(&json, None).unwrap();
    let imported = find(&dst);
    assert_eq!(imported.icon_color.as_deref(), Some("red"));
    assert_eq!(imported.icon_emoji.as_deref(), Some("\u{1F680}"));
}

/// #5020: a folder's icon colour + emoji survive a save, a restart (a fresh
/// manager reading the same directory), a rename, and export/import.
#[test]
fn folder_icon_colour_and_emoji_survive_restart_rename_and_export_import() {
    let src_dir = tempfile::tempdir().unwrap();
    let (src, _r) = manager(src_dir.path(), Arc::new(RecordingStore::default()));
    let mut work = folder("Work", "Work", None);
    work.icon_color = Some("teal".to_string());
    work.icon_emoji = Some("\u{1F4BC}".to_string());
    src.save_folder(work.clone()).unwrap();
    src.save_connection(local("Work/a", "a", Some("Work")))
        .unwrap();

    let styled = |mgr: &ConnectionManager, id: &str| {
        let f = mgr
            .get_all()
            .unwrap()
            .folders
            .into_iter()
            .find(|f| f.id == id)
            .unwrap_or_else(|| panic!("folder {id} missing"));
        (f.icon_color, f.icon_emoji)
    };
    let expected = (Some("teal".to_string()), Some("\u{1F4BC}".to_string()));

    let (restarted, _r) = manager(src_dir.path(), Arc::new(RecordingStore::default()));
    assert_eq!(styled(&restarted, "Work"), expected, "after restart");

    let json = src.export_encrypted_json(None, None).unwrap();
    assert!(json.contains("\"iconColor\": \"teal\""), "{json}");

    let dst_dir = tempfile::tempdir().unwrap();
    let (dst, _r) = manager(dst_dir.path(), Arc::new(RecordingStore::default()));
    dst.import_encrypted_json(&json, None).unwrap();
    assert_eq!(styled(&dst, "Work"), expected, "after export/import");

    let mut renamed = work;
    renamed.name = "Office".to_string();
    src.save_folder(renamed).unwrap();
    assert_eq!(styled(&src, "Office"), expected, "after rename");
}

/// #5020: clearing the style (sending the folder without the fields) removes
/// it — the IPC copy is authoritative for the known fields.
#[test]
fn folder_icon_style_can_be_cleared() {
    let dir = tempfile::tempdir().unwrap();
    let (mgr, _r) = manager(dir.path(), Arc::new(RecordingStore::default()));
    let mut work = folder("Work", "Work", None);
    work.icon_color = Some("#123456".to_string());
    mgr.save_folder(work).unwrap();
    mgr.save_folder(folder("Work", "Work", None)).unwrap();

    let (restarted, _r) = manager(dir.path(), Arc::new(RecordingStore::default()));
    let f = restarted.get_all().unwrap().folders.remove(0);
    assert!(f.icon_color.is_none() && f.icon_emoji.is_none(), "{f:?}");
    assert!(f.extra.is_empty(), "{:?}", f.extra);
}
