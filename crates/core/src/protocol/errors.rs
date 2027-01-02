//! Standard and application JSON-RPC 2.0 error codes.

use crate::util::service_cause::ServiceCause;

/// Invalid JSON was received by the server.
pub const PARSE_ERROR: i64 = -32700;

/// The JSON sent is not a valid Request object.
pub const INVALID_REQUEST: i64 = -32600;

/// The method does not exist / is not available.
pub const METHOD_NOT_FOUND: i64 = -32601;

/// Invalid method parameter(s).
pub const INVALID_PARAMS: i64 = -32602;

/// Internal JSON-RPC error.
pub const INTERNAL_ERROR: i64 = -32603;

// Application error codes (termiHub-specific).

/// No session with the given ID.
pub const SESSION_NOT_FOUND: i64 = -32001;

/// Protocol version mismatch.
pub const VERSION_NOT_SUPPORTED: i64 = -32002;

/// Could not create the session.
pub const SESSION_CREATION_FAILED: i64 = -32003;

/// Agent has reached `max_sessions`.
pub const SESSION_LIMIT_REACHED: i64 = -32004;

/// Invalid config values.
pub const INVALID_CONFIGURATION: i64 = -32005;

/// Session exists but has exited.
pub const SESSION_NOT_RUNNING: i64 = -32006;

/// The agent has not been initialized yet (must call `initialize` first).
pub const NOT_INITIALIZED: i64 = -32007;

/// No connection with the given ID.
pub const CONNECTION_NOT_FOUND: i64 = -32008;

/// No folder with the given ID.
pub const FOLDER_NOT_FOUND: i64 = -32009;

/// The file or directory was not found.
pub const FILE_NOT_FOUND: i64 = -32010;

/// Permission denied for the requested file operation.
pub const PERMISSION_DENIED: i64 = -32011;

/// A file operation failed (I/O error, docker exec failure, etc.).
pub const FILE_OPERATION_FAILED: i64 = -32012;

/// File browsing is not supported for this connection type (e.g., serial).
pub const FILE_BROWSING_NOT_SUPPORTED: i64 = -32013;

/// A monitoring operation failed (collection error, SSH failure, etc.).
pub const MONITORING_ERROR: i64 = -32014;

/// An error occurred during agent shutdown.
pub const SHUTDOWN_ERROR: i64 = -32015;

/// A deferred agent update failed to apply (binary swap / re-exec error).
pub const DEFERRED_UPDATE_FAILED: i64 = -32016;

/// An agent-hosted SSH tunnel failed to start (SSH connect or bind error).
pub const TUNNEL_START_FAILED: i64 = -32017;

/// An agent-hosted embedded server (HTTP/FTP/TFTP) failed to start (bad config,
/// port bind failure, or an unknown service type).
pub const SERVICE_START_FAILED: i64 = -32018;

/// A process operation (list / kill) failed (exec error, non-zero kill, etc.).
pub const PROCESS_OPERATION_FAILED: i64 = -32019;

/// Process listing / termination is not supported for this connection type
/// (e.g., serial, telnet).
pub const PROCESS_NOT_SUPPORTED: i64 = -32020;

/// An agent update was refused because its Ed25519 signature is missing,
/// malformed, or does not verify against the agent's compiled-in release key
/// (or the agent was built with the placeholder key) (#3213).
pub const UPDATE_SIGNATURE_REJECTED: i64 = -32021;

/// A streaming `tool.start` was refused: unknown tool, a duplicate or invalid
/// run id, or the agent's concurrent-run limit is reached (#3353).
pub const TOOL_RUN_REJECTED: i64 = -32022;

/// A plain (non-takeover) `connection.attach` was refused because another
/// desktop currently holds the session (single-attach, #3395/#3404). The
/// holder is left undisturbed; only an explicit takeover (`takeover: true`) may
/// evict it. The desktop folds the refused tab to `Evicted` (with Reclaim)
/// instead of treating this as a failure or retrying.
pub const SESSION_HELD_BY_OTHER: i64 = -32023;

/// The user cancelled an SSH keyboard-interactive (OTP / 2FA) prompt the agent
/// relayed while authenticating (#3375). The desktop treats it as a quiet
/// cancel, exactly like a cancelled prompt on a direct SSH connection.
pub const AUTH_CANCELLED: i64 = -32024;

/// An agent-authenticated SSH connection's **second factor** (a user-typed
/// one-time code entered after an earlier factor was accepted) was rejected
/// (#3375, #3376). The saved password was not what failed, so the desktop must
/// keep it.
pub const SECOND_FACTOR_FAILED: i64 = -32025;

/// An agent update RPC (`agent.request_update` / `agent.request_deferred_update`)
/// was refused because it did not carry this agent instance's per-instance
/// update auth token (missing or wrong), or the agent has none configured
/// (#3213). Fails closed: nothing is staged or applied.
pub const UPDATE_UNAUTHORIZED: i64 = -32026;

/// An agent update was refused by the downgrade policy (#3213): the
/// binary is older than the running agent without a matched pin, the pin does
/// not match the requesting desktop's version or the binary's embedded version,
/// or the binary's version cannot be determined.
pub const UPDATE_DOWNGRADE_REFUSED: i64 = -32027;

/// `agent.forward.connect` could not reach its target from the agent host
/// (refused, unresolvable, or timed out) — a desktop port forward (a VNC/RDP
/// connection routed through the agent, #3241) failed to open.
pub const FORWARD_CONNECT_FAILED: i64 = -32028;

/// The `--listen` TCP transport's pre-RPC auth handshake was refused: the
/// first line was not an `auth` request carrying this agent instance's token
/// (missing, malformed, or wrong). The agent closes the connection right after
/// sending it (#3745).
pub const LISTEN_AUTH_REJECTED: i64 = -32029;

/// An exclusive create (`connection.files.write_range` with `create_new`,
/// protocol 0.30.0, #4433) was refused because something already holds the
/// path. Nothing was written: the existing entry is untouched.
pub const FILE_ALREADY_EXISTS: i64 = -32030;

/// A serial line action (`connection.serialLine`, protocol 0.49.0, #6761)
/// reached the session's port and the port refused it (unplugged, driver
/// without the ioctl), or the port is being reopened. The message says which.
pub const SERIAL_LINE_FAILED: i64 = -32031;

/// `connection.serialLine` (protocol 0.49.0, #6761) named a session without a
/// serial line to control: not a serial session, or one whose session daemon
/// was started by an agent that predates serial line control.
pub const SERIAL_LINE_NOT_SUPPORTED: i64 = -32032;

/// A `connection.create` was cancelled while in flight (protocol 0.59.0,
/// #7397): by `request.cancel`, or by `agent.shutdown`, which cancels every
/// connect still in flight — such as one waiting for a one-time code. The
/// half-made connection is gone from the agent host. The desktop shows the
/// connect as cancelled, not as failed. From protocol 0.61.0 (#7429) a
/// `service.start` answers it too when a `service.stop` of its instance, or a
/// newer start of it, cancelled the start in flight: the instance is stopped.
pub const REQUEST_CANCELLED: i64 = -32033;

/// A telnet command (`connection.telnetCommand`, protocol 0.67.0, #9568,
/// #9570) could not be written: the session is not connected or the write to
/// the server failed. The message says which.
pub const TELNET_COMMAND_FAILED: i64 = -32034;

/// `connection.telnetCommand` (protocol 0.67.0, #9568) named a session that
/// cannot send telnet commands: not a telnet session.
pub const TELNET_COMMAND_NOT_SUPPORTED: i64 = -32035;

/// Optional structured `data` of a [`SESSION_CREATION_FAILED`] error from
/// `connection.create` (protocol 0.18.0, #3751).
///
/// Carries the typed [`ConnectFailureKind`](crate::errors::ConnectFailureKind)
/// of a connect that failed inside the agent — notably an agent-hosted SSH or
/// serial session whose session daemon could not connect — so the desktop can
/// show the same per-backend hint as for a direct connection. Purely additive:
/// an older agent sends no `data` (the desktop keeps its generic remote error),
/// and an older desktop ignores the member.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct SessionCreateErrorData {
    /// The failure category, as its stable slug (`timeout`,
    /// `agent_auth_failed`, `not_found`, `permission_denied`, `busy`, and from
    /// 0.19.0 `auth_failed`, #3089).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connect_failure: Option<crate::errors::ConnectFailureKind>,
}

impl SessionCreateErrorData {
    /// Read the connect-failure kind from a JSON-RPC error `data` value.
    ///
    /// Tolerant by design: absent data, a different shape, or a kind slug this
    /// build does not know (sent by a newer agent) all yield `None`, so the
    /// caller falls back to the unclassified error.
    pub fn connect_failure_from(
        data: Option<&serde_json::Value>,
    ) -> Option<crate::errors::ConnectFailureKind> {
        data?
            .get("connect_failure")?
            .as_str()
            .and_then(crate::errors::ConnectFailureKind::from_code)
    }
}

/// Optional structured `data` of a file-operation error (`FILE_NOT_FOUND`,
/// `PERMISSION_DENIED`, `FILE_ALREADY_EXISTS`, `FILE_OPERATION_FAILED`,
/// `FILE_BROWSING_NOT_SUPPORTED`) from a `connection.files.*` method
/// (protocol 0.47.0, #6611).
///
/// Carries the failure's [`FileErrorKind`](crate::errors::FileErrorKind) as
/// its slug, so a disk-full, is-a-folder, too-large or timed-out failure on
/// an agent host keeps its cause although it shares the generic
/// `FILE_OPERATION_FAILED` code. Purely additive: the code and message are
/// unchanged, so an older desktop sees exactly what it did before; an older
/// agent sends no `data`, and the desktop types the failure by its code.
pub struct FileErrorData;

impl FileErrorData {
    /// The `data` member for a failure of `kind`.
    pub fn for_kind(kind: crate::errors::FileErrorKind) -> serde_json::Value {
        serde_json::json!({ "file_failure": kind.code() })
    }

    /// Read the file-failure kind from a JSON-RPC error `data` value.
    ///
    /// Tolerant by design: absent data, a different shape, or a slug this
    /// build does not know (sent by a newer agent) all yield `None`, so the
    /// caller falls back to typing the failure by its error code.
    pub fn file_failure_from(
        data: Option<&serde_json::Value>,
    ) -> Option<crate::errors::FileErrorKind> {
        data?
            .get("file_failure")?
            .as_str()
            .and_then(crate::errors::FileErrorKind::from_code)
    }
}

/// Optional structured `data` of a failed `tool.run` (protocol 0.50.0,
/// #6846): the failure's [`ToolError::code`](crate::tool::ToolError::code)
/// slug under `tool_failure` — `dns`, `timeout`, `unreachable`,
/// `permission_denied`, `refused`, `invalid_params` or `cancelled`.
///
/// Purely additive: the error code and message are unchanged, so an older
/// desktop sees what it did before; an older agent sends no `data`, and the
/// desktop types the failure by its text.
pub struct ToolErrorData;

impl ToolErrorData {
    /// The `data` member for a failure with slug `code`.
    pub fn for_code(code: &str) -> serde_json::Value {
        serde_json::json!({ "tool_failure": code })
    }

    /// Read the tool-failure slug from a JSON-RPC error `data` value. Absent
    /// data or a different shape yield `None`.
    pub fn tool_failure_from(data: Option<&serde_json::Value>) -> Option<&str> {
        data?.get("tool_failure")?.as_str()
    }
}

/// Optional structured `data` of a [`SERVICE_START_FAILED`] or
/// [`TUNNEL_START_FAILED`] error whose listener could not open on the agent
/// host.
///
/// - A port that is free there now, under `free_port`, for the row to offer
///   instead (its Use-port remedy; protocol 0.65.0, #9051).
/// - Why it could not open, under `cause` (protocol 0.69.0, #10161): the wire
///   name of a [`ServiceCause`], `portInUse`, `portPrivileged` or
///   `addressGone`.
///
/// Purely additive: the code and message are unchanged, so an older desktop
/// sees what it did before; an older agent sends no `cause`, and a `free_port`
/// alone means the port is taken.
pub struct PortInUseErrorData;

impl PortInUseErrorData {
    /// The `data` member for a taken port with `free_port` free instead.
    pub fn for_free_port(free_port: u16) -> serde_json::Value {
        serde_json::json!({ "free_port": free_port })
    }

    /// The `data` member for a listener that could not open for `cause`, with
    /// `free_port` free instead when there is one (#10161).
    pub fn for_cause(cause: ServiceCause, free_port: Option<u16>) -> serde_json::Value {
        let mut data = serde_json::json!({ "cause": cause });
        if let Some(port) = free_port {
            data["free_port"] = port.into();
        }
        data
    }

    /// Read the cause from a JSON-RPC error `data` value. Absent data, a
    /// different shape or a cause of a newer build yield `None`.
    pub fn cause_from(data: Option<&serde_json::Value>) -> Option<ServiceCause> {
        serde_json::from_value(data?.get("cause")?.clone())
            .ok()
            .filter(|cause| *cause != ServiceCause::Other)
    }

    /// Read the free port from a JSON-RPC error `data` value. Absent data, a
    /// different shape or a number that is no port yield `None`.
    pub fn free_port_from(data: Option<&serde_json::Value>) -> Option<u16> {
        data?
            .get("free_port")?
            .as_u64()
            .and_then(|port| u16::try_from(port).ok())
            .filter(|&port| port != 0)
    }
}

/// Why an agent refused an update RPC (#7126), read from the JSON-RPC error
/// code it answered with. Each has a stable slug the desktop carries to the
/// frontend as the IPC error code, so the update strip and the Update agent
/// dialog name the refusal instead of showing the agent's own text. A refused
/// signature stays apart from the others: it is the security failure.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateRefusal {
    /// [`UPDATE_SIGNATURE_REJECTED`]: the binary is not a genuine signed
    /// termiHub build. Nothing was staged or applied.
    SignatureRejected,
    /// [`UPDATE_DOWNGRADE_REFUSED`]: the binary is older than the running
    /// agent without a matching pin.
    DowngradeRefused,
    /// [`UPDATE_UNAUTHORIZED`]: the request lacked this agent instance's
    /// update auth token.
    Unauthorized,
}

impl UpdateRefusal {
    /// Every refusal, for exhaustive mapping tests.
    pub const ALL: [Self; 3] = [
        Self::SignatureRejected,
        Self::DowngradeRefused,
        Self::Unauthorized,
    ];

    /// The refusal an agent's JSON-RPC error `code` names, if it is one.
    pub fn from_rpc_code(code: i64) -> Option<Self> {
        match code {
            UPDATE_SIGNATURE_REJECTED => Some(Self::SignatureRejected),
            UPDATE_DOWNGRADE_REFUSED => Some(Self::DowngradeRefused),
            UPDATE_UNAUTHORIZED => Some(Self::Unauthorized),
            _ => None,
        }
    }

    /// The JSON-RPC error code the agent answers with.
    pub fn rpc_code(self) -> i64 {
        match self {
            Self::SignatureRejected => UPDATE_SIGNATURE_REJECTED,
            Self::DowngradeRefused => UPDATE_DOWNGRADE_REFUSED,
            Self::Unauthorized => UPDATE_UNAUTHORIZED,
        }
    }

    /// The stable machine slug (`update_signature_rejected`, …).
    pub fn code(self) -> &'static str {
        match self {
            Self::SignatureRejected => "update_signature_rejected",
            Self::DowngradeRefused => "update_downgrade_refused",
            Self::Unauthorized => "update_unauthorized",
        }
    }

    /// The refusal a slug from [`code`](Self::code) names, if any.
    pub fn from_code(slug: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|r| r.code() == slug)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn update_refusals_round_trip_their_rpc_code_and_slug() {
        for refusal in UpdateRefusal::ALL {
            assert_eq!(
                UpdateRefusal::from_rpc_code(refusal.rpc_code()),
                Some(refusal)
            );
            assert_eq!(UpdateRefusal::from_code(refusal.code()), Some(refusal));
        }
        assert_eq!(UpdateRefusal::from_rpc_code(DEFERRED_UPDATE_FAILED), None);
        assert_eq!(UpdateRefusal::from_code("remote_error"), None);
    }

    #[test]
    fn tool_error_data_round_trips_its_slug() {
        let data = ToolErrorData::for_code("dns");
        assert_eq!(data, serde_json::json!({ "tool_failure": "dns" }));
        assert_eq!(ToolErrorData::tool_failure_from(Some(&data)), Some("dns"));
        assert_eq!(ToolErrorData::tool_failure_from(None), None);
        let other = serde_json::json!({ "file_failure": "disk_full" });
        assert_eq!(ToolErrorData::tool_failure_from(Some(&other)), None);
    }

    #[test]
    fn error_codes_are_negative() {
        let codes = [
            PARSE_ERROR,
            INVALID_REQUEST,
            METHOD_NOT_FOUND,
            INVALID_PARAMS,
            INTERNAL_ERROR,
            SESSION_NOT_FOUND,
            VERSION_NOT_SUPPORTED,
            SESSION_CREATION_FAILED,
            SESSION_LIMIT_REACHED,
            INVALID_CONFIGURATION,
            SESSION_NOT_RUNNING,
            NOT_INITIALIZED,
            CONNECTION_NOT_FOUND,
            FOLDER_NOT_FOUND,
            FILE_NOT_FOUND,
            PERMISSION_DENIED,
            FILE_OPERATION_FAILED,
            FILE_BROWSING_NOT_SUPPORTED,
            MONITORING_ERROR,
            SHUTDOWN_ERROR,
            DEFERRED_UPDATE_FAILED,
            TUNNEL_START_FAILED,
            SERVICE_START_FAILED,
            PROCESS_OPERATION_FAILED,
            PROCESS_NOT_SUPPORTED,
            UPDATE_SIGNATURE_REJECTED,
            TOOL_RUN_REJECTED,
            SESSION_HELD_BY_OTHER,
            AUTH_CANCELLED,
            SECOND_FACTOR_FAILED,
            UPDATE_UNAUTHORIZED,
            UPDATE_DOWNGRADE_REFUSED,
            FORWARD_CONNECT_FAILED,
            LISTEN_AUTH_REJECTED,
            FILE_ALREADY_EXISTS,
            SERIAL_LINE_FAILED,
            SERIAL_LINE_NOT_SUPPORTED,
            REQUEST_CANCELLED,
            TELNET_COMMAND_FAILED,
            TELNET_COMMAND_NOT_SUPPORTED,
        ];
        for code in codes {
            assert!(code < 0, "Error code {code} should be negative");
        }
    }

    /// No two distinct errors may share a code (#3745: the `--listen`
    /// handshake rejection used to reuse `UPDATE_SIGNATURE_REJECTED`'s).
    #[test]
    fn application_codes_are_unique() {
        let mut codes = vec![
            SESSION_NOT_FOUND,
            VERSION_NOT_SUPPORTED,
            SESSION_CREATION_FAILED,
            SESSION_LIMIT_REACHED,
            INVALID_CONFIGURATION,
            SESSION_NOT_RUNNING,
            NOT_INITIALIZED,
            CONNECTION_NOT_FOUND,
            FOLDER_NOT_FOUND,
            FILE_NOT_FOUND,
            PERMISSION_DENIED,
            FILE_OPERATION_FAILED,
            FILE_BROWSING_NOT_SUPPORTED,
            MONITORING_ERROR,
            SHUTDOWN_ERROR,
            DEFERRED_UPDATE_FAILED,
            TUNNEL_START_FAILED,
            SERVICE_START_FAILED,
            PROCESS_OPERATION_FAILED,
            PROCESS_NOT_SUPPORTED,
            UPDATE_SIGNATURE_REJECTED,
            TOOL_RUN_REJECTED,
            SESSION_HELD_BY_OTHER,
            AUTH_CANCELLED,
            SECOND_FACTOR_FAILED,
            UPDATE_UNAUTHORIZED,
            UPDATE_DOWNGRADE_REFUSED,
            FORWARD_CONNECT_FAILED,
            LISTEN_AUTH_REJECTED,
            FILE_ALREADY_EXISTS,
            SERIAL_LINE_FAILED,
            SERIAL_LINE_NOT_SUPPORTED,
            REQUEST_CANCELLED,
            TELNET_COMMAND_FAILED,
            TELNET_COMMAND_NOT_SUPPORTED,
        ];
        let n = codes.len();
        codes.sort_unstable();
        codes.dedup();
        assert_eq!(codes.len(), n, "application error codes must be unique");
    }

    #[test]
    fn standard_codes_in_json_rpc_range() {
        // Standard JSON-RPC codes are in -32768..-32000
        let standard = [
            PARSE_ERROR,
            INVALID_REQUEST,
            METHOD_NOT_FOUND,
            INVALID_PARAMS,
            INTERNAL_ERROR,
        ];
        for code in standard {
            assert!(
                (-32768..=-32000).contains(&code),
                "Standard code {code} should be in -32768..-32000"
            );
        }
    }

    #[test]
    fn application_codes_in_expected_range() {
        let app_codes = [
            SESSION_NOT_FOUND,
            VERSION_NOT_SUPPORTED,
            SESSION_CREATION_FAILED,
            SESSION_LIMIT_REACHED,
            INVALID_CONFIGURATION,
            SESSION_NOT_RUNNING,
            NOT_INITIALIZED,
            CONNECTION_NOT_FOUND,
            FOLDER_NOT_FOUND,
            FILE_NOT_FOUND,
            PERMISSION_DENIED,
            FILE_OPERATION_FAILED,
            FILE_BROWSING_NOT_SUPPORTED,
            MONITORING_ERROR,
            SHUTDOWN_ERROR,
            DEFERRED_UPDATE_FAILED,
            PROCESS_OPERATION_FAILED,
            PROCESS_NOT_SUPPORTED,
            UPDATE_SIGNATURE_REJECTED,
            TOOL_RUN_REJECTED,
            SESSION_HELD_BY_OTHER,
            AUTH_CANCELLED,
            SECOND_FACTOR_FAILED,
            UPDATE_UNAUTHORIZED,
            UPDATE_DOWNGRADE_REFUSED,
            FORWARD_CONNECT_FAILED,
            LISTEN_AUTH_REJECTED,
            FILE_ALREADY_EXISTS,
            SERIAL_LINE_FAILED,
            SERIAL_LINE_NOT_SUPPORTED,
            REQUEST_CANCELLED,
            TELNET_COMMAND_FAILED,
            TELNET_COMMAND_NOT_SUPPORTED,
        ];
        for code in app_codes {
            assert!(
                (-32099..=-32000).contains(&code),
                "Application code {code} should be in -32099..-32000"
            );
        }
    }

    /// The file error data carries the kind's slug under `file_failure` and
    /// parses tolerantly (#6611).
    #[test]
    fn file_error_data_carries_the_kind_tolerantly() {
        use crate::errors::FileErrorKind;
        let json = FileErrorData::for_kind(FileErrorKind::DiskFull);
        assert_eq!(json, serde_json::json!({ "file_failure": "disk_full" }));
        for kind in FileErrorKind::ALL {
            assert_eq!(
                FileErrorData::file_failure_from(Some(&FileErrorData::for_kind(kind))),
                Some(kind)
            );
        }
        assert_eq!(FileErrorData::file_failure_from(None), None);
        let unknown = serde_json::json!({ "file_failure": "from_the_future" });
        assert_eq!(FileErrorData::file_failure_from(Some(&unknown)), None);
        let other_shape = serde_json::json!({ "connect_failure": "busy" });
        assert_eq!(FileErrorData::file_failure_from(Some(&other_shape)), None);
        let not_a_string = serde_json::json!({ "file_failure": 7 });
        assert_eq!(FileErrorData::file_failure_from(Some(&not_a_string)), None);
    }

    /// The error data round-trips the kind under `connect_failure`, omits it
    /// when absent, and parses tolerantly (#3751).
    #[test]
    fn session_create_error_data_carries_the_kind_tolerantly() {
        use crate::errors::ConnectFailureKind;
        let data = SessionCreateErrorData {
            connect_failure: Some(ConnectFailureKind::Busy),
        };
        let json = serde_json::to_value(&data).expect("serialize");
        assert_eq!(json, serde_json::json!({ "connect_failure": "busy" }));
        assert_eq!(
            SessionCreateErrorData::connect_failure_from(Some(&json)),
            Some(ConnectFailureKind::Busy)
        );

        let empty = serde_json::to_value(SessionCreateErrorData::default()).expect("serialize");
        assert_eq!(empty, serde_json::json!({}));
        assert_eq!(
            SessionCreateErrorData::connect_failure_from(Some(&empty)),
            None
        );
        assert_eq!(SessionCreateErrorData::connect_failure_from(None), None);
        let unknown = serde_json::json!({ "connect_failure": "from_the_future" });
        assert_eq!(
            SessionCreateErrorData::connect_failure_from(Some(&unknown)),
            None
        );
        let other_shape = serde_json::json!({ "session_id": "s1" });
        assert_eq!(
            SessionCreateErrorData::connect_failure_from(Some(&other_shape)),
            None
        );
    }

    /// A taken port's free one round-trips; anything else reads as none (#9051).
    #[test]
    fn a_free_port_rides_the_error_data() {
        let data = PortInUseErrorData::for_free_port(2122);
        assert_eq!(data, serde_json::json!({ "free_port": 2122 }));
        assert_eq!(PortInUseErrorData::free_port_from(Some(&data)), Some(2122));
        assert_eq!(PortInUseErrorData::free_port_from(None), None);
        for other in [
            serde_json::json!({}),
            serde_json::json!({ "free_port": 0 }),
            serde_json::json!({ "free_port": 70000 }),
            serde_json::json!({ "free_port": "2122" }),
            serde_json::json!({ "file_failure": "disk_full" }),
        ] {
            assert_eq!(
                PortInUseErrorData::free_port_from(Some(&other)),
                None,
                "{other}"
            );
        }
    }

    /// Why a listener could not open rides the data beside the port to offer
    /// (#10161); a cause of a newer build or none reads as none.
    #[test]
    fn a_bind_cause_rides_the_error_data() {
        let data = PortInUseErrorData::for_cause(ServiceCause::PortPrivileged, Some(8080));
        assert_eq!(
            data,
            serde_json::json!({ "cause": "portPrivileged", "free_port": 8080 })
        );
        assert_eq!(
            PortInUseErrorData::cause_from(Some(&data)),
            Some(ServiceCause::PortPrivileged)
        );
        assert_eq!(PortInUseErrorData::free_port_from(Some(&data)), Some(8080));
        let gone = PortInUseErrorData::for_cause(ServiceCause::AddressGone, None);
        assert_eq!(gone, serde_json::json!({ "cause": "addressGone" }));
        assert_eq!(
            PortInUseErrorData::cause_from(Some(&gone)),
            Some(ServiceCause::AddressGone)
        );
        assert_eq!(PortInUseErrorData::free_port_from(Some(&gone)), None);
        for other in [
            serde_json::json!({ "free_port": 2122 }),
            serde_json::json!({ "cause": "diskFull" }),
            serde_json::json!({ "cause": 7 }),
        ] {
            assert_eq!(
                PortInUseErrorData::cause_from(Some(&other)),
                None,
                "{other}"
            );
        }
        assert_eq!(PortInUseErrorData::cause_from(None), None);
    }
}
