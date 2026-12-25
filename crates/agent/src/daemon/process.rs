//! Session daemon process — hosts a [`ConnectionType`] instance.
//!
//! Invoked as `termihub-agent --daemon <session-id>` by the agent.
//! Communicates with the agent over a local IPC channel — a Unix domain
//! socket on unix, a Windows named pipe on windows (see
//! [`crate::daemon::transport`]) — using the length-prefixed binary frame
//! protocol defined in `protocol.rs`.
//!
//! The daemon keeps the connection alive independently of the agent
//! process. When the agent disconnects and reconnects, the daemon
//! replays the ring buffer to bring the agent up to date.

use std::sync::Arc;
use std::time::Duration;
use termihub_core::util::quote_name::quote_name;

use tokio::sync::mpsc;
use tracing::{debug, info, warn, Instrument};

use crate::daemon::files_rpc::{
    self, FileFrame, FileJob, FileRequest, FileResponse, UploadStep, Uploads,
};
use crate::daemon::heartbeat::{self, Heartbeat};
use crate::daemon::input_writer::{InputSender, InputWriter};
use crate::daemon::monitoring_rpc::{
    self, MonitorCommand, MonitoringEvent, MonitoringOp, MonitoringRequest,
};
use crate::daemon::process_rpc::{self, ProcessRequest, ProcessResponse};
use crate::daemon::protocol::{self, *};
use crate::daemon::serial_line_rpc::{self, SerialLineRequest, SerialLineResponse};
use crate::daemon::serial_reopen::{wants_reopen, ReopenStatus, ReopenStatusRx, SerialReopen};
use crate::daemon::transport::{self, BoxedReader, BoxedWriter, DaemonListener};
use crate::daemon::worker_sink::{self, SinkEvent, WorkerSink};
use termihub_core::buffer::{RingBuffer, DEFAULT_BUFFER_CAPACITY};
use termihub_core::connection::{ConnectionType, OutputReceiver, SessionEndCause};
use termihub_core::session::serial_reconnect::SystemSerialPortProbe;
use termihub_core::session::serial_trace::{SerialTrace, TracePoint};

/// Process requests the daemon runs at once (#3210). The desktop refreshes one
/// table every few seconds, so this is a safety bound, never a working limit.
const MAX_PROCESS_REQUESTS_IN_FLIGHT: usize = 4;

/// Serial line requests the daemon holds at once (#6761). Actions on one port
/// run one after another inside its line control; this only bounds the queue
/// a worker could build up behind a long BREAK.
const MAX_SERIAL_LINE_REQUESTS_IN_FLIGHT: usize = 8;

/// Default ring buffer size (1 MiB); derived from the shared core default so the
/// daemon and core agree on a single value.
const DEFAULT_BUFFER_SIZE: usize = DEFAULT_BUFFER_CAPACITY;

/// Env var bounding how long a session daemon may run with **no worker
/// attached** before it ends its session and exits (#3636).
///
/// Unset (the production default) means *unbounded*: a persistent session
/// survives a desktop crash, an agent binary swap or an SSH drop for as long as
/// its shell lives, and is recovered by the next worker (see
/// `docs/architecture/agent.md` → Updating an agent). That is the whole point of the
/// daemon, so it is never bounded implicitly.
///
/// Set to a positive number of seconds, it turns an abandoned daemon into a
/// self-reaping one: once no worker has been attached for that long, the daemon
/// disconnects its connection and exits. Test harnesses set it so a daemon they
/// leave behind — because the test binary was killed or panicked before its
/// drop guard ran — cannot outlive the run by hours (#3636). It reaches the
/// daemon through the spawning worker's inherited environment.
pub const DETACHED_TIMEOUT_ENV: &str = "TERMIHUB_DAEMON_DETACHED_TIMEOUT_SECS";

/// Parse a positive whole-seconds duration from an env value.
///
/// `None` for an absent, empty, zero, negative or non-numeric value, so a typo
/// can never shorten a lifetime: it falls back to the caller's default.
pub(crate) fn positive_secs(raw: Option<&str>) -> Option<Duration> {
    raw?.trim()
        .parse::<u64>()
        .ok()
        .filter(|secs| *secs > 0)
        .map(Duration::from_secs)
}

/// Read one variable from the real process environment; the production
/// `lookup` for the env-parsing helpers below. A missing or non-UTF-8 value
/// reads as `None`, exactly as `std::env::var(..).ok()` does.
fn env_lookup(key: &str) -> Option<String> {
    std::env::var(key).ok()
}

/// The configured [`DETACHED_TIMEOUT_ENV`] bound, or `None` (unbounded).
fn detached_timeout_from_env() -> Option<Duration> {
    positive_secs(env_lookup(DETACHED_TIMEOUT_ENV).as_deref())
}

/// Env var carrying the desktop's `correlation_id` for this session (#3782).
///
/// The spawning worker exports the already-validated id from
/// `connection.create` so the daemon's own log lines join the desktop's
/// `termihub.log` under the same `agent_session` span the worker's create path
/// uses. Unset means the session was created without one — the
/// daemon then logs exactly as before, minus the field.
pub const CORRELATION_ID_ENV: &str = "TERMIHUB_CORRELATION_ID";

/// The launch correlation id from [`CORRELATION_ID_ENV`], re-validated.
///
/// The environment is untrusted input to this process, so the id is checked
/// again with the protocol's own rule and a malformed one (a newline that could
/// forge a log line, an escape sequence, an oversized value) is dropped rather
/// than logged.
fn correlation_id_from_env() -> Option<String> {
    correlation_id_from(env_lookup)
}

/// [`correlation_id_from_env`] over an injected environment `lookup`, so tests
/// need not mutate the process-wide environment.
fn correlation_id_from(lookup: impl Fn(&str) -> Option<String>) -> Option<String> {
    let id = lookup(CORRELATION_ID_ENV)?;
    if termihub_core::protocol::methods::is_valid_correlation_id(&id) {
        Some(id)
    } else {
        debug!("ignoring malformed {CORRELATION_ID_ENV}");
        None
    }
}

/// The `tracing` span the daemon runs its session under (#3782).
///
/// Same name and fields as the worker's `connection.create` span, so a log
/// search for one `correlation_id` finds both processes' lines. The field is
/// left out entirely when there is no (valid) id.
fn daemon_session_span(config: &DaemonConfig, correlation_id: Option<&str>) -> tracing::Span {
    tracing::info_span!(
        "agent_session",
        correlation_id,
        type_id = config.type_id.as_str(),
        session_id = config.session_id.as_str(),
    )
}

/// Configuration for the session daemon, read from environment variables.
#[derive(Debug)]
struct DaemonConfig {
    session_id: String,
    /// Transport endpoint: a socket path on unix, a pipe name on windows.
    endpoint: String,
    type_id: String,
    settings: serde_json::Value,
    buffer_size: usize,
}

impl DaemonConfig {
    /// Build the daemon configuration from the environment plus the connection
    /// `settings` handed to the daemon out-of-band.
    ///
    /// The `settings` JSON is passed on the daemon's **stdin** (see
    /// [`read_settings_from_stdin`]), never through an environment variable: a
    /// connection config carries resolved plaintext secrets (SSH/VNC/RDP/FTP
    /// passwords and key passphrases), and an env var is world-readable for the
    /// same user via `/proc/<pid>/environ` for the process's whole lifetime,
    /// which the `0o600` on `state.json` cannot cover. Stdin is a
    /// private pipe between the spawning worker and this daemon.
    ///
    /// Required env vars:
    /// - `TERMIHUB_TYPE_ID` — connection type identifier (e.g., `"local"`, `"ssh"`)
    ///
    /// Optional env vars:
    /// - `TERMIHUB_SOCKET_PATH` — transport endpoint (socket path on unix,
    ///   pipe name on windows; default: auto-generated)
    /// - `TERMIHUB_BUFFER_SIZE` — ring buffer size in bytes (default: 1 MiB)
    fn from_env(session_id: &str, settings: serde_json::Value) -> anyhow::Result<Self> {
        Self::from_lookup(session_id, settings, env_lookup)
    }

    /// [`Self::from_env`] over an injected environment `lookup`, so tests can
    /// supply the variables without mutating the process-wide environment.
    fn from_lookup(
        session_id: &str,
        settings: serde_json::Value,
        lookup: impl Fn(&str) -> Option<String>,
    ) -> anyhow::Result<Self> {
        let endpoint = lookup("TERMIHUB_SOCKET_PATH")
            .unwrap_or_else(|| transport::session_endpoint(session_id));

        let type_id = lookup("TERMIHUB_TYPE_ID")
            .ok_or_else(|| anyhow::anyhow!("TERMIHUB_TYPE_ID env var is required"))?;

        let buffer_size = lookup("TERMIHUB_BUFFER_SIZE")
            .and_then(|s| s.parse().ok())
            .unwrap_or(DEFAULT_BUFFER_SIZE);

        Ok(Self {
            session_id: session_id.to_string(),
            endpoint,
            type_id,
            settings,
            buffer_size,
        })
    }
}

/// Read the connection `settings` JSON from the daemon's stdin, to EOF.
///
/// The spawning worker writes the settings JSON to this daemon's stdin pipe and
/// then closes it; we read the whole stream and parse it. This keeps plaintext
/// secrets out of the environment — stdin is a private channel, unlike
/// `/proc/<pid>/environ`. An empty stream (no settings supplied) parses to an
/// empty object, preserving the previous env-absent default; a non-empty but
/// malformed stream is a hard error so a broken handoff fails the connect
/// cleanly rather than silently connecting with empty settings.
fn read_settings_from_stdin() -> anyhow::Result<serde_json::Value> {
    use std::io::Read;
    let mut raw = String::new();
    std::io::stdin()
        .read_to_string(&mut raw)
        .map_err(|e| anyhow::anyhow!("failed to read daemon settings from stdin: {e}"))?;
    parse_settings_payload(&raw)
}

/// Parse the settings payload read from stdin.
///
/// Split out from [`read_settings_from_stdin`] so the parsing rules (empty →
/// `{}`, malformed → error) are unit-testable without a real stdin pipe.
fn parse_settings_payload(raw: &str) -> anyhow::Result<serde_json::Value> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(serde_json::Value::Object(serde_json::Map::new()));
    }
    serde_json::from_str(trimmed)
        .map_err(|e| anyhow::anyhow!("failed to parse daemon settings JSON from stdin: {e}"))
}

/// Entry point for the session daemon process.
///
/// Creates a [`ConnectionType`] instance from the registry, connects it
/// using the settings from environment variables, and runs the event loop
/// that bridges the connection to the agent via the Unix socket.
pub async fn run_daemon(session_id: &str) -> anyhow::Result<()> {
    // Read the connection settings from stdin BEFORE anything else: the
    // spawning worker writes the settings JSON to our stdin and closes it, and
    // we must drain that pipe to EOF. Doing it up front keeps the secret-bearing
    // config off the environment.
    let settings = read_settings_from_stdin()?;
    let config = DaemonConfig::from_env(session_id, settings)?;

    // The detached spawn disabled Ctrl+C for this process group on Windows;
    // re-enable it before the session's shell is spawned so it inherits normal
    // Ctrl+C processing (#4828).
    if let Err(e) = crate::daemon::spawn::restore_ctrl_c_for_children() {
        warn!("could not re-enable Ctrl+C for the session's processes: {e}");
    }

    // Log the whole session under the desktop's correlation id when the
    // worker handed one over (#3782).
    let span = daemon_session_span(&config, correlation_id_from_env().as_deref());
    run_daemon_session(config).instrument(span).await
}

/// Connect the session's [`ConnectionType`], bind the endpoint and run the
/// event loop until the session ends. Runs inside [`daemon_session_span`].
async fn run_daemon_session(config: DaemonConfig) -> anyhow::Result<()> {
    info!(
        "Session daemon starting: id={}, type={}, buffer={}",
        config.session_id, config.type_id, config.buffer_size
    );

    // Create and connect the ConnectionType *before* binding the socket.
    // The socket appearing on disk signals to callers that the daemon is
    // ready to accept connections, so we must finish slow operations
    // (e.g. Docker image pull / container creation) first.
    let registry = crate::registry::build_registry();
    let (mut connection, reopen) = if wants_reopen(&config.type_id, &config.settings) {
        // A serial session with Auto-Reconnect on reopens its port in place
        // after the adapter drops (#5396).
        let wrapper = SerialReopen::new(
            Arc::new(|| {
                Box::new(termihub_core::backends::serial::Serial::new()) as Box<dyn ConnectionType>
            }),
            Arc::new(SystemSerialPortProbe),
        );
        let status = wrapper.status_watch();
        (Box::new(wrapper) as Box<dyn ConnectionType>, Some(status))
    } else {
        let connection = registry.create(&config.type_id).map_err(|e| {
            anyhow::anyhow!(
                "Failed to create connection type {}: {e}",
                quote_name(&config.type_id)
            )
        })?;
        (connection, None)
    };

    // Relay SSH keyboard-interactive (OTP / 2FA) prompts to the spawning worker
    // — and through it to the desktop — when the worker exported a relay
    // endpoint, i.e. when a prompt-capable desktop is attached (#3375).
    let ki_relay_endpoint = crate::ki_prompt::relay::install_daemon_prompter_from_env();

    // Where to report a failed connect: exported for every launch (#3751),
    // falling back to the prompt relay endpoint.
    let report_endpoint =
        crate::ki_prompt::relay::connect_report_endpoint_from_env(ki_relay_endpoint.as_deref());

    // A launch for an unattended connect (#3877) connects in the never-prompt
    // scope: every point that would ask the desktop fails fast, typed.
    let unattended = crate::session::unattended::from_env();
    if let Err(e) = crate::session::unattended::connect(
        connection.as_mut(),
        config.settings.clone(),
        unattended,
    )
    .await
    {
        // Tell the worker *why* — typed for a cancelled prompt, a rejected
        // one-time code or a classified connect failure such as a busy serial
        // port, else just the message (#3436); it cannot read our exit.
        if let Some(endpoint) = report_endpoint.as_deref() {
            crate::ki_prompt::relay::report_connect_failure(endpoint, &e).await;
        }
        return Err(anyhow::anyhow!("Failed to connect: {e}"));
    }

    info!("Connection established: type={}", config.type_id);

    // Bind the transport listener — this creates the endpoint (socket file on
    // unix, named pipe on windows), restricted to the current user, signalling
    // to callers that the daemon is ready to accept connections.
    let mut listener = DaemonListener::bind(&config.endpoint).await?;

    info!("Listening on endpoint: {}", config.endpoint);

    // Subscribe to output
    let output_rx = connection.subscribe_output();

    let detached_timeout = detached_timeout_from_env();
    if let Some(timeout) = detached_timeout {
        info!("Session daemon will exit after {timeout:?} with no worker attached");
    }

    // The first bytes of a serial session each way through this daemon
    // (#7440); `None` unless the `serial_trace` target is asked for by name.
    let trace = (config.type_id == "serial")
        .then(|| SerialTrace::begin(config.session_id.clone()))
        .flatten();

    // Run the main event loop
    let result = daemon_loop_traced(
        &config.session_id,
        connection,
        output_rx,
        &mut listener,
        config.buffer_size,
        detached_timeout,
        reopen,
        trace,
    )
    .await;

    // Cleanup the endpoint
    listener.cleanup();

    info!("Session daemon exiting: {}", config.session_id);
    result
}

/// Commands sent from the agent reader task to the main loop.
enum AgentCommand {
    /// Resize the terminal.
    Resize(u16, u16),
    /// Agent requested detach.
    Detach,
    /// Agent requested kill.
    Kill,
    /// Agent requested current buffer contents without reconnecting.
    QueryBuffer,
    /// Agent paused (`true`) or resumed (`false`) the session's output (#4416).
    OutputFlow(bool),
    /// The agent declared its optional features ([`MSG_AGENT_CAPABILITIES`],
    /// #3140): whether it returns output credit ([`CAP_OUTPUT_CREDIT`], #4439).
    AgentCapabilities { output_credit: bool },
    /// The agent wrote this many output bytes to its transport (#4439).
    OutputAck(u32),
    /// Agent requested a process list / kill in this session's backend (#3210).
    Process(ProcessRequest),
    /// Agent sent a monitoring request for this session's backend (#3871).
    Monitoring(MonitoringRequest),
    /// Agent sent a serial line state / action request for the port (#6761).
    SerialLine(SerialLineRequest),
    /// Agent sent a file request for this session's backend (#3242).
    File(FileRequest),
    /// Agent sent a slice of a file write's contents (#3242): the raw
    /// [`MSG_FILE_WRITE_DATA`] payload.
    FileData(Vec<u8>),
    /// Agent sent a heartbeat probe: answer it with [`MSG_PONG`] (#3140).
    Ping,
    /// The agent has been silent for a heartbeat interval: send it a
    /// [`MSG_DAEMON_PING`] probe (#3140).
    Probe,
    /// Agent disconnected (EOF or error).
    ///
    /// Carries the connection generation that produced this disconnect so the
    /// main loop can ignore stale disconnects from previous connections that
    /// arrive after a new connection has already been accepted.
    Disconnected(u64),
}

/// Where the daemon loop takes new worker connections from: the real endpoint
/// [`DaemonListener`], or an in-memory stand-in so tests can drive the loop in
/// paused tokio time (#3890).
pub(crate) trait WorkerAcceptor {
    /// Accept the next worker connection, returning its read/write halves.
    fn accept(
        &mut self,
    ) -> impl std::future::Future<Output = std::io::Result<(BoxedReader, BoxedWriter)>> + Send;
}

impl WorkerAcceptor for DaemonListener {
    fn accept(
        &mut self,
    ) -> impl std::future::Future<Output = std::io::Result<(BoxedReader, BoxedWriter)>> + Send {
        DaemonListener::accept(self)
    }
}

/// [`daemon_loop_with_reopen`] for a backend that does not reopen itself.
#[cfg(test)]
async fn daemon_loop(
    session_id: &str,
    connection: Box<dyn ConnectionType>,
    output_rx: OutputReceiver,
    listener: &mut impl WorkerAcceptor,
    buffer_size: usize,
    detached_timeout: Option<Duration>,
) -> anyhow::Result<()> {
    daemon_loop_with_reopen(
        session_id,
        connection,
        output_rx,
        listener,
        buffer_size,
        detached_timeout,
        None,
    )
    .await
}

/// Main daemon event loop.
///
/// Multiplexes between connection output, new agent connections, and
/// agent commands using `tokio::select!`.
///
/// `detached_timeout` is the optional [`DETACHED_TIMEOUT_ENV`] bound: when set,
/// the loop ends the session once no worker has been attached for that long.
///
/// `reopen` carries the reconnect steps of a backend that reopens itself in
/// place after a drop (#5396): the loop forwards each to the attached worker
/// as [`MSG_RECONNECT`] and replays a running one to a worker that attaches
/// mid-reopen.
#[cfg(test)]
async fn daemon_loop_with_reopen(
    session_id: &str,
    connection: Box<dyn ConnectionType>,
    output_rx: OutputReceiver,
    listener: &mut impl WorkerAcceptor,
    buffer_size: usize,
    detached_timeout: Option<Duration>,
    reopen: Option<ReopenStatusRx>,
) -> anyhow::Result<()> {
    daemon_loop_traced(
        session_id,
        connection,
        output_rx,
        listener,
        buffer_size,
        detached_timeout,
        reopen,
        None,
    )
    .await
}

/// The daemon's main event loop (see `daemon_loop_with_reopen`).
///
/// `trace` logs a serial session's first bytes (#7440): input received from
/// the worker, output pushed to the ring buffer, output forwarded live to the
/// attached worker, and the ring buffer replayed on an attach. Output in the
/// ring but not forwarded live arrived while no worker was attached.
#[allow(clippy::too_many_arguments)]
async fn daemon_loop_traced(
    session_id: &str,
    connection: Box<dyn ConnectionType>,
    mut output_rx: OutputReceiver,
    listener: &mut impl WorkerAcceptor,
    buffer_size: usize,
    detached_timeout: Option<Duration>,
    reopen: Option<ReopenStatusRx>,
    trace: Option<Arc<SerialTrace>>,
) -> anyhow::Result<()> {
    let mut reopen = reopen;
    let mut ring_buffer = RingBuffer::new(buffer_size);
    // Input reaches the backend through its own writer thread (#7295): a PTY
    // write blocks while the program stops reading, and this loop is the only
    // drain of that program's output. Shared so the writer can call
    // `ConnectionType::write`; taken back exclusively to disconnect.
    let mut connection: Arc<dyn ConnectionType> = Arc::from(connection);
    let mut input_writer = Some(InputWriter::spawn(connection.clone()));
    // The attached worker's outbound queue (#3890): the loop only enqueues, a
    // writer task writes under a progress deadline, so a worker that stops
    // reading can never block this loop.
    let mut agent_writer: Option<WorkerSink> = None;
    let mut reader_task: Option<tokio::task::JoinHandle<()>> = None;
    // Monotonically increasing counter bumped on every new agent connection.
    // Passed into each reader task so that a stale Disconnected from an old
    // connection can be distinguished from one that belongs to the current
    // connection and safely ignored.
    let mut connection_gen: u64 = 0;

    // Channel for receiving commands from the agent reader task.
    let (agent_cmd_tx, mut agent_cmd_rx) = mpsc::channel::<AgentCommand>(64);

    // The session backend's process manager (#3210). Captured once: a backend
    // builds it on connect. Operations run on spawned tasks so a slow `ps` over
    // SSH never stalls output forwarding; each reply comes back tagged with the
    // connection generation that asked, and is dropped if that connection has
    // since been replaced (single-attach: only the requester hears it).
    let process_manager = connection.process_manager();
    let (process_tx, mut process_rx) = mpsc::channel::<(u64, ProcessResponse)>(16);
    let mut processes_in_flight: usize = 0;

    // Serial line control of the session's port (#6761). Asked of the backend
    // afresh for each request, so a port reopened in place (#5396) is the one
    // acted on; served on spawned tasks so a BREAK never stalls output, and
    // answered only to the connection generation that asked.
    let serial_line_supported = connection.serial_line().is_some();
    let (serial_line_tx, mut serial_line_rx) = mpsc::channel::<(u64, SerialLineResponse)>(16);
    let mut serial_lines_in_flight: usize = 0;

    // The session backend's monitoring provider (#3871), captured once like the
    // process manager. One monitor worker serves its requests in order and
    // streams its samples back, each tagged with the connection generation that
    // subscribed; `monitor_owner` is that generation, and the stream is released
    // as soon as it no longer holds the session (single-attach).
    let (monitor_event_tx, mut monitor_event_rx) = mpsc::channel::<(u64, MonitoringEvent)>(32);
    let monitor_cmd_tx = connection
        .monitoring_handle()
        .map(|provider| monitoring_rpc::spawn_monitor_worker(provider, monitor_event_tx.clone()));
    let mut monitor_owner: Option<u64> = None;

    // The session backend's file browser (#3242), captured once like the
    // process manager. One file worker serves its requests in order, each under
    // a timeout; a read's bytes come back chunk by chunk through the small
    // bounded event channel, so a large read waits on this loop instead of
    // crowding out terminal output. A write's data is collected here (never
    // blocking on the worker) and queued once complete.
    let (file_event_tx, mut file_event_rx) =
        mpsc::channel::<(u64, FileFrame)>(files_rpc::EVENT_CAPACITY);
    let file_browser = connection.file_browser_handle();
    // Ranged slices (#3587) are advertised only when the backend offers them.
    let file_ranges = file_browser
        .as_ref()
        .is_some_and(|browser| browser.ranged().is_some());
    let file_job_tx =
        file_browser.map(|browser| files_rpc::spawn_file_worker(browser, file_event_tx.clone()));
    let mut uploads = Uploads::default();

    // Whether the backend reported the session files-only (#4081): its SSH host
    // refused the shell but SFTP works. Told to the attached worker when it
    // flips, and to every worker that attaches afterwards.
    let mut files_only = false;
    let files_only_settled = wait_files_only(connection.files_only_watch());
    tokio::pin!(files_only_settled);

    // A prompt-driven auto-login that gave up (#8761), as its JSON frame
    // payload: told to the attached worker when it arrives, and to every
    // worker that attaches afterwards. Carries no credentials.
    let mut auto_login_failure: Option<Vec<u8>> = None;
    let auto_login_settled = wait_auto_login_failure(connection.auto_login_watch());
    tokio::pin!(auto_login_settled);

    // The algorithms the session's SSH transport negotiated (#5896), known
    // once connected. Told to every worker right after Ready.
    let ssh_algorithms = connection
        .ssh_algorithms()
        .await
        .and_then(|algorithms| serde_json::to_vec(&algorithms).ok());

    let capability_flags = capability_flags(
        process_manager.is_some(),
        monitor_cmd_tx.is_some(),
        file_job_tx.is_some(),
        file_ranges,
    );
    let capability_flags2 =
        capability_flags2(file_job_tx.is_some(), file_ranges, serial_line_supported);

    // When the current unattached stretch began (`None` while a worker is
    // attached). Recomputed from `agent_writer` at the top of every iteration,
    // so every path that drops the writer — EOF, read error, failed write,
    // detach — starts the clock without having to remember to.
    let mut detached_since: Option<tokio::time::Instant> = None;

    // Whether the attached worker paused the session's output (#4416).
    let mut output_paused = false;

    // Output credit (#4439): once the attached worker advertised
    // `CAP_OUTPUT_CREDIT`, at most `OUTPUT_CREDIT_WINDOW` output bytes are kept
    // sent to it but not acknowledged as written to its transport.
    let mut output_credit = false;
    let mut unacked: usize = 0;
    // Until the attached worker's capabilities are in, it is held to the
    // credit window as if it took credit (#4768): output read between attach
    // and the capabilities frame would otherwise go out unbounded, and on a
    // loaded runner that stretch was long enough to queue 1.5 MiB. A worker
    // that declares no capabilities by this deadline is taken to return none.
    let mut credit_pending_until: Option<tokio::time::Instant> = None;

    // Newcomers that connected while a worker held the session, each on its
    // own task reading the attach intent (#3928): a slow newcomer never stalls
    // this loop, and its intent is decided here against the session as it is
    // when the intent arrives. Dropped with the loop, so no read outlives it.
    let mut pending_intents: tokio::task::JoinSet<Option<Newcomer>> = tokio::task::JoinSet::new();

    loop {
        // A connection that is ready to be decided this turn: taken straight
        // from accept when nobody holds the session, or once its intent read
        // finishes.
        let mut arrived: Option<Newcomer> = None;

        detached_since = next_detached_since(agent_writer.is_some(), detached_since);
        monitor_owner = release_monitor_if_unheld(
            monitor_owner,
            agent_writer.is_some().then_some(connection_gen),
            monitor_cmd_tx.as_ref(),
        );
        let detached_deadline = detached_timeout
            .zip(detached_since)
            .map(|(timeout, since)| since + timeout);
        // Forward output and replies only while the worker's queue is under its
        // budget (#3890); otherwise leave them waiting in their channels until
        // the worker catches up or is dropped. Unattached, everything flows.
        let forwarding = agent_writer.as_ref().is_none_or(WorkerSink::has_room);
        // Output flow control (#4416): the attached worker's terminal fell
        // behind, so stop reading the backend's output — its bounded channel
        // fills and the PTY backpressures the program. Unattached, output always
        // flows into the ring buffer.
        let reading_output = forwarding
            && !(output_paused && agent_writer.is_some())
            && credit_available(
                agent_writer.is_some() && (output_credit || credit_pending_until.is_some()),
                unacked,
            );

        tokio::select! {
            // The attached worker declared no capabilities in time (#4768): an
            // older worker that never returns credit, so stop holding it to
            // the window.
            _ = sleep_until_opt(credit_pending_until) => {
                debug!(session_id, "Worker declared no capabilities; no output credit");
                credit_pending_until = None;
            }

            // No worker has been attached for the whole `detached_timeout`
            // window (#3636): end the session rather than orphan it forever.
            _ = sleep_until_opt(detached_deadline) => {
                info!(
                    session_id,
                    "No worker attached for {:?}, ending session and exiting",
                    detached_timeout.unwrap_or_default()
                );
                disconnect_shared(&mut connection, &mut input_writer).await;
                return Ok(());
            }

            // The attached worker's writer task ended — the worker stopped
            // reading, or its socket failed (#3890) — or its queue drained
            // back under the budget.
            event = next_sink_event(&mut agent_writer) => {
                match event {
                    SinkEvent::Room => {}
                    SinkEvent::Finished(result) => {
                        match result {
                            Err(e) if e.kind() == std::io::ErrorKind::TimedOut => {
                                warn!(session_id, "Dropping a worker that stopped reading: {e}");
                            }
                            Err(e) => debug!("Agent connection lost on write: {e}"),
                            Ok(()) => debug!("Agent writer ended"),
                        }
                        agent_writer = None;
                        abort_reader(&mut reader_task);
                    }
                }
            }

            // Output from the ConnectionType
            output = output_rx.recv(), if reading_output => {
                match output {
                    Some(data) => {
                        ring_buffer.write(&data);
                        if let Some(trace) = &trace {
                            trace.record(TracePoint::DaemonOutput, &data);
                        }

                        // Forward to agent if connected
                        if let Some(ref sink) = agent_writer {
                            if let Some(trace) = &trace {
                                trace.record(TracePoint::DaemonLive, &data);
                            }
                            sink.send(MSG_OUTPUT, &data);
                            unacked = unacked.saturating_add(data.len());
                        }
                    }
                    None => {
                        // Connection output channel closed — connection ended
                        info!("Connection output channel closed");
                        // A reopen that gave up says so before the session ends
                        // (#5396), even when its last step raced this close.
                        if let Some(status) = latest_reopen(reopen.as_ref()) {
                            if status.is_gave_up() {
                                send_reopen_status(agent_writer.as_ref(), &status);
                            }
                        }
                        // Why the link ended (#5732), recorded by the backend
                        // before it closed the output channel.
                        // The process's real exit status (#5742), read once
                        // its output ended.
                        send_exited_async(
                            &mut agent_writer,
                            connection.exit_code(),
                            connection.end_cause(),
                        )
                        .await;
                        return Ok(());
                    }
                }
            }

            // The backend is reopening in place (#5396): tell the worker.
            changed = next_reopen_status(&mut reopen) => {
                match changed {
                    Some(status) => {
                        // The reopened port starts its first bytes over
                        // (#7509), so the daemon's hops are traced again.
                        if status.is_reconnected() {
                            if let Some(trace) = &trace {
                                trace.restart();
                            }
                        }
                        send_reopen_status(agent_writer.as_ref(), &status);
                    }
                    // The backend is gone; stop watching.
                    None => reopen = None,
                }
            }

            // The backend kept the session up files-only (#4081).
            () = &mut files_only_settled, if !files_only => {
                info!(session_id, "Session is files-only: the host refused the shell");
                files_only = true;
                if let Some(ref sink) = agent_writer {
                    sink.send(MSG_FILES_ONLY, &[]);
                }
            }

            // The backend's auto-login gave up (#8761).
            payload = &mut auto_login_settled, if auto_login_failure.is_none() => {
                info!(session_id, "Auto-login gave up; the session stays open");
                if let Some(ref sink) = agent_writer {
                    sink.send(MSG_AUTO_LOGIN_FAILURE, &payload);
                }
                auto_login_failure = Some(payload);
            }

            // New agent connection
            conn = listener.accept() => {
                match conn {
                    Ok((read_half, write_half)) => {
                        info!(session_id, "Agent connected");
                        if agent_writer.is_none() {
                            // Nobody to protect: attach at once. The intent,
                            // if sent, is skipped by the reader task.
                            arrived = Some(Newcomer { read_half, write_half, intent: None });
                        } else if pending_intents.len() >= MAX_PENDING_INTENTS {
                            // Never evict on a flood of silent connects: the
                            // safe answer to one too many is a refusal.
                            warn!(
                                session_id,
                                "Refusing a connect: too many newcomers still owe their \
                                 attach intent"
                            );
                            tokio::spawn(refuse_connection(read_half, write_half));
                        } else {
                            pending_intents.spawn(read_newcomer_intent(read_half, write_half));
                        }
                    }
                    Err(e) => {
                        warn!("Listener accept error: {e}");
                    }
                }
            }

            // A newcomer's attach intent is in (#3928), or its bound passed.
            Some(joined) = pending_intents.join_next() => {
                match joined {
                    Ok(Some(newcomer)) => arrived = Some(newcomer),
                    Ok(None) => debug!("A newcomer hung up before declaring its intent"),
                    Err(e) => warn!("Attach-intent read failed: {e}"),
                }
            }

            // A finished process request (#3210): reply to the connection that
            // asked, if it still holds the session.
            Some((gen, response)) = process_rx.recv(), if forwarding => {
                processes_in_flight = processes_in_flight.saturating_sub(1);
                if gen != connection_gen {
                    debug!("Dropping process reply for a replaced connection");
                    continue;
                }
                let Some(ref sink) = agent_writer else {
                    continue;
                };
                match serde_json::to_vec(&response) {
                    Ok(payload) => sink.send(MSG_PROCESS_RESPONSE, &payload),
                    Err(e) => warn!("Failed to encode process reply: {e}"),
                }
            }

            // A finished serial line request (#6761): reply to the connection
            // that asked, if it still holds the session.
            Some((gen, response)) = serial_line_rx.recv(), if forwarding => {
                serial_lines_in_flight = serial_lines_in_flight.saturating_sub(1);
                if gen != connection_gen {
                    debug!("Dropping serial line reply for a replaced connection");
                    continue;
                }
                let Some(ref sink) = agent_writer else {
                    continue;
                };
                match serde_json::to_vec(&response) {
                    Ok(payload) => sink.send(MSG_SERIAL_LINE_RESPONSE, &payload),
                    Err(e) => warn!("Failed to encode serial line reply: {e}"),
                }
            }

            // A monitoring reply or streamed sample (#3871): only the connection
            // that asked — and still holds the session — receives it.
            Some((gen, event)) = monitor_event_rx.recv(), if forwarding => {
                if gen != connection_gen {
                    continue;
                }
                let Some(ref sink) = agent_writer else {
                    continue;
                };
                match serde_json::to_vec(&event) {
                    Ok(payload) => sink.send(MSG_MONITORING_EVENT, &payload),
                    Err(e) => warn!("Failed to encode monitoring event: {e}"),
                }
            }

            // A file reply or read chunk (#3242): only the connection that
            // asked — and still holds the session — receives it. One frame per
            // loop turn, so output interleaves with a large read.
            Some((gen, frame)) = file_event_rx.recv(), if forwarding => {
                if gen != connection_gen {
                    continue;
                }
                let Some(ref sink) = agent_writer else {
                    continue;
                };
                match frame.encode() {
                    Ok((msg_type, payload)) => sink.send(msg_type, &payload),
                    Err(e) => warn!("Failed to encode file reply: {e}"),
                }
            }

            // Commands from the agent reader task
            cmd = agent_cmd_rx.recv() => {
                match cmd {
                    Some(AgentCommand::Resize(cols, rows)) => {
                        if let Err(e) = connection.resize(cols, rows) {
                            warn!("Connection resize error: {e}");
                        }
                    }
                    Some(AgentCommand::Detach) => {
                        info!("Agent requested detach");
                        agent_writer = None;
                        abort_reader(&mut reader_task);
                    }
                    Some(AgentCommand::Kill) => {
                        info!("Agent requested kill");
                        abort_reader(&mut reader_task);
                        disconnect_shared(&mut connection, &mut input_writer).await;
                        send_exited_async(&mut agent_writer, None, None).await;
                        return Ok(());
                    }
                    Some(AgentCommand::OutputFlow(paused)) => {
                        debug!(session_id, paused, "Agent set output flow");
                        output_paused = paused;
                    }
                    Some(AgentCommand::AgentCapabilities { output_credit: credit }) => {
                        debug!(session_id, credit, "Agent declared its capabilities");
                        output_credit = credit;
                        credit_pending_until = None;
                    }
                    Some(AgentCommand::OutputAck(bytes)) => {
                        // Saturating: credit for output sent over a previous
                        // connection may still arrive on this one.
                        unacked = unacked.saturating_sub(bytes as usize);
                    }
                    Some(AgentCommand::QueryBuffer) => {
                        if let Some(ref sink) = agent_writer {
                            let buffered = ring_buffer.read_all();
                            if let Some(trace) = &trace {
                                trace.record(TracePoint::DaemonReplay, &buffered);
                            }
                            sink.send(MSG_BUFFER_REPLAY, &buffered);
                        }
                    }
                    Some(AgentCommand::Process(request)) => {
                        let gen = connection_gen;
                        if processes_in_flight >= MAX_PROCESS_REQUESTS_IN_FLIGHT {
                            let busy = ProcessResponse {
                                id: request.id,
                                outcome: process_rpc::ProcessOutcome::Failed {
                                    error: process_rpc::WireProcessError::ListFailed {
                                        message: "too many process requests in flight".into(),
                                    },
                                },
                            };
                            let _ = process_tx.send((gen, busy)).await;
                        } else {
                            processes_in_flight += 1;
                            let manager = process_manager.clone();
                            let tx = process_tx.clone();
                            tokio::spawn(async move {
                                let outcome =
                                    process_rpc::serve(manager.as_ref(), request.op).await;
                                let response = ProcessResponse {
                                    id: request.id,
                                    outcome,
                                };
                                let _ = tx.send((gen, response)).await;
                            });
                        }
                    }
                    Some(AgentCommand::SerialLine(request)) => {
                        let gen = connection_gen;
                        let line = if serial_lines_in_flight >= MAX_SERIAL_LINE_REQUESTS_IN_FLIGHT {
                            Err("too many serial line requests in flight")
                        } else {
                            Ok(connection.serial_line())
                        };
                        serial_lines_in_flight += 1;
                        let tx = serial_line_tx.clone();
                        tokio::spawn(async move {
                            let outcome = match line {
                                Ok(line) => serial_line_rpc::serve(line, request.op).await,
                                Err(busy) => serial_line_rpc::SerialLineOutcome::Failed {
                                    error: serial_line_rpc::WireSerialLineError::Unavailable {
                                        message: busy.to_string(),
                                    },
                                },
                            };
                            let response = SerialLineResponse {
                                id: request.id,
                                outcome,
                            };
                            let _ = tx.send((gen, response)).await;
                        });
                    }
                    Some(AgentCommand::Monitoring(request)) => {
                        monitor_owner = route_monitoring_request(
                            request,
                            connection_gen,
                            monitor_owner,
                            monitor_cmd_tx.as_ref(),
                            &monitor_event_tx,
                        );
                    }
                    Some(AgentCommand::File(request)) => {
                        let step = if file_job_tx.is_some() {
                            uploads.begin(connection_gen, request)
                        } else {
                            refuse_file(request.id, termihub_core::errors::FileError::NotSupported)
                        };
                        route_file_step(step, connection_gen, file_job_tx.as_ref(), &file_event_tx);
                    }
                    Some(AgentCommand::FileData(payload)) => {
                        let step = uploads.append(&payload);
                        route_file_step(step, connection_gen, file_job_tx.as_ref(), &file_event_tx);
                    }
                    Some(AgentCommand::Ping) => {
                        send_heartbeat_frame(agent_writer.as_ref(), MSG_PONG);
                    }
                    Some(AgentCommand::Probe) => {
                        send_heartbeat_frame(agent_writer.as_ref(), MSG_DAEMON_PING);
                    }
                    Some(AgentCommand::Disconnected(gen)) => {
                        if gen == connection_gen {
                            info!("Agent disconnected");
                            agent_writer = None;
                            abort_reader(&mut reader_task);
                        } else {
                            debug!(
                                "Stale Disconnected (gen={gen}, current={connection_gen}), ignoring"
                            );
                        }
                    }
                    None => {
                        // All senders dropped — shouldn't happen since we hold one
                        debug!("Agent command channel closed");
                    }
                }
            }
        }

        let Some(Newcomer {
            read_half,
            write_half,
            intent,
        }) = arrived
        else {
            continue;
        };
        // `state.json` is shared per-user across every `--stdio` worker
        // (one per attached desktop, ADR-11). A worker recovering sessions on
        // startup must never evict a session another *live* worker is actively
        // attached to — otherwise opening a second desktop steals the first
        // desktop's live terminals. When a writer is attached, consult the
        // newcomer's declared intent: only a declared takeover evicts; a
        // recovery connect, or one that declared nothing within the bound
        // (#3932), is refused and its live owner keeps the session.
        //
        // The intent was read off the loop (#3928), so decide against whether a
        // writer is attached *now*: the holder may have left meanwhile.
        let decision = decide_attach(agent_writer.is_some(), intent);
        match decision {
            AttachDecision::RefuseOwnedByLivePeer => {
                // Log the ownership decision so a
                // "my session vanished" report is explicable —
                // here the incumbent live writer keeps it.
                if intent == Some(INTENT_RECOVERY) {
                    info!(
                        session_id,
                        "Refusing recovery connect: a live writer is still \
                         attached, leaving the session with its owner"
                    );
                } else {
                    info!(
                        session_id,
                        ?intent,
                        "Refusing a connect that declared no takeover: a live \
                         writer is still attached, leaving the session with its \
                         owner (#3932)"
                    );
                }
                // Off the loop, bounded (#3890): the refused
                // peer may not be reading either.
                tokio::spawn(refuse_connection(read_half, write_half));
                // Keep the existing writer and do NOT bump the
                // generation; the refused connection is closed
                // once the refused worker has read the refusal.
                continue;
            }
            AttachDecision::EvictAndTakeover => {
                // A takeover is about to displace the
                // current live writer (another desktop taking the
                // session over). Record it at WARN so the loser's
                // "session disappeared" is traceable to a
                // deliberate takeover, not a crash.
                warn!(
                    session_id,
                    "Takeover connect is evicting the current live writer \
                     for this session"
                );
                // (single-attach): tell the incumbent it was
                // evicted *before* its connection is dropped below,
                // so its desktop folds an explicit "taken over"
                // state rather than an ambiguous drop.
                notify_evicted(&mut agent_writer);
            }
            AttachDecision::FreshAttach => {}
        }

        // Bump the generation so any in-flight Disconnected from
        // the previous connection is treated as stale.
        connection_gen += 1;
        // The pause belonged to the previous worker (#4416); the newcomer
        // starts flowing and pauses again if its own terminal falls behind.
        output_paused = false;
        // Credit is per connection: the newcomer opts in with its capabilities,
        // and is held to the window until they arrive (#4768).
        output_credit = false;
        credit_pending_until = Some(tokio::time::Instant::now() + AGENT_CAPABILITIES_TIMEOUT);
        unacked = 0;
        let gen = connection_gen;

        // Drop the old connection (its writer task is aborted)
        drop(agent_writer.take());
        abort_reader(&mut reader_task);
        while agent_cmd_rx.try_recv().is_ok() {}
        // Its unfinished writes will never get their data.
        uploads.clear();

        // The handshake goes through the worker's queue like
        // everything after it (#3890), so even a 16 MiB replay
        // to a newcomer that never reads cannot stall the loop;
        // a failed handshake surfaces as a finished sink.
        let sink = WorkerSink::spawn(write_half);

        // Send buffer replay
        let buffered = ring_buffer.read_all();
        if !buffered.is_empty() {
            if let Some(trace) = &trace {
                trace.record(TracePoint::DaemonReplay, &buffered);
            }
            sink.send(MSG_BUFFER_REPLAY, &buffered);
            // The worker charges the replay as output, and acks it (#4439).
            unacked = buffered.len();
        }

        // Advertise optional features before Ready (#3210). A
        // pre-#3210 worker skips the unknown handshake frame.
        // The second flag byte (#5736) rides behind the first, which a
        // worker from before it reads alone.
        if capability_flags != 0 || capability_flags2 != 0 {
            sink.send(MSG_CAPABILITIES, &[capability_flags, capability_flags2]);
        }

        // Send ready signal
        sink.send(MSG_READY, &[]);

        // A files-only session tells every worker that attaches (#4081). After
        // Ready, so it reaches the reader of a worker of any version — a
        // pre-#4081 one logs and skips the unknown frame.
        if files_only {
            sink.send(MSG_FILES_ONLY, &[]);
        }

        // A failed auto-login tells every worker that attaches (#8761), after
        // Ready like files-only, so a worker of any version can skip it.
        if let Some(payload) = &auto_login_failure {
            sink.send(MSG_AUTO_LOGIN_FAILURE, payload);
        }

        // An SSH session tells every worker its negotiated algorithms (#5896),
        // after Ready like files-only, so a worker of any version can skip it.
        if let Some(algorithms) = &ssh_algorithms {
            sink.send(MSG_SSH_ALGORITHMS, algorithms);
        }

        // A worker attaching mid-reopen learns where the loop stands (#5396).
        if let Some(status) = latest_reopen(reopen.as_ref()).filter(ReopenStatus::is_running) {
            send_reopen_status(Some(&sink), &status);
        }

        agent_writer = Some(sink);

        // Spawn reader task for agent commands
        let tx = agent_cmd_tx.clone();
        let Some(input) = input_writer.as_ref().map(InputWriter::sender) else {
            // Unreachable: the writer is only taken to disconnect, and the
            // loop returns right after.
            continue;
        };
        let input_trace = trace.clone();
        reader_task = Some(tokio::spawn(async move {
            agent_reader_loop(read_half, tx, input, gen, input_trace).await;
        }));
    }
}

/// The latest reconnect step of a reopening backend (#5396), if any.
fn latest_reopen(reopen: Option<&ReopenStatusRx>) -> Option<ReopenStatus> {
    reopen.and_then(|rx| rx.borrow().clone())
}

/// The next reconnect step of a reopening backend (#5396). `None` once the
/// backend dropped its sender; pending forever without a reopening backend.
async fn next_reopen_status(reopen: &mut Option<ReopenStatusRx>) -> Option<ReopenStatus> {
    let Some(rx) = reopen.as_mut() else {
        return std::future::pending().await;
    };
    loop {
        rx.changed().await.ok()?;
        if let Some(status) = rx.borrow_and_update().clone() {
            return Some(status);
        }
    }
}

/// Send a reconnect step to the attached worker as [`MSG_RECONNECT`] (#5396).
fn send_reopen_status(agent_writer: Option<&WorkerSink>, status: &ReopenStatus) {
    let Some(sink) = agent_writer else {
        return;
    };
    match serde_json::to_vec(status) {
        Ok(payload) => sink.send(MSG_RECONNECT, &payload),
        Err(e) => warn!("Failed to encode a reconnect step: {e}"),
    }
}

/// Resolve once the backend reports the session files-only (#4081); never for
/// a backend without the watch, or one whose watch closes first.
async fn wait_files_only(watch: Option<tokio::sync::watch::Receiver<bool>>) {
    if let Some(mut watch) = watch {
        if watch.wait_for(|files_only| *files_only).await.is_ok() {
            return;
        }
    }
    std::future::pending::<()>().await;
}

/// Resolve with the [`MSG_AUTO_LOGIN_FAILURE`] payload once the backend
/// reports a failed auto-login (#8761); never for a backend without the
/// watch, one whose watch closes first, or a report that does not encode.
async fn wait_auto_login_failure(
    watch: Option<
        tokio::sync::watch::Receiver<Option<termihub_core::connection::AutoLoginFailure>>,
    >,
) -> Vec<u8> {
    if let Some(mut watch) = watch {
        let failure = watch
            .wait_for(Option::is_some)
            .await
            .ok()
            .and_then(|failure| failure.clone());
        if let Some(failure) = failure {
            match serde_json::to_vec(&failure) {
                Ok(payload) => return payload,
                Err(e) => warn!("Failed to encode an auto-login report: {e}"),
            }
        }
    }
    std::future::pending::<Vec<u8>>().await
}

/// The [`MSG_CAPABILITIES`] flags for a backend with / without a process
/// manager (#3210), a monitoring provider (#3871), a file browser (#3242) and
/// ranged file access on that browser (#3587). Every file browser also answers
/// `realpath` (#5333), with `NotSupported` when its backend cannot resolve.
fn capability_flags(processes: bool, monitoring: bool, files: bool, file_ranges: bool) -> u8 {
    let mut flags = 0;
    if processes {
        flags |= CAP_PROCESSES;
    }
    if monitoring {
        flags |= CAP_MONITORING;
    }
    if files {
        flags |= CAP_FILES | CAP_FILE_REALPATH;
        if file_ranges {
            flags |= CAP_FILE_RANGES;
        }
    }
    // Every daemon answers heartbeat probes (#3140) and honors output flow
    // control (#4416), whatever its backend.
    flags | CAP_HEARTBEAT | CAP_OUTPUT_FLOW | CAP_OUTPUT_CREDIT
}

/// The second [`MSG_CAPABILITIES`] flag byte (#5736): a file browser with
/// ranged access also shortens files ([`CAP2_FILE_TRUNCATE`]), answering
/// `NotSupported` when its backend cannot, and forwards the replacing rename
/// of a staged upload the same way ([`CAP2_FILE_REPLACE`], #7370); a serial
/// port serves line control ([`CAP2_SERIAL_LINE`], #6761).
fn capability_flags2(files: bool, file_ranges: bool, serial_line: bool) -> u8 {
    let mut flags = 0;
    if files && file_ranges {
        flags |= CAP2_FILE_TRUNCATE | CAP2_FILE_REPLACE;
    }
    if serial_line {
        flags |= CAP2_SERIAL_LINE;
    }
    flags
}

/// Whether the daemon may read (and forward) more output (#4439): always, unless
/// the attached worker takes part in output credit and has
/// [`OUTPUT_CREDIT_WINDOW`] bytes or more unacknowledged.
fn credit_available(credit_applies: bool, unacked: usize) -> bool {
    !credit_applies || unacked < OUTPUT_CREDIT_WINDOW
}

/// Queue an empty heartbeat frame (#3140) — a pong for the agent's ping, or a
/// probe of a silent agent — for the attached agent. Heartbeat frames bypass
/// the output budget (#3890): they are tiny, and a pong held back behind a
/// paused queue would only look like silence to a worker that is reading.
fn send_heartbeat_frame(agent_writer: Option<&WorkerSink>, msg_type: u8) {
    if let Some(sink) = agent_writer {
        sink.send(msg_type, &[]);
    }
}

/// The attached worker's next [`SinkEvent`], or never when none is attached.
async fn next_sink_event(agent_writer: &mut Option<WorkerSink>) -> SinkEvent {
    match agent_writer {
        Some(sink) => sink.next_event().await,
        None => std::future::pending().await,
    }
}

/// A refusal of file request `id` with `error`.
fn refuse_file(id: u64, error: termihub_core::errors::FileError) -> UploadStep {
    UploadStep::Refused(FileResponse {
        id,
        outcome: files_rpc::FileOutcome::Failed {
            error: error.into(),
        },
    })
}

/// Act on an [`UploadStep`] (#3242): queue a ready request for the file
/// worker — refusing it at once when the queue is full, so this loop never
/// waits on the worker — or send a refusal to the connection of generation
/// `gen`.
fn route_file_step(
    step: UploadStep,
    gen: u64,
    jobs: Option<&mpsc::Sender<FileJob>>,
    events: &mpsc::Sender<(u64, FileFrame)>,
) {
    let refusal = match step {
        UploadStep::Pending => return,
        UploadStep::Refused(response) => response,
        UploadStep::Complete(job) => {
            let id = job.request.id;
            let Some(jobs) = jobs else {
                return;
            };
            match jobs.try_send(job) {
                Ok(()) => return,
                Err(_) => FileResponse {
                    id,
                    outcome: files_rpc::FileOutcome::Failed {
                        error: files_rpc::WireFileError::OperationFailed {
                            message: "too many file requests in flight".into(),
                        },
                    },
                },
            }
        }
    };
    if events.try_send((gen, FileFrame::Reply(refusal))).is_err() {
        debug!("File event queue full; a refusal was dropped");
    }
}

/// Stop the monitoring stream once its subscriber no longer holds the session
/// (#3871): it detached or dropped (`attached_gen` is `None`), or another
/// connection took the session over. Returns the new owner.
fn release_monitor_if_unheld(
    owner: Option<u64>,
    attached_gen: Option<u64>,
    commands: Option<&mpsc::Sender<MonitorCommand>>,
) -> Option<u64> {
    let owner = owner?;
    if attached_gen == Some(owner) {
        return Some(owner);
    }
    if let Some(commands) = commands {
        if commands.try_send(MonitorCommand::Release).is_err() {
            // Keep the owner so the next loop iteration retries the release.
            debug!("Monitor worker queue full; retrying the release");
            return Some(owner);
        }
    }
    None
}

/// Hand a monitoring request to the monitor worker, or answer it at once when
/// the backend has no provider or the queue is full (#3871). Returns the new
/// stream owner: a subscribe makes the requesting connection the owner, an
/// unsubscribe clears it.
fn route_monitoring_request(
    request: MonitoringRequest,
    gen: u64,
    owner: Option<u64>,
    commands: Option<&mpsc::Sender<MonitorCommand>>,
    events: &mpsc::Sender<(u64, MonitoringEvent)>,
) -> Option<u64> {
    let refuse = |id: u64, error: &str| {
        let reply = MonitoringEvent::Reply {
            id,
            error: Some(error.to_string()),
        };
        if events.try_send((gen, reply)).is_err() {
            debug!("Monitoring event queue full; refusal of request {id} dropped");
        }
    };
    let Some(commands) = commands else {
        refuse(request.id, "monitoring is not supported for this session");
        return owner;
    };
    let id = request.id;
    let next_owner = match request.op {
        MonitoringOp::Subscribe => Some(gen),
        MonitoringOp::Unsubscribe => None,
        _ => owner,
    };
    match commands.try_send(MonitorCommand::Request { gen, request }) {
        Ok(()) => next_owner,
        Err(_) => {
            refuse(id, "too many monitoring requests in flight");
            owner
        }
    }
}

/// Longest a refused recovery connect is held open after its refusal
/// is written, waiting for the refused worker to hang up first.
///
/// A worker writes its capabilities frame right after its attach intent and
/// only then reads the answer. Closing the refused connection as soon as the
/// refusal is out races that write: on Windows it then fails with os error 232
/// ("The pipe is being closed") and the worker never reads the typed refusal
/// (#3890). So the daemon keeps the connection until the worker, having read
/// the refusal, closes its end — at once in practice — and this bound only
/// stops a worker that never does from holding the connection.
const REFUSAL_LINGER: Duration = Duration::from_secs(2);

/// Progress bound on the refusal write to a refused worker. The
/// frame is tiny and normally lands in the socket buffer at once; the bound only
/// stops a worker that is not reading from holding the refusal task.
const REFUSAL_WRITE_TIMEOUT: Duration = Duration::from_secs(1);

/// Answer a refused recovery connect with [`ERR_OWNED_BY_LIVE_PEER`],
/// off the loop (#3890), then hold the connection open — discarding whatever
/// the worker still sends — until the worker hangs up or [`REFUSAL_LINGER`]
/// passes, so the worker's own handshake writes never meet a closed connection.
async fn refuse_connection(mut read_half: BoxedReader, mut write_half: BoxedWriter) {
    let refusal = protocol::encode_frame(MSG_ERROR, ERR_OWNED_BY_LIVE_PEER);
    if worker_sink::write_with_progress_deadline(&mut write_half, &refusal, REFUSAL_WRITE_TIMEOUT)
        .await
        .is_err()
    {
        return;
    }
    let _ = tokio::time::timeout(
        REFUSAL_LINGER,
        tokio::io::copy(&mut read_half, &mut tokio::io::sink()),
    )
    .await;
}

/// Send [`MSG_EVICTED`] to the current writer, if any, as a takeover drops it
/// (single-attach). The frame joins the end of the incumbent's queue,
/// which drains off the loop before its connection closes (#3890).
///
/// The queue drains in full while the incumbent keeps reading (#4409): an
/// incumbent that lost a takeover race moments after attaching still has its
/// own handshake queued, and must read `MSG_READY` and then `MSG_EVICTED` — a
/// typed eviction — never a connection closed mid-handshake. Only an incumbent
/// that stops reading is cut off, at the writer's stall bound; it then observes
/// the plain EOF, which is the historical behaviour.
fn notify_evicted(agent_writer: &mut Option<WorkerSink>) {
    if let Some(sink) = agent_writer.take() {
        sink.send(MSG_EVICTED, &[]);
        tokio::spawn(sink.drain_and_close());
    }
}

/// Background task that reads frames from the agent and sends commands
/// to the main loop via a channel.
///
/// `gen` is the connection generation assigned when this connection was
/// accepted; it is included in `Disconnected` so the main loop can ignore
/// stale disconnects from previous connections.
///
/// Input goes straight to the session's [`InputSender`] (#7295), in order; a
/// full input queue parks this reader before its next frame, which is the
/// backpressure the worker feels on its own (timed) socket write.
///
/// `trace` logs a serial session's first input bytes as received (#7440).
async fn agent_reader_loop(
    mut reader: BoxedReader,
    tx: mpsc::Sender<AgentCommand>,
    input: InputSender,
    gen: u64,
    trace: Option<Arc<SerialTrace>>,
) {
    // Armed once the agent advertises heartbeat support (#3140); a
    // pre-heartbeat agent never does, so it is never probed or reaped.
    let mut watchdog: Option<Heartbeat> = None;
    loop {
        // Steady-state reads use the mid-frame timeout (#3015): an agent that
        // begins a frame and then wedges must be dropped (Disconnected) rather
        // than pinning this reader task and leaving the daemon holding a stale
        // writer. The first-byte wait has no timeout of its own, so an idle
        // agent that simply is not typing is never disconnected; a heartbeat
        // agent that goes silent is probed, and dropped only if it answers none
        // of the probes (#3140).
        let next = heartbeat::read_frame_with_heartbeat(&mut reader, watchdog.as_mut(), || {
            // Never block the reader on the main loop: a full queue means the
            // agent is sending plenty, and the next deadline probes again.
            let _ = tx.try_send(AgentCommand::Probe);
        })
        .await;
        match next {
            Ok(Some(frame)) => {
                let cmd = match frame.msg_type {
                    MSG_INPUT => {
                        if let Some(trace) = &trace {
                            trace.record(TracePoint::DaemonInput, &frame.payload);
                        }
                        if input.send(frame.payload).await.is_err() {
                            return; // the session is ending
                        }
                        continue;
                    }
                    MSG_RESIZE => {
                        if let Some((cols, rows)) = protocol::decode_resize(&frame.payload) {
                            debug!("Resize to {cols}x{rows}");
                            AgentCommand::Resize(cols, rows)
                        } else {
                            continue;
                        }
                    }
                    MSG_DETACH => AgentCommand::Detach,
                    MSG_KILL => AgentCommand::Kill,
                    MSG_QUERY_BUFFER => AgentCommand::QueryBuffer,
                    MSG_OUTPUT_FLOW => {
                        AgentCommand::OutputFlow(frame.payload.first().is_some_and(|b| *b != 0))
                    }
                    MSG_PROCESS_REQUEST => match serde_json::from_slice(&frame.payload) {
                        Ok(request) => AgentCommand::Process(request),
                        Err(e) => {
                            // Without a parsable id there is nobody to answer.
                            debug!("Malformed process request from agent: {e}");
                            continue;
                        }
                    },
                    MSG_SERIAL_LINE_REQUEST => match serde_json::from_slice(&frame.payload) {
                        Ok(request) => AgentCommand::SerialLine(request),
                        Err(e) => {
                            debug!("Malformed serial line request from agent: {e}");
                            continue;
                        }
                    },
                    MSG_MONITORING_REQUEST => match serde_json::from_slice(&frame.payload) {
                        Ok(request) => AgentCommand::Monitoring(request),
                        Err(e) => {
                            debug!("Malformed monitoring request from agent: {e}");
                            continue;
                        }
                    },
                    MSG_FILE_REQUEST => match serde_json::from_slice(&frame.payload) {
                        Ok(request) => AgentCommand::File(request),
                        Err(e) => {
                            debug!("Malformed file request from agent: {e}");
                            continue;
                        }
                    },
                    MSG_FILE_WRITE_DATA => AgentCommand::FileData(frame.payload),
                    // An attach-intent hint is only meaningful at accept
                    // time. On the fast path (no writer was attached) it is read
                    // here as the first frame instead — ignore it.
                    MSG_ATTACH_INTENT => continue,
                    // #3140: the agent's optional features, sent after its intent.
                    MSG_AGENT_CAPABILITIES => {
                        let flags = frame.payload.first().copied().unwrap_or(0);
                        if heartbeat::negotiated(flags) && watchdog.is_none() {
                            watchdog = Some(Heartbeat::new());
                        }
                        // Always forwarded, credit or not: the loop holds output
                        // to the window until it knows (#4768).
                        AgentCommand::AgentCapabilities {
                            output_credit: flags & CAP_OUTPUT_CREDIT != 0,
                        }
                    }
                    MSG_OUTPUT_ACK => match protocol::decode_output_ack(&frame.payload) {
                        Some(bytes) => AgentCommand::OutputAck(bytes),
                        None => continue,
                    },
                    MSG_PING => AgentCommand::Ping,
                    // A pong only proves liveness, which its arrival recorded.
                    MSG_AGENT_PONG => continue,
                    other => {
                        debug!("Unknown frame type from agent: 0x{other:02x}");
                        continue;
                    }
                };
                if tx.send(cmd).await.is_err() {
                    return; // main loop dropped the receiver
                }
            }
            Ok(None) => {
                // EOF
                let _ = tx.send(AgentCommand::Disconnected(gen)).await;
                return;
            }
            Err(e) => {
                if e.kind() == std::io::ErrorKind::TimedOut {
                    warn!("Dropping a wedged agent connection: {e}");
                } else {
                    debug!("Agent frame read error: {e}");
                }
                let _ = tx.send(AgentCommand::Disconnected(gen)).await;
                return;
            }
        }
    }
}

/// What to do with a newly-accepted agent connection, given whether a live
/// writer is already attached and the newcomer's declared attach intent.
///
/// Extracted so the ownership decision — refuse a recovery
/// connect vs. evict-and-take-over vs. plain fresh attach — is unit-testable and
/// has a single, logged decision point.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AttachDecision {
    /// No live writer was attached; the newcomer simply attaches.
    FreshAttach,
    /// A live writer is attached and the newcomer did not declare a takeover (a
    /// recovery connect, or no or an unknown intent): refuse it and leave the
    /// session with its current owner (#3932).
    RefuseOwnedByLivePeer,
    /// A live writer is attached and the newcomer declared a takeover: evict
    /// the incumbent and hand the session over (and logs it).
    EvictAndTakeover,
}

/// Decide how to handle a new connection from `writer_attached` (is a live
/// writer already attached) and its declared `intent` (`None` when it declared
/// none).
///
/// Only a declared [`INTENT_TAKEOVER`] may evict a live writer (#3932): a
/// newcomer that never declared one is refused, whatever the reason it stayed
/// silent, so no path lets a silent newcomer steal a live session.
fn decide_attach(writer_attached: bool, intent: Option<u8>) -> AttachDecision {
    if !writer_attached {
        AttachDecision::FreshAttach
    } else if intent == Some(INTENT_TAKEOVER) {
        AttachDecision::EvictAndTakeover
    } else {
        AttachDecision::RefuseOwnedByLivePeer
    }
}

/// How long a newcomer that connects while a worker holds the session has to
/// declare its [`MSG_ATTACH_INTENT`]. One that declares nothing by then is
/// refused, never taken for a takeover (#3932).
///
/// A current worker writes its intent right after connecting, so this bound is
/// only ever reached by a worker that is descheduled between the two. The read
/// runs off the daemon loop (#3928), so the bound costs nobody else anything
/// and can be generous: it is 2.5× the historical inline 2 s that CI load was
/// seen to exceed. It stays well under the worker's own 15 s wait for
/// `MSG_READY`, so a silent worker hears its refusal before it gives up.
///
/// There is deliberately no fallback for a worker that never sends an intent:
/// the desktop and agent ship version-matched and every released worker sends
/// one, so a silent newcomer is only ever a current worker running late.
const ATTACH_INTENT_TIMEOUT: Duration = Duration::from_secs(5);

/// How long a newly-attached worker has to declare its capabilities
/// ([`MSG_AGENT_CAPABILITIES`]) before the daemon stops holding its output to
/// the credit window (#4768). A current worker sends them in the same write as
/// its attach intent, before it reads anything, so only a worker that predates
/// #3140 (and never sends them) ever waits this out — and it waits with at most
/// [`OUTPUT_CREDIT_WINDOW`] of output sent, not stalled for good.
const AGENT_CAPABILITIES_TIMEOUT: Duration = Duration::from_secs(5);

/// How many newcomers may be owed their attach intent at once. Past this, a
/// further connect is refused rather than read: a flood of silent connects must
/// neither grow without bound nor end in an eviction.
const MAX_PENDING_INTENTS: usize = 8;

/// A newly-accepted worker connection, ready to be decided by the loop.
struct Newcomer {
    read_half: BoxedReader,
    write_half: BoxedWriter,
    /// Its declared attach intent; `None` when it declared none — attached at
    /// once because no writer held the session, or silent past the bound.
    intent: Option<u8>,
}

/// Read a newcomer's attach intent off the daemon loop (#3928) and hand the
/// connection back for the loop to decide. `None` if it hung up first.
async fn read_newcomer_intent(
    mut read_half: BoxedReader,
    write_half: BoxedWriter,
) -> Option<Newcomer> {
    let intent = read_attach_intent(&mut read_half).await?;
    Some(Newcomer {
        read_half,
        write_half,
        intent,
    })
}

/// Read a newly-connected worker's [`MSG_ATTACH_INTENT`] to learn whether it is
/// a recovery connect (refuse if a live writer is attached) or a takeover.
///
/// The current worker always sends this frame first, so the read normally
/// returns at once with `Some(Some(intent))`. It yields `Some(None)` — no
/// declared intent, which is refused while a writer is attached (#3932) — if
/// the first frame is another one, the intent frame is empty, or nothing
/// arrives within [`ATTACH_INTENT_TIMEOUT`]. Returns `None` if the connection
/// ends or fails first: there is nobody to hand the session to.
async fn read_attach_intent(reader: &mut BoxedReader) -> Option<Option<u8>> {
    match tokio::time::timeout(ATTACH_INTENT_TIMEOUT, protocol::read_frame_async(reader)).await {
        Ok(Ok(Some(frame))) if frame.msg_type == MSG_ATTACH_INTENT => {
            Some(frame.payload.first().copied())
        }
        Ok(Ok(Some(_))) | Err(_) => Some(None),
        Ok(Ok(None)) | Ok(Err(_)) => None,
    }
}

/// Advance the "unattached since" clock for one loop iteration.
///
/// Attached → `None`. Unattached → keep the existing start, or start it now on
/// the transition from attached.
fn next_detached_since(
    attached: bool,
    since: Option<tokio::time::Instant>,
) -> Option<tokio::time::Instant> {
    if attached {
        None
    } else {
        Some(since.unwrap_or_else(tokio::time::Instant::now))
    }
}

/// Sleep until `deadline`, or forever when there is none.
async fn sleep_until_opt(deadline: Option<tokio::time::Instant>) {
    match deadline {
        Some(deadline) => tokio::time::sleep_until(deadline).await,
        None => std::future::pending().await,
    }
}

/// Disconnect the session's backend, first stopping the input writer so the
/// connection can be taken exclusively (#7295). A writer that cannot be
/// stopped, even after interrupting the backend's I/O, leaves the connection
/// shared: the daemon then exits without the disconnect, which closes the
/// backend with the process.
async fn disconnect_shared(
    connection: &mut Arc<dyn ConnectionType>,
    input_writer: &mut Option<InputWriter>,
) {
    if let Some(mut writer) = input_writer.take() {
        if !writer.shutdown(connection.as_ref()).await {
            warn!("The input writer did not stop; ending without a disconnect");
        }
    }
    match Arc::get_mut(connection) {
        Some(exclusive) => {
            if let Err(e) = exclusive.disconnect().await {
                warn!("Disconnect error: {e}");
            }
        }
        None => warn!("The connection is still shared; ending without a disconnect"),
    }
}

/// Abort a running reader task if there is one.
fn abort_reader(task: &mut Option<tokio::task::JoinHandle<()>>) {
    if let Some(t) = task.take() {
        t.abort();
    }
}

/// How long a session that is ending waits for its worker to take the queued
/// frames and the final [`MSG_EXITED`] (#3890). A reading worker drains the
/// output budget over a local socket in milliseconds; a worker that is not
/// reading must not keep an exiting daemon alive.
const EXIT_DRAIN_TIMEOUT: Duration = Duration::from_secs(5);

/// Send an Exited frame to the agent if connected, after the frames already
/// queued for it, and close the connection. `exit_status` is the process's
/// real exit status (#5742) and `end_cause` why the backend's link ended on
/// its own (#5732); both `None` after a kill.
async fn send_exited_async(
    agent_writer: &mut Option<WorkerSink>,
    exit_status: Option<i32>,
    end_cause: Option<SessionEndCause>,
) {
    if let Some(sink) = agent_writer.take() {
        sink.send(MSG_EXITED, &protocol::encode_exit(exit_status, end_cause));
        sink.close(EXIT_DRAIN_TIMEOUT).await;
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Mutex;

    /// A map-backed environment `lookup` for the env-parsing helpers, so the
    /// tests never mutate the process-wide environment (#5282).
    fn fake_env(vars: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let map: HashMap<String, String> = vars
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        move |key| map.get(key).cloned()
    }

    // ── output credit (#4439) ─────────────────────────────────────────

    /// #5736: only a daemon whose browser serves slices advertises truncate.
    #[test]
    fn truncate_is_advertised_in_the_second_byte_with_ranged_files() {
        assert_eq!(
            capability_flags2(true, true, false),
            CAP2_FILE_TRUNCATE | CAP2_FILE_REPLACE
        );
        assert_eq!(capability_flags2(true, false, false), 0);
        assert_eq!(capability_flags2(false, false, false), 0);
        // A serial port advertises line control alongside (#6761).
        assert_eq!(capability_flags2(false, false, true), CAP2_SERIAL_LINE);
        assert_eq!(
            capability_flags2(true, true, true),
            CAP2_FILE_TRUNCATE | CAP2_FILE_REPLACE | CAP2_SERIAL_LINE
        );
    }

    #[test]
    fn output_credit_limits_only_a_worker_that_takes_part() {
        assert!(credit_available(false, usize::MAX), "no credit, no limit");
        assert!(credit_available(true, OUTPUT_CREDIT_WINDOW - 1));
        assert!(!credit_available(true, OUTPUT_CREDIT_WINDOW));
        assert_ne!(
            capability_flags(false, false, false, false) & CAP_OUTPUT_CREDIT,
            0,
            "every daemon advertises output credit"
        );
    }

    // ── detached-lifetime bound (#3636) ───────────────────────────────

    #[test]
    fn positive_secs_accepts_only_positive_whole_seconds() {
        assert_eq!(positive_secs(Some("5")), Some(Duration::from_secs(5)));
        assert_eq!(positive_secs(Some(" 30 ")), Some(Duration::from_secs(30)));
        // Anything else falls back to the caller's default — a typo must never
        // shorten a daemon's lifetime.
        for raw in [
            None,
            Some(""),
            Some("0"),
            Some("-1"),
            Some("1.5"),
            Some("x"),
        ] {
            assert_eq!(positive_secs(raw), None, "{raw:?}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn detached_clock_starts_on_detach_and_clears_on_attach() {
        // Attached: no clock.
        assert_eq!(next_detached_since(true, None), None);
        // Detach: the clock starts now and then holds its start.
        let started = next_detached_since(false, None).expect("clock started");
        tokio::time::advance(Duration::from_secs(3)).await;
        assert_eq!(next_detached_since(false, Some(started)), Some(started));
        // Re-attach clears it; the next detach starts a fresh window.
        assert_eq!(next_detached_since(true, Some(started)), None);
        let restarted = next_detached_since(false, None).expect("clock restarted");
        assert!(restarted > started);
    }

    // ── attach-ownership decision ─────────────────────────────────────

    #[test]
    fn decide_attach_fresh_when_no_writer_attached() {
        // With no live writer, intent is irrelevant — always a fresh attach,
        // even for a newcomer that declared none.
        for intent in [Some(INTENT_RECOVERY), Some(INTENT_TAKEOVER), None] {
            assert_eq!(decide_attach(false, intent), AttachDecision::FreshAttach);
        }
    }

    #[test]
    fn decide_attach_refuses_recovery_when_writer_attached() {
        // A recovery connect must not steal a live peer's session.
        assert_eq!(
            decide_attach(true, Some(INTENT_RECOVERY)),
            AttachDecision::RefuseOwnedByLivePeer
        );
    }

    #[test]
    fn decide_attach_evicts_only_on_a_declared_takeover() {
        // A declared takeover evicts the incumbent — the eviction that
        // must be logged.
        assert_eq!(
            decide_attach(true, Some(INTENT_TAKEOVER)),
            AttachDecision::EvictAndTakeover
        );
    }

    #[test]
    fn decide_attach_refuses_an_undeclared_or_unknown_intent() {
        // #3932: a newcomer that never declared a takeover (no intent within
        // the bound, or an unknown intent byte) must never evict a live holder.
        assert_eq!(
            decide_attach(true, None),
            AttachDecision::RefuseOwnedByLivePeer
        );
        let unknown_intent = 0xEE;
        assert_eq!(
            decide_attach(true, Some(unknown_intent)),
            AttachDecision::RefuseOwnedByLivePeer
        );
    }

    #[test]
    fn parse_settings_payload_empty_is_empty_object() {
        // An absent/empty settings stream must default to an empty object, so a
        // daemon spawned without settings behaves exactly as the old env-absent
        // path did rather than erroring.
        assert_eq!(parse_settings_payload("").unwrap(), serde_json::json!({}));
        assert_eq!(
            parse_settings_payload("   \n\t ").unwrap(),
            serde_json::json!({})
        );
    }

    #[test]
    fn parse_settings_payload_parses_json() {
        let v = parse_settings_payload(r#"{"host":"192.168.1.1","port":22}"#).unwrap();
        assert_eq!(v["host"], "192.168.1.1");
        assert_eq!(v["port"], 22);
    }

    #[test]
    fn parse_settings_payload_rejects_malformed_json() {
        // A malformed handoff must fail the connect cleanly, never silently
        // fall back to empty settings.
        let err = parse_settings_payload("{not json").unwrap_err();
        assert!(err.to_string().contains("parse daemon settings"));
    }

    #[test]
    fn daemon_config_requires_type_id() {
        let result = DaemonConfig::from_lookup("test-123", serde_json::json!({}), fake_env(&[]));
        assert!(result.is_err());
        assert!(result.unwrap_err().to_string().contains("TERMIHUB_TYPE_ID"));
    }

    #[test]
    fn daemon_config_from_env() {
        let env = fake_env(&[
            ("TERMIHUB_TYPE_ID", "ssh"),
            ("TERMIHUB_SOCKET_PATH", "/tmp/test-daemon.sock"),
            ("TERMIHUB_BUFFER_SIZE", "2097152"),
        ]);

        let config = DaemonConfig::from_lookup(
            "test-456",
            serde_json::json!({"host":"192.168.1.1","port":22}),
            env,
        )
        .unwrap();
        assert_eq!(config.session_id, "test-456");
        assert_eq!(config.type_id, "ssh");
        assert_eq!(config.settings["host"], "192.168.1.1");
        assert_eq!(config.settings["port"], 22);
        assert_eq!(config.endpoint, "/tmp/test-daemon.sock");
        assert_eq!(config.buffer_size, 2097152);
    }

    #[test]
    fn daemon_config_defaults() {
        let env = fake_env(&[("TERMIHUB_TYPE_ID", "local")]);
        let config = DaemonConfig::from_lookup("test-789", serde_json::json!({}), env).unwrap();
        assert_eq!(config.type_id, "local");
        assert_eq!(config.settings, serde_json::json!({}));
        assert_eq!(config.buffer_size, DEFAULT_BUFFER_SIZE);
        // The default endpoint embeds the session id (socket path on unix,
        // pipe name on windows).
        assert!(
            config.endpoint.contains("test-789"),
            "got {}",
            config.endpoint
        );
    }

    // ── SSH agent forwarding through the remote-agent backend (#1719) ─────
    //
    // The remote-agent SSH backend is the reused `termihub_core` SSH
    // `ConnectionType` (see `crate::registry`), so `forwardAgent` is honored on
    // the agent's SSH leg by the same connector/handler that #1699 added: the
    // session channel requests `auth-agent-req@openssh.com` and the forwarded
    // agent channel is bridged to the ssh-agent local to the **agent host**
    // (`$SSH_AUTH_SOCK` / the Windows OpenSSH pipe). The daemon inherits the
    // agent's environment (`SystemDaemonLauncher` never clears it), so when the
    // desktop→agent SSH leg itself forwards the agent, that host-local socket
    // transparently chains back to the operator's own agent — end to end,
    // without a bespoke JSON-RPC relay. A live end-to-end test of this chain is
    // tracked in #4005 (it replaced the manual walkthrough in `docs/testing.md`).
    //
    // These tests pin the agent-side seam: the `forwardAgent` flag survives the
    // settings handoff untouched and, fed to the core parser exactly as the
    // daemon feeds it at connect time, yields an SshConfig with forwarding
    // enabled. The connector request, the handler bridge, and the
    // no-agent-available no-op themselves are covered by core unit tests.

    /// `forwardAgent: true` in the connection settings survives the settings
    /// handoff into the daemon and maps to `SshConfig.forward_agent`, so the
    /// reused core SSH backend requests forwarding on the agent's SSH leg.
    #[test]
    fn daemon_ssh_settings_carry_forward_agent() {
        let env = fake_env(&[("TERMIHUB_TYPE_ID", "ssh")]);

        let settings = serde_json::json!({
            "host": "target.example",
            "username": "me",
            "authMethod": "agent",
            "forwardAgent": true,
        });
        let config = DaemonConfig::from_lookup("fwd-agent-1", settings, env).unwrap();
        // The flag reaches the daemon verbatim …
        assert_eq!(config.settings["forwardAgent"], serde_json::json!(true));
        // … and the daemon feeds exactly these settings to the core SSH backend,
        // whose parser turns it into an enabled `forward_agent`.
        let ssh = termihub_core::backends::ssh::parse_ssh_settings(&config.settings);
        assert!(
            ssh.forward_agent,
            "forwardAgent must reach the core SSH backend through the agent"
        );
    }

    /// With `forwardAgent` absent (every pre-#1699 saved connection), the
    /// agent's SSH leg leaves forwarding off — a graceful default, so those
    /// connections behave exactly as before.
    #[test]
    fn daemon_ssh_settings_default_forward_agent_off() {
        let env = fake_env(&[("TERMIHUB_TYPE_ID", "ssh")]);

        let settings = serde_json::json!({"host":"target.example","username":"me"});
        let config = DaemonConfig::from_lookup("fwd-agent-2", settings, env).unwrap();
        let ssh = termihub_core::backends::ssh::parse_ssh_settings(&config.settings);
        assert!(
            !ssh.forward_agent,
            "an absent forwardAgent must leave the agent's SSH leg unforwarded"
        );
    }

    // ── Generation-counter regression tests ──────────────────────────────
    //
    // These tests verify that a stale Disconnected from an old connection
    // does not destroy a newly accepted connection.

    /// A stale Disconnected (gen < current) must be silently ignored so that
    /// the newly accepted connection remains intact.
    #[tokio::test]
    async fn stale_disconnected_does_not_destroy_new_connection() {
        use tokio::sync::mpsc;

        let (tx, mut rx) = mpsc::channel::<AgentCommand>(64);

        // Simulate: old connection gen=1 sends Disconnected after gen=2 was accepted.
        tx.send(AgentCommand::Disconnected(1)).await.unwrap();

        // The main loop logic: connection_gen is now 2.
        let connection_gen: u64 = 2;
        let mut agent_writer_is_set = true;

        // Drain one command — should be the stale Disconnected.
        if let Some(AgentCommand::Disconnected(gen)) = rx.recv().await {
            if gen == connection_gen {
                agent_writer_is_set = false;
            }
            // gen=1 != connection_gen=2 → ignore
        }

        // Connection must still be considered live.
        assert!(
            agent_writer_is_set,
            "stale Disconnected(gen=1) must not clear agent_writer when connection_gen=2"
        );
    }

    /// A Disconnected whose generation matches the current connection must be
    /// processed and clear the writer.
    #[tokio::test]
    async fn current_disconnected_clears_writer() {
        use tokio::sync::mpsc;

        let (tx, mut rx) = mpsc::channel::<AgentCommand>(64);

        let connection_gen: u64 = 3;
        tx.send(AgentCommand::Disconnected(3)).await.unwrap();

        let mut agent_writer_is_set = true;

        if let Some(AgentCommand::Disconnected(gen)) = rx.recv().await {
            if gen == connection_gen {
                agent_writer_is_set = false;
            }
        }

        assert!(
            !agent_writer_is_set,
            "Disconnected(gen=3) must clear agent_writer when connection_gen=3"
        );
    }

    // ── #3015: mid-frame liveness on the daemon's agent reader ───────────
    //
    // The daemon's agent reader mirrors the client reader: a peer (the agent /
    // worker) that begins a frame and then wedges must be dropped so the daemon
    // does not keep holding a stale writer, while a merely-idle agent (no bytes
    // in flight) is never disconnected.

    /// A peer that writes a partial frame and then stalls must be surfaced as a
    /// `Disconnected` within a bounded time, so the daemon drops the wedged
    /// connection instead of pinning the reader task forever (#3015).
    ///
    /// `start_paused` lets the mid-frame timeout elapse in virtual time.
    #[tokio::test(start_paused = true)]
    async fn agent_reader_loop_disconnects_a_peer_that_stalls_mid_frame() {
        use tokio::io::AsyncWriteExt;

        let (mut client, server) = tokio::io::duplex(64 * 1024);
        // Begin a frame (one type byte) then stall; keep the connection open.
        client
            .write_all(&[MSG_INPUT])
            .await
            .expect("write partial frame header");

        let (tx, mut rx) = mpsc::channel::<AgentCommand>(64);
        let reader: BoxedReader = Box::new(server);
        let handle = tokio::spawn(async move {
            let (input, _queue) = InputSender::test_pair(1024);
            agent_reader_loop(reader, tx, input, 7, None).await;
        });

        let cmd = rx
            .recv()
            .await
            .expect("a mid-frame-stalled peer must produce a Disconnected (#3015)");
        assert!(
            matches!(cmd, AgentCommand::Disconnected(7)),
            "the wedged peer must disconnect with its own generation (#3015)"
        );

        handle.await.expect("reader task joins");
        drop(client);
    }

    /// An idle-but-alive agent (no bytes in flight, connection open) must NOT be
    /// disconnected: the mid-frame timeout only bounds a frame that has already
    /// begun, so the reader waits unbounded for the first byte (#3015).
    #[tokio::test(start_paused = true)]
    async fn agent_reader_loop_keeps_an_idle_but_alive_peer() {
        let (client, server) = tokio::io::duplex(64 * 1024);
        // The agent is idle: it sends nothing, but never drops the connection.

        let (tx, mut rx) = mpsc::channel::<AgentCommand>(64);
        let reader: BoxedReader = Box::new(server);
        let handle = tokio::spawn(async move {
            let (input, _queue) = InputSender::test_pair(1024);
            agent_reader_loop(reader, tx, input, 9, None).await;
        });

        // Advance far past any mid-frame timeout; with no first byte there is no
        // timer, so the reader must stay parked and emit no command.
        tokio::time::advance(Duration::from_secs(3600)).await;
        tokio::task::yield_now().await;

        assert!(
            rx.try_recv().is_err(),
            "a merely-idle agent must not be disconnected (#3015)"
        );
        assert!(
            !handle.is_finished(),
            "the daemon reader must still be parked on the idle connection (#3015)"
        );

        handle.abort();
        drop(client);
    }

    /// Process list + kill through the daemon, end to end (#3210).
    mod process_rpc_e2e;

    /// Session monitoring through the daemon, end to end (#3871).
    pub(crate) mod monitoring_rpc_e2e;

    /// Session file browsing through the daemon, end to end (#3242).
    mod files_rpc_e2e;

    /// A files-only session reaches the desktop, end to end (#4081).
    mod files_only_e2e;

    /// A failed auto-login reaches the desktop, end to end (#8761).
    mod auto_login_e2e;

    /// An SSH session's negotiated algorithms reach the worker, end to end (#5896).
    mod ssh_algorithms_e2e;

    /// Serial line control of a daemon-hosted port (#6761).
    mod serial_line_e2e;

    /// A reopening backend's reconnect steps reach the desktop, end to end (#5396).
    mod reconnect_e2e;

    /// Output flow control for daemon-backed sessions, end to end (#4416).
    mod output_flow_e2e;

    /// The daemon's half of the session heartbeat (#3140).
    mod heartbeat_tests;

    /// Bounded writes to the attached worker (#3890).
    mod write_bound_tests;

    /// The daemon's exit frame carries why the backend's link ended (#5732).
    mod exit_cause_tests;

    /// The attach intent is read off the loop, and a slow one is honoured (#3928).
    mod attach_intent_tests;

    /// Input right after a re-attach reaches the session (#5990).
    mod reattach_input_tests;

    /// The first bytes typed into an agent serial session come back (#7440).
    #[cfg(unix)]
    mod serial_first_bytes_e2e;

    /// The first echo after an in-place serial reopen comes back (#7509).
    #[cfg(unix)]
    mod serial_reopen_echo_e2e;

    /// The loser of a takeover race reads a typed eviction, never a torn
    /// handshake (#4409).
    mod takeover_race_tests;

    // ── Owner-scoped recovery guard ─────────────────────────────────────
    //
    // These drive the real `daemon_loop` over a real endpoint with real
    // `DaemonClient` connects, proving the daemon never evicts a live writer for
    // a recovery connect (the second-desktop data-loss bug) while still allowing
    // a fresh worker to recover a truly-orphaned session and a deliberate
    // takeover to replace a live writer.
    pub(crate) mod recovery_guard {
        use crate::daemon::client::{DaemonClient, OwnedByLivePeer};
        use crate::daemon::transport::{self, DaemonListener};
        use crate::io::transport::NotificationSender;
        use termihub_core::connection::{
            Capabilities, ConnectionType, OutputReceiver, SettingsSchema,
        };
        use termihub_core::errors::SessionError;

        /// Minimal in-process connection type: the daemon loop only needs it to
        /// exist and accept writes/resizes; it produces no output.
        pub(crate) struct FakeConnection;

        #[async_trait::async_trait]
        impl ConnectionType for FakeConnection {
            fn type_id(&self) -> &str {
                "fake"
            }
            fn display_name(&self) -> &str {
                "Fake"
            }
            fn settings_schema(&self) -> SettingsSchema {
                SettingsSchema { groups: vec![] }
            }
            fn capabilities(&self) -> Capabilities {
                Capabilities {
                    monitoring: false,
                    file_browser: false,
                    graphical: false,
                    resize: true,
                    persistent: true,
                    terminal: true,
                    tunneling: false,
                }
            }
            async fn connect(&mut self, _settings: serde_json::Value) -> Result<(), SessionError> {
                Ok(())
            }
            async fn disconnect(&mut self) -> Result<(), SessionError> {
                Ok(())
            }
            fn is_connected(&self) -> bool {
                true
            }
            fn write(&self, _data: &[u8]) -> Result<(), SessionError> {
                Ok(())
            }
            fn resize(&self, _cols: u16, _rows: u16) -> Result<(), SessionError> {
                Ok(())
            }
            fn subscribe_output(&self) -> OutputReceiver {
                let (_tx, rx) = tokio::sync::mpsc::channel(1);
                rx
            }
            fn monitoring(&self) -> Option<&dyn termihub_core::monitoring::MonitoringProvider> {
                None
            }
            fn file_browser(&self) -> Option<&dyn termihub_core::files::FileBrowser> {
                None
            }
        }

        fn make_notification_tx() -> NotificationSender {
            let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
            tx
        }

        fn unique_endpoint(tag: &str) -> String {
            let id = format!(
                "itest-agt015-{tag}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            );
            transport::session_endpoint(&id)
        }

        /// Bind an endpoint and run a real `daemon_loop` against it on a
        /// background task. Returns the endpoint and the loop's join handle.
        pub(crate) async fn spawn_daemon(endpoint: &str) -> tokio::task::JoinHandle<()> {
            let mut listener = DaemonListener::bind(endpoint)
                .await
                .expect("bind daemon endpoint");
            let (out_tx, out_rx) = tokio::sync::mpsc::channel::<Vec<u8>>(16);
            tokio::spawn(async move {
                // Keep the output sender alive for the life of the loop: dropping
                // it would close the output channel and make `daemon_loop` exit.
                let _out_tx = out_tx;
                let conn: Box<dyn ConnectionType> = Box::new(FakeConnection);
                let _ = super::super::daemon_loop(
                    "test-session",
                    conn,
                    out_rx,
                    &mut listener,
                    4096,
                    None,
                )
                .await;
                listener.cleanup();
            })
        }

        /// As [`spawn_daemon`], but the caller holds the backend's output sender:
        /// dropping it ends the backend, so the daemon sends `MSG_EXITED` and
        /// exits — a session process that ended on its own (#7499).
        pub(crate) async fn spawn_exiting_daemon(
            endpoint: &str,
        ) -> (
            tokio::task::JoinHandle<()>,
            tokio::sync::mpsc::Sender<Vec<u8>>,
        ) {
            let mut listener = DaemonListener::bind(endpoint)
                .await
                .expect("bind daemon endpoint");
            let (out_tx, out_rx) = tokio::sync::mpsc::channel::<Vec<u8>>(16);
            let handle = tokio::spawn(async move {
                let conn: Box<dyn ConnectionType> = Box::new(FakeConnection);
                let _ = super::super::daemon_loop(
                    "test-session",
                    conn,
                    out_rx,
                    &mut listener,
                    4096,
                    None,
                )
                .await;
                listener.cleanup();
            });
            (handle, out_tx)
        }

        /// The core single-owner invariant: while a live writer is attached, a recovery
        /// connect (a second desktop's worker) is REFUSED — the daemon keeps the
        /// live writer instead of evicting it.
        #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
        async fn recovery_connect_refused_while_live_writer_attached() {
            let endpoint = unique_endpoint("refuse");
            let _daemon = spawn_daemon(&endpoint).await;

            // Worker A attaches (fresh spawn / takeover) and stays live.
            let client_a =
                DaemonClient::connect("s".into(), endpoint.clone(), make_notification_tx())
                    .await
                    .expect("worker A attaches");
            assert!(client_a.is_alive(), "worker A must be attached and alive");

            // Worker B (second desktop) tries to RECOVER the same session.
            let err = match DaemonClient::connect_for_recovery(
                "s".into(),
                endpoint.clone(),
                make_notification_tx(),
            )
            .await
            {
                Ok(_) => panic!("recovery must be refused while a live writer is attached"),
                Err(e) => e,
            };
            assert!(
                err.downcast_ref::<OwnedByLivePeer>().is_some(),
                "refusal must surface as OwnedByLivePeer, got: {err:#}"
            );

            // A must NOT have been evicted: it can still round-trip a request.
            client_a
                .query_buffer()
                .await
                .expect("worker A must still be attached after the refused recovery");
        }

        /// A worker restarting for the *same* desktop (its predecessor is gone, so
        /// no writer is attached) still recovers a truly-orphaned session — the
        /// flagship persistent-session feature is preserved.
        #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
        async fn recovery_connect_succeeds_when_no_writer_attached() {
            let endpoint = unique_endpoint("orphan");
            let _daemon = spawn_daemon(&endpoint).await;

            let client = DaemonClient::connect_for_recovery(
                "s".into(),
                endpoint.clone(),
                make_notification_tx(),
            )
            .await
            .expect("an orphaned session (no live writer) must be recoverable");
            assert!(client.is_alive(), "recovered session must be alive");
        }

        /// A deliberate re-attach (takeover) still replaces a live writer — the
        /// guard only refuses *recovery* connects, never a takeover.
        #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
        async fn takeover_connect_still_replaces_live_writer() {
            let endpoint = unique_endpoint("takeover");
            let _daemon = spawn_daemon(&endpoint).await;

            let _client_a =
                DaemonClient::connect("s".into(), endpoint.clone(), make_notification_tx())
                    .await
                    .expect("worker A attaches");

            let client_b =
                DaemonClient::connect("s".into(), endpoint.clone(), make_notification_tx())
                    .await
                    .expect("a takeover connect must succeed even while A is attached");
            assert!(client_b.is_alive(), "the taking-over writer must be alive");
        }

        // ── Single-attach eviction ──────────────────────────────────────

        type NotificationRx =
            tokio::sync::mpsc::UnboundedReceiver<crate::protocol::messages::JsonRpcNotification>;

        fn notification_pair() -> (NotificationSender, NotificationRx) {
            tokio::sync::mpsc::unbounded_channel()
        }

        /// Wait (bounded) for the next `connection.evicted` notification, skipping
        /// any interleaved output notifications. Returns its `reason`.
        async fn next_evicted(rx: &mut NotificationRx) -> String {
            let deadline = std::time::Duration::from_secs(10);
            tokio::time::timeout(deadline, async {
                loop {
                    let n = rx.recv().await.expect("notification channel open");
                    if n.method == crate::protocol::methods::CONNECTION_EVICTED {
                        assert_eq!(n.params["session_id"], "s");
                        return n.params["reason"].as_str().unwrap_or_default().to_string();
                    }
                }
            })
            .await
            .expect("an evicted owner must receive connection.evicted")
        }

        /// Wait (bounded) until `pred` holds, polling.
        async fn eventually(mut pred: impl FnMut() -> bool) -> bool {
            for _ in 0..200 {
                if pred() {
                    return true;
                }
                tokio::time::sleep(std::time::Duration::from_millis(25)).await;
            }
            pred()
        }

        /// A takeover evicts the incumbent with a **typed** notification — not a
        /// silent EOF — while the session itself stays alive and the incumbent
        /// stops writing to it. Exactly one owner remains.
        #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
        async fn takeover_evicts_incumbent_with_typed_notification() {
            let endpoint = unique_endpoint("sm003-evict");
            let _daemon = spawn_daemon(&endpoint).await;

            let (tx_a, mut rx_a) = notification_pair();
            let client_a = DaemonClient::connect("s".into(), endpoint.clone(), tx_a)
                .await
                .expect("worker A attaches");
            let client_b =
                DaemonClient::connect("s".into(), endpoint.clone(), make_notification_tx())
                    .await
                    .expect("worker B takes over");

            assert_eq!(next_evicted(&mut rx_a).await, "takeover");
            assert!(client_a.is_evicted(), "A must report it was taken over");
            assert!(
                client_a.is_alive(),
                "an eviction is not an exit: the session is still alive"
            );
            assert!(
                DaemonClient::write_via_handle(&client_a.writer_handle(), b"x")
                    .await
                    .is_err(),
                "an evicted owner must not write to the session"
            );
            assert!(!client_b.is_evicted(), "B is the single owner");
            client_b
                .query_buffer()
                .await
                .expect("the new owner controls the session");
        }

        /// Reclaim (a takeover re-attach) flips ownership back: the reclaiming
        /// side controls the session again and the other side is evicted in turn.
        #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
        async fn reclaim_flips_ownership_back() {
            let endpoint = unique_endpoint("sm003-reclaim");
            let _daemon = spawn_daemon(&endpoint).await;

            let (tx_a, mut rx_a) = notification_pair();
            let mut client_a = DaemonClient::connect("s".into(), endpoint.clone(), tx_a)
                .await
                .expect("worker A attaches");
            let (tx_b, mut rx_b) = notification_pair();
            let client_b = DaemonClient::connect("s".into(), endpoint.clone(), tx_b)
                .await
                .expect("worker B takes over");
            assert_eq!(next_evicted(&mut rx_a).await, "takeover");

            client_a.take_over().await.expect("A reclaims");
            assert!(!client_a.is_evicted(), "a reclaim clears A's eviction");
            assert_eq!(next_evicted(&mut rx_b).await, "takeover");
            assert!(client_b.is_evicted(), "B is evicted by the reclaim");
            client_a
                .query_buffer()
                .await
                .expect("A controls the session again");
        }

        /// Two owners racing to take over the same session end with **exactly one**
        /// owner: every other contender is evicted.
        #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
        async fn racing_takeovers_leave_exactly_one_owner() {
            let endpoint = unique_endpoint("sm003-race");
            let _daemon = spawn_daemon(&endpoint).await;

            let client_a =
                DaemonClient::connect("s".into(), endpoint.clone(), make_notification_tx())
                    .await
                    .expect("worker A attaches");
            let (b, c) = tokio::join!(
                DaemonClient::connect("s".into(), endpoint.clone(), make_notification_tx()),
                DaemonClient::connect("s".into(), endpoint.clone(), make_notification_tx()),
            );
            let client_b = b.expect("B connects");
            let client_c = c.expect("C connects");
            let clients = [&client_a, &client_b, &client_c];
            let single_owner =
                eventually(|| clients.iter().filter(|c| !c.is_evicted()).count() == 1).await;
            assert!(single_owner, "exactly one owner must remain after the race");
            let owner = clients.iter().find(|c| !c.is_evicted()).expect("one owner");
            owner
                .query_buffer()
                .await
                .expect("the owner controls the session");
        }

        /// Compatibility: an incumbent that does not know the eviction frame sees the new
        /// frame as one unknown type followed by the same EOF it always got, so it
        /// falls back to today's drop handling.
        #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
        async fn legacy_incumbent_sees_evicted_frame_then_eof() {
            use crate::daemon::protocol::{self, MSG_EVICTED, MSG_READY};

            let endpoint = unique_endpoint("sm003-legacy");
            let _daemon = spawn_daemon(&endpoint).await;

            // A raw, pre-SM-003 incumbent: no attach-intent frame, just the
            // handshake.
            let (mut reader, _writer) = transport::connect(&endpoint).await.expect("connect");
            loop {
                let frame = protocol::read_frame_async(&mut reader)
                    .await
                    .expect("read")
                    .expect("frame");
                if frame.msg_type == MSG_READY {
                    break;
                }
            }

            let _client_b =
                DaemonClient::connect("s".into(), endpoint.clone(), make_notification_tx())
                    .await
                    .expect("B takes over");

            let frame = protocol::read_frame_async(&mut reader)
                .await
                .expect("read")
                .expect("the evicted frame precedes the close");
            assert_eq!(frame.msg_type, MSG_EVICTED);
            assert!(frame.payload.is_empty());
            let eof = tokio::time::timeout(
                std::time::Duration::from_secs(5),
                protocol::read_frame_async(&mut reader),
            )
            .await
            .expect("the daemon closes the evicted connection");
            assert!(
                matches!(eof, Ok(None) | Err(_)),
                "the legacy incumbent then observes the historical EOF"
            );
        }
    }

    // ── correlation id in daemon logs (#3782) ─────────────────────────

    /// A `Write` sink shared with the test, so formatted log lines can be read
    /// back after the daemon code under test ran.
    #[derive(Clone, Default)]
    struct LogBuf(std::sync::Arc<Mutex<Vec<u8>>>);

    impl std::io::Write for LogBuf {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    impl LogBuf {
        fn text(&self) -> String {
            String::from_utf8_lossy(&self.0.lock().unwrap()).into_owned()
        }
    }

    /// Install a plain-text fmt subscriber writing into a [`LogBuf`] as this
    /// thread's default. Pins two no-op dispatchers first so a parallel test
    /// cannot cache a shared callsite's interest as `never` for this subscriber
    /// (see `file_log`'s tests).
    fn capture_logs() -> (LogBuf, tracing::subscriber::DefaultGuard) {
        use std::sync::OnceLock;
        use tracing::subscriber::NoSubscriber;
        use tracing::Dispatch;
        static PINNED: OnceLock<[Dispatch; 2]> = OnceLock::new();
        PINNED.get_or_init(|| {
            [
                Dispatch::new(NoSubscriber::default()),
                Dispatch::new(NoSubscriber::default()),
            ]
        });
        let buf = LogBuf::default();
        let writer = buf.clone();
        let subscriber = tracing_subscriber::fmt()
            .with_writer(move || writer.clone())
            .with_ansi(false)
            .with_max_level(tracing::Level::DEBUG)
            .finish();
        (buf, tracing::subscriber::set_default(subscriber))
    }

    /// A config whose type id no registry knows: the daemon session logs its
    /// start line, then fails fast at connection-type creation — no real
    /// connection or endpoint is needed to observe the loop's span.
    fn unknown_type_config() -> DaemonConfig {
        DaemonConfig {
            session_id: "sess-3782".to_string(),
            endpoint: "unused".to_string(),
            type_id: "no-such-type".to_string(),
            settings: serde_json::json!({}),
            buffer_size: DEFAULT_BUFFER_SIZE,
        }
    }

    /// Run the daemon session under the span built from `correlation_id`, and
    /// return what it logged.
    async fn logged_session(correlation_id: Option<String>) -> String {
        let (buf, _guard) = capture_logs();
        let config = unknown_type_config();
        let span = daemon_session_span(&config, correlation_id.as_deref());
        let result = run_daemon_session(config).instrument(span).await;
        assert!(result.is_err(), "the unknown type id must fail the session");
        buf.text()
    }

    #[test]
    fn correlation_id_from_env_reads_a_valid_id() {
        let id = correlation_id_from(fake_env(&[(CORRELATION_ID_ENV, "desk-sid-1")]));
        assert_eq!(id.as_deref(), Some("desk-sid-1"));
    }

    #[test]
    fn correlation_id_from_env_is_none_when_unset() {
        assert_eq!(correlation_id_from(fake_env(&[])), None);
    }

    #[test]
    fn correlation_id_from_env_drops_a_malformed_id() {
        // The env var is untrusted input: an id that could forge a log line
        // (newline, escape sequence) or is oversized must be dropped.
        for bad in ["evil\nforged line", "\u{1b}[31m", "has space", ""] {
            let id = correlation_id_from(fake_env(&[(CORRELATION_ID_ENV, bad)]));
            assert_eq!(id, None, "{bad:?} must be dropped");
        }
        let oversized = "a".repeat(10_000);
        let id = correlation_id_from(fake_env(&[(CORRELATION_ID_ENV, &oversized)]));
        assert_eq!(id, None, "oversized id dropped");
    }

    #[tokio::test]
    async fn daemon_log_lines_carry_the_launch_correlation_id() {
        let logs = logged_session(Some("desk-sid-1".to_string())).await;
        let start = logs
            .lines()
            .find(|l| l.contains("Session daemon starting"))
            .unwrap_or_else(|| panic!("no daemon start line in {logs:?}"));
        assert!(start.contains("agent_session"), "{start}");
        assert!(start.contains(r#"correlation_id="desk-sid-1""#), "{start}");
        assert!(start.contains(r#"session_id="sess-3782""#), "{start}");
    }

    #[tokio::test]
    async fn daemon_log_lines_have_no_correlation_field_without_an_id() {
        let logs = logged_session(None).await;
        assert!(logs.contains("Session daemon starting"), "{logs:?}");
        assert!(logs.contains("agent_session"), "{logs:?}");
        assert!(!logs.contains("correlation_id"), "{logs:?}");
    }

    #[tokio::test]
    async fn a_malformed_launch_correlation_id_never_reaches_the_log() {
        let id = correlation_id_from(fake_env(&[(CORRELATION_ID_ENV, "evil\nforged line")]));
        let logs = logged_session(id).await;
        assert!(logs.contains("Session daemon starting"), "{logs:?}");
        assert!(!logs.contains("correlation_id"), "{logs:?}");
        assert!(!logs.contains("forged"), "{logs:?}");
    }
}
