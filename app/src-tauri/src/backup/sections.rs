//! The backup section registry and the pure per-section logic: validate +
//! migrate a section's data, count and classify its items, merge it into the
//! current store.
//!
//! Every section is one persisted JSON store in the config directory. Section
//! data is always passed through the store's own typed model (and, for a
//! [`VersionedStore`], its `load_versioned` version gate + forward migration),
//! so a restore can only ever write a file the store itself would load.

use std::collections::HashMap;
use std::path::Path;
use termihub_core::util::quote_name::quote_name;

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;
use zeroize::Zeroizing;

use crate::automations::store::AutomationStore;
use crate::connection::config::{ConnectionStore, SavedRemoteAgent};
use crate::connection::settings::AppSettings;
use crate::connection::tree::{build_tree, flatten_tree};
use crate::credential::named::{NamedCredentialStore, FILE_NAME};
use crate::credential::types::CredentialKey;
use crate::credential::vault::ConflictStrategy;
use crate::embedded_servers::config::EmbeddedServerStore;
use crate::embedded_servers::secrets::{credential_key, take_passwords};
use crate::embedded_servers::storage::remove_password_keys;
use crate::files::bookmarks::FileBookmarkStore;
use crate::macros::config::MacroStore;
use crate::network::http_monitor_storage::HttpMonitorsFile;
use crate::network::monitor_history::HttpMonitorHistoryStore;
use crate::network::tool_history::NetworkToolHistoryStore;
use crate::network::wol_storage::WolDevicesFile;
use crate::schedules::config::ScheduleStore;
use crate::session::trust_store_file;
use crate::tunnel::config::TunnelStore;
use crate::utils::migrate::{load_versioned, read_version, LoadOutcome, VersionedStore};
use crate::workflows::config::WorkflowStore;
use crate::workspace::config::WorkspaceStore;

use super::trust_map::{fingerprints_covered, normalize_trust_map};
pub use super::trust_map::{trust_conflicts, TRUST_STORE_SCHEMA_VERSION};

/// How a section's items are laid out, which drives counting and merging.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shape {
    /// `{ …, "<field>": [ { "id": …, … }, … ] }` — merged by item `id`.
    List { field: &'static str },
    /// `connections.json`: a folder/connection tree plus saved agents, merged
    /// by the path-based folder / connection id and the agent id.
    Connections,
    /// `settings.json`: one object; replace only. The machine's own
    /// credential-storage keys and the permissions given on it are always preserved
    /// (see [`LOCAL_SETTINGS_KEYS`] and [`LOCAL_PERMISSION_KEYS`]).
    Settings,
    /// A host-key trust store (`ssh_known_hosts.json`, `rdp_known_hosts.json`):
    /// one object mapping `host:port` to the list of trusted fingerprints,
    /// merged by host. A host that is already trusted here **always keeps its
    /// current fingerprints** on a merge — a backup can never add or swap a key
    /// for a known host (that would be exactly a man-in-the-middle injection);
    /// only Replace adopts the backup's keys wholesale.
    TrustMap,
}

/// Why a section's data cannot be used.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NormalizeError {
    /// Written by a newer termiHub than this build.
    Newer { found: u32, supported: u32 },
    /// Not a valid store of this kind.
    Invalid(String),
}

impl NormalizeError {
    /// User-facing message, naming the section.
    pub fn message(&self, label: &str) -> String {
        match self {
            NormalizeError::Newer { found, supported } => format!(
                "{label} was backed up by a newer version of termiHub (schema version {found}; \
                 this build reads up to {supported}). Update termiHub to restore it."
            ),
            NormalizeError::Invalid(detail) => {
                format!("{label} in the backup is not valid: {detail}")
            }
        }
    }
}

/// One backupable store.
pub struct SectionSpec {
    /// Stable id written into the backup file.
    pub id: &'static str,
    /// Display name.
    pub label: &'static str,
    /// One-line description for the export dialog.
    pub description: &'static str,
    /// The store's file name in the config directory.
    pub file_name: &'static str,
    /// The schema version this build reads and writes. Always the owning
    /// store's own `CURRENT_VERSION` constant — never a literal here — so a
    /// store's version bump reaches the backup automatically.
    pub current_version: u32,
    pub shape: Shape,
    /// The store holds secrets in its own file, so it is only exported inside
    /// an encrypted backup. (No store does today: connection and — since #3514
    /// — embedded-server passwords live in the credential store and travel in
    /// the credentials section.)
    pub contains_secrets: bool,
    /// The store holds **trust decisions** (trusted host keys) whose integrity
    /// matters: an injected entry could enable a man-in-the-middle. It is only
    /// exported inside an encrypted backup and only restored from one (the
    /// AES-GCM envelope authenticates the whole contents).
    pub integrity_sensitive: bool,
    /// Validate + migrate a document to the current schema.
    normalize: fn(Value) -> Result<Value, NormalizeError>,
    /// Read the plaintext passwords an older schema of this store kept in its
    /// own file (see [`LegacySecret`]). [`Self::normalize`] strips them; a
    /// restore moves them into the credential store instead.
    pub legacy_secrets: Option<fn(&Value) -> Vec<LegacySecret>>,
    /// The store's empty default document.
    default_doc: fn() -> Value,
}

impl SectionSpec {
    /// Validate `data` (a document of schema `schema_version`) and migrate it
    /// to this build's schema.
    pub fn normalize(&self, data: Value) -> Result<Value, NormalizeError> {
        (self.normalize)(data)
    }

    /// The empty store document.
    pub fn default_doc(&self) -> Value {
        (self.default_doc)()
    }

    /// Whether [`RestoreMode::Merge`](super::RestoreMode::Merge) is available.
    pub fn supports_merge(&self) -> bool {
        !matches!(self.shape, Shape::Settings)
    }

    /// Whether the section may only be exported in (and restored from) an
    /// encrypted backup.
    pub fn requires_encryption(&self) -> bool {
        self.contains_secrets || self.integrity_sensitive
    }

    /// Whether a merge conflict always keeps the current item, ignoring the
    /// chosen conflict strategy (trust stores — see [`Shape::TrustMap`]).
    pub fn conflicts_keep_existing(&self) -> bool {
        self.shape == Shape::TrustMap
    }

    /// Validate and migrate one backup section. On top of the store's own
    /// version gate ([`Self::normalize`]), the section's recorded
    /// `schema_version` must not be newer than this build — this is the only
    /// version a store without an in-file `version` field (the trust stores)
    /// carries.
    pub fn normalize_section(
        &self,
        section: &super::BackupSection,
    ) -> Result<Value, NormalizeError> {
        if section.schema_version > self.current_version {
            return Err(NormalizeError::Newer {
                found: section.schema_version,
                supported: self.current_version,
            });
        }
        self.normalize(section.data.clone())
    }
}

/// A password an older store schema kept in plaintext in its own file (e.g.
/// `embedded_servers.json` v1, before #3514). It is never written back to a
/// file: a backup leaves it out and a restore moves it into the credential
/// store.
pub struct LegacySecret {
    /// The id of the store item (e.g. the embedded server) that owns it.
    pub item_id: String,
    /// Where the credential store keeps it.
    pub key: CredentialKey,
    pub value: Zeroizing<String>,
}

impl LegacySecret {
    /// The legacy secrets in a (raw, not yet normalized) section document.
    pub fn read(spec: &SectionSpec, doc: &Value) -> Vec<LegacySecret> {
        spec.legacy_secrets
            .map(|read| read(doc))
            .unwrap_or_default()
    }
}

/// Settings keys that describe **this machine's** credential store. They are
/// never taken from a backup: restoring another machine's storage mode would
/// point the app at a credential store that does not exist here.
pub const LOCAL_SETTINGS_KEYS: &[&str] = &[
    "credentialStorageMode",
    "credentialStorageChosen",
    "credentialAutoLockMinutes",
];

/// Settings keys that are permissions given on **this machine**: what may run on it
/// without asking. They are never taken from a backup (#6018): a file must not be
/// able to let an automation start a program, read a script file or run an imported
/// workspace command. On a machine without them they stay off and empty, and the
/// user gives them again when something asks. `experimentalFeaturesEnabled` is one
/// of the switches a local program needs; the code of a frontend plugin can do all
/// that the window can.
pub const LOCAL_PERMISSION_KEYS: &[&str] = &[
    "experimentalFeaturesEnabled",
    "frontendPluginsEnabled",
    "workflowLocalProcessEnabled",
    "workflowLocalProcessAllowlist",
    "workflowScriptSourceAllowlist",
    "workspaceImportAllowlist",
];

/// Settings keys that are **this machine's own records**, not configuration:
/// the USB identities last seen on its serial ports (#6969) and when it last
/// saved a backup (#8577), and the keyboard shortcuts a restore left for the
/// frontend to check (#8935, see [`mark_restored_keybindings`]). They are left out of a backup
/// ([`strip_machine_only_settings`]) and a restore keeps this machine's value,
/// so device serial numbers never travel in a backup file and restoring an
/// older file never turns back the "Last backup" line.
pub const MACHINE_ONLY_SETTINGS_KEYS: &[&str] = &[
    "serialDeviceMemory",
    "lastBackup",
    PENDING_KEYBINDING_RESTORE_KEY,
];

/// The settings key of [`AppSettings::pending_keybinding_restore`].
pub const PENDING_KEYBINDING_RESTORE_KEY: &str = "pendingKeybindingRestore";

/// For a settings restore (#8935): when the restored settings carry keyboard
/// shortcuts, mark them for the frontend to check on the next start, with the
/// `platform` the backup was made on (`None` for an older backup). The
/// frontend converts Cmd and Ctrl for another platform, drops what this build
/// refuses or what collides, and reports it. Without shortcuts no mark is left.
pub fn mark_restored_keybindings(doc: &mut Value, platform: Option<&str>) {
    let Some(obj) = doc.as_object_mut() else {
        return;
    };
    let has_overrides = obj
        .get("keybindingOverrides")
        .and_then(Value::as_array)
        .is_some_and(|a| !a.is_empty());
    if !has_overrides {
        obj.remove(PENDING_KEYBINDING_RESTORE_KEY);
        return;
    }
    let mut mark = serde_json::Map::new();
    if let Some(platform) = platform {
        mark.insert("platform".to_string(), Value::String(platform.to_string()));
    }
    obj.insert(
        PENDING_KEYBINDING_RESTORE_KEY.to_string(),
        Value::Object(mark),
    );
}

/// Remove the [`MACHINE_ONLY_SETTINGS_KEYS`] from a settings document before it
/// goes into a backup.
pub fn strip_machine_only_settings(doc: &mut Value) {
    if let Some(obj) = doc.as_object_mut() {
        for key in MACHINE_ONLY_SETTINGS_KEYS {
            obj.remove(*key);
        }
    }
}

fn to_doc<T: Serialize>(value: &T) -> Value {
    serde_json::to_value(value).unwrap_or_default()
}

/// Normalize through a [`VersionedStore`]'s own version gate + migration.
fn normalize_versioned<T: VersionedStore + Serialize>(
    data: Value,
) -> Result<Value, NormalizeError> {
    if !data.is_object() {
        return Err(NormalizeError::Invalid(
            "expected a JSON object".to_string(),
        ));
    }
    match load_versioned::<T>(&data.to_string()) {
        LoadOutcome::Loaded { data, .. } => {
            let mut doc =
                serde_json::to_value(&data).map_err(|e| NormalizeError::Invalid(e.to_string()))?;
            // A migrated document is written back at the current version.
            if let Some(obj) = doc.as_object_mut() {
                if obj.contains_key("version") {
                    obj.insert(
                        "version".to_string(),
                        Value::String(T::CURRENT_VERSION.to_string()),
                    );
                }
            }
            Ok(doc)
        }
        LoadOutcome::Newer(e) => Err(NormalizeError::Newer {
            found: e.found,
            supported: e.supported,
        }),
        LoadOutcome::Corrupt(detail) => Err(NormalizeError::Invalid(detail)),
    }
}

/// A store without a migration layer. Its schema version is the store's own
/// `CURRENT_VERSION` constant — the backup never repeats it as a literal.
trait PlainStore: DeserializeOwned + Serialize {
    const CURRENT_VERSION: u32;
}

macro_rules! plain_store {
    ($($store:ty),* $(,)?) => {
        $(impl PlainStore for $store {
            const CURRENT_VERSION: u32 = <$store>::CURRENT_VERSION;
        })*
    };
}

plain_store!(EmbeddedServerStore,);

/// Normalize a store that has no migration layer: refuse a `version` newer
/// than the store's `CURRENT_VERSION`, otherwise validate through the typed
/// model. The document's `version` is left as-is — such a store's own loader
/// owns any upgrade of an older file.
fn normalize_plain<T: PlainStore>(data: Value) -> Result<Value, NormalizeError> {
    if !data.is_object() {
        return Err(NormalizeError::Invalid(
            "expected a JSON object".to_string(),
        ));
    }
    if let Some(found) = read_version(&data) {
        if found > T::CURRENT_VERSION {
            return Err(NormalizeError::Newer {
                found,
                supported: T::CURRENT_VERSION,
            });
        }
    }
    let typed: T =
        serde_json::from_value(data).map_err(|e| NormalizeError::Invalid(e.to_string()))?;
    serde_json::to_value(&typed).map_err(|e| NormalizeError::Invalid(e.to_string()))
}

/// Remove every secret from a `connections.json` document: each connection
/// setting its type's schema declares as a secret (`password`, the VNC
/// `sshPassword`, plugin password fields, inline jump-host hop passwords —
/// #4289) and each agent password. The store never writes them (secrets live
/// in the credential store), so this is defence in depth: a backup never
/// carries — and a restore never writes — a connection or agent secret in the
/// clear.
pub fn strip_connection_passwords(doc: &mut Value) {
    fn strip_nodes(nodes: &mut Value) {
        let Some(nodes) = nodes.as_array_mut() else {
            return;
        };
        for node in nodes {
            if let Some(config) = node.get_mut("config").and_then(Value::as_object_mut) {
                let type_id = config
                    .get("type")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                if let Some(settings) = config.get_mut("config").filter(|s| s.is_object()) {
                    *settings =
                        crate::connection::secret_fields::without_secrets(&type_id, settings);
                }
            }
            if let Some(children) = node.get_mut("children") {
                strip_nodes(children);
            }
        }
    }
    if let Some(children) = doc.get_mut("children") {
        strip_nodes(children);
    }
    if let Some(agents) = doc.get_mut("agents").and_then(Value::as_array_mut) {
        for agent in agents {
            if let Some(config) = agent.get_mut("config").and_then(Value::as_object_mut) {
                config.remove("password");
            }
        }
    }
}

fn normalize_connections(data: Value) -> Result<Value, NormalizeError> {
    let mut doc = normalize_versioned::<ConnectionStore>(data)?;
    strip_connection_passwords(&mut doc);
    Ok(doc)
}

/// `embedded_servers.json`: v1 files may carry plaintext FTP / HTTP Basic
/// passwords; v2 (#3514) keeps them in the credential store. Migrating a
/// document forward is exactly removing them — the same `password` keys the
/// store's own writer removes — so the result is always a v2 document. The
/// passwords themselves are read separately ([`embedded_server_secrets`]).
fn normalize_embedded_servers(data: Value) -> Result<Value, NormalizeError> {
    let mut doc = normalize_plain::<EmbeddedServerStore>(data)?;
    remove_password_keys(&mut doc);
    if let Some(obj) = doc.as_object_mut() {
        obj.insert(
            "version".to_string(),
            Value::String(EmbeddedServerStore::CURRENT_VERSION.to_string()),
        );
    }
    Ok(doc)
}

/// The plaintext passwords in a (v1) `embedded_servers.json` document, keyed
/// as the embedded-server manager keeps them in the credential store.
fn embedded_server_secrets(doc: &Value) -> Vec<LegacySecret> {
    let Ok(mut store) = serde_json::from_value::<EmbeddedServerStore>(doc.clone()) else {
        return Vec::new();
    };
    let mut secrets = Vec::new();
    for config in &mut store.servers {
        for (slot, value) in take_passwords(config) {
            secrets.push(LegacySecret {
                item_id: config.id.clone(),
                key: credential_key(&config.id, slot),
                value,
            });
        }
    }
    secrets
}

/// `automations.json`: the migration's `migratedFrom` block describes this
/// machine's legacy files, so it never travels in a backup. A restored store
/// without it adopts the legacy files as they are instead of merging them.
fn normalize_automations(data: Value) -> Result<Value, NormalizeError> {
    let mut doc = normalize_versioned::<AutomationStore>(data)?;
    if let Some(obj) = doc.as_object_mut() {
        obj.remove("migratedFrom");
    }
    Ok(doc)
}

/// Every section a backup can carry, in display order.
pub static SECTIONS: &[SectionSpec] = &[
    SectionSpec {
        id: "connections",
        label: "Connections",
        description: "Saved connections, folders and remote agents (no passwords).",
        file_name: "connections.json",
        current_version: <ConnectionStore as VersionedStore>::CURRENT_VERSION,
        shape: Shape::Connections,
        contains_secrets: false,
        integrity_sensitive: false,
        normalize: normalize_connections,
        legacy_secrets: None,
        default_doc: || to_doc(&ConnectionStore::default()),
    },
    SectionSpec {
        id: "namedCredentials",
        label: "Shared credentials",
        description: "Names of shared credentials used by several connections (the secrets \
                      themselves are in the credentials).",
        file_name: FILE_NAME,
        current_version: <NamedCredentialStore as VersionedStore>::CURRENT_VERSION,
        shape: Shape::List {
            field: "credentials",
        },
        contains_secrets: false,
        integrity_sensitive: false,
        normalize: normalize_versioned::<NamedCredentialStore>,
        legacy_secrets: None,
        default_doc: || to_doc(&NamedCredentialStore::default()),
    },
    SectionSpec {
        id: "settings",
        label: "Settings",
        description: "App settings, including custom themes and keyboard shortcuts.",
        file_name: "settings.json",
        current_version: <AppSettings as VersionedStore>::CURRENT_VERSION,
        shape: Shape::Settings,
        contains_secrets: false,
        integrity_sensitive: false,
        normalize: normalize_versioned::<AppSettings>,
        legacy_secrets: None,
        default_doc: || to_doc(&AppSettings::default()),
    },
    SectionSpec {
        id: "workspaces",
        label: "Workspaces",
        description: "Saved workspace layouts.",
        file_name: "workspaces.json",
        current_version: <WorkspaceStore as VersionedStore>::CURRENT_VERSION,
        shape: Shape::List {
            field: "workspaces",
        },
        contains_secrets: false,
        integrity_sensitive: false,
        normalize: normalize_versioned::<WorkspaceStore>,
        legacy_secrets: None,
        default_doc: || to_doc(&WorkspaceStore::default()),
    },
    SectionSpec {
        id: "automations",
        label: "Automations",
        description: "All automations.",
        file_name: AutomationStore::FILE_NAME,
        current_version: AutomationStore::CURRENT_VERSION,
        shape: Shape::List {
            field: "automations",
        },
        contains_secrets: false,
        integrity_sensitive: false,
        normalize: normalize_automations,
        legacy_secrets: None,
        default_doc: || to_doc(&AutomationStore::default()),
    },
    SectionSpec {
        id: "macros",
        label: "Macros",
        description: "Macros of older versions.",
        file_name: "macros.json",
        current_version: MacroStore::CURRENT_VERSION,
        shape: Shape::List { field: "macros" },
        contains_secrets: false,
        integrity_sensitive: false,
        normalize: normalize_versioned::<MacroStore>,
        legacy_secrets: None,
        default_doc: || to_doc(&MacroStore::default()),
    },
    SectionSpec {
        id: "workflows",
        label: "Workflows",
        description: "Workflows of older versions.",
        file_name: "workflows.json",
        current_version: <WorkflowStore as VersionedStore>::CURRENT_VERSION,
        shape: Shape::List { field: "workflows" },
        contains_secrets: false,
        integrity_sensitive: false,
        normalize: normalize_versioned::<WorkflowStore>,
        legacy_secrets: None,
        default_doc: || to_doc(&WorkflowStore::default()),
    },
    SectionSpec {
        id: "schedules",
        label: "Schedules",
        description: "Scheduled automation runs.",
        file_name: "schedules.json",
        current_version: <ScheduleStore as VersionedStore>::CURRENT_VERSION,
        shape: Shape::List { field: "schedules" },
        contains_secrets: false,
        integrity_sensitive: false,
        normalize: normalize_versioned::<ScheduleStore>,
        legacy_secrets: None,
        default_doc: || to_doc(&ScheduleStore::default()),
    },
    SectionSpec {
        id: "tunnels",
        label: "Tunnels",
        description: "SSH tunnel definitions.",
        file_name: "tunnels.json",
        current_version: TunnelStore::CURRENT_VERSION,
        shape: Shape::List { field: "tunnels" },
        contains_secrets: false,
        integrity_sensitive: false,
        normalize: normalize_versioned::<TunnelStore>,
        legacy_secrets: None,
        default_doc: || to_doc(&TunnelStore::default()),
    },
    SectionSpec {
        id: "embeddedServers",
        label: "Embedded servers",
        description:
            "Embedded HTTP/FTP/TFTP server definitions (passwords are in the credentials).",
        file_name: "embedded_servers.json",
        current_version: EmbeddedServerStore::CURRENT_VERSION,
        shape: Shape::List { field: "servers" },
        contains_secrets: false,
        integrity_sensitive: false,
        normalize: normalize_embedded_servers,
        legacy_secrets: Some(embedded_server_secrets),
        default_doc: || to_doc(&EmbeddedServerStore::default()),
    },
    SectionSpec {
        id: "wolDevices",
        label: "Wake-on-LAN devices",
        description: "Saved Wake-on-LAN devices.",
        file_name: "wol-devices.json",
        current_version: <WolDevicesFile as VersionedStore>::CURRENT_VERSION,
        shape: Shape::List { field: "devices" },
        contains_secrets: false,
        integrity_sensitive: false,
        normalize: normalize_versioned::<WolDevicesFile>,
        legacy_secrets: None,
        default_doc: || to_doc(&WolDevicesFile::default()),
    },
    SectionSpec {
        id: "httpMonitors",
        label: "HTTP monitors",
        description: "HTTP monitor definitions.",
        file_name: "http-monitors.json",
        current_version: <HttpMonitorsFile as VersionedStore>::CURRENT_VERSION,
        shape: Shape::List { field: "monitors" },
        contains_secrets: false,
        integrity_sensitive: false,
        normalize: normalize_versioned::<HttpMonitorsFile>,
        legacy_secrets: None,
        default_doc: || to_doc(&HttpMonitorsFile::default()),
    },
    SectionSpec {
        id: "networkToolHistory",
        label: "Network tool history",
        description: "Recorded ping, traceroute and port-scan runs.",
        file_name: "network-tool-history.json",
        current_version: <NetworkToolHistoryStore as VersionedStore>::CURRENT_VERSION,
        shape: Shape::List { field: "runs" },
        contains_secrets: false,
        integrity_sensitive: false,
        normalize: normalize_versioned::<NetworkToolHistoryStore>,
        legacy_secrets: None,
        default_doc: || to_doc(&NetworkToolHistoryStore::default()),
    },
    SectionSpec {
        id: "httpMonitorHistory",
        label: "HTTP monitor history",
        description: "Recorded HTTP monitor checks (status, response time).",
        file_name: "http-monitor-history.json",
        current_version: <HttpMonitorHistoryStore as VersionedStore>::CURRENT_VERSION,
        shape: Shape::List { field: "monitors" },
        contains_secrets: false,
        integrity_sensitive: false,
        normalize: normalize_versioned::<HttpMonitorHistoryStore>,
        legacy_secrets: None,
        default_doc: || to_doc(&HttpMonitorHistoryStore::default()),
    },
    SectionSpec {
        id: "fileBrowserBookmarks",
        label: "File browser bookmarks",
        description: "Directories bookmarked in the file browser, per connection.",
        file_name: "file-browser-bookmarks.json",
        current_version: <FileBookmarkStore as VersionedStore>::CURRENT_VERSION,
        shape: Shape::List { field: "bookmarks" },
        contains_secrets: false,
        integrity_sensitive: false,
        normalize: normalize_versioned::<FileBookmarkStore>,
        legacy_secrets: None,
        default_doc: || to_doc(&FileBookmarkStore::default()),
    },
    SectionSpec {
        id: "sshKnownHosts",
        label: "Trusted SSH host keys",
        description: "SSH host keys you chose to trust (only in an encrypted backup).",
        file_name: "ssh_known_hosts.json",
        current_version: TRUST_STORE_SCHEMA_VERSION,
        shape: Shape::TrustMap,
        contains_secrets: false,
        integrity_sensitive: true,
        normalize: normalize_trust_map,
        legacy_secrets: None,
        default_doc: || Value::Object(serde_json::Map::new()),
    },
    SectionSpec {
        id: "rdpKnownHosts",
        label: "Trusted RDP certificates",
        description: "RDP server certificates you chose to trust (only in an encrypted backup).",
        file_name: "rdp_known_hosts.json",
        current_version: TRUST_STORE_SCHEMA_VERSION,
        shape: Shape::TrustMap,
        contains_secrets: false,
        integrity_sensitive: true,
        normalize: normalize_trust_map,
        legacy_secrets: None,
        default_doc: || Value::Object(serde_json::Map::new()),
    },
];

/// One file in the config directory that holds the user's data (#9837).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DataFile {
    /// The file name in the config directory.
    pub file_name: &'static str,
    /// What the file holds, in the user's words.
    pub label: &'static str,
}

/// Label of the master-password credential vault file.
pub const SAVED_PASSWORDS_LABEL: &str = "Saved passwords (encrypted)";

/// The one list of the data files termiHub keeps in its config directory
/// (#9837): every [`SECTIONS`] store, the display details beside the trust
/// stores, and the master-password credential vault (`credentials.enc`).
///
/// Settings ▸ Stored data, Settings ▸ Portable mode and the portable config
/// migration all list and copy exactly these files, so a store added to the
/// backup reaches them too. Installed plugins are a directory, not a file, and
/// only travel in a backup.
pub fn data_files() -> Vec<DataFile> {
    let mut files = Vec::with_capacity(SECTIONS.len() + 3);
    for spec in SECTIONS {
        files.push(DataFile {
            file_name: spec.file_name,
            label: spec.label,
        });
        if let Some(details) = super::key_details::details_file_for(spec.id) {
            files.push(DataFile {
                file_name: details,
                label: details_label(spec.id),
            });
        }
        // The saved passwords belong next to the shared credentials that name them.
        if spec.id == "namedCredentials" {
            files.push(DataFile {
                file_name: crate::credential::manager::MASTER_PASSWORD_FILE_NAME,
                label: SAVED_PASSWORDS_LABEL,
            });
        }
    }
    files
}

fn details_label(section_id: &str) -> &'static str {
    match section_id {
        "sshKnownHosts" => "Trusted SSH host key details",
        "rdpKnownHosts" => "Trusted RDP certificate details",
        _ => "Trust details",
    }
}

/// Whether `file_name` is one of [`data_files`].
pub fn is_data_file(file_name: &str) -> bool {
    data_files().iter().any(|f| f.file_name == file_name)
}

/// Look up a section by id.
pub fn spec(id: &str) -> Option<&'static SectionSpec> {
    SECTIONS.iter().find(|s| s.id == id)
}

/// Look up a section by its store file name. Used to validate a staged
/// restore's manifest, so only known store files can ever be written.
pub fn spec_for_file(file_name: &str) -> Option<&'static SectionSpec> {
    SECTIONS.iter().find(|s| s.file_name == file_name)
}

/// The items of a (normalized) document, keyed by a unique id. Settings have
/// no items.
pub fn keyed_items(spec: &SectionSpec, doc: &Value) -> Result<Vec<(String, Value)>, String> {
    match spec.shape {
        Shape::Settings => Ok(Vec::new()),
        Shape::TrustMap => match doc {
            Value::Object(map) => Ok(map.iter().map(|(k, v)| (k.clone(), v.clone())).collect()),
            _ => Err("expected a JSON object".to_string()),
        },
        Shape::List { field } => {
            let items = match doc.get(field) {
                Some(Value::Array(items)) => items,
                Some(_) => {
                    return Err(format!("{field} is not a list", field = quote_name(&field)))
                }
                None => return Ok(Vec::new()),
            };
            items
                .iter()
                .enumerate()
                .map(|(i, item)| match item.get("id").and_then(Value::as_str) {
                    Some(id) => Ok((id.to_string(), item.clone())),
                    None => Err(format!(
                        "item {i} of {field} has no id",
                        field = quote_name(&field)
                    )),
                })
                .collect()
        }
        Shape::Connections => {
            let store: ConnectionStore =
                serde_json::from_value(doc.clone()).map_err(|e| e.to_string())?;
            let (connections, folders) = flatten_tree(&store.children, None);
            let mut out = Vec::new();
            for f in &folders {
                out.push((format!("folder:{}", f.id), to_doc(f)));
            }
            for c in &connections {
                out.push((format!("connection:{}", c.id), to_doc(c)));
            }
            for a in &store.agents {
                out.push((format!("agent:{}", a.id), to_doc(a)));
            }
            Ok(out)
        }
    }
}

/// At most this many differing items are named in a preview; the rest are
/// only counted ("and N more").
pub const CONFLICT_NAMES_CAP: usize = 10;

/// Item counts of a backup section compared with the current store.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Comparison {
    pub item_count: u32,
    pub current_count: u32,
    pub new_count: u32,
    pub conflict_count: u32,
    pub unchanged_count: u32,
    /// The first [`CONFLICT_NAMES_CAP`] differing items, by display name.
    pub conflict_names: Vec<String>,
}

impl Comparison {
    /// Count one differing item and name it while under the cap.
    pub fn add_conflict(&mut self, name: impl FnOnce() -> String) {
        self.conflict_count += 1;
        if self.conflict_names.len() < CONFLICT_NAMES_CAP {
            self.conflict_names.push(name());
        }
    }
}

/// What the user calls an item: its name (or label / title / path) when it
/// has one, else its id without the `connection:` style kind prefix.
fn item_display_name(key: &str, item: &Value) -> String {
    ["name", "label", "title", "path"]
        .iter()
        .find_map(|f| item.get(*f).and_then(Value::as_str))
        .filter(|n| !n.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            key.split_once(':')
                .filter(|(kind, _)| matches!(*kind, "folder" | "connection" | "agent"))
                .map_or(key, |(_, id)| id)
                .to_string()
        })
}

fn count(n: usize) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

/// Compare a normalized backup document against the normalized current one.
pub fn compare(spec: &SectionSpec, backup: &Value, current: &Value) -> Result<Comparison, String> {
    let backup_items = keyed_items(spec, backup)?;
    let current_items: HashMap<String, Value> = keyed_items(spec, current)?.into_iter().collect();
    let mut cmp = Comparison {
        item_count: count(backup_items.len()),
        current_count: count(current_items.len()),
        ..Comparison::default()
    };
    for (id, item) in &backup_items {
        match current_items.get(id) {
            None => cmp.new_count += 1,
            Some(existing) if existing == item => cmp.unchanged_count += 1,
            // A trust-store host whose backup keys are all trusted here already.
            Some(existing)
                if spec.shape == Shape::TrustMap && fingerprints_covered(item, existing) =>
            {
                cmp.unchanged_count += 1
            }
            Some(_) => cmp.add_conflict(|| match spec.shape {
                // A trust store is keyed by host: the key is the name.
                Shape::TrustMap => id.clone(),
                _ => item_display_name(id, item),
            }),
        }
    }
    Ok(cmp)
}

/// Merge `incoming` items into `current` by id: new ids are appended, shared
/// ids follow `strategy`. Order of the current items is preserved.
fn merge_by_id<T: Clone>(
    current: &mut Vec<T>,
    incoming: &[T],
    id_of: impl Fn(&T) -> &str,
    strategy: ConflictStrategy,
) {
    for item in incoming {
        match current.iter().position(|c| id_of(c) == id_of(item)) {
            Some(i) => {
                if strategy == ConflictStrategy::Overwrite {
                    current[i] = item.clone();
                }
            }
            None => current.push(item.clone()),
        }
    }
}

/// Merge a normalized backup document into the normalized current one.
pub fn merge(
    spec: &SectionSpec,
    current: Value,
    backup: &Value,
    strategy: ConflictStrategy,
) -> Result<Value, String> {
    match spec.shape {
        Shape::Settings => Err(format!("{} can only be replaced, not merged", spec.label)),
        Shape::TrustMap => {
            // Union by host; a host trusted here keeps exactly its current keys
            // whatever the strategy (see `Shape::TrustMap`).
            let Value::Object(mut merged) = current else {
                return Err("expected a JSON object".to_string());
            };
            let Value::Object(backup) = backup else {
                return Err("expected a JSON object".to_string());
            };
            for (host, fps) in backup {
                merged.entry(host.clone()).or_insert_with(|| fps.clone());
            }
            Ok(Value::Object(merged))
        }
        Shape::List { field } => {
            let mut doc = current;
            let current_list = match doc.get(field) {
                Some(Value::Array(items)) => items.clone(),
                Some(_) => {
                    return Err(format!("{field} is not a list", field = quote_name(&field)))
                }
                None => Vec::new(),
            };
            let backup_list = match backup.get(field) {
                Some(Value::Array(items)) => items.clone(),
                Some(_) => {
                    return Err(format!("{field} is not a list", field = quote_name(&field)))
                }
                None => Vec::new(),
            };
            let mut merged = current_list;
            merge_by_id(
                &mut merged,
                &backup_list,
                |v| v.get("id").and_then(Value::as_str).unwrap_or_default(),
                strategy,
            );
            let obj = doc
                .as_object_mut()
                .ok_or_else(|| "expected a JSON object".to_string())?;
            obj.insert(field.to_string(), Value::Array(merged));
            Ok(doc)
        }
        Shape::Connections => {
            let current: ConnectionStore =
                serde_json::from_value(current).map_err(|e| e.to_string())?;
            let backup: ConnectionStore =
                serde_json::from_value(backup.clone()).map_err(|e| e.to_string())?;
            let (mut connections, mut folders) = flatten_tree(&current.children, None);
            let (backup_connections, backup_folders) = flatten_tree(&backup.children, None);
            merge_by_id(&mut folders, &backup_folders, |f| &f.id, strategy);
            merge_by_id(&mut connections, &backup_connections, |c| &c.id, strategy);
            let mut agents: Vec<SavedRemoteAgent> = current.agents;
            merge_by_id(&mut agents, &backup.agents, |a| &a.id, strategy);
            let merged = ConnectionStore {
                version: <ConnectionStore as VersionedStore>::CURRENT_VERSION.to_string(),
                children: build_tree(&connections, &folders),
                agents,
                extra: current.extra,
            };
            serde_json::to_value(&merged).map_err(|e| e.to_string())
        }
    }
}

/// For a restore of services: an entry the backup has no host for keeps the one
/// this machine stores (#6028). A backup from before the host was stored must
/// not move a server that is set to an agent to this computer.
pub fn keep_current_hosts(spec: &SectionSpec, doc: &mut Value, current: &Value) {
    let Shape::List { field } = spec.shape else {
        return;
    };
    if !HOSTED_SECTIONS.contains(&spec.id) {
        return;
    }
    let (Some(items), Some(current)) = (
        doc.get_mut(field).and_then(Value::as_array_mut),
        current.get(field).and_then(Value::as_array),
    ) else {
        return;
    };
    for item in items {
        let stored = current
            .iter()
            .find(|c| c.get("id").is_some() && c.get("id") == item.get("id"))
            .and_then(|c| c.get("host"));
        if let (Some(item), Some(host)) = (item.as_object_mut(), stored) {
            item.entry("host").or_insert_with(|| host.clone());
        }
    }
}

/// The sections whose entries say which machine they run on.
const HOSTED_SECTIONS: &[&str] = &["tunnels", "embeddedServers", "httpMonitors"];

/// For a settings replace: keep this machine's credential-storage keys, the
/// permissions given on it and its own records ([`MACHINE_ONLY_SETTINGS_KEYS`]).
pub fn preserve_local_settings(backup: &mut Value, current: Option<&Value>) {
    let Some(obj) = backup.as_object_mut() else {
        return;
    };
    for key in LOCAL_SETTINGS_KEYS
        .iter()
        .chain(LOCAL_PERMISSION_KEYS)
        .chain(MACHINE_ONLY_SETTINGS_KEYS)
    {
        match current.and_then(|c| c.get(*key)) {
            Some(value) => {
                obj.insert((*key).to_string(), value.clone());
            }
            None => {
                obj.remove(*key);
            }
        }
    }
}

/// What a restore of `backup` leaves out to keep this machine's permissions, for the
/// preview. Always says that they stay; names what the backup would have allowed and
/// where the user gets it back: switches in Settings, allowed items by confirming them
/// again (#7956). The notes sit in a dialog with no such controls, so they never say
/// "here".
fn kept_permissions(backup: &Value) -> Vec<String> {
    let count = |key: &str| {
        backup
            .get(key)
            .and_then(Value::as_array)
            .map_or(0, Vec::len)
    };
    let on = |key: &str| backup.get(key).and_then(Value::as_bool) == Some(true);
    let mut notes = vec![
        "What may run on this computer stays as it is: experimental features, JavaScript \
         plugins, running local programs, the allowed programs and script files, and confirmed \
         workspace commands."
            .to_string(),
    ];
    let switches: Vec<&str> = [
        ("experimentalFeaturesEnabled", "experimental features"),
        ("frontendPluginsEnabled", "JavaScript plugins"),
        ("workflowLocalProcessEnabled", "running local programs"),
    ]
    .into_iter()
    .filter(|(key, _)| on(key))
    .map(|(_, what)| what)
    .collect();
    if !switches.is_empty() {
        notes.push(format!(
            "Turned on in the backup but not restored: {}. Turn them on in Settings if you \
             need them.",
            switches.join(", ")
        ));
    }
    let mut allowed = Vec::new();
    for (key, what) in [
        ("workflowLocalProcessAllowlist", "allowed program"),
        ("workflowScriptSourceAllowlist", "allowed script file"),
        ("workspaceImportAllowlist", "confirmed workspace command"),
    ] {
        match count(key) {
            0 => {}
            1 => allowed.push(format!("1 {what}")),
            n => allowed.push(format!("{n} {what}s")),
        }
    }
    if !allowed.is_empty() {
        notes.push(format!(
            "Not restored: {}. You confirm each one again on this computer before it runs.",
            allowed.join(", ")
        ));
    }
    notes
}

/// How many automations of `doc` have a "Run local process" step.
fn automations_with_local_programs(doc: &Value) -> usize {
    fn has(value: &Value) -> bool {
        match value {
            Value::Object(map) => {
                map.get("kind").and_then(Value::as_str) == Some("run-local-process")
                    || map.values().any(has)
            }
            Value::Array(items) => items.iter().any(has),
            _ => false,
        }
    }
    doc.get("automations")
        .and_then(Value::as_array)
        .map_or(0, |list| list.iter().filter(|a| has(&a["steps"])).count())
}

/// What the user should know about the keyboard shortcuts of a settings backup
/// made on another platform (#8935): on the next start Cmd and Ctrl are
/// converted and what this computer cannot use is skipped and listed.
pub fn keybinding_notes(spec: &SectionSpec, backup: &Value, platform: Option<&str>) -> Vec<String> {
    let has_overrides = backup
        .get("keybindingOverrides")
        .and_then(Value::as_array)
        .is_some_and(|a| !a.is_empty());
    let Some(platform) = platform else {
        return Vec::new();
    };
    if spec.shape != Shape::Settings || !has_overrides {
        return Vec::new();
    }
    let here_mac = super::current_platform() == "mac";
    if (platform == "mac") == here_mac {
        return Vec::new();
    }
    let (made_on, from, to) = match (platform, here_mac) {
        ("mac", _) => ("a Mac", "Cmd", "Ctrl"),
        ("windows", _) => ("Windows", "Ctrl", "Cmd"),
        _ => ("Linux", "Ctrl", "Cmd"),
    };
    vec![format!(
        "The keyboard shortcuts were set on {made_on}. When termiHub starts again, {from} \
         becomes {to}, and shortcuts this computer can't use are skipped and listed."
    )]
}

/// What the user should know about permissions before restoring a section (#6018).
pub fn permission_notes(spec: &SectionSpec, backup: &Value) -> Vec<String> {
    if spec.shape == Shape::Settings {
        return kept_permissions(backup);
    }
    if spec.id == "automations" && automations_with_local_programs(backup) > 0 {
        return vec![
            "Restored automations ask before they first run a local program, with the exact \
             command. The ones you made here that are the same in the backup do not."
                .to_string(),
        ];
    }
    Vec::new()
}

/// The current store's state on disk.
pub enum CurrentDoc {
    /// The file does not exist yet — the store is empty.
    Missing,
    /// The normalized current document.
    Present(Value),
    /// The file is unreadable or invalid (the app has reset / backed it up).
    Unreadable(String),
    /// The file was written by a newer termiHub; it must not be overwritten.
    Newer { found: u32, supported: u32 },
}

/// Read and normalize a section's current store file from `config_dir`.
pub fn read_current(spec: &SectionSpec, config_dir: &Path) -> CurrentDoc {
    let path = config_dir.join(spec.file_name);
    // A trust store's format version lives in a sidecar, not the document
    // (#2745): a newer one must never be read as this build's format or
    // restored over.
    if spec.shape == Shape::TrustMap {
        match trust_store_file::on_disk_format_version(&path) {
            Ok(found) if found > spec.current_version => {
                return CurrentDoc::Newer {
                    found,
                    supported: spec.current_version,
                }
            }
            Ok(_) => {}
            Err(detail) => return CurrentDoc::Unreadable(detail),
        }
    }
    let raw = match std::fs::read_to_string(&path) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return CurrentDoc::Missing,
        Err(e) => return CurrentDoc::Unreadable(e.to_string()),
    };
    let value: Value = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(e) => return CurrentDoc::Unreadable(e.to_string()),
    };
    match spec.normalize(value) {
        Ok(doc) => CurrentDoc::Present(doc),
        Err(NormalizeError::Newer { found, supported }) => CurrentDoc::Newer { found, supported },
        Err(NormalizeError::Invalid(detail)) => CurrentDoc::Unreadable(detail),
    }
}

/// The legacy plaintext passwords still in a section's current store file
/// (e.g. embedded-server passwords whose move into a locked credential store
/// is pending, #3514). Empty when the file is missing or unreadable.
pub fn read_current_legacy_secrets(spec: &SectionSpec, config_dir: &Path) -> Vec<LegacySecret> {
    if spec.legacy_secrets.is_none() {
        return Vec::new();
    }
    let Ok(raw) = std::fs::read_to_string(config_dir.join(spec.file_name)) else {
        return Vec::new();
    };
    let raw = Zeroizing::new(raw);
    serde_json::from_str::<Value>(&raw)
        .map(|doc| LegacySecret::read(spec, &doc))
        .unwrap_or_default()
}
