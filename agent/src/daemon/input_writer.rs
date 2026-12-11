//! The session daemon's input path to its backend, off the event loop (#7295).
//!
//! The daemon's event loop is the only task that drains the backend's output.
//! It used to write input to the backend inline, and a PTY write blocks once
//! the program behind it stops reading stdin. A program that echoes its input
//! (`cat`, an editor, a heredoc, the terminal's own echo) stops reading stdin
//! as soon as its output is not drained, so a large paste deadlocked the two:
//! the loop waited on the write, the program waited on the loop. The daemon
//! then answered no pings and no attaches and was reaped as wedged.
//!
//! An [`InputWriter`] moves those writes onto a dedicated thread, so the loop
//! never touches a backend write:
//!
//! - **Ordering.** One FIFO queue drained by one thread: input reaches the
//!   backend in exactly the order the worker sent it.
//! - **Byte-bounded queue, honest backpressure.** At most
//!   [`INPUT_QUEUE_BYTES`] wait in the queue. A reader that finds it full
//!   waits for room before it reads the next frame from its worker, so the
//!   worker's socket fills and its (timed) input write waits too: the desktop
//!   sees its input accepted late, or an error, but never silently dropped.
//! - **A backend's own full queue.** A serial or Docker backend that refuses
//!   a write because its input queue is full is tried again until it has
//!   room; the slice is never logged and dropped.
//! - **Teardown.** Disconnecting needs the connection exclusively, so
//!   [`InputWriter::shutdown`] stops the thread first, unblocking a stalled
//!   write with [`ConnectionType::interrupt_io`] if it has to.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::Arc;
use std::time::Duration;

use termihub_core::connection::ConnectionType;
use tokio::sync::{mpsc, OwnedSemaphorePermit, Semaphore};
use tracing::{debug, warn};

/// Input bytes that may wait for the backend before readers wait for room.
///
/// 1 MiB absorbs an ordinary large paste in one go, so the worker's write
/// returns at once while the program works through it; a larger paste flows
/// through at the program's own pace.
pub const INPUT_QUEUE_BYTES: usize = 1024 * 1024;

/// How long [`InputWriter::shutdown`] lets the writer finish a write in
/// progress before it interrupts the backend's I/O.
const STOP_GRACE: Duration = Duration::from_millis(250);

/// How long [`InputWriter::shutdown`] then waits for an interrupted write to
/// return.
const STOP_BOUND: Duration = Duration::from_secs(5);

/// One queued input slice, holding its share of the queue's byte budget until
/// it has been written. A wake-up carries no data and no budget.
pub(crate) struct Queued {
    data: Vec<u8>,
    _room: Option<OwnedSemaphorePermit>,
}

/// Why input could not be queued: the writer has stopped (the session is
/// ending).
#[derive(Debug)]
pub struct WriterGone;

/// The queueing end of an [`InputWriter`], cloned into each worker's reader.
#[derive(Clone)]
pub struct InputSender {
    tx: mpsc::UnboundedSender<Queued>,
    room: Arc<Semaphore>,
    capacity: usize,
}

impl InputSender {
    /// A sender with no writer thread behind it, and the queue it fills: lets
    /// tests drive a worker's reader on its own.
    #[cfg(test)]
    pub(crate) fn test_pair(capacity: usize) -> (Self, mpsc::UnboundedReceiver<Queued>) {
        let (tx, rx) = mpsc::unbounded_channel();
        let sender = Self {
            tx,
            room: Arc::new(Semaphore::new(capacity)),
            capacity,
        };
        (sender, rx)
    }

    /// Queue `data` for the backend, waiting while the queue is full.
    ///
    /// A slice larger than the whole budget is admitted alone once the queue
    /// has drained, so no input is ever refused for its size.
    pub async fn send(&self, data: Vec<u8>) -> Result<(), WriterGone> {
        if data.is_empty() {
            return Ok(());
        }
        let cost = data.len().min(self.capacity);
        let cost = u32::try_from(cost).unwrap_or(u32::MAX);
        let permit = self
            .room
            .clone()
            .acquire_many_owned(cost)
            .await
            .map_err(|_| WriterGone)?;
        self.tx
            .send(Queued {
                data,
                _room: Some(permit),
            })
            .map_err(|_| WriterGone)
    }
}

/// The daemon's input writer: a thread that writes queued input to the
/// backend in order.
pub struct InputWriter {
    sender: InputSender,
    stop: Arc<AtomicBool>,
    /// Reports (by a message or by hanging up) that the thread has let go of
    /// the connection.
    done: Option<Receiver<()>>,
}

impl InputWriter {
    /// Start the writer for `connection` with the default queue budget.
    pub fn spawn(connection: Arc<dyn ConnectionType>) -> Self {
        Self::spawn_with_capacity(connection, INPUT_QUEUE_BYTES)
    }

    /// [`Self::spawn`] with an explicit byte budget, for tests.
    pub fn spawn_with_capacity(connection: Arc<dyn ConnectionType>, capacity: usize) -> Self {
        let capacity = capacity.clamp(1, Semaphore::MAX_PERMITS);
        let (tx, rx) = mpsc::unbounded_channel();
        let stop = Arc::new(AtomicBool::new(false));
        let (done_tx, done_rx) = std::sync::mpsc::sync_channel(1);
        let span = tracing::Span::current();
        let thread_stop = stop.clone();
        let spawned = std::thread::Builder::new()
            .name("daemon-input".into())
            .spawn(move || {
                let _entered = span.enter();
                write_loop(connection, rx, &thread_stop);
                let _ = done_tx.send(());
            });
        if let Err(e) = spawned {
            // Without a thread the queue is never drained: readers park on a
            // full queue and the worker's timed writes report the failure.
            warn!("Failed to start the input writer thread: {e}");
        }
        Self {
            sender: InputSender {
                tx,
                room: Arc::new(Semaphore::new(capacity)),
                capacity,
            },
            stop,
            done: Some(done_rx),
        }
    }

    /// A queueing handle for a worker's reader task.
    pub fn sender(&self) -> InputSender {
        self.sender.clone()
    }

    /// Stop the writer and wait until it has let go of the connection, so the
    /// caller can take the connection exclusively to disconnect it.
    ///
    /// Queued input is discarded: the session is ending. A write that is
    /// still parked after [`STOP_GRACE`] is unblocked with
    /// [`ConnectionType::interrupt_io`], which is only ever followed by a
    /// disconnect. Returns whether the writer finished within the bounds.
    pub async fn shutdown(&mut self, connection: &dyn ConnectionType) -> bool {
        self.signal_stop();
        let Some(done) = self.done.take() else {
            return true;
        };
        let done = match wait_for_thread(done, STOP_GRACE).await {
            Waited::Finished => return true,
            Waited::Failed => return false,
            Waited::Running(done) => done,
        };
        debug!("Input write still in progress; interrupting the backend's I/O");
        connection.interrupt_io();
        matches!(wait_for_thread(done, STOP_BOUND).await, Waited::Finished)
    }

    /// Tell the thread to stop, refuse new input and wake an idle thread.
    fn signal_stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
        self.sender.room.close();
        let _ = self.sender.tx.send(Queued {
            data: Vec::new(),
            _room: None,
        });
    }
}

impl Drop for InputWriter {
    fn drop(&mut self) {
        self.signal_stop();
    }
}

/// How a wait for the writer thread ended.
enum Waited {
    /// The thread let go of the connection.
    Finished,
    /// The bound passed first; the thread can still be waited on.
    Running(Receiver<()>),
    /// The wait itself could not run.
    Failed,
}

/// Wait up to `bound` of wall-clock time for the writer thread to let go of
/// the connection.
///
/// The thread runs in real time, so its bounds are measured in real time, on
/// the blocking pool. A `tokio::time::timeout` here elapsed at once under a
/// paused test clock: the runtime saw nothing to do while the thread was
/// still waking, auto-advanced past the grace and the bound, and the kill
/// looked hung. Tokio does not auto-advance while a blocking task runs.
async fn wait_for_thread(done: Receiver<()>, bound: Duration) -> Waited {
    let waited = tokio::task::spawn_blocking(move || match done.recv_timeout(bound) {
        // A thread that hung up without a message (it panicked, or never
        // started) holds no connection either.
        Ok(()) | Err(RecvTimeoutError::Disconnected) => Waited::Finished,
        Err(RecvTimeoutError::Timeout) => Waited::Running(done),
    })
    .await;
    waited.unwrap_or_else(|e| {
        warn!("Waiting for the input writer thread failed: {e}");
        Waited::Failed
    })
}

/// The writer thread: write each queued slice in order until stopped or the
/// queue closes. The connection is dropped before the thread reports done.
fn write_loop(
    connection: Arc<dyn ConnectionType>,
    mut rx: mpsc::UnboundedReceiver<Queued>,
    stop: &AtomicBool,
) {
    while let Some(item) = rx.blocking_recv() {
        if stop.load(Ordering::SeqCst) {
            break;
        }
        if item.data.is_empty() {
            continue;
        }
        write_waiting_for_room(connection.as_ref(), &item.data, stop);
        // `item` drops here, returning its share of the budget.
    }
    drop(connection);
}

/// First pause between two tries at a backend whose input queue is full.
const FULL_QUEUE_PAUSE: Duration = Duration::from_millis(5);

/// Longest pause between two tries; also bounds how late a stop is noticed.
const FULL_QUEUE_PAUSE_MAX: Duration = Duration::from_millis(200);

/// Write one slice, waiting while the backend's own input queue is full.
///
/// A serial or Docker backend refuses a write with
/// [`SessionError::input_queue_full`](termihub_core::errors::SessionError::input_queue_full)
/// when its device or container takes input slower than it arrives. Nothing
/// was sent, so the slice is tried again, in order, until the backend has
/// room: this thread is the only writer, and the queue behind it holds the
/// workers back meanwhile, so the wait is the backpressure the module doc
/// promises. The desktop's direct sessions wait the same way. It used to be
/// logged and dropped, which lost input without a word.
///
/// The wait ends when the writer is stopped or the backend is no longer
/// connected; the slice is then discarded with the session. Any other write
/// error is the backend's verdict on the slice and is logged.
fn write_waiting_for_room(connection: &dyn ConnectionType, data: &[u8], stop: &AtomicBool) {
    let mut pause = FULL_QUEUE_PAUSE;
    loop {
        match connection.write(data) {
            Ok(()) => return,
            Err(e) if !e.is_input_queue_full() => {
                warn!("Connection write error: {e}");
                return;
            }
            Err(e) => {
                if stop.load(Ordering::SeqCst) {
                    debug!("Input writer stopped while the backend's queue was full");
                    return;
                }
                if !connection.is_connected() {
                    warn!("Backend disconnected with input still waiting: {e}");
                    return;
                }
                std::thread::sleep(pause);
                pause = (pause * 2).min(FULL_QUEUE_PAUSE_MAX);
            }
        }
    }
}

#[cfg(test)]
mod tests;
