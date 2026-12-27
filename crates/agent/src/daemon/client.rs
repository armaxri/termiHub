//! Reusable daemon client for connecting to session daemon processes.
//!
//! Manages the transport connection (Unix socket on unix, named pipe on
//! windows — see [`crate::daemon::transport`]), reader task, and provides
//! methods for write_input, resize, attach, detach, and close. Used by both
//! `ShellBackend` and `DockerBackend`.

use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, OnceLock};
use std::time::Duration;

use base64::Engine;
use tokio::io::AsyncReadExt;
use tokio::sync::Mutex;
use tracing::{debug, error, info, warn};

use crate::daemon::files_rpc::{DaemonFileBrowser, FileChannel};
use crate::daemon::heartbeat::{self, Heartbeat};
use crate::daemon::monitoring_rpc::{DaemonMonitoringProvider, MonitoringChannel};
use crate::daemon::process_rpc::{DaemonProcessManager, ProcessChannel};
use crate::daemon::protocol::{self, *};
use crate::daemon::serial_line_rpc::{DaemonSerialLine, SerialLineChannel};
use crate::daemon::serial_reopen::ReopenStatus;
use crate::daemon::transport::{self, BoxedReader, BoxedWriter};
use crate::io::transport::NotificationSender;
use crate::protocol::messages::JsonRpcNotification;
use crate::protocol::methods::{
    ConnectionAutoLoginFailureNotification, ConnectionErrorNotification,
    ConnectionEvictedNotification, ConnectionExitNotification, ConnectionFilesOnlyNotification,
    ConnectionOutputNotification, ConnectionReconnectNotification, CONNECTION_AUTO_LOGIN_FAILURE,
    CONNECTION_ERROR, CONNECTION_EVICTED, CONNECTION_EXIT, CONNECTION_FILES_ONLY,
    CONNECTION_OUTPUT, CONNECTION_RECONNECT,
};
use crate::session::output_budget::OutputBudget;
use crate::transport::{charged, to_params};
use termihub_core::connection::{AutoLoginFailure, SessionEndCause, SshNegotiatedAlgorithms};
use termihub_core::session::serial_trace::{self, TracePoint};

/// How long to wait for the Ready frame after connecting.
///
/// Like the connect timeout, this is generous so a daemon that is slow to
/// finish startup and send `MSG_READY` under CI load is not dropped prematurely.
const READY_TIMEOUT: Duration = Duration::from_secs(15);

/// Upper bound on a single framed write to the daemon.
///
/// Every write path locks the `writer` [`Mutex`] and holds the guard across the
/// whole [`protocol::write_frame_async`] — this is **deliberate**: frames must
/// not interleave on the socket, so only one write may be in flight at a time.
/// The hazard is not the lock scope but the *unbounded* wait inside it: a wedged
/// daemon (one that has stopped reading, leaving the socket buffer full) would
/// otherwise hold the writer lock for the whole write, blocking every other
/// sender — input, resize, detach, kill — behind one hung write, with no way for
/// the teardown paths (`detach`/`close`) to make progress.
///
/// Wrapping the write in this timeout keeps the serialization intact (the lock
/// is still held across the single write, so ordering/integrity are unchanged)
/// while bounding how long a wedged socket can hold it. A timed-out write
/// returns an error so teardown proceeds instead of hanging indefinitely. The
/// bound is generous so a merely-busy daemon is never tripped; only a genuinely
/// stuck socket reaches it.
const WRITE_TIMEOUT: Duration = Duration::from_secs(10);

/// Write a single frame to the daemon, bounded by [`WRITE_TIMEOUT`].
///
/// Preserves the caller's serialization (it is invoked while the `writer` mutex
/// guard is held, exactly as before), but a stalled socket can no longer hold
/// the lock forever: on timeout it returns an error and the write is abandoned.
pub(crate) async fn write_frame_timed(
    writer: &mut BoxedWriter,
    msg_type: u8,
    payload: &[u8],
) -> anyhow::Result<()> {
    match tokio::time::timeout(
        WRITE_TIMEOUT,
        protocol::write_frame_async(writer, msg_type, payload),
    )
    .await
    {
        Ok(res) => res.map_err(anyhow::Error::from),
        Err(_) => Err(anyhow::anyhow!(
            "daemon write (frame 0x{msg_type:02x}) timed out after {WRITE_TIMEOUT:?}"
        )),
    }
}

/// Returned by [`DaemonClient::connect_for_recovery`] when the daemon refuses
/// the connect because a live writer — another attached desktop's worker — is
/// already holding the session.
///
/// [`recover_sessions`] treats this as "owned by a live peer": it skips the
/// session and, unlike a genuine connect failure, leaves it in the shared
/// `state.json` so its live owner is undisturbed.
///
/// [`recover_sessions`]: crate::session::manager::SessionManager::recover_sessions
#[derive(Debug, thiserror::Error)]
#[error("session daemon refused recovery: a live connection is already attached")]
pub struct OwnedByLivePeer;

/// Result of [`DaemonClient::probe_holder`] on a live daemon (#3369).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProbeOutcome {
    /// No worker holds the session; it runs unattached.
    Free,
    /// Another live worker (another desktop) holds the session.
    HeldByPeer,
}

/// Future returned by an [`ExitHook`].
pub type ExitHookFuture = Pin<Box<dyn Future<Output = ()> + Send>>;

/// How a daemon-backed session ended, as its reader saw it (#7499).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DaemonEnd {
    /// The daemon reported its backend exited (`MSG_EXITED`): the session's
    /// process is gone for good and the daemon removes its own endpoint.
    Exited,
    /// The connection to the daemon ended without an exit (EOF or a read
    /// error): the daemon was killed, crashed, or was failed as wedged. A
    /// wedged daemon may still run, so nothing about it is forgotten.
    Lost,
}

/// Callback invoked once when the daemon reader detects the backend has exited
/// on its own — an `MSG_EXITED` frame ([`DaemonEnd::Exited`]), a clean EOF, or
/// a transport read error ([`DaemonEnd::Lost`]).
///
/// The [`SessionManager`](crate::session::manager::SessionManager) installs one
/// via [`DaemonClient::set_exit_hook`] so a naturally-exiting daemon-backed
/// session promptly runs its deferred self-update auto-apply, mirroring the
/// in-process output-forwarder path (#2378/#2381). The reader awaits the
/// returned future, so the hook may do async work (e.g. lock the session map).
pub type ExitHook = Arc<dyn Fn(DaemonEnd) -> ExitHookFuture + Send + Sync>;

/// Shared, set-once slot holding a session's [`ExitHook`].
///
/// Shared between the [`DaemonClient`] and its background reader task(s) so the
/// hook can be installed *after* [`DaemonClient::connect`] has already spawned
/// the reader, and so a reader respawned on reattach still observes it. Empty
/// when no hook was installed (e.g. a manager not built through
/// [`SessionManager::into_arc`](crate::session::manager::SessionManager::into_arc),
/// or a client used in isolation), in which case the reader simply skips it.
type ExitHookSlot = Arc<OnceLock<ExitHook>>;

/// Run the installed exit hook, if any. Called by the reader once its backend
/// has exited on its own.
async fn run_exit_hook(slot: &ExitHookSlot, end: DaemonEnd) {
    if let Some(hook) = slot.get() {
        hook(end).await;
    }
}

/// Cloneable handle to the daemon's write half.
///
/// Extracted from a [`DaemonClient`] via [`DaemonClient::writer_handle`] so
/// callers can write to the daemon without holding a borrow of the client
/// itself (e.g. across an async boundary while a sessions mutex is locked).
pub type DaemonWriterHandle = Arc<Mutex<Option<BoxedWriter>>>;

/// `connection.evicted` `reason`: a live takeover — another worker attached with
/// takeover intent and the daemon evicted this one ([`MSG_EVICTED`]).
pub const EVICTED_REASON_TAKEOVER: &str = "takeover";
/// `connection.evicted` `reason`: found held at worker start-up — session recovery
/// was refused because another live worker still owns the session.
pub const EVICTED_REASON_HELD_BY_PEER: &str = "heldByPeer";

/// Build the `connection.evicted` notification (single-attach).
pub(crate) fn evicted_notification(session_id: &str, reason: &str) -> JsonRpcNotification {
    JsonRpcNotification::new(
        CONNECTION_EVICTED,
        to_params(&ConnectionEvictedNotification {
            session_id: session_id.to_owned(),
            reason: reason.to_owned(),
        }),
    )
}

/// Build the `connection.filesOnly` notification (#4081): the session's SSH
/// host refused the shell but SFTP works, so it stays up for files.
pub(crate) fn files_only_notification(session_id: &str) -> JsonRpcNotification {
    JsonRpcNotification::new(
        CONNECTION_FILES_ONLY,
        to_params(&ConnectionFilesOnlyNotification {
            session_id: session_id.to_owned(),
        }),
    )
}

/// Build the `connection.autoLoginFailure` notification (#8761) from a
/// daemon's [`MSG_AUTO_LOGIN_FAILURE`] payload. `None` for a malformed one.
/// The report carries no credentials.
pub(crate) fn auto_login_failure_notification(
    session_id: &str,
    payload: &[u8],
) -> Option<JsonRpcNotification> {
    let failure: AutoLoginFailure = serde_json::from_slice(payload).ok()?;
    Some(auto_login_failure_notification_of(session_id, failure))
}

/// Build the `connection.autoLoginFailure` notification (#8761) from the
/// backend's report itself — the in-process session path (#9622) and, via
/// [`auto_login_failure_notification`], the daemon path share it.
pub(crate) fn auto_login_failure_notification_of(
    session_id: &str,
    failure: AutoLoginFailure,
) -> JsonRpcNotification {
    JsonRpcNotification::new(
        CONNECTION_AUTO_LOGIN_FAILURE,
        to_params(&ConnectionAutoLoginFailureNotification {
            session_id: session_id.to_owned(),
            failure,
        }),
    )
}

/// Build the `connection.reconnect` notification (#5396) from a daemon's
/// [`MSG_RECONNECT`] payload (`{"seq", ...status}`). `None` for a malformed one.
pub(crate) fn reconnect_notification(
    session_id: &str,
    payload: &[u8],
) -> Option<JsonRpcNotification> {
    let mut value: serde_json::Value = serde_json::from_slice(payload).ok()?;
    value
        .as_object_mut()?
        .insert("session_id".to_owned(), session_id.into());
    let notification: ConnectionReconnectNotification = serde_json::from_value(value).ok()?;
    Some(JsonRpcNotification::new(
        CONNECTION_RECONNECT,
        to_params(&notification),
    ))
}

/// What the reader needs to act on an eviction: the shared writer slot
/// it clears (so no input is ever written to a session this worker no longer
/// owns) and the flag it raises (so [`DaemonClient::is_evicted`] reports it).
#[derive(Clone)]
struct EvictionSink {
    writer: DaemonWriterHandle,
    evicted: Arc<AtomicBool>,
}

/// A reusable client for communicating with a session daemon process.
///
/// Handles the transport connection lifecycle, background reader task,
/// and all frame-level I/O operations.
pub struct DaemonClient {
    session_id: String,
    /// Transport endpoint: socket path on unix, pipe name on windows.
    endpoint: String,
    /// Writer half of the transport connection.
    writer: Arc<Mutex<Option<BoxedWriter>>>,
    /// Background reader task (stoppable, handing its read half back so
    /// [`detach`](Self::detach) can await the daemon's release, #3410).
    reader_task: Option<ReaderTask>,
    /// Whether this session is alive (daemon running, not exited).
    alive: Arc<AtomicBool>,
    /// Whether the daemon evicted this worker's connection because another
    /// worker took the session over. The session itself is still alive
    /// (so [`alive`](Self::alive) stays `true`); a Reclaim ([`begin_reconnect`](Self::begin_reconnect))
    /// clears it by re-taking control.
    evicted: Arc<AtomicBool>,
    /// Notification channel to the transport loop.
    notification_tx: NotificationSender,
    /// Pending oneshot channel for a query_buffer response.
    pending_buffer_reply: Arc<Mutex<Option<BufferReplySender>>>,
    /// Hook the reader runs when this session's backend exits on its own,
    /// installed via [`set_exit_hook`](Self::set_exit_hook) (#2381).
    on_exit: ExitHookSlot,
    /// Process list / kill (#3210) and monitoring (#3871) requests to the
    /// daemon, and whether the daemon serves them.
    features: FeatureChannels,
}

/// Gives a session's buffer to a [`BufferQuery`].
type BufferReplySender = tokio::sync::oneshot::Sender<SessionBuffer>;

/// A session's buffered output.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SessionBuffer {
    pub data: Vec<u8>,
    /// Where `data` ends in what was sent of the session; `None` for a session
    /// without a buffer.
    pub end: Option<BufferEnd>,
}

/// Where a buffer ends in the output sent to the desktop (#5990).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BufferEnd {
    /// The replay the position counts from, `None` when the daemon had nothing
    /// to send again on this attach.
    pub replay_id: Option<u64>,
    /// Bytes sent since.
    pub position: u64,
}

/// The ids of the replays this process sends.
static REPLAY_IDS: LazyLock<ReplayIds> = LazyLock::new(ReplayIds::new);

/// Ids for replays, different in every worker (#6007): a desktop's output stream
/// goes on across a reconnect to another worker. They start at a random number
/// and not at a time, which two workers can share and which can go back.
struct ReplayIds(AtomicU64);

impl ReplayIds {
    /// Bits for the replays of one worker; the random rest keeps an id below
    /// 2^53, exact for every JSON reader.
    const COUNTER_BITS: u32 = 20;

    fn new() -> Self {
        let worker = uuid::Uuid::new_v4().as_fields().0;
        Self(AtomicU64::new(
            (u64::from(worker) << Self::COUNTER_BITS) + 1,
        ))
    }

    fn next(&self) -> u64 {
        self.0.fetch_add(1, Ordering::SeqCst)
    }
}

/// What was sent of a session's output on the current daemon connection
/// (#5990). Only the connection's reader writes it, in the order it sends.
#[derive(Debug, Clone, Default)]
pub(crate) struct SentOutput(Arc<std::sync::Mutex<Sent>>);

#[derive(Debug, Default)]
struct Sent {
    replay_id: Option<u64>,
    bytes: u64,
}

impl SentOutput {
    fn lock(&self) -> std::sync::MutexGuard<'_, Sent> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// A new connection sends from the start.
    fn reset(&self) {
        *self.lock() = Sent::default();
    }

    /// Live output of `len` bytes goes out.
    fn live(&self, len: usize) {
        self.lock().bytes += len as u64;
    }

    /// A replay of `len` bytes goes out; returns its id.
    fn replay(&self, len: usize) -> u64 {
        let id = REPLAY_IDS.next();
        *self.lock() = Sent {
            replay_id: Some(id),
            bytes: len as u64,
        };
        id
    }

    /// Where a buffer ends that the daemon sent after everything so far.
    fn end(&self) -> BufferEnd {
        let sent = self.lock();
        BufferEnd {
            replay_id: sent.replay_id,
            position: sent.bytes,
        }
    }
}

/// The request channels of the daemon's optional features, shared between a
/// [`DaemonClient`], its reader task and the handles it gives out.
#[derive(Debug, Clone, Default)]
pub(crate) struct FeatureChannels {
    /// Process list / kill (#3210).
    pub processes: Arc<ProcessChannel>,
    /// Session monitoring (#3871).
    pub monitoring: Arc<MonitoringChannel>,
    /// Session file browsing (#3242).
    pub files: Arc<FileChannel>,
    /// Whether the daemon honors [`MSG_OUTPUT_FLOW`] (#4416).
    pub output_flow: Arc<AtomicBool>,
    /// Whether the daemon takes output credit ([`MSG_OUTPUT_ACK`], #4439).
    pub output_credit: Arc<AtomicBool>,
    /// The session's output flow: the desktop's pause plus the byte budget of
    /// output queued on the transport (#4439). Outlives reconnects.
    pub output_budget: OutputBudget,
    /// What was sent of the session's output on this connection (#5990).
    pub sent: SentOutput,
    /// The algorithms the session's SSH transport negotiated, as the daemon
    /// reported them in [`MSG_SSH_ALGORITHMS`] (#5896).
    pub ssh_algorithms: Arc<std::sync::Mutex<Option<SshNegotiatedAlgorithms>>>,
    /// Serial line control of a serial session's port (#6761).
    pub serial_line: Arc<SerialLineChannel>,
}

impl FeatureChannels {
    /// Forget what the previous connection's daemon served and fail every
    /// request sent over it — none of them will be answered.
    fn reset(&self) {
        self.sent.reset();
        self.processes.set_supported(false);
        self.processes.fail_all();
        self.monitoring.set_supported(false);
        self.monitoring.fail_all();
        self.files.set_supported(false);
        self.files.set_ranges_supported(false);
        self.files.set_realpath_supported(false);
        self.files.set_truncate_supported(false);
        self.files.set_replace_supported(false);
        self.files.fail_all();
        self.serial_line.set_supported(false);
        self.serial_line.fail_all();
        self.output_flow.store(false, Ordering::SeqCst);
        self.output_credit.store(false, Ordering::SeqCst);
        // The daemon repeats them after Ready on every attach (#5896).
        self.set_ssh_algorithms(None);
        // The desktop's pause belonged to the previous connection; a newly
        // attached worker starts flowing (#4416). A budget pause stays until
        // the output already queued has been written (#4439).
        self.output_budget.resume();
    }

    /// Apply the daemon's [`MSG_CAPABILITIES`] flags: the first byte, and
    /// the second one (#5736) a daemon from before it does not send (`0`).
    fn apply_capabilities(&self, flags: u8, flags2: u8) {
        self.processes.set_supported(flags & CAP_PROCESSES != 0);
        self.monitoring.set_supported(flags & CAP_MONITORING != 0);
        self.files.set_supported(flags & CAP_FILES != 0);
        self.files
            .set_ranges_supported(flags & CAP_FILES != 0 && flags & CAP_FILE_RANGES != 0);
        self.files
            .set_realpath_supported(flags & CAP_FILES != 0 && flags & CAP_FILE_REALPATH != 0);
        self.files.set_truncate_supported(
            flags & CAP_FILES != 0
                && flags & CAP_FILE_RANGES != 0
                && flags2 & CAP2_FILE_TRUNCATE != 0,
        );
        self.files.set_replace_supported(
            flags & CAP_FILES != 0
                && flags & CAP_FILE_RANGES != 0
                && flags2 & CAP2_FILE_REPLACE != 0,
        );
        self.serial_line
            .set_supported(flags2 & CAP2_SERIAL_LINE != 0);
        self.output_flow
            .store(flags & CAP_OUTPUT_FLOW != 0, Ordering::SeqCst);
        self.output_credit
            .store(flags & CAP_OUTPUT_CREDIT != 0, Ordering::SeqCst);
    }

    /// Record the daemon's [`MSG_SSH_ALGORITHMS`] (#5896).
    fn set_ssh_algorithms(&self, algorithms: Option<SshNegotiatedAlgorithms>) {
        *self
            .ssh_algorithms
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = algorithms;
    }

    /// The connection ended: nothing sent over it will be answered.
    fn fail_all(&self) {
        self.processes.fail_all();
        self.monitoring.fail_all();
        self.files.fail_all();
        self.serial_line.fail_all();
    }
}

impl DaemonClient {
    /// Connect to an existing daemon endpoint and start the reader task.
    ///
    /// Used both for initial connection after spawning a daemon and for
    /// reconnection during session recovery. The transport retries briefly
    /// while the endpoint is not yet present (the daemon binds it during slow
    /// startup work), so no separate "wait for socket" step is needed.
    pub async fn connect(
        session_id: String,
        endpoint: String,
        notification_tx: NotificationSender,
    ) -> Result<Self, anyhow::Error> {
        Self::connect_inner(session_id, endpoint, notification_tx, false).await
    }

    /// Connect to an **already-running** daemon during session recovery, failing
    /// fast on a dead daemon whose socket file merely lingers.
    ///
    /// Like [`connect`](Self::connect) but uses the short recovery connect
    /// timeout ([`transport::connect_for_recovery`]) instead of the long
    /// spawn-path one. The spawn path races its 30s connect against the daemon
    /// process exiting; recovery has no such process to race, so retrying a
    /// dead-but-lingering socket for 30s would stall the fresh agent's startup —
    /// and therefore the desktop's `initialize` handshake — after a reconnect
    /// (#2476). This is the entry point [`recover_sessions`] must use.
    ///
    /// [`recover_sessions`]: crate::session::manager::SessionManager::recover_sessions
    pub async fn connect_for_recovery(
        session_id: String,
        endpoint: String,
        notification_tx: NotificationSender,
    ) -> Result<Self, anyhow::Error> {
        Self::connect_inner(session_id, endpoint, notification_tx, true).await
    }

    /// Probe who controls a still-running daemon **without keeping it**
    /// (#3369, tab-less recovery policy).
    ///
    /// Performs a recovery-intent connect (refused while a live writer — another
    /// desktop's worker — is attached) and, when it succeeds, detaches
    /// straight away so the session stays running unattached. The handshake's
    /// buffer replay goes to a throwaway channel, never to the desktop.
    ///
    /// - `Ok(ProbeOutcome::Free)`: nobody holds the session.
    /// - `Ok(ProbeOutcome::HeldByPeer)`: another live worker holds it.
    /// - `Err(_)`: the daemon is dead (e.g. its socket file merely lingers).
    pub async fn probe_holder(
        session_id: &str,
        endpoint: &str,
    ) -> Result<ProbeOutcome, anyhow::Error> {
        let (sink, _discard) = tokio::sync::mpsc::unbounded_channel();
        match Self::connect_for_recovery(session_id.to_string(), endpoint.to_string(), sink).await {
            Ok(mut client) => {
                client.detach().await;
                Ok(ProbeOutcome::Free)
            }
            Err(e) if e.downcast_ref::<OwnedByLivePeer>().is_some() => Ok(ProbeOutcome::HeldByPeer),
            Err(e) => Err(e),
        }
    }

    async fn connect_inner(
        session_id: String,
        endpoint: String,
        notification_tx: NotificationSender,
        for_recovery: bool,
    ) -> Result<Self, anyhow::Error> {
        let pending_buffer_reply: Arc<Mutex<Option<BufferReplySender>>> =
            Arc::new(Mutex::new(None));
        let on_exit: ExitHookSlot = Arc::new(OnceLock::new());
        let writer: DaemonWriterHandle = Arc::new(Mutex::new(None));
        let evicted = Arc::new(AtomicBool::new(false));
        let features = FeatureChannels::default();

        let (reader_task, alive) = connect_and_start_reader(
            &endpoint,
            &session_id,
            notification_tx.clone(),
            pending_buffer_reply.clone(),
            on_exit.clone(),
            ConnectMode {
                fast_fail: for_recovery,
                recovery_intent: for_recovery,
            },
            EvictionSink {
                writer: writer.clone(),
                evicted: evicted.clone(),
            },
            features.clone(),
        )
        .await?;
        spawn_output_flow_forwarder(writer.clone(), &features);

        Ok(Self {
            session_id,
            endpoint,
            writer,
            reader_task: Some(reader_task),
            alive,
            evicted,
            notification_tx,
            pending_buffer_reply,
            on_exit,
            features,
        })
    }

    /// Install the callback the reader runs when this session's backend exits on
    /// its own (an `MSG_EXITED` frame or EOF/read error on the transport).
    ///
    /// Set-once — a second call is ignored. Wired by the
    /// [`SessionManager`](crate::session::manager::SessionManager) so a natural
    /// last-session exit promptly triggers the deferred self-update auto-apply,
    /// matching the in-process output-forwarder path (#2381). Safe to call after
    /// [`connect`](Self::connect): the reader reads the slot only once the
    /// backend has actually exited, and the shared slot is also observed by a
    /// reader respawned on a re-attach ([`begin_reconnect`](Self::begin_reconnect)).
    pub fn set_exit_hook(&self, hook: ExitHook) {
        let _ = self.on_exit.set(hook);
    }

    /// Request the current ring buffer contents from the daemon without reconnecting.
    ///
    /// Sends `MSG_QUERY_BUFFER` and waits (up to 10 s) for `MSG_BUFFER_REPLAY`.
    ///
    /// The session manager runs a [`buffer_query`](Self::buffer_query) instead,
    /// outside its lock (#4286).
    #[cfg(test)]
    pub async fn query_buffer(&self) -> Result<SessionBuffer, anyhow::Error> {
        self.buffer_query().run().await
    }

    /// The parts of this client a buffer query needs, so the caller can run it
    /// after releasing whatever lock guards this client (#4286).
    pub fn buffer_query(&self) -> BufferQuery {
        BufferQuery {
            writer: self.writer.clone(),
            pending_buffer_reply: self.pending_buffer_reply.clone(),
        }
    }

    /// Clone the writer Arc so callers can write without holding a reference to
    /// this `DaemonClient`. Useful when the caller cannot hold a borrow of the
    /// client across an `.await` (e.g. while a sessions `Mutex` is locked).
    pub fn writer_handle(&self) -> DaemonWriterHandle {
        self.writer.clone()
    }

    /// Write `data` to the daemon through a previously cloned writer handle.
    pub async fn write_via_handle(
        handle: &DaemonWriterHandle,
        data: &[u8],
    ) -> Result<(), anyhow::Error> {
        let mut guard = handle.lock().await;
        let writer = guard
            .as_mut()
            .ok_or_else(|| anyhow::anyhow!("Not connected to daemon"))?;
        write_frame_timed(writer, MSG_INPUT, data).await?;
        Ok(())
    }

    /// Resize the PTY through a previously cloned writer handle.
    pub async fn resize_via_handle(
        handle: &DaemonWriterHandle,
        cols: u16,
        rows: u16,
    ) -> Result<(), anyhow::Error> {
        let mut guard = handle.lock().await;
        let writer = guard
            .as_mut()
            .ok_or_else(|| anyhow::anyhow!("Not connected to daemon"))?;
        let payload = protocol::encode_resize(cols, rows);
        write_frame_timed(writer, MSG_RESIZE, &payload).await?;
        Ok(())
    }

    /// Whether the connected daemon honors output flow control (#4416). A
    /// daemon from before it (daemons outlive agent upgrades) does not, and is
    /// then never sent a pause.
    pub fn output_flow_supported(&self) -> bool {
        self.features.output_flow.load(Ordering::SeqCst)
    }

    /// The session's output flow state: the desktop's pause and the byte
    /// budget of output queued on the transport (#4439).
    pub fn output_budget(&self) -> &OutputBudget {
        &self.features.output_budget
    }

    /// Pause (`true`) or resume (`false`) reading the session's output on the
    /// daemon (#4416). A no-op on a daemon that does not support it. The
    /// session manager sends through a cloned handle instead, outside its lock.
    #[cfg(test)]
    pub async fn set_output_paused(&self, paused: bool) -> Result<(), anyhow::Error> {
        self.output_budget().set_paused(paused);
        if !self.output_flow_supported() {
            return Ok(());
        }
        Self::output_flow_via_handle(&self.writer, self.output_budget()).await
    }

    /// Send the session's current paused state ([`MSG_OUTPUT_FLOW`]) through a
    /// previously cloned writer handle. The state is read while holding the
    /// writer, so concurrent senders always leave the daemon on the latest one.
    /// The caller checks [`output_flow_supported`](Self::output_flow_supported).
    pub async fn output_flow_via_handle(
        handle: &DaemonWriterHandle,
        budget: &OutputBudget,
    ) -> Result<(), anyhow::Error> {
        let mut guard = handle.lock().await;
        let writer = guard
            .as_mut()
            .ok_or_else(|| anyhow::anyhow!("Not connected to daemon"))?;
        let paused = budget.is_paused();
        write_frame_timed(writer, MSG_OUTPUT_FLOW, &[u8::from(paused)]).await?;
        Ok(())
    }

    /// Explicit **takeover** re-attach (Reclaim / Take over): reconnect
    /// with takeover intent, so the daemon evicts whichever worker (another
    /// desktop) currently holds the session. Only ever reached from a
    /// user-initiated Reclaim — never from a plain attach.
    #[cfg(test)]
    pub async fn take_over(&mut self) -> Result<(), anyhow::Error> {
        self.reconnect(true).await
    }

    /// Release this client's current connection (if any) and reconnect with the
    /// given intent.
    #[cfg(test)]
    async fn reconnect(&mut self, takeover: bool) -> Result<(), anyhow::Error> {
        let reconnected = self.begin_reconnect(takeover).run().await?;
        self.finish_reconnect(reconnected);
        Ok(())
    }

    /// Start a re-attach by reconnecting to the daemon socket, whose daemon I/O
    /// runs detached from `&mut self` (#4286).
    ///
    /// The daemon sends a BufferReplay on every new connection, so reconnecting
    /// gives us a fresh buffer replay. A plain re-attach (`takeover == false`,
    /// #3395) declares **recovery** intent: it never evicts another desktop
    /// (single-attach — taking over must always be an explicit user
    /// action). If another worker holds the session the daemon refuses it and
    /// the job returns an [`OwnedByLivePeer`] error; the client is then left
    /// disconnected and marked [evicted](Self::is_evicted) until an explicit
    /// takeover. `takeover == true` (explicit Reclaim / Take over only) evicts
    /// whichever worker holds the session.
    ///
    /// The returned job owns this client's reader task and shares its writer,
    /// so the caller can release the lock guarding the client, run the job, and
    /// re-take the lock only to [`finish_reconnect`](Self::finish_reconnect).
    /// Until then the client has no connection: writes through its
    /// [`writer_handle`](Self::writer_handle) fail as not connected. The caller
    /// must not start a second reconnect or detach of this client meanwhile.
    pub fn begin_reconnect(&mut self, takeover: bool) -> ReconnectJob {
        ReconnectJob {
            release: self.begin_detach(),
            takeover,
            endpoint: self.endpoint.clone(),
            session_id: self.session_id.clone(),
            notification_tx: self.notification_tx.clone(),
            pending_buffer_reply: self.pending_buffer_reply.clone(),
            on_exit: self.on_exit.clone(),
            writer: self.writer.clone(),
            evicted: self.evicted.clone(),
            features: self.features.clone(),
        }
    }

    /// Adopt the connection a [`ReconnectJob`] begun on this client made.
    pub fn finish_reconnect(&mut self, reconnected: Reconnected) {
        self.reader_task = Some(reconnected.reader_task);
        self.alive = reconnected.alive;
    }

    /// Detach from the daemon without killing it.
    ///
    /// Returns only once the daemon has **processed** the detach (#3410): when it
    /// handles `MSG_DETACH` it drops its writer to us (`agent_writer = None`) and
    /// closes the connection, so the EOF on our own read half is the daemon's
    /// acknowledgement that this worker no longer holds the session. Every daemon
    /// version behaves this way, so no protocol change is needed. Without this
    /// wait a probe or re-attach issued right after detach could reach the
    /// daemon's accept before it processed our detach (its event loop polls
    /// accept and agent commands concurrently) and be refused as "held by a live
    /// peer" — reliably so on the slower Windows named-pipe transport.
    ///
    /// Order matters (#2437). That detach-induced EOF must never reach the reader
    /// task: it would run the exit path and clear `alive` although the session is
    /// still very much alive on the daemon, and `settle_exited` would then flip
    /// the session to a *terminal* `Exited`. So the reader task is stopped — and
    /// its read half taken back — **before** `MSG_DETACH` is sent; the EOF is then
    /// consumed here, never by the reader. A genuine `MSG_EXITED` that arrived
    /// earlier was already handled on its own, so this ordering does not weaken
    /// natural-exit detection.
    ///
    /// The wait is bounded by [`DETACH_RELEASE_TIMEOUT`] so a wedged daemon can
    /// never hang a detach; the plain re-attach keeps its short refusal retry as
    /// a fallback for that case.
    pub async fn detach(&mut self) {
        self.begin_detach().run().await;
    }

    /// Start a [`detach`](Self::detach) whose daemon I/O runs detached from
    /// `&mut self`, so the caller can release the lock guarding this client
    /// first (#4286). Takes the reader task, so the client stops observing the
    /// transport at once.
    pub fn begin_detach(&mut self) -> DetachJob {
        DetachJob {
            session_id: self.session_id.clone(),
            reader_task: self.reader_task.take(),
            writer: self.writer.clone(),
            features: self.features.clone(),
        }
    }

    /// Send kill frame and disconnect.
    pub async fn close(&mut self) {
        // Dead before the kill goes out (#7300): the daemon closing its end
        // in answer is then a deliberate close, not a lost daemon.
        self.alive.store(false, Ordering::SeqCst);
        // Send Kill frame if connected
        {
            let mut guard = self.writer.lock().await;
            if let Some(ref mut writer) = *guard {
                let _ = write_frame_timed(writer, MSG_KILL, &[]).await;
            }
        }
        self.disconnect().await;
        info!("Closed session {}", self.session_id);
    }

    /// Whether the daemon is still alive.
    /// Whether another worker took this session over: the daemon sent
    /// [`MSG_EVICTED`] and dropped this connection. The session is still alive on
    /// the daemon; a takeover re-attach
    /// ([`begin_reconnect`](Self::begin_reconnect)) takes control back.
    pub fn is_evicted(&self) -> bool {
        self.evicted.load(Ordering::SeqCst)
    }

    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }

    /// The session backend's process manager, reached through the daemon
    /// (#3210) — `None` when this worker does not currently hold the session
    /// (evicted, or the daemon is gone) or when the daemon does not serve
    /// process requests (its backend has no process manager, or it was started
    /// by an agent that predates them).
    pub fn process_manager(
        &self,
    ) -> Option<Arc<dyn termihub_core::monitoring::ProcessManager + Send + Sync>> {
        if self.is_evicted() || !self.is_alive() || !self.features.processes.supported() {
            return None;
        }
        Some(Arc::new(DaemonProcessManager::new(
            self.writer.clone(),
            self.features.processes.clone(),
        )))
    }

    /// The session backend's monitoring provider, run inside the daemon
    /// (#3871) — `None` when this worker does not currently hold the session
    /// (evicted, or the daemon is gone) or when the daemon does not serve
    /// monitoring (its backend has no provider, or it was started by an agent
    /// that predates it).
    pub fn monitoring_provider(
        &self,
    ) -> Option<Arc<dyn termihub_core::monitoring::MonitoringProvider + Send + Sync>> {
        if self.is_evicted() || !self.is_alive() || !self.features.monitoring.supported() {
            return None;
        }
        Some(Arc::new(DaemonMonitoringProvider::new(
            self.writer.clone(),
            self.features.monitoring.clone(),
        )))
    }

    /// The session backend's file browser, run inside the daemon (#3242) —
    /// `None` when this worker does not currently hold the session (evicted,
    /// or the daemon is gone) or when the daemon does not serve file requests
    /// (its backend has no file browser, or it was started by an agent that
    /// predates them).
    pub fn file_browser(&self) -> Option<Arc<dyn termihub_core::files::FileBrowser + Send + Sync>> {
        if self.is_evicted() || !self.is_alive() || !self.features.files.supported() {
            return None;
        }
        Some(Arc::new(DaemonFileBrowser::new(
            self.writer.clone(),
            self.features.files.clone(),
        )))
    }

    /// Line control of the session's serial port, run inside the daemon
    /// (#6761) — `None` when this worker does not currently hold the session
    /// (evicted, or the daemon is gone) or when the daemon does not serve it
    /// (not a serial session, or started by an agent that predates it).
    pub fn serial_line(&self) -> Option<Arc<dyn termihub_core::connection::SerialLine>> {
        if self.is_evicted() || !self.is_alive() || !self.features.serial_line.supported() {
            return None;
        }
        Some(Arc::new(DaemonSerialLine::new(
            self.writer.clone(),
            self.features.serial_line.clone(),
        )))
    }

    /// The algorithms the session's SSH transport negotiated (#5896), as the
    /// daemon reported them on this attach — `None` for a non-SSH session or
    /// a daemon started by an agent that predates the report.
    pub fn ssh_algorithms(&self) -> Option<SshNegotiatedAlgorithms> {
        self.features
            .ssh_algorithms
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// Get the transport endpoint (socket path on unix, pipe name on windows).
    pub fn endpoint(&self) -> &str {
        &self.endpoint
    }

    /// Disconnect the current socket connection and abort the reader task.
    async fn disconnect(&mut self) {
        // Drop the writer half (closes our end of the socket)
        *self.writer.lock().await = None;
        // Abort the reader task
        if let Some(task) = self.reader_task.take() {
            task.abort();
        }
    }
}

/// A buffer query taken from a [`DaemonClient`] (see
/// [`DaemonClient::buffer_query`]), runnable without borrowing the client.
pub struct BufferQuery {
    writer: DaemonWriterHandle,
    pending_buffer_reply: Arc<Mutex<Option<BufferReplySender>>>,
}

/// Longest [`BufferQuery::run`] waits for the daemon's `MSG_BUFFER_REPLAY`.
const BUFFER_REPLY_TIMEOUT: Duration = Duration::from_secs(10);

impl BufferQuery {
    /// Send `MSG_QUERY_BUFFER` and wait for the replay. Bounded: the write by
    /// [`WRITE_TIMEOUT`], the reply by [`BUFFER_REPLY_TIMEOUT`].
    ///
    /// The client has a single reply slot, so queries of one session must not
    /// overlap; the session manager runs them one at a time per session.
    pub async fn run(self) -> Result<SessionBuffer, anyhow::Error> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        {
            *self.pending_buffer_reply.lock().await = Some(tx);
        }

        {
            let mut guard = self.writer.lock().await;
            let writer = guard
                .as_mut()
                .ok_or_else(|| anyhow::anyhow!("Not connected to daemon"))?;
            write_frame_timed(writer, MSG_QUERY_BUFFER, &[]).await?;
        }

        tokio::time::timeout(BUFFER_REPLY_TIMEOUT, rx)
            .await
            .map_err(|_| anyhow::anyhow!("Timeout waiting for buffer reply from daemon"))?
            .map_err(|_| anyhow::anyhow!("Buffer reply channel closed unexpectedly"))
    }
}

/// The daemon I/O of a [`DaemonClient::detach`], taken from the client by
/// [`DaemonClient::begin_detach`] (#4286).
pub struct DetachJob {
    session_id: String,
    reader_task: Option<ReaderTask>,
    writer: DaemonWriterHandle,
    features: FeatureChannels,
}

impl DetachJob {
    /// Stop the reader, send `MSG_DETACH`, drop the writer and wait for the
    /// daemon's release. Bounded by [`READER_STOP_TIMEOUT`], [`WRITE_TIMEOUT`]
    /// and [`DETACH_RELEASE_TIMEOUT`]. See [`DaemonClient::detach`].
    pub async fn run(self) {
        // Stop observing the transport first, so the detach-induced EOF below is
        // never mistaken for the shell exiting.
        let reader = match self.reader_task {
            Some(task) => task.stop().await,
            None => None,
        };
        // Ask the daemon to keep the session but drop this connection, then drop
        // our writer half.
        let sent = {
            let mut writer_guard = self.writer.lock().await;
            let sent = match writer_guard.as_mut() {
                Some(writer) => write_frame_timed(writer, MSG_DETACH, &[]).await.is_ok(),
                None => false,
            };
            *writer_guard = None;
            sent
        };
        // Nothing sent over this connection will be answered any more, and a
        // monitoring stream must not outlive the hold on the session (#3871).
        self.features.fail_all();
        // Wait for the daemon to release us (its EOF on our read half).
        if let (true, Some(reader)) = (sent, reader) {
            if !await_daemon_release(reader).await {
                warn!(
                    "Session {} daemon did not acknowledge detach within {:?}",
                    self.session_id, DETACH_RELEASE_TIMEOUT
                );
            }
        }
        debug!("Detached from session {}", self.session_id);
    }
}

/// The daemon I/O of a re-attach, taken from the client by
/// [`DaemonClient::begin_reconnect`] (#4286): release the current connection,
/// then connect again with the job's intent.
pub struct ReconnectJob {
    release: DetachJob,
    takeover: bool,
    endpoint: String,
    session_id: String,
    notification_tx: NotificationSender,
    pending_buffer_reply: Arc<Mutex<Option<BufferReplySender>>>,
    on_exit: ExitHookSlot,
    writer: DaemonWriterHandle,
    evicted: Arc<AtomicBool>,
    features: FeatureChannels,
}

/// A connection a [`ReconnectJob`] made, to hand back to its client with
/// [`DaemonClient::finish_reconnect`] — or to [`abandon`](Self::abandon) when
/// the client went away meanwhile.
pub struct Reconnected {
    reader_task: ReaderTask,
    alive: Arc<AtomicBool>,
    session_id: String,
    writer: DaemonWriterHandle,
    features: FeatureChannels,
}

impl ReconnectJob {
    /// Run the re-attach. Bounded: the release by [`DetachJob::run`]'s bounds,
    /// each connect attempt by the transport connect timeout plus
    /// [`READY_TIMEOUT`], at most [`PLAIN_REATTACH_RETRIES`] attempts.
    pub async fn run(self) -> Result<Reconnected, anyhow::Error> {
        // Release the current connection cleanly first: stopping the reader and
        // sending `MSG_DETACH` makes the daemon drop us as its writer, so a
        // recovery-intent reconnect is not refused on account of our own stale
        // connection.
        self.release.run().await;

        let takeover = self.takeover;
        if takeover {
            // A takeover re-takes control from any other worker, so this
            // connection is no longer evicted.
            self.evicted.store(false, Ordering::SeqCst);
        }
        // Not the start-up recovery path — the daemon is a live session being
        // re-attached, so keep the long connect timeout. The release above
        // already waited for the daemon to release our own connection (#3410),
        // so a refusal here means another connection holds it. A plain
        // re-attach still retries such a refusal briefly: another worker's
        // ownership probe ([`DaemonClient::probe_holder`]) may hold it for a
        // moment, and a wedged daemon may not have acknowledged our detach in
        // time.
        let mut attempt = 0;
        let (reader_task, alive) = loop {
            attempt += 1;
            let connected = connect_and_start_reader(
                &self.endpoint,
                &self.session_id,
                self.notification_tx.clone(),
                self.pending_buffer_reply.clone(),
                self.on_exit.clone(),
                ConnectMode {
                    fast_fail: false,
                    recovery_intent: !takeover,
                },
                EvictionSink {
                    writer: self.writer.clone(),
                    evicted: self.evicted.clone(),
                },
                self.features.clone(),
            )
            .await;
            match connected {
                Ok(ok) => break ok,
                Err(e) if e.downcast_ref::<OwnedByLivePeer>().is_some() => {
                    if attempt < PLAIN_REATTACH_RETRIES {
                        tokio::time::sleep(PLAIN_REATTACH_RETRY_DELAY).await;
                        continue;
                    }
                    // Another desktop holds the session: report it as held
                    // elsewhere until the user explicitly takes it over.
                    self.evicted.store(true, Ordering::SeqCst);
                    return Err(e);
                }
                Err(e) => return Err(e),
            }
        };

        self.evicted.store(false, Ordering::SeqCst);
        if takeover {
            info!("Took over session {} (explicit takeover)", self.session_id);
        } else {
            info!("Reattached to session {}", self.session_id);
        }
        Ok(Reconnected {
            reader_task,
            alive,
            session_id: self.session_id,
            writer: self.writer,
            features: self.features,
        })
    }
}

impl Reconnected {
    /// Release the connection again without handing it to a client: detach
    /// from the daemon so the session keeps running, held by nobody. Used when
    /// the session was closed or replaced while the re-attach ran (#4286).
    pub async fn abandon(self) {
        DetachJob {
            session_id: self.session_id,
            reader_task: Some(self.reader_task),
            writer: self.writer,
            features: self.features,
        }
        .run()
        .await;
    }
}

// ── ProcessHandle trait implementation ──────────────────────────────
//
// The core `ProcessHandle` trait is synchronous. These methods are intended
// to be called from `spawn_blocking` contexts where `Handle::block_on()`
// is safe (we are on a blocking thread, not inside an async task).

/// Fetch the current Tokio runtime handle for a synchronous [`ProcessHandle`]
/// call, degrading to a recoverable error instead of panicking when there is no
/// runtime.
///
/// The synchronous `ProcessHandle` methods normally run on a `spawn_blocking`
/// thread, where a runtime handle is in scope and `Handle::current()` is fine.
/// But `Handle::current()` *panics* if a method is ever invoked with no runtime
/// at all; `try_current` lets us surface that as an `Err` on the write paths
/// rather than unwinding across the FFI/trait boundary.
fn current_runtime_handle(
    op: &str,
) -> Result<tokio::runtime::Handle, termihub_core::errors::SessionError> {
    tokio::runtime::Handle::try_current().map_err(|_| {
        warn!("DaemonClient::{op} called outside a Tokio runtime; cannot reach daemon");
        termihub_core::errors::SessionError::Io(std::io::Error::other(format!(
            "no Tokio runtime available for daemon {op}"
        )))
    })
}

impl termihub_core::session::traits::ProcessHandle for DaemonClient {
    fn write_input(&self, data: &[u8]) -> Result<(), termihub_core::errors::SessionError> {
        let handle = current_runtime_handle("write_input")?;
        handle
            .block_on(async {
                let mut guard = self.writer.lock().await;
                let writer = guard.as_mut().ok_or_else(|| {
                    std::io::Error::new(std::io::ErrorKind::NotConnected, "not connected to daemon")
                })?;
                write_frame_timed(writer, MSG_INPUT, data).await
            })
            .map_err(|e| {
                termihub_core::errors::SessionError::Io(std::io::Error::new(
                    std::io::ErrorKind::BrokenPipe,
                    e.to_string(),
                ))
            })
    }

    fn resize(&self, cols: u16, rows: u16) -> Result<(), termihub_core::errors::SessionError> {
        let handle = current_runtime_handle("resize")?;
        handle
            .block_on(async {
                let mut guard = self.writer.lock().await;
                let writer = guard.as_mut().ok_or_else(|| {
                    std::io::Error::new(std::io::ErrorKind::NotConnected, "not connected to daemon")
                })?;
                let payload = protocol::encode_resize(cols, rows);
                write_frame_timed(writer, MSG_RESIZE, &payload).await
            })
            .map_err(|e| {
                termihub_core::errors::SessionError::Io(std::io::Error::new(
                    std::io::ErrorKind::BrokenPipe,
                    e.to_string(),
                ))
            })
    }

    fn close(&self) -> Result<(), termihub_core::errors::SessionError> {
        // close is best-effort cleanup: without a runtime we cannot send the
        // kill frame, but we can still mark the session dead. Degrade to a
        // logged no-op instead of panicking.
        // Dead before the connection drops (#7300): the reader then sees a
        // deliberate close, not a lost daemon, and reports no exit for it.
        self.alive.store(false, Ordering::SeqCst);
        match tokio::runtime::Handle::try_current() {
            Ok(handle) => handle.block_on(async {
                let mut guard = self.writer.lock().await;
                if let Some(ref mut writer) = *guard {
                    let _ = write_frame_timed(writer, MSG_KILL, &[]).await;
                }
                // Drop the writer half — the reader task will exit on EOF.
                *guard = None;
            }),
            Err(_) => warn!(
                "DaemonClient::close called outside a Tokio runtime; \
                 skipping kill frame, marking session {} dead",
                self.session_id
            ),
        }
        self.alive.store(false, Ordering::SeqCst);
        Ok(())
    }

    fn is_alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }
}

/// Connect to the daemon endpoint, wait for the Ready frame, and start the reader task.
///
/// Stores the writer half into `eviction.writer` (before the reader starts, so an
/// eviction can never race ahead of it) and returns the reader task handle and
/// the alive flag.
/// How often a plain re-attach ([`DaemonClient::begin_reconnect`]) retries a recovery connect that was
/// refused as "held by a live peer" before reporting the session as held by
/// another desktop (#3395). A refusal can be transient: another worker's
/// ownership probe may hold the daemon for a few milliseconds. (This client's own
/// `MSG_DETACH` is awaited by [`DaemonClient::detach`] since #3410, so it no longer
/// causes one unless the daemon is too wedged to acknowledge it in time.)
const PLAIN_REATTACH_RETRIES: u32 = 3;

/// Delay between the [`PLAIN_REATTACH_RETRIES`] attempts.
const PLAIN_REATTACH_RETRY_DELAY: Duration = Duration::from_millis(150);

/// Upper bound on [`DaemonClient::detach`] waiting for the daemon to release the
/// connection after `MSG_DETACH` (#3410). A responsive daemon closes it within
/// milliseconds; the bound only keeps a wedged daemon from hanging a detach.
const DETACH_RELEASE_TIMEOUT: Duration = Duration::from_secs(5);

/// Upper bound on a reader task honouring its stop signal. The task stops at its
/// next poll, so this only guards against a task wedged inside an exit hook.
const READER_STOP_TIMEOUT: Duration = Duration::from_secs(2);

/// A running daemon reader task, stoppable so the read half can be taken back
/// (#3410): [`DaemonClient::detach`] needs it to observe the daemon releasing the
/// connection without letting the reader mistake that EOF for an exit (#2437).
struct ReaderTask {
    handle: tokio::task::JoinHandle<Option<BoxedReader>>,
    stop: tokio::sync::oneshot::Sender<()>,
}

impl ReaderTask {
    /// Stop the task and take its read half back. `None` when the loop had
    /// already ended on its own (exit, eviction, transport error) — its read half
    /// is gone with it — or the task did not honour the stop in time.
    async fn stop(mut self) -> Option<BoxedReader> {
        let _ = self.stop.send(());
        match tokio::time::timeout(READER_STOP_TIMEOUT, &mut self.handle).await {
            Ok(Ok(reader)) => reader,
            Ok(Err(_)) => None,
            Err(_) => {
                self.handle.abort();
                None
            }
        }
    }

    /// Abort the task outright, dropping its read half.
    fn abort(self) {
        self.handle.abort();
    }
}

/// Drain `reader` until the daemon closes the connection (EOF or a transport
/// error), bounded by [`DETACH_RELEASE_TIMEOUT`]. Frames still in flight (output
/// produced before the daemon processed the detach) are discarded, exactly as the
/// stopped reader would have dropped them; the daemon's ring buffer still holds
/// them for the next attach's replay. Returns whether the release was observed.
async fn await_daemon_release(mut reader: BoxedReader) -> bool {
    let drain = async move {
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(_) => {}
            }
        }
    };
    tokio::time::timeout(DETACH_RELEASE_TIMEOUT, drain)
        .await
        .is_ok()
}

/// How [`connect_and_start_reader`] connects to a daemon.
#[derive(Debug, Clone, Copy)]
struct ConnectMode {
    /// Use the short recovery connect timeout, fast-failing a dead-but-lingering
    /// socket (#2476), instead of the long spawn-path one.
    fast_fail: bool,
    /// Declare [`INTENT_RECOVERY`] (refused while another live worker holds the
    /// session) rather than [`INTENT_TAKEOVER`] (evicts the holder).
    recovery_intent: bool,
}

#[allow(clippy::too_many_arguments)]
async fn connect_and_start_reader(
    endpoint: &str,
    session_id: &str,
    notification_tx: NotificationSender,
    pending_buffer_reply: Arc<Mutex<Option<BufferReplySender>>>,
    on_exit: ExitHookSlot,
    mode: ConnectMode,
    eviction: EvictionSink,
    features: FeatureChannels,
) -> Result<(ReaderTask, Arc<AtomicBool>), anyhow::Error> {
    // A new connection re-learns what the daemon serves; requests sent over the
    // previous connection will never be answered (#3210, #3871).
    features.reset();

    // Recovery targets an already-bound daemon and must fast-fail a dead-but-
    // lingering socket rather than pay the long spawn-path connect timeout (#2476).
    let (mut reader, mut writer) = if mode.fast_fail {
        transport::connect_for_recovery(endpoint).await?
    } else {
        transport::connect(endpoint).await?
    };

    // Declare our attach intent as the very first frame. A recovery
    // connect asks the daemon to refuse (rather than evict) a live writer that
    // another attached desktop's worker still holds; every other path takes over
    // as before. A pre-AGT-015 daemon ignores this frame, so recovery of a
    // session hosted by an older daemon still works (the guard just does not
    // apply there).
    let intent = if mode.recovery_intent {
        INTENT_RECOVERY
    } else {
        INTENT_TAKEOVER
    };
    send_attach_preamble(&mut reader, &mut writer, intent).await?;
    // The daemon's optional-feature flags; stays 0 for a pre-#3210 daemon.
    let mut daemon_flags = 0u8;

    let alive = Arc::new(AtomicBool::new(true));

    // Wait for BufferReplay + Ready, sending replay as notification
    let deadline = tokio::time::Instant::now() + READY_TIMEOUT;

    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            return Err(anyhow::anyhow!(
                "Daemon did not send Ready within {:?}",
                READY_TIMEOUT
            ));
        }

        match tokio::time::timeout(remaining, protocol::read_frame_async(&mut reader)).await {
            Ok(Ok(Some(frame))) => match frame.msg_type {
                MSG_BUFFER_REPLAY => {
                    // Send as connection.output if non-empty
                    if !frame.payload.is_empty() {
                        send_replay_notification(
                            &notification_tx,
                            session_id,
                            &frame.payload,
                            features.sent.replay(frame.payload.len()),
                            Some(&features.output_budget),
                        );
                    }
                }
                MSG_READY => {
                    break;
                }
                // #3210 / #3871: the daemon's optional features, sent just
                // before Ready.
                MSG_CAPABILITIES => {
                    daemon_flags = frame.payload.first().copied().unwrap_or(0);
                    let daemon_flags2 = frame.payload.get(1).copied().unwrap_or(0);
                    features.apply_capabilities(daemon_flags, daemon_flags2);
                }
                MSG_EXITED => {
                    let code = protocol::decode_exit_code(&frame.payload).unwrap_or(-1);
                    return Err(anyhow::anyhow!("Shell already exited with code {code}"));
                }
                // The daemon refused a recovery connect because a live
                // writer (another attached desktop) still owns the session. Surface
                // it as a typed error so recovery skips the session without tearing
                // it down; any other daemon error keeps the historical handling.
                MSG_ERROR if frame.payload == ERR_OWNED_BY_LIVE_PEER => {
                    return Err(OwnedByLivePeer.into());
                }
                _ => {
                    debug!(
                        "Unexpected frame during handshake: 0x{:02x}",
                        frame.msg_type
                    );
                }
            },
            Ok(Ok(None)) => {
                return Err(anyhow::anyhow!("Daemon closed connection during handshake"));
            }
            Ok(Err(e)) => {
                return Err(anyhow::anyhow!("Frame read error during handshake: {e}"));
            }
            Err(_) => {
                return Err(anyhow::anyhow!(
                    "Daemon did not send Ready within {:?}",
                    READY_TIMEOUT
                ));
            }
        }
    }

    // Publish the writer before the reader starts so an eviction observed by the
    // reader always clears *this* connection's writer.
    {
        let mut slot = eviction.writer.lock().await;
        // Output queued over the previous connection may still hold the budget
        // (#4439): a new connection starts flowing on the daemon, so re-apply
        // the pause before the reader takes more output.
        if daemon_flags & CAP_OUTPUT_FLOW != 0 && features.output_budget.is_paused() {
            write_frame_timed(&mut writer, MSG_OUTPUT_FLOW, &[1]).await?;
        }
        *slot = Some(writer);
    }

    // #3140: arm heartbeat reaping only if the daemon answers probes.
    let heartbeat = heartbeat::negotiated(daemon_flags);

    // Start the background reader task
    let alive_clone = alive.clone();
    let session_id_owned = session_id.to_string();
    let tx = notification_tx.clone();

    // Stoppable (#3410): `detach` stops the loop and takes the read half back
    // to await the daemon's release. A dropped sender (the client was dropped
    // without detaching) is not a stop request — keep reading, as before.
    let (stop, stop_rx) = tokio::sync::oneshot::channel::<()>();
    let handle = tokio::spawn(async move {
        let mut reader = reader;
        let stop_requested = async move {
            if stop_rx.await.is_err() {
                std::future::pending::<()>().await;
            }
        };
        let stopped = tokio::select! {
            biased;
            () = stop_requested => true,
            () = reader_loop_inner(
                &mut reader,
                &session_id_owned,
                &tx,
                &alive_clone,
                pending_buffer_reply,
                on_exit,
                Some(&eviction),
                Some(&features),
                HeartbeatLink {
                    writer: Some(&eviction.writer),
                    negotiated: heartbeat,
                },
            ) => false,
        };
        stopped.then_some(reader)
    });

    Ok((ReaderTask { handle, stop }, alive))
}

/// Longest [`send_attach_preamble`] looks for the daemon's answer after its
/// preamble write failed. A daemon that refused and hung up left its answer
/// buffered, so it reads at once; this only bounds a peer that is still open.
const ANSWER_AFTER_FAILED_PREAMBLE_TIMEOUT: Duration = Duration::from_secs(2);

/// Send the attach preamble — the attach intent followed by our
/// capabilities (#3140) — as **one** write.
///
/// A daemon that refuses a recovery connect answers as soon as it has read the
/// intent, then waits only a bounded while (`REFUSAL_LINGER` in
/// [`crate::daemon::process`], #3890) for us to hang up. Written as separate frames, a worker stalled
/// between them under load could send its capabilities after the daemon had
/// already closed, and fail with a broken pipe instead of seeing the refusal
/// (#3917). One write leaves nothing to send after the daemon has read the
/// intent.
///
/// Should the write still fail — the daemon hung up before we wrote anything —
/// whatever the daemon sent before hanging up is the answer: a refusal it
/// already wrote surfaces as [`OwnedByLivePeer`], anything else as the write
/// error.
async fn send_attach_preamble(
    reader: &mut BoxedReader,
    writer: &mut BoxedWriter,
    intent: u8,
) -> Result<(), anyhow::Error> {
    use tokio::io::AsyncWriteExt;

    // A pre-AGT-015 daemon ignores the intent frame; a pre-#3140 daemon ignores
    // the capabilities frame (its attach-intent read consumed the one before).
    let mut preamble = protocol::encode_frame(MSG_ATTACH_INTENT, &[intent]);
    preamble.extend(protocol::encode_frame(
        MSG_AGENT_CAPABILITIES,
        &[CAP_HEARTBEAT | CAP_OUTPUT_CREDIT],
    ));
    let written = async {
        writer.write_all(&preamble).await?;
        writer.flush().await
    }
    .await;
    match written {
        Ok(()) => Ok(()),
        Err(e) if daemon_refused_before_hangup(reader).await => {
            debug!("Preamble write failed ({e}) after the daemon refused the connect");
            Err(OwnedByLivePeer.into())
        }
        Err(e) => Err(e.into()),
    }
}

/// Whether the daemon wrote an refusal before the connection failed,
/// read from what is still buffered on `reader` (#3917).
async fn daemon_refused_before_hangup(reader: &mut BoxedReader) -> bool {
    let scan = async {
        while let Ok(Some(frame)) = protocol::read_frame_async(reader).await {
            if frame.msg_type == MSG_ERROR && frame.payload == ERR_OWNED_BY_LIVE_PEER {
                return true;
            }
        }
        false
    };
    tokio::time::timeout(ANSWER_AFTER_FAILED_PREAMBLE_TIMEOUT, scan)
        .await
        .unwrap_or(false)
}

/// Background task that reads frames from the daemon and sends notifications.
///
/// Test entry point without an eviction sink; production uses
/// [`reader_loop_inner`] with one.
#[cfg(test)]
async fn reader_loop(
    mut reader: BoxedReader,
    session_id: &str,
    notification_tx: &NotificationSender,
    alive: &AtomicBool,
    pending_buffer_reply: Arc<Mutex<Option<BufferReplySender>>>,
    on_exit: ExitHookSlot,
) {
    reader_loop_inner(
        &mut reader,
        session_id,
        notification_tx,
        alive,
        pending_buffer_reply,
        on_exit,
        None,
        None,
        HeartbeatLink::default(),
    )
    .await;
}

/// Test entry point with a writer for heartbeat pings/pongs (#3140);
/// `negotiated` is whether the daemon advertised [`CAP_HEARTBEAT`].
#[cfg(test)]
async fn reader_loop_with_heartbeat(
    reader: BoxedReader,
    writer: DaemonWriterHandle,
    negotiated: bool,
    notification_tx: &NotificationSender,
    alive: &AtomicBool,
    on_exit: ExitHookSlot,
) {
    let mut reader = reader;
    reader_loop_inner(
        &mut reader,
        "sess",
        notification_tx,
        alive,
        Arc::new(Mutex::new(None)),
        on_exit,
        None,
        None,
        HeartbeatLink {
            writer: Some(&writer),
            negotiated,
        },
    )
    .await;
}

/// How the reader takes part in the session heartbeat (#3140).
#[derive(Clone, Copy, Default)]
struct HeartbeatLink<'a> {
    /// The connection's writer, for pings and pongs. `None` only in tests that
    /// exercise the reader alone; probes are then not answered.
    writer: Option<&'a DaemonWriterHandle>,
    /// Whether the daemon advertised [`CAP_HEARTBEAT`]: only then is a silent
    /// daemon pinged and, if it stays silent, failed.
    negotiated: bool,
}

impl HeartbeatLink<'_> {
    /// Send an empty heartbeat frame on its own task, so the reader never
    /// blocks on the writer lock (which an input write may be holding).
    fn send(&self, msg_type: u8) {
        let Some(writer) = self.writer.cloned() else {
            return;
        };
        tokio::spawn(async move {
            if let Some(w) = writer.lock().await.as_mut() {
                if let Err(e) = write_frame_timed(w, msg_type, &[]).await {
                    debug!("Heartbeat frame 0x{msg_type:02x} not sent: {e:#}");
                }
            }
        });
    }
}

/// The reader loop proper. `eviction` receives an [`MSG_EVICTED`] frame;
/// `features` receives [`MSG_PROCESS_RESPONSE`] replies (#3210) and
/// [`MSG_MONITORING_EVENT`]s (#3871), and is failed when the loop ends, so no
/// request waits on — and no monitoring stream outlives — a connection that is
/// gone.
#[allow(clippy::too_many_arguments)]
async fn reader_loop_inner(
    reader: &mut BoxedReader,
    session_id: &str,
    notification_tx: &NotificationSender,
    alive: &AtomicBool,
    pending_buffer_reply: Arc<Mutex<Option<BufferReplySender>>>,
    on_exit: ExitHookSlot,
    eviction: Option<&EvictionSink>,
    features: Option<&FeatureChannels>,
    heartbeat: HeartbeatLink<'_>,
) {
    read_frames(
        reader,
        session_id,
        notification_tx,
        alive,
        pending_buffer_reply,
        on_exit,
        eviction,
        features,
        heartbeat,
    )
    .await;
    if let Some(features) = features {
        features.fail_all();
    }
}

/// The frame loop of [`reader_loop_inner`]; returns when the connection ends.
#[allow(clippy::too_many_arguments)]
async fn read_frames(
    reader: &mut BoxedReader,
    session_id: &str,
    notification_tx: &NotificationSender,
    alive: &AtomicBool,
    pending_buffer_reply: Arc<Mutex<Option<BufferReplySender>>>,
    on_exit: ExitHookSlot,
    eviction: Option<&EvictionSink>,
    features: Option<&FeatureChannels>,
    heartbeat: HeartbeatLink<'_>,
) {
    let mut watchdog = heartbeat.negotiated.then(Heartbeat::new);
    loop {
        // Steady-state reads use the mid-frame timeout (#3015): a peer that
        // begins a frame and then wedges must fail the session (so reconnect /
        // redrive takes over) instead of parking this reader task forever. The
        // wait for a frame's first byte has no timeout of its own; instead, when
        // the daemon answers heartbeats, a silent daemon is pinged and failed
        // only if it stays silent through every probe (#3140) — an idle-but-
        // alive session answers and is never torn down.
        let next = heartbeat::read_frame_with_heartbeat(reader, watchdog.as_mut(), || {
            heartbeat.send(MSG_PING);
        })
        .await;
        match next {
            Ok(Some(frame)) => match frame.msg_type {
                MSG_OUTPUT => {
                    if let Some(features) = features {
                        features.sent.live(frame.payload.len());
                    }
                    send_output_notification(
                        notification_tx,
                        session_id,
                        &frame.payload,
                        features.map(|f| &f.output_budget),
                    );
                }
                MSG_BUFFER_REPLAY => {
                    // If there is a pending query_buffer call, deliver to it.
                    // Otherwise, forward as output (e.g. initial connect replay).
                    let pending = {
                        let mut guard = pending_buffer_reply.lock().await;
                        guard.take()
                    };
                    if let Some(sender) = pending {
                        // The daemon answered after everything read so far.
                        let _ = sender.send(SessionBuffer {
                            data: frame.payload,
                            end: features.map(|f| f.sent.end()),
                        });
                    } else if !frame.payload.is_empty() {
                        let sent = features.map(|f| f.sent.clone()).unwrap_or_default();
                        send_replay_notification(
                            notification_tx,
                            session_id,
                            &frame.payload,
                            sent.replay(frame.payload.len()),
                            features.map(|f| &f.output_budget),
                        );
                    }
                }
                MSG_EXITED => {
                    let code = protocol::decode_exit_code(&frame.payload).unwrap_or(-1);
                    // Why the backend's link ended (#5732); an older daemon
                    // sends no cause byte.
                    let end_cause = protocol::decode_end_cause(&frame.payload);
                    // The process's real exit status (#5742); an older daemon
                    // always sent code 0 and no status byte.
                    let exit_status = protocol::decode_exit_status(&frame.payload);
                    info!(
                        "Session {session_id} exited with code {code} \
                         (status {exit_status:?}, cause {end_cause:?})"
                    );
                    alive.store(false, Ordering::SeqCst);

                    let notification = JsonRpcNotification::new(
                        CONNECTION_EXIT,
                        to_params(&ConnectionExitNotification {
                            session_id: session_id.to_owned(),
                            exit_code: Some(code),
                            end_cause,
                            exit_status,
                        }),
                    );
                    let _ = notification_tx.send(notification);
                    // Natural-exit deferred-update hook (#2381): if this was the
                    // last active session, apply any staged self-update now,
                    // matching the explicit-close and in-process paths.
                    run_exit_hook(&on_exit, DaemonEnd::Exited).await;
                    return;
                }
                MSG_ERROR => {
                    let msg = String::from_utf8_lossy(&frame.payload);
                    warn!("Daemon error for session {session_id}: {msg}");

                    let notification = JsonRpcNotification::new(
                        CONNECTION_ERROR,
                        to_params(&ConnectionErrorNotification {
                            session_id: session_id.to_owned(),
                            message: msg.into_owned(),
                        }),
                    );
                    let _ = notification_tx.send(notification);
                }
                MSG_READY => {
                    // Duplicate ready — ignore
                    debug!("Got additional Ready frame for session {session_id}");
                }
                // #3140: a pong only proves liveness, which its arrival already
                // recorded; it never reaches the terminal.
                MSG_PONG => {}
                // #3140: the daemon is probing us — answer, with no side effect.
                MSG_DAEMON_PING => heartbeat.send(MSG_AGENT_PONG),
                MSG_EVICTED => {
                    // (single-attach): another worker (another desktop) took
                    // this session over. The session is still alive on the daemon,
                    // so do NOT mark it dead or run the exit hook — surface an
                    // explicit eviction instead and stop writing to it. The daemon
                    // drops this connection right after; there is nothing more to
                    // read. A Reclaim (`attach`) reconnects with a fresh reader.
                    info!("Session {session_id} was taken over by another connection");
                    if let Some(sink) = eviction {
                        sink.evicted.store(true, Ordering::SeqCst);
                        *sink.writer.lock().await = None;
                    }
                    let _ = notification_tx
                        .send(evicted_notification(session_id, EVICTED_REASON_TAKEOVER));
                    return;
                }
                MSG_FILES_ONLY => {
                    // #4081: the host refused the shell but SFTP works; the
                    // session stays up for files. Tell the desktop so its tab
                    // shows the "no shell" panel instead of an empty terminal.
                    info!("Session {session_id} is files-only (shell refused, SFTP works)");
                    let _ = notification_tx.send(files_only_notification(session_id));
                }
                MSG_AUTO_LOGIN_FAILURE => {
                    // #8761: the session's telnet auto-login gave up (rejected
                    // or a prompt timed out). Relay it so the desktop's tab
                    // shows the same strip as for a direct session.
                    match auto_login_failure_notification(session_id, &frame.payload) {
                        Some(notification) => {
                            info!("Session {session_id}: auto-login gave up");
                            let _ = notification_tx.send(notification);
                        }
                        None => warn!("Malformed auto-login report for session {session_id}"),
                    }
                }
                MSG_SSH_ALGORITHMS => {
                    // #5896: what the session's SSH transport negotiated, for
                    // the desktop's security popover (`connection.sshAlgorithms`).
                    match serde_json::from_slice::<SshNegotiatedAlgorithms>(&frame.payload) {
                        Ok(algorithms) => {
                            if let Some(features) = features {
                                features.set_ssh_algorithms(Some(algorithms));
                            }
                        }
                        Err(e) => warn!("Malformed SSH algorithms for session {session_id}: {e}"),
                    }
                }
                MSG_RECONNECT => {
                    // #5396: the session's backend is reopening in place (a
                    // serial port whose adapter dropped). Relay each step so
                    // the desktop's tab shows the attempts and the give-up.
                    // A reopened port starts its first bytes over (#7509).
                    if serde_json::from_slice::<ReopenStatus>(&frame.payload)
                        .is_ok_and(|step| step.is_reconnected())
                    {
                        serial_trace::sessions().begin(session_id);
                    }
                    match reconnect_notification(session_id, &frame.payload) {
                        Some(notification) => {
                            let _ = notification_tx.send(notification);
                        }
                        None => warn!("Malformed reconnect step for session {session_id}"),
                    }
                }
                MSG_PROCESS_RESPONSE => {
                    if let Some(features) = features {
                        features.processes.deliver(&frame.payload);
                    }
                }
                MSG_MONITORING_EVENT => {
                    if let Some(features) = features {
                        features.monitoring.deliver(&frame.payload);
                    }
                }
                MSG_SERIAL_LINE_RESPONSE => {
                    if let Some(features) = features {
                        features.serial_line.deliver(&frame.payload);
                    }
                }
                MSG_FILE_READ_DATA => {
                    if let Some(features) = features {
                        features.files.deliver_chunk(&frame.payload);
                    }
                }
                MSG_FILE_RESPONSE => {
                    if let Some(features) = features {
                        features.files.deliver(&frame.payload);
                    }
                }
                other => {
                    debug!("Unknown frame type from daemon: 0x{other:02x}");
                }
            },
            Ok(None) => {
                // Daemon closed the connection (EOF)
                info!("Daemon connection closed for session {session_id}");
                report_daemon_lost(notification_tx, session_id, alive);
                run_exit_hook(&on_exit, DaemonEnd::Lost).await;
                return;
            }
            Err(e) => {
                error!("Frame read error for session {session_id}: {e}");
                report_daemon_lost(notification_tx, session_id, alive);
                run_exit_hook(&on_exit, DaemonEnd::Lost).await;
                return;
            }
        }
    }
}

/// Mark the session dead and tell the desktop its daemon is gone (#7300).
///
/// The daemon's connection ended without an `MSG_EXITED`: the daemon was
/// killed (out of memory, logout cleanup), panicked, or was failed by the
/// heartbeat as wedged. The session's process went with it, yet until this
/// was sent the desktop heard nothing — the tab stayed "Connected" and every
/// keystroke was dropped.
///
/// The end is reported as a `connection.exit` with the cause
/// [`SessionEndCause::IoError`] (the link to the session failed) and no exit
/// code, since no process status is known. An existing cause is used on
/// purpose: a desktop reads a cause it does not know as absent and then keeps
/// the tab open, so a new one would leave every older desktop with exactly
/// the dead tab this fixes.
///
/// Sent once, and only for a session that was still alive: a session this
/// worker closed itself ([`ProcessHandle::close`] clears `alive` before it
/// drops the connection) ends without a second, false "connection lost".
/// A detach and an eviction never reach this point — the reader is stopped
/// before a detach, and returns on `MSG_EVICTED`.
fn report_daemon_lost(notification_tx: &NotificationSender, session_id: &str, alive: &AtomicBool) {
    if !alive.swap(false, Ordering::SeqCst) {
        return;
    }
    warn!("Session {session_id} lost its daemon without an exit; reporting the session as ended");
    let notification = JsonRpcNotification::new(
        CONNECTION_EXIT,
        to_params(&ConnectionExitNotification {
            session_id: session_id.to_owned(),
            exit_code: None,
            end_cause: Some(SessionEndCause::IoError),
            exit_status: None,
        }),
    );
    let _ = notification_tx.send(notification);
}

/// Send output data as a base64-encoded `connection.output` notification.
///
/// Chunks large payloads to stay under the 1 MiB NDJSON line limit. Each chunk
/// is charged to `budget` until the transport has written it (#4439).
pub(crate) fn send_output_notification(
    tx: &NotificationSender,
    session_id: &str,
    data: &[u8],
    budget: Option<&OutputBudget>,
) {
    serial_trace::sessions().record(session_id, TracePoint::WorkerOutput, data);
    send_output_chunks(tx, session_id, data, budget, None);
}

/// [`send_output_notification`] for the session's whole buffer, sent again on
/// an attach: its first chunk carries the replay's id (#5990).
fn send_replay_notification(
    tx: &NotificationSender,
    session_id: &str,
    data: &[u8],
    replay_id: u64,
    budget: Option<&OutputBudget>,
) {
    serial_trace::sessions().record(session_id, TracePoint::WorkerReplay, data);
    send_output_chunks(tx, session_id, data, budget, Some(replay_id));
}

fn send_output_chunks(
    tx: &NotificationSender,
    session_id: &str,
    data: &[u8],
    budget: Option<&OutputBudget>,
    replay_id: Option<u64>,
) {
    let b64 = base64::engine::general_purpose::STANDARD;
    for (i, chunk) in data.chunks(65536).enumerate() {
        // `into_params` moves the encoded chunk into the params object, so
        // this builds no more than the old `json!` did (#3759).
        let notification = charged(
            JsonRpcNotification::new(
                CONNECTION_OUTPUT,
                ConnectionOutputNotification {
                    session_id: session_id.to_owned(),
                    data: b64.encode(chunk),
                    replay_id: replay_id.filter(|_| i == 0),
                }
                .into_params(),
            ),
            budget,
            chunk.len(),
        );
        let _ = tx.send(notification);
    }
}

/// Keep the session's daemon informed of its output flow (#4439):
///
/// - the combined paused state (desktop pause or exhausted budget) as
///   [`MSG_OUTPUT_FLOW`], to a daemon that honors it (#4416), and
/// - the output bytes the transport has written (or discarded) as
///   [`MSG_OUTPUT_ACK`] credit, to a daemon that takes it. That credit is the
///   strict bound: such a daemon keeps at most [`OUTPUT_CREDIT_WINDOW`] output
///   bytes unacknowledged, so the queue cannot outgrow it while a pause is
///   still in flight.
///
/// Ends once the budget (the client) is gone.
fn spawn_output_flow_forwarder(writer: DaemonWriterHandle, features: &FeatureChannels) {
    let flow_supported = features.output_flow.clone();
    let credit_supported = features.output_credit.clone();
    let mut paused = features.output_budget.subscribe();
    let mut released = features.output_budget.subscribe_released();
    tokio::spawn(async move {
        let mut acked = *released.borrow_and_update();
        loop {
            tokio::select! {
                changed = paused.changed() => {
                    if changed.is_err() {
                        break;
                    }
                    if !flow_supported.load(Ordering::SeqCst) {
                        paused.mark_unchanged();
                        continue;
                    }
                    let mut guard = writer.lock().await;
                    // Read under the writer lock, so the last frame written is
                    // the latest state (a later change wakes this loop again).
                    let state = *paused.borrow_and_update();
                    if let Some(w) = guard.as_mut() {
                        if let Err(e) =
                            write_frame_timed(w, MSG_OUTPUT_FLOW, &[u8::from(state)]).await
                        {
                            debug!("Output flow frame not sent: {e:#}");
                        }
                    }
                }
                changed = released.changed() => {
                    if changed.is_err() {
                        break;
                    }
                    let total = *released.borrow_and_update();
                    if !credit_supported.load(Ordering::SeqCst) {
                        // Nothing to return: this connection takes no credit.
                        acked = total;
                        continue;
                    }
                    let mut guard = writer.lock().await;
                    let Some(w) = guard.as_mut() else {
                        // Disconnected: the next connection starts afresh.
                        acked = total;
                        continue;
                    };
                    while acked < total {
                        let bytes = u32::try_from(total - acked).unwrap_or(u32::MAX);
                        if let Err(e) =
                            write_frame_timed(w, MSG_OUTPUT_ACK, &bytes.to_be_bytes()).await
                        {
                            // Kept owed: the next release retries it.
                            debug!("Output credit not returned: {e:#}");
                            break;
                        }
                        acked += u64::from(bytes);
                    }
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::protocol;

    /// A daemon lost without an exit is reported to the desktop (#7300).
    mod daemon_lost_tests;
    /// The worker's half of the session heartbeat (#3140).
    mod heartbeat_tests;

    /// #8761: a daemon's auto-login report becomes the desktop notification
    /// with the session id; a malformed payload (or one from a future daemon
    /// this worker cannot read) is dropped instead of reaching the desktop.
    #[test]
    fn auto_login_failure_notification_relays_the_report() {
        let n = auto_login_failure_notification(
            "s-1",
            br#"{"reason":"noLoginPrompt","timeoutSecs":10,"lastOutput":"Welcome"}"#,
        )
        .expect("a well-formed report");
        assert_eq!(n.method, CONNECTION_AUTO_LOGIN_FAILURE);
        assert_eq!(
            n.params,
            serde_json::json!({
                "session_id": "s-1",
                "failure": { "reason": "noLoginPrompt", "timeoutSecs": 10, "lastOutput": "Welcome" },
            })
        );
        assert!(auto_login_failure_notification("s-1", b"not json").is_none());
        assert!(auto_login_failure_notification("s-1", br#"{"reason":"later"}"#).is_none());
    }

    fn make_notification_tx() -> NotificationSender {
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        tx
    }

    /// Verify that `query_buffer` sends MSG_QUERY_BUFFER and the pending reply
    /// channel receives the response when a MSG_BUFFER_REPLAY frame arrives.
    #[tokio::test]
    async fn query_buffer_sends_request_and_receives_reply() {
        // In-memory duplex pipe simulating the daemon connection (cross-platform).
        let (client_sock, server_sock) = tokio::io::duplex(64 * 1024);
        let (mut server_reader, mut server_writer) = tokio::io::split(server_sock);

        // Simulate daemon: first send MSG_READY (handshake), then wait for
        // MSG_QUERY_BUFFER and respond with MSG_BUFFER_REPLAY.
        let daemon_task = tokio::spawn(async move {
            // Send ready (handshake)
            protocol::write_frame_async(&mut server_writer, MSG_READY, &[])
                .await
                .unwrap();

            // Read the MSG_QUERY_BUFFER request
            let frame = protocol::read_frame_async(&mut server_reader)
                .await
                .unwrap()
                .unwrap();
            assert_eq!(frame.msg_type, MSG_QUERY_BUFFER);

            // Send back the buffer
            let data = b"buffered output";
            protocol::write_frame_async(&mut server_writer, MSG_BUFFER_REPLAY, data)
                .await
                .unwrap();
        });

        let pending_buffer_reply: Arc<Mutex<Option<BufferReplySender>>> =
            Arc::new(Mutex::new(None));
        let notification_tx = make_notification_tx();

        // Connect by using the duplex pipe directly.
        let (client_reader, client_writer) = tokio::io::split(client_sock);
        let mut reader: BoxedReader = Box::new(client_reader);
        let writer: BoxedWriter = Box::new(client_writer);

        // Consume the ready frame manually
        let ready_frame = protocol::read_frame_async(&mut reader)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(ready_frame.msg_type, MSG_READY);

        let alive = Arc::new(AtomicBool::new(true));
        let alive_clone = alive.clone();
        let session_id_owned = "test-session".to_string();
        let tx = notification_tx.clone();
        let pbr_clone = pending_buffer_reply.clone();

        let on_exit: ExitHookSlot = Arc::new(OnceLock::new());
        let reader_task = tokio::spawn(async move {
            reader_loop(
                reader,
                &session_id_owned,
                &tx,
                &alive_clone,
                pbr_clone,
                on_exit,
            )
            .await;
        });

        let writer_arc: Arc<Mutex<Option<BoxedWriter>>> = Arc::new(Mutex::new(Some(writer)));

        // Set up a pending reply channel manually
        let (reply_tx, reply_rx) = tokio::sync::oneshot::channel::<SessionBuffer>();
        *pending_buffer_reply.lock().await = Some(reply_tx);

        // Send MSG_QUERY_BUFFER via the writer
        {
            let mut guard = writer_arc.lock().await;
            let w = guard.as_mut().unwrap();
            protocol::write_frame_async(w, MSG_QUERY_BUFFER, &[])
                .await
                .unwrap();
        }

        // Await the daemon task and the reply
        daemon_task.await.unwrap();

        let reply = tokio::time::timeout(std::time::Duration::from_secs(2), reply_rx)
            .await
            .expect("reply timed out")
            .expect("channel closed");
        assert_eq!(reply.data, b"buffered output");

        reader_task.abort();
    }

    /// Build an [`ExitHook`] that flips the returned flag when run, so a test can
    /// assert the reader reached back into its owner on a natural exit (#2381).
    fn recording_exit_hook() -> (ExitHookSlot, Arc<AtomicBool>) {
        let ran = Arc::new(AtomicBool::new(false));
        let ran_for_hook = ran.clone();
        let hook: ExitHook = Arc::new(move |_end| {
            let ran = ran_for_hook.clone();
            Box::pin(async move {
                ran.store(true, Ordering::SeqCst);
            }) as ExitHookFuture
        });
        let slot: ExitHookSlot = Arc::new(OnceLock::new());
        let _ = slot.set(hook);
        (slot, ran)
    }

    /// Build an [`ExitHook`] that records the [`DaemonEnd`] it was run with
    /// (#7499).
    fn ending_exit_hook() -> (ExitHookSlot, Arc<std::sync::Mutex<Option<DaemonEnd>>>) {
        let seen = Arc::new(std::sync::Mutex::new(None));
        let seen_for_hook = seen.clone();
        let hook: ExitHook = Arc::new(move |end| {
            *seen_for_hook.lock().unwrap() = Some(end);
            Box::pin(async {}) as ExitHookFuture
        });
        let slot: ExitHookSlot = Arc::new(OnceLock::new());
        let _ = slot.set(hook);
        (slot, seen)
    }

    /// A daemon's `MSG_EXITED` reaches the hook as [`DaemonEnd::Exited`], an
    /// EOF as [`DaemonEnd::Lost`] (#7499): only a real exit lets the manager
    /// forget the session's persisted entry.
    #[tokio::test]
    async fn reader_loop_tells_the_hook_how_the_daemon_ended() {
        let (client_sock, mut server_sock) = tokio::io::duplex(64 * 1024);
        tokio::spawn(async move {
            protocol::write_frame_async(&mut server_sock, MSG_EXITED, &[])
                .await
                .unwrap();
        });
        let (on_exit, seen) = ending_exit_hook();
        let alive = Arc::new(AtomicBool::new(true));
        reader_loop(
            Box::new(client_sock),
            "sess",
            &make_notification_tx(),
            &alive,
            Arc::new(Mutex::new(None)),
            on_exit,
        )
        .await;
        assert_eq!(*seen.lock().unwrap(), Some(DaemonEnd::Exited));

        let (client_sock, server_sock) = tokio::io::duplex(64 * 1024);
        drop(server_sock);
        let (on_exit, seen) = ending_exit_hook();
        let alive = Arc::new(AtomicBool::new(true));
        reader_loop(
            Box::new(client_sock),
            "sess",
            &make_notification_tx(),
            &alive,
            Arc::new(Mutex::new(None)),
            on_exit,
        )
        .await;
        assert_eq!(*seen.lock().unwrap(), Some(DaemonEnd::Lost));
    }

    /// The reader must run the installed exit hook when the daemon reports the
    /// backend exited on its own via `MSG_EXITED` (#2381).
    #[tokio::test]
    async fn reader_loop_runs_exit_hook_on_msg_exited() {
        let (client_sock, mut server_sock) = tokio::io::duplex(64 * 1024);
        // The daemon side signals a natural backend exit, then closes.
        tokio::spawn(async move {
            protocol::write_frame_async(&mut server_sock, MSG_EXITED, &[])
                .await
                .unwrap();
        });

        let reader: BoxedReader = Box::new(client_sock);
        let (on_exit, ran) = recording_exit_hook();
        let alive = Arc::new(AtomicBool::new(true));
        let pbr = Arc::new(Mutex::new(None));

        reader_loop(
            reader,
            "sess",
            &make_notification_tx(),
            &alive,
            pbr,
            on_exit,
        )
        .await;

        assert!(!alive.load(Ordering::SeqCst), "backend marked dead on exit");
        assert!(
            ran.load(Ordering::SeqCst),
            "exit hook must run when the daemon sends MSG_EXITED"
        );
    }

    /// An `MSG_EVICTED` frame is an eviction, not an exit — the reader
    /// emits a typed `connection.evicted` notification, clears the writer so no
    /// further input reaches a session another desktop controls, raises the
    /// evicted flag, keeps the session alive and does NOT run the exit hook.
    #[tokio::test]
    async fn reader_loop_reports_eviction_without_exiting() {
        let (client_sock, mut server_sock) = tokio::io::duplex(64 * 1024);
        tokio::spawn(async move {
            protocol::write_frame_async(&mut server_sock, MSG_EVICTED, &[])
                .await
                .unwrap();
            // Keep the daemon end open: the reader must return on the frame
            // itself, not wait for the EOF.
            tokio::time::sleep(Duration::from_secs(30)).await;
            drop(server_sock);
        });

        let mut reader: BoxedReader = Box::new(client_sock);
        let (on_exit, ran) = recording_exit_hook();
        let alive = Arc::new(AtomicBool::new(true));
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let (_unused_reader, writer_half) = tokio::io::duplex(64);
        let sink = EvictionSink {
            writer: Arc::new(Mutex::new(Some(Box::new(writer_half) as BoxedWriter))),
            evicted: Arc::new(AtomicBool::new(false)),
        };

        tokio::time::timeout(
            Duration::from_secs(5),
            reader_loop_inner(
                &mut reader,
                "sess",
                &tx,
                &alive,
                Arc::new(Mutex::new(None)),
                on_exit,
                Some(&sink),
                None,
                HeartbeatLink::default(),
            ),
        )
        .await
        .expect("the reader returns on the evicted frame");

        let n = rx.try_recv().expect("a connection.evicted notification");
        assert_eq!(n.method, CONNECTION_EVICTED);
        assert_eq!(n.params["session_id"], "sess");
        assert_eq!(n.params["reason"], EVICTED_REASON_TAKEOVER);
        assert!(sink.evicted.load(Ordering::SeqCst), "evicted flag raised");
        assert!(sink.writer.lock().await.is_none(), "writer cleared");
        assert!(alive.load(Ordering::SeqCst), "an eviction is not an exit");
        assert!(
            !ran.load(Ordering::SeqCst),
            "the exit hook must not run for an eviction"
        );
    }

    /// The reader must also run the exit hook when the daemon connection reaches
    /// EOF (the daemon vanished without a clean `MSG_EXITED`) (#2381).
    #[tokio::test]
    async fn reader_loop_runs_exit_hook_on_eof() {
        let (client_sock, server_sock) = tokio::io::duplex(64 * 1024);
        // Drop the server end immediately → the client reader observes EOF.
        drop(server_sock);

        let reader: BoxedReader = Box::new(client_sock);
        let (on_exit, ran) = recording_exit_hook();
        let alive = Arc::new(AtomicBool::new(true));
        let pbr = Arc::new(Mutex::new(None));

        reader_loop(
            reader,
            "sess",
            &make_notification_tx(),
            &alive,
            pbr,
            on_exit,
        )
        .await;

        assert!(!alive.load(Ordering::SeqCst), "backend marked dead on EOF");
        assert!(
            ran.load(Ordering::SeqCst),
            "exit hook must run when the daemon connection reaches EOF"
        );
    }

    /// #3015 (wedged peer): a daemon that begins a frame and then wedges —
    /// writes a partial frame and never completes it, while the socket stays
    /// connected — must fail the session within a bounded time so the normal
    /// reconnect/redrive path takes over, rather than parking the reader forever.
    ///
    /// `start_paused` lets [`SESSION_MID_FRAME_TIMEOUT`] elapse in virtual time,
    /// so the test is instant yet exercises the real mid-frame timeout path.
    #[tokio::test(start_paused = true)]
    async fn reader_loop_fails_a_peer_that_stalls_mid_frame() {
        use tokio::io::AsyncWriteExt;

        let (client_sock, mut server_sock) = tokio::io::duplex(64 * 1024);
        // The daemon side writes a single frame-type byte, beginning a frame, then
        // stalls forever without sending the rest. The connection stays open, so
        // the client sees a mid-frame stall — not an EOF.
        server_sock
            .write_all(&[MSG_OUTPUT])
            .await
            .expect("write partial frame header");

        let reader: BoxedReader = Box::new(client_sock);
        let (on_exit, ran) = recording_exit_hook();
        let alive = Arc::new(AtomicBool::new(true));
        let pbr = Arc::new(Mutex::new(None));

        reader_loop(
            reader,
            "sess",
            &make_notification_tx(),
            &alive,
            pbr,
            on_exit,
        )
        .await;

        assert!(
            !alive.load(Ordering::SeqCst),
            "a peer that wedges mid-frame must be marked dead (#3015)"
        );
        assert!(
            ran.load(Ordering::SeqCst),
            "the exit hook must fire so reconnect/redrive takes over (#3015)"
        );
        // Keep the daemon side alive until after the timeout fired.
        drop(server_sock);
    }

    /// #3015 (idle guardrail): an idle-but-alive session — the peer sends no
    /// bytes at all but the connection stays open — must NEVER be torn down. The
    /// mid-frame timeout only bounds a frame that has *started*; with no first
    /// byte in flight the reader waits unbounded, exactly as a shell parked at a
    /// prompt for hours requires.
    #[tokio::test(start_paused = true)]
    async fn reader_loop_keeps_an_idle_but_alive_peer() {
        let (client_sock, server_sock) = tokio::io::duplex(64 * 1024);
        // The peer is idle: it sends nothing, but never drops the connection.

        let reader: BoxedReader = Box::new(client_sock);
        let (on_exit, ran) = recording_exit_hook();
        let alive = Arc::new(AtomicBool::new(true));
        let alive_for_task = alive.clone();
        let ran_for_task = ran.clone();
        let pbr = Arc::new(Mutex::new(None));

        let task = tokio::spawn(async move {
            reader_loop(
                reader,
                "sess",
                &make_notification_tx(),
                &alive_for_task,
                pbr,
                on_exit,
            )
            .await;
            // If the reader ever returns, the session was (wrongly) torn down.
            ran_for_task.store(true, Ordering::SeqCst);
        });

        // Advance far past any mid-frame timeout. Because the peer sent no first
        // byte, there is no mid-frame timer at all — the reader must stay parked.
        tokio::time::advance(Duration::from_secs(3600)).await;
        tokio::task::yield_now().await;

        assert!(
            alive.load(Ordering::SeqCst),
            "an idle-but-alive peer must NOT be torn down (#3015)"
        );
        assert!(
            !ran.load(Ordering::SeqCst),
            "no exit path may run for a merely-idle session (#3015)"
        );
        assert!(
            !task.is_finished(),
            "the reader must still be parked waiting for the next frame (#3015)"
        );

        task.abort();
        drop(server_sock);
    }

    /// Regression for #2437: a clean [`DaemonClient::detach`] must leave the
    /// daemon-backed session reported as **alive**.
    ///
    /// The real daemon drops its writer to us the moment it processes
    /// `MSG_DETACH` (`agent_writer = None`), closing the connection. If the
    /// client's reader task observed that EOF it would run the natural-exit path
    /// and clear `alive`; `settle_exited` then flips the session to a *terminal*
    /// `Exited`, and the next re-attach fails with `-32001 Session not running`.
    /// `detach` stops the reader and takes its read half back **before** sending
    /// `MSG_DETACH`, then consumes the EOF itself (#3410), so the reader never
    /// sees it. The mock closes the instant it reads `MSG_DETACH` — production's
    /// tightest schedule — which is deterministic now that the reader is stopped
    /// synchronously rather than aborted asynchronously (the #2459 flake).
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn detach_keeps_session_alive_when_daemon_closes_connection() {
        let session_id = unique_session_id("itest-detach-alive");
        let endpoint = transport::session_endpoint(&session_id);

        let mut listener = transport::DaemonListener::bind(&endpoint)
            .await
            .expect("bind mock daemon");

        let server = tokio::spawn(async move {
            let (mut reader, mut writer) = listener.accept().await.expect("accept");
            protocol::write_frame_async(&mut writer, MSG_READY, &[])
                .await
                .expect("send ready");
            while let Ok(Some(frame)) = protocol::read_frame_async(&mut reader).await {
                if frame.msg_type == MSG_DETACH {
                    break;
                }
            }
            drop(writer);
            drop(reader);
            listener.cleanup();
        });

        let (on_exit, exit_ran) = recording_exit_hook();
        let mut client =
            DaemonClient::connect(session_id.clone(), endpoint.clone(), make_notification_tx())
                .await
                .expect("client connect");
        client.set_exit_hook(on_exit.get().cloned().expect("hook installed"));
        assert!(client.is_alive(), "freshly connected session must be alive");

        client.detach().await;
        server.await.expect("mock daemon task");

        assert!(
            client.is_alive(),
            "a clean detach must not mark the still-alive session dead (#2437)"
        );
        assert!(
            !exit_ran.load(Ordering::SeqCst),
            "the detach-induced EOF must not be mistaken for a natural exit (#2437)"
        );
    }

    /// Regression for #3410: [`DaemonClient::detach`] returns only once the
    /// daemon has **processed** the detach, i.e. released this connection.
    ///
    /// The mock daemon deliberately takes a while to act on `MSG_DETACH` (as a
    /// busy daemon whose event loop serves `accept` before the queued detach
    /// does) and records when it releases the connection. Before #3410 `detach`
    /// returned as soon as the frame was written, so a probe or re-attach issued
    /// right after could still find this worker holding the session and be
    /// refused as held by a live peer.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn detach_waits_for_daemon_to_release_connection() {
        let session_id = unique_session_id("itest-detach-ack");
        let endpoint = transport::session_endpoint(&session_id);
        let mut listener = transport::DaemonListener::bind(&endpoint)
            .await
            .expect("bind mock daemon");

        let released = Arc::new(AtomicBool::new(false));
        let released_server = released.clone();
        let server = tokio::spawn(async move {
            let (mut reader, mut writer) = listener.accept().await.expect("accept");
            protocol::write_frame_async(&mut writer, MSG_READY, &[])
                .await
                .expect("send ready");
            while let Ok(Some(frame)) = protocol::read_frame_async(&mut reader).await {
                if frame.msg_type == MSG_DETACH {
                    break;
                }
            }
            // A slow daemon: output still flows for a while before the detach is
            // processed; the client must discard it and keep waiting.
            for _ in 0..5 {
                let _ = protocol::write_frame_async(&mut writer, MSG_OUTPUT, b"late").await;
                tokio::time::sleep(Duration::from_millis(40)).await;
            }
            released_server.store(true, Ordering::SeqCst);
            drop(writer);
            drop(reader);
            listener.cleanup();
        });

        let (on_exit, exit_ran) = recording_exit_hook();
        let mut client =
            DaemonClient::connect(session_id.clone(), endpoint.clone(), make_notification_tx())
                .await
                .expect("client connect");
        client.set_exit_hook(on_exit.get().cloned().expect("hook installed"));

        client.detach().await;
        assert!(
            released.load(Ordering::SeqCst),
            "detach must not return before the daemon released the connection (#3410)"
        );
        assert!(client.is_alive(), "a detached session stays alive");
        assert!(!exit_ran.load(Ordering::SeqCst), "detach is not an exit");

        server.await.expect("mock daemon task");
    }

    /// A per-test unique session id so parallel tests never share an endpoint.
    fn unique_session_id(prefix: &str) -> String {
        format!(
            "{prefix}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        )
    }

    /// (client half): a recovery connect declares [`INTENT_RECOVERY`] as
    /// its first frame, and when the daemon refuses with the
    /// [`ERR_OWNED_BY_LIVE_PEER`] marker the client surfaces it as the typed
    /// [`OwnedByLivePeer`] error (so recovery can skip the session without
    /// tearing it down).
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn recovery_refusal_maps_to_owned_by_live_peer() {
        let session_id = format!(
            "itest-agt015-refuse-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let endpoint = transport::session_endpoint(&session_id);
        let mut listener = transport::DaemonListener::bind(&endpoint)
            .await
            .expect("bind mock daemon");

        let server = tokio::spawn(async move {
            let (mut reader, mut writer) = listener.accept().await.expect("accept");
            // First frame must be the recovery attach-intent.
            let frame = protocol::read_frame_async(&mut reader)
                .await
                .expect("read intent")
                .expect("intent frame present");
            assert_eq!(frame.msg_type, MSG_ATTACH_INTENT);
            assert_eq!(frame.payload, vec![INTENT_RECOVERY]);
            // Refuse: a live writer already owns the session.
            protocol::write_frame_async(&mut writer, MSG_ERROR, ERR_OWNED_BY_LIVE_PEER)
                .await
                .expect("send refusal");
            listener.cleanup();
        });

        let err =
            match DaemonClient::connect_for_recovery(session_id, endpoint, make_notification_tx())
                .await
            {
                Ok(_) => panic!("refused recovery must return an error"),
                Err(e) => e,
            };
        assert!(
            err.downcast_ref::<OwnedByLivePeer>().is_some(),
            "refusal must map to OwnedByLivePeer, got: {err:#}"
        );

        server.await.expect("mock daemon task");
    }

    /// Build a `DaemonClient` with no live transport, for unit tests that only
    /// exercise the synchronous [`ProcessHandle`](termihub_core::session::traits::ProcessHandle)
    /// methods (which touch only `writer`/`alive`, never the network).
    fn disconnected_client() -> DaemonClient {
        DaemonClient {
            session_id: "test-session".into(),
            endpoint: "test-endpoint".into(),
            writer: Arc::new(Mutex::new(None)),
            reader_task: None,
            alive: Arc::new(AtomicBool::new(true)),
            evicted: Arc::new(AtomicBool::new(false)),
            notification_tx: make_notification_tx(),
            pending_buffer_reply: Arc::new(Mutex::new(None)),
            on_exit: Arc::new(OnceLock::new()),
            features: FeatureChannels::default(),
        }
    }

    /// The synchronous `ProcessHandle` methods must **not panic** when
    /// invoked outside a Tokio runtime. `Handle::current()` panics there; the
    /// fixed methods use `Handle::try_current()` and degrade gracefully — a
    /// recoverable error for the write paths, a logged no-op for `close`.
    ///
    /// This is a plain `#[test]` on purpose: it runs with no runtime in scope,
    /// which is exactly the condition that used to unwind.
    #[test]
    fn sync_process_handle_methods_do_not_panic_without_a_runtime() {
        use termihub_core::session::traits::ProcessHandle;

        let client = disconnected_client();

        // write_input / resize surface a recoverable error rather than panicking.
        assert!(
            client.write_input(b"hello").is_err(),
            "write_input must return an error, not panic, without a runtime"
        );
        assert!(
            client.resize(80, 24).is_err(),
            "resize must return an error, not panic, without a runtime"
        );

        // close degrades to a no-op that still marks the session dead.
        assert!(client.is_alive(), "sanity: starts alive");
        assert!(
            client.close().is_ok(),
            "close must be an infallible no-op, not panic, without a runtime"
        );
        assert!(
            !client.is_alive(),
            "close must still mark the session dead even without a runtime"
        );
    }

    /// (client half): a normal (spawn / re-attach) connect declares
    /// [`INTENT_TAKEOVER`] as its first frame, preserving evict-on-accept.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn spawn_connect_declares_takeover_intent_first() {
        let session_id = format!(
            "itest-agt015-takeover-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let endpoint = transport::session_endpoint(&session_id);
        let mut listener = transport::DaemonListener::bind(&endpoint)
            .await
            .expect("bind mock daemon");

        let server = tokio::spawn(async move {
            let (mut reader, mut writer) = listener.accept().await.expect("accept");
            let frame = protocol::read_frame_async(&mut reader)
                .await
                .expect("read intent")
                .expect("intent frame present");
            assert_eq!(frame.msg_type, MSG_ATTACH_INTENT);
            assert_eq!(frame.payload, vec![INTENT_TAKEOVER]);
            // Complete the handshake so the client connect succeeds.
            protocol::write_frame_async(&mut writer, MSG_READY, &[])
                .await
                .expect("send ready");
            // Keep the connection open briefly so the client's reader has a live
            // socket after the handshake.
            tokio::time::sleep(Duration::from_millis(50)).await;
            listener.cleanup();
        });

        let client = DaemonClient::connect(session_id, endpoint, make_notification_tx())
            .await
            .expect("takeover connect must complete the handshake");
        assert!(client.is_alive());

        server.await.expect("mock daemon task");
    }

    /// A writer whose writes never complete — models a wedged daemon socket
    /// whose kernel buffer is full because the daemon has stopped reading.
    /// `poll_write`/`poll_flush` park forever, exactly as a real
    /// backpressured socket does once its send buffer fills.
    struct StalledWriter;

    impl tokio::io::AsyncWrite for StalledWriter {
        fn poll_write(
            self: Pin<&mut Self>,
            _cx: &mut std::task::Context<'_>,
            _buf: &[u8],
        ) -> std::task::Poll<std::io::Result<usize>> {
            std::task::Poll::Pending
        }
        fn poll_flush(
            self: Pin<&mut Self>,
            _cx: &mut std::task::Context<'_>,
        ) -> std::task::Poll<std::io::Result<()>> {
            std::task::Poll::Pending
        }
        fn poll_shutdown(
            self: Pin<&mut Self>,
            _cx: &mut std::task::Context<'_>,
        ) -> std::task::Poll<std::io::Result<()>> {
            std::task::Poll::Ready(Ok(()))
        }
    }

    /// A write to a wedged daemon socket (one that never accepts
    /// bytes) must time out and return an error instead of holding the writer
    /// lock forever. `start_paused` lets [`WRITE_TIMEOUT`] elapse in virtual
    /// time, so the test is instant yet exercises the real timeout path — the
    /// property that keeps a hung daemon from wedging input/detach/close.
    #[tokio::test(start_paused = true)]
    async fn write_frame_timed_bounds_a_wedged_socket() {
        let mut writer: BoxedWriter = Box::new(StalledWriter);
        let result = write_frame_timed(&mut writer, MSG_INPUT, b"stuck").await;
        assert!(
            result.is_err(),
            "a write to a wedged socket must time out, not hang"
        );
    }

    /// The timeout wrapper is transparent on a healthy socket —
    /// frames are written intact and in order, so wrapping the write does not
    /// weaken the frame serialization the writer lock provides.
    #[tokio::test]
    async fn write_frame_timed_preserves_frame_order_on_healthy_socket() {
        let (client_sock, server_sock) = tokio::io::duplex(64 * 1024);
        let (mut server_reader, _server_writer) = tokio::io::split(server_sock);
        let (_client_reader, client_writer) = tokio::io::split(client_sock);
        let mut writer: BoxedWriter = Box::new(client_writer);

        write_frame_timed(&mut writer, MSG_INPUT, b"first")
            .await
            .expect("healthy write must succeed");
        write_frame_timed(&mut writer, MSG_RESIZE, b"2nd")
            .await
            .expect("healthy write must succeed");

        let f1 = protocol::read_frame_async(&mut server_reader)
            .await
            .unwrap()
            .unwrap();
        let f2 = protocol::read_frame_async(&mut server_reader)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(f1.msg_type, MSG_INPUT);
        assert_eq!(f1.payload, b"first");
        assert_eq!(f2.msg_type, MSG_RESIZE);
        assert_eq!(f2.payload, b"2nd");
    }

    // -- #3759: wire byte-identity with the legacy `json!` builders ----------

    fn wire(n: &JsonRpcNotification) -> String {
        serde_json::to_string(n).unwrap()
    }

    fn legacy_wire(method: &str, params: serde_json::Value) -> String {
        wire(&JsonRpcNotification::new(method, params))
    }

    /// #6007: the replay ids of one worker never name a replay of another.
    #[test]
    fn replay_ids_differ_between_workers() {
        let mut seen = std::collections::HashSet::new();
        for _worker in 0..50 {
            let ids = ReplayIds::new();
            for _ in 0..100 {
                let id = ids.next();
                assert!(id < 1 << 53, "{id}");
                assert!(seen.insert(id), "{id} twice");
            }
        }
    }

    /// #6007: a reconnect of the same client to a daemon that has nothing to send
    /// again must not count on from the connection before.
    #[tokio::test]
    async fn a_reconnected_client_counts_its_output_from_the_start() {
        let session_id = unique_session_id("itest-reconnect-position");
        let endpoint = transport::session_endpoint(&session_id);
        let mut listener = transport::DaemonListener::bind(&endpoint)
            .await
            .expect("bind mock daemon");
        // Each connection: what comes before Ready, then live output, then one
        // answered buffer query.
        let server = tokio::spawn(async move {
            for (replay, live) in [(&b"history"[..], &b"abc"[..]), (b"", b"xy")] {
                let (mut reader, mut writer) = listener.accept().await.expect("accept");
                let mut frames = vec![(MSG_READY, &b""[..]), (MSG_OUTPUT, live)];
                if !replay.is_empty() {
                    frames.insert(0, (MSG_BUFFER_REPLAY, replay));
                }
                for (kind, data) in frames {
                    protocol::write_frame_async(&mut writer, kind, data)
                        .await
                        .expect("send");
                }
                while let Ok(Some(frame)) = protocol::read_frame_async(&mut reader).await {
                    if frame.msg_type == MSG_QUERY_BUFFER {
                        protocol::write_frame_async(&mut writer, MSG_BUFFER_REPLAY, b"all")
                            .await
                            .expect("answer");
                    } else if frame.msg_type == MSG_DETACH {
                        break;
                    }
                }
            }
            listener.cleanup();
        });

        let mut client = DaemonClient::connect(session_id, endpoint, make_notification_tx())
            .await
            .expect("connect");
        let end = client
            .query_buffer()
            .await
            .expect("buffer")
            .end
            .expect("end");
        assert!(end.replay_id.is_some());
        assert_eq!(end.position, 10);

        client.reconnect(false).await.expect("reconnect");
        let end = client
            .query_buffer()
            .await
            .expect("buffer")
            .end
            .expect("end");
        assert_eq!((end.replay_id, end.position), (None, 2));

        client.detach().await;
        tokio::time::timeout(Duration::from_secs(10), server)
            .await
            .expect("the mock daemon ends")
            .expect("mock daemon");
    }

    /// #5990: where a buffer ends counts from the last replay of this connection.
    #[test]
    fn a_buffer_end_counts_from_the_last_replay_of_the_connection() {
        let features = FeatureChannels::default();
        let end = |features: &FeatureChannels| {
            let BufferEnd {
                replay_id,
                position,
            } = features.sent.end();
            (replay_id, position)
        };
        features.sent.live(5);
        assert_eq!(end(&features), (None, 5));
        let first = features.sent.replay(7);
        features.sent.live(3);
        assert_eq!(end(&features), (Some(first), 10));
        let second = features.sent.replay(4);
        assert!(second > first);
        assert_eq!(end(&features), (Some(second), 4));
        // A new connection that has nothing to send again counts from its start.
        features.reset();
        features.sent.live(2);
        assert_eq!(end(&features), (None, 2));
    }

    /// #5990: only the first chunk of a replay is marked, and live output never.
    #[test]
    fn a_replay_is_marked_on_its_first_chunk_only() {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let big = vec![b'x'; 150_000];
        send_replay_notification(&tx, "s", &big, 9, None);
        send_output_notification(&tx, "s", &big, None);
        let mut marks = Vec::new();
        while let Ok(n) = rx.try_recv() {
            marks.push(n.params.get("replay_id").and_then(|id| id.as_u64()));
        }
        assert_eq!(marks, [Some(9), None, None, None, None, None]);
    }

    #[test]
    fn output_and_evicted_wire_is_byte_identical_to_legacy_json() {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let b64 = base64::engine::general_purpose::STANDARD;
        let data: Vec<u8> = (0..65536 * 2 + 3).map(|i| (i % 253) as u8).collect();
        send_output_notification(&tx, "sess-\"x\"", &data, None);
        for chunk in data.chunks(65536) {
            let legacy =
                serde_json::json!({ "session_id": "sess-\"x\"", "data": b64.encode(chunk) });
            assert_eq!(
                wire(&rx.try_recv().unwrap()),
                legacy_wire(CONNECTION_OUTPUT, legacy)
            );
        }
        assert!(rx.try_recv().is_err());

        for reason in [EVICTED_REASON_TAKEOVER, EVICTED_REASON_HELD_BY_PEER] {
            let legacy = serde_json::json!({ "session_id": "sess", "reason": reason });
            assert_eq!(
                wire(&evicted_notification("sess", reason)),
                legacy_wire(CONNECTION_EVICTED, legacy)
            );
        }
    }

    /// The reader's `connection.error` / `connection.exit` notifications keep
    /// their legacy wire lines.
    #[tokio::test]
    async fn reader_loop_error_and_exit_wire_is_byte_identical_to_legacy_json() {
        let (client_sock, mut server_sock) = tokio::io::duplex(64 * 1024);
        tokio::spawn(async move {
            protocol::write_frame_async(&mut server_sock, MSG_ERROR, "boom \"é\"".as_bytes())
                .await
                .unwrap();
            protocol::write_frame_async(
                &mut server_sock,
                MSG_EXITED,
                &protocol::encode_exit_code(-7),
            )
            .await
            .unwrap();
        });

        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let (on_exit, _ran) = recording_exit_hook();
        reader_loop(
            Box::new(client_sock),
            "sess",
            &tx,
            &Arc::new(AtomicBool::new(true)),
            Arc::new(Mutex::new(None)),
            on_exit,
        )
        .await;

        let legacy =
            serde_json::json!({ "session_id": "sess", "message": "boom \"é\"".to_string() });
        assert_eq!(
            wire(&rx.try_recv().unwrap()),
            legacy_wire("connection.error", legacy)
        );
        let legacy = serde_json::json!({ "session_id": "sess", "exit_code": -7 });
        assert_eq!(
            wire(&rx.try_recv().unwrap()),
            legacy_wire(CONNECTION_EXIT, legacy)
        );
    }

    /// The daemon's end-cause byte reaches the desktop as the exit's
    /// `end_cause` (#5732), so a server-closed SSH session on an agent reads
    /// "closed by server".
    #[tokio::test]
    async fn reader_loop_forwards_the_daemon_end_cause() {
        let (client_sock, mut server_sock) = tokio::io::duplex(64 * 1024);
        tokio::spawn(async move {
            let payload = protocol::encode_exit(None, Some(SessionEndCause::RemoteClosed));
            protocol::write_frame_async(&mut server_sock, MSG_EXITED, &payload)
                .await
                .unwrap();
        });

        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let (on_exit, _ran) = recording_exit_hook();
        reader_loop(
            Box::new(client_sock),
            "sess",
            &tx,
            &Arc::new(AtomicBool::new(true)),
            Arc::new(Mutex::new(None)),
            on_exit,
        )
        .await;

        let exit = rx.try_recv().unwrap();
        assert_eq!(exit.method, CONNECTION_EXIT);
        assert_eq!(
            exit.params,
            serde_json::json!({
                "session_id": "sess",
                "exit_code": 0,
                "end_cause": "remote_closed",
            })
        );
    }

    /// The daemon's real exit status reaches the desktop as the exit's
    /// `exit_status` (#5742), so a shell the user exited ends the tab instead
    /// of reconnecting it.
    #[tokio::test]
    async fn reader_loop_forwards_the_real_exit_status() {
        let (client_sock, mut server_sock) = tokio::io::duplex(64 * 1024);
        tokio::spawn(async move {
            let payload = protocol::encode_exit(Some(3), None);
            protocol::write_frame_async(&mut server_sock, MSG_EXITED, &payload)
                .await
                .unwrap();
        });

        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let (on_exit, _ran) = recording_exit_hook();
        reader_loop(
            Box::new(client_sock),
            "sess",
            &tx,
            &Arc::new(AtomicBool::new(true)),
            Arc::new(Mutex::new(None)),
            on_exit,
        )
        .await;

        let exit = rx.try_recv().unwrap();
        assert_eq!(
            exit.params,
            serde_json::json!({ "session_id": "sess", "exit_code": 3, "exit_status": 3 })
        );
    }

    /// Records every `poll_write` buffer so a test can see how many writes a
    /// sequence of frames took.
    #[derive(Default)]
    struct RecordingWriter {
        writes: Arc<std::sync::Mutex<Vec<Vec<u8>>>>,
    }

    impl tokio::io::AsyncWrite for RecordingWriter {
        fn poll_write(
            self: Pin<&mut Self>,
            _cx: &mut std::task::Context<'_>,
            buf: &[u8],
        ) -> std::task::Poll<std::io::Result<usize>> {
            self.writes.lock().unwrap().push(buf.to_vec());
            std::task::Poll::Ready(Ok(buf.len()))
        }

        fn poll_flush(
            self: Pin<&mut Self>,
            _cx: &mut std::task::Context<'_>,
        ) -> std::task::Poll<std::io::Result<()>> {
            std::task::Poll::Ready(Ok(()))
        }

        fn poll_shutdown(
            self: Pin<&mut Self>,
            _cx: &mut std::task::Context<'_>,
        ) -> std::task::Poll<std::io::Result<()>> {
            std::task::Poll::Ready(Ok(()))
        }
    }

    /// #3917: the attach intent and the capabilities frame go out in ONE write,
    /// so the daemon can never read the intent, refuse and hang up while the
    /// capabilities frame is still unsent.
    #[tokio::test]
    async fn attach_preamble_is_a_single_write() {
        let writes = Arc::new(std::sync::Mutex::new(Vec::new()));
        let mut writer: BoxedWriter = Box::new(RecordingWriter {
            writes: writes.clone(),
        });
        let (_peer, client) = tokio::io::duplex(64);
        let mut reader: BoxedReader = Box::new(client);

        send_attach_preamble(&mut reader, &mut writer, INTENT_RECOVERY)
            .await
            .expect("preamble sent");

        let mut expected = protocol::encode_frame(MSG_ATTACH_INTENT, &[INTENT_RECOVERY]);
        expected.extend(protocol::encode_frame(
            MSG_AGENT_CAPABILITIES,
            &[CAP_HEARTBEAT | CAP_OUTPUT_CREDIT],
        ));
        assert_eq!(*writes.lock().unwrap(), vec![expected]);
    }

    /// #3917: a daemon that already wrote its refusal and then hung up
    /// (its bounded linger elapsed under load) makes our preamble write fail
    /// with a broken pipe. The refusal it sent is still readable and is the
    /// answer: report it as `OwnedByLivePeer`, not as an I/O error.
    #[tokio::test]
    async fn refusal_before_hangup_is_owned_by_live_peer_despite_broken_pipe() {
        let (client, mut daemon) = tokio::io::duplex(64 * 1024);
        protocol::write_frame_async(&mut daemon, MSG_ERROR, ERR_OWNED_BY_LIVE_PEER)
            .await
            .unwrap();
        drop(daemon);
        let (client_reader, client_writer) = tokio::io::split(client);
        let mut reader: BoxedReader = Box::new(client_reader);
        let mut writer: BoxedWriter = Box::new(client_writer);

        let err = send_attach_preamble(&mut reader, &mut writer, INTENT_RECOVERY)
            .await
            .expect_err("the daemon refused");
        assert!(
            err.downcast_ref::<OwnedByLivePeer>().is_some(),
            "expected OwnedByLivePeer, got: {err:#}"
        );
    }

    /// A daemon that hung up without answering still fails the connect with
    /// the write error (e.g. it died): only an actual refusal is a refusal.
    #[tokio::test]
    async fn hangup_without_refusal_keeps_the_write_error() {
        let (client, daemon) = tokio::io::duplex(64 * 1024);
        drop(daemon);
        let (client_reader, client_writer) = tokio::io::split(client);
        let mut reader: BoxedReader = Box::new(client_reader);
        let mut writer: BoxedWriter = Box::new(client_writer);

        let err = send_attach_preamble(&mut reader, &mut writer, INTENT_RECOVERY)
            .await
            .expect_err("the daemon is gone");
        assert!(err.downcast_ref::<OwnedByLivePeer>().is_none());
        let io = err
            .downcast_ref::<std::io::Error>()
            .expect("the original write error");
        assert_eq!(io.kind(), std::io::ErrorKind::BrokenPipe);
    }
}
