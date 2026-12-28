//! Telnet backend implementing [`ConnectionType`].
//!
//! Uses a raw TCP socket with telnet protocol handling: IAC command filtering,
//! window-size (NAWS, RFC 1073), terminal-type (RFC 1091), ECHO (RFC 857) and
//! SUPPRESS-GO-AHEAD (RFC 858) negotiation — see `negotiation` — an optional
//! local line-editing input mode — see `line_editor` — plus an optional
//! prompt-driven auto-login — see `auto_login` — and the optional SSH route
//! through the shared Jump host chain — see `route` (#9147). This is the canonical telnet implementation, used by both
//! the desktop and agent crates (the desktop crate previously had its own
//! implementation in `app/src-tauri/src/terminal/telnet.rs`).

mod auto_login;
mod line_editor;
mod negotiation;
mod reader;
mod route;
mod schema;

use std::io::Write;
use std::net::TcpStream;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tracing::{debug, info, warn};

use crate::config::{expand_config_value, TelnetConfig};
use crate::connection::connect_progress::{self, ConnectStage};
use crate::connection::{
    AutoLoginFailure, Capabilities, ConnectionType, EndCauseSlot, OutputReceiver, OutputSender,
    SessionEndCause, SettingsSchema, TelnetCommand,
};
use crate::errors::SessionError;
use crate::files::FileBrowser;
use crate::monitoring::MonitoringProvider;

use crate::output::early::EarlyOutput;
use tokio_util::sync::CancellationToken;

pub use auto_login::{
    AutoLoginConfig, DEFAULT_AUTO_LOGIN_TIMEOUT_SECS, DEFAULT_LOGIN_PROMPT, DEFAULT_PASSWORD_PROMPT,
};
use line_editor::{prepare_input, LineEditor};
pub use negotiation::{InputMode, DEFAULT_TERMINAL_TYPE};
use negotiation::{Negotiator, DO, DONT, IAC, SB, SE, WILL, WONT};

/// Read timeout for the reader thread (allows periodic alive checks and the
/// auto-login prompt timeout).
const READ_TIMEOUT: Duration = Duration::from_millis(100);

/// Write timeout on the socket (#4394): a `write` to a peer that stopped
/// reading (or vanished without FIN/RST) fails after this long without
/// progress instead of parking until TCP gives up. Defence in depth behind
/// [`interrupt_io`](ConnectionType::interrupt_io), which a tab close uses to
/// end such a write at once. Generous, because it applies to every send —
/// keystrokes and negotiation replies alike — and only a stalled peer hits it.
const WRITE_TIMEOUT: Duration = Duration::from_secs(30);

/// Upper bound on a buffered subnegotiation payload. Real payloads (TTYPE
/// SEND, NAWS, …) are a few bytes; a runaway `IAC SB` without `IAC SE` must
/// not grow memory without bound — excess bytes are discarded.
const MAX_SUBNEG_LEN: usize = 512;

/// `authMethod` value that enables auto-login.
const AUTH_METHOD_AUTO_LOGIN: &str = "password";

/// Default telnet port used when the `port` setting is absent or invalid.
const DEFAULT_PORT: u16 = 23;

/// Parse the `port` setting into a `u16`, defaulting to [`DEFAULT_PORT`].
///
/// Accepts either a JSON number or a numeric string. An out-of-range value is
/// **rejected** rather than silently rewritten: the numeric branch uses a
/// checked [`u16::try_from`] instead of a wrapping `as` cast, so a numeric
/// `70000` falls back to the default exactly as the string `"70000"` already
/// did — the two branches now agree (#2916).
/// Previously `n as u16` truncated (`65536` → `0`, `70000` → `4464`), silently
/// targeting the wrong port. Mirrors the SSH backend's fix.
fn parse_port_setting(port: Option<&serde_json::Value>) -> u16 {
    port.and_then(|v| {
        v.as_u64()
            .and_then(|n| u16::try_from(n).ok())
            .or_else(|| v.as_str().and_then(|s| s.parse::<u16>().ok()))
    })
    .unwrap_or(DEFAULT_PORT)
}

/// Telnet backend using a raw TCP socket, implementing [`ConnectionType`].
///
/// # Lifecycle
///
/// 1. Create with [`Telnet::new()`] (disconnected state).
/// 2. Call [`connect()`](ConnectionType::connect) with settings JSON.
/// 3. Use [`write()`](ConnectionType::write),
///    [`subscribe_output()`](ConnectionType::subscribe_output) for I/O.
/// 4. Call [`disconnect()`](ConnectionType::disconnect) to clean up.
pub struct Telnet {
    /// State is `None` when disconnected, `Some` when connected.
    state: Option<ConnectedState>,
    /// The output sender is stored so `subscribe_output()` can replace
    /// the channel. The reader thread also holds a reference and picks up
    /// the replacement on its next iteration.
    output_tx: Arc<Mutex<Option<OutputSender>>>,
    /// Holds what the server sends between `connect` and the first
    /// `subscribe_output()` — e.g. a greeting written on accept (#4719).
    early_output: EarlyOutput,
    /// The current connect's auto-login report (#8752); `None` while
    /// disconnected and when auto-login is off. The reader thread holds the
    /// sender, so the channel closes when the session ends.
    auto_login_rx: Option<tokio::sync::watch::Receiver<Option<AutoLoginFailure>>>,
}

/// Internal state of an active telnet connection.
struct ConnectedState {
    writer: Arc<SharedWriter>,
    /// Option negotiation state, shared with the reader thread. Lock order is
    /// always `negotiator` → `writer` so size reports are written in order.
    negotiator: Arc<Mutex<Negotiator>>,
    /// Line-mode editor for keyboard input. Lock order is
    /// `negotiator` → `editor` → `writer`.
    editor: Mutex<LineEditor>,
    alive: Arc<AtomicBool>,
    /// The SSH forward the socket rides when the connection has jump hosts
    /// (#9147). Held for the session's lifetime: dropping it — on disconnect
    /// or when the state is dropped — closes the forward.
    _route: Option<route::RouteGuard>,
    /// Set to `true` by a graceful [`disconnect()`](ConnectionType::disconnect)
    /// before the state is dropped, so the [`Drop`] guard below becomes a no-op.
    /// The graceful path and the guard must never both tear the socket down.
    disconnected: bool,
}

impl Drop for ConnectedState {
    /// Best-effort synchronous teardown: guarantees the reader
    /// thread is stopped and the TCP socket is shut down even when the connected
    /// state is dropped WITHOUT a graceful
    /// [`disconnect()`](ConnectionType::disconnect) — a panic between spawn and
    /// store, an early `?` return, or a manager that forgets.
    ///
    /// Without this, `alive` stays `true` and the reader thread — which reads its
    /// own `try_clone()`'d socket, independent of the state's writer — would
    /// never notice the session ended and would leak forever. Clearing `alive`
    /// makes the reader loop exit on its next timeout, and `shutdown(Both)`
    /// unblocks it immediately. Both operations are synchronous and non-blocking,
    /// so they are safe to run directly in `Drop` (no runtime is awaited, nothing
    /// blocks — mandatory because `Drop` may run on a tokio worker thread). The
    /// shutdown error is swallowed, so this can never panic.
    ///
    /// When [`disconnect()`](ConnectionType::disconnect) already ran it set
    /// `disconnected = true` and this is a no-op, so the graceful path and this
    /// guard never both shut the socket down.
    fn drop(&mut self) {
        if self.disconnected {
            return;
        }
        self.alive.store(false, Ordering::SeqCst);
        let _ = self.writer.shutdown();
    }
}

impl Telnet {
    /// Create a new disconnected `Telnet` instance.
    pub fn new() -> Self {
        Self {
            state: None,
            output_tx: Arc::new(Mutex::new(None)),
            early_output: EarlyOutput::new(),
            auto_login_rx: None,
        }
    }
}

impl Telnet {
    /// Show line-mode local echo on the terminal. Non-blocking: `write()` may
    /// run on an async worker, so under output backpressure the echo is
    /// dropped (the typed text is still sent) rather than stalling input.
    fn echo_locally(&self, echo: Vec<u8>) {
        let sender = match self.output_tx.lock() {
            Ok(guard) => guard.clone(),
            Err(_) => None,
        };
        if let Some(sender) = sender {
            if sender.try_send(echo).is_err() {
                debug!("Telnet local echo dropped (output channel full or closed)");
            }
        }
    }
}

/// Map a poisoned-lock error into a [`SessionError`].
fn lock_error(what: &str, e: impl std::fmt::Display) -> SessionError {
    SessionError::Io(std::io::Error::other(format!("Failed to lock {what}: {e}")))
}

impl Default for Telnet {
    fn default() -> Self {
        Self::new()
    }
}

/// Parser state for [`TelnetFilter`], persisted across TCP reads so an IAC
/// sequence split across a read boundary is resumed rather than mishandled.
enum FilterState {
    /// Ordinary data flow.
    Data,
    /// Saw an `IAC` byte; awaiting the command byte.
    Iac,
    /// Saw `IAC <cmd>` where `cmd` is DO/DONT/WILL/WONT; awaiting the option byte.
    Negotiate(u8),
    /// Inside a subnegotiation (after `IAC SB`); buffering payload until `IAC SE`.
    Subneg,
    /// Inside a subnegotiation and saw an `IAC`; the next byte is either `SE`
    /// (ends the subnegotiation) or an escaped/ignored byte that keeps it open.
    SubnegIac,
}

/// Stateful filter for telnet IAC command sequences.
///
/// A single [`TelnetFilter`] is created per connection and fed successive TCP
/// reads via [`filter()`](TelnetFilter::filter). Each call returns the
/// user-visible data with all IAC sequences stripped. Option commands and
/// complete subnegotiations are handed to the [`Negotiator`], whose replies
/// are appended to the caller's `responses` buffer (written back by the
/// caller, so the filter itself never touches a socket).
///
/// Because TCP delivers arbitrary chunk sizes, an IAC command or
/// subnegotiation can straddle a read boundary. The parser is a byte-at-a-time
/// state machine whose [`FilterState`] persists between calls, so a sequence
/// split across reads is resumed on the next chunk instead of leaking raw
/// bytes (a stray `0xFF`, dropped negotiation, or leaked subnegotiation
/// payload) into the terminal (#2331).
struct TelnetFilter {
    state: FilterState,
    /// Payload of the subnegotiation in progress (IAC-unescaped).
    subneg: Vec<u8>,
}

impl TelnetFilter {
    /// Create a new filter in the default (data) state.
    fn new() -> Self {
        Self {
            state: FilterState::Data,
            subneg: Vec::new(),
        }
    }

    /// Filter one chunk of raw telnet bytes, resuming from the state left by
    /// the previous call. Negotiation replies are appended to `responses`.
    fn filter(
        &mut self,
        data: &[u8],
        negotiator: &mut Negotiator,
        responses: &mut Vec<u8>,
    ) -> Vec<u8> {
        let mut output = Vec::with_capacity(data.len());

        for &byte in data {
            match self.state {
                FilterState::Data => {
                    if byte == IAC {
                        self.state = FilterState::Iac;
                    } else {
                        output.push(byte);
                    }
                }
                FilterState::Iac => match byte {
                    IAC => {
                        // Escaped 0xFF byte.
                        output.push(IAC);
                        self.state = FilterState::Data;
                    }
                    DO | DONT | WILL | WONT => {
                        // Await the option byte before responding.
                        self.state = FilterState::Negotiate(byte);
                    }
                    SB => {
                        self.subneg.clear();
                        self.state = FilterState::Subneg;
                    }
                    _ => {
                        // Two-byte command with no option (NOP, GA, unknown) — skip.
                        self.state = FilterState::Data;
                    }
                },
                FilterState::Negotiate(cmd) => {
                    negotiator.on_command(cmd, byte, responses);
                    self.state = FilterState::Data;
                }
                FilterState::Subneg => {
                    // Buffer the payload; only IAC can end/escape it.
                    if byte == IAC {
                        self.state = FilterState::SubnegIac;
                    } else {
                        self.push_subneg(byte);
                    }
                }
                FilterState::SubnegIac => {
                    // `IAC SE` ends the subnegotiation; `IAC IAC` is an escaped
                    // 0xFF payload byte and anything else is malformed — either
                    // way keep consuming the subnegotiation until a real `IAC SE`.
                    match byte {
                        SE => {
                            negotiator.on_subnegotiation(&self.subneg, responses);
                            self.subneg.clear();
                            self.state = FilterState::Data;
                        }
                        IAC => {
                            self.push_subneg(IAC);
                            self.state = FilterState::Subneg;
                        }
                        _ => self.state = FilterState::Subneg,
                    }
                }
            }
        }

        output
    }

    fn push_subneg(&mut self, byte: u8) {
        if self.subneg.len() < MAX_SUBNEG_LEN {
            self.subneg.push(byte);
        }
    }
}

/// Session options parsed from the settings beyond the transport
/// ([`TelnetConfig`]): the terminal type, the input mode and the optional
/// auto-login.
#[derive(Debug)]
struct SessionOptions {
    terminal_type: String,
    input_mode: InputMode,
    auto_login: Option<AutoLoginConfig>,
    /// Initial window size `(cols, rows)` reported via NAWS (#4102).
    size: (u16, u16),
}

/// Read an optional string setting.
fn str_setting<'a>(settings: &'a serde_json::Value, key: &str) -> Option<&'a str> {
    settings.get(key).and_then(|v| v.as_str())
}

/// Read an optional non-negative integer setting given as a JSON number or a
/// numeric string (the schema-driven form emits numbers as strings).
fn u64_setting(settings: &serde_json::Value, key: &str) -> Option<u64> {
    settings.get(key).and_then(|v| {
        v.as_u64()
            .or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()))
    })
}

/// Parse the terminal-type, input-mode and auto-login settings. A missing
/// `inputMode` (connections saved before the option existed) means character
/// mode. Auto-login is enabled
/// only when `authMethod` is `"password"`; the password itself is resolved by
/// the caller (credential store / prompt) and arrives in `password`.
fn parse_session_options(settings: &serde_json::Value) -> SessionOptions {
    let terminal_type = str_setting(settings, "terminalType")
        .unwrap_or(DEFAULT_TERMINAL_TYPE)
        .to_string();
    let auto_login =
        (str_setting(settings, "authMethod") == Some(AUTH_METHOD_AUTO_LOGIN)).then(|| {
            let timeout_secs = u64_setting(settings, "autoLoginTimeoutSecs")
                .filter(|s| *s > 0)
                .unwrap_or(DEFAULT_AUTO_LOGIN_TIMEOUT_SECS);
            AutoLoginConfig::new(
                expand_config_value(str_setting(settings, "username").unwrap_or("").trim()),
                // The password is a secret and is deliberately not expanded.
                str_setting(settings, "password").map(str::to_string),
                str_setting(settings, "loginPrompt").unwrap_or(DEFAULT_LOGIN_PROMPT),
                str_setting(settings, "passwordPrompt").unwrap_or(DEFAULT_PASSWORD_PROMPT),
                Duration::from_secs(timeout_secs),
            )
        });
    SessionOptions {
        terminal_type,
        input_mode: InputMode::from_setting(str_setting(settings, "inputMode")),
        auto_login,
        size: crate::config::terminal_size_from_settings(settings),
    }
}

/// Resolve + TCP-connect, abortable via an optional cancellation token.
///
/// With no token this is the plain blocking [`crate::net::connect_timeout_resolved`]
/// call the backend has always made — run inline on the caller's task, so the
/// non-cancelled path is unchanged. With a token the blocking connect runs on a
/// blocking thread and is raced against cancellation (`biased`, so an
/// already-cancelled token wins immediately), returning the shared
/// [`connect_cancelled`](super::connect_cancelled) error promptly instead of
/// blocking until the connect timeout. A cancelled connect leaves
/// the orphaned blocking task to finish and drop its socket on its own.
async fn connect_tcp_cancellable(
    host: String,
    port: u16,
    timeout: Duration,
    cancel: Option<CancellationToken>,
) -> Result<TcpStream, SessionError> {
    // Captured here so the report works on the blocking thread too (#5068).
    let progress = connect_progress::current();
    let do_connect = move || {
        crate::net::connect_timeout_resolved_reporting(&host, port, timeout, |addr| {
            if let Some(p) = &progress {
                p.report(
                    ConnectStage::Connect,
                    Some(format!("TCP connect to {addr}")),
                );
            }
        })
        // Refused / unreachable / DNS / timeout carry a typed kind (#5183).
        .map_err(|e| {
            crate::net::connect_failure(&host, port, &e, |e| {
                SessionError::SpawnFailed(format!("TCP connect failed: {e}"))
            })
        })
    };
    match cancel {
        None => do_connect(),
        Some(token) => {
            // Already cancelled — don't even start the blocking connect.
            if token.is_cancelled() {
                return Err(super::connect_cancelled());
            }
            let join = tokio::task::spawn_blocking(do_connect);
            tokio::select! {
                biased;
                _ = token.cancelled() => Err(super::connect_cancelled()),
                res = join => res.map_err(|e| {
                    SessionError::SpawnFailed(format!("TCP connect task failed: {e}"))
                })?,
            }
        }
    }
}

/// Open the SSH route ([`route::open`]), abortable like the direct connect:
/// an already-cancelled or cancelled token returns the shared
/// [`connect_cancelled`](super::connect_cancelled) error promptly and drops
/// the half-built route.
async fn open_route_cancellable(
    ssh_config: &crate::config::SshConfig,
    host: String,
    port: u16,
    cancel: Option<&CancellationToken>,
) -> Result<(u16, route::RouteGuard), SessionError> {
    let Some(token) = cancel else {
        return route::open(ssh_config, host, port).await;
    };
    if token.is_cancelled() {
        return Err(super::connect_cancelled());
    }
    tokio::select! {
        biased;
        _ = token.cancelled() => Err(super::connect_cancelled()),
        res = route::open(ssh_config, host, port) => res,
    }
}

/// The session socket's write side, shared by user input and the reader
/// thread's negotiation replies.
///
/// `order` serialises writes so each reaches the wire whole and in order. The
/// socket sits outside that lock so [`interrupt_io`](ConnectionType::interrupt_io)
/// can shut it down while a write parked in the kernel still holds `order`
/// (#4394). The shutdown goes through this very handle, never a `try_clone()`:
/// on Windows, `shutdown` on a duplicated handle of a socket that
/// `TcpStream::connect_timeout` connected can fail with `WSAENOTCONN` and
/// leave the connection fully open, so writes keep flowing (#4901).
pub(super) struct SharedWriter {
    order: Mutex<()>,
    stream: TcpStream,
    /// Why this connection ended on its own (#5696). Lives with the socket,
    /// so a reconnect of the same `Telnet` starts with an empty slot.
    end_cause: EndCauseSlot,
}

impl SharedWriter {
    pub(super) fn new(stream: TcpStream) -> Self {
        Self {
            order: Mutex::new(()),
            stream,
            end_cause: EndCauseSlot::new(),
        }
    }

    /// Shut both directions of the socket down. Does not take the write lock,
    /// so it never waits behind a parked write.
    fn shutdown(&self) -> std::io::Result<()> {
        self.stream.shutdown(std::net::Shutdown::Both)
    }

    /// The socket, for tests that inspect its options.
    #[cfg(test)]
    pub(super) fn stream(&self) -> &TcpStream {
        &self.stream
    }
}

/// Write `data` to the shared socket under its lock and flush.
///
/// A failed write ends the session (#5569). The error means the connection is
/// gone (`EPIPE`, `ECONNRESET`) or stalled past `WRITE_TIMEOUT`, and in the
/// stalled case `write_all` may have sent only part of `data`, so the stream
/// can no longer be trusted. Shutting the socket down wakes the reader thread,
/// which then ends the output stream; the tab shows the disconnect overlay
/// instead of swallowing every later keystroke. The serial backend ends its
/// session on a failed write the same way.
fn write_locked(writer: &SharedWriter, data: &[u8]) -> Result<(), SessionError> {
    let _order = writer.order.lock().map_err(|e| {
        SessionError::Io(std::io::Error::other(format!("Failed to lock writer: {e}")))
    })?;
    let mut stream = &writer.stream;
    if let Err(e) = stream.write_all(data).and_then(|()| stream.flush()) {
        warn!(error = %e, "Telnet write failed; ending the session");
        // Recorded before the shutdown: the reader then reads an end of
        // stream, which must not read as a clean server close (#5696).
        writer.end_cause.record(SessionEndCause::IoError);
        if let Err(shutdown) = writer.shutdown() {
            debug!("Telnet shutdown after a failed write: {shutdown}");
        }
        return Err(SessionError::Io(e));
    }
    Ok(())
}

/// Send the negotiator's opening offer (`IAC WILL NAWS`, plus `IAC DO SGA` in
/// character mode).
fn send_initial_offer(
    negotiator: &Mutex<Negotiator>,
    writer: &SharedWriter,
) -> Result<(), SessionError> {
    let mut negotiator = negotiator
        .lock()
        .map_err(|e| SessionError::SpawnFailed(format!("Failed to lock negotiator: {e}")))?;
    let offer = negotiator.initial_offer();
    if !offer.is_empty() {
        write_locked(writer, &offer)?;
    }
    Ok(())
}

#[async_trait::async_trait]
impl ConnectionType for Telnet {
    fn type_id(&self) -> &str {
        "telnet"
    }

    fn display_name(&self) -> &str {
        "Telnet"
    }

    fn settings_schema(&self) -> SettingsSchema {
        schema::settings_schema()
    }

    fn capabilities(&self) -> Capabilities {
        Capabilities {
            monitoring: false,
            file_browser: false,
            graphical: false,
            // Window size is propagated via NAWS (RFC 1073) when the server
            // agrees; a server that refuses simply keeps its own size.
            resize: true,
            persistent: false,
            terminal: true,
            // Telnet has no port-forwarding mechanism.
            tunneling: false,
        }
    }

    async fn connect(&mut self, settings: serde_json::Value) -> Result<(), SessionError> {
        self.connect_cancellable(settings, None).await
    }

    /// Connect, aborting the (blocking) DNS-resolve + TCP-connect promptly when
    /// `cancel` fires instead of waiting out the connect timeout.
    /// Nothing is stored on `self` until the connect fully succeeds. When
    /// `cancel` is `None` the connect runs inline exactly as before.
    async fn connect_cancellable(
        &mut self,
        settings: serde_json::Value,
        cancel: Option<CancellationToken>,
    ) -> Result<(), SessionError> {
        if self.state.is_some() {
            return Err(SessionError::AlreadyExists("Already connected".to_string()));
        }

        // Parse settings JSON into TelnetConfig.
        let host = settings
            .get("host")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let port: u16 = parse_port_setting(settings.get("port"));
        // Accept the connect timeout as a JSON number or a numeric string (the
        // schema-driven form emits numbers as strings); absent/invalid falls
        // back to the default budget via `TelnetConfig::connect_timeout`.
        let connect_timeout_secs = u64_setting(&settings, "connectTimeoutSecs");

        let config = TelnetConfig {
            host,
            port,
            connect_timeout_secs,
        };

        // Expand ${VAR} placeholders.
        let config = config.expand();

        if config.host.is_empty() {
            return Err(SessionError::InvalidConfig(
                "Host must not be empty".to_string(),
            ));
        }

        let options = parse_session_options(&settings);

        info!(host = %config.host, port = config.port, "Connecting telnet session");

        // Resolve the host via DNS before connecting. `connect_timeout` requires
        // an already-resolved `SocketAddr`, so a hostname (`router.local`,
        // `bbs.example.com`) must be resolved first — a bare IP-literal parse
        // would reject every hostname.
        // Through the jump hosts (#9147): the SSH forward on the innermost hop
        // dials the telnet server, and the socket connects to its loopback end.
        let (dial_host, dial_port, route_guard) = match route::route_ssh_config(&settings)? {
            Some(ssh_config) => {
                info!(
                    jump_host = %ssh_config.host,
                    hops = ssh_config.proxy_jump.len() + 1,
                    "Opening the telnet SSH route"
                );
                let (local_port, guard) = open_route_cancellable(
                    &ssh_config,
                    config.host.clone(),
                    config.port,
                    cancel.as_ref(),
                )
                .await?;
                ("127.0.0.1".to_string(), local_port, Some(guard))
            }
            None => {
                connect_progress::report(
                    ConnectStage::Resolve,
                    Some(format!("Resolving {}", config.host)),
                );
                (config.host.clone(), config.port, None)
            }
        };
        let stream =
            connect_tcp_cancellable(dial_host, dial_port, config.connect_timeout(), cancel).await?;

        // Enable TCP keepalive so a half-open connection (peer vanishes with no
        // FIN/RST — cable pull, NAT timeout, crashed host) is eventually torn
        // down by the OS instead of hanging in "Connected" forever. The dead
        // socket surfaces as a read error, the reader thread breaks, and the
        // session emits `terminal-exit` (#1123).
        crate::net::enable_tcp_keepalive(&stream);

        stream
            .set_read_timeout(Some(READ_TIMEOUT))
            .map_err(|e| SessionError::SpawnFailed(format!("Failed to set read timeout: {e}")))?;
        stream
            .set_write_timeout(Some(WRITE_TIMEOUT))
            .map_err(|e| SessionError::SpawnFailed(format!("Failed to set write timeout: {e}")))?;

        // Clone for the reader thread. `interrupt_io` must not use a clone; see
        // `SharedWriter`.
        let reader_stream = stream
            .try_clone()
            .map_err(|e| SessionError::SpawnFailed(format!("Failed to clone TCP stream: {e}")))?;

        let alive = Arc::new(AtomicBool::new(true));
        let writer = Arc::new(SharedWriter::new(stream));
        let negotiator = Arc::new(Mutex::new(
            Negotiator::new(&options.terminal_type)
                .with_input_mode(options.input_mode)
                .with_size(options.size.0, options.size.1),
        ));
        debug!(input_mode = ?options.input_mode, "Telnet input mode");

        // Proactively offer NAWS so servers that never ask still learn the
        // window size (and request SGA in character mode); a refusing server
        // answers DONT/WONT and nothing else changes.
        send_initial_offer(&negotiator, &writer)?;
        connect_progress::report(
            ConnectStage::Session,
            Some("Negotiating telnet options".to_string()),
        );

        // Set up the output channel. Its receiver is kept for the first
        // subscriber, so a greeting the server sends before anyone subscribes
        // waits there instead of being dropped (#4719).
        self.early_output.open(&self.output_tx);

        if options.auto_login.is_some() {
            // Never log the credentials themselves — only that auto-login is on.
            info!("Telnet auto-login enabled; waiting for the login prompt");
        }

        // Spawn reader thread: bridges sync TCP reads to async tokio channel,
        // answers option negotiation and drives the optional auto-login.
        let (auto_login_report, auto_login_rx) = tokio::sync::watch::channel(None);
        self.auto_login_rx = options.auto_login.is_some().then_some(auto_login_rx);
        reader::spawn(reader::ReaderContext {
            stream: reader_stream,
            writer: writer.clone(),
            negotiator: negotiator.clone(),
            alive: alive.clone(),
            output_tx: self.output_tx.clone(),
            auto_login: options.auto_login,
            auto_login_report,
        });

        self.state = Some(ConnectedState {
            writer,
            negotiator,
            editor: Mutex::new(LineEditor::new()),
            alive,
            _route: route_guard,
            disconnected: false,
        });

        Ok(())
    }

    async fn disconnect(&mut self) -> Result<(), SessionError> {
        if let Some(mut state) = self.state.take() {
            // Mark the graceful path so the `Drop` guard on `state` (which runs
            // when it goes out of scope at the end of this block) does not shut
            // the socket down a second time (double-teardown guard).
            state.disconnected = true;
            state.alive.store(false, Ordering::SeqCst);
            // Shut down the socket to unblock the reader thread.
            let _ = state.writer.shutdown();
            // Clear the sender to signal the reader thread to stop, and drop
            // an untaken connect-time receiver so a reader waiting on it stops.
            if let Ok(mut guard) = self.output_tx.lock() {
                *guard = None;
            }
            self.early_output.clear();
            self.auto_login_rx = None;
            debug!("Telnet session disconnected");
        }
        Ok(())
    }

    fn is_connected(&self) -> bool {
        self.state
            .as_ref()
            .is_some_and(|s| s.alive.load(Ordering::SeqCst))
    }

    fn end_cause(&self) -> Option<SessionEndCause> {
        self.state.as_ref().and_then(|s| s.writer.end_cause.get())
    }

    /// Shut the socket down so a `write` parked on a peer that stopped reading
    /// returns (#4394). The parked write holds the write lock, so this shuts
    /// the socket down without taking it (see `SharedWriter`).
    ///
    /// On Unix a `shutdown` wakes a thread blocked in `send` on that socket,
    /// which then fails (`EPIPE`). Windows does not promise to abort a
    /// blocking `send` that is already pending; there the socket's write
    /// timeout (`WRITE_TIMEOUT`) bounds the write instead. Either way the
    /// reader thread sees the shutdown and stops, and the peer sees the
    /// connection close.
    fn interrupt_io(&self) {
        if let Some(state) = self.state.as_ref() {
            state.alive.store(false, Ordering::SeqCst);
            if let Err(e) = state.writer.shutdown() {
                debug!("Telnet interrupt_io shutdown failed: {e}");
            }
        }
    }

    fn write(&self, data: &[u8]) -> Result<(), SessionError> {
        let state = self
            .state
            .as_ref()
            .ok_or_else(|| SessionError::NotRunning("Not connected".to_string()))?;
        let local_editing = state
            .negotiator
            .lock()
            .map_err(|e| lock_error("negotiator", e))?
            .local_line_editing();
        // Hold the editor lock through the socket write so concurrent writes
        // reach the wire in the order they were edited.
        let mut editor = state.editor.lock().map_err(|e| lock_error("editor", e))?;
        let edited = prepare_input(&mut editor, local_editing, data);
        if !edited.echo.is_empty() {
            self.echo_locally(edited.echo);
        }
        if edited.send.is_empty() {
            return Ok(());
        }
        write_locked(&state.writer, &edited.send)
    }

    /// Report the new window size to the server via `SB NAWS` (RFC 1073).
    ///
    /// The size is always remembered — a server that enables NAWS later gets
    /// it then — but only sent while NAWS is active. Disconnected or refused
    /// sessions return `Ok(())`: resize is best-effort, never an error.
    fn resize(&self, cols: u16, rows: u16) -> Result<(), SessionError> {
        let Some(state) = self.state.as_ref() else {
            return Ok(());
        };
        let mut negotiator = state.negotiator.lock().map_err(|e| {
            SessionError::Io(std::io::Error::other(format!(
                "Failed to lock negotiator: {e}"
            )))
        })?;
        if let Some(bytes) = negotiator.resize(cols, rows) {
            // Written while still holding the negotiator lock so concurrent
            // size reports reach the wire in order.
            write_locked(&state.writer, &bytes)?;
        }
        Ok(())
    }

    fn subscribe_output(&self) -> OutputReceiver {
        self.early_output.subscribe(&self.output_tx)
    }

    fn monitoring(&self) -> Option<&dyn MonitoringProvider> {
        None
    }

    fn file_browser(&self) -> Option<&dyn FileBrowser> {
        None
    }

    fn auto_login_watch(&self) -> Option<tokio::sync::watch::Receiver<Option<AutoLoginFailure>>> {
        self.auto_login_rx.clone()
    }

    /// Write `IAC BRK` (#9546) or `IAC AYT` (#9570) to the server, under the
    /// same write lock as typed input so it never lands inside another write.
    /// Text a line-mode editor still holds stays there: a command is not a
    /// line.
    fn send_telnet_command(&self, command: TelnetCommand) -> Option<Result<(), SessionError>> {
        let Some(state) = self.state.as_ref() else {
            return Some(Err(SessionError::NotRunning("Not connected".to_string())));
        };
        Some(write_locked(&state.writer, &[IAC, command.code()]))
    }
}

#[cfg(test)]
#[path = "auto_login_report_tests.rs"]
mod auto_login_report_tests;

#[cfg(test)]
mod tests;

#[cfg(test)]
#[path = "mode_tests.rs"]
mod mode_tests;

#[cfg(test)]
#[path = "interrupt_tests.rs"]
mod interrupt_tests;

#[cfg(test)]
#[path = "early_output_tests.rs"]
mod early_output_tests;

#[cfg(test)]
#[path = "eof_tests.rs"]
mod eof_tests;

#[cfg(test)]
#[path = "end_cause_tests.rs"]
mod end_cause_tests;

#[cfg(test)]
#[path = "route_tests.rs"]
mod route_tests;

#[cfg(test)]
#[path = "command_tests.rs"]
mod command_tests;
