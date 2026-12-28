//! Pure data types and wire-format parse helpers for the agent manager.
//!
//! These are the DTOs exchanged with the remote agent over JSON-RPC and the
//! small helpers that decode the agent's snake_case wire format. They carry no
//! behaviour of their own and are re-exported from the parent `agent_manager`
//! module so every existing `crate::terminal::agent_manager::…` path stays valid.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use termihub_core::protocol::methods::{
    ConnectionDefinition, FolderDefinition, HostSessionEntry, SessionCreateResult, SessionListEntry,
};

/// Capabilities returned by the agent after initialization.
///
/// The `connection_types` field contains full `ConnectionTypeInfo` objects
/// from the agent (with typeId, displayName, icon, schema, capabilities).
/// We store them as raw JSON values so the desktop acts as a pass-through
/// to the frontend without needing to parse the nested structure.
///
/// The TypeScript DTO is generated from this struct via ts-rs
/// (#3802). `#[serde(default)]` fields are emitted optional because older
/// agents omit them; `connectionTypes` is typed as the generated
/// `ConnectionTypeInfo` the entries carry.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct AgentCapabilities {
    #[cfg_attr(
        test,
        ts(type = "Array<import(\"./ConnectionTypeInfo\").ConnectionTypeInfo>")
    )]
    pub connection_types: Vec<Value>,
    pub max_sessions: u32,
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<Vec<String>>", optional))]
    pub available_shells: Vec<String>,
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<Vec<String>>", optional))]
    pub available_serial_ports: Vec<String>,
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub docker_available: bool,
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<Vec<String>>", optional))]
    pub available_docker_images: Vec<String>,
    /// Whether the remote system supports `/proc`-based monitoring.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub monitoring_supported: bool,
    /// Whether the agent streams tool runs (`tool.start` / `tool.cancel` with
    /// `tool.event` / `tool.done` notifications, #3353). `false` for older agents,
    /// which only offer the collect-and-return `tool.run`.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub tool_streaming: bool,
    /// Whether the agent serves an agent-hosted embedded server's access log
    /// and detailed stats (`embedded_server.activity`, #3453). `false` for older
    /// agents, whose hosted servers show "not supported by this agent version".
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub embedded_server_activity: bool,
    /// Whether the agent lists / kills processes inside agent-hosted SSH,
    /// Docker and WSL sessions (protocol 0.20.0, #3210). `false` for older
    /// agents, whose such sessions show "update the agent" in the process table.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub session_processes: bool,
    /// Whether the agent monitors agent-hosted SSH, Docker and WSL sessions
    /// through their own backends (protocol 0.21.0, #3871). `false` for older
    /// agents, whose such sessions show "update the agent" in the status bar.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub session_monitoring: bool,
    /// Whether the agent browses files inside agent-hosted SSH, Docker, FTP
    /// and WSL sessions through their own backends (protocol 0.22.0, #3242).
    /// `false` for older agents, whose such sessions' file browser says to
    /// update the agent.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub session_files: bool,
    /// Whether the agent connects unattended on request — a
    /// `connection.create` with `unattended: true` never prompts and refuses
    /// with a typed kind instead (protocol 0.23.0, #3877). `false` for older
    /// agents, which a scheduled run skips as "agent too old".
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub unattended_connect: bool,
    /// Whether the agent serves offset-addressed file slices
    /// (`connection.files.read_range` / `write_range`, protocol 0.26.0,
    /// #3587), letting an agent-hosted session run queued, resumable
    /// transfers. `false` for older agents, whose sessions keep whole-file
    /// transfers.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub file_ranges: bool,
    /// Whether the agent pauses an agent-hosted session's output on
    /// `connection.output_flow` (protocol 0.27.0, #4416), backpressuring the
    /// program on the agent host. `false` for older agents, whose sessions are
    /// never paused (the terminal's staged-output cap applies instead).
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub output_flow: bool,
    /// Which of chmod / chown / symlink the agent host's own file system
    /// performs (protocol 0.29.0, #4601) — what an agent-hosted local session
    /// and the remote-desktop agent-host file channel offer. `None` for older
    /// agents, whose local sessions keep the session-type answer (all three).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(
        test,
        ts(type = "import(\"./FileAttributeOps\").FileAttributeOps", optional)
    )]
    pub host_file_attribute_ops: Option<termihub_core::files::FileAttributeOps>,
    /// Whether the agent performs an atomic exclusive create on its host's own
    /// file system (`connection.files.write_range` with `create_new`, protocol
    /// 0.30.0, #4433), which the remote-desktop upload claims its name with.
    /// `false` for older agents: they would ignore the flag and truncate, so
    /// the desktop never sends it to them.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub file_create_new: bool,
    /// Whether the agent stores an icon colour and emoji on its saved
    /// connection definitions (protocol 0.33.0, #5021). `false` for older
    /// agents: they would ignore the keys, so the connection editor hides the
    /// controls for their definitions.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub definition_icon_style: bool,
    /// Whether the agent stores an optional one-line description on its saved
    /// connection definitions (protocol 0.42.0, #5769). `false` for older
    /// agents: they would ignore the key, so the connection editor hides the
    /// Description field for their definitions.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub connection_description: bool,
    /// Whether the agent serves `serial.list_ports` — a fresh enumeration of
    /// its host's serial ports (protocol 0.34.0, #5069), which the connection
    /// editor polls while an agent-hosted serial Port field is visible. `false`
    /// for older agents, whose Port field keeps the `available_serial_ports`
    /// snapshot taken at connect.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub serial_port_rescan: bool,
    /// Whether the agent shortens files (`connection.files.truncate`,
    /// protocol 0.41.0, #5736), which a crashed agent-hosted upload trims its
    /// remote partial back to the last checkpoint with. `false` for older
    /// agents, whose uploads restart from zero instead.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub file_truncate: bool,
    /// Whether the agent moves a finished partial over a file in one step
    /// (`connection.files.rename` with `replace`, protocol 0.57.0, #7361),
    /// which an agent-hosted upload stages its bytes for. `false` for older
    /// agents, whose uploads write the destination in place.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub file_replace: bool,
    /// Whether the agent cancels a `connection.create` in flight on
    /// `request.cancel` and on `agent.shutdown` (protocol 0.59.0, #7397), so
    /// closing a tab that waits for a one-time code tears its half-made
    /// connection down. `false` for older agents, whose open prompts are
    /// answered with a cancel instead.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub request_cancel: bool,
    /// Whether the agent's SSH sessions take a raw address (a path that is
    /// not valid UTF-8, by its bytes) and send its bytes to the server
    /// (`sshRawPaths`, protocol 0.63.0, #7946), so a name that is not valid
    /// UTF-8 may be copied onto such a session from another one. `false` for
    /// older agents, which would send the raw address on as text.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub ssh_raw_paths: bool,
    /// Whether the agent lists its host's network addresses (`host.addresses`,
    /// protocol 0.46.0, #6086), which the file server editor offers to choose
    /// from. `false` for older agents, for which the address is typed.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub host_addresses: bool,
    /// Whether the agent sends telnet commands — a break (`IAC BRK`) or an Are
    /// You There (`IAC AYT`) — on an agent-hosted telnet session
    /// (`connection.telnetCommand`, protocol 0.67.0, #9568, #9570), so its tab
    /// offers Send break and Are you there. `false` for older agents, whose
    /// telnet tabs show neither.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub telnet_commands: bool,
    /// Agent binary version string, e.g. "1.4.2".
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<String>", optional))]
    pub agent_version: String,
}

/// One update for a streaming tool run (#3353), routed by the agent I/O task
/// from the run's `tool.event` / `tool.done` notifications.
#[derive(Debug, Clone)]
pub enum ToolRunMessage {
    /// A batch of streamed events, in emission order.
    Events(Vec<termihub_core::tool::ToolEvent>),
    /// The run finished (always the last message).
    Done(termihub_core::protocol::methods::ToolDoneNotification),
}

/// Where the agent I/O task delivers one streaming run's updates. Dropped (the
/// receiver sees the channel close) when the agent transport breaks.
pub type ToolRunSender = tokio::sync::mpsc::UnboundedSender<ToolRunMessage>;

/// Result of connecting to an agent.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct AgentConnectResult {
    pub capabilities: AgentCapabilities,
    pub agent_version: String,
    pub protocol_version: String,
}

/// Info about a remote session on the agent.
///
/// Deserialised from the agent's snake_case wire format (see `docs/remote-protocol.md`)
/// and re-serialised to camelCase for the Tauri IPC layer that ferries it to
/// the React frontend.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[cfg_attr(test, ts(rename_all = "camelCase"))]
#[serde(rename_all(serialize = "camelCase"))]
pub struct AgentSessionInfo {
    pub session_id: String,
    pub title: String,
    #[serde(rename = "type")]
    pub session_type: String,
    pub status: String,
    pub attached: bool,
    /// ID of the saved connection definition this session was created from,
    /// when known. Lets the desktop re-link an active agent session to its
    /// source definition (e.g. to derive the persistent connectionId for reattach).
    #[serde(default)]
    #[cfg_attr(test, ts(optional = nullable))]
    pub definition_id: Option<String>,
    /// A local shell's missing starting directory, from `connection.create`
    /// (#6757). Desktop-internal: the proxy reports it as the session's
    /// [`directory_fallback`](termihub_core::connection::ConnectionType::directory_fallback),
    /// so it is never sent over IPC with the session list.
    #[serde(default, skip_serializing)]
    #[cfg_attr(test, ts(skip))]
    pub directory_fallback: Option<termihub_core::connection::DirectoryFallback>,
    /// A serial session's ModemManager advisory, from `connection.create`
    /// (#7497). Desktop-internal like `directory_fallback`: the proxy reports
    /// it as the session's
    /// [`serial_advisory`](termihub_core::connection::ConnectionType::serial_advisory).
    #[serde(default, skip_serializing)]
    #[cfg_attr(test, ts(skip))]
    pub serial_advisory: Option<termihub_core::connection::SerialPortAdvisory>,
}

/// Info about a saved connection definition on the agent.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct AgentDefinitionInfo {
    pub id: String,
    pub name: String,
    pub session_type: String,
    #[cfg_attr(test, ts(type = "Record<string, unknown>"))]
    pub config: Value,
    pub persistent: bool,
    pub folder_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(
        test,
        ts(as = "Option<crate::connection::config::TerminalOptions>", optional)
    )]
    pub terminal_options: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub icon: Option<String>,
    /// Icon colour: a palette name or `#rrggbb` (#5021).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub icon_color: Option<String>,
    /// Single-emoji icon shown instead of the glyph (#5021).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub icon_emoji: Option<String>,
    /// Optional one-line description shown muted under the name (#5769).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
    /// When a session was last created from this definition (#5940), Unix
    /// milliseconds; absent when never used or from an agent older than 0.43.0.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "number"))]
    pub last_used_at: Option<u64>,
    /// Source file path on the remote host, or `None` for the primary store.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub source_file: Option<String>,
}

/// Info about a folder on the agent.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct AgentFolderInfo {
    pub id: String,
    pub name: String,
    pub parent_id: Option<String>,
    pub is_expanded: bool,
}

/// Combined connections and folders data from an agent.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct AgentConnectionsData {
    pub connections: Vec<AgentDefinitionInfo>,
    pub folders: Vec<AgentFolderInfo>,
}

// The agent replies (`connections.list` / `.create` / `.update` and the
// `.folders.*` twins) are deserialized into the shared wire DTOs
// [`ConnectionDefinition`] / [`FolderDefinition`] (one definition of
// the snake_case wire, shared with the agent that emits it) and re-serialized to
// the desktop's camelCase Tauri→frontend DTOs via these `From` conversions. This
// replaces the old hand-written `serde_json::Value` field indexing.

impl From<ConnectionDefinition> for AgentDefinitionInfo {
    fn from(d: ConnectionDefinition) -> Self {
        AgentDefinitionInfo {
            id: d.id,
            name: d.name,
            session_type: d.session_type,
            config: d.config,
            persistent: d.persistent,
            folder_id: d.folder_id,
            terminal_options: d.terminal_options,
            icon: d.icon,
            icon_color: d.icon_color,
            icon_emoji: d.icon_emoji,
            description: d.description,
            last_used_at: d.last_used_at,
            source_file: d.source_file,
        }
    }
}

impl From<FolderDefinition> for AgentFolderInfo {
    fn from(f: FolderDefinition) -> Self {
        AgentFolderInfo {
            id: f.id,
            name: f.name,
            parent_id: f.parent_id,
            is_expanded: f.is_expanded,
        }
    }
}

/// A freshly-created session reply (`connection.create`) becomes an
/// [`AgentSessionInfo`]. A brand-new session is never already
/// attached, so `attached` is `false`; the agent's `created_at` is bookkeeping
/// the desktop DTO does not carry.
impl From<SessionCreateResult> for AgentSessionInfo {
    fn from(r: SessionCreateResult) -> Self {
        AgentSessionInfo {
            session_id: r.session_id,
            title: r.title,
            session_type: r.session_type,
            status: r.status,
            attached: false,
            definition_id: r.definition_id,
            directory_fallback: r.directory_fallback,
            serial_advisory: r.serial_advisory,
        }
    }
}

/// A `connection.list` entry (`SessionListEntry`) becomes an
/// [`AgentSessionInfo`], carrying the agent's `attached` flag; the
/// `created_at`/`last_activity` timestamps are bookkeeping the desktop DTO does
/// not carry.
impl From<SessionListEntry> for AgentSessionInfo {
    fn from(e: SessionListEntry) -> Self {
        AgentSessionInfo {
            session_id: e.session_id,
            title: e.title,
            session_type: e.session_type,
            status: e.status,
            attached: e.attached,
            definition_id: e.definition_id,
            directory_fallback: None,
            serial_advisory: None,
        }
    }
}

/// A session running on the agent host with who controls it (#3369) — one
/// `connection.list_host_sessions` entry, re-serialised to camelCase for the
/// frontend.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct AgentHostSessionInfo {
    pub session_id: String,
    pub title: String,
    #[serde(rename = "type")]
    pub session_type: String,
    pub status: String,
    pub created_at: String,
    pub last_activity: String,
    /// `"self"` (this desktop), `"none"` (running unattached) or `"other"`
    /// (another desktop holds it; opening it is a takeover).
    #[cfg_attr(test, ts(type = "\"self\" | \"none\" | \"other\""))]
    pub holder: String,
    pub definition_id: Option<String>,
}

impl From<HostSessionEntry> for AgentHostSessionInfo {
    fn from(e: HostSessionEntry) -> Self {
        AgentHostSessionInfo {
            session_id: e.session_id,
            title: e.title,
            session_type: e.session_type,
            status: e.status,
            created_at: e.created_at,
            last_activity: e.last_activity,
            holder: e.holder,
            definition_id: e.definition_id,
        }
    }
}

/// Result of listing an agent host's running sessions (#3369).
///
/// `supported == false` means the agent predates `connection.list_host_sessions`
/// (it answered "method not found"); the UI then disables the entry point with
/// a reason instead of showing an empty list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct AgentHostSessionsResult {
    pub supported: bool,
    pub sessions: Vec<AgentHostSessionInfo>,
}

/// Decode a `connection.list_host_sessions` reply (#3369). An older agent's
/// JSON-RPC `METHOD_NOT_FOUND` (-32601) reply — surfaced by `send_request` as
/// [`TerminalError::AgentUnsupported`](crate::utils::errors::TerminalError::AgentUnsupported),
/// classified by code, never by message text (#3408) — maps to
/// `supported: false`; any other error is returned as-is. Malformed entries are dropped, not fatal to the whole list.
pub fn parse_host_sessions_reply(
    reply: Result<Value, crate::utils::errors::TerminalError>,
) -> Result<AgentHostSessionsResult, crate::utils::errors::TerminalError> {
    match reply {
        Ok(result) => {
            let sessions = result["sessions"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| {
                            serde_json::from_value::<HostSessionEntry>(v.clone())
                                .ok()
                                .map(AgentHostSessionInfo::from)
                        })
                        .collect()
                })
                .unwrap_or_default();
            Ok(AgentHostSessionsResult {
                supported: true,
                sessions,
            })
        }
        Err(crate::utils::errors::TerminalError::AgentUnsupported(_)) => {
            Ok(AgentHostSessionsResult {
                supported: false,
                sessions: Vec::new(),
            })
        }
        Err(e) => Err(e),
    }
}
