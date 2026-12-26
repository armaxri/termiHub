//! Replacing a remote file safely after an upload (#7299).
//!
//! An upload that writes straight into the destination truncates it at the
//! first byte, so a cancel, a failure or a lost connection leaves the user
//! with neither the old file nor the new one. Where the server allows it, an
//! upload therefore writes a hidden sibling first and moves it over the
//! destination in one step once every byte has arrived:
//!
//! - [`SftpFileBrowser::plan_replace`] decides, before any byte is written,
//!   whether the destination can be replaced that way;
//! - [`SftpFileBrowser::replace_with`] does the final move;
//! - [`SftpFileBrowser::save_replacing`] saves a whole file the same way, for
//!   the editor's save (#7725).
//!
//! The move is the OpenSSH `posix-rename@openssh.com` extension: plain SFTP v3
//! `SSH_FXP_RENAME` refuses to overwrite an existing file. `russh-sftp` does
//! not expose the extension, so it is sent here as a raw extended request on a
//! channel of its own.
//!
//! The partial is not used, and the upload writes in place as before, when:
//!
//! - the server does not advertise `posix-rename@openssh.com`;
//! - the destination is a symbolic link (a rename would replace the link,
//!   not the file it points at);
//! - the destination has more than one hard link (a rename would split it
//!   from its other names). SFTP v3 attributes carry no link count, so it is
//!   read from the `ls -l` style long name of the folder listing, which
//!   OpenSSH fills in; a server that leaves it out is taken at one link;
//! - the destination is not writable (a rename would get around its write
//!   protection; tried by opening it for writing, without truncating);
//! - its folder does not let us create the partial.

use russh_sftp::client::RawSftpSession;
use russh_sftp::protocol::{FileAttributes, OpenFlags, Packet, SftpString, StatusCode};

use super::sftp_path;
use super::SftpFileBrowser;
use crate::errors::FileError;
use crate::files::partial::{random_tag, remote_partial_path};

/// The OpenSSH extension that renames over an existing file.
pub const POSIX_RENAME: &str = "posix-rename@openssh.com";

pub use crate::files::ReplacePlan;
use crate::files::ReplacePreview;

/// A raw SFTP session on a channel of its own, with the extensions the server
/// advertised.
struct RawChannel {
    sftp: RawSftpSession,
    posix_rename: bool,
}

/// Append `s` as an SSH `string` (a `u32` length, then the bytes).
fn put_string(buf: &mut Vec<u8>, s: &[u8]) {
    let len = u32::try_from(s.len()).unwrap_or(u32::MAX);
    buf.extend_from_slice(&len.to_be_bytes());
    buf.extend_from_slice(s);
}

/// The request body of `posix-rename@openssh.com`: old path, new path.
pub(crate) fn posix_rename_body(from: impl AsRef<[u8]>, to: impl AsRef<[u8]>) -> Vec<u8> {
    let (from, to) = (from.as_ref(), to.as_ref());
    let mut body = Vec::with_capacity(8 + from.len() + to.len());
    put_string(&mut body, from);
    put_string(&mut body, to);
    body
}

/// The link count in an `ls -l` style long name (`-rw-r--r--  2 user …`).
/// `None` when the name has no number there (`russh-sftp` servers write `0`).
pub(crate) fn link_count(longname: &str) -> Option<u64> {
    longname
        .split_whitespace()
        .nth(1)
        .and_then(|n| n.parse().ok())
        .filter(|n| *n > 0)
}

impl RawChannel {
    /// The number of names the file `path` has, when the folder listing says.
    async fn links(&self, path: &SftpString) -> Option<u64> {
        let (dir, name) = sftp_path::split(path);
        let handle = self.sftp.opendir(dir).await.ok()?.handle;
        let mut found = None;
        // Bounded, so a huge or endless listing cannot hold the upload.
        for _ in 0..4096 {
            match self.sftp.readdir(&handle).await {
                Ok(batch) => {
                    if let Some(file) = batch.files.iter().find(|f| f.filename.as_bytes() == name) {
                        found = link_count(&file.longname);
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        let _ = self.sftp.close(handle).await;
        found
    }
}

impl RawChannel {
    /// Give `partial` the owner `old` names, when it differs. Best-effort:
    /// only root may hand a file to another user (#7725).
    async fn copy_owner(&self, old: &FileAttributes, partial: &SftpString) {
        let (Some(uid), Some(gid)) = (old.uid, old.gid) else {
            return;
        };
        let Ok(new) = self.sftp.lstat(partial.clone()).await else {
            return;
        };
        if (new.attrs.uid, new.attrs.gid) == (Some(uid), Some(gid)) {
            return;
        }
        let owner = FileAttributes {
            uid: Some(uid),
            gid: Some(gid),
            ..FileAttributes::default()
        };
        if let Err(e) = self.sftp.setstat(partial.clone(), owner).await {
            tracing::debug!(error = %e, "could not copy the owner onto the partial");
        }
    }

    /// Whether the file `path` may be written: opened for writing, without
    /// truncating, and closed again at once.
    async fn writable(&self, path: &SftpString) -> bool {
        match self
            .sftp
            .open(path.clone(), OpenFlags::WRITE, FileAttributes::default())
            .await
        {
            Ok(handle) => {
                let _ = self.sftp.close(handle.handle).await;
                true
            }
            Err(_) => false,
        }
    }
}

impl SftpFileBrowser {
    /// Open a raw SFTP session on a fresh channel and learn its extensions.
    async fn open_raw(&self) -> Result<RawChannel, FileError> {
        let session = self.session_handle().await?;
        let channel = session
            .channel_open_session()
            .await
            .map_err(|e| FileError::OperationFailed(format!("SFTP channel open failed: {e}")))?;
        channel
            .request_subsystem(true, "sftp")
            .await
            .map_err(|e| FileError::OperationFailed(format!("SFTP subsystem failed: {e}")))?;
        let sftp = RawSftpSession::new(channel.into_stream());
        let version = sftp
            .init()
            .await
            .map_err(|e| FileError::OperationFailed(format!("SFTP init failed: {e}")))?;
        let posix_rename = version
            .extensions
            .get(POSIX_RENAME)
            .is_some_and(|v| v == "1");
        Ok(RawChannel { sftp, posix_rename })
    }

    /// Decide how an upload to `dest` writes it, before any byte is written
    /// (#7299). `partial` is the hidden sibling a staged upload writes; it is
    /// created (empty, or kept when a resumed upload already wrote it) to
    /// prove the folder lets us, so a [`ReplacePlan::Staged`] upload can open
    /// it at once.
    ///
    /// Never fails: anything it cannot establish falls back to the in-place
    /// write every upload used before.
    pub async fn plan_replace(&self, dest: &str, partial: &str) -> ReplacePlan {
        let raw = match self.open_raw().await {
            Ok(raw) => raw,
            Err(e) => {
                tracing::debug!(error = %e, "could not plan the upload; writing in place");
                return ReplacePlan::InPlace {
                    existed: self.remote_exists(dest).await,
                };
            }
        };
        // A raw address that does not decode is written in place, where it
        // fails with its own error.
        let (Ok(dest_bytes), Ok(partial_bytes)) = (sftp_path::wire(dest), sftp_path::wire(partial))
        else {
            return ReplacePlan::InPlace { existed: true };
        };
        let existed = match raw.sftp.lstat(dest_bytes.clone()).await {
            Ok(attrs) => Some(attrs.attrs),
            Err(russh_sftp::client::error::Error::Status(s))
                if s.status_code == StatusCode::NoSuchFile =>
            {
                None
            }
            // Not knowing what is there, never move anything over it.
            Err(_) => return ReplacePlan::InPlace { existed: true },
        };
        if !raw.posix_rename {
            return ReplacePlan::InPlace {
                existed: existed.is_some(),
            };
        }
        if let Some(attrs) = &existed {
            if !attrs.file_type().is_file()
                || raw.links(&dest_bytes).await.is_some_and(|n| n > 1)
                || !raw.writable(&dest_bytes).await
            {
                return ReplacePlan::InPlace { existed: true };
            }
        }
        // The folder must let us create the partial. A resumed upload's
        // partial is kept (no truncate).
        let created = raw
            .sftp
            .open(
                partial_bytes,
                OpenFlags::CREATE | OpenFlags::WRITE,
                FileAttributes::default(),
            )
            .await;
        match created {
            Ok(handle) => {
                let _ = raw.sftp.close(handle.handle).await;
                ReplacePlan::Staged
            }
            Err(e) => {
                tracing::debug!(error = %e, "cannot create the upload's partial; writing in place");
                ReplacePlan::InPlace {
                    existed: existed.is_some(),
                }
            }
        }
    }

    /// Tell, without changing anything on the server, how an upload over
    /// `dest` would write it (#9214): the conflict question asks before the
    /// user confirms "Upload and replace", where [`plan_replace`] cannot run
    /// (it creates the partial).
    ///
    /// [`ReplacePreview::InPlace`] when the server does not offer
    /// `posix-rename@openssh.com` (learnt once per connection), or `dest` is a
    /// symbolic link, not a plain file, or has another hard link. It only
    /// reads: one `lstat` and, for a plain file, one folder listing for the
    /// link count. Anything it cannot read is [`ReplacePreview::Unknown`].
    ///
    /// [`plan_replace`]: Self::plan_replace
    pub async fn preview_replace(&self, dest: &str) -> ReplacePreview {
        if self.known_posix_rename().await == Some(false) {
            return ReplacePreview::InPlace;
        }
        let raw = match self.open_raw().await {
            Ok(raw) => raw,
            Err(e) => {
                tracing::debug!(error = %e, "could not preview the replace");
                return ReplacePreview::Unknown;
            }
        };
        self.remember_posix_rename(raw.posix_rename).await;
        if !raw.posix_rename {
            return ReplacePreview::InPlace;
        }
        let Ok(dest_bytes) = sftp_path::wire(dest) else {
            return ReplacePreview::Unknown;
        };
        match raw.sftp.lstat(dest_bytes.clone()).await {
            Ok(attrs) => {
                if !attrs.attrs.file_type().is_file()
                    || raw.links(&dest_bytes).await.is_some_and(|n| n > 1)
                {
                    ReplacePreview::InPlace
                } else {
                    ReplacePreview::Staged
                }
            }
            Err(russh_sftp::client::error::Error::Status(s))
                if s.status_code == StatusCode::NoSuchFile =>
            {
                ReplacePreview::Staged
            }
            Err(_) => ReplacePreview::Unknown,
        }
    }

    /// Move the finished partial `partial` over `dest` in one step (#7299),
    /// giving it the permission bits of the file it replaces first (a file
    /// written in place would have kept them). On any error `dest` is
    /// unchanged and `partial` is still there.
    pub async fn replace_with(&self, partial: &str, dest: &str) -> Result<(), FileError> {
        let raw = self.open_raw().await?;
        if !raw.posix_rename {
            return Err(FileError::OperationFailed(format!(
                "the server no longer offers {POSIX_RENAME}"
            )));
        }
        let dest_bytes = sftp_path::wire(dest)?;
        let partial_bytes = sftp_path::wire(partial)?;
        if let Ok(attrs) = raw.sftp.lstat(dest_bytes.clone()).await {
            if let Some(mode) = attrs
                .attrs
                .permissions
                .filter(|_| attrs.attrs.file_type().is_file())
            {
                let keep = FileAttributes {
                    permissions: Some(mode & 0o7777),
                    ..FileAttributes::default()
                };
                // Best-effort: a refused chmod must not fail a finished upload.
                if let Err(e) = raw.sftp.setstat(partial_bytes.clone(), keep).await {
                    tracing::debug!(error = %e, "could not copy the mode onto the partial");
                }
                raw.copy_owner(&attrs.attrs, &partial_bytes).await;
            }
        }
        let reply = raw
            .sftp
            .extended(POSIX_RENAME, posix_rename_body(&partial_bytes, &dest_bytes))
            .await
            .map_err(|e| {
                FileError::OperationFailed(format!(
                    "replace {} failed: {e}",
                    sftp_path::shown(dest)
                ))
            })?;
        match reply {
            Packet::Status(s) if s.status_code == StatusCode::Ok => Ok(()),
            Packet::Status(s) => Err(FileError::OperationFailed(format!(
                "replace {} failed: {:?} {}",
                sftp_path::shown(dest),
                s.status_code,
                s.error_message
            ))),
            _ => Err(FileError::OperationFailed(format!(
                "replace {} failed: unexpected reply",
                sftp_path::shown(dest)
            ))),
        }
    }

    /// Save `data` as the whole contents of `path` so that an interruption
    /// never leaves it truncated (#7725): write a hidden partial beside it and
    /// move that over it with `posix-rename@openssh.com`, keeping its mode
    /// and, where the server allows, its owner. A write that fails removes the
    /// partial and leaves `path` as it was.
    ///
    /// Where [`plan_replace`](Self::plan_replace) rules the rename out, or the
    /// final rename fails (leaving `path` unchanged), `path` is written in
    /// place, as every save did before.
    pub async fn save_replacing(&self, path: &str, data: &[u8]) -> Result<(), FileError> {
        let partial = remote_partial_path(path, &random_tag());
        if self.plan_replace(path, &partial).await != ReplacePlan::Staged {
            return self.write_in_place(path, data).await;
        }
        if let Err(e) = self.write_in_place(&partial, data).await {
            self.remove_quietly(&partial).await;
            return Err(e);
        }
        match self.replace_with(&partial, path).await {
            Ok(()) => Ok(()),
            Err(e) => {
                tracing::debug!(error = %e, "could not move the saved file into place; writing in place");
                self.remove_quietly(&partial).await;
                self.write_in_place(path, data).await
            }
        }
    }

    /// Write `data` as the whole contents of `path` in place: create or
    /// truncate it, then write.
    async fn write_in_place(&self, path: &str, data: &[u8]) -> Result<(), FileError> {
        // On a channel of its own, so a slow link does not end the save
        // while writes are still acknowledged (#8002).
        let channel = self.stream_channel().await?;
        let sftp = channel.for_requests();
        let file = match sftp.create(sftp_path::wire(path)?).await {
            Ok(file) => file,
            Err(e) => return Err(super::open_failed(sftp, path, "create failed", e).await),
        };
        channel.for_streams();

        // A save reports success only once the server acknowledged every
        // write and closed the file, so a rejected write surfaces as an
        // error.
        super::stream::Writer::new(file)
            .write_all_and_close(data)
            .await
            .map_err(|e| super::handle_io_error("write", path, e))?;

        Ok(())
    }

    /// Best-effort removal of a save's partial.
    async fn remove_quietly(&self, partial: &str) {
        let guard = self.state.lock().await;
        if let Some(state) = guard.as_ref() {
            let Ok(partial) = sftp_path::wire(partial) else {
                return;
            };
            if let Err(e) = state.sftp.remove_file(partial).await {
                tracing::debug!(error = %e, "could not remove the save's partial");
            }
        }
    }

    /// Whether anything is at `path` (a failed `stat` other than "no such
    /// file" counts as there).
    async fn remote_exists(&self, path: &str) -> bool {
        use crate::files::FileBrowser;
        !matches!(self.stat(path).await, Err(FileError::NotFound(_)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_rename_body_is_two_ssh_strings() {
        assert_eq!(
            posix_rename_body("/a", "/bc"),
            [&[0, 0, 0, 2][..], b"/a", &[0, 0, 0, 3], b"/bc"].concat()
        );
    }

    #[test]
    fn the_link_count_comes_from_the_long_name() {
        assert_eq!(
            link_count("-rw-r--r--    2 user group 5 Jan 1 2025 a"),
            Some(2)
        );
        assert_eq!(link_count("-rw-r--r-- 1 u g 5 Jan 1 2025 a"), Some(1));
        // russh-sftp servers write 0; a missing long name says nothing.
        assert_eq!(link_count("-rw-r--r-- 0 0 0 5 Jan 01 1970 00:00 a"), None);
        assert_eq!(link_count(""), None);
    }

    #[test]
    fn a_path_splits_into_folder_and_name() {
        use super::sftp_path::split;
        assert_eq!(split(b"/srv/a.txt"), (&b"/srv"[..], &b"a.txt"[..]));
        assert_eq!(split(b"/a.txt"), (&b"/"[..], &b"a.txt"[..]));
        assert_eq!(split(b"a.txt"), (&b"."[..], &b"a.txt"[..]));
    }
}

#[cfg(test)]
#[path = "sftp_replace_write_tests.rs"]
mod write_tests;

#[cfg(test)]
#[path = "sftp_replace_preview_tests.rs"]
mod preview_tests;
