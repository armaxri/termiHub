//! The daemon's input writer keeps order, holds input back instead of
//! dropping it, and lets go of a stalled backend on shutdown (#7295).

use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use termihub_core::connection::{Capabilities, ConnectionType, OutputReceiver, SettingsSchema};
use termihub_core::errors::SessionError;
use tokio::sync::mpsc;

use super::InputWriter;

/// How long anything may take. Only a failing run waits this long.
const BOUND: Duration = Duration::from_secs(10);

/// A backend whose writes block while its gate is closed, like a PTY whose
/// program stopped reading stdin. `interrupt_io` fails a parked write.
#[derive(Default)]
struct GatedConnection {
    state: Mutex<GateState>,
    changed: Condvar,
    /// Real time the last owner spends letting go of the connection, like a
    /// backend whose teardown (or a busy machine) keeps the writer thread from
    /// reporting at once.
    release_delay: Duration,
}

impl Drop for GatedConnection {
    fn drop(&mut self) {
        std::thread::sleep(self.release_delay);
    }
}

#[derive(Default)]
struct GateState {
    closed: bool,
    interrupted: bool,
    written: Vec<u8>,
    parked: bool,
    /// The backend's own input queue is full: writes are refused with
    /// `input_queue_full`, like a serial or Docker backend under load.
    queue_full: bool,
    /// How often a write was refused for a full queue.
    refused: usize,
    disconnected: bool,
}

impl GatedConnection {
    fn closed() -> Arc<Self> {
        let conn = Self::default();
        conn.state.lock().expect("state").closed = true;
        Arc::new(conn)
    }

    fn open(&self) {
        self.state.lock().expect("state").closed = false;
        self.changed.notify_all();
    }

    fn written(&self) -> Vec<u8> {
        self.state.lock().expect("state").written.clone()
    }

    fn parked(&self) -> bool {
        self.state.lock().expect("state").parked
    }

    /// A backend whose input queue is full until [`Self::make_room`].
    fn queue_full() -> Arc<Self> {
        let conn = Self::default();
        conn.state.lock().expect("state").queue_full = true;
        Arc::new(conn)
    }

    fn make_room(&self) {
        self.state.lock().expect("state").queue_full = false;
    }

    fn refused(&self) -> usize {
        self.state.lock().expect("state").refused
    }

    fn drop_link(&self) {
        self.state.lock().expect("state").disconnected = true;
    }
}

#[async_trait::async_trait]
impl ConnectionType for GatedConnection {
    fn type_id(&self) -> &str {
        "gated"
    }
    fn display_name(&self) -> &str {
        "Gated"
    }
    fn settings_schema(&self) -> SettingsSchema {
        SettingsSchema { groups: vec![] }
    }
    fn capabilities(&self) -> Capabilities {
        Capabilities {
            monitoring: false,
            file_browser: false,
            graphical: false,
            resize: false,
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
        !self.state.lock().expect("state").disconnected
    }
    fn interrupt_io(&self) {
        self.state.lock().expect("state").interrupted = true;
        self.changed.notify_all();
    }
    fn write(&self, data: &[u8]) -> Result<(), SessionError> {
        let mut state = self.state.lock().expect("state");
        if state.queue_full {
            state.refused += 1;
            return Err(SessionError::input_queue_full());
        }
        state.parked = true;
        while state.closed && !state.interrupted {
            state = self.changed.wait(state).expect("state");
        }
        state.parked = false;
        if state.interrupted {
            return Err(SessionError::Io(std::io::Error::other("interrupted")));
        }
        state.written.extend_from_slice(data);
        Ok(())
    }
    fn resize(&self, _cols: u16, _rows: u16) -> Result<(), SessionError> {
        Ok(())
    }
    fn subscribe_output(&self) -> OutputReceiver {
        mpsc::channel(1).1
    }
    fn monitoring(&self) -> Option<&dyn termihub_core::monitoring::MonitoringProvider> {
        None
    }
    fn file_browser(&self) -> Option<&dyn termihub_core::files::FileBrowser> {
        None
    }
}

/// Wait (polling, off the async runtime's clock) until `cond` holds.
async fn eventually(what: &str, cond: impl Fn() -> bool) {
    let deadline = tokio::time::Instant::now() + BOUND;
    while !cond() {
        assert!(tokio::time::Instant::now() < deadline, "timed out: {what}");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

/// Input reaches the backend complete and in the order it was sent.
#[tokio::test]
async fn writes_every_slice_in_order() {
    let conn = Arc::new(GatedConnection::default());
    let writer = InputWriter::spawn_with_capacity(conn.clone(), 64);
    let sender = writer.sender();
    let mut expected = Vec::new();
    for i in 0..200u8 {
        let slice = vec![i; usize::from(i % 7) + 1];
        expected.extend_from_slice(&slice);
        sender.send(slice).await.expect("queued");
    }
    eventually("all input written", || conn.written() == expected).await;
}

/// A queue at its budget makes the sender wait instead of dropping anything,
/// and the waiting input goes through once the backend reads again.
#[tokio::test]
async fn a_full_queue_waits_and_never_drops() {
    let conn = GatedConnection::closed();
    let writer = InputWriter::spawn_with_capacity(conn.clone(), 12);
    let sender = writer.sender();

    // One slice parks in the backend's write (still holding its share of the
    // budget until written), the next fills the rest.
    sender.send(b"aaaa".to_vec()).await.expect("first");
    eventually("the first write parks", || conn.parked()).await;
    tokio::time::timeout(BOUND, sender.send(b"bbbbbbbb".to_vec()))
        .await
        .expect("the budget has room for it")
        .expect("fills the queue");

    // The budget is spent: the next slice has to wait.
    let waiting = tokio::spawn({
        let sender = sender.clone();
        async move { sender.send(b"cc".to_vec()).await }
    });
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!waiting.is_finished(), "a full queue must hold the sender");

    conn.open();
    tokio::time::timeout(BOUND, waiting)
        .await
        .expect("room frees once the backend reads")
        .expect("joins")
        .expect("queued");
    eventually("everything written in order", || {
        conn.written() == b"aaaabbbbbbbbcc"
    })
    .await;
}

/// A slice larger than the whole budget still goes through.
#[tokio::test]
async fn a_slice_larger_than_the_budget_is_admitted() {
    let conn = Arc::new(GatedConnection::default());
    let writer = InputWriter::spawn_with_capacity(conn.clone(), 4);
    let big = vec![b'z'; 1000];
    tokio::time::timeout(BOUND, writer.sender().send(big.clone()))
        .await
        .expect("not refused for its size")
        .expect("queued");
    eventually("the big slice is written", || conn.written() == big).await;
}

/// Shutdown unblocks a write the backend never accepts, so the connection can
/// be taken back exclusively to disconnect it; the sender then reports it.
#[tokio::test]
async fn shutdown_interrupts_a_stalled_write_and_releases_the_connection() {
    let conn = GatedConnection::closed();
    let mut shared: Arc<dyn ConnectionType> = conn.clone();
    let mut writer = InputWriter::spawn_with_capacity(shared.clone(), 8);
    let sender = writer.sender();
    sender.send(b"stuck".to_vec()).await.expect("queued");
    eventually("the write parks", || conn.parked()).await;

    assert!(
        tokio::time::timeout(BOUND, writer.shutdown(shared.as_ref()))
            .await
            .expect("shutdown is bounded"),
        "the interrupted writer must finish"
    );
    drop(conn);
    assert!(
        Arc::get_mut(&mut shared).is_some(),
        "the writer must let go of the connection"
    );
    assert!(
        sender.send(b"late".to_vec()).await.is_err(),
        "input after shutdown is refused, not silently dropped"
    );
}

/// The writer thread runs in real time, so shutdown waits for it in real time:
/// a paused test clock (the daemon loop's tests) must not run out the grace
/// and the bound while the thread is still letting go. With tokio timers here
/// a kill in those tests looked hung whenever the thread was slow to report.
#[tokio::test(start_paused = true)]
async fn shutdown_waits_in_real_time_for_a_thread_slow_to_let_go() {
    let mut slow = GatedConnection::default();
    slow.release_delay = Duration::from_millis(50);
    let mut writer = InputWriter::spawn_with_capacity(Arc::new(slow), 8);
    let observer = GatedConnection::default();
    assert!(
        writer.shutdown(&observer).await,
        "a thread that is only slow to let go must be waited for"
    );
    assert!(
        !observer.state.lock().expect("state").interrupted,
        "a writer with no write in progress must not be interrupted"
    );
}

/// An idle writer stops promptly, without interrupting the backend.
#[tokio::test]
async fn shutdown_of_an_idle_writer_needs_no_interrupt() {
    let conn = Arc::new(GatedConnection::default());
    let mut writer = InputWriter::spawn_with_capacity(conn.clone(), 8);
    assert!(writer.shutdown(conn.as_ref()).await);
    assert!(
        !conn.state.lock().expect("state").interrupted,
        "an idle writer must not interrupt the backend"
    );
}

/// A backend that refuses input because its own queue is full (an
/// agent-hosted serial or Docker session under a paste) gets the same slice
/// again once it has room: nothing is dropped and the order holds. Before,
/// the refused slice was logged and lost.
#[tokio::test]
async fn a_full_backend_queue_is_retried_and_never_drops() {
    let conn = GatedConnection::queue_full();
    let writer = InputWriter::spawn_with_capacity(conn.clone(), 64);
    let sender = writer.sender();
    sender.send(b"first ".to_vec()).await.expect("queued");
    sender.send(b"second".to_vec()).await.expect("queued");

    eventually("the backend refuses more than once", || conn.refused() >= 2).await;
    assert!(conn.written().is_empty(), "nothing is written while full");

    conn.make_room();
    eventually("both slices arrive in order", || {
        conn.written() == b"first second"
    })
    .await;
}

/// The wait for room ends with the session: a shutdown is not held up by a
/// backend whose queue never drains.
#[tokio::test]
async fn shutdown_ends_the_wait_for_a_full_backend_queue() {
    let conn = GatedConnection::queue_full();
    let mut writer = InputWriter::spawn_with_capacity(conn.clone(), 8);
    writer
        .sender()
        .send(b"stuck".to_vec())
        .await
        .expect("queued");
    eventually("the backend refuses the slice", || conn.refused() >= 1).await;

    assert!(
        tokio::time::timeout(BOUND, writer.shutdown(conn.as_ref()))
            .await
            .expect("shutdown is bounded"),
        "the waiting writer must finish"
    );
}

/// A backend that went away while its queue was full ends the wait: the
/// writer moves on instead of spinning on a dead link.
#[tokio::test]
async fn a_disconnected_backend_ends_the_wait_for_room() {
    let conn = GatedConnection::queue_full();
    let writer = InputWriter::spawn_with_capacity(conn.clone(), 64);
    let sender = writer.sender();
    sender.send(b"lost".to_vec()).await.expect("queued");
    eventually("the backend refuses the slice", || conn.refused() >= 1).await;

    conn.drop_link();
    conn.make_room();
    let refused = conn.refused();
    sender.send(b"next".to_vec()).await.expect("queued");
    eventually("the writer moved on to the next slice", || {
        conn.written().ends_with(b"next")
    })
    .await;
    assert!(conn.refused() <= refused + 1);
}
