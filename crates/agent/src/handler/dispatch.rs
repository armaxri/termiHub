//! JSON-RPC method handler using jsonrpsee's [`RpcModule`].
//!
//! [`AgentHandler`] registers all protocol methods into a [`RpcModule`] and
//! exposes a single [`AgentHandler::call_raw`] entry point used by the
//! NDJSON transport loop. Shared mutable state lives in
//! `Arc<Mutex<HandlerState>>`; the shutdown signal is conveyed through
//! `Arc<AtomicBool>` so the transport can stop after `agent.shutdown`.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use termihub_core::util::quote_name::quote_name;

use base64::Engine;
use jsonrpsee::core::server::RpcModule;
use jsonrpsee::types::ErrorObjectOwned;
use semver::Version as SemverVersion;
use serde_json::{json, Value};
use tokio::sync::Mutex;
use tracing::{debug, info, warn, Instrument};

use termihub_core::network::progress::PROGRESS_EVENT_KIND;
use termihub_core::tool::{CollectingHost, ToolRegistry};
use termihub_core::util::no_window::no_window_command;
use tokio_util::sync::CancellationToken;

use crate::client_registry::ConnectionRegistry;
use crate::files::FileError;
use crate::io::log_redaction::{request_for_log, response_for_log};
use crate::io::transport::NotificationSender;
use crate::io::update_auth::{carries_update_auth_token, UpdateAuth};
use crate::ki_prompt::{is_secret_bearing_request, KiBinding, KiPromptHub};
use crate::monitoring::MonitoringManagerApi;
use crate::network::streaming::{
    round_events_for_legacy_client, RunLimits, StartError, ToolRunManager,
};
use crate::protocol::errors;
use crate::protocol::methods::{
    AgentCancelDeferredUpdateParams, AgentCancelDeferredUpdateResult, AgentForwardAckParams,
    AgentForwardCloseParams, AgentForwardConnectParams, AgentForwardConnectResult,
    AgentForwardDataParams, AgentRequestDeferredUpdateParams, AgentRequestDeferredUpdateResult,
    AgentRequestUpdateParams, AgentRequestUpdateResult, AgentSettings, AgentSettingsUpdateParams,
    AgentShutdownParams, AgentShutdownResult, Capabilities, ConnectionCreateParams,
    ConnectionDeleteParams, ConnectionInfo, ConnectionListResult, ConnectionTypesResult,
    ConnectionUpdateParams, CrashReportSummary, CrashReportsListResult, CrashReportsReadParams,
    CrashReportsReadResult, EmbeddedServerActivityParams, EmbeddedServerActivityResult,
    EmbeddedServerClearActivityParams, EmbeddedServerClearActivityResult, FilesCopyParams,
    FilesCreateSymlinkParams, FilesDeleteParams, FilesListParams, FilesListResult,
    FilesMkdirParams, FilesReadParams, FilesReadResult, FilesRealpathParams, FilesRealpathResult,
    FilesRenameParams, FilesSetOwnerParams, FilesSetPermissionsParams, FilesStatParams,
    FilesWriteParams, FolderCreateParams, FolderDeleteParams, FolderUpdateParams,
    HealthCheckResult, HostSessionEntry, HostSessionListResult, InitializeParams, InitializeResult,
    MonitoringSubscribeParams, MonitoringUnsubscribeParams, ProcessKillParams, ProcessesListParams,
    ProcessesListResult, ServicePauseParams, ServicePauseResult, ServiceResumeParams,
    ServiceResumeResult, ServiceStartParams, ServiceStartResult, ServiceStatusParams,
    ServiceStatusResult, ServiceStopParams, ServiceStopResult, SessionAttachParams,
    SessionCloseParams, SessionCreateParams, SessionCreateResult, SessionDetachParams,
    SessionGetBufferParams, SessionGetBufferResult, SessionInputParams, SessionListEntry,
    SessionListResult, SessionOutputFlowParams, SessionResizeParams, ToolCancelParams,
    ToolCancelResult, ToolStartParams, ToolStartResult, TunnelForwardSpec, TunnelStartParams,
    TunnelStartResult, TunnelStatusParams, TunnelStatusResult, TunnelStopParams, TunnelStopResult,
    UpdateAuthToken, UpdatePendingNotification, AGENT_UPDATE_PENDING,
};
use termihub_core::protocol::methods::{DockerListContainersParams, DockerListContainersResult};
use termihub_core::protocol::methods::{KbdInteractiveRespondParams, KbdInteractiveRespondResult};
// Shared method-name constants; referenced as `pm::CONNECTION_CREATE`
// in the `register_async_method` calls so agent and desktop cannot drift.
use crate::protocol::methods as pm;
use crate::registry_daemon::client::RegistryClient;
use crate::registry_daemon::protocol::{BroadcastEnvelope, ClientRecord};
use crate::service::AgentServiceRegistry;
use crate::session::agent_forward::ClientForwardStreams;
use crate::session::definitions::{Connection, ConnectionStoreApi, Folder};
use crate::session::manager::{
    DeferredUpdateError, DeferredUpdateOutcome, SessionCreateError, SessionManagerApi,
    SessionProcessError, MAX_SESSIONS,
};
use crate::store_version::NewerVersionError;
use crate::tunnel::AgentTunnelRegistry;
use crate::update::{
    check_pin_matches_desktop, coordinate_update, CoordinationOutcome, ACK_TIMEOUT,
};
use termihub_core::files::paste_guard::real_path;
use termihub_core::files::{
    check_whole_file_read, check_whole_file_write, FileBrowser, LocalFileBrowser,
};
use termihub_core::monitoring::{
    LocalProcessManager, MonitoringProvider, ProcessError, ProcessManager,
};

/// The agent's protocol version.
///
/// Bumped to 0.2.0 for the connection.* protocol migration (#360).
/// Bumped to 0.3.0 for the additive `agent.list_connections` RPC and the
/// `client_id` field in the `initialize` result (#1349).
/// Bumped to 0.4.0 for the additive `agent.request_update` RPC and the
/// `agent.update_pending` notification (#1351).
/// Bumped to 0.5.0 for the additive `agent.forward.*` ssh-agent relay methods
/// and notifications (#1727).
/// Bumped to 0.6.0 for the additive `tunnel.*` agent-hosted forwarding methods
/// (#2185).
/// Bumped to 0.7.0 for the additive `service.start/stop/status` agent-hosted
/// embedded-server methods (#2192).
/// Bumped to 0.8.0 for the additive `service.pause/resume` methods that let an
/// agent-hosted monitor pause in place instead of stop-and-relist (#2607).
/// Bumped to 0.9.0 for the additive streaming `tool.start` / `tool.cancel`
/// methods, the `tool.event` / `tool.done` notifications and the
/// `toolStreaming` capability (#3353).
/// Bumped to 0.10.0 for the additive SSH keyboard-interactive prompt relay: the
/// `clientCapabilities` initialize param, the `keyboardInteractivePrompts`
/// capability, the `ssh.keyboard_interactive.prompt` / `.closed` notifications
/// and the `ssh.keyboard_interactive.respond` method (#3375).
/// Bumped to 0.11.0 for the additive `embedded_server.activity` /
/// `embedded_server.clear_activity` methods and the `embeddedServerActivity`
/// capability (#3453).
/// Bumped to 0.12.0 for the **removal** of the dedicated `network.*` methods
/// (#3731): every network tool now runs through `tool.*`. Pre-1.0, a minor bump
/// may remove methods (as 0.2.0 did); the desktop gates network tools on the
/// `toolStreaming` capability (0.9.0+), so an older agent gets a clear
/// "update the agent" message rather than a missing-method failure.
/// Bumped to 0.13.0 because the update RPCs now **require** the per-instance
/// `authToken` and honour a matched-downgrade `pinnedVersion`,
/// and `initialize` advertises `update_auth_token_path` (#3213). An
/// older desktop that does not send the token can no longer update this agent.
/// Bumped to 0.14.0 for the additive `docker.list_containers` method (#3424):
/// the desktop's container picker for agent-hosted Docker connections. An older
/// agent answers "method not found" and the desktop keeps the typed name/ID.
/// Bumped to 0.15.0 for the additive, optional `composeProject` /
/// `composeService` fields of `docker.list_containers` entries (#3425): the
/// picker groups by Compose project. An older agent omits them and still parses.
/// Bumped to 0.16.0 for the additive optional `correlation_id` member of
/// `connection.create` params (#3085): the agent logs the session under
/// the desktop's id. An older agent ignores it; an older desktop omits it.
/// Bumped to 0.17.0 for the additive `agent.forward.connect` request (#3241):
/// a desktop-initiated TCP stream over the `agent.forward.*` relay, carrying a
/// VNC/RDP connection routed through the agent. An older agent answers "method
/// not found" and the desktop reports that the agent must be updated.
/// Bumped to 0.18.0 for the additive, optional `data.connect_failure` of a
/// `connection.create` error (#3751): the typed connect-failure kind of an
/// agent-hosted session, so the desktop shows the matching hint. An older agent
/// omits it (generic error); an older desktop ignores it.
/// Bumped to 0.19.0 for the `auth_failed` value of that `data.connect_failure`
/// (#3089): an agent-hosted session whose server rejected the credentials, so
/// the desktop stops and offers credential re-entry instead of retrying. An
/// older desktop does not know the value and ignores it (generic error).
/// Bumped to 0.20.0 for the additive `capabilities.sessionProcesses` flag
/// (#3210): `connection.processes.*` now serve agent-hosted SSH, Docker and WSL
/// sessions. An older agent omits the flag and the desktop tells the user to
/// update it; an older desktop ignores the flag.
/// Bumped to 0.21.0 for the additive `capabilities.sessionMonitoring` flag
/// (#3871): `connection.monitoring.subscribe` now accepts an agent-hosted SSH,
/// Docker or WSL session id and streams that session backend's own monitoring
/// provider. An older agent omits the flag and the desktop tells the user to
/// update it; an older desktop ignores the flag.
/// Bumped to 0.22.0 for the additive `capabilities.sessionFiles` flag (#3242):
/// `connection.files.*` now accept an agent-hosted SSH, Docker, FTP or WSL
/// session id and browse inside that session through its own backend. An
/// older agent omits the flag and the desktop tells the user to update it; an
/// older desktop ignores the flag.
/// Bumped to 0.23.0 for the additive `unattended` member of
/// `connection.create` and the matching `capabilities.unattendedConnect` flag
/// (#3877): an unattended create never relays a prompt and refuses with a typed
/// `connect_failure` kind instead. The desktop sends the member only to an agent
/// that advertises the flag; an older desktop never sends it.
/// Bumped to 0.24.0 for the camelCase `initialize` result envelope (#3051):
/// `protocolVersion`, `agentVersion`, `clientId`, `updateAuthTokenPath`. A client
/// that negotiates an older version still gets the legacy snake_case keys, and
/// the desktop reads both.
/// Bumped to 0.25.0 for the additive `connection.filesOnly` notification
/// (#4081): an agent-hosted SSH session whose host refused the shell but serves
/// SFTP stays up for files. An older desktop ignores it; an older agent never
/// sends it, and its session ends as before.
/// Bumped to 0.26.0 for the additive `connection.files.read_range` /
/// `connection.files.write_range` methods and the matching
/// `capabilities.fileRanges` flag (#3587): offset-addressed slices for queued,
/// resumable transfers. The desktop calls them only on an agent that
/// advertises the flag; an older desktop ignores it.
/// Bumped to 0.27.0 for the additive `connection.output_flow` method and the
/// matching `capabilities.outputFlow` flag (#4416): the desktop pauses an
/// agent-hosted session's output when its terminal falls behind, and the agent
/// stops reading that session's output so the program is backpressured. The
/// desktop sends it only to an agent that advertises the flag; an older
/// desktop never sends it.
/// Bumped to 0.28.0 for the additive `agent.forward.ack` method, the optional
/// `window` of `agent.forward.connect` and the matching
/// `capabilities.forwardFlow` flag (#4284): a desktop port forward (VNC/RDP)
/// is credit-windowed in both directions. An older desktop requests no window
/// and keeps an unbounded stream.
/// Bumped to 0.29.0 for the additive `capabilities.hostFileAttributeOps`
/// field (#4601): which of chmod / chown / symlink the agent host's own file
/// system performs, so the desktop hides those actions on a Windows agent
/// host's local sessions. An older desktop ignores it; for an older agent the
/// desktop keeps its session-type answer.
/// Bumped to 0.30.0 for the additive `create_new` flag on
/// `connection.files.write_range`, its `capabilities.fileCreateNew` flag and
/// the `-32030` file-already-exists error (#4433): an exclusive create on the
/// agent host's own file system, so a remote-desktop upload claims its name
/// without ever truncating a file it did not create. An older desktop never
/// sends the flag; an older agent does not advertise it and is never sent it.
/// Bumped to 0.31.0 for the additive `clientCapabilities.fractionalLatency`
/// initialize flag (#4542): streamed network tool results carry fractional
/// `latencyMs` (`0.42`) to a desktop that advertises it, and whole milliseconds
/// to one that does not (an older desktop parses the field as an integer). An
/// older agent always sends whole milliseconds, which the desktop still reads.
/// Bumped to 0.32.0 for the additive `agent.logs.list` / `agent.logs.read`
/// methods (#4519): a connected desktop pulls the agent's own per-process log
/// files, redacted and size-capped, into its Export Diagnostics bundle. An
/// older agent answers "method not found", which the desktop reports as
/// "this agent cannot share its logs".
/// Bumped to 0.33.0 for the additive `icon_color` / `icon_emoji` on
/// `connections.create` / `connections.update` and the definitions the agent
/// reports, with the matching `capabilities.definitionIconStyle` flag (#5021).
/// An older agent ignores the unknown keys, so the desktop shows the controls
/// only to an agent that advertises the flag; an older desktop never sends them.
/// Bumped to 0.34.0 for the additive `serial.list_ports` method and the
/// matching `capabilities.serialPortRescan` flag (#5069): the desktop polls
/// the host's serial ports while an agent-hosted serial connection's Port field
/// is visible. It calls the method only on an agent that advertises the flag
/// and keeps the `availableSerialPorts` snapshot for an older one.
/// Bumped to 0.35.0 for the additive `refused` / `unreachable` / `dns` values
/// of a failed `connection.create`'s `data.connect_failure` (#5183); a desktop
/// ignores a value it does not recognize.
/// Bumped to 0.36.0 for the additive `connection.files.realpath` method
/// (#5333): the desktop resolves both paths of a same-session paste on the
/// agent host, so a symlink alias cannot empty the source or delete its own
/// copy. An older agent answers "method not found", and the desktop keeps its
/// lexical check.
/// Bumped to 0.37.0 for the additive `connection.reconnect` notification
/// (#5396): an agent-hosted serial session reopens its port in place after the
/// USB adapter drops and reports each step. An older desktop ignores it.
/// Bumped to 0.38.0 for the additive, optional `end_cause` of
/// `connection.exit` (#5732): why an agent-hosted session's link ended on its
/// own, so a server-closed telnet/SSH session reads "closed by server". An
/// older desktop ignores the field.
/// Bumped to 0.39.0 for the additive, optional `exit_status` of
/// `connection.exit` (#5742): the real exit status of a session's process, so
/// a shell the user exited on the agent ends its tab instead of reconnecting.
/// An older desktop ignores the field.
/// Bumped to 0.40.0 for the additive `device_gone` value of `connection.exit`'s
/// `end_cause` (#5783), and a Docker session's real `exit_status`: a serial
/// port that is gone for good, or a stopped container, ends its tab instead of
/// leaving it open. An older desktop reads the unknown cause as absent.
/// Bumped to 0.41.0 for the additive `connection.files.truncate` method and
/// its `capabilities.fileTruncate` flag (#5736): a resumed agent-hosted upload
/// trims its crashed partial back to the last checkpoint instead of
/// restarting from zero. An older agent is never asked; its uploads restart.
/// Bumped to 0.42.0 for the additive, optional `description` on `connections.create` /
/// `connections.update` and the definitions the agent reports, with the
/// matching `capabilities.connectionDescription` flag (#5769). An older agent
/// ignores the unknown key, so the desktop shows the Description field only to
/// an agent that advertises the flag; an older desktop never sends it.
/// Bumped to 0.43.0 for the additive, optional `last_used_at` the agent stamps
/// on a saved definition on each successful `connection.create` naming it and
/// reports in the definitions it returns (#5940). No request changes and no
/// capability: an older desktop ignores the key, an older agent never sends it.
/// Bumped to 0.44.0 for the additive `connection.sshAlgorithms` method
/// (#5896): the cipher, MAC, key exchange and host-key algorithm an
/// agent-hosted SSH session negotiated, for the desktop's security popover.
/// An older agent answers method-not-found and the popover says only
/// "Encrypted (SSH)"; an older desktop never asks.
/// Bumped to 0.45.0 for the additive, optional `replay_id` of
/// `connection.output` (#5990), on the first chunk of the buffer an attach sends
/// again, and the `replay_id` / `end_position` of the `session.getBuffer`
/// result, where the buffer ends in what was sent since. An older desktop
/// ignores the keys; from an older agent the desktop may keep a re-sent buffer
/// twice in a repaint and repaints only what it received.
/// Bumped to 0.46.0 for the additive `host.addresses` method and its
/// `capabilities.hostAddresses` flag (#6086): the file server editor offers
/// the agent host's addresses to choose from. An older agent is never asked;
/// its address is typed.
/// Bumped to 0.47.0 for the additive, optional `data.file_failure` of a
/// `connection.files.*` error (#6611): the failure's cause as a
/// `FileErrorKind` slug (`disk_full`, `is_directory`, `too_large`, `timeout`,
/// …), so the file browser names it as it does for a direct session. The
/// error code and message are unchanged: an older desktop ignores the data,
/// an older agent sends none and the desktop types the failure by its code.
/// Bumped to 0.50.0 (after 0.48.0, #6779, and 0.49.0, #6780) for the
/// additive, optional `errorCode` of `tool.done` and
/// `data.tool_failure` of a failed `tool.run` (#6846): a network tool
/// failure's machine slug (`dns`, `timeout`, `unreachable`,
/// `permission_denied`, …). An older desktop ignores both; from an older
/// agent the desktop types the failure by its text.
/// Bumped to 0.51.0 for the additive `setBaudRate` action of
/// `connection.serialLine` and the optional `state.baudRate` of
/// `connection.serialLineState` (#6931): the desktop switches an
/// agent-hosted serial port's rate while it stays open. An older desktop
/// ignores the key; an older agent never sends it, so no switch is offered.
/// Bumped to 0.52.0 for the additive, optional `details` of
/// `serial.list_ports` (#6932): the offered ports with the device behind
/// each (name, maker, USB ids), macOS `tty.*` twins and Bluetooth / debug
/// consoles left out. An older desktop ignores it; from an older agent the
/// desktop shows the bare `ports`.
/// Bumped to 0.53.0 for the optional `waiting_for_device` of a
/// `connection.reconnect` `waiting` step (#7111): an agent-hosted serial
/// session whose device is unplugged waits for it without using up attempts,
/// checks every second and reopens it at once when it is back. An older
/// desktop ignores the field and shows the step as a plain wait.
/// Bumped to 0.54.0 (after 0.53.0, #7111) for the additive
/// `agent.cancel_deferred_update` method (#7126): the desktop cancels the
/// wait for an update that applies when the last session closes. An older
/// desktop never calls it; an older agent answers "method not found" and the
/// desktop says the update cannot be cancelled there.
/// Bumped to 0.55.0 for a behaviour change with no new message (#7301,
/// #7300): `connection.output` of a session the in-flight request does not
/// concern is written while that request waits, instead of after its
/// response, and a session whose daemon is lost ends with a
/// `connection.exit` (`io_error`). Per session the order is unchanged, so a
/// desktop of any version reads either order.
/// Bumped to 0.56.0 for a behaviour change with no new message (#7343,
/// #7344): independent requests run side by side, so responses are written
/// in completion order, and every notification no request in flight
/// concerns is written while requests wait — forward data, monitoring data,
/// tool events and a session's exit, not only its output. Requests that
/// name one session, forward stream, monitored host or tool run stay in
/// order, and so do each resource's notifications. A desktop of any version
/// matches responses by id.
/// Bumped to 0.57.0 for the additive `replace` / `plan` params of
/// `connection.files.rename` and the matching `capabilities.fileReplace`
/// flag (#7361): an upload writes a hidden partial and the agent moves it
/// over the destination in one step, so a stopped upload never leaves the
/// file half written. An older desktop never sends them; an older agent is
/// never sent them and its uploads write in place.
/// Bumped to 0.58.0 for a behaviour change with no new message (#7365):
/// requests that name no session, forward stream, monitored host or tool
/// run no longer share one lane. Each waits only for the earlier requests
/// that work on the same thing — one connection's files or processes, one
/// tunnel, one service instance, the saved connections — and read-only
/// listings run beside anything. No request passes an earlier one of its
/// own lane, and responses were already matched by id. The same version
/// forwards the `replace` / `plan` of `connection.files.rename` to session
/// daemons (#7370), so an SSH session the agent hosts stages uploads; the
/// request is 0.57.0's.
/// Bumped to 0.59.0 for the additive `request.cancel` and the matching
/// `capabilities.requestCancel` flag (#7397): the desktop cancels a
/// `connection.create` in flight — one waiting for a one-time code, say — and
/// the agent tears the half-made connection down and answers the create with
/// `REQUEST_CANCELLED`. `agent.shutdown`, and the desktop going away, cancel
/// every connect in flight instead of waiting for it. An older desktop never
/// sends the request; an older agent is never sent it.
/// Bumped to 0.60.0 for the additive `createId` of
/// `ssh.keyboard_interactive.prompt` (#7409): a round that a
/// `connection.create`'s connect asks names that create by its JSON-RPC id, so
/// with creates running side by side the desktop shows it on the tab that
/// asked. An older desktop ignores the member; with an older agent the desktop
/// keeps attributing a round to its earliest create in flight.
/// Bumped to 0.61.0 for a behaviour change (#7429): a slow `service.start`
/// no longer holds up requests for other service instances, a
/// `service.status` of an instance still starting reports `starting`, and a
/// `service.stop` cancels a start of its instance in flight instead of
/// waiting for it; the start answers `REQUEST_CANCELLED`. No new message.
/// Bumped to 0.62.0 for the additive `serial_advisory` (#7497) of a serial
/// `connection.create` result and of the `reconnected` step of
/// `connection.reconnect`: ModemManager runs on the agent host and may take
/// the port's first bytes. An older desktop ignores the member; an older agent
/// never sends it, so the desktop shows no note.
/// Bumped to 0.63.0 for the `sshRawPaths` capability (#7946): the
/// `connection.files.*` methods of an agent-hosted SSH session take a raw
/// address (a path that is not valid UTF-8, by its bytes) and send its bytes
/// to the server. An older agent does not advertise it, and the desktop never
/// copies such a name onto its SSH sessions.
/// Bumped to 0.64.0 for the additive `connection.autoLoginFailure`
/// notification (#8761): an agent-hosted telnet session whose auto-login was
/// rejected or timed out says so, and the desktop shows the same strip as for
/// a direct session. An older desktop ignores it; an older agent never sends
/// it, and the tab shows no strip.
/// Bumped to 0.65.0 for the additive `data.free_port` (#9051) of a
/// `service.start` or `tunnel.start` error whose listen port is taken on the
/// agent host: a port free there, which the desktop offers instead. An older
/// desktop ignores it; an older agent never sends it, and the desktop offers
/// only to change the port.
/// Bumped to 0.66.0 for the additive `sort_by` / `filter` params and the
/// `ranked_by` result field of `connection.processes.list` (#9208): the host
/// ranks by memory or CPU before the cap and filters by name, user or pid. An
/// older agent ignores the params and sends no `ranked_by`, so the desktop
/// filters that CPU top-N itself and says it is ranked by CPU.
/// Bumped to 0.67.0 for the additive `connection.telnetCommand` and the
/// matching `capabilities.telnetCommands` flag (#9568, #9570): an
/// agent-hosted telnet tab sends a telnet break (`IAC BRK`) or an Are You
/// There (`IAC AYT`) to its server. An older desktop never calls it; an older
/// agent does not advertise it, and the desktop offers neither on its telnet
/// tabs.
/// Bumped to 0.68.0 for the additive, optional `upToSeq` param of
/// `embedded_server.clear_activity` (#9830): clear only the requests shown when
/// Clear was pressed, so one logged during the Undo window stays. An older
/// agent ignores it and clears the whole log.
/// Bumped to 0.69.0 for the additive `data.cause` (#10161) of a
/// `service.start` or `tunnel.start` error whose listener could not open on
/// the agent host: `portInUse`, `portPrivileged` (a port below 1024, with an
/// unprivileged `data.free_port`) or `addressGone`. An older desktop ignores
/// it; an older agent never sends it, and the desktop shows its words.
const AGENT_PROTOCOL_VERSION: &str = "0.69.0";

/// The chmod / chown / symlink operations the agent host's own file system
/// performs (#4601) — exactly what [`LocalFileBrowser`] answers, which backs
/// both agent-hosted local sessions and the host-level `connection.files.*`
/// service.
fn host_file_attribute_ops() -> termihub_core::files::FileAttributeOps {
    LocalFileBrowser::new().attribute_ops()
}

/// Maximum response body size for jsonrpsee method calls: 32 MiB.
///
/// Large enough to accommodate base64-encoded file reads while still
/// providing a safety bound against runaway allocations.
const MAX_RESPONSE_BODY_SIZE: usize = 32 * 1024 * 1024;

// ── Shared handler state ───────────────────────────────────────────

/// Shared mutable state for all registered RPC method handlers.
struct HandlerState {
    session_manager: Arc<dyn SessionManagerApi>,
    connection_store: Arc<dyn ConnectionStoreApi>,
    monitoring_manager: Arc<dyn MonitoringManagerApi>,
    initialized: bool,
    start_time: Instant,
    agent_settings: AgentSettings,
    /// Registry of clients connected to this agent process. Shared with
    /// [`AgentHandler::client_registry`]; populated on `initialize`, cleared on
    /// disconnect via [`AgentHandler::deregister_client`]. Additive to the
    /// existing single-client `agent_settings` behavior.
    client_registry: Arc<ConnectionRegistry>,
    /// Agent-assigned id for this connection's client, generated once in
    /// [`AgentHandler::new`] so `initialize` and disconnect agree on the key.
    client_id: String,
    /// This worker's handle to the host-wide registry daemon, when the
    /// transport loop wired one up. See [`AgentHandler::registry_client`].
    registry_client: Arc<OnceLock<Arc<RegistryClient>>>,
    /// Shared with [`AgentHandler::shutdown_flag`] so the transport loop can
    /// detect shutdown without re-locking the mutex after every request.
    shutdown_flag: Arc<AtomicBool>,
    /// Registry of one-shot / streaming tools this agent can host (#2148).
    /// Populated with the built-in network diagnostics; the `tool.*` methods
    /// dispatch through it — the agent's only network-tool entry point (the
    /// dedicated `network.*` methods were retired in protocol 0.12.0, #3731).
    tool_registry: Arc<ToolRegistry>,
    /// Registry of long-lived services this agent can host (#2148), plus the live
    /// instances currently hosted. Populated with the embedded HTTP/FTP/TFTP
    /// server factories (#2192); the `service.*` methods start/stop/status
    /// instances through it, and `agent.shutdown` tears them all down.
    service_registry: Arc<AgentServiceRegistry>,
    /// Whether this connection is counted as attached in `service_registry`
    /// (#3910). Shared with [`AgentHandler::services_attached`] so `initialize`
    /// attaches once and disconnect detaches only what it attached.
    services_attached: Arc<AtomicBool>,
    /// Tunnels currently forwarding on this agent, keyed by tunnel id (S3,
    /// #2185). Populated by `tunnel.start`, drained by `tunnel.stop` /
    /// `agent.shutdown`; `tunnel.status` reads live stats from it.
    tunnel_registry: Arc<AgentTunnelRegistry>,
    /// Streaming tool runs of this connection (`tool.start` / `tool.cancel`,
    /// #3353). Shared with [`AgentHandler::tool_runs`] so disconnect cancels them.
    tool_runs: Arc<ToolRunManager>,
    /// This connection's keyboard-interactive prompt relay binding (#3375).
    /// Shared with [`AgentHandler::ki_binding`] so disconnect detaches it.
    ki_binding: Arc<KiBinding>,
    /// Desktop port-forward streams this connection opened
    /// (`agent.forward.connect`, #3241). Shared with
    /// [`AgentHandler::forward_streams`] so disconnect closes them.
    forward_streams: Arc<ClientForwardStreams>,
    /// Crash-report directory override (#3574). Empty in production, where the
    /// agent's own `<config>/logs/crash-reports` is used; tests point it at a
    /// temp dir via [`AgentHandler::with_crash_dir`].
    crash_dir: Arc<OnceLock<PathBuf>>,
    /// Log directory override (#4519). Empty in production, where the agent's
    /// own `<config>/logs` is used; tests point it at a temp dir via
    /// [`AgentHandler::with_log_dir`].
    log_dir: Arc<OnceLock<PathBuf>>,
    /// This agent instance's update auth token (#3213), wired by the
    /// transport via [`AgentHandler::with_update_auth`]. Empty ⇒ every update
    /// RPC is refused (fail closed).
    update_auth: Arc<OnceLock<UpdateAuth>>,
}

// ── AgentHandler ───────────────────────────────────────────────────

/// JSON-RPC handler backed by jsonrpsee's [`RpcModule`].
///
/// All methods from the termiHub agent protocol are registered during
/// construction. The transport loop calls [`call_raw`] for each incoming
/// NDJSON line; jsonrpsee handles routing, error formatting, and response
/// serialisation.
pub struct AgentHandler {
    module: RpcModule<Mutex<HandlerState>>,
    /// Shared with [`HandlerState`], so the transport loop can ask which
    /// sessions exist before a `connection.create` starts (#7301).
    session_manager: Arc<dyn SessionManagerApi>,
    pub shutdown_flag: Arc<AtomicBool>,
    /// Registry of clients connected to this agent process (one per `--stdio`
    /// worker; sequential clients per `--listen` connection). Shared with
    /// [`HandlerState`] so `initialize` populates it and the transport loop can
    /// query / clear it on disconnect.
    client_registry: Arc<ConnectionRegistry>,
    /// Agent-assigned id for this connection's client, matching the key used in
    /// `initialize` so [`deregister_client`](Self::deregister_client) removes
    /// the right entry.
    client_id: String,
    /// This worker's handle to the host-wide registry daemon (ADR-11), shared
    /// with [`HandlerState`]. Set once by the transport loop via
    /// [`with_registry_client`](Self::with_registry_client); left empty by unit
    /// tests, which is also the honest representation of a host where the
    /// registry could not be reached.
    registry_client: Arc<OnceLock<Arc<RegistryClient>>>,
    /// This connection's streaming tool runs (#3353). Wired to the transport's
    /// notification channel by
    /// [`with_notification_sender`](Self::with_notification_sender); cancelled
    /// wholesale by [`deregister_client`](Self::deregister_client).
    tool_runs: Arc<ToolRunManager>,
    /// This connection's keyboard-interactive prompt relay binding (#3375),
    /// wired by [`with_ki_prompt_relay`](Self::with_ki_prompt_relay).
    ki_binding: Arc<KiBinding>,
    /// Desktop port-forward streams this connection opened (#3241), closed by
    /// [`deregister_client`](Self::deregister_client).
    forward_streams: Arc<ClientForwardStreams>,
    /// Shared with [`HandlerState`] so [`deregister_client`](Self::deregister_client)
    /// can idle its hosted monitors (#3896), and so tests can read a hosted
    /// server's bound address (a server started on port `0`, #3533).
    service_registry: Arc<AgentServiceRegistry>,
    /// Shared with [`HandlerState::services_attached`] (#3910).
    services_attached: Arc<AtomicBool>,
    /// Shared with [`HandlerState::crash_dir`]; see [`with_crash_dir`](Self::with_crash_dir).
    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "read only by tests; production reads it via HandlerState"
        )
    )]
    crash_dir: Arc<OnceLock<PathBuf>>,
    /// Shared with [`HandlerState::log_dir`]; see [`with_log_dir`](Self::with_log_dir).
    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "read only by tests; production reads it via HandlerState"
        )
    )]
    log_dir: Arc<OnceLock<PathBuf>>,
    /// Shared with [`HandlerState::update_auth`]; see
    /// [`with_update_auth`](Self::with_update_auth).
    update_auth: Arc<OnceLock<UpdateAuth>>,
}

impl AgentHandler {
    /// Build a handler with its own registry of hosted services.
    ///
    /// Right for `--stdio`, where the process serves one client and exits with
    /// it. A `--listen` agent shares one registry across its connections via
    /// [`with_service_registry`](Self::with_service_registry) instead (#3910).
    pub fn new(
        session_manager: Arc<dyn SessionManagerApi>,
        connection_store: Arc<dyn ConnectionStoreApi>,
        monitoring_manager: Arc<dyn MonitoringManagerApi>,
    ) -> anyhow::Result<Self> {
        Self::with_service_registry(
            session_manager,
            connection_store,
            monitoring_manager,
            Arc::new(AgentServiceRegistry::with_builtin_services()),
        )
    }

    /// Build a handler whose hosted services live in `service_registry`.
    ///
    /// A `--listen` agent passes every connection's handler the same registry,
    /// the way it shares its `SessionManager`, so a service one connection
    /// started stays reachable from the next (#3910).
    pub fn with_service_registry(
        session_manager: Arc<dyn SessionManagerApi>,
        connection_store: Arc<dyn ConnectionStoreApi>,
        monitoring_manager: Arc<dyn MonitoringManagerApi>,
        service_registry: Arc<AgentServiceRegistry>,
    ) -> anyhow::Result<Self> {
        let shutdown_flag = Arc::new(AtomicBool::new(false));
        let client_registry = Arc::new(ConnectionRegistry::new());
        let client_id = uuid::Uuid::new_v4().to_string();
        let registry_client: Arc<OnceLock<Arc<RegistryClient>>> = Arc::new(OnceLock::new());

        // Built-in tool set, shared and stateless.
        let tool_registry = Arc::new(ToolRegistry::with_builtin_network_tools());
        let services_attached = Arc::new(AtomicBool::new(false));
        let tunnel_registry = Arc::new(AgentTunnelRegistry::new());
        let tool_runs = ToolRunManager::new(RunLimits::default());
        let ki_binding = KiBinding::new();
        let crash_dir: Arc<OnceLock<PathBuf>> = Arc::new(OnceLock::new());
        let log_dir: Arc<OnceLock<PathBuf>> = Arc::new(OnceLock::new());
        let update_auth: Arc<OnceLock<UpdateAuth>> = Arc::new(OnceLock::new());
        let forward_streams = ClientForwardStreams::new(session_manager.clone());

        let handler_session_manager = session_manager.clone();
        let state = Mutex::new(HandlerState {
            session_manager,
            connection_store,
            monitoring_manager,
            initialized: false,
            start_time: Instant::now(),
            agent_settings: AgentSettings::default(),
            client_registry: client_registry.clone(),
            client_id: client_id.clone(),
            registry_client: registry_client.clone(),
            shutdown_flag: shutdown_flag.clone(),
            tool_registry,
            service_registry: service_registry.clone(),
            services_attached: services_attached.clone(),
            tunnel_registry,
            tool_runs: tool_runs.clone(),
            ki_binding: ki_binding.clone(),
            forward_streams: forward_streams.clone(),
            crash_dir: crash_dir.clone(),
            log_dir: log_dir.clone(),
            update_auth: update_auth.clone(),
        });

        let mut module: RpcModule<Mutex<HandlerState>> = RpcModule::new(state);

        register_all(&mut module)?;

        Ok(AgentHandler {
            session_manager: handler_session_manager,
            module,
            shutdown_flag,
            client_registry,
            client_id,
            registry_client,
            tool_runs,
            ki_binding,
            forward_streams,
            service_registry,
            services_attached,
            crash_dir,
            log_dir,
            update_auth,
        })
    }

    /// Require this instance's update auth token on the update RPCs
    /// (#3213) and advertise its file path in `initialize`.
    ///
    /// Called by the transport loops right after construction. A handler that
    /// never gets one refuses every update RPC (fail closed).
    pub fn with_update_auth(self, auth: UpdateAuth) -> Self {
        let _ = self.update_auth.set(auth);
        self
    }

    /// Serve `agent.crash_reports.*` from `dir` instead of the agent's own
    /// crash-report directory (#3574). Test-only seam, so handler tests never
    /// read the real `<config>/logs/crash-reports`.
    #[cfg(test)]
    pub fn with_crash_dir(self, dir: PathBuf) -> Self {
        let _ = self.crash_dir.set(dir);
        self
    }

    /// Serve `agent.logs.*` from `dir` instead of the agent's own log
    /// directory (#4519). Test-only seam, so handler tests never read the real
    /// `<config>/logs`.
    #[cfg(test)]
    pub fn with_log_dir(self, dir: PathBuf) -> Self {
        let _ = self.log_dir.set(dir);
        self
    }

    /// Relay SSH keyboard-interactive (OTP / 2FA) prompts of connects this agent
    /// performs to this connection's desktop through `hub` (#3375).
    ///
    /// `priority_tx` must be a notification channel the transport loop drains
    /// **even while a request is in flight** — the prompt is sent while the
    /// `connection.create` that needs the answer is still running. A handler
    /// without it (unit tests) advertises `keyboardInteractivePrompts: false`.
    /// The desktop is only attached once it advertises support in `initialize`.
    pub fn with_ki_prompt_relay(
        self,
        hub: Arc<KiPromptHub>,
        priority_tx: NotificationSender,
    ) -> Self {
        self.ki_binding.wire(hub, priority_tx);
        self
    }

    /// Wire this connection's notification channel so streaming tool runs
    /// (`tool.start`, #3353) can deliver `tool.event` / `tool.done`.
    ///
    /// Called by the transport loops right after construction, like
    /// [`with_registry_client`](Self::with_registry_client). A handler without a
    /// sender (unit tests) advertises `toolStreaming: false` and rejects
    /// `tool.start`, so a desktop falls back to the collect-and-return `tool.run`.
    pub fn with_notification_sender(self, tx: NotificationSender) -> Self {
        self.tool_runs.set_notification_sender(tx);
        self
    }

    /// Attach this worker's host-wide registry handle (ADR-11).
    ///
    /// Called by the transport loops right after construction. Kept out of
    /// [`new`](Self::new) deliberately: the registry is **optional
    /// infrastructure**, so a handler without one must remain a fully working
    /// handler — which is both what a registry-less host gets and what every
    /// unit test exercises.
    pub fn with_registry_client(self, client: Arc<RegistryClient>) -> Self {
        let _ = self.registry_client.set(client);
        self
    }

    /// This worker's registry handle, if one was attached.
    fn registry(&self) -> Option<&Arc<RegistryClient>> {
        self.registry_client.get()
    }

    /// Shared registry of the clients connected to this agent process.
    ///
    /// In `--stdio` mode there is one [`AgentHandler`] per process, so this is
    /// the process-wide view; in `--listen` mode each connection has its own
    /// handler and registry.
    #[cfg(test)]
    pub fn client_registry(&self) -> Arc<ConnectionRegistry> {
        self.client_registry.clone()
    }

    /// Remove this handler's client from the per-process registry **and** from
    /// the host-wide one.
    ///
    /// Called by the transport loops (`io/stdio.rs`, `io/tcp.rs`) once the
    /// connection ends, so a disconnected client no longer appears as connected
    /// — to this worker or to any other worker on the host. A no-op if
    /// `initialize` never populated the entry.
    ///
    /// The host-wide withdrawal is only the *prompt* path. If this worker is
    /// killed outright and never gets here, the registry still drops the record
    /// when the socket closes (see `registry_daemon::process`), so a crash
    /// cannot leave a phantom client behind.
    ///
    /// Hosted services that do no work while unobserved (the HTTP monitor) are
    /// idled rather than left checking for nobody (#3896); they keep their last
    /// result and resume when a client attaches again.
    pub async fn deregister_client(&self) {
        // The client is gone: cancel its streaming tool runs so none outlives
        // the connection or notifies the next client (#3353).
        self.tool_runs.shutdown();
        // Nobody can answer this desktop's prompts any more: cancel them (#3375).
        self.ki_binding.detach();
        // Its port forwards (#3241) end with it, releasing their targets.
        self.forward_streams.close_all();
        // This client no longer reads its hosted monitors' results. Once no
        // client is attached, they idle (#3896, #3910). Only a client that
        // attached in `initialize` is counted, and only once.
        if self.services_attached.swap(false, Ordering::SeqCst) {
            self.service_registry.detach_client().await;
        }
        self.client_registry.remove(&self.client_id);
        if let Some(registry) = self.registry() {
            registry.deregister();
        }
    }

    /// Process a raw JSON-RPC request string and return the response string.
    ///
    /// Also returns a boolean indicating whether `agent.shutdown` was called
    /// and the transport loop should stop after sending the response.
    pub async fn call_raw(&self, request: &str) -> (String, bool) {
        if is_secret_bearing_request(request) {
            // Carries one-time codes / passwords: never log the body (#3375).
            debug!(
                "Dispatching: <redacted {}>",
                pm::SSH_KEYBOARD_INTERACTIVE_RESPOND
            );
        } else if carries_update_auth_token(request) {
            // Carries the update auth token: never log the body.
            debug!("Dispatching: <redacted update request>");
        } else {
            // File writes are logged with their bytes as a size (#7729).
            debug!("Dispatching: {}", request_for_log(request));
        }
        let result = self
            .module
            .raw_json_request(request, MAX_RESPONSE_BODY_SIZE)
            .await;

        let response = match result {
            Ok((resp, _)) => resp,
            Err(e) => {
                warn!("RpcModule error: {e}");
                serde_json::json!({
                    "jsonrpc": "2.0",
                    "error": {"code": -32700_i32, "message": format!("Parse error: {e}")},
                    "id": null
                })
                .to_string()
            }
        };
        let response = bound_response_line(request, response);
        let is_shutdown = self.shutdown_flag.load(Ordering::Acquire);
        // File reads are logged with their bytes as a size (#7729).
        debug!("Response: {}", response_for_log(&response));
        (response, is_shutdown)
    }

    /// Whether `agent.shutdown` has been invoked.
    #[cfg(test)]
    pub fn is_shutdown(&self) -> bool {
        self.shutdown_flag.load(Ordering::Acquire)
    }
}

impl crate::io::transport::RequestHandler for AgentHandler {
    async fn call_raw(&self, request: &str) -> (String, bool) {
        AgentHandler::call_raw(self, request).await
    }

    async fn session_ids(&self) -> Vec<String> {
        self.session_manager
            .list()
            .await
            .into_iter()
            .map(|session| session.id)
            .collect()
    }

    async fn cancel_service_start(&self, instance_id: &str) {
        // Only for a connection that may stop services: an uninitialized one's
        // stop is refused, so it must not cancel anything either.
        if self.services_attached.load(Ordering::Acquire) {
            self.service_registry.cancel_start(instance_id).await;
        }
    }
}

/// `response`, or an error reply in its place when it would not fit one
/// desktop line (#7724). A reply line over
/// [`MAX_LINE_LEN`](termihub_core::ipc::ndjson::MAX_LINE_LEN) is a protocol
/// error on the desktop, which drops the whole agent connection with every
/// terminal and tunnel on it; one oversized reply must fail only its request.
/// The error answers the request's id, as `too_large`.
fn bound_response_line(request: &str, response: String) -> String {
    let len = response.len();
    if len < termihub_core::ipc::ndjson::MAX_LINE_LEN {
        return response;
    }
    warn!("Response of {len} bytes exceeds the desktop's line cap; answering an error instead");
    let id = serde_json::from_str::<Value>(request)
        .ok()
        .and_then(|v| v.get("id").cloned())
        .unwrap_or(Value::Null);
    serde_json::json!({
        "jsonrpc": "2.0",
        "error": {
            "code": errors::INTERNAL_ERROR,
            "message": format!(
                "response too large: {len} bytes exceed the {} byte line limit",
                termihub_core::ipc::ndjson::MAX_LINE_LEN
            ),
            "data": termihub_core::protocol::errors::FileErrorData::for_kind(
                termihub_core::errors::FileErrorKind::TooLarge
            ),
        },
        "id": id
    })
    .to_string()
}

// ── Error helpers ──────────────────────────────────────────────────

fn rpc_err(code: i64, message: impl Into<String>) -> ErrorObjectOwned {
    ErrorObjectOwned::owned(code as i32, message.into(), None::<Value>)
}

fn rpc_err_data(code: i64, message: impl Into<String>, data: Value) -> ErrorObjectOwned {
    ErrorObjectOwned::owned(code as i32, message.into(), Some(data))
}

/// The error for a `connections.*` mutation refused because the agent's
/// definitions store on disk was written by a newer agent (#3920). The file is
/// left intact; the message says why and `data` carries the versions.
fn definitions_store_newer_err(e: &NewerVersionError) -> ErrorObjectOwned {
    rpc_err_data(
        errors::INTERNAL_ERROR,
        e.to_string(),
        json!({
            "reason": "definitions_store_newer_version",
            "store": e.store,
            "found": e.found,
            "supported": e.supported,
        }),
    )
}

/// The `connection.create` error for a connect that failed for a typed reason
/// (protocol 0.18.0, #3751): the same `SESSION_CREATION_FAILED` code and
/// message as an untyped backend failure — so an older desktop sees exactly
/// what it did before — plus the kind in the optional `data.connect_failure`.
fn connect_failed_err(
    failure: crate::ki_prompt::relay::ClassifiedConnectFailure,
) -> ErrorObjectOwned {
    let data = termihub_core::protocol::errors::SessionCreateErrorData {
        connect_failure: Some(failure.kind),
    };
    match serde_json::to_value(&data) {
        Ok(data) => rpc_err_data(errors::SESSION_CREATION_FAILED, failure.message, data),
        Err(_) => rpc_err(errors::SESSION_CREATION_FAILED, failure.message),
    }
}

/// Serialize a method result into a JSON [`Value`], turning the
/// (practically impossible) serialization failure into a clean JSON-RPC
/// internal-error response instead of panicking.
///
/// Every protocol result type is a plain `#[derive(Serialize)]` struct, so
/// `serde_json::to_value` cannot realistically fail here — but the
/// request-handling hot path must never `.unwrap()`/`.expect()` in production
/// (see the "no `.unwrap()` in production" rule). This helper centralizes the
/// one non-panicking conversion so every method handler shares it instead of
/// hand-writing a match. On success the produced value is byte-for-byte the
/// same as the previous `to_value(..).unwrap()`.
fn to_result_value<T: serde::Serialize>(value: &T) -> Result<Value, ErrorObjectOwned> {
    serde_json::to_value(value).map_err(|e| {
        rpc_err(
            errors::INTERNAL_ERROR,
            format!("Failed to serialize response: {e}"),
        )
    })
}

fn not_initialized() -> ErrorObjectOwned {
    rpc_err(
        errors::NOT_INITIALIZED,
        "Agent not initialized — call 'initialize' first",
    )
}

fn invalid_params(context: &str, e: impl std::fmt::Display) -> ErrorObjectOwned {
    rpc_err(
        errors::INVALID_PARAMS,
        format!("Invalid {context} params: {e}"),
    )
}

/// Negotiate the protocol version the agent will speak with a client.
///
/// Both sides must share the same MAJOR version — a breaking change bumps MAJOR,
/// so a mismatch is incompatible and yields `None`. The negotiated version is
/// the *lower* of the two: the highest version both sides understand, per
/// `docs/remote-protocol.md` ("the agent selects the highest compatible version
/// it supports, matching major, up to its minor"). Versions are parsed with the
/// maintained [`semver`] crate. Returns the canonical `MAJOR.MINOR.PATCH`
/// string, or `None` when either version is unparseable or their majors differ.
fn negotiate_protocol_version(requested: &str, agent: &str) -> Option<String> {
    let req = SemverVersion::parse(requested.trim()).ok()?;
    let ag = SemverVersion::parse(agent.trim()).ok()?;
    if req.major != ag.major {
        return None;
    }
    Some(req.min(ag).to_string())
}

/// Map a [`FileError`] to its JSON-RPC error. The code and message are what
/// they have always been (an older desktop sees no change); the optional
/// `data.file_failure` (protocol 0.47.0, #6611) adds the failure's
/// [`FileErrorKind`](termihub_core::errors::FileErrorKind), so a full disk,
/// a folder where a file was expected or a timeout keeps its cause although
/// it shares `FILE_OPERATION_FAILED`.
fn map_file_error(e: FileError) -> ErrorObjectOwned {
    let data = termihub_core::protocol::errors::FileErrorData::for_kind(e.kind());
    let (code, message) = match e {
        FileError::NotFound(msg) => (errors::FILE_NOT_FOUND, msg),
        FileError::PermissionDenied(msg) => (errors::PERMISSION_DENIED, msg),
        FileError::AlreadyExists(msg) => (errors::FILE_ALREADY_EXISTS, msg),
        FileError::OperationFailed(msg) => (errors::FILE_OPERATION_FAILED, msg),
        // A rejected oversized read surfaces as an operation failure
        // carrying the clean "file too large" message rather than a crash.
        FileError::TooLarge { .. } => (errors::FILE_OPERATION_FAILED, e.to_string()),
        FileError::NotSupported => (errors::FILE_BROWSING_NOT_SUPPORTED, e.to_string()),
        FileError::Io(e) => (errors::FILE_OPERATION_FAILED, e.to_string()),
    };
    rpc_err_data(code, message, data)
}

/// Map a [`ProcessError`] to a JSON-RPC error, preserving the message and
/// distinguishing "not supported" (a capability gap) from every other failure.
fn map_process_error(e: ProcessError) -> ErrorObjectOwned {
    match e {
        ProcessError::NotSupported => rpc_err(errors::PROCESS_NOT_SUPPORTED, e.to_string()),
        other => rpc_err(errors::PROCESS_OPERATION_FAILED, other.to_string()),
    }
}

/// Hard upper bound on the persistent scrollback ring-buffer size: 256 MiB.
///
/// The size (in MB) is wire-controlled — it arrives as
/// `persistent_scrollback_buffer_size_mb` (a `u32`) inside the agent settings
/// carried on `initialize` / connection requests — and `RingBuffer::new`
/// eagerly heap-allocates the full capacity. Without a ceiling a malicious or
/// buggy peer could request an enormous capacity and exhaust agent memory.
/// The desktop UI caps the field at 64 MiB; this hard cap sits
/// comfortably above legitimate use while bounding abuse. Clamping happens
/// where the wire value is first turned into a byte count, before any buffer
/// is allocated.
const MAX_PERSISTENT_SCROLLBACK_BUFFER_BYTES: usize = 256 * 1_048_576;

/// Convert a megabyte count (from agent settings) to a byte count, clamped to
/// `[64 KiB, MAX_PERSISTENT_SCROLLBACK_BUFFER_BYTES]`. The floor avoids a
/// zero-length buffer; the ceiling bounds the wire-controlled capacity so an
/// oversized request cannot drive an unbounded allocation.
fn mb_to_bytes(mb: u32) -> usize {
    (mb as usize)
        .saturating_mul(1_048_576)
        .clamp(65_536, MAX_PERSISTENT_SCROLLBACK_BUFFER_BYTES)
}

// ── State-extraction helpers ───────────────────────────────────────
//
// Each helper locks HandlerState, enforces the initialized gate, and
// clones only the resource(s) the caller needs.  The lock is always
// released before the caller does any async work.

async fn check_initialized(ctx: &tokio::sync::Mutex<HandlerState>) -> Result<(), ErrorObjectOwned> {
    let s = ctx.lock().await;
    if !s.initialized {
        return Err(not_initialized());
    }
    Ok(())
}

async fn get_session_manager(
    ctx: &tokio::sync::Mutex<HandlerState>,
) -> Result<Arc<dyn SessionManagerApi>, ErrorObjectOwned> {
    let s = ctx.lock().await;
    if !s.initialized {
        return Err(not_initialized());
    }
    Ok(s.session_manager.clone())
}

async fn get_connection_store(
    ctx: &tokio::sync::Mutex<HandlerState>,
) -> Result<Arc<dyn ConnectionStoreApi>, ErrorObjectOwned> {
    let s = ctx.lock().await;
    if !s.initialized {
        return Err(not_initialized());
    }
    Ok(s.connection_store.clone())
}

async fn get_file_managers(
    ctx: &tokio::sync::Mutex<HandlerState>,
) -> Result<(Arc<dyn SessionManagerApi>, Arc<dyn ConnectionStoreApi>), ErrorObjectOwned> {
    let s = ctx.lock().await;
    if !s.initialized {
        return Err(not_initialized());
    }
    Ok((s.session_manager.clone(), s.connection_store.clone()))
}

async fn get_monitoring_managers(
    ctx: &tokio::sync::Mutex<HandlerState>,
) -> Result<(Arc<dyn SessionManagerApi>, Arc<dyn MonitoringManagerApi>), ErrorObjectOwned> {
    let s = ctx.lock().await;
    if !s.initialized {
        return Err(not_initialized());
    }
    Ok((s.session_manager.clone(), s.monitoring_manager.clone()))
}

async fn get_tool_registry(
    ctx: &tokio::sync::Mutex<HandlerState>,
) -> Result<Arc<ToolRegistry>, ErrorObjectOwned> {
    let s = ctx.lock().await;
    if !s.initialized {
        return Err(not_initialized());
    }
    Ok(s.tool_registry.clone())
}

async fn get_service_registry(
    ctx: &tokio::sync::Mutex<HandlerState>,
) -> Result<Arc<AgentServiceRegistry>, ErrorObjectOwned> {
    let s = ctx.lock().await;
    if !s.initialized {
        return Err(not_initialized());
    }
    Ok(s.service_registry.clone())
}

async fn get_tunnel_registry(
    ctx: &tokio::sync::Mutex<HandlerState>,
) -> Result<Arc<AgentTunnelRegistry>, ErrorObjectOwned> {
    let s = ctx.lock().await;
    if !s.initialized {
        return Err(not_initialized());
    }
    Ok(s.tunnel_registry.clone())
}

// ── Method registration ────────────────────────────────────────────

fn register_all(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    register_initialize(module)?;
    register_connection_create(module)?;
    register_request_cancel(module)?;
    register_connection_list(module)?;
    register_connection_list_host_sessions(module)?;
    register_connection_close(module)?;
    register_connection_attach(module)?;
    register_connection_detach(module)?;
    register_connection_write(module)?;
    register_connection_resize(module)?;
    register_connection_output_flow(module)?;
    register_agent_forward_data(module)?;
    register_agent_forward_close(module)?;
    register_agent_forward_connect(module)?;
    register_agent_forward_ack(module)?;
    register_connection_types(module)?;
    register_session_get_buffer(module)?;
    register_connections_list(module)?;
    register_connections_create(module)?;
    register_connections_update(module)?;
    register_connections_delete(module)?;
    register_connections_folders_create(module)?;
    register_connections_folders_update(module)?;
    register_connections_folders_delete(module)?;
    register_files_list(module)?;
    register_files_read(module)?;
    register_files_write(module)?;
    register_files_delete(module)?;
    register_files_rename(module)?;
    register_files_stat(module)?;
    register_files_mkdir(module)?;
    register_files_set_permissions(module)?;
    register_files_set_owner(module)?;
    register_files_create_symlink(module)?;
    register_files_copy(module)?;
    register_files_realpath(module)?;
    file_ranges::register(module)?;
    register_monitoring_subscribe(module)?;
    register_monitoring_unsubscribe(module)?;
    register_processes_list(module)?;
    register_processes_kill(module)?;
    ssh_algorithms::register(module)?;
    serial_line::register(module)?;
    telnet_command::register(module)?;
    register_tunnel_start(module)?;
    register_tunnel_stop(module)?;
    register_tunnel_status(module)?;
    register_tool_list(module)?;
    register_tool_run(module)?;
    register_tool_start(module)?;
    register_tool_cancel(module)?;
    register_ssh_keyboard_interactive_respond(module)?;
    register_service_list(module)?;
    register_service_start(module)?;
    register_service_stop(module)?;
    register_service_pause(module)?;
    register_service_resume(module)?;
    register_service_status(module)?;
    register_embedded_server_activity(module)?;
    register_embedded_server_clear_activity(module)?;
    register_health_check(module)?;
    register_agent_shutdown(module)?;
    register_agent_settings_update(module)?;
    register_agent_request_deferred_update(module)?;
    register_agent_cancel_deferred_update(module)?;
    register_agent_request_update(module)?;
    register_agent_list_connections(module)?;
    register_agent_crash_reports(module)?;
    agent_logs::register(module)?;
    register_docker_list_containers(module)?;
    register_serial_list_ports(module)?;
    register_host_addresses(module)?;
    Ok(())
}

// ── initialize ────────────────────────────────────────────────────

fn register_initialize(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::INITIALIZE, |params, ctx, _ext| async move {
        let p: InitializeParams = params
            .parse()
            .map_err(|e| invalid_params("initialize", e))?;

        // Diagnostic for #2480: INFO-level bookend so a full-app display run can
        // see the `initialize` request arrive on the agent (the transport loop's
        // "Received:" line is DEBUG-gated and hidden at the default INFO filter).
        // Pairs with "initialize: responding" below — a gap between the two
        // localises a stall to the agent's initialize handler.
        info!(
            "initialize: request received from client={} version={} protocol={}",
            p.client, p.client_version, p.protocol_version
        );

        // Negotiate the version both sides will speak: the highest version the
        // agent supports that does not exceed the client's request, sharing the
        // agent's major (docs/remote-protocol.md → Version Negotiation). An
        // incompatible major (or an unparseable version) is rejected.
        let negotiated_version =
            negotiate_protocol_version(&p.protocol_version, AGENT_PROTOCOL_VERSION).ok_or_else(
                || {
                    rpc_err(
                        errors::VERSION_NOT_SUPPORTED,
                        format!(
                            "Unsupported protocol version: {} (agent supports {})",
                            p.protocol_version, AGENT_PROTOCOL_VERSION
                        ),
                    )
                },
            )?;

        let (
            session_manager,
            connection_store,
            buffer_size,
            client_id,
            tool_streaming,
            ki_prompts,
            update_auth_token_path,
            service_registry,
        ) = {
            let mut s = ctx.lock().await;
            s.initialized = true;
            s.agent_settings = p.agent_settings.clone();
            // Log level and protocol trace follow the desktop's settings (#9473).
            crate::log_control::apply(&p.agent_settings);
            let update_auth_token_path = s.update_auth.get().map(UpdateAuth::token_path);
            // Record the connected client (additive to the single-client
            // settings above). One entry per agent process in `--stdio` mode.
            let client_id = s.client_id.clone();
            let entry = s.client_registry.register(
                client_id.clone(),
                p.client.clone(),
                p.client_version.clone(),
            );

            // Announce the client host-wide too (ADR-11). This is bound to
            // `initialize`, not to any session — which is exactly why a desktop
            // holding **no sessions** is still visible and reachable, the case
            // an agent binary swap would otherwise kill without warning.
            // Fire-and-forget: a missing registry must never fail `initialize`.
            if let Some(registry) = s.registry_client.get() {
                // Diagnostic for #2480: this call is fire-and-forget (it only
                // hands a command to the background supervisor), so it must never
                // be where `initialize` stalls — the log confirms it returns.
                debug!(
                    "initialize: announcing client {} to host registry",
                    client_id
                );
                registry.register(ClientRecord {
                    client_id: entry.client_id.clone(),
                    client: entry.client.clone(),
                    client_version: entry.client_version.clone(),
                    connected_since: entry.connected_since.to_rfc3339(),
                    pid: std::process::id(),
                });
            }

            // Relay SSH keyboard-interactive prompts to this desktop only when
            // it said it can show them; an older desktop keeps the
            // auto-answer-only behavior (#3375).
            if p.client_capabilities.keyboard_interactive_prompts {
                s.ki_binding.attach();
            }

            // Stream fractional `latencyMs` only to a desktop that reads it; an
            // older one parses the field as an integer (#4542).
            s.tool_runs
                .set_fractional_latency(p.client_capabilities.fractional_latency);

            let buffer_size = mb_to_bytes(p.agent_settings.persistent_scrollback_buffer_size_mb);
            (
                s.session_manager.clone(),
                s.connection_store.clone(),
                buffer_size,
                client_id,
                s.tool_runs.is_available(),
                s.ki_binding.is_wired(),
                update_auth_token_path,
                // Count this connection as attached once, even across a repeated
                // `initialize` (#3910).
                (!s.services_attached.swap(true, Ordering::SeqCst))
                    .then(|| s.service_registry.clone()),
            )
        };

        // A client is attached: resume any hosted monitor idled while none was
        // (#3896).
        if let Some(service_registry) = service_registry {
            service_registry.attach_client().await;
        }

        // Diagnostic step-trace for #2480: the local repro proves the registry
        // path never blocks `initialize` (fresh spawn, fd-clean daemon, and even
        // a wedged registry all respond in ~2 ms), so if a full-app run stalls
        // between "request received" and "responding" it is one of the awaits
        // below. These per-step logs localise which one on the next display run.
        debug!("initialize: applying persistent buffer size");
        session_manager
            .set_persistent_buffer_size_bytes(buffer_size)
            .await;

        if !p.external_connection_files.is_empty() {
            info!(
                "initialize: loading {} external connection file(s)",
                p.external_connection_files.len()
            );
            connection_store
                .load_external_files(&p.external_connection_files)
                .await;
            debug!("initialize: external connection files loaded");
        }

        debug!("initialize: probing docker availability");
        let docker_available = detect_docker_available().await;
        // Only enumerate images when the daemon already answered the probe
        // quickly — this keeps `initialize` from blocking on `docker images`
        // when Docker is unresponsive.
        let available_docker_images = if docker_available {
            detect_docker_images()
        } else {
            Vec::new()
        };
        let connection_types = session_manager.registry().available_types();

        // Diagnostic for #2480: the handler has finished all its work and is
        // handing the result back to the transport loop to serialise + flush.
        info!("initialize: responding to client (docker_available={docker_available})");

        // #3051: camelCase envelope for a 0.24.0+ client, the legacy snake_case
        // keys for an older one (which reads only those).
        let result = InitializeResult {
            protocol_version: negotiated_version.clone(),
            agent_version: env!("CARGO_PKG_VERSION").to_string(),
            client_id,
            update_auth_token_path,
            capabilities: Capabilities {
                connection_types,
                max_sessions: MAX_SESSIONS,
                available_shells: detect_available_shells(),
                available_serial_ports: termihub_core::session::serial::list_serial_ports(),
                docker_available,
                available_docker_images,
                monitoring_supported: detect_monitoring_supported(),
                tool_streaming,
                keyboard_interactive_prompts: ki_prompts,
                embedded_server_activity: true,
                session_processes: true,
                session_monitoring: true,
                session_files: true,
                unattended_connect: true,
                file_ranges: true,
                output_flow: true,
                forward_flow: true,
                host_file_attribute_ops: host_file_attribute_ops(),
                file_create_new: true,
                definition_icon_style: true,
                connection_description: true,
                serial_port_rescan: true,
                host_addresses: true,
                file_truncate: true,
                file_replace: true,
                request_cancel: true,
                ssh_raw_paths: true,
                telnet_commands: true,
            },
        };
        result.to_wire_value(&negotiated_version).map_err(|e| {
            rpc_err(
                errors::INTERNAL_ERROR,
                format!("Failed to serialize response: {e}"),
            )
        })
    })?;
    Ok(())
}

// ── connection.* ──────────────────────────────────────────────────

/// `request.cancel` (#7397) is answered by the transport loop, which holds
/// the cancel signals of the creates in flight. A call that reaches the
/// dispatcher (a test, a direct call) has nothing in flight to cancel.
fn register_request_cancel(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_method(pm::REQUEST_CANCEL, |params, _ctx, _ext| {
        let _: pm::RequestCancelParams = params
            .parse()
            .map_err(|e| invalid_params(pm::REQUEST_CANCEL, e))?;
        Ok::<_, ErrorObjectOwned>(json!(pm::RequestCancelResult { cancelled: false }))
    })?;
    Ok(())
}

fn register_connection_create(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::CONNECTION_CREATE, |params, ctx, _ext| async move {
        let session_manager = get_session_manager(&ctx).await?;

        let p: SessionCreateParams = params
            .parse()
            .map_err(|e| invalid_params("connection.create", e))?;

        let type_id = normalize_type_id(&p.session_type);

        if !session_manager.registry().has_type(type_id) {
            return Err(rpc_err(
                errors::INVALID_CONFIGURATION,
                format!("Unsupported connection type: {type_id}"),
            ));
        }
        // The desktop hides Docker while it is off (#9472); refusing here too
        // keeps an older desktop from bypassing the agent's switch.
        let docker_enabled = ctx.lock().await.agent_settings.enable_docker;
        if let Some(refusal) = turned_off_type_refusal(type_id, docker_enabled) {
            return Err(refusal);
        }

        let title = p.title.unwrap_or_else(|| default_session_title(type_id));
        // A local or WSL shell's settings, checked for a directory fallback
        // (#6757, #7008).
        let fallback_check =
            DirectoryFallbackCheck::for_type(type_id).map(|c| (c, p.config.clone()));
        // A serial session's port, checked for a ModemManager advisory (#7497).
        let serial_port = serial_port_of(type_id, &p.config);

        // Scope this session's agent-side logs under the desktop's correlation
        // id (#3085) so they join the desktop's `termihub.log` lines.
        let span = session_create_span(type_id, p.correlation_id.as_deref());

        // An unattended create (a desktop's scheduled run, #3877) never
        // prompts: it refuses with a typed kind wherever it would have asked.
        let snapshot = session_manager
            .create_with_mode(
                type_id,
                title,
                p.config,
                p.definition_id,
                p.correlation_id.as_deref(),
                p.unattended,
            )
            .instrument(span.clone())
            .await
            .map_err(|e| match e {
                SessionCreateError::LimitReached => rpc_err(
                    errors::SESSION_LIMIT_REACHED,
                    format!("Session limit reached (max {MAX_SESSIONS})"),
                ),
                SessionCreateError::InvalidConfig(msg) => {
                    rpc_err(errors::INVALID_CONFIGURATION, msg)
                }
                SessionCreateError::BackendFailed(msg) => {
                    rpc_err(errors::SESSION_CREATION_FAILED, msg)
                }
                SessionCreateError::AuthCancelled(msg) => rpc_err(errors::AUTH_CANCELLED, msg),
                SessionCreateError::SecondFactorFailed(msg) => {
                    rpc_err(errors::SECOND_FACTOR_FAILED, msg)
                }
                SessionCreateError::ConnectFailed(failure) => connect_failed_err(failure),
                // Cancelled in flight (#7397): its own code, so the desktop
                // shows the connect as cancelled rather than failed.
                SessionCreateError::Cancelled => rpc_err(
                    errors::REQUEST_CANCELLED,
                    SessionCreateError::Cancelled.to_string(),
                ),
            })?;

        // The join line: pairs the desktop's correlation id with the agent's
        // own session id, which later agent log lines are keyed by.
        span.record("session_id", snapshot.id.as_str());
        span.in_scope(|| info!("agent session created"));

        // A session created from a saved definition stamps its last use
        // (#5940), reported by `connections.list` as `last_used_at`.
        if let Some(definition_id) = snapshot.definition_id.as_deref() {
            stamp_definition_used(&ctx, definition_id).await;
        }

        // A local or WSL shell whose directory is missing started in home
        // (#6757, #7008): checked here on the same host, as the shell runs in
        // its daemon.
        let directory_fallback = match fallback_check {
            Some((check, settings)) => check.run(&settings).await,
            None => None,
        };
        // ModemManager may take the serial port's first bytes (#7497): checked
        // here, on the host whose daemon opened the port.
        let serial_advisory = serial_port.as_deref().and_then(|port| {
            termihub_core::session::serial_lock::port_prober_advisory(
                port,
                &termihub_core::session::serial_lock::SystemPortProbers,
            )
        });

        to_result_value(&SessionCreateResult {
            session_id: snapshot.id,
            title: snapshot.title,
            session_type: snapshot.type_id,
            status: snapshot.status.as_str().to_string(),
            created_at: snapshot.created_at.to_rfc3339(),
            definition_id: snapshot.definition_id,
            directory_fallback,
            serial_advisory,
        })
    })?;
    Ok(())
}

/// The configured port of a serial session's `settings`, with `${env:…}`
/// expanded as the backend does on connect; `None` for any other type.
fn serial_port_of(type_id: &str, settings: &serde_json::Value) -> Option<String> {
    if type_id != "serial" {
        return None;
    }
    let config: termihub_core::config::SerialConfig =
        serde_json::from_value(settings.clone()).ok()?;
    let port = config.expand().port;
    (!port.is_empty()).then_some(port)
}

/// Which check reports the starting-directory fallback of a session type in
/// its `connection.create` result: the local shell (#6757) and, on a Windows
/// agent, WSL (#7008).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DirectoryFallbackCheck {
    LocalShell,
    Wsl,
}

impl DirectoryFallbackCheck {
    /// The check for the (normalized) session type `type_id`, if any.
    fn for_type(type_id: &str) -> Option<Self> {
        match type_id {
            "local" => Some(Self::LocalShell),
            "wsl" => Some(Self::Wsl),
            _ => None,
        }
    }

    /// Work out the fallback the shell with `settings` got on this host.
    async fn run(
        self,
        settings: &serde_json::Value,
    ) -> Option<termihub_core::connection::DirectoryFallback> {
        match self {
            Self::LocalShell => {
                termihub_core::backends::local_shell::local_shell_directory_fallback(settings)
            }
            Self::Wsl => wsl_directory_fallback(settings).await,
        }
    }
}

/// A WSL shell's directory fallback (#7008). WSL runs only on Windows.
#[cfg(windows)]
async fn wsl_directory_fallback(
    settings: &serde_json::Value,
) -> Option<termihub_core::connection::DirectoryFallback> {
    termihub_core::backends::wsl::wsl_directory_fallback(settings).await
}

/// A WSL shell's directory fallback (#7008). WSL runs only on Windows.
#[cfg(not(windows))]
async fn wsl_directory_fallback(
    _settings: &serde_json::Value,
) -> Option<termihub_core::connection::DirectoryFallback> {
    None
}

/// Stamp now as the last use of the saved definition `definition_id` (#5940).
/// Best-effort: the session already exists, so a store that cannot be written
/// (one a newer agent wrote, #3920) is logged and the create still succeeds.
async fn stamp_definition_used(ctx: &Mutex<HandlerState>, definition_id: &str) {
    let Ok(store) = get_connection_store(ctx).await else {
        return;
    };
    let now = chrono::Utc::now().timestamp_millis().max(0) as u64;
    match store.record_used(definition_id, now).await {
        Ok(_) => {}
        Err(e) => warn!(
            definition_id,
            "could not store the definition's last use: {e}"
        ),
    }
}

/// The `tracing` span a `connection.create` runs under (#3085).
///
/// Carries the desktop's `correlation_id` (its own session id) when it sent a
/// well-formed one, the connection `type_id`, and — recorded once the create
/// succeeds — the agent's `session_id`. Every event of the create (daemon spawn,
/// SSH handshake, relayed prompts) and of an in-process session's output
/// forwarder inherits these fields. A malformed id is dropped rather than
/// logged, so an untrusted value cannot inject into the log.
fn session_create_span(type_id: &str, correlation_id: Option<&str>) -> tracing::Span {
    let correlation_id = correlation_id.filter(|id| {
        let ok = termihub_core::protocol::methods::is_valid_correlation_id(id);
        if !ok {
            debug!("ignoring malformed connection.create correlation_id");
        }
        ok
    });
    tracing::info_span!(
        "agent_session",
        correlation_id,
        type_id,
        session_id = tracing::field::Empty,
    )
}

fn register_connection_list(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::CONNECTION_LIST, |_params, ctx, _ext| async move {
        let session_manager = get_session_manager(&ctx).await?;

        let sessions = session_manager.list().await;
        let entries: Vec<SessionListEntry> = sessions
            .into_iter()
            .map(|s| SessionListEntry {
                session_id: s.id,
                title: s.title,
                session_type: s.type_id,
                status: s.status.as_str().to_string(),
                created_at: s.created_at.to_rfc3339(),
                last_activity: s.last_activity.to_rfc3339(),
                attached: s.attached,
                definition_id: s.definition_id,
            })
            .collect();

        to_result_value(&SessionListResult { sessions: entries })
    })?;
    Ok(())
}

/// `connection.list_host_sessions` (#3369): every session running on this host
/// for this user, including ones held by another desktop or by nobody, each with
/// its `holder` — so a desktop can open an unattached session or explicitly take
/// over one another desktop holds (`connection.attach { takeover: true }`).
fn register_connection_list_host_sessions(
    module: &mut RpcModule<Mutex<HandlerState>>,
) -> anyhow::Result<()> {
    module.register_async_method(
        pm::CONNECTION_LIST_HOST_SESSIONS,
        |_params, ctx, _ext| async move {
            let session_manager = get_session_manager(&ctx).await?;

            let entries: Vec<HostSessionEntry> = session_manager
                .list_host()
                .await
                .into_iter()
                .map(|h| HostSessionEntry {
                    session_id: h.snapshot.id,
                    title: h.snapshot.title,
                    session_type: h.snapshot.type_id,
                    status: h.snapshot.status.as_str().to_string(),
                    created_at: h.snapshot.created_at.to_rfc3339(),
                    last_activity: h.snapshot.last_activity.to_rfc3339(),
                    holder: h.holder.as_str().to_string(),
                    definition_id: h.snapshot.definition_id,
                })
                .collect();

            to_result_value(&HostSessionListResult { sessions: entries })
        },
    )?;
    Ok(())
}

fn register_connection_close(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::CONNECTION_CLOSE, |params, ctx, _ext| async move {
        let (session_manager, monitoring_manager) = get_monitoring_managers(&ctx).await?;

        let p: SessionCloseParams = params
            .parse()
            .map_err(|e| invalid_params("connection.close", e))?;

        // A closed session's monitor stops with it (#3871).
        monitoring_manager.unsubscribe(&p.session_id).await;
        if session_manager.close(&p.session_id).await {
            Ok::<_, ErrorObjectOwned>(json!({}))
        } else {
            Err(rpc_err_data(
                errors::SESSION_NOT_FOUND,
                "Session not found",
                json!({"session_id": p.session_id}),
            ))
        }
    })?;
    Ok(())
}

fn register_connection_attach(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::CONNECTION_ATTACH, |params, ctx, _ext| async move {
        let session_manager = get_session_manager(&ctx).await?;

        let p: SessionAttachParams = params
            .parse()
            .map_err(|e| invalid_params("connection.attach", e))?;

        // An explicit Reclaim (`takeover: true`) may adopt a session this
        // worker does not hold, evicting the worker (desktop) that does.
        let attached = if p.takeover {
            session_manager.reclaim(&p.session_id).await
        } else {
            session_manager.attach(&p.session_id).await
        };
        attached.map_err(|msg| {
            rpc_err_data(
                attach_error_code(&msg),
                msg,
                json!({"session_id": p.session_id}),
            )
        })?;

        Ok::<_, ErrorObjectOwned>(json!({}))
    })?;
    Ok(())
}

/// The JSON-RPC error code for a failed `connection.attach`.
///
/// A plain attach refused because another desktop holds the session
/// (#3395) carries the dedicated [`errors::SESSION_HELD_BY_OTHER`] code so the
/// desktop classifies it structurally — folding the tab `Evicted` with Reclaim —
/// rather than parsing the message (#3404). Every other failure keeps
/// [`errors::SESSION_NOT_FOUND`].
fn attach_error_code(msg: &str) -> i64 {
    if msg == crate::session::manager::SESSION_HELD_BY_OTHER {
        errors::SESSION_HELD_BY_OTHER
    } else {
        errors::SESSION_NOT_FOUND
    }
}

fn register_connection_detach(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::CONNECTION_DETACH, |params, ctx, _ext| async move {
        let (session_manager, monitoring_manager) = get_monitoring_managers(&ctx).await?;

        let p: SessionDetachParams = params
            .parse()
            .map_err(|e| invalid_params("connection.detach", e))?;

        // A detached session is no longer this client's to monitor (#3871).
        monitoring_manager.unsubscribe(&p.session_id).await;

        session_manager.detach(&p.session_id).await.map_err(|msg| {
            rpc_err_data(
                errors::SESSION_NOT_FOUND,
                msg,
                json!({"session_id": p.session_id}),
            )
        })?;

        Ok::<_, ErrorObjectOwned>(json!({}))
    })?;
    Ok(())
}

fn register_connection_write(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::CONNECTION_WRITE, |params, ctx, _ext| async move {
        let session_manager = get_session_manager(&ctx).await?;

        let p: SessionInputParams = params
            .parse()
            .map_err(|e| invalid_params("connection.write", e))?;

        let b64 = base64::engine::general_purpose::STANDARD;
        let data = b64
            .decode(&p.data)
            .map_err(|e| rpc_err(errors::INVALID_PARAMS, format!("Invalid base64 data: {e}")))?;

        session_manager
            .write_input(&p.session_id, &data)
            .await
            .map_err(|msg| {
                rpc_err_data(
                    errors::SESSION_NOT_FOUND,
                    msg,
                    json!({"session_id": p.session_id}),
                )
            })?;

        Ok::<_, ErrorObjectOwned>(json!({}))
    })?;
    Ok(())
}

fn register_connection_resize(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::CONNECTION_RESIZE, |params, ctx, _ext| async move {
        let session_manager = get_session_manager(&ctx).await?;

        let p: SessionResizeParams = params
            .parse()
            .map_err(|e| invalid_params("connection.resize", e))?;

        session_manager
            .resize(&p.session_id, p.cols, p.rows)
            .await
            .map_err(|msg| {
                rpc_err_data(
                    errors::SESSION_NOT_FOUND,
                    msg,
                    json!({"session_id": p.session_id}),
                )
            })?;

        Ok::<_, ErrorObjectOwned>(json!({}))
    })?;
    Ok(())
}

/// `connection.output_flow` (#4416): the desktop terminal fell behind
/// (`paused: true`) or caught up (`paused: false`). The session stops / resumes
/// reading its backend's output, so the program is backpressured through its
/// PTY instead of output piling up anywhere.
fn register_connection_output_flow(
    module: &mut RpcModule<Mutex<HandlerState>>,
) -> anyhow::Result<()> {
    module.register_async_method(pm::CONNECTION_OUTPUT_FLOW, |params, ctx, _ext| async move {
        let session_manager = get_session_manager(&ctx).await?;

        let p: SessionOutputFlowParams = params
            .parse()
            .map_err(|e| invalid_params("connection.output_flow", e))?;

        session_manager
            .set_output_paused(&p.session_id, p.paused)
            .await
            .map_err(|msg| {
                rpc_err_data(
                    errors::SESSION_NOT_FOUND,
                    msg,
                    json!({"session_id": p.session_id}),
                )
            })?;

        Ok::<_, ErrorObjectOwned>(json!({}))
    })?;
    Ok(())
}

/// `agent.forward.data`: the desktop's ssh-agent reply bytes for a forwarded
/// stream (#1727). Routed to the matching relay connection; unknown streams are
/// a benign no-op (the stream may have already closed).
fn register_agent_forward_data(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::AGENT_FORWARD_DATA, |params, ctx, _ext| async move {
        let session_manager = get_session_manager(&ctx).await?;

        let p: AgentForwardDataParams = params
            .parse()
            .map_err(|e| invalid_params("agent.forward.data", e))?;

        let b64 = base64::engine::general_purpose::STANDARD;
        let data = b64
            .decode(&p.data)
            .map_err(|e| rpc_err(errors::INVALID_PARAMS, format!("Invalid base64 data: {e}")))?;

        session_manager
            .agent_forward_write(&p.stream_id, data)
            .await;

        Ok::<_, ErrorObjectOwned>(json!({}))
    })?;
    Ok(())
}

/// `agent.forward.close`: the desktop closed a forwarded ssh-agent stream
/// (#1727). Drops the relay connection so the daemon's bridge sees EOF.
fn register_agent_forward_close(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::AGENT_FORWARD_CLOSE, |params, ctx, _ext| async move {
        let session_manager = get_session_manager(&ctx).await?;

        let p: AgentForwardCloseParams = params
            .parse()
            .map_err(|e| invalid_params("agent.forward.close", e))?;

        session_manager.agent_forward_close(&p.stream_id).await;
        ctx.lock().await.forward_streams.untrack(&p.stream_id);

        Ok::<_, ErrorObjectOwned>(json!({}))
    })?;
    Ok(())
}

/// `agent.forward.connect`: open a TCP stream from this host to a target for a
/// desktop port forward (#3241) — how a VNC/RDP connection hosted under this
/// agent reaches its server. The stream is then relayed with the ordinary
/// `agent.forward.data` / `agent.forward.close` messages, and is closed when this
/// client disconnects. An unreachable target is answered with an error.
fn register_agent_forward_connect(
    module: &mut RpcModule<Mutex<HandlerState>>,
) -> anyhow::Result<()> {
    module.register_async_method(pm::AGENT_FORWARD_CONNECT, |params, ctx, _ext| async move {
        let (session_manager, forward_streams) = {
            let s = ctx.lock().await;
            if !s.initialized {
                return Err(not_initialized());
            }
            (s.session_manager.clone(), s.forward_streams.clone())
        };

        let p: AgentForwardConnectParams = params
            .parse()
            .map_err(|e| invalid_params("agent.forward.connect", e))?;
        if p.host.trim().is_empty() || p.port == 0 {
            return Err(rpc_err(
                errors::INVALID_PARAMS,
                "agent.forward.connect needs a target host and a non-zero port".to_string(),
            ));
        }

        let window = session_manager
            .agent_forward_connect_windowed(&p.stream_id, &p.host, p.port, p.window)
            .await
            .map_err(|msg| rpc_err(errors::FORWARD_CONNECT_FAILED, msg))?;
        forward_streams.track(&p.stream_id);

        // An unwindowed stream answers `{}`, byte-identical to before #4284.
        serde_json::to_value(AgentForwardConnectResult { window })
            .map_err(|e| rpc_err(errors::INTERNAL_ERROR, e.to_string()))
    })?;
    Ok(())
}

/// `agent.forward.ack` (#4284): the desktop consumed `bytes` of a windowed
/// port-forward stream, returning that much credit to the stream's target
/// reader. A stray ack (closed or unwindowed stream) is a benign no-op.
fn register_agent_forward_ack(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::AGENT_FORWARD_ACK, |params, ctx, _ext| async move {
        let session_manager = get_session_manager(&ctx).await?;

        let p: AgentForwardAckParams = params
            .parse()
            .map_err(|e| invalid_params("agent.forward.ack", e))?;

        session_manager
            .agent_forward_ack(&p.stream_id, p.bytes)
            .await;

        Ok::<_, ErrorObjectOwned>(json!({}))
    })?;
    Ok(())
}

fn register_connection_types(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::CONNECTION_TYPES, |_params, ctx, _ext| async move {
        let session_manager = get_session_manager(&ctx).await?;

        let monitoring_ok = detect_monitoring_supported();
        let types = session_manager
            .registry()
            .available_types()
            .into_iter()
            .map(|mut info| {
                if info.type_id == "local" {
                    info.capabilities.monitoring = monitoring_ok;
                }
                info
            })
            .collect();

        to_result_value(&ConnectionTypesResult { types })
    })?;
    Ok(())
}

fn register_session_get_buffer(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::SESSION_GET_BUFFER, |params, ctx, _ext| async move {
        let session_manager = get_session_manager(&ctx).await?;

        let p: SessionGetBufferParams = params
            .parse()
            .map_err(|e| invalid_params("session.getBuffer", e))?;

        let buffer = session_manager
            .get_buffer(&p.session_id)
            .await
            .map_err(|e| rpc_err(errors::SESSION_NOT_FOUND, e))?;

        to_result_value(&SessionGetBufferResult {
            session_id: p.session_id,
            data: base64::engine::general_purpose::STANDARD.encode(&buffer.data),
            replay_id: buffer.end.and_then(|end| end.replay_id),
            end_position: buffer.end.map(|end| end.position),
        })
    })?;
    Ok(())
}

// ── connections.* ─────────────────────────────────────────────────

fn register_connections_list(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::CONNECTIONS_LIST, |_params, ctx, _ext| async move {
        let connection_store = get_connection_store(&ctx).await?;

        let (connections, folders) = connection_store.list().await;
        Ok::<_, ErrorObjectOwned>(json!({"connections": connections, "folders": folders}))
    })?;
    Ok(())
}

fn register_connections_create(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::CONNECTIONS_CREATE, |params, ctx, _ext| async move {
        let connection_store = get_connection_store(&ctx).await?;

        let p: ConnectionCreateParams = params
            .parse()
            .map_err(|e| invalid_params("connections.create", e))?;

        let conn = Connection {
            id: format!("conn-{}", uuid::Uuid::new_v4()),
            name: p.name,
            session_type: p.session_type,
            config: p.config,
            persistent: p.persistent,
            folder_id: p.folder_id,
            terminal_options: p.terminal_options,
            icon: p.icon,
            icon_color: p.icon_color,
            icon_emoji: p.icon_emoji,
            description: p.description,
            last_used_at: None,
            extra: serde_json::Map::new(),
        };

        let snapshot = connection_store
            .create(conn)
            .await
            .map_err(|e| definitions_store_newer_err(&e))?;
        to_result_value(&snapshot)
    })?;
    Ok(())
}

/// A tri-state string patch value: JSON `null` (or a non-string) clears the
/// field, a string sets it.
fn nullable_string(v: serde_json::Value) -> Option<String> {
    v.as_str().map(str::to_string)
}

fn register_connections_update(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::CONNECTIONS_UPDATE, |params, ctx, _ext| async move {
        let connection_store = get_connection_store(&ctx).await?;

        let p: ConnectionUpdateParams = params
            .parse()
            .map_err(|e| invalid_params("connections.update", e))?;

        let folder_id = p.folder_id.map(|v| {
            if v.is_null() {
                None
            } else {
                v.as_str().map(|s| s.to_string())
            }
        });
        let terminal_options = p
            .terminal_options
            .map(|v| if v.is_null() { None } else { Some(v) });
        let icon = p.icon.map(nullable_string);
        let icon_color = p.icon_color.map(nullable_string);
        let icon_emoji = p.icon_emoji.map(nullable_string);
        let description = p.description.map(nullable_string);

        match connection_store
            .update(
                &p.id,
                p.name,
                p.session_type,
                p.config,
                p.persistent,
                folder_id,
                terminal_options,
                icon,
                icon_color,
                icon_emoji,
                description,
            )
            .await
            .map_err(|e| definitions_store_newer_err(&e))?
        {
            Some(snapshot) => to_result_value(&snapshot),
            None => Err(rpc_err_data(
                errors::CONNECTION_NOT_FOUND,
                "Connection not found",
                json!({"id": p.id}),
            )),
        }
    })?;
    Ok(())
}

fn register_connections_delete(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::CONNECTIONS_DELETE, |params, ctx, _ext| async move {
        let connection_store = get_connection_store(&ctx).await?;

        let p: ConnectionDeleteParams = params
            .parse()
            .map_err(|e| invalid_params("connections.delete", e))?;

        if connection_store
            .delete(&p.id)
            .await
            .map_err(|e| definitions_store_newer_err(&e))?
        {
            Ok::<_, ErrorObjectOwned>(json!({}))
        } else {
            Err(rpc_err_data(
                errors::CONNECTION_NOT_FOUND,
                "Connection not found",
                json!({"id": p.id}),
            ))
        }
    })?;
    Ok(())
}

fn register_connections_folders_create(
    module: &mut RpcModule<Mutex<HandlerState>>,
) -> anyhow::Result<()> {
    module.register_async_method(
        pm::CONNECTIONS_FOLDERS_CREATE,
        |params, ctx, _ext| async move {
            let connection_store = get_connection_store(&ctx).await?;

            let p: FolderCreateParams = params
                .parse()
                .map_err(|e| invalid_params("connections.folders.create", e))?;

            let folder = Folder {
                id: format!("folder-{}", uuid::Uuid::new_v4()),
                name: p.name,
                parent_id: p.parent_id,
                is_expanded: false,
                extra: serde_json::Map::new(),
            };

            let snapshot = connection_store
                .create_folder(folder)
                .await
                .map_err(|e| definitions_store_newer_err(&e))?;
            to_result_value(&snapshot)
        },
    )?;
    Ok(())
}

fn register_connections_folders_update(
    module: &mut RpcModule<Mutex<HandlerState>>,
) -> anyhow::Result<()> {
    module.register_async_method(
        pm::CONNECTIONS_FOLDERS_UPDATE,
        |params, ctx, _ext| async move {
            let connection_store = get_connection_store(&ctx).await?;

            let p: FolderUpdateParams = params
                .parse()
                .map_err(|e| invalid_params("connections.folders.update", e))?;

            let parent_id = p.parent_id.map(|v| {
                if v.is_null() {
                    None
                } else {
                    v.as_str().map(|s| s.to_string())
                }
            });

            match connection_store
                .update_folder(&p.id, p.name, parent_id, p.is_expanded)
                .await
                .map_err(|e| definitions_store_newer_err(&e))?
            {
                Some(snapshot) => to_result_value(&snapshot),
                None => Err(rpc_err_data(
                    errors::FOLDER_NOT_FOUND,
                    "Folder not found",
                    json!({"id": p.id}),
                )),
            }
        },
    )?;
    Ok(())
}

fn register_connections_folders_delete(
    module: &mut RpcModule<Mutex<HandlerState>>,
) -> anyhow::Result<()> {
    module.register_async_method(
        pm::CONNECTIONS_FOLDERS_DELETE,
        |params, ctx, _ext| async move {
            let connection_store = get_connection_store(&ctx).await?;

            let p: FolderDeleteParams = params
                .parse()
                .map_err(|e| invalid_params("connections.folders.delete", e))?;

            if connection_store
                .delete_folder(&p.id)
                .await
                .map_err(|e| definitions_store_newer_err(&e))?
            {
                Ok::<_, ErrorObjectOwned>(json!({}))
            } else {
                Err(rpc_err_data(
                    errors::FOLDER_NOT_FOUND,
                    "Folder not found",
                    json!({"id": p.id}),
                ))
            }
        },
    )?;
    Ok(())
}

// ── connection.files.* ────────────────────────────────────────────

mod file_ranges;
mod serial_line;
mod ssh_algorithms;
mod telnet_command;

/// Resolve the [`FileBrowser`] capability for a `connection.files.*` request.
///
/// Resolve the [`FileBrowser`] for a `connection.files.*` operation (#3242).
///
/// - No `connection_id`: the agent host itself.
/// - A session of this client: that session's own context, via
///   [`SessionManagerApi::session_file_browser`] — the agent host for a local
///   session, the remote host / container / FTP server / distribution for an
///   SSH, Docker, FTP or WSL session (through the backend's own browser, run in
///   the session daemon for a persistent session). The session must be running
///   and held by this client: one it detached from or another desktop took
///   over is refused with [`errors::SESSION_HELD_BY_OTHER`], so a client can
///   never reach files through a session id that is not its own — exactly as
///   for `connection.processes.*`.
/// - Otherwise a saved local/shell connection resolves to the agent host; any
///   other id is not found (it never falls back to the agent host).
///
/// Converged onto `FileBrowser`, the one file-capability trait across core,
/// desktop and agent (#2104).
async fn resolve_file_browser(
    session_manager: &Arc<dyn SessionManagerApi>,
    connection_store: &Arc<dyn ConnectionStoreApi>,
    connection_id: Option<String>,
) -> Result<Arc<dyn FileBrowser + Send + Sync>, ErrorObjectOwned> {
    let id = match connection_id {
        None => return Ok(Arc::new(LocalFileBrowser::new())),
        Some(id) => id,
    };

    match session_manager.session_file_browser(&id).await {
        Ok(browser) => return Ok(browser),
        Err(SessionProcessError::Unknown) => {}
        Err(SessionProcessError::Exited) => {
            return Err(rpc_err(
                errors::SESSION_NOT_RUNNING,
                format!("Session {id} is not running"),
            ))
        }
        Err(SessionProcessError::HeldElsewhere) => {
            return Err(rpc_err(
                errors::SESSION_HELD_BY_OTHER,
                format!("Session {id} is not held by this client; attach it first"),
            ))
        }
        Err(SessionProcessError::Unsupported(message)) => {
            return Err(rpc_err(errors::FILE_BROWSING_NOT_SUPPORTED, message))
        }
    }

    // A session manager that does not resolve session browsers (the default
    // trait method) still serves its local sessions on the agent host.
    if let Some(type_id) = session_manager.get_session_type_id(&id).await {
        return match normalize_type_id(&type_id) {
            "local" => Ok(Arc::new(LocalFileBrowser::new())),
            other => Err(rpc_err(
                errors::FILE_BROWSING_NOT_SUPPORTED,
                format!(
                    "File browsing is not supported for {other} sessions",
                    other = quote_name(&other)
                ),
            )),
        };
    }

    let connection = connection_store.get(&id).await.ok_or_else(|| {
        rpc_err(
            errors::CONNECTION_NOT_FOUND,
            format!("Connection not found: {id}"),
        )
    })?;

    match connection.session_type.as_str() {
        "local" | "shell" => Ok(Arc::new(LocalFileBrowser::new())),
        other => Err(rpc_err(
            errors::FILE_BROWSING_NOT_SUPPORTED,
            format!(
                "File browsing needs an open session for {other} connections",
                other = quote_name(&other)
            ),
        )),
    }
}

/// Resolve the [`ProcessManager`] for a process operation (#3210).
///
/// - No `connection_id`: the agent host itself.
/// - A session of this client: that session's own context, via
///   [`SessionManagerApi::session_process_manager`] — the agent host for a
///   local session, the remote host / container / distribution for an SSH,
///   Docker or WSL session. The session must be running and held by this
///   client: one it detached from or another desktop took over is refused with
///   [`errors::SESSION_HELD_BY_OTHER`], so a client can never reach processes
///   through a session id that is not its own.
/// - Otherwise a saved local/shell connection resolves to the agent host; any
///   other id is not found (it never falls back to the agent host).
async fn resolve_process_manager(
    session_manager: &Arc<dyn SessionManagerApi>,
    connection_store: &Arc<dyn ConnectionStoreApi>,
    connection_id: Option<String>,
) -> Result<Arc<dyn ProcessManager + Send + Sync>, ErrorObjectOwned> {
    let id = match connection_id {
        None => return Ok(Arc::new(LocalProcessManager::new())),
        Some(id) => id,
    };

    match session_manager.session_process_manager(&id).await {
        Ok(manager) => return Ok(manager),
        Err(SessionProcessError::Unknown) => {}
        Err(SessionProcessError::Exited) => {
            return Err(rpc_err(
                errors::SESSION_NOT_RUNNING,
                format!("Session {id} is not running"),
            ))
        }
        Err(SessionProcessError::HeldElsewhere) => {
            return Err(rpc_err(
                errors::SESSION_HELD_BY_OTHER,
                format!("Session {id} is not held by this client; attach it first"),
            ))
        }
        Err(SessionProcessError::Unsupported(message)) => {
            return Err(rpc_err(errors::PROCESS_NOT_SUPPORTED, message))
        }
    }

    let connection = connection_store.get(&id).await.ok_or_else(|| {
        rpc_err(
            errors::CONNECTION_NOT_FOUND,
            format!("Connection not found: {id}"),
        )
    })?;

    match connection.session_type.as_str() {
        "local" | "shell" => Ok(Arc::new(LocalProcessManager::new())),
        other => Err(rpc_err(
            errors::PROCESS_NOT_SUPPORTED,
            format!(
                "Process management needs an open session for {other} connections",
                other = quote_name(&other)
            ),
        )),
    }
}

fn register_processes_list(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(
        pm::CONNECTION_PROCESSES_LIST,
        |params, ctx, _ext| async move {
            let (session_manager, connection_store) = get_file_managers(&ctx).await?;

            let p: ProcessesListParams = params
                .parse()
                .map_err(|e| invalid_params("connection.processes.list", e))?;

            let manager =
                resolve_process_manager(&session_manager, &connection_store, p.connection_id)
                    .await?;

            let query = termihub_core::monitoring::ProcessListQuery {
                sort_by: p.sort_by.unwrap_or_default(),
                filter: p.filter,
            };
            manager
                .list_processes(&query)
                .await
                .map_err(map_process_error)
                .and_then(|listing| {
                    to_result_value(&ProcessesListResult {
                        processes: listing.processes,
                        ranked_by: Some(listing.ranked_by),
                        cpu_is_average: listing.cpu_is_average,
                    })
                })
        },
    )?;
    Ok(())
}

fn register_processes_kill(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(
        pm::CONNECTION_PROCESSES_KILL,
        |params, ctx, _ext| async move {
            let (session_manager, connection_store) = get_file_managers(&ctx).await?;

            let p: ProcessKillParams = params
                .parse()
                .map_err(|e| invalid_params("connection.processes.kill", e))?;

            let manager =
                resolve_process_manager(&session_manager, &connection_store, p.connection_id)
                    .await?;

            manager
                .kill_process(p.pid, p.signal)
                .await
                .map_err(map_process_error)
                .map(|()| Value::Null)
        },
    )?;
    Ok(())
}

fn register_files_list(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::CONNECTION_FILES_LIST, |params, ctx, _ext| async move {
        let (session_manager, connection_store) = get_file_managers(&ctx).await?;

        let p: FilesListParams = params
            .parse()
            .map_err(|e| invalid_params("connection.files.list", e))?;
        let paged = p.is_paged();

        let browser =
            resolve_file_browser(&session_manager, &connection_store, p.connection_id).await?;

        // A paged request gets one page and the cursor of the next (#7736),
        // each page within the listing bound.
        if paged {
            let request = termihub_core::files::PageRequest::parse(p.cursor.as_deref(), p.limit)
                .map_err(map_file_error)?;
            let page = termihub_core::files::list_page(&*browser, &p.path, request)
                .await
                .map_err(map_file_error)?;
            return to_result_value(&FilesListResult {
                entries: page.entries,
                next_cursor: page.next_cursor,
            });
        }

        // A whole-folder request goes back in one reply line, which the
        // desktop caps (#7724): a folder over the listing bound is refused as
        // too large.
        browser
            .list_dir(&p.path)
            .await
            .and_then(|entries| {
                termihub_core::files::check_listing(&entries)?;
                Ok(entries)
            })
            .map_err(map_file_error)
            .and_then(|entries| {
                to_result_value(&FilesListResult {
                    entries,
                    next_cursor: None,
                })
            })
    })?;
    Ok(())
}

fn register_files_read(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::CONNECTION_FILES_READ, |params, ctx, _ext| async move {
        let (session_manager, connection_store) = get_file_managers(&ctx).await?;

        let p: FilesReadParams = params
            .parse()
            .map_err(|e| invalid_params("connection.files.read", e))?;

        let browser =
            resolve_file_browser(&session_manager, &connection_store, p.connection_id).await?;

        // A read the lanes suite holds open; absent from a release agent.
        #[cfg(any(debug_assertions, feature = "test-hooks"))]
        crate::test_read_gate::hold(&p.path).await;

        // The whole file goes back in one reply line, which the desktop caps
        // (#7663): refuse a file over the whole-file limit before reading it,
        // and again by what was read, for a file that grew meanwhile. A
        // larger file is read with `read_range`. A backend that cannot stat
        // still reads: the check by what was read holds the limit.
        if let Ok(entry) = browser.stat(&p.path).await {
            if !entry.is_directory {
                check_whole_file_read(entry.size).map_err(map_file_error)?;
            }
        }
        let data = browser.read_file(&p.path).await.map_err(map_file_error)?;
        check_whole_file_read(data.len() as u64).map_err(map_file_error)?;
        let b64 = base64::engine::general_purpose::STANDARD;
        let size = data.len() as u64;
        to_result_value(&FilesReadResult {
            data: b64.encode(&data),
            size,
        })
    })?;
    Ok(())
}

fn register_files_write(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::CONNECTION_FILES_WRITE, |params, ctx, _ext| async move {
        let (session_manager, connection_store) = get_file_managers(&ctx).await?;

        let p: FilesWriteParams = params
            .parse()
            .map_err(|e| invalid_params("connection.files.write", e))?;

        let b64 = base64::engine::general_purpose::STANDARD;
        let data = b64
            .decode(&p.data)
            .map_err(|e| rpc_err(errors::INVALID_PARAMS, format!("Invalid base64 data: {e}")))?;
        // A write this large cannot have come in one request line (#7663);
        // the desktop sends it as `write_range` slices.
        check_whole_file_write(data.len() as u64).map_err(map_file_error)?;

        let browser =
            resolve_file_browser(&session_manager, &connection_store, p.connection_id).await?;

        browser
            .write_file(&p.path, &data)
            .await
            .map_err(map_file_error)?;
        Ok::<_, ErrorObjectOwned>(json!({}))
    })?;
    Ok(())
}

fn register_files_delete(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(
        pm::CONNECTION_FILES_DELETE,
        |params, ctx, _ext| async move {
            let (session_manager, connection_store) = get_file_managers(&ctx).await?;

            let p: FilesDeleteParams = params
                .parse()
                .map_err(|e| invalid_params("connection.files.delete", e))?;

            let browser =
                resolve_file_browser(&session_manager, &connection_store, p.connection_id).await?;

            // `FileBrowser::delete` self-detects a directory via `stat`, so the
            // wire-level `is_directory` hint (kept for protocol compatibility) is
            // advisory and no longer passed — mirroring the desktop `sftp_delete`.
            let _ = p.is_directory;
            browser.delete(&p.path).await.map_err(map_file_error)?;
            Ok::<_, ErrorObjectOwned>(json!({}))
        },
    )?;
    Ok(())
}

fn register_files_rename(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(
        pm::CONNECTION_FILES_RENAME,
        |params, ctx, _ext| async move {
            let (session_manager, connection_store) = get_file_managers(&ctx).await?;

            let p: FilesRenameParams = params
                .parse()
                .map_err(|e| invalid_params("connection.files.rename", e))?;

            let browser =
                resolve_file_browser(&session_manager, &connection_store, p.connection_id.clone())
                    .await?;

            if p.replace {
                return file_ranges::replace(browser.as_ref(), &p).await;
            }
            if p.plan {
                return Err(rpc_err(errors::INVALID_PARAMS, "plan needs replace"));
            }
            browser
                .rename(&p.old_path, &p.new_path)
                .await
                .map_err(map_file_error)?;
            Ok::<_, ErrorObjectOwned>(json!({}))
        },
    )?;
    Ok(())
}

fn register_files_stat(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::CONNECTION_FILES_STAT, |params, ctx, _ext| async move {
        let (session_manager, connection_store) = get_file_managers(&ctx).await?;

        let p: FilesStatParams = params
            .parse()
            .map_err(|e| invalid_params("connection.files.stat", e))?;

        let browser =
            resolve_file_browser(&session_manager, &connection_store, p.connection_id).await?;

        let result = browser.stat(&p.path).await.map_err(map_file_error)?;
        to_result_value(&result)
    })?;
    Ok(())
}

fn register_files_mkdir(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::CONNECTION_FILES_MKDIR, |params, ctx, _ext| async move {
        let (session_manager, connection_store) = get_file_managers(&ctx).await?;

        let p: FilesMkdirParams = params
            .parse()
            .map_err(|e| invalid_params("connection.files.mkdir", e))?;

        let browser =
            resolve_file_browser(&session_manager, &connection_store, p.connection_id).await?;

        browser.mkdir(&p.path).await.map_err(map_file_error)?;
        Ok::<_, ErrorObjectOwned>(json!({}))
    })?;
    Ok(())
}

fn register_files_set_permissions(
    module: &mut RpcModule<Mutex<HandlerState>>,
) -> anyhow::Result<()> {
    module.register_async_method(
        pm::CONNECTION_FILES_SET_PERMISSIONS,
        |params, ctx, _ext| async move {
            let (session_manager, connection_store) = get_file_managers(&ctx).await?;

            let p: FilesSetPermissionsParams = params
                .parse()
                .map_err(|e| invalid_params("connection.files.set_permissions", e))?;

            let browser =
                resolve_file_browser(&session_manager, &connection_store, p.connection_id).await?;

            browser
                .set_permissions(&p.path, p.mode)
                .await
                .map_err(map_file_error)?;
            Ok::<_, ErrorObjectOwned>(json!({}))
        },
    )?;
    Ok(())
}

fn register_files_set_owner(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(
        pm::CONNECTION_FILES_SET_OWNER,
        |params, ctx, _ext| async move {
            let (session_manager, connection_store) = get_file_managers(&ctx).await?;

            let p: FilesSetOwnerParams = params
                .parse()
                .map_err(|e| invalid_params("connection.files.set_owner", e))?;

            let browser =
                resolve_file_browser(&session_manager, &connection_store, p.connection_id).await?;

            browser
                .set_owner(&p.path, p.uid, p.gid)
                .await
                .map_err(map_file_error)?;
            Ok::<_, ErrorObjectOwned>(json!({}))
        },
    )?;
    Ok(())
}

fn register_files_create_symlink(
    module: &mut RpcModule<Mutex<HandlerState>>,
) -> anyhow::Result<()> {
    module.register_async_method(
        pm::CONNECTION_FILES_CREATE_SYMLINK,
        |params, ctx, _ext| async move {
            let (session_manager, connection_store) = get_file_managers(&ctx).await?;

            let p: FilesCreateSymlinkParams = params
                .parse()
                .map_err(|e| invalid_params("connection.files.create_symlink", e))?;

            let browser =
                resolve_file_browser(&session_manager, &connection_store, p.connection_id).await?;

            browser
                .create_symlink(&p.target, &p.link_path)
                .await
                .map_err(map_file_error)?;
            Ok::<_, ErrorObjectOwned>(json!({}))
        },
    )?;
    Ok(())
}

fn register_files_copy(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::CONNECTION_FILES_COPY, |params, ctx, _ext| async move {
        let (session_manager, connection_store) = get_file_managers(&ctx).await?;

        let p: FilesCopyParams = params
            .parse()
            .map_err(|e| invalid_params("connection.files.copy", e))?;

        let browser =
            resolve_file_browser(&session_manager, &connection_store, p.connection_id).await?;

        browser
            .copy(&p.src, &p.dest)
            .await
            .map_err(map_file_error)?;
        Ok::<_, ErrorObjectOwned>(json!({}))
    })?;
    Ok(())
}

/// `connection.files.realpath` (#5333): the real spelling of a path on the
/// agent host or inside the agent-hosted session, so the desktop's paste
/// guard sees through a symlink alias. A backend that cannot resolve answers
/// `FILE_BROWSING_NOT_SUPPORTED`, and the desktop falls back to its lexical
/// check, as it does for an older agent's "method not found".
fn register_files_realpath(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(
        pm::CONNECTION_FILES_REALPATH,
        |params, ctx, _ext| async move {
            let (session_manager, connection_store) = get_file_managers(&ctx).await?;

            let p: FilesRealpathParams = params
                .parse()
                .map_err(|e| invalid_params("connection.files.realpath", e))?;

            let browser =
                resolve_file_browser(&session_manager, &connection_store, p.connection_id).await?;

            let path = real_path(browser.as_ref(), &p.path)
                .await
                .map_err(map_file_error)?;
            to_result_value(&FilesRealpathResult { path })
        },
    )?;
    Ok(())
}

// ── connection.monitoring.* ───────────────────────────────────────

async fn resolve_monitoring_host(
    session_manager: &Arc<dyn SessionManagerApi>,
    host: &str,
) -> String {
    if let Some(type_id) = session_manager.get_session_type_id(host).await {
        if type_id == "local" {
            return "self".to_string();
        }
    }
    host.to_string()
}

/// The monitoring provider of the session `host`, for
/// `connection.monitoring.subscribe` (#3871).
///
/// `Ok(None)` when `host` is not a session of this client — it may still be a
/// saved SSH connection. A session this client does not hold is refused with
/// [`errors::SESSION_HELD_BY_OTHER`] and an exited one with
/// [`errors::SESSION_NOT_RUNNING`], exactly like `connection.processes.*`, so a
/// client never receives samples from a session that is not its own.
async fn resolve_session_monitoring(
    session_manager: &Arc<dyn SessionManagerApi>,
    host: &str,
) -> Result<Option<Arc<dyn MonitoringProvider + Send + Sync>>, ErrorObjectOwned> {
    match session_manager.session_monitoring(host).await {
        Ok(provider) => Ok(Some(provider)),
        Err(SessionProcessError::Unknown) => Ok(None),
        Err(SessionProcessError::Exited) => Err(rpc_err(
            errors::SESSION_NOT_RUNNING,
            format!("Session {host} is not running"),
        )),
        Err(SessionProcessError::HeldElsewhere) => Err(rpc_err(
            errors::SESSION_HELD_BY_OTHER,
            format!("Session {host} is not held by this client; attach it first"),
        )),
        Err(SessionProcessError::Unsupported(message)) => {
            Err(rpc_err(errors::MONITORING_ERROR, message))
        }
    }
}

fn register_monitoring_subscribe(
    module: &mut RpcModule<Mutex<HandlerState>>,
) -> anyhow::Result<()> {
    module.register_async_method(
        pm::CONNECTION_MONITORING_SUBSCRIBE,
        |params, ctx, _ext| async move {
            let (session_manager, monitoring_manager) = get_monitoring_managers(&ctx).await?;

            let p: MonitoringSubscribeParams = params
                .parse()
                .map_err(|e| invalid_params("monitoring.subscribe", e))?;

            let host = resolve_monitoring_host(&session_manager, &p.host).await;

            // An agent-hosted session is monitored through its backend's own
            // provider (#3871); any other host keeps the agent's collectors.
            if host != "self" {
                if let Some(provider) = resolve_session_monitoring(&session_manager, &host).await? {
                    monitoring_manager
                        .subscribe_provider(&host, provider, p.interval_ms)
                        .await
                        .map_err(|e| {
                            rpc_err(
                                errors::MONITORING_ERROR,
                                format!("Failed to subscribe: {e}"),
                            )
                        })?;
                    return Ok(json!({}));
                }
            }

            monitoring_manager
                .subscribe(&host, p.interval_ms)
                .await
                .map_err(|e| {
                    rpc_err(
                        errors::MONITORING_ERROR,
                        format!("Failed to subscribe: {e}"),
                    )
                })?;

            Ok::<_, ErrorObjectOwned>(json!({}))
        },
    )?;
    Ok(())
}

fn register_monitoring_unsubscribe(
    module: &mut RpcModule<Mutex<HandlerState>>,
) -> anyhow::Result<()> {
    module.register_async_method(
        pm::CONNECTION_MONITORING_UNSUBSCRIBE,
        |params, ctx, _ext| async move {
            let (session_manager, monitoring_manager) = get_monitoring_managers(&ctx).await?;

            let p: MonitoringUnsubscribeParams = params
                .parse()
                .map_err(|e| invalid_params("monitoring.unsubscribe", e))?;

            let host = resolve_monitoring_host(&session_manager, &p.host).await;
            monitoring_manager.unsubscribe(&host).await;

            Ok::<_, ErrorObjectOwned>(json!({}))
        },
    )?;
    Ok(())
}

// ── tool.* / service.* ────────────────────────────────────────────
//
// The uniform Service/Tool substrate (#2148, part of #2139). `tool.*`
// dispatches through the agent's ToolRegistry — the only way to run the
// built-in network diagnostics on an agent since the dedicated `network.*`
// methods were retired in protocol 0.12.0 (#3731). `service.*` exposes the (S1-empty) ServiceRegistry so the namespace
// exists before S2 lifts concrete services onto the agent.

fn register_tool_list(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::TOOL_LIST, |_params, ctx, _ext| async move {
        let registry = get_tool_registry(&ctx).await?;
        Ok::<_, ErrorObjectOwned>(json!({ "tools": registry.available_tools() }))
    })?;
    Ok(())
}

fn register_tool_run(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::TOOL_RUN, |params, ctx, _ext| async move {
        let registry = get_tool_registry(&ctx).await?;
        let fractional_latency = ctx.lock().await.tool_runs.fractional_latency();

        let p: Value = params.parse().map_err(|e| invalid_params("tool.run", e))?;
        let tool_id = p
            .get("toolId")
            .and_then(Value::as_str)
            .ok_or_else(|| rpc_err(errors::INVALID_PARAMS, "tool.run requires 'toolId'"))?
            .to_string();
        let tool_params = p.get("params").cloned().unwrap_or_else(|| json!({}));

        // Collect the streamed events into a single JSON-RPC response (the
        // one-shot counterpart of the streaming `tool.start`).
        let host = CollectingHost::new();
        let result = registry
            .run(
                &tool_id,
                tool_params,
                host.clone(),
                CancellationToken::new(),
            )
            .await
            .map_err(tool_run_error)?;

        let mut events = host.take();
        // Progress reports (#9210) only mean something live; a collected
        // response keeps exactly the events an older desktop parses.
        events.retain(|e| e.kind != PROGRESS_EVENT_KIND);
        if !fractional_latency {
            // An older desktop parses `latencyMs` as an integer (#4542).
            round_events_for_legacy_client(&mut events);
        }
        Ok::<_, ErrorObjectOwned>(json!({ "events": events, "result": result }))
    })?;
    Ok(())
}

/// The error of a failed `tool.run`: `INTERNAL_ERROR` with the tool's
/// message, and — from protocol 0.50.0 (#6846) — the failure's machine slug in
/// `data.tool_failure` when it has one, so the desktop types a DNS, timeout,
/// unreachable or permission failure without reading the message.
fn tool_run_error(e: termihub_core::tool::ToolError) -> ErrorObjectOwned {
    match e.code() {
        Some(code) => rpc_err_data(
            errors::INTERNAL_ERROR,
            e.to_string(),
            termihub_core::protocol::errors::ToolErrorData::for_code(code),
        ),
        None => rpc_err(errors::INTERNAL_ERROR, e.to_string()),
    }
}

/// `tool.start` (#3353): launch a streaming run and return at once. Events
/// arrive as `tool.event` notifications and the run ends with one `tool.done`.
fn register_tool_start(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::TOOL_START, |params, ctx, _ext| async move {
        let (registry, tool_runs) = {
            let s = ctx.lock().await;
            if !s.initialized {
                return Err(not_initialized());
            }
            (s.tool_registry.clone(), s.tool_runs.clone())
        };
        let p: ToolStartParams = params
            .parse()
            .map_err(|e| invalid_params("tool.start", e))?;
        let run_id = p.run_id.clone();
        tool_runs
            .start(registry, p.run_id, p.tool_id, p.params)
            .map_err(|e| {
                let code = match e {
                    StartError::InvalidRunId => errors::INVALID_PARAMS,
                    _ => errors::TOOL_RUN_REJECTED,
                };
                rpc_err(code, e.to_string())
            })?;
        to_result_value(&ToolStartResult { run_id })
    })?;
    Ok(())
}

/// `tool.cancel` (#3353): signal a streaming run to stop. Idempotent.
fn register_tool_cancel(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::TOOL_CANCEL, |params, ctx, _ext| async move {
        let tool_runs = {
            let s = ctx.lock().await;
            if !s.initialized {
                return Err(not_initialized());
            }
            s.tool_runs.clone()
        };
        let p: ToolCancelParams = params
            .parse()
            .map_err(|e| invalid_params("tool.cancel", e))?;
        to_result_value(&ToolCancelResult {
            cancelled: tool_runs.cancel(&p.run_id),
        })
    })?;
    Ok(())
}

// ── ssh.keyboard_interactive.* (#3375) ──────────────────────────────

/// `ssh.keyboard_interactive.respond`: the desktop's answer (or cancel) for a
/// relayed prompt round. The transport loop dispatches it even while the
/// `connection.create` waiting on it is in flight, and never logs it.
fn register_ssh_keyboard_interactive_respond(
    module: &mut RpcModule<Mutex<HandlerState>>,
) -> anyhow::Result<()> {
    module.register_async_method(
        pm::SSH_KEYBOARD_INTERACTIVE_RESPOND,
        |params, ctx, _ext| async move {
            let hub = {
                let s = ctx.lock().await;
                if !s.initialized {
                    return Err(not_initialized());
                }
                s.ki_binding.hub()
            };
            // Deliberately not `invalid_params(.., e)`: a parse error message
            // could echo the secret-bearing params.
            let p: KbdInteractiveRespondParams = params.parse().map_err(|_| {
                rpc_err(
                    errors::INVALID_PARAMS,
                    "Invalid params for ssh.keyboard_interactive.respond",
                )
            })?;
            let reply = p
                .responses
                .map(|r| r.into_iter().map(zeroize::Zeroizing::new).collect());
            to_result_value(&KbdInteractiveRespondResult {
                accepted: hub.respond(&p.request_id, reply),
            })
        },
    )?;
    Ok(())
}

fn register_service_list(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::SERVICE_LIST, |_params, ctx, _ext| async move {
        let registry = get_service_registry(&ctx).await?;
        Ok::<_, ErrorObjectOwned>(json!({ "services": registry.available_services() }))
    })?;
    Ok(())
}

// ── service.start/stop/status (agent-hosted embedded servers, #2192) ─
//
// The agent runs the embedded server's listen socket; the desktop keeps only
// control. `service.start` creates the server from the `ServiceRegistry` by
// `service_id` and starts it under the desktop-chosen `instance_id`;
// `service.stop` tears it down; `service.status` reports its streamed status.

fn register_service_start(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::SERVICE_START, |params, ctx, _ext| async move {
        let registry = get_service_registry(&ctx).await?;
        let p: ServiceStartParams = params
            .parse()
            .map_err(|e| invalid_params("service.start", e))?;
        let config = p.config.clone();
        let snapshot = registry
            .start(&p.instance_id, &p.service_id, p.config)
            .await
            .map_err(|e| service_start_err(&p.service_id, &config, e))?;
        to_result_value(&ServiceStartResult {
            status: snapshot.status,
            state: snapshot.state,
        })
    })?;
    Ok(())
}

/// The error of a `service.start` that failed with `e`. Stopped while it
/// started (#7429): cancelled, not failed. An embedded server that cannot
/// listen here says why in `data.cause` (protocol 0.69.0, #10161): its port is
/// taken, needs administrator rights, or its address is gone; a taken or
/// privileged port names a port free instead in `data.free_port` (protocol
/// 0.65.0, #9051). A taken port keeps the code and message it had.
fn service_start_err(
    service_id: &str,
    config: &Value,
    e: termihub_core::service::ServiceError,
) -> ErrorObjectOwned {
    service_start_err_probed(
        service_id,
        config,
        e,
        termihub_core::embedded_servers::service::EmbeddedServerService::bind_error,
    )
}

/// [`service_start_err`] with `probe` saying why the server of a config cannot
/// listen now, so a test can make the OS errors no test can provoke (#10161).
fn service_start_err_probed(
    service_id: &str,
    config: &Value,
    e: termihub_core::service::ServiceError,
    probe: impl FnOnce(
        &termihub_core::embedded_servers::config::EmbeddedServerConfig,
    ) -> Option<std::io::Error>,
) -> ErrorObjectOwned {
    use termihub_core::embedded_servers::config::EmbeddedServerConfig;
    use termihub_core::embedded_servers::service::{
        EmbeddedServerService, SERVICE_ID_FTP, SERVICE_ID_HTTP, SERVICE_ID_TFTP,
    };
    use termihub_core::util::service_cause::{says_port_in_use, ServiceCause};
    if let termihub_core::service::ServiceError::Cancelled(_) = e {
        return rpc_err(errors::REQUEST_CANCELLED, e.to_string());
    }
    let message = e.to_string();
    let embedded = [SERVICE_ID_HTTP, SERVICE_ID_FTP, SERVICE_ID_TFTP].contains(&service_id);
    let Some(config) = embedded
        .then(|| serde_json::from_value::<EmbeddedServerConfig>(config.clone()).ok())
        .flatten()
    else {
        return rpc_err(errors::SERVICE_START_FAILED, message);
    };
    if says_port_in_use(&message) {
        return rpc_err_data(
            errors::SERVICE_START_FAILED,
            message,
            termihub_core::protocol::errors::PortInUseErrorData::for_cause(
                ServiceCause::PortInUse,
                EmbeddedServerService::free_port_instead(&config),
            ),
        );
    }
    probe(&config)
        .and_then(|bind| {
            bind_failure_err(
                errors::SERVICE_START_FAILED,
                &config.bind_host,
                config.port,
                &bind,
                |cause| match cause {
                    ServiceCause::PortPrivileged => {
                        EmbeddedServerService::unprivileged_port_instead(&config)
                    }
                    _ => EmbeddedServerService::free_port_instead(&config),
                },
            )
        })
        .unwrap_or_else(|| rpc_err(errors::SERVICE_START_FAILED, message))
}

/// The error with `code` of a start whose listener on `host`:`port` could not
/// open with `bind`, when a row has a remedy for it (#9051, #10161): in the
/// words a desktop uses for this computer, which here is the agent's machine,
/// with the cause and the port `free_port` finds instead in its `data`. One
/// reading for tunnels and embedded servers alike. `None` for any other
/// failure, which keeps its own words.
fn bind_failure_err(
    code: i64,
    host: &str,
    port: u16,
    bind: &std::io::Error,
    free_port: impl FnOnce(termihub_core::util::service_cause::ServiceCause) -> Option<u16>,
) -> Option<ErrorObjectOwned> {
    use termihub_core::util::service_cause::{
        bind_failure_cause, bind_failure_offers_port, bind_failure_reason,
    };
    let cause = bind_failure_cause(bind, port)?;
    let message = bind_failure_reason(cause, host, port)?;
    let free = bind_failure_offers_port(cause)
        .then(|| free_port(cause))
        .flatten();
    Some(rpc_err_data(
        code,
        message,
        termihub_core::protocol::errors::PortInUseErrorData::for_cause(cause, free),
    ))
}

fn register_service_stop(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::SERVICE_STOP, |params, ctx, _ext| async move {
        let registry = get_service_registry(&ctx).await?;
        let p: ServiceStopParams = params
            .parse()
            .map_err(|e| invalid_params("service.stop", e))?;
        let stopped = registry.stop(&p.instance_id).await;
        to_result_value(&ServiceStopResult { stopped })
    })?;
    Ok(())
}

// ── service.pause/resume (in-place agent-hosted monitor pause, #2607) ─
//
// The generic `service.*` RPC gained a pause verb so an agent-hosted monitor can
// pause **in place** — the instance stays hosted, its poll body is suspended —
// instead of the stop-and-relist the desktop had to do without it. A service with
// no pause concept (the embedded servers) treats it as a no-op.

fn register_service_pause(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::SERVICE_PAUSE, |params, ctx, _ext| async move {
        let registry = get_service_registry(&ctx).await?;
        let p: ServicePauseParams = params
            .parse()
            .map_err(|e| invalid_params("service.pause", e))?;
        let paused = registry
            .pause(&p.instance_id)
            .await
            .map_err(|e| rpc_err(errors::INTERNAL_ERROR, e.to_string()))?;
        to_result_value(&ServicePauseResult { paused })
    })?;
    Ok(())
}

fn register_service_resume(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::SERVICE_RESUME, |params, ctx, _ext| async move {
        let registry = get_service_registry(&ctx).await?;
        let p: ServiceResumeParams = params
            .parse()
            .map_err(|e| invalid_params("service.resume", e))?;
        let resumed = registry
            .resume(&p.instance_id)
            .await
            .map_err(|e| rpc_err(errors::INTERNAL_ERROR, e.to_string()))?;
        to_result_value(&ServiceResumeResult { resumed })
    })?;
    Ok(())
}

fn register_service_status(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::SERVICE_STATUS, |params, ctx, _ext| async move {
        let registry = get_service_registry(&ctx).await?;
        let p: ServiceStatusParams = params
            .parse()
            .map_err(|e| invalid_params("service.status", e))?;
        let result = match registry.status(&p.instance_id).await {
            Some(snapshot) => ServiceStatusResult {
                running: true,
                status: Some(snapshot.status),
                state: snapshot.state,
            },
            None => ServiceStatusResult {
                running: false,
                status: None,
                state: None,
            },
        };
        to_result_value(&result)
    })?;
    Ok(())
}

// ── embedded_server.activity / clear_activity (#3453) ─────────────
//
// An agent-hosted embedded server records its access log + detailed stats on
// the agent; these let the desktop read (incrementally, by `sinceSeq`) and
// clear them. Advertised by the `embeddedServerActivity` capability. The
// snapshot is the core `ActivitySnapshot` — no passwords / query strings.

fn register_embedded_server_activity(
    module: &mut RpcModule<Mutex<HandlerState>>,
) -> anyhow::Result<()> {
    module.register_async_method(
        pm::EMBEDDED_SERVER_ACTIVITY,
        |params, ctx, _ext| async move {
            let registry = get_service_registry(&ctx).await?;
            let p: EmbeddedServerActivityParams = params
                .parse()
                .map_err(|e| invalid_params("embedded_server.activity", e))?;
            let activity = registry.activity(&p.server_id, p.since_seq).await;
            to_result_value(&EmbeddedServerActivityResult { activity })
        },
    )?;
    Ok(())
}

fn register_embedded_server_clear_activity(
    module: &mut RpcModule<Mutex<HandlerState>>,
) -> anyhow::Result<()> {
    module.register_async_method(
        pm::EMBEDDED_SERVER_CLEAR_ACTIVITY,
        |params, ctx, _ext| async move {
            let registry = get_service_registry(&ctx).await?;
            let p: EmbeddedServerClearActivityParams = params
                .parse()
                .map_err(|e| invalid_params("embedded_server.clear_activity", e))?;
            let cleared = registry.clear_activity(&p.server_id, p.up_to_seq).await;
            to_result_value(&EmbeddedServerClearActivityResult { cleared })
        },
    )?;
    Ok(())
}

// ── tunnel.* (agent-hosted forwarding, #2185) ──────────────────────
//
// The agent runs the SSH client and the listen socket; the desktop keeps only
// control. `tunnel.start` opens the SSH session and binds the forwarder here;
// `tunnel.stop` tears it down; `tunnel.status` reports live stats. Endpoint
// semantics: `docs/architecture/services.md#tunnel-endpoints`.

/// A failed `tunnel.start`, with what failed under the agent's own words
/// ("agent SSH connect for tunnel failed: Authentication failed"), so the desktop
/// can say it in its row (#6217).
///
/// A listen port here (`-L`, `-D`) that could not open reads as it does for an
/// embedded server: taken, privileged or an address gone, with the cause in
/// `data.cause` (protocol 0.69.0, #10161) and a port free instead in
/// `data.free_port` (protocol 0.65.0, #9051).
fn tunnel_start_err(error: &anyhow::Error, forward: &TunnelForwardSpec) -> ErrorObjectOwned {
    use termihub_core::util::service_cause::{
        bind_failure_cause, next_free_tcp_port, unprivileged_free_tcp_port, ServiceCause,
    };
    let listener = match forward {
        TunnelForwardSpec::Local(forward) => Some((&forward.local_host, forward.local_port)),
        TunnelForwardSpec::Dynamic(forward) => Some((&forward.local_host, forward.local_port)),
        // The SSH server listens for `-R`; its refusal says so itself.
        TunnelForwardSpec::Remote(_) => None,
    };
    listener
        .and_then(|(host, port)| {
            let bind = error
                .chain()
                .filter_map(|cause| cause.downcast_ref::<std::io::Error>())
                .find(|io| bind_failure_cause(io, port).is_some())?;
            bind_failure_err(
                errors::TUNNEL_START_FAILED,
                host,
                port,
                bind,
                |cause| match cause {
                    ServiceCause::PortPrivileged => unprivileged_free_tcp_port(host, port),
                    _ => next_free_tcp_port(host, port),
                },
            )
        })
        .unwrap_or_else(|| rpc_err(errors::TUNNEL_START_FAILED, format!("{error:#}")))
}

fn register_tunnel_start(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::TUNNEL_START, |params, ctx, _ext| async move {
        let registry = get_tunnel_registry(&ctx).await?;
        let p: TunnelStartParams = params
            .parse()
            .map_err(|e| invalid_params("tunnel.start", e))?;

        let outcome = match &p.forward {
            TunnelForwardSpec::Local(forward) => registry
                .start_local(&p.tunnel_id, &p.ssh_config, forward)
                .await
                .map_err(|e| tunnel_start_err(&e, &p.forward))?,
            TunnelForwardSpec::Remote(forward) => registry
                .start_remote(&p.tunnel_id, &p.ssh_config, forward)
                .await
                .map_err(|e| tunnel_start_err(&e, &p.forward))?,
            TunnelForwardSpec::Dynamic(forward) => registry
                .start_dynamic(&p.tunnel_id, &p.ssh_config, forward)
                .await
                .map_err(|e| tunnel_start_err(&e, &p.forward))?,
        };

        to_result_value(&TunnelStartResult {
            bound_address: outcome.bound_address,
            reachable_from: outcome.reachable_from,
        })
    })?;
    Ok(())
}

fn register_tunnel_stop(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::TUNNEL_STOP, |params, ctx, _ext| async move {
        let registry = get_tunnel_registry(&ctx).await?;
        let p: TunnelStopParams = params
            .parse()
            .map_err(|e| invalid_params("tunnel.stop", e))?;
        let stopped = registry.stop(&p.tunnel_id).await;
        to_result_value(&TunnelStopResult { stopped })
    })?;
    Ok(())
}

fn register_tunnel_status(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::TUNNEL_STATUS, |params, ctx, _ext| async move {
        let registry = get_tunnel_registry(&ctx).await?;
        let p: TunnelStatusParams = params
            .parse()
            .map_err(|e| invalid_params("tunnel.status", e))?;
        let result = match registry.status(&p.tunnel_id).await {
            Some(snapshot) => TunnelStatusResult {
                running: true,
                stats: Some(snapshot.stats),
                bound_address: Some(snapshot.bound_address),
                reachable_from: Some(snapshot.reachable_from),
            },
            None => TunnelStatusResult {
                running: false,
                stats: None,
                bound_address: None,
                reachable_from: None,
            },
        };
        to_result_value(&result)
    })?;
    Ok(())
}

// ── health.check / agent.* ────────────────────────────────────────

fn register_health_check(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::HEALTH_CHECK, |_params, ctx, _ext| async move {
        let (session_manager, uptime) = {
            let s = ctx.lock().await;
            if !s.initialized {
                return Err(not_initialized());
            }
            (s.session_manager.clone(), s.start_time.elapsed().as_secs())
        };

        let active = session_manager.active_count().await;
        to_result_value(&HealthCheckResult {
            status: "ok".to_string(),
            uptime_secs: uptime,
            active_sessions: active,
        })
    })?;
    Ok(())
}

fn register_agent_shutdown(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::AGENT_SHUTDOWN, |params, ctx, _ext| async move {
        let (session_manager, monitoring_manager, service_registry, tunnel_registry, shutdown_flag) = {
            let s = ctx.lock().await;
            if !s.initialized {
                return Err(not_initialized());
            }
            (
                s.session_manager.clone(),
                s.monitoring_manager.clone(),
                s.service_registry.clone(),
                s.tunnel_registry.clone(),
                s.shutdown_flag.clone(),
            )
        };

        let _p: AgentShutdownParams = params
            .parse()
            .map_err(|e| invalid_params("agent.shutdown", e))?;

        let detached = session_manager.active_count().await;
        monitoring_manager.shutdown().await;
        // Tear down any agent-hosted embedded servers so no listen socket
        // outlives the agent (#2192).
        service_registry.stop_all().await;
        // Tear down any agent-hosted tunnels so no forwarder / SSH session
        // outlives the agent (#2185).
        tunnel_registry.stop_all().await;
        shutdown_flag.store(true, Ordering::Release);

        to_result_value(&AgentShutdownResult {
            detached_sessions: detached,
        })
    })?;
    Ok(())
}

fn register_agent_settings_update(
    module: &mut RpcModule<Mutex<HandlerState>>,
) -> anyhow::Result<()> {
    module.register_async_method(pm::AGENT_SETTINGS_UPDATE, |params, ctx, _ext| async move {
        // Init check before params parse (protocol: NOT_INITIALIZED takes priority).
        // A second lock below applies the settings — initialized is monotone so
        // there is no TOCTOU hazard.
        check_initialized(&ctx).await?;

        let p: AgentSettingsUpdateParams = params
            .parse()
            .map_err(|e| invalid_params("agent.settingsUpdate", e))?;

        let session_manager = {
            let mut s = ctx.lock().await;
            s.agent_settings = p.settings.clone();
            crate::log_control::apply(&p.settings);
            s.session_manager.clone()
        };

        session_manager
            .set_persistent_buffer_size_bytes(mb_to_bytes(
                p.settings.persistent_scrollback_buffer_size_mb,
            ))
            .await;

        Ok::<_, ErrorObjectOwned>(json!({"applied": true}))
    })?;
    Ok(())
}

/// Map a deferred-update failure onto its JSON-RPC error.
///
/// Shared by `agent.request_deferred_update` and `agent.request_update`: both
/// end in the same apply call, so they must fail identically — a coordinated
/// update that reported a missing binary differently from a deferred one would
/// be a difference with no meaning behind it.
fn map_deferred_update_error(e: DeferredUpdateError) -> ErrorObjectOwned {
    match e {
        DeferredUpdateError::BinaryNotFound(path) => rpc_err(
            errors::INVALID_PARAMS,
            format!("Update binary not found: {path}"),
        ),
        DeferredUpdateError::NoPendingUpdate => {
            rpc_err(errors::INVALID_PARAMS, "No pending update to apply")
        }
        DeferredUpdateError::ApplyFailed(err) => rpc_err(
            errors::DEFERRED_UPDATE_FAILED,
            format!("Failed to apply update: {err:#}"),
        ),
        // #3213: a dedicated code so the desktop can tell "this update
        // is not a genuine signed termiHub build" apart from a swap/exec failure.
        DeferredUpdateError::SignatureRejected(err) => rpc_err(
            errors::UPDATE_SIGNATURE_REJECTED,
            format!("Update signature rejected: {err}"),
        ),
        // #3213: a refused downgrade gets its own code too.
        DeferredUpdateError::DowngradeRefused(err) => rpc_err(
            errors::UPDATE_DOWNGRADE_REFUSED,
            format!("Update refused by the downgrade policy: {err}"),
        ),
    }
}

/// Authorize an update RPC beyond the `initialized` flag
/// (#3213), under the handler lock. Fails closed:
///
/// 1. The caller must present this agent instance's update auth token. A
///    handler with no token configured refuses every update.
/// 2. A `pinned_version` (a matched-downgrade request) must equal the
///    requesting desktop's own `client_version` from `initialize`.
///
/// Runs before anything is staged; the binary's own version is checked against
/// the pin later, once its signature has been verified.
fn authorize_update(
    s: &HandlerState,
    auth_token: Option<&UpdateAuthToken>,
    pinned_version: Option<&str>,
) -> Result<(), ErrorObjectOwned> {
    let authorized = s
        .update_auth
        .get()
        .is_some_and(|auth| auth.verify(auth_token));
    if !authorized {
        warn!("Refused an agent update request: missing or invalid update auth token");
        return Err(rpc_err(
            errors::UPDATE_UNAUTHORIZED,
            "Update refused: missing or invalid update auth token (read it from the file \
             advertised as update_auth_token_path in initialize)",
        ));
    }
    if let Some(pinned) = pinned_version {
        let desktop_version = s
            .client_registry
            .get(&s.client_id)
            .map(|c| c.client_version);
        check_pin_matches_desktop(pinned, desktop_version.as_deref())
            .map_err(|e| map_deferred_update_error(DeferredUpdateError::DowngradeRefused(e)))?;
    }
    Ok(())
}

/// How long the agent tells other hosts it expects to be unavailable.
///
/// The apply is an exec-replace of an already-staged, already-verified binary —
/// no download, no unpack — so the honest figure is "a few seconds". Advertised
/// only so the notice can show restart progress; nothing waits on it.
const ESTIMATED_RESTART_SECS: u64 = 5;

/// `agent.request_update` — a coordinated update (#1351).
///
/// Tells every *other* host on this machine that an update is coming, gives them
/// [`ACK_TIMEOUT`] to disconnect cleanly, then hands the actual swap to the same
/// deferred-apply path as `agent.request_deferred_update`. The coordination is
/// the whole difference: the deferred RPC cuts other hosts off without warning,
/// this one asks first.
///
/// It still never interrupts an active session — that guarantee comes from the
/// shared apply path, not from here.
fn register_agent_request_update(
    module: &mut RpcModule<Mutex<HandlerState>>,
) -> anyhow::Result<()> {
    module.register_async_method(pm::AGENT_REQUEST_UPDATE, |params, ctx, _ext| async move {
        let p: AgentRequestUpdateParams = params
            .parse()
            .map_err(|e| invalid_params("agent.request_update", e))?;

        let (session_manager, client_id, registry, requested_by_version) = {
            let s = ctx.lock().await;
            if !s.initialized {
                return Err(not_initialized());
            }
            // #3213: token + matched-pin gate, before the
            // courtesy broadcast — an unauthorized caller must not even be able
            // to make other hosts disconnect.
            authorize_update(&s, p.auth_token.as_ref(), p.pinned_version.as_deref())?;
            // The requester's own version, for the notice's "being updated by
            // …" line. It is in this worker's own registry because `initialize`
            // put it there, so no host-wide round trip is needed.
            let version = s
                .client_registry
                .get(&s.client_id)
                .map(|c| c.client_version)
                .unwrap_or_else(|| "unknown".to_string());
            (
                s.session_manager.clone(),
                s.client_id.clone(),
                s.registry_client.get().cloned(),
                version,
            )
        };

        let timeout = p
            .ack_timeout_secs
            .map(Duration::from_secs)
            .unwrap_or(ACK_TIMEOUT);

        // No registry handle at all (a unit-test handler, or a worker whose
        // transport never wired one) is the same situation as a registry that
        // cannot answer: no host-wide view, so proceed un-notified as pre-#1351
        // did rather than block an update on absent infrastructure.
        let outcome = match registry {
            Some(registry) => {
                let notification = BroadcastEnvelope {
                    origin_client_id: client_id.clone(),
                    method: AGENT_UPDATE_PENDING.to_string(),
                    params: serde_json::to_value(UpdatePendingNotification {
                        requested_by_version,
                        estimated_restart_secs: ESTIMATED_RESTART_SECS,
                    })
                    .unwrap_or_else(|_| json!({})),
                };
                coordinate_update(registry.as_ref(), &client_id, notification, timeout).await
            }
            None => {
                debug!("Coordinated update: no registry handle on this worker; proceeding");
                CoordinationOutcome::NoHostView
            }
        };

        // Coordination is a courtesy, not a gate: every outcome proceeds. What
        // differs is only what we can report about the hosts we were waiting on.
        let apply = session_manager
            .request_deferred_update(
                p.binary_path,
                p.version,
                p.expected_sha256,
                p.signature,
                p.pinned_version,
            )
            .await
            .map_err(map_deferred_update_error)?;

        let (applied, active_sessions) = match apply {
            DeferredUpdateOutcome::Applying => (true, 0),
            DeferredUpdateOutcome::Deferred { active_sessions } => (false, active_sessions),
        };

        let remaining_clients = match &outcome {
            CoordinationOutcome::TimedOut { remaining, .. } => remaining.clone(),
            _ => Vec::new(),
        };

        Ok::<_, ErrorObjectOwned>(
            serde_json::to_value(AgentRequestUpdateResult {
                applied,
                active_sessions,
                notified_clients: outcome.notified(),
                all_acked: outcome.all_acked(),
                remaining_clients,
            })
            .unwrap_or_else(|_| json!({})),
        )
    })?;
    Ok(())
}

/// `agent.request_deferred_update` — stage/apply a deferred agent update (#1352).
///
/// Records the update and applies it immediately when the agent is idle (0
/// sessions); otherwise it is deferred until the last session disconnects.
/// Active sessions are never interrupted.
fn register_agent_request_deferred_update(
    module: &mut RpcModule<Mutex<HandlerState>>,
) -> anyhow::Result<()> {
    module.register_async_method(
        pm::AGENT_REQUEST_DEFERRED_UPDATE,
        |params, ctx, _ext| async move {
            check_initialized(&ctx).await?;

            let p: AgentRequestDeferredUpdateParams = params
                .parse()
                .map_err(|e| invalid_params("agent.request_deferred_update", e))?;

            // #3213: token + matched-pin gate.
            let session_manager = {
                let s = ctx.lock().await;
                authorize_update(&s, p.auth_token.as_ref(), p.pinned_version.as_deref())?;
                s.session_manager.clone()
            };

            let outcome = session_manager
                .request_deferred_update(
                    p.binary_path,
                    p.version,
                    p.expected_sha256,
                    p.signature,
                    p.pinned_version,
                )
                .await
                .map_err(map_deferred_update_error)?;

            let result = match outcome {
                DeferredUpdateOutcome::Applying => AgentRequestDeferredUpdateResult {
                    applied: true,
                    active_sessions: 0,
                },
                DeferredUpdateOutcome::Deferred { active_sessions } => {
                    AgentRequestDeferredUpdateResult {
                        applied: false,
                        active_sessions,
                    }
                }
            };

            to_result_value(&result)
        },
    )?;
    Ok(())
}

/// `agent.cancel_deferred_update` — cancel the wait for a deferred update
/// (protocol 0.54.0, #7126).
///
/// The staged update is kept but put on hold, so the last session closing no
/// longer applies it; the next update request releases it. Gated like the
/// other update RPCs: `initialize` plus this instance's update auth
/// token, since it decides whether the agent restarts.
fn register_agent_cancel_deferred_update(
    module: &mut RpcModule<Mutex<HandlerState>>,
) -> anyhow::Result<()> {
    module.register_async_method(
        pm::AGENT_CANCEL_DEFERRED_UPDATE,
        |params, ctx, _ext| async move {
            check_initialized(&ctx).await?;

            let p: AgentCancelDeferredUpdateParams = params
                .parse()
                .map_err(|e| invalid_params("agent.cancel_deferred_update", e))?;

            let session_manager = {
                let s = ctx.lock().await;
                authorize_update(&s, p.auth_token.as_ref(), None)?;
                s.session_manager.clone()
            };

            let cancelled = session_manager.cancel_deferred_update().await;
            to_result_value(&AgentCancelDeferredUpdateResult { cancelled })
        },
    )?;
    Ok(())
}

// ── agent.list_connections ─────────────────────────────────────────

fn register_agent_list_connections(
    module: &mut RpcModule<Mutex<HandlerState>>,
) -> anyhow::Result<()> {
    module.register_async_method(
        pm::AGENT_LIST_CONNECTIONS,
        |_params, ctx, _ext| async move {
            // Read-only. Requires `initialize` first so the caller is already
            // recorded in both registries.
            let (local_registry, host_registry) = {
                let s = ctx.lock().await;
                if !s.initialized {
                    return Err(not_initialized());
                }
                (s.client_registry.clone(), s.registry_client.get().cloned())
            };

            // The host-wide set, from the registry daemon (ADR-11): every client
            // attached to this host, whether or not it holds any sessions, and
            // whether or not it is served by *this* worker process. Includes the
            // caller — the desktop-side update guard excludes its own `client_id`
            // (from `initialize`) so it is not mistaken for an "other host".
            let host_wide = match host_registry {
                Some(registry) => registry.list().await,
                None => None,
            };

            // The registry is optional infrastructure, so its absence must never
            // turn into a wrong answer. `None` means "no host-wide view" — not "no
            // clients" — and the honest fallback is this process's own client, the
            // one thing we can still say for certain. That is the pre-registry
            // behaviour, so a registry-less host degrades to exactly what it had
            // before rather than to an empty set.
            let connections: Vec<ConnectionInfo> = match host_wide {
                Some(clients) => clients
                    .into_iter()
                    .map(|c| ConnectionInfo {
                        client_id: c.client_id,
                        client: c.client,
                        client_version: c.client_version,
                        connected_since: c.connected_since,
                    })
                    .collect(),
                None => {
                    debug!("Registry unavailable; reporting this process's clients only");
                    local_registry
                        .list()
                        .into_iter()
                        .map(|c| ConnectionInfo {
                            client_id: c.client_id,
                            client: c.client,
                            client_version: c.client_version,
                            connected_since: c.connected_since.to_rfc3339(),
                        })
                        .collect()
                }
            };

            to_result_value(&ConnectionListResult { connections })
        },
    )?;
    Ok(())
}

// ── agent.crash_reports.* (#3574) ──────────────────────────────────

/// The crash-report directory the `agent.crash_reports.*` methods serve: the
/// test override when set, otherwise the agent's own (fixed, not wire-chosen)
/// `<config>/logs/crash-reports`.
async fn get_crash_dir(
    ctx: &tokio::sync::Mutex<HandlerState>,
) -> Result<PathBuf, ErrorObjectOwned> {
    let s = ctx.lock().await;
    if !s.initialized {
        return Err(not_initialized());
    }
    Ok(s.crash_dir
        .get()
        .cloned()
        .unwrap_or_else(crate::panic_hook::crash_dir))
}

/// `agent.crash_reports.list` / `agent.crash_reports.read` — let a connected
/// desktop pull this agent's own crash reports into its diagnostics bundle.
///
/// Read-only and confined to the agent's crash-report directory: the list takes
/// no params, and `read` accepts only a name the listing currently returns (no
/// path can be expressed). The reports were redacted when written; each read is
/// capped at `MAX_REMOTE_REPORT_BYTES` and the listing at `MAX_REMOTE_REPORTS`.
fn register_agent_crash_reports(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    use termihub_core::diagnostics::crash_report;

    module.register_async_method(
        pm::AGENT_CRASH_REPORTS_LIST,
        |_params, ctx, _ext| async move {
            let dir = get_crash_dir(&ctx).await?;
            let reports = tokio::task::spawn_blocking(move || crash_report::list_reports(&dir))
                .await
                .map_err(|e| rpc_err(errors::INTERNAL_ERROR, e.to_string()))?
                .into_iter()
                .filter(|r| crash_report::is_plain_report_name(&r.name))
                .take(crash_report::MAX_REMOTE_REPORTS)
                .map(|r| CrashReportSummary {
                    name: r.name,
                    size: r.size,
                })
                .collect();
            to_result_value(&CrashReportsListResult { reports })
        },
    )?;

    module.register_async_method(
        pm::AGENT_CRASH_REPORTS_READ,
        |params, ctx, _ext| async move {
            let dir = get_crash_dir(&ctx).await?;
            let p: CrashReportsReadParams = params
                .parse()
                .map_err(|e| invalid_params("agent.crash_reports.read", e))?;
            if !crash_report::is_plain_report_name(&p.name) {
                return Err(invalid_params(
                    "agent.crash_reports.read",
                    "not a crash report name",
                ));
            }
            let name = p.name.clone();
            let read = tokio::task::spawn_blocking(move || {
                // Only names in the current (capped) listing are readable.
                let listed = crash_report::list_reports(&dir)
                    .into_iter()
                    .take(crash_report::MAX_REMOTE_REPORTS)
                    .any(|r| r.name == name);
                if !listed {
                    return Err(std::io::Error::from(std::io::ErrorKind::NotFound));
                }
                crash_report::read_listed_report(&dir, &name, crash_report::MAX_REMOTE_REPORT_BYTES)
            })
            .await
            .map_err(|e| rpc_err(errors::INTERNAL_ERROR, e.to_string()))?;
            match read {
                Ok((text, truncated)) => to_result_value(&CrashReportsReadResult {
                    name: p.name,
                    text,
                    truncated,
                }),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Err(rpc_err(
                    errors::FILE_NOT_FOUND,
                    format!("no crash report named {}", p.name),
                )),
                Err(e) => Err(rpc_err(
                    errors::FILE_OPERATION_FAILED,
                    format!("could not read crash report: {e}"),
                )),
            }
        },
    )?;
    Ok(())
}

// ── agent.logs.* (#4519) ─────────────────────────────────────────────

mod agent_logs;

// ── docker.list_containers (#3424) ───────────────────────────────────

/// `docker.list_containers` — list the containers of **this host's** container
/// runtime for the desktop's Docker connection-editor picker, so an
/// agent-hosted Docker connection can pick its existing container instead of
/// typing it. The runtime is reached exactly as an agent-hosted Docker session
/// reaches it (`termihub_core::backends::docker::list_containers`). Read-only.
fn register_docker_list_containers(
    module: &mut RpcModule<Mutex<HandlerState>>,
) -> anyhow::Result<()> {
    module.register_async_method(pm::DOCKER_LIST_CONTAINERS, |params, ctx, _ext| async move {
        if !ctx.lock().await.initialized {
            return Err(not_initialized());
        }
        // No params (or `null`) means "auto-detect the runtime".
        let p: DockerListContainersParams = params
            .parse::<Option<DockerListContainersParams>>()
            .map_err(|e| invalid_params(pm::DOCKER_LIST_CONTAINERS, e))?
            .unwrap_or_default();
        let runtime = p.runtime.unwrap_or_default();
        docker_list_reply(termihub_core::backends::docker::list_containers(&runtime).await)
    })?;
    Ok(())
}

/// Map a container listing onto the `docker.list_containers` reply. An
/// unreachable runtime is an `INTERNAL_ERROR` carrying the runtime's own
/// explanation (the core's `SpawnFailed` text), which the desktop shows next
/// to the typed-name fallback.
fn docker_list_reply(
    listing: Result<
        Vec<termihub_core::backends::docker::ContainerInfo>,
        termihub_core::errors::SessionError,
    >,
) -> Result<Value, ErrorObjectOwned> {
    match listing {
        Ok(containers) => to_result_value(&DockerListContainersResult {
            containers: containers.into_iter().map(Into::into).collect(),
        }),
        Err(termihub_core::errors::SessionError::SpawnFailed(msg)) => {
            Err(rpc_err(errors::INTERNAL_ERROR, msg))
        }
        Err(other) => Err(rpc_err(errors::INTERNAL_ERROR, other.to_string())),
    }
}

// ── serial.list_ports (#5069) ────────────────────────────────────────

/// `serial.list_ports` — enumerate **this host's** serial ports afresh, so the
/// desktop's Port field of an agent-hosted serial connection follows plug /
/// unplug while it is visible (the `initialize` capability is only a snapshot).
/// Same enumeration as that snapshot, naturally sorted. Read-only; takes no
/// params (any are ignored).
fn register_serial_list_ports(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::SERIAL_LIST_PORTS, |_params, ctx, _ext| async move {
        if !ctx.lock().await.initialized {
            return Err(not_initialized());
        }
        // Enumeration touches the OS (and `/dev` on Linux): keep it off the
        // async workers, the desktop polls this every ~1.5 s.
        let (ports, details) = tokio::task::spawn_blocking(serial_ports_with_details)
            .await
            .map_err(|e| rpc_err(errors::INTERNAL_ERROR, e.to_string()))?;
        serial_list_reply(ports, details)
    })?;
    Ok(())
}

/// `host.addresses` (#6086, protocol 0.46.0): the agent host's IPv4 addresses,
/// loopback excluded, for choosing where a file server on it opens.
fn register_host_addresses(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(pm::HOST_ADDRESSES, |_params, ctx, _ext| async move {
        if !ctx.lock().await.initialized {
            return Err(not_initialized());
        }
        let addresses = tokio::task::spawn_blocking(host_addresses)
            .await
            .map_err(|e| rpc_err(errors::INTERNAL_ERROR, e.to_string()))?;
        to_result_value(&pm::HostAddressesResult { addresses })
    })?;
    Ok(())
}

/// The IPv4 addresses of this host's interfaces, loopback excluded.
fn host_addresses() -> Vec<pm::HostAddress> {
    if_addrs::get_if_addrs()
        .map(|interfaces| {
            interfaces
                .into_iter()
                .filter(|iface| !iface.is_loopback())
                .filter_map(|iface| match iface.addr.ip() {
                    std::net::IpAddr::V4(ip) => Some(pm::HostAddress {
                        name: iface.name,
                        addr: ip.to_string(),
                    }),
                    std::net::IpAddr::V6(_) => None,
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Wrap an enumeration into the `serial.list_ports` reply.
fn serial_list_reply(
    ports: Vec<String>,
    details: Vec<termihub_core::session::serial_port_info::SerialPortInfo>,
) -> Result<Value, ErrorObjectOwned> {
    to_result_value(&pm::SerialListPortsResult {
        ports,
        details: Some(details),
    })
}

/// One enumeration of this host's serial ports: the full list (`ports`) and
/// the offered ones with their devices (`details`, #6932).
fn serial_ports_with_details() -> (
    Vec<String>,
    Vec<termihub_core::session::serial_port_info::SerialPortInfo>,
) {
    use termihub_core::session::serial;
    let ports = serial::list_serial_ports();
    let details = serial::describe_serial_ports(serial::visible_serial_ports(ports.clone()));
    (ports, details)
}

// ── Capability detection ───────────────────────────────────────────

/// Well-known shell paths to probe on a Unix host (unused on Windows outside tests).
#[cfg_attr(windows, allow(dead_code))]
const SHELL_CANDIDATES: &[&str] = &[
    "/bin/bash",
    "/bin/sh",
    "/bin/zsh",
    "/usr/bin/fish",
    "/usr/bin/bash",
    "/usr/bin/zsh",
    "/usr/local/bin/bash",
    "/usr/local/bin/zsh",
    "/usr/local/bin/fish",
    "/usr/local/bin/nu",
    "/usr/bin/nu",
    "/snap/bin/nu",
    "/usr/local/bin/pwsh",
    "/usr/bin/pwsh",
    "/snap/bin/pwsh",
];

fn detect_monitoring_supported() -> bool {
    #[cfg(target_os = "linux")]
    {
        std::path::Path::new("/proc/stat").exists()
    }
    #[cfg(not(target_os = "linux"))]
    {
        true
    }
}

/// Shells offered by this host. On Windows, the shared PowerShell 7 /
/// Windows PowerShell / `%COMSPEC%` probe (#3727); elsewhere the existing
/// paths from [`SHELL_CANDIDATES`].
#[cfg(windows)]
fn detect_available_shells() -> Vec<String> {
    termihub_core::session::shell::detect_windows_shells()
}

#[cfg(not(windows))]
fn detect_available_shells() -> Vec<String> {
    SHELL_CANDIDATES
        .iter()
        .filter(|p| std::path::Path::new(p).exists())
        .map(|p| p.to_string())
        .collect()
}

/// Default hard timeout for the Docker availability probe. Kept short so a
/// hung or unresponsive Docker daemon cannot stall the `initialize` handler.
const DOCKER_PROBE_TIMEOUT: Duration = Duration::from_secs(2);

/// Environment variable to override [`DOCKER_PROBE_TIMEOUT`] (milliseconds).
const DOCKER_PROBE_TIMEOUT_ENV: &str = "TERMIHUB_DOCKER_PROBE_TIMEOUT_MS";

/// Env var that skips the Docker availability probe entirely (#2495).
///
/// When set to a truthy value the probe reports "unavailable" **without spawning
/// a `docker info` child process**. Docker container spawning is simply disabled
/// — the same outcome as a host with no Docker. Only the integration-test harness
/// opts in: `initialize` runs on every connection, so an un-skipped probe spawns
/// a `docker info` child (a heavy `CreateProcess`, up to the probe timeout) each
/// time, and across many concurrently-spawned agent processes that compounds the
/// CI-runner oversubscription behind the Windows 10060 flake. Unset in
/// production, where the real probe runs.
///
/// **Not honoured by release builds**: the env lookup is
/// only consulted under `debug_assertions` (every `cargo test` / dev build, which
/// is how the integration tests spawn the agent) or with the `test-hooks` cargo
/// feature — the same gate as the self-update test hook. A shipping
/// `cargo build --release` agent always runs the real probe, so a stray variable
/// in a user's environment can never silently hide Docker support.
const DOCKER_PROBE_SKIP_ENV: &str = "TERMIHUB_AGENT_SKIP_DOCKER_PROBE";

/// Resolve the Docker probe timeout, honouring the env override when present.
fn docker_probe_timeout() -> Duration {
    std::env::var(DOCKER_PROBE_TIMEOUT_ENV)
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .map(Duration::from_millis)
        .unwrap_or(DOCKER_PROBE_TIMEOUT)
}

/// Probe whether Docker is usable by running `<program> info`.
///
/// The `program`/`timeout` seam keeps this injectable so tests can point at a
/// missing binary without depending on a real Docker installation. Any spawn
/// failure or non-zero exit reports "unavailable" — Docker container spawning
/// is simply disabled, never a hard error that could fail `initialize`.
async fn probe_docker_available(program: &str, timeout: Duration) -> bool {
    // No console window on a Windows agent (#3814).
    let mut cmd = tokio::process::Command::from(no_window_command(program));
    cmd.arg("info");
    match run_docker_probe(cmd, timeout).await {
        Ok(()) => true,
        Err(DockerProbeFailure::TimedOut) => {
            warn!(
                "docker availability probe timed out after {timeout:?}; treating Docker as unavailable"
            );
            false
        }
        Err(e) => {
            debug!("docker availability probe for '{program}': {e}");
            false
        }
    }
}

/// Why a Docker availability probe reported "unavailable". Kept distinct from
/// the `bool` [`probe_docker_available`] returns so tests can put the actual
/// reason (e.g. the spawn error) in their assertion message.
#[derive(Debug)]
enum DockerProbeFailure {
    Spawn(std::io::Error),
    Wait(std::io::Error),
    Exit(std::process::ExitStatus),
    TimedOut,
}

impl std::fmt::Display for DockerProbeFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Spawn(e) => write!(f, "failed to spawn: {e}"),
            Self::Wait(e) => write!(f, "wait failed: {e}"),
            Self::Exit(status) => write!(f, "exited unsuccessfully: {status}"),
            Self::TimedOut => write!(f, "timed out"),
        }
    }
}

/// Run a fully built probe command, bounded by `timeout`.
///
/// Taking the [`tokio::process::Command`] (rather than a program path) is the
/// test seam: unit tests run `/bin/sh -c <body>` instead of exec'ing a freshly
/// written shim script. Exec'ing a just-written file races every other test
/// thread that forks while the file's write fd is open — the forked child
/// inherits that fd until its own exec, and Linux refuses to exec a file with
/// a writer outstanding (`ETXTBSY`, #3559).
async fn run_docker_probe(
    mut cmd: tokio::process::Command,
    timeout: Duration,
) -> Result<(), DockerProbeFailure> {
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        // Kill the probe child if this future is dropped (e.g. on timeout) so
        // a hung `docker info` cannot linger.
        .kill_on_drop(true);

    let mut child = cmd.spawn().map_err(DockerProbeFailure::Spawn)?;

    match tokio::time::timeout(timeout, child.wait()).await {
        Ok(Ok(status)) if status.success() => Ok(()),
        Ok(Ok(status)) => Err(DockerProbeFailure::Exit(status)),
        Ok(Err(e)) => Err(DockerProbeFailure::Wait(e)),
        Err(_) => {
            // Timed out — the Docker daemon is unresponsive. Kill the child and
            // treat Docker as unavailable rather than blocking `initialize`.
            let _ = child.start_kill();
            Err(DockerProbeFailure::TimedOut)
        }
    }
}

/// Whether the Docker probe is skipped: always in this crate's unit tests, else
/// when [`DOCKER_PROBE_SKIP_ENV`] opts out — in test/dev builds only (see
/// [`DOCKER_PROBE_SKIP_ENV_HONOURED`]).
///
/// Unit tests skip unconditionally (#3350): ~100 dispatch tests call
/// `initialize`, and on a host with Docker each spawned `docker info` plus
/// `docker images`, oversubscribing CI runners. No unit test depends on the
/// real probe; the probe itself is tested directly via `run_docker_probe`.
fn docker_probe_skipped() -> bool {
    cfg!(test)
        || (DOCKER_PROBE_SKIP_ENV_HONOURED
            && docker_probe_skip_from(std::env::var(DOCKER_PROBE_SKIP_ENV).ok().as_deref()))
}

/// Whether this build honours [`DOCKER_PROBE_SKIP_ENV`] at all: debug builds and
/// the `test-hooks` feature only, never a default release build.
const DOCKER_PROBE_SKIP_ENV_HONOURED: bool = cfg!(any(debug_assertions, feature = "test-hooks"));

/// Whether a [`DOCKER_PROBE_SKIP_ENV`] value opts out of the Docker probe.
///
/// Only the explicit truthy tokens skip the probe; absent or any other value
/// runs it, so production (env unset) always probes.
fn docker_probe_skip_from(raw: Option<&str>) -> bool {
    matches!(raw, Some("1") | Some("true") | Some("yes"))
}

/// Detect whether Docker is available, time-bounded so an unresponsive daemon
/// cannot block agent `initialize`.
///
/// Honours [`DOCKER_PROBE_SKIP_ENV`]: when set, reports "unavailable" without
/// spawning any child process (test-harness contention control; production runs
/// the real probe).
async fn detect_docker_available() -> bool {
    if docker_probe_skipped() {
        return false;
    }
    probe_docker_available("docker", docker_probe_timeout()).await
}

fn detect_docker_images() -> Vec<String> {
    let output = no_window_command("docker")
        .args(["images", "--format", "{{.Repository}}:{{.Tag}}"])
        .output();

    match output {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout)
            .lines()
            .filter(|line| !line.contains("<none>"))
            .map(|s| s.to_string())
            .collect(),
        _ => Vec::new(),
    }
}

/// Normalize user-facing session type names to registry type IDs.
/// The refusal of a session whose type the agent's settings turned off
/// (#9472): today only `docker`, while `enableDocker` is `false`.
fn turned_off_type_refusal(type_id: &str, docker_enabled: bool) -> Option<ErrorObjectOwned> {
    (type_id == "docker" && !docker_enabled).then(|| {
        rpc_err(
            errors::INVALID_CONFIGURATION,
            "Docker sessions are turned off in this agent's settings.".to_string(),
        )
    })
}

fn normalize_type_id(raw: &str) -> &str {
    match raw {
        "shell" => "local",
        other => other,
    }
}

/// Title for a session created without one. A shell on the agent's host is
/// a "shell session": the registry calls it `local`, but to the desktop the
/// agent is a remote machine, so "local session" misleads (#5829).
fn default_session_title(type_id: &str) -> String {
    let kind = if type_id == "local" { "shell" } else { type_id };
    format!("{kind} session")
}

// ── Tests ──────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::manager::SessionManager;
    use serde_json::json;
    use std::path::Path;

    // ── to_result_value helper tests ───────────────────────────────

    /// A type whose `Serialize` always fails, standing in for the
    /// (practically impossible) real serialization failure so we can prove the
    /// helper returns a clean error instead of panicking.
    struct AlwaysFailsToSerialize;

    impl serde::Serialize for AlwaysFailsToSerialize {
        fn serialize<S: serde::Serializer>(&self, _s: S) -> Result<S::Ok, S::Error> {
            Err(serde::ser::Error::custom("intentional serialize failure"))
        }
    }

    #[test]
    fn to_result_value_round_trips_a_normal_value() {
        // A plain result value serializes to the identical JSON the previous
        // `to_value(..).unwrap()` produced — the success path is unchanged.
        let value = to_result_value(&ServiceStopResult { stopped: true })
            .expect("normal value must serialize");
        assert_eq!(value, json!({ "stopped": true }));
    }

    #[test]
    fn to_result_value_returns_internal_error_instead_of_panicking() {
        // A serialization failure must become a JSON-RPC internal error, not a
        // panic that aborts the request-handling loop.
        let err = to_result_value(&AlwaysFailsToSerialize)
            .expect_err("failing serialize must yield an error");
        assert_eq!(err.code() as i64, errors::INTERNAL_ERROR);
        assert!(err.message().contains("Failed to serialize response"));
    }

    // ── Persistent scrollback buffer sizing ────────────────────────

    #[test]
    fn mb_to_bytes_passes_in_range_values_through_unchanged() {
        // A normal, in-range setting is honoured exactly — 1 MiB and the
        // UI-maximum 64 MiB both convert verbatim, preserving existing
        // scrollback behaviour.
        assert_eq!(mb_to_bytes(1), 1_048_576);
        assert_eq!(mb_to_bytes(64), 64 * 1_048_576);
    }

    #[test]
    fn mb_to_bytes_floors_zero_to_avoid_empty_buffer() {
        // A zero/missing value must not yield a zero-length buffer; it is
        // floored to 64 KiB.
        assert_eq!(mb_to_bytes(0), 65_536);
    }

    #[test]
    fn mb_to_bytes_clamps_absurd_wire_value_to_max() {
        // A malicious/buggy peer requesting an enormous capacity must be
        // clamped to the hard cap, not allocated verbatim.
        assert_eq!(
            mb_to_bytes(u32::MAX),
            MAX_PERSISTENT_SCROLLBACK_BUFFER_BYTES
        );
        // Any value above the cap collapses to exactly the cap.
        let over_cap_mb = (MAX_PERSISTENT_SCROLLBACK_BUFFER_BYTES / 1_048_576) as u32 + 1;
        assert_eq!(
            mb_to_bytes(over_cap_mb),
            MAX_PERSISTENT_SCROLLBACK_BUFFER_BYTES
        );
    }

    #[test]
    fn mb_to_bytes_allows_value_exactly_at_cap() {
        // The cap itself is a permitted value (boundary, not off-by-one).
        let cap_mb = (MAX_PERSISTENT_SCROLLBACK_BUFFER_BYTES / 1_048_576) as u32;
        assert_eq!(mb_to_bytes(cap_mb), MAX_PERSISTENT_SCROLLBACK_BUFFER_BYTES);
    }

    // ── Docker availability probe tests ────────────────────────────

    #[test]
    fn docker_probe_skip_only_on_truthy_tokens() {
        // The harness opt-ins skip the probe.
        assert!(docker_probe_skip_from(Some("1")));
        assert!(docker_probe_skip_from(Some("true")));
        assert!(docker_probe_skip_from(Some("yes")));
        // Absent or any other value runs the real probe (production default).
        assert!(!docker_probe_skip_from(None));
        assert!(!docker_probe_skip_from(Some("0")));
        assert!(!docker_probe_skip_from(Some("false")));
        assert!(!docker_probe_skip_from(Some("")));
    }

    /// Unit tests never spawn a real `docker info` / `docker images` child
    /// (#3350): ~100 dispatch tests call `initialize`, and on a runner
    /// with Docker installed each one spawned two docker CLI processes,
    /// oversubscribing the cores. The probe itself stays covered by the
    /// `/bin/sh -c` tests below, which call `run_docker_probe` directly.
    #[tokio::test]
    async fn docker_probe_is_skipped_in_unit_tests() {
        assert!(docker_probe_skipped());
        assert!(!detect_docker_available().await);
    }

    /// A probe command that runs `body` through `/bin/sh -c`, standing in for
    /// `docker info`. Deliberately not a shim script written to disk and exec'd:
    /// that raced concurrently forking test threads into `ETXTBSY` (#3559).
    #[cfg(unix)]
    fn sh_probe(body: &str) -> tokio::process::Command {
        let mut cmd = tokio::process::Command::new("/bin/sh");
        cmd.args(["-c", body]);
        cmd
    }

    /// A Docker binary that never responds must not stall the probe: it has to
    /// return within the configured timeout and report "unavailable".
    #[cfg(unix)]
    #[tokio::test]
    async fn probe_docker_available_times_out_on_hang() {
        let start = Instant::now();
        let outcome = run_docker_probe(sh_probe("sleep 30"), Duration::from_millis(200)).await;
        let elapsed = start.elapsed();

        assert!(
            matches!(outcome, Err(DockerProbeFailure::TimedOut)),
            "hanging docker binary must time out, got {outcome:?}"
        );
        assert!(
            elapsed < Duration::from_secs(5),
            "probe must be time-bounded, took {elapsed:?}"
        );
    }

    /// A responsive Docker binary that exits 0 reports "available" promptly.
    #[cfg(unix)]
    #[tokio::test]
    async fn probe_docker_available_reports_available_on_success() {
        let outcome = run_docker_probe(sh_probe("exit 0"), Duration::from_secs(2)).await;
        assert!(
            outcome.is_ok(),
            "successful docker probe must report available, got {outcome:?}"
        );
    }

    /// A Docker binary that exits non-zero (daemon down) reports "unavailable".
    #[cfg(unix)]
    #[tokio::test]
    async fn probe_docker_available_reports_unavailable_on_failure_exit() {
        let outcome = run_docker_probe(sh_probe("exit 1"), Duration::from_secs(2)).await;
        assert!(
            matches!(outcome, Err(DockerProbeFailure::Exit(_))),
            "failing docker probe must report unavailable, got {outcome:?}"
        );
    }

    /// A missing Docker binary (spawn failure) reports "unavailable" promptly.
    #[tokio::test]
    async fn probe_docker_available_reports_unavailable_when_not_installed() {
        let missing = format!("termihub-nonexistent-docker-{}", uuid::Uuid::new_v4());
        let start = Instant::now();
        let available = probe_docker_available(&missing, Duration::from_secs(2)).await;
        assert!(!available, "missing docker binary must report unavailable");
        assert!(
            start.elapsed() < Duration::from_secs(2),
            "spawn failure must return promptly"
        );
    }

    // ── Test helpers ───────────────────────────────────────────────

    fn make_handler() -> AgentHandler {
        let (handler, _) = make_handler_with_manager();
        handler
    }

    fn make_handler_with_manager() -> (AgentHandler, Arc<SessionManager>) {
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let tmp = std::env::temp_dir().join(format!("termihub-test-{}.json", uuid::Uuid::new_v4()));
        let conn_store = Arc::new(crate::session::definitions::ConnectionStore::new_temp(tmp));
        let registry = Arc::new(crate::registry::build_registry());
        let session_manager = Arc::new(SessionManager::new(tx.clone(), registry));
        let monitoring_manager = Arc::new(crate::monitoring::MonitoringManager::new(
            tx,
            conn_store.clone(),
        ));
        let handler = AgentHandler::new(
            session_manager.clone() as Arc<dyn SessionManagerApi>,
            conn_store as Arc<dyn ConnectionStoreApi>,
            monitoring_manager as Arc<dyn MonitoringManagerApi>,
        )
        .unwrap();
        (handler, session_manager)
    }

    async fn dispatch(handler: &AgentHandler, method: &str, params: Value, id: u64) -> Value {
        let req = serde_json::to_string(&json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
            "id": id
        }))
        .unwrap();
        let (response, _) = handler.call_raw(&req).await;
        serde_json::from_str(&response).unwrap()
    }

    fn init_params() -> Value {
        json!({
            "protocolVersion": AGENT_PROTOCOL_VERSION,
            "client": "test",
            "clientVersion": "0.1.0"
        })
    }

    async fn init_handler(handler: &AgentHandler) {
        let result = dispatch(handler, "initialize", init_params(), 1).await;
        assert!(result.get("result").is_some(), "init failed: {result}");
    }

    // ── Initialize tests ───────────────────────────────────────────

    #[tokio::test]
    async fn initialize_succeeds() {
        let handler = make_handler();
        let result = dispatch(&handler, "initialize", init_params(), 1).await;

        assert_eq!(result["result"]["protocolVersion"], AGENT_PROTOCOL_VERSION);
        assert_eq!(result["result"]["capabilities"]["maxSessions"], 20);
        let conn_types = result["result"]["capabilities"]["connectionTypes"]
            .as_array()
            .expect("connectionTypes should be an array");
        let type_ids: Vec<&str> = conn_types
            .iter()
            .map(|t| t["typeId"].as_str().unwrap())
            .collect();
        assert!(
            type_ids.contains(&"local"),
            "Expected 'local' in {type_ids:?}"
        );
        assert!(type_ids.contains(&"ssh"), "Expected 'ssh' in {type_ids:?}");
        assert!(result["result"]["capabilities"]["availableShells"]
            .as_array()
            .is_some());
        assert!(result["result"]["capabilities"]["availableSerialPorts"]
            .as_array()
            .is_some());
    }

    #[tokio::test]
    async fn initialize_rejects_incompatible_version() {
        let handler = make_handler();
        let result = dispatch(
            &handler,
            "initialize",
            json!({"protocolVersion": "1.0.0", "client": "test", "clientVersion": "1.0.0"}),
            1,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::VERSION_NOT_SUPPORTED);
    }

    #[tokio::test]
    async fn initialize_rejects_invalid_params() {
        let handler = make_handler();
        let result = dispatch(&handler, "initialize", json!({}), 1).await;
        assert_eq!(result["error"]["code"], errors::INVALID_PARAMS);
    }

    #[test]
    fn negotiate_protocol_version_picks_the_lower_compatible() {
        // Older client → negotiate down to the client's version.
        assert_eq!(
            negotiate_protocol_version("0.3.0", "0.7.0").as_deref(),
            Some("0.3.0")
        );
        // Newer client → cap at the agent's version.
        assert_eq!(
            negotiate_protocol_version("0.99.0", "0.7.0").as_deref(),
            Some("0.7.0")
        );
        // Equal → that version.
        assert_eq!(
            negotiate_protocol_version("0.7.0", "0.7.0").as_deref(),
            Some("0.7.0")
        );
        // Patch-level negotiation still applies within the same minor.
        assert_eq!(
            negotiate_protocol_version("0.7.3", "0.7.5").as_deref(),
            Some("0.7.3")
        );
    }

    #[test]
    fn negotiate_protocol_version_rejects_incompatible_or_malformed() {
        // Different major → incompatible.
        assert_eq!(negotiate_protocol_version("1.0.0", "0.7.0"), None);
        // Unparseable requests (semver requires a full MAJOR.MINOR.PATCH).
        assert_eq!(negotiate_protocol_version("", "0.7.0"), None);
        assert_eq!(negotiate_protocol_version("abc", "0.7.0"), None);
        assert_eq!(negotiate_protocol_version("0.x.0", "0.7.0"), None);
        assert_eq!(negotiate_protocol_version("0.3", "0.7.0"), None);
    }

    #[tokio::test]
    async fn initialize_negotiates_down_to_older_client_minor() {
        // A desktop speaking an older minor must get that older version back, not
        // the agent's newer one: the negotiated version is the highest version
        // both sides understand (docs/remote-protocol.md → Version Negotiation).
        let handler = make_handler();
        let result = dispatch(
            &handler,
            "initialize",
            json!({"protocolVersion": "0.3.0", "client": "test", "clientVersion": "0.1.0"}),
            1,
        )
        .await;
        assert_eq!(result["result"]["protocol_version"], "0.3.0");
    }

    #[tokio::test]
    async fn initialize_caps_newer_client_at_agent_version() {
        // A desktop newer than the agent is capped at what the agent supports.
        let handler = make_handler();
        let result = dispatch(
            &handler,
            "initialize",
            json!({"protocolVersion": "0.99.0", "client": "test", "clientVersion": "0.1.0"}),
            1,
        )
        .await;
        assert_eq!(result["result"]["protocolVersion"], AGENT_PROTOCOL_VERSION);
    }

    #[tokio::test]
    async fn initialize_returns_agent_version_for_equal_request() {
        let handler = make_handler();
        let result = dispatch(
            &handler,
            "initialize",
            json!({
                "protocolVersion": AGENT_PROTOCOL_VERSION,
                "client": "test",
                "clientVersion": "0.1.0"
            }),
            1,
        )
        .await;
        assert_eq!(result["result"]["protocolVersion"], AGENT_PROTOCOL_VERSION);
    }

    // ── ConnectionRegistry integration ─────────────────────────────
    //
    // Proves a client appears in / disappears from the per-process registry
    // across the real `initialize` (connect) and `deregister_client`
    // (disconnect) paths. The agent is a binary crate with no `[lib]` target,
    // so `tests/` integration tests can only spawn the process; this handler-
    // level test is the in-crate integration proof (a `--stdio` process is one
    // client).

    #[tokio::test]
    async fn registry_empty_before_initialize() {
        let handler = make_handler();
        assert!(
            handler.client_registry().is_empty(),
            "registry must be empty before initialize"
        );
    }

    #[tokio::test]
    async fn initialize_registers_client_in_registry() {
        let handler = make_handler();
        assert!(handler.client_registry().is_empty());

        init_handler(&handler).await;

        let clients = handler.client_registry().list();
        assert_eq!(clients.len(), 1, "one client after initialize");
        // Metadata is parsed from the `initialize` payload (see `init_params`).
        assert_eq!(clients[0].client, "test");
        assert_eq!(clients[0].client_version, "0.1.0");
        assert!(!clients[0].client_id.is_empty(), "client_id assigned");
    }

    #[tokio::test]
    async fn deregister_client_removes_from_registry_on_disconnect() {
        let handler = make_handler();
        init_handler(&handler).await;
        assert_eq!(handler.client_registry().len(), 1);

        // Simulates the transport loop calling deregister on disconnect.
        handler.deregister_client().await;

        assert!(
            handler.client_registry().is_empty(),
            "registry must be empty after the client disconnects"
        );
    }

    // ── agent.request_update (#1351) ───────────────────────────────

    /// The coordinated update is a privileged operation on a shared host; it
    /// must not be reachable before the caller has identified itself.
    #[tokio::test]
    async fn request_update_requires_initialization() {
        let handler = make_handler();

        let result = dispatch(&handler, "agent.request_update", json!({}), 1).await;

        assert_eq!(
            result["error"]["code"],
            errors::NOT_INITIALIZED,
            "uninitialized request_update must be rejected: {result}"
        );
    }

    /// A handler with no registry wired (a lone worker, or a host whose registry
    /// never came up) must still update rather than block on infrastructure it
    /// does not have — and must not claim it notified anyone.
    #[tokio::test]
    async fn request_update_without_a_registry_proceeds_and_notifies_nobody() {
        let handler = make_handler().with_update_auth(UpdateAuth::for_test("t"));
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "agent.request_update",
            json!({"authToken": "t"}),
            2,
        )
        .await;

        // No binary staged, so the apply is what fails — the point is that it
        // got as far as the apply instead of hanging for the ack window.
        assert_eq!(
            result["error"]["code"],
            errors::INVALID_PARAMS,
            "should reach the apply and report no pending update: {result}"
        );
    }

    /// A bad `binaryPath` must fail exactly as `agent.request_deferred_update`
    /// does — the two RPCs share one apply path, so they must share its errors.
    #[tokio::test]
    async fn request_update_reports_a_missing_binary_like_the_deferred_rpc() {
        let handler = make_handler().with_update_auth(UpdateAuth::for_test("t"));
        init_handler(&handler).await;

        let params = json!({"binaryPath": "/definitely/not/here/termihub-agent", "authToken": "t"});
        let coordinated = dispatch(&handler, "agent.request_update", params.clone(), 2).await;
        let deferred = dispatch(&handler, "agent.request_deferred_update", params, 3).await;

        assert_eq!(coordinated["error"]["code"], errors::INVALID_PARAMS);
        assert_eq!(
            coordinated["error"]["code"], deferred["error"]["code"],
            "coordinated and deferred must fail identically: {coordinated} vs {deferred}"
        );
    }

    #[tokio::test]
    async fn request_update_rejects_malformed_params() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "agent.request_update",
            json!({"ackTimeoutSecs": "soon"}),
            2,
        )
        .await;

        assert_eq!(result["error"]["code"], errors::INVALID_PARAMS, "{result}");
    }

    /// The RPC must be advertised, and the bump is what tells an older desktop
    /// which additive capabilities (`agent.update_pending`, the `agent.forward.*`
    /// ssh-agent relay, the `tunnel.*` agent-hosted forwarding methods, the
    /// `service.*` agent-hosted embedded servers, the `service.pause/resume`
    /// in-place monitor pause, the streaming `tool.start/cancel` runs, the
    /// SSH keyboard-interactive prompt relay, and the embedded-server access
    /// log RPC) may now arrive — and, from 0.12.0, that `network.*` is gone;
    /// 0.13.0 made the update RPCs require the auth token, 0.14.0 adds
    /// `docker.list_containers`, 0.15.0 adds its Compose fields, 0.16.0 the
    /// `connection.create` `correlation_id`, 0.17.0 `agent.forward.connect`,
    /// 0.18.0 the `connection.create` error's `data.connect_failure`, and
    /// 0.19.0 its `auth_failed` kind (#3089), 0.20.0 the
    /// `sessionProcesses` capability (#3210), and 0.21.0 the
    /// `sessionMonitoring` capability (#3871), 0.22.0 the `sessionFiles`
    /// capability (#3242), and 0.23.0 the unattended `connection.create` with
    /// its `unattendedConnect` capability (#3877).
    ///
    /// 0.24.0 made the `initialize` result envelope camelCase (#3051), and
    /// 0.25.0 added the `connection.filesOnly` notification (#4081), and
    /// 0.26.0 the ranged `connection.files.*` methods with their `fileRanges`
    /// capability (#3587), and 0.27.0 `connection.output_flow` with its
    /// `outputFlow` capability (#4416), and 0.28.0 `agent.forward.ack` with
    /// the connect window and its `forwardFlow` capability (#4284), and
    /// 0.29.0 the `hostFileAttributeOps` capability (#4601), and 0.30.0 the
    /// `write_range` exclusive create with its `fileCreateNew` capability
    /// (#4433), and 0.31.0 the `fractionalLatency` client capability (#4542),
    /// and 0.32.0 the `agent.logs.*` methods (#4519), and 0.33.0 the
    /// definition icon colour / emoji with its `definitionIconStyle`
    /// capability (#5021), and 0.34.0 `serial.list_ports` with its
    /// `serialPortRescan` capability (#5069), and 0.35.0 the `refused` /
    /// `unreachable` / `dns` connect-failure kinds (#5183), and 0.36.0
    /// `connection.files.realpath` (#5333), and 0.37.0 the
    /// `connection.reconnect` notification (#5396), and 0.38.0 the optional
    /// `end_cause` of `connection.exit` (#5732), and 0.39.0 its optional
    /// `exit_status` (#5742), and 0.40.0 its `device_gone` cause (#5783),
    /// and 0.41.0 `connection.files.truncate` with its `fileTruncate`
    /// capability (#5736),
    /// and 0.42.0 the definition `description` with its
    /// `connectionDescription` capability (#5769),
    /// and 0.43.0 the definition `last_used_at` (#5940), and 0.44.0
    /// `connection.sshAlgorithms` (#5896), and 0.45.0 the optional
    /// `replay_id` of `connection.output` and the end position of
    /// `session.getBuffer` (#5990), and 0.46.0 `host.addresses` with its
    /// `hostAddresses` capability (#6086), and 0.47.0 the optional
    /// `data.file_failure` of a file error (#6611), and 0.48.0 the optional
    /// `directory_fallback` of a `connection.create` result (#6757), and 0.49.0
    /// `connection.serialLineState` / `connection.serialLine` (#6761), and 0.50.0 the optional
    /// `errorCode` of `tool.done` and `data.tool_failure` of `tool.run` (#6846),
    /// and 0.51.0 the serial `setBaudRate` action and `state.baudRate` (#6931),
    /// and 0.52.0 the optional `details` of `serial.list_ports` (#6932),
    /// 0.53.0 the optional `waiting_for_device` of `connection.reconnect` (#7111),
    /// 0.54.0 `agent.cancel_deferred_update` (#7126), 0.55.0 session
    /// output written while a request is in flight (#7301), 0.56.0
    /// requests served side by side (#7343, #7344), 0.57.0 the
    /// replacing `connection.files.rename` with its `fileReplace`
    /// capability (#7361), 0.58.0 session-less requests ordered only
    /// with what they work on (#7365), 0.59.0 `request.cancel` with its
    /// `requestCancel` capability (#7397), 0.60.0 the `createId` of a
    /// relayed prompt round (#7409), 0.61.0 a `service.stop` that cancels
    /// a start in flight (#7429), 0.62.0 the serial `serial_advisory`
    /// (#7497), and 0.63.0 the `sshRawPaths` capability (#7946), and 0.64.0
    /// the `connection.autoLoginFailure` notification (#8761).
    /// #7497: only a serial session's port is checked for the ModemManager
    /// advisory.
    #[test]
    fn serial_port_of_reads_only_serial_settings() {
        let settings = json!({ "port": "/dev/ttyUSB0", "baudRate": 115200 });
        assert_eq!(
            serial_port_of("serial", &settings).as_deref(),
            Some("/dev/ttyUSB0")
        );
        assert_eq!(serial_port_of("local", &settings), None);
        assert_eq!(serial_port_of("serial", &json!({ "port": "" })), None);
    }

    #[tokio::test]
    async fn the_protocol_version_advertises_the_coordinated_update() {
        assert_eq!(AGENT_PROTOCOL_VERSION, "0.69.0");
    }

    /// #3051: a 0.24.0+ client gets the camelCase `initialize` envelope and
    /// none of the legacy snake_case keys.
    #[tokio::test]
    async fn initialize_answers_a_current_client_in_camel_case() {
        let handler = make_handler();
        let result = dispatch(&handler, "initialize", init_params(), 1).await;
        let r = &result["result"];
        assert_eq!(r["protocolVersion"], AGENT_PROTOCOL_VERSION);
        assert_eq!(r["agentVersion"], env!("CARGO_PKG_VERSION"));
        assert!(r["clientId"].as_str().is_some_and(|id| !id.is_empty()));
        for legacy in ["protocol_version", "agent_version", "client_id"] {
            assert!(r.get(legacy).is_none(), "unexpected {legacy} in {r}");
        }
        assert!(r["capabilities"]["maxSessions"].is_number());
    }

    /// #3051: a desktop that negotiates a pre-0.24.0 version reads only the
    /// snake_case envelope, so the agent keeps answering it in that shape.
    #[tokio::test]
    async fn initialize_answers_an_older_client_in_the_legacy_snake_case() {
        let handler = make_handler();
        let result = dispatch(
            &handler,
            "initialize",
            json!({"protocolVersion": "0.23.0", "client": "test", "clientVersion": "0.1.0"}),
            1,
        )
        .await;
        let r = &result["result"];
        assert_eq!(r["protocol_version"], "0.23.0");
        assert_eq!(r["agent_version"], env!("CARGO_PKG_VERSION"));
        assert!(r["client_id"].as_str().is_some_and(|id| !id.is_empty()));
        for camel in ["protocolVersion", "agentVersion", "clientId"] {
            assert!(r.get(camel).is_none(), "unexpected {camel} in {r}");
        }
        // The nested capabilities are camelCase in both shapes.
        assert!(r["capabilities"]["maxSessions"].is_number());
    }

    // ── agent.forward.connect (desktop port forward, #3241) ────────

    /// `agent.forward.connect` opens a TCP stream to a live target, tracks it
    /// for this client, and a client disconnect releases the target connection.
    #[tokio::test]
    async fn agent_forward_connect_opens_and_disconnect_closes_the_stream() {
        use tokio::io::AsyncReadExt;

        let target = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = target.local_addr().unwrap().port();
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "agent.forward.connect",
            json!({ "stream_id": "gfx#1", "host": "127.0.0.1", "port": port }),
            2,
        )
        .await;
        assert!(result.get("result").is_some(), "{result}");
        assert_eq!(handler.forward_streams.len(), 1);
        let (mut server, _) = target.accept().await.unwrap();

        handler.deregister_client().await;
        let mut rest = Vec::new();
        let n = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            server.read_to_end(&mut rest),
        )
        .await
        .expect("target released after the client disconnects")
        .unwrap();
        assert_eq!(n, 0);
        assert_eq!(handler.forward_streams.len(), 0);
    }

    /// An unreachable target is a typed `FORWARD_CONNECT_FAILED` naming the
    /// agent host; a missing port is invalid params.
    #[tokio::test]
    async fn agent_forward_connect_reports_unreachable_and_invalid_targets() {
        let port = {
            let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            l.local_addr().unwrap().port()
        };
        let handler = make_handler();
        init_handler(&handler).await;

        let refused = dispatch(
            &handler,
            "agent.forward.connect",
            json!({ "stream_id": "gfx#2", "host": "127.0.0.1", "port": port }),
            2,
        )
        .await;
        assert_eq!(
            refused["error"]["code"],
            errors::FORWARD_CONNECT_FAILED,
            "{refused}"
        );
        assert!(
            refused["error"]["message"]
                .as_str()
                .unwrap()
                .contains("agent host"),
            "{refused}"
        );
        assert_eq!(handler.forward_streams.len(), 0);

        let invalid = dispatch(
            &handler,
            "agent.forward.connect",
            json!({ "stream_id": "gfx#3", "host": "127.0.0.1", "port": 0 }),
            3,
        )
        .await;
        assert_eq!(
            invalid["error"]["code"],
            errors::INVALID_PARAMS,
            "{invalid}"
        );
    }

    /// #4284: a desktop that requests a window gets the one the agent grants
    /// (capped at the agent's maximum); one that does not (an older desktop)
    /// gets the old empty answer and an unbounded stream.
    #[tokio::test]
    async fn agent_forward_connect_grants_a_requested_window() {
        use termihub_core::session::forward_window::AGENT_FORWARD_WINDOW;

        let target = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = target.local_addr().unwrap().port();
        let handler = make_handler();
        init_handler(&handler).await;

        let windowed = dispatch(
            &handler,
            "agent.forward.connect",
            json!({ "stream_id": "gfx#w1", "host": "127.0.0.1", "port": port,
                    "window": u64::MAX }),
            2,
        )
        .await;
        assert_eq!(
            windowed["result"],
            json!({ "window": AGENT_FORWARD_WINDOW }),
            "{windowed}"
        );

        let legacy = dispatch(
            &handler,
            "agent.forward.connect",
            json!({ "stream_id": "gfx#w2", "host": "127.0.0.1", "port": port }),
            3,
        )
        .await;
        assert_eq!(legacy["result"], json!({}), "{legacy}");
    }

    /// #4284: `agent.forward.ack` is accepted for any stream (a stray ack for a
    /// closed stream is a no-op) and rejects malformed params.
    #[tokio::test]
    async fn agent_forward_ack_succeeds_and_validates() {
        let handler = make_handler();
        init_handler(&handler).await;

        let ok = dispatch(
            &handler,
            "agent.forward.ack",
            json!({ "stream_id": "gfx#gone", "bytes": 4096 }),
            2,
        )
        .await;
        assert!(ok.get("result").is_some(), "{ok}");

        let bad = dispatch(
            &handler,
            "agent.forward.ack",
            json!({ "stream_id": "gfx#gone" }),
            3,
        )
        .await;
        assert_eq!(bad["error"]["code"], errors::INVALID_PARAMS, "{bad}");
    }

    /// #4284: the agent advertises flow-controlled port forwards.
    #[tokio::test]
    async fn initialize_advertises_forward_flow() {
        let handler = make_handler();
        let result = dispatch(&handler, "initialize", init_params(), 1).await;
        assert_eq!(result["result"]["capabilities"]["forwardFlow"], true);
    }

    /// #4601: the agent reports which of chmod / chown / symlink its host's
    /// own file system performs — none on a Windows host, all on Unix.
    #[tokio::test]
    async fn initialize_advertises_host_file_attribute_ops() {
        let handler = make_handler();
        let result = dispatch(&handler, "initialize", init_params(), 1).await;
        let supported = cfg!(unix);
        assert_eq!(
            result["result"]["capabilities"]["hostFileAttributeOps"],
            json!({ "permissions": supported, "owner": supported, "symlink": supported })
        );
    }

    /// #4433: the agent advertises the host-level exclusive create.
    #[tokio::test]
    async fn initialize_advertises_file_create_new() {
        let handler = make_handler();
        let result = dispatch(&handler, "initialize", init_params(), 1).await;
        assert_eq!(result["result"]["capabilities"]["fileCreateNew"], true);
    }

    /// #5021: the agent advertises that it stores definition icon styles.
    #[tokio::test]
    async fn initialize_advertises_definition_icon_style() {
        let handler = make_handler();
        let result = dispatch(&handler, "initialize", init_params(), 1).await;
        assert_eq!(
            result["result"]["capabilities"]["definitionIconStyle"],
            true
        );
    }

    /// #5769: the agent advertises that it stores definition descriptions.
    #[tokio::test]
    async fn initialize_advertises_connection_description() {
        let handler = make_handler();
        let result = dispatch(&handler, "initialize", init_params(), 1).await;
        assert_eq!(
            result["result"]["capabilities"]["connectionDescription"],
            true
        );
    }

    // ── agent.forward.* (ssh-agent relay, #1727) ───────────────────

    /// A well-formed `agent.forward.data` for an unknown stream is accepted and
    /// succeeds (the relay silently drops it) — a stray frame for a closed
    /// stream must never surface an error to the desktop.
    #[tokio::test]
    async fn agent_forward_data_routes_and_succeeds() {
        let handler = make_handler();
        init_handler(&handler).await;

        let b64 = base64::engine::general_purpose::STANDARD;
        let result = dispatch(
            &handler,
            "agent.forward.data",
            json!({ "stream_id": "sess#1", "data": b64.encode(b"agent-bytes") }),
            2,
        )
        .await;

        assert!(result.get("result").is_some(), "{result}");
    }

    /// Malformed base64 in `agent.forward.data` is rejected as invalid params
    /// rather than silently mishandled.
    #[tokio::test]
    async fn agent_forward_data_rejects_bad_base64() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "agent.forward.data",
            json!({ "stream_id": "sess#1", "data": "not*base64" }),
            2,
        )
        .await;

        assert_eq!(result["error"]["code"], errors::INVALID_PARAMS, "{result}");
    }

    /// `agent.forward.close` for an unknown stream is a benign success.
    #[tokio::test]
    async fn agent_forward_close_succeeds() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "agent.forward.close",
            json!({ "stream_id": "sess#1" }),
            2,
        )
        .await;

        assert!(result.get("result").is_some(), "{result}");
    }

    // ── agent.list_connections ─────────────────────────────────────

    #[tokio::test]
    async fn initialize_returns_client_id() {
        let handler = make_handler();
        let result = dispatch(&handler, "initialize", init_params(), 1).await;
        let client_id = result["result"]["clientId"].as_str();
        assert!(
            client_id.is_some_and(|id| !id.is_empty()),
            "initialize must return a non-empty client_id, got {result}"
        );
    }

    #[tokio::test]
    async fn list_connections_reports_initialized_client() {
        let handler = make_handler();
        let init = dispatch(&handler, "initialize", init_params(), 1).await;
        let own_id = init["result"]["clientId"].as_str().unwrap().to_string();

        let result = dispatch(&handler, "agent.list_connections", json!({}), 2).await;
        let conns = result["result"]["connections"]
            .as_array()
            .expect("connections should be an array");

        assert_eq!(conns.len(), 1, "one client after initialize: {result}");
        assert_eq!(conns[0]["client_id"].as_str(), Some(own_id.as_str()));
        assert_eq!(conns[0]["client"].as_str(), Some("test"));
        assert_eq!(conns[0]["client_version"].as_str(), Some("0.1.0"));
        assert!(
            conns[0]["connected_since"].as_str().is_some(),
            "connected_since should be an ISO 8601 string"
        );
    }

    #[tokio::test]
    async fn list_connections_requires_initialization() {
        let handler = make_handler();
        let result = dispatch(&handler, "agent.list_connections", json!({}), 1).await;
        assert_eq!(result["error"]["code"], errors::NOT_INITIALIZED);
    }

    #[tokio::test]
    async fn list_connections_empty_after_disconnect() {
        let handler = make_handler();
        init_handler(&handler).await;
        handler.deregister_client().await;

        let result = dispatch(&handler, "agent.list_connections", json!({}), 2).await;
        let conns = result["result"]["connections"].as_array().unwrap();
        assert!(
            conns.is_empty(),
            "registry must be empty once the client disconnects: {result}"
        );
    }

    // ── Not-initialized gate ───────────────────────────────────────

    #[tokio::test]
    async fn methods_require_initialization() {
        let handler = make_handler();

        for method in &[
            "connection.create",
            "connection.list",
            "connection.close",
            "health.check",
            "connections.list",
            "connections.create",
            "agent.list_connections",
        ] {
            let result = dispatch(&handler, method, json!({}), 1).await;
            assert_eq!(
                result["error"]["code"],
                errors::NOT_INITIALIZED,
                "{method} should require initialization"
            );
        }
    }

    // ── Session create tests ───────────────────────────────────────

    #[tokio::test]
    async fn session_create_unknown_type() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connection.create",
            json!({"type": "unknown", "config": {}}),
            2,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::INVALID_CONFIGURATION);
    }

    #[test]
    fn default_session_title_never_calls_a_shell_local() {
        assert_eq!(default_session_title("local"), "shell session");
        assert_eq!(default_session_title("serial"), "serial session");
    }

    #[test]
    fn normalize_type_id_maps_shell_to_local() {
        assert_eq!(normalize_type_id("shell"), "local");
    }

    #[test]
    fn normalize_type_id_passes_through_known_types() {
        assert_eq!(normalize_type_id("local"), "local");
        assert_eq!(normalize_type_id("serial"), "serial");
        assert_eq!(normalize_type_id("ssh"), "ssh");
        assert_eq!(normalize_type_id("docker"), "docker");
        assert_eq!(normalize_type_id("telnet"), "telnet");
    }

    #[test]
    fn normalize_type_id_passes_through_unknown() {
        assert_eq!(normalize_type_id("unknown"), "unknown");
    }

    // ── Session list tests ─────────────────────────────────────────

    #[tokio::test]
    async fn session_list_empty() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(&handler, "connection.list", json!({}), 2).await;
        assert_eq!(result["result"]["sessions"].as_array().unwrap().len(), 0);
    }

    #[tokio::test]
    async fn session_list_after_create() {
        let (handler, mgr) = make_handler_with_manager();
        init_handler(&handler).await;

        mgr.create_stub_session("local", "test".to_string(), json!({}))
            .await
            .unwrap();

        let result = dispatch(&handler, "connection.list", json!({}), 3).await;
        let sessions = result["result"]["sessions"].as_array().unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0]["title"], "test");
    }

    /// #3369: `connection.list_host_sessions` lists sessions with their holder.
    #[tokio::test]
    async fn list_host_sessions_reports_holder() {
        let (handler, mgr) = make_handler_with_manager();
        init_handler(&handler).await;

        let snapshot = mgr
            .create_stub_session("local", "mine".to_string(), json!({}))
            .await
            .unwrap();
        mgr.attach(&snapshot.id).await.unwrap();

        let result = dispatch(&handler, "connection.list_host_sessions", json!({}), 3).await;
        let sessions = result["result"]["sessions"].as_array().unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0]["session_id"], snapshot.id.as_str());
        assert_eq!(sessions[0]["title"], "mine");
        assert_eq!(sessions[0]["holder"], "self");
        assert!(sessions[0]["created_at"].is_string());
        assert!(sessions[0]["last_activity"].is_string());
    }

    // ── Session close tests ────────────────────────────────────────

    #[tokio::test]
    async fn session_close_success() {
        let (handler, mgr) = make_handler_with_manager();
        init_handler(&handler).await;

        let snapshot = mgr
            .create_stub_session("local", "temp".to_string(), json!({}))
            .await
            .unwrap();
        let sid = snapshot.id;

        let result = dispatch(&handler, "connection.close", json!({"session_id": sid}), 3).await;
        assert!(result.get("result").is_some());

        let result = dispatch(&handler, "connection.list", json!({}), 4).await;
        assert_eq!(result["result"]["sessions"].as_array().unwrap().len(), 0);
    }

    #[tokio::test]
    async fn session_close_not_found() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connection.close",
            json!({"session_id": "nonexistent"}),
            2,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::SESSION_NOT_FOUND);
        assert_eq!(result["error"]["data"]["session_id"], "nonexistent");
    }

    // ── Health check tests ─────────────────────────────────────────

    #[tokio::test]
    async fn health_check() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(&handler, "health.check", json!({}), 2).await;
        assert_eq!(result["result"]["status"], "ok");
        assert!(result["result"]["uptime_secs"].as_u64().is_some());
        assert_eq!(result["result"]["active_sessions"], 0);
    }

    #[tokio::test]
    async fn health_check_requires_initialization() {
        let handler = make_handler();
        let result = dispatch(&handler, "health.check", json!({}), 1).await;
        assert_eq!(result["error"]["code"], errors::NOT_INITIALIZED);
    }

    // ── Session attach/detach tests ────────────────────────────────

    #[tokio::test]
    async fn session_attach_not_found() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connection.attach",
            json!({"session_id": "nonexistent"}),
            2,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::SESSION_NOT_FOUND);
    }

    /// Session id the mock session manager refuses as held by another desktop.
    const HELD_BY_PEER_SESSION_ID: &str = "held-by-peer";

    /// A plain attach refused because another desktop holds the session carries
    /// the dedicated typed code, not the generic not-found one (#3404), so the
    /// desktop can fold the tab `Evicted` without parsing the message.
    #[tokio::test]
    async fn session_attach_held_by_other_desktop_has_its_own_code() {
        let handler = make_mock_handler();
        dispatch(&handler, "initialize", init_params(), 1).await;

        let result = dispatch(
            &handler,
            "connection.attach",
            json!({"session_id": HELD_BY_PEER_SESSION_ID}),
            2,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::SESSION_HELD_BY_OTHER);
        assert_eq!(
            result["error"]["message"],
            crate::session::manager::SESSION_HELD_BY_OTHER
        );
    }

    #[test]
    fn attach_error_code_classifies_only_the_held_refusal() {
        assert_eq!(
            attach_error_code(crate::session::manager::SESSION_HELD_BY_OTHER),
            errors::SESSION_HELD_BY_OTHER
        );
        assert_eq!(
            attach_error_code("Session not found"),
            errors::SESSION_NOT_FOUND
        );
    }

    #[tokio::test]
    async fn session_detach_not_found() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connection.detach",
            json!({"session_id": "nonexistent"}),
            2,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::SESSION_NOT_FOUND);
    }

    #[tokio::test]
    async fn session_input_not_found() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connection.write",
            json!({"session_id": "nonexistent", "data": "aGVsbG8="}),
            2,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::SESSION_NOT_FOUND);
    }

    #[tokio::test]
    async fn session_input_invalid_base64() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connection.write",
            json!({"session_id": "any", "data": "!!!not-base64!!!"}),
            2,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::INVALID_PARAMS);
    }

    #[tokio::test]
    async fn session_resize_returns_success() {
        let (handler, mgr) = make_handler_with_manager();
        init_handler(&handler).await;

        let snapshot = mgr
            .create_stub_session("local", "resize-test".to_string(), json!({}))
            .await
            .unwrap();
        let sid = snapshot.id;

        let result = dispatch(
            &handler,
            "connection.resize",
            json!({"session_id": sid, "cols": 120, "rows": 40}),
            3,
        )
        .await;
        assert!(result.get("result").is_some());
    }

    #[tokio::test]
    async fn session_resize_not_found() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connection.resize",
            json!({"session_id": "nonexistent", "cols": 120, "rows": 40}),
            2,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::SESSION_NOT_FOUND);
    }

    // ── Full protocol flow integration test ────────────────────────

    /// `connection.attach` with `takeover: true` is the explicit Reclaim —
    /// it re-takes a session this worker holds, and a session no worker state
    /// knows about still fails cleanly with SESSION_NOT_FOUND.
    #[tokio::test]
    async fn connection_attach_takeover_routes_to_reclaim() {
        let (handler, mgr) = make_handler_with_manager();
        let _ = dispatch(&handler, "initialize", init_params(), 1).await;
        let snapshot = mgr
            .create_stub_session("local", "Build".to_string(), json!({}))
            .await
            .unwrap();

        let result = dispatch(
            &handler,
            "connection.attach",
            json!({"session_id": snapshot.id, "takeover": true}),
            2,
        )
        .await;
        assert!(
            result.get("result").is_some(),
            "reclaim of a held session: {result}"
        );

        let unknown = uuid::Uuid::new_v4().to_string();
        let result = dispatch(
            &handler,
            "connection.attach",
            json!({"session_id": unknown, "takeover": true}),
            3,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::SESSION_NOT_FOUND);
    }

    #[tokio::test]
    async fn full_protocol_flow() {
        let (handler, mgr) = make_handler_with_manager();

        // 1. Initialize
        let result = dispatch(&handler, "initialize", init_params(), 1).await;
        assert_eq!(result["result"]["protocolVersion"], AGENT_PROTOCOL_VERSION);

        // 2. Create a stub session
        let snapshot = mgr
            .create_stub_session("local", "Build".to_string(), json!({}))
            .await
            .unwrap();
        let session_id = snapshot.id;

        // 3. Attach
        let result = dispatch(
            &handler,
            "connection.attach",
            json!({"session_id": session_id}),
            3,
        )
        .await;
        assert!(result.get("result").is_some());

        // 4. Send input
        let result = dispatch(
            &handler,
            "connection.write",
            json!({"session_id": session_id, "data": "aGVsbG8="}),
            4,
        )
        .await;
        assert!(result.get("result").is_some());

        // 5. Resize
        let result = dispatch(
            &handler,
            "connection.resize",
            json!({"session_id": session_id, "cols": 120, "rows": 40}),
            5,
        )
        .await;
        assert!(result.get("result").is_some());

        // 6. List shows attached
        let result = dispatch(&handler, "connection.list", json!({}), 6).await;
        let sessions = result["result"]["sessions"].as_array().unwrap();
        assert_eq!(sessions.len(), 1);
        assert!(sessions[0]["attached"].as_bool().unwrap());

        // 7. Detach
        let result = dispatch(
            &handler,
            "connection.detach",
            json!({"session_id": session_id}),
            7,
        )
        .await;
        assert!(result.get("result").is_some());

        // 8. List shows detached
        let result = dispatch(&handler, "connection.list", json!({}), 8).await;
        let sessions = result["result"]["sessions"].as_array().unwrap();
        assert!(!sessions[0]["attached"].as_bool().unwrap());

        // 9. Health check: 1 active session
        let result = dispatch(&handler, "health.check", json!({}), 9).await;
        assert_eq!(result["result"]["active_sessions"], 1);

        // 10. Close session
        let result = dispatch(
            &handler,
            "connection.close",
            json!({"session_id": session_id}),
            10,
        )
        .await;
        assert!(result.get("result").is_some());

        // 11. Health check: 0 active sessions
        let result = dispatch(&handler, "health.check", json!({}), 11).await;
        assert_eq!(result["result"]["active_sessions"], 0);
    }

    // ── Capability detection tests ─────────────────────────────────

    #[test]
    fn detect_shells_returns_existing_paths() {
        let shells = detect_available_shells();
        #[cfg(unix)]
        assert!(
            shells.contains(&"/bin/sh".to_string()),
            "Expected /bin/sh to be detected, got: {shells:?}"
        );
        for shell in &shells {
            assert!(
                Path::new(shell).exists(),
                "Detected shell does not exist: {shell}"
            );
        }
    }

    #[test]
    fn detect_serial_ports_returns_vec() {
        let ports = termihub_core::session::serial::list_serial_ports();
        assert!(ports.len() < 1000, "Unreasonably many ports detected");
    }

    // ── Connection tests ───────────────────────────────────────────

    #[tokio::test]
    async fn connections_create_and_list() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connections.create",
            json!({"name": "Build Shell", "type": "shell", "config": {"shell": "/bin/bash"}, "persistent": true}),
            2,
        )
        .await;
        let conn_id = result["result"]["id"].as_str().unwrap();
        assert!(conn_id.starts_with("conn-"));
        assert_eq!(result["result"]["name"], "Build Shell");
        assert!(result["result"]["persistent"].as_bool().unwrap());

        let result = dispatch(&handler, "connections.list", json!({}), 3).await;
        let conns = result["result"]["connections"].as_array().unwrap();
        assert_eq!(conns.len(), 1);
        assert_eq!(conns[0]["name"], "Build Shell");
        let folders = result["result"]["folders"].as_array().unwrap();
        assert!(folders.is_empty());
    }

    #[tokio::test]
    async fn connections_update() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connections.create",
            json!({"name": "Old", "type": "shell"}),
            2,
        )
        .await;
        let conn_id = result["result"]["id"].as_str().unwrap().to_string();

        let result = dispatch(
            &handler,
            "connections.update",
            json!({"id": conn_id, "name": "New", "persistent": true}),
            3,
        )
        .await;
        assert_eq!(result["result"]["name"], "New");
        assert!(result["result"]["persistent"].as_bool().unwrap());
    }

    /// #5021: a definition's icon colour / emoji are stored on create,
    /// reported by `connections.list`, left alone by an update that omits
    /// them, and cleared by an explicit `null`.
    #[tokio::test]
    async fn connections_icon_style_create_update_and_clear() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connections.create",
            json!({"name": "Prod", "type": "shell", "folder_id": null,
                   "terminal_options": null, "icon": null,
                   "icon_color": "red", "icon_emoji": "\u{1F680}"}),
            2,
        )
        .await;
        assert_eq!(result["result"]["icon_color"], "red");
        assert_eq!(result["result"]["icon_emoji"], "\u{1F680}");
        let conn_id = result["result"]["id"].as_str().unwrap().to_string();

        let result = dispatch(&handler, "connections.list", json!({}), 3).await;
        assert_eq!(result["result"]["connections"][0]["icon_color"], "red");

        let result = dispatch(
            &handler,
            "connections.update",
            json!({"id": conn_id, "name": "Prod 2"}),
            4,
        )
        .await;
        assert_eq!(result["result"]["icon_color"], "red");
        assert_eq!(result["result"]["icon_emoji"], "\u{1F680}");

        let result = dispatch(
            &handler,
            "connections.update",
            json!({"id": conn_id, "icon_color": "#336699", "icon_emoji": null}),
            5,
        )
        .await;
        assert_eq!(result["result"]["icon_color"], "#336699");
        assert!(result["result"].get("icon_emoji").is_none(), "{result}");
    }

    /// #5769: a definition's description is stored on create, reported by
    /// `connections.list`, left alone by an update that omits it, replaced by a
    /// new string and cleared by an explicit `null`.
    #[tokio::test]
    async fn connections_description_create_update_and_clear() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connections.create",
            json!({"name": "Bench", "type": "shell", "folder_id": null,
                   "terminal_options": null, "icon": null,
                   "description": "Lab bench console"}),
            2,
        )
        .await;
        assert_eq!(result["result"]["description"], "Lab bench console");
        let conn_id = result["result"]["id"].as_str().unwrap().to_string();

        let result = dispatch(&handler, "connections.list", json!({}), 3).await;
        assert_eq!(
            result["result"]["connections"][0]["description"],
            "Lab bench console"
        );

        let result = dispatch(
            &handler,
            "connections.update",
            json!({"id": conn_id, "name": "Bench 2"}),
            4,
        )
        .await;
        assert_eq!(result["result"]["description"], "Lab bench console");

        let result = dispatch(
            &handler,
            "connections.update",
            json!({"id": conn_id, "description": "Rack 3"}),
            5,
        )
        .await;
        assert_eq!(result["result"]["description"], "Rack 3");

        let result = dispatch(
            &handler,
            "connections.update",
            json!({"id": conn_id, "description": null}),
            6,
        )
        .await;
        assert!(result["result"].get("description").is_none(), "{result}");
    }

    /// #5769: an older desktop's create and update (no `description` key)
    /// still work, and the reported definition carries no description.
    #[tokio::test]
    async fn connections_without_description_report_none() {
        let handler = make_handler();
        init_handler(&handler).await;
        let result = dispatch(
            &handler,
            "connections.create",
            json!({"name": "Old", "type": "shell"}),
            2,
        )
        .await;
        assert!(result["result"].get("description").is_none(), "{result}");
        let conn_id = result["result"]["id"].as_str().unwrap().to_string();
        let result = dispatch(
            &handler,
            "connections.update",
            json!({"id": conn_id, "name": "Old 2"}),
            3,
        )
        .await;
        assert_eq!(result["result"]["name"], "Old 2");
        assert!(result["result"].get("description").is_none(), "{result}");
    }

    /// #5021: an older desktop's create (no icon style keys) still works and
    /// the reported definition carries no icon style keys.
    #[tokio::test]
    async fn connections_create_without_icon_style_reports_none() {
        let handler = make_handler();
        init_handler(&handler).await;
        let result = dispatch(
            &handler,
            "connections.create",
            json!({"name": "Old", "type": "shell"}),
            2,
        )
        .await;
        assert!(result["result"].get("icon_color").is_none(), "{result}");
        assert!(result["result"].get("icon_emoji").is_none(), "{result}");
    }

    #[tokio::test]
    async fn connections_update_not_found() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connections.update",
            json!({"id": "nonexistent", "name": "X"}),
            2,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::CONNECTION_NOT_FOUND);
    }

    #[tokio::test]
    async fn connections_delete() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connections.create",
            json!({"name": "Temp", "type": "shell"}),
            2,
        )
        .await;
        let conn_id = result["result"]["id"].as_str().unwrap().to_string();

        let result = dispatch(&handler, "connections.delete", json!({"id": conn_id}), 3).await;
        assert!(result.get("result").is_some());

        let result = dispatch(&handler, "connections.list", json!({}), 4).await;
        assert_eq!(result["result"]["connections"].as_array().unwrap().len(), 0);
    }

    #[tokio::test]
    async fn connections_delete_not_found() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connections.delete",
            json!({"id": "nonexistent"}),
            2,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::CONNECTION_NOT_FOUND);
    }

    // ── Folder tests ───────────────────────────────────────────────

    #[tokio::test]
    async fn folders_create_and_list() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connections.folders.create",
            json!({"name": "Project A"}),
            2,
        )
        .await;
        let folder_id = result["result"]["id"].as_str().unwrap();
        assert!(folder_id.starts_with("folder-"));
        assert_eq!(result["result"]["name"], "Project A");
        assert!(!result["result"]["is_expanded"].as_bool().unwrap());

        let result = dispatch(&handler, "connections.list", json!({}), 3).await;
        let folders = result["result"]["folders"].as_array().unwrap();
        assert_eq!(folders.len(), 1);
        assert_eq!(folders[0]["name"], "Project A");
    }

    #[tokio::test]
    async fn folders_update() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connections.folders.create",
            json!({"name": "Old Name"}),
            2,
        )
        .await;
        let folder_id = result["result"]["id"].as_str().unwrap().to_string();

        let result = dispatch(
            &handler,
            "connections.folders.update",
            json!({"id": folder_id, "name": "New Name", "is_expanded": true}),
            3,
        )
        .await;
        assert_eq!(result["result"]["name"], "New Name");
        assert!(result["result"]["is_expanded"].as_bool().unwrap());
    }

    #[tokio::test]
    async fn folders_update_not_found() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connections.folders.update",
            json!({"id": "nonexistent", "name": "X"}),
            2,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::FOLDER_NOT_FOUND);
    }

    #[tokio::test]
    async fn folders_delete() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connections.folders.create",
            json!({"name": "Temp Folder"}),
            2,
        )
        .await;
        let folder_id = result["result"]["id"].as_str().unwrap().to_string();

        let result = dispatch(
            &handler,
            "connections.folders.delete",
            json!({"id": folder_id}),
            3,
        )
        .await;
        assert!(result.get("result").is_some());

        let result = dispatch(&handler, "connections.list", json!({}), 4).await;
        assert_eq!(result["result"]["folders"].as_array().unwrap().len(), 0);
    }

    #[tokio::test]
    async fn folders_delete_not_found() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connections.folders.delete",
            json!({"id": "nonexistent"}),
            2,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::FOLDER_NOT_FOUND);
    }

    #[tokio::test]
    async fn connections_with_folder() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connections.folders.create",
            json!({"name": "Project"}),
            2,
        )
        .await;
        let folder_id = result["result"]["id"].as_str().unwrap().to_string();

        let result = dispatch(
            &handler,
            "connections.create",
            json!({"name": "Shell", "type": "shell", "folder_id": folder_id}),
            3,
        )
        .await;
        assert_eq!(result["result"]["folder_id"], folder_id);
    }

    // ── File browsing tests ────────────────────────────────────────

    #[tokio::test]
    async fn files_list_local() {
        let handler = make_handler();
        init_handler(&handler).await;

        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("hello.txt"), "world").unwrap();

        let result = dispatch(
            &handler,
            "connection.files.list",
            json!({"path": dir.path().to_str().unwrap()}),
            2,
        )
        .await;
        let entries = result["result"]["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["name"], "hello.txt");
        assert_eq!(entries[0]["isDirectory"], false);
        assert_eq!(entries[0]["size"], 5);
    }

    #[tokio::test]
    async fn files_list_not_found() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connection.files.list",
            json!({"path": "/nonexistent/path/abc123"}),
            2,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::FILE_NOT_FOUND);
    }

    #[tokio::test]
    async fn files_read_write_round_trip() {
        let handler = make_handler();
        init_handler(&handler).await;

        let dir = tempfile::tempdir().unwrap();
        let file_path = dir.path().join("test.txt");
        let path_str = file_path.to_str().unwrap();

        let data_b64 =
            base64::Engine::encode(&base64::engine::general_purpose::STANDARD, b"hello, world!");

        let result = dispatch(
            &handler,
            "connection.files.write",
            json!({"path": path_str, "data": data_b64}),
            2,
        )
        .await;
        assert!(result.get("result").is_some());

        let result = dispatch(
            &handler,
            "connection.files.read",
            json!({"path": path_str}),
            3,
        )
        .await;
        assert_eq!(result["result"]["data"], data_b64);
        assert_eq!(result["result"]["size"], 13);
    }

    /// The editor's save through an agent replaces the file in one step
    /// (#7725): a new file takes the old one's place by rename, so a save cut
    /// off halfway never leaves it truncated. The mode is kept and no
    /// partial is left behind.
    #[cfg(unix)]
    #[tokio::test]
    async fn files_write_replaces_the_file_in_one_step_and_keeps_its_mode() {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};

        let handler = make_handler();
        init_handler(&handler).await;

        let dir = tempfile::tempdir().unwrap();
        let file_path = dir.path().join("sshd_config");
        std::fs::write(&file_path, "PermitRootLogin no\n").unwrap();
        std::fs::set_permissions(&file_path, std::fs::Permissions::from_mode(0o600)).unwrap();
        let before = std::fs::metadata(&file_path).unwrap().ino();

        let data_b64 =
            base64::Engine::encode(&base64::engine::general_purpose::STANDARD, b"Port 2222\n");
        let result = dispatch(
            &handler,
            "connection.files.write",
            json!({"path": file_path.to_str().unwrap(), "data": data_b64}),
            2,
        )
        .await;
        assert!(result.get("result").is_some(), "{result}");

        let after = std::fs::metadata(&file_path).unwrap();
        assert_eq!(std::fs::read(&file_path).unwrap(), b"Port 2222\n");
        assert_eq!(after.permissions().mode() & 0o7777, 0o600);
        assert_ne!(after.ino(), before, "replaced by rename, not rewritten");
        let leftovers: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name())
            .filter(|n| n != "sshd_config")
            .collect();
        assert!(leftovers.is_empty(), "{leftovers:?}");
    }

    /// A save the agent cannot finish (the file's folder is gone by the time
    /// the write lands) fails without creating anything.
    #[tokio::test]
    async fn files_write_into_a_missing_folder_fails_and_creates_nothing() {
        let handler = make_handler();
        init_handler(&handler).await;

        let dir = tempfile::tempdir().unwrap();
        let file_path = dir.path().join("gone").join("a.conf");
        let data_b64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, b"x");
        let result = dispatch(
            &handler,
            "connection.files.write",
            json!({"path": file_path.to_str().unwrap(), "data": data_b64}),
            2,
        )
        .await;
        assert!(result.get("error").is_some(), "{result}");
        assert!(std::fs::read_dir(dir.path()).unwrap().next().is_none());
    }

    #[tokio::test]
    async fn files_stat() {
        let handler = make_handler();
        init_handler(&handler).await;

        let dir = tempfile::tempdir().unwrap();
        let file_path = dir.path().join("stat_test.txt");
        std::fs::write(&file_path, "hello").unwrap();

        let result = dispatch(
            &handler,
            "connection.files.stat",
            json!({"path": file_path.to_str().unwrap()}),
            2,
        )
        .await;
        assert_eq!(result["result"]["name"], "stat_test.txt");
        assert_eq!(result["result"]["isDirectory"], false);
        assert_eq!(result["result"]["size"], 5);
    }

    #[tokio::test]
    async fn files_delete() {
        let handler = make_handler();
        init_handler(&handler).await;

        let dir = tempfile::tempdir().unwrap();
        let file_path = dir.path().join("to_delete.txt");
        std::fs::write(&file_path, "delete me").unwrap();

        let result = dispatch(
            &handler,
            "connection.files.delete",
            json!({"path": file_path.to_str().unwrap(), "isDirectory": false}),
            2,
        )
        .await;
        assert!(result.get("result").is_some());
        assert!(!file_path.exists());
    }

    #[tokio::test]
    async fn files_rename() {
        let handler = make_handler();
        init_handler(&handler).await;

        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("old.txt");
        let new = dir.path().join("new.txt");
        std::fs::write(&old, "content").unwrap();

        let result = dispatch(
            &handler,
            "connection.files.rename",
            json!({"old_path": old.to_str().unwrap(), "new_path": new.to_str().unwrap()}),
            2,
        )
        .await;
        assert!(result.get("result").is_some());
        assert!(!old.exists());
        assert!(new.exists());
    }

    #[tokio::test]
    async fn files_with_connection_id_not_found() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connection.files.list",
            json!({"connection_id": "nonexistent", "path": "/tmp"}),
            2,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::CONNECTION_NOT_FOUND);
    }

    #[tokio::test]
    async fn files_serial_not_supported() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connections.create",
            json!({"name": "Serial", "type": "serial", "config": {"port": "/dev/ttyUSB0"}}),
            2,
        )
        .await;
        let conn_id = result["result"]["id"].as_str().unwrap().to_string();

        let result = dispatch(
            &handler,
            "connection.files.list",
            json!({"connection_id": conn_id, "path": "/tmp"}),
            3,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::FILE_BROWSING_NOT_SUPPORTED);
    }

    #[tokio::test]
    async fn files_shell_connection_uses_local() {
        let handler = make_handler();
        init_handler(&handler).await;

        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("file.txt"), "data").unwrap();

        let result = dispatch(
            &handler,
            "connections.create",
            json!({"name": "Shell", "type": "shell", "config": {"shell": "/bin/sh"}}),
            2,
        )
        .await;
        let conn_id = result["result"]["id"].as_str().unwrap().to_string();

        let result = dispatch(
            &handler,
            "connection.files.list",
            json!({"connection_id": conn_id, "path": dir.path().to_str().unwrap()}),
            3,
        )
        .await;
        let entries = result["result"]["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["name"], "file.txt");
    }

    #[tokio::test]
    async fn files_list_via_session_id_uses_local_backend() {
        let (handler, mgr) = make_handler_with_manager();
        init_handler(&handler).await;

        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("from_session.txt"), "hi").unwrap();

        let snapshot = mgr
            .create_stub_session("local", "test shell".to_string(), json!({}))
            .await
            .unwrap();
        let session_id = snapshot.id;

        // A session this client does not hold is refused (#3242), exactly as
        // for `connection.processes.*`.
        let result = dispatch(
            &handler,
            "connection.files.list",
            json!({"connection_id": session_id, "path": dir.path().to_str().unwrap()}),
            2,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::SESSION_HELD_BY_OTHER);

        mgr.attach(&session_id).await.unwrap();
        let result = dispatch(
            &handler,
            "connection.files.list",
            json!({"connection_id": session_id, "path": dir.path().to_str().unwrap()}),
            3,
        )
        .await;
        let entries = result["result"]["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["name"], "from_session.txt");
    }

    #[tokio::test]
    async fn files_require_initialization() {
        let handler = make_handler();

        let result = dispatch(
            &handler,
            "connection.files.list",
            json!({"path": "/tmp"}),
            1,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::NOT_INITIALIZED);
    }

    #[tokio::test]
    async fn files_write_invalid_base64() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connection.files.write",
            json!({"path": "/tmp/test.txt", "data": "!!!not-base64!!!"}),
            2,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::INVALID_PARAMS);
    }

    // ── Monitoring tests ───────────────────────────────────────────

    #[tokio::test]
    async fn monitoring_subscribe_self() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connection.monitoring.subscribe",
            json!({"host": "self", "interval_ms": 5000}),
            2,
        )
        .await;
        assert!(result.get("result").is_some());

        let result = dispatch(
            &handler,
            "connection.monitoring.unsubscribe",
            json!({"host": "self"}),
            3,
        )
        .await;
        assert!(result.get("result").is_some());
    }

    #[tokio::test]
    async fn monitoring_unsubscribe_nonexistent() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connection.monitoring.unsubscribe",
            json!({"host": "nonexistent"}),
            2,
        )
        .await;
        assert!(result.get("result").is_some());
    }

    #[tokio::test]
    async fn monitoring_subscribe_invalid_params() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(&handler, "connection.monitoring.subscribe", json!({}), 2).await;
        assert_eq!(result["error"]["code"], errors::INVALID_PARAMS);
    }

    #[tokio::test]
    async fn monitoring_requires_initialization() {
        let handler = make_handler();

        let result = dispatch(
            &handler,
            "connection.monitoring.subscribe",
            json!({"host": "self"}),
            1,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::NOT_INITIALIZED);
    }

    #[tokio::test]
    async fn monitoring_subscribe_unknown_connection() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "connection.monitoring.subscribe",
            json!({"host": "nonexistent-conn"}),
            2,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::MONITORING_ERROR);
    }

    #[tokio::test]
    async fn connection_types_local_has_monitoring_matching_platform() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(&handler, "connection.types", json!({}), 2).await;
        let types = result["result"]["types"].as_array().expect("types array");
        let local_type = types
            .iter()
            .find(|t| t["typeId"].as_str() == Some("local"))
            .expect("local type");
        let monitoring_cap = local_type["capabilities"]["monitoring"]
            .as_bool()
            .expect("monitoring bool");
        assert_eq!(monitoring_cap, detect_monitoring_supported());
    }

    #[tokio::test]
    async fn monitoring_subscribe_local_session_resolves_to_self() {
        use crate::monitoring::MonitoringManagerApi;
        use crate::session::definitions::ConnectionStoreApi;

        let store = Arc::new(MockConnectionStore::new());
        let monitor = Arc::new(MockMonitoringManager::new());
        let subscribed = monitor.subscribed.clone();

        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let registry = Arc::new(crate::registry::build_registry());
        let session_manager = Arc::new(SessionManager::new(tx, registry));

        let handler = AgentHandler::new(
            session_manager.clone() as Arc<dyn SessionManagerApi>,
            store as Arc<dyn ConnectionStoreApi>,
            monitor as Arc<dyn MonitoringManagerApi>,
        )
        .unwrap();
        init_handler(&handler).await;

        let snapshot = session_manager
            .create_stub_session("local", "Shell".to_string(), json!({}))
            .await
            .unwrap();
        let session_id = snapshot.id;

        let result = dispatch(
            &handler,
            "connection.monitoring.subscribe",
            json!({"host": session_id, "interval_ms": 2000}),
            3,
        )
        .await;
        assert!(
            result.get("result").is_some(),
            "subscribe with local session id should succeed: {result}"
        );
        assert_eq!(
            subscribed.lock().await.as_slice(),
            ["self"],
            "local session should resolve to 'self' monitoring host"
        );
    }

    #[tokio::test]
    async fn monitoring_unsubscribe_local_session_resolves_to_self() {
        use crate::monitoring::MonitoringManagerApi;
        use crate::session::definitions::ConnectionStoreApi;

        let store = Arc::new(MockConnectionStore::new());
        let monitor = Arc::new(MockMonitoringManager::new());
        let unsubscribed = monitor.unsubscribed.clone();

        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let registry = Arc::new(crate::registry::build_registry());
        let session_manager = Arc::new(SessionManager::new(tx, registry));

        let handler = AgentHandler::new(
            session_manager.clone() as Arc<dyn SessionManagerApi>,
            store as Arc<dyn ConnectionStoreApi>,
            monitor as Arc<dyn MonitoringManagerApi>,
        )
        .unwrap();
        init_handler(&handler).await;

        let snapshot = session_manager
            .create_stub_session("local", "Shell".to_string(), json!({}))
            .await
            .unwrap();
        let session_id = snapshot.id;

        dispatch(
            &handler,
            "connection.monitoring.unsubscribe",
            json!({"host": session_id}),
            3,
        )
        .await;
        assert_eq!(
            unsubscribed.lock().await.as_slice(),
            ["self"],
            "local session unsubscribe should resolve to 'self'"
        );
    }

    // ── agent.shutdown tests ───────────────────────────────────────

    #[tokio::test]
    async fn agent_shutdown_returns_session_count() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(&handler, "agent.shutdown", json!({}), 2).await;
        assert!(handler.is_shutdown());
        assert_eq!(result["result"]["detached_sessions"], 0);
    }

    #[tokio::test]
    async fn agent_shutdown_with_reason() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(&handler, "agent.shutdown", json!({"reason": "update"}), 2).await;
        assert!(handler.is_shutdown());
        assert!(result.get("result").is_some());
    }

    #[tokio::test]
    async fn agent_shutdown_with_active_sessions() {
        let (handler, mgr) = make_handler_with_manager();
        init_handler(&handler).await;

        mgr.create_stub_session("local", "test".to_string(), json!({}))
            .await
            .unwrap();

        let result = dispatch(&handler, "agent.shutdown", json!({}), 2).await;
        assert!(handler.is_shutdown());
        assert_eq!(result["result"]["detached_sessions"], 1);
    }

    #[tokio::test]
    async fn agent_shutdown_requires_initialization() {
        let handler = make_handler();

        let result = dispatch(&handler, "agent.shutdown", json!({}), 1).await;
        assert!(!handler.is_shutdown());
        assert_eq!(result["error"]["code"], errors::NOT_INITIALIZED);
    }

    // ── Shell candidate tests ──────────────────────────────────────

    #[test]
    fn shell_candidates_includes_pwsh_paths() {
        assert!(SHELL_CANDIDATES.contains(&"/usr/local/bin/pwsh"));
        assert!(SHELL_CANDIDATES.contains(&"/usr/bin/pwsh"));
        assert!(SHELL_CANDIDATES.contains(&"/snap/bin/pwsh"));
    }

    #[test]
    fn shell_candidates_includes_nushell_paths() {
        assert!(SHELL_CANDIDATES.contains(&"/usr/local/bin/nu"));
        assert!(SHELL_CANDIDATES.contains(&"/usr/bin/nu"));
        assert!(SHELL_CANDIDATES.contains(&"/snap/bin/nu"));
    }

    // ── network.* retired (#3731) ──────────────────────────────────

    /// The dedicated `network.*` methods were retired in protocol 0.12.0: every
    /// network tool runs through `tool.*`. A caller that still sends one gets a
    /// plain `-32601` — the method is gone, not merely uninitialized.
    #[tokio::test]
    async fn retired_network_methods_are_method_not_found() {
        let handler = make_handler();
        init_handler(&handler).await;

        for method in [
            "network.port_scan",
            "network.ping",
            "network.dns_lookup",
            "network.open_ports",
            "network.traceroute",
            "network.wol",
        ] {
            let result = dispatch(&handler, method, json!({}), 2).await;
            assert_eq!(
                result["error"]["code"],
                errors::METHOD_NOT_FOUND,
                "{method} must be gone: {result}"
            );
        }
    }

    // ── fractional latency (#4542) ─────────────────────────────────

    /// Scan one open loopback port through `tool.run` and return the result
    /// event's `latencyMs`.
    async fn open_port_latency(init: Value) -> Value {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().unwrap().port();
        let handler = make_handler();
        let result = dispatch(&handler, "initialize", init, 1).await;
        assert!(result.get("result").is_some(), "init failed: {result}");

        let result = dispatch(
            &handler,
            "tool.run",
            json!({
                "toolId": "port_scan",
                "params": { "host": "127.0.0.1", "ports": port.to_string(), "timeoutMs": 2000 }
            }),
            2,
        )
        .await;
        let events = result["result"]["events"].as_array().expect("events array");
        assert_eq!(events.len(), 1, "{result}");
        assert_eq!(events[0]["payload"]["state"], "open", "{result}");
        drop(listener);
        events[0]["payload"]["latencyMs"].clone()
    }

    #[tokio::test]
    async fn tool_run_sends_fractional_latency_to_a_capable_desktop() {
        let mut init = init_params();
        init["clientCapabilities"] = json!({ "fractionalLatency": true });
        let latency = open_port_latency(init).await;
        assert!(latency.is_f64(), "fractional latency expected: {latency}");
    }

    #[tokio::test]
    async fn tool_run_rounds_latency_for_an_older_desktop() {
        // An older desktop sends no `fractionalLatency` and parses the field
        // as an unsigned integer.
        let latency = open_port_latency(init_params()).await;
        assert!(latency.is_u64(), "whole milliseconds expected: {latency}");
    }

    // ── network tools via tool.run (the replacement path, #3731) ───

    #[tokio::test]
    async fn tool_run_dns_invalid_type_returns_error() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "tool.run",
            json!({
                "toolId": "dns",
                "params": { "hostname": "example.com", "recordType": "BOGUS" }
            }),
            2,
        )
        .await;
        assert!(
            result.get("error").is_some(),
            "expected error for unknown record type: {result}"
        );
    }

    #[tokio::test]
    async fn tool_run_port_scan_invalid_port_spec_returns_error() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "tool.run",
            json!({
                "toolId": "port_scan",
                "params": { "host": "localhost", "ports": "not-a-port" }
            }),
            2,
        )
        .await;
        assert!(
            result.get("error").is_some(),
            "expected error for invalid port spec: {result}"
        );
        // The failure's slug rides in `data.tool_failure` (0.50.0, #6846).
        assert_eq!(
            result["error"]["data"]["tool_failure"], "invalid_params",
            "{result}"
        );
    }

    /// A tool failure without a category carries no `data` (#6846).
    #[test]
    fn tool_run_error_omits_data_for_an_uncategorised_failure() {
        let e = tool_run_error(termihub_core::tool::ToolError::Execution("boom".into()));
        assert!(e.data().is_none());
        assert_eq!(e.code(), errors::INTERNAL_ERROR as i32);
    }

    #[tokio::test]
    async fn tool_run_wol_invalid_mac_returns_error() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "tool.run",
            json!({
                "toolId": "wol",
                "params": { "mac": "not-a-mac", "broadcast": "255.255.255.255" }
            }),
            2,
        )
        .await;
        assert!(
            result.get("error").is_some(),
            "expected error for invalid MAC: {result}"
        );
    }

    // ── tool.* / service.* (#2148) ─────────────────────────────────

    #[tokio::test]
    async fn tool_list_returns_builtin_network_tools() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(&handler, "tool.list", json!({}), 2).await;
        let tools = result["result"]["tools"].as_array().expect("tools array");
        let ids: Vec<&str> = tools.iter().filter_map(|t| t["toolId"].as_str()).collect();
        assert!(
            ids.contains(&"ping"),
            "tool.list must include ping: {result}"
        );
        assert!(ids.contains(&"port_scan"));
        assert!(ids.contains(&"dns"));
        assert!(ids.contains(&"wol"));
    }

    #[tokio::test]
    async fn tool_run_open_ports_round_trip() {
        // open_ports is network-free, so it exercises the full tool.run path
        // (dispatch → registry → CollectingHost → response) deterministically.
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "tool.run",
            json!({ "toolId": "open_ports", "params": {} }),
            2,
        )
        .await;
        assert!(
            result["result"]["result"]["ports"].is_array(),
            "expected open_ports list: {result}"
        );
        // One-shot tool: no streamed events.
        assert_eq!(result["result"]["events"].as_array().map(Vec::len), Some(0));
    }

    // ── tool.start / tool.cancel (streaming runs, #3353) ───────────

    /// A handler wired to a notification channel, as the transports build it.
    fn make_streaming_handler() -> (
        AgentHandler,
        tokio::sync::mpsc::UnboundedReceiver<crate::protocol::messages::JsonRpcNotification>,
    ) {
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        (make_handler().with_notification_sender(tx), rx)
    }

    #[tokio::test]
    async fn tool_streaming_capability_follows_the_notification_channel() {
        let plain = make_handler();
        let r = dispatch(&plain, "initialize", init_params(), 1).await;
        assert_eq!(r["result"]["capabilities"]["toolStreaming"], false, "{r}");

        let (streaming, _rx) = make_streaming_handler();
        let r = dispatch(&streaming, "initialize", init_params(), 1).await;
        assert_eq!(r["result"]["capabilities"]["toolStreaming"], true, "{r}");
    }

    #[tokio::test]
    async fn tool_start_streams_done_notification() {
        let (handler, mut rx) = make_streaming_handler();
        init_handler(&handler).await;

        let r = dispatch(
            &handler,
            "tool.start",
            json!({ "runId": "run-1", "toolId": "open_ports", "params": {} }),
            2,
        )
        .await;
        assert_eq!(r["result"]["runId"], "run-1", "{r}");

        // open_ports is one-shot: no tool.event, one tool.done with the list.
        let done = tokio::time::timeout(Duration::from_secs(30), async {
            loop {
                let n = rx.recv().await.expect("notification channel open");
                if n.method == pm::TOOL_DONE {
                    return n.params;
                }
            }
        })
        .await
        .expect("tool.done arrives");
        assert_eq!(done["runId"], "run-1");
        assert!(done["result"]["ports"].is_array(), "{done}");
        assert_eq!(done["cancelled"], false);
    }

    #[tokio::test]
    async fn tool_start_rejects_unknown_tool_and_missing_channel() {
        let (handler, _rx) = make_streaming_handler();
        init_handler(&handler).await;
        let r = dispatch(
            &handler,
            "tool.start",
            json!({ "runId": "x", "toolId": "no_such_tool" }),
            2,
        )
        .await;
        assert_eq!(r["error"]["code"], errors::TOOL_RUN_REJECTED, "{r}");

        let r = dispatch(
            &handler,
            "tool.start",
            json!({ "runId": "", "toolId": "open_ports" }),
            3,
        )
        .await;
        assert_eq!(r["error"]["code"], errors::INVALID_PARAMS, "{r}");

        // No notification channel → streaming unavailable → rejected, so the
        // desktop falls back to `tool.run`.
        let plain = make_handler();
        init_handler(&plain).await;
        let r = dispatch(
            &plain,
            "tool.start",
            json!({ "runId": "y", "toolId": "open_ports" }),
            2,
        )
        .await;
        assert_eq!(r["error"]["code"], errors::TOOL_RUN_REJECTED, "{r}");
    }

    #[tokio::test]
    async fn tool_cancel_unknown_run_is_a_no_op() {
        let (handler, _rx) = make_streaming_handler();
        init_handler(&handler).await;
        let r = dispatch(&handler, "tool.cancel", json!({ "runId": "ghost" }), 2).await;
        assert_eq!(r["result"]["cancelled"], false, "{r}");
    }

    #[tokio::test]
    async fn tool_start_and_cancel_require_initialization() {
        let (handler, _rx) = make_streaming_handler();
        let r = dispatch(
            &handler,
            "tool.start",
            json!({ "runId": "a", "toolId": "open_ports" }),
            1,
        )
        .await;
        assert_eq!(r["error"]["code"], errors::NOT_INITIALIZED);
        let r = dispatch(&handler, "tool.cancel", json!({ "runId": "a" }), 2).await;
        assert_eq!(r["error"]["code"], errors::NOT_INITIALIZED);
    }

    #[tokio::test]
    async fn deregister_client_disables_streaming() {
        let (handler, _rx) = make_streaming_handler();
        init_handler(&handler).await;
        handler.deregister_client().await;
        let r = dispatch(
            &handler,
            "tool.start",
            json!({ "runId": "late", "toolId": "open_ports" }),
            2,
        )
        .await;
        assert_eq!(r["error"]["code"], errors::TOOL_RUN_REJECTED, "{r}");
    }

    #[tokio::test]
    async fn tool_run_ping_sweep_contract_matches_desktop_proxy() {
        // The desktop runs an agent ping sweep through `tool.run`
        // (`ping_sweep`) with camelCase tool params and parses
        // `{events: [{kind: "result", payload}], result: summary}`. Pin that
        // contract here. Loopback plus an empty sweep keep it deterministic.
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "tool.run",
            json!({
                "toolId": "ping_sweep",
                "params": {
                    "targets": ["127.0.0.1"],
                    "timeoutMs": 1000,
                    "concurrency": 4,
                    "resolveHostnames": false,
                }
            }),
            2,
        )
        .await;
        let summary = &result["result"]["result"];
        assert_eq!(summary["total"], 1, "summary: {result}");
        for key in ["total", "up", "down", "elapsedMs"] {
            assert!(
                summary.get(key).is_some(),
                "summary missing {key}: {result}"
            );
        }
        let events = result["result"]["events"].as_array().expect("events array");
        assert_eq!(
            events.len() as u64,
            summary["up"].as_u64().expect("up count"),
            "one result event per responding host"
        );
        for e in events {
            assert_eq!(e["kind"], "result");
            assert!(e["payload"]["host"].is_string());
            assert!(e["payload"].get("latencyMs").is_some());
            assert!(e["payload"].get("hostname").is_some());
        }

        let empty = dispatch(
            &handler,
            "tool.run",
            json!({ "toolId": "ping_sweep", "params": { "targets": [] } }),
            3,
        )
        .await;
        assert_eq!(empty["result"]["result"]["total"], 0, "empty: {empty}");
        assert_eq!(empty["result"]["events"].as_array().map(Vec::len), Some(0));
    }

    #[tokio::test]
    async fn tool_run_open_ports_reply_is_wrapped_ports_array() {
        // The desktop reads `tool.run`'s `result` for open ports as
        // `{ports: [{protocol, localAddr, pid, process}]}` (#3731).
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "tool.run",
            json!({ "toolId": "open_ports", "params": {} }),
            2,
        )
        .await;
        let ports = result["result"]["result"]["ports"]
            .as_array()
            .unwrap_or_else(|| panic!("ports array: {result}"));
        for p in ports {
            assert!(p["protocol"] == "TCP" || p["protocol"] == "UDP", "{p}");
            assert!(p["localAddr"].is_string(), "{p}");
            assert!(p.get("pid").is_some(), "{p}");
            assert!(p.get("process").is_some(), "{p}");
        }
    }

    #[tokio::test]
    async fn tool_run_unknown_tool_errors() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(
            &handler,
            "tool.run",
            json!({ "toolId": "ghost", "params": {} }),
            2,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::INTERNAL_ERROR);
    }

    #[tokio::test]
    async fn service_list_reports_the_embedded_server_types() {
        // The agent hosts the three embedded server types (#2192); the namespace
        // lists them with their ids.
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(&handler, "service.list", json!({}), 2).await;
        let services = result["result"]["services"]
            .as_array()
            .expect("services array");
        let ids: Vec<&str> = services
            .iter()
            .filter_map(|s| s["serviceId"].as_str())
            .collect();
        assert!(ids.contains(&"http_server"), "{result}");
        assert!(ids.contains(&"ftp_server"), "{result}");
        assert!(ids.contains(&"tftp_server"), "{result}");
    }

    /// End-to-end: the desktop starts an embedded HTTP server on the agent over
    /// `service.start`, the server actually serves, `service.status` reports it
    /// running, and `service.stop` tears it down (#2192). This is the agent-RPC
    /// path the local container run exercises.
    #[tokio::test]
    async fn service_start_hosts_a_serving_http_server_then_stops_it() {
        let handler = make_handler();
        init_handler(&handler).await;

        let start = dispatch(
            &handler,
            "service.start",
            json!({
                "instanceId": "srv-1",
                "serviceId": "http_server",
                "config": {
                    "id": "srv-1",
                    "name": "Agent HTTP",
                    "serverType": "http",
                    "rootDirectory": ".",
                    "bindHost": "127.0.0.1",
                    // Port 0: the server binds an OS-assigned port itself and
                    // the test reads it back, so no other test can take it in
                    // between (#3533).
                    "port": 0,
                    "readOnly": true,
                    "directoryListing": true
                }
            }),
            2,
        )
        .await;
        assert_eq!(
            start["result"]["status"]["state"], "running",
            "service.start must report running: {start}"
        );
        let port = handler
            .service_registry
            .local_addr("srv-1")
            .await
            .expect("hosted HTTP server reports its bound address")
            .port();

        // The hosted server actually accepts connections on its bound port.
        assert!(
            std::net::TcpStream::connect(("127.0.0.1", port)).is_ok(),
            "agent-hosted HTTP server must accept connections"
        );

        let status = dispatch(
            &handler,
            "service.status",
            json!({ "instanceId": "srv-1" }),
            3,
        )
        .await;
        assert_eq!(status["result"]["running"], true, "{status}");

        let stop = dispatch(
            &handler,
            "service.stop",
            json!({ "instanceId": "srv-1" }),
            4,
        )
        .await;
        assert_eq!(stop["result"]["stopped"], true, "{stop}");

        let after = dispatch(
            &handler,
            "service.status",
            json!({ "instanceId": "srv-1" }),
            5,
        )
        .await;
        assert_eq!(after["result"]["running"], false, "{after}");
    }

    /// `embedded_server.activity` returns the hosted server's access log
    /// incrementally (by `sinceSeq`) and `embedded_server.clear_activity`
    /// resets it; an unknown server reads as `null` / `cleared: false`, and the
    /// `initialize` result advertises the capability (#3453).
    #[tokio::test]
    async fn embedded_server_activity_round_trips_the_hosted_log() {
        use std::io::{Read, Write};

        let handler = make_handler();
        let init = dispatch(&handler, "initialize", init_params(), 1).await;
        assert_eq!(
            init["result"]["capabilities"]["embeddedServerActivity"], true,
            "{init}"
        );

        let start = dispatch(
            &handler,
            "service.start",
            json!({
                "instanceId": "srv-log",
                "serviceId": "http_server",
                "config": {
                    "id": "srv-log",
                    "name": "Agent HTTP",
                    "serverType": "http",
                    "rootDirectory": ".",
                    "bindHost": "127.0.0.1",
                    // Port 0: the server binds an OS-assigned port itself and
                    // the test reads it back, so no other test can take it in
                    // between (#3533).
                    "port": 0,
                    "readOnly": true,
                    "directoryListing": true
                }
            }),
            2,
        )
        .await;
        assert_eq!(start["result"]["status"]["state"], "running", "{start}");
        let port = handler
            .service_registry
            .local_addr("srv-log")
            .await
            .expect("hosted HTTP server reports its bound address")
            .port();

        // Empty log before any request.
        let empty = dispatch(
            &handler,
            "embedded_server.activity",
            json!({ "serverId": "srv-log" }),
            3,
        )
        .await;
        let snap = &empty["result"]["activity"];
        assert_eq!(snap["entries"].as_array().map(Vec::len), Some(0), "{empty}");
        assert!(snap["capacity"].as_u64().unwrap_or(0) > 0, "{empty}");

        // One request with a query string (which must never be logged).
        let fetch = |path: &str| {
            let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).expect("connect");
            s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            write!(
                s,
                "GET {path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"
            )
            .unwrap();
            let mut buf = Vec::new();
            let _ = s.read_to_end(&mut buf);
        };
        fetch("/nope-1?token=secret");

        // The log entry is recorded after the response; poll briefly.
        let mut first = Value::Null;
        for i in 0..100 {
            let r = dispatch(
                &handler,
                "embedded_server.activity",
                json!({ "serverId": "srv-log" }),
                10 + i,
            )
            .await;
            if r["result"]["activity"]["entries"]
                .as_array()
                .is_some_and(|e| !e.is_empty())
            {
                first = r;
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let snap = &first["result"]["activity"];
        let entries = snap["entries"].as_array().expect("entries recorded");
        assert_eq!(entries.len(), 1, "{first}");
        assert_eq!(entries[0]["method"], "GET");
        assert!(
            !first.to_string().contains("secret"),
            "query leaked: {first}"
        );
        assert_eq!(snap["stats"]["totalRequests"], 1, "{first}");
        let cursor = snap["latestSeq"].as_u64().expect("latestSeq");

        // Incremental read past the cursor returns nothing new.
        let inc = dispatch(
            &handler,
            "embedded_server.activity",
            json!({ "serverId": "srv-log", "sinceSeq": cursor }),
            200,
        )
        .await;
        assert_eq!(
            inc["result"]["activity"]["entries"]
                .as_array()
                .map(Vec::len),
            Some(0),
            "{inc}"
        );

        // A clear bounded below the request keeps it (#9830).
        let bounded = dispatch(
            &handler,
            "embedded_server.clear_activity",
            json!({ "serverId": "srv-log", "upToSeq": cursor - 1 }),
            207,
        )
        .await;
        assert_eq!(bounded["result"]["cleared"], true, "{bounded}");
        let kept = dispatch(
            &handler,
            "embedded_server.activity",
            json!({ "serverId": "srv-log" }),
            208,
        )
        .await;
        let k = &kept["result"]["activity"];
        assert_eq!(k["entries"].as_array().map(Vec::len), Some(1), "{kept}");
        assert_eq!(k["stats"]["totalRequests"], 1, "{kept}");

        // Clear resets the log and bumps the epoch.
        let epoch = k["epoch"].as_u64().expect("epoch");
        let cleared = dispatch(
            &handler,
            "embedded_server.clear_activity",
            json!({ "serverId": "srv-log" }),
            201,
        )
        .await;
        assert_eq!(cleared["result"]["cleared"], true, "{cleared}");
        let after = dispatch(
            &handler,
            "embedded_server.activity",
            json!({ "serverId": "srv-log" }),
            202,
        )
        .await;
        let a = &after["result"]["activity"];
        assert_eq!(a["entries"].as_array().map(Vec::len), Some(0), "{after}");
        assert_ne!(a["epoch"].as_u64(), Some(epoch), "{after}");
        assert_eq!(a["stats"]["totalRequests"], 0, "{after}");

        // Unknown server: null activity, nothing cleared.
        let unknown = dispatch(
            &handler,
            "embedded_server.activity",
            json!({ "serverId": "missing" }),
            203,
        )
        .await;
        assert!(unknown["result"]["activity"].is_null(), "{unknown}");
        let unknown_clear = dispatch(
            &handler,
            "embedded_server.clear_activity",
            json!({ "serverId": "missing" }),
            204,
        )
        .await;
        assert_eq!(unknown_clear["result"]["cleared"], false, "{unknown_clear}");

        // Missing serverId is an invalid-params error.
        let bad = dispatch(&handler, "embedded_server.activity", json!({}), 205).await;
        assert_eq!(bad["error"]["code"], errors::INVALID_PARAMS, "{bad}");

        let _ = dispatch(
            &handler,
            "service.stop",
            json!({ "instanceId": "srv-log" }),
            206,
        )
        .await;
    }

    /// The agent also lists the HTTP monitor as a hostable service (#2592).
    #[tokio::test]
    async fn service_list_includes_the_http_monitor() {
        let handler = make_handler();
        init_handler(&handler).await;

        let result = dispatch(&handler, "service.list", json!({}), 2).await;
        let ids: Vec<&str> = result["result"]["services"]
            .as_array()
            .expect("services array")
            .iter()
            .filter_map(|s| s["serviceId"].as_str())
            .collect();
        assert!(ids.contains(&"http_monitor"), "{result}");
    }

    /// #3896: a client disconnect idles the hosted monitor (its events are no
    /// longer drained) and a later `initialize` resumes it.
    #[tokio::test]
    async fn disconnect_idles_hosted_monitor_and_initialize_resumes_it() {
        let handler = make_handler();
        init_handler(&handler).await;
        let start = dispatch(
            &handler,
            "service.start",
            json!({
                "instanceId": "mon-1",
                "serviceId": "http_monitor",
                "config": {
                    "id": "mon-1",
                    "url": "http://127.0.0.1:1/",
                    "intervalMs": 60_000,
                    "method": "GET",
                    "expectedStatus": 200,
                    "timeoutMs": 500
                }
            }),
            2,
        )
        .await;
        assert_eq!(start["result"]["status"]["state"], "running", "{start}");
        assert_eq!(
            handler.service_registry.is_observed("mon-1").await,
            Some(true)
        );

        handler.deregister_client().await;
        assert_eq!(
            handler.service_registry.is_observed("mon-1").await,
            Some(false),
            "a disconnect must idle the hosted monitor"
        );

        init_handler(&handler).await;
        assert_eq!(
            handler.service_registry.is_observed("mon-1").await,
            Some(true),
            "initialize must resume the idled monitor"
        );
        handler.service_registry.stop_all().await;
    }

    /// End-to-end: the desktop starts an HTTP monitor on the agent over
    /// `service.start`, the monitor polls a target from the agent's vantage, and
    /// `service.status` streams the check result back before `service.stop` tears
    /// it down (#2592). This is the agent-RPC path the desktop routing exercises.
    #[tokio::test(flavor = "multi_thread")]
    async fn service_start_hosts_an_http_monitor_and_streams_a_check() {
        let handler = make_handler();
        init_handler(&handler).await;

        // A tiny loopback HTTP sink so a real check completes fast without network.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind sink");
        let addr = listener.local_addr().expect("addr");
        std::thread::spawn(move || {
            for mut s in listener.incoming().flatten() {
                use std::io::{Read, Write};
                let mut buf = [0u8; 1024];
                let _ = s.read(&mut buf);
                let _ = s.write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                );
            }
        });

        let start = dispatch(
            &handler,
            "service.start",
            json!({
                "instanceId": "mon-1",
                "serviceId": "http_monitor",
                "config": {
                    "id": "mon-1",
                    "url": format!("http://{addr}/"),
                    "intervalMs": 1_000,
                    "method": "GET",
                    "expectedStatus": 200,
                    "timeoutMs": 5_000,
                    // Loopback sink: opt in past the default-deny SSRF guard,
                    // mirroring a real user monitoring an internal/local host.
                    "allowPrivateNetwork": true
                }
            }),
            2,
        )
        .await;
        assert_eq!(
            start["result"]["status"]["state"], "running",
            "service.start must report running: {start}"
        );

        // Poll status until a streamed check result arrives from the agent's
        // vantage (the registry's event bridge captures it into `state`).
        let mut streamed = None;
        for i in 0..50 {
            let status = dispatch(
                &handler,
                "service.status",
                json!({ "instanceId": "mon-1" }),
                10 + i,
            )
            .await;
            assert_eq!(status["result"]["running"], true, "{status}");
            if let Some(state) = status["result"]["state"].as_object() {
                if state.get("statusCode").and_then(|v| v.as_u64()) == Some(200) {
                    streamed = Some(status["result"]["state"].clone());
                    break;
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        let state = streamed.expect("a check result must stream back within ~5s");
        assert_eq!(state["monitorId"], "mon-1");
        assert_eq!(state["ok"], true);

        let stop = dispatch(
            &handler,
            "service.stop",
            json!({ "instanceId": "mon-1" }),
            80,
        )
        .await;
        assert_eq!(stop["result"]["stopped"], true, "{stop}");

        let after = dispatch(
            &handler,
            "service.status",
            json!({ "instanceId": "mon-1" }),
            81,
        )
        .await;
        assert_eq!(after["result"]["running"], false, "{after}");
    }

    /// End-to-end in-place pause (#2607): after an agent-hosted monitor streams
    /// checks, `service.pause` suspends it IN PLACE — the instance stays hosted
    /// (`service.status` still reports `running: true`) and no new checks arrive —
    /// and `service.resume` brings the samples back, all with no stop-and-relist.
    /// This is the agent-RPC path the desktop routing exercises for pause/resume.
    #[tokio::test(flavor = "multi_thread")]
    async fn service_pause_and_resume_an_http_monitor_in_place() {
        let handler = make_handler();
        init_handler(&handler).await;

        // A loopback HTTP sink answering 200 for every check, so checks complete
        // fast without real network.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind sink");
        let addr = listener.local_addr().expect("addr");
        std::thread::spawn(move || {
            for mut s in listener.incoming().flatten() {
                use std::io::{Read, Write};
                let mut buf = [0u8; 1024];
                let _ = s.read(&mut buf);
                let _ = s.write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                );
            }
        });

        // A short interval so checks (and the pause window) resolve quickly.
        let start = dispatch(
            &handler,
            "service.start",
            json!({
                "instanceId": "mon-1",
                "serviceId": "http_monitor",
                "config": {
                    "id": "mon-1",
                    "url": format!("http://{addr}/"),
                    "intervalMs": 200,
                    "method": "GET",
                    "expectedStatus": 200,
                    "timeoutMs": 2_000
                }
            }),
            2,
        )
        .await;
        assert_eq!(start["result"]["status"]["state"], "running", "{start}");

        // The streamed check's timestamp; `None` until the first check lands.
        async fn streamed_ts(handler: &AgentHandler, id: u64) -> Option<u64> {
            let status = dispatch(
                handler,
                "service.status",
                json!({ "instanceId": "mon-1" }),
                id,
            )
            .await;
            assert_eq!(status["result"]["running"], true, "{status}");
            status["result"]["state"]
                .as_object()
                .and_then(|s| s.get("timestampMs"))
                .and_then(|v| v.as_u64())
        }

        // Wait for the first streamed check (proves the monitor is polling).
        let mut first = None;
        for i in 0..50 {
            if let Some(ts) = streamed_ts(&handler, 10 + i).await {
                first = Some(ts);
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        assert!(first.is_some(), "a check must stream back before pause");

        // Pause IN PLACE.
        let paused = dispatch(
            &handler,
            "service.pause",
            json!({ "instanceId": "mon-1" }),
            70,
        )
        .await;
        assert_eq!(paused["result"]["paused"], true, "{paused}");

        // The instance stays hosted — the in-place proof. A `service.stop` would
        // instead make `service.status` report `running: false`.
        let during = dispatch(
            &handler,
            "service.status",
            json!({ "instanceId": "mon-1" }),
            71,
        )
        .await;
        assert_eq!(
            during["result"]["running"], true,
            "a paused instance is still hosted: {during}"
        );

        // Let any in-flight check settle, then capture the frozen timestamp.
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        let frozen = streamed_ts(&handler, 72).await;
        // Over a window several intervals long, no NEW check arrives.
        tokio::time::sleep(std::time::Duration::from_millis(800)).await;
        assert_eq!(
            streamed_ts(&handler, 73).await,
            frozen,
            "no new samples while paused in place"
        );

        // Resume IN PLACE; a fresh check (timestamp past the frozen one) arrives.
        let resumed = dispatch(
            &handler,
            "service.resume",
            json!({ "instanceId": "mon-1" }),
            74,
        )
        .await;
        assert_eq!(resumed["result"]["resumed"], true, "{resumed}");

        let mut advanced = false;
        for i in 0..50 {
            if let Some(ts) = streamed_ts(&handler, 100 + i).await {
                if Some(ts) > frozen {
                    advanced = true;
                    break;
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        assert!(advanced, "samples must resume after service.resume");

        dispatch(
            &handler,
            "service.stop",
            json!({ "instanceId": "mon-1" }),
            200,
        )
        .await;
    }

    /// An unknown `serviceId` surfaces `SERVICE_START_FAILED`, not a panic.
    #[tokio::test]
    async fn service_start_unknown_service_id_errors() {
        let handler = make_handler();
        init_handler(&handler).await;
        let result = dispatch(
            &handler,
            "service.start",
            json!({ "instanceId": "x", "serviceId": "nope", "config": {} }),
            2,
        )
        .await;
        assert_eq!(
            result["error"]["code"],
            errors::SERVICE_START_FAILED,
            "{result}"
        );
    }

    /// A start whose port something else holds here names a port free
    /// instead, in the error's data, not its text (#9051).
    #[tokio::test]
    async fn service_start_on_a_taken_port_names_a_free_one() {
        let handler = make_handler();
        init_handler(&handler).await;
        let holder = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let taken = holder.local_addr().expect("local addr").port();
        let result = dispatch(
            &handler,
            "service.start",
            json!({
                "instanceId": "srv-taken",
                "serviceId": "http_server",
                "config": {
                    "id": "srv-taken",
                    "name": "Agent HTTP",
                    "serverType": "http",
                    "rootDirectory": ".",
                    "bindHost": "127.0.0.1",
                    "port": taken,
                    "readOnly": true,
                }
            }),
            2,
        )
        .await;
        let error = &result["error"];
        assert_eq!(error["code"], errors::SERVICE_START_FAILED, "{result}");
        let message = error["message"].as_str().unwrap_or_default();
        assert!(
            message.contains(&format!("Port {taken} is already in use")),
            "{result}"
        );
        let free = termihub_core::protocol::errors::PortInUseErrorData::free_port_from(Some(
            &error["data"],
        ))
        .expect("a free port in the data");
        assert!(free > taken, "{result}");
        assert_eq!(error["data"]["cause"], "portInUse", "{result}");
        assert!(
            !message.contains(&free.to_string()),
            "not in the text: {result}"
        );
        assert!(std::net::TcpListener::bind(("127.0.0.1", free)).is_ok());

        // Any other refusal carries none.
        let other = dispatch(
            &handler,
            "service.start",
            json!({ "instanceId": "x", "serviceId": "nope", "config": {} }),
            3,
        )
        .await;
        assert!(other["error"].get("data").is_none(), "{other}");
    }

    /// A tunnel whose listen port is taken here reads as a taken port and
    /// names a free one in its data; any other failure is what it was (#9051).
    #[test]
    fn a_tunnel_start_on_a_taken_port_names_a_free_one() {
        use termihub_core::tunnel::config::{DynamicForwardConfig, LocalForwardConfig};
        let holder = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let taken = holder.local_addr().expect("local addr").port();
        let in_use = || {
            anyhow::Error::new(std::io::Error::from(std::io::ErrorKind::AddrInUse))
                .context("failed to bind agent-hosted local forwarder")
        };
        let local = TunnelForwardSpec::Local(LocalForwardConfig {
            local_host: "127.0.0.1".into(),
            local_port: taken,
            remote_host: "db".into(),
            remote_port: 5432,
        });
        let dynamic = TunnelForwardSpec::Dynamic(DynamicForwardConfig {
            local_host: "127.0.0.1".into(),
            local_port: taken,
        });
        for forward in [&local, &dynamic] {
            let err = tunnel_start_err(&in_use(), forward);
            assert_eq!(err.code() as i64, errors::TUNNEL_START_FAILED);
            assert!(
                termihub_core::util::service_cause::says_port_in_use(err.message()),
                "{}",
                err.message()
            );
            let data: Option<Value> = err
                .data()
                .and_then(|raw| serde_json::from_str(raw.get()).ok());
            let free =
                termihub_core::protocol::errors::PortInUseErrorData::free_port_from(data.as_ref())
                    .expect("a free port");
            assert!(free > taken);
        }
        // An SSH failure keeps its words and carries no port.
        let ssh = anyhow::anyhow!("agent SSH connect for tunnel failed: Authentication failed");
        let err = tunnel_start_err(&ssh, &local);
        assert_eq!(
            err.message(),
            "agent SSH connect for tunnel failed: Authentication failed"
        );
        assert!(err.data().is_none());
    }

    /// The cause and the port to offer, from the `data` of `err`.
    fn bind_data(
        err: &ErrorObjectOwned,
    ) -> (
        Option<termihub_core::util::service_cause::ServiceCause>,
        Option<u16>,
    ) {
        use termihub_core::protocol::errors::PortInUseErrorData;
        let data: Option<Value> = err
            .data()
            .and_then(|raw| serde_json::from_str(raw.get()).ok());
        (
            PortInUseErrorData::cause_from(data.as_ref()),
            PortInUseErrorData::free_port_from(data.as_ref()),
        )
    }

    /// A tunnel that cannot listen here for a privileged port or a gone
    /// address says so in this computer's words, with the cause and, for a
    /// privileged port, an unprivileged one probed free here (#10161). The OS
    /// errors are made: no test needs root or a vanished address.
    #[test]
    fn a_tunnel_start_on_a_privileged_port_or_a_gone_address_says_why() {
        use std::io::{Error, ErrorKind};
        use termihub_core::tunnel::config::LocalForwardConfig;
        use termihub_core::util::service_cause::ServiceCause;
        let forward = |host: &str, port| {
            TunnelForwardSpec::Local(LocalForwardConfig {
                local_host: host.into(),
                local_port: port,
                remote_host: "db".into(),
                remote_port: 5432,
            })
        };
        let failed = |error: Error| {
            anyhow::Error::new(error).context("failed to bind agent-hosted local forwarder")
        };
        let err = tunnel_start_err(
            &failed(Error::from(ErrorKind::PermissionDenied)),
            &forward("127.0.0.1", 80),
        );
        assert_eq!(err.code() as i64, errors::TUNNEL_START_FAILED);
        assert_eq!(
            err.message(),
            "Port 80 needs administrator rights on this computer."
        );
        let (cause, free) = bind_data(&err);
        assert_eq!(cause, Some(ServiceCause::PortPrivileged));
        let free = free.expect("an unprivileged port probed free here");
        assert!((8080..=8180).contains(&free), "{free}");
        // The raw number the system gives reads the same.
        #[cfg(unix)]
        {
            let err = tunnel_start_err(
                &failed(Error::from_raw_os_error(13)),
                &forward("127.0.0.1", 443),
            );
            assert_eq!(bind_data(&err).0, Some(ServiceCause::PortPrivileged));
        }
        let err = tunnel_start_err(
            &failed(Error::from(ErrorKind::AddrNotAvailable)),
            &forward("10.0.0.7", 8080),
        );
        assert_eq!(
            err.message(),
            "This computer no longer has the address 10.0.0.7."
        );
        assert_eq!(bind_data(&err), (Some(ServiceCause::AddressGone), None));
        // Denied above 1023 is not about administrator rights: its own words.
        let err = tunnel_start_err(
            &failed(Error::from(ErrorKind::PermissionDenied)),
            &forward("127.0.0.1", 8080),
        );
        assert!(err.data().is_none());
        assert!(
            err.message().starts_with("failed to bind"),
            "{}",
            err.message()
        );
    }

    /// An embedded server that cannot listen here for a privileged port or a
    /// gone address says so as a tunnel does, with the port the agent probed
    /// free (#10161). The probe is made: no test needs root.
    #[test]
    fn a_service_start_on_a_privileged_port_or_a_gone_address_says_why() {
        use std::io::{Error, ErrorKind};
        use termihub_core::service::ServiceError;
        use termihub_core::util::service_cause::ServiceCause;
        let config = |host: &str, port: u16, server_type: &str| {
            json!({
                "id": "srv",
                "name": "Agent server",
                "serverType": server_type,
                "rootDirectory": ".",
                "bindHost": host,
                "port": port,
                "readOnly": true,
            })
        };
        let failed = || ServiceError::StartFailed("Permission denied (os error 13)".into());
        let err = service_start_err_probed(
            "http_server",
            &config("127.0.0.1", 80, "http"),
            failed(),
            |_| Some(Error::from(ErrorKind::PermissionDenied)),
        );
        assert_eq!(err.code() as i64, errors::SERVICE_START_FAILED);
        assert_eq!(
            err.message(),
            "Port 80 needs administrator rights on this computer."
        );
        let (cause, free) = bind_data(&err);
        assert_eq!(cause, Some(ServiceCause::PortPrivileged));
        assert!((8080..=8180).contains(&free.expect("a port")), "{free:?}");
        let err = service_start_err_probed(
            "tftp_server",
            &config("127.0.0.1", 69, "tftp"),
            failed(),
            |_| Some(Error::from(ErrorKind::PermissionDenied)),
        );
        let (cause, free) = bind_data(&err);
        assert_eq!(cause, Some(ServiceCause::PortPrivileged));
        assert!((8069..=8169).contains(&free.expect("a port")), "{free:?}");
        let err = service_start_err_probed(
            "ftp_server",
            &config("10.0.0.7", 2121, "ftp"),
            failed(),
            |_| Some(Error::from(ErrorKind::AddrNotAvailable)),
        );
        assert_eq!(
            err.message(),
            "This computer no longer has the address 10.0.0.7."
        );
        assert_eq!(bind_data(&err), (Some(ServiceCause::AddressGone), None));
        // A failure the probe cannot explain keeps its words and no data.
        let err = service_start_err_probed(
            "http_server",
            &config("127.0.0.1", 8080, "http"),
            failed(),
            |_| None,
        );
        assert_eq!(
            err.message(),
            "Service failed to start: Permission denied (os error 13)"
        );
        assert!(err.data().is_none());
        // Not an embedded server: never probed.
        let err = service_start_err_probed("other", &json!({}), failed(), |_| {
            panic!("probed a service that is no server")
        });
        assert!(err.data().is_none());
    }

    #[tokio::test]
    async fn tool_and_service_methods_require_initialization() {
        let handler = make_handler();
        for method in ["tool.list", "tool.run", "service.list"] {
            let result = dispatch(&handler, method, json!({}), 1).await;
            assert_eq!(
                result["error"]["code"],
                errors::NOT_INITIALIZED,
                "{method} must require initialize"
            );
        }
    }

    // ── tunnel.* (agent-hosted forwarding, #2185) ──────────────────

    #[tokio::test]
    async fn tunnel_methods_require_initialization() {
        let handler = make_handler();
        for method in ["tunnel.start", "tunnel.stop", "tunnel.status"] {
            let result = dispatch(&handler, method, json!({ "tunnelId": "t1" }), 1).await;
            assert_eq!(
                result["error"]["code"],
                errors::NOT_INITIALIZED,
                "{method} must require initialize"
            );
        }
    }

    #[tokio::test]
    async fn tunnel_status_and_stop_report_unknown_tunnel() {
        let handler = make_handler();
        init_handler(&handler).await;

        // Nothing is running, so status reports not-running and stop reports
        // that no tunnel was found — neither is an error.
        let status = dispatch(&handler, "tunnel.status", json!({ "tunnelId": "ghost" }), 2).await;
        assert_eq!(status["result"]["running"], json!(false), "{status}");

        let stop = dispatch(&handler, "tunnel.stop", json!({ "tunnelId": "ghost" }), 3).await;
        assert_eq!(stop["result"]["stopped"], json!(false), "{stop}");
    }

    #[tokio::test]
    async fn tunnel_start_rejects_malformed_params() {
        let handler = make_handler();
        init_handler(&handler).await;

        // Missing `forward`/`sshConfig`: params fail to parse → INVALID_PARAMS.
        let result = dispatch(&handler, "tunnel.start", json!({ "tunnelId": "t1" }), 2).await;
        assert_eq!(result["error"]["code"], errors::INVALID_PARAMS, "{result}");
    }

    // ── Mock managers for DI tests ─────────────────────────────────

    use tokio::sync::Mutex as AsyncMutex;

    use crate::session::definitions::{
        Connection, ConnectionSnapshot, ConnectionStore, ConnectionStoreApi, Folder, FolderSnapshot,
    };
    use crate::session::manager::SessionManagerApi;

    struct MockConnectionStore {
        connections: AsyncMutex<Vec<ConnectionSnapshot>>,
        folders: AsyncMutex<Vec<FolderSnapshot>>,
    }

    impl MockConnectionStore {
        fn new() -> Self {
            Self {
                connections: AsyncMutex::new(Vec::new()),
                folders: AsyncMutex::new(Vec::new()),
            }
        }
    }

    #[async_trait::async_trait]
    impl ConnectionStoreApi for MockConnectionStore {
        async fn get(&self, id: &str) -> Option<ConnectionSnapshot> {
            self.connections
                .lock()
                .await
                .iter()
                .find(|c| c.id == id)
                .cloned()
        }

        async fn create(&self, conn: Connection) -> Result<ConnectionSnapshot, NewerVersionError> {
            let snap = ConnectionSnapshot {
                id: conn.id.clone(),
                name: conn.name,
                session_type: conn.session_type,
                config: conn.config,
                persistent: conn.persistent,
                folder_id: conn.folder_id,
                terminal_options: conn.terminal_options,
                icon: conn.icon,
                icon_color: conn.icon_color,
                icon_emoji: conn.icon_emoji,
                description: conn.description,
                last_used_at: None,
                source_file: None,
            };
            self.connections.lock().await.push(snap.clone());
            Ok(snap)
        }

        async fn update(
            &self,
            id: &str,
            name: Option<String>,
            _session_type: Option<String>,
            _config: Option<serde_json::Value>,
            _persistent: Option<bool>,
            _folder_id: Option<Option<String>>,
            _terminal_options: Option<Option<serde_json::Value>>,
            _icon: Option<Option<String>>,
            _icon_color: Option<Option<String>>,
            _icon_emoji: Option<Option<String>>,
            _description: Option<Option<String>>,
        ) -> Result<Option<ConnectionSnapshot>, NewerVersionError> {
            let mut conns = self.connections.lock().await;
            let Some(conn) = conns.iter_mut().find(|c| c.id == id) else {
                return Ok(None);
            };
            if let Some(n) = name {
                conn.name = n;
            }
            Ok(Some(conn.clone()))
        }

        async fn list(&self) -> (Vec<ConnectionSnapshot>, Vec<FolderSnapshot>) {
            (
                self.connections.lock().await.clone(),
                self.folders.lock().await.clone(),
            )
        }

        async fn delete(&self, id: &str) -> Result<bool, NewerVersionError> {
            let mut conns = self.connections.lock().await;
            let before = conns.len();
            conns.retain(|c| c.id != id);
            Ok(conns.len() < before)
        }

        async fn create_folder(&self, folder: Folder) -> Result<FolderSnapshot, NewerVersionError> {
            let snap = FolderSnapshot {
                id: folder.id,
                name: folder.name,
                parent_id: folder.parent_id,
                is_expanded: folder.is_expanded,
            };
            self.folders.lock().await.push(snap.clone());
            Ok(snap)
        }

        async fn update_folder(
            &self,
            id: &str,
            name: Option<String>,
            _parent_id: Option<Option<String>>,
            _is_expanded: Option<bool>,
        ) -> Result<Option<FolderSnapshot>, NewerVersionError> {
            let mut folders = self.folders.lock().await;
            let Some(folder) = folders.iter_mut().find(|f| f.id == id) else {
                return Ok(None);
            };
            if let Some(n) = name {
                folder.name = n;
            }
            Ok(Some(folder.clone()))
        }

        async fn delete_folder(&self, id: &str) -> Result<bool, NewerVersionError> {
            let mut folders = self.folders.lock().await;
            let before = folders.len();
            folders.retain(|f| f.id != id);
            Ok(folders.len() < before)
        }

        async fn load_external_files(&self, _paths: &[String]) {}
    }

    struct MockMonitoringManager {
        subscribed: Arc<AsyncMutex<Vec<String>>>,
        unsubscribed: Arc<AsyncMutex<Vec<String>>>,
        /// `(host, interval_ms)` of every session-provider subscribe (#3871).
        provider_subscribed: Arc<AsyncMutex<Vec<ProviderSubscribe>>>,
    }

    /// A recorded `(host, interval_ms)` session-provider subscribe (#3871).
    type ProviderSubscribe = (String, Option<u64>);

    impl MockMonitoringManager {
        fn new() -> Self {
            Self {
                subscribed: Arc::new(AsyncMutex::new(Vec::new())),
                unsubscribed: Arc::new(AsyncMutex::new(Vec::new())),
                provider_subscribed: Arc::new(AsyncMutex::new(Vec::new())),
            }
        }
    }

    #[async_trait::async_trait]
    impl MonitoringManagerApi for MockMonitoringManager {
        async fn subscribe(&self, host: &str, _interval_ms: Option<u64>) -> anyhow::Result<()> {
            self.subscribed.lock().await.push(host.to_string());
            Ok(())
        }

        async fn subscribe_provider(
            &self,
            host: &str,
            _provider: Arc<dyn MonitoringProvider + Send + Sync>,
            interval_ms: Option<u64>,
        ) -> anyhow::Result<()> {
            self.provider_subscribed
                .lock()
                .await
                .push((host.to_string(), interval_ms));
            Ok(())
        }

        async fn unsubscribe(&self, host: &str) {
            self.unsubscribed.lock().await.push(host.to_string());
        }

        async fn shutdown(&self) {}
    }

    // ── Mock SessionManager DI tests ───────────────────────────────

    use crate::session::types::{SessionSnapshot, SessionStatus};
    use termihub_core::connection::ConnectionTypeRegistry;

    struct MockSessionManager {
        registry: ConnectionTypeRegistry,
        create_error: Option<SessionCreateError>,
        sessions: Arc<AsyncMutex<Vec<SessionSnapshot>>>,
        /// When set, `create` asks this hub one OTP round first, standing in
        /// for an SSH connect that needs a keyboard-interactive answer (#3375).
        ki_hub: Option<Arc<KiPromptHub>>,
        /// The `unattended` mode of every create, in order (#3877).
        unattended_seen: Arc<AsyncMutex<Vec<bool>>>,
    }

    impl MockSessionManager {
        fn new() -> Self {
            Self {
                registry: crate::registry::build_registry(),
                create_error: None,
                sessions: Arc::new(AsyncMutex::new(Vec::new())),
                ki_hub: None,
                unattended_seen: Arc::new(AsyncMutex::new(Vec::new())),
            }
        }

        fn with_create_error(error: SessionCreateError) -> Self {
            Self {
                registry: crate::registry::build_registry(),
                create_error: Some(error),
                sessions: Arc::new(AsyncMutex::new(Vec::new())),
                ki_hub: None,
                unattended_seen: Arc::new(AsyncMutex::new(Vec::new())),
            }
        }

        fn with_ki_prompt(hub: Arc<KiPromptHub>) -> Self {
            Self {
                ki_hub: Some(hub),
                ..Self::new()
            }
        }
    }

    #[async_trait::async_trait]
    impl SessionManagerApi for MockSessionManager {
        fn registry(&self) -> &ConnectionTypeRegistry {
            &self.registry
        }

        async fn create(
            &self,
            type_id: &str,
            title: String,
            _settings: serde_json::Value,
            definition_id: Option<String>,
        ) -> Result<SessionSnapshot, SessionCreateError> {
            if let Some(hub) = &self.ki_hub {
                ki_prompt_tests::mock_otp_round(hub).await?;
            }
            if let Some(ref e) = self.create_error {
                return Err(match e {
                    SessionCreateError::LimitReached => SessionCreateError::LimitReached,
                    SessionCreateError::InvalidConfig(m) => {
                        SessionCreateError::InvalidConfig(m.clone())
                    }
                    SessionCreateError::BackendFailed(m) => {
                        SessionCreateError::BackendFailed(m.clone())
                    }
                    SessionCreateError::AuthCancelled(m) => {
                        SessionCreateError::AuthCancelled(m.clone())
                    }
                    SessionCreateError::SecondFactorFailed(m) => {
                        SessionCreateError::SecondFactorFailed(m.clone())
                    }
                    SessionCreateError::ConnectFailed(f) => {
                        SessionCreateError::ConnectFailed(f.clone())
                    }
                    SessionCreateError::Cancelled => SessionCreateError::Cancelled,
                });
            }
            let snapshot = SessionSnapshot {
                id: uuid::Uuid::new_v4().to_string(),
                title,
                type_id: type_id.to_string(),
                status: SessionStatus::Running,
                created_at: chrono::Utc::now(),
                last_activity: chrono::Utc::now(),
                attached: false,
                definition_id,
            };
            self.sessions.lock().await.push(snapshot.clone());
            Ok(snapshot)
        }

        async fn create_with_mode(
            &self,
            type_id: &str,
            title: String,
            settings: serde_json::Value,
            definition_id: Option<String>,
            _correlation_id: Option<&str>,
            unattended: bool,
        ) -> Result<SessionSnapshot, SessionCreateError> {
            self.unattended_seen.lock().await.push(unattended);
            self.create(type_id, title, settings, definition_id).await
        }

        async fn list(&self) -> Vec<SessionSnapshot> {
            self.sessions.lock().await.clone()
        }

        async fn get_session_type_id(&self, session_id: &str) -> Option<String> {
            self.sessions
                .lock()
                .await
                .iter()
                .find(|s| s.id == session_id)
                .map(|s| s.type_id.clone())
        }

        async fn session_process_manager(
            &self,
            session_id: &str,
        ) -> Result<
            Arc<dyn ProcessManager + Send + Sync>,
            crate::session::manager::SessionProcessError,
        > {
            use crate::session::manager::SessionProcessError;
            match self.get_session_type_id(session_id).await.as_deref() {
                None => Err(SessionProcessError::Unknown),
                Some("local" | "shell") => Ok(Arc::new(LocalProcessManager::new())),
                Some(other) => Err(SessionProcessError::Unsupported(format!(
                    "no processes for '{other}' in the mock"
                ))),
            }
        }

        async fn close(&self, session_id: &str) -> bool {
            let mut sessions = self.sessions.lock().await;
            let before = sessions.len();
            sessions.retain(|s| s.id != session_id);
            sessions.len() < before
        }

        async fn active_count(&self) -> u32 {
            self.sessions.lock().await.len() as u32
        }

        async fn request_deferred_update(
            &self,
            _binary_path: Option<String>,
            _version: Option<String>,
            _expected_sha256: Option<String>,
            _signature: Option<String>,
            _pinned_version: Option<String>,
        ) -> Result<DeferredUpdateOutcome, DeferredUpdateError> {
            let active = self.sessions.lock().await.len() as u32;
            if active == 0 {
                Ok(DeferredUpdateOutcome::Applying)
            } else {
                Ok(DeferredUpdateOutcome::Deferred {
                    active_sessions: active,
                })
            }
        }

        async fn attach(&self, session_id: &str) -> Result<(), String> {
            // A fixed id standing for a session another desktop holds (#3404).
            if session_id == HELD_BY_PEER_SESSION_ID {
                return Err(crate::session::manager::SESSION_HELD_BY_OTHER.to_string());
            }
            let sessions = self.sessions.lock().await;
            if sessions.iter().any(|s| s.id == session_id) {
                Ok(())
            } else {
                Err("Session not found".to_string())
            }
        }

        async fn detach(&self, session_id: &str) -> Result<(), String> {
            let sessions = self.sessions.lock().await;
            if sessions.iter().any(|s| s.id == session_id) {
                Ok(())
            } else {
                Err("Session not found".to_string())
            }
        }

        async fn write_input(&self, session_id: &str, _data: &[u8]) -> Result<(), String> {
            let sessions = self.sessions.lock().await;
            if sessions.iter().any(|s| s.id == session_id) {
                Ok(())
            } else {
                Err("Session not found".to_string())
            }
        }

        async fn resize(&self, session_id: &str, _cols: u16, _rows: u16) -> Result<(), String> {
            let sessions = self.sessions.lock().await;
            if sessions.iter().any(|s| s.id == session_id) {
                Ok(())
            } else {
                Err("Session not found".to_string())
            }
        }

        async fn get_buffer(
            &self,
            session_id: &str,
        ) -> Result<crate::daemon::client::SessionBuffer, String> {
            let sessions = self.sessions.lock().await;
            if sessions.iter().any(|s| s.id == session_id) {
                Ok(Default::default())
            } else {
                Err("Session not found".to_string())
            }
        }

        async fn set_persistent_buffer_size_bytes(&self, _bytes: usize) {}

        async fn agent_forward_write(&self, _stream_id: &str, _data: Vec<u8>) {}

        async fn agent_forward_close(&self, _stream_id: &str) {}

        async fn agent_forward_connect(
            &self,
            _stream_id: &str,
            host: &str,
            _port: u16,
        ) -> Result<(), String> {
            if host == "unreachable.invalid" {
                Err("cannot reach unreachable.invalid from the agent host".to_string())
            } else {
                Ok(())
            }
        }
    }

    fn make_mock_handler() -> AgentHandler {
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let tmp = std::env::temp_dir().join(format!("termihub-mock-{}.json", uuid::Uuid::new_v4()));
        let conn_store = Arc::new(ConnectionStore::new_temp(tmp));
        let monitoring_manager = Arc::new(crate::monitoring::MonitoringManager::new(
            tx,
            conn_store.clone(),
        ));
        let session_manager = Arc::new(MockSessionManager::new());
        AgentHandler::new(
            session_manager as Arc<dyn SessionManagerApi>,
            conn_store as Arc<dyn ConnectionStoreApi>,
            monitoring_manager as Arc<dyn MonitoringManagerApi>,
        )
        .unwrap()
    }

    /// #5940: a session created from a saved definition stamps the
    /// definition's `last_used_at`, which `connections.list` reports; a
    /// definition never connected reports none.
    #[tokio::test]
    async fn connection_create_from_a_definition_stamps_its_last_use() {
        let handler = make_mock_handler();
        dispatch(&handler, "initialize", init_params(), 1).await;
        let create_def = |name: &str, id: u64| {
            dispatch(
                &handler,
                "connections.create",
                json!({"name": name, "type": "local"}),
                id,
            )
        };
        let used = create_def("Used", 2).await["result"]["id"]
            .as_str()
            .unwrap()
            .to_string();
        let unused = create_def("Unused", 3).await["result"]["id"]
            .as_str()
            .unwrap()
            .to_string();
        let before = chrono::Utc::now().timestamp_millis() as u64;

        let result = dispatch(
            &handler,
            "connection.create",
            json!({"type": "local", "config": {}, "definition_id": used}),
            4,
        )
        .await;
        assert!(result["result"]["session_id"].is_string(), "{result}");

        let list = dispatch(&handler, "connections.list", json!({}), 5).await;
        let conns = list["result"]["connections"].as_array().unwrap();
        let find = |id: &str| conns.iter().find(|c| c["id"] == id).unwrap().clone();
        let stamp = find(&used)["last_used_at"].as_u64().expect("stamped");
        assert!(stamp >= before, "{stamp} < {before}");
        assert!(find(&unused).get("last_used_at").is_none(), "{list}");
    }

    /// #5940: a failed create leaves the definition never-used.
    #[tokio::test]
    async fn a_failed_connection_create_does_not_stamp_the_definition() {
        let handler =
            make_mock_handler_failing(SessionCreateError::BackendFailed("PTY spawn failed".into()));
        dispatch(&handler, "initialize", init_params(), 1).await;
        let def = dispatch(
            &handler,
            "connections.create",
            json!({"name": "Bench", "type": "local"}),
            2,
        )
        .await;
        let id = def["result"]["id"].as_str().unwrap().to_string();
        let result = dispatch(
            &handler,
            "connection.create",
            json!({"type": "local", "config": {}, "definition_id": id}),
            3,
        )
        .await;
        assert!(result["error"].is_object(), "{result}");
        let list = dispatch(&handler, "connections.list", json!({}), 4).await;
        let conn = &list["result"]["connections"][0];
        assert!(conn.get("last_used_at").is_none(), "{list}");
    }

    /// #9472: a Docker session is refused while the agent's Docker switch
    /// is off, and created again once `agent.settingsUpdate` turns it on.
    #[tokio::test]
    async fn connection_create_refuses_docker_while_the_agents_docker_switch_is_off() {
        let handler = make_mock_handler();
        let mut params = init_params();
        params["agentSettings"] = json!({"enableDocker": false});
        let init = dispatch(&handler, "initialize", params, 1).await;
        assert!(init["result"].is_object(), "{init}");

        let docker = json!({"type": "docker", "config": {"image": "alpine"}});
        let refused = dispatch(&handler, "connection.create", docker.clone(), 2).await;
        assert_eq!(
            refused["error"]["code"],
            errors::INVALID_CONFIGURATION,
            "{refused}"
        );
        assert_eq!(
            refused["error"]["message"],
            "Docker sessions are turned off in this agent's settings."
        );
        // Other types are untouched.
        let local = json!({"type": "local", "config": {}});
        let shell = dispatch(&handler, "connection.create", local, 3).await;
        assert!(shell["result"]["session_id"].is_string(), "{shell}");

        let update = json!({"enableDocker": true});
        let applied = dispatch(&handler, "agent.settingsUpdate", update, 4).await;
        assert!(applied["result"].is_object(), "{applied}");
        let created = dispatch(&handler, "connection.create", docker, 5).await;
        assert!(created["result"]["session_id"].is_string(), "{created}");
    }

    /// #9472: an `initialize` without `agentSettings` keeps Docker on.
    #[tokio::test]
    async fn connection_create_allows_docker_when_the_desktop_sends_no_settings() {
        let handler = make_mock_handler();
        init_handler(&handler).await;
        let docker = json!({"type": "docker", "config": {"image": "alpine"}});
        let created = dispatch(&handler, "connection.create", docker, 2).await;
        assert!(created["result"]["session_id"].is_string(), "{created}");
    }

    fn make_mock_handler_failing(error: SessionCreateError) -> AgentHandler {
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let tmp = std::env::temp_dir().join(format!("termihub-mock-{}.json", uuid::Uuid::new_v4()));
        let conn_store = Arc::new(ConnectionStore::new_temp(tmp));
        let monitoring_manager = Arc::new(crate::monitoring::MonitoringManager::new(
            tx,
            conn_store.clone(),
        ));
        let session_manager = Arc::new(MockSessionManager::with_create_error(error));
        AgentHandler::new(
            session_manager as Arc<dyn SessionManagerApi>,
            conn_store as Arc<dyn ConnectionStoreApi>,
            monitoring_manager as Arc<dyn MonitoringManagerApi>,
        )
        .unwrap()
    }

    /// #7397: a create cancelled in flight answers its own code, so the
    /// desktop shows it as cancelled, not failed.
    #[tokio::test]
    async fn mock_session_create_cancelled_returns_request_cancelled() {
        let handler = make_mock_handler_failing(SessionCreateError::Cancelled);
        dispatch(&handler, "initialize", init_params(), 1).await;

        let result = dispatch(
            &handler,
            "connection.create",
            json!({"type": "local", "config": {}}),
            2,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::REQUEST_CANCELLED);
        assert_eq!(result["error"]["message"], "Connect cancelled");
    }

    /// #7397: the agent advertises `request.cancel`.
    #[tokio::test]
    async fn initialize_advertises_request_cancel() {
        let handler = make_handler();
        let result = dispatch(&handler, "initialize", init_params(), 1).await;
        assert_eq!(result["result"]["capabilities"]["requestCancel"], true);
    }

    /// #7946: the agent says its SSH sessions decode raw addresses.
    #[tokio::test]
    async fn initialize_advertises_ssh_raw_paths() {
        let handler = make_handler();
        let result = dispatch(&handler, "initialize", init_params(), 1).await;
        assert_eq!(result["result"]["capabilities"]["sshRawPaths"], true);
    }

    /// #9568, #9570: the agent says it sends telnet commands on its telnet
    /// sessions.
    #[tokio::test]
    async fn initialize_advertises_telnet_commands() {
        let handler = make_handler();
        let result = dispatch(&handler, "initialize", init_params(), 1).await;
        assert_eq!(result["result"]["capabilities"]["telnetCommands"], true);
    }

    #[tokio::test]
    async fn mock_session_create_backend_failed_returns_error() {
        let handler =
            make_mock_handler_failing(SessionCreateError::BackendFailed("PTY spawn failed".into()));
        dispatch(&handler, "initialize", init_params(), 1).await;

        let result = dispatch(
            &handler,
            "connection.create",
            json!({"type": "local", "config": {}}),
            2,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::SESSION_CREATION_FAILED);
        assert!(result["error"]["message"]
            .as_str()
            .unwrap_or("")
            .contains("PTY spawn failed"));
    }

    /// A classified connect failure (e.g. an agent-hosted serial port that is
    /// busy) keeps the pre-0.18.0 code and message and adds the kind as the
    /// optional `data.connect_failure` (#3751); an untyped failure sends no
    /// `data`, exactly as before.
    #[tokio::test]
    async fn mock_session_create_classified_failure_carries_the_kind_in_data() {
        use termihub_core::errors::ConnectFailureKind;
        for kind in ConnectFailureKind::ALL {
            let handler = make_mock_handler_failing(SessionCreateError::ConnectFailed(
                crate::ki_prompt::relay::ClassifiedConnectFailure {
                    kind,
                    message: "Spawn failed: port held".into(),
                },
            ));
            dispatch(&handler, "initialize", init_params(), 1).await;
            let result = dispatch(
                &handler,
                "connection.create",
                json!({"type": "local", "config": {}}),
                2,
            )
            .await;
            assert_eq!(result["error"]["code"], errors::SESSION_CREATION_FAILED);
            assert_eq!(result["error"]["message"], "Spawn failed: port held");
            assert_eq!(result["error"]["data"]["connect_failure"], kind.code());
        }

        let handler =
            make_mock_handler_failing(SessionCreateError::BackendFailed("PTY spawn failed".into()));
        dispatch(&handler, "initialize", init_params(), 1).await;
        let result = dispatch(
            &handler,
            "connection.create",
            json!({"type": "local", "config": {}}),
            2,
        )
        .await;
        assert!(result["error"].get("data").is_none_or(Value::is_null));
    }

    #[tokio::test]
    async fn mock_session_create_limit_reached_returns_error() {
        let handler = make_mock_handler_failing(SessionCreateError::LimitReached);
        dispatch(&handler, "initialize", init_params(), 1).await;

        let result = dispatch(
            &handler,
            "connection.create",
            json!({"type": "local", "config": {}}),
            2,
        )
        .await;
        assert_eq!(result["error"]["code"], errors::SESSION_LIMIT_REACHED);
    }

    #[tokio::test]
    async fn mock_session_create_and_list() {
        let handler = make_mock_handler();
        dispatch(&handler, "initialize", init_params(), 1).await;

        let create_result = dispatch(
            &handler,
            "connection.create",
            json!({"type": "local", "title": "My Shell", "config": {}}),
            2,
        )
        .await;
        assert!(
            create_result.get("result").is_some(),
            "expected session create to succeed: {create_result}"
        );
        let sid = create_result["result"]["session_id"].as_str().unwrap();

        let list_result = dispatch(&handler, "connection.list", json!({}), 3).await;
        let sessions = list_result["result"]["sessions"].as_array().unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0]["session_id"], sid);
    }

    #[tokio::test]
    async fn mock_health_check_counts_sessions() {
        let handler = make_mock_handler();
        dispatch(&handler, "initialize", init_params(), 1).await;

        dispatch(
            &handler,
            "connection.create",
            json!({"type": "local", "config": {}}),
            2,
        )
        .await;

        let result = dispatch(&handler, "health.check", json!({}), 3).await;
        assert_eq!(result["result"]["active_sessions"], 1);
    }

    #[tokio::test]
    async fn mock_connections_create_via_store_trait() {
        let store = Arc::new(MockConnectionStore::new());
        let monitor = Arc::new(MockMonitoringManager::new());

        let (_tx, _rx) = tokio::sync::mpsc::unbounded_channel::<
            crate::protocol::messages::JsonRpcNotification,
        >();
        let _registry = Arc::new(crate::registry::build_registry());
        let session_manager = Arc::new(MockSessionManager::new());

        let handler = AgentHandler::new(
            session_manager as Arc<dyn SessionManagerApi>,
            store.clone() as Arc<dyn ConnectionStoreApi>,
            monitor as Arc<dyn MonitoringManagerApi>,
        )
        .unwrap();
        dispatch(&handler, "initialize", init_params(), 1).await;

        let result = dispatch(
            &handler,
            "connections.create",
            json!({"name": "My SSH", "type": "ssh", "config": {"host": "example.com"}}),
            2,
        )
        .await;
        assert!(
            result.get("result").is_some(),
            "create should succeed: {result}"
        );

        let conns = store.connections.lock().await;
        assert_eq!(conns.len(), 1);
        assert_eq!(conns[0].name, "My SSH");
    }

    // ── Signature refusal error code (#3213) ─────────────────────────────

    #[test]
    fn signature_rejection_maps_to_its_own_error_code() {
        let err = map_deferred_update_error(DeferredUpdateError::SignatureRejected(
            crate::update::UpdateSignatureError::Invalid,
        ));
        assert_eq!(err.code() as i64, errors::UPDATE_SIGNATURE_REJECTED);
        assert!(err.message().contains("signature"));

        // A plain apply failure keeps the generic deferred-update code.
        let err = map_deferred_update_error(DeferredUpdateError::ApplyFailed(anyhow::anyhow!(
            "swap failed"
        )));
        assert_eq!(err.code() as i64, errors::DEFERRED_UPDATE_FAILED);
    }

    /// Keyboard-interactive prompt relay through dispatch + transport (#3375).
    mod ki_prompt_tests;

    /// `agent.crash_reports.*` — listing, reading, caps, invalid names (#3574).
    mod crash_reports_tests;

    /// `agent.logs.*` — listing, reading, caps, redaction, invalid names (#4519).
    mod agent_logs_tests;

    /// `docker.list_containers` — init gate, params, reply mapping (#3424).
    mod docker_list_tests;

    /// `serial.list_ports` — init gate, reply, capability (#5069).
    mod serial_list_tests;

    /// `host.addresses` — init gate, reply, capability (#6086).
    mod host_addresses_tests;

    /// `connection.telnetCommand` against a loopback telnet server (#9568, #9570).
    mod telnet_command_tests;

    /// Update-RPC auth token + matched-downgrade pin (#3213).
    mod update_auth_tests;

    /// `connection.create` correlation id on the session's log span (#3085).
    mod correlation_tests;

    /// `connection.create` reports a local shell's directory fallback (#6757).
    mod directory_fallback_tests;

    /// `connection.create` with `unattended` + its capability (#3877).
    mod unattended_tests;

    /// `connection.output_flow` + its capability (#4416).
    mod output_flow_tests;

    /// `connection.processes.*` for agent-hosted sessions (#3210).
    mod process_tests;

    /// `connection.monitoring.*` for agent-hosted sessions (#3871).
    mod monitoring_tests;

    /// `connection.files.*` for agent-hosted sessions (#3242).
    mod files_tests;

    /// Hosted services shared across `--listen` connections (#3910).
    mod service_registry_tests;

    /// `connections.*` mutations over a newer definitions store (#3920).
    mod definitions_store_tests;

    /// `docs/remote-protocol.md` documents every dispatcher method (#4325).
    mod protocol_doc_tests;
}
