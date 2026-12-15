//! Saving a backup file to the path the user picked (#7671).
//!
//! The backup is often the user's only copy of their setup, kept on a USB
//! stick or network share and re-exported over the same file. So the save is
//! never a truncate-then-write:
//!
//! 1. the text must be a backup ([`restore::header`]) before anything is
//!    written;
//! 2. it is written to a temp file next to the target and flushed to disk;
//! 3. the temp file is read back and must match byte for byte and parse as a
//!    backup — only then does it replace the target (an atomic rename, with
//!    the folder synced where the platform supports it);
//! 4. the target is read back once more.
//!
//! Any failure up to step 3 leaves the file that was there byte-identical.
//!
//! An encrypted backup is always private to the user (`0600` on Unix); an
//! unencrypted one keeps the mode of the file it replaces, and a new file
//! starts private.

use std::path::Path;

use termihub_core::util::persist::write_atomic_verified;

use super::restore;
use crate::credential::vault::VaultError;

fn other(message: String) -> VaultError {
    VaultError::Other { message }
}

fn file_name(path: &Path) -> String {
    crate::utils::fs::file_name_of(&path.to_string_lossy())
}

/// Refuse a path the save dialog did not hand out: the command writes only
/// where the user just chose to save, never an arbitrary path from the webview.
///
/// `granted` is whether the fs scope allows `path`, which the dialog plugin
/// extends with the picked file.
///
/// # Errors
///
/// [`VaultError::Other`] when `path` is relative or was not granted.
pub fn ensure_dialog_path(path: &Path, granted: bool) -> Result<(), VaultError> {
    if !path.is_absolute() || !granted {
        return Err(other(format!(
            "termiHub can only save the backup where you chose in the save dialog, not to {}.",
            path.display()
        )));
    }
    Ok(())
}

/// Check that the file at `path` holds exactly `expected` and is a readable
/// backup.
///
/// # Errors
///
/// [`VaultError::Other`] when the file cannot be read, differs from
/// `expected`, or does not parse as a backup.
pub fn verify_written(path: &Path, expected: &str) -> Result<(), VaultError> {
    let written = std::fs::read(path)
        .map_err(|e| other(format!("the saved file could not be read back: {e}")))?;
    if written != expected.as_bytes() {
        return Err(other(format!(
            "the saved file did not read back the same ({} of {} bytes)",
            written.len(),
            expected.len()
        )));
    }
    let text = std::str::from_utf8(&written)
        .map_err(|_| other("the saved file is not valid text".to_string()))?;
    restore::header(text)
        .map_err(|e| other(format!("the saved file is not a readable backup: {e}")))?;
    Ok(())
}

/// Save `json` (a backup's text) to `path` atomically and verified.
///
/// # Errors
///
/// [`VaultError`] when `json` is not a backup, or [`VaultError::Other`] naming
/// the failed step. Unless the error says otherwise, any file at `path` is
/// left unchanged.
pub fn save_backup_file(path: &Path, json: &str) -> Result<(), VaultError> {
    save_backup_file_with(path, json, verify_written)
}

/// [`save_backup_file`] with the check of the temp file injected, so a test
/// can stage a torn write between the write and the check.
pub(super) fn save_backup_file_with(
    path: &Path,
    json: &str,
    verify: impl FnOnce(&Path, &str) -> Result<(), VaultError>,
) -> Result<(), VaultError> {
    let header = restore::header(json)?;
    let name = file_name(path);
    let mut verify_error = None;
    let written = write_atomic_verified(path, json, !header.encrypted, |tmp| {
        verify(tmp, json).map_err(|e| {
            let message = e.to_string();
            verify_error = Some(e);
            std::io::Error::other(message)
        })
    });
    if let Err(e) = written {
        let reason = verify_error.map_or_else(|| e.to_string(), |v| v.to_string());
        return Err(other(format!(
            "Could not save the backup to {name}: {reason}. The file that was there is left \
             unchanged."
        )));
    }
    verify_written(path, json).map_err(|e| {
        other(format!(
            "The backup was saved to {name}, but reading it back failed: {e}. Save it again, or \
             to another place."
        ))
    })
}
