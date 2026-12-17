//! Shared russh-sftp mechanics consumed by every SFTP path in the workspace.
//!
//! Two SFTP implementations historically forked the same low-level russh-sftp
//! plumbing: the core `SftpFileBrowser` (the
//! [`FileBrowser`](crate::files::FileBrowser) trait path) and the desktop
//! `SftpSession` / transfer subsystem in `src-tauri`. Both opened the SFTP
//! subsystem the same way and mapped `readdir` / `stat` attributes into
//! [`FileEntry`] with byte-for-byte identical logic (#2075). That duplication
//! is what let the two paths drift.
//!
//! This module holds that shared mechanism once so both consume it:
//!
//! * [`open_sftp_subsystem`] — open a fresh SFTP subsystem channel on an
//!   authenticated SSH session (also used by the desktop transfer subsystem's
//!   dedicated per-transfer channel and by `remote_exec`).
//! * [`list_dir`] / [`stat`] — turn russh-sftp attributes into [`FileEntry`]
//!   rows, including the best-effort `readlink` for symlink rows.
//!
//! Capabilities that remain desktop-only (elevated `sudo` writes, the write-open
//! writability probe, the transfer queue) stay in `src-tauri`; they are layered
//! *on top of* these shared primitives rather than forking them.

use futures_util::stream::{self, StreamExt};
use russh_sftp::client::error::Error as RusshSftpError;
use russh_sftp::client::RawSftpSession as RawSftp;
use russh_sftp::client::SftpSession as RusshSftp;
use russh_sftp::protocol::{FileAttributes, StatusCode};

use crate::errors::FileError;
use crate::files::listing::{bounded_page, single_listing, ListPage, PageRequest};

use crate::files::utils::{chrono_from_epoch, format_permissions, writable_from_permissions};
use crate::files::FileEntry;

use super::handler::SshSession;

/// Failure while opening an SFTP subsystem channel on an SSH session.
///
/// Distinguishes the three steps so callers can surface a precise message.
#[derive(Debug)]
pub enum OpenSftpError {
    /// Opening the SSH session channel failed.
    ChannelOpen(russh::Error),
    /// Requesting the `sftp` subsystem on the channel failed.
    Subsystem(russh::Error),
    /// The SFTP protocol handshake / init failed.
    Init(RusshSftpError),
}

impl std::fmt::Display for OpenSftpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            OpenSftpError::ChannelOpen(e) => write!(f, "SFTP channel open failed: {e}"),
            OpenSftpError::Subsystem(e) => write!(f, "SFTP subsystem request failed: {e}"),
            OpenSftpError::Init(e) => write!(f, "SFTP init failed: {e}"),
        }
    }
}

impl std::error::Error for OpenSftpError {}

/// Open a **fresh** SFTP subsystem on the given authenticated SSH session.
///
/// Opens a new session channel, requests the `sftp` subsystem, and completes the
/// russh-sftp handshake. The returned [`RusshSftp`] owns its own channel, so
/// callers may open several independent SFTP sessions on one SSH connection
/// (e.g. the desktop transfer subsystem's dedicated per-transfer channel, #1245,
/// which runs a copy without holding the browsing channel's lock).
pub async fn open_sftp_subsystem(session: &SshSession) -> Result<RusshSftp, OpenSftpError> {
    let channel = session
        .channel_open_session()
        .await
        .map_err(OpenSftpError::ChannelOpen)?;
    channel
        .request_subsystem(true, "sftp")
        .await
        .map_err(OpenSftpError::Subsystem)?;
    RusshSftp::new(channel.into_stream())
        .await
        .map_err(OpenSftpError::Init)
}

/// Open an SFTP channel on `session` for paged folder listings (#7736).
///
/// `SftpSession::read_dir` reads a whole folder before it returns. The raw
/// protocol session reads it one `readdir` batch at a time, so a listing on
/// it stops once its page is full ([`list_dir_page`]).
pub async fn open_listing_channel(session: &SshSession) -> Result<RawSftp, OpenSftpError> {
    let channel = session
        .channel_open_session()
        .await
        .map_err(OpenSftpError::ChannelOpen)?;
    channel
        .request_subsystem(true, "sftp")
        .await
        .map_err(OpenSftpError::Subsystem)?;
    let raw = RawSftp::new(channel.into_stream());
    raw.init().await.map_err(OpenSftpError::Init)?;
    Ok(raw)
}

/// Build a [`FileEntry`] from russh-sftp [`FileAttributes`].
///
/// Shared by [`list_dir`] and [`stat`] so the desktop and core paths derive the
/// `permissions` string and the conservative `writable` hint identically. The
/// caller supplies the entry `name`, its full `path`, and any resolved
/// `symlink_target` (a directory-listing row resolves it via `readlink`; a
/// `stat` never does).
fn attrs_to_file_entry(
    name: String,
    path: String,
    meta: &FileAttributes,
    symlink_target: Option<String>,
) -> FileEntry {
    let permissions = meta.permissions.map(format_permissions);
    let writable = permissions.as_deref().and_then(writable_from_permissions);
    FileEntry {
        name,
        path,
        is_directory: meta.is_dir(),
        size: meta.size.unwrap_or(0),
        modified: meta
            .mtime
            .map(|t| chrono_from_epoch(t as u64))
            .unwrap_or_default(),
        permissions,
        writable,
        is_symlink: meta.is_symlink(),
        symlink_target,
        hidden: false,
        // russh-sftp decodes names lossily before they reach termiHub, so a
        // name that was not valid UTF-8 cannot be told apart here (#7735).
        undecodable_name: false,
        raw_path: None,
    }
}

/// How many symlink targets a listing resolves at once (#7724). The lookups
/// are pipelined on the one SFTP channel instead of one round-trip after
/// another.
const READLINK_CONCURRENCY: usize = 16;

/// Why [`list_dir`] failed.
#[derive(Debug)]
pub enum ListDirError {
    /// The server refused or failed the `readdir`.
    Sftp(RusshSftpError),
    /// The folder has more entries than one listing carries
    /// ([`crate::files::listing`], #7724).
    TooLarge(FileError),
}

impl ListDirError {
    /// The [`FileError`] for this failure: a too-large folder as itself, a
    /// server failure through `sftp_error`, each caller's own wording.
    pub fn into_file_error(
        self,
        sftp_error: impl FnOnce(RusshSftpError) -> FileError,
    ) -> FileError {
        match self {
            Self::Sftp(e) => sftp_error(e),
            Self::TooLarge(e) => e,
        }
    }
}

/// List a remote directory, mapping each row into a [`FileEntry`].
///
/// Filters out `.`, `..` and names that are not one path component
/// ([`crate::files::entry_name::is_listable_name`]). A folder over the
/// listing bound ([`crate::files::listing`], #7724) is refused before any
/// per-entry work. `read_dir` returns lstat-style attributes, so `is_symlink`
/// flags the link itself; for link rows only, the target is resolved with a
/// best-effort `read_link`, several at a time (a plain file
/// never triggers the extra round-trip, and a failed `read_link` yields
/// `None` rather than an error).
pub async fn list_dir(sftp: &RusshSftp, path: &str) -> Result<Vec<FileEntry>, ListDirError> {
    let rows: Vec<(String, FileAttributes)> = sftp
        .read_dir(path)
        .await
        .map_err(ListDirError::Sftp)?
        .map(|entry| {
            (
                entry.file_name().to_string_lossy().into_owned(),
                entry.metadata(),
            )
        })
        // `.`, `..` and any name that is not one path component (`../../x`, a
        // NUL) name no real entry; a hostile server could send them (#7293).
        .filter(|(name, _)| crate::files::entry_name::is_listable_name(name))
        .collect();
    crate::files::listing::check_listing_count(rows.len()).map_err(ListDirError::TooLarge)?;

    let parent = path.trim_end_matches('/');
    let entries: Vec<FileEntry> = stream::iter(rows)
        .map(|(name, meta)| async move {
            let full_path = format!("{parent}/{name}");
            let symlink_target = if meta.is_symlink() {
                sftp.read_link(full_path.clone())
                    .await
                    .ok()
                    .map(|t| t.to_string_lossy().into_owned())
            } else {
                None
            };
            attrs_to_file_entry(name, full_path, &meta, symlink_target)
        })
        .buffered(READLINK_CONCURRENCY)
        .collect()
        .await;
    crate::files::listing::check_listing(&entries).map_err(ListDirError::TooLarge)?;
    Ok(entries)
}

/// The page `page` of the folder at `path`, read on a raw SFTP channel
/// (#7736, [`open_listing_channel`]).
///
/// The folder is read one `readdir` batch at a time: the rows before the
/// page are skipped as they arrive, and reading stops at the first listable
/// row after the page, so no more than one batch past the page is ever held.
/// Only the page's own links have their target resolved. Rows are filtered
/// as in [`list_dir`], and the cursor counts listable rows only.
pub async fn list_dir_page(
    raw: &RawSftp,
    path: &str,
    page: PageRequest,
) -> Result<ListPage, ListDirError> {
    let handle = raw.opendir(path).await.map_err(ListDirError::Sftp)?.handle;
    let read = read_page_rows(raw, &handle, page).await;
    // Best effort: a failed close leaves only a server-side handle behind.
    let _ = raw.close(handle).await;
    let (rows, more_after) = read?;

    let parent = path.trim_end_matches('/');
    let entries: Vec<FileEntry> = stream::iter(rows)
        .map(|(name, meta)| async move {
            let full_path = format!("{parent}/{name}");
            let symlink_target = if meta.is_symlink() {
                raw.readlink(full_path.clone())
                    .await
                    .ok()
                    .and_then(|name| name.files.into_iter().next())
                    .map(|file| file.filename.to_string_lossy().into_owned())
            } else {
                None
            };
            attrs_to_file_entry(name, full_path, &meta, symlink_target)
        })
        .buffered(READLINK_CONCURRENCY)
        .collect()
        .await;
    bounded_page(entries, page, more_after).map_err(ListDirError::TooLarge)
}

/// The listable rows of `page` from the open folder `handle`, and whether a
/// listable row follows them.
async fn read_page_rows(
    raw: &RawSftp,
    handle: &russh_sftp::protocol::SftpHandle,
    page: PageRequest,
) -> Result<(Vec<(String, FileAttributes)>, bool), ListDirError> {
    let mut skipped = 0;
    let mut rows = Vec::new();
    loop {
        let batch = match raw.readdir(handle).await {
            Ok(name) => name.files,
            Err(RusshSftpError::Status(status)) if status.status_code == StatusCode::Eof => {
                return Ok((rows, false));
            }
            Err(e) => return Err(ListDirError::Sftp(e)),
        };
        for file in batch {
            // `.`, `..` and any name that is not one path component name no
            // real entry (#7293).
            if !crate::files::entry_name::is_listable_name(&file.filename.to_string_lossy()) {
                continue;
            }
            if skipped < page.offset {
                skipped += 1;
                continue;
            }
            if rows.len() == page.limit {
                return Ok((rows, true));
            }
            rows.push((file.filename.to_string_lossy().into_owned(), file.attrs));
        }
    }
}

/// The whole folder at `path`, read on a raw SFTP channel: its first page
/// when that ends the folder, otherwise a refusal as too large, after
/// reading no more than the listing bound (#7736).
pub async fn list_dir_raw(raw: &RawSftp, path: &str) -> Result<Vec<FileEntry>, ListDirError> {
    let page = list_dir_page(raw, path, PageRequest::first()).await?;
    single_listing(page).map_err(ListDirError::TooLarge)
}

/// Stat a single remote path, mapping the result into a [`FileEntry`].
///
/// `metadata` follows symlinks, so `is_symlink` reports the *target*'s type and
/// no link target is resolved. The error propagates as the native russh-sftp
/// error for the caller to wrap.
pub async fn stat(sftp: &RusshSftp, path: &str) -> Result<FileEntry, RusshSftpError> {
    let meta = sftp.metadata(path).await?;
    let name = std::path::Path::new(path)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    Ok(attrs_to_file_entry(name, path.to_string(), &meta, None))
}

#[cfg(test)]
#[path = "sftp_list_tests.rs"]
mod list_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use russh_sftp::protocol::FileMode;

    /// Build attributes with a raw permission bitmask (mode bits + type bits).
    fn attrs(perm: u32, size: u64, mtime: u32) -> FileAttributes {
        FileAttributes {
            size: Some(size),
            uid: None,
            user: None,
            gid: None,
            group: None,
            permissions: Some(perm),
            atime: None,
            mtime: Some(mtime),
        }
    }

    /// A regular file maps its permission string, a writable hint, size and
    /// mtime, and carries no symlink metadata.
    #[test]
    fn attrs_to_file_entry_regular_file() {
        // rw-r--r-- regular file.
        let perm = FileMode::REG.bits() | 0o644;
        let entry = attrs_to_file_entry(
            "notes.txt".to_string(),
            "/home/u/notes.txt".to_string(),
            &attrs(perm, 1234, 1_600_000_000),
            None,
        );
        assert_eq!(entry.name, "notes.txt");
        assert_eq!(entry.path, "/home/u/notes.txt");
        assert!(!entry.is_directory);
        assert_eq!(entry.size, 1234);
        assert_eq!(entry.permissions.as_deref(), Some("rw-r--r--"));
        // Owner-write present → conservative hint says writable.
        assert_eq!(entry.writable, Some(true));
        assert!(!entry.is_symlink);
        assert_eq!(entry.symlink_target, None);
        assert!(!entry.modified.is_empty());
    }

    /// A directory sets `is_directory` from the mode's DIR bit.
    #[test]
    fn attrs_to_file_entry_directory() {
        let perm = FileMode::DIR.bits() | 0o755;
        let entry = attrs_to_file_entry(
            "src".to_string(),
            "/home/u/src".to_string(),
            &attrs(perm, 4096, 1_600_000_000),
            None,
        );
        assert!(entry.is_directory);
        assert_eq!(entry.permissions.as_deref(), Some("rwxr-xr-x"));
    }

    /// setuid/setgid/sticky reach the permission string (#6649); dropping them
    /// let the permissions editor write them back as cleared.
    #[test]
    fn attrs_to_file_entry_keeps_special_bits() {
        let dir = attrs_to_file_entry(
            "tmp".to_string(),
            "/tmp".to_string(),
            &attrs(FileMode::DIR.bits() | 0o1777, 4096, 1_600_000_000),
            None,
        );
        assert_eq!(dir.permissions.as_deref(), Some("rwxrwxrwt"));
        let helper = attrs_to_file_entry(
            "su".to_string(),
            "/bin/su".to_string(),
            &attrs(FileMode::REG.bits() | 0o6755, 10, 1_600_000_000),
            None,
        );
        assert_eq!(helper.permissions.as_deref(), Some("rwsr-sr-x"));
    }

    /// A read-only-for-all file yields a `Some(false)` writable hint.
    #[test]
    fn attrs_to_file_entry_read_only_hint() {
        let perm = FileMode::REG.bits() | 0o444;
        let entry = attrs_to_file_entry(
            "ro".to_string(),
            "/ro".to_string(),
            &attrs(perm, 0, 0),
            None,
        );
        assert_eq!(entry.writable, Some(false));
    }

    /// A symlink row keeps the link flag and the caller-resolved target.
    #[test]
    fn attrs_to_file_entry_symlink_keeps_target() {
        let perm = FileMode::LNK.bits() | 0o777;
        let entry = attrs_to_file_entry(
            "link".to_string(),
            "/link".to_string(),
            &attrs(perm, 0, 0),
            Some("/real/target".to_string()),
        );
        assert!(entry.is_symlink);
        assert_eq!(entry.symlink_target.as_deref(), Some("/real/target"));
    }

    /// Absent permissions leave both the string and the writable hint `None`.
    #[test]
    fn attrs_to_file_entry_missing_permissions() {
        let meta = FileAttributes {
            size: None,
            uid: None,
            user: None,
            gid: None,
            group: None,
            permissions: None,
            atime: None,
            mtime: None,
        };
        let entry = attrs_to_file_entry("x".to_string(), "/x".to_string(), &meta, None);
        assert_eq!(entry.permissions, None);
        assert_eq!(entry.writable, None);
        // A missing size defaults to 0 and a missing mtime to the epoch default.
        assert_eq!(entry.size, 0);
    }

    /// `OpenSftpError` renders a distinct, step-identifying message per variant.
    #[test]
    fn open_sftp_error_messages_identify_the_step() {
        let init = OpenSftpError::Init(RusshSftpError::Timeout);
        assert!(init.to_string().starts_with("SFTP init failed:"));
    }
}
