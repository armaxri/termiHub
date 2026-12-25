use serde::Serialize;
use tauri::{Emitter, Manager, State};
use termihub_core::backends::ssh::SftpFileBrowser;
use tracing::{debug, warn};

use crate::files::off_main::{self, LOCAL_READ_TIMEOUT};
use crate::files::sftp::sftp_op_error;
use crate::files::transfer::TransferRegistry;
use crate::files::vscode_edit;
use crate::files::FileEntry;
use crate::utils::errors::TerminalError;
use crate::utils::vscode;

/// Cancel an in-flight transfer by id. Unknown / already-finished ids are a
/// harmless no-op (issue #1245).
#[tauri::command]
pub fn sftp_cancel_transfer(transfer_id: String, registry: State<'_, TransferRegistry>) {
    debug!(transfer_id, "SFTP cancel transfer");
    registry.cancel(&transfer_id);
}

// --- Local filesystem commands ---

/// Start a user-visible local copy, through the transfer queue when it is big
/// enough to be worth tracking (#3567, folders #3605).
///
/// A file larger than
/// [`DIRECT_COPY_MAX_BYTES`](crate::files::transfer::local::DIRECT_COPY_MAX_BYTES)
/// is enqueued on the rich transfer queue under the reserved
/// [`LOCAL_TRANSFER_SESSION`](crate::files::transfer::local::LOCAL_TRANSFER_SESSION)
/// and copied in the background with progress, pause/resume, cancel and retry.
/// A folder is walked (bounded), its directories, symlinks and small files
/// copied directly — merging into an existing destination folder — and each of
/// its large files queued the same way; cancelling one of a folder's queued
/// files cancels the rest. The result lists the queued files (id + source path, one
/// Transfer Queue row each; empty when everything was copied directly) and any
/// skipped special files. WSL paths reach this as their host `\\wsl$` UNC
/// paths, so a local ↔ WSL copy takes the same route. See
/// [`crate::files::local_copy`].
///
/// `overwrite` is `true` only once the user confirmed replacing what is at
/// `dest_path` (#7743). Otherwise an existing destination — also one spelled
/// in another case in a folder that does not tell names apart by case — is
/// refused as already existing before anything is written, and a queued file
/// never replaces one that appeared meanwhile.
#[tauri::command]
pub async fn local_copy_start(
    src_path: String,
    dest_path: String,
    overwrite: Option<bool>,
    registry: State<'_, TransferRegistry>,
    app_handle: tauri::AppHandle,
) -> Result<crate::files::local_copy::LocalCopyStarted, TerminalError> {
    crate::files::local_copy::start(
        src_path,
        dest_path,
        overwrite.unwrap_or(false),
        &registry,
        &app_handle,
    )
    .await
}

/// Return the current user's home directory path.
#[tauri::command]
pub fn get_home_dir() -> Result<String, TerminalError> {
    crate::files::local::home_dir()
}

/// List the machine's logical drives (`C:`, `D:`, mapped network drives) for
/// the local file browser's drive menu (#7185). Empty outside Windows, where
/// every volume is reachable from `/`. Runs off the main thread: reading a
/// volume label touches the device.
#[tauri::command]
pub async fn local_list_drives(
) -> Result<Vec<termihub_core::files::drives::LocalDrive>, TerminalError> {
    tauri::async_runtime::spawn_blocking(termihub_core::files::drives::list_local_drives)
        .await
        .map_err(|e| TerminalError::InternalError(e.to_string()))
}

/// List directory contents on the local filesystem.
///
/// Like every local file command it runs off the main thread (#7306, see
/// [`crate::files::off_main`]): a folder on a drive whose server is gone
/// answers only after the operating system's timeout. A listing that is still
/// silent after [`LOCAL_READ_TIMEOUT`] fails with a typed `timeout`.
#[tauri::command]
pub async fn local_list_dir(path: String) -> Result<Vec<FileEntry>, TerminalError> {
    let target = path.clone();
    off_main::run_within("list the folder", &path, LOCAL_READ_TIMEOUT, move || {
        crate::files::local::list_dir(&target)
    })
    .await
}

/// Create a directory on the local filesystem.
#[tauri::command]
pub async fn local_mkdir(path: String) -> Result<(), TerminalError> {
    off_main::run("create the folder", move || {
        crate::files::local::mkdir(&path)
    })
    .await
}

/// Delete a file or directory on the local filesystem.
///
/// No time limit: deleting a large folder takes as long as it takes, and the
/// delete keeps running whatever the command answers.
#[tauri::command]
pub async fn local_delete(path: String, is_directory: bool) -> Result<(), TerminalError> {
    off_main::run("delete", move || {
        crate::files::local::delete(&path, is_directory)
    })
    .await
}

/// Move a file or directory on the local filesystem to the operating system's
/// Trash / Recycle Bin (#8802). A typed `not_supported` failure means the
/// Trash can't take it there; the file browser then offers a permanent delete.
/// The receipt says whether an Undo can put it back and how (#8812).
#[tauri::command]
pub async fn local_move_to_trash(
    path: String,
) -> Result<crate::files::trash::TrashReceipt, TerminalError> {
    off_main::run("move to the Trash", move || {
        crate::files::trash::move_to_trash(&path)
    })
    .await
}

/// Put an item moved to the Trash back where it was: the Undo of a local
/// delete (#8812). Never replaces an item that took its old path since; a
/// typed `already_exists` / `not_found` says why it stayed in the Trash.
#[tauri::command]
pub async fn local_restore_from_trash(
    receipt: crate::files::trash::TrashReceipt,
) -> Result<(), TerminalError> {
    off_main::run("put back from the Trash", move || {
        crate::files::trash::restore_from_trash(&receipt)
    })
    .await
}

/// Open the operating system's Trash / Recycle Bin in its file manager: the
/// "Show in Trash" of a local delete that can't be undone here (#8812).
#[tauri::command]
pub async fn local_show_trash<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<(), TerminalError> {
    match crate::files::trash::trash_folder() {
        Some(folder) => local_open_folder(app, folder.to_string_lossy().into_owned()).await,
        None => {
            use tauri_plugin_opener::OpenerExt;
            app.opener()
                .open_path("shell:RecycleBinFolder", None::<&str>)
                .map_err(|e| {
                    TerminalError::EditorError(format!("could not open the Recycle Bin: {e}"))
                })
        }
    }
}

/// Rename a file or directory on the local filesystem.
///
/// `overwrite` defaults to `true` (replace an existing `new_path`, the
/// cut-paste behaviour). The file browser's rename passes `false` until the
/// user confirmed a replacement, so it fails instead of clobbering (#5157).
#[tauri::command]
pub async fn local_rename(
    old_path: String,
    new_path: String,
    overwrite: Option<bool>,
) -> Result<(), TerminalError> {
    off_main::run("rename", move || {
        crate::files::local::rename(&old_path, &new_path, overwrite.unwrap_or(true))
    })
    .await
}

/// Change the permission bits (chmod) of a local file or directory.
///
/// `mode` is the low 12 bits of a Unix mode (e.g. `0o755`). Unix only; other
/// platforms return a "not supported" error.
#[tauri::command]
pub async fn local_set_permissions(path: String, mode: u32) -> Result<(), TerminalError> {
    off_main::run("change the permissions", move || {
        crate::files::local::set_permissions(&path, mode)
    })
    .await
}

/// Change the owner and/or group of a local file or directory.
///
/// Each side is given as a numeric id (`uid`/`gid`) or a name this host
/// resolves (`user`/`group`, #8318); a name wins over an id for its side.
/// Neither leaves that side unchanged. An unknown name is refused before
/// anything changes. Unix only; other platforms return a "not supported"
/// error.
#[tauri::command]
pub async fn local_set_owner(
    path: String,
    uid: Option<u32>,
    gid: Option<u32>,
    user: Option<String>,
    group: Option<String>,
) -> Result<(), TerminalError> {
    off_main::run("change the owner", move || {
        let (uid, gid) =
            crate::files::local::resolve_owner(uid, gid, user.as_deref(), group.as_deref())?;
        crate::files::local::set_owner(&path, uid, gid)
    })
    .await
}

/// Create a symbolic link at `link_path` pointing at `target` on the local
/// filesystem. Unix only; other platforms return a "not supported" error.
#[tauri::command]
pub async fn local_create_symlink(target: String, link_path: String) -> Result<(), TerminalError> {
    off_main::run("create the link", move || {
        crate::files::local::create_symlink(&target, &link_path)
    })
    .await
}

/// Read a local file's contents as a UTF-8 string. Fails with a typed
/// `timeout` when the read has not finished after
/// [`LOCAL_CONTENT_READ_TIMEOUT`].
#[tauri::command]
pub async fn local_read_file(path: String) -> Result<String, TerminalError> {
    let target = path.clone();
    let limit = off_main::LOCAL_CONTENT_READ_TIMEOUT;
    off_main::run_within("read the file", &path, limit, move || {
        crate::files::local::read_file_content(&target)
    })
    .await
}

/// Read a local file's raw bytes for the editor (#8661), base64-encoded like
/// `session_read_file` (see `encode_file_bytes` in `commands::session`).
///
/// The editor decides from the bytes whether the file is text, binary or text
/// in another encoding, with the same check for local and remote files, and
/// keeps a byte order mark. Fails with a typed `timeout` when the read has not
/// finished after [`off_main::LOCAL_CONTENT_READ_TIMEOUT`].
#[tauri::command]
pub async fn local_read_file_bytes(path: String) -> Result<String, TerminalError> {
    let target = path.clone();
    let limit = off_main::LOCAL_CONTENT_READ_TIMEOUT;
    let bytes = off_main::run_within("read the file", &path, limit, move || {
        crate::files::local::read_file_bytes(&target)
    })
    .await?;
    Ok(crate::commands::session::encode_file_bytes(&bytes))
}

/// Get metadata (including size) for a single local file.
///
/// Backs the editor's large-file guard: the frontend
/// stats before reading so it can warn instead of freezing on a huge file.
/// Fails with a typed `timeout` when the path is still silent after
/// [`LOCAL_READ_TIMEOUT`].
#[tauri::command]
pub async fn local_stat(path: String) -> Result<FileEntry, TerminalError> {
    let target = path.clone();
    off_main::run_within(
        "read the file's details",
        &path,
        LOCAL_READ_TIMEOUT,
        move || crate::files::local::stat(&target),
    )
    .await
}

/// Write a string to a local file.
///
/// With `exclusive` the file must not exist yet (the file browser's "New
/// File", #5157); otherwise an existing file is overwritten.
#[tauri::command]
pub async fn local_write_file(
    path: String,
    content: String,
    exclusive: Option<bool>,
) -> Result<(), TerminalError> {
    off_main::run("write the file", move || {
        crate::files::local::write_file_content(&path, &content, exclusive.unwrap_or(false))
    })
    .await
}

/// Open a local folder in the OS file manager (Finder / Explorer / …).
///
/// Backs the file browser's "Open in File Manager" action (#2656). Only an
/// existing, absolute local **directory** is accepted — never a file — so the
/// webview cannot use it to launch a program; a launching bundle such as
/// `Foo.app` is revealed in its parent folder instead. This replaces the
/// blanket `opener:allow-open-path` capability (#3115); see
/// [`crate::files::open_folder`]. The check reads the folder, so it runs off
/// the main thread with the read time limit (#7306).
#[tauri::command]
pub async fn local_open_folder<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    path: String,
) -> Result<(), TerminalError> {
    use crate::files::open_folder::{resolve_folder_target, FolderTarget};
    use tauri_plugin_opener::OpenerExt;

    let requested = path.clone();
    let target = off_main::run_within("check the folder", &path, LOCAL_READ_TIMEOUT, move || {
        resolve_folder_target(&requested)
    })
    .await?;
    // Which folder the file manager was asked for: the evidence a "wrong folder
    // opened" report needs (#5290). Paths only, no file contents.
    tracing::info!(requested = %path, ?target, "opening in the file manager");
    let host = termihub_core::util::host_env::HostEnv::current();
    let opened = match target {
        // From the AppImage the file manager must not inherit the image's
        // environment, which the plugin's `xdg-open` would hand it (#7305).
        FolderTarget::Open(dir) if !host.is_unchanged() => {
            crate::files::open_folder::open_with_host_env(&dir, host).map_err(|e| e.to_string())
        }
        FolderTarget::Open(dir) => app
            .opener()
            .open_path(dir.to_string_lossy(), None::<&str>)
            .map_err(|e| e.to_string()),
        // Revealing goes over D-Bus on Linux: no child process.
        FolderTarget::Reveal(entry) => app
            .opener()
            .reveal_item_in_dir(entry)
            .map_err(|e| e.to_string()),
    };
    opened.map_err(|e| TerminalError::EditorError(format!("could not open the folder: {e}")))
}

/// Start watching a local file for external on-disk changes (#1620).
///
/// `watch_id` is an opaque per-editor-instance key the frontend also matches the
/// resulting `local-file-changed` events against; re-watching the same id
/// replaces the previous watch. Only local editor files are watched — remote
/// (SFTP / session) files never call this. Registering the watch resolves the
/// path and opens its folder, so it runs off the main thread (#7306).
#[tauri::command]
pub async fn watch_local_file(
    watch_id: String,
    path: String,
    app_handle: tauri::AppHandle,
) -> Result<(), TerminalError> {
    off_main::run("watch the file", move || {
        let manager = app_handle.state::<crate::files::watcher::FileWatchManager>();
        manager.watch(app_handle.clone(), watch_id, path)
    })
    .await
}

/// Stop watching a local file previously registered with [`watch_local_file`].
/// Unknown ids are a harmless no-op.
#[tauri::command]
pub fn unwatch_local_file(
    watch_id: String,
    manager: State<'_, crate::files::watcher::FileWatchManager>,
) {
    manager.unwatch(&watch_id);
}

/// Start watching a local directory for external on-disk changes (#1626).
///
/// `watch_id` is an opaque per-browser-instance key the frontend also matches
/// the resulting `local-dir-changed` events against; re-watching the same id
/// replaces the previous watch (used to re-target when the browsed directory
/// changes). Only the local file browser watches — remote (SFTP / session)
/// browsers use their own transports and never call this. Registering the
/// watch resolves the path and opens the folder, so it runs off the main
/// thread (#7306).
#[tauri::command]
pub async fn watch_local_dir(
    watch_id: String,
    path: String,
    app_handle: tauri::AppHandle,
) -> Result<(), TerminalError> {
    off_main::run("watch the folder", move || {
        let manager = app_handle.state::<crate::files::watcher::FileWatchManager>();
        manager.watch_dir(app_handle.clone(), watch_id, path)
    })
    .await
}

/// Stop watching a local directory previously registered with
/// [`watch_local_dir`]. Unknown ids are a harmless no-op.
#[tauri::command]
pub fn unwatch_local_dir(
    watch_id: String,
    manager: State<'_, crate::files::watcher::FileWatchManager>,
) {
    manager.unwatch(&watch_id);
}

// --- VS Code integration ---

/// How the upload of a remote file edited in VS Code ended (#7726).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum VscodeEditOutcome {
    /// Uploaded.
    Saved,
    /// No edits: nothing was uploaded.
    Unchanged,
    /// The file changed on the server: nothing was uploaded, the copy is kept.
    Conflict,
    /// The upload failed; the copy is kept when `localPath` is set.
    Failed,
}

/// The `vscode-edit-complete` event, also what `vscode_edit_upload` returns.
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct VscodeEditCompleteEvent {
    /// The edit, for a retry or an overwrite through `vscode_edit_upload`.
    edit_id: String,
    remote_path: String,
    /// Saved or unchanged.
    success: bool,
    outcome: VscodeEditOutcome,
    error: Option<String>,
    /// Where the kept copy is, when the upload did not happen.
    local_path: Option<String>,
}

impl VscodeEditCompleteEvent {
    fn new(session: &vscode_edit::EditSession, outcome: vscode_edit::EditOutcome) -> Self {
        use vscode_edit::EditOutcome as O;
        let (kind, error) = match outcome {
            O::Saved => (VscodeEditOutcome::Saved, None),
            O::Unchanged => (VscodeEditOutcome::Unchanged, None),
            O::Conflict => (VscodeEditOutcome::Conflict, None),
            O::Failed(e) => (VscodeEditOutcome::Failed, Some(e)),
        };
        let kept = matches!(
            kind,
            VscodeEditOutcome::Conflict | VscodeEditOutcome::Failed
        ) && session.local_path.exists();
        Self {
            edit_id: session.id.clone(),
            remote_path: session.remote_path.clone(),
            success: matches!(
                kind,
                VscodeEditOutcome::Saved | VscodeEditOutcome::Unchanged
            ),
            outcome: kind,
            error,
            local_path: kept.then(|| session.local_path.to_string_lossy().into_owned()),
        }
    }

    /// Whether the copy is kept, so a retry or an overwrite can still upload it.
    fn keeps_copy(&self) -> bool {
        self.local_path.is_some()
    }
}

/// Check if VS Code CLI (`code`) is available on PATH.
///
/// `code --version` starts VS Code's runtime, so the check runs off the main
/// thread, which would otherwise freeze every IPC call while it runs (#6423).
#[tauri::command]
pub async fn vscode_available() -> bool {
    crate::utils::blocking_probe::run_blocking_probe(
        "code --version",
        false,
        vscode::is_vscode_available,
    )
    .await
}

/// Open a local file in VS Code (fire-and-forget).
#[tauri::command]
pub fn vscode_open_local(path: String) -> Result<(), TerminalError> {
    vscode::open_in_vscode(&path).map_err(|e| TerminalError::EditorError(e.to_string()))
}

/// The folder the VS Code copies go to, made ready: owner-only in installed
/// mode, a folder of another user or a symlink refused (#7726).
pub(crate) fn vscode_edit_root() -> Result<std::path::PathBuf, TerminalError> {
    let mode = crate::utils::portable::detect_app_mode()
        .unwrap_or(crate::utils::portable::AppMode::Installed);
    let root = crate::utils::app_dirs::vscode_edit_dir(&mode, dirs::cache_dir());
    vscode_edit::prepare_root(&root, !mode.is_portable())
        .map_err(|e| TerminalError::EditorError(format!("{e:#}")))?;
    Ok(root)
}

/// Download `remote_path` from `browser` to an owner-only copy, open it in VS
/// Code with `--wait`, and upload it on close, emitting a
/// `vscode-edit-complete` event (#7726).
///
/// The upload is skipped for an unchanged copy, held back when the file
/// changed on the server since the download (a conflict the user resolves with
/// `vscode_edit_upload`), and goes through the whole-file save that renames a
/// partial over the file (#7725). A copy that was not uploaded is kept and
/// named in the event. Resolved from the session by
/// [`session_vscode_open_remote`](crate::commands::session::session_vscode_open_remote)
/// (#2307). The download is awaited here; the `--wait` and the upload run in a
/// spawned background task.
pub(crate) async fn open_remote_in_vscode(
    browser: std::sync::Arc<SftpFileBrowser>,
    remote_path: String,
    app_handle: tauri::AppHandle,
) -> Result<(), TerminalError> {
    let root = tokio::task::spawn_blocking(vscode_edit_root)
        .await
        .map_err(|e| TerminalError::EditorError(e.to_string()))??;
    let session = vscode_edit::begin(browser.as_ref(), &root, &remote_path)
        .await
        .map_err(|e| match e {
            vscode_edit::BeginError::Remote(e) => sftp_op_error(e),
            vscode_edit::BeginError::Local(e) => TerminalError::EditorError(e),
        })?;

    tauri::async_runtime::spawn(async move {
        let wait_path = session.local_path.to_string_lossy().into_owned();
        let wait_result =
            tokio::task::spawn_blocking(move || vscode::open_in_vscode_wait(&wait_path)).await;
        let outcome = match wait_result {
            Ok(Ok(())) => vscode_edit::finish(browser.as_ref(), &session, false).await,
            Ok(Err(e)) => abandon(&session, format!("VS Code error: {e}")),
            Err(e) => abandon(&session, format!("VS Code wait task failed: {e}")),
        };
        let event = settle(&app_handle, browser, session, outcome);
        let _ = app_handle.emit("vscode-edit-complete", event);
    });

    Ok(())
}

/// VS Code did not close normally: keep the copy only if it has edits.
fn abandon(session: &vscode_edit::EditSession, error: String) -> vscode_edit::EditOutcome {
    vscode_edit::abandon(session);
    vscode_edit::EditOutcome::Failed(error)
}

/// The event for `outcome`; a kept copy is held for `vscode_edit_upload`.
fn settle(
    app: &tauri::AppHandle,
    browser: std::sync::Arc<SftpFileBrowser>,
    session: vscode_edit::EditSession,
    outcome: vscode_edit::EditOutcome,
) -> VscodeEditCompleteEvent {
    let event = VscodeEditCompleteEvent::new(&session, outcome);
    if event.keeps_copy() {
        if let Some(pending) = app.try_state::<vscode_edit::PendingEdits>() {
            pending.hold(browser, session);
        }
    }
    event
}

/// Upload a VS Code copy kept after a failed or conflicting upload (#7726):
/// a retry checks the server's file first, as the first upload did; an
/// overwrite (`overwrite`) writes over the server's change. Returns the new
/// outcome; a copy that is still not uploaded stays held.
#[tauri::command]
pub async fn vscode_edit_upload(
    edit_id: String,
    overwrite: bool,
    pending: State<'_, vscode_edit::PendingEdits>,
    app_handle: tauri::AppHandle,
) -> Result<VscodeEditCompleteEvent, TerminalError> {
    let (browser, session) = pending.take(&edit_id).ok_or_else(|| {
        TerminalError::EditorError("This VS Code edit is no longer waiting to be saved".to_string())
    })?;
    let outcome = vscode_edit::finish(browser.as_ref(), &session, overwrite).await;
    Ok(settle(&app_handle, browser, session, outcome))
}

/// Clean the VS Code edit folder at start (#7726): copies a quit left behind
/// go, copies with edits the server does not have stay and are logged with
/// their place. Best effort; run off the main thread.
pub(crate) fn sweep_vscode_edits() {
    let root = match vscode_edit_root() {
        Ok(root) => root,
        Err(e) => {
            tracing::warn!("VS Code edit folder unusable: {e}");
            return;
        }
    };
    let report = vscode_edit::sweep(
        &root,
        std::process::id(),
        crate::utils::relaunch::process_alive,
    );
    for kept in &report.kept {
        tracing::warn!(path = %kept.display(), "Kept a VS Code copy with edits not saved to the server");
    }
    if report.removed > 0 {
        debug!(removed = report.removed, "Removed stale VS Code copies");
    }
}

// --- Native drag-out to the OS file manager (#3457) ---

/// Resolve the per-user drag-out staging root under the app cache dir.
fn drag_out_root(app: &tauri::AppHandle) -> Result<std::path::PathBuf, TerminalError> {
    app.path()
        .app_cache_dir()
        .map(|dir| dir.join(crate::files::drag_out::STAGING_DIR_NAME))
        .map_err(|e| TerminalError::InternalError(format!("could not resolve app cache dir: {e}")))
}

/// Create a private staging directory for a remote drag-out and return the local
/// target path for each entry (sanitized per segment: a hostile remote name can
/// never escape the directory). `entries` may describe a nested remote folder
/// tree (#3491); folders are created up front. The caller downloads each file
/// entry to its path, then starts the drag with [`drag_out_start`].
#[tauri::command]
pub fn drag_out_create_staging(
    entries: Vec<crate::files::drag_out::StagingEntry>,
    app: tauri::AppHandle,
    staging: State<'_, crate::files::drag_out::DragOutStaging>,
) -> Result<crate::files::drag_out::StagingDir, TerminalError> {
    let root = drag_out_root(&app)?;
    staging
        .create_tree(&root, &entries)
        .map_err(TerminalError::InvalidParams)
}

/// A live session's file browser as the remote side of a backend staging.
struct SessionStageSource<'a> {
    manager: &'a crate::session::manager::SessionManager,
    session_id: &'a str,
}

#[async_trait::async_trait]
impl crate::files::drag_out::StageSource for SessionStageSource<'_> {
    async fn list(&self, path: &str) -> Result<Vec<FileEntry>, String> {
        self.manager
            .list_files(self.session_id, path)
            .await
            .map_err(|e| e.to_string())
    }
    async fn read(&self, path: &str) -> Result<Vec<u8>, String> {
        self.manager
            .read_file(self.session_id, path)
            .await
            .map_err(|e| e.to_string())
    }
}

/// Stage the dragged rows of a byte-based session (Docker / remote agent — no
/// transfer queue) for a drag-out (#3491): the backend reads each file (and,
/// within bounds, each folder recursively) through the session and writes it
/// into a fresh staging directory it owns. The webview supplies only remote
/// paths and names — never a local destination. Returns the staging dir and
/// the local path of each dragged row; on failure the dir is discarded.
#[tauri::command]
pub async fn drag_out_stage_session(
    session_id: String,
    entries: Vec<crate::files::drag_out::SessionStageEntry>,
    app: tauri::AppHandle,
    manager: State<'_, crate::session::manager::SessionManager>,
    staging: State<'_, crate::files::drag_out::DragOutStaging>,
) -> Result<crate::files::drag_out::StagingDir, TerminalError> {
    debug!(
        session_id,
        count = entries.len(),
        "Staging session drag-out"
    );
    let root = drag_out_root(&app)?;
    let dir = staging
        .create_dir(&root)
        .map_err(TerminalError::InternalError)?;
    let source = SessionStageSource {
        manager: &manager,
        session_id: &session_id,
    };
    match crate::files::drag_out::stage_from_source(
        &source,
        &dir,
        &entries,
        crate::files::drag_out::StageLimits::default(),
    )
    .await
    {
        Ok(paths) => Ok(crate::files::drag_out::StagingDir {
            dir: dir.to_string_lossy().into_owned(),
            paths: paths
                .into_iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect(),
        }),
        Err(e) => {
            if let Err(discard) = staging.discard(&dir) {
                debug!("Could not discard failed session staging: {discard}");
            }
            Err(TerminalError::InternalError(e))
        }
    }
}

/// Delete a staging directory created by [`drag_out_create_staging`]. Paths this
/// process did not create are refused.
#[tauri::command]
pub fn drag_out_discard_staging(
    dir: String,
    staging: State<'_, crate::files::drag_out::DragOutStaging>,
) -> Result<(), TerminalError> {
    staging
        .discard(std::path::Path::new(&dir))
        .map_err(TerminalError::InvalidParams)
}

/// Start a native OS drag of existing local `paths` out of the calling window
/// and resolve with how it ended (`dropped` / `cancelled`). Only file paths are
/// accepted — never arbitrary pasteboard data — and each must be an existing
/// absolute path.
#[tauri::command]
pub async fn drag_out_start(
    paths: Vec<String>,
    window: tauri::Window,
    app: tauri::AppHandle,
) -> Result<crate::files::drag_out::DragOutResult, TerminalError> {
    let paths = crate::files::drag_out::validate_drag_paths(&paths)
        .map_err(TerminalError::InvalidParams)?;
    debug!(count = paths.len(), "Starting native drag-out");
    let (start_tx, start_rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
    let (done_tx, done_rx) = tokio::sync::oneshot::channel();
    // The drop callback is `Fn`, so hand the one-shot sender out exactly once.
    let done_tx = std::sync::Mutex::new(Some(done_tx));
    app.run_on_main_thread(move || {
        let started = crate::files::drag_out::start_native_drag(&window, paths, move |result| {
            if let Some(tx) = done_tx.lock().ok().and_then(|mut slot| slot.take()) {
                let _ = tx.send(result);
            }
        });
        let _ = start_tx.send(started);
    })
    .map_err(|e| TerminalError::InternalError(format!("could not reach the main thread: {e}")))?;
    start_rx
        .await
        .map_err(|_| TerminalError::InternalError("drag-out start was dropped".to_string()))?
        .map_err(|e| {
            // Logged as well as returned: the toast alone left no trace in the
            // app log when every Windows drag-out was refused (#7800).
            warn!("Native drag-out could not start: {e}");
            TerminalError::InternalError(format!("could not start drag: {e}"))
        })?;
    done_rx
        .await
        .map_err(|_| TerminalError::InternalError("drag-out ended without a result".to_string()))
}

#[cfg(test)]
#[path = "files_tests.rs"]
mod files_tests;
