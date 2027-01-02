//! Graphical (remote-desktop) session manager.
//!
//! The framebuffer-oriented analogue of [`SessionManager`](super::manager::SessionManager):
//! it owns live graphical sessions keyed by session id, drives the shared
//! [`SessionStateMachine`], and fans the backend's frame / cursor / clipboard /
//! state changes out to the frontend: frames and cursor updates as binary
//! messages on the session's frame channel
//! ([`remote_desktop_frames`](super::remote_desktop_frames), #4291), clipboard
//! and state as Tauri events (`remote-desktop-clipboard`,
//! `remote-desktop-state`).
//!
//! It is protocol-blind: a session is created through the same
//! [`ConnectionTypeRegistry`] as every other connection, and its framebuffer
//! surface is reached via [`ConnectionType::graphical()`]. Registration is
//! additive/data-driven, so VNC (#1681) and RDP (#1682) plug in with no edit
//! here.
//!
//! Each session's pumps and its auto-reconnect loop run in one
//! [`Supervisor`](super::graphical_supervisor::Supervisor) task (#3364), which
//! drives the unified reconnect engine after an unexpected drop.

use std::collections::HashMap;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use serde::Serialize;
use tauri::Emitter;
use tokio::sync::{Mutex, Notify};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;
use tracing::{debug, info, warn};

use termihub_core::connection::{
    auto_reconnect_enabled, clipboard_sync_enabled, fixed_resolution_requested,
    multi_monitor_requested, schema_offers_file_side_channel, CertPrompt, CertPromptReceiver,
    ClipboardImage, ClipboardTextReceiver, ConnectionType, ConnectionTypeRegistry, CursorUpdate,
    FrameUpdate, GraphicalState, InputEvent, MonitorLayout, MonitorRect, RemoteClipboardFile,
    SessionStateMachine, CONNECT_TIMEOUT_KEY,
};
use termihub_core::errors::{ConnectFailureKind, SessionError};

use crate::session::agent_port_forward::{
    agent_route, rewrite_for_forward, AgentClientTransport, AgentPortForward, AgentRoute,
    ForwardTransport,
};
use crate::session::frame_guard::{CursorGuard, FrameGuard, FrameVerdict};
use crate::session::graphical_file_channel::{
    resolve_file_channel_routed, AgentFileRoute, AgentFiles, BackendSideChannel,
    FileChannelContext, LinkedResolver, LinkedSshCache, LinkedSshSource, RemoteDesktopFileChannel,
    SideChannelSsh,
};
use crate::session::graphical_held_input::{deliver_releases, lock_held, SharedHeldInput};
use crate::session::graphical_supervisor::{
    Generation, LastSize, PumpEnd, RequestedSize, Supervisor, RECONNECT_DIAL_TIMEOUT,
};
#[cfg(all(test, feature = "mock-remote-desktop"))]
use crate::session::rdp_trust_store::DEFAULT_RDP_PORT;
use crate::session::rdp_trust_store::{trust_key, RdpTrustStore, TrustLookup};
use crate::session::remote_desktop_frames::{encode_cursor, RemoteDesktopFrameChannels};
use crate::terminal::agent_manager::AgentRpcClient;
use crate::utils::errors::{IpcErrorCode, TerminalError};

/// Maximum concurrent graphical sessions.
const MAX_GRAPHICAL_SESSIONS: usize = 16;

/// Default bound on the initial graphical connect — TCP connect (or SSH
/// tunnel / agent forward), TLS and the RFB handshake and auth — when the
/// settings carry no `connectTimeoutSecs` (#4298). The same bound
/// every automatic re-dial already has, so a first connect and a reconnect give
/// up on an unresponsive host alike.
pub(crate) const DEFAULT_GRAPHICAL_CONNECT_TIMEOUT: Duration = RECONNECT_DIAL_TIMEOUT;

/// Upper cap on a configured graphical connect timeout, so a typo can never
/// make the connect effectively unbounded again.
pub(crate) const MAX_GRAPHICAL_CONNECT_TIMEOUT: Duration = Duration::from_secs(600);

/// The connect timeout for a graphical connect: the unified
/// `connectTimeoutSecs` setting (#2901) when it is a positive whole number of
/// seconds (capped at [`MAX_GRAPHICAL_CONNECT_TIMEOUT`]), otherwise
/// [`DEFAULT_GRAPHICAL_CONNECT_TIMEOUT`].
pub(crate) fn graphical_connect_timeout(settings: &serde_json::Value) -> Duration {
    settings
        .get(CONNECT_TIMEOUT_KEY)
        .and_then(serde_json::Value::as_u64)
        .filter(|secs| *secs > 0)
        .map(|secs| Duration::from_secs(secs).min(MAX_GRAPHICAL_CONNECT_TIMEOUT))
        .unwrap_or(DEFAULT_GRAPHICAL_CONNECT_TIMEOUT)
}

/// Cancellation tokens of in-flight graphical connects, keyed by the
/// frontend-supplied `connect_id` (#4298).
type ConnectingMap = Arc<StdMutex<HashMap<String, CancellationToken>>>;

/// Removes a `connect_id` from the [`ConnectingMap`] when its connect attempt
/// ends (success, failure, timeout or cancellation) — RAII so every early
/// return clears it.
struct ConnectingGuard {
    map: ConnectingMap,
    id: String,
}

impl Drop for ConnectingGuard {
    fn drop(&mut self) {
        if let Ok(mut map) = self.map.lock() {
            map.remove(&self.id);
        }
    }
}

/// How an initial connect ended without connecting (#4298).
enum ConnectAbort {
    /// The backend reported an error.
    Backend(SessionError),
    /// The connect timeout elapsed first.
    TimedOut(Duration),
    /// The connect was cancelled by its `connect_id`.
    Cancelled,
}

// ── Event payloads ─────────────────────────────────────────────────

/// A frame update for one session, handed to [`GraphicalEventSink::emit_frame`].
/// The app sink encodes it as a binary channel message (#4291).
#[derive(Debug, Clone, Serialize)]
pub struct RemoteDesktopFrameEvent {
    pub session_id: String,
    #[serde(flatten)]
    pub frame: FrameUpdate,
}

/// A cursor update for one session, handed to
/// [`GraphicalEventSink::emit_cursor`] (sent binary, like frames).
#[derive(Debug, Clone, Serialize)]
pub struct RemoteDesktopCursorEvent {
    pub session_id: String,
    #[serde(flatten)]
    pub cursor: CursorUpdate,
}

/// `remote-desktop-clipboard` payload (remote → local text).
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct RemoteDesktopClipboardEvent {
    pub session_id: String,
    pub text: String,
}

/// `remote-desktop-state` payload: the current lifecycle state plus the
/// reconnect attempt counter (for the reconnect overlay) and an optional
/// human-readable message (auth/connect failures).
///
/// Fields stay snake_case (like `terminal-output`/`terminal-exit`); the
/// frontend `events.ts` wrapper renames to camelCase. The `state` value itself
/// is a camelCase-serialized [`GraphicalState`] (e.g. `"connectFailed"`).
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct RemoteDesktopStateEvent {
    pub session_id: String,
    #[cfg_attr(test, ts(type = "import(\"./GraphicalState\").GraphicalState"))]
    pub state: GraphicalState,
    pub reconnect_attempt: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub message: Option<String>,
    /// The typed failure category of a `connectFailed` / `authFailed` state
    /// (#5380) — the same [`IpcErrorCode`] the structured IPC error envelope
    /// carries (`refused`, `unreachable`, `dns`, `timeout`, `auth_failed`, …),
    /// so the frontend shows the same heading and hint a terminal tab does,
    /// with `message` as the OS detail. Absent for an unclassified failure and
    /// for every non-failure state.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "import(\"./IpcErrorCode\").IpcErrorCode"))]
    pub code: Option<IpcErrorCode>,
    /// Milliseconds until the auto-reconnect loop's next re-dial, on a
    /// `reconnecting` state that waits out its backoff (#9388), so the tab
    /// counts down like a terminal's reconnect strip. On such a state
    /// `message` and `code` describe why the previous attempt failed. Absent
    /// for every other state.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "number"))]
    pub next_attempt_in_ms: Option<u64>,
}

/// The typed [`IpcErrorCode`] a graphical connect failure carries on its
/// `remote-desktop-state` event (#5380), from the same classification the IPC
/// error envelope uses: a credential rejection is `auth_failed`, a typed core
/// connect failure ([`SessionError::Classified`]) its kind's code. Any other
/// error is unclassified (`None`), and the frontend falls back to the generic
/// "Connection failed".
pub(crate) fn failure_code(err: &SessionError) -> Option<IpcErrorCode> {
    match err {
        e if e.is_auth_failed() => Some(IpcErrorCode::AuthFailed),
        other => other
            .connect_failure_kind()
            .map(IpcErrorCode::from_connect_failure_kind),
    }
}

/// The user-facing detail of a graphical connect failure: a typed failure's
/// own description, without the `Spawn failed:` prefix its `Display` adds
/// (#5183) — the UI supplies the headline from the code.
pub(crate) fn failure_message(err: &SessionError) -> String {
    match err.connect_failure_kind() {
        Some(_) => err.user_message(),
        None => err.to_string(),
    }
}

/// `remote-desktop-cert-prompt` payload: an untrusted server certificate needs
/// an interactive trust decision (#1767). The frontend renders an accept-once /
/// accept-for-host / reject dialog and replies via `remote_desktop_cert_decision`.
///
/// `changed` distinguishes first contact (`false`) from a *changed* fingerprint
/// for a previously-trusted host (`true`) — the possible-MITM case the dialog
/// warns about prominently.
///
/// `previous_fingerprints` carries the fingerprint(s) termiHub's RDP trust store
/// remembered for this host when the presented certificate *changed*, so the
/// dialog can show the previously-trusted one beside the new one (#6792). It
/// comes from the local trust store only, never from the server, and is absent
/// on first contact.
///
/// `redirected_from` and `redirect_hop` are set when `host` is a server the
/// session was redirected to (#5137) rather than the connection's own host:
/// the server that sent the session on, and which redirection of the session
/// it was, counted from 1 (#8475). They only explain the prompt; the trust
/// decision still keys on `host` and the fingerprint.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct RemoteDesktopCertPromptEvent {
    pub session_id: String,
    pub host: String,
    pub fingerprint: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub subject: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub issuer: Option<String>,
    pub changed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub previous_fingerprints: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub redirected_from: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub redirect_hop: Option<u32>,
}

/// The redirect context of a certificate prompt (#8475): the server that sent
/// the session on and the hop, kept only when the prompt names a redirect
/// target (`redirected_to`). A prompt for the connection's own host never
/// claims a redirect, whatever the backend sent.
pub(crate) fn redirect_context(
    redirected_to: Option<&str>,
    redirected_from: Option<String>,
    redirect_hop: Option<u32>,
) -> (Option<String>, Option<u32>) {
    if redirected_to.is_some() {
        (redirected_from, redirect_hop)
    } else {
        (None, None)
    }
}

// ── Event sink abstraction (for test injection) ────────────────────

/// Abstracts frontend event delivery so the manager is unit-testable without a
/// Tauri runtime. The production impl wraps `tauri::AppHandle`.
pub trait GraphicalEventSink: Clone + Send + Sync + 'static {
    /// Emit a decoded frame update.
    fn emit_frame(&self, event: &RemoteDesktopFrameEvent);
    /// Emit a cursor update.
    fn emit_cursor(&self, event: &RemoteDesktopCursorEvent);
    /// Emit a remote → local clipboard update.
    fn emit_clipboard(&self, event: &RemoteDesktopClipboardEvent);
    /// Emit a lifecycle state change.
    fn emit_state(&self, event: &RemoteDesktopStateEvent);
    /// Emit an interactive server-certificate trust prompt (#1767).
    fn emit_cert_prompt(&self, event: &RemoteDesktopCertPromptEvent);
    /// Put a remote copy on the host OS clipboard (#6927).
    ///
    /// Called only by the clipboard pump, which runs only while the
    /// connection's Clipboard Sync is on, so sync off never touches the local
    /// clipboard. Sinks without an OS clipboard (tests, adapters) keep the
    /// default no-op.
    fn write_local_clipboard(&self, _text: &str) {}
}

/// Emit a graphical event only to the window that controls `session_id`
/// (#3388 single-attach for windows), falling back to a broadcast for an
/// **unclaimed** session — the same targeting `terminal-output` uses.
///
/// Used for the session's *content* (clipboard echo, cert prompts; frames and
/// cursor take the same scoping on their binary channel, #4291): a window another window has taken the session over from is
/// evicted, so it must neither keep streaming the desktop nor see the remote
/// clipboard. Its canvas simply freezes on the last frame under the "Taken over
/// by another window" overlay; on Reclaim it re-sends its size and requests a
/// full frame (`remote_desktop_request_full_frame`), which then targets it.
/// Lifecycle state stays broadcast (see [`GraphicalEventSink::emit_state`]).
fn emit_owner_scoped<R: tauri::Runtime, P: Serialize + Clone>(
    app: &tauri::AppHandle<R>,
    event: &str,
    session_id: &str,
    payload: &P,
) {
    use crate::window::{OutputEmitTarget, WindowManager};
    use tauri::Manager;
    let target = app
        .try_state::<WindowManager>()
        .map(|wm| wm.output_target(session_id))
        .unwrap_or(OutputEmitTarget::Broadcast);
    let _ = match target {
        OutputEmitTarget::Window(label) => {
            app.emit_to(tauri::EventTarget::labeled(label), event, payload)
        }
        OutputEmitTarget::Broadcast => app.emit(event, payload),
    };
}

/// Send an encoded frame / cursor message over the session's binary frame
/// channels (#4291), with the same owner scoping as [`emit_owner_scoped`].
fn send_binary_owner_scoped<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    session_id: &str,
    send: impl FnOnce(&RemoteDesktopFrameChannels, &crate::window::OutputEmitTarget),
) {
    use crate::window::{OutputEmitTarget, WindowManager};
    use tauri::Manager;
    let Some(channels) = app.try_state::<RemoteDesktopFrameChannels>() else {
        return;
    };
    // Skip the encode (a full-frame copy) when no window is listening.
    if channels.subscriber_count(session_id) == 0 {
        return;
    }
    let target = app
        .try_state::<WindowManager>()
        .map(|wm| wm.output_target(session_id))
        .unwrap_or(OutputEmitTarget::Broadcast);
    send(&channels, &target);
}

impl<R: tauri::Runtime> GraphicalEventSink for tauri::AppHandle<R> {
    /// Frames ride the session's binary channel, not a JSON event (#4291).
    fn emit_frame(&self, event: &RemoteDesktopFrameEvent) {
        send_binary_owner_scoped(self, &event.session_id, |channels, target| {
            channels.send_frame(&event.session_id, target, &event.frame);
        });
    }
    /// Cursor updates share the frame channel, so a shape is binary too.
    fn emit_cursor(&self, event: &RemoteDesktopCursorEvent) {
        send_binary_owner_scoped(self, &event.session_id, |channels, target| {
            channels.send(&event.session_id, target, encode_cursor(&event.cursor));
        });
    }
    fn emit_clipboard(&self, event: &RemoteDesktopClipboardEvent) {
        emit_owner_scoped(self, "remote-desktop-clipboard", &event.session_id, event);
    }
    /// Broadcast (not owner-scoped): every window rendering the session tracks
    /// its lifecycle, so an evicted window that reclaims mid-reconnect lands on
    /// the correct overlay immediately.
    fn emit_state(&self, event: &RemoteDesktopStateEvent) {
        let _ = self.emit("remote-desktop-state", event);
    }
    fn emit_cert_prompt(&self, event: &RemoteDesktopCertPromptEvent) {
        emit_owner_scoped(self, "remote-desktop-cert-prompt", &event.session_id, event);
    }
    fn write_local_clipboard(&self, text: &str) {
        use tauri_plugin_clipboard_manager::ClipboardExt;
        if let Err(e) = self.clipboard().write_text(text.to_string()) {
            warn!("remote clipboard text not written to the local clipboard: {e}");
        }
    }
}

// ── Session record ─────────────────────────────────────────────────

/// The cert prompt awaiting the user's verdict, held so
/// [`cert_decision`](GraphicalSessionManager::cert_decision) can persist its
/// host + fingerprint on "Accept for host" (#1767), and so a tab that subscribed
/// after the prompt event fired can still fetch it
/// ([`pending_cert_prompt`](GraphicalSessionManager::pending_cert_prompt), #4004).
pub(crate) type PendingCert = Arc<Mutex<Option<RemoteDesktopCertPromptEvent>>>;

/// A live graphical session.
struct GraphicalSession {
    /// The connected backend, shared so command handlers can drive input /
    /// resize / clipboard while the pump tasks run independently.
    connection: Arc<Mutex<Box<dyn ConnectionType>>>,
    /// The shared lifecycle state machine.
    state: Arc<Mutex<SessionStateMachine>>,
    /// The session's supervisor task (pumps + auto-reconnect loop, #3364),
    /// aborted on disconnect — which also aborts its side pumps.
    tasks: Vec<JoinHandle<()>>,
    /// The last requested pixel size, re-sent after an auto-reconnect.
    last_size: LastSize,
    /// The user pinned this session to a fixed resolution or to a
    /// multi-monitor layout (#3696): resize requests are refused, so neither the
    /// live session nor an auto-reconnect (which re-dials with the same
    /// settings) ever leaves the configured size.
    fixed_resolution: bool,
    /// Backend type id (for diagnostics).
    type_id: String,
    /// The certificate prompt currently awaiting a user decision, if any (#1767).
    pending_cert: PendingCert,
    /// The clipboard text the frontend already knows (#4836): a local send
    /// records it so the remote's echo is not pushed back as a "change".
    last_clipboard: LastClipboard,
    /// Keys / pointer buttons currently held on the remote (#3402), released
    /// on takeover, reconnect, and explicit release-all.
    held: SharedHeldInput,
    /// The agent port forward carrying this session's transport when it is
    /// routed through an agent (#3241). Held for the session's lifetime and
    /// dropped with it, which closes the tunnel.
    _forward: Option<AgentPortForward>,
    /// What file-transfer route resolution needs from the settings (#4191).
    file_channel: FileChannelContext,
    /// The saved connection the session was opened from (#4205), bound after
    /// connect; a side-channel transfer records it so a relaunch after a
    /// restart can wait for a session of the same connection.
    saved_connection_id: Option<String>,
    /// The SSH session of the saved SSH connection a direct session links as
    /// its file route (#4194), once opened; dropped with the session.
    linked_ssh: LinkedSshCache,
    /// Ends the auto-reconnect loop's backoff wait at once (#9388): the tab's
    /// Retry now.
    retry_now: Arc<Notify>,
}

/// What an agent-routed connect hands the shared connect path (#3241).
struct Routed {
    forward: AgentPortForward,
    /// The real target host, keying the RDP certificate trust store (the
    /// backend itself dials `127.0.0.1`).
    trust_host: String,
    /// The real target port, keying the trust store with the host (#10137).
    trust_port: u16,
    /// The agent route, for the file-transfer side channel (#4191).
    file_route: AgentFileRoute,
}

/// Told the saved connection of a session an automatic reconnect brought
/// back to `Active` (#4230), so waiting side-channel transfers of that
/// connection can resume. Installed once at boot
/// ([`GraphicalSessionManager::with_reactivated_hook`]).
pub type ReactivatedHook = Arc<dyn Fn(&str) + Send + Sync>;

/// Called by a session's frame pump when its reconnected generation goes
/// `Reconnecting` → `Active` (#4230).
pub(crate) type OnReactivated = Arc<dyn Fn() + Send + Sync>;

/// What a reconnected generation's frame pump needs to lift the session back
/// to `Active` on its first admitted frame (#3364).
pub(crate) struct Activation {
    /// The session's lifecycle state machine.
    pub(crate) state: Arc<Mutex<SessionStateMachine>>,
    /// Told once the session is `Active` again (#4230).
    pub(crate) on_active: Option<OnReactivated>,
}

/// Manages live graphical remote-desktop sessions.
#[derive(Clone)]
pub struct GraphicalSessionManager {
    sessions: Arc<Mutex<HashMap<String, GraphicalSession>>>,
    registry: Arc<ConnectionTypeRegistry>,
    /// Persisted per-host RDP certificate trust store (#1767).
    trust_store: Arc<RdpTrustStore>,
    /// Backoff jitter source handed to every session's reconnect loop
    /// (#3730). Production draws from the thread RNG; tests pin it.
    jitter: fn() -> f64,
    /// Told when an automatic reconnect brings a session of a saved
    /// connection back to `Active` (#4230).
    reactivated: Option<ReactivatedHook>,
    /// Where a direct session's linked saved SSH connection (#4194) is looked
    /// up; without it a link counts as no route.
    linked_ssh: Option<Arc<dyn LinkedSshSource>>,
    /// Cancellation tokens of initial connects still in flight, keyed by
    /// `connect_id`, so closing or cancelling a connecting tab aborts it
    /// (#4298).
    connecting: ConnectingMap,
    /// The file side channels open for browsing and how to re-open one
    /// (#4384): the session's own lifecycle re-opens a registration after an
    /// automatic reconnect and drops it when the session ends.
    side_channels: Option<side_channels::SideChannelLifecycle>,
}

impl GraphicalSessionManager {
    /// Create a new manager over the given connection-type registry, persisting
    /// RDP certificate trust to `trust_store`.
    pub fn new(registry: Arc<ConnectionTypeRegistry>, trust_store: Arc<RdpTrustStore>) -> Self {
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
            registry,
            trust_store,
            jitter: termihub_core::reconnect_backoff::system_jitter,
            reactivated: None,
            linked_ssh: None,
            connecting: Arc::default(),
            side_channels: None,
        }
    }

    /// Cancel an in-flight initial connect by its `connect_id` (#4298).
    ///
    /// Aborts the TCP connect / tunnel / TLS / RFB handshake promptly; the
    /// connect then fails with "Connection cancelled" and its socket and
    /// partial session are dropped. Returns whether a connect with that id was
    /// in flight.
    pub fn cancel_connecting(&self, connect_id: &str) -> bool {
        let token = self
            .connecting
            .lock()
            .ok()
            .and_then(|map| map.get(connect_id).cloned());
        match token {
            Some(token) => {
                token.cancel();
                true
            }
            None => false,
        }
    }

    /// Register a cancellation token for `connect_id`, returning it with the
    /// guard that unregisters it. `None` connects are not cancellable by id.
    fn register_connecting(
        &self,
        connect_id: Option<&str>,
    ) -> (CancellationToken, Option<ConnectingGuard>) {
        let token = CancellationToken::new();
        let guard = connect_id.filter(|id| !id.is_empty()).map(|id| {
            if let Ok(mut map) = self.connecting.lock() {
                map.insert(id.to_string(), token.clone());
            }
            ConnectingGuard {
                map: self.connecting.clone(),
                id: id.to_string(),
            }
        });
        (token, guard)
    }

    /// Install where a direct session's linked saved SSH connection is looked
    /// up (#4194) — the app's saved connections and credential store.
    pub(crate) fn with_linked_ssh_source(mut self, source: Arc<dyn LinkedSshSource>) -> Self {
        self.linked_ssh = Some(source);
        self
    }

    /// Install the hook told the saved connection of a session an automatic
    /// reconnect brought back to `Active` (#4230). A fresh connect does not
    /// call it — `remote_desktop_connect` raises that trigger itself — and a
    /// session not bound to a saved connection never does.
    pub fn with_reactivated_hook(mut self, hook: ReactivatedHook) -> Self {
        self.reactivated = Some(hook);
        self
    }

    /// The callback a session's supervisor runs when an automatic reconnect
    /// lifts `session_id` back to `Active`: it tells the hook the saved
    /// connection the session is bound to (#4230), and re-opens the session's
    /// file side channel on the new tunnel / agent link when one is open
    /// (#4384). `None` when neither is installed.
    fn on_reactivated(&self, session_id: &str) -> Option<OnReactivated> {
        if self.reactivated.is_none() && self.side_channels.is_none() {
            return None;
        }
        // Weak: the supervisor task must not keep the session map alive.
        let weak = side_channels::WeakManager::new(self);
        let session_id = session_id.to_string();
        Some(Arc::new(move || {
            let Some(manager) = weak.upgrade() else {
                return;
            };
            let session_id = session_id.clone();
            // Not app-owned (#3105): a one-shot lookup that ends on its own.
            tokio::spawn(async move {
                if let Some(hook) = manager.reactivated.clone() {
                    let saved = manager.saved_connection_of(&session_id).await;
                    if let Some(connection_id) = saved {
                        debug!(session_id, connection_id, "graphical session reconnected");
                        hook(&connection_id);
                    }
                }
                manager.reopen_side_channel(&session_id).await;
            });
        }))
    }

    /// Replace the reconnect backoff jitter source — for deterministic
    /// paused-time tests (a draw of `0.0` yields the nominal schedule).
    #[cfg(test)]
    pub(crate) fn with_jitter(mut self, jitter: fn() -> f64) -> Self {
        self.jitter = jitter;
        self
    }

    /// The RDP certificate trust store backing this manager, for the
    /// trust-management commands (#1784).
    pub fn trust_store(&self) -> &Arc<RdpTrustStore> {
        &self.trust_store
    }

    /// Number of live graphical sessions.
    pub async fn session_count(&self) -> usize {
        self.sessions.lock().await.len()
    }

    /// Connect a new graphical session and start fanning its events out.
    ///
    /// Returns the new session id. Drives the state machine through
    /// `Connecting → Authenticating → Active`, emitting `remote-desktop-state`
    /// at each step, then spawns the frame and cursor pumps.
    ///
    /// A direct, non-cancellable connect for tests; the app connects through
    /// [`connect_routed`](Self::connect_routed), which also takes a
    /// `connect_id` (#4298).
    #[cfg(test)]
    pub(crate) async fn connect<S: GraphicalEventSink>(
        &self,
        type_id: &str,
        settings: serde_json::Value,
        sink: S,
    ) -> Result<String, TerminalError> {
        self.connect_inner(type_id, settings, None, None, sink)
            .await
    }

    /// Connect a graphical session, routing it through an agent when its
    /// settings name one (`agentId`, #3241) and directly otherwise.
    ///
    /// An agent-routed session keeps its VNC/RDP backend on this computer and
    /// tunnels only the TCP transport: a loopback [`AgentPortForward`] whose
    /// streams the agent connects to the target from its own host. The target
    /// must therefore be reachable from the agent host.
    ///
    /// `connect_id` makes the connect cancellable via
    /// [`cancel_connecting`](Self::cancel_connecting) while it is in flight
    /// (#4298); either way it is bounded by [`graphical_connect_timeout`].
    pub async fn connect_routed<S: GraphicalEventSink>(
        &self,
        type_id: &str,
        settings: serde_json::Value,
        agents: Option<Arc<dyn AgentRpcClient>>,
        connect_id: Option<&str>,
        sink: S,
    ) -> Result<String, TerminalError> {
        let Some(route) =
            agent_route(type_id, &settings).map_err(TerminalError::ConnectionFailed)?
        else {
            return self
                .connect_inner(type_id, settings, None, connect_id, sink)
                .await;
        };
        let client = agents.ok_or_else(|| {
            TerminalError::ConnectionFailed("The agent manager is not available".to_string())
        })?;
        if !client.is_connected(&route.agent_id) {
            let msg = format!(
                "Agent tunnel to {}:{} failed: the agent is not connected — connect the agent \
                 and retry",
                route.target_host, route.target_port
            );
            return Err(TerminalError::ConnectionFailed(msg));
        }
        let transport = Arc::new(AgentClientTransport::new(client, route.agent_id.clone()));
        self.connect_forwarded(type_id, settings, route, transport, connect_id, sink)
            .await
    }

    /// Open the loopback forward for `route` over `transport`, then connect the
    /// backend through it (#3241). Split from [`connect_routed`] so tests can
    /// drive a fake agent transport.
    pub(crate) async fn connect_forwarded<S: GraphicalEventSink>(
        &self,
        type_id: &str,
        settings: serde_json::Value,
        route: AgentRoute,
        transport: Arc<dyn ForwardTransport>,
        connect_id: Option<&str>,
        sink: S,
    ) -> Result<String, TerminalError> {
        let forward =
            AgentPortForward::start(transport, route.target_host.clone(), route.target_port)
                .await
                .map_err(|e| {
                    TerminalError::ConnectionFailed(format!(
                        "Could not open a local port for the agent tunnel: {e}"
                    ))
                })?;
        let dial = rewrite_for_forward(type_id, &settings, forward.local_port());
        let routed = Routed {
            forward,
            file_route: route.file_route(),
            trust_host: route.target_host,
            trust_port: route.target_port,
        };
        self.connect_inner(type_id, dial, Some(routed), connect_id, sink)
            .await
    }

    async fn connect_inner<S: GraphicalEventSink>(
        &self,
        type_id: &str,
        settings: serde_json::Value,
        routed: Option<Routed>,
        connect_id: Option<&str>,
        sink: S,
    ) -> Result<String, TerminalError> {
        if self.session_count().await >= MAX_GRAPHICAL_SESSIONS {
            return Err(TerminalError::SpawnFailed(
                "Maximum number of graphical sessions reached".to_string(),
            ));
        }

        let session_id = uuid::Uuid::new_v4().to_string();
        let state = Arc::new(Mutex::new(SessionStateMachine::new()));

        // Connecting.
        emit_state(&sink, &session_id, GraphicalState::Connecting, 0, None);

        let mut connection = self
            .registry
            .create(type_id)
            .map_err(|e| TerminalError::ConnectionFailed(e.to_string()))?;

        // Guard: only graphical types belong here (graphical() returns Some only
        // once connected, so gate on the declared capability instead).
        if !connection.capabilities().graphical {
            return Err(TerminalError::ConnectionFailed(format!(
                "Connection type {} is not a graphical remote-desktop type",
                termihub_core::util::quote_name::quote_name(type_id)
            )));
        }

        // The host keys the certificate trust store (#1767). Read it before
        // `settings` is consumed by `connect`; default to the type id so a
        // config without a host still keys deterministically.
        let host = match &routed {
            Some(r) => r.trust_host.clone(),
            None => settings
                .get("host")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or(type_id)
                .to_string(),
        };
        // With the host, the port keys the trust store (#10137).
        let trust_port = match &routed {
            Some(r) => r.trust_port,
            None => crate::session::rdp_trust_store::settings_port(&settings),
        };
        let forward_error = routed.as_ref().map(|r| r.forward.error_slot());
        // Only a type whose schema has the `fileTransfer` opt-in (VNC) offers
        // the side channel; any other (RDP) reports `notOffered` (#4348).
        let file_channel = FileChannelContext::for_type(
            schema_offers_file_side_channel(&connection.settings_schema()),
            &settings,
            routed.as_ref().map(|r| r.file_route.clone()),
        );

        // Keep the settings for re-dials only when Auto-Reconnect is on (#3364),
        // so a session that never re-dials does not retain its credentials.
        let redial_settings = auto_reconnect_enabled(&settings).then(|| settings.clone());
        // A multi-monitor session's size is its layout, never the tab (#3696).
        let fixed_resolution =
            fixed_resolution_requested(&settings) || multi_monitor_requested(&settings);
        // Clipboard Sync off means no remote → local push (#4836).
        let clipboard_sync = clipboard_sync_enabled(&settings);

        // A backend that signs in inside `connect()` is authenticating now; one
        // that does it afterwards (the RDP helper) says when (#6062).
        let establishes_later = connection.establishes_after_connect();
        if !establishes_later {
            emit_state(&sink, &session_id, GraphicalState::Authenticating, 0, None);
        }
        // Bounded and cancellable (#4298): an unresponsive host, or
        // a peer that accepts TCP but never speaks the protocol, fails after
        // the connect timeout instead of hanging the tab, and closing or
        // cancelling the connecting tab aborts it at once. Dropping the
        // in-flight connect future drops its socket / tunnel / sidecar.
        let timeout = graphical_connect_timeout(&settings);
        let (cancel, connecting_guard) = self.register_connecting(connect_id);
        let outcome = tokio::select! {
            biased;
            _ = cancel.cancelled() => Err(ConnectAbort::Cancelled),
            res = tokio::time::timeout(timeout, connection.connect(settings)) => {
                match res {
                    Ok(Ok(())) => Ok(()),
                    Ok(Err(e)) => Err(ConnectAbort::Backend(e)),
                    Err(_) => Err(ConnectAbort::TimedOut(timeout)),
                }
            }
        };
        drop(connecting_guard);
        if let Err(abort) = outcome {
            // Release anything a backend kept from a partial connect; a
            // backend that never connected treats this as a no-op.
            if !matches!(abort, ConnectAbort::Backend(_)) {
                let _ = connection.disconnect().await;
            }
            let msg = match &abort {
                ConnectAbort::Cancelled => "Connection cancelled".to_string(),
                ConnectAbort::TimedOut(t) => format!(
                    "Connection to {host} timed out after {}s. Check that the host and port \
                     are correct, the server is running, and no firewall is blocking the \
                     connection.",
                    t.as_secs()
                ),
                // A tunnel that failed to open explains the backend's EOF (#3241).
                ConnectAbort::Backend(e) => routed
                    .as_ref()
                    .and_then(|r| r.forward.last_error())
                    .unwrap_or_else(|| failure_message(e)),
            };
            // The typed category the frontend humanises (#5380). A tunnel
            // failure replaced the backend's reason, so it stays unclassified.
            let tunnel_failed = routed
                .as_ref()
                .is_some_and(|r| r.forward.last_error().is_some());
            let kind = match &abort {
                ConnectAbort::Cancelled => None,
                ConnectAbort::TimedOut(_) => Some(ConnectFailureKind::Timeout),
                ConnectAbort::Backend(_) if tunnel_failed => None,
                ConnectAbort::Backend(e) => e.connect_failure_kind(),
            };
            let code = match &abort {
                ConnectAbort::Backend(e) if !tunnel_failed => failure_code(e),
                _ => kind.map(IpcErrorCode::from_connect_failure_kind),
            };
            warn!(session_id = %session_id, error = %msg, "graphical connect failed");
            let mut sm = state.lock().await;
            // A rejected credential (e.g. a wrong VNC password) is a typed
            // `AuthFailed`, not a transport failure (#3390): emit the state the
            // frontend's "Check the credentials" overlay keys on, and return the
            // coded auth error every other backend uses.
            let auth = matches!(&abort, ConnectAbort::Backend(e) if e.is_auth_failed());
            let failed = if auth {
                sm.auth_failed()
            } else {
                sm.connect_failed()
            };
            emit_coded_state(&sink, &session_id, failed, 0, Some(msg.clone()), code);
            return Err(match kind {
                _ if auth => TerminalError::AuthFailed(msg),
                // Tag the typed category so the envelope `code` matches the
                // event's (#5380); the envelope message drops the marker.
                Some(kind) => TerminalError::ConnectionFailed(termihub_core::errors::with_code(
                    kind.code(),
                    &msg,
                )),
                _ => TerminalError::ConnectionFailed(msg),
            });
        }

        // Subscribe to the framebuffer surface (and any cert-prompt channel)
        // before marking active.
        let generation =
            Generation::subscribe(connection.as_ref()).map_err(TerminalError::ConnectionFailed)?;
        let helper_states = if establishes_later {
            connection.graphical().and_then(|b| b.connect_states())
        } else {
            None
        };
        if helper_states.is_none() {
            activate(&state, &sink, &session_id, type_id).await;
        }

        // The connection is shared with the cert-prompt pump (which drives
        // `send_cert_decision` on auto-accept) and the command handlers.
        let connection = Arc::new(Mutex::new(connection));
        let pending_cert: PendingCert = Arc::new(Mutex::new(None));
        let last_size: LastSize = Arc::default();
        let held: SharedHeldInput = Arc::default();
        let last_clipboard: LastClipboard = Arc::default();
        let establish_failure: EstablishFailure = Arc::default();
        let retry_now = Arc::new(Notify::new());

        // The supervisor runs the frame + cursor (+ RDP cert-prompt) pumps and,
        // after an unexpected drop, the auto-reconnect loop (#3364).
        let host_for_messages = host.clone();
        let supervisor = Supervisor {
            session_id: session_id.clone(),
            type_id: type_id.to_string(),
            host,
            port: trust_port,
            redial_settings,
            registry: self.registry.clone(),
            connection: connection.clone(),
            state: state.clone(),
            last_size: last_size.clone(),
            trust_store: self.trust_store.clone(),
            pending_cert: pending_cert.clone(),
            clipboard_push: clipboard_sync.then(|| last_clipboard.clone()),
            held: held.clone(),
            forward_error,
            jitter: self.jitter,
            on_reactivated: self.on_reactivated(&session_id),
            establish_failure: establish_failure.clone(),
            retry_now: retry_now.clone(),
            sink: sink.clone(),
        };
        // Once the session ends for good (it rests in a terminal or manual-
        // reconnect state), its open side channel is dropped (#4384); a user
        // disconnect aborts this task and drops it in `disconnect`.
        let on_ended = self.on_session_ended(&session_id);
        // Not app-owned (#3105): session-scoped; aborted with the session on close.
        let mut tasks = vec![tokio::spawn(async move {
            supervisor.run(generation).await;
            on_ended();
        })];
        if let Some(helper_states) = helper_states {
            tasks.push(tokio::spawn(establish(Establishing {
                session_id: session_id.clone(),
                type_id: type_id.to_string(),
                host: host_for_messages.clone(),
                states: helper_states,
                state: state.clone(),
                connection: connection.clone(),
                pending_cert: pending_cert.clone(),
                failure: establish_failure,
                // A backstop: the helper bounds its own dial and sign-in and reports
                // why it gave up; this only catches a helper that never says.
                limit: timeout * 2,
                sink,
            })));
        }

        let session = GraphicalSession {
            connection,
            state,
            tasks,
            last_size,
            fixed_resolution,
            type_id: type_id.to_string(),
            pending_cert,
            last_clipboard,
            held,
            _forward: routed.map(|r| r.forward),
            file_channel,
            saved_connection_id: None,
            linked_ssh: LinkedSshCache::default(),
            retry_now,
        };
        self.sessions
            .lock()
            .await
            .insert(session_id.clone(), session);

        Ok(session_id)
    }

    /// Skip the rest of the auto-reconnect loop's backoff wait and re-dial now
    /// (#9388), the tab's Retry now. A no-op while no wait is running: an
    /// attempt already dialling, or a session that is up or at rest.
    pub async fn retry_reconnect_now(&self, session_id: &str) -> Result<(), TerminalError> {
        let sessions = self.sessions.lock().await;
        let session = sessions
            .get(session_id)
            .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?;
        // Wakes only a wait in progress, so a press never shortens a later one.
        session.retry_now.notify_waiters();
        Ok(())
    }

    /// Remember the saved connection `session_id` was opened from (#4205).
    /// A no-op for an unknown session or an empty id.
    pub async fn bind_saved_connection(&self, session_id: &str, connection_id: &str) {
        if connection_id.is_empty() {
            return;
        }
        if let Some(session) = self.sessions.lock().await.get_mut(session_id) {
            session.saved_connection_id = Some(connection_id.to_string());
        }
    }

    /// The saved connection `session_id` was opened from, if it is known.
    pub async fn saved_connection_of(&self, session_id: &str) -> Option<String> {
        self.sessions
            .lock()
            .await
            .get(session_id)
            .and_then(|s| s.saved_connection_id.clone())
    }

    /// The live sessions opened from the saved connection `connection_id`
    /// (#4205), in no particular order.
    pub async fn sessions_for_saved_connection(&self, connection_id: &str) -> Vec<String> {
        self.sessions
            .lock()
            .await
            .iter()
            .filter(|(_, s)| s.saved_connection_id.as_deref() == Some(connection_id))
            .map(|(id, _)| id.clone())
            .collect()
    }

    /// Resolve a session's file-transfer side channel (#4191): the route
    /// (agent, then SSH tunnel, then a linked saved SSH connection — #4194),
    /// `user@host`, and the default folder — or why
    /// there is none (setting off, view-only, no route). Re-resolved on every
    /// call against the session's current backend, so a VNC reconnect (a new
    /// backend and tunnel) is picked up without extra bookkeeping.
    pub async fn file_channel(
        &self,
        session_id: &str,
        agents: Option<Arc<dyn AgentFiles>>,
    ) -> Result<RemoteDesktopFileChannel, TerminalError> {
        self.file_channel_with_session(session_id, agents)
            .await
            .map(|(channel, _)| channel)
    }

    /// Keep `secret`, entered by the user for the session's linked SSH
    /// connection (#4265), for its file-route resolutions from now on. Only
    /// the user-facing `remote_desktop_file_channel` calls this, on a user
    /// action; unattended callers never do.
    pub async fn supply_linked_secret(
        &self,
        session_id: &str,
        secret: String,
    ) -> Result<(), TerminalError> {
        let cache = {
            let sessions = self.sessions.lock().await;
            sessions
                .get(session_id)
                .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?
                .linked_ssh
                .clone()
        };
        cache.supply_secret(secret).await;
        Ok(())
    }

    /// [`file_channel`](Self::file_channel) plus the authenticated SSH session
    /// of an SSH route — the tunnel's, or the linked saved SSH connection's
    /// (#4194) — for opening the SFTP channel an upload runs on (#4192).
    pub(crate) async fn file_channel_with_session(
        &self,
        session_id: &str,
        agents: Option<Arc<dyn AgentFiles>>,
    ) -> Result<(RemoteDesktopFileChannel, Option<SideChannelSsh>), TerminalError> {
        let (ctx, connection, linked_cache) = {
            let sessions = self.sessions.lock().await;
            let session = sessions
                .get(session_id)
                .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?;
            (
                session.file_channel.clone(),
                session.connection.clone(),
                session.linked_ssh.clone(),
            )
        };
        let backend = {
            let conn = connection.lock().await;
            conn.graphical()
                .map(|g| BackendSideChannel {
                    channel: g.file_side_channel(),
                    session: g
                        .file_side_channel_ssh_session()
                        .map(|session| SideChannelSsh {
                            session,
                            identity: g.file_side_channel_identity(),
                        }),
                })
                .unwrap_or_default()
        };
        let linked = self.linked_ssh.clone().map(|source| LinkedResolver {
            source,
            cache: linked_cache,
        });
        Ok(resolve_file_channel_routed(&ctx, backend, agents, linked.as_ref()).await)
    }

    /// Deliver the user's verdict for a pending certificate prompt (#1767).
    ///
    /// On "Accept for host" (`accept && remember`) the presented fingerprint is
    /// persisted to the trust store so the host is not prompted again; the
    /// verdict is then routed down to the backend, which is blocking its connect
    /// on it. Plain "Accept" is session-scoped (not remembered); "Reject" aborts.
    pub async fn cert_decision(
        &self,
        session_id: &str,
        accept: bool,
        remember: bool,
    ) -> Result<(), TerminalError> {
        let (conn, pending) = {
            let sessions = self.sessions.lock().await;
            let s = sessions
                .get(session_id)
                .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?;
            (s.connection.clone(), s.pending_cert.clone())
        };

        // Persist first (so a remembered decision survives even if the backend
        // send races a teardown), then clear the pending marker.
        let pending_entry = pending.lock().await.take();
        if accept && remember {
            if let Some(prompt) = &pending_entry {
                self.trust_store.remember_cert(
                    &prompt.host,
                    &prompt.fingerprint,
                    prompt.subject.as_deref(),
                );
            }
        }

        let guard = conn.lock().await;
        let backend = guard
            .graphical()
            .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?;
        backend
            .send_cert_decision(accept, remember)
            .await
            .map_err(|e| TerminalError::InternalError(e.to_string()))
    }

    /// Forward an input event from no particular window (test convenience;
    /// the command layer uses [`Self::send_input_from`]).
    #[cfg(test)]
    pub async fn send_input(
        &self,
        session_id: &str,
        event: InputEvent,
    ) -> Result<(), TerminalError> {
        self.send_input_from(session_id, None, event).await
    }

    /// Forward an input event produced by `window` (when known), tracking what
    /// it leaves held on the remote (#3402).
    ///
    /// If the session's held input came from a *different* window (control
    /// moved without the takeover release having run yet), that input is
    /// released first, so the new controller never inherits a stuck key.
    pub async fn send_input_from(
        &self,
        session_id: &str,
        window: Option<&str>,
        event: InputEvent,
    ) -> Result<(), TerminalError> {
        let (conn, held) = self.input_handles(session_id).await?;
        let guard = conn.lock().await;
        let backend = guard
            .graphical()
            .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?;
        if let Some(window) = window {
            let stale = {
                let mut h = lock_held(&held);
                if h.held_by_other_than(window) {
                    h.take_release_events()
                } else {
                    Vec::new()
                }
            };
            deliver_releases(backend, session_id, stale).await;
        }
        backend
            .send_input(event.clone())
            .await
            .map_err(|e| TerminalError::InternalError(e.to_string()))?;
        lock_held(&held).observe(window, &event);
        Ok(())
    }

    /// Release every key / pointer button held on a session's remote by
    /// synthesising the matching key-ups / button-up, then clear the record
    /// (#3402). With `keep_if_held_by`, input held by that window is left
    /// alone — a takeover releases only the *previous* controller's input.
    ///
    /// Returns the number of synthetic events delivered (0 when nothing was
    /// held). Idempotent.
    pub async fn release_held_input(
        &self,
        session_id: &str,
        keep_if_held_by: Option<&str>,
    ) -> Result<usize, TerminalError> {
        let (conn, held) = self.input_handles(session_id).await?;
        let guard = conn.lock().await;
        let events = {
            let mut h = lock_held(&held);
            match keep_if_held_by {
                Some(window) if !h.held_by_other_than(window) => Vec::new(),
                _ => h.take_release_events(),
            }
        };
        if events.is_empty() {
            return Ok(0);
        }
        let Some(backend) = guard.graphical() else {
            // Not connected: nothing to deliver to, and the record is cleared.
            return Ok(0);
        };
        Ok(deliver_releases(backend, session_id, events).await)
    }

    /// Ask a session's backend to re-emit a full framebuffer frame.
    ///
    /// Used when a window (re)attaches to a still-live graphical session after a
    /// cross-window tab move (#1904): the destination canvas is blank until the
    /// next full frame, so this forces a prompt repaint instead of waiting for
    /// the protocol's next natural keyframe. The re-emitted frame flows out on
    /// the binary frame channel through the session's already-running frame pump.
    /// The certificate prompt the session is waiting on, if any (#4004).
    ///
    /// The cert pump emits `remote-desktop-cert-prompt` as soon as the sidecar
    /// raises it — right after `connect` returns, which can be before the tab
    /// has learned its session id and subscribed. A missed event would leave the
    /// session blocked on a verdict nobody is asked for, so the tab fetches the
    /// pending prompt once it listens. Cleared by [`Self::cert_decision`].
    pub async fn pending_cert_prompt(
        &self,
        session_id: &str,
    ) -> Result<Option<RemoteDesktopCertPromptEvent>, TerminalError> {
        let pending = {
            let sessions = self.sessions.lock().await;
            let s = sessions
                .get(session_id)
                .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?;
            s.pending_cert.clone()
        };
        let prompt = pending.lock().await.clone();
        Ok(prompt)
    }

    pub async fn request_full_frame(&self, session_id: &str) -> Result<(), TerminalError> {
        let conn = self.connection_of(session_id).await?;
        let guard = conn.lock().await;
        let backend = guard
            .graphical()
            .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?;
        backend
            .request_full_frame()
            .await
            .map_err(|e| TerminalError::InternalError(e.to_string()))
    }

    /// The session's monitors in framebuffer coordinates (#3696) — one per
    /// remote monitor, empty for a single-monitor session.
    pub async fn monitor_layout(
        &self,
        session_id: &str,
    ) -> Result<Vec<MonitorRect>, TerminalError> {
        let conn = self.connection_of(session_id).await?;
        let guard = conn.lock().await;
        let backend = guard
            .graphical()
            .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?;
        Ok(backend.monitor_layout())
    }

    /// Replace a session's monitor layout at runtime (#3696), e.g. after a
    /// local display was added. The untrusted `monitors` are normalized first;
    /// fewer than two usable monitors is refused.
    pub async fn set_monitor_layout(
        &self,
        session_id: &str,
        monitors: &[MonitorRect],
    ) -> Result<(), TerminalError> {
        let layout = MonitorLayout::normalize(monitors).ok_or_else(|| {
            TerminalError::InvalidParams("a monitor layout needs at least two monitors".into())
        })?;
        let conn = self.connection_of(session_id).await?;
        let guard = conn.lock().await;
        let backend = guard
            .graphical()
            .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?;
        backend
            .set_monitor_layout(layout)
            .await
            .map_err(|e| TerminalError::InternalError(e.to_string()))
    }

    /// Whether `session_id` was connected with a fixed resolution.
    async fn is_fixed_resolution(&self, session_id: &str) -> Result<bool, TerminalError> {
        self.sessions
            .lock()
            .await
            .get(session_id)
            .map(|s| s.fixed_resolution)
            .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))
    }

    /// Request a new session resolution in pixels, with the client's display
    /// scale in percent (#6928; only RDP uses it). A fixed-resolution session
    /// ignores the request.
    pub async fn resize(
        &self,
        session_id: &str,
        width_px: u16,
        height_px: u16,
        scale_percent: Option<u32>,
        sink: impl GraphicalEventSink,
    ) -> Result<(), TerminalError> {
        if self.is_fixed_resolution(session_id).await? {
            // A fixed-resolution session scales locally instead; the
            // request is dropped before it can reach the backend or be recorded
            // for replay after a reconnect.
            debug!(
                session_id,
                width_px, height_px, "fixed-resolution session; resize ignored"
            );
            return Ok(());
        }
        let (conn, state, last_size) = self.session_handles(session_id).await?;
        if let Ok(mut size) = last_size.lock() {
            *size = Some(RequestedSize {
                width: width_px,
                height: height_px,
                scale_percent,
            });
        }
        {
            let mut sm = state.lock().await;
            if sm.resize_requested() == GraphicalState::Resizing {
                emit_state(
                    &sink,
                    session_id,
                    GraphicalState::Resizing,
                    sm.reconnect_attempt(),
                    None,
                );
            }
        }
        let result = {
            let guard = conn.lock().await;
            let backend = guard
                .graphical()
                .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?;
            backend
                .resize_scaled(width_px, height_px, scale_percent)
                .await
                .map_err(|e| TerminalError::InternalError(e.to_string()))
        };
        {
            let mut sm = state.lock().await;
            let s = sm.resize_complete();
            emit_state(&sink, session_id, s, sm.reconnect_attempt(), None);
        }
        result
    }

    /// Push local clipboard text to a session's remote, and echo it back as a
    /// `remote-desktop-clipboard` event so the shared clipboard panel confirms
    /// the sync landed. The remote's own echo of the text is suppressed by the
    /// clipboard pump (`clipboard_pump`, #4836), so it is emitted only once.
    pub async fn send_clipboard(
        &self,
        session_id: &str,
        text: String,
        sink: impl GraphicalEventSink,
    ) -> Result<(), TerminalError> {
        let (conn, last_clipboard) = self
            .sessions
            .lock()
            .await
            .get(session_id)
            .map(|s| (s.connection.clone(), s.last_clipboard.clone()))
            .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?;
        // Record the text before it reaches the remote, so the remote's echo
        // of it (a VNC server re-sending it as `ServerCutText`) is recognised
        // and not pushed back as a server change (#4836).
        record_clipboard(&last_clipboard, &text);
        {
            let guard = conn.lock().await;
            let backend = guard
                .graphical()
                .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?;
            backend
                .set_clipboard(text.clone())
                .await
                .map_err(|e| TerminalError::InternalError(e.to_string()))?;
        }
        sink.emit_clipboard(&RemoteDesktopClipboardEvent {
            session_id: session_id.to_string(),
            text,
        });
        Ok(())
    }

    /// Read the remote clipboard text, if any.
    pub async fn get_clipboard(&self, session_id: &str) -> Result<Option<String>, TerminalError> {
        let conn = self.connection_of(session_id).await?;
        let guard = conn.lock().await;
        let backend = guard
            .graphical()
            .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?;
        Ok(backend.get_clipboard().await)
    }

    /// Whether the session's backend bridges clipboard images — its
    /// advertised `supports_clipboard_image` capability.
    pub async fn supports_clipboard_image(&self, session_id: &str) -> Result<bool, TerminalError> {
        let conn = self.connection_of(session_id).await?;
        let guard = conn.lock().await;
        let backend = guard
            .graphical()
            .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?;
        Ok(backend.graphical_capabilities().supports_clipboard_image)
    }

    /// The image the remote most recently copied, already capped by
    /// the backend; `None` when the backend has no image clipboard or the latest
    /// remote copy was not an image.
    pub async fn get_clipboard_image(
        &self,
        session_id: &str,
    ) -> Result<Option<ClipboardImage>, TerminalError> {
        let conn = self.connection_of(session_id).await?;
        let guard = conn.lock().await;
        let backend = guard
            .graphical()
            .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?;
        Ok(backend.get_clipboard_image().await)
    }

    /// Push a local clipboard image to a session's remote. The image
    /// is validated against the clipboard-image caps first; a backend without an
    /// image clipboard (a VNC server without Extended Clipboard `dib`) reports an
    /// error.
    pub async fn send_clipboard_image(
        &self,
        session_id: &str,
        image: ClipboardImage,
    ) -> Result<(), TerminalError> {
        image
            .validate()
            .map_err(|v| TerminalError::InvalidParams(format!("clipboard image rejected: {v}")))?;
        let conn = self.connection_of(session_id).await?;
        let guard = conn.lock().await;
        let backend = guard
            .graphical()
            .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?;
        backend
            .set_clipboard_image(image)
            .await
            .map_err(|e| TerminalError::InternalError(e.to_string()))
    }

    /// The files the remote most recently copied to its clipboard, surfaced for a
    /// local paste with delayed rendering (#1793/#1804).
    ///
    /// Empty unless the backend supports remote→host file transfer, the host
    /// advertised delayed rendering (a platform capability, see
    /// [`host_supports_clipboard_delayed_render`](termihub_core::backends::rdp_sidecar::host_supports_clipboard_delayed_render)),
    /// and the remote actually copied files. The bytes are **not** fetched here —
    /// that is deferred to [`Self::fetch_remote_clipboard_file`], invoked on the
    /// real paste gesture.
    pub async fn remote_clipboard_files(
        &self,
        session_id: &str,
    ) -> Result<Vec<RemoteClipboardFile>, TerminalError> {
        let conn = self.connection_of(session_id).await?;
        let guard = conn.lock().await;
        let backend = guard
            .graphical()
            .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?;
        Ok(backend.remote_clipboard_files().await)
    }

    /// Fetch one surfaced remote-clipboard file's bytes on demand (delayed
    /// rendering, #1793/#1804), staging them into a sanitized, bounded temp file
    /// and returning its path. `index` must be one a prior
    /// [`Self::remote_clipboard_files`] surfaced.
    ///
    /// Only the platform-native OS-clipboard binding calls this (on the real paste
    /// gesture); macOS (`macos_clipboard`), Windows (`windows_clipboard`), and
    /// Linux (`linux_clipboard`) are all wired. Off those platforms it has no
    /// in-crate caller yet, so the dead-code lint is expected there rather than
    /// deleting a method the pending binding needs.
    #[cfg_attr(
        not(any(test, target_os = "macos", target_os = "linux", windows)),
        expect(dead_code, reason = "no OS-clipboard binding on this platform")
    )]
    pub async fn fetch_remote_clipboard_file(
        &self,
        session_id: &str,
        index: u32,
    ) -> Result<std::path::PathBuf, TerminalError> {
        let conn = self.connection_of(session_id).await?;
        let guard = conn.lock().await;
        let backend = guard
            .graphical()
            .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?;
        backend
            .fetch_remote_clipboard_file(index)
            .await
            .map_err(|e| TerminalError::InternalError(e.to_string()))
    }

    /// Disconnect and clean up a graphical session.
    pub async fn disconnect(
        &self,
        session_id: &str,
        sink: impl GraphicalEventSink,
    ) -> Result<(), TerminalError> {
        let session = self.sessions.lock().await.remove(session_id);
        let Some(session) = session else {
            return Err(TerminalError::SessionNotFound(session_id.to_string()));
        };
        // The side channel open for browsing closes with the session (#4384).
        self.drop_side_channel(session_id);
        for task in &session.tasks {
            task.abort();
        }
        {
            let mut sm = session.state.lock().await;
            sm.closed();
        }
        {
            let mut guard = session.connection.lock().await;
            if let Err(e) = guard.disconnect().await {
                debug!(session_id, type_id = %session.type_id, error = %e, "graphical disconnect error");
            }
        }
        emit_state(&sink, session_id, GraphicalState::Closed, 0, None);
        Ok(())
    }

    /// Look up a session's shared connection handle.
    async fn connection_of(
        &self,
        session_id: &str,
    ) -> Result<Arc<Mutex<Box<dyn ConnectionType>>>, TerminalError> {
        self.sessions
            .lock()
            .await
            .get(session_id)
            .map(|s| s.connection.clone())
            .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))
    }

    /// Look up a session's connection + held-input handles.
    async fn input_handles(
        &self,
        session_id: &str,
    ) -> Result<(Arc<Mutex<Box<dyn ConnectionType>>>, SharedHeldInput), TerminalError> {
        self.sessions
            .lock()
            .await
            .get(session_id)
            .map(|s| (s.connection.clone(), s.held.clone()))
            .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))
    }

    /// Look up a session's connection + state + last-size handles.
    async fn session_handles(
        &self,
        session_id: &str,
    ) -> Result<
        (
            Arc<Mutex<Box<dyn ConnectionType>>>,
            Arc<Mutex<SessionStateMachine>>,
            LastSize,
        ),
        TerminalError,
    > {
        self.sessions
            .lock()
            .await
            .get(session_id)
            .map(|s| (s.connection.clone(), s.state.clone(), s.last_size.clone()))
            .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))
    }
}

/// Emit a state event, cloning the small payload.
pub(crate) fn emit_state<S: GraphicalEventSink>(
    sink: &S,
    session_id: &str,
    state: GraphicalState,
    reconnect_attempt: u32,
    message: Option<String>,
) {
    emit_coded_state(sink, session_id, state, reconnect_attempt, message, None);
}

/// [`emit_state`] for a failure state carrying its typed [`IpcErrorCode`]
/// (#5380).
pub(crate) fn emit_coded_state<S: GraphicalEventSink>(
    sink: &S,
    session_id: &str,
    state: GraphicalState,
    reconnect_attempt: u32,
    message: Option<String>,
    code: Option<IpcErrorCode>,
) {
    sink.emit_state(&RemoteDesktopStateEvent {
        session_id: session_id.to_string(),
        state,
        reconnect_attempt,
        message,
        code,
        next_attempt_in_ms: None,
    });
}

/// Say that the auto-reconnect loop waits `next_attempt_in` before re-dial
/// `attempt` (#9388), with why the previous attempt failed, if one did.
pub(crate) fn emit_reconnecting<S: GraphicalEventSink>(
    sink: &S,
    session_id: &str,
    attempt: u32,
    next_attempt_in: Duration,
    last_error: Option<(String, Option<IpcErrorCode>)>,
) {
    let (message, code) = last_error.map_or((None, None), |(m, c)| (Some(m), c));
    sink.emit_state(&RemoteDesktopStateEvent {
        session_id: session_id.to_string(),
        state: GraphicalState::Reconnecting,
        reconnect_attempt: attempt,
        message,
        code,
        next_attempt_in_ms: Some(u64::try_from(next_attempt_in.as_millis()).unwrap_or(u64::MAX)),
    });
}

/// Why a session that was never established failed, when the host gave up on it
/// rather than the backend (#6062): the supervisor rests with this instead.
pub(crate) type EstablishFailure = Arc<std::sync::Mutex<Option<(String, Option<IpcErrorCode>)>>>;

/// Mark the session `Active` and say so.
async fn activate<S: GraphicalEventSink>(
    state: &Arc<Mutex<SessionStateMachine>>,
    sink: &S,
    session_id: &str,
    type_id: &str,
) {
    {
        let mut sm = state.lock().await;
        sm.transport_up();
        sm.activated();
    }
    emit_state(sink, session_id, GraphicalState::Active, 0, None);
    info!(session_id = %session_id, type_id, "graphical session active");
}

/// What [`establish`] follows.
struct Establishing<S: GraphicalEventSink> {
    session_id: String,
    type_id: String,
    host: String,
    states: tokio::sync::watch::Receiver<GraphicalState>,
    state: Arc<Mutex<SessionStateMachine>>,
    connection: Arc<Mutex<Box<dyn ConnectionType>>>,
    pending_cert: PendingCert,
    failure: EstablishFailure,
    limit: Duration,
    sink: S,
}

/// Follow a backend that establishes the session after `connect()` returned (#6062):
/// `Authenticating` when it signs in, `Active` once it is in, never before. Its
/// failures end its frame stream, and the supervisor rests the session with their
/// reason. A backend that says nothing within `limit` fails as timed out; the time a
/// certificate prompt waits for the user does not count.
async fn establish<S: GraphicalEventSink>(mut e: Establishing<S>) {
    let mut deadline = tokio::time::Instant::now() + e.limit;
    loop {
        let current = *e.states.borrow_and_update();
        match current {
            GraphicalState::Active => {
                activate(&e.state, &e.sink, &e.session_id, &e.type_id).await;
                return;
            }
            GraphicalState::Authenticating => {
                let mut sm = e.state.lock().await;
                if sm.state() == GraphicalState::Connecting {
                    sm.transport_up();
                    drop(sm);
                    emit_state(
                        &e.sink,
                        &e.session_id,
                        GraphicalState::Authenticating,
                        0,
                        None,
                    );
                }
            }
            GraphicalState::Connecting => {}
            // It gave up; the supervisor tells why once its output ended.
            _ => return,
        }
        tokio::select! {
            changed = e.states.changed() => {
                if changed.is_err() {
                    return;
                }
            }
            _ = tokio::time::sleep_until(deadline) => {
                if e.pending_cert.lock().await.is_some() {
                    // The user reads a certificate: wait, then give it a fresh limit.
                    while e.pending_cert.lock().await.is_some() {
                        tokio::time::sleep(Duration::from_millis(200)).await;
                    }
                    deadline = tokio::time::Instant::now() + e.limit;
                    continue;
                }
                // Name the step that hung, in the user's words (#6481); the hint
                // under it says what to check.
                let step = if current == GraphicalState::Authenticating {
                    "signing in"
                } else {
                    "connecting"
                };
                let message = format!(
                    "{} did not finish {step} within {} s.",
                    e.host,
                    e.limit.as_secs()
                );
                warn!(session_id = %e.session_id, "graphical session was never established");
                if let Ok(mut slot) = e.failure.lock() {
                    *slot = Some((message, Some(IpcErrorCode::Timeout)));
                }
                // Ending it ends its frame stream: the supervisor rests the session.
                let _ = e.connection.lock().await.disconnect().await;
                return;
            }
        }
    }
}

/// Pump frame updates from the backend to the session's frame channel until
/// the channel closes, reporting how the stream ended.
///
/// Every frame passes the shared [`FrameGuard`] first, so no backend
/// can push an oversize framebuffer or an out-of-bounds / malformed dirty rect
/// to the frontend. A persistently invalid stream aborts the pump
/// ([`PumpEnd::aborted`]); the supervisor then drops the session with
/// [`REJECTED_FRAMES_MESSAGE`](crate::session::frame_guard::REJECTED_FRAMES_MESSAGE)
/// and does not auto-reconnect.
///
/// `activate` is set for a reconnected generation (#3364): its first admitted
/// frame proves the reconnect, so the machine goes `Reconnecting` → `Active`
/// (emitted before that frame, lifting the overlay), and its
/// [`Activation::on_active`] runs (#4230).
pub(crate) async fn frame_pump<S: GraphicalEventSink>(
    session_id: String,
    mut frames: termihub_core::connection::FrameReceiver,
    sink: S,
    mut activate: Option<Activation>,
) -> PumpEnd {
    let mut guard = FrameGuard::new();
    let mut end = PumpEnd::default();
    while let Some(frame) = frames.recv().await {
        match guard.admit(&session_id, frame) {
            FrameVerdict::Emit(frame) => {
                if let Some(activation) = activate.take() {
                    let mut sm = activation.state.lock().await;
                    if sm.state() == GraphicalState::Reconnecting {
                        sm.transport_up();
                        let active = sm.activated();
                        emit_state(&sink, &session_id, active, 0, None);
                        // Waiting side-channel transfers may resume (#4230).
                        if let Some(on_active) = &activation.on_active {
                            on_active();
                        }
                    }
                }
                end.painted = true;
                sink.emit_frame(&RemoteDesktopFrameEvent {
                    session_id: session_id.clone(),
                    frame,
                });
            }
            FrameVerdict::Drop => {}
            FrameVerdict::Abort => {
                warn!(session_id = %session_id, "graphical backend sent persistently invalid frames; dropping session");
                end.aborted = true;
                break;
            }
        }
    }
    // Close our end so a still-running backend's next send fails and it winds down.
    drop(frames);
    debug!(session_id = %session_id, ?end, "graphical frame channel closed");
    end
}

/// Pump cursor updates from the backend to the session's frame channel.
///
/// Every update passes the shared [`CursorGuard`] first (#3333): a cursor
/// bitmap that is oversize, zero-sized, has its hotspot outside the image or a
/// byte length other than `width * height * 4` is stripped (and logged), so no
/// backend can hand the frontend an image sized from untrusted dimensions. The
/// position / visibility part of the update is still emitted.
pub(crate) async fn cursor_pump<S: GraphicalEventSink>(
    session_id: String,
    mut cursors: termihub_core::connection::CursorReceiver,
    sink: S,
) {
    let mut guard = CursorGuard::new();
    while let Some(cursor) = cursors.recv().await {
        let cursor = guard.admit(&session_id, cursor);
        sink.emit_cursor(&RemoteDesktopCursorEvent {
            session_id: session_id.clone(),
            cursor,
        });
    }
}

/// Largest server-originated clipboard text pushed to the frontend (#4836),
/// in UTF-8 bytes. A bigger remote copy is not pushed (the panel can still
/// pull it with `remote_desktop_get_clipboard`), so a hostile or careless
/// server cannot flood the webview with megabytes per copy.
pub(crate) const MAX_PUSHED_CLIPBOARD_TEXT_BYTES: usize = 1024 * 1024;

/// The clipboard text a session's frontend already knows (#4836): the last
/// text a local send echoed or the clipboard pump pushed. A remote copy equal
/// to it is not pushed again, which suppresses the remote's echo of a local
/// send and breaks any send → receive → send cycle.
pub(crate) type LastClipboard = Arc<StdMutex<Option<String>>>;

/// Record `text` as known to the frontend.
fn record_clipboard(last: &LastClipboard, text: &str) {
    if let Ok(mut known) = last.lock() {
        *known = Some(text.to_string());
    }
}

/// Push server-originated clipboard text to the frontend (#4836) and the host
/// OS clipboard (#6927).
///
/// Emits `remote-desktop-clipboard` (owner-scoped, like the local-send echo)
/// for each remote copy, starting with any copy that arrived before the pump
/// subscribed (a VNC server sends its clipboard right after connect). Skips
/// empty text, text over [`MAX_PUSHED_CLIPBOARD_TEXT_BYTES`], and text equal to
/// [`LastClipboard`] — the echo of a local send, or a repeat. Only spawned
/// while the connection's Clipboard Sync is on; runs until the backend drops
/// its sender or the generation's side pumps are aborted.
pub(crate) async fn clipboard_pump<S: GraphicalEventSink>(
    session_id: String,
    mut changes: ClipboardTextReceiver,
    last: LastClipboard,
    sink: S,
) {
    loop {
        let text = changes.borrow_and_update().clone();
        push_remote_clipboard(&session_id, text, &last, &sink);
        if changes.changed().await.is_err() {
            break;
        }
    }
}

/// Emit one remote copy — and write it to the local clipboard — unless it is
/// empty, oversize, or already known.
fn push_remote_clipboard<S: GraphicalEventSink>(
    session_id: &str,
    text: String,
    last: &LastClipboard,
    sink: &S,
) {
    if text.is_empty() {
        return;
    }
    if text.len() > MAX_PUSHED_CLIPBOARD_TEXT_BYTES {
        debug!(
            session_id,
            len = text.len(),
            "remote clipboard text over the push cap; not pushed"
        );
        return;
    }
    {
        let Ok(mut known) = last.lock() else {
            return;
        };
        if known.as_deref() == Some(text.as_str()) {
            return;
        }
        *known = Some(text.clone());
    }
    sink.write_local_clipboard(&text);
    sink.emit_clipboard(&RemoteDesktopClipboardEvent {
        session_id: session_id.to_string(),
        text,
    });
}

/// Pump interactive certificate-trust prompts from the backend (#1767).
///
/// For each [`CertPrompt`] the sidecar raises, consult the trust store:
/// - **Trusted** (fingerprint already remembered for this host) → auto-accept
///   silently, never bothering the user.
/// - **Unknown** (first contact) → surface a `remote-desktop-cert-prompt` event
///   for the accept/reject dialog.
/// - **Changed** (host known, fingerprint differs) → surface the same event with
///   `changed: true` so the dialog warns about a possible MITM.
///
/// For the prompted cases the verdict arrives asynchronously via
/// [`cert_decision`](GraphicalSessionManager::cert_decision); `pending` records
/// the host + fingerprint so that path can persist an "accept for host".
///
/// `host` and `port` are the server the connection dials; trust is keyed on
/// [`trust_key`] of them (#10137).
#[allow(clippy::too_many_arguments)]
pub(crate) async fn cert_pump<S: GraphicalEventSink>(
    session_id: String,
    host: String,
    port: u16,
    mut prompts: CertPromptReceiver,
    sink: S,
    connection: Arc<Mutex<Box<dyn ConnectionType>>>,
    trust_store: Arc<RdpTrustStore>,
    pending: PendingCert,
) {
    while let Some(prompt) = prompts.recv().await {
        let CertPrompt {
            fingerprint,
            subject,
            issuer,
            host: redirected_to,
            redirected_from,
            redirect_hop,
        } = prompt;
        // The dialog says which server sent the session on (#8475).
        let (redirected_from, redirect_hop) =
            redirect_context(redirected_to.as_deref(), redirected_from, redirect_hop);
        // A followed RDP server redirection (#5137) presents the new server's
        // certificate under that server's own name, never the broker's; the
        // sidecar dials it on the connection's port. Trust is keyed per host
        // and port (#10137), and the prompt shows that key.
        let host = trust_key(redirected_to.as_deref().unwrap_or(&host), port);

        match trust_store.lookup(&host, &fingerprint) {
            TrustLookup::Trusted => {
                // Remembered: accept silently, no dialog.
                debug!(session_id = %session_id, host = %host, "auto-accepting remembered RDP certificate");
                let guard = connection.lock().await;
                if let Some(backend) = guard.graphical() {
                    if let Err(e) = backend.send_cert_decision(true, false).await {
                        warn!(session_id = %session_id, error = %e, "failed to auto-accept remembered cert");
                    }
                }
            }
            lookup @ (TrustLookup::Unknown | TrustLookup::Changed) => {
                let changed = lookup == TrustLookup::Changed;
                if changed {
                    warn!(session_id = %session_id, host = %host, "RDP certificate fingerprint CHANGED for a trusted host (possible MITM)");
                }
                // The comparison side comes from the local trust store only.
                let previous_fingerprints = trust_store.previous_fingerprints(&host, lookup);
                let event = RemoteDesktopCertPromptEvent {
                    session_id: session_id.clone(),
                    host: host.clone(),
                    fingerprint,
                    subject,
                    issuer,
                    changed,
                    previous_fingerprints,
                    redirected_from,
                    redirect_hop,
                };
                // Record it before emitting, so a tab that subscribes after this
                // event can still fetch it (`pending_cert_prompt`, #4004).
                *pending.lock().await = Some(event.clone());
                sink.emit_cert_prompt(&event);
                // The verdict returns via `cert_decision`; keep pumping in case
                // the backend re-prompts (it will not for a single connect).
            }
        }
    }
}

/// Hostile-frame tests of the shared frame pump, fed directly (no backend, no
/// feature gate) so the bound is asserted on every per-PR run.
#[cfg(test)]
mod frame_pump_tests {
    use super::*;
    use crate::session::frame_guard::MAX_CONSECUTIVE_REJECTED_FRAMES;
    use std::sync::Mutex as StdMutex;
    use termihub_core::connection::{
        CursorShape, DirtyRect, MAX_CURSOR_DIMENSION, MAX_FRAMEBUFFER_DIMENSION,
    };
    use tokio::sync::mpsc;

    #[derive(Clone, Default)]
    struct Sink {
        frames: Arc<StdMutex<Vec<FrameUpdate>>>,
        cursors: Arc<StdMutex<Vec<CursorUpdate>>>,
        states: Arc<StdMutex<Vec<RemoteDesktopStateEvent>>>,
    }

    impl GraphicalEventSink for Sink {
        fn emit_frame(&self, event: &RemoteDesktopFrameEvent) {
            self.frames.lock().unwrap().push(event.frame.clone());
        }
        fn emit_cursor(&self, event: &RemoteDesktopCursorEvent) {
            self.cursors.lock().unwrap().push(event.cursor.clone());
        }
        fn emit_clipboard(&self, _: &RemoteDesktopClipboardEvent) {}
        fn emit_state(&self, event: &RemoteDesktopStateEvent) {
            self.states.lock().unwrap().push(event.clone());
        }
        fn emit_cert_prompt(&self, _: &RemoteDesktopCertPromptEvent) {}
    }

    fn rect(x: u32, y: u32, w: u32, h: u32) -> DirtyRect {
        DirtyRect {
            x,
            y,
            width: w,
            height: h,
            data: vec![7u8; (w as usize) * (h as usize) * 4],
            jpeg: None,
        }
    }

    fn frame(w: u32, h: u32, rects: Vec<DirtyRect>) -> FrameUpdate {
        FrameUpdate {
            width: w,
            height: h,
            rects,
        }
    }

    /// Feed `stream` through the pump and return what reached the frontend.
    async fn pump(stream: Vec<FrameUpdate>) -> (Sink, PumpEnd) {
        let (tx, rx) = mpsc::channel(stream.len().max(1));
        for f in stream {
            tx.send(f).await.unwrap();
        }
        drop(tx);
        let sink = Sink::default();
        let end = frame_pump("s1".into(), rx, sink.clone(), None).await;
        (sink, end)
    }

    #[tokio::test]
    async fn hostile_frames_never_reach_the_frontend() {
        let good = rect(0, 0, 2, 2);
        let mut short = rect(0, 0, 2, 2);
        short.data.pop();
        let (sink, end) = pump(vec![
            // Oversize framebuffer (RFB u16 max) — dropped whole.
            frame(65_535, 65_535, vec![rect(0, 0, 1, 1)]),
            frame(MAX_FRAMEBUFFER_DIMENSION + 1, 10, Vec::new()),
            // Overflow-inducing dimensions.
            frame(u32::MAX, u32::MAX, Vec::new()),
            // Dirty rect outside the framebuffer + length mismatch: stripped.
            frame(10, 10, vec![rect(9, 9, 2, 2), short, good.clone()]),
        ])
        .await;
        let frames = sink.frames.lock().unwrap();
        assert_eq!(*frames, vec![frame(10, 10, vec![good])]);
        for f in frames.iter() {
            assert!(f.width <= MAX_FRAMEBUFFER_DIMENSION);
            assert!(f.height <= MAX_FRAMEBUFFER_DIMENSION);
            assert!(f
                .rects
                .iter()
                .all(|r| r.check_within(f.width, f.height).is_ok()));
        }
        // A few bad frames are survivable: the drop is the normal channel close,
        // and the pump itself never emits lifecycle state (the supervisor does).
        assert_eq!(
            end,
            PumpEnd {
                aborted: false,
                painted: true
            }
        );
        assert!(sink.states.lock().unwrap().is_empty());
    }

    fn cursor(x: u32, shape: Option<CursorShape>) -> CursorUpdate {
        CursorUpdate {
            x,
            y: 1,
            visible: true,
            shape,
        }
    }

    fn cursor_shape(w: u32, h: u32, hx: u32, hy: u32, len: usize) -> CursorShape {
        CursorShape {
            width: w,
            height: h,
            hotspot_x: hx,
            hotspot_y: hy,
            data: vec![9u8; len],
        }
    }

    #[tokio::test]
    async fn hostile_cursor_shapes_never_reach_the_frontend() {
        let good = cursor_shape(2, 2, 1, 1, 16);
        let stream = vec![
            // Oversize (RFB u16 max) and overflow-inducing dimensions.
            cursor(1, Some(cursor_shape(65_535, 65_535, 0, 0, 0))),
            cursor(2, Some(cursor_shape(u32::MAX, u32::MAX, 0, 0, 0))),
            cursor(3, Some(cursor_shape(MAX_CURSOR_DIMENSION + 1, 1, 0, 0, 0))),
            // Zero-sized, hotspot outside, byte length mismatch.
            cursor(4, Some(cursor_shape(0, 4, 0, 0, 0))),
            cursor(5, Some(cursor_shape(2, 2, 2, 0, 16))),
            cursor(6, Some(cursor_shape(2, 2, 0, 0, 15))),
            // Valid shape and a plain position update pass through.
            cursor(7, Some(good.clone())),
            cursor(8, None),
        ];
        let (tx, rx) = mpsc::channel(stream.len());
        for c in stream {
            tx.send(c).await.unwrap();
        }
        drop(tx);
        let sink = Sink::default();
        cursor_pump("s1".into(), rx, sink.clone()).await;
        let cursors = sink.cursors.lock().unwrap();
        // Every update still arrives (position/visibility kept, in order), but
        // only the valid bitmap survives.
        let expected: Vec<_> = (1..=8)
            .map(|x| cursor(x, (x == 7).then(|| good.clone())))
            .collect();
        assert_eq!(*cursors, expected);
        assert!(cursors
            .iter()
            .filter_map(|c| c.shape.as_ref())
            .all(|s| s.check().is_ok()));
    }

    #[tokio::test]
    async fn persistent_hostile_stream_aborts_the_pump() {
        let bad = frame(MAX_FRAMEBUFFER_DIMENSION * 2, 1, Vec::new());
        let (tx, rx) = mpsc::channel(4);
        let sink = Sink::default();
        let pump = tokio::spawn(frame_pump("s1".into(), rx, sink.clone(), None));
        // A hostile backend keeps sending; the pump must cut it off rather than
        // consume forever, and closing its end makes further sends fail.
        let mut sent = 0u32;
        while tx.send(bad.clone()).await.is_ok() {
            sent += 1;
            assert!(
                sent <= MAX_CONSECUTIVE_REJECTED_FRAMES + 8,
                "pump never aborted"
            );
        }
        let end = pump.await.unwrap();
        assert!(sink.frames.lock().unwrap().is_empty());
        // The pump reports the abort; the supervisor turns it into a terminal
        // `Disconnected` with the typed message (covered in its tests).
        assert_eq!(
            end,
            PumpEnd {
                aborted: true,
                painted: false
            }
        );
    }

    #[tokio::test]
    async fn slow_consumer_backpressure_keeps_the_channel_bounded() {
        // The backend-side channel is bounded: while the pump is not draining,
        // a flooding backend is back-pressured (try_send fails) instead of
        // queueing unboundedly; once the pump runs, every queued valid frame
        // is delivered in order.
        let (tx, rx) = mpsc::channel(2);
        tx.try_send(frame(4, 4, Vec::new())).unwrap();
        tx.try_send(frame(5, 5, Vec::new())).unwrap();
        assert!(tx.try_send(frame(6, 6, Vec::new())).is_err());
        drop(tx);
        let sink = Sink::default();
        frame_pump("s1".into(), rx, sink.clone(), None).await;
        let sizes: Vec<_> = sink
            .frames
            .lock()
            .unwrap()
            .iter()
            .map(|f| f.width)
            .collect();
        assert_eq!(sizes, vec![4, 5]);
    }
}

#[cfg(all(test, feature = "mock-remote-desktop"))]
mod tests {
    use super::*;
    use std::sync::Mutex as StdMutex;
    use std::time::Duration;

    /// The state-event code follows the IPC envelope's classification (#5380):
    /// every typed core connect kind maps to its code, auth to `auth_failed`,
    /// and an untyped failure stays unclassified.
    #[test]
    fn failure_code_matches_the_envelope_classification() {
        for kind in ConnectFailureKind::ALL {
            let err = SessionError::classified(kind, "h:3389: boom");
            assert_eq!(
                failure_code(&err),
                Some(IpcErrorCode::from_connect_failure_kind(kind))
            );
            assert_eq!(failure_message(&err), "h:3389: boom");
        }
        assert_eq!(
            failure_code(&SessionError::AuthFailed),
            Some(IpcErrorCode::AuthFailed)
        );
        let untyped = SessionError::ConnectionFailed("tls failed".into());
        assert_eq!(failure_code(&untyped), None);
        assert_eq!(failure_message(&untyped), "Connection failed: tls failed");
    }

    /// Recording sink for assertions without a Tauri runtime.
    #[derive(Clone, Default)]
    struct RecordingSink {
        frames: Arc<StdMutex<usize>>,
        /// Frames whose dirty rect covers the whole surface (a full repaint).
        full_frames: Arc<StdMutex<usize>>,
        cursors: Arc<StdMutex<usize>>,
        states: Arc<StdMutex<Vec<GraphicalState>>>,
        cert_prompts: Arc<StdMutex<Vec<RemoteDesktopCertPromptEvent>>>,
        /// `remote-desktop-clipboard` texts, in emission order (#4836).
        clipboard: Arc<StdMutex<Vec<String>>>,
        /// Texts written to the host OS clipboard, in order (#6927).
        local_clipboard: Arc<StdMutex<Vec<String>>>,
    }

    impl GraphicalEventSink for RecordingSink {
        fn emit_frame(&self, event: &RemoteDesktopFrameEvent) {
            *self.frames.lock().unwrap() += 1;
            let f = &event.frame;
            if f.rects
                .iter()
                .any(|r| r.x == 0 && r.y == 0 && r.width == f.width && r.height == f.height)
            {
                *self.full_frames.lock().unwrap() += 1;
            }
        }
        fn emit_cursor(&self, _event: &RemoteDesktopCursorEvent) {
            *self.cursors.lock().unwrap() += 1;
        }
        fn emit_clipboard(&self, event: &RemoteDesktopClipboardEvent) {
            self.clipboard.lock().unwrap().push(event.text.clone());
        }
        fn write_local_clipboard(&self, text: &str) {
            self.local_clipboard.lock().unwrap().push(text.to_string());
        }
        fn emit_state(&self, event: &RemoteDesktopStateEvent) {
            self.states.lock().unwrap().push(event.state);
        }
        fn emit_cert_prompt(&self, event: &RemoteDesktopCertPromptEvent) {
            self.cert_prompts.lock().unwrap().push(event.clone());
        }
    }

    fn manager() -> GraphicalSessionManager {
        let registry = Arc::new(crate::session::registry::build_desktop_registry());
        GraphicalSessionManager::new(registry, Arc::new(RdpTrustStore::in_memory()))
    }

    #[tokio::test]
    async fn connect_emits_states_and_frames() {
        let mgr = manager();
        let sink = RecordingSink::default();
        let sid = mgr
            .connect("mock-remote-desktop", serde_json::json!({}), sink.clone())
            .await
            .expect("connect");
        assert_eq!(mgr.session_count().await, 1);

        let states = sink.states.lock().unwrap().clone();
        assert_eq!(
            states,
            vec![
                GraphicalState::Connecting,
                GraphicalState::Authenticating,
                GraphicalState::Active,
            ]
        );

        // Frames flow within a moment.
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert!(
            *sink.frames.lock().unwrap() >= 1,
            "frames should be emitted"
        );
        assert!(
            *sink.cursors.lock().unwrap() >= 1,
            "cursors should be emitted"
        );

        mgr.disconnect(&sid, sink.clone())
            .await
            .expect("disconnect");
        assert_eq!(mgr.session_count().await, 0);
        assert!(sink
            .states
            .lock()
            .unwrap()
            .contains(&GraphicalState::Closed));
    }

    #[tokio::test]
    async fn resize_input_and_clipboard_round_trip() {
        let mgr = manager();
        let sink = RecordingSink::default();
        let sid = mgr
            .connect("mock-remote-desktop", serde_json::json!({}), sink.clone())
            .await
            .expect("connect");

        mgr.resize(&sid, 640, 480, None, sink.clone())
            .await
            .expect("resize");
        mgr.send_input(
            &sid,
            InputEvent::Key {
                code: "KeyA".to_string(),
                pressed: true,
                keysym: None,
            },
        )
        .await
        .expect("input");

        assert_eq!(mgr.session_count().await, 1);
        mgr.send_clipboard(&sid, "hello".to_string(), sink.clone())
            .await
            .expect("set clipboard");
        assert_eq!(
            mgr.get_clipboard(&sid).await.expect("get"),
            Some("hello".to_string())
        );

        mgr.disconnect(&sid, sink).await.expect("disconnect");
    }

    /// Poll `sink` until it has recorded `n` clipboard texts (or give up).
    async fn clipboard_events(sink: &RecordingSink, n: usize) -> Vec<String> {
        for _ in 0..100 {
            if sink.clipboard.lock().unwrap().len() >= n {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        // Let any (wrongly) pending extra emission land before asserting.
        tokio::time::sleep(Duration::from_millis(50)).await;
        sink.clipboard.lock().unwrap().clone()
    }

    #[tokio::test]
    async fn clipboard_pump_pushes_server_changes_live() {
        let (tx, rx) = tokio::sync::watch::channel(String::new());
        let sink = RecordingSink::default();
        let pump = tokio::spawn(clipboard_pump(
            "s1".to_string(),
            rx,
            LastClipboard::default(),
            sink.clone(),
        ));
        // The empty initial value is not a copy.
        assert!(clipboard_events(&sink, 0).await.is_empty());
        tx.send_replace("first".to_string());
        assert_eq!(clipboard_events(&sink, 1).await, vec!["first"]);
        tx.send_replace("second".to_string());
        assert_eq!(clipboard_events(&sink, 2).await, vec!["first", "second"]);
        // The backend dropping its sender ends the pump.
        drop(tx);
        tokio::time::timeout(Duration::from_secs(1), pump)
            .await
            .expect("pump ends with its sender")
            .unwrap();
    }

    #[tokio::test]
    async fn clipboard_pump_pushes_a_copy_made_before_it_subscribed() {
        let (tx, _initial) = tokio::sync::watch::channel(String::new());
        tx.send_replace("early".to_string());
        // Subscribing marks "early" as seen; the pump must still push it.
        let rx = tx.subscribe();
        let sink = RecordingSink::default();
        let pump = tokio::spawn(clipboard_pump(
            "s1".to_string(),
            rx,
            LastClipboard::default(),
            sink.clone(),
        ));
        assert_eq!(clipboard_events(&sink, 1).await, vec!["early"]);
        pump.abort();
    }

    #[tokio::test]
    async fn clipboard_pump_suppresses_the_echo_of_a_local_send() {
        let (tx, rx) = tokio::sync::watch::channel(String::new());
        let sink = RecordingSink::default();
        let last = LastClipboard::default();
        let pump = tokio::spawn(clipboard_pump(
            "s1".to_string(),
            rx,
            last.clone(),
            sink.clone(),
        ));
        // A local send records its text; the server echoing it back (even
        // repeatedly) is no change, so nothing loops back to the panel.
        record_clipboard(&last, "sent");
        tx.send_replace("sent".to_string());
        tx.send_replace("sent".to_string());
        assert!(clipboard_events(&sink, 1).await.is_empty());
        // A real server copy still goes through — once.
        tx.send_replace("server".to_string());
        tx.send_replace("server".to_string());
        assert_eq!(clipboard_events(&sink, 1).await, vec!["server"]);
        pump.abort();
    }

    #[tokio::test]
    async fn clipboard_pump_does_not_push_oversize_text() {
        let (tx, rx) = tokio::sync::watch::channel(String::new());
        let sink = RecordingSink::default();
        let pump = tokio::spawn(clipboard_pump(
            "s1".to_string(),
            rx,
            LastClipboard::default(),
            sink.clone(),
        ));
        tx.send_replace("x".repeat(MAX_PUSHED_CLIPBOARD_TEXT_BYTES + 1));
        assert!(clipboard_events(&sink, 1).await.is_empty());
        assert!(sink.local_clipboard.lock().unwrap().is_empty());
        let at_cap = "y".repeat(MAX_PUSHED_CLIPBOARD_TEXT_BYTES);
        tx.send_replace(at_cap.clone());
        assert_eq!(clipboard_events(&sink, 1).await, vec![at_cap]);
        pump.abort();
    }

    #[tokio::test]
    async fn server_copy_reaches_the_frontend_and_a_send_is_echoed_once() {
        let mgr = manager();
        let sink = RecordingSink::default();
        let sid = mgr
            .connect(
                "mock-remote-desktop",
                serde_json::json!({ "remoteCopy": "from server" }),
                sink.clone(),
            )
            .await
            .expect("connect");
        // The server-originated copy is pushed without any pull.
        assert_eq!(clipboard_events(&sink, 1).await, vec!["from server"]);
        // The mock echoes a local set like a VNC server; the panel sees the
        // send's own echo exactly once — no loop.
        mgr.send_clipboard(&sid, "hello".to_string(), sink.clone())
            .await
            .expect("send");
        assert_eq!(
            clipboard_events(&sink, 2).await,
            vec!["from server", "hello"]
        );
        // Only the server copy reached the host OS clipboard (#6927): the
        // local send came from here and its echo is suppressed.
        assert_eq!(
            sink.local_clipboard.lock().unwrap().clone(),
            vec!["from server"]
        );
        mgr.disconnect(&sid, sink).await.expect("disconnect");
    }

    #[tokio::test]
    async fn clipboard_sync_off_pushes_no_server_copy() {
        let mgr = manager();
        let sink = RecordingSink::default();
        let sid = mgr
            .connect(
                "mock-remote-desktop",
                serde_json::json!({ "remoteCopy": "from server", "clipboardSync": false }),
                sink.clone(),
            )
            .await
            .expect("connect");
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(sink.clipboard.lock().unwrap().is_empty());
        // Sync off never touches the host OS clipboard (#6927).
        assert!(sink.local_clipboard.lock().unwrap().is_empty());
        // An explicit pull still works.
        assert_eq!(
            mgr.get_clipboard(&sid).await.expect("get"),
            Some("from server".to_string())
        );
        // A panel send is not a remote copy either. It runs after the pull,
        // because it replaces the remote clipboard the pull reads. Only the
        // pump writes the local clipboard, and sync off spawns none, so no
        // wait is needed once the send returned.
        mgr.send_clipboard(&sid, "typed".to_string(), sink.clone())
            .await
            .expect("send");
        assert!(sink.local_clipboard.lock().unwrap().is_empty());
        mgr.disconnect(&sid, sink).await.expect("disconnect");
    }

    /// The size recorded for replay after an auto-reconnect.
    async fn recorded_size(mgr: &GraphicalSessionManager, sid: &str) -> Option<RequestedSize> {
        let (_, _, last_size) = mgr.session_handles(sid).await.expect("session");
        let size = *last_size.lock().unwrap();
        size
    }

    #[tokio::test]
    async fn fixed_resolution_session_ignores_resize_requests() {
        // A session pinned to a fixed size never resizes the remote,
        // and records nothing an auto-reconnect could replay — the re-dial uses
        // the same fixed settings instead.
        let mgr = manager();
        let sink = RecordingSink::default();
        let sid = mgr
            .connect(
                "mock-remote-desktop",
                serde_json::json!({ "resolutionMode": "fixed", "width": 1024, "height": 768 }),
                sink.clone(),
            )
            .await
            .expect("connect");

        mgr.resize(&sid, 640, 480, None, sink.clone())
            .await
            .expect("a refused resize is not an error");
        assert_eq!(recorded_size(&mgr, &sid).await, None);
        assert!(
            !sink
                .states
                .lock()
                .unwrap()
                .contains(&GraphicalState::Resizing),
            "a fixed session must never enter Resizing"
        );
        mgr.disconnect(&sid, sink).await.expect("disconnect");
    }

    #[tokio::test]
    async fn dynamic_session_records_resize_for_reconnect_replay() {
        let mgr = manager();
        let sink = RecordingSink::default();
        let sid = mgr
            .connect(
                "mock-remote-desktop",
                serde_json::json!({ "resolutionMode": "dynamic" }),
                sink.clone(),
            )
            .await
            .expect("connect");

        mgr.resize(&sid, 1280, 960, Some(200), sink.clone())
            .await
            .expect("resize");
        // The display scale is replayed with the size (#6928).
        assert_eq!(
            recorded_size(&mgr, &sid).await,
            Some(RequestedSize {
                width: 1280,
                height: 960,
                scale_percent: Some(200),
            })
        );
        assert!(sink
            .states
            .lock()
            .unwrap()
            .contains(&GraphicalState::Resizing));
        mgr.disconnect(&sid, sink).await.expect("disconnect");
    }

    #[tokio::test]
    async fn monitor_layout_round_trips_through_the_manager() {
        let mgr = manager();
        let sink = RecordingSink::default();
        let sid = mgr
            .connect("mock-remote-desktop", serde_json::json!({}), sink.clone())
            .await
            .unwrap();
        assert!(mgr.monitor_layout(&sid).await.unwrap().is_empty());
        let two = [
            MonitorRect {
                primary: true,
                ..MonitorRect::new(0, 0, 640, 480)
            },
            MonitorRect::new(640, 0, 640, 480),
        ];
        mgr.set_monitor_layout(&sid, &two).await.unwrap();
        let reported = mgr.monitor_layout(&sid).await.unwrap();
        assert_eq!(reported.len(), 2);
        assert_eq!(reported[1].x, 640);
        // A single monitor is not a layout.
        let err = mgr.set_monitor_layout(&sid, &two[..1]).await.unwrap_err();
        assert!(matches!(err, TerminalError::InvalidParams(_)));
        let err = mgr.monitor_layout("nope").await.unwrap_err();
        assert!(matches!(err, TerminalError::SessionNotFound(_)));
        mgr.disconnect(&sid, sink).await.unwrap();
    }

    #[tokio::test]
    async fn a_multi_monitor_session_ignores_tab_resizes() {
        let mgr = manager();
        let sink = RecordingSink::default();
        let sid = mgr
            .connect(
                "mock-remote-desktop",
                serde_json::json!({ "monitors": "custom", "monitorCount": 2 }),
                sink.clone(),
            )
            .await
            .unwrap();
        assert!(mgr.is_fixed_resolution(&sid).await.unwrap());
        mgr.disconnect(&sid, sink).await.unwrap();
    }

    #[tokio::test]
    async fn resize_of_unknown_session_is_not_found() {
        let mgr = manager();
        let err = mgr
            .resize("nope", 640, 480, None, RecordingSink::default())
            .await
            .unwrap_err();
        assert!(matches!(err, TerminalError::SessionNotFound(_)));
    }

    #[tokio::test]
    async fn request_full_frame_emits_a_frame_on_attach() {
        // The full-frame-on-attach hook (#1904): a moved graphical tab landing in
        // a new window asks the backend to re-paint, which flows out as extra
        // frames through the running pump.
        let mgr = manager();
        let sink = RecordingSink::default();
        let sid = mgr
            .connect("mock-remote-desktop", serde_json::json!({}), sink.clone())
            .await
            .expect("connect");

        // Let the initial background frame drain so the baseline is settled.
        tokio::time::sleep(Duration::from_millis(250)).await;
        let before = *sink.full_frames.lock().unwrap();

        mgr.request_full_frame(&sid)
            .await
            .expect("full frame on attach");

        // A *full-surface* repaint follows within a moment — the ongoing
        // moving-block ticks only paint a small dirty rect, so a rising
        // full-frame count is attributable to the hook.
        tokio::time::sleep(Duration::from_millis(250)).await;
        let after = *sink.full_frames.lock().unwrap();
        assert!(
            after > before,
            "request_full_frame should emit a full-surface repaint (before={before}, after={after})"
        );

        // Unknown sessions are reported, not silently ignored.
        assert!(matches!(
            mgr.request_full_frame("nope").await,
            Err(TerminalError::SessionNotFound(_))
        ));

        mgr.disconnect(&sid, sink).await.expect("disconnect");
    }

    #[tokio::test]
    async fn remote_clipboard_files_default_empty_and_fetch_errors() {
        // The mock backend keeps the seam's default impls: no remote clipboard
        // files, and a fetch is unsupported. This exercises the manager
        // pass-throughs (#1804) end to end without a real RDP sidecar.
        let mgr = manager();
        let sink = RecordingSink::default();
        let sid = mgr
            .connect("mock-remote-desktop", serde_json::json!({}), sink.clone())
            .await
            .expect("connect");

        assert!(mgr
            .remote_clipboard_files(&sid)
            .await
            .expect("list")
            .is_empty());
        let err = mgr
            .fetch_remote_clipboard_file(&sid, 0)
            .await
            .expect_err("fetch unsupported on the mock backend");
        assert!(matches!(err, TerminalError::InternalError(_)));

        // Unknown sessions are reported, not silently empty.
        assert!(matches!(
            mgr.remote_clipboard_files("nope").await,
            Err(TerminalError::SessionNotFound(_))
        ));

        mgr.disconnect(&sid, sink).await.expect("disconnect");
    }

    #[tokio::test]
    async fn rejects_non_graphical_type() {
        let mgr = manager();
        let sink = RecordingSink::default();
        let err = mgr
            .connect("telnet", serde_json::json!({}), sink)
            .await
            .expect_err("telnet is not graphical");
        assert!(matches!(err, TerminalError::ConnectionFailed(_)));
    }

    #[tokio::test]
    async fn unknown_session_errors() {
        let mgr = manager();
        let err = mgr
            .send_input(
                "nope",
                InputEvent::Key {
                    code: "KeyA".to_string(),
                    pressed: true,
                    keysym: None,
                },
            )
            .await
            .expect_err("unknown session");
        assert!(matches!(err, TerminalError::SessionNotFound(_)));
    }

    /// Drive the cert pump directly with a known trust-store state and assert the
    /// three routing outcomes (#1767): remembered → no dialog (auto-accept),
    /// unknown → a first-contact prompt, changed → a MITM-flagged prompt.
    async fn run_cert_pump(
        trust_store: Arc<RdpTrustStore>,
        host: &str,
        fingerprint: &str,
    ) -> RecordingSink {
        run_cert_pump_with_pending(trust_store, host, fingerprint, None)
            .await
            .0
    }

    /// [`run_cert_pump`], also returning the pending-prompt slot it filled.
    async fn run_cert_pump_with_pending(
        trust_store: Arc<RdpTrustStore>,
        host: &str,
        fingerprint: &str,
        redirected_to: Option<&str>,
    ) -> (RecordingSink, PendingCert) {
        run_cert_pump_on_port(
            trust_store,
            host,
            DEFAULT_RDP_PORT,
            fingerprint,
            redirected_to,
        )
        .await
    }

    /// [`run_cert_pump_with_pending`] for a connection on `port` (#10137).
    async fn run_cert_pump_on_port(
        trust_store: Arc<RdpTrustStore>,
        host: &str,
        port: u16,
        fingerprint: &str,
        redirected_to: Option<&str>,
    ) -> (RecordingSink, PendingCert) {
        use termihub_core::connection::ConnectionType;
        let sink = RecordingSink::default();
        let (tx, rx) = tokio::sync::mpsc::channel(4);
        // A disconnected mock backend: `graphical()` is None, so the auto-accept
        // path is a no-op send — exactly what we want to observe (no dialog).
        let registry = crate::session::registry::build_desktop_registry();
        let conn: Box<dyn ConnectionType> = registry.create("mock-remote-desktop").unwrap();
        let connection = Arc::new(Mutex::new(conn));
        let pending: PendingCert = Arc::new(Mutex::new(None));

        let handle = tokio::spawn(cert_pump(
            "sid".to_string(),
            host.to_string(),
            port,
            rx,
            sink.clone(),
            connection,
            trust_store,
            pending.clone(),
        ));

        tx.send(CertPrompt {
            fingerprint: fingerprint.to_string(),
            subject: None,
            issuer: None,
            host: redirected_to.map(str::to_string),
            redirected_from: redirected_to.map(|_| "broker".to_string()),
            redirect_hop: redirected_to.map(|_| 1),
        })
        .await
        .unwrap();
        drop(tx);
        handle.await.unwrap();
        (sink, pending)
    }

    #[tokio::test]
    async fn cert_pump_keeps_an_unanswered_prompt_for_a_late_subscriber() {
        // The prompt event can fire before the tab listens (#4004): the same
        // prompt stays fetchable until the user decides.
        let store = Arc::new(RdpTrustStore::in_memory());
        let (sink, pending) = run_cert_pump_with_pending(store, "h", "sha256:AA", None).await;
        let emitted = sink.cert_prompts.lock().unwrap()[0].clone();
        let kept = pending.lock().await.clone().expect("the prompt is kept");
        assert_eq!(kept.session_id, emitted.session_id);
        assert_eq!(kept.host, "h");
        assert_eq!(kept.fingerprint, "sha256:AA");
        assert!(!kept.changed);
    }

    #[tokio::test]
    async fn cert_pump_keeps_nothing_for_a_remembered_fingerprint() {
        let store = Arc::new(RdpTrustStore::in_memory());
        store.remember("h", "sha256:AA");
        let (_, pending) = run_cert_pump_with_pending(store, "h", "sha256:AA", None).await;
        assert!(
            pending.lock().await.is_none(),
            "auto-accepted: nothing to ask"
        );
    }

    #[tokio::test]
    async fn cert_pump_auto_accepts_remembered_fingerprint() {
        let store = Arc::new(RdpTrustStore::in_memory());
        store.remember("h", "sha256:AA");
        let sink = run_cert_pump(store, "h", "sha256:AA").await;
        // Remembered → no user dialog.
        assert!(sink.cert_prompts.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn cert_pump_prompts_unknown_host() {
        let store = Arc::new(RdpTrustStore::in_memory());
        let sink = run_cert_pump(store, "h", "sha256:AA").await;
        let prompts = sink.cert_prompts.lock().unwrap();
        assert_eq!(prompts.len(), 1);
        assert!(!prompts[0].changed, "first contact is not a MITM warning");
        assert_eq!(prompts[0].fingerprint, "sha256:AA");
        assert_eq!(prompts[0].previous_fingerprints, None, "no invented prior");
        // The connection's own host is no redirect: no context on the wire.
        assert_eq!(prompts[0].redirected_from, None);
        assert_eq!(prompts[0].redirect_hop, None);
        let json = serde_json::to_value(&prompts[0]).unwrap();
        assert!(json.get("redirected_from").is_none());
        assert!(json.get("redirect_hop").is_none());
    }

    #[test]
    fn redirect_context_is_kept_only_for_a_redirect_target() {
        assert_eq!(
            redirect_context(Some("rdsh2"), Some("broker".into()), Some(2)),
            (Some("broker".to_string()), Some(2))
        );
        // A prompt for the connection's own host never claims a redirect.
        assert_eq!(
            redirect_context(None, Some("broker".into()), Some(2)),
            (None, None)
        );
    }

    /// A followed RDP server redirection (#5137) presents the target's
    /// certificate under the target's name: trusting the broker never trusts
    /// the target, and the dialog and "remember" key on the target.
    #[tokio::test]
    async fn cert_pump_keys_a_redirect_target_on_its_own_name() {
        let store = Arc::new(RdpTrustStore::in_memory());
        store.remember("broker", "sha256:AA");
        let (sink, pending) =
            run_cert_pump_with_pending(store.clone(), "broker", "sha256:AA", Some("rdsh2")).await;
        {
            let prompts = sink.cert_prompts.lock().unwrap();
            assert_eq!(prompts.len(), 1, "the broker's trust does not carry over");
            assert_eq!(prompts[0].host, "rdsh2");
            assert!(!prompts[0].changed, "a first contact with the target");
            // The dialog says which server sent the session on (#8475).
            assert_eq!(prompts[0].redirected_from.as_deref(), Some("broker"));
            assert_eq!(prompts[0].redirect_hop, Some(1));
            let json = serde_json::to_value(&prompts[0]).unwrap();
            assert_eq!(json["redirected_from"], "broker");
            assert_eq!(json["redirect_hop"], 1);
        }
        assert_eq!(
            pending.lock().await.as_ref().map(|p| p.host.clone()),
            Some("rdsh2".to_string())
        );

        // Once the target is remembered, it is auto-accepted on its own name.
        store.remember("rdsh2", "sha256:BB");
        let sink = run_cert_pump_with_pending(store, "broker", "sha256:BB", Some("rdsh2"))
            .await
            .0;
        assert!(sink.cert_prompts.lock().unwrap().is_empty());
    }

    /// Trust is keyed per host and port (#10137): the default port keys by the
    /// bare host, any other port by `host:port`, and the prompt names that key
    /// exactly as Settings ▸ Trusted hosts lists it.
    #[tokio::test]
    async fn cert_pump_keys_trust_per_host_and_port() {
        let store = Arc::new(RdpTrustStore::in_memory());
        store.remember("desk", "sha256:AA");
        // The default port: the remembered bare-host entry applies.
        let (sink, _) = run_cert_pump_on_port(store.clone(), "desk", 3389, "sha256:AA", None).await;
        assert!(sink.cert_prompts.lock().unwrap().is_empty());

        // Another port on the same host is another server: asked again.
        let (sink, pending) =
            run_cert_pump_on_port(store.clone(), "desk", 3390, "sha256:AA", None).await;
        {
            let prompts = sink.cert_prompts.lock().unwrap();
            assert_eq!(prompts.len(), 1);
            assert_eq!(prompts[0].host, "desk:3390");
            assert!(!prompts[0].changed, "first contact, not a changed key");
        }
        assert_eq!(
            pending.lock().await.as_ref().map(|p| p.host.clone()),
            Some("desk:3390".to_string()),
            "Accept for host remembers the host:port key"
        );

        // A redirect target is dialled on the connection's port.
        let (sink, _) =
            run_cert_pump_on_port(store, "broker", 3390, "sha256:BB", Some("rdsh2")).await;
        assert_eq!(sink.cert_prompts.lock().unwrap()[0].host, "rdsh2:3390");
    }

    #[tokio::test]
    async fn cert_pump_flags_changed_fingerprint_as_mitm() {
        let store = Arc::new(RdpTrustStore::in_memory());
        store.remember("h", "sha256:AA");
        // A different key for a remembered host.
        let sink = run_cert_pump(store, "h", "sha256:BB").await;
        let prompts = sink.cert_prompts.lock().unwrap();
        assert_eq!(prompts.len(), 1);
        assert!(prompts[0].changed, "changed fingerprint must warn (MITM)");
        // The previously trusted fingerprint comes from the trust store (#6792).
        assert_eq!(
            prompts[0].previous_fingerprints,
            Some(vec!["sha256:AA".to_string()])
        );
        assert_eq!(prompts[0].fingerprint, "sha256:BB");
        let json = serde_json::to_value(&prompts[0]).unwrap();
        assert_eq!(
            json["previous_fingerprints"],
            serde_json::json!(["sha256:AA"])
        );
    }
}

#[cfg(test)]
#[path = "graphical_connect_timeout_tests.rs"]
mod connect_timeout_tests;

/// The file side channel's place in the session lifecycle (#4384).
#[path = "graphical_manager_side_channels.rs"]
mod side_channels;

#[cfg(test)]
#[path = "graphical_establish_tests.rs"]
mod establish_tests;
