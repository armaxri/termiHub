//! Embedded server lifted onto the core [`Service`] trait.
//!
//! # S2 relocation — embedded servers on the core `Service` trait (#2154, #2192)
//!
//! Following the HTTP-monitor pilot (#2157/#2172), each embedded HTTP/FTP/TFTP
//! server is an [`EmbeddedServerService`] implementing the core
//! [`Service`] trait (the S1 substrate from #2148). A
//! server's lifecycle — spawn its listener thread, confirm the bind, track live
//! stats, stop — is owned by the service, which emits status transitions as
//! [`ServiceEvent`]s on the core-owned
//! [`EventChannel`] instead of a host-specific
//! emitter. The desktop host bridges that channel to the existing
//! `embedded-server-status-changed` Tauri event, and the agent bridges it to its
//! RPC event stream, so both hosts run the same implementation unchanged.
//!
//! Decoupling the servers from `AppHandle` (#2154) is what let the *same* service
//! run on the desktop **or** a remote agent; #2192 relocated the implementations
//! here so the agent crate can compile and host them.

use std::net::SocketAddr;
use std::sync::mpsc::{RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use async_trait::async_trait;
use serde_json::Value;
use thiserror::Error;

use crate::connection::schema::{FieldType, SettingsField, SettingsGroup};
use crate::connection::SettingsSchema;
use crate::service::{
    EventChannel, Service, ServiceCapabilities, ServiceError, ServiceEvent, ServiceEventReceiver,
    ServiceStatus,
};
use crate::util::service_cause::{
    folder_missing_reason, next_free_tcp_port, next_free_udp_port, port_in_use_reason,
    tcp_bind_error, tcp_port_in_use, udp_bind_error, udp_port_in_use, unprivileged_free_tcp_port,
    unprivileged_free_udp_port,
};
use crate::util::service_host::listen_address;

use super::activity::{ActivitySnapshot, ServerActivity};
use super::config::{
    AtomicServerStats, EmbeddedServerConfig, ServerState, ServerStats, ServerStatus, ServerType,
};
use super::ftp_server::start_ftp_server;
use super::http_server::start_http_server;
use super::shutdown::ShutdownSignal;
use super::tftp_server::start_tftp_server;

/// Error from an embedded-server lifecycle operation.
///
/// A thin string newtype so the desktop can map it onto its `TerminalError`
/// (and the async [`Service`] trait onto [`ServiceError`]) while preserving the
/// exact user-facing message text the servers produced before the #2192
/// relocation.
#[derive(Debug, Clone, Error)]
#[error("{0}")]
pub struct EmbeddedServerError(pub String);

impl EmbeddedServerError {
    /// Build an error from any displayable value.
    fn new(msg: impl Into<String>) -> Self {
        Self(msg.into())
    }
}

/// What a failed bind says: the exact port and how to recover when it is taken,
/// the system's own words for any other failure.
fn port_error(config: &EmbeddedServerConfig, source: std::io::Error) -> EmbeddedServerError {
    EmbeddedServerError::new(if source.kind() == std::io::ErrorKind::AddrInUse {
        port_in_use_reason(config.port)
    } else {
        format!("Port {} cannot be opened: {source}", config.port)
    })
}

/// Machine-readable service id for the embedded HTTP server.
pub const SERVICE_ID_HTTP: &str = "http_server";
/// Machine-readable service id for the embedded FTP server.
pub const SERVICE_ID_FTP: &str = "ftp_server";
/// Machine-readable service id for the embedded TFTP server.
pub const SERVICE_ID_TFTP: &str = "tftp_server";

/// Event kind emitted on the [`EventChannel`] for each status transition.
///
/// The payload is a [`ServerState`], matching the `embedded-server-status-changed`
/// Tauri event the desktop host bridges it to.
pub const STATUS_EVENT_KIND: &str = "status";

/// How long the service waits for a server thread to confirm its bind before
/// treating the start as failed. Binding a local socket is near-instant, so a
/// generous timeout only guards against a wedged thread (#1145).
const BIND_CONFIRM_TIMEOUT: Duration = Duration::from_secs(5);

/// The core [`service_id`](Service::service_id) for a [`ServerType`].
pub fn service_id_for(server_type: &ServerType) -> &'static str {
    match server_type {
        ServerType::Http => SERVICE_ID_HTTP,
        ServerType::Ftp => SERVICE_ID_FTP,
        ServerType::Tftp => SERVICE_ID_TFTP,
    }
}

/// Human-readable [`display_name`](Service::display_name) for a [`ServerType`].
pub fn display_name_for(server_type: &ServerType) -> &'static str {
    match server_type {
        ServerType::Http => "HTTP server",
        ServerType::Ftp => "FTP server",
        ServerType::Tftp => "TFTP server",
    }
}

/// One-shot handle a server thread uses to report whether its listening socket
/// bound successfully.
///
/// The service holds the receiving end and only reports `Running` once
/// [`BindSignal::confirm`] arrives; a [`BindSignal::fail`] (or a dropped sender)
/// keeps the server out of the active slot so it never shows a stuck "Running"
/// before flipping to `Error` (#1145).
pub struct BindSignal {
    tx: SyncSender<BindResult>,
}

/// What a server thread reports over its [`BindSignal`]: the address its
/// listening socket actually bound (`None` when the server cannot observe it),
/// or the reason the bind failed.
pub(crate) type BindResult = Result<Option<SocketAddr>, String>;

impl BindSignal {
    /// Report that the listening socket bound successfully, carrying the address
    /// it actually bound when the server can observe it.
    ///
    /// The bound address matters for a config with port `0`: the OS picks the
    /// port at bind time, so this is the only way a caller learns it without the
    /// racy "reserve a port, free it, re-bind it" idiom (#3533).
    pub fn confirm(&self, local_addr: Option<SocketAddr>) {
        // A full/closed channel means the service already gave up waiting; the
        // send failure is harmless because the thread will still shut down.
        let _ = self.tx.send(Ok(local_addr));
    }

    /// Report that binding failed, carrying the reason for the UI.
    pub fn fail(&self, reason: &str) {
        let _ = self.tx.send(Err(reason.to_string()));
    }

    /// Build a `BindSignal` and its receiving end for tests that drive a real
    /// server thread directly, without going through [`EmbeddedServerService`].
    #[cfg(test)]
    pub(crate) fn for_test() -> (Self, std::sync::mpsc::Receiver<BindResult>) {
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        (Self { tx }, rx)
    }
}

/// Decision the service makes from a server thread's bind signal.
#[derive(Debug)]
enum BindOutcome {
    /// The socket bound (at this address, when known) — keep the active entry
    /// and report `Running`.
    Running(Option<SocketAddr>),
    /// The bind failed (explicit error, dropped sender, or timeout) — drop the
    /// active entry and report `Error` with this reason.
    Failed(String),
}

/// Map a server thread's bind signal (received over the confirm channel) to the
/// service's next action, so `Running` is only ever produced after a *confirmed*
/// bind (#1145).
///
/// Pure and `AppHandle`-free so the start-flow decision can be unit-tested.
fn decide_bind_outcome(signal: Result<BindResult, RecvTimeoutError>) -> BindOutcome {
    match signal {
        Ok(Ok(local_addr)) => BindOutcome::Running(local_addr),
        Ok(Err(reason)) => BindOutcome::Failed(reason),
        Err(RecvTimeoutError::Disconnected) => {
            BindOutcome::Failed("server exited before confirming it was listening".to_string())
        }
        Err(RecvTimeoutError::Timeout) => {
            BindOutcome::Failed("server did not confirm it was listening in time".to_string())
        }
    }
}

/// A running server instance.
struct ActiveServer {
    shutdown: ShutdownSignal,
    #[expect(
        dead_code,
        reason = "owns the server thread's handle for the ActiveServer's lifetime; \
                  the thread is stopped via `shutdown`, never joined"
    )]
    thread_handle: thread::JoinHandle<()>,
    stats: Arc<AtomicServerStats>,
    started_at: String,
    /// The address the listener actually bound, when the server reported it.
    local_addr: Option<SocketAddr>,
    /// Shared status updated by the server thread on error.
    error: Arc<Mutex<Option<String>>>,
}

/// A single embedded HTTP/FTP/TFTP server lifted onto the core [`Service`] trait.
///
/// Created stopped for a given [`ServerType`]; a call to
/// [`start_with`](Self::start_with) (or the trait's async
/// [`start`](Service::start)) spawns the listener thread and, once the bind is
/// confirmed, emits a [`ServiceStatus::Running`] transition on the
/// [`EventChannel`]. The server implementations themselves
/// (`start_http_server` etc.) are unchanged and fully `AppHandle`-free.
pub struct EmbeddedServerService {
    /// Which protocol this service hosts.
    server_type: ServerType,
    /// Config, set once the service is started. `None` before the first start.
    config: Option<EmbeddedServerConfig>,
    /// The live listener thread + its shared state, when running.
    active: Option<ActiveServer>,
    /// Current lifecycle status.
    status: ServiceStatus,
    /// Core event channel status transitions are emitted through.
    events: EventChannel,
    /// Access log + detailed stats. Lives as long as the
    /// service, so the log survives a stop/start of the server.
    activity: Arc<ServerActivity>,
}

impl EmbeddedServerService {
    /// Create a new, stopped embedded server service for `server_type`.
    pub fn new(server_type: ServerType) -> Self {
        Self {
            server_type,
            config: None,
            active: None,
            status: ServiceStatus::Stopped,
            events: EventChannel::new(),
            activity: ServerActivity::new(),
        }
    }

    /// Read access-log entries newer than `since` plus detailed statistics.
    /// Works whether or not the server is running; the
    /// live connection/byte counters are zero while stopped.
    pub fn activity_snapshot(&self, since: Option<u64>) -> ActivitySnapshot {
        let live = self
            .active
            .as_ref()
            .map(|a| a.stats.snapshot())
            .unwrap_or_default();
        self.activity.snapshot(since, &live)
    }

    /// Clear the access log and its request/error/top counters; with
    /// `up_to_seq`, only the entries up to that `seq` (#9830).
    pub fn clear_activity(&self, up_to_seq: Option<u64>) {
        self.activity.clear(up_to_seq);
    }

    /// Emit a [`ServerState`] on the event channel as a `status` [`ServiceEvent`].
    fn emit_state(&self, state: ServerState) {
        self.events
            .emit(ServiceEvent::new(STATUS_EVENT_KIND, state));
    }

    /// Set the lifecycle [`ServiceStatus`] and broadcast the matching
    /// [`ServerState`] in one step.
    ///
    /// The [`ServerStatus`]/`error` pair is derived from `status` via the single
    /// [`ServerStatus::from_service_status`] projection, so the two enums that
    /// model this one lifecycle can never drift apart at a transition site.
    /// The emit is skipped before the first start (no config yet);
    /// `self.status` is always updated.
    fn set_status_and_emit(
        &mut self,
        status: ServiceStatus,
        stats: ServerStats,
        started_at: Option<String>,
    ) {
        self.status = status.clone();
        if let Some(config) = &self.config {
            let (server_status, error) = ServerStatus::from_service_status(&status);
            let mut state = build_status_state(&config.id, server_status, error, stats, started_at);
            if let (ServiceStatus::Running, Some(active)) = (&status, &self.active) {
                state.bound_address = Some(bound_address(config, active.local_addr));
            }
            self.emit_state(state);
        }
    }

    /// Attempt a quick bind to check whether a config's port is available.
    ///
    /// Static so the pre-flight check can be exercised without a live service.
    ///
    /// The returned error is the shared, user-facing "port in use" message a
    /// start surfaces as a *recoverable* error — the user picked and persisted
    /// that exact port, so it must be honoured or clearly rejected, never
    /// silently rebound elsewhere.
    pub fn check_port_config(config: &EmbeddedServerConfig) -> Result<(), EmbeddedServerError> {
        let addr = format!("{}:{}", config.bind_host, config.port);
        match config.server_type {
            ServerType::Tftp => {
                let socket = std::net::UdpSocket::bind(&addr).map_err(|e| port_error(config, e))?;
                drop(socket);
            }
            _ => {
                let listener =
                    std::net::TcpListener::bind(&addr).map_err(|e| port_error(config, e))?;
                drop(listener);
            }
        }
        Ok(())
    }

    /// Whether something else listens on the port of `config`.
    pub fn port_is_taken(config: &EmbeddedServerConfig) -> bool {
        match config.server_type {
            ServerType::Tftp => udp_port_in_use(&config.bind_host, config.port),
            _ => tcp_port_in_use(&config.bind_host, config.port),
        }
    }

    /// A port the server of `config` can listen on instead of its own, when
    /// something else listens on that (#9051): the next free one after it.
    /// `None` when its port is not taken, or no port near it is free.
    pub fn free_port_instead(config: &EmbeddedServerConfig) -> Option<u16> {
        if !Self::port_is_taken(config) {
            return None;
        }
        match config.server_type {
            ServerType::Tftp => next_free_udp_port(&config.bind_host, config.port),
            _ => next_free_tcp_port(&config.bind_host, config.port),
        }
    }

    /// Why the server of `config` cannot listen on its address now; `None`
    /// when it can (#10149).
    pub fn bind_error(config: &EmbeddedServerConfig) -> Option<std::io::Error> {
        match config.server_type {
            ServerType::Tftp => udp_bind_error(&config.bind_host, config.port),
            _ => tcp_bind_error(&config.bind_host, config.port),
        }
    }

    /// A port the server of `config` can listen on instead of its privileged
    /// one (#10149): 8080 for 80 when that is free.
    pub fn unprivileged_port_instead(config: &EmbeddedServerConfig) -> Option<u16> {
        match config.server_type {
            ServerType::Tftp => unprivileged_free_udp_port(&config.bind_host, config.port),
            _ => unprivileged_free_tcp_port(&config.bind_host, config.port),
        }
    }

    /// Start the server for `config` synchronously.
    ///
    /// Spawns the listener thread, waits for its bind to confirm, and emits the
    /// `Starting` → `Running` (or `Error`) transitions on the [`EventChannel`].
    /// The desktop host calls this directly from a synchronous Tauri command; the
    /// trait's async [`start`](Service::start) parses a JSON config and delegates
    /// here.
    pub fn start_with(&mut self, config: EmbeddedServerConfig) -> Result<(), EmbeddedServerError> {
        // A live server genuinely blocks a second start; a dead husk from a prior
        // runtime failure does not (so a start acts as a Retry).
        if self.is_live() {
            return Err(EmbeddedServerError::new(format!(
                "Server {} is already running",
                config.id
            )));
        }
        self.active = None;

        // A folder that is gone serves nothing: say so instead (#6028, slice 10).
        if !std::path::Path::new(&config.root_directory).is_dir() {
            return Err(EmbeddedServerError::new(folder_missing_reason(
                &config.root_directory,
            )));
        }

        // Pre-flight bind check so we can return immediately for the common
        // "port already in use" case.
        Self::check_port_config(&config)?;

        self.config = Some(config.clone());
        self.set_status_and_emit(ServiceStatus::Starting, ServerStats::default(), None);

        let shutdown = ShutdownSignal::new();
        let stats = AtomicServerStats::with_activity(Arc::clone(&self.activity));
        let error_slot: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
        let started_at_slot: Arc<OnceLock<String>> = Arc::new(OnceLock::new());
        announce_occupancy_changes(
            &stats,
            self.events.clone(),
            config.id.clone(),
            shutdown.clone(),
            Arc::clone(&started_at_slot),
        );

        // One-slot channel the server thread uses to confirm (or reject) its real
        // bind. `Running` is only emitted after this confirmation, so a late bind
        // failure never leaves the item stuck green (#1145).
        let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel::<BindResult>(1);

        let cfg = config.clone();
        let shutdown_clone = shutdown.clone();
        let stats_clone = Arc::clone(&stats);
        let error_clone = Arc::clone(&error_slot);
        let events = self.events.clone();
        let id = config.id.clone();

        let thread_handle = thread::spawn(move || {
            let ready = BindSignal { tx: ready_tx };
            let result = match cfg.server_type {
                // Every server awaits the event-driven signal directly — none
                // polls a flag (#2782).
                ServerType::Http => start_http_server(&cfg, shutdown_clone, stats_clone, ready),
                ServerType::Ftp => start_ftp_server(&cfg, shutdown_clone, stats_clone, ready),
                ServerType::Tftp => start_tftp_server(&cfg, shutdown_clone, stats_clone, ready),
            };

            if let Err(e) = result {
                let msg = e.to_string();
                tracing::error!(%id, "Embedded server error: {msg}");
                if let Ok(mut slot) = error_clone.lock() {
                    *slot = Some(msg.clone());
                }
                events.emit(ServiceEvent::new(
                    STATUS_EVENT_KIND,
                    build_status_state(
                        &id,
                        ServerStatus::Error,
                        Some(msg),
                        ServerStats::default(),
                        None,
                    ),
                ));
            }
        });

        // Wait for the thread to confirm its bind before declaring Running.
        match decide_bind_outcome(ready_rx.recv_timeout(BIND_CONFIRM_TIMEOUT)) {
            BindOutcome::Running(local_addr) => {
                let started_at = chrono::Utc::now().to_rfc3339();
                let _ = started_at_slot.set(started_at.clone());
                let snapshot = stats.snapshot();
                self.active = Some(ActiveServer {
                    shutdown,
                    thread_handle,
                    stats,
                    started_at: started_at.clone(),
                    local_addr,
                    error: error_slot,
                });
                self.set_status_and_emit(ServiceStatus::Running, snapshot, Some(started_at));
                tracing::info!(server_id = %config.id, "Embedded server started");
                Ok(())
            }
            BindOutcome::Failed(reason) => {
                // Bind never confirmed. Signal the thread to unwind (in case it
                // did bind but timed out) and leave nothing active, so the server
                // is reported as Error rather than a stuck Running.
                shutdown.trigger();
                tracing::warn!(server_id = %config.id, "Embedded server failed to start: {reason}");
                self.set_status_and_emit(
                    ServiceStatus::Failed(reason.clone()),
                    ServerStats::default(),
                    None,
                );
                Err(EmbeddedServerError::new(reason))
            }
        }
    }

    /// Stop the running server, emitting a `Stopping` → `Stopped` transition.
    ///
    /// A `Stopping` status is emitted *before* the teardown begins, so the
    /// lifecycle (and the UI) reflects the in-progress stop instead of jumping
    /// straight from `Running` to `Stopped` — mirroring the `Starting` →
    /// `Running` pair on start. Triggering the [`ShutdownSignal`] wakes
    /// the HTTP, FTP and TFTP listeners (and any in-flight TFTP transfer)
    /// immediately; the server thread then exits on its own (we do not join, to
    /// avoid blocking the caller). Synchronous counterpart of the trait's async
    /// [`stop`](Service::stop).
    pub fn shutdown(&mut self) {
        if let Some(active) = self.active.take() {
            // Announce the in-progress stop before tearing the listener down so
            // subscribers observe Running → Stopping → Stopped.
            self.set_status_and_emit(ServiceStatus::Stopping, ServerStats::default(), None);
            active.shutdown.trigger();
            if let Some(id) = self.config.as_ref().map(|c| c.id.clone()) {
                self.set_status_and_emit(ServiceStatus::Stopped, ServerStats::default(), None);
                tracing::info!(server_id = %id, "Embedded server stopped");
            }
        }
        self.status = ServiceStatus::Stopped;
    }

    /// The address the running server's listener actually bound, or `None` when
    /// it is not running.
    ///
    /// For a config with port `0` this is how a caller learns the OS-assigned
    /// port (#3533).
    pub fn local_addr(&self) -> Option<SocketAddr> {
        self.active.as_ref().and_then(|a| a.local_addr)
    }

    /// The config the running server listens with, or `None` when it is not
    /// running. A save that waits for a restart does not change it (#6774).
    pub fn running_config(&self) -> Option<&EmbeddedServerConfig> {
        self.active.as_ref().and(self.config.as_ref())
    }

    /// Whether the server is currently live (running, with no recorded runtime
    /// error). A dead husk left by a runtime failure is not live, so a fresh
    /// start acts as a Retry (#1145).
    pub fn is_live(&self) -> bool {
        self.active
            .as_ref()
            .map(|a| active_entry_is_live(&a.error))
            .unwrap_or(false)
    }

    /// Snapshot this server's runtime [`ServerState`] for listing.
    ///
    /// Returns `None` for a service that was never started (no config).
    pub fn state(&self) -> Option<ServerState> {
        let config = self.config.as_ref()?;
        Some(match &self.active {
            Some(active) => {
                let error = active.error.lock().ok().and_then(|e| e.clone());
                let status = if error.is_some() {
                    ServerStatus::Error
                } else {
                    ServerStatus::Running
                };
                ServerState {
                    server_id: config.id.clone(),
                    status,
                    error,
                    cause: None,
                    stats: active.stats.snapshot(),
                    started_at: Some(active.started_at.clone()),
                    bound_address: Some(bound_address(config, active.local_addr)),
                    restart_pending: false,
                    waits_until_ms: None,
                    free_port: None,
                }
            }
            // Not listening: stopped, or why the last start failed.
            None => {
                let (status, error) = ServerStatus::from_service_status(&self.status);
                ServerState {
                    server_id: config.id.clone(),
                    status,
                    error,
                    cause: None,
                    stats: ServerStats::default(),
                    started_at: None,
                    bound_address: None,
                    restart_pending: false,
                    waits_until_ms: None,
                    free_port: None,
                }
            }
        })
    }

    /// The settings schema for a server type (keys match [`EmbeddedServerConfig`]'s
    /// camelCase fields). Backs the run-location / server-config discovery UI.
    fn schema_for(server_type: &ServerType) -> SettingsSchema {
        let mut fields = vec![
            field("name", "Name", FieldType::Text, true, None),
            field(
                "rootDirectory",
                "Root directory",
                FieldType::Text,
                true,
                None,
            ),
            field(
                "bindHost",
                "Bind host",
                FieldType::Text,
                true,
                Some(Value::from("127.0.0.1")),
            ),
            field(
                "port",
                "Port",
                FieldType::Number {
                    min: Some(1.0),
                    max: Some(65_535.0),
                },
                true,
                None,
            ),
            field(
                "autoStart",
                "Start on launch",
                FieldType::Boolean,
                false,
                Some(Value::Bool(false)),
            ),
            field(
                "readOnly",
                "Read-only",
                FieldType::Boolean,
                false,
                Some(Value::Bool(false)),
            ),
        ];
        if *server_type == ServerType::Http {
            fields.push(field(
                "directoryListing",
                "Directory listing",
                FieldType::Boolean,
                false,
                Some(Value::Bool(true)),
            ));
        }
        SettingsSchema {
            groups: vec![SettingsGroup {
                collapsed: false,
                key: "server".to_string(),
                label: display_name_for(server_type).to_string(),
                fields,
            }],
        }
    }

    /// Test-only: construct a service in the `Running` state with `config` but
    /// **without** spawning a real listener thread, so host-level bookkeeping
    /// tests need no real socket.
    #[cfg(test)]
    pub(crate) fn test_running(config: EmbeddedServerConfig) -> Self {
        let mut svc = Self::new(config.server_type.clone());
        svc.active = Some(ActiveServer {
            shutdown: ShutdownSignal::new(),
            thread_handle: thread::spawn(|| {}),
            stats: AtomicServerStats::with_activity(Arc::clone(&svc.activity)),
            started_at: chrono::Utc::now().to_rfc3339(),
            local_addr: None,
            error: Arc::new(Mutex::new(None)),
        });
        svc.status = ServiceStatus::Running;
        svc.config = Some(config);
        svc
    }
}

#[async_trait]
impl Service for EmbeddedServerService {
    fn service_id(&self) -> &str {
        service_id_for(&self.server_type)
    }

    fn display_name(&self) -> &str {
        display_name_for(&self.server_type)
    }

    fn settings_schema(&self) -> SettingsSchema {
        Self::schema_for(&self.server_type)
    }

    fn capabilities(&self) -> ServiceCapabilities {
        ServiceCapabilities {
            configurable: true,
            emits_events: true,
            // Serving files from a remote vantage point is a natural agent
            // run-location; embedded servers are not in the permanent
            // desktop-only set (credentials, spawn rendezvous, file watch,
            // OS-window management).
            desktop_only: false,
        }
    }

    async fn start(&mut self, config: Value) -> Result<(), ServiceError> {
        let config: EmbeddedServerConfig = serde_json::from_value(config)
            .map_err(|e| ServiceError::InvalidConfig(e.to_string()))?;
        if config.server_type != self.server_type {
            return Err(ServiceError::InvalidConfig(format!(
                "config is for a {:?} server but this service hosts {:?}",
                config.server_type, self.server_type
            )));
        }
        self.start_with(config)
            .map_err(|e| ServiceError::StartFailed(e.to_string()))
    }

    async fn stop(&mut self) -> Result<(), ServiceError> {
        self.shutdown();
        Ok(())
    }

    fn status(&self) -> ServiceStatus {
        self.status.clone()
    }

    fn subscribe_events(&self) -> ServiceEventReceiver {
        self.events.subscribe()
    }

    fn access_activity(&self, since: Option<u64>) -> Option<ActivitySnapshot> {
        Some(self.activity_snapshot(since))
    }

    fn clear_access_activity(&self, up_to_seq: Option<u64>) -> bool {
        self.clear_activity(up_to_seq);
        true
    }

    fn local_addr(&self) -> Option<SocketAddr> {
        EmbeddedServerService::local_addr(self)
    }
}

/// Build a settings field with sensible defaults for the parts we don't use.
fn field(
    key: &str,
    label: &str,
    field_type: FieldType,
    required: bool,
    default: Option<Value>,
) -> SettingsField {
    SettingsField {
        key: key.to_string(),
        label: label.to_string(),
        description: None,
        help_text: None,
        field_type,
        required,
        default,
        placeholder: None,
        supports_env_expansion: false,
        supports_tilde_expansion: false,
        visible_when: None,
    }
}

/// Assemble the [`ServerState`] broadcast on `embedded-server-status-changed`.
///
/// Kept as a free function so the payload contract (real stats + `started_at`
/// carried through, not zeroed — #1145) can be unit-tested.
/// Announce on `events` the moment the server's first client arrives or its
/// last one leaves, with the live counters, so a host shows it at once instead
/// of on its next poll (#6429). A stopped server announces nothing more: the
/// transfers it cuts off end after its `Stopped` state.
///
/// The listener holds only a weak handle on `stats`, which owns it.
fn announce_occupancy_changes(
    stats: &Arc<AtomicServerStats>,
    events: EventChannel,
    server_id: String,
    shutdown: ShutdownSignal,
    started_at: Arc<OnceLock<String>>,
) {
    let weak = Arc::downgrade(stats);
    stats.on_occupancy_change(Box::new(move || {
        if shutdown.is_triggered() {
            return;
        }
        let Some(stats) = weak.upgrade() else {
            return;
        };
        events.emit(ServiceEvent::new(
            STATUS_EVENT_KIND,
            build_status_state(
                &server_id,
                ServerStatus::Running,
                None,
                stats.snapshot(),
                started_at.get().cloned(),
            ),
        ));
    }));
}

pub(super) fn build_status_state(
    server_id: &str,
    status: ServerStatus,
    error: Option<String>,
    stats: ServerStats,
    started_at: Option<String>,
) -> ServerState {
    ServerState {
        server_id: server_id.to_string(),
        status,
        error,
        cause: None,
        stats,
        started_at,
        bound_address: None,
        restart_pending: false,
        waits_until_ms: None,
        free_port: None,
    }
}

/// Where the listener of `config` really listens (#6774): the port it bound
/// (the OS picks one for port `0`), on the host it was asked for.
fn bound_address(config: &EmbeddedServerConfig, local_addr: Option<SocketAddr>) -> String {
    let port = local_addr.map_or(config.port, |addr| addr.port());
    listen_address(&config.bind_host, port)
}

/// Decide whether an active entry represents a *live* server (as opposed to a
/// dead husk left behind by a runtime failure).
///
/// A live entry (empty error slot) must block a second concurrent start; a
/// failed entry (error slot set) must NOT, so a subsequent start acts as a Retry
/// rather than being rejected as "already running" (#1145).
fn active_entry_is_live(error: &Arc<Mutex<Option<String>>>) -> bool {
    // If the lock is poisoned we cannot prove the server is healthy, so treat it
    // as not-live and allow a fresh start to recover.
    error.lock().map(|slot| slot.is_none()).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::service::ServiceEventReceiver;
    use std::sync::mpsc;

    fn http_config(port: u16) -> EmbeddedServerConfig {
        EmbeddedServerConfig {
            temporary: false,
            description: None,
            id: "srv-http".to_string(),
            name: "Test HTTP".to_string(),
            server_type: ServerType::Http,
            root_directory: ".".to_string(),
            bind_host: "127.0.0.1".to_string(),
            port,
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
        }
    }

    async fn recv_state(rx: &mut ServiceEventReceiver) -> ServerState {
        let event = rx
            .recv()
            .await
            .expect("a status event must arrive on the channel");
        assert_eq!(event.kind, STATUS_EVENT_KIND);
        serde_json::from_value(event.payload).expect("payload is a ServerState")
    }

    // ── bind-outcome decision (#1145) ─────────────────────────────────────────

    #[test]
    fn bind_success_signal_yields_running() {
        let addr: SocketAddr = "127.0.0.1:4321".parse().unwrap();
        assert!(matches!(
            decide_bind_outcome(Ok(Ok(Some(addr)))),
            BindOutcome::Running(Some(a)) if a == addr
        ));
        assert!(matches!(
            decide_bind_outcome(Ok(Ok(None))),
            BindOutcome::Running(None)
        ));
    }

    #[test]
    fn bind_failure_signal_yields_failed_with_reason() {
        match decide_bind_outcome(Ok(Err("Port 8080 is already in use".to_string()))) {
            BindOutcome::Failed(reason) => assert!(reason.contains("already in use")),
            other => panic!("expected Failed, got {other:?}"),
        }
    }

    #[test]
    fn bind_disconnected_signal_yields_failed() {
        assert!(matches!(
            decide_bind_outcome(Err(mpsc::RecvTimeoutError::Disconnected)),
            BindOutcome::Failed(_)
        ));
    }

    #[test]
    fn bind_timeout_signal_yields_failed() {
        assert!(matches!(
            decide_bind_outcome(Err(mpsc::RecvTimeoutError::Timeout)),
            BindOutcome::Failed(_)
        ));
    }

    // ── port pre-flight clear error ───────────────────────────────────────────
    //
    // A manually-started server has an explicit, persisted port, so — unlike
    // quick-share, which falls back across ports because it uses an unchosen
    // default — a taken port must surface a *clear, recoverable* error the UI can
    // toast, never a silent rebind. `check_port_config` is the shared pre-flight
    // both paths rely on; these lock in that its message names the port and tells
    // the user how to recover.

    #[test]
    fn check_port_config_reports_clear_recoverable_error_when_tcp_port_taken() {
        // Hold a real TCP port so the pre-flight bind must fail.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind ephemeral port");
        let port = listener.local_addr().expect("local addr").port();

        let err = EmbeddedServerService::check_port_config(&http_config(port))
            .expect_err("a taken port must fail the pre-flight");
        let msg = err.to_string();

        assert!(
            msg.contains(&format!("Port {port} is already in use")),
            "message must name the taken port: {msg}"
        );
        assert!(
            msg.contains("Choose another one"),
            "message must guide the user to recover: {msg}"
        );
    }

    #[test]
    fn check_port_config_reports_clear_recoverable_error_when_udp_port_taken() {
        // TFTP binds UDP; a held UDP port must fail the pre-flight the same way.
        let socket = std::net::UdpSocket::bind("127.0.0.1:0").expect("bind ephemeral udp port");
        let port = socket.local_addr().expect("local addr").port();

        let mut cfg = http_config(port);
        cfg.server_type = ServerType::Tftp;
        let err = EmbeddedServerService::check_port_config(&cfg)
            .expect_err("a taken udp port must fail the pre-flight");
        let msg = err.to_string();

        assert!(
            msg.contains(&format!("Port {port} is already in use")),
            "message must name the taken port: {msg}"
        );
        assert!(
            msg.contains("Choose another one"),
            "message must guide the user to recover: {msg}"
        );
    }

    /// A taken port has a free one to offer instead, on the protocol the
    /// server listens on; a free port has none (#9051).
    #[test]
    fn a_taken_port_has_a_free_one_instead() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let taken = listener.local_addr().expect("local addr").port();
        let free = EmbeddedServerService::free_port_instead(&http_config(taken))
            .expect("a free port instead");
        assert!(free > taken, "{free} after {taken}");
        EmbeddedServerService::check_port_config(&http_config(free)).expect("free");
        drop(listener);
        assert_eq!(
            EmbeddedServerService::free_port_instead(&http_config(taken)),
            None,
            "nothing listens on it any more"
        );

        let socket = std::net::UdpSocket::bind("127.0.0.1:0").expect("bind udp");
        let mut tftp = http_config(socket.local_addr().expect("local addr").port());
        tftp.server_type = ServerType::Tftp;
        let free = EmbeddedServerService::free_port_instead(&tftp).expect("a free udp port");
        tftp.port = free;
        EmbeddedServerService::check_port_config(&tftp).expect("free on udp");
    }

    // ── liveness ──────────────────────────────────────────────────────────────

    #[test]
    fn active_entry_without_error_is_live() {
        let error: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
        assert!(active_entry_is_live(&error));
    }

    #[test]
    fn errored_active_entry_is_not_live_so_start_is_allowed() {
        let error: Arc<Mutex<Option<String>>> =
            Arc::new(Mutex::new(Some("Port 8080 is already in use".to_string())));
        assert!(!active_entry_is_live(&error));
    }

    // ── status payload contract ───────────────────────────────────────────────

    #[test]
    fn status_state_carries_real_stats_and_started_at() {
        let stats = ServerStats {
            active_connections: 2,
            total_connections: 7,
            bytes_sent: 4096,
            bytes_received: 512,
        };
        let started_at = "2024-01-01T00:00:00+00:00".to_string();
        let state = build_status_state(
            "srv-1",
            ServerStatus::Running,
            None,
            stats,
            Some(started_at.clone()),
        );
        assert_eq!(state.stats.total_connections, 7);
        assert_eq!(state.stats.active_connections, 2);
        assert_eq!(state.stats.bytes_sent, 4096);
        assert_eq!(state.stats.bytes_received, 512);
        assert_eq!(state.started_at, Some(started_at));
    }

    #[test]
    fn status_state_defaults_when_no_active_entry() {
        let state = build_status_state(
            "srv-1",
            ServerStatus::Stopped,
            None,
            ServerStats::default(),
            None,
        );
        assert_eq!(state.status, ServerStatus::Stopped);
        assert_eq!(state.stats.total_connections, 0);
        assert!(state.started_at.is_none());
    }

    // ── Service metadata / schema ─────────────────────────────────────────────

    #[test]
    fn service_metadata_and_capabilities() {
        for (ty, id) in [
            (ServerType::Http, SERVICE_ID_HTTP),
            (ServerType::Ftp, SERVICE_ID_FTP),
            (ServerType::Tftp, SERVICE_ID_TFTP),
        ] {
            let svc = EmbeddedServerService::new(ty);
            assert_eq!(svc.service_id(), id);
            let caps = svc.capabilities();
            assert!(caps.configurable);
            assert!(caps.emits_events);
            // Serving files may run on an agent — not desktop-only.
            assert!(!caps.desktop_only);
            // The schema exposes the core config fields.
            let keys: Vec<String> = svc
                .settings_schema()
                .groups
                .iter()
                .flat_map(|g| g.fields.iter().map(|f| f.key.clone()))
                .collect();
            for expected in ["name", "rootDirectory", "bindHost", "port"] {
                assert!(keys.contains(&expected.to_string()), "missing {expected}");
            }
        }
    }

    #[test]
    fn http_schema_has_directory_listing_but_tftp_does_not() {
        let http_keys: Vec<String> = EmbeddedServerService::new(ServerType::Http)
            .settings_schema()
            .groups
            .iter()
            .flat_map(|g| g.fields.iter().map(|f| f.key.clone()))
            .collect();
        assert!(http_keys.contains(&"directoryListing".to_string()));

        let tftp_keys: Vec<String> = EmbeddedServerService::new(ServerType::Tftp)
            .settings_schema()
            .groups
            .iter()
            .flat_map(|g| g.fields.iter().map(|f| f.key.clone()))
            .collect();
        assert!(!tftp_keys.contains(&"directoryListing".to_string()));
    }

    #[test]
    fn new_service_is_stopped_with_no_state() {
        let svc = EmbeddedServerService::new(ServerType::Http);
        assert_eq!(svc.status(), ServiceStatus::Stopped);
        assert!(!svc.is_live());
        assert!(svc.state().is_none());
    }

    /// #6028: the state is read from the service, not from an event that may
    /// have passed, so a start that failed is listed as failed.
    #[test]
    fn a_failed_start_is_listed_as_failed_with_its_reason() {
        let mut svc = EmbeddedServerService::new(ServerType::Http);
        svc.config = Some(http_config(0));
        svc.set_status_and_emit(
            ServiceStatus::Failed("port gone".into()),
            ServerStats::default(),
            None,
        );
        let state = svc.state().expect("configured");
        assert_eq!(state.status, ServerStatus::Error);
        assert_eq!(state.error.as_deref(), Some("port gone"));
        // A stop puts it away.
        svc.shutdown();
        assert_eq!(
            svc.state().expect("configured").status,
            ServerStatus::Stopped
        );
    }

    #[test]
    fn test_running_service_reports_live_running_state() {
        // A service constructed in the Running state (no real socket) lists as a
        // live, running server — the shape the host uses for bookkeeping.
        let svc = EmbeddedServerService::test_running(http_config(0));
        assert_eq!(svc.status(), ServiceStatus::Running);
        assert!(svc.is_live());
        let state = svc.state().expect("a started service has a state");
        assert_eq!(state.status, ServerStatus::Running);
        assert_eq!(state.server_id, "srv-http");
    }

    // ── real lifecycle over a live socket ─────────────────────────────────────

    #[tokio::test]
    async fn start_runs_and_emits_status_through_event_channel() {
        // Port 0 lets the OS assign a free ephemeral port at bind time; the
        // server keeps the socket it binds, so there is no fixed-port collision
        // on a busy CI runner (#2223).
        let mut svc = EmbeddedServerService::new(ServerType::Http);
        let mut rx = svc.subscribe_events();
        let cfg = http_config(0);
        svc.start(serde_json::to_value(&cfg).unwrap())
            .await
            .expect("start should succeed");

        assert_eq!(svc.status(), ServiceStatus::Running);
        assert!(svc.is_live());

        // Starting → Running transitions arrive on the core EventChannel (not a
        // Tauri emitter).
        let starting = recv_state(&mut rx).await;
        assert_eq!(starting.status, ServerStatus::Starting);
        let running = recv_state(&mut rx).await;
        assert_eq!(running.status, ServerStatus::Running);
        assert_eq!(running.server_id, cfg.id);

        svc.stop().await.expect("stop");
        assert_eq!(svc.status(), ServiceStatus::Stopped);
        assert!(!svc.is_live());
        // Stop emits a `Stopping` transition before the terminal `Stopped`, so
        // the UI reflects the in-progress teardown, mirroring the
        // Starting → Running pair on start.
        let stopping = recv_state(&mut rx).await;
        assert_eq!(stopping.status, ServerStatus::Stopping);
        let stopped = recv_state(&mut rx).await;
        assert_eq!(stopped.status, ServerStatus::Stopped);
    }

    #[tokio::test]
    async fn stop_emits_stopping_then_stopped_not_a_state_jump() {
        // Regression: the stop path must announce `Stopping` before
        // the terminal `Stopped`, rather than jumping Running → Stopped in one
        // step, so a server that takes a moment to tear down shows the
        // transition instead of appearing frozen then suddenly gone.
        let mut svc = EmbeddedServerService::new(ServerType::Http);
        let mut rx = svc.subscribe_events();
        let cfg = http_config(0);
        svc.start(serde_json::to_value(&cfg).unwrap())
            .await
            .expect("start should succeed");

        // Drain the start transitions so only the stop transitions remain.
        assert_eq!(recv_state(&mut rx).await.status, ServerStatus::Starting);
        assert_eq!(recv_state(&mut rx).await.status, ServerStatus::Running);

        svc.stop().await.expect("stop");

        let stopping = recv_state(&mut rx).await;
        assert_eq!(
            stopping.status,
            ServerStatus::Stopping,
            "stop must emit Stopping before Stopped"
        );
        assert_eq!(stopping.server_id, cfg.id);
        let stopped = recv_state(&mut rx).await;
        assert_eq!(stopped.status, ServerStatus::Stopped);
    }

    #[tokio::test]
    async fn start_says_that_the_folder_is_gone() {
        let mut service = EmbeddedServerService::new(ServerType::Http);
        let mut cfg = http_config(0);
        cfg.root_directory = "/no/such/folder/for/termihub".to_string();
        let err = service.start_with(cfg).unwrap_err();
        assert_eq!(
            err.0,
            "The folder /no/such/folder/for/termihub does not exist."
        );
        assert_eq!(service.status(), ServiceStatus::Stopped);
    }

    #[tokio::test]
    async fn start_rejects_invalid_config() {
        let mut svc = EmbeddedServerService::new(ServerType::Http);
        let err = svc.start(serde_json::json!({ "id": "x" })).await;
        assert!(matches!(err, Err(ServiceError::InvalidConfig(_))));
        assert_eq!(svc.status(), ServiceStatus::Stopped);
    }

    #[tokio::test]
    async fn start_rejects_mismatched_server_type() {
        // An FTP config handed to an HTTP service is a config error, not a start.
        let mut svc = EmbeddedServerService::new(ServerType::Http);
        let mut cfg = http_config(0);
        cfg.server_type = ServerType::Ftp;
        let err = svc.start(serde_json::to_value(&cfg).unwrap()).await;
        assert!(matches!(err, Err(ServiceError::InvalidConfig(_))));
    }

    // ── access log / detailed stats ────────────────────────────────────────────

    #[test]
    fn activity_log_survives_restart_and_is_readable_when_stopped() {
        use crate::embedded_servers::activity::AccessRecord;

        let mut svc = EmbeddedServerService::new(ServerType::Http);
        svc.start_with(http_config(0)).expect("start");
        // The running server records into the service-owned log.
        let running_stats = &svc.active.as_ref().expect("active").stats;
        assert!(Arc::ptr_eq(&running_stats.activity, &svc.activity));
        running_stats
            .activity
            .record(AccessRecord::new("GET", "200", true).path("/a"));
        svc.shutdown();

        // Readable while stopped; live counters are zero.
        let stopped = svc.activity_snapshot(None);
        assert_eq!(stopped.entries.len(), 1);
        assert_eq!(stopped.stats.active_connections, 0);
        assert_eq!(stopped.stats.total_requests, 1);

        // A restart keeps the log.
        svc.start_with(http_config(0)).expect("restart");
        assert_eq!(svc.activity_snapshot(None).entries.len(), 1);

        svc.clear_activity(None);
        let cleared = svc.activity_snapshot(None);
        assert!(cleared.entries.is_empty());
        assert_eq!(cleared.epoch, stopped.epoch + 1);
        svc.shutdown();
    }

    #[test]
    fn ftp_port_zero_reports_real_local_addr() {
        // FTP owns the socket it confirms, so like HTTP/TFTP it must report the
        // OS-assigned port for a port-0 config (#3549).
        let dir = tempfile::tempdir().expect("temp dir");
        let mut cfg = http_config(0);
        cfg.server_type = ServerType::Ftp;
        cfg.root_directory = dir.path().to_string_lossy().into_owned();

        let mut svc = EmbeddedServerService::new(ServerType::Ftp);
        svc.start_with(cfg).expect("start");
        let addr = svc.local_addr().expect("FTP must report its bound address");
        assert_ne!(addr.port(), 0);
        std::net::TcpStream::connect(addr).expect("connect to the reported port");
        svc.shutdown();
    }

    #[test]
    fn a_running_server_says_where_it_really_listens() {
        // The row shows and copies this, not the saved config (#6774).
        let dir = tempfile::tempdir().expect("temp dir");
        let mut cfg = http_config(0);
        cfg.root_directory = dir.path().to_string_lossy().into_owned();
        let mut svc = EmbeddedServerService::new(ServerType::Http);
        svc.start_with(cfg).expect("start");
        let port = svc.local_addr().expect("bound").port();
        let state = svc.state().expect("a started service has a state");
        let expected = format!("127.0.0.1:{port}");
        assert_eq!(state.bound_address.as_deref(), Some(expected.as_str()));
        assert!(!state.restart_pending);
        assert_eq!(svc.running_config().map(|c| c.port), Some(0));
        svc.shutdown();
        assert!(svc.running_config().is_none());
        assert!(svc.state().expect("configured").bound_address.is_none());
    }

    #[test]
    fn start_with_rejects_busy_port() {
        // Hold a port, then a start against it must fail the pre-flight bind check
        // and return an error (matching the original manager: the interactive
        // caller surfaces the returned error; no listener is left running).
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let busy = listener.local_addr().unwrap().port();

        let mut svc = EmbeddedServerService::new(ServerType::Http);
        let err = svc
            .start_with(http_config(busy))
            .expect_err("busy port must fail the pre-flight bind");
        assert!(err.to_string().contains("already in use"));
        assert!(
            !svc.is_live(),
            "a failed start must not leave a live server"
        );
        drop(listener);
    }

    // ── #6429: the host learns at once that the last client left ──────────────

    /// Wait (bounded) for the next `status` event, or `None` if none arrives.
    async fn next_state(rx: &mut ServiceEventReceiver) -> Option<ServerState> {
        let event = tokio::time::timeout(Duration::from_secs(2), rx.recv())
            .await
            .ok()?
            .ok()?;
        assert_eq!(event.kind, STATUS_EVENT_KIND);
        serde_json::from_value(event.payload).ok()
    }

    #[tokio::test]
    async fn finished_tftp_download_announces_nobody_connected_at_once() {
        // A stop pressed right after a TFTP download asked "Someone is connected"
        // (#6429): the host only re-read the count on its next poll. The service
        // now announces the moment its first client arrives and its last leaves.
        let dir = tempfile::tempdir().expect("temp dir");
        std::fs::write(dir.path().join("boot.txt"), b"boot image").expect("write file");
        let cfg = EmbeddedServerConfig {
            id: "srv-tftp".to_string(),
            server_type: ServerType::Tftp,
            root_directory: dir.path().to_string_lossy().into_owned(),
            ..http_config(0)
        };
        let mut svc = EmbeddedServerService::new(ServerType::Tftp);
        let mut rx = svc.subscribe_events();
        svc.start_with(cfg).expect("start TFTP server");
        assert_eq!(recv_state(&mut rx).await.status, ServerStatus::Starting);
        assert_eq!(recv_state(&mut rx).await.status, ServerStatus::Running);
        let server = svc.local_addr().expect("bound address");

        // A real RRQ: the server answers from the transfer's own port, and the
        // final ACK ends the transfer.
        let client = std::net::UdpSocket::bind("127.0.0.1:0").expect("bind client");
        client
            .set_read_timeout(Some(Duration::from_secs(2)))
            .expect("client timeout");
        client
            .send_to(b"\x00\x01boot.txt\x00octet\x00", server)
            .expect("send RRQ");
        let mut buf = [0u8; 516];
        let (n, transfer) = client.recv_from(&mut buf).expect("DATA 1");
        assert_eq!(&buf[4..n], b"boot image");
        client
            .send_to(&[0, 4, 0, 1], transfer)
            .expect("send the final ACK");

        let arrived = next_state(&mut rx).await.expect("the client's arrival");
        assert_eq!(arrived.status, ServerStatus::Running);
        assert_eq!(arrived.stats.total_connections, 1);
        let left = next_state(&mut rx)
            .await
            .expect("the last client leaving is announced, not left to a poll");
        assert_eq!(left.status, ServerStatus::Running);
        assert_eq!(left.stats.active_connections, 0, "nobody is connected");
        assert_eq!(left.stats.total_connections, 1);
        assert!(left.started_at.is_some());
        assert_eq!(svc.state().expect("state").stats.active_connections, 0);

        svc.stop().await.expect("stop");
        assert_eq!(recv_state(&mut rx).await.status, ServerStatus::Stopping);
        assert_eq!(recv_state(&mut rx).await.status, ServerStatus::Stopped);
    }
}
