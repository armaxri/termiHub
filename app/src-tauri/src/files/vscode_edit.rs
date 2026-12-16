//! "Edit in VS Code" for a remote file (#7726): download a copy, let VS Code
//! edit it, and upload it when VS Code closes.
//!
//! Each edit gets its own owner-only folder `<root>/<id>/` holding the copy
//! (under the remote file's own name, `0600`) and a record,
//! `RECORD_FILE`, of where it came from and what the server held then:
//!
//! - an unchanged copy is not uploaded;
//! - a file that changed on the server (or was deleted) since the download is
//!   a `EditOutcome::Conflict`: nothing is written until the user says so;
//! - the upload goes through the file browser's whole-file save, which writes
//!   a partial and renames it over the file (#7725), so a dropped upload never
//!   leaves the server's file truncated;
//! - a copy whose upload failed, or that conflicts, is kept and marked
//!   `EditState::Kept`, so the edits are never lost;
//! - `sweep` runs at start and removes the copies a quit left behind,
//!   keeping every copy with edits that never reached the server.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use termihub_core::backends::ssh::SftpFileBrowser;
use termihub_core::errors::FileError;
use termihub_core::files::FileBrowser;

use crate::utils::private_dir::{ensure_private_dir, write_private_file};

/// The record in each edit's folder.
pub const RECORD_FILE: &str = ".termihub-edit.json";

/// Name of the edit folder in errors.
const WHAT: &str = "VS Code edit folder";

/// A downloaded copy being edited.
#[derive(Debug, Clone)]
pub struct EditSession {
    /// The edit's id, also its folder's name.
    pub id: String,
    /// The edit's own folder.
    pub dir: PathBuf,
    /// The copy VS Code edits.
    pub local_path: PathBuf,
    /// The file on the server.
    pub remote_path: String,
    record: Record,
}

/// Whether a copy is still open in VS Code or kept with edits the server does
/// not have.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum EditState {
    /// VS Code has it open; the edit's process uploads it when VS Code closes.
    Editing,
    /// Its upload failed or conflicted: kept until the user saves it.
    Kept,
}

/// What the edit folder records about a copy.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    remote_path: String,
    file_name: String,
    state: EditState,
    /// The process that started the edit.
    pid: u32,
    /// SHA-256 of the downloaded bytes, hex.
    sha256: String,
    /// The server's size and modification time at the download.
    remote_size: u64,
    remote_modified: String,
}

/// How an upload ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EditOutcome {
    /// Uploaded; the copy is gone.
    Saved,
    /// The copy had no edits: nothing was uploaded, the copy is gone.
    Unchanged,
    /// The server's file changed (or went away) since the download: nothing
    /// was uploaded, the copy is kept.
    Conflict,
    /// The upload (or a step before it) failed: the copy is kept when it
    /// still exists.
    Failed(String),
}

/// What a `sweep` did.
#[derive(Debug, Default)]
pub struct SweepReport {
    /// Copies (and stray entries) removed.
    pub removed: usize,
    /// Copies kept because they hold edits the server does not have.
    pub kept: Vec<PathBuf>,
}

/// Create the edit folder `root`. With `private` (installed mode) it and its
/// parent must be owner-only folders of the current user; one that is a
/// symlink or belongs to someone else is refused. Portable mode skips that:
/// its folder lives on the user's own medium, maybe without Unix permissions.
pub fn prepare_root(root: &Path, private: bool) -> anyhow::Result<()> {
    if !private {
        return std::fs::create_dir_all(root).map_err(Into::into);
    }
    if let Some(parent) = root.parent() {
        ensure_private_dir(parent, WHAT)?;
    }
    ensure_private_dir(root, WHAT)
}

/// Why [`begin`] made no copy.
#[derive(Debug)]
pub enum BeginError {
    /// The server refused the stat or the download.
    Remote(FileError),
    /// The local copy could not be written.
    Local(String),
}

/// Download `remote_path` into a new folder under `root` (made by
/// [`prepare_root`]) and record what the server held.
pub async fn begin<B: FileBrowser + Sync + ?Sized>(
    browser: &B,
    root: &Path,
    remote_path: &str,
) -> Result<EditSession, BeginError> {
    let entry = browser
        .stat(remote_path)
        .await
        .map_err(BeginError::Remote)?;
    let data = browser
        .read_file(remote_path)
        .await
        .map_err(BeginError::Remote)?;
    let file_name = Path::new(remote_path)
        .file_name()
        .map(|n| crate::files::drag_out::sanitize_staged_name(&n.to_string_lossy()))
        .unwrap_or_else(|| "untitled".to_string());
    let id = uuid::Uuid::new_v4().to_string();
    let dir = root.join(&id);
    let session = EditSession {
        local_path: dir.join(&file_name),
        remote_path: remote_path.to_string(),
        record: Record {
            remote_path: remote_path.to_string(),
            file_name,
            state: EditState::Editing,
            pid: std::process::id(),
            sha256: sha256_hex(&data),
            remote_size: entry.size,
            remote_modified: entry.modified,
        },
        dir,
        id,
    };
    let staged = session.clone();
    tokio::task::spawn_blocking(move || stage(&staged, &data))
        .await
        .map_err(|e| BeginError::Local(e.to_string()))?
        .inspect_err(|_| {
            let _ = std::fs::remove_dir_all(&session.dir);
        })
        .map_err(|e| BeginError::Local(format!("Couldn't write the local copy: {e}")))?;
    Ok(session)
}

/// Create the edit's own folder (owner-only, new) with the copy and its record.
fn stage(session: &EditSession, data: &[u8]) -> std::io::Result<()> {
    #[cfg(unix)]
    let builder = {
        use std::os::unix::fs::DirBuilderExt;
        let mut builder = std::fs::DirBuilder::new();
        builder.mode(0o700);
        builder
    };
    #[cfg(not(unix))]
    let builder = std::fs::DirBuilder::new();
    builder.create(&session.dir)?;
    write_private_file(&session.local_path, data)?;
    write_record(&session.dir, &session.record)
}

/// Upload the edited copy, unless it is unchanged or (without `overwrite`) the
/// server's file changed since the download. The copy is removed once the
/// server has it, and kept otherwise.
pub async fn finish<B: FileBrowser + Sync + ?Sized>(
    browser: &B,
    session: &EditSession,
    overwrite: bool,
) -> EditOutcome {
    let edited = match tokio::fs::read(&session.local_path).await {
        Ok(edited) => edited,
        Err(e) => return keep(session, format!("Couldn't read the edited copy: {e}")),
    };
    if !overwrite && sha256_hex(&edited) == session.record.sha256 {
        remove(&session.dir);
        return EditOutcome::Unchanged;
    }
    if !overwrite {
        match browser.stat(&session.remote_path).await {
            Ok(now)
                if now.size == session.record.remote_size
                    && now.modified == session.record.remote_modified => {}
            Ok(_) | Err(FileError::NotFound(_)) => {
                mark_kept(session);
                return EditOutcome::Conflict;
            }
            Err(e) => {
                return keep(
                    session,
                    format!("Couldn't check the file on the server: {e}"),
                )
            }
        }
    }
    // The whole-file save writes a partial and renames it over the file
    // (`SftpFileBrowser::save_replacing`, #7725).
    match browser.write_file(&session.remote_path, &edited).await {
        Ok(()) => {
            remove(&session.dir);
            EditOutcome::Saved
        }
        Err(e) => keep(session, format!("Upload failed: {e}")),
    }
}

/// VS Code ended without a normal close: keep the copy if it has edits,
/// remove it otherwise. Returns whether it was kept.
pub fn abandon(session: &EditSession) -> bool {
    match std::fs::read(&session.local_path) {
        Ok(data) if sha256_hex(&data) == session.record.sha256 => {
            remove(&session.dir);
            false
        }
        Ok(_) => {
            mark_kept(session);
            true
        }
        Err(_) => {
            remove(&session.dir);
            false
        }
    }
}

/// The recorded state of the copy in `dir`, `None` without a readable record.
pub fn read_state(dir: &Path) -> Option<EditState> {
    read_record(dir).map(|r| r.state)
}

/// Clean the edit folder at start (#7726): remove every copy without edits
/// whose edit is over (its process `this_pid` replaced, or not `alive`), and
/// anything without a record; keep, and mark kept, every copy with edits the
/// server does not have. An edit of another running termiHub is left alone.
pub fn sweep(root: &Path, this_pid: u32, alive: impl Fn(u32) -> bool) -> SweepReport {
    let mut report = SweepReport::default();
    let Ok(entries) = std::fs::read_dir(root) else {
        return report;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        let record = if is_dir { read_record(&path) } else { None };
        let Some(record) = record else {
            remove_entry(&path, is_dir);
            report.removed += 1;
            continue;
        };
        let local = path.join(&record.file_name);
        match record.state {
            EditState::Kept => report.kept.push(local),
            EditState::Editing if record.pid != this_pid && alive(record.pid) => {}
            EditState::Editing => {
                let changed = std::fs::read(&local)
                    .map(|data| sha256_hex(&data) != record.sha256)
                    .unwrap_or(false);
                if changed {
                    let kept = Record {
                        state: EditState::Kept,
                        ..record
                    };
                    if let Err(e) = write_record(&path, &kept) {
                        tracing::warn!(dir = %path.display(), "Could not mark a VS Code copy kept: {e}");
                    }
                    report.kept.push(local);
                } else {
                    remove_entry(&path, true);
                    report.removed += 1;
                }
            }
        }
    }
    report
}

/// Mark the copy kept and report `error` as a failure.
fn keep(session: &EditSession, error: String) -> EditOutcome {
    mark_kept(session);
    EditOutcome::Failed(error)
}

fn mark_kept(session: &EditSession) {
    let record = Record {
        state: EditState::Kept,
        ..session.record.clone()
    };
    if let Err(e) = write_record(&session.dir, &record) {
        tracing::warn!(dir = %session.dir.display(), "Could not mark a VS Code copy kept: {e}");
    }
}

fn write_record(dir: &Path, record: &Record) -> std::io::Result<()> {
    let json = serde_json::to_vec_pretty(record).map_err(std::io::Error::other)?;
    termihub_core::util::persist::write_atomic(&dir.join(RECORD_FILE), json)
}

fn read_record(dir: &Path) -> Option<Record> {
    let raw = std::fs::read(dir.join(RECORD_FILE)).ok()?;
    serde_json::from_slice(&raw).ok()
}

fn remove(dir: &Path) {
    remove_entry(dir, true);
}

fn remove_entry(path: &Path, is_dir: bool) {
    let result = if is_dir {
        std::fs::remove_dir_all(path)
    } else {
        std::fs::remove_file(path)
    };
    if let Err(e) = result {
        tracing::debug!(path = %path.display(), "Could not remove a VS Code copy: {e}");
    }
}

fn sha256_hex(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}

/// A kept edit and the browser to upload it through.
pub type PendingEdit = (Arc<SftpFileBrowser>, EditSession);

/// Edits whose copy was kept after a failed or conflicting upload, by id:
/// what a retry or an overwrite of the `vscode_edit_upload` command picks up
/// (#7726). Gone at exit; the copies on disk stay and the start `sweep`
/// keeps them.
#[derive(Default)]
pub struct PendingEdits(Mutex<HashMap<String, PendingEdit>>);

impl PendingEdits {
    /// Hold `session` for a later upload through `browser`.
    pub fn hold(&self, browser: Arc<SftpFileBrowser>, session: EditSession) {
        self.lock().insert(session.id.clone(), (browser, session));
    }

    /// Take the edit `id` out, so two uploads of it never run at once.
    pub fn take(&self, id: &str) -> Option<PendingEdit> {
        self.lock().remove(id)
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, PendingEdit>> {
        // A panic while holding the map leaves it usable: it only maps ids.
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
#[path = "vscode_edit_tests.rs"]
mod tests;
