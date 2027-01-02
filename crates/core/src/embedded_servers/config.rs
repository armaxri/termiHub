use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};

use serde::{Deserialize, Serialize};

use super::activity::ServerActivity;
use crate::service::ServiceStatus;
use crate::util::entry_extra::{EntryExtra, StoreEntry};
use crate::util::list_folders::{FolderedEntry, ListFolder};
use crate::util::service_cause::ServiceCause;
use crate::util::service_host::ServiceHost;

/// Protocol type for an embedded server.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum ServerType {
    Http,
    Ftp,
    Tftp,
}

/// Authentication configuration for FTP servers.
///
/// The `password` is only carried in memory and over IPC / the agent RPC: the
/// desktop keeps it in the credential store and never writes it to
/// `embedded_servers.json` (#3514). It is `#[serde(default)]` so a persisted
/// config — which omits it — still parses. `Debug` redacts it.
#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum FtpAuth {
    Anonymous,
    Credentials {
        username: String,
        #[serde(default)]
        password: String,
    },
}

impl std::fmt::Debug for FtpAuth {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FtpAuth::Anonymous => f.write_str("Anonymous"),
            FtpAuth::Credentials { username, password } => f
                .debug_struct("Credentials")
                .field("username", username)
                .field("password", &redacted(password))
                .finish(),
        }
    }
}

/// Placeholder printed instead of a secret by the redacting `Debug` impls.
fn redacted(secret: &str) -> &'static str {
    if secret.is_empty() {
        "<empty>"
    } else {
        "<redacted>"
    }
}

/// Optional HTTP Basic authentication credentials for an embedded HTTP server.
///
/// When present on an HTTP server's [`EmbeddedServerConfig`], the server
/// challenges every request with `401 Unauthorized` +
/// `WWW-Authenticate: Basic` until a matching `Authorization: Basic` header is
/// supplied. Absent (`http_auth: None`) the server serves unauthenticated,
/// exactly as before this field existed.
///
/// Like [`FtpAuth`], the `password` lives in the desktop's credential store and
/// is never persisted to `embedded_servers.json` (#3514); `Debug` redacts it.
#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct HttpBasicAuth {
    pub username: String,
    #[serde(default)]
    pub password: String,
}

impl std::fmt::Debug for HttpBasicAuth {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HttpBasicAuth")
            .field("username", &self.username)
            .field("password", &redacted(&self.password))
            .finish()
    }
}

/// Configuration for a single embedded server.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct EmbeddedServerConfig {
    /// Unique server identifier.
    pub id: String,
    /// User-friendly name.
    pub name: String,
    /// Optional short description the user wrote (#5770), shown muted under
    /// the name in the sidebar. Absent when unset, so older files round-trip
    /// unchanged.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
    /// Protocol type.
    pub server_type: ServerType,
    /// Root directory to serve files from.
    pub root_directory: String,
    /// Bind address (e.g. "127.0.0.1" or "0.0.0.0").
    pub bind_host: String,
    /// Port to listen on.
    pub port: u16,
    /// Start automatically when termiHub launches.
    #[serde(default)]
    pub auto_start: bool,
    /// Disable file uploads/writes.
    #[serde(default)]
    pub read_only: bool,
    /// Show directory listing (HTTP only).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub directory_listing: Option<bool>,
    /// Authentication for FTP servers.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub ftp_auth: Option<FtpAuth>,
    /// Optional HTTP Basic authentication (HTTP only).
    ///
    /// `None` (the default, and the shape of every config written before this
    /// field existed) serves the directory unauthenticated exactly as before;
    /// `Some(_)` protects it behind a Basic-auth challenge.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub http_auth: Option<HttpBasicAuth>,
    /// Maximum size, in bytes, of a single file transfer.
    ///
    /// Currently enforced by the TFTP server (which is unauthenticated by
    /// design) to bound the memory/disk an anonymous client can consume in one
    /// transfer. `None` falls back to the server's built-in default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "number"))]
    pub max_transfer_bytes: Option<u64>,
    /// Maximum number of concurrent sessions (FTP and HTTP, #4292,
    /// #4399).
    ///
    /// For FTP a session is a control connection, which runs its own libunftp
    /// server behind the relay; a connection beyond the cap is answered with
    /// `421` and closed. For HTTP a session is a TCP connection; a connection
    /// beyond the cap is answered with `503` and closed. Either way the cap
    /// bounds the sockets and tasks an unauthenticated client can make the
    /// server hold. `None` falls back to the server's built-in default of 32;
    /// `0` is treated as 1. Not used by TFTP, which caps its transfers itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "number"))]
    pub max_concurrent_sessions: Option<u32>,
    /// The machine this server runs on (#6028): absent is this computer. Kept
    /// verbatim when this build cannot read it, and the server is then not
    /// started at all. The desktop's own field: an agent is not sent it.
    #[serde(default, skip_serializing_if = "ServiceHost::is_absent")]
    #[cfg_attr(test, ts(optional, type = "import(\"./RunLocation\").RunLocation"))]
    pub host: ServiceHost,
    /// Shared from the file browser for this session only (#6028, slice 12): it
    /// is forgotten, with its passwords, when termiHub starts again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub temporary: bool,
    /// The folder of the Services list's file servers it is in (#9278);
    /// absent at the top level. Only the folder commands change it: a save
    /// keeps the stored one. The desktop's own field: an agent ignores it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub folder_id: Option<String>,
    /// Unknown fields of this entry in `embedded_servers.json`, kept verbatim
    /// so an older build's save does not erase them (#3951). Not part of the
    /// generated TS type; see [`crate::util::entry_extra`].
    #[serde(flatten, default)]
    #[cfg_attr(test, ts(skip))]
    pub extra: EntryExtra,
}

/// Default cap on concurrent sessions when a config sets no
/// `max_concurrent_sessions` (#4292, #4399). In line with the TFTP
/// transfer cap.
pub(super) const DEFAULT_MAX_CONCURRENT_SESSIONS: usize = 32;

impl EmbeddedServerConfig {
    /// The effective concurrent-session cap: `max_concurrent_sessions`, or
    /// [`DEFAULT_MAX_CONCURRENT_SESSIONS`] when unset, and at least one.
    pub(super) fn session_cap(&self) -> usize {
        self.max_concurrent_sessions
            .map_or(DEFAULT_MAX_CONCURRENT_SESSIONS, |cap| cap as usize)
            .max(1)
    }
}

impl FolderedEntry for EmbeddedServerConfig {
    fn foldered_id(&self) -> &str {
        &self.id
    }
    fn folder_id(&self) -> Option<&str> {
        self.folder_id.as_deref()
    }
    fn set_folder_id(&mut self, folder_id: Option<String>) {
        self.folder_id = folder_id;
    }
}

impl StoreEntry for EmbeddedServerConfig {
    fn entry_id(&self) -> &str {
        &self.id
    }
    fn entry_extra_mut(&mut self) -> &mut EntryExtra {
        &mut self.extra
    }
}

/// Current status of an embedded server.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum ServerStatus {
    Stopped,
    /// Will start by itself when its agent is connected or the credential
    /// store is unlocked (#6028). Desktop only: an agent never reports it.
    Waiting,
    Starting,
    Running,
    Stopping,
    Error,
    /// Its agent is offline or does not answer: it may still run there (#6028).
    /// Desktop only.
    NotReachable,
}

impl ServerStatus {
    /// Project a generic [`ServiceStatus`] lifecycle onto the embedded-server
    /// `(ServerStatus, error)` representation.
    ///
    /// The embedded servers live behind the core [`Service`] trait, whose
    /// lifecycle is [`ServiceStatus`], but the desktop→frontend projection (and
    /// the persisted [`ServerState`]) speak [`ServerStatus`] plus a separate
    /// `error` string. The two enums therefore model one lifecycle in two shapes
    /// and must keep their distinct serialized forms (agent RPC's adjacently
    /// tagged `{ "state": … }` vs the frontend's plain string). This is the
    /// single source of truth for the variant relationship between them, so it is
    /// no longer hand-maintained at each transition site:
    ///
    /// | [`ServiceStatus`]        | [`ServerStatus`] | `error`         |
    /// | ------------------------ | ---------------- | --------------- |
    /// | `Stopped`                | `Stopped`        | `None`          |
    /// | `Starting`               | `Starting`       | `None`          |
    /// | `Running`                | `Running`        | `None`          |
    /// | `Stopping`               | `Stopping`       | `None`          |
    /// | `Failed(reason)`         | `Error`          | `Some(reason)`  |
    ///
    /// [`Service`]: crate::service::Service
    /// [`ServerState`]: crate::embedded_servers::config::ServerState
    pub fn from_service_status(status: &ServiceStatus) -> (ServerStatus, Option<String>) {
        match status {
            ServiceStatus::Stopped => (ServerStatus::Stopped, None),
            ServiceStatus::Starting => (ServerStatus::Starting, None),
            ServiceStatus::Running => (ServerStatus::Running, None),
            ServiceStatus::Stopping => (ServerStatus::Stopping, None),
            ServiceStatus::Failed(reason) => (ServerStatus::Error, Some(reason.clone())),
        }
    }
}

/// Live traffic statistics for an active server.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct ServerStats {
    #[cfg_attr(test, ts(type = "number"))]
    pub active_connections: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub total_connections: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub bytes_sent: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub bytes_received: u64,
}

/// Combined runtime state for a server (returned to the frontend).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct ServerState {
    pub server_id: String,
    pub status: ServerStatus,
    /// Why it failed, or what a waiting, stopping or not reachable one is
    /// waiting for (#6028).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub error: Option<String>,
    /// What the row can offer about it (#6063). Desktop only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub cause: Option<ServiceCause>,
    pub stats: ServerStats,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub started_at: Option<String>,
    /// While it runs: the `host:port` its listener really listens on, which a
    /// save that waits for a restart does not change (#6774).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub bound_address: Option<String>,
    /// While it runs: its saved settings differ from the ones it runs with, and
    /// apply when it restarts (#6774). Desktop only.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub restart_pending: bool,
    /// While it waits: until when, in epoch milliseconds, so the row formats the
    /// time itself; after that, it is not started (#6892). Older builds send none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(type = "number", optional))]
    pub waits_until_ms: Option<i64>,
    /// When its port is taken where it runs: a port free there, which that
    /// agent (#9051) or this computer (#10147) found by probing, for the row's
    /// Use-port remedy. Desktop only; older agents find none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub free_port: Option<u16>,
}

/// Top-level schema for the embedded_servers.json file.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EmbeddedServerStore {
    /// Schema version. A file written before versioning has none; it is read
    /// as the legacy v1 (which may still carry plaintext passwords).
    #[serde(default = "legacy_version")]
    pub version: String,
    pub servers: Vec<EmbeddedServerConfig>,
    /// The user has put the servers in an order of their own (#9278): the list
    /// shows them in stored order. A file from before that shows them by name,
    /// as the sidebar always did, until the user first moves one.
    #[serde(
        rename = "userOrder",
        default,
        skip_serializing_if = "std::ops::Not::not"
    )]
    pub user_order: bool,
    /// The folders of the Services list's file servers (#9278), in sibling
    /// order. A file from before folders has none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub folders: Vec<ListFolder>,
    /// Unknown top-level fields, carried through a load/save round trip
    /// verbatim so an older build never drops what a newer one wrote (#3946).
    #[serde(flatten, default)]
    pub extra: serde_json::Map<String, serde_json::Value>,
}

fn legacy_version() -> String {
    EmbeddedServerStore::LEGACY_PLAINTEXT_VERSION.to_string()
}

impl EmbeddedServerStore {
    /// The schema version this build reads and writes. The single source of
    /// truth for the store's version: the default document and the unified
    /// backup both take it from here, so a bump is picked up
    /// everywhere at once.
    ///
    /// Version 2 (#3514): FTP / HTTP Basic passwords are kept in the credential
    /// store and never written to the file.
    pub const CURRENT_VERSION: u32 = 2;

    /// The schema version whose files may still carry plaintext FTP / HTTP
    /// Basic passwords (before #3514).
    pub const LEGACY_PLAINTEXT_VERSION: u32 = 1;
}

impl Default for EmbeddedServerStore {
    fn default() -> Self {
        Self {
            version: Self::CURRENT_VERSION.to_string(),
            servers: Vec::new(),
            user_order: false,
            folders: Vec::new(),
            extra: serde_json::Map::new(),
        }
    }
}

/// Called when a server goes from nobody connected to someone connected, or
/// back (see [`AtomicServerStats::on_occupancy_change`]).
pub type OccupancyListener = Box<dyn Fn() + Send + Sync>;

/// Atomic counters shared between a running server and its manager entry.
pub struct AtomicServerStats {
    pub active_connections: AtomicU64,
    pub total_connections: AtomicU64,
    pub bytes_sent: AtomicU64,
    pub bytes_received: AtomicU64,
    /// Per-request access log + detailed stats. Owned by
    /// the service across restarts; the counters above are per run.
    pub activity: Arc<ServerActivity>,
    /// Told when [`connection_opened`](Self::connection_opened) /
    /// [`connection_closed`](Self::connection_closed) cross zero, so the host
    /// can show at once that the last client left (#6429).
    occupancy: OnceLock<OccupancyListener>,
}

impl std::fmt::Debug for AtomicServerStats {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AtomicServerStats")
            .field("active_connections", &self.active_connections)
            .field("total_connections", &self.total_connections)
            .field("bytes_sent", &self.bytes_sent)
            .field("bytes_received", &self.bytes_received)
            .field("activity", &self.activity)
            .field("occupancy", &self.occupancy.get().is_some())
            .finish()
    }
}

impl AtomicServerStats {
    /// Create a new zeroed stats instance (with a fresh activity log) wrapped
    /// in an Arc.
    pub fn new() -> Arc<Self> {
        Self::with_activity(ServerActivity::new())
    }

    /// Create zeroed per-run counters that record into an existing, longer-lived
    /// `activity` log (so the access log survives a stop/start).
    pub fn with_activity(activity: Arc<ServerActivity>) -> Arc<Self> {
        Arc::new(Self {
            active_connections: AtomicU64::new(0),
            total_connections: AtomicU64::new(0),
            bytes_sent: AtomicU64::new(0),
            bytes_received: AtomicU64::new(0),
            activity,
            occupancy: OnceLock::new(),
        })
    }

    /// Call `listener` whenever the server goes from nobody connected to
    /// someone connected, or back to nobody. Only the first listener is kept.
    ///
    /// Without it a host only learns the count on its next periodic poll, so a
    /// stop pressed right after a download could still see the finished client
    /// as connected (#6429).
    pub fn on_occupancy_change(&self, listener: OccupancyListener) {
        let _ = self.occupancy.set(listener);
    }

    /// Count a client connection (or TFTP transfer) that just began.
    pub fn connection_opened(&self) {
        self.total_connections.fetch_add(1, Ordering::Relaxed);
        if self.active_connections.fetch_add(1, Ordering::AcqRel) == 0 {
            self.notify_occupancy();
        }
    }

    /// Count a client connection (or TFTP transfer) that just ended.
    pub fn connection_closed(&self) {
        if self.active_connections.fetch_sub(1, Ordering::AcqRel) == 1 {
            self.notify_occupancy();
        }
    }

    fn notify_occupancy(&self) {
        if let Some(listener) = self.occupancy.get() {
            listener();
        }
    }

    /// Read the current values into a serialisable snapshot.
    pub fn snapshot(&self) -> ServerStats {
        ServerStats {
            active_connections: self.active_connections.load(Ordering::Relaxed),
            total_connections: self.total_connections.load(Ordering::Relaxed),
            bytes_sent: self.bytes_sent.load(Ordering::Relaxed),
            bytes_received: self.bytes_received.load(Ordering::Relaxed),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// #6429: the host is told when the first client arrives and when the last
    /// one leaves — not on every connection in between.
    #[test]
    fn occupancy_listener_fires_only_when_crossing_zero() {
        use std::sync::atomic::AtomicUsize;
        let stats = AtomicServerStats::new();
        let calls = Arc::new(AtomicUsize::new(0));
        let seen = Arc::clone(&calls);
        stats.on_occupancy_change(Box::new(move || {
            seen.fetch_add(1, Ordering::SeqCst);
        }));

        stats.connection_opened();
        assert_eq!(calls.load(Ordering::SeqCst), 1, "first client arrived");
        stats.connection_opened();
        stats.connection_closed();
        assert_eq!(
            calls.load(Ordering::SeqCst),
            1,
            "someone is still connected"
        );
        stats.connection_closed();
        assert_eq!(calls.load(Ordering::SeqCst), 2, "the last client left");

        let snap = stats.snapshot();
        assert_eq!(snap.active_connections, 0);
        assert_eq!(snap.total_connections, 2);
    }

    #[test]
    fn connections_count_without_a_listener() {
        let stats = AtomicServerStats::new();
        stats.connection_opened();
        assert_eq!(stats.snapshot().active_connections, 1);
        stats.connection_closed();
        assert_eq!(stats.snapshot().active_connections, 0);
    }

    /// #5770: the description is optional and backward compatible.
    #[test]
    fn embedded_server_description_is_optional_and_round_trips() {
        let json = r#"{"id":"s","name":"docs","serverType":"http","rootDirectory":"/tmp",
            "bindHost":"127.0.0.1","port":8080}"#;
        let mut config: EmbeddedServerConfig = serde_json::from_str(json).unwrap();
        assert_eq!(config.description, None);
        assert!(!serde_json::to_string(&config)
            .unwrap()
            .contains("description"));

        config.description = Some("Firmware for the lab".to_string());
        let back: EmbeddedServerConfig =
            serde_json::from_str(&serde_json::to_string(&config).unwrap()).unwrap();
        assert_eq!(back.description.as_deref(), Some("Firmware for the lab"));
    }

    #[test]
    fn embedded_server_config_serde_round_trip() {
        let config = EmbeddedServerConfig {
            temporary: false,
            description: None,
            id: "srv-1".to_string(),
            name: "Test HTTP".to_string(),
            server_type: ServerType::Http,
            root_directory: "/tmp".to_string(),
            bind_host: "127.0.0.1".to_string(),
            port: 8080,
            auto_start: false,
            read_only: true,
            directory_listing: Some(true),
            ftp_auth: None,
            http_auth: None,
            max_transfer_bytes: None,
            max_concurrent_sessions: None,
            folder_id: None,
            host: Default::default(),
            extra: Default::default(),
        };
        let json = serde_json::to_string(&config).unwrap();
        let de: EmbeddedServerConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(de.id, "srv-1");
        assert_eq!(de.server_type, ServerType::Http);
        assert!(de.read_only);
        assert_eq!(de.directory_listing, Some(true));
        assert!(de.ftp_auth.is_none());
    }

    #[test]
    fn ftp_auth_anonymous_serde() {
        let auth = FtpAuth::Anonymous;
        let json = serde_json::to_string(&auth).unwrap();
        let de: FtpAuth = serde_json::from_str(&json).unwrap();
        assert_eq!(de, FtpAuth::Anonymous);
    }

    #[test]
    fn ftp_auth_credentials_serde() {
        let auth = FtpAuth::Credentials {
            username: "admin".to_string(),
            password: "secret".to_string(),
        };
        let json = serde_json::to_string(&auth).unwrap();
        let de: FtpAuth = serde_json::from_str(&json).unwrap();
        assert_eq!(de, auth);
    }

    #[test]
    fn server_store_default_is_empty() {
        let store = EmbeddedServerStore::default();
        assert_eq!(
            store.version,
            EmbeddedServerStore::CURRENT_VERSION.to_string()
        );
        assert!(store.servers.is_empty());
    }

    /// A persisted (#3514) config omits the password; it must still parse, with
    /// an empty password the desktop fills from the credential store.
    #[test]
    fn auth_without_password_field_parses_as_empty() {
        let ftp: FtpAuth =
            serde_json::from_str(r#"{"type":"credentials","username":"admin"}"#).unwrap();
        assert_eq!(
            ftp,
            FtpAuth::Credentials {
                username: "admin".to_string(),
                password: String::new(),
            }
        );
        let http: HttpBasicAuth = serde_json::from_str(r#"{"username":"u"}"#).unwrap();
        assert_eq!(http.password, "");
    }

    /// `Debug` must never print a password (it reaches tracing via `?config`).
    #[test]
    fn debug_redacts_passwords() {
        let ftp = FtpAuth::Credentials {
            username: "admin".to_string(),
            password: "hunter2".to_string(),
        };
        let http = HttpBasicAuth {
            username: "u".to_string(),
            password: "s3cret".to_string(),
        };
        let out = format!("{ftp:?} {http:?}");
        assert!(!out.contains("hunter2") && !out.contains("s3cret"), "{out}");
        assert!(out.contains("admin") && out.contains("<redacted>"), "{out}");
    }

    #[test]
    fn server_status_wire_form_is_plain_camel_case_strings() {
        // The frontend/persisted projection is a plain string, distinct from the
        // agent-RPC ServiceStatus adjacently-tagged object. Lock every variant.
        for (status, wire) in [
            (ServerStatus::Stopped, "\"stopped\""),
            (ServerStatus::Waiting, "\"waiting\""),
            (ServerStatus::NotReachable, "\"notReachable\""),
            (ServerStatus::Starting, "\"starting\""),
            (ServerStatus::Running, "\"running\""),
            (ServerStatus::Stopping, "\"stopping\""),
            (ServerStatus::Error, "\"error\""),
        ] {
            assert_eq!(serde_json::to_string(&status).unwrap(), wire);
            let back: ServerStatus = serde_json::from_str(wire).unwrap();
            assert_eq!(back, status);
        }
    }

    #[test]
    fn from_service_status_covers_every_variant() {
        assert_eq!(
            ServerStatus::from_service_status(&ServiceStatus::Stopped),
            (ServerStatus::Stopped, None)
        );
        assert_eq!(
            ServerStatus::from_service_status(&ServiceStatus::Starting),
            (ServerStatus::Starting, None)
        );
        assert_eq!(
            ServerStatus::from_service_status(&ServiceStatus::Running),
            (ServerStatus::Running, None)
        );
        assert_eq!(
            ServerStatus::from_service_status(&ServiceStatus::Stopping),
            (ServerStatus::Stopping, None)
        );
        assert_eq!(
            ServerStatus::from_service_status(&ServiceStatus::Failed("boom".to_string())),
            (ServerStatus::Error, Some("boom".to_string()))
        );
    }

    #[test]
    fn atomic_stats_snapshot() {
        let stats = AtomicServerStats::new();
        stats.total_connections.fetch_add(5, Ordering::Relaxed);
        stats.bytes_sent.fetch_add(1024, Ordering::Relaxed);
        let snap = stats.snapshot();
        assert_eq!(snap.total_connections, 5);
        assert_eq!(snap.bytes_sent, 1024);
    }
}
