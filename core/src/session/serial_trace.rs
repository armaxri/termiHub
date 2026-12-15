//! First-bytes tracing for serial sessions (#7440).
//!
//! An agent-hosted serial session crosses four hops: the core serial backend
//! (the port's file descriptor), the agent's session daemon (ring buffer and
//! attached worker), the agent worker (JSON-RPC to the desktop) and the desktop
//! (`send_input` and the agent's output). When the first bytes typed into a
//! fresh session never come back, a trace of what each hop saw at the start of
//! the session tells which hop lost them.
//!
//! Each hop records, per serial session and per [`TracePoint`], the first
//! [`MAX_TRACED_BYTES`] bytes in at most [`MAX_TRACED_CHUNKS`] chunks during the
//! first [`TRACE_WINDOW`] after the session opened, as one `debug` event per
//! chunk on the [`SERIAL_TRACE_TARGET`] target: the point, its direction, the
//! session, the time since the session opened, the chunk's offset and length,
//! and the bytes escaped (printable ASCII as is, everything else `\xNN`).
//!
//! # Off unless asked for by name
//!
//! Serial input can carry passwords (a console login typed right after the
//! port opens). So the trace runs only when a filter enables
//! [`SERIAL_TRACE_TARGET`] at `debug` **by name** on top of a quieter default,
//! for example `info,serial_trace=debug`. A blanket `debug` (the Settings log
//! level, `TERMIHUB_FILE_LOG=debug`) does not turn it on: [`trace_enabled`]
//! also asks whether an unrelated probe target is enabled at `debug`, and treats
//! a yes as a blanket level. When the trace is off, [`SerialTrace::begin`]
//! returns `None` and every hop holds no trace at all; [`TraceRegistry`] stays
//! empty and answers from one atomic load.
//!
//! See `docs/architecture/agent.md` → "Serial first-bytes trace" for the switch per
//! process and where each record lands.

use std::collections::VecDeque;
use std::fmt::Write as _;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// The `tracing` target every first-bytes record is logged under.
///
/// Deliberately not under `termihub`: the desktop's in-memory log keeps
/// `termihub=debug`, which would enable any `termihub::…` target.
pub const SERIAL_TRACE_TARGET: &str = "serial_trace";

/// A target nothing names. Enabled at `debug` only by a blanket level, which
/// must not switch the trace on (see the module docs).
const BLANKET_PROBE_TARGET: &str = "blanket_debug_probe";

/// Most bytes shown per session and trace point.
pub const MAX_TRACED_BYTES: usize = 128;

/// Most records per session and trace point (bounds the lines when bytes
/// arrive one at a time).
pub const MAX_TRACED_CHUNKS: u32 = 16;

/// How long after a session opened its bytes are traced.
pub const TRACE_WINDOW: Duration = Duration::from_secs(3);

/// Most sessions a [`TraceRegistry`] follows at once; the oldest is dropped.
const MAX_REGISTRY_SESSIONS: usize = 32;

/// When the core backend reads the tty's queues after a traced write (#7509).
///
/// Bytes still unsent long after a write sit in the host's output queue;
/// unread bytes with no `core.port_read` mean the reader is not reading; both
/// empty with no `core.port_read` mean the bytes left the host and nothing came
/// back to the tty, i.e. the loss is below termiHub.
pub const QUEUE_CHECKS_AFTER_WRITE: [Duration; 3] = [
    Duration::from_millis(20),
    Duration::from_millis(250),
    Duration::from_millis(1000),
];

/// Bytes waiting in a tty's queues (#7509).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TtyQueueDepths {
    /// Received by the tty, not read yet (`FIONREAD`).
    pub unread: u32,
    /// Written, not sent by the driver yet (`TIOCOUTQ`).
    pub unsent: u32,
}

/// Where on the path a chunk of serial bytes was seen.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TracePoint {
    /// Core backend: written to the port's file descriptor.
    PortWrite,
    /// Core backend: read from the port's file descriptor.
    PortRead,
    /// Agent daemon: input received from the attached worker.
    DaemonInput,
    /// Agent daemon: backend output pushed to the ring buffer.
    DaemonOutput,
    /// Agent daemon: backend output forwarded live to the attached worker.
    DaemonLive,
    /// Agent daemon: ring buffer replayed to a worker that attached.
    DaemonReplay,
    /// Agent worker: input forwarded to the daemon.
    WorkerInput,
    /// Agent worker: live output forwarded to the desktop.
    WorkerOutput,
    /// Agent worker: a replay forwarded to the desktop.
    WorkerReplay,
    /// Desktop: `send_input` queued to the agent.
    DesktopInput,
    /// Desktop: input dropped because the agent transport is reconnecting.
    DesktopInputDropped,
    /// Desktop: output received from the agent and routed to the session.
    DesktopOutput,
    /// Desktop: output received from the agent with no route for the session.
    DesktopOutputUnrouted,
    /// Desktop: output handed to the session's output pump.
    DesktopPump,
}

impl TracePoint {
    /// Number of trace points.
    const COUNT: usize = 14;

    /// The point's name in the trace.
    pub fn name(self) -> &'static str {
        match self {
            Self::PortWrite => "core.port_write",
            Self::PortRead => "core.port_read",
            Self::DaemonInput => "daemon.input",
            Self::DaemonOutput => "daemon.output",
            Self::DaemonLive => "daemon.live",
            Self::DaemonReplay => "daemon.replay",
            Self::WorkerInput => "worker.input",
            Self::WorkerOutput => "worker.output",
            Self::WorkerReplay => "worker.replay",
            Self::DesktopInput => "desktop.input",
            Self::DesktopInputDropped => "desktop.input_dropped",
            Self::DesktopOutput => "desktop.output",
            Self::DesktopOutputUnrouted => "desktop.output_unrouted",
            Self::DesktopPump => "desktop.pump",
        }
    }

    /// `in` for bytes on their way to the port, `out` for bytes from it.
    pub fn direction(self) -> &'static str {
        match self {
            Self::PortWrite
            | Self::DaemonInput
            | Self::WorkerInput
            | Self::DesktopInput
            | Self::DesktopInputDropped => "in",
            _ => "out",
        }
    }

    fn index(self) -> usize {
        self as usize
    }
}

/// Whether the trace is asked for: [`SERIAL_TRACE_TARGET`] enabled at `debug`,
/// and not just by a blanket `debug` level (see the module docs).
pub fn trace_enabled() -> bool {
    tracing::enabled!(target: SERIAL_TRACE_TARGET, tracing::Level::DEBUG)
        && !tracing::enabled!(target: BLANKET_PROBE_TARGET, tracing::Level::DEBUG)
}

/// Whether the filter `directive` asks for the trace by name: its last
/// directive for exactly [`SERIAL_TRACE_TARGET`] is at `debug` or `trace`, e.g.
/// `info,serial_trace=debug`.
///
/// For a process whose filter is layered: the desktop's global filter must
/// let the target through when its file sink asks for it, or the per-layer
/// file filter never sees a record (#7440).
pub fn directive_requests_trace(directive: &str) -> bool {
    directive
        .split(',')
        .filter_map(|d| d.trim().split_once('='))
        .rfind(|(target, _)| target.trim() == SERIAL_TRACE_TARGET)
        .is_some_and(|(_, level)| {
            let level = level.trim();
            level.eq_ignore_ascii_case("debug") || level.eq_ignore_ascii_case("trace")
        })
}

/// `data` escaped for a log line: printable ASCII as is, `\\`, `\r`, `\n`,
/// `\t`, everything else as `\xNN`.
pub fn escape_bytes(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len());
    for &b in data {
        match b {
            b'\\' => out.push_str("\\\\"),
            b'\r' => out.push_str("\\r"),
            b'\n' => out.push_str("\\n"),
            b'\t' => out.push_str("\\t"),
            0x20..=0x7e => out.push(char::from(b)),
            _ => {
                let _ = write!(out, "\\x{b:02x}");
            }
        }
    }
    out
}

/// What one trace point has seen and shown so far.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Budget {
    /// Bytes seen at this point, shown or not.
    seen: u64,
    /// Bytes shown.
    shown: usize,
    /// Records written.
    chunks: u32,
}

/// The part of a chunk to show.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Take {
    /// Bytes seen at this point before the chunk.
    pub offset: u64,
    /// How many of the chunk's first bytes to show.
    pub show: usize,
}

impl Budget {
    /// Account a chunk of `len` bytes seen `elapsed` after the session opened;
    /// `Some` when it is to be logged, with how much of it to show.
    pub(crate) fn take(&mut self, len: usize, elapsed: Duration) -> Option<Take> {
        let offset = self.seen;
        self.seen = self.seen.saturating_add(len as u64);
        if elapsed > TRACE_WINDOW
            || self.chunks >= MAX_TRACED_CHUNKS
            || self.shown >= MAX_TRACED_BYTES
        {
            return None;
        }
        let show = len.min(MAX_TRACED_BYTES - self.shown);
        self.shown += show;
        self.chunks += 1;
        Some(Take { offset, show })
    }
}

/// The first-bytes trace of one serial session at one hop.
#[derive(Debug)]
pub struct SerialTrace {
    session: String,
    /// When the window opened; moved to now by [`restart`](Self::restart).
    start: Mutex<Instant>,
    /// Set once the window is over, so a late record costs one atomic load.
    closed: AtomicBool,
    budgets: Mutex<[Budget; TracePoint::COUNT]>,
}

impl SerialTrace {
    /// Start tracing `session` now, or `None` when the trace is off.
    pub fn begin(session: impl Into<String>) -> Option<Arc<Self>> {
        trace_enabled().then(|| Arc::new(Self::new(session.into(), Instant::now())))
    }

    pub(crate) fn new(session: String, start: Instant) -> Self {
        Self {
            session,
            start: Mutex::new(start),
            closed: AtomicBool::new(false),
            budgets: Mutex::new([Budget::default(); TracePoint::COUNT]),
        }
    }

    /// The session this trace follows.
    pub fn session(&self) -> &str {
        &self.session
    }

    /// Whether the trace window is over.
    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Relaxed) || self.elapsed() > TRACE_WINDOW
    }

    /// Time since the window opened.
    fn elapsed(&self) -> Duration {
        self.start
            .lock()
            .map(|start| start.elapsed())
            .unwrap_or(Duration::MAX)
    }

    /// Open a fresh window now, with fresh budgets (#7509): a port reopened in
    /// place starts its first bytes over, and a hop that keeps its trace for
    /// the whole session would otherwise trace nothing after the reopen.
    pub fn restart(&self) {
        let (Ok(mut start), Ok(mut budgets)) = (self.start.lock(), self.budgets.lock()) else {
            return;
        };
        *start = Instant::now();
        *budgets = [Budget::default(); TracePoint::COUNT];
        self.closed.store(false, Ordering::Relaxed);
    }

    /// Log a one-off step of the session's port while the window is open
    /// (#7509): `what` names it, `queues` are the tty's queue depths at that
    /// moment when the platform tells them.
    pub fn note(&self, what: &'static str, queues: Option<TtyQueueDepths>) {
        let elapsed = self.elapsed();
        if elapsed > TRACE_WINDOW {
            return;
        }
        self.note_at(what, elapsed, queues);
    }

    /// Log `queues` `after` a write that was traced (#7509), even when the
    /// window closed in between: each traced write logs at most
    /// [`QUEUE_CHECKS_AFTER_WRITE`]`.len()` of these.
    pub fn note_after_write(&self, after: Duration, queues: Option<TtyQueueDepths>) {
        let what = "core.queues_after_write";
        tracing::debug!(
            target: SERIAL_TRACE_TARGET,
            point = what,
            session = %self.session,
            t_ms = self.elapsed().as_millis() as u64,
            after_write_ms = after.as_millis() as u64,
            unread = queues.map(|q| q.unread),
            unsent = queues.map(|q| q.unsent),
            "serial port step"
        );
    }

    fn note_at(&self, what: &'static str, elapsed: Duration, queues: Option<TtyQueueDepths>) {
        tracing::debug!(
            target: SERIAL_TRACE_TARGET,
            point = what,
            session = %self.session,
            t_ms = elapsed.as_millis() as u64,
            unread = queues.map(|q| q.unread),
            unsent = queues.map(|q| q.unsent),
            "serial port step"
        );
    }

    /// Record `data` seen at `point`; `true` when it was logged.
    pub fn record(&self, point: TracePoint, data: &[u8]) -> bool {
        let elapsed = self.elapsed();
        let Some(take) = self.take(point, data.len(), elapsed) else {
            return false;
        };
        tracing::debug!(
            target: SERIAL_TRACE_TARGET,
            point = point.name(),
            dir = point.direction(),
            session = %self.session,
            t_ms = elapsed.as_millis() as u64,
            offset = take.offset,
            len = data.len(),
            shown = take.show,
            bytes = %escape_bytes(&data[..take.show]),
            "serial first bytes"
        );
        true
    }

    /// Account the chunk; `None` when it is not to be logged.
    pub(crate) fn take(&self, point: TracePoint, len: usize, elapsed: Duration) -> Option<Take> {
        if self.closed.load(Ordering::Relaxed) {
            return None;
        }
        if elapsed > TRACE_WINDOW {
            self.closed.store(true, Ordering::Relaxed);
            return None;
        }
        let mut budgets = self.budgets.lock().ok()?;
        budgets[point.index()].take(len, elapsed)
    }
}

/// Serial sessions traced by id, for a hop that sees several sessions on one
/// path (the agent worker, the desktop) and learns at creation which are
/// serial.
///
/// Empty while the trace is off: [`begin`](Self::begin) adds nothing then, and
/// [`record`](Self::record) returns after one atomic load. Bounded: sessions
/// whose window is over are pruned, and at most 32 are kept.
#[derive(Debug, Default)]
pub struct TraceRegistry {
    any: AtomicBool,
    sessions: Mutex<VecDeque<Arc<SerialTrace>>>,
}

impl TraceRegistry {
    /// An empty registry.
    pub const fn new() -> Self {
        Self {
            any: AtomicBool::new(false),
            sessions: Mutex::new(VecDeque::new()),
        }
    }

    /// Start tracing `session` now (restarting it if it was traced), when the
    /// trace is on.
    pub fn begin(&self, session: &str) -> Option<Arc<SerialTrace>> {
        let trace = SerialTrace::begin(session)?;
        self.insert(trace.clone());
        Some(trace)
    }

    pub(crate) fn insert(&self, trace: Arc<SerialTrace>) {
        let Ok(mut sessions) = self.sessions.lock() else {
            return;
        };
        sessions.retain(|t| t.session != trace.session && !t.is_closed());
        sessions.push_back(trace);
        while sessions.len() > MAX_REGISTRY_SESSIONS {
            sessions.pop_front();
        }
        self.any.store(true, Ordering::Relaxed);
    }

    /// The trace of `session`, if it is traced and its window is still open.
    pub fn get(&self, session: &str) -> Option<Arc<SerialTrace>> {
        if !self.any.load(Ordering::Relaxed) {
            return None;
        }
        let mut sessions = self.sessions.lock().ok()?;
        sessions.retain(|t| !t.is_closed());
        if sessions.is_empty() {
            self.any.store(false, Ordering::Relaxed);
            return None;
        }
        sessions.iter().find(|t| t.session == session).cloned()
    }

    /// Record `data` seen at `point` for `session`, if it is traced.
    pub fn record(&self, session: &str, point: TracePoint, data: &[u8]) {
        if let Some(trace) = self.get(session) {
            trace.record(point, data);
        }
    }

    /// How many sessions are followed.
    pub fn len(&self) -> usize {
        self.sessions.lock().map(|s| s.len()).unwrap_or(0)
    }

    /// Whether no session is followed.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// The process-wide registry the agent worker and the desktop use.
pub fn sessions() -> &'static TraceRegistry {
    static SESSIONS: TraceRegistry = TraceRegistry::new();
    &SESSIONS
}

#[cfg(test)]
#[path = "serial_trace_tests.rs"]
mod tests;
