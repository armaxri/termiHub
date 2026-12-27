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
/// (`app/src-tauri/src/utils/errors.rs`, which parses it back into an
/// `IpcErrorCode`) and the agent (which tags relayed connect failures with it).
pub const CODE_MARKER_OPEN: &str = "[thub-code:";

/// Prefix `message` with the `[thub-code:<code>] ` machine marker.
///
/// The desktop and the frontend strip the marker before display, so it never
/// reaches user-visible text; it only carries the stable code.
pub fn with_code(code: &str, message: impl std::fmt::Display) -> String {
    format!("{CODE_MARKER_OPEN}{code}] {message}")
}

/// The host key a connect refused because `known_hosts` marks it `@revoked`
/// (#7859): its type and SHA-256 fingerprint, so the failure screen can show
/// which key was refused and the user can hand it to the server's
/// administrator.
///
/// It travels inside the [`ConnectFailureKind::HostKeyRevoked`] failure's
/// message, written by [`revoked_message`](Self::revoked_message) and read back
/// by [`from_message`](Self::from_message), so it crosses every text-only
/// boundary that message already crosses (the agent JSON-RPC relay, the
/// desktop's `TerminalError`) unchanged. The desktop lifts it into the IPC
/// envelope's `details` as `{ refusedHostKey: … }`.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct RefusedHostKey {
    /// The key's algorithm name, e.g. `ssh-ed25519`.
    pub key_type: String,
    /// The key's SHA-256 fingerprint, e.g. `SHA256:…`.
    pub fingerprint: String,
}

impl RefusedHostKey {
    /// The words that introduce the key at the end of the message.
    const LEAD: &'static str = ". Refused key: ";

    /// The message of a connect refused because the host key of `at` is
    /// revoked: the reason, then the refused key. The single format
    /// [`from_message`](Self::from_message) reads.
    pub fn revoked_message(&self, at: &str) -> String {
        format!(
            "The host key of {at} is marked as revoked in known_hosts, so the connection \
             was refused{}{} {}",
            Self::LEAD,
            self.key_type,
            self.fingerprint
        )
    }

    /// The refused key named at the end of `message`, as
    /// [`revoked_message`](Self::revoked_message) writes it; `None` for any
    /// other text, such as an older agent's message without the key.
    pub fn from_message(message: &str) -> Option<Self> {
        let start = message.rfind(Self::LEAD)? + Self::LEAD.len();
        let (key_type, fingerprint) = message[start..].trim_end().split_once(' ')?;
        let token = |s: &str| !s.is_empty() && !s.contains(char::is_whitespace);
        (token(key_type) && token(fingerprint) && fingerprint.starts_with("SHA256:")).then(|| {
            Self {
                key_type: key_type.to_string(),
                fingerprint: fingerprint.to_string(),
            }
        })
    }
}

/// Why an SSH sign-in failed (#8841, #8842), so the frontend offers the fix
/// that matches the cause instead of guessing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum SshAuthFailureReason {
    /// The passphrase does not decrypt the private key. Nothing was sent to
    /// the server; re-entering the passphrase is the fix.
    PassphraseWrong,
    /// The key was offered and the server did not accept it, so re-entering
    /// its passphrase can never help: the server must list the key, or the
    /// connection must use another one.
    KeyRefused,
    /// The server does not accept the connection's sign-in method at all
    /// (OpenSSH's `Permission denied (publickey)`); no secret for that method
    /// can work. [`SshAuthFailure::accepted_methods`] lists what it accepts.
    MethodNotOffered,
}

/// The detail of an SSH sign-in failure (#8841, #8842): why it failed, and
/// the methods the server said it accepts in its last `USERAUTH_FAILURE`.
///
/// It never holds secret material. Like [`RefusedHostKey`] it travels inside
/// the failure's message, written by [`message`](Self::message) and read back
/// by [`from_message`](Self::from_message), so it crosses every text-only
/// boundary the message already crosses (the agent relay, the desktop's
/// `TerminalError`). The desktop lifts it into the IPC envelope's `details` as
/// `{ authFailure: … }`.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct SshAuthFailure {
    /// Why the sign-in failed.
    pub reason: SshAuthFailureReason,
    /// The methods the server accepts, by their SSH names (`publickey`,
    /// `password`, `keyboard-interactive`, `hostbased`), in its order. Empty
    /// for a passphrase that did not decrypt the key: the server was not asked.
    pub accepted_methods: Vec<String>,
}

impl SshAuthFailure {
    /// The fixed opening of every message [`message`](Self::message) writes.
    const PREFIX: &'static str = "Authentication failed: ";
    /// The sentence for [`SshAuthFailureReason::PassphraseWrong`].
    const PASSPHRASE_WRONG: &'static str = "the passphrase does not unlock the private key";
    /// The sentence for [`SshAuthFailureReason::KeyRefused`].
    const KEY_REFUSED: &'static str = "the server did not accept the key";
    /// The sentence for [`SshAuthFailureReason::MethodNotOffered`].
    const METHOD_NOT_OFFERED: &'static str = "the server does not accept this sign-in method";
    /// The words that introduce the accepted methods.
    const ACCEPTS: &'static str = ". It accepts: ";

    /// A passphrase that does not decrypt the key.
    pub fn passphrase_wrong() -> Self {
        Self {
            reason: SshAuthFailureReason::PassphraseWrong,
            accepted_methods: Vec::new(),
        }
    }

    /// The failure's message: the reason, then the accepted methods. The
    /// single format [`from_message`](Self::from_message) reads.
    pub fn message(&self) -> String {
        let reason = match self.reason {
            SshAuthFailureReason::PassphraseWrong => Self::PASSPHRASE_WRONG,
            SshAuthFailureReason::KeyRefused => Self::KEY_REFUSED,
            SshAuthFailureReason::MethodNotOffered => Self::METHOD_NOT_OFFERED,
        };
        if self.accepted_methods.is_empty() {
            format!("{}{reason}", Self::PREFIX)
        } else {
            format!(
                "{}{reason}{}{}",
                Self::PREFIX,
                Self::ACCEPTS,
                self.accepted_methods.join(", ")
            )
        }
    }

    /// The failure [`message`](Self::message) wrote into `message`; `None` for
    /// any other text, such as a plain "Authentication failed" from an older
    /// agent.
    pub fn from_message(message: &str) -> Option<Self> {
        let rest = &message[message.find(Self::PREFIX)? + Self::PREFIX.len()..];
        let rest = rest.trim_end();
        let (reason_text, methods) = match rest.split_once(Self::ACCEPTS) {
            Some((reason, methods)) => (reason, Some(methods)),
            None => (rest, None),
        };
        let reason = match reason_text {
            Self::PASSPHRASE_WRONG => SshAuthFailureReason::PassphraseWrong,
            Self::KEY_REFUSED => SshAuthFailureReason::KeyRefused,
            Self::METHOD_NOT_OFFERED => SshAuthFailureReason::MethodNotOffered,
            _ => return None,
        };
        let token = |s: &str| {
            !s.is_empty()
                && s.chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        };
        let accepted_methods = match methods {
            Some(list) => {
                let names: Vec<String> = list.split(", ").map(str::to_string).collect();
                if !names.iter().all(|name| token(name)) {
                    return None;
                }
                names
            }
            None => Vec::new(),
        };
        Some(Self {
            reason,
            accepted_methods,
        })
    }
}

/// The jump host of a `ProxyJump` chain a connect failed at (#8889), so the
/// editor names that hop and points at its fields instead of the target's.
///
/// Like [`SshAuthFailure`] it travels inside the failure's message — the
/// `Jump host hop N (host:port)` label [`label`](Self::label) writes, read back
/// by [`from_message`](Self::from_message) — so it crosses every text-only
/// boundary the message already crosses (the agent relay, the desktop's
/// `TerminalError`). The desktop lifts it into the IPC envelope's `details` as
/// `{ jumpHost: … }`. The failure's kind stays the envelope `code`.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct JumpHostFailure {
    /// The hop's zero-based position in the chain, outermost first.
    pub hop: u32,
    /// The hop's host.
    pub host: String,
    /// The hop's port.
    pub port: u16,
    /// The hop rejected the sign-in. Its failure is never an `auth_failed`
    /// code — that would discard the target's saved credential — so this says
    /// it instead.
    pub auth_rejected: bool,
}

impl JumpHostFailure {
    /// The fixed opening of every hop label in a chain error.
    const LEAD: &'static str = "Jump host hop ";
    /// How a rejected sign-in renders ([`SessionError::AuthFailed`] and
    /// [`SessionError::SshAuthFailed`] both start with it).
    const AUTH_REJECTED: &'static str = "Authentication failed";

    /// The short hop label, `hop N (host:port)` with `N` one-based, used in
    /// chain errors after `Jump host ` so the user sees which hop failed.
    pub fn hop_label(hop: usize, host: &str, port: u16) -> String {
        format!("hop {} ({host}:{port})", hop + 1)
    }

    /// The opening of a hop failure's message, `Jump host hop N (host:port)`:
    /// the single format [`from_message`](Self::from_message) reads.
    pub fn label(hop: usize, host: &str, port: u16) -> String {
        format!("Jump host {}", Self::hop_label(hop, host, port))
    }

    /// The hop a failure's `message` names, as [`label`](Self::label) writes
    /// it; `None` for any other text, such as a failure at the target.
    pub fn from_message(message: &str) -> Option<Self> {
        let rest = &message[message.find(Self::LEAD)? + Self::LEAD.len()..];
        let (num, rest) = rest.split_once(" (")?;
        let num: u32 = num.parse().ok()?;
        let hop = num.checked_sub(1)?;
        let (address, rest) = rest.split_once(')')?;
        let (host, port) = address.rsplit_once(':')?;
        let port: u16 = port.parse().ok()?;
        if host.is_empty() {
            return None;
        }
        let auth_rejected = rest
            .strip_prefix(": ")
            .is_some_and(|cause| cause.starts_with(Self::AUTH_REJECTED));
        Some(Self {
            hop,
            host: host.to_string(),
            port,
            auth_rejected,
        })
    }
}

/// Typed, locale-independent category of a connect/spawn failure.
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
    /// prompts. An attended connect carries it only when the user rejected the
    /// SSH host key or the RDP server certificate in the trust prompt (#5185,
    /// #6590).
    HostKeyUntrusted,
    /// The server's host key is marked `@revoked` in `known_hosts` (#7754,
    /// #7818). Refused outright: no prompt was shown, and neither a retry nor
    /// an interactive connect can change it. Distinct from
    /// [`HostKeyUntrusted`](Self::HostKeyUntrusted), whose remedy is to review
    /// the key again.
    HostKeyRevoked,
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
    /// The SSH private key the connection names cannot be used (#6589): the
    /// file is unreadable, it is not a private key, or its format or
    /// encryption cipher is not supported. Distinct from
    /// [`AuthFailed`](Self::AuthFailed) (a wrong passphrase): re-entering a
    /// secret cannot fix it; the key path or the key file must change.
    KeyUnusable,
    /// The SSH private key file the connection names does not exist, or, for
    /// a blank key path, none of the default identity files does (#7900).
    /// Distinct from [`KeyUnusable`](Self::KeyUnusable): no re-encryption can
    /// help; the fix is to pick the right key path.
    KeyMissing,
    /// The SSH handshake found no key-exchange, cipher, MAC or host-key
    /// algorithm both sides support (#6589) — typically an old or locked-down
    /// server or network device.
    NoCommonAlgorithm,
    /// The SOCKS or HTTP proxy the connection goes through refused the
    /// tunnel, rejected its credentials, or broke off its handshake (#6589).
    ProxyFailed,
    /// Sign-in succeeded, but the server refused the session channel, the
    /// terminal (PTY) or the shell (#6589) — e.g. a `ForceCommand`, a
    /// restricted account or a session limit.
    ShellRefused,
    /// The TLS handshake with the server failed (#6590): the server's
    /// certificate is not accepted by the CA the connection names, its name
    /// does not match, or the two sides could not agree on TLS. The fix is
    /// usually in the connection's TLS / security settings.
    TlsFailed,
    /// termiHub's own helper program for the connection is missing or does not
    /// pass its integrity check (#6590) — e.g. the RDP helper of an installed
    /// app. Nothing about the connection is wrong and a retry cannot help;
    /// reinstalling termiHub does.
    HelperUnavailable,
    /// The server only offers security (sign-in / encryption) types this client
    /// does not support (#6590) — e.g. a VNC server without VNC password
    /// authentication or a usable VeNCrypt sub-type.
    SecurityUnsupported,
    /// A new-container connect could not get its image (#8754): the registry
    /// has no such image or tag, it refused access (a private registry
    /// without `docker login`), or the pull failed for another reason that
    /// is not the network. The fix is usually the connection's image name.
    ImageUnavailable,
    /// The user a shell is set to run as does not exist in its target
    /// (#9507): a WSL distribution or a container has no such user. The fix
    /// is the connection's User setting, or leaving it blank for the default
    /// user.
    UserNotFound,
}

impl ConnectFailureKind {
    /// Every kind, for consumers that map a wire slug back to its kind.
    pub const ALL: [Self; 24] = [
        Self::Timeout,
        Self::AgentAuthFailed,
        Self::NotFound,
        Self::PermissionDenied,
        Self::Busy,
        Self::AuthFailed,
        Self::HostKeyUntrusted,
        Self::HostKeyRevoked,
        Self::InteractionRequired,
        Self::Refused,
        Self::Unreachable,
        Self::Dns,
        Self::NotRunning,
        Self::RuntimeUnavailable,
        Self::KeyUnusable,
        Self::KeyMissing,
        Self::NoCommonAlgorithm,
        Self::ProxyFailed,
        Self::ShellRefused,
        Self::TlsFailed,
        Self::HelperUnavailable,
        Self::SecurityUnsupported,
        Self::ImageUnavailable,
        Self::UserNotFound,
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
            Self::HostKeyRevoked => "host_key_revoked",
            Self::InteractionRequired => "interaction_required",
            Self::Refused => "refused",
            Self::Unreachable => "unreachable",
            Self::Dns => "dns",
            Self::NotRunning => "not_running",
            Self::RuntimeUnavailable => "runtime_unavailable",
            Self::KeyUnusable => "key_unusable",
            Self::KeyMissing => "key_missing",
            Self::NoCommonAlgorithm => "no_common_algorithm",
            Self::ProxyFailed => "proxy_failed",
            Self::ShellRefused => "shell_refused",
            Self::TlsFailed => "tls_failed",
            Self::HelperUnavailable => "helper_unavailable",
            Self::SecurityUnsupported => "security_unsupported",
            Self::ImageUnavailable => "image_unavailable",
            Self::UserNotFound => "user_not_found",
        }
    }

    /// The kind named by a wire slug (the inverse of [`code`](Self::code)), or
    /// `None` for a slug this build does not know — e.g. a kind added by a
    /// newer peer, which the consumer then treats as unclassified.
    pub fn from_code(code: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.code() == code)
    }

    /// Whether this failure waits on a decision only the user can make (#6756):
    /// a host key or server certificate they rejected or that is not trusted
    /// ([`HostKeyUntrusted`](Self::HostKeyUntrusted)), or a server asking for
    /// input nobody typed ([`InteractionRequired`](Self::InteractionRequired)).
    ///
    /// Such a failure is never retried automatically: a re-dial would meet the
    /// same decision, so an auto-reconnect loop stops and the session rests on
    /// the screen that lets the user decide again (Review key / Review
    /// certificate).
    pub const fn awaits_user_decision(self) -> bool {
        matches!(self, Self::HostKeyUntrusted | Self::InteractionRequired)
    }

    /// Whether an automatic re-dial must stop on this failure (#7818): one
    /// that [awaits the user](Self::awaits_user_decision), or a host key
    /// revoked in `known_hosts`, which every re-dial would meet again.
    pub const fn ends_auto_reconnect(self) -> bool {
        self.awaits_user_decision() || matches!(self, Self::HostKeyRevoked)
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
    /// away from silently misclassifying.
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
    /// or rewording away from silently misclassifying.
    #[error("Authentication failed")]
    AuthFailed,

    /// An SSH sign-in failure whose cause is known (#8841, #8842): a
    /// passphrase that does not decrypt the key, a key the server refused, or
    /// a sign-in method the server does not accept.
    ///
    /// It is a credential failure exactly like [`AuthFailed`](Self::AuthFailed)
    /// — consumers test both with [`is_auth_failed`](SessionError::is_auth_failed)
    /// — and adds the detail, which its message carries (see
    /// [`SshAuthFailure::message`]).
    #[error("{}", .0.message())]
    SshAuthFailed(SshAuthFailure),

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

    /// A connect/spawn failure carrying a typed [`ConnectFailureKind`].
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
    /// A write refused because the session's input queue is full (#7294):
    /// the host is not taking input as fast as it is sent. Nothing was sent,
    /// so the write may be retried; see
    /// [`is_input_queue_full`](Self::is_input_queue_full).
    #[must_use]
    pub fn input_queue_full() -> Self {
        Self::Io(std::io::Error::new(
            std::io::ErrorKind::WouldBlock,
            "input queue full: the host is not taking input as fast as it is sent",
        ))
    }

    /// Whether this is [`input_queue_full`](Self::input_queue_full).
    #[must_use]
    pub fn is_input_queue_full(&self) -> bool {
        matches!(self, Self::Io(e) if e.kind() == std::io::ErrorKind::WouldBlock)
    }

    /// Shorthand for a [`SessionError::Classified`] failure.
    pub fn classified(kind: ConnectFailureKind, message: impl Into<String>) -> Self {
        Self::Classified {
            kind,
            message: message.into(),
        }
    }

    /// Whether the remote rejected the credentials: a plain
    /// [`AuthFailed`](Self::AuthFailed) or an
    /// [`SshAuthFailed`](Self::SshAuthFailed) with its cause. The one test every
    /// consumer uses, so a detailed SSH failure is never mistaken for a
    /// transport error.
    #[must_use]
    pub fn is_auth_failed(&self) -> bool {
        matches!(self, Self::AuthFailed | Self::SshAuthFailed(_))
    }

    /// The auth failure a relayed `auth_failed` message describes (#8842):
    /// an [`SshAuthFailed`](Self::SshAuthFailed) when the message carries a
    /// [`SshAuthFailure`], else the plain [`AuthFailed`](Self::AuthFailed).
    #[must_use]
    pub fn auth_failed_from_message(message: &str) -> Self {
        SshAuthFailure::from_message(message).map_or(Self::AuthFailed, Self::SshAuthFailed)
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
    /// allowed for a single read. Defense-in-depth against OOM: the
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

/// Why a file operation failed, as one stable category per cause (#6592).
///
/// [`FileError::kind`] derives it from any backend's [`FileError`] — SFTP,
/// FTP, Docker, WSL, local or an agent-hosted session — so the desktop can
/// give the failure a typed IPC code and the file browser can offer the
/// matching next step (Refresh for a vanished file, the conflict prompt for a
/// name that is taken) without reading message text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileErrorKind {
    /// The file or folder does not exist (any more).
    NotFound,
    /// The account lacks the permission for the operation.
    PermissionDenied,
    /// The target name is already taken.
    AlreadyExists,
    /// A file was expected but the path is a folder.
    IsDirectory,
    /// The file is larger than a single read may load.
    TooLarge,
    /// The target filesystem is full or the account's quota is used up.
    DiskFull,
    /// The connection carrying the operation was lost or is not open.
    ConnectionLost,
    /// The operation did not complete in time.
    Timeout,
    /// The connection type cannot do this operation at all.
    NotSupported,
    /// Any other failure; the message says what happened.
    Failed,
}

impl FileErrorKind {
    /// Every kind, for consumers that map each one to their own code.
    pub const ALL: [Self; 10] = [
        Self::NotFound,
        Self::PermissionDenied,
        Self::AlreadyExists,
        Self::IsDirectory,
        Self::TooLarge,
        Self::DiskFull,
        Self::ConnectionLost,
        Self::Timeout,
        Self::NotSupported,
        Self::Failed,
    ];

    /// The kind of a low-level I/O error, by its [`std::io::ErrorKind`].
    pub fn from_io(kind: std::io::ErrorKind) -> Self {
        use std::io::ErrorKind as K;
        match kind {
            K::NotFound => Self::NotFound,
            K::PermissionDenied => Self::PermissionDenied,
            K::AlreadyExists => Self::AlreadyExists,
            K::IsADirectory => Self::IsDirectory,
            K::StorageFull | K::QuotaExceeded => Self::DiskFull,
            K::BrokenPipe
            | K::ConnectionReset
            | K::ConnectionAborted
            | K::NotConnected
            | K::UnexpectedEof => Self::ConnectionLost,
            K::TimedOut => Self::Timeout,
            K::Unsupported => Self::NotSupported,
            K::FileTooLarge => Self::TooLarge,
            _ => Self::Failed,
        }
    }

    /// A representative [`std::io::ErrorKind`] for this kind — the inverse of
    /// [`from_io`](Self::from_io) — so a kind that crossed a wire as its slug
    /// is rebuilt as an I/O error that classifies the same way again (#6611).
    pub const fn io_kind(self) -> std::io::ErrorKind {
        use std::io::ErrorKind as K;
        match self {
            Self::NotFound => K::NotFound,
            Self::PermissionDenied => K::PermissionDenied,
            Self::AlreadyExists => K::AlreadyExists,
            Self::IsDirectory => K::IsADirectory,
            Self::TooLarge => K::FileTooLarge,
            Self::DiskFull => K::StorageFull,
            Self::ConnectionLost => K::ConnectionAborted,
            Self::Timeout => K::TimedOut,
            Self::NotSupported => K::Unsupported,
            Self::Failed => K::Other,
        }
    }

    /// The stable machine slug for this kind, as an agent carries it in the
    /// `data.file_failure` of a file error and the daemon socket in a
    /// `WireFileError::Io`'s `io_kind` (#6611). Never rename one: an older
    /// peer reads an unknown slug as [`Failed`](Self::Failed).
    pub const fn code(self) -> &'static str {
        match self {
            Self::NotFound => "not_found",
            Self::PermissionDenied => "permission_denied",
            Self::AlreadyExists => "already_exists",
            Self::IsDirectory => "is_directory",
            Self::TooLarge => "too_large",
            Self::DiskFull => "disk_full",
            Self::ConnectionLost => "connection_lost",
            Self::Timeout => "timeout",
            Self::NotSupported => "not_supported",
            Self::Failed => "failed",
        }
    }

    /// The kind named by a wire slug (the inverse of [`code`](Self::code)), or
    /// `None` for a slug this build does not know — one a newer peer added.
    pub fn from_code(code: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.code() == code)
    }
}

/// The `Display` prefixes of the [`FileError`] variants that only say "it
/// failed" (`Operation failed:`, `I/O error:`). [`FileError::detail`] drops
/// them; the descriptive ones (`File not found:`, `Permission denied:`) stay.
const FILE_ERROR_NOISE_PREFIXES: [&str; 2] = ["Operation failed: ", "I/O error: "];

impl FileError {
    /// The category of this failure (#6592). Typed variants map one to one;
    /// an [`Io`](Self::Io) error goes by its [`std::io::ErrorKind`]; an
    /// [`OperationFailed`](Self::OperationFailed) message is
    /// [`FileErrorKind::Failed`] — backends that can tell more build the typed
    /// variant (or an `Io` of the right kind) at the source.
    pub fn kind(&self) -> FileErrorKind {
        match self {
            Self::NotFound(_) => FileErrorKind::NotFound,
            Self::PermissionDenied(_) => FileErrorKind::PermissionDenied,
            Self::AlreadyExists(_) => FileErrorKind::AlreadyExists,
            Self::OperationFailed(_) => FileErrorKind::Failed,
            Self::TooLarge { .. } => FileErrorKind::TooLarge,
            Self::NotSupported => FileErrorKind::NotSupported,
            Self::Io(e) => FileErrorKind::from_io(e.kind()),
        }
    }

    /// What failed, in the backend's own words, without the generic
    /// `Operation failed:` / `I/O error:` prefixes (#6592). The descriptive
    /// prefixes (`File not found: …`, `Permission denied: …`) are kept: they
    /// are the plain description.
    pub fn detail(&self) -> String {
        let text = self.to_string();
        FILE_ERROR_NOISE_PREFIXES
            .iter()
            .find_map(|prefix| text.strip_prefix(prefix))
            .map(str::to_string)
            .unwrap_or(text)
    }

    /// The connection carrying a file operation was lost or is not open
    /// (#6592): an [`Io`](Self::Io) error of kind
    /// [`ConnectionAborted`](std::io::ErrorKind::ConnectionAborted).
    pub fn connection_lost(message: impl Into<String>) -> Self {
        Self::Io(std::io::Error::new(
            std::io::ErrorKind::ConnectionAborted,
            message.into(),
        ))
    }

    /// A file operation that did not complete in time (#6592).
    pub fn timed_out(message: impl Into<String>) -> Self {
        Self::Io(std::io::Error::new(
            std::io::ErrorKind::TimedOut,
            message.into(),
        ))
    }

    /// A failure of `kind` carrying `message`, as rebuilt from a peer that
    /// sent only the kind and the text (#6611): the typed variants where one
    /// exists, otherwise an [`Io`](Self::Io) error whose
    /// [`std::io::ErrorKind`] classifies back to `kind`. A too-large read
    /// becomes an I/O error of kind
    /// [`FileTooLarge`](std::io::ErrorKind::FileTooLarge) because its sizes
    /// are not on the wire; the message still names them.
    pub fn from_kind(kind: FileErrorKind, message: impl Into<String>) -> Self {
        let message = message.into();
        match kind {
            FileErrorKind::NotFound => Self::NotFound(message),
            FileErrorKind::PermissionDenied => Self::PermissionDenied(message),
            FileErrorKind::AlreadyExists => Self::AlreadyExists(message),
            FileErrorKind::NotSupported => Self::NotSupported,
            FileErrorKind::Failed => Self::OperationFailed(message),
            other => Self::Io(std::io::Error::new(other.io_kind(), message)),
        }
    }

    /// The target filesystem is full (#6592).
    pub fn disk_full(message: impl Into<String>) -> Self {
        Self::Io(std::io::Error::new(
            std::io::ErrorKind::StorageFull,
            message.into(),
        ))
    }

    /// An I/O error of `kind` on `path`, keeping both the path and the OS
    /// description in the message (#6592). Not found and permission denied
    /// become their typed variants, carrying the path as before.
    pub fn from_io_at(e: std::io::Error, path: &str) -> Self {
        match e.kind() {
            std::io::ErrorKind::NotFound => Self::NotFound(path.to_string()),
            std::io::ErrorKind::PermissionDenied => Self::PermissionDenied(path.to_string()),
            std::io::ErrorKind::AlreadyExists => Self::AlreadyExists(path.to_string()),
            kind => Self::Io(std::io::Error::new(kind, format!("{path}: {e}"))),
        }
    }

    /// Classify the error text a shell command printed (`rm`, `mv`, `mkdir`
    /// run through `docker exec` or `wsl.exe`) or a server reply (#6592).
    /// Only that text is available there, so the common POSIX wordings are
    /// matched; anything else is an [`OperationFailed`](Self::OperationFailed)
    /// carrying the text unchanged.
    pub fn from_command_output(text: &str) -> Self {
        let message = text.trim().to_string();
        let lower = message.to_lowercase();
        let has = |needle: &str| lower.contains(needle);
        if has("no such file") || has("not found") {
            Self::NotFound(message)
        } else if has("permission denied") || has("operation not permitted") {
            Self::PermissionDenied(message)
        } else if has("file exists") || has("already exists") {
            Self::AlreadyExists(message)
        } else if has("no space left") || has("disk quota exceeded") {
            Self::disk_full(message)
        } else if has("is a directory") {
            Self::Io(std::io::Error::new(
                std::io::ErrorKind::IsADirectory,
                message,
            ))
        } else {
            Self::OperationFailed(message)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The hop label reads back as its zero-based hop (#8889), behind the
    /// machine marker too, with a rejected sign-in flagged.
    #[test]
    fn jump_host_failure_reads_the_hop_label_back() {
        let message = format!(
            "{}: Authentication failed",
            JumpHostFailure::label(1, "bastion", 2200)
        );
        assert_eq!(
            message,
            "Jump host hop 2 (bastion:2200): Authentication failed"
        );
        let tagged = with_code("refused", &message);
        assert_eq!(
            JumpHostFailure::from_message(&tagged),
            Some(JumpHostFailure {
                hop: 1,
                host: "bastion".to_string(),
                port: 2200,
                auth_rejected: true,
            })
        );
        let timeout = JumpHostFailure::from_message("Jump host hop 1 (::1:22) timed out after 2s")
            .expect("an IPv6 hop");
        assert_eq!((timeout.hop, timeout.host.as_str()), (0, "::1"));
        assert!(!timeout.auth_rejected);
    }

    /// A failure at the target, or any other text, names no hop.
    #[test]
    fn jump_host_failure_ignores_other_text() {
        for text in [
            "Jump host target db:22 channel failed: x",
            "Connection refused",
            "Jump host hop 0 (b:22): x",
            "Jump host hop 1 (b:port): x",
        ] {
            assert_eq!(JumpHostFailure::from_message(text), None, "{text}");
        }
    }

    fn ssh_failure(reason: SshAuthFailureReason, methods: &[&str]) -> SshAuthFailure {
        SshAuthFailure {
            reason,
            accepted_methods: methods.iter().map(|m| (*m).to_string()).collect(),
        }
    }

    /// The cause of an SSH auth failure survives its own message (#8841,
    /// #8842), so it crosses the agent relay and the desktop's string error.
    #[test]
    fn ssh_auth_failure_round_trips_through_its_message() {
        use SshAuthFailureReason::{KeyRefused, MethodNotOffered, PassphraseWrong};
        for failure in [
            SshAuthFailure::passphrase_wrong(),
            ssh_failure(KeyRefused, &["publickey", "keyboard-interactive"]),
            ssh_failure(MethodNotOffered, &["publickey"]),
            ssh_failure(MethodNotOffered, &["password", "gssapi-with-mic"]),
            ssh_failure(PassphraseWrong, &[]),
        ] {
            let message = failure.message();
            assert_eq!(
                SshAuthFailure::from_message(&message),
                Some(failure.clone())
            );
            // A relayed message may sit behind a prefix and a code marker.
            let relayed = format!("[thub-code:auth_failed] SSH error: {message}");
            assert_eq!(
                SshAuthFailure::from_message(&relayed),
                Some(failure.clone())
            );
            let err = SessionError::SshAuthFailed(failure.clone());
            assert!(err.is_auth_failed());
            assert_eq!(err.to_string(), message);
            assert!(matches!(
                SessionError::auth_failed_from_message(&message),
                SessionError::SshAuthFailed(f) if f == failure
            ));
        }
    }

    #[test]
    fn plain_auth_failure_text_has_no_cause() {
        assert_eq!(SshAuthFailure::from_message("Authentication failed"), None);
        assert_eq!(
            SshAuthFailure::from_message("Authentication failed: something else"),
            None
        );
        assert_eq!(
            SshAuthFailure::from_message(
                "Authentication failed: the server did not accept the key. It accepts: Pass Word"
            ),
            None
        );
        assert!(matches!(
            SessionError::auth_failed_from_message("Authentication failed"),
            SessionError::AuthFailed
        ));
        assert!(SessionError::AuthFailed.is_auth_failed());
        assert!(!SessionError::AuthCancelled.is_auth_failed());
        assert!(!SessionError::SecondFactorFailed.is_auth_failed());
    }

    #[test]
    fn input_queue_full_is_recognised_and_nothing_else_is() {
        assert!(SessionError::input_queue_full().is_input_queue_full());
        assert!(!SessionError::Io(std::io::Error::other("x")).is_input_queue_full());
        assert!(!SessionError::NotFound("s".into()).is_input_queue_full());
    }

    /// A classified failure renders like `SpawnFailed` (so message consumers
    /// are unaffected) while exposing its typed kind.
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
        // A host key revoked in known_hosts (#7818).
        assert_eq!(
            ConnectFailureKind::HostKeyRevoked.code(),
            "host_key_revoked"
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
        // SSH key, algorithm, proxy and shell categories (#6589).
        assert_eq!(ConnectFailureKind::KeyUnusable.code(), "key_unusable");
        // A missing key file is its own category (#7900).
        assert_eq!(ConnectFailureKind::KeyMissing.code(), "key_missing");
        assert_eq!(
            ConnectFailureKind::NoCommonAlgorithm.code(),
            "no_common_algorithm"
        );
        assert_eq!(ConnectFailureKind::ProxyFailed.code(), "proxy_failed");
        assert_eq!(ConnectFailureKind::ShellRefused.code(), "shell_refused");
        // Remote-desktop TLS, helper and security-type failures (#6590).
        assert_eq!(ConnectFailureKind::TlsFailed.code(), "tls_failed");
        assert_eq!(
            ConnectFailureKind::HelperUnavailable.code(),
            "helper_unavailable"
        );
        assert_eq!(
            ConnectFailureKind::SecurityUnsupported.code(),
            "security_unsupported"
        );
        // A container image the runtime could not get (#8754).
        assert_eq!(
            ConnectFailureKind::ImageUnavailable.code(),
            "image_unavailable"
        );
        // A shell user the target does not have (#9507).
        assert_eq!(ConnectFailureKind::UserNotFound.code(), "user_not_found");
        assert_eq!(with_code("busy", "held"), "[thub-code:busy] held");
    }

    /// The serde wire name of every kind is its `code()` slug, and `from_code`
    /// inverts it, so the agent's `connection.create` error data and the
    /// desktop's IPC code agree on one spelling (#3751).
    /// Only the user-decision kinds stop an auto-reconnect loop (#6756); every
    /// other kind keeps its normal retry handling.
    #[test]
    fn only_user_decision_kinds_await_the_user() {
        for kind in ConnectFailureKind::ALL {
            let expected = matches!(
                kind,
                ConnectFailureKind::HostKeyUntrusted | ConnectFailureKind::InteractionRequired
            );
            assert_eq!(kind.awaits_user_decision(), expected, "{kind:?}");
        }
    }

    /// A revoked host key is not the user's decision, yet no re-dial can get
    /// past it either (#7818).
    #[test]
    fn a_revoked_host_key_ends_auto_reconnect_without_awaiting_the_user() {
        let revoked = ConnectFailureKind::HostKeyRevoked;
        assert!(!revoked.awaits_user_decision());
        assert!(revoked.ends_auto_reconnect());
        assert!(ConnectFailureKind::HostKeyUntrusted.ends_auto_reconnect());
        assert!(!ConnectFailureKind::Refused.ends_auto_reconnect());
    }

    fn refused_key() -> RefusedHostKey {
        RefusedHostKey {
            key_type: "ecdsa-sha2-nistp256".to_string(),
            fingerprint: "SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU".to_string(),
        }
    }

    /// The revoked message names the refused key, and reads it back unchanged
    /// through the agent relay's and the desktop's prefixes (#7859).
    #[test]
    fn a_revoked_message_carries_its_refused_key() {
        let key = refused_key();
        let message = key.revoked_message("build.example:22");
        assert!(
            message.starts_with("The host key of build.example:22 is marked as revoked"),
            "{message}"
        );
        assert!(message.ends_with(&key.fingerprint), "{message}");
        assert_eq!(RefusedHostKey::from_message(&message), Some(key.clone()));
        let relayed = format!("SSH error: {}", with_code("host_key_revoked", &message));
        assert_eq!(RefusedHostKey::from_message(&relayed), Some(key));
    }

    /// Text without a refused key, such as an older agent's revoked message,
    /// carries none (#7859).
    #[test]
    fn a_message_without_a_refused_key_carries_none() {
        for text in [
            "",
            "The host key of h:22 is marked as revoked in known_hosts, so the connection was refused",
            "x. Refused key: ssh-ed25519",
            "x. Refused key: ssh-ed25519 MD5:aa:bb",
            "x. Refused key:  SHA256:abc",
        ] {
            assert_eq!(RefusedHostKey::from_message(text), None, "{text:?}");
        }
    }

    /// The refused key serializes in the frontend's camelCase shape (#7859).
    #[test]
    fn a_refused_host_key_serializes_camel_case() {
        let value = serde_json::to_value(refused_key()).unwrap();
        assert_eq!(value["keyType"], "ecdsa-sha2-nistp256");
        assert!(value["fingerprint"]
            .as_str()
            .unwrap()
            .starts_with("SHA256:"));
    }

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
        let classified = SessionError::classified(ConnectFailureKind::NotRunning, "x").to_string();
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
    /// distinct discriminant that callers can match on without parsing text.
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
    /// must never collapse into `SpawnFailed`.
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

    /// Every typed variant maps to its kind; an I/O error goes by its
    /// `ErrorKind` (#6592).
    #[test]
    fn file_error_kind_per_variant() {
        use std::io::{Error as IoError, ErrorKind as K};
        let cases = [
            (FileError::NotFound("/a".into()), FileErrorKind::NotFound),
            (
                FileError::PermissionDenied("/a".into()),
                FileErrorKind::PermissionDenied,
            ),
            (
                FileError::AlreadyExists("/a".into()),
                FileErrorKind::AlreadyExists,
            ),
            (
                FileError::OperationFailed("x".into()),
                FileErrorKind::Failed,
            ),
            (
                FileError::TooLarge { size: 2, limit: 1 },
                FileErrorKind::TooLarge,
            ),
            (FileError::NotSupported, FileErrorKind::NotSupported),
            (FileError::disk_full("full"), FileErrorKind::DiskFull),
            (
                FileError::connection_lost("gone"),
                FileErrorKind::ConnectionLost,
            ),
            (FileError::timed_out("slow"), FileErrorKind::Timeout),
            (
                FileError::Io(IoError::new(K::BrokenPipe, "x")),
                FileErrorKind::ConnectionLost,
            ),
            (
                FileError::Io(IoError::new(K::IsADirectory, "x")),
                FileErrorKind::IsDirectory,
            ),
            (FileError::Io(IoError::other("x")), FileErrorKind::Failed),
        ];
        for (err, kind) in cases {
            assert_eq!(err.kind(), kind, "{err}");
        }
    }

    /// Every kind's slug round-trips, an unknown slug is `None`, and a
    /// kind rebuilt from its slug and text classifies the same (#6611).
    #[test]
    fn file_error_kind_slug_and_rebuild_round_trip() {
        for kind in FileErrorKind::ALL {
            assert_eq!(FileErrorKind::from_code(kind.code()), Some(kind));
            assert_eq!(FileErrorKind::from_io(kind.io_kind()), kind);
            let rebuilt = FileError::from_kind(kind, "what failed");
            assert_eq!(rebuilt.kind(), kind, "{rebuilt:?}");
            if kind != FileErrorKind::NotSupported {
                assert!(rebuilt.detail().contains("what failed"), "{rebuilt}");
            }
        }
        assert_eq!(FileErrorKind::from_code("from_the_future"), None);
        assert_eq!(FileErrorKind::DiskFull.code(), "disk_full");
        assert_eq!(FileErrorKind::IsDirectory.code(), "is_directory");
    }

    /// `detail` drops only the generic prefixes (#6592).
    #[test]
    fn file_error_detail_drops_generic_prefixes_only() {
        assert_eq!(
            FileError::OperationFailed("readdir failed: x".into()).detail(),
            "readdir failed: x"
        );
        assert_eq!(FileError::disk_full("/srv: full").detail(), "/srv: full");
        assert_eq!(
            FileError::PermissionDenied("/etc/passwd".into()).detail(),
            "Permission denied: /etc/passwd"
        );
    }

    /// Shell and server wordings classify to their kind (#6592).
    #[test]
    fn file_error_from_command_output_classifies_common_wordings() {
        let kind = |text: &str| FileError::from_command_output(text).kind();
        assert_eq!(
            kind("rm: cannot remove '/a': No such file or directory"),
            FileErrorKind::NotFound
        );
        assert_eq!(
            kind("rm: cannot remove '/a': Permission denied"),
            FileErrorKind::PermissionDenied
        );
        assert_eq!(
            kind("chown: changing ownership of '/a': Operation not permitted"),
            FileErrorKind::PermissionDenied
        );
        assert_eq!(
            kind("mkdir: cannot create directory '/a': File exists"),
            FileErrorKind::AlreadyExists
        );
        assert_eq!(
            kind("cp: error writing '/a': No space left on device"),
            FileErrorKind::DiskFull
        );
        assert_eq!(kind("something odd\n"), FileErrorKind::Failed);
        assert_eq!(FileError::from_command_output("  odd  \n").detail(), "odd");
    }

    /// `from_io_at` keeps the path and the kind (#6592).
    #[test]
    fn file_error_from_io_at_keeps_path_and_kind() {
        use std::io::{Error as IoError, ErrorKind as K};
        let err = FileError::from_io_at(IoError::new(K::StorageFull, "no space"), "/srv/a");
        assert_eq!(err.kind(), FileErrorKind::DiskFull);
        assert_eq!(err.detail(), "/srv/a: no space");
        let err = FileError::from_io_at(IoError::new(K::AlreadyExists, "x"), "/srv/a");
        assert!(matches!(err, FileError::AlreadyExists(ref p) if p == "/srv/a"));
    }

    #[test]
    fn file_error_from_io_error() {
        let io_err = std::io::Error::new(std::io::ErrorKind::PermissionDenied, "access denied");
        let file_err: FileError = io_err.into();
        assert_eq!(file_err.to_string(), "I/O error: access denied");
    }
}
