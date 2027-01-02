//! Saving an export to the path the user picked in a save dialog (#7687).
//!
//! Connection exports, external connection files and the JSON exports
//! (themes, keyboard shortcuts, workspaces, automations) used to be written in
//! place by the webview's `writeTextFile`, which truncates the target first.
//! They now go through [`crate::utils::export_save`], the same atomic,
//! verified save the backup uses (#7671).

use std::path::PathBuf;

use tauri::AppHandle;
use tauri_plugin_fs::FsExt;

use crate::utils::export_save::{self, SaveMode};

/// Save a JSON export's text to the path the user picked in the save dialog.
///
/// Atomic and verified: written to a temp file next to the target, flushed,
/// read back and checked, then renamed over the target. Any file already there
/// stays byte-identical unless the new one verified. Only a path the save
/// dialog granted is written.
///
/// `private_file` makes the file private to the user (`0600` on Unix), for an
/// export that may carry credentials. Otherwise the mode of the file it
/// replaces is kept, and a new file is readable by others.
///
/// `plain_text` saves a text export that is not JSON (network-tool results,
/// saved logs, the cheat sheet; #10200): the same atomic, verified save,
/// without the JSON check. Absent or false, the text must be JSON.
///
/// This is async so a slow USB stick or network share never blocks the UI.
#[tauri::command]
pub async fn save_export_file(
    app: AppHandle,
    path: String,
    text: String,
    private_file: bool,
    plain_text: Option<bool>,
) -> Result<(), String> {
    let path = PathBuf::from(path);
    export_save::ensure_dialog_path(&path, app.fs_scope().is_allowed(&path))?;
    let mode = if private_file {
        SaveMode::Private
    } else {
        SaveMode::KeepElseShared
    };
    let plain_text = plain_text.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        if plain_text {
            export_save::save_text_file(&path, &text, mode)
        } else {
            export_save::save_export_file(&path, &text, mode)
        }
    })
    .await
    .map_err(|e| format!("Saving the file stopped unexpectedly: {e}"))?
}
