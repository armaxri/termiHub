//! The typed cause of a failed transfer attempt (#9130).
//!
//! Every executor (SFTP, FTP, Docker, local disk, agent-hosted ranged) maps
//! its own errors to one [`TransferFailure`]: the [`FileErrorKind`] the file
//! browser already types its operations by, plus the [`TransferSide`] that
//! refused when the executor knows it. The shared attempt loop reads it to
//! decide whether a retry can help, and the `transfer-progress` event carries
//! it as a `code` / `side` pair, so a failed transfer row words its reason the
//! way the file browser words a failed delete of the same file.

use serde::{Deserialize, Serialize};

use crate::errors::{FileError, FileErrorKind};

/// Which end of a transfer refused: this computer, or the far end (the server,
/// the container, the agent's host).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TransferSide {
    /// This computer: the local file being read or written.
    Local,
    /// The far end: the server, container or agent host.
    Remote,
}

/// Why a transfer attempt failed, as a typed cause.
///
/// `kind` is [`FileErrorKind::Failed`] when the cause is unknown; such a
/// failure carries no `code` on the wire and is retried like before.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TransferFailure {
    /// The category of the failure.
    pub kind: FileErrorKind,
    /// The end that failed, when the executor knows it.
    pub side: Option<TransferSide>,
}

impl TransferFailure {
    /// A failure whose cause is unknown.
    pub const UNTYPED: Self = Self {
        kind: FileErrorKind::Failed,
        side: None,
    };

    /// A failure of `kind` on `side`.
    pub const fn new(kind: FileErrorKind, side: TransferSide) -> Self {
        Self {
            kind,
            side: Some(side),
        }
    }

    /// The failure of a low-level I/O error on `side`, by its
    /// [`std::io::ErrorKind`].
    pub fn from_io(e: &std::io::Error, side: TransferSide) -> Self {
        Self::new(FileErrorKind::from_io(e.kind()), side)
    }

    /// The failure of a file operation on `side`, by its [`FileError::kind`].
    pub fn from_file_error(e: &FileError, side: TransferSide) -> Self {
        Self::new(e.kind(), side)
    }

    /// The wire code of this failure (the `IpcErrorCode` slug the frontend
    /// words it by), or `None` when the cause is unknown.
    pub const fn code(&self) -> Option<&'static str> {
        match self.kind {
            FileErrorKind::Failed => None,
            kind => Some(kind.code()),
        }
    }

    /// The side worth naming on the wire: only a typed failure names one.
    pub const fn shown_side(&self) -> Option<TransferSide> {
        match self.kind {
            FileErrorKind::Failed => None,
            _ => self.side,
        }
    }

    /// Whether another attempt can succeed without the user changing
    /// something first. No permission, a missing path and a full disk stay
    /// so until someone acts, so they fail at once instead of spending the
    /// retry budget (and then reading "failed after 3 tries").
    pub const fn retry_may_help(&self) -> bool {
        !matches!(
            self.kind,
            FileErrorKind::PermissionDenied | FileErrorKind::NotFound | FileErrorKind::DiskFull
        )
    }
}

/// An executor error that knows its typed cause.
///
/// The shared attempt loop takes any error implementing it, so each executor
/// keeps its own error type (and its message text) and only adds the cause.
pub trait AttemptFailure {
    /// The typed cause of this error.
    fn failure(&self) -> TransferFailure;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Error as IoError, ErrorKind as K};

    #[test]
    fn io_errors_map_to_their_kind_and_keep_the_side() {
        let cases = [
            (K::PermissionDenied, FileErrorKind::PermissionDenied),
            (K::NotFound, FileErrorKind::NotFound),
            (K::StorageFull, FileErrorKind::DiskFull),
            (K::QuotaExceeded, FileErrorKind::DiskFull),
            (K::ConnectionReset, FileErrorKind::ConnectionLost),
            (K::Other, FileErrorKind::Failed),
        ];
        for (io, kind) in cases {
            let failure = TransferFailure::from_io(&IoError::new(io, "x"), TransferSide::Local);
            assert_eq!(failure.kind, kind, "{io:?}");
            assert_eq!(failure.side, Some(TransferSide::Local));
        }
    }

    #[test]
    fn file_errors_map_to_their_kind() {
        let failure = TransferFailure::from_file_error(
            &FileError::PermissionDenied("/srv/a".into()),
            TransferSide::Remote,
        );
        assert_eq!(
            failure,
            TransferFailure::new(FileErrorKind::PermissionDenied, TransferSide::Remote)
        );
        let full =
            TransferFailure::from_file_error(&FileError::disk_full("x"), TransferSide::Remote);
        assert_eq!(full.kind, FileErrorKind::DiskFull);
    }

    #[test]
    fn only_a_typed_failure_has_a_code_and_a_side() {
        let typed = TransferFailure::new(FileErrorKind::DiskFull, TransferSide::Remote);
        assert_eq!(typed.code(), Some("disk_full"));
        assert_eq!(typed.shown_side(), Some(TransferSide::Remote));
        let untyped = TransferFailure {
            kind: FileErrorKind::Failed,
            side: Some(TransferSide::Remote),
        };
        assert_eq!(untyped.code(), None);
        assert_eq!(untyped.shown_side(), None);
    }

    #[test]
    fn permanent_causes_are_not_worth_a_retry() {
        for kind in FileErrorKind::ALL {
            let failure = TransferFailure::new(kind, TransferSide::Local);
            let permanent = matches!(
                kind,
                FileErrorKind::PermissionDenied | FileErrorKind::NotFound | FileErrorKind::DiskFull
            );
            assert_eq!(failure.retry_may_help(), !permanent, "{kind:?}");
        }
        assert!(TransferFailure::UNTYPED.retry_may_help());
    }

    #[test]
    fn side_serializes_lowercase() {
        assert_eq!(
            serde_json::to_string(&TransferSide::Local).unwrap(),
            "\"local\""
        );
        assert_eq!(
            serde_json::to_string(&TransferSide::Remote).unwrap(),
            "\"remote\""
        );
    }
}
