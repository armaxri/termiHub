use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

use anyhow::{Context, Result};
use tauri::AppHandle;

use super::config::{
    AgentSettings, ConnectionFolder, EncryptedConnectionExport, ExternalConnectionStore,
    FlatConnectionStore, ImportPreview, ImportResult, SavedConnection, SavedRemoteAgent,
};
use super::credential_migration::follow_id_changes;
use super::credential_scope::{owner_id, FileScopes, STATE_FILE_NAME};
use super::folder_move::{apply_folder_move, FolderMoveTarget};
use super::id_changes::{diff_connection_ids, ConnectionIdRemap};
pub use super::id_changes::{ConnectionIdChange, ConnectionIdChangeListener};
use super::jump_host_resolver::{
    follow_jump_host_refs_in, JumpHostScope, ReferenceRole, UnavailableFile,
};
use super::placement::{move_after, place_connection, PlaceMode};
use super::plugin_type_ids::migrate_connections;
use super::recovery::RecoveryWarning;
use super::secret_fields;
use super::secret_migration::migrate_plaintext_field_secrets;
use super::settings::{default_serial_port_scan_prefixes, AppSettings, SettingsStorage};
use super::storage::ConnectionStorage;
use super::tree::{
    build_tree, compute_connection_id, compute_folder_id, count_tree_items,
    deduplicate_sibling_names, flatten_tree,
};
use crate::credential::crypto::{decrypt_with_password, encrypt_with_password};
use crate::credential::named;
use crate::credential::{CredentialKey, CredentialStore, CredentialType};
use crate::utils::fs::write_atomic_keeping_mode;
use crate::utils::reorder::reorder_by_ids;
use termihub_core::connection::LegacyTypeIdResolver;

/// Route credentials to the active store, then strip every secret field so
/// none is ever written to disk (#4289).
///
/// Which fields are secrets comes from the connection type's settings schema
/// ([`secret_fields::secret_keys_for`]). `password` goes to the store only when
/// `savePassword` is set (it is otherwise prompted for at connect time). Every
/// other secret — e.g. the VNC SSH-gateway `sshPassword`, a plugin's password
/// field or an inline jump-host hop's password — has no prompt, so it is kept
/// in the connection's field-secrets entry whenever it is non-empty; an empty
/// one leaves the stored value as it is.
///
/// `file_scope` is the credential scope of the file the connection is stored
/// in — `None` for the main store (#3591, see [`owner_id`]).
///
/// A connection that references a shared named credential (#3557) never
/// stores a per-connection secret: the reference is authoritative, so a typed
/// password is dropped rather than saved where it would never be read.
pub(crate) fn prepare_for_storage(
    connection: SavedConnection,
    file_scope: Option<&str>,
    store: &dyn CredentialStore,
) -> Result<SavedConnection> {
    let mut connection = prepare_password_for_storage(connection, file_scope, store)?;
    let keys = secret_fields::secret_keys_for(&connection.config.type_id);
    let field_keys = secret_fields::field_secret_keys(&keys);
    let taken = termihub_core::connection::secrets::take_secrets(
        &field_keys,
        &mut connection.config.settings,
    );
    if !taken.is_empty() {
        let owner = owner_id(&connection.id, file_scope);
        secret_fields::store_field_secrets(store, &owner, taken)?;
    }
    Ok(connection)
}

/// The `password` half of [`prepare_for_storage`]: route it to the store when
/// `savePassword` is set, and strip it. Other secret fields are left as they
/// are — a loaded file's are moved by
/// [`migrate_plaintext_field_secrets`](super::secret_migration::migrate_plaintext_field_secrets).
fn prepare_password_for_storage(
    mut connection: SavedConnection,
    file_scope: Option<&str>,
    store: &dyn CredentialStore,
) -> Result<SavedConnection> {
    let uses_named = named::settings_ref(&connection.config.settings).is_some();
    let owner = owner_id(&connection.id, file_scope);
    let settings = &mut connection.config.settings;
    // The remote-desktop types' legacy `saveToStore` flag means `savePassword`
    // (#3818); only the unified key is ever written.
    termihub_core::connection::normalize_save_password(settings);
    if let Some(password) = settings
        .get("password")
        .and_then(|v| v.as_str())
        .map(String::from)
    {
        if !uses_named
            && !password.is_empty()
            && settings.get("savePassword").and_then(|v| v.as_bool()) == Some(true)
        {
            let auth_method = settings
                .get("authMethod")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let cred_type = if auth_method == "key" {
                CredentialType::KeyPassphrase
            } else {
                CredentialType::Password
            };
            store.set(&CredentialKey::new(&owner, cred_type), &password)?;
        }
        if let Some(obj) = settings.as_object_mut() {
            obj.remove("password");
        }
    }
    Ok(connection)
}

/// `connection` for an export: its legacy `saveToStore` flag normalized and
/// every secret field its schema declares removed, nothing written anywhere.
fn strip_for_export(mut connection: SavedConnection) -> SavedConnection {
    let settings = &mut connection.config.settings;
    termihub_core::connection::normalize_save_password(settings);
    *settings = secret_fields::without_secrets(&connection.config.type_id, settings);
    connection
}

/// Route agent credentials to the active store, then strip the password.
pub(crate) fn prepare_agent_for_storage(
    mut agent: SavedRemoteAgent,
    store: &dyn CredentialStore,
) -> Result<SavedRemoteAgent> {
    let uses_named = named::agent_ref(&agent).is_some();
    if let Some(ref password) = agent.config.password {
        if !uses_named && agent.config.save_password == Some(true) {
            let cred_type = if agent.config.auth_method == "key" {
                CredentialType::KeyPassphrase
            } else {
                CredentialType::Password
            };
            store.set(&CredentialKey::new(&agent.id, cred_type), password)?;
        }
        agent.config.password = None;
    }
    Ok(agent)
}

/// Result of loading a single external connection file (flattened).
pub struct ExternalSource {
    pub file_path: String,
    pub connections: Vec<SavedConnection>,
    pub error: Option<String>,
}

/// The unified connections view the frontend `appStore` slice holds: the main
/// persisted store's folders + agents, and its connections **merged with** every
/// enabled external file's flattened connections (each external row carrying its
/// `source_file`).
///
/// This is the exact set [`load_connections_and_folders`] returns to the frontend
/// and, therefore, the set the server-authoritative `connections` projection
/// region reflects (#2394): folding only the main store left external-file
/// connections out of the region, so #2225's render cut would have been lossy for
/// them. Resolving the merge in one place keeps the command return value, the
/// startup seed, and the projection fold from drifting.
///
/// [`load_connections_and_folders`]: crate::commands::connection::load_connections_and_folders
pub struct UnifiedConnectionView {
    pub folders: Vec<ConnectionFolder>,
    /// Main-store connections followed by every enabled external file's
    /// connections. External rows carry `source_file`; a file that fails to load
    /// contributes no rows (its failure is reported in `external_errors`).
    pub connections: Vec<SavedConnection>,
    pub agents: Vec<SavedRemoteAgent>,
    /// Per-file load errors as `(file_path, error)`. A file listed here loaded no
    /// connections; the frontend surfaces these by logging each one.
    pub external_errors: Vec<(String, String)>,
}

/// Manages saved connections and folders with file persistence.
pub struct ConnectionManager {
    store: Mutex<FlatConnectionStore>,
    storage: ConnectionStorage,
    settings: Mutex<AppSettings>,
    /// Counts the settings documents this manager persisted (#7337); see
    /// [`Self::settings_revision`].
    settings_revision: std::sync::atomic::AtomicU64,
    settings_storage: SettingsStorage,
    credential_store: Arc<dyn CredentialStore>,
    recovery_warnings: Mutex<Vec<RecoveryWarning>>,
    /// Told when a reload from disk added recovery warnings (#7336).
    recovery_listener: Mutex<Option<RecoveryListener>>,
    /// Told about every persisted connection id change (#3569).
    id_change_listener: Mutex<Option<ConnectionIdChangeListener>>,
    /// External files' credential scopes on this machine (#3591).
    file_scopes: FileScopes,
    /// Serializes migrations of pre-#3591 external-file secrets.
    scope_migration: Mutex<()>,
    /// Set once the main store's plaintext field secrets were moved to the
    /// credential store (#4289), so later calls skip the scan.
    main_field_secrets_moved: std::sync::atomic::AtomicBool,
    /// Set once the stored hop secrets were swept for hops that no longer
    /// exist (#4792); cleared again when a save has to defer its prune.
    hop_secrets_swept: std::sync::atomic::AtomicBool,
    /// Serializes a save's store-then-prune with the hop-secret sweep, so the
    /// sweep never judges a secret against a file the save has not written yet.
    hop_prune: Mutex<()>,
    /// Set once connections holding a stored secret without the Save flag
    /// were given the flag (#6963), so later calls skip the scan.
    save_flags_migrated: std::sync::atomic::AtomicBool,
}

/// Called when a reload from disk recovered a store and left warnings to
/// fetch with [`ConnectionManager::take_recovery_warnings`] (#7336).
pub type RecoveryListener = Arc<dyn Fn() + Send + Sync>;

/// Why [`ConnectionManager::update_settings`] saved nothing.
#[derive(Debug)]
pub enum SettingsUpdateError<E> {
    /// The update closure refused the change; the settings are as they were.
    Rejected(E),
    /// The edited document could not be written; the settings are as they were.
    Persist(anyhow::Error),
}

impl<E: std::fmt::Display> std::fmt::Display for SettingsUpdateError<E> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Rejected(e) => write!(f, "{e}"),
            Self::Persist(e) => write!(f, "{e:#}"),
        }
    }
}

impl ConnectionManager {
    /// Create a new connection manager, loading existing data from disk.
    /// Uses recovery loading to handle corrupt files gracefully.
    pub fn new<R: tauri::Runtime>(
        app_handle: &AppHandle<R>,
        credential_store: Arc<dyn CredentialStore>,
    ) -> Result<Self> {
        let storage = ConnectionStorage::new(app_handle)?;
        let conn_result = storage.load_with_recovery()?;
        let flat = conn_result.data;
        let mut warnings = conn_result.warnings;

        let settings_storage = SettingsStorage::new(app_handle)?;
        let settings_result = settings_storage.load_with_recovery()?;
        warnings.extend(settings_result.warnings);

        let file_scopes = FileScopes::load(storage.sibling(STATE_FILE_NAME));
        Ok(Self {
            store: Mutex::new(flat),
            storage,
            settings: Mutex::new(settings_result.data),
            settings_revision: std::sync::atomic::AtomicU64::new(0),
            settings_storage,
            credential_store,
            recovery_warnings: Mutex::new(warnings),
            recovery_listener: Mutex::new(None),
            id_change_listener: Mutex::new(None),
            file_scopes,
            scope_migration: Mutex::new(()),
            main_field_secrets_moved: std::sync::atomic::AtomicBool::new(false),
            hop_secrets_swept: std::sync::atomic::AtomicBool::new(false),
            hop_prune: Mutex::new(()),
            save_flags_migrated: std::sync::atomic::AtomicBool::new(false),
        })
    }

    /// Create a manager backed by files in `dir` with the given credential store.
    /// Only available in tests; production code must use `new()`.
    #[cfg(test)]
    pub fn new_for_test(
        dir: &std::path::Path,
        credential_store: Arc<dyn CredentialStore>,
    ) -> Result<Self> {
        let storage = ConnectionStorage::new_for_test(dir.join("connections.json"));
        let settings_storage = SettingsStorage::new_for_test(dir.join("settings.json"));
        let conn_result = storage.load_with_recovery()?;
        let settings_result = settings_storage.load_with_recovery()?;
        Ok(Self {
            store: Mutex::new(conn_result.data),
            storage,
            settings: Mutex::new(settings_result.data),
            settings_revision: std::sync::atomic::AtomicU64::new(0),
            settings_storage,
            credential_store,
            recovery_warnings: Mutex::new(Vec::new()),
            recovery_listener: Mutex::new(None),
            id_change_listener: Mutex::new(None),
            file_scopes: FileScopes::load(dir.join(STATE_FILE_NAME)),
            scope_migration: Mutex::new(()),
            main_field_secrets_moved: std::sync::atomic::AtomicBool::new(false),
            hop_secrets_swept: std::sync::atomic::AtomicBool::new(false),
            hop_prune: Mutex::new(()),
            save_flags_migrated: std::sync::atomic::AtomicBool::new(false),
        })
    }

    /// Register the listener told about every connection id change this manager
    /// persists (#3569) — a rename or move of a connection or of a folder above
    /// it, in the main store or an external file. Replaces any previous one.
    pub fn set_id_change_listener(&self, listener: ConnectionIdChangeListener) {
        *self
            .id_change_listener
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(listener);
    }

    /// Register the listener told when a reload from disk recovered a corrupt
    /// store after startup (#7336), so the warnings can be shown right away
    /// instead of at the next unrelated fetch. Replaces any previous one.
    ///
    /// The listener runs inside the reload, with the store locked: it must not
    /// call back into this manager's connection accessors. Announcing that
    /// warnings wait (an event) is what it is for;
    /// [`Self::take_recovery_warnings`] is safe to call later.
    pub fn set_recovery_listener(&self, listener: RecoveryListener) {
        *self
            .recovery_listener
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(listener);
    }

    /// Tell the listener about `changes`, which are already persisted. Call it
    /// with the store lock released so the listener may read the manager.
    fn notify_id_changes(&self, changes: &[ConnectionIdChange]) {
        if changes.is_empty() {
            return;
        }
        let listener = self
            .id_change_listener
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if let Some(listener) = listener {
            listener(changes);
        }
    }

    /// Make the saved-connection references this manager owns outside the file
    /// that produced `changes` follow them (#3596): jump-host references in the
    /// other connection files (the main store and every enabled external file)
    /// and the broadcast groups and shell-integration entries in the settings.
    /// The origin file's own jump-host references were already rewritten in the
    /// write that produced `changes`.
    ///
    /// Each file is rewritten (atomically) only when it references a changed id.
    /// A failure is logged and never fails the operation: the rename itself is
    /// already persisted, the remaining files still follow, and a reference left
    /// behind dangles exactly as it did before #3596.
    fn follow_references(&self, changes: &[ConnectionIdChange], origin: ChangeOrigin<'_>) {
        let changes = self.changes_owned_by(changes, origin);
        let remap = ConnectionIdRemap::new(&changes);
        if remap.is_empty() {
            return;
        }
        if origin != ChangeOrigin::MainStore {
            let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
            self.sync_from_disk(&mut store);
            if follow_jump_host_refs_in(&mut store.connections, &remap) {
                if let Err(e) = self.storage.save_flat(&store) {
                    tracing::warn!(
                        error = %e,
                        "Failed to re-point jump-host references in the main store"
                    );
                }
            }
        }
        let settings = self.get_settings();
        for file in settings
            .external_connection_files
            .iter()
            .filter(|f| f.enabled)
        {
            if origin == ChangeOrigin::ExternalFile(&file.path) {
                continue;
            }
            if let Err(e) = follow_jump_host_refs_in_external_file(&file.path, &remap) {
                tracing::warn!(
                    file = %file.path,
                    error = %e,
                    "Failed to re-point jump-host references in external connection file"
                );
            }
        }
        // One read-modify-write step (#7320), on the current document rather
        // than the copy read above.
        let followed = self.update_settings(|settings| {
            if settings.follow_connection_id_changes(&remap) {
                Ok(())
            } else {
                Err(())
            }
        });
        if let Err(SettingsUpdateError::Persist(e)) = followed {
            tracing::warn!(
                error = %e,
                "Failed to re-point broadcast groups / shell entries to changed connection ids"
            );
        }
    }

    /// The `changes` whose old id no connection outside `origin` still holds
    /// (#3602). Ids are not file-scoped, so the main store and an external file
    /// can both hold `gw`; references to it were ambiguous (and refused at
    /// connect). When one holder is renamed, the other files' references must
    /// not be dragged along to it — they stay on the old id, which now names
    /// the remaining holder unambiguously. The origin file's own references were
    /// already rewritten in its write, which is where a same-file reference
    /// most plausibly meant the renamed connection.
    ///
    /// If the unified view cannot be loaded, every change is kept (the
    /// behaviour before #3602).
    fn changes_owned_by(
        &self,
        changes: &[ConnectionIdChange],
        origin: ChangeOrigin<'_>,
    ) -> Vec<ConnectionIdChange> {
        let view = match self.load_unified_view() {
            Ok(view) => view,
            Err(e) => {
                tracing::warn!(error = %e, "Failed to load connections to scope id changes");
                return changes.to_vec();
            }
        };
        let held_elsewhere = |id: &str| {
            view.connections.iter().any(|c| {
                c.id == id
                    && match (origin, c.source_file.as_deref()) {
                        (ChangeOrigin::MainStore, source) => source.is_some(),
                        (ChangeOrigin::ExternalFile(path), source) => source != Some(path),
                    }
            })
        };
        changes
            .iter()
            .filter(|c| !held_elsewhere(&c.old_id))
            .cloned()
            .collect()
    }

    /// Carry stored secrets along `changes`, which are already persisted in the
    /// tree `connections` / `folders` of the file with credential scope `scope`
    /// (#3578, #3591). `arrived` are connections that came from another file:
    /// `(owner id in that file, id in this tree)`. `also_in_use` are owner ids
    /// still held outside this tree. A failure leaves every secret under its
    /// old key, so it is logged rather than failing the operation.
    fn follow_credentials(
        &self,
        changes: &[ConnectionIdChange],
        arrived: &[(String, String)],
        scope: Option<&str>,
        tree: (&[SavedConnection], &[ConnectionFolder]),
        also_in_use: &HashSet<String>,
    ) {
        if let Err(e) = follow_id_changes(
            changes,
            arrived,
            scope,
            tree,
            also_in_use,
            &*self.credential_store,
        ) {
            tracing::warn!(
                error = %e,
                "Failed to migrate credentials to changed connection ids; they stay under the old ids"
            );
        }
    }

    /// Drain and return the recovery warnings collected during initialization
    /// and by every reload from disk since (`sync_from_disk`, #7319).
    pub fn take_recovery_warnings(&self) -> Vec<RecoveryWarning> {
        self.recovery_warnings
            .lock()
            .map(|mut w| w.drain(..).collect())
            .unwrap_or_default()
    }

    /// Get all connections, folders, and agents, reloading from disk first.
    ///
    /// Reloading on every read ensures that a second instance's changes (adds,
    /// deletes, renames) are immediately visible without requiring a restart.
    pub fn get_all(&self) -> Result<FlatConnectionStore> {
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        self.sync_from_disk(&mut store);
        Ok(FlatConnectionStore {
            connections: store.connections.clone(),
            folders: store.folders.clone(),
            agents: store.agents.clone(),
        })
    }

    /// Resolve every saved-connection jump-host reference in `settings` in place.
    ///
    /// Expands each `proxyJump` hop that references a saved SSH connection (by
    /// `connectionId`) into that connection's inline fields and resolved
    /// credentials — recursively, rejecting circular references — so the settings
    /// handed to core contain only inline hops (#940). No-op when the connection
    /// has no jump-host chain or no references. `root_id` is the connection being
    /// connected, when known, so a hop that references its own connection is
    /// rejected as circular.
    ///
    /// References resolve against the [unified view](Self::load_unified_view) —
    /// the main store plus every enabled external file, the same set the
    /// editor's jump-host picker offers (#3602). An id held by several files is
    /// refused as ambiguous; see [`JumpHostScope`] for the rule.
    ///
    /// [`JumpHostScope`]: super::jump_host_resolver::JumpHostScope
    pub fn resolve_jump_host_refs(
        &self,
        settings: &mut serde_json::Value,
        root_id: Option<&str>,
    ) -> Result<()> {
        // The root's own stored schema secrets (e.g. its inline hops'
        // passwords, #4289) are not in settings loaded from a saved connection.
        if let Some(id) = root_id {
            self.restore_saved_secrets(settings, id);
        }
        // Skip the (disk-reloading) connection load for the common case of no
        // chain or an inline-only chain — there is nothing to resolve.
        if !super::jump_host_resolver::chain_has_reference(settings) {
            return Ok(());
        }
        let (connections, unavailable) = self.reference_scope()?;
        let credential_scopes = self.credential_scopes_of(&connections);
        let scope = JumpHostScope::new(&connections)
            .with_unavailable(unavailable)
            .with_credential_scopes(credential_scopes);
        super::jump_host_resolver::resolve_proxy_jump_refs(
            settings,
            &scope,
            &*self.credential_store,
            root_id,
        )
    }

    /// The saved connection `id` names when used as `role`, looked up in the
    /// [unified view](Self::load_unified_view) — the main store plus every
    /// enabled external file — under exactly the rule jump-host references use
    /// (#3602, #3619): a unique id resolves wherever it lives, an id held by more
    /// than one connection file is refused as ambiguous (naming the files), and
    /// an id found only in a disabled or unloadable file is reported as such.
    pub(crate) fn resolve_saved_connection(
        &self,
        id: &str,
        role: ReferenceRole,
    ) -> Result<SavedConnection> {
        let (connections, unavailable) = self.reference_scope()?;
        JumpHostScope::new(&connections)
            .with_unavailable(unavailable)
            .find_as(id, role)
            .cloned()
    }

    /// The name of saved connection `id`, for the host-key prompt of a connect
    /// opened for it (#5943). Looked up like a spawn target in the
    /// [unified view](Self::load_unified_view); `None` for an unknown,
    /// ambiguous or unnamed id — the prompt then shows only the host.
    pub fn saved_connection_name(&self, id: &str) -> Option<String> {
        self.resolve_saved_connection(id, ReferenceRole::SpawnTarget)
            .ok()
            .map(|c| c.name.trim().to_string())
            .filter(|name| !name.is_empty())
    }

    /// The name of saved remote agent `id`, for the host-key prompt of its
    /// SSH connect (#5943); `None` when unknown or unnamed.
    pub fn saved_agent_name(&self, id: &str) -> Option<String> {
        self.get_all()
            .ok()?
            .agents
            .into_iter()
            .find(|a| a.id == id)
            .map(|a| a.name.trim().to_string())
            .filter(|name| !name.is_empty())
    }

    /// The connections a saved-connection reference may point at (main store,
    /// then every enabled external file) and the external files that are not in
    /// that set — disabled, or enabled but failed to load — for error messages.
    pub(crate) fn reference_scope(&self) -> Result<(Vec<SavedConnection>, Vec<UnavailableFile>)> {
        let view = self.load_unified_view()?;
        let mut unavailable: Vec<UnavailableFile> = view
            .external_errors
            .into_iter()
            .map(|(path, error)| UnavailableFile::FailedToLoad { path, error })
            .collect();
        unavailable.extend(self.disabled_external_files());
        Ok((view.connections, unavailable))
    }

    /// Every configured-but-disabled external file with the connection ids it
    /// holds, read without migrating or rewriting it. A file that is missing or
    /// unreadable contributes no ids — it only feeds an error message.
    fn disabled_external_files(&self) -> Vec<UnavailableFile> {
        self.get_settings()
            .external_connection_files
            .into_iter()
            .filter(|f| !f.enabled)
            .map(|f| {
                let ids = read_external_store(&f.path)
                    .map(|store| {
                        flatten_tree(&store.children, None)
                            .0
                            .into_iter()
                            .map(|c| c.id)
                            .collect()
                    })
                    .unwrap_or_default();
                UnavailableFile::Disabled { path: f.path, ids }
            })
            .collect()
    }

    /// Reload the in-memory store from disk before a mutation.
    ///
    /// This prevents a second instance from restoring connections (or other data)
    /// that were deleted by the first instance since startup.  Called at the top
    /// of every write operation that holds `self.store`'s lock.
    ///
    /// Errors are intentionally swallowed: if the disk read fails we fall back to
    /// the current in-memory state rather than aborting an otherwise valid write.
    fn sync_from_disk(&self, store: &mut FlatConnectionStore) {
        match self.storage.load_with_recovery() {
            Ok(result) => {
                tracing::debug!(
                    connections = result.data.connections.len(),
                    folders = result.data.folders.len(),
                    agents = result.data.agents.len(),
                    "sync_from_disk: reloaded from disk"
                );
                // The file turned out corrupt since startup and was recovered
                // (#7319): connections may be gone from the list. Keep the
                // warnings for the next `get_recovery_warnings` instead of
                // dropping them — a silent `.bak` explains nothing.
                if !result.warnings.is_empty() {
                    for warning in &result.warnings {
                        tracing::error!(
                            file = %warning.file_name,
                            "sync_from_disk: recovered a corrupt store: {}",
                            warning.message
                        );
                    }
                    self.recovery_warnings
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .extend(result.warnings);
                    // Say so now (#7336): the frontend otherwise asks only at
                    // startup and after an unlock, and until then connections
                    // are gone from the list with nothing on screen.
                    let listener = self
                        .recovery_listener
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .clone();
                    if let Some(listener) = listener {
                        listener();
                    }
                }
                *store = result.data;
            }
            Err(e) => {
                tracing::warn!(
                    "sync_from_disk: failed to reload from disk, keeping in-memory state: {e}"
                );
            }
        }
    }

    /// Save (add or update) a remote agent. Passwords are stripped before persisting.
    ///
    /// The agent's unknown on-disk fields are kept (#3947); whatever unknown
    /// keys the IPC copy carries are dropped — they are frontend state, not
    /// fields a newer build wrote.
    ///
    /// Turning "Save credentials" off removes the agent's stored password and
    /// passphrase first (#6977); a failed removal fails the save.
    pub fn save_agent(&self, agent: SavedRemoteAgent) -> Result<()> {
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        self.sync_from_disk(&mut store);
        let previous = store.agents.iter().find(|a| a.id == agent.id);
        forget_unticked_agent_secret(previous, &agent, &*self.credential_store)?;
        let mut agent = prepare_agent_for_storage(agent, &*self.credential_store)?;
        agent.extra.clear();

        if let Some(existing) = store.agents.iter_mut().find(|a| a.id == agent.id) {
            agent.extra = std::mem::take(&mut existing.extra);
            // The backend owns the unverified-install mark (#7776).
            agent.unverified_install = existing.unverified_install;
            // And the leftover root service it found (#7858).
            agent.legacy_service_command = existing.legacy_service_command.clone();
            *existing = agent;
        } else {
            store.agents.push(agent);
        }

        self.storage
            .save_flat(&store)
            .context("Failed to persist agent")
    }

    /// Reorder remote agents by providing a list of agent IDs in the desired order.
    pub fn reorder_agents(&self, agent_ids: &[String]) -> Result<()> {
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        self.sync_from_disk(&mut store);

        reorder_by_ids(&mut store.agents, agent_ids, |a| a.id.as_str());
        self.storage
            .save_flat(&store)
            .context("Failed to persist agent reorder")
    }

    /// Reorder saved connections, persisting the new array order to disk.
    ///
    /// Mirrors [`Self::reorder_agents`]: it rebuilds the main-store connection list
    /// in the order given by `connection_ids`, then appends any connection not
    /// mentioned (e.g. external-file connections, which are loaded separately and
    /// never live in the main store — their ids are simply skipped). Ordering is
    /// array position, so this is what makes an intra-folder drag-reorder persist
    /// across a reload (#2594).
    pub fn reorder_connections(&self, connection_ids: &[String]) -> Result<()> {
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        self.sync_from_disk(&mut store);

        reorder_by_ids(&mut store.connections, connection_ids, |c| c.id.as_str());
        self.storage
            .save_flat(&store)
            .context("Failed to persist connection reorder")
    }

    /// Update only the agent runtime settings for an existing agent.
    pub fn update_agent_settings(&self, agent_id: &str, settings: AgentSettings) -> Result<()> {
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        self.sync_from_disk(&mut store);
        if let Some(agent) = store.agents.iter_mut().find(|a| a.id == agent_id) {
            agent.agent_settings = settings;
            self.storage
                .save_flat(&store)
                .context("Failed to persist agent settings update")
        } else {
            Err(anyhow::anyhow!("Agent {} not found", agent_id))
        }
    }

    /// Store the path a deploy/setup installed the agent to as that agent's
    /// `agentPath`, so the next connect launches it (#5522).
    ///
    /// Applies [`adopted_agent_path`](crate::terminal::agent_install::adopted_agent_path):
    /// a Windows install path (or an explicit non-default POSIX one) is stored,
    /// and a user-set custom path is kept. Edits the stored entry in place —
    /// every other field, the unknown on-disk ones included, is untouched.
    /// Returns whether the stored path changed; an unknown agent is an error.
    pub fn record_agent_install_path(&self, agent_id: &str, installed_path: &str) -> Result<bool> {
        let posix_default = crate::terminal::backend::RemoteAgentConfig::default()
            .agent_path()
            .to_string();
        self.update_agent_path(agent_id, |current| {
            crate::terminal::agent_install::adopted_agent_path(
                current,
                installed_path,
                &posix_default,
            )
        })
    }

    /// Mark (or clear) `agent_id` as running an agent installed from an
    /// unverified binary (#7776). Persists only on a change; returns whether
    /// it changed.
    pub fn record_agent_unverified_install(
        &self,
        agent_id: &str,
        unverified: bool,
    ) -> Result<bool> {
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        self.sync_from_disk(&mut store);
        let agent = store
            .agents
            .iter_mut()
            .find(|a| a.id == agent_id)
            .ok_or_else(|| anyhow::anyhow!("Agent {} not found", agent_id))?;
        if agent.unverified_install == unverified {
            return Ok(false);
        }
        agent.unverified_install = unverified;
        self.storage
            .save_flat(&store)
            .context("Failed to persist the agent's verification mark")?;
        Ok(true)
    }

    /// Record that `agent_id`'s host still runs the root service an earlier
    /// setup installed, with the root `command` that removes it, or clear it
    /// with `None` (#7858). Persists only on a change; returns whether it
    /// changed.
    pub fn record_agent_legacy_service(
        &self,
        agent_id: &str,
        command: Option<String>,
    ) -> Result<bool> {
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        self.sync_from_disk(&mut store);
        let agent = store
            .agents
            .iter_mut()
            .find(|a| a.id == agent_id)
            .ok_or_else(|| anyhow::anyhow!("Agent {} not found", agent_id))?;
        if agent.legacy_service_command == command {
            return Ok(false);
        }
        agent.legacy_service_command = command;
        self.storage
            .save_flat(&store)
            .context("Failed to persist the agent's leftover root service")?;
        Ok(true)
    }

    /// Store the install path the user chose in the POSIX setup wizard as the
    /// agent's `agentPath` (#5532), per
    /// [`setup_agent_path`](crate::terminal::agent_install::setup_agent_path).
    /// Same in-place edit and return value as [`Self::record_agent_install_path`].
    pub fn record_agent_setup_path(&self, agent_id: &str, remote_path: &str) -> Result<bool> {
        self.update_agent_path(agent_id, |current| {
            crate::terminal::agent_install::setup_agent_path(current, remote_path)
        })
    }

    /// Replace the stored `agentPath` of `agent_id` with what `next` returns
    /// for the current one (`None`: keep it), persisting only on a change.
    fn update_agent_path(
        &self,
        agent_id: &str,
        next: impl FnOnce(Option<&str>) -> Option<String>,
    ) -> Result<bool> {
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        self.sync_from_disk(&mut store);
        let agent = store
            .agents
            .iter_mut()
            .find(|a| a.id == agent_id)
            .ok_or_else(|| anyhow::anyhow!("Agent {} not found", agent_id))?;
        let Some(path) = next(agent.config.agent_path.as_deref()) else {
            return Ok(false);
        };
        agent.config.agent_path = Some(path);
        self.storage
            .save_flat(&store)
            .context("Failed to persist the agent install path")?;
        Ok(true)
    }

    /// Stamp `at_ms` as the last successful connect of the main-store saved
    /// connection `connection_id` (#5940). Edits the stored entry in place —
    /// every other field, the unknown on-disk ones included, is untouched — and
    /// persists only when the stamp moves forward. Returns whether it changed.
    ///
    /// An id the main store does not hold — an ad-hoc session, a connection
    /// deleted since, or one in an external connection file — is a no-op:
    /// external files are often shared or version-controlled, so a connect never
    /// rewrites them; their connections rank by session history instead.
    pub fn record_connection_used(&self, connection_id: &str, at_ms: u64) -> Result<bool> {
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        self.sync_from_disk(&mut store);
        let Some(conn) = store.connections.iter_mut().find(|c| c.id == connection_id) else {
            return Ok(false);
        };
        if conn.last_used_at.is_some_and(|prev| prev >= at_ms) {
            return Ok(false);
        }
        conn.last_used_at = Some(at_ms);
        self.storage
            .save_flat(&store)
            .context("Failed to persist the connection's last-used time")?;
        Ok(true)
    }

    /// Delete a remote agent by ID.
    pub fn delete_agent(&self, id: &str) -> Result<()> {
        // Best-effort credential cleanup: if the store is locked (e.g. master-password
        // mode with auto-lock engaged), we cannot remove credentials but must still
        // delete the agent config from disk.  Orphaned credential entries are harmless
        // and will be cleaned up on the next unlock.
        if let Err(e) = self.credential_store.remove_all_for_connection(id) {
            tracing::warn!(
                agent_id = id,
                "Failed to remove credentials for agent (best-effort, proceeding with delete): {e}"
            );
        }
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        self.sync_from_disk(&mut store);
        store.agents.retain(|a| a.id != id);
        self.storage
            .save_flat(&store)
            .context("Failed to persist after agent delete")
    }

    /// Save (add or update) a connection. Passwords are stripped before persisting.
    ///
    /// After saving, recomputes the path-based ID to match the connection's
    /// current `folder_id` + `name`, then runs deduplication to ensure unique
    /// names within the folder. If the ID changes (due to move or dedup rename),
    /// credentials are migrated to the new path-based ID.
    /// Save a connection and return its **persisted** id. The id is recomputed
    /// from the connection's folder + name (and may differ from the optimistic
    /// `conn-<timestamp>` id the editor assigns), so the caller can reconcile its
    /// in-memory copy immediately instead of waiting for a disk reload — closing
    /// the window in which a credential could be stored under the stale id.
    pub fn save_connection(&self, connection: SavedConnection) -> Result<String> {
        self.save_connection_after(connection, None)
    }

    /// [`Self::save_connection`], placing a connection that is new to the
    /// store directly after the connection with id `after` (#6841) instead of
    /// at the end. An `after` that is not in the store appends.
    pub(crate) fn save_connection_after(
        &self,
        connection: SavedConnection,
        after: Option<&str>,
    ) -> Result<String> {
        self.migrate_credential_scopes();
        let _pruning = self.hop_prune.lock().unwrap_or_else(|e| e.into_inner());
        let connection = prepare_for_storage(connection, None, &*self.credential_store)?;
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        self.sync_from_disk(&mut store);
        let FlatConnectionStore {
            connections,
            folders,
            ..
        } = &mut *store;
        // Replace or add, re-home when its folder is gone, recompute the id from
        // folder + name and deduplicate sibling names (which may rename it or a
        // sibling). A move by drag-and-drop only updates `folder_id`, not `id`.
        let previous = connections.iter().find(|c| c.id == connection.id).cloned();
        // Save unticked: its stored secret goes too (#6963), before the write.
        forget_unticked_secret(
            previous.as_ref(),
            &connection,
            None,
            &*self.credential_store,
        )?;
        // The editor's copy may predate a connect: never move the stamp back.
        let connection = keep_newest_last_used(connection, previous.as_ref());
        let mut placement = place_connection(
            connections,
            folders,
            connection,
            PlaceMode::ReplaceById,
            &[],
        );
        if let (Some(after), None) = (after, &previous) {
            placement.index = move_after(connections, placement.index, after);
        }
        let persisted_id = connections[placement.index].id.clone();
        // Jump-host references in this file follow in the same write (#3596).
        follow_jump_host_refs_in(connections, &ConnectionIdRemap::new(&placement.changes));
        self.storage
            .save_flat(&store)
            .context("Failed to persist connection")?;
        self.follow_credentials(
            &placement.changes,
            &[],
            None,
            (&store.connections, &store.folders),
            &HashSet::new(),
        );
        let saved = store.connections[placement.index].clone();
        drop(store);
        self.prune_hop_secrets_after_save(&saved, previous.as_ref(), None);
        drop(_pruning);
        self.follow_references(&placement.changes, ChangeOrigin::MainStore);
        self.notify_id_changes(&placement.changes);
        Ok(persisted_id)
    }

    /// Delete a connection by ID.
    pub fn delete_connection(&self, id: &str) -> Result<()> {
        // An external file still sharing this id's pre-#3591 key copies it first.
        self.migrate_credential_scopes();
        // Best-effort credential cleanup: if the store is locked (e.g. master-password
        // mode with auto-lock engaged), we cannot remove credentials but must still
        // delete the connection config from disk.  Orphaned credential entries are
        // harmless and will be cleaned up on the next unlock.
        if let Err(e) = self.credential_store.remove_all_for_connection(id) {
            tracing::warn!(
                connection_id = id,
                "Failed to remove credentials for connection (best-effort, proceeding with delete): {e}"
            );
        }
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        self.sync_from_disk(&mut store);
        store.connections.retain(|c| c.id != id);
        self.storage
            .save_flat(&store)
            .context("Failed to persist after delete")
    }

    /// Save (add or update) a folder.
    ///
    /// If a folder is renamed, recomputes path-based IDs for all descendant
    /// connections and folders, migrating credentials as needed.
    pub fn save_folder(&self, folder: ConnectionFolder) -> Result<()> {
        self.migrate_credential_scopes();
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        self.sync_from_disk(&mut store);
        let ids_before = connection_ids(&store.connections);

        // Check if this is a rename (collect info before mutating)
        let rename_info: Option<(String, String)> = store
            .folders
            .iter()
            .find(|f| f.id == folder.id)
            .and_then(|existing| {
                if existing.name != folder.name {
                    let old_id = existing.id.clone();
                    let new_id = compute_folder_id(folder.parent_id.as_deref(), &folder.name);
                    Some((old_id, new_id))
                } else {
                    None
                }
            });

        // Apply the folder update, keeping the folder's unknown on-disk fields
        // (#3947) — the IPC copy never carries them.
        if let Some(existing) = store.folders.iter_mut().find(|f| f.id == folder.id) {
            let mut folder = folder;
            if folder.extra.is_empty() {
                folder.extra = std::mem::take(&mut existing.extra);
            }
            *existing = folder;
        } else {
            store.folders.push(folder);
        }

        // Recompute descendant IDs if renamed
        if let Some((old_id, new_id)) = rename_info {
            let FlatConnectionStore {
                connections,
                folders,
                ..
            } = &mut *store;
            recompute_descendant_ids(connections, folders, &old_id, &new_id);
        }

        // Ensure unique folder names within parent
        let FlatConnectionStore {
            connections,
            folders,
            ..
        } = &mut *store;
        deduplicate_sibling_names(connections, folders);
        let id_changes = diff_connection_ids(&ids_before, connections, folders);
        // Jump-host references in this file follow in the same write (#3596).
        follow_jump_host_refs_in(connections, &ConnectionIdRemap::new(&id_changes));

        self.storage
            .save_flat(&store)
            .context("Failed to persist folder")?;
        self.follow_credentials(
            &id_changes,
            &[],
            None,
            (&store.connections, &store.folders),
            &HashSet::new(),
        );
        drop(store);
        self.follow_references(&id_changes, ChangeOrigin::MainStore);
        self.notify_id_changes(&id_changes);
        Ok(())
    }

    /// Move a folder under `parent_id` (`None` = the top level) to `index`
    /// among its new siblings (`None` = last), see [`apply_folder_move`].
    ///
    /// The folder's and its descendants' path ids follow the move like a
    /// rename: stored credentials, jump-host references and open-tab
    /// references are re-pointed, and the id changes are announced. Returns the
    /// folder's id after the move. A refused move (into itself or a
    /// subfolder, or onto a sibling's name) changes nothing.
    pub fn move_folder(
        &self,
        folder_id: &str,
        parent_id: Option<&str>,
        index: Option<usize>,
    ) -> Result<String> {
        self.migrate_credential_scopes();
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        self.sync_from_disk(&mut store);
        let ids_before = connection_ids(&store.connections);

        let FlatConnectionStore {
            connections,
            folders,
            ..
        } = &mut *store;
        let new_id = apply_folder_move(
            folders,
            connections,
            folder_id,
            &FolderMoveTarget { parent_id, index },
        )?;
        let id_changes = diff_connection_ids(&ids_before, connections, folders);
        // Jump-host references in this file follow in the same write (#3596).
        follow_jump_host_refs_in(connections, &ConnectionIdRemap::new(&id_changes));

        self.storage
            .save_flat(&store)
            .context("Failed to persist folder move")?;
        self.follow_credentials(
            &id_changes,
            &[],
            None,
            (&store.connections, &store.folders),
            &HashSet::new(),
        );
        drop(store);
        self.follow_references(&id_changes, ChangeOrigin::MainStore);
        self.notify_id_changes(&id_changes);
        Ok(new_id)
    }

    /// Delete a folder by ID. Moves its connections to root (folder_id = None)
    /// and reparents child folders, recomputing path-based IDs and migrating
    /// credentials.
    pub fn delete_folder(&self, id: &str) -> Result<()> {
        self.migrate_credential_scopes();
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        self.sync_from_disk(&mut store);
        let ids_before = connection_ids(&store.connections);

        let parent_id = store
            .folders
            .iter()
            .find(|f| f.id == id)
            .and_then(|f| f.parent_id.clone());

        // Move child connections to parent (or root)
        for conn in store.connections.iter_mut() {
            if conn.folder_id.as_deref() == Some(id) {
                conn.folder_id = parent_id.clone();
                conn.id = compute_connection_id(parent_id.as_deref(), &conn.name);
            }
        }

        // Collect reparent operations needed
        let reparent_ops: Vec<(String, String)> = store
            .folders
            .iter()
            .filter(|f| f.parent_id.as_deref() == Some(id))
            .map(|f| {
                let old_id = f.id.clone();
                let new_id = compute_folder_id(parent_id.as_deref(), &f.name);
                (old_id, new_id)
            })
            .collect();

        // Update parent_id for child folders
        for folder in store.folders.iter_mut() {
            if folder.parent_id.as_deref() == Some(id) {
                folder.parent_id = parent_id.clone();
            }
        }

        // Recompute descendant IDs for reparented folders
        for (old_id, new_id) in reparent_ops {
            let FlatConnectionStore {
                connections,
                folders,
                ..
            } = &mut *store;
            recompute_descendant_ids(connections, folders, &old_id, &new_id);
        }

        store.folders.retain(|f| f.id != id);

        // Deduplicate names — reparented children may collide with existing
        // siblings in the parent folder
        {
            let FlatConnectionStore {
                connections,
                folders,
                ..
            } = &mut *store;
            deduplicate_sibling_names(connections, folders);
        }
        let id_changes = diff_connection_ids(&ids_before, &store.connections, &store.folders);
        // Jump-host references in this file follow in the same write (#3596).
        follow_jump_host_refs_in(&mut store.connections, &ConnectionIdRemap::new(&id_changes));

        self.storage
            .save_flat(&store)
            .context("Failed to persist after folder delete")?;
        self.follow_credentials(
            &id_changes,
            &[],
            None,
            (&store.connections, &store.folders),
            &HashSet::new(),
        );
        drop(store);
        self.follow_references(&id_changes, ChangeOrigin::MainStore);
        self.notify_id_changes(&id_changes);
        Ok(())
    }

    /// Rewrite legacy plugin connection-type ids in freshly imported connections
    /// to their stable `plugin:<plugin-id>:<type>` form (#3343), so an
    /// export written before the namespacing binds to the installed plugin. Same
    /// rules as the `connections.json` load pass: an id whose plugin is not
    /// installed is kept unchanged.
    fn migrate_imported_type_ids(&self, connections: &mut [SavedConnection]) {
        if let Some(resolver) = self.storage.legacy_type_resolver() {
            migrate_connections(connections, &resolver);
        }
    }

    /// Get the current application settings.
    pub fn get_settings(&self) -> AppSettings {
        self.settings
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// Get the current application settings with the serial-port-scan prefixes
    /// resolved to the concrete built-in default list when they have never been
    /// saved (`None` in storage).
    ///
    /// This is the exact shape the frontend receives from the `get_settings`
    /// command and, therefore, the shape reflected into the
    /// [`SettingsStore`](crate::settings_projection::SettingsStore) at startup
    /// and on every persisted save (#2386). Keeping the resolution in one place
    /// keeps the command return value and the projection fold from drifting.
    pub fn get_settings_resolved(&self) -> AppSettings {
        let mut settings = self.get_settings();
        if settings.serial_port_scan_prefixes.is_none() {
            settings.serial_port_scan_prefixes = Some(default_serial_port_scan_prefixes());
        }
        settings
    }

    /// Replace and persist the whole application settings document.
    ///
    /// For a caller that holds the complete new document (the frontend's
    /// whole-document save). A backend writer that changes a field or two must
    /// use [`Self::update_settings`]: a `get_settings()` → modify →
    /// `save_settings()` sequence is a lost update waiting to happen (#7320).
    pub fn save_settings(&self, new_settings: AppSettings) -> Result<()> {
        // Held across the write, so this never interleaves with an
        // `update_settings` between its read and its save.
        let mut current = self.settings.lock().unwrap_or_else(|e| e.into_inner());
        self.settings_storage
            .save(&new_settings)
            .context("Failed to persist settings")?;
        *current = new_settings;
        self.note_settings_persisted();
        Ok(())
    }

    /// A number that changes every time this manager persists the settings
    /// document — a whole-document [`Self::save_settings`] or an
    /// [`Self::update_settings`] that was not rejected (#7337).
    ///
    /// For a caller that runs an operation which *may* write the settings as a
    /// side effect (a connection rename re-pointing the broadcast groups) and
    /// must reflect the document into the `settings` region when it did.
    pub fn settings_revision(&self) -> u64 {
        self.settings_revision
            .load(std::sync::atomic::Ordering::SeqCst)
    }

    /// Record that a settings document was persisted. Call it with the
    /// settings lock held, so the revision and the document move together.
    fn note_settings_persisted(&self) {
        self.settings_revision
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }

    /// Change the settings in one atomic read-modify-write step (#7320).
    ///
    /// `update` gets a copy of the current document to edit. When it returns
    /// `Ok`, the edited document is persisted and becomes current; when it
    /// returns `Err`, nothing is saved and the error comes back as
    /// [`SettingsUpdateError::Rejected`]. The settings lock is held from the
    /// read to the save, so two writers each changing their own field both
    /// keep it — with `get_settings()` + `save_settings()` the slower one
    /// wrote its older copy over the other's field.
    ///
    /// `update` must not call back into this manager's settings accessors
    /// (they take the same lock).
    ///
    /// This does **not** fold the settings region: the manager has no app
    /// handle. Commands go through
    /// `commands::connection::update_settings_and_fold`, which also serialises
    /// against every other commit and reflects the result into the region —
    /// without that the frontend's next whole-document save, built on a view
    /// that never received the field, removes it from disk again.
    pub fn update_settings<T, E>(
        &self,
        update: impl FnOnce(&mut AppSettings) -> std::result::Result<T, E>,
    ) -> std::result::Result<T, SettingsUpdateError<E>> {
        let mut current = self.settings.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = current.clone();
        let out = update(&mut next).map_err(SettingsUpdateError::Rejected)?;
        self.settings_storage
            .save(&next)
            .context("Failed to persist settings")
            .map_err(SettingsUpdateError::Persist)?;
        *current = next;
        self.note_settings_persisted();
        Ok(out)
    }

    /// Load all enabled external connection files and return flattened connections.
    pub fn load_external_sources(&self) -> Vec<ExternalSource> {
        let settings = self
            .settings
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let main_folder_ids: HashSet<String> = {
            let store = self.store.lock().unwrap_or_else(|e| e.into_inner());
            store.folders.iter().map(|f| f.id.clone()).collect()
        };
        let ids_ref: HashSet<&str> = main_folder_ids.iter().map(|s| s.as_str()).collect();

        let mut sources = Vec::new();

        // Resolve legacy plugin type ids in external files too (#3343). Built
        // only when some file is enabled — it scans the installed plugins.
        let resolver = settings
            .external_connection_files
            .iter()
            .any(|f| f.enabled)
            .then(|| self.storage.legacy_type_resolver())
            .flatten();

        for file_cfg in &settings.external_connection_files {
            if !file_cfg.enabled {
                continue;
            }

            let scope = self.external_scope(&file_cfg.path);
            sources.push(load_single_external_file(
                &file_cfg.path,
                &scope,
                &ids_ref,
                &*self.credential_store,
                resolver.as_ref(),
            ));
        }

        sources
    }

    /// Build the [`UnifiedConnectionView`] the frontend `appStore` slice holds:
    /// the main persisted store (via [`get_all`](Self::get_all)) with every
    /// enabled external file's flattened connections appended (each carrying its
    /// `source_file`), plus any per-file load errors.
    ///
    /// This is the single source of truth for the merged main + external view —
    /// used by the `load_connections_and_folders` command, the `connections`
    /// projection startup seed, and `fold_connections_from_manager` — so the
    /// command return value and the server-authoritative region cannot drift
    /// (#2394). The append order and error handling mirror the command's previous
    /// inline flattening exactly.
    pub fn load_unified_view(&self) -> Result<UnifiedConnectionView> {
        let flat = self.get_all()?;
        let mut connections = flat.connections;
        let mut external_errors = Vec::new();
        for source in self.load_external_sources() {
            if let Some(err) = source.error {
                external_errors.push((source.file_path, err));
            }
            connections.extend(source.connections);
        }
        Ok(UnifiedConnectionView {
            folders: flat.folders,
            connections,
            agents: flat.agents,
            external_errors,
        })
    }

    /// Save a connection to its appropriate file based on `source_file`.
    /// If `source_file` is `None`, saves to main connections.json.
    /// If `source_file` is `Some(path)`, saves to that external file.
    pub fn save_connection_routed(&self, connection: SavedConnection) -> Result<String> {
        match &connection.source_file {
            None => self.save_connection(connection),
            Some(file_path) => {
                let file_path = file_path.clone();
                // External-file connections keep their incoming id (best-effort);
                // the frontend reload still reconciles if it changed on disk.
                let conn_id = connection.id.clone();
                self.save_external_connection(connection, &file_path, None)?;
                Ok(conn_id)
            }
        }
    }

    /// Save `connection` into the external file at `file_path`, placing a
    /// connection that is new to the file directly after the one with id
    /// `after` (#6841). Returns the id the connection was written under.
    pub(crate) fn save_external_connection(
        &self,
        connection: SavedConnection,
        file_path: &str,
        after: Option<&str>,
    ) -> Result<String> {
        let conn_id = connection.id.clone();
        let scope = self.external_scope(file_path);
        let pruning = self.hop_prune.lock().unwrap_or_else(|e| e.into_inner());
        let previous = self.read_connection(&conn_id, Some(file_path)).ok();
        // Save unticked: its stored secret goes too (#6963), before the write.
        forget_unticked_secret(
            previous.as_ref(),
            &connection,
            Some(&scope),
            &*self.credential_store,
        )?;
        let connection = keep_newest_last_used(connection, previous.as_ref());
        let mut conn = prepare_for_storage(connection, Some(&scope), &*self.credential_store)?;
        conn.source_file = None; // Strip before writing to disk
        let main_folders = self.main_folders();
        let written = self.place_in_external_file(
            file_path,
            &scope,
            conn,
            PlaceMode::ReplaceById,
            &main_folders,
            after.filter(|_| previous.is_none()),
        )?;
        self.follow_credentials(
            &written.changes,
            &[],
            Some(&scope),
            (&written.connections, &written.folders),
            &HashSet::new(),
        );
        self.prune_hop_secrets_after_save(
            &written.connections[written.index],
            previous.as_ref(),
            Some(&scope),
        );
        drop(pruning);
        self.follow_references(&written.changes, ChangeOrigin::ExternalFile(file_path));
        self.notify_id_changes(&written.changes);
        Ok(written.connections[written.index].id.clone())
    }

    /// Delete a connection from its appropriate file based on `source_file`.
    pub fn delete_connection_routed(&self, id: &str, source_file: Option<&str>) -> Result<()> {
        match source_file {
            None => self.delete_connection(id),
            Some(file_path) => {
                // Only this file's secrets: a same-id connection in another
                // file keeps its own (#3591).
                let owner = owner_id(id, Some(&self.external_scope(file_path)));
                if let Err(e) = self.credential_store.remove_all_for_connection(&owner) {
                    tracing::warn!(
                        connection_id = id,
                        "Failed to remove credentials for connection in external file (best-effort, proceeding with delete): {e}"
                    );
                }
                remove_from_external_file(file_path, id).map(|_| ())
            }
        }
    }

    /// Export connections with optional encrypted credentials.
    pub fn export_encrypted_json(
        &self,
        password: Option<&str>,
        connection_ids: Option<&[String]>,
    ) -> Result<String> {
        let store = self.store.lock().unwrap_or_else(|e| e.into_inner());

        // Select connections to export (all or filtered by IDs)
        let connections: Vec<SavedConnection> = match connection_ids {
            Some(ids) => store
                .connections
                .iter()
                .filter(|c| ids.contains(&c.id))
                .cloned()
                .collect(),
            None => store.connections.clone(),
        };

        // A pick of connections (#8203) takes only the folders they are in; the
        // whole list takes every folder, the empty ones included.
        let folders = match connection_ids {
            Some(_) => folders_holding(&store.folders, &connections),
            None => store.folders.clone(),
        };
        let agents = store.agents.clone();
        drop(store);

        // Strip every secret field (#4289); saved ones travel encrypted below.
        let connections: Vec<SavedConnection> =
            connections.into_iter().map(strip_for_export).collect();

        // Build the encrypted credentials section if a password is provided
        let encrypted = match password {
            Some(pw) => {
                let mut cred_map: HashMap<String, String> = HashMap::new();

                for conn in &connections {
                    let settings = &conn.config.settings;
                    if let Some(auth_method) = settings.get("authMethod").and_then(|v| v.as_str()) {
                        let cred_type = if auth_method == "key" {
                            CredentialType::KeyPassphrase
                        } else {
                            CredentialType::Password
                        };
                        let key = CredentialKey::new(&conn.id, cred_type);
                        if let Ok(Some(value)) = self.credential_store.get(&key) {
                            cred_map.insert(key.to_string(), value);
                        }
                    }
                    // Schema secrets other than `password` (#4289).
                    let key = secret_fields::field_secrets_key(&conn.id);
                    if let Ok(Some(value)) = self.credential_store.get(&key) {
                        cred_map.insert(key.to_string(), value);
                    }
                }

                for agent in &agents {
                    let cred_type = if agent.config.auth_method == "key" {
                        CredentialType::KeyPassphrase
                    } else {
                        CredentialType::Password
                    };
                    let key = CredentialKey::new(&agent.id, cred_type);
                    if let Ok(Some(value)) = self.credential_store.get(&key) {
                        cred_map.insert(key.to_string(), value);
                    }
                }

                if cred_map.is_empty() {
                    None
                } else {
                    let plaintext = serde_json::to_vec(&cred_map)
                        .context("Failed to serialize credential map")?;
                    Some(
                        encrypt_with_password(pw, &plaintext)
                            .context("Failed to encrypt credentials")?,
                    )
                }
            }
            None => None,
        };

        let tree = build_tree(&connections, &folders);
        let export = EncryptedConnectionExport {
            version: "2".to_string(),
            children: tree,
            agents,
            encrypted,
        };

        serde_json::to_string_pretty(&export).context("Failed to serialize encrypted export")
    }

    /// Import connections from an encrypted export JSON string.
    pub fn import_encrypted_json(
        &self,
        json: &str,
        password: Option<&str>,
    ) -> Result<ImportResult> {
        self.migrate_credential_scopes();
        let imported: EncryptedConnectionExport =
            serde_json::from_str(json).context("Failed to parse import data")?;

        let mut credentials_imported = 0;

        // Decrypt credentials up front so a wrong password fails before any change.
        let cred_map: HashMap<String, String> = match (&imported.encrypted, password) {
            (Some(envelope), Some(pw)) => {
                let plaintext = decrypt_with_password(pw, envelope)
                    .context("Failed to decrypt credentials — wrong password?")?;
                serde_json::from_slice(&plaintext).context("Invalid credential data format")?
            }
            _ => HashMap::new(),
        };

        // Flatten the imported tree
        let (mut imported_conns, imported_folders) = flatten_tree(&imported.children, None);
        self.migrate_imported_type_ids(&mut imported_conns);
        // Only connections actually added count as imported; ones the store
        // already holds are skipped and reported separately (#4210).
        let mut connections_imported = 0;
        let mut connections_skipped = 0;
        // Agents are counted the same way so the summary can report them (#4380).
        let mut agents_imported = 0;
        let mut agents_skipped = 0;

        // Merge connections, folders, and agents
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        self.sync_from_disk(&mut store);
        // What the store held before, so the result can name exactly what this
        // import added for its Show and Undo (#8700), whatever the dedup below
        // renames.
        let connections_before: HashSet<String> =
            store.connections.iter().map(|c| c.id.clone()).collect();
        let folders_before: HashSet<String> = store.folders.iter().map(|f| f.id.clone()).collect();

        for folder in imported_folders {
            if !store.folders.iter().any(|f| f.id == folder.id) {
                store.folders.push(folder);
            }
        }

        // Ids actually added by this import. A skipped (already-present) entry
        // keeps its own saved secrets — the import must not overwrite them (#3689).
        let mut added_ids: HashSet<String> = HashSet::new();

        for conn in imported_conns {
            if store.connections.iter().any(|c| c.id == conn.id) {
                connections_skipped += 1;
            } else {
                added_ids.insert(conn.id.clone());
                connections_imported += 1;
                store
                    .connections
                    .push(prepare_for_storage(conn, None, &*self.credential_store)?);
            }
        }

        for agent in imported.agents {
            if store.agents.iter().any(|a| a.id == agent.id) {
                agents_skipped += 1;
            } else {
                added_ids.insert(agent.id.clone());
                agents_imported += 1;
                store.agents.push(agent);
            }
        }

        for (map_key, value) in &cred_map {
            if let Some(cred_key) = CredentialKey::from_map_key(map_key) {
                if added_ids.contains(&cred_key.connection_id) {
                    self.credential_store.set(&cred_key, value)?;
                    credentials_imported += 1;
                }
            }
        }

        // Deduplicate after merge
        {
            let FlatConnectionStore {
                connections,
                folders,
                ..
            } = &mut *store;
            deduplicate_sibling_names(connections, folders);
        }

        self.storage
            .save_flat(&store)
            .context("Failed to persist after import")?;

        // Folders are pushed parents first, so this keeps that order for Undo.
        let created_folder_ids = store
            .folders
            .iter()
            .filter(|f| !folders_before.contains(&f.id))
            .map(|f| f.id.clone())
            .collect();
        let imported_connection_ids = store
            .connections
            .iter()
            .filter(|c| !connections_before.contains(&c.id))
            .map(|c| c.id.clone())
            .collect();

        Ok(ImportResult {
            connections_imported,
            connections_skipped,
            credentials_imported,
            agents_imported,
            agents_skipped,
            imported_connection_ids,
            created_folder_ids,
        })
    }

    /// Summarise an import file without importing it, and count what
    /// the store already holds (#8700): the import skips those (#3689), so the
    /// preview says so before the user confirms. Matches by id, exactly as
    /// [`Self::import_encrypted_json`] does.
    pub fn preview_import(&self, json: &str) -> Result<ImportPreview> {
        let export = parse_import(json)?;
        let mut preview = preview_export(&export);
        let (imported_conns, _) = flatten_tree(&export.children, None);

        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        self.sync_from_disk(&mut store);
        let held: HashSet<&str> = store.connections.iter().map(|c| c.id.as_str()).collect();
        preview.present_connection_names = imported_conns
            .into_iter()
            .filter(|c| held.contains(c.id.as_str()))
            .map(|c| c.name)
            .collect();
        preview.connections_present = preview.present_connection_names.len();
        preview.agents_present = export
            .agents
            .iter()
            .filter(|a| store.agents.iter().any(|s| s.id == a.id))
            .count();
        Ok(preview)
    }

    /// The main store's folders, as last loaded.
    fn main_folders(&self) -> Vec<ConnectionFolder> {
        let store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        store.folders.clone()
    }

    /// Move a connection between files and return it as written to the target.
    ///
    /// The connection is written to the target first and removed from the
    /// source only after that succeeded, so a failed move never loses it
    /// (#3577). In the target it is re-homed when its folder is missing — into
    /// a copy of the main store's folder chain for an external file, to the
    /// root of the main store otherwise — and deduplicated against its new
    /// siblings. Its id change is reported and its credentials follow.
    pub fn move_connection_to_file(
        &self,
        connection_id: &str,
        current_source: Option<&str>,
        target_source: Option<String>,
    ) -> Result<SavedConnection> {
        if current_source == target_source.as_deref() {
            // Already there: nothing to move.
            let mut connection = self.read_connection(connection_id, current_source)?;
            connection.source_file = target_source;
            return Ok(connection);
        }
        let connection = self.read_connection(connection_id, current_source)?;
        self.relocate(connection, current_source, target_source)
    }

    /// Save an edited connection whose storage file changed, in one step.
    ///
    /// `connection.source_file` names the target file and `current_source` the
    /// file it is stored in now. The edited connection is written to the target
    /// and then removed from its current file — the same target-first order as
    /// [`Self::move_connection_to_file`] — so it ends up exactly once, in the
    /// target, with the edited fields (#3590). Its id change is reported once.
    /// When the file did not change this is a plain [`Self::save_connection_routed`].
    pub fn save_connection_to_file(
        &self,
        connection: SavedConnection,
        current_source: Option<&str>,
    ) -> Result<SavedConnection> {
        if current_source == connection.source_file.as_deref() {
            let mut saved = connection.clone();
            saved.id = self.save_connection_routed(connection)?;
            return Ok(saved);
        }
        // The connection must still exist where the editor loaded it from; its
        // unknown on-disk fields move with it (#3947).
        let resident = self.read_connection(&connection.id, current_source)?;
        let mut connection = connection;
        if connection.extra.is_empty() {
            connection.extra = resident.extra;
        }
        let target_source = connection.source_file.clone();
        self.relocate(connection, current_source, target_source)
    }

    /// Write `connection` to `target_source`, then remove it (by its current
    /// id) from `current_source`; returns it as written to the target.
    fn relocate(
        &self,
        connection: SavedConnection,
        current_source: Option<&str>,
        target_source: Option<String>,
    ) -> Result<SavedConnection> {
        let connection_id = connection.id.clone();
        // Main-store keys change below: files sharing a pre-#3591 key copy it first.
        self.migrate_credential_scopes();
        let source_scope = current_source.map(|path| self.external_scope(path));
        let target_scope = target_source
            .as_deref()
            .map(|path| self.external_scope(path));
        // A password typed in the editor is stored where the connection is now;
        // it follows the connection below like every other secret.
        let pruning = self.hop_prune.lock().unwrap_or_else(|e| e.into_inner());
        let previous = self.read_connection(&connection_id, current_source).ok();
        // Save unticked: its stored secret goes too (#6963), before it moves.
        forget_unticked_secret(
            previous.as_ref(),
            &connection,
            source_scope.as_deref(),
            &*self.credential_store,
        )?;
        let mut disk_conn =
            prepare_for_storage(connection, source_scope.as_deref(), &*self.credential_store)?;
        disk_conn.source_file = None; // Strip before writing to disk

        let written = match (&target_source, &target_scope) {
            (Some(file_path), Some(scope)) => {
                let main_folders = self.main_folders();
                self.place_in_external_file(
                    file_path,
                    scope,
                    disk_conn,
                    PlaceMode::Append,
                    &main_folders,
                    None,
                )?
            }
            _ => self.place_in_main_store(disk_conn)?,
        };

        let source_ids = match current_source {
            None => self.remove_from_main_store(&connection_id),
            Some(file_path) => remove_from_external_file(file_path, &connection_id),
        }
        .with_context(|| {
            format!(
                "Connection {connection_id} was copied to its new file but could not be \
                 removed from its old one"
            )
        })?;

        // The moved connection's secrets change scope (#3591): they move from
        // its owner id in the source file to its owner id in the target, even
        // when its id is unchanged. Residents of the target keep theirs.
        let placed_id = written.connections[written.index].id.clone();
        let resident_changes: Vec<ConnectionIdChange> = written
            .changes
            .iter()
            .filter(|c| !(c.old_id == connection_id && c.new_id == placed_id))
            .cloned()
            .collect();
        let arrived = [(owner_id(&connection_id, source_scope.as_deref()), placed_id)];
        let in_use: HashSet<String> = source_ids
            .iter()
            .map(|id| owner_id(id, source_scope.as_deref()))
            .collect();
        self.follow_credentials(
            &resident_changes,
            &arrived,
            target_scope.as_deref(),
            (&written.connections, &written.folders),
            &in_use,
        );
        self.prune_hop_secrets_after_save(
            &written.connections[written.index],
            previous.as_ref(),
            target_scope.as_deref(),
        );
        drop(pruning);
        let origin = match &target_source {
            None => ChangeOrigin::MainStore,
            Some(file_path) => ChangeOrigin::ExternalFile(file_path),
        };
        self.follow_references(&written.changes, origin);
        self.notify_id_changes(&written.changes);

        let mut moved = written.connections[written.index].clone();
        moved.source_file = target_source;
        Ok(moved)
    }

    /// A copy of a connection from the main store or an external file.
    fn read_connection(&self, id: &str, source: Option<&str>) -> Result<SavedConnection> {
        match source {
            None => {
                let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
                self.sync_from_disk(&mut store);
                store
                    .connections
                    .iter()
                    .find(|c| c.id == id)
                    .cloned()
                    .context("Connection not found in main store")
            }
            Some(file_path) => {
                let ext_store = read_external_store(file_path)?;
                let (conns, _) = flatten_tree(&ext_store.children, None);
                conns
                    .into_iter()
                    .find(|c| c.id == id)
                    .with_context(|| format!("Connection {id} not found in {file_path}"))
            }
        }
    }

    /// Append a connection arriving from another file to the main store.
    fn place_in_main_store(&self, connection: SavedConnection) -> Result<WrittenTree> {
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        self.sync_from_disk(&mut store);
        let FlatConnectionStore {
            connections,
            folders,
            ..
        } = &mut *store;
        let placement = place_connection(connections, folders, connection, PlaceMode::Append, &[]);
        follow_jump_host_refs_in(connections, &ConnectionIdRemap::new(&placement.changes));
        self.storage
            .save_flat(&store)
            .context("Failed to persist addition to main store")?;
        Ok(WrittenTree {
            index: placement.index,
            changes: placement.changes,
            connections: store.connections.clone(),
            folders: store.folders.clone(),
        })
    }

    /// Remove a connection from the main store; returns the remaining ids.
    fn remove_from_main_store(&self, id: &str) -> Result<Vec<String>> {
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        self.sync_from_disk(&mut store);
        store.connections.retain(|c| c.id != id);
        self.storage
            .save_flat(&store)
            .context("Failed to persist removal from main store")?;
        Ok(connection_ids(&store.connections))
    }
}

/// Which connection file an id-change batch was written to (#3596).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ChangeOrigin<'a> {
    MainStore,
    ExternalFile(&'a str),
}

/// Re-point the jump-host references of an external connection file along
/// `remap`, writing it (atomically) only when a reference changed.
fn follow_jump_host_refs_in_external_file(
    file_path: &str,
    remap: &ConnectionIdRemap,
) -> Result<()> {
    if !std::path::Path::new(file_path).exists() {
        return Ok(());
    }
    let mut ext_store = read_external_store(file_path)?;
    let (mut conns, folders) = flatten_tree(&ext_store.children, None);
    if follow_jump_host_refs_in(&mut conns, remap) {
        ext_store.children = build_tree(&conns, &folders);
        write_external_store(file_path, &ext_store)?;
    }
    Ok(())
}

/// One file's tree after a connection was placed into it and written.
#[derive(Debug)]
struct WrittenTree {
    /// Where the placed connection sits in `connections`.
    index: usize,
    /// Every id change the write caused.
    changes: Vec<ConnectionIdChange>,
    connections: Vec<SavedConnection>,
    folders: Vec<ConnectionFolder>,
}

/// Every connection's id, by position — the "before" side of an id diff.
fn connection_ids(connections: &[SavedConnection]) -> Vec<String> {
    connections.iter().map(|c| c.id.clone()).collect()
}

/// Recompute path-based IDs for all descendants of a folder whose ID changed.
pub(crate) fn recompute_descendant_ids(
    connections: &mut [SavedConnection],
    folders: &mut [ConnectionFolder],
    old_folder_id: &str,
    new_folder_id: &str,
) {
    if old_folder_id == new_folder_id {
        return;
    }

    // Update the folder itself
    if let Some(folder) = folders.iter_mut().find(|f| f.id == old_folder_id) {
        folder.id = new_folder_id.to_string();
    }

    // Update direct child connections
    for conn in connections.iter_mut() {
        if conn.folder_id.as_deref() == Some(old_folder_id) {
            conn.folder_id = Some(new_folder_id.to_string());
            conn.id = compute_connection_id(Some(new_folder_id), &conn.name);
        }
    }

    // Collect child folder IDs that need updating (to avoid borrow conflicts)
    let child_updates: Vec<(String, String)> = folders
        .iter()
        .filter(|f| f.parent_id.as_deref() == Some(old_folder_id))
        .map(|f| {
            let old_child_id = f.id.clone();
            let new_child_id = compute_folder_id(Some(new_folder_id), &f.name);
            (old_child_id, new_child_id)
        })
        .collect();

    // Update child folders' parent_id
    for folder in folders.iter_mut() {
        if folder.parent_id.as_deref() == Some(old_folder_id) {
            folder.parent_id = Some(new_folder_id.to_string());
        }
    }

    // Recursively update grandchildren
    for (old_child_id, new_child_id) in child_updates {
        recompute_descendant_ids(connections, folders, &old_child_id, &new_child_id);
    }
}

/// `incoming` with the newer of its own and `stored`'s last-used time (#5940).
///
/// A save carries the frontend's copy of the connection, which may have been
/// taken before a connect stamped it; the backend owns the stamp, so a save
/// never moves it back (nor drops it when the copy has none).
pub(crate) fn keep_newest_last_used(
    mut incoming: SavedConnection,
    stored: Option<&SavedConnection>,
) -> SavedConnection {
    let stored_at = stored.and_then(|s| s.last_used_at);
    incoming.last_used_at = incoming.last_used_at.max(stored_at);
    incoming
}

/// Parse an import file (a connections export).
fn parse_import(json: &str) -> Result<EncryptedConnectionExport> {
    serde_json::from_str(json).context("Failed to parse import data")
}

/// The counts of a parsed export, with nothing marked as already present.
fn preview_export(export: &EncryptedConnectionExport) -> ImportPreview {
    let (conn_count, folder_count) = count_tree_items(&export.children);

    ImportPreview {
        connection_count: conn_count,
        folder_count,
        agent_count: export.agents.len(),
        has_encrypted_credentials: export.encrypted.is_some(),
        connections_present: 0,
        present_connection_names: Vec::new(),
        agents_present: 0,
    }
}

/// Load a single external connection file, flattening connections.
fn load_single_external_file(
    file_path: &str,
    file_scope: &str,
    main_folder_ids: &HashSet<&str>,
    store: &dyn CredentialStore,
    resolver: Option<&LegacyTypeIdResolver>,
) -> ExternalSource {
    match try_load_external_file(file_path, file_scope, main_folder_ids, store, resolver) {
        Ok(source) => source,
        Err(err) => ExternalSource {
            file_path: file_path.to_string(),
            connections: Vec::new(),
            error: Some(err.to_string()),
        },
    }
}

/// Try to load and parse an external connection file.
/// Connections get `source_file` set and `folder_id` validated against the main folder tree.
/// Plaintext passwords go to the store under the file's credential scope
/// `file_scope` (#3591).
///
/// With a `resolver`, legacy plugin connection-type ids are rewritten to their
/// stable `plugin:<plugin-id>:<type>` form (#3343) and the file is
/// rewritten (best-effort) so the resolution sticks. An id whose plugin is not
/// installed is kept unchanged, exactly as in `connections.json`.
pub(crate) fn try_load_external_file(
    file_path: &str,
    file_scope: &str,
    main_folder_ids: &HashSet<&str>,
    store: &dyn CredentialStore,
    resolver: Option<&LegacyTypeIdResolver>,
) -> Result<ExternalSource> {
    let data = std::fs::read_to_string(file_path)
        .with_context(|| format!("Failed to read external file: {}", file_path))?;

    // Version gate: a file written by a newer termiHub is refused
    // here — never parsed into this build's shape and rewritten below.
    let ext_store = ExternalConnectionStore::parse_gated(&data)
        .with_context(|| format!("Failed to parse external file: {}", file_path))?;

    // Flatten the nested tree
    let (mut connections, folders) = flatten_tree(&ext_store.children, None);

    let type_ids_migrated = resolver.is_some_and(|r| migrate_connections(&mut connections, r));

    // Migrate: move plaintext schema secrets other than `password` (#4289) to
    // the store in one batch. A failure (or a locked store) leaves them in the
    // file and in memory, so nothing is lost; the move is retried next load.
    let field_secrets_migrated =
        match migrate_plaintext_field_secrets(&mut connections, Some(file_scope), store, true) {
            Ok(migrated) => migrated,
            Err(e) => {
                tracing::warn!(
                    file = %file_path,
                    error = %e,
                    "Could not move plaintext connection secrets to the credential store; \
                     they stay in the file until the next load"
                );
                false
            }
        };

    // Migrate: strip plaintext passwords and route to credential store
    let has_plaintext_passwords = connections.iter().any(|conn| {
        conn.config
            .settings
            .get("password")
            .and_then(|v| v.as_str())
            .is_some()
    });

    if has_plaintext_passwords {
        connections = connections
            .into_iter()
            .map(|c| prepare_password_for_storage(c, Some(file_scope), store))
            .collect::<Result<Vec<_>>>()?;
    }

    if has_plaintext_passwords || type_ids_migrated || field_secrets_migrated {
        // Rewrite the external file with passwords stripped / type ids migrated.
        // The file's own folders are kept so foldered connections survive the
        // rewrite.
        let cleaned_tree = build_tree(&connections, &folders);
        // The file's own version and unknown top-level fields are kept,
        // not re-stamped as "2" and dropped.
        let cleaned_store = ExternalConnectionStore {
            children: cleaned_tree,
            ..ext_store
        };
        let cleaned_data = serde_json::to_string_pretty(&cleaned_store)
            .context("Failed to serialize external file during migration")?;
        let written = write_atomic_keeping_mode(std::path::Path::new(file_path), &cleaned_data)
            .with_context(|| format!("Failed to rewrite external file: {}", file_path));
        match written {
            // Plaintext passwords must not stay on disk: a failed strip is an error.
            Err(e) if has_plaintext_passwords => return Err(e),
            // A type-id or field-secret rewrite is best-effort (e.g. a
            // read-only shared file): the in-memory ids are already resolved,
            // and moved secrets already have their copy in the store.
            Err(e) => tracing::warn!("Failed to persist migrated connection file: {e:#}"),
            Ok(()) => {}
        }
    }

    // Validate folder_id: if not in main folders, put at root
    for conn in &mut connections {
        conn.source_file = Some(file_path.to_string());
        if let Some(ref fid) = conn.folder_id {
            if !main_folder_ids.contains(fid.as_str()) {
                conn.folder_id = None;
            }
        }
    }

    // Strip passwords from in-memory connections. Field secrets whose move
    // was deferred stay, exactly as they are in the file.
    connections = connections
        .into_iter()
        .map(|c| prepare_password_for_storage(c, Some(file_scope), store))
        .collect::<Result<Vec<_>>>()?;

    Ok(ExternalSource {
        file_path: file_path.to_string(),
        connections,
        error: None,
    })
}

/// Read and parse an external connection store from disk.
///
/// A **missing** file or an **empty / whitespace-only** file is treated as a fresh,
/// empty store, so writing to a brand-new external file works (see #1821). A file
/// that genuinely exists with malformed, non-empty content still returns a clear
/// "Failed to parse external file" error so a corrupt file is never silently
/// overwritten.
fn read_external_store(file_path: &str) -> Result<ExternalConnectionStore> {
    let data = match std::fs::read_to_string(file_path) {
        Ok(data) => data,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(empty_external_store()),
        Err(err) => {
            return Err(err)
                .with_context(|| format!("Failed to read external file: {}", file_path));
        }
    };

    if data.trim().is_empty() {
        return Ok(empty_external_store());
    }

    ExternalConnectionStore::parse_gated(&data)
        .with_context(|| format!("Failed to parse external file: {}", file_path))
}

/// A fresh, empty external connection store using the current on-disk format.
fn empty_external_store() -> ExternalConnectionStore {
    ExternalConnectionStore {
        name: None,
        file_id: None,
        version: "2".to_string(),
        children: Vec::new(),
        extra: Default::default(),
    }
}

/// Place a connection into an external file (see [`place_connection`]) and
/// write the file. `folder_source` supplies a folder chain the file lacks.
/// A file without a file id gets `file_id` (#3591).
fn place_in_external_file(
    file_path: &str,
    file_id: &str,
    connection: SavedConnection,
    mode: PlaceMode,
    folder_source: &[ConnectionFolder],
    after: Option<&str>,
) -> Result<WrittenTree> {
    let mut ext_store = read_external_store(file_path)?;
    ext_store.file_id.get_or_insert_with(|| file_id.to_string());
    let (mut conns, mut folders) = flatten_tree(&ext_store.children, None);
    let mut placement = place_connection(&mut conns, &mut folders, connection, mode, folder_source);
    if let Some(after) = after {
        placement.index = move_after(&mut conns, placement.index, after);
    }
    // Jump-host references in this file follow in the same write (#3596).
    follow_jump_host_refs_in(&mut conns, &ConnectionIdRemap::new(&placement.changes));
    ext_store.children = build_tree(&conns, &folders);
    write_external_store(file_path, &ext_store)?;
    Ok(WrittenTree {
        index: placement.index,
        changes: placement.changes,
        connections: conns,
        folders,
    })
}

/// Remove a connection from an external file by ID; returns the remaining ids.
fn remove_from_external_file(file_path: &str, connection_id: &str) -> Result<Vec<String>> {
    let data = std::fs::read_to_string(file_path)
        .with_context(|| format!("Failed to read external file: {}", file_path))?;

    let mut ext_store = ExternalConnectionStore::parse_gated(&data)
        .with_context(|| format!("Failed to parse external file: {}", file_path))?;

    let (mut conns, folders) = flatten_tree(&ext_store.children, None);
    conns.retain(|c| c.id != connection_id);
    ext_store.children = build_tree(&conns, &folders);
    write_external_store(file_path, &ext_store)?;
    Ok(connection_ids(&conns))
}

fn write_external_store(file_path: &str, ext_store: &ExternalConnectionStore) -> Result<()> {
    let data = serde_json::to_string_pretty(ext_store)
        .context("Failed to serialize external connection file")?;
    write_atomic_keeping_mode(std::path::Path::new(file_path), &data)
        .with_context(|| format!("Failed to write external file: {}", file_path))
}

/// The folders of `folders` that hold one of `connections`, directly or through
/// a subfolder, in their stored order (#8203).
fn folders_holding(
    folders: &[ConnectionFolder],
    connections: &[SavedConnection],
) -> Vec<ConnectionFolder> {
    let mut kept: HashSet<&str> = HashSet::new();
    for connection in connections {
        let mut parent = connection.folder_id.as_deref();
        while let Some(id) = parent {
            if !kept.insert(id) {
                break;
            }
            parent = folders
                .iter()
                .find(|f| f.id == id)
                .and_then(|f| f.parent_id.as_deref());
        }
    }
    folders
        .iter()
        .filter(|f| kept.contains(f.id.as_str()))
        .cloned()
        .collect()
}

/// Test fixture: write an external connection file the way termiHub did
/// before #3591 — without a file id, with saved passwords under the bare
/// connection ids.
#[cfg(test)]
pub(crate) fn save_external_file(
    file_path: &str,
    name: &str,
    folders: Vec<ConnectionFolder>,
    connections: Vec<SavedConnection>,
    credential_store: &dyn CredentialStore,
) -> Result<()> {
    write_new_external_file(
        file_path,
        name,
        None,
        folders,
        connections,
        credential_store,
    )
}

/// Write an `ExternalConnectionStore` with `connections` to `file_path`, their
/// saved passwords going to the store under `file_id`'s scope (test fixtures
/// only since the `save_external_file` command was removed, #4344).
#[cfg(test)]
fn write_new_external_file(
    file_path: &str,
    name: &str,
    file_id: Option<&str>,
    folders: Vec<ConnectionFolder>,
    connections: Vec<SavedConnection>,
    credential_store: &dyn CredentialStore,
) -> Result<()> {
    let connections: Vec<SavedConnection> = connections
        .into_iter()
        .map(|c| prepare_for_storage(c, file_id, credential_store))
        .collect::<Result<Vec<_>>>()?;

    let tree = build_tree(&connections, &folders);
    let store = ExternalConnectionStore {
        name: Some(name.to_string()),
        file_id: file_id.map(String::from),
        version: "2".to_string(),
        children: tree,
        extra: Default::default(),
    };
    let data = serde_json::to_string_pretty(&store)
        .context("Failed to serialize external connection file")?;
    write_atomic_keeping_mode(std::path::Path::new(file_path), &data)
        .with_context(|| format!("Failed to write external file: {}", file_path))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::credential::{CredentialKey, CredentialStoreStatus, CredentialType};
    use crate::terminal::backend::{ConnectionConfig, RemoteAgentConfig};
    use std::sync::Mutex;

    /// A file credential scope for tests that load or write external files.
    const TEST_SCOPE: &str = "00000000-0000-4000-8000-000000000000";

    fn save_or_update_in_external_file(
        file_path: &str,
        connection: SavedConnection,
    ) -> Result<WrittenTree> {
        place_in_external_file(
            file_path,
            TEST_SCOPE,
            connection,
            PlaceMode::ReplaceById,
            &[],
            None,
        )
    }

    /// Simple mock credential store that records `set` and `remove_all_for_connection` calls.
    struct MockStore {
        stored: Mutex<Vec<(CredentialKey, String)>>,
        removed_connections: Mutex<Vec<String>>,
    }

    impl MockStore {
        fn new() -> Self {
            Self {
                stored: Mutex::new(Vec::new()),
                removed_connections: Mutex::new(Vec::new()),
            }
        }
    }

    impl CredentialStore for MockStore {
        fn get(&self, _key: &CredentialKey) -> Result<Option<String>> {
            Ok(None)
        }
        fn set(&self, key: &CredentialKey, value: &str) -> Result<()> {
            self.stored
                .lock()
                .unwrap()
                .push((key.clone(), value.to_string()));
            Ok(())
        }
        fn remove(&self, _key: &CredentialKey) -> Result<()> {
            Ok(())
        }
        fn remove_all_for_connection(&self, connection_id: &str) -> Result<()> {
            self.removed_connections
                .lock()
                .unwrap()
                .push(connection_id.to_string());
            Ok(())
        }
        fn list_keys(&self) -> Result<Vec<CredentialKey>> {
            Ok(Vec::new())
        }
        fn status(&self) -> CredentialStoreStatus {
            CredentialStoreStatus::Unlocked
        }
    }

    fn make_ssh_conn(
        id: &str,
        auth_method: &str,
        password: Option<&str>,
        save_password: Option<bool>,
    ) -> SavedConnection {
        let mut settings = serde_json::json!({
            "host": "host",
            "port": 22,
            "username": "user",
            "authMethod": auth_method,
            "enableX11Forwarding": false
        });
        if let Some(pw) = password {
            settings["password"] = serde_json::Value::String(pw.to_string());
        }
        if let Some(sp) = save_password {
            settings["savePassword"] = serde_json::Value::Bool(sp);
        }
        SavedConnection {
            favorite: false,
            extra: Default::default(),
            icon: None,
            icon_color: None,
            icon_emoji: None,
            description: None,
            last_used_at: None,
            id: id.to_string(),
            name: "SSH".to_string(),
            config: ConnectionConfig {
                type_id: "ssh".to_string(),
                settings,
            },
            folder_id: None,
            terminal_options: None,
            source_file: None,
        }
    }

    /// Mock that records every `get()` call — used to assert no get() is made
    /// when saving credential-free connection types (serial, local, …).
    struct SpyStore {
        get_calls: Mutex<Vec<CredentialKey>>,
    }

    impl SpyStore {
        fn new() -> Self {
            Self {
                get_calls: Mutex::new(Vec::new()),
            }
        }

        fn get_call_count(&self) -> usize {
            self.get_calls.lock().unwrap().len()
        }
    }

    impl CredentialStore for SpyStore {
        fn get(&self, key: &CredentialKey) -> Result<Option<String>> {
            self.get_calls.lock().unwrap().push(key.clone());
            Ok(None)
        }
        fn set(&self, _key: &CredentialKey, _value: &str) -> Result<()> {
            Ok(())
        }
        fn remove(&self, _key: &CredentialKey) -> Result<()> {
            Ok(())
        }
        fn remove_all_for_connection(&self, _connection_id: &str) -> Result<()> {
            Ok(())
        }
        fn list_keys(&self) -> Result<Vec<CredentialKey>> {
            Ok(Vec::new())
        }
        fn status(&self) -> CredentialStoreStatus {
            CredentialStoreStatus::Unlocked
        }
    }

    fn make_serial_conn(id: &str) -> SavedConnection {
        SavedConnection {
            favorite: false,
            extra: Default::default(),
            icon: None,
            icon_color: None,
            icon_emoji: None,
            description: None,
            last_used_at: None,
            id: id.to_string(),
            name: "Serial".to_string(),
            config: ConnectionConfig {
                type_id: "serial".to_string(),
                settings: serde_json::json!({"port": "/dev/ttyUSB0", "baudRate": "115200"}),
            },
            folder_id: None,
            terminal_options: None,
            source_file: None,
        }
    }

    fn make_local_conn(id: &str) -> SavedConnection {
        SavedConnection {
            favorite: false,
            extra: Default::default(),
            icon: None,
            icon_color: None,
            icon_emoji: None,
            description: None,
            last_used_at: None,
            id: id.to_string(),
            name: "Local".to_string(),
            config: ConnectionConfig {
                type_id: "local".to_string(),
                settings: serde_json::json!({"shell": "bash"}),
            },
            folder_id: None,
            terminal_options: None,
            source_file: None,
        }
    }

    fn make_agent(
        id: &str,
        auth_method: &str,
        password: Option<&str>,
        save_password: Option<bool>,
    ) -> SavedRemoteAgent {
        SavedRemoteAgent {
            unverified_install: false,
            legacy_service_command: None,
            favorite_connections: Vec::new(),
            favorite_connection_details: Default::default(),
            description: None,
            extra: Default::default(),
            id: id.to_string(),
            name: "Agent".to_string(),
            config: RemoteAgentConfig {
                host: "host".to_string(),
                port: 22,
                username: "user".to_string(),
                auth_method: auth_method.to_string(),
                password: password.map(|s| s.to_string()),
                key_path: None,
                save_password,
                agent_path: None,
                external_connection_files: vec![],
                ..Default::default()
            },
            agent_settings: Default::default(),
        }
    }

    #[test]
    fn prepare_for_storage_strips_password_when_save_false() {
        let store = MockStore::new();
        let conn = make_ssh_conn("c1", "password", Some("secret"), None);
        let result = prepare_for_storage(conn, None, &store).unwrap();
        assert!(result.config.settings.get("password").is_none());
        assert!(store.stored.lock().unwrap().is_empty());
    }

    #[test]
    fn prepare_for_storage_stores_and_strips_when_save_true() {
        let store = MockStore::new();
        let conn = make_ssh_conn("c1", "password", Some("secret"), Some(true));
        let result = prepare_for_storage(conn, None, &store).unwrap();
        assert!(
            result.config.settings.get("password").is_none(),
            "Password should be stripped"
        );
        let stored = store.stored.lock().unwrap();
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].0.connection_id, "c1");
        assert_eq!(stored[0].0.credential_type, CredentialType::Password);
        assert_eq!(stored[0].1, "secret");
    }

    #[test]
    fn prepare_for_storage_uses_key_passphrase_type_for_key_auth() {
        let store = MockStore::new();
        let conn = make_ssh_conn("c2", "key", Some("my-passphrase"), Some(true));
        prepare_for_storage(conn, None, &store).unwrap();
        let stored = store.stored.lock().unwrap();
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].0.credential_type, CredentialType::KeyPassphrase);
        assert_eq!(stored[0].1, "my-passphrase");
    }

    #[test]
    fn prepare_for_storage_leaves_non_ssh_unchanged() {
        let store = MockStore::new();
        let conn = make_local_conn("c3");
        let result = prepare_for_storage(conn, None, &store).unwrap();
        assert_eq!(result.config.type_id, "local");
        assert_eq!(result.config.settings["shell"], "bash");
        assert!(store.stored.lock().unwrap().is_empty());
    }

    #[test]
    fn prepare_for_storage_does_not_overwrite_credential_with_empty_password() {
        // Regression: editing a connection (e.g. changing the IP) without re-entering
        // the password sends password="" to the backend. This must not overwrite the
        // previously stored credential in the credential store.
        let store = MockStore::new();
        let conn = make_ssh_conn("c4", "password", Some(""), Some(true));
        let result = prepare_for_storage(conn, None, &store).unwrap();
        assert!(
            result.config.settings.get("password").is_none(),
            "Empty password should still be stripped from disk"
        );
        assert!(
            store.stored.lock().unwrap().is_empty(),
            "Empty password must not overwrite the stored credential"
        );
    }

    #[test]
    fn prepare_agent_for_storage_stores_and_strips() {
        let store = MockStore::new();
        let agent = make_agent("a1", "password", Some("agent-pw"), Some(true));
        let result = prepare_agent_for_storage(agent, &store).unwrap();
        assert!(result.config.password.is_none());
        let stored = store.stored.lock().unwrap();
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].0.connection_id, "a1");
        assert_eq!(stored[0].0.credential_type, CredentialType::Password);
        assert_eq!(stored[0].1, "agent-pw");
    }

    #[test]
    fn prepare_agent_for_storage_strips_without_saving_when_save_false() {
        let store = MockStore::new();
        let agent = make_agent("a2", "password", Some("pw"), None);
        let result = prepare_agent_for_storage(agent, &store).unwrap();
        assert!(result.config.password.is_none());
        assert!(store.stored.lock().unwrap().is_empty());
    }

    #[test]
    fn prepare_for_storage_never_stores_a_secret_for_a_named_reference() {
        // #3557: a connection referencing a shared credential must not also
        // keep a per-connection secret — it would never be read.
        let store = MockStore::new();
        let mut conn = make_ssh_conn("c5", "password", Some("typed"), Some(true));
        conn.config.settings["credentialRef"] = serde_json::json!("nc-1");
        let result = prepare_for_storage(conn, None, &store).unwrap();
        assert!(result.config.settings.get("password").is_none());
        assert_eq!(result.config.settings["credentialRef"], "nc-1");
        assert!(store.stored.lock().unwrap().is_empty());
    }

    #[test]
    fn prepare_agent_for_storage_never_stores_a_secret_for_a_named_reference() {
        let store = MockStore::new();
        let mut agent = make_agent("a3", "password", Some("typed"), Some(true));
        agent.config.credential_ref = Some("nc-1".to_string());
        let result = prepare_agent_for_storage(agent, &store).unwrap();
        assert!(result.config.password.is_none());
        assert_eq!(result.config.credential_ref.as_deref(), Some("nc-1"));
        assert!(store.stored.lock().unwrap().is_empty());
    }

    #[test]
    fn external_file_round_trip() {
        let store = crate::credential::NullStore;
        let dir = tempfile::tempdir().unwrap();
        let file_path = dir.path().join("test_connections.json");
        let path_str = file_path.to_str().unwrap();

        let folders = vec![ConnectionFolder {
            icon_color: None,
            icon_emoji: None,
            extra: Default::default(),
            id: "My Folder".to_string(),
            name: "My Folder".to_string(),
            parent_id: None,
            is_expanded: true,
        }];

        let mut conn = make_ssh_conn("My Folder/SSH", "password", Some("secret"), None);
        conn.name = "SSH".to_string();
        conn.folder_id = Some("My Folder".to_string());

        // Save
        save_external_file(path_str, "Test File", folders, vec![conn], &store).unwrap();

        // Load with "My Folder" in the main folder set so it's recognized
        let main_folders: HashSet<&str> = vec!["My Folder"].into_iter().collect();
        let source =
            try_load_external_file(path_str, TEST_SCOPE, &main_folders, &store, None).unwrap();
        assert!(source.error.is_none());

        assert_eq!(source.connections.len(), 1);
        let conn = &source.connections[0];
        assert_eq!(conn.name, "SSH");
        assert_eq!(conn.source_file.as_deref(), Some(path_str));
        assert_eq!(conn.folder_id.as_deref(), Some("My Folder"));
        assert!(
            conn.config.settings.get("password").is_none(),
            "Password should be stripped"
        );
    }

    #[test]
    fn save_to_nonexistent_external_file_creates_valid_file() {
        // Regression for #1821: saving a connection to a brand-new (not-yet-existing)
        // external file must succeed rather than failing with a parse error.
        let store = crate::credential::NullStore;
        let dir = tempfile::tempdir().unwrap();
        let file_path = dir.path().join("brand_new.json");
        let path_str = file_path.to_str().unwrap();
        assert!(!file_path.exists());

        let conn = make_local_conn("Local");
        save_or_update_in_external_file(path_str, conn).unwrap();

        // The file was created and parses back into one connection.
        assert!(file_path.exists());
        let main_folders: HashSet<&str> = HashSet::new();
        let source =
            try_load_external_file(path_str, TEST_SCOPE, &main_folders, &store, None).unwrap();
        assert!(source.error.is_none());
        assert_eq!(source.connections.len(), 1);
    }

    /// Regression (#2320): a save into an external file that cannot durably
    /// complete must fail **without** clobbering the previously-saved file. The
    /// old truncate-in-place `fs::write` would succeed by overwriting the existing
    /// file, so this fails red on it; the atomic temp+rename write cannot create
    /// its temp file in a read-only directory and therefore leaves the prior file
    /// intact.
    #[cfg(unix)]
    #[test]
    fn failed_external_file_save_preserves_previous_file() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let file_path = dir.path().join("connections.json");
        let path_str = file_path.to_str().unwrap();

        save_or_update_in_external_file(path_str, make_local_conn("Original")).unwrap();
        let before = std::fs::read_to_string(&file_path).unwrap();

        let restore = std::fs::metadata(dir.path()).unwrap().permissions();
        let mut ro = restore.clone();
        ro.set_mode(0o500);
        std::fs::set_permissions(dir.path(), ro).unwrap();

        // A privileged/root process can create files regardless of mode — skip.
        let probe = dir.path().join(".probe");
        if std::fs::write(&probe, b"x").is_ok() {
            let _ = std::fs::remove_file(&probe);
            std::fs::set_permissions(dir.path(), restore).unwrap();
            return;
        }

        let result = save_or_update_in_external_file(path_str, make_local_conn("Replacement"));
        std::fs::set_permissions(dir.path(), restore).unwrap();

        assert!(
            result.is_err(),
            "a save that cannot durably complete must report an error"
        );
        assert_eq!(
            std::fs::read_to_string(&file_path).unwrap(),
            before,
            "a failed external-file save must leave the previous file fully intact"
        );
    }

    #[test]
    fn save_to_empty_external_file_creates_valid_file() {
        // Regression for #1821: an existing but empty (or whitespace-only) external
        // file must be treated as a fresh store, not a parse error.
        let store = crate::credential::NullStore;
        let dir = tempfile::tempdir().unwrap();
        let file_path = dir.path().join("empty.json");
        let path_str = file_path.to_str().unwrap();
        std::fs::write(path_str, "   \n").unwrap();

        let conn = make_local_conn("Local");
        save_or_update_in_external_file(path_str, conn).unwrap();

        let main_folders: HashSet<&str> = HashSet::new();
        let source =
            try_load_external_file(path_str, TEST_SCOPE, &main_folders, &store, None).unwrap();
        assert!(source.error.is_none());
        assert_eq!(source.connections.len(), 1);
    }

    #[test]
    fn save_to_malformed_external_file_still_errors() {
        // A file that genuinely exists with malformed, non-empty content must still
        // surface a clear parse error rather than being silently overwritten.
        let dir = tempfile::tempdir().unwrap();
        let file_path = dir.path().join("corrupt.json");
        let path_str = file_path.to_str().unwrap();
        std::fs::write(path_str, "{ this is not valid json ").unwrap();

        let conn = make_local_conn("Local");
        let err = save_or_update_in_external_file(path_str, conn).unwrap_err();
        assert!(
            err.to_string().contains("Failed to parse external file"),
            "expected parse error, got: {err}"
        );
    }

    #[test]
    fn external_file_folder_id_falls_to_root_when_not_in_main() {
        let store = crate::credential::NullStore;
        let dir = tempfile::tempdir().unwrap();
        let file_path = dir.path().join("test_fallback.json");
        let path_str = file_path.to_str().unwrap();

        let mut conn = make_local_conn("Unknown/Local");
        conn.name = "Local".to_string();
        conn.folder_id = Some("Unknown".to_string());

        let folders = vec![ConnectionFolder {
            icon_color: None,
            icon_emoji: None,
            extra: Default::default(),
            id: "Unknown".to_string(),
            name: "Unknown".to_string(),
            parent_id: None,
            is_expanded: true,
        }];

        save_external_file(path_str, "Test", folders, vec![conn], &store).unwrap();

        // Load with empty main folders — folder_id should fall to None
        let main_folders: HashSet<&str> = HashSet::new();
        let source =
            try_load_external_file(path_str, TEST_SCOPE, &main_folders, &store, None).unwrap();
        assert_eq!(source.connections[0].folder_id, None);
    }

    #[test]
    fn preview_import_detects_encrypted_section() {
        let json = r#"{
            "version": "2",
            "children": [
                {"type": "connection", "name": "SSH", "config": {"type": "ssh", "config": {"host": "h", "port": 22, "username": "u", "authMethod": "password"}}}
            ],
            "agents": [],
            "$encrypted": {"version": 1, "kdf": {"algorithm": "argon2id", "salt": "AAAA", "memoryCost": 65536, "timeCost": 3, "parallelism": 1}, "nonce": "AAAA", "data": "AAAA"}
        }"#;

        let preview = preview_export(&parse_import(json).unwrap());
        assert_eq!(preview.connection_count, 1);
        assert_eq!(preview.folder_count, 0);
        assert!(preview.has_encrypted_credentials);
    }

    #[test]
    fn preview_import_detects_no_encrypted_section() {
        let json = r#"{
            "version": "2",
            "children": [
                {"type": "folder", "name": "F", "isExpanded": true, "children": []}
            ],
            "agents": []
        }"#;

        let preview = preview_export(&parse_import(json).unwrap());
        assert_eq!(preview.connection_count, 0);
        assert_eq!(preview.folder_count, 1);
        assert!(!preview.has_encrypted_credentials);
    }

    #[test]
    fn preview_import_with_agents() {
        let json = r#"{"version": "2", "children": [], "agents": []}"#;
        let preview = preview_export(&parse_import(json).unwrap());
        assert_eq!(preview.connection_count, 0);
        assert!(!preview.has_encrypted_credentials);
    }

    #[test]
    fn save_connection_returns_recomputed_persisted_id() {
        let dir = tempfile::tempdir().unwrap();
        let cred_store = Arc::new(MockStore::new());
        let mgr = ConnectionManager::new_for_test(dir.path(), cred_store).unwrap();

        // make_local_conn names the connection "Local"; the persisted id is
        // compute_connection_id(None, "Local") == "Local".
        let persisted = mgr
            .save_connection(make_local_conn("conn-1234567890"))
            .unwrap();
        assert_eq!(
            persisted, "Local",
            "save_connection must return the recomputed id, not the optimistic input id"
        );
    }

    // Regression: a thread that panics while holding the store mutex must not
    // cascade that panic to every later connection access. The lock guards use
    // `.unwrap_or_else(|e| e.into_inner())`, so a poisoned lock degrades to its
    // inner value instead of re-panicking.
    #[test]
    fn poisoned_lock_recovers_instead_of_cascading() {
        let dir = tempfile::tempdir().unwrap();
        let cred_store = Arc::new(MockStore::new());
        let mgr = Arc::new(ConnectionManager::new_for_test(dir.path(), cred_store).unwrap());

        // Poison the store mutex by panicking while holding its guard.
        let poisoner = Arc::clone(&mgr);
        let handle = std::thread::spawn(move || {
            let _guard = poisoner.store.lock().unwrap();
            panic!("intentional panic to poison the store lock");
        });
        assert!(handle.join().is_err(), "poisoning thread should panic");
        assert!(mgr.store.is_poisoned(), "store mutex should be poisoned");

        // Access must still succeed via the recovered guard, not re-panic.
        let all = mgr
            .get_all()
            .expect("get_all must recover from a poisoned lock");
        assert!(all.connections.is_empty());

        // A mutation path (also behind the store lock) must recover too.
        mgr.save_connection(make_local_conn("recover-1")).unwrap();
        let after = mgr.get_all().unwrap();
        assert_eq!(after.connections.len(), 1);
    }

    #[test]
    fn prepare_for_storage_does_not_call_get_for_serial_connection() {
        let store = SpyStore::new();
        let conn = make_serial_conn("serial-1");
        prepare_for_storage(conn, None, &store).unwrap();
        assert_eq!(
            store.get_call_count(),
            0,
            "prepare_for_storage must not call get() for serial connections"
        );
    }

    #[test]
    fn prepare_for_storage_does_not_call_get_for_local_connection() {
        let store = SpyStore::new();
        let conn = make_local_conn("local-1");
        prepare_for_storage(conn, None, &store).unwrap();
        assert_eq!(store.get_call_count(), 0);
    }

    // Regression: with two concurrent instances both loading the same connections.json at
    // startup, the stale instance could resurrect connections that the active instance
    // had already deleted.  The fix is for every mutation to reload from disk before
    // modifying in-memory state (sync_from_disk).
    #[test]
    fn save_connection_does_not_resurrect_connection_deleted_by_another_instance() {
        let dir = tempfile::tempdir().unwrap();
        let cred_store = Arc::new(MockStore::new());

        // Helper: make a connection with a distinct name (ID is computed from name)
        let make_conn = |name: &str| SavedConnection {
            favorite: false,
            extra: Default::default(),
            icon: None,
            icon_color: None,
            icon_emoji: None,
            description: None,
            last_used_at: None,
            id: format!("conn-{}", name),
            name: name.to_string(),
            config: ConnectionConfig {
                type_id: "serial".to_string(),
                settings: serde_json::json!({"port": "/dev/ttyUSB0", "baudRate": "115200"}),
            },
            folder_id: None,
            terminal_options: None,
            source_file: None,
        };

        // ── Populate initial state ─────────────────────────────────────────────────
        // save_connection recomputes the ID from the name, so after saving
        // "Old Port" the on-disk (and in-memory) ID becomes "Old Port".
        let setup = ConnectionManager::new_for_test(dir.path(), cred_store.clone()).unwrap();
        setup.save_connection(make_conn("Old Port")).unwrap();
        drop(setup);

        // ── "Instance B" starts and loads ["Old Port"] into its in-memory store ───
        let instance_b = ConnectionManager::new_for_test(dir.path(), cred_store.clone()).unwrap();

        // ── "Instance A" deletes "Old Port" → file now contains [] ────────────────
        let instance_a = ConnectionManager::new_for_test(dir.path(), cred_store.clone()).unwrap();
        instance_a.delete_connection("Old Port").unwrap();
        drop(instance_a);

        // ── Instance B (stale in-memory state) saves a brand-new connection ───────
        // Without sync_from_disk, instance_b still has ["Old Port"] in memory and
        // would write ["Old Port", "New Port"] to disk, resurrecting the deletion.
        instance_b.save_connection(make_conn("New Port")).unwrap();

        // ── Verify the final state ────────────────────────────────────────────────
        let all = instance_b.get_all().unwrap();
        let names: Vec<&str> = all.connections.iter().map(|c| c.name.as_str()).collect();
        assert!(
            !names.contains(&"Old Port"),
            "deleted connection must not be resurrected; got: {names:?}"
        );
        assert!(
            names.contains(&"New Port"),
            "newly saved connection must be present; got: {names:?}"
        );
    }

    // Regression: update_agent_settings did not call sync_from_disk before saving.
    // An old parallel instance with stale in-memory connections could resurrect
    // connections deleted by the active instance, simply by updating an agent's
    // runtime settings (which happens automatically on connect/disconnect).
    #[test]
    fn update_agent_settings_does_not_resurrect_connections_deleted_by_another_instance() {
        let dir = tempfile::tempdir().unwrap();
        let cred_store = Arc::new(MockStore::new());

        let make_conn = |name: &str| SavedConnection {
            favorite: false,
            extra: Default::default(),
            icon: None,
            icon_color: None,
            icon_emoji: None,
            description: None,
            last_used_at: None,
            id: name.to_string(),
            name: name.to_string(),
            config: ConnectionConfig {
                type_id: "local".to_string(),
                settings: serde_json::json!({"shell": "bash"}),
            },
            folder_id: None,
            terminal_options: None,
            source_file: None,
        };

        // Populate with a connection and an agent
        let setup = ConnectionManager::new_for_test(dir.path(), cred_store.clone()).unwrap();
        setup.save_connection(make_conn("Old Connection")).unwrap();
        setup
            .save_agent(make_agent("agent-1", "password", None, None))
            .unwrap();
        drop(setup);

        // "Instance B" (old) loads the stale state into memory
        let instance_b = ConnectionManager::new_for_test(dir.path(), cred_store.clone()).unwrap();

        // "Instance A" (new) deletes the connection — disk is now empty of connections
        let instance_a = ConnectionManager::new_for_test(dir.path(), cred_store.clone()).unwrap();
        instance_a.delete_connection("Old Connection").unwrap();
        drop(instance_a);

        // Instance B updates agent settings (e.g., on agent reconnect).
        // Without sync_from_disk this writes its stale in-memory connections back to disk.
        instance_b
            .update_agent_settings("agent-1", AgentSettings::default())
            .unwrap();

        let all = instance_b.get_all().unwrap();
        let names: Vec<&str> = all.connections.iter().map(|c| c.name.as_str()).collect();
        assert!(
            !names.contains(&"Old Connection"),
            "update_agent_settings must not resurrect connections deleted by another instance; got: {names:?}"
        );
    }

    // Regression: reorder_agents did not call sync_from_disk before saving.
    // Same resurrection hazard as update_agent_settings.
    #[test]
    fn reorder_agents_does_not_resurrect_connections_deleted_by_another_instance() {
        let dir = tempfile::tempdir().unwrap();
        let cred_store = Arc::new(MockStore::new());

        let make_conn = |name: &str| SavedConnection {
            favorite: false,
            extra: Default::default(),
            icon: None,
            icon_color: None,
            icon_emoji: None,
            description: None,
            last_used_at: None,
            id: name.to_string(),
            name: name.to_string(),
            config: ConnectionConfig {
                type_id: "local".to_string(),
                settings: serde_json::json!({"shell": "bash"}),
            },
            folder_id: None,
            terminal_options: None,
            source_file: None,
        };

        let setup = ConnectionManager::new_for_test(dir.path(), cred_store.clone()).unwrap();
        setup.save_connection(make_conn("Old Connection")).unwrap();
        setup
            .save_agent(make_agent("agent-1", "password", None, None))
            .unwrap();
        drop(setup);

        let instance_b = ConnectionManager::new_for_test(dir.path(), cred_store.clone()).unwrap();

        let instance_a = ConnectionManager::new_for_test(dir.path(), cred_store.clone()).unwrap();
        instance_a.delete_connection("Old Connection").unwrap();
        drop(instance_a);

        // Instance B reorders agents (e.g., drag-and-drop in UI).
        // Without sync_from_disk this writes stale in-memory connections back to disk.
        instance_b.reorder_agents(&["agent-1".to_string()]).unwrap();

        let all = instance_b.get_all().unwrap();
        let names: Vec<&str> = all.connections.iter().map(|c| c.name.as_str()).collect();
        assert!(
            !names.contains(&"Old Connection"),
            "reorder_agents must not resurrect connections deleted by another instance; got: {names:?}"
        );
    }

    // Regression (#2594): a connection reorder must persist across a reload — the new
    // array order is what an intra-folder drag-reorder relies on.
    /// #7320: two backend writers each change their own settings field. With
    /// `get_settings()` + `save_settings()` both read the same document and
    /// the slower one wrote its copy over the other's field.
    #[test]
    fn concurrent_settings_writers_both_keep_their_field() {
        let dir = tempfile::tempdir().unwrap();
        let manager = Arc::new(
            ConnectionManager::new_for_test(dir.path(), Arc::new(MockStore::new())).unwrap(),
        );
        // Each writer changes only its own field, many times, with the other
        // one running at the same moment.
        let consent = {
            let manager = manager.clone();
            std::thread::spawn(move || {
                for _ in 0..50 {
                    manager
                        .update_settings(|s| {
                            // Stay inside the read-modify-write for a moment, so
                            // the other writer runs into it.
                            std::thread::sleep(std::time::Duration::from_micros(200));
                            s.provide_x_server_automatically = Some(true);
                            Ok::<(), ()>(())
                        })
                        .unwrap();
                }
            })
        };
        let updates = {
            let manager = manager.clone();
            std::thread::spawn(move || {
                for round in 0..50 {
                    manager
                        .update_settings(|s| {
                            std::thread::sleep(std::time::Duration::from_micros(200));
                            s.updates.skipped_version = Some(format!("1.0.{round}"));
                            Ok::<(), ()>(())
                        })
                        .unwrap();
                }
            })
        };
        consent.join().unwrap();
        updates.join().unwrap();

        let settings = manager.get_settings();
        assert_eq!(settings.provide_x_server_automatically, Some(true));
        assert_eq!(settings.updates.skipped_version.as_deref(), Some("1.0.49"));
        // And on disk, not only in memory.
        let reloaded =
            ConnectionManager::new_for_test(dir.path(), Arc::new(MockStore::new())).unwrap();
        let on_disk = reloaded.get_settings();
        assert_eq!(on_disk.provide_x_server_automatically, Some(true));
        assert_eq!(on_disk.updates.skipped_version.as_deref(), Some("1.0.49"));
    }

    /// A refused update saves nothing and reports the refusal.
    #[test]
    fn a_rejected_settings_update_changes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let manager =
            ConnectionManager::new_for_test(dir.path(), Arc::new(MockStore::new())).unwrap();
        let outcome = manager.update_settings(|s| {
            s.provide_x_server_automatically = Some(true);
            Err::<(), &str>("registration failed")
        });
        assert!(matches!(
            outcome,
            Err(SettingsUpdateError::Rejected("registration failed"))
        ));
        assert_eq!(manager.get_settings().provide_x_server_automatically, None);
        assert!(!dir.path().join("settings.json").exists());
    }

    /// #7319: the connections file can turn corrupt while the app runs
    /// (another instance, a sync tool). The next mutation reloads it, recovery
    /// backs it up and resets it — and the user must be told, not left with
    /// vanished connections and a silent `.bak`.
    #[test]
    fn a_store_recovered_during_a_reload_keeps_its_warning() {
        let dir = tempfile::tempdir().unwrap();
        let manager =
            ConnectionManager::new_for_test(dir.path(), Arc::new(MockStore::new())).unwrap();
        assert!(manager.take_recovery_warnings().is_empty());

        std::fs::write(dir.path().join("connections.json"), "not json {{{").unwrap();
        // Any mutation syncs from disk first.
        manager.reorder_connections(&[]).unwrap();

        let warnings = manager.take_recovery_warnings();
        assert_eq!(warnings.len(), 1, "got: {warnings:?}");
        assert_eq!(warnings[0].file_name, "connections.json");
        assert!(dir.path().join("connections.json.bak").exists());
        // Drained: reported once.
        assert!(manager.take_recovery_warnings().is_empty());
    }

    /// #7336: the recovery is announced when it happens, once per recovery,
    /// and a reload that recovers nothing announces nothing.
    #[test]
    fn a_store_recovered_during_a_reload_tells_the_listener() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let dir = tempfile::tempdir().unwrap();
        let manager =
            ConnectionManager::new_for_test(dir.path(), Arc::new(MockStore::new())).unwrap();
        let told = Arc::new(AtomicUsize::new(0));
        let counter = told.clone();
        manager.set_recovery_listener(Arc::new(move || {
            counter.fetch_add(1, Ordering::SeqCst);
        }));

        manager.reorder_connections(&[]).unwrap();
        assert_eq!(told.load(Ordering::SeqCst), 0, "a clean reload is silent");

        std::fs::write(dir.path().join("connections.json"), "not json {{{").unwrap();
        manager.reorder_connections(&[]).unwrap();
        assert_eq!(told.load(Ordering::SeqCst), 1, "the recovery is announced");
        assert_eq!(manager.take_recovery_warnings().len(), 1);

        manager.reorder_connections(&[]).unwrap();
        assert_eq!(told.load(Ordering::SeqCst), 1, "and only once");
    }

    #[test]
    fn reorder_connections_persists_new_order_across_reload() {
        let dir = tempfile::tempdir().unwrap();
        let cred_store = Arc::new(MockStore::new());

        let make_conn = |name: &str| SavedConnection {
            favorite: false,
            extra: Default::default(),
            icon: None,
            icon_color: None,
            icon_emoji: None,
            description: None,
            last_used_at: None,
            id: name.to_string(),
            name: name.to_string(),
            config: ConnectionConfig {
                type_id: "local".to_string(),
                settings: serde_json::json!({ "shell": "bash" }),
            },
            folder_id: Some("Work".to_string()),
            terminal_options: None,
            source_file: None,
        };

        let setup = ConnectionManager::new_for_test(dir.path(), cred_store.clone()).unwrap();
        setup
            .save_folder(ConnectionFolder {
                icon_color: None,
                icon_emoji: None,
                extra: Default::default(),
                id: "Work".to_string(),
                name: "Work".to_string(),
                parent_id: None,
                is_expanded: true,
            })
            .unwrap();
        let a = setup.save_connection(make_conn("A")).unwrap();
        let b = setup.save_connection(make_conn("B")).unwrap();
        let c = setup.save_connection(make_conn("C")).unwrap();

        // Drag C to the front: desired order C, A, B.
        setup
            .reorder_connections(&[c.clone(), a.clone(), b.clone()])
            .unwrap();
        drop(setup);

        // A fresh instance reads the reordered array from disk.
        let reloaded = ConnectionManager::new_for_test(dir.path(), cred_store.clone()).unwrap();
        let ids: Vec<String> = reloaded
            .get_all()
            .unwrap()
            .connections
            .into_iter()
            .map(|conn| conn.id)
            .collect();
        assert_eq!(
            ids,
            vec![c, a, b],
            "reorder_connections must persist the new order across a reload"
        );
    }

    // Regression: reorder_connections must sync from disk before saving so it cannot
    // resurrect a connection another instance deleted (same hazard as reorder_agents).
    #[test]
    fn reorder_connections_does_not_resurrect_connections_deleted_by_another_instance() {
        let dir = tempfile::tempdir().unwrap();
        let cred_store = Arc::new(MockStore::new());

        let make_conn = |name: &str| SavedConnection {
            favorite: false,
            extra: Default::default(),
            icon: None,
            icon_color: None,
            icon_emoji: None,
            description: None,
            last_used_at: None,
            id: name.to_string(),
            name: name.to_string(),
            config: ConnectionConfig {
                type_id: "local".to_string(),
                settings: serde_json::json!({ "shell": "bash" }),
            },
            folder_id: None,
            terminal_options: None,
            source_file: None,
        };

        let setup = ConnectionManager::new_for_test(dir.path(), cred_store.clone()).unwrap();
        let keep = setup.save_connection(make_conn("Keep")).unwrap();
        let old = setup.save_connection(make_conn("Old Connection")).unwrap();
        drop(setup);

        let instance_b = ConnectionManager::new_for_test(dir.path(), cred_store.clone()).unwrap();

        let instance_a = ConnectionManager::new_for_test(dir.path(), cred_store.clone()).unwrap();
        instance_a.delete_connection(&old).unwrap();
        drop(instance_a);

        // Instance B reorders its (now stale) list.
        instance_b
            .reorder_connections(std::slice::from_ref(&keep))
            .unwrap();

        let all = instance_b.get_all().unwrap();
        let names: Vec<&str> = all.connections.iter().map(|c| c.name.as_str()).collect();
        assert!(
            !names.contains(&"Old Connection"),
            "reorder_connections must not resurrect a connection deleted by another instance; got: {names:?}"
        );
    }

    // Regression: import_encrypted_json did not call sync_from_disk before merging
    // and saving. A stale instance could resurrect connections that were deleted by
    // the active instance simply by running an import (e.g., the user restores
    // from an encrypted backup).
    #[test]
    fn import_encrypted_json_does_not_resurrect_connection_deleted_by_another_instance() {
        let dir = tempfile::tempdir().unwrap();
        let cred_store = Arc::new(MockStore::new());

        let make_conn = |name: &str| SavedConnection {
            favorite: false,
            extra: Default::default(),
            icon: None,
            icon_color: None,
            icon_emoji: None,
            description: None,
            last_used_at: None,
            id: name.to_string(),
            name: name.to_string(),
            config: ConnectionConfig {
                type_id: "local".to_string(),
                settings: serde_json::json!({"shell": "bash"}),
            },
            folder_id: None,
            terminal_options: None,
            source_file: None,
        };

        let setup = ConnectionManager::new_for_test(dir.path(), cred_store.clone()).unwrap();
        setup.save_connection(make_conn("Old Connection")).unwrap();
        drop(setup);

        let instance_b = ConnectionManager::new_for_test(dir.path(), cred_store.clone()).unwrap();

        let instance_a = ConnectionManager::new_for_test(dir.path(), cred_store.clone()).unwrap();
        instance_a.delete_connection("Old Connection").unwrap();
        drop(instance_a);

        // Import via the encrypted path (no actual encryption — password is None).
        // Without sync_from_disk, instance_b writes its stale state plus the import.
        let import_json = r#"{
            "version": "2",
            "children": [
                {"type": "connection", "name": "Imported Enc",
                 "config": {"type": "local", "config": {"shell": "bash"}}}
            ],
            "agents": []
        }"#;
        instance_b.import_encrypted_json(import_json, None).unwrap();

        let all = instance_b.get_all().unwrap();
        let names: Vec<&str> = all.connections.iter().map(|c| c.name.as_str()).collect();
        assert!(
            !names.contains(&"Old Connection"),
            "import_encrypted_json must not resurrect connections deleted by another instance; got: {names:?}"
        );
        assert!(
            names.contains(&"Imported Enc"),
            "imported connection must be present; got: {names:?}"
        );
    }

    // Regression: move_connection_to_file did not call sync_from_disk before
    // removing the connection from (or adding it to) the main store.  A stale
    // instance executing a drag-to-file move could resurrect connections that the
    // active instance had already deleted.
    #[test]
    fn move_connection_to_file_does_not_resurrect_connection_deleted_by_another_instance() {
        let dir = tempfile::tempdir().unwrap();
        let cred_store = Arc::new(MockStore::new());

        let make_conn = |name: &str| SavedConnection {
            favorite: false,
            extra: Default::default(),
            icon: None,
            icon_color: None,
            icon_emoji: None,
            description: None,
            last_used_at: None,
            id: name.to_string(),
            name: name.to_string(),
            config: ConnectionConfig {
                type_id: "local".to_string(),
                settings: serde_json::json!({"shell": "bash"}),
            },
            folder_id: None,
            terminal_options: None,
            source_file: None,
        };

        // Populate with two connections.
        let setup = ConnectionManager::new_for_test(dir.path(), cred_store.clone()).unwrap();
        setup.save_connection(make_conn("Connection A")).unwrap();
        setup.save_connection(make_conn("Connection B")).unwrap();
        drop(setup);

        // "Instance B" (stale) loads ["Connection A", "Connection B"] into memory.
        let instance_b = ConnectionManager::new_for_test(dir.path(), cred_store.clone()).unwrap();

        // "Instance A" deletes "Connection B" — disk now has only ["Connection A"].
        let instance_a = ConnectionManager::new_for_test(dir.path(), cred_store.clone()).unwrap();
        instance_a.delete_connection("Connection B").unwrap();
        drop(instance_a);

        // Instance B moves "Connection A" from main to main (a round-trip move, e.g.,
        // triggered by drag-and-drop back to the default location).
        // Without sync_from_disk in step 1, it removes "Connection A" from its stale
        // store {A, B} → leaves {B} → writes {B} (resurrects "Connection B").
        // Step 2 then pushes "Connection A" back → {B, A} is written to disk.
        instance_b
            .move_connection_to_file("Connection A", None, None)
            .unwrap();

        let all = instance_b.get_all().unwrap();
        let names: Vec<&str> = all.connections.iter().map(|c| c.name.as_str()).collect();
        assert!(
            !names.contains(&"Connection B"),
            "move_connection_to_file must not resurrect connections deleted by another instance; got: {names:?}"
        );
        assert!(
            names.contains(&"Connection A"),
            "Connection A must still be present after the move; got: {names:?}"
        );
    }

    /// A credential store whose `remove_all_for_connection` always fails,
    /// simulating a locked master-password store.
    struct LockedCredentialStore;

    impl CredentialStore for LockedCredentialStore {
        fn get(&self, _key: &CredentialKey) -> Result<Option<String>> {
            Ok(None)
        }
        fn set(&self, _key: &CredentialKey, _value: &str) -> Result<()> {
            Ok(())
        }
        fn remove(&self, _key: &CredentialKey) -> Result<()> {
            Ok(())
        }
        fn remove_all_for_connection(&self, _connection_id: &str) -> Result<()> {
            Err(anyhow::anyhow!(
                "Store is locked — unlock before accessing credentials"
            ))
        }
        fn list_keys(&self) -> Result<Vec<CredentialKey>> {
            Ok(Vec::new())
        }
        fn status(&self) -> CredentialStoreStatus {
            CredentialStoreStatus::Locked
        }
    }

    // Regression: delete_connection used `?` on remove_all_for_connection, so when the
    // master-password credential store was locked it returned early with an error and
    // never wrote the deletion to disk.  Serial/local connections (no credentials) were
    // silently not deleted, reappearing on restart.
    #[test]
    fn delete_connection_succeeds_when_credential_store_is_locked() {
        let dir = tempfile::tempdir().unwrap();

        // Populate with a serial connection using a normal store.
        let setup =
            ConnectionManager::new_for_test(dir.path(), Arc::new(MockStore::new())).unwrap();
        setup.save_connection(make_serial_conn("Serial")).unwrap();
        drop(setup);

        // Open with a locked credential store (simulates master-password auto-lock).
        let manager =
            ConnectionManager::new_for_test(dir.path(), Arc::new(LockedCredentialStore)).unwrap();

        // Delete must succeed despite the locked store.
        manager
            .delete_connection("Serial")
            .expect("delete_connection must succeed even when credential store is locked");

        let all = manager.get_all().unwrap();
        assert!(
            all.connections.is_empty(),
            "connection must be gone from disk after delete; got: {:?}",
            all.connections.iter().map(|c| &c.id).collect::<Vec<_>>()
        );
    }

    // Regression: delete_agent used `?` on remove_all_for_connection with the same
    // locked-store failure path.
    #[test]
    fn delete_agent_succeeds_when_credential_store_is_locked() {
        let dir = tempfile::tempdir().unwrap();

        let setup =
            ConnectionManager::new_for_test(dir.path(), Arc::new(MockStore::new())).unwrap();
        setup
            .save_agent(make_agent("agent-1", "password", None, None))
            .unwrap();
        drop(setup);

        let manager =
            ConnectionManager::new_for_test(dir.path(), Arc::new(LockedCredentialStore)).unwrap();

        manager
            .delete_agent("agent-1")
            .expect("delete_agent must succeed even when credential store is locked");

        let all = manager.get_all().unwrap();
        assert!(
            all.agents.is_empty(),
            "agent must be gone from disk after delete; got: {:?}",
            all.agents.iter().map(|a| &a.id).collect::<Vec<_>>()
        );
    }

    // Regression: delete_connection_routed (external-file path) had the same `?` on
    // remove_all_for_connection.
    #[test]
    fn delete_connection_routed_external_succeeds_when_credential_store_is_locked() {
        let dir = tempfile::tempdir().unwrap();
        let ext_file = dir.path().join("ext.json");
        let ext_path = ext_file.to_str().unwrap();

        // Write an external connections file with one connection.
        save_external_file(
            ext_path,
            "Ext",
            vec![],
            vec![make_serial_conn("Serial")],
            &crate::credential::NullStore,
        )
        .unwrap();

        let manager =
            ConnectionManager::new_for_test(dir.path(), Arc::new(LockedCredentialStore)).unwrap();

        manager
            .delete_connection_routed("Serial", Some(ext_path))
            .expect("delete_connection_routed must succeed even when credential store is locked");

        // Verify the connection was removed from the external file.
        let main_folders = std::collections::HashSet::new();
        let source = try_load_external_file(
            ext_path,
            TEST_SCOPE,
            &main_folders,
            &crate::credential::NullStore,
            None,
        )
        .unwrap();
        assert!(
            source.connections.is_empty(),
            "connection must be gone from external file; got: {:?}",
            source.connections.iter().map(|c| &c.id).collect::<Vec<_>>()
        );
    }

    // After deleting a connection with a locked store, saving a new connection with the
    // same name must result in exactly one entry (not zero, not two).  This catches a
    // scenario where the deletion appeared to succeed but left a ghost on disk, so the
    // subsequent save hit the "update existing" branch and the new item was never
    // persisted as a fresh row.
    #[test]
    fn recreate_same_name_connection_after_delete_with_locked_store() {
        let dir = tempfile::tempdir().unwrap();

        let setup =
            ConnectionManager::new_for_test(dir.path(), Arc::new(MockStore::new())).unwrap();
        setup.save_connection(make_serial_conn("Serial")).unwrap();
        drop(setup);

        let manager =
            ConnectionManager::new_for_test(dir.path(), Arc::new(LockedCredentialStore)).unwrap();
        manager.delete_connection("Serial").unwrap();

        // Save a brand-new connection reusing the same name (same computed ID).
        manager
            .save_connection(make_local_conn("Serial"))
            .expect("save after delete must succeed");

        let all = manager.get_all().unwrap();
        assert_eq!(
            all.connections.len(),
            1,
            "exactly one connection must exist after delete + recreate; got: {:?}",
            all.connections.iter().map(|c| &c.id).collect::<Vec<_>>()
        );
        assert_eq!(
            all.connections[0].config.type_id, "local",
            "the recreated connection must be the new one (local), not the old serial"
        );
    }

    // Delete one connection out of several with a locked store — the siblings must
    // survive untouched.
    #[test]
    fn delete_connection_with_locked_store_preserves_siblings() {
        let dir = tempfile::tempdir().unwrap();

        let setup =
            ConnectionManager::new_for_test(dir.path(), Arc::new(MockStore::new())).unwrap();
        setup.save_connection(make_serial_conn("Serial")).unwrap();
        setup.save_connection(make_local_conn("Local")).unwrap();
        drop(setup);

        let manager =
            ConnectionManager::new_for_test(dir.path(), Arc::new(LockedCredentialStore)).unwrap();
        manager
            .delete_connection("Serial")
            .expect("delete must succeed with locked store");

        let all = manager.get_all().unwrap();
        let ids: Vec<&str> = all.connections.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(
            all.connections.len(),
            1,
            "only the deleted connection should be gone; remaining: {ids:?}"
        );
        assert_eq!(ids[0], "Local", "the surviving connection must be Local");
    }

    // Deleting a connection ID that does not exist must be a harmless no-op — even
    // when the credential store is locked.
    #[test]
    fn delete_nonexistent_connection_with_locked_store_is_harmless() {
        let dir = tempfile::tempdir().unwrap();

        let setup =
            ConnectionManager::new_for_test(dir.path(), Arc::new(MockStore::new())).unwrap();
        setup.save_connection(make_serial_conn("Serial")).unwrap();
        drop(setup);

        let manager =
            ConnectionManager::new_for_test(dir.path(), Arc::new(LockedCredentialStore)).unwrap();
        manager
            .delete_connection("does-not-exist")
            .expect("deleting a nonexistent connection must not error");

        let all = manager.get_all().unwrap();
        assert_eq!(
            all.connections.len(),
            1,
            "the existing connection must be unaffected by the phantom delete; got: {:?}",
            all.connections.iter().map(|c| &c.id).collect::<Vec<_>>()
        );
    }

    // Same recreate-after-delete scenario for agents: delete with a locked store, then
    // save a new agent with the same ID — must result in exactly one agent.
    #[test]
    fn recreate_same_id_agent_after_delete_with_locked_store() {
        let dir = tempfile::tempdir().unwrap();

        let setup =
            ConnectionManager::new_for_test(dir.path(), Arc::new(MockStore::new())).unwrap();
        setup
            .save_agent(make_agent("agent-1", "password", None, None))
            .unwrap();
        drop(setup);

        let manager =
            ConnectionManager::new_for_test(dir.path(), Arc::new(LockedCredentialStore)).unwrap();
        manager.delete_agent("agent-1").unwrap();

        let mut fresh = make_agent("agent-1", "key", None, None);
        fresh.name = "Recreated".to_string();
        manager
            .save_agent(fresh)
            .expect("save after delete must succeed");

        let all = manager.get_all().unwrap();
        assert_eq!(
            all.agents.len(),
            1,
            "exactly one agent must exist after delete + recreate; got: {:?}",
            all.agents.iter().map(|a| &a.id).collect::<Vec<_>>()
        );
        assert_eq!(
            all.agents[0].name, "Recreated",
            "the recreated agent must be the new one"
        );
    }

    // ── Legacy plugin type ids in external files + imports (#3343) ──

    /// A connection of `type_id` named `name` (id = name), optionally foldered.
    fn typed_conn(name: &str, type_id: &str, folder: Option<&str>) -> SavedConnection {
        SavedConnection {
            favorite: false,
            extra: Default::default(),
            icon: None,
            icon_color: None,
            icon_emoji: None,
            description: None,
            last_used_at: None,
            id: match folder {
                Some(f) => format!("{f}/{name}"),
                None => name.to_string(),
            },
            name: name.to_string(),
            config: ConnectionConfig {
                type_id: type_id.to_string(),
                settings: serde_json::json!({}),
            },
            folder_id: folder.map(str::to_string),
            terminal_options: None,
            source_file: None,
        }
    }

    fn type_of<'a>(conns: &'a [SavedConnection], name: &str) -> &'a str {
        conns
            .iter()
            .find(|c| c.name == name)
            .map(|c| c.config.type_id.as_str())
            .unwrap_or_else(|| panic!("connection {name} missing"))
    }

    #[test]
    fn external_file_legacy_plugin_type_ids_resolve_and_persist() {
        use crate::connection::plugin_type_ids::{legacy_resolver, write_backend_plugin_manifest};
        let dir = tempfile::tempdir().unwrap();
        write_backend_plugin_manifest(dir.path(), "beta", "k8s");
        let ext = dir.path().join("team.json");
        let ext_str = ext.to_str().unwrap();
        let folders = vec![ConnectionFolder {
            icon_color: None,
            icon_emoji: None,
            extra: Default::default(),
            id: "Ops".to_string(),
            name: "Ops".to_string(),
            parent_id: None,
            is_expanded: true,
        }];
        save_external_file(
            ext_str,
            "Team",
            folders,
            vec![
                typed_conn("Legacy", "k8s", None),
                typed_conn("Suffixed", "k8s-beta", Some("Ops")),
                typed_conn("Gone", "mqtt", None),
                typed_conn("Builtin", "local", None),
            ],
            &crate::credential::NullStore,
        )
        .unwrap();

        let resolver = legacy_resolver(dir.path());
        let main_folders: HashSet<&str> = ["Ops"].into_iter().collect();
        let source = try_load_external_file(
            ext_str,
            TEST_SCOPE,
            &main_folders,
            &crate::credential::NullStore,
            Some(&resolver),
        )
        .unwrap();
        assert_eq!(type_of(&source.connections, "Legacy"), "plugin:beta:k8s");
        assert_eq!(type_of(&source.connections, "Suffixed"), "plugin:beta:k8s");
        // Missing plugin: kept unchanged, never dropped.
        assert_eq!(type_of(&source.connections, "Gone"), "mqtt");
        assert_eq!(type_of(&source.connections, "Builtin"), "local");

        // Persisted: a plain re-read (no resolver) sees the namespaced ids, and
        // the foldered connection survived the rewrite.
        let reread = try_load_external_file(
            ext_str,
            TEST_SCOPE,
            &main_folders,
            &crate::credential::NullStore,
            None,
        )
        .unwrap();
        assert_eq!(reread.connections.len(), 4);
        assert_eq!(type_of(&reread.connections, "Legacy"), "plugin:beta:k8s");
        assert_eq!(type_of(&reread.connections, "Suffixed"), "plugin:beta:k8s");
        let suffixed = reread
            .connections
            .iter()
            .find(|c| c.name == "Suffixed")
            .unwrap();
        assert_eq!(suffixed.folder_id.as_deref(), Some("Ops"));
    }

    #[test]
    fn external_file_without_legacy_ids_is_not_rewritten() {
        use crate::connection::plugin_type_ids::{legacy_resolver, write_backend_plugin_manifest};
        let dir = tempfile::tempdir().unwrap();
        write_backend_plugin_manifest(dir.path(), "beta", "k8s");
        let ext = dir.path().join("clean.json");
        let ext_str = ext.to_str().unwrap();
        save_external_file(
            ext_str,
            "Clean",
            vec![],
            vec![typed_conn("Current", "plugin:beta:k8s", None)],
            &crate::credential::NullStore,
        )
        .unwrap();
        let before = std::fs::read_to_string(&ext).unwrap();
        let resolver = legacy_resolver(dir.path());
        let source = try_load_external_file(
            ext_str,
            TEST_SCOPE,
            &HashSet::new(),
            &crate::credential::NullStore,
            Some(&resolver),
        )
        .unwrap();
        assert_eq!(type_of(&source.connections, "Current"), "plugin:beta:k8s");
        assert_eq!(std::fs::read_to_string(&ext).unwrap(), before);
    }

    #[test]
    fn external_password_strip_keeps_foldered_connections() {
        // The plaintext-password rewrite used to rebuild the tree without the
        // file's folders, silently dropping every foldered connection.
        let dir = tempfile::tempdir().unwrap();
        let ext = dir.path().join("pw.json");
        let ext_str = ext.to_str().unwrap();
        let data = serde_json::json!({
            "version": "2",
            "children": [
                {"type": "folder", "name": "Ops", "isExpanded": true, "children": [
                    {"type": "connection", "name": "Box",
                     "config": {"type": "ssh", "config": {
                        "host": "h", "username": "u", "authMethod": "password",
                        "password": "secret"}}}
                ]}
            ]
        });
        std::fs::write(&ext, data.to_string()).unwrap();
        try_load_external_file(
            ext_str,
            TEST_SCOPE,
            &HashSet::new(),
            &crate::credential::NullStore,
            None,
        )
        .unwrap();
        let on_disk = std::fs::read_to_string(&ext).unwrap();
        assert!(!on_disk.contains("secret"), "password must be stripped");
        let reread = try_load_external_file(
            ext_str,
            TEST_SCOPE,
            &HashSet::new(),
            &crate::credential::NullStore,
            None,
        )
        .unwrap();
        assert_eq!(
            reread.connections.len(),
            1,
            "foldered connection must survive"
        );
    }

    /// #7319: merely loading a team-shared external file rewrites it (the
    /// plaintext-password strip). That rewrite must keep the file shared
    /// (its mode) and must write through a symlink instead of replacing it.
    #[cfg(unix)]
    #[test]
    fn external_password_strip_keeps_the_files_mode_and_symlink() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let shared = tempfile::tempdir().unwrap();
        let real = shared.path().join("team.json");
        let data = serde_json::json!({
            "version": "2",
            "children": [
                {"type": "connection", "name": "Box",
                 "config": {"type": "ssh", "config": {
                    "host": "h", "username": "u", "authMethod": "password",
                    "password": "secret"}}}
            ]
        });
        std::fs::write(&real, data.to_string()).unwrap();
        std::fs::set_permissions(&real, std::fs::Permissions::from_mode(0o664)).unwrap();
        let link = dir.path().join("team.json");
        std::os::unix::fs::symlink(&real, &link).unwrap();

        try_load_external_file(
            link.to_str().unwrap(),
            TEST_SCOPE,
            &HashSet::new(),
            &crate::credential::NullStore,
            None,
        )
        .unwrap();

        let on_disk = std::fs::read_to_string(&real).unwrap();
        assert!(
            !on_disk.contains("secret"),
            "the strip must reach the real file"
        );
        assert_eq!(
            std::fs::metadata(&real).unwrap().permissions().mode() & 0o7777,
            0o664,
            "a shared file must stay shared"
        );
        assert!(
            std::fs::symlink_metadata(&link)
                .unwrap()
                .file_type()
                .is_symlink(),
            "the link must stay a link"
        );
    }

    #[test]
    fn load_external_sources_resolves_legacy_plugin_type_ids() {
        use crate::connection::plugin_type_ids::write_backend_plugin_manifest;
        let dir = tempfile::tempdir().unwrap();
        write_backend_plugin_manifest(dir.path(), "beta", "k8s");
        let ext = dir.path().join("team.json");
        let ext_str = ext.to_str().unwrap().to_string();
        save_external_file(
            &ext_str,
            "Team",
            vec![],
            vec![typed_conn("Legacy", "k8s", None)],
            &crate::credential::NullStore,
        )
        .unwrap();
        let manager =
            ConnectionManager::new_for_test(dir.path(), Arc::new(crate::credential::NullStore))
                .unwrap();
        let mut settings = manager.get_settings();
        settings.external_connection_files = vec![super::super::settings::ExternalFileConfig {
            path: ext_str,
            enabled: true,
        }];
        manager.save_settings(settings).unwrap();

        let sources = manager.load_external_sources();
        assert_eq!(sources.len(), 1);
        assert_eq!(
            type_of(&sources[0].connections, "Legacy"),
            "plugin:beta:k8s"
        );
    }

    const LEGACY_IMPORT: &str = r#"{
        "version": "2",
        "children": [
            {"type": "connection", "name": "Legacy",
             "config": {"type": "k8s", "config": {}}},
            {"type": "connection", "name": "Gone",
             "config": {"type": "mqtt", "config": {}}},
            {"type": "connection", "name": "Builtin",
             "config": {"type": "local", "config": {"shell": "bash"}}}
        ],
        "agents": []
    }"#;

    #[test]
    fn import_encrypted_json_resolves_legacy_plugin_type_ids() {
        use crate::connection::plugin_type_ids::write_backend_plugin_manifest;
        let dir = tempfile::tempdir().unwrap();
        write_backend_plugin_manifest(dir.path(), "beta", "k8s");
        let manager =
            ConnectionManager::new_for_test(dir.path(), Arc::new(crate::credential::NullStore))
                .unwrap();
        let result = manager.import_encrypted_json(LEGACY_IMPORT, None).unwrap();
        assert_eq!(result.connections_imported, 3);
        let all = manager.get_all().unwrap();
        assert_eq!(type_of(&all.connections, "Legacy"), "plugin:beta:k8s");
        assert_eq!(type_of(&all.connections, "Gone"), "mqtt");
    }
}

#[path = "manager_credential_scope.rs"]
mod credential_scopes;

#[path = "manager_hop_secrets.rs"]
mod hop_secrets;

#[path = "manager_duplicate.rs"]
mod duplicate;

#[path = "manager_save_flag.rs"]
mod save_flag;
use save_flag::forget_unticked_secret;

#[path = "manager_agent_save_flag.rs"]
mod agent_save_flag;
use agent_save_flag::forget_unticked_agent_secret;

#[cfg(test)]
#[path = "manager_save_flag_tests.rs"]
mod save_flag_tests;

#[cfg(test)]
#[path = "manager_agent_save_flag_tests.rs"]
mod agent_save_flag_tests;
pub use duplicate::DuplicatedConnection;

#[cfg(test)]
#[path = "manager_credential_scope_tests.rs"]
mod credential_scope_tests;

#[cfg(test)]
#[path = "manager_id_change_tests.rs"]
mod id_change_tests;

#[cfg(test)]
#[path = "manager_move_credential_tests.rs"]
mod move_credential_tests;

#[cfg(test)]
#[path = "manager_reference_tests.rs"]
mod reference_tests;

#[cfg(test)]
#[path = "manager_edit_move_tests.rs"]
mod edit_move_tests;

#[cfg(test)]
#[path = "manager_jump_host_scope_tests.rs"]
mod jump_host_scope_tests;

#[cfg(test)]
#[path = "manager_graphical_password_tests.rs"]
mod graphical_password_tests;

#[cfg(all(test, feature = "ftp"))]
#[path = "manager_ftp_password_tests.rs"]
mod ftp_password_tests;

#[cfg(test)]
#[path = "manager_unknown_fields_tests.rs"]
mod unknown_fields_tests;

#[cfg(test)]
#[path = "manager_secret_fields_tests.rs"]
mod secret_fields_tests;

#[cfg(test)]
#[path = "manager_agent_install_path_tests.rs"]
mod agent_install_path_tests;

#[cfg(test)]
#[path = "manager_last_used_tests.rs"]
mod last_used_tests;

#[cfg(test)]
#[path = "manager_folder_move_tests.rs"]
mod folder_move_tests;

#[cfg(test)]
#[path = "manager_favorite_tests.rs"]
mod favorite_tests;

#[cfg(test)]
#[path = "manager_export_pick_tests.rs"]
mod export_pick_tests;
