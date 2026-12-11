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
//! - [`SftpFileBrowser::replace_with`] does the final move.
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
//! - its folder does not let us create the partial.

use russh_sftp::client::RawSftpSession;
use russh_sftp::protocol::{FileAttributes, OpenFlags, Packet, StatusCode};

use super::SftpFileBrowser;
use crate::errors::FileError;

/// The OpenSSH extension that renames over an existing file.
pub const POSIX_RENAME: &str = "posix-rename@openssh.com";

/// How an upload to a remote path writes it (#7299).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReplacePlan {
    /// Write the partial beside the destination, then
    /// [`replace_with`](SftpFileBrowser::replace_with) it over the destination.
    Staged,
    /// Write the destination itself. `existed`: a file was there when the
    /// upload was planned, so a stopped upload may leave it partly written,
    /// and a cancel must not remove it.
    InPlace { existed: bool },
}

/// A raw SFTP session on a channel of its own, with the extensions the server
/// advertised.
struct RawChannel {
    sftp: RawSftpSession,
    posix_rename: bool,
}

/// Append `s` as an SSH `string` (a `u32` length, then the bytes).
fn put_string(buf: &mut Vec<u8>, s: &str) {
    let len = u32::try_from(s.len()).unwrap_or(u32::MAX);
    buf.extend_from_slice(&len.to_be_bytes());
    buf.extend_from_slice(s.as_bytes());
}

/// The request body of `posix-rename@openssh.com`: old path, new path.
pub(crate) fn posix_rename_body(from: &str, to: &str) -> Vec<u8> {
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

/// Split a remote path into its folder (`"."` for a bare name) and name.
fn split(path: &str) -> (&str, &str) {
    match path.rfind('/') {
        Some(0) => ("/", &path[1..]),
        Some(at) => (&path[..at], &path[at + 1..]),
        None => (".", path),
    }
}

impl RawChannel {
    /// The number of names the file `path` has, when the folder listing says.
    async fn links(&self, path: &str) -> Option<u64> {
        let (dir, name) = split(path);
        let handle = self.sftp.opendir(dir).await.ok()?.handle;
        let mut found = None;
        // Bounded, so a huge or endless listing cannot hold the upload.
        for _ in 0..4096 {
            match self.sftp.readdir(handle.as_str()).await {
                Ok(batch) => {
                    if let Some(file) = batch.files.iter().find(|f| f.filename == name) {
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
        let existed = match raw.sftp.lstat(dest).await {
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
            if !attrs.file_type().is_file() || raw.links(dest).await.is_some_and(|n| n > 1) {
                return ReplacePlan::InPlace { existed: true };
            }
        }
        // The folder must let us create the partial. A resumed upload's
        // partial is kept (no truncate).
        let created = raw
            .sftp
            .open(
                partial,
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
        if let Ok(attrs) = raw.sftp.lstat(dest).await {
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
                if let Err(e) = raw.sftp.setstat(partial, keep).await {
                    tracing::debug!(error = %e, "could not copy the mode onto the partial");
                }
            }
        }
        let reply = raw
            .sftp
            .extended(POSIX_RENAME, posix_rename_body(partial, dest))
            .await
            .map_err(|e| FileError::OperationFailed(format!("replace {dest} failed: {e}")))?;
        match reply {
            Packet::Status(s) if s.status_code == StatusCode::Ok => Ok(()),
            Packet::Status(s) => Err(FileError::OperationFailed(format!(
                "replace {dest} failed: {:?} {}",
                s.status_code, s.error_message
            ))),
            _ => Err(FileError::OperationFailed(format!(
                "replace {dest} failed: unexpected reply"
            ))),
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
        assert_eq!(split("/srv/a.txt"), ("/srv", "a.txt"));
        assert_eq!(split("/a.txt"), ("/", "a.txt"));
        assert_eq!(split("a.txt"), (".", "a.txt"));
    }
}
