//! Backend-driven reconnect redrive — the transport half of Phase 4's
//! session-lifecycle inversion (#2454, remainder of #2446; unblocks #2205 PR-B).
//!
//! [`crate::session_projection::timer`] (#2203) moved the reconnect backoff
//! loop's *timing* server-side: its [`ReconnectTimerDriver`] fires the
//! `Waiting → Attempt` edge itself. Until now the attempt's *transport* still
//! lived in the client — the frontend, reconciling the `Connecting` diff, called
//! `create_connection` again. This module moves that transport server-side too,
//! for **resilient direct** connections: on the fired attempt the backend
//! re-establishes the connection itself from the retained request (retention
//! Model A, #2458), mints a new backend session, folds the outcome at the source
//! into the shared `session-lifecycle` store, and publishes the new `sessionId`
//! so the frontend re-attaches terminal I/O to it (#2457) without a client
//! `create_connection`.
//!
//! # The gate
//!
//! The whole redrive is gated by the retained request's `resilient` field: a
//! request is only ever recorded for a resilient tab (#2454), so
//! [`AppReconnectRedrive::redrive`] no-ops for any tab with no retained request.
//! The backend redrive is the sole reconnect authority for resilient tabs — the
//! client reconnect engine was deleted (#2558) — so it is the sole driver of the
//! attempt and its `connected` / `reconnectFailed` outcome; nothing else mirrors
//! them.
//!
//! # Session identity
//!
//! A re-created (or re-attached) session gets the same side effects as a
//! user-initiated connect (#4301): [`SessionManager::on_session_opened`] binds
//! it to the saved connection stamped on the retained request and fires the
//! transfer-resume triggers, so edits, renames, credential lookups and
//! interrupted transfers still reach the tab after an automatic reconnect.
//!
//! # Secret lifetime
//!
//! The retained `settings` may carry resolved secrets. A successful redrive
//! re-retains a fresh request (for the next drop); a give-up (exhausted attempts)
//! drops + **zeroizes** it here so no resolved secret outlives the loop — the
//! backend-redrive counterpart to the intent-route scrubs #2458 wired.

use std::sync::Arc;

use tauri::{AppHandle, Manager, Runtime};
use termihub_core::reconnect_backoff::ReconnectPhase;

use crate::session::manager::{SessionManager, SessionOrigin};
use crate::session_projection::projection::{
    fold_agent_session_held_by_peer, fold_session_transition,
};
use crate::session_projection::store::{SessionLifecycleStore, SessionStatus};
use crate::session_projection::timer::{ReconnectRedrive, ReconnectTimerDriver};
use crate::utils::errors::TerminalError;

/// Production [`ReconnectRedrive`] over a Tauri [`AppHandle`]. Resolves the
/// managed [`SessionManager`], [`SessionLifecycleStore`] and
/// [`ReconnectTimerDriver`] lazily at redrive time (never at construction, so the
/// timer driver it feeds back into can hold it without a cycle), mirroring the
/// resolve-managed-state pattern of [`fold_session_transition`].
pub struct AppReconnectRedrive<R: Runtime> {
    app: AppHandle<R>,
}

impl<R: Runtime> AppReconnectRedrive<R> {
    /// Build a redrive hook over an app handle.
    pub fn new(app: AppHandle<R>) -> Self {
        Self { app }
    }
}

impl<R: Runtime> ReconnectRedrive for AppReconnectRedrive<R> {
    /// Whether the serial device a direct serial tab waits for is back
    /// (#7111), from the retained request and the machine's port list. `true`
    /// for any other tab, and when nothing is retained (the attempt then
    /// no-ops as usual).
    fn device_ready(&self, tab_id: &str) -> bool {
        let Some(manager) = self.app.try_state::<SessionManager>() else {
            return true;
        };
        let Some(request) = manager.retained_request(tab_id) else {
            return true;
        };
        crate::session::serial_reconnect::serial_device_ready(
            &request.type_id,
            request.agent_id.as_deref(),
            &request.settings,
            request.serial_identity.as_ref(),
            &termihub_core::session::serial_reconnect::SystemSerialPortProbe,
        )
    }

    fn redrive(&self, tab_id: &str) {
        // Off-path unless everything the redrive needs is managed (a headless
        // projection unit-test app never runs `setup()`), matching
        // `fold_session_transition` / `sync_timer`.
        let Some(manager) = self.app.try_state::<SessionManager>() else {
            return;
        };
        let Some(store) = self.app.try_state::<Arc<SessionLifecycleStore>>() else {
            return;
        };

        // The gate: only a tab whose retained request is `resilient` is
        // backend-driven — a request is only ever recorded for a resilient tab, so
        // an absent request means there is nothing to redrive.
        let request = match manager.retained_request(tab_id) {
            Some(req) if req.resilient => req,
            _ => return,
        };

        // Only redrive an attempt the store is actually running: `fire` advances
        // `Waiting → Connecting` before calling here, but a cancel/give-up that
        // landed in between leaves the phase elsewhere — do not connect then.
        if store.reconnect_state(tab_id).map(|s| s.phase) != Some(ReconnectPhase::Connecting) {
            return;
        }
        let attempt = store
            .reconnect_state(tab_id)
            .map(|s| s.attempt)
            .unwrap_or(0);

        // Clone out the fields to forward before the secret-bearing request drops
        // (its `Drop` zeroizes the clone). `agent_id` is `Some` for a resilient
        // **agent** tab (once #2473 routes them + retains the request): the redrive
        // must cold-re-establish that agent's transport before re-creating the
        // session, since `create_connection` → `create_session` fails "Agent not
        // connected" when the SSH transport was reaped (#2472).
        let type_id = request.type_id.clone();
        let settings = without_first_connect_only_settings(request.settings.clone());
        let agent_id = request.agent_id.clone();
        // A direct serial tab reopens its port only when the configured device
        // is back (#5390). While it is not, the loop waits for the device: the
        // attempt does not count, and the timer checks for the device every
        // second instead of counting down (#7111). A no-op for every other
        // request.
        let settings = match crate::session::serial_reconnect::gate_serial_reconnect(
            &type_id,
            agent_id.as_deref(),
            settings,
            request.serial_identity.as_ref(),
            &termihub_core::session::serial_reconnect::SystemSerialPortProbe,
        ) {
            Ok(settings) => settings,
            Err(wait) => {
                drop(request);
                fold_session_transition(&self.app, |store| {
                    store.reconnect_waiting_for_device(tab_id, &wait.device, Some(wait.reason));
                });
                sync_timer(&self.app, tab_id);
                return;
            }
        };
        // The live agent session id this tab is attached to (#2512). `Some` for a
        // resilient agent tab: the redrive re-attaches to *this* live session
        // (running process continues) instead of minting a new one, and emits
        // session-lost if the agent no longer lists it. `None` for a direct tab.
        let agent_session_id = request.agent_session_id.clone();
        // Where the tab's session came from (#4301): the re-created session is
        // bound to the same saved connection and fires the same transfer-resume
        // triggers a user-initiated connect does, so later edits, renames,
        // credential lookups and relaunches still reach it.
        let origin = SessionOrigin::new(
            request.saved_connection_id.as_deref(),
            agent_id.as_deref(),
            &settings,
        );
        drop(request);

        // A unique per-attempt connect id in the `${tabId}:${retry}` form so the
        // new session records the tab-id identity bridge (#2431) and a Stop can
        // cancel the in-flight handshake. `retry >= 1` (never `0`) so
        // `create_connection`'s initial-attempt connect-failed fold does not fire
        // — the redrive folds the reconnect outcome itself, below.
        let connect_id = format!("{tab_id}:{}", attempt.max(1));

        let app = self.app.clone();
        let manager = (*manager).clone();
        let tab_id = tab_id.to_string();
        tauri::async_runtime::spawn(async move {
            // For a resilient **agent** tab, cold-re-establish the agent SSH
            // transport from the backend-retained config (#2472) before minting
            // the session. This models the client engine's "park while the agent
            // reconnects": one loop attempt = one (re-establish + create) try, so
            // the reconnect loop's own bounded backoff subsumes the client's
            // `MAX_AGENT_SPAWN_ATTEMPTS`. The re-establish is a blocking SSH
            // connect, so it runs on the blocking pool (as the connect command
            // does). No-op when the agent is already connected — the in-task
            // reconnect loop owns transient breaks, so the redrive never
            // double-drives the transport.
            if let Some(aid) = agent_id.as_deref() {
                let client = manager.agent_client();
                let aid_owned = aid.to_string();
                let established = tauri::async_runtime::spawn_blocking(move || {
                    client.reconnect_retained_agent(&aid_owned)
                })
                .await;
                let transport_up = matches!(established, Ok(Ok(())));
                if !transport_up {
                    // Could not re-establish the agent transport this attempt:
                    // fold a reconnect failure so the engine arms the next backoff
                    // window or gives up, exactly as a failed session create would.
                    let err = match established {
                        Ok(Err(e)) => e.to_string(),
                        _ => "agent transport re-establishment failed".to_string(),
                    };
                    fold_session_transition(&app, |store| {
                        store.reconnect_failed(&tab_id, Some(err));
                    });
                    sync_timer(&app, &tab_id);
                    clear_retained_on_giveup(&app, &tab_id);
                    return;
                }

                // #2512: for a resilient **agent** tab whose live agent session id
                // we retained, re-attach to *that same* live session (the running
                // process continues) rather than minting a new one — or emit an
                // explicit session-lost state when the agent no longer lists it.
                // The transport is up (checked above), so the agent can answer
                // `connection.list`. Direct tabs and agent tabs with no retained
                // session id fall through to the create path below.
                if let Some(remote_sid) = agent_session_id.as_deref() {
                    reattach_or_lose(&app, &manager, &tab_id, aid, remote_sid, &origin).await;
                    return;
                }
            }

            let result = manager
                .create_connection(
                    &type_id,
                    settings,
                    agent_id.as_deref(),
                    Some(&connect_id),
                    false, // not a spawn-origin session
                    true,  // resilient (this loop only runs for resilient tabs)
                    app.clone(),
                )
                .await;

            match result {
                Ok(new_session_id) => {
                    // Guard the cancel race: a user cancel / give-up that landed
                    // while the connect was in flight moved the loop off
                    // `Connecting`. Do not settle it live — tear the orphan
                    // session down instead so nothing outlives the cancelled loop.
                    let still_connecting = app
                        .try_state::<Arc<SessionLifecycleStore>>()
                        .and_then(|store| store.reconnect_state(&tab_id))
                        .map(|s| s.phase)
                        == Some(ReconnectPhase::Connecting);
                    if !still_connecting {
                        let _ = manager.close_session(&new_session_id).await;
                        return;
                    }
                    // Bind the new session before the frontend learns its id,
                    // so a transfer started on it right away records its saved
                    // connection; then resume the transfers it lets continue.
                    manager.on_session_opened(&new_session_id, &origin).await;
                    // Fold the success at the source: settle the tab live and hand
                    // the frontend the new backend session id to re-attach to
                    // (#2457) — the region is keyed by the stable tab id.
                    let sid = new_session_id.clone();
                    fold_session_transition(&app, |store| {
                        store.connected(&tab_id);
                        store.set_backend_session_id(&tab_id, Some(sid.clone()));
                    });
                    sync_timer(&app, &tab_id);
                }
                Err(e) => {
                    // Fold the failure at the source. A genuine **auth rejection**
                    // (typed `TerminalError::AuthFailed`, classified before the
                    // error is stringified — SM-005) is non-retryable: fold the
                    // terminal `AuthFailed` and stop the loop now rather than burn
                    // the remaining doomed attempts. A transient failure keeps the
                    // exact existing behaviour: the engine either arms the next
                    // backoff window (stay reconnecting) or gives up (terminal
                    // `Failed`). Re-sync re-arms / cancels the timer either way.
                    fold_reconnect_failure(&app, &tab_id, e);
                    sync_timer(&app, &tab_id);
                    clear_retained_on_giveup(&app, &tab_id);
                }
            }
        });
    }
}

/// Settings that apply only to a connection's first connect, never to an
/// automatic reconnect (#4866).
const FIRST_CONNECT_ONLY_KEYS: &[&str] = &["initialCommand"];

/// Drop the [`FIRST_CONNECT_ONLY_KEYS`] from a retained request's settings
/// before the redrive re-creates the session.
///
/// The session manager sends a connection's `initialCommand` after every
/// `create_connection`, so without this an auto-reconnect would run it again.
/// A reconnect runs the SSH `onReconnectCommand` instead (frontend,
/// `runOnReconnectCommand`). The stripped settings are also what the new
/// session re-retains, so later reconnects stay stripped too.
fn without_first_connect_only_settings(mut settings: serde_json::Value) -> serde_json::Value {
    if let Some(map) = settings.as_object_mut() {
        for key in FIRST_CONNECT_ONLY_KEYS {
            map.remove(*key);
        }
    }
    settings
}

/// Re-attach a reconnecting resilient agent tab to its retained **live** agent
/// session, or emit an explicit session-lost state when the agent no longer
/// lists it (#2512). The caller has already re-established the agent transport,
/// so `connection.list` can answer.
///
/// Never mints a new agent session (maintainer decision): a recovered live
/// session is re-attached so the **running process continues**; an unrecoverable
/// one surfaces [`SessionLifecycleStore::session_lost`] so the frontend renders a
/// "session lost" notice + manual "start new shell", never a silent replacement.
async fn reattach_or_lose<R: Runtime>(
    app: &AppHandle<R>,
    manager: &SessionManager,
    tab_id: &str,
    agent_id: &str,
    remote_session_id: &str,
    origin: &SessionOrigin,
) {
    // Ask the agent which sessions are live/recovered. Runs on the blocking pool
    // (the client parks on `blocking_recv`), like the transport re-establish.
    let client = manager.agent_client();
    let aid = agent_id.to_string();
    let listed = tauri::async_runtime::spawn_blocking(move || client.list_sessions(&aid)).await;

    let recoverable = matches!(&listed, Ok(Ok(sessions))
        if sessions
            .iter()
            .any(|s| s.session_id == remote_session_id && is_recoverable_status(&s.status)));

    if !recoverable {
        // The live session is gone. Guard the cancel race, then fold the terminal
        // session-lost state and scrub the retained secrets — never a silent new
        // shell.
        if still_connecting(app, tab_id) {
            fold_session_transition(app, |store| {
                store.session_lost(
                    tab_id,
                    Some("the live agent session could not be recovered".to_string()),
                );
            });
            sync_timer(app, tab_id);
            manager.clear_retained_request_with_agent_scrub(tab_id);
        }
        return;
    }

    match manager
        .reattach_agent_session(tab_id, agent_id, remote_session_id, app.clone())
        .await
    {
        Ok(reattach) if reattach.held_by_peer => {
            // SM-003 (#3404): the plain re-attach was refused because another
            // desktop holds the session. Not a failure and never retried (a retry
            // is another plain attach that can only be refused again): fold the
            // explicit `Evicted` state, keeping the registered desktop entry so an
            // explicit Reclaim takes the session over and resumes output on it.
            //
            // Cancel race: a user cancel moved the loop off `Connecting` → tear the
            // entry down. The agent's `connection.evicted` (`heldByPeer`) notice
            // may already have folded `Evicted` (the entry was registered before
            // it resolved) — that is the same outcome, not a cancel.
            if !still_connecting(app, tab_id) && !is_evicted_tab(app, tab_id) {
                let _ = manager.close_session(&reattach.session_id).await;
                return;
            }
            // The entry is the tab's session (a Reclaim resumes output on it),
            // so bind it like any other (#4301). Nothing resumes while another
            // desktop holds it.
            manager
                .bind_session_origin(&reattach.session_id, origin)
                .await;
            fold_agent_session_held_by_peer(app, tab_id, Some(reattach.session_id), false);
        }
        Ok(reattach) => {
            let new_session_id = reattach.session_id;
            // Guard the cancel race exactly as the create path does: a user cancel
            // / give-up that landed while attaching moved the loop off
            // `Connecting` — tear the freshly re-attached desktop session down
            // rather than settling it live.
            if !still_connecting(app, tab_id) {
                let _ = manager.close_session(&new_session_id).await;
                return;
            }
            // Bind the re-attached session and resume the transfers waiting for
            // its saved connection or agent, as on the create path (#4301).
            manager.on_session_opened(&new_session_id, origin).await;
            // Settle the tab live and hand the frontend the new backend session id
            // to re-attach terminal I/O to (#2457); the live process continues.
            let sid = new_session_id.clone();
            fold_session_transition(app, |store| {
                store.connected(tab_id);
                store.set_backend_session_id(tab_id, Some(sid.clone()));
            });
            sync_timer(app, tab_id);
        }
        Err(e) => {
            // A transient attach failure re-arms the next backoff window (or gives
            // up), exactly like a failed create — a transport hiccup, distinct
            // from a gone session (which folds session-lost above). A genuine auth
            // rejection is instead folded terminal + non-retryable (SM-005).
            fold_reconnect_failure(app, tab_id, e);
            sync_timer(app, tab_id);
            clear_retained_on_giveup(app, tab_id);
        }
    }
}

/// Fold a reconnect attempt's failure into the shared store, classifying a genuine
/// **auth rejection** apart from a transient failure (SM-005). The typed
/// [`TerminalError::AuthFailed`] (set at the connect chokepoints from
/// `SessionError::AuthFailed`, never by parsing message text — I18N-001) folds the
/// terminal, **non-retryable** [`SessionStatus::AuthFailed`](crate::session_projection::store::SessionStatus::AuthFailed):
/// the loop stops now rather than burning its remaining doomed attempts against
/// credentials that can never work. Every other failure keeps the exact transient
/// behaviour — [`SessionLifecycleStore::reconnect_failed`] arms the next backoff
/// window or gives up. The inner `AuthFailed(msg)` payload is used directly so the
/// clean human message reaches the overlay without the wire marker.
fn fold_reconnect_failure<R: Runtime>(app: &AppHandle<R>, tab_id: &str, error: TerminalError) {
    match error {
        TerminalError::AuthFailed(msg) => {
            fold_session_transition(app, |store| {
                store.reconnect_auth_failed(tab_id, Some(msg));
            });
        }
        other => {
            let msg = other.to_string();
            fold_session_transition(app, |store| {
                store.reconnect_failed(tab_id, Some(msg));
            });
        }
    }
}

/// Whether the tab's reconnect loop is still in its `Connecting` sub-phase — the
/// guard the redrive uses to avoid settling (or stomping) an outcome after a user
/// cancel / give-up raced the in-flight attempt.
fn still_connecting<R: Runtime>(app: &AppHandle<R>, tab_id: &str) -> bool {
    app.try_state::<Arc<SessionLifecycleStore>>()
        .and_then(|store| store.reconnect_state(tab_id))
        .map(|s| s.phase)
        == Some(ReconnectPhase::Connecting)
}

/// Whether the tab rests in the sticky SM-003 `Evicted` state.
fn is_evicted_tab<R: Runtime>(app: &AppHandle<R>, tab_id: &str) -> bool {
    app.try_state::<Arc<SessionLifecycleStore>>()
        .and_then(|store| store.status(tab_id))
        == Some(SessionStatus::Evicted)
}

/// Whether an agent-reported session status means the live session is still there
/// to re-attach to (#2512). The agent reports `running` for both live and
/// **recovered** sessions (a recovered daemon is set back to `Running`); a
/// naturally-exited session reports `exited` and must not be re-attached.
fn is_recoverable_status(status: &str) -> bool {
    status == "running"
}

/// On a reconnect give-up (terminal `Failed`), scrub the secrets the loop
/// retained so none outlives it: the per-tab connection request (#2454) and —
/// for a resilient **agent** tab — the per-agent transport config (#2472). A
/// no-op unless the store reports the tab actually gave up (a mere backoff stays
/// `Waiting` and keeps the retained secrets for the next attempt).
///
/// The agent-config scrub is **refcounted** (#2473): one SSH transport is shared
/// by every session on an agent, so this tab giving up must not scrub the config
/// while a sibling tab on the same agent is still reconnecting over it.
/// [`SessionManager::clear_retained_request_with_agent_scrub`] clears this tab's
/// request first, then scrubs the per-agent config only when no sibling request
/// still routes through the agent.
fn clear_retained_on_giveup<R: Runtime>(app: &AppHandle<R>, tab_id: &str) {
    let gave_up = app
        .try_state::<Arc<SessionLifecycleStore>>()
        .and_then(|store| store.reconnect_state(tab_id))
        .map(|s| s.phase)
        == Some(ReconnectPhase::Gaveup);
    if !gave_up {
        return;
    }
    if let Some(manager) = app.try_state::<SessionManager>() {
        manager.clear_retained_request_with_agent_scrub(tab_id);
    }
}

/// Re-arm / cancel the backend reconnect timer for `tab_id` after the redrive
/// folded its outcome, when the driver is managed. A backoff (stay `Waiting`)
/// re-arms the next one-shot; a success / give-up cancels. Off-path no-op when
/// the driver is absent (matches [`crate::session_projection::projection`]'s
/// `sync_timer`, which the intent routes use).
fn sync_timer<R: Runtime>(app: &AppHandle<R>, tab_id: &str) {
    if let Some(driver) = app.try_state::<Arc<ReconnectTimerDriver>>() {
        driver.inner().sync(tab_id);
    }
}

#[cfg(test)]
mod tests {
    use super::without_first_connect_only_settings;

    #[test]
    fn redrive_settings_drop_the_initial_command() {
        let settings = serde_json::json!({
            "host": "h",
            "initialCommand": "tmux new -A -s main",
            "onReconnectCommand": "tmux attach",
        });
        let stripped = without_first_connect_only_settings(settings);
        assert!(stripped.get("initialCommand").is_none());
        assert_eq!(stripped["host"], "h");
        assert_eq!(stripped["onReconnectCommand"], "tmux attach");
    }

    #[test]
    fn redrive_settings_leave_non_objects_alone() {
        let settings = serde_json::Value::Null;
        assert!(without_first_connect_only_settings(settings).is_null());
    }
}
