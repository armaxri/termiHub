use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime, State};
use tracing::{debug, info};
use zeroize::Zeroizing;

use crate::connection::config::{
    ConnectionFolder, ImportPreview, SavedConnection, SavedRemoteAgent,
};
use crate::connection::manager::{ConnectionManager, DuplicatedConnection, SettingsUpdateError};
use crate::connection::recovery::RecoveryWarning;
use crate::connection::settings::AppSettings;
use crate::credential::crypto::DecryptError;
use crate::credential::named::{transfer, NamedCredentialRegistry};
use crate::credential::{vault, CredentialManager, StorageMode};
use crate::files::bookmarks_manager::FileBookmarkManager;
use crate::utils::errors::TerminalError;

/// Map a connection-config backend failure — persistence, import/export, or
/// folder/agent CRUD (all `anyhow::Result`) — into a typed [`TerminalError`]
/// carrying the structured IPC error envelope.
/// The exact `Display` text the command previously surfaced as a raw
/// `String` is preserved verbatim as the payload (the same top-level
/// `e.to_string()` these commands returned before). These are generic
/// backend-operation failures with no more specific existing variant, so they
/// map to [`TerminalError::InternalError`]; only the typed variant's classifying
/// prefix is added, matching every other retyped command and the #3168 envelope.
fn config_error(e: impl std::fmt::Display) -> TerminalError {
    TerminalError::InternalError(e.to_string())
}

/// A projection region a `ConnectionManager` mutation is re-folded into.
///
/// Every connection-config command that changes (or reloads) what the
/// [`ConnectionManager`] holds names the regions it feeds here, and the fold
/// runs through [`commit`] — the single choke point (#3762). No
/// command calls a `fold_*_from_manager` directly, so a new mutation cannot
/// persist without also re-folding its authoritative region.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Fold {
    /// The authoritative `connections` region (#2389/#2394/#2401): the unified
    /// main + external-file tree.
    Connections,
    /// The authoritative `agents` region's list-membership (#2403).
    Agents,
    /// The authoritative `settings` region (#2386).
    Settings,
}

impl Fold {
    /// Reflect the manager's current state for this region into its store and
    /// publish the region diff.
    fn apply<R: Runtime>(self, app: &AppHandle<R>) {
        match self {
            Fold::Connections => {
                crate::connections_projection::projection::fold_connections_from_manager(app)
            }
            Fold::Agents => crate::agents_projection::projection::fold_agents_from_manager(app),
            Fold::Settings => {
                crate::settings_projection::projection::fold_settings_from_manager(app)
            }
        }
    }
}

/// Serialises every [`commit`]: one mutation and its folds run to completion
/// before the next mutation starts (#2831).
///
/// A fold reads the manager's disk view, replaces the store with it, and
/// publishes the diff. Without this lock two concurrent commands can
/// interleave so that the slower fold publishes a view read *before* the other
/// command's write — leaving the region behind disk until the next fold. Held
/// across the write and its folds, it makes every published region equal to
/// what is on disk at that moment, in write order.
static COMMIT_LOCK: Mutex<()> = Mutex::new(());

/// The single choke point every `ConnectionManager` mutation command goes
/// through (#3762), and the **only** writer of the regions it folds
/// (#2831).
///
/// Runs `op` — the persisted mutation plus any same-step side effect that must
/// precede the fold (e.g. pruning a deleted connection's bookmarks) — then
/// folds each region in `folds`, in the order given, **whatever the outcome**.
/// The disk is the truth the fold reflects: a mutation that fails without
/// touching disk re-folds to an unchanged view and the projector publishes no
/// diff, while one that fails *after* a partial write (a later step of the
/// same operation erroring) republishes exactly what reached disk. Either way
/// the region equals disk when the command returns — there is no client-side
/// compensating write and no window where a rejected mutation leaves the
/// region ahead of disk.
///
/// The op and its folds run under [`COMMIT_LOCK`], so a command's region
/// publish is atomic with its disk write with respect to every other command.
pub(crate) fn commit<R: Runtime, T, E>(
    app: &AppHandle<R>,
    folds: &[Fold],
    op: impl FnOnce() -> Result<T, E>,
) -> Result<T, E> {
    let _serial = COMMIT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let result = op();
    for fold in folds {
        fold.apply(app);
    }
    result
}

/// [`commit`] for a command that can change a connection id — a rename or move
/// of a connection or of a folder above it, or a delete that moves a folder's
/// content up (#7337).
///
/// Such a change makes the manager re-point the broadcast groups and
/// shell-integration entries in the settings (`follow_references`, #3596), so
/// the settings document on disk changes inside a command that names only
/// [`Fold::Connections`]. Left at that, the `settings` region kept the old ids
/// until some later settings fold, and a frontend whole-document save built on
/// that view wrote the old ids back to disk.
///
/// This folds [`Fold::Connections`] whatever the outcome, like [`commit`], and
/// [`Fold::Settings`] when `op` wrote the settings. It folds the settings only
/// then: a fold replaces the region with the persisted document, which would
/// take a Settings-panel edit that is shown but not saved yet (an optimistic
/// `settings.patch`) off the screen on every folder toggle.
///
/// The check is exact: every settings writer that folds runs under
/// [`COMMIT_LOCK`], so a revision that moved during `op` moved because of it.
pub(crate) fn commit_id_change<R: Runtime, T, E>(
    app: &AppHandle<R>,
    manager: &ConnectionManager,
    op: impl FnOnce() -> Result<T, E>,
) -> Result<T, E> {
    let _serial = COMMIT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let before = manager.settings_revision();
    let result = op();
    Fold::Connections.apply(app);
    if manager.settings_revision() != before {
        Fold::Settings.apply(app);
    }
    result
}

/// Change the settings from a backend code path — one field or two, not the
/// whole document — and reflect the result into the `settings` region (#7320).
///
/// Backend writers used to `get_settings()`, edit, and `save_settings()` with
/// no lock across the two and no fold afterwards. The region then never
/// learned of the field, the frontend's next whole-document save was built on
/// a view without it, and the field was gone from disk again: accept "provide
/// an X server automatically", change any other setting, and the consent was
/// undone.
///
/// This runs [`ConnectionManager::update_settings`] (the atomic
/// read-modify-write) under the commit lock and always folds, like every
/// other mutation ([`commit`]). When the connection manager is not managed
/// (a headless test app) the update is not run and `None` is returned.
pub(crate) fn update_settings_and_fold<R: Runtime, T, E>(
    app: &AppHandle<R>,
    update: impl FnOnce(&mut AppSettings) -> Result<T, E>,
) -> Option<Result<T, SettingsUpdateError<E>>> {
    let manager = app.try_state::<ConnectionManager>()?;
    Some(commit(app, &[Fold::Settings], || {
        manager.update_settings(update)
    }))
}

/// Response containing all connections (unified), folders, and agents.
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct ConnectionData {
    pub connections: Vec<SavedConnection>,
    pub folders: Vec<ConnectionFolder>,
    pub agents: Vec<SavedRemoteAgent>,
    /// Errors from loading external files (file_path -> error message).
    pub external_errors: Vec<ExternalFileError>,
}

/// An error encountered when loading an external connection file.
///
/// The TypeScript DTO is generated from this struct via ts-rs.
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct ExternalFileError {
    pub file_path: String,
    pub error: String,
}

/// Load all saved connections, folders, and agents (unified view).
#[tauri::command]
pub fn load_connections_and_folders<R: Runtime>(
    app: AppHandle<R>,
    manager: State<'_, ConnectionManager>,
) -> Result<ConnectionData, TerminalError> {
    info!("Loading connections and folders");
    // The unified main + external view (the same one reflected into the
    // `ConnectionsStore` server-side, #2394), so the command and the projection
    // region cannot drift.
    //
    // A reload re-folds both regions, agents first: the `agents` region tracks the
    // persisted list on a reload, not only the client seed (#2403), and a focus /
    // external reload (`reloadConnectionsFromBackend`) refreshes every
    // `connections` region reader — the frontend holds no connections slice to
    // re-seed (#2401).
    let view = commit(&app, &[Fold::Agents, Fold::Connections], || {
        manager.load_unified_view().map_err(config_error)
    })?;

    Ok(ConnectionData {
        connections: view.connections,
        folders: view.folders,
        agents: view.agents,
        external_errors: view
            .external_errors
            .into_iter()
            .map(|(file_path, error)| ExternalFileError { file_path, error })
            .collect(),
    })
}

/// Save (add or update) a connection, routing to the correct file based on
/// `sourceFile`. Returns the connection's **persisted** id (recomputed from
/// folder + name), so the frontend can reconcile its optimistic `conn-<ts>` id.
#[tauri::command]
pub fn save_connection<R: Runtime>(
    connection: SavedConnection,
    app: AppHandle<R>,
    manager: State<'_, ConnectionManager>,
) -> Result<String, TerminalError> {
    debug!(id = %connection.id, name = %connection.name, "Saving connection");
    // The fold reflects the persisted tree — main store *and* the external-file
    // overlay (#2389/#2394) — so a save routed to an external file (`sourceFile`
    // set) updates the region via that overlay.
    // The saved id is echoed in the region's `savedAs` map by the same fold that
    // publishes the saved row, so the client can replace its optimistic preview
    // whichever of the diff and this reply reaches it first (#3961).
    let arrived_as = connection.id.clone();
    commit_id_change(&app, &manager, || {
        let persisted = manager
            .save_connection_routed(connection)
            .map_err(config_error)?;
        crate::connections_projection::projection::record_saved_as(&app, &arrived_as, &persisted);
        Ok(persisted)
    })
}

/// Duplicate saved connection `original_id` (in `original_source`, `None` =
/// main store) as `connection` (#6841): the copy is placed directly after the
/// original when it shares its folder, and the original's stored secrets are
/// copied to it inside the backend. Returns the copy's persisted id and
/// whether the secrets were copied.
#[tauri::command]
pub fn duplicate_connection<R: Runtime>(
    connection: SavedConnection,
    original_id: String,
    original_source: Option<String>,
    app: AppHandle<R>,
    manager: State<'_, ConnectionManager>,
) -> Result<DuplicatedConnection, TerminalError> {
    debug!(original_id = %original_id, name = %connection.name, "Duplicating connection");
    let arrived_as = connection.id.clone();
    commit(&app, &[Fold::Connections], || {
        let duplicated = manager
            .duplicate_connection(connection, &original_id, original_source.as_deref())
            .map_err(config_error)?;
        crate::connections_projection::projection::record_saved_as(
            &app,
            &arrived_as,
            &duplicated.id,
        );
        Ok(duplicated)
    })
}

/// Delete a connection by ID, optionally from an external file.
#[tauri::command]
pub fn delete_connection<R: Runtime>(
    id: String,
    source_file: Option<String>,
    app: AppHandle<R>,
    manager: State<'_, ConnectionManager>,
) -> Result<(), TerminalError> {
    info!(id, ?source_file, "Deleting connection");
    commit(&app, &[Fold::Connections], || {
        manager
            .delete_connection_routed(&id, source_file.as_deref())
            .map_err(config_error)?;
        // Drop the connection's file-browser bookmarks (#3562) here, next to the
        // delete, so every window's delete prunes them. Only after the delete is
        // durable, so a rejected delete never loses bookmarks.
        if let Some(bookmarks) = app.try_state::<FileBookmarkManager>() {
            bookmarks.prune_deleted_connection(&id);
        }
        Ok(())
    })
}

/// Move a connection between storage files (main <-> external).
#[tauri::command]
pub fn move_connection_to_file<R: Runtime>(
    connection_id: String,
    current_source: Option<String>,
    target_source: Option<String>,
    app: AppHandle<R>,
    manager: State<'_, ConnectionManager>,
) -> Result<SavedConnection, TerminalError> {
    info!(
        connection_id,
        ?current_source,
        ?target_source,
        "Moving connection to file"
    );
    // The fold reflects both the main store and the external-file overlay
    // (#2394), so a move into/out of the main store *and* an external↔external
    // move (the `sourceFile` changes) are reflected in the region.
    commit_id_change(&app, &manager, || {
        manager
            .move_connection_to_file(&connection_id, current_source.as_deref(), target_source)
            .map_err(config_error)
    })
}

/// Save an edited connection whose storage file changed: the edit is written
/// to the target file (`connection.sourceFile`) and the connection is removed
/// from `currentSource` in one step, so it ends up there exactly once (#3590).
/// Returns the connection as written to the target.
#[tauri::command]
pub fn save_connection_to_file<R: Runtime>(
    connection: SavedConnection,
    current_source: Option<String>,
    app: AppHandle<R>,
    manager: State<'_, ConnectionManager>,
) -> Result<SavedConnection, TerminalError> {
    info!(
        id = %connection.id,
        ?current_source,
        target_source = ?connection.source_file,
        "Saving connection to file"
    );
    commit_id_change(&app, &manager, || {
        manager
            .save_connection_to_file(connection, current_source.as_deref())
            .map_err(config_error)
    })
}

/// Save (add or update) a folder.
#[tauri::command]
pub fn save_folder<R: Runtime>(
    folder: ConnectionFolder,
    app: AppHandle<R>,
    manager: State<'_, ConnectionManager>,
) -> Result<(), TerminalError> {
    // Covers `addFolder` and the `toggleFolder`-persist edge (the frontend
    // persists a folder's `isExpanded` flip via `save_folder`).
    commit_id_change(&app, &manager, || {
        manager.save_folder(folder).map_err(config_error)
    })
}

/// Move a folder under `parent_id` (`None` = the top level) to `index` among
/// its new siblings (`None` = last) (#6839). Returns the folder's id after the
/// move; its descendants' ids follow, as on a rename. A move into the folder
/// itself, into one of its subfolders, or onto a sibling's name is refused.
#[tauri::command]
pub fn move_folder<R: Runtime>(
    folder_id: String,
    parent_id: Option<String>,
    index: Option<usize>,
    app: AppHandle<R>,
    manager: State<'_, ConnectionManager>,
) -> Result<String, TerminalError> {
    commit_id_change(&app, &manager, || {
        manager
            .move_folder(&folder_id, parent_id.as_deref(), index)
            .map_err(config_error)
    })
}

/// Delete a folder by ID.
#[tauri::command]
pub fn delete_folder<R: Runtime>(
    id: String,
    app: AppHandle<R>,
    manager: State<'_, ConnectionManager>,
) -> Result<(), TerminalError> {
    commit_id_change(&app, &manager, || {
        manager.delete_folder(&id).map_err(config_error)
    })
}

/// Get the current application settings.
///
/// If `serial_port_scan_prefixes` has never been saved the field is `None` in
/// storage. We expand it to the full built-in default list before returning so
/// the frontend always receives a concrete, editable list.
#[tauri::command]
pub fn get_settings(manager: State<'_, ConnectionManager>) -> Result<AppSettings, TerminalError> {
    Ok(manager.get_settings_resolved())
}

/// Update and persist application settings.
#[tauri::command]
pub fn save_settings<R: Runtime>(
    mut settings: AppSettings,
    app: AppHandle<R>,
    manager: State<'_, ConnectionManager>,
) -> Result<(), TerminalError> {
    // The storage mode and choice are owned by the credential commands (#5187).
    settings.keep_credential_storage_keys(&manager.get_settings());
    // The fold reflects the persisted `AppSettings` document into the
    // authoritative `settings` region (#2386). (`AppHandle` is Tauri-injected —
    // no JS invoke change.)
    // Keep a copy for the live consumers that react to a saved setting.
    let applied = settings.clone();
    commit(&app, &[Fold::Settings], || {
        manager.save_settings(settings).map_err(|e| {
            // The toast shows only the outer context ("Failed to persist
            // settings"); log the whole chain, down to the OS error (#6353).
            tracing::warn!("Saving settings failed: {e:#}");
            config_error(e)
        })
    })?;
    // "Stop X Server When Idle" takes effect immediately (#4326).
    crate::terminal::xserver::apply_settings(&app, &applied);
    Ok(())
}

/// Reload external connection files and return flattened connections.
#[tauri::command]
pub fn reload_external_connections<R: Runtime>(
    app: AppHandle<R>,
    manager: State<'_, ConnectionManager>,
) -> Result<Vec<SavedConnection>, TerminalError> {
    // The external overlay just changed on disk / in the enabled set — the fold
    // reflects the unified main + external tree into the `connections` region so
    // it stays in sync with the frontend's `reloadExternalConnections` (#2394).
    commit(&app, &[Fold::Connections], || {
        let sources = manager.load_external_sources();
        let mut connections = Vec::new();
        for source in sources {
            connections.extend(source.connections);
        }
        Ok(connections)
    })
}

/// Save (add or update) a remote agent definition.
#[tauri::command]
pub fn save_remote_agent<R: Runtime>(
    agent: SavedRemoteAgent,
    app: AppHandle<R>,
    manager: State<'_, ConnectionManager>,
) -> Result<(), TerminalError> {
    // The fold reflects the persisted agent list-membership into the `agents`
    // region, so a newly-added agent's identity enters it without a client
    // `agent.add` (#2403).
    commit(&app, &[Fold::Agents], || {
        manager.save_agent(agent).map_err(config_error)
    })
}

/// Store the path a deploy/setup reported as the agent's `agentPath`, so the
/// next connect launches the binary that was just installed (#5522).
///
/// Persisted here in the backend, through the same `commit` + agents fold as
/// [`save_remote_agent`], rather than by the dialog that started the deploy:
/// the region then carries the new path to every window, and a dialog that
/// closed (or a window that reloaded) mid-deploy cannot lose it. See
/// [`ConnectionManager::record_agent_install_path`] for when the stored path
/// is replaced. Best-effort: a failure is logged and the deploy result stands.
pub(crate) fn record_installed_agent_path<R: Runtime>(
    app: &AppHandle<R>,
    agent_id: &str,
    installed_path: &str,
) {
    record_agent_path(app, agent_id, installed_path, |manager| {
        manager.record_agent_install_path(agent_id, installed_path)
    });
}

/// Store the install path the user chose in the POSIX setup wizard as the
/// agent's `agentPath` (#5532), through the same `commit` + agents fold as
/// [`record_installed_agent_path`]. See
/// [`ConnectionManager::record_agent_setup_path`] for when it is stored.
pub(crate) fn record_setup_agent_path<R: Runtime>(
    app: &AppHandle<R>,
    agent_id: &str,
    remote_path: &str,
) {
    record_agent_path(app, agent_id, remote_path, |manager| {
        manager.record_agent_setup_path(agent_id, remote_path)
    });
}

/// Mark the agent as running an unverified agent binary, or clear the mark,
/// after an install (#7776), through the same `commit` + agents fold as
/// [`record_installed_agent_path`], so every window's agent row shows it.
/// Best-effort: a failure is logged only.
pub(crate) fn record_agent_install_trust<R: Runtime>(
    app: &AppHandle<R>,
    agent_id: &str,
    unverified: bool,
) {
    let Some(manager) = app.try_state::<ConnectionManager>() else {
        return;
    };
    let result = commit(app, &[Fold::Agents], || {
        manager.record_agent_unverified_install(agent_id, unverified)
    });
    match result {
        Ok(changed) => debug!(
            agent_id,
            unverified, changed, "Recorded the agent's verification"
        ),
        Err(e) => tracing::warn!(agent_id, "Could not store the agent's verification: {e:#}"),
    }
}

/// Record the root service an earlier setup left on the agent's host, with the
/// root `command` that removes it, or clear it with `None` (#7858), through
/// the same `commit` + agents fold as [`record_agent_install_trust`], so every
/// window's agent row shows or drops its warning strip. Best-effort: a failure
/// is logged only.
pub(crate) fn record_agent_legacy_service<R: Runtime>(
    app: &AppHandle<R>,
    agent_id: &str,
    command: Option<String>,
) {
    let Some(manager) = app.try_state::<ConnectionManager>() else {
        return;
    };
    let present = command.is_some();
    let result = commit(app, &[Fold::Agents], || {
        manager.record_agent_legacy_service(agent_id, command)
    });
    match result {
        Ok(changed) => debug!(
            agent_id,
            present, changed, "Recorded the agent's leftover root service"
        ),
        Err(e) => tracing::warn!(
            agent_id,
            "Could not store the agent's leftover root service: {e:#}"
        ),
    }
}

/// Run `record` against the managed [`ConnectionManager`] under the agents
/// fold and log the outcome. Best-effort: a failure is logged only.
fn record_agent_path<R: Runtime>(
    app: &AppHandle<R>,
    agent_id: &str,
    path: &str,
    record: impl FnOnce(&ConnectionManager) -> anyhow::Result<bool>,
) {
    let Some(manager) = app.try_state::<ConnectionManager>() else {
        return;
    };
    let result = commit(app, &[Fold::Agents], || record(&manager));
    match result {
        Ok(true) => info!(agent_id, path, "Stored the agent install path"),
        Ok(false) => debug!(agent_id, path, "Kept the stored agent path"),
        Err(e) => tracing::warn!(agent_id, "Could not store the agent install path: {e:#}"),
    }
}

/// Stamp now as the last successful connect of the saved connection
/// `connection_id` (#5940), through the same `commit` + connections fold as
/// [`save_connection`], so every window's `connections` region carries the new
/// time and the empty window re-ranks its "Recent connections".
///
/// Called by the backend once a session for the connection is open — the
/// connect command, the reconnect redrive, a persistent session and a remote
/// desktop connect — never by the frontend, so no stale copy can write it. An
/// empty id (an ad-hoc session) does nothing. Best-effort: a failure is logged
/// and the session stands.
pub(crate) fn record_connection_used<R: Runtime>(app: &AppHandle<R>, connection_id: &str) {
    if connection_id.is_empty() {
        return;
    }
    let Some(manager) = app.try_state::<ConnectionManager>() else {
        return;
    };
    let now = chrono::Utc::now().timestamp_millis().max(0) as u64;
    let result = commit(app, &[Fold::Connections], || {
        manager.record_connection_used(connection_id, now)
    });
    match result {
        Ok(true) => debug!(connection_id, "Stamped the connection's last-used time"),
        Ok(false) => debug!(connection_id, "No main-store connection to stamp"),
        Err(e) => tracing::warn!(connection_id, "Could not store the last-used time: {e:#}"),
    }
}

/// Delete a remote agent definition by ID.
#[tauri::command]
pub fn delete_remote_agent<R: Runtime>(
    id: String,
    app: AppHandle<R>,
    manager: State<'_, ConnectionManager>,
) -> Result<(), TerminalError> {
    commit(&app, &[Fold::Agents], || {
        manager.delete_agent(&id).map_err(config_error)?;
        // Deleting an agent is a terminal point for its retained reattach secret
        // (#3661). The frontend only disconnects an agent it still sees as
        // connected, so a *reaped* agent's retained config would otherwise linger.
        if let Some(agents) =
            app.try_state::<Arc<dyn crate::terminal::agent_manager::AgentRpcClient>>()
        {
            agents.clear_retained_agent_config(&id);
        }
        // Drop the bookmarks of the agent's sessions, every session type (#3562).
        if let Some(bookmarks) = app.try_state::<FileBookmarkManager>() {
            bookmarks.prune_deleted_agent(&id);
        }
        Ok(())
    })
}

/// Reorder remote agents by providing a list of agent IDs in the desired order.
#[tauri::command]
pub fn reorder_remote_agents<R: Runtime>(
    agent_ids: Vec<String>,
    app: AppHandle<R>,
    manager: State<'_, ConnectionManager>,
) -> Result<(), TerminalError> {
    commit(&app, &[Fold::Agents], || {
        manager.reorder_agents(&agent_ids).map_err(config_error)
    })
}

/// Reorder saved connections by providing connection IDs in the desired order.
///
/// Backs the connection-tree drag-reorder (#2594): the frontend sends the full
/// desired order of connection ids; the manager persists the new array order and
/// the fold reflects it into the authoritative `connections` region.
#[tauri::command]
pub fn reorder_connections<R: Runtime>(
    connection_ids: Vec<String>,
    app: AppHandle<R>,
    manager: State<'_, ConnectionManager>,
) -> Result<(), TerminalError> {
    commit(&app, &[Fold::Connections], || {
        manager
            .reorder_connections(&connection_ids)
            .map_err(config_error)
    })
}

/// Put the Favorites group in the given order of its row keys, the user's
/// order (#7977), and reflect it into the `settings` region.
#[tauri::command]
pub fn reorder_favorites<R: Runtime>(
    keys: Vec<String>,
    app: AppHandle<R>,
    manager: State<'_, ConnectionManager>,
) -> Result<(), TerminalError> {
    commit(&app, &[Fold::Settings], || {
        manager
            .update_settings(|settings| {
                Ok::<_, std::convert::Infallible>(
                    crate::connection::favorites_order::apply_favorites_order(settings, &keys),
                )
            })
            .map(|_| ())
            .map_err(config_error)
    })
}

/// Gate a connection export that carries credentials with the same
/// re-authentication rule as the credential-vault export and the backup's
/// credentials section ([`vault::authorize_export`]):
///
/// - master password: the store must be unlocked and `master_password` must
///   verify against it (#3598), so an unattended unlocked session cannot walk
///   off with every secret;
/// - OS keychain: the OS must verify the user first (fail closed, #3433) —
///   `master_password` is ignored;
/// - `none`: there is no credential store to read secrets from, so the export
///   is not gated.
///
/// An export without an export password carries no secret and is never gated.
///
/// The export passphrase itself follows the backup's rules (#8646), checked
/// first so a refused passphrase never prompts for OS verification: at least
/// [`vault::MIN_EXPORT_PASSPHRASE_LEN`] characters, and different from the
/// master password.
fn authorize_credential_export(
    credentials: &CredentialManager,
    export_password: Option<&str>,
    master_password: Option<&str>,
) -> Result<(), vault::VaultError> {
    let Some(export_password) = export_password else {
        return Ok(());
    };
    vault::validate_export_passphrase(export_password, master_password)?;
    if credentials.get_mode() == StorageMode::None {
        return Ok(());
    }
    vault::authorize_export(credentials, master_password)
}

/// Export connections with optional encrypted credentials.
///
/// If `export_password` is provided, credentials from the store are
/// encrypted and included in the export. If `connection_ids` is provided,
/// only those connections are exported.
///
/// Shared named credentials the exported connections / agents reference are
/// carried too (#3564): their name and kind always, their secrets only with
/// an export password (sealed like the per-connection ones). An export with
/// credentials first re-authenticates exactly like the credential-vault
/// export: `master_password` must verify in master-password mode (#3598), the
/// OS must verify the user in OS-keychain mode (#3433). The export password
/// must meet the backup passphrase's rules (#8646): at least 12 characters and
/// not the master password. A refused passphrase or re-authentication returns
/// an error and exports nothing.
///
/// This is async because Argon2id key derivation is CPU-intensive and OS
/// verification waits for the user.
#[tauri::command]
pub async fn export_connections_encrypted(
    export_password: Option<String>,
    connection_ids: Option<Vec<String>>,
    master_password: Option<String>,
    manager: State<'_, ConnectionManager>,
    credentials: State<'_, Arc<CredentialManager>>,
    registry: State<'_, Arc<NamedCredentialRegistry>>,
) -> Result<String, TerminalError> {
    let export_password = export_password.map(Zeroizing::new);
    let master_password = master_password.map(Zeroizing::new);
    let password = export_password.as_deref().map(String::as_str);
    info!("Exporting connections (encrypted={})", password.is_some());
    authorize_credential_export(
        &credentials,
        password,
        master_password.as_deref().map(String::as_str),
    )
    .map_err(config_error)?;
    let json = manager
        .export_encrypted_json(password, connection_ids.as_deref())
        .map_err(config_error)?;
    transfer::add_to_export(&json, password, &registry, &**credentials).map_err(config_error)
}

/// Preview the contents of an import file without performing the import.
#[tauri::command]
pub fn preview_import(
    json: String,
    manager: State<'_, ConnectionManager>,
) -> Result<ImportPreview, TerminalError> {
    let preview = manager.preview_import(&json).map_err(config_error)?;
    Ok(with_sealed_secrets(preview, &json))
}

/// Sealed shared-credential secrets (#3564) need the password as well.
fn with_sealed_secrets(mut preview: ImportPreview, json: &str) -> ImportPreview {
    preview.has_encrypted_credentials |= transfer::has_sealed_secrets(json);
    preview
}

/// A structured import failure surfaced to the frontend.
///
/// Serializes adjacently-tagged as `{ "kind": "wrongPassword", "message": … }`
/// or `{ "kind": "other", "message": … }`, so the import dialog offers the
/// re-promptable wrong-password affordance by branching on a stable `kind`
/// rather than substring-matching the English error text. The
/// `message` stays populated for display/logging in every case.
#[derive(Debug, Serialize, thiserror::Error)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ImportError {
    /// The supplied decryption password was wrong — safe to re-prompt.
    #[error("{message}")]
    WrongPassword { message: String },
    /// Any other import failure, with a display-ready message.
    #[error("{message}")]
    Other { message: String },
}

impl ImportError {
    /// Classify an `import_encrypted_json` failure by a locale-invariant signal.
    ///
    /// Walks the error chain for a [`DecryptError::WrongPassword`] — the AEAD
    /// authentication failure raised by the decrypt path — instead of matching
    /// the English message, so classification survives a reword or localization.
    /// The original chain message is preserved for display/logging.
    fn from_import_failure(err: anyhow::Error) -> Self {
        let message = err.to_string();
        let wrong_password = err.chain().any(|cause| {
            matches!(
                cause.downcast_ref::<DecryptError>(),
                Some(DecryptError::WrongPassword)
            )
        });
        if wrong_password {
            ImportError::WrongPassword { message }
        } else {
            ImportError::Other { message }
        }
    }
}

/// Result of a connection import, including the shared named credentials it
/// carried (#3564).
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionImportResult {
    /// Connections actually added to the store.
    pub connections_imported: usize,
    /// Connections in the file skipped because the store already holds them
    /// (#3689, #4210).
    pub connections_skipped: usize,
    pub credentials_imported: usize,
    /// Remote agents actually added to the store (#4380).
    pub agents_imported: usize,
    /// Remote agents in the file skipped because the store already holds them
    /// (#4380).
    pub agents_skipped: usize,
    /// Shared credentials created, or given their missing secret.
    pub shared_credentials_imported: usize,
    /// Notes for the user (a renamed or secret-less shared credential, or
    /// references dropped because credential storage is off).
    pub warnings: Vec<String>,
    /// The ids of the connections this import added (#8700), for the result's
    /// Show and Undo.
    pub imported_connection_ids: Vec<String>,
    /// The ids of the folders this import created, parents first (#8700).
    pub created_folder_ids: Vec<String>,
}

/// Import connections with optional credential decryption.
///
/// If the import file contains an `$encrypted` section and
/// `import_password` is provided, credentials are decrypted and stored.
/// Shared named credentials the file carries are recreated or mapped onto
/// existing ones first and the connections' references rewritten (see
/// [`transfer`]); if the connection import then fails, the credentials it
/// created are removed again.
///
/// A wrong decryption password surfaces as a typed
/// [`ImportError::WrongPassword`] (stable `kind`), so the frontend can offer a
/// tailored re-prompt without parsing the English message.
///
/// This is async because Argon2id key derivation is CPU-intensive.
#[tauri::command]
pub async fn import_connections_with_credentials<R: Runtime>(
    json: String,
    import_password: Option<String>,
    app: AppHandle<R>,
    manager: State<'_, ConnectionManager>,
    credentials: State<'_, Arc<CredentialManager>>,
    registry: State<'_, Arc<NamedCredentialRegistry>>,
) -> Result<ConnectionImportResult, ImportError> {
    let import_password = import_password.map(Zeroizing::new);
    let password = import_password.as_deref().map(String::as_str);
    info!(
        "Importing connections (with_credentials={})",
        password.is_some()
    );
    let mode = credentials.get_mode();
    let prepared = transfer::prepare_import(&json, password, &registry, &**credentials, &mode)
        .map_err(ImportError::from_import_failure)?;
    let result = commit(&app, &[Fold::Connections], || {
        manager
            .import_encrypted_json(&prepared.json, password)
            .map_err(|e| {
                transfer::rollback(&prepared.created, &registry, &**credentials, &mode);
                ImportError::from_import_failure(e)
            })
    })?;
    Ok(ConnectionImportResult {
        connections_imported: result.connections_imported,
        connections_skipped: result.connections_skipped,
        credentials_imported: result.credentials_imported,
        agents_imported: result.agents_imported,
        agents_skipped: result.agents_skipped,
        shared_credentials_imported: prepared.imported_count,
        warnings: prepared.warnings,
        imported_connection_ids: result.imported_connection_ids,
        created_folder_ids: result.created_folder_ids,
    })
}

/// Drain and return the recovery warnings collected during app startup and
/// since (a store recovered by a later reload, a credential-scope notice).
///
/// Each warning is returned once (warnings are drained by the call).
#[tauri::command]
pub fn get_recovery_warnings(
    warnings: State<'_, Mutex<Vec<RecoveryWarning>>>,
    app: AppHandle,
) -> Vec<RecoveryWarning> {
    let mut all: Vec<RecoveryWarning> = warnings
        .lock()
        .map(|mut w| w.drain(..).collect())
        .unwrap_or_default();
    // One-time notices from scoping saved passwords per connection file (#3591),
    // which may be produced after startup (on unlock).
    if let Some(connections) = app.try_state::<ConnectionManager>() {
        all.extend(connections.take_credential_scope_notices());
        // A store that was found corrupt and recovered by a reload from disk
        // after startup (#7319). Startup's own warnings were moved into the
        // list above at boot, so this never reports one twice.
        all.extend(connections.take_recovery_warnings());
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utils::errors::IpcErrorCode;

    /// An export password that meets the backup passphrase's rules (#8646).
    const EXPORT_PASS: &str = "export-passphrase";

    #[test]
    fn keychain_export_with_credentials_requires_os_verification() {
        use crate::credential::os_auth::mock::{MockOutcome, MockVerifier};
        use crate::credential::os_auth::OsAuthError;

        let dir = tempfile::tempdir().unwrap();
        let verifier = Arc::new(MockVerifier::new([
            MockOutcome::Error(OsAuthError::Cancelled),
            MockOutcome::Success(None),
        ]));
        let mgr = CredentialManager::new(StorageMode::OsKeychain, dir.path().to_path_buf())
            .with_os_auth(Box::new(verifier.clone()));

        // Without a password nothing secret is exported: no prompt.
        assert!(authorize_credential_export(&mgr, None, None).is_ok());
        assert!(verifier.calls().is_empty());
        // Cancelled → refused; verified → allowed.
        assert!(matches!(
            authorize_credential_export(&mgr, Some(EXPORT_PASS), None),
            Err(vault::VaultError::ReauthFailed { .. })
        ));
        assert!(authorize_credential_export(&mgr, Some(EXPORT_PASS), None).is_ok());
        assert_eq!(verifier.calls().len(), 2);
    }

    #[test]
    fn keychain_export_is_refused_where_os_verification_is_unavailable() {
        use crate::credential::os_auth::mock::MockVerifier;

        let dir = tempfile::tempdir().unwrap();
        let mgr = CredentialManager::new(StorageMode::OsKeychain, dir.path().to_path_buf())
            .with_os_auth(Box::new(MockVerifier::unavailable()));
        assert!(matches!(
            authorize_credential_export(&mgr, Some(EXPORT_PASS), None),
            Err(vault::VaultError::ReauthUnavailable { .. })
        ));
    }

    fn mp_manager(dir: &std::path::Path) -> CredentialManager {
        let mgr = CredentialManager::new(StorageMode::MasterPassword, dir.to_path_buf());
        mgr.with_master_password_store(|s| s.setup("master-pw"))
            .unwrap()
            .unwrap();
        mgr
    }

    #[test]
    fn master_password_export_with_credentials_requires_reauth() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = mp_manager(dir.path());
        // Missing / empty / wrong master password → refused.
        for master in [None, Some(""), Some("nope")] {
            assert!(
                matches!(
                    authorize_credential_export(&mgr, Some(EXPORT_PASS), master),
                    Err(vault::VaultError::WrongMasterPassword { .. })
                ),
                "master password {master:?} must be refused"
            );
        }
        // The correct master password → allowed.
        assert!(authorize_credential_export(&mgr, Some(EXPORT_PASS), Some("master-pw")).is_ok());
    }

    #[test]
    fn master_password_export_is_refused_while_locked() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = mp_manager(dir.path());
        mgr.with_master_password_store(|s| s.lock()).unwrap();
        assert!(matches!(
            authorize_credential_export(&mgr, Some(EXPORT_PASS), Some("master-pw")),
            Err(vault::VaultError::StoreLocked { .. })
        ));
    }

    #[test]
    fn master_password_export_without_credentials_is_not_gated() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = mp_manager(dir.path());
        assert!(authorize_credential_export(&mgr, None, None).is_ok());
        mgr.with_master_password_store(|s| s.lock()).unwrap();
        assert!(authorize_credential_export(&mgr, None, None).is_ok());
    }

    #[test]
    fn master_password_export_is_not_os_gated() {
        use crate::credential::os_auth::mock::MockVerifier;

        let dir = tempfile::tempdir().unwrap();
        let verifier = Arc::new(MockVerifier::new([]));
        let mgr = mp_manager(dir.path()).with_os_auth(Box::new(verifier.clone()));
        assert!(authorize_credential_export(&mgr, Some(EXPORT_PASS), Some("master-pw")).is_ok());
        assert!(verifier.calls().is_empty());
    }

    #[test]
    fn keychain_export_ignores_a_supplied_master_password() {
        use crate::credential::os_auth::mock::{MockOutcome, MockVerifier};
        use crate::credential::os_auth::OsAuthError;

        let dir = tempfile::tempdir().unwrap();
        let verifier = Arc::new(MockVerifier::new([MockOutcome::Error(
            OsAuthError::Cancelled,
        )]));
        let mgr = CredentialManager::new(StorageMode::OsKeychain, dir.path().to_path_buf())
            .with_os_auth(Box::new(verifier.clone()));
        // A master password is no substitute for OS verification.
        assert!(matches!(
            authorize_credential_export(&mgr, Some(EXPORT_PASS), Some("anything")),
            Err(vault::VaultError::ReauthFailed { .. })
        ));
        assert_eq!(verifier.calls().len(), 1);
    }

    #[test]
    fn export_password_shorter_than_the_backup_minimum_is_refused() {
        // #8646: the backup's 12-character minimum, in every storage mode, and
        // before any re-authentication is attempted.
        let dir = tempfile::tempdir().unwrap();
        let short = "a".repeat(vault::MIN_EXPORT_PASSPHRASE_LEN - 1);
        let mgr = mp_manager(dir.path());
        assert!(matches!(
            authorize_credential_export(&mgr, Some(&short), Some("master-pw")),
            Err(vault::VaultError::WeakPassphrase { .. })
        ));
        let none_dir = tempfile::tempdir().unwrap();
        let none = CredentialManager::new(StorageMode::None, none_dir.path().to_path_buf());
        assert!(matches!(
            authorize_credential_export(&none, Some("export-pass"), None),
            Err(vault::VaultError::WeakPassphrase { .. })
        ));
        // Exactly the minimum is enough; characters are counted, not bytes.
        let exact = "ä".repeat(vault::MIN_EXPORT_PASSPHRASE_LEN);
        assert!(authorize_credential_export(&none, Some(&exact), None).is_ok());
    }

    #[test]
    fn short_export_password_never_prompts_for_os_verification() {
        use crate::credential::os_auth::mock::MockVerifier;

        let dir = tempfile::tempdir().unwrap();
        let verifier = Arc::new(MockVerifier::new([]));
        let mgr = CredentialManager::new(StorageMode::OsKeychain, dir.path().to_path_buf())
            .with_os_auth(Box::new(verifier.clone()));
        assert!(matches!(
            authorize_credential_export(&mgr, Some("short"), None),
            Err(vault::VaultError::WeakPassphrase { .. })
        ));
        assert!(verifier.calls().is_empty());
    }

    #[test]
    fn export_password_equal_to_the_master_password_is_refused() {
        // #8646: the export must stay independent of the store's own secret.
        let dir = tempfile::tempdir().unwrap();
        let mgr = CredentialManager::new(StorageMode::MasterPassword, dir.path().to_path_buf());
        let master = "master-password-1";
        mgr.with_master_password_store(|s| s.setup(master))
            .unwrap()
            .unwrap();
        match authorize_credential_export(&mgr, Some(master), Some(master)) {
            Err(vault::VaultError::WeakPassphrase { message }) => {
                assert!(message.contains("different from your master password"));
            }
            other => panic!("expected a refusal, got {other:?}"),
        }
        assert!(authorize_credential_export(&mgr, Some(EXPORT_PASS), Some(master)).is_ok());
    }

    #[test]
    fn storage_mode_none_export_is_not_gated() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = CredentialManager::new(StorageMode::None, dir.path().to_path_buf());
        assert!(authorize_credential_export(&mgr, None, None).is_ok());
        assert!(authorize_credential_export(&mgr, Some(EXPORT_PASS), None).is_ok());
    }

    #[test]
    fn preview_flags_sealed_shared_credential_secrets() {
        let json = r#"{"version":"2","children":[],"agents":[],
            "$namedCredentialSecrets":{"version":1}}"#;
        let blank = || ImportPreview {
            connection_count: 0,
            folder_count: 0,
            agent_count: 0,
            has_encrypted_credentials: false,
            connections_present: 0,
            present_connection_names: Vec::new(),
            agents_present: 0,
        };
        assert!(with_sealed_secrets(blank(), json).has_encrypted_credentials);
        let plain = r#"{"version":"2","children":[],"agents":[]}"#;
        assert!(!with_sealed_secrets(blank(), plain).has_encrypted_credentials);
    }

    #[test]
    fn classifies_wrong_password_through_context_wrapping() {
        // Mirror how `import_encrypted_json` wraps the decrypt failure: a
        // `DecryptError::WrongPassword` surfaced through anyhow `.context(...)`.
        // The classifier must find the variant in the chain despite the wrapper.
        let err = anyhow::Error::new(DecryptError::WrongPassword)
            .context("Failed to decrypt credentials — wrong password?");

        assert!(matches!(
            ImportError::from_import_failure(err),
            ImportError::WrongPassword { .. }
        ));
    }

    #[test]
    fn wrong_password_serializes_to_stable_kind() {
        let value = serde_json::to_value(ImportError::WrongPassword {
            message: "irrelevant".to_string(),
        })
        .unwrap();
        assert_eq!(value["kind"], "wrongPassword");
    }

    #[test]
    fn non_decrypt_failures_classify_as_other() {
        // A structural failure with no `DecryptError` in the chain must never be
        // mistaken for a wrong password.
        let err = anyhow::anyhow!("Failed to parse import data");

        let classified = ImportError::from_import_failure(err);
        assert!(matches!(classified, ImportError::Other { .. }));

        let value = serde_json::to_value(&classified).unwrap();
        assert_eq!(value["kind"], "other");
        assert_eq!(value["message"], "Failed to parse import data");
    }

    // ── Typed error envelope ────────────────────────────────────────
    //
    // These guard the String → TerminalError retype of the connection-config
    // commands (save/delete/move/reorder connections & folders & agents,
    // import/export, settings). Every one funnels its `anyhow::Result` failure
    // through `config_error`, so the human message text they surfaced before
    // (the top-level `e.to_string()`) survives verbatim as the error payload —
    // only the typed variant's classifying prefix is added, matching the #3168
    // envelope and every other retyped command.

    #[test]
    fn config_error_preserves_the_message_text_and_carries_internal_code() {
        // Representative of the `.map_err(|e| e.to_string())?` these commands
        // used before: the same top-level `Display` text is the input.
        let src = anyhow::anyhow!("Failed to save connection 'prod-db'");
        let mapped = config_error(&src);

        assert!(matches!(mapped, TerminalError::InternalError(_)));
        // The exact human text the command produced before survives verbatim.
        assert!(
            mapped
                .to_string()
                .contains("Failed to save connection 'prod-db'"),
            "human message must be preserved, got {mapped}"
        );
        assert_eq!(
            mapped.to_string(),
            "Internal error: Failed to save connection 'prod-db'"
        );
        assert_eq!(mapped.code(), IpcErrorCode::InternalError);
    }

    #[test]
    fn config_error_serializes_the_structured_envelope() {
        // A folder-delete style failure: the anyhow top-level `to_string()` the
        // command surfaced as a raw `String` before the retype.
        let mapped = config_error(anyhow::anyhow!("Folder not found: f-123"));
        let value: serde_json::Value =
            serde_json::from_str(&serde_json::to_string(&mapped).expect("serialize"))
                .expect("valid JSON object");

        // The stable machine code moves to the `code` field …
        assert_eq!(value["code"], "internal_error");
        // … and the human `message` carries the preserved text (with only the
        // typed prefix), free of any `[thub-code:*]` machine marker.
        assert_eq!(value["message"], "Internal error: Folder not found: f-123");
        assert!(!value["message"]
            .as_str()
            .expect("message is a string")
            .contains("[thub-code:"));
        assert!(value["details"].is_null());
    }
}

#[cfg(test)]
#[path = "connection_fold_tests.rs"]
mod fold_tests;
