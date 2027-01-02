//! FTP / FTPS backend implementing [`ConnectionType`].
//!
//! Wraps the [`suppaftp`](https://crates.io/crates/suppaftp) async client on the
//! tokio runtime (rustls TLS via `tokio-rustls`, aligning with termiHub's
//! rustls stack).
//! This is the connect-only skeleton: it establishes the control connection,
//! negotiates TLS (explicit / implicit), authenticates (user/pass or
//! anonymous), selects the data-channel mode and transfer type, and changes to
//! the initial directory. File listing and transfers are layered on later
//! (see `docs/architecture/files.md#ftp-client`); `write`/`resize` are no-ops because FTP has no
//! terminal channel.

mod file_browser;
mod listing_parser;
#[cfg(test)]
pub(crate) mod mock_server;
pub(crate) mod reconnect;
// Test-only extra FTPS trust anchors (#4006). Never in a shipping build: only
// the `ftp-test-support` feature compiles it, and only tests enable that.
#[cfg(test)]
mod rename_folder_tests;
mod replace;
mod save;
#[cfg(test)]
mod save_tests;
#[cfg(feature = "ftp-test-support")]
pub mod test_support;
mod transfer;

pub use replace::{plan_upload, preview_upload, remove_file, replace_file, FtpUploadPlan};
pub use transfer::{
    probe_remote_file, probe_remote_size, run_attempt, AttemptOutcome, FtpAttemptError,
    FtpDirection, FtpRemoteFile, FtpServerCaps, StopReason, FTP_CHUNK_SIZE,
};

use crate::connection::editor_skeleton::{options_group, EditorSkeleton};
use crate::connection::placeholder::example_placeholder;
use crate::connection::save_password::{
    SAVE_PASSWORD_DESCRIPTION, SAVE_PASSWORD_KEY, SAVE_PASSWORD_LABEL,
};
use std::sync::Arc;
use std::time::Duration;

use file_browser::FtpFileBrowser;

use suppaftp::tokio::{AsyncRustlsConnector, AsyncRustlsFtpStream};
use suppaftp::types::{FileType, FormatControl};
use suppaftp::{FtpError, Mode};
use tokio::sync::Mutex;
use tokio::task::JoinHandle;
use tokio_rustls::rustls::crypto::aws_lc_rs;
use tokio_rustls::rustls::{ClientConfig, RootCertStore};
use tokio_rustls::TlsConnector;
use tracing::{debug, info};

use crate::config::{FtpConfig, FtpDataMode, FtpTlsMode, FtpTransferType};
use crate::connection::{
    Capabilities, Condition, ConnectionType, FieldType, NoticeSeverity, OutputReceiver,
    OutputSender, SelectOption, SettingsField, SettingsSchema,
};
use crate::errors::SessionError;
use crate::files::FileBrowser;
use crate::monitoring::MonitoringProvider;
use tokio_util::sync::CancellationToken;

/// Password sent for anonymous logins (a conventional email-style placeholder).
const ANONYMOUS_PASSWORD: &str = "anonymous@termihub";

/// Recover the [`FtpConfig`] backing a `&dyn FileBrowser`, if it is an FTP
/// browser; `None` for any other backend.
///
/// Lets a session-scoped caller holding only a `&dyn FileBrowser` resolve the
/// connection settings needed to launch a queued FTP transfer — server-side, so
/// credentials are never round-tripped through the frontend — without the
/// concrete `FtpFileBrowser` type leaving this crate. Mirrors how
/// the SFTP path downcasts a `&dyn FileBrowser` to reach its transfer handle.
pub fn ftp_config_of(browser: &dyn FileBrowser) -> Option<FtpConfig> {
    browser
        .as_any()?
        .downcast_ref::<FtpFileBrowser>()
        .map(FtpFileBrowser::config)
}

/// FTP / FTPS backend, implementing [`ConnectionType`].
///
/// # Lifecycle
///
/// 1. Create with [`Ftp::new()`] (disconnected state).
/// 2. Call [`connect()`](ConnectionType::connect) with settings JSON.
/// 3. Call [`disconnect()`](ConnectionType::disconnect) to send `QUIT` and
///    close the control connection.
pub struct Ftp {
    /// Active control connection; `None` when disconnected.
    client: Option<AsyncRustlsFtpStream>,
    /// File browser bound to this connection; created on connect. It runs its
    /// own control connection (opened lazily) so it can offer the `&self`-based
    /// [`FileBrowser`] API independently of this session's mutable stream.
    browser: Option<Arc<FtpFileBrowser>>,
    /// Background keep-alive task sending periodic `NOOP`s on the browsing
    /// connection; aborted on [`disconnect`](ConnectionType::disconnect) and on
    /// drop so no task outlives the session.
    keep_alive: Option<JoinHandle<()>>,
    /// Sender half of the (silent) output stream handed out by
    /// [`subscribe_output`](ConnectionType::subscribe_output). FTP never writes
    /// to it; holding it keeps the stream open for the session's lifetime. The
    /// session manager reads the end of that stream as "the session ended" and
    /// drops the session, so an immediately-closed stream tore the FTP session
    /// down right after connect and the file browser lost it (#4017). Dropped on
    /// [`disconnect`](ConnectionType::disconnect).
    output_tx: std::sync::Mutex<Option<OutputSender>>,
}

impl Ftp {
    /// Create a new disconnected `Ftp` instance.
    pub fn new() -> Self {
        Self {
            client: None,
            browser: None,
            keep_alive: None,
            output_tx: std::sync::Mutex::new(None),
        }
    }

    /// Test-only hook: forcibly close the file browser's control socket to
    /// simulate a mid-session control-connection drop, so integration tests can
    /// assert the auto-reconnect path recovers. Returns `true` when a live
    /// connection was closed.
    #[doc(hidden)]
    pub async fn debug_drop_browsing_connection(&self) -> bool {
        match &self.browser {
            Some(browser) => browser.debug_drop_connection().await,
            None => false,
        }
    }
}

impl Drop for Ftp {
    fn drop(&mut self) {
        if let Some(handle) = self.keep_alive.take() {
            handle.abort();
        }
    }
}

/// Build the actionable connect-timeout error message for `host:port`.
///
/// A bare "timed out" is unhelpful; this names the endpoint and suggests the
/// common causes (wrong host/port, server down, firewall) so the user has
/// something to check.
/// Parse an FTP settings bag into an [`FtpConfig`].
///
/// The bag is normalized first
/// ([`normalize_ftp_connect_timeout`](crate::connection::normalize_ftp_connect_timeout)),
/// so a bag carrying **both** the legacy `timeoutSecs` and the unified
/// `connectTimeoutSecs` key still parses (the unified key wins) instead of
/// failing serde's duplicate-field check on the aliased field (#2901).
fn parse_settings(mut settings: serde_json::Value) -> Result<FtpConfig, SessionError> {
    crate::connection::normalize_ftp_connect_timeout(&mut settings);
    serde_json::from_value(settings)
        .map_err(|e| SessionError::InvalidConfig(format!("Invalid FTP settings: {e}")))
}

fn connection_timeout_message(host: &str, port: u16, secs: u64) -> String {
    format!(
        "FTP connection to {host}:{port} timed out after {secs}s. Check that the host \
         and port are correct, the server is running, and no firewall is blocking the \
         connection."
    )
}

/// Ordered list of suppaftp data-channel [`Mode`]s to attempt for `mode`.
///
/// For passive connections we prefer **extended passive** (`EPSV`, RFC 2428):
/// it is the modern command, works over IPv6, and returns only a port (no
/// address), sidestepping the NAT address-rewriting pitfalls of classic `PASV`.
/// Servers that predate or disable `EPSV` reject it, so classic `PASV` follows
/// as the graceful fallback. Active mode has no alternate.
pub(crate) fn data_mode_chain(mode: FtpDataMode) -> Vec<Mode> {
    match mode {
        FtpDataMode::Passive => vec![Mode::ExtendedPassive, Mode::Passive],
        FtpDataMode::Active => vec![Mode::Active],
    }
}

/// Periodic `NOOP` keep-alive for the browsing control connection.
///
/// Every `interval`, when the connection is idle (the lock is free) and
/// established, a `NOOP` is sent to stop the server dropping it. A failed `NOOP`
/// means the connection is already dead, so the stream is dropped and the next
/// file operation re-establishes it via the reconnect path. The task runs until
/// the [`Ftp`] backend aborts its handle.
async fn keep_alive_loop(client: Arc<Mutex<Option<AsyncRustlsFtpStream>>>, interval: Duration) {
    let mut ticker = tokio::time::interval(interval);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    // The first tick fires immediately; consume it so the first NOOP waits a
    // full interval rather than firing right after connect.
    ticker.tick().await;
    loop {
        ticker.tick().await;
        // `try_lock` so keep-alive never contends with an in-flight operation.
        let Ok(mut guard) = client.try_lock() else {
            continue;
        };
        if let Some(stream) = guard.as_mut() {
            if let Err(e) = stream.noop().await {
                debug!("FTP keep-alive NOOP failed; dropping idle connection: {e}");
                *guard = None;
            }
        }
    }
}

impl Default for Ftp {
    fn default() -> Self {
        Self::new()
    }
}

/// Map a [`suppaftp`] protocol error to a [`SessionError`].
fn map_ftp_err(err: FtpError) -> SessionError {
    SessionError::SpawnFailed(format!("FTP error: {err}"))
}

/// Build a rustls-based TLS connector trusting the Mozilla root CA bundle.
///
/// An explicit crypto provider is passed to avoid an ambiguous-default panic
/// when both `ring` and `aws-lc-rs` are present in the dependency graph.
fn build_tls_connector() -> Result<AsyncRustlsConnector, SessionError> {
    let mut root_store = RootCertStore::empty();
    root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    // Test builds only: roots a test registered (e.g. the FTP fixture's CA).
    #[cfg(feature = "ftp-test-support")]
    test_support::add_test_roots(&mut root_store);

    let provider = Arc::new(aws_lc_rs::default_provider());
    let config = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| SessionError::SpawnFailed(format!("FTPS TLS config error: {e}")))?
        .with_root_certificates(root_store)
        .with_no_client_auth();

    Ok(AsyncRustlsConnector::from(TlsConnector::from(Arc::new(
        config,
    ))))
}

/// Establish the control connection using the preferred data-channel mode for
/// `config` (the first entry of [`data_mode_chain`] — extended passive for
/// passive connections).
async fn establish(config: &FtpConfig) -> Result<AsyncRustlsFtpStream, SessionError> {
    let mode = data_mode_chain(config.mode)
        .into_iter()
        .next()
        .unwrap_or(Mode::Passive);
    establish_with_mode(config, mode).await
}

/// Establish the control connection with an explicit data-channel `mode`: TCP →
/// optional TLS → auth → mode → transfer type → initial `CWD`.
///
/// Taking the mode explicitly lets the reconnect path downgrade extended passive
/// (`EPSV`) to classic passive (`PASV`) on a re-establish without re-reading the
/// config.
async fn establish_with_mode(
    config: &FtpConfig,
    mode: Mode,
) -> Result<AsyncRustlsFtpStream, SessionError> {
    let addr = format!("{}:{}", config.host, config.port);

    // TCP connect + optional TLS negotiation.
    let mut stream = match config.tls_mode {
        FtpTlsMode::Implicit => {
            let connector = build_tls_connector()?;
            AsyncRustlsFtpStream::connect_secure_implicit(&addr, connector, &config.host)
                .await
                .map_err(map_ftp_err)?
        }
        FtpTlsMode::Explicit => {
            let connector = build_tls_connector()?;
            let plain = AsyncRustlsFtpStream::connect(&addr)
                .await
                .map_err(map_ftp_err)?;
            plain
                .into_secure(connector, &config.host)
                .await
                .map_err(map_ftp_err)?
        }
        FtpTlsMode::None => AsyncRustlsFtpStream::connect(&addr)
            .await
            .map_err(map_ftp_err)?,
    };

    // Data-channel mode (passive/extended-passive/active).
    stream.set_mode(mode);

    // Authenticate.
    if config.anonymous {
        stream
            .login("anonymous", ANONYMOUS_PASSWORD)
            .await
            .map_err(map_ftp_err)?;
    } else {
        let password = config.password.clone().unwrap_or_default();
        stream
            .login(config.username.as_str(), password.as_str())
            .await
            .map_err(map_ftp_err)?;
    }

    // Transfer representation type.
    let file_type = match config.transfer_type {
        FtpTransferType::Binary => FileType::Binary,
        FtpTransferType::Ascii => FileType::Ascii(FormatControl::Default),
    };
    stream.transfer_type(file_type).await.map_err(map_ftp_err)?;

    // Change to the initial directory, if configured.
    if let Some(dir) = &config.initial_directory {
        if !dir.is_empty() {
            stream.cwd(dir).await.map_err(map_ftp_err)?;
        }
    }

    Ok(stream)
}

/// Base [`SettingsField`] with all optional metadata cleared; callers override
/// the fields they care about via struct-update syntax.
fn base_field(key: &str, label: &str, field_type: FieldType) -> SettingsField {
    SettingsField {
        key: key.to_string(),
        label: label.to_string(),
        description: None,
        help_text: None,
        field_type,
        required: false,
        default: None,
        placeholder: None,
        supports_env_expansion: false,
        supports_tilde_expansion: false,
        visible_when: None,
    }
}

/// Convenience constructor for a [`SelectOption`].
fn opt(value: &str, label: &str) -> SelectOption {
    SelectOption {
        value: value.to_string(),
        label: label.to_string(),
        description: None,
    }
}

/// Connection fields: host, control port, then the TLS mode with its
/// insecure-FTP warning, so the encryption choice (which also sets the
/// usual port) is made before any credential is typed.
fn connection_fields() -> Vec<SettingsField> {
    let mut fields = vec![
        SettingsField {
            required: true,
            placeholder: example_placeholder("ftp.example.com"),
            supports_env_expansion: true,
            ..base_field("host", "Host", FieldType::Text)
        },
        SettingsField {
            required: true,
            default: Some(serde_json::json!(21)),
            description: Some("Control-channel port (990 for implicit FTPS)".to_string()),
            ..base_field("port", "Port", FieldType::Port)
        },
    ];
    fields.extend(tls_fields());
    fields
}

/// TLS mode + an insecure-FTP warning shown only for plain FTP.
fn tls_fields() -> Vec<SettingsField> {
    vec![
        SettingsField {
            required: true,
            default: Some(serde_json::json!("none")),
            // No description: the one cleartext warning is the callout below,
            // shown only for plain FTP (#10054).
            ..base_field(
                "tlsMode",
                "TLS mode",
                FieldType::Select {
                    options: vec![
                        opt("none", "None (plain FTP)"),
                        opt("explicit", "Explicit (STARTTLS)"),
                        opt("implicit", "Implicit"),
                    ],
                },
            )
        },
        // Display-only callout: only visible while TLS Mode is "none".
        SettingsField {
            description: Some(
                "Plain FTP transmits credentials and data in cleartext. \
                     Use FTPS if the server supports it."
                    .to_string(),
            ),
            visible_when: Some(Condition {
                field: "tlsMode".to_string(),
                equals: serde_json::json!("none"),
                ..Default::default()
            }),
            ..base_field(
                "tlsWarning",
                "",
                FieldType::Notice {
                    severity: NoticeSeverity::Warning,
                },
            )
        },
    ]
}

/// Authentication fields: anonymous toggle + conditional username/password and
/// the shared "Save credentials" row every password type has (#10054).
fn authentication_fields() -> Vec<SettingsField> {
    let not_anonymous = Condition {
        field: "anonymous".to_string(),
        equals: serde_json::json!(false),
        ..Default::default()
    };
    vec![
        SettingsField {
            default: Some(serde_json::json!(false)),
            description: Some("Log in as the anonymous user".to_string()),
            ..base_field("anonymous", "Use anonymous login", FieldType::Boolean)
        },
        SettingsField {
            supports_env_expansion: true,
            visible_when: Some(not_anonymous.clone()),
            ..base_field("username", "Username", FieldType::Text)
        },
        SettingsField {
            supports_env_expansion: true,
            visible_when: Some(not_anonymous.clone()),
            ..base_field("password", "Password", FieldType::Password)
        },
        SettingsField {
            default: Some(serde_json::json!(false)),
            description: Some(SAVE_PASSWORD_DESCRIPTION.to_string()),
            // Mode-neutral: the editor appends where the secret goes for the
            // active credential storage mode, as for SSH.
            help_text: Some(
                "When enabled, termiHub adds the password to saved passwords \
                     (Settings ▸ Passwords) so you are not asked on every \
                     connection. The password is never written to the connection file."
                    .to_string(),
            ),
            visible_when: Some(not_anonymous),
            ..base_field(SAVE_PASSWORD_KEY, SAVE_PASSWORD_LABEL, FieldType::Boolean)
        },
    ]
}

/// FTP options: data mode, transfer type, initial directory.
fn options_fields() -> Vec<SettingsField> {
    vec![
        SettingsField {
            default: Some(serde_json::json!("passive")),
            ..base_field(
                "mode",
                "Mode",
                FieldType::Select {
                    options: vec![opt("passive", "Passive"), opt("active", "Active")],
                },
            )
        },
        SettingsField {
            default: Some(serde_json::json!("binary")),
            ..base_field(
                "transferType",
                "Transfer",
                FieldType::Select {
                    options: vec![opt("binary", "Binary"), opt("ascii", "ASCII")],
                },
            )
        },
        SettingsField {
            supports_env_expansion: true,
            placeholder: example_placeholder("/pub"),
            ..base_field("initialDirectory", "Initial dir", FieldType::Text)
        },
    ]
}

/// Advanced fields: connect timeout and keep-alive.
fn advanced_fields() -> Vec<SettingsField> {
    vec![
        SettingsField {
            default: Some(serde_json::json!(30)),
            ..base_field(
                crate::connection::CONNECT_TIMEOUT_KEY,
                "Connect timeout (s)",
                FieldType::Number {
                    min: Some(1.0),
                    max: None,
                },
            )
        },
        SettingsField {
            default: Some(serde_json::json!(60)),
            description: Some(
                "Send a periodic NOOP to keep an idle connection alive (0 disables it)".to_string(),
            ),
            ..base_field(
                "keepAliveSecs",
                "Keep-alive (s)",
                FieldType::Number {
                    min: Some(0.0),
                    max: None,
                },
            )
        },
    ]
}

#[async_trait::async_trait]
impl ConnectionType for Ftp {
    fn type_id(&self) -> &str {
        "ftp"
    }

    fn display_name(&self) -> &str {
        "FTP"
    }

    fn settings_schema(&self) -> SettingsSchema {
        // The shared editor skeleton (#9102).
        EditorSkeleton {
            connection: connection_fields(),
            authentication: authentication_fields(),
            options: vec![options_group("ftp", "FTP", options_fields())],
            advanced: advanced_fields(),
            ..Default::default()
        }
        .into_schema()
    }

    fn capabilities(&self) -> Capabilities {
        Capabilities {
            monitoring: false,
            file_browser: true,
            graphical: false,
            resize: false,
            persistent: false,
            // FTP has no interactive shell: the desktop opens it straight into a
            // browser-only tab with no terminal session (#1335).
            terminal: false,
            // FTP has no port-forwarding mechanism.
            tunneling: false,
        }
    }

    async fn connect(&mut self, settings: serde_json::Value) -> Result<(), SessionError> {
        if self.client.is_some() {
            return Err(SessionError::AlreadyExists("Already connected".to_string()));
        }

        let config = parse_settings(settings)?.expand();

        if config.host.is_empty() {
            return Err(SessionError::InvalidConfig(
                "Host must not be empty".to_string(),
            ));
        }
        if !config.anonymous && config.username.is_empty() {
            return Err(SessionError::InvalidConfig(
                "Username must not be empty for non-anonymous login".to_string(),
            ));
        }

        info!(
            host = %config.host,
            port = config.port,
            tls = ?config.tls_mode,
            "Connecting FTP session"
        );

        let stream = tokio::time::timeout(config.connect_timeout(), establish(&config))
            .await
            .map_err(|_| {
                SessionError::SpawnFailed(connection_timeout_message(
                    &config.host,
                    config.port,
                    config.connect_timeout_secs,
                ))
            })??;

        // Bind the browser and start the idle keep-alive task (if enabled) on its
        // shared control connection.
        let keep_alive_interval = config.keep_alive_interval();
        let browser = FtpFileBrowser::new(config);
        if let Some(interval) = keep_alive_interval {
            let shared = browser.shared_client();
            self.keep_alive = Some(tokio::spawn(keep_alive_loop(shared, interval)));
        }

        self.client = Some(stream);
        self.browser = Some(Arc::new(browser));
        Ok(())
    }

    /// Connect, aborting the TCP-connect / TLS / login handshake promptly when
    /// `cancel` fires instead of waiting out the connect timeout.
    /// FTP registers nothing on `self` until [`connect`](Self::connect) fully
    /// succeeds, so dropping the in-flight connect on cancel leaks nothing.
    async fn connect_cancellable(
        &mut self,
        settings: serde_json::Value,
        cancel: Option<CancellationToken>,
    ) -> Result<(), SessionError> {
        super::race_connect(cancel, self.connect(settings)).await
    }

    async fn disconnect(&mut self) -> Result<(), SessionError> {
        // Stop the keep-alive task first so it never touches a closing stream.
        if let Some(handle) = self.keep_alive.take() {
            handle.abort();
        }
        // Drop the browser (closing its own control connection, if opened).
        self.browser = None;
        // End the silent output stream: the session manager sees EOF and settles.
        self.output_tx
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        if let Some(mut client) = self.client.take() {
            if let Err(e) = client.quit().await {
                debug!("FTP QUIT failed during disconnect: {e}");
            }
            debug!("FTP session disconnected");
        }
        Ok(())
    }

    fn is_connected(&self) -> bool {
        self.client.is_some()
    }

    fn write(&self, _data: &[u8]) -> Result<(), SessionError> {
        // FTP has no terminal input channel; keystrokes are meaningless here.
        Ok(())
    }

    fn resize(&self, _cols: u16, _rows: u16) -> Result<(), SessionError> {
        // FTP has no terminal to resize.
        Ok(())
    }

    fn subscribe_output(&self) -> OutputReceiver {
        // No terminal output, but the stream must stay open until disconnect:
        // its end is what tells the session manager the session is over (#4017).
        let (tx, rx) = tokio::sync::mpsc::channel(1);
        *self
            .output_tx
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(tx);
        rx
    }

    fn monitoring(&self) -> Option<&dyn MonitoringProvider> {
        None
    }

    fn file_browser(&self) -> Option<&dyn FileBrowser> {
        self.browser
            .as_ref()
            .map(|b| b.as_ref() as &dyn FileBrowser)
    }

    fn file_browser_handle(&self) -> Option<Arc<dyn FileBrowser + Send + Sync>> {
        self.browser
            .as_ref()
            .map(|b| b.clone() as Arc<dyn FileBrowser + Send + Sync>)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::connection::validate_settings;

    #[test]
    fn type_id() {
        assert_eq!(Ftp::new().type_id(), "ftp");
    }

    /// `ftp_config_of` recovers the connection settings backing an FTP browser
    /// through a `&dyn FileBrowser`, so a session-scoped caller can launch a
    /// queued FTP transfer server-side without the frontend ever holding the
    /// credentials.
    #[test]
    fn ftp_config_of_recovers_settings_from_dyn_browser() {
        let config = FtpConfig {
            host: "ftp.example.test".to_string(),
            username: "alice".to_string(),
            password: Some("s3cret".to_string()),
            ..FtpConfig::default()
        };
        let browser = FtpFileBrowser::new(config);
        let dyn_browser: &dyn FileBrowser = &browser;

        let recovered = ftp_config_of(dyn_browser).expect("FTP browser must expose its config");
        assert_eq!(recovered.host, "ftp.example.test");
        assert_eq!(recovered.username, "alice");
        assert_eq!(recovered.password.as_deref(), Some("s3cret"));
    }

    /// A non-FTP browser downcasts to `None`, so the resolver never mistakes
    /// another backend for FTP.
    #[test]
    fn ftp_config_of_returns_none_for_non_ftp_browser() {
        let local = crate::files::local::LocalFileBrowser::new();
        let dyn_browser: &dyn FileBrowser = &local;
        assert!(ftp_config_of(dyn_browser).is_none());
    }

    #[test]
    fn display_name() {
        assert_eq!(Ftp::new().display_name(), "FTP");
    }

    #[test]
    fn capabilities() {
        let caps = Ftp::new().capabilities();
        assert!(caps.file_browser);
        assert!(!caps.monitoring);
        assert!(!caps.resize);
        assert!(!caps.persistent);
        // FTP has no interactive shell: it must report terminal-less so the
        // desktop opens it into a browser-only tab with no terminal session (#1335).
        assert!(!caps.terminal);
    }

    #[test]
    fn not_connected_initially() {
        assert!(!Ftp::new().is_connected());
    }

    #[test]
    fn default_creates_disconnected() {
        assert!(!Ftp::default().is_connected());
    }

    // --- #2901: unified `connectTimeoutSecs` schema key + tolerant parse ---

    #[test]
    fn schema_connect_timeout_uses_unified_key() {
        let schema = Ftp::new().settings_schema();
        let field = find_field(&schema, "connectTimeoutSecs");
        assert_eq!(field.default, Some(serde_json::json!(30)));
        let legacy = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .any(|f| f.key == "timeoutSecs");
        assert!(!legacy, "the legacy `timeoutSecs` schema key must be gone");
    }

    #[test]
    fn parse_settings_accepts_legacy_and_unified_keys() {
        let legacy = parse_settings(serde_json::json!({ "host": "h", "timeoutSecs": 45 })).unwrap();
        assert_eq!(legacy.connect_timeout_secs, 45);
        let unified =
            parse_settings(serde_json::json!({ "host": "h", "connectTimeoutSecs": 12 })).unwrap();
        assert_eq!(unified.connect_timeout_secs, 12);
    }

    #[test]
    fn parse_settings_with_both_keys_prefers_unified_key() {
        // A bag carrying both keys must not fail serde's duplicate-field check.
        let cfg = parse_settings(serde_json::json!({
            "host": "h",
            "timeoutSecs": 45,
            "connectTimeoutSecs": 12
        }))
        .expect("both keys present must still parse");
        assert_eq!(cfg.connect_timeout_secs, 12);
    }

    /// The FTP editor follows the shared skeleton (#9102): the TLS choice sits
    /// with the address, before the credentials; timeouts sit in Advanced.
    #[test]
    fn schema_follows_the_editor_skeleton() {
        let schema = Ftp::new().settings_schema();
        let layout: Vec<(&str, &str, bool, Vec<&str>)> = schema
            .groups
            .iter()
            .map(|g| {
                (
                    g.key.as_str(),
                    g.label.as_str(),
                    g.collapsed,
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
                    false,
                    vec!["host", "port", "tlsMode", "tlsWarning"]
                ),
                (
                    "authentication",
                    "Authentication",
                    false,
                    vec!["anonymous", "username", "password", "savePassword"]
                ),
                (
                    "ftp",
                    "FTP options",
                    false,
                    vec!["mode", "transferType", "initialDirectory"]
                ),
                (
                    "advanced",
                    "Advanced",
                    true,
                    vec!["connectTimeoutSecs", "keepAliveSecs"]
                ),
            ]
        );
        assert_eq!(
            find_field(&schema, "connectTimeoutSecs").label,
            "Connect timeout (s)"
        );
    }

    /// Look up a field by key across all groups.
    fn find_field<'a>(schema: &'a SettingsSchema, key: &str) -> &'a SettingsField {
        schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == key)
            .unwrap_or_else(|| panic!("field {key} not found"))
    }

    #[test]
    fn schema_port_defaults_to_21() {
        let schema = Ftp::new().settings_schema();
        let port = find_field(&schema, "port");
        assert!(matches!(port.field_type, FieldType::Port));
        assert_eq!(port.default, Some(serde_json::json!(21)));
    }

    #[test]
    fn schema_tls_mode_default_and_options() {
        let schema = Ftp::new().settings_schema();
        let tls = find_field(&schema, "tlsMode");
        assert_eq!(tls.default, Some(serde_json::json!("none")));
        match &tls.field_type {
            FieldType::Select { options } => {
                let values: Vec<&str> = options.iter().map(|o| o.value.as_str()).collect();
                assert_eq!(values, vec!["none", "explicit", "implicit"]);
            }
            other => panic!("tlsMode should be a select, got {other:?}"),
        }
    }

    #[test]
    fn schema_has_tls_warning_notice_only_for_plain_ftp() {
        // The inline insecure-FTP warning is a display-only notice field that is
        // conditionally visible only while TLS Mode is "none". Assert against the
        // serialized schema so the test does not depend on the internal enum.
        let schema = Ftp::new().settings_schema();
        let field = find_field(&schema, "tlsWarning");
        assert!(
            matches!(field.field_type, FieldType::Notice { .. }),
            "tlsWarning should be a notice field"
        );
        let cond = field
            .visible_when
            .as_ref()
            .expect("tlsWarning should be conditionally visible");
        assert_eq!(cond.field, "tlsMode");
        assert_eq!(cond.equals, serde_json::json!("none"));
        // The warning message is carried in the field description.
        assert!(field
            .description
            .as_ref()
            .is_some_and(|d| d.to_lowercase().contains("cleartext")));
    }

    #[test]
    fn config_defaults_suppress_security_warning_to_false() {
        // Round-trips through JSON without referencing the field name directly,
        // so this test stays valid even as the struct evolves.
        let json = serde_json::to_value(FtpConfig::default()).unwrap();
        assert_eq!(json["suppressSecurityWarning"], serde_json::json!(false));
    }

    #[test]
    fn config_deserializes_suppress_security_warning() {
        let cfg: FtpConfig = serde_json::from_value(serde_json::json!({
            "host": "ftp.example.com",
            "suppressSecurityWarning": true,
        }))
        .unwrap();
        assert!(cfg.suppress_security_warning);
    }

    /// The TLS mode select says nothing about plain FTP (#10054): the one
    /// cleartext warning is the `tlsWarning` callout, shown only for plain FTP,
    /// so choosing FTPS leaves no warning behind.
    #[test]
    fn schema_tls_mode_carries_no_static_cleartext_warning() {
        let schema = Ftp::new().settings_schema();
        let tls = find_field(&schema, "tlsMode");
        assert_eq!(tls.description, None);
        assert_eq!(tls.help_text, None);
        let cleartext: Vec<&str> = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .filter(|f| {
                let text = format!(
                    "{} {}",
                    f.description.as_deref().unwrap_or(""),
                    f.help_text.as_deref().unwrap_or("")
                );
                text.to_lowercase().contains("cleartext")
            })
            .map(|f| f.key.as_str())
            .collect();
        assert_eq!(cleartext, vec!["tlsWarning"]);
    }

    /// FTP has the shared "Save credentials" row every password type has
    /// (#10054): same key, label and description, default off, hidden with
    /// the password while anonymous login is on.
    #[test]
    fn schema_has_the_shared_save_credentials_row() {
        use crate::connection::save_password::{
            SAVE_PASSWORD_DESCRIPTION, SAVE_PASSWORD_KEY, SAVE_PASSWORD_LABEL,
        };
        let schema = Ftp::new().settings_schema();
        let field = find_field(&schema, SAVE_PASSWORD_KEY);
        assert_eq!(field.label, SAVE_PASSWORD_LABEL);
        assert_eq!(
            field.description.as_deref(),
            Some(SAVE_PASSWORD_DESCRIPTION)
        );
        assert!(matches!(field.field_type, FieldType::Boolean));
        assert_eq!(field.default, Some(serde_json::json!(false)));
        assert_eq!(
            serde_json::to_value(&field.visible_when).unwrap(),
            serde_json::to_value(&find_field(&schema, "password").visible_when).unwrap(),
            "the row shows and hides with the password"
        );
    }

    /// The flag is a desktop storage hint, not a connect setting: a saved
    /// FTP connection carrying it still parses.
    #[test]
    fn config_accepts_the_save_credentials_flag() {
        let cfg = parse_settings(serde_json::json!({
            "host": "ftp.example.com",
            "username": "u",
            "savePassword": true,
        }))
        .expect("savePassword must not break FTP settings");
        assert_eq!(cfg.username, "u");
    }

    #[test]
    fn schema_username_password_hidden_when_anonymous() {
        let schema = Ftp::new().settings_schema();
        for key in ["username", "password", "savePassword"] {
            let field = find_field(&schema, key);
            let cond = field
                .visible_when
                .as_ref()
                .unwrap_or_else(|| panic!("{key} should be conditionally visible"));
            assert_eq!(cond.field, "anonymous");
            assert_eq!(cond.equals, serde_json::json!(false));
        }
    }

    #[test]
    fn schema_serializes_with_all_groups_and_conditions() {
        let schema = Ftp::new().settings_schema();
        let json = serde_json::to_value(&schema).unwrap();
        let groups = json["groups"].as_array().unwrap();
        assert_eq!(groups.len(), 4);
        // Round-trips cleanly.
        let back: SettingsSchema = serde_json::from_value(json.clone()).unwrap();
        assert_eq!(back.groups.len(), 4);
        // The conditional visibility survives serialization as `visibleWhen`.
        let serialized = serde_json::to_string(&schema).unwrap();
        assert!(serialized.contains("visibleWhen"));
        assert!(serialized.contains("\"anonymous\""));
    }

    #[test]
    fn schema_validates_required_host() {
        let schema = Ftp::new().settings_schema();
        let errors = validate_settings(&schema, &serde_json::json!({ "port": 21 }));
        assert!(errors.iter().any(|e| e.field == "host"));
    }

    #[tokio::test]
    async fn connect_empty_host_fails() {
        let mut ftp = Ftp::new();
        let result = ftp
            .connect(serde_json::json!({ "host": "", "username": "u" }))
            .await;
        assert!(matches!(result, Err(SessionError::InvalidConfig(_))));
    }

    #[tokio::test]
    async fn connect_missing_username_when_not_anonymous_fails() {
        let mut ftp = Ftp::new();
        let result = ftp
            .connect(serde_json::json!({ "host": "ftp.example.com", "anonymous": false }))
            .await;
        assert!(matches!(result, Err(SessionError::InvalidConfig(_))));
    }

    /// A pre-cancelled token aborts the connect before any TCP/TLS/login I/O is
    /// attempted (the config points at a would-be-real server) and surfaces the
    /// shared cancellation error, leaving the backend disconnected.
    #[tokio::test]
    async fn connect_cancellable_precancelled_aborts_before_connecting() {
        let mut ftp = Ftp::new();
        let token = CancellationToken::new();
        token.cancel();
        let result = ftp
            .connect_cancellable(
                serde_json::json!({ "host": "ftp.example.com", "username": "u" }),
                Some(token),
            )
            .await;
        assert!(
            matches!(&result, Err(SessionError::SpawnFailed(m)) if m.contains("cancelled")),
            "expected cancellation error, got {result:?}"
        );
        assert!(!ftp.is_connected());
    }

    /// With no token the cancellable path behaves exactly as `connect`: the same
    /// invalid config fails the same way.
    #[tokio::test]
    async fn connect_cancellable_none_matches_connect() {
        let settings = serde_json::json!({ "host": "", "username": "u" });
        let plain = Ftp::new().connect(settings.clone()).await;
        let cancellable = Ftp::new().connect_cancellable(settings, None).await;
        assert!(matches!(plain, Err(SessionError::InvalidConfig(_))));
        assert!(matches!(cancellable, Err(SessionError::InvalidConfig(_))));
    }

    /// Regression (#4017): the output stream used to be closed on return, so the
    /// session manager ended every FTP session right after connect and the
    /// sidebar file browser could no longer list it. It must stay open until
    /// disconnect.
    #[tokio::test]
    async fn output_stream_stays_open_until_disconnect() {
        use tokio::sync::mpsc::error::TryRecvError;

        let mut ftp = Ftp::new();
        let mut rx = ftp.subscribe_output();
        assert_eq!(
            rx.try_recv(),
            Err(TryRecvError::Empty),
            "closed before disconnect"
        );
        ftp.disconnect().await.expect("disconnect");
        assert_eq!(rx.recv().await, None, "the stream ends on disconnect");
    }

    #[tokio::test]
    async fn disconnect_when_not_connected_is_noop() {
        let mut ftp = Ftp::new();
        ftp.disconnect().await.expect("disconnect should not fail");
    }

    #[test]
    fn write_and_resize_are_noops() {
        let ftp = Ftp::new();
        assert!(ftp.write(b"ignored").is_ok());
        assert!(ftp.resize(80, 24).is_ok());
    }

    #[test]
    fn data_mode_chain_prefers_epsv_then_pasv_for_passive() {
        // Passive connections try EPSV first, then fall back to classic PASV.
        assert_eq!(
            data_mode_chain(FtpDataMode::Passive),
            vec![Mode::ExtendedPassive, Mode::Passive]
        );
    }

    #[test]
    fn data_mode_chain_active_has_no_fallback() {
        assert_eq!(data_mode_chain(FtpDataMode::Active), vec![Mode::Active]);
    }

    #[test]
    fn establish_uses_extended_passive_as_first_choice() {
        // `establish` selects the head of the chain; for the default (passive)
        // config that is extended passive (EPSV).
        let first = data_mode_chain(FtpConfig::default().mode)
            .into_iter()
            .next()
            .unwrap();
        assert_eq!(first, Mode::ExtendedPassive);
    }

    #[test]
    fn connect_timeout_message_is_actionable() {
        // The connect-timeout message names the endpoint and suggests remedies.
        let msg = connection_timeout_message("ftp.example.com", 21, 30);
        assert!(msg.contains("ftp.example.com:21"), "names host:port: {msg}");
        assert!(msg.contains("30s"), "names the timeout: {msg}");
        let lower = msg.to_lowercase();
        assert!(lower.contains("firewall"), "suggests firewall check: {msg}");
        assert!(
            lower.contains("server is running"),
            "suggests server check: {msg}"
        );
    }

    #[test]
    fn file_browser_none_until_connected_then_some() {
        let mut ftp = Ftp::new();
        // No browser before connecting.
        assert!(ftp.file_browser().is_none());
        assert!(ftp.file_browser_handle().is_none());
        // Once a browser is bound (as `connect` does), it is exposed.
        ftp.browser = Some(Arc::new(FtpFileBrowser::new(FtpConfig::default())));
        assert!(ftp.file_browser().is_some());
        assert!(ftp.file_browser_handle().is_some());
    }
}
