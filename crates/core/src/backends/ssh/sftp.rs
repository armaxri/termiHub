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

use std::time::Duration;

use futures_util::stream::{self, StreamExt};
use russh_sftp::client::error::Error as RusshSftpError;
use russh_sftp::client::RawSftpSession as RawSftp;
use russh_sftp::client::SftpSession as RusshSftp;
use russh_sftp::protocol::{FileAttributes, SftpString, StatusCode};

use crate::errors::FileError;
use crate::files::listing::{bounded_page, single_listing, ListPage, PageRequest};

use crate::files::owner::FileOwner;
use crate::files::utils::{chrono_from_epoch, format_permissions, writable_from_permissions};
use crate::files::FileEntry;

use super::handler::SshSession;
use super::sftp_path;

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

/// The longest a caller that streams a file over SFTP lets it go without
/// progress before its own stall guard gives up.
///
/// The transfer queue gives up after 60 s without a byte (its `STALL_TIMEOUT`)
/// and the agent deploy after 30 s per chunk. Each must stay at or below this.
pub const STREAM_STALL_BOUND: Duration = Duration::from_secs(60);

/// How long one request of a streamed file may wait for its reply (#7995).
///
/// russh-sftp pipelines up to `max_concurrent_reads` reads, or
/// `max_concurrent_writes` writes, per file, and fails a request whose reply
/// takes longer than the session's request timeout (10 s by default). The
/// last request of a full window waits for every reply queued before it, so
/// on a slow link it timed out while data was still arriving: a 4 MiB read
/// window needs more than 400 KiB/s to beat 10 s. A caller whose stall guard
/// sees a reply at least every [`STREAM_STALL_BOUND`] gets the last one of a
/// window within the window's depth times that, so this is that product:
/// progress, not the latency of one request, decides that a stream stalled.
pub fn stream_request_timeout() -> Duration {
    let config = russh_sftp::client::Config::default();
    let depth = config
        .max_concurrent_reads
        .max(config.max_concurrent_writes);
    STREAM_STALL_BOUND.saturating_mul(u32::try_from(depth).unwrap_or(u32::MAX))
}

/// Let the streams of `sftp` wait [`stream_request_timeout`] for each reply.
///
/// The timeout is the session's, and a request takes the value it has when it
/// is sent. Call this once a file is open, and only on a session whose every
/// step is bounded by the caller's own stall guard: a lone request sent on it
/// afterwards waits as long, while a session left alone keeps the short
/// default that ends a request a dead server never answers.
pub fn allow_slow_streams(sftp: &RusshSftp) {
    sftp.set_timeout(stream_request_timeout().as_secs());
}

/// Give the requests sent on `sftp` from now on russh-sftp's short default
/// timeout again, as before [`allow_slow_streams`]: a channel that streams
/// one file after another opens each one this way (#8002).
pub fn keep_requests_short(sftp: &RusshSftp) {
    sftp.set_timeout(russh_sftp::client::Config::default().request_timeout_secs);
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
/// caller supplies the entry's full `path` as the bytes the server knows it
/// by, and any resolved `symlink_target` (a directory-listing row resolves
/// it via `readlink`; a `stat` never does).
///
/// A name that is not valid UTF-8 is shown lossily and flagged
/// `undecodable_name` (#7735); a path that is not valid UTF-8 (its own name
/// or a folder above it) also carries its bytes as `raw_path`, so the entry
/// is addressed by its raw address, as on the local filesystem (#7825).
fn attrs_to_file_entry(
    path: &[u8],
    meta: &FileAttributes,
    symlink_target: Option<String>,
) -> FileEntry {
    let permissions = meta.permissions.map(format_permissions);
    let writable = permissions.as_deref().and_then(writable_from_permissions);
    let name = sftp_path::file_name(path);
    FileEntry {
        name: String::from_utf8_lossy(name).into_owned(),
        path: String::from_utf8_lossy(path).into_owned(),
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
        undecodable_name: std::str::from_utf8(name).is_err(),
        raw_path: sftp_path::raw_path_of(path),
        owner: sftp_owner(meta),
    }
}

/// The owner SFTP reports for an entry (#8318): the numeric ids. SFTP v3
/// carries no names, so `user`/`group` stay empty unless the library has them.
fn sftp_owner(meta: &FileAttributes) -> Option<FileOwner> {
    (meta.uid.is_some() || meta.gid.is_some()).then(|| FileOwner {
        uid: meta.uid,
        gid: meta.gid,
        user: meta.user.clone(),
        group: meta.group.clone(),
    })
}

/// The full path of the row `name` in the folder `parent` (bytes, trailing
/// slashes trimmed): `parent/name`, the root's rows `/name`.
fn row_path(parent: &[u8], name: &[u8]) -> Vec<u8> {
    let mut full = parent.to_vec();
    full.push(b'/');
    full.extend_from_slice(name);
    full
}

/// `path` without its trailing slashes (the root becomes empty, so its rows
/// join as `/name`).
fn trimmed(path: &SftpString) -> &[u8] {
    let bytes = path.as_bytes();
    let end = bytes.len() - bytes.iter().rev().take_while(|&&b| b == b'/').count();
    &bytes[..end]
}

/// Whether a row's name is one path component (#7293): not `.`, `..`, empty,
/// nor holding a `/` or a NUL. A lossy decode keeps all of those as they are.
fn listable(name: &SftpString) -> bool {
    crate::files::entry_name::is_listable_name(&name.to_string_lossy())
}

/// A link target for display: lossy when it is not valid UTF-8.
fn shown_target(target: SftpString) -> String {
    target.to_string_lossy().into_owned()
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
pub async fn list_dir(sftp: &RusshSftp, path: &SftpString) -> Result<Vec<FileEntry>, ListDirError> {
    let rows: Vec<(SftpString, FileAttributes)> = sftp
        .read_dir(path.clone())
        .await
        .map_err(ListDirError::Sftp)?
        .map(|entry| (entry.file_name(), entry.metadata()))
        // `.`, `..` and any name that is not one path component (`../../x`, a
        // NUL) name no real entry; a hostile server could send them (#7293).
        .filter(|(name, _)| listable(name))
        .collect();
    crate::files::listing::check_listing_count(rows.len()).map_err(ListDirError::TooLarge)?;

    let parent = trimmed(path);
    let entries: Vec<FileEntry> = stream::iter(rows)
        .map(|(name, meta)| async move {
            let full_path = row_path(parent, &name);
            let symlink_target = if meta.is_symlink() {
                sftp.read_link(full_path.as_slice())
                    .await
                    .ok()
                    .map(shown_target)
            } else {
                None
            };
            attrs_to_file_entry(&full_path, &meta, symlink_target)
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
    path: &SftpString,
    page: PageRequest,
) -> Result<ListPage, ListDirError> {
    let handle = raw
        .opendir(path.clone())
        .await
        .map_err(ListDirError::Sftp)?
        .handle;
    let read = read_page_rows(raw, &handle, page).await;
    // Best effort: a failed close leaves only a server-side handle behind.
    let _ = raw.close(handle).await;
    let (rows, more_after) = read?;

    let parent = trimmed(path);
    let entries: Vec<FileEntry> = stream::iter(rows)
        .map(|(name, meta)| async move {
            let full_path = row_path(parent, &name);
            let symlink_target = if meta.is_symlink() {
                raw.readlink(full_path.as_slice())
                    .await
                    .ok()
                    .and_then(|name| name.files.into_iter().next())
                    .map(|file| shown_target(file.filename))
            } else {
                None
            };
            attrs_to_file_entry(&full_path, &meta, symlink_target)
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
) -> Result<(Vec<(SftpString, FileAttributes)>, bool), ListDirError> {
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
            if !listable(&file.filename) {
                continue;
            }
            if skipped < page.offset {
                skipped += 1;
                continue;
            }
            if rows.len() == page.limit {
                return Ok((rows, true));
            }
            rows.push((file.filename, file.attrs));
        }
    }
}

/// The whole folder at `path`, read on a raw SFTP channel: its first page
/// when that ends the folder, otherwise a refusal as too large, after
/// reading no more than the listing bound (#7736).
pub async fn list_dir_raw(
    raw: &RawSftp,
    path: &SftpString,
) -> Result<Vec<FileEntry>, ListDirError> {
    let page = list_dir_page(raw, path, PageRequest::first()).await?;
    single_listing(page).map_err(ListDirError::TooLarge)
}

/// Stat a single remote path (the bytes the server knows it by), mapping
/// the result into a [`FileEntry`].
///
/// `metadata` follows symlinks, so `is_symlink` reports the *target*'s type and
/// no link target is resolved. The error propagates as the native russh-sftp
/// error for the caller to wrap.
pub async fn stat(sftp: &RusshSftp, path: &SftpString) -> Result<FileEntry, RusshSftpError> {
    let meta = sftp.metadata(path.clone()).await?;
    Ok(attrs_to_file_entry(path.as_bytes(), &meta, None))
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
            b"/home/u/notes.txt",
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

    /// The numeric owner reaches the entry; SFTP names none (#8318). No ids,
    /// no owner.
    #[test]
    fn attrs_to_file_entry_carries_the_numeric_owner() {
        let mut meta = attrs(0o100644, 1, 0);
        assert_eq!(attrs_to_file_entry(b"/a", &meta, None).owner, None);
        meta.uid = Some(1001);
        meta.gid = Some(20);
        let owner = attrs_to_file_entry(b"/a", &meta, None).owner.unwrap();
        assert_eq!(
            owner,
            FileOwner {
                uid: Some(1001),
                gid: Some(20),
                user: None,
                group: None,
            }
        );
    }

    /// A directory sets `is_directory` from the mode's DIR bit.
    #[test]
    fn attrs_to_file_entry_directory() {
        let perm = FileMode::DIR.bits() | 0o755;
        let entry = attrs_to_file_entry(b"/home/u/src", &attrs(perm, 4096, 1_600_000_000), None);
        assert!(entry.is_directory);
        assert_eq!(entry.permissions.as_deref(), Some("rwxr-xr-x"));
    }

    /// setuid/setgid/sticky reach the permission string (#6649); dropping them
    /// let the permissions editor write them back as cleared.
    #[test]
    fn attrs_to_file_entry_keeps_special_bits() {
        let dir = attrs_to_file_entry(
            b"/tmp",
            &attrs(FileMode::DIR.bits() | 0o1777, 4096, 1_600_000_000),
            None,
        );
        assert_eq!(dir.permissions.as_deref(), Some("rwxrwxrwt"));
        let helper = attrs_to_file_entry(
            b"/bin/su",
            &attrs(FileMode::REG.bits() | 0o6755, 10, 1_600_000_000),
            None,
        );
        assert_eq!(helper.permissions.as_deref(), Some("rwsr-sr-x"));
    }

    /// A read-only-for-all file yields a `Some(false)` writable hint.
    #[test]
    fn attrs_to_file_entry_read_only_hint() {
        let perm = FileMode::REG.bits() | 0o444;
        let entry = attrs_to_file_entry(b"/ro", &attrs(perm, 0, 0), None);
        assert_eq!(entry.writable, Some(false));
    }

    /// A symlink row keeps the link flag and the caller-resolved target.
    #[test]
    fn attrs_to_file_entry_symlink_keeps_target() {
        let perm = FileMode::LNK.bits() | 0o777;
        let entry = attrs_to_file_entry(
            b"/link",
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
        let entry = attrs_to_file_entry(b"/x", &meta, None);
        assert_eq!(entry.permissions, None);
        assert_eq!(entry.writable, None);
        // A missing size defaults to 0 and a missing mtime to the epoch default.
        assert_eq!(entry.size, 0);
    }

    /// A name that is not valid UTF-8 is shown lossily, flagged, and carries
    /// its path's bytes (#7825); a real name with U+FFFD is neither.
    #[test]
    fn attrs_to_file_entry_flags_a_name_that_is_not_utf8() {
        let meta = attrs(FileMode::REG.bits() | 0o644, 1, 0);
        let raw = attrs_to_file_entry(b"/srv/caf\xE9.txt", &meta, None);
        assert_eq!(raw.name, "caf\u{FFFD}.txt");
        assert_eq!(raw.path, "/srv/caf\u{FFFD}.txt");
        assert!(raw.undecodable_name);
        let address = crate::files::raw_path::raw_address(raw.raw_path.as_deref().expect("raw"));
        assert_eq!(
            sftp_path::wire(&address).expect("decodes").as_bytes(),
            b"/srv/caf\xE9.txt"
        );

        let decoy = attrs_to_file_entry("/srv/caf\u{FFFD}.txt".as_bytes(), &meta, None);
        assert!(!decoy.undecodable_name);
        assert_eq!(decoy.raw_path, None);
    }

    /// An entry in a folder whose name is not valid UTF-8 has a valid name
    /// but is addressed by its raw path (#7842, #7825).
    #[test]
    fn attrs_to_file_entry_in_a_raw_folder_carries_its_raw_path() {
        let meta = attrs(FileMode::REG.bits() | 0o644, 1, 0);
        let entry = attrs_to_file_entry(b"/srv/caf\xE9/notes.txt", &meta, None);
        assert_eq!(entry.name, "notes.txt");
        assert!(!entry.undecodable_name);
        assert!(entry.raw_path.is_some());
    }

    /// `OpenSftpError` renders a distinct, step-identifying message per variant.
    #[test]
    fn open_sftp_error_messages_identify_the_step() {
        let init = OpenSftpError::Init(RusshSftpError::Timeout);
        assert!(init.to_string().starts_with("SFTP init failed:"));
    }
}
