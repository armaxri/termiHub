//! The authoritative, shared session-lifecycle state machine behind the
//! `session-lifecycle` projection region (#2152, Phase 4 step 1 of #2139).
//!
//! Models the connect / reconnect / disconnect / error state machine the
//! frontend currently drives per session (`appStore` `terminalConnecting`,
//! `terminalDisconnects`, `terminalAutoReconnect`, disconnect reasons and
//! errors), built on the pure, timer-free auto-reconnect engine ported in #2144
//! (`termihub_core::reconnect_backoff`). This module owns only the lifecycle
//! **status** per session — not tab content, not layout, not broadcast/restore
//! cohorts (those migrate in later phases and stay a clean per-domain boundary).
//!
//! # Shared region — Open Design Decision #4
//!
//! The real sessions already live backend-side and are shared infrastructure
//! (like SSH tunnels, [`crate::tunnel::projection`]). The region is a single
//! **shared** `session-lifecycle` region, mirroring the tunnels pilot, so every
//! window of **this desktop** observing a tab sees the same status. Per-client
//! presentation affordances (a dismissed disconnect overlay, browsing scrollback
//! in "view mode") are *not* lifecycle and stay a frontend concern under partial
//! projection.
//!
//! # Keyed per tab, single-attach across desktops (SM-003)
//!
//! The region is keyed by the frontend **tab id**, which is per desktop — it is
//! *not* a cross-desktop view of a daemon session. Two desktops attached to the
//! same persistent agent session each hold their own entry, and they are **not**
//! meant to converge on one status: the maintainer decision (2026-09-26) is
//! **single-attach** — only one desktop controls a daemon session at a time. When
//! another desktop takes it over, this desktop's entry folds the explicit
//! [`SessionStatus::Evicted`] state ("taken over by another desktop") via
//! [`SessionLifecycleStore::evicted`], which no automatic transition leaves (an
//! auto-reconnect would re-take control and ping-pong ownership); only an
//! explicit Reclaim ([`SessionLifecycleStore::reclaimed`]), a fresh user connect,
//! a user disconnect or closing the tab does.
//!
//! # Authoritative — drives the live UI
//!
//! The stateless-UI inversion is complete (#2283): this store is authoritative.
//! The live UI subscribes to and renders the `session-lifecycle` region and
//! dispatches `session.*` intents; the former `appStore` lifecycle reducers and
//! terminal-overlay reducers were removed.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use termihub_core::connection::SessionEndCause;

use termihub_core::reconnect_backoff::{
    policy_for, reconnect_reducer, system_jitter, BackoffConfig, ReconnectEvent, ReconnectKind,
    ReconnectPhase, ReconnectState, INITIAL_RECONNECT_STATE,
};

/// The retry policy of a terminal tab's reconnect loop — the shared
/// `RECONNECT_POLICY` (SM-020, #3730), the same one the agent transport,
/// tunnels, graphical sessions and monitoring follow.
pub const TERMINAL_RECONNECT_POLICY: BackoffConfig = policy_for(ReconnectKind::Terminal);

/// The canonical session-lifecycle status now lives in `core` (SM-020 slice 0)
/// so monitoring / graphical consumers can share one vocabulary; it is
/// re-exported here so every existing session call site is unchanged. See
/// [`termihub_core::connection::lifecycle`] for the definition and the
/// (dead-but-tested) mapping functions from other subsystems' status enums.
pub use termihub_core::connection::lifecycle::SessionStatus;

/// Why a session left the `Connected` state — drives the disconnect-overlay
/// wording the frontend currently derives from `terminalDisconnectReasons`.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum EndReason {
    /// The user asked to disconnect (graceful).
    User,
    /// The link dropped without the user asking (a candidate for reconnect).
    Unexpected,
    /// A connect/reconnect attempt errored out.
    Error,
    /// The session ended by a *clean* process exit — a graceful logout / `exit 0`
    /// / normal end of the hosted program (#2637). Distinct from [`User`](Self::User)
    /// (an explicit user teardown request): the process ended on its own. Folded by
    /// [`SessionLifecycleStore::set_exit`] when the recorded exit cause is
    /// [`TerminalExitReason::Clean`], so the terminal `Disconnected` state is
    /// explicit rather than inferred solely from `exit != null`.
    Normal,
}

/// How a terminal session ended — the region twin of the frontend
/// `TerminalExitReason` (#2615, part of #2612/#2564). Serialised lowercase so the
/// frontend keys on `"clean"` / `"dropped"` / `"killed"` directly.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "lowercase")]
pub enum TerminalExitReason {
    /// The process exited normally (exit code 0 / graceful logout).
    Clean,
    /// The process exited non-zero, or the peer/network connection was lost.
    Dropped,
    /// The user explicitly terminated the session (e.g. Open Connections panel).
    Killed,
}

/// The exit cause + code of a terminal session — the region-authoritative analog
/// of the frontend `TerminalExitInfo` slice (`terminalExitInfo`, #1121). Carried
/// on the shared record so the disconnect overlay can derive its heading /
/// subheading wording from the region rather than the per-client `appStore` slice
/// (#2615). The exit classification is a property of how the session ended (every
/// client observing it sees the same cause), not a per-client presentation
/// affordance, so it belongs on the shared region like [`EndReason`].
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TerminalExit {
    /// The classified cause used to branch the overlay's wording.
    pub reason: TerminalExitReason,
    /// The process exit code, or `None` when unknown (e.g. a dropped connection).
    /// Serialised as JSON `null` (the frontend twin is `code: number | null`), so
    /// it is **not** skipped when absent — the overlay distinguishes "no code"
    /// (`null`) from a real code.
    pub code: Option<i64>,
}

/// Why a plugin session ended because its **sandboxed plugin process** failed
/// (#4188, plugin OS-sandbox phase 6): the plugin runner crashed, stopped
/// responding, used too much memory or sent invalid data. The crash overlay
/// derives its heading and detail box from it. Folded at the `terminal-exit`
/// source by the backend (never guessed by the frontend).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PluginSessionExit {
    /// The plugin's manifest id (keys the `plugin-sandbox` region, for the
    /// restart count).
    pub plugin_id: String,
    /// The plugin's display name, for the overlay's subheading.
    pub plugin_name: String,
    /// `crashed` | `notResponding` | `outOfMemory` | `invalidData`.
    pub kind: String,
    /// One line for the overlay's detail box ("plugin process exited: signal
    /// SIGSEGV (segmentation fault)").
    pub message: String,
}

/// The authoritative lifecycle record for one session.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionLifecycle {
    pub status: SessionStatus,
    /// The composed auto-reconnect loop state (ported #2144 engine). `Idle`
    /// whenever no loop is running.
    pub reconnect: ReconnectState,
    /// Set whenever `status` is `Disconnected` (why it ended); `None` otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_reason: Option<EndReason>,
    /// A human-readable failure message when `status` is `Failed` (or a dropped
    /// session carried one); `None` otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// The cause that *triggered* the current reconnect — the error an agent
    /// reported when its link dropped and started re-establishing the session
    /// (#2442). Distinct from [`error`](Self::error): that is the terminal
    /// `Failed` / dropped message, whereas this is the supplementary "why we are
    /// reconnecting" note the disconnect overlay shows *while* a session is
    /// reconnecting. Carried on the shared record because the drop cause is a
    /// property of the session (every client observing it sees the same cause),
    /// not a per-client presentation affordance. Cleared by any lifecycle
    /// resolution (connect / connected / disconnect / dropped / …); `None`
    /// otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reconnect_error: Option<String>,
    /// Why the last attempt of the running backoff loop failed (#5395) — for
    /// example "A different device (USB 1a86:7523) is on /dev/ttyUSB0. It was
    /// not opened." Set by [`SessionLifecycleStore::reconnect_failed`] when the
    /// loop arms its next window, and kept through the next attempt so the
    /// reconnect strip can say why the session is still waiting. Moves to
    /// [`error`](Self::error) when the loop gives up. Cleared by a successful
    /// (re)connect, a cancel and every other lifecycle resolution; `None`
    /// otherwise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_attempt_error: Option<String>,
    /// The port whose serial device the reconnect loop waits for (#7111): the
    /// device is not there, so the loop checks for it every second instead of
    /// counting down, never counts the wait as an attempt and never gives up
    /// while it waits. Set by [`SessionLifecycleStore::reconnect_waiting_for_device`]
    /// (a direct serial tab) or by an agent's `waiting` step that carries it
    /// (an agent-hosted one). Cleared when an attempt starts, by a real open
    /// error and by every lifecycle resolution; `None` otherwise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiting_for_device: Option<String>,
    /// The tab's `Reconnecting` loop runs **on its agent** (#5396, #7394): an
    /// agent-hosted serial session reopening its port in place, in the same
    /// session. The desktop has nothing to re-drive: the session, its I/O and
    /// the tab's terminal stay as they are, so the frontend neither rebuilds
    /// the terminal nor waits for a scrollback resend. Set by the agent's
    /// `waiting` / `connecting` steps; cleared when the loop ends (reconnected,
    /// gave up) and by every path that leaves it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub agent_reconnect: bool,
    /// The **backend** session id the frontend should currently be attached to
    /// for this tab, when known (#2457). The region is keyed by the frontend
    /// *tab* id (stable across a reconnect); this carries the *backend* session
    /// id that id currently maps to, so a backend-driven reconnect redrive
    /// (#2454) — which mints a **new** backend session id after tearing the old
    /// `SessionEntry` down — can hand the frontend the id to re-attach terminal
    /// I/O to, without the client calling `create_connection`. Set on a
    /// successful (re)connect via
    /// [`SessionLifecycleStore::set_backend_session_id`]; cleared the moment the
    /// session is torn down (drop / disconnect / reconnect-loop start /
    /// connect-failure / cancel) so the region never advertises a dead id.
    /// `None` whenever there is no live backend session for the tab.
    #[serde(rename = "sessionId", skip_serializing_if = "Option::is_none")]
    pub backend_session_id: Option<String>,
    /// How this session ended (#2615): the exit cause + code the disconnect
    /// overlay derives its wording from. Set by [`SessionLifecycleStore::set_exit`]
    /// when a terminal session exits (the frontend classifies clean / dropped /
    /// killed at the `terminal-exit` source and mirrors it via `session.exited`);
    /// cleared on any fresh (re)connect (`connect` / `connected` / `reconnect`) so
    /// the region never carries a stale exit for a live session. `None` whenever
    /// the session has not exited. Pure metadata — it does not touch `status`, the
    /// reconnect engine or the backend timer.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exit: Option<TerminalExit>,
    /// The host refused the interactive shell but SFTP works (#4078): the
    /// session stays up for the Files sidebar and editor, and the terminal tab
    /// shows an info panel instead of a terminal. Set by
    /// [`SessionLifecycleStore::files_only`] from the backend's own detection —
    /// never guessed from output text by the frontend. Pure metadata alongside a
    /// live (`Connected`) status: it starts no reconnect loop. Cleared by any
    /// fresh connect and by every path that ends or restarts the session.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub files_only: bool,
    /// The session ended because its sandboxed plugin process failed (#4188).
    /// Set by [`SessionLifecycleStore::plugin_exited`]; cleared by every fresh
    /// (re)connect, like [`exit`](Self::exit).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin_exit: Option<PluginSessionExit>,
    /// Why the session's link last ended on its own (#5831): the server closed
    /// it, the network failed, it timed out or the device went away. Recorded
    /// with the exit by [`SessionLifecycleStore::set_end_cause`] from the
    /// backend's `terminal-exit` `end_cause`. Unlike [`exit`](Self::exit) it is
    /// **kept** while the reconnect loop runs and after it gives up, so the
    /// reconnect strip and the final overlay can still say why the session
    /// dropped. Cleared by a fresh connect and a successful (re)connect.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_cause: Option<SessionEndCause>,
}

impl SessionLifecycle {
    /// A session entering its initial connect.
    fn connecting() -> Self {
        Self {
            status: SessionStatus::Connecting,
            reconnect: INITIAL_RECONNECT_STATE,
            end_reason: None,
            error: None,
            reconnect_error: None,
            last_attempt_error: None,
            waiting_for_device: None,
            agent_reconnect: false,
            backend_session_id: None,
            exit: None,
            files_only: false,
            plugin_exit: None,
            end_cause: None,
        }
    }
}

/// The rand source used for backoff jitter. Injectable so tests are
/// deterministic; production uses `rand`.
type RandFn = Box<dyn FnMut() -> f64 + Send>;

/// The private mutable core: the per-session map plus the backoff config and the
/// (injectable) jitter source. One mutex guards it so intents never interleave —
/// the substrate's single-writer contract also holds within the store.
struct Inner {
    sessions: HashMap<String, SessionLifecycle>,
    config: BackoffConfig,
    rand: RandFn,
    /// Keys of `sessions` touched since the last [`SessionLifecycleStore::drain_delta`]
    /// (PERF-006, rollout of #2878). A superset of the actually-changed keys is
    /// always safe: an unchanged key contributes an empty sub-diff and never
    /// reorders the rest.
    dirty: HashSet<String>,
    /// Tabs whose `Failed` came from their agent's in-task reconnect giving up
    /// ([`SessionLifecycleStore::connect_failed_if_reconnecting`], #4713). Such a
    /// tab stays `Failed` until the user acts: no late drop may refold it. Only
    /// meaningful while the tab is `Failed`; every other route into `Failed`, a
    /// fresh `connect` and `remove` clear it.
    agent_gave_up: HashSet<String>,
    /// The last `connection.reconnect` sequence number applied per tab (#5396),
    /// so a late or replayed step never undoes a newer one.
    agent_reconnect_seq: HashMap<String, u64>,
}

/// A serialized description of the region entries touched since the previous
/// [`SessionLifecycleStore::drain_delta`] — the input to the region's incremental
/// publish (PERF-006, rollout of #2878). Built in O(touched entries), not
/// O(whole region). A `None` value marks a session that is now **absent**
/// (removed), so the projection emits a `remove` for it.
#[derive(Debug, Default)]
pub struct RegionDelta {
    /// `(sessionId, Some(serialized SessionLifecycle) | None-if-removed)`.
    pub sessions: Vec<(String, Option<Value>)>,
}

impl Inner {
    /// Run one reconnect-engine event for a session, returning the next
    /// [`ReconnectState`]. Reads the session's current reconnect state (Copy) and
    /// the config before borrowing `rand`, so the field borrows stay disjoint.
    fn reconnect_event(
        &mut self,
        current: ReconnectState,
        event: ReconnectEvent,
    ) -> ReconnectState {
        let config = self.config;
        let rand = &mut self.rand;
        let mut adapter = || (*rand)();
        reconnect_reducer(&current, event, &config, &mut adapter)
    }
}

/// The session-lifecycle authority. Owns one [`SessionLifecycle`] per live
/// session, keyed by `sessionId`; an unknown session is created lazily on first
/// touch. The single shared `session-lifecycle` region projects this map.
pub struct SessionLifecycleStore {
    inner: Mutex<Inner>,
}

impl Default for SessionLifecycleStore {
    fn default() -> Self {
        Self::with_config(TERMINAL_RECONNECT_POLICY)
    }
}

impl SessionLifecycleStore {
    /// A store with no sessions yet, using the shared reconnect policy
    /// ([`TERMINAL_RECONNECT_POLICY`]) and a real jitter source.
    pub fn new() -> Self {
        Self::default()
    }

    /// A store with a specific backoff schedule (production wiring may tune this
    /// per the persisted reconnect settings later).
    pub fn with_config(config: BackoffConfig) -> Self {
        Self {
            inner: Mutex::new(Inner {
                sessions: HashMap::new(),
                config,
                rand: Box::new(system_jitter),
                dirty: HashSet::new(),
                agent_gave_up: HashSet::new(),
                agent_reconnect_seq: HashMap::new(),
            }),
        }
    }

    /// The render-ready view model for the whole region:
    /// `{ "sessions": { "<sessionId>": SessionLifecycle, ... } }`.
    ///
    /// Pure with respect to lifecycle state (never mutates), so the projector can
    /// safely diff two consecutive snapshots.
    pub fn snapshot(&self) -> Value {
        snapshot_of(&self.lock())
    }

    /// `session.connect` — begin an initial connect. Resets any prior state for
    /// the session id (a fresh connect clears a stale error / reconnect loop).
    pub fn connect(&self, session_id: &str) {
        let mut inner = self.lock();
        inner.dirty.insert(session_id.to_string());
        // A fresh connect (the user's Reconnect) leaves an agent give-up (#4713).
        inner.agent_gave_up.remove(session_id);
        agent_reconnect::forget(&mut inner, session_id);
        inner
            .sessions
            .insert(session_id.to_string(), SessionLifecycle::connecting());
    }

    /// `session.connected` — a connect or reconnect attempt succeeded. Settles
    /// the session live and, when a reconnect loop was in flight, feeds the
    /// engine a `Success` so the attempt counter resets.
    pub fn connected(&self, session_id: &str) {
        let mut inner = self.lock();
        // SM-003: an evicted tab is resolved only by an explicit Reclaim
        // ([`reclaimed`](Self::reclaimed)); a stray `connected` (e.g. an agent
        // recovery resolve) must not silently re-claim it.
        if is_evicted(&inner, session_id) {
            return;
        }
        inner.dirty.insert(session_id.to_string());
        agent_reconnect::leave(&mut inner, session_id);
        let current = reconnect_of(&inner, session_id);
        // Only the engine's Connecting sub-phase accepts Success; from a plain
        // initial connect the loop is Idle and the reducer is a no-op.
        let reconnect = if current.phase == ReconnectPhase::Connecting {
            inner.reconnect_event(current, ReconnectEvent::Success)
        } else {
            INITIAL_RECONNECT_STATE
        };
        // No-op for an unknown/removed session (SM-006): only `connect` creates an
        // entry, so a late `connected` for a tab the user already closed can never
        // resurrect a phantom one.
        if let Some(entry) = inner.sessions.get_mut(session_id) {
            entry.status = SessionStatus::Connected;
            entry.agent_reconnect = false;
            entry.reconnect = reconnect;
            entry.end_reason = None;
            entry.error = None;
            entry.reconnect_error = None;
            entry.last_attempt_error = None;
            entry.waiting_for_device = None;
            // A fresh live session clears any stale exit cause (#2615) so the region
            // never carries an exit for a connected tab.
            entry.exit = None;
            entry.plugin_exit = None;
            entry.end_cause = None;
        }
    }

    /// `session.connectFailed` — the initial connect errored. Terminal `Failed`
    /// with the message; the user may retry.
    pub fn connect_failed(&self, session_id: &str, error: Option<String>) {
        apply_connect_failed(&mut self.lock(), session_id, error);
    }

    /// The initial connect was **rejected by authentication** (SM-005). Folds the
    /// distinct terminal [`SessionStatus::AuthFailed`] with the message. Identical
    /// to [`connect_failed`](Self::connect_failed) except for the terminal status:
    /// an auth rejection is non-retryable, so — like the initial-connect failure —
    /// the reconnect engine stays idle (no loop was ever armed for an initial
    /// connect) and the frontend surfaces a "fix credentials & manually reconnect"
    /// treatment rather than a transient "reconnect failed". Same no-op-on-unknown
    /// guard (SM-006): only `connect` creates an entry.
    pub fn connect_auth_failed(&self, session_id: &str, error: Option<String>) {
        let mut inner = self.lock();
        inner.dirty.insert(session_id.to_string());
        if let Some(entry) = inner.sessions.get_mut(session_id) {
            entry.status = SessionStatus::AuthFailed;
            entry.agent_reconnect = false;
            entry.reconnect = INITIAL_RECONNECT_STATE;
            entry.end_reason = Some(EndReason::Error);
            entry.error = error;
            entry.reconnect_error = None;
            entry.last_attempt_error = None;
            entry.waiting_for_device = None;
            // The connect never established a session; nothing to re-attach to (#2457).
            entry.backend_session_id = None;
        }
    }

    /// A **user-initiated retry** (e.g. after re-entering credentials, #3089) was
    /// **rejected by authentication**. Folds the same terminal
    /// [`SessionStatus::AuthFailed`] as [`connect_auth_failed`](Self::connect_auth_failed),
    /// but only while the entry is `Connecting` — the status the client's
    /// `session.connect` gives that retry. A backend redrive attempt is
    /// `Reconnecting` instead, and is left to
    /// [`reconnect_auth_failed`](Self::reconnect_auth_failed), which also stops
    /// the loop and triggers its give-up secret scrub. Unknown ids stay a no-op.
    pub fn retry_auth_failed(&self, session_id: &str, error: Option<String>) {
        let mut inner = self.lock();
        let Some(entry) = inner.sessions.get_mut(session_id) else {
            return;
        };
        if entry.status != SessionStatus::Connecting {
            return;
        }
        entry.status = SessionStatus::AuthFailed;
        entry.agent_reconnect = false;
        entry.reconnect = INITIAL_RECONNECT_STATE;
        entry.end_reason = Some(EndReason::Error);
        entry.error = error;
        entry.reconnect_error = None;
        entry.last_attempt_error = None;
        entry.waiting_for_device = None;
        entry.backend_session_id = None;
        inner.dirty.insert(session_id.to_string());
    }

    /// A reconnect attempt was **rejected by authentication** (SM-005). Unlike
    /// [`reconnect_failed`](Self::reconnect_failed) — whose transient failure arms
    /// the next backoff window until the attempt budget is exhausted — an auth
    /// rejection is non-retryable, so this stops the loop **immediately** and folds
    /// the distinct terminal [`SessionStatus::AuthFailed`]: retrying the same
    /// credentials can never succeed, so burning the remaining doomed attempts is
    /// pointless. The user fixes credentials and manually reconnects.
    ///
    /// Feeds the engine a `Cancel` (→ `Gaveup`, not `Idle`) so the backend timer
    /// cancels (it arms only on a `Waiting` phase) and the redrive's give-up
    /// secret-scrub ([`crate::session_projection::redrive`]) fires exactly as an
    /// exhausted loop would — no resolved secret outlives the terminated loop.
    ///
    /// Keeps the same still-current-run guard as `reconnect_failed` (TBE-011): a
    /// stale auth failure arriving after the loop was cancelled / settled /
    /// superseded (phase no longer `Connecting`) is a no-op, so it never resurrects
    /// a user-stopped tab.
    pub fn reconnect_auth_failed(&self, session_id: &str, error: Option<String>) {
        let mut inner = self.lock();
        let current = reconnect_of(&inner, session_id);
        // Still-current-run guard (TBE-011): only settle an attempt actually in
        // flight. Mirrors `reconnect_failed`'s phase guard.
        if current.phase != ReconnectPhase::Connecting {
            return;
        }
        inner.dirty.insert(session_id.to_string());
        // Non-retryable: stop the loop now rather than arm the next backoff window.
        let reconnect = inner.reconnect_event(current, ReconnectEvent::Cancel);
        if let Some(entry) = inner.sessions.get_mut(session_id) {
            entry.status = SessionStatus::AuthFailed;
            entry.agent_reconnect = false;
            entry.reconnect = reconnect;
            entry.end_reason = Some(EndReason::Error);
            entry.error = error;
            entry.reconnect_error = None;
            entry.last_attempt_error = None;
            entry.waiting_for_device = None;
            // The reconnect attempt established no session; drop any re-attach id.
            entry.backend_session_id = None;
        }
    }

    /// `session.disconnect` — a user-initiated graceful disconnect. Stops any
    /// reconnect loop and lands in idle `Disconnected` with reason `User`.
    pub fn disconnect(&self, session_id: &str) {
        apply_disconnect(&mut self.lock(), session_id);
    }

    /// [`disconnect`](Self::disconnect), applied only while the tab is live —
    /// `Connecting`, `Connected` or `Reconnecting` (#4459). The backend folds it
    /// for every tab an agent hosts when the user disconnects or shuts the agent
    /// down. A tab that already ended (stopped, failed, auth-failed, lost), an
    /// `Evicted` tab and an unknown id are left untouched, so a tab that ended
    /// earlier is not reported as ended again. Returns whether the fold applied;
    /// the check and the fold run under one lock.
    pub fn disconnect_if_live(&self, session_id: &str) -> bool {
        let mut inner = self.lock();
        let live = inner.sessions.get(session_id).is_some_and(|s| {
            matches!(
                s.status,
                SessionStatus::Connecting | SessionStatus::Connected | SessionStatus::Reconnecting
            )
        });
        if live {
            apply_disconnect(&mut inner, session_id);
        }
        live
    }

    /// `session.dropped` — the link dropped without the user asking. Lands in
    /// idle `Disconnected` with reason `Unexpected`; arming an auto-reconnect
    /// loop is a separate, opt-in `session.reconnect` (mirrors #1962, where the
    /// disconnect overlay and the resilient-reconnect loop are distinct).
    pub fn dropped(&self, session_id: &str, error: Option<String>) {
        let mut inner = self.lock();
        // SM-003: a drop of an evicted tab is not a reason to reconnect — a
        // follow-up `reconnect` would re-take control from the other desktop.
        if is_evicted(&inner, session_id) {
            return;
        }
        // #4713: nor may a late drop overwrite an agent give-up. The hosted
        // session's output bridge ends when the gave-up I/O task returns; the
        // tab keeps `Failed` and its give-up error until the user acts.
        if agent_gave_up(&inner, session_id) {
            return;
        }
        inner.dirty.insert(session_id.to_string());
        // No-op for an unknown/removed session (SM-006): a drop only fires for a
        // tab that already folded `connect`, so a late `dropped` arriving after the
        // user closed the tab (`remove`) must not resurrect a phantom entry.
        if let Some(entry) = inner.sessions.get_mut(session_id) {
            entry.status = SessionStatus::Disconnected;
            entry.agent_reconnect = false;
            entry.reconnect = INITIAL_RECONNECT_STATE;
            entry.end_reason = Some(EndReason::Unexpected);
            entry.error = error;
            entry.reconnect_error = None;
            entry.last_attempt_error = None;
            entry.waiting_for_device = None;
            // The backend session is gone on a genuine drop; drop the re-attach id
            // (#2457). A backend-driven redrive sets the new id once it reconnects.
            entry.backend_session_id = None;
            entry.files_only = false;
        }
    }

    /// `session.reconnect` — begin (or restart) the auto-reconnect loop. Feeds
    /// the engine a `Drop`, arming the first backoff window; `status` becomes
    /// `Reconnecting`. A `Drop` from a mid-loop `Waiting`/`Connecting` phase is a
    /// no-op in the engine (the loop is already running).
    pub fn reconnect(&self, session_id: &str) {
        let mut inner = self.lock();
        // SM-003: Evicted is terminal until user action. Arming the reconnect
        // loop would re-attach (a takeover) and ping-pong control between two
        // desktops, so the loop never starts from Evicted.
        if is_evicted(&inner, session_id) {
            return;
        }
        // #4459: nor from a status that only the user can leave. A tab the user
        // stopped or whose agent the user disconnected (`Disconnected(User)`), a
        // tab whose credentials were refused (`AuthFailed`) and a tab whose
        // session is gone (`SessionLost`) are resumed by an explicit Reconnect,
        // which starts a fresh `connect`. A late drop of such a tab (its backend
        // session closing after the fold) must not arm a redrive that can never
        // succeed — after an agent Disconnect its transport config is gone.
        // #4713: the same holds for a tab whose agent's reconnect gave up — the
        // give-up means stop, so the redrive must not take over from `Failed`.
        if ended_by_user_or_terminal(&inner, session_id) {
            return;
        }
        inner.dirty.insert(session_id.to_string());
        // The desktop's own loop takes over; it is not the agent's (#5396).
        agent_reconnect::leave(&mut inner, session_id);
        let current = reconnect_of(&inner, session_id);
        let reconnect = inner.reconnect_event(current, ReconnectEvent::Drop);
        // No-op for an unknown/removed session (SM-006): a reconnect loop only arms
        // for a tab that already folded `connect`, so a late `reconnect` for a tab
        // the user already closed must not resurrect a phantom entry.
        if let Some(entry) = inner.sessions.get_mut(session_id) {
            entry.status = SessionStatus::Reconnecting;
            entry.reconnect = reconnect;
            entry.end_reason = None;
            entry.reconnect_error = None;
            entry.last_attempt_error = None;
            entry.waiting_for_device = None;
            // The loop is (re)starting from a dead session; drop the stale re-attach
            // id so the frontend never re-attaches to a corpse (#2457). The redrive
            // repopulates it via `set_backend_session_id` once an attempt succeeds.
            entry.backend_session_id = None;
            // A restart supersedes any prior exit cause (#2615): the tab is coming
            // back, not exited.
            entry.exit = None;
            entry.plugin_exit = None;
            entry.files_only = false;
        }
    }

    /// Transient agent-transport-break reconnecting fold (#2555, moved to the
    /// backend source in #2556) — an **agent-hosted** tab's transport hit a
    /// **transient** break that the agent I/O task's own in-task reconnect loop
    /// (`agent_io_task::reconnect_agent`) is re-establishing in place, recovering
    /// the hosted session without tearing it down. Folded at the source via
    /// [`crate::session_projection::projection::fold_agent_transport_reconnecting`]
    /// (no client intent — #2556 retired the `session.agentTransportReconnecting`
    /// mirror).
    ///
    /// Surfaces `Reconnecting` (so the disconnect overlay + tab-strip dot show
    /// honest feedback — the regression #2554 left, where the region-only readers
    /// had no reconnecting source for this case) while deliberately keeping the
    /// reconnect engine **`Idle`**: the transient break is owned by the agent I/O
    /// task, so the client-driven backoff loop must NOT run. Because the backend
    /// timer driver arms only on a `Waiting` phase, an idle loop means the redrive
    /// never starts and never double-drives the transport the agent is already
    /// re-establishing.
    ///
    /// Distinct from [`reconnect`](Self::reconnect), which feeds the engine a
    /// `Drop` (→ `Waiting`, arming the loop): this is a status-only fold. The live
    /// session survives the break in place, so the re-attach id
    /// ([`backend_session_id`](SessionLifecycle::backend_session_id)) is **kept**
    /// (unlike every drop/reconnect path, which clears it). `error` records the
    /// trigger cause the overlay shows while reconnecting. Resolved by the existing
    /// routes: [`connected`](Self::connected) on in-place recovery, or
    /// [`dropped`](Self::dropped) / [`session_lost`](Self::session_lost) / the
    /// backoff loop when the live session did not survive — the region is never
    /// left stuck reconnecting. Creates the entry lazily (mirrors the other folds).
    ///
    /// Only a live tab enters it (SM2-002, #4305): `Connecting`, `Connected`, an
    /// already-`Reconnecting` tab, or one the store does not know yet. A tab that
    /// has ended — user-stopped, failed, auth-failed, session-lost — or is
    /// `Evicted` is left alone: folding it back to `Reconnecting` would let the
    /// next recovery resurrect it.
    pub fn agent_transport_reconnecting(&self, session_id: &str, error: Option<String>) {
        let mut inner = self.lock();
        let live = inner.sessions.get(session_id).is_none_or(|s| {
            matches!(
                s.status,
                SessionStatus::Connecting | SessionStatus::Connected | SessionStatus::Reconnecting
            )
        });
        if !live {
            return;
        }
        inner.dirty.insert(session_id.to_string());
        // The transport break supersedes a mirrored agent-side loop (#5396).
        agent_reconnect::leave(&mut inner, session_id);
        let entry = inner
            .sessions
            .entry(session_id.to_string())
            .or_insert_with(SessionLifecycle::connecting);
        entry.status = SessionStatus::Reconnecting;
        // Idle loop — the agent I/O task owns the transient reconnect; the backend
        // timer (which arms only on `Waiting`) must never start a redrive here.
        entry.reconnect = INITIAL_RECONNECT_STATE;
        entry.end_reason = None;
        entry.reconnect_error = error;
        // The agent I/O task owns this reconnect; no backoff attempt has failed.
        entry.last_attempt_error = None;
        entry.waiting_for_device = None;
        // The live agent session survives the transient break in place, so its
        // re-attach id stays valid — deliberately NOT cleared (contrast the
        // drop/reconnect paths, whose session is gone).
    }

    /// `session.reconnectAttempt` — the backoff timer fired; start an attempt.
    /// Feeds the engine an `Attempt` (Waiting → Connecting, attempt++). A no-op
    /// outside the `Waiting` phase.
    pub fn reconnect_attempt(&self, session_id: &str) {
        let mut inner = self.lock();
        inner.dirty.insert(session_id.to_string());
        let current = reconnect_of(&inner, session_id);
        let reconnect = inner.reconnect_event(current, ReconnectEvent::Attempt);
        if let Some(entry) = inner.sessions.get_mut(session_id) {
            if reconnect != current {
                // The attempt runs: the device is back, or the user asked to
                // try now (#7111).
                entry.waiting_for_device = None;
            }
            entry.reconnect = reconnect;
            // Attempt keeps the loop active; status stays Reconnecting.
            if reconnect.phase != ReconnectPhase::Idle {
                entry.status = SessionStatus::Reconnecting;
            }
        }
    }

    /// The in-flight attempt found no device to open (#7111): the configured
    /// serial device is not there (or another device is on its name). This is
    /// not a failure: the attempt is **not counted**, the loop goes back to
    /// `Waiting` with no backoff window and records `device` as the port it
    /// waits for, and the timer driver checks for the device every
    /// [`DEVICE_PRESENCE_POLL_MS`](termihub_core::session::serial_reconnect::DEVICE_PRESENCE_POLL_MS)
    /// instead of counting down ([`ReconnectTimerDriver::sync`](super::timer::ReconnectTimerDriver::sync)).
    /// `reason` says why nothing was opened. A no-op unless an attempt is in
    /// flight, like [`reconnect_failed`](Self::reconnect_failed).
    pub fn reconnect_waiting_for_device(
        &self,
        session_id: &str,
        device: &str,
        reason: Option<String>,
    ) {
        let mut inner = self.lock();
        let current = reconnect_of(&inner, session_id);
        if current.phase != ReconnectPhase::Connecting {
            return;
        }
        inner.dirty.insert(session_id.to_string());
        if let Some(entry) = inner.sessions.get_mut(session_id) {
            entry.reconnect = ReconnectState {
                phase: ReconnectPhase::Waiting,
                // The attempt that found no device does not count.
                attempt: (current.attempt - 1).max(0),
                delay_ms: 0,
            };
            entry.status = SessionStatus::Reconnecting;
            entry.last_attempt_error = reason;
            entry.waiting_for_device = Some(device.to_string());
        }
    }

    /// Whether the tab's reconnect loop waits for its serial device (#7111):
    /// `Waiting` with [`SessionLifecycle::waiting_for_device`] set. The timer
    /// driver polls for the device then instead of arming a backoff window.
    pub fn is_waiting_for_device(&self, session_id: &str) -> bool {
        let inner = self.lock();
        inner.sessions.get(session_id).is_some_and(|s| {
            s.reconnect.phase == ReconnectPhase::Waiting && s.waiting_for_device.is_some()
        })
    }

    /// `session.reconnectFailed` — the in-flight attempt failed. Feeds the engine
    /// a `Failure`: it either arms the next backoff window (stay `Reconnecting`)
    /// or gives up (terminal `Failed` with the message).
    pub fn reconnect_failed(&self, session_id: &str, error: Option<String>) {
        let mut inner = self.lock();
        let current = reconnect_of(&inner, session_id);
        // Still-current-run guard (TBE-011): a `Failure` only settles an attempt
        // that is actually in flight (`Connecting`). A stale failure arriving
        // after the loop was cancelled, settled, or superseded by a newer run
        // finds the reducer a no-op — but without this guard the `else` branch
        // below would still flip the resolved session back to `Reconnecting` with
        // an idle loop (and no armed timer), stranding a tab the user stopped.
        // Mirrors `reconnect_attempt`'s phase guard.
        if current.phase != ReconnectPhase::Connecting {
            return;
        }
        inner.dirty.insert(session_id.to_string());
        let reconnect = inner.reconnect_event(current, ReconnectEvent::Failure);
        if reconnect.phase == ReconnectPhase::Gaveup {
            // The backend redrive gave up, not the agent (#4713).
            inner.agent_gave_up.remove(session_id);
        }
        if let Some(entry) = inner.sessions.get_mut(session_id) {
            entry.reconnect = reconnect;
            if reconnect.phase == ReconnectPhase::Gaveup {
                entry.status = SessionStatus::Failed;
                entry.agent_reconnect = false;
                entry.end_reason = Some(EndReason::Error);
                entry.error = error;
                // The give-up message is now the terminal `error`.
                entry.last_attempt_error = None;
                entry.waiting_for_device = None;
            } else {
                entry.status = SessionStatus::Reconnecting;
                // Keep why this attempt failed while the loop waits for the
                // next one (#5395), so the strip can say it.
                entry.last_attempt_error = error;
                // A real open error on a present device: the next window is a
                // backoff, not a wait for the device (#7111).
                entry.waiting_for_device = None;
            }
        }
    }

    /// `session.cancelReconnect` — the user stopped the retry loop. Feeds the
    /// engine a `Cancel` (→ Gaveup) and drops back to idle `Disconnected` so the
    /// user can browse scrollback or reconnect manually (mirrors #1962 Cancel).
    pub fn cancel_reconnect(&self, session_id: &str) {
        let mut inner = self.lock();
        inner.dirty.insert(session_id.to_string());
        agent_reconnect::leave(&mut inner, session_id);
        let current = reconnect_of(&inner, session_id);
        let _ = inner.reconnect_event(current, ReconnectEvent::Cancel);
        if let Some(entry) = inner.sessions.get_mut(session_id) {
            entry.status = SessionStatus::Disconnected;
            entry.agent_reconnect = false;
            entry.reconnect = INITIAL_RECONNECT_STATE;
            entry.end_reason = Some(EndReason::User);
            entry.reconnect_error = None;
            entry.last_attempt_error = None;
            entry.waiting_for_device = None;
            // Loop cancelled; the session is not coming back — drop the re-attach
            // id (#2457).
            entry.backend_session_id = None;
        }
    }

    /// `session.reconnectTrigger` — record (or clear) the cause that triggered a
    /// reconnect for a session (#2442). `Some(msg)` sets the supplementary
    /// "why we are reconnecting" note the disconnect overlay shows while a session
    /// is reconnecting; `None` clears it. This is a pure metadata write: it does
    /// **not** touch `status`, the reconnect engine or the backend timer — the
    /// agent-managed reconnect it accompanies is distinct from the agentless
    /// backoff loop (`reconnect` / `reconnectAttempt`), and every lifecycle
    /// resolution already clears `reconnect_error`. A no-op for an unknown session
    /// (mirrors [`reconnect_attempt`](Self::reconnect_attempt) /
    /// [`reconnect_failed`](Self::reconnect_failed)): the record is only ever set
    /// for a session that has already connected.
    pub fn set_reconnect_trigger(&self, session_id: &str, error: Option<String>) {
        let mut inner = self.lock();
        inner.dirty.insert(session_id.to_string());
        if let Some(entry) = inner.sessions.get_mut(session_id) {
            entry.reconnect_error = error;
        }
    }

    /// Record (or clear) the **backend** session id the frontend should attach
    /// terminal I/O to for a tab (#2457). `session_id` is the region key (the
    /// frontend tab id); `backend_session_id` is the id of the live backend
    /// session that tab currently maps to (`None` clears it). This is a pure
    /// metadata write — it does not touch `status`, the reconnect engine or the
    /// backend timer.
    ///
    /// Called at the source the instant a (re)connect establishes a session: the
    /// initial-connect fold (`create_connection`) and, later, the backend
    /// reconnect redrive (#2454). A no-op for an unknown session (mirrors
    /// [`set_reconnect_trigger`](Self::set_reconnect_trigger)): the id is only
    /// ever set for a tab whose lifecycle the store already tracks.
    pub fn set_backend_session_id(&self, session_id: &str, backend_session_id: Option<String>) {
        let mut inner = self.lock();
        inner.dirty.insert(session_id.to_string());
        let changed = inner
            .sessions
            .get(session_id)
            .is_some_and(|e| e.backend_session_id != backend_session_id);
        if changed {
            // Another backend session numbers its reconnect steps afresh (#5396).
            inner.agent_reconnect_seq.remove(session_id);
        }
        if let Some(entry) = inner.sessions.get_mut(session_id) {
            entry.backend_session_id = backend_session_id;
        }
    }

    /// `session.exited` — record (or clear) how a terminal session ended (#2615):
    /// the exit cause + code the disconnect overlay derives its heading /
    /// subheading wording from. `session_id` is the region key (the frontend tab
    /// id); `exit` is the classified cause (`None` clears it).
    ///
    /// For a **dropped** or **killed** exit this is a pure metadata write — like
    /// [`set_reconnect_trigger`](Self::set_reconnect_trigger) /
    /// [`set_backend_session_id`](Self::set_backend_session_id) it only records
    /// `exit` and does **not** touch `status`, the reconnect engine or the backend
    /// timer: those variants already have their coarse status folded by the
    /// dedicated [`disconnect`](Self::disconnect) (`session.disconnect`, a killed
    /// tab → `User`) / [`dropped`](Self::dropped) (`session.dropped` → `Unexpected`)
    /// intents that accompany their `session.exited` write, so re-folding here would
    /// double-write.
    ///
    /// For a **clean** exit (#2637) this *additionally* folds the coarse status to
    /// terminal [`Disconnected`](SessionStatus::Disconnected) with reason
    /// [`EndReason::Normal`], resets the reconnect loop to idle and clears the
    /// re-attach id — making the ended state explicit rather than inferred solely
    /// from `exit != null`. A clean exit is the one variant that fires **no** status
    /// intent (`setTerminalExited(tab, { reason: "clean" })` mirrors only
    /// `session.exited`), so it is the one variant that needs the fold here.
    ///
    /// **Byte-identical overlay-variant selection (#2637).** A clean-exited tab
    /// renders the *same* default disconnect overlay through the
    /// `exit.reason == clean` copy branch either way: `Disconnected` is not `Failed`
    /// (so the region-derived `effectiveDisconnectError` stays `None` — no error
    /// variant), not `Reconnecting`, not `SessionLost`; the overlay-mount gate
    /// `regionExited` was already true via the `exit != null` predicate and stays
    /// true; and the overlay's variant selection never reads `end_reason`.
    ///
    /// Creates the entry lazily (mirrors the fold routes): a clean exit is folded
    /// for a tab whose live session had no prior region entry (the frontend
    /// classifies the exit at the `terminal-exit` source before any status intent
    /// for that variant), so the record must exist to carry the cause.
    ///
    /// **A drop on a running reconnect loop is not recorded (#6567).** A resilient
    /// drop is folded `reconnect` at the backend source; the client's
    /// `session.exited` for that same drop arrives afterwards, followed by its
    /// `session.reconnect`, which clears `exit` again. Recording it in between
    /// would show the reconnecting tab as exited for a moment, depending on
    /// timing. So a dropped exit on a tab whose own loop is waiting or
    /// attempting is ignored; an agent transport break keeps the loop idle and
    /// still records it.
    pub fn set_exit(&self, session_id: &str, exit: Option<TerminalExit>) {
        let mut inner = self.lock();
        if matches!(
            exit,
            Some(TerminalExit {
                reason: TerminalExitReason::Dropped,
                ..
            })
        ) && reconnect_loop_running(&inner, session_id)
        {
            return;
        }
        inner.dirty.insert(session_id.to_string());
        // #5396: the session an agent's reopen gave up on ends with a clean exit
        // right after; the give-up stays the tab's ending, as for #4713.
        let gave_up = agent_gave_up(&inner, session_id);
        let entry = inner
            .sessions
            .entry(session_id.to_string())
            .or_insert_with(SessionLifecycle::connecting);
        if !gave_up
            && matches!(
                exit,
                Some(TerminalExit {
                    reason: TerminalExitReason::Clean,
                    ..
                })
            )
        {
            // A clean process exit is a graceful, expected end — fold the terminal
            // status explicitly (#2637). See the byte-identical note above.
            entry.status = SessionStatus::Disconnected;
            entry.agent_reconnect = false;
            entry.reconnect = INITIAL_RECONNECT_STATE;
            entry.end_reason = Some(EndReason::Normal);
            entry.error = None;
            entry.reconnect_error = None;
            entry.last_attempt_error = None;
            entry.waiting_for_device = None;
            // The process exited; there is no live backend session to re-attach to —
            // drop the id so the region never advertises a dead session (#2457),
            // matching every sibling `Disconnected` fold.
            entry.backend_session_id = None;
        }
        if exit.is_some() {
            // The session ended; it is no longer a live files-only session.
            entry.files_only = false;
        }
        entry.exit = exit;
    }

    /// Record why the session's link ended (#5831), alongside its
    /// [`set_exit`](Self::set_exit): `None` for an exit the backend gave no
    /// cause for (a process exit, a user kill), which also clears the cause of
    /// an earlier drop. A no-op for an unknown session.
    pub fn set_end_cause(&self, session_id: &str, cause: Option<SessionEndCause>) {
        let mut inner = self.lock();
        let changed = match inner.sessions.get_mut(session_id) {
            Some(entry) if entry.end_cause != cause => {
                entry.end_cause = cause;
                true
            }
            _ => false,
        };
        if changed {
            inner.dirty.insert(session_id.to_string());
        }
    }

    /// The session's sandboxed plugin process failed (#4188): record why, for
    /// the crash overlay. Pure metadata — the accompanying drop fold settles
    /// the status. A no-op for an unknown/removed session (SM-006).
    pub fn plugin_exited(&self, session_id: &str, exit: PluginSessionExit) {
        let mut inner = self.lock();
        let Some(entry) = inner.sessions.get_mut(session_id) else {
            return;
        };
        entry.plugin_exit = Some(exit);
        inner.dirty.insert(session_id.to_string());
    }

    /// `files-only` (#4078) — the backend detected that the host refused the
    /// interactive shell while SFTP works, and kept the session up for files.
    /// Pure metadata: the status stays as it is (the session is live) and the
    /// reconnect engine is untouched, so nothing reconnects or loops. A no-op for
    /// an unknown/removed session (SM-006) — a late fold for a tab the user
    /// already closed must not resurrect it.
    pub fn files_only(&self, session_id: &str) {
        let mut inner = self.lock();
        let Some(entry) = inner.sessions.get_mut(session_id) else {
            return;
        };
        entry.files_only = true;
        inner.dirty.insert(session_id.to_string());
    }

    /// `session.sessionLost` (#2512) — a resilient **agent** tab re-established
    /// its transport on reconnect, but the **live agent session** it was attached
    /// to could not be recovered (agent hard-restart / aged out / daemon died).
    /// Lands in the terminal [`SessionStatus::SessionLost`] state carrying
    /// `error`, so the frontend renders an explicit "session lost" notice with a
    /// manual "start new shell" action rather than the backend silently minting a
    /// replacement shell. Resets the reconnect loop to idle, clears the
    /// re-attach id (the backend session is gone), and records `Unexpected` as the
    /// end reason (the live process was lost, not user-ended). A no-op for an
    /// unknown/removed session (SM-006): it never creates the entry and must not
    /// resurrect a removed one. Unconditional otherwise — the agent-recovery
    /// callers use [`session_lost_if_reconnecting`](Self::session_lost_if_reconnecting)
    /// so a tab the user stopped or that already ended is never relabelled.
    pub fn session_lost(&self, session_id: &str, error: Option<String>) {
        apply_session_lost(&mut self.lock(), session_id, error);
    }

    /// [`session_lost`](Self::session_lost), applied only while the tab is
    /// `Reconnecting` — the one status in which a tab is awaiting the outcome of an
    /// agent transport recovery (SM2-002, #4305). A tab the user stopped
    /// (`Disconnected(User)`), one that already ended, an `Evicted` tab and an
    /// unknown id are left untouched. Returns whether the fold applied, so the
    /// caller can tear down the agent session of a tab it skipped. The check and
    /// the fold run under one lock, so a concurrent Stop cannot slip between them.
    pub fn session_lost_if_reconnecting(&self, session_id: &str, error: Option<String>) -> bool {
        let mut inner = self.lock();
        if !is_reconnecting(&inner, session_id) {
            return false;
        }
        apply_session_lost(&mut inner, session_id, error);
        true
    }

    /// [`connect_failed`](Self::connect_failed), applied only while the tab is
    /// `Reconnecting` (SM2-002, #4305): the agent's in-task reconnect loop gave up,
    /// which is news only for a tab still awaiting it. A user-stopped or already
    /// ended tab keeps its status. Returns whether the fold applied.
    pub fn connect_failed_if_reconnecting(&self, session_id: &str, error: Option<String>) -> bool {
        let mut inner = self.lock();
        if !is_reconnecting(&inner, session_id) {
            return false;
        }
        apply_connect_failed(&mut inner, session_id, error);
        // #4713: the give-up is final until the user acts. A late drop of the
        // hosted session must not refold the tab or arm the redrive.
        if inner.sessions.contains_key(session_id) {
            inner.agent_gave_up.insert(session_id.to_string());
        }
        true
    }

    /// Another desktop (or window) **took over** this tab's session (SM-003,
    /// single-attach). Folds the explicit [`SessionStatus::Evicted`] state with
    /// `error` as the human-readable "taken over by …" note. The session is alive
    /// elsewhere, so the re-attach id is **kept** (a Reclaim re-takes the same
    /// session) and the reconnect engine is reset to idle — the backend timer arms
    /// only on `Waiting`, so no redrive can start. `Evicted` is then sticky against
    /// every automatic fold (`connected` / `dropped` / `reconnect` /
    /// `agentTransportReconnecting` / `sessionLost` / `connectFailed`); only
    /// [`reclaimed`](Self::reclaimed), a fresh [`connect`](Self::connect), a user
    /// [`disconnect`](Self::disconnect) / [`cancel_reconnect`](Self::cancel_reconnect)
    /// or [`remove`](Self::remove) leave it. A no-op for an unknown/removed session
    /// (SM-006): an eviction only resolves a tab the store already tracks.
    pub fn evicted(&self, session_id: &str, error: Option<String>) {
        let mut inner = self.lock();
        inner.dirty.insert(session_id.to_string());
        if let Some(entry) = inner.sessions.get_mut(session_id) {
            entry.status = SessionStatus::Evicted;
            entry.agent_reconnect = false;
            entry.reconnect = INITIAL_RECONNECT_STATE;
            entry.end_reason = None;
            entry.error = error;
            entry.reconnect_error = None;
            entry.last_attempt_error = None;
            entry.waiting_for_device = None;
        }
    }

    /// The user **reclaimed** an evicted session (SM-003): the explicit takeover
    /// attach succeeded, so this tab controls the session again (and the other
    /// desktop is evicted in turn). Settles `Connected`. Only leaves the `Evicted`
    /// state — a no-op for any other status (a stale reclaim result for a tab the
    /// user meanwhile closed, disconnected or reconnected fresh must not resurrect
    /// it) and for an unknown session (SM-006).
    pub fn reclaimed(&self, session_id: &str) {
        let mut inner = self.lock();
        if !is_evicted(&inner, session_id) {
            return;
        }
        inner.dirty.insert(session_id.to_string());
        if let Some(entry) = inner.sessions.get_mut(session_id) {
            entry.status = SessionStatus::Connected;
            entry.agent_reconnect = false;
            entry.reconnect = INITIAL_RECONNECT_STATE;
            entry.end_reason = None;
            entry.error = None;
            entry.reconnect_error = None;
            entry.last_attempt_error = None;
            entry.waiting_for_device = None;
        }
    }

    /// `session.remove` — the session/tab is gone; drop it from the region.
    /// Idempotent: removing an unknown session is a no-op.
    pub fn remove(&self, session_id: &str) {
        let mut inner = self.lock();
        inner.dirty.insert(session_id.to_string());
        inner.sessions.remove(session_id);
        inner.agent_gave_up.remove(session_id);
        agent_reconnect::forget(&mut inner, session_id);
    }

    /// Drain the dirty-key set, serializing each touched session's current value
    /// (or `None` if it was removed) — the input to the region's incremental
    /// publish (PERF-006, rollout of #2878). O(number of touched sessions).
    ///
    /// Draining and serializing under the single store lock keeps the returned
    /// [`RegionDelta`] a consistent view of the touched entries at one instant. A
    /// serialization failure is treated as absence (matching [`Self::snapshot`],
    /// which likewise omits an entry it cannot serialize), so the region converges
    /// on the same result either way.
    pub fn drain_delta(&self) -> RegionDelta {
        drain_delta_of(&mut self.lock())
    }

    /// [`Self::drain_delta`] plus a whole-region [`Self::snapshot`], both taken
    /// under **one** store lock so no fold can land between them (#3780). The
    /// snapshot is therefore exactly the state the drained delta brings the
    /// region to — the ground truth the debug PERF-006 cross-check in
    /// [`crate::session_projection::projection`] compares against. A fresh
    /// `snapshot()` taken after the drain would also contain any fold that raced
    /// in afterwards (still dirty, published next), failing the check spuriously.
    pub fn drain_delta_with_snapshot(&self) -> (RegionDelta, Value) {
        let mut inner = self.lock();
        let delta = drain_delta_of(&mut inner);
        (delta, snapshot_of(&inner))
    }

    /// Read a session's current lifecycle (test / diagnostics helper).
    #[cfg(test)]
    pub fn get(&self, session_id: &str) -> Option<SessionLifecycle> {
        self.lock().sessions.get(session_id).cloned()
    }

    /// The current auto-reconnect loop state for a session, or `None` if the
    /// session is unknown. Read by the backend timer driver ([`crate::session_projection::timer`],
    /// #2203) to decide whether to arm a backoff timer (a `Waiting` phase) and
    /// for how long (`delay_ms`).
    pub fn reconnect_state(&self, session_id: &str) -> Option<ReconnectState> {
        self.lock().sessions.get(session_id).map(|s| s.reconnect)
    }

    /// The tab's current lifecycle status, or `None` if the session is unknown
    /// (never registered or already removed). Read by the agent-task recover
    /// resolve to guard the user-cancel race (SM-002): the agent transport
    /// reconnect leaves the reconnect engine `Idle` with the status `Reconnecting`
    /// (unlike the redrive's `Connecting` sub-phase), so the guard keys on the
    /// status rather than the engine phase. A tab the user Stopped mid-reconnect
    /// has already folded to `Disconnected` (`end_reason: User`) via
    /// [`cancel_reconnect`](Self::cancel_reconnect), so the recovered session must
    /// not silently flip it back to `Connected`.
    pub fn status(&self, session_id: &str) -> Option<SessionStatus> {
        self.lock().sessions.get(session_id).map(|s| s.status)
    }

    /// Replace the jitter source — test-only, for a deterministic backoff
    /// schedule.
    #[cfg(test)]
    pub fn set_rand_for_test(&self, rand: RandFn) {
        self.lock().rand = rand;
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        // Short critical sections only; a poisoned lock means another thread
        // panicked mid-mutation (a bug) — recover rather than cascade.
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// The whole-region view model of the locked store (see
/// [`SessionLifecycleStore::snapshot`]).
fn snapshot_of(inner: &Inner) -> Value {
    let mut map = Map::with_capacity(inner.sessions.len());
    for (id, lifecycle) in &inner.sessions {
        if let Ok(value) = serde_json::to_value(lifecycle) {
            map.insert(id.clone(), value);
        }
    }
    json!({ "sessions": Value::Object(map) })
}

/// Drain the locked store's dirty set into a [`RegionDelta`] (see
/// [`SessionLifecycleStore::drain_delta`]).
fn drain_delta_of(inner: &mut Inner) -> RegionDelta {
    let keys: Vec<String> = inner.dirty.drain().collect();
    let sessions = keys
        .into_iter()
        .map(|key| {
            let value = inner
                .sessions
                .get(&key)
                .and_then(|entry| serde_json::to_value(entry).ok());
            (key, value)
        })
        .collect();
    RegionDelta { sessions }
}

/// Whether a session is in the sticky [`SessionStatus::Evicted`] state (SM-003).
/// Whether the tab sits in a status the reconnect loop must never leave on its
/// own (#4459): `Disconnected(User)`, `AuthFailed`, `SessionLost`, or `Failed`
/// from an agent reconnect give-up (#4713).
fn ended_by_user_or_terminal(inner: &Inner, session_id: &str) -> bool {
    inner
        .sessions
        .get(session_id)
        .is_some_and(|s| match s.status {
            SessionStatus::Disconnected => s.end_reason == Some(EndReason::User),
            SessionStatus::AuthFailed | SessionStatus::SessionLost => true,
            SessionStatus::Failed => inner.agent_gave_up.contains(session_id),
            _ => false,
        })
}

/// Whether the tab is `Failed` because its agent's in-task reconnect gave up
/// (#4713) — sticky against every late drop fold until the user acts.
fn agent_gave_up(inner: &Inner, session_id: &str) -> bool {
    inner.agent_gave_up.contains(session_id)
        && inner
            .sessions
            .get(session_id)
            .is_some_and(|s| s.status == SessionStatus::Failed)
}

/// The `session.disconnect` transition on the locked store (see
/// [`SessionLifecycleStore::disconnect`]).
fn apply_disconnect(inner: &mut Inner, session_id: &str) {
    inner.dirty.insert(session_id.to_string());
    agent_reconnect::leave(inner, session_id);
    // No-op for an unknown/removed session (SM-006): a user disconnect only
    // fires for a live tab that already folded `connect`, so a late/duplicate
    // `disconnect` for a removed tab must not resurrect a phantom entry.
    if let Some(entry) = inner.sessions.get_mut(session_id) {
        entry.status = SessionStatus::Disconnected;
        entry.agent_reconnect = false;
        entry.reconnect = INITIAL_RECONNECT_STATE;
        entry.end_reason = Some(EndReason::User);
        entry.error = None;
        entry.reconnect_error = None;
        entry.last_attempt_error = None;
        entry.waiting_for_device = None;
        // The session is torn down; drop the re-attach id so the region never
        // advertises a dead backend session (#2457).
        entry.backend_session_id = None;
        entry.files_only = false;
    }
}

fn is_evicted(inner: &Inner, session_id: &str) -> bool {
    inner
        .sessions
        .get(session_id)
        .is_some_and(|s| s.status == SessionStatus::Evicted)
}

/// The `session.connectFailed` transition on the locked store (see
/// [`SessionLifecycleStore::connect_failed`]).
fn apply_connect_failed(inner: &mut Inner, session_id: &str, error: Option<String>) {
    // SM-003: an automatic failure fold (e.g. the agent transport giving up)
    // never overwrites Evicted — control belongs to the other desktop.
    if is_evicted(inner, session_id) {
        return;
    }
    inner.dirty.insert(session_id.to_string());
    agent_reconnect::leave(inner, session_id);
    // A plain connect failure is not an agent give-up (#4713); the agent
    // give-up fold re-marks the tab after this.
    inner.agent_gave_up.remove(session_id);
    // No-op for an unknown/removed session (SM-006): the initial connect always
    // folds `connect` first (`commands::session`), so a late `connectFailed`
    // for a tab the user already closed must not resurrect a phantom entry.
    if let Some(entry) = inner.sessions.get_mut(session_id) {
        entry.status = SessionStatus::Failed;
        entry.agent_reconnect = false;
        entry.reconnect = INITIAL_RECONNECT_STATE;
        entry.end_reason = Some(EndReason::Error);
        entry.error = error;
        entry.reconnect_error = None;
        entry.last_attempt_error = None;
        entry.waiting_for_device = None;
        // The connect never established a session; nothing to re-attach to (#2457).
        entry.backend_session_id = None;
    }
}

/// The `session.sessionLost` transition on the locked store (see
/// [`SessionLifecycleStore::session_lost`]).
fn apply_session_lost(inner: &mut Inner, session_id: &str, error: Option<String>) {
    // SM-003: an evicted session is alive (held by another desktop), so a
    // "not recovered here" resolve must not relabel it as lost.
    if is_evicted(inner, session_id) {
        return;
    }
    inner.dirty.insert(session_id.to_string());
    agent_reconnect::leave(inner, session_id);
    // No-op for an unknown/removed session (SM-006): a late fold arriving after
    // the user closed the tab must not resurrect a phantom entry. The status
    // guard lives in `session_lost_if_reconnecting` (agent recovery) and in the
    // redrive's own `still_connecting` check.
    if let Some(entry) = inner.sessions.get_mut(session_id) {
        entry.status = SessionStatus::SessionLost;
        entry.agent_reconnect = false;
        entry.reconnect = INITIAL_RECONNECT_STATE;
        entry.end_reason = Some(EndReason::Unexpected);
        entry.error = error;
        entry.reconnect_error = None;
        entry.last_attempt_error = None;
        entry.waiting_for_device = None;
        // The live agent session could not be recovered; there is no backend
        // session to re-attach to (#2512).
        entry.backend_session_id = None;
    }
}

/// Whether a session is `Reconnecting` — awaiting an agent recovery (SM2-002).
fn is_reconnecting(inner: &Inner, session_id: &str) -> bool {
    inner
        .sessions
        .get(session_id)
        .is_some_and(|s| s.status == SessionStatus::Reconnecting)
}

/// Whether the desktop's own reconnect loop runs for a session: it is
/// `Reconnecting` with a backoff window waiting or an attempt in flight. An agent
/// transport break is `Reconnecting` with an idle loop (#2556) and does not count.
fn reconnect_loop_running(inner: &Inner, session_id: &str) -> bool {
    is_reconnecting(inner, session_id)
        && matches!(
            reconnect_of(inner, session_id).phase,
            ReconnectPhase::Waiting | ReconnectPhase::Connecting
        )
}

/// The current reconnect-engine state for a session, or `Idle` when unknown.
fn reconnect_of(inner: &Inner, session_id: &str) -> ReconnectState {
    inner
        .sessions
        .get(session_id)
        .map(|s| s.reconnect)
        .unwrap_or(INITIAL_RECONNECT_STATE)
}

mod agent_reconnect;

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;
