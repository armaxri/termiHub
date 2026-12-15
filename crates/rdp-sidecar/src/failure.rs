//! Typed classification of a fatal session failure: a rejected credential vs
//! any other connect failure (#3390).
//!
//! The RDP negotiation (TCP → TLS → CredSSP/NLA → capability exchange) runs in
//! this sidecar **after** the desktop's `connect()` has already returned, so the
//! desktop cannot see *why* the session ended — only that its frame stream
//! closed. This module inspects IronRDP's **typed** errors (never the English
//! message text) and reports a [`SidecarFailureKind`] over the IPC
//! ([`SidecarMessage::Failure`](termihub_core::backends::rdp_sidecar::protocol::SidecarMessage::Failure)),
//! so the desktop can rest in "Authentication failed" instead of burning its
//! auto-reconnect attempts on credentials that can never work.
//!
//! What counts as an authentication failure:
//!
//! - **CredSSP / NLA** — [`ConnectorErrorKind::AccessDenied`] (early user
//!   authorization result) and [`ConnectorErrorKind::Credssp`] carrying either an
//!   NTSTATUS logon code from the server's `TSRequest.errorCode`
//!   ([`AUTH_NSTATUS`], e.g. `STATUS_LOGON_FAILURE`) or a credential-level SSPI
//!   error kind ([`is_auth_sspi_kind`]). The logon codes are also recognised in
//!   their facility-Win32 form ([`AUTH_WIN32`], `NTSTATUS_FROM_WIN32`), which
//!   FreeRDP-based servers produce.
//! - **A CredSSP error answering the NTLM AUTHENTICATE message** (#3612) — the
//!   message carrying the password proof. FreeRDP-based servers (FreeRDP shadow,
//!   gnome-remote-desktop) put `NTSTATUS_FROM_WIN32(GetLastError())` in
//!   `errorCode`, and that last error is unrelated to the logon (the fixture sends
//!   `0xC00700EA`, i.e. `ERROR_MORE_DATA`), so the code alone cannot say "wrong
//!   password" — the phase does ([`is_auth_credssp_rejection`], driven by
//!   [`crate::nla`], surfaced as [`CredsspRejected`]). Known transient server
//!   conditions ([`TRANSIENT_NSTATUS`], e.g. no logon server reachable) stay
//!   retryable even then.
//!
//! Any other CredSSP error (a transport hiccup during the exchange, a protocol
//! error, a server error answering the NEGOTIATE message) is **not** an auth
//! failure.
//! - **Server logon / access errors** — a Set Error Info PDU (`ERRINFO_*`) whose
//!   code is a credential/privilege rejection ([`AUTH_ERROR_INFO`]), whether it
//!   arrives during connection finalization or after the session went active.
//!
//! A certificate the user rejected in the trust prompt, a prompt nobody
//! answered and a failed TLS upgrade carry typed markers of their own
//! ([`CertificateRejected`], [`CertDecisionTimedOut`], [`TlsUpgradeFailed`],
//! #6590).
//!
//! A server that refuses every security protocol the connection's Security
//! setting offered answers the X.224 Connection Request with a Negotiation
//! Failure ([`ConnectorErrorKind::Negotiation`]); that is
//! [`SidecarFailureKind::SecurityUnsupported`] (#7108), and
//! [`failure_message`] names the server's failure code.
//!
//! Everything else is [`SidecarFailureKind::Connect`].

use std::fmt;

use ironrdp_connector::sspi;
use ironrdp_connector::{ConnectorError, ConnectorErrorKind};
use ironrdp_pdu::nego::FailureCode;
use ironrdp_pdu::rdp::server_error_info::ProtocolIndependentCode;
use ironrdp_pdu::rdp::server_redirection::ServerRedirectionPdu;
use ironrdp_session::GracefulDisconnectReason;
use termihub_core::backends::rdp_sidecar::protocol::SidecarFailureKind;
use termihub_core::connection::GraphicalState;
use termihub_core::errors::ConnectFailureKind;

use crate::redirect::RedirectRefused;

/// NTSTATUS codes a CredSSP server returns in `TSRequest.errorCode` when it
/// rejects the supplied credentials or the account behind them.
pub const AUTH_NSTATUS: &[sspi::credssp::NStatusCode] = &[
    sspi::credssp::NStatusCode::LOGON_FAILURE,
    sspi::credssp::NStatusCode::WRONG_PASSWORD,
    sspi::credssp::NStatusCode::NO_SUCH_USER,
    sspi::credssp::NStatusCode::INVALID_ACCOUNT_NAME,
    sspi::credssp::NStatusCode::ACCOUNT_RESTRICTION,
    sspi::credssp::NStatusCode::INVALID_LOGON_HOURS,
    sspi::credssp::NStatusCode::INVALID_WORKSTATION,
    sspi::credssp::NStatusCode::PASSWORD_EXPIRED,
    sspi::credssp::NStatusCode::PASSWORD_MUST_CHANGE,
    sspi::credssp::NStatusCode::ACCOUNT_DISABLED,
    sspi::credssp::NStatusCode::ACCOUNT_LOCKED_OUT,
    sspi::credssp::NStatusCode::LOGON_NOT_GRANTED,
    sspi::credssp::NStatusCode::LOGON_TYPE_NOT_GRANTED,
    sspi::credssp::NStatusCode::SMARTCARD_LOGON_REQUIRED,
    // STATUS_ACCOUNT_EXPIRED has no named constant in sspi.
    sspi::credssp::NStatusCode(0xc000_0193),
];

/// `NTSTATUS_FROM_WIN32(code)`: a Win32 error wrapped as an error-severity
/// NTSTATUS in `FACILITY_NTWIN32` (7) — `0xC007xxxx`.
pub const fn ntstatus_from_win32(code: u32) -> sspi::credssp::NStatusCode {
    sspi::credssp::NStatusCode(0xc007_0000 | (code & 0xffff))
}

/// The Win32 error behind a facility-Win32 NTSTATUS (`0xC007xxxx`), if it is one.
pub const fn win32_from_ntstatus(status: sspi::credssp::NStatusCode) -> Option<u32> {
    if status.0 & 0xffff_0000 == 0xc007_0000 {
        Some(status.0 & 0xffff)
    } else {
        None
    }
}

/// Win32 logon errors — the Win32 twins of [`AUTH_NSTATUS`] — that a server may
/// return wrapped by `NTSTATUS_FROM_WIN32` (FreeRDP's NLA server does, #3612).
pub const AUTH_WIN32: &[u32] = &[
    1315, // ERROR_INVALID_ACCOUNT_NAME
    1317, // ERROR_NO_SUCH_USER
    1323, // ERROR_WRONG_PASSWORD
    1326, // ERROR_LOGON_FAILURE
    1327, // ERROR_ACCOUNT_RESTRICTION
    1328, // ERROR_INVALID_LOGON_HOURS
    1329, // ERROR_INVALID_WORKSTATION
    1330, // ERROR_PASSWORD_EXPIRED
    1331, // ERROR_ACCOUNT_DISABLED
    1380, // ERROR_LOGON_NOT_GRANTED
    1385, // ERROR_LOGON_TYPE_NOT_GRANTED
    1793, // ERROR_ACCOUNT_EXPIRED
    1907, // ERROR_PASSWORD_MUST_CHANGE
    1909, // ERROR_ACCOUNT_LOCKED_OUT
];

/// Server-side conditions that can fail a CredSSP logon without saying anything
/// about the credentials — retrying later can succeed, so they are never
/// reported as auth, even in reply to the AUTHENTICATE message.
pub const TRANSIENT_NSTATUS: &[sspi::credssp::NStatusCode] = &[
    sspi::credssp::NStatusCode::NO_LOGON_SERVERS,
    sspi::credssp::NStatusCode::IO_TIMEOUT,
    sspi::credssp::NStatusCode::TRANSACTION_TIMED_OUT,
    // STATUS_INSUFFICIENT_RESOURCES, STATUS_NETLOGON_NOT_STARTED.
    sspi::credssp::NStatusCode(0xc000_009a),
    sspi::credssp::NStatusCode(0xc000_0192),
    // The same conditions as facility-Win32 codes: ERROR_NOT_ENOUGH_MEMORY,
    // ERROR_OUTOFMEMORY, ERROR_NO_LOGON_SERVERS, ERROR_TIMEOUT.
    ntstatus_from_win32(8),
    ntstatus_from_win32(14),
    ntstatus_from_win32(1311),
    ntstatus_from_win32(1460),
];

/// Whether a server-returned NTSTATUS names a logon rejection, in either its
/// native ([`AUTH_NSTATUS`]) or facility-Win32 ([`AUTH_WIN32`]) form.
pub fn is_auth_nstatus(status: sspi::credssp::NStatusCode) -> bool {
    AUTH_NSTATUS.contains(&status)
        || win32_from_ntstatus(status).is_some_and(|code| AUTH_WIN32.contains(&code))
}

/// Which client message a server's CredSSP `TSRequest` answers (NTLM, #3612).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CredsspPhase {
    /// Reply #1: answers NEGOTIATE (a CHALLENGE, or an error before any
    /// credential was presented).
    Negotiate,
    /// Reply #2 onwards: answers AUTHENTICATE, the message with the password
    /// proof (the server's public-key echo, or its rejection).
    Authenticate,
}

impl CredsspPhase {
    /// The phase of the server TSRequest being processed, given how many server
    /// replies have been received so far (including it).
    pub fn from_server_replies(server_replies: usize) -> Self {
        if server_replies >= 2 {
            Self::Authenticate
        } else {
            Self::Negotiate
        }
    }
}

/// Whether a CredSSP error is the server rejecting the credentials, given the
/// phase the server's reply answers. Only server-returned errors (`TSRequest.
/// errorCode`, carried as the error's NTSTATUS) qualify: a logon code in any
/// phase, and — because FreeRDP-based servers send an unrelated stale error
/// there — any non-transient code in reply to AUTHENTICATE.
pub fn is_auth_credssp_rejection(error: &sspi::Error, phase: CredsspPhase) -> bool {
    let Some(status) = error.nstatus else {
        return false;
    };
    if is_auth_nstatus(status) {
        return true;
    }
    phase == CredsspPhase::Authenticate && !TRANSIENT_NSTATUS.contains(&status)
}

/// The CredSSP server rejected the NTLM AUTHENTICATE message (#3612). Carried as
/// the sidecar's fatal error so [`classify`] recognises it by type; the source is
/// IronRDP's original CredSSP error.
#[derive(Debug)]
pub struct CredsspRejected {
    /// The server's `TSRequest.errorCode`.
    pub status: sspi::credssp::NStatusCode,
    /// IronRDP's CredSSP connector error it arrived as.
    pub source: ConnectorError,
}

impl fmt::Display for CredsspRejected {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "the server rejected the NLA credentials (CredSSP error status {:#010x})",
            self.status.0
        )
    }
}

impl std::error::Error for CredsspRejected {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(&self.source)
    }
}

/// `ERRINFO_*` codes (MS-RDPBCGR 2.2.5.1.1) that mean the server refused the
/// user's credentials or access rights — retrying the same logon cannot help.
pub const AUTH_ERROR_INFO: &[ProtocolIndependentCode] = &[
    ProtocolIndependentCode::ServerInsufficientPrivileges,
    ProtocolIndependentCode::ServerFreshCredentialsRequired,
];

/// `ERRINFO_*` codes (MS-RDPBCGR 2.2.5.1.1) that mean the server ended the
/// session **on purpose** (#4321): a remote logoff, an administrator's
/// disconnect or forced logoff, a session time limit, or another client taking
/// the session over. Re-dialling would log the user straight back in (or fight
/// the other client), so the desktop rests in "Session ended by the server".
///
/// A bare MCS Disconnect Provider Ultimatum carries no such reason — a server
/// that is shutting down or restarting sends one too — so it stays an ordinary
/// drop the desktop may auto-reconnect from, as do the remaining codes (server
/// faults such as `ERRINFO_OUT_OF_MEMORY`).
///
/// # Why an xrdp remote logoff still auto-reconnects (#4529)
///
/// xrdp sends no `ERRINFO` at all, so a logoff there cannot reach this list.
/// Captured against `tests/docker/rdp-server` (xrdp 0.10.1, sidecar PDU trace),
/// the last PDU the server sends in each case is:
///
/// | Server-side event | What the client receives |
/// | --- | --- |
/// | Remote logoff (the session's `startwm.sh` exits) | Ultimatum `03 00 00 09 02 f0 80 21 80` |
/// | Wrong password (`require_credentials`) | The same ultimatum |
/// | `SIGTERM` to the connection's `xrdp` process | The same ultimatum |
/// | `docker stop` (PID 1 exits, the rest is `SIGKILL`ed) | TCP close, no TLS `close_notify` |
///
/// The ultimatum is byte-identical in the first three rows (`rn-user-requested`,
/// nothing before it): xrdp's MCS disconnect path sends that one frame for
/// every end of session. The third row is what a real xrdp service restart does
/// — the packaged `xrdp.service` sets no `KillMode`, so systemd `SIGTERM`s every
/// per-connection process. Only the container teardown differs, and only
/// because no process lives to send the ultimatum. Treating the ultimatum as
/// [`SidecarFailureKind::ServerClosed`] would therefore strand the desktop after
/// a real xrdp restart (and relabel a rejected xrdp password as a deliberate
/// close), so a bare ultimatum stays an ordinary drop.
pub const SERVER_CLOSE_ERROR_INFO: &[ProtocolIndependentCode] = &[
    ProtocolIndependentCode::RpcInitiatedDisconnect,
    ProtocolIndependentCode::RpcInitiatedLogoff,
    ProtocolIndependentCode::IdleTimeout,
    ProtocolIndependentCode::LogonTimeout,
    ProtocolIndependentCode::DisconnectedByOtherconnection,
    ProtocolIndependentCode::RpcInitiatedDisconnectByuser,
    ProtocolIndependentCode::LogoffByUser,
];

/// The deliberate session-end code behind a server graceful disconnect, if it
/// is one ([`SERVER_CLOSE_ERROR_INFO`]).
pub fn server_close_code(reason: &GracefulDisconnectReason) -> Option<ProtocolIndependentCode> {
    let GracefulDisconnectReason::Other(description) = reason else {
        return None;
    };
    SERVER_CLOSE_ERROR_INFO
        .iter()
        .copied()
        .find(|code| description.contains(code.description()))
}

/// The server rejected the logon after the session had been established — a
/// credential / privilege `ERRINFO` graceful disconnect. Carried as the source
/// of the sidecar's fatal error so [`classify`] recognises it by type.
#[derive(Debug)]
pub struct ServerLogonRejected(pub String);

impl fmt::Display for ServerLogonRejected {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "the server rejected the logon: {}", self.0)
    }
}

impl std::error::Error for ServerLogonRejected {}

/// The TCP connect or the X.224 / TLS / CredSSP negotiation did not finish
/// within the connect timeout (#4320, #4401). Carried as the source of the
/// sidecar's fatal error so [`classify`] reports it as
/// [`SidecarFailureKind::Timeout`].
#[derive(Debug)]
pub struct ConnectTimedOut {
    /// `host:port` the connect was aimed at.
    pub target: String,
    /// The timeout that elapsed, in whole seconds.
    pub secs: u64,
}

impl fmt::Display for ConnectTimedOut {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "RDP connect to {} timed out after {}s. Check that the host and port are correct, \
             the server is running, and no firewall is blocking the connection",
            self.target, self.secs
        )
    }
}

impl std::error::Error for ConnectTimedOut {}

/// The user rejected the server certificate in the host's trust prompt
/// (#6590). Carried as the sidecar's fatal error so [`classify`] reports
/// [`SidecarFailureKind::CertificateRejected`]: the desktop then shows "You
/// rejected the certificate" with a Review action, like a rejected SSH host
/// key, instead of a bare connect failure.
#[derive(Debug)]
pub struct CertificateRejected {
    /// The public-key fingerprint of the rejected certificate.
    pub fingerprint: String,
}

impl fmt::Display for CertificateRejected {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "you rejected the RDP server certificate (server key {})",
            self.fingerprint
        )
    }
}

impl std::error::Error for CertificateRejected {}

/// The host never answered the certificate trust prompt within the decision
/// timeout (#6590). Carried as the sidecar's fatal error so [`classify`]
/// reports it as [`SidecarFailureKind::Timeout`], the typed timeout every
/// other connect timeout carries.
#[derive(Debug)]
pub struct CertDecisionTimedOut {
    /// The timeout that elapsed, in whole seconds.
    pub secs: u64,
}

impl fmt::Display for CertDecisionTimedOut {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "nobody answered the certificate prompt within {}s",
            self.secs
        )
    }
}

impl std::error::Error for CertDecisionTimedOut {}

/// The TLS upgrade of the RDP connection failed (#6590): the server broke off
/// the handshake, or the two sides share no TLS version or cipher. Carried as
/// the sidecar's fatal error so [`classify`] reports
/// [`SidecarFailureKind::Tls`].
#[derive(Debug)]
pub struct TlsUpgradeFailed(pub std::io::Error);

impl fmt::Display for TlsUpgradeFailed {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "RDP TLS upgrade failed: {}", self.0)
    }
}

// No `source()`: the display already carries the I/O error, and a chained
// source would repeat it in the sidecar's `{error:#}` failure message.
impl std::error::Error for TlsUpgradeFailed {}

/// The TCP dial to an RDP server (or redirect target) failed — its name did
/// not resolve, or the connect itself failed (#5380). Carried as the source of
/// the sidecar's fatal error so [`classify`] reports the typed category
/// (refused / unreachable / DNS / timeout) instead of a bare connect failure.
/// The category is decided from the typed [`std::io::Error`] kind by
/// [`classify_dial_io`] — never from the OS-localized message text.
#[derive(Debug)]
pub struct TcpDialFailed {
    /// The typed category, or [`SidecarFailureKind::Connect`] when the error is
    /// none of the curated ones.
    pub kind: SidecarFailureKind,
    /// The underlying OS error (shown as the failure detail).
    pub source: std::io::Error,
}

impl TcpDialFailed {
    /// A failed name resolution of the target host.
    pub fn dns(source: std::io::Error) -> Self {
        Self {
            kind: SidecarFailureKind::Dns,
            source,
        }
    }

    /// A failed TCP connect, classified from the typed OS error.
    pub fn connect(source: std::io::Error) -> Self {
        Self {
            kind: dial_kind(classify_dial_io(&source)),
            source,
        }
    }
}

impl fmt::Display for TcpDialFailed {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(&self.source, f)
    }
}

// No `source()`: the display already is the OS error, and a chained source
// would repeat it in the sidecar's `{error:#}` failure message.
impl std::error::Error for TcpDialFailed {}

/// The typed connect category of a TCP connect [`std::io::Error`] (#5380),
/// decided from its [`std::io::ErrorKind`] — the standard library maps
/// `ECONNREFUSED` / `WSAECONNREFUSED`, `EHOSTUNREACH`, `ENETUNREACH`,
/// `ENETDOWN` and the timeouts on every platform. The same curated categories
/// as the desktop's `termihub_core::net::classify_connect_error`, which the
/// sidecar cannot link (it is gated on the SSH / Telnet features).
pub fn classify_dial_io(err: &std::io::Error) -> Option<ConnectFailureKind> {
    use std::io::ErrorKind as K;
    match err.kind() {
        K::ConnectionRefused => Some(ConnectFailureKind::Refused),
        K::TimedOut => Some(ConnectFailureKind::Timeout),
        K::HostUnreachable | K::NetworkUnreachable | K::NetworkDown => {
            Some(ConnectFailureKind::Unreachable)
        }
        _ => None,
    }
}

/// The sidecar failure kind for a classified TCP connect error (#5380). Only
/// the transport categories a dial can produce are refined; anything else
/// stays a plain [`SidecarFailureKind::Connect`].
pub fn dial_kind(kind: Option<ConnectFailureKind>) -> SidecarFailureKind {
    match kind {
        Some(ConnectFailureKind::Refused) => SidecarFailureKind::Refused,
        Some(ConnectFailureKind::Unreachable) => SidecarFailureKind::Unreachable,
        Some(ConnectFailureKind::Dns) => SidecarFailureKind::Dns,
        Some(ConnectFailureKind::Timeout) => SidecarFailureKind::Timeout,
        _ => SidecarFailureKind::Connect,
    }
}

/// Classify a fatal sidecar error (the whole `anyhow` chain) as auth vs
/// timeout vs a rejected certificate vs a failed TLS upgrade vs redirection vs
/// a typed TCP dial failure vs any other connect failure.
pub fn classify(error: &anyhow::Error) -> SidecarFailureKind {
    if error
        .chain()
        .any(|cause| cause.is::<ConnectTimedOut>() || cause.is::<CertDecisionTimedOut>())
    {
        return SidecarFailureKind::Timeout;
    }
    if error.chain().any(|cause| cause.is::<CertificateRejected>()) {
        return SidecarFailureKind::CertificateRejected;
    }
    if error.chain().any(|cause| cause.is::<TlsUpgradeFailed>()) {
        return SidecarFailureKind::Tls;
    }
    if let Some(dial) = error
        .chain()
        .find_map(|cause| cause.downcast_ref::<TcpDialFailed>())
    {
        return dial.kind;
    }
    if error.chain().any(|cause| cause.is::<RedirectRefused>()) {
        return SidecarFailureKind::Protocol;
    }
    if negotiation_failure(error).is_some() {
        return SidecarFailureKind::SecurityUnsupported;
    }
    let auth = error.chain().any(|cause| {
        cause.is::<ServerLogonRejected>()
            || cause.is::<CredsspRejected>()
            || cause
                .downcast_ref::<ConnectorError>()
                .is_some_and(|e| is_auth_connector_error(e.kind()))
            || cause
                .downcast_ref::<sspi::Error>()
                .is_some_and(is_auth_sspi_error)
    });
    if auth {
        SidecarFailureKind::Auth
    } else {
        SidecarFailureKind::Connect
    }
}

/// The server's X.224 Negotiation Failure code anywhere in `error`'s chain
/// (#7108): the server refused every security protocol the client offered.
pub fn negotiation_failure(error: &anyhow::Error) -> Option<FailureCode> {
    error.chain().find_map(|cause| {
        match cause
            .downcast_ref::<ConnectorError>()
            .map(ConnectorError::kind)
        {
            Some(ConnectorErrorKind::Negotiation(failure)) => Some(failure.code()),
            _ => None,
        }
    })
}

/// The MS-RDPBCGR 2.2.1.2.2 name of a Negotiation Failure code, or `None` for
/// a code the specification does not define.
pub fn failure_code_name(code: FailureCode) -> Option<&'static str> {
    Some(match code {
        FailureCode::SSL_REQUIRED_BY_SERVER => "SSL_REQUIRED_BY_SERVER",
        FailureCode::SSL_NOT_ALLOWED_BY_SERVER => "SSL_NOT_ALLOWED_BY_SERVER",
        FailureCode::SSL_CERT_NOT_ON_SERVER => "SSL_CERT_NOT_ON_SERVER",
        FailureCode::INCONSISTENT_FLAGS => "INCONSISTENT_FLAGS",
        FailureCode::HYBRID_REQUIRED_BY_SERVER => "HYBRID_REQUIRED_BY_SERVER",
        FailureCode::SSL_WITH_USER_AUTH_REQUIRED_BY_SERVER => {
            "SSL_WITH_USER_AUTH_REQUIRED_BY_SERVER"
        }
        FailureCode::ENTRA_AUTH_REQUIRED_BY_SERVER => "ENTRA_AUTH_REQUIRED_BY_SERVER",
        _ => return None,
    })
}

/// The human-readable detail of a fatal sidecar error, for the desktop's
/// error overlay: the whole chain, plus the server's failure code for a
/// refused security negotiation (#7108), so "Details" says exactly what the
/// server wants.
pub fn failure_message(error: &anyhow::Error) -> String {
    let message = format!("{error:#}");
    match negotiation_failure(error) {
        Some(code) => {
            let raw = u32::from(code);
            match failure_code_name(code) {
                Some(name) => format!("{message} (server failure code {name})"),
                None => format!("{message} (server failure code {raw})"),
            }
        }
        None => message,
    }
}

/// The lifecycle state the sidecar reports alongside a failure of `kind`.
pub fn failure_state(kind: SidecarFailureKind) -> GraphicalState {
    match kind {
        SidecarFailureKind::Auth => GraphicalState::AuthFailed,
        SidecarFailureKind::Connect
        | SidecarFailureKind::Timeout
        | SidecarFailureKind::Refused
        | SidecarFailureKind::Unreachable
        | SidecarFailureKind::Dns
        | SidecarFailureKind::CertificateRejected
        | SidecarFailureKind::Tls
        | SidecarFailureKind::SecurityUnsupported => GraphicalState::ConnectFailed,
        SidecarFailureKind::ServerClosed => GraphicalState::ServerClosed,
        SidecarFailureKind::Protocol => GraphicalState::Disconnected,
    }
}

/// How the sidecar's driver loop ended once the session was active (#4321).
#[derive(Debug, Clone)]
pub enum SessionEnd {
    /// The transport closed, the host disconnected or the IPC failed: an
    /// ordinary drop the desktop may auto-reconnect from. No failure is sent.
    Dropped,
    /// The server ended the session gracefully, with this reason.
    Server(GracefulDisconnectReason),
    /// A typed failure ended the session.
    Failed(SidecarFailureKind, String),
    /// The server redirected the session to another server, mid-session or
    /// during a reactivation (#5137): the caller follows it
    /// ([`crate::redirect`]). Its `Debug` withholds the password cookie.
    Redirected(Box<ServerRedirectionPdu>),
}

/// The typed [`SidecarMessage::Failure`](termihub_core::backends::rdp_sidecar::protocol::SidecarMessage::Failure)
/// a [`SessionEnd`] reports, or `None` for an ordinary drop.
///
/// A graceful server end with a deliberate session-end code
/// ([`SERVER_CLOSE_ERROR_INFO`]: a remote logoff, an admin disconnect, another
/// client taking the session over, an idle timeout) is
/// [`SidecarFailureKind::ServerClosed`], carrying the code's description, so
/// the desktop does not auto-reconnect into it. Any other graceful end — a bare
/// disconnect, as a restarting server sends — is an ordinary drop. The caller
/// handles a logon rejection ([`is_auth_disconnect`]) first.
pub fn end_failure(end: &SessionEnd) -> Option<(SidecarFailureKind, String)> {
    match end {
        SessionEnd::Dropped => None,
        SessionEnd::Server(reason) => server_close_code(reason).map(|code| {
            (
                SidecarFailureKind::ServerClosed,
                code.description().to_string(),
            )
        }),
        SessionEnd::Failed(kind, message) => Some((*kind, message.clone())),
        // The caller follows a redirection before it asks for a failure.
        SessionEnd::Redirected(_) => None,
    }
}

/// The end of a session whose active stage could not process a server PDU
/// (#4509). The PDU was read whole, so this is not a transport drop: the server
/// sent data the client cannot handle, and a re-dial would meet it again.
pub fn process_error_end(error: &dyn fmt::Display) -> SessionEnd {
    SessionEnd::Failed(
        SidecarFailureKind::Protocol,
        format!("The RDP server sent data termiHub can't process: {error}"),
    )
}

/// The end of a session whose server-driven deactivation-reactivation failed
/// (#4509): an I/O error anywhere in the chain is a transport drop (retried);
/// anything else is the server's protocol behaviour, terminal with its reason.
pub fn reactivation_end(error: &anyhow::Error) -> SessionEnd {
    if error
        .chain()
        .any(|cause| cause.downcast_ref::<std::io::Error>().is_some())
    {
        return SessionEnd::Dropped;
    }
    SessionEnd::Failed(
        SidecarFailureKind::Protocol,
        format!("The RDP server's display reconfiguration failed: {error:#}"),
    )
}

/// Whether an IronRDP connector error is a credential rejection.
pub fn is_auth_connector_error(kind: &ConnectorErrorKind) -> bool {
    match kind {
        ConnectorErrorKind::AccessDenied => true,
        ConnectorErrorKind::Credssp(e) => is_auth_sspi_error(e),
        // Connection finalization turns a non-zero Set Error Info PDU into a
        // `Reason` carrying ironrdp's own description of the code.
        ConnectorErrorKind::Reason(reason) => is_auth_error_info_description(reason),
        _ => false,
    }
}

/// Whether a CredSSP/SSPI error is a credential rejection: the server's NTSTATUS
/// logon code, or an SSPI error kind that is about the credentials themselves.
pub fn is_auth_sspi_error(error: &sspi::Error) -> bool {
    error.nstatus.is_some_and(is_auth_nstatus) || is_auth_sspi_kind(error.error_type)
}

/// SSPI error kinds that describe the credentials (not the transport).
pub fn is_auth_sspi_kind(kind: sspi::ErrorKind) -> bool {
    matches!(
        kind,
        sspi::ErrorKind::LogonDenied
            | sspi::ErrorKind::UnknownCredentials
            | sspi::ErrorKind::NoCredentials
            | sspi::ErrorKind::IncompleteCredentials
    )
}

/// Whether a server graceful-disconnect reason is a credential / privilege
/// rejection (`ERRINFO_SERVER_INSUFFICIENT_PRIVILEGES`, …).
pub fn is_auth_disconnect(reason: &GracefulDisconnectReason) -> bool {
    match reason {
        GracefulDisconnectReason::Other(description) => is_auth_error_info_description(description),
        GracefulDisconnectReason::UserInitiated | GracefulDisconnectReason::ServerInitiated => {
            false
        }
    }
}

/// IronRDP renders a Set Error Info code only as text (its description, inside
/// the connector `Reason` or the disconnect reason), so match against
/// **ironrdp's own** descriptions of the auth codes rather than free-form text.
fn is_auth_error_info_description(text: &str) -> bool {
    AUTH_ERROR_INFO
        .iter()
        .any(|code| text.contains(code.description()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyhow::Context;

    fn credssp(error: sspi::Error) -> ConnectorError {
        ConnectorError::new("CredSSP", ConnectorErrorKind::Credssp(error))
    }

    /// A wrong password under NLA: the server answers the TSRequest with
    /// `STATUS_LOGON_FAILURE`, which sspi surfaces as `InvalidToken` + nstatus.
    fn server_logon_failure(status: sspi::credssp::NStatusCode) -> sspi::Error {
        sspi::Error::new_with_nstatus(
            sspi::ErrorKind::InvalidToken,
            "CredSSP server returned an error status",
            status,
        )
    }

    fn classify_connector(error: ConnectorError) -> SidecarFailureKind {
        classify(&anyhow::Error::new(error).context("RDP CredSSP / capability exchange failed"))
    }

    /// A certificate the user rejected in the trust prompt is its own kind
    /// (#6590), even under the connect step's context, and rests in
    /// `ConnectFailed` without being an auth failure.
    #[test]
    fn rejected_certificate_is_certificate_rejected() {
        let err = anyhow::Error::new(CertificateRejected {
            fingerprint: "sha256:AA".to_string(),
        })
        .context("RDP certificate trust gate");
        assert_eq!(classify(&err), SidecarFailureKind::CertificateRejected);
        assert_eq!(
            failure_state(SidecarFailureKind::CertificateRejected),
            GraphicalState::ConnectFailed
        );
        assert!(format!("{err:#}").contains("you rejected the RDP server certificate"));
    }

    /// A trust prompt nobody answered is the typed timeout (#6590), not a
    /// plain connect failure.
    #[test]
    fn unanswered_certificate_prompt_is_timeout() {
        let err = anyhow::Error::new(CertDecisionTimedOut { secs: 180 });
        assert_eq!(classify(&err), SidecarFailureKind::Timeout);
        assert!(err.to_string().contains("180s"), "{err}");
    }

    /// A failed TLS upgrade is the typed TLS kind (#6590), and its message
    /// keeps the TLS error once.
    #[test]
    fn failed_tls_upgrade_is_tls() {
        let err = anyhow::Error::new(TlsUpgradeFailed(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "received fatal alert: HandshakeFailure",
        )));
        assert_eq!(classify(&err), SidecarFailureKind::Tls);
        assert_eq!(
            failure_state(SidecarFailureKind::Tls),
            GraphicalState::ConnectFailed
        );
        assert_eq!(
            format!("{err:#}"),
            "RDP TLS upgrade failed: received fatal alert: HandshakeFailure"
        );
    }

    /// Every X.224 Negotiation Failure the server can answer (#7108) is the
    /// typed `SecurityUnsupported`, rests in `ConnectFailed`, and its message
    /// names the server's failure code.
    #[test]
    fn refused_security_negotiation_is_security_unsupported() {
        for (code, name) in [
            (
                FailureCode::SSL_REQUIRED_BY_SERVER,
                "SSL_REQUIRED_BY_SERVER",
            ),
            (
                FailureCode::SSL_NOT_ALLOWED_BY_SERVER,
                "SSL_NOT_ALLOWED_BY_SERVER",
            ),
            (
                FailureCode::SSL_CERT_NOT_ON_SERVER,
                "SSL_CERT_NOT_ON_SERVER",
            ),
            (FailureCode::INCONSISTENT_FLAGS, "INCONSISTENT_FLAGS"),
            (
                FailureCode::HYBRID_REQUIRED_BY_SERVER,
                "HYBRID_REQUIRED_BY_SERVER",
            ),
            (
                FailureCode::SSL_WITH_USER_AUTH_REQUIRED_BY_SERVER,
                "SSL_WITH_USER_AUTH_REQUIRED_BY_SERVER",
            ),
            (
                FailureCode::ENTRA_AUTH_REQUIRED_BY_SERVER,
                "ENTRA_AUTH_REQUIRED_BY_SERVER",
            ),
        ] {
            let err = anyhow::Error::new(ConnectorError::new(
                "X.224 negotiation",
                ConnectorErrorKind::Negotiation(code.into()),
            ))
            .context("RDP connection sequence failed");
            assert_eq!(
                classify(&err),
                SidecarFailureKind::SecurityUnsupported,
                "{name}"
            );
            assert_eq!(negotiation_failure(&err), Some(code));
            let message = failure_message(&err);
            assert!(message.contains("negotiation failure"), "{message}");
            assert!(
                message.ends_with(&format!("(server failure code {name})")),
                "{message}"
            );
        }
        assert_eq!(
            failure_state(SidecarFailureKind::SecurityUnsupported),
            GraphicalState::ConnectFailed
        );
    }

    /// An undefined failure code is still a refused negotiation, reported by
    /// its number.
    #[test]
    fn unknown_negotiation_failure_code_is_reported_by_number() {
        let err = anyhow::Error::new(ConnectorError::new(
            "X.224 negotiation",
            ConnectorErrorKind::Negotiation(FailureCode::from(99).into()),
        ));
        assert_eq!(classify(&err), SidecarFailureKind::SecurityUnsupported);
        assert!(failure_message(&err).ends_with("(server failure code 99)"));
    }

    /// Any other failure keeps its plain chain as the message.
    #[test]
    fn other_failures_keep_their_plain_message() {
        let err = anyhow::Error::new(ConnectorError::new(
            "CredSSP",
            ConnectorErrorKind::AccessDenied,
        ))
        .context("RDP CredSSP / capability exchange failed");
        assert_eq!(failure_message(&err), format!("{err:#}"));
    }

    #[test]
    fn credssp_logon_nstatus_codes_are_auth() {
        for status in AUTH_NSTATUS {
            assert_eq!(
                classify_connector(credssp(server_logon_failure(*status))),
                SidecarFailureKind::Auth,
                "{status:?}"
            );
        }
    }

    #[test]
    fn credssp_access_denied_early_user_auth_is_auth() {
        let err = ConnectorError::new("CredSSP", ConnectorErrorKind::AccessDenied);
        assert_eq!(classify_connector(err), SidecarFailureKind::Auth);
    }

    #[test]
    fn credential_level_sspi_kinds_are_auth() {
        for kind in [
            sspi::ErrorKind::LogonDenied,
            sspi::ErrorKind::UnknownCredentials,
            sspi::ErrorKind::NoCredentials,
            sspi::ErrorKind::IncompleteCredentials,
        ] {
            let err = credssp(sspi::Error::new(kind, "credentials"));
            assert_eq!(
                classify_connector(err),
                SidecarFailureKind::Auth,
                "{kind:?}"
            );
        }
    }

    /// A CredSSP error that is not about the credentials — a transport or
    /// protocol problem during the exchange, or a non-logon NTSTATUS — must stay
    /// retryable.
    #[test]
    fn non_credential_credssp_errors_are_connect() {
        let transport = credssp(sspi::Error::new(
            sspi::ErrorKind::InternalError,
            "connection reset",
        ));
        assert_eq!(classify_connector(transport), SidecarFailureKind::Connect);
        let invalid_token = credssp(sspi::Error::new(
            sspi::ErrorKind::InvalidToken,
            "malformed token",
        ));
        assert_eq!(
            classify_connector(invalid_token),
            SidecarFailureKind::Connect
        );
        let timeout = credssp(server_logon_failure(sspi::credssp::NStatusCode::IO_TIMEOUT));
        assert_eq!(classify_connector(timeout), SidecarFailureKind::Connect);
    }

    /// The code the FreeRDP shadow server (and gnome-remote-desktop) sends for a
    /// wrong password: `NTSTATUS_FROM_WIN32(ERROR_MORE_DATA)` (#3612).
    const FREERDP_WRONG_PASSWORD: sspi::credssp::NStatusCode =
        sspi::credssp::NStatusCode(0xc007_00ea);

    #[test]
    fn freerdp_wrong_password_code_is_a_wrapped_win32_error_more_data() {
        assert_eq!(ntstatus_from_win32(234), FREERDP_WRONG_PASSWORD);
        assert_eq!(win32_from_ntstatus(FREERDP_WRONG_PASSWORD), Some(234));
        assert_eq!(
            win32_from_ntstatus(sspi::credssp::NStatusCode::LOGON_FAILURE),
            None
        );
        // Not a logon code on its own: without the phase it stays retryable.
        assert!(!is_auth_nstatus(FREERDP_WRONG_PASSWORD));
        assert_eq!(
            classify_connector(credssp(server_logon_failure(FREERDP_WRONG_PASSWORD))),
            SidecarFailureKind::Connect
        );
    }

    #[test]
    fn server_error_answering_authenticate_is_auth() {
        let err = server_logon_failure(FREERDP_WRONG_PASSWORD);
        assert!(is_auth_credssp_rejection(&err, CredsspPhase::Authenticate));
        assert!(!is_auth_credssp_rejection(&err, CredsspPhase::Negotiate));
    }

    #[test]
    fn logon_codes_are_auth_in_either_phase() {
        let win32_logon_failure = ntstatus_from_win32(1326);
        for status in [
            sspi::credssp::NStatusCode::LOGON_FAILURE,
            win32_logon_failure,
        ] {
            let err = server_logon_failure(status);
            assert!(
                is_auth_credssp_rejection(&err, CredsspPhase::Negotiate),
                "{status:?}"
            );
            assert!(
                is_auth_credssp_rejection(&err, CredsspPhase::Authenticate),
                "{status:?}"
            );
        }
    }

    #[test]
    fn wrapped_win32_logon_codes_are_auth_without_the_phase() {
        for code in AUTH_WIN32 {
            assert_eq!(
                classify_connector(credssp(server_logon_failure(ntstatus_from_win32(*code)))),
                SidecarFailureKind::Auth,
                "win32 {code}"
            );
        }
    }

    #[test]
    fn transient_server_errors_answering_authenticate_stay_connect() {
        for status in TRANSIENT_NSTATUS {
            let err = server_logon_failure(*status);
            assert!(
                !is_auth_credssp_rejection(&err, CredsspPhase::Authenticate),
                "{status:?}"
            );
        }
    }

    /// Only a server-returned `errorCode` (an NTSTATUS on the error) counts —
    /// a client-side CredSSP failure in the AUTHENTICATE phase does not.
    #[test]
    fn client_side_credssp_errors_are_never_a_server_rejection() {
        let err = sspi::Error::new(sspi::ErrorKind::MessageAltered, "public key mismatch");
        assert!(!is_auth_credssp_rejection(&err, CredsspPhase::Authenticate));
    }

    #[test]
    fn phase_follows_the_server_reply_count() {
        assert_eq!(
            CredsspPhase::from_server_replies(0),
            CredsspPhase::Negotiate
        );
        assert_eq!(
            CredsspPhase::from_server_replies(1),
            CredsspPhase::Negotiate
        );
        assert_eq!(
            CredsspPhase::from_server_replies(2),
            CredsspPhase::Authenticate
        );
        assert_eq!(
            CredsspPhase::from_server_replies(3),
            CredsspPhase::Authenticate
        );
    }

    #[test]
    fn credssp_rejected_is_auth_through_context_and_keeps_the_cause() {
        let err = anyhow::Error::new(CredsspRejected {
            status: FREERDP_WRONG_PASSWORD,
            source: credssp(server_logon_failure(FREERDP_WRONG_PASSWORD)),
        })
        .context("RDP CredSSP / capability exchange failed");
        assert_eq!(classify(&err), SidecarFailureKind::Auth);
        let text = format!("{err:#}");
        assert!(text.contains("0xc00700ea"), "{text}");
    }

    #[test]
    fn auth_error_info_during_finalization_is_auth() {
        for code in AUTH_ERROR_INFO {
            let reason = format!(
                "server returned error info: [Protocol independent error] {}",
                code.description()
            );
            let err = ConnectorError::new("ServerSetErrorInfo", ConnectorErrorKind::Reason(reason));
            assert_eq!(
                classify_connector(err),
                SidecarFailureKind::Auth,
                "{code:?}"
            );
        }
    }

    #[test]
    fn other_connector_errors_are_connect() {
        let denied = ConnectorError::new(
            "ServerSetErrorInfo",
            ConnectorErrorKind::Reason(format!(
                "server returned error info: {}",
                ProtocolIndependentCode::ServerDeniedConnection.description()
            )),
        );
        assert_eq!(classify_connector(denied), SidecarFailureKind::Connect);
        let general = ConnectorError::new("X.224", ConnectorErrorKind::General);
        assert_eq!(classify_connector(general), SidecarFailureKind::Connect);
    }

    /// Plain transport / TLS / size failures — no typed IronRDP error at all —
    /// are connect failures. The old text heuristic matched on "credssp" and
    /// would have called this auth.
    #[test]
    fn untyped_errors_are_connect_even_when_the_text_mentions_credssp() {
        let io = std::io::Error::new(std::io::ErrorKind::ConnectionRefused, "refused");
        let err = anyhow::Error::new(io).context("RDP TCP connect to host:3389 failed");
        assert_eq!(classify(&err), SidecarFailureKind::Connect);
        let err = anyhow::anyhow!("RDP CredSSP / capability exchange failed: logon");
        assert_eq!(classify(&err), SidecarFailureKind::Connect);
    }

    /// A typed TCP dial failure keeps its category through the `anyhow`
    /// context (#5380); the OS error kind decides it, never the text.
    #[test]
    fn tcp_dial_failures_are_typed_by_their_io_kind() {
        use std::io::{Error, ErrorKind};
        let cases = [
            (ErrorKind::ConnectionRefused, SidecarFailureKind::Refused),
            (ErrorKind::HostUnreachable, SidecarFailureKind::Unreachable),
            (
                ErrorKind::NetworkUnreachable,
                SidecarFailureKind::Unreachable,
            ),
            (ErrorKind::TimedOut, SidecarFailureKind::Timeout),
            (ErrorKind::ConnectionReset, SidecarFailureKind::Connect),
        ];
        for (io_kind, expected) in cases {
            let dial = TcpDialFailed::connect(Error::new(io_kind, "boom"));
            let err = anyhow::Error::new(dial).context("RDP TCP connect to host:3389 failed");
            assert_eq!(classify(&err), expected, "{io_kind:?}");
            assert_eq!(failure_state(expected), GraphicalState::ConnectFailed);
        }
        let dns = TcpDialFailed::dns(Error::other("no such host"));
        let err = anyhow::Error::new(dns).context("RDP TCP connect to nowhere:3389 failed");
        assert_eq!(classify(&err), SidecarFailureKind::Dns);
        assert_eq!(
            format!("{err:#}"),
            "RDP TCP connect to nowhere:3389 failed: no such host"
        );
    }

    #[test]
    fn dial_kind_refines_only_transport_categories() {
        assert_eq!(dial_kind(None), SidecarFailureKind::Connect);
        assert_eq!(
            dial_kind(Some(ConnectFailureKind::Busy)),
            SidecarFailureKind::Connect
        );
        assert_eq!(
            dial_kind(Some(ConnectFailureKind::Dns)),
            SidecarFailureKind::Dns
        );
    }

    #[test]
    fn server_logon_rejected_is_auth_through_context() {
        let err = anyhow::Error::new(ServerLogonRejected("privileges".into()));
        assert_eq!(classify(&err), SidecarFailureKind::Auth);
        let wrapped: anyhow::Result<()> = Err(err);
        let wrapped = wrapped.context("session ended").unwrap_err();
        assert_eq!(classify(&wrapped), SidecarFailureKind::Auth);
    }

    #[test]
    fn auth_errinfo_disconnect_is_auth_and_others_are_not() {
        for code in AUTH_ERROR_INFO {
            let reason = GracefulDisconnectReason::Other(format!(
                "[Protocol independent error] {}",
                code.description()
            ));
            assert!(is_auth_disconnect(&reason), "{code:?}");
        }
        let logoff = GracefulDisconnectReason::Other(format!(
            "[Protocol independent error] {}",
            ProtocolIndependentCode::LogoffByUser.description()
        ));
        assert!(!is_auth_disconnect(&logoff));
        assert!(!is_auth_disconnect(
            &GracefulDisconnectReason::ServerInitiated
        ));
        assert!(!is_auth_disconnect(
            &GracefulDisconnectReason::UserInitiated
        ));
    }

    #[test]
    fn failure_state_mirrors_the_kind() {
        assert_eq!(
            failure_state(SidecarFailureKind::Auth),
            GraphicalState::AuthFailed
        );
        assert_eq!(
            failure_state(SidecarFailureKind::Connect),
            GraphicalState::ConnectFailed
        );
        assert_eq!(
            failure_state(SidecarFailureKind::ServerClosed),
            GraphicalState::ServerClosed
        );
        for kind in [
            SidecarFailureKind::Refused,
            SidecarFailureKind::Unreachable,
            SidecarFailureKind::Dns,
        ] {
            assert_eq!(failure_state(kind), GraphicalState::ConnectFailed);
        }
        assert_eq!(
            failure_state(SidecarFailureKind::Protocol),
            GraphicalState::Disconnected
        );
    }

    // ── How the driver loop ended (#4321, #4509) ──────────────────────

    fn errinfo_end(code: ProtocolIndependentCode) -> SessionEnd {
        SessionEnd::Server(GracefulDisconnectReason::Other(format!(
            "[Protocol independent error] {}",
            code.description()
        )))
    }

    #[test]
    fn a_remote_logoff_is_a_typed_server_close_with_its_reason() {
        let code = ProtocolIndependentCode::LogoffByUser;
        assert_eq!(
            end_failure(&errinfo_end(code)),
            Some((
                SidecarFailureKind::ServerClosed,
                code.description().to_string()
            ))
        );
    }

    #[test]
    fn every_deliberate_session_end_code_is_a_server_close() {
        for &code in SERVER_CLOSE_ERROR_INFO {
            let (kind, _) = end_failure(&errinfo_end(code)).expect("typed");
            assert_eq!(kind, SidecarFailureKind::ServerClosed, "{code:?}");
            assert!(!AUTH_ERROR_INFO.contains(&code), "{code:?}");
        }
        // An admin disconnect and an idle timeout are among them.
        assert!(SERVER_CLOSE_ERROR_INFO.contains(&ProtocolIndependentCode::RpcInitiatedDisconnect));
        assert!(SERVER_CLOSE_ERROR_INFO.contains(&ProtocolIndependentCode::IdleTimeout));
    }

    #[test]
    fn a_bare_server_disconnect_stays_an_ordinary_drop() {
        // A restarting server sends a bare Disconnect Provider Ultimatum; the
        // desktop must keep auto-reconnecting through it.
        for reason in [
            GracefulDisconnectReason::ServerInitiated,
            GracefulDisconnectReason::UserInitiated,
            GracefulDisconnectReason::Other("domain disconnected".into()),
        ] {
            assert_eq!(end_failure(&SessionEnd::Server(reason)), None);
        }
    }

    /// The last PDU xrdp 0.10.1 sends for a remote logoff, a rejected password
    /// and a `SIGTERM` of the connection's `xrdp` process — the same bytes in
    /// all three cases (captured against `tests/docker/rdp-server`, #4529).
    const XRDP_DISCONNECT_ULTIMATUM: [u8; 9] =
        [0x03, 0x00, 0x00, 0x09, 0x02, 0xf0, 0x80, 0x21, 0x80];

    /// Evidence for #4529: an xrdp logoff carries nothing that tells it apart
    /// from a server restart — a bare `rn-user-requested` ultimatum, no
    /// `ERRINFO` — so it ends as a plain server disconnect, which stays an
    /// ordinary drop the desktop auto-reconnects from.
    #[test]
    fn an_xrdp_logoff_ultimatum_carries_no_reason_and_stays_an_ordinary_drop() {
        use ironrdp_pdu::mcs::{DisconnectProviderUltimatum, DisconnectReason};
        use ironrdp_pdu::x224::X224;

        let pdu =
            ironrdp_core::decode::<X224<DisconnectProviderUltimatum>>(&XRDP_DISCONNECT_ULTIMATUM)
                .expect("the captured frame is an MCS Disconnect Provider Ultimatum");
        // The only field the ultimatum has, and it is the generic one xrdp uses
        // for every end of session.
        assert_eq!(pdu.0.reason, DisconnectReason::UserRequested);
        // The sidecar maps it to a plain server-initiated end (rdp.rs).
        assert_eq!(
            end_failure(&SessionEnd::Server(
                GracefulDisconnectReason::ServerInitiated
            )),
            None
        );
    }

    #[test]
    fn a_server_fault_code_stays_an_ordinary_drop() {
        let end = errinfo_end(ProtocolIndependentCode::OutOfMemory);
        assert_eq!(end_failure(&end), None);
    }

    #[test]
    fn a_transport_drop_reports_no_failure_so_the_desktop_reconnects() {
        assert_eq!(end_failure(&SessionEnd::Dropped), None);
    }

    #[test]
    fn a_typed_failure_passes_through() {
        let end = SessionEnd::Failed(SidecarFailureKind::Protocol, "bad pdu".into());
        assert_eq!(
            end_failure(&end),
            Some((SidecarFailureKind::Protocol, "bad pdu".into()))
        );
    }

    #[test]
    fn a_process_error_is_a_terminal_protocol_failure_with_its_reason() {
        let SessionEnd::Failed(kind, message) = process_error_end(&"unexpected PDU type 0x42")
        else {
            panic!("a process error must be typed");
        };
        assert_eq!(kind, SidecarFailureKind::Protocol);
        assert!(message.contains("unexpected PDU type 0x42"), "{message}");
        assert!(message.starts_with("The RDP server sent data"), "{message}");
    }

    #[test]
    fn a_reactivation_transport_error_is_an_ordinary_drop() {
        let io = std::io::Error::new(std::io::ErrorKind::ConnectionReset, "reset by peer");
        let err = anyhow::Error::new(io).context("reactivation sequence");
        assert!(matches!(reactivation_end(&err), SessionEnd::Dropped));
    }

    #[test]
    fn a_reactivation_protocol_error_is_terminal_with_its_reason() {
        let err = anyhow::anyhow!("unexpected capability set").context("reactivation sequence");
        let SessionEnd::Failed(kind, message) = reactivation_end(&err) else {
            panic!("a non-transport reactivation failure must be typed");
        };
        assert_eq!(kind, SidecarFailureKind::Protocol);
        assert!(message.contains("unexpected capability set"), "{message}");
    }

    #[test]
    fn a_refused_redirection_is_a_terminal_protocol_failure() {
        let refused = RedirectRefused::Loop {
            target: "rdsh2".to_string(),
        };
        let err = anyhow::Error::new(refused).context("RDP server redirection not followed");
        assert_eq!(classify(&err), SidecarFailureKind::Protocol);
        assert_eq!(failure_state(classify(&err)), GraphicalState::Disconnected);
        assert!(format!("{err:#}").contains("rdsh2"));
    }

    #[test]
    fn a_followed_redirection_reports_no_failure() {
        let end = SessionEnd::Redirected(Box::default());
        assert!(end_failure(&end).is_none());
    }
}
