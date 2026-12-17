//! Every connection-config command that mutates (or reloads) the
//! [`ConnectionManager`] re-folds its authoritative projection region through the
//! single [`commit`] choke point (#3762).
//!
//! The commands are driven end to end against a `tauri::test::mock_app()` carrying
//! the managed state `boot` wires: a real temp-dir [`ConnectionManager`], the
//! three stores it folds into, and a [`ProjectionState`] with every region
//! registered. Before each command every store is *poisoned* with a sentinel the
//! manager does not hold, so "the sentinel is gone" proves the fold ran and "the
//! sentinel survived" proves it did not — for every region, not only the one the
//! command is meant to feed.

use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};
use tauri::test::MockRuntime;
use tauri::{App, Manager};

use super::*;
use crate::agents_projection::projection::AGENTS_REGION;
use crate::agents_projection::store::{AgentsStore, SavedAgentSeed};
use crate::commands::projection::ProjectionState;
use crate::connections_projection::projection::CONNECTIONS_REGION;
use crate::connections_projection::store::ConnectionsStore;
use crate::projection::{ProjectionError, ProjectionFrame, ProjectionSink};
use crate::settings_projection::projection::SETTINGS_REGION;
use crate::settings_projection::store::SettingsStore;
use crate::terminal::backend::ConnectionConfig;

const SENTINEL: &str = "__fold_sentinel__";

/// Records the region of every diff it receives, in delivery order, across all
/// the regions it is subscribed to.
#[derive(Default)]
struct OrderSink {
    regions: Mutex<Vec<String>>,
}

impl ProjectionSink for OrderSink {
    fn deliver(&self, frame: &ProjectionFrame) -> Result<(), ProjectionError> {
        if let ProjectionFrame::Diff(diff) = frame {
            self.regions.lock().unwrap().push(diff.region.clone());
        }
        Ok(())
    }
}

struct Harness {
    app: App<MockRuntime>,
    connections: Arc<ConnectionsStore>,
    agents: Arc<AgentsStore>,
    settings: Arc<SettingsStore>,
    sink: Arc<OrderSink>,
    dir: tempfile::TempDir,
}

fn connection(name: &str, folder_id: Option<&str>) -> SavedConnection {
    SavedConnection {
        favorite: false,
        extra: Default::default(),
        icon: None,
        icon_color: None,
        icon_emoji: None,
        description: None,
        last_used_at: None,
        id: format!("conn-{name}"),
        name: name.to_string(),
        config: ConnectionConfig {
            type_id: "ssh".to_string(),
            settings: json!({ "host": "example.com", "port": 22 }),
        },
        folder_id: folder_id.map(str::to_string),
        terminal_options: None,
        source_file: None,
    }
}

fn folder(id: &str) -> ConnectionFolder {
    ConnectionFolder {
        icon_color: None,
        icon_emoji: None,
        extra: Default::default(),
        id: id.to_string(),
        name: id.to_string(),
        parent_id: None,
        is_expanded: true,
    }
}

fn agent(id: &str) -> SavedRemoteAgent {
    serde_json::from_value(json!({
        "id": id,
        "name": id,
        "config": { "host": "agent.example.com", "port": 22, "username": "u" },
    }))
    .expect("valid agent fixture")
}

/// A mock app wired like `boot`, with a manager already holding one folder, one
/// connection (`Work/Host`) and two agents (`a1`, `a2`).
fn harness() -> Harness {
    let dir = tempfile::tempdir().unwrap();
    let manager =
        ConnectionManager::new_for_test(dir.path(), Arc::new(crate::credential::NullStore))
            .unwrap();
    manager.save_folder(folder("Work")).unwrap();
    manager
        .save_connection(connection("Host", Some("Work")))
        .unwrap();
    manager.save_agent(agent("a1")).unwrap();
    manager.save_agent(agent("a2")).unwrap();

    let app = tauri::test::mock_app();
    app.manage(manager);
    let connections = Arc::new(ConnectionsStore::new());
    let agents = Arc::new(AgentsStore::new());
    let settings = Arc::new(SettingsStore::new());
    app.manage(connections.clone());
    app.manage(agents.clone());
    app.manage(settings.clone());

    let projection = ProjectionState::new();
    let sink = Arc::new(OrderSink::default());
    for (region, snapshot) in [
        (CONNECTIONS_REGION, connections.snapshot()),
        (AGENTS_REGION, agents.snapshot()),
        (SETTINGS_REGION, settings.snapshot()),
    ] {
        projection.projector.register_region(region, snapshot);
        projection
            .projector
            .subscribe(region, format!("sub-{region}"), "C", sink.clone());
    }
    app.manage(projection);

    Harness {
        app,
        connections,
        agents,
        settings,
        sink,
        dir,
    }
}

impl Harness {
    fn manager(&self) -> tauri::State<'_, ConnectionManager> {
        self.app.state::<ConnectionManager>()
    }

    fn handle(&self) -> AppHandle<MockRuntime> {
        self.app.handle().clone()
    }

    /// Put a sentinel the manager does not hold into every store, and forget the
    /// diffs recorded so far.
    fn poison(&self) {
        self.connections
            .replace(Vec::new(), vec![connection(SENTINEL, None)]);
        self.agents.reflect_saved_agents(vec![SavedAgentSeed {
            unverified_install: false,
            legacy_service_command: None,
            favorite_connections: Vec::new(),
            favorite_connection_details: Default::default(),
            description: None,
            id: SENTINEL.to_string(),
            name: SENTINEL.to_string(),
            config: json!({}),
            agent_settings: json!({}),
        }]);
        let mut doc = Map::new();
        doc.insert(SENTINEL.to_string(), Value::Bool(true));
        self.settings.replace(doc);
        self.sink.regions.lock().unwrap().clear();
    }

    /// The regions whose store was re-folded from the manager since [`poison`].
    fn folded(&self) -> Vec<Fold> {
        let mut folded = Vec::new();
        if self
            .connections
            .connection(&format!("conn-{SENTINEL}"))
            .is_none()
        {
            folded.push(Fold::Connections);
        }
        if !self.agents.agent_ids().iter().any(|id| id == SENTINEL) {
            folded.push(Fold::Agents);
        }
        if self.settings.snapshot().get(SENTINEL).is_none() {
            folded.push(Fold::Settings);
        }
        folded
    }

    /// The regions that published a diff since [`poison`], in delivery order.
    fn published(&self) -> Vec<String> {
        self.sink.regions.lock().unwrap().clone()
    }
}

fn connection_id(h: &Harness) -> String {
    h.manager()
        .load_unified_view()
        .unwrap()
        .connections
        .into_iter()
        .find(|c| c.name == "Host")
        .expect("seeded connection")
        .id
}

/// A command invocation against the harness; returns whether it succeeded.
type Invoke = fn(&Harness) -> bool;

/// Every connection-config command that touches the manager, with the regions it
/// must re-fold. A new mutating command belongs here — the source guard below
/// fails until it is listed.
fn mutating_commands() -> Vec<(&'static str, Vec<Fold>, Invoke)> {
    vec![
        (
            "load_connections_and_folders",
            vec![Fold::Connections, Fold::Agents],
            |h| load_connections_and_folders(h.handle(), h.manager()).is_ok(),
        ),
        ("save_connection", vec![Fold::Connections], |h| {
            save_connection(connection("New", None), h.handle(), h.manager()).is_ok()
        }),
        ("duplicate_connection", vec![Fold::Connections], |h| {
            let original = connection_id(h);
            let copy = connection("Copy of Host", Some("Work"));
            duplicate_connection(copy, original, None, h.handle(), h.manager()).is_ok()
        }),
        ("delete_connection", vec![Fold::Connections], |h| {
            delete_connection(connection_id(h), None, h.handle(), h.manager()).is_ok()
        }),
        ("move_connection_to_file", vec![Fold::Connections], |h| {
            let target = h.dir.path().join("external.json");
            let target = Some(target.to_string_lossy().into_owned());
            move_connection_to_file(connection_id(h), None, target, h.handle(), h.manager()).is_ok()
        }),
        ("save_connection_to_file", vec![Fold::Connections], |h| {
            let mut edited = connection("Host", Some("Work"));
            edited.id = connection_id(h);
            let target = h.dir.path().join("external.json");
            edited.source_file = Some(target.to_string_lossy().into_owned());
            save_connection_to_file(edited, None, h.handle(), h.manager()).is_ok()
        }),
        ("save_folder", vec![Fold::Connections], |h| {
            save_folder(folder("Other"), h.handle(), h.manager()).is_ok()
        }),
        ("move_folder", vec![Fold::Connections], |h| {
            h.manager().save_folder(folder("Other")).unwrap();
            let moved = move_folder(
                "Work".to_string(),
                Some("Other".to_string()),
                None,
                h.handle(),
                h.manager(),
            );
            moved.is_ok_and(|id| id == "Other/Work")
        }),
        ("delete_folder", vec![Fold::Connections], |h| {
            delete_folder("Work".to_string(), h.handle(), h.manager()).is_ok()
        }),
        ("save_settings", vec![Fold::Settings], |h| {
            save_settings(AppSettings::default(), h.handle(), h.manager()).is_ok()
        }),
        (
            "reload_external_connections",
            vec![Fold::Connections],
            |h| reload_external_connections(h.handle(), h.manager()).is_ok(),
        ),
        ("save_remote_agent", vec![Fold::Agents], |h| {
            save_remote_agent(agent("a3"), h.handle(), h.manager()).is_ok()
        }),
        ("delete_remote_agent", vec![Fold::Agents], |h| {
            delete_remote_agent("a1".to_string(), h.handle(), h.manager()).is_ok()
        }),
        ("reorder_remote_agents", vec![Fold::Agents], |h| {
            let ids = vec!["a2".to_string(), "a1".to_string()];
            reorder_remote_agents(ids, h.handle(), h.manager()).is_ok()
        }),
        ("reorder_favorites", vec![Fold::Settings], |h| {
            reorder_favorites(vec!["saved:conn-Host".to_string()], h.handle(), h.manager()).is_ok()
        }),
        ("reorder_connections", vec![Fold::Connections], |h| {
            reorder_connections(vec![connection_id(h)], h.handle(), h.manager()).is_ok()
        }),
        (
            "import_connections_with_credentials",
            vec![Fold::Connections],
            |h| {
                let dir = tempfile::tempdir().unwrap();
                h.app.manage(Arc::new(CredentialManager::new(
                    StorageMode::None,
                    dir.path().to_path_buf(),
                )));
                h.app.manage(Arc::new(NamedCredentialRegistry::in_memory()));
                let json = h.manager().export_encrypted_json(None, None).unwrap();
                tauri::async_runtime::block_on(import_connections_with_credentials(
                    json,
                    None,
                    h.handle(),
                    h.manager(),
                    h.app.state::<Arc<CredentialManager>>(),
                    h.app.state::<Arc<NamedCredentialRegistry>>(),
                ))
                .is_ok()
            },
        ),
    ]
}

/// Commands in `connection.rs` that read but never mutate the manager, so they
/// fold nothing.
const READ_ONLY_COMMANDS: &[&str] = &[
    "get_settings",
    "export_connections_encrypted",
    "preview_import",
    "get_recovery_warnings",
];

/// Every mutating command succeeds and re-folds exactly the regions it names —
/// the stores then mirror the manager again — and no other region.
#[test]
fn every_mutating_command_refolds_exactly_its_regions() {
    for (name, expected, invoke) in mutating_commands() {
        let h = harness();
        h.poison();
        assert!(invoke(&h), "{name} succeeds");

        let mut expected = expected;
        let order = |f: &Fold| *f as u8;
        expected.sort_by_key(order);
        assert_eq!(h.folded(), expected, "{name} re-folds exactly {expected:?}");

        if expected.contains(&Fold::Connections) {
            let view = h.manager().load_unified_view().unwrap();
            let stored: Vec<String> = h
                .connections
                .snapshot()
                .get("connections")
                .and_then(Value::as_array)
                .map(|rows| {
                    rows.iter()
                        .filter_map(|r| r["id"].as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let authority: Vec<String> = view.connections.into_iter().map(|c| c.id).collect();
            assert_eq!(stored, authority, "{name}: connections mirror the manager");
        }
        if expected.contains(&Fold::Agents) {
            let view = h.manager().load_unified_view().unwrap();
            let authority: Vec<String> = view.agents.into_iter().map(|a| a.id).collect();
            assert_eq!(h.agents.agent_ids(), authority, "{name}: agents mirror");
        }
    }
}

/// A reload folds agents before connections — the order the command used before
/// the choke point existed, observed on the published region diffs.
#[test]
fn load_folds_agents_then_connections() {
    let h = harness();
    h.poison();
    load_connections_and_folders(h.handle(), h.manager()).unwrap();
    assert_eq!(h.published(), vec![AGENTS_REGION, CONNECTIONS_REGION]);
}

// ── Single authoritative writer: region == disk on failure (#2831) ──────────

/// The `connections` region's tree (`folders` + `connections`) exactly as the
/// projector serves it to a client — without the `savedAs` echo (#3961), which
/// is not part of the persisted tree.
fn region_view(h: &Harness) -> Value {
    let mut view = full_region_view(h);
    view.as_object_mut().unwrap().remove("savedAs");
    view
}

/// The whole `connections` region as the projector serves it to a client.
fn full_region_view(h: &Harness) -> Value {
    h.app
        .state::<ProjectionState>()
        .projector
        .snapshot(CONNECTIONS_REGION)
        .view
}

/// The unified connections tree exactly as it is on disk, in the region's shape
/// (the order of both arrays included).
fn disk_view(h: &Harness) -> Value {
    let view = h.manager().load_unified_view().unwrap();
    json!({
        "folders": serde_json::to_value(&view.folders).unwrap(),
        "connections": serde_json::to_value(&view.connections).unwrap(),
    })
}

/// A harness whose `connections` region already equals disk, holding the
/// seeded `Work/Host` plus two root connections `A` and `B`, in that order.
fn settled_harness() -> Harness {
    let h = harness();
    h.manager().save_connection(connection("A", None)).unwrap();
    h.manager().save_connection(connection("B", None)).unwrap();
    load_connections_and_folders(h.handle(), h.manager()).unwrap();
    assert_eq!(region_view(&h), disk_view(&h), "the region starts at disk");
    h.sink.regions.lock().unwrap().clear();
    h
}

fn region_version(h: &Harness) -> Option<u64> {
    h.app
        .state::<ProjectionState>()
        .projector
        .region_version(CONNECTIONS_REGION)
}

/// Done-when for #2831: a delete whose disk write fails leaves the region
/// byte-identical to disk — order included — with no second (compensating)
/// write: the region version does not move and no diff is published.
#[test]
fn failed_delete_leaves_region_identical_to_disk_with_no_compensating_write() {
    let h = settled_harness();
    let before = region_view(&h);
    let version = region_version(&h);
    let a_id = connection_id_named(&h, "A");

    // The delete targets an external file that does not exist, so the disk
    // write fails and nothing on disk changes.
    let missing = h.dir.path().join("missing.json");
    let result = delete_connection(
        a_id,
        Some(missing.to_string_lossy().into_owned()),
        h.handle(),
        h.manager(),
    );
    assert!(result.is_err(), "the persist fails");

    assert_eq!(
        region_view(&h),
        disk_view(&h),
        "region == disk, order included"
    );
    assert_eq!(region_view(&h), before, "the region never moved");
    assert_eq!(
        region_version(&h),
        version,
        "no write at all hit the region"
    );
    assert!(h.published().is_empty(), "no compensating diff");
}

/// A mutation that fails *after* part of it reached disk republishes exactly
/// what is on disk — here a reorder that was written before a later step of the
/// same operation errored. Folding nothing on failure would leave the region
/// in the old order while disk holds the new one.
#[test]
fn partially_applied_failed_mutation_republishes_exactly_disk() {
    let h = settled_harness();
    let a = connection_id_named(&h, "A");
    let b = connection_id_named(&h, "B");
    let host = connection_id(&h);

    let result: Result<(), String> = commit(&h.handle(), &[Fold::Connections], || {
        h.manager()
            .reorder_connections(&[b.clone(), a.clone(), host.clone()])
            .unwrap();
        Err("a later step of the same mutation failed".to_string())
    });
    assert!(result.is_err());

    assert_eq!(
        region_view(&h),
        disk_view(&h),
        "region == disk, order included"
    );
    let order: Vec<String> = region_view(&h)["connections"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["id"].as_str().unwrap().to_string())
        .collect();
    let pos = |id: &str| order.iter().position(|o| o == id).unwrap();
    assert!(pos(&b) < pos(&a), "the reorder that reached disk shows");
    assert_eq!(
        h.published(),
        vec![CONNECTIONS_REGION],
        "one diff: the disk truth"
    );
}

/// A failed mutation still re-folds its regions from disk, so a store that had
/// drifted from disk (here: poisoned) is reconciled rather than left as is.
#[test]
fn failed_mutation_refolds_its_regions_from_disk() {
    let h = harness();
    h.poison();
    // The persist fails inside the commit: the delete targets an external file
    // that does not exist.
    let missing = h.dir.path().join("missing.json");
    let result = delete_connection(
        connection_id(&h),
        Some(missing.to_string_lossy().into_owned()),
        h.handle(),
        h.manager(),
    );
    assert!(result.is_err(), "the persist fails");
    assert_eq!(h.folded(), vec![Fold::Connections], "only its own region");
    assert_eq!(region_view(&h), disk_view(&h), "region == disk");
}

/// Commits are serialised: a second command's write cannot start while the
/// first command's write and fold are still running, so no fold can publish a
/// view read before another command's write.
#[test]
fn commits_are_serialised_write_and_fold_together() {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc;
    use std::time::Duration;

    let h = Arc::new(bare_handle());
    let (started_tx, started_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel::<()>();
    let second_ran = Arc::new(AtomicBool::new(false));

    let first = {
        let handle = h.clone();
        std::thread::spawn(move || {
            let _: Result<(), ()> = commit(&handle, &[Fold::Connections], || {
                started_tx.send(()).unwrap();
                release_rx.recv().unwrap();
                Ok(())
            });
        })
    };
    started_rx.recv().unwrap();

    let second = {
        let handle = h.clone();
        let ran = second_ran.clone();
        std::thread::spawn(move || {
            let _: Result<(), ()> = commit(&handle, &[Fold::Connections], || {
                ran.store(true, Ordering::SeqCst);
                Ok(())
            });
        })
    };
    std::thread::sleep(Duration::from_millis(100));
    assert!(
        !second_ran.load(Ordering::SeqCst),
        "the second commit waits for the first"
    );
    release_tx.send(()).unwrap();
    first.join().unwrap();
    second.join().unwrap();
    assert!(second_ran.load(Ordering::SeqCst), "then runs");
}

/// A bare app handle for the serialisation test (it folds nothing — no state
/// is managed, so each fold is a best-effort no-op).
fn bare_handle() -> AppHandle<MockRuntime> {
    tauri::test::mock_app().handle().clone()
}

fn connection_id_named(h: &Harness, name: &str) -> String {
    h.manager()
        .load_unified_view()
        .unwrap()
        .connections
        .into_iter()
        .find(|c| c.name == name)
        .expect("seeded connection")
        .id
}

/// The body of each `#[tauri::command]` fn in `connection.rs`, by name.
fn command_bodies(source: &str) -> Vec<(String, String)> {
    let mut commands = Vec::new();
    let chunks: Vec<&str> = source.split("#[tauri::command]").collect();
    for chunk in chunks.iter().skip(1) {
        let header = chunk
            .lines()
            .map(str::trim)
            .find(|l| l.starts_with("pub fn") || l.starts_with("pub async fn"))
            .expect("a command fn follows the attribute");
        let name = header
            .trim_start_matches("pub async fn ")
            .trim_start_matches("pub fn ")
            .split(['(', '<'])
            .next()
            .unwrap()
            .to_string();
        // A command's body ends where the next item's doc comment or attribute
        // begins; good enough to scan for a `commit(` call.
        commands.push((name, chunk.to_string()));
    }
    commands
}

/// Source guard: every command in `connection.rs` is classified as mutating
/// (listed above, and folds through `commit`) or read-only, and no command calls
/// a `fold_*_from_manager` directly — so a new mutation cannot land without a
/// fold, and nobody reintroduces a hand-wired one.
#[test]
fn every_command_is_classified_and_folds_only_through_commit() {
    let source = include_str!("connection.rs");
    let production = source.split("#[cfg(test)]").next().unwrap();

    let direct = production.matches("_from_manager(").count();
    assert_eq!(
        direct, 3,
        "only `Fold::apply` may call a `fold_*_from_manager` (one per region)"
    );

    let mutating: Vec<&str> = mutating_commands().iter().map(|(n, _, _)| *n).collect();
    for (name, body) in command_bodies(production) {
        if READ_ONLY_COMMANDS.contains(&name.as_str()) {
            assert!(
                !body.contains("commit(&app") && !body.contains("commit_id_change(&app"),
                "{name} is listed read-only but folds"
            );
            continue;
        }
        assert!(
            mutating.contains(&name.as_str()),
            "new command `{name}`: list it in `mutating_commands` (with its folds) \
             or in `READ_ONLY_COMMANDS`"
        );
        assert!(
            body.contains("commit(&app") || body.contains("commit_id_change(&app"),
            "{name} mutates the manager but does not go through `commit`"
        );
    }
}

// ── The saved id is echoed with the row it names (#3961) ───────────────────

/// `save_connection` stores a new connection under the id it recomputes from
/// folder + name, and publishes the `arrived-as → persisted` pair in the
/// region's `savedAs` map in the **same** diff as the saved row. A client can
/// then match its optimistic preview to the saved row whichever of that diff
/// and the command's reply reaches it first.
#[test]
fn save_connection_echoes_the_optimistic_id_with_the_saved_row() {
    let h = settled_harness();

    let persisted = save_connection(connection("Fresh", None), h.handle(), h.manager())
        .expect("the persist succeeds");
    assert_ne!(persisted, "conn-Fresh", "the id is recomputed");

    let view = full_region_view(&h);
    assert_eq!(view["savedAs"]["conn-Fresh"], json!(persisted));
    assert!(
        view["connections"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["id"] == json!(persisted)),
        "the saved row is in the same region view"
    );
    assert_eq!(
        h.published(),
        vec![CONNECTIONS_REGION],
        "one diff carries both the row and its echo"
    );
    assert_eq!(region_view(&h), disk_view(&h), "region == disk");
}

// ── A connection id change re-points the settings region too (#7337) ───────

/// Save a broadcast group holding the seeded connection through the command,
/// so disk and the `settings` region both hold it. Returns the connection's id.
fn seed_broadcast_group(h: &Harness) -> String {
    let id = connection_id(h);
    let settings = AppSettings {
        broadcast_groups: Some(vec![crate::connection::settings::BroadcastGroup {
            connection_ids: vec![id.clone()],
            id: "g1".to_string(),
            name: "Group".to_string(),
        }]),
        ..AppSettings::default()
    };
    save_settings(settings, h.handle(), h.manager()).expect("settings save");
    assert_eq!(group_ids_in_region(h), vec![id.clone()], "seeded region");
    h.sink.regions.lock().unwrap().clear();
    id
}

/// The connection ids of the first broadcast group in the `settings` region.
fn group_ids_in_region(h: &Harness) -> Vec<String> {
    h.settings.snapshot()["broadcastGroups"][0]["connectionIds"]
        .as_array()
        .map(|ids| {
            ids.iter()
                .filter_map(|id| id.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

/// The connection ids of the first broadcast group in the persisted settings.
fn group_ids_on_disk(h: &Harness) -> Vec<String> {
    h.manager()
        .get_settings()
        .broadcast_groups
        .unwrap_or_default()
        .first()
        .map(|g| g.connection_ids.clone())
        .unwrap_or_default()
}

/// Renaming a connection re-points the broadcast group on disk; the same
/// command must publish the new id into the `settings` region. Otherwise the
/// region keeps the old id, and the frontend's next whole-document save — built
/// on that view — writes the old id back to disk.
#[test]
fn renaming_a_connection_folds_the_repointed_settings() {
    let h = harness();
    let old_id = seed_broadcast_group(&h);

    let mut renamed = connection("Renamed", Some("Work"));
    renamed.id = old_id.clone();
    let new_id = save_connection(renamed, h.handle(), h.manager()).expect("rename");
    assert_ne!(new_id, old_id, "the rename changed the id");

    assert_eq!(group_ids_on_disk(&h), vec![new_id.clone()], "disk follows");
    assert_eq!(
        group_ids_in_region(&h),
        vec![new_id],
        "the settings region holds the new id"
    );
    assert!(
        h.published().iter().any(|r| r == SETTINGS_REGION),
        "the settings diff was published by the rename"
    );
}

/// Moving a folder changes the ids of the connections below it, and so does a
/// folder rename; each re-points the group and folds the settings region.
#[test]
fn folder_id_changes_fold_the_repointed_settings() {
    type Change = fn(&Harness) -> bool;
    let cases: [(&str, Change); 3] = [
        ("move_folder", |h| {
            h.manager().save_folder(folder("Other")).unwrap();
            move_folder(
                "Work".to_string(),
                Some("Other".to_string()),
                None,
                h.handle(),
                h.manager(),
            )
            .is_ok()
        }),
        ("delete_folder", |h| {
            delete_folder("Work".to_string(), h.handle(), h.manager()).is_ok()
        }),
        ("save_folder", |h| {
            let mut renamed = folder("Work");
            renamed.name = "Job".to_string();
            save_folder(renamed, h.handle(), h.manager()).is_ok()
        }),
    ];
    for (name, change) in cases {
        let h = harness();
        let old_id = seed_broadcast_group(&h);
        assert!(change(&h), "{name} succeeds");

        let on_disk = group_ids_on_disk(&h);
        assert_ne!(on_disk, vec![old_id], "{name}: the id changed on disk");
        assert_eq!(
            group_ids_in_region(&h),
            on_disk,
            "{name}: the settings region equals disk"
        );
    }
}

/// A connection command that re-points nothing leaves the settings region
/// alone: a fold would replace it with the persisted document and take an
/// edit the Settings panel shows but has not saved yet off the screen.
#[test]
fn a_connection_change_that_repoints_nothing_keeps_the_settings_region() {
    let h = harness();
    seed_broadcast_group(&h);
    h.poison();

    // A new connection and a folder's expand flip change no existing id.
    save_connection(connection("New", None), h.handle(), h.manager()).expect("save");
    let mut collapsed = folder("Work");
    collapsed.is_expanded = false;
    save_folder(collapsed, h.handle(), h.manager()).expect("toggle");

    assert_eq!(
        h.folded(),
        vec![Fold::Connections],
        "the settings region was not re-folded"
    );
}
