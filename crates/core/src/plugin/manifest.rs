//! The `manifest.json` data model and its validation.
//!
//! Every `.termihub-plugin` package carries a `manifest.json` at its root. This
//! module defines the strongly-typed [`PluginManifest`] that mirrors that file
//! (see `docs/plugin-authoring.md#the-manifest`), together with strict
//! (de)serialization and semantic validation.
//!
//! Two layers of checking apply:
//!
//! * **Deserialization** — [`parse_manifest`] rejects unknown top-level fields,
//!   missing required fields, and unknown `platforms` / `permissions` values
//!   (they are modelled as closed enums), producing an actionable serde error.
//! * **Semantic validation** — [`PluginManifest::validate`] enforces rules that
//!   the type system cannot express: a filesystem-safe plugin `id`, non-empty
//!   identity fields, a parseable `apiVersion`, and at least one declared
//!   extension point.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use thiserror::Error;

use termihub_plugin_api::{AbiVersion, CURRENT_PLUGIN_ABI_VERSION};

use super::platform::{is_valid_library_path, is_valid_target_triple, MAX_TARGET_TRIPLE_LEN};

/// Maximum length of a plugin `id`. Ids become on-disk directory names
/// (`<app-data>/plugins/<id>/`), so they are kept short and slug-like.
const MAX_PLUGIN_ID_LEN: usize = 64;

/// A coarse-grained capability a plugin requests in its manifest.
///
/// The set is intentionally closed: an unknown permission string fails
/// deserialization rather than being silently ignored, which is what lets the
/// install-time permission prompt be exhaustive.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "lowercase")]
pub enum PluginPermission {
    /// Creating and managing terminal sessions.
    Terminal,
    /// Making outbound network connections.
    Network,
    /// Reading and writing files (scoped to declared paths).
    Filesystem,
    /// Rendering UI components in designated slots.
    Ui,
    /// Storing and reading plugin-specific configuration.
    Settings,
}

/// A desktop platform a plugin declares support for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(
    test,
    ts(
        export,
        export_to = "../../../app/src/types/generated/",
        rename = "PluginPlatform"
    )
)]
#[serde(rename_all = "lowercase")]
pub enum Platform {
    /// Microsoft Windows.
    Windows,
    /// Linux.
    Linux,
    /// Apple macOS.
    Macos,
}

/// The optional `connectionPolicy` object: host-side limits on the connections a
/// plugin session may open through the capability bridge (#2028).
///
/// Every field is optional; an absent field (or an absent `connectionPolicy`
/// object entirely) leaves the host's built-in default in force
/// ([`ConnectionPolicy`](super::ConnectionPolicy)). Declaring these lets a plugin
/// author raise or lower the ceiling for a session — for example a plugin that
/// legitimately fans out to many endpoints, or one deliberately restricted to a
/// single slow dial-out — or opt in to local-network targets
/// ([`allow_local_network`](Self::allow_local_network)).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConnectionPolicyManifest {
    /// Maximum number of concurrent mediated connections a session may hold open,
    /// 1 to 256. `None` keeps the host default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "number"))]
    pub max_connections: Option<usize>,
    /// Connect timeout, in milliseconds, applied to each mediated dial-out,
    /// 1 to 600000 (ten minutes). `None` keeps the host default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "number"))]
    pub connect_timeout_ms: Option<u64>,
    /// Opt in to dialling the local machine and private networks
    /// (#4367): loopback (`127/8`, `::1`), RFC 1918, shared address space
    /// (`100.64/10`) and IPv6 unique-local (`fc00::/7`). Without it the bridge
    /// refuses those targets. Link-local, unspecified, broadcast and cloud
    /// metadata addresses stay refused either way (see
    /// [`crate::network::address_guard`]). The trust surface shows the opt-in, and
    /// it is part of the access a trust acknowledgment binds to. Defaults to
    /// `false`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(optional, as = "Option<bool>"))]
    pub allow_local_network: bool,
}

/// Smallest `connectionPolicy.maxConnections` a manifest may declare (#4534).
///
/// `0` would refuse every `open_connection` with `ResourceLimit`; a plugin that
/// needs no connections should not request the `network` permission instead.
pub const MIN_MAX_CONNECTIONS: usize = 1;

/// Largest `connectionPolicy.maxConnections` a manifest may declare (#4534):
/// a per-session ceiling that still bounds sockets and file descriptors.
pub const MAX_MAX_CONNECTIONS: usize = 256;

/// Smallest `connectionPolicy.connectTimeoutMs` a manifest may declare (#4534).
///
/// `0` becomes `Duration::ZERO`, which `TcpStream::connect_timeout` refuses, so
/// every connect of such a plugin would fail.
pub const MIN_CONNECT_TIMEOUT_MS: u64 = 1;

/// Largest `connectionPolicy.connectTimeoutMs` a manifest may declare (#4534):
/// ten minutes, so a dial-out to an unreachable host cannot hang a session for
/// longer than that.
pub const MAX_CONNECT_TIMEOUT_MS: u64 = 600_000;

impl ConnectionPolicyManifest {
    /// Check each declared field against its allowed range
    /// ([`MIN_MAX_CONNECTIONS`]..=[`MAX_MAX_CONNECTIONS`],
    /// [`MIN_CONNECT_TIMEOUT_MS`]..=[`MAX_CONNECT_TIMEOUT_MS`]). Absent fields
    /// keep the host default and are always accepted.
    pub fn validate(&self) -> Result<(), ManifestValidationError> {
        if let Some(max) = self.max_connections {
            if !(MIN_MAX_CONNECTIONS..=MAX_MAX_CONNECTIONS).contains(&max) {
                return Err(ManifestValidationError::InvalidConnectionPolicy {
                    field: "maxConnections",
                    value: u64::try_from(max).unwrap_or(u64::MAX),
                    min: MIN_MAX_CONNECTIONS as u64,
                    max: MAX_MAX_CONNECTIONS as u64,
                });
            }
        }
        if let Some(ms) = self.connect_timeout_ms {
            if !(MIN_CONNECT_TIMEOUT_MS..=MAX_CONNECT_TIMEOUT_MS).contains(&ms) {
                return Err(ManifestValidationError::InvalidConnectionPolicy {
                    field: "connectTimeoutMs",
                    value: ms,
                    min: MIN_CONNECT_TIMEOUT_MS,
                    max: MAX_CONNECT_TIMEOUT_MS,
                });
            }
        }
        Ok(())
    }
}

/// The `extensions` object: which extension points a plugin provides.
///
/// A plugin declares one or more of these. The individual extension bodies are
/// modelled here for a faithful round-trip, but this crate only validates their
/// presence — wiring them into the terminal manager, theme engine, etc. is the
/// job of later plugin-system issues.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PluginExtensions {
    /// A new connection type with full terminal I/O (Rust dynamic library).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub terminal_backend: Option<TerminalBackendExtension>,
    /// An output filter that transforms or annotates terminal output (JS).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub protocol_parser: Option<ProtocolParserExtension>,
    /// One or more custom color themes (JSON data).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub theme: Option<ThemeExtension>,
    /// A widget rendered into the status bar (JS).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub status_bar_widget: Option<StatusBarWidgetExtension>,
}

impl PluginExtensions {
    /// Whether the plugin declares no extension points at all.
    pub fn is_empty(&self) -> bool {
        self.terminal_backend.is_none()
            && self.protocol_parser.is_none()
            && self.theme.is_none()
            && self.status_bar_widget.is_none()
    }
}

/// A terminal-backend extension point.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TerminalBackendExtension {
    /// The connection type this backend registers.
    pub connection_type: String,
    /// Human-readable name shown in the connection-type selector.
    pub display_name: String,
    /// JSON Schema describing the backend's connection config. Opaque to this
    /// crate — later issues drive the schema-based config form.
    #[cfg_attr(test, ts(type = "import(\"../plugin\").JsonSchema"))]
    pub config_schema: serde_json::Value,
    /// Multi-platform native libraries: Rust target triple → the
    /// library's `/`-separated path inside the package (under `backend/`,
    /// conventionally `backend/<triple>/<lib>`). The host loads only the entry
    /// for its own triple (see `super::platform`).
    ///
    /// Required in a package: the packer derives it from the source's
    /// `backend/<triple>/` tree, so a source manifest leaves the key out. A
    /// package whose terminal backend has no map is refused at install and at
    /// load.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    #[cfg_attr(test, ts(as = "Option<BTreeMap<String, String>>", optional))]
    pub libraries: BTreeMap<String, String>,
}

/// A protocol-parser extension point.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProtocolParserExtension {
    /// Parser identifier.
    pub name: String,
    /// Human-readable description.
    pub description: String,
    /// Path to the JS entry point within the package.
    pub entry_point: String,
}

/// A theme extension point: one or more theme definitions bundled in the package.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThemeExtension {
    /// The themes provided by this plugin.
    pub themes: Vec<ThemeEntry>,
}

/// A single theme provided by a [`ThemeExtension`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThemeEntry {
    /// Theme identifier (unique within the plugin).
    pub id: String,
    /// Display name.
    pub name: String,
    /// Path to the theme JSON file within the package's `themes/` directory.
    pub file: String,
}

/// Which side of the status bar a widget renders on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "lowercase")]
pub enum WidgetPosition {
    /// Left-hand side of the status bar.
    Left,
    /// Right-hand side of the status bar.
    Right,
}

/// A status-bar-widget extension point.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StatusBarWidgetExtension {
    /// Path to the JS entry point within the package.
    pub entry_point: String,
    /// Where the widget is placed.
    pub position: WidgetPosition,
}

/// The primitive type of a plugin setting.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(
    test,
    ts(
        export,
        export_to = "../../../app/src/types/generated/",
        rename = "PluginSettingType"
    )
)]
#[serde(rename_all = "lowercase")]
pub enum SettingType {
    /// A text value.
    String,
    /// A numeric value.
    Number,
    /// A boolean value.
    Boolean,
}

/// The schema for a single plugin setting (`settings.<key>`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PluginSettingSchema {
    /// The setting's primitive type.
    #[serde(rename = "type")]
    pub setting_type: SettingType,
    /// Default value applied when the user has not set one.
    #[cfg_attr(test, ts(type = "import(\"../plugin\").JsonValue"))]
    pub default: serde_json::Value,
    /// Human-readable description shown in the settings UI.
    pub description: String,
    /// Optional closed set of allowed string values.
    #[serde(rename = "enum", default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub allowed_values: Option<Vec<String>>,
}

/// The parsed and (once [`validate`](PluginManifest::validate)d) trusted
/// contents of a plugin's `manifest.json`.
///
/// Field names mirror `docs/plugin-authoring.md#the-manifest`; JSON keys are
/// `camelCase`. Unknown keys are rejected.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PluginManifest {
    /// Stable, filesystem-safe identifier (used as the install directory name).
    pub id: String,
    /// Human-readable display name.
    pub name: String,
    /// Plugin version string. Should be a [semantic version](https://semver.org)
    /// (`"1.4.0"`): the install path compares it against the installed copy
    /// and requires confirmation for a downgrade or an uncomparable version.
    /// It is not otherwise interpreted.
    pub version: String,
    /// Plugin author.
    pub author: String,
    /// Short description.
    pub description: String,
    /// SPDX-style license identifier.
    pub license: String,
    /// Declared plugin ABI version, as `"major.minor"`.
    ///
    /// A **mirror** of the one authoritative version — the native plugin ABI
    /// ([`CURRENT_PLUGIN_ABI_VERSION`]) — never an independent number.
    /// It gates install/enable for every plugin (so an incompatible plugin is
    /// shown as incompatible instead of failing at load), and for a native
    /// backend the loader additionally requires it to equal the ABI the library
    /// itself reports.
    pub api_version: String,
    /// Desktop platforms the plugin supports.
    pub platforms: Vec<Platform>,
    /// Coarse-grained permissions the plugin requests.
    pub permissions: Vec<PluginPermission>,
    /// Filesystem paths the plugin is scoped to. Only meaningful together with
    /// the [`Filesystem`](PluginPermission::Filesystem) permission: the host
    /// confines the plugin's filesystem access to these roots (a plugin
    /// must declare which paths it needs). Absent/empty for plugins that request no
    /// filesystem access. Each entry must be an absolute, normalised path below
    /// a filesystem root ([`validate`](Self::validate), #4293), or start with a
    /// host-expanded `${home}`/`${config}` placeholder (#4533, see
    /// `path_placeholders`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(as = "Option<Vec<String>>", optional))]
    pub filesystem_paths: Vec<String>,
    /// Filesystem paths the plugin may only **read** (#7698). Same entry rules,
    /// placeholders and load-time protected-folder checks as
    /// [`filesystem_paths`](Self::filesystem_paths), and likewise only
    /// meaningful with the [`Filesystem`](PluginPermission::Filesystem)
    /// permission; the host refuses every write, create, truncate or append
    /// below these roots unless a `filesystemPaths` root also covers it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(as = "Option<Vec<String>>", optional))]
    pub filesystem_read_paths: Vec<String>,
    /// The extension points the plugin provides.
    pub extensions: PluginExtensions,
    /// Optional host-side connection policy: per-session concurrent-connection
    /// ceiling and connect timeout for the capability bridge (#2028). Absent
    /// leaves the host defaults in force.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub connection_policy: Option<ConnectionPolicyManifest>,
    /// Optional user-configurable settings, keyed by setting name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub settings: Option<BTreeMap<String, PluginSettingSchema>>,
    /// Optional HTTPS URL of the plugin's update document, used by
    /// the opt-in "Check for updates" — see `super::update_check`. Absent
    /// means the plugin never reports updates. Never triggers an install by
    /// itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub update_url: Option<String>,
}

/// The manifest field of the read-write filesystem roots.
pub const FILESYSTEM_PATHS_FIELD: &str = "filesystemPaths";

/// The manifest field of the read-only filesystem roots (#7698).
pub const FILESYSTEM_READ_PATHS_FIELD: &str = "filesystemReadPaths";

impl PluginManifest {
    /// Run semantic validation over an already-deserialized manifest.
    ///
    /// Deserialization has already guaranteed the shape (known fields, known
    /// enum values); this layer enforces the invariants the type system cannot:
    /// a filesystem-safe `id`, non-empty identity fields, a parseable
    /// `apiVersion`, at least one declared extension point, and in-range
    /// `connectionPolicy` limits.
    pub fn validate(&self) -> Result<(), ManifestValidationError> {
        validate_plugin_id(&self.id)?;
        require_non_empty("name", &self.name)?;
        require_non_empty("version", &self.version)?;
        require_non_empty("author", &self.author)?;
        if AbiVersion::parse(&self.api_version).is_none() {
            return Err(ManifestValidationError::InvalidApiVersion(
                self.api_version.clone(),
            ));
        }
        if self.extensions.is_empty() {
            return Err(ManifestValidationError::NoExtensions);
        }
        if let Some(backend) = &self.extensions.terminal_backend {
            validate_connection_type(&backend.connection_type)?;
            validate_libraries(&backend.libraries)?;
        }
        for (field, paths) in [
            (FILESYSTEM_PATHS_FIELD, &self.filesystem_paths),
            (FILESYSTEM_READ_PATHS_FIELD, &self.filesystem_read_paths),
        ] {
            for path in paths {
                super::path_placeholders::check_manifest_filesystem_path(path).map_err(
                    |reason| ManifestValidationError::InvalidFilesystemPath {
                        field,
                        path: path.clone(),
                        reason,
                    },
                )?;
            }
        }
        if let Some(policy) = &self.connection_policy {
            policy.validate()?;
        }
        if let Some(url) = &self.update_url {
            super::update_check::validate_https_url(url)
                .map_err(|reason| ManifestValidationError::InvalidUpdateUrl(url.clone(), reason))?;
        }
        Ok(())
    }

    /// Every declared filesystem entry: the read-write `filesystemPaths`
    /// followed by the read-only `filesystemReadPaths` (#7698).
    #[must_use]
    pub fn all_filesystem_paths(&self) -> Vec<String> {
        self.filesystem_paths
            .iter()
            .chain(&self.filesystem_read_paths)
            .cloned()
            .collect()
    }

    /// Compatibility of this manifest's `apiVersion` with the host's plugin ABI
    /// ([`CURRENT_PLUGIN_ABI_VERSION`]).
    pub fn api_compatibility(&self) -> ApiCompatibility {
        check_api_compatibility(&self.api_version)
    }
}

/// The outcome of an API-version compatibility check — a distinct result from
/// the other, structural validation failures.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApiCompatibility {
    /// The plugin targets an API version this host can load.
    Compatible,
    /// The plugin targets an incompatible API version and must not be loaded.
    Incompatible,
}

/// Whether a declared `apiVersion` string is compatible with the host.
///
/// Compatibility rule (the plugin ABI's, see
/// [`AbiVersion::check_host_compatibility`]): the **major** versions must match
/// and the plugin's **minor** must not exceed the host's. An unparseable
/// version is treated as incompatible. (Callers that want an actionable
/// "malformed version" error should run [`PluginManifest::validate`] first,
/// which reports it distinctly.)
pub fn check_api_compatibility(declared: &str) -> ApiCompatibility {
    match AbiVersion::parse(declared)
        .map(|v| v.check_host_compatibility(CURRENT_PLUGIN_ABI_VERSION))
    {
        Some(Ok(())) => ApiCompatibility::Compatible,
        _ => ApiCompatibility::Incompatible,
    }
}

/// Deserialize and strictly validate a `manifest.json` string.
///
/// Rejects unknown/missing fields and unknown enum values with an actionable
/// serde error. Note this performs *deserialization* only; call
/// [`PluginManifest::validate`] for the semantic checks.
pub fn parse_manifest(json: &str) -> Result<PluginManifest, ManifestParseError> {
    serde_json::from_str(json).map_err(|e| ManifestParseError(e.to_string()))
}

/// A failure to deserialize `manifest.json` (malformed JSON, unknown or missing
/// field, unknown permission/platform, …). Wraps the underlying serde message.
#[derive(Debug, Error)]
#[error("invalid plugin manifest: {0}")]
pub struct ManifestParseError(pub String);

/// A semantic validation failure over an already-parsed manifest.
#[derive(Debug, Error, PartialEq, Eq)]
pub enum ManifestValidationError {
    /// A required identity field was present but empty.
    #[error("plugin manifest field `{0}` must not be empty")]
    EmptyField(&'static str),
    /// The `id` is empty, too long, or contains characters that are not
    /// lowercase alphanumerics or single interior hyphens.
    #[error(
        "plugin manifest `id` must be a non-empty slug of lowercase letters, \
         digits and hyphens (got `{0}`)"
    )]
    InvalidId(String),
    /// The `apiVersion` string is not of the canonical form `major.minor`.
    #[error("plugin manifest `apiVersion` is not a valid `major.minor` version (got `{0}`)")]
    InvalidApiVersion(String),
    /// The manifest declares no extension points.
    #[error("plugin manifest declares no extensions; at least one is required")]
    NoExtensions,
    /// `terminalBackend.connectionType` is empty, too long, or contains a
    /// character outside `[A-Za-z0-9._-]` (notably `:`, the separator of the
    /// namespaced `plugin:<id>:<connectionType>` registry id).
    #[error(
        "plugin manifest `terminalBackend.connectionType` must be 1-{MAX_CONNECTION_TYPE_LEN} \
         characters of letters, digits, `.`, `_` or `-` (got `{0}`)"
    )]
    InvalidConnectionType(String),
    /// `updateUrl` is not an acceptable HTTPS URL.
    #[error("plugin manifest `updateUrl` `{0}` is invalid: {1}")]
    InvalidUpdateUrl(String, String),
    /// A `terminalBackend.libraries` key is not a well-formed Rust target triple.
    #[error(
        "plugin manifest `terminalBackend.libraries` key `{0}` is not a valid target triple \
         (1-{MAX_TARGET_TRIPLE_LEN} characters of lowercase letters, digits, `_`, `.` or `-`)"
    )]
    InvalidTargetTriple(String),
    /// A `terminalBackend.libraries` value is not a safe relative path under
    /// `backend/`.
    #[error(
        "plugin manifest `terminalBackend.libraries[{triple}]` path `{path}` must be a relative \
         `/`-separated path under `backend/`"
    )]
    InvalidLibraryPath {
        /// The target triple whose entry is invalid.
        triple: String,
        /// The offending path.
        path: String,
    },
    /// A `filesystemPaths` entry is not an absolute, normalised path below a
    /// filesystem root (#4293): empty, relative, `.`/`..`-carrying, a root, a
    /// network share root, or a Windows verbatim/device path — or it uses an
    /// unknown, misplaced or bare placeholder (#4533). See
    /// [`check_declared_filesystem_path`](super::check_declared_filesystem_path).
    #[error("plugin manifest `{field}` entry `{path}` is invalid: it {reason}")]
    InvalidFilesystemPath {
        /// The manifest field holding the entry: `filesystemPaths` or
        /// `filesystemReadPaths` (#7698).
        field: &'static str,
        /// The offending entry, verbatim.
        path: String,
        /// What is wrong with it.
        reason: &'static str,
    },
    /// A `connectionPolicy` field lies outside its allowed range (#4534) — for
    /// example `connectTimeoutMs: 0`, which would make every connect fail.
    #[error(
        "plugin manifest `connectionPolicy.{field}` must be between {min} and {max} (got {value})"
    )]
    InvalidConnectionPolicy {
        /// The offending field's manifest (camelCase) name.
        field: &'static str,
        /// The declared value.
        value: u64,
        /// The smallest accepted value.
        min: u64,
        /// The largest accepted value.
        max: u64,
    },
    /// Two `terminalBackend.libraries` entries point at the same file:
    /// each platform must carry its own library.
    #[error(
        "plugin manifest `terminalBackend.libraries` maps both `{first}` and `{second}` to `{path}`"
    )]
    DuplicateLibraryPath {
        /// The first triple mapping to the path.
        first: String,
        /// The second triple mapping to the same path.
        second: String,
        /// The shared path.
        path: String,
    },
}

fn require_non_empty(field: &'static str, value: &str) -> Result<(), ManifestValidationError> {
    if value.trim().is_empty() {
        Err(ManifestValidationError::EmptyField(field))
    } else {
        Ok(())
    }
}

/// Whether `id` is a filesystem-safe plugin slug (the same rule enforced at
/// manifest time). Callers that receive an `id` from an untrusted boundary — the
/// renderer over IPC, for instance — must gate on this before joining it into a
/// path, since a slug can never contain path separators, `..`, or other
/// characters that would let it escape `plugins/<id>/`.
pub fn is_valid_plugin_id(id: &str) -> bool {
    validate_plugin_id(id).is_ok()
}

/// Validate a `terminalBackend.libraries` map: every key a well-formed
/// target triple, every value a safe relative path under `backend/`, and no two
/// platforms sharing one file.
fn validate_libraries(libraries: &BTreeMap<String, String>) -> Result<(), ManifestValidationError> {
    let mut seen: BTreeMap<&str, &str> = BTreeMap::new();
    for (triple, path) in libraries {
        if !is_valid_target_triple(triple) {
            return Err(ManifestValidationError::InvalidTargetTriple(triple.clone()));
        }
        if !is_valid_library_path(path) {
            return Err(ManifestValidationError::InvalidLibraryPath {
                triple: triple.clone(),
                path: path.clone(),
            });
        }
        if let Some(first) = seen.insert(path.as_str(), triple.as_str()) {
            return Err(ManifestValidationError::DuplicateLibraryPath {
                first: first.to_owned(),
                second: triple.clone(),
                path: path.clone(),
            });
        }
    }
    Ok(())
}

/// Maximum length of a declared `terminalBackend.connectionType`.
pub const MAX_CONNECTION_TYPE_LEN: usize = 64;

/// A declared `connectionType` must be 1..=[`MAX_CONNECTION_TYPE_LEN`] chars of
/// `[A-Za-z0-9._-]`. It becomes the last segment of the stable registry id
/// `plugin:<plugin-id>:<connectionType>`, so it must not contain the
/// `:` separator or anything that could make that id ambiguous.
fn validate_connection_type(connection_type: &str) -> Result<(), ManifestValidationError> {
    let ok = !connection_type.is_empty()
        && connection_type.len() <= MAX_CONNECTION_TYPE_LEN
        && connection_type
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
    if ok {
        Ok(())
    } else {
        Err(ManifestValidationError::InvalidConnectionType(
            connection_type.to_string(),
        ))
    }
}

/// A plugin id must be a filesystem-safe slug: 1..=64 chars of `[a-z0-9-]`, not
/// starting or ending with a hyphen and with no consecutive hyphens. This keeps
/// the install directory (`plugins/<id>/`) safe from traversal and collisions.
fn validate_plugin_id(id: &str) -> Result<(), ManifestValidationError> {
    if id.is_empty() || id.len() > MAX_PLUGIN_ID_LEN {
        return Err(ManifestValidationError::InvalidId(id.to_string()));
    }
    let bytes = id.as_bytes();
    if bytes[0] == b'-' || bytes[bytes.len() - 1] == b'-' {
        return Err(ManifestValidationError::InvalidId(id.to_string()));
    }
    let mut prev_hyphen = false;
    for &b in bytes {
        let ok = b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-';
        if !ok {
            return Err(ManifestValidationError::InvalidId(id.to_string()));
        }
        if b == b'-' && prev_hyphen {
            return Err(ManifestValidationError::InvalidId(id.to_string()));
        }
        prev_hyphen = b == b'-';
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A minimal manifest that passes both deserialization and validation.
    fn valid_manifest_json() -> &'static str {
        r#"{
            "id": "k8s-exec",
            "name": "Kubernetes Exec",
            "version": "1.2.0",
            "author": "k8s-contrib",
            "description": "Terminal backend for Kubernetes pod exec sessions",
            "license": "MIT",
            "apiVersion": "1.0",
            "platforms": ["windows", "linux", "macos"],
            "permissions": ["terminal", "network", "filesystem"],
            "extensions": {
                "terminalBackend": {
                    "connectionType": "k8s-exec",
                    "displayName": "Kubernetes Exec",
                    "configSchema": {
                        "type": "object",
                        "properties": { "pod": { "type": "string" } },
                        "required": ["pod"]
                    }
                }
            },
            "settings": {
                "defaultNamespace": {
                    "type": "string",
                    "default": "default",
                    "description": "Default Kubernetes namespace"
                }
            }
        }"#
    }

    #[test]
    fn parses_and_validates_a_good_manifest() {
        let manifest = parse_manifest(valid_manifest_json()).expect("should parse");
        assert_eq!(manifest.id, "k8s-exec");
        assert_eq!(manifest.platforms.len(), 3);
        assert_eq!(
            manifest.permissions,
            vec![
                PluginPermission::Terminal,
                PluginPermission::Network,
                PluginPermission::Filesystem
            ]
        );
        assert!(manifest.extensions.terminal_backend.is_some());
        assert!(manifest.settings.is_some());
        manifest.validate().expect("should validate");
        assert_eq!(manifest.api_compatibility(), ApiCompatibility::Compatible);
    }

    #[test]
    fn round_trips_through_serde() {
        let manifest = parse_manifest(valid_manifest_json()).unwrap();
        let json = serde_json::to_string(&manifest).unwrap();
        let reparsed = parse_manifest(&json).unwrap();
        assert_eq!(manifest, reparsed);
    }

    #[test]
    fn connection_policy_is_optional_and_parses_when_present() {
        // Absent by default.
        let manifest = parse_manifest(valid_manifest_json()).unwrap();
        assert!(manifest.connection_policy.is_none());

        // Present, with both fields, round-trips and deserializes as declared.
        let json = valid_manifest_json().replace(
            "\"permissions\": [\"terminal\", \"network\", \"filesystem\"],",
            "\"permissions\": [\"terminal\", \"network\", \"filesystem\"],\n            \
             \"connectionPolicy\": { \"maxConnections\": 4, \"connectTimeoutMs\": 5000 },",
        );
        let manifest = parse_manifest(&json).expect("should parse with connectionPolicy");
        let policy = manifest
            .connection_policy
            .as_ref()
            .expect("connectionPolicy present");
        assert_eq!(policy.max_connections, Some(4));
        assert_eq!(policy.connect_timeout_ms, Some(5000));
        manifest.validate().expect("should validate");

        let reparsed = parse_manifest(&serde_json::to_string(&manifest).unwrap()).unwrap();
        assert_eq!(manifest, reparsed);
    }

    #[test]
    fn connection_policy_rejects_unknown_field() {
        let json = valid_manifest_json().replace(
            "\"permissions\": [\"terminal\", \"network\", \"filesystem\"],",
            "\"permissions\": [\"terminal\", \"network\", \"filesystem\"],\n            \
             \"connectionPolicy\": { \"maxConns\": 4 },",
        );
        let err = parse_manifest(&json).unwrap_err();
        assert!(err.to_string().contains("maxConns"), "got: {err}");
    }

    #[test]
    fn rejects_malformed_json() {
        let err = parse_manifest("{ this is not json ").unwrap_err();
        // Actionable message from serde.
        assert!(!err.to_string().is_empty());
    }

    #[test]
    fn rejects_unknown_top_level_field() {
        let json = valid_manifest_json().replace(
            "\"license\": \"MIT\",",
            "\"license\": \"MIT\", \"surprise\": 1,",
        );
        let err = parse_manifest(&json).unwrap_err();
        assert!(err.to_string().contains("surprise"), "got: {err}");
    }

    #[test]
    fn rejects_missing_required_field() {
        // Drop the required `author` field.
        let json = valid_manifest_json().replace("\"author\": \"k8s-contrib\",", "");
        let err = parse_manifest(&json).unwrap_err();
        assert!(err.to_string().contains("author"), "got: {err}");
    }

    #[test]
    fn rejects_unknown_permission() {
        let json = valid_manifest_json().replace(
            "[\"terminal\", \"network\", \"filesystem\"]",
            "[\"terminal\", \"root\"]",
        );
        let err = parse_manifest(&json).unwrap_err();
        assert!(err.to_string().contains("root"), "got: {err}");
    }

    #[test]
    fn rejects_unknown_platform() {
        let json = valid_manifest_json().replace(
            "[\"windows\", \"linux\", \"macos\"]",
            "[\"windows\", \"solaris\"]",
        );
        let err = parse_manifest(&json).unwrap_err();
        assert!(err.to_string().contains("solaris"), "got: {err}");
    }

    #[test]
    fn validate_rejects_bad_plugin_id() {
        for bad in [
            "",
            "-lead",
            "trail-",
            "double--hyphen",
            "Upper",
            "has space",
            "sla/sh",
            "../escape",
        ] {
            let json = valid_manifest_json()
                .replace("\"id\": \"k8s-exec\"", &format!("\"id\": \"{bad}\""));
            let manifest = parse_manifest(&json).expect("shape is fine");
            assert!(
                matches!(
                    manifest.validate(),
                    Err(ManifestValidationError::InvalidId(_))
                ),
                "id {bad:?} should be rejected"
            );
        }
    }

    #[test]
    fn validate_accepts_good_plugin_ids() {
        for good in ["k8s-exec", "a", "plugin1", "my-cool-plugin", "0abc"] {
            let json = valid_manifest_json()
                .replace("\"id\": \"k8s-exec\"", &format!("\"id\": \"{good}\""));
            let manifest = parse_manifest(&json).expect("shape is fine");
            manifest
                .validate()
                .unwrap_or_else(|e| panic!("id {good:?} should validate: {e}"));
        }
    }

    #[test]
    fn validate_rejects_bad_connection_types() {
        let too_long = "x".repeat(MAX_CONNECTION_TYPE_LEN + 1);
        for bad in [
            "",
            "has:colon",
            "plugin:x:y",
            "has space",
            "sla/sh",
            too_long.as_str(),
        ] {
            let json = valid_manifest_json().replace(
                "\"connectionType\": \"k8s-exec\"",
                &format!("\"connectionType\": \"{bad}\""),
            );
            let manifest = parse_manifest(&json).expect("shape is fine");
            assert!(
                matches!(
                    manifest.validate(),
                    Err(ManifestValidationError::InvalidConnectionType(_))
                ),
                "connectionType {bad:?} should be rejected"
            );
        }
    }

    /// `valid_manifest_json` with a `libraries` map spliced into its terminal
    /// backend.
    fn with_libraries(map_json: &str) -> String {
        valid_manifest_json().replace(
            "\"connectionType\": \"k8s-exec\",",
            &format!("\"connectionType\": \"k8s-exec\", \"libraries\": {map_json},"),
        )
    }

    #[test]
    fn multi_platform_libraries_parse_validate_and_round_trip() {
        let json = with_libraries(
            r#"{
                "x86_64-unknown-linux-gnu": "backend/x86_64-unknown-linux-gnu/libk8s.so",
                "aarch64-apple-darwin": "backend/aarch64-apple-darwin/libk8s.dylib",
                "x86_64-pc-windows-msvc": "backend/x86_64-pc-windows-msvc/k8s.dll"
            }"#,
        );
        let manifest = parse_manifest(&json).expect("multi-platform manifest parses");
        manifest
            .validate()
            .expect("multi-platform manifest validates");
        let libs = &manifest
            .extensions
            .terminal_backend
            .as_ref()
            .unwrap()
            .libraries;
        assert_eq!(libs.len(), 3);
        assert_eq!(
            libs["aarch64-apple-darwin"],
            "backend/aarch64-apple-darwin/libk8s.dylib"
        );
        let reparsed = parse_manifest(&serde_json::to_string(&manifest).unwrap()).unwrap();
        assert_eq!(manifest, reparsed);
    }

    #[test]
    fn source_manifest_has_no_libraries_and_serializes_without_the_key() {
        let manifest = parse_manifest(valid_manifest_json()).unwrap();
        let backend = manifest.extensions.terminal_backend.as_ref().unwrap();
        assert!(backend.libraries.is_empty());
        let json = serde_json::to_string(&manifest).unwrap();
        assert!(
            !json.contains("libraries"),
            "an empty map is omitted: {json}"
        );
    }

    #[test]
    fn validate_rejects_bad_library_triples_and_paths() {
        let bad_triple = parse_manifest(&with_libraries(r#"{ "Linux": "backend/Linux/l.so" }"#))
            .unwrap()
            .validate();
        assert!(matches!(
            bad_triple,
            Err(ManifestValidationError::InvalidTargetTriple(t)) if t == "Linux"
        ));

        for bad_path in [
            "backend/../escape.so",
            "/abs/backend/l.so",
            "frontend/l.so",
            "backend",
            "backend\\\\l.so",
        ] {
            let json = with_libraries(&format!(
                r#"{{ "x86_64-unknown-linux-gnu": "{bad_path}" }}"#
            ));
            let result = parse_manifest(&json).unwrap().validate();
            assert!(
                matches!(
                    result,
                    Err(ManifestValidationError::InvalidLibraryPath { .. })
                ),
                "{bad_path:?} should be rejected, got {result:?}"
            );
        }

        let dup = parse_manifest(&with_libraries(
            r#"{ "x86_64-unknown-linux-gnu": "backend/l.so", "aarch64-unknown-linux-gnu": "backend/l.so" }"#,
        ))
        .unwrap()
        .validate();
        assert!(matches!(
            dup,
            Err(ManifestValidationError::DuplicateLibraryPath { .. })
        ));
    }

    #[test]
    fn validate_accepts_good_connection_types() {
        for good in ["k8s-exec", "echo", "My_Type.v2", "a"] {
            let json = valid_manifest_json().replace(
                "\"connectionType\": \"k8s-exec\"",
                &format!("\"connectionType\": \"{good}\""),
            );
            let manifest = parse_manifest(&json).expect("shape is fine");
            manifest
                .validate()
                .unwrap_or_else(|e| panic!("connectionType {good:?} should validate: {e}"));
        }
    }

    #[test]
    fn update_url_is_optional_https_only() {
        let manifest = parse_manifest(valid_manifest_json()).unwrap();
        assert!(manifest.update_url.is_none());

        let with = |url: &str| {
            valid_manifest_json().replace(
                "\"license\": \"MIT\",",
                &format!("\"license\": \"MIT\", \"updateUrl\": \"{url}\","),
            )
        };
        let manifest = parse_manifest(&with("https://example.com/k8s-exec/update.json")).unwrap();
        manifest.validate().expect("https updateUrl validates");
        assert_eq!(
            manifest.update_url.as_deref(),
            Some("https://example.com/k8s-exec/update.json")
        );
        let reparsed = parse_manifest(&serde_json::to_string(&manifest).unwrap()).unwrap();
        assert_eq!(manifest, reparsed);

        for bad in [
            "http://example.com/u.json",
            "https://u:p@example.com/",
            "ftp://x",
        ] {
            let manifest = parse_manifest(&with(bad)).unwrap();
            assert!(
                matches!(
                    manifest.validate(),
                    Err(ManifestValidationError::InvalidUpdateUrl(..))
                ),
                "updateUrl {bad:?} should be rejected"
            );
        }
    }

    #[test]
    fn validate_rejects_no_extensions() {
        let json = valid_manifest_json().replace(
            "\"extensions\": {\n                \"terminalBackend\": {\n                    \"connectionType\": \"k8s-exec\",\n                    \"displayName\": \"Kubernetes Exec\",\n                    \"configSchema\": {\n                        \"type\": \"object\",\n                        \"properties\": { \"pod\": { \"type\": \"string\" } },\n                        \"required\": [\"pod\"]\n                    }\n                }\n            }",
            "\"extensions\": {}",
        );
        let manifest = parse_manifest(&json).expect("empty extensions is a valid shape");
        assert_eq!(
            manifest.validate(),
            Err(ManifestValidationError::NoExtensions)
        );
    }

    #[test]
    fn validate_rejects_bad_api_version() {
        // Only canonical `major.minor` mirrors the ABI version; a bare major
        // is no longer accepted.
        for bad in ["", "x", "1", "1.y", "1.2.3", "1.", "+1.0"] {
            let json = valid_manifest_json().replace(
                "\"apiVersion\": \"1.0\"",
                &format!("\"apiVersion\": \"{bad}\""),
            );
            let manifest = parse_manifest(&json).expect("shape is fine");
            assert!(
                matches!(
                    manifest.validate(),
                    Err(ManifestValidationError::InvalidApiVersion(_))
                ),
                "apiVersion {bad:?} should be rejected"
            );
        }
    }

    /// The valid manifest with `filesystemPaths` set to the single entry `path`.
    fn with_filesystem_path(path: &str) -> PluginManifest {
        let json = valid_manifest_json().replace(
            "\"permissions\": [\"terminal\", \"network\", \"filesystem\"],",
            &format!(
                "\"permissions\": [\"terminal\", \"network\", \"filesystem\"],\n            \
                 \"filesystemPaths\": [{}],",
                serde_json::to_string(path).unwrap()
            ),
        );
        parse_manifest(&json).expect("filesystemPaths is a valid shape")
    }

    /// An empty, `.`, relative, root or traversing
    /// `filesystemPaths` entry is refused when the manifest is validated, so a
    /// package declaring one never installs.
    #[test]
    fn validate_rejects_unsafe_filesystem_paths() {
        for bad in [
            "",
            ".",
            "./",
            "..",
            "relative",
            "docs/sub",
            "~/captures",
            "/",
            "//",
            "/data/..",
            "/data/../etc",
            "/data/./sub",
            "/data\0nul",
            "C:",
            "C:relative",
            "C:\\",
            "C:/",
            "C:\\Windows\\..",
            "\\\\server\\share",
            "\\\\?\\C:\\Windows",
            "\\Windows",
        ] {
            assert!(
                matches!(
                    with_filesystem_path(bad).validate(),
                    Err(ManifestValidationError::InvalidFilesystemPath { .. })
                ),
                "filesystemPaths entry {bad:?} should be rejected"
            );
        }
    }

    #[test]
    fn validate_accepts_absolute_normalised_filesystem_paths() {
        for good in [
            "/var/log/app",
            "/Users/someone/captures",
            "/data/plugin/",
            "C:\\Logs\\app",
            "D:/captures",
            "\\\\server\\share\\captures",
        ] {
            with_filesystem_path(good)
                .validate()
                .unwrap_or_else(|e| panic!("filesystemPaths entry {good:?} is valid: {e}"));
        }
    }

    #[test]
    fn api_compatibility_rules() {
        // Same version is compatible.
        assert_eq!(check_api_compatibility("1.0"), ApiCompatibility::Compatible);
        // A bare major is not a valid mirror of the ABI version.
        assert_eq!(check_api_compatibility("1"), ApiCompatibility::Incompatible);
        // Lower minor within the same major is compatible (host is 1.1).
        assert_eq!(check_api_compatibility("1.1"), ApiCompatibility::Compatible);
        // Higher minor is not.
        assert_eq!(
            check_api_compatibility("1.2"),
            ApiCompatibility::Incompatible
        );
        // Different major is incompatible in both directions.
        assert_eq!(
            check_api_compatibility("2.0"),
            ApiCompatibility::Incompatible
        );
        assert_eq!(
            check_api_compatibility("0.9"),
            ApiCompatibility::Incompatible
        );
        // Garbage is incompatible.
        assert_eq!(
            check_api_compatibility("nope"),
            ApiCompatibility::Incompatible
        );
    }

    // ── connectionPolicy bounds (#4534) ──────────────────────────────

    fn with_connection_policy(policy: &str) -> PluginManifest {
        let json = valid_manifest_json().replace(
            "\"permissions\": [\"terminal\", \"network\", \"filesystem\"],",
            &format!(
                "\"permissions\": [\"terminal\", \"network\", \"filesystem\"],\n\
                 \"connectionPolicy\": {policy},"
            ),
        );
        parse_manifest(&json).expect("should parse")
    }

    #[test]
    fn validate_rejects_zero_connect_timeout() {
        // `Duration::ZERO` makes every `TcpStream::connect_timeout` fail, so a
        // zero timeout would validate yet never connect.
        let err = with_connection_policy(r#"{ "connectTimeoutMs": 0 }"#)
            .validate()
            .unwrap_err();
        assert_eq!(
            err,
            ManifestValidationError::InvalidConnectionPolicy {
                field: "connectTimeoutMs",
                value: 0,
                min: MIN_CONNECT_TIMEOUT_MS,
                max: MAX_CONNECT_TIMEOUT_MS,
            }
        );
        let message = err.to_string();
        assert!(
            message.contains("connectionPolicy.connectTimeoutMs") && message.contains("got 0"),
            "message should name the field and value: {message}"
        );
    }

    #[test]
    fn validate_rejects_connect_timeout_above_upper_bound() {
        let too_long = MAX_CONNECT_TIMEOUT_MS + 1;
        assert_eq!(
            with_connection_policy(&format!(r#"{{ "connectTimeoutMs": {too_long} }}"#)).validate(),
            Err(ManifestValidationError::InvalidConnectionPolicy {
                field: "connectTimeoutMs",
                value: too_long,
                min: MIN_CONNECT_TIMEOUT_MS,
                max: MAX_CONNECT_TIMEOUT_MS,
            })
        );
    }

    #[test]
    fn validate_rejects_zero_max_connections() {
        // `0` would refuse every `open_connection` with `ResourceLimit`.
        assert_eq!(
            with_connection_policy(r#"{ "maxConnections": 0 }"#).validate(),
            Err(ManifestValidationError::InvalidConnectionPolicy {
                field: "maxConnections",
                value: 0,
                min: MIN_MAX_CONNECTIONS as u64,
                max: MAX_MAX_CONNECTIONS as u64,
            })
        );
    }

    #[test]
    fn validate_rejects_max_connections_above_upper_bound() {
        let too_many = MAX_MAX_CONNECTIONS + 1;
        assert_eq!(
            with_connection_policy(&format!(r#"{{ "maxConnections": {too_many} }}"#)).validate(),
            Err(ManifestValidationError::InvalidConnectionPolicy {
                field: "maxConnections",
                value: too_many as u64,
                min: MIN_MAX_CONNECTIONS as u64,
                max: MAX_MAX_CONNECTIONS as u64,
            })
        );
    }

    #[test]
    fn validate_accepts_connection_policy_values_in_range() {
        for policy in [
            r#"{ "connectTimeoutMs": 1 }"#.to_string(),
            r#"{ "connectTimeoutMs": 5000 }"#.to_string(),
            format!(r#"{{ "connectTimeoutMs": {MAX_CONNECT_TIMEOUT_MS} }}"#),
            r#"{ "maxConnections": 1 }"#.to_string(),
            format!(r#"{{ "maxConnections": {MAX_MAX_CONNECTIONS} }}"#),
            r#"{ "maxConnections": 2, "connectTimeoutMs": 5000 }"#.to_string(),
            "{}".to_string(),
        ] {
            with_connection_policy(&policy)
                .validate()
                .unwrap_or_else(|e| panic!("{policy} should validate: {e}"));
        }
    }

    // ── docs/plugin-authoring.md examples stay valid (#4324) ─────────

    /// The plugin authoring guide, embedded so a doc edit rebuilds the test.
    const AUTHORING_DOC: &str = include_str!("../../../../docs/plugin-authoring.md");

    /// The body of every fenced ```` ```json ```` block in the authoring guide.
    fn doc_json_blocks() -> Vec<String> {
        let mut blocks = Vec::new();
        let mut current: Option<String> = None;
        for line in AUTHORING_DOC.lines() {
            match current.as_mut() {
                None if line.trim_start() == "```json" => current = Some(String::new()),
                None => {}
                Some(_) if line.trim_start() == "```" => blocks.extend(current.take()),
                Some(body) => {
                    body.push_str(line);
                    body.push('\n');
                }
            }
        }
        blocks
    }

    #[test]
    fn authoring_guide_example_manifests_load() {
        // Every complete manifest in the guide (a block carrying `apiVersion`)
        // must pass the same checks a real plugin does: strict parsing, semantic
        // validation, and the permission checks `PluginHost::load` runs. An
        // author who copies the example must get a plugin that loads.
        let manifests: Vec<String> = doc_json_blocks()
            .into_iter()
            .filter(|b| b.contains("\"apiVersion\""))
            .collect();
        assert!(
            !manifests.is_empty(),
            "no example manifest found in docs/plugin-authoring.md"
        );
        for json in &manifests {
            let manifest = parse_manifest(json)
                .unwrap_or_else(|e| panic!("example manifest does not parse: {e}\n{json}"));
            manifest
                .validate()
                .unwrap_or_else(|e| panic!("example manifest does not validate: {e}\n{json}"));
            let bases = crate::plugin::PlaceholderBases::new(
                Some("/home/author"),
                Some("/home/author/.config"),
            );
            let permissions =
                crate::plugin::PermissionSet::from_manifest_with_bases(&manifest, &bases);
            permissions
                .check_consistency(&manifest.extensions)
                .unwrap_or_else(|e| panic!("example manifest is refused at load: {e}\n{json}"));
            permissions
                .check_protected_folders(
                    Some(std::path::Path::new("/home/author")),
                    &[std::path::Path::new("/home/author/.config/termihub")],
                )
                .unwrap_or_else(|e| panic!("example manifest roots are over-broad: {e}\n{json}"));
        }
    }

    #[test]
    fn authoring_guide_example_manifest_documents_connection_policy() {
        // The guide's full example shows `connectionPolicy`, so the field it
        // documents is exercised by the real parser above.
        let with_policy = doc_json_blocks()
            .into_iter()
            .filter(|b| b.contains("\"apiVersion\""))
            .filter_map(|b| parse_manifest(&b).ok())
            .any(|m| m.connection_policy.is_some());
        assert!(with_policy, "no example manifest declares connectionPolicy");
    }

    #[test]
    fn authoring_guide_connection_policy_snippets_parse() {
        // A `"connectionPolicy": {...}` fragment in the guide must deserialize
        // into the real (unknown-key-rejecting) type.
        let snippets: Vec<String> = doc_json_blocks()
            .into_iter()
            .filter(|b| b.trim_start().starts_with("\"connectionPolicy\""))
            .collect();
        assert!(
            !snippets.is_empty(),
            "no connectionPolicy snippet found in docs/plugin-authoring.md"
        );
        for snippet in &snippets {
            let wrapped = format!("{{{snippet}}}");
            let value: serde_json::Value = serde_json::from_str(&wrapped)
                .unwrap_or_else(|e| panic!("snippet is not JSON: {e}\n{snippet}"));
            let policy: ConnectionPolicyManifest =
                serde_json::from_value(value["connectionPolicy"].clone())
                    .unwrap_or_else(|e| panic!("snippet does not parse: {e}\n{snippet}"));
            assert!(
                policy.max_connections.is_some()
                    || policy.connect_timeout_ms.is_some()
                    || policy.allow_local_network
            );
        }
    }

    #[test]
    fn authoring_guide_states_the_connection_policy_bounds() {
        // The Connection policy table must quote the limits `validate` enforces.
        for bound in [
            format!("`{MIN_MAX_CONNECTIONS}`–`{MAX_MAX_CONNECTIONS}`"),
            format!("`{MIN_CONNECT_TIMEOUT_MS}`–`{MAX_CONNECT_TIMEOUT_MS}`"),
        ] {
            assert!(
                AUTHORING_DOC.contains(&bound),
                "docs/plugin-authoring.md does not state the range {bound}"
            );
        }
    }
}
