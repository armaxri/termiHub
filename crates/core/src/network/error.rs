//! Error type for network diagnostic operations.

use thiserror::Error;

/// Errors that can occur during network diagnostic operations.
#[derive(Error, Debug)]
pub enum NetworkError {
    /// The target hostname could not be resolved.
    #[error("DNS resolution failed for {}: {reason}", crate::util::quote_name::quote_name(.host))]
    DnsResolution { host: String, reason: String },

    /// A DNS query failed for a reason other than a missing name: the server
    /// answered with an error code (SERVFAIL, REFUSED, …) or a response that
    /// could not be used (#8815).
    #[error("DNS query failed for {}: {reason}", crate::util::quote_name::quote_name(.host))]
    DnsQuery { host: String, reason: String },

    /// The operation requires privileges (e.g. raw sockets for ICMP) that are
    /// not available. The tool should fall back to an unprivileged alternative.
    #[error("Insufficient privileges for {operation}: {reason}")]
    InsufficientPrivileges { operation: String, reason: String },

    /// The host was not reachable (timeout, network unreachable, etc.).
    #[error("Host unreachable: {0}")]
    HostUnreachable(String),

    /// The operation got no answer in time.
    #[error("Timed out: {0}")]
    Timeout(String),

    /// An invalid parameter was supplied by the caller.
    #[error("Invalid parameter: {0}")]
    InvalidParameter(String),

    /// A platform API call failed.
    #[error("Platform error: {0}")]
    Platform(String),

    /// The operation was cancelled by the caller.
    #[error("Operation cancelled")]
    Cancelled,

    /// A low-level I/O error.
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
}

/// Slug of a failure caused by invalid input — the desktop's `IpcErrorCode`
/// `invalid_params` (#6846).
pub const INVALID_PARAMS_CODE: &str = "invalid_params";

/// Slug of a run that was cancelled — the desktop's `IpcErrorCode`
/// `cancelled` (#6846).
pub const CANCELLED_CODE: &str = "cancelled";

impl NetworkError {
    /// The stable, locale-independent machine slug of this failure (#6846):
    /// a core [`ConnectFailureKind`](crate::errors::ConnectFailureKind) slug
    /// (`dns`, `permission_denied`, `unreachable`, `timeout`, `refused`), or
    /// [`INVALID_PARAMS_CODE`] / [`CANCELLED_CODE`]. Each is an `IpcErrorCode`
    /// serde name on the desktop. `None` when the failure has no category
    /// (a platform API error, a DNS server error, an uncategorised I/O error).
    pub fn code(&self) -> Option<&'static str> {
        use crate::errors::ConnectFailureKind as K;
        use std::io::ErrorKind;
        match self {
            Self::DnsResolution { .. } => Some(K::Dns.code()),
            Self::InsufficientPrivileges { .. } => Some(K::PermissionDenied.code()),
            Self::HostUnreachable(_) => Some(K::Unreachable.code()),
            Self::Timeout(_) => Some(K::Timeout.code()),
            Self::DnsQuery { .. } => None,
            Self::InvalidParameter(_) => Some(INVALID_PARAMS_CODE),
            Self::Cancelled => Some(CANCELLED_CODE),
            Self::Platform(_) => None,
            Self::Io(e) => match e.kind() {
                ErrorKind::TimedOut => Some(K::Timeout.code()),
                ErrorKind::PermissionDenied => Some(K::PermissionDenied.code()),
                ErrorKind::ConnectionRefused => Some(K::Refused.code()),
                _ => None,
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_categorised_failure_has_its_slug() {
        let dns = NetworkError::DnsResolution {
            host: "x".into(),
            reason: "no such host".into(),
        };
        assert_eq!(dns.code(), Some("dns"));
        let privileges = NetworkError::InsufficientPrivileges {
            operation: "ICMP".into(),
            reason: "denied".into(),
        };
        assert_eq!(privileges.code(), Some("permission_denied"));
        assert_eq!(
            NetworkError::HostUnreachable("x".into()).code(),
            Some("unreachable")
        );
        assert_eq!(
            NetworkError::InvalidParameter("x".into()).code(),
            Some("invalid_params")
        );
        assert_eq!(NetworkError::Cancelled.code(), Some("cancelled"));
        assert_eq!(NetworkError::Platform("x".into()).code(), None);
        assert_eq!(NetworkError::Timeout("x".into()).code(), Some("timeout"));
        let query = NetworkError::DnsQuery {
            host: "x".into(),
            reason: "SERVFAIL".into(),
        };
        assert_eq!(query.code(), None);
    }

    #[test]
    fn io_failures_are_typed_by_their_kind() {
        let io = |kind| NetworkError::Io(std::io::Error::from(kind));
        assert_eq!(io(std::io::ErrorKind::TimedOut).code(), Some("timeout"));
        assert_eq!(
            io(std::io::ErrorKind::PermissionDenied).code(),
            Some("permission_denied")
        );
        assert_eq!(
            io(std::io::ErrorKind::ConnectionRefused).code(),
            Some("refused")
        );
        assert_eq!(io(std::io::ErrorKind::Other).code(), None);
    }
}
