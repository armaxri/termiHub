//! [`SandboxedPlugin`]: the host's handle on one running
//! `termihub-plugin-runner` (#4182).
//!
//! Spawn → handshake (bounded by deadlines) → a reader thread that demultiplexes
//! runner frames onto sessions. The runner is an **untrusted peer**: every
//! frame is validated (length cap and known kind in the codec; direction, known
//! session id, log bounds here), and any violation kills the runner. Its
//! sessions then report not-alive; the host and every other plugin keep running.
//!
//! Each runner also gets a watchdog (#4184, [`super::watchdog`]) for hangs and
//! memory; a runner whose watchdog cannot start is not kept (#4335). Its
//! stderr is forwarded into the plugin's rate-limited log, and an allocation
//! failure reported there counts as out of memory only when the host's own
//! observations agree.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{sync_channel, Receiver};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use termihub_plugin_api::PluginError;
use termihub_plugin_runner::ipc::{
    ChannelStream, Configure, FrameReader, Message, ProtocolError, SandboxReport, Sender,
    PROTOCOL_VERSION,
};
use termihub_plugin_runner::loader::check_library_abi;
use termihub_plugin_runner::loader::LoadedPluginInfo;

use crate::connection::OutputSender;
use crate::plugin::log_rate_limit::PluginLogLimiter;
use crate::plugin::HostError;

use super::bridge::{BridgeDenial, BridgeGrant};
use super::exit::RunnerExitCause;
use super::handle::PluginRunnerConfig;
use super::peer::{ExitHook, Reply, SessionSlot, Shared};
use super::spawn::{spawn_runner, RunnerChild, RunnerSandbox, Spawned};
use super::writer::ChannelWriter;

/// How long the runner may take to say `Hello` after spawn.
const HELLO_TIMEOUT: Duration = Duration::from_secs(5);
/// How long the runner may take to load the plugin (digest, `dlopen`, init).
const LOAD_TIMEOUT: Duration = Duration::from_secs(15);

/// The handshake's deadlines (shortened by tests).
#[derive(Debug, Clone, Copy)]
struct Deadlines {
    /// For `Hello`.
    hello: Duration,
    /// For `SandboxReport` and for `Loaded`, each.
    load: Duration,
}

const DEADLINES: Deadlines = Deadlines {
    hello: HELLO_TIMEOUT,
    load: LOAD_TIMEOUT,
};
/// Deadline for a `Close` reply (the concept's 2 s close budget).
pub(super) const REQUEST_TIMEOUT: Duration = Duration::from_secs(2);
/// Deadline for a `CreateSession` reply. Generous: a plugin's
/// `create_backend` may legitimately connect to a device or a server first.
pub(super) const CREATE_TIMEOUT: Duration = Duration::from_secs(30);
/// How long a write to a stalled runner may block before it is killed.
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
/// How long the runner gets to exit after `Shutdown` before it is killed.
pub(super) const EXIT_TIMEOUT: Duration = Duration::from_secs(2);
/// How long a runner's startup took, measured from its spawn (#6688): what a
/// missed call deadline names, so a slow (re)spawn is told from a hang.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct StartupTimings {
    /// Until the runner said `Hello`.
    pub(super) hello: Option<Duration>,
    /// Until the plugin was `Loaded`.
    pub(super) loaded: Option<Duration>,
}

/// A running plugin runner, after a successful handshake.
pub struct SandboxedPlugin {
    info: LoadedPluginInfo,
    sandbox: SandboxReport,
    writer: Arc<ChannelWriter>,
    shared: Arc<Shared>,
    /// When the runner process was started.
    spawned_at: Instant,
    /// How long its handshake took.
    startup: StartupTimings,
    /// Outstanding [`RunnerClaim`]s: a runner handed to a session that has not
    /// registered yet is not idle, whatever its session count says (#6688).
    claims: AtomicUsize,
}

impl std::fmt::Debug for SandboxedPlugin {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SandboxedPlugin")
            .field("info", &self.info)
            .field("alive", &self.is_alive())
            .finish_non_exhaustive()
    }
}

impl SandboxedPlugin {
    /// Spawn `runner`, hand it `configure`, and wait (bounded) until the plugin
    /// is loaded. The runner's report is re-checked against this host's ABI and
    /// the manifest mirror (untrusted peer). Any failure kills the runner.
    pub(super) fn spawn(
        config: &PluginRunnerConfig,
        configure: &Configure,
        log_limiter: Arc<PluginLogLimiter>,
    ) -> Result<Arc<Self>, HostError> {
        let spawned_at = Instant::now();
        let Spawned {
            mut child,
            mut stream,
        } = spawn_runner(
            &config.runner_path,
            &configure.limits,
            configure.sandbox.as_ref().map(|policy| RunnerSandbox {
                plugin_id: &configure.plugin_id,
                policy,
            }),
        )?;
        let stderr = child.stderr.take();
        let pid = child.id();
        // Bridge sockets are duplicated into the runner through its process
        // handle (#4219); without a copy every connection is proxied.
        #[cfg(windows)]
        let runner_process = {
            use std::os::windows::io::AsHandle;
            child.as_handle().try_clone_to_owned().ok()
        };
        let shared = Shared::new(configure.plugin_id.clone(), Some(child), log_limiter);
        shared.set_output_rate_cap(config.output_rate_cap);
        // A failed allocation the runner reports on stderr is checked against
        // the host's own measurement of its memory (#4335).
        let (rss_limit, address_space_limit) = (
            config.watchdog.rss_limit,
            configure.limits.address_space_bytes,
        );
        shared.set_memory_probe(Box::new(move || {
            super::watchdog::memory_pressure(pid, rss_limit, address_space_limit)
        }));
        if let Some(stderr) = stderr {
            shared.expect_stderr();
            let forwarder = Arc::clone(&shared);
            let spawned = super::threads::spawn(
                format!("plugin-runner-stderr-{}", configure.plugin_id),
                move || forwarder.forward_stderr(stderr),
            );
            if let Err(e) = spawned {
                abandon(&shared);
                return Err(HostError::RunnerProtocol(format!("stderr thread: {e}")));
            }
        }
        let mut startup = StartupTimings::default();
        match handshake(&mut stream, configure, DEADLINES, spawned_at, &mut startup) {
            Ok((info, sandbox)) => {
                let _ = stream.set_read_timeout(None);
                let _ = stream.set_write_timeout(Some(WRITE_TIMEOUT));
                let reader = stream
                    .try_clone()
                    .map_err(|e| HostError::RunnerProtocol(format!("clone channel: {e}")))
                    .inspect_err(|_| abandon(&shared))?;
                let writer = ChannelWriter::for_channel(stream);
                #[cfg(windows)]
                let writer = writer.map(|w| match runner_process {
                    Some(process) => w.passing_into(process),
                    None => w,
                });
                let writer = writer
                    .map(Arc::new)
                    .map_err(|e| HostError::RunnerProtocol(format!("clone channel: {e}")))
                    .inspect_err(|_| abandon(&shared))?;
                // The bridge service answers requests from the reader thread on,
                // so it is wired up before that thread starts.
                shared.bridge.attach(
                    Arc::clone(&writer),
                    info.abi_version,
                    Arc::downgrade(&shared),
                );
                let reader_shared = Arc::clone(&shared);
                super::threads::spawn(
                    format!("plugin-runner-{}", configure.plugin_id),
                    move || {
                        reader_shared.read_loop(reader);
                    },
                )
                .map_err(|e| HostError::RunnerProtocol(format!("reader thread: {e}")))
                .inspect_err(|_| abandon(&shared))?;
                let plugin = Arc::new(Self {
                    info,
                    sandbox,
                    writer,
                    shared,
                    spawned_at,
                    startup,
                    claims: AtomicUsize::new(0),
                });
                // No plugin runs without hang detection and the memory kill
                // (#4335): a watchdog that cannot start ends the runner.
                if let Err(e) = super::watchdog::spawn(
                    Arc::downgrade(&plugin),
                    config.watchdog,
                    configure.limits.address_space_bytes,
                    &configure.plugin_id,
                ) {
                    abandon(&plugin.shared);
                    return Err(HostError::RunnerProtocol(format!("watchdog thread: {e}")));
                }
                Ok(plugin)
            }
            Err(err) => {
                let err = with_exit_code(err, &shared);
                abandon(&shared);
                Err(err)
            }
        }
    }

    /// Metadata the plugin reported at load (re-validated by the host).
    #[must_use]
    pub fn info(&self) -> &LoadedPluginInfo {
        &self.info
    }

    /// What OS confinement the runner reported before it loaded the plugin
    /// (#4186): the enforced layers, or empty when none was requested or this
    /// platform has none yet.
    #[must_use]
    pub fn sandbox_report(&self) -> &SandboxReport {
        &self.sandbox
    }

    /// Why the runner ended, once it did (or while the host is ending it).
    #[must_use]
    pub fn exit_cause(&self) -> Option<RunnerExitCause> {
        self.shared.exit_cause()
    }

    /// Whether the runner process exited cleanly (exit code 0, no signal),
    /// once it was reaped; `None` while it runs. A host stop records
    /// [`RunnerExitCause::Stopped`] however the process ended, so this is what
    /// tells a clean shutdown from a crash or hang during teardown (#4341).
    #[must_use]
    pub fn exited_cleanly(&self) -> Option<bool> {
        self.shared.exited_cleanly()
    }

    /// How long ago the runner was started, and how long its `Hello` and
    /// `Loaded` took (#6688): named in a missed call deadline's error.
    #[must_use]
    pub(super) fn startup_summary(&self) -> String {
        let at = |d: Option<Duration>| d.map_or_else(|| "?".to_owned(), |d| format!("{d:?}"));
        format!(
            "runner started {:?} ago, Hello after {}, Loaded after {}",
            self.spawned_at.elapsed(),
            at(self.startup.hello),
            at(self.startup.loaded)
        )
    }

    /// Hand this runner to a session that is about to register: until the
    /// returned claim drops it counts as busy, so the idle reaper leaves it
    /// alone (#6688). The idle clock restarts when the last claim drops.
    pub(super) fn claim(self: &Arc<Self>) -> RunnerClaim {
        self.claims.fetch_add(1, Ordering::SeqCst);
        RunnerClaim(Arc::clone(self))
    }

    /// Whether a [`RunnerClaim`] on this runner is outstanding.
    pub(super) fn is_claimed(&self) -> bool {
        self.claims.load(Ordering::SeqCst) > 0
    }

    /// Install the hook that receives the final exit cause (runs at once if
    /// the runner already ended).
    pub(super) fn set_exit_hook(&self, hook: ExitHook) {
        self.shared.set_exit_hook(hook);
    }

    /// The peer state (watchdog).
    pub(super) fn shared(&self) -> &Shared {
        &self.shared
    }

    /// Kill the runner for `cause` (a missed call deadline, …).
    pub(super) fn kill_for(&self, cause: RunnerExitCause) {
        self.shared.kill_for(cause);
    }

    /// Count a request with its own deadline as in flight until the guard
    /// drops: the hang verdict waits for it.
    pub(super) fn call_in_flight(&self) -> CallGuard<'_> {
        self.shared.calls_in_flight.fetch_add(1, Ordering::SeqCst);
        CallGuard(&self.shared)
    }

    /// Whether the runner is still running and talking.
    #[must_use]
    pub fn is_alive(&self) -> bool {
        !self.shared.dead.load(Ordering::SeqCst)
    }

    /// The runner's process id, while it runs (diagnostics and tests).
    #[must_use]
    pub fn pid(&self) -> Option<u32> {
        self.shared
            .child
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .map(RunnerChild::id)
    }

    /// Number of open sessions.
    #[must_use]
    pub fn session_count(&self) -> usize {
        self.shared
            .sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .len()
    }

    /// When the plugin last became session-free, if it is session-free now.
    pub(super) fn idle_since(&self) -> Option<Instant> {
        *self
            .shared
            .idle_since
            .lock()
            .unwrap_or_else(|e| e.into_inner())
    }

    /// Send one encoded message. A failed write (the runner is stalled past
    /// [`WRITE_TIMEOUT`] or gone) kills the runner.
    pub(super) fn send(&self, message: &Message) -> Result<(), PluginError> {
        let frame = message
            .encode()
            .map_err(|e| PluginError::Other(e.to_string()))?;
        self.send_encoded(&frame)
    }

    /// Send one already-encoded frame (the `Input` hot path).
    pub(super) fn send_encoded(&self, frame: &[u8]) -> Result<(), PluginError> {
        if !self.is_alive() {
            return Err(PluginError::NotAlive);
        }
        self.writer.write_frame(frame).map_err(|e| {
            if matches!(
                e.kind(),
                std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
            ) {
                // Stalled past the write timeout: it stopped reading.
                self.shared.kill_for(RunnerExitCause::NotResponding);
            } else {
                // The channel broke: the runner is gone or going. Its reader
                // thread classifies the exit; make sure it does end.
                self.shared.kill();
            }
            PluginError::NotAlive
        })
    }

    /// Register a new session slot and return its id plus the reply receiver.
    pub(super) fn register_session(
        &self,
        output: Arc<Mutex<Option<OutputSender>>>,
        alive: Arc<AtomicBool>,
    ) -> (u32, Receiver<Reply>) {
        let id = self.shared.next_session.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = sync_channel(1);
        let mut sessions = self
            .shared
            .sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        sessions.insert(
            id,
            SessionSlot {
                output,
                alive,
                reply: Some(tx),
            },
        );
        *self
            .shared
            .idle_since
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = None;
        (id, rx)
    }

    /// Serve session `id`'s capability bridge with `grant` (#4183). Called
    /// before `CreateSession`, since a plugin may use the bridge from inside
    /// `create_backend`.
    pub(super) fn grant_bridge(&self, id: u32, grant: BridgeGrant) {
        self.shared.bridge.open_session(id, grant);
    }

    /// The capability-bridge requests this runner's plugin was refused (oldest
    /// first, bounded) — what the UI phase turns into toasts.
    #[must_use]
    pub fn bridge_denials(&self) -> Vec<BridgeDenial> {
        self.shared.bridge.denials()
    }

    /// Bridge connections currently handed to the plugin.
    #[must_use]
    pub fn bridge_connections(&self) -> usize {
        self.shared.bridge.open_connections()
    }

    /// Bridge connections whose socket was handed to the runner itself
    /// (`SCM_RIGHTS` on Unix, `DuplicateHandle` on Windows) rather than
    /// proxied, since the runner started.
    #[must_use]
    pub fn bridge_handles_passed(&self) -> u64 {
        self.shared.bridge.handles_passed()
    }

    /// Relay every new bridge connection through the host (`StreamData`)
    /// instead of passing the socket — the fallback path, forced for tests.
    #[doc(hidden)]
    pub fn force_stream_proxy(&self, on: bool) {
        self.shared.bridge.set_force_proxy(on);
    }

    /// Arm a reply waiter on an existing session (for `Close`).
    pub(super) fn expect_reply(&self, id: u32) -> Option<Receiver<Reply>> {
        let mut sessions = self
            .shared
            .sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let slot = sessions.get_mut(&id)?;
        let (tx, rx) = sync_channel(1);
        slot.reply = Some(tx);
        Some(rx)
    }

    /// Arm a reply waiter on session `id` unless one is already waiting (an
    /// in-flight `CreateSession`); `None` then, or when there is no session.
    fn expect_reply_unless_pending(&self, id: u32) -> Option<Receiver<Reply>> {
        let mut sessions = self
            .shared
            .sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let slot = sessions.get_mut(&id)?;
        if slot.reply.is_some() {
            return None;
        }
        let (tx, rx) = sync_channel(1);
        slot.reply = Some(tx);
        Some(rx)
    }

    /// Forget a session (closed, failed or timed out). Late frames for it are
    /// ignored from now on.
    pub(super) fn retire_session(&self, id: u32) {
        self.shared.retire(id);
    }

    /// Wind the runner down within bounded time: cancel everything, `Close`
    /// every session, `Shutdown`, then kill whatever is still running. The
    /// host never waits on a plugin without a deadline.
    pub fn shutdown(&self) {
        // Whatever happens from here on is the host's doing, not a crash
        // (unless the runner already ended with a recorded cause).
        self.shared.set_pending_cause(RunnerExitCause::Stopped);
        if self.is_alive() {
            let _ = self.send(&Message::Cancel(termihub_plugin_runner::ipc::Cancel {
                session_id: None,
            }));
            let ids: Vec<u32> = self
                .shared
                .sessions
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .keys()
                .copied()
                .collect();
            let deadline = Instant::now() + REQUEST_TIMEOUT;
            let waits: Vec<_> = ids
                .into_iter()
                .filter_map(|id| {
                    // A session whose `CreateSession` is still in flight keeps
                    // its own waiter: replacing it would make that create see
                    // a vanished reply instead of the runner ending (#6688).
                    let rx = self.expect_reply_unless_pending(id);
                    let sent =
                        self.send(&Message::Close(termihub_plugin_runner::ipc::SessionRef {
                            session_id: id,
                        }));
                    let rx = rx?;
                    sent.ok()?;
                    Some(rx)
                })
                .collect();
            for rx in waits {
                let left = deadline.saturating_duration_since(Instant::now());
                let _ = rx.recv_timeout(left);
            }
            let _ = self.send(&Message::Shutdown);
        }
        self.shared.reap(EXIT_TIMEOUT);
    }
}

impl Drop for SandboxedPlugin {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// A runner handed out by `SandboxedPluginHandle::acquire` to a session that
/// has not registered yet (see [`SandboxedPlugin::claim`]). Dropping it
/// releases the claim; a runner left session-free starts its idle time then.
pub(crate) struct RunnerClaim(Arc<SandboxedPlugin>);

impl RunnerClaim {
    /// The claimed runner.
    pub(crate) fn plugin(&self) -> &Arc<SandboxedPlugin> {
        &self.0
    }
}

impl Drop for RunnerClaim {
    fn drop(&mut self) {
        let plugin = &self.0;
        // Held across the decrement so a session registering or retiring at
        // the same time sees a consistent idle clock.
        let sessions = plugin
            .shared
            .sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let left = plugin.claims.fetch_sub(1, Ordering::SeqCst) - 1;
        if left == 0 && sessions.is_empty() {
            *plugin
                .shared
                .idle_since
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
        }
    }
}

/// Marks a request with its own deadline as in flight (see
/// [`SandboxedPlugin::call_in_flight`]).
pub(super) struct CallGuard<'a>(&'a Shared);

impl Drop for CallGuard<'_> {
    fn drop(&mut self) {
        self.0.calls_in_flight.fetch_sub(1, Ordering::SeqCst);
    }
}

/// End a runner the host gave up on during startup: kill it and reap it, so
/// no process (or zombie) is left behind. Not a crash: the caller returns the
/// reason as its error.
fn abandon(shared: &Shared) {
    shared.set_pending_cause(RunnerExitCause::Stopped);
    shared.kill();
    shared.reap(EXIT_TIMEOUT);
}

/// Run the startup sequence on the calling thread, bounded by `deadlines`.
///
/// The runner is untrusted (and the plugin's init code has run in it by the
/// time `Loaded` arrives), so every frame is checked here: the protocol
/// version, a `SandboxReport` before anything else (judged against a requested
/// policy), and the ABI gate + manifest mirror on `Loaded`. The caller kills
/// the runner on any `Err`.
fn handshake<S: ChannelStream>(
    stream: &mut S,
    configure: &Configure,
    deadlines: Deadlines,
    started: Instant,
    timings: &mut StartupTimings,
) -> Result<(LoadedPluginInfo, SandboxReport), HostError> {
    let protocol = |what: &str| HostError::RunnerProtocol(what.to_owned());
    match next_frame(stream, deadlines.hello, "Hello")? {
        Message::Hello(hello) if hello.protocol_version == PROTOCOL_VERSION => {
            timings.hello = Some(started.elapsed());
        }
        Message::Hello(hello) => {
            return Err(protocol(&format!(
                "runner speaks protocol {}, the host speaks {PROTOCOL_VERSION}",
                hello.protocol_version
            )))
        }
        other => return Err(protocol(&format!("expected Hello, got {:?}", other.kind()))),
    }
    let frame = Message::Configure(configure.clone())
        .encode()
        .map_err(|e| protocol(&e.to_string()))?;
    stream
        .write_all(&frame)
        .map_err(|e| protocol(&format!("sending Configure: {e}")))?;
    let sandbox = match next_frame(stream, deadlines.load, "SandboxReport")? {
        // A requested sandbox must be in force before the plugin is mapped;
        // the caller kills the runner on `Err`, so it never loads (#4186).
        Message::SandboxReport(report) => {
            if configure.sandbox.is_some() {
                super::policy::check_report(&report, configure.accept_reduced_isolation)?;
            }
            report
        }
        other => {
            return Err(protocol(&format!(
                "expected SandboxReport, got {:?}",
                other.kind()
            )))
        }
    };
    match next_frame(stream, deadlines.load, "Loaded")? {
        Message::Loaded(loaded) => {
            timings.loaded = Some(started.elapsed());
            let info = loaded.into_info();
            // Re-apply the ABI gate + manifest mirror host-side: the runner ran
            // them, but the host does not take an untrusted peer's word for it.
            check_library_abi(
                info.abi_version,
                termihub_plugin_api::CURRENT_PLUGIN_ABI_VERSION,
                configure.manifest_api_version.as_deref(),
            )?;
            Ok((info, sandbox))
        }
        Message::LoadFailed(failed) => Err(HostError::RunnerLoad {
            incompatible: failed.incompatible,
            message: failed.message,
        }),
        other => Err(protocol(&format!(
            "expected Loaded, got {:?}",
            other.kind()
        ))),
    }
}

/// Name the runner's exit code (also in hex: a Windows `NTSTATUS` such as
/// `0xc0000142` says why a process died before its `main`) in a "the runner
/// exited" error, so an early death is diagnosable.
fn with_exit_code(err: HostError, shared: &Shared) -> HostError {
    match err {
        HostError::RunnerProtocol(message) if message.contains("the runner exited") => {
            match shared.exit_code_within(Duration::from_millis(500)) {
                Some(code) => HostError::RunnerProtocol(format!(
                    "{message} (exit code {code}, {:#010x})",
                    code as u32
                )),
                None => HostError::RunnerProtocol(message),
            }
        }
        other => other,
    }
}

/// Read the next runner frame within `timeout` (`waiting_for` names it in
/// errors).
fn next_frame<S: ChannelStream>(
    stream: &mut S,
    timeout: Duration,
    waiting_for: &str,
) -> Result<Message, HostError> {
    // macOS (XNU `sosetopt`) refuses socket options with EINVAL once both
    // directions are shut down, which is what a peer that already exited
    // leaves behind (#4786). Such a socket can no longer block, so the read
    // below still runs: it drains anything the runner sent and then reports
    // end of stream — the defined "the runner exited" error. Any other
    // failure to arm the deadline is refused, since the read would be unbounded.
    if let Err(e) = stream.set_read_timeout(Some(timeout)) {
        if e.kind() != std::io::ErrorKind::InvalidInput {
            return Err(HostError::RunnerProtocol(format!(
                "waiting for {waiting_for}: {e}"
            )));
        }
    }
    match FrameReader::new(&mut *stream).read_frame() {
        Ok(Some(frame)) => Message::decode_from_peer(frame, Sender::Host)
            .map_err(|e| HostError::RunnerProtocol(format!("waiting for {waiting_for}: {e}"))),
        Ok(None) => Err(HostError::RunnerProtocol(format!(
            "the runner exited while the host was waiting for {waiting_for}"
        ))),
        Err(ProtocolError::Io(e))
            if matches!(
                e.kind(),
                std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
            ) =>
        {
            Err(HostError::RunnerProtocol(format!(
                "timed out waiting for {waiting_for}"
            )))
        }
        Err(e) => Err(HostError::RunnerProtocol(format!(
            "waiting for {waiting_for}: {e}"
        ))),
    }
}

#[cfg(test)]
#[path = "client_tests.rs"]
mod tests;
