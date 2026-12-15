//! Sending on an SSH channel without ever stalling its reading (#7294).
//!
//! russh hands a channel's incoming messages to a bounded queue (100 by
//! default) and its connection task **waits** for room there before it reads
//! on. The same task takes every outgoing message from a second bounded queue
//! (10), and it only sends a WINDOW_ADJUST once it has read. So a task that
//! awaits a send on a channel while it reads nothing from that channel can
//! hang the whole connection: the server's output (the echo of what was
//! typed) fills the incoming queue, the connection task waits for room in it,
//! the outgoing queue fills, and the send waits for good. Behind a jump host
//! the parked connection stops reading its gateway channel too, and every
//! session on that gateway freezes.
//!
//! The 12-10 fix read while a send waited, but only up to a fixed number of
//! messages, which raised the threshold instead of removing the hang: a large
//! paste into an echoing program still crossed it.
//!
//! A channel task now never awaits a send inline. It starts the send as a
//! [`PendingSend`], which it polls as one arm of its `select!` next to the
//! channel's incoming side, so the channel is read the whole time the send
//! waits. Only one send is in flight at a time and the task takes the next
//! input only once it has finished: the backpressure lands on the input
//! queue (an [`InputGauge`] for a shell, the agent's data budget for the agent
//! I/O task), never on the reading.

use std::collections::VecDeque;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

/// The one send a channel task has in flight, polled beside the channel's
/// incoming side instead of awaited on its own.
///
/// [`finished`](Self::finished) is cancel-safe: a `select!` that picks another
/// arm leaves the send where it was, and the next call goes on with it.
pub struct PendingSend<T> {
    send: Option<Pin<Box<dyn Future<Output = T> + Send>>>,
}

impl<T> Default for PendingSend<T> {
    fn default() -> Self {
        Self { send: None }
    }
}

impl<T> std::fmt::Debug for PendingSend<T> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PendingSend")
            .field("idle", &self.is_idle())
            .finish()
    }
}

impl<T> PendingSend<T> {
    /// No send in flight.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Whether no send is in flight, so the task may take its next input.
    #[must_use]
    pub fn is_idle(&self) -> bool {
        self.send.is_none()
    }

    /// Start `send`. It runs only while [`finished`](Self::finished) is polled.
    /// A send still in flight is dropped, which callers avoid by starting one
    /// only while [`is_idle`](Self::is_idle).
    pub fn start(&mut self, send: impl Future<Output = T> + Send + 'static) {
        debug_assert!(self.send.is_none(), "a send is already in flight");
        self.send = Some(Box::pin(send));
    }

    /// Drop the send in flight, if any (the channel is going away).
    pub fn cancel(&mut self) {
        self.send = None;
    }

    /// The result of the send in flight, once it has finished; never resolves
    /// while idle.
    pub async fn finished(&mut self) -> T {
        match self.send.as_mut() {
            Some(send) => {
                let result = send.await;
                self.send = None;
                result
            }
            None => std::future::pending().await,
        }
    }
}

/// The most input bytes a shell session queues before it refuses more
/// (#7294): a host that takes no input while the user keeps pasting must not
/// grow memory without bound. A single write larger than this is still taken
/// when nothing else is queued, so any one paste goes through.
pub const INPUT_QUEUE_MAX_BYTES: usize = 4 * 1024 * 1024;

/// Counts the input bytes queued for one shell channel, so the writer can
/// refuse more once [`INPUT_QUEUE_MAX_BYTES`] are waiting and say so, instead
/// of queueing without bound or dropping input silently.
#[derive(Debug, Clone)]
pub struct InputGauge {
    queued: Arc<AtomicUsize>,
    max: usize,
}

impl InputGauge {
    /// A gauge that admits up to `max` queued bytes.
    #[must_use]
    pub fn new(max: usize) -> Self {
        Self {
            queued: Arc::new(AtomicUsize::new(0)),
            max,
        }
    }

    /// Count `len` more queued bytes, unless that would pass the limit while
    /// other input is still queued. Returns whether the bytes were admitted.
    pub fn try_admit(&self, len: usize) -> bool {
        self.queued
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |queued| {
                if queued > 0 && queued.saturating_add(len) > self.max {
                    None
                } else {
                    Some(queued.saturating_add(len))
                }
            })
            .is_ok()
    }

    /// Stop counting `len` bytes the channel task has taken off the queue.
    pub fn release(&self, len: usize) {
        let _ = self
            .queued
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |queued| {
                Some(queued.saturating_sub(len))
            });
    }

    /// Bytes queued now.
    #[must_use]
    pub fn queued(&self) -> usize {
        self.queued.load(Ordering::Acquire)
    }
}

// ── Shell channel sends ──────────────────────────────────────────

/// Something the channel task sends, one at a time and in order (#7294).
pub(super) enum Outgoing {
    /// A session setup line typed before the shell is up.
    Setup(&'static str, Vec<u8>),
    /// Setup or user input the gate held and has now released.
    Released(Vec<u8>),
    /// The user's input.
    User(Vec<u8>),
    /// A window change.
    Resize(u32, u32),
    /// The resize nudge behind a window change (#6364).
    Nudge(&'static [u8]),
}

/// What a send was, for its failure.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum SendKind {
    Setup(&'static str),
    Write,
    Resize,
    Nudge,
}

impl SendKind {
    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Setup(_) => "setup",
            Self::Write => "write",
            Self::Resize => "resize",
            Self::Nudge => "resize nudge",
        }
    }
}

impl Outgoing {
    pub(super) fn kind(&self) -> SendKind {
        match self {
            Self::Setup(what, _) => SendKind::Setup(what),
            Self::Released(_) | Self::User(_) => SendKind::Write,
            Self::Resize(..) => SendKind::Resize,
            Self::Nudge(_) => SendKind::Nudge,
        }
    }

    /// The `setup_trace` label of the send.
    pub(super) fn trace(&self) -> &'static str {
        match self {
            Self::Setup(..) => "send (ungated setup)",
            Self::Released(_) => "send (gate burst)",
            Self::User(_) => "send (user)",
            Self::Resize(..) => "send (resize)",
            Self::Nudge(_) => "send (resize nudge)",
        }
    }

    pub(super) fn bytes(&self) -> &[u8] {
        match self {
            Self::Setup(_, data) | Self::Released(data) | Self::User(data) => data,
            Self::Nudge(data) => data,
            Self::Resize(..) => &[],
        }
    }

    pub(super) async fn send(
        self,
        tx: &russh::ChannelWriteHalf<russh::client::Msg>,
    ) -> Result<(), russh::Error> {
        match self {
            Self::Setup(_, data) | Self::Released(data) | Self::User(data) => {
                tx.data(&data[..]).await
            }
            Self::Nudge(data) => tx.data(data).await,
            Self::Resize(cols, rows) => tx.window_change(cols, rows, 0, 0).await,
        }
    }
}

/// Hand `chunk` to the reader thread, or queue it behind output already
/// waiting for room (#7294). `false` once the reader is gone.
pub(super) fn hand_over(
    data_tx: &tokio::sync::mpsc::Sender<Vec<u8>>,
    backlog: &mut VecDeque<Vec<u8>>,
    chunk: Vec<u8>,
) -> bool {
    if !backlog.is_empty() {
        backlog.push_back(chunk);
        return true;
    }
    match data_tx.try_send(chunk) {
        Ok(()) => true,
        Err(tokio::sync::mpsc::error::TrySendError::Full(chunk)) => {
            backlog.push_back(chunk);
            true
        }
        Err(tokio::sync::mpsc::error::TrySendError::Closed(_)) => false,
    }
}

/// How long a local close waits for its EOF to go out.
const EOF_GRACE: Duration = Duration::from_secs(2);

/// Send the channel's EOF on a local close, reading (and dropping) what
/// arrives meanwhile so the send cannot wait on a full channel (#7294).
pub(super) async fn send_eof_while_reading(
    tx: &russh::ChannelWriteHalf<russh::client::Msg>,
    rx: &mut russh::ChannelReadHalf,
) {
    let _ = tokio::time::timeout(EOF_GRACE, async {
        let eof = tx.eof();
        tokio::pin!(eof);
        let mut open = true;
        loop {
            tokio::select! {
                biased;
                _ = &mut eof => return,
                msg = rx.wait(), if open => open = msg.is_some(),
            }
        }
    })
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_pending_send_finishes_with_its_result_and_goes_idle() {
        let mut pending = PendingSend::new();
        assert!(pending.is_idle());
        pending.start(async { 7 });
        assert!(!pending.is_idle());
        assert_eq!(pending.finished().await, 7);
        assert!(pending.is_idle());
    }

    #[tokio::test]
    async fn an_idle_pending_send_never_finishes() {
        let mut pending: PendingSend<()> = PendingSend::new();
        let waited =
            tokio::time::timeout(std::time::Duration::from_millis(20), pending.finished()).await;
        assert!(waited.is_err());
    }

    #[tokio::test]
    async fn a_select_that_picks_another_arm_keeps_the_send() {
        let (tx, rx) = tokio::sync::oneshot::channel::<u8>();
        let mut pending = PendingSend::new();
        pending.start(async move { rx.await.unwrap_or(0) });
        tokio::select! {
            _ = pending.finished() => panic!("finished before its value was sent"),
            () = tokio::task::yield_now() => {}
        }
        assert!(!pending.is_idle());
        tx.send(3).unwrap();
        assert_eq!(pending.finished().await, 3);
    }

    #[test]
    fn the_gauge_refuses_past_its_limit_while_input_is_queued() {
        let gauge = InputGauge::new(10);
        assert!(gauge.try_admit(6));
        assert!(!gauge.try_admit(5), "11 bytes queued past a limit of 10");
        assert!(gauge.try_admit(4));
        assert_eq!(gauge.queued(), 10);
        gauge.release(6);
        assert!(gauge.try_admit(5));
    }

    #[test]
    fn the_gauge_takes_one_oversized_write_when_empty() {
        let gauge = InputGauge::new(10);
        assert!(gauge.try_admit(100));
        assert!(!gauge.try_admit(1));
        gauge.release(100);
        assert_eq!(gauge.queued(), 0);
        assert!(gauge.try_admit(1));
    }

    #[test]
    fn output_is_handed_over_in_order_and_waits_when_the_reader_is_full() {
        let (tx, mut rx) = tokio::sync::mpsc::channel(1);
        let mut backlog = VecDeque::new();
        assert!(hand_over(&tx, &mut backlog, b"a".to_vec()));
        assert!(backlog.is_empty());
        // The reader's queue is full: the chunk waits, and so does the next.
        assert!(hand_over(&tx, &mut backlog, b"b".to_vec()));
        assert!(hand_over(&tx, &mut backlog, b"c".to_vec()));
        assert_eq!(backlog, VecDeque::from([b"b".to_vec(), b"c".to_vec()]));
        // Room again: still queued behind what waits, never ahead of it.
        assert_eq!(rx.try_recv().unwrap(), b"a".to_vec());
        assert!(hand_over(&tx, &mut backlog, b"d".to_vec()));
        assert_eq!(backlog.len(), 3);
        drop(rx);
        backlog.clear();
        assert!(
            !hand_over(&tx, &mut backlog, b"e".to_vec()),
            "the reader is gone"
        );
    }
}
