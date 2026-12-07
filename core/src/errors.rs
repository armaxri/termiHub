//! Unified error types for the termiHub core crate.
//!
//! These types replace the duplicated error enums across the desktop and agent
//! crates. Each consumer maps these core errors to their own transport errors
//! (desktop → Tauri serialized error, agent → JSON-RPC error response).

use thiserror::Error;

/// Top-level error type encompassing all core error categories.
#[derive(Error, Debug)]
pub enum CoreError {
    /// A session-related error.
    #[error("Session error: {0}")]
    Session(#[from] SessionError),

    /// A file-operation error.
    #[error("File error: {0}")]
    File(#[from] FileError),

    /// A configuration error (invalid values, missing fields, parse failures).
    #[error("Config error: {0}")]
    Config(String),

    /// A low-level I/O error.
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    /// The remote answered, but its output could not be parsed — e.g. a
    /// monitoring collect whose output is not the expected `/proc` layout.
    ///
    /// A typed discriminant so a collect loop can tell "reachable but
    /// unusable" (terminal before the first sample, #3252) apart from a
    /// transport failure (timeout, exec error) without matching on message
    /// text (#3300). Displays the bare message, like [`CoreError::Other`].
    #[error("{0}")]
    Unparseable(String),

    /// The remote answered, but has no stats source this app can read — a
    /// monitoring collect on a host that is neither Linux nor macOS, or that
    /// could not run a POSIX `sh` script at all (#5471, #5488).
    ///
    /// Typed apart from [`CoreError::Unparseable`] so a collect loop can
    /// attribute the resulting `Offline` to
    /// [`MonitorStatusReason::Unsupported`](crate::monitoring::MonitorStatusReason::Unsupported)
    /// instead of `Parse`. Carries the remote OS name (or `"unknown"`).
    #[error("Monitoring not supported on this host (OS: {0})")]
    UnsupportedHost(String),

    /// Catch-all for errors that don't fit other categories.
    #[error("{0}")]
    Other(String),
}

/// Opening literal of the locale-independent machine marker
/// `[thub-code:<slug>] ` that rides inside an error message across a text-only
/// boundary (the agent JSON-RPC relay, the legacy flat IPC string).
///
/// This is the single wire-format definition shared by the desktop
/// (`src-tauri/src/utils/errors.rs`, which parses it back into an
/// `IpcErrorCode`) and the agent (which tags relayed connect failures with it).
pub const CODE_MARKER_OPEN: &str = "[thub-code:";

/// Prefix `message` with the `[thub-code:<code>] ` machine marker.
///
/// The desktop and the frontend strip the marker before display, so it never
/// reaches user-visible text; it only carries the stable code.
pub fn with_code(code: &str, message: impl std::fmt::Display) -> String {
    format!("{CODE_MARKER_OPEN}{code}] {message}")
}

/// Typed, locale-independent category of a connect/spawn failure (I18N-009).
///
/// Chosen where the failure is detected — from `io::ErrorKind`, a raw OS error
/// code, or the control flow that raised it (a timeout future elapsing, the
/// SSH agent socket refusing) — so consumers never have to recover it by
/// matching English or OS-localized message text. The frontend's connection
/// overlay picks its per-backend hint from `(backend family, kind)` alone.
///
/// Serializes as its [`code`](Self::code) slug, which is how an agent carries
/// the kind of an agent-hosted connect failure to the desktop in the
/// `connection.create` error `data` (protocol 0.18.0, #3751; `auth_failed`
/// from 0.19.0, #3089).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectFailureKind {
    /// The connect/handshake did not finish within its deadline.
    Timeout,
    /// SSH authentication via the SSH agent failed (agent not running or not
    /// reachable, or it could not complete the signature exchange).
    AgentAuthFailed,
    /// The target does not exist (e.g. an unplugged / misnamed serial port).
    NotFound,
    /// The OS denied access to the target (e.g. a serial port without the
    /// required group membership).
    PermissionDenied,
    /// The target exists but is held by another application.
    Busy,
    /// The remote genuinely rejected the credentials (#3089). Only an agent
    /// relays this kind — for a [`SessionError::AuthFailed`] inside an
    /// agent-hosted session — so the desktop folds the same terminal
    /// `authFailed` state as for a direct connection. Never derived from
    /// [`SessionError::connect_failure_kind`], which keeps `AuthFailed` a
    /// variant of its own on the direct path.
    AuthFailed,
    /// An **unattended** connect (a scheduled run, #3527) was refused because
    /// the server's host key is not already trusted — unknown, or changed. An
    /// attended connect would have asked the user; an unattended one never
    /// prompts.
    HostKeyUntrusted,
    /// An **unattended** connect (#3527) was refused because the server asked
    /// for interactive input (a keyboard-interactive / one-time-code round the
    /// saved password cannot answer). An attended connect would have prompted.
    InteractionRequired,
    /// The host answered but refused the TCP connection — nothing is listening
    /// on that port (`ECONNREFUSED` / `WSAECONNREFUSED`, #5183).
    Refused,
    /// No route to the host or its network (`EHOSTUNREACH` / `ENETUNREACH` and
    /// their Winsock equivalents, #5183): the host is offline, or a VPN /
    /// network link is down.
    Unreachable,
    /// The host name could not be resolved to an address (#5183).
    Dns,
    /// The target exists but is stopped (e.g. a Docker container attached to
    /// by name that is not running, #6588). Distinct from
    /// [`NotFound`](Self::NotFound): the remedy is to start it, not to fix
    /// its name.
    NotRunning,
    /// The service the backend needs on this computer is not running or not
    /// reachable — the Docker daemon or Podman socket (#6588). Nothing about
    /// the connection itself is known to be wrong.
    RuntimeUnavailable,
}

impl ConnectFailureKind {
    /// Every kind, for consumers that map a wire slug back to its kind.
    pub const ALL: [Self; 13] = [
        Self::Timeout,
        Self::AgentAuthFailed,
        Self::NotFound,
        Self::PermissionDenied,
        Self::Busy,
        Self::AuthFailed,
        Self::HostKeyUntrusted,
        Self::InteractionRequired,
        Self::Refused,
        Self::Unreachable,
        Self::Dns,
        Self::NotRunning,
        Self::RuntimeUnavailable,
    ];

    /// The stable machine slug for this kind, as carried in the
    /// `[thub-code:<slug>]` marker and the IPC envelope `code` field. Must stay
    /// in sync with the desktop's `IpcErrorCode` serde names.
    pub const fn code(self) -> &'static str {
        match self {
            Self::Timeout => "timeout",
            Self::AgentAuthFailed => "agent_auth_failed",
            Self::NotFound => "not_found",
            Self::PermissionDenied => "permission_denied",
            Self::Busy => "busy",
            Self::AuthFailed => "auth_failed",
            Self::HostKeyUntrusted => "host_key_untrusted",
            Self::InteractionRequired => "interaction_required",
            Self::Refused => "refused",
            Self::Unreachable => "unreachable",
            Self::Dns => "dns",
            Self::NotRunning => "not_running",
            Self::RuntimeUnavailable => "runtime_unavailable",
        }
    }

    /// The kind named by a wire slug (the inverse of [`code`](Self::code)), or
    /// `None` for a slug this build does not know — e.g. a kind added by a
    /// newer peer, which the consumer then treats as unclassified.
    pub fn from_code(code: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.code() == code)
    }
}

/// Errors related to terminal session lifecycle and operations.
#[derive(Error, Debug)]
pub enum SessionError {
    /// The requested session does not exist.
    #[error("Session not found: {0}")]
    NotFound(String),

    /// A session with the given identifier already exists.
    #[error("Session already exists: {0}")]
    AlreadyExists(String),

    /// The session backend failed to start.
    #[error("Spawn failed: {0}")]
    SpawnFailed(String),

    /// A transport-level failure while establishing the connection (TCP connect,
    /// DNS, or SSH handshake transport) — the host could not be reached.
    ///
    /// This is a **typed, locale-independent** discriminant, distinct from a
    /// credential rejection ([`AuthFailed`](Self::AuthFailed)): it is returned
    /// when the remote could not be contacted at all. Consumers classify an
    /// "unreachable host" by matching this variant rather than by parsing the
    /// English "Connection failed" text, which is one localization or rewording
    /// away from silently misclassifying (I18N-002 / ERR-003).
    #[error("Connection failed: {0}")]
    ConnectionFailed(String),

    /// Authentication was genuinely rejected by the remote (wrong password,
    /// wrong passphrase, or a refused public key).
    ///
    /// This is a **typed, locale-independent** discriminant: it is returned only
    /// when the credentials were rejected, never for a transport/protocol error
    /// that merely occurred during the authentication exchange. Consumers must
    /// classify auth failures by matching this variant — never by parsing the
    /// human-readable message text, which is English today and one localization
    /// or rewording away from silently misclassifying (I18N-001).
    #[error("Authentication failed")]
    AuthFailed,

    /// The user dismissed an interactive authentication prompt (SSH
    /// keyboard-interactive / OTP, #3371).
    ///
    /// Distinct from [`AuthFailed`](Self::AuthFailed): nothing was rejected, so
    /// consumers must **not** treat it as a credential failure (no stored
    /// credential discard, no "authentication failed" error state).
    #[error("Authentication cancelled")]
    AuthCancelled,

    /// A **later** authentication factor the user typed (an SSH
    /// keyboard-interactive answer such as a one-time code) was rejected after
    /// an earlier factor — the saved password or key — had already been
    /// accepted (#3376).
    ///
    /// Distinct from [`AuthFailed`](Self::AuthFailed): the stored credential is
    /// not known to be wrong, so consumers must **not** discard it. The user
    /// simply retries with a fresh code.
    #[error("Verification code rejected")]
    SecondFactorFailed,

    /// The remote sent protocol data this client cannot handle — a malformed
    /// message, an unsupported encoding or pixel format, undecodable image
    /// data — or the client's own protocol task failed internally (#3479).
    ///
    /// A **typed, terminal** discriminant: re-dialling the same server would
    /// most likely replay the same data, so consumers must not auto-reconnect
    /// into it (the user can still reconnect manually). The payload is a
    /// complete, user-facing sentence and is displayed verbatim.
    #[error("{0}")]
    ProtocolError(String),

    /// The server ended a remote-desktop session on purpose — the user logged
    /// off remotely, or an administrator disconnected the session (#4321). The
    /// payload is the server's reason, as far as the protocol reports one.
    ///
    /// A **typed, terminal** discriminant, distinct from a transport drop:
    /// consumers must not auto-reconnect (that would log the user straight back
    /// in, or fight the admin), but may offer a manual reconnect.
    #[error("Session ended by the server: {0}")]
    ServerClosed(String),

    /// A connect/spawn failure carrying a typed [`ConnectFailureKind`]
    /// (I18N-009).
    ///
    /// Renders exactly like [`SpawnFailed`](Self::SpawnFailed) (`"Spawn failed:
    /// …"`), so every message consumer sees the same text as before; the kind is
    /// the machine-stable signal consumers classify by instead of the text.
    #[error("Spawn failed: {message}")]
    Classified {
        /// The typed failure category.
        kind: ConnectFailureKind,
        /// The human-readable description (no remediation — the UI supplies
        /// localized guidance from the kind).
        message: String,
    },

    /// The session configuration is invalid.
    #[error("Invalid config: {0}")]
    InvalidConfig(String),

    /// The maximum number of concurrent sessions has been reached.
    #[error("Session limit reached")]
    LimitReached,

    /// The session exists but is no longer running.
    #[error("Session not running: {0}")]
    NotRunning(String),

    /// A low-level I/O error during session operations.
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
}

impl SessionError {
    /// Shorthand for a [`SessionError::Classified`] failure.
    pub fn classified(kind: ConnectFailureKind, message: impl Into<String>) -> Self {
        Self::Classified {
            kind,
            message: message.into(),
        }
    }

    /// The typed connect-failure kind, when this error carries one.
    pub fn connect_failure_kind(&self) -> Option<ConnectFailureKind> {
        match self {
            Self::Classified { kind, .. } => Some(*kind),
            _ => None,
        }
    }

    /// The user-facing description of this error: a classified failure's own
    /// message, without the `Spawn failed:` prefix its `Display` adds, else the
    /// `Display` text (#5183). Relayed and shown under a UI headline chosen
    /// from the kind, so a prefix there would only stack (`… failed: … failed:`).
    pub fn user_message(&self) -> String {
        match self {
            Self::Classified { message, .. } => message.clone(),
            other => other.to_string(),
        }
    }
}

/// The `Display` prefixes the connect-path [`SessionError`] variants add in
/// front of the backend's own description: `SpawnFailed` / `Classified`,
/// `NotFound`, `NotRunning` and `ConnectionFailed` (#6588).
///
/// A consumer that only holds the rendered text — the desktop's
/// `TerminalError` stores it as a string — drops one of these with
/// [`strip_session_error_prefix`] so a failure screen shows what failed, not
/// `Spawn failed: …` under a "Connection failed" heading. The
/// `connect_prefixes_match_the_display` test pins each to its variant.
pub const CONNECT_ERROR_PREFIXES: [&str; 4] = [
    "Spawn failed: ",
    "Session not found: ",
    "Session not running: ",
    "Connection failed: ",
];

/// `message` without a leading [`CONNECT_ERROR_PREFIXES`] entry, repeated
/// while one leads (#6588). Text without such a prefix is returned unchanged.
pub fn strip_session_error_prefix(message: &str) -> &str {
    let mut rest = message;
    while let Some(prefix) = CONNECT_ERROR_PREFIXES
        .iter()
        .find(|prefix| rest.starts_with(**prefix))
    {
        rest = &rest[prefix.len()..];
    }
    rest
}

/// Errors related to file browsing and file operations.
#[derive(Error, Debug)]
pub enum FileError {
    /// The requested file or directory was not found.
    #[error("File not found: {0}")]
    NotFound(String),

    /// Permission was denied for the requested operation.
    #[error("Permission denied: {0}")]
    PermissionDenied(String),

    /// An exclusive create was refused because the path already exists
    /// (#4433). Nothing was written.
    #[error("File already exists: {0}")]
    AlreadyExists(String),

    /// A file operation failed (I/O error, command failure, etc.).
    #[error("Operation failed: {0}")]
    OperationFailed(String),

    /// A read was rejected because the file exceeds the maximum in-memory size
    /// allowed for a single read (CORE-013). Defense-in-depth against OOM: the
    /// read path buffers the whole file, so a pathological/hostile multi-GB file
    /// is rejected cleanly here instead of exhausting host memory.
    #[error("file too large: {size} bytes exceeds the {limit} byte limit")]
    TooLarge { size: u64, limit: u64 },

    /// File browsing is not supported for this connection type.
    #[error("File browsing not supported for this connection type")]
    NotSupported,

    /// A low-level I/O error during file operations.
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A classified failure renders like `SpawnFailed` (so message consumers
    /// are unaffected) while exposing its typed kind (I18N-009).
    #[test]
    fn classified_failure_keeps_spawn_failed_text_and_exposes_kind() {
        let err = SessionError::classified(ConnectFailureKind::Timeout, "Connection timed out");
        assert_eq!(err.to_string(), "Spawn failed: Connection timed out");
        assert_eq!(
            err.connect_failure_kind(),
            Some(ConnectFailureKind::Timeout)
        );
        assert_eq!(
            SessionError::SpawnFailed("x".into()).connect_failure_kind(),
            None
        );
    }

    /// `user_message` drops only a classified failure's `Spawn failed:`
    /// prefix; every other variant keeps its `Display` text (#5183).
    #[test]
    fn user_message_drops_the_classified_prefix_only() {
        let err = SessionError::classified(ConnectFailureKind::Refused, "h:22: refused");
        assert_eq!(err.user_message(), "h:22: refused");
        assert_eq!(
            SessionError::SpawnFailed("x".into()).user_message(),
            "Spawn failed: x"
        );
    }

    /// The kind slugs are the stable wire codes the desktop parses back.
    #[test]
    fn connect_failure_kind_codes_are_stable() {
        assert_eq!(ConnectFailureKind::Timeout.code(), "timeout");
        assert_eq!(
            ConnectFailureKind::AgentAuthFailed.code(),
            "agent_auth_failed"
        );
        assert_eq!(ConnectFailureKind::NotFound.code(), "not_found");
        assert_eq!(
            ConnectFailureKind::PermissionDenied.code(),
            "permission_denied"
        );
        assert_eq!(ConnectFailureKind::Busy.code(), "busy");
        // The same slug as the desktop's `IpcErrorCode::AuthFailed` (#3089).
        assert_eq!(ConnectFailureKind::AuthFailed.code(), "auth_failed");
        // Unattended-connect refusals (#3527).
        assert_eq!(
            ConnectFailureKind::HostKeyUntrusted.code(),
            "host_key_untrusted"
        );
        assert_eq!(
            ConnectFailureKind::InteractionRequired.code(),
            "interaction_required"
        );
        // Classified TCP connect failures (#5183).
        assert_eq!(ConnectFailureKind::Refused.code(), "refused");
        assert_eq!(ConnectFailureKind::Unreachable.code(), "unreachable");
        assert_eq!(ConnectFailureKind::Dns.code(), "dns");
        // Docker attach / runtime categories (#6588).
        assert_eq!(ConnectFailureKind::NotRunning.code(), "not_running");
        assert_eq!(
            ConnectFailureKind::RuntimeUnavailable.code(),
            "runtime_unavailable"
        );
        assert_eq!(with_code("busy", "held"), "[thub-code:busy] held");
    }

    /// The serde wire name of every kind is its `code()` slug, and `from_code`
    /// inverts it, so the agent's `connection.create` error data and the
    /// desktop's IPC code agree on one spelling (#3751).
    #[test]
    fn connect_failure_kind_serde_name_is_its_code() {
        for kind in ConnectFailureKind::ALL {
            let json = serde_json::to_value(kind).expect("serialize");
            assert_eq!(json, serde_json::Value::String(kind.code().to_string()));
            let back: ConnectFailureKind = serde_json::from_value(json).expect("deserialize");
            assert_eq!(back, kind);
            assert_eq!(ConnectFailureKind::from_code(kind.code()), Some(kind));
        }
        assert_eq!(ConnectFailureKind::from_code("frobnicated"), None);
    }

    /// A rejected credential is relayable as a connect-failure kind (#3089),
    /// but `connect_failure_kind` stays `None` for the bare `AuthFailed`: a
    /// jump-host label must never turn a hop's rejection into the target's.
    #[test]
    fn auth_failed_is_a_relayable_kind_but_not_implied_by_the_variant() {
        assert!(ConnectFailureKind::ALL.contains(&ConnectFailureKind::AuthFailed));
        assert_eq!(SessionError::AuthFailed.connect_failure_kind(), None);
    }

    /// Each connect prefix is exactly what its variant's `Display` adds, so
    /// a reworded `#[error(...)]` cannot silently stop being stripped (#6588).
    #[test]
    fn connect_prefixes_match_the_display() {
        let rendered = [
            SessionError::SpawnFailed("x".into()).to_string(),
            SessionError::NotFound("x".into()).to_string(),
            SessionError::NotRunning("x".into()).to_string(),
            SessionError::ConnectionFailed("x".into()).to_string(),
        ];
        for (prefix, text) in CONNECT_ERROR_PREFIXES.iter().zip(rendered) {
            assert_eq!(text, format!("{prefix}x"));
        }
        let classified =
            SessionError::classified(ConnectFailureKind::NotRunning, "x").to_string();
        assert_eq!(strip_session_error_prefix(&classified), "x");
    }

    /// Stacked prefixes all go; text without one is unchanged (#6588).
    #[test]
    fn strip_session_error_prefix_drops_stacked_prefixes() {
        assert_eq!(
            strip_session_error_prefix("Spawn failed: Failed to load key: gone"),
            "Failed to load key: gone"
        );
        assert_eq!(
            strip_session_error_prefix("Session not running: Spawn failed: c"),
            "c"
        );
        assert_eq!(strip_session_error_prefix("pty closed"), "pty closed");
        assert_eq!(
            strip_session_error_prefix("Error: Spawn failed: x"),
            "Error: Spawn failed: x"
        );
    }

    #[test]
    fn session_error_display() {
        let err = SessionError::NotFound("abc-123".into());
        assert_eq!(err.to_string(), "Session not found: abc-123");

        let err = SessionError::LimitReached;
        assert_eq!(err.to_string(), "Session limit reached");

        let err = SessionError::NotRunning("xyz".into());
        assert_eq!(err.to_string(), "Session not running: xyz");
    }

    /// The typed auth-failure variant renders a stable human message and is a
    /// distinct discriminant that callers can match on without parsing text
    /// (I18N-001).
    #[test]
    fn auth_failed_is_a_distinct_typed_variant() {
        let err = SessionError::AuthFailed;
        assert_eq!(err.to_string(), "Authentication failed");
        assert!(matches!(err, SessionError::AuthFailed));
        // It must NOT collapse into SpawnFailed — a transport failure during the
        // auth exchange stays SpawnFailed, only a genuine rejection is AuthFailed.
        assert!(!matches!(
            SessionError::SpawnFailed("Password auth failed: timeout".into()),
            SessionError::AuthFailed
        ));
    }

    /// A dismissed interactive prompt is its own discriminant, never an auth
    /// failure (#3371).
    #[test]
    fn auth_cancelled_is_distinct_from_auth_failed() {
        let err = SessionError::AuthCancelled;
        assert_eq!(err.to_string(), "Authentication cancelled");
        assert!(!matches!(err, SessionError::AuthFailed));
    }

    /// A protocol error displays its user-facing sentence verbatim and is a
    /// distinct discriminant from a transport failure (#3479).
    #[test]
    fn protocol_error_is_distinct_and_displays_verbatim() {
        let err = SessionError::ProtocolError("The server sent garbage.".into());
        assert_eq!(err.to_string(), "The server sent garbage.");
        assert!(!matches!(err, SessionError::ConnectionFailed(_)));
    }

    /// A rejected second factor is its own discriminant, never an auth failure
    /// — that is what keeps the saved password from being discarded (#3376).
    #[test]
    fn second_factor_failed_is_distinct_from_auth_failed() {
        let err = SessionError::SecondFactorFailed;
        assert_eq!(err.to_string(), "Verification code rejected");
        assert!(!matches!(err, SessionError::AuthFailed));
    }

    /// The typed connection-failure variant renders a stable human message and
    /// is a distinct discriminant callers can match on without parsing text — it
    /// must never collapse into `SpawnFailed` (I18N-002 / ERR-003).
    #[test]
    fn connection_failed_is_a_distinct_typed_variant() {
        let err = SessionError::ConnectionFailed("timed out".into());
        assert_eq!(err.to_string(), "Connection failed: timed out");
        assert!(matches!(err, SessionError::ConnectionFailed(_)));
        assert!(!matches!(
            SessionError::SpawnFailed("Connection failed: timed out".into()),
            SessionError::ConnectionFailed(_)
        ));
    }

    #[test]
    fn file_error_display() {
        let err = FileError::NotFound("/tmp/missing".into());
        assert_eq!(err.to_string(), "File not found: /tmp/missing");

        let err = FileError::PermissionDenied("/root".into());
        assert_eq!(err.to_string(), "Permission denied: /root");

        let err = FileError::NotSupported;
        assert_eq!(
            err.to_string(),
            "File browsing not supported for this connection type"
        );

        let err = FileError::TooLarge {
            size: 3_000_000_000,
            limit: 268_435_456,
        };
        assert_eq!(
            err.to_string(),
            "file too large: 3000000000 bytes exceeds the 268435456 byte limit"
        );
    }

    #[test]
    fn core_error_from_session_error() {
        let session_err = SessionError::NotFound("s1".into());
        let core_err: CoreError = session_err.into();
        assert_eq!(core_err.to_string(), "Session error: Session not found: s1");
    }

    #[test]
    fn core_error_from_file_error() {
        let file_err = FileError::NotFound("/missing".into());
        let core_err: CoreError = file_err.into();
        assert_eq!(core_err.to_string(), "File error: File not found: /missing");
    }

    #[test]
    fn core_error_from_io_error() {
        let io_err = std::io::Error::new(std::io::ErrorKind::NotFound, "gone");
        let core_err: CoreError = io_err.into();
        assert_eq!(core_err.to_string(), "I/O error: gone");
    }

    #[test]
    fn session_error_from_io_error() {
        let io_err = std::io::Error::new(std::io::ErrorKind::BrokenPipe, "pipe broke");
        let session_err: SessionError = io_err.into();
        assert_eq!(session_err.to_string(), "I/O error: pipe broke");
    }

    #[test]
    fn file_error_from_io_error() {
        let io_err = std::io::Error::new(std::io::ErrorKind::PermissionDenied, "access denied");
        let file_err: FileError = io_err.into();
        assert_eq!(file_err.to_string(), "I/O error: access denied");
    }
}
