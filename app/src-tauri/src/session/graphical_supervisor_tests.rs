//! Auto-reconnect tests for graphical sessions (#3364), driven end to end
//! through [`GraphicalSessionManager`] against a scripted fake backend under
//! paused tokio time — no feature gate, so they run on every per-PR build.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use tokio::sync::mpsc;
use tokio::time::Instant;

use termihub_core::connection::{
    AuthKind, Capabilities, ConnectionType, ConnectionTypeRegistry, CursorReceiver, CursorUpdate,
    DirtyRect, FrameReceiver, FrameUpdate, GraphicalBackend, GraphicalCapabilities, GraphicalState,
    InputEvent, OutputReceiver, SettingsSchema, MAX_FRAMEBUFFER_DIMENSION, MAX_RECONNECT_ATTEMPTS,
};
use termihub_core::errors::{ConnectFailureKind, SessionError};
use termihub_core::files::FileBrowser;
use termihub_core::monitoring::MonitoringProvider;

use crate::session::frame_guard::REJECTED_FRAMES_MESSAGE;
use crate::session::graphical_manager::{
    GraphicalEventSink, GraphicalSessionManager, RemoteDesktopCertPromptEvent,
    RemoteDesktopClipboardEvent, RemoteDesktopCursorEvent, RemoteDesktopFrameEvent,
    RemoteDesktopStateEvent,
};
use crate::session::rdp_trust_store::RdpTrustStore;

const FAKE: &str = "fake-remote-desktop";

/// What the next `connect` of the fake does.
enum Dial {
    /// Connect and keep the stream open.
    Ok,
    /// Connect, but the stream closes before any frame (a flapping server).
    OkThenClose,
    /// Fail the connect.
    Err(SessionError),
    /// Connect, then fail asynchronously before any frame, reporting a typed
    /// reason on `fatal_error` — the RDP sidecar's shape (#3390): its
    /// negotiation (and a credential rejection) runs after `connect()` returned.
    OkThenFail(Fatal),
}

/// The typed reason a [`Dial::OkThenFail`] backend reports.
#[derive(Clone, Copy)]
enum Fatal {
    Auth,
    Connect,
    /// The server sent data the client cannot handle (#3479).
    Protocol,
    /// The server ended the session on purpose — a remote logoff (#4321).
    ServerClosed,
    /// A typed TCP connect failure (#5380) — the RDP sidecar's refused /
    /// unreachable / DNS / timeout categories.
    Typed(ConnectFailureKind),
}

/// The OS detail a [`Fatal::Typed`] backend reports.
const TYPED_DETAIL: &str = "RDP TCP connect to h:3389 failed: Connection refused (os error 61)";

/// The reason a [`Fatal::ServerClosed`] backend reports.
const SERVER_CLOSE_REASON: &str = "The user logged off.";

/// The reason a [`Fatal::Protocol`] backend reports.
const PROTOCOL_REASON: &str =
    "The VNC server sent data termiHub can't handle: unsupported encoding 7";

impl Fatal {
    fn error(self) -> SessionError {
        match self {
            Fatal::Auth => SessionError::AuthFailed,
            Fatal::Connect => SessionError::ConnectionFailed("tcp refused".into()),
            Fatal::Protocol => SessionError::ProtocolError(PROTOCOL_REASON.into()),
            Fatal::ServerClosed => SessionError::ServerClosed(SERVER_CLOSE_REASON.into()),
            Fatal::Typed(kind) => SessionError::classified(kind, TYPED_DETAIL),
        }
    }
}

/// Shared script + observations for every fake instance the registry mints.
#[derive(Default)]
struct Control {
    script: StdMutex<VecDeque<Dial>>,
    dials: AtomicU32,
    /// The live generation's senders, tagged with its dial number.
    frame_tx: StdMutex<Option<(u32, mpsc::Sender<FrameUpdate>)>>,
    cursor_tx: StdMutex<Option<(u32, mpsc::Sender<CursorUpdate>)>>,
    /// `(dial number, width, height)` of every pixel resize a backend received.
    resizes: StdMutex<Vec<(u32, u16, u16)>>,
    /// `(dial number, event)` of every input event a backend received (#3402).
    inputs: StdMutex<Vec<(u32, InputEvent)>>,
    /// The settings every dial connected with.
    dial_settings: StdMutex<Vec<serde_json::Value>>,
    /// A typed reason the live generation (by dial number) reports on
    /// `fatal_error` once it ended mid-session (#3479).
    live_fatal: StdMutex<Option<(u32, Fatal)>>,
}

impl Control {
    fn script(&self, dials: impl IntoIterator<Item = Dial>) {
        self.script.lock().unwrap().extend(dials);
    }

    fn dials(&self) -> u32 {
        self.dials.load(Ordering::SeqCst)
    }

    /// Simulate an unexpected transport drop of the live generation.
    fn drop_stream(&self) {
        self.frame_tx.lock().unwrap().take();
        self.cursor_tx.lock().unwrap().take();
    }

    /// End the live generation with a typed reason, the way a backend that
    /// hit a server protocol error mid-session does (#3479): record the
    /// reason, then close its streams.
    fn fail_live(&self, fatal: Fatal) {
        let dial = self.frame_tx.lock().unwrap().as_ref().unwrap().0;
        *self.live_fatal.lock().unwrap() = Some((dial, fatal));
        self.drop_stream();
    }

    fn frame_sender(&self) -> mpsc::Sender<FrameUpdate> {
        self.frame_tx.lock().unwrap().as_ref().unwrap().1.clone()
    }

    async fn send_frame(&self) {
        self.frame_sender().send(good_frame()).await.unwrap();
    }

    async fn send_cursor(&self) {
        let tx = self.cursor_tx.lock().unwrap().as_ref().unwrap().1.clone();
        tx.send(CursorUpdate {
            x: 1,
            y: 1,
            visible: true,
            shape: None,
        })
        .await
        .unwrap();
    }
}

fn good_frame() -> FrameUpdate {
    FrameUpdate {
        width: 4,
        height: 4,
        rects: vec![DirtyRect {
            x: 0,
            y: 0,
            width: 1,
            height: 1,
            data: vec![0; 4],
            jpeg: None,
        }],
    }
}

struct FakeDesktop {
    ctl: Arc<Control>,
    dial: u32,
    frame_rx: StdMutex<Option<FrameReceiver>>,
    cursor_rx: StdMutex<Option<CursorReceiver>>,
    fatal: Option<Fatal>,
}

#[async_trait::async_trait]
impl ConnectionType for FakeDesktop {
    fn type_id(&self) -> &str {
        FAKE
    }
    fn display_name(&self) -> &str {
        "Fake Remote Desktop"
    }
    fn settings_schema(&self) -> SettingsSchema {
        SettingsSchema { groups: Vec::new() }
    }
    fn capabilities(&self) -> Capabilities {
        Capabilities {
            monitoring: false,
            file_browser: false,
            graphical: true,
            resize: false,
            persistent: false,
            terminal: false,
            tunneling: false,
        }
    }
    async fn connect(&mut self, settings: serde_json::Value) -> Result<(), SessionError> {
        self.ctl.dial_settings.lock().unwrap().push(settings);
        self.dial = self.ctl.dials.fetch_add(1, Ordering::SeqCst) + 1;
        let step = self
            .ctl
            .script
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Dial::Ok);
        let (frame_tx, frame_rx) = mpsc::channel(64);
        let (cursor_tx, cursor_rx) = mpsc::channel(64);
        match step {
            Dial::Err(e) => return Err(e),
            Dial::OkThenClose => {}
            Dial::OkThenFail(fatal) => self.fatal = Some(fatal),
            Dial::Ok => {
                *self.ctl.frame_tx.lock().unwrap() = Some((self.dial, frame_tx));
                *self.ctl.cursor_tx.lock().unwrap() = Some((self.dial, cursor_tx));
            }
        }
        *self.frame_rx.lock().unwrap() = Some(frame_rx);
        *self.cursor_rx.lock().unwrap() = Some(cursor_rx);
        Ok(())
    }
    async fn disconnect(&mut self) -> Result<(), SessionError> {
        let mine = |slot: &Option<(u32, _)>| matches!(slot, Some((d, _)) if *d == self.dial);
        if mine(&*self.ctl.frame_tx.lock().unwrap()) {
            self.ctl.drop_stream();
        }
        Ok(())
    }
    fn is_connected(&self) -> bool {
        self.dial > 0
    }
    fn write(&self, _data: &[u8]) -> Result<(), SessionError> {
        Ok(())
    }
    fn resize(&self, _cols: u16, _rows: u16) -> Result<(), SessionError> {
        Ok(())
    }
    fn subscribe_output(&self) -> OutputReceiver {
        mpsc::channel(1).1
    }
    fn monitoring(&self) -> Option<&dyn MonitoringProvider> {
        None
    }
    fn file_browser(&self) -> Option<&dyn FileBrowser> {
        None
    }
    fn graphical(&self) -> Option<&dyn GraphicalBackend> {
        (self.dial > 0).then_some(self as &dyn GraphicalBackend)
    }
}

#[async_trait::async_trait]
impl GraphicalBackend for FakeDesktop {
    fn graphical_capabilities(&self) -> GraphicalCapabilities {
        GraphicalCapabilities {
            auth_kinds: vec![AuthKind::None],
            supports_dynamic_resize: true,
            supports_clipboard: false,
            supports_clipboard_image: false,
            view_only_capable: false,
            multi_monitor: Default::default(),
        }
    }
    fn subscribe_frames(&self) -> FrameReceiver {
        self.frame_rx
            .lock()
            .unwrap()
            .take()
            .unwrap_or_else(|| mpsc::channel(1).1)
    }
    fn subscribe_cursor(&self) -> CursorReceiver {
        self.cursor_rx
            .lock()
            .unwrap()
            .take()
            .unwrap_or_else(|| mpsc::channel(1).1)
    }
    async fn send_input(&self, event: InputEvent) -> Result<(), SessionError> {
        self.ctl.inputs.lock().unwrap().push((self.dial, event));
        Ok(())
    }
    async fn resize(&self, width_px: u16, height_px: u16) -> Result<(), SessionError> {
        self.ctl
            .resizes
            .lock()
            .unwrap()
            .push((self.dial, width_px, height_px));
        Ok(())
    }
    async fn get_clipboard(&self) -> Option<String> {
        None
    }
    async fn set_clipboard(&self, _text: String) -> Result<(), SessionError> {
        Ok(())
    }
    fn fatal_error(&self) -> Option<SessionError> {
        let live = match *self.ctl.live_fatal.lock().unwrap() {
            Some((dial, fatal)) if dial == self.dial => Some(fatal),
            _ => None,
        };
        self.fatal.or(live).map(Fatal::error)
    }
}

#[derive(Clone, Default)]
struct Sink {
    frames: Arc<AtomicU32>,
    cursors: Arc<AtomicU32>,
    states: Arc<StdMutex<Vec<RemoteDesktopStateEvent>>>,
}

impl Sink {
    fn states(&self) -> Vec<RemoteDesktopStateEvent> {
        self.states.lock().unwrap().clone()
    }
    fn last(&self) -> Option<RemoteDesktopStateEvent> {
        self.states.lock().unwrap().last().cloned()
    }
    /// The `(state, attempt)` pairs emitted after the first `skip` events.
    fn tail(&self, skip: usize) -> Vec<(GraphicalState, u32)> {
        self.states()
            .into_iter()
            .skip(skip)
            .map(|e| (e.state, e.reconnect_attempt))
            .collect()
    }
}

impl GraphicalEventSink for Sink {
    fn emit_frame(&self, _event: &RemoteDesktopFrameEvent) {
        self.frames.fetch_add(1, Ordering::SeqCst);
    }
    fn emit_cursor(&self, _event: &RemoteDesktopCursorEvent) {
        self.cursors.fetch_add(1, Ordering::SeqCst);
    }
    fn emit_clipboard(&self, _event: &RemoteDesktopClipboardEvent) {}
    fn emit_state(&self, event: &RemoteDesktopStateEvent) {
        self.states.lock().unwrap().push(event.clone());
    }
    fn emit_cert_prompt(&self, _event: &RemoteDesktopCertPromptEvent) {}
}

struct Harness {
    mgr: GraphicalSessionManager,
    ctl: Arc<Control>,
    sink: Sink,
    sid: String,
}

/// Connect a fake session with `settings`, after scripting the dials that
/// follow the (always successful) initial connect.
async fn open(settings: serde_json::Value, redials: Vec<Dial>) -> Harness {
    open_first(settings, Dial::Ok, redials).await
}

/// A registry whose fake instances all share `ctl`.
fn fake_registry(ctl: &Arc<Control>) -> ConnectionTypeRegistry {
    let mut registry = ConnectionTypeRegistry::new();
    let factory_ctl = ctl.clone();
    registry.register(
        FAKE,
        "Fake Remote Desktop",
        "monitor",
        Box::new(move || {
            Box::new(FakeDesktop {
                ctl: factory_ctl.clone(),
                dial: 0,
                frame_rx: StdMutex::new(None),
                cursor_rx: StdMutex::new(None),
                fatal: None,
            })
        }),
    );
    registry
}

/// [`open`], with the initial connect scripted as `first` (which must let
/// `connect()` return `Ok`).
async fn open_first(settings: serde_json::Value, first: Dial, redials: Vec<Dial>) -> Harness {
    open_with(settings, first, redials, None).await
}

/// [`open_first`], on a manager with `hook` installed as its
/// reactivation hook (#4230) when given.
async fn open_with(
    settings: serde_json::Value,
    first: Dial,
    redials: Vec<Dial>,
    hook: Option<crate::session::graphical_manager::ReactivatedHook>,
) -> Harness {
    let ctl = Arc::new(Control::default());
    let registry = fake_registry(&ctl);
    ctl.script([first]);
    ctl.script(redials);
    // A draw of 0 never shortens a window: the nominal (worst-case) schedule.
    let mut mgr =
        GraphicalSessionManager::new(Arc::new(registry), Arc::new(RdpTrustStore::in_memory()))
            .with_jitter(|| 0.0);
    if let Some(hook) = hook {
        mgr = mgr.with_reactivated_hook(hook);
    }
    let sink = Sink::default();
    let sid = mgr
        .connect(FAKE, settings, sink.clone())
        .await
        .expect("initial connect");
    assert_eq!(
        sink.tail(0),
        vec![
            (GraphicalState::Connecting, 0),
            (GraphicalState::Authenticating, 0),
            (GraphicalState::Active, 0),
        ]
    );
    Harness {
        mgr,
        ctl,
        sink,
        sid,
    }
}

/// Advance (paused) time in small steps until `cond` holds, failing after a
/// generous virtual deadline.
async fn wait_until(what: &str, mut cond: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(300);
    while !cond() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// Let a long stretch of virtual time pass (to prove nothing else happens).
async fn idle() {
    tokio::time::sleep(Duration::from_secs(120)).await;
}

fn last_state(sink: &Sink) -> Option<GraphicalState> {
    sink.last().map(|e| e.state)
}

#[tokio::test(start_paused = true)]
async fn drop_reconnects_reattaches_pumps_and_resends_size() {
    let h = open(serde_json::json!({}), vec![Dial::Ok]).await;
    h.ctl.send_frame().await;
    wait_until("first frame", || h.sink.frames.load(Ordering::SeqCst) == 1).await;
    h.mgr
        .resize(&h.sid, 640, 480, None, h.sink.clone())
        .await
        .expect("resize");
    let before = h.sink.states().len();

    let dropped_at = Instant::now();
    h.ctl.drop_stream();
    wait_until("re-dial", || h.ctl.dials() == 2).await;
    // The first retry waits out the shared schedule's 1 s base delay.
    assert!(dropped_at.elapsed() >= Duration::from_secs(1));
    assert_eq!(h.sink.tail(before), vec![(GraphicalState::Reconnecting, 1)]);

    // The reconnected stream's first frame proves the attempt: Active again,
    // and the frame reaches the frontend through the re-attached frame pump.
    h.ctl.send_frame().await;
    wait_until("reconnected frame", || {
        h.sink.frames.load(Ordering::SeqCst) == 2
    })
    .await;
    assert_eq!(
        h.sink.tail(before),
        vec![
            (GraphicalState::Reconnecting, 1),
            (GraphicalState::Active, 0)
        ]
    );
    // The cursor pump was re-attached to the new generation too.
    h.ctl.send_cursor().await;
    wait_until("reconnected cursor", || {
        h.sink.cursors.load(Ordering::SeqCst) == 1
    })
    .await;
    // The last requested size was re-sent to the new backend instance.
    assert!(h.ctl.resizes.lock().unwrap().contains(&(2, 640, 480)));
    // Commands reach the swapped-in connection.
    h.mgr
        .send_input(
            &h.sid,
            InputEvent::Key {
                code: "KeyA".into(),
                pressed: true,
                keysym: None,
            },
        )
        .await
        .expect("input after reconnect");

    // A painted reconnect restores the full budget: the next drop starts over
    // at attempt 1.
    let before = h.sink.states().len();
    h.ctl.drop_stream();
    wait_until("second re-dial", || h.ctl.dials() == 3).await;
    assert_eq!(h.sink.tail(before), vec![(GraphicalState::Reconnecting, 1)]);
    h.mgr.disconnect(&h.sid, h.sink.clone()).await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn fixed_resolution_survives_reconnect_without_any_resize() {
    // A fixed session refuses resize requests, so an auto-reconnect
    // has no size to replay and re-dials with the same fixed settings.
    let fixed = serde_json::json!({ "resolutionMode": "fixed", "width": 1024, "height": 768 });
    let h = open(fixed.clone(), vec![Dial::Ok]).await;
    h.ctl.send_frame().await;
    wait_until("first frame", || h.sink.frames.load(Ordering::SeqCst) == 1).await;
    h.mgr
        .resize(&h.sid, 640, 480, None, h.sink.clone())
        .await
        .expect("a refused resize is not an error");

    h.ctl.drop_stream();
    wait_until("re-dial", || h.ctl.dials() == 2).await;
    h.ctl.send_frame().await;
    wait_until("reconnected frame", || {
        h.sink.frames.load(Ordering::SeqCst) == 2
    })
    .await;

    assert!(
        h.ctl.resizes.lock().unwrap().is_empty(),
        "a fixed session must never resize the remote, before or after reconnect"
    );
    let dials = h.ctl.dial_settings.lock().unwrap().clone();
    assert_eq!(dials.len(), 2);
    assert_eq!(dials[1], fixed, "the re-dial keeps the fixed resolution");
    h.mgr.disconnect(&h.sid, h.sink.clone()).await.unwrap();
}

/// `n` copies of a scripted dial.
fn dials(n: u32, dial: impl Fn() -> Dial) -> Vec<Dial> {
    (0..n).map(|_| dial()).collect()
}

/// The `(state, attempt)` tail of a loop that spent the whole budget: one
/// `Reconnecting` per attempt, then the manual-prompt `Disconnected`.
fn exhausted_tail() -> Vec<(GraphicalState, u32)> {
    let mut tail: Vec<_> = (1..=MAX_RECONNECT_ATTEMPTS)
        .map(|n| (GraphicalState::Reconnecting, n))
        .collect();
    tail.push((GraphicalState::Disconnected, MAX_RECONNECT_ATTEMPTS));
    tail
}

#[test]
fn graphical_follows_the_shared_reconnect_policy() {
    use termihub_core::reconnect_backoff::RECONNECT_POLICY;
    assert_eq!(super::GRAPHICAL_BACKOFF, RECONNECT_POLICY);
    assert_eq!(MAX_RECONNECT_ATTEMPTS, 10);
}

#[tokio::test(start_paused = true)]
async fn exhausted_budget_rests_disconnected_after_the_shared_backed_off_attempts() {
    let refused = || Dial::Err(SessionError::ConnectionFailed("refused".into()));
    let h = open(
        serde_json::json!({}),
        dials(MAX_RECONNECT_ATTEMPTS, refused),
    )
    .await;
    let before = h.sink.states().len();

    let dropped_at = Instant::now();
    h.ctl.drop_stream();
    wait_until("give up", || {
        last_state(&h.sink) == Some(GraphicalState::Disconnected)
    })
    .await;
    // The nominal schedule 1+2+4+8+16+30+30+30+30+30 s before the ten attempts.
    assert!(dropped_at.elapsed() >= Duration::from_secs(181));
    assert_eq!(h.sink.tail(before), exhausted_tail());
    let message = h.sink.last().and_then(|e| e.message).unwrap_or_default();
    assert!(
        message.contains("Reconnect failed after 10 attempts"),
        "{message}"
    );
    assert!(message.contains("refused"), "{message}");

    idle().await;
    assert_eq!(
        h.ctl.dials(),
        MAX_RECONNECT_ATTEMPTS + 1,
        "no attempts beyond the budget"
    );
}

#[tokio::test(start_paused = true)]
async fn jitter_shortens_the_graphical_backoff_but_never_below_half() {
    // A fully-shortening draw halves every window: the first re-dial comes
    // after 500 ms instead of 1 s — and never sooner.
    let ctl = Arc::new(Control::default());
    ctl.script([Dial::Ok, Dial::Ok]);
    let mgr = GraphicalSessionManager::new(
        Arc::new(fake_registry(&ctl)),
        Arc::new(RdpTrustStore::in_memory()),
    )
    .with_jitter(|| 0.999_999);
    let sink = Sink::default();
    let sid = mgr
        .connect(FAKE, serde_json::json!({}), sink.clone())
        .await
        .expect("initial connect");
    ctl.send_frame().await;
    wait_until("first frame", || sink.frames.load(Ordering::SeqCst) == 1).await;

    let dropped_at = Instant::now();
    ctl.drop_stream();
    tokio::time::sleep(Duration::from_millis(450)).await;
    assert_eq!(ctl.dials(), 1, "no re-dial before half the nominal window");
    wait_until("re-dial", || ctl.dials() == 2).await;
    let waited = dropped_at.elapsed();
    assert!(waited >= Duration::from_millis(500), "{waited:?}");
    assert!(waited < Duration::from_millis(1_000), "{waited:?}");
    mgr.disconnect(&sid, sink.clone()).await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn auto_reconnect_off_goes_straight_to_disconnected() {
    let h = open(serde_json::json!({ "autoReconnect": false }), Vec::new()).await;
    h.ctl.drop_stream();
    wait_until("disconnected", || {
        last_state(&h.sink) == Some(GraphicalState::Disconnected)
    })
    .await;
    idle().await;
    assert_eq!(h.ctl.dials(), 1, "no re-dial with Auto-Reconnect off");
    assert_eq!(h.sink.tail(3), vec![(GraphicalState::Disconnected, 0)]);
    assert_eq!(h.sink.last().unwrap().message, None);
}

#[tokio::test(start_paused = true)]
async fn legacy_resilient_reconnect_off_is_honoured() {
    let h = open(
        serde_json::json!({ "resilientReconnect": false }),
        Vec::new(),
    )
    .await;
    h.ctl.drop_stream();
    wait_until("disconnected", || {
        last_state(&h.sink) == Some(GraphicalState::Disconnected)
    })
    .await;
    idle().await;
    assert_eq!(h.ctl.dials(), 1);
}

#[tokio::test(start_paused = true)]
async fn auth_failure_on_redial_is_terminal() {
    let h = open(
        serde_json::json!({}),
        vec![Dial::Err(SessionError::AuthFailed)],
    )
    .await;
    h.ctl.drop_stream();
    wait_until("auth failed", || {
        last_state(&h.sink) == Some(GraphicalState::AuthFailed)
    })
    .await;
    idle().await;
    assert_eq!(h.ctl.dials(), 2, "no retry after an auth rejection");
    assert_eq!(
        h.sink.tail(3),
        vec![
            (GraphicalState::Reconnecting, 1),
            (GraphicalState::AuthFailed, 1)
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn invalid_config_on_redial_is_terminal() {
    let h = open(
        serde_json::json!({}),
        vec![Dial::Err(SessionError::InvalidConfig("bad".into()))],
    )
    .await;
    h.ctl.drop_stream();
    wait_until("connect failed", || {
        last_state(&h.sink) == Some(GraphicalState::ConnectFailed)
    })
    .await;
    idle().await;
    assert_eq!(h.ctl.dials(), 2);
}

#[tokio::test(start_paused = true)]
async fn hostile_stream_stop_is_terminal() {
    let h = open(serde_json::json!({}), Vec::new()).await;
    let bad = FrameUpdate {
        width: MAX_FRAMEBUFFER_DIMENSION * 2,
        height: 1,
        rects: Vec::new(),
    };
    let tx = h.ctl.frame_sender();
    // Keep sending until the guard aborts the pump and closes the channel.
    while tx.send(bad.clone()).await.is_ok() {}
    wait_until("hostile stop", || {
        last_state(&h.sink) == Some(GraphicalState::Disconnected)
    })
    .await;
    idle().await;
    assert_eq!(h.ctl.dials(), 1, "never re-dial a hostile server");
    let last = h.sink.last().unwrap();
    assert_eq!(last.message.as_deref(), Some(REJECTED_FRAMES_MESSAGE));
    assert!(h
        .sink
        .states()
        .iter()
        .all(|e| e.state != GraphicalState::Reconnecting));
}

#[tokio::test(start_paused = true)]
async fn user_disconnect_while_active_never_reconnects() {
    let h = open(serde_json::json!({}), Vec::new()).await;
    h.mgr.disconnect(&h.sid, h.sink.clone()).await.unwrap();
    idle().await;
    assert_eq!(h.ctl.dials(), 1);
    assert_eq!(last_state(&h.sink), Some(GraphicalState::Closed));
}

#[tokio::test(start_paused = true)]
async fn user_disconnect_during_backoff_cancels_the_retry() {
    let h = open(serde_json::json!({}), Vec::new()).await;
    h.ctl.drop_stream();
    wait_until("reconnecting", || {
        last_state(&h.sink) == Some(GraphicalState::Reconnecting)
    })
    .await;
    // Cancel before the 1 s backoff elapses.
    h.mgr.disconnect(&h.sid, h.sink.clone()).await.unwrap();
    idle().await;
    assert_eq!(h.ctl.dials(), 1, "the pending attempt was cancelled");
    assert_eq!(last_state(&h.sink), Some(GraphicalState::Closed));
    assert_eq!(h.mgr.session_count().await, 0);
}

#[tokio::test(start_paused = true)]
async fn reconnect_that_closes_before_painting_is_a_failed_attempt() {
    // A flapping server accepts the dial but drops before a frame. Counting
    // that as success would reset the budget on every dial and loop forever.
    let h = open(
        serde_json::json!({}),
        dials(MAX_RECONNECT_ATTEMPTS, || Dial::OkThenClose),
    )
    .await;
    h.ctl.drop_stream();
    wait_until("give up", || {
        last_state(&h.sink) == Some(GraphicalState::Disconnected)
    })
    .await;
    idle().await;
    assert_eq!(h.ctl.dials(), MAX_RECONNECT_ATTEMPTS + 1);
    assert_eq!(h.sink.tail(3), exhausted_tail());
}

// ── Typed failures reported after connect() returned (#3390) ─────────

#[tokio::test(start_paused = true)]
async fn async_auth_failure_after_redial_is_terminal_with_zero_retries() {
    // A password changed mid-session: the re-dial's `connect()` returns (the
    // RDP sidecar spawned), then the credential is rejected asynchronously.
    // That must rest in AuthFailed — not burn the remaining retries and end as
    // "Connection lost".
    let h = open(
        serde_json::json!({}),
        vec![
            Dial::OkThenFail(Fatal::Auth),
            Dial::OkThenFail(Fatal::Auth),
            Dial::OkThenFail(Fatal::Auth),
        ],
    )
    .await;
    h.ctl.drop_stream();
    wait_until("auth failed", || {
        last_state(&h.sink) == Some(GraphicalState::AuthFailed)
    })
    .await;
    idle().await;
    assert_eq!(h.ctl.dials(), 2, "no retry after an auth rejection");
    assert_eq!(
        h.sink.tail(3),
        vec![
            (GraphicalState::Reconnecting, 1),
            (GraphicalState::AuthFailed, 1)
        ]
    );
    assert_eq!(
        h.sink.last().unwrap().message.as_deref(),
        Some("Authentication failed")
    );
}

#[tokio::test(start_paused = true)]
async fn async_auth_failure_on_first_connect_rests_auth_failed() {
    let h = open_first(
        serde_json::json!({}),
        Dial::OkThenFail(Fatal::Auth),
        Vec::new(),
    )
    .await;
    wait_until("auth failed", || {
        last_state(&h.sink) == Some(GraphicalState::AuthFailed)
    })
    .await;
    idle().await;
    assert_eq!(
        h.ctl.dials(),
        1,
        "a first-connect auth rejection never re-dials"
    );
    assert_eq!(h.sink.tail(3), vec![(GraphicalState::AuthFailed, 0)]);
}

#[tokio::test(start_paused = true)]
async fn async_connect_failure_on_first_connect_rests_connect_failed() {
    let h = open_first(
        serde_json::json!({}),
        Dial::OkThenFail(Fatal::Connect),
        Vec::new(),
    )
    .await;
    wait_until("connect failed", || {
        last_state(&h.sink) == Some(GraphicalState::ConnectFailed)
    })
    .await;
    idle().await;
    assert_eq!(h.ctl.dials(), 1);
    assert_eq!(h.sink.tail(3), vec![(GraphicalState::ConnectFailed, 0)]);
    let message = h.sink.last().and_then(|e| e.message).unwrap_or_default();
    assert!(message.contains("tcp refused"), "{message}");
}

/// A typed asynchronous connect failure (#5380) rests in `ConnectFailed`
/// carrying the same `IpcErrorCode` the IPC envelope would, with the OS detail
/// (no `Spawn failed:` prefix) as the message.
#[tokio::test(start_paused = true)]
async fn typed_async_connect_failure_carries_its_code() {
    use crate::utils::errors::IpcErrorCode;
    let cases = [
        (ConnectFailureKind::Refused, IpcErrorCode::Refused),
        (ConnectFailureKind::Unreachable, IpcErrorCode::Unreachable),
        (ConnectFailureKind::Dns, IpcErrorCode::Dns),
        (ConnectFailureKind::Timeout, IpcErrorCode::Timeout),
    ];
    for (kind, code) in cases {
        let h = open_first(
            serde_json::json!({}),
            Dial::OkThenFail(Fatal::Typed(kind)),
            Vec::new(),
        )
        .await;
        wait_until("connect failed", || {
            last_state(&h.sink) == Some(GraphicalState::ConnectFailed)
        })
        .await;
        idle().await;
        let last = h.sink.last().expect("a resting state");
        assert_eq!(last.code, Some(code), "{kind:?}");
        assert_eq!(last.message.as_deref(), Some(TYPED_DETAIL));
        let json = serde_json::to_value(&last).expect("serialize");
        assert_eq!(json["code"], kind.code());
    }
}

/// An unclassified failure and an auth rejection keep today's shape: no code
/// for the former, `auth_failed` for the latter (#5380).
#[tokio::test(start_paused = true)]
async fn untyped_and_auth_failures_carry_the_expected_code() {
    use crate::utils::errors::IpcErrorCode;
    let h = open_first(
        serde_json::json!({}),
        Dial::OkThenFail(Fatal::Connect),
        Vec::new(),
    )
    .await;
    wait_until("connect failed", || {
        last_state(&h.sink) == Some(GraphicalState::ConnectFailed)
    })
    .await;
    let last = h.sink.last().expect("a resting state");
    assert_eq!(last.code, None);
    let json = serde_json::to_value(&last).expect("serialize");
    assert!(json.get("code").is_none(), "{json}");

    let h = open_first(
        serde_json::json!({}),
        Dial::OkThenFail(Fatal::Auth),
        Vec::new(),
    )
    .await;
    wait_until("auth failed", || {
        last_state(&h.sink) == Some(GraphicalState::AuthFailed)
    })
    .await;
    assert_eq!(
        h.sink.last().and_then(|e| e.code),
        Some(IpcErrorCode::AuthFailed)
    );
}

#[tokio::test(start_paused = true)]
async fn async_connect_failure_on_redial_is_still_retried() {
    // Only a credential rejection is terminal on a re-dial; an unreachable
    // host keeps using the retry budget, as before.
    let fail = || Dial::OkThenFail(Fatal::Connect);
    let h = open(serde_json::json!({}), dials(MAX_RECONNECT_ATTEMPTS, fail)).await;
    h.ctl.drop_stream();
    wait_until("give up", || {
        last_state(&h.sink) == Some(GraphicalState::Disconnected)
    })
    .await;
    idle().await;
    assert_eq!(h.ctl.dials(), MAX_RECONNECT_ATTEMPTS + 1);
    assert_eq!(h.sink.tail(3), exhausted_tail());
}

// ── Server protocol errors are terminal and carry their reason (#3479) ──

/// No `Reconnecting` state was ever emitted.
fn never_reconnected(sink: &Sink) -> bool {
    sink.states()
        .iter()
        .all(|e| e.state != GraphicalState::Reconnecting)
}

#[tokio::test(start_paused = true)]
async fn protocol_error_mid_session_rests_disconnected_with_reason_and_zero_retries() {
    let h = open(serde_json::json!({}), vec![Dial::Ok, Dial::Ok, Dial::Ok]).await;
    h.ctl.send_frame().await;
    wait_until("first frame", || h.sink.frames.load(Ordering::SeqCst) == 1).await;

    h.ctl.fail_live(Fatal::Protocol);
    wait_until("disconnected", || {
        last_state(&h.sink) == Some(GraphicalState::Disconnected)
    })
    .await;
    idle().await;
    assert_eq!(h.ctl.dials(), 1, "never re-dial into a protocol error");
    assert!(never_reconnected(&h.sink));
    assert_eq!(h.sink.tail(3), vec![(GraphicalState::Disconnected, 0)]);
    assert_eq!(
        h.sink.last().unwrap().message.as_deref(),
        Some(PROTOCOL_REASON)
    );
}

#[tokio::test(start_paused = true)]
async fn protocol_error_on_first_connect_rests_disconnected_with_reason() {
    let h = open_first(
        serde_json::json!({}),
        Dial::OkThenFail(Fatal::Protocol),
        Vec::new(),
    )
    .await;
    wait_until("disconnected", || {
        last_state(&h.sink) == Some(GraphicalState::Disconnected)
    })
    .await;
    idle().await;
    assert_eq!(h.ctl.dials(), 1);
    assert_eq!(h.sink.tail(3), vec![(GraphicalState::Disconnected, 0)]);
    assert_eq!(
        h.sink.last().unwrap().message.as_deref(),
        Some(PROTOCOL_REASON)
    );
}

#[tokio::test(start_paused = true)]
async fn protocol_error_on_redial_stops_the_retry_loop() {
    // A transport drop is retried; the re-dial then meets a protocol error,
    // which ends the loop at once instead of spending the remaining budget.
    let h = open(
        serde_json::json!({}),
        vec![
            Dial::OkThenFail(Fatal::Protocol),
            Dial::OkThenFail(Fatal::Protocol),
            Dial::OkThenFail(Fatal::Protocol),
        ],
    )
    .await;
    h.ctl.drop_stream();
    wait_until("disconnected", || {
        last_state(&h.sink) == Some(GraphicalState::Disconnected)
    })
    .await;
    idle().await;
    assert_eq!(
        h.ctl.dials(),
        2,
        "one retry for the drop, none for the error"
    );
    assert_eq!(
        h.sink.tail(3),
        vec![
            (GraphicalState::Reconnecting, 1),
            (GraphicalState::Disconnected, 1)
        ]
    );
    assert_eq!(
        h.sink.last().unwrap().message.as_deref(),
        Some(PROTOCOL_REASON)
    );
}

#[tokio::test(start_paused = true)]
async fn transport_drop_without_a_typed_reason_is_still_retried() {
    // The same mid-session end, minus the protocol reason: an ordinary drop
    // keeps the normal retry behaviour.
    let h = open(serde_json::json!({}), vec![Dial::Ok]).await;
    h.ctl.send_frame().await;
    wait_until("first frame", || h.sink.frames.load(Ordering::SeqCst) == 1).await;
    h.ctl.drop_stream();
    wait_until("re-dial", || h.ctl.dials() == 2).await;
    h.ctl.send_frame().await;
    wait_until("active again", || {
        last_state(&h.sink) == Some(GraphicalState::Active)
    })
    .await;
    assert!(!never_reconnected(&h.sink));
}

// ── A deliberate server end is not a drop (#4321) ─────────────────────

#[tokio::test(start_paused = true)]
async fn server_close_mid_session_rests_server_closed_with_zero_retries() {
    // A remote logoff / admin disconnect must not be re-dialled: that would log
    // the user straight back in. It rests in ServerClosed with the reason.
    let h = open(serde_json::json!({}), vec![Dial::Ok, Dial::Ok]).await;
    h.ctl.send_frame().await;
    wait_until("first frame", || h.sink.frames.load(Ordering::SeqCst) == 1).await;

    h.ctl.fail_live(Fatal::ServerClosed);
    wait_until("server closed", || {
        last_state(&h.sink) == Some(GraphicalState::ServerClosed)
    })
    .await;
    idle().await;
    assert_eq!(h.ctl.dials(), 1, "never re-dial after a server close");
    assert!(never_reconnected(&h.sink));
    assert_eq!(h.sink.tail(3), vec![(GraphicalState::ServerClosed, 0)]);
    assert_eq!(
        h.sink.last().unwrap().message.as_deref(),
        Some(SERVER_CLOSE_REASON)
    );
}

#[tokio::test(start_paused = true)]
async fn server_close_on_first_connect_rests_server_closed() {
    // The server ends the session on purpose before any frame (another
    // client took it over): rest instead of looping on re-dials.
    let h = open_first(
        serde_json::json!({}),
        Dial::OkThenFail(Fatal::ServerClosed),
        vec![Dial::Ok],
    )
    .await;
    wait_until("server closed", || {
        last_state(&h.sink) == Some(GraphicalState::ServerClosed)
    })
    .await;
    idle().await;
    assert_eq!(h.ctl.dials(), 1);
    assert_eq!(h.sink.tail(3), vec![(GraphicalState::ServerClosed, 0)]);
}

#[tokio::test(start_paused = true)]
async fn server_close_on_redial_stops_the_retry_loop() {
    // A network loss is retried; if the re-dialled server then ends the
    // session on purpose, the loop stops instead of spending the budget.
    let h = open(
        serde_json::json!({}),
        vec![Dial::OkThenFail(Fatal::ServerClosed), Dial::Ok, Dial::Ok],
    )
    .await;
    h.ctl.drop_stream();
    wait_until("server closed", || {
        last_state(&h.sink) == Some(GraphicalState::ServerClosed)
    })
    .await;
    idle().await;
    assert_eq!(h.ctl.dials(), 2, "one retry for the drop, none after");
    assert_eq!(
        h.sink.tail(3),
        vec![
            (GraphicalState::Reconnecting, 1),
            (GraphicalState::ServerClosed, 1)
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn network_loss_retries_and_recovers_within_the_budget() {
    // The same mid-session end without a typed reason is a network loss: it
    // retries on the shared schedule and the session comes back.
    let refused = || Dial::Err(SessionError::ConnectionFailed("unreachable".into()));
    let mut redials = dials(2, refused);
    redials.push(Dial::Ok);
    let h = open(serde_json::json!({}), redials).await;
    h.ctl.send_frame().await;
    wait_until("first frame", || h.sink.frames.load(Ordering::SeqCst) == 1).await;
    h.ctl.drop_stream();
    wait_until("third re-dial", || h.ctl.dials() == 4).await;
    h.ctl.send_frame().await;
    wait_until("active again", || {
        last_state(&h.sink) == Some(GraphicalState::Active)
    })
    .await;
    assert_eq!(
        h.sink.tail(3),
        vec![
            (GraphicalState::Reconnecting, 1),
            (GraphicalState::Reconnecting, 2),
            (GraphicalState::Reconnecting, 3),
            (GraphicalState::Active, 0),
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn user_stop_during_a_redial_never_reconnects() {
    // The user's Stop wins over Auto-Reconnect (maintainer decision): stopping
    // while an attempt is dialling ends the session for good.
    let h = open(serde_json::json!({}), vec![Dial::Ok, Dial::Ok]).await;
    h.ctl.drop_stream();
    wait_until("re-dial", || h.ctl.dials() == 2).await;
    h.mgr.disconnect(&h.sid, h.sink.clone()).await.unwrap();
    idle().await;
    assert_eq!(h.ctl.dials(), 2, "no attempt after the Stop");
    assert_eq!(last_state(&h.sink), Some(GraphicalState::Closed));
    assert_eq!(h.mgr.session_count().await, 0);
}

#[tokio::test(start_paused = true)]
async fn initial_connect_auth_rejection_emits_auth_failed() {
    // A synchronous first-connect rejection (a wrong VNC password) is typed
    // AuthFailed, not ConnectFailed, and returns the coded auth error.
    let ctl = Arc::new(Control::default());
    ctl.script([Dial::Err(SessionError::AuthFailed)]);
    let mgr = GraphicalSessionManager::new(
        Arc::new(fake_registry(&ctl)),
        Arc::new(RdpTrustStore::in_memory()),
    )
    .with_jitter(|| 0.0);
    let sink = Sink::default();
    let err = mgr
        .connect(FAKE, serde_json::json!({}), sink.clone())
        .await
        .expect_err("auth rejection");
    assert!(
        matches!(err, crate::utils::errors::TerminalError::AuthFailed(_)),
        "{err:?}"
    );
    assert_eq!(
        sink.tail(0),
        vec![
            (GraphicalState::Connecting, 0),
            (GraphicalState::Authenticating, 0),
            (GraphicalState::AuthFailed, 0),
        ]
    );

    ctl.script([Dial::Err(SessionError::ConnectionFailed("refused".into()))]);
    let sink = Sink::default();
    let err = mgr
        .connect(FAKE, serde_json::json!({}), sink.clone())
        .await
        .expect_err("transport failure");
    assert!(
        matches!(
            err,
            crate::utils::errors::TerminalError::ConnectionFailed(_)
        ),
        "{err:?}"
    );
    assert_eq!(last_state(&sink), Some(GraphicalState::ConnectFailed));
}

/// Held-input release tests (#3402), sharing this file's fake backend.
#[path = "graphical_held_input_session_tests.rs"]
mod held_input;

/// Waiting side-channel transfers resuming on an automatic reconnect (#4230).
#[path = "graphical_reconnect_resume_tests.rs"]
mod reconnect_resume;

/// The browse side channel following the session's lifecycle (#4384).
#[path = "graphical_side_channel_lifecycle_tests.rs"]
mod side_channel_lifecycle;

/// Failures that wait on the user stop auto-reconnect (#6756).
#[path = "graphical_supervisor_decision_tests.rs"]
mod user_decision;

/// The reconnecting tab's countdown, last-attempt reason and Retry now (#9388).
#[path = "graphical_reconnect_progress_tests.rs"]
mod reconnect_progress;
