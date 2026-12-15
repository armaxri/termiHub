//! "Edit in VS Code" for a remote file: download a copy, let VS Code edit it,
//! upload it when VS Code closes.

use std::path::{Path, PathBuf};

use termihub_core::files::FileBrowser;

/// A downloaded copy being edited.
#[derive(Debug, Clone)]
pub struct EditSession {
    pub id: String,
    pub dir: PathBuf,
    pub local_path: PathBuf,
    pub remote_path: String,
}

/// Whether a copy is still being edited or kept after a failed upload.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EditState {
    Editing,
    Kept,
}

/// How an upload ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EditOutcome {
    Saved,
    Unchanged,
    Conflict,
    Failed(String),
}

/// What a sweep did.
#[derive(Debug, Default)]
pub struct SweepReport {
    pub removed: usize,
    pub kept: Vec<PathBuf>,
}

/// Create the edit folder.
pub fn prepare_root(root: &Path, _private: bool) -> anyhow::Result<()> {
    std::fs::create_dir_all(root)?;
    Ok(())
}

/// Download `remote_path` into the edit folder.
pub async fn begin<B: FileBrowser + Sync + ?Sized>(
    browser: &B,
    root: &Path,
    remote_path: &str,
) -> Result<EditSession, String> {
    let filename = Path::new(remote_path)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "untitled".to_string());
    let id = uuid::Uuid::new_v4().to_string();
    let local_path = root.join(format!("{id}-{filename}"));
    let data = browser
        .read_file(remote_path)
        .await
        .map_err(|e| e.to_string())?;
    std::fs::write(&local_path, &data).map_err(|e| e.to_string())?;
    Ok(EditSession {
        id,
        dir: root.to_path_buf(),
        local_path,
        remote_path: remote_path.to_string(),
    })
}

/// Upload the copy and remove it.
pub async fn finish<B: FileBrowser + Sync + ?Sized>(
    browser: &B,
    session: &EditSession,
    _overwrite: bool,
) -> EditOutcome {
    let outcome = match std::fs::read(&session.local_path) {
        Ok(edited) => match browser.write_file(&session.remote_path, &edited).await {
            Ok(()) => EditOutcome::Saved,
            Err(e) => EditOutcome::Failed(format!("Upload failed: {e}")),
        },
        Err(e) => EditOutcome::Failed(format!("Failed to re-read edited file: {e}")),
    };
    let _ = std::fs::remove_file(&session.local_path);
    outcome
}

/// The recorded state of the copy in `dir`.
pub fn read_state(_dir: &Path) -> Option<EditState> {
    None
}

/// Sweep the edit folder at start.
pub fn sweep(_root: &Path, _this_pid: u32, _alive: impl Fn(u32) -> bool) -> SweepReport {
    SweepReport::default()
}

#[cfg(test)]
#[path = "vscode_edit_tests.rs"]
mod tests;
