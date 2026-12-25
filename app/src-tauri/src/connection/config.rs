use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::credential::crypto::EncryptedEnvelope;
use crate::terminal::backend::{ConnectionConfig, RemoteAgentConfig};

fn default_true() -> bool {
    true
}

fn default_log_level() -> String {
    "info".to_string()
}

fn default_starting_directory() -> String {
    "~".to_string()
}

fn default_persistent_buffer_mb() -> u32 {
    1
}

/// Runtime behaviour preferences for a connected remote agent.
///
/// Stored locally with the connection profile; sent to the agent on startup
/// and on live updates via the `agent.settingsUpdate` JSON-RPC method.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct AgentSettings {
    /// Start the system monitoring subsystem on agent startup.
    #[serde(default = "default_true")]
    pub enable_monitoring: bool,
    /// Start the SFTP file-browser subsystem on agent startup.
    #[serde(default = "default_true")]
    pub enable_file_browser: bool,
    /// Enable Docker/Podman session support on agent startup.
    #[serde(default = "default_true")]
    pub enable_docker: bool,
    /// Preferred shell for new sessions. `None` means auto-detect.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_shell: Option<String>,
    /// Default working directory for new sessions.
    #[serde(default = "default_starting_directory")]
    pub starting_directory: String,
    /// Agent log level: "error", "warn", "info", "debug", "trace".
    // ts-rs widens `String` to `string`; restore the literal union the frontend
    // `AgentSettings.logLevel` used.
    #[serde(default = "default_log_level")]
    #[cfg_attr(
        test,
        ts(type = "\"error\" | \"warn\" | \"info\" | \"debug\" | \"trace\"")
    )]
    pub log_level: String,
    /// Enable verbose JSON-RPC protocol tracing in agent logs.
    #[serde(default)]
    pub verbose_tracing: bool,
    /// Ring-buffer size for persistent sessions in MiB (1–64).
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
            starting_directory: "~".to_string(),
            log_level: "info".to_string(),
            verbose_tracing: false,
            persistent_scrollback_buffer_size_mb: 1,
        }
    }
}

/// Convert the persisted desktop settings into the shared `initialize` wire
/// DTO (#3226). The desktop type stays separate because it carries
/// the frontend binding (ts-rs) and desktop defaults (`startingDirectory: "~"`);
/// both serialize to the same camelCase object. The exhaustive destructure makes
/// adding a desktop field without mapping it a compile error.
impl From<&AgentSettings> for termihub_core::protocol::methods::AgentSettings {
    fn from(settings: &AgentSettings) -> Self {
        let AgentSettings {
            enable_monitoring,
            enable_file_browser,
            enable_docker,
            default_shell,
            starting_directory,
            log_level,
            verbose_tracing,
            persistent_scrollback_buffer_size_mb,
        } = settings;
        Self {
            enable_monitoring: *enable_monitoring,
            enable_file_browser: *enable_file_browser,
            enable_docker: *enable_docker,
            default_shell: default_shell.clone(),
            starting_directory: starting_directory.clone(),
            log_level: log_level.clone(),
            verbose_tracing: *verbose_tracing,
            persistent_scrollback_buffer_size_mb: *persistent_scrollback_buffer_size_mb,
        }
    }
}

/// Per-connection terminal display options.
///
/// Every modelled field is omitted from the wire when unset, so the generated
/// TypeScript marks them all optional (`field?: T`) via `optional_fields`.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(
    test,
    ts(export, export_to = "../../src/types/generated/", optional_fields)
)]
#[serde(rename_all = "camelCase")]
pub struct TerminalOptions {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub horizontal_scrolling: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font_family: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font_size: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scrollback_buffer: Option<u32>,
    /// Cursor shape. Stored as a free string (the backend never interprets it),
    /// but the frontend only ever writes one of the xterm.js cursor styles, so
    /// the generated type narrows it to that union.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "\"block\" | \"underline\" | \"bar\""))]
    pub cursor_style: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cursor_blink: Option<bool>,
    /// Per-connection line-ending override ("cr", "lf", or "crlf").
    ///
    /// Narrowed in the generated type to the frontend `LineEnding` union
    /// (`app/src/types/terminal.ts`), which falls back to the global default.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "\"cr\" | \"lf\" | \"crlf\""))]
    pub line_ending: Option<String>,
    /// Per-connection terminal line-height multiplier (may be fractional).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_height: Option<f64>,
    /// When `true`, this connection's session output is logged to a file on
    /// connect (#1960).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub log_to_file: Option<bool>,
    /// When logging to a file, prefix each line with a timestamp (#1960).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub log_timestamps: Option<bool>,
    /// Per-connection syntax-highlighting override (epic #1696).
    ///
    /// Stored opaquely as JSON — the backend never introspects it, so it
    /// follows the [`crate::terminal::backend::ConnectionConfig::settings`]
    /// precedent rather than duplicating the frontend's nested schema in Rust.
    /// The generated type therefore points at the frontend-owned
    /// `ConnectionHighlightingConfig` (`app/src/types/syntaxHighlighting.ts`)
    /// through an inline `import()` type, since ts-rs cannot import a
    /// non-generated module itself.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(
        test,
        ts(
            optional,
            type = "import(\"../syntaxHighlighting\").ConnectionHighlightingConfig"
        )
    )]
    pub syntax_highlighting: Option<serde_json::Value>,
    /// Forward-compatibility catch-all (#2311).
    ///
    /// Preserves any field the frontend `TerminalOptions` interface
    /// (`app/src/types/terminal.ts`) carries that this struct does not model
    /// explicitly. Without it, an unmodelled key is silently dropped on the
    /// save/load round-trip and the user loses that per-connection option on the
    /// next restart — the exact defect class behind #2261, #2309 and this
    /// hardening. Unknown keys round-trip verbatim instead. Empty by default, so
    /// a flattened empty map contributes nothing to the serialized output.
    ///
    /// Skipped in the generated type: the frontend never reads or writes these
    /// keys by name (they are, by definition, fields this struct does not know),
    /// and flattening an open map would widen every `TerminalOptions` to an
    /// index signature, erasing the typed fields above.
    #[serde(flatten)]
    #[cfg_attr(test, ts(skip))]
    pub extra: serde_json::Map<String, serde_json::Value>,
}

// ---------------------------------------------------------------------------
// On-disk types (v2 nested tree format)
// ---------------------------------------------------------------------------

/// Fields of a persisted node (folder, connection or agent) that this build
/// does not know (#3947).
///
/// A newer desktop may add per-node fields without bumping the schema version
/// (an additive change needs no migration), so an older desktop that loads and
/// re-saves the file must carry them through instead of erasing them. The
/// map is empty for every node this build wrote itself, so it adds nothing to
/// the serialized output.
pub type NodeExtra = serde_json::Map<String, serde_json::Value>;

/// A node in the connection tree stored on disk.
///
/// Folders contain children; connections are leaf nodes.
/// Neither has an `id` — identity is determined by name within the parent.
// Both variants are intentionally value-carrying persistence nodes: a
// `Connection` inlines its `ConnectionConfig` and `TerminalOptions` (the latter
// grew with the #2311 flatten catch-all). Boxing a field to shrink the enum
// would add heap indirection to every tree node — an unhelpful trade for a
// short-lived (de)serialization type — so the size skew is accepted.
#[allow(clippy::large_enum_variant)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ConnectionTreeNode {
    /// A folder containing child nodes.
    #[serde(rename_all = "camelCase")]
    Folder {
        name: String,
        #[serde(default)]
        is_expanded: bool,
        #[serde(default)]
        children: Vec<ConnectionTreeNode>,
        /// Optional folder icon colour: a named palette entry or a `#rrggbb`
        /// hex string (#5020). Opaque to the backend.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        icon_color: Option<String>,
        /// Optional single-emoji folder icon (#5020). Opaque to the backend.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        icon_emoji: Option<String>,
        /// Unknown per-node fields, kept verbatim (#3947).
        #[serde(flatten)]
        extra: NodeExtra,
    },
    /// A saved connection.
    #[serde(rename_all = "camelCase")]
    Connection {
        name: String,
        config: ConnectionConfig,
        #[serde(skip_serializing_if = "Option::is_none")]
        terminal_options: Option<TerminalOptions>,
        /// Optional per-connection icon identifier chosen in the UI.
        ///
        /// Mirrors the frontend `SavedConnection.icon`
        /// (`app/src/types/connection.ts`). Persisted on disk so the user's icon
        /// choice survives a save/load round-trip (#2316).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        icon: Option<String>,
        /// Optional icon colour: a named palette entry (e.g. `"blue"`) or a
        /// `#rrggbb` hex string (#5008). Opaque to the backend.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        icon_color: Option<String>,
        /// Optional single-emoji icon that replaces the type icon (#5008).
        /// Opaque to the backend.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        icon_emoji: Option<String>,
        /// Optional short description the user wrote (#5757), shown muted
        /// under the name in the sidebar. Absent on disk = no description.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        description: Option<String>,
        /// When this connection last connected successfully (#5940), Unix
        /// milliseconds. Stamped by the backend on each successful connect;
        /// absent on disk = never used (and in files written before #5940).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        last_used_at: Option<u64>,
        /// Starred by the user (#7230): listed in the pinned Favorites group at
        /// the top of the connection tree. Absent on disk = not starred.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        favorite: bool,
        /// Unknown per-node fields, kept verbatim (#3947).
        #[serde(flatten)]
        extra: NodeExtra,
    },
}

/// The last known look of a starred connection saved on a remote agent
/// (#7237): enough to list it in the Favorites group while the agent is
/// offline. The definition itself stays on the agent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct FavoriteConnectionDetails {
    /// The definition's name.
    pub name: String,
    /// The definition's session type (`shell`, `serial`, `vnc`, …).
    pub session_type: String,
    /// The shell of a shell definition, for its icon.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub shell: Option<String>,
    /// The definition's custom icon.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub icon: Option<String>,
    /// The definition's icon colour.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub icon_color: Option<String>,
    /// The definition's emoji icon.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub icon_emoji: Option<String>,
}

/// A saved remote agent definition (SSH transport config only, no ephemeral state).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct SavedRemoteAgent {
    pub id: String,
    pub name: String,
    /// Optional short description the user wrote (#5770), shown muted under
    /// the name in the sidebar. Absent when unset, so older files round-trip
    /// unchanged.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
    pub config: RemoteAgentConfig,
    /// Ids of this agent's saved connection definitions the user starred
    /// (#7230), listed in the pinned Favorites group. Kept here, with the
    /// saved agent, so it works with every agent version and travels with an
    /// export. Absent when empty, so older files round-trip unchanged.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(as = "Option<Vec<String>>", optional))]
    pub favorite_connections: Vec<String>,
    /// The last known look of each starred definition (#7237), keyed by its
    /// id: what the Favorites group shows while the agent is offline (after a
    /// restart, before it connects). Refreshed each time the agent reports its
    /// definitions. Absent when empty, so older files round-trip unchanged.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    #[cfg_attr(
        test,
        ts(as = "Option<BTreeMap<String, FavoriteConnectionDetails>>", optional)
    )]
    pub favorite_connection_details: BTreeMap<String, FavoriteConnectionDetails>,
    /// Runtime preferences sent to the agent on startup and on live updates.
    #[serde(default)]
    pub agent_settings: AgentSettings,
    /// The installed agent came from a binary no trusted termiHub key verified
    /// (#7776): a local file without a valid `.sig`, or an unsigned dev build.
    /// The agent row shows an "Unverified agent" badge until a verified
    /// install or update replaces it. Owned by the backend: a save from the
    /// editor keeps the stored value. Absent when false.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub unverified_install: bool,
    /// The root `termihub-agent` service an earlier setup's "Install as
    /// service" option wrote is still on the host (#7858): the root command
    /// that removes it. Set when an update could not remove it, cleared once
    /// a setup or update finds it gone. The agent row keeps a warning strip
    /// while it is set. Owned by the backend, like the
    /// unverified-install mark. Absent when there is none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub legacy_service_command: Option<String>,
    /// Unknown fields of this agent entry in `connections.json`, kept verbatim
    /// so a same-version load → save does not erase them (#3947).
    ///
    /// This struct is both the on-disk entry and the IPC shape, so the map is
    /// flattened on the wire too. Only the on-disk value is authoritative: the
    /// manager replaces whatever an IPC save carries with the fields the entry
    /// already had on disk, so keys the frontend adds are never persisted.
    /// Skipped in the generated type, which keeps its exact typed shape.
    #[serde(flatten)]
    #[cfg_attr(test, ts(skip))]
    pub extra: NodeExtra,
}

/// Top-level schema for the connections JSON file (v2 nested format).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectionStore {
    pub version: String,
    pub children: Vec<ConnectionTreeNode>,
    #[serde(default)]
    pub agents: Vec<SavedRemoteAgent>,
    /// Unknown top-level keys, preserved verbatim for forward compatibility.
    #[serde(flatten, default, skip_serializing_if = "serde_json::Map::is_empty")]
    pub extra: serde_json::Map<String, serde_json::Value>,
}

impl ConnectionStore {
    /// The top-level keys the typed store owns; every other key is `extra`.
    pub const KNOWN_FIELDS: [&'static str; 3] = ["version", "children", "agents"];
}

impl Default for ConnectionStore {
    fn default() -> Self {
        Self {
            version: <Self as crate::utils::migrate::VersionedStore>::CURRENT_VERSION.to_string(),
            children: Vec::new(),
            agents: Vec::new(),
            extra: serde_json::Map::new(),
        }
    }
}

impl crate::utils::migrate::VersionedStore for ConnectionStore {
    const STORE_NAME: &'static str = "connections.json";
    /// v2 is the nested tree format (legacy v1 flat files predate the versioned
    /// layer). v3 keeps the same shape but plugin-provided connection
    /// types are persisted under their stable `plugin:<plugin-id>:<type>` id. The
    /// bump is what makes that downgrade-safe: an older build sees a newer schema
    /// and refuses to overwrite the file instead of mangling ids it cannot read.
    ///
    /// v1/v2 → v3 is structurally the identity. Rewriting legacy plugin type ids
    /// needs the installed plugins' manifests, so it runs as the post-load pass in
    /// [`crate::connection::plugin_type_ids`] — on every load, so an id whose
    /// plugin is installed later still heals.
    ///
    /// v4 unifies the reconnect setting: the SSH-only
    /// `resilientReconnect` key (default off) becomes the shared `autoReconnect`
    /// key (default **on**). The step renames the key in every saved connection,
    /// preserving the user's explicit value; a connection without either key now
    /// means "on". The bump makes it downgrade-safe: an older build refuses to
    /// overwrite a v4 file instead of silently dropping the renamed setting.
    ///
    /// v5 (#2901) unifies the FTP connect timeout: FTP's legacy
    /// `timeoutSecs` key becomes the shared `connectTimeoutSecs` key (the one
    /// SSH/telnet use), preserving the user's value. The rename is scoped to
    /// `ftp` connections — another type's own `timeoutSecs` is untouched. The
    /// bump makes it downgrade-safe: a v4 build, whose FTP form is keyed by
    /// `timeoutSecs`, refuses to overwrite a v5 file instead of re-saving the
    /// FTP timeout under its default.
    ///
    /// v6 (#5009) switches the command-mark shell hook off once: local and SSH
    /// connections saved with the old default `shellIntegration: true` load
    /// with `false`, because the file browser now follows a shell without a
    /// hook and the hook is opt-in. Saving at v6 records that the reset ran,
    /// so an opt-in made afterwards is kept.
    ///
    /// v7 (#5013) does the same for WSL connections, whose file browser now
    /// also follows the shell without a hook.
    const CURRENT_VERSION: u32 = 7;

    /// Granular per-node recovery of the migrated document — see
    /// [`super::storage::salvage_connection_store`].
    fn salvage(value: serde_json::Value, file_name: &str) -> crate::utils::migrate::Salvage<Self> {
        super::storage::salvage_connection_store(&value, file_name)
    }

    fn migrate(
        mut value: serde_json::Value,
        from_version: u32,
    ) -> anyhow::Result<serde_json::Value> {
        if let Some(children) = value.get_mut("children") {
            if from_version < 4 {
                migrate_auto_reconnect_nodes(children);
            }
            if from_version < 5 {
                migrate_type_scoped_settings_nodes(children);
            }
            if from_version < 6 {
                migrate_shell_hook_nodes(children, reset_old_shell_hook_default);
            }
            if from_version < 7 {
                migrate_shell_hook_nodes(children, reset_old_wsl_shell_hook_default);
            }
        }
        Ok(value)
    }
}

use termihub_core::connection::shell_hook::{
    reset_old_shell_hook_default, reset_old_wsl_shell_hook_default,
};

/// v5 → v6 (#5009) and v6 → v7 (#5013) steps: switch the old default
/// `shellIntegration: true` off with `reset` (local / SSH, then WSL) for
/// every saved connection, recursing through folders.
fn migrate_shell_hook_nodes(
    nodes: &mut serde_json::Value,
    reset: fn(&str, &mut serde_json::Value) -> bool,
) {
    let Some(nodes) = nodes.as_array_mut() else {
        return;
    };
    for node in nodes {
        if let Some(config) = node.get_mut("config") {
            let type_id = config
                .get("type")
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned);
            if let (Some(type_id), Some(settings)) = (type_id, config.get_mut("config")) {
                reset(&type_id, settings);
            }
        }
        if let Some(children) = node.get_mut("children") {
            migrate_shell_hook_nodes(children, reset);
        }
    }
}

/// v4 → v5 step: apply the type-scoped legacy-key renames (FTP's `timeoutSecs`
/// → `connectTimeoutSecs`) to every saved connection's settings bag, recursing
/// through folders.
///
/// Operates on raw JSON so it runs before the typed parse; a node without a
/// string `config.type` is left untouched for the typed parse / recovery path to
/// judge.
fn migrate_type_scoped_settings_nodes(nodes: &mut serde_json::Value) {
    let Some(nodes) = nodes.as_array_mut() else {
        return;
    };
    for node in nodes {
        if let Some(config) = node.get_mut("config") {
            let type_id = config
                .get("type")
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned);
            if let (Some(type_id), Some(settings)) = (type_id, config.get_mut("config")) {
                termihub_core::connection::normalize_connection_settings(&type_id, settings);
            }
        }
        if let Some(children) = node.get_mut("children") {
            migrate_type_scoped_settings_nodes(children);
        }
    }
}

/// v3 → v4 step: rewrite the legacy `resilientReconnect` key to `autoReconnect`
/// in every saved connection's settings bag, recursing through folders.
///
/// Operates on raw JSON so it runs before the typed parse; anything that is not
/// shaped like a tree node is left untouched for the typed parse / recovery path
/// to judge.
fn migrate_auto_reconnect_nodes(nodes: &mut serde_json::Value) {
    let Some(nodes) = nodes.as_array_mut() else {
        return;
    };
    for node in nodes {
        if let Some(settings) = node.get_mut("config").and_then(|c| c.get_mut("config")) {
            termihub_core::connection::normalize_auto_reconnect(settings);
        }
        if let Some(children) = node.get_mut("children") {
            migrate_auto_reconnect_nodes(children);
        }
    }
}

/// Schema for external connection files. Same nested format with an optional `name`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExternalConnectionStore {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Stable identity of this file, scoping the credentials of its
    /// connections (#3591). Written by termiHub the first time it sees the
    /// file and carried along when the file is renamed or moved; see
    /// [`credential_scope`](super::credential_scope).
    #[serde(rename = "fileId", default, skip_serializing_if = "Option::is_none")]
    pub file_id: Option<String>,
    pub version: String,
    pub children: Vec<ConnectionTreeNode>,
    /// Unknown top-level keys, preserved verbatim for forward compatibility.
    #[serde(flatten, default, skip_serializing_if = "serde_json::Map::is_empty")]
    pub extra: serde_json::Map<String, serde_json::Value>,
}

impl ExternalConnectionStore {
    /// Parse an external connection file **through the version gate**.
    /// External files share the `connections.json` node schema, so
    /// a file whose `version` is newer than [`ConnectionStore`]'s current one
    /// was written by a newer termiHub: it is refused with a
    /// [`NewerVersionError`](crate::utils::migrate::NewerVersionError) rather
    /// than parsed, so no caller can rewrite (and silently downgrade) it.
    pub fn parse_gated(data: &str) -> anyhow::Result<Self> {
        use crate::utils::migrate::{read_version, NewerVersionError, VersionedStore};
        let value: serde_json::Value = serde_json::from_str(data)?;
        let supported = <ConnectionStore as VersionedStore>::CURRENT_VERSION;
        if let Some(found) = read_version(&value).filter(|v| *v > supported) {
            return Err(NewerVersionError {
                store: "external connection file",
                found,
                supported,
            }
            .into());
        }
        Ok(serde_json::from_value(value)?)
    }
}

/// Export format that optionally includes an encrypted credentials section.
///
/// When the user exports "with credentials", the `$encrypted` field
/// contains an [`EncryptedEnvelope`] holding a JSON map of
/// `"connection_path_id:credential_type" -> "value"`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncryptedConnectionExport {
    pub version: String,
    pub children: Vec<ConnectionTreeNode>,
    #[serde(default)]
    pub agents: Vec<SavedRemoteAgent>,
    #[serde(rename = "$encrypted", skip_serializing_if = "Option::is_none")]
    pub encrypted: Option<EncryptedEnvelope>,
}

/// Summary of an import file before the user confirms the import.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct ImportPreview {
    pub connection_count: usize,
    pub folder_count: usize,
    pub agent_count: usize,
    pub has_encrypted_credentials: bool,
    /// Connections in the file the store already holds (#8700). The import
    /// skips them (#3689), so the preview says so before the user confirms.
    #[serde(default)]
    pub connections_present: usize,
    /// The names of those connections, in file order.
    #[serde(default)]
    pub present_connection_names: Vec<String>,
    /// Remote agents in the file the store already holds (#8700).
    #[serde(default)]
    pub agents_present: usize,
}

/// Result of a completed import operation.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    /// Connections actually added to the store.
    pub connections_imported: usize,
    /// Connections in the file skipped because the store already holds them
    /// (#3689, #4210).
    pub connections_skipped: usize,
    pub credentials_imported: usize,
    /// Remote agents actually added to the store (#4380).
    pub agents_imported: usize,
    /// Remote agents in the file skipped because the store already holds them
    /// (#4380).
    pub agents_skipped: usize,
    /// The ids of the connections this import added (#8700), for the result's
    /// Show and Undo.
    #[serde(default)]
    pub imported_connection_ids: Vec<String>,
    /// The ids of the folders this import created, parents first (#8700), which
    /// Undo removes with the connections.
    #[serde(default)]
    pub created_folder_ids: Vec<String>,
}

// ---------------------------------------------------------------------------
// In-memory types (flat, with generated path-based IDs)
// ---------------------------------------------------------------------------

/// In-memory representation of a saved connection (with generated path-based ID).
///
/// The `id` is not stored on disk — it is derived from the connection's
/// position in the tree (e.g., `"Work/Dev/My SSH"`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct SavedConnection {
    pub id: String,
    pub name: String,
    pub config: ConnectionConfig,
    pub folder_id: Option<String>,
    // `skip_serializing_if` fields below are absent (not `null`) on the wire, so
    // they are emitted as optional `field?: T` rather than ts-rs's default
    // required `field: T | null`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub terminal_options: Option<TerminalOptions>,
    /// Optional per-connection icon identifier chosen in the UI.
    ///
    /// Mirrors the frontend `SavedConnection.icon` (`app/src/types/connection.ts`).
    /// Without this field the user's icon choice was silently dropped on
    /// `save_connection` and lost on the next restart (#2316).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub icon: Option<String>,
    /// Optional icon colour: a named palette entry (e.g. `"blue"`) or a
    /// `#rrggbb` hex string (#5008).
    ///
    /// Stored opaquely — the backend never interprets it; the frontend
    /// resolves it against the active theme and falls back to the default
    /// icon colour when it does not recognise the value.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub icon_color: Option<String>,
    /// Optional single-emoji icon shown instead of the type / custom icon
    /// (#5008). Stored opaquely; the frontend validates it is one grapheme.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub icon_emoji: Option<String>,
    /// Optional short description the user wrote (#5757): one line, shown
    /// muted under the name in the sidebar and matched by its search. Absent
    /// (not `null`) when unset, so older files round-trip unchanged.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
    /// When this connection last connected successfully (#5940), as Unix
    /// milliseconds. The backend stamps it on each successful connect
    /// (`ConnectionManager::record_connection_used`); a save never moves it
    /// back. Absent = never used. Ranks the empty
    /// window's "Recent connections" and is never shown on a row.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "number"))]
    pub last_used_at: Option<u64>,
    /// Starred by the user (#7230): the connection is also listed in the
    /// pinned Favorites group at the top of the connection tree. Absent (not
    /// `false`) when unset, so older files round-trip unchanged.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub favorite: bool,
    /// Runtime-only: which external file this connection was loaded from.
    /// `None` = main connections.json, `Some(path)` = external file.
    ///
    /// The frontend also writes an explicit `null` here, so the generated type
    /// keeps the hand-written `sourceFile?: string | null` shape.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    #[cfg_attr(test, ts(optional = nullable))]
    pub source_file: Option<String>,
    /// Runtime-only: the on-disk node's unknown fields (#3947), carried from
    /// load to save. Never on the IPC wire — the editor's copy arrives with an
    /// empty map and the save paths keep the fields the node had on disk.
    #[serde(skip)]
    #[cfg_attr(test, ts(skip))]
    pub extra: NodeExtra,
}

/// In-memory representation of a folder (with generated path-based ID).
///
/// The `id` is not stored on disk — it is derived from the folder's
/// position in the tree (e.g., `"Work/Dev"`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct ConnectionFolder {
    pub id: String,
    pub name: String,
    pub parent_id: Option<String>,
    pub is_expanded: bool,
    /// Optional folder icon colour: a named palette entry (e.g. `"blue"`) or a
    /// `#rrggbb` hex string (#5020). Stored opaquely, like
    /// [`SavedConnection::icon_color`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub icon_color: Option<String>,
    /// Optional single-emoji folder icon shown instead of the folder glyph
    /// (#5020). Stored opaquely; the frontend validates it is one grapheme.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub icon_emoji: Option<String>,
    /// Runtime-only: the on-disk node's unknown fields (#3947), carried from
    /// load to save. Never on the IPC wire — see [`SavedConnection::extra`].
    #[serde(skip)]
    #[cfg_attr(test, ts(skip))]
    pub extra: NodeExtra,
}

/// Flattened in-memory store used by the manager and IPC layer.
///
/// This is NOT serialized to disk — the on-disk format is [`ConnectionStore`]
/// (nested tree). Conversion happens in `tree.rs`.
pub struct FlatConnectionStore {
    pub connections: Vec<SavedConnection>,
    pub folders: Vec<ConnectionFolder>,
    pub agents: Vec<SavedRemoteAgent>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::terminal::backend::RemoteAgentConfig;

    fn make_local_config() -> ConnectionConfig {
        ConnectionConfig {
            type_id: "local".to_string(),
            settings: serde_json::json!({"shell": "bash"}),
        }
    }

    fn make_ssh_config() -> ConnectionConfig {
        ConnectionConfig {
            type_id: "ssh".to_string(),
            settings: serde_json::json!({
                "host": "example.com",
                "port": 22,
                "username": "admin",
                "authMethod": "password",
                "enableX11Forwarding": false
            }),
        }
    }

    #[test]
    fn connection_tree_node_folder_serde_round_trip() {
        let node = ConnectionTreeNode::Folder {
            icon_color: None,
            icon_emoji: None,
            extra: Default::default(),
            name: "Work".to_string(),
            is_expanded: true,
            children: vec![ConnectionTreeNode::Connection {
                favorite: false,
                extra: Default::default(),
                icon: None,
                icon_color: None,
                icon_emoji: None,
                description: None,
                last_used_at: None,
                name: "My SSH".to_string(),
                config: make_ssh_config(),
                terminal_options: None,
            }],
        };
        let json = serde_json::to_string(&node).unwrap();
        let deserialized: ConnectionTreeNode = serde_json::from_str(&json).unwrap();
        match deserialized {
            ConnectionTreeNode::Folder {
                name,
                is_expanded,
                children,
                icon_color,
                icon_emoji,
                extra,
            } => {
                assert!(extra.is_empty(), "{extra:?}");
                assert!(icon_color.is_none() && icon_emoji.is_none());
                assert_eq!(name, "Work");
                assert!(is_expanded);
                assert_eq!(children.len(), 1);
            }
            _ => panic!("Expected Folder"),
        }
    }

    #[test]
    fn connection_tree_node_connection_serde_round_trip() {
        let node = ConnectionTreeNode::Connection {
            favorite: false,
            extra: Default::default(),
            icon: None,
            icon_color: None,
            icon_emoji: None,
            description: None,
            last_used_at: None,
            name: "Local Shell".to_string(),
            config: make_local_config(),
            terminal_options: Some(TerminalOptions {
                horizontal_scrolling: Some(true),
                ..Default::default()
            }),
        };
        let json = serde_json::to_string(&node).unwrap();
        let deserialized: ConnectionTreeNode = serde_json::from_str(&json).unwrap();
        match deserialized {
            ConnectionTreeNode::Connection {
                name,
                config,
                terminal_options,
                icon,
                icon_color,
                icon_emoji,
                description: _,
                last_used_at,
                favorite,
                extra,
            } => {
                assert!(last_used_at.is_none());
                assert!(!favorite);
                assert!(extra.is_empty(), "{extra:?}");
                assert!(icon_color.is_none() && icon_emoji.is_none());
                assert_eq!(name, "Local Shell");
                assert_eq!(config.type_id, "local");
                assert!(terminal_options.is_some());
                assert!(icon.is_none());
            }
            _ => panic!("Expected Connection"),
        }
    }

    #[test]
    fn connection_store_v2_serde_round_trip() {
        let store = ConnectionStore {
            extra: Default::default(),
            version: "2".to_string(),
            children: vec![
                ConnectionTreeNode::Folder {
                    icon_color: None,
                    icon_emoji: None,
                    extra: Default::default(),
                    name: "Work".to_string(),
                    is_expanded: true,
                    children: vec![ConnectionTreeNode::Connection {
                        favorite: false,
                        extra: Default::default(),
                        icon: None,
                        icon_color: None,
                        icon_emoji: None,
                        description: None,
                        last_used_at: None,
                        name: "Prod SSH".to_string(),
                        config: make_ssh_config(),
                        terminal_options: None,
                    }],
                },
                ConnectionTreeNode::Connection {
                    favorite: false,
                    extra: Default::default(),
                    icon: None,
                    icon_color: None,
                    icon_emoji: None,
                    description: None,
                    last_used_at: None,
                    name: "Local".to_string(),
                    config: make_local_config(),
                    terminal_options: None,
                },
            ],
            agents: vec![],
        };
        let json = serde_json::to_string_pretty(&store).unwrap();
        let deserialized: ConnectionStore = serde_json::from_str(&json).unwrap();
        assert_eq!(deserialized.version, "2");
        assert_eq!(deserialized.children.len(), 2);
        assert!(deserialized.agents.is_empty());
    }

    /// Every typed read of a connection config (external files,
    /// imports, inline tab configs, IPC) accepts the legacy `resilientReconnect`
    /// key under the unified `autoReconnect` key and writes only the new key.
    #[test]
    fn connection_config_accepts_legacy_resilient_reconnect_key() {
        let cfg: ConnectionConfig = serde_json::from_value(serde_json::json!({
            "type": "ssh",
            "config": { "host": "h", "resilientReconnect": false }
        }))
        .unwrap();
        assert_eq!(
            cfg.settings,
            serde_json::json!({ "host": "h", "autoReconnect": false })
        );
        let out = serde_json::to_value(&cfg).unwrap();
        assert_eq!(
            out,
            serde_json::json!({ "type": "ssh", "config": { "host": "h", "autoReconnect": false } })
        );
    }

    /// #2901: an FTP connection's legacy `timeoutSecs` is read under the unified
    /// `connectTimeoutSecs` key on every typed `ConnectionConfig` read (external
    /// files, imports, backups, inline tab configs), and only the new key is
    /// written back.
    #[test]
    fn connection_config_reads_legacy_ftp_timeout_under_unified_key() {
        let cfg: ConnectionConfig = serde_json::from_value(serde_json::json!({
            "type": "ftp",
            "config": { "host": "h", "timeoutSecs": 45 }
        }))
        .unwrap();
        assert_eq!(
            cfg.settings,
            serde_json::json!({ "host": "h", "connectTimeoutSecs": 45 })
        );
        let out = serde_json::to_value(&cfg).unwrap();
        assert_eq!(
            out,
            serde_json::json!({ "type": "ftp", "config": { "host": "h", "connectTimeoutSecs": 45 } })
        );
    }

    /// The FTP rename is type-scoped: another type's own `timeoutSecs` (e.g. a
    /// plugin setting) is never touched.
    #[test]
    fn connection_config_leaves_non_ftp_timeout_secs_alone() {
        let cfg: ConnectionConfig = serde_json::from_value(serde_json::json!({
            "type": "plugin:acme:thing",
            "config": { "timeoutSecs": 45 }
        }))
        .unwrap();
        assert_eq!(cfg.settings, serde_json::json!({ "timeoutSecs": 45 }));
    }

    /// The type-aware read still applies the type-agnostic legacy renames.
    #[test]
    fn connection_config_ftp_read_keeps_generic_legacy_renames() {
        let cfg: ConnectionConfig = serde_json::from_value(serde_json::json!({
            "type": "ftp",
            "config": { "timeoutSecs": 9, "resilientReconnect": false }
        }))
        .unwrap();
        assert_eq!(
            cfg.settings,
            serde_json::json!({ "connectTimeoutSecs": 9, "autoReconnect": false })
        );
    }

    #[test]
    fn connection_store_default_is_current_version() {
        let store = ConnectionStore::default();
        // v7: the old WSL shell-hook default is reset once (#5013).
        assert_eq!(store.version, "7");
        assert!(store.children.is_empty());
        assert!(store.agents.is_empty());
    }

    #[test]
    fn saved_remote_agent_description_is_optional_and_round_trips() {
        // #5770: absent on disk = none, and it is not written back; a set one
        // round-trips and is not swallowed by the flattened `extra` map.
        let json = r#"{"id":"a","name":"Pi","config":{"host":"pi","port":22,"username":"pi",
            "authMethod":"key"}}"#;
        let mut agent: SavedRemoteAgent = serde_json::from_str(json).unwrap();
        assert_eq!(agent.description, None);
        assert!(!serde_json::to_string(&agent)
            .unwrap()
            .contains("description"));

        agent.description = Some("Lab bench".to_string());
        let back: SavedRemoteAgent =
            serde_json::from_str(&serde_json::to_string(&agent).unwrap()).unwrap();
        assert_eq!(back.description.as_deref(), Some("Lab bench"));
        assert!(!back.extra.contains_key("description"));
    }

    #[test]
    fn connection_store_with_agents_backward_compat() {
        // agents field missing from JSON should default to empty
        let json = r#"{"version":"2","children":[]}"#;
        let store: ConnectionStore = serde_json::from_str(json).unwrap();
        assert!(store.agents.is_empty());
    }

    #[test]
    fn saved_remote_agent_serde_round_trip() {
        let agent = SavedRemoteAgent {
            unverified_install: false,
            legacy_service_command: None,
            favorite_connections: Vec::new(),
            favorite_connection_details: Default::default(),
            description: None,
            extra: Default::default(),
            id: "agent-1".to_string(),
            name: "Pi Agent".to_string(),
            config: RemoteAgentConfig {
                host: "pi.local".to_string(),
                port: 22,
                username: "pi".to_string(),
                auth_method: "key".to_string(),
                password: None,
                key_path: Some("~/.ssh/id_ed25519".to_string()),
                save_password: None,
                agent_path: None,
                external_connection_files: vec![],
                ..Default::default()
            },
            agent_settings: AgentSettings::default(),
        };
        let json = serde_json::to_string(&agent).unwrap();
        let deserialized: SavedRemoteAgent = serde_json::from_str(&json).unwrap();
        assert_eq!(deserialized.id, "agent-1");
        assert_eq!(deserialized.name, "Pi Agent");
        assert_eq!(deserialized.config.host, "pi.local");
        assert_eq!(deserialized.config.auth_method, "key");
        assert!(deserialized.agent_settings.enable_monitoring);
        assert!(deserialized.agent_settings.enable_file_browser);
        assert_eq!(deserialized.agent_settings.log_level, "info");
    }

    /// #3377: an agent host saved with keyboard-interactive auth persists the
    /// method verbatim and hands it to the SSH connect, which then answers the
    /// server's OTP / 2FA rounds through the in-app prompt.
    #[test]
    fn saved_remote_agent_keyboard_interactive_round_trips() {
        use termihub_core::backends::ssh::keyboard_interactive::AUTH_METHOD_KEYBOARD_INTERACTIVE;

        let json = r#"{
            "id": "agent-ki",
            "name": "Bastion",
            "config": {
                "host": "bastion.example.com",
                "port": 22,
                "username": "ops",
                "authMethod": "keyboard-interactive"
            }
        }"#;
        let agent: SavedRemoteAgent = serde_json::from_str(json).unwrap();
        assert_eq!(agent.config.auth_method, AUTH_METHOD_KEYBOARD_INTERACTIVE);
        assert!(agent.extra.is_empty());

        let saved = serde_json::to_value(&agent).unwrap();
        assert_eq!(saved["config"]["authMethod"], "keyboard-interactive");
        assert!(saved["config"].get("password").is_none());

        let reloaded: SavedRemoteAgent = serde_json::from_value(saved).unwrap();
        let ssh = reloaded.config.to_ssh_config();
        assert_eq!(ssh.auth_method, AUTH_METHOD_KEYBOARD_INTERACTIVE);
        assert!(ssh.password.is_none());
    }

    #[test]
    fn saved_remote_agent_backward_compat_missing_agent_settings() {
        // Existing JSON without agentSettings should deserialize with defaults
        let json = r#"{
            "id": "agent-1",
            "name": "Pi Agent",
            "config": {
                "host": "pi.local",
                "port": 22,
                "username": "pi",
                "authMethod": "key"
            }
        }"#;
        let agent: SavedRemoteAgent = serde_json::from_str(json).unwrap();
        assert!(agent.agent_settings.enable_monitoring);
        assert!(agent.agent_settings.enable_file_browser);
        assert!(agent.agent_settings.enable_docker);
        assert!(agent.agent_settings.default_shell.is_none());
        assert_eq!(agent.agent_settings.starting_directory, "~");
        assert_eq!(agent.agent_settings.log_level, "info");
        assert!(!agent.agent_settings.verbose_tracing);
    }

    #[test]
    fn agent_settings_default_values() {
        let settings = AgentSettings::default();
        assert!(settings.enable_monitoring);
        assert!(settings.enable_file_browser);
        assert!(settings.enable_docker);
        assert!(settings.default_shell.is_none());
        assert_eq!(settings.starting_directory, "~");
        assert_eq!(settings.log_level, "info");
        assert!(!settings.verbose_tracing);
    }

    #[test]
    fn serde_produces_correct_json_shape() {
        let node = ConnectionTreeNode::Connection {
            favorite: false,
            extra: Default::default(),
            icon: None,
            icon_color: None,
            icon_emoji: None,
            description: None,
            last_used_at: None,
            name: "Test".to_string(),
            config: make_local_config(),
            terminal_options: Some(TerminalOptions {
                horizontal_scrolling: Some(true),
                color: None,
                ..Default::default()
            }),
        };
        let json: serde_json::Value = serde_json::to_value(&node).unwrap();
        assert_eq!(json.get("type").unwrap(), "connection");
        assert_eq!(json.get("name").unwrap(), "Test");
        assert!(json.get("config").is_some());
        assert!(json.get("terminalOptions").is_some());
    }

    #[test]
    fn terminal_options_round_trip_preserves_all_frontend_fields() {
        // Regression for #2309: the frontend `TerminalOptions` (app/src/types/terminal.ts)
        // carries fields the Rust struct must not drop on the save/load round-trip —
        // otherwise a user's per-connection log-to-file (#1960), line-height and
        // syntax-highlighting (#1696) overrides silently vanish on the next restart.
        let json = serde_json::json!({
            "horizontalScrolling": true,
            "color": "#123456",
            "fontFamily": "Fira Code",
            "fontSize": 14,
            "lineHeight": 1.25,
            "scrollbackBuffer": 5000,
            "cursorStyle": "bar",
            "cursorBlink": true,
            "lineEnding": "crlf",
            "logToFile": true,
            "logTimestamps": true,
            "syntaxHighlighting": {
                "override": "custom",
                "additionalRules": [{ "name": "TODO", "enabled": true }]
            }
        });

        // Deserialize into the Rust struct, then serialize back — this mirrors what
        // happens when the connection is persisted and reloaded.
        let opts: TerminalOptions = serde_json::from_value(json.clone()).unwrap();
        let round_tripped = serde_json::to_value(&opts).unwrap();

        for key in [
            "lineHeight",
            "logToFile",
            "logTimestamps",
            "syntaxHighlighting",
        ] {
            assert_eq!(
                round_tripped.get(key),
                json.get(key),
                "field {key} was dropped or altered during the round-trip",
            );
        }
        // The already-modelled fields must survive too.
        assert_eq!(round_tripped.get("cursorStyle"), json.get("cursorStyle"));
        assert_eq!(round_tripped.get("lineEnding"), json.get("lineEnding"));
    }

    #[test]
    fn folder_json_shape_has_type_tag() {
        let node = ConnectionTreeNode::Folder {
            icon_color: None,
            icon_emoji: None,
            extra: Default::default(),
            name: "Work".to_string(),
            is_expanded: false,
            children: vec![],
        };
        let json: serde_json::Value = serde_json::to_value(&node).unwrap();
        assert_eq!(json.get("type").unwrap(), "folder");
        assert_eq!(json.get("name").unwrap(), "Work");
        assert_eq!(json.get("isExpanded").unwrap(), false);
    }

    // -----------------------------------------------------------------------
    // #2311 — serde field-drop guard
    // -----------------------------------------------------------------------

    #[test]
    fn terminal_options_flatten_preserves_unknown_frontend_field() {
        // A field the backend does not model must round-trip through the
        // `#[serde(flatten)] extra` catch-all instead of vanishing on save.
        // Without the catch-all this assertion fails — that is the guard.
        let json = serde_json::json!({
            "cursorStyle": "bar",
            "someFutureOption": { "nested": [1, 2, 3] },
            "anotherNewFlag": true,
        });

        let opts: TerminalOptions = serde_json::from_value(json.clone()).unwrap();
        assert_eq!(
            opts.extra.get("someFutureOption"),
            json.get("someFutureOption"),
            "unknown key was not captured by the flatten catch-all",
        );

        let round_tripped = serde_json::to_value(&opts).unwrap();
        assert_eq!(
            round_tripped.get("someFutureOption"),
            json.get("someFutureOption")
        );
        assert_eq!(
            round_tripped.get("anotherNewFlag"),
            json.get("anotherNewFlag")
        );
        // Modelled fields still work alongside the catch-all.
        assert_eq!(round_tripped.get("cursorStyle").unwrap(), "bar");
    }

    #[test]
    fn terminal_options_empty_extra_keeps_serialized_output_clean() {
        // An empty catch-all must contribute nothing to the JSON — no stray
        // "extra" key, no empty object.
        let opts = TerminalOptions {
            cursor_style: Some("block".to_string()),
            ..Default::default()
        };
        let json = serde_json::to_value(&opts).unwrap();
        assert!(json.get("extra").is_none(), "flatten leaked an `extra` key");
        let obj = json.as_object().unwrap();
        assert_eq!(obj.len(), 1, "unexpected keys: {obj:?}");
        assert_eq!(obj.get("cursorStyle").unwrap(), "block");
    }

    #[test]
    fn saved_connection_icon_round_trips_through_serde() {
        // Regression for #2316: the frontend `SavedConnection.icon`
        // (app/src/types/connection.ts) must survive the save/load round-trip
        // instead of being silently dropped and lost on the next restart.
        let json = serde_json::json!({
            "id": "Work/My SSH",
            "name": "My SSH",
            "config": { "type": "ssh", "config": { "host": "example.com" } },
            "folderId": "Work",
            "icon": "server"
        });
        let conn: SavedConnection = serde_json::from_value(json).unwrap();
        assert_eq!(conn.icon.as_deref(), Some("server"));

        let round_tripped = serde_json::to_value(&conn).unwrap();
        assert_eq!(round_tripped.get("icon").unwrap(), "server");
    }

    #[test]
    fn saved_connection_icon_color_and_emoji_round_trip() {
        // #5008: the per-connection icon colour and emoji must survive the
        // IPC save/load round-trip under their camelCase wire names.
        let json = serde_json::json!({
            "id": "Prod",
            "name": "Prod",
            "config": { "type": "ssh", "config": { "host": "example.com" } },
            "folderId": null,
            "iconColor": "red",
            "iconEmoji": "\u{1F680}"
        });
        let conn: SavedConnection = serde_json::from_value(json).unwrap();
        assert_eq!(conn.icon_color.as_deref(), Some("red"));
        assert_eq!(conn.icon_emoji.as_deref(), Some("\u{1F680}"));

        let round_tripped = serde_json::to_value(&conn).unwrap();
        assert_eq!(round_tripped.get("iconColor").unwrap(), "red");
        assert_eq!(round_tripped.get("iconEmoji").unwrap(), "\u{1F680}");
    }

    #[test]
    fn saved_connection_without_icon_color_or_emoji_loads_and_stays_clean() {
        // Migration safety (#5008): a pre-#5008 entry has neither key; it must
        // load with both unset and not grow stray keys on re-save.
        let json = serde_json::json!({
            "id": "Old",
            "name": "Old",
            "config": { "type": "local", "config": {} },
            "folderId": null
        });
        let conn: SavedConnection = serde_json::from_value(json).unwrap();
        assert!(conn.icon_color.is_none() && conn.icon_emoji.is_none());
        let out = serde_json::to_value(&conn).unwrap();
        assert!(out.get("iconColor").is_none() && out.get("iconEmoji").is_none());
    }

    #[test]
    fn connection_folder_icon_color_and_emoji_round_trip() {
        // #5020: a folder's icon colour and emoji cross IPC under their
        // camelCase wire names.
        let json = serde_json::json!({
            "id": "Work",
            "name": "Work",
            "parentId": null,
            "isExpanded": true,
            "iconColor": "purple",
            "iconEmoji": "\u{1F4C1}"
        });
        let folder: ConnectionFolder = serde_json::from_value(json).unwrap();
        assert_eq!(folder.icon_color.as_deref(), Some("purple"));
        assert_eq!(folder.icon_emoji.as_deref(), Some("\u{1F4C1}"));
        let out = serde_json::to_value(&folder).unwrap();
        assert_eq!(out.get("iconColor").unwrap(), "purple");
        assert_eq!(out.get("iconEmoji").unwrap(), "\u{1F4C1}");
    }

    #[test]
    fn connection_folder_without_icon_style_loads_and_stays_clean() {
        // Migration safety (#5020): a pre-#5020 folder has neither key.
        let json = serde_json::json!({
            "id": "Old",
            "name": "Old",
            "parentId": null,
            "isExpanded": false
        });
        let folder: ConnectionFolder = serde_json::from_value(json).unwrap();
        assert!(folder.icon_color.is_none() && folder.icon_emoji.is_none());
        let out = serde_json::to_value(&folder).unwrap();
        assert!(out.get("iconColor").is_none() && out.get("iconEmoji").is_none());

        let node: ConnectionTreeNode = serde_json::from_value(serde_json::json!({
            "type": "folder", "name": "Old", "isExpanded": false, "children": []
        }))
        .unwrap();
        let out = serde_json::to_value(&node).unwrap();
        assert!(out.get("iconColor").is_none() && out.get("iconEmoji").is_none());
    }

    #[test]
    fn saved_connection_without_icon_stays_clean() {
        // A connection with no icon must not emit a stray `icon` key.
        let conn = SavedConnection {
            favorite: false,
            extra: Default::default(),
            id: "Local".to_string(),
            name: "Local".to_string(),
            config: make_local_config(),
            folder_id: None,
            terminal_options: None,
            icon: None,
            icon_color: None,
            icon_emoji: None,
            description: None,
            last_used_at: None,
            source_file: None,
        };
        let json = serde_json::to_value(&conn).unwrap();
        assert!(
            json.get("icon").is_none(),
            "icon: None leaked an `icon` key into the serialized output",
        );
    }

    #[test]
    fn connection_tree_node_connection_icon_round_trips() {
        // The on-disk `ConnectionTreeNode::Connection` variant must carry `icon`
        // so it persists to disk, not just in memory (#2316).
        let node = ConnectionTreeNode::Connection {
            favorite: false,
            extra: Default::default(),
            name: "My SSH".to_string(),
            config: make_ssh_config(),
            terminal_options: None,
            icon: Some("server".to_string()),
            icon_color: None,
            icon_emoji: None,
            description: None,
            last_used_at: None,
        };
        let json = serde_json::to_value(&node).unwrap();
        assert_eq!(json.get("icon").unwrap(), "server");

        let deserialized: ConnectionTreeNode = serde_json::from_value(json).unwrap();
        match deserialized {
            ConnectionTreeNode::Connection { icon, .. } => {
                assert_eq!(icon.as_deref(), Some("server"));
            }
            _ => panic!("Expected Connection"),
        }
    }

    /// The connection and folder IPC shapes are unchanged by the on-disk
    /// unknown-field carry (#3947): the map never crosses the wire.
    #[test]
    fn node_extra_never_crosses_the_ipc_wire() {
        let mut extra = NodeExtra::new();
        extra.insert("futureField".to_string(), serde_json::json!(1));
        let conn = SavedConnection {
            favorite: false,
            id: "c".to_string(),
            name: "c".to_string(),
            config: ConnectionConfig {
                type_id: "local".to_string(),
                settings: serde_json::json!({}),
            },
            folder_id: None,
            terminal_options: None,
            icon: None,
            icon_color: None,
            icon_emoji: None,
            description: None,
            last_used_at: None,
            source_file: None,
            extra: extra.clone(),
        };
        let folder = ConnectionFolder {
            icon_color: None,
            icon_emoji: None,
            id: "f".to_string(),
            name: "f".to_string(),
            parent_id: None,
            is_expanded: false,
            extra,
        };
        assert_eq!(
            serde_json::to_value(&conn).unwrap(),
            serde_json::json!({
                "id": "c",
                "name": "c",
                "config": { "type": "local", "config": {} },
                "folderId": null
            })
        );
        assert_eq!(
            serde_json::to_value(&folder).unwrap(),
            serde_json::json!({ "id": "f", "name": "f", "parentId": null, "isExpanded": false })
        );
    }
}
