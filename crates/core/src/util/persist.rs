//! The shared persistence-safety layer for every JSON store
//! (#4334): atomic writes, the schema-version gate and the
//! corrupt-file backup.
//!
//! The desktop (`src-tauri::utils::{fs, migrate}`), the agent
//! (`agent::{fs, store_version}`) and the plugin stores in
//! `crate::plugin` all link this one implementation, so a fix to any of
//! these rules reaches every store at once.
//!
//! * [`write_atomic`] — temp file in the **same directory** (unique name), the
//!   bytes fsynced, then renamed over the target and the directory fsynced. A
//!   crash leaves either the complete old file or the complete new one, and
//!   two concurrent writers never share a temp file. A symlink is written
//!   *through*, never replaced. On Windows a reader briefly holding the
//!   target open is waited out instead of failing the write (#6353). [`write_atomic_keeping_mode`] is the variant
//!   for a file the user owns (an external connection file): it keeps the
//!   file's permissions and, where allowed, its owner and group.
//! * [`read_version`] / [`check_version`] / [`guard_not_newer`] — the
//!   downgrade gate: a file written by a newer schema is never overwritten.
//! * [`backup_corrupt`] / [`backup_corrupt_file`] — copy a corrupt store to the
//!   first free `<file>.bak`, `<file>.bak.1`, … so no earlier backup is ever
//!   clobbered.
//! * [`prepare_overwrite`] — the one check a store runs before it replaces
//!   its file: refuse a newer file, refuse a corrupt file that could not be
//!   backed up, and back up a corrupt file before it is replaced.
//!
//! `version` is read flexibly — a JSON string (`"2"`) or a number (`2`) — and a
//! file without one is the baseline [`ASSUMED_VERSION`].

use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::de::DeserializeOwned;
use serde_json::Value;
use tempfile::NamedTempFile;

/// The schema version assumed for a file with no readable `version` field,
/// so a legacy, pre-versioning file still loads.
pub const ASSUMED_VERSION: u32 = 1;

/// How many corrupt-store backups (`<name>.bak`, `<name>.bak.1`, …) are kept
/// per file. Once every slot is taken a new corruption cannot be backed up,
/// and callers then leave the live file untouched rather than overwrite an
/// earlier backup.
pub const MAX_CORRUPT_BACKUPS: usize = 20;

/// A persisted store was written by a **newer** schema version than this
/// binary supports. Returned on load (the file is then left intact) and by
/// [`guard_not_newer`] to refuse a save that would overwrite it.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error(
    "{store} was written by a newer version of termiHub (schema v{found}, this build supports \
     v{supported}); refusing to overwrite it to avoid data loss"
)]
pub struct NewerVersionError {
    /// Diagnostic name of the store (e.g. `"workspaces.json"`).
    pub store: &'static str,
    /// The schema version found on disk.
    pub found: u32,
    /// The newest schema version this binary understands.
    pub supported: u32,
}

/// Atomically replace `path` with `contents`.
///
/// The bytes go to a uniquely named temporary file in the target's directory
/// (so the rename stays on one filesystem and concurrent writers never share a
/// temp file), are flushed to disk with `sync_all`, and only then is the temp
/// file renamed over the target; the directory is then synced too, so the
/// rename itself survives a power loss. A crash, power loss or full disk
/// mid-write may leave a stray temp file but never a truncated `path`. A plain
/// [`std::fs::write`] truncates the destination before writing, so an
/// interrupted write loses the saved data (#2318, #2366).
///
/// **A symlink is followed (#7319).** When `path` is a symbolic link the file
/// it points at is replaced and the link stays. Renaming over the link itself
/// turned it into a regular file: a store symlinked into a dotfiles repository
/// silently stopped updating the real file.
///
/// **The result is private to the user** (mode `0600` on Unix), whatever the
/// previous file's mode was: this is the writer of the app's own stores, some
/// of which hold secrets. For a file the user owns and may share, use
/// [`write_atomic_keeping_mode`].
///
/// # Errors
///
/// Any I/O failure, with the failing step named in the message. `path` is then
/// left exactly as it was.
pub fn write_atomic(path: &Path, contents: impl AsRef<[u8]>) -> std::io::Result<()> {
    write_atomic_with(path, contents.as_ref(), false, |_| Ok(()))
}

/// [`write_atomic`] for a file the **user** owns — an external connection file
/// they chose, possibly shared with a team (#7319).
///
/// On top of [`write_atomic`]'s guarantees the existing file's permission bits
/// are kept, and on Unix its owner and group where the process is allowed to
/// set them (the group alone when only that is). Before this, loading a shared
/// `team.json` (mode `0664`) — which rewrites it to strip plaintext passwords —
/// left it `0600` and owned by whoever loaded it last, locking everyone else
/// out. A file that does not exist yet is created private (`0600`), as before.
///
/// # Errors
///
/// As [`write_atomic`]. Failing to read or apply the existing mode is an
/// error: the file is left as it was rather than replaced with different
/// permissions. Owner and group are best-effort.
pub fn write_atomic_keeping_mode(path: &Path, contents: impl AsRef<[u8]>) -> std::io::Result<()> {
    write_atomic_with(path, contents.as_ref(), true, |_| Ok(()))
}

/// [`write_atomic`] that checks the written bytes before they replace `path`
/// (#7671): `verify` gets the finished, flushed temporary file — still next to
/// the target, which holds its old contents — and only when it returns `Ok`
/// is the temp file renamed over `path`. For a file that must never be lost to
/// a bad write, such as the user's backup on a USB stick or network share:
/// reading it back catches a medium that accepted the write but kept
/// something else.
///
/// `keep_mode` chooses the permissions as [`write_atomic_keeping_mode`]
/// (`true`) or [`write_atomic`] (`false`, always `0600` on Unix) does.
///
/// # Errors
///
/// As [`write_atomic`], plus `verify`'s own error. On any error `path` is left
/// exactly as it was and the temp file is removed.
pub fn write_atomic_verified(
    path: &Path,
    contents: impl AsRef<[u8]>,
    keep_mode: bool,
    verify: impl FnOnce(&Path) -> std::io::Result<()>,
) -> std::io::Result<()> {
    write_atomic_with(path, contents.as_ref(), keep_mode, verify)
}

fn write_atomic_with(
    path: &Path,
    contents: &[u8],
    keep_mode: bool,
    verify: impl FnOnce(&Path) -> std::io::Result<()>,
) -> std::io::Result<()> {
    let step = |what: &str| {
        let what = what.to_owned();
        move |e: std::io::Error| std::io::Error::new(e.kind(), format!("{what}: {e}"))
    };
    // Write through a symlink: the file it points at is the one to replace.
    let target =
        resolve_symlink(path).map_err(step("failed to resolve the symlink at the target"))?;
    let target = target.as_deref().unwrap_or(path);
    let parent = match target.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let existing = if keep_mode {
        match std::fs::metadata(target) {
            Ok(meta) => Some(meta),
            Err(e) if e.kind() == ErrorKind::NotFound => None,
            Err(e) => return Err(step("failed to read the target's permissions")(e)),
        }
    } else {
        None
    };
    let mut tmp = NamedTempFile::new_in(parent)
        .map_err(step("failed to create temporary file for atomic write"))?;
    tmp.write_all(contents)
        .map_err(step("failed to write to temporary file"))?;
    if let Some(meta) = &existing {
        keep_ownership(tmp.as_file(), meta);
        tmp.as_file()
            .set_permissions(meta.permissions())
            .map_err(step("failed to keep the target's permissions"))?;
    }
    tmp.as_file()
        .sync_all()
        .map_err(step("failed to flush temporary file to disk"))?;
    // Close the temp file before the rename and take over its clean-up: a
    // replace must not fail on our own open handle, and the rename below is
    // `std::fs::rename`, not `tempfile`'s, for its Windows semantics.
    let tmp_path = tmp
        .into_temp_path()
        .keep()
        .map_err(|e| e.error)
        .map_err(step("failed to persist temporary file over target"))?;
    if let Err(e) = verify(&tmp_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(step("the written file did not verify")(e));
    }
    if let Err(e) = retry_transient(
        || std::fs::rename(&tmp_path, target),
        is_transient_replace_error,
        REPLACE_RETRY_DELAYS,
        std::thread::sleep,
    ) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(step("failed to persist temporary file over target")(e));
    }
    sync_dir(parent);
    Ok(())
}

/// The pauses between attempts to rename a finished temp file over its target
/// (#6353): about 1.3 s in all before the write gives up.
const REPLACE_RETRY_DELAYS: &[std::time::Duration] = &[
    std::time::Duration::from_millis(10),
    std::time::Duration::from_millis(20),
    std::time::Duration::from_millis(40),
    std::time::Duration::from_millis(80),
    std::time::Duration::from_millis(150),
    std::time::Duration::from_millis(250),
    std::time::Duration::from_millis(250),
    std::time::Duration::from_millis(250),
    std::time::Duration::from_millis(250),
];

/// Whether replacing a file failed only because someone else had it open
/// for a moment (#6353).
///
/// On Windows a file cannot be renamed over while another process holds it
/// open without `FILE_SHARE_DELETE`: an antivirus scan, the search indexer, a
/// backup or sync tool, or a script reading the file. The rename then fails
/// with `ERROR_ACCESS_DENIED` (5), `ERROR_SHARING_VIOLATION` (32) or
/// `ERROR_LOCK_VIOLATION` (33) until that handle closes, usually within
/// milliseconds. A Windows CI stress run lost a settings save to exactly this,
/// 2 times in 50 ("Failed to persist settings"). `std::fs::rename` already
/// replaces a file held open *with* `FILE_SHARE_DELETE` (POSIX rename
/// semantics); waiting covers the rest. Other platforms replace an open file
/// without complaint, so nothing there is transient.
fn is_transient_replace_error(e: &std::io::Error) -> bool {
    if cfg!(windows) {
        const ERROR_ACCESS_DENIED: i32 = 5;
        const ERROR_SHARING_VIOLATION: i32 = 32;
        const ERROR_LOCK_VIOLATION: i32 = 33;
        matches!(
            e.raw_os_error(),
            Some(ERROR_ACCESS_DENIED | ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION)
        )
    } else {
        false
    }
}

/// Run `op`; while it fails with an error `transient` accepts, sleep for the
/// next of `delays` and try again. Returns the first success, the first error
/// that is not transient, or the last error once `delays` are used up.
fn retry_transient<T>(
    mut op: impl FnMut() -> std::io::Result<T>,
    transient: impl Fn(&std::io::Error) -> bool,
    delays: &[std::time::Duration],
    mut sleep: impl FnMut(std::time::Duration),
) -> std::io::Result<T> {
    let mut delays = delays.iter();
    loop {
        match op() {
            Ok(value) => return Ok(value),
            Err(e) if transient(&e) => match delays.next() {
                Some(delay) => sleep(*delay),
                None => return Err(e),
            },
            Err(e) => return Err(e),
        }
    }
}

/// The file a symlink at `path` finally points at, or `None` when `path` is
/// not a symlink (or does not exist).
///
/// A link whose target does not exist yet still resolves — to the path the
/// link names — so the first write creates the real file instead of replacing
/// the link. Chains are followed up to a small bound; a loop is an error.
fn resolve_symlink(path: &Path) -> std::io::Result<Option<PathBuf>> {
    const MAX_LINKS: usize = 40;
    let mut current = path.to_path_buf();
    let mut followed = false;
    for _ in 0..MAX_LINKS {
        match std::fs::symlink_metadata(&current) {
            Ok(meta) if meta.file_type().is_symlink() => {
                let link = std::fs::read_link(&current)?;
                current = match current.parent() {
                    Some(parent) if link.is_relative() => parent.join(link),
                    _ => link,
                };
                followed = true;
            }
            _ => return Ok(followed.then_some(current)),
        }
    }
    Err(std::io::Error::other("too many levels of symbolic links"))
}

/// Give `file` the owner and group of `existing`, as far as this process may
/// (#7319). Best-effort: an unprivileged process can usually set only a group
/// it belongs to, so the group is also tried on its own.
#[cfg(unix)]
fn keep_ownership(file: &std::fs::File, existing: &std::fs::Metadata) {
    use std::os::unix::fs::{fchown, MetadataExt};
    let (uid, gid) = (existing.uid(), existing.gid());
    if fchown(file, Some(uid), Some(gid)).is_err() {
        let _ = fchown(file, None, Some(gid));
    }
}

#[cfg(not(unix))]
fn keep_ownership(_file: &std::fs::File, _existing: &std::fs::Metadata) {}

/// Flush `dir`'s entry table to disk, so a rename into it survives a power
/// loss (#7319): without it the old complete file can reappear after one.
/// Best-effort — the data is already safely in the new file; not every
/// filesystem lets a directory be opened or synced, and Windows has no
/// equivalent through `std`.
#[cfg(unix)]
fn sync_dir(dir: &Path) {
    if let Ok(handle) = std::fs::File::open(dir) {
        let _ = handle.sync_all();
    }
}

#[cfg(not(unix))]
fn sync_dir(_dir: &Path) {}

/// Read a `version` field as an integer, accepting either a JSON string
/// (`"2"`) or a JSON number (`2`). Absent or unparseable → `None`.
#[must_use]
pub fn read_version(value: &Value) -> Option<u32> {
    match value.get("version") {
        Some(Value::String(s)) => s.trim().parse().ok(),
        Some(Value::Number(n)) => u32::try_from(n.as_u64()?).ok(),
        _ => None,
    }
}

/// The effective schema version of a parsed store: its `version` field, or
/// [`ASSUMED_VERSION`] when absent.
///
/// # Errors
///
/// [`NewerVersionError`] when that version is newer than `current`.
pub fn check_version(
    value: &Value,
    store: &'static str,
    current: u32,
) -> Result<u32, NewerVersionError> {
    let found = read_version(value).unwrap_or(ASSUMED_VERSION);
    if found > current {
        return Err(NewerVersionError {
            store,
            found,
            supported: current,
        });
    }
    Ok(found)
}

/// Refuse to overwrite a file that was written by a **newer** schema version.
///
/// Re-reads `path` on every call, so it protects a save even when a newer
/// build wrote the file after the store was loaded. A missing or unparseable
/// file, or one at the same or an older version, may be overwritten — only a
/// *parseable-but-newer* file is protected. Stateless: the unbacked-corrupt
/// guard is checked separately ([`is_unbacked_corrupt`], [`prepare_overwrite`]).
///
/// # Errors
///
/// [`NewerVersionError`] for a file written by a newer schema.
pub fn guard_not_newer(
    path: &Path,
    store: &'static str,
    current: u32,
) -> Result<(), NewerVersionError> {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return Ok(());
    };
    let Ok(value) = serde_json::from_str::<Value>(&raw) else {
        return Ok(());
    };
    match read_version(&value) {
        Some(found) if found > current => Err(NewerVersionError {
            store,
            found,
            supported: current,
        }),
        _ => Ok(()),
    }
}

/// Write `contents` to the first free `<file>.bak`, `<file>.bak.1`, … next to
/// `path`, fsynced, and return the backup's path.
///
/// Each slot is claimed with `create_new`, so an earlier backup is never
/// overwritten, not even by a concurrent backup. Callers may overwrite the
/// store only once this has succeeded (#3931).
///
/// # Errors
///
/// An I/O failure (the half-written slot is removed again), or every one of
/// the [`MAX_CORRUPT_BACKUPS`] slots already being taken.
pub fn backup_corrupt(path: &Path, contents: &[u8]) -> std::io::Result<PathBuf> {
    let name = path
        .file_name()
        .map_or_else(|| "store".to_owned(), |n| n.to_string_lossy().into_owned());
    for n in 0..MAX_CORRUPT_BACKUPS {
        let candidate = if n == 0 {
            path.with_file_name(format!("{name}.bak"))
        } else {
            path.with_file_name(format!("{name}.bak.{n}"))
        };
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(mut file) => {
                let written = file.write_all(contents).and_then(|()| file.sync_all());
                if let Err(e) = written {
                    drop(file);
                    let _ = std::fs::remove_file(&candidate);
                    return Err(e);
                }
                return Ok(candidate);
            }
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(std::io::Error::other(format!(
        "{MAX_CORRUPT_BACKUPS} backups of {name} already exist"
    )))
}

/// Copy the corrupt store at `path` to the first free `<file>.bak[.N]` slot
/// ([`backup_corrupt`]) and return the backup's path.
///
/// # Errors
///
/// `path` cannot be read, or [`backup_corrupt`] fails.
pub fn backup_corrupt_file(path: &Path) -> std::io::Result<PathBuf> {
    let contents = std::fs::read(path)?;
    backup_corrupt(path, &contents)
}

/// Files whose corrupt original could not be backed up this session. While a
/// path is listed, [`prepare_overwrite`] (and the desktop's save guard)
/// refuse every save to it, so the only copy of the user's data is never
/// overwritten.
static UNBACKED_CORRUPT: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

fn unbacked_corrupt() -> MutexGuard<'static, Vec<PathBuf>> {
    UNBACKED_CORRUPT.lock().unwrap_or_else(|e| e.into_inner())
}

/// Arm the save guard for `path`: its corrupt original could not be backed
/// up, so no save may overwrite it until it loads cleanly again.
pub fn protect_unbacked_corrupt(path: &Path) {
    let mut paths = unbacked_corrupt();
    if !paths.iter().any(|p| p == path) {
        paths.push(path.to_path_buf());
    }
}

/// Disarm the save guard for `path` (it parses again).
pub fn release_unbacked_corrupt(path: &Path) {
    unbacked_corrupt().retain(|p| p != path);
}

/// Whether `path`'s save guard is armed ([`protect_unbacked_corrupt`]).
#[must_use]
pub fn is_unbacked_corrupt(path: &Path) -> bool {
    unbacked_corrupt().iter().any(|p| p == path)
}

/// Why [`prepare_overwrite`] refused a save.
#[derive(Debug, thiserror::Error)]
pub enum OverwriteError {
    /// The file on disk was written by a newer schema.
    #[error(transparent)]
    Newer(#[from] NewerVersionError),
    /// The file on disk is corrupt and an earlier attempt to back it up failed.
    #[error(
        "{store} is corrupt and could not be backed up; refusing to overwrite the only copy \
         (free disk space or fix the file, then restart termiHub)"
    )]
    UnbackedCorrupt {
        /// Diagnostic name of the store.
        store: &'static str,
    },
    /// The file on disk is corrupt and backing it up failed just now.
    #[error("{store} is corrupt and could not be backed up ({source}); refusing to overwrite it")]
    Backup {
        /// Diagnostic name of the store.
        store: &'static str,
        /// The backup failure.
        source: std::io::Error,
    },
}

/// The check a store runs right before it replaces its file at `path`.
///
/// * missing file, or a valid `T` at or below `current` → proceed (`Ok(None)`);
/// * a file whose `version` is newer than `current` → refused
///   ([`OverwriteError::Newer`]), even when this build cannot parse it;
/// * a corrupt file (not JSON, or not a valid `T`) → copied to a fresh
///   `<file>.bak[.N]` first and `Ok(Some(backup))` returned; when that copy
///   fails the save guard is armed and the save refused, so the only copy is
///   never overwritten;
/// * a path whose save guard is armed → refused.
///
/// Backing up on overwrite (rather than on every load) means a store that is
/// loaded often while corrupt does not pile up identical backups.
///
/// # Errors
///
/// See above.
pub fn prepare_overwrite<T: DeserializeOwned>(
    path: &Path,
    store: &'static str,
    current: u32,
) -> Result<Option<PathBuf>, OverwriteError> {
    if is_unbacked_corrupt(path) {
        return Err(OverwriteError::UnbackedCorrupt { store });
    }
    let raw = match std::fs::read(path) {
        Ok(raw) => raw,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(source) => return Err(OverwriteError::Backup { store, source }),
    };
    if let Ok(value) = serde_json::from_slice::<Value>(&raw) {
        check_version(&value, store, current)?;
        if serde_json::from_value::<T>(value).is_ok() {
            return Ok(None);
        }
    }
    match backup_corrupt(path, &raw) {
        Ok(backup) => Ok(Some(backup)),
        Err(source) => {
            protect_unbacked_corrupt(path);
            Err(OverwriteError::Backup { store, source })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::time::Duration;
    use tempfile::TempDir;

    #[cfg(unix)]
    fn mode_of(path: &Path) -> u32 {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path).unwrap().permissions().mode() & 0o7777
    }

    #[cfg(unix)]
    fn set_mode(path: &Path, mode: u32) {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    }

    /// #7319: a store symlinked elsewhere (a dotfiles repository) is written
    /// through the link. Renaming over the link replaced it with a regular
    /// file and the real file stopped receiving changes.
    #[cfg(unix)]
    #[test]
    fn a_symlinked_file_is_written_through_the_link() {
        let config = TempDir::new().unwrap();
        let dotfiles = TempDir::new().unwrap();
        let real = dotfiles.path().join("connections.json");
        std::fs::write(&real, "old").unwrap();
        let link = config.path().join("connections.json");
        std::os::unix::fs::symlink(&real, &link).unwrap();

        write_atomic(&link, "new").unwrap();

        assert!(
            std::fs::symlink_metadata(&link)
                .unwrap()
                .file_type()
                .is_symlink(),
            "the link must stay a link"
        );
        assert_eq!(std::fs::read_to_string(&real).unwrap(), "new");
        assert_eq!(std::fs::read_to_string(&link).unwrap(), "new");
        // The temp file lived next to the real file and is gone.
        assert_eq!(names_in(dotfiles.path()), vec!["connections.json"]);
        assert_eq!(names_in(config.path()), vec!["connections.json"]);
    }

    /// A relative link, a chain of links and a link whose target does not
    /// exist yet all resolve to the real file.
    #[cfg(unix)]
    #[test]
    fn relative_chained_and_dangling_links_resolve_to_the_real_file() {
        let dir = TempDir::new().unwrap();
        std::fs::create_dir(dir.path().join("real")).unwrap();
        let real = dir.path().join("real").join("store.json");
        // first -> second -> real/store.json (relative, and not there yet).
        std::os::unix::fs::symlink("real/store.json", dir.path().join("second")).unwrap();
        std::os::unix::fs::symlink("second", dir.path().join("first")).unwrap();
        let first = dir.path().join("first");

        write_atomic(&first, "created").unwrap();
        assert_eq!(std::fs::read_to_string(&real).unwrap(), "created");
        write_atomic(&first, "updated").unwrap();
        assert_eq!(std::fs::read_to_string(&real).unwrap(), "updated");
        for link in ["first", "second"] {
            assert!(std::fs::symlink_metadata(dir.path().join(link))
                .unwrap()
                .file_type()
                .is_symlink());
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_loop_is_an_error_and_changes_nothing() {
        let dir = TempDir::new().unwrap();
        std::os::unix::fs::symlink("b", dir.path().join("a")).unwrap();
        std::os::unix::fs::symlink("a", dir.path().join("b")).unwrap();
        assert!(write_atomic(&dir.path().join("a"), "x").is_err());
        assert_eq!(names_in(dir.path()), vec!["a", "b"]);
    }

    /// #7319: a shared external connection file keeps its permissions. It used
    /// to come back `0600`, locking the rest of the team out.
    #[cfg(unix)]
    #[test]
    fn a_users_file_keeps_its_mode() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("team.json");
        std::fs::write(&path, "old").unwrap();
        set_mode(&path, 0o664);

        write_atomic_keeping_mode(&path, "new").unwrap();

        assert_eq!(std::fs::read_to_string(&path).unwrap(), "new");
        assert_eq!(mode_of(&path), 0o664);
        // Through a link too: the real file's mode is the one kept.
        let link = dir.path().join("link.json");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        write_atomic_keeping_mode(&link, "newer").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "newer");
        assert_eq!(mode_of(&path), 0o664);
    }

    /// New files, and every app-owned store (which may hold secrets), stay
    /// private whatever was there before.
    #[cfg(unix)]
    #[test]
    fn app_stores_and_new_files_are_private() {
        let dir = TempDir::new().unwrap();
        let created = dir.path().join("created.json");
        write_atomic_keeping_mode(&created, "x").unwrap();
        assert_eq!(mode_of(&created), 0o600);

        let store = dir.path().join("credentials.enc");
        std::fs::write(&store, "old").unwrap();
        set_mode(&store, 0o644);
        write_atomic(&store, "new").unwrap();
        assert_eq!(mode_of(&store), 0o600);
    }

    fn names_in(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .filter_map(Result::ok)
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn write_atomic_writes_and_overwrites() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("data.json");
        write_atomic(&path, "old").unwrap();
        write_atomic(&path, b"new-and-longer").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "new-and-longer");
        assert_eq!(names_in(tmp.path()), vec!["data.json".to_owned()]);
    }

    /// Concurrent writers each use their own temp file, so every
    /// rename installs one writer's complete document — never interleaved
    /// bytes — and no temp file is left behind.
    #[test]
    fn concurrent_writers_use_unique_temp_files() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("state.json");
        let docs: Vec<String> = (0..8u8)
            .map(|i| {
                let body = char::from(b'a' + i).to_string().repeat(64 * 1024);
                format!("{{\"writer\":{i},\"body\":\"{body}\"}}")
            })
            .collect();
        std::thread::scope(|s| {
            for doc in &docs {
                let path = &path;
                s.spawn(move || {
                    for _ in 0..10 {
                        let result = write_atomic(path, doc);
                        // Windows may refuse a rename while another writer's
                        // rename holds the target; the target is still intact.
                        if cfg!(not(windows)) {
                            result.unwrap();
                        }
                    }
                });
            }
        });
        let last = std::fs::read_to_string(&path).unwrap();
        assert!(
            docs.contains(&last),
            "the file is one writer's whole document"
        );
        assert_eq!(names_in(tmp.path()), vec!["state.json".to_owned()]);
    }

    fn transient_kind(e: &std::io::Error) -> bool {
        e.kind() == ErrorKind::WouldBlock
    }

    /// #6353: a replace that fails while someone briefly holds the target is
    /// tried again, after the given pauses, until it goes through.
    #[test]
    fn retry_transient_retries_until_the_operation_succeeds() {
        let mut attempts = 0;
        let mut slept = Vec::new();
        let delays = [Duration::from_millis(1), Duration::from_millis(2)];
        let out = retry_transient(
            || {
                attempts += 1;
                if attempts < 3 {
                    Err(std::io::Error::from(ErrorKind::WouldBlock))
                } else {
                    Ok(attempts)
                }
            },
            transient_kind,
            &delays,
            |d| slept.push(d),
        );
        assert_eq!(out.unwrap(), 3);
        assert_eq!(slept, delays);
    }

    #[test]
    fn retry_transient_gives_up_with_the_last_error_when_the_pauses_run_out() {
        let mut attempts = 0;
        let out: std::io::Result<()> = retry_transient(
            || {
                attempts += 1;
                Err(std::io::Error::from(ErrorKind::WouldBlock))
            },
            transient_kind,
            &[Duration::ZERO, Duration::ZERO],
            |_| {},
        );
        assert_eq!(out.unwrap_err().kind(), ErrorKind::WouldBlock);
        assert_eq!(attempts, 3, "one attempt, then one per pause");
    }

    #[test]
    fn retry_transient_does_not_retry_a_lasting_error() {
        let mut attempts = 0;
        let out: std::io::Result<()> = retry_transient(
            || {
                attempts += 1;
                Err(std::io::Error::from(ErrorKind::NotFound))
            },
            transient_kind,
            &[Duration::ZERO; 5],
            |_| panic!("a lasting error must not wait"),
        );
        assert_eq!(out.unwrap_err().kind(), ErrorKind::NotFound);
        assert_eq!(attempts, 1);
    }

    /// Only Windows' "the file is in use" errors are worth waiting out.
    #[test]
    fn only_windows_in_use_errors_are_transient() {
        for code in [5, 32, 33] {
            assert_eq!(
                is_transient_replace_error(&std::io::Error::from_raw_os_error(code)),
                cfg!(windows),
                "os error {code}"
            );
        }
        assert!(!is_transient_replace_error(&std::io::Error::from(
            ErrorKind::NotFound
        )));
        assert!(!is_transient_replace_error(
            &std::io::Error::from_raw_os_error(2)
        ));
    }

    /// #6353: on Windows a reader that holds the file open without
    /// `FILE_SHARE_DELETE` (antivirus, indexer, a script) blocks the rename
    /// until it closes. The save waits for it instead of failing ("Failed to
    /// persist settings", 2 in 50 Windows stress runs).
    #[cfg(windows)]
    #[test]
    fn a_reader_holding_the_file_briefly_does_not_fail_the_write() {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_SHARE_READ: u32 = 1;

        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("settings.json");
        write_atomic(&path, "old").unwrap();
        let reader = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(&path)
            .unwrap();
        let release = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(150));
            drop(reader);
        });

        write_atomic(&path, "new").unwrap();

        release.join().unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "new");
        assert_eq!(names_in(tmp.path()), vec!["settings.json".to_owned()]);
    }

    /// A reader that shares delete access (as Rust's own `File::open` does)
    /// does not block the replace at all on Windows, however long it stays.
    #[cfg(windows)]
    #[test]
    fn a_reader_sharing_delete_access_does_not_block_the_write() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("settings.json");
        write_atomic(&path, "old").unwrap();
        let reader = std::fs::File::open(&path).unwrap();

        write_atomic(&path, "new").unwrap();

        drop(reader);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "new");
    }

    /// A reader that never lets go: the write gives up with the OS error and
    /// leaves the previous file and no temp file behind.
    #[cfg(windows)]
    #[test]
    fn a_reader_that_never_closes_fails_the_write_cleanly() {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_SHARE_READ: u32 = 1;

        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("settings.json");
        write_atomic(&path, "old").unwrap();
        let reader = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(&path)
            .unwrap();

        let err = write_atomic(&path, "new").unwrap_err();

        drop(reader);
        assert!(err.to_string().contains("failed to persist"), "{err}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "old");
        assert_eq!(names_in(tmp.path()), vec!["settings.json".to_owned()]);
    }

    #[cfg(unix)]
    #[test]
    fn a_failed_write_leaves_the_previous_file() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("data.json");
        write_atomic(&path, "original").unwrap();
        let restore = std::fs::metadata(tmp.path()).unwrap().permissions();
        let mut ro = restore.clone();
        ro.set_mode(0o500);
        std::fs::set_permissions(tmp.path(), ro).unwrap();
        // Root can write a read-only directory; nothing to prove then.
        let probe = tmp.path().join(".probe");
        if std::fs::write(&probe, b"x").is_ok() {
            let _ = std::fs::remove_file(&probe);
            std::fs::set_permissions(tmp.path(), restore).unwrap();
            return;
        }
        let result = write_atomic(&path, "replacement");
        std::fs::set_permissions(tmp.path(), restore).unwrap();
        let err = result.unwrap_err();
        assert!(err.to_string().contains("temporary file"), "{err}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "original");
    }

    #[test]
    fn read_version_accepts_string_and_number() {
        assert_eq!(read_version(&json!({"version": "2"})), Some(2));
        assert_eq!(read_version(&json!({"version": 3})), Some(3));
        assert_eq!(read_version(&json!({"version": " 4 "})), Some(4));
        assert_eq!(read_version(&json!({})), None);
        assert_eq!(read_version(&json!({"version": "abc"})), None);
        assert_eq!(read_version(&json!({"version": -1})), None);
    }

    #[test]
    fn check_version_treats_missing_as_baseline_and_refuses_newer() {
        assert_eq!(check_version(&json!({}), "s", 1), Ok(ASSUMED_VERSION));
        assert_eq!(check_version(&json!({"version": "1"}), "s", 2), Ok(1));
        let err = check_version(&json!({"version": "7"}), "s.json", 1).unwrap_err();
        assert_eq!(
            err,
            NewerVersionError {
                store: "s.json",
                found: 7,
                supported: 1
            }
        );
        let msg = err.to_string();
        assert!(
            msg.contains("s.json") && msg.contains("newer version"),
            "{msg}"
        );
    }

    #[test]
    fn guard_not_newer_refuses_only_a_parseable_newer_file() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("s.json");
        assert!(guard_not_newer(&path, "s", 2).is_ok());
        for ok in ["not json", r#"{"version":"2"}"#, r#"{"version":1}"#, "{}"] {
            std::fs::write(&path, ok).unwrap();
            assert!(guard_not_newer(&path, "s", 2).is_ok(), "{ok}");
        }
        std::fs::write(&path, r#"{"version":"3"}"#).unwrap();
        let err = guard_not_newer(&path, "s", 2).unwrap_err();
        assert_eq!((err.found, err.supported), (3, 2));
    }

    #[test]
    fn backups_take_the_first_free_slot_and_never_overwrite() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("s.json");
        std::fs::write(&path, "one").unwrap();
        let first = backup_corrupt_file(&path).unwrap();
        let second = backup_corrupt(&path, b"two").unwrap();
        assert_eq!(first, tmp.path().join("s.json.bak"));
        assert_eq!(second, tmp.path().join("s.json.bak.1"));
        assert_eq!(std::fs::read(&first).unwrap(), b"one");
        assert_eq!(std::fs::read(&second).unwrap(), b"two");

        // A gap is reused before a higher slot.
        std::fs::remove_file(&first).unwrap();
        assert_eq!(backup_corrupt(&path, b"three").unwrap(), first);
    }

    #[test]
    fn backups_stop_when_every_slot_is_taken() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("s.json");
        for _ in 0..MAX_CORRUPT_BACKUPS {
            backup_corrupt(&path, b"x").unwrap();
        }
        assert!(backup_corrupt(&path, b"y").is_err());
    }

    #[derive(serde::Deserialize)]
    struct Doc {
        #[allow(dead_code)]
        items: Vec<String>,
    }

    #[test]
    fn prepare_overwrite_allows_missing_and_valid_files() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("d.json");
        assert!(prepare_overwrite::<Doc>(&path, "d", 1).unwrap().is_none());
        std::fs::write(&path, r#"{"version":1,"items":["a"]}"#).unwrap();
        assert!(prepare_overwrite::<Doc>(&path, "d", 1).unwrap().is_none());
        assert_eq!(names_in(tmp.path()), vec!["d.json".to_owned()]);
    }

    /// A newer-version file is refused even when this build cannot parse it.
    #[test]
    fn prepare_overwrite_refuses_a_newer_file() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("d.json");
        std::fs::write(&path, r#"{"version":5,"items":7}"#).unwrap();
        let err = prepare_overwrite::<Doc>(&path, "d", 1).unwrap_err();
        assert!(
            matches!(err, OverwriteError::Newer(ref e) if e.found == 5),
            "{err}"
        );
        assert_eq!(names_in(tmp.path()), vec!["d.json".to_owned()]);
    }

    /// A corrupt file — not JSON, or JSON of the wrong shape — is backed up
    /// before it may be replaced.
    #[test]
    fn prepare_overwrite_backs_up_a_corrupt_file() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("d.json");
        std::fs::write(&path, "{ not json").unwrap();
        let backup = prepare_overwrite::<Doc>(&path, "d", 1).unwrap().unwrap();
        assert_eq!(std::fs::read_to_string(backup).unwrap(), "{ not json");

        std::fs::write(&path, r#"{"items":5}"#).unwrap();
        let backup = prepare_overwrite::<Doc>(&path, "d", 1).unwrap().unwrap();
        assert_eq!(backup, tmp.path().join("d.json.bak.1"));
        assert_eq!(std::fs::read_to_string(backup).unwrap(), r#"{"items":5}"#);
    }

    #[test]
    fn prepare_overwrite_refuses_a_corrupt_file_it_cannot_back_up() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("d.json");
        std::fs::write(&path, "{ not json").unwrap();
        for _ in 0..MAX_CORRUPT_BACKUPS {
            backup_corrupt(&path, b"x").unwrap();
        }
        let err = prepare_overwrite::<Doc>(&path, "d", 1).unwrap_err();
        assert!(matches!(err, OverwriteError::Backup { .. }), "{err}");
        assert!(is_unbacked_corrupt(&path));
        // Armed: refused even after a backup slot frees up.
        std::fs::remove_file(tmp.path().join("d.json.bak")).unwrap();
        assert!(matches!(
            prepare_overwrite::<Doc>(&path, "d", 1),
            Err(OverwriteError::UnbackedCorrupt { .. })
        ));
        release_unbacked_corrupt(&path);
        assert!(prepare_overwrite::<Doc>(&path, "d", 1).unwrap().is_some());
    }

    /// #7671: the verify hook sees the finished, flushed temp file — not the
    /// target — while the target still holds the old bytes.
    #[test]
    fn verified_write_checks_the_temp_file_before_replacing_the_target() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("backup.json");
        std::fs::write(&path, "old").unwrap();

        let mut seen = None;
        write_atomic_verified(&path, "new", false, |written| {
            assert_ne!(written, path.as_path(), "verify must read the temp file");
            assert_eq!(
                written.parent(),
                path.parent(),
                "temp file lives next to the target"
            );
            assert_eq!(
                std::fs::read_to_string(&path)?,
                "old",
                "target untouched yet"
            );
            seen = Some(std::fs::read_to_string(written)?);
            Ok(())
        })
        .unwrap();

        assert_eq!(seen.as_deref(), Some("new"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "new");
        assert_eq!(names_in(tmp.path()), vec!["backup.json"]);
    }

    /// #7671: a failed verification is a failed write — the existing file is
    /// left byte-identical and the temp file is removed.
    #[test]
    fn a_failed_verification_leaves_the_old_file_byte_identical() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("backup.json");
        let old: Vec<u8> = (0u8..=255).cycle().take(4096).collect();
        std::fs::write(&path, &old).unwrap();

        let err = write_atomic_verified(&path, "partial", false, |_| {
            Err(std::io::Error::other("read-back mismatch"))
        })
        .unwrap_err();

        assert!(err.to_string().contains("read-back mismatch"), "{err}");
        assert_eq!(std::fs::read(&path).unwrap(), old);
        assert_eq!(names_in(tmp.path()), vec!["backup.json"]);
    }

    /// #7671: with no file there yet, a failed verification creates nothing.
    #[test]
    fn a_failed_verification_without_an_old_file_creates_nothing() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("backup.json");

        write_atomic_verified(&path, "x", false, |_| Err(std::io::Error::other("bad")))
            .unwrap_err();

        assert!(!path.exists());
        assert!(names_in(tmp.path()).is_empty());
    }

    /// #7671: keeping the mode applies to the verified write too.
    #[cfg(unix)]
    #[test]
    fn a_verified_write_can_keep_the_existing_mode() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("backup.json");
        std::fs::write(&path, "old").unwrap();
        set_mode(&path, 0o644);

        write_atomic_verified(&path, "new", true, |_| Ok(())).unwrap();
        assert_eq!(mode_of(&path), 0o644);

        write_atomic_verified(&path, "newer", false, |_| Ok(())).unwrap();
        assert_eq!(mode_of(&path), 0o600);
    }
}
