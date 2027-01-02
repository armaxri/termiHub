//! Unified session manager using [`ConnectionType`] from `termihub_core`.
//!
//! Replaces the legacy `TerminalManager` with a single manager that holds
//! `Box<dyn ConnectionType>` for both local and remote (agent-mediated)
//! connections. Local connections use the core backend implementations;
//! remote connections use [`RemoteProxy`](super::remote_proxy::RemoteProxy).

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex as StdMutex};
// Used by the `tests` submodule (via `use super::*`).
#[cfg(test)]
use std::time::Duration;

use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

use serde::Serialize;
use tauri::Emitter;
use termihub_core::connection::{
    Capabilities, ConnectionType, ConnectionTypeInfo, ConnectionTypeRegistry, OutputReplay,
    SessionEndCause,
};
use termihub_core::output::session_log::{SessionLogConfig, SessionLogger};
use termihub_core::session::prompt_ready::wait_for_prompt;
#[cfg(test)]
use termihub_core::session::prompt_ready::MARK_ONLY_TIMEOUT;
use termihub_core::session::pump::{run_output_pump, OutputFlowGate, PumpOptions};
use termihub_core::session::registry::{Reservations, Sessions};
use tracing::{info, warn};

use crate::terminal::agent_manager::AgentRpcClient;
use crate::utils::errors::TerminalError;

// Re-exported into the `tests` submodule via its `use super::*` (the file-op
// mock browsers construct `FileEntry`); the file-op prod code that used it now
// lives in the `file_ops` submodule, so gate it to test builds.
#[cfg(test)]
use termihub_core::files::FileEntry;

use super::line_ending::{normalize_line_endings, LineEnding};
use super::output_capture::{OutputCapture, ScrollbackReplay, StreamPosition};
use super::output_sink::TerminalOutputSink;
use super::persistent_controller::PersistentController;
use super::remote_proxy::{ReattachOutcome, RemoteProxy, CORRELATION_ID_KEY};
use super::retained_request::{RetainedConnectionRequest, RetainedRequestStore};
use super::session_log::{
    default_session_log_dir, default_session_log_path_in, desktop_clock, prune_session_log_dir,
    transcript_title,
};
use super::ssh_keyboard_interactive::with_prompt_owner;
use crate::session_projection::store::PluginSessionExit;
use termihub_core::output::session_log_retention::RetentionPolicy;

/// Maximum number of concurrent sessions.
const MAX_SESSIONS: usize = 50;

/// Maximum coalesced output size per emit (32 KB).
const MAX_COALESCE_BYTES: usize = 32 * 1024;

/// Longest wait for the shell's OSC 133 prompt-start mark before a
/// connection's initial command is sent anyway (#4345), for a backend that
/// cannot tell when its shell waits at the prompt (serial, telnet, plain
/// `sh`). Local bash / zsh / fish and SSH shells are watched instead (#5029);
/// see [`wait_for_prompt`].
#[cfg(test)]
const INITIAL_COMMAND_READY_TIMEOUT: Duration = MARK_ONLY_TIMEOUT;

/// Output event emitted via Tauri events.
///
/// Terminal output is the app's single most important hot path — every byte of
/// process output crosses the webview IPC boundary through this event. The
/// `data` bytes are serialized as a **base64 string** rather than serde's
/// default JSON number-array for `Vec<u8>` (which is a 3.3–4x byte bloat plus a
/// per-byte array→`Uint8Array` copy on the frontend). base64 mirrors the remote
/// protocol, is ~2.5x smaller on the wire, and decodes in one pass on the TS
/// side (`app/src/services/events.ts`). The field stays `Vec<u8>` in Rust so the
/// producer (the output reader loop) and tests are unchanged; only the wire form
/// differs (#2072).
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct TerminalOutputEvent {
    pub session_id: String,
    /// Terminal output bytes as a base64 (standard alphabet, padded) string.
    ///
    /// The field is `Vec<u8>` in Rust but serialized as a base64 string on the
    /// wire (see the type-level docs and `serialize_bytes_base64`); the TS side
    /// receives a `string` and decodes it with `base64ToBytes`
    /// (`app/src/services/events.ts`), so the generated type is overridden to
    /// `string` to match the wire form rather than serde's default byte array.
    #[serde(serialize_with = "serialize_bytes_base64")]
    #[cfg_attr(test, ts(type = "string"))]
    pub data: Vec<u8>,
    /// Where `data` starts in the session's output stream (#5990): how many
    /// bytes this desktop received from the session before it. A tab that
    /// repainted a [`ScrollbackReplay`](super::output_capture::ScrollbackReplay)
    /// skips the part the replay already holds.
    #[cfg_attr(test, ts(type = "number"))]
    pub offset: u64,
    /// Which output stream of the session `offset` is in: a session created
    /// again under the same id starts a new one at 0, with a larger epoch.
    #[cfg_attr(test, ts(type = "number"))]
    pub epoch: u64,
}

/// Serialize a byte slice as a base64 (standard alphabet, padded) string.
///
/// Paired with the base64 decode in `app/src/services/events.ts`; the two are exact
/// inverses, including high bytes (0x80–0xFF), UTF-8 multi-byte sequences, and
/// empty input (which encodes to the empty string). See [`TerminalOutputEvent`].
pub(super) fn serialize_bytes_base64<S>(bytes: &[u8], serializer: S) -> Result<S::Ok, S::Error>
where
    S: serde::Serializer,
{
    serializer.serialize_str(&crate::utils::ipc_bytes::encode_bytes_base64(bytes))
}

/// Exit event emitted when a terminal process exits.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct TerminalExitEvent {
    pub session_id: String,
    pub exit_code: Option<i32>,
    /// Why the session's link ended on its own (#5696): the server closed it,
    /// an I/O error or a timeout. `null` when the backend cannot tell or the
    /// session was closed deliberately.
    #[cfg_attr(
        test,
        ts(type = "import(\"./SessionEndCause\").SessionEndCause | null")
    )]
    pub end_cause: Option<SessionEndCause>,
    /// Which output stream of the session ended (#6032), as `terminal-output`
    /// carries it: a session created again under the same id has a newer one,
    /// and a tab attached to that ignores this event if it arrives late.
    #[cfg_attr(test, ts(type = "number"))]
    pub epoch: u64,
}

/// State change event emitted when a persistent session transitions state.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct PersistentSessionStateEvent {
    pub connection_id: String,
    pub session_id: Option<String>,
    pub state: String,
    pub attached_tab_count: u32,
    pub error_message: Option<String>,
}

/// Summary of a persistent session, returned by `list_persistent_sessions` —
/// a test introspection hook since its IPC command had no frontend caller and
/// was removed (#4344).
#[cfg(test)]
#[derive(Debug, Clone)]
pub struct PersistentSessionSummary {
    pub connection_id: String,
    pub session_id: String,
    pub attached_tab_count: u32,
}

/// Internal record for a persistent session.
///
/// Fields are `pub(super)` so the persistent-session facade
/// ([`super::persistent_controller`]) can read and construct records while the
/// registry (`persistent_sessions`) stays a field on the manager (#2111).
pub(super) struct PersistentRecord {
    pub(super) connection_id: String,
    pub(super) session_id: String,
    pub(super) attached_tabs: HashSet<String>,
    /// Agent-side session ID — used to re-attach to the daemon when the desktop
    /// session entry is cleaned up after an agent SSH disconnect.
    pub(super) remote_session_id: Option<String>,
    /// Agent that owns this session — paired with `remote_session_id` for reconnect.
    pub(super) agent_id: Option<String>,
}

// ── EventEmitter trait ─────────────────────────────────────────────

/// Abstracts frontend event delivery for dependency injection in tests.
///
/// The production implementation wraps `tauri::AppHandle` and emits
/// Tauri events to the webview. Test implementations record emitted
/// events for assertions without requiring a real Tauri runtime.
pub trait EventEmitter: Clone + Send + Sync + 'static {
    /// Emit a terminal output chunk. Returns `false` if delivery failed
    /// (e.g., the webview was closed), signalling the reader to stop.
    fn emit_output(&self, event: &TerminalOutputEvent) -> bool;

    /// Emit a session exit notification.
    fn emit_exit(&self, event: &TerminalExitEvent);

    /// Emit a persistent session state change. Default no-op for test implementations.
    fn emit_persistent_state(&self, _event: &PersistentSessionStateEvent) {}

    /// Emit a connect-stage update (#5068). Default no-op for test emitters.
    fn emit_connect_progress(&self, _event: &super::connect_progress::ConnectProgressEvent) {}

    /// Emit that a session's initial command is held, or no longer (#5509).
    /// Default no-op for test emitters.
    fn emit_initial_command_held(&self, _event: &InitialCommandHeldEvent) {}

    /// Emit that a session's auto-login was rejected or timed out (#8752).
    /// Default no-op for test emitters.
    fn emit_auto_login_failure(&self, _event: &AutoLoginFailureEvent) {}

    /// Fold a genuine-drop session-lifecycle transition **server-side** (#2439).
    ///
    /// Called from the `terminal-exit` source ([`SessionManager::emit_and_cleanup`])
    /// for a genuine drop, keyed by the frontend `tab_id`. Default no-op for test
    /// emitters (no projection store); the production `AppHandle` folds into the
    /// managed `session-lifecycle` store — a benign convergent double-write with
    /// the client's `setTerminalExited` mirror (like the connect/kill folds).
    fn fold_session_drop(&self, _tab_id: &str, _fold: DropFold) {}

    /// Fold an **initial** connect failure server-side (#2439, part of #2205).
    ///
    /// Called from the [`SessionManager::create_connection`] source for a
    /// **genuine** (non-cancelled), **initial** (`retryCount == 0`), **direct**
    /// (non-agent) connect failure, keyed by the frontend `tab_id`. It is the
    /// symmetric third arm of the command's connect/connected fold: a failed
    /// initial direct connect settles the tab-keyed region entry `Failed`. Default
    /// no-op for test emitters (no projection store); the production `AppHandle`
    /// folds `session.connectFailed` into the managed `session-lifecycle` store.
    ///
    /// Deliberately **not** folded here (each still owned by the client, so folding
    /// would diverge): a **cancellation** (a Stop, not a failure — gated on the
    /// connect token by the caller); a **reconnect attempt** (`retryCount > 0`,
    /// owned by the client reconnect loop + the backend timer #2203, whose
    /// give-up is not yet source-foldable); and an **agent** connect (the frontend
    /// silently auto-retries it without an intent) — except a rejected credential,
    /// which is terminal on every path (#3089).
    ///
    /// `auth_failed` classifies the failure at the source from the typed core error
    /// (`SessionError::AuthFailed`) **before** it is stringified: a genuine
    /// auth rejection folds the distinct, non-retryable terminal `AuthFailed` state
    /// instead of the transient `Failed`, so the frontend surfaces "fix credentials
    /// & reconnect" rather than a generic connect error.
    fn fold_connect_failed(&self, _tab_id: &str, _error: &str, _auth_failed: bool) {}

    /// Fold a **user-initiated retry** (`retryCount > 0`, e.g. after the user
    /// re-entered credentials, #3089) that the server rejected by
    /// authentication, keyed by the tab id. The fold is guarded on the region
    /// being `connecting` (the client's `session.connect` for that retry), so a
    /// backend redrive attempt — `reconnecting`, whose own
    /// `reconnect_auth_failed` fold stops the loop and scrubs its secrets — is
    /// never pre-empted. Lands the tab back on the terminal `authFailed` state.
    fn fold_retry_auth_failed(&self, _tab_id: &str, _error: &str) {}

    /// Fold a **files-only** session (#4078), keyed by the tab id: the host
    /// refused the shell but SFTP works, so the session stays up and the tab
    /// shows the "no shell" info panel. Default no-op for test emitters; the
    /// production `AppHandle` folds it into the `session-lifecycle` store.
    fn fold_files_only(&self, _tab_id: &str) {}

    /// Fold why a plugin session's **sandboxed plugin process** failed
    /// (#4188), keyed by the tab id, for the crash overlay. Default no-op for
    /// test emitters; the production `AppHandle` folds it into the
    /// `session-lifecycle` store.
    fn fold_plugin_exit(&self, _tab_id: &str, _exit: PluginSessionExit) {}

    /// Fold that the agent-hosted session `remote_session_id` on `agent_id`
    /// ended on its own (#7499): its process exited, or its link closed with a
    /// cause the agent reported. Default no-op for test emitters; the
    /// production `AppHandle` marks the session `exited` in the agents
    /// region, so the sidebar stops listing it as active before the next
    /// `session.list`.
    fn fold_agent_session_exited(&self, _agent_id: &str, _remote_session_id: &str) {}
}

impl<R: tauri::Runtime> EventEmitter for tauri::AppHandle<R> {
    fn emit_output(&self, event: &TerminalOutputEvent) -> bool {
        use crate::window::{OutputEmitTarget, WindowManager};
        use tauri::Manager;
        // Narrow this hot-path emit to the window that hosts the
        // session, instead of broadcasting every byte to every window (each of
        // which would then deserialize and discard output for sessions it does
        // not render). The `session_id → window` ownership map (#1900/#1939) is
        // the authoritative source of which window renders a session — the same
        // map that gates `resize` via `may_resize`. An **unclaimed** session
        // (background/spawned, or the brief pre-claim moment on open/move) has no
        // owner and falls back to the legacy broadcast, so output is never routed
        // away from the window actually showing it. The scrollback a
        // (re)attaching tab renders is authoritative from the backend ring-buffer
        // replay, not this live tail, so a narrowed stream cannot lose bytes when
        // a tab moves between windows.
        let target = self
            .try_state::<WindowManager>()
            .map(|wm| wm.output_target(&event.session_id))
            .unwrap_or(OutputEmitTarget::Broadcast);
        match target {
            OutputEmitTarget::Window(label) => self
                .emit_to(tauri::EventTarget::labeled(label), "terminal-output", event)
                .is_ok(),
            OutputEmitTarget::Broadcast => self.emit("terminal-output", event).is_ok(),
        }
    }

    fn emit_exit(&self, event: &TerminalExitEvent) {
        let _ = self.emit("terminal-exit", event);
    }

    fn emit_persistent_state(&self, event: &PersistentSessionStateEvent) {
        let _ = self.emit("persistent-session-state-changed", event);
    }

    fn emit_connect_progress(&self, event: &super::connect_progress::ConnectProgressEvent) {
        let _ = self.emit("connect-progress", event);
    }

    fn emit_initial_command_held(&self, event: &InitialCommandHeldEvent) {
        let _ = self.emit("initial-command-held", event);
    }

    fn emit_auto_login_failure(&self, event: &AutoLoginFailureEvent) {
        let _ = self.emit("auto-login-failure", event);
    }

    fn fold_session_drop(&self, tab_id: &str, fold: DropFold) {
        use crate::session_projection::projection::fold_session_transition;
        use crate::session_projection::ReconnectTimerDriver;
        use tauri::Manager;
        match fold {
            DropFold::Reconnect => fold_session_transition(self, |store| store.reconnect(tab_id)),
            DropFold::Dropped => fold_session_transition(self, |store| store.dropped(tab_id, None)),
        }
        // Reconcile the backend reconnect timer at the **authoritative source**
        // fold (#2476): a resilient drop (`Reconnect` → `Waiting`) must ARM the
        // backend timer so the backend redrive drives the reconnect itself — it
        // is the sole driver of an agent reconnect and must not depend on the
        // client's `session.reconnect` mirror to start its own loop. Without this
        // the source fold set the store to `Reconnecting` but left the timer
        // unarmed (every `session.*` intent route calls `sync`, this fold did
        // not), so if the client mirror did not fire/reach the backend the tab
        // sat in `Reconnecting` forever with no attempt ever driven. `Dropped`
        // (terminal) cancels any pending timer. Idempotent with the client
        // mirror's own `sync` — a convergent double-arm. Off-path no-op when the
        // driver is not managed (headless projection unit tests).
        if let Some(driver) = self.try_state::<Arc<ReconnectTimerDriver>>() {
            (*driver).sync(tab_id);
        }
    }

    fn fold_connect_failed(&self, tab_id: &str, error: &str, auth_failed: bool) {
        use crate::session_projection::projection::fold_session_transition;
        fold_session_transition(self, |store| {
            if auth_failed {
                store.connect_auth_failed(tab_id, Some(error.to_string()))
            } else {
                store.connect_failed(tab_id, Some(error.to_string()))
            }
        });
    }

    fn fold_retry_auth_failed(&self, tab_id: &str, error: &str) {
        use crate::session_projection::projection::fold_session_transition;
        fold_session_transition(self, |store| {
            store.retry_auth_failed(tab_id, Some(error.to_string()))
        });
    }

    fn fold_files_only(&self, tab_id: &str) {
        use crate::session_projection::projection::fold_session_transition;
        fold_session_transition(self, |store| store.files_only(tab_id));
    }

    fn fold_plugin_exit(&self, tab_id: &str, exit: PluginSessionExit) {
        use crate::session_projection::projection::fold_session_transition;
        fold_session_transition(self, |store| store.plugin_exited(tab_id, exit));
    }

    fn fold_agent_session_exited(&self, agent_id: &str, remote_session_id: &str) {
        use crate::agents_projection::projection::fold_agent_transition;
        fold_agent_transition(self, |store| {
            store.mark_session_exited(agent_id, remote_session_id)
        });
    }
}

/// Information about an active session.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[cfg_attr(test, ts(rename = "LocalSessionInfo"))]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub id: String,
    pub title: String,
    pub connection_type: String,
    pub alive: bool,
    /// Set when the session is a remote proxy; identifies the agent it runs on.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub agent_id: Option<String>,
    /// `true` when the session was opened via the CLI/context-menu spawn path
    /// (#1446, #1466) — a container with no saved connection id. Recorded on the
    /// session itself so the Open Connections panel groups it under "Spawned
    /// Containers" from this authoritative backend marker, surviving a tab close
    /// (whereas the frontend `spawned` tab flag is lost once the tab is gone).
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub spawned: bool,
    /// How X11 forwarding runs for an SSH session with it on (#5586), for the
    /// Open Connections panel. Omitted when X11 forwarding is off.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(
        test,
        ts(type = "import(\"./X11ForwardingMode\").X11ForwardingMode", optional)
    )]
    pub x11_forwarding: Option<termihub_core::connection::X11ForwardingMode>,
    /// Why X11 forwarding is not active for the session, or why it fell back
    /// to the typed setup (#5601). Omitted when it is off or server-forwarded.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(
        test,
        ts(
            type = "import(\"./X11ForwardingReason\").X11ForwardingReason",
            optional
        )
    )]
    pub x11_forwarding_reason: Option<termihub_core::connection::X11ForwardingReason>,
}

/// One agent-hosted session's identity, for server-side `session-lifecycle`
/// region folds on a transient agent-transport break (#2556). Returned by
/// [`SessionManager::agent_hosted_sessions`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentHostedSession {
    /// The agent's session id (its `remote_session_id`); matched against
    /// `list_recovered_session_ids` to decide whether the session survived the
    /// transient break in place.
    pub remote_session_id: String,
    /// The desktop backend session id (uuid) that hosts this agent session.
    pub session_id: String,
    /// The frontend tab id the shared `session-lifecycle` region is keyed by.
    pub tab_id: String,
}

/// Internal session entry held by the manager.
///
/// `pub(super)` so the file-operations facade ([`super::file_ops`]) can resolve
/// a session's `connection` and forward file-browser calls (#2076); the manager
/// remains the only place entries are constructed and mutated.
pub(super) struct SessionEntry {
    /// Shared so blocking backend I/O can run outside the `sessions` lock
    /// (#4300); see [`session_io`].
    pub(super) connection: Arc<dyn ConnectionType>,
    pub(super) info: SessionInfo,
    /// Remote session ID assigned by the agent (set for remote proxy sessions).
    pub(super) remote_session_id: Option<String>,
    /// Line ending applied to interactive input (Enter / paste) for this
    /// session. Set by the frontend via `set_session_line_ending`; defaults to
    /// [`LineEnding::Lf`] until then.
    pub(super) line_ending: LineEnding,
    /// Cancellation handle for this session's detached output-reader task.
    /// The reader is spawned with [`tokio::spawn`] and its
    /// `JoinHandle` is dropped, so without this the task can only stop once it
    /// happens to observe the output channel reaching EOF — which relies on the
    /// backend's `disconnect()` promptly dropping the sender. Holding this token
    /// lets teardown ([`SessionManager::close_session`]) stop the reader
    /// deterministically: cancelling it breaks the reader's recv loop and it
    /// still runs its normal end-of-stream cleanup (`emit_and_cleanup`), so no
    /// output-buffer / logger state is leaked and no reader lingers.
    pub(super) reader_cancel: CancellationToken,
    /// Coordinates this session's write / resize / teardown outside the
    /// `sessions` lock (#4300): the per-session input order and the gate close
    /// waits on before `disconnect()`.
    pub(super) io: SessionIo,
    /// The scrollback capture of this entry's output stream. It also tells the
    /// stream from another one under the same session id (#6004).
    pub(super) capture: Arc<StdMutex<OutputCapture>>,
}

/// Entry access the desktop session-ownership map offers its helpers
/// (#3095).
///
/// The manager owns its sessions in a core [`Sessions<SessionEntry>`] container.
/// The static helpers that detached tasks and the borrowing facades use
/// ([`SessionManager::emit_and_cleanup`], [`SessionManager::run_output_reader`],
/// the input writers, `FileOps`, `MonitoringController`) only ever *look up*,
/// *scan* or *remove* entries, so they are generic over this narrow seam rather than
/// over a concrete map type. That keeps them container-agnostic — the settle
/// policy (drop-fold, ring buffer, loggers) stays in `emit_and_cleanup`; only
/// the mechanical map operation is delegated here.
pub(super) trait SessionMap: Send + 'static {
    /// Borrow the entry for `id`.
    fn get(&self, id: &str) -> Option<&SessionEntry>;
    /// Remove and return the entry for `id`.
    fn remove(&mut self, id: &str) -> Option<SessionEntry>;
    /// Iterate over every entry, in unspecified order.
    fn values(&self) -> impl Iterator<Item = &SessionEntry>;
}

impl SessionMap for Sessions<SessionEntry> {
    fn get(&self, id: &str) -> Option<&SessionEntry> {
        Sessions::get(self, id)
    }

    fn remove(&mut self, id: &str) -> Option<SessionEntry> {
        Sessions::remove(self, id)
    }

    fn values(&self) -> impl Iterator<Item = &SessionEntry> {
        Sessions::values(self)
    }
}

/// Test-only adapter: the helper unit tests build their fixture maps as a plain
/// `HashMap<String, SessionEntry>`, which the generic helpers accept unchanged.
#[cfg(test)]
impl SessionMap for HashMap<String, SessionEntry> {
    fn get(&self, id: &str) -> Option<&SessionEntry> {
        HashMap::get(self, id)
    }

    fn remove(&mut self, id: &str) -> Option<SessionEntry> {
        HashMap::remove(self, id)
    }

    fn values(&self) -> impl Iterator<Item = &SessionEntry> {
        HashMap::values(self)
    }
}

/// Per-session scrollback capture buffers, keyed by `session_id` (#1900).
///
/// The outer lock guards the map (held only at create/replay/cleanup); each
/// inner lock guards one session's [`OutputCapture`], written on the hot output
/// path and read on replay.
type OutputBuffers = Arc<StdMutex<HashMap<String, Arc<StdMutex<OutputCapture>>>>>;

/// Per-session output-to-file loggers, keyed by `session_id` (#1960).
///
/// An entry exists only while a session is actively logging (started via the
/// toolbar toggle or a per-connection setting). The output reader looks the
/// logger up on each emitted chunk, so logging can be started and stopped mid
/// session without disturbing the reader.
pub(super) type SessionLoggers = Arc<StdMutex<HashMap<String, Arc<StdMutex<SessionLogger>>>>>;

/// Backend `session_id` (uuid) → frontend `tab_id` identity bridge (#2431).
///
/// The shared `session-lifecycle` projection region is keyed by the **frontend
/// tab id** (deliberately — it survives a reconnect even as the backend
/// `session_id` changes; see `app/src/store/sessionBridge.ts`). Backend sources of
/// lifecycle transitions (`create_connection`, the `terminal-exit` emission,
/// `close_session`) only know the uuid `session_id` / the caller's `connect_id`,
/// so without this map the server could not address a session's tab-id-keyed
/// region entry. `create_connection` records the mapping (parsing the tab id from
/// `connect_id = ${tabId}:${retryCount}`), and every session-removal path clears
/// it, so the map tracks exactly the live sessions that carry a tab id.
///
/// The value is a [`TabBinding`], not a bare tab id: it also carries the tab's
/// **resilient-reconnect** determination (#2439), so a genuine drop observed at
/// the `terminal-exit` source can be folded as `reconnect` (resilient) vs
/// `dropped` (non-resilient) server-side, converging with the client.
type SessionTabIds = Arc<StdMutex<HashMap<String, TabBinding>>>;

/// The result of [`SessionManager::attach_persistent_tab`] (#3404).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PersistentAttach {
    /// The persistent session's desktop session id.
    pub session_id: String,
    /// The persistent session's new attached-tab count.
    pub count: u32,
    /// `true` when re-creating the desktop entry required a plain re-attach that
    /// was refused because another desktop holds the session: the entry
    /// and tab binding are registered, but the tab must fold `Evicted`.
    pub held_by_peer: bool,
}

/// The result of [`SessionManager::reattach_agent_session`] (#2512, #3404).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentReattach {
    /// The fresh desktop session id the tab re-attaches terminal I/O to.
    pub session_id: String,
    /// `true` when the plain re-attach was refused because another desktop holds
    /// the agent session: the desktop entry is registered (so Reclaim
    /// works) but the tab must fold `Evicted`, not `Connected`, and never retry.
    pub held_by_peer: bool,
}

/// A live session's frontend identity + drop classification (#2431, #2439).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct TabBinding {
    /// The frontend tab id the `session-lifecycle` region is keyed by.
    pub(super) tab_id: String,
    /// Whether the owning tab is a resilient-reconnect tab — the client's
    /// `isResilientReconnectTab` computed at connect time and passed to the
    /// backend (#2439). Decides a genuine drop's server-side fold:
    /// `reconnect` when `true`, `dropped` when `false`.
    pub(super) resilient: bool,
    /// The agent hosting the session, `None` for a direct session (#4459). Lets
    /// a user agent Disconnect find the agent's tabs without awaiting the
    /// async `sessions` lock.
    pub(super) agent_id: Option<String>,
}

/// The session-lifecycle transition to fold for a **genuine** (non-killed) exit
/// observed at the `terminal-exit` source, mirroring the client's
/// `setTerminalExited` classification exactly (#2439). Returned by
/// [`drop_fold_for`]; `None` means fold nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DropFold {
    /// A resilient-reconnect tab's drop → `session.reconnect` (→ Reconnecting).
    Reconnect,
    /// A non-resilient tab's drop → `session.dropped` (→ Disconnected).
    Dropped,
}

/// The server-side fold for a genuine (non-killed) terminal exit, mirroring the
/// client's `setTerminalExited` reason classification (#2439).
///
/// The client computes `reason = exitCode === 0 ? "clean" : "dropped"` for a
/// non-killed exit, then folds `session.reconnect` for a resilient-reconnect
/// tab's lost link, `session.dropped` for any other drop, and **nothing** for a
/// clean exit. This reproduces that: `Some(0)` → `None` (clean folds neither);
/// another code → `Dropped`, never a reconnect — the process exited, as an
/// agent-hosted or direct local shell reports it (#5742, #5784), so reconnecting
/// would restart a shell the user ended; an unknown `None` (a lost link, or a
/// backend without a process) → a drop, resilient-gated. The *killed* case never reaches here — a
/// deliberate close clears the tab binding before the exit fires (see
/// `close_session`), so this is only called for genuine drops.
pub(super) fn drop_fold_for(exit_code: Option<i32>, resilient: bool) -> Option<DropFold> {
    match exit_code {
        Some(0) => None,
        Some(_) => Some(DropFold::Dropped),
        None if resilient => Some(DropFold::Reconnect),
        None => Some(DropFold::Dropped),
    }
}

/// Whether a genuine drop may arm the reconnect loop: on a resilient tab,
/// unless an agent said the session's device is gone for good (#5783). An
/// agent-hosted serial port is reopened by the agent itself (#5396); its
/// `device_gone` means that reopen gave up (or was off), and a desktop
/// re-attach could only find the ended session. A direct serial session's
/// `device_gone` still reconnects: the desktop reopens that port itself.
pub(super) fn drop_may_reconnect(
    resilient: bool,
    agent_hosted: bool,
    end_cause: Option<SessionEndCause>,
) -> bool {
    // A shell that exited without a status it can trust was ended by the user
    // (#5995): reconnecting would start it again.
    resilient
        && end_cause != Some(SessionEndCause::ShellExited)
        && !(agent_hosted && end_cause == Some(SessionEndCause::DeviceGone))
}

/// Status of a session's output logging, returned to the frontend.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct SessionLogStatus {
    /// Absolute path of the active transcript file.
    pub path: String,
    /// Whether each line is prefixed with a timestamp.
    pub timestamps: bool,
    /// Why the latest write to the transcript failed (disk full, file gone),
    /// or `None` while writes succeed (#7304). Output after a failure is
    /// missing from the file, so the tab must be able to say so.
    #[cfg_attr(test, ts(optional = nullable))]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub write_error: Option<String>,
}

/// Manages all active connection sessions.
///
/// Holds a [`ConnectionTypeRegistry`] for creating local connections and
/// an [`AgentConnectionManager`] for creating remote (agent-mediated)
/// connections via [`RemoteProxy`].
#[derive(Clone)]
pub struct SessionManager {
    pub(super) sessions: Arc<Mutex<Sessions<SessionEntry>>>,
    /// Shared registry of connection-type factories.
    ///
    /// Wrapped in a [`StdMutex`] and held behind an [`Arc`] so the plugin host
    /// ([`termihub_core::plugin::PluginHost`]) can register and unregister
    /// plugin-provided connection types into the *same* registry at runtime —
    /// enabling a plugin makes its type immediately creatable here and visible in
    /// [`available_types`](Self::available_types) (#1999). The lock is held only
    /// briefly to look up a factory or snapshot the type list; it is never held
    /// across an `await`.
    registry: Arc<StdMutex<ConnectionTypeRegistry>>,
    pub(super) agent_manager: Arc<dyn AgentRpcClient>,
    /// Abort handles for active session-monitoring push tasks, keyed by session ID.
    monitoring_tasks: Arc<Mutex<HashMap<String, tokio::task::AbortHandle>>>,
    /// Standalone agent-self monitoring providers for session monitors whose
    /// run-location resolved to an agent (#2593), keyed by session ID. These are
    /// not owned by the session's connection, so the monitoring controls consult
    /// this map before the session provider.
    monitoring_overrides: Arc<
        Mutex<
            HashMap<String, Arc<dyn termihub_core::monitoring::MonitoringProvider + Send + Sync>>,
        >,
    >,
    /// Registry for persistent sessions, keyed by connection ID.
    pub(super) persistent_sessions: Arc<Mutex<HashMap<String, PersistentRecord>>>,
    /// The re-creation of a persistent session in progress, keyed by session id
    /// (#6033): a second attach waits for it, then finds the session alive. See
    /// [`super::persistent_controller::Recreating`].
    pub(super) persistent_recreations: super::persistent_controller::Recreations,
    /// Persistent sessions whose last re-creation another desktop refused as
    /// held, until a Reclaim (#6110): a later attach of the live
    /// session reports it held too, so its tab is folded `Evicted` as well.
    pub(super) held_persistent: Arc<StdMutex<HashSet<String>>>,
    /// Cancellation tokens for in-flight (still connecting) local sessions, keyed
    /// by the caller-supplied `connect_id`. Lets a Stop/close while connecting
    /// abort the handshake promptly instead of waiting out the timeout (#952).
    connecting: Arc<StdMutex<HashMap<String, CancellationToken>>>,
    /// Capacity reservations for in-flight creates, keyed by the new session id. A connect runs
    /// without holding the `sessions` lock, so without a reservation N concurrent connects could
    /// all pass the `MAX_SESSIONS` check and overshoot it. Reserved via [`Sessions::try_reserve`]
    /// under the `sessions` lock and released by [`PendingCreateGuard`] (or on registration). Lock
    /// order is always `sessions → pending_creates`; this lock is never held across an `await`.
    pending_creates: Arc<StdMutex<Reservations>>,
    /// Per-session 1 MiB scrollback capture (#1900), keyed by `session_id`.
    ///
    /// Every session's emitted output is mirrored into an [`OutputCapture`] so that a
    /// re-parented view in another window can repaint history via
    /// [`SessionManager::replay_scrollback`]. Plain local shells have no backend
    /// replay buffer of their own (unlike serial/agent sessions), so this is the
    /// general substrate that makes *any* session type re-parentable with
    /// scrollback — the multi-window foundation's "detach a view and re-attach it
    /// later with replay" primitive. The outer lock is held only briefly at
    /// create/replay/cleanup; the hot output path writes through the inner lock.
    pub(super) output_buffers: OutputBuffers,
    /// Per-session output-to-file loggers (#1960), keyed by `session_id`.
    ///
    /// Populated only for sessions with logging active. The output reader writes
    /// each emitted chunk through the matching logger, so a session's transcript
    /// captures exactly what the frontend receives — for every session type.
    pub(super) session_loggers: SessionLoggers,
    /// Backend `session_id` → frontend `tab_id` identity bridge (#2431). See
    /// [`SessionTabIds`]. Populated in [`Self::create_connection`] from the
    /// caller's `connect_id`, cleared on every session-removal path.
    pub(super) session_tab_ids: SessionTabIds,
    /// Per-tab retained connection requests for the resilient-reconnect loop
    /// (#2454, retention Model A). Populated in [`Self::create_connection`] for a
    /// resilient **direct** session, and dropped + zeroized on every
    /// terminal-loop / session-end path (the mandatory secret-lifetime
    /// mitigation). See [`super::retained_request`].
    pub(super) retained_requests: RetainedRequestStore,
    /// Backend `session_id` → the id of the saved connection it was opened for
    /// (#3876). Populated by the `create_connection` command when the caller
    /// names one; entries of ended sessions are pruned lazily. See
    /// [`saved_connections`](self::saved_connections).
    pub(super) saved_connections: Arc<StdMutex<HashMap<String, String>>>,
    /// Where [`Self::on_session_opened`] sends the transfer-resume triggers of
    /// a newly opened session (#4301). Installed at boot; `None` in tests that
    /// do not install one. See [`saved_connections`](self::saved_connections).
    pub(super) session_opened_hook: Arc<StdMutex<Option<SessionOpenedHook>>>,
    /// Graphical sessions' file side channels open for browsing (#4193),
    /// keyed by graphical session id. The file facade resolves an id that is
    /// not a session here, so the File Browser and the Transfers queue reuse
    /// the `session_*` commands on a VNC session's side channel. See
    /// [`SideChannelBrowsers`](crate::session::graphical_browse::SideChannelBrowsers).
    pub(crate) side_channels: crate::session::graphical_browse::SideChannelBrowsers,
    /// Initial commands held because the shell never announced its prompt,
    /// for the tab's Send now (#5509).
    pub(super) held_initial_commands: HeldInitialCommands,
    /// The agent sessions of tabs a user agent Disconnect ended, for the tab's
    /// Reconnect to resume (#5953).
    pub(super) user_ended_agent_sessions: UserEndedAgentSessions,
}

/// Removes a `connect_id` from the [`SessionManager::connecting`] map when the
/// connect attempt finishes (success, failure, or cancellation) — RAII so the
/// entry is cleared even when the connect returns early via `?`.
/// A connect registered by [`SessionManager::connecting_scope`]: its
/// cancellation token, cleared from the in-flight map on drop.
pub(crate) struct ConnectingScope {
    /// Fires when [`SessionManager::cancel_connecting`] is called for the id.
    pub token: Option<CancellationToken>,
    _guard: Option<ConnectingGuard>,
}

struct ConnectingGuard {
    map: Arc<StdMutex<HashMap<String, CancellationToken>>>,
    id: String,
}

impl Drop for ConnectingGuard {
    fn drop(&mut self) {
        if let Ok(mut map) = self.map.lock() {
            map.remove(&self.id);
        }
    }
}

/// Releases an in-flight create's capacity reservation from
/// [`SessionManager::pending_creates`] when the create finishes — RAII so a
/// failed or cancelled connect (an early `?` return) never leaks a slot. On
/// success the reservation is released while the entry is registered, so this
/// drop is then a no-op.
struct PendingCreateGuard {
    reservations: Arc<StdMutex<Reservations>>,
    id: String,
}

impl Drop for PendingCreateGuard {
    fn drop(&mut self) {
        self.reservations
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .release(&self.id);
    }
}

/// Extract the frontend `tab_id` from a `connect_id` of the form
/// `${tabId}:${retryCount}` (#2431).
///
/// The frontend builds `connect_id = ${tabId}:${retryCount}` (`Terminal.tsx`);
/// the retry count is a trailing numeric segment, so the tab id is everything
/// before the last `:`. A `connect_id` with no `:` (an unexpected form) yields
/// `None` rather than guessing. An empty tab id is likewise rejected.
fn tab_id_from_connect_id(connect_id: &str) -> Option<String> {
    connect_id
        .rsplit_once(':')
        .map(|(tab_id, _retry)| tab_id)
        .filter(|tab_id| !tab_id.is_empty())
        .map(str::to_string)
}

/// The frontend `tab_id` to fold a `session.connectFailed` for when an **initial**
/// connect fails, parsed from `connect_id = ${tabId}:${retryCount}` (#2439).
///
/// Returns `Some(tab_id)` only for the initial attempt (`retryCount == 0`) of a
/// session carrying the tab-id form. A **reconnect attempt** (`retryCount > 0`,
/// owned by the client reconnect loop + the backend timer #2203) or a `connect_id`
/// not carrying the tab-id form (e.g. the internal agent-setup session, `None`)
/// yields `None`. The **agent** and **cancellation** exclusions are applied by the
/// caller (the non-agent branch, gated on the connect token), not here.
fn initial_connect_failed_tab_id(connect_id: Option<&str>) -> Option<String> {
    let (tab_id, retry) = connect_id?.rsplit_once(':')?;
    (retry == "0" && !tab_id.is_empty()).then(|| tab_id.to_string())
}

/// Fold a connect the server rejected by authentication (#3089): the
/// initial attempt (`:0`) folds the terminal `authFailed` directly; a later
/// attempt uses the retry fold, which only applies while the region shows that
/// user retry `connecting` (never over a backend redrive). A connect without a
/// tab-form `connect_id` carries no tab and folds nothing.
fn fold_auth_rejection<E: EventEmitter>(emitter: &E, connect_id: Option<&str>, error: &str) {
    if let Some(tab_id) = initial_connect_failed_tab_id(connect_id) {
        emitter.fold_connect_failed(&tab_id, error, true);
    } else if let Some(tab_id) = connect_id.and_then(tab_id_from_connect_id) {
        emitter.fold_retry_auth_failed(&tab_id, error);
    }
}

impl SessionManager {
    /// Test-only convenience constructor that owns its registry exclusively.
    ///
    /// Production wiring shares the registry with the plugin host via
    /// [`with_shared_registry`](Self::with_shared_registry); tests that do not care
    /// about plugins use this, which wraps `registry` in a fresh
    /// [`Arc<StdMutex<_>>`] and delegates.
    #[cfg(test)]
    pub fn new(registry: ConnectionTypeRegistry, agent_manager: Arc<dyn AgentRpcClient>) -> Self {
        Self::with_shared_registry(Arc::new(StdMutex::new(registry)), agent_manager)
    }

    /// Create a session manager over a registry shared with the plugin host.
    ///
    /// Passing the same `Arc<StdMutex<ConnectionTypeRegistry>>` here and into
    /// [`PluginHost::new`](termihub_core::plugin::PluginHost::new) is what lets an
    /// enabled plugin's connection type be created and listed by this manager
    /// (#1999).
    pub fn with_shared_registry(
        registry: Arc<StdMutex<ConnectionTypeRegistry>>,
        agent_manager: Arc<dyn AgentRpcClient>,
    ) -> Self {
        Self {
            sessions: Arc::new(Mutex::new(Sessions::new())),
            registry,
            agent_manager,
            monitoring_tasks: Arc::new(Mutex::new(HashMap::new())),
            monitoring_overrides: Arc::new(Mutex::new(HashMap::new())),
            persistent_sessions: Arc::new(Mutex::new(HashMap::new())),
            persistent_recreations: Default::default(),
            held_persistent: Default::default(),
            connecting: Arc::new(StdMutex::new(HashMap::new())),
            pending_creates: Arc::new(StdMutex::new(Reservations::new())),
            output_buffers: Arc::new(StdMutex::new(HashMap::new())),
            session_loggers: Arc::new(StdMutex::new(HashMap::new())),
            session_tab_ids: Arc::new(StdMutex::new(HashMap::new())),
            retained_requests: RetainedRequestStore::new(),
            saved_connections: Arc::new(StdMutex::new(HashMap::new())),
            session_opened_hook: Arc::new(StdMutex::new(None)),
            side_channels: Default::default(),
            held_initial_commands: HeldInitialCommands::default(),
            user_ended_agent_sessions: UserEndedAgentSessions::default(),
        }
    }

    // ── Per-session output logging (#1960) ─────────────────────────────

    /// Start writing the session's output to a file.
    ///
    /// `path` chooses the destination; a path the caller chose is appended to.
    /// When `None`, a new `<name>-<timestamp>.log` under the platform log
    /// directory's `sessions` subfolder is used. `name` is what the user calls
    /// the terminal, the tab's title; without one the session's built title is
    /// used (#10232). A default transcript is always a file of its own: when
    /// the name is taken, `-2`, `-3`, … is added. `timestamps` prefixes each
    /// line with a wall-clock stamp. Returns the resolved transcript path.
    ///
    /// Before a transcript is opened in the default folder, that folder is
    /// swept with `retention` (#7761); transcripts other sessions are still
    /// writing are kept. A path the user chose is never swept.
    ///
    /// Idempotent: if the session is already logging, the existing transcript
    /// path is returned unchanged.
    pub async fn start_session_logging(
        &self,
        session_id: &str,
        path: Option<PathBuf>,
        name: Option<&str>,
        timestamps: bool,
        retention: &RetentionPolicy,
    ) -> Result<PathBuf, TerminalError> {
        self.start_session_logging_in(
            session_id,
            path,
            name,
            timestamps,
            retention,
            default_session_log_dir(),
        )
        .await
    }

    /// [`start_session_logging`](Self::start_session_logging) with the default
    /// transcript folder given, so tests can point it at a temp dir.
    pub(crate) async fn start_session_logging_in(
        &self,
        session_id: &str,
        path: Option<PathBuf>,
        name: Option<&str>,
        timestamps: bool,
        retention: &RetentionPolicy,
        default_dir: Option<PathBuf>,
    ) -> Result<PathBuf, TerminalError> {
        // Validate the session exists and grab its title for default naming.
        let title = {
            let sessions = self.sessions.lock().await;
            sessions
                .get(session_id)
                .map(|e| e.info.title.clone())
                .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?
        };

        // Already logging → return the current path without reopening.
        {
            let map = self
                .session_loggers
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some(existing) = map.get(session_id) {
                let path = existing
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .path()
                    .to_path_buf();
                return Ok(path);
            }
        }

        let config = match path {
            Some(p) => SessionLogConfig::new(p, timestamps),
            None => {
                let dir = default_dir.ok_or_else(|| {
                    TerminalError::SpawnFailed(
                        "could not resolve the default session-log directory".to_string(),
                    )
                })?;
                let path = default_session_log_path_in(&dir, transcript_title(name, &title));
                prune_session_log_dir(&dir, retention, &self.active_session_log_paths());
                SessionLogConfig::new_file(path, timestamps)
            }
        };

        let logger = SessionLogger::open(config, desktop_clock())
            .map_err(|e| TerminalError::WriteFailed(format!("open session log: {e}")))?;
        let resolved = logger.path().to_path_buf();
        self.session_loggers
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(session_id.to_string(), Arc::new(StdMutex::new(logger)));

        info!(session_id, path = %resolved.display(), timestamps, "Started session logging");
        Ok(resolved)
    }

    /// The transcripts every logging session is writing right now.
    fn active_session_log_paths(&self) -> Vec<PathBuf> {
        self.session_loggers
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .values()
            .map(|logger| {
                logger
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .path()
                    .to_path_buf()
            })
            .collect()
    }

    /// Stop logging the session's output, flushing the transcript.
    ///
    /// Returns the transcript path if logging was active, else `None`.
    pub fn stop_session_logging(&self, session_id: &str) -> Option<PathBuf> {
        let logger = self
            .session_loggers
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(session_id)?;
        let mut logger = logger
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let path = logger.path().to_path_buf();
        let _ = logger.flush();
        info!(session_id, path = %path.display(), "Stopped session logging");
        Some(path)
    }

    /// Current logging status for a session, or `None` when not logging.
    pub fn session_logging_status(&self, session_id: &str) -> Option<SessionLogStatus> {
        let map = self
            .session_loggers
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let logger = map.get(session_id)?;
        let logger = logger
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        Some(SessionLogStatus {
            path: logger.path().to_string_lossy().into_owned(),
            timestamps: logger.timestamps_enabled(),
            write_error: logger.last_error().map(str::to_string),
        })
    }

    /// Write emitted output to the session's logger, if one is active (#1960).
    ///
    /// Looks the logger up per call so start/stop can happen mid-session. A
    /// write error is logged and swallowed — a failing transcript must never
    /// tear down the live session's output stream.
    pub(super) fn log_output(session_loggers: &SessionLoggers, session_id: &str, data: &[u8]) {
        let logger = {
            let map = session_loggers
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            map.get(session_id).cloned()
        };
        if let Some(logger) = logger {
            let mut logger = logger
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Err(e) = logger.write(data) {
                warn!(session_id, error = %e, "Session log write failed");
            }
        }
    }

    /// Start the scrollback capture of a new output stream of `session_id`
    /// (#1900), replacing that of a stream before it.
    ///
    /// Returns a handle the output reader writes through and
    /// [`Self::replay_scrollback`] reads from.
    pub(super) fn start_output_buffer(&self, session_id: &str) -> Arc<StdMutex<OutputCapture>> {
        let mut map = self
            .output_buffers
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let capture = Arc::new(StdMutex::new(OutputCapture::default()));
        map.insert(session_id.to_string(), capture.clone());
        capture
    }

    /// Replay a session's captured scrollback (#1900).
    ///
    /// Returns the ring-buffered bytes, and where they end in the session's
    /// output stream, so a freshly-created xterm in a destination window can
    /// repaint history after a re-parent. Empty when the session is unknown or
    /// nothing has been captured yet. The backend session is never touched —
    /// this is a pure read of the capture buffer.
    pub async fn replay_scrollback(&self, session_id: &str) -> ScrollbackReplay {
        self.read_capture(session_id, |capture, _| capture.snapshot())
            .await
            .unwrap_or_default()
    }

    /// Read `session_id`'s capture, brought up to the last replay its source
    /// sent (#5990), and that replay. `None` when it has no capture.
    pub(super) async fn read_capture<T>(
        &self,
        session_id: &str,
        read: impl FnOnce(&OutputCapture, Option<OutputReplay>) -> T,
    ) -> Option<T> {
        // The capture first: it is registered under the `sessions` lock that its
        // stream's connection is registered in, so the connection read after it is
        // never an older one, whose positions would mean nothing in this capture.
        let capture = self.output_capture(session_id)?;
        let connection = self
            .sessions
            .lock()
            .await
            .get(session_id)
            .map(|entry| entry.connection.clone());
        let mut capture = capture
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let replay = connection.and_then(|c| c.output_replay());
        if let Some(replay) = replay {
            capture.history_starts_at(replay.start);
        }
        Some(read(&capture, replay))
    }

    /// The capture of `session_id`, if it has one.
    fn output_capture(&self, session_id: &str) -> Option<Arc<StdMutex<OutputCapture>>> {
        self.output_buffers
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(session_id)
            .cloned()
    }

    /// Cancel an in-flight (still connecting) local session by its `connect_id`.
    ///
    /// Fires the registered cancellation token so a connecting SSH session aborts
    /// its handshake promptly. Returns `true` if a matching connect was in flight.
    ///
    /// Also marks agent creates owned by `connect_id` cancelled, so an OTP round
    /// an agent relays for it from now on is answered `null` (#3437). Its
    /// already-open prompts are cancelled by the command through the desktop
    /// prompter. An agent that serves `request.cancel` is sent one for each
    /// such create (#7397) and tears the half-made connection down.
    pub fn cancel_connecting(&self, connect_id: &str) -> bool {
        self.agent_manager.cancel_owned_creates(connect_id);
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

    /// Register `connect_id` as a connect in flight, so [`Self::cancel_connecting`]
    /// can abort it; the entry goes away when the returned scope is dropped.
    /// `None` gives a scope with no token. Used by one-off connects outside a
    /// session, such as "Install on server…" (#7076).
    pub(crate) fn connecting_scope(&self, connect_id: Option<&str>) -> ConnectingScope {
        let Some(cid) = connect_id else {
            return ConnectingScope {
                token: None,
                _guard: None,
            };
        };
        let token = CancellationToken::new();
        if let Ok(mut map) = self.connecting.lock() {
            map.insert(cid.to_string(), token.clone());
        }
        ConnectingScope {
            token: Some(token),
            _guard: Some(ConnectingGuard {
                map: self.connecting.clone(),
                id: cid.to_string(),
            }),
        }
    }

    /// Validate a connection configuration **without persisting it or leaving a
    /// live session**.
    ///
    /// Establishes the connection with the same cancellable connect path as
    /// [`create_connection`](Self::create_connection) — a local backend from the
    /// registry, or an agent-mediated [`RemoteProxy`] when `agent_id` is `Some` —
    /// then **immediately disconnects** on success. Nothing is inserted into the
    /// `sessions` map, no output is subscribed, no config is written, and no
    /// title/log/reconnect state is created: it is a pure validate-and-teardown
    /// probe.
    ///
    /// A hung probe is abortable: when a `connect_id` is supplied it registers a
    /// [`CancellationToken`] in the same `connecting` map a real connect uses, so
    /// [`cancel_connecting`](Self::cancel_connecting) fires it and the underlying
    /// [`connect_cancellable`](termihub_core::connection::ConnectionType::connect_cancellable)
    /// aborts the in-flight handshake promptly instead of waiting out the timeout
    /// (#952) — no un-cancellable hang on the connect path.
    ///
    /// For a graphical backend that negotiates after `connect()` returns (the
    /// RDP sidecar), the verdict is its first definitive outcome — established,
    /// or its typed failure — bounded by the graphical connect timeout, with a
    /// certificate prompt answered from `rdp_trust` (#4320). An untrusted
    /// certificate is put to `cert_reviewer` when one is supplied (the
    /// interactive Test in the connection editor, #4510), and otherwise
    /// reported, never prompted for.
    ///
    /// Returns what the Test learned (the negotiated security of a remote
    /// desktop, #9119) when the connection was established (and then torn down),
    /// or a typed [`SessionError`] classifying the failure — [`AuthFailed`] when
    /// credentials were rejected, [`ConnectionFailed`] when the host was
    /// unreachable / a transport failed / the connect timed out, or another
    /// variant — so the caller can present a classified reason. Mapping to the
    /// IPC [`TerminalError`] envelope (and its machine code) is done by the
    /// command layer via [`TerminalError::from_session_spawn`].
    ///
    /// [`AuthFailed`]: termihub_core::errors::SessionError::AuthFailed
    /// [`ConnectionFailed`]: termihub_core::errors::SessionError::ConnectionFailed
    #[tracing::instrument(
        skip_all,
        fields(type_id = %type_id, agent_id = agent_id.unwrap_or("direct"))
    )]
    pub async fn test_connection(
        &self,
        type_id: &str,
        settings: serde_json::Value,
        agent_id: Option<&str>,
        connect_id: Option<&str>,
        rdp_trust: Option<&crate::session::rdp_trust_store::RdpTrustStore>,
        cert_reviewer: Option<&dyn crate::session::graphical_probe::CertReviewer>,
    ) -> Result<
        crate::session::graphical_probe::TestConnectionOutcome,
        termihub_core::errors::SessionError,
    > {
        // A graphical backend that negotiates after `connect()` (RDP) is judged
        // by its first definitive outcome, bounded by the graphical connect
        // timeout (#4320); read what that needs before `settings` moves.
        let probe_host = settings
            .get("host")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .to_string();
        // With the host, the port keys the RDP trust store (#10137).
        let probe_port = crate::session::rdp_trust_store::settings_port(&settings);
        let probe_timeout = crate::session::graphical_manager::graphical_connect_timeout(&settings);

        // Register a cancellation token so a hung test connect is abortable via
        // `cancel_connecting` (#952) — reuses the same `connecting` map a real
        // connect uses. The RAII guard clears the entry on every exit path,
        // including an early `?` return.
        let (cancel_token, _connecting_guard) = match connect_id {
            Some(cid) => {
                let token = CancellationToken::new();
                if let Ok(mut map) = self.connecting.lock() {
                    map.insert(cid.to_string(), token.clone());
                }
                (
                    Some(token),
                    Some(ConnectingGuard {
                        map: self.connecting.clone(),
                        id: cid.to_string(),
                    }),
                )
            }
            None => (None, None),
        };

        // Establish the connection exactly as a real connect would, but never
        // record it: no `sessions` insert, no output subscription, no logging.
        let mut connection: Box<dyn ConnectionType> = if let Some(aid) = agent_id {
            let mut proxy = RemoteProxy::new(aid.to_string(), self.agent_manager.clone());
            let remote_settings = serde_json::json!({
                "type": type_id,
                "config": settings,
            });
            with_prompt_owner(
                connect_id,
                proxy.connect_cancellable(remote_settings, cancel_token.clone()),
            )
            .await?;
            Box::new(proxy)
        } else {
            let mut conn = {
                let registry = self.registry.lock().unwrap_or_else(|e| e.into_inner());
                registry
                    .create(type_id)
                    .map_err(|e| termihub_core::errors::SessionError::SpawnFailed(e.to_string()))?
            };
            with_prompt_owner(
                connect_id,
                conn.connect_cancellable(settings, cancel_token.clone()),
            )
            .await?;
            conn
        };

        // RDP's TCP / TLS / certificate / CredSSP run inside its helper after
        // `connect()` returned, so "connected" only means "helper started":
        // await the real outcome (#4320). Backends that establish
        // inside `connect()` (VNC, terminals) resolve at once.
        // The negotiated security is read once established (#9119): an RDP
        // server in Auto mode may have skipped CredSSP.
        let verdict = match connection.graphical() {
            Some(backend) => crate::session::graphical_probe::await_verdict(
                backend,
                &probe_host,
                probe_port,
                rdp_trust,
                cert_reviewer,
                probe_timeout,
                cancel_token.as_ref(),
            )
            .await
            .map(
                |()| crate::session::graphical_probe::TestConnectionOutcome {
                    security: backend.negotiated_security(),
                },
            ),
            None => Ok(Default::default()),
        };

        // Validate-and-teardown: the probe must never leave a live session. The
        // test's verdict is the connect (and establish) result, so a best-effort
        // teardown error is logged but does not change it (the probe connection
        // is dropped immediately after regardless).
        if let Err(e) = connection.disconnect().await {
            warn!(error = %e, "test_connection: error tearing down the probe connection");
        }
        verdict
    }

    /// Create a new connection session.
    ///
    /// If `agent_id` is `Some`, creates a [`RemoteProxy`] that forwards
    /// to the specified agent. Otherwise, creates a local connection from
    /// the registry.
    ///
    /// `spawned` marks the session as opened via the CLI/context-menu spawn path
    /// (#1446, #1466) so the Open Connections panel groups it under "Spawned
    /// Containers" from this backend marker rather than the frontend tab flag.
    ///
    /// A resilient direct session records its retained connection request so the
    /// backend reconnect timer can re-establish the transport itself on a drop
    /// (the redrive, #2454); the redrive gates on that request's `resilient` flag.
    ///
    /// Returns the session ID on success.
    // The parameters mirror the `create_connection` IPC surface (type + settings +
    // routing flags + the connect-time signals: spawn origin #1466, resilient
    // reconnect #2439); grouping them into a struct would only obscure the call.
    #[allow(clippy::too_many_arguments)]
    #[tracing::instrument(
        skip_all,
        fields(
            type_id = %type_id,
            agent_id = agent_id.unwrap_or("direct"),
            session_id = tracing::field::Empty,
        )
    )]
    pub async fn create_connection<E: EventEmitter>(
        &self,
        type_id: &str,
        settings: serde_json::Value,
        agent_id: Option<&str>,
        connect_id: Option<&str>,
        spawned: bool,
        resilient_reconnect: bool,
        emitter: E,
    ) -> Result<String, TerminalError> {
        let session_id = uuid::Uuid::new_v4().to_string();

        // Enforce the session limit across live sessions **and** in-flight
        // creates: reserve a slot now, before the (possibly slow)
        // connect runs without the `sessions` lock. The guard releases the
        // reservation if this create fails or is cancelled.
        {
            let sessions = self.sessions.lock().await;
            let mut pending = self
                .pending_creates
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if sessions
                .try_reserve(&mut pending, session_id.clone(), MAX_SESSIONS)
                .is_err()
            {
                return Err(TerminalError::SpawnFailed(format!(
                    "Maximum number of sessions ({MAX_SESSIONS}) reached"
                )));
            }
        }
        let _pending_create_guard = PendingCreateGuard {
            reservations: self.pending_creates.clone(),
            id: session_id.clone(),
        };

        // Register a cancellation token so a Stop/close while connecting can abort
        // the in-flight handshake (#952). Both local (core-backend) and remote
        // proxy (#1122) connects honour it. The guard clears the entry when this
        // connect finishes, even on an early `?` return.
        let (cancel_token, _connecting_guard) = match connect_id {
            Some(cid) => {
                let token = CancellationToken::new();
                if let Ok(mut map) = self.connecting.lock() {
                    map.insert(cid.to_string(), token.clone());
                }
                (
                    Some(token),
                    Some(ConnectingGuard {
                        map: self.connecting.clone(),
                        id: cid.to_string(),
                    }),
                )
            }
            None => (None, None),
        };

        // Attach the freshly-minted id to the connect span so every nested event
        // (proxy handshake, local connect, initial command) groups under it.
        tracing::Span::current().record("session_id", session_id.as_str());

        // Whether this connect re-attached the tab's own agent session after a
        // user Disconnect instead of starting a new one (#5953).
        let mut resumed = false;
        // Where a resumed session's output stood when it was resumed (#7043).
        let mut resumed_at = None;
        let (connection, remote_session_id): (Box<dyn ConnectionType>, Option<String>) =
            if let Some(aid) = agent_id {
                // Wrap settings with the type information for the remote side.
                // The desktop session id rides along so the agent logs this
                // session under the same id (#3085).
                let remote_settings = serde_json::json!({
                    "type": type_id,
                    "config": settings,
                    (CORRELATION_ID_KEY): session_id,
                });
                // The Reconnect of a tab a user agent Disconnect ended resumes
                // the session it showed while the agent still runs it (#5953).
                let resume = match connect_id.and_then(tab_id_from_connect_id) {
                    Some(tab_id) => {
                        self.resume_user_ended_agent_session(&tab_id, aid, &remote_settings)
                            .await
                    }
                    None => None,
                };
                if let Some(resume) = resume {
                    resumed = true;
                    resumed_at = resume.resumed_at;
                    (Box::new(resume.proxy), Some(resume.remote_session_id))
                } else {
                    // Remote: create proxy to agent.
                    let mut proxy = RemoteProxy::new(aid.to_string(), self.agent_manager.clone());
                    // Scoped to the connect id so an OTP prompt it raises is owned
                    // by this tab and cancelled when the tab closes (#3437).
                    if let Err(e) = with_prompt_owner(
                        connect_id,
                        proxy.connect_cancellable(remote_settings, cancel_token.clone()),
                    )
                    .await
                    {
                        // An agent connect otherwise auto-retries client-side without a
                        // source fold, but a rejected credential (typed across the proxy
                        // since #3089) is terminal: fold `authFailed` so the tab stops
                        // and offers credential re-entry, exactly like a direct tab.
                        if e.is_auth_failed() {
                            fold_auth_rejection(&emitter, connect_id, &e.to_string());
                            return Err(TerminalError::from_session_spawn(e));
                        }
                        return Err(TerminalError::SpawnFailed(e.to_string()));
                    }
                    let remote_sid = proxy.remote_session_id();
                    (Box::new(proxy), remote_sid)
                }
            } else {
                // Local: instantiate from registry. Lock only long enough to run
                // the factory (no `await` under the lock); this resolves built-in
                // *and* plugin-registered types (#1999).
                let mut conn = {
                    let registry = self.registry.lock().unwrap_or_else(|e| e.into_inner());
                    registry
                        .create(type_id)
                        .map_err(|e| TerminalError::SpawnFailed(e.to_string()))?
                };
                // Stage updates stream to the tab's connect overlay (#5068).
                let progress_emitter = emitter.clone();
                if let Err(e) = super::connect_progress::with_connect_progress(
                    connect_id,
                    move |event| progress_emitter.emit_connect_progress(event),
                    with_prompt_owner(
                        connect_id,
                        conn.connect_cancellable(settings.clone(), cancel_token.clone()),
                    ),
                )
                .await
                {
                    // Server-authority fold (#2439, part of #2205): a **genuine**
                    // (non-cancelled) **initial** direct-connect failure is a terminal
                    // `session.connectFailed`, folded at the source keyed by the tab id —
                    // the symmetric third arm of the command's connect/connected fold.
                    // Left to the client (as before, so no divergence): a **cancellation**
                    // (a Stop, not a failure — the token fired); a **reconnect attempt**
                    // (retry>0, owned by the client loop + backend timer #2203, whose
                    // give-up is not yet source-foldable); and **agent** connects (this is
                    // the non-agent branch — an agent connect silently auto-retries
                    // client-side without an intent).
                    // A dismissed keyboard-interactive prompt (#3371) is a user
                    // cancel too, not a connect failure.
                    let cancelled = cancel_token
                        .as_ref()
                        .is_some_and(CancellationToken::is_cancelled)
                        || matches!(e, termihub_core::errors::SessionError::AuthCancelled);
                    if !cancelled {
                        // Classify the auth rejection from the typed core error
                        // BEFORE it is stringified: a genuine
                        // `AuthFailed` folds the non-retryable terminal state, not
                        // a transient `Failed` — on a user retry too (#3089).
                        // Non-auth failures are unchanged (initial attempt only).
                        if e.is_auth_failed() {
                            fold_auth_rejection(&emitter, connect_id, &e.to_string());
                        } else if let Some(tab_id) = initial_connect_failed_tab_id(connect_id) {
                            emitter.fold_connect_failed(&tab_id, &e.to_string(), false);
                        }
                    }
                    // Preserve a genuine auth rejection as the typed `AuthFailed`
                    // (carrying the locale-independent code) so the frontend's
                    // destructive stale-credential discard gates on it
                    // structurally rather than on English message text.
                    // Non-auth failures keep `SpawnFailed`, unchanged.
                    return Err(TerminalError::from_session_spawn(e));
                }
                (conn, None)
            };

        // Build a human-readable title.
        let title = Self::build_title(type_id, &settings, agent_id);

        // Subscribe to output, and to the backend's files-only verdict (#4078).
        let output_rx = connection.subscribe_output();
        let files_only_watch = connection.files_only_watch();
        // A failed auto-login (#8752), reported to the tab.
        let auto_login_watch = connection.auto_login_watch();
        // The hook-free prompt check for the initial command (#5029).
        let prompt_probe = connection.prompt_probe();
        let probe_uncapped = connection.prompt_probe_uncapped();
        // A typed setup waiting for the line editor, for its mark (#5512) or
        // for its canonical-mode cue (#5525, #5564): the initial command waits
        // for the mark it brings.
        let gated_setup = connection.gated_setup().filter(|s| s.is_pending());

        let info = SessionInfo {
            id: session_id.clone(),
            title,
            connection_type: type_id.to_string(),
            alive: true,
            agent_id: agent_id.map(|s| s.to_string()),
            spawned,
            // Known once connected; the connect above has run (#5586).
            x11_forwarding: connection.x11_forwarding(),
            x11_forwarding_reason: connection.x11_forwarding_reason(),
        };

        // Capture the agent's live session id before `remote_session_id` moves
        // into the `SessionEntry` below, so the resilient-reconnect retention can
        // record it for the redrive to re-attach to (#2512). `None` for a direct
        // (non-agent) session.
        let retained_agent_session_id = remote_session_id.clone();

        // Deterministic-teardown handle for the output-reader task spawned below.
        // Stored on the entry so `close_session` can cancel it; a
        // clone is moved into the reader.
        let reader_cancel = CancellationToken::new();

        // Frontend flow control: a direct session's producer blocks
        // on the full output channel, so pausing the reader backpressures the
        // PTY. An agent-proxied session is wired only when its agent pauses too
        // (#4416); see `output_flow_for`.
        let io = SessionIo::default();
        let output_flow = self.output_flow_for(agent_id, &io);

        // Store session, promoting its capacity reservation to a live entry
        // under the same `sessions` lock so the occupied-slot count never dips.
        let capture = {
            let mut sessions = self.sessions.lock().await;
            let capture = self.start_output_buffer(&session_id);
            sessions.insert(
                session_id.clone(),
                SessionEntry {
                    connection: Arc::from(connection),
                    info: info.clone(),
                    remote_session_id,
                    line_ending: LineEnding::default(),
                    reader_cancel: reader_cancel.clone(),
                    io,
                    capture: capture.clone(),
                },
            );
            self.pending_creates
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .release(&session_id);
            capture
        };

        if resumed {
            self.mark_resumed_session(&session_id, resumed_at);
        }

        // Record the backend `session_id` → frontend `tab_id` identity bridge
        // (#2431) so server-side lifecycle sources can address this session's
        // tab-id-keyed `session-lifecycle` region entry. The tab id is the
        // `connect_id` up to its trailing `:${retryCount}` (see `Terminal.tsx`);
        // a session created without a `connect_id` (e.g. the internal agent-setup
        // session) carries no tab and is simply not mapped. The `resilient_reconnect`
        // flag (the client's `isResilientReconnectTab` at connect time) is recorded
        // alongside so a genuine drop can be folded server-side as `reconnect` vs
        // `dropped` at the `terminal-exit` source (#2439).
        if let Some(tab_id) = connect_id.and_then(tab_id_from_connect_id) {
            self.session_tab_ids
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .insert(
                    session_id.clone(),
                    TabBinding {
                        tab_id: tab_id.clone(),
                        resilient: resilient_reconnect,
                        agent_id: agent_id.map(str::to_string),
                    },
                );

            // Retain the connection request for the resilient-reconnect loop
            // (#2454, retention Model A) so the backend redrive re-establishes the
            // transport itself. Covers **resilient DIRECT** (non-agent, #2454) and
            // **resilient AGENT** (#2473) sessions alike: the redrive
            // cold-re-establishes the agent transport from the retained `agent_id`
            // + per-agent config (#2472) before re-creating the session. A
            // non-resilient tab never reconnects, so it retains no secret; only a
            // tab that opted into resilient reconnect (the frontend's
            // `isResilientReconnectTab`) does. Refreshed on every (re)connect of
            // the tab; dropped + zeroized on any terminal-loop / session-end path
            // (see the module docs and the `clear_retained_request` call sites). A
            // no-op for the internal agent-setup session, which carries no
            // `connect_id` / tab id.
            if resilient_reconnect {
                self.retained_requests.retain(
                    &tab_id,
                    RetainedConnectionRequest {
                        type_id: type_id.to_string(),
                        settings: settings.clone(),
                        agent_id: agent_id.map(|s| s.to_string()),
                        // The live agent session id to re-attach to on reconnect
                        // (#2512), captured from the proxy's `remote_session_id()`
                        // after the initial agent connect. `None` for a direct tab
                        // (no agent session). The redrive attaches to *this* live
                        // session (running process continues) rather than minting a
                        // new one, and emits session-lost when the agent no longer
                        // lists it.
                        agent_session_id: retained_agent_session_id.clone(),
                        // Stamped by `on_session_opened` once the caller knows
                        // the session id (#4301).
                        saved_connection_id: None,
                        resilient: true,
                        // The device a direct serial tab opened (#5390), so its
                        // reconnect never opens another adapter on the same name.
                        serial_identity: super::serial_reconnect::opened_serial_identity(
                            type_id,
                            agent_id,
                            &settings,
                            &termihub_core::session::serial_reconnect::SystemSerialPortProbe,
                        ),
                    },
                );
                // A resilient AGENT tab also opts its agent's SSH transport
                // config into the reap-surviving reattach store (#3661), so the
                // redrive's `reconnect_retained_agent` can cold-re-establish a
                // reaped transport instead of always folding `NoRetainedConfig`.
                // Gated on `resilient_reconnect` like the request itself, and
                // refcount-scrubbed with it: the last resilient tab on the agent
                // releasing its request scrubs the config
                // (`clear_retained_request_with_agent_scrub`).
                if let Some(agent_id) = agent_id {
                    if !self.agent_manager.retain_agent_config(agent_id) {
                        warn!(
                            agent_id,
                            "resilient agent tab connected but the agent has no live \
                             connection to retain a reattach config from"
                        );
                    }
                }
            }
        }

        // A connection's initial command waits for the shell's prompt mark
        // (#4345). The output itself is never held back.
        // A resumed session already ran it, and its shell may be busy (#5953).
        let initial_command = settings
            .get("initialCommand")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty() && !resumed)
            .map(str::to_string);
        let prompt_ready = initial_command
            .as_ref()
            .map(|_| Arc::new(tokio::sync::Notify::new()));

        // Forward a files-only verdict (#4078) to the tab's lifecycle entry.
        if let (Some(watch), Some(tab_id)) = (
            files_only_watch,
            connect_id.and_then(tab_id_from_connect_id),
        ) {
            // Not app-owned (#3105): session-scoped, stopped by `reader_cancel`.
            tokio::spawn(Self::run_files_only_watch(
                watch,
                session_id.clone(),
                tab_id,
                emitter.clone(),
                reader_cancel.clone(),
            ));
        }

        // Report a rejected or timed-out auto-login (#8752).
        if let Some(watch) = auto_login_watch {
            // Not app-owned (#3105): session-scoped, stopped by `reader_cancel`.
            tokio::spawn(Self::run_auto_login_watch(
                watch,
                session_id.clone(),
                emitter.clone(),
                reader_cancel.clone(),
            ));
        }

        // Spawn output streaming task.
        let held_emitter = emitter.clone();
        let injection_cancel = reader_cancel.clone();
        self.spawn_output_reader(
            session_id.clone(),
            output_rx,
            emitter,
            prompt_ready.clone(),
            capture,
            reader_cancel,
            output_flow,
        );

        // Send the initial command once the shell waits at its prompt: the
        // OSC 133 prompt-start mark, else the backend's hook-free probe, else
        // a timeout (#4345, #5029). Behind a pending typed setup only the mark
        // it brings, or the user's Send now, sends it (#5512, #5525).
        if let (Some(cmd), Some(ready)) = (initial_command, prompt_ready) {
            let sessions = self.sessions.clone();
            let sid = session_id.clone();
            let held = self.held_initial_commands.clone();
            // Not app-owned (#3105): one-shot initial-command injection, stopped
            // with the session's reader.
            tokio::spawn(async move {
                let cue = tokio::select! {
                    _ = injection_cancel.cancelled() => None,
                    cue = async {
                        if let Some(setup) = &gated_setup {
                            held.wait_for_setup_or_send_now(&sid, &held_emitter, Some(&ready), setup)
                                .await
                        } else if probe_uncapped {
                            // Held past the former cap: the tab offers Send now (#5509).
                            held.wait_or_send_now(&sid, &held_emitter, &ready, prompt_probe.as_ref())
                                .await
                        } else {
                            InitialCommandCue::Prompt(
                                wait_for_prompt(Some(&ready), prompt_probe.as_ref()).await,
                            )
                        }
                    } => Some(cue),
                };
                held.settle(&sid, &held_emitter, cue);
                let Some(cue) = cue else { return };
                if let (InitialCommandCue::SendNow, Some(setup)) = (cue, &gated_setup) {
                    tokio::select! {
                        _ = injection_cancel.cancelled() => return,
                        () = HeldInitialCommands::send_now_with_setup(setup, Some(&ready)) => {}
                    }
                }
                info!(session_id = %sid, ?cue, "Sending the initial command");
                Self::inject_initial_command(&sessions, &sid, &cmd).await;
            });
        } else if let Some(setup) = gated_setup {
            // No initial command: the setup alone is held (#5512), on the
            // canonical-mode cue past its cap (#5564).
            let sid = session_id.clone();
            let held = self.held_initial_commands.clone();
            // Not app-owned (#3105): stopped with the session's reader.
            tokio::spawn(async move {
                let cue = tokio::select! {
                    _ = injection_cancel.cancelled() => None,
                    cue = held.wait_for_setup_or_send_now(&sid, &held_emitter, None, &setup) => Some(cue),
                };
                held.settle(&sid, &held_emitter, cue);
                if cue == Some(InitialCommandCue::SendNow) {
                    HeldInitialCommands::send_now_with_setup(&setup, None).await;
                }
            });
        }

        info!(session_id = %session_id, type_id, "Created session");
        Ok(session_id)
    }

    /// Send user input to a session, normalizing line endings to the session's
    /// configured [`LineEnding`] (Enter / paste translation, PuTTY-style).
    ///
    /// This is the single choke point for all interactive terminal input, so
    /// every caller — keystrokes, paste, the file-browser "cd" button, etc. —
    /// gets consistent line-ending handling. Internal command injection that
    /// must stay byte-exact (e.g. agent setup targeting a Unix shell) should
    /// use [`Self::send_input_raw`] instead.
    pub async fn send_input(&self, session_id: &str, data: &[u8]) -> Result<(), TerminalError> {
        Self::send_input_normalized(&self.sessions, session_id, data).await
    }

    /// Write input to a session verbatim, without line-ending normalization.
    ///
    /// Used for internal command injection (agent setup, etc.) that targets a
    /// known environment and must not be rewritten.
    pub async fn send_input_raw(&self, session_id: &str, data: &[u8]) -> Result<(), TerminalError> {
        Self::write_session(&self.sessions, session_id, data).await
    }

    /// Resolve the session's [`LineEnding`] and write `data` normalized to it.
    ///
    /// Shared by [`Self::send_input`] and the settings-driven initial-command
    /// injection so both honor the session's configured line ending. Operates on
    /// the shared sessions map (not `&self`) so detached tasks can call it.
    async fn send_input_normalized<M: SessionMap>(
        sessions: &Mutex<M>,
        session_id: &str,
        data: &[u8],
    ) -> Result<(), TerminalError> {
        let ending = {
            let sessions = sessions.lock().await;
            sessions
                .get(session_id)
                .map(|e| e.line_ending)
                .unwrap_or_default()
        };
        let normalized = normalize_line_endings(data, ending);
        Self::write_session(sessions, session_id, &normalized).await
    }

    /// Write `data` to a session verbatim. Backing implementation shared by
    /// [`Self::send_input_raw`] and [`Self::send_input_normalized`].
    async fn write_session<M: SessionMap>(
        sessions: &Mutex<M>,
        session_id: &str,
        data: &[u8],
    ) -> Result<(), TerminalError> {
        // Only look the session up under the map lock (#4300): take an I/O
        // handle and this write's ticket in the session's input order, then
        // release the lock before the potentially-blocking backend write, so a
        // stalled session cannot freeze input, resize or close in other tabs.
        let (handle, lane, ticket) = {
            let sessions = sessions.lock().await;
            let entry = sessions
                .get(session_id)
                .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?;
            // Fast-path: skip the blocking write entirely for sessions already
            // known to be dead (alive flag cleared by a previous write failure
            // or by the reader thread). This prevents a cascade of IPC calls
            // from rapid keystrokes all blocking for SO_SNDTIMEO before giving up.
            if !entry.connection.is_connected() {
                return Err(TerminalError::WriteFailed(
                    "session disconnected".to_string(),
                ));
            }
            let handle = entry
                .io
                .handle(&entry.connection)
                .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?;
            let (lane, ticket) = entry.io.ticket();
            (handle, lane, ticket)
        };
        let data = data.to_vec();
        // Detached so the ticket is always served even if this caller is
        // dropped mid-wait; a skipped ticket would wedge the session's input.
        tokio::spawn(async move {
            let _turn = lane.wait_turn(ticket).await;
            // Re-check at our turn: an earlier queued write may have found the
            // session dead, and every further write would block in turn.
            if !handle.connection.is_connected() {
                return Err(TerminalError::WriteFailed(
                    "session disconnected".to_string(),
                ));
            }
            write_waiting_for_room(handle, data).await
        })
        .await
        .map_err(|e| TerminalError::WriteFailed(e.to_string()))?
    }

    /// Send the settings-driven initial command to a freshly created session.
    ///
    /// Runs from a detached task once the shell is ready, so it operates on
    /// the shared sessions map rather than `&self`. Routed through
    /// [`Self::send_input_normalized`] so the trailing line break honors the
    /// session's configured [`LineEnding`] (e.g. CRLF on hosts that require it)
    /// rather than a hardcoded `\n`.
    async fn inject_initial_command<M: SessionMap>(
        sessions: &Mutex<M>,
        session_id: &str,
        command: &str,
    ) {
        let input = format!("{command}\n");
        if let Err(e) = Self::send_input_normalized(sessions, session_id, input.as_bytes()).await {
            warn!(session_id, error = %e, "Failed to send the initial command");
        }
    }

    /// Set the line ending applied to input for a session. Called by the
    /// frontend when a terminal opens and whenever the resolved setting changes.
    /// No-op if the session no longer exists.
    pub async fn set_session_line_ending(&self, session_id: &str, ending: LineEnding) {
        let mut sessions = self.sessions.lock().await;
        if let Some(entry) = sessions.get_mut(session_id) {
            entry.line_ending = ending;
        }
    }

    /// The output flow gate to wire into a new session's output reader
    /// (#4416), or `None` to leave it unpaused.
    ///
    /// A direct session always gets one: its producer blocks on the full
    /// channel. An agent-proxied session gets one only when its agent supports
    /// `connection.output_flow` — then the agent stops reading the session's
    /// output too, so pausing the desktop reader holds back at most the output
    /// already in flight. In front of an older agent that keeps streaming, a
    /// paused reader would only move the backlog into the desktop, so such a
    /// session stays unpaused (the terminal's staged-output cap applies).
    pub(super) fn output_flow_for(
        &self,
        agent_id: Option<&str>,
        io: &SessionIo,
    ) -> Option<OutputFlowGate> {
        match agent_id {
            None => Some(io.output_flow()),
            Some(aid) if self.agent_manager.supports_output_flow(aid) => Some(io.output_flow()),
            Some(_) => None,
        }
    }

    /// Pause or resume a session's output stream. The frontend
    /// pauses when xterm.js has too many unparsed bytes and resumes once it
    /// has drained; while paused the output reader stops reading, so the
    /// bounded channel and then the OS PTY buffer backpressure the program.
    /// Input is unaffected. No-op for an unknown session.
    ///
    /// For an agent-proxied session (#4416) the pause is forwarded to the
    /// agent (`connection.output_flow`), which stops reading the session's
    /// output on the agent host, so the remote PTY backpressures the program.
    /// An agent without that capability is never paused, and neither is the
    /// desktop gate in front of it: the call is then a silent no-op.
    pub async fn set_output_flow(&self, session_id: &str, paused: bool) {
        let remote = {
            let sessions = self.sessions.lock().await;
            let Some(entry) = sessions.get(session_id) else {
                return;
            };
            match (&entry.info.agent_id, &entry.remote_session_id) {
                (Some(aid), Some(rsid)) => {
                    if !self.agent_manager.supports_output_flow(aid) {
                        entry.io.output_flow().set_paused(false);
                        return;
                    }
                    entry.io.output_flow().set_paused(paused);
                    Some((aid.clone(), rsid.clone()))
                }
                _ => {
                    entry.io.output_flow().set_paused(paused);
                    None
                }
            }
        };
        // Non-blocking (a command into the agent I/O task), so it runs on the
        // caller's task, outside the sessions lock.
        if let Some((agent_id, remote_session_id)) = remote {
            if let Err(e) =
                self.agent_manager
                    .set_session_output_paused(&agent_id, &remote_session_id, paused)
            {
                warn!(session_id, agent_id, error = %e, "Agent output flow not sent");
            }
        }
    }

    /// The session's output flow gate (test introspection).
    #[cfg(test)]
    pub async fn output_flow_gate(&self, session_id: &str) -> Option<OutputFlowGate> {
        let sessions = self.sessions.lock().await;
        sessions.get(session_id).map(|e| e.io.output_flow())
    }

    /// Resize a session's terminal.
    pub async fn resize(
        &self,
        session_id: &str,
        cols: u16,
        rows: u16,
    ) -> Result<(), TerminalError> {
        // Look up under the map lock, resize outside it (#4300). Not ordered
        // with input: a resize of a session whose write is stalled still runs.
        let handle = {
            let sessions = self.sessions.lock().await;
            let entry = sessions
                .get(session_id)
                .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?;
            entry
                .io
                .handle(&entry.connection)
                .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?
        };
        tokio::task::spawn_blocking(move || handle.connection.resize(cols, rows))
            .await
            .map_err(|e| TerminalError::ResizeFailed(e.to_string()))?
            .map_err(|e| TerminalError::ResizeFailed(e.to_string()))
    }

    /// The identity tuples of every **agent-hosted** session an agent owns that
    /// carries a frontend tab id, for server-side `session-lifecycle` region folds
    /// on a transient agent-transport break (#2556).
    ///
    /// A transient break is recovered *in place* by `agent_io_task`'s in-task
    /// reconnect loop — no per-session `terminal-exit` fires — so the backend
    /// source that folds those tabs' region entries (`Reconnecting` on the break,
    /// `Connected` on in-place recovery) needs the agent → desktop → tab mapping the
    /// `terminal-exit` path gets for free. This resolves it: for `agent_id`, every
    /// live session whose [`SessionInfo::agent_id`] matches, paired with its agent
    /// `remote_session_id` (matched against `list_recovered_session_ids` to decide
    /// survived-vs-gone), its desktop `session_id` (uuid), and the frontend
    /// `tab_id` the region is keyed by.
    ///
    /// Sessions with no [`TabBinding`] (e.g. the internal agent-setup session, which
    /// carries no `connect_id`) or no `remote_session_id` are skipped — they have no
    /// tab-keyed region entry to fold.
    pub async fn agent_hosted_sessions(&self, agent_id: &str) -> Vec<AgentHostedSession> {
        let sessions = self.sessions.lock().await;
        let tab_ids = self
            .session_tab_ids
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        sessions
            .iter()
            .filter_map(|(session_id, entry)| {
                if entry.info.agent_id.as_deref() != Some(agent_id) {
                    return None;
                }
                let remote_session_id = entry.remote_session_id.clone()?;
                let tab_id = tab_ids.get(session_id)?.tab_id.clone();
                Some(AgentHostedSession {
                    remote_session_id,
                    session_id: session_id.clone(),
                    tab_id,
                })
            })
            .collect()
    }

    /// The frontend tab ids of every session `agent_id` hosts (#4459), read from
    /// the identity bridge alone so a synchronous caller — the agent manager's
    /// user Disconnect — can fold their region entries before it emits the
    /// "disconnected" event. Sorted, so the event lists them deterministically.
    pub fn agent_hosted_tab_ids(&self, agent_id: &str) -> Vec<String> {
        let tab_ids = self
            .session_tab_ids
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut hosted: Vec<String> = tab_ids
            .values()
            .filter(|b| b.agent_id.as_deref() == Some(agent_id))
            .map(|b| b.tab_id.clone())
            .collect();
        hosted.sort();
        hosted.dedup();
        hosted
    }

    /// The desktop session bound to a frontend tab, if any (#2431).
    fn session_of_tab(&self, tab_id: &str) -> Option<String> {
        self.session_tab_ids
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .iter()
            .find(|(_, binding)| binding.tab_id == tab_id)
            .map(|(sid, _)| sid.clone())
    }

    /// The agent-hosted session of a frontend tab, if any: its agent id
    /// and remote (agent) session id, resolved through the tab-id identity
    /// bridge (#2431) or the persistent session the tab is attached to (#6110).
    /// Tests read it; Reclaim resolves the session itself.
    #[cfg(test)]
    pub async fn agent_session_for_tab(&self, tab_id: &str) -> Option<(String, String)> {
        self.agent_session_of_tab(tab_id)
            .await
            .map(|(_, agent_id, remote_session_id)| (agent_id, remote_session_id))
    }

    /// The tab's agent-hosted session: its desktop session id, agent id and
    /// remote (agent) session id (#6110).
    async fn agent_session_of_tab(&self, tab_id: &str) -> Option<(String, String, String)> {
        let session_id = self.reclaimable_session_of_tab(tab_id).await?;
        let sessions = self.sessions.lock().await;
        let entry = sessions.get(&session_id)?;
        let agent_id = entry.info.agent_id.clone()?;
        let remote_session_id = entry.remote_session_id.clone()?;
        Some((session_id, agent_id, remote_session_id))
    }

    /// The agent's own session id of each agent-hosted session among
    /// `session_ids` (desktop session ids), keyed by desktop session id (#5960).
    /// Direct and unknown sessions are left out. The sidebar marks the agent's
    /// "Active sessions" rows that an open tab shows with it.
    pub async fn agent_session_ids(&self, session_ids: &[String]) -> HashMap<String, String> {
        let sessions = self.sessions.lock().await;
        session_ids
            .iter()
            .filter_map(|id| {
                let remote = sessions.get(id)?.remote_session_id.clone()?;
                Some((id.clone(), remote))
            })
            .collect()
    }

    /// The agent id and the agent's own session id of the agent-hosted desktop
    /// session `session_id`; `None` for a direct or unknown session (#7622).
    pub async fn agent_route_of_session(&self, session_id: &str) -> Option<(String, String)> {
        let sessions = self.sessions.lock().await;
        let entry = sessions.get(session_id)?;
        Some((
            entry.info.agent_id.clone()?,
            entry.remote_session_id.clone()?,
        ))
    }

    /// Explicit **Reclaim** of an evicted agent tab (single-attach): send
    /// a takeover `connection.attach` for the tab's remote session, so this desktop
    /// controls it again and the desktop that took it over is evicted in turn.
    ///
    /// The tab keeps its desktop session entry and output channel while evicted
    /// (nothing tears it down), so output resumes on the same channel — preceded
    /// by the daemon's buffer replay. Never called automatically; only from the
    /// user's Reclaim action, so control cannot ping-pong between desktops.
    pub async fn reclaim_session(&self, tab_id: &str) -> Result<(), TerminalError> {
        let (session_id, agent_id, remote_session_id) = self
            .agent_session_of_tab(tab_id)
            .await
            .ok_or_else(|| TerminalError::SessionNotFound(tab_id.to_string()))?;
        let client = self.agent_manager.clone();
        tokio::task::spawn_blocking(move || client.reclaim_session(&agent_id, &remote_session_id))
            .await
            .map_err(|e| TerminalError::SpawnFailed(format!("spawn_blocking join: {e}")))??;
        // This desktop controls it again (#6110).
        self.held_persistent
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&session_id);
        Ok(())
    }

    /// The session a tab can reclaim: the one bound to it, or the persistent
    /// session it is attached to (#6110). Only one tab of a session is bound, but
    /// every tab of a held persistent session is folded `Evicted` and offers
    /// Reclaim.
    async fn reclaimable_session_of_tab(&self, tab_id: &str) -> Option<String> {
        if let Some(session_id) = self.session_of_tab(tab_id) {
            return Some(session_id);
        }
        self.persistent_sessions
            .lock()
            .await
            .values()
            .find(|record| record.attached_tabs.contains(tab_id))
            .map(|record| record.session_id.clone())
    }

    /// Close a session.
    ///
    /// Explicitly calls [`ConnectionType::disconnect`] before dropping the entry
    /// so that backends that release resources in `disconnect()` (not just `Drop`)
    /// — notably Serial, which clears `output_tx` to stop its reader thread —
    /// are cleaned up immediately.
    #[tracing::instrument(skip_all, fields(session_id = %session_id))]
    pub async fn close_session(&self, session_id: &str) -> Result<(), TerminalError> {
        // Clear the identity bridge entry (#2431) **before** disconnecting — the
        // session is gone, so its tab mapping must not linger. Clearing it *first*
        // is what makes the map's presence at the `terminal-exit` source a
        // race-free discriminator for the drop fold (#2439): a deliberate close
        // (a user kill via `close_terminal`, or a tab close) drops the tab binding
        // before `disconnect()` triggers the reader's EOF, so `emit_and_cleanup`
        // never sees a binding and never folds a `dropped`/`reconnect` for it. Only
        // a *genuine* spontaneous drop — where no `close_session` ran — leaves the
        // binding intact to arm that fold.
        let removed_binding = self
            .session_tab_ids
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(session_id);
        // Drop + zeroize the tab's retained connection request (#2454): a
        // deliberate close of a *live* session ends its reconnect loop, so no
        // resolved secret must linger. (A close after a spontaneous drop finds no
        // binding here — the drop already removed it — so the post-drop terminal
        // states clear the retained request via the lifecycle-intent routes.)
        if let Some(binding) = &removed_binding {
            // Refcounted: closing the last resilient tab on an agent also scrubs
            // that agent's retained transport config (#3661).
            self.clear_retained_request_with_agent_scrub(&binding.tab_id);
        }
        // Take the entry out under the map lock, then release the lock BEFORE
        // `disconnect()` (#4092). An agent session's disconnect awaits its
        // `connection.close` RPC, which can stay unanswered for the whole agent
        // request timeout (60 s) — e.g. when that close is the one that lets a
        // deferred update apply, the agent swaps and re-execs before replying.
        // Holding the map lock across that wait froze every other session
        // operation (create, list, input routing) for the same span.
        //
        // Likewise `disconnect()` never waits behind a stalled write or resize
        // still in flight on this session (#4300): it is deferred until that
        // I/O returns (see `session_io::disconnect_removed`).
        let removed = self.sessions.lock().await.remove(session_id);
        let mut result = Ok(());
        if let Some(entry) = removed {
            // Deterministically stop the detached output-reader task
            // instead of relying on `disconnect()` to close the output channel
            // and drive the reader to EOF. The reader observes the cancel, breaks
            // its recv loop, and still runs its end-of-stream cleanup, so the
            // scrollback buffer and any session logger are released as usual.
            entry.reader_cancel.cancel();
            let agent_route = entry
                .info
                .agent_id
                .clone()
                .zip(entry.remote_session_id.clone());
            let disconnected =
                session_io::disconnect_removed(session_id, entry.connection, entry.io).await;
            result = session_io::close_outcome(session_id, agent_route, disconnected);
            info!(session_id, "Closed session");
        }
        // Whatever its monitor left registered goes with the session (#7329).
        self.monitoring().forget_closed_session(session_id).await;
        result
    }

    /// Drop this desktop's view of an agent session **another desktop took over**
    /// (#3401 single-attach) without ending the session itself.
    ///
    /// The tab is `Evicted`: this desktop no longer controls the remote session,
    /// so a close of the tab must not send `connection.close` (that would kill the
    /// process the other desktop is using) — and not `connection.detach` either,
    /// which is not per-client on the agent and would detach the controlling
    /// desktop. The evicted desktop owns nothing, so it releases only its local
    /// state: the tab binding and retained request, the output reader, and its
    /// output/monitoring routes on the agent client. The entry is dropped
    /// **without** [`ConnectionType::disconnect`]. A session with no agent route
    /// (not a remote proxy) has nothing remote to spare and falls back to
    /// [`Self::close_session`].
    #[tracing::instrument(skip_all, fields(session_id = %session_id))]
    pub async fn release_evicted_session(&self, session_id: &str) -> Result<(), TerminalError> {
        let remote_route = {
            let sessions = self.sessions.lock().await;
            sessions.get(session_id).and_then(|entry| {
                Some((
                    entry.info.agent_id.clone()?,
                    entry.remote_session_id.clone()?,
                ))
            })
        };
        let Some((agent_id, remote_session_id)) = remote_route else {
            return self.close_session(session_id).await;
        };
        if let Some(binding) = self
            .session_tab_ids
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(session_id)
        {
            // Refcounted agent-config scrub, as in `close_session` (#3661).
            self.clear_retained_request_with_agent_scrub(&binding.tab_id);
        }
        let removed = self.sessions.lock().await.remove(session_id);
        if let Some(entry) = removed {
            entry.reader_cancel.cancel();
            // Local route bookkeeping only — no RPC reaches the agent.
            let _ = self
                .agent_manager
                .unregister_monitoring_output(&agent_id, &remote_session_id);
            let _ = self
                .agent_manager
                .unregister_session_output(&agent_id, &remote_session_id);
            // Dropped without `disconnect()`: the remote session stays alive for
            // the desktop that controls it.
            drop(entry);
            info!(
                session_id,
                "Released evicted session view; remote session left running"
            );
            // This desktop's monitor of the session goes with its view (#7329).
            self.monitoring().forget_closed_session(session_id).await;
        }
        Ok(())
    }

    /// Drop + zeroize the retained connection request for a tab (#2454, retention
    /// Model A) — the per-tab primitive, without the per-agent transport-config
    /// scrub. The lifecycle scrub points now route through
    /// [`Self::clear_retained_request_with_agent_scrub`] so a resilient agent tab's
    /// shared transport config is refcount-scrubbed too (#2473); this narrower form
    /// stays as the direct-only building block. Idempotent: clearing a tab with no
    /// retained request is a no-op.
    #[cfg(test)]
    pub fn clear_retained_request(&self, tab_id: &str) {
        self.retained_requests.clear(tab_id);
    }

    /// Clear a tab's retained request and, when it was the **last** tab on its
    /// agent, scrub that agent's retained transport config too (#2473).
    ///
    /// The per-tab request (#2454) and the per-agent transport config (#2472) have
    /// different lifetimes: one SSH transport is shared by every session on an
    /// agent, so its secret-bearing config must survive until the last tab on that
    /// agent releases it. This clears the tab's own request first, then — only if
    /// no sibling tab still routes through the same agent — drops + zeroizes the
    /// per-agent config. A direct (non-agent) tab has no agent config to scrub, so
    /// this behaves exactly like [`Self::clear_retained_request`] for it; idempotent
    /// throughout. This is the tab-close / non-loop-drop scrub point (routed
    /// through [`crate::session_projection::projection`]); the reconnect give-up
    /// point applies the same refcount in
    /// [`crate::session_projection::redrive`].
    pub fn clear_retained_request_with_agent_scrub(&self, tab_id: &str) {
        // Read the agent id before clearing (the request is about to drop), then
        // clear this tab so the sibling check below does not count itself.
        let agent_id = self.retained_requests.agent_id_for(tab_id);
        self.retained_requests.clear(tab_id);
        if let Some(agent_id) = agent_id {
            if !self.retained_requests.any_for_agent(&agent_id) {
                self.agent_manager.clear_retained_agent_config(&agent_id);
            }
        }
    }

    /// Whether a resilient-reconnect connection request is currently retained for
    /// a tab (#2454). Test-only observer.
    #[cfg(test)]
    pub fn has_retained_request(&self, tab_id: &str) -> bool {
        self.retained_requests.contains(tab_id)
    }

    /// A clone of the retained connection request for a tab, for the backend
    /// reconnect redrive (#2454). The redrive reads `type_id` / `settings` /
    /// `agent_id` to re-establish the transport itself and gates on `resilient`.
    /// Cloning copies the secret-bearing settings; the returned value zeroizes on
    /// drop, so the
    /// caller must clone out only the fields it forwards and let it fall out of
    /// scope promptly. `None` when nothing is retained for the tab.
    pub(crate) fn retained_request(&self, tab_id: &str) -> Option<RetainedConnectionRequest> {
        self.retained_requests.get(tab_id)
    }

    /// The agent RPC client, for the backend reconnect redrive to cold-re-establish
    /// a reaped **agent** transport before re-creating the session (#2472). The
    /// redrive lives in `session_projection`, so it reaches the client through
    /// this accessor rather than the crate-private field.
    pub(crate) fn agent_client(&self) -> Arc<dyn AgentRpcClient> {
        self.agent_manager.clone()
    }

    /// The frontend `tab_id` that owns a backend `session_id`, or `None` for a
    /// session created without a `connect_id` (no tab) or already removed (#2431).
    ///
    /// The lookup backing the server-authoritative `session-lifecycle` fold: a
    /// backend lifecycle source that knows only the uuid `session_id` (the
    /// `terminal-exit` emission, `close_session`) resolves it to the tab id the
    /// region is keyed by. The initial-connect fold (`create_connection`) reads
    /// the tab id straight off the `connect_id`, so this uuid→tab lookup backs the
    /// close/kill path: `close_terminal` resolves it to fold the graceful
    /// `session.disconnect` for a user-initiated kill (#2439). The map it reads is
    /// populated and cleaned up live, and the lookup is covered by unit tests. The
    /// genuine-drop `reconnect`/`dropped` fold at the `terminal-exit` source reads
    /// the full binding directly (see `emit_and_cleanup`), keyed off the same map.
    pub fn tab_id_for(&self, session_id: &str) -> Option<String> {
        self.session_tab_ids
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(session_id)
            .map(|binding| binding.tab_id.clone())
    }

    /// List all active sessions.
    pub async fn list_sessions(&self) -> Vec<SessionInfo> {
        let sessions = self.sessions.lock().await;
        sessions
            .values()
            .map(|entry| {
                let mut info = entry.info.clone();
                info.alive = entry.connection.is_connected();
                info
            })
            .collect()
    }

    /// Get the list of available connection types from the registry.
    pub fn available_types(&self) -> Vec<ConnectionTypeInfo> {
        self.registry
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .available_types()
    }

    /// Re-read the settings schema of `type_id` from a fresh instance and
    /// store it (#6991): the installed WSL distributions or local shells
    /// change while the app runs. The schema is read outside the registry
    /// lock, since it may run a program (`wsl.exe --list`); call this from a
    /// blocking task. Returns `false` for an unknown type.
    pub fn refresh_type_schema(&self, type_id: &str) -> bool {
        let instance = {
            let registry = self.registry.lock().unwrap_or_else(|e| e.into_inner());
            match registry.create(type_id) {
                Ok(instance) => instance,
                Err(_) => return false,
            }
        };
        let schema = instance.settings_schema();
        self.registry
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .set_schema(type_id, schema)
    }

    /// Return the capabilities of an active session.
    /// The algorithms an open session's SSH transport negotiated (#5896): a
    /// direct SSH session's own, an agent-hosted one's asked of the agent.
    /// `None` for an unknown or non-SSH session and an agent that predates it.
    /// The connection is cloned out so the lookup never holds the lock while
    /// the agent answers.
    pub async fn ssh_algorithms(
        &self,
        session_id: &str,
    ) -> Option<termihub_core::connection::SshNegotiatedAlgorithms> {
        let connection = {
            let sessions = self.sessions.lock().await;
            sessions.get(session_id)?.connection.clone()
        };
        connection.ssh_algorithms().await
    }

    /// The starting directory an open local shell could not use and where it
    /// started instead (#6757): a direct shell's own, an agent-hosted one's
    /// from the agent's create result. `None` for an unknown session, one
    /// that started where it was asked to, and other connection types.
    pub async fn directory_fallback(
        &self,
        session_id: &str,
    ) -> Option<termihub_core::connection::DirectoryFallback> {
        let sessions = self.sessions.lock().await;
        sessions.get(session_id)?.connection.directory_fallback()
    }

    /// The ModemManager advisory of an open serial session (#7497): a direct
    /// port's own, an agent-hosted one's from the agent's create result.
    /// `None` for an unknown session, a port nothing may probe, and other
    /// connection types.
    pub async fn serial_advisory(
        &self,
        session_id: &str,
    ) -> Option<termihub_core::connection::SerialPortAdvisory> {
        let sessions = self.sessions.lock().await;
        sessions.get(session_id)?.connection.serial_advisory()
    }

    /// What became of SSH agent forwarding for an open session (#6966):
    /// requested, skipped for want of a local agent, or failed to send.
    /// `None` for an unknown session, one with forwarding off, and other
    /// connection types.
    pub async fn ssh_agent_forwarding(
        &self,
        session_id: &str,
    ) -> Option<termihub_core::connection::SshAgentForwarding> {
        let sessions = self.sessions.lock().await;
        sessions.get(session_id)?.connection.ssh_agent_forwarding()
    }

    /// Line control of an open serial session's port (#6753): a direct
    /// session's own, an agent-hosted one's reached through its agent (#6761).
    /// `None` for an unknown session and any other backend. Cloned out so a
    /// timed BREAK or DTR pulse never holds the sessions lock.
    pub async fn serial_line(
        &self,
        session_id: &str,
    ) -> Option<std::sync::Arc<dyn termihub_core::connection::SerialLine>> {
        let connection = {
            let sessions = self.sessions.lock().await;
            sessions.get(session_id)?.connection.clone()
        };
        connection.serial_line()
    }

    /// Send a telnet command — a break (`IAC BRK`, #9546) or an Are You There
    /// (`IAC AYT`, #9570) — on an open telnet session. The connection is
    /// cloned out of the sessions lock and the write runs on a blocking
    /// thread, since a stalled peer may park it up to the backend's write
    /// timeout. An unknown session is [`TerminalError::SessionNotFound`]; a
    /// session whose backend has no telnet commands (any other type, a telnet
    /// session on an agent without `telnetCommands`, #9568) is
    /// [`TerminalError::InvalidParams`].
    pub async fn send_telnet_command(
        &self,
        session_id: &str,
        command: termihub_core::connection::TelnetCommand,
    ) -> Result<(), TerminalError> {
        let connection = {
            let sessions = self.sessions.lock().await;
            sessions
                .get(session_id)
                .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?
                .connection
                .clone()
        };
        let outcome = tokio::task::spawn_blocking(move || connection.send_telnet_command(command))
            .await
            .map_err(|e| TerminalError::WriteFailed(e.to_string()))?;
        match outcome {
            None => Err(TerminalError::InvalidParams(
                "This session cannot send telnet commands".to_string(),
            )),
            Some(Err(e)) => Err(TerminalError::WriteFailed(e.to_string())),
            Some(Ok(())) => Ok(()),
        }
    }

    /// The serial line control of an open direct serial session's own port,
    /// for reading its input lines (#6770); `None` for an unknown session, any
    /// other backend and an agent-hosted serial session. Cloned out so a
    /// timed BREAK or DTR pulse never holds the sessions lock.
    pub async fn serial_line_control(
        &self,
        session_id: &str,
    ) -> Option<std::sync::Arc<termihub_core::connection::SerialLineControl>> {
        let connection = {
            let sessions = self.sessions.lock().await;
            sessions.get(session_id)?.connection.clone()
        };
        connection.serial_line_control()
    }

    /// Whether a program in the session now reads a line with its echo off
    /// (#6014); `None` when the session is gone or its backend cannot tell
    /// (remote sessions, Windows ConPTY). Asked on demand, never polled.
    pub async fn session_hidden_input(&self, session_id: &str) -> Option<bool> {
        let connection = {
            let sessions = self.sessions.lock().await;
            sessions.get(session_id)?.connection.clone()
        };
        connection.hidden_input()
    }

    /// What runs in the foreground of the session's terminal (#6804): the
    /// shell at its prompt or the job it runs. `None` when the session is
    /// gone or its backend cannot tell (remote sessions, Windows ConPTY).
    /// Asked on demand by a close, never polled.
    pub async fn session_foreground_program(
        &self,
        session_id: &str,
    ) -> Option<termihub_core::connection::ForegroundProgram> {
        let connection = {
            let sessions = self.sessions.lock().await;
            sessions.get(session_id)?.connection.clone()
        };
        connection.foreground_program()
    }

    pub async fn session_capabilities(&self, session_id: &str) -> Option<Capabilities> {
        let sessions = self.sessions.lock().await;
        sessions
            .get(session_id)
            .map(|e| e.connection.capabilities())
    }

    // ── Persistent session management ──────────────────────────────────

    /// Borrow a [`PersistentController`] facade over this manager (#2111).
    ///
    /// The facade is stateless — it holds only a borrow of the manager — so the
    /// public persistent-session methods below construct one per call and
    /// forward to it. Unlike [`file_ops`](Self::file_ops) and
    /// [`monitoring`](Self::monitoring), which hand the facade isolated maps, the
    /// persistent cluster drives the manager's own session lifecycle
    /// (`create_connection` / `close_session` / `run_output_reader`) and shares
    /// the `sessions` map, so the facade borrows the whole manager. The
    /// persistent registry (`persistent_sessions`) stays a field here. This keeps
    /// the persistent plumbing (idempotency, the reconnect-after-agent-drop path,
    /// and the emitted `persistent-session-state-changed` events) out of the
    /// manager while leaving the public API and behavior unchanged.
    fn persistent(&self) -> PersistentController<'_> {
        PersistentController::new(self)
    }

    /// Start a persistent session for `connection_id`.
    ///
    /// Creates a backend session and registers it in the persistent registry.
    /// Returns the new session ID. If a session for this connection already exists,
    /// returns `Ok(existing_session_id)` without creating a duplicate.
    pub async fn start_persistent_session<E: EventEmitter>(
        &self,
        connection_id: &str,
        type_id: &str,
        settings: serde_json::Value,
        agent_id: Option<&str>,
        emitter: E,
    ) -> Result<String, TerminalError> {
        self.persistent()
            .start_persistent_session(connection_id, type_id, settings, agent_id, emitter)
            .await
    }

    /// Adopt an already-running agent session into the persistent registry.
    ///
    /// Used when the desktop discovers a surviving agent session (e.g. via
    /// the sidebar's Active Sessions list after a tab close) and wants to
    /// re-attach to it with full scrollback replay. Inserts a
    /// [`PersistentRecord`] pointing at the existing agent session without
    /// spawning a new one. The desktop's `sessions` map is intentionally
    /// left untouched — the next `attach_persistent_tab` call detects the
    /// missing entry and re-creates the `RemoteProxy` via
    /// [`RemoteProxy::reconnect_existing`].
    ///
    /// Idempotent: if a record already exists for `connection_id` and points
    /// at the same agent session, this is a no-op. If it points at a
    /// different session id, returns an error so callers can decide whether
    /// to stop the old one first.
    pub async fn adopt_persistent_session<E: EventEmitter>(
        &self,
        connection_id: &str,
        agent_id: &str,
        agent_session_id: &str,
        emitter: E,
    ) -> Result<String, TerminalError> {
        self.persistent()
            .adopt_persistent_session(connection_id, agent_id, agent_session_id, emitter)
            .await
    }

    /// Stop a persistent session for `connection_id`.
    ///
    /// Closes the backend session and removes the persistent registry entry.
    /// No-op if the session is not registered as persistent.
    pub async fn stop_persistent_session<E: EventEmitter>(
        &self,
        connection_id: &str,
        emitter: E,
    ) -> Result<(), TerminalError> {
        self.persistent()
            .stop_persistent_session(connection_id, emitter)
            .await
    }

    /// Register `tab_id` as attached to the persistent session for `connection_id`.
    ///
    /// Returns the new attached-tab count, plus whether the re-attach was refused
    /// because another desktop holds the session (#3404 — the command
    /// then folds the tab `Evicted`). Returns an error if the session is not
    /// registered and cannot be reconnected.
    ///
    /// When the agent SSH connection drops, `emit_and_cleanup` removes the desktop
    /// session from `sessions` but leaves the `PersistentRecord` intact because the
    /// daemon process on the remote host is still alive. The next `attach_persistent_tab`
    /// call detects the missing session entry and calls
    /// [`RemoteProxy::reconnect_existing`] to re-establish the desktop side, reusing
    /// the same session ID so the tab's `existingSessionId` prop keeps working without
    /// any frontend state update.
    pub async fn attach_persistent_tab<E: EventEmitter>(
        &self,
        connection_id: &str,
        tab_id: &str,
        emitter: E,
    ) -> Result<PersistentAttach, TerminalError> {
        self.persistent()
            .attach_persistent_tab(connection_id, tab_id, emitter)
            .await
    }

    /// Re-attach a reconnecting resilient tab to an **existing live agent
    /// session** — the running process continues (#2512).
    ///
    /// The backend reconnect redrive calls this after it re-establishes the
    /// agent's SSH transport and confirms (via `connection.list`) that the live
    /// agent session id it retained for the tab (`remote_session_id`) is still
    /// present. Rather than `create_connection` minting a **new** agent session
    /// (which would orphan the recovered process), it re-establishes the
    /// desktop-side proxy against the surviving daemon via
    /// [`RemoteProxy::reconnect_existing`] (which registers a fresh output channel
    /// and issues `connection.attach` for a buffer replay), inserts it under a
    /// fresh desktop `session_id`, records the identity bridge for that id keyed by
    /// the stable `tab_id`, and streams output — mirroring the post-connect
    /// bookkeeping of [`create_connection`](Self::create_connection). Returns the
    /// new desktop `session_id` so the redrive can publish it via
    /// `set_backend_session_id` for the frontend to re-attach terminal I/O to.
    ///
    /// Only ever called for a resilient agent tab, so the identity bridge is
    /// recorded with `resilient: true`. The retained request is left untouched:
    /// the same live agent session id remains valid for the next drop.
    ///
    /// A plain re-attach refused because **another desktop holds the session**
    /// (#3404) still registers the desktop entry, identity bridge and
    /// output reader — the tab keeps its binding so an explicit Reclaim
    /// ([`reclaim_session`](Self::reclaim_session)) can take the session over and
    /// resume output on the same channel — and reports
    /// [`AgentReattach::held_by_peer`] so the redrive folds the tab `Evicted`
    /// rather than a failure it would retry.
    #[tracing::instrument(
        skip_all,
        fields(
            tab_id = %tab_id,
            agent_id = %agent_id,
            remote_session_id = %remote_session_id,
            session_id = tracing::field::Empty,
        )
    )]
    pub async fn reattach_agent_session<E: EventEmitter>(
        &self,
        tab_id: &str,
        agent_id: &str,
        remote_session_id: &str,
        emitter: E,
    ) -> Result<AgentReattach, TerminalError> {
        let session_id = uuid::Uuid::new_v4().to_string();
        tracing::Span::current().record("session_id", session_id.as_str());

        // Re-establish the desktop side against the surviving daemon.
        // `reconnect_existing` calls `register_session_output` + `attach_session`
        // synchronously; the latter internally parks on `blocking_recv`, so run it
        // on the blocking pool to keep the tokio worker free to drive
        // `agent_io_task` and deliver the reply.
        let agent_mgr = self.agent_manager.clone();
        let agent_id_owned = agent_id.to_string();
        let remote_sid_owned = remote_session_id.to_string();
        let (mut proxy, outcome) = tokio::task::spawn_blocking(move || {
            RemoteProxy::reconnect_existing(agent_id_owned, remote_sid_owned, agent_mgr)
        })
        .await
        .map_err(|e| TerminalError::SpawnFailed(format!("spawn_blocking join: {e}")))?
        .map_err(|e| TerminalError::SpawnFailed(e.to_string()))?;
        // Its monitoring and files, as a fresh connect has them (#7452).
        proxy.adopt_listed_session_capabilities().await;
        let held_by_peer = outcome == ReattachOutcome::HeldByPeer;
        if held_by_peer {
            info!(
                tab_id,
                remote_session_id,
                "Re-attach refused: another desktop holds the session; tab evicted"
            );
        }

        let output_rx = proxy.subscribe_output();
        // A files-only session (#4081) reports it again on this attach.
        let files_only_watch = proxy.files_only_watch();
        let auto_login_watch = proxy.auto_login_watch();

        // Deterministic-teardown handle for the re-attached session's output
        // reader, mirroring the create path.
        let reader_cancel = CancellationToken::new();

        // Flow control for the re-attached session (#4416), as on create.
        let io = SessionIo::default();
        let output_flow = self.output_flow_for(Some(agent_id), &io);

        // Insert under the fresh desktop session id.
        let capture = {
            let mut sessions = self.sessions.lock().await;
            let capture = self.start_output_buffer(&session_id);
            sessions.insert(
                session_id.clone(),
                SessionEntry {
                    connection: Arc::new(proxy),
                    info: SessionInfo {
                        id: session_id.clone(),
                        title: "Remote".to_string(),
                        connection_type: "remote".to_string(),
                        alive: true,
                        agent_id: Some(agent_id.to_string()),
                        spawned: false,
                        x11_forwarding: None,
                        x11_forwarding_reason: None,
                    },
                    remote_session_id: Some(remote_session_id.to_string()),
                    line_ending: LineEnding::default(),
                    reader_cancel: reader_cancel.clone(),
                    io,
                    capture: capture.clone(),
                },
            );
            capture
        };

        // Record the identity bridge for the new desktop session id, keyed by the
        // stable tab id, so a future drop of this re-attached session folds
        // `reconnect`/`dropped` at the `terminal-exit` source (#2431/#2439).
        self.session_tab_ids
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(
                session_id.clone(),
                TabBinding {
                    tab_id: tab_id.to_string(),
                    resilient: true,
                    agent_id: Some(agent_id.to_string()),
                },
            );

        // Forward a files-only verdict (#4081) to the tab, as on create.
        if let Some(watch) = files_only_watch {
            // Not app-owned (#3105): session-scoped, stopped by `reader_cancel`.
            tokio::spawn(Self::run_files_only_watch(
                watch,
                session_id.clone(),
                tab_id.to_string(),
                emitter.clone(),
                reader_cancel.clone(),
            ));
        }

        // And a failed auto-login (#8761): the agent repeats it on attach.
        if let Some(watch) = auto_login_watch {
            // Not app-owned (#3105): session-scoped, stopped by `reader_cancel`.
            tokio::spawn(Self::run_auto_login_watch(
                watch,
                session_id.clone(),
                emitter.clone(),
                reader_cancel.clone(),
            ));
        }

        // Stream output for the re-attached session (buffer replay is already
        // in-flight from `attach_session`).
        self.spawn_output_reader(
            session_id.clone(),
            output_rx,
            emitter,
            None,
            capture,
            reader_cancel,
            output_flow,
        );

        Ok(AgentReattach {
            session_id,
            held_by_peer,
        })
    }

    /// Unregister `tab_id` from the persistent session identified by `session_id`.
    ///
    /// Keeps the backend session alive. Returns the new attached-tab count.
    /// No-op (returns 0) if the session is not in the persistent registry.
    pub async fn detach_persistent_tab<E: EventEmitter>(
        &self,
        session_id: &str,
        tab_id: &str,
        emitter: E,
    ) -> Result<u32, TerminalError> {
        self.persistent()
            .detach_persistent_tab(session_id, tab_id, emitter)
            .await
    }

    /// Re-key the persistent registry after saved connections' ids changed
    /// (#3595); see `persistent_controller::rekey_persistent_registry`.
    ///
    /// Synchronous because the connection manager reports id changes from a
    /// plain callback, and it must complete **before** the frontend is told
    /// about the change, so no attach/stop can use a key the backend no longer
    /// has. Returns the state events to emit for the moved records.
    pub fn follow_connection_id_changes(
        &self,
        remap: &crate::connection::id_changes::ConnectionIdRemap,
    ) -> Vec<PersistentSessionStateEvent> {
        if remap.is_empty() {
            return Vec::new();
        }
        let registry = &self.persistent_sessions;
        let rekey = || {
            let mut ps = registry.blocking_lock();
            super::persistent_controller::rekey_persistent_registry(&mut ps, remap)
        };
        // `blocking_lock` panics inside an async runtime context; the lock is
        // only ever held briefly, so wait for it from a scoped helper thread.
        if tokio::runtime::Handle::try_current().is_ok() {
            std::thread::scope(|s| s.spawn(rekey).join()).unwrap_or_else(|_| {
                warn!("Re-keying persistent sessions after a connection id change panicked");
                Vec::new()
            })
        } else {
            rekey()
        }
    }

    /// List all registered persistent sessions and their current state (test
    /// introspection only, #4344).
    #[cfg(test)]
    pub async fn list_persistent_sessions(&self) -> Vec<PersistentSessionSummary> {
        self.persistent().list_persistent_sessions().await
    }

    /// Fetch the scrollback buffer from the agent for a persistent session.
    ///
    /// Sends `session.getBuffer` over JSON-RPC to the agent, which queries
    /// the daemon's ring buffer non-destructively and returns a base64-encoded
    /// snapshot.
    pub async fn get_remote_session_buffer(
        &self,
        session_id: &str,
    ) -> Result<ScrollbackReplay, TerminalError> {
        self.persistent()
            .get_remote_session_buffer(session_id)
            .await
    }

    // ── End persistent session management ──────────────────────────────

    /// Build a human-readable title from type and settings.
    ///
    /// For proxy sessions (`agent_id` is `Some`) the same descriptive title is
    /// used as for local sessions — the agent context is conveyed by the UI
    /// section header, not by the title itself.
    fn build_title(type_id: &str, settings: &serde_json::Value, agent_id: Option<&str>) -> String {
        let _ = agent_id;
        match type_id {
            "local" => settings
                .get("shell")
                .and_then(|v| v.as_str())
                .unwrap_or("Shell")
                .to_string(),
            "ssh" => {
                let user = settings
                    .get("username")
                    .and_then(|v| v.as_str())
                    .unwrap_or("user");
                let host = settings
                    .get("host")
                    .and_then(|v| v.as_str())
                    .unwrap_or("unknown");
                format!("SSH: {user}@{host}")
            }
            "serial" => {
                let port = settings
                    .get("port")
                    .and_then(|v| v.as_str())
                    .unwrap_or("unknown");
                format!("Serial: {port}")
            }
            "telnet" => {
                let host = settings
                    .get("host")
                    .and_then(|v| v.as_str())
                    .unwrap_or("unknown");
                let port = settings.get("port").and_then(|v| v.as_u64()).unwrap_or(23);
                format!("Telnet: {host}:{port}")
            }
            "docker" => {
                let image = settings
                    .get("image")
                    .and_then(|v| v.as_str())
                    .unwrap_or("unknown");
                let runtime = settings
                    .get("runtime")
                    .and_then(|v| v.as_str())
                    .unwrap_or("auto");
                match runtime {
                    "docker" => format!("Docker: {image}"),
                    "podman" => format!("Podman: {image}"),
                    _ => format!("Container: {image}"),
                }
            }
            "wsl" => {
                let distro = settings
                    .get("distribution")
                    .and_then(|v| v.as_str())
                    .unwrap_or("default");
                format!("WSL: {distro}")
            }
            _ => type_id.to_string(),
        }
    }

    /// Insert a raw **agent-proxied** session entry for testing: like
    /// [`Self::insert_test_session`], with an `agent_id` and remote session id.
    #[cfg(test)]
    pub async fn insert_test_remote_session(
        &self,
        session_id: &str,
        connection: Box<dyn ConnectionType>,
        agent_id: &str,
        remote_session_id: &str,
    ) {
        self.insert_test_session(session_id, connection).await;
        let mut sessions = self.sessions.lock().await;
        if let Some(entry) = sessions.get_mut(session_id) {
            entry.info.agent_id = Some(agent_id.to_string());
            entry.remote_session_id = Some(remote_session_id.to_string());
        }
    }

    /// Whether a session entry exists (test introspection).
    #[cfg(test)]
    pub async fn has_session(&self, session_id: &str) -> bool {
        self.sessions.lock().await.contains_key(session_id)
    }

    /// Insert a raw agent-proxied session entry for testing (#4416).
    #[cfg(test)]
    pub async fn insert_test_agent_session(
        &self,
        session_id: &str,
        agent_id: &str,
        remote_session_id: &str,
        connection: Box<dyn ConnectionType>,
    ) {
        self.insert_test_session(session_id, connection).await;
        let mut sessions = self.sessions.lock().await;
        if let Some(entry) = sessions.get_mut(session_id) {
            entry.info.agent_id = Some(agent_id.to_string());
            entry.remote_session_id = Some(remote_session_id.to_string());
        }
    }

    /// Insert a raw session entry for testing.
    #[cfg(test)]
    pub async fn insert_test_session(&self, session_id: &str, connection: Box<dyn ConnectionType>) {
        let mut sessions = self.sessions.lock().await;
        sessions.insert(
            session_id.to_string(),
            SessionEntry {
                connection: Arc::from(connection),
                info: SessionInfo {
                    id: session_id.to_string(),
                    title: "test".to_string(),
                    connection_type: "mock".to_string(),
                    alive: true,
                    agent_id: None,
                    spawned: false,
                    x11_forwarding: None,
                    x11_forwarding_reason: None,
                },
                remote_session_id: None,
                line_ending: LineEnding::default(),
                reader_cancel: CancellationToken::new(),
                io: SessionIo::default(),
                capture: Arc::default(),
            },
        );
    }

    /// Read output from a connection and emit Tauri events.
    ///
    /// Coalesces pending output chunks into a single event (up to
    /// `MAX_COALESCE_BYTES`) to reduce IPC overhead. `prompt_ready` is
    /// signalled on the first OSC 133 prompt-start mark (the initial-command
    /// readiness signal, #4345); `None` skips that scan. `flow` is the
    /// frontend's pause/resume gate; `None` never pauses.
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn run_output_reader<E: EventEmitter, M: SessionMap>(
        session_id: String,
        mut output_rx: tokio::sync::mpsc::Receiver<Vec<u8>>,
        emitter: E,
        sessions: Arc<Mutex<M>>,
        prompt_ready: Option<Arc<tokio::sync::Notify>>,
        capture: Arc<StdMutex<OutputCapture>>,
        output_buffers: OutputBuffers,
        session_loggers: SessionLoggers,
        session_tab_ids: SessionTabIds,
        cancel: CancellationToken,
        flow: Option<OutputFlowGate>,
    ) -> bool {
        // The mechanical forwarding loop (coalescing stream) now lives in the shared core pump; the
        // desktop delivery — capture + transcript + emit — is injected via
        // `TerminalOutputSink`. The reader keeps its own `emitter` /
        // `session_loggers` handles for the tier-specific settle below, so the
        // sink is built from cheap clones.
        let sink = TerminalOutputSink::new(
            session_id.clone(),
            emitter.clone(),
            capture.clone(),
            session_loggers.clone(),
        );
        let own_capture = capture;
        let opts = PumpOptions {
            coalesce: true,
            max_coalesce_bytes: MAX_COALESCE_BYTES,
            prompt_ready,
            flow,
        };

        // Every end — Eof, Cancelled, or a sink failure — settles the session
        // exactly as the original loop did after its `break`: emit the exit
        // event and run cleanup (the drop-fold lives here, #2439 — the
        // seam).
        run_output_pump(&session_id, &mut output_rx, &sink, Some(&cancel), &opts).await;
        Self::emit_and_cleanup(
            &session_id,
            Vec::new(),
            &emitter,
            &sessions,
            &own_capture,
            &output_buffers,
            &session_loggers,
            &session_tab_ids,
        )
        .await
    }

    /// Spawn the output reader of `session_id` ([`run_output_reader`](Self::run_output_reader)).
    ///
    /// When the session turns out to have ended on its agent for good (its
    /// process exited, #7499), the persistent session it backs is settled
    /// `stopped` as well
    /// ([`settle_ended_persistent`](super::persistent_controller::settle_ended_persistent)):
    /// nothing is left on the host to re-attach to, so the background-session
    /// count must not keep it.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn spawn_output_reader<E: EventEmitter>(
        &self,
        session_id: String,
        output_rx: tokio::sync::mpsc::Receiver<Vec<u8>>,
        emitter: E,
        prompt_ready: Option<Arc<tokio::sync::Notify>>,
        capture: Arc<StdMutex<OutputCapture>>,
        reader_cancel: CancellationToken,
        output_flow: Option<OutputFlowGate>,
    ) {
        let sessions = self.sessions.clone();
        let output_buffers = self.output_buffers.clone();
        let session_loggers = self.session_loggers.clone();
        let session_tab_ids = self.session_tab_ids.clone();
        let persistent_sessions = self.persistent_sessions.clone();
        // Not app-owned (#3105): session-scoped reader, stopped by the session's `reader_cancel`.
        tokio::spawn(async move {
            let ended_on_agent = Self::run_output_reader(
                session_id.clone(),
                output_rx,
                emitter.clone(),
                sessions,
                prompt_ready,
                capture,
                output_buffers,
                session_loggers,
                session_tab_ids,
                reader_cancel,
                output_flow,
            )
            .await;
            if ended_on_agent {
                super::persistent_controller::settle_ended_persistent(
                    &persistent_sessions,
                    &emitter,
                    &session_id,
                )
                .await;
            }
        });
    }

    /// Mirror emitted output into a session's scrollback capture buffer (#1900).
    ///
    /// The write is bounded by the capture's 1 MiB capacity, so long
    /// histories are truncated to the most recent bytes — the stated
    /// scrollback-fidelity limit.
    /// Returns where `data` starts in the session's stream (#5990).
    pub(super) fn capture_bytes(capture: &StdMutex<OutputCapture>, data: &[u8]) -> StreamPosition {
        capture
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .write(data)
    }

    /// The exit code a session's `terminal-exit` carries: the real exit
    /// status of a process that ended on its own — an agent-hosted session's
    /// as its agent reported it (#5742), a direct local shell's as its child
    /// watcher recorded it (#5784), a direct SSH shell's as its server sent it
    /// (#5801). A lost link, a deliberate close and every backend without a
    /// process (serial, telnet, …) report none.
    fn reported_exit_code(entry: &SessionEntry) -> Option<i32> {
        entry.connection.exit_code()
    }

    /// Emit remaining data (if any), remove the session and send the exit event.
    ///
    /// The stream that ended is the one `capture` belongs to. A session that was
    /// attached again under the same id meanwhile (#6004) goes on: nothing of it
    /// is removed, and no tab hears that it ended.
    ///
    /// Intentionally does NOT touch `persistent_sessions`: when an agent SSH
    /// connection drops, the daemon process on the remote host survives. The
    /// `PersistentRecord` must be kept so that the next `attach_persistent_tab`
    /// call can re-create the `RemoteProxy` and reconnect to the surviving daemon.
    ///
    /// Returns whether the session was agent-hosted and ended **on the agent**
    /// for good (#7499): the agent reported an end cause or the process's exit
    /// status, so its daemon is gone too. The caller then settles the
    /// persistent session it backs; a lost link (no cause, no status) returns
    /// `false` and keeps it. Such an end is also folded into the agents region
    /// ([`EventEmitter::fold_agent_session_exited`]).
    #[allow(clippy::too_many_arguments)]
    async fn emit_and_cleanup<E: EventEmitter, M: SessionMap>(
        session_id: &str,
        data: Vec<u8>,
        emitter: &E,
        sessions: &Arc<Mutex<M>>,
        capture: &Arc<StdMutex<OutputCapture>>,
        output_buffers: &OutputBuffers,
        session_loggers: &SessionLoggers,
        session_tab_ids: &SessionTabIds,
    ) -> bool {
        if !data.is_empty() {
            let StreamPosition { epoch, offset } = Self::capture_bytes(capture, &data);
            let event = TerminalOutputEvent {
                session_id: session_id.to_string(),
                data,
                offset,
                epoch,
            };
            emitter.emit_output(&event);
        }

        // A genuine drop of a plugin session served out of process: learn why
        // its plugin runner failed before the session entry is removed (#4188).
        // Only a still-bound session (not a deliberate close) is inspected.
        let bound = session_tab_ids
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .contains_key(session_id);
        let plugin_exit = if bound {
            plugin_exit::await_plugin_exit(session_id, sessions).await
        } else {
            None
        };

        // One step under the `sessions` lock, which every attach takes to register
        // a stream: what is removed here belongs to the stream that ended, and an
        // attach that the exit event triggers does not find it any more (#6004).
        let (entry, drop_binding, logger) = {
            let mut sessions = sessions.lock().await;
            if sessions
                .get(session_id)
                .is_some_and(|entry| !Arc::ptr_eq(&entry.capture, capture))
            {
                info!("Output stream of {session_id} ended; it was attached again");
                return false;
            }
            let entry = sessions.remove(session_id);
            // The identity bridge entry (#2431/#2439), folded below.
            let binding = session_tab_ids
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .remove(session_id);
            let logger = session_loggers
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .remove(session_id);
            // The scrollback capture buffer (#1900), so a dead session's 1 MiB
            // ring does not linger.
            output_buffers
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .remove(session_id);
            (entry, binding, logger)
        };

        let (end_cause, exit_code, agent_hosted) =
            entry.as_ref().map_or((None, None, false), |entry| {
                (
                    entry.connection.end_cause(),
                    Self::reported_exit_code(entry),
                    entry.remote_session_id.is_some(),
                )
            });
        // The agent said how the session ended: it is over on the host (#7499).
        let ended_on_agent = agent_hosted && (end_cause.is_some() || exit_code.is_some());
        let exit_event = TerminalExitEvent {
            session_id: session_id.to_string(),
            exit_code,
            end_cause,
            epoch: capture
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .epoch(),
        };
        emitter.emit_exit(&exit_event);

        // A binding that was still present means this exit is a **genuine spontaneous drop** — a
        // deliberate close (kill/tab-close) clears the binding before disconnecting
        // (see `close_session`), so those never carry a binding to this point. Fold
        // the drop server-side, keyed by the tab id, mirroring the client's
        // `setTerminalExited` classification exactly (#2439): a resilient-reconnect
        // tab folds `session.reconnect` (→ Reconnecting), a non-resilient tab
        // `session.dropped` (→ Disconnected); a clean exit-code-0 exit folds
        // nothing. Convergent double-write with the still-live client mirror.
        if let Some(binding) = &drop_binding {
            let may_reconnect =
                drop_may_reconnect(binding.resilient, agent_hosted, exit_event.end_cause);
            if let Some(fold) = drop_fold_for(exit_event.exit_code, may_reconnect) {
                emitter.fold_session_drop(&binding.tab_id, fold);
            }
            if let Some(exit) = plugin_exit {
                emitter.fold_plugin_exit(&binding.tab_id, exit);
            }
        }

        // Flush and drop the session's output logger (#1960) so the transcript's
        // tail is persisted and its file handle is released when the session ends.
        if let Some(logger) = logger {
            let _ = logger
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .flush();
        }

        if ended_on_agent {
            if let Some((agent_id, remote_session_id)) = entry
                .as_ref()
                .and_then(|e| Some((e.info.agent_id.as_deref()?, e.remote_session_id.as_deref()?)))
            {
                emitter.fold_agent_session_exited(agent_id, remote_session_id);
            }
        }

        info!("Session ended: {session_id}");
        ended_on_agent
    }
}

/// File-operation seam (SFTP / file-browser family) carved out of this file;
/// a second `impl SessionManager` block lives there.
mod file_ops;

/// Session-monitoring seam (monitoring lifecycle family) carved out of this
/// file; a second `impl SessionManager` block lives there.
mod monitoring;

/// Session → saved-connection bindings for relaunched transfers (#3876), and
/// the session-opened side effects every creation path shares (#4301).
mod saved_connections;
pub(crate) use saved_connections::{SessionOpenedHook, SessionOrigin};

/// Files-only sessions on hosts that refuse the shell (#4078).
mod files_only;

/// A telnet auto-login that was rejected or timed out (#8752).
mod auto_login;
pub use auto_login::AutoLoginFailureEvent;

/// Plugin-process exits for the crash overlay (#4188).
mod plugin_exit;

/// The initial command held for a prompt that never comes, and its Send now
/// (#5509).
mod held_initial_command;
pub use held_initial_command::InitialCommandHeldEvent;
use held_initial_command::{HeldInitialCommands, InitialCommandCue};

/// Closing this process's sessions when the app quits (#7304).
pub mod quit_teardown;

/// Backend write / resize / teardown outside the session-map lock (#4300).
pub(super) mod session_io;
use session_io::{write_waiting_for_room, SessionIo};

/// Resume a tab's agent session after the user's agent Disconnect (#5953).
mod user_ended_resume;
use user_ended_resume::UserEndedAgentSessions;

#[cfg(test)]
mod tests;
