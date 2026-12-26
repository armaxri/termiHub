//! The typed cause of a failed SFTP open, read or write (#9130).
//!
//! SFTP v3 reports a refusal as a status code. `NO_SUCH_FILE` and
//! `PERMISSION_DENIED` say why; a full disk does not: OpenSSH's
//! `sftp-server` answers a write that hits `ENOSPC` with the bare
//! `SSH_FX_FAILURE`. A bare failure on a write is therefore read as a full
//! disk only when a follow-up `statvfs@openssh.com` finds (almost) no space
//! left ([`no_space_left`]); otherwise it stays untyped.

use russh_sftp::client::error::Error as SftpError;
use russh_sftp::extensions::Statvfs;
use russh_sftp::protocol::StatusCode;

use crate::errors::FileErrorKind;

/// Free space below which a bare `SSH_FX_FAILURE` on a write counts as a full
/// disk. A few blocks can stay free on a filesystem whose user has hit the
/// limit (reserved blocks, a partly used last block), so "full" is not only
/// zero.
const NEARLY_FULL_BYTES: u64 = 1024 * 1024;

/// The cause a status error names: not found, permission denied, a lost
/// channel. Every other status, and every non-status error, is
/// [`FileErrorKind::Failed`].
pub(super) fn status_kind(e: &SftpError) -> FileErrorKind {
    match e {
        SftpError::Status(status) => match status.status_code {
            StatusCode::NoSuchFile => FileErrorKind::NotFound,
            StatusCode::PermissionDenied => FileErrorKind::PermissionDenied,
            StatusCode::ConnectionLost | StatusCode::NoConnection => FileErrorKind::ConnectionLost,
            _ => FileErrorKind::Failed,
        },
        SftpError::Timeout => FileErrorKind::Timeout,
        _ => FileErrorKind::Failed,
    }
}

/// The statuses an open file handle's read or write can answer with, that a
/// transfer tells apart.
const HANDLE_STATUSES: [StatusCode; 3] = [
    StatusCode::NoSuchFile,
    StatusCode::PermissionDenied,
    StatusCode::Failure,
];

/// The status a failed read or write on an open SFTP file handle answered
/// with. The client keeps the status itself when the request failed as a
/// whole, but a refused write reaches the caller as a plain I/O error that
/// carries only the server's status message — which OpenSSH words exactly
/// like the status ("No such file", "Permission denied", "Failure").
fn handle_status(e: &std::io::Error) -> Option<StatusCode> {
    if let Some(inner) = e.get_ref() {
        if let Some(SftpError::Status(status)) = inner.downcast_ref::<SftpError>() {
            return Some(status.status_code);
        }
    }
    if e.kind() != std::io::ErrorKind::Other {
        return None;
    }
    let text = e.to_string();
    HANDLE_STATUSES
        .into_iter()
        .find(|code| code.to_string() == text)
}

/// The cause of a failed read or write on an open SFTP file handle: the
/// status the server answered, else the I/O kind.
pub fn handle_io_kind(e: &std::io::Error) -> FileErrorKind {
    match handle_status(e) {
        Some(StatusCode::NoSuchFile) => FileErrorKind::NotFound,
        Some(StatusCode::PermissionDenied) => FileErrorKind::PermissionDenied,
        Some(_) => FileErrorKind::Failed,
        None => FileErrorKind::from_io(e.kind()),
    }
}

/// Whether a failed read or write on an open SFTP file handle is the bare
/// `SSH_FX_FAILURE` a server sends without saying why (the status OpenSSH
/// gives a write that hit a full disk).
pub fn is_bare_failure_io(e: &std::io::Error) -> bool {
    handle_status(e) == Some(StatusCode::Failure)
}

/// Whether a `statvfs@openssh.com` reply shows (almost) no space left for the
/// account: less than 1 MiB available to it, or no free
/// inode to create a file with.
pub fn no_space_left(stat: &Statvfs) -> bool {
    available_bytes(stat) < NEARLY_FULL_BYTES || (stat.inodes > 0 && stat.inodes_avail == 0)
}

/// The bytes a `statvfs@openssh.com` reply says are available to the
/// account (#9135).
pub fn available_bytes(stat: &Statvfs) -> u64 {
    let unit = if stat.fragment_size > 0 {
        stat.fragment_size
    } else {
        stat.block_size
    };
    stat.blocks_avail.saturating_mul(unit)
}

#[cfg(test)]
mod tests {
    use super::*;
    use russh_sftp::protocol::Status;

    fn status(code: StatusCode) -> SftpError {
        SftpError::Status(Status {
            id: 0,
            status_code: code,
            error_message: "server says".into(),
            language_tag: String::new(),
        })
    }

    fn stat(blocks_avail: u64, inodes_avail: u64) -> Statvfs {
        Statvfs {
            block_size: 4096,
            fragment_size: 4096,
            blocks: 1_000_000,
            blocks_free: blocks_avail,
            blocks_avail,
            inodes: 1000,
            inodes_free: inodes_avail,
            inodes_avail,
            fs_id: 0,
            flags: 0,
            name_max: 255,
        }
    }

    #[test]
    fn statuses_map_to_their_cause() {
        assert_eq!(
            status_kind(&status(StatusCode::NoSuchFile)),
            FileErrorKind::NotFound
        );
        assert_eq!(
            status_kind(&status(StatusCode::PermissionDenied)),
            FileErrorKind::PermissionDenied
        );
        assert_eq!(
            status_kind(&status(StatusCode::ConnectionLost)),
            FileErrorKind::ConnectionLost
        );
        assert_eq!(
            status_kind(&status(StatusCode::Failure)),
            FileErrorKind::Failed
        );
        assert_eq!(status_kind(&SftpError::Timeout), FileErrorKind::Timeout);
    }

    #[test]
    fn a_handle_error_goes_by_its_status_then_its_io_kind() {
        let denied: std::io::Error = status(StatusCode::PermissionDenied).into();
        assert_eq!(handle_io_kind(&denied), FileErrorKind::PermissionDenied);
        let full = std::io::Error::new(std::io::ErrorKind::StorageFull, "no space");
        assert_eq!(handle_io_kind(&full), FileErrorKind::DiskFull);
        let bare: std::io::Error = status(StatusCode::Failure).into();
        assert_eq!(handle_io_kind(&bare), FileErrorKind::Failed);
        let refused = std::io::Error::other("Permission denied");
        assert_eq!(handle_io_kind(&refused), FileErrorKind::PermissionDenied);
        let gone = std::io::Error::other("No such file");
        assert_eq!(handle_io_kind(&gone), FileErrorKind::NotFound);
    }

    #[test]
    fn only_a_bare_failure_status_is_bare() {
        let bare: std::io::Error = status(StatusCode::Failure).into();
        assert!(is_bare_failure_io(&bare));
        let denied: std::io::Error = status(StatusCode::PermissionDenied).into();
        assert!(!is_bare_failure_io(&denied));
        // A refused write carries only the server's status message.
        assert!(is_bare_failure_io(&std::io::Error::other("Failure")));
        assert!(!is_bare_failure_io(&std::io::Error::other("Failure: disk")));
        assert!(!is_bare_failure_io(&std::io::Error::new(
            std::io::ErrorKind::BrokenPipe,
            "Failure"
        )));
    }

    #[test]
    fn a_nearly_full_filesystem_has_no_space_left() {
        assert!(no_space_left(&stat(0, 500)));
        assert!(no_space_left(&stat(10, 500)), "40 KiB is full");
        assert!(no_space_left(&stat(100_000, 0)), "no inode left");
        assert!(!no_space_left(&stat(100_000, 500)), "390 MiB is not full");
    }
}
