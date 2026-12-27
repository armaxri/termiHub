use std::fs;
use std::path::PathBuf;
use termihub_core::util::quote_name::quote_name;

use anyhow::{Context, Result};
use tauri::{AppHandle, Runtime};

use super::config::{ConnectionStore, ConnectionTreeNode, FlatConnectionStore, SavedRemoteAgent};
use super::recovery::{RecoveryResult, RecoveryWarning, RecoveryWarningKind};
use super::tree::flatten_tree;
use crate::utils::config_paths::resolve_app_config_dir;
use crate::utils::fs::write_atomic;
use crate::utils::migrate::{
    guard_not_newer, keep_lossy_store, load_versioned, newer_version_warning, read_store_text,
    read_unknown_fields, recover_corrupt_store, release_unbacked_corrupt, LoadOutcome, Salvage,
    VersionedStore,
};

const FILE_NAME: &str = "connections.json";

/// Handles reading/writing the connections JSON file.
pub struct ConnectionStorage {
    file_path: PathBuf,
}

impl ConnectionStorage {
    /// Create a new storage instance, resolving the config directory.
    ///
    /// If `TERMIHUB_CONFIG_DIR` is set, it overrides the default Tauri config directory.
    pub fn new<R: Runtime>(app_handle: &AppHandle<R>) -> Result<Self> {
        let config_dir = resolve_app_config_dir(app_handle)?;

        tracing::info!("Using config directory: {}", config_dir.display());

        fs::create_dir_all(&config_dir).context("Failed to create config directory")?;

        Ok(Self {
            file_path: config_dir.join(FILE_NAME),
        })
    }

    /// Load the connections file, recovering gracefully from corruption.
    ///
    /// - If the file is missing, returns defaults with no warnings.
    /// - If parsing succeeds, flattens the tree to in-memory arrays.
    /// - If the file was written by a newer schema, runs on defaults and leaves
    ///   it untouched.
    /// - If parsing fails, backs up to a fresh `.bak[.N]` and attempts recursive
    ///   node recovery; the file is never rewritten when the backup failed.
    pub fn load_with_recovery(&self) -> Result<RecoveryResult<FlatConnectionStore>> {
        if !self.file_path.exists() {
            return Ok(RecoveryResult {
                data: FlatConnectionStore {
                    connections: Vec::new(),
                    folders: Vec::new(),
                    agents: Vec::new(),
                },
                warnings: Vec::new(),
            });
        }

        // Bytes, not `read_to_string` (#7319): a byte that is not valid UTF-8
        // failed the read itself, before the recovery below — connections were
        // unavailable on every start. `bad_utf8` carries the reason; `data` is
        // then the text with the bad bytes replaced.
        let (data, bad_utf8) = read_store_text(&self.file_path, FILE_NAME)?;

        // Version gate first: read the on-disk `version` before
        // the typed parse. A current/older file loads (or migrates) as usual; a
        // NEWER file is left completely intact and reported — never treated as
        // corrupt and reset. Only a genuinely-unparseable file falls through to
        // the granular per-node recovery below.
        let detail = match load_versioned::<ConnectionStore>(&data) {
            LoadOutcome::Loaded { data: store, .. } => {
                let (store, warnings) = match bad_utf8 {
                    // Everything but the bad bytes is readable: keep it all,
                    // back the original up and rewrite the file as valid text.
                    Some(detail) => {
                        let kept =
                            keep_lossy_store(&self.file_path, FILE_NAME, store, detail, |store| {
                                self.save_store(store)
                            });
                        (kept.data, kept.warnings)
                    }
                    None => {
                        // The file parses again, so a guard armed by an earlier
                        // failed backup has nothing left to protect (#4466).
                        release_unbacked_corrupt(&self.file_path);
                        (store, Vec::new())
                    }
                };
                let (connections, folders) = flatten_tree(&store.children, None);
                let mut flat = FlatConnectionStore {
                    connections,
                    folders,
                    agents: store.agents,
                };
                self.migrate_plugin_type_ids(&mut flat);
                return Ok(RecoveryResult {
                    data: flat,
                    warnings,
                });
            }
            LoadOutcome::Newer(err) => {
                tracing::error!("{err}");
                return Ok(RecoveryResult {
                    data: FlatConnectionStore {
                        connections: Vec::new(),
                        folders: Vec::new(),
                        agents: Vec::new(),
                    },
                    warnings: vec![newer_version_warning(FILE_NAME, &err)],
                });
            }
            // Genuinely unparseable at/below the current version: the shared
            // rule backs the file up to a fresh `.bak`, salvages per
            // node on the migrated document, and rewrites it
            // only once the backup is on disk.
            LoadOutcome::Corrupt(detail) => match bad_utf8 {
                Some(encoding) => format!("{encoding}; {detail}"),
                None => detail,
            },
        };

        let recovered = recover_corrupt_store::<ConnectionStore>(
            &self.file_path,
            FILE_NAME,
            &data,
            detail,
            |store| self.save_store(store),
        )?;
        let (connections, folders) = flatten_tree(&recovered.data.children, None);
        let mut flat = FlatConnectionStore {
            connections,
            folders,
            agents: recovered.data.agents,
        };
        self.migrate_plugin_type_ids(&mut flat);

        Ok(RecoveryResult {
            data: flat,
            warnings: recovered.warnings,
        })
    }

    /// Rewrite legacy (load-order-disambiguated) plugin connection-type ids to
    /// their stable `plugin:<plugin-id>:<type>` form, resolving them
    /// against the plugins installed next to this file. A connection whose
    /// plugin is not installed is kept unchanged. When anything was rewritten the
    /// result is persisted right away (best-effort) so the resolution sticks even
    /// if the plugin set changes before the next user edit.
    fn migrate_plugin_type_ids(&self, flat: &mut FlatConnectionStore) {
        let Some(resolver) = self.legacy_type_resolver() else {
            return;
        };
        if super::plugin_type_ids::migrate_connections(&mut flat.connections, &resolver) {
            if let Err(e) = self.save_flat(flat) {
                tracing::warn!("Failed to persist migrated plugin connection types: {e:#}");
            }
        }
    }

    /// The legacy plugin type-id resolver for this store's config
    /// directory, so other readers of connection configs (external files,
    /// imports — #3343) resolve against the same installed plugins.
    pub fn legacy_type_resolver(&self) -> Option<termihub_core::connection::LegacyTypeIdResolver> {
        super::plugin_type_ids::legacy_resolver_beside(&self.file_path)
    }

    /// Save the connection store to disk (pretty-printed JSON).
    ///
    /// Takes the on-disk `ConnectionStore` (nested tree format). Before writing,
    /// [`guard_not_newer`] refuses to overwrite a file written by a newer schema
    /// version, so an older build can never clobber a newer one's
    /// connections. (`save_flat` routes through here, so it is guarded too.)
    pub fn save_store(&self, store: &ConnectionStore) -> Result<()> {
        self.guard_not_newer()?;

        let data =
            serde_json::to_string_pretty(store).context("Failed to serialize connections")?;

        write_atomic(&self.file_path, &data).context("Failed to write connections file")?;

        Ok(())
    }

    /// Save flat in-memory data to disk by first building the nested tree.
    ///
    /// The flat in-memory model never holds the file's unknown top-level
    /// fields, so they are re-read from disk and carried forward —
    /// only after the version guard passed, so they come from a same-or-older
    /// schema.
    pub fn save_flat(&self, flat: &FlatConnectionStore) -> Result<()> {
        self.guard_not_newer()?;
        let tree = super::tree::build_tree(&flat.connections, &flat.folders);
        let store = ConnectionStore {
            version: ConnectionStore::CURRENT_VERSION.to_string(),
            children: tree,
            agents: flat.agents.clone(),
            extra: read_unknown_fields(&self.file_path, &ConnectionStore::KNOWN_FIELDS),
        };
        self.save_store(&store)
    }

    fn guard_not_newer(&self) -> Result<()> {
        guard_not_newer(
            &self.file_path,
            ConnectionStore::STORE_NAME,
            ConnectionStore::CURRENT_VERSION,
        )
    }

    /// A path next to `connections.json` (in the config directory).
    pub fn sibling(&self, file_name: &str) -> PathBuf {
        self.file_path.with_file_name(file_name)
    }

    /// Create a storage instance pointing directly at `file_path`.
    /// Only available in tests; production code must go through `new()`.
    #[cfg(test)]
    pub fn new_for_test(file_path: std::path::PathBuf) -> Self {
        Self { file_path }
    }
}

/// Granular per-node recovery of a readable-but-invalid
/// `connections.json` document (already migrated): every tree node
/// and agent entry that still parses is kept, the corrupt ones are dropped with
/// a warning each, and the unknown top-level fields ride along.
/// A non-object document is unsalvageable (the caller resets).
pub(crate) fn salvage_connection_store(
    value: &serde_json::Value,
    file_name: &str,
) -> Salvage<ConnectionStore> {
    let Some(obj) = value.as_object() else {
        return Salvage::Unsalvageable;
    };
    let mut warnings = Vec::new();
    let mut children = Vec::new();
    let mut agents = Vec::new();

    if let Some(arr) = obj.get("children").and_then(|v| v.as_array()) {
        recover_nodes_recursive(arr, &mut children, &mut warnings, "");
    }

    if let Some(arr) = obj.get("agents").and_then(|v| v.as_array()) {
        for (i, entry) in arr.iter().enumerate() {
            match serde_json::from_value::<SavedRemoteAgent>(entry.clone()) {
                Ok(agent) => agents.push(agent),
                Err(e) => {
                    let name = entry
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("unknown");
                    warnings.push(RecoveryWarning {
                        kind: RecoveryWarningKind::Recovered,
                        backup_path: None,
                        file_name: file_name.to_string(),
                        message: format!(
                            "Removed corrupt agent entry at index {i} ({name}).",
                            name = quote_name(&name)
                        ),
                        details: Some(e.to_string()),
                    });
                    tracing::warn!("Dropped corrupt agent at index {i} (\"{name}\"): {e}");
                }
            }
        }
    }

    // If no per-entry warnings, the top-level structure itself was broken
    if warnings.is_empty() {
        warnings.push(RecoveryWarning {
            kind: RecoveryWarningKind::Recovered,
            backup_path: None,
            file_name: file_name.to_string(),
            message: "Connections file had an invalid structure and has been repaired.".to_string(),
            details: None,
        });
    }

    let extra = obj
        .iter()
        .filter(|(key, _)| !ConnectionStore::KNOWN_FIELDS.contains(&key.as_str()))
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();

    Salvage::Recovered {
        data: ConnectionStore {
            version: ConnectionStore::CURRENT_VERSION.to_string(),
            children,
            agents,
            extra,
        },
        warnings,
    }
}

/// The unknown fields of a raw folder entry (#3947): everything but the keys
/// the typed [`ConnectionTreeNode::Folder`] owns, so a folder rebuilt by the
/// granular recovery keeps them like a cleanly parsed one does.
fn folder_extra(entry: &serde_json::Value) -> super::config::NodeExtra {
    const OWNED: [&str; 6] = [
        "type",
        "name",
        "isExpanded",
        "children",
        "iconColor",
        "iconEmoji",
    ];
    entry
        .as_object()
        .map(|fields| {
            fields
                .iter()
                .filter(|(key, _)| !OWNED.contains(&key.as_str()))
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect()
        })
        .unwrap_or_default()
}

/// Recursively recover valid tree nodes from a JSON array,
/// dropping corrupt entries and recording warnings.
fn recover_nodes_recursive(
    arr: &[serde_json::Value],
    recovered: &mut Vec<ConnectionTreeNode>,
    warnings: &mut Vec<RecoveryWarning>,
    path_context: &str,
) {
    for (i, entry) in arr.iter().enumerate() {
        let name = entry
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown");
        let node_path = if path_context.is_empty() {
            name.to_string()
        } else {
            format!("{}/{}", path_context, name)
        };

        let type_str = entry.get("type").and_then(|v| v.as_str());

        match type_str {
            Some("folder") => {
                // Try to recover children recursively even if this folder partially fails
                let is_expanded = entry
                    .get("isExpanded")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);

                let mut child_nodes = Vec::new();
                if let Some(child_arr) = entry.get("children").and_then(|v| v.as_array()) {
                    recover_nodes_recursive(child_arr, &mut child_nodes, warnings, &node_path);
                }

                let opt_str = |key: &str| entry.get(key).and_then(|v| v.as_str()).map(String::from);
                recovered.push(ConnectionTreeNode::Folder {
                    name: name.to_string(),
                    is_expanded,
                    children: child_nodes,
                    icon_color: opt_str("iconColor"),
                    icon_emoji: opt_str("iconEmoji"),
                    extra: folder_extra(entry),
                });
            }
            Some("connection") => {
                match serde_json::from_value::<ConnectionTreeNode>(entry.clone()) {
                    Ok(node) => recovered.push(node),
                    Err(e) => {
                        warnings.push(RecoveryWarning {
                            kind: RecoveryWarningKind::Recovered,
                            backup_path: None,
                            file_name: FILE_NAME.to_string(),
                            message: format!(
                                "Removed corrupt connection at index {i} ({node_path}).",
                                node_path = quote_name(&node_path)
                            ),
                            details: Some(e.to_string()),
                        });
                        tracing::warn!(
                            "Dropped corrupt connection at index {i} (\"{node_path}\"): {e}"
                        );
                    }
                }
            }
            _ => {
                warnings.push(RecoveryWarning {
                    kind: RecoveryWarningKind::Recovered,
                    backup_path: None,
                    file_name: FILE_NAME.to_string(),
                    message: format!(
                        "Removed unrecognized entry at index {i} ({node_path}).",
                        node_path = quote_name(&node_path)
                    ),
                    details: Some(format!(
                        "Expected type 'folder' or 'connection', got {:?}",
                        type_str
                    )),
                });
                tracing::warn!(
                    "Dropped unrecognized entry at index {i} (\"{node_path}\"): type={:?}",
                    type_str
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::connection::config::{ConnectionFolder, SavedConnection};
    use tempfile::TempDir;

    fn create_test_storage(dir: &TempDir) -> ConnectionStorage {
        ConnectionStorage {
            file_path: dir.path().join(FILE_NAME),
        }
    }

    /// Regression (#2320): a `save_store` that cannot durably complete must fail
    /// **without** clobbering the previously-saved connections. The old
    /// truncate-in-place `fs::write` would succeed by overwriting the existing
    /// file, so this fails red on it; the atomic temp+rename write cannot create
    /// its temp file in a read-only directory and therefore leaves the prior
    /// `connections.json` untouched.
    #[cfg(unix)]
    #[test]
    fn failed_save_preserves_previous_connections() {
        use std::os::unix::fs::PermissionsExt;

        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);

        let store = ConnectionStore {
            extra: Default::default(),
            version: "2".to_string(),
            children: vec![],
            agents: vec![],
        };
        storage.save_store(&store).unwrap();
        let before = fs::read_to_string(&storage.file_path).unwrap();

        let restore = fs::metadata(dir.path()).unwrap().permissions();
        let mut ro = restore.clone();
        ro.set_mode(0o500);
        fs::set_permissions(dir.path(), ro).unwrap();

        // A privileged/root process can create files regardless of mode — skip.
        let probe = dir.path().join(".probe");
        if fs::write(&probe, b"x").is_ok() {
            let _ = fs::remove_file(&probe);
            fs::set_permissions(dir.path(), restore).unwrap();
            return;
        }

        let result = storage.save_store(&store);
        fs::set_permissions(dir.path(), restore).unwrap();

        assert!(
            result.is_err(),
            "a save that cannot durably complete must report an error"
        );
        let after = fs::read_to_string(&storage.file_path).unwrap();
        assert_eq!(
            before, after,
            "a failed save must leave the previous connections fully intact"
        );
        serde_json::from_str::<ConnectionStore>(&after).expect("preserved store still parses");
    }

    /// A connections file a newer termiHub wrote is left intact, and its warning
    /// is the newer-version kind, so the startup dialog never calls it repaired
    /// (#8571).
    #[test]
    fn load_with_recovery_newer_file_is_a_newer_version_warning() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let newer = r#"{"version":"99","children":[{"future":true}]}"#;
        std::fs::write(&storage.file_path, newer).unwrap();

        let result = storage.load_with_recovery().unwrap();
        assert!(result.data.connections.is_empty());
        assert_eq!(result.warnings.len(), 1);
        let warning = &result.warnings[0];
        assert_eq!(warning.kind, RecoveryWarningKind::NewerVersion);
        assert_eq!(warning.file_name, "connections.json");
        assert!(warning
            .message
            .starts_with("Saved by a newer termiHub (data format v99"));
        assert!(!warning.message.contains("corrupt"), "{}", warning.message);
        assert_eq!(std::fs::read_to_string(&storage.file_path).unwrap(), newer);
        assert!(!storage.file_path.with_extension("json.bak").exists());
    }

    #[test]
    fn load_with_recovery_missing_file_returns_defaults() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);

        let result = storage.load_with_recovery().unwrap();
        assert!(result.warnings.is_empty());
        assert!(result.data.connections.is_empty());
        assert!(result.data.folders.is_empty());
        assert!(result.data.agents.is_empty());
    }

    #[test]
    fn load_with_recovery_valid_v2_json() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);

        let store = ConnectionStore {
            extra: Default::default(),
            version: "2".to_string(),
            children: vec![ConnectionTreeNode::Connection {
                favorite: false,
                extra: Default::default(),
                icon: None,
                icon_color: None,
                icon_emoji: None,
                description: None,
                last_used_at: None,
                name: "Test".to_string(),
                config: crate::terminal::backend::ConnectionConfig {
                    type_id: "local".to_string(),
                    settings: serde_json::json!({"shell": "bash"}),
                },
                terminal_options: None,
            }],
            agents: vec![],
        };
        storage.save_store(&store).unwrap();

        let result = storage.load_with_recovery().unwrap();
        assert!(result.warnings.is_empty());
        assert_eq!(result.data.connections.len(), 1);
        assert_eq!(result.data.connections[0].name, "Test");
        assert_eq!(result.data.connections[0].id, "Test");
        assert_eq!(result.data.connections[0].folder_id, None);
    }

    #[test]
    fn load_with_recovery_nested_folder() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);

        let store = ConnectionStore {
            extra: Default::default(),
            version: "2".to_string(),
            children: vec![ConnectionTreeNode::Folder {
                icon_color: None,
                icon_emoji: None,
                extra: Default::default(),
                name: "Work".to_string(),
                is_expanded: true,
                children: vec![ConnectionTreeNode::Connection {
                    favorite: false,
                    extra: Default::default(),
                    icon: None,
                    icon_color: None,
                    icon_emoji: None,
                    description: None,
                    last_used_at: None,
                    name: "SSH".to_string(),
                    config: crate::terminal::backend::ConnectionConfig {
                        type_id: "ssh".to_string(),
                        settings: serde_json::json!({"host": "example.com"}),
                    },
                    terminal_options: None,
                }],
            }],
            agents: vec![],
        };
        storage.save_store(&store).unwrap();

        let result = storage.load_with_recovery().unwrap();
        assert!(result.warnings.is_empty());
        assert_eq!(result.data.folders.len(), 1);
        assert_eq!(result.data.folders[0].id, "Work");
        assert_eq!(result.data.connections.len(), 1);
        assert_eq!(result.data.connections[0].id, "Work/SSH");
        assert_eq!(
            result.data.connections[0].folder_id.as_deref(),
            Some("Work")
        );
    }

    /// #7319: one byte that is not valid UTF-8 (here a Latin-1 `é` in a name)
    /// used to make connections unavailable on every start — the read failed
    /// before the recovery. Now every connection loads, the original is backed
    /// up byte for byte and the file is rewritten as valid text.
    #[test]
    fn load_with_recovery_keeps_connections_of_a_file_with_invalid_utf8() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let mut bytes = br#"{"version":"2","children":[{"type":"connection","name":"Caf"#.to_vec();
        bytes.push(0xE9);
        bytes.extend_from_slice(
            br#"","config":{"type":"local","config":{}}},{"type":"connection","name":"Other","config":{"type":"local","config":{}}}],"agents":[]}"#,
        );
        fs::write(&storage.file_path, &bytes).unwrap();

        let result = storage.load_with_recovery().unwrap();

        let names: Vec<&str> = result
            .data
            .connections
            .iter()
            .map(|c| c.name.as_str())
            .collect();
        assert_eq!(names, vec!["Caf\u{FFFD}", "Other"]);
        assert_eq!(result.warnings.len(), 1);
        assert!(result.warnings[0].message.contains("connections.json.bak"));
        assert_eq!(
            fs::read(storage.file_path.with_extension("json.bak")).unwrap(),
            bytes
        );
        // The next start is clean: the file is valid text again.
        let again = storage.load_with_recovery().unwrap();
        assert!(again.warnings.is_empty());
        assert_eq!(again.data.connections.len(), 2);
    }

    #[test]
    fn load_with_recovery_completely_corrupt_json() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        fs::write(&storage.file_path, "this is not json at all!!!").unwrap();

        let result = storage.load_with_recovery().unwrap();
        assert_eq!(result.warnings.len(), 1);
        assert!(result.warnings[0].message.contains("corrupt"));
        assert!(result.data.connections.is_empty());

        // Backup file should exist
        let backup = storage.file_path.with_extension("json.bak");
        assert!(backup.exists());
        assert_eq!(
            fs::read_to_string(&backup).unwrap(),
            "this is not json at all!!!"
        );
    }

    #[test]
    fn load_with_recovery_partial_children() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);

        // Write JSON with one valid connection and one corrupt entry
        let json = r#"{
            "version": "2",
            "children": [
                {
                    "type": "connection",
                    "name": "Good Connection",
                    "config": { "type": "local", "config": {} }
                },
                {
                    "type": "connection",
                    "broken": true
                }
            ],
            "agents": []
        }"#;
        fs::write(&storage.file_path, json).unwrap();

        let result = storage.load_with_recovery().unwrap();
        assert_eq!(result.data.connections.len(), 1);
        assert_eq!(result.data.connections[0].name, "Good Connection");
        assert_eq!(result.warnings.len(), 1);
        assert!(result.warnings[0].message.contains("index 1"));

        // Backup should exist
        let backup = storage.file_path.with_extension("json.bak");
        assert!(backup.exists());
    }

    #[test]
    fn load_with_recovery_keeps_folder_icon_style() {
        // #5020: the recovery path rebuilds folders by hand; it must keep the
        // icon colour + emoji as typed fields, not as unknown extras.
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let json = r#"{
            "version": "2",
            "children": [
                {
                    "type": "folder",
                    "name": "Work",
                    "iconColor": "green",
                    "iconEmoji": "\u2b50",
                    "children": [ { "type": "connection", "broken": true } ]
                }
            ],
            "agents": []
        }"#;
        fs::write(&storage.file_path, json).unwrap();

        let result = storage.load_with_recovery().unwrap();
        assert_eq!(result.warnings.len(), 1);
        let folder = &result.data.folders[0];
        assert_eq!(folder.icon_color.as_deref(), Some("green"));
        assert_eq!(folder.icon_emoji.as_deref(), Some("\u{2b50}"));
        assert!(folder.extra.is_empty(), "{:?}", folder.extra);
    }

    #[test]
    fn load_with_recovery_invalid_structure_but_valid_json() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);

        // Valid JSON but wrong structure (missing required fields)
        fs::write(&storage.file_path, r#"{"foo": "bar"}"#).unwrap();

        let result = storage.load_with_recovery().unwrap();
        // Should have a warning about invalid structure
        assert!(!result.warnings.is_empty());
        assert!(result.data.connections.is_empty());
    }

    #[test]
    fn save_flat_round_trip() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);

        let flat = FlatConnectionStore {
            connections: vec![SavedConnection {
                favorite: false,
                extra: Default::default(),
                icon: None,
                icon_color: None,
                icon_emoji: None,
                description: None,
                last_used_at: None,
                id: "Work/SSH".to_string(),
                name: "SSH".to_string(),
                config: crate::terminal::backend::ConnectionConfig {
                    type_id: "ssh".to_string(),
                    settings: serde_json::json!({"host": "example.com"}),
                },
                folder_id: Some("Work".to_string()),
                terminal_options: None,
                source_file: None,
            }],
            folders: vec![ConnectionFolder {
                icon_color: None,
                icon_emoji: None,
                extra: Default::default(),
                id: "Work".to_string(),
                name: "Work".to_string(),
                parent_id: None,
                is_expanded: true,
            }],
            agents: vec![],
        };

        storage.save_flat(&flat).unwrap();

        // Verify on-disk format is the nested tree, at the current schema (v7)
        let raw = fs::read_to_string(&storage.file_path).unwrap();
        let on_disk: ConnectionStore = serde_json::from_str(&raw).unwrap();
        assert_eq!(on_disk.version, "7");
        assert_eq!(on_disk.children.len(), 1); // One folder
        match &on_disk.children[0] {
            ConnectionTreeNode::Folder { name, children, .. } => {
                assert_eq!(name, "Work");
                assert_eq!(children.len(), 1);
            }
            _ => panic!("Expected folder"),
        }

        // Load back and verify
        let result = storage.load_with_recovery().unwrap();
        assert!(result.warnings.is_empty());
        assert_eq!(result.data.connections.len(), 1);
        assert_eq!(result.data.connections[0].name, "SSH");
        assert_eq!(result.data.connections[0].id, "Work/SSH");
    }

    /// A v2 file carrying legacy plugin type ids, alongside a built-in.
    fn legacy_v2_file(types: &[(&str, &str)]) -> String {
        let children: Vec<serde_json::Value> = types
            .iter()
            .map(|(name, ty)| {
                serde_json::json!({
                    "type": "connection",
                    "name": name,
                    "config": { "type": ty, "config": { "pod": name } }
                })
            })
            .collect();
        serde_json::json!({ "version": "2", "children": children }).to_string()
    }

    fn type_of<'a>(flat: &'a FlatConnectionStore, name: &str) -> &'a str {
        &flat
            .connections
            .iter()
            .find(|c| c.name == name)
            .unwrap()
            .config
            .type_id
    }

    /// Loading a pre-namespacing (v2) file rewrites legacy plugin type
    /// ids to `plugin:<id>:<type>` against the installed plugins, persists that as
    /// v3, keeps built-ins, resolves an ambiguous plain id deterministically, and
    /// keeps (never drops) a connection whose plugin is not installed.
    #[test]
    fn load_migrates_legacy_plugin_type_ids_to_namespaced() {
        use crate::connection::plugin_type_ids::write_backend_plugin_manifest;

        let dir = TempDir::new().unwrap();
        write_backend_plugin_manifest(dir.path(), "beta", "k8s");
        write_backend_plugin_manifest(dir.path(), "alpha", "k8s");
        write_backend_plugin_manifest(dir.path(), "gamma", "ssh");
        let storage = create_test_storage(&dir);
        fs::write(
            &storage.file_path,
            legacy_v2_file(&[
                ("builtin", "ssh"),
                ("first", "k8s"),
                ("second", "k8s-beta"),
                ("collider", "ssh-gamma"),
                ("orphan", "mqtt"),
            ]),
        )
        .unwrap();

        let loaded = storage.load_with_recovery().unwrap();
        assert!(loaded.warnings.is_empty());
        let flat = &loaded.data;
        assert_eq!(flat.connections.len(), 5, "no connection may be dropped");
        assert_eq!(type_of(flat, "builtin"), "ssh");
        assert_eq!(type_of(flat, "first"), "plugin:alpha:k8s");
        assert_eq!(type_of(flat, "second"), "plugin:beta:k8s");
        assert_eq!(type_of(flat, "collider"), "plugin:gamma:ssh");
        assert_eq!(type_of(flat, "orphan"), "mqtt");
        // Settings ride along untouched.
        let second = flat
            .connections
            .iter()
            .find(|c| c.name == "second")
            .unwrap();
        assert_eq!(second.config.settings["pod"], "second");

        // The migration was persisted at the new schema version.
        let raw = fs::read_to_string(&storage.file_path).unwrap();
        let on_disk: ConnectionStore = serde_json::from_str(&raw).unwrap();
        assert_eq!(
            on_disk.version,
            ConnectionStore::CURRENT_VERSION.to_string()
        );
        assert!(raw.contains("plugin:beta:k8s"));
        assert!(!raw.contains("k8s-beta"));
    }

    /// The migration does not depend on which order the plugins were installed
    /// (the directory scan order): the same file resolves identically.
    #[test]
    fn legacy_migration_is_independent_of_plugin_install_order() {
        use crate::connection::plugin_type_ids::write_backend_plugin_manifest;

        let mut results = Vec::new();
        for order in [["alpha", "beta"], ["beta", "alpha"]] {
            let dir = TempDir::new().unwrap();
            for id in order {
                write_backend_plugin_manifest(dir.path(), id, "k8s");
            }
            let storage = create_test_storage(&dir);
            fs::write(
                &storage.file_path,
                legacy_v2_file(&[("a", "k8s"), ("b", "k8s-alpha"), ("c", "k8s-beta")]),
            )
            .unwrap();
            let flat = storage.load_with_recovery().unwrap().data;
            results.push(
                ["a", "b", "c"]
                    .map(|n| type_of(&flat, n).to_string())
                    .to_vec(),
            );
        }
        assert_eq!(results[0], results[1]);
        assert_eq!(
            results[0],
            ["plugin:alpha:k8s", "plugin:alpha:k8s", "plugin:beta:k8s"]
        );
    }

    /// A connection whose plugin is missing keeps its legacy id and heals on a
    /// later load once the plugin is installed. Nothing is rewritten (or saved)
    /// while it cannot be resolved.
    #[test]
    fn missing_plugin_connection_is_kept_and_heals_once_installed() {
        use crate::connection::plugin_type_ids::write_backend_plugin_manifest;

        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let original = legacy_v2_file(&[("orphan", "k8s")]);
        fs::write(&storage.file_path, &original).unwrap();

        let flat = storage.load_with_recovery().unwrap().data;
        assert_eq!(type_of(&flat, "orphan"), "k8s");
        assert_eq!(fs::read_to_string(&storage.file_path).unwrap(), original);

        write_backend_plugin_manifest(dir.path(), "beta", "k8s");
        let flat = storage.load_with_recovery().unwrap().data;
        assert_eq!(type_of(&flat, "orphan"), "plugin:beta:k8s");
    }

    /// Downgrade safety: a file the current build wrote (v4: namespaced ids,
    /// unified `autoReconnect`) is refused for overwrite by a v2 or v3 build — the
    /// version gate an older binary runs before every save — so it cannot mangle
    /// ids or drop the renamed reconnect setting it does not understand.
    #[test]
    fn current_file_is_protected_from_older_builds() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        storage.save_store(&ConnectionStore::default()).unwrap();

        for older in [2, 3] {
            let err = guard_not_newer(&storage.file_path, ConnectionStore::STORE_NAME, older)
                .unwrap_err();
            assert!(err.to_string().contains("newer version"), "{err}");
        }
        let raw = fs::read_to_string(&storage.file_path).unwrap();
        assert!(matches!(
            load_versioned::<ConnectionStore>(&raw),
            LoadOutcome::Loaded { .. }
        ));
    }

    /// A v3 file's SSH connections carrying the legacy
    /// `resilientReconnect` key migrate to the unified `autoReconnect` key — an
    /// explicit `false` or `true` is preserved, an absent key stays absent
    /// (meaning "on") — including connections nested inside folders. The next
    /// save writes schema v4 with only the new key.
    #[test]
    fn v3_resilient_reconnect_migrates_to_auto_reconnect() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let conn = |name: &str, settings: serde_json::Value| {
            serde_json::json!({
                "type": "connection",
                "name": name,
                "config": { "type": "ssh", "config": settings }
            })
        };
        let v3 = serde_json::json!({
            "version": "3",
            "children": [
                conn("off", serde_json::json!({ "host": "a", "resilientReconnect": false })),
                conn("on", serde_json::json!({ "host": "b", "resilientReconnect": true })),
                conn("absent", serde_json::json!({ "host": "c" })),
                {
                    "type": "folder",
                    "name": "Work",
                    "children": [
                        conn("nested", serde_json::json!({ "resilientReconnect": false }))
                    ]
                }
            ]
        });
        fs::write(&storage.file_path, v3.to_string()).unwrap();

        let loaded = storage.load_with_recovery().unwrap();
        assert!(loaded.warnings.is_empty());
        let settings = |name: &str| {
            loaded
                .data
                .connections
                .iter()
                .find(|c| c.name == name)
                .unwrap()
                .config
                .settings
                .clone()
        };
        assert_eq!(
            settings("off"),
            serde_json::json!({ "host": "a", "autoReconnect": false })
        );
        assert_eq!(
            settings("on"),
            serde_json::json!({ "host": "b", "autoReconnect": true })
        );
        assert_eq!(settings("absent"), serde_json::json!({ "host": "c" }));
        assert!(termihub_core::connection::auto_reconnect_enabled(
            &settings("absent")
        ));
        assert_eq!(
            settings("nested"),
            serde_json::json!({ "autoReconnect": false })
        );

        storage.save_flat(&loaded.data).unwrap();
        let raw = fs::read_to_string(&storage.file_path).unwrap();
        let on_disk: ConnectionStore = serde_json::from_str(&raw).unwrap();
        assert_eq!(
            on_disk.version,
            ConnectionStore::CURRENT_VERSION.to_string()
        );
        assert!(!raw.contains("resilientReconnect"));
    }

    /// #2901: a v4 file's FTP connections carrying the legacy `timeoutSecs`
    /// migrate to `connectTimeoutSecs` with the user's value intact — nested
    /// ones included — while a non-FTP type's own `timeoutSecs` is untouched.
    /// The next save writes schema v5 with no legacy FTP key.
    #[test]
    fn v4_ftp_timeout_secs_migrates_to_connect_timeout_secs() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let conn = |name: &str, type_id: &str, settings: serde_json::Value| {
            serde_json::json!({
                "type": "connection",
                "name": name,
                "config": { "type": type_id, "config": settings }
            })
        };
        let v4 = serde_json::json!({
            "version": "4",
            "children": [
                conn("custom", "ftp", serde_json::json!({ "host": "a", "timeoutSecs": 45 })),
                conn("absent", "ftp", serde_json::json!({ "host": "b" })),
                conn(
                    "both",
                    "ftp",
                    serde_json::json!({ "timeoutSecs": 45, "connectTimeoutSecs": 12 })
                ),
                conn("plugin", "plugin:acme:thing", serde_json::json!({ "timeoutSecs": 7 })),
                {
                    "type": "folder",
                    "name": "Work",
                    "children": [
                        conn("nested", "ftp", serde_json::json!({ "timeoutSecs": 90 }))
                    ]
                }
            ]
        });
        fs::write(&storage.file_path, v4.to_string()).unwrap();

        let loaded = storage.load_with_recovery().unwrap();
        assert!(loaded.warnings.is_empty());
        let settings = |name: &str| {
            loaded
                .data
                .connections
                .iter()
                .find(|c| c.name == name)
                .unwrap()
                .config
                .settings
                .clone()
        };
        assert_eq!(
            settings("custom"),
            serde_json::json!({ "host": "a", "connectTimeoutSecs": 45 })
        );
        assert_eq!(settings("absent"), serde_json::json!({ "host": "b" }));
        assert_eq!(
            settings("both"),
            serde_json::json!({ "connectTimeoutSecs": 12 })
        );
        assert_eq!(settings("plugin"), serde_json::json!({ "timeoutSecs": 7 }));
        assert_eq!(
            settings("nested"),
            serde_json::json!({ "connectTimeoutSecs": 90 })
        );

        storage.save_flat(&loaded.data).unwrap();
        let raw = fs::read_to_string(&storage.file_path).unwrap();
        let on_disk: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(
            on_disk["version"],
            serde_json::json!(ConnectionStore::CURRENT_VERSION.to_string())
        );
        let on_disk_settings = |name: &str| {
            on_disk["children"]
                .as_array()
                .unwrap()
                .iter()
                .find(|n| n["name"] == name)
                .unwrap()["config"]["config"]
                .clone()
        };
        assert_eq!(
            on_disk_settings("custom"),
            serde_json::json!({ "host": "a", "connectTimeoutSecs": 45 })
        );
        assert_eq!(
            on_disk_settings("plugin"),
            serde_json::json!({ "timeoutSecs": 7 })
        );
        // Only the plugin's own key is left; no FTP connection keeps the legacy key.
        assert_eq!(raw.matches("\"timeoutSecs\"").count(), 1, "{raw}");
    }

    /// The raw v4 → v5 step itself (before the typed parse) renames the FTP key.
    #[test]
    fn migrate_step_rewrites_legacy_ftp_timeout_in_raw_json() {
        use crate::utils::migrate::VersionedStore;
        let raw = serde_json::json!({
            "version": "4",
            "children": [{
                "type": "folder", "name": "F",
                "children": [
                    {
                        "type": "connection", "name": "f",
                        "config": { "type": "ftp", "config": { "timeoutSecs": 45 } }
                    },
                    {
                        "type": "connection", "name": "p",
                        "config": { "type": "plugin:x:y", "config": { "timeoutSecs": 45 } }
                    }
                ]
            }]
        });
        let migrated = ConnectionStore::migrate(raw, 4).unwrap();
        assert_eq!(
            migrated["children"][0]["children"][0]["config"]["config"],
            serde_json::json!({ "connectTimeoutSecs": 45 })
        );
        assert_eq!(
            migrated["children"][0]["children"][1]["config"]["config"],
            serde_json::json!({ "timeoutSecs": 45 })
        );
    }

    /// Downgrade safety (#2901): a v4 build must refuse to overwrite the v5 file
    /// this build writes, so it can never re-save an FTP connection under the old
    /// key and silently reset the user's timeout.
    #[test]
    fn v4_build_refuses_to_overwrite_v5_file() {
        use crate::utils::migrate::{guard_not_newer, VersionedStore};
        const { assert!(ConnectionStore::CURRENT_VERSION >= 5) };
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        storage
            .save_flat(&FlatConnectionStore {
                connections: Vec::new(),
                folders: Vec::new(),
                agents: Vec::new(),
            })
            .unwrap();
        let err = guard_not_newer(&storage.file_path, ConnectionStore::STORE_NAME, 4)
            .expect_err("a v4 build must not overwrite a v5 file");
        assert!(err.to_string().contains("newer version"), "{err}");
    }

    /// #5009: v6 turns the command-mark shell hook off once. Local and SSH
    /// connections saved with the old default `shellIntegration: true` load
    /// with `false` (nested ones included); an explicit `false` and other
    /// types are untouched (WSL has its own v7 step, #5013). The next save
    /// writes the current version, so the reset never runs again.
    #[test]
    fn v5_shell_hook_is_switched_off_once() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let conn = |name: &str, type_id: &str, settings: serde_json::Value| {
            serde_json::json!({
                "type": "connection",
                "name": name,
                "config": { "type": type_id, "config": settings }
            })
        };
        let v5 = serde_json::json!({
            "version": "5",
            "children": [
                conn("local", "local", serde_json::json!({ "shell": "zsh", "shellIntegration": true })),
                conn("ssh", "ssh", serde_json::json!({ "host": "pi", "shellIntegration": true })),
                conn("off", "ssh", serde_json::json!({ "host": "o", "shellIntegration": false })),
                conn("wsl", "wsl", serde_json::json!({ "distribution": "U", "shellIntegration": true })),
                {
                    "type": "folder",
                    "name": "Work",
                    "children": [
                        conn("nested", "local", serde_json::json!({ "shellIntegration": true }))
                    ]
                }
            ]
        });
        fs::write(&storage.file_path, v5.to_string()).unwrap();

        let loaded = storage.load_with_recovery().unwrap();
        assert!(loaded.warnings.is_empty());
        let hook = |data: &FlatConnectionStore, name: &str| {
            data.connections
                .iter()
                .find(|c| c.name == name)
                .unwrap()
                .config
                .settings
                .get("shellIntegration")
                .cloned()
        };
        for name in ["local", "ssh", "off", "nested"] {
            assert_eq!(
                hook(&loaded.data, name),
                Some(serde_json::json!(false)),
                "{name}"
            );
        }
        // WSL is switched off by the later v7 step (#5013).
        assert_eq!(hook(&loaded.data, "wsl"), Some(serde_json::json!(false)));

        // The user opts back in; the saved v6 file keeps that.
        let mut data = loaded.data;
        for c in &mut data.connections {
            if c.name == "ssh" {
                c.config.settings["shellIntegration"] = serde_json::json!(true);
            }
        }
        storage.save_flat(&data).unwrap();
        let raw = fs::read_to_string(&storage.file_path).unwrap();
        let on_disk: ConnectionStore = serde_json::from_str(&raw).unwrap();
        assert_eq!(
            on_disk.version,
            ConnectionStore::CURRENT_VERSION.to_string()
        );
        let reloaded = storage.load_with_recovery().unwrap();
        assert_eq!(hook(&reloaded.data, "ssh"), Some(serde_json::json!(true)));
        assert_eq!(
            hook(&reloaded.data, "local"),
            Some(serde_json::json!(false))
        );
    }

    /// #5013: the v6 → v7 step switches a WSL connection's saved hook off
    /// once (nested ones too); a local opt-in made at v6 is kept, and a WSL
    /// opt-in made afterwards survives a reload.
    #[test]
    fn v6_wsl_shell_hook_is_switched_off_once() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let conn = |name: &str, type_id: &str, hook: bool| {
            serde_json::json!({
                "type": "connection",
                "name": name,
                "config": { "type": type_id, "config": { "shellIntegration": hook } }
            })
        };
        let v6 = serde_json::json!({
            "version": "6",
            "children": [
                conn("wsl", "wsl", true),
                conn("local", "local", true),
                {
                    "type": "folder",
                    "name": "Work",
                    "children": [conn("nested", "wsl", true)]
                }
            ]
        });
        fs::write(&storage.file_path, v6.to_string()).unwrap();

        let loaded = storage.load_with_recovery().unwrap();
        assert!(loaded.warnings.is_empty());
        let hook = |data: &FlatConnectionStore, name: &str| {
            data.connections
                .iter()
                .find(|c| c.name == name)
                .unwrap()
                .config
                .settings
                .get("shellIntegration")
                .cloned()
        };
        assert_eq!(hook(&loaded.data, "wsl"), Some(serde_json::json!(false)));
        assert_eq!(hook(&loaded.data, "nested"), Some(serde_json::json!(false)));
        assert_eq!(
            hook(&loaded.data, "local"),
            Some(serde_json::json!(true)),
            "a v6 opt-in"
        );

        let mut data = loaded.data;
        for c in &mut data.connections {
            if c.name == "wsl" {
                c.config.settings["shellIntegration"] = serde_json::json!(true);
            }
        }
        storage.save_flat(&data).unwrap();
        let reloaded = storage.load_with_recovery().unwrap();
        assert_eq!(hook(&reloaded.data, "wsl"), Some(serde_json::json!(true)));
    }

    /// The raw v3 → v4 step itself (before the typed parse) renames the key.
    #[test]
    fn migrate_step_rewrites_legacy_key_in_raw_json() {
        use crate::utils::migrate::VersionedStore;
        let raw = serde_json::json!({
            "version": "3",
            "children": [{
                "type": "folder", "name": "F",
                "children": [{
                    "type": "connection", "name": "s",
                    "config": { "type": "ssh", "config": { "resilientReconnect": true } }
                }]
            }]
        });
        let migrated = ConnectionStore::migrate(raw, 3).unwrap();
        assert_eq!(
            migrated["children"][0]["children"][0]["config"]["config"],
            serde_json::json!({ "autoReconnect": true })
        );
    }

    /// A v5 file whose folder, connection and agent nodes carry fields this
    /// build does not know (written by a newer desktop at the same schema
    /// version). Built as raw JSON so the fixture is independent of the typed
    /// node structs.
    fn file_with_unknown_node_fields(version: &str, ftp_timeout_key: &str) -> serde_json::Value {
        serde_json::json!({
            "version": version,
            "children": [
                {
                    "type": "folder",
                    "name": "Work",
                    "isExpanded": true,
                    "futureFolderField": { "color": "teal" },
                    "children": [{
                        "type": "connection",
                        "name": "nested",
                        "config": { "type": "ftp", "config": { ftp_timeout_key: 45 } },
                        "futureConnectionField": [1, 2, 3]
                    }]
                },
                {
                    "type": "connection",
                    "name": "root",
                    "config": { "type": "local", "config": {} },
                    "icon": "server",
                    "futureConnectionField": "kept"
                }
            ],
            "agents": [{
                "id": "agent-1",
                "name": "Agent",
                "config": { "host": "h", "port": 22, "username": "u", "authMethod": "key" },
                "futureAgentField": 7
            }]
        })
    }

    /// Asserts every unknown per-node field of [`file_with_unknown_node_fields`]
    /// is still on disk.
    fn assert_unknown_node_fields_on_disk(on_disk: &serde_json::Value) {
        let children = on_disk["children"].as_array().unwrap();
        let node = |name: &str| {
            children
                .iter()
                .find(|n| n["name"] == name)
                .unwrap_or_else(|| panic!("node {name} missing: {on_disk}"))
                .clone()
        };
        let folder = node("Work");
        assert_eq!(
            folder["futureFolderField"],
            serde_json::json!({ "color": "teal" }),
            "{on_disk}"
        );
        assert_eq!(folder["type"], serde_json::json!("folder"));
        assert_eq!(
            folder["children"][0]["futureConnectionField"],
            serde_json::json!([1, 2, 3]),
            "{on_disk}"
        );
        let root = node("root");
        assert_eq!(root["type"], serde_json::json!("connection"));
        assert_eq!(root["futureConnectionField"], serde_json::json!("kept"));
        assert_eq!(root["icon"], serde_json::json!("server"));
        assert_eq!(
            on_disk["agents"][0]["futureAgentField"],
            serde_json::json!(7),
            "{on_disk}"
        );
    }

    /// Regression (#3947): a same-version load → save must not erase per-node
    /// fields a newer desktop added to folders, connections or agents.
    #[test]
    fn unknown_node_fields_survive_load_save_round_trip() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let file = file_with_unknown_node_fields("5", "connectTimeoutSecs");
        fs::write(&storage.file_path, file.to_string()).unwrap();

        let loaded = storage.load_with_recovery().unwrap();
        assert!(loaded.warnings.is_empty(), "{:?}", loaded.warnings);
        storage.save_flat(&loaded.data).unwrap();

        let raw = fs::read_to_string(&storage.file_path).unwrap();
        let on_disk: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_unknown_node_fields_on_disk(&on_disk);
        // The known fields are untouched, and no catch-all key leaks onto disk.
        assert_eq!(
            on_disk["children"][0]["children"][0]["config"]["config"],
            serde_json::json!({ "connectTimeoutSecs": 45 })
        );
        assert!(!raw.contains("\"extra\""), "{raw}");
    }

    /// The v4 → v5 migration and the `ConnectionConfig` rename-on-read still
    /// apply to a node that also carries unknown fields, and those fields
    /// survive the migrating load → save.
    #[test]
    fn unknown_node_fields_survive_a_migrating_load() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let file = file_with_unknown_node_fields("4", "timeoutSecs");
        fs::write(&storage.file_path, file.to_string()).unwrap();

        let loaded = storage.load_with_recovery().unwrap();
        assert!(loaded.warnings.is_empty(), "{:?}", loaded.warnings);
        let nested = loaded
            .data
            .connections
            .iter()
            .find(|c| c.name == "nested")
            .unwrap();
        assert_eq!(
            nested.config.settings,
            serde_json::json!({ "connectTimeoutSecs": 45 })
        );
        storage.save_flat(&loaded.data).unwrap();

        let on_disk: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&storage.file_path).unwrap()).unwrap();
        assert_eq!(
            on_disk["version"],
            serde_json::json!(ConnectionStore::CURRENT_VERSION.to_string())
        );
        assert_eq!(
            on_disk["children"][0]["children"][0]["config"]["config"],
            serde_json::json!({ "connectTimeoutSecs": 45 })
        );
        assert_unknown_node_fields_on_disk(&on_disk);
    }

    /// A node salvaged by the granular recovery path keeps its unknown fields
    /// too: only the corrupt sibling is dropped.
    #[test]
    fn recovered_nodes_keep_unknown_fields() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let mut file = file_with_unknown_node_fields("5", "connectTimeoutSecs");
        file["children"]
            .as_array_mut()
            .unwrap()
            .push(serde_json::json!({ "type": "connection", "name": "broken" }));
        fs::write(&storage.file_path, file.to_string()).unwrap();

        let loaded = storage.load_with_recovery().unwrap();
        assert!(!loaded.warnings.is_empty());

        let on_disk: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&storage.file_path).unwrap()).unwrap();
        assert_unknown_node_fields_on_disk(&on_disk);
        storage.save_flat(&loaded.data).unwrap();
        let on_disk: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&storage.file_path).unwrap()).unwrap();
        assert_unknown_node_fields_on_disk(&on_disk);
    }
    fn empty_flat() -> FlatConnectionStore {
        FlatConnectionStore {
            connections: Vec::new(),
            folders: Vec::new(),
            agents: Vec::new(),
        }
    }

    /// Unknown top-level fields of connections.json survive a
    /// load → `save_flat` round-trip (save_flat used to rebuild the top level
    /// from scratch and drop them).
    #[test]
    fn unknown_top_level_fields_survive_save_flat() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        fs::write(
            &storage.file_path,
            r#"{"version":"5","children":[],"agents":[],"futureTop":{"keep":true}}"#,
        )
        .unwrap();

        let loaded = storage.load_with_recovery().unwrap();
        assert!(loaded.warnings.is_empty());
        storage.save_flat(&loaded.data).unwrap();

        let on_disk: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&storage.file_path).unwrap()).unwrap();
        assert_eq!(on_disk["futureTop"], serde_json::json!({"keep": true}));
    }

    /// Granular recovery keeps the unknown top-level fields too.
    #[test]
    fn granular_recovery_keeps_unknown_top_level_fields() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        fs::write(
            &storage.file_path,
            r#"{"version":"5","children":[{"type":"connection","broken":true}],
                "futureTop":7}"#,
        )
        .unwrap();

        storage.load_with_recovery().unwrap();

        let on_disk: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&storage.file_path).unwrap()).unwrap();
        assert_eq!(on_disk["futureTop"], 7, "{on_disk}");
    }

    /// A second corruption never overwrites the first backup.
    #[test]
    fn second_corruption_keeps_earlier_backup() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let backup = storage.file_path.with_extension("json.bak");
        fs::write(&backup, "earlier backup").unwrap();
        fs::write(&storage.file_path, "corrupt again!!!").unwrap();

        storage.load_with_recovery().unwrap();

        assert_eq!(fs::read_to_string(&backup).unwrap(), "earlier backup");
        let second = dir.path().join("connections.json.bak.1");
        assert_eq!(fs::read_to_string(second).unwrap(), "corrupt again!!!");
        storage.save_flat(&empty_flat()).unwrap();
    }

    /// #4466: a clean load releases an unbacked-corrupt guard armed earlier
    /// this session, so saves work again without a restart.
    #[test]
    fn clean_load_releases_unbacked_corrupt_guard() {
        use crate::utils::migrate::{is_unbacked_corrupt, protect_unbacked_corrupt};

        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        storage.save_flat(&empty_flat()).unwrap();

        protect_unbacked_corrupt(&storage.file_path);
        assert!(
            storage.save_flat(&empty_flat()).is_err(),
            "armed guard refuses"
        );

        storage.load_with_recovery().unwrap();

        assert!(!is_unbacked_corrupt(&storage.file_path));
        storage.save_flat(&empty_flat()).unwrap();
    }
}
