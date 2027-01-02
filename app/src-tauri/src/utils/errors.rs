use termihub_core::errors::{
    strip_session_error_prefix, FileErrorKind, JumpHostFailure, RefusedHostKey, SessionError,
    SshAuthFailure,
};
use termihub_core::protocol::errors::UpdateRefusal;
use thiserror::Error;

/// Locale-independent machine codes attached to serialized IPC error strings as
/// a `[thub-code:<code>] ` marker (see [`with_code`]), so the frontend
/// classifies connection/agent errors **structurally by code** rather than by
/// matching English message text — which is one localization or rewording away
/// from silently misclassifying.
///
/// This is the single Rust-side source of truth for the slugs. The frontend no
/// longer hand-mirrors them: `classifyAgentError.ts` keys off the ts-rs-generated
/// [`IpcErrorCode`] union (and `AUTH_FAILED_CODE` in
/// `app/src/utils/backendErrorCode.ts` is typed against it), so a slug rename is a
/// frontend compile error rather than silent drift.
pub mod codes {
    /// SSH/agent authentication was genuinely rejected (wrong password /
    /// passphrase or a refused key).
    ///
    /// Unlike the other slugs, auth's marker is emitted through the thiserror
    /// `#[error("[thub-code:auth_failed] {0}")]` attribute on
    /// [`super::TerminalError::AuthFailed`] (a proc-macro attribute cannot
    /// reference a `const`). It is consumed by [`super::IpcErrorCode::from_slug`]
    /// when mapping a marker slug back to its code, and is verified to match the
    /// hard-coded attribute by the `auth_failed_code_matches_the_hardcoded_attribute`
    /// test.
    pub const AUTH_FAILED: &str = "auth_failed";
    /// The host could not be reached (TCP/DNS/transport failure).
    pub const UNREACHABLE: &str = "unreachable";
    /// SSH connected, but the `termihub-agent` binary could not be started on
    /// the remote host (missing/not-installed agent).
    pub const AGENT_MISSING: &str = "agent_missing";
    /// The remote agent binary is protocol-incompatible with this desktop.
    pub const AGENT_OUTDATED: &str = "agent_outdated";
    /// The agent is already connected.
    pub const ALREADY_CONNECTED: &str = "already_connected";
}

/// Prefix `message` with the locale-independent `[thub-code:<code>] ` marker so
/// the serialized error carries a machine-stable signal the frontend can parse.
///
/// Mirrors the wire format baked into [`TerminalError::AuthFailed`]'s
/// `#[error("[thub-code:auth_failed] {0}")]` attribute. The frontend strips the
/// marker before display, so it never leaks into user-visible text.
pub fn with_code(code: &str, message: impl std::fmt::Display) -> String {
    termihub_core::errors::with_code(code, message)
}

/// The literal that opens a `[thub-code:<slug>] ` machine marker in a message.
/// The wire format is defined once in core and shared with the agent.
const MARKER_OPEN: &str = termihub_core::errors::CODE_MARKER_OPEN;

/// Extract the machine-code slug from the first `[thub-code:<slug>]` marker in
/// `s`, if present. Used to route the constructor-tagged connect/agent codes
/// (which ride inside the message) to their [`IpcErrorCode`].
fn marker_slug(s: &str) -> Option<&str> {
    let start = s.find(MARKER_OPEN)?;
    let rest = &s[start + MARKER_OPEN.len()..];
    let end = rest.find(']')?;
    Some(&rest[..end])
}

/// Remove the first `[thub-code:<slug>]` marker (and one following whitespace)
/// from `s` and trim, mirroring the frontend `parseBackendError` marker removal
/// so the human message in the IPC envelope is what the frontend renders today.
fn strip_marker(s: &str) -> String {
    let Some(start) = s.find(MARKER_OPEN) else {
        return s.to_string();
    };
    let Some(close_rel) = s[start..].find(']') else {
        return s.to_string();
    };
    let mut end = start + close_rel + 1;
    if let Some(c) = s[end..].chars().next() {
        if c.is_whitespace() {
            end += c.len_utf8();
        }
    }
    format!("{}{}", &s[..start], &s[end..]).trim().to_string()
}

/// The stable, locale-independent machine code carried on the structured IPC
/// error envelope (`{ code, message, details }`) that [`TerminalError`]
/// serializes to.
///
/// Supersets the five pre-existing `[thub-code:*]` marker slugs (`auth_failed`,
/// `unreachable`, `agent_missing`, `agent_outdated`, `already_connected` — see
/// [`codes`]) with one slug per [`TerminalError`] variant category, so every one
/// of the ~144 `TerminalError`-returning commands now delivers a
/// machine-classifiable code rather than an opaque string. Exported to the
/// frontend as `app/src/types/generated/IpcErrorCode.ts`; the frontend classifier
/// (`classifyAgentError.ts` / `backendErrorCode.ts`) keys off these slugs, which
/// keeps the two type-checked against drift.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "snake_case")]
pub enum IpcErrorCode {
    // The five pre-existing marker slugs (their category is tagged inside the
    // message via [`with_code`] / the `AuthFailed` `#[error(...)]` attribute).
    AuthFailed,
    Unreachable,
    AgentMissing,
    AgentOutdated,
    AlreadyConnected,
    // One slug per remaining `TerminalError` variant category.
    SessionNotFound,
    SpawnFailed,
    WriteFailed,
    ResizeFailed,
    ConnectionFailed,
    SshError,
    SftpError,
    EditorError,
    RemoteError,
    Cancelled,
    SftpSessionNotFound,
    TunnelError,
    WorkspaceError,
    SessionHistoryError,
    /// An automation store or run-history operation failed (#5818).
    AutomationError,
    NetworkError,
    NotFound,
    InternalError,
    EmbeddedServerError,
    Io,
    InvalidParams,
    /// A user-typed later authentication factor (SSH keyboard-interactive
    /// one-time code) was rejected after the saved password/key was accepted
    /// (#3376). Deliberately NOT `auth_failed`: the frontend must keep the saved
    /// credential and just ask for a fresh code.
    SecondFactorFailed,
    /// A plain re-attach was refused because another desktop holds the agent
    /// session (#3404). The tab is shown "Taken over by another desktop"
    /// with Reclaim rather than an error.
    SessionHeldByPeer,
    /// A bounded remote operation (an SSH exec or SFTP transfer on an
    /// established session) hit its deadline because the server stopped
    /// responding (#3698). Also the code of a connect/handshake that timed out
    /// (a core `ConnectFailureKind::Timeout`).
    Timeout,
    /// SSH authentication through the SSH agent failed — the agent is not
    /// running/reachable or could not complete the signature exchange.
    /// Distinct from `auth_failed`: no credential was rejected, so
    /// nothing stored may be discarded.
    AgentAuthFailed,
    /// The OS denied access to the connect target (e.g. a serial port), from a
    /// core `ConnectFailureKind::PermissionDenied`.
    PermissionDenied,
    /// The connect target exists but is held by another application (e.g. a
    /// serial port in use), from a core `ConnectFailureKind::Busy`.
    Busy,
    /// An unattended connect (a scheduled run, #3527) was refused because the
    /// server's host key is not already trusted. Nothing was rejected, so
    /// nothing stored may be discarded.
    HostKeyUntrusted,
    /// The server's host key is marked `@revoked` in `known_hosts`, from a
    /// core `ConnectFailureKind::HostKeyRevoked` (#7818). Refused without a
    /// prompt; no retry or review of the key can get past it.
    HostKeyRevoked,
    /// An unattended connect (#3527) was refused because the server asked for
    /// interactive input (a keyboard-interactive / one-time-code round).
    InteractionRequired,
    /// An agent JSON-RPC request failed because the agent's **transport**
    /// closed underneath it (link drop / EOF / the I/O task went away) before
    /// any reply arrived — as opposed to the agent answering with an
    /// application-level JSON-RPC error (`remote_error`, #2840). The agent
    /// self-update "Apply Now" flow reads this as the expected binary-swap
    /// disconnect instead of parsing the message text.
    AgentTransportClosed,
    /// An agent JSON-RPC request got **no reply** within its deadline while the
    /// transport was still up (#3959) — the agent never answered. Distinct from
    /// `remote_error` (the agent answered with an error) and from
    /// `agent_transport_closed` (the link went away under the request), and
    /// deliberately not the SSH-operation `timeout` category.
    AgentTimeout,
    /// A single-file transfer was asked to copy a folder (#3944). Refused up
    /// front, so no empty or partial file is written at the destination.
    IsDirectory,
    /// The host refused the TCP connection — nothing listens on that port —
    /// from a core `ConnectFailureKind::Refused` (#5183).
    Refused,
    /// The host name could not be resolved, from a core
    /// `ConnectFailureKind::Dns` (#5183).
    Dns,
    /// The connect target exists but is stopped (a Docker container attached
    /// to by name), from a core `ConnectFailureKind::NotRunning` (#6588).
    NotRunning,
    /// The container runtime (Docker daemon / Podman socket) is not running or
    /// not reachable, from a core `ConnectFailureKind::RuntimeUnavailable`
    /// (#6588).
    RuntimeUnavailable,
    /// A file operation was refused because the target name is already taken,
    /// from a core `FileErrorKind::AlreadyExists` (#6592). The file browser
    /// hands it to the replace / keep-both prompt where one applies.
    AlreadyExists,
    /// A file is larger than a single read may load, from a core
    /// `FileErrorKind::TooLarge` (#6592).
    TooLarge,
    /// The target filesystem is full or the account's quota is used up, from
    /// a core `FileErrorKind::DiskFull` (#6592).
    DiskFull,
    /// The connection carrying a file operation was lost or is not open, from
    /// a core `FileErrorKind::ConnectionLost` (#6592).
    ConnectionLost,
    /// The connection type cannot do this file operation at all, from a core
    /// `FileErrorKind::NotSupported` (#6592).
    NotSupported,
    /// A file operation failed for a reason no other code names, from a core
    /// `FileErrorKind::Failed` (#6592). The message says what happened.
    FileOperationFailed,
    /// The SSH key file is unreadable or in an unsupported format or cipher,
    /// from a core `ConnectFailureKind::KeyUnusable` (#6589).
    KeyUnusable,
    /// The SSH key file does not exist (or, for a blank key path, none of the
    /// default identity files does), from a core
    /// `ConnectFailureKind::KeyMissing` (#7900).
    KeyMissing,
    /// The SSH client and server share no key-exchange, cipher, MAC or
    /// host-key algorithm, from a core `ConnectFailureKind::NoCommonAlgorithm`
    /// (#6589).
    NoCommonAlgorithm,
    /// The SOCKS / HTTP proxy refused the tunnel or its credentials, from a
    /// core `ConnectFailureKind::ProxyFailed` (#6589).
    ProxyFailed,
    /// Signed in, but the server refused the session channel, PTY or shell,
    /// from a core `ConnectFailureKind::ShellRefused` (#6589).
    ShellRefused,
    /// The TLS handshake failed — an untrusted or mismatched server
    /// certificate, or no common TLS setup — from a core
    /// `ConnectFailureKind::TlsFailed` (#6590).
    TlsFailed,
    /// termiHub's own helper program (the RDP helper) is missing or damaged,
    /// from a core `ConnectFailureKind::HelperUnavailable` (#6590).
    HelperUnavailable,
    /// The server offers no security type termiHub supports, from a core
    /// `ConnectFailureKind::SecurityUnsupported` (#6590).
    SecurityUnsupported,
    /// A new-container connect could not get its image — no such image or
    /// tag, or a registry that refused access — from a core
    /// `ConnectFailureKind::ImageUnavailable` (#8754).
    ImageUnavailable,
    /// The user a WSL or Docker shell is set to run as does not exist in its
    /// target, from a core `ConnectFailureKind::UserNotFound` (#9507).
    UserNotFound,
    /// An agent update was refused because the binary's signature did not
    /// verify (the agent's `UPDATE_SIGNATURE_REJECTED`, or the desktop's own
    /// check before upload). The security failure: nothing was changed, and
    /// the frontend never offers a retry (#7126).
    UpdateSignatureRejected,
    /// The agent refused an older version by its downgrade policy
    /// (`UPDATE_DOWNGRADE_REFUSED`, #7126).
    UpdateDowngradeRefused,
    /// The agent refused the update request: this desktop did not present
    /// the agent instance's update auth token (`UPDATE_UNAUTHORIZED`, #7126).
    UpdateUnauthorized,
}

impl IpcErrorCode {
    /// Map a `[thub-code:<slug>]` marker slug (the pre-existing wire codes) to its
    /// enum value, if it names one of the recognized marker categories.
    fn from_slug(slug: &str) -> Option<Self> {
        match slug {
            codes::AUTH_FAILED => Some(Self::AuthFailed),
            codes::UNREACHABLE => Some(Self::Unreachable),
            codes::AGENT_MISSING => Some(Self::AgentMissing),
            codes::AGENT_OUTDATED => Some(Self::AgentOutdated),
            codes::ALREADY_CONNECTED => Some(Self::AlreadyConnected),
            // A network tool's invalid input or cancelled run (#6846).
            termihub_core::network::error::INVALID_PARAMS_CODE => Some(Self::InvalidParams),
            termihub_core::network::error::CANCELLED_CODE => Some(Self::Cancelled),
            _ => None,
        }
        .or_else(|| Self::from_connect_failure_slug(slug))
        .or_else(|| UpdateRefusal::from_code(slug).map(Self::from_update_refusal))
    }

    /// The code for an agent's update refusal (#7126). Exhaustive, so a new
    /// refusal is a compile error here until it is given a code.
    pub fn from_update_refusal(refusal: UpdateRefusal) -> Self {
        match refusal {
            UpdateRefusal::SignatureRejected => Self::UpdateSignatureRejected,
            UpdateRefusal::DowngradeRefused => Self::UpdateDowngradeRefused,
            UpdateRefusal::Unauthorized => Self::UpdateUnauthorized,
        }
    }

    /// Map a core `ConnectFailureKind` slug to its code, so a typed
    /// connect failure tagged into a message keeps its kind across the IPC
    /// boundary.
    fn from_connect_failure_slug(slug: &str) -> Option<Self> {
        termihub_core::errors::ConnectFailureKind::ALL
            .into_iter()
            .find(|kind| kind.code() == slug)
            .map(Self::from_connect_failure_kind)
    }

    /// The code for a typed core connect-failure kind. Exhaustive,
    /// so a new core kind is a compile error here until it is given a code.
    pub fn from_connect_failure_kind(kind: termihub_core::errors::ConnectFailureKind) -> Self {
        use termihub_core::errors::ConnectFailureKind as K;
        match kind {
            K::Timeout => Self::Timeout,
            K::AgentAuthFailed => Self::AgentAuthFailed,
            K::NotFound => Self::NotFound,
            K::PermissionDenied => Self::PermissionDenied,
            K::Busy => Self::Busy,
            // An agent-hosted credential rejection (#3089) is the same
            // `auth_failed` category as a direct one.
            K::AuthFailed => Self::AuthFailed,
            K::HostKeyUntrusted => Self::HostKeyUntrusted,
            K::HostKeyRevoked => Self::HostKeyRevoked,
            K::InteractionRequired => Self::InteractionRequired,
            K::Refused => Self::Refused,
            // A typed no-route failure is the same `unreachable` category the
            // untyped transport failures already carry.
            K::Unreachable => Self::Unreachable,
            K::Dns => Self::Dns,
            K::NotRunning => Self::NotRunning,
            K::RuntimeUnavailable => Self::RuntimeUnavailable,
            K::KeyUnusable => Self::KeyUnusable,
            K::KeyMissing => Self::KeyMissing,
            K::NoCommonAlgorithm => Self::NoCommonAlgorithm,
            K::ProxyFailed => Self::ProxyFailed,
            K::ShellRefused => Self::ShellRefused,
            K::TlsFailed => Self::TlsFailed,
            K::HelperUnavailable => Self::HelperUnavailable,
            K::SecurityUnsupported => Self::SecurityUnsupported,
            K::ImageUnavailable => Self::ImageUnavailable,
            K::UserNotFound => Self::UserNotFound,
        }
    }

    /// The code for a typed core file-operation failure (#6592). Exhaustive,
    /// so a new core kind is a compile error here until it is given a code.
    pub fn from_file_error_kind(kind: FileErrorKind) -> Self {
        use FileErrorKind as K;
        match kind {
            K::NotFound => Self::NotFound,
            K::PermissionDenied => Self::PermissionDenied,
            K::AlreadyExists => Self::AlreadyExists,
            K::IsDirectory => Self::IsDirectory,
            K::TooLarge => Self::TooLarge,
            K::DiskFull => Self::DiskFull,
            K::ConnectionLost => Self::ConnectionLost,
            K::Timeout => Self::Timeout,
            K::NotSupported => Self::NotSupported,
            K::Failed => Self::FileOperationFailed,
        }
    }
}

/// Whether `message` carries a `[thub-code:<slug>]` marker naming a code the
/// IPC envelope routes (an agent marker such as `agent_outdated`, or a typed
/// connect category). A file-operation failure that carries one keeps the
/// legacy remote-error mapping so that code survives (#6592).
pub(crate) fn carries_routed_code(message: &str) -> bool {
    marker_slug(message)
        .and_then(IpcErrorCode::from_slug)
        .is_some()
}

/// Errors that can occur in terminal operations.
#[derive(Debug, Error)]
pub enum TerminalError {
    #[error("Session not found: {0}")]
    SessionNotFound(String),

    #[error("Failed to spawn terminal: {0}")]
    SpawnFailed(String),

    /// Authentication was genuinely rejected (wrong password/passphrase or a
    /// refused key). Its `Display` (and therefore the serialized IPC string)
    /// carries the stable, locale-independent marker `[thub-code:auth_failed] `
    /// so the frontend can detect it structurally; the `{0}` payload remains the
    /// human message for display once the marker is stripped. The `auth_failed`
    /// code is mirrored on the frontend as `AUTH_FAILED_CODE` in
    /// `app/src/utils/backendErrorCode.ts`.
    #[error("[thub-code:auth_failed] {0}")]
    AuthFailed(String),

    /// A later authentication factor the user typed (an SSH keyboard-interactive
    /// one-time code) was rejected after the saved password or key had been
    /// accepted (#3376). Serialized with the `second_factor_failed` code, which
    /// the frontend never treats as a stored-credential rejection.
    #[error("Verification code rejected — try again")]
    SecondFactorFailed,

    #[error("Failed to write to terminal: {0}")]
    WriteFailed(String),

    #[error("Failed to resize terminal: {0}")]
    ResizeFailed(String),

    #[error("Connection failed: {0}")]
    ConnectionFailed(String),

    #[error("SSH error: {0}")]
    SshError(String),

    #[error("SFTP error: {0}")]
    SftpError(String),

    #[error("Editor error: {0}")]
    EditorError(String),

    #[error("Remote agent error: {0}")]
    RemoteError(String),

    #[error("Operation cancelled")]
    Cancelled,

    #[error("SFTP session not found: {0}")]
    SftpSessionNotFound(String),

    #[error("Tunnel error: {0}")]
    TunnelError(String),

    #[error("Workspace error: {0}")]
    WorkspaceError(String),

    #[error("Session history error: {0}")]
    SessionHistoryError(String),

    #[error("Automation error: {0}")]
    AutomationError(String),

    #[error("Network error: {0}")]
    NetworkError(String),

    #[error("Not found: {0}")]
    NotFound(String),

    #[error("Internal error: {0}")]
    InternalError(String),

    #[error("Embedded server error: {0}")]
    EmbeddedServerError(String),

    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),

    /// A command's params failed to decode into their typed contract at the
    /// desktop command boundary (e.g. a frontend payload that drifted from the
    /// shared agent DTO). Raised before anything reaches the agent.
    #[error("Invalid params: {0}")]
    InvalidParams(String),

    /// A plain (non-takeover) re-attach of an agent session was refused because
    /// another desktop holds it (single-attach, agent error
    /// `SESSION_HELD_BY_OTHER`, #3404). Not a failure: the implicit re-attach
    /// paths fold the tab `Evicted` (with Reclaim) on it and never retry.
    #[error("{0}")]
    SessionHeldByPeer(String),

    /// The agent reported that it lacks the requested capability — it answered
    /// the JSON-RPC `METHOD_NOT_FOUND` (-32601, an older agent predating the
    /// method) or `PROCESS_NOT_SUPPORTED` code (#3408). Classified by the
    /// agent's error *code*, never by message text, so a reworded or localized
    /// message cannot misclassify an old agent. Renders and serializes exactly
    /// like [`TerminalError::RemoteError`], so the IPC wire is unchanged.
    #[error("Remote agent error: {0}")]
    AgentUnsupported(String),

    /// A bounded remote operation on an established SSH session (an exec
    /// channel or an SFTP transfer) did not finish within its deadline — the
    /// server accepted the login and then stopped responding (#3698). Built via
    /// [`TerminalError::timed_out`] so the message always names the operation
    /// and the limit.
    #[error("Timed out: {0}")]
    Timeout(String),

    /// An agent JSON-RPC request failed because the agent's transport closed
    /// (link drop / EOF / I/O task gone) before a reply arrived (#2840) — not an
    /// error the agent itself reported. Classified at the source (the pending
    /// request drain / dropped reply channel), never by message text. Renders
    /// exactly like [`TerminalError::RemoteError`] so the human text is
    /// unchanged; only the envelope `code` (`agent_transport_closed`) differs.
    #[error("Remote agent error: {0}")]
    AgentTransportClosed(String),

    /// An agent JSON-RPC request timed out waiting for the agent's reply
    /// (#3959) — the agent never answered, as opposed to answering with an
    /// error. Classified at the source (the bounded wait in
    /// `AgentConnectionManager`), never by message text. Renders exactly like
    /// [`TerminalError::RemoteError`] so the human text is unchanged; only the
    /// envelope `code` (`agent_timeout`) differs. Built via
    /// [`TerminalError::agent_timeout`].
    #[error("Remote agent error: {0}")]
    AgentTimeout(String),

    /// An agent refused to start a service or tunnel because its listener
    /// could not open on the agent's machine: the port is taken (#9051), needs
    /// administrator rights, or the address is gone there (#10161). Renders
    /// exactly like [`TerminalError::RemoteError`]; the cause and the port are
    /// for the row's remedy ("Use <port>"), never part of the text.
    #[error("Remote agent error: {message}")]
    AgentBindFailed {
        /// What the agent said.
        message: String,
        /// Why the listener could not open.
        cause: termihub_core::util::service_cause::ServiceCause,
        /// A port free on the agent's machine instead, when it found one.
        free_port: Option<u16>,
    },

    /// A single-file transfer (`session_download` / `session_upload`) was
    /// given a folder as its source (#3944). It is refused before any
    /// transfer starts, so no empty or partial file lands at the destination;
    /// folders are copied file by file by the frontend's pane engine.
    #[error("{0} is a folder, not a file")]
    IsDirectory(String),

    /// A file-browser operation failed (#6592), typed by its cause so the
    /// envelope `code` says why (not found, permission denied, already
    /// exists, disk full, connection lost, …) for every backend alike.
    ///
    /// `message` is the plain description without backend or variant
    /// prefixes; it is what the IPC envelope carries. The `Display` text —
    /// what the log records — names the `backend` (`SFTP`, `File browser`).
    /// Built via [`crate::files::sftp::map_file_error`].
    #[error("{backend} error: {message}")]
    FileOperation {
        /// Which file browser failed, for the log.
        backend: &'static str,
        /// Why it failed.
        kind: FileErrorKind,
        /// What failed, in the backend's own words.
        message: String,
    },
}

impl TerminalError {
    /// A host-unreachable connection failure carrying the locale-independent
    /// [`codes::UNREACHABLE`] marker, so the frontend classifies it structurally
    /// rather than by matching the "Connection failed" text.
    pub fn unreachable(message: impl std::fmt::Display) -> Self {
        TerminalError::ConnectionFailed(with_code(codes::UNREACHABLE, message))
    }

    /// A remote operation (`what`) that did not complete within `limit` because
    /// the SSH server stopped responding (#3698).
    pub fn timed_out(what: impl std::fmt::Display, limit: std::time::Duration) -> Self {
        TerminalError::Timeout(format!(
            "{what} did not complete within {:.1}s — the SSH server stopped responding",
            limit.as_secs_f64()
        ))
    }

    /// An agent request failed because the agent transport closed before a
    /// reply arrived (#2840). See [`TerminalError::AgentTransportClosed`].
    pub fn agent_transport_closed(message: impl std::fmt::Display) -> Self {
        TerminalError::AgentTransportClosed(message.to_string())
    }

    /// An agent request that got no reply within `limit` (#3959). See
    /// [`TerminalError::AgentTimeout`].
    pub fn agent_timeout(limit: std::time::Duration) -> Self {
        TerminalError::AgentTimeout(format!("Agent request timed out after {limit:?}"))
    }

    /// Whether this error is a [`TerminalError::Timeout`] (an SSH-operation
    /// deadline). An agent request timeout ([`TerminalError::AgentTimeout`]) is
    /// deliberately not included.
    pub fn is_timeout(&self) -> bool {
        matches!(self, TerminalError::Timeout(_))
    }

    /// A remote error meaning the `termihub-agent` binary could not be started
    /// on the host, carrying the [`codes::AGENT_MISSING`] marker.
    pub fn agent_missing(message: impl std::fmt::Display) -> Self {
        TerminalError::RemoteError(with_code(codes::AGENT_MISSING, message))
    }

    /// A remote error meaning the agent is protocol-incompatible with this
    /// desktop, carrying the [`codes::AGENT_OUTDATED`] marker.
    pub fn agent_outdated(message: impl std::fmt::Display) -> Self {
        TerminalError::RemoteError(with_code(codes::AGENT_OUTDATED, message))
    }

    /// A remote error meaning the agent is already connected, carrying the
    /// [`codes::ALREADY_CONNECTED`] marker.
    ///
    /// (See also [`TerminalError::network_failure`].)
    pub fn already_connected(message: impl std::fmt::Display) -> Self {
        TerminalError::RemoteError(with_code(codes::ALREADY_CONNECTED, message))
    }

    /// An agent update refused for `refusal` (#7126): a remote error tagged
    /// with the refusal's slug, so the envelope `code` names it and the
    /// marker is stripped from the shown message.
    pub fn update_refused(refusal: UpdateRefusal, message: impl std::fmt::Display) -> Self {
        TerminalError::RemoteError(with_code(refusal.code(), message))
    }

    /// A network tool's failure (#6846): a [`TerminalError::NetworkError`]
    /// whose envelope `code` is the failure's machine slug (`dns`, `timeout`,
    /// `unreachable`, `permission_denied`, `invalid_params`, …) when it has
    /// one, tagged in the message marker and stripped from the shown message.
    pub fn network_failure(code: Option<&str>, message: impl std::fmt::Display) -> Self {
        match code {
            Some(code) => TerminalError::NetworkError(with_code(code, message)),
            None => TerminalError::NetworkError(message.to_string()),
        }
    }

    /// The stable, locale-independent machine [`IpcErrorCode`] for this error —
    /// the `code` field of the serialized IPC envelope. The connect/agent
    /// categories tagged inside the message marker (the pre-existing wire codes)
    /// are routed through [`marker_slug`]; every other variant maps directly to
    /// its category.
    pub fn code(&self) -> IpcErrorCode {
        use IpcErrorCode as C;
        match self {
            TerminalError::SessionNotFound(_) => C::SessionNotFound,
            // A typed connect-failure kind rides in the message
            // marker, set by `from_session_spawn` / `from_session_ssh`.
            TerminalError::SpawnFailed(msg) => marker_slug(msg)
                .and_then(C::from_slug)
                .unwrap_or(C::SpawnFailed),
            TerminalError::AuthFailed(_) => C::AuthFailed,
            TerminalError::SecondFactorFailed => C::SecondFactorFailed,
            TerminalError::SessionHeldByPeer(_) => C::SessionHeldByPeer,
            TerminalError::WriteFailed(_) => C::WriteFailed,
            TerminalError::ResizeFailed(_) => C::ResizeFailed,
            TerminalError::ConnectionFailed(msg) => marker_slug(msg)
                .and_then(C::from_slug)
                .unwrap_or(C::ConnectionFailed),
            TerminalError::SshError(msg) => marker_slug(msg)
                .and_then(C::from_slug)
                .unwrap_or(C::SshError),
            TerminalError::SftpError(_) => C::SftpError,
            TerminalError::EditorError(_) => C::EditorError,
            TerminalError::RemoteError(msg) => marker_slug(msg)
                .and_then(C::from_slug)
                .unwrap_or(C::RemoteError),
            TerminalError::AgentUnsupported(_) => C::RemoteError,
            TerminalError::AgentTransportClosed(_) => C::AgentTransportClosed,
            TerminalError::AgentTimeout(_) => C::AgentTimeout,
            TerminalError::AgentBindFailed { .. } => C::RemoteError,
            TerminalError::Cancelled => C::Cancelled,
            TerminalError::SftpSessionNotFound(_) => C::SftpSessionNotFound,
            TerminalError::TunnelError(_) => C::TunnelError,
            TerminalError::WorkspaceError(_) => C::WorkspaceError,
            TerminalError::SessionHistoryError(_) => C::SessionHistoryError,
            TerminalError::AutomationError(_) => C::AutomationError,
            // A network tool failure's slug rides in the message marker (#6846).
            TerminalError::NetworkError(msg) => marker_slug(msg)
                .and_then(C::from_slug)
                .unwrap_or(C::NetworkError),
            TerminalError::NotFound(_) => C::NotFound,
            TerminalError::InternalError(_) => C::InternalError,
            TerminalError::EmbeddedServerError(_) => C::EmbeddedServerError,
            TerminalError::Io(_) => C::Io,
            TerminalError::InvalidParams(_) => C::InvalidParams,
            TerminalError::Timeout(_) => C::Timeout,
            TerminalError::IsDirectory(_) => C::IsDirectory,
            TerminalError::FileOperation { kind, .. } => C::from_file_error_kind(*kind),
        }
    }

    /// The human-readable message for the IPC envelope: today's `Display` text
    /// with any `[thub-code:*]` marker removed, so frontend paths reading
    /// `.message` are byte-for-byte unaffected while the machine signal moves to
    /// the `code` field.
    ///
    /// A connect failure carrying a typed category is the exception (#5183):
    /// its message is the backend's own description alone, without the stacked
    /// variant prefixes (`Failed to spawn terminal: Spawn failed: …`). The UI
    /// supplies the headline and hint from the code; the `Display` text — what
    /// the log records — keeps the prefixes.
    ///
    /// An untyped spawn failure drops them too (#6588): `Failed to spawn
    /// terminal: Spawn failed: Failed to load key: …` reaches the screen as
    /// `Failed to load key: …`. See [`connect_detail`](Self::connect_detail).
    pub(crate) fn display_message(&self) -> String {
        if let TerminalError::SpawnFailed(_) = self {
            return self.connect_detail();
        }
        // A file-operation failure is its plain description (#6592); the
        // backend label stays in the log.
        if let TerminalError::FileOperation { message, .. } = self {
            return message.clone();
        }
        self.connect_failure_detail()
            .unwrap_or_else(|| strip_marker(&self.to_string()))
    }

    /// What failed, in the backend's own words, for any connect failure
    /// (#6588): the description without the machine marker, the
    /// `TerminalError` variant prefix (`Failed to spawn terminal:`,
    /// `SSH error:`, `Connection failed:`) and the core `SessionError` prefixes
    /// it wraps (`Spawn failed:`, `Session not found:`, `Session not
    /// running:`). Every other error is its [`display_message`](Self::display_message).
    ///
    /// The one helper both the connect failure screen (through
    /// `display_message`) and a tunnel's start reason use, so the two never
    /// disagree on which prefixes are noise.
    pub(crate) fn connect_detail(&self) -> String {
        if let Some(detail) = self.connect_failure_detail() {
            return detail;
        }
        match self {
            TerminalError::SpawnFailed(msg)
            | TerminalError::SshError(msg)
            | TerminalError::ConnectionFailed(msg) => {
                strip_session_error_prefix(&strip_marker(msg)).to_string()
            }
            other => other.display_message(),
        }
    }

    /// The text after the marker of a connect failure tagged with a typed
    /// connect category (`unreachable` or a core `ConnectFailureKind` slug), or
    /// `None` for every other error.
    fn connect_failure_detail(&self) -> Option<String> {
        let msg = match self {
            TerminalError::SpawnFailed(msg)
            | TerminalError::SshError(msg)
            | TerminalError::ConnectionFailed(msg)
            | TerminalError::RemoteError(msg) => msg,
            _ => return None,
        };
        let slug = marker_slug(msg)?;
        if slug != codes::UNREACHABLE && IpcErrorCode::from_connect_failure_slug(slug).is_none() {
            return None;
        }
        let tagged = &msg[msg.find(MARKER_OPEN)?..];
        Some(strip_marker(tagged))
    }

    /// The host key a connect refused because known_hosts marks it revoked
    /// (#7859), read from the failure's own message; `None` for every other
    /// error, and for a revoked refusal whose message names no key (an older
    /// agent's).
    pub(crate) fn refused_host_key(&self) -> Option<RefusedHostKey> {
        if self.code() != IpcErrorCode::HostKeyRevoked {
            return None;
        }
        RefusedHostKey::from_message(&self.display_message())
    }

    /// The cause of an SSH sign-in failure (#8841, #8842), read from the
    /// failure's own message; `None` for every other error, and for an auth
    /// failure whose message names no cause (another backend's, an older
    /// agent's).
    pub(crate) fn ssh_auth_failure(&self) -> Option<SshAuthFailure> {
        if self.code() != IpcErrorCode::AuthFailed {
            return None;
        }
        SshAuthFailure::from_message(&self.display_message())
    }

    /// The jump host a connect failed at (#8889), read from the failure's own
    /// message; `None` for a failure at the target and every other error.
    pub(crate) fn jump_host_failure(&self) -> Option<JumpHostFailure> {
        JumpHostFailure::from_message(&self.display_message())
    }

    /// Map a core [`SessionError`] to a [`TerminalError`] for a **direct
    /// terminal connect**, preserving the typed [`SessionError::AuthFailed`] as
    /// [`TerminalError::AuthFailed`] and [`SessionError::ConnectionFailed`] as a
    /// coded [`TerminalError::unreachable`] so the machine-stable signals survive
    /// to the IPC boundary. Every other variant keeps its previous stringified
    /// `SpawnFailed` representation, so non-auth error text is unchanged.
    pub fn from_session_spawn(err: SessionError) -> Self {
        match err {
            ref e if e.is_auth_failed() => TerminalError::AuthFailed(err_display(e)),
            // A dismissed keyboard-interactive prompt is a user cancel, never an
            // auth failure — no stored-credential discard (#3371).
            SessionError::AuthCancelled => TerminalError::Cancelled,
            // A mistyped one-time code after an accepted password is not a
            // credential rejection — no stored-credential discard (#3376).
            SessionError::SecondFactorFailed => TerminalError::SecondFactorFailed,
            SessionError::ConnectionFailed(msg) => TerminalError::unreachable(msg),
            // Keep the typed connect-failure kind as the envelope `code`.
            // Only its own description is tagged (#5183), not the
            // `Spawn failed:` rendering of the core variant.
            SessionError::Classified { kind, message } => {
                TerminalError::SpawnFailed(with_code(kind.code(), message))
            }
            other => TerminalError::SpawnFailed(other.to_string()),
        }
    }

    /// Like [`from_session_spawn`](Self::from_session_spawn) but for the SSH/agent
    /// connect helper, whose non-auth fallback is `SshError` (preserving the
    /// existing `"SSH error: …"` prefix for every non-auth failure).
    pub fn from_session_ssh(err: SessionError) -> Self {
        match err {
            ref e if e.is_auth_failed() => TerminalError::AuthFailed(err_display(e)),
            SessionError::AuthCancelled => TerminalError::Cancelled,
            SessionError::SecondFactorFailed => TerminalError::SecondFactorFailed,
            SessionError::ConnectionFailed(msg) => TerminalError::unreachable(msg),
            SessionError::Classified { kind, message } => {
                TerminalError::SshError(with_code(kind.code(), message))
            }
            other => TerminalError::SshError(other.to_string()),
        }
    }
}

/// The human-readable message for a core error, kept for the auth-failure arm
/// so the `{0}` payload of [`TerminalError::AuthFailed`] stays a real message.
fn err_display(err: &SessionError) -> String {
    err.to_string()
}

/// Preserve the exact embedded-server message text when the relocated core
/// service (#2192) surfaces an error to the desktop, so the frontend sees the
/// same string as before the relocation.
impl From<termihub_core::embedded_servers::service::EmbeddedServerError> for TerminalError {
    fn from(err: termihub_core::embedded_servers::service::EmbeddedServerError) -> Self {
        TerminalError::EmbeddedServerError(err.0)
    }
}

impl serde::Serialize for TerminalError {
    /// Serialize as the structured IPC error envelope `{ code, message, details }`,
    /// superseding the legacy flat string.
    ///
    /// - `code` is the stable, locale-independent machine slug ([`IpcErrorCode`]).
    /// - `message` is today's human `Display` text with any `[thub-code:*]` marker
    ///   stripped, so frontend paths reading `.message` are unaffected.
    /// - `details` carries a structured payload where one exists, else `null`:
    ///   `{ refusedHostKey: { keyType, fingerprint } }` for a host key revoked
    ///   in known_hosts (#7859), so the failure screen can show and copy it;
    ///   `{ authFailure: { reason, acceptedMethods } }` for an SSH sign-in
    ///   failure whose cause is known (#8841, #8842);
    ///   `{ jumpHost: { hop, host, port, authRejected } }` for a failure at a
    ///   jump host of the chain (#8889), next to the failure's own code.
    ///
    /// The frontend `parseBackendError` shim reads both this object shape and the
    /// legacy string during the migration.
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        use serde::ser::SerializeStruct;
        let mut envelope = serializer.serialize_struct("TerminalError", 3)?;
        envelope.serialize_field("code", &self.code())?;
        envelope.serialize_field("message", &self.display_message())?;
        let mut details = serde_json::Map::new();
        if let Some(key) = self.refused_host_key() {
            details.insert("refusedHostKey".into(), serde_json::json!(key));
        }
        if let Some(failure) = self.ssh_auth_failure() {
            details.insert("authFailure".into(), serde_json::json!(failure));
        }
        if let Some(hop) = self.jump_host_failure() {
            details.insert("jumpHost".into(), serde_json::json!(hop));
        }
        let details = (!details.is_empty()).then_some(details);
        envelope.serialize_field("details", &details)?;
        envelope.end()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Locale-independent code carried on an auth-failure IPC error. Must match
    /// the frontend `AUTH_FAILED_CODE` in `app/src/utils/backendErrorCode.ts`.
    const AUTH_FAILED_CODE: &str = "auth_failed";
    /// Wire prefix emitted before an auth-failure message. Must match the
    /// `#[error(...)]` attribute on [`TerminalError::AuthFailed`] and the
    /// frontend parser's regex.
    const AUTH_FAILED_MARKER: &str = "[thub-code:auth_failed] ";

    /// SFTP file-operation failures must surface with an `SFTP error:` prefix,
    /// not the misleading `SSH error:` prefix (issue #2094).
    #[test]
    fn sftp_error_renders_with_sftp_prefix() {
        let err = TerminalError::SftpError("readdir failed: no such file".to_string());
        let rendered = err.to_string();
        assert_eq!(rendered, "SFTP error: readdir failed: no such file");
        assert!(
            !rendered.starts_with("SSH error:"),
            "SFTP operation errors must not be labeled as SSH errors, got {rendered:?}"
        );
    }

    /// The distinct `SshError` variant keeps its own prefix for genuine
    /// SSH-session/transport failures.
    #[test]
    fn ssh_error_renders_with_ssh_prefix() {
        let err = TerminalError::SshError("exec channel failed".to_string());
        assert_eq!(err.to_string(), "SSH error: exec channel failed");
    }

    /// A network tool failure's slug becomes the envelope `code` (#6846), its
    /// message free of the marker; without a slug it stays `network_error`.
    #[test]
    fn network_failure_carries_its_slug_as_the_envelope_code() {
        for (slug, code) in [
            ("dns", IpcErrorCode::Dns),
            ("timeout", IpcErrorCode::Timeout),
            ("unreachable", IpcErrorCode::Unreachable),
            ("refused", IpcErrorCode::Refused),
            ("permission_denied", IpcErrorCode::PermissionDenied),
            ("invalid_params", IpcErrorCode::InvalidParams),
            ("cancelled", IpcErrorCode::Cancelled),
        ] {
            let err = TerminalError::network_failure(Some(slug), "it failed");
            assert_eq!(err.code(), code, "{slug}");
            // The slug is the code's own serde name, so the frontend reads it as is.
            assert_eq!(serde_json::to_value(code).unwrap(), slug);
            assert_eq!(err.display_message(), "Network error: it failed");
        }
        let plain = TerminalError::network_failure(None, "it failed");
        assert_eq!(plain.code(), IpcErrorCode::NetworkError);
    }

    /// Every typed core connect-failure kind survives both connect chokepoints
    /// as the envelope `code`, with the human message free of the machine
    /// marker and of the stacked variant prefixes (#5183) — which
    /// the logged `Display` text keeps.
    #[test]
    fn connect_failure_kind_maps_to_envelope_code_on_both_chokepoints() {
        use termihub_core::errors::ConnectFailureKind as K;
        let cases = [
            (K::Timeout, IpcErrorCode::Timeout, "timeout"),
            (
                K::AgentAuthFailed,
                IpcErrorCode::AgentAuthFailed,
                "agent_auth_failed",
            ),
            (K::NotFound, IpcErrorCode::NotFound, "not_found"),
            (
                K::PermissionDenied,
                IpcErrorCode::PermissionDenied,
                "permission_denied",
            ),
            (K::Busy, IpcErrorCode::Busy, "busy"),
            (
                K::HostKeyUntrusted,
                IpcErrorCode::HostKeyUntrusted,
                "host_key_untrusted",
            ),
            (
                K::HostKeyRevoked,
                IpcErrorCode::HostKeyRevoked,
                "host_key_revoked",
            ),
            (
                K::InteractionRequired,
                IpcErrorCode::InteractionRequired,
                "interaction_required",
            ),
            (K::Refused, IpcErrorCode::Refused, "refused"),
            (K::Unreachable, IpcErrorCode::Unreachable, "unreachable"),
            (K::Dns, IpcErrorCode::Dns, "dns"),
            (K::NotRunning, IpcErrorCode::NotRunning, "not_running"),
            (
                K::RuntimeUnavailable,
                IpcErrorCode::RuntimeUnavailable,
                "runtime_unavailable",
            ),
            // SSH key, algorithm, proxy and shell failures (#6589).
            (K::KeyUnusable, IpcErrorCode::KeyUnusable, "key_unusable"),
            // A missing key file (#7900).
            (K::KeyMissing, IpcErrorCode::KeyMissing, "key_missing"),
            (
                K::NoCommonAlgorithm,
                IpcErrorCode::NoCommonAlgorithm,
                "no_common_algorithm",
            ),
            (K::ProxyFailed, IpcErrorCode::ProxyFailed, "proxy_failed"),
            (K::ShellRefused, IpcErrorCode::ShellRefused, "shell_refused"),
            // Remote-desktop TLS, helper and security-type failures (#6590).
            (K::TlsFailed, IpcErrorCode::TlsFailed, "tls_failed"),
            (
                K::HelperUnavailable,
                IpcErrorCode::HelperUnavailable,
                "helper_unavailable",
            ),
            (
                K::SecurityUnsupported,
                IpcErrorCode::SecurityUnsupported,
                "security_unsupported",
            ),
            // A container image the runtime could not get (#8754).
            (
                K::ImageUnavailable,
                IpcErrorCode::ImageUnavailable,
                "image_unavailable",
            ),
            // A shell user the target does not have (#9507).
            (
                K::UserNotFound,
                IpcErrorCode::UserNotFound,
                "user_not_found",
            ),
        ];
        // Every core kind but `AuthFailed` (its own variant) has a case.
        assert_eq!(cases.len(), K::ALL.len() - 1);
        for (kind, code, slug) in cases {
            let spawn = TerminalError::from_session_spawn(SessionError::classified(kind, "boom"));
            assert!(matches!(spawn, TerminalError::SpawnFailed(_)));
            assert_eq!(spawn.code(), code);
            let json = serde_json::to_value(&spawn).expect("serialize");
            assert_eq!(json["code"], slug);
            assert_eq!(json["message"], "boom");
            assert_eq!(
                spawn.to_string(),
                format!("Failed to spawn terminal: [thub-code:{slug}] boom"),
                "the log keeps the variant prefix"
            );

            let ssh = TerminalError::from_session_ssh(SessionError::classified(kind, "boom"));
            assert!(matches!(ssh, TerminalError::SshError(_)));
            assert_eq!(ssh.code(), code);
            let json = serde_json::to_value(&ssh).expect("serialize");
            assert_eq!(json["code"], slug);
            assert_eq!(json["message"], "boom");
        }
    }

    /// An untyped connect failure reaches the screen as the backend's own
    /// description, without `Failed to spawn terminal: Spawn failed:` or the
    /// other core prefixes; the logged `Display` keeps them (#6588).
    #[test]
    fn untyped_connect_failure_message_drops_the_stacked_prefixes() {
        let cases = [
            (
                SessionError::SpawnFailed("Failed to load key: gone".into()),
                "Failed to spawn terminal: Spawn failed: Failed to load key: gone",
            ),
            (
                SessionError::NotFound("Container “web” is gone".into()),
                "Failed to spawn terminal: Session not found: Container “web” is gone",
            ),
            (
                SessionError::NotRunning("Container “web” is stopped".into()),
                "Failed to spawn terminal: Session not running: Container “web” is stopped",
            ),
        ];
        for (core, logged) in cases {
            let description = core.to_string();
            let description = strip_session_error_prefix(&description).to_string();
            let err = TerminalError::from_session_spawn(core);
            assert_eq!(err.code(), IpcErrorCode::SpawnFailed);
            assert_eq!(err.to_string(), logged, "the log keeps the prefixes");
            let json = serde_json::to_value(&err).expect("serialize");
            assert_eq!(json["message"], description.as_str());
        }
    }

    /// `connect_detail` drops the variant and core prefixes of an SSH connect
    /// failure, which the tunnel start reason shows (#6588), and leaves a
    /// non-connect error as its display message.
    #[test]
    fn connect_detail_drops_ssh_and_core_prefixes() {
        let err = TerminalError::from_session_ssh(SessionError::SpawnFailed(
            "Failed to load key: gone".into(),
        ));
        assert_eq!(
            err.to_string(),
            "SSH error: Spawn failed: Failed to load key: gone"
        );
        assert_eq!(err.connect_detail(), "Failed to load key: gone");
        assert_eq!(
            TerminalError::ConnectionFailed("Connection failed: x".into()).connect_detail(),
            "x"
        );
        let typed = TerminalError::from_session_spawn(SessionError::classified(
            termihub_core::errors::ConnectFailureKind::RuntimeUnavailable,
            "Docker is down",
        ));
        assert_eq!(typed.connect_detail(), "Docker is down");
        assert_eq!(
            TerminalError::NotFound("x".into()).connect_detail(),
            "Not found: x"
        );
    }

    /// The Docker attach and runtime kinds keep their own envelope codes
    /// (#6588), so the overlay can pick their heading and hint.
    #[test]
    fn docker_attach_and_runtime_kinds_have_their_own_codes() {
        use termihub_core::errors::ConnectFailureKind as K;
        let stopped = TerminalError::from_session_spawn(SessionError::classified(
            K::NotRunning,
            "Container “web” is not running",
        ));
        let json = serde_json::to_value(&stopped).expect("serialize");
        assert_eq!(json["code"], "not_running");
        assert_eq!(json["message"], "Container “web” is not running");
        let down = TerminalError::from_session_spawn(SessionError::classified(
            K::RuntimeUnavailable,
            "Selected runtime is Docker but the daemon is unreachable",
        ));
        assert_eq!(down.code(), IpcErrorCode::RuntimeUnavailable);
    }

    /// The done-when of #5183: a refused connect to a closed port reaches the
    /// frontend as the `refused` code with a message that names the target
    /// once, and no user-visible message stacks two `failed:` prefixes.
    #[test]
    fn refused_connect_message_has_no_stacked_prefixes() {
        use termihub_core::errors::ConnectFailureKind as K;
        let core = SessionError::classified(
            K::Refused,
            "db.internal:2222: Connection refused (os error 61)",
        );
        for err in [
            TerminalError::from_session_spawn(SessionError::classified(
                K::Refused,
                "db.internal:2222: Connection refused (os error 61)",
            )),
            TerminalError::from_session_ssh(core),
        ] {
            let json = serde_json::to_value(&err).expect("serialize");
            assert_eq!(json["code"], "refused");
            let message = json["message"].as_str().expect("message");
            assert_eq!(
                message,
                "db.internal:2222: Connection refused (os error 61)"
            );
            assert!(!message.contains("failed:"), "{message}");
        }
    }

    /// An agent-relayed connect failure (tagged by `into_terminal_error`) also
    /// drops the `Remote agent error:` prefix from its message (#5183), while an
    /// agent error with a non-connect marker keeps today's text.
    #[test]
    fn relayed_connect_failure_drops_the_remote_error_prefix() {
        let relayed = TerminalError::RemoteError(with_code("refused", "h:22: Connection refused"));
        let json = serde_json::to_value(&relayed).expect("serialize");
        assert_eq!(json["code"], "refused");
        assert_eq!(json["message"], "h:22: Connection refused");

        let missing = TerminalError::agent_missing("termihub-agent: not found");
        let json = serde_json::to_value(&missing).expect("serialize");
        assert_eq!(
            json["message"],
            "Remote agent error: termihub-agent: not found"
        );
    }

    /// A kind tagged into an agent-relayed message (text-only) still resolves
    /// to its code, and an untagged spawn failure keeps `spawn_failed`.
    #[test]
    fn connect_failure_marker_is_routed_from_relayed_text() {
        let relayed = TerminalError::RemoteError(with_code("busy", "port held"));
        assert_eq!(relayed.code(), IpcErrorCode::Busy);
        assert_eq!(
            TerminalError::SpawnFailed("plain".into()).code(),
            IpcErrorCode::SpawnFailed
        );
    }

    /// A folder handed to a single-file transfer carries its own
    /// `is_directory` code and names the folder (#3944).
    #[test]
    fn is_directory_has_its_own_code_and_names_the_folder() {
        let err = TerminalError::IsDirectory("/srv/data".to_string());
        assert_eq!(err.code(), IpcErrorCode::IsDirectory);
        let json = serde_json::to_value(&err).expect("serialize");
        assert_eq!(json["code"], "is_directory");
        assert_eq!(json["message"], "/srv/data is a folder, not a file");
    }

    /// A dismissed keyboard-interactive prompt maps to `Cancelled` on both
    /// connect chokepoints — never to `AuthFailed` (#3371).
    #[test]
    fn auth_cancelled_maps_to_cancelled_not_auth_failed() {
        for terminal_err in [
            TerminalError::from_session_spawn(SessionError::AuthCancelled),
            TerminalError::from_session_ssh(SessionError::AuthCancelled),
        ] {
            assert!(matches!(terminal_err, TerminalError::Cancelled));
            assert_eq!(terminal_err.code(), IpcErrorCode::Cancelled);
        }
    }

    /// A rejected one-time code after an accepted password maps to its own
    /// `second_factor_failed` code on both connect chokepoints — never to
    /// `auth_failed`, which would discard the saved password (#3376).
    #[test]
    fn second_factor_failed_maps_to_its_own_code_not_auth_failed() {
        for terminal_err in [
            TerminalError::from_session_spawn(SessionError::SecondFactorFailed),
            TerminalError::from_session_ssh(SessionError::SecondFactorFailed),
        ] {
            assert!(matches!(terminal_err, TerminalError::SecondFactorFailed));
            assert_eq!(terminal_err.code(), IpcErrorCode::SecondFactorFailed);
            assert_ne!(terminal_err.code(), IpcErrorCode::AuthFailed);
            let json = serde_json::to_value(&terminal_err).expect("serialize");
            assert_eq!(json["code"], "second_factor_failed");
            assert_eq!(json["message"], "Verification code rejected — try again");
        }
    }

    /// A genuine auth rejection maps to the typed `AuthFailed` variant on both
    /// connect chokepoints, and the serialized IPC string carries the stable,
    /// locale-independent `auth_failed` code so the frontend never has to parse
    /// the human message text.
    #[test]
    fn auth_failure_maps_to_typed_variant_and_carries_the_code() {
        for terminal_err in [
            TerminalError::from_session_spawn(SessionError::AuthFailed),
            TerminalError::from_session_ssh(SessionError::AuthFailed),
        ] {
            assert!(matches!(terminal_err, TerminalError::AuthFailed(_)));

            // Display == serialized IPC string (serialize is serialize_str of Display).
            let rendered = terminal_err.to_string();
            assert!(
                rendered.starts_with(AUTH_FAILED_MARKER),
                "auth-failure IPC string must carry the machine code marker, got {rendered:?}"
            );
            assert!(rendered.contains(AUTH_FAILED_CODE));
            // The human message survives after the marker for display.
            assert_eq!(
                rendered,
                format!("{AUTH_FAILED_MARKER}Authentication failed")
            );

            let json = serde_json::to_string(&terminal_err).expect("serialize");
            assert!(
                json.contains(AUTH_FAILED_CODE),
                "serialized error must carry the code, got {json}"
            );
        }
    }

    /// A transport/protocol failure that merely occurred during the auth
    /// exchange is NOT an auth rejection: it must stay non-`AuthFailed` and must
    /// NOT carry the code, so the destructive credential discard never fires for
    /// it (the inverse mis-fire).
    #[test]
    fn non_auth_session_error_does_not_carry_the_code() {
        let spawn = TerminalError::from_session_spawn(SessionError::SpawnFailed(
            "Password auth failed: connection reset".to_string(),
        ));
        assert!(matches!(spawn, TerminalError::SpawnFailed(_)));
        assert!(!spawn.to_string().contains(AUTH_FAILED_CODE));

        let ssh = TerminalError::from_session_ssh(SessionError::SpawnFailed(
            "Connection failed: timed out".to_string(),
        ));
        assert!(matches!(ssh, TerminalError::SshError(_)));
        assert!(!ssh.to_string().contains(AUTH_FAILED_CODE));
    }

    /// Guards the `#[error(...)]` attribute against drifting away from the
    /// `AUTH_FAILED_MARKER` constant the frontend parser is written against.
    #[test]
    fn auth_failed_display_carries_the_marker() {
        let rendered = TerminalError::AuthFailed("x".to_string()).to_string();
        assert_eq!(rendered, format!("{AUTH_FAILED_MARKER}x"));
    }

    /// `with_code` emits the exact `[thub-code:<code>] <message>` wire format the
    /// frontend `parseBackendError` regex is written against.
    #[test]
    fn with_code_emits_the_wire_marker_format() {
        assert_eq!(
            with_code("unreachable", "boom"),
            "[thub-code:unreachable] boom"
        );
    }

    /// The `codes::AUTH_FAILED` slug must match the marker baked into the
    /// `TerminalError::AuthFailed` `#[error(...)]` attribute — the single Rust
    /// source of truth stays consistent with the hand-written attribute.
    #[test]
    fn auth_failed_code_matches_the_hardcoded_attribute() {
        assert_eq!(codes::AUTH_FAILED, AUTH_FAILED_CODE);
        assert_eq!(
            TerminalError::AuthFailed("x".to_string()).to_string(),
            format!("{}x", with_code(codes::AUTH_FAILED, ""))
        );
    }

    /// Every coded connection/agent-error constructor tags its serialized string
    /// with the matching locale-independent `[thub-code:<code>]` marker, so the
    /// frontend classifies the category structurally regardless of the message
    /// language.
    #[test]
    fn coded_constructors_carry_their_markers() {
        let cases = [
            (
                TerminalError::unreachable("Connection refused"),
                codes::UNREACHABLE,
                "Connection refused",
            ),
            (
                TerminalError::agent_missing("Exec failed: no such file"),
                codes::AGENT_MISSING,
                "Exec failed: no such file",
            ),
            (
                TerminalError::agent_outdated("Initialize rejected: bad version"),
                codes::AGENT_OUTDATED,
                "Initialize rejected: bad version",
            ),
            (
                TerminalError::already_connected("Agent a1 is already connected"),
                codes::ALREADY_CONNECTED,
                "Agent a1 is already connected",
            ),
        ];
        for (err, code, human) in cases {
            let rendered = err.to_string();
            assert!(
                rendered.contains(&format!("[thub-code:{code}]")),
                "error must carry the {code} marker, got {rendered:?}"
            );
            // The human message survives alongside the marker for the fallback
            // substring path and for display once the marker is stripped.
            assert!(
                rendered.contains(human),
                "error must retain the human message, got {rendered:?}"
            );
            // The serialized envelope now carries the category in its `code`
            // field, and the machine marker is stripped from the human `message`.
            let json = serde_json::to_string(&err).expect("serialize");
            assert!(
                json.contains(&format!("\"code\":\"{code}\"")),
                "envelope must carry the {code} code, got {json}"
            );
            assert!(
                !json.contains("[thub-code:"),
                "the machine marker must be stripped from the serialized message, got {json}"
            );
        }
    }

    /// A connect failure at a jump host keeps its kind as the `code` and names
    /// the hop in `details.jumpHost` (#8889), so the editor points at the
    /// hop's field instead of the target's.
    #[test]
    fn hop_failure_names_its_hop_in_the_envelope_details() {
        use termihub_core::errors::ConnectFailureKind;
        let err = TerminalError::from_session_spawn(SessionError::classified(
            ConnectFailureKind::Refused,
            "Jump host hop 2 (inner:2222): Connection refused",
        ));
        let json = serde_json::to_value(&err).expect("serializes");
        assert_eq!(json["code"], "refused");
        assert_eq!(
            json["details"]["jumpHost"],
            serde_json::json!({ "hop": 1, "host": "inner", "port": 2222, "authRejected": false })
        );
        // A failure at the target names no hop.
        let target = TerminalError::from_session_spawn(SessionError::classified(
            ConnectFailureKind::Refused,
            "Connection refused",
        ));
        assert!(serde_json::to_value(&target).expect("serializes")["details"].is_null());
    }

    /// The structured IPC envelope carries the stable machine `code` slug and a
    /// marker-stripped human `message` for representative `TerminalError`
    /// variants, and reserves a null `details`.
    #[test]
    fn serializes_structured_envelope_with_code_and_stripped_message() {
        let cases = [
            (
                TerminalError::SessionNotFound("s1".to_string()),
                "session_not_found",
                "Session not found: s1",
            ),
            (
                TerminalError::SpawnFailed("boom".to_string()),
                "spawn_failed",
                // A connect failure is the backend's own words (#6588).
                "boom",
            ),
            (
                TerminalError::AuthFailed("Authentication failed".to_string()),
                "auth_failed",
                "Authentication failed",
            ),
            (
                TerminalError::unreachable("Connection refused"),
                "unreachable",
                // A typed connect failure drops the variant prefix (#5183).
                "Connection refused",
            ),
            (
                TerminalError::agent_missing("Exec failed"),
                "agent_missing",
                "Remote agent error: Exec failed",
            ),
            (
                TerminalError::NotFound("x".to_string()),
                "not_found",
                "Not found: x",
            ),
            (
                TerminalError::InternalError("oops".to_string()),
                "internal_error",
                "Internal error: oops",
            ),
            (
                TerminalError::InvalidParams("bad".to_string()),
                "invalid_params",
                "Invalid params: bad",
            ),
        ];
        for (err, code, message) in cases {
            let value: serde_json::Value =
                serde_json::from_str(&serde_json::to_string(&err).expect("serialize"))
                    .expect("valid JSON object");
            assert_eq!(value["code"], code, "wrong code for {err:?}: {value}");
            assert_eq!(
                value["message"], message,
                "wrong message for {err:?}: {value}"
            );
            assert!(
                value["details"].is_null(),
                "details must be null, got {value}"
            );
            assert!(
                !value["message"]
                    .as_str()
                    .expect("message is a string")
                    .contains("[thub-code:"),
                "message must not contain the machine marker, got {value}"
            );
        }
    }

    /// `TerminalError::code()` routes the constructor-tagged agent markers to
    /// their [`IpcErrorCode`] and falls back to the generic category when a
    /// message carries no marker.
    #[test]
    fn code_routes_marker_variants_and_falls_back() {
        assert_eq!(
            TerminalError::agent_outdated("v").code(),
            IpcErrorCode::AgentOutdated
        );
        assert_eq!(
            TerminalError::already_connected("a").code(),
            IpcErrorCode::AlreadyConnected
        );
        // A plain (uncoded) RemoteError/ConnectionFailed falls back to its
        // generic category rather than mis-reading a marker.
        assert_eq!(
            TerminalError::RemoteError("plain".to_string()).code(),
            IpcErrorCode::RemoteError
        );
        assert_eq!(
            TerminalError::ConnectionFailed("plain".to_string()).code(),
            IpcErrorCode::ConnectionFailed
        );
    }

    /// A core `ConnectionFailed` maps to a coded `unreachable` on both connect
    /// chokepoints, and the rendered string still contains the "Connection
    /// failed" text the frontend substring fallback matches.
    #[test]
    fn connection_failed_maps_to_coded_unreachable() {
        for terminal_err in [
            TerminalError::from_session_spawn(SessionError::ConnectionFailed("timed out".into())),
            TerminalError::from_session_ssh(SessionError::ConnectionFailed("timed out".into())),
        ] {
            let rendered = terminal_err.to_string();
            assert!(
                rendered.contains(&format!("[thub-code:{}]", codes::UNREACHABLE)),
                "unreachable IPC string must carry the marker, got {rendered:?}"
            );
            assert!(
                rendered.contains("Connection failed"),
                "the logged text keeps the variant prefix, got {rendered:?}"
            );
            // The user-facing envelope message drops it (#5183).
            let json = serde_json::to_value(&terminal_err).expect("serialize");
            assert_eq!(json["code"], "unreachable");
            assert_eq!(json["message"], "timed out");
        }
    }

    /// #2840: an agent-transport close carries its own stable envelope code,
    /// distinct from an agent-reported (`remote_error`) failure, while the human
    /// text renders exactly like a `RemoteError` (no marker, no rewording).
    #[test]
    fn agent_transport_closed_serializes_its_own_code_with_unchanged_text() {
        let closed = TerminalError::agent_transport_closed("Agent connection lost");
        assert_eq!(closed.code(), IpcErrorCode::AgentTransportClosed);
        assert_eq!(
            closed.to_string(),
            "Remote agent error: Agent connection lost"
        );
        let value = serde_json::to_value(&closed).expect("serialize");
        assert_eq!(value["code"], "agent_transport_closed");
        assert_eq!(
            value["message"],
            "Remote agent error: Agent connection lost"
        );
        assert!(value["details"].is_null());

        // The same text as an agent-reported failure keeps the generic code: the
        // two are told apart by variant, never by message text.
        let reported = TerminalError::RemoteError("Agent connection lost".to_string());
        assert_eq!(
            serde_json::to_value(&reported).expect("serialize")["code"],
            "remote_error"
        );
    }

    /// #3959: an agent request that timed out waiting for a reply carries its
    /// own stable envelope code, distinct from both an agent-reported failure
    /// (`remote_error`) and a transport close, while the human text keeps the
    /// same `Remote agent error: …` rendering as before.
    #[test]
    fn agent_timeout_serializes_its_own_code_with_unchanged_text() {
        let limit = std::time::Duration::from_secs(60);
        let timed_out = TerminalError::agent_timeout(limit);
        assert_eq!(timed_out.code(), IpcErrorCode::AgentTimeout);
        assert_eq!(
            timed_out.to_string(),
            "Remote agent error: Agent request timed out after 60s"
        );
        let value = serde_json::to_value(&timed_out).expect("serialize");
        assert_eq!(value["code"], "agent_timeout");
        assert_eq!(
            value["message"],
            "Remote agent error: Agent request timed out after 60s"
        );
        assert!(value["details"].is_null());

        // Not the SSH-operation `timeout` category: the retry helpers that gate
        // on `is_timeout()` (agent deploy / remote exec) must not change.
        assert!(!timed_out.is_timeout());
        assert_ne!(timed_out.code(), IpcErrorCode::Timeout);

        // The three agent-request failure kinds all carry distinct codes.
        let reported = TerminalError::RemoteError("x".to_string()).code();
        let closed = TerminalError::agent_transport_closed("x").code();
        assert_ne!(timed_out.code(), reported);
        assert_ne!(timed_out.code(), closed);
        assert_ne!(reported, closed);
    }

    /// An SSH sign-in failure with its cause stays `auth_failed` and carries
    /// the cause in `details`, whether the desktop signed in or an agent did
    /// and relayed the message (#8841, #8842).
    #[test]
    fn an_ssh_auth_failure_carries_its_cause_in_details() {
        use termihub_core::errors::SshAuthFailureReason;
        let failure = SshAuthFailure {
            reason: SshAuthFailureReason::MethodNotOffered,
            accepted_methods: vec!["publickey".to_string(), "keyboard-interactive".to_string()],
        };
        for err in [
            TerminalError::from_session_ssh(SessionError::SshAuthFailed(failure.clone())),
            TerminalError::from_session_spawn(SessionError::SshAuthFailed(failure.clone())),
            // An agent-hosted session: the agent relays the message.
            TerminalError::AuthFailed(failure.message()),
        ] {
            assert_eq!(err.code(), IpcErrorCode::AuthFailed);
            assert_eq!(err.ssh_auth_failure(), Some(failure.clone()));
            let value = serde_json::to_value(&err).expect("serialize");
            assert_eq!(value["code"], "auth_failed");
            assert_eq!(
                value["details"]["authFailure"]["reason"],
                "methodNotOffered"
            );
            assert_eq!(
                value["details"]["authFailure"]["acceptedMethods"],
                serde_json::json!(["publickey", "keyboard-interactive"])
            );
        }
        // A wrong passphrase is told apart from a refused key.
        let wrong = TerminalError::from_session_spawn(SessionError::SshAuthFailed(
            SshAuthFailure::passphrase_wrong(),
        ));
        let value = serde_json::to_value(&wrong).expect("serialize");
        assert_eq!(value["details"]["authFailure"]["reason"], "passphraseWrong");
        // A plain rejection has no details, as before.
        let plain = TerminalError::from_session_spawn(SessionError::AuthFailed);
        assert_eq!(plain.ssh_auth_failure(), None);
        assert!(serde_json::to_value(&plain).expect("serialize")["details"].is_null());
    }

    /// A host key revoked in known_hosts carries the refused key in the
    /// envelope's `details`, whether the desktop or an agent refused it; the
    /// message stays the backend's sentence (#7859).
    #[test]
    fn a_revoked_host_key_carries_its_refused_key_in_details() {
        use termihub_core::errors::ConnectFailureKind;
        let key = RefusedHostKey {
            key_type: "ssh-ed25519".to_string(),
            fingerprint: "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s".to_string(),
        };
        let revoked = SessionError::classified(
            ConnectFailureKind::HostKeyRevoked,
            key.revoked_message("h:22"),
        );
        for err in [
            TerminalError::from_session_ssh(revoked),
            TerminalError::from_session_spawn(SessionError::classified(
                ConnectFailureKind::HostKeyRevoked,
                key.revoked_message("h:22"),
            )),
        ] {
            assert_eq!(err.refused_host_key(), Some(key.clone()));
            let value = serde_json::to_value(&err).expect("serialize");
            assert_eq!(value["code"], "host_key_revoked");
            assert_eq!(value["details"]["refusedHostKey"]["keyType"], "ssh-ed25519");
            assert_eq!(
                value["details"]["refusedHostKey"]["fingerprint"],
                key.fingerprint.as_str()
            );
            assert!(value["message"]
                .as_str()
                .expect("message")
                .starts_with("The host key of h:22 is marked as revoked"));
        }
        // An older agent's message without the key: no details.
        let bare = TerminalError::from_session_ssh(SessionError::classified(
            ConnectFailureKind::HostKeyRevoked,
            "The host key of h:22 is marked as revoked in known_hosts",
        ));
        assert_eq!(bare.refused_host_key(), None);
        assert!(serde_json::to_value(&bare).expect("serialize")["details"].is_null());
        // Another failure never carries one, even with the words in it.
        let other = TerminalError::SshError(key.revoked_message("h:22"));
        assert_eq!(other.refused_host_key(), None);
    }
}
