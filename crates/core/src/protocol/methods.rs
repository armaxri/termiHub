//! JSON-RPC request/response DTOs and method-name constants for the termiHub
//! desktop↔agent protocol.
//!
//! This is the single shared home for the wire types and the method
//! names: both the agent (dispatch side) and the desktop (`src-tauri`,
//! call side) depend on `termihub-core`, so the structs and the `&str` method
//! constants are defined once here and referenced from both. The agent crate
//! re-exports this module (`termihub_agent::protocol::methods`) for backwards
//! compatibility with existing `crate::protocol::methods::*` paths.
//!
//! The serialized wire shape is authoritative — the serde attributes here are
//! the contract. See `docs/remote-protocol.md`.

use crate::config::{DockerConfig, EnvVar, SerialConfig, SshConfig, VolumeMount};
pub use crate::connection::ConnectionTypeInfo;
use crate::connection::{
    AutoLoginFailure, SerialLineAction, SerialLineState, SessionEndCause, SshNegotiatedAlgorithms,
    TelnetCommand,
};
use crate::monitoring::{
    KillSignal, MonitorStatus, MonitorStatusReason, ProcessInfo, ProcessSortKey, SystemStats,
};
use crate::service::ServiceStatus;
#[cfg(feature = "ssh")]
use crate::tunnel::config::{
    DynamicForwardConfig, LocalForwardConfig, RemoteForwardConfig, TunnelStats,
};
#[cfg(feature = "ssh")]
use crate::tunnel::ReachableFrom;
use serde::{Deserialize, Serialize};
use serde_json::Value;
// Re-exported for shell/session modules and test access on all platforms.
pub use crate::config::ShellConfig;
pub use crate::files::FileEntry;

// Type aliases for renamed types — minimises churn in consumer files.
pub type SerialSessionConfig = SerialConfig;
pub type DockerSessionConfig = DockerConfig;
pub type SshSessionConfig = SshConfig;
pub type DockerEnvVar = EnvVar;
pub type DockerVolumeMount = VolumeMount;

// ── Method-name constants ────────────────────────────────────────────
//
// Single source of truth for the JSON-RPC method strings, referenced by the
// agent dispatch (registration) and the desktop call sites so the two cannot
// drift. The values are the exact wire strings; `method_name_values_are_stable`
// locks each one. Notification method names (agent → desktop) live here too, so
// emitters and listeners share one spelling.
//
// `AGENT_UPDATE_PENDING` and `AGENT_UPDATE_AVAILABLE` are defined further down
// alongside their notification payloads.

/// Handshake method establishing protocol version and capabilities.
pub const INITIALIZE: &str = "initialize";

// Live session lifecycle (transient sessions on the agent).
pub const CONNECTION_CREATE: &str = "connection.create";
pub const CONNECTION_LIST: &str = "connection.list";
/// Every session running on the agent host for this user — including ones held
/// by another desktop or by nobody — with who controls each (#3369). Added
/// append-only: an older agent answers "method not found".
pub const CONNECTION_LIST_HOST_SESSIONS: &str = "connection.list_host_sessions";
pub const CONNECTION_ATTACH: &str = "connection.attach";
pub const CONNECTION_DETACH: &str = "connection.detach";
pub const CONNECTION_WRITE: &str = "connection.write";
pub const CONNECTION_RESIZE: &str = "connection.resize";
/// Pause or resume one agent-hosted session's output stream (protocol
/// 0.27.0, #4416). Sent only to an agent advertising
/// [`Capabilities::output_flow`].
pub const CONNECTION_OUTPUT_FLOW: &str = "connection.output_flow";
pub const CONNECTION_CLOSE: &str = "connection.close";
pub const CONNECTION_TYPES: &str = "connection.types";
pub const SESSION_GET_BUFFER: &str = "session.getBuffer";

// Connection-scoped file browsing.
pub const CONNECTION_FILES_LIST: &str = "connection.files.list";
pub const CONNECTION_FILES_READ: &str = "connection.files.read";
pub const CONNECTION_FILES_WRITE: &str = "connection.files.write";
pub const CONNECTION_FILES_DELETE: &str = "connection.files.delete";
pub const CONNECTION_FILES_RENAME: &str = "connection.files.rename";
pub const CONNECTION_FILES_STAT: &str = "connection.files.stat";
pub const CONNECTION_FILES_MKDIR: &str = "connection.files.mkdir";
pub const CONNECTION_FILES_SET_PERMISSIONS: &str = "connection.files.set_permissions";
pub const CONNECTION_FILES_SET_OWNER: &str = "connection.files.set_owner";
pub const CONNECTION_FILES_CREATE_SYMLINK: &str = "connection.files.create_symlink";
pub const CONNECTION_FILES_COPY: &str = "connection.files.copy";
/// Read a bounded slice of a file at an offset (protocol 0.26.0, #3587).
pub const CONNECTION_FILES_READ_RANGE: &str = "connection.files.read_range";
/// Write a slice of a file at an offset (protocol 0.26.0, #3587).
pub const CONNECTION_FILES_WRITE_RANGE: &str = "connection.files.write_range";
/// Resolve a path to its real spelling on the agent host (protocol 0.36.0,
/// #5333).
pub const CONNECTION_FILES_REALPATH: &str = "connection.files.realpath";
/// Shorten a file to a given length, never extending it (protocol 0.41.0,
/// #5736).
pub const CONNECTION_FILES_TRUNCATE: &str = "connection.files.truncate";

// Connection-scoped system monitoring.
pub const CONNECTION_MONITORING_SUBSCRIBE: &str = "connection.monitoring.subscribe";
pub const CONNECTION_MONITORING_UNSUBSCRIBE: &str = "connection.monitoring.unsubscribe";

// Connection-scoped process listing + termination.
pub const CONNECTION_PROCESSES_LIST: &str = "connection.processes.list";
pub const CONNECTION_PROCESSES_KILL: &str = "connection.processes.kill";

/// The algorithms a held SSH session's transport negotiated (protocol 0.44.0,
/// #5896), for the desktop's "Connection security" popover.
pub const CONNECTION_SSH_ALGORITHMS: &str = "connection.sshAlgorithms";

/// The DTR / RTS levels of a held serial session (protocol 0.49.0, #6761),
/// for the serial rows of the desktop's terminal menus.
pub const CONNECTION_SERIAL_LINE_STATE: &str = "connection.serialLineState";

/// Send a BREAK, set DTR / RTS or pulse DTR on a held serial session
/// (protocol 0.49.0, #6761).
pub const CONNECTION_SERIAL_LINE: &str = "connection.serialLine";

/// Send a telnet command (RFC 854) on a held telnet session: a break
/// (`IAC BRK`, #9568) or an Are You There (`IAC AYT`, #9570), protocol
/// 0.67.0, announced by [`Capabilities::telnet_commands`].
pub const CONNECTION_TELNET_COMMAND: &str = "connection.telnetCommand";

// Saved connection & folder CRUD (agent-hosted connection store).
pub const CONNECTIONS_LIST: &str = "connections.list";
pub const CONNECTIONS_CREATE: &str = "connections.create";
pub const CONNECTIONS_UPDATE: &str = "connections.update";
pub const CONNECTIONS_DELETE: &str = "connections.delete";
pub const CONNECTIONS_FOLDERS_CREATE: &str = "connections.folders.create";
pub const CONNECTIONS_FOLDERS_UPDATE: &str = "connections.folders.update";
pub const CONNECTIONS_FOLDERS_DELETE: &str = "connections.folders.delete";

// Agent lifecycle / coordination.
pub const HEALTH_CHECK: &str = "health.check";
pub const AGENT_LIST_CONNECTIONS: &str = "agent.list_connections";
pub const AGENT_SHUTDOWN: &str = "agent.shutdown";
pub const AGENT_SETTINGS_UPDATE: &str = "agent.settingsUpdate";
pub const AGENT_REQUEST_UPDATE: &str = "agent.request_update";
pub const AGENT_REQUEST_DEFERRED_UPDATE: &str = "agent.request_deferred_update";
/// Cancel the wait for a deferred update (protocol 0.54.0, #7126): the staged
/// update stays staged but the last session closing no longer applies it. An
/// older agent answers "method not found".
pub const AGENT_CANCEL_DEFERRED_UPDATE: &str = "agent.cancel_deferred_update";
/// List the agent's own local crash reports (#3574). Added
/// append-only: an older agent answers "method not found".
pub const AGENT_CRASH_REPORTS_LIST: &str = "agent.crash_reports.list";
/// Read one of the agent's crash reports by a name from the listing (#3574).
pub const AGENT_CRASH_REPORTS_READ: &str = "agent.crash_reports.read";
/// List the agent's own per-process log files (#4519, protocol 0.32.0). An
/// older agent answers "method not found".
pub const AGENT_LOGS_LIST: &str = "agent.logs.list";
/// Read one of the agent's log files by a name from the listing (#4519).
pub const AGENT_LOGS_READ: &str = "agent.logs.read";

// ssh-agent relay (#1727). `data`/`close` are used both as desktop→agent
// requests and as agent→desktop notifications; `open` is notification-only.
pub const AGENT_FORWARD_OPEN: &str = "agent.forward.open";
pub const AGENT_FORWARD_DATA: &str = "agent.forward.data";
pub const AGENT_FORWARD_CLOSE: &str = "agent.forward.close";
/// Desktop → agent request (#3241): open a TCP stream from the agent host to a
/// `host:port` target and relay it over the same `agent.forward.data` /
/// `agent.forward.close` stream protocol. Carries a desktop-side port forward
/// (a VNC/RDP connection routed through the agent). An older agent answers
/// "method not found".
pub const AGENT_FORWARD_CONNECT: &str = "agent.forward.connect";
/// Both directions (protocol 0.28.0, #4284): the receiver of a flow-controlled
/// port-forward stream handed `bytes` more of it to their consumer, returning
/// that much window credit to the sender. Desktop → agent as a request, agent →
/// desktop as a notification. Used only on a stream whose
/// `agent.forward.connect` granted a window ([`AgentForwardConnectResult`]).
pub const AGENT_FORWARD_ACK: &str = "agent.forward.ack";

// Agent-hosted tunnel forwarding (#2185).
pub const TUNNEL_START: &str = "tunnel.start";
pub const TUNNEL_STOP: &str = "tunnel.stop";
pub const TUNNEL_STATUS: &str = "tunnel.status";

// Agent-hosted embedded servers / tool substrate (#2192, #2148).
pub const SERVICE_LIST: &str = "service.list";
pub const SERVICE_START: &str = "service.start";
pub const SERVICE_STOP: &str = "service.stop";
pub const SERVICE_PAUSE: &str = "service.pause";
pub const SERVICE_RESUME: &str = "service.resume";
pub const SERVICE_STATUS: &str = "service.status";
/// Read an agent-hosted embedded server's access log + detailed stats (#3453).
/// Added append-only and gated on the `embeddedServerActivity` capability.
pub const EMBEDDED_SERVER_ACTIVITY: &str = "embedded_server.activity";
/// Clear an agent-hosted embedded server's access log + counters (#3453).
pub const EMBEDDED_SERVER_CLEAR_ACTIVITY: &str = "embedded_server.clear_activity";
/// List the containers of the **agent host's** container runtime, for the
/// Docker connection editor's picker on agent-hosted Docker connections
/// (#3424). Params: [`DockerListContainersParams`]; result:
/// [`DockerListContainersResult`]. Added append-only in protocol 0.14.0: an
/// older agent answers "method not found" and the desktop falls back to a typed
/// container name/ID.
pub const DOCKER_LIST_CONTAINERS: &str = "docker.list_containers";
/// List the serial ports of the **agent host**, freshly enumerated, so the
/// connection editor's Port field of an agent-hosted serial connection picks up
/// plug / unplug while it is visible (#5069). No params; result:
/// [`SerialListPortsResult`]. Added append-only in protocol 0.34.0 with the
/// [`Capabilities::serial_port_rescan`] flag: the desktop calls it only on an
/// agent that advertises the flag and keeps the `availableSerialPorts`
/// snapshot of `initialize` for an older one.
pub const SERIAL_LIST_PORTS: &str = "serial.list_ports";
/// List the **agent host's** IPv4 network addresses (#6086), so a file server
/// on it can be opened on one of them by choosing rather than typing. No
/// params; result: [`HostAddressesResult`]. Added append-only in protocol
/// 0.46.0 with the [`Capabilities::host_addresses`] flag: the desktop calls it
/// only on an agent that advertises the flag and lets the address be typed for
/// an older one.
pub const HOST_ADDRESSES: &str = "host.addresses";
pub const TOOL_LIST: &str = "tool.list";
pub const TOOL_RUN: &str = "tool.run";
/// Start a streaming tool run (#3353): returns at once; results arrive as
/// [`TOOL_EVENT`] notifications and the run ends with one [`TOOL_DONE`].
pub const TOOL_START: &str = "tool.start";
/// Cancel a streaming tool run started with [`TOOL_START`] (#3353).
pub const TOOL_CANCEL: &str = "tool.cancel";
/// Notification (agent → desktop): a batch of streamed events of one run.
pub const TOOL_EVENT: &str = "tool.event";
/// Notification (agent → desktop): a streaming run finished (exactly once).
pub const TOOL_DONE: &str = "tool.done";
/// Notification (agent → desktop): an SSH connection the **agent** authenticates
/// needs a keyboard-interactive (OTP / 2FA / PAM) round answered by the user
/// (#3375). Params: [`KbdInteractivePromptNotification`]. Sent only to a desktop
/// that advertised [`ClientCapabilities::keyboard_interactive_prompts`].
pub const SSH_KEYBOARD_INTERACTIVE_PROMPT: &str = "ssh.keyboard_interactive.prompt";
/// Request (desktop → agent): answer (or cancel) a
/// [`SSH_KEYBOARD_INTERACTIVE_PROMPT`] round (#3375). Params:
/// [`KbdInteractiveRespondParams`]; result: [`KbdInteractiveRespondResult`].
pub const SSH_KEYBOARD_INTERACTIVE_RESPOND: &str = "ssh.keyboard_interactive.respond";
/// Notification (agent → desktop): a prompt is no longer awaited — it timed
/// out, or the connect that asked was abandoned (#3375). Params:
/// [`KbdInteractiveClosedNotification`]. The desktop closes the dialog.
pub const SSH_KEYBOARD_INTERACTIVE_CLOSED: &str = "ssh.keyboard_interactive.closed";
/// Request (desktop → agent): cancel a [`CONNECTION_CREATE`] still in flight,
/// named by its JSON-RPC request id (protocol 0.59.0, #7397). Params:
/// [`RequestCancelParams`]; result: [`RequestCancelResult`]. The agent tears
/// the half-made connection down — its session daemon, its prompt relay, its
/// reserved slot — and answers the create with
/// [`REQUEST_CANCELLED`](super::errors::REQUEST_CANCELLED). Sent only to an
/// agent that advertises [`Capabilities::request_cancel`].
pub const REQUEST_CANCEL: &str = "request.cancel";

// Notification methods (agent → desktop; no id, no response).
pub const CONNECTION_OUTPUT: &str = "connection.output";
pub const CONNECTION_EXIT: &str = "connection.exit";
/// A session this worker was attached to was **taken over** by another desktop
/// (single-attach): the daemon evicted this worker's connection because a
/// different worker attached with takeover intent, or — at worker start-up — the
/// session was found held by another live worker. Params:
/// `{ "session_id": String, "reason": "takeover" | "heldByPeer" }`. The session is
/// still alive; the desktop folds an explicit `Evicted` state (never an automatic
/// reconnect) and offers **Reclaim** (`connection.attach` with `takeover: true`).
/// Append-only: an older desktop ignores the unknown notification.
pub const CONNECTION_EVICTED: &str = "connection.evicted";
/// A hosted session became **files-only** (#4081): its SSH host refused the
/// interactive shell but SFTP works, so the session stays up for the file
/// browser and editor instead of ending. Params:
/// [`ConnectionFilesOnlyNotification`]. Sent at most once per attach — again on
/// every later attach of a session that is still files-only. Additive (0.25.0):
/// an older agent never sends it, an older desktop ignores it.
pub const CONNECTION_FILES_ONLY: &str = "connection.filesOnly";
/// A hosted session's prompt-driven auto-login **gave up** (#8761): a telnet
/// device rejected the credentials, or a login or password prompt did not
/// appear in time. The session stays open for a manual sign-in. Params:
/// [`ConnectionAutoLoginFailureNotification`]; never the password. Sent at
/// most once per attach — again on every later attach of the session.
/// Additive (0.64.0): an older agent never sends it, an older desktop ignores
/// it.
pub const CONNECTION_AUTO_LOGIN_FAILURE: &str = "connection.autoLoginFailure";
/// A hosted session is reopening its backend in place after it dropped (#5396):
/// today an agent-hosted serial port whose USB adapter was unplugged. Params:
/// [`ConnectionReconnectNotification`]. The session stays the same session
/// while the agent retries on the shared reconnect policy; the desktop shows
/// the attempts, the reason and the give-up on the tab. Additive (0.37.0): an
/// older agent never sends it (its session ends on a drop, as before), and an
/// older desktop ignores it.
pub const CONNECTION_RECONNECT: &str = "connection.reconnect";
pub const CONNECTION_MONITORING_DATA: &str = "connection.monitoring.data";
/// A monitored host's collect-loop status changed (#3321). Optional: older
/// agents never send it, older desktops ignore it.
pub const CONNECTION_MONITORING_STATUS: &str = "connection.monitoring.status";

// ── initialize ──────────────────────────────────────────────────────

/// Runtime behaviour preferences sent by the desktop on connect.
///
/// `Serialize` is used by the desktop, which converts its own persisted
/// `AgentSettings` into this wire DTO when it builds [`InitializeParams`]
/// (#3226). `defaultShell` is omitted when unset, matching the
/// desktop's historical wire shape.
///
/// [`Default`] matches the serde field defaults, so an `initialize` without
/// `agentSettings` keeps every feature on (the agent refuses a Docker session
/// only while `enableDocker` is `false`, #9472).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSettings {
    #[serde(default = "default_true")]
    pub enable_monitoring: bool,
    #[serde(default = "default_true")]
    pub enable_file_browser: bool,
    #[serde(default = "default_true")]
    pub enable_docker: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_shell: Option<String>,
    #[serde(default)]
    pub starting_directory: String,
    #[serde(default = "default_log_level")]
    pub log_level: String,
    #[serde(default)]
    pub verbose_tracing: bool,
    /// Ring-buffer size for persistent sessions in MiB (default: 1).
    #[serde(default = "default_persistent_buffer_mb")]
    pub persistent_scrollback_buffer_size_mb: u32,
}

impl Default for AgentSettings {
    fn default() -> Self {
        Self {
            enable_monitoring: true,
            enable_file_browser: true,
            enable_docker: true,
            default_shell: None,
            starting_directory: String::new(),
            log_level: default_log_level(),
            verbose_tracing: false,
            persistent_scrollback_buffer_size_mb: default_persistent_buffer_mb(),
        }
    }
}

fn default_true() -> bool {
    true
}

fn default_log_level() -> String {
    "info".to_string()
}

fn default_persistent_buffer_mb() -> u32 {
    1
}

/// Params of the `initialize` request (desktop → agent). Serialized by the
/// desktop, deserialized by the agent.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InitializeParams {
    pub protocol_version: String,
    pub client: String,
    pub client_version: String,
    /// Paths on the remote host to load as read-only external connection files.
    #[serde(default)]
    pub external_connection_files: Vec<String>,
    /// Runtime preferences from the desktop; applied on startup.
    #[serde(default)]
    pub agent_settings: AgentSettings,
    /// Optional features the desktop supports (#3375). Absent on older
    /// desktops, which read as "supports nothing optional".
    #[serde(default)]
    pub client_capabilities: ClientCapabilities,
}

/// Optional features a desktop advertises in `initialize` (#3375).
///
/// Every flag defaults to `false`, so an older desktop that sends no
/// `clientCapabilities` keeps today's behavior.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClientCapabilities {
    /// The desktop can show agent-relayed SSH keyboard-interactive prompts
    /// ([`SSH_KEYBOARD_INTERACTIVE_PROMPT`]) and answers them with
    /// [`SSH_KEYBOARD_INTERACTIVE_RESPOND`].
    #[serde(default)]
    pub keyboard_interactive_prompts: bool,
    /// The desktop reads fractional `latencyMs` in streamed network tool
    /// results (`0.42`, protocol 0.31.0, #4542). Without it an agent rounds
    /// every latency to whole milliseconds, because an older desktop parses
    /// the field as an unsigned integer and would reject the result.
    #[serde(default)]
    pub fractional_latency: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    /// Available connection types from the registry.
    pub connection_types: Vec<ConnectionTypeInfo>,
    pub max_sessions: u32,
    pub available_shells: Vec<String>,
    pub available_serial_ports: Vec<String>,
    pub docker_available: bool,
    pub available_docker_images: Vec<String>,
    /// Whether system monitoring is supported on this host.
    pub monitoring_supported: bool,
    /// Whether the agent supports streaming tool runs — `tool.start` /
    /// `tool.cancel` plus the `tool.event` / `tool.done` notifications (#3353).
    /// Absent (read as `false`) on older agents, which only offer the
    /// collect-and-return `tool.run`.
    pub tool_streaming: bool,
    /// Whether the agent relays SSH keyboard-interactive prompts to a desktop
    /// that advertised [`ClientCapabilities::keyboard_interactive_prompts`]
    /// (#3375). Absent (read as `false`) on older agents.
    pub keyboard_interactive_prompts: bool,
    /// Whether the agent serves an agent-hosted embedded server's access log
    /// and detailed stats — [`EMBEDDED_SERVER_ACTIVITY`] /
    /// [`EMBEDDED_SERVER_CLEAR_ACTIVITY`] (#3453). Absent (read as `false`) on
    /// older agents, whose hosted servers show no log on the desktop.
    pub embedded_server_activity: bool,
    /// Whether [`CONNECTION_PROCESSES_LIST`] / [`CONNECTION_PROCESSES_KILL`]
    /// serve agent-hosted SSH, Docker and WSL sessions — listing and killing
    /// inside that session's remote host or container through its own backend
    /// (protocol 0.20.0, #3210). Absent (read as `false`) on older agents,
    /// which manage processes of local sessions only.
    pub session_processes: bool,
    /// Whether [`CONNECTION_MONITORING_SUBSCRIBE`] accepts an agent-hosted SSH,
    /// Docker or WSL **session id** as `host`, streaming that session's own
    /// monitoring provider — its remote host, container (with the `docker
    /// stats` fallback) or distribution (protocol 0.21.0, #3871). Absent (read
    /// as `false`) on older agents, which monitor only `"self"` and saved SSH
    /// connections.
    pub session_monitoring: bool,
    /// Whether the `connection.files.*` methods accept an agent-hosted SSH,
    /// Docker, FTP or WSL **session id** as `connection_id`, browsing inside
    /// that session's remote host, container, FTP server or distribution
    /// through its own backend (protocol 0.22.0, #3242). Absent (read as
    /// `false`) on older agents, which browse local sessions only.
    pub session_files: bool,
    /// Whether the agent honors [`SessionCreateParams::unattended`]: an
    /// unattended `connection.create` never prompts and refuses with a typed
    /// kind instead (protocol 0.23.0, #3877). Absent (read as `false`) on
    /// older agents, which the desktop never asks to connect unattended.
    pub unattended_connect: bool,
    /// Whether the agent serves [`CONNECTION_FILES_READ_RANGE`] /
    /// [`CONNECTION_FILES_WRITE_RANGE`] — offset-addressed slices that let the
    /// desktop run a queued, resumable transfer against an agent-hosted
    /// session (protocol 0.26.0, #3587). Absent (read as `false`) on older
    /// agents, whose sessions keep whole-file transfers.
    pub file_ranges: bool,
    /// Whether the agent honors [`CONNECTION_OUTPUT_FLOW`]: pausing a
    /// session's output stops the agent reading it, so the program on the
    /// agent host is backpressured (protocol 0.27.0, #4416). Absent (read as
    /// `false`) on older agents, which the desktop never pauses.
    pub output_flow: bool,
    /// Whether the agent flow-controls desktop port-forward streams: it grants
    /// the window an `agent.forward.connect` requests and honors
    /// [`AGENT_FORWARD_ACK`] (protocol 0.28.0, #4284). Absent (read as
    /// `false`) on older agents, whose streams are relayed unbounded.
    pub forward_flow: bool,
    /// The chmod / chown / symlink operations the agent host's **own** file
    /// system performs (protocol 0.29.0, #4601) — what an agent-hosted local
    /// session's browser and the host-level `connection.files.*` service
    /// (no `connection_id`) answer with something other than `NotSupported`.
    /// A Windows agent host reports none. Absent on older agents, which the
    /// desktop keeps treating by session type (a local session offers all
    /// three).
    pub host_file_attribute_ops: crate::files::FileAttributeOps,
    /// Whether [`CONNECTION_FILES_WRITE_RANGE`] honors
    /// [`FilesWriteRangeParams::create_new`] on the agent host's own file
    /// system — requests without a `connection_id` — as an atomic exclusive
    /// create that refuses an existing path with
    /// [`FILE_ALREADY_EXISTS`](super::errors::FILE_ALREADY_EXISTS) (protocol
    /// 0.30.0, #4433). Absent (read as `false`) on older agents, which would
    /// ignore the unknown field and truncate: the desktop never sends it to
    /// them.
    pub file_create_new: bool,
    /// Whether the agent stores an icon colour and emoji on its saved
    /// connection definitions — `icon_color` / `icon_emoji` on
    /// `connections.create` / `connections.update` and in the definitions it
    /// reports (protocol 0.33.0, #5021). Absent (read as `false`) on older
    /// agents, which ignore the unknown keys: the desktop hides the controls
    /// for them instead of letting a choice silently vanish.
    pub definition_icon_style: bool,
    /// Whether the agent stores an optional one-line description on its saved
    /// connection definitions — `description` on `connections.create` /
    /// `connections.update` and in the definitions it reports (protocol
    /// 0.42.0, #5769). Absent (read as `false`) on older agents, which ignore
    /// the unknown key and would not store it: the desktop hides the
    /// Description field for their definitions.
    pub connection_description: bool,
    /// Whether the agent serves [`SERIAL_LIST_PORTS`]: a fresh enumeration of
    /// its host's serial ports, which the desktop polls while an agent-hosted
    /// serial connection's Port field is visible (protocol 0.34.0, #5069).
    /// Absent (read as `false`) on older agents, for which the desktop keeps
    /// the `availableSerialPorts` snapshot taken at `initialize`.
    pub serial_port_rescan: bool,
    /// Whether the agent serves [`CONNECTION_FILES_TRUNCATE`]: shortening a
    /// regular file to a given length, which a resumed agent-hosted upload
    /// trims its crashed partial back to the last checkpoint with (protocol
    /// 0.41.0, #5736). Absent (read as `false`) on older agents, whose
    /// uploads restart from zero instead.
    pub file_truncate: bool,
    /// Whether the agent serves [`HOST_ADDRESSES`]: its host's network
    /// addresses, for choosing where a file server on it opens (protocol
    /// 0.46.0, #6086). Absent (read as `false`) on older agents, for which the
    /// address is typed.
    pub host_addresses: bool,
    /// Whether [`CONNECTION_FILES_RENAME`] honors
    /// [`FilesRenameParams::replace`]: moving a finished partial over a file
    /// in one step, so an agent-hosted upload never leaves its destination
    /// half written (protocol 0.57.0, #7361). Absent (read as `false`) on
    /// older agents, which would ignore the unknown field: the desktop never
    /// sends it to them and their uploads write in place.
    pub file_replace: bool,
    /// Whether the agent serves [`REQUEST_CANCEL`] for a `connection.create`
    /// in flight, and cancels every connect in flight on `agent.shutdown`
    /// (protocol 0.59.0, #7397). Absent (read as `false`) on older agents:
    /// the desktop answers their open prompts with a cancel instead.
    pub request_cancel: bool,
    /// Whether the `connection.files.*` methods of an agent-hosted **SSH**
    /// session decode a raw address (a path that is not valid UTF-8, sent by
    /// its bytes, #7825) and send those bytes to the SFTP server (protocol
    /// 0.63.0, #7946). Absent (read as `false`) on older agents, which would
    /// send the raw address to the server as text: the desktop never gives
    /// them one for such a session.
    pub ssh_raw_paths: bool,
    /// Whether the agent serves [`CONNECTION_TELNET_COMMAND`]: a telnet break
    /// (`IAC BRK`, which a console server passes on to its serial port as a
    /// BREAK) or an Are You There (`IAC AYT`) on an agent-hosted telnet
    /// session (protocol 0.67.0, #9568, #9570). Absent (read as `false`) on
    /// older agents: the desktop offers neither on their telnet tabs.
    pub telnet_commands: bool,
}

/// One prompt of a [`KbdInteractivePromptNotification`] round.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KbdInteractivePromptItem {
    /// Prompt text as sent by the SSH server.
    pub prompt: String,
    /// `false` → the input must be masked.
    pub echo: bool,
}

/// `ssh.keyboard_interactive.prompt` params (#3375): one info-request round of
/// an SSH connection the agent authenticates.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KbdInteractivePromptNotification {
    /// Correlates the desktop's [`SSH_KEYBOARD_INTERACTIVE_RESPOND`].
    pub request_id: String,
    /// Agent session being created, when the round belongs to one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// The JSON-RPC `id` of the [`CONNECTION_CREATE`] whose connect asks this
    /// round, exactly as the desktop sent it (protocol 0.60.0, #7409). With
    /// several creates in flight at once the desktop shows the round on the
    /// tab that sent this one. Absent for a round no create asks (a tunnel,
    /// monitoring) and from older agents, where the desktop falls back to
    /// its earliest create in flight.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub create_id: Option<serde_json::Value>,
    /// Host being authenticated to (for a jump-host hop: that hop).
    pub host: String,
    pub port: u16,
    pub username: String,
    /// Server-supplied challenge name (often empty).
    #[serde(default)]
    pub name: String,
    /// Server-supplied instruction text (often empty).
    #[serde(default)]
    pub instructions: String,
    /// The prompts to answer, in order.
    pub prompts: Vec<KbdInteractivePromptItem>,
    /// 1-based round number within the exchange.
    pub round: u32,
}

/// `ssh.keyboard_interactive.respond` params (#3375).
///
/// `responses: null` cancels the round. The responses are secrets: this type's
/// `Debug` never prints them, and receivers move them into zeroizing storage.
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KbdInteractiveRespondParams {
    pub request_id: String,
    /// One response per prompt, in order; `None` = the user cancelled.
    pub responses: Option<Vec<String>>,
}

impl std::fmt::Debug for KbdInteractiveRespondParams {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("KbdInteractiveRespondParams")
            .field("request_id", &self.request_id)
            .field(
                "responses",
                &self
                    .responses
                    .as_ref()
                    .map(|r| format!("<{} redacted>", r.len())),
            )
            .finish()
    }
}

/// `ssh.keyboard_interactive.respond` result (#3375).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KbdInteractiveRespondResult {
    /// `false` when no round with that id was waiting (already answered, timed
    /// out, or abandoned) — a stale reply, not an error.
    pub accepted: bool,
}

/// `request.cancel` params (protocol 0.59.0, #7397).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RequestCancelParams {
    /// The JSON-RPC `id` of the request to cancel, as the desktop sent it.
    pub id: serde_json::Value,
}

/// `request.cancel` result (protocol 0.59.0, #7397).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RequestCancelResult {
    /// `true` when a cancellable request with that id was in flight; it then
    /// answers with `REQUEST_CANCELLED`. `false` for an id that is unknown,
    /// already answered or not cancellable — a late cancel, not an error.
    pub cancelled: bool,
}

/// `ssh.keyboard_interactive.closed` params (#3375).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KbdInteractiveClosedNotification {
    pub request_id: String,
}

/// Result of the `initialize` request (agent → desktop).
///
/// Generic over the capabilities payload (#3226): the agent
/// serializes the typed [`Capabilities`] (the default), while the desktop
/// deserializes into its own capabilities type, which keeps
/// `connectionTypes` as pass-through JSON for the frontend. The envelope's
/// field set is defined once, here.
///
/// **Field casing (#3051).** The envelope is camelCase on the wire —
/// `protocolVersion`, `agentVersion`, `clientId`, `updateAuthTokenPath` —
/// matching [`InitializeParams`] and the nested [`Capabilities`]. Agents older
/// than protocol [`INITIALIZE_CAMEL_CASE_SINCE`] sent these four keys in
/// snake_case, so each also accepts its snake_case alias on read: a desktop
/// can still read an older agent's version and offer the update. An agent
/// answers a client that negotiated an older version in that legacy shape
/// ([`InitializeResult::to_wire_value`]).
///
/// The `serde(default)`s only affect deserialization (the desktop) and keep
/// its historical tolerance of older agents: a missing version reads as
/// `"unknown"`, a missing `clientId` (pre-0.3.0) as empty.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InitializeResult<C = Capabilities> {
    #[serde(default = "unknown_version", alias = "protocol_version")]
    pub protocol_version: String,
    #[serde(default = "unknown_version", alias = "agent_version")]
    pub agent_version: String,
    /// Agent-assigned id for this client connection.
    ///
    /// Lets the desktop recognise its own entry in an `agent.list_connections`
    /// snapshot so the connected-host update guard (#1349) can exclude itself.
    /// Added in protocol 0.3.0 (additive, backwards compatible).
    #[serde(default, alias = "client_id")]
    pub client_id: String,
    pub capabilities: C,
    /// Path (on the agent host) of this agent instance's owner-only (`0600`)
    /// update auth token file (#3213). The desktop reads the token from
    /// it out of band — over its SSH session, so only a peer able to read the
    /// agent owner's files can obtain it — and sends it as `authToken` on the
    /// update RPCs. Absent from agents older than protocol 0.13.0, which do not
    /// require the token. Added in protocol 0.13.0.
    #[serde(
        default,
        alias = "update_auth_token_path",
        skip_serializing_if = "Option::is_none"
    )]
    pub update_auth_token_path: Option<String>,
}

/// First protocol version whose [`InitializeResult`] envelope is camelCase
/// (#3051). Clients that negotiate an older version get the legacy
/// snake_case envelope.
pub const INITIALIZE_CAMEL_CASE_SINCE: &str = "0.24.0";

/// The `initialize` envelope keys that changed casing in
/// [`INITIALIZE_CAMEL_CASE_SINCE`], as `(camelCase, legacy snake_case)`.
const INITIALIZE_LEGACY_KEYS: [(&str, &str); 4] = [
    ("protocolVersion", "protocol_version"),
    ("agentVersion", "agent_version"),
    ("clientId", "client_id"),
    ("updateAuthTokenPath", "update_auth_token_path"),
];

/// Whether a client that negotiated `negotiated` reads the camelCase
/// `initialize` envelope (#3051). Versions parse through the shared
/// [`crate::util::version::parse_version`]; an unparseable version reads as
/// legacy.
pub fn initialize_result_is_camel_case(negotiated: &str) -> bool {
    use crate::util::version::parse_version;
    match (
        parse_version(negotiated),
        parse_version(INITIALIZE_CAMEL_CASE_SINCE),
    ) {
        (Ok(v), Ok(since)) => v >= since,
        _ => false,
    }
}

impl<C: Serialize> InitializeResult<C> {
    /// Serialize for a client that negotiated `negotiated` (#3051): the
    /// camelCase envelope from [`INITIALIZE_CAMEL_CASE_SINCE`], the legacy
    /// snake_case top-level keys before it. The nested capabilities are
    /// camelCase in both shapes.
    pub fn to_wire_value(&self, negotiated: &str) -> serde_json::Result<Value> {
        let mut value = serde_json::to_value(self)?;
        if !initialize_result_is_camel_case(negotiated) {
            if let Value::Object(map) = &mut value {
                for (camel, snake) in INITIALIZE_LEGACY_KEYS {
                    if let Some(v) = map.remove(camel) {
                        map.insert(snake.to_string(), v);
                    }
                }
            }
        }
        Ok(value)
    }
}

fn unknown_version() -> String {
    "unknown".to_string()
}

/// Params of a request that takes no parameters; serializes to `{}`.
///
/// Used by the desktop for `agent.list_connections`, `connection.list`,
/// `connection.list_host_sessions` and `connections.list` (#3226).
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct EmptyParams {}

// ── agent.list_connections ───────────────────────────────────────────

/// Result of `agent.list_connections`: a snapshot of every client currently
/// connected to this agent process (see [`ConnectionInfo`]).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectionListResult {
    pub connections: Vec<ConnectionInfo>,
}

/// A single client connected to this agent process, as reported by
/// `agent.list_connections`. Mirrors the agent's internal `ConnectedClient`,
/// with the timestamp rendered as an ISO 8601 (RFC 3339) string for the wire.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectionInfo {
    /// Agent-assigned id for this client connection.
    pub client_id: String,
    /// Client name reported in `initialize` (e.g. `"termihub-desktop"`).
    pub client: String,
    /// Client version reported in `initialize`.
    pub client_version: String,
    /// ISO 8601 timestamp of when the client completed `initialize`.
    pub connected_since: String,
}

// ── agent.crash_reports.* (#3574) ────────────────────────────────────

/// One crash report in an `agent.crash_reports.list` result.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[cfg_attr(test, ts(rename = "AgentCrashReportSummary"))]
#[serde(rename_all = "camelCase")]
pub struct CrashReportSummary {
    /// File name (`crash-YYYYMMDDTHHMMSSZ-<pid>.txt`); pass to
    /// `agent.crash_reports.read`. Never a path.
    pub name: String,
    /// Size on disk in bytes.
    #[cfg_attr(test, ts(type = "number"))]
    pub size: u64,
}

/// Result of `agent.crash_reports.list`: the agent's crash reports, newest
/// first, at most `MAX_REMOTE_REPORTS` of them.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CrashReportsListResult {
    pub reports: Vec<CrashReportSummary>,
}

/// Params of `agent.crash_reports.read`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CrashReportsReadParams {
    /// A name exactly as returned by `agent.crash_reports.list`.
    pub name: String,
}

/// Result of `agent.crash_reports.read`: the report's (already redacted) text,
/// capped at `MAX_REMOTE_REPORT_BYTES`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CrashReportsReadResult {
    pub name: String,
    pub text: String,
    /// `true` when the file exceeded the cap and `text` was cut.
    #[serde(default)]
    pub truncated: bool,
}

// ── agent.logs.* (#4519) ─────────────────────────────────────────────

/// One log file in an `agent.logs.list` result.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[cfg_attr(test, ts(rename = "AgentLogFileSummary"))]
#[serde(rename_all = "camelCase")]
pub struct LogFileSummary {
    /// File name (`termihub-agent-<role>-<pid>.log`, `….N.log` for an archive,
    /// `termihub-agent-stderr-….log` for a daemon's stderr capture); pass to
    /// `agent.logs.read`. Never a path.
    pub name: String,
    /// Size on disk in bytes.
    #[cfg_attr(test, ts(type = "number"))]
    pub size: u64,
}

/// Result of `agent.logs.list`: the agent's log files, newest first, at most
/// `MAX_REMOTE_LOGS` of them.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LogsListResult {
    pub logs: Vec<LogFileSummary>,
}

/// Params of `agent.logs.read`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LogsReadParams {
    /// A name exactly as returned by `agent.logs.list`.
    pub name: String,
}

/// Result of `agent.logs.read`: the log's redacted text — its newest lines,
/// capped at `MAX_REMOTE_LOG_BYTES`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LogsReadResult {
    pub name: String,
    pub text: String,
    /// `true` when the file exceeded the cap and only its tail was returned.
    #[serde(default)]
    pub truncated: bool,
}

// ── agent.settingsUpdate ─────────────────────────────────────────────

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSettingsUpdateParams {
    #[serde(flatten)]
    pub settings: AgentSettings,
}

// ── connection.types ────────────────────────────────────────────────

/// Result for the `connection.types` method.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectionTypesResult {
    pub types: Vec<ConnectionTypeInfo>,
}

// ── session.create ──────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionCreateParams {
    #[serde(rename = "type")]
    pub session_type: String,
    #[serde(default)]
    pub config: serde_json::Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// ID of the saved connection definition this session was created from, if any.
    /// Lets clients re-link an active session to its source definition after
    /// tab close, agent restart, or desktop restart.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub definition_id: Option<String>,
    /// Desktop-side correlation id of the logical session this create is for
    /// (#3085, protocol 0.16.0). The desktop sends its own
    /// `session_id`; the agent attaches it as a `correlation_id` field on the
    /// `tracing` span of this session, so desktop and agent log lines for one
    /// session can be joined on a single id. Diagnostics only — it never
    /// affects behavior.
    ///
    /// Append-only and backward compatible: omitted from the wire when `None`
    /// (an older desktop never sends it), and an older agent ignores the
    /// unknown member.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correlation_id: Option<String>,
    /// Connect with nobody at the keyboard — a scheduled run (#3877; protocol
    /// 0.23.0). The agent then never relays a prompt to the desktop: a
    /// keyboard-interactive / one-time-code round, an untrusted host key, a
    /// missing password or key passphrase fails fast with its typed
    /// `connect_failure` kind (`interaction_required`, `host_key_untrusted`,
    /// `auth_failed`) instead.
    ///
    /// Additive: omitted from the wire when `false`. The desktop sends it only
    /// to an agent that advertises [`Capabilities::unattended_connect`] — an
    /// older agent would ignore the member and connect attended.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unattended: bool,
}

/// Upper bound on a [`SessionCreateParams::correlation_id`] an agent will log
/// (#3085). Generous for a UUID (36 chars) while keeping an untrusted value
/// from bloating every log line.
pub const MAX_CORRELATION_ID_LEN: usize = 128;

/// Whether `id` is acceptable as a log correlation id (#3085): non-empty, at
/// most [`MAX_CORRELATION_ID_LEN`] bytes, and only ASCII alphanumerics, `-`,
/// `_` and `.` — so an untrusted value can never inject line breaks or
/// control sequences into a log. An agent drops (does not log) an id that
/// fails this check rather than failing the create.
pub fn is_valid_correlation_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_CORRELATION_ID_LEN
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionCreateResult {
    pub session_id: String,
    pub title: String,
    #[serde(rename = "type")]
    pub session_type: String,
    pub status: String,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub definition_id: Option<String>,
    /// A local shell whose starting directory was missing and which started
    /// in home instead (#6757), so the desktop can offer to edit the
    /// connection. Additive: omitted when the shell started where asked, and
    /// absent from an older agent's result.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub directory_fallback: Option<crate::connection::DirectoryFallback>,
    /// A serial session whose port ModemManager may open and take the first
    /// bytes from (#7497, 0.62.0): it runs on the agent host and udev does
    /// not tell it to ignore the port. Additive: omitted otherwise, and absent
    /// from an older agent's result.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub serial_advisory: Option<crate::connection::SerialPortAdvisory>,
}

// ── session.list ────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionListResult {
    pub sessions: Vec<SessionListEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionListEntry {
    pub session_id: String,
    pub title: String,
    #[serde(rename = "type")]
    pub session_type: String,
    pub status: String,
    pub created_at: String,
    pub last_activity: String,
    pub attached: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub definition_id: Option<String>,
}

// ── connection.list_host_sessions ───────────────────────────────────

/// `connection.list_host_sessions` result (#3369).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HostSessionListResult {
    pub sessions: Vec<HostSessionEntry>,
}

/// `holder`: the requesting desktop's worker holds the session.
pub const SESSION_HOLDER_SELF: &str = "self";
/// `holder`: nobody holds the session; it runs unattached.
pub const SESSION_HOLDER_NONE: &str = "none";
/// `holder`: another desktop's worker holds the session.
pub const SESSION_HOLDER_OTHER: &str = "other";

/// One session running on the agent host (#3369): the `connection.list` entry
/// fields plus who controls it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HostSessionEntry {
    pub session_id: String,
    pub title: String,
    #[serde(rename = "type")]
    pub session_type: String,
    pub status: String,
    pub created_at: String,
    /// Last activity seen by the holding worker; equals `created_at` for a
    /// session this worker does not hold (the shared state records no activity).
    pub last_activity: String,
    /// [`SESSION_HOLDER_SELF`] | [`SESSION_HOLDER_NONE`] | [`SESSION_HOLDER_OTHER`].
    pub holder: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub definition_id: Option<String>,
}

// ── session.close ───────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionCloseParams {
    pub session_id: String,
}

// ── session.attach ─────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionAttachParams {
    pub session_id: String,
    /// Explicit **Reclaim** (single-attach): take control of the session
    /// even when this worker does not hold it — adopting it from the shared
    /// per-user session state and evicting whichever worker (another desktop)
    /// currently holds it. The evicted side receives `connection.evicted`.
    ///
    /// Append-only and backward compatible: omitted from the wire when `false`,
    /// so a plain attach is byte-identical to the legacy shape, and an older
    /// agent that does not know the field ignores it (the request then behaves as
    /// a plain attach — "Session not found" for a session it does not hold).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub takeover: bool,
}

// ── session.detach ─────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionDetachParams {
    pub session_id: String,
}

// ── session.input ──────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionInputParams {
    pub session_id: String,
    /// Base64-encoded data.
    pub data: String,
}

// ── connection.output / connection.evicted (notification payloads) ──

/// Payload of a [`CONNECTION_OUTPUT`] notification (agent → desktop).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ConnectionOutputNotification {
    pub session_id: String,
    /// Base64-encoded session output bytes.
    pub data: String,
    /// This chunk starts a replay of the session's whole buffer, which the
    /// agent sends on every attach (0.45.0, #5990): everything sent before it is
    /// part of what follows. The id names the replay, for
    /// [`SessionGetBufferResult::replay_id`]; ids have no order. Left out for
    /// live output.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replay_id: Option<u64>,
}

/// Payload of a [`CONNECTION_EVICTED`] notification (agent → desktop).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ConnectionEvictedNotification {
    pub session_id: String,
    /// `"takeover"` or `"heldByPeer"`. Informational only: the desktop keys
    /// off `session_id`, so a missing reason still parses.
    #[serde(default)]
    pub reason: String,
}

/// Payload of a [`CONNECTION_FILES_ONLY`] notification (agent → desktop, #4081).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ConnectionFilesOnlyNotification {
    pub session_id: String,
}

/// Payload of a [`CONNECTION_AUTO_LOGIN_FAILURE`] notification (agent →
/// desktop, #8761). The report carries the reason, the prompt timeout and the
/// last line the device printed, never the password.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ConnectionAutoLoginFailureNotification {
    pub session_id: String,
    /// Why auto-login stopped (camelCase inside, like the desktop event).
    pub failure: AutoLoginFailure,
}

/// One step of a hosted session's in-place reconnect (#5396), the payload of a
/// [`CONNECTION_RECONNECT`] notification without its session id. Tagged by
/// `state`; the numbers follow the shared reconnect engine
/// ([`crate::reconnect_backoff::ReconnectState`]): `attempt` counts the
/// attempts started so far.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum SessionReconnectStatus {
    /// Waiting `delay_ms` before the next attempt.
    Waiting {
        /// Attempts started so far in this loop.
        attempt: i64,
        /// The backoff window, in ms.
        delay_ms: i64,
        /// Why the session is reconnecting (the drop, or why the last attempt
        /// did not reopen it).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
        /// The port whose device the loop waits for (0.53.0, #7111): the device
        /// is not there, so the loop checks for it every second, reopens it as
        /// soon as it is back and never gives up while it waits. `delay_ms` is
        /// `0` then, and `attempt` counts only real open attempts. `None` in a
        /// plain backoff window. An older desktop ignores the field.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        waiting_for_device: Option<String>,
    },
    /// An attempt is running.
    Connecting {
        /// Attempts started so far, this one included.
        attempt: i64,
        /// Why the session is reconnecting.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    /// The session is back; output continues.
    Reconnected {
        /// ModemManager may open the reopened port and take the first bytes
        /// (#7497, 0.62.0). Absent otherwise and from an older agent.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        serial_advisory: Option<crate::connection::SerialPortAdvisory>,
    },
    /// The loop stopped at the policy's attempt limit. The session ends next.
    GaveUp {
        /// Why the last attempt failed.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
}

/// Payload of a [`CONNECTION_RECONNECT`] notification (agent → desktop, #5396).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ConnectionReconnectNotification {
    pub session_id: String,
    /// Increases with every status the session sends, across all of its
    /// reconnect loops. A desktop drops a status whose `seq` is not above the
    /// last one it applied, so a late or replayed status never undoes a newer one.
    pub seq: u64,
    /// The step.
    #[serde(flatten)]
    pub status: SessionReconnectStatus,
}

// ── agent.forward.* (ssh-agent relay, #1727) ───────────────────────

/// Agent → desktop: a new forwarded ssh-agent stream was opened (notification
/// only; there is no desktop → agent `open`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AgentForwardOpenParams {
    pub stream_id: String,
}

/// Desktop → agent: reply bytes from the operator's local ssh-agent, tagged
/// with the forwarded stream they belong to.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentForwardDataParams {
    pub stream_id: String,
    /// Base64-encoded ssh-agent-protocol bytes.
    pub data: String,
}

/// Desktop → agent: a forwarded ssh-agent stream the desktop closed (its local
/// agent went away, or the conversation finished).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentForwardCloseParams {
    pub stream_id: String,
}

/// Desktop → agent: open a TCP stream from the agent host to `host:port` under
/// the desktop-chosen `stream_id` (#3241). On success the stream is relayed with
/// the existing `agent.forward.data` / `agent.forward.close` messages in both
/// directions; a failed connect is answered with a JSON-RPC error.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AgentForwardConnectParams {
    pub stream_id: String,
    /// Target host, resolved on the agent host.
    pub host: String,
    /// Target TCP port.
    pub port: u16,
    /// Requested flow-control window in bytes (protocol 0.28.0, #4284). An
    /// agent that supports it answers with the window it grants
    /// ([`AgentForwardConnectResult::window`]) and from then on keeps at most
    /// that many unacknowledged bytes in flight toward the desktop. Absent from
    /// older desktops, whose streams stay unbounded; an older agent ignores it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window: Option<u64>,
}

/// Result of `agent.forward.connect` (#3241, #4284).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct AgentForwardConnectResult {
    /// The flow-control window the agent granted, present only when the
    /// desktop requested one and the agent supports `agent.forward.ack`. Both
    /// directions of the stream are then bounded by it; absent (an older
    /// agent), the stream is relayed without flow control.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window: Option<u64>,
}

/// Params of [`AGENT_FORWARD_ACK`] (#4284): the receiver consumed `bytes` more
/// of the stream.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AgentForwardAckParams {
    pub stream_id: String,
    pub bytes: u64,
}

// ── session.resize ─────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionResizeParams {
    pub session_id: String,
    pub cols: u16,
    pub rows: u16,
}

// ── connection.output_flow ─────────────────────────────────────────

/// Params of [`CONNECTION_OUTPUT_FLOW`] (#4416): the desktop terminal fell
/// behind (`paused: true`) or caught up (`paused: false`). While paused the
/// agent stops reading the session's output, so the program on the agent host
/// is backpressured through its PTY; input is never held back.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SessionOutputFlowParams {
    pub session_id: String,
    pub paused: bool,
}

// ── session.getBuffer ───────────────────────────────────────────────

#[derive(Debug, Clone, Deserialize)]
pub struct SessionGetBufferParams {
    pub session_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionGetBufferResult {
    pub session_id: String,
    /// Base64-encoded ring buffer contents.
    pub data: String,
    /// The replay ([`ConnectionOutputNotification::replay_id`]) that
    /// `end_position` counts from; `None` when none was sent on this attach.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replay_id: Option<u64>,
    /// Where `data` ends in the output the agent sent since that replay started
    /// (0.45.0, #5990), in bytes. `None` from an older agent and for a session
    /// without a buffer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_position: Option<u64>,
}

// ── health.check ────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
pub struct HealthCheckResult {
    pub status: String,
    pub uptime_secs: u64,
    pub active_sessions: u32,
}

// ── connections.create ──────────────────────────────────────────────
//
// The `connections.*` / `connections.folders.*` params below are the single typed
// contract for the connection-management verbs: the agent deserializes
// them, the desktop (`app/src-tauri/src/commands/agent.rs`) decodes the frontend's
// payload into them at the command boundary and re-serializes them onto the wire,
// and the frontend builds them against the ts-rs-generated TypeScript types in
// `app/src/types/generated/`. The wire shape is snake_case (no `rename_all`) and must
// stay byte-compatible with agents already in the field — see the round-trip tests
// in this module and the TS→Rust contract fixture
// `crates/core/tests/fixtures/contract/agent_connection_params.json`.

/// Params for `connections.create`.
///
/// Every field is always serialized (optional ones as `null`), so the canonical
/// wire form carries every key and a decode → re-encode round trip is exact.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
pub struct ConnectionCreateParams {
    pub name: String,
    #[serde(rename = "type")]
    pub session_type: String,
    /// Settings bag. The legacy `resilientReconnect` key is accepted on read and
    /// rewritten to `autoReconnect` so an older desktop interoperates.
    #[serde(default, with = "crate::connection::auto_reconnect::settings_bag")]
    #[cfg_attr(test, ts(type = "Record<string, unknown>"))]
    pub config: serde_json::Value,
    #[serde(default)]
    pub persistent: bool,
    pub folder_id: Option<String>,
    #[cfg_attr(test, ts(type = "unknown"))]
    pub terminal_options: Option<serde_json::Value>,
    pub icon: Option<String>,
    /// Icon colour: a palette name or `#rrggbb` (#5021). Stored opaquely. An
    /// agent older than protocol 0.33.0 ignores the key and does not store it.
    #[serde(default)]
    pub icon_color: Option<String>,
    /// Single-emoji icon shown instead of the glyph (#5021). Stored opaquely;
    /// ignored by an agent older than protocol 0.33.0.
    #[serde(default)]
    pub icon_emoji: Option<String>,
    /// Optional one-line description shown under the name (#5769). Stored
    /// opaquely (the desktop normalizes it); ignored by an agent older than
    /// protocol 0.42.0.
    #[serde(default)]
    pub description: Option<String>,
}

// ── connections.update ─────────────────────────────────────────────

/// Params for `connections.update` — a partial patch keyed by `id`.
///
/// Absent fields are left unchanged, so every `None` is omitted on the wire. The
/// three tri-state fields keep "omitted" (`None`) distinct from an explicit JSON
/// `null` (`Some(Value::Null)`), which clears / moves to root.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
pub struct ConnectionUpdateParams {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub name: Option<String>,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub session_type: Option<String>,
    /// Settings bag; accepts the legacy `resilientReconnect` key on read.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::connection::auto_reconnect::optional_settings_bag"
    )]
    #[cfg_attr(test, ts(optional, type = "Record<string, unknown>"))]
    pub config: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub persistent: Option<bool>,
    /// Use JSON `null` to move to root, omit to leave unchanged.
    #[serde(
        default,
        with = "optional_nullable",
        skip_serializing_if = "Option::is_none"
    )]
    #[cfg_attr(test, ts(as = "Option<String>", optional = nullable))]
    pub folder_id: Option<serde_json::Value>,
    /// Use JSON `null` to clear, omit to leave unchanged.
    #[serde(
        default,
        with = "optional_nullable",
        skip_serializing_if = "Option::is_none"
    )]
    #[cfg_attr(test, ts(optional, type = "unknown"))]
    pub terminal_options: Option<serde_json::Value>,
    /// Use JSON `null` to clear, omit to leave unchanged.
    #[serde(
        default,
        with = "optional_nullable",
        skip_serializing_if = "Option::is_none"
    )]
    #[cfg_attr(test, ts(as = "Option<String>", optional = nullable))]
    pub icon: Option<serde_json::Value>,
    /// Icon colour (#5021). Use JSON `null` to clear, omit to leave unchanged.
    #[serde(
        default,
        with = "optional_nullable",
        skip_serializing_if = "Option::is_none"
    )]
    #[cfg_attr(test, ts(as = "Option<String>", optional = nullable))]
    pub icon_color: Option<serde_json::Value>,
    /// Single-emoji icon (#5021). Use JSON `null` to clear, omit to leave
    /// unchanged.
    #[serde(
        default,
        with = "optional_nullable",
        skip_serializing_if = "Option::is_none"
    )]
    #[cfg_attr(test, ts(as = "Option<String>", optional = nullable))]
    pub icon_emoji: Option<serde_json::Value>,
    /// One-line description (#5769). Use JSON `null` to clear, omit to leave
    /// unchanged. Ignored by an agent older than protocol 0.42.0.
    #[serde(
        default,
        with = "optional_nullable",
        skip_serializing_if = "Option::is_none"
    )]
    #[cfg_attr(test, ts(as = "Option<String>", optional = nullable))]
    pub description: Option<serde_json::Value>,
}

// ── connections.delete ─────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectionDeleteParams {
    pub id: String,
}

// ── connections.folders.create ──────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FolderCreateParams {
    pub name: String,
    pub parent_id: Option<String>,
}

// ── connections.folders.update ──────────────────────────────────────

/// Params for `connections.folders.update` — a partial patch keyed by `id`.
///
/// Absent fields are left unchanged (every `None` is omitted on the wire);
/// `parent_id` keeps "omitted" distinct from an explicit JSON `null` (move to root).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
pub struct FolderUpdateParams {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub name: Option<String>,
    /// Use JSON `null` to move to root, omit to leave unchanged.
    #[serde(
        default,
        with = "optional_nullable",
        skip_serializing_if = "Option::is_none"
    )]
    #[cfg_attr(test, ts(as = "Option<String>", optional = nullable))]
    pub parent_id: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub is_expanded: Option<bool>,
}

// ── connections.folders.delete ──────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FolderDeleteParams {
    pub id: String,
}

// ── connections.* result definitions (agent → desktop wire) ──────────
//
// The agent returns these from `connections.list` / `connections.create` /
// `connections.update` (and `connections.folders.*`). They ARE the wire shape:
// the agent serializes them directly (re-exported as `ConnectionSnapshot` /
// `FolderSnapshot`) and the desktop deserializes them, so both sides share one
// definition. The field names are snake_case ON PURPOSE — that is the
// wire — so do NOT add `#[serde(rename_all = "camelCase")]`: it would change the
// bytes the agent emits and the desktop parses. The desktop re-serializes these
// to its camelCase Tauri→frontend DTOs (`AgentDefinitionInfo` / `AgentFolderInfo`)
// via `From`. Wire bytes are pinned by tests on both sides.

/// A saved connection definition as reported by the agent over the wire.
///
/// `#[serde(default)]` on the optional fields lets the desktop parse a minimal
/// entry (missing `config`/`persistent`/`folder_id`) exactly as the old
/// hand-parser did; `skip_serializing_if` keeps `terminal_options`/`icon`/
/// `source_file` off the wire when absent (byte-identical to the pre-DUP-001
/// `ConnectionSnapshot`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectionDefinition {
    pub id: String,
    pub name: String,
    /// Session type: "shell", "serial", "docker", "ssh", "local", etc.
    pub session_type: String,
    /// Session-specific configuration (shell path, serial params, etc.).
    ///
    /// The legacy `resilientReconnect` key an older agent may still report is
    /// accepted on read and rewritten to `autoReconnect`.
    #[serde(default, with = "crate::connection::auto_reconnect::settings_bag")]
    pub config: Value,
    /// Whether sessions created from this definition are persistent.
    #[serde(default)]
    pub persistent: bool,
    /// Parent folder id, or `None` for a root-level definition.
    #[serde(default)]
    pub folder_id: Option<String>,
    /// Terminal appearance/behaviour overrides (font, color, cursor, etc.).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal_options: Option<Value>,
    /// Custom icon name (lucide-react PascalCase or "lab:camelCase").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    /// Icon colour: a palette name or `#rrggbb` (#5021). Absent when unset and
    /// from agents older than protocol 0.33.0.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_color: Option<String>,
    /// Single-emoji icon shown instead of the glyph (#5021). Absent when unset
    /// and from agents older than protocol 0.33.0.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_emoji: Option<String>,
    /// Optional one-line description shown under the name (#5769). Absent
    /// when unset and from agents older than protocol 0.42.0.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// When a session was last created from this definition (#5940), Unix
    /// milliseconds. The agent stamps it on each successful
    /// `connection.create` naming the definition. Absent when never used and
    /// from agents older than protocol 0.43.0.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_used_at: Option<u64>,
    /// Source file path on the remote host, or `None` for the primary store.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_file: Option<String>,
}

/// A folder as reported by the agent over the wire.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FolderDefinition {
    pub id: String,
    pub name: String,
    /// Parent folder id, or `None` for a root-level folder.
    #[serde(default)]
    pub parent_id: Option<String>,
    /// Whether this folder is expanded in the UI.
    #[serde(default)]
    pub is_expanded: bool,
}

// ── Helper: distinguish absent field from explicit null ──────────────

mod optional_nullable {
    //! `#[serde(with = "optional_nullable")]` for tri-state patch fields typed
    //! `Option<serde_json::Value>`: an absent field stays `None` (via
    //! `#[serde(default)]`) while an explicit JSON `null` decodes to
    //! `Some(Value::Null)` — a plain `Option<Value>` would collapse both into `None`. Paired with `skip_serializing_if = "Option::is_none"`
    //! so the encode side reproduces the same omitted-vs-null distinction.
    use serde::{Deserialize, Serialize};

    pub fn deserialize<'de, D>(deserializer: D) -> Result<Option<serde_json::Value>, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        Ok(Some(serde_json::Value::deserialize(deserializer)?))
    }

    pub fn serialize<S>(value: &Option<serde_json::Value>, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        match value {
            Some(value) => value.serialize(serializer),
            None => serializer.serialize_none(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilesListParams {
    /// Connection to scope the operation to. If absent, use local filesystem.
    pub connection_id: Option<String>,
    pub path: String,
    /// The `next_cursor` of the previous page (#7736); absent for the first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
    /// The most entries the page may hold (#7736), clamped to the listing
    /// bound. A request with neither `cursor` nor `limit` asks for the whole
    /// folder in one reply, as before paging.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
}

impl FilesListParams {
    /// Whether the request asks for a page rather than the whole folder
    /// (#7736): an older desktop sends neither field.
    pub fn is_paged(&self) -> bool {
        self.cursor.is_some() || self.limit.is_some()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilesListResult {
    pub entries: Vec<FileEntry>,
    /// The cursor of the next page of a paged request (#7736); absent when
    /// this reply ends the folder. An older agent never sends it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilesReadParams {
    pub connection_id: Option<String>,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilesReadResult {
    /// Base64-encoded file content.
    pub data: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilesWriteParams {
    pub connection_id: Option<String>,
    pub path: String,
    /// Base64-encoded content to write.
    pub data: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesDeleteParams {
    pub connection_id: Option<String>,
    pub path: String,
    pub is_directory: bool,
}

/// Params for [`CONNECTION_FILES_RENAME`].
///
/// With [`replace`](Self::replace) (protocol 0.57.0, #7361) the rename is the
/// last step of a staged upload: `old_path` is the hidden partial the upload
/// wrote, `new_path` the file it takes the place of.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct FilesRenameParams {
    pub connection_id: Option<String>,
    pub old_path: String,
    pub new_path: String,
    /// Move `old_path` over `new_path` in one step, keeping the permission
    /// bits of the file it replaces (protocol 0.57.0, #7361). The agent
    /// answers `-32013` without touching anything when that is not the same
    /// as writing `new_path`: it is a symbolic link, has another hard link or
    /// is not a regular file, or the session cannot rename over a file.
    /// Omitted when `false`, so the request is unchanged for older agents;
    /// send it only to an agent that advertises
    /// [`Capabilities::file_replace`], since an older one ignores it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub replace: bool,
    /// With `replace`: move nothing, only answer whether the replace is
    /// possible ([`FilesReplacePlanResult`]), creating `old_path` (empty, or
    /// kept as it is) to prove its folder takes it. Asked before the first
    /// byte of an upload is written.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub plan: bool,
}

impl FilesRenameParams {
    /// Ask whether an upload to `dest` can be staged in `partial` (#7361).
    pub fn replace_plan(connection_id: Option<String>, dest: &str, partial: &str) -> Self {
        Self {
            plan: true,
            ..Self::replace(connection_id, partial, dest)
        }
    }

    /// Move the finished `partial` over `dest` in one step (#7361).
    pub fn replace(connection_id: Option<String>, partial: &str, dest: &str) -> Self {
        Self {
            connection_id,
            old_path: partial.to_string(),
            new_path: dest.to_string(),
            replace: true,
            plan: false,
        }
    }
}

/// Result of [`CONNECTION_FILES_RENAME`] with `replace` and `plan` (#7361):
/// how the upload writes its destination.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct FilesReplacePlanResult {
    /// The partial is ready and can be moved over the destination when the
    /// upload is done. `false`: write the destination itself.
    pub staged: bool,
    /// A file is at the destination now, so a cancelled in-place upload must
    /// not remove it.
    pub existed: bool,
}

impl From<crate::files::ReplacePlan> for FilesReplacePlanResult {
    fn from(plan: crate::files::ReplacePlan) -> Self {
        use crate::files::ReplacePlan;
        match plan {
            ReplacePlan::Staged => Self {
                staged: true,
                existed: true,
            },
            ReplacePlan::InPlace { existed } => Self {
                staged: false,
                existed,
            },
        }
    }
}

impl From<FilesReplacePlanResult> for crate::files::ReplacePlan {
    fn from(result: FilesReplacePlanResult) -> Self {
        if result.staged {
            Self::Staged
        } else {
            Self::InPlace {
                existed: result.existed,
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilesStatParams {
    pub connection_id: Option<String>,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilesMkdirParams {
    pub connection_id: Option<String>,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilesSetPermissionsParams {
    pub connection_id: Option<String>,
    pub path: String,
    /// The low 12 bits of a Unix mode (e.g. `0o755`).
    pub mode: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilesSetOwnerParams {
    pub connection_id: Option<String>,
    pub path: String,
    /// New owner user id, or `None`/absent to leave it unchanged.
    #[serde(default)]
    pub uid: Option<u32>,
    /// New owner group id, or `None`/absent to leave it unchanged.
    #[serde(default)]
    pub gid: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilesCreateSymlinkParams {
    pub connection_id: Option<String>,
    /// The path the link points at (stored verbatim; may be relative/dangling).
    pub target: String,
    /// The path of the new link to create.
    pub link_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilesCopyParams {
    pub connection_id: Option<String>,
    /// Source path (same backend as `dest`).
    pub src: String,
    /// Destination path (same backend as `src`).
    pub dest: String,
}

/// Params for [`CONNECTION_FILES_REALPATH`] (#5333).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilesRealpathParams {
    pub connection_id: Option<String>,
    /// Path to resolve. Its final name need not exist.
    pub path: String,
}

/// Result of [`CONNECTION_FILES_REALPATH`] (#5333).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FilesRealpathResult {
    /// The real spelling: symlinks, `.` and `..` resolved; a missing final
    /// name appended to its parent folder's real spelling.
    pub path: String,
}

/// Params for [`CONNECTION_FILES_TRUNCATE`] (#5736).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilesTruncateParams {
    pub connection_id: Option<String>,
    /// The regular file to shorten. A symlink, directory or other
    /// non-regular file is refused.
    pub path: String,
    /// The length to shorten it to. Larger than the file's current size is
    /// refused: the call never extends a file.
    pub length: u64,
}

/// Result of [`CONNECTION_FILES_TRUNCATE`] (#5736).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FilesTruncateResult {
    /// The file's size after the call, measured afterwards, so the caller
    /// can confirm it before appending.
    pub size: u64,
}

/// Type alias for backward compatibility — stat results use the same shape
/// as [`FileEntry`] from the core crate.
pub type FilesStatResult = FileEntry;

/// Params for [`CONNECTION_FILES_READ_RANGE`] (#3587).
///
/// A `length` of `0` reads nothing and only answers whether the target
/// supports ranged access — the desktop's per-session capability probe.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilesReadRangeParams {
    pub connection_id: Option<String>,
    pub path: String,
    /// Byte offset to start reading at.
    pub offset: u64,
    /// Bytes to read, at most [`MAX_RANGE_BYTES`](crate::files::MAX_RANGE_BYTES).
    pub length: u32,
}

/// Result of [`CONNECTION_FILES_READ_RANGE`] (#3587).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilesReadRangeResult {
    /// Base64-encoded bytes read.
    pub data: String,
    /// `true` when fewer than `length` bytes were available: the end of the
    /// file was reached.
    pub eof: bool,
}

/// Params for [`CONNECTION_FILES_WRITE_RANGE`] (#3587).
///
/// `offset == 0` creates or truncates the file; a larger `offset` appends and
/// requires the file to hold exactly `offset` bytes already. With
/// [`create_new`](Self::create_new) (protocol 0.30.0, #4433) an `offset == 0`
/// write is an exclusive create instead.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilesWriteRangeParams {
    pub connection_id: Option<String>,
    pub path: String,
    /// Byte offset the slice starts at.
    pub offset: u64,
    /// Base64-encoded bytes, at most
    /// [`MAX_RANGE_BYTES`](crate::files::MAX_RANGE_BYTES) once decoded.
    pub data: String,
    /// Exclusive create (protocol 0.30.0, #4433): only with `offset == 0`,
    /// create the file only if nothing holds `path` yet, answering
    /// [`FILE_ALREADY_EXISTS`](super::errors::FILE_ALREADY_EXISTS) — without
    /// writing — otherwise. Omitted when `false`, so the request is unchanged
    /// for older agents; send it only to an agent that advertises
    /// [`Capabilities::file_create_new`], since an older one ignores it and
    /// truncates.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub create_new: bool,
}

// ── connection.processes.* ──────────────────────────────────────────

/// Params for `connection.processes.list`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProcessesListParams {
    /// Connection/session to scope the operation to. `None` = the agent's own
    /// host (local sessions).
    pub connection_id: Option<String>,
    /// The key that ranks the processes before the cap (protocol 0.66.0,
    /// #9208). Absent = CPU. An older agent ignores it and ranks by CPU; its
    /// reply then carries no [`ProcessesListResult::ranked_by`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sort_by: Option<ProcessSortKey>,
    /// Keep only processes whose name or user contains this text, or whose pid
    /// equals it (protocol 0.66.0, #9208). Absent = no filter. An older agent
    /// ignores it, so the desktop filters its reply itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filter: Option<String>,
}

/// Result of `connection.processes.list`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProcessesListResult {
    pub processes: Vec<ProcessInfo>,
    /// The key that picked the top processes, with the filter already applied
    /// (protocol 0.66.0, #9208). Absent from an older agent's reply: it ranked
    /// by CPU and did not filter.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ranked_by: Option<ProcessSortKey>,
    /// `true` when the CPU values are `ps` averages, not current use (a remote
    /// session whose host has no readable `/proc`, #9339). Absent = current.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cpu_is_average: bool,
}

/// Params for `connection.processes.kill`.
///
/// Targets the exact numeric `pid` — never a name match — with one of the named
/// signals of [`KillSignal`] (serialized camelCase: `"term"`, `"kill"`,
/// `"usr1"`, …). A host that cannot deliver the signal answers with an error.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProcessKillParams {
    /// Connection/session to scope the operation to. `None` = the agent's own
    /// host (local sessions).
    pub connection_id: Option<String>,
    /// Exact process id to terminate.
    pub pid: u32,
    /// Signal to deliver (SIGTERM by default in the UI).
    pub signal: KillSignal,
}

// ── connection.sshAlgorithms (#5896) ────────────────────────────────

/// Params for `connection.sshAlgorithms`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SshAlgorithmsParams {
    /// The session to ask about; it must be held by the calling client.
    pub session_id: String,
}

/// Result of `connection.sshAlgorithms`: `algorithms` is `null` for a
/// non-SSH session, or one whose session daemon predates the report.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SshAlgorithmsResult {
    #[serde(default)]
    pub algorithms: Option<SshNegotiatedAlgorithms>,
}

// ── connection.serialLineState / connection.serialLine (#6761) ───────

/// Params for `connection.serialLineState`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SerialLineStateParams {
    /// The session to ask about; it must be held by the calling client.
    pub session_id: String,
}

/// Result of `connection.serialLineState` and `connection.serialLine`:
/// `state` is `null` (only from `serialLineState`) for a session without a
/// serial line to control — not a serial session, a port being reopened, or
/// a session daemon started by an older agent.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SerialLineStateResult {
    #[serde(default)]
    pub state: Option<SerialLineState>,
}

/// Params for `connection.serialLine`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SerialLineParams {
    /// The serial session to act on; it must be held by the calling client.
    pub session_id: String,
    /// The line action, in the desktop's IPC shape
    /// (`{"kind": "sendBreak", "durationMs": 300}`, …).
    pub action: SerialLineAction,
}

// ── connection.telnetCommand (#9568, #9570) ─────────────────────────

/// Params for `connection.telnetCommand`. The result is an empty object.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TelnetCommandParams {
    /// The telnet session to send the command on; it must be held by the
    /// calling client.
    pub session_id: String,
    /// The command: `"break"` (`IAC BRK`) or `"areYouThere"` (`IAC AYT`).
    pub command: TelnetCommand,
}

// ── agent.shutdown ──────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentShutdownParams {
    /// Optional reason: "update", "user", etc.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentShutdownResult {
    /// Number of sessions that were detached (left running in daemons).
    pub detached_sessions: u32,
}

// ── update auth token (#3213) ───────────────────────────────────────

/// The per-instance update auth token carried on `agent.request_update` /
/// `agent.request_deferred_update` (#3213).
///
/// A transparent string on the wire; its only purpose as a newtype is a
/// **redacted** `Debug`, so a logged params struct never leaks the secret.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct UpdateAuthToken(pub String);

impl UpdateAuthToken {
    /// The plaintext token.
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for UpdateAuthToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("UpdateAuthToken(<redacted>)")
    }
}

// ── agent.request_deferred_update ───────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRequestDeferredUpdateParams {
    /// Absolute path (on the agent host) to the new agent binary to stage.
    /// Omit to apply an update the agent already staged itself (self-update).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub binary_path: Option<String>,
    /// Optional target version label (bookkeeping only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// Expected lowercase-hex SHA-256 digest of the binary at `binary_path`,
    /// computed by the initiator (the desktop hashes the bytes it uploads). The
    /// agent re-verifies the staged bytes against this immediately before the
    /// swap. Sent whenever `binary_path` is; omitted for a self-staged
    /// "Apply Now", where the agent uses the digest it recorded at download.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_sha256: Option<String>,
    /// Detached Ed25519 signature (standard base64 of the 64 raw bytes — the
    /// contents of the published `<binary>.sig` sidecar) over
    /// `b"termihub-agent-update-v1\0" || SHA-256(binary)` (#3213). A
    /// release-built agent refuses to apply a binary without a signature that
    /// verifies against its compiled-in release key. Omitted for a self-staged
    /// "Apply Now", where the agent uses the signature it recorded at download.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signature: Option<String>,
    /// The agent instance's per-instance update auth token (#3213).
    /// Required — in addition to the `signature` — before the agent stages or
    /// applies any binary; a missing or wrong token is refused with
    /// `UPDATE_UNAUTHORIZED`. The desktop reads it from the owner-only file whose
    /// path the agent advertises as `update_auth_token_path` in `initialize`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth_token: Option<UpdateAuthToken>,
    /// Explicit version pin for a **matched downgrade** (#3213). The
    /// agent refuses a binary older than itself unless this is set, equals the
    /// requesting desktop's own `client_version`, and equals the binary's
    /// embedded build version. Also refuses any binary whose version differs from
    /// a pin that is set. Only honoured together with `binary_path`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned_version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRequestDeferredUpdateResult {
    /// `true` if the update was applied immediately (agent was idle); `false`
    /// if it was deferred until the last session disconnects.
    pub applied: bool,
    /// Number of sessions still active (0 when applied immediately).
    pub active_sessions: u32,
}

// ── agent.cancel_deferred_update ────────────────────────────────────

/// Params for `agent.cancel_deferred_update` (protocol 0.54.0, #7126).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCancelDeferredUpdateParams {
    /// The agent instance's per-instance update auth token (#3213),
    /// required as for the other update RPCs: a missing or wrong token is
    /// refused with `UPDATE_UNAUTHORIZED`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth_token: Option<UpdateAuthToken>,
}

/// Result of `agent.cancel_deferred_update` (protocol 0.54.0, #7126).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCancelDeferredUpdateResult {
    /// `true` when a staged update was put on hold; `false` when none was
    /// staged (already applied, or never staged).
    pub cancelled: bool,
}

// ── agent.request_update ────────────────────────────────────────────

/// Params for `agent.request_update` — a coordinated update (#1351).
///
/// Same staging inputs as [`AgentRequestDeferredUpdateParams`], because the
/// binary swap itself *is* the deferred path: coordination decides when it is
/// polite to apply, not how. What this adds is the courtesy window — every other
/// host is told first and given a chance to leave cleanly.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRequestUpdateParams {
    /// Absolute path (on the agent host) to the new agent binary to stage.
    /// Omit to apply an update the agent already staged itself (self-update).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub binary_path: Option<String>,
    /// Optional target version label (bookkeeping only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// Expected lowercase-hex SHA-256 digest of the binary at `binary_path`,
    /// computed by the initiator (the desktop hashes the bytes it uploads). The
    /// agent re-verifies the staged bytes against this immediately before the
    /// swap. Sent whenever `binary_path` is; omitted for a self-staged
    /// "Apply Now", where the agent uses the digest it recorded at download.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_sha256: Option<String>,
    /// Detached Ed25519 signature (standard base64 of the 64 raw bytes — the
    /// contents of the published `<binary>.sig` sidecar) over
    /// `b"termihub-agent-update-v1\0" || SHA-256(binary)` (#3213). A
    /// release-built agent refuses to apply a binary without a signature that
    /// verifies against its compiled-in release key. Omitted for a self-staged
    /// "Apply Now", where the agent uses the signature it recorded at download.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signature: Option<String>,
    /// The agent instance's per-instance update auth token (#3213).
    /// Required — in addition to the `signature` — before the agent stages or
    /// applies any binary; a missing or wrong token is refused with
    /// `UPDATE_UNAUTHORIZED`. The desktop reads it from the owner-only file whose
    /// path the agent advertises as `update_auth_token_path` in `initialize`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth_token: Option<UpdateAuthToken>,
    /// Explicit version pin for a **matched downgrade** (#3213). The
    /// agent refuses a binary older than itself unless this is set, equals the
    /// requesting desktop's own `client_version`, and equals the binary's
    /// embedded build version. Also refuses any binary whose version differs from
    /// a pin that is set. Only honoured together with `binary_path`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned_version: Option<String>,
    /// How long other hosts get to disconnect before the update proceeds
    /// anyway. Omit for the default 10 s
    /// (`ACK_TIMEOUT` in the agent's `update` module); tests use a short window
    /// so they need not sit through it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ack_timeout_secs: Option<u64>,
}

/// Result of `agent.request_update`.
///
/// Reports the coordination outcome as well as the apply outcome, so the
/// initiating desktop can say *"3 hosts were notified, 1 was still connected"*
/// rather than only "done". `allAcked: false` is not an error — the update
/// proceeded — it means someone was still attached when it did. That host is
/// not cut off: its worker keeps running until it reconnects (#4037).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentRequestUpdateResult {
    /// `true` if the update was applied immediately (agent was idle); `false`
    /// if it was deferred until the last session disconnects.
    pub applied: bool,
    /// Number of sessions still active (0 when applied immediately).
    pub active_sessions: u32,
    /// How many *other* hosts were sent the `agent.update_pending` notice.
    pub notified_clients: u32,
    /// `true` when every notified host disconnected inside the window (or there
    /// was nobody to notify); `false` when the window closed with hosts still
    /// attached, or when no host-wide view was available.
    pub all_acked: bool,
    /// `client_id`s still attached when the window closed. Empty on the happy
    /// path.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub remaining_clients: Vec<String>,
}

// ── agent.update_pending (notification payload) ─────────────────────

/// JSON-RPC method name for the coordinated-update notice (#1351).
///
/// Broadcast (Agent → every *other* Desktop) when one host calls
/// `agent.request_update`. The receiving desktop surfaces the "being updated by
/// another host" notice, suspends its sessions, disconnects cleanly, and queues
/// an auto-reconnect to the new version.
///
/// Its delivery path is the only one in the agent that is **cross-worker**: the
/// per-process notification channel is single-consumer and can only ever reach
/// this worker's own client, so this travels through the registry daemon's
/// broadcast (ADR-11 / #1574) to reach the other hosts' workers.
pub const AGENT_UPDATE_PENDING: &str = "agent.update_pending";

/// Payload of an [`AGENT_UPDATE_PENDING`] notification.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdatePendingNotification {
    /// Version of the desktop client that requested the update, so the notice
    /// can name who is updating the agent. `"unknown"` when the requester's
    /// record could not be read.
    pub requested_by_version: String,
    /// How long the agent expects to be unavailable, for the notice's restart
    /// progress. An estimate, not a guarantee.
    pub estimated_restart_secs: u64,
}

// ── monitoring.subscribe ────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonitoringSubscribeParams {
    /// `"self"` for the agent's own host, or a connection ID for a jump target.
    pub host: String,
    /// Collection interval in milliseconds (default: 2000).
    pub interval_ms: Option<u64>,
}

// ── monitoring.unsubscribe ──────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonitoringUnsubscribeParams {
    pub host: String,
}

// ── monitoring.data (notification payload) ──────────────────────────

/// System statistics sent as a `monitoring.data` notification.
///
/// This is the core [`SystemStats`] field set plus the monitored `host`
/// identifier. The stats are flattened so the wire shape stays a flat object
/// (`{host, hostname, uptimeSeconds, …}`), while the field set is defined once
/// on [`SystemStats`] rather than hand-maintained here.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitoringData {
    /// `"self"` or connection ID identifying the monitored host.
    pub host: String,
    /// The collected system statistics, flattened into this object.
    #[serde(flatten)]
    pub stats: SystemStats,
}

impl MonitoringData {
    /// Build a notification payload from a monitored host id and its stats.
    pub fn new(host: String, stats: SystemStats) -> Self {
        Self { host, stats }
    }
}

// ── monitoring.status (notification payload) ────────────────────────

/// A monitored host's collect-loop status transition, sent as a
/// `connection.monitoring.status` notification (#3321).
///
/// The agent emits one on every [`CollectLoopState`](crate::monitoring::CollectLoopState)
/// transition (`live`, `stale`, `reconnecting`, `offline`), so the desktop can
/// mirror the agent's own status instead of inferring it from missing samples.
/// Backward compatible in both directions: an older desktop drops the unknown
/// notification, and a newer desktop talking to an older agent (which never
/// sends it) falls back to inference.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitoringStatusNotification {
    /// `"self"` or connection ID identifying the monitored host.
    pub host: String,
    /// The loop's new status.
    pub status: MonitorStatus,
    /// Why the loop is not `live` (`"transport"`, `"parse"` or, since #5488,
    /// `"unsupported"`); absent for `live` and when no failure caused the
    /// transition.
    ///
    /// A reason this build does not know (one a newer agent adds) reads as
    /// absent rather than failing the whole report, so the status itself is
    /// still applied.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "lenient_monitor_status_reason"
    )]
    pub reason: Option<MonitorStatusReason>,
}

/// Deserialize an optional [`MonitorStatusReason`], reading an unknown value as
/// `None` instead of an error (forward compatibility, #5488).
fn lenient_monitor_status_reason<'de, D>(
    deserializer: D,
) -> Result<Option<MonitorStatusReason>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(value.and_then(|v| serde_json::from_value(v).ok()))
}

// ── agent.update_available (notification payload) ───────────────────

/// JSON-RPC method name for the agent self-update notification (#1355).
///
/// Emitted (Agent → Desktop) when the agent's background GitHub poll finds a
/// newer release; the desktop surfaces it as the self-update toast.
pub const AGENT_UPDATE_AVAILABLE: &str = "agent.update_available";

/// Payload of an [`AGENT_UPDATE_AVAILABLE`] notification.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAvailableNotification {
    /// The agent's currently running version (`CARGO_PKG_VERSION`).
    pub current_version: String,
    /// The newer version available on GitHub Releases (release tag semver).
    pub available_version: String,
    /// Download URL of the matching binary asset, when one is published for
    /// this platform.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub download_url: Option<String>,
    /// `true` once the binary has been downloaded and SHA-256-verified to the
    /// agent's staging path; `false` when only a newer version was detected.
    pub staged: bool,
}

// ── tunnel.* (agent-hosted forwarding, #2185) ───────────────────────
//
// An agent-hosted tunnel runs its SSH client and listen socket on the agent;
// the desktop keeps only control (start/stop/status over this RPC). Endpoint
// semantics: `docs/architecture/services.md#tunnel-endpoints`.

/// Which forwarding mode an agent-hosted tunnel runs.
///
/// **Local** (`ssh -L`), **remote** (`ssh -R`), and **dynamic** (`ssh -D`,
/// SOCKS5) are all implemented (#2185, #2198). Tagged so further variants can be
/// added additively without breaking the existing shape.
#[cfg(feature = "ssh")]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum TunnelForwardSpec {
    /// Local (`ssh -L`) forwarding: the listen socket binds on the agent and the
    /// target is resolved from the SSH server's network.
    Local(LocalForwardConfig),
    /// Remote (`ssh -R`) forwarding: the SSH server binds the listen socket and
    /// the target is resolved from the agent (the tunnel host).
    Remote(RemoteForwardConfig),
    /// Dynamic (`ssh -D`, SOCKS5) forwarding: the SOCKS proxy listen socket binds
    /// on the agent (loopback by default) and each connection's target is chosen
    /// by the SOCKS client and resolved from the SSH server's network.
    Dynamic(DynamicForwardConfig),
}

/// Params for `tunnel.start`.
#[cfg(feature = "ssh")]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelStartParams {
    /// The desktop's tunnel id, used as the key for later stop/status.
    pub tunnel_id: String,
    /// The SSH connection the agent opens to the "via" server (already resolved
    /// desktop-side, including any inline jump-host chain).
    pub ssh_config: SshSessionConfig,
    /// The forwarding mode and its configuration.
    pub forward: TunnelForwardSpec,
}

/// Result of `tunnel.start`.
#[cfg(feature = "ssh")]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelStartResult {
    /// The `host:port` the listen socket bound on the agent.
    pub bound_address: String,
    /// Who can reach the listen socket (loopback → agent-only).
    pub reachable_from: ReachableFrom,
}

/// Params for `tunnel.stop`.
#[cfg(feature = "ssh")]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelStopParams {
    /// The tunnel id to stop.
    pub tunnel_id: String,
}

/// Result of `tunnel.stop`.
#[cfg(feature = "ssh")]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelStopResult {
    /// Whether a running tunnel with that id was found and stopped.
    pub stopped: bool,
}

/// Params for `tunnel.status`.
#[cfg(feature = "ssh")]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelStatusParams {
    /// The tunnel id to inspect.
    pub tunnel_id: String,
}

/// Result of `tunnel.status`.
#[cfg(feature = "ssh")]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelStatusResult {
    /// Whether the tunnel is currently forwarding on this agent.
    pub running: bool,
    /// Live traffic counters (present only when running).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stats: Option<TunnelStats>,
    /// The `host:port` the listen socket bound on the agent (present only when
    /// running).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bound_address: Option<String>,
    /// Who can reach the listen socket (present only when running).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reachable_from: Option<ReachableFrom>,
}

// ── service.* (agent-hosted embedded servers, #2192) ────────────────
//
// An agent-hosted embedded server (HTTP/FTP/TFTP) runs its listen socket on the
// agent; the desktop keeps only control (start/stop/status over this RPC). The
// agent creates the server from its `ServiceRegistry` by `service_id`, keyed for
// later stop/status by the desktop-chosen `instance_id`.

/// Params for `service.start`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceStartParams {
    /// The desktop's instance id, used as the key for later stop/status.
    pub instance_id: String,
    /// Which registered service type to start (e.g. `"http_server"`).
    pub service_id: String,
    /// The service's config JSON (an `EmbeddedServerConfig` for the servers).
    pub config: Value,
}

/// Result of `service.start`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceStartResult {
    /// The service's lifecycle status once started.
    pub status: ServiceStatus,
    /// The latest status payload streamed on the service's event channel, if any
    /// (the `ServerState` for the embedded servers).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<Value>,
}

// ── tool.start / tool.cancel / tool.event / tool.done (#3353) ─────────
//
// Streaming tool runs. `tool.start` launches a core `ToolRegistry` tool in a
// cancellable task on the agent and returns at once; every streamed
// `ToolEvent` reaches the desktop in `tool.event` notifications (batched), and
// the run ends with exactly one `tool.done`. The desktop picks the `run_id` so it
// can route notifications before `tool.start` even answers.

/// Params for `tool.start`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToolStartParams {
    /// Desktop-chosen run id (unique per connection), the key for every
    /// `tool.event` / `tool.done` notification and for `tool.cancel`.
    pub run_id: String,
    /// Which registered tool to run (e.g. `"ping_sweep"`).
    pub tool_id: String,
    /// The tool's camelCase params — the same object `tool.run` takes.
    #[serde(default)]
    pub params: Value,
}

/// Result of `tool.start`: the run was accepted and is now running.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToolStartResult {
    /// The accepted run id (echoes the request).
    pub run_id: String,
}

/// Params for `tool.cancel`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToolCancelParams {
    /// The run to cancel.
    pub run_id: String,
}

/// Result of `tool.cancel`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToolCancelResult {
    /// `true` when a running run was found and signalled; `false` when the id is
    /// unknown or the run already finished (cancel is idempotent).
    pub cancelled: bool,
}

/// `tool.event` notification params: one batch of a run's streamed events, in
/// emission order. Each event has the same `{kind, payload}` shape `tool.run`
/// returns in its `events` array.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolEventNotification {
    /// The run these events belong to.
    pub run_id: String,
    /// The batched events (never empty).
    pub events: Vec<crate::tool::ToolEvent>,
}

/// `tool.done` notification params: the run finished. Sent exactly once per
/// accepted run, after its last `tool.event`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToolDoneNotification {
    /// The run that finished.
    pub run_id: String,
    /// The run's aggregate (stats / summary), the same value `tool.run` returns
    /// as `result`. Absent when the run failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    /// Why the run failed. Absent on success (including a cancelled run that
    /// returned its partial aggregate).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// The failure's stable machine slug (protocol 0.50.0, #6846) — e.g.
    /// `dns`, `timeout`, `unreachable`, `permission_denied`,
    /// `invalid_params`. Absent on success, for an uncategorised failure, and
    /// from an older agent; the desktop then types the failure by its text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    /// `true` when the run stopped early — `tool.cancel`, or the agent's
    /// per-run lifetime cap.
    #[serde(default)]
    pub cancelled: bool,
    /// Events the agent had to drop because its bounded per-run buffer was full
    /// (`0` in normal operation).
    #[serde(default)]
    pub dropped_events: u64,
}

/// Params for `service.stop`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceStopParams {
    /// The instance id to stop.
    pub instance_id: String,
}

/// Result of `service.stop`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceStopResult {
    /// Whether a running instance with that id was found and stopped.
    pub stopped: bool,
}

/// Params for `service.pause` (#2607).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServicePauseParams {
    /// The instance id to pause in place.
    pub instance_id: String,
}

/// Result of `service.pause` (#2607).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServicePauseResult {
    /// Whether a running instance with that id was found and paused.
    pub paused: bool,
}

/// Params for `service.resume` (#2607).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceResumeParams {
    /// The instance id to resume in place.
    pub instance_id: String,
}

/// Result of `service.resume` (#2607).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceResumeResult {
    /// Whether a running instance with that id was found and resumed.
    pub resumed: bool,
}

/// Params for `service.status`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceStatusParams {
    /// The instance id to inspect.
    pub instance_id: String,
}

/// Result of `service.status`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceStatusResult {
    /// Whether the instance is currently hosted on this agent.
    pub running: bool,
    /// The service's lifecycle status (present only when running).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<ServiceStatus>,
    /// The latest status payload streamed on its event channel (present only when
    /// running, and only once at least one event has been emitted).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<Value>,
}

// ── embedded_server.activity / clear_activity (#3453) ───────────────
//
// The access log and detailed stats of an agent-hosted embedded server live on
// the agent (in its `EmbeddedServerService`); these methods let the desktop
// read and clear them. `serverId` is the `instanceId` the desktop started the
// server under with `service.start`. The snapshot is the same core
// `ActivitySnapshot` the desktop-hosted path returns, so it carries no
// passwords, `Authorization` headers or HTTP query strings.

/// Params for `embedded_server.activity`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddedServerActivityParams {
    /// The hosted server's instance id (the desktop config id).
    pub server_id: String,
    /// Return only entries with a larger `seq`; all retained entries when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub since_seq: Option<u64>,
}

/// Result of `embedded_server.activity`.
#[cfg(feature = "embedded-servers")]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddedServerActivityResult {
    /// The server's activity, or `null` when no such server is hosted here.
    #[serde(default)]
    pub activity: Option<crate::embedded_servers::activity::ActivitySnapshot>,
}

/// Params for `embedded_server.clear_activity`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddedServerClearActivityParams {
    /// The hosted server's instance id (the desktop config id).
    pub server_id: String,
    /// Clear only entries with a `seq` at or below this one: the requests shown
    /// when Clear was pressed (protocol 0.68.0, #9830). The whole log when
    /// absent; an older agent ignores it and clears the whole log.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub up_to_seq: Option<u64>,
}

/// Result of `embedded_server.clear_activity`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddedServerClearActivityResult {
    /// Whether a hosted server with that id was found and its log cleared.
    pub cleared: bool,
}

// ── docker.list_containers (#3424) ──────────────────────────────────
//
// A `docker ps -a`-style listing of the agent host's container runtime, so the
// connection editor can offer a picker for an agent-hosted Docker connection's
// existing container instead of a typed name/ID. The agent reaches the runtime
// exactly as an agent-hosted Docker session would.

/// Params for `docker.list_containers`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DockerListContainersParams {
    /// The connection's `runtime` setting; `auto` (detect Docker, then Podman)
    /// when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runtime: Option<crate::config::ContainerRuntime>,
}

/// One container in a `docker.list_containers` result. Field-for-field the
/// core `backends::docker::ContainerInfo` the desktop's local picker shows.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DockerContainerEntry {
    /// Full container ID.
    pub id: String,
    /// Primary container name without the leading `/` (short ID when unnamed).
    pub name: String,
    /// Image the container was created from (empty when unknown).
    #[serde(default)]
    pub image: String,
    /// Machine-readable state (`running`, `exited`, …; empty when unknown).
    #[serde(default)]
    pub state: String,
    /// Human-readable status (e.g. `Up 3 hours`).
    #[serde(default)]
    pub status: String,
    /// Whether the container is running (only running ones accept a shell).
    #[serde(default)]
    pub running: bool,
    /// Docker Compose project (`com.docker.compose.project` label), protocol
    /// 0.15.0+ (#3425). Omitted when absent; an older agent never sends it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compose_project: Option<String>,
    /// Docker Compose service (`com.docker.compose.service` label), protocol
    /// 0.15.0+ (#3425). Omitted when absent; an older agent never sends it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compose_service: Option<String>,
}

/// Result of `docker.list_containers`: running containers first, then by name.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DockerListContainersResult {
    pub containers: Vec<DockerContainerEntry>,
}

// ── serial.list_ports (#5069) ──────────────────────────────────────

/// Result of [`SERIAL_LIST_PORTS`]: the agent host's serial ports in natural
/// order (`COM3` before `COM10`), as `session::serial::list_serial_ports`
/// enumerates them.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SerialListPortsResult {
    /// Port paths / names; empty when the host has none.
    #[serde(default)]
    pub ports: Vec<String>,
    /// The ports worth offering, with the device behind each (protocol
    /// 0.52.0, #6932): on a macOS host one `cu.*` entry per device, without
    /// Bluetooth and debug consoles. Absent from an older agent, whose `ports`
    /// the desktop then shows as bare paths. `ports` stays the full
    /// enumeration, so a configured port that is hidden here still counts as
    /// present.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<Vec<crate::session::serial_port_info::SerialPortInfo>>,
}

/// One network address of the agent host (#6086).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HostAddress {
    /// The interface name (`eth0`, `en0`).
    pub name: String,
    /// The IPv4 address.
    pub addr: String,
}

/// Result of [`HOST_ADDRESSES`]: the agent host's IPv4 addresses, loopback
/// excluded, in the order the system lists them.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HostAddressesResult {
    #[serde(default)]
    pub addresses: Vec<HostAddress>,
}

// ── connection.exit / connection.error (notification payloads) ─────

/// Notification (agent → desktop): a session reported an error (#3759).
/// Params: [`ConnectionErrorNotification`].
pub const CONNECTION_ERROR: &str = "connection.error";

/// Payload of a [`CONNECTION_EXIT`] notification (agent → desktop, #3759).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ConnectionExitNotification {
    pub session_id: String,
    /// Process exit code; serialized as `null` when the backend reports none.
    pub exit_code: Option<i32>,
    /// Why the session's link ended on its own (0.38.0+, #5732): the server
    /// closed it, an I/O error, a timeout, or (0.40.0+, #5783) its device is
    /// gone for good — the backend's
    /// [`end_cause`](crate::connection::ConnectionType::end_cause). Omitted
    /// when the backend cannot tell, after a deliberate close, and by an agent
    /// older than 0.38.0. A value this build does not know reads as absent,
    /// so a newer agent's cause never makes the notification unreadable.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "lenient_end_cause"
    )]
    pub end_cause: Option<SessionEndCause>,
    /// The real exit status of the session's process when it exited on its
    /// own (0.39.0+, #5742): a shell on the agent where the user typed `exit`
    /// sends `0`; a Docker session reports its exec's or stopped container's
    /// code (0.40.0+, #5783), an SSH session its remote shell's status
    /// (#5801). Omitted when the backend has no process status (another
    /// network session, a lost SSH link), after a deliberate close, and by an
    /// agent older than 0.39.0 — whose `exit_code` is always `0` and so never
    /// says how a process ended. `exit_code` carries the same value when this
    /// is present.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_status: Option<i32>,
}

/// Read an optional [`SessionEndCause`], treating a value this build does not
/// know (a newer agent's cause) as absent instead of failing the payload.
fn lenient_end_cause<'de, D>(deserializer: D) -> Result<Option<SessionEndCause>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(value.and_then(|v| serde_json::from_value(v).ok()))
}

/// Payload of a [`CONNECTION_ERROR`] notification (agent → desktop, #3759).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ConnectionErrorNotification {
    pub session_id: String,
    /// Human-readable error message.
    pub message: String,
}

// ── Zero-copy params for the hot output paths (#3759) ──────────────
//
// `serde_json::to_value(&dto)` copies every string into the resulting `Value`,
// which for `connection.output` / `agent.forward.data` means a second copy of
// each base64 chunk. These two DTOs sit on per-chunk paths, so they convert by
// *moving* their fields into the params object instead. The wire shape is still
// the derive's: `hot_path_into_params_matches_the_derived_serialization` pins
// each conversion byte-for-byte against `serde_json::to_value`.

impl ConnectionOutputNotification {
    /// Build the notification params, moving the (large) `data` string rather
    /// than copying it. Byte-identical to `serde_json::to_value(&self)`.
    pub fn into_params(self) -> Value {
        let mut map = serde_json::Map::new();
        map.insert("session_id".to_owned(), Value::String(self.session_id));
        map.insert("data".to_owned(), Value::String(self.data));
        if let Some(id) = self.replay_id {
            map.insert("replay_id".to_owned(), Value::from(id));
        }
        Value::Object(map)
    }
}

impl AgentForwardDataParams {
    /// Build the notification params, moving the (large) `data` string rather
    /// than copying it. Byte-identical to `serde_json::to_value(&self)`.
    pub fn into_params(self) -> Value {
        let mut map = serde_json::Map::new();
        map.insert("stream_id".to_owned(), Value::String(self.stream_id));
        map.insert("data".to_owned(), Value::String(self.data));
        Value::Object(map)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Every connection-definition DTO accepts the legacy
    /// `resilientReconnect` key on read (explicit value preserved) and carries
    /// only the unified `autoReconnect` key afterwards, so a mixed-version
    /// desktop/agent pair interoperates in both directions.
    #[test]
    fn connection_dtos_accept_legacy_resilient_reconnect_key() {
        let def: ConnectionDefinition = serde_json::from_value(json!({
            "id": "c1", "name": "n", "session_type": "ssh",
            "config": { "host": "h", "resilientReconnect": false }
        }))
        .unwrap();
        assert_eq!(def.config, json!({ "host": "h", "autoReconnect": false }));

        let create: ConnectionCreateParams = serde_json::from_value(json!({
            "name": "n", "type": "ssh",
            "config": { "resilientReconnect": true },
            "folder_id": null, "terminal_options": null, "icon": null
        }))
        .unwrap();
        assert_eq!(create.config, json!({ "autoReconnect": true }));

        let update: ConnectionUpdateParams = serde_json::from_value(json!({
            "id": "c1", "config": { "resilientReconnect": false }
        }))
        .unwrap();
        assert_eq!(update.config, Some(json!({ "autoReconnect": false })));

        // Absent config stays absent / null config stays None.
        let update: ConnectionUpdateParams = serde_json::from_value(json!({ "id": "c1" })).unwrap();
        assert_eq!(update.config, None);
        let update: ConnectionUpdateParams =
            serde_json::from_value(json!({ "id": "c1", "config": null })).unwrap();
        assert_eq!(update.config, None);
    }

    /// Locks the `tunnel.start` wire contract against desktop/agent drift
    /// (#2185): the desktop builds this exact JSON — `forward` is the
    /// internally-tagged `TunnelForwardSpec::Local` shape (a `mode` discriminator
    /// plus the flattened local-forward fields). If either side changes the
    /// shape, this parse fails.
    #[cfg(feature = "ssh")]
    #[test]
    fn tunnel_start_params_parse_the_desktop_wire_shape() {
        let wire = serde_json::json!({
            "tunnelId": "t-1",
            "sshConfig": {
                "host": "bastion.corp",
                "port": 22,
                "username": "dev",
                "authMethod": "password",
                "password": "secret",
                "keyPath": null,
                "shell": null
            },
            "forward": {
                "mode": "local",
                "localHost": "127.0.0.1",
                "localPort": 5432,
                "remoteHost": "db.internal",
                "remotePort": 5432
            }
        });
        let params: TunnelStartParams =
            serde_json::from_value(wire).expect("desktop tunnel.start shape must parse");
        assert_eq!(params.tunnel_id, "t-1");
        assert_eq!(params.ssh_config.host, "bastion.corp");
        let TunnelForwardSpec::Local(forward) = &params.forward else {
            panic!("expected a local forward spec");
        };
        assert_eq!(forward.local_host, "127.0.0.1");
        assert_eq!(forward.local_port, 5432);
        assert_eq!(forward.remote_host, "db.internal");
        assert_eq!(forward.remote_port, 5432);
    }

    // ── connections.* result DTOs ───────────────────────────────────────

    /// The `ConnectionDefinition` wire bytes must stay snake_case and in a stable
    /// field order — the agent serializes this type directly and the desktop
    /// parses it. Changing any key or the order is a WIRE BREAK.
    #[test]
    fn connection_definition_serializes_to_stable_snake_case_wire() {
        let def = ConnectionDefinition {
            id: "conn-1".to_string(),
            name: "Build Shell".to_string(),
            session_type: "shell".to_string(),
            config: json!({ "shell": "/bin/bash" }),
            persistent: true,
            folder_id: Some("folder-1".to_string()),
            terminal_options: None,
            icon: None,
            icon_color: None,
            icon_emoji: None,
            description: None,
            last_used_at: None,
            source_file: None,
        };
        // `serde_json` (no `preserve_order`) emits struct fields in declaration
        // order; optional None fields are skipped. This is byte-identical to the
        // pre-DUP-001 `ConnectionSnapshot`.
        assert_eq!(
            serde_json::to_string(&def).unwrap(),
            r#"{"id":"conn-1","name":"Build Shell","session_type":"shell","config":{"shell":"/bin/bash"},"persistent":true,"folder_id":"folder-1"}"#
        );
    }

    /// Present optional fields (`terminal_options`, `icon`, `source_file`) appear
    /// on the wire in declaration order.
    #[test]
    fn connection_definition_serializes_present_optionals() {
        let def = ConnectionDefinition {
            id: "ext-1".to_string(),
            name: "Team".to_string(),
            session_type: "local".to_string(),
            config: Value::Null,
            persistent: false,
            folder_id: None,
            terminal_options: Some(json!({ "fontSize": 14 })),
            icon: Some("Terminal".to_string()),
            icon_color: None,
            icon_emoji: None,
            description: None,
            last_used_at: None,
            source_file: Some("/home/pi/team.json".to_string()),
        };
        assert_eq!(
            serde_json::to_string(&def).unwrap(),
            r#"{"id":"ext-1","name":"Team","session_type":"local","config":null,"persistent":false,"folder_id":null,"terminal_options":{"fontSize":14},"icon":"Terminal","source_file":"/home/pi/team.json"}"#
        );
    }

    /// #5021: a definition's icon colour / emoji are on the wire only when set
    /// (after `icon`, before `source_file`), so an unstyled definition keeps the
    /// exact pre-#5021 bytes; an older agent's reply without them parses unset.
    #[test]
    fn connection_definition_icon_style_is_skipped_when_unset() {
        let def = ConnectionDefinition {
            id: "c".to_string(),
            name: "Prod".to_string(),
            session_type: "shell".to_string(),
            config: Value::Null,
            persistent: false,
            folder_id: None,
            terminal_options: None,
            icon: Some("Server".to_string()),
            icon_color: Some("red".to_string()),
            icon_emoji: Some("\u{1F680}".to_string()),
            description: None,
            last_used_at: None,
            source_file: None,
        };
        assert_eq!(
            serde_json::to_string(&def).unwrap(),
            "{\"id\":\"c\",\"name\":\"Prod\",\"session_type\":\"shell\",\"config\":null,\
             \"persistent\":false,\"folder_id\":null,\"icon\":\"Server\",\
             \"icon_color\":\"red\",\"icon_emoji\":\"\u{1F680}\"}"
        );
        let older: ConnectionDefinition =
            serde_json::from_value(json!({"id": "c", "name": "Prod", "session_type": "shell"}))
                .unwrap();
        assert_eq!(older.icon_color, None);
        assert_eq!(older.icon_emoji, None);
    }

    /// A full snake_case reply deserializes into `ConnectionDefinition`.
    #[test]
    fn connection_definition_parses_full_snake_case_reply() {
        let wire = json!({
            "id": "conn-abc",
            "name": "Build Shell",
            "session_type": "shell",
            "config": { "shell": "/bin/bash" },
            "persistent": true,
            "folder_id": "folder-1",
            "source_file": "/home/pi/team.json"
        });
        let def: ConnectionDefinition = serde_json::from_value(wire).unwrap();
        assert_eq!(def.id, "conn-abc");
        assert_eq!(def.session_type, "shell");
        assert!(def.persistent);
        assert_eq!(def.folder_id.as_deref(), Some("folder-1"));
        assert_eq!(def.source_file.as_deref(), Some("/home/pi/team.json"));
    }

    /// A minimal reply (only the required fields) parses with defaulted optionals
    /// — matching the old hand-parser's `unwrap_or`/`Value::Null` behaviour.
    #[test]
    fn connection_definition_parses_minimal_reply() {
        let wire = json!({ "id": "conn-1", "name": "Test", "session_type": "serial" });
        let def: ConnectionDefinition = serde_json::from_value(wire).unwrap();
        assert_eq!(def.config, Value::Null);
        assert!(!def.persistent);
        assert_eq!(def.folder_id, None);
        assert_eq!(def.terminal_options, None);
        assert_eq!(def.source_file, None);
    }

    /// A missing required field (`session_type`) fails to parse — the typed
    /// equivalent of the old parser returning `None`, so the desktop drops the
    /// entry (`filter_map(... .ok())`).
    #[test]
    fn connection_definition_rejects_missing_required_field() {
        let wire = json!({ "id": "conn-1", "name": "Test" });
        assert!(serde_json::from_value::<ConnectionDefinition>(wire).is_err());
    }

    /// `FolderDefinition` wire bytes stay snake_case and stably ordered.
    #[test]
    fn folder_definition_serializes_to_stable_snake_case_wire() {
        let folder = FolderDefinition {
            id: "folder-abc".to_string(),
            name: "Production".to_string(),
            parent_id: Some("folder-root".to_string()),
            is_expanded: true,
        };
        assert_eq!(
            serde_json::to_string(&folder).unwrap(),
            r#"{"id":"folder-abc","name":"Production","parent_id":"folder-root","is_expanded":true}"#
        );
    }

    /// A minimal folder reply parses with defaulted `parent_id`/`is_expanded`.
    #[test]
    fn folder_definition_parses_minimal_reply() {
        let wire = json!({ "id": "folder-1", "name": "Root" });
        let folder: FolderDefinition = serde_json::from_value(wire).unwrap();
        assert_eq!(folder.parent_id, None);
        assert!(!folder.is_expanded);
    }

    /// The desktop routes an agent-hosted `-R` tunnel as `forward.mode ==
    /// "remote"` with the flattened remote-forward fields. Locks that wire shape
    /// against desktop/agent drift (the `-R` twin of the local test above).
    #[cfg(feature = "ssh")]
    #[test]
    fn tunnel_start_params_parse_the_remote_wire_shape() {
        let wire = serde_json::json!({
            "tunnelId": "t-r",
            "sshConfig": {
                "host": "bastion.corp",
                "port": 22,
                "username": "dev",
                "authMethod": "password",
                "password": "secret",
                "keyPath": null,
                "shell": null
            },
            "forward": {
                "mode": "remote",
                "remoteHost": "0.0.0.0",
                "remotePort": 8080,
                "localHost": "127.0.0.1",
                "localPort": 3000
            }
        });
        let params: TunnelStartParams =
            serde_json::from_value(wire).expect("desktop remote tunnel.start shape must parse");
        assert_eq!(params.tunnel_id, "t-r");
        let TunnelForwardSpec::Remote(forward) = &params.forward else {
            panic!("expected a remote forward spec");
        };
        assert_eq!(forward.remote_host, "0.0.0.0");
        assert_eq!(forward.remote_port, 8080);
        assert_eq!(forward.local_host, "127.0.0.1");
        assert_eq!(forward.local_port, 3000);
    }

    /// The desktop routes an agent-hosted `-D` tunnel as `forward.mode ==
    /// "dynamic"` with the flattened dynamic-forward fields (just the SOCKS
    /// listen bind). Locks that wire shape against desktop/agent drift (the `-D`
    /// twin of the local/remote tests above, #2198).
    #[cfg(feature = "ssh")]
    #[test]
    fn tunnel_start_params_parse_the_dynamic_wire_shape() {
        let wire = serde_json::json!({
            "tunnelId": "t-d",
            "sshConfig": {
                "host": "bastion.corp",
                "port": 22,
                "username": "dev",
                "authMethod": "password",
                "password": "secret",
                "keyPath": null,
                "shell": null
            },
            "forward": {
                "mode": "dynamic",
                "localHost": "127.0.0.1",
                "localPort": 1080
            }
        });
        let params: TunnelStartParams =
            serde_json::from_value(wire).expect("desktop dynamic tunnel.start shape must parse");
        assert_eq!(params.tunnel_id, "t-d");
        let TunnelForwardSpec::Dynamic(forward) = &params.forward else {
            panic!("expected a dynamic forward spec");
        };
        assert_eq!(forward.local_host, "127.0.0.1");
        assert_eq!(forward.local_port, 1080);
    }

    #[cfg(feature = "ssh")]
    #[test]
    fn tunnel_start_result_serializes_camel_case() {
        let result = TunnelStartResult {
            bound_address: "127.0.0.1:5432".to_string(),
            reachable_from: ReachableFrom::AgentOnly,
        };
        let value = serde_json::to_value(&result).unwrap();
        assert_eq!(value["boundAddress"], "127.0.0.1:5432");
        assert_eq!(value["reachableFrom"], "agentOnly");
    }

    // ── service.* (agent-hosted embedded servers, #2192) ────────────

    /// Locks the `service.start` wire contract against desktop/agent drift
    /// (#2192): the desktop builds this exact JSON — `config` is the
    /// camelCase `EmbeddedServerConfig` shape carried opaquely. If either side
    /// changes the shape, this parse fails.
    #[test]
    fn service_start_params_parse_the_desktop_wire_shape() {
        let wire = json!({
            "instanceId": "srv-1",
            "serviceId": "http_server",
            "config": {
                "id": "srv-1",
                "name": "Docs",
                "serverType": "http",
                "rootDirectory": "/srv/docs",
                "bindHost": "0.0.0.0",
                "port": 8080,
                "readOnly": true,
                "directoryListing": true
            }
        });
        let params: ServiceStartParams =
            serde_json::from_value(wire).expect("desktop service.start shape must parse");
        assert_eq!(params.instance_id, "srv-1");
        assert_eq!(params.service_id, "http_server");
        assert_eq!(params.config["serverType"], "http");
        assert_eq!(params.config["port"], 8080);
    }

    /// Locks the `embedded_server.activity` / `.clear_activity` wire shape
    /// (#3453): camelCase `serverId` / `sinceSeq`, `sinceSeq` optional.
    #[test]
    fn embedded_server_activity_params_wire_shape() {
        let p: EmbeddedServerActivityParams =
            serde_json::from_value(json!({ "serverId": "srv-1", "sinceSeq": 7 })).unwrap();
        assert_eq!(p.server_id, "srv-1");
        assert_eq!(p.since_seq, Some(7));
        let p: EmbeddedServerActivityParams =
            serde_json::from_value(json!({ "serverId": "srv-1" })).unwrap();
        assert_eq!(p.since_seq, None);
        assert_eq!(
            serde_json::to_value(&p).unwrap(),
            json!({ "serverId": "srv-1" })
        );

        let c: EmbeddedServerClearActivityParams =
            serde_json::from_value(json!({ "serverId": "srv-2" })).unwrap();
        assert_eq!(c.server_id, "srv-2");
        assert_eq!(c.up_to_seq, None);
        assert_eq!(
            serde_json::to_value(&c).unwrap(),
            json!({ "serverId": "srv-2" })
        );
        let c: EmbeddedServerClearActivityParams =
            serde_json::from_value(json!({ "serverId": "srv-2", "upToSeq": 41 })).unwrap();
        assert_eq!(c.up_to_seq, Some(41));
        let r = serde_json::to_value(EmbeddedServerClearActivityResult { cleared: true }).unwrap();
        assert_eq!(r, json!({ "cleared": true }));
    }

    /// An unknown server reads back as `activity: null`; a missing member (a
    /// defensive reading) parses the same way.
    #[cfg(feature = "embedded-servers")]
    #[test]
    fn embedded_server_activity_result_null_and_missing_parse_as_none() {
        let r: EmbeddedServerActivityResult =
            serde_json::from_value(json!({ "activity": null })).unwrap();
        assert!(r.activity.is_none());
        let r: EmbeddedServerActivityResult = serde_json::from_value(json!({})).unwrap();
        assert!(r.activity.is_none());
    }

    #[test]
    fn service_start_result_serializes_camel_case_and_omits_absent_state() {
        let result = ServiceStartResult {
            status: ServiceStatus::Running,
            state: None,
        };
        let value = serde_json::to_value(&result).unwrap();
        assert_eq!(value["status"]["state"], "running");
        assert!(value.get("state").is_none());
    }

    #[test]
    fn service_status_result_running_carries_status_and_state() {
        let result = ServiceStatusResult {
            running: true,
            status: Some(ServiceStatus::Running),
            state: Some(json!({ "serverId": "srv-1", "status": "running" })),
        };
        let value = serde_json::to_value(&result).unwrap();
        assert_eq!(value["running"], true);
        assert_eq!(value["status"]["state"], "running");
        assert_eq!(value["state"]["serverId"], "srv-1");
    }

    #[test]
    fn service_status_result_not_running_omits_optional_fields() {
        let result = ServiceStatusResult {
            running: false,
            status: None,
            state: None,
        };
        let value = serde_json::to_value(&result).unwrap();
        assert_eq!(value["running"], false);
        assert!(value.get("status").is_none());
        assert!(value.get("state").is_none());
    }

    #[test]
    fn service_stop_result_serializes_camel_case() {
        let value = serde_json::to_value(ServiceStopResult { stopped: true }).unwrap();
        assert_eq!(value["stopped"], true);
    }

    #[test]
    fn update_available_notification_serializes_camel_case() {
        let payload = UpdateAvailableNotification {
            current_version: "0.2.1".to_string(),
            available_version: "0.3.0".to_string(),
            download_url: Some("https://example.test/termihub-agent-linux-x64".to_string()),
            staged: true,
        };
        let value = serde_json::to_value(&payload).unwrap();
        assert_eq!(value["currentVersion"], "0.2.1");
        assert_eq!(value["availableVersion"], "0.3.0");
        assert_eq!(
            value["downloadUrl"],
            "https://example.test/termihub-agent-linux-x64"
        );
        assert_eq!(value["staged"], true);
    }

    #[test]
    fn update_available_notification_omits_absent_download_url() {
        let payload = UpdateAvailableNotification {
            current_version: "0.2.1".to_string(),
            available_version: "0.3.0".to_string(),
            download_url: None,
            staged: false,
        };
        let value = serde_json::to_value(&payload).unwrap();
        assert!(value.get("downloadUrl").is_none());
        assert_eq!(value["staged"], false);
    }

    #[test]
    fn agent_update_pending_method_name() {
        assert_eq!(AGENT_UPDATE_PENDING, "agent.update_pending");
    }

    /// The desktop reads these keys; the notification is broadcast verbatim, so
    /// a casing slip here is invisible to the agent and fatal to the toast.
    #[test]
    fn update_pending_notification_serializes_camel_case() {
        let payload = UpdatePendingNotification {
            requested_by_version: "1.4.0".to_string(),
            estimated_restart_secs: 5,
        };
        let value = serde_json::to_value(&payload).unwrap();
        assert_eq!(value["requestedByVersion"], "1.4.0");
        assert_eq!(value["estimatedRestartSecs"], 5);
    }

    #[test]
    fn update_pending_notification_round_trips() {
        let payload = UpdatePendingNotification {
            requested_by_version: "1.4.0".to_string(),
            estimated_restart_secs: 5,
        };
        let back: UpdatePendingNotification =
            serde_json::from_value(serde_json::to_value(&payload).unwrap()).unwrap();
        assert_eq!(back, payload);
    }

    #[test]
    fn request_update_params_accept_camel_case() {
        let params: AgentRequestUpdateParams = serde_json::from_value(json!({
            "binaryPath": "/tmp/termihub-agent",
            "version": "0.4.0",
            "ackTimeoutSecs": 3,
        }))
        .unwrap();
        assert_eq!(params.binary_path.as_deref(), Some("/tmp/termihub-agent"));
        assert_eq!(params.version.as_deref(), Some("0.4.0"));
        assert_eq!(params.ack_timeout_secs, Some(3));
    }

    /// Every field is optional: `{}` means "apply what you already staged, with
    /// the default window" — the self-update path.
    #[test]
    fn request_update_params_are_all_optional() {
        let params: AgentRequestUpdateParams = serde_json::from_value(json!({})).unwrap();
        assert!(params.binary_path.is_none());
        assert!(params.version.is_none());
        assert!(params.ack_timeout_secs.is_none());
    }

    #[test]
    fn request_update_result_serializes_camel_case() {
        let result = AgentRequestUpdateResult {
            applied: true,
            active_sessions: 0,
            notified_clients: 2,
            all_acked: false,
            remaining_clients: vec!["b".to_string()],
        };
        let value = serde_json::to_value(&result).unwrap();
        assert_eq!(value["applied"], true);
        assert_eq!(value["activeSessions"], 0);
        assert_eq!(value["notifiedClients"], 2);
        assert_eq!(value["allAcked"], false);
        assert_eq!(value["remainingClients"], json!(["b"]));
    }

    /// The happy path stays quiet: no `remainingClients` key rather than an
    /// empty array the desktop would have to special-case.
    #[test]
    fn request_update_result_omits_empty_remaining_clients() {
        let result = AgentRequestUpdateResult {
            applied: true,
            active_sessions: 0,
            notified_clients: 1,
            all_acked: true,
            remaining_clients: Vec::new(),
        };
        let value = serde_json::to_value(&result).unwrap();
        assert!(value.get("remainingClients").is_none());
    }

    #[test]
    fn agent_update_available_method_name() {
        assert_eq!(AGENT_UPDATE_AVAILABLE, "agent.update_available");
    }

    #[test]
    fn initialize_params_serde() {
        let json = json!({
            "protocolVersion": "0.1.0",
            "client": "termihub-desktop",
            "clientVersion": "0.1.0"
        });
        let params: InitializeParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.protocol_version, "0.1.0");
        assert_eq!(params.client, "termihub-desktop");
        assert!(params.external_connection_files.is_empty());
    }

    #[test]
    fn initialize_params_with_external_files() {
        let json = json!({
            "protocolVersion": "0.2.0",
            "client": "termihub-desktop",
            "clientVersion": "1.0.0",
            "externalConnectionFiles": [
                "/home/pi/team-connections.json",
                "/opt/shared-connections.json"
            ]
        });
        let params: InitializeParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.external_connection_files.len(), 2);
        assert_eq!(
            params.external_connection_files[0],
            "/home/pi/team-connections.json"
        );
        assert_eq!(
            params.external_connection_files[1],
            "/opt/shared-connections.json"
        );
    }

    #[test]
    fn initialize_result_serializes() {
        use crate::connection::schema::SettingsSchema;
        use crate::connection::Capabilities as CoreCapabilities;

        let result = InitializeResult {
            protocol_version: "0.2.0".to_string(),
            agent_version: "0.1.0".to_string(),
            client_id: "client-1".to_string(),
            update_auth_token_path: None,
            capabilities: Capabilities {
                connection_types: vec![ConnectionTypeInfo {
                    type_id: "local".to_string(),
                    display_name: "Local shell".to_string(),
                    icon: "terminal".to_string(),
                    schema: SettingsSchema { groups: vec![] },
                    capabilities: CoreCapabilities {
                        monitoring: false,
                        file_browser: false,
                        graphical: false,
                        resize: true,
                        persistent: false,
                        terminal: true,
                        tunneling: false,
                    },
                }],
                max_sessions: 20,
                monitoring_supported: false,
                tool_streaming: true,
                keyboard_interactive_prompts: true,
                embedded_server_activity: true,
                session_processes: true,
                session_monitoring: true,
                session_files: true,
                unattended_connect: true,
                file_ranges: true,
                output_flow: true,
                forward_flow: true,
                host_file_attribute_ops: crate::files::FileAttributeOps {
                    permissions: true,
                    owner: false,
                    symlink: true,
                },
                file_create_new: true,
                definition_icon_style: true,
                connection_description: true,
                serial_port_rescan: true,
                file_truncate: true,
                host_addresses: true,
                file_replace: true,
                request_cancel: true,
                ssh_raw_paths: true,
                telnet_commands: true,
                available_shells: vec!["/bin/bash".to_string(), "/bin/zsh".to_string()],
                available_serial_ports: vec!["/dev/ttyUSB0".to_string()],
                docker_available: false,
                available_docker_images: vec![],
            },
        };
        let v = serde_json::to_value(&result).unwrap();
        assert_eq!(v["protocolVersion"], "0.2.0");
        assert_eq!(v["capabilities"]["maxSessions"], 20);
        assert_eq!(v["capabilities"]["connectionTypes"][0]["typeId"], "local");
        assert_eq!(v["capabilities"]["availableShells"][0], "/bin/bash");
        assert_eq!(v["capabilities"]["availableSerialPorts"][0], "/dev/ttyUSB0");
        assert_eq!(v["capabilities"]["dockerAvailable"], false);
        assert_eq!(v["capabilities"]["embeddedServerActivity"], true);
        // #3210: agent-hosted SSH/Docker/WSL process list + kill.
        assert_eq!(v["capabilities"]["sessionProcesses"], true);
        // #3871: agent-hosted session monitoring.
        assert_eq!(v["capabilities"]["sessionMonitoring"], true);
        // #3242: agent-hosted session file browsing.
        assert_eq!(v["capabilities"]["sessionFiles"], true);
        // #3877: unattended `connection.create`.
        assert_eq!(v["capabilities"]["unattendedConnect"], true);
        // #3587: offset-addressed file slices.
        assert_eq!(v["capabilities"]["fileRanges"], true);
        // #4416: per-session output flow control.
        assert_eq!(v["capabilities"]["outputFlow"], true);
        // #4284: flow-controlled port-forward streams.
        assert_eq!(v["capabilities"]["forwardFlow"], true);
        // #4601: the agent host's own chmod / chown / symlink support.
        assert_eq!(
            v["capabilities"]["hostFileAttributeOps"],
            json!({ "permissions": true, "owner": false, "symlink": true })
        );
        // #4433: the host-level exclusive create.
        assert_eq!(v["capabilities"]["fileCreateNew"], true);
        // #5021: icon colour / emoji on saved definitions.
        assert_eq!(v["capabilities"]["definitionIconStyle"], true);
        // #5769: descriptions on saved definitions.
        assert_eq!(v["capabilities"]["connectionDescription"], true);
        // #5069: the agent serves `serial.list_ports`.
        assert_eq!(v["capabilities"]["serialPortRescan"], true);
        assert_eq!(v["capabilities"]["hostAddresses"], true);
        // #5736: the agent serves `connection.files.truncate`.
        assert_eq!(v["capabilities"]["fileTruncate"], true);
        assert_eq!(v["capabilities"]["fileReplace"], true);
        // #7397: `request.cancel` for a connect in flight.
        assert_eq!(v["capabilities"]["requestCancel"], true);
        // #7946: agent-hosted SSH sessions decode raw addresses.
        assert_eq!(v["capabilities"]["sshRawPaths"], true);
        // #9568: telnet break on agent-hosted telnet sessions.
        assert_eq!(v["capabilities"]["telnetCommands"], true);
        assert!(v["capabilities"]["availableDockerImages"]
            .as_array()
            .unwrap()
            .is_empty());
        // #3213: the token path is omitted when the agent has none.
        assert!(v.get("updateAuthTokenPath").is_none());
    }

    fn sample_initialize_result() -> InitializeResult<Value> {
        InitializeResult {
            protocol_version: "0.24.0".to_string(),
            agent_version: "1.4.2".to_string(),
            client_id: "c-1".to_string(),
            capabilities: json!({ "maxSessions": 4 }),
            update_auth_token_path: Some("/t".to_string()),
        }
    }

    #[test]
    fn initialize_result_emits_camel_case_top_level_keys() {
        // #3051: the envelope matches the camelCase params and capabilities.
        let v = serde_json::to_value(sample_initialize_result()).unwrap();
        assert_eq!(
            v,
            json!({
                "protocolVersion": "0.24.0",
                "agentVersion": "1.4.2",
                "clientId": "c-1",
                "capabilities": { "maxSessions": 4 },
                "updateAuthTokenPath": "/t",
            })
        );
    }

    #[test]
    fn initialize_result_round_trips_the_camel_case_shape() {
        let original = sample_initialize_result();
        let v = serde_json::to_value(&original).unwrap();
        let back: InitializeResult<Value> = serde_json::from_value(v).unwrap();
        assert_eq!(back, original);
    }

    #[test]
    fn initialize_result_camel_case_starts_at_protocol_0_24_0() {
        assert_eq!(INITIALIZE_CAMEL_CASE_SINCE, "0.24.0");
        assert!(initialize_result_is_camel_case("0.24.0"));
        assert!(initialize_result_is_camel_case("0.24.1"));
        assert!(initialize_result_is_camel_case("0.25.0"));
        assert!(initialize_result_is_camel_case("1.0.0"));
        assert!(!initialize_result_is_camel_case("0.23.0"));
        assert!(!initialize_result_is_camel_case("0.3.0"));
        assert!(!initialize_result_is_camel_case("0.1.0"));
        // Unparseable reads as legacy: the safe shape for an unknown client.
        assert!(!initialize_result_is_camel_case("garbage"));
        assert!(!initialize_result_is_camel_case(""));
    }

    #[test]
    fn initialize_result_wire_value_is_camel_case_for_a_new_client() {
        let v = sample_initialize_result().to_wire_value("0.24.0").unwrap();
        assert_eq!(v, serde_json::to_value(sample_initialize_result()).unwrap());
    }

    #[test]
    fn initialize_result_wire_value_is_snake_case_for_an_older_client() {
        // A pre-0.24.0 desktop reads the snake_case envelope; answering it in
        // camelCase would lose its version and token path (#3051).
        let v = sample_initialize_result().to_wire_value("0.3.0").unwrap();
        assert_eq!(
            v,
            json!({
                "protocol_version": "0.24.0",
                "agent_version": "1.4.2",
                "client_id": "c-1",
                "capabilities": { "maxSessions": 4 },
                "update_auth_token_path": "/t",
            })
        );
        // The nested capabilities keep their camelCase in both shapes.
        let mut none = sample_initialize_result();
        none.update_auth_token_path = None;
        let v = none.to_wire_value("0.23.0").unwrap();
        assert!(v.get("update_auth_token_path").is_none());
        assert!(v.get("updateAuthTokenPath").is_none());
    }

    #[test]
    fn initialize_result_parses_an_older_agents_snake_case_shape() {
        // #3051: a desktop must still read a pre-0.24.0 agent's result, so it
        // can detect the version and offer the update instead of failing.
        let wire = json!({
            "protocol_version": "0.23.0",
            "agent_version": "0.9.1",
            "client_id": "c-9",
            "capabilities": {},
            "update_auth_token_path": "/old",
        });
        let r: InitializeResult<Value> = serde_json::from_value(wire).unwrap();
        assert_eq!(r.protocol_version, "0.23.0");
        assert_eq!(r.agent_version, "0.9.1");
        assert_eq!(r.client_id, "c-9");
        assert_eq!(r.update_auth_token_path.as_deref(), Some("/old"));
    }

    #[test]
    fn session_create_params_shell() {
        let json = json!({
            "type": "shell",
            "config": {
                "shell": "/bin/bash",
                "cols": 120,
                "rows": 40,
                "env": {"TERM": "xterm-256color"}
            },
            "title": "Build session"
        });
        let params: SessionCreateParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.session_type, "shell");
        assert_eq!(params.title, Some("Build session".to_string()));

        // Verify the config can be further parsed as ShellConfig
        let shell_cfg: ShellConfig = serde_json::from_value(params.config).unwrap();
        assert_eq!(shell_cfg.shell, Some("/bin/bash".to_string()));
        assert_eq!(shell_cfg.cols, 120);
        assert_eq!(shell_cfg.rows, 40);
    }

    #[test]
    fn session_create_params_serial() {
        let json = json!({
            "type": "serial",
            "config": {
                "port": "/dev/ttyUSB0",
                "baudRate": 9600
            },
            "title": "Serial monitor"
        });
        let params: SessionCreateParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.session_type, "serial");

        let serial_cfg: SerialSessionConfig = serde_json::from_value(params.config).unwrap();
        assert_eq!(serial_cfg.port, "/dev/ttyUSB0");
        assert_eq!(serial_cfg.baud_rate, 9600);
        // Defaults
        assert_eq!(serial_cfg.data_bits, 8);
        assert_eq!(serial_cfg.stop_bits, 1);
        assert_eq!(serial_cfg.parity, "none");
    }

    #[test]
    fn session_create_result_serializes() {
        let result = SessionCreateResult {
            session_id: "abc-123".to_string(),
            title: "Build session".to_string(),
            session_type: "shell".to_string(),
            status: "running".to_string(),
            created_at: "2026-02-14T10:30:00Z".to_string(),
            definition_id: None,
            directory_fallback: None,
            serial_advisory: None,
        };
        let v = serde_json::to_value(&result).unwrap();
        assert_eq!(v["session_id"], "abc-123");
        assert_eq!(v["type"], "shell");
        assert_eq!(v["status"], "running");
        assert!(v.get("definition_id").is_none());
    }

    #[test]
    fn session_create_params_with_definition_id() {
        let json = json!({
            "type": "shell",
            "config": {"shell": "/bin/bash"},
            "title": "Build",
            "definition_id": "def-42"
        });
        let params: SessionCreateParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.definition_id.as_deref(), Some("def-42"));
    }

    #[test]
    fn session_create_params_with_correlation_id_round_trips() {
        let params = SessionCreateParams {
            session_type: "ssh".to_string(),
            config: json!({}),
            title: None,
            definition_id: None,
            correlation_id: Some("3f1c-desk-sid".to_string()),
            unattended: false,
        };
        let v = serde_json::to_value(&params).unwrap();
        assert_eq!(v["correlation_id"], "3f1c-desk-sid");
        let back: SessionCreateParams = serde_json::from_value(v).unwrap();
        assert_eq!(back.correlation_id.as_deref(), Some("3f1c-desk-sid"));
    }

    #[test]
    fn session_create_params_without_correlation_id_keeps_legacy_wire_shape() {
        // An older desktop never sends the member; a new desktop with no id
        // must serialize byte-identically to the pre-0.16.0 shape.
        let params = SessionCreateParams {
            session_type: "local".to_string(),
            config: json!({"shell": "/bin/bash"}),
            title: Some("Build".to_string()),
            definition_id: None,
            correlation_id: None,
            unattended: false,
        };
        let v = serde_json::to_value(&params).unwrap();
        assert!(v.get("correlation_id").is_none());
        assert!(
            v.get("unattended").is_none(),
            "attended keeps the legacy shape"
        );
        assert_eq!(
            v,
            json!({"type": "local", "config": {"shell": "/bin/bash"}, "title": "Build"})
        );
        let legacy: SessionCreateParams = serde_json::from_value(json!({"type": "local"})).unwrap();
        assert!(legacy.correlation_id.is_none());
    }

    /// #3877: the unattended flag rides `connection.create` only when set, and
    /// a create without it (an older desktop) reads as attended.
    #[test]
    fn session_create_params_unattended_flag_round_trips() {
        let params = SessionCreateParams {
            session_type: "ssh".to_string(),
            config: json!({}),
            title: None,
            definition_id: None,
            correlation_id: None,
            unattended: true,
        };
        let v = serde_json::to_value(&params).unwrap();
        assert_eq!(v["unattended"], true);
        let back: SessionCreateParams = serde_json::from_value(v).unwrap();
        assert!(back.unattended);
        let legacy: SessionCreateParams = serde_json::from_value(json!({"type": "ssh"})).unwrap();
        assert!(!legacy.unattended);
    }

    #[test]
    fn correlation_id_validation() {
        assert!(is_valid_correlation_id(
            "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d"
        ));
        assert!(is_valid_correlation_id("sess_1.x"));
        assert!(!is_valid_correlation_id(""));
        assert!(!is_valid_correlation_id("line\nbreak"));
        assert!(!is_valid_correlation_id("has space"));
        assert!(!is_valid_correlation_id("\u{1b}[31m"));
        assert!(is_valid_correlation_id(&"a".repeat(MAX_CORRELATION_ID_LEN)));
        assert!(!is_valid_correlation_id(
            &"a".repeat(MAX_CORRELATION_ID_LEN + 1)
        ));
    }

    #[test]
    fn session_create_params_definition_id_absent() {
        let json = json!({"type": "shell"});
        let params: SessionCreateParams = serde_json::from_value(json).unwrap();
        assert!(params.definition_id.is_none());
    }

    #[test]
    fn session_create_result_with_definition_id_serializes() {
        let result = SessionCreateResult {
            session_id: "abc-123".to_string(),
            title: "Build session".to_string(),
            session_type: "shell".to_string(),
            status: "running".to_string(),
            created_at: "2026-02-14T10:30:00Z".to_string(),
            definition_id: Some("def-42".to_string()),
            directory_fallback: None,
            serial_advisory: None,
        };
        let v = serde_json::to_value(&result).unwrap();
        assert_eq!(v["definition_id"], "def-42");
    }

    /// #6757: a local shell's directory fallback rides along, camelCase
    /// inside, and an older agent's result without it still parses.
    #[test]
    fn session_create_result_carries_the_directory_fallback() {
        let result = SessionCreateResult {
            session_id: "s-1".to_string(),
            title: "Local".to_string(),
            session_type: "local".to_string(),
            status: "running".to_string(),
            created_at: "2026-02-14T10:30:00Z".to_string(),
            definition_id: None,
            directory_fallback: Some(crate::connection::DirectoryFallback {
                missing: "/srv/gone".to_string(),
                started_in: Some("/home/u".to_string()),
            }),
            serial_advisory: None,
        };
        let v = serde_json::to_value(&result).unwrap();
        assert_eq!(v["directory_fallback"]["missing"], "/srv/gone");
        assert_eq!(v["directory_fallback"]["startedIn"], "/home/u");
        let back: SessionCreateResult = serde_json::from_value(v).unwrap();
        assert_eq!(back.directory_fallback, result.directory_fallback);

        let old: SessionCreateResult = serde_json::from_value(json!({
            "session_id": "s-1", "title": "T", "type": "local",
            "status": "running", "created_at": "2026-02-14T10:30:00Z"
        }))
        .unwrap();
        assert_eq!(old.directory_fallback, None);
        assert_eq!(old.serial_advisory, None);
    }

    /// #7497: a serial session's ModemManager advisory rides along, and is
    /// omitted when there is none.
    #[test]
    fn session_create_result_carries_the_serial_advisory() {
        let advisory = crate::connection::SerialPortAdvisory {
            port: "/dev/ttyUSB0".to_string(),
            prober: "ModemManager".to_string(),
        };
        let result = SessionCreateResult {
            session_id: "s-1".to_string(),
            title: "Serial".to_string(),
            session_type: "serial".to_string(),
            status: "running".to_string(),
            created_at: "2026-02-14T10:30:00Z".to_string(),
            definition_id: None,
            directory_fallback: None,
            serial_advisory: Some(advisory.clone()),
        };
        let v = serde_json::to_value(&result).unwrap();
        assert_eq!(v["serial_advisory"]["prober"], "ModemManager");
        let back: SessionCreateResult = serde_json::from_value(v).unwrap();
        assert_eq!(back.serial_advisory, Some(advisory));
        let none = SessionCreateResult {
            serial_advisory: None,
            ..result
        };
        let v = serde_json::to_value(&none).unwrap();
        assert!(v.get("serial_advisory").is_none());
    }

    #[test]
    fn session_list_entry_with_definition_id_serializes() {
        let entry = SessionListEntry {
            session_id: "s1".to_string(),
            title: "T".to_string(),
            session_type: "shell".to_string(),
            status: "running".to_string(),
            created_at: "2026-02-14T10:30:00Z".to_string(),
            last_activity: "2026-02-14T10:30:00Z".to_string(),
            attached: false,
            definition_id: Some("def-7".to_string()),
        };
        let v = serde_json::to_value(&entry).unwrap();
        assert_eq!(v["definition_id"], "def-7");
    }

    #[test]
    fn session_list_result_serializes() {
        let result = SessionListResult {
            sessions: vec![SessionListEntry {
                session_id: "abc-123".to_string(),
                title: "Test".to_string(),
                session_type: "shell".to_string(),
                status: "running".to_string(),
                created_at: "2026-02-14T10:30:00Z".to_string(),
                last_activity: "2026-02-14T12:00:00Z".to_string(),
                attached: false,
                definition_id: None,
            }],
        };
        let v = serde_json::to_value(&result).unwrap();
        assert_eq!(v["sessions"].as_array().unwrap().len(), 1);
        assert_eq!(v["sessions"][0]["attached"], false);
    }

    #[test]
    fn session_close_params_serde() {
        let json = json!({"session_id": "abc-123"});
        let params: SessionCloseParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.session_id, "abc-123");
    }

    #[test]
    fn health_check_result_serializes() {
        let result = HealthCheckResult {
            status: "ok".to_string(),
            uptime_secs: 86400,
            active_sessions: 3,
        };
        let v = serde_json::to_value(&result).unwrap();
        assert_eq!(v["status"], "ok");
        assert_eq!(v["uptime_secs"], 86400);
        assert_eq!(v["active_sessions"], 3);
    }

    #[test]
    fn shell_config_defaults() {
        let json = json!({});
        let cfg: ShellConfig = serde_json::from_value(json).unwrap();
        assert_eq!(cfg.cols, 80);
        assert_eq!(cfg.rows, 24);
        assert!(cfg.shell.is_none());
        assert!(cfg.env.is_empty());
    }

    #[test]
    fn serial_config_defaults() {
        let json = json!({"port": "/dev/ttyUSB0"});
        let cfg: SerialSessionConfig = serde_json::from_value(json).unwrap();
        assert_eq!(cfg.baud_rate, 115200);
        assert_eq!(cfg.data_bits, 8);
        assert_eq!(cfg.stop_bits, 1);
        assert_eq!(cfg.parity, "none");
        assert_eq!(cfg.flow_control, "none");
    }

    #[test]
    fn host_session_entry_wire_shape() {
        let entry = HostSessionEntry {
            session_id: "s1".to_string(),
            title: "Shell".to_string(),
            session_type: "shell".to_string(),
            status: "running".to_string(),
            created_at: "2026-09-26T00:00:00Z".to_string(),
            last_activity: "2026-09-26T00:00:00Z".to_string(),
            holder: SESSION_HOLDER_OTHER.to_string(),
            definition_id: None,
        };
        let value = serde_json::to_value(HostSessionListResult {
            sessions: vec![entry],
        })
        .unwrap();
        assert_eq!(value["sessions"][0]["type"], "shell");
        assert_eq!(value["sessions"][0]["holder"], "other");
        assert!(value["sessions"][0].get("definition_id").is_none());
        let back: HostSessionListResult = serde_json::from_value(value).unwrap();
        assert_eq!(back.sessions[0].holder, SESSION_HOLDER_OTHER);
        assert_eq!(SESSION_HOLDER_SELF, "self");
        assert_eq!(SESSION_HOLDER_NONE, "none");
    }

    #[test]
    fn session_attach_params_serde() {
        let json = json!({"session_id": "abc-123"});
        let params: SessionAttachParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.session_id, "abc-123");
        // A legacy attach (no `takeover`) defaults to a plain attach.
        assert!(!params.takeover);
    }

    #[test]
    fn session_attach_params_takeover_is_append_only() {
        // An explicit Reclaim carries `takeover: true` on the wire...
        let reclaim = SessionAttachParams {
            session_id: "abc-123".to_string(),
            takeover: true,
        };
        let value = serde_json::to_value(&reclaim).unwrap();
        assert_eq!(value, json!({"session_id": "abc-123", "takeover": true}));
        let back: SessionAttachParams = serde_json::from_value(value).unwrap();
        assert!(back.takeover);
        // ...while a plain attach omits it, byte-identical to the legacy shape.
        let plain = SessionAttachParams {
            session_id: "abc-123".to_string(),
            takeover: false,
        };
        assert_eq!(
            serde_json::to_value(&plain).unwrap(),
            json!({"session_id": "abc-123"})
        );
    }

    #[test]
    fn session_detach_params_serde() {
        let json = json!({"session_id": "abc-123"});
        let params: SessionDetachParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.session_id, "abc-123");
    }

    #[test]
    fn session_input_params_serde() {
        let json = json!({"session_id": "abc-123", "data": "aGVsbG8="});
        let params: SessionInputParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.session_id, "abc-123");
        assert_eq!(params.data, "aGVsbG8=");
    }

    #[test]
    fn session_resize_params_serde() {
        let json = json!({"session_id": "abc-123", "cols": 120, "rows": 40});
        let params: SessionResizeParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.session_id, "abc-123");
        assert_eq!(params.cols, 120);
        assert_eq!(params.rows, 40);
    }

    #[test]
    fn connection_create_params_serde() {
        let json = json!({
            "name": "Build Shell",
            "type": "shell",
            "config": {"shell": "/bin/bash"},
            "persistent": true,
            "folder_id": "folder-1"
        });
        let params: ConnectionCreateParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.name, "Build Shell");
        assert_eq!(params.session_type, "shell");
        assert!(params.persistent);
        assert_eq!(params.folder_id, Some("folder-1".to_string()));
    }

    #[test]
    fn connection_create_params_defaults() {
        let json = json!({"name": "Temp", "type": "shell"});
        let params: ConnectionCreateParams = serde_json::from_value(json).unwrap();
        assert!(!params.persistent);
        assert_eq!(params.folder_id, None);
    }

    #[test]
    fn connection_update_params_serde() {
        let json = json!({
            "id": "conn-1",
            "name": "New Name",
            "persistent": true,
            "folder_id": null
        });
        let params: ConnectionUpdateParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.id, "conn-1");
        assert_eq!(params.name, Some("New Name".to_string()));
        assert_eq!(params.persistent, Some(true));
        assert!(params.folder_id.is_some()); // present but null
        assert!(params.folder_id.unwrap().is_null());
    }

    #[test]
    fn connection_update_params_minimal() {
        let json = json!({"id": "conn-1"});
        let params: ConnectionUpdateParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.id, "conn-1");
        assert!(params.name.is_none());
        assert!(params.session_type.is_none());
        assert!(params.config.is_none());
        assert!(params.persistent.is_none());
        assert!(params.folder_id.is_none());
    }

    #[test]
    fn connection_delete_params_serde() {
        let json = json!({"id": "conn-123"});
        let params: ConnectionDeleteParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.id, "conn-123");
    }

    #[test]
    fn folder_create_params_serde() {
        let json = json!({"name": "Project A", "parent_id": "folder-0"});
        let params: FolderCreateParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.name, "Project A");
        assert_eq!(params.parent_id, Some("folder-0".to_string()));
    }

    #[test]
    fn folder_create_params_root() {
        let json = json!({"name": "Root Folder"});
        let params: FolderCreateParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.name, "Root Folder");
        assert_eq!(params.parent_id, None);
    }

    #[test]
    fn folder_update_params_serde() {
        let json = json!({
            "id": "folder-1",
            "name": "Renamed",
            "parent_id": null,
            "is_expanded": true
        });
        let params: FolderUpdateParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.id, "folder-1");
        assert_eq!(params.name, Some("Renamed".to_string()));
        assert!(params.parent_id.is_some());
        assert!(params.parent_id.unwrap().is_null());
        assert_eq!(params.is_expanded, Some(true));
    }

    /// Decode `json` into `T` and re-encode it; the wire bytes must be unchanged.
    fn assert_wire_round_trip<T>(json: serde_json::Value)
    where
        T: serde::de::DeserializeOwned + Serialize,
    {
        let decoded: T = serde_json::from_value(json.clone()).unwrap();
        assert_eq!(serde_json::to_value(&decoded).unwrap(), json);
    }

    // The desktop now decodes the frontend payload into these DTOs and
    // re-serializes it onto the wire, so a decode → re-encode round trip must be
    // exact for canonical payloads (agents in the field see identical JSON).

    #[test]
    fn connection_create_params_wire_round_trip() {
        assert_wire_round_trip::<ConnectionCreateParams>(json!({
            "name": "Build Shell",
            "type": "ssh",
            "config": {"host": "h", "port": 22, "authMethod": "key"},
            "persistent": true,
            "folder_id": "folder-1",
            "terminal_options": {"scrollbackLines": 5000},
            "icon": "server",
            "icon_color": null,
            "icon_emoji": null,
            "description": null
        }));
        assert_wire_round_trip::<ConnectionCreateParams>(json!({
            "name": "Temp",
            "type": "local",
            "config": {},
            "persistent": false,
            "folder_id": null,
            "terminal_options": null,
            "icon": null,
            "icon_color": null,
            "icon_emoji": null,
            "description": null
        }));
    }

    #[test]
    fn connection_update_params_wire_round_trip() {
        // Omitted fields stay omitted (leave unchanged).
        assert_wire_round_trip::<ConnectionUpdateParams>(json!({"id": "conn-1"}));
        assert_wire_round_trip::<ConnectionUpdateParams>(json!({
            "id": "conn-1",
            "name": "New Name",
            "type": "ssh",
            "config": {"host": "h"},
            "persistent": true,
            "folder_id": "folder-2",
            "terminal_options": {"fontSize": 14},
            "icon": "server"
        }));
        // Explicit nulls on the tri-state fields survive (clear / move to root).
        assert_wire_round_trip::<ConnectionUpdateParams>(json!({
            "id": "conn-1",
            "folder_id": null,
            "terminal_options": null,
            "icon": null
        }));
    }

    /// #5021: the icon colour / emoji ride `connections.create` as two more
    /// always-serialized keys; a payload from an older desktop without them
    /// still decodes, with both unset.
    #[test]
    fn connection_create_params_carry_icon_style() {
        assert_wire_round_trip::<ConnectionCreateParams>(json!({
            "name": "Prod",
            "type": "ssh",
            "config": {"host": "h"},
            "persistent": false,
            "folder_id": null,
            "terminal_options": null,
            "icon": null,
            "icon_color": "red",
            "icon_emoji": "\u{1F680}",
            "description": null
        }));
        let older: ConnectionCreateParams = serde_json::from_value(json!({
            "name": "Prod",
            "type": "ssh",
            "folder_id": null,
            "terminal_options": null,
            "icon": null
        }))
        .unwrap();
        assert_eq!(older.icon_color, None);
        assert_eq!(older.icon_emoji, None);
    }

    /// #5021: `icon_color` / `icon_emoji` are tri-state patch fields — omitted
    /// leaves them unchanged, an explicit `null` clears them.
    #[test]
    fn connection_update_params_icon_style_is_tri_state() {
        assert_wire_round_trip::<ConnectionUpdateParams>(json!({
            "id": "conn-1",
            "icon_color": "#336699",
            "icon_emoji": "\u{1F525}"
        }));
        assert_wire_round_trip::<ConnectionUpdateParams>(json!({
            "id": "conn-1",
            "icon_color": null,
            "icon_emoji": null
        }));
        let omitted: ConnectionUpdateParams =
            serde_json::from_value(json!({"id": "conn-1"})).unwrap();
        assert!(omitted.icon_color.is_none() && omitted.icon_emoji.is_none());
        let cleared: ConnectionUpdateParams =
            serde_json::from_value(json!({"id": "conn-1", "icon_color": null})).unwrap();
        assert_eq!(cleared.icon_color, Some(Value::Null));
    }

    /// #5769: `description` rides `connections.create` as one more
    /// always-serialized key; a payload from an older desktop without it still
    /// decodes, unset. A newer desktop's payload decodes on an agent of any
    /// age, which ignores the unknown key.
    #[test]
    fn connection_create_params_carry_description() {
        let newer = json!({
            "name": "Bench",
            "type": "serial",
            "config": {"port": "/dev/ttyUSB0"},
            "persistent": false,
            "folder_id": null,
            "terminal_options": null,
            "icon": null,
            "icon_color": null,
            "icon_emoji": null,
            "description": "Lab bench console"
        });
        assert_wire_round_trip::<ConnectionCreateParams>(newer.clone());
        let decoded: ConnectionCreateParams = serde_json::from_value(newer).unwrap();
        assert_eq!(decoded.description.as_deref(), Some("Lab bench console"));
        let older: ConnectionCreateParams = serde_json::from_value(json!({
            "name": "Bench",
            "type": "serial",
            "folder_id": null,
            "terminal_options": null,
            "icon": null
        }))
        .unwrap();
        assert_eq!(older.description, None);
    }

    /// #5769: `description` is a tri-state patch field — omitted leaves it
    /// unchanged, an explicit `null` clears it.
    #[test]
    fn connection_update_params_description_is_tri_state() {
        assert_wire_round_trip::<ConnectionUpdateParams>(json!({
            "id": "conn-1",
            "description": "Rack 3"
        }));
        assert_wire_round_trip::<ConnectionUpdateParams>(json!({
            "id": "conn-1",
            "description": null
        }));
        let omitted: ConnectionUpdateParams =
            serde_json::from_value(json!({"id": "conn-1"})).unwrap();
        assert!(omitted.description.is_none());
        let cleared: ConnectionUpdateParams =
            serde_json::from_value(json!({"id": "conn-1", "description": null})).unwrap();
        assert_eq!(cleared.description, Some(Value::Null));
    }

    /// #5769: a definition's description is on the wire only when set (after
    /// the icon style, before `source_file`), so an undescribed definition
    /// keeps the exact pre-#5769 bytes; an older agent's reply without it
    /// parses unset.
    #[test]
    fn connection_definition_description_is_skipped_when_unset() {
        let def = ConnectionDefinition {
            id: "c".to_string(),
            name: "Bench".to_string(),
            session_type: "serial".to_string(),
            config: Value::Null,
            persistent: false,
            folder_id: None,
            terminal_options: None,
            icon: None,
            icon_color: Some("teal".to_string()),
            icon_emoji: None,
            description: Some("Lab bench console".to_string()),
            last_used_at: None,
            source_file: Some("/etc/termihub/shared.json".to_string()),
        };
        assert_eq!(
            serde_json::to_string(&def).unwrap(),
            "{\"id\":\"c\",\"name\":\"Bench\",\"session_type\":\"serial\",\"config\":null,\
             \"persistent\":false,\"folder_id\":null,\"icon_color\":\"teal\",\
             \"description\":\"Lab bench console\",\
             \"source_file\":\"/etc/termihub/shared.json\"}"
        );
        let parsed: ConnectionDefinition =
            serde_json::from_str(&serde_json::to_string(&def).unwrap()).unwrap();
        assert_eq!(parsed.description.as_deref(), Some("Lab bench console"));
        let older: ConnectionDefinition =
            serde_json::from_value(json!({"id": "c", "name": "Bench", "session_type": "serial"}))
                .unwrap();
        assert_eq!(older.description, None);
    }

    /// #5940: a definition's last use is on the wire only when set (after
    /// the description, before `source_file`), so a never-used definition
    /// keeps the exact pre-#5940 bytes; an older agent's reply without it
    /// parses as never used.
    #[test]
    fn connection_definition_last_used_at_is_skipped_when_unset() {
        let def = ConnectionDefinition {
            id: "c".to_string(),
            name: "Bench".to_string(),
            session_type: "serial".to_string(),
            config: Value::Null,
            persistent: false,
            folder_id: None,
            terminal_options: None,
            icon: None,
            icon_color: None,
            icon_emoji: None,
            description: Some("Rack 3".to_string()),
            last_used_at: Some(1_767_225_600_000),
            source_file: None,
        };
        assert_eq!(
            serde_json::to_string(&def).unwrap(),
            "{\"id\":\"c\",\"name\":\"Bench\",\"session_type\":\"serial\",\"config\":null,\
             \"persistent\":false,\"folder_id\":null,\"description\":\"Rack 3\",\
             \"last_used_at\":1767225600000}"
        );
        let parsed: ConnectionDefinition =
            serde_json::from_str(&serde_json::to_string(&def).unwrap()).unwrap();
        assert_eq!(parsed.last_used_at, Some(1_767_225_600_000));
        let older: ConnectionDefinition =
            serde_json::from_value(json!({"id": "c", "name": "Bench", "session_type": "serial"}))
                .unwrap();
        assert_eq!(older.last_used_at, None);
    }

    #[test]
    fn connection_update_params_null_plain_option_is_wire_equivalent() {
        // A `null` on a plain (non-tri-state) option is re-encoded as omitted,
        // which the agent decodes to the identical params (both mean "unchanged").
        let with_nulls = json!({"id": "c", "name": null, "type": null, "persistent": null});
        let decoded: ConnectionUpdateParams = serde_json::from_value(with_nulls).unwrap();
        let reencoded = serde_json::to_value(&decoded).unwrap();
        assert_eq!(reencoded, json!({"id": "c"}));
        let redecoded: ConnectionUpdateParams = serde_json::from_value(reencoded).unwrap();
        assert_eq!(redecoded, decoded);
    }

    #[test]
    fn folder_update_params_wire_round_trip() {
        assert_wire_round_trip::<FolderUpdateParams>(json!({"id": "f-1", "is_expanded": false}));
        assert_wire_round_trip::<FolderUpdateParams>(json!({
            "id": "f-1",
            "name": "Renamed",
            "parent_id": null
        }));
        assert_wire_round_trip::<FolderUpdateParams>(json!({"id": "f-1", "parent_id": "f-0"}));
    }

    #[test]
    fn folder_delete_params_serde() {
        let json = json!({"id": "folder-123"});
        let params: FolderDeleteParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.id, "folder-123");
    }

    #[test]
    fn docker_session_config_defaults() {
        let json = json!({"image": "ubuntu:22.04"});
        let cfg: DockerSessionConfig = serde_json::from_value(json).unwrap();
        assert_eq!(cfg.image, "ubuntu:22.04");
        assert_eq!(cfg.cols, 80);
        assert_eq!(cfg.rows, 24);
        assert!(cfg.shell.is_none());
        assert!(cfg.env_vars.is_empty());
        assert!(cfg.volumes.is_empty());
        assert!(cfg.working_directory.is_none());
        assert!(cfg.remove_on_exit);
        assert!(cfg.env.is_empty());
    }

    #[test]
    fn docker_session_config_full() {
        let json = json!({
            "image": "ubuntu:22.04",
            "shell": "/bin/bash",
            "cols": 120,
            "rows": 40,
            "envVars": [{"key": "FOO", "value": "bar"}],
            "volumes": [{"hostPath": "/host", "containerPath": "/mnt", "readOnly": true}],
            "workingDirectory": "/app",
            "removeOnExit": false,
            "env": {"TERM": "xterm-256color"}
        });
        let cfg: DockerSessionConfig = serde_json::from_value(json).unwrap();
        assert_eq!(cfg.shell, Some("/bin/bash".to_string()));
        assert_eq!(cfg.cols, 120);
        assert_eq!(cfg.rows, 40);
        assert_eq!(cfg.env_vars.len(), 1);
        assert_eq!(cfg.env_vars[0].key, "FOO");
        assert_eq!(cfg.env_vars[0].value, "bar");
        assert_eq!(cfg.volumes.len(), 1);
        assert!(cfg.volumes[0].read_only);
        assert_eq!(cfg.volumes[0].host_path, "/host");
        assert_eq!(cfg.volumes[0].container_path, "/mnt");
        assert_eq!(cfg.working_directory, Some("/app".to_string()));
        assert!(!cfg.remove_on_exit);
    }

    #[test]
    fn docker_env_var_serde() {
        let env = DockerEnvVar {
            key: "K".to_string(),
            value: "V".to_string(),
        };
        let v = serde_json::to_value(&env).unwrap();
        assert_eq!(v["key"], "K");
        assert_eq!(v["value"], "V");
    }

    #[test]
    fn docker_volume_mount_serde() {
        let vol = DockerVolumeMount {
            host_path: "/host".to_string(),
            container_path: "/container".to_string(),
            read_only: false,
        };
        let v = serde_json::to_value(&vol).unwrap();
        assert_eq!(v["hostPath"], "/host");
        assert_eq!(v["containerPath"], "/container");
        assert!(!v["readOnly"].as_bool().unwrap());
    }

    #[test]
    fn ssh_session_config_defaults() {
        let json = json!({"host": "build.internal", "username": "dev", "authMethod": "agent"});
        let cfg: SshSessionConfig = serde_json::from_value(json).unwrap();
        assert_eq!(cfg.host, "build.internal");
        assert_eq!(cfg.username, "dev");
        assert_eq!(cfg.auth_method, "agent");
        assert_eq!(cfg.port, 22);
        assert!(cfg.password.is_none());
        assert!(cfg.key_path.is_none());
        assert!(cfg.shell.is_none());
        assert_eq!(cfg.cols, 80);
        assert_eq!(cfg.rows, 24);
        assert!(cfg.env.is_empty());
    }

    #[test]
    fn ssh_session_config_full() {
        let json = json!({
            "host": "build.internal",
            "username": "deploy",
            "authMethod": "key",
            "port": 2222,
            "password": "secret",
            "keyPath": "/home/user/.ssh/id_ed25519",
            "shell": "/bin/bash",
            "cols": 120,
            "rows": 40,
            "env": {"TERM": "xterm-256color"}
        });
        let cfg: SshSessionConfig = serde_json::from_value(json).unwrap();
        assert_eq!(cfg.host, "build.internal");
        assert_eq!(cfg.username, "deploy");
        assert_eq!(cfg.auth_method, "key");
        assert_eq!(cfg.port, 2222);
        assert_eq!(cfg.password.as_deref(), Some("secret"));
        assert_eq!(cfg.key_path.as_deref(), Some("/home/user/.ssh/id_ed25519"));
        assert_eq!(cfg.shell.as_deref(), Some("/bin/bash"));
        assert_eq!(cfg.cols, 120);
        assert_eq!(cfg.rows, 40);
        assert_eq!(cfg.env.get("TERM").unwrap(), "xterm-256color");
    }

    // ── File browsing types ────────────────────────────────────────

    #[test]
    fn file_entry_serializes_camel_case() {
        let entry = FileEntry {
            name: "readme.md".to_string(),
            path: "/home/user/readme.md".to_string(),
            is_directory: false,
            size: 1024,
            modified: "2026-02-20T10:00:00Z".to_string(),
            permissions: Some("rw-r--r--".to_string()),
            writable: None,
            is_symlink: true,
            symlink_target: Some("/home/user/target.md".to_string()),
            hidden: false,
            undecodable_name: false,
            raw_path: None,
            owner: None,
        };
        let v = serde_json::to_value(&entry).unwrap();
        assert_eq!(v["name"], "readme.md");
        assert_eq!(v["isDirectory"], false);
        assert!(v.get("is_directory").is_none());
        assert_eq!(v["size"], 1024);
        assert_eq!(v["modified"], "2026-02-20T10:00:00Z");
        assert_eq!(v["permissions"], "rw-r--r--");
        assert_eq!(v["isSymlink"], true);
        assert_eq!(v["symlinkTarget"], "/home/user/target.md");
        assert!(v.get("is_symlink").is_none());
        assert!(v.get("symlink_target").is_none());
    }

    #[test]
    fn file_entry_null_permissions() {
        let entry = FileEntry {
            name: "file.txt".to_string(),
            path: "/file.txt".to_string(),
            is_directory: false,
            size: 0,
            modified: String::new(),
            permissions: None,
            writable: None,
            is_symlink: false,
            symlink_target: None,
            hidden: false,
            undecodable_name: false,
            raw_path: None,
            owner: None,
        };
        let v = serde_json::to_value(&entry).unwrap();
        assert!(v["permissions"].is_null());
    }

    #[test]
    fn files_list_params_serde() {
        let json = json!({"path": "/home"});
        let params: FilesListParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.path, "/home");
        assert!(params.connection_id.is_none());

        let json = json!({"connection_id": "conn-1", "path": "/tmp"});
        let params: FilesListParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.connection_id, Some("conn-1".to_string()));
        assert_eq!(params.path, "/tmp");
    }

    #[test]
    fn files_list_result_serializes() {
        let result = FilesListResult {
            entries: vec![FileEntry {
                name: "dir".to_string(),
                path: "/dir".to_string(),
                is_directory: true,
                size: 4096,
                modified: "2026-01-01T00:00:00Z".to_string(),
                permissions: Some("rwxr-xr-x".to_string()),
                writable: None,
                is_symlink: false,
                symlink_target: None,
                hidden: false,
                undecodable_name: false,
                raw_path: None,
                owner: None,
            }],
            next_cursor: None,
        };
        let v = serde_json::to_value(&result).unwrap();
        assert_eq!(v["entries"].as_array().unwrap().len(), 1);
        assert_eq!(v["entries"][0]["isDirectory"], true);
        assert!(
            v.get("next_cursor").is_none(),
            "a whole listing has no cursor"
        );
    }

    #[test]
    fn files_list_paging_fields_are_optional_both_ways() {
        let whole: FilesListParams = serde_json::from_value(json!({"path": "/big"})).unwrap();
        assert!(!whole.is_paged());
        assert_eq!(
            serde_json::to_value(&whole).unwrap(),
            json!({"connection_id": null, "path": "/big"})
        );
        let paged: FilesListParams =
            serde_json::from_value(json!({"path": "/big", "cursor": "50000", "limit": 10}))
                .unwrap();
        assert!(paged.is_paged());
        assert_eq!(paged.cursor.as_deref(), Some("50000"));
        assert_eq!(paged.limit, Some(10));

        // An older agent's reply has no cursor: the folder ends there.
        let old: FilesListResult = serde_json::from_value(json!({"entries": []})).unwrap();
        assert_eq!(old.next_cursor, None);
    }

    #[test]
    fn files_read_params_serde() {
        let json = json!({"path": "/etc/hosts"});
        let params: FilesReadParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.path, "/etc/hosts");
        assert!(params.connection_id.is_none());
    }

    #[test]
    fn files_range_params_use_snake_case_like_their_neighbours() {
        let json = json!({"connection_id": "s1", "path": "/a", "offset": 7, "length": 3});
        let p: FilesReadRangeParams = serde_json::from_value(json).unwrap();
        assert_eq!(p.connection_id.as_deref(), Some("s1"));
        assert_eq!((p.offset, p.length), (7, 3));

        let json = json!({"path": "/a", "offset": 0, "data": "aGk="});
        let p: FilesWriteRangeParams = serde_json::from_value(json).unwrap();
        assert!(p.connection_id.is_none());
        assert_eq!(p.data, "aGk=");
        assert!(!p.create_new, "absent create_new reads as a plain write");

        // #4433: `create_new` is snake_case on the wire and omitted when
        // false, so a plain write is byte-identical for an older agent.
        let mut p = FilesWriteRangeParams {
            connection_id: None,
            path: "/a".into(),
            offset: 0,
            data: String::new(),
            create_new: false,
        };
        let v = serde_json::to_value(&p).unwrap();
        assert!(v.get("create_new").is_none(), "{v}");
        p.create_new = true;
        let v = serde_json::to_value(&p).unwrap();
        assert_eq!(v["create_new"], true);
        let back: FilesWriteRangeParams = serde_json::from_value(v).unwrap();
        assert!(back.create_new);

        let v = serde_json::to_value(FilesReadRangeResult {
            data: "aGk=".into(),
            eof: true,
        })
        .unwrap();
        assert_eq!(v, json!({"data": "aGk=", "eof": true}));
    }

    #[test]
    fn files_truncate_wire_shape() {
        let v = serde_json::to_value(FilesTruncateParams {
            connection_id: Some("sess-1".into()),
            path: "/srv/up.bin".into(),
            length: 4096,
        })
        .unwrap();
        assert_eq!(
            v,
            json!({"connection_id": "sess-1", "path": "/srv/up.bin", "length": 4096})
        );
        let back: FilesTruncateResult = serde_json::from_value(json!({"size": 4096})).unwrap();
        assert_eq!(back.size, 4096);
    }

    #[test]
    fn files_realpath_wire_shape() {
        let v = serde_json::to_value(FilesRealpathParams {
            connection_id: Some("sess-1".into()),
            path: "/srv/link/f".into(),
        })
        .unwrap();
        assert_eq!(v, json!({"connection_id": "sess-1", "path": "/srv/link/f"}));
        let back: FilesRealpathResult =
            serde_json::from_value(json!({"path": "/srv/data/f"})).unwrap();
        assert_eq!(back.path, "/srv/data/f");
    }

    #[test]
    fn files_read_result_serializes() {
        let result = FilesReadResult {
            data: "aGVsbG8=".to_string(),
            size: 5,
        };
        let v = serde_json::to_value(&result).unwrap();
        assert_eq!(v["data"], "aGVsbG8=");
        assert_eq!(v["size"], 5);
    }

    #[test]
    fn files_write_params_serde() {
        let json = json!({"path": "/tmp/out.txt", "data": "aGVsbG8="});
        let params: FilesWriteParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.path, "/tmp/out.txt");
        assert_eq!(params.data, "aGVsbG8=");
        assert!(params.connection_id.is_none());
    }

    #[test]
    fn files_delete_params_serde() {
        let json = json!({"path": "/tmp/old", "isDirectory": true});
        let params: FilesDeleteParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.path, "/tmp/old");
        assert!(params.is_directory);
        assert!(params.connection_id.is_none());
    }

    #[test]
    fn files_rename_params_serde() {
        let json = json!({"old_path": "/a.txt", "new_path": "/b.txt"});
        let params: FilesRenameParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.old_path, "/a.txt");
        assert_eq!(params.new_path, "/b.txt");
        assert!(!params.replace && !params.plan, "absent reads as false");
        // A plain rename is unchanged on the wire for older agents.
        assert_eq!(
            serde_json::to_value(&params).unwrap()["replace"],
            Value::Null
        );
    }

    #[test]
    fn files_rename_replace_wire_shape() {
        let v = serde_json::to_value(FilesRenameParams::replace_plan(
            Some("sess-1".into()),
            "/srv/a.txt",
            "/srv/.a.txt.t1.termihub-part",
        ))
        .unwrap();
        assert_eq!(
            v,
            json!({
                "connection_id": "sess-1",
                "old_path": "/srv/.a.txt.t1.termihub-part",
                "new_path": "/srv/a.txt",
                "replace": true,
                "plan": true,
            })
        );
        let v = serde_json::to_value(FilesRenameParams::replace(None, "/p", "/d")).unwrap();
        assert_eq!(
            v,
            json!({"connection_id": null, "old_path": "/p", "new_path": "/d", "replace": true})
        );
    }

    #[test]
    fn files_replace_plan_result_maps_to_the_plan() {
        use crate::files::ReplacePlan;
        for plan in [
            ReplacePlan::Staged,
            ReplacePlan::InPlace { existed: true },
            ReplacePlan::InPlace { existed: false },
        ] {
            let wire = serde_json::to_value(FilesReplacePlanResult::from(plan)).unwrap();
            let back: FilesReplacePlanResult = serde_json::from_value(wire).unwrap();
            assert_eq!(ReplacePlan::from(back), plan);
        }
        let v = serde_json::to_value(FilesReplacePlanResult::from(ReplacePlan::InPlace {
            existed: false,
        }))
        .unwrap();
        assert_eq!(v, json!({"staged": false, "existed": false}));
    }

    #[test]
    fn files_stat_params_serde() {
        let json = json!({"connection_id": "conn-42", "path": "/var/log"});
        let params: FilesStatParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.connection_id, Some("conn-42".to_string()));
        assert_eq!(params.path, "/var/log");
    }

    #[test]
    fn files_set_permissions_params_serde() {
        let json = json!({"connection_id": "conn-1", "path": "/a.sh", "mode": 493});
        let params: FilesSetPermissionsParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.connection_id, Some("conn-1".to_string()));
        assert_eq!(params.path, "/a.sh");
        // 493 == 0o755
        assert_eq!(params.mode, 0o755);
    }

    #[test]
    fn files_set_owner_params_serde() {
        // Both ids present.
        let json = json!({"connection_id": "conn-1", "path": "/a", "uid": 1000, "gid": 1000});
        let params: FilesSetOwnerParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.connection_id, Some("conn-1".to_string()));
        assert_eq!(params.path, "/a");
        assert_eq!(params.uid, Some(1000));
        assert_eq!(params.gid, Some(1000));

        // Absent ids default to None (change only the specified side).
        let json = json!({"path": "/a", "gid": 20});
        let params: FilesSetOwnerParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.uid, None);
        assert_eq!(params.gid, Some(20));
    }

    #[test]
    fn files_create_symlink_params_serde() {
        let json = json!({"connection_id": "conn-1", "target": "/real", "link_path": "/link"});
        let params: FilesCreateSymlinkParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.connection_id, Some("conn-1".to_string()));
        assert_eq!(params.target, "/real");
        assert_eq!(params.link_path, "/link");
    }

    #[test]
    fn files_copy_params_serde() {
        let json = json!({"connection_id": "conn-1", "src": "/a", "dest": "/b"});
        let params: FilesCopyParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.connection_id, Some("conn-1".to_string()));
        assert_eq!(params.src, "/a");
        assert_eq!(params.dest, "/b");
    }

    #[test]
    fn files_stat_result_serializes_camel_case() {
        let result = FilesStatResult {
            name: "log".to_string(),
            path: "/var/log".to_string(),
            is_directory: true,
            size: 4096,
            modified: "2026-02-20T10:00:00Z".to_string(),
            permissions: Some("rwxr-xr-x".to_string()),
            writable: None,
            is_symlink: false,
            symlink_target: None,
            hidden: false,
            undecodable_name: false,
            raw_path: None,
            owner: None,
        };
        let v = serde_json::to_value(&result).unwrap();
        assert_eq!(v["isDirectory"], true);
        assert!(v.get("is_directory").is_none());
        assert_eq!(v["name"], "log");
    }

    // ── Monitoring types ─────────────────────────────────────────

    #[test]
    fn monitoring_subscribe_params_serde() {
        let json = json!({"host": "self", "interval_ms": 5000});
        let params: MonitoringSubscribeParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.host, "self");
        assert_eq!(params.interval_ms, Some(5000));
    }

    #[test]
    fn monitoring_subscribe_params_defaults() {
        let json = json!({"host": "conn-123"});
        let params: MonitoringSubscribeParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.host, "conn-123");
        assert_eq!(params.interval_ms, None);
    }

    #[test]
    fn monitoring_unsubscribe_params_serde() {
        let json = json!({"host": "self"});
        let params: MonitoringUnsubscribeParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.host, "self");
    }

    #[test]
    fn monitoring_status_notification_wire_shape() {
        let n = MonitoringStatusNotification {
            host: "self".to_string(),
            status: MonitorStatus::Offline,
            reason: Some(MonitorStatusReason::Parse),
        };
        assert_eq!(
            serde_json::to_value(&n).unwrap(),
            json!({"host": "self", "status": "offline", "reason": "parse"})
        );
        let live = MonitoringStatusNotification {
            host: "conn-1".to_string(),
            status: MonitorStatus::Live,
            reason: None,
        };
        assert_eq!(
            serde_json::to_value(&live).unwrap(),
            json!({"host": "conn-1", "status": "live"}),
            "an absent reason is omitted from the wire"
        );
        let back: MonitoringStatusNotification =
            serde_json::from_value(json!({"host": "conn-1", "status": "live"})).unwrap();
        assert_eq!(back, live);
    }

    #[test]
    fn monitoring_status_notification_rejects_unknown_status() {
        // A future status value must fail to parse (the desktop then ignores the
        // notification and keeps inferring) rather than being misread.
        assert!(serde_json::from_value::<MonitoringStatusNotification>(
            json!({"host": "self", "status": "warpSpeed"})
        )
        .is_err());
    }

    #[test]
    fn monitoring_status_notification_carries_unsupported_reason() {
        let n = MonitoringStatusNotification {
            host: "conn-1".to_string(),
            status: MonitorStatus::Offline,
            reason: Some(MonitorStatusReason::Unsupported),
        };
        let wire = serde_json::to_value(&n).unwrap();
        assert_eq!(
            wire,
            json!({"host": "conn-1", "status": "offline", "reason": "unsupported"})
        );
        let back: MonitoringStatusNotification = serde_json::from_value(wire).unwrap();
        assert_eq!(back, n);
    }

    #[test]
    fn monitoring_status_notification_reads_unknown_reason_as_absent() {
        // A reason a newer agent adds must not drop the whole report: the
        // status is still applied, with no reason (#5488).
        let back: MonitoringStatusNotification = serde_json::from_value(
            json!({"host": "self", "status": "offline", "reason": "warpCore"}),
        )
        .unwrap();
        assert_eq!(back.status, MonitorStatus::Offline);
        assert_eq!(back.reason, None);
        let null: MonitoringStatusNotification =
            serde_json::from_value(json!({"host": "self", "status": "stale", "reason": null}))
                .unwrap();
        assert_eq!(null.reason, None);
    }

    #[test]
    fn monitoring_data_serializes_camel_case() {
        // Built from a core `SystemStats`: the flattened stats must
        // still serialize as a flat camelCase object identical to the previous
        // hand-maintained shape — `host` plus every `SystemStats` field.
        let data = MonitoringData::new(
            "self".to_string(),
            SystemStats {
                hostname: "raspberrypi".to_string(),
                uptime_seconds: 12345.67,
                load_average: [0.15, 0.10, 0.05],
                cpu_usage_percent: 78.5,
                memory_total_kb: 16384000,
                memory_available_kb: 12000000,
                memory_used_percent: 25.0,
                disk_total_kb: 50000000,
                disk_used_kb: 20000000,
                disk_used_percent: 42.0,
                os_info: "Linux 5.15.0".to_string(),
                swap_total_kb: 2_000_000,
                swap_used_kb: 500_000,
                swap_used_percent: 25.0,
                net_rx_bytes_per_sec: 1024.0,
                net_tx_bytes_per_sec: 2048.0,
                per_core_cpu_percent: vec![50.0, 90.0],
                ..Default::default()
            },
        );
        let v = serde_json::to_value(&data).unwrap();
        assert_eq!(v["host"], "self");
        assert_eq!(v["hostname"], "raspberrypi");
        assert_eq!(v["uptimeSeconds"], 12345.67);
        assert_eq!(v["loadAverage"], json!([0.15, 0.10, 0.05]));
        assert_eq!(v["cpuUsagePercent"], 78.5);
        assert_eq!(v["memoryTotalKb"], 16384000);
        assert_eq!(v["memoryAvailableKb"], 12000000);
        assert_eq!(v["memoryUsedPercent"], 25.0);
        assert_eq!(v["diskTotalKb"], 50000000);
        assert_eq!(v["diskUsedKb"], 20000000);
        assert_eq!(v["diskUsedPercent"], 42.0);
        assert_eq!(v["osInfo"], "Linux 5.15.0");
        assert_eq!(v["swapTotalKb"], 2_000_000);
        assert_eq!(v["swapUsedKb"], 500_000);
        assert_eq!(v["swapUsedPercent"], 25.0);
        assert_eq!(v["netRxBytesPerSec"], 1024.0);
        assert_eq!(v["netTxBytesPerSec"], 2048.0);
        assert_eq!(v["perCoreCpuPercent"], json!([50.0, 90.0]));
        // The flattened stats must not appear under a nested `stats` key.
        assert!(v.get("stats").is_none());
        // Verify camelCase (no snake_case keys)
        assert!(v.get("uptime_seconds").is_none());
        assert!(v.get("cpu_usage_percent").is_none());
        assert!(v.get("memory_total_kb").is_none());
    }

    // ── agent.shutdown types ─────────────────────────────────────────

    #[test]
    fn agent_shutdown_params_with_reason() {
        let json = json!({"reason": "update"});
        let params: AgentShutdownParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.reason, Some("update".to_string()));
    }

    #[test]
    fn agent_shutdown_params_empty() {
        let json = json!({});
        let params: AgentShutdownParams = serde_json::from_value(json).unwrap();
        assert_eq!(params.reason, None);
    }

    #[test]
    fn agent_shutdown_result_serializes() {
        let result = AgentShutdownResult {
            detached_sessions: 3,
        };
        let v = serde_json::to_value(&result).unwrap();
        assert_eq!(v["detached_sessions"], 3);
    }

    // ── Keyboard-interactive prompt relay (#3375) ───────────────────

    #[test]
    fn ki_method_names_are_stable() {
        assert_eq!(
            SSH_KEYBOARD_INTERACTIVE_PROMPT,
            "ssh.keyboard_interactive.prompt"
        );
        assert_eq!(
            SSH_KEYBOARD_INTERACTIVE_RESPOND,
            "ssh.keyboard_interactive.respond"
        );
        assert_eq!(
            SSH_KEYBOARD_INTERACTIVE_CLOSED,
            "ssh.keyboard_interactive.closed"
        );
    }

    // ── Request cancellation (#7397) ─────────────────────────────────

    #[test]
    fn request_cancel_wire_shape() {
        assert_eq!(REQUEST_CANCEL, "request.cancel");
        let numeric: RequestCancelParams = serde_json::from_value(json!({"id": 7})).unwrap();
        assert_eq!(numeric.id, json!(7));
        let text: RequestCancelParams = serde_json::from_value(json!({"id": "c-1"})).unwrap();
        assert_eq!(text.id, json!("c-1"));
        assert_eq!(
            serde_json::to_value(RequestCancelResult { cancelled: true }).unwrap(),
            json!({"cancelled": true})
        );
    }

    #[test]
    fn initialize_params_without_client_capabilities_default_to_none() {
        let p: InitializeParams = serde_json::from_value(json!({
            "protocolVersion": "0.9.0",
            "client": "old-desktop",
            "clientVersion": "0.0.1",
        }))
        .unwrap();
        assert!(!p.client_capabilities.keyboard_interactive_prompts);
    }

    #[test]
    fn initialize_params_parse_client_capabilities() {
        let p: InitializeParams = serde_json::from_value(json!({
            "protocolVersion": "0.10.0",
            "client": "termihub-desktop",
            "clientVersion": "1.0.0",
            "clientCapabilities": {"keyboardInteractivePrompts": true},
        }))
        .unwrap();
        assert!(p.client_capabilities.keyboard_interactive_prompts);
    }

    #[test]
    fn ki_prompt_notification_wire_shape() {
        let n = KbdInteractivePromptNotification {
            request_id: "r1".into(),
            session_id: None,
            create_id: None,
            host: "bastion".into(),
            port: 22,
            username: "alice".into(),
            name: String::new(),
            instructions: "Enter code".into(),
            prompts: vec![KbdInteractivePromptItem {
                prompt: "Verification code: ".into(),
                echo: false,
            }],
            round: 1,
        };
        let v = serde_json::to_value(&n).unwrap();
        assert_eq!(v["requestId"], "r1");
        assert!(v.get("sessionId").is_none(), "absent session id is omitted");
        assert!(v.get("createId").is_none(), "absent create id is omitted");
        assert_eq!(v["prompts"][0]["prompt"], "Verification code: ");
        assert_eq!(v["prompts"][0]["echo"], false);
        let back: KbdInteractivePromptNotification = serde_json::from_value(v).unwrap();
        assert_eq!(back, n);
    }

    /// #7409: the create a round belongs to travels as `createId`, the
    /// request id verbatim; a prompt without one (an older agent) parses.
    #[test]
    fn ki_prompt_notification_carries_the_create_id() {
        let v = json!({
            "requestId": "r1",
            "createId": 7,
            "host": "h",
            "port": 22,
            "username": "u",
            "prompts": [],
            "round": 1,
        });
        let n: KbdInteractivePromptNotification = serde_json::from_value(v.clone()).unwrap();
        assert_eq!(n.create_id, Some(json!(7)));
        assert_eq!(serde_json::to_value(&n).unwrap()["createId"], 7);
        let mut old = v;
        old.as_object_mut().unwrap().remove("createId");
        let n: KbdInteractivePromptNotification = serde_json::from_value(old).unwrap();
        assert_eq!(n.create_id, None);
    }

    #[test]
    fn ki_respond_params_null_is_cancel_and_debug_redacts() {
        let cancel: KbdInteractiveRespondParams =
            serde_json::from_value(json!({"requestId": "r1", "responses": null})).unwrap();
        assert_eq!(cancel.responses, None);

        let answer: KbdInteractiveRespondParams =
            serde_json::from_value(json!({"requestId": "r1", "responses": ["123456"]})).unwrap();
        let dbg = format!("{answer:?}");
        assert!(
            !dbg.contains("123456"),
            "responses must never be printed: {dbg}"
        );
        assert!(dbg.contains("redacted"));
    }

    // #4284: the window is optional on the wire in both directions, so an
    // older desktop's connect (no window) and an older agent's answer (`{}`)
    // keep parsing, and a desktop without flow control sends the old shape.
    #[test]
    fn agent_forward_connect_window_is_optional_both_ways() {
        let old = AgentForwardConnectParams {
            stream_id: "pf-1".into(),
            host: "h".into(),
            port: 5900,
            window: None,
        };
        assert_eq!(
            serde_json::to_value(&old).unwrap(),
            serde_json::json!({ "stream_id": "pf-1", "host": "h", "port": 5900 })
        );
        let parsed: AgentForwardConnectParams = serde_json::from_value(
            serde_json::json!({ "stream_id": "pf-1", "host": "h", "port": 5900, "window": 4096 }),
        )
        .unwrap();
        assert_eq!(parsed.window, Some(4096));

        let legacy: AgentForwardConnectResult =
            serde_json::from_value(serde_json::json!({})).unwrap();
        assert_eq!(legacy.window, None);
        assert_eq!(
            serde_json::to_value(AgentForwardConnectResult { window: Some(8) }).unwrap(),
            serde_json::json!({ "window": 8 })
        );
        assert_eq!(
            serde_json::to_value(AgentForwardConnectResult::default()).unwrap(),
            serde_json::json!({})
        );
    }

    #[test]
    fn agent_forward_ack_params_wire_shape() {
        let v = serde_json::to_value(AgentForwardAckParams {
            stream_id: "pf-1".into(),
            bytes: 65536,
        })
        .unwrap();
        assert_eq!(
            v,
            serde_json::json!({ "stream_id": "pf-1", "bytes": 65536 })
        );
    }

    // #4416: the `connection.output_flow` params keep their snake_case keys.
    #[test]
    fn session_output_flow_params_wire_shape() {
        let params = SessionOutputFlowParams {
            session_id: "s-1".to_string(),
            paused: true,
        };
        let v = serde_json::to_value(&params).unwrap();
        assert_eq!(
            v,
            serde_json::json!({ "session_id": "s-1", "paused": true })
        );
        let back: SessionOutputFlowParams = serde_json::from_value(v).unwrap();
        assert_eq!(back, params);
    }

    // ── Method-name constants ───────────────────────────────────────
    //
    // These lock every shared method constant to its exact wire string. A
    // rename that would break the desktop↔agent contract fails here rather
    // than silently on the wire.
    #[test]
    fn method_name_values_are_stable() {
        assert_eq!(INITIALIZE, "initialize");
        assert_eq!(CONNECTION_CREATE, "connection.create");
        assert_eq!(CONNECTION_LIST, "connection.list");
        assert_eq!(
            CONNECTION_LIST_HOST_SESSIONS,
            "connection.list_host_sessions"
        );
        assert_eq!(CONNECTION_ATTACH, "connection.attach");
        assert_eq!(CONNECTION_DETACH, "connection.detach");
        assert_eq!(CONNECTION_WRITE, "connection.write");
        assert_eq!(CONNECTION_RESIZE, "connection.resize");
        assert_eq!(CONNECTION_OUTPUT_FLOW, "connection.output_flow");
        assert_eq!(CONNECTION_CLOSE, "connection.close");
        assert_eq!(CONNECTION_TYPES, "connection.types");
        assert_eq!(SESSION_GET_BUFFER, "session.getBuffer");
        assert_eq!(CONNECTION_FILES_LIST, "connection.files.list");
        assert_eq!(CONNECTION_FILES_READ, "connection.files.read");
        assert_eq!(CONNECTION_FILES_WRITE, "connection.files.write");
        assert_eq!(CONNECTION_FILES_DELETE, "connection.files.delete");
        assert_eq!(CONNECTION_FILES_RENAME, "connection.files.rename");
        assert_eq!(CONNECTION_FILES_STAT, "connection.files.stat");
        assert_eq!(CONNECTION_FILES_MKDIR, "connection.files.mkdir");
        assert_eq!(
            CONNECTION_FILES_SET_PERMISSIONS,
            "connection.files.set_permissions"
        );
        assert_eq!(CONNECTION_FILES_SET_OWNER, "connection.files.set_owner");
        assert_eq!(
            CONNECTION_FILES_CREATE_SYMLINK,
            "connection.files.create_symlink"
        );
        assert_eq!(CONNECTION_FILES_COPY, "connection.files.copy");
        assert_eq!(CONNECTION_FILES_READ_RANGE, "connection.files.read_range");
        assert_eq!(CONNECTION_FILES_WRITE_RANGE, "connection.files.write_range");
        assert_eq!(CONNECTION_FILES_REALPATH, "connection.files.realpath");
        assert_eq!(CONNECTION_FILES_TRUNCATE, "connection.files.truncate");
        assert_eq!(
            CONNECTION_MONITORING_SUBSCRIBE,
            "connection.monitoring.subscribe"
        );
        assert_eq!(
            CONNECTION_MONITORING_UNSUBSCRIBE,
            "connection.monitoring.unsubscribe"
        );
        assert_eq!(CONNECTION_PROCESSES_LIST, "connection.processes.list");
        assert_eq!(CONNECTION_PROCESSES_KILL, "connection.processes.kill");
        assert_eq!(CONNECTIONS_LIST, "connections.list");
        assert_eq!(CONNECTIONS_CREATE, "connections.create");
        assert_eq!(CONNECTIONS_UPDATE, "connections.update");
        assert_eq!(CONNECTIONS_DELETE, "connections.delete");
        assert_eq!(CONNECTIONS_FOLDERS_CREATE, "connections.folders.create");
        assert_eq!(CONNECTIONS_FOLDERS_UPDATE, "connections.folders.update");
        assert_eq!(CONNECTIONS_FOLDERS_DELETE, "connections.folders.delete");
        assert_eq!(HEALTH_CHECK, "health.check");
        assert_eq!(AGENT_LIST_CONNECTIONS, "agent.list_connections");
        assert_eq!(AGENT_CRASH_REPORTS_LIST, "agent.crash_reports.list");
        assert_eq!(AGENT_CRASH_REPORTS_READ, "agent.crash_reports.read");
        assert_eq!(AGENT_LOGS_LIST, "agent.logs.list");
        assert_eq!(AGENT_LOGS_READ, "agent.logs.read");
        assert_eq!(AGENT_SHUTDOWN, "agent.shutdown");
        assert_eq!(AGENT_SETTINGS_UPDATE, "agent.settingsUpdate");
        assert_eq!(AGENT_REQUEST_UPDATE, "agent.request_update");
        assert_eq!(
            AGENT_REQUEST_DEFERRED_UPDATE,
            "agent.request_deferred_update"
        );
        assert_eq!(AGENT_CANCEL_DEFERRED_UPDATE, "agent.cancel_deferred_update");
        assert_eq!(AGENT_FORWARD_OPEN, "agent.forward.open");
        assert_eq!(AGENT_FORWARD_DATA, "agent.forward.data");
        assert_eq!(AGENT_FORWARD_CLOSE, "agent.forward.close");
        assert_eq!(AGENT_FORWARD_CONNECT, "agent.forward.connect");
        assert_eq!(AGENT_FORWARD_ACK, "agent.forward.ack");
        assert_eq!(TUNNEL_START, "tunnel.start");
        assert_eq!(TUNNEL_STOP, "tunnel.stop");
        assert_eq!(TUNNEL_STATUS, "tunnel.status");
        assert_eq!(SERVICE_LIST, "service.list");
        assert_eq!(SERVICE_START, "service.start");
        assert_eq!(SERVICE_STOP, "service.stop");
        assert_eq!(SERVICE_PAUSE, "service.pause");
        assert_eq!(SERVICE_RESUME, "service.resume");
        assert_eq!(SERVICE_STATUS, "service.status");
        assert_eq!(EMBEDDED_SERVER_ACTIVITY, "embedded_server.activity");
        assert_eq!(
            EMBEDDED_SERVER_CLEAR_ACTIVITY,
            "embedded_server.clear_activity"
        );
        assert_eq!(DOCKER_LIST_CONTAINERS, "docker.list_containers");
        assert_eq!(TOOL_LIST, "tool.list");
        assert_eq!(TOOL_RUN, "tool.run");
        assert_eq!(TOOL_START, "tool.start");
        assert_eq!(TOOL_CANCEL, "tool.cancel");
        assert_eq!(TOOL_EVENT, "tool.event");
        assert_eq!(TOOL_DONE, "tool.done");
        assert_eq!(CONNECTION_OUTPUT, "connection.output");
        assert_eq!(CONNECTION_EXIT, "connection.exit");
        assert_eq!(CONNECTION_EVICTED, "connection.evicted");
        assert_eq!(CONNECTION_FILES_ONLY, "connection.filesOnly");
        assert_eq!(CONNECTION_AUTO_LOGIN_FAILURE, "connection.autoLoginFailure");
        assert_eq!(CONNECTION_SSH_ALGORITHMS, "connection.sshAlgorithms");
        assert_eq!(CONNECTION_SERIAL_LINE_STATE, "connection.serialLineState");
        assert_eq!(CONNECTION_SERIAL_LINE, "connection.serialLine");
        assert_eq!(CONNECTION_TELNET_COMMAND, "connection.telnetCommand");
        assert_eq!(CONNECTION_RECONNECT, "connection.reconnect");
        assert_eq!(CONNECTION_MONITORING_DATA, "connection.monitoring.data");
        assert_eq!(CONNECTION_MONITORING_STATUS, "connection.monitoring.status");
        assert_eq!(AGENT_UPDATE_PENDING, "agent.update_pending");
        assert_eq!(AGENT_UPDATE_AVAILABLE, "agent.update_available");
    }

    /// #9570: `connection.telnetCommand` names the command it sends.
    #[test]
    fn telnet_command_params_name_the_command() {
        let p: TelnetCommandParams =
            serde_json::from_value(json!({ "session_id": "s1", "command": "areYouThere" }))
                .unwrap();
        assert_eq!(p.command, TelnetCommand::AreYouThere);
        let v = serde_json::to_value(TelnetCommandParams {
            session_id: "s1".into(),
            command: TelnetCommand::Break,
        })
        .unwrap();
        assert_eq!(v, json!({ "session_id": "s1", "command": "break" }));
        assert!(
            serde_json::from_value::<TelnetCommandParams>(json!({ "session_id": "s1" })).is_err()
        );
    }

    /// Exact-JSON round-trip proving the `connection.create` request params keep
    /// their wire keys (`type` rename, `definition_id`) after the move to core.
    #[test]
    fn session_create_params_exact_json_round_trip() {
        let wire = json!({
            "type": "local",
            "config": { "shell": "/bin/bash", "cols": 80, "rows": 24 },
            "title": "Build",
            "definition_id": "def-1"
        });
        let params: SessionCreateParams = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(params.session_type, "local");
        assert_eq!(params.definition_id.as_deref(), Some("def-1"));
        // The config is carried opaquely and preserved verbatim.
        assert_eq!(params.config, wire["config"]);
    }

    /// Exact-JSON round-trip for the `connection.create` response, proving the
    /// `type`/`session_id` keys and the `definition_id` omit-when-none rule.
    #[test]
    fn session_create_result_exact_json_round_trip() {
        let result = SessionCreateResult {
            session_id: "s-1".to_string(),
            title: "Build".to_string(),
            session_type: "local".to_string(),
            status: "running".to_string(),
            created_at: "2026-02-14T10:30:00Z".to_string(),
            definition_id: None,
            directory_fallback: None,
            serial_advisory: None,
        };
        let v = serde_json::to_value(&result).unwrap();
        assert_eq!(
            v,
            json!({
                "session_id": "s-1",
                "title": "Build",
                "type": "local",
                "status": "running",
                "created_at": "2026-02-14T10:30:00Z"
            })
        );
    }

    // ── agent_manager request/response wire ─────────────────────────────
    //
    // The desktop's `agent_manager` builds these requests and parses these
    // replies. Each request test compares `to_value(<Params>)` byte-for-byte with
    // the exact `serde_json::json!` the module built before the migration — a
    // change here is a WIRE BREAK, since the agent deserializes the params. Each
    // reply test proves the shared result DTO deserializes the exact agent reply.
    //
    // The wire carries a JSON object, whose key order is not significant; the RPC
    // client serializes the params `Value` on the way out. So each test compares
    // `to_value(<Params>)` with the legacy `json!` `Value` (both maps), which pins
    // the key set and every value while staying order-independent.

    #[test]
    fn session_create_params_serialize_matches_hand_built_json() {
        // Both optionals present — the desktop sends `title` + `definition_id`.
        let legacy = json!({
            "type": "shell",
            "config": { "shell": "/bin/bash" },
            "title": "Build",
            "definition_id": "def-1",
        });
        let typed = SessionCreateParams {
            session_type: "shell".to_string(),
            config: json!({ "shell": "/bin/bash" }),
            title: Some("Build".to_string()),
            definition_id: Some("def-1".to_string()),
            correlation_id: None,
            unattended: false,
        };
        assert_eq!(serde_json::to_value(&typed).unwrap(), legacy);

        // Both optionals absent — the old builder omitted the keys entirely, so
        // `skip_serializing_if` must keep them out (a `null` key would be a break).
        let legacy_min = json!({ "type": "serial", "config": {} });
        let typed_min = SessionCreateParams {
            session_type: "serial".to_string(),
            config: json!({}),
            title: None,
            definition_id: None,
            correlation_id: None,
            unattended: false,
        };
        assert_eq!(serde_json::to_value(&typed_min).unwrap(), legacy_min);
    }

    #[test]
    fn session_lifecycle_params_serialize_matches_hand_built_json() {
        let legacy = json!({ "session_id": "s-1" });
        assert_eq!(
            serde_json::to_value(SessionAttachParams {
                session_id: "s-1".to_string(),
                takeover: false,
            })
            .unwrap(),
            legacy,
        );
        assert_eq!(
            serde_json::to_value(SessionDetachParams {
                session_id: "s-1".to_string()
            })
            .unwrap(),
            legacy,
        );
        assert_eq!(
            serde_json::to_value(SessionCloseParams {
                session_id: "s-1".to_string()
            })
            .unwrap(),
            legacy,
        );
    }

    #[test]
    fn agent_shutdown_params_serialize_matches_hand_built_json() {
        // Absent reason → `{}` (the old builder started from `json!({})` and only
        // inserted `reason` when present).
        assert_eq!(
            serde_json::to_value(AgentShutdownParams { reason: None }).unwrap(),
            json!({}),
        );
        assert_eq!(
            serde_json::to_value(AgentShutdownParams {
                reason: Some("update".to_string())
            })
            .unwrap(),
            json!({ "reason": "update" }),
        );
    }

    #[test]
    fn agent_shutdown_result_parses_agent_reply() {
        let reply = json!({ "detached_sessions": 3 });
        let parsed: AgentShutdownResult = serde_json::from_value(reply).unwrap();
        assert_eq!(parsed.detached_sessions, 3);
    }

    #[test]
    fn session_create_result_parses_agent_reply() {
        let reply = json!({
            "session_id": "s-9",
            "title": "Build",
            "type": "shell",
            "status": "running",
            "created_at": "2026-02-14T10:30:00Z",
            "definition_id": "def-1",
        });
        let parsed: SessionCreateResult = serde_json::from_value(reply).unwrap();
        assert_eq!(parsed.session_id, "s-9");
        assert_eq!(parsed.session_type, "shell");
        assert_eq!(parsed.status, "running");
        assert_eq!(parsed.definition_id.as_deref(), Some("def-1"));
    }

    #[test]
    fn session_list_result_parses_agent_reply() {
        let reply = json!({
            "sessions": [{
                "session_id": "s-1",
                "title": "Build",
                "type": "shell",
                "status": "running",
                "created_at": "2026-02-14T10:30:00Z",
                "last_activity": "2026-02-14T12:00:00Z",
                "attached": true,
            }],
        });
        let parsed: SessionListResult = serde_json::from_value(reply).unwrap();
        assert_eq!(parsed.sessions.len(), 1);
        assert_eq!(parsed.sessions[0].session_id, "s-1");
        assert!(parsed.sessions[0].attached);
        assert_eq!(parsed.sessions[0].definition_id, None);
    }

    #[test]
    fn connection_list_result_parses_agent_reply() {
        let reply = json!({
            "connections": [{
                "client_id": "c-1",
                "client": "termihub-desktop",
                "client_version": "0.1.0",
                "connected_since": "2026-02-14T10:30:00Z",
            }],
        });
        let parsed: ConnectionListResult = serde_json::from_value(reply).unwrap();
        assert_eq!(parsed.connections.len(), 1);
        assert_eq!(parsed.connections[0].client_id, "c-1");
        assert_eq!(parsed.connections[0].client, "termihub-desktop");
        assert_eq!(parsed.connections[0].client_version, "0.1.0");
        assert_eq!(
            parsed.connections[0].connected_since,
            "2026-02-14T10:30:00Z"
        );
    }

    // ── agent-update request/response wire ──────────────────────────────
    //
    // The desktop commands (request_agent_update / request_agent_deferred_update /
    // the coordinated-deploy path) build these requests and parse these replies.
    // The old builders inserted `binaryPath`/`version` only when present, so the
    // params must omit the absent keys (skip_serializing_if) to stay byte-identical.

    #[test]
    fn request_deferred_update_params_serialize_matches_hand_built_json() {
        assert_eq!(
            serde_json::to_value(AgentRequestDeferredUpdateParams {
                binary_path: Some("/tmp/agent".to_string()),
                version: Some("0.4.0".to_string()),
                expected_sha256: Some("a".repeat(64)),
                signature: Some("c2ln".to_string()),
                auth_token: None,
                pinned_version: None,
            })
            .unwrap(),
            json!({
                "binaryPath": "/tmp/agent",
                "version": "0.4.0",
                "expectedSha256": "a".repeat(64),
                "signature": "c2ln",
            }),
        );
        // Self-update "Apply Now": no staging inputs → `{}`.
        assert_eq!(
            serde_json::to_value(AgentRequestDeferredUpdateParams {
                binary_path: None,
                version: None,
                expected_sha256: None,
                signature: None,
                auth_token: None,
                pinned_version: None,
            })
            .unwrap(),
            json!({}),
        );
    }

    /// #3213: the auth token and the matched-downgrade pin
    /// travel as `authToken` / `pinnedVersion`, and the token never leaks
    /// through `Debug`.
    #[test]
    fn update_params_carry_auth_token_and_pin_on_the_wire() {
        let params = AgentRequestUpdateParams {
            binary_path: Some("/tmp/agent".to_string()),
            version: None,
            expected_sha256: None,
            signature: None,
            auth_token: Some(UpdateAuthToken("s3cret".to_string())),
            pinned_version: Some("0.1.0".to_string()),
            ack_timeout_secs: None,
        };
        assert_eq!(
            serde_json::to_value(&params).unwrap(),
            json!({ "binaryPath": "/tmp/agent", "authToken": "s3cret", "pinnedVersion": "0.1.0" }),
        );
        let debug = format!("{params:?}");
        assert!(!debug.contains("s3cret"), "token leaked via Debug: {debug}");

        let parsed: AgentRequestDeferredUpdateParams =
            serde_json::from_value(json!({ "authToken": "t", "pinnedVersion": "0.2.0" })).unwrap();
        assert_eq!(parsed.auth_token.as_ref().map(|t| t.expose()), Some("t"));
        assert_eq!(parsed.pinned_version.as_deref(), Some("0.2.0"));
    }

    #[test]
    fn request_update_params_serialize_matches_hand_built_json() {
        // The desktop only ever sends `binaryPath`/`version`; `ackTimeoutSecs`
        // stays absent, so it must not appear on the wire.
        assert_eq!(
            serde_json::to_value(AgentRequestUpdateParams {
                binary_path: Some("/tmp/agent".to_string()),
                version: Some("0.4.0".to_string()),
                expected_sha256: Some("b".repeat(64)),
                signature: None,
                auth_token: None,
                pinned_version: None,
                ack_timeout_secs: None,
            })
            .unwrap(),
            json!({ "binaryPath": "/tmp/agent", "version": "0.4.0", "expectedSha256": "b".repeat(64) }),
        );
        assert_eq!(
            serde_json::to_value(AgentRequestUpdateParams {
                binary_path: None,
                version: None,
                expected_sha256: None,
                signature: None,
                auth_token: None,
                pinned_version: None,
                ack_timeout_secs: None,
            })
            .unwrap(),
            json!({}),
        );
    }

    #[test]
    fn request_deferred_update_result_parses_agent_reply() {
        let reply = json!({ "applied": false, "activeSessions": 2 });
        let parsed: AgentRequestDeferredUpdateResult = serde_json::from_value(reply).unwrap();
        assert!(!parsed.applied);
        assert_eq!(parsed.active_sessions, 2);
    }

    #[test]
    fn request_update_result_parses_agent_reply() {
        let reply = json!({
            "applied": false,
            "activeSessions": 1,
            "notifiedClients": 3,
            "allAcked": false,
            "remainingClients": ["host-b"],
        });
        let parsed: AgentRequestUpdateResult = serde_json::from_value(reply).unwrap();
        assert!(!parsed.applied);
        assert_eq!(parsed.active_sessions, 1);
        assert_eq!(parsed.notified_clients, 3);
        assert!(!parsed.all_acked);
        assert_eq!(parsed.remaining_clients, vec!["host-b".to_string()]);

        // The happy path omits `remainingClients`; `#[serde(default)]` fills it.
        let happy = json!({
            "applied": true,
            "activeSessions": 0,
            "notifiedClients": 0,
            "allAcked": true,
        });
        let parsed: AgentRequestUpdateResult = serde_json::from_value(happy).unwrap();
        assert!(parsed.remaining_clients.is_empty());
    }

    // ── remote_proxy reply DTOs ─────────────────────────────────────────
    //
    // The desktop's remote_proxy parses these agent replies into the shared
    // result DTOs. Each test proves the DTO deserializes the exact wire the agent
    // serializes (round-tripping through the agent-side `Serialize`).

    #[test]
    fn files_list_result_parses_agent_reply() {
        let reply = json!({
            "entries": [{
                "name": "dir",
                "path": "/dir",
                "isDirectory": true,
                "size": 4096,
                "modified": "2026-01-01T00:00:00Z",
                "permissions": "rwxr-xr-x",
                "isSymlink": false,
            }],
        });
        let parsed: FilesListResult = serde_json::from_value(reply).unwrap();
        assert_eq!(parsed.entries.len(), 1);
        assert_eq!(parsed.entries[0].name, "dir");
        assert!(parsed.entries[0].is_directory);
    }

    #[test]
    fn files_read_result_parses_agent_reply() {
        let reply = json!({ "data": "ZGF0YQ==", "size": 4 });
        let parsed: FilesReadResult = serde_json::from_value(reply).unwrap();
        assert_eq!(parsed.data, "ZGF0YQ==");
        assert_eq!(parsed.size, 4);
    }

    #[test]
    fn processes_list_result_parses_agent_reply() {
        // Round-trip through the agent-side Serialize so the fixture matches the
        // exact `ProcessInfo` wire without hand-writing its field set.
        let wire = serde_json::to_value(ProcessesListResult {
            processes: vec![],
            ranked_by: None,
            cpu_is_average: false,
        })
        .unwrap();
        assert_eq!(wire, json!({ "processes": [] }));
        let parsed: ProcessesListResult = serde_json::from_value(wire).unwrap();
        assert!(parsed.processes.is_empty());
        assert_eq!(
            parsed.ranked_by, None,
            "an older agent's reply has no rankedBy"
        );

        let wire = serde_json::to_value(ProcessesListResult {
            processes: vec![],
            ranked_by: Some(ProcessSortKey::Memory),
            cpu_is_average: false,
        })
        .unwrap();
        assert_eq!(wire, json!({ "processes": [], "ranked_by": "memory" }));

        // A host that could not sample says so (#9339); current is the default.
        let wire = serde_json::to_value(ProcessesListResult {
            processes: vec![],
            ranked_by: Some(ProcessSortKey::Cpu),
            cpu_is_average: true,
        })
        .unwrap();
        assert_eq!(wire["cpu_is_average"], json!(true));
        let parsed: ProcessesListResult = serde_json::from_value(wire).unwrap();
        assert!(parsed.cpu_is_average);
    }

    #[test]
    fn processes_list_params_stay_the_old_request_without_a_query() {
        // An unsorted, unfiltered request is byte-identical to the pre-0.66.0
        // one, and an old request parses with no sort and no filter.
        let old = ProcessesListParams {
            connection_id: Some("s1".into()),
            sort_by: None,
            filter: None,
        };
        assert_eq!(
            serde_json::to_value(&old).unwrap(),
            json!({ "connection_id": "s1" })
        );
        let parsed: ProcessesListParams =
            serde_json::from_value(json!({ "connection_id": null })).unwrap();
        assert_eq!(parsed.sort_by, None);
        assert_eq!(parsed.filter, None);

        let new = ProcessesListParams {
            connection_id: None,
            sort_by: Some(ProcessSortKey::Memory),
            filter: Some("node".into()),
        };
        assert_eq!(
            serde_json::to_value(&new).unwrap(),
            json!({ "connection_id": null, "sort_by": "memory", "filter": "node" })
        );
    }

    // ── agent_manager I/O-task + definition/folder builders ────
    //
    // The desktop I/O task builds the session.* / agent.forward.* write requests,
    // and the manager builds the connections.* delete / folders.create+delete
    // requests. Each test pins the wire byte-for-byte against the old json!.

    #[test]
    fn session_write_resize_forward_params_match_hand_built_json() {
        assert_eq!(
            serde_json::to_value(SessionInputParams {
                session_id: "s-1".to_string(),
                data: "aGk=".to_string(),
            })
            .unwrap(),
            json!({ "session_id": "s-1", "data": "aGk=" }),
        );
        assert_eq!(
            serde_json::to_value(SessionResizeParams {
                session_id: "s-1".to_string(),
                cols: 120,
                rows: 40,
            })
            .unwrap(),
            json!({ "session_id": "s-1", "cols": 120, "rows": 40 }),
        );
        assert_eq!(
            serde_json::to_value(AgentForwardDataParams {
                stream_id: "str-1".to_string(),
                data: "aGk=".to_string(),
            })
            .unwrap(),
            json!({ "stream_id": "str-1", "data": "aGk=" }),
        );
        assert_eq!(
            serde_json::to_value(AgentForwardCloseParams {
                stream_id: "str-1".to_string(),
            })
            .unwrap(),
            json!({ "stream_id": "str-1" }),
        );
    }

    #[test]
    fn definition_folder_builder_params_match_hand_built_json() {
        assert_eq!(
            serde_json::to_value(ConnectionDeleteParams {
                id: "def-1".to_string()
            })
            .unwrap(),
            json!({ "id": "def-1" }),
        );
        assert_eq!(
            serde_json::to_value(FolderDeleteParams {
                id: "f-1".to_string()
            })
            .unwrap(),
            json!({ "id": "f-1" }),
        );
        // `parent_id` stays a JSON `null` when absent (root folder).
        assert_eq!(
            serde_json::to_value(FolderCreateParams {
                name: "Prod".to_string(),
                parent_id: None,
            })
            .unwrap(),
            json!({ "name": "Prod", "parent_id": null }),
        );
        assert_eq!(
            serde_json::to_value(FolderCreateParams {
                name: "Prod".to_string(),
                parent_id: Some("root".to_string()),
            })
            .unwrap(),
            json!({ "name": "Prod", "parent_id": "root" }),
        );
    }

    /// `docker.list_containers` (#3424): absent runtime is omitted and read back
    /// as `None`; entries use the camelCase wire shape and tolerate missing
    /// optional fields from a future/older peer.
    #[test]
    fn docker_list_containers_wire_shape() {
        assert_eq!(
            serde_json::to_value(DockerListContainersParams::default()).unwrap(),
            json!({})
        );
        assert_eq!(
            serde_json::to_value(DockerListContainersParams {
                runtime: Some(crate::config::ContainerRuntime::Podman),
            })
            .unwrap(),
            json!({ "runtime": "podman" })
        );
        let p: DockerListContainersParams = serde_json::from_value(json!({})).unwrap();
        assert_eq!(p.runtime, None);

        let r: DockerListContainersResult = serde_json::from_value(json!({
            "containers": [
                { "id": "abc", "name": "web", "image": "nginx", "state": "running",
                  "status": "Up 1 hour", "running": true },
                { "id": "def", "name": "old" }
            ]
        }))
        .unwrap();
        assert_eq!(r.containers.len(), 2);
        assert!(r.containers[0].running);
        assert_eq!(r.containers[1].image, "");
        assert!(!r.containers[1].running);
    }

    /// `host.addresses` (#6086): `{ "addresses": [{ "name", "addr" }] }`, and a
    /// reply without `addresses` reads as none.
    #[test]
    fn host_addresses_wire_shape() {
        assert_eq!(HOST_ADDRESSES, "host.addresses");
        let r = HostAddressesResult {
            addresses: vec![HostAddress {
                name: "eth0".into(),
                addr: "192.168.1.30".into(),
            }],
        };
        assert_eq!(
            serde_json::to_value(&r).unwrap(),
            json!({ "addresses": [{ "name": "eth0", "addr": "192.168.1.30" }] })
        );
        let empty: HostAddressesResult = serde_json::from_value(json!({})).unwrap();
        assert!(empty.addresses.is_empty());
    }

    /// `serial.list_ports` (#5069): the result is `{ "ports": [...] }` in the
    /// given order, and a reply without `ports` reads as no ports.
    #[test]
    fn serial_list_ports_wire_shape() {
        assert_eq!(SERIAL_LIST_PORTS, "serial.list_ports");
        let r = SerialListPortsResult {
            ports: vec!["COM3".to_string(), "COM10".to_string()],
            details: None,
        };
        assert_eq!(
            serde_json::to_value(&r).unwrap(),
            json!({ "ports": ["COM3", "COM10"] })
        );
        let back: SerialListPortsResult =
            serde_json::from_value(json!({ "ports": ["COM3", "COM10"] })).unwrap();
        assert_eq!(back, r);
        let empty: SerialListPortsResult = serde_json::from_value(json!({})).unwrap();
        assert!(empty.ports.is_empty());
        assert_eq!(empty.details, None);
    }

    /// `serial.list_ports` `details` (0.52.0, #6932): additive and optional. An
    /// older agent's reply has none; a newer one carries each offered port
    /// with its device, unknown members omitted.
    #[test]
    fn serial_list_ports_details_are_additive() {
        use crate::session::serial_port_info::SerialPortInfo;
        let r = SerialListPortsResult {
            ports: vec![
                "/dev/cu.usbserial-110".to_string(),
                "/dev/tty.usbserial-110".to_string(),
            ],
            details: Some(vec![SerialPortInfo {
                path: "/dev/cu.usbserial-110".to_string(),
                description: Some("CP2102 USB to UART Bridge Controller".to_string()),
                vendor_id: Some("10c4".to_string()),
                product_id: Some("ea60".to_string()),
                ..SerialPortInfo::default()
            }]),
        };
        let v = serde_json::to_value(&r).unwrap();
        assert_eq!(
            v["details"],
            json!([{
                "path": "/dev/cu.usbserial-110",
                "description": "CP2102 USB to UART Bridge Controller",
                "vendorId": "10c4",
                "productId": "ea60"
            }])
        );
        assert_eq!(
            serde_json::from_value::<SerialListPortsResult>(v).unwrap(),
            r
        );
        let old: SerialListPortsResult =
            serde_json::from_value(json!({ "ports": ["COM3"] })).unwrap();
        assert_eq!(old.details, None);
    }

    // ── (#3226): desktop-side DTOs keep the historical wire shape ──

    #[test]
    fn initialize_params_serialize_to_the_legacy_desktop_shape() {
        let params = InitializeParams {
            protocol_version: "0.3.0".to_string(),
            client: "termihub-desktop".to_string(),
            client_version: "1.2.3".to_string(),
            external_connection_files: vec!["/a.json".to_string()],
            agent_settings: AgentSettings {
                enable_monitoring: true,
                enable_file_browser: false,
                enable_docker: true,
                default_shell: None,
                starting_directory: "~".to_string(),
                log_level: "debug".to_string(),
                verbose_tracing: true,
                persistent_scrollback_buffer_size_mb: 4,
            },
            client_capabilities: ClientCapabilities {
                keyboard_interactive_prompts: true,
                fractional_latency: true,
            },
        };
        let expected = json!({
            "protocolVersion": "0.3.0",
            "client": "termihub-desktop",
            "clientVersion": "1.2.3",
            "externalConnectionFiles": ["/a.json"],
            "agentSettings": {
                "enableMonitoring": true,
                "enableFileBrowser": false,
                "enableDocker": true,
                "startingDirectory": "~",
                "logLevel": "debug",
                "verboseTracing": true,
                "persistentScrollbackBufferSizeMb": 4,
            },
            "clientCapabilities": {
                "keyboardInteractivePrompts": true,
                "fractionalLatency": true,
            },
        });
        let v = serde_json::to_value(&params).unwrap();
        assert_eq!(v, expected);
        assert_eq!(v.to_string(), expected.to_string());
        // And the agent reads it back unchanged.
        let back: InitializeParams = serde_json::from_value(v).unwrap();
        assert_eq!(back, params);
    }

    /// #9472: `Default` keeps every feature on, as an absent `agentSettings`
    /// (or an empty object) deserializes.
    #[test]
    fn agent_settings_default_matches_the_serde_defaults() {
        let from_empty: AgentSettings = serde_json::from_value(json!({})).unwrap();
        assert_eq!(AgentSettings::default(), from_empty);
        assert!(AgentSettings::default().enable_docker);
        let init: InitializeParams = serde_json::from_value(json!({
            "protocolVersion": "0.1.0", "client": "c", "clientVersion": "1"
        }))
        .unwrap();
        assert!(init.agent_settings.enable_docker);
    }

    #[test]
    fn agent_settings_serialize_a_set_default_shell() {
        let settings = AgentSettings {
            default_shell: Some("/bin/zsh".to_string()),
            ..AgentSettings::default()
        };
        let v = serde_json::to_value(&settings).unwrap();
        assert_eq!(v["defaultShell"], "/bin/zsh");
    }

    #[test]
    fn initialize_result_deserializes_with_a_custom_capabilities_type() {
        #[derive(Debug, Deserialize, PartialEq)]
        #[serde(rename_all = "camelCase")]
        struct PassThrough {
            connection_types: Vec<Value>,
        }
        let wire = json!({
            "protocol_version": "0.13.0",
            "agent_version": "1.4.2",
            "client_id": "c-1",
            "capabilities": { "connectionTypes": [{ "typeId": "local" }] },
            "update_auth_token_path": "/t",
        });
        let r: InitializeResult<PassThrough> = serde_json::from_value(wire).unwrap();
        assert_eq!(r.protocol_version, "0.13.0");
        assert_eq!(r.agent_version, "1.4.2");
        assert_eq!(r.client_id, "c-1");
        assert_eq!(r.capabilities.connection_types[0]["typeId"], "local");
        assert_eq!(r.update_auth_token_path.as_deref(), Some("/t"));
    }

    #[test]
    fn initialize_result_tolerates_an_older_agent() {
        let r: InitializeResult<serde::de::IgnoredAny> =
            serde_json::from_value(json!({ "capabilities": {} })).unwrap();
        assert_eq!(r.protocol_version, "unknown");
        assert_eq!(r.agent_version, "unknown");
        assert_eq!(r.client_id, "");
        assert_eq!(r.update_auth_token_path, None);
        // Capabilities stay mandatory.
        assert!(
            serde_json::from_value::<InitializeResult<serde::de::IgnoredAny>>(json!({
                "agent_version": "1.0.0",
            }))
            .is_err()
        );
    }

    #[test]
    fn empty_params_serialize_to_an_empty_object() {
        let v = serde_json::to_value(EmptyParams {}).unwrap();
        assert_eq!(v, json!({}));
        assert_eq!(v.to_string(), "{}");
    }

    #[test]
    fn get_buffer_result_reads_both_versions() {
        let old = json!({ "session_id": "s", "data": "aGk=" });
        let r: SessionGetBufferResult = serde_json::from_value(old.clone()).unwrap();
        assert_eq!((r.replay_id, r.end_position), (None, None));
        assert_eq!(serde_json::to_value(&r).unwrap(), old);
        let new = json!({ "session_id": "s", "data": "", "replay_id": 3, "end_position": 0 });
        let r: SessionGetBufferResult = serde_json::from_value(new.clone()).unwrap();
        assert_eq!((r.replay_id, r.end_position), (Some(3), Some(0)));
        assert_eq!(serde_json::to_value(&r).unwrap(), new);
    }

    #[test]
    fn notification_dtos_match_the_agent_wire_shapes() {
        // Shapes the agent builds by hand (crates/agent/src/transport.rs,
        // crates/agent/src/daemon/client.rs, crates/agent/src/session/agent_forward.rs).
        let output = json!({ "session_id": "s-1", "data": "aGk=" });
        let n: ConnectionOutputNotification = serde_json::from_value(output.clone()).unwrap();
        assert_eq!(n.session_id, "s-1");
        assert_eq!(n.replay_id, None, "an older agent sends none");
        assert_eq!(serde_json::to_value(&n).unwrap(), output);
        let replay = json!({ "session_id": "s-1", "data": "aGk=", "replay_id": 7 });
        let n: ConnectionOutputNotification = serde_json::from_value(replay.clone()).unwrap();
        assert_eq!(n.replay_id, Some(7));
        assert_eq!(serde_json::to_value(&n).unwrap(), replay);
        // A desktop from before 0.45.0 reads both without the new keys.
        #[derive(Deserialize)]
        struct Before45 {
            session_id: String,
            data: String,
        }
        let buffer =
            json!({ "session_id": "s-1", "data": "aGk=", "replay_id": 7, "end_position": 2 });
        for new in [replay, buffer] {
            let old: Before45 = serde_json::from_value(new).unwrap();
            assert_eq!(
                (old.session_id.as_str(), old.data.as_str()),
                ("s-1", "aGk=")
            );
        }

        let evicted = json!({ "session_id": "s-1", "reason": "takeover" });
        let n: ConnectionEvictedNotification = serde_json::from_value(evicted.clone()).unwrap();
        assert_eq!(n.reason, "takeover");
        assert_eq!(serde_json::to_value(&n).unwrap(), evicted);
        let n: ConnectionEvictedNotification =
            serde_json::from_value(json!({ "session_id": "s-2" })).unwrap();
        assert_eq!(n.session_id, "s-2");

        let files_only = json!({ "session_id": "s-1" });
        let n: ConnectionFilesOnlyNotification =
            serde_json::from_value(files_only.clone()).unwrap();
        assert_eq!(n.session_id, "s-1");
        assert_eq!(serde_json::to_value(&n).unwrap(), files_only);

        // #8761: the auto-login report rides in camelCase, as the desktop
        // event carries it, and never carries a password.
        let auto_login = json!({
            "session_id": "s-1",
            "failure": { "reason": "noPasswordPrompt", "timeoutSecs": 10, "lastOutput": "Passcode:" },
        });
        let n: ConnectionAutoLoginFailureNotification =
            serde_json::from_value(auto_login.clone()).unwrap();
        assert_eq!(n.session_id, "s-1");
        assert_eq!(n.failure.timeout_secs, 10);
        assert_eq!(serde_json::to_value(&n).unwrap(), auto_login);

        let reconnect = json!({
            "session_id": "s-1",
            "seq": 3,
            "state": "waiting",
            "attempt": 1,
            "delay_ms": 2000,
            "reason": "Serial port /dev/ttyUSB0 is not present."
        });
        let n: ConnectionReconnectNotification = serde_json::from_value(reconnect.clone()).unwrap();
        assert_eq!(n.seq, 3);
        assert_eq!(
            n.status,
            SessionReconnectStatus::Waiting {
                attempt: 1,
                delay_ms: 2000,
                reason: Some("Serial port /dev/ttyUSB0 is not present.".into()),
                waiting_for_device: None,
            }
        );
        assert_eq!(serde_json::to_value(&n).unwrap(), reconnect);
        // Waiting for an absent device (0.53.0, #7111): the port rides along.
        let device_wait = json!({
            "session_id": "s-1",
            "seq": 4,
            "state": "waiting",
            "attempt": 0,
            "delay_ms": 0,
            "reason": "Serial port /dev/ttyUSB0 is not present.",
            "waiting_for_device": "/dev/ttyUSB0"
        });
        let n: ConnectionReconnectNotification =
            serde_json::from_value(device_wait.clone()).unwrap();
        assert!(matches!(
            &n.status,
            SessionReconnectStatus::Waiting { waiting_for_device: Some(p), .. } if p == "/dev/ttyUSB0"
        ));
        assert_eq!(serde_json::to_value(&n).unwrap(), device_wait);
        let done = json!({ "session_id": "s-1", "seq": 4, "state": "reconnected" });
        let n: ConnectionReconnectNotification = serde_json::from_value(done.clone()).unwrap();
        assert_eq!(
            n.status,
            SessionReconnectStatus::Reconnected {
                serial_advisory: None
            }
        );
        assert_eq!(serde_json::to_value(&n).unwrap(), done);
        // #7497: the reopened port's ModemManager advisory rides along.
        let advised = json!({
            "session_id": "s-1", "seq": 4, "state": "reconnected",
            "serial_advisory": { "port": "/dev/ttyUSB0", "prober": "ModemManager" }
        });
        let n: ConnectionReconnectNotification = serde_json::from_value(advised.clone()).unwrap();
        assert!(matches!(
            &n.status,
            SessionReconnectStatus::Reconnected { serial_advisory: Some(a) } if a.port == "/dev/ttyUSB0"
        ));
        assert_eq!(serde_json::to_value(&n).unwrap(), advised);
        let gave_up = json!({ "session_id": "s-1", "seq": 5, "state": "gaveUp" });
        let n: ConnectionReconnectNotification = serde_json::from_value(gave_up).unwrap();
        assert_eq!(n.status, SessionReconnectStatus::GaveUp { reason: None });

        let open = json!({ "stream_id": "st-1" });
        let n: AgentForwardOpenParams = serde_json::from_value(open.clone()).unwrap();
        assert_eq!(serde_json::to_value(&n).unwrap(), open);
    }

    #[test]
    fn monitoring_data_round_trips_its_flat_shape() {
        let wire = json!({
            "host": "self",
            "hostname": "myhost",
            "uptimeSeconds": 1234.5,
            "loadAverage": [0.1, 0.2, 0.3],
            "cpuUsagePercent": 50.0,
            "memoryTotalKb": 8000000,
            "memoryAvailableKb": 4000000,
            "memoryUsedPercent": 50.0,
            "diskTotalKb": 100000000,
            "diskUsedKb": 50000000,
            "diskUsedPercent": 50.0,
            "osInfo": "Linux 6.1",
        });
        let d: MonitoringData = serde_json::from_value(wire).unwrap();
        assert_eq!(d.host, "self");
        assert_eq!(d.stats.hostname, "myhost");
        let v = serde_json::to_value(&d).unwrap();
        assert_eq!(v["host"], "self");
        assert_eq!(v["hostname"], "myhost");
    }
    #[test]
    fn hot_path_into_params_matches_the_derived_serialization() {
        for (sid, data) in [("s-1", "aGk="), ("", ""), ("sess \"q\" é", "AAAA/+==")] {
            for replay_id in [None, Some(u64::MAX)] {
                let n = ConnectionOutputNotification {
                    session_id: sid.to_owned(),
                    data: data.to_owned(),
                    replay_id,
                };
                let derived = serde_json::to_string(&serde_json::to_value(&n).unwrap()).unwrap();
                assert_eq!(n.into_params().to_string(), derived);
            }

            let f = AgentForwardDataParams {
                stream_id: sid.to_owned(),
                data: data.to_owned(),
            };
            let derived = serde_json::to_string(&serde_json::to_value(&f).unwrap()).unwrap();
            assert_eq!(f.into_params().to_string(), derived);
        }
    }

    #[test]
    fn exit_and_error_notifications_match_the_agent_wire_shapes() {
        assert_eq!(CONNECTION_ERROR, "connection.error");
        let exit = ConnectionExitNotification {
            session_id: "s-1".to_owned(),
            exit_code: Some(3),
            end_cause: None,
            exit_status: None,
        };
        assert_eq!(
            serde_json::to_value(&exit).unwrap(),
            json!({ "session_id": "s-1", "exit_code": 3 })
        );
        let exit = ConnectionExitNotification {
            session_id: "s-1".to_owned(),
            exit_code: None,
            end_cause: None,
            exit_status: None,
        };
        assert_eq!(
            serde_json::to_value(&exit).unwrap(),
            json!({ "session_id": "s-1", "exit_code": null })
        );
        let err = ConnectionErrorNotification {
            session_id: "s-1".to_owned(),
            message: "boom".to_owned(),
        };
        assert_eq!(
            serde_json::to_value(&err).unwrap(),
            json!({ "session_id": "s-1", "message": "boom" })
        );
    }

    #[test]
    fn exit_notification_carries_the_end_cause() {
        let exit = ConnectionExitNotification {
            session_id: "s-1".to_owned(),
            exit_code: Some(0),
            end_cause: Some(SessionEndCause::RemoteClosed),
            exit_status: None,
        };
        let wire = serde_json::to_value(&exit).unwrap();
        assert_eq!(
            wire,
            json!({ "session_id": "s-1", "exit_code": 0, "end_cause": "remote_closed" })
        );
        let back: ConnectionExitNotification = serde_json::from_value(wire).unwrap();
        assert_eq!(back, exit);
        for (cause, name) in [
            (SessionEndCause::IoError, "io_error"),
            (SessionEndCause::Timeout, "timeout"),
        ] {
            let n: ConnectionExitNotification = serde_json::from_value(
                json!({ "session_id": "s", "exit_code": null, "end_cause": name }),
            )
            .unwrap();
            assert_eq!(n.end_cause, Some(cause));
        }
    }

    #[test]
    fn exit_notification_from_an_older_agent_has_no_end_cause() {
        // A pre-0.38.0 agent sends no `end_cause` at all (#5732).
        let n: ConnectionExitNotification =
            serde_json::from_value(json!({ "session_id": "s-1", "exit_code": 0 })).unwrap();
        assert_eq!(n.end_cause, None);
        assert_eq!(n.exit_code, Some(0));
        let n: ConnectionExitNotification = serde_json::from_value(
            json!({ "session_id": "s-1", "exit_code": null, "end_cause": null }),
        )
        .unwrap();
        assert_eq!(n.end_cause, None);
    }

    #[test]
    fn exit_notification_carries_the_real_exit_status() {
        // 0.39.0+ (#5742): the process's real status, next to the legacy code.
        let exit = ConnectionExitNotification {
            session_id: "s-1".to_owned(),
            exit_code: Some(2),
            end_cause: None,
            exit_status: Some(2),
        };
        let wire = serde_json::to_value(&exit).unwrap();
        assert_eq!(
            wire,
            json!({ "session_id": "s-1", "exit_code": 2, "exit_status": 2 })
        );
        let back: ConnectionExitNotification = serde_json::from_value(wire).unwrap();
        assert_eq!(back, exit);
    }

    #[test]
    fn exit_notification_from_an_older_agent_has_no_exit_status() {
        // A pre-0.39.0 agent sends `exit_code: 0` for every end and no status.
        let n: ConnectionExitNotification =
            serde_json::from_value(json!({ "session_id": "s-1", "exit_code": 0 })).unwrap();
        assert_eq!(n.exit_status, None);
        let n: ConnectionExitNotification = serde_json::from_value(
            json!({ "session_id": "s-1", "exit_code": 0, "exit_status": null }),
        )
        .unwrap();
        assert_eq!(n.exit_status, None);
    }

    #[test]
    fn exit_notification_carries_device_gone() {
        // 0.40.0+ (#5783): a serial port that is gone for good.
        let exit = ConnectionExitNotification {
            session_id: "s-1".to_owned(),
            exit_code: Some(0),
            end_cause: Some(SessionEndCause::DeviceGone),
            exit_status: None,
        };
        let wire = serde_json::to_value(&exit).unwrap();
        assert_eq!(
            wire,
            json!({ "session_id": "s-1", "exit_code": 0, "end_cause": "device_gone" })
        );
        let back: ConnectionExitNotification = serde_json::from_value(wire).unwrap();
        assert_eq!(back, exit);
    }

    #[test]
    fn exit_notification_with_an_unknown_end_cause_still_parses() {
        // A newer agent's cause this build does not know reads as absent.
        for cause in [json!("power_failure"), json!(7), json!({ "kind": "x" })] {
            let n: ConnectionExitNotification = serde_json::from_value(
                json!({ "session_id": "s-1", "exit_code": null, "end_cause": cause }),
            )
            .unwrap();
            assert_eq!(n.session_id, "s-1");
            assert_eq!(n.end_cause, None);
        }
    }
}
