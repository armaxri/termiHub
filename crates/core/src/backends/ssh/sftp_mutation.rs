//! Error mapping and safety checks for the SFTP attribute and copy operations
//! (chmod, chown, symlink, copy) of [`SftpFileBrowser`](super::SftpFileBrowser)
//! (#5320).
//!
//! These operations change the remote filesystem, so a refusal has to reach
//! the user as what it is. The server's `PERMISSION_DENIED` and
//! `NO_SUCH_FILE` statuses become [`FileError::PermissionDenied`] and
//! [`FileError::NotFound`]; every other failure stays an
//! [`FileError::OperationFailed`] that names the operation.
//!
//! A copy is also checked before any byte moves: a stream copy of a file onto
//! itself creates (truncates) the destination first, which is the source, so
//! it would empty the file and still report success. A folder copied into
//! itself would recurse into its own copy.

use russh_sftp::client::error::Error as SftpError;
use russh_sftp::client::SftpSession;
use russh_sftp::protocol::{SftpString, StatusCode};

use super::sftp_path::{self, shown};
use crate::errors::FileError;

/// One SFTP mutation, for the wording of its errors.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Mutation {
    /// `setstat` with the permission bits.
    Chmod,
    /// `setstat` with uid/gid (and the `stat` that fills an unchanged side).
    Chown,
    /// `symlink`; the path is the new link.
    Symlink,
}

impl Mutation {
    /// What the user tried, as it reads after "Permission denied:".
    fn denied(self, path: &str) -> String {
        match self {
            Mutation::Chmod => format!("cannot change the permissions of {path}"),
            Mutation::Chown => format!("cannot change the owner of {path}"),
            Mutation::Symlink => format!("cannot create the symlink {path}"),
        }
    }

    /// Short operation name for an unclassified failure.
    fn name(self) -> &'static str {
        match self {
            Mutation::Chmod => "chmod",
            Mutation::Chown => "chown",
            Mutation::Symlink => "symlink",
        }
    }
}

/// Map a failed SFTP mutation on `path` to a [`FileError`].
pub(super) fn mutation_error(op: Mutation, path: &str, err: SftpError) -> FileError {
    let shown_path = shown(path);
    let path: &str = &shown_path;
    match &err {
        SftpError::Status(status) if status.status_code == StatusCode::PermissionDenied => {
            FileError::PermissionDenied(op.denied(path))
        }
        SftpError::Status(status) if status.status_code == StatusCode::NoSuchFile => {
            FileError::NotFound(path.to_string())
        }
        _ => FileError::OperationFailed(format!("{} {path} failed: {err}", op.name())),
    }
}

/// Map a failed SFTP operation `what` (`readdir`, `rename`, `mkdir`, …) on
/// `path` to a typed [`FileError`] (#6592): the server's `NO_SUCH_FILE` and
/// `PERMISSION_DENIED` statuses become [`FileError::NotFound`] and
/// [`FileError::PermissionDenied`], a lost channel (`CONNECTION_LOST`,
/// `NO_CONNECTION`, an I/O failure of the channel) is
/// [`FileError::connection_lost`], an unanswered request
/// [`FileError::timed_out`]. Every other failure stays an
/// [`FileError::OperationFailed`] that names the operation.
pub(super) fn op_error(what: &str, path: &str, err: SftpError) -> FileError {
    let shown_path = shown(path);
    let path: &str = &shown_path;
    let message = format!("{what} {path} failed: {err}");
    match &err {
        SftpError::Status(status) => match status.status_code {
            StatusCode::NoSuchFile => FileError::NotFound(path.to_string()),
            StatusCode::PermissionDenied => FileError::PermissionDenied(path.to_string()),
            StatusCode::ConnectionLost | StatusCode::NoConnection => {
                FileError::connection_lost(message)
            }
            _ => FileError::OperationFailed(message),
        },
        SftpError::IO(_) => FileError::connection_lost(message),
        SftpError::Timeout => FileError::timed_out(message),
        _ => FileError::OperationFailed(message),
    }
}

/// A file browser asked to work while its SFTP channel is not open (#6592).
pub(super) fn not_connected() -> FileError {
    FileError::connection_lost("SFTP not connected")
}

/// A failed read or write on an open SFTP file handle `what` on `path`,
/// keeping the I/O kind so a full disk or a lost channel is typed (#6592).
pub(super) fn handle_io_error(what: &str, path: &str, err: std::io::Error) -> FileError {
    FileError::Io(std::io::Error::new(
        err.kind(),
        format!("{what} {} failed: {err}", shown(path)),
    ))
}

/// Why copying `src` (canonical) to `dest` (canonical) must be refused, if it
/// must: the same entry, or a folder copied into itself. Compared on the
/// bytes the server gave, so two names that only decode alike stay apart
/// (#7825).
pub(super) fn copy_conflict(
    src: impl AsRef<[u8]>,
    dest: impl AsRef<[u8]>,
    src_is_dir: bool,
) -> Option<&'static str> {
    let trim = |p: &[u8]| -> Vec<u8> {
        let end = p.len() - p.iter().rev().take_while(|&&b| b == b'/').count();
        p[..end].to_vec()
    };
    let src = trim(src.as_ref());
    let dest = trim(dest.as_ref());
    if src == dest {
        return Some("source and destination are the same file");
    }
    // The root folder trims to "", so every absolute path lies inside it.
    if src_is_dir && dest.starts_with(&src) && dest.get(src.len()) == Some(&b'/') {
        return Some("the destination is inside the source folder");
    }
    None
}

/// Canonical form of a copy destination that may not exist yet: the path
/// itself when the server resolves it, else its resolved parent plus the
/// final name. `None` when neither resolves (the copy then reports its own
/// error).
async fn canonical_dest(sftp: &SftpSession, dest: &SftpString) -> Option<SftpString> {
    if let Ok(path) = sftp.canonicalize(dest.clone()).await {
        return Some(path);
    }
    let (parent, name) = sftp_path::split(dest);
    if name.is_empty() || name == b"." || name == b".." {
        return None;
    }
    let parent = sftp.canonicalize(parent).await.ok()?;
    Some(SftpString::from(sftp_path::join_bytes(&parent, name)))
}

/// Refuse a copy of `src` onto itself or of a folder into itself, before
/// anything is written. A path the server cannot resolve is not a refusal:
/// the copy then fails with its own, more specific error.
pub(super) async fn ensure_copy_allowed(
    sftp: &SftpSession,
    src: &str,
    dest: &str,
    src_is_dir: bool,
) -> Result<(), FileError> {
    let Ok(src_canon) = sftp.canonicalize(sftp_path::wire(src)?).await else {
        return Ok(());
    };
    let Some(dest_canon) = canonical_dest(sftp, &sftp_path::wire(dest)?).await else {
        return Ok(());
    };
    match copy_conflict(&src_canon, &dest_canon, src_is_dir) {
        Some(reason) => Err(FileError::OperationFailed(format!(
            "copy {} to {} refused: {reason}",
            shown(src),
            shown(dest)
        ))),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn status(code: StatusCode) -> SftpError {
        SftpError::Status(russh_sftp::protocol::Status {
            id: 0,
            status_code: code,
            error_message: "server says".to_string(),
            language_tag: String::new(),
        })
    }

    /// Every SFTP operation's failure carries its typed cause (#6592).
    #[test]
    fn op_error_types_each_cause() {
        use crate::errors::FileErrorKind as K;
        let kind = |e: SftpError| op_error("unlink", "/srv/a", e).kind();
        assert_eq!(kind(status(StatusCode::NoSuchFile)), K::NotFound);
        assert_eq!(
            kind(status(StatusCode::PermissionDenied)),
            K::PermissionDenied
        );
        assert_eq!(kind(status(StatusCode::ConnectionLost)), K::ConnectionLost);
        assert_eq!(kind(status(StatusCode::NoConnection)), K::ConnectionLost);
        assert_eq!(
            kind(SftpError::IO("channel closed".into())),
            K::ConnectionLost
        );
        assert_eq!(kind(SftpError::Timeout), K::Timeout);
        assert_eq!(kind(status(StatusCode::Failure)), K::Failed);
        assert_eq!(
            op_error("readdir", "/srv", status(StatusCode::Failure)).detail(),
            "readdir /srv failed: Failure: server says"
        );
        assert_eq!(not_connected().kind(), K::ConnectionLost);
        let full = std::io::Error::new(std::io::ErrorKind::StorageFull, "no space");
        assert_eq!(handle_io_error("write", "/srv/a", full).kind(), K::DiskFull);
    }

    #[test]
    fn permission_denied_status_is_permission_denied_naming_the_path() {
        for (op, words) in [
            (Mutation::Chmod, "permissions"),
            (Mutation::Chown, "owner"),
            (Mutation::Symlink, "symlink"),
        ] {
            let err = mutation_error(op, "/etc/x", status(StatusCode::PermissionDenied));
            match err {
                FileError::PermissionDenied(msg) => {
                    assert!(msg.contains("/etc/x") && msg.contains(words), "{msg}");
                }
                other => panic!("{op:?}: expected PermissionDenied, got {other:?}"),
            }
        }
    }

    #[test]
    fn no_such_file_status_is_not_found() {
        let err = mutation_error(Mutation::Chmod, "/gone", status(StatusCode::NoSuchFile));
        assert!(matches!(err, FileError::NotFound(p) if p == "/gone"));
    }

    #[test]
    fn other_failures_stay_operation_failed_naming_the_operation() {
        for err in [
            status(StatusCode::Failure),
            status(StatusCode::OpUnsupported),
            SftpError::Timeout,
        ] {
            match mutation_error(Mutation::Chown, "/f", err) {
                FileError::OperationFailed(msg) => {
                    assert!(msg.starts_with("chown /f failed: "), "{msg}");
                }
                other => panic!("expected OperationFailed, got {other:?}"),
            }
        }
    }

    #[test]
    fn copy_onto_itself_is_a_conflict() {
        assert!(copy_conflict("/a/f", "/a/f", false).is_some());
        assert!(copy_conflict("/a/d", "/a/d/", true).is_some());
    }

    #[test]
    fn folder_into_itself_is_a_conflict_but_a_sibling_is_not() {
        assert!(copy_conflict("/a/d", "/a/d/sub", true).is_some());
        assert!(copy_conflict("/", "/x", true).is_some());
        assert!(copy_conflict("/a/d", "/a/d2", true).is_none());
        // A file is never "inside" another file.
        assert!(copy_conflict("/a/f", "/a/f/x", false).is_none());
        assert!(copy_conflict("/a/f", "/a/g", false).is_none());
        // Two names that only decode alike are two files (#7825).
        assert!(copy_conflict(&b"/a/\xE9"[..], "/a/\u{FFFD}", false).is_none());
        assert!(copy_conflict(&b"/a/\xE9"[..], &b"/a/\xE9/x"[..], true).is_some());
    }

    #[test]
    fn split_parent_handles_root_relative_and_trailing_slash() {
        use super::sftp_path::split;
        assert_eq!(split(b"/a/b"), (&b"/a"[..], &b"b"[..]));
        assert_eq!(split(b"/b"), (&b"/"[..], &b"b"[..]));
        assert_eq!(split(b"/a/b/"), (&b"/a"[..], &b"b"[..]));
        assert_eq!(split(b"b"), (&b"."[..], &b"b"[..]));
    }
}
