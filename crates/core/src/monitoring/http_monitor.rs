//! Periodic HTTP monitor — checks a URL at a fixed interval and emits events.
//!
//! # Hosted on the desktop or a remote agent (#2592)
//!
//! The monitor lives on the core [`Service`] trait (the
//! S1 substrate from #2148; lifted onto the trait in #2157/#2172): its poll loop
//! is decoupled from any host-specific emitter and instead emits
//! [`ServiceEvent`]s carrying an [`HttpCheckResult`]
//! on the core-owned [`EventChannel`]. Because it is
//! `AppHandle`-free, the **same** implementation runs on the desktop host **or** a
//! remote agent — #2592 relocated it here (out of `app/src-tauri/`) behind the
//! `http-monitor` cargo feature so the agent crate can compile and host it, exactly
//! as #2192 did for the embedded servers. The desktop host bridges the channel to
//! the `network-http-monitor-check` Tauri event; the agent bridges it to its
//! `service.status` RPC stream, so the frontend cannot tell where a monitor runs.
//!
//! The poll loop is driven on a dedicated OS thread with its own current-thread
//! tokio runtime (`reqwest` needs a reactor). This makes the service host-agnostic:
//! the desktop can start it from a synchronous Tauri command thread that has no
//! ambient runtime, and the agent can start it from its async dispatcher, both
//! without a "no reactor running" panic.

use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;
use tracing::debug;
use uuid::Uuid;

use crate::connection::schema::{FieldType, SelectOption, SettingsField, SettingsGroup};
use crate::connection::SettingsSchema;
use crate::network::address_guard::is_blocked_ip;
use crate::service::{
    EventChannel, Service, ServiceCapabilities, ServiceError, ServiceEvent, ServiceEventReceiver,
    ServiceRegistry, ServiceStatus,
};
use crate::util::entry_extra::{EntryExtra, StoreEntry};
use crate::util::list_folders::FolderedEntry;
use crate::util::service_host::ServiceHost;

/// Machine-readable service id used in the [`ServiceRegistry`] and run-location
/// routing.
pub const SERVICE_ID: &str = "http_monitor";

/// Human-readable service name.
pub const DISPLAY_NAME: &str = "HTTP monitor";

/// Icon identifier for the run-location / service-discovery UI.
pub const ICON: &str = "activity";

/// Event kind emitted on the [`EventChannel`] for each completed check.
pub const CHECK_EVENT_KIND: &str = "check";

/// Minimum poll interval, in milliseconds.
///
/// The frontend's `min={5}` on the interval field is only a soft HTML hint —
/// an empty field yields `Number("")` → `NaN` → `0`, which would otherwise be
/// forwarded verbatim and turn the poll loop into a tight busy-loop of
/// requests. Clamping to this floor server-side guarantees a sane cadence
/// regardless of what the UI (or any future caller) sends.
pub const MIN_INTERVAL_MS: u64 = 1_000;

/// Register the HTTP-monitor factory in a [`ServiceRegistry`].
///
/// Shared by the desktop host ([`NetworkManager`]) and the agent so both offer
/// the monitor with an identical id, schema, capabilities, and icon — the single
/// source of truth for what "an HTTP monitor" is (mirroring
/// `crate::embedded_servers::build_service_registry`).
///
/// [`NetworkManager`]: https://docs.rs/termihub
pub fn register_http_monitor(registry: &mut ServiceRegistry) {
    registry.register(
        SERVICE_ID,
        DISPLAY_NAME,
        ICON,
        Box::new(|| Box::new(HttpMonitorService::new())),
    );
}

/// Configuration for a single HTTP monitor.
///
/// This and [`HttpCheckResult`] / [`HttpMonitorState`] generate the frontend
/// DTOs via ts-rs (#3802); see `crate::network::types` for the
/// `Option` → `field?: T | null` convention used.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct HttpMonitorConfig {
    pub id: String,
    /// Optional name the user gave the monitor (#5789), shown as its sidebar
    /// row's name instead of the URL. Absent when unset, so older files
    /// round-trip unchanged.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub name: Option<String>,
    /// Optional short description the user wrote (#5789), shown muted under
    /// the name in the sidebar. Absent when unset, so older files round-trip
    /// unchanged.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
    pub url: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub interval_ms: u64,
    pub method: String,
    pub expected_status: u16,
    #[cfg_attr(test, ts(type = "number"))]
    pub timeout_ms: u64,
    /// Opt-in escape hatch for monitoring an internal host.
    ///
    /// When `true`, the monitor is allowed to reach loopback (`127/8`, `::1`),
    /// RFC 1918 private ranges (`10/8`, `172.16/12`, `192.168/16`), shared address
    /// space (`100.64/10`), and IPv6 unique-local (`fc00::/7`) addresses — e.g. a
    /// local dev server on `localhost` or an internal host. Link-local, the
    /// unspecified address, broadcast and the cloud-metadata endpoints
    /// (`169.254.169.254`, `100.100.100.200`, `fd00:ec2::254`) stay blocked
    /// regardless, as no legitimate monitor targets them (see
    /// [`crate::network::address_guard`]). Defaults to `false`
    /// (deny-internal) so the SSRF guard is safe by default; `#[serde(default)]`
    /// keeps configs stored before this field deserializing.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub allow_private_network: bool,
    /// The machine this monitor checks from (#6039): absent is this computer.
    /// Kept verbatim when this build cannot read it, and the monitor is then
    /// not checked at all. The desktop's own field: an agent is not sent it.
    #[serde(default, skip_serializing_if = "ServiceHost::is_absent")]
    #[cfg_attr(test, ts(optional, type = "import(\"./RunLocation\").RunLocation"))]
    pub host: ServiceHost,
    /// The Monitors folder it is in (#9935); absent at the top level. Only the
    /// folder actions change it: an edit keeps the stored one. The desktop's
    /// own field: an agent is not sent it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub folder_id: Option<String>,
    /// Unknown fields of this entry in `http-monitors.json`, kept verbatim so
    /// an older build's save does not erase them (#3951). Not part of the
    /// generated TS type; see [`crate::util::entry_extra`].
    #[serde(flatten, default)]
    #[cfg_attr(test, ts(skip))]
    pub extra: EntryExtra,
}

impl StoreEntry for HttpMonitorConfig {
    fn entry_id(&self) -> &str {
        &self.id
    }
    fn entry_extra_mut(&mut self) -> &mut EntryExtra {
        &mut self.extra
    }
}

/// The result of a single HTTP check.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct HttpCheckResult {
    pub monitor_id: String,
    #[cfg_attr(test, ts(optional = nullable))]
    pub status_code: Option<u16>,
    #[cfg_attr(test, ts(optional = nullable, type = "number | null"))]
    pub latency_ms: Option<u64>,
    pub ok: bool,
    #[cfg_attr(test, ts(optional = nullable))]
    pub error: Option<String>,
    #[cfg_attr(test, ts(type = "number"))]
    pub timestamp_ms: u64,
}

/// Current state of a monitor (for listing).
///
/// The lifecycle is derived from two booleans:
/// - `running`  — the poll loop is alive (`false` == stopped-but-listed).
/// - `paused`   — the loop is alive but its poll body is suspended.
///
/// (`running: false` implies `paused: false`.)
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct HttpMonitorState {
    pub config: HttpMonitorConfig,
    pub running: bool,
    pub paused: bool,
    #[cfg_attr(test, ts(optional = nullable))]
    pub last_result: Option<HttpCheckResult>,
    /// What the row says, in the words of a service (#6052): a monitor on an
    /// agent is not running while its agent is gone.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<HttpMonitorStatus>", optional))]
    pub status: HttpMonitorStatus,
    /// Why it is in that status, when the row should say it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub reason: Option<String>,
}

/// The status of a monitor as its row shows it (#6052): the states of a
/// service, so both read the same.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum HttpMonitorStatus {
    #[default]
    Stopped,
    Starting,
    Running,
    /// Stopped by the user; its agent has not confirmed it yet.
    Stopping,
    /// It did not start; the reason says why.
    Error,
    /// Its agent is offline or does not answer: it may still check there.
    NotReachable,
}

impl HttpMonitorStatus {
    /// What a monitor on this computer is: running or not.
    pub fn of_loop(running: bool) -> Self {
        if running {
            Self::Running
        } else {
            Self::Stopped
        }
    }
}

impl HttpMonitorConfig {
    /// Create a new config with a generated ID.
    ///
    /// `interval_ms` is clamped to at least [`MIN_INTERVAL_MS`] so a `0` or
    /// tiny value can never turn the poll loop into a request busy-loop.
    pub fn new(
        url: String,
        interval_ms: u64,
        method: String,
        expected_status: u16,
        timeout_ms: u64,
    ) -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            name: None,
            description: None,
            url,
            interval_ms: interval_ms.max(MIN_INTERVAL_MS),
            method,
            expected_status,
            timeout_ms,
            allow_private_network: false,
            host: ServiceHost::default(),
            folder_id: None,
            extra: EntryExtra::new(),
        }
    }
}

impl FolderedEntry for HttpMonitorConfig {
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

/// The HTTP monitor lifted onto the core [`Service`] trait.
///
/// One instance drives one URL's poll loop. Created stopped; a call to
/// [`start`](Service::start) with a JSON [`HttpMonitorConfig`] spawns the loop,
/// which emits a [`CHECK_EVENT_KIND`] [`ServiceEvent`] (payload:
/// [`HttpCheckResult`]) on the [`EventChannel`] after every check.
///
/// Beyond the trait lifecycle it keeps the monitor-specific
/// [`pause`](Self::pause) / [`resume`](Self::resume) controls the desktop
/// manager needs; these are not part of the generic [`Service`] surface.
pub struct HttpMonitorService {
    /// Config, set once the service is started. `None` before the first start.
    config: Option<HttpMonitorConfig>,
    /// Current lifecycle status.
    status: ServiceStatus,
    /// Cancellation token for the running poll loop (fresh on each start).
    cancel: CancellationToken,
    /// When set, the poll loop stays alive but skips the HTTP check (Pause).
    paused: Arc<AtomicBool>,
    /// Latest check result, shared with the poll loop.
    last_result: Arc<Mutex<Option<HttpCheckResult>>>,
    /// Core event channel the poll loop emits `check` events through.
    events: EventChannel,
    /// Optional host lifetime owner (see [`set_owner`](Self::set_owner)).
    owner: Option<LoopOwner>,
}

/// A host's lifetime scope for the poll loop: each run's cancellation token is
/// a child of `parent`, and the loop's thread holds a `tracker` token while it
/// runs, so cancelling `parent` stops every run and `tracker.wait()` awaits them.
#[derive(Clone)]
struct LoopOwner {
    parent: CancellationToken,
    tracker: TaskTracker,
}

impl HttpMonitorService {
    /// Create a new, stopped HTTP monitor service.
    pub fn new() -> Self {
        Self {
            config: None,
            status: ServiceStatus::Stopped,
            cancel: CancellationToken::new(),
            paused: Arc::new(AtomicBool::new(false)),
            last_result: Arc::new(Mutex::new(None)),
            events: EventChannel::new(),
            owner: None,
        }
    }

    /// Scope every future run of the poll loop to a host's lifetime.
    ///
    /// Each (re)start then derives its cancellation token as a child of
    /// `parent` — so cancelling `parent` stops the loop exactly like
    /// [`shutdown`](Self::shutdown) — and the loop's dedicated thread holds a
    /// [`TaskTracker::token`] on `tracker` until its runtime is torn down, so
    /// the host's `tracker.wait()` awaits it. The desktop passes its app-wide
    /// shutdown token and tracker; hosts that call nothing keep the
    /// standalone behaviour. Applies from the next start/resume onwards.
    pub fn set_owner(&mut self, parent: CancellationToken, tracker: TaskTracker) {
        self.owner = Some(LoopOwner { parent, tracker });
    }

    /// The settings schema for the HTTP monitor form (keys match
    /// [`HttpMonitorConfig`]'s camelCase fields).
    fn schema() -> SettingsSchema {
        SettingsSchema {
            groups: vec![SettingsGroup {
                collapsed: false,
                key: "monitor".to_string(),
                label: "HTTP monitor".to_string(),
                fields: vec![
                    field("url", "URL", FieldType::Text, true, None),
                    field(
                        "intervalMs",
                        "Interval (ms)",
                        FieldType::Number {
                            min: Some(MIN_INTERVAL_MS as f64),
                            max: None,
                        },
                        true,
                        Some(Value::from(30_000)),
                    ),
                    field(
                        "method",
                        "Method",
                        FieldType::Select {
                            options: ["GET", "HEAD", "POST", "PUT", "DELETE", "OPTIONS"]
                                .iter()
                                .map(|m| SelectOption {
                                    value: (*m).to_string(),
                                    label: (*m).to_string(),
                                    description: None,
                                })
                                .collect(),
                        },
                        true,
                        Some(Value::from("GET")),
                    ),
                    field(
                        "expectedStatus",
                        "Expected status",
                        FieldType::Number {
                            min: Some(100.0),
                            max: Some(599.0),
                        },
                        true,
                        Some(Value::from(200)),
                    ),
                    field(
                        "timeoutMs",
                        "Timeout (ms)",
                        FieldType::Number {
                            min: Some(1.0),
                            max: None,
                        },
                        true,
                        Some(Value::from(5_000)),
                    ),
                    field(
                        "allowPrivateNetwork",
                        "Allow internal / private targets",
                        FieldType::Boolean,
                        false,
                        Some(Value::Bool(false)),
                    ),
                ],
            }],
        }
    }

    /// Spawn (or re-spawn) the poll loop for `config`, replacing any prior run.
    ///
    /// Resets the cancellation token and pause flag, sets status to
    /// [`ServiceStatus::Running`], and stores the config so [`resume`](Self::resume)
    /// and [`state`](Self::state) can see it.
    fn spawn_loop(&mut self, config: HttpMonitorConfig) {
        // A fresh token so a previous stop's cancellation does not immediately
        // kill the new loop — a child of the host owner's token when scoped, so
        // host shutdown stops it too.
        self.cancel = match &self.owner {
            Some(owner) => owner.parent.child_token(),
            None => CancellationToken::new(),
        };
        // Registered with the owner's tracker before the thread starts, released
        // only after the loop's runtime is dropped (declared first in the thread
        // closure → dropped last).
        let tracker_token = self.owner.as_ref().map(|owner| owner.tracker.token());
        self.paused.store(false, Ordering::SeqCst);
        self.status = ServiceStatus::Running;
        self.config = Some(config.clone());

        let cancel = self.cancel.clone();
        let paused = Arc::clone(&self.paused);
        let last_result = Arc::clone(&self.last_result);
        let events = self.events.clone();

        // Drive the async poll loop on a dedicated OS thread with its own
        // current-thread tokio runtime. `reqwest` needs a reactor, and a
        // host-owned runtime is not guaranteed: the desktop starts the monitor
        // from a synchronous Tauri command thread with no ambient runtime (a bare
        // `tokio::spawn` there panics — see #828/#982), while the agent starts it
        // from its async dispatcher. An owned runtime works from either, so the
        // service is fully host-agnostic (#2592). The runtime is dropped when the
        // loop returns on cancellation, so nothing lingers past a stop.
        std::thread::spawn(move || {
            let _tracker_token = tracker_token;
            let runtime = match tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
            {
                Ok(rt) => rt,
                Err(e) => {
                    tracing::error!(
                        monitor_id = %config.id,
                        "HTTP monitor: failed to build poll runtime: {e}"
                    );
                    return;
                }
            };
            runtime.block_on(run_monitor(config, events, cancel, paused, last_result));
        });
    }

    /// Start the poll loop for `config` (synchronous).
    ///
    /// The trait's async [`start`](Service::start) parses a JSON config and
    /// delegates here; the desktop manager, running on a synchronous Tauri
    /// command thread with no reactor, calls this directly.
    pub fn start_with(&mut self, config: HttpMonitorConfig) {
        self.spawn_loop(config);
    }

    /// Stop the poll loop but keep the config so the monitor stays listed and
    /// can be resumed (synchronous counterpart of the trait's async
    /// [`stop`](Service::stop)).
    pub fn shutdown(&mut self) {
        self.cancel.cancel();
        self.paused.store(false, Ordering::SeqCst);
        self.status = ServiceStatus::Stopped;
    }

    /// Replace the monitor's settings, keeping the service itself: its event
    /// channel, owner and last result stay (#6343).
    ///
    /// A running loop keeps polling with the old settings; the new ones apply
    /// from the next start or [`resume`](Self::resume). To apply them to a
    /// running monitor, [`shutdown`](Self::shutdown) first, then resume.
    pub fn set_config(&mut self, config: HttpMonitorConfig) {
        self.config = Some(config);
    }

    /// Pause the poll loop's body while keeping the loop alive (Resume is
    /// instant). No-op when the monitor is not running.
    pub fn pause(&self) {
        self.paused.store(true, Ordering::SeqCst);
    }

    /// Resume the monitor.
    ///
    /// - A **running** (or paused) monitor simply clears its pause flag.
    /// - A **stopped** monitor (loop cancelled but still listed) is re-spawned
    ///   with the same config/id.
    pub fn resume(&mut self) {
        if self.is_running() {
            self.paused.store(false, Ordering::SeqCst);
        } else if let Some(config) = self.config.clone() {
            self.spawn_loop(config);
        }
    }

    /// Whether the poll loop is currently alive.
    pub fn is_running(&self) -> bool {
        self.status == ServiceStatus::Running && !self.cancel.is_cancelled()
    }

    /// Whether the running loop is currently paused.
    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }

    /// The most recent check result, if any.
    ///
    /// Cached by the poll loop itself, so it stays available for listing while
    /// the monitor idles unobserved — it never depends on a live subscriber.
    pub fn last_result(&self) -> Option<HttpCheckResult> {
        self.last_result.lock().ok().and_then(|g| g.clone())
    }

    /// Test-only: construct a service in the `Running` state with `config` but
    /// **without** spawning a real poll loop, so host-level bookkeeping tests
    /// (stop / remove / pause / list) need no Tokio runtime or network.
    ///
    /// `#[doc(hidden)] pub` (not `#[cfg(test)]`) so the desktop host's
    /// [`NetworkManager`] tests — in a different crate — can build one without a
    /// live monitor, mirroring how the type behaved when it lived in `src-tauri`.
    /// Not part of the supported API.
    #[doc(hidden)]
    pub fn test_running(config: HttpMonitorConfig) -> Self {
        let mut svc = Self::new();
        svc.config = Some(config);
        svc.status = ServiceStatus::Running;
        svc
    }

    /// Construct a service pre-loaded with `config` but **stopped** — no poll
    /// loop is spawned and no network work happens.
    ///
    /// Used to list a persisted monitor on launch without auto-starting it:
    /// the monitor appears as `running: false` and does zero network
    /// work until the user resumes it (which re-spawns the loop with the same
    /// config, via [`resume`](Self::resume)). The event channel is live, so a host
    /// can subscribe a bridge up front and events flow the moment it is resumed.
    pub fn stopped_with(config: HttpMonitorConfig) -> Self {
        let mut svc = Self::new();
        svc.config = Some(config);
        // status stays ServiceStatus::Stopped
        svc
    }

    /// Snapshot this monitor as an [`HttpMonitorState`] for listing.
    ///
    /// Returns `None` for a service that was never started (no config).
    pub fn state(&self) -> Option<HttpMonitorState> {
        let config = self.config.clone()?;
        let running = self.is_running();
        Some(HttpMonitorState {
            config,
            running,
            // A stopped loop can't be paused; only report paused while alive.
            paused: running && self.is_paused(),
            last_result: self.last_result(),
            status: HttpMonitorStatus::of_loop(running),
            reason: None,
        })
    }
}

impl Default for HttpMonitorService {
    fn default() -> Self {
        Self::new()
    }
}

#[async_trait]
impl Service for HttpMonitorService {
    fn service_id(&self) -> &str {
        SERVICE_ID
    }

    fn display_name(&self) -> &str {
        DISPLAY_NAME
    }

    fn settings_schema(&self) -> SettingsSchema {
        Self::schema()
    }

    fn capabilities(&self) -> ServiceCapabilities {
        ServiceCapabilities {
            configurable: true,
            emits_events: true,
            // A network probe is a natural fit for an agent run-location (probe
            // from a remote vantage point); it is not in the permanent
            // desktop-only set (credentials, spawn rendezvous, file watch,
            // OS-window management).
            desktop_only: false,
        }
    }

    async fn start(&mut self, config: Value) -> Result<(), ServiceError> {
        let config: HttpMonitorConfig = serde_json::from_value(config)
            .map_err(|e| ServiceError::InvalidConfig(e.to_string()))?;
        self.spawn_loop(config);
        Ok(())
    }

    async fn stop(&mut self) -> Result<(), ServiceError> {
        // Cancel the poll loop but keep the config so the monitor stays listed
        // (as `running: false`) and can be resumed. `paused` is cleared so a
        // later Resume starts clean.
        self.shutdown();
        Ok(())
    }

    async fn pause(&mut self) -> Result<(), ServiceError> {
        // In-place pause: the poll loop stays alive, its body is suspended, so an
        // agent-hosted monitor pauses without a stop-and-relist (#2607). Delegate
        // to the inherent `pause`; the explicit path disambiguates it from this
        // trait method, which shares its name.
        HttpMonitorService::pause(self);
        Ok(())
    }

    async fn resume(&mut self) -> Result<(), ServiceError> {
        // In-place resume: a paused (still-alive) loop simply clears its flag; a
        // stopped-but-listed loop is re-spawned with the same config. Delegates to
        // the inherent `resume` (explicit path disambiguates the shared name).
        HttpMonitorService::resume(self);
        Ok(())
    }

    fn status(&self) -> ServiceStatus {
        self.status.clone()
    }

    fn subscribe_events(&self) -> ServiceEventReceiver {
        self.events.subscribe()
    }
}

/// Build a required/optional settings field with sensible defaults for the
/// booleans we don't use here.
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

/// Outcome of building the HTTP client for a monitor.
///
/// Splitting this out makes the client-build failure path testable without
/// having to force `reqwest::Client::builder().build()` to fail: given a build
/// `Result`, [`build_client_outcome`] either yields the ready client or the
/// failure [`HttpCheckResult`] that must be emitted so the monitor is visibly
/// down instead of a stuck "checking…" zombie.
enum ClientBuildOutcome {
    /// Client built successfully — proceed to the poll loop.
    Ready(Client),
    /// Client build failed — emit this failure result, then stop the loop.
    Failed(HttpCheckResult),
}

/// Map a client-build `Result` to a [`ClientBuildOutcome`].
///
/// On failure this produces a failed [`HttpCheckResult`] (`ok == false`, `error`
/// set to the build error) tied to `config.id`, so the caller can emit it on the
/// normal check-event path and the UI shows the monitor as errored rather than
/// forever "checking…".
fn build_client_outcome(
    config: &HttpMonitorConfig,
    build_result: Result<Client, reqwest::Error>,
) -> ClientBuildOutcome {
    match build_result {
        Ok(client) => ClientBuildOutcome::Ready(client),
        Err(e) => {
            let timestamp_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            ClientBuildOutcome::Failed(HttpCheckResult {
                monitor_id: config.id.clone(),
                status_code: None,
                latency_ms: None,
                ok: false,
                error: Some(format!("failed to build HTTP client: {e}")),
                timestamp_ms,
            })
        }
    }
}

// ── SSRF protection ──────────────────────────────────────────────────────────
//
// The monitor fetches a user/config-supplied URL and can run **agent-side**, so
// without guards it is an SSRF primitive: pointing it at `http://169.254.169.254/`
// leaks cloud IAM credentials, and internal-only services (admin panels, other
// agents, the agent's own loopback ports) become reachable. Defence is two-part
// so both name- and literal-addressed targets — and every redirect hop — are
// covered, and DNS-rebinding is closed by validating the exact address connected
// to. Which addresses are refused is decided by the blocked-address guard shared
// with the plugin bridge ([`crate::network::address_guard`], #4367):
//
//   1. [`SsrfResolver`] — a custom `reqwest` DNS resolver used for hostnames. It
//      resolves, drops every disallowed address, and connects only to the
//      survivors (or fails if none remain). reqwest connects to precisely the
//      addresses the resolver returns, so a hostname cannot rebind to an internal
//      IP between the check and the connection. It runs for the initial request
//      *and* every redirect hop.
//   2. [`blocked_literal_ip`] — reqwest never calls the resolver for URLs whose
//      host is an IP literal, so those are validated directly: the initial URL
//      before sending (see [`check_once`]) and each redirect target via the
//      client's redirect policy.

/// If `url`'s host is an IP **literal** that the guard blocks, return the reason
/// string; otherwise `None`. Hostnames return `None` here — they are validated
/// by [`SsrfResolver`] at connection time.
fn blocked_literal_ip(url: &reqwest::Url, allow_private: bool) -> Option<String> {
    let host = url.host_str()?;
    // `host_str` yields IPv6 literals in bracketed form (`[::1]`); strip the
    // brackets before parsing. A host that does not parse as an IP is a domain
    // name and is handled by `SsrfResolver` at connection time, not here.
    let ip = parse_host_ip(host)?;
    if is_blocked_ip(ip, allow_private) {
        Some(format!(
            "blocked by SSRF protection: {ip} is not an allowed target"
        ))
    } else {
        None
    }
}

/// Parse a URL host string as an IP literal, accepting the bracketed IPv6 form
/// (`[::1]`). Returns `None` for domain names.
fn parse_host_ip(host: &str) -> Option<IpAddr> {
    if let Ok(ip) = host.parse::<IpAddr>() {
        return Some(ip);
    }
    host.strip_prefix('[')
        .and_then(|h| h.strip_suffix(']'))
        .and_then(|h| h.parse::<IpAddr>().ok())
}

/// A `reqwest` DNS resolver that filters out SSRF-blocked addresses.
///
/// Applied to hostnames for the initial request and every redirect hop. reqwest
/// connects to exactly the addresses returned here, so validating them closes the
/// DNS-rebinding window (the checked address is the connected address).
#[derive(Debug, Clone)]
struct SsrfResolver {
    allow_private: bool,
}

impl Resolve for SsrfResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let allow_private = self.allow_private;
        Box::pin(async move {
            let host = name.as_str().to_owned();
            // getaddrinfo on tokio's blocking pool; port 0 — reqwest overrides it
            // with the URL's port.
            let resolved = tokio::net::lookup_host((host.as_str(), 0)).await?;
            let allowed: Vec<SocketAddr> = resolved
                .filter(|addr| !is_blocked_ip(addr.ip(), allow_private))
                .collect();
            if allowed.is_empty() {
                let err: Box<dyn std::error::Error + Send + Sync> = format!(
                    "blocked by SSRF protection: {host} resolves only to disallowed addresses"
                )
                .into();
                return Err(err);
            }
            let addrs: Addrs = Box::new(allowed.into_iter());
            Ok(addrs)
        })
    }
}

/// Build the monitor's HTTP client with SSRF defences wired in: the custom
/// [`SsrfResolver`] for hostnames and a redirect policy that re-validates every
/// literal-IP hop (and caps the chain at 10 redirects).
fn build_guarded_client(config: &HttpMonitorConfig) -> Result<Client, reqwest::Error> {
    let allow_private = config.allow_private_network;
    Client::builder()
        .timeout(Duration::from_millis(config.timeout_ms))
        .dns_resolver(Arc::new(SsrfResolver { allow_private }))
        .redirect(reqwest::redirect::Policy::custom(move |attempt| {
            if attempt.previous().len() >= 10 {
                return attempt.error("too many redirects");
            }
            match blocked_literal_ip(attempt.url(), allow_private) {
                Some(reason) => attempt.error(reason),
                None => attempt.follow(),
            }
        }))
        .build()
}

/// Build a failed [`HttpCheckResult`] carrying `error`, tagged with `config.id`.
fn failed_result(config: &HttpMonitorConfig, error: String, timestamp_ms: u64) -> HttpCheckResult {
    HttpCheckResult {
        monitor_id: config.id.clone(),
        status_code: None,
        latency_ms: None,
        ok: false,
        error: Some(error),
        timestamp_ms,
    }
}

/// Maximum failure-backoff multiplier.
///
/// A consecutively-failing monitor backs off geometrically up to this many times
/// its base interval, so a dead host is probed at most once per
/// `BACKOFF_MAX_MULTIPLIER × interval` instead of being hammered every interval.
/// The delay resets to the base interval on the first success.
const BACKOFF_MAX_MULTIPLIER: u32 = 30;

/// Fixed-cadence scheduler with exponential failure backoff.
///
/// Split out from the async loop so the cadence/backoff policy is unit-tested
/// without real timers or network. `interval` is the configured base period; the
/// delay before the next check is `interval` while healthy and grows
/// geometrically (2×, 4×, 8×, …) with each consecutive failure, capped at
/// `BACKOFF_MAX_MULTIPLIER × interval`, resetting to `interval` on the next
/// success.
#[derive(Debug)]
struct PollSchedule {
    interval: Duration,
    consecutive_failures: u32,
}

impl PollSchedule {
    fn new(interval: Duration) -> Self {
        Self {
            interval,
            consecutive_failures: 0,
        }
    }

    /// The base interval delay, ignoring failure state. Used for an idle tick
    /// (paused / no subscribers) so idling never trips or resets the backoff.
    fn base_delay(&self) -> Duration {
        self.interval
    }

    /// Record a completed check's outcome and return the delay before the next
    /// check: `interval` on success, or a capped exponential backoff while
    /// failures persist.
    fn record(&mut self, ok: bool) -> Duration {
        self.consecutive_failures = if ok {
            0
        } else {
            self.consecutive_failures.saturating_add(1)
        };
        // Capped exponential backoff via the shared MATH:
        // `interval * 2^failures`, clamped to `interval * BACKOFF_MAX_MULTIPLIER`.
        // This is bit-identical to the old `interval * min(2^failures, cap)`
        // multiplier form because `interval * min(2^f, m) == min(interval*2^f,
        // interval*m)` for a positive interval.
        let cap = self.interval.saturating_mul(BACKOFF_MAX_MULTIPLIER);
        crate::util::backoff::capped_exponential_delay(
            self.interval,
            self.consecutive_failures,
            cap,
        )
    }
}

/// A single HTTP check, abstracted so the poll loop can be driven by a fake in
/// tests (no network, scripted results, deterministic virtual time) while
/// production uses the real `reqwest`-backed [`check_once`].
#[async_trait]
trait MonitorCheck: Send {
    async fn check(&self) -> HttpCheckResult;
}

/// Production [`MonitorCheck`]: issues the real SSRF-guarded HTTP request.
struct HttpChecker {
    config: HttpMonitorConfig,
    client: Client,
}

#[async_trait]
impl MonitorCheck for HttpChecker {
    async fn check(&self) -> HttpCheckResult {
        check_once(&self.config, &self.client).await
    }
}

/// The background poll loop for one monitor.
///
/// Builds the HTTP client, then drives [`poll_loop`]. Emitting the client-build
/// failure keeps a broken monitor visibly errored rather than a stuck "checking…"
/// zombie.
async fn run_monitor(
    config: HttpMonitorConfig,
    events: EventChannel,
    cancel: CancellationToken,
    paused: Arc<AtomicBool>,
    last_result: Arc<Mutex<Option<HttpCheckResult>>>,
) {
    let build_result = build_guarded_client(&config);
    let client = match build_client_outcome(&config, build_result) {
        ClientBuildOutcome::Ready(c) => c,
        ClientBuildOutcome::Failed(result) => {
            // Surface the failure on the normal check-event path so the monitor
            // shows as down/errored instead of a stuck "checking…" zombie, then
            // stop the loop (a rebuilt client would fail identically).
            tracing::error!(
                monitor_id = %config.id,
                "HTTP monitor: failed to build client — emitting failure result and stopping"
            );
            events.emit(ServiceEvent::new(CHECK_EVENT_KIND, &result));
            if let Ok(mut guard) = last_result.lock() {
                *guard = Some(result);
            }
            return;
        }
    };

    let interval = Duration::from_millis(config.interval_ms);
    let monitor_id = config.id.clone();
    let checker = HttpChecker { config, client };
    poll_loop(
        monitor_id,
        interval,
        checker,
        events,
        cancel,
        paused,
        last_result,
    )
    .await;
}

/// Whether the poll loop should perform an HTTP check this tick.
///
/// Skips when paused (Pause keeps the loop alive but idle) or when nothing is
/// subscribed to the monitor's events: with no listener the check is
/// pure waste — no result would reach anyone — so an unobserved monitor does no
/// network work until something subscribes. The loop still wakes each interval to
/// re-evaluate, so a monitor resumes checking within one base interval of a
/// subscriber appearing, and the cached `last_result` stays listed meanwhile.
///
/// "Observed" is decided by the host, not by whether a UI panel is open (#2811):
/// the desktop bridge stays subscribed for a started monitor's whole lifetime
/// because it feeds consumers that work with the Network Tools UI closed — the
/// app-wide up/down notifications and the backend check history. So a monitor the
/// user started keeps checking in the background by design; the gate idles only a
/// channel with no bridge at all.
fn should_check(paused: bool, subscriber_count: usize) -> bool {
    !paused && subscriber_count > 0
}

/// The background poll loop, generic over the [`MonitorCheck`] seam so it is
/// testable with a fake checker under deterministic virtual time.
///
/// Emits a [`CHECK_EVENT_KIND`] [`ServiceEvent`] (payload: [`HttpCheckResult`])
/// on `events` after every performed check — the host bridges that channel to its
/// own emitter — and caches the latest result in `last_result`.
///
/// # Scheduling
///
/// The next tick's deadline is derived from the previous deadline plus the delay,
/// never from "now, after the check completes", so a slow check does not push the
/// whole schedule later — the poll period does not drift by the check duration.
/// On consecutive failures the delay backs off geometrically (see
/// [`PollSchedule`]) so a dead host is not hammered every interval.
async fn poll_loop<C: MonitorCheck>(
    monitor_id: String,
    interval: Duration,
    checker: C,
    events: EventChannel,
    cancel: CancellationToken,
    paused: Arc<AtomicBool>,
    last_result: Arc<Mutex<Option<HttpCheckResult>>>,
) {
    let mut schedule = PollSchedule::new(interval);
    // Start at "now" so the first check fires immediately, then advance by the
    // scheduled delay each tick (fixed cadence — see the fn doc).
    let mut deadline = tokio::time::Instant::now();

    loop {
        if cancel.is_cancelled() {
            break;
        }

        let is_paused = paused.load(Ordering::SeqCst);
        let delay = if !should_check(is_paused, events.subscriber_count()) {
            // Idle tick: paused, or nobody is subscribed to the results.
            // Either way the check would be pure waste — a result would reach no
            // one — so do no network work and re-check one base interval later,
            // without disturbing the failure backoff.
            debug!(
                monitor_id = %monitor_id,
                paused = is_paused,
                "HTTP monitor idle — skipping check (paused or no subscribers)"
            );
            schedule.base_delay()
        } else {
            let result = checker.check().await;
            debug!(
                monitor_id = %monitor_id,
                ok = result.ok,
                latency_ms = ?result.latency_ms,
                "HTTP monitor check complete"
            );
            let delay = schedule.record(result.ok);
            events.emit(ServiceEvent::new(CHECK_EVENT_KIND, &result));
            if let Ok(mut guard) = last_result.lock() {
                *guard = Some(result);
            }
            delay
        };

        // Advance the deadline by the chosen delay. If the check overran the
        // delay (deadline already in the past), resynchronize to now so a slow
        // host yields spacing rather than a catch-up burst (mirrors
        // tokio::time::MissedTickBehavior::Delay).
        deadline += delay;
        let now = tokio::time::Instant::now();
        if deadline <= now {
            deadline = now + delay;
        }

        tokio::select! {
            _ = tokio::time::sleep_until(deadline) => {}
            _ = cancel.cancelled() => break,
        }
    }
}

async fn check_once(config: &HttpMonitorConfig, client: &Client) -> HttpCheckResult {
    let timestamp_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let method =
        reqwest::Method::from_bytes(config.method.as_bytes()).unwrap_or(reqwest::Method::GET);

    // SSRF pre-flight for an IP-literal target: reqwest never consults the custom
    // resolver for a literal host, so validate it here before any connection is
    // made. Hostnames are validated by `SsrfResolver` at connection time.
    if let Ok(url) = reqwest::Url::parse(&config.url) {
        if let Some(reason) = blocked_literal_ip(&url, config.allow_private_network) {
            debug!(monitor_id = %config.id, "HTTP monitor: {reason}");
            return failed_result(config, reason, timestamp_ms);
        }
    }

    let started = Instant::now();
    match client.request(method, &config.url).send().await {
        Ok(response) => {
            let latency_ms = started.elapsed().as_millis() as u64;
            let status = response.status().as_u16();
            let ok = status == config.expected_status;
            HttpCheckResult {
                monitor_id: config.id.clone(),
                status_code: Some(status),
                latency_ms: Some(latency_ms),
                ok,
                error: None,
                timestamp_ms,
            }
        }
        Err(e) => HttpCheckResult {
            monitor_id: config.id.clone(),
            status_code: None,
            latency_ms: None,
            ok: false,
            error: Some(check_failure_reason(&e, config)),
            timestamp_ms,
        },
    }
}

/// Why a check that got no response failed, in words (live review 2026-11-28):
/// reqwest says "error sending request for url (…)" for every one of them.
/// A refused connect and a timeout get a plain cause; anything else its
/// innermost error, which names it ("dns error: …", "invalid peer
/// certificate: …").
fn check_failure_reason(e: &reqwest::Error, config: &HttpMonitorConfig) -> String {
    let target = e
        .url()
        .and_then(|url| {
            Some(format!(
                "{}:{}",
                url.host_str()?,
                url.port_or_known_default()?
            ))
        })
        .unwrap_or_else(|| config.url.clone());
    if e.is_timeout() {
        return format!(
            "No answer from {target} within {}",
            human_timeout(config.timeout_ms)
        );
    }
    let mut innermost: &(dyn std::error::Error + 'static) = e;
    while let Some(next) = innermost.source() {
        innermost = next;
    }
    if let Some(io) = innermost.downcast_ref::<std::io::Error>() {
        if io.kind() == std::io::ErrorKind::ConnectionRefused {
            return format!("Connection refused: nothing is listening on {target}");
        }
    }
    let cause = innermost.to_string();
    if e.is_connect() {
        format!("Could not connect to {target}: {cause}")
    } else {
        cause
    }
}

/// A timeout as a reader says it: whole seconds in seconds, else milliseconds.
fn human_timeout(ms: u64) -> String {
    if ms >= 1000 && ms.is_multiple_of(1000) {
        format!("{} s", ms / 1000)
    } else {
        format!("{ms} ms")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // ── SSRF guard ────────────────────────────────────────────────────────────

    #[test]
    fn always_blocks_metadata_link_local_and_unspecified() {
        // These are blocked regardless of the opt-in — no legitimate monitor
        // targets them, and 169.254.169.254 is the cloud-metadata crown jewel.
        for (addr, label) in [
            ("0.0.0.0", "ipv4 unspecified"),
            ("169.254.169.254", "cloud metadata endpoint"),
            ("169.254.1.1", "ipv4 link-local"),
            ("255.255.255.255", "ipv4 broadcast"),
            ("::", "ipv6 unspecified"),
            ("fe80::1", "ipv6 link-local"),
            ("::ffff:169.254.169.254", "ipv4-mapped metadata"),
            // Metadata endpoints outside link-local space.
            ("100.100.100.200", "alibaba cloud metadata"),
            ("fd00:ec2::254", "aws ipv6 imds"),
            ("::ffff:100.100.100.200", "ipv4-mapped alibaba metadata"),
            // NAT64 (64:ff9b::/96) forms of blocked IPv4 targets.
            ("64:ff9b::a9fe:a9fe", "nat64 metadata"),
            ("64:ff9b::6464:64c8", "nat64 alibaba metadata"),
            ("64:ff9b::", "nat64 unspecified"),
        ] {
            let ip: IpAddr = addr.parse().unwrap();
            assert!(
                is_blocked_ip(ip, false),
                "{label} ({addr}) must be blocked (deny-internal)"
            );
            assert!(
                is_blocked_ip(ip, true),
                "{label} ({addr}) must stay blocked even with allow_private"
            );
        }
    }

    #[test]
    fn loopback_and_private_ranges_blocked_by_default_allowed_on_opt_in() {
        // Internal targets (loopback + private) are blocked by default but
        // reachable via the explicit `allowPrivateNetwork` opt-in.
        for addr in [
            "127.0.0.1",        // ipv4 loopback
            "127.5.6.7",        // ipv4 loopback range
            "10.0.0.1",         // RFC 1918
            "172.16.0.1",       // RFC 1918
            "172.31.255.255",   // RFC 1918
            "192.168.1.1",      // RFC 1918
            "::1",              // ipv6 loopback
            "::ffff:127.0.0.1", // ipv4-mapped loopback
            "fc00::1",          // ipv6 unique-local
            "fd12:3456::1",     // ipv6 unique-local
            // Shared address space (RFC 6598, 100.64/10) is internal.
            "100.64.0.1",
            "100.127.255.254",
            // NAT64 forms of loopback / private targets.
            "64:ff9b::7f00:1",
            "64:ff9b::c0a8:101",
        ] {
            let ip: IpAddr = addr.parse().unwrap();
            assert!(
                is_blocked_ip(ip, false),
                "{addr} must be blocked when internal access is denied"
            );
            assert!(
                !is_blocked_ip(ip, true),
                "{addr} must be allowed when allow_private is opted in"
            );
        }
    }

    #[test]
    fn public_addresses_are_allowed() {
        for addr in [
            "8.8.8.8",
            "1.1.1.1",
            "93.184.216.34",        // example.com
            "172.15.0.1",           // just outside 172.16/12
            "172.32.0.1",           // just outside 172.16/12
            "2606:4700:4700::1111", // public IPv6
            "100.63.255.255",       // just below 100.64/10
            "100.128.0.1",          // just above 100.64/10
            "64:ff9b::808:808",     // NAT64 of public 8.8.8.8
        ] {
            let ip: IpAddr = addr.parse().unwrap();
            assert!(
                !is_blocked_ip(ip, false),
                "{addr} is public and must be allowed"
            );
        }
    }

    #[test]
    fn blocked_literal_ip_flags_ipv4_and_ipv6_literals() {
        let blocked = reqwest::Url::parse("http://169.254.169.254/latest/meta-data/").unwrap();
        assert!(blocked_literal_ip(&blocked, false).is_some());

        let v6 = reqwest::Url::parse("http://[::1]:8080/").unwrap();
        assert!(blocked_literal_ip(&v6, false).is_some());

        // A domain host is not judged here (the resolver handles it).
        let domain = reqwest::Url::parse("http://example.com/").unwrap();
        assert!(blocked_literal_ip(&domain, false).is_none());

        // A public literal is allowed.
        let public = reqwest::Url::parse("http://8.8.8.8/").unwrap();
        assert!(blocked_literal_ip(&public, false).is_none());

        // Private literal: blocked by default, allowed on opt-in.
        let private = reqwest::Url::parse("http://192.168.1.10/").unwrap();
        assert!(blocked_literal_ip(&private, false).is_some());
        assert!(blocked_literal_ip(&private, true).is_none());
    }

    #[tokio::test]
    async fn check_once_rejects_metadata_endpoint_without_network() {
        // A monitor pointed at the metadata endpoint must fail fast with an SSRF
        // error and never attempt the request.
        let mut cfg = sample_config();
        cfg.url = "http://169.254.169.254/latest/meta-data/".into();
        let client = build_guarded_client(&cfg).expect("client builds");
        let result = check_once(&cfg, &client).await;
        assert!(!result.ok);
        assert!(result.status_code.is_none());
        let err = result.error.unwrap_or_default();
        assert!(
            err.contains("SSRF protection"),
            "error should name the SSRF guard, got: {err}"
        );
    }

    /// The live review read "error sending request for url (…)" as the reason
    /// of a failed check: it does not say what failed. It names the cause.
    #[tokio::test]
    async fn a_refused_check_says_nothing_listens_there() {
        let port = {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            listener.local_addr().unwrap().port()
        };
        let mut cfg = sample_config();
        cfg.url = format!("http://127.0.0.1:{port}/health");
        cfg.allow_private_network = true;
        let client = build_guarded_client(&cfg).expect("client builds");
        let err = check_once(&cfg, &client).await.error.unwrap_or_default();
        assert_eq!(
            err,
            format!("Connection refused: nothing is listening on 127.0.0.1:{port}")
        );
    }

    #[tokio::test]
    async fn a_silent_server_check_says_how_long_it_waited() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let _held = std::thread::spawn(move || {
            let accepted: Vec<_> = listener.incoming().take(1).collect();
            std::thread::sleep(Duration::from_secs(3));
            drop(accepted);
        });
        let mut cfg = sample_config();
        cfg.url = format!("http://127.0.0.1:{port}/health");
        cfg.allow_private_network = true;
        cfg.timeout_ms = 300;
        let client = build_guarded_client(&cfg).expect("client builds");
        let err = check_once(&cfg, &client).await.error.unwrap_or_default();
        assert_eq!(
            err,
            format!("No answer from 127.0.0.1:{port} within 300 ms")
        );
    }

    #[test]
    fn a_timeout_reads_in_seconds_when_it_is_whole_seconds() {
        assert_eq!(human_timeout(5000), "5 s");
        assert_eq!(human_timeout(1500), "1500 ms");
    }

    #[test]
    fn allow_private_network_defaults_to_false_when_absent() {
        // Configs stored before the field existed must deserialize to deny-internal.
        let json = serde_json::json!({
            "id": "m1",
            "url": "https://example.com",
            "intervalMs": 30000,
            "method": "GET",
            "expectedStatus": 200,
            "timeoutMs": 5000
        });
        let cfg: HttpMonitorConfig = serde_json::from_value(json).unwrap();
        assert!(!cfg.allow_private_network);
    }

    #[test]
    fn new_config_has_valid_uuid() {
        let cfg = HttpMonitorConfig::new(
            "https://example.com".into(),
            30_000,
            "GET".into(),
            200,
            5_000,
        );
        assert!(!cfg.id.is_empty());
        assert_eq!(cfg.expected_status, 200);
        assert_eq!(cfg.interval_ms, 30_000);
    }

    #[test]
    fn zero_interval_clamps_to_floor() {
        // A `0` interval from the UI (e.g. `Number("")` → NaN → 0 in JS) must not
        // be honored verbatim, or the poll loop busy-loops requests.
        let cfg = HttpMonitorConfig::new("https://example.com".into(), 0, "GET".into(), 200, 5_000);
        assert_eq!(cfg.interval_ms, MIN_INTERVAL_MS);
    }

    #[test]
    fn tiny_interval_clamps_to_floor() {
        // Any value below the floor is raised to the floor.
        let cfg =
            HttpMonitorConfig::new("https://example.com".into(), 50, "GET".into(), 200, 5_000);
        assert_eq!(cfg.interval_ms, MIN_INTERVAL_MS);
    }

    #[test]
    fn interval_at_floor_is_preserved() {
        let cfg = HttpMonitorConfig::new(
            "https://example.com".into(),
            MIN_INTERVAL_MS,
            "GET".into(),
            200,
            5_000,
        );
        assert_eq!(cfg.interval_ms, MIN_INTERVAL_MS);
    }

    #[test]
    fn interval_above_floor_is_preserved() {
        let cfg = HttpMonitorConfig::new(
            "https://example.com".into(),
            5_000,
            "GET".into(),
            200,
            5_000,
        );
        assert_eq!(cfg.interval_ms, 5_000);
    }

    // ── Poll scheduling: fixed cadence + failure backoff ──────────────────────

    #[test]
    fn poll_schedule_healthy_delay_is_the_interval() {
        let mut sched = PollSchedule::new(Duration::from_secs(5));
        assert_eq!(sched.record(true), Duration::from_secs(5));
        // A run of successes keeps the delay pinned at the interval.
        assert_eq!(sched.record(true), Duration::from_secs(5));
        assert_eq!(sched.base_delay(), Duration::from_secs(5));
    }

    #[test]
    fn poll_schedule_backs_off_geometrically_on_consecutive_failures() {
        let mut sched = PollSchedule::new(Duration::from_secs(5));
        // Each consecutive failure doubles the delay: 2×, 4×, 8×, 16× …
        assert_eq!(sched.record(false), Duration::from_secs(10));
        assert_eq!(sched.record(false), Duration::from_secs(20));
        assert_eq!(sched.record(false), Duration::from_secs(40));
        assert_eq!(sched.record(false), Duration::from_secs(80));
    }

    #[test]
    fn poll_schedule_backoff_is_capped() {
        let mut sched = PollSchedule::new(Duration::from_secs(1));
        // Drive many failures; the multiplier saturates at BACKOFF_MAX_MULTIPLIER
        // rather than growing without bound (or overflowing the shift).
        let mut last = Duration::ZERO;
        for _ in 0..64 {
            last = sched.record(false);
        }
        assert_eq!(
            last,
            Duration::from_secs(1) * BACKOFF_MAX_MULTIPLIER,
            "backoff must cap at BACKOFF_MAX_MULTIPLIER × interval"
        );
    }

    #[test]
    fn poll_schedule_resets_to_interval_on_success() {
        let mut sched = PollSchedule::new(Duration::from_secs(5));
        sched.record(false);
        sched.record(false);
        assert_eq!(sched.record(false), Duration::from_secs(40));
        // A single success clears the backoff immediately.
        assert_eq!(sched.record(true), Duration::from_secs(5));
    }

    /// A fake [`MonitorCheck`] for driving [`poll_loop`] under deterministic
    /// virtual time: records the (virtual) start instant of each check, returns a
    /// scripted ok/fail outcome, optionally simulates request latency, and cancels
    /// the loop once `stop_after` checks have run so the test terminates.
    struct RecordingChecker {
        outcomes: Vec<bool>,
        latency: Duration,
        stop_after: usize,
        cancel: CancellationToken,
        calls: Arc<Mutex<Vec<tokio::time::Instant>>>,
    }

    #[async_trait]
    impl MonitorCheck for RecordingChecker {
        async fn check(&self) -> HttpCheckResult {
            let n = {
                let mut calls = self.calls.lock().unwrap();
                calls.push(tokio::time::Instant::now());
                calls.len()
            };
            if self.latency > Duration::ZERO {
                tokio::time::sleep(self.latency).await;
            }
            let ok = self.outcomes.get(n - 1).copied().unwrap_or(true);
            if n >= self.stop_after {
                self.cancel.cancel();
            }
            HttpCheckResult {
                monitor_id: "m".into(),
                status_code: Some(if ok { 200 } else { 500 }),
                latency_ms: Some(0),
                ok,
                error: None,
                timestamp_ms: 0,
            }
        }
    }

    /// Drive `poll_loop` with the given checker under virtual time and return the
    /// recorded per-check start instants and their consecutive gaps.
    async fn run_recorded_loop(
        interval: Duration,
        outcomes: Vec<bool>,
        latency: Duration,
        stop_after: usize,
    ) -> Vec<Duration> {
        let cancel = CancellationToken::new();
        let calls = Arc::new(Mutex::new(Vec::new()));
        let checker = RecordingChecker {
            outcomes,
            latency,
            stop_after,
            cancel: cancel.clone(),
            calls: Arc::clone(&calls),
        };
        let events = EventChannel::new();
        // Keep a live subscriber so the subscriber-gate lets checks run.
        let _rx = events.subscribe();
        poll_loop(
            "m".into(),
            interval,
            checker,
            events,
            cancel,
            Arc::new(AtomicBool::new(false)),
            Arc::new(Mutex::new(None)),
        )
        .await;

        let instants = calls.lock().unwrap().clone();
        instants
            .windows(2)
            .map(|w| w[1].duration_since(w[0]))
            .collect()
    }

    #[tokio::test(start_paused = true)]
    async fn poll_loop_holds_fixed_cadence_despite_check_latency() {
        // With a 1s interval and a 300ms-latency check, successive checks must
        // start ~1s apart (fixed cadence), NOT 1.3s apart — the period must not
        // drift by the request duration.
        let interval = Duration::from_secs(1);
        let gaps = run_recorded_loop(interval, vec![true; 4], Duration::from_millis(300), 4).await;
        assert_eq!(gaps.len(), 3);
        for gap in gaps {
            assert_eq!(gap, interval, "poll period must not drift by check latency");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn poll_loop_backs_off_while_the_host_keeps_failing() {
        // A perpetually-failing host is probed at a growing interval, not hammered
        // every interval. Gaps after each failure: 2×, 4×, 8×.
        let interval = Duration::from_secs(1);
        let gaps = run_recorded_loop(interval, vec![false; 4], Duration::ZERO, 4).await;
        assert_eq!(
            gaps,
            vec![
                Duration::from_secs(2),
                Duration::from_secs(4),
                Duration::from_secs(8),
            ]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn poll_loop_resets_cadence_after_recovery() {
        // Fail twice (backing off), then recover: the delay after the success
        // snaps back to the base interval.
        let interval = Duration::from_secs(1);
        // checks: fail, fail, ok, ok → gaps reflect the delay chosen AFTER each
        // check: 2× (fail1), 4× (fail2), 1× (success resets), then stop.
        let gaps =
            run_recorded_loop(interval, vec![false, false, true, true], Duration::ZERO, 4).await;
        assert_eq!(
            gaps,
            vec![
                Duration::from_secs(2),
                Duration::from_secs(4),
                Duration::from_secs(1),
            ]
        );
    }

    // ── Subscriber gating: no work without a listener ─────────────────────────

    #[test]
    fn should_check_requires_running_and_a_subscriber() {
        // A check runs only while not paused AND at least one subscriber listens.
        assert!(should_check(false, 1), "running + subscriber → check");
        assert!(should_check(false, 3), "multiple subscribers still checks");
        assert!(!should_check(false, 0), "no subscriber → skip");
        assert!(
            !should_check(true, 1),
            "paused → skip even with a subscriber"
        );
        assert!(!should_check(true, 0), "paused and unsubscribed → skip");
    }

    /// Build a `RecordingChecker` that never self-cancels, so the loop's own
    /// idle/gating behavior (not the checker) decides when checks happen. The
    /// caller drives cancellation externally.
    fn non_stopping_checker(
        cancel: CancellationToken,
        calls: Arc<Mutex<Vec<tokio::time::Instant>>>,
    ) -> RecordingChecker {
        RecordingChecker {
            outcomes: vec![true; 64],
            latency: Duration::ZERO,
            stop_after: usize::MAX,
            cancel,
            calls,
        }
    }

    #[tokio::test(start_paused = true)]
    async fn poll_loop_does_no_checks_without_a_subscriber() {
        // A launched-but-unobserved monitor must fire zero HTTP checks:
        // with no subscriber the loop only idles.
        let interval = Duration::from_secs(1);
        let cancel = CancellationToken::new();
        let calls = Arc::new(Mutex::new(Vec::new()));
        let events = EventChannel::new(); // no subscriber
        let handle = tokio::spawn(poll_loop(
            "m".into(),
            interval,
            non_stopping_checker(cancel.clone(), Arc::clone(&calls)),
            events,
            cancel.clone(),
            Arc::new(AtomicBool::new(false)),
            Arc::new(Mutex::new(None)),
        ));

        // Let several intervals elapse in virtual time, then stop the loop.
        tokio::time::sleep(interval * 5).await;
        cancel.cancel();
        handle.await.unwrap();

        assert!(
            calls.lock().unwrap().is_empty(),
            "no HTTP check may fire while nothing is subscribed"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn poll_loop_resumes_checks_once_a_subscriber_appears() {
        // While unsubscribed the loop idles; the moment a subscriber appears it
        // resumes checking.
        let interval = Duration::from_secs(1);
        let cancel = CancellationToken::new();
        let calls = Arc::new(Mutex::new(Vec::new()));
        let events = EventChannel::new();
        let subscribe_handle = events.clone();
        let handle = tokio::spawn(poll_loop(
            "m".into(),
            interval,
            non_stopping_checker(cancel.clone(), Arc::clone(&calls)),
            events,
            cancel.clone(),
            Arc::new(AtomicBool::new(false)),
            Arc::new(Mutex::new(None)),
        ));

        // No subscriber for a few intervals → still zero checks.
        tokio::time::sleep(interval * 3).await;
        assert!(
            calls.lock().unwrap().is_empty(),
            "must stay idle until subscribed"
        );

        // A subscriber appears; checks resume on the next tick(s).
        let _rx = subscribe_handle.subscribe();
        tokio::time::sleep(interval * 3).await;
        cancel.cancel();
        handle.await.unwrap();

        assert!(
            !calls.lock().unwrap().is_empty(),
            "checks must resume once a subscriber is present"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn poll_loop_idles_while_unobserved_keeps_last_result_and_resumes_promptly() {
        // The full observer-gate lifecycle of a *running* monitor (#2811):
        // observed → checks; observer gone → zero checks, last result still
        // cached for listing; observed again → a check within one interval.
        let interval = Duration::from_secs(1);
        let cancel = CancellationToken::new();
        let calls = Arc::new(Mutex::new(Vec::new()));
        let last_result = Arc::new(Mutex::new(None));
        let events = EventChannel::new();
        let subscribe_handle = events.clone();
        let rx = events.subscribe();
        let handle = tokio::spawn(poll_loop(
            "m".into(),
            interval,
            non_stopping_checker(cancel.clone(), Arc::clone(&calls)),
            events,
            cancel.clone(),
            Arc::new(AtomicBool::new(false)),
            Arc::clone(&last_result),
        ));

        // Observed: checks at t=0, 1, 2.
        tokio::time::sleep(interval * 5 / 2).await;
        let observed_checks = calls.lock().unwrap().len();
        assert_eq!(
            observed_checks, 3,
            "an observed monitor checks every interval"
        );
        assert!(last_result.lock().unwrap().is_some());

        // The observer goes away: several intervals pass with no check at all.
        drop(rx);
        tokio::time::sleep(interval * 5).await;
        assert_eq!(
            calls.lock().unwrap().len(),
            observed_checks,
            "no HTTP check may fire while the running monitor is unobserved"
        );
        assert!(
            last_result.lock().unwrap().as_ref().is_some_and(|r| r.ok),
            "the last result must stay cached (listable) while idle"
        );

        // Observed again: the next tick (at most one interval away) checks.
        let _rx = subscribe_handle.subscribe();
        let resubscribed_at = tokio::time::Instant::now();
        tokio::time::sleep(interval).await;
        cancel.cancel();
        handle.await.unwrap();

        let calls = calls.lock().unwrap();
        assert_eq!(
            calls.len(),
            observed_checks + 1,
            "exactly one resumed check"
        );
        assert!(
            calls[observed_checks].duration_since(resubscribed_at) <= interval,
            "checks must resume within one interval of an observer returning"
        );
    }

    /// Obtain a genuine `reqwest::Error` offline so the build-failure branch can
    /// be exercised without forcing `Client::builder().build()` to actually fail
    /// (which is impractical). A blocking request to a malformed URL fails at the
    /// URL-parse stage — no network required — giving a real `reqwest::Error`
    /// that stands in for a build error in [`build_client_outcome`].
    fn a_reqwest_error() -> reqwest::Error {
        reqwest::blocking::Client::new()
            .get("http://[invalid-url")
            .send()
            .expect_err("malformed URL must yield a reqwest::Error")
    }

    #[test]
    fn client_build_failure_surfaces_as_failed_check_result() {
        // Gap #4 regression: a client-build failure must NOT silently early-return
        // (leaving a stuck "checking…" zombie). It must map to a failed
        // HttpCheckResult so the UI shows the monitor as errored.
        let cfg = HttpMonitorConfig::new(
            "https://example.com".into(),
            5_000,
            "GET".into(),
            200,
            5_000,
        );
        let err = a_reqwest_error();

        match build_client_outcome(&cfg, Err(err)) {
            ClientBuildOutcome::Failed(result) => {
                assert_eq!(result.monitor_id, cfg.id);
                assert!(!result.ok, "failed build must produce ok == false");
                assert!(
                    result.error.is_some(),
                    "failed build must carry an error message"
                );
                assert!(
                    result
                        .error
                        .as_deref()
                        .unwrap_or("")
                        .contains("failed to build HTTP client"),
                    "error should describe the client-build failure"
                );
                assert!(result.status_code.is_none());
                assert!(result.latency_ms.is_none());
            }
            ClientBuildOutcome::Ready(_) => {
                panic!("build error must map to a Failed outcome, not Ready")
            }
        }
    }

    #[test]
    fn client_build_success_yields_ready_outcome() {
        let cfg = HttpMonitorConfig::new(
            "https://example.com".into(),
            5_000,
            "GET".into(),
            200,
            5_000,
        );
        let ok_client = Client::builder().build().expect("default client builds");

        match build_client_outcome(&cfg, Ok(ok_client)) {
            ClientBuildOutcome::Ready(_) => {}
            ClientBuildOutcome::Failed(_) => {
                panic!("a successful build must map to Ready, not Failed")
            }
        }
    }

    /// #5789: the name and description are optional and backward
    /// compatible — a stored monitor without them loads as none and saves
    /// without the keys; set ones round-trip.
    #[test]
    fn name_and_description_are_optional_and_round_trip() {
        let json = r#"{"id":"m","url":"https://example.com","intervalMs":30000,
            "method":"GET","expectedStatus":200,"timeoutMs":5000}"#;
        let mut config: HttpMonitorConfig = serde_json::from_str(json).unwrap();
        assert_eq!(config.name, None);
        assert_eq!(config.description, None);
        let saved = serde_json::to_string(&config).unwrap();
        assert!(!saved.contains("name") && !saved.contains("description"));

        config.name = Some("Shop".into());
        config.description = Some("Front page health".into());
        let back: HttpMonitorConfig =
            serde_json::from_str(&serde_json::to_string(&config).unwrap()).unwrap();
        assert_eq!(back.name.as_deref(), Some("Shop"));
        assert_eq!(back.description.as_deref(), Some("Front page health"));
    }

    /// #9935: a monitor's folder is optional and backward compatible — one
    /// stored before folders loads at the top level and saves without the
    /// key; a set one round-trips.
    #[test]
    fn folder_is_optional_and_round_trips() {
        let json = r#"{"id":"m","url":"https://example.com","intervalMs":30000,
            "method":"GET","expectedStatus":200,"timeoutMs":5000}"#;
        let mut config: HttpMonitorConfig = serde_json::from_str(json).unwrap();
        assert_eq!(config.folder_id, None);
        assert!(!serde_json::to_string(&config).unwrap().contains("folderId"));

        config.set_folder_id(Some("prod".into()));
        let back: HttpMonitorConfig =
            serde_json::from_str(&serde_json::to_string(&config).unwrap()).unwrap();
        assert_eq!(back.folder_id(), Some("prod"));
    }

    // ── Service trait impl ────────────────────────────────────────────────────

    fn sample_config() -> HttpMonitorConfig {
        HttpMonitorConfig::new(
            "https://example.com".into(),
            30_000,
            "GET".into(),
            200,
            5_000,
        )
    }

    #[test]
    fn service_metadata_and_capabilities() {
        let svc = HttpMonitorService::new();
        assert_eq!(svc.service_id(), SERVICE_ID);
        assert_eq!(svc.display_name(), DISPLAY_NAME);

        let caps = svc.capabilities();
        assert!(caps.configurable);
        assert!(caps.emits_events);
        // A network probe may run on an agent — it is not desktop-only.
        assert!(!caps.desktop_only);

        // The schema exposes the config fields (camelCase keys).
        let schema = svc.settings_schema();
        let keys: Vec<String> = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter().map(|f| f.key.clone()))
            .collect();
        for expected in ["url", "intervalMs", "method", "expectedStatus", "timeoutMs"] {
            assert!(
                keys.contains(&expected.to_string()),
                "missing field {expected}"
            );
        }
    }

    #[test]
    fn register_http_monitor_populates_a_registry() {
        // The shared registry helper exposes the monitor with its run-location
        // metadata, so the desktop and the agent register an identical service.
        let mut registry = ServiceRegistry::new();
        register_http_monitor(&mut registry);
        let svc = registry
            .available_services()
            .into_iter()
            .find(|s| s.service_id == SERVICE_ID)
            .expect("http monitor must be registered");
        assert_eq!(svc.display_name, DISPLAY_NAME);
        assert!(svc.capabilities.emits_events);
        assert!(!svc.capabilities.desktop_only);
        // The factory yields a fresh, stopped service.
        let created = registry.create(SERVICE_ID).expect("create");
        assert_eq!(created.service_id(), SERVICE_ID);
        assert_eq!(created.status(), ServiceStatus::Stopped);
    }

    #[test]
    fn new_service_is_stopped_with_no_config() {
        let svc = HttpMonitorService::new();
        assert_eq!(svc.status(), ServiceStatus::Stopped);
        assert!(!svc.is_running());
        // No config yet → nothing to list.
        assert!(svc.state().is_none());
    }

    #[test]
    fn stopped_with_lists_as_not_running_and_does_no_work() {
        // A persisted monitor loaded on launch is listed but stopped —
        // no poll loop, no network work — until the user resumes it.
        let cfg = sample_config();
        let id = cfg.id.clone();
        let svc = HttpMonitorService::stopped_with(cfg);
        assert_eq!(svc.status(), ServiceStatus::Stopped);
        assert!(!svc.is_running());
        let state = svc.state().expect("a config-loaded monitor is listed");
        assert_eq!(state.config.id, id);
        assert!(!state.running, "loaded monitor must not be running");
        assert!(!state.paused);
    }

    #[test]
    fn stopped_with_can_be_resumed_into_a_running_loop() {
        // The user opting the monitor in re-spawns the loop with the same config
        // (work is on-demand, not on launch).
        let mut svc = HttpMonitorService::stopped_with(sample_config());
        assert!(!svc.is_running());
        svc.resume();
        assert!(svc.is_running());
        assert_eq!(svc.status(), ServiceStatus::Running);
        svc.shutdown();
    }

    #[test]
    fn set_config_replaces_the_settings_and_a_resume_runs_them() {
        // #6343: editing a saved monitor keeps the service (its id, event
        // channel and last result) and swaps only its settings.
        let mut svc = HttpMonitorService::stopped_with(sample_config());
        let mut edited = sample_config();
        edited.url = "http://127.0.0.1:9/edited".into();
        edited.name = Some("Edited".into());
        svc.set_config(edited.clone());
        let state = svc.state().expect("listed");
        assert_eq!(state.config.url, edited.url);
        assert_eq!(state.config.name.as_deref(), Some("Edited"));
        assert!(
            !state.running,
            "a new config does not start a stopped monitor"
        );
        svc.resume();
        assert!(svc.is_running());
        assert_eq!(svc.state().expect("listed").config.url, edited.url);
        svc.shutdown();
    }

    #[tokio::test]
    async fn start_rejects_invalid_config() {
        let mut svc = HttpMonitorService::new();
        // Missing required fields → InvalidConfig, not a panic.
        let err = svc.start(serde_json::json!({ "url": "x" })).await;
        assert!(matches!(err, Err(ServiceError::InvalidConfig(_))));
        assert_eq!(svc.status(), ServiceStatus::Stopped);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn start_runs_and_emits_check_events_through_event_channel() {
        // Point the monitor at a fast local sink so a real check completes
        // quickly; assert the result arrives on the core EventChannel (not a
        // Tauri emitter).
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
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

        let mut cfg = sample_config();
        cfg.url = format!("http://{addr}/");
        cfg.interval_ms = MIN_INTERVAL_MS;
        // The test sink binds on loopback; opt in so the SSRF guard allows it.
        cfg.allow_private_network = true;
        let cfg_id = cfg.id.clone();

        let mut svc = HttpMonitorService::new();
        let mut rx = svc.subscribe_events();
        svc.start(serde_json::to_value(&cfg).unwrap())
            .await
            .expect("start");
        assert_eq!(svc.status(), ServiceStatus::Running);
        assert!(svc.is_running());

        let event = tokio::time::timeout(Duration::from_secs(5), rx.recv())
            .await
            .expect("a check event must arrive within 5s")
            .expect("event channel delivers");
        assert_eq!(event.kind, CHECK_EVENT_KIND);
        let result: HttpCheckResult = serde_json::from_value(event.payload).unwrap();
        assert_eq!(result.monitor_id, cfg_id);
        assert_eq!(result.status_code, Some(200));
        assert!(result.ok);

        svc.stop().await.expect("stop");
        assert_eq!(svc.status(), ServiceStatus::Stopped);
        assert!(!svc.is_running());
    }

    #[tokio::test]
    async fn stop_keeps_config_for_listing_and_resume() {
        let mut svc = HttpMonitorService::new();
        let cfg = sample_config();
        let cfg_id = cfg.id.clone();
        // Use a non-routable address so no real request completes during the test.
        let mut cfg2 = cfg.clone();
        cfg2.url = "http://127.0.0.1:1/".into();
        svc.start(serde_json::to_value(&cfg2).unwrap())
            .await
            .expect("start");
        svc.stop().await.expect("stop");

        // Stopped keeps the monitor listed (config retained) as running:false.
        let state = svc.state().expect("state after stop");
        assert_eq!(state.config.id, cfg_id);
        assert!(!state.running);
        assert!(!state.paused);
    }

    #[tokio::test]
    async fn pause_and_resume_toggle_the_flag_in_place() {
        let mut svc = HttpMonitorService::new();
        let mut cfg = sample_config();
        cfg.url = "http://127.0.0.1:1/".into();
        svc.start(serde_json::to_value(&cfg).unwrap())
            .await
            .expect("start");

        assert!(!svc.is_paused());
        svc.pause();
        assert!(svc.is_paused());
        assert!(svc.is_running(), "pause keeps the loop alive");
        assert!(svc.state().unwrap().paused);

        svc.resume();
        assert!(!svc.is_paused());
        assert!(svc.is_running());
    }

    #[tokio::test]
    async fn service_trait_pause_resume_toggle_the_flag_in_place() {
        // The trait-level `Service::pause`/`resume` (used by the agent host over
        // `service.pause`/`service.resume`, #2607) delegate to the inherent
        // in-place pause: the loop stays alive, only the flag flips.
        let mut svc = HttpMonitorService::new();
        let mut cfg = sample_config();
        cfg.url = "http://127.0.0.1:1/".into();
        Service::start(&mut svc, serde_json::to_value(&cfg).unwrap())
            .await
            .expect("start");

        assert!(!svc.is_paused());
        Service::pause(&mut svc).await.expect("pause");
        assert!(svc.is_paused());
        assert!(svc.is_running(), "trait pause keeps the loop alive");

        Service::resume(&mut svc).await.expect("resume");
        assert!(!svc.is_paused());
        assert!(svc.is_running());
    }

    #[tokio::test]
    async fn resume_restarts_a_stopped_monitor_with_same_config() {
        let mut svc = HttpMonitorService::new();
        let mut cfg = sample_config();
        cfg.url = "http://127.0.0.1:1/".into();
        let cfg_id = cfg.id.clone();
        svc.start(serde_json::to_value(&cfg).unwrap())
            .await
            .expect("start");
        svc.stop().await.expect("stop");
        assert!(!svc.is_running());

        // Resuming a stopped monitor re-spawns the loop, reusing the same id.
        svc.resume();
        assert!(svc.is_running());
        assert_eq!(svc.status(), ServiceStatus::Running);
        assert_eq!(svc.state().unwrap().config.id, cfg_id);
    }
}
