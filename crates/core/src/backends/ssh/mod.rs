//! SSH backend implementing [`ConnectionType`].
//!
//! Provides terminal I/O over SSH with optional monitoring (via SSH exec)
//! and file browsing (SFTP). This is the canonical SSH implementation,
//! used by both the desktop and agent crates.

pub mod agent_forward;
pub mod auth;
pub mod channel_send;
pub mod cmd_hook;
pub mod connector;
mod default_identities;
pub mod drained_channel;
pub mod exec;
mod file_browser;
pub mod handler;
mod hop_stream;
pub mod host_key;
pub mod install_key;
pub mod jump_host;
pub mod keyboard_interactive;
mod known_hosts;
mod known_hosts_edit;
// In-process keyboard-interactive SSH server for tests (#3371). Exposed to
// other crates' tests (the agent's OTP end-to-end suite, #3436) behind the
// `ssh-test-support` feature, which only `[dev-dependencies]` enable.
mod key_load;
#[cfg(any(test, feature = "ssh-test-support"))]
pub mod ki_test_server;
mod legacy_pem;
// In-process writable SFTP server (#6040, #7299), exposed like
// `ki_test_server` behind `ssh-test-support` for the agent's staged-upload
// end-to-end suite (#7370).
#[cfg(any(test, feature = "ssh-test-support"))]
pub mod locking_sftp_test_server;
mod monitoring;
mod process;
mod prompt_clock;
pub mod prompt_owner;
// The outbound proxy dialer (#4867) lives in the feature-free
// `backends::proxy_dial` (#4897); kept reachable here for the SSH backend.
pub use crate::backends::proxy_dial as proxy;
pub mod remote_cwd;
pub mod remote_shell;
pub mod resize_nudge;
pub mod session_pool;
pub mod shell_exit;
pub mod shell_field;
// In-process SFTP-only SSH server for files-only tests (#5160), exposed like
// `ki_test_server` behind `ssh-test-support`.
pub mod sftp;
pub mod sftp_failure;
mod sftp_mutation;
#[cfg(any(test, feature = "ssh-test-support"))]
pub mod sftp_only_test_server;
pub mod sftp_ops;
pub mod sftp_path;
mod side_session;
mod terminal_reply;
pub mod unattended;
pub mod x11;
pub(crate) mod x11_fallback;
pub mod x11_req;
pub mod x11_untrusted;
pub(crate) mod x11_xauth_file;

pub use self::exec::{
    exec_probe_indicates_capability, probe_exec_capability, ssh_exec_with_stdin, SshExecOutput,
    EXEC_PROBE_MARKER,
};
pub use self::file_browser::{
    sftp_unacked_write_window, ReplacePlan, SftpAdvancedOps, SftpFileBrowser, SftpTransferChannel,
    POSIX_RENAME,
};

use crate::connection::placeholder::{blank_placeholder, default_placeholder, example_placeholder};
use std::io::Read;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use tokio_util::sync::CancellationToken;

use tracing::{debug, info};

use crate::config::{
    JumpHostConfig, SshConfig, DEFAULT_SSH_CONNECT_TIMEOUT_SECS,
    DEFAULT_SSH_KEEPALIVE_INTERVAL_SECS, DEFAULT_SSH_KEEPALIVE_MAX_COUNT,
};
use crate::connection::save_password;
use crate::connection::shared_fields;
use crate::connection::{
    Capabilities, Condition, ConnectionType, FieldType, FilePathKind, OutputReceiver, OutputSender,
    SelectOption, SessionEndCause, SettingsField, SettingsGroup, SettingsSchema,
};
use crate::errors::SessionError;
use crate::files::FileBrowser;
use crate::monitoring::{ExecProcessManager, MonitoringProvider, ProcessManager};
use crate::session::ssh::validate_ssh_config;

use self::connector::{RusshSshConnector, SshConnector};
use self::monitoring::SshMonitoringProvider;

use crate::connection::PromptProbe;
use crate::output::early::EarlyOutput;
use crate::output::prompt_settle::OutputSettle;

/// SSH backend using `russh`, implementing [`ConnectionType`].
///
/// # Lifecycle
///
/// 1. Create with [`Ssh::new()`] (disconnected state).
/// 2. Call [`connect()`](ConnectionType::connect) with settings JSON.
/// 3. Use [`write()`](ConnectionType::write),
///    [`subscribe_output()`](ConnectionType::subscribe_output) for I/O.
/// 4. Optional: [`monitoring()`](ConnectionType::monitoring),
///    [`file_browser()`](ConnectionType::file_browser).
/// 5. Call [`disconnect()`](ConnectionType::disconnect) to clean up.
pub struct Ssh {
    connector: Box<dyn SshConnector>,
    /// State is `None` when disconnected, `Some` when connected.
    state: Option<ConnectedState>,
    /// The output sender is stored so `subscribe_output()` can replace
    /// the channel. The reader thread also holds a reference and picks up
    /// the replacement on its next iteration.
    output_tx: Arc<Mutex<Option<OutputSender>>>,
    /// Holds the output produced between `connect` and the first
    /// `subscribe_output()`, so it reaches that subscriber (#4719).
    early_output: EarlyOutput,
    /// Monitoring provider, created on connect.
    ///
    /// Held in an `Arc` so [`monitoring_handle`](ConnectionType::monitoring_handle)
    /// can hand out an owned clone; the session manager subscribes / unsubscribes
    /// on that clone without holding its `sessions` lock across the SSH connect.
    monitoring_provider: Option<Arc<SshMonitoringProvider>>,
    /// File browser provider (SFTP), created on connect.
    file_browser_provider: Option<Arc<SftpFileBrowser>>,
    /// Process manager (list / kill via SSH exec), created on connect.
    /// Held in an `Arc` so [`process_manager`](ConnectionType::process_manager)
    /// hands out an owned clone that keeps the cached exec session alive across
    /// process-table refreshes.
    process_manager: Option<Arc<ExecProcessManager>>,
    /// Files-only state (#4078): flipped to `true` when the host refused the
    /// shell but SFTP works, so the session stays up for the file browser and
    /// editor. Observed through [`files_only_watch`](ConnectionType::files_only_watch).
    files_only: Arc<tokio::sync::watch::Sender<bool>>,
}

/// Message for terminal input on a files-only session (#4078).
const SHELL_UNAVAILABLE: &str = "This host doesn't allow a shell";

/// Upper bound on the SFTP probe that decides files-only after a refused shell.
const FILES_ONLY_PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);

type WriteFn = Arc<dyn Fn(&[u8]) -> Result<(), SessionError> + Send + Sync>;
type ResizeFn = Arc<dyn Fn(u16, u16) -> Result<(), SessionError> + Send + Sync>;
type IoFn = Arc<dyn Fn() -> Result<(), SessionError> + Send + Sync>;

/// Internal state of an active SSH connection.
struct ConnectedState {
    write: WriteFn,
    resize: ResizeFn,
    _send_eof: IoFn,
    close: IoFn,
    alive: Arc<AtomicBool>,
    /// Keeps opaque resources alive for the session lifetime (e.g. X11Forwarder).
    ///
    /// Behind a `Mutex` only so `Ssh` stays `Sync` (the extensions are `Send`
    /// but not necessarily `Sync`); they are never accessed, just held (#4300).
    _extensions: std::sync::Mutex<Vec<Box<dyn std::any::Any + Send>>>,
    /// Set to `true` by a graceful [`disconnect()`](ConnectionType::disconnect)
    /// before the state is dropped, so the [`Drop`] guard below becomes a no-op.
    /// The graceful path and the guard must never both close the channel.
    disconnected: bool,
    /// Watches the shell's output for a settled prompt, the initial
    /// command's cue without the prompt mark (#5029).
    prompt_settle: Arc<OutputSettle>,
    /// How X11 forwarding runs (#5586); `None` when it is off.
    x11_forwarding: Option<crate::connection::X11ForwardingMode>,
    /// Why X11 is not active or fell back (#5601).
    x11_forwarding_reason: Option<crate::connection::X11ForwardingReason>,
    /// What became of SSH agent forwarding (#6966); `None` when it is off.
    agent_forwarding: Option<crate::connection::SshAgentForwarding>,
    /// The algorithms the transport negotiated (#5896).
    algorithms: Option<crate::connection::SshNegotiatedAlgorithms>,
    /// Why the shell channel ended on its own (#5696).
    end_cause: crate::connection::EndCauseSlot,
    /// The remote shell's exit status, when the server reported one (#5801).
    exit_status: shell_exit::ShellExitSlot,
}

impl Drop for ConnectedState {
    /// Best-effort synchronous teardown: guarantees the SSH channel
    /// is closed (EOF sent to the shell) and the session marked dead even when
    /// the connected state is dropped WITHOUT a graceful
    /// [`disconnect()`](ConnectionType::disconnect) — a panic between spawn and
    /// store, an early `?` return, or a manager that forgets.
    ///
    /// `close` merely sends an `Eof` command over an unbounded channel to the
    /// session task (non-blocking, callable from any thread), so it is safe to
    /// invoke directly in `Drop`: no runtime is awaited and nothing blocks —
    /// which is mandatory because `Drop` may run on a tokio worker thread where a
    /// `block_on` would panic or deadlock. The `close` closure swallows its own
    /// send error, so this can never panic.
    ///
    /// When [`disconnect()`](ConnectionType::disconnect) already ran it set
    /// `disconnected = true` and this is a no-op, so the graceful path and this
    /// guard never both close the channel.
    fn drop(&mut self) {
        if self.disconnected {
            return;
        }
        self.alive.store(false, Ordering::SeqCst);
        let _ = (self.close)();
    }
}

impl Ssh {
    /// Create a new disconnected `Ssh` instance backed by the russh connector.
    pub fn new() -> Self {
        Self::with_connector(Box::new(RusshSshConnector::default()))
    }

    /// Create a new disconnected `Ssh` instance with a custom connector (for testing).
    pub fn with_connector(connector: Box<dyn SshConnector>) -> Self {
        Self {
            connector,
            state: None,
            output_tx: Arc::new(Mutex::new(None)),
            early_output: EarlyOutput::new(),
            monitoring_provider: None,
            file_browser_provider: None,
            process_manager: None,
            files_only: Arc::new(tokio::sync::watch::channel(false).0),
        }
    }

    /// Whether the session is files-only (#4078): no shell, SFTP still works.
    fn is_files_only(&self) -> bool {
        *self.files_only.borrow()
    }
}

impl Default for Ssh {
    fn default() -> Self {
        Self::new()
    }
}

/// When the "Save credentials" switch is shown: only for the auth methods
/// that have a secret to store (#8887). Password auth saves the password, key
/// auth saves the key's passphrase. SSH agent auth has nothing to save (the
/// keys live in ssh-agent), and keyboard-interactive answers are asked fresh
/// every time, so the switch is hidden there.
///
/// [`Condition`] has no "one of" test, so this reads "`authMethod` is not
/// `agent`, and it is `password` or `key`": the negated primary test always
/// holds for the two secret methods, and the `any_of` list picks them. A
/// connection saved earlier with agent or keyboard-interactive auth and the
/// flag on loads unchanged; the hidden flag has nothing to save.
fn save_credentials_visible_when() -> Condition {
    let auth_is = |method: &str| Condition {
        field: "authMethod".to_string(),
        equals: serde_json::json!(method),
        ..Default::default()
    };
    Condition {
        negate: true,
        any_of: vec![auth_is("password"), auth_is("key")],
        ..auth_is("agent")
    }
}

/// Parse the `port` setting into a `u16`, defaulting to `22`.
///
/// Accepts either a JSON number or a numeric string. An out-of-range value is
/// **rejected** rather than silently rewritten: the numeric branch uses a
/// checked [`u16::try_from`] instead of a wrapping `as` cast, so a numeric
/// `70000` falls back to the default `22` exactly as the string `"70000"`
/// already did — the two branches now agree. Previously `n as u16`
/// truncated (`65536` → `0`, `70000` → `4464`), silently targeting the wrong
/// port.
fn parse_port_setting(port: Option<&serde_json::Value>) -> u16 {
    port.and_then(|v| {
        v.as_u64()
            .and_then(|n| u16::try_from(n).ok())
            .or_else(|| v.as_str().and_then(|s| s.parse::<u16>().ok()))
    })
    .unwrap_or(22)
}

/// Parse settings JSON into an `SshConfig`.
pub fn parse_ssh_settings(settings: &serde_json::Value) -> SshConfig {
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
    let opt_bool = |key: &str| -> Option<bool> { settings.get(key).and_then(|v| v.as_bool()) };
    let opt_u64 = |key: &str| -> Option<u64> {
        settings.get(key).and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
        })
    };
    let opt_u32 = |key: &str| -> Option<u32> {
        settings.get(key).and_then(|v| {
            v.as_u64()
                .and_then(|n| u32::try_from(n).ok())
                .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
        })
    };

    let port: u16 = parse_port_setting(settings.get("port"));
    // Request the PTY at the size the frontend fitted, not a fixed 80x24 (#4102).
    let (cols, rows) = crate::config::terminal_size_from_settings(settings);

    // `env` is the form's key/value list (`[{key, value}]`); a plain
    // `{name: value}` map (the serialized `SshConfig` shape) is accepted too.
    let env = match settings.get("env") {
        Some(serde_json::Value::Array(arr)) => arr
            .iter()
            .filter_map(|item| {
                let k = item.get("key").and_then(|v| v.as_str())?;
                let v = item.get("value").and_then(|v| v.as_str())?;
                Some((k.to_string(), v.to_string()))
            })
            .collect(),
        Some(serde_json::Value::Object(map)) => map
            .iter()
            .filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string())))
            .collect(),
        _ => std::collections::HashMap::new(),
    };

    // Jump host (ProxyJump) chain, stored inline as an array of hop objects.
    // Accepts the legacy `jumpHosts` key as well as `proxyJump`.
    let proxy_jump = settings
        .get("proxyJump")
        .or_else(|| settings.get("jumpHosts"))
        .and_then(|v| serde_json::from_value::<Vec<JumpHostConfig>>(v.clone()).ok())
        .unwrap_or_default();

    SshConfig {
        host: str_field("host"),
        port,
        username: str_field("username"),
        auth_method: str_field("authMethod"),
        password: opt_str("password"),
        key_path: opt_str("keyPath"),
        shell: opt_str("shell"),
        cols,
        rows,
        env,
        enable_x11_forwarding: bool_field("enableX11Forwarding", false),
        x11_untrusted: bool_field("x11Untrusted", crate::config::DEFAULT_X11_UNTRUSTED),
        x11_untrusted_timeout_mins: opt_u32("x11UntrustedTimeoutMins"),
        x11_fallback_forwarding: bool_field("x11FallbackForwarding", false),
        enable_monitoring: opt_bool("enableMonitoring"),
        enable_file_browser: opt_bool("enableFileBrowser"),
        save_password: opt_bool("savePassword"),
        connect_timeout_secs: opt_u64("connectTimeoutSecs"),
        keepalive_interval_secs: opt_u64("keepaliveIntervalSecs"),
        keepalive_max_count: opt_u32("keepaliveMaxCount"),
        proxy_jump,
        forward_agent: bool_field("forwardAgent", false),
        proxy: crate::connection::proxy_settings::parse_proxy_settings(settings),
        remote_command: opt_str("remoteCommand"),
    }
}

#[async_trait::async_trait]
impl ConnectionType for Ssh {
    fn type_id(&self) -> &str {
        "ssh"
    }

    fn display_name(&self) -> &str {
        "SSH"
    }

    fn settings_schema(&self) -> SettingsSchema {
        SettingsSchema {
            groups: vec![
                SettingsGroup {
                    collapsed: false,
                    key: "connection".to_string(),
                    label: "Connection".to_string(),
                    fields: vec![
                        SettingsField {
                            key: "host".to_string(),
                            label: "Host".to_string(),
                            description: None,
                            help_text: None,
                            field_type: FieldType::Text,
                            required: true,
                            default: None,
                            placeholder: example_placeholder("server.example.com"),
                            supports_env_expansion: true,
                            supports_tilde_expansion: false,
                            visible_when: None,
                        },
                        SettingsField {
                            key: "port".to_string(),
                            label: "Port".to_string(),
                            description: None,
                            help_text: None,
                            field_type: FieldType::Port,
                            required: true,
                            default: Some(serde_json::json!(22)),
                            placeholder: None,
                            supports_env_expansion: false,
                            supports_tilde_expansion: false,
                            visible_when: None,
                        },
                        SettingsField {
                            key: "username".to_string(),
                            label: "Username".to_string(),
                            description: None,
                            help_text: None,
                            field_type: FieldType::Text,
                            required: true,
                            default: None,
                            placeholder: example_placeholder("deploy"),
                            supports_env_expansion: true,
                            supports_tilde_expansion: false,
                            visible_when: None,
                        },
                    ],
                },
                SettingsGroup {
                    collapsed: false,
                    key: "authentication".to_string(),
                    label: "Authentication".to_string(),
                    fields: vec![
                        SettingsField {
                            key: "authMethod".to_string(),
                            label: "Method".to_string(),
                            description: None,
                            help_text: None,
                            field_type: FieldType::Select {
                                options: vec![
                                    SelectOption {
                                        value: "key".to_string(),
                                        label: "SSH key".to_string(),
                                        description: None,
                                    },
                                    SelectOption {
                                        value: "password".to_string(),
                                        label: "Password".to_string(),
                                        description: None,
                                    },
                                    SelectOption {
                                        value: "agent".to_string(),
                                        label: "SSH agent".to_string(),
                                        description: None,
                                    },
                                    // OTP / 2FA / PAM challenges answered in an
                                    // in-app prompt (#3371).
                                    SelectOption {
                                        value: keyboard_interactive::AUTH_METHOD_KEYBOARD_INTERACTIVE
                                            .to_string(),
                                        label: "Keyboard-interactive (OTP / 2FA)".to_string(),
                                        description: None,
                                    },
                                ],
                            },
                            required: true,
                            default: Some(serde_json::json!("key")),
                            placeholder: None,
                            supports_env_expansion: false,
                            supports_tilde_expansion: false,
                            visible_when: None,
                        },
                        SettingsField {
                            key: "password".to_string(),
                            label: "Password".to_string(),
                            description: None,
                            help_text: None,
                            field_type: FieldType::Password,
                            required: false,
                            default: None,
                            placeholder: None,
                            supports_env_expansion: true,
                            supports_tilde_expansion: false,
                            visible_when: Some(Condition {
                                field: "authMethod".to_string(),
                                equals: serde_json::json!("password"),
                                ..Default::default()
                            }),
                        },
                        SettingsField {
                            key: "keyPath".to_string(),
                            label: "Key path".to_string(),
                            // What a blank path does, said in the field (#7899).
                            description: Some(default_identities::blank_key_path_hint()),
                            help_text: None,
                            field_type: FieldType::FilePath {
                                kind: FilePathKind::File,
                            },
                            required: false,
                            default: None,
                            placeholder: blank_placeholder("the default keys in ~/.ssh"),
                            supports_env_expansion: true,
                            supports_tilde_expansion: true,
                            visible_when: Some(Condition {
                                field: "authMethod".to_string(),
                                equals: serde_json::json!("key"),
                                ..Default::default()
                            }),
                        },
                        SettingsField {
                            key: save_password::SAVE_PASSWORD_KEY.to_string(),
                            label: save_password::SAVE_PASSWORD_LABEL.to_string(),
                            description: Some(
                                save_password::SAVE_PASSWORD_DESCRIPTION.to_string(),
                            ),
                            // Mode-neutral (#5186): where the secret goes depends on
                            // the credential storage mode, which the frontend knows
                            // and appends (`app/src/utils/credentialStorageCopy.ts`).
                            help_text: Some(concat!(
                                "When enabled, termiHub adds your credentials to saved passwords ",
                                "(Settings ▸ Passwords), so you are not prompted ",
                                "on every connection.\n\n",
                                "For password authentication, the SSH password is saved.\n",
                                "For key authentication, the passphrase protecting your private key is saved ",
                                "(not the key file itself — keys are never stored by termiHub).",
                            ).to_string()),
                            field_type: FieldType::Boolean,
                            required: false,
                            default: Some(serde_json::json!(false)),
                            placeholder: None,
                            supports_env_expansion: false,
                            supports_tilde_expansion: false,
                            visible_when: Some(save_credentials_visible_when()),
                        },
                    ],
                },
                SettingsGroup {
                    // Progressive disclosure: a basic SSH connection
                    // needs only Host/Port/Username + an auth method, so the
                    // Advanced group starts collapsed behind an expander.
                    collapsed: true,
                    key: "advanced".to_string(),
                    label: "Advanced".to_string(),
                    fields: vec![
                        SettingsField {
                            key: "shell".to_string(),
                            label: "Shell".to_string(),
                            description: Some(
                                "Shell to start on the host instead of your login shell".to_string(),
                            ),
                            help_text: Some(concat!(
                                "Runs this shell in place of your account's login shell, like ",
                                "`ssh -t host zsh`: a name is looked up on the host's PATH, and ",
                                "arguments are passed on, so `zsh -l` starts zsh as a login ",
                                "shell.\n\n",
                                "Command marks, environment variables and X11 setup work in ",
                                "bash, zsh, sh and other POSIX shells, fish, PowerShell and ",
                                "cmd.exe. Other shells start without them."
                            ).to_string()),
                            field_type: FieldType::Text,
                            required: false,
                            default: None,
                            // The placeholder says what an empty field does, as
                            // the Docker Shell field's does (#6644, #7460).
                            placeholder: blank_placeholder("login shell"),
                            supports_env_expansion: false,
                            supports_tilde_expansion: false,
                            visible_when: None,
                        },
                        SettingsField {
                            key: "enableX11Forwarding".to_string(),
                            label: "X11 forwarding".to_string(),
                            description: Some(
                                "Forward X11 display from remote to local".to_string(),
                            ),
                            help_text: None,
                            field_type: FieldType::Boolean,
                            required: false,
                            // Off, like OpenSSH's `ForwardX11 no` and like the
                            // parser reads a missing key (#5555).
                            default: Some(serde_json::json!(false)),
                            placeholder: None,
                            supports_env_expansion: false,
                            supports_tilde_expansion: false,
                            visible_when: None,
                        },
                        SettingsField {
                            key: "x11Untrusted".to_string(),
                            label: "Untrusted X11 forwarding".to_string(),
                            description: Some(
                                "Limit what remote programs can do on your screen".to_string(),
                            ),
                            help_text: Some(
                                "Trusted forwarding (off) gives remote programs full access to \
                                 your local display: they can read other windows and see what \
                                 you type, as with ssh -Y.\n\n\
                                 Untrusted forwarding (on) gives them a restricted, short-lived \
                                 key instead, as with ssh -X: new remote windows can open for 20 \
                                 minutes after connecting (change this with the untrusted X11 \
                                 timeout), and some programs may not work fully.\n\n\
                                 It needs an X server with the SECURITY extension, and xauth. \
                                 XQuartz (macOS) and VcXsrv (Windows) lack it, so there X11 \
                                 forwarding stays off with this on, and the connection says \
                                 why."
                                    .to_string(),
                            ),
                            field_type: FieldType::Boolean,
                            required: false,
                            default: Some(serde_json::json!(crate::config::DEFAULT_X11_UNTRUSTED)),
                            placeholder: None,
                            supports_env_expansion: false,
                            supports_tilde_expansion: false,
                            visible_when: Some(Condition {
                                field: "enableX11Forwarding".to_string(),
                                equals: serde_json::json!(true),
                                ..Default::default()
                            }),
                        },
                        SettingsField {
                            key: "x11UntrustedTimeoutMins".to_string(),
                            label: "Untrusted X11 timeout (min)".to_string(),
                            description: Some(
                                "How long after connecting new remote windows can open".to_string(),
                            ),
                            help_text: Some(format!(
                                "With untrusted X11 forwarding, remote programs can open new \
                                 windows only for this many minutes after you connect, like \
                                 ssh's ForwardX11Timeout. Windows that are already open keep \
                                 working. Later, reconnect to open more.\n\n\
                                 Leave empty for the default ({default} minutes). Enter 0 for no \
                                 limit, or up to {max} minutes (one day).",
                                default = crate::config::DEFAULT_X11_UNTRUSTED_TIMEOUT_MINS,
                                max = crate::config::MAX_X11_UNTRUSTED_TIMEOUT_MINS,
                            )),
                            field_type: FieldType::Number {
                                min: Some(0.0),
                                max: Some(f64::from(crate::config::MAX_X11_UNTRUSTED_TIMEOUT_MINS)),
                            },
                            required: false,
                            default: None,
                            placeholder: default_placeholder(
                                crate::config::DEFAULT_X11_UNTRUSTED_TIMEOUT_MINS,
                                Some("minutes"),
                            ),
                            supports_env_expansion: false,
                            supports_tilde_expansion: false,
                            visible_when: Some(Condition {
                                field: "enableX11Forwarding".to_string(),
                                equals: serde_json::json!(true),
                                all_of: vec![Condition {
                                    field: "x11Untrusted".to_string(),
                                    equals: serde_json::json!(true),
                                    ..Default::default()
                                }],
                                ..Default::default()
                            }),
                        },
                        SettingsField {
                            key: "x11FallbackForwarding".to_string(),
                            label: "X11 fallback when the server refuses".to_string(),
                            description: Some(
                                "Forward X11 anyway when the server does not allow it".to_string(),
                            ),
                            help_text: Some(
                                "Off by default. When the SSH server refuses X11 forwarding \
                                 (X11Forwarding no, the OpenSSH default), the session runs \
                                 without X11 and says so.\n\n\
                                 With this on, termiHub forwards X11 anyway: it opens a port \
                                 on the server's localhost and types DISPLAY and a one-off \
                                 cookie into the shell. This overrides the server's setting, \
                                 and the port is reachable by all other users on the server. \
                                 Only programs that present the session's cookie reach your \
                                 screen, and your real cookie never leaves this computer, but \
                                 anyone who can read your shell or its history on the server \
                                 can use the one-off cookie while the session is open. Turn it \
                                 on only for a server you trust."
                                    .to_string(),
                            ),
                            field_type: FieldType::Boolean,
                            required: false,
                            default: Some(serde_json::json!(false)),
                            placeholder: None,
                            supports_env_expansion: false,
                            supports_tilde_expansion: false,
                            visible_when: Some(Condition {
                                field: "enableX11Forwarding".to_string(),
                                equals: serde_json::json!(true),
                                ..Default::default()
                            }),
                        },
                        SettingsField {
                            key: "connectTimeoutSecs".to_string(),
                            label: "Connect timeout (s)".to_string(),
                            description: Some(
                                "Seconds to wait for the connection and SSH handshake before giving up"
                                    .to_string(),
                            ),
                            help_text: Some(format!(
                                "Bounds how long a connection to an unreachable host blocks before \
                                 failing. The budget covers DNS resolution, the TCP connect, and \
                                 the SSH handshake — so a host with slow first-of-the-day DNS \
                                 needs enough headroom here. Leave empty to use the default \
                                 ({DEFAULT_SSH_CONNECT_TIMEOUT_SECS} s)."
                            )),
                            field_type: FieldType::Number {
                                min: Some(1.0),
                                max: Some(300.0),
                            },
                            required: false,
                            default: None,
                            placeholder: default_placeholder(DEFAULT_SSH_CONNECT_TIMEOUT_SECS, Some("s")),
                            supports_env_expansion: false,
                            supports_tilde_expansion: false,
                            visible_when: None,
                        },
                        SettingsField {
                            key: "keepaliveIntervalSecs".to_string(),
                            label: "Keepalive interval (s)".to_string(),
                            description: Some(
                                "Seconds between SSH keepalive probes on an idle connection"
                                    .to_string(),
                            ),
                            help_text: Some(format!(
                                "How often termiHub sends an SSH-level keepalive on an otherwise \
                                 idle session so a half-open link (e.g. a dropped VPN or NAT \
                                 timeout) is detected promptly. Lower it for flaky links that need \
                                 faster drop detection; raise it to reduce traffic on metered \
                                 connections. Leave empty to use the default \
                                 ({DEFAULT_SSH_KEEPALIVE_INTERVAL_SECS} s)."
                            )),
                            field_type: FieldType::Number {
                                min: Some(1.0),
                                max: Some(3600.0),
                            },
                            required: false,
                            default: None,
                            placeholder: default_placeholder(DEFAULT_SSH_KEEPALIVE_INTERVAL_SECS, Some("s")),
                            supports_env_expansion: false,
                            supports_tilde_expansion: false,
                            visible_when: None,
                        },
                        SettingsField {
                            key: "keepaliveMaxCount".to_string(),
                            label: "Max missed keepalives".to_string(),
                            description: Some(
                                "Consecutive unanswered keepalives before the session is dropped"
                                    .to_string(),
                            ),
                            help_text: Some(format!(
                                "After this many keepalive probes go unanswered in a row, termiHub \
                                 tears the SSH session down and reports the link as lost. Combined \
                                 with the keepalive interval this bounds how long a dead link \
                                 lingers before detection (interval x count). Leave empty to use \
                                 the default ({DEFAULT_SSH_KEEPALIVE_MAX_COUNT})."
                            )),
                            field_type: FieldType::Number {
                                min: Some(1.0),
                                max: Some(100.0),
                            },
                            required: false,
                            default: None,
                            placeholder: default_placeholder(DEFAULT_SSH_KEEPALIVE_MAX_COUNT, None),
                            supports_env_expansion: false,
                            supports_tilde_expansion: false,
                            visible_when: None,
                        },
                        SettingsField {
                            help_text: Some(concat!(
                                "These are requested over the SSH channel and, for reliability, ",
                                "also applied by exporting them in the remote shell once it starts.\n\n",
                                "The SSH server only honours the channel request for names listed in ",
                                "its sshd `AcceptEnv` setting (which usually accepts little beyond ",
                                "`LANG`/`LC_*`). The export fallback makes the variables take effect ",
                                "regardless, so it is briefly visible in the terminal at connect time.",
                            ).to_string()),
                            ..shared_fields::environment_variables("env")
                        },
                        SettingsField {
                            key: "initialCommand".to_string(),
                            label: "Initial command".to_string(),
                            description: Some("Command to run after the shell starts".to_string()),
                            help_text: Some(concat!(
                                "Runs once in the remote shell after the first connect, for example ",
                                "`tmux attach` or `cd /srv`. termiHub waits for the shell's prompt ",
                                "(after shell integration has been set up, when enabled) before ",
                                "sending it.\n\n",
                                "It does not run again after an automatic reconnect; use the ",
                                "On-reconnect command for that. Leave empty to run nothing.",
                            ).to_string()),
                            field_type: FieldType::Text,
                            required: false,
                            default: None,
                            placeholder: None,
                            // Literal: the remote shell expands `$VAR` / `~` itself;
                            // host-side expansion would resolve against the local machine.
                            supports_env_expansion: false,
                            supports_tilde_expansion: false,
                            visible_when: None,
                        },
                        SettingsField {
                            key: "shellIntegration".to_string(),
                            label: "Command marks (shell hook)".to_string(),
                            description: Some(
                                "Type a small hook into the remote shell for command marks (OSC 133)"
                                    .to_string(),
                            ),
                            help_text: Some(concat!(
                                "The file browser follows the remote shell's current directory ",
                                "without this: termiHub reads it over a separate channel of the ",
                                "same SSH connection, and nothing is typed into your shell. That ",
                                "needs a Unix host with /proc (Linux) or lsof (macOS, BSD) and a ",
                                "login shell other than PowerShell.\n\n",
                                "On a Windows host (OpenSSH default shell cmd.exe, PowerShell or ",
                                "Git Bash), and with a PowerShell login shell on any host, the file ",
                                "browser follows cd only with this turned on: PowerShell's location ",
                                "(Set-Location) is not the directory the operating system sees, and ",
                                "Windows offers no safe way to read another shell's directory from ",
                                "outside it. For cmd.exe the hook adds the marks to your PROMPT; ",
                                "termiHub erases the typed line from the screen and clears it from ",
                                "the console's command history (Alt+F7), so nothing else changes.\n\n",
                                "Turn this on for command marks — jumping between prompts, ",
                                "selecting or copying a command's output, and the success/failure ",
                                "marker next to each finished command. termiHub first asks the ",
                                "host which login shell it runs, then types a small hook into it ",
                                "once the prompt is up and keeps it off the screen, but the hook ",
                                "stays in the shell: it is in the shell's history, its functions ",
                                "show up in `set`, and PROMPT_COMMAND / precmd and PS1 are extended ",
                                "(bash also gets `shopt -s checkwinsize`). Without the hook, a ",
                                "remote bash 3.2 whose startup files leave `checkwinsize` off ",
                                "keeps its old width after a resize made while a command runs, ",
                                "until the next resize at a prompt; local shells do not have ",
                                "this problem. ",
                                "On a Windows PowerShell host the hook's echo cannot be filtered ",
                                "out, so the screen is cleared once after it, which also clears ",
                                "the login banner. ",
                                "On a PowerShell host the hook leaves one line of setup in ",
                                "PowerShell's history per session: it is saved to PowerShell's ",
                                "history file and comes back with the up arrow. PowerShell saves ",
                                "a typed line before it runs, so the hook cannot keep itself out.\n\n",
                                "Connections saved while this was on by default were switched off ",
                                "once when you updated; turn it back on here if you want it.",
                            ).to_string()),
                            field_type: FieldType::Boolean,
                            required: false,
                            default: Some(serde_json::json!(false)),
                            placeholder: None,
                            supports_env_expansion: false,
                            supports_tilde_expansion: false,
                            visible_when: None,
                        },
                        SettingsField {
                            key: crate::connection::AUTO_RECONNECT_KEY.to_string(),
                            label: "Auto-reconnect".to_string(),
                            description: Some(
                                "Auto-reconnect a dropped link with backoff into the same tab"
                                    .to_string(),
                            ),
                            help_text: Some(concat!(
                                "On by default. For flaky links (cellular, spotty Wi-Fi), termiHub ",
                                "automatically re-establishes a dropped SSH connection with an ",
                                "exponential backoff (up to 10 attempts, pauses of at most 30 s) ",
                                "instead of showing the manual reconnect prompt. ",
                                "It reattaches to the same tab and keeps the local scrollback visible ",
                                "while it retries; a Cancel control lets you stop and browse the ",
                                "scrollback.\n\n",
                                "Without a remote agent, server-side shell state (running commands, a ",
                                "half-typed line, the working directory) is NOT preserved — the ",
                                "reconnect opens a fresh remote shell. Deploy an agent for full ",
                                "session continuity.",
                            ).to_string()),
                            field_type: FieldType::Boolean,
                            required: false,
                            default: Some(serde_json::json!(
                                crate::connection::AUTO_RECONNECT_DEFAULT
                            )),
                            placeholder: None,
                            supports_env_expansion: false,
                            supports_tilde_expansion: false,
                            visible_when: None,
                        },
                        SettingsField {
                            key: "onReconnectCommand".to_string(),
                            label: "On-reconnect command".to_string(),
                            description: Some(
                                "Command to run once after an automatic reconnect"
                                    .to_string(),
                            ),
                            help_text: Some(concat!(
                                "When auto-reconnect re-establishes a dropped SSH connection, ",
                                "termiHub can run a single command in the fresh remote shell to help ",
                                "you recover some server-side context — for example `tmux attach`, ",
                                "`screen -r`, or `cd \"$LAST_DIR\"`.\n\n",
                                "The command runs only after an *automatic* reconnect (never on the ",
                                "first manual connect) and only while Auto-reconnect is enabled. ",
                                "Leave empty to run nothing.",
                            ).to_string()),
                            field_type: FieldType::Text,
                            required: false,
                            default: None,
                            placeholder: example_placeholder("tmux attach"),
                            supports_env_expansion: false,
                            supports_tilde_expansion: false,
                            visible_when: Some(Condition {
                                field: crate::connection::AUTO_RECONNECT_KEY.to_string(),
                                equals: serde_json::json!(true),
                                ..Default::default()
                            }),
                        },
                    ],
                },
                crate::connection::proxy_settings::proxy_settings_group(),
            ],
        }
    }

    fn capabilities(&self) -> Capabilities {
        Capabilities {
            monitoring: true,
            file_browser: true,
            graphical: false,
            resize: true,
            persistent: true,
            terminal: true,
            tunneling: true,
        }
    }

    async fn connect(&mut self, settings: serde_json::Value) -> Result<(), SessionError> {
        self.connect_cancellable(settings, None).await
    }

    async fn connect_cancellable(
        &mut self,
        settings: serde_json::Value,
        cancel: Option<CancellationToken>,
    ) -> Result<(), SessionError> {
        if self.state.is_some() {
            return Err(SessionError::AlreadyExists("Already connected".to_string()));
        }

        // Off unless asked for: the directory is followed without it (#5009).
        let shell_integration = settings
            .get("shellIntegration")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        let config = parse_ssh_settings(&settings);
        let config = config.expand();

        validate_ssh_config(&config)?;

        info!(
            host = %config.host,
            port = config.port,
            user = %config.username,
            "Connecting SSH session"
        );

        self.files_only.send_replace(false);
        let alive = Arc::new(AtomicBool::new(true));
        // With shell integration on, the connector also probes the remote
        // login shell so the setup line below matches it (#4143).
        let handle = self
            .connector
            .open_shell_detecting(&config, alive.clone(), cancel.as_ref(), shell_integration)
            .await?;

        // Created before the reader thread so a refused shell can probe SFTP
        // through the same provider the file browser then uses (#4078).
        let file_browser = Arc::new(SftpFileBrowser::new(config.clone()));

        // Inject the shell-integration (OSC 7 CWD tracking) setup when enabled,
        // in the detected shell's own syntax and line ending — nothing for
        // an undetected shell (#4143). Skipped when the connector
        // already typed it, sequenced with its other setup (#4604). Never for
        // cmd.exe: its hook must be joined at the first prompt so it erases
        // its echo and leaves no history entry, which only the connector's
        // gate does (#5109).
        if shell_integration
            && !handle.integration_typed
            && handle.remote_shell != remote_shell::RemoteShell::Cmd
        {
            match remote_shell::integration_setup_line(handle.remote_shell) {
                Some(cmd) => {
                    if let Err(e) = (handle.write)(cmd.as_bytes()) {
                        debug!("Failed to inject OSC 7 hook: {e}");
                    }
                }
                None => debug!(
                    remote_shell = ?handle.remote_shell,
                    "No shell-integration setup for this remote shell"
                ),
            }
        }

        // Set up the output channel. Its receiver is kept for the first subscriber, so output produced
        // before anyone subscribes waits there instead of being dropped (#4719).
        self.early_output.open(&self.output_tx);

        // Spawn reader thread: `handle.reader` blocks internally until data arrives
        // or the `alive` flag is cleared, so no WouldBlock handling is needed here.
        let mut reader = handle.reader;
        let alive_clone = alive.clone();
        let output_tx_clone = self.output_tx.clone();
        let shell_refused = handle.shell_refused.clone();
        let files_only = self.files_only.clone();
        let probe_browser = file_browser.clone();
        let runtime = tokio::runtime::Handle::try_current().ok();
        let prompt_settle = Arc::new(OutputSettle::new());
        let reader_settle = prompt_settle.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        reader_settle.observe(&buf[..n], std::time::Instant::now());
                        // Clone the sender out of the guard and DROP the lock
                        // BEFORE the blocking send. `blocking_send` parks this
                        // thread under backpressure (full channel), so holding
                        // `output_tx` across it would stall any path that needs
                        // the same lock (teardown clearing the sender, or a
                        // disconnect) behind a reader that is itself blocked —
                        // a lockup where the session can neither drain nor be
                        // torn down. Senders are cheap to clone.
                        let sender = match output_tx_clone.lock() {
                            Ok(guard) => match guard.as_ref() {
                                Some(sender) => sender.clone(),
                                None => break,
                            },
                            Err(_) => break,
                        };
                        // Lock released above; the blocking send below can no
                        // longer stall other holders of `output_tx`.
                        let _ = sender.blocking_send(buf[..n].to_vec());
                    }
                    Err(_) => break,
                }
            }
            alive_clone.store(false, Ordering::SeqCst);
            // A refused shell (#4078): keep the output sender (so the session is
            // not ended) while SFTP is probed; files-only on success, the normal
            // end otherwise.
            if shell_refused.load(Ordering::SeqCst) {
                if let Some(runtime) = runtime {
                    runtime.spawn(settle_refused_shell(
                        probe_browser,
                        files_only,
                        output_tx_clone,
                    ));
                    return;
                }
            }
            end_output(&output_tx_clone);
        });

        // Create monitoring, file browser, and process-manager providers.
        // Monitoring runs on this tab's own connection (#7424): a second login
        // would ask a one-time-code host for a second code.
        self.monitoring_provider = Some(Arc::new(SshMonitoringProvider::new(
            config.clone(),
            handle.session.clone(),
        )));
        self.process_manager = Some(Arc::new(process::ssh_process_manager(
            config.clone(),
            handle.session.clone(),
        )));
        self.file_browser_provider = Some(file_browser);

        self.state = Some(ConnectedState {
            write: handle.write,
            resize: handle.resize,
            _send_eof: handle.send_eof,
            close: handle.close,
            alive,
            _extensions: std::sync::Mutex::new(handle.extensions),
            disconnected: false,
            prompt_settle,
            x11_forwarding: handle.x11_forwarding,
            x11_forwarding_reason: handle.x11_forwarding_reason,
            agent_forwarding: handle.agent_forwarding,
            algorithms: handle.algorithms,
            end_cause: handle.end_cause,
            exit_status: handle.exit_status,
        });

        Ok(())
    }

    async fn disconnect(&mut self) -> Result<(), SessionError> {
        // Clean up monitoring and file browser.
        if let Some(ref monitoring) = self.monitoring_provider {
            let _ = monitoring.unsubscribe().await;
        }
        self.monitoring_provider = None;
        self.file_browser_provider = None;
        self.process_manager = None;
        self.files_only.send_replace(false);

        if let Some(mut state) = self.state.take() {
            // Mark the graceful path so the `Drop` guard on `state` (which runs
            // when it goes out of scope at the end of this block) does not close
            // the channel a second time (double-teardown guard).
            state.disconnected = true;
            state.alive.store(false, Ordering::SeqCst);
            let _ = (state.close)();
            if let Ok(mut guard) = self.output_tx.lock() {
                *guard = None;
            }
            self.early_output.clear();
            debug!("SSH session disconnected");
        }
        Ok(())
    }

    fn is_connected(&self) -> bool {
        self.state
            .as_ref()
            .is_some_and(|s| s.alive.load(Ordering::SeqCst) || self.is_files_only())
    }

    fn end_cause(&self) -> Option<SessionEndCause> {
        self.state.as_ref().and_then(|s| s.end_cause.get())
    }

    /// The remote shell's exit status once it exited on its own (#5801): what
    /// the server's `exit-status` (or `exit-signal`) said. `None` while it
    /// runs, after a deliberate disconnect and after a transport loss.
    fn exit_code(&self) -> Option<i32> {
        self.state.as_ref().and_then(|s| s.exit_status.get())
    }

    fn write(&self, data: &[u8]) -> Result<(), SessionError> {
        let state = self
            .state
            .as_ref()
            .ok_or_else(|| SessionError::NotRunning("Not connected".to_string()))?;
        if self.is_files_only() {
            // No shell to type into. The tab shows the "no shell" panel, so the
            // keystrokes that still reach the hidden terminal are dropped rather
            // than failing every one of them (#4078).
            debug!("{SHELL_UNAVAILABLE}; dropping {} input bytes", data.len());
            return Ok(());
        }
        (state.write)(data)
    }

    /// A tab close while a caller waits for room in the input queue (#7294):
    /// end the shell channel, so the wait sees the session gone at once.
    fn interrupt_io(&self) {
        if let Some(state) = self.state.as_ref() {
            let _ = (state.close)();
        }
    }

    fn resize(&self, cols: u16, rows: u16) -> Result<(), SessionError> {
        let state = self
            .state
            .as_ref()
            .ok_or_else(|| SessionError::NotRunning("Not connected".to_string()))?;
        if self.is_files_only() {
            // No PTY to resize; the terminal view is hidden behind the panel.
            return Ok(());
        }
        (state.resize)(cols, rows)
    }

    fn subscribe_output(&self) -> OutputReceiver {
        self.early_output.subscribe(&self.output_tx)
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

    fn prompt_probe(&self) -> Option<PromptProbe> {
        let settle = self.state.as_ref()?.prompt_settle.clone();
        Some(Arc::new(move || {
            settle.is_settled(std::time::Instant::now())
        }))
    }

    fn files_only_watch(&self) -> Option<tokio::sync::watch::Receiver<bool>> {
        Some(self.files_only.subscribe())
    }

    fn x11_forwarding(&self) -> Option<crate::connection::X11ForwardingMode> {
        self.state.as_ref()?.x11_forwarding
    }

    fn x11_forwarding_reason(&self) -> Option<crate::connection::X11ForwardingReason> {
        self.state.as_ref()?.x11_forwarding_reason
    }

    fn ssh_agent_forwarding(&self) -> Option<crate::connection::SshAgentForwarding> {
        self.state.as_ref()?.agent_forwarding
    }

    async fn ssh_algorithms(&self) -> Option<crate::connection::SshNegotiatedAlgorithms> {
        self.state.as_ref()?.algorithms.clone()
    }
}

/// Drop the output sender so the session manager's pump sees EOF and ends the
/// session. Without this its receiver would wait forever, because the
/// `Arc<Mutex<Option<Sender>>>` keeps the sender alive after the reader thread
/// exits (mirrors the `local_shell.rs` pattern).
fn end_output(output_tx: &Mutex<Option<OutputSender>>) {
    if let Ok(mut guard) = output_tx.lock() {
        *guard = None;
    }
}

/// Settle a session whose shell the host refused (#4078): probe SFTP and, when
/// it works, mark the session files-only and keep it up (the output sender stays
/// in place, so the session is not ended); otherwise end it as before.
async fn settle_refused_shell<B: SftpProbe>(
    browser: Arc<B>,
    files_only: Arc<tokio::sync::watch::Sender<bool>>,
    output_tx: Arc<Mutex<Option<OutputSender>>>,
) {
    match tokio::time::timeout(FILES_ONLY_PROBE_TIMEOUT, browser.probe()).await {
        Ok(Ok(())) => {
            info!("SSH shell refused but SFTP works; keeping the session files-only");
            files_only.send_replace(true);
        }
        Ok(Err(e)) => {
            info!("SSH shell refused and SFTP is unavailable ({e}); ending the session");
            end_output(&output_tx);
        }
        Err(_) => {
            info!("SSH shell refused and the SFTP probe timed out; ending the session");
            end_output(&output_tx);
        }
    }
}

/// The SFTP reachability check behind files-only detection (#4078). A trait so
/// the settle logic is unit-testable without a server.
trait SftpProbe: Send + Sync + 'static {
    fn probe(&self) -> impl std::future::Future<Output = Result<(), String>> + Send;
}

impl SftpProbe for SftpFileBrowser {
    async fn probe(&self) -> Result<(), String> {
        self.connect().await.map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::connection::validate_settings;

    // ── MockSshConnector ───────────────────────────────────────────────

    use connector::{SshConnector, SshShellHandle};
    use std::time::Duration;

    struct MockSshConnector {
        should_fail: bool,
        /// When set, the shell reader streams data continuously (never idle) so
        /// the output channel fills and the reader parks in `blocking_send` —
        /// used by the lock-release regression test.
        flood: bool,
        /// When set, the shell ends at once flagged as refused by the host
        /// (#4078), as an SFTP-only host's shell does.
        refuse: bool,
        write_log: Arc<Mutex<Vec<Vec<u8>>>>,
        resize_log: Arc<Mutex<Vec<(u16, u16)>>>,
        /// PTY size `(cols, rows)` of the config the last `open_shell` got.
        opened_size: Arc<Mutex<Option<(u16, u16)>>>,
        /// The login shell a remote-shell probe "detects" (#4143).
        remote_shell: remote_shell::RemoteShell,
        /// The `detect_remote_shell` flag of the last `open_shell_detecting`.
        detect_requested: Arc<Mutex<Option<bool>>>,
        /// Reported as [`SshShellHandle::integration_typed`] (#4604).
        integration_typed: bool,
        /// When set, the shell prints each chunk after its delay (#5029).
        script: Option<Vec<(Duration, &'static [u8])>>,
        /// Reported as [`SshShellHandle::x11_forwarding`] (#5586).
        x11_forwarding: Option<crate::connection::X11ForwardingMode>,
        /// Reported as [`SshShellHandle::x11_forwarding_reason`] (#5601).
        x11_forwarding_reason: Option<crate::connection::X11ForwardingReason>,
        /// Reported as [`SshShellHandle::agent_forwarding`] (#6966).
        agent_forwarding: Option<crate::connection::SshAgentForwarding>,
        /// Reported as [`SshShellHandle::algorithms`] (#5896).
        algorithms: Option<crate::connection::SshNegotiatedAlgorithms>,
        /// Pre-recorded in [`SshShellHandle::end_cause`] (#5696).
        end_cause: Option<SessionEndCause>,
        /// Pre-recorded in [`SshShellHandle::exit_status`] (#5801).
        exit_status: Option<i32>,
    }

    impl MockSshConnector {
        fn new() -> Self {
            Self {
                should_fail: false,
                flood: false,
                refuse: false,
                write_log: Arc::new(Mutex::new(Vec::new())),
                resize_log: Arc::new(Mutex::new(Vec::new())),
                opened_size: Arc::new(Mutex::new(None)),
                remote_shell: remote_shell::RemoteShell::Posix,
                detect_requested: Arc::new(Mutex::new(None)),
                integration_typed: false,
                script: None,
                x11_forwarding: None,
                x11_forwarding_reason: None,
                agent_forwarding: None,
                algorithms: None,
                end_cause: None,
                exit_status: None,
            }
        }

        fn failing() -> Self {
            Self {
                should_fail: true,
                flood: false,
                refuse: false,
                write_log: Arc::new(Mutex::new(Vec::new())),
                resize_log: Arc::new(Mutex::new(Vec::new())),
                opened_size: Arc::new(Mutex::new(None)),
                remote_shell: remote_shell::RemoteShell::Posix,
                detect_requested: Arc::new(Mutex::new(None)),
                integration_typed: false,
                script: None,
                x11_forwarding: None,
                x11_forwarding_reason: None,
                agent_forwarding: None,
                algorithms: None,
                end_cause: None,
                exit_status: None,
            }
        }

        /// Reader streams data continuously so the output channel fills up.
        fn flooding() -> Self {
            Self {
                should_fail: false,
                flood: true,
                refuse: false,
                write_log: Arc::new(Mutex::new(Vec::new())),
                resize_log: Arc::new(Mutex::new(Vec::new())),
                opened_size: Arc::new(Mutex::new(None)),
                remote_shell: remote_shell::RemoteShell::Posix,
                detect_requested: Arc::new(Mutex::new(None)),
                integration_typed: false,
                script: None,
                x11_forwarding: None,
                x11_forwarding_reason: None,
                agent_forwarding: None,
                algorithms: None,
                end_cause: None,
                exit_status: None,
            }
        }

        /// The host refuses the shell (#4078): the reader returns EOF at once
        /// with the refusal flag already set.
        fn refusing() -> Self {
            Self {
                refuse: true,
                ..Self::new()
            }
        }

        /// A host whose login shell the probe reports as `shell` (#4143).
        fn with_shell(shell: remote_shell::RemoteShell) -> Self {
            Self {
                remote_shell: shell,
                ..Self::new()
            }
        }
    }

    #[async_trait::async_trait]
    impl SshConnector for MockSshConnector {
        async fn open_shell_detecting(
            &self,
            config: &SshConfig,
            alive: Arc<AtomicBool>,
            cancel: Option<&CancellationToken>,
            detect_remote_shell: bool,
        ) -> Result<SshShellHandle, SessionError> {
            *self.detect_requested.lock().unwrap() = Some(detect_remote_shell);
            let mut handle = self.open_shell(config, alive, cancel).await?;
            if !detect_remote_shell {
                handle.remote_shell = remote_shell::RemoteShell::Unknown;
            }
            Ok(handle)
        }

        async fn open_shell(
            &self,
            config: &SshConfig,
            alive: Arc<AtomicBool>,
            cancel: Option<&CancellationToken>,
        ) -> Result<SshShellHandle, SessionError> {
            *self.opened_size.lock().unwrap() = Some((config.cols, config.rows));
            // Honour a token that is already cancelled so the cancellation wiring
            // (connect_cancellable → open_shell) can be unit-tested without a server.
            if cancel.is_some_and(|t| t.is_cancelled()) {
                return Err(SessionError::SpawnFailed(
                    "mock: connect cancelled".to_string(),
                ));
            }
            if self.should_fail {
                return Err(SessionError::SpawnFailed(
                    "mock: connection refused".to_string(),
                ));
            }
            let write_log = self.write_log.clone();
            let resize_log = self.resize_log.clone();
            let alive_for_reader = alive.clone();
            let alive_for_close = alive.clone();
            let shell_refused = Arc::new(AtomicBool::new(self.refuse));
            if self.refuse {
                alive.store(false, Ordering::SeqCst);
            }
            let reader: Box<dyn Read + Send> = if self.flood {
                Box::new(FloodingReader {
                    alive: alive_for_reader,
                })
            } else if let Some(script) = &self.script {
                Box::new(ScriptedReader {
                    chunks: script.iter().copied().collect(),
                    alive: alive_for_reader,
                })
            } else {
                Box::new(MockReader {
                    alive: alive_for_reader,
                })
            };
            Ok(SshShellHandle {
                reader,
                write: Arc::new(move |data: &[u8]| {
                    write_log.lock().unwrap().push(data.to_vec());
                    Ok(())
                }),
                resize: Arc::new(move |cols, rows| {
                    resize_log.lock().unwrap().push((cols, rows));
                    Ok(())
                }),
                set_blocking: Arc::new(|_| {}),
                send_eof: Arc::new(|| Ok(())),
                close: Arc::new(move || {
                    alive_for_close.store(false, Ordering::SeqCst);
                    Ok(())
                }),
                extensions: Vec::new(),
                shell_refused,
                remote_shell: self.remote_shell,
                integration_typed: self.integration_typed,
                x11_forwarding: self.x11_forwarding,
                x11_forwarding_reason: self.x11_forwarding_reason,
                agent_forwarding: self.agent_forwarding,
                algorithms: self.algorithms.clone(),
                end_cause: {
                    let slot = crate::connection::EndCauseSlot::new();
                    if let Some(cause) = self.end_cause {
                        slot.record(cause);
                    }
                    slot
                },
                exit_status: {
                    let slot = shell_exit::ShellExitSlot::new();
                    if let Some(status) = self.exit_status {
                        slot.record(status);
                    }
                    slot
                },
                session: None,
            })
        }
    }

    /// Prints each chunk after its delay, then behaves as [`MockReader`].
    struct ScriptedReader {
        chunks: std::collections::VecDeque<(Duration, &'static [u8])>,
        alive: Arc<AtomicBool>,
    }

    impl Read for ScriptedReader {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            if let Some((delay, data)) = self.chunks.pop_front() {
                std::thread::sleep(delay);
                buf[..data.len()].copy_from_slice(data);
                return Ok(data.len());
            }
            MockReader {
                alive: self.alive.clone(),
            }
            .read(buf)
        }
    }

    /// Blocks until `alive` is cleared, then returns EOF — mirrors `RusshShellReader`.
    struct MockReader {
        alive: Arc<AtomicBool>,
    }

    impl Read for MockReader {
        fn read(&mut self, _buf: &mut [u8]) -> std::io::Result<usize> {
            while self.alive.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(5));
            }
            Ok(0)
        }
    }

    /// Streams a chunk of data on every `read` while `alive`, then returns EOF.
    /// Used to drive the output channel to a full/backpressured state so the
    /// reader thread parks in `blocking_send` (regression test).
    struct FloodingReader {
        alive: Arc<AtomicBool>,
    }

    impl Read for FloodingReader {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            if !self.alive.load(Ordering::SeqCst) {
                return Ok(0);
            }
            // A small pause keeps the loop from spinning the CPU while still
            // producing data far faster than an (absent) consumer drains it.
            std::thread::sleep(Duration::from_millis(1));
            let n = buf.len().min(64);
            for b in buf.iter_mut().take(n) {
                *b = b'x';
            }
            Ok(n)
        }
    }

    // ── Original unit tests (no real connection) ───────────────────────

    #[test]
    fn type_id() {
        let ssh = Ssh::new();
        assert_eq!(ssh.type_id(), "ssh");
    }

    #[test]
    fn display_name() {
        let ssh = Ssh::new();
        assert_eq!(ssh.display_name(), "SSH");
    }

    #[test]
    fn capabilities() {
        let ssh = Ssh::new();
        let caps = ssh.capabilities();
        assert!(caps.resize);
        assert!(caps.monitoring);
        assert!(caps.file_browser);
        assert!(caps.persistent);
    }

    #[test]
    fn not_connected_initially() {
        let ssh = Ssh::new();
        assert!(!ssh.is_connected());
    }

    #[test]
    fn default_creates_disconnected() {
        let ssh = Ssh::default();
        assert!(!ssh.is_connected());
    }

    #[test]
    fn write_when_disconnected_errors() {
        let ssh = Ssh::new();
        let result = ssh.write(b"hello");
        assert!(result.is_err());
    }

    #[test]
    fn resize_when_disconnected_errors() {
        let ssh = Ssh::new();
        let result = ssh.resize(80, 24);
        assert!(result.is_err());
    }

    #[test]
    fn monitoring_none_when_disconnected() {
        let ssh = Ssh::new();
        assert!(ssh.monitoring().is_none());
    }

    #[test]
    fn file_browser_none_when_disconnected() {
        let ssh = Ssh::new();
        assert!(ssh.file_browser().is_none());
        assert!(ssh.file_browser_handle().is_none());
    }

    // --- Schema tests ---

    #[test]
    fn schema_has_four_groups() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        assert_eq!(schema.groups.len(), 4);
        assert_eq!(schema.groups[0].key, "connection");
        assert_eq!(schema.groups[1].key, "authentication");
        assert_eq!(schema.groups[2].key, "advanced");
        // Outbound proxy (#4867), collapsed like Advanced.
        assert_eq!(schema.groups[3].key, "proxy");
        assert!(schema.groups[3].collapsed, "proxy must be collapsed");
    }

    /// Progressive disclosure: the Advanced (and Proxy) groups are
    /// collapsed by default; the essential Connection and Authentication groups
    /// stay open.
    #[test]
    fn schema_only_advanced_and_proxy_groups_are_collapsed_by_default() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        assert!(!schema.groups[0].collapsed, "connection must be expanded");
        assert!(
            !schema.groups[1].collapsed,
            "authentication must be expanded"
        );
        assert!(schema.groups[2].collapsed, "advanced must be collapsed");
    }

    /// The `collapsed` flag serializes to camelCase and is omitted when false,
    /// so groups that don't opt in stay off the wire and other connection types
    /// are unaffected.
    #[test]
    fn schema_collapsed_flag_serialization() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let json = serde_json::to_value(&schema).expect("serialize schema");
        let groups = json["groups"].as_array().expect("groups array");
        // Expanded groups omit the field entirely.
        assert!(groups[0].get("collapsed").is_none());
        assert!(groups[1].get("collapsed").is_none());
        // The collapsed Advanced group carries `collapsed: true`.
        assert_eq!(groups[2]["collapsed"], serde_json::json!(true));
    }

    #[test]
    fn schema_connection_group_fields() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let group = &schema.groups[0];
        let keys: Vec<&str> = group.fields.iter().map(|f| f.key.as_str()).collect();
        assert_eq!(keys, vec!["host", "port", "username"]);
    }

    #[test]
    fn schema_authentication_group_fields() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let group = &schema.groups[1];
        let keys: Vec<&str> = group.fields.iter().map(|f| f.key.as_str()).collect();
        assert_eq!(
            keys,
            vec!["authMethod", "password", "keyPath", "savePassword"]
        );
    }

    /// #8887: "Save credentials" shows only for the auth methods with a secret
    /// to store (password, key passphrase), never for SSH agent or
    /// keyboard-interactive auth.
    #[test]
    fn save_credentials_visible_only_for_secret_auth_methods() {
        use crate::connection::schema_defaults::is_field_visible;
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let field = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == crate::connection::SAVE_PASSWORD_KEY)
            .expect("savePassword field");
        let shown = |method: &str| {
            let mut settings = serde_json::Map::new();
            settings.insert("authMethod".to_string(), serde_json::json!(method));
            settings.insert("savePassword".to_string(), serde_json::json!(true));
            is_field_visible(field, &settings)
        };
        assert!(shown("password"));
        assert!(shown("key"));
        assert!(!shown("agent"));
        assert!(!shown(
            keyboard_interactive::AUTH_METHOD_KEYBOARD_INTERACTIVE
        ));
    }

    /// #5186: the save-credentials help is mode-neutral — the frontend appends
    /// the storage-mode paragraph, so the schema must not assume a master
    /// password vault (wrong in the default None mode and for OS Keychain).
    #[test]
    fn save_password_help_is_storage_mode_neutral() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let field = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == crate::connection::SAVE_PASSWORD_KEY)
            .expect("the save-credentials field");
        let help = field.help_text.as_deref().expect("help text");
        let lower = help.to_lowercase();
        for banned in ["master password", "vault", "aes-256", "keychain"] {
            assert!(!lower.contains(banned), "{banned:?} in {help:?}");
        }
        assert!(help.contains("Settings ▸ Passwords"), "{help:?}");
        assert!(
            help.contains("passphrase protecting your private key"),
            "{help:?}"
        );
    }

    /// #8300: the save switch carries the one label and description every
    /// connection type shares.
    #[test]
    fn save_switch_uses_shared_label() {
        let schema = Ssh::new().settings_schema();
        let field = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == save_password::SAVE_PASSWORD_KEY)
            .expect("the save-credentials field");
        assert_eq!(field.label, save_password::SAVE_PASSWORD_LABEL);
        assert_eq!(
            field.description.as_deref(),
            Some(save_password::SAVE_PASSWORD_DESCRIPTION)
        );
    }

    /// #5028: the hook's help says which hosts are followed without it, and
    /// that a PowerShell login shell is not.
    #[test]
    fn shell_hook_help_explains_which_hosts_need_it_for_cwd_following() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let field = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == "shellIntegration")
            .expect("the shell hook field");
        let help = field.help_text.as_deref().expect("help text");
        for needle in [
            "On a Windows host",
            "PowerShell login shell",
            "Set-Location",
            "cmd.exe, PowerShell or",
            "command history (Alt+F7)",
        ] {
            assert!(help.contains(needle), "{needle:?} missing from {help:?}");
        }
    }

    /// #5127: the maintainer accepted the one setup line per session that the
    /// typed hook leaves in PowerShell's history; the help must say so.
    #[test]
    fn shell_hook_help_says_powershell_keeps_one_history_line_per_session() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let field = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == "shellIntegration")
            .expect("the shell hook field");
        let help = field.help_text.as_deref().expect("help text");
        for needle in [
            "On a PowerShell host the hook leaves one line of setup in",
            "PowerShell's history per session",
            "history file",
            "up arrow",
        ] {
            assert!(help.contains(needle), "{needle:?} missing from {help:?}");
        }
    }

    #[test]
    fn schema_advanced_group_fields() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let group = &schema.groups[2];
        let keys: Vec<&str> = group.fields.iter().map(|f| f.key.as_str()).collect();
        assert_eq!(
            keys,
            vec![
                "shell",
                "enableX11Forwarding",
                "x11Untrusted",
                "x11UntrustedTimeoutMins",
                "x11FallbackForwarding",
                "connectTimeoutSecs",
                "keepaliveIntervalSecs",
                "keepaliveMaxCount",
                "env",
                "initialCommand",
                "shellIntegration",
                "autoReconnect",
                "onReconnectCommand"
            ]
        );
    }

    #[test]
    fn schema_auto_reconnect_is_unified_and_defaults_on() {
        // SSH shares the graphical `autoReconnect` key, label and
        // default-on policy (it was `resilientReconnect`, default off).
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let field = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == crate::connection::AUTO_RECONNECT_KEY)
            .expect("autoReconnect field present");
        assert_eq!(field.label, "Auto-reconnect");
        assert_eq!(field.default, Some(serde_json::json!(true)));
        assert!(matches!(field.field_type, FieldType::Boolean));
        assert!(!schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .any(|f| f.key == crate::connection::LEGACY_RESILIENT_RECONNECT_KEY));
    }

    #[test]
    fn schema_has_initial_command() {
        // #4866: parity with local shell / WSL — same key, label and wording,
        // always visible (not gated on auto-reconnect like onReconnectCommand).
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let field = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == "initialCommand")
            .expect("initialCommand field present");
        assert_eq!(field.label, "Initial command");
        assert_eq!(
            field.description.as_deref(),
            Some("Command to run after the shell starts")
        );
        assert!(matches!(field.field_type, FieldType::Text));
        assert!(!field.required);
        assert!(field.visible_when.is_none());
        assert!(!field.supports_env_expansion);
    }

    #[test]
    fn schema_shell_field_says_what_it_runs_and_what_empty_means() {
        // #7460: the field picks the shell the tab runs; empty is the login shell.
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let field = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == "shell")
            .expect("shell field present");
        assert_eq!(
            field.description.as_deref(),
            Some("Shell to start on the host instead of your login shell")
        );
        let help = field.help_text.as_deref().expect("shell help text");
        for needle in [
            "login shell",
            "zsh -l",
            "PATH",
            "Other shells start without",
        ] {
            assert!(help.contains(needle), "{needle:?} missing from {help:?}");
        }
        assert_eq!(field.placeholder.as_deref(), Some("Blank: login shell"));
        assert!(!field.supports_env_expansion);
    }

    #[test]
    fn schema_on_reconnect_command_is_gated_on_auto_reconnect() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let group = &schema.groups[2];
        let field = group
            .fields
            .iter()
            .find(|f| f.key == "onReconnectCommand")
            .expect("onReconnectCommand field present");
        let condition = field
            .visible_when
            .as_ref()
            .expect("onReconnectCommand is conditionally visible");
        assert_eq!(condition.field, "autoReconnect");
        assert_eq!(condition.equals, serde_json::json!(true));
    }

    #[test]
    fn parse_ssh_settings_reads_connect_timeout() {
        let settings = serde_json::json!({
            "host": "h",
            "username": "u",
            "authMethod": "password",
            "connectTimeoutSecs": 5,
        });
        let config = parse_ssh_settings(&settings);
        assert_eq!(config.connect_timeout_secs, Some(5));
    }

    #[test]
    fn parse_ssh_settings_reads_keepalive_settings() {
        let settings = serde_json::json!({
            "host": "h",
            "username": "u",
            "authMethod": "password",
            "keepaliveIntervalSecs": 15,
            "keepaliveMaxCount": 5,
        });
        let config = parse_ssh_settings(&settings);
        assert_eq!(config.keepalive_interval_secs, Some(15));
        assert_eq!(config.keepalive_max_count, Some(5));
        // The configured values drive the effective keepalive behaviour.
        assert_eq!(
            config.keepalive_interval(),
            std::time::Duration::from_secs(15)
        );
        assert_eq!(config.keepalive_max_count(), 5);
    }

    #[test]
    fn parse_ssh_settings_keepalive_settings_accept_string_numbers() {
        // The dynamic form may serialize number fields as strings.
        let settings = serde_json::json!({
            "host": "h",
            "username": "u",
            "authMethod": "password",
            "keepaliveIntervalSecs": "20",
            "keepaliveMaxCount": "4",
        });
        let config = parse_ssh_settings(&settings);
        assert_eq!(config.keepalive_interval_secs, Some(20));
        assert_eq!(config.keepalive_max_count, Some(4));
    }

    #[test]
    fn parse_ssh_settings_keepalive_defaults_to_none_and_historical_values() {
        let settings = serde_json::json!({
            "host": "h",
            "username": "u",
            "authMethod": "password",
        });
        let config = parse_ssh_settings(&settings);
        // Absent fields parse to None so existing connections are byte-stable...
        assert_eq!(config.keepalive_interval_secs, None);
        assert_eq!(config.keepalive_max_count, None);
        // ...and the effective values fall back to the historical 30 s / 3.
        assert_eq!(
            config.keepalive_interval(),
            std::time::Duration::from_secs(30)
        );
        assert_eq!(config.keepalive_max_count(), 3);
    }

    #[test]
    fn parse_ssh_settings_reads_proxy_jump() {
        let settings = serde_json::json!({
            "host": "target.internal",
            "username": "deploy",
            "authMethod": "key",
            "proxyJump": [
                {
                    "host": "bastion.example.com",
                    "port": 2222,
                    "username": "admin",
                    "authMethod": "key",
                    "keyPath": "~/.ssh/bastion",
                    "connectTimeoutSecs": 45
                }
            ],
        });
        let config = parse_ssh_settings(&settings);
        assert_eq!(config.proxy_jump.len(), 1);
        assert_eq!(config.proxy_jump[0].host, "bastion.example.com");
        assert_eq!(config.proxy_jump[0].port, 2222);
        // The per-hop connect timeout (#951) round-trips through settings parsing.
        assert_eq!(config.proxy_jump[0].connect_timeout_secs, Some(45));
    }

    #[test]
    fn parse_ssh_settings_proxy_jump_defaults_empty() {
        let settings = serde_json::json!({
            "host": "h",
            "username": "u",
            "authMethod": "password",
        });
        let config = parse_ssh_settings(&settings);
        assert!(config.proxy_jump.is_empty());
        // No outbound proxy unless one is configured (#4867).
        assert!(config.proxy.is_none());
    }

    #[test]
    fn parse_ssh_settings_reads_outbound_proxy() {
        let settings = serde_json::json!({
            "host": "h",
            "username": "u",
            "authMethod": "agent",
            "proxyType": "socks5",
            "proxyHost": "proxy.corp",
            "proxyPort": 1081,
            "proxyUsername": "alice",
            "proxyPassword": "pw",
        });
        let proxy = parse_ssh_settings(&settings).proxy.expect("proxy");
        assert_eq!(proxy.proxy_type, crate::config::SshProxyType::Socks5);
        assert_eq!(proxy.host, "proxy.corp");
        assert_eq!(proxy.port, 1081);
        assert_eq!(proxy.username.as_deref(), Some("alice"));
        assert_eq!(proxy.password.as_deref(), Some("pw"));
    }

    #[test]
    fn parse_ssh_settings_connect_timeout_defaults_to_none() {
        let settings = serde_json::json!({
            "host": "h",
            "username": "u",
            "authMethod": "password",
        });
        let config = parse_ssh_settings(&settings);
        assert_eq!(config.connect_timeout_secs, None);
    }

    #[test]
    fn parse_ssh_settings_reads_env_as_list_or_map() {
        // The form's key/value list — an empty one is what a saved SSH
        // connection carries by default (schema_defaults), and must parse.
        let list = serde_json::json!({
            "host": "h", "username": "u", "authMethod": "key",
            "env": [{"key": "FOO", "value": "bar"}, {"value": "no-key"}],
        });
        let config = parse_ssh_settings(&list);
        assert_eq!(config.env.len(), 1);
        assert_eq!(config.env.get("FOO").map(String::as_str), Some("bar"));
        let empty = serde_json::json!({"host": "h", "username": "u", "env": []});
        assert!(parse_ssh_settings(&empty).env.is_empty());
        // The serialized SshConfig map shape.
        let map = serde_json::json!({"host": "h", "username": "u", "env": {"A": "1"}});
        assert_eq!(
            parse_ssh_settings(&map).env.get("A").map(String::as_str),
            Some("1")
        );
    }

    #[test]
    fn schema_host_field_properties() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let host = schema.groups[0]
            .fields
            .iter()
            .find(|f| f.key == "host")
            .unwrap();
        assert!(host.required);
        assert!(host.supports_env_expansion);
        assert!(!host.supports_tilde_expansion);
        assert!(matches!(host.field_type, FieldType::Text));
    }

    #[test]
    fn schema_port_field_properties() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let port = schema.groups[0]
            .fields
            .iter()
            .find(|f| f.key == "port")
            .unwrap();
        assert!(port.required);
        assert!(matches!(port.field_type, FieldType::Port));
        assert_eq!(port.default, Some(serde_json::json!(22)));
    }

    #[test]
    fn schema_auth_method_is_select() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let auth = schema.groups[1]
            .fields
            .iter()
            .find(|f| f.key == "authMethod")
            .unwrap();
        assert!(auth.required);
        if let FieldType::Select { ref options } = auth.field_type {
            assert_eq!(options.len(), 4);
            let values: Vec<&str> = options.iter().map(|o| o.value.as_str()).collect();
            assert!(values.contains(&"key"));
            assert!(values.contains(&"password"));
            assert!(values.contains(&"agent"));
            // OTP / 2FA via the in-app prompt (#3371).
            assert!(values.contains(&"keyboard-interactive"));
        } else {
            panic!("expected Select field type");
        }
    }

    #[test]
    fn schema_password_conditional_visibility() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let password = schema.groups[1]
            .fields
            .iter()
            .find(|f| f.key == "password")
            .unwrap();
        let cond = password.visible_when.as_ref().unwrap();
        assert_eq!(cond.field, "authMethod");
        assert_eq!(cond.equals, serde_json::json!("password"));
    }

    #[test]
    fn schema_key_path_conditional_visibility() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let key_path = schema.groups[1]
            .fields
            .iter()
            .find(|f| f.key == "keyPath")
            .unwrap();
        let cond = key_path.visible_when.as_ref().unwrap();
        assert_eq!(cond.field, "authMethod");
        assert_eq!(cond.equals, serde_json::json!("key"));
        assert!(key_path.supports_tilde_expansion);
        assert!(matches!(
            key_path.field_type,
            FieldType::FilePath {
                kind: FilePathKind::File
            }
        ));
    }

    /// The Key path says what a blank path does (#7899).
    #[test]
    fn schema_key_path_says_what_blank_does() {
        let schema = Ssh::new().settings_schema();
        let key_path = schema.groups[1]
            .fields
            .iter()
            .find(|f| f.key == "keyPath")
            .unwrap();
        assert_eq!(
            key_path.description.as_deref(),
            Some(
                "Leave blank to try ~/.ssh/id_rsa, ~/.ssh/id_ecdsa and ~/.ssh/id_ed25519 \
                 in turn, as ssh does."
            )
        );
        assert_eq!(
            key_path.placeholder.as_deref(),
            Some("Blank: the default keys in ~/.ssh")
        );
    }

    #[test]
    fn schema_x11_is_boolean() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let x11 = schema.groups[2]
            .fields
            .iter()
            .find(|f| f.key == "enableX11Forwarding")
            .unwrap();
        assert!(matches!(x11.field_type, FieldType::Boolean));
        // Off, as the config parser reads a missing key and as OpenSSH's
        // `ForwardX11 no` (#5555).
        assert_eq!(x11.default, Some(serde_json::json!(false)));
    }

    #[test]
    fn schema_env_is_key_value_list() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let env = schema.groups[2]
            .fields
            .iter()
            .find(|f| f.key == "env")
            .unwrap();
        assert!(matches!(env.field_type, FieldType::KeyValueList));
    }

    // --- Environment-variable export fallback (AcceptEnv) tests ---

    // --- Settings validation tests ---

    #[test]
    fn validation_missing_host_fails() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let settings = serde_json::json!({
            "port": 22,
            "username": "user",
            "authMethod": "password",
        });
        let errors = validate_settings(&schema, &settings);
        assert!(!errors.is_empty());
        assert!(errors.iter().any(|e| e.field == "host"));
    }

    #[test]
    fn validation_missing_username_fails() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let settings = serde_json::json!({
            "host": "example.com",
            "port": 22,
            "authMethod": "password",
        });
        let errors = validate_settings(&schema, &settings);
        assert!(!errors.is_empty());
        assert!(errors.iter().any(|e| e.field == "username"));
    }

    #[test]
    fn validation_valid_password_auth() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let settings = serde_json::json!({
            "host": "example.com",
            "port": 22,
            "username": "admin",
            "authMethod": "password",
            "password": "secret",
        });
        let errors = validate_settings(&schema, &settings);
        assert!(errors.is_empty(), "errors: {errors:?}");
    }

    #[test]
    fn validation_valid_key_auth() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let settings = serde_json::json!({
            "host": "example.com",
            "port": 22,
            "username": "admin",
            "authMethod": "key",
            "keyPath": "~/.ssh/id_rsa",
        });
        let errors = validate_settings(&schema, &settings);
        assert!(errors.is_empty(), "errors: {errors:?}");
    }

    #[test]
    fn validation_valid_agent_auth() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let settings = serde_json::json!({
            "host": "example.com",
            "port": 22,
            "username": "admin",
            "authMethod": "agent",
        });
        let errors = validate_settings(&schema, &settings);
        assert!(errors.is_empty(), "errors: {errors:?}");
    }

    #[test]
    fn validation_key_auth_hides_password() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        // When authMethod=key, password field is hidden, so no error even if missing.
        let settings = serde_json::json!({
            "host": "example.com",
            "port": 22,
            "username": "admin",
            "authMethod": "key",
        });
        let errors = validate_settings(&schema, &settings);
        assert!(
            !errors.iter().any(|e| e.field == "password"),
            "password should be hidden: {errors:?}"
        );
    }

    #[test]
    fn validation_invalid_auth_method() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let settings = serde_json::json!({
            "host": "example.com",
            "port": 22,
            "username": "admin",
            "authMethod": "token",
        });
        let errors = validate_settings(&schema, &settings);
        assert!(errors.iter().any(|e| e.field == "authMethod"));
    }

    #[test]
    fn validation_valid_with_advanced_settings() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let settings = serde_json::json!({
            "host": "example.com",
            "port": 2222,
            "username": "admin",
            "authMethod": "agent",
            "shell": "/bin/bash",
            "enableX11Forwarding": true,
            "env": [
                {"key": "LANG", "value": "en_US.UTF-8"}
            ],
        });
        let errors = validate_settings(&schema, &settings);
        assert!(errors.is_empty(), "errors: {errors:?}");
    }

    #[test]
    fn schema_x11_untrusted_shows_only_with_x11_and_uses_the_one_default() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let field = schema.groups[2]
            .fields
            .iter()
            .find(|f| f.key == "x11Untrusted")
            .unwrap();
        assert!(matches!(field.field_type, FieldType::Boolean));
        assert_eq!(field.label, "Untrusted X11 forwarding");
        // One constant decides the default everywhere (#5585).
        assert_eq!(
            field.default,
            Some(serde_json::json!(crate::config::DEFAULT_X11_UNTRUSTED))
        );
        let when = field.visible_when.as_ref().unwrap();
        assert_eq!(when.field, "enableX11Forwarding");
        assert_eq!(when.equals, serde_json::json!(true));
        let help = field.help_text.as_deref().unwrap();
        for needle in ["Trusted", "Untrusted", "SECURITY", "XQuartz", "20 minutes"] {
            assert!(help.contains(needle), "{needle:?} missing from {help:?}");
        }
    }

    #[test]
    fn parse_x11_untrusted_reads_the_key_and_defaults_to_the_constant() {
        let base = serde_json::json!({"host": "h", "username": "u", "authMethod": "agent"});
        assert_eq!(
            parse_ssh_settings(&base).x11_untrusted,
            crate::config::DEFAULT_X11_UNTRUSTED
        );
        for value in [true, false] {
            let mut settings = base.clone();
            settings["x11Untrusted"] = serde_json::json!(value);
            assert_eq!(parse_ssh_settings(&settings).x11_untrusted, value);
        }
    }

    #[test]
    fn schema_x11_fallback_is_off_by_default_shows_only_with_x11_and_warns() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let field = schema.groups[2]
            .fields
            .iter()
            .find(|f| f.key == "x11FallbackForwarding")
            .unwrap();
        assert!(matches!(field.field_type, FieldType::Boolean));
        // Opt-in (#7752): the fallback overrides the server's X11Forwarding no.
        assert_eq!(field.default, Some(serde_json::json!(false)));
        let when = field.visible_when.as_ref().unwrap();
        assert_eq!(when.field, "enableX11Forwarding");
        assert_eq!(when.equals, serde_json::json!(true));
        let help = field.help_text.as_deref().unwrap();
        for needle in ["X11Forwarding no", "other users", "cookie"] {
            assert!(help.contains(needle), "{needle:?} missing from {help:?}");
        }
    }

    #[test]
    fn parse_x11_fallback_reads_the_key_and_defaults_to_off() {
        let base = serde_json::json!({"host": "h", "username": "u", "authMethod": "agent"});
        assert!(!parse_ssh_settings(&base).x11_fallback_forwarding);
        for value in [true, false] {
            let mut settings = base.clone();
            settings["x11FallbackForwarding"] = serde_json::json!(value);
            assert_eq!(parse_ssh_settings(&settings).x11_fallback_forwarding, value);
        }
    }

    #[test]
    fn schema_x11_untrusted_timeout_is_bounded_and_shows_only_when_untrusted() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let field = schema.groups[2]
            .fields
            .iter()
            .find(|f| f.key == "x11UntrustedTimeoutMins")
            .unwrap();
        assert_eq!(field.label, "Untrusted X11 timeout (min)");
        match field.field_type {
            FieldType::Number { min, max } => {
                assert_eq!(min, Some(0.0));
                assert_eq!(max, Some(1440.0));
            }
            ref other => panic!("not a number field: {other:?}"),
        }
        assert!(field.default.is_none(), "empty means the default");
        assert_eq!(field.placeholder.as_deref(), Some("Default (20 minutes)"));
        let when = field.visible_when.as_ref().unwrap();
        assert_eq!(when.field, "enableX11Forwarding");
        assert_eq!(when.equals, serde_json::json!(true));
        assert_eq!(when.all_of.len(), 1);
        assert_eq!(when.all_of[0].field, "x11Untrusted");
        assert_eq!(when.all_of[0].equals, serde_json::json!(true));
        let help = field.help_text.as_deref().unwrap();
        for needle in ["20 minutes", "0 for no limit", "1440 minutes"] {
            assert!(help.contains(needle), "{needle:?} missing from {help:?}");
        }
    }

    #[test]
    fn parse_x11_untrusted_timeout_reads_numbers_and_numeric_strings() {
        let base = serde_json::json!({"host": "h", "username": "u", "authMethod": "agent"});
        assert_eq!(parse_ssh_settings(&base).x11_untrusted_timeout_mins, None);
        for (value, want) in [
            (serde_json::json!(0), Some(0)),
            (serde_json::json!(90), Some(90)),
            (serde_json::json!("45"), Some(45)),
            (serde_json::json!(""), None),
            (serde_json::json!(-5), None),
        ] {
            let mut settings = base.clone();
            settings["x11UntrustedTimeoutMins"] = value.clone();
            assert_eq!(
                parse_ssh_settings(&settings).x11_untrusted_timeout_mins,
                want,
                "{value:?}"
            );
        }
    }

    #[test]
    fn validation_rejects_an_out_of_range_x11_untrusted_timeout() {
        let ssh = Ssh::new();
        let schema = ssh.settings_schema();
        let settings = |mins: serde_json::Value| {
            serde_json::json!({
                "host": "h", "port": 22, "username": "u", "authMethod": "agent",
                "enableX11Forwarding": true, "x11Untrusted": true,
                "x11UntrustedTimeoutMins": mins,
            })
        };
        for ok in [0, 1, 20, 1440] {
            let errors = validate_settings(&schema, &settings(serde_json::json!(ok)));
            assert!(
                !errors.iter().any(|e| e.field == "x11UntrustedTimeoutMins"),
                "{ok}: {errors:?}"
            );
        }
        let errors = validate_settings(&schema, &settings(serde_json::json!(1441)));
        let error = errors
            .iter()
            .find(|e| e.field == "x11UntrustedTimeoutMins")
            .expect("1441 is rejected");
        assert_eq!(
            error.message,
            "Untrusted X11 timeout (min) must be at most 1440"
        );
        let errors = validate_settings(&schema, &settings(serde_json::json!(-1)));
        let error = errors
            .iter()
            .find(|e| e.field == "x11UntrustedTimeoutMins")
            .expect("-1 is rejected");
        assert_eq!(
            error.message,
            "Untrusted X11 timeout (min) must be at least 0"
        );
    }

    // --- Settings parsing tests ---

    #[test]
    fn parse_minimal_settings() {
        let settings = serde_json::json!({
            "host": "example.com",
            "username": "admin",
            "authMethod": "password",
        });
        let config = parse_ssh_settings(&settings);
        assert_eq!(config.host, "example.com");
        assert_eq!(config.port, 22);
        assert_eq!(config.username, "admin");
        assert_eq!(config.auth_method, "password");
        assert!(!config.enable_x11_forwarding);
        // forwardAgent absent → off, so unmodified saved connections behave as before (#1699).
        assert!(!config.forward_agent);
        assert!(config.env.is_empty());
    }

    #[test]
    fn parse_full_settings() {
        let settings = serde_json::json!({
            "host": "server.example.com",
            "port": 2222,
            "username": "deploy",
            "authMethod": "key",
            "keyPath": "~/.ssh/id_ed25519",
            "shell": "/bin/zsh",
            "enableX11Forwarding": true,
            "forwardAgent": true,
            "savePassword": true,
            "env": [
                {"key": "LANG", "value": "en_US.UTF-8"},
                {"key": "TERM", "value": "xterm-256color"}
            ],
        });
        let config = parse_ssh_settings(&settings);
        assert_eq!(config.host, "server.example.com");
        assert_eq!(config.port, 2222);
        assert_eq!(config.username, "deploy");
        assert_eq!(config.auth_method, "key");
        assert_eq!(config.key_path.as_deref(), Some("~/.ssh/id_ed25519"));
        assert_eq!(config.shell.as_deref(), Some("/bin/zsh"));
        assert!(config.enable_x11_forwarding);
        assert!(config.forward_agent);
        assert_eq!(config.save_password, Some(true));
        assert_eq!(config.env.len(), 2);
        assert_eq!(config.env.get("LANG").unwrap(), "en_US.UTF-8");
    }

    #[test]
    fn parse_port_as_string() {
        let settings = serde_json::json!({
            "host": "example.com",
            "port": "2222",
            "username": "admin",
            "authMethod": "agent",
        });
        let config = parse_ssh_settings(&settings);
        assert_eq!(config.port, 2222);
    }

    // --- Port parsing: checked conversion, no wrapping ---

    #[test]
    fn parse_port_setting_valid_numeric() {
        assert_eq!(parse_port_setting(Some(&serde_json::json!(2222))), 2222);
    }

    #[test]
    fn parse_port_setting_valid_string() {
        assert_eq!(parse_port_setting(Some(&serde_json::json!("2222"))), 2222);
    }

    #[test]
    fn parse_port_setting_missing_defaults_to_22() {
        assert_eq!(parse_port_setting(None), 22);
    }

    /// Regression: a numeric port above `u16::MAX` must NOT wrap
    /// (`65536` → `0`, `70000` → `4464`). It is rejected and falls back to the
    /// default 22, exactly as the string branch already handled `"70000"`.
    #[test]
    fn parse_port_setting_out_of_range_numeric_does_not_wrap() {
        // 65536 previously wrapped to 0.
        assert_eq!(parse_port_setting(Some(&serde_json::json!(65536))), 22);
        // 70000 previously wrapped to 4464.
        assert_eq!(parse_port_setting(Some(&serde_json::json!(70000))), 22);
    }

    /// The numeric and string branches must agree: both an out-of-range numeric
    /// port and its string form fall back to 22 (consistency).
    #[test]
    fn parse_port_setting_out_of_range_numeric_and_string_agree() {
        assert_eq!(
            parse_port_setting(Some(&serde_json::json!(70000))),
            parse_port_setting(Some(&serde_json::json!("70000"))),
        );
    }

    #[test]
    fn parse_port_setting_max_valid_port() {
        assert_eq!(parse_port_setting(Some(&serde_json::json!(65535))), 65535);
    }

    /// End-to-end through `parse_ssh_settings`: an out-of-range numeric port in
    /// the settings JSON no longer silently targets a truncated port.
    #[test]
    fn parse_ssh_settings_out_of_range_port_falls_back_to_default() {
        let settings = serde_json::json!({
            "host": "example.com",
            "port": 70000,
            "username": "admin",
            "authMethod": "agent",
        });
        let config = parse_ssh_settings(&settings);
        assert_eq!(config.port, 22);
    }

    // --- Async tests (validation only — no real connection) ---

    #[tokio::test]
    async fn connect_empty_host_fails() {
        let mut ssh = Ssh::new();
        let settings = serde_json::json!({
            "host": "",
            "port": 22,
            "username": "admin",
            "authMethod": "password",
        });
        let result = ssh.connect(settings).await;
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn connect_empty_username_fails() {
        let mut ssh = Ssh::new();
        let settings = serde_json::json!({
            "host": "example.com",
            "port": 22,
            "username": "",
            "authMethod": "password",
        });
        let result = ssh.connect(settings).await;
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn disconnect_when_not_connected_is_noop() {
        let mut ssh = Ssh::new();
        ssh.disconnect().await.expect("disconnect should not fail");
    }

    #[test]
    fn parse_ssh_settings_env_as_key_value_array() {
        let settings = serde_json::json!({
            "host": "example.com",
            "port": 22,
            "username": "user",
            "authMethod": "password",
            "env": [
                {"key": "FOO", "value": "bar"},
                {"key": "BAZ", "value": "qux"}
            ]
        });
        let config = parse_ssh_settings(&settings);
        assert_eq!(config.host, "example.com");
        assert_eq!(config.port, 22);
        assert_eq!(config.username, "user");
        assert_eq!(config.env.len(), 2);
        assert_eq!(config.env.get("FOO").unwrap(), "bar");
        assert_eq!(config.env.get("BAZ").unwrap(), "qux");
    }

    #[test]
    fn parse_ssh_settings_env_empty_array() {
        let settings = serde_json::json!({
            "host": "example.com",
            "username": "user",
            "authMethod": "password",
            "env": []
        });
        let config = parse_ssh_settings(&settings);
        assert!(config.env.is_empty());
    }

    #[test]
    fn parse_ssh_settings_env_missing() {
        let settings = serde_json::json!({
            "host": "example.com",
            "username": "user",
            "authMethod": "password"
        });
        let config = parse_ssh_settings(&settings);
        assert!(config.env.is_empty());
    }

    #[test]
    fn parse_ssh_settings_defaults() {
        let settings = serde_json::json!({});
        let config = parse_ssh_settings(&settings);
        assert_eq!(config.host, "");
        assert_eq!(config.port, 22);
        assert_eq!(config.username, "");
        assert!(config.env.is_empty());
    }

    // ── DI unit tests (MockSshConnector — no real TCP/SSH needed) ─────

    fn mock_settings() -> serde_json::Value {
        serde_json::json!({
            "host": "test.example.com",
            "port": 22,
            "username": "admin",
            "authMethod": "password",
            "shellIntegration": false,
        })
    }

    #[tokio::test]
    async fn connect_with_mock_succeeds() {
        let mut ssh = Ssh::with_connector(Box::new(MockSshConnector::new()));
        ssh.connect(mock_settings()).await.unwrap();
        assert!(ssh.is_connected());
        ssh.disconnect().await.unwrap();
    }

    /// #4102: the PTY is requested at the `cols`/`rows` the frontend passes.
    #[tokio::test]
    async fn connect_requests_pty_at_settings_size() {
        let mock = MockSshConnector::new();
        let opened_size = mock.opened_size.clone();
        let mut ssh = Ssh::with_connector(Box::new(mock));
        let mut settings = mock_settings();
        settings["cols"] = serde_json::json!(117);
        settings["rows"] = serde_json::json!(36);
        ssh.connect(settings).await.unwrap();
        assert_eq!(*opened_size.lock().unwrap(), Some((117, 36)));
        ssh.disconnect().await.unwrap();
    }

    /// #4102: absent `cols`/`rows` request the 80x24 default.
    #[tokio::test]
    async fn connect_requests_pty_at_default_size_when_absent() {
        let mock = MockSshConnector::new();
        let opened_size = mock.opened_size.clone();
        let mut ssh = Ssh::with_connector(Box::new(mock));
        ssh.connect(mock_settings()).await.unwrap();
        assert_eq!(*opened_size.lock().unwrap(), Some((80, 24)));
        ssh.disconnect().await.unwrap();
    }

    #[test]
    fn parse_ssh_settings_reads_terminal_size() {
        let mut settings = mock_settings();
        settings["cols"] = serde_json::json!(117);
        settings["rows"] = serde_json::json!(36);
        let config = parse_ssh_settings(&settings);
        assert_eq!((config.cols, config.rows), (117, 36));

        settings["cols"] = serde_json::json!(0);
        settings["rows"] = serde_json::json!("x");
        let config = parse_ssh_settings(&settings);
        assert_eq!((config.cols, config.rows), (80, 24));
    }

    // ── Files-only on a refused shell (#4078) ────────────────────────

    /// A probe double for [`settle_refused_shell`].
    struct FakeProbe(Result<(), String>, Duration);

    impl SftpProbe for FakeProbe {
        async fn probe(&self) -> Result<(), String> {
            tokio::time::sleep(self.1).await;
            self.0.clone()
        }
    }

    fn live_output_tx() -> (Arc<Mutex<Option<OutputSender>>>, OutputReceiver) {
        let (tx, rx) = tokio::sync::mpsc::channel(4);
        (Arc::new(Mutex::new(Some(tx))), rx)
    }

    #[tokio::test]
    async fn refused_shell_with_working_sftp_becomes_files_only_and_stays_up() {
        let files_only = Arc::new(tokio::sync::watch::channel(false).0);
        let watch = files_only.subscribe();
        let (output_tx, _rx) = live_output_tx();
        settle_refused_shell(
            Arc::new(FakeProbe(Ok(()), Duration::ZERO)),
            files_only.clone(),
            output_tx.clone(),
        )
        .await;
        assert!(
            *watch.borrow(),
            "a working SFTP probe must mark the session files-only"
        );
        assert!(
            output_tx.lock().unwrap().is_some(),
            "the output sender must stay so the session is not ended"
        );
    }

    #[tokio::test]
    async fn refused_shell_without_sftp_ends_the_session() {
        let files_only = Arc::new(tokio::sync::watch::channel(false).0);
        let (output_tx, mut rx) = live_output_tx();
        settle_refused_shell(
            Arc::new(FakeProbe(
                Err("subsystem request failed".into()),
                Duration::ZERO,
            )),
            files_only.clone(),
            output_tx.clone(),
        )
        .await;
        assert!(!*files_only.borrow(), "no SFTP means not files-only");
        assert!(output_tx.lock().unwrap().is_none(), "the output must end");
        assert!(rx.recv().await.is_none(), "the session pump must see EOF");
    }

    #[tokio::test(start_paused = true)]
    async fn refused_shell_with_a_hung_sftp_probe_ends_the_session() {
        let files_only = Arc::new(tokio::sync::watch::channel(false).0);
        let (output_tx, _rx) = live_output_tx();
        settle_refused_shell(
            Arc::new(FakeProbe(Ok(()), FILES_ONLY_PROBE_TIMEOUT * 2)),
            files_only.clone(),
            output_tx.clone(),
        )
        .await;
        assert!(
            !*files_only.borrow(),
            "a hung probe must not leave a files-only session"
        );
        assert!(output_tx.lock().unwrap().is_none(), "the output must end");
    }

    /// A refused shell whose SFTP probe cannot reach the host ends the session
    /// like any other exit; the watch never reports files-only.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn refused_shell_on_unreachable_sftp_ends_output() {
        let mut ssh = Ssh::with_connector(Box::new(MockSshConnector::refusing()));
        let settings = serde_json::json!({
            "host": "127.0.0.1",
            "port": 1,
            "username": "admin",
            "authMethod": "password",
            "shellIntegration": false,
            "connectTimeoutSecs": 2,
        });
        let watch = ssh
            .files_only_watch()
            .expect("ssh exposes a files-only watch");
        ssh.connect(settings).await.unwrap();
        let mut rx = ssh.subscribe_output();
        let ended =
            tokio::time::timeout(FILES_ONLY_PROBE_TIMEOUT + Duration::from_secs(5), async {
                while rx.recv().await.is_some() {}
            })
            .await;
        assert!(
            ended.is_ok(),
            "the output must end when SFTP is unreachable"
        );
        assert!(!*watch.borrow());
        assert!(!ssh.is_connected());
        ssh.disconnect().await.unwrap();
    }

    /// A shell that runs and is exited (no refusal flag) ends the session as
    /// before and never reports files-only.
    #[tokio::test]
    async fn normal_shell_exit_is_not_files_only() {
        let mut ssh = Ssh::with_connector(Box::new(MockSshConnector::new()));
        let watch = ssh.files_only_watch().unwrap();
        ssh.connect(mock_settings()).await.unwrap();
        let mut rx = ssh.subscribe_output();
        // The user's `exit`: the channel closes, the reader sees EOF.
        ssh.state
            .as_ref()
            .unwrap()
            .alive
            .store(false, Ordering::SeqCst);
        tokio::time::timeout(Duration::from_secs(5), async {
            while rx.recv().await.is_some() {}
        })
        .await
        .expect("the output must end on a normal exit");
        assert!(!*watch.borrow());
        ssh.disconnect().await.unwrap();
    }

    #[tokio::test]
    async fn the_x11_mode_is_reported_while_connected() {
        use crate::connection::X11ForwardingMode;
        for mode in [
            X11ForwardingMode::ServerForwarded,
            X11ForwardingMode::FallbackRefused,
            X11ForwardingMode::FallbackNoReply,
            X11ForwardingMode::Failed,
        ] {
            let connector = MockSshConnector {
                x11_forwarding: Some(mode),
                ..MockSshConnector::new()
            };
            let mut ssh = Ssh::with_connector(Box::new(connector));
            assert_eq!(ssh.x11_forwarding(), None, "nothing before the connect");
            ssh.connect(mock_settings()).await.unwrap();
            assert_eq!(ssh.x11_forwarding(), Some(mode));
            ssh.disconnect().await.unwrap();
            assert_eq!(ssh.x11_forwarding(), None, "nothing after disconnect");
        }
    }

    #[tokio::test]
    async fn the_x11_reason_is_reported_while_connected() {
        use crate::connection::{X11ForwardingMode, X11ForwardingReason};
        let connector = MockSshConnector {
            x11_forwarding: Some(X11ForwardingMode::Failed),
            x11_forwarding_reason: Some(X11ForwardingReason::UntrustedNoSecurityExtension),
            ..MockSshConnector::new()
        };
        let mut ssh = Ssh::with_connector(Box::new(connector));
        assert_eq!(
            ssh.x11_forwarding_reason(),
            None,
            "nothing before the connect"
        );
        ssh.connect(mock_settings()).await.unwrap();
        assert_eq!(
            ssh.x11_forwarding_reason(),
            Some(X11ForwardingReason::UntrustedNoSecurityExtension)
        );
        ssh.disconnect().await.unwrap();
        assert_eq!(
            ssh.x11_forwarding_reason(),
            None,
            "nothing after disconnect"
        );
    }

    /// #6966: the agent-forwarding outcome is a session fact while connected,
    /// so the desktop can say forwarding was skipped for want of a local agent.
    #[tokio::test]
    async fn the_agent_forwarding_outcome_is_reported_while_connected() {
        use crate::connection::SshAgentForwarding;
        for outcome in [
            SshAgentForwarding::Requested,
            SshAgentForwarding::NoLocalAgent,
            SshAgentForwarding::RequestFailed,
        ] {
            let connector = MockSshConnector {
                agent_forwarding: Some(outcome),
                ..MockSshConnector::new()
            };
            let mut ssh = Ssh::with_connector(Box::new(connector));
            assert_eq!(
                ssh.ssh_agent_forwarding(),
                None,
                "nothing before the connect"
            );
            ssh.connect(mock_settings()).await.unwrap();
            assert_eq!(ssh.ssh_agent_forwarding(), Some(outcome));
            ssh.disconnect().await.unwrap();
            assert_eq!(ssh.ssh_agent_forwarding(), None, "nothing after disconnect");
        }
    }

    #[tokio::test]
    async fn forwarding_off_reports_no_agent_forwarding() {
        let mut ssh = Ssh::with_connector(Box::new(MockSshConnector::new()));
        ssh.connect(mock_settings()).await.unwrap();
        assert_eq!(ssh.ssh_agent_forwarding(), None);
        ssh.disconnect().await.unwrap();
    }

    #[tokio::test]
    async fn the_negotiated_algorithms_are_reported_while_connected() {
        use crate::connection::SshNegotiatedAlgorithms;
        let algorithms = SshNegotiatedAlgorithms::new(
            "curve25519-sha256",
            "ssh-ed25519",
            "chacha20-poly1305@openssh.com",
            "hmac-sha2-256-etm@openssh.com",
        );
        let connector = MockSshConnector {
            algorithms: Some(algorithms.clone()),
            ..MockSshConnector::new()
        };
        let mut ssh = Ssh::with_connector(Box::new(connector));
        assert_eq!(
            ssh.ssh_algorithms().await,
            None,
            "nothing before the connect"
        );
        ssh.connect(mock_settings()).await.unwrap();
        assert_eq!(ssh.ssh_algorithms().await, Some(algorithms));
        ssh.disconnect().await.unwrap();
        assert_eq!(ssh.ssh_algorithms().await, None, "nothing after disconnect");
    }

    #[tokio::test]
    async fn no_x11_mode_without_x11_forwarding() {
        let mut ssh = Ssh::with_connector(Box::new(MockSshConnector::new()));
        ssh.connect(mock_settings()).await.unwrap();
        assert_eq!(ssh.x11_forwarding(), None);
        assert_eq!(ssh.x11_forwarding_reason(), None);
        ssh.disconnect().await.unwrap();
    }

    #[tokio::test]
    async fn files_only_session_drops_input_and_ignores_resize() {
        let connector = MockSshConnector::new();
        let connector_writes = connector.write_log.clone();
        let mut ssh = Ssh::with_connector(Box::new(connector));
        ssh.connect(mock_settings()).await.unwrap();
        ssh.files_only.send_replace(true);
        assert!(
            ssh.is_connected(),
            "a files-only session is still connected"
        );
        ssh.write(b"ls\n")
            .expect("input to a files-only session is dropped, not an error");
        assert!(
            connector_writes
                .lock()
                .unwrap()
                .iter()
                .all(|w| w != b"ls\n"),
            "no input reaches the refused shell channel"
        );
        ssh.resize(80, 24)
            .expect("resize is a no-op on a files-only session");
        ssh.disconnect().await.unwrap();
        assert!(!*ssh.files_only.borrow(), "disconnect clears files-only");
    }

    /// Regression test. The reader thread must NOT hold the `output_tx`
    /// mutex while parked in `blocking_send` under backpressure (a full output
    /// channel with a slow/absent consumer). If it did, any other path needing
    /// that lock — teardown clearing the sender, or a `disconnect()` — would
    /// stall forever behind the blocked reader, a lockup where the session can
    /// neither drain nor be torn down.
    ///
    /// This drives the flooding mock reader into exactly that state: subscribe
    /// but never drain, let the reader fill the channel and park in
    /// `blocking_send`, then assert the `output_tx` lock is still acquirable.
    /// Pre-fix (guard held across the send) the lock is held permanently and
    /// this never succeeds; with the fix (clone the sender out, drop the guard,
    /// then send) it is free.
    #[tokio::test]
    async fn reader_releases_output_lock_across_blocking_send() {
        let mut ssh = Ssh::with_connector(Box::new(MockSshConnector::flooding()));
        ssh.connect(mock_settings()).await.expect("connect");

        // Subscribe but deliberately NEVER drain: the output channel
        // (capacity OUTPUT_CHANNEL_CAPACITY) fills and stays full, so the reader
        // ends up parked in `blocking_send`.
        let rx = ssh.subscribe_output();

        // Give the reader time to fill the channel and park in `blocking_send`.
        std::thread::sleep(Duration::from_millis(300));

        // `output_tx` must still be acquirable — poll `try_lock` for a bounded
        // window. Pre-fix, the reader holds the guard across the never-returning
        // send, so this never succeeds and the test fails at the deadline.
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        let mut acquired = false;
        while std::time::Instant::now() < deadline {
            if ssh.output_tx.try_lock().is_ok() {
                acquired = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(
            acquired,
            "output_tx must be acquirable while the reader is parked in \
             blocking_send — the lock must not be held across the send"
        );

        // Teardown: dropping the receiver unblocks the parked send so the reader
        // can observe the closed channel and exit; disconnect then clears state.
        drop(rx);
        ssh.disconnect().await.ok();
    }

    #[tokio::test]
    async fn connect_failure_propagates_as_error() {
        let mut ssh = Ssh::with_connector(Box::new(MockSshConnector::failing()));
        let result = ssh.connect(mock_settings()).await;
        assert!(result.is_err(), "expected connection failure");
        assert!(!ssh.is_connected());
    }

    /// `connect_cancellable` must thread the token into `open_shell`: a token that
    /// is already cancelled aborts the connect instead of establishing it (#952).
    #[tokio::test]
    async fn connect_cancellable_aborts_when_token_cancelled() {
        let mut ssh = Ssh::with_connector(Box::new(MockSshConnector::new()));
        let token = CancellationToken::new();
        token.cancel();

        let result = ssh.connect_cancellable(mock_settings(), Some(token)).await;
        assert!(
            result.is_err(),
            "a pre-cancelled token must abort the connect"
        );
        assert!(!ssh.is_connected());
    }

    /// `connect_cancellable` with a live (uncancelled) token connects normally —
    /// the token only matters if it fires.
    #[tokio::test]
    async fn connect_cancellable_with_live_token_succeeds() {
        let mut ssh = Ssh::with_connector(Box::new(MockSshConnector::new()));
        let token = CancellationToken::new();
        ssh.connect_cancellable(mock_settings(), Some(token))
            .await
            .unwrap();
        assert!(ssh.is_connected());
        ssh.disconnect().await.unwrap();
    }

    #[tokio::test]
    async fn connect_already_connected_fails_with_mock() {
        let mut ssh = Ssh::with_connector(Box::new(MockSshConnector::new()));
        ssh.connect(mock_settings()).await.unwrap();
        let result = ssh.connect(mock_settings()).await;
        assert!(result.is_err(), "second connect should fail");
        ssh.disconnect().await.unwrap();
    }

    #[tokio::test]
    async fn write_delegated_to_connector() {
        let connector = MockSshConnector::new();
        let write_log = connector.write_log.clone();
        let mut ssh = Ssh::with_connector(Box::new(connector));
        ssh.connect(mock_settings()).await.unwrap();
        ssh.write(b"hello\n").unwrap();
        {
            let log = write_log.lock().unwrap();
            assert!(
                log.iter().any(|d| d == b"hello\n"),
                "expected write to be forwarded to connector"
            );
        }
        ssh.disconnect().await.unwrap();
    }

    #[tokio::test]
    async fn resize_delegated_to_connector() {
        let connector = MockSshConnector::new();
        let resize_log = connector.resize_log.clone();
        let mut ssh = Ssh::with_connector(Box::new(connector));
        ssh.connect(mock_settings()).await.unwrap();
        ssh.resize(120, 40).unwrap();
        {
            let log = resize_log.lock().unwrap();
            assert!(
                log.contains(&(120, 40)),
                "expected resize to be forwarded to connector"
            );
        }
        ssh.disconnect().await.unwrap();
    }

    #[tokio::test]
    async fn disconnect_clears_alive_flag() {
        let mut ssh = Ssh::with_connector(Box::new(MockSshConnector::new()));
        ssh.connect(mock_settings()).await.unwrap();
        assert!(ssh.is_connected());
        ssh.disconnect().await.unwrap();
        assert!(!ssh.is_connected());
    }

    #[tokio::test]
    async fn disconnect_when_not_connected_is_noop_with_mock() {
        let mut ssh = Ssh::with_connector(Box::new(MockSshConnector::new()));
        ssh.disconnect()
            .await
            .expect("disconnect on unconnected should not fail");
        assert!(!ssh.is_connected());
    }

    // --- Prompt probe (#5029) ----------------------------------------------

    /// The probe reports the prompt only once the shell's output ends at a
    /// prompt and goes quiet — not during a MOTD or a slow rc file.
    #[tokio::test]
    async fn prompt_probe_reports_a_settled_prompt_not_a_slow_rc() {
        let mut ssh = Ssh::with_connector(Box::new(MockSshConnector {
            script: Some(vec![
                (Duration::ZERO, b"Last login: today\r\nRC-START\r\n"),
                (Duration::from_millis(1500), b"RC-DONE\r\nuser@host:~$ "),
            ]),
            ..MockSshConnector::new()
        }));
        assert!(ssh.prompt_probe().is_none(), "no probe before connect");
        ssh.connect(mock_settings()).await.unwrap();
        let _rx = ssh.subscribe_output();
        let probe = ssh
            .prompt_probe()
            .expect("a connected SSH session has a probe");

        tokio::time::sleep(Duration::from_millis(1200)).await;
        assert!(!probe(), "the rc file is still running");
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while !probe() && std::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(probe(), "the prompt never counted as settled");
        ssh.disconnect().await.unwrap();
    }

    // --- End cause (#5696) -------------------------------------------------

    /// The shell channel's end cause is reported while the state is held, and
    /// a deliberate disconnect drops it.
    #[tokio::test]
    async fn end_cause_is_reported_until_disconnect() {
        let mut ssh = Ssh::with_connector(Box::new(MockSshConnector {
            end_cause: Some(SessionEndCause::RemoteClosed),
            ..MockSshConnector::new()
        }));
        assert_eq!(ssh.end_cause(), None, "no cause before connect");
        ssh.connect(mock_settings()).await.unwrap();
        assert_eq!(ssh.end_cause(), Some(SessionEndCause::RemoteClosed));
        ssh.disconnect().await.unwrap();
        assert_eq!(ssh.end_cause(), None, "a disconnect drops the cause");
    }

    /// The remote shell's exit status is reported while the state is held,
    /// and a deliberate disconnect drops it (#5801).
    #[tokio::test]
    async fn exit_code_is_reported_until_disconnect() {
        let mut ssh = Ssh::with_connector(Box::new(MockSshConnector {
            end_cause: Some(SessionEndCause::RemoteClosed),
            exit_status: Some(5),
            ..MockSshConnector::new()
        }));
        assert_eq!(ssh.exit_code(), None, "no status before connect");
        ssh.connect(mock_settings()).await.unwrap();
        assert_eq!(ssh.exit_code(), Some(5));
        ssh.disconnect().await.unwrap();
        assert_eq!(ssh.exit_code(), None, "a disconnect drops the status");
    }

    /// A live shell reports no exit status.
    #[tokio::test]
    async fn a_live_shell_has_no_exit_code() {
        let mut ssh = Ssh::with_connector(Box::new(MockSshConnector::new()));
        ssh.connect(mock_settings()).await.unwrap();
        assert_eq!(ssh.exit_code(), None);
        ssh.disconnect().await.unwrap();
    }

    /// A live shell with no recorded cause reports none.
    #[tokio::test]
    async fn a_live_shell_has_no_end_cause() {
        let mut ssh = Ssh::with_connector(Box::new(MockSshConnector::new()));
        ssh.connect(mock_settings()).await.unwrap();
        assert_eq!(ssh.end_cause(), None);
        ssh.disconnect().await.unwrap();
    }

    // --- Drop guard -------------------------------------------------------

    /// Build a `ConnectedState` with inert closures except `close`, which bumps
    /// the shared counter so a test can observe whether the channel was closed.
    fn drop_test_state(
        disconnected: bool,
        alive: Arc<AtomicBool>,
        close_count: Arc<std::sync::atomic::AtomicUsize>,
    ) -> ConnectedState {
        ConnectedState {
            write: Arc::new(|_| Ok(())),
            resize: Arc::new(|_, _| Ok(())),
            _send_eof: Arc::new(|| Ok(())),
            close: Arc::new(move || {
                close_count.fetch_add(1, Ordering::SeqCst);
                Ok(())
            }),
            alive,
            _extensions: std::sync::Mutex::new(Vec::new()),
            disconnected,
            prompt_settle: Arc::new(OutputSettle::new()),
            x11_forwarding: None,
            x11_forwarding_reason: None,
            agent_forwarding: None,
            algorithms: None,
            end_cause: crate::connection::EndCauseSlot::new(),
            exit_status: shell_exit::ShellExitSlot::new(),
        }
    }

    /// Regression test. Dropping a connected SSH state WITHOUT a graceful
    /// `disconnect()` must still close the channel (send EOF to the shell) and
    /// mark the session dead via the `Drop` guard, so the channel never leaks.
    #[tokio::test]
    async fn drop_without_disconnect_closes_channel() {
        let alive = Arc::new(AtomicBool::new(true));
        let close_count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let state = drop_test_state(false, alive.clone(), close_count.clone());

        // Drop the state without ever calling disconnect().
        drop(state);

        assert_eq!(
            close_count.load(Ordering::SeqCst),
            1,
            "Drop must close the SSH channel best-effort when disconnect() was skipped"
        );
        assert!(
            !alive.load(Ordering::SeqCst),
            "Drop must mark the session dead"
        );
    }

    /// Double-teardown guard. A graceful `disconnect()` already
    /// closed the channel and set `disconnected = true`; the subsequent drop of
    /// the taken state must be a pure no-op — it must NOT close again nor touch
    /// `alive`.
    #[tokio::test]
    async fn drop_after_disconnect_flag_is_noop() {
        let alive = Arc::new(AtomicBool::new(true));
        let close_count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let state = drop_test_state(true, alive.clone(), close_count.clone());

        drop(state);

        assert_eq!(
            close_count.load(Ordering::SeqCst),
            0,
            "Drop with the disconnected flag set must not close the channel again"
        );
        assert!(
            alive.load(Ordering::SeqCst),
            "Drop with the disconnected flag set must not touch alive"
        );
    }

    #[tokio::test]
    async fn write_when_disconnected_errors_with_mock() {
        let ssh = Ssh::with_connector(Box::new(MockSshConnector::new()));
        let result = ssh.write(b"data");
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn resize_when_disconnected_errors_with_mock() {
        let ssh = Ssh::with_connector(Box::new(MockSshConnector::new()));
        let result = ssh.resize(80, 24);
        assert!(result.is_err());
    }

    fn integration_settings() -> serde_json::Value {
        serde_json::json!({
            "host": "test.example.com",
            "port": 22,
            "username": "admin",
            "authMethod": "password",
            "shellIntegration": true,
        })
    }

    /// Connect to a mock host whose login shell is `shell` with shell
    /// integration on; return what was typed into the session and whether
    /// the remote shell was probed.
    async fn writes_for_shell(shell: remote_shell::RemoteShell) -> (Vec<Vec<u8>>, Option<bool>) {
        let connector = MockSshConnector::with_shell(shell);
        let write_log = connector.write_log.clone();
        let detect = connector.detect_requested.clone();
        let mut ssh = Ssh::with_connector(Box::new(connector));
        ssh.connect(integration_settings()).await.unwrap();
        let writes = write_log.lock().unwrap().clone();
        ssh.disconnect().await.unwrap();
        let detected = *detect.lock().unwrap();
        (writes, detected)
    }

    #[tokio::test]
    async fn osc7_injected_when_shell_integration_enabled() {
        // A POSIX host gets the bash hook, LF-terminated — byte-identical to
        // the injection before remote-shell detection existed (#4143).
        let (writes, detected) = writes_for_shell(remote_shell::RemoteShell::Posix).await;
        assert_eq!(detected, Some(true), "integration on must probe the shell");
        let expected = format!(
            "{}\n",
            crate::session::shell::osc7_setup_command("ssh").unwrap()
        );
        assert_eq!(writes, vec![expected.into_bytes()]);
    }

    #[tokio::test]
    async fn posix_shell_on_windows_gets_the_windows_posix_setup() {
        // #5015: a Git Bash / MSYS2 / Cygwin `DefaultShell` is typed a POSIX
        // hook (its echo is never filtered); since #6170 the one that reports
        // the Windows path of its directory.
        let (writes, detected) = writes_for_shell(remote_shell::RemoteShell::WindowsPosix).await;
        assert_eq!(detected, Some(true));
        let expected = format!("{}\n", crate::session::shell::windows_posix_osc7_command());
        assert_eq!(writes, vec![expected.into_bytes()]);
    }

    #[tokio::test]
    async fn powershell_host_gets_the_powershell_setup_ended_with_cr() {
        // #4143: the POSIX line (LF-ended) left PSReadLine in a continuation
        // and swallowed the user's first command.
        let (writes, _) = writes_for_shell(remote_shell::RemoteShell::PowerShell).await;
        assert_eq!(writes.len(), 1, "exactly one setup line: {writes:?}");
        let line = String::from_utf8(writes[0].clone()).unwrap();
        assert_eq!(
            line,
            remote_shell::integration_setup_line(remote_shell::RemoteShell::PowerShell).unwrap()
        );
        // #5044: it erases only its own echo, never the whole screen.
        assert!(!line.contains("Clear-Host"), "{line:?}");
        assert!(!line.contains('\n'), "no LF may reach PSReadLine");
        assert!(
            !line.contains("PROMPT_COMMAND"),
            "no POSIX setup on PowerShell"
        );
    }

    #[tokio::test]
    async fn unix_powershell_host_gets_the_powershell_setup_ended_with_cr() {
        // #4148: pwsh as a Linux/macOS login shell gets the PowerShell setup
        // too (the connector holds it until the first prompt is up).
        let (writes, _) = writes_for_shell(remote_shell::RemoteShell::UnixPowerShell).await;
        let (windows, _) = writes_for_shell(remote_shell::RemoteShell::PowerShell).await;
        assert_eq!(writes, windows);
    }

    #[tokio::test]
    async fn fish_host_never_gets_the_bash_setup() {
        // #5016: a fish login shell was typed the bash hook — a parse error
        // at session start. fish 3.x gets its own hook; fish 4.0+ emits OSC 7
        // and OSC 133 itself and gets nothing.
        let (writes, _) = writes_for_shell(remote_shell::RemoteShell::Fish {
            native_integration: false,
            windows: false,
        })
        .await;
        assert_eq!(
            writes,
            vec![format!("{}\n", crate::session::shell::fish_typed_setup_command()).into_bytes()]
        );
        let line = String::from_utf8(writes[0].clone()).unwrap();
        assert!(!line.contains("PROMPT_COMMAND"), "bash setup on fish");

        let (writes, detected) = writes_for_shell(remote_shell::RemoteShell::Fish {
            native_integration: true,
            windows: false,
        })
        .await;
        assert_eq!(detected, Some(true));
        assert!(writes.is_empty(), "fish 4 must get nothing: {writes:?}");
    }

    #[tokio::test]
    async fn integration_line_typed_by_the_connector_is_not_typed_again() {
        // #4604: the russh connector types the line itself, sequenced behind
        // the shell's first prompt and ahead of the user's input; the backend
        // must not add a second, unsequenced copy.
        let connector = MockSshConnector {
            integration_typed: true,
            ..MockSshConnector::with_shell(remote_shell::RemoteShell::PowerShell)
        };
        let write_log = connector.write_log.clone();
        let mut ssh = Ssh::with_connector(Box::new(connector));
        ssh.connect(integration_settings()).await.unwrap();
        ssh.write(b"first\r").unwrap();
        let writes = write_log.lock().unwrap().clone();
        ssh.disconnect().await.unwrap();
        assert_eq!(writes, vec![b"first\r".to_vec()]);
    }

    #[tokio::test]
    async fn cmd_and_unknown_hosts_get_no_setup() {
        for shell in [
            remote_shell::RemoteShell::Cmd,
            remote_shell::RemoteShell::Unknown,
        ] {
            let (writes, detected) = writes_for_shell(shell).await;
            assert_eq!(detected, Some(true));
            assert!(writes.is_empty(), "{shell:?} must get nothing: {writes:?}");
        }
    }

    #[tokio::test]
    async fn osc7_not_injected_when_shell_integration_disabled() {
        let connector = MockSshConnector::new();
        let write_log = connector.write_log.clone();
        let detect = connector.detect_requested.clone();
        let mut ssh = Ssh::with_connector(Box::new(connector));
        ssh.connect(mock_settings()).await.unwrap(); // shellIntegration: false
        {
            let log = write_log.lock().unwrap();
            assert!(
                log.is_empty(),
                "expected no writes when shell integration is disabled"
            );
        }
        // No integration, no probe: the host sees no extra exec channel.
        assert_eq!(*detect.lock().unwrap(), Some(false));
        ssh.disconnect().await.unwrap();
    }
}
