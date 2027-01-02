//! Saving a file to the path the user picked in a save dialog, atomically and
//! verified (#7671, #7687).
//!
//! The webview's `writeTextFile` truncates the target before it writes, so a
//! crash, a full disk or a dropped network share leaves a partial file over
//! the user's previous one. Exports are often re-saved over the same file, so
//! every save of a user-chosen file that matters goes through here instead:
//!
//! 1. the text passes a format check before anything is written;
//! 2. it is written to a temp file next to the target and flushed to disk;
//! 3. the temp file is read back and must match byte for byte and pass the
//!    format check — only then does it replace the target (an atomic rename,
//!    with the folder synced where the platform supports it);
//! 4. the target is read back once more.
//!
//! Any failure up to step 3 leaves the file that was there byte-identical.
//!
//! The backup save ([`crate::backup::save`]) uses [`save_verified`] with its
//! own format check; [`save_export_file`] is the JSON export save and
//! [`save_text_file`] the plain-text one (#10200), both behind the
//! `save_export_file` command.

use std::path::Path;

use termihub_core::util::persist::write_atomic_verified;

/// Which permissions the saved file gets.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SaveMode {
    /// Always private to the user (`0600` on Unix): the file may carry
    /// secrets, even encrypted ones.
    Private,
    /// Keep the mode of the file it replaces; a new file starts private.
    KeepElsePrivate,
    /// Keep the mode of the file it replaces; a new file is readable by others
    /// (`0644` on Unix), as a file the webview wrote used to be. For files
    /// that are meant to be shared, such as an external connection file.
    KeepElseShared,
}

/// Why a [`save_verified`] failed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SaveFailure {
    /// Nothing replaced the target: the file that was there is unchanged.
    NotSaved(String),
    /// The new file replaced the target but did not read back as written.
    ReadBackFailed(String),
}

/// The file name of `path`, for messages.
pub fn file_name(path: &Path) -> String {
    crate::utils::fs::file_name_of(&path.to_string_lossy())
}

/// Refuse a path the save dialog did not hand out: a save command writes only
/// where the user just chose to save, never an arbitrary path from the
/// webview.
///
/// `granted` is whether the fs scope allows `path`, which the dialog plugin
/// extends with the picked file.
///
/// # Errors
///
/// A message when `path` is relative or was not granted.
pub fn ensure_dialog_path(path: &Path, granted: bool) -> Result<(), String> {
    if !path.is_absolute() || !granted {
        return Err(format!(
            "termiHub can only save where you chose in the save dialog, not to {}.",
            path.display()
        ));
    }
    Ok(())
}

/// Check that the file at `path` holds exactly `expected`.
///
/// # Errors
///
/// A message when the file cannot be read or differs from `expected`.
pub fn read_back(path: &Path, expected: &str) -> Result<(), String> {
    let written =
        std::fs::read(path).map_err(|e| format!("the saved file could not be read back: {e}"))?;
    if written != expected.as_bytes() {
        return Err(format!(
            "the saved file did not read back the same ({} of {} bytes)",
            written.len(),
            expected.len()
        ));
    }
    Ok(())
}

/// Write `text` to `path` atomically, check the temp file with `verify`
/// before it replaces `path`, then read `path` back.
///
/// The caller checks the text's format before calling this.
///
/// # Errors
///
/// [`SaveFailure::NotSaved`] when the write or `verify` failed (the old file is
/// unchanged), [`SaveFailure::ReadBackFailed`] when the replaced file did not
/// read back as `text`.
pub fn save_verified(
    path: &Path,
    text: &str,
    mode: SaveMode,
    verify: impl FnOnce(&Path, &str) -> Result<(), String>,
) -> Result<(), SaveFailure> {
    let new_file_shared = mode == SaveMode::KeepElseShared && !path.exists();
    let mut verify_error = None;
    let written = write_atomic_verified(path, text, mode != SaveMode::Private, |tmp| {
        if let Err(e) = verify(tmp, text) {
            let io = std::io::Error::other(e.clone());
            verify_error = Some(e);
            return Err(io);
        }
        if new_file_shared {
            make_shared(tmp)?;
        }
        Ok(())
    });
    if let Err(e) = written {
        return Err(SaveFailure::NotSaved(
            verify_error.unwrap_or_else(|| e.to_string()),
        ));
    }
    read_back(path, text).map_err(SaveFailure::ReadBackFailed)
}

#[cfg(unix)]
fn make_shared(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o644))
}

#[cfg(not(unix))]
fn make_shared(_path: &Path) -> std::io::Result<()> {
    Ok(())
}

fn check_json(text: &str) -> Result<(), String> {
    serde_json::from_str::<serde_json::Value>(text)
        .map(|_| ())
        .map_err(|e| format!("it is not valid JSON ({e})"))
}

/// Check that the file at `path` holds exactly `expected` and is valid JSON.
///
/// # Errors
///
/// A message when the file cannot be read, differs from `expected`, or is not
/// JSON.
pub fn verify_written(path: &Path, expected: &str) -> Result<(), String> {
    read_back(path, expected)?;
    check_json(expected).map_err(|e| format!("the saved file is not readable: {e}"))
}

/// Save `text` (a JSON export) to `path` atomically and verified.
///
/// # Errors
///
/// A message for the user naming the failed step. Unless it says otherwise,
/// any file at `path` is left unchanged.
pub fn save_export_file(path: &Path, text: &str, mode: SaveMode) -> Result<(), String> {
    save_export_file_with(path, text, mode, verify_written)
}

/// [`save_export_file`] with the check of the temp file injected, so a test
/// can stage a torn write between the write and the check.
pub(crate) fn save_export_file_with(
    path: &Path,
    text: &str,
    mode: SaveMode,
    verify: impl FnOnce(&Path, &str) -> Result<(), String>,
) -> Result<(), String> {
    let name = file_name(path);
    check_json(text).map_err(|e| {
        format!("Could not save {name}: {e}. The file that was there is left unchanged.")
    })?;
    save_verified(path, text, mode, verify).map_err(|failure| failure_message(&name, failure))
}

/// Save `text` (a plain-text export such as a CSV, a log or an HTML page) to
/// `path` atomically and verified (#10200). There is no format to check: the
/// read-back alone verifies it.
///
/// # Errors
///
/// A message for the user naming the failed step. Unless it says otherwise,
/// any file at `path` is left unchanged.
pub fn save_text_file(path: &Path, text: &str, mode: SaveMode) -> Result<(), String> {
    save_text_file_with(path, text, mode, read_back)
}

/// [`save_text_file`] with the check of the temp file injected, so a test can
/// stage a torn write between the write and the check.
pub(crate) fn save_text_file_with(
    path: &Path,
    text: &str,
    mode: SaveMode,
    verify: impl FnOnce(&Path, &str) -> Result<(), String>,
) -> Result<(), String> {
    let name = file_name(path);
    save_verified(path, text, mode, verify).map_err(|failure| failure_message(&name, failure))
}

/// The user's message for a failed save of the file named `name`.
fn failure_message(name: &str, failure: SaveFailure) -> String {
    match failure {
        SaveFailure::NotSaved(reason) => {
            format!("Could not save {name}: {reason}. The file that was there is left unchanged.")
        }
        SaveFailure::ReadBackFailed(reason) => format!(
            "{name} was saved, but reading it back failed: {reason}. Save it again, or to \
             another place."
        ),
    }
}

#[cfg(test)]
#[path = "export_save_tests.rs"]
mod tests;
