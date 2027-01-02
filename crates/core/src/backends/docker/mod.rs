//! Docker backend implementing [`ConnectionType`].
//!
//! Provides terminal I/O to Docker containers with in-container file
//! browsing via `docker exec`. Uses the [`bollard`] crate for async
//! Docker API access instead of shelling out to the Docker CLI.

mod existing;
mod exit;
mod file_browser;
mod hook;
mod image;
mod list;
mod monitoring;
mod process;
mod reaper;
mod reattach;
mod runtime;
mod shell;
mod stream;
mod transfer;
mod user;

use crate::connection::placeholder::{blank_placeholder, example_placeholder};
use crate::util::quote_name::quote_name;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use bollard::container::{
    Config, CreateContainerOptions, RemoveContainerOptions, StopContainerOptions,
};
use bollard::exec::{CreateExecOptions, ResizeExecOptions, StartExecOptions, StartExecResults};
use bollard::models::HostConfig;
use futures_util::StreamExt;
use tokio_util::sync::CancellationToken;
use tracing::{debug, info, warn};

use crate::config::{ContainerMode, ContainerRuntime, DockerConfig, VolumeMount};
use crate::connection::editor_skeleton::{environment_group, options_group, EditorSkeleton};
use crate::connection::shared_fields;
use crate::connection::{
    Capabilities, Condition, ConnectionType, FieldType, OutputReceiver, OutputSender, PromptProbe,
    SelectOption, SettingsField, SettingsSchema,
};
use crate::errors::{ConnectFailureKind, SessionError};
use crate::files::FileBrowser;
use crate::monitoring::{
    ExecMonitoringProvider, ExecProcessManager, MonitoringProvider, ProcessManager,
};
use crate::session::docker::{parse_compose_target, validate_docker_config};

pub use self::list::{
    list_containers, pick_compose_container, summarize_containers, ContainerInfo,
};
pub use self::reaper::{reap_orphaned_containers, MANAGED_LABEL};
pub use self::reattach::{
    check_reattach_identity, reattach_transfer_target, short_container_id, ReattachError,
};
#[cfg(all(test, unix))]
pub(crate) use self::transfer::host_exec::HostExec;
pub use self::transfer::{
    docker_transfer_target_of, ContainerCaps, DockerTransferTarget, ExecReader, ExecWriter,
    UploadPlan,
};

use self::file_browser::DockerFileBrowser;
use self::monitoring::docker_monitoring_provider;
use self::process::docker_process_manager;
use self::shell::{shell_command, shell_suggestions, AUTO_SHELL_LABEL};

use crate::output::early::EarlyOutput;

/// Default container name prefix.
const CONTAINER_PREFIX: &str = "termihub";

/// Docker backend using `bollard`, implementing [`ConnectionType`].
///
/// # Lifecycle
///
/// 1. Create with [`Docker::new()`] (disconnected state).
/// 2. Call [`connect()`](ConnectionType::connect) with settings JSON.
/// 3. Use [`write()`](ConnectionType::write),
///    [`subscribe_output()`](ConnectionType::subscribe_output) for I/O.
/// 4. Optional: [`file_browser()`](ConnectionType::file_browser).
/// 5. Call [`disconnect()`](ConnectionType::disconnect) to clean up.
pub struct Docker {
    /// State is `None` when disconnected, `Some` when connected.
    state: Option<ConnectedState>,
    /// The output sender is stored so `subscribe_output()` can replace
    /// the channel. The reader task also holds a reference and picks up
    /// the replacement on its next iteration.
    output_tx: Arc<Mutex<Option<OutputSender>>>,
    /// Holds the connect-time output channel until the first subscriber takes
    /// it, so the exec's first output (a prompt, a banner) is not lost (#7317).
    early_output: EarlyOutput,
    /// File browser provider, created on connect.
    file_browser_provider: Option<Arc<DockerFileBrowser>>,
    /// System-monitoring provider, created on connect (#3182). Reads `/proc`
    /// inside the container via `docker exec` through the shared exec-based
    /// provider.
    /// Shared (`Arc`) so [`monitoring_handle`](ConnectionType::monitoring_handle)
    /// can hand it out — the agent's session daemon runs it (#3871).
    monitoring_provider: Option<Arc<ExecMonitoringProvider>>,
    /// Process manager (list / kill via `docker exec`), created on connect.
    /// Held in an `Arc` so [`process_manager`](ConnectionType::process_manager)
    /// hands out an owned clone.
    process_manager: Option<Arc<ExecProcessManager>>,
}

/// Internal state of an active Docker connection.
struct ConnectedState {
    /// The bollard Docker client.
    client: bollard::Docker,
    /// Docker container ID (full hash).
    container_id: String,
    /// The exec instance ID for the interactive shell.
    exec_id: String,
    /// Whether this session owns the container's lifecycle. `true` for a
    /// container this connect created ([`ContainerMode::New`]); `false` when the
    /// session merely exec'd into a user-provided running container
    /// ([`ContainerMode::Existing`]). When `false` the container is
    /// NEVER stopped or removed on disconnect/drop — it belongs to the user.
    manage_container: bool,
    /// Whether to remove the container on disconnect. Only honoured when
    /// [`manage_container`](Self::manage_container) is `true`.
    remove_on_exit: bool,
    /// Shared alive flag — set to `false` to signal the reader task to stop.
    alive: Arc<AtomicBool>,
    /// The session's exit status once it ended on its own (#5783): the shell
    /// the user exited, or the container that stopped under it.
    exit_status: exit::ExitStatusSlot,
    /// Sender for writing to the exec stdin.
    stdin_tx: tokio::sync::mpsc::Sender<Vec<u8>>,
    /// Watches the exec's output for a settled prompt (the initial command's
    /// cue) and hides the opt-in shell hook's echo (#9504).
    tap: Arc<hook::ExecTap>,
    /// Set to `true` by a graceful [`disconnect()`](ConnectionType::disconnect)
    /// before the state is dropped, so the [`Drop`] guard below becomes a no-op.
    /// The graceful path and the guard must never both tear the container down.
    disconnected: bool,
}

/// Best-effort stop (and optional force-remove) of a container that backed an
/// active session. Shared by the graceful [`disconnect()`](ConnectionType::disconnect)
/// path and the [`Drop`] guard on [`ConnectedState`] so both tear down a
/// container identically. Every error is logged, never propagated — teardown is
/// always best-effort. `t: 5` mirrors the stop timeout used elsewhere.
///
/// Distinct from [`cleanup_container`], which always force-removes because it
/// runs for a container created during a *failed* connect that the user never
/// wanted; here `remove_on_exit` is honoured for a container that served a real
/// session.
async fn teardown_container(client: &bollard::Docker, container_id: &str, remove_on_exit: bool) {
    if let Err(e) = client
        .stop_container(container_id, Some(StopContainerOptions { t: 5 }))
        .await
    {
        warn!(container_id = %container_id, "Failed to stop container: {e}");
    }

    if remove_on_exit {
        if let Err(e) = client
            .remove_container(
                container_id,
                Some(RemoveContainerOptions {
                    force: true,
                    ..Default::default()
                }),
            )
            .await
        {
            warn!(container_id = %container_id, "Failed to remove container: {e}");
        }
    }
}

impl Drop for ConnectedState {
    /// Best-effort teardown: guarantees the container is stopped
    /// (and removed when `remove_on_exit`) even when the connected state is
    /// dropped WITHOUT a graceful [`disconnect()`](ConnectionType::disconnect) —
    /// a panic/early-return before it could run, or a manager that forgets.
    ///
    /// Stopping/removing a container is an async `bollard` round-trip that
    /// **cannot be awaited** in a synchronous `Drop` (and `block_on` from a
    /// `Drop` running on a tokio worker thread would panic or deadlock). So the
    /// teardown is **detached** onto the current tokio runtime via
    /// [`Handle::spawn`](tokio::runtime::Handle::spawn) — but only when a runtime
    /// handle is actually available. With no runtime in scope there is no safe
    /// way to reach the daemon from `Drop`, so we log and skip rather than risk a
    /// panic; full container teardown then remains
    /// [`disconnect()`](ConnectionType::disconnect)'s job (the graceful path).
    /// The started-then-failed-connect leak window is already closed separately
    /// by [`cleanup_container`].
    ///
    /// When [`disconnect()`](ConnectionType::disconnect) already ran it set
    /// `disconnected = true` and this is a no-op, so the container is never torn
    /// down twice.
    fn drop(&mut self) {
        if self.disconnected {
            return;
        }
        self.alive.store(false, Ordering::SeqCst);

        // A container the user owns (exec-into-existing) is never torn down — we
        // only exec'd into it, we did not create it. Signal the reader
        // task to stop (done above) but leave the container running.
        if !self.manage_container {
            return;
        }

        // A detached async teardown needs a runtime to run on. If Drop is not
        // running under one (e.g. a plain thread), there is nothing safe to do
        // here — never block, never panic.
        let Ok(handle) = tokio::runtime::Handle::try_current() else {
            warn!(
                container_id = %self.container_id,
                "Docker connected state dropped without disconnect and no tokio \
                 runtime is available; container may leak"
            );
            return;
        };

        let client = self.client.clone();
        let container_id = self.container_id.clone();
        let remove_on_exit = self.remove_on_exit;
        handle.spawn(async move {
            teardown_container(&client, &container_id, remove_on_exit).await;
        });
    }
}

impl Docker {
    /// Create a new disconnected `Docker` instance.
    pub fn new() -> Self {
        Self {
            state: None,
            output_tx: Arc::new(Mutex::new(None)),
            early_output: EarlyOutput::new(),
            file_browser_provider: None,
            monitoring_provider: None,
            process_manager: None,
        }
    }
}

impl Docker {
    /// Full id of the container backing the active session, or `None` while
    /// disconnected. Lets a caller address the exact container this session
    /// created or attached to (e.g. a test's guaranteed cleanup, #3888).
    pub fn container_id(&self) -> Option<&str> {
        self.state.as_ref().map(|s| s.container_id.as_str())
    }
}

impl Default for Docker {
    fn default() -> Self {
        Self::new()
    }
}

/// Return the Podman socket URI for the current platform, if detectable.
///
/// Checks (in priority order):
/// - `$CONTAINER_HOST` / `$DOCKER_HOST` environment variables (bollard reads these already,
///   but we use them for the explicit-Podman path too)
/// - XDG_RUNTIME_DIR / well-known paths for Podman machine sockets (Unix)
/// - macOS Podman machine API socket under `$TMPDIR` (see #1622)
/// - Named-pipe path for Podman machine on Windows
///
/// The environment/filesystem discovery lives in
/// [`runtime::discover_podman_socket_env`]; the ordered decision itself is the
/// pure [`runtime::resolve_podman_socket_uri`], so the socket-selection logic is
/// unit-tested without a live Podman host.
#[cfg(unix)]
fn podman_socket_uri() -> Option<String> {
    runtime::resolve_podman_socket_uri(&runtime::discover_podman_socket_env())
}

#[cfg(windows)]
fn podman_socket_uri() -> Option<String> {
    Some("npipe:////./pipe/podman-machine-default".to_string())
}

/// Connect to the appropriate container runtime based on the config.
///
/// Unlike a bare `connect_with_local_defaults()`, this honours the **Docker
/// CLI context** for the `Docker`/`Auto` paths and verifies the daemon
/// identity, so an explicit `Docker` selection can never silently land on a
/// Podman daemon behind a hijacked `/var/run/docker.sock` (issue #1600):
///
/// - `Docker`: resolves the endpoint the Docker CLI would use (`DOCKER_HOST`,
///   else the active `docker context`), else the platform default socket. It
///   then queries `/version` and **fails loudly** if the daemon is Podman.
/// - `Auto`: prefers that same Docker endpoint, verified by an actual
///   `/version` round-trip; if it is unreachable, falls back to the Podman
///   socket. (The old check only fired when the client failed to *construct*,
///   which never happened in practice.)
/// - `Podman`: connects directly to the Podman socket and verifies it is
///   reachable.
///
/// Public so anything that must observe *the same daemon a session reaches* —
/// notably the live integration tests (#3888) — resolves the endpoint through
/// this one function instead of re-deriving it (a bare
/// `connect_with_local_defaults()` ignores the Docker CLI context and, on a
/// multi-runtime host, silently reaches a different daemon).
pub async fn connect_to_runtime(
    runtime: &ContainerRuntime,
) -> Result<bollard::Docker, SessionError> {
    match runtime {
        ContainerRuntime::Docker => connect_docker().await,
        ContainerRuntime::Auto => connect_auto().await,
        ContainerRuntime::Podman => {
            let uri = podman_socket_uri().ok_or_else(|| {
                runtime_unavailable(
                    "Could not determine Podman socket path. Ensure a Podman machine is \
                     running (`podman machine start`) or set CONTAINER_HOST to the socket.",
                )
            })?;
            let client = connect_via_uri(&uri)?;
            client.version().await.map_err(|e| {
                runtime_unavailable(format!(
                    "Selected runtime is Podman but the socket at {uri} is unreachable: {e}"
                ))
            })?;
            info!(endpoint = %uri, runtime = "podman", "Connected to Podman runtime");
            Ok(client)
        }
    }
}

/// The container runtime (Docker daemon / Podman socket) could not be reached
/// — typed so the failure screen says "Docker is not running" (#6588).
fn runtime_unavailable(message: impl Into<String>) -> SessionError {
    SessionError::classified(ConnectFailureKind::RuntimeUnavailable, message)
}

/// Why inspecting the attach target `name` failed (#6588): a missing
/// container — or one the daemon will not show us — is
/// [`ConnectFailureKind::NotFound`], so the curated "Container not found" hint
/// shows; a runtime that dropped away under the request is
/// [`ConnectFailureKind::RuntimeUnavailable`].
fn existing_container_inspect_error(name: &str, error: &bollard::errors::Error) -> SessionError {
    match error {
        bollard::errors::Error::DockerResponseServerError { .. } => SessionError::classified(
            ConnectFailureKind::NotFound,
            format!(
                "Container {name} was not found or is not accessible: {error}",
                name = quote_name(&name)
            ),
        ),
        _ => runtime_unavailable(format!(
            "Could not ask the container runtime about container {name}: {error}",
            name = quote_name(&name)
        )),
    }
}

/// The attach target `name` exists but is stopped (#6588).
fn existing_container_not_running(name: &str) -> SessionError {
    SessionError::classified(
        ConnectFailureKind::NotRunning,
        format!("Container {name} is not running", name = quote_name(&name)),
    )
}

/// Construct a client for the Docker CLI's active endpoint, returning the
/// client together with a human-readable label of the endpoint used.
fn connect_docker_endpoint() -> Result<(bollard::Docker, String), SessionError> {
    match runtime::resolve_docker_endpoint() {
        Some(uri) => {
            let client = connect_via_uri(&uri)?;
            Ok((client, uri))
        }
        None => {
            let client = bollard::Docker::connect_with_local_defaults().map_err(|e| {
                SessionError::SpawnFailed(format!("Failed to connect to Docker daemon: {e}"))
            })?;
            Ok((client, "platform default socket".to_string()))
        }
    }
}

/// Explicit-`Docker` path: connect to the Docker CLI endpoint and reject a
/// Podman daemon rather than silently using it.
async fn connect_docker() -> Result<bollard::Docker, SessionError> {
    let (client, endpoint) = connect_docker_endpoint()?;
    let version = client.version().await.map_err(|e| {
        runtime_unavailable(format!(
            "Selected runtime is Docker but the daemon at {endpoint} is unreachable: {e}"
        ))
    })?;
    if runtime::version_is_podman(&version) {
        let server = version.version.as_deref().unwrap_or("unknown");
        return Err(SessionError::SpawnFailed(format!(
            "Selected runtime is Docker but the daemon at {endpoint} is Podman (server {server}). \
             Check your Docker CLI context (`docker context ls`) or set DOCKER_HOST to a Docker endpoint."
        )));
    }
    info!(endpoint = %endpoint, runtime = "docker", "Connected to Docker runtime");
    Ok(client)
}

/// `Auto` path: prefer the real Docker endpoint (verified by a `/version`
/// round-trip), falling back to the Podman socket only when Docker is
/// genuinely unreachable.
async fn connect_auto() -> Result<bollard::Docker, SessionError> {
    match connect_docker_endpoint() {
        Ok((client, endpoint)) => match client.version().await {
            Ok(version) => {
                let detected = if runtime::version_is_podman(&version) {
                    "podman"
                } else {
                    "docker"
                };
                info!(endpoint = %endpoint, runtime = detected, "Auto-selected container runtime");
                return Ok(client);
            }
            Err(e) => {
                debug!(endpoint = %endpoint, error = %e, "Default Docker endpoint unreachable; trying Podman");
            }
        },
        Err(e) => {
            debug!(error = %e, "Could not construct default Docker client; trying Podman");
        }
    }

    let uri = podman_socket_uri().ok_or_else(|| {
        runtime_unavailable("Failed to reach Docker daemon and no Podman socket found")
    })?;
    let client = connect_via_uri(&uri)?;
    client.version().await.map_err(|e| {
        runtime_unavailable(format!(
            "Failed to reach Docker daemon; Podman socket at {uri} is also unreachable: {e}"
        ))
    })?;
    info!(endpoint = %uri, runtime = "podman", "Auto-selected Podman runtime (Docker unavailable)");
    Ok(client)
}

/// Connect to a container runtime via an explicit URI string.
fn connect_via_uri(uri: &str) -> Result<bollard::Docker, SessionError> {
    #[cfg(unix)]
    if uri.starts_with("unix://") {
        return bollard::Docker::connect_with_unix(uri, 120, bollard::API_DEFAULT_VERSION).map_err(
            |e| {
                SessionError::SpawnFailed(format!(
                    "Failed to connect to container socket at {uri}: {e}"
                ))
            },
        );
    }

    if uri.starts_with("npipe://") || uri.starts_with("npipe:") {
        let pipe_name = uri
            .trim_start_matches("npipe://")
            .trim_start_matches("npipe:");
        #[cfg(windows)]
        return bollard::Docker::connect_with_named_pipe(
            pipe_name,
            120,
            bollard::API_DEFAULT_VERSION,
        )
        .map_err(|e| {
            SessionError::SpawnFailed(format!(
                "Failed to connect to container named pipe at {pipe_name}: {e}"
            ))
        });
        #[cfg(not(windows))]
        return Err(SessionError::SpawnFailed(format!(
            "Named pipe connections are only supported on Windows: {pipe_name}"
        )));
    }

    let docker_host = std::env::var("DOCKER_HOST").ok();
    match non_socket_transport(uri, docker_host.as_deref()) {
        NonSocketTransport::Http => {
            bollard::Docker::connect_with_http(uri, 120, bollard::API_DEFAULT_VERSION).map_err(
                |e| {
                    SessionError::SpawnFailed(format!(
                        "Failed to connect to container runtime at {uri}: {e}"
                    ))
                },
            )
        }
        NonSocketTransport::LocalDefaults => bollard::Docker::connect_with_local_defaults()
            .map_err(|e| {
                SessionError::SpawnFailed(format!("Failed to connect to container runtime: {e}"))
            }),
        NonSocketTransport::Unsupported => Err(SessionError::SpawnFailed(format!(
            "Unsupported container endpoint {uri}: only unix://, npipe://, tcp:// and http:// \
             endpoints are supported. Switch the Docker CLI context (`docker context use`) or \
             set DOCKER_HOST to a supported endpoint."
        ))),
    }
}

/// How [`connect_via_uri`] reaches an endpoint that is not a Unix socket or
/// named pipe.
#[derive(Debug, PartialEq, Eq)]
enum NonSocketTransport {
    /// Plain-HTTP Docker API (`tcp://` / `http://`), connected to **this** URI.
    Http,
    /// The URI *is* `$DOCKER_HOST`, which bollard's local defaults read
    /// themselves (including its TLS handling) — so they reach the same daemon.
    LocalDefaults,
    /// No transport can reach this URI.
    Unsupported,
}

/// Pure transport decision for a non-socket endpoint URI (#3888).
///
/// The old code sent every such URI to `connect_with_local_defaults()`. That
/// only reaches the right daemon when the URI came from `$DOCKER_HOST`: a
/// `tcp://` endpoint resolved from the active **Docker CLI context** (or an
/// `ssh://` `CONTAINER_HOST`) silently landed on the platform default socket —
/// on a multi-runtime macOS host, a different daemon (Podman). Now a
/// `tcp://`/`http://` URI is connected to directly, `$DOCKER_HOST` keeps
/// bollard's own handling, and anything else fails loudly instead of quietly
/// reaching another daemon.
fn non_socket_transport(uri: &str, docker_host: Option<&str>) -> NonSocketTransport {
    if docker_host.is_some_and(|host| host == uri) {
        return NonSocketTransport::LocalDefaults;
    }
    if uri.starts_with("tcp://") || uri.starts_with("http://") {
        return NonSocketTransport::Http;
    }
    NonSocketTransport::Unsupported
}

/// Parse settings JSON into a `DockerConfig`.
fn parse_docker_settings(settings: &serde_json::Value) -> DockerConfig {
    let str_field = |key: &str| -> String {
        settings
            .get(key)
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string()
    };
    let opt_str = |key: &str| -> Option<String> {
        settings
            .get(key)
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
    };
    let bool_field = |key: &str, default: bool| -> bool {
        settings
            .get(key)
            .and_then(|v| v.as_bool())
            .unwrap_or(default)
    };

    let env_vars = settings
        .get("envVars")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let k = item.get("key").and_then(|v| v.as_str())?;
                    let v = item.get("value").and_then(|v| v.as_str())?;
                    Some(crate::config::EnvVar {
                        key: k.to_string(),
                        value: v.to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let volumes = settings
        .get("volumes")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let host = item.get("hostPath").and_then(|v| v.as_str())?;
                    let container = item.get("containerPath").and_then(|v| v.as_str())?;
                    let read_only = item
                        .get("readOnly")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);
                    Some(crate::config::VolumeMount {
                        host_path: host.to_string(),
                        container_path: container.to_string(),
                        read_only,
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let runtime = settings
        .get("runtime")
        .and_then(|v| v.as_str())
        .and_then(|s| serde_json::from_value::<ContainerRuntime>(serde_json::json!(s)).ok())
        .unwrap_or_default();

    // How to obtain the container. Unknown / absent falls back to `New` so a
    // config without `containerMode` creates a fresh container.
    let container_mode = settings
        .get("containerMode")
        .and_then(|v| v.as_str())
        .and_then(|s| serde_json::from_value::<ContainerMode>(serde_json::json!(s)).ok())
        .unwrap_or_default();

    // The TTY size the frontend fitted, not a fixed 80x24 (#4102).
    let (cols, rows) = crate::config::terminal_size_from_settings(settings);

    DockerConfig {
        runtime,
        container_mode,
        existing_container: opt_str("existingContainer"),
        compose_service: opt_str("composeService"),
        image: str_field("image"),
        shell: opt_str("shell"),
        user: user::configured_user(settings.get("user").and_then(|v| v.as_str())),
        cols,
        rows,
        env_vars,
        volumes,
        working_directory: opt_str("workingDirectory"),
        remove_on_exit: bool_field("removeOnExit", true),
        env: std::collections::HashMap::new(),
    }
}

/// Visibility for fields that only apply when the session creates its own
/// container (#6644): `containerMode` is neither `existing` nor `compose`. A
/// saved connection without `containerMode` or one whose
/// mode was cleared on a type switch is New mode, as the parser treats it, so
/// the test is "not existing and not compose" rather than "equals new".
fn new_container_mode_only() -> Condition {
    Condition {
        field: "containerMode".to_string(),
        equals: serde_json::json!("existing"),
        negate: true,
        all_of: vec![Condition {
            field: "containerMode".to_string(),
            equals: serde_json::json!("compose"),
            negate: true,
            ..Default::default()
        }],
        ..Default::default()
    }
}

/// Generate a unique container name for this session.
///
/// Uses millisecond timestamp plus PID to avoid name collisions when
/// multiple daemon processes create containers concurrently.
fn generate_container_name() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let pid = std::process::id();
    format!("{CONTAINER_PREFIX}-{ts}-{pid}")
}

/// Docker/OCI label key stamping the checkout that owns an app-spawned container.
///
/// The container *name* (`termihub-<ts>-<pid>`) carries no per-checkout
/// identifier, so a crashed run's orphaned containers cannot be attributed —
/// or safely reaped — by name without risking a sibling checkout's containers
/// on the shared machine. This label makes them attributable: the pre-run
/// reaper (`tests/system/termihub_harness/fixtures.py`,
/// `scripts/test-system.sh`) removes only the containers carrying *this*
/// checkout's value (#3049).
const CHECKOUT_LABEL_KEY: &str = "com.termihub.checkout";

/// Environment variables (in precedence order) naming the owning checkout.
///
/// Set by the parallel-test resolver (`scripts/internal/dev-local-env.sh` and
/// `termihub_harness.dev_local`) to this checkout's compose-project value (e.g.
/// `termihub-test-5`) — the exact value the reaper filters on. Unset in normal
/// (non-test) use, so production containers carry no checkout label.
const CHECKOUT_ENV_VARS: [&str; 2] = ["TERMIHUB_TEST_PROJECT", "COMPOSE_PROJECT_NAME"];

/// The owning checkout's identifier for this process, if it is running under the
/// parallel-test harness — the first non-empty [`CHECKOUT_ENV_VARS`] value.
fn checkout_label_value() -> Option<String> {
    for var in CHECKOUT_ENV_VARS {
        if let Ok(value) = std::env::var(var) {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

/// Labels to stamp on every container this process creates.
///
/// Always carries the ownership labels of [`reaper::owner_labels`] (#7304), so
/// a container that outlives its owner can be told apart from one the user
/// made and reaped at the next start. Adds `com.termihub.checkout=<checkout>`
/// when a checkout identifier is present (parallel-test runs). Kept pure (takes
/// the resolved owner and checkout) so the mapping is unit-testable without
/// touching the process environment.
fn container_labels_for(
    owner: &reaper::Owner,
    remove_on_exit: bool,
    checkout: Option<&str>,
) -> std::collections::HashMap<String, String> {
    let mut labels = reaper::owner_labels(owner, remove_on_exit);
    if let Some(checkout) = checkout {
        labels.insert(CHECKOUT_LABEL_KEY.to_string(), checkout.to_string());
    }
    labels
}

/// Labels to stamp on every container this process creates, resolved from the
/// environment. See [`container_labels_for`].
fn container_labels(remove_on_exit: bool) -> std::collections::HashMap<String, String> {
    container_labels_for(
        &reaper::Owner::current(),
        remove_on_exit,
        checkout_label_value().as_deref(),
    )
}

/// Build the `HostConfig.binds` strings for a set of [`VolumeMount`]s.
///
/// Each mount renders as `"<host_path>:<container_path>"`, with a trailing
/// `:ro` appended for read-only mounts — the same syntax `docker run -v` and
/// `podman run -v` accept. Used by the interactive connect path and by the
/// directory-mount container spawn (#1372), so the bind format has one source
/// of truth and is unit-testable without a running daemon.
pub(crate) fn build_volume_binds(volumes: &[VolumeMount]) -> Vec<String> {
    volumes
        .iter()
        .map(|v| {
            let mut bind = format!("{}:{}", v.host_path, v.container_path);
            if v.read_only {
                bind.push_str(":ro");
            }
            bind
        })
        .collect()
}

/// Best-effort teardown of a container started during a failed `connect`.
///
/// `connect` starts the container before wiring up the interactive exec; a
/// failure in a later step returns early without storing a `ConnectedState`, so
/// `disconnect` — the only other teardown path — never runs. Without this the
/// started container leaks on the host, and repeated failed connects pile them
/// up. Stop and force-remove are both best-effort: errors are logged, never
/// propagated, so the caller still sees the original connect failure. `t: 5`
/// mirrors the stop timeout used by `disconnect`.
async fn cleanup_container(client: &bollard::Docker, container_id: &str) {
    if let Err(e) = client
        .stop_container(container_id, Some(StopContainerOptions { t: 5 }))
        .await
    {
        warn!(
            container_id = %container_id,
            "Failed to stop container during failed-connect cleanup: {e}"
        );
    }

    if let Err(e) = client
        .remove_container(
            container_id,
            Some(RemoveContainerOptions {
                force: true,
                ..Default::default()
            }),
        )
        .await
    {
        warn!(
            container_id = %container_id,
            "Failed to remove container during failed-connect cleanup: {e}"
        );
    }
}

#[async_trait::async_trait]
impl ConnectionType for Docker {
    fn type_id(&self) -> &str {
        "docker"
    }

    fn display_name(&self) -> &str {
        "Docker"
    }

    fn settings_schema(&self) -> SettingsSchema {
        // The shared editor skeleton (#9102): the container to start or join
        // is the connection target; the shell inside it is Docker options.
        EditorSkeleton {
            connection: vec![
                SettingsField {
                    key: "containerMode".to_string(),
                    // Says what the choice is about, not "Container" (#8757).
                    label: "Start from".to_string(),
                    description: Some(
                        "Start a new container from an image, or connect to an \
                                 existing container or Compose service"
                            .to_string(),
                    ),
                    help_text: None,
                    field_type: FieldType::Select {
                        options: vec![
                            SelectOption {
                                value: "new".to_string(),
                                label: "New container".to_string(),
                                description: None,
                            },
                            SelectOption {
                                value: "existing".to_string(),
                                label: "Existing container".to_string(),
                                description: None,
                            },
                            SelectOption {
                                value: "compose".to_string(),
                                label: "Compose service".to_string(),
                                description: None,
                            },
                        ],
                    },
                    required: false,
                    default: Some(serde_json::json!("new")),
                    placeholder: None,
                    supports_env_expansion: false,
                    supports_tilde_expansion: false,
                    visible_when: None,
                },
                SettingsField {
                    key: "image".to_string(),
                    label: "Image".to_string(),
                    description: Some("Docker image to use (e.g., ubuntu:22.04)".to_string()),
                    help_text: None,
                    field_type: FieldType::Text,
                    // Required, but only shown (and so only required) in
                    // New container mode: an existing container or Compose
                    // service needs no image (#6644). A saved connection
                    // without `containerMode` is New mode, which is what the
                    // parser does too, so it still shows its image.
                    // `validate_docker_config` still enforces it at connect.
                    required: true,
                    default: None,
                    placeholder: example_placeholder("ubuntu:22.04"),
                    supports_env_expansion: true,
                    supports_tilde_expansion: false,
                    visible_when: Some(new_container_mode_only()),
                },
                SettingsField {
                    key: "runtime".to_string(),
                    label: "Runtime".to_string(),
                    description: Some(
                        "Container runtime to use (Auto detects Docker or Podman)".to_string(),
                    ),
                    help_text: None,
                    field_type: FieldType::Select {
                        options: vec![
                            SelectOption {
                                value: "auto".to_string(),
                                label: "Auto (detect)".to_string(),
                                description: None,
                            },
                            SelectOption {
                                value: "docker".to_string(),
                                label: "Docker".to_string(),
                                description: None,
                            },
                            SelectOption {
                                value: "podman".to_string(),
                                label: "Podman".to_string(),
                                description: None,
                            },
                        ],
                    },
                    required: false,
                    default: Some(serde_json::json!("auto")),
                    placeholder: None,
                    supports_env_expansion: false,
                    supports_tilde_expansion: false,
                    // Above the container lists, which are fetched from
                    // this runtime: in Existing and Compose mode it sits
                    // right under the mode (#8757). New mode's Image
                    // (no list) stays first, in the editor's first view
                    // (#7912).
                    visible_when: None,
                },
                SettingsField {
                    key: "existingContainer".to_string(),
                    label: "Existing container".to_string(),
                    description: Some(
                        "Name or ID of the container to open a shell in — pick one \
                                 of the listed containers or type it"
                            .to_string(),
                    ),
                    help_text: None,
                    // Picker populated from the runtime's container list;
                    // the value stays a plain name/ID string.
                    field_type: FieldType::DockerContainer,
                    required: true,
                    default: None,
                    placeholder: example_placeholder("my-running-container"),
                    supports_env_expansion: true,
                    supports_tilde_expansion: false,
                    // Only shown (and only required) when connecting to an
                    // existing container.
                    visible_when: Some(Condition {
                        field: "containerMode".to_string(),
                        equals: serde_json::json!("existing"),
                        ..Default::default()
                    }),
                },
                SettingsField {
                    key: "composeService".to_string(),
                    label: "Compose service".to_string(),
                    description: Some(
                        "Docker Compose service as project/service. Connects to the \
                                 service's running container, so a recreate or scale change \
                                 does not break the connection; with several replicas the \
                                 lowest-numbered running one is used"
                            .to_string(),
                    ),
                    help_text: None,
                    // The container picker, in service mode: it offers the
                    // listed Compose services and stores `project/service`
                    // (#3784).
                    field_type: FieldType::DockerContainer,
                    required: true,
                    default: None,
                    placeholder: example_placeholder("my-project/web"),
                    supports_env_expansion: true,
                    supports_tilde_expansion: false,
                    visible_when: Some(Condition {
                        field: "containerMode".to_string(),
                        equals: serde_json::json!("compose"),
                        ..Default::default()
                    }),
                },
            ],
            options: vec![
                options_group(
                    "docker",
                    "Docker",
                    vec![
                        SettingsField {
                            key: "shell".to_string(),
                            label: "Shell".to_string(),
                            description: Some(
                                "Shell to run inside the container. Pick one or type a \
                                 path. Empty: bash when the container has it, else sh"
                                    .to_string(),
                            ),
                            help_text: None,
                            // Suggestions, not a closed list: any shell the image
                            // has can be typed (#8757).
                            field_type: FieldType::Combobox {
                                options: shell_suggestions(),
                            },
                            required: false,
                            default: None,
                            // The placeholder says what an empty field does, so it
                            // does not read as a different default (#6644, #6994).
                            placeholder: blank_placeholder(AUTO_SHELL_LABEL),
                            supports_env_expansion: false,
                            supports_tilde_expansion: false,
                            visible_when: None,
                        },
                        // Who the shell runs as (#9507): `docker exec --user`.
                        user::user_field(),
                        SettingsField {
                            // A path inside the container: typed, no host file
                            // chooser. The key stays `workingDirectory` (#8757).
                            field_type: FieldType::Text,
                            placeholder: example_placeholder("/workspace"),
                            supports_env_expansion: false,
                            ..shared_fields::starting_directory("workingDirectory")
                        },
                        // Literal: the container's shell expands `$VAR` / `~`.
                        shared_fields::initial_command("initialCommand"),
                        shared_fields::shell_integration(
                            "shellIntegration",
                            shared_fields::ShellHookDelivery::Docker,
                        ),
                        SettingsField {
                            key: "removeOnExit".to_string(),
                            label: "Remove on exit".to_string(),
                            description: Some(
                                "Remove the container when the session is closed".to_string(),
                            ),
                            help_text: None,
                            field_type: FieldType::Boolean,
                            required: false,
                            default: Some(serde_json::json!(true)),
                            placeholder: None,
                            supports_env_expansion: false,
                            supports_tilde_expansion: false,
                            // Only a container this session creates is ever removed
                            // (`manage_container`); an existing container or Compose
                            // service is never touched, so the toggle is hidden there
                            // instead of claiming it would remove it (#6644).
                            visible_when: Some(new_container_mode_only()),
                        },
                    ],
                ),
                environment_group(vec![
                    shared_fields::environment_variables("envVars"),
                    SettingsField {
                        key: "volumes".to_string(),
                        label: "Volumes".to_string(),
                        description: Some("Volume mounts from host to container".to_string()),
                        help_text: None,
                        field_type: FieldType::ObjectList {
                            fields: vec![
                                SettingsField {
                                    key: "hostPath".to_string(),
                                    label: "Host path".to_string(),
                                    description: Some("Path on the host machine".to_string()),
                                    help_text: None,
                                    field_type: FieldType::Text,
                                    required: true,
                                    default: None,
                                    placeholder: example_placeholder("/home/user/project"),
                                    supports_env_expansion: true,
                                    supports_tilde_expansion: true,
                                    visible_when: None,
                                },
                                SettingsField {
                                    key: "containerPath".to_string(),
                                    label: "Container path".to_string(),
                                    description: Some("Path inside the container".to_string()),
                                    help_text: None,
                                    field_type: FieldType::Text,
                                    required: true,
                                    default: None,
                                    placeholder: example_placeholder("/workspace"),
                                    supports_env_expansion: false,
                                    supports_tilde_expansion: false,
                                    visible_when: None,
                                },
                                SettingsField {
                                    key: "readOnly".to_string(),
                                    label: "Read only".to_string(),
                                    description: Some("Mount the volume as read-only".to_string()),
                                    help_text: None,
                                    field_type: FieldType::Boolean,
                                    required: false,
                                    default: Some(serde_json::json!(false)),
                                    placeholder: None,
                                    supports_env_expansion: false,
                                    supports_tilde_expansion: false,
                                    visible_when: None,
                                },
                            ],
                        },
                        required: false,
                        default: None,
                        placeholder: None,
                        supports_env_expansion: false,
                        supports_tilde_expansion: false,
                        visible_when: None,
                    },
                ]),
            ],
            ..Default::default()
        }
        .into_schema()
    }

    fn capabilities(&self) -> Capabilities {
        Capabilities {
            // A container is Linux with `/proc`, monitored via `docker exec`
            // (#3182).
            monitoring: true,
            file_browser: true,
            graphical: false,
            resize: true,
            persistent: true,
            terminal: true,
            // Docker exec has no port-forwarding mechanism.
            tunneling: false,
        }
    }

    async fn connect(&mut self, settings: serde_json::Value) -> Result<(), SessionError> {
        self.connect_cancellable(settings, None).await
    }

    /// Connect, aborting the multi-step runtime-connect → image-pull →
    /// create/start → exec flow promptly when `cancel` fires.
    ///
    /// The two slow, resource-free steps — connecting to the runtime and
    /// pulling the image — are raced against the token (bollard futures cancel
    /// on drop). Once a container has been *created*, every exit path — a later
    /// error **or** cancellation — routes through `cleanup_container`, so a
    /// cancelled connect never leaks a container on the host.
    ///
    /// When `cancel` is `None` the flow is byte-for-byte the previous connect.
    async fn connect_cancellable(
        &mut self,
        settings: serde_json::Value,
        cancel: Option<CancellationToken>,
    ) -> Result<(), SessionError> {
        if self.state.is_some() {
            return Err(SessionError::AlreadyExists("Already connected".to_string()));
        }

        let config = parse_docker_settings(&settings);
        let config = config.expand();
        // Off unless asked for (#9504), as for every other shell type.
        let shell_integration = settings
            .get("shellIntegration")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        validate_docker_config(&config)?;

        info!(image = %config.image, "Connecting Docker session");

        // Connect to the container runtime (Docker or Podman). No container
        // exists yet, so a cancel here just drops the in-flight connect.
        let client =
            super::race_connect(cancel.clone(), connect_to_runtime(&config.runtime)).await?;

        let shell_cmd = shell_command(config.shell.as_deref());

        // Obtain the container to exec into. `New` mode (default) pulls the image
        // and creates + starts a fresh container; `Existing` mode targets a
        // container the user already started. `manage_container`
        // records ownership: only a container this connect created is ever torn
        // down on disconnect/drop.
        let (container_id, manage_container): (String, bool) = match config.container_mode {
            ContainerMode::New => {
                // Pull the image only when it is not available locally (#6994),
                // reporting the pull as its own connect stage. Racing the pull
                // against the token lets a cancel abort a long download
                // promptly; still no container exists, so nothing leaks on cancel.
                super::race_connect(cancel.clone(), image::ensure_image(&client, &config.image))
                    .await?;

                let container_name = generate_container_name();

                // Build environment variables for the container.
                let env: Vec<String> = config
                    .env_vars
                    .iter()
                    .map(|ev| format!("{}={}", ev.key, ev.value))
                    .collect();

                // Build volume binds.
                let binds = build_volume_binds(&config.volumes);

                // Record who owns the container (#7304), so one that outlives
                // this process is reaped at the next start. Under the test
                // harness it is also attributed to the owning checkout, so a
                // crashed run's orphan can be reaped per-checkout (#3049).
                let labels = container_labels(config.remove_on_exit);

                // Create container configuration.
                let container_config = Config {
                    image: Some(config.image.clone()),
                    tty: Some(true),
                    open_stdin: Some(true),
                    labels: if labels.is_empty() {
                        None
                    } else {
                        Some(labels)
                    },
                    env: if env.is_empty() { None } else { Some(env) },
                    // The container runs as the shell's user too (#9507).
                    user: config.user.clone(),
                    working_dir: config.working_directory.clone(),
                    // Use `tail -f /dev/null` to keep the container alive.
                    cmd: Some(vec![
                        "tail".to_string(),
                        "-f".to_string(),
                        "/dev/null".to_string(),
                    ]),
                    host_config: Some(HostConfig {
                        binds: if binds.is_empty() { None } else { Some(binds) },
                        init: Some(true),
                        ..Default::default()
                    }),
                    ..Default::default()
                };

                // Last cancel checkpoint before a container exists — a cancel here
                // returns without having created anything to clean up.
                if cancel.as_ref().is_some_and(|t| t.is_cancelled()) {
                    return Err(super::connect_cancelled());
                }

                // Create the container.
                let create_opts = CreateContainerOptions {
                    name: container_name.as_str(),
                    platform: None,
                };
                let create_response = client
                    .create_container(Some(create_opts), container_config)
                    .await
                    .map_err(|e| {
                        user::map_engine_error(config.user.as_deref(), "create container", e)
                    })?;

                let container_id = create_response.id;
                debug!(container_id = %container_id, "Container created");

                // A container now exists. From here every exit path must tear it
                // down before returning, or a failed/cancelled connect leaks a
                // running container on the host.
                if let Err(e) = client.start_container::<String>(&container_id, None).await {
                    cleanup_container(&client, &container_id).await;
                    return Err(user::map_engine_error(
                        config.user.as_deref(),
                        "start container",
                        e,
                    ));
                }
                info!(container_id = %container_id, "Container started");

                (container_id, true)
            }
            ContainerMode::Existing => {
                // Target the user's already-running container. Validation has
                // already ensured a non-empty name.
                let name = config
                    .existing_container
                    .as_deref()
                    .unwrap_or("")
                    .trim()
                    .to_string();
                info!(container = %name, "Attaching to existing container");

                // Verify the container exists and is running. Never create one as
                // a fallback: a missing or stopped target is a typed
                // error, not a silent new-container spawn. A stopped target is
                // started only when the user asked for it on the failure screen
                // (#6993); it stays the user's container either way.
                let container_id = super::race_connect(
                    cancel.clone(),
                    existing::resolve_existing_container(
                        &client,
                        &name,
                        existing::start_stopped_requested(&settings),
                    ),
                )
                .await?;
                debug!(container_id = %container_id, "Existing container ready");

                (container_id, false)
            }
            ContainerMode::Compose => {
                // Resolve the Compose service to its running container by label
                // (#3784). Like `Existing`, the container belongs to the user and
                // is never created, stopped or removed by us. Validation has
                // already checked the `project/service` shape.
                let target = parse_compose_target(config.compose_service.as_deref().unwrap_or(""))?;
                info!(service = %target, "Resolving Compose service container");
                let container_id = super::race_connect(
                    cancel.clone(),
                    list::resolve_compose_container(
                        &client,
                        &client,
                        &target,
                        existing::start_stopped_requested(&settings),
                    ),
                )
                .await?;
                debug!(container_id = %container_id, service = %target, "Compose container ready");

                (container_id, false)
            }
        };

        // Wire up the interactive exec against the resolved container (shared by
        // both modes). Until a `ConnectedState` is stored `disconnect` will not
        // run, so a failure here must clean up a container this connect *created*
        // — but must NOT touch a user-owned existing container.
        let setup: Result<ConnectedState, SessionError> = async {
            if cancel.as_ref().is_some_and(|t| t.is_cancelled()) {
                return Err(super::connect_cancelled());
            }

            // Create an interactive exec instance with the shell. When a working
            // directory is configured, start the exec there so the shell opens
            // `cd`'d into it — this is how a directory-mount container spawn (#1372)
            // lands the user in the bind-mounted directory without echoing a `cd`.
            let exec_config = CreateExecOptions {
                attach_stdin: Some(true),
                attach_stdout: Some(true),
                attach_stderr: Some(true),
                tty: Some(true),
                cmd: Some(shell_cmd),
                // Run as the configured user (#9507); `None` is the image's.
                user: config.user.clone(),
                working_dir: config.working_directory.clone(),
                ..Default::default()
            };

            let exec_response = client
                .create_exec(&container_id, exec_config)
                .await
                .map_err(|e| user::map_engine_error(config.user.as_deref(), "create exec", e))?;

            let exec_id = exec_response.id;
            debug!(exec_id = %exec_id, "Exec instance created");

            // Start the exec instance.
            let start_config = StartExecOptions {
                detach: false,
                ..Default::default()
            };

            let exec_result = client
                .start_exec(&exec_id, Some(start_config))
                .await
                .map_err(|e| user::map_engine_error(config.user.as_deref(), "start exec", e))?;

            // Size the exec TTY to what the frontend fitted (#4102). The exec
            // API has no create-time console size (bollard 0.18), so — like the
            // docker CLI — resize right after start, before any output is read.
            // Non-fatal: the frontend's post-setup resize syncs it again.
            if let Err(e) = client
                .resize_exec(
                    &exec_id,
                    ResizeExecOptions {
                        width: config.cols,
                        height: config.rows,
                    },
                )
                .await
            {
                warn!("Docker exec initial resize failed: {e}");
            }

            let alive = Arc::new(AtomicBool::new(true));
            let exit_status = exit::ExitStatusSlot::default();
            // The hook is opt-in, for command marks only (#9504).
            let hook_line = shell_integration
                .then(|| hook::hook_line(config.shell.as_deref()))
                .flatten();
            let tap = hook::ExecTap::new(hook_line, config.cols);

            // Set up stdin channel.
            let (stdin_tx, stdin_rx) = tokio::sync::mpsc::channel::<Vec<u8>>(64);

            match exec_result {
                StartExecResults::Attached { output, input } => {
                    // Open the output channel before the reader starts, and
                    // hold its receiver for the first subscriber (#7317): what
                    // the exec prints before anyone subscribed — the first
                    // prompt — then waits in the channel instead of being
                    // discarded.
                    self.early_output.open(&self.output_tx);

                    // Spawn reader task: forwards exec output to the output channel.
                    let alive_clone = alive.clone();
                    let output_tx_clone = self.output_tx.clone();
                    let exit_slot = exit_status.clone();
                    let reader_tap = tap.clone();
                    let inspector = exit::EngineInspector {
                        client: client.clone(),
                        exec_id: exec_id.clone(),
                        container_id: container_id.clone(),
                    };
                    tokio::spawn(async move {
                        let chunks = output.map(|item| item.map(|log| log.into_bytes().to_vec()));
                        stream::forward_exec_output(
                            chunks,
                            &alive_clone,
                            &output_tx_clone,
                            &reader_tap,
                        )
                        .await;
                        // Ended on its own (#5783): record how, then close the
                        // output so the session owner sees the session end.
                        exit::finish_session(
                            &inspector,
                            &alive_clone,
                            &exit_slot,
                            &output_tx_clone,
                        )
                        .await;
                        alive_clone.store(false, Ordering::SeqCst);
                    });

                    // Type the shell hook once the first prompt is up (#9504).
                    let hook_tx = stdin_tx.clone();
                    tokio::spawn(hook::type_hook_when_ready(
                        tap.clone(),
                        alive.clone(),
                        move |line| async move {
                            let _ = hook_tx.send(line).await;
                        },
                    ));

                    // Spawn stdin writer task: forwards stdin channel to exec
                    // input. A failed write marks the session dead (#7317).
                    let alive_clone = alive.clone();
                    let output_tx_clone = self.output_tx.clone();
                    tokio::spawn(async move {
                        stream::run_stdin_writer(input, stdin_rx, &alive_clone, &output_tx_clone)
                            .await;
                    });
                }
                StartExecResults::Detached => {
                    return Err(SessionError::SpawnFailed(
                        "Exec started in detached mode unexpectedly".to_string(),
                    ));
                }
            }

            Ok(ConnectedState {
                client: client.clone(),
                container_id: container_id.clone(),
                exec_id,
                manage_container,
                // Removal only applies to a container we created; an existing
                // container is never removed regardless of this flag.
                remove_on_exit: manage_container && config.remove_on_exit,
                alive,
                exit_status,
                stdin_tx,
                tap,
                disconnected: false,
            })
        }
        .await;

        // If exec setup failed, tear down the container we created before
        // surfacing the error so a partial connect never leaks a running
        // container on the host. A user-owned existing container is
        // left untouched.
        let state = match setup {
            Ok(state) => state,
            Err(e) => {
                if manage_container {
                    cleanup_container(&client, &container_id).await;
                }
                return Err(e);
            }
        };

        // Create file browser provider.
        self.file_browser_provider = Some(Arc::new(DockerFileBrowser::new(
            client.clone(),
            container_id.clone(),
        )));

        // Create the system-monitoring provider (#3182): reads `/proc` inside the
        // container via `docker exec`.
        self.monitoring_provider = Some(Arc::new(docker_monitoring_provider(
            client.clone(),
            container_id.clone(),
        )));

        // Create the process manager: lists / kills via `docker exec`.
        self.process_manager = Some(Arc::new(docker_process_manager(
            client.clone(),
            container_id.clone(),
        )));

        self.state = Some(state);

        Ok(())
    }

    async fn disconnect(&mut self) -> Result<(), SessionError> {
        self.file_browser_provider = None;
        self.monitoring_provider = None;
        self.process_manager = None;

        if let Some(mut state) = self.state.take() {
            // Mark the graceful path so the `Drop` guard on `state` (which runs
            // when it goes out of scope at the end of this block) does not tear
            // the container down a second time (double-teardown guard).
            state.disconnected = true;
            state.alive.store(false, Ordering::SeqCst);

            // Clear the output sender to signal the reader task to stop. The
            // stdin writer task stops when `state.stdin_tx` drops with `state`
            // at the end of this block.
            if let Ok(mut guard) = self.output_tx.lock() {
                *guard = None;
            }
            // Drop a connect-time receiver nobody took, so a reader parked on
            // the full channel stops (#7317).
            self.early_output.clear();

            // Stop (and optionally remove) the container — best-effort, errors
            // logged not propagated. Shared with the `Drop` guard so both paths
            // tear a container down identically. Skipped entirely for an
            // exec-into-existing session: that container belongs to the user and
            // must survive disconnect.
            if state.manage_container {
                teardown_container(&state.client, &state.container_id, state.remove_on_exit).await;
            }

            debug!("Docker session disconnected");
        }
        Ok(())
    }

    fn is_connected(&self) -> bool {
        self.state
            .as_ref()
            .is_some_and(|s| s.alive.load(Ordering::SeqCst))
    }

    /// The session's exit status once it ended on its own (#5783): the exec's
    /// code when the user exited the shell, the container's when it stopped.
    /// `None` while running and after a deliberate disconnect.
    fn exit_code(&self) -> Option<i32> {
        self.state
            .as_ref()
            .and_then(|s| exit::recorded(&s.exit_status))
    }

    fn write(&self, data: &[u8]) -> Result<(), SessionError> {
        let state = self
            .state
            .as_ref()
            .ok_or_else(|| SessionError::NotRunning("Not connected".to_string()))?;

        // Input typed before the hook went in takes the hook along first, so
        // the two never interleave (#9504).
        if let Some(line) = state.tap.take_hook(std::time::Instant::now()) {
            crate::connection::input_queue::queue_input(&state.stdin_tx, &line)?;
        }
        // A full queue (the container's program stopped reading its stdin) is
        // retryable, not a dead session (#7317): the caller is held back until
        // there is room instead of its input being dropped.
        crate::connection::input_queue::queue_input(&state.stdin_tx, data)
    }

    /// A tab close while a caller waits for room in the input queue (#7317):
    /// the session reads as gone at once, so the wait ends and the close goes on.
    fn interrupt_io(&self) {
        if let Some(state) = self.state.as_ref() {
            state.alive.store(false, Ordering::SeqCst);
        }
    }

    fn resize(&self, cols: u16, rows: u16) -> Result<(), SessionError> {
        let state = self
            .state
            .as_ref()
            .ok_or_else(|| SessionError::NotRunning("Not connected".to_string()))?;

        state.tap.set_width(cols);
        let client = state.client.clone();
        let exec_id = state.exec_id.clone();
        let options = ResizeExecOptions {
            width: cols,
            height: rows,
        };

        // Spawn a task to perform the async resize.
        tokio::spawn(async move {
            if let Err(e) = client.resize_exec(&exec_id, options).await {
                warn!("Docker exec resize failed: {e}");
            }
        });

        Ok(())
    }

    fn subscribe_output(&self) -> OutputReceiver {
        self.early_output.subscribe(&self.output_tx)
    }

    /// The exec's output settled at a prompt, and with the hook on only once
    /// it has run: the initial command's cue without a prompt mark (#9504).
    fn prompt_probe(&self) -> Option<PromptProbe> {
        let tap = self.state.as_ref()?.tap.clone();
        Some(Arc::new(move || {
            tap.ready_for_command(std::time::Instant::now())
        }))
    }

    fn monitoring(&self) -> Option<&dyn MonitoringProvider> {
        self.monitoring_provider
            .as_ref()
            .map(|p| p.as_ref() as &dyn MonitoringProvider)
    }

    fn monitoring_handle(&self) -> Option<Arc<dyn MonitoringProvider + Send + Sync>> {
        self.monitoring_provider
            .as_ref()
            .map(|p| p.clone() as Arc<dyn MonitoringProvider + Send + Sync>)
    }

    fn file_browser(&self) -> Option<&dyn FileBrowser> {
        self.file_browser_provider
            .as_ref()
            .map(|p| p.as_ref() as &dyn FileBrowser)
    }

    fn file_browser_handle(&self) -> Option<Arc<dyn FileBrowser + Send + Sync>> {
        self.file_browser_provider
            .as_ref()
            .map(|p| p.clone() as Arc<dyn FileBrowser + Send + Sync>)
    }

    fn process_manager(&self) -> Option<Arc<dyn ProcessManager + Send + Sync>> {
        self.process_manager
            .as_ref()
            .map(|p| p.clone() as Arc<dyn ProcessManager + Send + Sync>)
    }
}

#[cfg(test)]
mod tests {
    // --- Non-socket endpoint transport (`non_socket_transport`, #3888) -------

    #[test]
    fn context_tcp_endpoint_connects_to_that_endpoint() {
        // A tcp:// endpoint from the active Docker CLI context (no DOCKER_HOST)
        // must be reached directly, never via the platform default socket.
        assert_eq!(
            non_socket_transport("tcp://192.0.2.10:2375", None),
            NonSocketTransport::Http
        );
        assert_eq!(
            non_socket_transport("http://192.0.2.10:2375", Some("unix:///x.sock")),
            NonSocketTransport::Http
        );
    }

    #[test]
    fn docker_host_endpoint_keeps_bollard_local_defaults() {
        // bollard's local defaults read DOCKER_HOST themselves (incl. TLS), so
        // an endpoint that *is* DOCKER_HOST reaches the same daemon that way.
        assert_eq!(
            non_socket_transport("tcp://192.0.2.10:2376", Some("tcp://192.0.2.10:2376")),
            NonSocketTransport::LocalDefaults
        );
        assert_eq!(
            non_socket_transport("ssh://user@host", Some("ssh://user@host")),
            NonSocketTransport::LocalDefaults
        );
    }

    #[test]
    fn unreachable_scheme_fails_instead_of_using_default_socket() {
        // An ssh:// context/CONTAINER_HOST endpoint used to fall through to the
        // platform default socket — silently a different daemon.
        assert_eq!(
            non_socket_transport("ssh://user@host", None),
            NonSocketTransport::Unsupported
        );
        assert_eq!(
            non_socket_transport("ssh://user@host", Some("tcp://other:2375")),
            NonSocketTransport::Unsupported
        );
    }

    use super::*;

    // --- Typed attach / runtime failures (#6588) ------------------------------

    #[test]
    fn missing_attach_container_is_classified_not_found() {
        let err = existing_container_inspect_error(
            "web",
            &bollard::errors::Error::DockerResponseServerError {
                status_code: 404,
                message: "No such container: web".into(),
            },
        );
        assert_eq!(
            err.connect_failure_kind(),
            Some(ConnectFailureKind::NotFound)
        );
        assert!(err
            .user_message()
            .starts_with("Container “web” was not found"));
    }

    #[test]
    fn runtime_dropping_away_during_inspect_is_runtime_unavailable() {
        let err =
            existing_container_inspect_error("web", &bollard::errors::Error::RequestTimeoutError);
        assert_eq!(
            err.connect_failure_kind(),
            Some(ConnectFailureKind::RuntimeUnavailable)
        );
    }

    #[test]
    fn stopped_attach_container_is_classified_not_running() {
        let err = existing_container_not_running("web");
        assert_eq!(
            err.connect_failure_kind(),
            Some(ConnectFailureKind::NotRunning)
        );
        assert_eq!(err.user_message(), "Container “web” is not running");
    }

    #[test]
    fn unreachable_runtime_is_classified_runtime_unavailable() {
        let err = runtime_unavailable("Selected runtime is Docker but the daemon is unreachable");
        assert_eq!(
            err.connect_failure_kind(),
            Some(ConnectFailureKind::RuntimeUnavailable)
        );
        // Renders like the untyped spawn failure it replaces.
        assert!(err
            .to_string()
            .starts_with("Spawn failed: Selected runtime"));
    }
    use crate::config::ContainerRuntime;
    use crate::connection::validate_settings;

    // --- Metadata tests ---

    #[test]
    fn type_id() {
        let docker = Docker::new();
        assert_eq!(docker.type_id(), "docker");
    }

    #[test]
    fn display_name() {
        let docker = Docker::new();
        assert_eq!(docker.display_name(), "Docker");
    }

    #[test]
    fn capabilities() {
        let docker = Docker::new();
        let caps = docker.capabilities();
        // A container is Linux with `/proc`, monitored via `docker exec` (#3182).
        assert!(caps.monitoring);
        assert!(caps.file_browser);
        assert!(caps.resize);
        assert!(caps.persistent);
    }

    #[test]
    fn not_connected_initially() {
        let docker = Docker::new();
        assert!(!docker.is_connected());
    }

    #[test]
    fn default_creates_disconnected() {
        let docker = Docker::default();
        assert!(!docker.is_connected());
    }

    #[test]
    fn write_when_disconnected_errors() {
        let docker = Docker::new();
        let result = docker.write(b"hello");
        assert!(result.is_err());
    }

    #[test]
    fn resize_when_disconnected_errors() {
        let docker = Docker::new();
        let result = docker.resize(80, 24);
        assert!(result.is_err());
    }

    #[test]
    fn monitoring_none_when_disconnected() {
        // The provider is created on connect (#3182); a disconnected backend
        // exposes no monitor.
        let docker = Docker::new();
        assert!(docker.monitoring().is_none());
    }

    // --- Container labelling (per-checkout reap attribution, #3049) ---

    #[test]
    fn container_name_carries_prefix_ts_and_pid() {
        let name = generate_container_name();
        let pid = std::process::id().to_string();
        assert!(name.starts_with(&format!("{CONTAINER_PREFIX}-")));
        assert!(name.ends_with(&format!("-{pid}")));
    }

    fn test_owner() -> reaper::Owner {
        reaper::Owner {
            pid: 42,
            instance: "token".to_string(),
            host: "box".to_string(),
        }
    }

    #[test]
    fn every_created_container_names_its_owner() {
        // #7304: without these a container that outlives the app is
        // indistinguishable from one the user made, so nothing may reap it.
        let labels = container_labels_for(&test_owner(), true, None);
        assert_eq!(labels.get(reaper::MANAGED_LABEL), Some(&"true".to_string()));
        assert_eq!(labels.get(reaper::OWNER_PID_LABEL), Some(&"42".to_string()));
        assert_eq!(
            labels.get(reaper::OWNER_INSTANCE_LABEL),
            Some(&"token".to_string())
        );
        assert_eq!(
            labels.get(reaper::OWNER_HOST_LABEL),
            Some(&"box".to_string())
        );
        assert_eq!(
            labels.get(reaper::REMOVE_ON_EXIT_LABEL),
            Some(&"true".to_string())
        );
        // No checkout label outside the test harness.
        assert!(!labels.contains_key(CHECKOUT_LABEL_KEY));
        assert_eq!(
            container_labels_for(&test_owner(), false, None).get(reaper::REMOVE_ON_EXIT_LABEL),
            Some(&"false".to_string())
        );
    }

    #[test]
    fn checkout_is_stamped_under_the_termihub_checkout_label() {
        // The label the reaper filters on, carrying exactly this checkout's value
        // — so an orphaned app container is attributable to one checkout only.
        let labels = container_labels_for(&test_owner(), true, Some("termihub-test-5"));
        assert_eq!(
            labels.get(CHECKOUT_LABEL_KEY),
            Some(&"termihub-test-5".to_string())
        );
    }

    #[test]
    fn file_browser_none_when_disconnected() {
        let docker = Docker::new();
        assert!(docker.file_browser().is_none());
        assert!(docker.file_browser_handle().is_none());
    }

    #[tokio::test]
    async fn disconnect_when_not_connected_is_noop() {
        let mut docker = Docker::new();
        docker
            .disconnect()
            .await
            .expect("disconnect should not fail");
    }

    // --- Schema tests ---

    /// The shared editor skeleton (#9102): the container is the connection
    /// target, the shell inside it is Docker options, then Environment.
    #[test]
    fn schema_follows_the_editor_skeleton() {
        let schema = Docker::new().settings_schema();
        let layout: Vec<(&str, &str, Vec<&str>)> = schema
            .groups
            .iter()
            .map(|g| {
                (
                    g.key.as_str(),
                    g.label.as_str(),
                    g.fields.iter().map(|f| f.key.as_str()).collect(),
                )
            })
            .collect();
        assert_eq!(
            layout,
            vec![
                (
                    "connection",
                    "Connection",
                    vec![
                        "containerMode",
                        "image",
                        "runtime",
                        "existingContainer",
                        "composeService",
                    ]
                ),
                (
                    "docker",
                    "Docker options",
                    vec![
                        "shell",
                        "user",
                        "workingDirectory",
                        "initialCommand",
                        "shellIntegration",
                        "removeOnExit",
                    ]
                ),
                ("environment", "Environment", vec!["envVars", "volumes"]),
            ]
        );
    }

    #[test]
    fn schema_runtime_comes_right_after_the_mode_in_the_list_modes() {
        // The container lists are fetched from the runtime, so it is picked
        // before them (#8757): in Existing and Compose mode the first two
        // visible fields are the mode and the runtime.
        let schema = Docker::new().settings_schema();
        for mode in ["existing", "compose"] {
            let settings = serde_json::json!({ "containerMode": mode })
                .as_object()
                .cloned()
                .unwrap();
            let keys: Vec<&str> = schema.groups[0]
                .fields
                .iter()
                .filter(|f| crate::connection::schema_defaults::is_field_visible(f, &settings))
                .map(|f| f.key.as_str())
                .collect();
            assert_eq!(&keys[..2], &["containerMode", "runtime"], "{mode}");
        }
    }

    #[test]
    fn schema_mode_label_does_not_repeat_the_group_heading() {
        let schema = Docker::new().settings_schema();
        let group = &schema.groups[0];
        let mode = group
            .fields
            .iter()
            .find(|f| f.key == "containerMode")
            .unwrap();
        assert_ne!(mode.label, group.label);
        assert_eq!(mode.label, "Start from");
    }

    #[test]
    fn schema_shared_fields_use_the_shared_labels() {
        use crate::connection::shared_fields::{
            ENVIRONMENT_VARIABLES_DESCRIPTION, ENVIRONMENT_VARIABLES_LABEL,
            STARTING_DIRECTORY_DESCRIPTION, STARTING_DIRECTORY_LABEL,
        };
        let schema = Docker::new().settings_schema();
        let field = |key: &str| {
            schema
                .groups
                .iter()
                .flat_map(|g| g.fields.iter())
                .find(|f| f.key == key)
                .unwrap()
                .clone()
        };
        let wd = field("workingDirectory");
        assert_eq!(wd.label, STARTING_DIRECTORY_LABEL);
        assert_eq!(
            wd.description.as_deref(),
            Some(STARTING_DIRECTORY_DESCRIPTION)
        );
        // A path inside the container: typed, not a host file chooser.
        assert!(matches!(wd.field_type, FieldType::Text));
        let env = field("envVars");
        assert_eq!(env.label, ENVIRONMENT_VARIABLES_LABEL);
        assert_eq!(
            env.description.as_deref(),
            Some(ENVIRONMENT_VARIABLES_DESCRIPTION)
        );
    }

    #[test]
    fn schema_container_mode_field_is_select_defaulting_to_new() {
        let docker = Docker::new();
        let schema = docker.settings_schema();
        let mode = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == "containerMode")
            .expect("containerMode field present");
        assert!(!mode.required);
        assert_eq!(mode.default, Some(serde_json::json!("new")));
        if let FieldType::Select { ref options } = mode.field_type {
            assert_eq!(options.len(), 3);
            assert_eq!(options[0].value, "new");
            assert_eq!(options[1].value, "existing");
            assert_eq!(options[2].value, "compose");
        } else {
            panic!("expected Select field type for containerMode");
        }
    }

    #[test]
    fn schema_existing_container_field_only_visible_for_existing_mode() {
        let docker = Docker::new();
        let schema = docker.settings_schema();
        let field = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == "existingContainer")
            .expect("existingContainer field present");
        // A container picker, still stored as a plain string.
        assert!(matches!(field.field_type, FieldType::DockerContainer));
        assert!(field.required);
        let cond = field
            .visible_when
            .as_ref()
            .expect("existingContainer is conditionally visible");
        assert_eq!(cond.field, "containerMode");
        assert_eq!(cond.equals, serde_json::json!("existing"));
    }

    #[test]
    fn schema_picker_descriptions_do_not_promise_a_list() {
        // The picker's status line says whether anything is listed; the
        // description stays true when the runtime is unreachable, lists no
        // containers or the agent is too old (#10285).
        let schema = Docker::new().settings_schema();
        for key in ["existingContainer", "composeService"] {
            let field = schema
                .groups
                .iter()
                .flat_map(|g| g.fields.iter())
                .find(|f| f.key == key)
                .expect("picker field present");
            let description = field.description.as_deref().unwrap_or_default();
            assert!(
                !description.to_lowercase().contains("list"),
                "{key} description promises a list: {description}"
            );
        }
    }

    #[test]
    fn schema_compose_service_field_only_visible_for_compose_mode() {
        let docker = Docker::new();
        let schema = docker.settings_schema();
        let field = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == "composeService")
            .expect("composeService field present");
        assert!(matches!(field.field_type, FieldType::DockerContainer));
        assert!(field.required);
        let cond = field.visible_when.as_ref().expect("conditionally visible");
        assert_eq!(cond.field, "containerMode");
        assert_eq!(cond.equals, serde_json::json!("compose"));
    }

    #[test]
    fn validation_compose_mode_requires_compose_service() {
        let docker = Docker::new();
        let schema = docker.settings_schema();
        let errors = validate_settings(&schema, &serde_json::json!({ "containerMode": "compose" }));
        assert!(
            errors.iter().any(|e| e.field == "composeService"),
            "expected composeService required error: {errors:?}"
        );
        let errors = validate_settings(
            &schema,
            &serde_json::json!({ "containerMode": "existing", "existingContainer": "x" }),
        );
        assert!(
            !errors.iter().any(|e| e.field == "composeService"),
            "{errors:?}"
        );
    }

    #[test]
    fn schema_runtime_field_is_select() {
        let docker = Docker::new();
        let schema = docker.settings_schema();
        let runtime = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == "runtime")
            .unwrap();
        assert!(!runtime.required);
        assert_eq!(runtime.default, Some(serde_json::json!("auto")));
        if let FieldType::Select { ref options } = runtime.field_type {
            assert_eq!(options.len(), 3);
            assert_eq!(options[0].value, "auto");
            assert_eq!(options[1].value, "docker");
            assert_eq!(options[2].value, "podman");
        } else {
            panic!("expected Select field type for runtime");
        }
    }

    #[test]
    fn schema_image_field_properties() {
        let docker = Docker::new();
        let schema = docker.settings_schema();
        let image = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == "image")
            .unwrap();
        // #6644: required, but only shown (and so only required) in New mode.
        assert!(image.required);
        assert_eq!(
            serde_json::to_value(&image.visible_when).unwrap(),
            serde_json::to_value(Some(new_container_mode_only())).unwrap()
        );
        assert!(image.supports_env_expansion);
        assert!(!image.supports_tilde_expansion);
        assert!(matches!(image.field_type, FieldType::Text));
    }

    /// Settings with `containerMode` set to `mode`, or without it for `None`.
    fn mode_settings(mode: Option<&str>) -> serde_json::Map<String, serde_json::Value> {
        let mut settings = serde_json::Map::new();
        if let Some(mode) = mode {
            settings.insert("containerMode".into(), serde_json::json!(mode));
        }
        settings
    }

    #[test]
    fn new_container_fields_show_only_in_new_mode() {
        use crate::connection::schema_defaults::is_field_visible;
        let schema = Docker::new().settings_schema();
        for key in ["image", "removeOnExit"] {
            let field = schema
                .groups
                .iter()
                .flat_map(|g| g.fields.iter())
                .find(|f| f.key == key)
                .unwrap();
            // A saved connection without `containerMode` is New mode.
            assert!(is_field_visible(field, &mode_settings(None)), "{key}");
            assert!(
                is_field_visible(field, &mode_settings(Some("new"))),
                "{key}"
            );
            let mut cleared = mode_settings(None);
            cleared.insert("containerMode".into(), serde_json::Value::Null);
            assert!(is_field_visible(field, &cleared), "{key} after a clear");
            assert!(
                !is_field_visible(field, &mode_settings(Some("existing"))),
                "{key} must be hidden for an existing container"
            );
            assert!(
                !is_field_visible(field, &mode_settings(Some("compose"))),
                "{key} must be hidden for a Compose service"
            );
        }
    }

    #[test]
    fn validation_new_mode_requires_image() {
        let schema = Docker::new().settings_schema();
        for settings in [
            serde_json::json!({}),
            serde_json::json!({ "containerMode": "new" }),
            serde_json::json!({ "containerMode": "new", "image": "" }),
        ] {
            let errors = validate_settings(&schema, &settings);
            assert!(
                errors.iter().any(|e| e.field == "image"),
                "expected an image error for {settings}: {errors:?}"
            );
        }
        let errors = validate_settings(
            &schema,
            &serde_json::json!({ "containerMode": "new", "image": "ubuntu:22.04" }),
        );
        assert!(errors.is_empty(), "errors: {errors:?}");
    }

    #[test]
    fn schema_shell_field_properties() {
        let docker = Docker::new();
        let schema = docker.settings_schema();
        let shell = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == "shell")
            .unwrap();
        assert!(!shell.required);
        // A combobox: Auto plus the common shells, any other typed (#8757).
        match &shell.field_type {
            FieldType::Combobox { options } => {
                let values: Vec<&str> = options.iter().map(|o| o.value.as_str()).collect();
                assert_eq!(values, vec!["", "bash", "sh", "zsh", "ash"]);
            }
            other => panic!("expected a combobox, got {other:?}"),
        }
        // The placeholder says what an empty field does (#6644, #6994).
        assert_eq!(
            shell.placeholder.as_deref(),
            Some("Blank: Auto (bash, else sh)")
        );
        assert!(shell.description.as_deref().unwrap().contains("bash"));
    }

    #[test]
    fn schema_working_directory_tilde_expansion() {
        let docker = Docker::new();
        let schema = docker.settings_schema();
        let wd = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == "workingDirectory")
            .unwrap();
        assert!(!wd.required);
        assert!(wd.supports_tilde_expansion);
    }

    #[test]
    fn schema_remove_on_exit_is_boolean() {
        let docker = Docker::new();
        let schema = docker.settings_schema();
        let roe = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == "removeOnExit")
            .unwrap();
        assert!(matches!(roe.field_type, FieldType::Boolean));
        assert_eq!(roe.default, Some(serde_json::json!(true)));
        assert_eq!(
            serde_json::to_value(&roe.visible_when).unwrap(),
            serde_json::to_value(Some(new_container_mode_only())).unwrap()
        );
    }

    #[test]
    fn schema_env_vars_is_key_value_list() {
        let docker = Docker::new();
        let schema = docker.settings_schema();
        let ev = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == "envVars")
            .unwrap();
        assert!(matches!(ev.field_type, FieldType::KeyValueList));
        assert!(ev.supports_env_expansion);
    }

    #[test]
    fn schema_volumes_is_object_list() {
        let docker = Docker::new();
        let schema = docker.settings_schema();
        let vol = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == "volumes")
            .unwrap();
        if let FieldType::ObjectList { ref fields } = vol.field_type {
            assert_eq!(fields.len(), 3);
            let keys: Vec<&str> = fields.iter().map(|f| f.key.as_str()).collect();
            assert_eq!(keys, vec!["hostPath", "containerPath", "readOnly"]);
        } else {
            panic!("expected ObjectList field type");
        }
    }

    #[test]
    fn schema_volumes_host_path_properties() {
        let docker = Docker::new();
        let schema = docker.settings_schema();
        let vol = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == "volumes")
            .unwrap();
        if let FieldType::ObjectList { ref fields } = vol.field_type {
            let host = fields.iter().find(|f| f.key == "hostPath").unwrap();
            assert!(host.required);
            assert!(host.supports_env_expansion);
            assert!(host.supports_tilde_expansion);
        } else {
            panic!("expected ObjectList");
        }
    }

    // --- Settings validation tests ---

    #[test]
    fn validation_image_not_required_for_existing_or_compose() {
        // #6644: the image applies only to a container this session creates.
        let schema = Docker::new().settings_schema();
        for settings in [
            serde_json::json!({ "containerMode": "existing", "existingContainer": "my-app" }),
            serde_json::json!({ "containerMode": "compose", "composeService": "proj/web" }),
        ] {
            let errors = validate_settings(&schema, &settings);
            assert!(errors.is_empty(), "{settings}: {errors:?}");
        }
    }

    #[test]
    fn validation_existing_mode_requires_existing_container() {
        // In existing mode the container name field becomes visible and required.
        let docker = Docker::new();
        let schema = docker.settings_schema();
        let settings = serde_json::json!({ "containerMode": "existing" });
        let errors = validate_settings(&schema, &settings);
        assert!(
            errors.iter().any(|e| e.field == "existingContainer"),
            "expected existingContainer required error: {errors:?}"
        );

        // Provided → valid.
        let settings = serde_json::json!({
            "containerMode": "existing",
            "existingContainer": "my-app",
        });
        let errors = validate_settings(&schema, &settings);
        assert!(errors.is_empty(), "errors: {errors:?}");
    }

    #[test]
    fn validation_existing_container_hidden_in_new_mode() {
        // The container-name field must not be required in new mode.
        let docker = Docker::new();
        let schema = docker.settings_schema();
        let settings = serde_json::json!({ "containerMode": "new", "image": "alpine" });
        let errors = validate_settings(&schema, &settings);
        assert!(
            !errors.iter().any(|e| e.field == "existingContainer"),
            "existingContainer should be hidden in new mode: {errors:?}"
        );
    }

    #[test]
    fn validation_valid_minimal_settings() {
        let docker = Docker::new();
        let schema = docker.settings_schema();
        let settings = serde_json::json!({
            "image": "ubuntu:22.04",
        });
        let errors = validate_settings(&schema, &settings);
        assert!(errors.is_empty(), "errors: {errors:?}");
    }

    #[test]
    fn validation_valid_full_settings() {
        let docker = Docker::new();
        let schema = docker.settings_schema();
        let settings = serde_json::json!({
            "image": "ubuntu:22.04",
            "shell": "/bin/bash",
            "workingDirectory": "/workspace",
            "removeOnExit": false,
            "envVars": [
                {"key": "TERM", "value": "xterm-256color"},
            ],
            "volumes": [
                {
                    "hostPath": "/home/user/project",
                    "containerPath": "/workspace",
                    "readOnly": false,
                },
            ],
        });
        let errors = validate_settings(&schema, &settings);
        assert!(errors.is_empty(), "errors: {errors:?}");
    }

    #[test]
    fn validation_invalid_volumes_missing_host_path() {
        let docker = Docker::new();
        let schema = docker.settings_schema();
        let settings = serde_json::json!({
            "image": "alpine",
            "volumes": [
                {
                    "containerPath": "/data",
                },
            ],
        });
        let errors = validate_settings(&schema, &settings);
        assert!(
            errors.iter().any(|e| e.field.contains("hostPath")),
            "expected hostPath error: {errors:?}"
        );
    }

    #[test]
    fn validation_invalid_volumes_missing_container_path() {
        let docker = Docker::new();
        let schema = docker.settings_schema();
        let settings = serde_json::json!({
            "image": "alpine",
            "volumes": [
                {
                    "hostPath": "/host",
                },
            ],
        });
        let errors = validate_settings(&schema, &settings);
        assert!(
            errors.iter().any(|e| e.field.contains("containerPath")),
            "expected containerPath error: {errors:?}"
        );
    }

    // --- Volume bind construction tests (#1372) ---

    fn vol(host: &str, container: &str, read_only: bool) -> VolumeMount {
        VolumeMount {
            host_path: host.to_string(),
            container_path: container.to_string(),
            read_only,
        }
    }

    #[test]
    fn build_volume_binds_single_read_write() {
        let binds = build_volume_binds(&[vol("/home/user/proj", "/workspace", false)]);
        assert_eq!(binds, vec!["/home/user/proj:/workspace".to_string()]);
    }

    #[test]
    fn build_volume_binds_read_only_appends_ro() {
        let binds = build_volume_binds(&[vol("/data", "/mnt/data", true)]);
        assert_eq!(binds, vec!["/data:/mnt/data:ro".to_string()]);
    }

    #[test]
    fn build_volume_binds_multiple_preserve_order() {
        let binds = build_volume_binds(&[vol("/a", "/x", false), vol("/b", "/y", true)]);
        assert_eq!(binds, vec!["/a:/x".to_string(), "/b:/y:ro".to_string()]);
    }

    #[test]
    fn build_volume_binds_empty_is_empty() {
        assert!(build_volume_binds(&[]).is_empty());
    }

    // --- Settings parsing tests ---

    #[test]
    fn parse_minimal_settings() {
        let settings = serde_json::json!({
            "image": "alpine",
        });
        let config = parse_docker_settings(&settings);
        assert_eq!(config.runtime, ContainerRuntime::Auto);
        assert_eq!(config.image, "alpine");
        assert!(config.shell.is_none());
        assert!(config.working_directory.is_none());
        assert!(config.remove_on_exit);
        assert!(config.env_vars.is_empty());
        assert!(config.volumes.is_empty());
    }

    /// #4102: the exec TTY is sized from the `cols`/`rows` the frontend passes.
    #[test]
    fn parse_terminal_size() {
        let settings = serde_json::json!({"image": "alpine", "cols": 117, "rows": 36});
        let config = parse_docker_settings(&settings);
        assert_eq!((config.cols, config.rows), (117, 36));

        let config = parse_docker_settings(&serde_json::json!({"image": "alpine"}));
        assert_eq!((config.cols, config.rows), (80, 24));

        let settings = serde_json::json!({"image": "alpine", "cols": -1, "rows": 0});
        let config = parse_docker_settings(&settings);
        assert_eq!((config.cols, config.rows), (80, 24));
    }

    #[test]
    fn parse_runtime_field() {
        let settings = serde_json::json!({"image": "alpine", "runtime": "podman"});
        let config = parse_docker_settings(&settings);
        assert_eq!(config.runtime, ContainerRuntime::Podman);

        let settings = serde_json::json!({"image": "alpine", "runtime": "docker"});
        let config = parse_docker_settings(&settings);
        assert_eq!(config.runtime, ContainerRuntime::Docker);

        let settings = serde_json::json!({"image": "alpine", "runtime": "auto"});
        let config = parse_docker_settings(&settings);
        assert_eq!(config.runtime, ContainerRuntime::Auto);

        // Unknown runtime falls back to Auto
        let settings = serde_json::json!({"image": "alpine", "runtime": "unknown"});
        let config = parse_docker_settings(&settings);
        assert_eq!(config.runtime, ContainerRuntime::Auto);
    }

    #[test]
    fn parse_container_mode_defaults_to_new() {
        let settings = serde_json::json!({ "image": "alpine" });
        let config = parse_docker_settings(&settings);
        assert_eq!(config.container_mode, ContainerMode::New);
        assert!(config.existing_container.is_none());

        // Unknown value falls back to New (back-compat safe).
        let settings = serde_json::json!({ "image": "alpine", "containerMode": "bogus" });
        let config = parse_docker_settings(&settings);
        assert_eq!(config.container_mode, ContainerMode::New);
    }

    #[test]
    fn parse_existing_container_settings() {
        let settings = serde_json::json!({
            "containerMode": "existing",
            "existingContainer": "my-running-app",
        });
        let config = parse_docker_settings(&settings);
        assert_eq!(config.container_mode, ContainerMode::Existing);
        assert_eq!(config.existing_container.as_deref(), Some("my-running-app"));

        // Explicit "new" parses too.
        let settings = serde_json::json!({ "image": "alpine", "containerMode": "new" });
        let config = parse_docker_settings(&settings);
        assert_eq!(config.container_mode, ContainerMode::New);
    }

    #[test]
    fn parse_compose_service_settings() {
        let settings = serde_json::json!({
            "containerMode": "compose",
            "composeService": "shop/web",
        });
        let config = parse_docker_settings(&settings);
        assert_eq!(config.container_mode, ContainerMode::Compose);
        assert_eq!(config.compose_service.as_deref(), Some("shop/web"));

        // Absent / empty is None, and other modes are unaffected.
        let config = parse_docker_settings(&serde_json::json!({ "image": "alpine" }));
        assert!(config.compose_service.is_none());
        let config = parse_docker_settings(&serde_json::json!({ "composeService": "" }));
        assert!(config.compose_service.is_none());
    }

    #[test]
    fn parse_empty_existing_container_is_none() {
        let settings = serde_json::json!({
            "containerMode": "existing",
            "existingContainer": "",
        });
        let config = parse_docker_settings(&settings);
        assert!(config.existing_container.is_none());
    }

    #[test]
    fn parse_full_settings() {
        let settings = serde_json::json!({
            "image": "ubuntu:22.04",
            "shell": "/bin/bash",
            "workingDirectory": "/app",
            "removeOnExit": false,
            "runtime": "docker",
            "envVars": [
                {"key": "LANG", "value": "en_US.UTF-8"},
                {"key": "TERM", "value": "xterm-256color"},
            ],
            "volumes": [
                {
                    "hostPath": "/tmp",
                    "containerPath": "/mnt/tmp",
                    "readOnly": true,
                },
            ],
        });
        let config = parse_docker_settings(&settings);
        assert_eq!(config.runtime, ContainerRuntime::Docker);
        assert_eq!(config.image, "ubuntu:22.04");
        assert_eq!(config.shell.as_deref(), Some("/bin/bash"));
        assert_eq!(config.working_directory.as_deref(), Some("/app"));
        assert!(!config.remove_on_exit);
        assert_eq!(config.env_vars.len(), 2);
        assert_eq!(config.env_vars[0].key, "LANG");
        assert_eq!(config.env_vars[0].value, "en_US.UTF-8");
        assert_eq!(config.volumes.len(), 1);
        assert_eq!(config.volumes[0].host_path, "/tmp");
        assert_eq!(config.volumes[0].container_path, "/mnt/tmp");
        assert!(config.volumes[0].read_only);
    }

    #[test]
    fn parse_user_is_trimmed_and_blank_is_the_default() {
        // #9507: the user the shell (and a New-mode container) runs as.
        let config = parse_docker_settings(&serde_json::json!({
            "image": "node",
            "user": " node ",
        }));
        assert_eq!(config.user.as_deref(), Some("node"));
        let config = parse_docker_settings(&serde_json::json!({"image": "node", "user": ""}));
        assert!(config.user.is_none());
        let config = parse_docker_settings(&serde_json::json!({"image": "node"}));
        assert!(config.user.is_none());
    }

    #[test]
    fn schema_user_follows_the_shell() {
        let schema = Docker::new().settings_schema();
        let keys: Vec<&str> = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .map(|f| f.key.as_str())
            .collect();
        let shell = keys.iter().position(|k| *k == "shell").expect("shell");
        assert_eq!(keys.get(shell + 1), Some(&"user"));
    }

    #[test]
    fn parse_remove_on_exit_defaults_true() {
        let settings = serde_json::json!({
            "image": "alpine",
        });
        let config = parse_docker_settings(&settings);
        assert!(config.remove_on_exit);
    }

    #[test]
    fn parse_empty_shell_is_none() {
        let settings = serde_json::json!({
            "image": "alpine",
            "shell": "",
        });
        let config = parse_docker_settings(&settings);
        assert!(config.shell.is_none());
    }

    #[test]
    fn parse_skips_invalid_env_vars() {
        let settings = serde_json::json!({
            "image": "alpine",
            "envVars": [
                {"key": "VALID", "value": "yes"},
                {"notKey": "invalid"},
                {"key": "ALSO_VALID", "value": "yes"},
            ],
        });
        let config = parse_docker_settings(&settings);
        assert_eq!(config.env_vars.len(), 2);
    }

    #[test]
    fn parse_skips_invalid_volumes() {
        let settings = serde_json::json!({
            "image": "alpine",
            "volumes": [
                {"hostPath": "/host", "containerPath": "/container"},
                {"hostPath": "/host"},
                {"containerPath": "/container"},
            ],
        });
        let config = parse_docker_settings(&settings);
        assert_eq!(config.volumes.len(), 1);
    }

    #[cfg(windows)]
    #[test]
    fn podman_socket_uri_returns_named_pipe_on_windows() {
        // On a Windows-hosted agent the Podman fallback must target the
        // machine's named pipe, never a Unix socket path.
        let uri = podman_socket_uri().expect("Windows always resolves a Podman npipe URI");
        assert!(uri.starts_with("npipe:"), "expected npipe URI, got: {uri}");
        assert!(
            uri.contains("podman-machine-default"),
            "expected the default Podman machine pipe, got: {uri}"
        );
        assert!(!uri.contains("unix://"), "must not be a Unix socket: {uri}");
    }

    /// Build a `ConnectedState` for the Drop-guard tests. Uses a lazily
    /// constructed bollard client (no live daemon needed — bollard connects on
    /// first request) and a container id that does not exist, so any best-effort
    /// teardown the guard detaches simply fails harmlessly against the daemon (or
    /// against nothing). Returns `None` when a client cannot even be constructed
    /// in this environment, so the test skips rather than failing spuriously.
    fn fake_connected_state(disconnected: bool, manage_container: bool) -> Option<ConnectedState> {
        let client = bollard::Docker::connect_with_local_defaults().ok()?;
        let (stdin_tx, _stdin_rx) = tokio::sync::mpsc::channel::<Vec<u8>>(1);
        Some(ConnectedState {
            client,
            container_id: "termihub-core020-drop-test-nonexistent".to_string(),
            exec_id: "none".to_string(),
            manage_container,
            remove_on_exit: true,
            alive: Arc::new(AtomicBool::new(true)),
            exit_status: exit::ExitStatusSlot::default(),
            stdin_tx,
            tap: hook::ExecTap::new(None, 80),
            disconnected,
        })
    }

    /// #7317: when the container's program stops reading its stdin the writer
    /// stalls and the queue fills. That is retryable, never a "write failed"
    /// (which the desktop files under "session already ended" and drops).
    #[tokio::test]
    async fn a_full_input_queue_is_retryable_not_a_dead_session() {
        // An unmanaged, already-"disconnected" state: nothing is torn down.
        let Some(mut state) = fake_connected_state(true, false) else {
            return; // no client constructable here — skip
        };
        let (stdin_tx, mut stdin_rx) = tokio::sync::mpsc::channel::<Vec<u8>>(1);
        state.stdin_tx = stdin_tx;
        let mut docker = Docker::new();
        docker.state = Some(state);

        docker.write(b"ls").unwrap();
        let full = docker.write(b"\n").unwrap_err();
        assert!(full.is_input_queue_full(), "got: {full}");
        assert!(
            docker.is_connected(),
            "a full queue does not end the session"
        );

        assert_eq!(stdin_rx.recv().await.as_deref(), Some(&b"ls"[..]));
        docker.write(b"\n").unwrap();

        // A tab close interrupts a caller waiting for room.
        docker.interrupt_io();
        assert!(!docker.is_connected());
    }

    /// The first subscriber takes the channel `connect` opened, with the
    /// exec's early output still in it (#7317); a later one replaces it.
    #[tokio::test]
    async fn the_first_subscriber_gets_the_connect_time_channel() {
        let docker = Docker::new();
        docker.early_output.open(&docker.output_tx);
        let sender = docker.output_tx.lock().unwrap().clone().expect("sender");
        sender.send(b"root@box:/# ".to_vec()).await.unwrap();

        let mut first = docker.subscribe_output();
        assert_eq!(first.recv().await.as_deref(), Some(&b"root@box:/# "[..]));
    }

    /// Double-teardown guard: a `ConnectedState` already torn down
    /// by a graceful `disconnect()` (which sets `disconnected = true`) must Drop
    /// as a pure no-op — no detached teardown task, no panic. Constructing and
    /// dropping such a state must be safe even with no container behind it.
    #[tokio::test]
    async fn drop_after_disconnect_flag_is_noop() {
        let Some(state) = fake_connected_state(true, true) else {
            return; // no client constructable here — skip
        };
        // `disconnected == true`, so Drop returns immediately without spawning.
        drop(state);
    }

    /// Dropping a session that exec'd into a user-owned *existing*
    /// container (`manage_container == false`) must be a pure no-op even without a
    /// graceful disconnect — the container belongs to the user and must never be
    /// stopped or removed. Constructing and dropping such a state must be safe and
    /// panic-free.
    #[tokio::test]
    async fn drop_existing_container_never_tears_down() {
        let Some(state) = fake_connected_state(false, false) else {
            return; // no client constructable here — skip
        };
        // `manage_container == false`, so Drop returns before detaching any
        // stop/remove task. No panic, no teardown.
        drop(state);
        tokio::task::yield_now().await;
    }

    /// Dropping a connected state WITHOUT a graceful disconnect, while
    /// a tokio runtime IS available, must not panic. The guard detaches a
    /// best-effort stop/remove onto the runtime; because the container id does
    /// not exist the task fails harmlessly (logged, never propagated). The point
    /// is purely that `Drop` stays panic-free and non-blocking. Full teardown
    /// verification against a live daemon is out of scope for a unit test.
    #[tokio::test]
    async fn drop_without_disconnect_does_not_panic_under_runtime() {
        let Some(state) = fake_connected_state(false, true) else {
            return; // no client constructable here — skip
        };
        // A runtime is present (this is a #[tokio::test]); Drop detaches a task.
        drop(state);
        // Give the detached best-effort teardown a chance to run and (harmlessly)
        // fail before the runtime tears down at end of test.
        tokio::task::yield_now().await;
    }

    #[tokio::test]
    async fn connect_empty_image_fails() {
        let mut docker = Docker::new();
        let settings = serde_json::json!({
            "image": "",
        });
        let result = docker.connect(settings).await;
        assert!(result.is_err());
    }

    /// Existing-container mode with no container name fails validation
    /// up front — before any runtime contact, so no daemon is required — with the
    /// typed `InvalidConfig` error, and leaves the backend disconnected.
    #[tokio::test]
    async fn connect_existing_mode_without_name_fails_before_runtime() {
        let mut docker = Docker::new();
        let settings = serde_json::json!({
            "containerMode": "existing",
        });
        let result = docker.connect(settings).await;
        assert!(
            matches!(&result, Err(SessionError::InvalidConfig(m)) if m.contains("existing container")),
            "expected InvalidConfig, got {result:?}"
        );
        assert!(!docker.is_connected());
    }

    /// #3784: a malformed Compose target fails validation up front, before any
    /// runtime contact, with the typed `InvalidConfig` error.
    #[tokio::test]
    async fn connect_compose_mode_with_malformed_target_fails_before_runtime() {
        for settings in [
            serde_json::json!({ "containerMode": "compose" }),
            serde_json::json!({ "containerMode": "compose", "composeService": "web" }),
        ] {
            let mut docker = Docker::new();
            let result = docker.connect(settings).await;
            assert!(
                matches!(&result, Err(SessionError::InvalidConfig(m)) if m.contains("Compose service")),
                "expected InvalidConfig, got {result:?}"
            );
            assert!(!docker.is_connected());
        }
    }

    /// Disconnecting a session that exec'd into a user-owned existing
    /// container must succeed without tearing the container down. With
    /// `manage_container == false` the teardown call is skipped entirely, so no
    /// daemon round-trip happens and the container is left running.
    #[tokio::test]
    async fn disconnect_existing_container_skips_teardown() {
        let Some(state) = fake_connected_state(false, false) else {
            return; // no client constructable here — skip
        };
        let mut docker = Docker::new();
        docker.state = Some(state);
        docker
            .disconnect()
            .await
            .expect("disconnect should not fail");
        assert!(!docker.is_connected());
    }

    /// A pre-cancelled token aborts the connect at its first step — before the
    /// runtime is even contacted, so no Docker daemon is required — and surfaces
    /// the shared cancellation error, leaving the backend disconnected. The
    /// config is otherwise valid, so only the token stops it.
    #[tokio::test]
    async fn connect_cancellable_precancelled_aborts_before_runtime() {
        let mut docker = Docker::new();
        let token = CancellationToken::new();
        token.cancel();
        let result = docker
            .connect_cancellable(serde_json::json!({ "image": "ubuntu:22.04" }), Some(token))
            .await;
        assert!(
            matches!(&result, Err(SessionError::SpawnFailed(m)) if m.contains("cancelled")),
            "expected cancellation error, got {result:?}"
        );
        assert!(!docker.is_connected());
    }

    /// With no token the cancellable path behaves exactly as `connect`: an empty
    /// image fails validation the same way, before any runtime contact.
    #[tokio::test]
    async fn connect_cancellable_none_matches_connect() {
        let settings = serde_json::json!({ "image": "" });
        let plain = Docker::new().connect(settings.clone()).await;
        let cancellable = Docker::new().connect_cancellable(settings, None).await;
        assert!(plain.is_err());
        assert!(cancellable.is_err());
    }

    /// Live-host smoke for #1600: needs a reachable Docker daemon, and checks
    /// Podman too when a Podman API socket is discoverable (`CONTAINER_HOST`).
    /// The integration-fixtures lane runs it on ubuntu, where Docker and a
    /// rootless Podman service run side by side (#5177). By hand, ideally on a
    /// host where `/var/run/docker.sock` points at Podman (the misconfiguration
    /// the bug describes):
    /// `cargo test -p termihub-core --features docker -- --ignored --nocapture
    ///  connect_to_runtime_honours_docker_context`.
    ///
    /// The *endpoint-resolution decision* this exercises is now unit-covered in
    /// `runtime::tests` (`choose_docker_endpoint`, `resolve_podman_socket_uri`),
    /// which run in normal CI without a daemon; this stays as an end-to-end smoke
    /// for the real I/O path.
    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "needs a live Docker daemon and a Podman API socket; \
                lane: integration-fixtures.yml#core-integration"]
    async fn connect_to_runtime_honours_docker_context() {
        // BEFORE: the platform default socket (what the old `Docker` path used
        // via connect_with_local_defaults) — on this host it is Podman.
        let default = bollard::Docker::connect_with_local_defaults().unwrap();
        let default_ver = default.version().await.unwrap();
        println!(
            "default socket -> podman={} server={:?}",
            runtime::version_is_podman(&default_ver),
            default_ver.version
        );

        // AFTER: explicit Docker must reach a real Docker daemon (or fail loud),
        // never silently Podman.
        let docker = connect_to_runtime(&ContainerRuntime::Docker)
            .await
            .expect("explicit Docker should reach a Docker daemon on this host");
        let docker_ver = docker.version().await.unwrap();
        println!(
            "runtime=Docker -> podman={} server={:?}",
            runtime::version_is_podman(&docker_ver),
            docker_ver.version
        );
        assert!(
            !runtime::version_is_podman(&docker_ver),
            "explicit Docker must not land on Podman"
        );

        // Podman must still reach Podman when a socket is discoverable. On
        // macOS the machine API socket is now located via #1622; this step
        // stays best-effort so the test also runs on Docker-only hosts.
        match connect_to_runtime(&ContainerRuntime::Podman).await {
            Ok(podman) => {
                let podman_ver = podman.version().await.unwrap();
                println!(
                    "runtime=Podman -> podman={} server={:?}",
                    runtime::version_is_podman(&podman_ver),
                    podman_ver.version
                );
                assert!(runtime::version_is_podman(&podman_ver));
            }
            Err(e) => println!("runtime=Podman -> socket not discovered: {e}"),
        }

        // Auto prefers the real Docker endpoint (via context), not Podman.
        let auto = connect_to_runtime(&ContainerRuntime::Auto).await.unwrap();
        let auto_ver = auto.version().await.unwrap();
        println!(
            "runtime=Auto -> podman={} server={:?}",
            runtime::version_is_podman(&auto_ver),
            auto_ver.version
        );
        assert!(
            !runtime::version_is_podman(&auto_ver),
            "Auto must prefer real Docker over Podman-behind-docker.sock"
        );
    }

    /// Manual, host-dependent diagnostic for #1622 (MT-RUST-01 in
    /// docs/testing/rust.md). Requires a macOS host with
    /// a **running Podman machine** (`podman machine start`). Proves that
    /// explicit `runtime: Podman` resolves the machine's API socket and reaches
    /// the Podman daemon, where before this fix `podman_socket_uri()` returned
    /// `None`. Run with:
    /// `cargo test -p termihub-core --features docker -- --ignored --nocapture
    ///  connect_to_runtime_reaches_macos_podman_machine`.
    ///
    /// The socket-selection decision is now unit-covered cross-platform via
    /// `runtime::tests::podman_macos_machine_socket_is_last_resort` and the
    /// `podman_machine_socket_in` fixtures; this stays as a live smoke.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    #[ignore = "needs a macOS host with a running Podman machine; manual: MT-RUST-01"]
    async fn connect_to_runtime_reaches_macos_podman_machine() {
        let uri = podman_socket_uri()
            .expect("a running Podman machine's API socket must be resolvable on macOS");
        println!("runtime=Podman -> resolved socket {uri}");
        assert!(
            uri.contains("-api.sock"),
            "expected the machine API socket, got: {uri}"
        );

        let client = connect_to_runtime(&ContainerRuntime::Podman)
            .await
            .expect("explicit Podman should reach the machine daemon on this host");
        let version = client.version().await.unwrap();
        println!(
            "runtime=Podman -> podman={} server={:?}",
            runtime::version_is_podman(&version),
            version.version
        );
        assert!(
            runtime::version_is_podman(&version),
            "explicit Podman must reach a Podman daemon"
        );
    }
}
