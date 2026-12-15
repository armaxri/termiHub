//! Offset-addressed file access for chunked, resumable transfers (#3587).
//!
//! The queued transfer executors (`files::transfer`) normally run in the same
//! process as the backend they copy through — an SFTP channel, a `docker exec`
//! stream. An agent-hosted session's backend lives on the agent host, so the
//! desktop can only reach it one request at a time over `connection.files.*`.
//! [`RangedFileAccess`] is the small primitive that makes that enough: read a
//! bounded slice at an offset, and write a slice at an offset that must equal
//! the bytes already there. Each call is self-contained, so pause, resume,
//! retry and cancel are decided entirely by the caller holding the offset.
//!
//! A backend exposes it through
//! [`FileBrowser::ranged`](super::FileBrowser::ranged); a backend that returns
//! `None` keeps whole-file reads and writes only.

use std::io::{Read, Seek, SeekFrom, Write};
use std::path::PathBuf;

use super::replace::ReplacePlan;
use crate::errors::FileError;

/// Largest slice one [`RangedFileAccess`] call moves. Equal to the transfer
/// chunk size, and small enough that its base64 form fits comfortably in one
/// agent JSON-RPC message (the agent caps an incoming line at 1 MiB).
pub const MAX_RANGE_BYTES: u32 = 256 * 1024;

/// Offset-addressed reads and writes on one backend (#3587).
///
/// Semantics every implementation follows:
///
/// - [`read_range`](Self::read_range) returns at most `len` bytes starting at
///   `offset`. Fewer than `len` bytes (including none) means the end of the
///   file was reached. An offset past the end returns no bytes.
/// - [`write_range`](Self::write_range) with `offset == 0` creates the file or
///   truncates it, then writes `data`. With `offset > 0` the file must already
///   hold exactly `offset` bytes — otherwise the call fails without writing —
///   and `data` is appended. This makes a retried or resumed upload safe: a
///   chunk can never land on top of, or leave a gap after, the bytes already
///   there.
/// - [`create_new`](Self::create_new) is the exclusive form of a write at
///   offset 0 (#4433): it creates `path` only if nothing holds the name yet,
///   then writes `data`. An existing file, directory or symlink — dangling or
///   not — fails with [`FileError::AlreadyExists`] and is left untouched.
/// - [`shorten`](Self::shorten) cuts a regular file back to `len` bytes
///   (#5736) and answers its size afterwards. It never extends a file (a
///   `len` past the current size fails without changing it) and never
///   follows a symlink in `path`'s place or touches a directory, device or
///   pipe.
/// - [`replace_plan`](Self::replace_plan) and
///   [`replace_file`](Self::replace_file) let an upload write a hidden sibling
///   and move it over the destination in one step (#7361), so a stopped
///   upload never leaves the destination half written.
#[async_trait::async_trait]
pub trait RangedFileAccess: Send + Sync {
    /// Read at most `len` bytes of `path` from `offset`.
    async fn read_range(&self, path: &str, offset: u64, len: u32) -> Result<Vec<u8>, FileError>;

    /// Write `data` to `path` at `offset` (see the trait docs for the rules).
    async fn write_range(&self, path: &str, offset: u64, data: &[u8]) -> Result<(), FileError>;

    /// Create `path`, which must not exist yet, and write `data` to it — an
    /// exclusive create (#4433, see the trait docs). The default answers
    /// [`FileError::NotSupported`]: a backend without an atomic exclusive
    /// create never emulates one with a check-then-create race.
    async fn create_new(&self, path: &str, data: &[u8]) -> Result<(), FileError> {
        let _ = (path, data);
        Err(FileError::NotSupported)
    }

    /// Confirm that this backend can serve slices on its live connection,
    /// without moving any file data (#4146).
    ///
    /// [`FileBrowser::ranged`](super::FileBrowser::ranged) answers from what
    /// is known up front; a backend that only learns its capability on
    /// connect (FTP's `REST STREAM`) overrides this to connect if needed and
    /// answer [`FileError::NotSupported`] when slices turn out impossible. It
    /// backs the zero-length `read_range` probe, so an unsupported session
    /// falls back to whole-file transfers before its first slice instead of
    /// failing on it. The default reports support.
    async fn probe(&self) -> Result<(), FileError> {
        Ok(())
    }

    /// Shorten the regular file `path` to `len` bytes and answer the size it
    /// holds afterwards (#5736): how a resumed upload drops the bytes a crash
    /// left past its last checkpoint. See the trait docs for the rules. The
    /// default answers [`FileError::NotSupported`]: such an upload restarts
    /// from zero.
    async fn shorten(&self, path: &str, len: u64) -> Result<u64, FileError> {
        let _ = (path, len);
        Err(FileError::NotSupported)
    }

    /// Decide how an upload to `dest` writes it, before any byte is written
    /// (#7361): staged in the hidden sibling `partial`, which is then created
    /// (a resumed upload's partial is kept), or in place. In place whenever
    /// moving a file over `dest` would not be the same as writing it: `dest`
    /// is a symbolic link, has another hard link, is not a writable regular
    /// file, or its folder does not take the partial.
    ///
    /// The default answers [`FileError::NotSupported`]: the backend cannot
    /// replace a file in one step, and every upload writes in place.
    async fn replace_plan(&self, dest: &str, partial: &str) -> Result<ReplacePlan, FileError> {
        let _ = (dest, partial);
        Err(FileError::NotSupported)
    }

    /// Move the finished `partial` over `dest` in one step (#7361), keeping
    /// the permission bits of the file it replaces. Answers
    /// [`FileError::NotSupported`] — the default — when that is not possible;
    /// on any error `dest` is unchanged and `partial` is still there.
    async fn replace_file(&self, partial: &str, dest: &str) -> Result<(), FileError> {
        let _ = (partial, dest);
        Err(FileError::NotSupported)
    }
}

/// The error a [`RangedFileAccess::shorten`] reports for a `len` past the
/// file's current size: it never extends a file.
pub fn shorten_would_extend(path: &str, present: u64, len: u64) -> FileError {
    FileError::OperationFailed(format!(
        "{path}: file holds {present} bytes, cannot shorten it to {len}; refusing to extend"
    ))
}

/// The error a [`RangedFileAccess::shorten`] reports for a `path` that is not
/// a regular file — a symlink, directory, device or pipe.
pub fn shorten_not_regular(path: &str) -> FileError {
    FileError::OperationFailed(format!("{path}: not a regular file; refusing to shorten"))
}

/// The error a [`RangedFileAccess::write_range`] reports when the file does not
/// hold exactly `offset` bytes.
pub fn offset_mismatch(path: &str, present: u64, offset: u64) -> FileError {
    FileError::OperationFailed(format!(
        "{path}: destination holds {present} bytes, expected {offset}; refusing to write"
    ))
}

pub(super) fn io_error(e: std::io::Error, path: &str) -> FileError {
    match e.kind() {
        std::io::ErrorKind::NotFound => FileError::NotFound(path.to_string()),
        std::io::ErrorKind::PermissionDenied => FileError::PermissionDenied(path.to_string()),
        std::io::ErrorKind::AlreadyExists => FileError::AlreadyExists(path.to_string()),
        _ => FileError::OperationFailed(format!("{path}: {e}")),
    }
}

/// [`RangedFileAccess::read_range`] for a filesystem path (local disk, a WSL
/// UNC share). `label` names the file in errors.
///
/// Only a regular file is read, with the same refusal as the whole-file read
/// (#7663, #7691): a FIFO, device or socket is refused before opening, the
/// open itself never blocks on a FIFO (`O_NONBLOCK` on Unix), and the
/// **opened** handle is checked again, so a path swapped after the first
/// check is still refused.
pub async fn fs_read_range(
    path: PathBuf,
    label: String,
    offset: u64,
    len: u32,
) -> Result<Vec<u8>, FileError> {
    tokio::task::spawn_blocking(move || {
        let meta = std::fs::metadata(&path).map_err(|e| io_error(e, &label))?;
        super::local::check_regular(&meta, &label)?;
        let mut file = super::local::open_for_read(&path).map_err(|e| io_error(e, &label))?;
        let opened = file.metadata().map_err(|e| io_error(e, &label))?;
        super::local::check_regular(&opened, &label)?;
        file.seek(SeekFrom::Start(offset))
            .map_err(|e| io_error(e, &label))?;
        let mut buf = Vec::with_capacity(len as usize);
        file.take(u64::from(len))
            .read_to_end(&mut buf)
            .map_err(|e| io_error(e, &label))?;
        Ok(buf)
    })
    .await
    .map_err(|e| FileError::OperationFailed(e.to_string()))?
}

/// [`RangedFileAccess::write_range`] for a filesystem path (local disk, a WSL
/// UNC share). `label` names the file in errors.
pub async fn fs_write_range(
    path: PathBuf,
    label: String,
    offset: u64,
    data: Vec<u8>,
) -> Result<(), FileError> {
    tokio::task::spawn_blocking(move || {
        let mut file = if offset == 0 {
            std::fs::File::create(&path).map_err(|e| io_error(e, &label))?
        } else {
            let file = std::fs::OpenOptions::new()
                .append(true)
                .open(&path)
                .map_err(|e| io_error(e, &label))?;
            let present = file.metadata().map_err(|e| io_error(e, &label))?.len();
            if present != offset {
                return Err(offset_mismatch(&label, present, offset));
            }
            file
        };
        file.write_all(&data).map_err(|e| io_error(e, &label))?;
        file.flush().map_err(|e| io_error(e, &label))
    })
    .await
    .map_err(|e| FileError::OperationFailed(e.to_string()))?
}

/// Map a refused exclusive create. Windows answers `ERROR_ACCESS_DENIED`
/// (not "already exists") for a directory in `path`'s place, so a refusal of
/// any other kind is re-checked with a non-following `symlink_metadata`: an
/// entry there now — file, directory or symlink — is
/// [`FileError::AlreadyExists`], anything else keeps its own mapping. The
/// check only refines the error after the create was refused; it never
/// creates or truncates anything.
fn create_new_error(e: std::io::Error, path: &std::path::Path, label: &str) -> FileError {
    if e.kind() != std::io::ErrorKind::AlreadyExists && std::fs::symlink_metadata(path).is_ok() {
        return FileError::AlreadyExists(label.to_string());
    }
    io_error(e, label)
}

/// [`RangedFileAccess::create_new`] for a filesystem path (local disk, a WSL
/// UNC share): `O_CREAT | O_EXCL` via [`OpenOptions::create_new`], which also
/// refuses a symlink in `path`'s place without following it. `label` names
/// the file in errors.
///
/// [`OpenOptions::create_new`]: std::fs::OpenOptions::create_new
pub async fn fs_create_new(path: PathBuf, label: String, data: Vec<u8>) -> Result<(), FileError> {
    tokio::task::spawn_blocking(move || {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|e| create_new_error(e, &path, &label))?;
        file.write_all(&data).map_err(|e| io_error(e, &label))?;
        file.flush().map_err(|e| io_error(e, &label))
    })
    .await
    .map_err(|e| FileError::OperationFailed(e.to_string()))?
}

/// [`RangedFileAccess::shorten`] for a filesystem path (local disk, a WSL
/// UNC share). `label` names the file in errors.
///
/// The file is opened without following a symlink in `path`'s place
/// (`O_NOFOLLOW`, or `FILE_FLAG_OPEN_REPARSE_POINT` on Windows) and without
/// blocking on a FIFO (`O_NONBLOCK`), and the **opened** handle is checked to
/// be a regular file, so a symlink swapped in after the first check is still
/// refused. Its size is then compared with `len` and measured again after
/// the cut.
pub async fn fs_shorten(path: PathBuf, label: String, len: u64) -> Result<u64, FileError> {
    tokio::task::spawn_blocking(move || {
        let meta = std::fs::symlink_metadata(&path).map_err(|e| io_error(e, &label))?;
        if !meta.file_type().is_file() {
            return Err(shorten_not_regular(&label));
        }
        let mut options = std::fs::OpenOptions::new();
        options.write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            // FILE_FLAG_OPEN_REPARSE_POINT: open a symlink itself, never its
            // target; the type check below then refuses it.
            options.custom_flags(0x0020_0000);
        }
        let file = options.open(&path).map_err(|e| io_error(e, &label))?;
        let opened = file.metadata().map_err(|e| io_error(e, &label))?;
        if !opened.file_type().is_file() {
            return Err(shorten_not_regular(&label));
        }
        if len > opened.len() {
            return Err(shorten_would_extend(&label, opened.len(), len));
        }
        file.set_len(len).map_err(|e| io_error(e, &label))?;
        file.sync_all().map_err(|e| io_error(e, &label))?;
        Ok(file.metadata().map_err(|e| io_error(e, &label))?.len())
    })
    .await
    .map_err(|e| FileError::OperationFailed(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(name);
        (dir, path)
    }

    fn label(path: &std::path::Path) -> String {
        path.display().to_string()
    }

    #[tokio::test]
    async fn read_range_returns_the_slice_and_a_short_read_at_eof() {
        let (_dir, path) = temp("f");
        std::fs::write(&path, b"0123456789").unwrap();
        let l = label(&path);
        assert_eq!(
            fs_read_range(path.clone(), l.clone(), 2, 3).await.unwrap(),
            b"234"
        );
        assert_eq!(
            fs_read_range(path.clone(), l.clone(), 8, 5).await.unwrap(),
            b"89"
        );
        assert!(fs_read_range(path.clone(), l.clone(), 10, 5)
            .await
            .unwrap()
            .is_empty());
        assert!(fs_read_range(path, l, 99, 5).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn read_range_of_a_missing_file_is_not_found() {
        let (_dir, path) = temp("missing");
        let l = label(&path);
        assert!(matches!(
            fs_read_range(path, l, 0, 4).await,
            Err(FileError::NotFound(_))
        ));
    }

    /// A FIFO with no writer is refused promptly (#7691): the open never
    /// waits for a writer that may never come.
    #[cfg(unix)]
    #[tokio::test]
    async fn read_range_refuses_a_fifo_without_blocking() {
        let (_dir, fifo) = temp("fifo");
        let c = std::ffi::CString::new(fifo.to_str().unwrap()).unwrap();
        // SAFETY: `c` is a valid NUL-terminated path.
        assert_eq!(unsafe { libc::mkfifo(c.as_ptr(), 0o600) }, 0);
        let err = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            fs_read_range(fifo.clone(), label(&fifo), 0, 16),
        )
        .await
        .expect("read_range on a FIFO must not block")
        .unwrap_err();
        assert!(err.to_string().contains("not a regular file"), "{err}");
    }

    /// A character device that never ends is refused rather than read
    /// slice after full slice (#7691).
    #[cfg(unix)]
    #[tokio::test]
    async fn read_range_refuses_a_character_device() {
        let dev = PathBuf::from("/dev/zero");
        let err = fs_read_range(dev, "/dev/zero".into(), 0, 16)
            .await
            .unwrap_err();
        assert!(err.to_string().contains("not a regular file"), "{err}");
    }

    /// A symlink to a regular file still reads its target's range.
    #[cfg(unix)]
    #[tokio::test]
    async fn read_range_follows_a_symlink_to_a_regular_file() {
        let (dir, target) = temp("target");
        std::fs::write(&target, b"0123456789").unwrap();
        let link = dir.path().join("link");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert_eq!(
            fs_read_range(link.clone(), label(&link), 3, 4)
                .await
                .unwrap(),
            b"3456"
        );
    }

    #[tokio::test]
    async fn write_range_truncates_at_zero_and_appends_at_the_exact_size() {
        let (_dir, path) = temp("f");
        std::fs::write(&path, b"old contents").unwrap();
        let l = label(&path);
        fs_write_range(path.clone(), l.clone(), 0, b"abc".to_vec())
            .await
            .unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"abc");
        fs_write_range(path.clone(), l, 3, b"def".to_vec())
            .await
            .unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"abcdef");
    }

    #[tokio::test]
    async fn write_range_refuses_an_offset_that_is_not_the_current_size() {
        let (_dir, path) = temp("f");
        std::fs::write(&path, b"abcdef").unwrap();
        let l = label(&path);
        // Behind the end: would overwrite bytes already there.
        let err = fs_write_range(path.clone(), l.clone(), 4, b"X".to_vec())
            .await
            .unwrap_err();
        assert!(
            err.to_string().contains("holds 6 bytes, expected 4"),
            "{err}"
        );
        // Past the end: would leave a gap.
        assert!(fs_write_range(path.clone(), l, 9, b"X".to_vec())
            .await
            .is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"abcdef");
    }

    #[tokio::test]
    async fn write_range_at_an_offset_needs_an_existing_file() {
        let (_dir, path) = temp("missing");
        let l = label(&path);
        assert!(matches!(
            fs_write_range(path, l, 3, b"X".to_vec()).await,
            Err(FileError::NotFound(_))
        ));
    }

    #[tokio::test]
    async fn write_range_of_nothing_at_zero_creates_an_empty_file() {
        let (_dir, path) = temp("empty");
        let l = label(&path);
        fs_write_range(path.clone(), l, 0, Vec::new())
            .await
            .unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"");
    }

    #[tokio::test]
    async fn create_new_creates_a_missing_file_with_its_data() {
        let (_dir, path) = temp("new");
        let l = label(&path);
        fs_create_new(path.clone(), l.clone(), b"abc".to_vec())
            .await
            .unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"abc");
        // The created file continues like any other upload.
        fs_write_range(path.clone(), l, 3, b"def".to_vec())
            .await
            .unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"abcdef");
    }

    #[tokio::test]
    async fn create_new_refuses_an_existing_file_and_leaves_it_untouched() {
        let (_dir, path) = temp("taken");
        std::fs::write(&path, b"precious").unwrap();
        let l = label(&path);
        assert!(matches!(
            fs_create_new(path.clone(), l.clone(), Vec::new()).await,
            Err(FileError::AlreadyExists(p)) if p == l
        ));
        assert_eq!(std::fs::read(&path).unwrap(), b"precious");
    }

    #[tokio::test]
    async fn create_new_refuses_an_existing_directory() {
        let (dir, _) = temp("unused");
        let l = label(dir.path());
        assert!(matches!(
            fs_create_new(dir.path().to_path_buf(), l, Vec::new()).await,
            Err(FileError::AlreadyExists(_))
        ));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn create_new_does_not_follow_a_dangling_symlink() {
        let (dir, link) = temp("link");
        let target = dir.path().join("target");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        let l = label(&link);
        assert!(matches!(
            fs_create_new(link, l, b"x".to_vec()).await,
            Err(FileError::AlreadyExists(_))
        ));
        assert!(!target.exists(), "the symlink target must not be created");
    }

    /// Windows refuses an exclusive create over a directory with "access
    /// denied"; an entry in the path's place still reads as "already exists",
    /// on every platform.
    #[test]
    fn a_refused_create_over_an_existing_entry_is_already_exists() {
        let (dir, file) = temp("file");
        std::fs::write(&file, b"x").unwrap();
        let denied = || std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        for path in [dir.path().to_path_buf(), file] {
            assert!(matches!(
                create_new_error(denied(), &path, "p"),
                FileError::AlreadyExists(l) if l == "p"
            ));
        }
        #[cfg(unix)]
        {
            let link = dir.path().join("dangling");
            std::os::unix::fs::symlink(dir.path().join("nowhere"), &link).unwrap();
            assert!(matches!(
                create_new_error(denied(), &link, "p"),
                FileError::AlreadyExists(_)
            ));
        }
    }

    /// With nothing in the path's place, a refusal keeps its own mapping.
    #[test]
    fn a_refused_create_of_a_missing_path_keeps_its_error() {
        let (_dir, missing) = temp("missing");
        let err = |kind| create_new_error(std::io::Error::from(kind), &missing, "p");
        assert!(matches!(
            err(std::io::ErrorKind::PermissionDenied),
            FileError::PermissionDenied(_)
        ));
        assert!(matches!(
            err(std::io::ErrorKind::NotFound),
            FileError::NotFound(_)
        ));
        assert!(matches!(
            err(std::io::ErrorKind::AlreadyExists),
            FileError::AlreadyExists(_)
        ));
    }

    /// A backend without an atomic exclusive create says so, rather than
    /// emulating one.
    #[tokio::test]
    async fn create_new_defaults_to_not_supported() {
        struct Plain;
        #[async_trait::async_trait]
        impl RangedFileAccess for Plain {
            async fn read_range(&self, _: &str, _: u64, _: u32) -> Result<Vec<u8>, FileError> {
                Ok(Vec::new())
            }
            async fn write_range(&self, _: &str, _: u64, _: &[u8]) -> Result<(), FileError> {
                Ok(())
            }
        }
        assert!(matches!(
            Plain.create_new("/f", b"").await,
            Err(FileError::NotSupported)
        ));
    }

    #[tokio::test]
    async fn shorten_cuts_a_regular_file_and_answers_its_size() {
        let (_dir, path) = temp("f");
        std::fs::write(&path, b"0123456789").unwrap();
        let l = label(&path);
        assert_eq!(fs_shorten(path.clone(), l.clone(), 4).await.unwrap(), 4);
        assert_eq!(std::fs::read(&path).unwrap(), b"0123");
        // Its own size is a no-op, and zero empties it.
        assert_eq!(fs_shorten(path.clone(), l.clone(), 4).await.unwrap(), 4);
        assert_eq!(fs_shorten(path.clone(), l, 0).await.unwrap(), 0);
        assert!(std::fs::read(&path).unwrap().is_empty());
    }

    #[tokio::test]
    async fn shorten_never_extends_a_file() {
        let (_dir, path) = temp("f");
        std::fs::write(&path, b"abc").unwrap();
        let err = fs_shorten(path.clone(), label(&path), 9).await.unwrap_err();
        assert!(err.to_string().contains("refusing to extend"), "{err}");
        assert_eq!(std::fs::read(&path).unwrap(), b"abc");
    }

    #[tokio::test]
    async fn shorten_of_a_missing_file_is_not_found_and_creates_nothing() {
        let (_dir, path) = temp("missing");
        assert!(matches!(
            fs_shorten(path.clone(), label(&path), 0).await,
            Err(FileError::NotFound(_))
        ));
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn shorten_refuses_a_directory() {
        let dir = tempfile::tempdir().unwrap();
        let err = fs_shorten(dir.path().to_path_buf(), "d".into(), 0)
            .await
            .unwrap_err();
        assert!(err.to_string().contains("not a regular file"), "{err}");
    }

    /// A symlink in the path's place is never followed: its target keeps
    /// every byte.
    #[cfg(unix)]
    #[tokio::test]
    async fn shorten_refuses_a_symlink_and_leaves_its_target_alone() {
        let (dir, target) = temp("target");
        std::fs::write(&target, b"keep me").unwrap();
        let link = dir.path().join("link");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        let err = fs_shorten(link.clone(), label(&link), 0).await.unwrap_err();
        assert!(err.to_string().contains("not a regular file"), "{err}");
        assert_eq!(std::fs::read(&target).unwrap(), b"keep me");
    }

    /// A FIFO is refused without blocking on an open that waits for a reader.
    #[cfg(unix)]
    #[tokio::test]
    async fn shorten_refuses_a_fifo_without_blocking() {
        let (_dir, fifo) = temp("fifo");
        let c = std::ffi::CString::new(fifo.to_str().unwrap()).unwrap();
        // SAFETY: `c` is a valid NUL-terminated path.
        assert_eq!(unsafe { libc::mkfifo(c.as_ptr(), 0o600) }, 0);
        let err = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            fs_shorten(fifo.clone(), label(&fifo), 0),
        )
        .await
        .expect("never blocks")
        .unwrap_err();
        assert!(err.to_string().contains("not a regular file"), "{err}");
    }
}
