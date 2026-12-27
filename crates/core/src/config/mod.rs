use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

/// Default SSH connect/handshake timeout (seconds) when a connection does not
/// configure its own `connectTimeoutSecs`. Bounds how long a connect to an
/// unreachable host may block before failing (#841).
///
/// The budget covers the whole connect — DNS resolution, the TCP connect, and
/// the SSH handshake all run inside it (see
/// `crate::backends::ssh::connect_and_authenticate`). It was raised from the
/// original 20 s (#2087): a host that resolves slowly on the first attempt of
/// the day (cold DNS, e.g. a home Raspberry Pi) could spend most of a 20 s
/// budget in resolution alone and fail before ever connecting. 45 s leaves room
/// for a slow first resolve while still failing a genuinely dead host promptly;
/// raise it further per connection via `connectTimeoutSecs`.
pub const DEFAULT_SSH_CONNECT_TIMEOUT_SECS: u64 = 45;

/// Default SSH-level keepalive interval (seconds) when a connection does not
/// configure its own `keepaliveIntervalSecs`. russh sends a keepalive request
/// this often on an otherwise idle session so a half-open transport is detected
/// promptly. Preserves the historical hardcoded 30 s the SSH backend used before
/// the interval became configurable.
pub const DEFAULT_SSH_KEEPALIVE_INTERVAL_SECS: u64 = 30;

/// Default number of consecutive unanswered SSH keepalives tolerated before the
/// session is torn down, when a connection does not configure its own
/// `keepaliveMaxCount`. Preserves the historical hardcoded 3 the SSH backend used
/// before it became configurable.
pub const DEFAULT_SSH_KEEPALIVE_MAX_COUNT: u32 = 3;

/// Default telnet connect timeout (seconds) when a connection does not configure
/// its own `connectTimeoutSecs`. Bounds how long a connect to an unreachable
/// telnet host may block before failing. Preserves the historical hardcoded 10 s
/// budget the telnet backend used before the timeout became configurable.
pub const DEFAULT_TELNET_CONNECT_TIMEOUT_SECS: u64 = 10;

/// Default FTP connect timeout (seconds) when a connection does not configure its
/// own `connectTimeoutSecs`/`timeoutSecs`. Bounds how long the control-connection
/// establish may block before failing.
pub const DEFAULT_FTP_CONNECT_TIMEOUT_SECS: u64 = 30;

/// Default FTP idle keep-alive interval (seconds) — see [`FtpConfig::keep_alive_secs`].
pub const DEFAULT_FTP_KEEP_ALIVE_SECS: u64 = 60;

/// Return the user's home directory.
///
/// On Unix, reads `$HOME`. On Windows, reads `$USERPROFILE`.
pub fn home_directory() -> Option<PathBuf> {
    home_directory_from(&env_lookup)
}

/// Read a variable from the real process environment (the production lookup).
fn env_lookup(name: &str) -> Option<String> {
    std::env::var(name).ok()
}

/// Pure core of [`home_directory`], reading variables through `lookup`.
///
/// Tests pass their own lookup instead of mutating the process-global
/// environment, which concurrently running tests (local-shell spawns resolving
/// their working directory) read (#3419).
fn home_directory_from(lookup: &dyn Fn(&str) -> Option<String>) -> Option<PathBuf> {
    #[cfg(unix)]
    {
        lookup("HOME").map(PathBuf::from)
    }
    #[cfg(windows)]
    {
        lookup("USERPROFILE").map(PathBuf::from)
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = lookup;
        None
    }
}

/// The `{PORTABLE_DIR}` path placeholder.
///
/// In portable mode it resolves to the portable base directory (the folder
/// holding the portable `data/` directory, which on macOS is the folder next to
/// the `.app` bundle), so a path such as `{PORTABLE_DIR}/data/keys/id_rsa`
/// stays valid when the drive letter or mount point changes. In installed mode
/// it is left verbatim (#4571).
pub const PORTABLE_DIR_PLACEHOLDER: &str = "{PORTABLE_DIR}";

/// The portable base directory, published once at boot by the desktop app.
static PORTABLE_BASE_DIR: OnceLock<PathBuf> = OnceLock::new();

/// Publish the portable base directory so [`expand_config_value`] and
/// [`expand_tilde_only`] resolve the `{PORTABLE_DIR}` placeholder against it.
///
/// The desktop app calls this once at boot when it detects portable mode. It is
/// never called in installed mode, so the placeholder then stays verbatim. The
/// value is write-once for the life of the process: a second call is ignored
/// and returns `false`.
pub fn set_portable_base_dir(base_dir: PathBuf) -> bool {
    PORTABLE_BASE_DIR.set(base_dir).is_ok()
}

/// The portable base directory published by [`set_portable_base_dir`], or
/// `None` in installed mode.
pub fn portable_base_dir() -> Option<&'static Path> {
    PORTABLE_BASE_DIR.get().map(PathBuf::as_path)
}

/// Replace every `{PORTABLE_DIR}` placeholder in `value` with the portable
/// base directory published at boot. Returns `value` unchanged in installed
/// mode or when it contains no placeholder.
pub fn resolve_portable_placeholder(value: &str) -> String {
    resolve_portable_placeholder_with(value, portable_base_dir())
}

/// The app-owned temporary directory, published once at boot by the desktop
/// app in portable mode (#5764).
static APP_TEMP_DIR: OnceLock<PathBuf> = OnceLock::new();

/// Publish the directory termiHub's own temporary and staging files go to.
///
/// The desktop app calls this once at boot in portable mode with a `tmp/`
/// folder inside the portable `data/` directory, so staging files (remote
/// clipboard files, X server cookies) stay on the
/// portable medium instead of the host's temp folder. It is never called in
/// installed mode. Write-once: a second call is ignored and returns `false`.
pub fn set_app_temp_dir(dir: PathBuf) -> bool {
    APP_TEMP_DIR.set(dir).is_ok()
}

/// The directory for termiHub's own temporary and staging files: the one
/// published by [`set_app_temp_dir`] (portable mode), otherwise the OS temp
/// directory. Callers create their own subdirectory below it.
pub fn app_temp_dir() -> PathBuf {
    app_temp_dir_with(APP_TEMP_DIR.get().map(PathBuf::as_path), std::env::temp_dir)
}

/// Pure core of [`app_temp_dir`]: the published directory wins, otherwise
/// `os_temp` is consulted. Taking both explicitly keeps tests free of the
/// process-global state.
pub fn app_temp_dir_with(published: Option<&Path>, os_temp: impl FnOnce() -> PathBuf) -> PathBuf {
    published.map_or_else(os_temp, Path::to_path_buf)
}

/// Pure core of [`resolve_portable_placeholder`], taking the base directory
/// explicitly (`None` = installed mode) so tests need no process-global state.
///
/// Trailing path separators are trimmed from the base directory before
/// substitution, so a base at a drive or filesystem root (`E:\`, `/`) does
/// not yield a doubled separator. Either separator style after the placeholder
/// is kept as written (`{PORTABLE_DIR}\data\keys` works on Windows).
fn resolve_portable_placeholder_with(value: &str, base_dir: Option<&Path>) -> String {
    let Some(base_dir) = base_dir else {
        return value.to_owned();
    };
    if !value.contains(PORTABLE_DIR_PLACEHOLDER) {
        return value.to_owned();
    }
    let base = base_dir.to_string_lossy();
    let base = base.trim_end_matches(['/', '\\']);
    value.replace(PORTABLE_DIR_PLACEHOLDER, base)
}

/// Expand a leading `~` or `~/` to the user's home directory.
///
/// A `{PORTABLE_DIR}` placeholder is resolved first (see
/// [`resolve_portable_placeholder`]).
///
/// Returns the input unchanged if it does not start with `~/` (or is not just
/// `~`), or if the home directory cannot be resolved. `~user` paths are left
/// unchanged. Unlike [`expand_config_value`], this does **not** perform
/// environment variable substitution, so it is safe for user-supplied paths
/// where a literal `$` should not be interpreted.
pub fn expand_tilde_only(path: &str) -> String {
    let resolved = resolve_portable_placeholder(path);
    let path = resolved.as_str();
    if path != "~" && !path.starts_with("~/") && !path.starts_with(r"~\") {
        return path.to_string();
    }
    let Some(home) = home_directory() else {
        return path.to_string();
    };
    let home = home.to_string_lossy();
    if path == "~" {
        home.into_owned()
    } else {
        format!("{}{}", home, &path[1..])
    }
}

/// Expand `${VAR}` / `$VAR` placeholders, a leading `~`, and the
/// `{PORTABLE_DIR}` placeholder in a config value.
///
/// Backed by the `shellexpand` crate. Unknown environment variables expand to
/// an empty string. Tilde expansion uses [`home_directory`]; `~user` paths
/// are left unchanged. `{PORTABLE_DIR}` is resolved after the shell-style
/// expansion (see [`resolve_portable_placeholder`]), so a `$` or `~` inside the
/// portable base directory itself is never re-expanded.
pub fn expand_config_value(value: &str) -> String {
    resolve_portable_placeholder(&expand_config_value_with(value, &env_lookup))
}

/// Read the initial terminal size `(cols, rows)` from a connection's settings.
///
/// The frontend fits the terminal before `createTerminal` and puts the fitted
/// `cols`/`rows` into the connection settings so a backend can spawn its PTY
/// (or report its window size) at the right dimensions from the start — the
/// shell's first prompt and the OSC 7 line-erase depend on the width (#4102).
///
/// Each dimension is read independently from a JSON number or a numeric
/// string; an absent, zero, negative, non-numeric, or out-of-`u16`-range value
/// falls back to the 80x24 default for that dimension.
pub fn terminal_size_from_settings(settings: &serde_json::Value) -> (u16, u16) {
    let dim = |key: &str, default: u16| -> u16 {
        settings
            .get(key)
            .and_then(|v| {
                v.as_u64()
                    .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
            })
            .and_then(|n| u16::try_from(n).ok())
            .filter(|&n| n > 0)
            .unwrap_or(default)
    };
    (dim("cols", default_cols()), dim("rows", default_rows()))
}

/// Pure core of [`expand_config_value`], reading variables (including the home
/// directory) through `env` rather than the process environment, so tests can
/// supply values without mutating shared global state (#3419).
fn expand_config_value_with(value: &str, env: &dyn Fn(&str) -> Option<String>) -> String {
    let home_dir = || home_directory_from(env).map(|p| p.to_string_lossy().into_owned());
    let lookup = |name: &str| -> Result<Option<String>, std::convert::Infallible> {
        Ok(Some(env(name).unwrap_or_default()))
    };
    // Lookup returns Infallible, so shellexpand cannot raise a LookupError here.
    // The `Err` arm is therefore dead; fall back to the unexpanded value rather
    // than panicking, keeping this call panic-free per the no-`.unwrap()` policy.
    shellexpand::full_with_context(value, home_dir, lookup)
        .map(|expanded| expanded.into_owned())
        .unwrap_or_else(|_| value.to_owned())
}

/// Expand `${VAR}` placeholders and `~` in an optional SSH key path, stripping
/// any surrounding quotes first — users often paste paths like `"C:\...\key"`.
fn expand_key_path(key_path: Option<String>) -> Option<String> {
    key_path.map(|s| {
        let stripped = s.trim().trim_matches('"').trim_matches('\'');
        expand_config_value(stripped)
    })
}

/// Terminal dimensions (columns x rows).
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct PtySize {
    #[serde(default = "default_cols")]
    pub cols: u16,
    #[serde(default = "default_rows")]
    pub rows: u16,
}

impl Default for PtySize {
    fn default() -> Self {
        Self {
            cols: default_cols(),
            rows: default_rows(),
        }
    }
}

/// A key-value pair for environment variables.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
pub struct EnvVar {
    pub key: String,
    pub value: String,
}

/// A Docker volume mount definition.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct VolumeMount {
    pub host_path: String,
    pub container_path: String,
    // Always serialized (no `skip_serializing_if`), but the hand-written frontend
    // interface marked it optional. Reproduce that `readOnly?: boolean` shape via
    // the `Option` TS-gen alias so the generated DTO is byte-identical to the
    // replaced hand-written type.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub read_only: bool,
}

/// Unified shell session configuration.
///
/// Superset of desktop `LocalShellConfig` and agent `ShellConfig`.
/// - `shell`: shell executable path or name; `None` means auto-detect.
/// - `cols`/`rows`: terminal dimensions (defaults 80x24).
/// - `env`: additional environment variables for the shell process.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShellConfig {
    pub shell: Option<String>,
    pub initial_command: Option<String>,
    pub starting_directory: Option<String>,
    #[serde(default = "default_cols")]
    pub cols: u16,
    #[serde(default = "default_rows")]
    pub rows: u16,
    #[serde(default)]
    pub env: HashMap<String, String>,
}

impl Default for ShellConfig {
    fn default() -> Self {
        Self {
            shell: None,
            initial_command: None,
            starting_directory: None,
            cols: default_cols(),
            rows: default_rows(),
            env: HashMap::new(),
        }
    }
}

/// Unified serial port configuration.
///
/// Shared between desktop and agent serial backends.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialConfig {
    #[serde(default)]
    pub port: String,
    #[serde(default = "default_baud_rate", deserialize_with = "de_u32_num_or_str")]
    pub baud_rate: u32,
    #[serde(default = "default_data_bits", deserialize_with = "de_u8_num_or_str")]
    pub data_bits: u8,
    #[serde(default = "default_stop_bits", deserialize_with = "de_u8_num_or_str")]
    pub stop_bits: u8,
    #[serde(default = "default_parity")]
    pub parity: String,
    #[serde(default = "default_flow_control")]
    pub flow_control: String,
}

impl Default for SerialConfig {
    fn default() -> Self {
        Self {
            port: String::new(),
            baud_rate: default_baud_rate(),
            data_bits: default_data_bits(),
            stop_bits: default_stop_bits(),
            parity: default_parity(),
            flow_control: default_flow_control(),
        }
    }
}

/// Container runtime selection for Docker/Podman sessions.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "lowercase")]
pub enum ContainerRuntime {
    /// Automatically detect Docker or Podman.
    #[default]
    Auto,
    /// Use Docker explicitly.
    Docker,
    /// Use Podman explicitly.
    Podman,
}

/// How a Docker/Podman session obtains its container.
///
/// [`New`](ContainerMode::New) (the default, back-compatible) creates and runs a
/// fresh container from the configured image. [`Existing`](ContainerMode::Existing)
/// execs an interactive shell into a container the user already started
/// (identified by [`DockerConfig::existing_container`]) — the image is not pulled,
/// no container is created, and the container is never stopped or removed on
/// disconnect. [`Compose`](ContainerMode::Compose) is like
/// `Existing`, but names a Docker Compose service
/// ([`DockerConfig::compose_service`]) that is resolved to that service's
/// running container at connect time (#3784), so a recreate or scale change
/// that renames the container does not break the saved connection.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ContainerMode {
    /// Create and run a new container from the image (default).
    #[default]
    New,
    /// Exec into an existing, already-running container.
    Existing,
    /// Exec into the running container of a Docker Compose service (#3784).
    Compose,
}

/// Unified Docker container session configuration.
///
/// Superset of desktop `DockerConfig` and agent `DockerSessionConfig`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerConfig {
    #[serde(default)]
    pub runtime: ContainerRuntime,
    /// How the session gets its container. Defaults to [`ContainerMode::New`] so
    /// existing configs (which omit the field) create a fresh container exactly
    /// as before.
    #[serde(default)]
    pub container_mode: ContainerMode,
    /// Name or ID of the running container to exec into when
    /// [`container_mode`](Self::container_mode) is [`ContainerMode::Existing`].
    /// Ignored in [`ContainerMode::New`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub existing_container: Option<String>,
    /// Docker Compose service to exec into, as `project/service`, when
    /// [`container_mode`](Self::container_mode) is [`ContainerMode::Compose`]
    /// (#3784). Resolved at connect time to the service's running container
    /// (the lowest `com.docker.compose.container-number` when it is scaled).
    /// Ignored in the other modes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compose_service: Option<String>,
    pub image: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shell: Option<String>,
    /// User the shell runs as: a name or UID, optionally `:group` / `:GID`
    /// (`docker exec --user`, #9507). Also the user of a container created in
    /// [`ContainerMode::New`]. `None`: the image's default user.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
    #[serde(default = "default_cols")]
    pub cols: u16,
    #[serde(default = "default_rows")]
    pub rows: u16,
    #[serde(default)]
    pub env_vars: Vec<EnvVar>,
    #[serde(default)]
    pub volumes: Vec<VolumeMount>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub working_directory: Option<String>,
    #[serde(default = "default_remove_on_exit")]
    pub remove_on_exit: bool,
    #[serde(default)]
    pub env: HashMap<String, String>,
}

impl Default for DockerConfig {
    fn default() -> Self {
        Self {
            runtime: ContainerRuntime::Auto,
            container_mode: ContainerMode::New,
            existing_container: None,
            compose_service: None,
            image: String::new(),
            shell: None,
            user: None,
            cols: default_cols(),
            rows: default_rows(),
            env_vars: Vec::new(),
            volumes: Vec::new(),
            working_directory: None,
            remove_on_exit: default_remove_on_exit(),
            env: HashMap::new(),
        }
    }
}

/// Configuration for a single jump host (bastion) hop in a `ProxyJump` chain.
///
/// Mirrors OpenSSH's `-J` / `ProxyJump` directive: a hop is itself a minimal SSH
/// connection used purely as transport to reach the next hop (or the target).
///
/// Core only uses the inline connection fields here. A hop sourced from a saved
/// connection (referenced by `connection_id`) is resolved to these inline values
/// by the desktop layer *before* the config reaches core — `connection_id`
/// is carried only so the stored config round-trips.
///
/// The TypeScript DTO is generated from this struct via ts-rs.
/// The `skip_serializing_if` fields are absent (not `null`) on the wire, so they
/// are emitted as optional `field?: T`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct JumpHostConfig {
    /// Reference to a saved SSH connection ID (resolved to the inline fields by
    /// the desktop layer; unused by core).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub connection_id: Option<String>,
    pub host: String,
    /// SSH port. The generated type widens it to `number | ""`: the frontend
    /// shares this shape with the jump-host editor, where a cleared field is the
    /// `""` blank-value convention (#1444) that `validateProxyJump` rejects
    /// before save. A persisted hop always holds a number.
    #[serde(default = "default_ssh_port")]
    #[cfg_attr(test, ts(type = "number | \"\""))]
    pub port: u16,
    pub username: String,
    /// `"key"` | `"password"` | `"agent"`.
    pub auth_method: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub password: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub key_path: Option<String>,
    /// Per-hop connect/handshake timeout (seconds). `None` falls back to
    /// [`DEFAULT_SSH_CONNECT_TIMEOUT_SECS`], mirroring [`SshConfig`], so a slow
    /// bastion can be given a longer budget than a fast one (#951).
    ///
    /// ts-rs maps `u64` to `bigint`, but serde emits a JSON number, so the
    /// generated type is overridden to `number`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "number"))]
    pub connect_timeout_secs: Option<u64>,
}

impl Default for JumpHostConfig {
    fn default() -> Self {
        Self {
            connection_id: None,
            host: String::new(),
            port: default_ssh_port(),
            username: String::new(),
            auth_method: String::new(),
            password: None,
            key_path: None,
            connect_timeout_secs: None,
        }
    }
}

impl JumpHostConfig {
    /// Build a minimal [`SshConfig`] for establishing this hop, reusing the
    /// standard connect/auth machinery. Terminal-only fields (cols/rows/shell)
    /// are irrelevant for a transport hop and left at their defaults.
    pub fn to_ssh_config(&self) -> SshConfig {
        SshConfig {
            host: self.host.clone(),
            port: self.port,
            username: self.username.clone(),
            auth_method: self.auth_method.clone(),
            password: self.password.clone(),
            key_path: self.key_path.clone(),
            connect_timeout_secs: self.connect_timeout_secs,
            ..SshConfig::default()
        }
    }

    /// Return a copy with all `${VAR}` placeholders and `~` expanded in the
    /// inline connection fields.
    ///
    /// `password` is a secret and is deliberately left verbatim — see
    /// [`SshConfig::expand`] for the rationale.
    pub fn expand(mut self) -> Self {
        self.host = expand_config_value(&self.host);
        self.username = expand_config_value(&self.username);
        self.key_path = expand_key_path(self.key_path);
        self
    }
}

/// Unified SSH session configuration.
///
/// Superset of desktop `SshConfig` and agent `SshSessionConfig`.
/// - `port`: defaults to 22.
/// - `cols`/`rows`: terminal dimensions (defaults 80x24).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConfig {
    pub host: String,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    pub username: String,
    pub auth_method: String,
    pub password: Option<String>,
    pub key_path: Option<String>,
    /// The connection's Shell field (#7460): a shell the session runs on its
    /// PTY (an SSH `exec` request, as written) in place of the login shell.
    /// Unlike [`remote_command`](Self::remote_command), which wins over it,
    /// the session still types its setup into it. `None` starts the login
    /// shell.
    pub shell: Option<String>,
    #[serde(default = "default_cols")]
    pub cols: u16,
    #[serde(default = "default_rows")]
    pub rows: u16,
    #[serde(default)]
    pub env: HashMap<String, String>,
    #[serde(default)]
    pub enable_x11_forwarding: bool,
    /// Forward X11 with a short-lived untrusted cookie (OpenSSH's
    /// `ForwardX11Trusted no`, #5585) instead of the real local one. Missing
    /// in a saved connection means [`DEFAULT_X11_UNTRUSTED`].
    #[serde(default = "default_x11_untrusted")]
    pub x11_untrusted: bool,
    /// Minutes after connecting during which untrusted X11 forwarding accepts
    /// new X11 connections (OpenSSH's `ForwardX11Timeout`, #5600). `None`
    /// means [`DEFAULT_X11_UNTRUSTED_TIMEOUT_MINS`]; `0` means no client-side
    /// limit; values above [`MAX_X11_UNTRUSTED_TIMEOUT_MINS`] are capped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x11_untrusted_timeout_mins: Option<u32>,
    /// When the server refuses `x11-req` (or does not answer it), forward X11
    /// through a `tcpip-forward` listener on the server's localhost instead
    /// (#7752). Off unless the connection opts in: the listener overrides the
    /// server's `X11Forwarding no` and is reachable by every account on the
    /// server (only clients with the session's fake cookie get through).
    #[serde(default)]
    pub x11_fallback_forwarding: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enable_monitoring: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enable_file_browser: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub save_password: Option<bool>,
    /// Maximum time (seconds) to wait for the TCP connect + SSH handshake before
    /// failing. `None` falls back to [`DEFAULT_SSH_CONNECT_TIMEOUT_SECS`] (#841).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connect_timeout_secs: Option<u64>,
    /// SSH-level keepalive interval (seconds). `None` falls back to
    /// [`DEFAULT_SSH_KEEPALIVE_INTERVAL_SECS`] (30 s), the value the backend used
    /// before this became configurable, so existing saved connections are
    /// unchanged. Omitted from the serialized form when unset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keepalive_interval_secs: Option<u64>,
    /// Number of consecutive unanswered SSH keepalives tolerated before the
    /// session is torn down. `None` falls back to
    /// [`DEFAULT_SSH_KEEPALIVE_MAX_COUNT`] (3). Omitted from the
    /// serialized form when unset so existing saved connections stay byte-stable.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keepalive_max_count: Option<u32>,
    /// Optional jump host (`ProxyJump`) chain, ordered outermost → innermost
    /// (`ssh -J edge,bastion` ⇒ `[edge, bastion]`). Empty means a direct
    /// connection. Accepts the legacy `jumpHosts` key for forward compatibility.
    #[serde(default, alias = "jumpHosts", skip_serializing_if = "Vec::is_empty")]
    pub proxy_jump: Vec<JumpHostConfig>,
    /// Forward the local `ssh-agent` to the target (OpenSSH `ForwardAgent`, #1699).
    /// When `true`, agent forwarding is requested on the session channel so the
    /// user's local agent keys are reachable on the final host — and, because the
    /// forwarded-agent channel rides the jump-host tunnel, end to end through the
    /// `proxy_jump` chain. Serde-defaults to `false` and is omitted when false so
    /// existing saved connections stay byte-stable, mirroring `proxy_jump` above.
    #[serde(default, skip_serializing_if = "is_false")]
    pub forward_agent: bool,
    /// Optional outbound proxy (SOCKS4/4a, SOCKS5 or HTTP `CONNECT`) the TCP
    /// connection is dialled through before the SSH handshake (#4867). With a
    /// `proxy_jump` chain it applies to the first hop only — later hops ride the
    /// SSH channels of the hop before. `None` (the default, omitted from the
    /// serialized form) means a direct connection.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proxy: Option<SshProxyConfig>,
    /// A command the session runs on its PTY (an SSH `exec` request) in place
    /// of the interactive login shell (#7451). Internal, not in the settings
    /// form: agent setup runs a plain `sh` here, so nothing the login shell
    /// asks at startup (the oh-my-zsh update question, a MOTD pager) can read
    /// the lines it types. With a command the session types no setup of its
    /// own (env fallback, X11, shell integration). `None` (the default, omitted
    /// from the serialized form) starts the login shell.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_command: Option<String>,
}

/// Protocol of an outbound connection proxy (#4867).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SshProxyType {
    /// SOCKS4 (SOCKS4a when the target is a host name). No password support.
    Socks4,
    /// SOCKS5 (RFC 1928) with optional username/password auth (RFC 1929).
    Socks5,
    /// HTTP `CONNECT` tunnel with optional Basic proxy authentication.
    Http,
}

impl SshProxyType {
    /// Parse the settings value (`"socks4"`, `"socks5"`, `"http"`); `None` for
    /// `"none"`, an empty or an unknown value.
    pub fn from_setting(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "socks4" => Some(Self::Socks4),
            "socks5" => Some(Self::Socks5),
            "http" => Some(Self::Http),
            _ => None,
        }
    }

    /// The conventional port for this proxy type, used when none is set.
    pub fn default_port(self) -> u16 {
        match self {
            Self::Socks4 | Self::Socks5 => 1080,
            Self::Http => 8080,
        }
    }

    /// Human-readable protocol name for messages.
    pub fn label(self) -> &'static str {
        match self {
            Self::Socks4 => "SOCKS4",
            Self::Socks5 => "SOCKS5",
            Self::Http => "HTTP",
        }
    }
}

/// An outbound proxy an SSH connection is dialled through (#4867).
///
/// `password` is a secret: it comes from the credential store at connect time
/// (settings key `proxyPassword`), is never logged, and is redacted from this
/// type's [`Debug`] output.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshProxyConfig {
    /// Proxy protocol.
    #[serde(rename = "type")]
    pub proxy_type: SshProxyType,
    /// Proxy host name or IP address.
    pub host: String,
    /// Proxy port.
    pub port: u16,
    /// Proxy user name (SOCKS4 user id, SOCKS5 / HTTP auth user), if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    /// Proxy password (SOCKS5 / HTTP only), if any. Secret.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
}

impl std::fmt::Debug for SshProxyConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SshProxyConfig")
            .field("proxy_type", &self.proxy_type)
            .field("host", &self.host)
            .field("port", &self.port)
            .field("username", &self.username)
            .field("password", &self.password.as_ref().map(|_| "<redacted>"))
            .finish()
    }
}

impl SshProxyConfig {
    /// Return a copy with `${VAR}` placeholders expanded in the non-secret
    /// fields (`host`, `username`). The password stays verbatim, like
    /// [`SshConfig::password`].
    pub fn expand(mut self) -> Self {
        self.host = expand_config_value(&self.host);
        self.username = self.username.map(|u| expand_config_value(&u));
        self
    }
}

impl SshConfig {
    /// Connect/handshake timeout, falling back to the default when unset.
    pub fn connect_timeout(&self) -> Duration {
        Duration::from_secs(
            self.connect_timeout_secs
                .unwrap_or(DEFAULT_SSH_CONNECT_TIMEOUT_SECS),
        )
    }

    /// SSH-level keepalive interval, falling back to the default when unset.
    pub fn keepalive_interval(&self) -> Duration {
        Duration::from_secs(
            self.keepalive_interval_secs
                .unwrap_or(DEFAULT_SSH_KEEPALIVE_INTERVAL_SECS),
        )
    }

    /// Consecutive unanswered keepalives tolerated, falling back to the default
    /// when unset.
    pub fn keepalive_max_count(&self) -> u32 {
        self.keepalive_max_count
            .unwrap_or(DEFAULT_SSH_KEEPALIVE_MAX_COUNT)
    }
}

impl Default for SshConfig {
    fn default() -> Self {
        Self {
            host: String::new(),
            port: default_ssh_port(),
            username: String::new(),
            auth_method: String::new(),
            password: None,
            key_path: None,
            shell: None,
            cols: default_cols(),
            rows: default_rows(),
            env: HashMap::new(),
            enable_x11_forwarding: false,
            x11_untrusted: DEFAULT_X11_UNTRUSTED,
            x11_untrusted_timeout_mins: None,
            x11_fallback_forwarding: false,
            enable_monitoring: None,
            enable_file_browser: None,
            save_password: None,
            connect_timeout_secs: None,
            keepalive_interval_secs: None,
            keepalive_max_count: None,
            proxy_jump: Vec::new(),
            forward_agent: false,
            proxy: None,
            remote_command: None,
        }
    }
}

/// Unified WSL (Windows Subsystem for Linux) session configuration.
///
/// Windows-only. Configures a WSL distribution session with optional
/// starting directory and initial command.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WslConfig {
    /// WSL distribution name (e.g., `"Ubuntu"`, `"Debian"`).
    pub distribution: String,
    /// User the shell runs as (`wsl -u`, #9507). `None`: the distribution's
    /// default user.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
    /// Directory to start the shell in (within the WSL filesystem).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub starting_directory: Option<String>,
    /// Command to run after the shell starts.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub initial_command: Option<String>,
    /// Terminal column count.
    #[serde(default = "default_cols")]
    pub cols: u16,
    /// Terminal row count.
    #[serde(default = "default_rows")]
    pub rows: u16,
    /// Additional environment variables for the shell process.
    #[serde(default)]
    pub env: HashMap<String, String>,
}

impl Default for WslConfig {
    fn default() -> Self {
        Self {
            distribution: String::new(),
            user: None,
            starting_directory: None,
            initial_command: None,
            cols: default_cols(),
            rows: default_rows(),
            env: HashMap::new(),
        }
    }
}

/// Unified telnet session configuration.
///
/// Shared between desktop and agent telnet backends.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelnetConfig {
    pub host: String,
    #[serde(default = "default_telnet_port")]
    pub port: u16,
    /// Maximum time (seconds) to wait for the TCP connect before failing. `None`
    /// falls back to [`DEFAULT_TELNET_CONNECT_TIMEOUT_SECS`]. Named and shaped to
    /// match [`SshConfig::connect_timeout_secs`] so the connect-timeout surface
    /// is consistent across backends. Omitted from the serialized
    /// form when unset, so existing saved connections stay byte-stable.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connect_timeout_secs: Option<u64>,
}

impl Default for TelnetConfig {
    fn default() -> Self {
        Self {
            host: String::new(),
            port: default_telnet_port(),
            connect_timeout_secs: None,
        }
    }
}

impl TelnetConfig {
    /// Connect timeout, falling back to the default when unset. Mirrors
    /// [`SshConfig::connect_timeout`] so all backends expose the same accessor.
    pub fn connect_timeout(&self) -> Duration {
        Duration::from_secs(
            self.connect_timeout_secs
                .unwrap_or(DEFAULT_TELNET_CONNECT_TIMEOUT_SECS),
        )
    }
}

/// TLS negotiation mode for an FTP connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum FtpTlsMode {
    /// Plain FTP — no encryption (credentials and data sent in cleartext).
    #[default]
    None,
    /// Explicit FTPS — connect plain, then upgrade via `AUTH TLS` (STARTTLS).
    Explicit,
    /// Implicit FTPS — TLS handshake immediately on connect (legacy, port 990).
    Implicit,
}

/// FTP data-channel mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum FtpDataMode {
    /// Passive mode (default, firewall-friendly): client opens the data channel.
    #[default]
    Passive,
    /// Active mode: server connects back to the client for the data channel.
    Active,
}

/// FTP transfer representation type.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum FtpTransferType {
    /// Binary / image mode — bytes transferred verbatim (default).
    #[default]
    Binary,
    /// ASCII mode — line-ending translation between hosts.
    Ascii,
}

/// FTP / FTPS session configuration.
///
/// Desktop-only connection config for the `ftp` backend. File listing and
/// transfers are layered on later; this struct carries the connect-time
/// settings (server, TLS, auth, data mode).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FtpConfig {
    /// Hostname or IP address of the FTP server.
    pub host: String,
    /// Control-channel port (21 for plain/explicit, 990 for implicit FTPS).
    #[serde(default = "default_ftp_port")]
    pub port: u16,
    /// TLS negotiation mode.
    #[serde(default)]
    pub tls_mode: FtpTlsMode,
    /// Whether to log in anonymously (username `anonymous`).
    #[serde(default, deserialize_with = "de_null_as_default")]
    pub anonymous: bool,
    /// Login username (ignored when [`anonymous`](Self::anonymous) is set).
    /// A `null` (the form's value while the field is hidden) reads as empty.
    #[serde(default, deserialize_with = "de_null_as_default")]
    pub username: String,
    /// Login password (ignored when [`anonymous`](Self::anonymous) is set).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
    /// Data-channel mode (passive/active).
    #[serde(default)]
    pub mode: FtpDataMode,
    /// Transfer representation type (binary/ascii).
    #[serde(default)]
    pub transfer_type: FtpTransferType,
    /// Directory to change into after login (`CWD`), if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_directory: Option<String>,
    /// Connect timeout in seconds, under the unified `connectTimeoutSecs` name
    /// shared with SSH/telnet (#2901). The historical FTP key
    /// `timeoutSecs` is still accepted on read (alias) so settings saved by
    /// older builds keep loading; only the unified key is written. A bag with
    /// both keys must be normalized first
    /// ([`normalize_ftp_connect_timeout`](crate::connection::normalize_ftp_connect_timeout)),
    /// otherwise serde rejects it as a duplicate field.
    #[serde(
        rename = "connectTimeoutSecs",
        alias = "timeoutSecs",
        default = "default_ftp_connect_timeout_secs"
    )]
    pub connect_timeout_secs: u64,
    /// Idle keep-alive interval in seconds. A periodic `NOOP` is sent on the
    /// browsing control connection every `keep_alive_secs` seconds to stop
    /// servers dropping an idle connection. `0` disables keep-alive.
    ///
    /// FTP liveness uses this application-level `NOOP` rather than the OS TCP
    /// keepalive shared by the SSH/telnet stream backends
    /// (`crate::net::TcpKeepalivePolicy`): idle FTP control connections are
    /// commonly dropped by servers, so a protocol-level probe is required. See
    /// the per-backend liveness policy documented in `crate::net`.
    #[serde(default = "default_ftp_keep_alive_secs")]
    pub keep_alive_secs: u64,
    /// When set, the plain-FTP insecure-connection warning is suppressed for
    /// this connection (the user checked "Don't warn again for this
    /// connection"). Set implicitly by the connect-time warning modal, not by
    /// the settings form, so it has no corresponding schema field.
    #[serde(default)]
    pub suppress_security_warning: bool,
}

impl Default for FtpConfig {
    fn default() -> Self {
        Self {
            host: String::new(),
            port: default_ftp_port(),
            tls_mode: FtpTlsMode::default(),
            anonymous: false,
            username: String::new(),
            password: None,
            mode: FtpDataMode::default(),
            transfer_type: FtpTransferType::default(),
            initial_directory: None,
            connect_timeout_secs: default_ftp_connect_timeout_secs(),
            keep_alive_secs: default_ftp_keep_alive_secs(),
            suppress_security_warning: false,
        }
    }
}

impl FtpConfig {
    /// Connect timeout as a [`Duration`]. Named to match
    /// [`SshConfig::connect_timeout`] / [`TelnetConfig::connect_timeout`] so all
    /// backends expose the same accessor.
    pub fn connect_timeout(&self) -> Duration {
        Duration::from_secs(self.connect_timeout_secs)
    }

    /// Keep-alive interval as a [`Duration`], or `None` when disabled (`0`).
    ///
    /// Backends spawn a periodic `NOOP` task on this interval; returning `None`
    /// means no keep-alive task should be started.
    pub fn keep_alive_interval(&self) -> Option<Duration> {
        (self.keep_alive_secs > 0).then(|| Duration::from_secs(self.keep_alive_secs))
    }
}

// --- Expand methods ---

impl ShellConfig {
    /// Return a copy with all `${VAR}` placeholders and `~` expanded.
    ///
    /// Environment-variable *values* are expanded too, so a configured value of
    /// `${HOME}/bin` resolves against the launching process's environment. Keys
    /// (variable names) are left verbatim.
    pub fn expand(mut self) -> Self {
        self.shell = self.shell.map(|s| expand_config_value(&s));
        self.starting_directory = self.starting_directory.map(|s| expand_config_value(&s));
        self.initial_command = self.initial_command.map(|s| expand_config_value(&s));
        self.env = self
            .env
            .into_iter()
            .map(|(k, v)| (k, expand_config_value(&v)))
            .collect();
        self
    }
}

// NOTE: WslConfig intentionally has no `expand()`. WSL values are passed to the
// guest literally: the connect path (`crates/core/src/backends/wsl.rs`) never expands
// them, and host-side expansion (`expand_config_value` resolves `~` / `${VAR}`
// against the Windows host) would corrupt a Linux path. See
// `docs/architecture/core.md#wsl-settings-are-literal`.

impl TelnetConfig {
    /// Return a copy with all `${VAR}` placeholders and `~` expanded.
    pub fn expand(mut self) -> Self {
        self.host = expand_config_value(&self.host);
        self
    }
}

impl SerialConfig {
    /// Return a copy with all `${VAR}` placeholders and `~` expanded.
    pub fn expand(mut self) -> Self {
        self.port = expand_config_value(&self.port);
        self
    }
}

impl FtpConfig {
    /// Return a copy with `${VAR}` placeholders and `~` expanded in the
    /// non-secret fields (`host`, `username`, `initial_directory`).
    ///
    /// `password` is a secret and is deliberately left verbatim — see
    /// [`SshConfig::expand`] for the rationale.
    pub fn expand(mut self) -> Self {
        self.host = expand_config_value(&self.host);
        self.username = expand_config_value(&self.username);
        self.initial_directory = self.initial_directory.map(|s| expand_config_value(&s));
        self
    }
}

impl SshConfig {
    /// Return a copy with `${VAR}` placeholders and `~` expanded in the
    /// non-secret fields (`host`, `username`, `key_path`, and each `proxy_jump`
    /// hop's non-secret fields, and the proxy's host and user).
    ///
    /// `password` is **deliberately left verbatim**. A password is opaque
    /// secret material, not a template: `$`, `${VAR}`, and a leading `~` are all
    /// valid password characters. Running it through [`expand_config_value`]
    /// would (a) silently corrupt the stored secret (an unknown var expands to
    /// the empty string, deleting characters; a leading `~` becomes a home
    /// path) and (b) expand an embedded `${VAR}` to the desktop process's
    /// environment value, leaking it into the credential sent to the remote
    /// host — an env-var exfiltration channel against a malicious server.
    /// `key_path` is a *path* to a key file, not the key itself, so it still
    /// expands.
    pub fn expand(mut self) -> Self {
        self.host = expand_config_value(&self.host);
        self.username = expand_config_value(&self.username);
        self.key_path = expand_key_path(self.key_path);
        self.proxy_jump = self.proxy_jump.into_iter().map(|h| h.expand()).collect();
        self.proxy = self.proxy.map(SshProxyConfig::expand);
        self
    }
}

impl DockerConfig {
    /// Return a copy with all `${VAR}` placeholders and `~` expanded.
    pub fn expand(mut self) -> Self {
        self.image = expand_config_value(&self.image);
        self.existing_container = self.existing_container.map(|s| expand_config_value(&s));
        self.compose_service = self.compose_service.map(|s| expand_config_value(&s));
        self.shell = self.shell.map(|s| expand_config_value(&s));
        self.working_directory = self.working_directory.map(|s| expand_config_value(&s));
        for env in &mut self.env_vars {
            env.key = expand_config_value(&env.key);
            env.value = expand_config_value(&env.value);
        }
        for vol in &mut self.volumes {
            vol.host_path = expand_config_value(&vol.host_path);
            vol.container_path = expand_config_value(&vol.container_path);
        }
        self
    }
}

// --- Flexible numeric deserialization ---

/// A number that may arrive on the wire as a JSON number *or* a numeric string.
///
/// termiHub's schema-driven connection form renders the serial framing fields
/// (baud rate / data bits / stop bits) as `Select` widgets, whose chosen value
/// is emitted as a **string** (`"115200"`). Stored connection definitions,
/// agent-forwarded configs, and the `docs/remote-protocol.md` session config
/// instead carry them as JSON **numbers** (`115200`). Both must deserialize;
/// anything else — a malformed string, a boolean, a float, an array, an
/// object — is **rejected** rather than silently coerced to a default, so a
/// mis-typed framing parameter surfaces a clear error instead of quietly opening
/// the port at the wrong framing (#2351).
#[derive(Deserialize)]
#[serde(untagged)]
enum NumOrStr {
    Num(u64),
    Str(String),
}

impl NumOrStr {
    /// Resolve to a `u64`, parsing the string form and rejecting a non-numeric
    /// value. Shared core of [`de_u32_num_or_str`] and [`de_u8_num_or_str`].
    fn into_u64<E: serde::de::Error>(self) -> Result<u64, E> {
        match self {
            NumOrStr::Num(n) => Ok(n),
            NumOrStr::Str(s) => s
                .trim()
                .parse::<u64>()
                .map_err(|_| E::custom(format!("expected a number, got string {s:?}"))),
        }
    }
}

/// Deserialize a JSON `null` as `T::default()`.
///
/// `#[serde(default)]` only covers a *missing* key; the settings form writes
/// `null` for a field it hides (e.g. FTP `username` while "anonymous login" is
/// ticked), which a plain `String` field rejects ("invalid type: null"). Pair
/// with `#[serde(default)]` so both shapes fall back to the default (#4017).
fn de_null_as_default<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Default + Deserialize<'de>,
{
    Ok(Option::<T>::deserialize(deserializer)?.unwrap_or_default())
}

/// Deserialize a [`u32`] from a JSON number or a numeric string (see [`NumOrStr`]).
fn de_u32_num_or_str<'de, D>(deserializer: D) -> Result<u32, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = NumOrStr::deserialize(deserializer)?.into_u64::<D::Error>()?;
    u32::try_from(value).map_err(|_| {
        <D::Error as serde::de::Error>::custom(format!("value {value} out of range for u32"))
    })
}

/// Deserialize a [`u8`] from a JSON number or a numeric string (see [`NumOrStr`]).
fn de_u8_num_or_str<'de, D>(deserializer: D) -> Result<u8, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = NumOrStr::deserialize(deserializer)?.into_u64::<D::Error>()?;
    u8::try_from(value).map_err(|_| {
        <D::Error as serde::de::Error>::custom(format!("value {value} out of range for u8"))
    })
}

// --- Default value functions ---

fn default_cols() -> u16 {
    80
}

fn default_rows() -> u16 {
    24
}

fn default_baud_rate() -> u32 {
    115200
}

fn default_data_bits() -> u8 {
    8
}

fn default_stop_bits() -> u8 {
    1
}

fn default_parity() -> String {
    "none".to_string()
}

fn default_flow_control() -> String {
    "none".to_string()
}

fn default_remove_on_exit() -> bool {
    true
}

/// Whether X11 forwarding is untrusted unless a connection says otherwise
/// (#5585). Trusted (`ssh -Y`) is today's behaviour; the default is a
/// maintainer decision, so flipping it is this one line. The config parser,
/// the serde default and the SSH settings schema (and so the editor) all read
/// it.
pub const DEFAULT_X11_UNTRUSTED: bool = false;

/// Minutes untrusted X11 forwarding accepts new X11 connections when a
/// connection does not set `x11UntrustedTimeoutMins` (#5600): OpenSSH's
/// default `ForwardX11Timeout` of 20 minutes.
pub const DEFAULT_X11_UNTRUSTED_TIMEOUT_MINS: u32 = 20;

/// The longest untrusted X11 timeout a connection can set, in minutes (one
/// day). `0` (no limit) is allowed as well.
pub const MAX_X11_UNTRUSTED_TIMEOUT_MINS: u32 = 24 * 60;

fn default_x11_untrusted() -> bool {
    DEFAULT_X11_UNTRUSTED
}

fn default_ssh_port() -> u16 {
    22
}

/// `skip_serializing_if` predicate for `bool` fields that default to `false`
/// (e.g. `SshConfig::forward_agent`), so an unset flag is omitted from the JSON.
fn is_false(v: &bool) -> bool {
    !*v
}

fn default_telnet_port() -> u16 {
    23
}

fn default_ftp_port() -> u16 {
    21
}

fn default_ftp_connect_timeout_secs() -> u64 {
    DEFAULT_FTP_CONNECT_TIMEOUT_SECS
}

fn default_ftp_keep_alive_secs() -> u64 {
    DEFAULT_FTP_KEEP_ALIVE_SECS
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_temp_dir_uses_the_published_portable_dir() {
        let published = PathBuf::from("/usb/termiHub/data/tmp");
        let resolved = app_temp_dir_with(Some(&published), || PathBuf::from("/os-temp"));
        assert_eq!(resolved, published);
    }

    #[test]
    fn app_temp_dir_falls_back_to_the_os_temp_dir() {
        let resolved = app_temp_dir_with(None, || PathBuf::from("/os-temp"));
        assert_eq!(resolved, PathBuf::from("/os-temp"));
    }

    // --- terminal_size_from_settings tests (#4102) ---

    #[test]
    fn terminal_size_reads_numeric_cols_rows() {
        let s = serde_json::json!({"cols": 117, "rows": 36});
        assert_eq!(terminal_size_from_settings(&s), (117, 36));
    }

    #[test]
    fn terminal_size_accepts_numeric_strings() {
        let s = serde_json::json!({"cols": "132", "rows": " 43 "});
        assert_eq!(terminal_size_from_settings(&s), (132, 43));
    }

    #[test]
    fn terminal_size_defaults_when_absent() {
        assert_eq!(
            terminal_size_from_settings(&serde_json::json!({})),
            (80, 24)
        );
        assert_eq!(
            terminal_size_from_settings(&serde_json::Value::Null),
            (80, 24)
        );
    }

    #[test]
    fn terminal_size_defaults_invalid_values_per_dimension() {
        for (cols, rows) in [
            (serde_json::json!(0), serde_json::json!(0)),
            (serde_json::json!(-5), serde_json::json!(-1)),
            (serde_json::json!(70000), serde_json::json!(1u64 << 40)),
            (serde_json::json!("wide"), serde_json::json!(null)),
            (serde_json::json!(12.5), serde_json::json!(true)),
        ] {
            let s = serde_json::json!({"cols": cols, "rows": rows});
            assert_eq!(terminal_size_from_settings(&s), (80, 24), "settings: {s}");
        }
        // One valid, one invalid: only the invalid one falls back.
        let s = serde_json::json!({"cols": 200, "rows": 0});
        assert_eq!(terminal_size_from_settings(&s), (200, 24));
    }

    // --- home_directory / expand_tilde_only tests ---

    #[test]
    fn home_directory_returns_some() {
        assert!(
            home_directory().is_some(),
            "expected a home directory to be resolved"
        );
    }

    #[cfg(windows)]
    #[test]
    fn home_directory_reads_user_profile_on_windows() {
        // Inject USERPROFILE instead of mutating the process-global value, which
        // concurrently running tests read to resolve their home dir (#3419).
        let env = |name: &str| (name == "USERPROFILE").then(|| r"C:\Users\testuser".to_string());
        assert_eq!(
            home_directory_from(&env),
            Some(std::path::PathBuf::from(r"C:\Users\testuser"))
        );
    }

    #[cfg(windows)]
    #[test]
    fn expand_value_default_ssh_key_resolves_under_user_profile() {
        // The SSH backend's default key path "~/.ssh/id_rsa" must resolve under
        // the Windows user profile rather than being left untouched, so a
        // Windows-hosted agent finds the user's keys.
        // Inject USERPROFILE rather than mutating the process-global value (#3419).
        let env = |name: &str| (name == "USERPROFILE").then(|| r"C:\Users\testuser".to_string());
        let expanded = expand_config_value_with("~/.ssh/id_rsa", &env);
        assert!(!expanded.starts_with('~'), "got: {expanded}");
        assert!(
            expanded.contains(r"C:\Users\testuser") || expanded.contains("C:/Users/testuser"),
            "expected a USERPROFILE-rooted path, got: {expanded}"
        );
        assert!(
            expanded.ends_with(".ssh/id_rsa") || expanded.ends_with(r".ssh\id_rsa"),
            "got: {expanded}"
        );
    }

    // --- {PORTABLE_DIR} placeholder (#4571) ---

    /// The portable base directory every test that needs the process-wide
    /// value publishes. The slot is write-once, so all such tests must agree.
    fn test_portable_base_dir() -> &'static Path {
        let base = if cfg!(windows) {
            Path::new(r"E:\termiHub")
        } else {
            Path::new("/media/usb/termiHub")
        };
        set_portable_base_dir(base.to_path_buf());
        portable_base_dir().expect("portable base dir was just published")
    }

    #[test]
    fn portable_placeholder_replaced_in_portable_mode() {
        let base = Path::new("/usb/termiHub");
        assert_eq!(
            resolve_portable_placeholder_with("{PORTABLE_DIR}/data/keys/id_rsa", Some(base)),
            "/usb/termiHub/data/keys/id_rsa"
        );
    }

    #[test]
    fn portable_placeholder_without_placeholder_unchanged() {
        let base = Path::new("/usb/termiHub");
        assert_eq!(
            resolve_portable_placeholder_with("/home/user/.ssh/id_rsa", Some(base)),
            "/home/user/.ssh/id_rsa"
        );
    }

    #[test]
    fn portable_placeholder_unchanged_in_installed_mode() {
        assert_eq!(
            resolve_portable_placeholder_with("{PORTABLE_DIR}/data/keys/id_rsa", None),
            "{PORTABLE_DIR}/data/keys/id_rsa"
        );
    }

    #[test]
    fn portable_placeholder_windows_separators() {
        let base = Path::new(r"E:\termiHub");
        assert_eq!(
            resolve_portable_placeholder_with(r"{PORTABLE_DIR}\data\keys\id_rsa", Some(base)),
            r"E:\termiHub\data\keys\id_rsa"
        );
    }

    #[test]
    fn portable_placeholder_root_base_dir_has_no_doubled_separator() {
        assert_eq!(
            resolve_portable_placeholder_with(r"{PORTABLE_DIR}\data\id", Some(Path::new(r"E:\"))),
            r"E:\data\id"
        );
        assert_eq!(
            resolve_portable_placeholder_with("{PORTABLE_DIR}/data/id", Some(Path::new("/"))),
            "/data/id"
        );
    }

    #[test]
    fn expand_config_value_resolves_portable_placeholder() {
        let base = test_portable_base_dir().to_string_lossy().into_owned();
        assert_eq!(
            expand_config_value("{PORTABLE_DIR}/data/keys/id_rsa"),
            format!("{base}/data/keys/id_rsa")
        );
    }

    #[test]
    fn expand_tilde_only_resolves_portable_placeholder() {
        let base = test_portable_base_dir().to_string_lossy().into_owned();
        assert_eq!(
            expand_tilde_only("{PORTABLE_DIR}/data/files"),
            format!("{base}/data/files")
        );
    }

    #[test]
    fn ssh_key_path_receives_resolved_portable_path() {
        let base = test_portable_base_dir().to_string_lossy().into_owned();
        let config = SshConfig {
            host: "example.com".into(),
            username: "user".into(),
            auth_method: "key".into(),
            // Quoted, as users often paste it; expansion strips the quotes.
            key_path: Some("\"{PORTABLE_DIR}/data/keys/id_rsa\"".into()),
            proxy_jump: vec![JumpHostConfig {
                host: "jump".into(),
                auth_method: "key".into(),
                key_path: Some(r"{PORTABLE_DIR}\data\keys\jump_key".into()),
                ..JumpHostConfig::default()
            }],
            ..SshConfig::default()
        }
        .expand();
        assert_eq!(
            config.key_path.as_deref(),
            Some(format!("{base}/data/keys/id_rsa").as_str())
        );
        assert_eq!(
            config.proxy_jump[0].key_path.as_deref(),
            Some(format!(r"{base}\data\keys\jump_key").as_str())
        );
    }

    #[test]
    fn expand_tilde_only_tilde_alone() {
        let result = expand_tilde_only("~");
        assert!(!result.starts_with('~'), "got: {result}");
        assert!(!result.is_empty());
    }

    #[test]
    fn expand_tilde_only_tilde_slash() {
        let result = expand_tilde_only("~/work");
        assert!(
            result.ends_with("/work") || result.ends_with(r"\work"),
            "got: {result}"
        );
        assert!(!result.starts_with('~'));
    }

    #[test]
    fn expand_tilde_only_tilde_user_unchanged() {
        assert_eq!(expand_tilde_only("~user/foo"), "~user/foo");
    }

    #[test]
    fn expand_tilde_only_absolute_path_unchanged() {
        assert_eq!(expand_tilde_only("/usr/local"), "/usr/local");
    }

    #[test]
    fn expand_tilde_only_does_not_expand_env_vars() {
        // ${HOME} should be returned literally — this helper is for raw paths.
        assert_eq!(expand_tilde_only("${HOME}/foo"), "${HOME}/foo");
    }

    // --- expand_config_value tests ---

    #[test]
    fn expand_value_known_variable() {
        temp_env::with_var("TERMIHUB_TEST_VAR", Some("hello"), || {
            assert_eq!(expand_config_value("${TERMIHUB_TEST_VAR}"), "hello");
        });
    }

    #[test]
    fn expand_value_unknown_variable_becomes_empty() {
        temp_env::with_var_unset("TERMIHUB_NONEXISTENT_VAR_XYZ", || {
            assert_eq!(expand_config_value("${TERMIHUB_NONEXISTENT_VAR_XYZ}"), "");
        });
    }

    #[test]
    fn expand_value_multiple_placeholders() {
        temp_env::with_vars(
            [
                ("TERMIHUB_TEST_A", Some("foo")),
                ("TERMIHUB_TEST_B", Some("bar")),
            ],
            || {
                assert_eq!(
                    expand_config_value("${TERMIHUB_TEST_A}@${TERMIHUB_TEST_B}"),
                    "foo@bar"
                );
            },
        );
    }

    #[test]
    fn expand_value_no_placeholders() {
        assert_eq!(expand_config_value("plain text"), "plain text");
    }

    #[test]
    fn expand_value_mixed_env_content() {
        temp_env::with_var("TERMIHUB_TEST_USER", Some("alice"), || {
            assert_eq!(
                expand_config_value("ssh ${TERMIHUB_TEST_USER}@host"),
                "ssh alice@host"
            );
        });
    }

    #[test]
    fn expand_value_tilde_alone() {
        let result = expand_config_value("~");
        assert!(
            !result.starts_with('~'),
            "expected ~ to expand, got: {result}"
        );
        assert!(!result.is_empty());
    }

    #[test]
    fn expand_value_tilde_slash() {
        let result = expand_config_value("~/work");
        assert!(
            result.ends_with("/work") || result.ends_with(r"\work"),
            "expected path ending in /work, got: {result}"
        );
        assert!(!result.starts_with('~'));
    }

    #[test]
    fn expand_value_tilde_user_not_expanded() {
        assert_eq!(expand_config_value("~user/foo"), "~user/foo");
    }

    #[test]
    fn expand_value_absolute_path_unchanged() {
        assert_eq!(expand_config_value("/usr/local"), "/usr/local");
    }

    #[test]
    fn expand_value_env_and_tilde_combined() {
        temp_env::with_var("TERMIHUB_TEST_DIR", Some("projects"), || {
            let result = expand_config_value("~/${TERMIHUB_TEST_DIR}/app");
            assert!(!result.starts_with('~'), "tilde should be expanded");
            assert!(
                result.ends_with("/projects/app") || result.ends_with(r"\projects/app"),
                "expected path ending in /projects/app, got: {result}"
            );
        });
    }

    // --- Default value tests ---

    #[test]
    fn pty_size_default() {
        let size = PtySize::default();
        assert_eq!(size.cols, 80);
        assert_eq!(size.rows, 24);
    }

    #[test]
    fn shell_config_default() {
        let cfg = ShellConfig::default();
        assert!(cfg.shell.is_none());
        assert!(cfg.initial_command.is_none());
        assert!(cfg.starting_directory.is_none());
        assert_eq!(cfg.cols, 80);
        assert_eq!(cfg.rows, 24);
        assert!(cfg.env.is_empty());
    }

    #[test]
    fn serial_config_default() {
        let cfg = SerialConfig::default();
        assert!(cfg.port.is_empty());
        assert_eq!(cfg.baud_rate, 115200);
        assert_eq!(cfg.data_bits, 8);
        assert_eq!(cfg.stop_bits, 1);
        assert_eq!(cfg.parity, "none");
        assert_eq!(cfg.flow_control, "none");
    }

    #[test]
    fn telnet_config_default() {
        let cfg = TelnetConfig::default();
        assert!(cfg.host.is_empty());
        assert_eq!(cfg.port, 23);
    }

    #[test]
    fn docker_config_default() {
        let cfg = DockerConfig::default();
        assert_eq!(cfg.runtime, ContainerRuntime::Auto);
        assert!(cfg.image.is_empty());
        assert!(cfg.shell.is_none());
        assert_eq!(cfg.cols, 80);
        assert_eq!(cfg.rows, 24);
        assert!(cfg.env_vars.is_empty());
        assert!(cfg.volumes.is_empty());
        assert!(cfg.working_directory.is_none());
        assert!(cfg.remove_on_exit);
        assert!(cfg.env.is_empty());
        // Back-compat: default mode creates a fresh container.
        assert_eq!(cfg.container_mode, ContainerMode::New);
        assert!(cfg.existing_container.is_none());
    }

    #[test]
    fn container_mode_default_is_new() {
        assert_eq!(ContainerMode::default(), ContainerMode::New);
    }

    #[test]
    fn container_mode_serde_roundtrip() {
        for (mode, expected_json) in [
            (ContainerMode::New, "\"new\""),
            (ContainerMode::Existing, "\"existing\""),
        ] {
            let json = serde_json::to_string(&mode).unwrap();
            assert_eq!(json, expected_json);
            let back: ContainerMode = serde_json::from_str(&json).unwrap();
            assert_eq!(back, mode);
        }
    }

    #[test]
    fn docker_config_omits_container_mode_defaults_to_new() {
        // A stored config without either field must deserialize as the
        // new-container mode.
        let json = r#"{"image":"alpine"}"#;
        let cfg: DockerConfig = serde_json::from_str(json).unwrap();
        assert_eq!(cfg.container_mode, ContainerMode::New);
        assert!(cfg.existing_container.is_none());
    }

    #[test]
    fn docker_config_existing_mode_roundtrip() {
        let cfg = DockerConfig {
            container_mode: ContainerMode::Existing,
            existing_container: Some("my-running-app".into()),
            image: String::new(),
            ..DockerConfig::default()
        };
        let json = serde_json::to_string(&cfg).unwrap();
        let back: DockerConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(back.container_mode, ContainerMode::Existing);
        assert_eq!(back.existing_container.as_deref(), Some("my-running-app"));
    }

    #[test]
    fn container_mode_compose_serializes_lowercase() {
        assert_eq!(
            serde_json::to_string(&ContainerMode::Compose).unwrap(),
            "\"compose\""
        );
        let back: ContainerMode = serde_json::from_str("\"compose\"").unwrap();
        assert_eq!(back, ContainerMode::Compose);
    }

    #[test]
    fn docker_config_compose_service_roundtrip() {
        let cfg = DockerConfig {
            container_mode: ContainerMode::Compose,
            compose_service: Some("shop/web".into()),
            ..DockerConfig::default()
        };
        let json = serde_json::to_value(&cfg).unwrap();
        assert_eq!(json["containerMode"], "compose");
        assert_eq!(json["composeService"], "shop/web");
        let back: DockerConfig = serde_json::from_value(json).unwrap();
        assert_eq!(back.container_mode, ContainerMode::Compose);
        assert_eq!(back.compose_service.as_deref(), Some("shop/web"));
    }

    #[test]
    fn docker_config_without_compose_service_is_unchanged() {
        // A config saved before #3784 has no `composeService`: it parses to
        // `None`, and a config without it serializes without the key.
        let cfg: DockerConfig =
            serde_json::from_str(r#"{"image":"alpine","containerMode":"existing"}"#).unwrap();
        assert!(cfg.compose_service.is_none());
        let json = serde_json::to_value(&cfg).unwrap();
        assert!(json.get("composeService").is_none());
    }

    #[test]
    fn container_runtime_default_is_auto() {
        let rt = ContainerRuntime::default();
        assert_eq!(rt, ContainerRuntime::Auto);
    }

    #[test]
    fn container_runtime_serde_roundtrip() {
        for (rt, expected_json) in [
            (ContainerRuntime::Auto, "\"auto\""),
            (ContainerRuntime::Docker, "\"docker\""),
            (ContainerRuntime::Podman, "\"podman\""),
        ] {
            let json = serde_json::to_string(&rt).unwrap();
            assert_eq!(json, expected_json);
            let back: ContainerRuntime = serde_json::from_str(&json).unwrap();
            assert_eq!(back, rt);
        }
    }

    #[test]
    fn docker_config_missing_runtime_defaults_to_auto() {
        let json = r#"{"image": "nginx"}"#;
        let cfg: DockerConfig = serde_json::from_str(json).unwrap();
        assert_eq!(cfg.runtime, ContainerRuntime::Auto);
    }

    #[test]
    fn wsl_config_default() {
        let cfg = WslConfig::default();
        assert!(cfg.distribution.is_empty());
        assert!(cfg.starting_directory.is_none());
        assert!(cfg.initial_command.is_none());
        assert_eq!(cfg.cols, 80);
        assert_eq!(cfg.rows, 24);
        assert!(cfg.env.is_empty());
    }

    #[test]
    fn ssh_config_default() {
        let cfg = SshConfig::default();
        assert!(cfg.host.is_empty());
        assert_eq!(cfg.port, 22);
        assert!(cfg.username.is_empty());
        assert!(cfg.auth_method.is_empty());
        assert!(cfg.password.is_none());
        assert!(cfg.key_path.is_none());
        assert!(cfg.shell.is_none());
        assert_eq!(cfg.cols, 80);
        assert_eq!(cfg.rows, 24);
        assert!(cfg.env.is_empty());
        assert!(!cfg.enable_x11_forwarding);
        assert_eq!(cfg.x11_untrusted, DEFAULT_X11_UNTRUSTED);
        assert!(cfg.x11_untrusted_timeout_mins.is_none());
        assert!(!cfg.x11_fallback_forwarding);
        assert!(cfg.enable_monitoring.is_none());
        assert!(cfg.enable_file_browser.is_none());
        assert!(cfg.save_password.is_none());
    }

    // --- Serde round-trip tests ---

    #[test]
    fn pty_size_roundtrip() {
        let size = PtySize {
            cols: 120,
            rows: 40,
        };
        let json = serde_json::to_string(&size).unwrap();
        let back: PtySize = serde_json::from_str(&json).unwrap();
        assert_eq!(back.cols, 120);
        assert_eq!(back.rows, 40);
    }

    #[test]
    fn env_var_roundtrip() {
        let var = EnvVar {
            key: "TERM".into(),
            value: "xterm-256color".into(),
        };
        let json = serde_json::to_string(&var).unwrap();
        let back: EnvVar = serde_json::from_str(&json).unwrap();
        assert_eq!(back.key, "TERM");
        assert_eq!(back.value, "xterm-256color");
    }

    #[test]
    fn volume_mount_roundtrip() {
        let vol = VolumeMount {
            host_path: "/host/data".into(),
            container_path: "/data".into(),
            read_only: true,
        };
        let json = serde_json::to_string(&vol).unwrap();
        let back: VolumeMount = serde_json::from_str(&json).unwrap();
        assert_eq!(back.host_path, "/host/data");
        assert_eq!(back.container_path, "/data");
        assert!(back.read_only);
    }

    #[test]
    fn shell_config_roundtrip() {
        let cfg = ShellConfig {
            shell: Some("/bin/zsh".into()),
            initial_command: Some("ls".into()),
            starting_directory: Some("/home/user".into()),
            cols: 100,
            rows: 30,
            env: HashMap::from([("FOO".into(), "bar".into())]),
        };
        let json = serde_json::to_string(&cfg).unwrap();
        let back: ShellConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(back.shell.as_deref(), Some("/bin/zsh"));
        assert_eq!(back.initial_command.as_deref(), Some("ls"));
        assert_eq!(back.starting_directory.as_deref(), Some("/home/user"));
        assert_eq!(back.cols, 100);
        assert_eq!(back.rows, 30);
        assert_eq!(back.env.get("FOO").unwrap(), "bar");
    }

    #[test]
    fn shell_config_expand_expands_env_values() {
        temp_env::with_var("TERMIHUB_TEST_ENV_HOME", Some("/opt/home"), || {
            let cfg = ShellConfig {
                env: HashMap::from([
                    ("PATH_LIKE".into(), "${TERMIHUB_TEST_ENV_HOME}/bin".into()),
                    ("LITERAL".into(), "plain".into()),
                ]),
                ..ShellConfig::default()
            }
            .expand();
            assert_eq!(cfg.env.get("PATH_LIKE").unwrap(), "/opt/home/bin");
            assert_eq!(cfg.env.get("LITERAL").unwrap(), "plain");
        });
    }

    #[test]
    fn serial_config_roundtrip() {
        let cfg = SerialConfig {
            port: "/dev/ttyUSB0".into(),
            baud_rate: 9600,
            data_bits: 7,
            stop_bits: 2,
            parity: "even".into(),
            flow_control: "hardware".into(),
        };
        let json = serde_json::to_string(&cfg).unwrap();
        let back: SerialConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(back.port, "/dev/ttyUSB0");
        assert_eq!(back.baud_rate, 9600);
        assert_eq!(back.data_bits, 7);
        assert_eq!(back.stop_bits, 2);
        assert_eq!(back.parity, "even");
        assert_eq!(back.flow_control, "hardware");
    }

    #[test]
    fn telnet_config_roundtrip() {
        let cfg = TelnetConfig {
            host: "example.com".into(),
            port: 2323,
            connect_timeout_secs: Some(20),
        };
        let json = serde_json::to_string(&cfg).unwrap();
        let back: TelnetConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(back.host, "example.com");
        assert_eq!(back.port, 2323);
        assert_eq!(back.connect_timeout_secs, Some(20));
    }

    // --- Unified connect-timeout across backends ---

    #[test]
    fn telnet_connect_timeout_defaults_when_unset() {
        let cfg = TelnetConfig::default();
        assert_eq!(cfg.connect_timeout_secs, None);
        assert_eq!(
            cfg.connect_timeout(),
            Duration::from_secs(DEFAULT_TELNET_CONNECT_TIMEOUT_SECS)
        );
    }

    #[test]
    fn telnet_connect_timeout_honors_override() {
        let cfg = TelnetConfig {
            connect_timeout_secs: Some(3),
            ..TelnetConfig::default()
        };
        assert_eq!(cfg.connect_timeout(), Duration::from_secs(3));
    }

    #[test]
    fn telnet_config_absent_connect_timeout_still_loads() {
        // A telnet connection saved before the field existed must still load and
        // behave exactly as before (the historical 10s budget).
        let json = r#"{ "host": "bbs.example.com", "port": 23 }"#;
        let cfg: TelnetConfig = serde_json::from_str(json).unwrap();
        assert_eq!(cfg.connect_timeout_secs, None);
        assert_eq!(
            cfg.connect_timeout(),
            Duration::from_secs(DEFAULT_TELNET_CONNECT_TIMEOUT_SECS)
        );
    }

    #[test]
    fn telnet_connect_timeout_camel_case_roundtrip() {
        let cfg = TelnetConfig {
            host: "h".into(),
            port: 23,
            connect_timeout_secs: Some(15),
        };
        let json = serde_json::to_string(&cfg).unwrap();
        assert!(json.contains("\"connectTimeoutSecs\":15"), "json: {json}");
        let back: TelnetConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(back.connect_timeout_secs, Some(15));
        // Unset is omitted so existing saved connections stay byte-stable.
        let default_json = serde_json::to_string(&TelnetConfig::default()).unwrap();
        assert!(
            !default_json.contains("connectTimeoutSecs"),
            "{default_json}"
        );
    }

    #[test]
    fn docker_config_roundtrip() {
        let cfg = DockerConfig {
            runtime: ContainerRuntime::Podman,
            container_mode: ContainerMode::New,
            existing_container: None,
            compose_service: None,
            image: "ubuntu:22.04".into(),
            shell: Some("/bin/bash".into()),
            user: Some("1000:1000".into()),
            cols: 80,
            rows: 24,
            env_vars: vec![EnvVar {
                key: "MY_VAR".into(),
                value: "my_val".into(),
            }],
            volumes: vec![VolumeMount {
                host_path: "/tmp".into(),
                container_path: "/mnt".into(),
                read_only: false,
            }],
            working_directory: Some("/app".into()),
            remove_on_exit: false,
            env: HashMap::from([("LANG".into(), "en_US.UTF-8".into())]),
        };
        let json = serde_json::to_string(&cfg).unwrap();
        let back: DockerConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(back.runtime, ContainerRuntime::Podman);
        assert_eq!(back.image, "ubuntu:22.04");
        assert_eq!(back.shell.as_deref(), Some("/bin/bash"));
        assert_eq!(back.user.as_deref(), Some("1000:1000"));
        assert_eq!(back.env_vars.len(), 1);
        assert_eq!(back.volumes.len(), 1);
        assert!(!back.remove_on_exit);
        assert_eq!(back.env.get("LANG").unwrap(), "en_US.UTF-8");
    }

    #[test]
    fn wsl_config_roundtrip() {
        let cfg = WslConfig {
            distribution: "Ubuntu".into(),
            user: Some("root".into()),
            starting_directory: Some("/home/user".into()),
            initial_command: Some("ls".into()),
            cols: 100,
            rows: 30,
            env: HashMap::from([("MY_VAR".into(), "hello".into())]),
        };
        let json = serde_json::to_string(&cfg).unwrap();
        let back: WslConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(back.distribution, "Ubuntu");
        assert_eq!(back.user.as_deref(), Some("root"));
        assert_eq!(back.starting_directory.as_deref(), Some("/home/user"));
        assert_eq!(back.initial_command.as_deref(), Some("ls"));
        assert_eq!(back.cols, 100);
        assert_eq!(back.rows, 30);
        assert_eq!(back.env.get("MY_VAR").unwrap(), "hello");
    }

    #[test]
    fn ssh_config_roundtrip() {
        let cfg = SshConfig {
            host: "example.com".into(),
            port: 2222,
            username: "admin".into(),
            auth_method: "key".into(),
            password: None,
            key_path: Some("/home/admin/.ssh/id_ed25519".into()),
            shell: Some("/bin/bash".into()),
            cols: 132,
            rows: 43,
            env: HashMap::new(),
            enable_x11_forwarding: true,
            x11_untrusted: true,
            x11_untrusted_timeout_mins: Some(90),
            x11_fallback_forwarding: true,
            enable_monitoring: Some(true),
            enable_file_browser: Some(false),
            save_password: None,
            connect_timeout_secs: Some(15),
            keepalive_interval_secs: Some(45),
            keepalive_max_count: Some(6),
            proxy_jump: Vec::new(),
            forward_agent: true,
            proxy: Some(SshProxyConfig {
                proxy_type: SshProxyType::Socks5,
                host: "proxy.example.com".into(),
                port: 1080,
                username: Some("alice".into()),
                password: None,
            }),
            remote_command: Some("exec sh".into()),
        };
        let json = serde_json::to_string(&cfg).unwrap();
        assert!(
            json.contains(r#""proxy":{"type":"socks5","host":"proxy.example.com""#),
            "got: {json}"
        );
        let back: SshConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(back.proxy, cfg.proxy);
        assert_eq!(back.remote_command.as_deref(), Some("exec sh"));
        assert_eq!(back.host, "example.com");
        assert_eq!(back.port, 2222);
        assert_eq!(back.username, "admin");
        assert_eq!(back.auth_method, "key");
        assert!(back.password.is_none());
        assert_eq!(
            back.key_path.as_deref(),
            Some("/home/admin/.ssh/id_ed25519")
        );
        assert!(back.enable_x11_forwarding);
        assert!(back.x11_untrusted);
        assert_eq!(back.x11_untrusted_timeout_mins, Some(90));
        assert!(back.x11_fallback_forwarding);
        assert_eq!(back.enable_monitoring, Some(true));
        assert_eq!(back.enable_file_browser, Some(false));
        assert!(back.save_password.is_none());
        assert_eq!(back.connect_timeout_secs, Some(15));
        assert_eq!(back.keepalive_interval_secs, Some(45));
        assert_eq!(back.keepalive_max_count, Some(6));
        assert!(back.forward_agent);
    }

    // --- configurable keepalive tests ---

    #[test]
    fn ssh_config_keepalive_roundtrip() {
        let cfg = SshConfig {
            keepalive_interval_secs: Some(10),
            keepalive_max_count: Some(2),
            ..SshConfig::default()
        };
        let json = serde_json::to_string(&cfg).unwrap();
        assert!(json.contains("\"keepaliveIntervalSecs\":10"), "got: {json}");
        assert!(json.contains("\"keepaliveMaxCount\":2"), "got: {json}");
        let back: SshConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(back.keepalive_interval_secs, Some(10));
        assert_eq!(back.keepalive_max_count, Some(2));
        assert_eq!(back.keepalive_interval(), Duration::from_secs(10));
        assert_eq!(back.keepalive_max_count(), 2);
    }

    #[test]
    fn ssh_config_keepalive_defaults_omitted_and_fall_back() {
        // Unset keepalive fields are never written, keeping saved JSON byte-stable.
        let json = serde_json::to_string(&SshConfig::default()).unwrap();
        assert!(!json.contains("keepaliveIntervalSecs"), "got: {json}");
        assert!(!json.contains("keepaliveMaxCount"), "got: {json}");
        // And a connection with them unset uses the historical 30 s / 3.
        let cfg = SshConfig::default();
        assert_eq!(cfg.keepalive_interval_secs, None);
        assert_eq!(cfg.keepalive_max_count, None);
        assert_eq!(cfg.keepalive_interval(), Duration::from_secs(30));
        assert_eq!(cfg.keepalive_max_count(), 3);
        // The fallbacks match the documented default constants.
        assert_eq!(DEFAULT_SSH_KEEPALIVE_INTERVAL_SECS, 30);
        assert_eq!(DEFAULT_SSH_KEEPALIVE_MAX_COUNT, 3);
    }

    #[test]
    fn ssh_config_keepalive_absent_deserializes_to_none() {
        // A saved connection from before these fields existed must still load.
        let json = r#"{ "host": "h", "username": "u", "authMethod": "agent" }"#;
        let cfg: SshConfig = serde_json::from_str(json).unwrap();
        assert_eq!(cfg.keepalive_interval_secs, None);
        assert_eq!(cfg.keepalive_max_count, None);
    }

    // --- agent forwarding (ForwardAgent) tests (#1699) ---

    #[test]
    fn ssh_config_forward_agent_roundtrip() {
        let cfg = SshConfig {
            forward_agent: true,
            ..SshConfig::default()
        };
        let json = serde_json::to_string(&cfg).unwrap();
        // Serializes camelCase and true.
        assert!(json.contains("\"forwardAgent\":true"), "got: {json}");
        let back: SshConfig = serde_json::from_str(&json).unwrap();
        assert!(back.forward_agent);
    }

    #[test]
    fn ssh_config_forward_agent_defaults_false_and_is_omitted() {
        // Default (false) is never written, keeping existing saved JSON byte-stable.
        let json = serde_json::to_string(&SshConfig::default()).unwrap();
        assert!(!json.contains("forwardAgent"), "got: {json}");
    }

    #[test]
    fn ssh_config_forward_agent_absent_deserializes_false() {
        // A saved connection from before this field existed must still load, and
        // behave exactly as before (no forwarding).
        let json = r#"{ "host": "h", "username": "u", "authMethod": "agent" }"#;
        let cfg: SshConfig = serde_json::from_str(json).unwrap();
        assert!(!cfg.forward_agent);
    }

    // --- jump host (ProxyJump) tests ---

    #[test]
    fn ssh_config_proxy_jump_roundtrip() {
        let cfg = SshConfig {
            host: "target.internal".into(),
            username: "deploy".into(),
            auth_method: "key".into(),
            proxy_jump: vec![JumpHostConfig {
                host: "bastion.example.com".into(),
                port: 2222,
                username: "admin".into(),
                auth_method: "key".into(),
                key_path: Some("~/.ssh/bastion".into()),
                ..Default::default()
            }],
            ..SshConfig::default()
        };
        let json = serde_json::to_string(&cfg).unwrap();
        // Field serializes camelCase.
        assert!(json.contains("\"proxyJump\""));
        let back: SshConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(back.proxy_jump.len(), 1);
        assert_eq!(back.proxy_jump[0].host, "bastion.example.com");
        assert_eq!(back.proxy_jump[0].port, 2222);
        assert_eq!(back.proxy_jump[0].username, "admin");
        assert_eq!(
            back.proxy_jump[0].key_path.as_deref(),
            Some("~/.ssh/bastion")
        );
    }

    #[test]
    fn ssh_config_empty_proxy_jump_is_omitted() {
        let json = serde_json::to_string(&SshConfig::default()).unwrap();
        assert!(!json.contains("proxyJump"));
    }

    #[test]
    fn ssh_config_proxy_jump_defaults_when_absent() {
        let json = r#"{ "host": "h", "username": "u", "authMethod": "password" }"#;
        let cfg: SshConfig = serde_json::from_str(json).unwrap();
        assert!(cfg.proxy_jump.is_empty());
    }

    #[test]
    fn ssh_config_accepts_legacy_jump_hosts_alias() {
        // The earlier draft used `jumpHosts`; it must still deserialize.
        let json = r#"{
            "host": "h", "username": "u", "authMethod": "key",
            "jumpHosts": [
                { "host": "bastion", "port": 22, "username": "admin", "authMethod": "agent" }
            ]
        }"#;
        let cfg: SshConfig = serde_json::from_str(json).unwrap();
        assert_eq!(cfg.proxy_jump.len(), 1);
        assert_eq!(cfg.proxy_jump[0].host, "bastion");
    }

    #[test]
    fn jump_host_config_port_defaults_to_22() {
        let json = r#"{ "host": "bastion", "username": "admin", "authMethod": "key" }"#;
        let hop: JumpHostConfig = serde_json::from_str(json).unwrap();
        assert_eq!(hop.port, 22);
    }

    #[test]
    fn jump_host_config_to_ssh_config_copies_connection_fields() {
        let hop = JumpHostConfig {
            host: "bastion".into(),
            port: 2200,
            username: "admin".into(),
            auth_method: "password".into(),
            password: Some("secret".into()),
            key_path: None,
            connection_id: Some("saved-id".into()),
            connect_timeout_secs: None,
        };
        let cfg = hop.to_ssh_config();
        assert_eq!(cfg.host, "bastion");
        assert_eq!(cfg.port, 2200);
        assert_eq!(cfg.username, "admin");
        assert_eq!(cfg.auth_method, "password");
        assert_eq!(cfg.password.as_deref(), Some("secret"));
    }

    #[test]
    fn jump_host_connect_timeout_defaults_when_unset() {
        // A hop with no per-hop override falls back to the default budget, so a
        // chain authored before #951 keeps its current behavior.
        let hop = JumpHostConfig {
            host: "bastion".into(),
            username: "admin".into(),
            auth_method: "agent".into(),
            ..JumpHostConfig::default()
        };
        assert_eq!(hop.connect_timeout_secs, None);
        assert_eq!(
            hop.to_ssh_config().connect_timeout(),
            Duration::from_secs(DEFAULT_SSH_CONNECT_TIMEOUT_SECS)
        );
    }

    #[test]
    fn jump_host_connect_timeout_honors_per_hop_override() {
        // A slow bastion gets a longer budget than the default; the per-hop value
        // must survive the trip through `to_ssh_config` so `connect_gateway_chain`
        // bounds the hop by it (#951).
        let hop = JumpHostConfig {
            host: "slow-bastion".into(),
            username: "admin".into(),
            auth_method: "agent".into(),
            connect_timeout_secs: Some(45),
            ..JumpHostConfig::default()
        };
        assert_eq!(
            hop.to_ssh_config().connect_timeout(),
            Duration::from_secs(45)
        );
    }

    #[test]
    fn jump_host_connect_timeout_roundtrips_and_omits_when_unset() {
        let with_timeout = JumpHostConfig {
            host: "bastion".into(),
            username: "admin".into(),
            auth_method: "agent".into(),
            connect_timeout_secs: Some(30),
            ..JumpHostConfig::default()
        };
        let json = serde_json::to_string(&with_timeout).unwrap();
        assert!(json.contains("\"connectTimeoutSecs\":30"), "json: {json}");
        let back: JumpHostConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(back.connect_timeout_secs, Some(30));

        // Unset must be omitted from the serialized form, matching `SshConfig`.
        let without = serde_json::to_string(&JumpHostConfig::default()).unwrap();
        assert!(!without.contains("connectTimeoutSecs"), "json: {without}");
    }

    #[test]
    fn ssh_config_expand_expands_inline_jump_hosts() {
        // Scoped via temp_env (restored even on panic) with a test-unique name
        // no other test reads — never a raw `set_var` (#3419).
        temp_env::with_var("THUB_JUMP_TEST_HOST", Some("bastion.expanded"), || {
            let cfg = SshConfig {
                host: "target".into(),
                username: "u".into(),
                auth_method: "key".into(),
                proxy_jump: vec![JumpHostConfig {
                    host: "${THUB_JUMP_TEST_HOST}".into(),
                    username: "admin".into(),
                    auth_method: "key".into(),
                    ..Default::default()
                }],
                ..SshConfig::default()
            }
            .expand();
            assert_eq!(cfg.proxy_jump[0].host, "bastion.expanded");
        });
    }

    // --- secret fields must NOT be env/tilde-expanded ---
    //
    // A password is opaque secret material: `$`, `${VAR}`, and a leading `~` are
    // all valid password characters and must survive `expand()` byte-for-byte.
    // Expanding them corrupts the secret (an unknown var is deleted; a leading `~`
    // becomes a home path) and — worse — expands a `${VAR}` to the desktop
    // process's environment value, leaking it into the credential sent on the
    // wire. Path fields (`key_path`) must still expand — that is guarded below.

    /// A password containing `$`, `${VAR}`, and a leading `~` must round-trip
    /// unchanged, with no env-var value leaking into the secret.
    const SECRET_WITH_METACHARS: &str = "~p@$$${TERMIHUB_TEST_SECRET_LEAK}w0rd";

    #[test]
    fn ssh_config_expand_leaves_password_verbatim() {
        temp_env::with_var(
            "TERMIHUB_TEST_SECRET_LEAK",
            Some("leaked-env-value"),
            || {
                let cfg = SshConfig {
                    host: "example.com".into(),
                    username: "admin".into(),
                    auth_method: "password".into(),
                    password: Some(SECRET_WITH_METACHARS.into()),
                    ..SshConfig::default()
                }
                .expand();
                assert_eq!(
                    cfg.password.as_deref(),
                    Some(SECRET_WITH_METACHARS),
                    "SSH password must be preserved verbatim (no expansion, no env leak)"
                );
            },
        );
    }

    #[test]
    fn ftp_config_expand_leaves_password_verbatim() {
        temp_env::with_var(
            "TERMIHUB_TEST_SECRET_LEAK",
            Some("leaked-env-value"),
            || {
                let cfg = FtpConfig {
                    host: "ftp.example.com".into(),
                    username: "admin".into(),
                    password: Some(SECRET_WITH_METACHARS.into()),
                    ..FtpConfig::default()
                }
                .expand();
                assert_eq!(
                    cfg.password.as_deref(),
                    Some(SECRET_WITH_METACHARS),
                    "FTP password must be preserved verbatim (no expansion, no env leak)"
                );
            },
        );
    }

    #[test]
    fn jump_host_config_expand_leaves_password_verbatim() {
        temp_env::with_var(
            "TERMIHUB_TEST_SECRET_LEAK",
            Some("leaked-env-value"),
            || {
                let hop = JumpHostConfig {
                    host: "bastion".into(),
                    username: "admin".into(),
                    auth_method: "password".into(),
                    password: Some(SECRET_WITH_METACHARS.into()),
                    ..JumpHostConfig::default()
                }
                .expand();
                assert_eq!(
                    hop.password.as_deref(),
                    Some(SECRET_WITH_METACHARS),
                    "jump-host password must be preserved verbatim (no expansion, no env leak)"
                );
            },
        );
    }

    #[test]
    fn ssh_config_expand_via_proxy_jump_leaves_hop_password_verbatim() {
        // The nested-hop path also runs through `JumpHostConfig::expand`.
        temp_env::with_var(
            "TERMIHUB_TEST_SECRET_LEAK",
            Some("leaked-env-value"),
            || {
                let cfg = SshConfig {
                    host: "target".into(),
                    username: "u".into(),
                    auth_method: "key".into(),
                    proxy_jump: vec![JumpHostConfig {
                        host: "bastion".into(),
                        username: "admin".into(),
                        auth_method: "password".into(),
                        password: Some(SECRET_WITH_METACHARS.into()),
                        ..Default::default()
                    }],
                    ..SshConfig::default()
                }
                .expand();
                assert_eq!(
                    cfg.proxy_jump[0].password.as_deref(),
                    Some(SECRET_WITH_METACHARS)
                );
            },
        );
    }

    /// Guard against over-correcting: non-secret path fields must STILL expand.
    #[test]
    fn ssh_config_expand_still_expands_key_path_and_host() {
        temp_env::with_vars(
            [
                ("TERMIHUB_TEST_KEYDIR", Some("/opt/keys")),
                ("TERMIHUB_TEST_HOSTNAME", Some("host.internal")),
            ],
            || {
                let cfg = SshConfig {
                    host: "${TERMIHUB_TEST_HOSTNAME}".into(),
                    username: "admin".into(),
                    auth_method: "key".into(),
                    key_path: Some("${TERMIHUB_TEST_KEYDIR}/id_ed25519".into()),
                    ..SshConfig::default()
                }
                .expand();
                assert_eq!(cfg.host, "host.internal");
                assert_eq!(cfg.key_path.as_deref(), Some("/opt/keys/id_ed25519"));
            },
        );
    }

    #[test]
    fn ftp_config_expand_still_expands_initial_directory() {
        temp_env::with_var("TERMIHUB_TEST_FTP_DIR", Some("/srv/data"), || {
            let cfg = FtpConfig {
                host: "ftp.example.com".into(),
                username: "admin".into(),
                initial_directory: Some("${TERMIHUB_TEST_FTP_DIR}/incoming".into()),
                ..FtpConfig::default()
            }
            .expand();
            assert_eq!(cfg.initial_directory.as_deref(), Some("/srv/data/incoming"));
        });
    }

    // --- camelCase field name tests ---

    #[test]
    fn shell_config_snake_case_fields() {
        let json = r#"{
            "shell": null,
            "initial_command": "echo hi",
            "starting_directory": "/tmp",
            "cols": 80,
            "rows": 24,
            "env": {}
        }"#;
        let cfg: ShellConfig = serde_json::from_str(json).unwrap();
        assert_eq!(cfg.initial_command.as_deref(), Some("echo hi"));
        assert_eq!(cfg.starting_directory.as_deref(), Some("/tmp"));
    }

    #[test]
    fn serial_config_camel_case_fields() {
        let json = r#"{
            "port": "COM3",
            "baudRate": 9600,
            "dataBits": 8,
            "stopBits": 1,
            "parity": "none",
            "flowControl": "none"
        }"#;
        let cfg: SerialConfig = serde_json::from_str(json).unwrap();
        assert_eq!(cfg.port, "COM3");
        assert_eq!(cfg.baud_rate, 9600);
    }

    #[test]
    fn docker_config_camel_case_fields() {
        let json = r#"{
            "image": "alpine",
            "envVars": [],
            "volumes": [],
            "workingDirectory": "/opt",
            "removeOnExit": false
        }"#;
        let cfg: DockerConfig = serde_json::from_str(json).unwrap();
        assert_eq!(cfg.working_directory.as_deref(), Some("/opt"));
        assert!(!cfg.remove_on_exit);
    }

    #[test]
    fn wsl_config_camel_case_fields() {
        let json = r#"{
            "distribution": "Ubuntu",
            "startingDirectory": "/home/user",
            "initialCommand": "echo hi"
        }"#;
        let cfg: WslConfig = serde_json::from_str(json).unwrap();
        assert_eq!(cfg.distribution, "Ubuntu");
        assert_eq!(cfg.starting_directory.as_deref(), Some("/home/user"));
        assert_eq!(cfg.initial_command.as_deref(), Some("echo hi"));
    }

    #[test]
    fn ssh_config_camel_case_fields() {
        let json = r#"{
            "host": "server",
            "port": 22,
            "username": "root",
            "authMethod": "password",
            "keyPath": null,
            "enableX11Forwarding": true,
            "enableMonitoring": true,
            "enableFileBrowser": false,
            "savePassword": true
        }"#;
        let cfg: SshConfig = serde_json::from_str(json).unwrap();
        assert!(cfg.enable_x11_forwarding);
        assert_eq!(cfg.enable_monitoring, Some(true));
        assert_eq!(cfg.enable_file_browser, Some(false));
        assert_eq!(cfg.save_password, Some(true));
    }

    // --- Serde default tests (missing fields use defaults) ---

    #[test]
    fn shell_config_missing_fields_use_defaults() {
        let json = r#"{}"#;
        let cfg: ShellConfig = serde_json::from_str(json).unwrap();
        assert!(cfg.shell.is_none());
        assert_eq!(cfg.cols, 80);
        assert_eq!(cfg.rows, 24);
        assert!(cfg.env.is_empty());
    }

    #[test]
    fn serial_config_missing_fields_use_defaults() {
        let json = r#"{"port": "/dev/ttyS0"}"#;
        let cfg: SerialConfig = serde_json::from_str(json).unwrap();
        assert_eq!(cfg.baud_rate, 115200);
        assert_eq!(cfg.data_bits, 8);
        assert_eq!(cfg.stop_bits, 1);
        assert_eq!(cfg.parity, "none");
        assert_eq!(cfg.flow_control, "none");
    }

    #[test]
    fn telnet_config_missing_port_uses_default() {
        let json = r#"{"host": "example.com"}"#;
        let cfg: TelnetConfig = serde_json::from_str(json).unwrap();
        assert_eq!(cfg.host, "example.com");
        assert_eq!(cfg.port, 23);
    }

    #[test]
    fn ftp_config_default() {
        let cfg = FtpConfig::default();
        assert!(cfg.host.is_empty());
        assert_eq!(cfg.port, 21);
        assert_eq!(cfg.tls_mode, FtpTlsMode::None);
        assert!(!cfg.anonymous);
        assert!(cfg.username.is_empty());
        assert!(cfg.password.is_none());
        assert_eq!(cfg.mode, FtpDataMode::Passive);
        assert_eq!(cfg.transfer_type, FtpTransferType::Binary);
        assert!(cfg.initial_directory.is_none());
        assert_eq!(cfg.connect_timeout_secs, 30);
        assert_eq!(cfg.connect_timeout(), Duration::from_secs(30));
        // Keep-alive defaults to a periodic NOOP every 60s.
        assert_eq!(cfg.keep_alive_secs, 60);
        assert_eq!(cfg.keep_alive_interval(), Some(Duration::from_secs(60)));
    }

    #[test]
    fn ftp_config_keep_alive_interval_disabled_when_zero() {
        let cfg = FtpConfig {
            keep_alive_secs: 0,
            ..FtpConfig::default()
        };
        assert_eq!(
            cfg.keep_alive_interval(),
            None,
            "keep-alive of 0 must disable the NOOP task"
        );
    }

    #[test]
    fn ftp_config_keep_alive_secs_camel_case() {
        let json = r#"{"host": "ftp.example.com", "keepAliveSecs": 15}"#;
        let cfg: FtpConfig = serde_json::from_str(json).unwrap();
        assert_eq!(cfg.keep_alive_secs, 15);
        assert_eq!(cfg.keep_alive_interval(), Some(Duration::from_secs(15)));
    }

    #[test]
    fn ftp_config_missing_fields_use_defaults() {
        // Only host provided — port/tlsMode/anonymous/timeout fall back to defaults.
        let json = r#"{"host": "ftp.example.com"}"#;
        let cfg: FtpConfig = serde_json::from_str(json).unwrap();
        assert_eq!(cfg.host, "ftp.example.com");
        assert_eq!(cfg.port, 21);
        assert_eq!(cfg.tls_mode, FtpTlsMode::None);
        assert!(!cfg.anonymous);
        assert_eq!(cfg.mode, FtpDataMode::Passive);
        assert_eq!(cfg.transfer_type, FtpTransferType::Binary);
        assert_eq!(cfg.connect_timeout_secs, 30);
    }

    #[test]
    fn ftp_config_accepts_the_anonymous_form_shape_with_null_username() {
        // #4017: exactly what the editor saves for an anonymous connection —
        // the hidden username field is `null`. A plain `String` rejected it
        // ("invalid type: null, expected a string"), so no anonymous FTP
        // connection made in the UI could connect.
        let json = r#"{"anonymous": true, "connectTimeoutSecs": 30, "host": "127.0.0.1",
            "initialDirectory": null, "keepAliveSecs": 60, "mode": "passive", "port": 2401,
            "tlsMode": "none", "tlsWarning": null, "transferType": "binary", "username": null}"#;
        let cfg: FtpConfig = serde_json::from_str(json).unwrap();
        assert!(cfg.anonymous);
        assert_eq!(cfg.username, "");
        assert_eq!(cfg.port, 2401);
        assert_eq!(cfg.initial_directory, None);

        let cfg: FtpConfig =
            serde_json::from_str(r#"{"host": "h", "anonymous": null, "username": "bob"}"#).unwrap();
        assert!(!cfg.anonymous);
        assert_eq!(cfg.username, "bob");
    }

    #[test]
    fn ftp_config_camel_case_fields() {
        let json = r#"{
            "host": "ftp.example.com",
            "port": 990,
            "tlsMode": "implicit",
            "anonymous": false,
            "username": "admin",
            "password": "secret",
            "mode": "active",
            "transferType": "ascii",
            "initialDirectory": "/pub",
            "timeoutSecs": 45
        }"#;
        let cfg: FtpConfig = serde_json::from_str(json).unwrap();
        assert_eq!(cfg.port, 990);
        assert_eq!(cfg.tls_mode, FtpTlsMode::Implicit);
        assert_eq!(cfg.username, "admin");
        assert_eq!(cfg.password.as_deref(), Some("secret"));
        assert_eq!(cfg.mode, FtpDataMode::Active);
        assert_eq!(cfg.transfer_type, FtpTransferType::Ascii);
        assert_eq!(cfg.initial_directory.as_deref(), Some("/pub"));
        assert_eq!(cfg.connect_timeout_secs, 45);
    }

    // --- FTP connect-timeout back-compat + unified-name alias ---

    #[test]
    fn ftp_config_legacy_timeout_secs_still_loads() {
        // PERSISTENCE BACK-COMPAT: connections saved with the original
        // `timeoutSecs` key MUST keep loading unchanged.
        let json = r#"{ "host": "ftp.example.com", "timeoutSecs": 45 }"#;
        let cfg: FtpConfig = serde_json::from_str(json).unwrap();
        assert_eq!(cfg.connect_timeout_secs, 45);
        assert_eq!(cfg.connect_timeout(), Duration::from_secs(45));
    }

    #[test]
    fn ftp_config_accepts_unified_connect_timeout_alias() {
        // The unified `connectTimeoutSecs` name (shared with SSH/telnet) is
        // accepted as an alias.
        let json = r#"{ "host": "ftp.example.com", "connectTimeoutSecs": 12 }"#;
        let cfg: FtpConfig = serde_json::from_str(json).unwrap();
        assert_eq!(cfg.connect_timeout_secs, 12);
    }

    #[test]
    fn ftp_config_connect_timeout_persists_as_unified_key() {
        // #2901: serialization writes only the unified `connectTimeoutSecs` key;
        // the legacy `timeoutSecs` key is accepted on read (alias) but never
        // written.
        let json = serde_json::to_string(&FtpConfig::default()).unwrap();
        assert!(json.contains("\"connectTimeoutSecs\":30"), "json: {json}");
        assert!(!json.contains("\"timeoutSecs\""), "json: {json}");
    }

    #[test]
    fn ftp_config_legacy_timeout_round_trips_to_unified_key_losslessly() {
        let cfg: FtpConfig =
            serde_json::from_str(r#"{ "host": "ftp.example.com", "timeoutSecs": 45 }"#).unwrap();
        let out = serde_json::to_value(&cfg).unwrap();
        assert_eq!(out["connectTimeoutSecs"], serde_json::json!(45));
        assert!(out.get("timeoutSecs").is_none());
        let back: FtpConfig = serde_json::from_value(out).unwrap();
        assert_eq!(back.connect_timeout_secs, 45);
    }

    #[test]
    fn ftp_config_anonymous_parse() {
        let json = r#"{"host": "ftp.example.com", "anonymous": true}"#;
        let cfg: FtpConfig = serde_json::from_str(json).unwrap();
        assert!(cfg.anonymous);
        assert!(cfg.username.is_empty());
    }

    #[test]
    fn ftp_tls_mode_serde_values() {
        for (mode, expected) in [
            (FtpTlsMode::None, "\"none\""),
            (FtpTlsMode::Explicit, "\"explicit\""),
            (FtpTlsMode::Implicit, "\"implicit\""),
        ] {
            let json = serde_json::to_string(&mode).unwrap();
            assert_eq!(json, expected);
            let back: FtpTlsMode = serde_json::from_str(&json).unwrap();
            assert_eq!(back, mode);
        }
    }

    #[test]
    fn ftp_config_roundtrip() {
        let cfg = FtpConfig {
            host: "ftp.example.com".into(),
            port: 21,
            tls_mode: FtpTlsMode::Explicit,
            anonymous: false,
            username: "admin".into(),
            password: Some("pw".into()),
            mode: FtpDataMode::Passive,
            transfer_type: FtpTransferType::Binary,
            initial_directory: Some("/pub".into()),
            connect_timeout_secs: 30,
            keep_alive_secs: 60,
            suppress_security_warning: false,
        };
        let json = serde_json::to_string(&cfg).unwrap();
        assert!(json.contains("\"tlsMode\""));
        assert!(json.contains("\"transferType\""));
        assert!(json.contains("\"initialDirectory\""));
        let back: FtpConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(back.host, "ftp.example.com");
        assert_eq!(back.tls_mode, FtpTlsMode::Explicit);
        assert_eq!(back.initial_directory.as_deref(), Some("/pub"));
    }

    #[test]
    fn ftp_config_expand_replaces_placeholders() {
        temp_env::with_vars(
            [
                ("TERMIHUB_TEST_FTP_HOST", Some("10.0.0.9")),
                ("TERMIHUB_TEST_FTP_USER", Some("deploy")),
            ],
            || {
                let cfg = FtpConfig {
                    host: "${TERMIHUB_TEST_FTP_HOST}".into(),
                    username: "${TERMIHUB_TEST_FTP_USER}".into(),
                    initial_directory: Some("~/uploads".into()),
                    ..FtpConfig::default()
                };
                let expanded = cfg.expand();
                assert_eq!(expanded.host, "10.0.0.9");
                assert_eq!(expanded.username, "deploy");
                assert!(
                    !expanded
                        .initial_directory
                        .as_ref()
                        .unwrap()
                        .starts_with('~'),
                    "tilde should be expanded in initial directory"
                );
            },
        );
    }

    #[test]
    fn docker_config_missing_fields_use_defaults() {
        let json = r#"{"image": "nginx"}"#;
        let cfg: DockerConfig = serde_json::from_str(json).unwrap();
        assert_eq!(cfg.cols, 80);
        assert_eq!(cfg.rows, 24);
        assert!(cfg.env_vars.is_empty());
        assert!(cfg.volumes.is_empty());
        assert!(cfg.remove_on_exit);
    }

    #[test]
    fn wsl_config_missing_fields_use_defaults() {
        let json = r#"{"distribution": "Debian"}"#;
        let cfg: WslConfig = serde_json::from_str(json).unwrap();
        assert_eq!(cfg.distribution, "Debian");
        assert!(cfg.starting_directory.is_none());
        assert!(cfg.initial_command.is_none());
        assert_eq!(cfg.cols, 80);
        assert_eq!(cfg.rows, 24);
        assert!(cfg.env.is_empty());
    }

    #[test]
    fn ssh_config_missing_optional_fields_use_defaults() {
        let json = r#"{
            "host": "h",
            "username": "u",
            "authMethod": "password"
        }"#;
        let cfg: SshConfig = serde_json::from_str(json).unwrap();
        assert_eq!(cfg.port, 22);
        assert_eq!(cfg.cols, 80);
        assert_eq!(cfg.rows, 24);
        assert!(!cfg.enable_x11_forwarding);
        assert_eq!(cfg.x11_untrusted, DEFAULT_X11_UNTRUSTED);
        assert!(!cfg.x11_fallback_forwarding, "the X11 fallback is opt-in");
        assert!(cfg.env.is_empty());
    }

    // --- Expand method tests ---

    #[test]
    fn telnet_config_expand_replaces_host() {
        temp_env::with_var("TERMIHUB_TEST_TELNET_HOST", Some("10.0.0.1"), || {
            let cfg = TelnetConfig {
                host: "${TERMIHUB_TEST_TELNET_HOST}".into(),
                ..TelnetConfig::default()
            };
            let expanded = cfg.expand();
            assert_eq!(expanded.host, "10.0.0.1");
        });
    }

    #[test]
    fn serial_config_expand_replaces_port() {
        temp_env::with_var("TERMIHUB_TEST_SERIAL_PORT", Some("/dev/ttyACM0"), || {
            let cfg = SerialConfig {
                port: "${TERMIHUB_TEST_SERIAL_PORT}".into(),
                ..SerialConfig::default()
            };
            let expanded = cfg.expand();
            assert_eq!(expanded.port, "/dev/ttyACM0");
        });
    }

    #[test]
    fn ssh_config_expand_replaces_placeholders() {
        temp_env::with_vars(
            [
                ("TERMIHUB_TEST_SSH_HOST", Some("192.168.1.100")),
                ("TERMIHUB_TEST_SSH_USER", Some("deploy")),
            ],
            || {
                let cfg = SshConfig {
                    host: "${TERMIHUB_TEST_SSH_HOST}".into(),
                    username: "${TERMIHUB_TEST_SSH_USER}".into(),
                    auth_method: "key".into(),
                    key_path: Some("${HOME}/.ssh/id_rsa".into()),
                    ..SshConfig::default()
                };
                let expanded = cfg.expand();
                assert_eq!(expanded.host, "192.168.1.100");
                assert_eq!(expanded.username, "deploy");
            },
        );
    }

    #[test]
    fn ssh_config_expand_tilde_in_key_path() {
        let cfg = SshConfig {
            host: "example.com".into(),
            username: "user".into(),
            auth_method: "key".into(),
            key_path: Some("~/.ssh/id_ed25519".into()),
            ..SshConfig::default()
        };
        let expanded = cfg.expand();
        let key = expanded.key_path.unwrap();
        assert!(
            !key.starts_with('~'),
            "tilde should be expanded, got: {key}"
        );
        assert!(
            key.ends_with(".ssh/id_ed25519") || key.ends_with(r".ssh\id_ed25519"),
            "expected path ending in .ssh/id_ed25519, got: {key}"
        );
    }

    #[test]
    fn ssh_config_expand_strips_quotes_from_key_path() {
        let cfg = SshConfig {
            host: "example.com".into(),
            username: "user".into(),
            auth_method: "key".into(),
            key_path: Some(r#""C:\Users\me\.ssh\id_ed25519""#.into()),
            ..SshConfig::default()
        };
        let expanded = cfg.expand();
        let key = expanded.key_path.unwrap();
        assert!(!key.contains('"'), "quotes should be stripped, got: {key}");
        assert!(
            key.starts_with("C:"),
            "expected Windows path after stripping, got: {key}"
        );
    }

    #[test]
    fn docker_config_expand_replaces_placeholders() {
        temp_env::with_vars(
            [
                ("TERMIHUB_TEST_DOCKER_IMAGE", Some("myapp")),
                ("TERMIHUB_TEST_DOCKER_VAL", Some("production")),
            ],
            || {
                let cfg = DockerConfig {
                    image: "${TERMIHUB_TEST_DOCKER_IMAGE}:latest".into(),
                    shell: Some("${TERMIHUB_TEST_DOCKER_IMAGE}".into()),
                    env_vars: vec![EnvVar {
                        key: "ENV".into(),
                        value: "${TERMIHUB_TEST_DOCKER_VAL}".into(),
                    }],
                    working_directory: Some("${TERMIHUB_TEST_DOCKER_VAL}".into()),
                    ..DockerConfig::default()
                };
                let expanded = cfg.expand();
                assert_eq!(expanded.image, "myapp:latest");
                assert_eq!(expanded.shell, Some("myapp".into()));
                assert_eq!(expanded.env_vars[0].value, "production");
                assert_eq!(expanded.working_directory, Some("production".into()));
            },
        );
    }

    #[test]
    fn docker_config_expand_tilde_in_volumes() {
        let cfg = DockerConfig {
            image: "ubuntu".into(),
            volumes: vec![VolumeMount {
                host_path: "~/projects".into(),
                container_path: "/workspace".into(),
                read_only: true,
            }],
            working_directory: Some("~/work".into()),
            ..DockerConfig::default()
        };
        let expanded = cfg.expand();
        assert!(
            !expanded.volumes[0].host_path.starts_with('~'),
            "tilde should be expanded in volume host path, got: {}",
            expanded.volumes[0].host_path
        );
        assert!(
            !expanded
                .working_directory
                .as_ref()
                .unwrap()
                .starts_with('~'),
            "tilde should be expanded in working directory"
        );
    }

    // --- New ${VAR} placeholder syntax (#726) ---

    #[test]
    fn ssh_config_expand_supports_dollar_brace_syntax() {
        temp_env::with_vars(
            [
                ("TERMIHUB_NEW_SSH_HOST", Some("10.10.10.10")),
                ("TERMIHUB_NEW_SSH_USER", Some("ops")),
            ],
            || {
                let cfg = SshConfig {
                    host: "${TERMIHUB_NEW_SSH_HOST}".into(),
                    username: "${TERMIHUB_NEW_SSH_USER}".into(),
                    auth_method: "key".into(),
                    ..SshConfig::default()
                };
                let expanded = cfg.expand();
                assert_eq!(expanded.host, "10.10.10.10");
                assert_eq!(expanded.username, "ops");
            },
        );
    }

    #[test]
    fn telnet_config_expand_supports_dollar_brace_syntax() {
        temp_env::with_var("TERMIHUB_NEW_TELNET_HOST", Some("172.16.0.5"), || {
            let cfg = TelnetConfig {
                host: "${TERMIHUB_NEW_TELNET_HOST}".into(),
                ..TelnetConfig::default()
            };
            let expanded = cfg.expand();
            assert_eq!(expanded.host, "172.16.0.5");
        });
    }

    #[test]
    fn ssh_config_expand_unknown_var_becomes_empty_string() {
        temp_env::with_var_unset("TERMIHUB_DEFINITELY_UNSET_VAR_QQ", || {
            let cfg = SshConfig {
                host: "host-${TERMIHUB_DEFINITELY_UNSET_VAR_QQ}-end".into(),
                username: "user".into(),
                auth_method: "password".into(),
                ..SshConfig::default()
            };
            let expanded = cfg.expand();
            assert_eq!(expanded.host, "host--end");
        });
    }

    #[test]
    fn docker_config_expand_supports_dollar_brace_syntax() {
        temp_env::with_var("TERMIHUB_NEW_DOCKER_IMG", Some("alpine"), || {
            let cfg = DockerConfig {
                image: "${TERMIHUB_NEW_DOCKER_IMG}:3".into(),
                ..DockerConfig::default()
            };
            let expanded = cfg.expand();
            assert_eq!(expanded.image, "alpine:3");
        });
    }

    #[test]
    fn ssh_connect_timeout_default_is_forgiving() {
        // Raised from 20 s (#2087) so a slow-first-resolve host (cold DNS) has
        // room to connect within the budget instead of failing at 20 s of which
        // most was DNS. Comfortably above the original 20 s.
        assert_eq!(DEFAULT_SSH_CONNECT_TIMEOUT_SECS, 45);
    }

    #[test]
    fn ssh_connect_timeout_defaults_when_unset() {
        let cfg = SshConfig::default();
        assert_eq!(cfg.connect_timeout_secs, None);
        assert_eq!(
            cfg.connect_timeout(),
            Duration::from_secs(DEFAULT_SSH_CONNECT_TIMEOUT_SECS)
        );
    }

    #[test]
    fn ssh_connect_timeout_honours_override() {
        let cfg = SshConfig {
            connect_timeout_secs: Some(5),
            ..SshConfig::default()
        };
        assert_eq!(cfg.connect_timeout(), Duration::from_secs(5));
    }

    // --- SerialConfig flexible numeric deserialization (#2351) ---

    #[test]
    fn serial_config_deserializes_numeric_framing_fields() {
        // The canonical wire form: JSON numbers (stored/agent-forwarded configs,
        // docs/remote-protocol.md). These must be honoured, never dropped to a
        // default.
        let cfg: SerialConfig = serde_json::from_value(serde_json::json!({
            "port": "/dev/ttyUSB0",
            "baudRate": 9600,
            "dataBits": 7,
            "stopBits": 2,
            "parity": "even",
            "flowControl": "hardware",
        }))
        .expect("numeric framing fields should deserialize");
        assert_eq!(cfg.baud_rate, 9600);
        assert_eq!(cfg.data_bits, 7);
        assert_eq!(cfg.stop_bits, 2);
    }

    #[test]
    fn serial_config_deserializes_string_framing_fields() {
        // The schema form's `Select` widgets emit numeric strings; these must
        // still parse to the same values.
        let cfg: SerialConfig = serde_json::from_value(serde_json::json!({
            "port": "/dev/ttyUSB0",
            "baudRate": "9600",
            "dataBits": "7",
            "stopBits": "2",
        }))
        .expect("string framing fields should deserialize");
        assert_eq!(cfg.baud_rate, 9600);
        assert_eq!(cfg.data_bits, 7);
        assert_eq!(cfg.stop_bits, 2);
    }

    #[test]
    fn serial_config_absent_framing_fields_use_defaults() {
        let cfg: SerialConfig = serde_json::from_value(serde_json::json!({
            "port": "/dev/ttyUSB0",
        }))
        .expect("absent framing fields should fall back to defaults");
        assert_eq!(cfg.baud_rate, default_baud_rate());
        assert_eq!(cfg.data_bits, default_data_bits());
        assert_eq!(cfg.stop_bits, default_stop_bits());
    }

    #[test]
    fn serial_config_rejects_malformed_baud_string() {
        // Regression for #2351: a malformed value must error, not silently
        // default to 115200.
        let result: Result<SerialConfig, _> = serde_json::from_value(serde_json::json!({
            "port": "/dev/ttyUSB0",
            "baudRate": "fast",
        }));
        assert!(result.is_err(), "malformed baud string must be rejected");
    }

    #[test]
    fn serial_config_rejects_non_numeric_baud_type() {
        // A boolean (or any non-number, non-numeric-string) must error.
        let result: Result<SerialConfig, _> = serde_json::from_value(serde_json::json!({
            "port": "/dev/ttyUSB0",
            "baudRate": true,
        }));
        assert!(result.is_err(), "boolean baud rate must be rejected");
    }

    #[test]
    fn serial_config_rejects_out_of_range_data_bits() {
        // 999 does not fit in a u8; must error rather than wrap or default.
        let result: Result<SerialConfig, _> = serde_json::from_value(serde_json::json!({
            "port": "/dev/ttyUSB0",
            "dataBits": 999,
        }));
        assert!(result.is_err(), "out-of-range data bits must be rejected");
    }
}
