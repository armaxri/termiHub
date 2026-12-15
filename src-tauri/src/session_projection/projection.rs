//! Session-lifecycle projection: the shared `session-lifecycle` region and the
//! `session.*` intents (#2152, part of #2139).
//!
//! Exposes the authoritative [`SessionLifecycleStore`] as one versioned,
//! multi-subscriber projection region and turns the lifecycle transitions the
//! frontend currently drives into [`Intent`]s — mirroring the SSH-tunnels pilot
//! ([`crate::tunnel::projection`]), the reference registration pattern for the
//! substrate ([`crate::projection`]).
//!
//! # The `session-lifecycle` region
//!
//! **Shared** (Open Design Decision #4: infrastructure domains are shared) across
//! the windows of **this desktop**: a transition projects to every subscribed
//! window. It is keyed by the per-desktop tab id, so it is deliberately *not* a
//! cross-desktop view of a daemon session — across desktops the contract is
//! **single-attach**: the desktop that loses control folds the explicit
//! `evicted` state ([`fold_agent_session_evicted`]) instead of converging on the
//! other desktop's status. The view model:
//!
//! ```json
//! { "sessions": { "<sessionId>": SessionLifecycle, ... } }
//! ```
//!
//! # Intents
//!
//! | kind                        | payload                     | effect                                        |
//! | --------------------------- | --------------------------- | --------------------------------------------- |
//! | `session.connect`           | `{ sessionId }`             | begin an initial connect (→ connecting)        |
//! | `session.connected`         | `{ sessionId }`             | a connect/reconnect attempt succeeded (→ live) |
//! | `session.connectFailed`     | `{ sessionId, error? }`     | initial connect errored (→ failed)             |
//! | `session.disconnect`        | `{ sessionId }`             | user-initiated graceful disconnect             |
//! | `session.dropped`           | `{ sessionId, error? }`     | unexpected link drop (→ disconnected)          |
//! | `session.reconnect`         | `{ sessionId }`             | begin/restart the auto-reconnect loop          |
//! | `session.reconnectAttempt`  | `{ sessionId }`             | backoff timer fired; start an attempt          |
//! | `session.reconnectFailed`   | `{ sessionId, error? }`     | the attempt failed (back off or give up)       |
//! | `session.cancelReconnect`   | `{ sessionId }`             | user stopped the retry loop                    |
//! | `session.reconnectTrigger`  | `{ sessionId, error? }`     | record/clear the reconnect-trigger cause       |
//! | `session.exited`            | `{ sessionId, reason, code?, endCause? }` | record the exit cause (and the link's end cause, #5831); a *clean* exit also folds status → disconnected (#2637) |
//! | `session.reconnectNow`      | `{ sessionId }`             | Retry now: run the waiting attempt at once (#5831) |
//! | `session.remove`            | `{ sessionId }`             | session/tab gone; drop it from the region      |
//!
//! The single-attach `evicted` fold ([`fold_agent_session_evicted`]) and its explicit
//! Reclaim resolve ([`fold_agent_session_reclaimed`]) are likewise folded at the
//! backend source, not client intents: the eviction arrives as the agent's
//! `connection.evicted` notification and the Reclaim runs the takeover attach in
//! the `reclaim_session` command.
//!
//! The transient agent-transport-break reconnecting fold is **not** a client
//! intent: `agent_io_task` folds it at the backend source via
//! [`fold_agent_transport_reconnecting`] / [`fold_agent_session_recovered`] (#2556).
//!
//! # Authoritative
//!
//! Registered, fully served, and driving the live UI: the frontend subscribes to
//! `session-lifecycle` and dispatches `session.*` (the former `appStore`
//! lifecycle reducers were removed, #2283). Per the substrate contract the result
//! of an intent is never returned inline — it always arrives as a projection diff
//! on the `session-lifecycle` region.

use std::sync::Arc;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use termihub_core::connection::SessionEndCause;
use termihub_core::reconnect_backoff::ReconnectPhase;

use crate::agents_projection::projection::fold_agent_transition;
use crate::commands::projection::ProjectionState;
use crate::projection::{
    compute_ops, optional_str, perf006_divergence, pick_keys, report_perf006_divergence,
    required_str, splice_subtrees, subtree_map, DiffOp, HandlerRegistry, Intent, ProducedRegion,
    Projector,
};
use crate::session::manager::SessionManager;
use crate::session_projection::store::{
    RegionDelta, SessionLifecycleStore, TerminalExit, TerminalExitReason,
};
use crate::session_projection::timer::ReconnectTimerDriver;

/// The projection region id for the session-lifecycle domain (shared, per Open
/// Design Decision #4).
pub const SESSION_LIFECYCLE_REGION: &str = "session-lifecycle";

/// Publish the `session-lifecycle` region from the store, fanning a diff out to
/// every subscriber and returning the advanced region for the intent ack (empty
/// when the view did not change).
///
/// # Incremental publish (rollout of #2878)
///
/// The region view is `{ "sessions": { <sessionId>: SessionLifecycle } }`. The
/// naive path re-serialized **all** sessions and diffed the whole tree on every
/// fold — O(region) per fold, hence O(N²) over a per-session stream. Instead the
/// store hands us only the sessions it touched
/// ([`SessionLifecycleStore::drain_delta`]); we diff just those against the held
/// view and splice them in place, bounding the cost to O(size of the change).
///
/// The emitted diff is **byte-identical** to the whole-region diff — see
/// [`apply_session_delta`] for why — so no subscriber can tell the two apart.
///
/// # Ordering under concurrent folds (#3780)
///
/// Folds and publishes run on many threads (intent routes, the reconnect timer,
/// `agent_io_task`, `create_connection`, ...). The delta is therefore drained
/// **inside** the region lock, in the same critical section as the splice and
/// the fan-out. Draining it before taking the region lock let a racing
/// fold-and-publish splice a *newer* value first, after which this publish
/// spliced its older, already-drained value over it — leaving every subscriber
/// stale (e.g. a tab stuck in `connecting` after the store said `connected`)
/// with nothing left dirty to heal it. Under the region lock, drains are
/// applied in the same order they are taken, so the region always equals the
/// store as of the latest drain; a fold landing after our drain stays dirty and
/// is carried by the next publish (its own folder always publishes after it).
pub fn publish_sessions(
    projector: &Projector,
    store: &SessionLifecycleStore,
) -> Vec<ProducedRegion> {
    let mut divergence = None;
    let published = projector.publish_delta(SESSION_LIFECYCLE_REGION, |view| {
        // Debug builds also take the whole-region snapshot atomically with the
        // drain, as the ground truth for the cross-check.
        let (delta, truth) = if cfg!(debug_assertions) {
            let (delta, truth) = store.drain_delta_with_snapshot();
            (delta, Some(truth))
        } else {
            (store.drain_delta(), None)
        };
        #[cfg(test)]
        publish_hook::fire_after_drain();
        let (ops, diverged) =
            apply_session_delta(view, &delta, truth.as_ref(), || store.snapshot());
        divergence = diverged;
        ops
    });
    // Reported only after `publish_delta` returned: the (resynced) frame has
    // already been fanned out and the region lock released.
    if let Some(reason) = divergence {
        report_perf006_divergence(SESSION_LIFECYCLE_REGION, &reason);
    }
    match published {
        Some(version) => vec![ProducedRegion {
            region: SESSION_LIFECYCLE_REGION.to_string(),
            version,
        }],
        None => Vec::new(),
    }
}

/// Compute the RFC-6902 ops for a drained [`RegionDelta`] and splice its new
/// subtrees into the held region `view` in place — the incremental core of
/// [`publish_sessions`] (rollout of #2878). Returns the ops to fan out
/// and, if the cross-check failed, why.
///
/// ## Why the reduced diff is byte-identical to the whole-region diff
///
/// `json_patch::diff` has two properties this relies on: (1) object keys are
/// visited in **sorted** order (`serde_json` maps are `BTreeMap`s — no
/// `preserve_order`), and (2) each key's sub-diff depends **only** on that key's
/// old/new subtrees. So restricting both sides of the diff to just the touched
/// keys yields exactly the same ops — same paths, same values, same order — that
/// diffing the whole region would: the untouched keys produce no ops and, being
/// visited in the same sorted positions, never reorder the touched ones. The
/// top-level `{ sessions }` wrapper is preserved on both reduced sides so its own
/// ordering (and absence of spurious top-level ops) matches too.
///
/// ## The cross-check
///
/// When `truth` is given (debug builds: the whole-region snapshot taken under
/// the same store lock as the drain, so it is exactly the state this delta
/// brings the region to), the incremental result is cross-checked against it:
/// the ops must equal the whole-region diff and the spliced view must equal
/// `truth`. Any mismatch is a dirty-tracking / ordering bug. It is reported, and
/// the publish **resyncs** — the view is replaced by `truth` and the emitted ops
/// become the whole-region diff — so subscribers stay correct and no frame is
/// dropped. `snapshot` is only called for the unseeded-view fallback when no
/// `truth` is at hand.
fn apply_session_delta(
    view: &mut Value,
    delta: &RegionDelta,
    truth: Option<&Value>,
    snapshot: impl FnOnce() -> Value,
) -> (Vec<DiffOp>, Option<String>) {
    // Fallback: an unseeded / unexpected view shape (e.g. the region was never
    // seeded with the empty-store baseline) → the original whole-region path,
    // byte-for-byte. Production always seeds the region in `lib.rs::setup()`.
    if !view.get("sessions").is_some_and(Value::is_object) {
        let full = truth.cloned().unwrap_or_else(snapshot);
        let ops = compute_ops(view, &full);
        *view = full;
        return (ops, None);
    }

    let old_full = truth.map(|_| view.clone());

    let reduced_old = json!({ "sessions": pick_keys(view.get("sessions"), &delta.sessions) });
    let reduced_new = json!({ "sessions": subtree_map(&delta.sessions) });
    let ops = compute_ops(&reduced_old, &reduced_new);

    splice_subtrees(view, "sessions", &delta.sessions);

    if let (Some(truth), Some(old_full)) = (truth, old_full) {
        if let Some(reason) = perf006_divergence(&ops, &old_full, view, truth) {
            *view = truth.clone();
            return (compute_ops(&old_full, truth), Some(reason));
        }
    }

    (ops, None)
}

/// Fold a session-lifecycle transition into the managed [`SessionLifecycleStore`]
/// **server-side** and fan the resulting `session-lifecycle` region diff out to
/// every subscriber (#2431, prerequisite for #2205).
///
/// This is the server-authority counterpart to [`register_session_intents`]: the
/// same store transitions the frontend currently mirrors via `session.*` intents
/// are applied here **at the source** — the instant a backend lifecycle source
/// (`create_connection`, and later the `terminal-exit` / `close_session` paths)
/// observes a transition — so the store is fed server-side, addressed by the
/// **frontend tab id** the region is keyed by (resolved through the
/// [`SessionManager`](crate::session::manager::SessionManager) identity bridge,
/// #2431). It is **additive**: the frontend `session.*` mirror stays in place, so
/// this changes no user-facing behavior — the coarse status field it writes is not
/// yet rendered from the region (that inversion is #2205). The `apply` closure
/// must therefore only drive transitions that **converge** with the client's
/// same-event dispatch (e.g. the initial connect's `connect` / `connected`), never
/// one the client would resolve differently for the same event.
///
/// Best-effort and non-fatal: if the store or the projection state is not managed
/// (e.g. a headless unit-test app that never ran `setup()`), the fold is skipped
/// rather than erroring — the client mirror still drives the region. The `apply`
/// closure runs to completion synchronously before the publish, so the store lock
/// is never held across an await.
pub fn fold_session_transition<R: tauri::Runtime>(
    app_handle: &AppHandle<R>,
    apply: impl FnOnce(&SessionLifecycleStore),
) {
    let Some(store) = app_handle.try_state::<Arc<SessionLifecycleStore>>() else {
        return;
    };
    apply(store.inner().as_ref());
    if let Some(projection) = app_handle.try_state::<ProjectionState>() {
        publish_sessions(&projection.projector, store.inner().as_ref());
    }
}

/// Reconcile the backend reconnect timer after a server-side fold, generic over
/// the runtime so the `agent_io_task` source (production `Wry`) and the headless
/// tests (`MockRuntime`) share it. Off-path no-op when the driver is not managed,
/// matching the intent routes' [`sync_timer`].
fn sync_timer_generic<R: tauri::Runtime>(app_handle: &AppHandle<R>, session_id: &str) {
    if let Some(driver) = app_handle.try_state::<Arc<ReconnectTimerDriver>>() {
        (*driver).sync(session_id);
    }
}

/// Fold a hosted agent session's `session-lifecycle` region entry to `Reconnecting`
/// at the **backend source** on a transient agent-transport break (#2556) — the
/// server-authoritative move of the enter fold #2555 introduced via a client
/// mirror.
///
/// Status-only and loop-**idle**: [`SessionLifecycleStore::agent_transport_reconnecting`]
/// leaves the reconnect engine `Idle`, so the subsequent timer reconcile *cancels*
/// any pending redrive and never arms one. That is the invariant: the in-task
/// `agent_io_task::reconnect_agent` loop is the single owner of a transient break,
/// so the backend redrive must never double-drive the transport it is already
/// re-establishing. The live session survives in place, so its re-attach id is kept
/// (see the store method). Resolved by [`fold_agent_session_recovered`] on in-place
/// recovery, or the frontend's gone/fully-failed resolver otherwise (pending the
/// view-state migration, #2139). A tab that already ended is left alone.
pub fn fold_agent_transport_reconnecting<R: tauri::Runtime>(
    app_handle: &AppHandle<R>,
    tab_id: &str,
    error: Option<&str>,
) {
    fold_session_transition(app_handle, |store| {
        store.agent_transport_reconnecting(tab_id, error.map(str::to_string));
    });
    sync_timer_generic(app_handle, tab_id);
}

/// Fold a hosted agent session's region entry back to `Connected` at the backend
/// source when the agent recovered its live session **in place** after a transient
/// transport break (#2556). The twin resolve of [`fold_agent_transport_reconnecting`]:
/// with the region the sole reconnecting source (#2205 PR-B), folding `Connected`
/// is what lets the tab's output resume. Loop-idle, so the timer reconcile stays a
/// cancel — no redrive is armed.
pub fn fold_agent_session_recovered<R: tauri::Runtime>(app_handle: &AppHandle<R>, tab_id: &str) {
    fold_session_transition(app_handle, |store| store.connected(tab_id));
    sync_timer_generic(app_handle, tab_id);
}

/// The gone-session resolve of [`fold_agent_transport_reconnecting`], folded at the
/// **backend source** (`agent_io_task`) when the agent recovered its transport on a
/// transient break but a hosted session did **not** come back — its
/// `remote_session_id` is absent from the agent's post-reconnect `connection.list`
/// (#2564). The twin of [`fold_agent_session_recovered`] for the not-recovered
/// branch: instead of leaving the region stuck `Reconnecting` for the frontend to
/// resolve, the backend folds the terminal [`SessionStatus::SessionLost`](crate::session_projection::store::SessionStatus::SessionLost)
/// state directly — the same authority the "Session lost" overlay reads from the
/// region (#2512), with no `appStore` twin.
///
/// Loop-idle ([`SessionLifecycleStore::session_lost`](crate::session_projection::store::SessionLifecycleStore::session_lost)
/// resets the reconnect engine to idle), so the subsequent timer reconcile is a
/// *cancel* — no redrive is armed for a definitively-lost session. The re-attach id
/// is cleared by the store method (the live agent session is gone). The message
/// matches the backend-redrive session-lost fold ([`crate::session_projection::redrive`])
/// so both gone-session paths surface identical wording.
///
/// Applies only to a tab still `Reconnecting` (#4305) and returns whether
/// it did: a tab the user stopped or that already ended keeps its status.
pub fn fold_agent_session_lost<R: tauri::Runtime>(app_handle: &AppHandle<R>, tab_id: &str) -> bool {
    fold_session_lost_if_reconnecting(
        app_handle,
        tab_id,
        "the live agent session could not be recovered",
    )
}

/// Fold `SessionLost` with `message` for a tab still `Reconnecting`, then reconcile
/// the timer. Returns whether the fold applied (#4305).
fn fold_session_lost_if_reconnecting<R: tauri::Runtime>(
    app_handle: &AppHandle<R>,
    tab_id: &str,
    message: &str,
) -> bool {
    let mut applied = false;
    fold_session_transition(app_handle, |store| {
        applied = store.session_lost_if_reconnecting(tab_id, Some(message.to_string()));
    });
    sync_timer_generic(app_handle, tab_id);
    applied
}

/// The **unconfirmed-session** resolve of [`fold_agent_transport_reconnecting`], folded
/// at the **backend source** (`agent_io_task`) when the agent re-established its transport
/// on a transient break but the post-reconnect `connection.list` never answered within the
/// bounded retry budget — so which hosted sessions survived cannot be confirmed.
///
/// Without this, the `connection.list == None` branch left every hosted tab stuck in
/// `Reconnecting` with the reconnect loop `Idle`: the backend timer arms only on a
/// `Waiting` phase, so nothing armed a timer and no task drove the machine — a genuine
/// no-exit "Reconnecting… forever" state escapable only by a manual Stop. The transport is
/// back but the session cannot be confirmed, so — like [`fold_agent_session_lost`] — the
/// backend settles the terminal [`SessionStatus::SessionLost`](crate::session_projection::store::SessionStatus::SessionLost)
/// state, giving the user an honest, actionable failure (the "session lost" overlay with a
/// manual "start new shell") instead of a silent perpetual spinner.
///
/// A distinct message from [`fold_agent_session_lost`] so the two causes stay
/// distinguishable in diagnostics: a confirmed-gone session vs one that could not be
/// confirmed at all. Loop-idle (`session_lost` resets the reconnect engine to idle and
/// clears the re-attach id), so the subsequent timer reconcile is a *cancel* — no redrive
/// is armed for the settled session.
///
/// Applies only to a tab still `Reconnecting` (#4305) and returns whether
/// it did, like [`fold_agent_session_lost`].
pub fn fold_agent_session_unconfirmed<R: tauri::Runtime>(
    app_handle: &AppHandle<R>,
    tab_id: &str,
) -> bool {
    fold_session_lost_if_reconnecting(
        app_handle,
        tab_id,
        "the agent session could not be confirmed after reconnect",
    )
}

/// The fully-failed resolve of [`fold_agent_transport_reconnecting`], folded at the
/// **backend source** (`agent_io_task`) when the agent's own in-task reconnect loop
/// exhausted its budget and the transport could **not** be re-established — the agent
/// transitions to `disconnected` (#2612/#2564). The fully-failed twin of
/// [`fold_agent_session_recovered`] (survived in place) and [`fold_agent_session_lost`]
/// (transport back, session gone): instead of leaving the region stuck `Reconnecting`
/// for the frontend `TerminalView` `disconnected` handler to resolve, the backend folds
/// the terminal [`SessionStatus::Failed`](crate::session_projection::store::SessionStatus::Failed)
/// state directly with the reconnect error — the same authority the "Reconnect failed"
/// overlay reads from the region (#2205 PR-B), with no `appStore` twin.
///
/// Reuses the `session.connectFailed` store transition
/// ([`SessionLifecycleStore::connect_failed`](crate::session_projection::store::SessionLifecycleStore::connect_failed))
/// so the folded region entry is byte-identical to the state the frontend
/// `setTerminalDisconnectWithError` intent mirror would have produced — except the old
/// mirror was a **no-op while the region read `reconnecting`** (the enter fold left it
/// there), so the region never actually left `Reconnecting` and only the per-client
/// `terminalDisconnectErrors` slice carried the error. Moving the fold to the source is
/// what lets the overlay surface the failure straight from the region.
///
/// Loop-idle (`connect_failed` resets the reconnect engine to idle and clears the
/// re-attach id), so the subsequent timer reconcile is a *cancel* — no redrive is armed
/// for a definitively-failed session.
///
/// Applies only to a tab still `Reconnecting` (#4305): a tab the user
/// stopped during the break, or one that already ended, keeps its status.
pub fn fold_agent_reconnect_failed<R: tauri::Runtime>(
    app_handle: &AppHandle<R>,
    tab_id: &str,
    error: Option<&str>,
) {
    fold_session_transition(app_handle, |store| {
        store.connect_failed_if_reconnecting(tab_id, error.map(str::to_string));
    });
    sync_timer_generic(app_handle, tab_id);
}

/// End a hosted agent session's region entry at the **backend source** because
/// the user disconnected or shut its agent down (#4459): fold the user
/// `Disconnected(User)` state, reconcile the timer (cancelling any armed
/// redrive) and scrub the tab's retained request, so nothing can reconnect it —
/// the agent's transport config is gone. Folded once for every window, before
/// the `agent-state-change` "disconnected" event is emitted.
///
/// Applies only to a live tab ([`SessionLifecycleStore::disconnect_if_live`]) and
/// returns whether it did, so a tab that ended earlier is not reported as just
/// ended. The retained request is scrubbed either way.
pub fn fold_agent_session_user_ended<R: tauri::Runtime>(
    app_handle: &AppHandle<R>,
    tab_id: &str,
) -> bool {
    let mut applied = false;
    fold_session_transition(app_handle, |store| {
        applied = store.disconnect_if_live(tab_id);
    });
    sync_timer_generic(app_handle, tab_id);
    if let Some(manager) = app_handle.try_state::<SessionManager>() {
        // The user Disconnect detaches the session; the tab's Reconnect resumes
        // it (#5953). Remember which one before the request is scrubbed.
        manager.park_user_ended_agent_session(tab_id);
        manager.clear_retained_request_with_agent_scrub(tab_id);
    }
    applied
}

/// Human-readable "why" note carried on an evicted tab's region entry.
pub const EVICTED_BY_OTHER_DESKTOP: &str = "This session was taken over by another desktop.";

/// Human-readable note for a tab whose implicit (plain) re-attach was refused
/// because another desktop holds the session (#3404). Same `Evicted`
/// state and Reclaim as a takeover; only the wording differs.
pub const EVICTED_HELD_BY_OTHER_DESKTOP: &str =
    "This session is in use on another desktop. Reclaim it to take over.";

/// Fold a hosted agent session's region entry to the explicit
/// [`SessionStatus::Evicted`](crate::session_projection::store::SessionStatus::Evicted)
/// state at the **backend source** when the agent reports `connection.evicted`
/// (single-attach): another desktop took the session over. Loop-idle, so
/// the timer reconcile is a *cancel* — nothing auto-reconnects (which would re-take
/// control and ping-pong ownership); the tab waits for an explicit Reclaim.
pub fn fold_agent_session_evicted<R: tauri::Runtime>(app_handle: &AppHandle<R>, tab_id: &str) {
    fold_session_transition(app_handle, |store| {
        store.evicted(tab_id, Some(EVICTED_BY_OTHER_DESKTOP.to_string()));
    });
    sync_timer_generic(app_handle, tab_id);
}

/// Fold a tab whose **implicit** plain re-attach was refused because another
/// desktop holds the session (#3404) to the explicit
/// [`SessionStatus::Evicted`](crate::session_projection::store::SessionStatus::Evicted)
/// state, publishing `backend_session_id` (the desktop entry registered for the
/// refused re-attach) so the frontend binds terminal I/O to it and an explicit
/// Reclaim resumes output there. Loop-idle — nothing retries.
///
/// `ensure_entry` first folds a fresh `connect` when the region has no entry for
/// the tab yet (a persistent-session tab re-attached through
/// `attach_persistent_tab` never folded one), so the eviction is not dropped as
/// an unknown session.
pub fn fold_agent_session_held_by_peer<R: tauri::Runtime>(
    app_handle: &AppHandle<R>,
    tab_id: &str,
    backend_session_id: Option<String>,
    ensure_entry: bool,
) {
    fold_session_transition(app_handle, |store| {
        if ensure_entry && store.status(tab_id).is_none() {
            store.connect(tab_id);
        }
        store.evicted(tab_id, Some(EVICTED_HELD_BY_OTHER_DESKTOP.to_string()));
        if backend_session_id.is_some() {
            store.set_backend_session_id(tab_id, backend_session_id.clone());
        }
    });
    sync_timer_generic(app_handle, tab_id);
}

/// Resolve an evicted tab back to `Connected` after the user's explicit Reclaim
/// takeover attach succeeded. A no-op unless the tab is still `Evicted`.
pub fn fold_agent_session_reclaimed<R: tauri::Runtime>(app_handle: &AppHandle<R>, tab_id: &str) {
    fold_session_transition(app_handle, |store| store.reclaimed(tab_id));
    sync_timer_generic(app_handle, tab_id);
}

/// Fold one step of a hosted session's **agent-side** reconnect loop (#5396) at
/// the backend source: an agent-hosted serial session reopening its port in
/// place. See [`SessionLifecycleStore::agent_session_reconnect`]. The timer
/// reconcile after it never arms a redrive for an agent-driven loop.
pub fn fold_agent_session_reconnect<R: tauri::Runtime>(
    app_handle: &AppHandle<R>,
    tab_id: &str,
    seq: u64,
    status: &termihub_core::protocol::methods::SessionReconnectStatus,
) {
    fold_session_transition(app_handle, |store| {
        store.agent_session_reconnect(tab_id, seq, status);
    });
    sync_timer_generic(app_handle, tab_id);
}

/// Register the `session.*` intents on a handler registry.
///
/// Each route resolves the managed [`SessionLifecycleStore`] lazily (so it
/// rejects gracefully rather than panicking if the store is somehow absent),
/// applies the transition, publishes the shared region, and then reconciles the
/// backend reconnect timer for that session ([`sync_timer`]). All transitions
/// are pure/fast map edits, so they run inline on the dispatcher's single writer.
pub fn register_session_intents(registry: &mut HandlerRegistry, app_handle: AppHandle) {
    let handle = app_handle.clone();
    registry.route("session.connect", move |intent, projector| {
        let store = store_of(&handle)?;
        let id = required_str(intent, "sessionId")?;
        store.connect(&id);
        let produced = publish_sessions(projector, &store);
        sync_timer(&handle, &id);
        Ok(produced)
    });

    let handle = app_handle.clone();
    registry.route("session.connected", move |intent, projector| {
        let store = store_of(&handle)?;
        let id = required_str(intent, "sessionId")?;
        store.connected(&id);
        let produced = publish_sessions(projector, &store);
        sync_timer(&handle, &id);
        Ok(produced)
    });

    let handle = app_handle.clone();
    registry.route("session.connectFailed", move |intent, projector| {
        let store = store_of(&handle)?;
        let id = required_str(intent, "sessionId")?;
        store.connect_failed(&id, optional_str(intent, "error"));
        let produced = publish_sessions(projector, &store);
        sync_timer(&handle, &id);
        Ok(produced)
    });

    let handle = app_handle.clone();
    registry.route("session.disconnect", move |intent, projector| {
        let store = store_of(&handle)?;
        let id = required_str(intent, "sessionId")?;
        store.disconnect(&id);
        let produced = publish_sessions(projector, &store);
        sync_timer(&handle, &id);
        // A graceful user disconnect ends the session; scrub its retained request
        // so no resolved secret lingers (#2454 Model A mitigation).
        clear_retained_request(&handle, &id);
        Ok(produced)
    });

    let handle = app_handle.clone();
    registry.route("session.dropped", move |intent, projector| {
        let store = store_of(&handle)?;
        let id = required_str(intent, "sessionId")?;
        store.dropped(&id, optional_str(intent, "error"));
        let produced = publish_sessions(projector, &store);
        sync_timer(&handle, &id);
        // A `session.dropped` is a terminal, **non-loop** drop: the tab did not
        // arm the resilient-reconnect loop (a resilient drop folds
        // `session.reconnect` instead, which keeps the request for the redrive).
        // So the session is neither active nor reconnecting — scrub its retained
        // request so no resolved secret outlives it (#2454 Model A mitigation).
        // A no-op today (only resilient *direct* tabs retain, and they never fold
        // `dropped`), but the mandatory scrub point once #2455 lets resilient
        // **agent** tabs retain: an agent-tab drop mirrors `session.dropped`, so
        // without this the agent request's resolved secret would outlive the
        // session and regress Model A's guarantee.
        clear_retained_request(&handle, &id);
        Ok(produced)
    });

    let handle = app_handle.clone();
    registry.route("session.reconnect", move |intent, projector| {
        let store = store_of(&handle)?;
        let id = required_str(intent, "sessionId")?;
        store.reconnect(&id);
        let produced = publish_sessions(projector, &store);
        sync_timer(&handle, &id);
        Ok(produced)
    });

    let handle = app_handle.clone();
    registry.route("session.reconnectAttempt", move |intent, projector| {
        let store = store_of(&handle)?;
        let id = required_str(intent, "sessionId")?;
        store.reconnect_attempt(&id);
        let produced = publish_sessions(projector, &store);
        sync_timer(&handle, &id);
        Ok(produced)
    });

    let handle = app_handle.clone();
    registry.route("session.reconnectFailed", move |intent, projector| {
        let store = store_of(&handle)?;
        let id = required_str(intent, "sessionId")?;
        store.reconnect_failed(&id, optional_str(intent, "error"));
        let produced = publish_sessions(projector, &store);
        sync_timer(&handle, &id);
        // If this failure exhausted the loop (give-up → Failed), the tab is no
        // longer reconnecting: scrub its retained request (#2454 Model A
        // mitigation). A failure that only backs off keeps it for the next
        // attempt.
        if store.reconnect_state(&id).map(|s| s.phase) == Some(ReconnectPhase::Gaveup) {
            clear_retained_request(&handle, &id);
        }
        Ok(produced)
    });

    let handle = app_handle.clone();
    registry.route("session.cancelReconnect", move |intent, projector| {
        let store = store_of(&handle)?;
        let id = required_str(intent, "sessionId")?;
        // A loop running on the agent (#5396) stops only when its session
        // closes: read the session before the cancel drops its id.
        let agent_session = store.agent_reconnect_session(&id);
        store.cancel_reconnect(&id);
        let produced = publish_sessions(projector, &store);
        sync_timer(&handle, &id);
        if let Some(backend_session_id) = agent_session {
            close_agent_reconnecting_session(&handle, backend_session_id);
        }
        // The user stopped the loop: scrub the retained request (#2454 Model A
        // mitigation) — the session is no longer active or reconnecting.
        clear_retained_request(&handle, &id);
        Ok(produced)
    });

    let handle = app_handle.clone();
    registry.route("session.reconnectNow", move |intent, _projector| {
        let id = required_str(intent, "sessionId")?;
        // Retry now (#5831): collapse the waiting backoff window. The attempt
        // itself runs on the timer's task — it advances the store and
        // publishes — so this route publishes nothing of its own.
        if let Some(driver) = handle.try_state::<Arc<ReconnectTimerDriver>>() {
            (*driver).retry_now(&id);
        }
        Ok(Vec::new())
    });

    let handle = app_handle.clone();
    registry.route("session.reconnectTrigger", move |intent, projector| {
        let store = store_of(&handle)?;
        let id = required_str(intent, "sessionId")?;
        store.set_reconnect_trigger(&id, optional_str(intent, "error"));
        Ok(publish_sessions(projector, &store))
    });

    let handle = app_handle.clone();
    registry.route("session.exited", move |intent, projector| {
        let store = store_of(&handle)?;
        let id = required_str(intent, "sessionId")?;
        let exit = required_exit(intent)?;
        let clean = exit.reason == TerminalExitReason::Clean;
        store.set_exit(&id, Some(exit));
        store.set_end_cause(&id, optional_end_cause(intent));
        let produced = publish_sessions(projector, &store);
        // A dropped / killed exit is a pure metadata write (like
        // `session.reconnectTrigger`): its status is folded by the accompanying
        // `session.dropped` / `session.disconnect` intent, which already synced the
        // timer, so nothing to reconcile here. A *clean* exit folds the coarse
        // status to `Disconnected` (#2637), resetting the reconnect loop to idle —
        // reconcile the backend timer so any armed backoff window is torn down.
        if clean {
            sync_timer(&handle, &id);
        }
        Ok(produced)
    });

    let handle = app_handle;
    registry.route("session.remove", move |intent, projector| {
        let store = store_of(&handle)?;
        let id = required_str(intent, "sessionId")?;
        store.remove(&id);
        let produced = publish_sessions(projector, &store);
        sync_timer(&handle, &id);
        // The tab/session is gone: scrub any retained request (#2454 Model A
        // mitigation).
        clear_retained_request(&handle, &id);
        Ok(produced)
    });
}

/// Close the agent session of a tab whose agent-side reconnect the user stopped
/// (#5396), so the agent stops reopening its port. Off-path when the session
/// manager is not managed.
///
/// A close the agent confirmed also drops the session from the agent's list in
/// the agents region (#7622), as the sidebar's Stop session does: nothing else
/// asks the agent for its list again, so the ended session would otherwise stay
/// under "Active sessions" while its tab says "Session ended".
pub(crate) fn close_agent_reconnecting_session<R: tauri::Runtime>(
    app_handle: &AppHandle<R>,
    backend_session_id: String,
) {
    let Some(manager) = app_handle.try_state::<SessionManager>() else {
        return;
    };
    let manager = (*manager).clone();
    let handle = app_handle.clone();
    // Not app-owned (#3105): a one-shot close for a single user Stop.
    tauri::async_runtime::spawn(async move {
        let route = manager.agent_route_of_session(&backend_session_id).await;
        match manager.close_session(&backend_session_id).await {
            Ok(()) => {
                if let Some((agent_id, remote_session_id)) = route {
                    fold_agent_transition(&handle, |store| {
                        store.remove_session(&agent_id, &remote_session_id);
                    });
                }
            }
            Err(e) => tracing::warn!("closing a stopped agent reconnect failed: {e}"),
        }
    });
}

/// Drop + zeroize the retained connection request for a tab (#2454, retention
/// Model A), when the `SessionManager` is managed. Called from the lifecycle
/// routes that end a session's reconnect loop — give-up, user-cancel, graceful
/// disconnect, remove — so no resolved secret outlives an active/reconnecting
/// session. `tab_id` is the region key (the intent's `sessionId`, which the
/// bridge keys by tab id). Off-path no-op when the manager is not managed (e.g. a
/// headless projection unit-test app), matching [`sync_timer`].
///
/// For a resilient **agent** tab (#2473) this also scrubs the per-agent transport
/// config (#2472) — but only when this was the last tab on that agent, so a
/// sibling session still reconnecting over the shared transport keeps it. A direct
/// tab has no agent config, so this is exactly the per-tab request scrub for it.
fn clear_retained_request(app_handle: &AppHandle, tab_id: &str) {
    if let Some(manager) = app_handle.try_state::<SessionManager>() {
        manager.clear_retained_request_with_agent_scrub(tab_id);
    }
}

/// Reconcile the backend reconnect timer for a session after a transition, when
/// the timer driver is present. Off-path (a silent no-op) if the driver is not
/// managed yet — e.g. a driver-absent setup where nothing arms the loop.
fn sync_timer(app_handle: &AppHandle, session_id: &str) {
    if let Some(driver) = app_handle.try_state::<Arc<ReconnectTimerDriver>>() {
        (*driver).sync(session_id);
    }
}

/// Resolve the managed session-lifecycle store, or a rejectable error if absent.
fn store_of(app_handle: &AppHandle) -> Result<Arc<SessionLifecycleStore>, (String, String)> {
    app_handle
        .try_state::<Arc<SessionLifecycleStore>>()
        .map(|state| (*state).clone())
        .ok_or_else(|| {
            (
                "unavailable".to_string(),
                "session-lifecycle store is not initialized".to_string(),
            )
        })
}

/// Extract the terminal exit cause from a `session.exited` payload (#2615):
/// `reason` is a required lowercase enum string, `code` an optional integer
/// (absent or JSON `null` → `None`, matching the frontend `code: number | null`).
fn required_exit(intent: &Intent) -> Result<TerminalExit, (String, String)> {
    let reason = match intent.payload.get("reason").and_then(Value::as_str) {
        Some("clean") => TerminalExitReason::Clean,
        Some("dropped") => TerminalExitReason::Dropped,
        Some("killed") => TerminalExitReason::Killed,
        _ => {
            return Err((
                "bad_payload".to_string(),
                "missing or invalid 'reason' (expected clean|dropped|killed)".to_string(),
            ))
        }
    };
    // `code` is optional: absent or explicit `null` both mean "no code known".
    let code = intent.payload.get("code").and_then(Value::as_i64);
    Ok(TerminalExit { reason, code })
}

/// The optional `endCause` of a `session.exited` intent (#5831): the backend's
/// `terminal-exit` `end_cause` (`remote_closed` | `io_error` | `timeout` |
/// `device_gone`). Absent, `null` or an unknown value all mean "no cause".
fn optional_end_cause(intent: &Intent) -> Option<SessionEndCause> {
    intent
        .payload
        .get("endCause")
        .and_then(|v| serde_json::from_value(v.clone()).ok())
}

#[cfg(test)]
#[path = "projection_tests.rs"]
mod tests;

/// The shared between-drain-and-splice test hook (#3788 moved it to
/// [`crate::projection::publish_hook`] for every region), re-exported under its
/// #3780 path.
#[cfg(test)]
pub(crate) use crate::projection::publish_hook;

#[cfg(test)]
#[path = "projection_race_tests.rs"]
mod race_tests;
