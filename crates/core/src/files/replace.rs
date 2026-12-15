//! Replacing a file in one step on a filesystem path (#7299, #7361).
//!
//! An upload that writes straight into its destination truncates it at the
//! first byte, so a cancel, a failure or a lost connection leaves neither the
//! old file nor the new one. A writer that can rename therefore writes a
//! hidden sibling ([`partial_path`](super::partial::partial_path)) and moves
//! it over the destination once every byte has arrived:
//!
//! - [`fs_replace_plan`] decides, before any byte is written, whether the
//!   destination can be replaced that way ([`ReplacePlan`]);
//! - [`fs_replace_file`] does the final move, giving the partial the
//!   permission bits of the file it replaces.
//!
//! This is what an agent runs for `connection.files.rename` with
//! `replace: true` on its host's own filesystem. The destination is written
//! in place, as before, when:
//!
//! - it is a symbolic link (a rename would replace the link, not the file it
//!   points at), a directory or a special file;
//! - it has more than one hard link (a rename would split it from its other
//!   names);
//! - it is not writable (a rename would get around its write protection);
//! - its folder does not let us create the partial.

use std::path::{Path, PathBuf};

use super::ranged::io_error;
use crate::errors::FileError;

/// How an upload to a remote path writes it (#7299).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReplacePlan {
    /// Write the partial beside the destination, then move it over the
    /// destination in one step.
    Staged,
    /// Write the destination itself. `existed`: a file was there when the
    /// upload was planned, so a stopped upload may leave it partly written,
    /// and a cancel must not remove it.
    InPlace { existed: bool },
}

/// The number of names a file has.
#[cfg(unix)]
fn links(meta: &std::fs::Metadata) -> u64 {
    use std::os::unix::fs::MetadataExt;
    meta.nlink()
}

/// The number of names a file has. Not read off Unix: taken as one.
#[cfg(not(unix))]
fn links(_meta: &std::fs::Metadata) -> u64 {
    1
}

/// Whether a rename may take the place of the entry `meta` describes: a
/// regular file with no other name.
fn replaceable(meta: &std::fs::Metadata) -> bool {
    meta.file_type().is_file() && links(meta) <= 1
}

/// Open `path` for writing without following a symbolic link in its place.
fn open_no_follow(path: &Path, create: bool) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(create).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    options.open(path)
}

fn plan_sync(dest: &Path, partial: &Path) -> ReplacePlan {
    let existed = match std::fs::symlink_metadata(dest) {
        Ok(meta) => {
            // A file we may not write is not replaced by a rename either.
            if !replaceable(&meta) || open_no_follow(dest, false).is_err() {
                return ReplacePlan::InPlace { existed: true };
            }
            true
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
        // Not knowing what is there, never move anything over it.
        Err(_) => return ReplacePlan::InPlace { existed: true },
    };
    // Something that is not our partial holds its name.
    if std::fs::symlink_metadata(partial).is_ok_and(|meta| !replaceable(&meta)) {
        return ReplacePlan::InPlace { existed };
    }
    // The folder must let us create the partial. A resumed upload's partial
    // is kept (no truncate).
    match open_no_follow(partial, true) {
        Ok(_) => ReplacePlan::Staged,
        Err(_) => ReplacePlan::InPlace { existed },
    }
}

/// Decide how an upload to `dest` writes it, before any byte is written
/// (#7361). `partial` is the hidden sibling a staged upload writes; it is
/// created (empty, or kept when a resumed upload already wrote it) to prove
/// the folder lets us.
///
/// Never fails: anything it cannot establish falls back to the in-place
/// write every upload used before.
pub async fn fs_replace_plan(dest: PathBuf, partial: PathBuf) -> ReplacePlan {
    tokio::task::spawn_blocking(move || plan_sync(&dest, &partial))
        .await
        .unwrap_or(ReplacePlan::InPlace { existed: true })
}

fn replace_sync(partial: &Path, dest: &Path, label: &str) -> Result<(), FileError> {
    let part = std::fs::symlink_metadata(partial)
        .map_err(|e| io_error(e, &partial.display().to_string()))?;
    if !part.file_type().is_file() {
        return Err(FileError::OperationFailed(format!(
            "{}: not a regular file; refusing to move it over {label}",
            partial.display()
        )));
    }
    match std::fs::symlink_metadata(dest) {
        // What the plan ruled out may have appeared since.
        Ok(meta) if !replaceable(&meta) => return Err(FileError::NotSupported),
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(io_error(e, label)),
    }
    super::partial::promote_sync(partial, dest).map_err(|e| io_error(e, label))
}

/// Move the finished partial `partial` over `dest` in one step (#7361):
/// `rename(2)` within one folder, after giving the partial the permission
/// bits of the file it replaces (a file written in place would have kept
/// them). `label` names the destination in errors.
///
/// Answers [`FileError::NotSupported`] without touching anything when `dest`
/// has become a symbolic link, a directory, a special file or a file with
/// another hard link. On any error `dest` is unchanged and `partial` is still
/// there.
pub async fn fs_replace_file(
    partial: PathBuf,
    dest: PathBuf,
    label: String,
) -> Result<(), FileError> {
    tokio::task::spawn_blocking(move || replace_sync(&partial, &dest, &label))
        .await
        .map_err(|e| FileError::OperationFailed(e.to_string()))?
}

#[cfg(test)]
#[path = "replace_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "replace_write_tests.rs"]
mod write_tests;
