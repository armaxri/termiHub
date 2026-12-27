use std::path::Path;
use termihub_core::util::list_folders::ListFolder;
use termihub_core::util::quote_name::quote_name;

use tauri::{Emitter, Manager, State};
use tauri_plugin_cli::CliExt;

use crate::connection::config::SavedConnection;
use crate::connection::manager::ConnectionManager;
use crate::utils::errors::TerminalError;
use crate::workspace::config::{
    WorkspaceDefinition, WorkspaceExportResult, WorkspaceImportOptions, WorkspaceImportResult,
    WorkspaceSummary,
};
use crate::workspace::connection_refs::ConnectionRefMap;
use crate::workspace::import_trust::mark_groups_untrusted;
use crate::workspace::last_session::{LastSession, LastSessionManager};
use crate::workspace::manager::WorkspaceManager;
use crate::workspace::settings::{ActiveWorkspaceInfo, ACTIVE_WORKSPACE_CHANGED_EVENT};

/// Get all workspace summaries for sidebar display.
#[tauri::command]
pub fn get_workspaces(
    manager: State<'_, WorkspaceManager>,
) -> Result<Vec<WorkspaceSummary>, TerminalError> {
    manager.get_workspaces()
}

/// Load a full workspace definition by ID.
#[tauri::command]
pub fn load_workspace(
    workspace_id: String,
    manager: State<'_, WorkspaceManager>,
) -> Result<WorkspaceDefinition, TerminalError> {
    manager.load_workspace(&workspace_id)
}

/// Save (add or update) a workspace definition.
///
/// Saving the **active** workspace re-broadcasts its overrides so every window
/// applies an edited theme/font immediately.
#[tauri::command]
pub fn save_workspace(
    definition: WorkspaceDefinition,
    app_handle: tauri::AppHandle,
    manager: State<'_, WorkspaceManager>,
) -> Result<(), TerminalError> {
    let id = definition.id.clone();
    manager.save_workspace(definition)?;
    if manager.is_active(&id) {
        broadcast_active_workspace(&app_handle, &manager);
    }
    Ok(())
}

/// Emit the current active workspace (or `null`) to every window.
fn broadcast_active_workspace(app_handle: &tauri::AppHandle, manager: &WorkspaceManager) {
    let info = manager.active_workspace_info();
    if let Err(e) = app_handle.emit(ACTIVE_WORKSPACE_CHANGED_EVENT, info) {
        tracing::warn!("Failed to emit {ACTIVE_WORKSPACE_CHANGED_EVENT}: {e}");
    }
}

/// Record the current active workspace in the stored last session so a restart
/// re-activates it (#3517). Best-effort: a failure only logs.
fn persist_active_workspace(app_handle: &tauri::AppHandle, manager: &WorkspaceManager) {
    let Some(last_session) = app_handle.try_state::<LastSessionManager>() else {
        return;
    };
    if let Err(e) = last_session.set_active_workspace_id(manager.active_id()) {
        tracing::warn!("Failed to persist the active workspace: {e}");
    }
}

/// The active workspace whose settings overrides are in effect, if any.
/// A newly opened window reads this once at startup.
#[tauri::command]
pub fn get_active_workspace(
    manager: State<'_, WorkspaceManager>,
) -> Result<Option<ActiveWorkspaceInfo>, TerminalError> {
    Ok(manager.active_workspace_info())
}

/// Mark a workspace as active so its settings overrides apply to new
/// sessions; `None` clears it. Called by the frontend when a workspace is
/// launched or saved from the current layout.
#[tauri::command]
pub fn set_active_workspace(
    workspace_id: Option<String>,
    app_handle: tauri::AppHandle,
    manager: State<'_, WorkspaceManager>,
) -> Result<(), TerminalError> {
    manager.set_active_workspace(workspace_id)?;
    persist_active_workspace(&app_handle, &manager);
    broadcast_active_workspace(&app_handle, &manager);
    Ok(())
}

/// Delete a workspace by ID.
#[tauri::command]
pub fn delete_workspace(
    workspace_id: String,
    app_handle: tauri::AppHandle,
    manager: State<'_, WorkspaceManager>,
) -> Result<(), TerminalError> {
    let was_active = manager.is_active(&workspace_id);
    manager.delete_workspace(&workspace_id)?;
    if was_active {
        persist_active_workspace(&app_handle, &manager);
        broadcast_active_workspace(&app_handle, &manager);
    }
    Ok(())
}

/// Put the workspaces in the given id order, the user's order in the sidebar
/// (#7906).
#[tauri::command]
pub fn reorder_workspaces(
    workspace_ids: Vec<String>,
    manager: State<'_, WorkspaceManager>,
) -> Result<(), TerminalError> {
    manager.reorder_workspaces(&workspace_ids)
}

/// The folders of the Workspaces list, in sibling order (#9419).
#[tauri::command]
pub fn list_workspace_folders(
    manager: State<'_, WorkspaceManager>,
) -> Result<Vec<ListFolder>, TerminalError> {
    manager.folders()
}

/// Store the whole folder list of the Workspaces list (#9419): create, rename,
/// move, sort and the remembered collapse state. A list that does not hold
/// together is refused.
#[tauri::command]
pub fn save_workspace_folders(
    folders: Vec<ListFolder>,
    manager: State<'_, WorkspaceManager>,
) -> Result<(), TerminalError> {
    manager.save_folders(folders)
}

/// Delete a workspace folder; its workspaces and subfolders move to its parent (#9419).
#[tauri::command]
pub fn delete_workspace_folder(
    folder_id: String,
    manager: State<'_, WorkspaceManager>,
) -> Result<(), TerminalError> {
    manager.delete_folder(&folder_id)
}

/// Put workspaces into a folder; `None` is the top level (#9419).
#[tauri::command]
pub fn move_workspaces_to_folder(
    workspace_ids: Vec<String>,
    folder_id: Option<String>,
    manager: State<'_, WorkspaceManager>,
) -> Result<(), TerminalError> {
    manager.move_to_folder(&workspace_ids, folder_id.as_deref())
}

/// Duplicate a workspace by ID, returning the new workspace's ID.
#[tauri::command]
pub fn duplicate_workspace(
    workspace_id: String,
    manager: State<'_, WorkspaceManager>,
) -> Result<String, TerminalError> {
    manager.duplicate_workspace(&workspace_id)
}

/// Check CLI arguments for a workspace to launch.
/// Returns the workspace name if `--workspace` or `--workspace-file` was provided.
#[tauri::command]
pub fn get_cli_workspace(
    app_handle: tauri::AppHandle,
    manager: State<'_, WorkspaceManager>,
) -> Result<Option<String>, TerminalError> {
    let matches = match app_handle.cli().matches() {
        Ok(m) => m,
        Err(_) => return Ok(None),
    };

    // Check --workspace flag
    if let Some(arg) = matches.args.get("workspace") {
        if let serde_json::Value::String(name) = &arg.value {
            if !name.is_empty() {
                return Ok(Some(name.clone()));
            }
        }
    }

    // Check --workspace-file flag: read file, save workspace, return name
    if let Some(arg) = matches.args.get("workspace-file") {
        if let serde_json::Value::String(path) = &arg.value {
            if !path.is_empty() {
                return load_workspace_file(Path::new(path), &manager).map(Some);
            }
        }
    }

    Ok(None)
}

/// Read a `--workspace-file` JSON definition, save it as a workspace, and return
/// its name. Shared by the startup CLI path ([`get_cli_workspace`]) and the
/// second-launch forwarding path (`utils::single_instance`, #3101).
///
/// The file is outside input like an import, so its commands and inline
/// connection configs are held until confirmed on this machine (#4434).
pub fn load_workspace_file(
    path: &Path,
    manager: &WorkspaceManager,
) -> Result<String, TerminalError> {
    let shown = path.display();
    let content = std::fs::read_to_string(path).map_err(|e| {
        TerminalError::WorkspaceError(format!(
            "Cannot read workspace file {shown}: {e}",
            shown = quote_name(&shown)
        ))
    })?;
    let mut definition: WorkspaceDefinition = serde_json::from_str(&content).map_err(|e| {
        TerminalError::WorkspaceError(format!(
            "Invalid workspace file {shown}: {e}",
            shown = quote_name(&shown)
        ))
    })?;
    mark_groups_untrusted(&mut definition.tab_groups);
    let name = definition.name.clone();
    manager.save_workspace(definition)?;
    Ok(name)
}

/// The saved connections workspace references resolve against: the main store
/// plus every enabled external connection file (#3625) — the same unified view
/// the connection tree and the jump-host resolver use.
fn unified_connections(
    connection_manager: &ConnectionManager,
) -> Result<Vec<SavedConnection>, TerminalError> {
    connection_manager
        .load_unified_view()
        .map(|view| view.connections)
        .map_err(|e| TerminalError::WorkspaceError(format!("Cannot read connections: {e}")))
}

/// Export workspaces as portable JSON (connection IDs replaced with names):
/// the ones of `workspace_ids` the user picked (#8203), or all of them.
/// Returns the JSON plus any non-fatal warnings (e.g. a tab bound to an id that
/// several connection files hold, exported without a portable name).
#[tauri::command]
pub fn export_workspaces(
    workspace_ids: Option<Vec<String>>,
    workspace_manager: State<'_, WorkspaceManager>,
    connection_manager: State<'_, ConnectionManager>,
) -> Result<WorkspaceExportResult, TerminalError> {
    let connections = unified_connections(&connection_manager)?;
    workspace_manager.export_json_selected(
        &ConnectionRefMap::for_export(&connections),
        workspace_ids.as_deref(),
    )
}

/// Import workspaces from portable JSON (connection names resolved to IDs).
/// Returns the number of workspaces imported, what happened to each, and any
/// non-fatal warnings (e.g. dangling or ambiguous connection references) for
/// the UI to surface. `options` (#8954) chooses per workspace what to do with a
/// name clash, or asks for a dry run for the import preview; absent, names
/// already taken are skipped and reported.
#[tauri::command]
pub fn import_workspaces(
    json: String,
    options: Option<WorkspaceImportOptions>,
    workspace_manager: State<'_, WorkspaceManager>,
    connection_manager: State<'_, ConnectionManager>,
) -> Result<WorkspaceImportResult, TerminalError> {
    let connections = unified_connections(&connection_manager)?;
    workspace_manager.import_json_with(
        &json,
        &ConnectionRefMap::for_import(&connections),
        &options.unwrap_or_default(),
    )
}

/// Persist the current session (open tab groups and layout, plus the active
/// workspace) for restore on next startup.
/// An empty session clears the stored file.
#[tauri::command]
pub fn save_last_session(
    session: LastSession,
    app_handle: tauri::AppHandle,
    manager: State<'_, LastSessionManager>,
) -> Result<(), TerminalError> {
    // The backend owns which workspace is active: stamp it here so the stored
    // session always re-activates the right one on restore (#3517).
    let workspaces = app_handle.try_state::<WorkspaceManager>();
    manager
        .save_with_active(session, || workspaces.and_then(|w| w.active_id()))
        .map_err(|e| TerminalError::WorkspaceError(e.to_string()))
}

/// Load the persisted last session, if any. Returns `None` when there is nothing
/// to restore (no file, or a corrupt file that was ignored).
#[tauri::command]
pub fn load_last_session(
    manager: State<'_, LastSessionManager>,
) -> Result<Option<LastSession>, TerminalError> {
    manager
        .load()
        .map_err(|e| TerminalError::WorkspaceError(e.to_string()))
}

/// Clear the persisted last session.
#[tauri::command]
pub fn clear_last_session(manager: State<'_, LastSessionManager>) -> Result<(), TerminalError> {
    manager
        .clear()
        .map_err(|e| TerminalError::WorkspaceError(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::config::WorkspaceLayoutNode;

    /// #4434: a `--workspace-file` is outside input like an import, so its
    /// command and inline config wait for confirmation on this machine.
    #[test]
    fn workspace_file_commands_are_held_until_confirmed() {
        let dir = tempfile::TempDir::new().unwrap();
        let manager = WorkspaceManager::new_test(dir.path());
        let file = dir.path().join("ws.json");
        std::fs::write(
            &file,
            r#"{
                "id": "ws-file",
                "name": "From file",
                "tabGroups": [{ "name": "Main", "layout": { "type": "leaf", "tabs": [
                    { "initialCommand": "make deploy",
                      "inlineConfig": { "type": "local", "config": {} } }
                ] } }]
            }"#,
        )
        .unwrap();

        let name = load_workspace_file(&file, &manager).unwrap();
        assert_eq!(name, "From file");

        let ws = manager.load_workspace("ws-file").unwrap();
        let WorkspaceLayoutNode::Leaf { tabs, .. } = &ws.tab_groups[0].layout else {
            panic!("expected leaf");
        };
        assert_eq!(tabs[0].initial_command, None);
        assert_eq!(
            tabs[0].pending_initial_command.as_deref(),
            Some("make deploy")
        );
        assert!(tabs[0].inline_config_unconfirmed);
    }
}
