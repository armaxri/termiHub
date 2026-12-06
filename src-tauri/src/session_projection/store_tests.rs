//! State-machine unit tests for the [`SessionLifecycleStore`] (#2152).
//!
//! Drives the store directly (no projector) to pin the connect / reconnect /
//! disconnect / error transitions, including the composed ported #2144 backoff
//! engine. A deterministic jitter source (`rand() == 0.0` → no shortening) makes
//! the backoff delays exact and nominal: attempt 1 → 1000 ms, attempt 2 → 2000 ms,
//! … (the shared reconnect policy, #3730).

use super::*;
use termihub_core::reconnect_backoff::ReconnectPhase;

/// A store whose jitter source always returns 0.0, so jitter never shortens a
/// window and each backoff delay equals its nominal (worst-case) value.
fn deterministic_store() -> SessionLifecycleStore {
    let store = SessionLifecycleStore::new();
    store.set_rand_for_test(Box::new(|| 0.0));
    store
}

#[test]
fn the_store_runs_the_shared_reconnect_policy() {
    use termihub_core::reconnect_backoff::RECONNECT_POLICY;
    assert_eq!(TERMINAL_RECONNECT_POLICY, RECONNECT_POLICY);
}

#[test]
fn store_jitter_shortens_windows_within_half_and_full_nominal() {
    // A fully-shortening draw halves each window (#3730): never longer than
    // the nominal delay, never shorter than half of it.
    let store = SessionLifecycleStore::new();
    store.set_rand_for_test(Box::new(|| 0.999_999));
    store.connect("s1");
    store.connected("s1");
    store.reconnect("s1");
    assert_eq!(store.get("s1").unwrap().reconnect.delay_ms, 500);
    store.reconnect_attempt("s1");
    store.reconnect_failed("s1", None);
    assert_eq!(store.get("s1").unwrap().reconnect.delay_ms, 1_000);
}

#[test]
fn production_store_jitter_stays_within_the_shared_bounds() {
    // The real jitter source: every first window lands in [500, 1000] ms.
    for _ in 0..64 {
        let store = SessionLifecycleStore::new();
        store.connect("s1");
        store.connected("s1");
        store.reconnect("s1");
        let d = store.get("s1").unwrap().reconnect.delay_ms;
        assert!((500..=1_000).contains(&d), "first window {d} ms");
    }
}

#[test]
fn connect_enters_connecting_with_an_idle_loop() {
    let store = deterministic_store();
    store.connect("s1");
    let s = store.get("s1").unwrap();
    assert_eq!(s.status, SessionStatus::Connecting);
    assert_eq!(s.reconnect.phase, ReconnectPhase::Idle);
    assert_eq!(s.end_reason, None);
    assert_eq!(s.error, None);
}

#[test]
fn connected_settles_live_and_clears_error() {
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    let s = store.get("s1").unwrap();
    assert_eq!(s.status, SessionStatus::Connected);
    assert_eq!(s.reconnect.phase, ReconnectPhase::Idle);
    assert_eq!(s.error, None);
    assert_eq!(s.end_reason, None);
}

#[test]
fn connect_failed_is_terminal_with_the_message() {
    let store = deterministic_store();
    store.connect("s1");
    store.connect_failed("s1", Some("auth denied".to_string()));
    let s = store.get("s1").unwrap();
    assert_eq!(s.status, SessionStatus::Failed);
    assert_eq!(s.end_reason, Some(EndReason::Error));
    assert_eq!(s.error.as_deref(), Some("auth denied"));
}

// ── Non-retryable auth failure (SM-005) ──────────────────────────────────────
//
// An authentication rejection (wrong password/key) is genuinely non-recoverable
// without new credentials, so it must NOT arm the reconnect loop the way a
// transient drop does. It folds directly to the terminal, distinct `AuthFailed`
// state carrying the message; the user fixes credentials and manually reconnects.

#[test]
fn connect_auth_failed_folds_terminal_authfailed_without_arming_a_loop() {
    // An initial connect rejected by auth folds straight to terminal `AuthFailed`
    // — never `Reconnecting`, never a backoff window — so the doomed loop that a
    // transient failure would spin is never started (SM-005).
    let store = deterministic_store();
    store.connect("s1");
    store.connect_auth_failed("s1", Some("Authentication failed".to_string()));
    let s = store.get("s1").unwrap();
    assert_eq!(s.status, SessionStatus::AuthFailed);
    assert_eq!(s.end_reason, Some(EndReason::Error));
    assert_eq!(s.error.as_deref(), Some("Authentication failed"));
    // The reconnect engine is idle: no backoff window armed, so the backend timer
    // driver (which arms only on a `Waiting` phase) never schedules a retry.
    assert_eq!(s.reconnect.phase, ReconnectPhase::Idle);
    assert_eq!(s.reconnect.delay_ms, 0);
    assert_ne!(
        s.status,
        SessionStatus::Reconnecting,
        "an auth rejection must never enter the reconnecting state"
    );
}

#[test]
fn retry_auth_failed_folds_only_a_user_retry_that_is_connecting() {
    // A user-initiated retry (#3089, e.g. after re-entering credentials) is
    // `connecting` through the client's `session.connect`; its auth rejection
    // folds terminal `AuthFailed` so the tab returns to the re-entry overlay.
    let store = deterministic_store();
    store.connect("s1");
    store.connect_auth_failed("s1", Some("first".to_string()));
    store.connect("s1"); // the retry
    store.retry_auth_failed("s1", Some("Authentication failed".to_string()));
    let s = store.get("s1").unwrap();
    assert_eq!(s.status, SessionStatus::AuthFailed);
    assert_eq!(s.error.as_deref(), Some("Authentication failed"));
    assert_eq!(s.reconnect.phase, ReconnectPhase::Idle);

    // A backend redrive attempt is `reconnecting`: the guarded fold is a no-op,
    // leaving the redrive's own `reconnect_auth_failed` (with its give-up
    // secret scrub) in charge.
    store.connect("s2");
    store.connected("s2");
    store.reconnect("s2");
    store.reconnect_attempt("s2");
    store.retry_auth_failed("s2", Some("x".to_string()));
    let s = store.get("s2").unwrap();
    assert_eq!(s.status, SessionStatus::Reconnecting);
    assert_eq!(s.reconnect.phase, ReconnectPhase::Connecting);

    // Unknown session: no entry is created.
    store.retry_auth_failed("nope", None);
    assert!(store.get("nope").is_none());
}

#[test]
fn reconnect_auth_failed_mid_loop_stops_immediately_and_is_terminal() {
    // An auth rejection arriving mid-reconnect-loop stops the loop at once: the
    // tab folds terminal `AuthFailed` and does NOT arm the next backoff window
    // (contrast a transient reconnect failure, which backs off — see the
    // regression guard below). `Gaveup` (not `Idle`) so the backend timer cancels
    // and the redrive's give-up secret-scrub fires, exactly as an exhausted loop.
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.reconnect("s1"); // waiting, window 1
    store.reconnect_attempt("s1"); // connecting, attempt 1
    store.reconnect_auth_failed("s1", Some("Authentication failed".to_string()));
    let s = store.get("s1").unwrap();
    assert_eq!(s.status, SessionStatus::AuthFailed);
    assert_eq!(s.end_reason, Some(EndReason::Error));
    assert_eq!(s.error.as_deref(), Some("Authentication failed"));
    // The loop stopped — no next backoff window is armed.
    assert_eq!(s.reconnect.phase, ReconnectPhase::Gaveup);
    assert_eq!(s.reconnect.delay_ms, 0);
}

#[test]
fn transient_reconnect_failure_still_backs_off_unchanged_by_the_auth_path() {
    // Regression guard for the transient path: a NON-auth reconnect failure must
    // keep its exact existing behaviour — arm the next backoff window and stay
    // `Reconnecting`. The auth path must not perturb it.
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.reconnect("s1");
    store.reconnect_attempt("s1"); // connecting, attempt 1
    store.reconnect_failed("s1", Some("host unreachable".to_string()));
    let s = store.get("s1").unwrap();
    assert_eq!(s.status, SessionStatus::Reconnecting);
    assert_eq!(s.reconnect.phase, ReconnectPhase::Waiting);
    assert_eq!(s.reconnect.attempt, 1);
    assert_eq!(
        s.reconnect.delay_ms, 2_000,
        "next window doubled — unchanged"
    );
}

#[test]
fn stale_reconnect_auth_failed_after_cancel_does_not_resurrect_the_loop() {
    // The still-current-run guard applies to the auth fold too (TBE-011): a user
    // Stop mid-attempt, then a superseded in-flight connect finally errors with an
    // auth rejection — it must not flip the user-cancelled `Disconnected` tab to
    // `AuthFailed`.
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.reconnect("s1");
    store.reconnect_attempt("s1"); // connecting, attempt 1
    store.cancel_reconnect("s1"); // user Stop → Disconnected(User)

    store.reconnect_auth_failed("s1", Some("Authentication failed".to_string()));

    let s = store.get("s1").unwrap();
    assert_eq!(
        s.status,
        SessionStatus::Disconnected,
        "a stale auth failure must not resurrect a user-cancelled tab"
    );
    assert_eq!(s.end_reason, Some(EndReason::User));
}

#[test]
fn reconnect_auth_failed_on_an_unknown_session_is_a_noop() {
    let store = deterministic_store();
    store.reconnect_auth_failed("ghost", Some("Authentication failed".to_string()));
    assert!(store.get("ghost").is_none());
}

#[test]
fn auth_failed_serializes_as_auth_failed_for_the_frontend() {
    // The frontend keys off the serialized status string; pin it so the renderer
    // and this backend state stay in agreement (SM-005).
    let store = deterministic_store();
    store.connect("tab-1");
    store.connect_auth_failed("tab-1", Some("Authentication failed".to_string()));
    let snapshot = store.snapshot();
    assert_eq!(
        snapshot["sessions"]["tab-1"]["status"],
        serde_json::json!("authFailed")
    );
}

#[test]
fn user_disconnect_lands_idle_with_reason_user() {
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.disconnect("s1");
    let s = store.get("s1").unwrap();
    assert_eq!(s.status, SessionStatus::Disconnected);
    assert_eq!(s.end_reason, Some(EndReason::User));
    assert_eq!(s.reconnect.phase, ReconnectPhase::Idle);
}

#[test]
fn unexpected_drop_lands_idle_with_reason_unexpected_and_no_loop() {
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.dropped("s1", Some("connection reset".to_string()));
    let s = store.get("s1").unwrap();
    assert_eq!(s.status, SessionStatus::Disconnected);
    assert_eq!(s.end_reason, Some(EndReason::Unexpected));
    assert_eq!(s.error.as_deref(), Some("connection reset"));
    // A drop does not arm the loop on its own — that is an opt-in reconnect.
    assert_eq!(s.reconnect.phase, ReconnectPhase::Idle);
}

#[test]
fn reconnect_arms_the_first_backoff_window() {
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.reconnect("s1");
    let s = store.get("s1").unwrap();
    assert_eq!(s.status, SessionStatus::Reconnecting);
    assert_eq!(s.reconnect.phase, ReconnectPhase::Waiting);
    assert_eq!(s.reconnect.attempt, 0, "no attempt started yet");
    assert_eq!(s.reconnect.delay_ms, 1_000, "first window = base delay");
}

#[test]
fn a_successful_reconnect_attempt_settles_live_and_resets_the_loop() {
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.reconnect("s1"); // waiting, delay 1000
    store.reconnect_attempt("s1"); // connecting, attempt 1
    let mid = store.get("s1").unwrap();
    assert_eq!(mid.status, SessionStatus::Reconnecting);
    assert_eq!(mid.reconnect.phase, ReconnectPhase::Connecting);
    assert_eq!(mid.reconnect.attempt, 1);

    store.connected("s1"); // success
    let s = store.get("s1").unwrap();
    assert_eq!(s.status, SessionStatus::Connected);
    assert_eq!(s.reconnect.phase, ReconnectPhase::Connected);
    assert_eq!(s.reconnect.attempt, 0, "attempt counter reset on success");
}

#[test]
fn a_failed_attempt_backs_off_to_the_next_window() {
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.reconnect("s1"); // waiting, delay 1000
    store.reconnect_attempt("s1"); // connecting, attempt 1
    store.reconnect_failed("s1", None); // back off to attempt 2's window
    let s = store.get("s1").unwrap();
    assert_eq!(s.status, SessionStatus::Reconnecting);
    assert_eq!(s.reconnect.phase, ReconnectPhase::Waiting);
    assert_eq!(s.reconnect.attempt, 1, "one attempt used so far");
    assert_eq!(s.reconnect.delay_ms, 2_000, "next window doubled");
}

#[test]
fn the_loop_gives_up_after_the_attempt_budget_and_lands_failed() {
    // DEFAULT_BACKOFF.maxAttempts == 10: give up on the 10th failure.
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.reconnect("s1");
    for _ in 0..9 {
        store.reconnect_attempt("s1");
        store.reconnect_failed("s1", None);
        assert_eq!(
            store.get("s1").unwrap().status,
            SessionStatus::Reconnecting,
            "still retrying within budget"
        );
    }
    // 10th attempt and failure exhausts the budget.
    store.reconnect_attempt("s1");
    store.reconnect_failed("s1", Some("host unreachable".to_string()));
    let s = store.get("s1").unwrap();
    assert_eq!(s.status, SessionStatus::Failed);
    assert_eq!(s.reconnect.phase, ReconnectPhase::Gaveup);
    assert_eq!(s.reconnect.attempt, 10);
    assert_eq!(s.end_reason, Some(EndReason::Error));
    assert_eq!(s.error.as_deref(), Some("host unreachable"));
}

#[test]
fn cancel_stops_the_loop_and_returns_to_idle_disconnected() {
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.reconnect("s1");
    store.reconnect_attempt("s1");
    store.cancel_reconnect("s1");
    let s = store.get("s1").unwrap();
    assert_eq!(s.status, SessionStatus::Disconnected);
    assert_eq!(s.end_reason, Some(EndReason::User));
    assert_eq!(s.reconnect.phase, ReconnectPhase::Idle);
}

#[test]
fn remove_drops_the_session_from_the_region() {
    let store = deterministic_store();
    store.connect("s1");
    store.remove("s1");
    assert_eq!(store.get("s1"), None);
    // Idempotent: removing an unknown session is fine.
    store.remove("s1");
}

#[test]
fn snapshot_shape_maps_session_ids_to_lifecycles() {
    let store = deterministic_store();
    store.connect("s1");
    store.connect("s2");
    store.connected("s2");
    let view = store.snapshot();
    assert_eq!(
        view["sessions"]["s1"]["status"],
        serde_json::json!("connecting")
    );
    assert_eq!(
        view["sessions"]["s2"]["status"],
        serde_json::json!("connected")
    );
    // Reconnect detail is always present; optional fields are omitted when unset.
    assert_eq!(
        view["sessions"]["s1"]["reconnect"]["phase"],
        serde_json::json!("idle")
    );
    assert!(view["sessions"]["s1"].get("error").is_none());
}

#[test]
fn status_and_reconnect_phase_stay_consistent_through_a_full_loop() {
    // Invariant: whenever a loop is actively trying, status is Reconnecting; when
    // it settles or is torn down, the two agree (Connected/Failed/Disconnected).
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.reconnect("s1");
    store.reconnect_attempt("s1");
    let s = store.get("s1").unwrap();
    assert_eq!(s.status, SessionStatus::Reconnecting);
    assert!(matches!(
        s.reconnect.phase,
        ReconnectPhase::Waiting | ReconnectPhase::Connecting
    ));
    store.connected("s1");
    let s = store.get("s1").unwrap();
    assert_eq!(s.status, SessionStatus::Connected);
    assert_eq!(s.reconnect.phase, ReconnectPhase::Connected);
}

#[test]
fn set_reconnect_trigger_records_and_clears_the_cause() {
    // #2442: the reconnect-trigger cause is region-owned, set/cleared by its own
    // pure-metadata write without perturbing status or the reconnect engine.
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.set_reconnect_trigger("s1", Some("connection reset".to_string()));
    let s = store.get("s1").unwrap();
    assert_eq!(s.reconnect_error.as_deref(), Some("connection reset"));
    // Status / reconnect detail untouched — this is not the agentless backoff loop.
    assert_eq!(s.status, SessionStatus::Connected);
    assert_eq!(s.reconnect.phase, ReconnectPhase::Idle);
    // A None clears it.
    store.set_reconnect_trigger("s1", None);
    assert_eq!(store.get("s1").unwrap().reconnect_error, None);
}

#[test]
fn set_reconnect_trigger_is_a_no_op_for_an_unknown_session() {
    let store = deterministic_store();
    store.set_reconnect_trigger("ghost", Some("boom".to_string()));
    assert!(store.get("ghost").is_none());
}

#[test]
fn lifecycle_resolutions_clear_the_reconnect_trigger_cause() {
    // Any resolution transition clears reconnect_error so a stale cause never
    // lingers into the next connect cycle (the guarantee #2205 PR-B relies on).
    for resolve in [
        SessionLifecycleStore::connected as fn(&SessionLifecycleStore, &str),
        SessionLifecycleStore::disconnect,
    ] {
        let store = deterministic_store();
        store.connect("s1");
        store.connected("s1");
        store.set_reconnect_trigger("s1", Some("cause".to_string()));
        resolve(&store, "s1");
        assert_eq!(store.get("s1").unwrap().reconnect_error, None);
    }
    // dropped / connect_failed carry their own message into `error`, not `reconnect_error`.
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.set_reconnect_trigger("s1", Some("cause".to_string()));
    store.dropped("s1", Some("link lost".to_string()));
    let s = store.get("s1").unwrap();
    assert_eq!(s.reconnect_error, None);
    assert_eq!(s.error.as_deref(), Some("link lost"));
}

#[test]
fn reconnect_trigger_cause_is_serialized_only_when_set() {
    let store = deterministic_store();
    store.connect("s1");
    assert!(store.snapshot()["sessions"]["s1"]
        .get("reconnectError")
        .is_none());
    store.set_reconnect_trigger("s1", Some("why".to_string()));
    assert_eq!(
        store.snapshot()["sessions"]["s1"]["reconnectError"],
        serde_json::json!("why")
    );
}

#[test]
fn set_backend_session_id_records_and_clears_the_id() {
    // #2457: the backend session id is region-owned, set/cleared by its own pure
    // metadata write without perturbing status or the reconnect engine.
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.set_backend_session_id("s1", Some("backend-42".to_string()));
    let s = store.get("s1").unwrap();
    assert_eq!(s.backend_session_id.as_deref(), Some("backend-42"));
    // Status / reconnect detail untouched — this is pure metadata.
    assert_eq!(s.status, SessionStatus::Connected);
    assert_eq!(s.reconnect.phase, ReconnectPhase::Idle);
    // A None clears it.
    store.set_backend_session_id("s1", None);
    assert_eq!(store.get("s1").unwrap().backend_session_id, None);
}

#[test]
fn set_backend_session_id_is_a_no_op_for_an_unknown_session() {
    let store = deterministic_store();
    store.set_backend_session_id("ghost", Some("backend-1".to_string()));
    assert!(store.get("ghost").is_none());
}

#[test]
fn backend_session_id_is_serialized_only_when_set() {
    // Twin of the Rust field `backend_session_id`, serialized as `sessionId`.
    let store = deterministic_store();
    store.connect("s1");
    assert!(store.snapshot()["sessions"]["s1"]
        .get("sessionId")
        .is_none());
    store.set_backend_session_id("s1", Some("backend-7".to_string()));
    assert_eq!(
        store.snapshot()["sessions"]["s1"]["sessionId"],
        serde_json::json!("backend-7")
    );
}

#[test]
fn teardown_transitions_clear_the_backend_session_id() {
    // The re-attach id must never outlive the live session it names, so the
    // region never advertises a dead backend session (#2457). Each teardown
    // transition drops it.
    for teardown in [
        SessionLifecycleStore::disconnect as fn(&SessionLifecycleStore, &str),
        SessionLifecycleStore::reconnect,
        SessionLifecycleStore::cancel_reconnect,
    ] {
        let store = deterministic_store();
        store.connect("s1");
        store.connected("s1");
        store.set_backend_session_id("s1", Some("backend-live".to_string()));
        teardown(&store, "s1");
        assert_eq!(
            store.get("s1").unwrap().backend_session_id,
            None,
            "teardown transition should clear the backend session id"
        );
    }
    // dropped / connect_failed take a message arg — exercise them separately.
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.set_backend_session_id("s1", Some("backend-live".to_string()));
    store.dropped("s1", Some("link lost".to_string()));
    assert_eq!(store.get("s1").unwrap().backend_session_id, None);

    let store = deterministic_store();
    store.connect("s2");
    store.set_backend_session_id("s2", Some("backend-live".to_string()));
    store.connect_failed("s2", Some("auth denied".to_string()));
    assert_eq!(store.get("s2").unwrap().backend_session_id, None);
}

#[test]
fn a_fresh_connect_starts_without_a_stale_backend_session_id() {
    // `connect` replaces the whole entry, so a prior id never leaks into a new
    // connect cycle for a reused tab id (#2457).
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.set_backend_session_id("s1", Some("old-backend".to_string()));
    store.connect("s1");
    assert_eq!(store.get("s1").unwrap().backend_session_id, None);
}

#[test]
fn session_lost_enters_the_terminal_session_lost_state() {
    // #2512: when a resilient agent tab re-establishes its transport but the live
    // agent session could not be recovered, `session_lost` folds a distinct
    // terminal state — NOT a reconnect loop, NOT a silent new session. It carries
    // the error, resets the loop to idle, and drops any stale re-attach id.
    let store = deterministic_store();
    store.connect("tab-1");
    store.connected("tab-1");
    store.set_backend_session_id("tab-1", Some("backend-live".to_string()));
    // Arm a reconnect loop, as a real drop would.
    store.reconnect("tab-1");
    assert_eq!(
        store.get("tab-1").unwrap().status,
        SessionStatus::Reconnecting
    );

    store.session_lost(
        "tab-1",
        Some("the live agent session could not be recovered".to_string()),
    );

    let s = store.get("tab-1").unwrap();
    assert_eq!(s.status, SessionStatus::SessionLost);
    assert_eq!(s.reconnect.phase, ReconnectPhase::Idle);
    assert_eq!(s.end_reason, Some(EndReason::Unexpected));
    assert_eq!(
        s.error.as_deref(),
        Some("the live agent session could not be recovered")
    );
    assert_eq!(
        s.backend_session_id, None,
        "the lost live session leaves no backend id to re-attach to"
    );
}

#[test]
fn session_lost_serializes_as_session_lost_for_the_frontend() {
    // The frontend keys off the serialized status string; pin it so the renderer
    // and this backend state stay in agreement (#2512).
    let store = deterministic_store();
    store.connect("tab-1");
    store.session_lost("tab-1", Some("gone".to_string()));
    let snapshot = store.snapshot();
    assert_eq!(
        snapshot["sessions"]["tab-1"]["status"],
        serde_json::json!("sessionLost")
    );
}

// ── Agent transient-transport-break reconnecting (#2555) ─────────────────────────

#[test]
fn agent_transport_reconnecting_shows_reconnecting_without_arming_the_loop() {
    // A transient agent-transport break (the in-task `reconnect_agent` case)
    // recovers the hosted session **in place** — no backoff loop runs. So the
    // fold must show `Reconnecting` for the overlay yet keep the reconnect engine
    // **Idle**, so the backend timer driver never arms (it arms only on a
    // `Waiting` phase) and never double-drives the transport the agent I/O task is
    // already re-establishing (#2555).
    let store = deterministic_store();
    store.connect("tab-1");
    store.connected("tab-1");
    store.set_backend_session_id("tab-1", Some("backend-sess-1".to_string()));

    store.agent_transport_reconnecting("tab-1", Some("connection reset".to_string()));

    let s = store.get("tab-1").unwrap();
    assert_eq!(s.status, SessionStatus::Reconnecting);
    assert_eq!(
        s.reconnect.phase,
        ReconnectPhase::Idle,
        "the loop must stay idle so the backend timer never arms (no double-drive)"
    );
    assert_eq!(
        s.reconnect_error.as_deref(),
        Some("connection reset"),
        "the trigger cause is surfaced while reconnecting"
    );
    assert_eq!(
        s.backend_session_id.as_deref(),
        Some("backend-sess-1"),
        "the live session survives the transient break in place — keep the re-attach id"
    );
    assert_eq!(s.end_reason, None);
}

#[test]
fn agent_transport_reconnecting_then_connected_recovers_in_place() {
    // The transport came back and the live agent session survived: fold back to
    // `Connected`, clearing the reconnect-trigger cause and keeping the re-attach
    // id (the same live session resumes output).
    let store = deterministic_store();
    store.connect("tab-1");
    store.connected("tab-1");
    store.set_backend_session_id("tab-1", Some("backend-sess-1".to_string()));
    store.agent_transport_reconnecting("tab-1", Some("connection reset".to_string()));

    store.connected("tab-1");

    let s = store.get("tab-1").unwrap();
    assert_eq!(s.status, SessionStatus::Connected);
    assert_eq!(s.reconnect.phase, ReconnectPhase::Idle);
    assert_eq!(
        s.reconnect_error, None,
        "the trigger cause clears on recovery"
    );
    assert_eq!(
        s.backend_session_id.as_deref(),
        Some("backend-sess-1"),
        "the surviving live session keeps its re-attach id"
    );
}

#[test]
fn agent_transport_reconnecting_then_dropped_resolves_off_reconnecting() {
    // The transport came back but the live agent session was gone (recovery
    // failed): the resolver folds the session off `Reconnecting` — the region is
    // never left stuck reconnecting (#2555).
    let store = deterministic_store();
    store.connect("tab-1");
    store.connected("tab-1");
    store.agent_transport_reconnecting("tab-1", Some("connection reset".to_string()));

    store.dropped("tab-1", None);

    let s = store.get("tab-1").unwrap();
    assert_eq!(s.status, SessionStatus::Disconnected);
    assert_eq!(s.end_reason, Some(EndReason::Unexpected));
    assert_eq!(s.reconnect_error, None);
}

#[test]
fn agent_transport_reconnecting_is_a_noop_status_for_an_unknown_session() {
    // Lazily creates the entry (mirrors the other fold methods) so a fold that
    // races ahead of the connect record still lands a coherent reconnecting state.
    let store = deterministic_store();
    store.agent_transport_reconnecting("tab-unknown", None);
    let s = store.get("tab-unknown").unwrap();
    assert_eq!(s.status, SessionStatus::Reconnecting);
    assert_eq!(s.reconnect.phase, ReconnectPhase::Idle);
}

// ── Terminal exit-cause carry (#2615, part of #2612/#2564) ─────────────────────

#[test]
fn set_exit_folds_a_clean_exit_to_disconnected_normal() {
    // A clean exit is the one variant that fires no status intent (#2637): the
    // fold makes the terminal state explicit — `Disconnected` with reason `Normal`,
    // the reconnect loop reset to idle — rather than inferred solely from
    // `exit != null`. The exit cause the overlay reads is still recorded.
    let store = deterministic_store();
    store.connect("tab-1");
    store.connected("tab-1");
    store.set_exit(
        "tab-1",
        Some(TerminalExit {
            reason: TerminalExitReason::Clean,
            code: Some(0),
        }),
    );
    let s = store.get("tab-1").unwrap();
    assert_eq!(
        s.exit,
        Some(TerminalExit {
            reason: TerminalExitReason::Clean,
            code: Some(0),
        })
    );
    // The clean exit folds the coarse status explicitly (#2637).
    assert_eq!(s.status, SessionStatus::Disconnected);
    assert_eq!(s.end_reason, Some(EndReason::Normal));
    assert_eq!(s.reconnect.phase, ReconnectPhase::Idle);
    // No error variant: the overlay must not read this as a "Reconnect failed"
    // (which keys on `status == failed` + `error`).
    assert_eq!(s.error, None);
    assert_eq!(s.reconnect_error, None);
    // The backend session is gone — the re-attach id is dropped.
    assert_eq!(s.backend_session_id, None);
}

#[test]
fn set_exit_records_a_dropped_exit_without_folding_status() {
    // A dropped connection has no exit code (`None`); the overlay renders the
    // codeless "connection was lost" wording. Unlike a clean exit, `set_exit` does
    // NOT fold the status for a dropped exit (#2637): the accompanying
    // `session.dropped` intent owns that fold, so re-folding here would double-write
    // — this stays a pure metadata write.
    let store = deterministic_store();
    store.connect("tab-1");
    store.connected("tab-1");
    store.set_exit(
        "tab-1",
        Some(TerminalExit {
            reason: TerminalExitReason::Dropped,
            code: None,
        }),
    );
    let s = store.get("tab-1").unwrap();
    assert_eq!(
        s.exit,
        Some(TerminalExit {
            reason: TerminalExitReason::Dropped,
            code: None,
        })
    );
    // Pure metadata for a dropped exit — status is left to `session.dropped`.
    assert_eq!(s.status, SessionStatus::Connected);
    assert_eq!(s.end_reason, None);
}

#[test]
fn set_exit_records_a_killed_exit_without_folding_status() {
    // A killed exit (user teardown via the Open Connections panel) also stays a
    // pure metadata write in `set_exit` (#2637): the accompanying
    // `session.disconnect` intent folds the status to `Disconnected` / `User`.
    let store = deterministic_store();
    store.connect("tab-1");
    store.connected("tab-1");
    store.set_exit(
        "tab-1",
        Some(TerminalExit {
            reason: TerminalExitReason::Killed,
            code: Some(137),
        }),
    );
    let s = store.get("tab-1").unwrap();
    assert_eq!(s.exit.map(|e| e.reason), Some(TerminalExitReason::Killed));
    assert_eq!(s.status, SessionStatus::Connected);
    assert_eq!(s.end_reason, None);
}

#[test]
fn set_exit_lazily_creates_the_entry_for_a_clean_exit() {
    // A clean exit mirrors only `session.exited` (no status intent), so it may
    // race ahead of any region entry for the tab — the write must create it.
    let store = deterministic_store();
    store.set_exit(
        "tab-fresh",
        Some(TerminalExit {
            reason: TerminalExitReason::Clean,
            code: Some(0),
        }),
    );
    let s = store.get("tab-fresh").unwrap();
    assert_eq!(s.exit.map(|e| e.reason), Some(TerminalExitReason::Clean));
}

#[test]
fn a_fresh_reconnect_clears_a_stale_exit_cause() {
    // The tab is coming back to life; the exit cause must not linger.
    let store = deterministic_store();
    store.connect("tab-1");
    store.connected("tab-1");
    store.set_exit(
        "tab-1",
        Some(TerminalExit {
            reason: TerminalExitReason::Dropped,
            code: None,
        }),
    );
    store.reconnect("tab-1");
    assert_eq!(store.get("tab-1").unwrap().exit, None);
    // And a subsequent successful connect keeps it cleared.
    store.connected("tab-1");
    assert_eq!(store.get("tab-1").unwrap().exit, None);
}

#[test]
fn exit_is_omitted_from_the_snapshot_when_absent() {
    // `skip_serializing_if` keeps the region view byte-identical for every
    // non-exited session, so the additive field perturbs nothing until set.
    let store = deterministic_store();
    store.connect("tab-1");
    store.connected("tab-1");
    let snap = store.snapshot();
    let entry = &snap["sessions"]["tab-1"];
    assert!(entry.get("exit").is_none(), "exit omitted when None");

    store.set_exit(
        "tab-1",
        Some(TerminalExit {
            reason: TerminalExitReason::Clean,
            code: Some(0),
        }),
    );
    let snap = store.snapshot();
    let exit = &snap["sessions"]["tab-1"]["exit"];
    assert_eq!(exit["reason"], "clean");
    assert_eq!(exit["code"], 0);
}

// ── Reconnect / cancellation race guards (TBE-011) ───────────────────────────
//
// Fast, deterministic coverage for the "still-current-run" guard and the
// double-cancel / cancel-after-complete no-ops the reconnect state machine must
// uphold. A reconnect attempt runs asynchronously (the backend redrive spawns
// the connect), so a user cancel / a fresh success can land *while* an older
// attempt is still in flight. When that older attempt finally settles, its
// event (`reconnectFailed`) must not resurrect or corrupt a loop that has since
// been cancelled or settled — otherwise a tab the user stopped strands in
// `Reconnecting` with an idle loop and no armed timer.

#[test]
fn stale_reconnect_failed_after_cancel_does_not_resurrect_the_loop() {
    // Regression (TBE-011): user hits Stop mid-attempt, then the superseded
    // in-flight connect finally errors and the redrive folds `reconnectFailed`.
    // A `Failure` from a non-`Connecting` loop is a reducer no-op; the store must
    // honour that and leave the user-cancelled `Disconnected` state intact rather
    // than flipping it back to `Reconnecting`.
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.reconnect("s1"); // waiting
    store.reconnect_attempt("s1"); // connecting, attempt 1
    store.cancel_reconnect("s1"); // user Stop → idle / Disconnected(User)

    store.reconnect_failed("s1", Some("connect aborted".to_string()));

    let s = store.get("s1").unwrap();
    assert_eq!(
        s.status,
        SessionStatus::Disconnected,
        "a stale failure must not resurrect a user-cancelled tab"
    );
    assert_eq!(s.end_reason, Some(EndReason::User));
    assert_eq!(s.reconnect.phase, ReconnectPhase::Idle);
}

#[test]
fn stale_reconnect_failed_after_a_successful_connect_is_a_noop() {
    // Regression (TBE-011): a newer attempt already reconnected the tab
    // (`Connected`) when an older, superseded attempt errors late. The stale
    // failure must not knock a live session back into `Reconnecting`.
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.reconnect("s1");
    store.reconnect_attempt("s1"); // connecting, attempt 1
    store.connected("s1"); // the attempt succeeded → Connected

    store.reconnect_failed(
        "s1",
        Some("late error from a superseded attempt".to_string()),
    );

    let s = store.get("s1").unwrap();
    assert_eq!(
        s.status,
        SessionStatus::Connected,
        "a stale failure must not disturb an already-connected session"
    );
    assert_eq!(s.reconnect.phase, ReconnectPhase::Connected);
    assert_eq!(s.error, None, "no error leaks onto the live session");
}

#[test]
fn reconnect_failed_on_an_unknown_session_is_a_noop() {
    // A late failure for a session that no longer exists (tab closed / removed)
    // must not lazily materialise a phantom `Reconnecting` entry.
    let store = deterministic_store();
    store.reconnect_failed("ghost", Some("boom".to_string()));
    assert!(store.get("ghost").is_none());
}

#[test]
fn reconnect_attempt_outside_waiting_is_a_noop() {
    // The backoff timer can fire a `reconnectAttempt` that races a cancel/settle.
    // From any non-`Waiting` phase the reducer is a no-op and the status guard
    // keeps a settled session settled (never a spurious `Reconnecting`).
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1"); // idle loop, Connected

    store.reconnect_attempt("s1"); // stray attempt

    let s = store.get("s1").unwrap();
    assert_eq!(s.status, SessionStatus::Connected);
    assert_eq!(s.reconnect.phase, ReconnectPhase::Idle);
}

#[test]
fn double_cancel_reconnect_is_idempotent() {
    // Two Stop clicks (or a Stop that races the tab-close) must settle to the
    // same user-cancelled idle state, never a corrupted one.
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.reconnect("s1");
    store.reconnect_attempt("s1");

    store.cancel_reconnect("s1");
    store.cancel_reconnect("s1");

    let s = store.get("s1").unwrap();
    assert_eq!(s.status, SessionStatus::Disconnected);
    assert_eq!(s.end_reason, Some(EndReason::User));
    assert_eq!(s.reconnect.phase, ReconnectPhase::Idle);
}

// ── Phantom-resurrection guard after remove (SM-006) ─────────────────────────
//
// Only the `connect` fold creates a region entry. Every post-lifecycle fold must
// be a no-op for an id the store no longer tracks, so a late/async event arriving
// after the user already closed the tab (`remove`) can never resurrect a phantom
// `Connecting` entry for a session that is gone.

#[test]
fn a_late_dropped_after_remove_does_not_resurrect_a_phantom_entry() {
    // The user closed the tab (`remove`); a genuine link drop for that gone tab
    // lands late. It must not re-create the entry (SM-006).
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.remove("s1");
    assert!(store.get("s1").is_none());

    store.dropped("s1", Some("connection reset".to_string()));

    assert!(
        store.get("s1").is_none(),
        "a late `dropped` must not resurrect a removed session"
    );
}

#[test]
fn a_late_session_lost_after_remove_does_not_resurrect_a_phantom_entry() {
    // A resilient agent tab was closed (`remove`) while its recovery was still in
    // flight; the agent later reports the live session unrecoverable. The
    // `session_lost` fold must not re-create a phantom entry (SM-006).
    let store = deterministic_store();
    store.connect("tab-1");
    store.connected("tab-1");
    store.remove("tab-1");
    assert!(store.get("tab-1").is_none());

    store.session_lost("tab-1", Some("gone".to_string()));

    assert!(
        store.get("tab-1").is_none(),
        "a late `session_lost` must not resurrect a removed session"
    );
}

#[test]
fn late_post_lifecycle_folds_after_remove_never_resurrect_the_entry() {
    // The full set of post-lifecycle folds SM-006 converts to no-op-on-unknown:
    // each, arriving after `remove`, must leave the session absent. (`connect` is
    // deliberately excluded — it is the one fold that legitimately creates.)
    for fold in [
        SessionLifecycleStore::connected as fn(&SessionLifecycleStore, &str),
        SessionLifecycleStore::disconnect,
        SessionLifecycleStore::reconnect,
        SessionLifecycleStore::cancel_reconnect,
    ] {
        let store = deterministic_store();
        store.connect("s1");
        store.connected("s1");
        store.remove("s1");

        fold(&store, "s1");

        assert!(
            store.get("s1").is_none(),
            "a post-lifecycle fold after remove must not resurrect a phantom entry"
        );
    }

    // The message-carrying folds, exercised separately.
    for fold in [
        SessionLifecycleStore::dropped as fn(&SessionLifecycleStore, &str, Option<String>),
        SessionLifecycleStore::connect_failed,
        SessionLifecycleStore::session_lost,
    ] {
        let store = deterministic_store();
        store.connect("s1");
        store.connected("s1");
        store.remove("s1");

        fold(&store, "s1", Some("boom".to_string()));

        assert!(
            store.get("s1").is_none(),
            "a post-lifecycle fold after remove must not resurrect a phantom entry"
        );
    }
}

#[test]
fn cancel_reconnect_after_giveup_lands_the_user_dismissed_idle_state() {
    // A cancel arriving after the loop already exhausted its budget (terminal
    // `Failed`) is a no-op on the loop (already `Gaveup`) and simply records the
    // user-dismissed idle state — it must not panic or leave an active loop.
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.reconnect("s1");
    // Exhaust the DEFAULT_BACKOFF budget (10 attempts) → terminal Failed / Gaveup.
    for _ in 0..10 {
        store.reconnect_attempt("s1");
        store.reconnect_failed("s1", None);
    }
    assert_eq!(
        store.get("s1").unwrap().reconnect.phase,
        ReconnectPhase::Gaveup
    );

    store.cancel_reconnect("s1");

    let s = store.get("s1").unwrap();
    assert_eq!(s.reconnect.phase, ReconnectPhase::Idle);
    assert_eq!(s.status, SessionStatus::Disconnected);
    assert_eq!(s.end_reason, Some(EndReason::User));
}

// ── Single-attach eviction (SM-003) ──────────────────────────────────────────
//
// Maintainer decision (2026-09-26): only one desktop controls a daemon session at
// a time. The desktop that loses control folds the explicit, sticky `Evicted`
// state — never Disconnected / Reconnecting — and nothing automatic leaves it (an
// auto-reconnect would re-take control and ping-pong ownership). Only an explicit
// Reclaim, a fresh user connect, a user disconnect or closing the tab does.

/// A live tab that another desktop has just taken over.
fn evicted_store() -> SessionLifecycleStore {
    let store = deterministic_store();
    store.connect("tab-1");
    store.connected("tab-1");
    store.set_backend_session_id("tab-1", Some("backend-1".to_string()));
    store.evicted("tab-1", Some("taken over".to_string()));
    store
}

#[test]
fn eviction_folds_explicit_evicted_state_not_a_disconnect() {
    let store = evicted_store();
    let s = store.get("tab-1").unwrap();
    assert_eq!(s.status, SessionStatus::Evicted);
    assert_eq!(s.reconnect.phase, ReconnectPhase::Idle, "no loop is armed");
    assert_eq!(s.end_reason, None);
    assert_eq!(s.error.as_deref(), Some("taken over"));
    // The session is alive elsewhere and a Reclaim re-takes the same one.
    assert_eq!(s.backend_session_id.as_deref(), Some("backend-1"));
    assert_eq!(
        store.snapshot()["sessions"]["tab-1"]["status"],
        serde_json::json!("evicted")
    );
}

#[test]
fn evicted_is_sticky_against_every_automatic_fold() {
    let store = evicted_store();
    store.reconnect("tab-1");
    store.reconnect_attempt("tab-1");
    store.reconnect_failed("tab-1", Some("x".to_string()));
    store.agent_transport_reconnecting("tab-1", Some("link down".to_string()));
    store.dropped("tab-1", Some("eof".to_string()));
    store.session_lost("tab-1", Some("not recovered here".to_string()));
    store.connect_failed("tab-1", Some("gave up".to_string()));
    store.connected("tab-1");
    let s = store.get("tab-1").unwrap();
    assert_eq!(
        s.status,
        SessionStatus::Evicted,
        "no automatic fold may leave Evicted (it would ping-pong control)"
    );
    assert_eq!(
        s.reconnect.phase,
        ReconnectPhase::Idle,
        "the reconnect engine never arms from Evicted"
    );
    assert_eq!(s.error.as_deref(), Some("taken over"));
}

#[test]
fn reclaim_resolves_evicted_back_to_connected() {
    let store = evicted_store();
    store.reclaimed("tab-1");
    let s = store.get("tab-1").unwrap();
    assert_eq!(s.status, SessionStatus::Connected);
    assert_eq!(s.error, None);
    assert_eq!(s.backend_session_id.as_deref(), Some("backend-1"));
}

#[test]
fn reclaim_is_a_noop_unless_evicted() {
    let store = deterministic_store();
    store.connect("tab-1");
    store.reclaimed("tab-1");
    assert_eq!(store.status("tab-1"), Some(SessionStatus::Connecting));
    // A stale reclaim result for a tab the user disconnected meanwhile must not
    // resurrect it.
    let store = evicted_store();
    store.disconnect("tab-1");
    store.reclaimed("tab-1");
    assert_eq!(store.status("tab-1"), Some(SessionStatus::Disconnected));
    // Unknown tab: no phantom entry.
    store.reclaimed("ghost");
    assert_eq!(store.status("ghost"), None);
}

#[test]
fn user_actions_still_leave_evicted() {
    let store = evicted_store();
    store.disconnect("tab-1");
    assert_eq!(store.status("tab-1"), Some(SessionStatus::Disconnected));

    let store = evicted_store();
    store.connect("tab-1");
    assert_eq!(store.status("tab-1"), Some(SessionStatus::Connecting));

    let store = evicted_store();
    store.remove("tab-1");
    assert_eq!(store.status("tab-1"), None);
}

#[test]
fn eviction_of_an_unknown_tab_is_a_noop() {
    let store = deterministic_store();
    store.evicted("ghost", None);
    assert_eq!(store.status("ghost"), None);
}

#[test]
fn eviction_mid_reconnect_stops_the_loop() {
    let store = deterministic_store();
    store.connect("tab-1");
    store.connected("tab-1");
    store.reconnect("tab-1");
    assert_eq!(
        store.reconnect_state("tab-1").map(|r| r.phase),
        Some(ReconnectPhase::Waiting)
    );
    store.evicted("tab-1", None);
    let s = store.get("tab-1").unwrap();
    assert_eq!(s.status, SessionStatus::Evicted);
    assert_eq!(s.reconnect.phase, ReconnectPhase::Idle);
}

// ── files-only (#4078) ────────────────────────────────────────────────

#[test]
fn files_only_marks_a_live_session_without_touching_status_or_the_loop() {
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.files_only("s1");
    let entry = store.get("s1").unwrap();
    assert!(entry.files_only);
    assert_eq!(entry.status, SessionStatus::Connected);
    assert_eq!(entry.reconnect, INITIAL_RECONNECT_STATE);
    // A late `connected` (the command's own fold) keeps the verdict.
    store.connected("s1");
    assert!(store.get("s1").unwrap().files_only);
}

#[test]
fn files_only_serializes_as_files_only_and_is_omitted_when_false() {
    let store = deterministic_store();
    store.connect("s1");
    assert!(store.snapshot()["sessions"]["s1"]
        .get("filesOnly")
        .is_none());
    store.files_only("s1");
    assert_eq!(store.snapshot()["sessions"]["s1"]["filesOnly"], true);
}

#[test]
fn files_only_on_an_unknown_session_is_a_noop() {
    let store = deterministic_store();
    store.files_only("ghost");
    assert!(store.get("ghost").is_none());
}

#[test]
fn ending_or_restarting_a_session_clears_files_only() {
    let store = deterministic_store();
    let fresh = |id: &str| {
        store.connect(id);
        store.connected(id);
        store.files_only(id);
    };
    fresh("a");
    store.disconnect("a");
    assert!(!store.get("a").unwrap().files_only);
    fresh("b");
    store.dropped("b", None);
    assert!(!store.get("b").unwrap().files_only);
    fresh("c");
    store.reconnect("c");
    assert!(!store.get("c").unwrap().files_only);
    fresh("d");
    store.connect("d");
    assert!(!store.get("d").unwrap().files_only);
}

// ── plugin process exit (#4188) ───────────────────────────────────────

fn crashed_plugin() -> PluginSessionExit {
    PluginSessionExit {
        plugin_id: "acme".into(),
        plugin_name: "Acme Modbus".into(),
        kind: "crashed".into(),
        message: "plugin process exited: signal SIGSEGV (segmentation fault)".into(),
    }
}

#[test]
fn a_plugin_exit_is_recorded_alongside_the_drop_and_serialized() {
    let store = deterministic_store();
    store.connect("tab-p");
    store.connected("tab-p");
    store.dropped("tab-p", None);
    store.plugin_exited("tab-p", crashed_plugin());
    let entry = store.get("tab-p").unwrap();
    assert_eq!(entry.plugin_exit, Some(crashed_plugin()));
    assert_eq!(entry.status, SessionStatus::Disconnected);
    let json = &store.snapshot()["sessions"]["tab-p"]["pluginExit"];
    assert_eq!(json["pluginId"], "acme");
    assert_eq!(json["kind"], "crashed");
    assert!(json["message"].as_str().unwrap().contains("SIGSEGV"));
}

#[test]
fn a_plugin_exit_is_omitted_until_set_and_cleared_by_a_reconnect() {
    let store = deterministic_store();
    store.connect("tab-p");
    store.connected("tab-p");
    assert!(store.snapshot()["sessions"]["tab-p"]
        .get("pluginExit")
        .is_none());
    store.plugin_exited("tab-p", crashed_plugin());
    // "Restart session" reconnects the tab: the crash no longer applies.
    store.connect("tab-p");
    assert_eq!(store.get("tab-p").unwrap().plugin_exit, None);
    store.connected("tab-p");
    store.plugin_exited("tab-p", crashed_plugin());
    store.reconnect("tab-p");
    assert_eq!(store.get("tab-p").unwrap().plugin_exit, None);
}

#[test]
fn a_plugin_exit_for_an_unknown_session_is_a_noop() {
    let store = deterministic_store();
    store.plugin_exited("ghost", crashed_plugin());
    assert!(store.get("ghost").is_none());
}

// ── SM2-002 (#4305): agent-recovery folds respect the current status ────────

/// Every status a recovery fold may find a tab in, built from a fresh entry.
fn store_with_status(id: &str, status: SessionStatus) -> SessionLifecycleStore {
    let store = deterministic_store();
    store.connect(id);
    match status {
        SessionStatus::Connecting => {}
        SessionStatus::Connected => store.connected(id),
        SessionStatus::Disconnected => store.disconnect(id),
        SessionStatus::Reconnecting => store.agent_transport_reconnecting(id, None),
        SessionStatus::Failed => store.connect_failed(id, Some("refused".into())),
        SessionStatus::AuthFailed => store.connect_auth_failed(id, Some("denied".into())),
        SessionStatus::SessionLost => store.session_lost(id, Some("gone".into())),
        SessionStatus::Evicted => store.evicted(id, Some("taken".into())),
    }
    assert_eq!(store.status(id), Some(status));
    store
}

const ALL_STATUSES: [SessionStatus; 8] = [
    SessionStatus::Connecting,
    SessionStatus::Connected,
    SessionStatus::Disconnected,
    SessionStatus::Reconnecting,
    SessionStatus::Failed,
    SessionStatus::AuthFailed,
    SessionStatus::SessionLost,
    SessionStatus::Evicted,
];

#[test]
fn session_lost_if_reconnecting_only_settles_a_tab_awaiting_recovery() {
    for status in ALL_STATUSES {
        let store = store_with_status("s1", status);
        let before = store.get("s1").unwrap();
        let applied = store.session_lost_if_reconnecting("s1", Some("lost".into()));
        if status == SessionStatus::Reconnecting {
            assert!(applied);
            assert_eq!(store.status("s1"), Some(SessionStatus::SessionLost));
        } else {
            assert!(!applied, "{status:?} must not be relabelled lost");
            assert_eq!(store.get("s1").unwrap(), before, "{status:?} untouched");
        }
    }
    assert!(!deterministic_store().session_lost_if_reconnecting("nope", None));
}

#[test]
fn connect_failed_if_reconnecting_only_settles_a_tab_awaiting_recovery() {
    for status in ALL_STATUSES {
        let store = store_with_status("s1", status);
        let before = store.get("s1").unwrap();
        let applied = store.connect_failed_if_reconnecting("s1", Some("gave up".into()));
        if status == SessionStatus::Reconnecting {
            assert!(applied);
            let after = store.get("s1").unwrap();
            assert_eq!(after.status, SessionStatus::Failed);
            assert_eq!(after.error.as_deref(), Some("gave up"));
        } else {
            assert!(!applied, "{status:?} must not be relabelled failed");
            assert_eq!(store.get("s1").unwrap(), before, "{status:?} untouched");
        }
    }
    assert!(!deterministic_store().connect_failed_if_reconnecting("nope", None));
}

#[test]
fn agent_transport_reconnecting_never_refolds_an_ended_tab() {
    for status in ALL_STATUSES {
        let store = store_with_status("s1", status);
        let before = store.get("s1").unwrap();
        store.agent_transport_reconnecting("s1", Some("reset".into()));
        let live = matches!(
            status,
            SessionStatus::Connecting | SessionStatus::Connected | SessionStatus::Reconnecting
        );
        if live {
            assert_eq!(store.status("s1"), Some(SessionStatus::Reconnecting));
        } else {
            assert_eq!(store.get("s1").unwrap(), before, "{status:?} untouched");
        }
    }
}

// ── #4459: user agent end folds live tabs; no redrive afterwards ─────────────

#[test]
fn disconnect_if_live_ends_only_live_tabs() {
    let store = deterministic_store();
    store.connect("connecting");
    store.connect("connected");
    store.connected("connected");
    store.connect("reconnecting");
    store.connected("reconnecting");
    store.reconnect("reconnecting");
    for tab in ["connecting", "connected", "reconnecting"] {
        assert!(store.disconnect_if_live(tab), "{tab} is live");
        let life = store.get(tab).unwrap();
        assert_eq!(life.status, SessionStatus::Disconnected, "{tab}");
        assert_eq!(life.end_reason, Some(EndReason::User), "{tab}");
        assert_eq!(life.reconnect.phase, ReconnectPhase::Idle, "{tab}");
    }

    store.connect("failed");
    store.connect_failed("failed", Some("refused".to_string()));
    store.connect("lost");
    store.session_lost("lost", None);
    store.connect("evicted");
    store.evicted("evicted", None);
    for tab in ["failed", "lost", "evicted"] {
        let before = store.get(tab).unwrap();
        assert!(!store.disconnect_if_live(tab), "{tab} already ended");
        assert_eq!(store.get(tab).unwrap(), before, "{tab} untouched");
    }
    assert!(!store.disconnect_if_live("unknown"));
    assert!(store.get("unknown").is_none(), "no phantom entry");
}

#[test]
fn reconnect_never_leaves_a_user_end_auth_failure_or_lost_session() {
    let store = deterministic_store();
    store.connect("user");
    store.connected("user");
    store.disconnect("user");
    store.connect("auth");
    store.connect_auth_failed("auth", Some("denied".to_string()));
    store.connect("lost");
    store.session_lost("lost", None);
    for tab in ["user", "auth", "lost"] {
        let before = store.get(tab).unwrap();
        store.reconnect(tab);
        assert_eq!(store.get(tab).unwrap(), before, "{tab}: no loop armed");
    }
}

#[test]
fn reconnect_still_arms_after_an_unexpected_drop_or_a_failure() {
    let store = deterministic_store();
    store.connect("dropped");
    store.connected("dropped");
    store.dropped("dropped", None);
    store.connect("failed");
    store.connect_failed("failed", None);
    for tab in ["dropped", "failed"] {
        store.reconnect(tab);
        let life = store.get(tab).unwrap();
        assert_eq!(life.status, SessionStatus::Reconnecting, "{tab}");
        assert_eq!(life.reconnect.phase, ReconnectPhase::Waiting, "{tab}");
    }
}

// ── #4713: an agent reconnect give-up stays Failed until the user acts ───────

/// A tab whose agent's in-task reconnect gave up (`Reconnecting` → `Failed`).
fn agent_gave_up_tab(store: &SessionLifecycleStore, tab: &str) {
    store.connect(tab);
    store.connected(tab);
    store.agent_transport_reconnecting(tab, Some("transport closed".to_string()));
    assert!(store.connect_failed_if_reconnecting(tab, Some("gave up".to_string())));
    assert_eq!(store.status(tab), Some(SessionStatus::Failed));
}

#[test]
fn a_late_resilient_drop_never_rearms_an_agent_give_up() {
    let store = deterministic_store();
    agent_gave_up_tab(&store, "tab");
    let before = store.get("tab").unwrap();
    store.reconnect("tab");
    assert_eq!(store.get("tab").unwrap(), before, "no redrive armed");
    assert_eq!(before.error.as_deref(), Some("gave up"));
    assert_eq!(before.reconnect.phase, ReconnectPhase::Idle);
}

#[test]
fn a_late_plain_drop_never_overwrites_an_agent_give_up() {
    let store = deterministic_store();
    agent_gave_up_tab(&store, "tab");
    let before = store.get("tab").unwrap();
    store.dropped("tab", None);
    assert_eq!(
        store.get("tab").unwrap(),
        before,
        "still Failed with its error"
    );
}

#[test]
fn a_user_reconnect_leaves_an_agent_give_up_and_later_drops_fold_again() {
    let store = deterministic_store();
    agent_gave_up_tab(&store, "tab");
    // The user's Reconnect is a fresh `connect`.
    store.connect("tab");
    assert_eq!(store.status("tab"), Some(SessionStatus::Connecting));
    store.connected("tab");
    // A genuine drop of the new session arms the redrive as usual.
    store.reconnect("tab");
    let life = store.get("tab").unwrap();
    assert_eq!(life.status, SessionStatus::Reconnecting);
    assert_eq!(life.reconnect.phase, ReconnectPhase::Waiting);

    agent_gave_up_tab(&store, "plain");
    store.connect("plain");
    store.connected("plain");
    store.dropped("plain", None);
    assert_eq!(store.status("plain"), Some(SessionStatus::Disconnected));
}

#[test]
fn a_plain_connect_failure_after_a_give_up_is_reconnectable_again() {
    let store = deterministic_store();
    agent_gave_up_tab(&store, "tab");
    // A later plain connect failure is not a give-up: the existing behaviour
    // (a drop may arm the loop from `Failed`) holds for it.
    store.connect_failed("tab", None);
    store.reconnect("tab");
    assert_eq!(store.status("tab"), Some(SessionStatus::Reconnecting));
}

#[test]
fn removing_a_gave_up_tab_forgets_the_give_up() {
    let store = deterministic_store();
    agent_gave_up_tab(&store, "tab");
    store.remove("tab");
    store.connect_failed("tab", None);
    assert!(store.get("tab").is_none(), "no phantom entry");
    store.connect("tab");
    store.connect_failed("tab", None);
    store.reconnect("tab");
    assert_eq!(store.status("tab"), Some(SessionStatus::Reconnecting));
}

// ── #5395: the last attempt's failure reason ─────────────────────────────────

/// A store with `s1` in a running loop whose first attempt failed with `reason`.
fn store_waiting_after_a_failed_attempt(reason: &str) -> SessionLifecycleStore {
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.reconnect("s1");
    store.reconnect_attempt("s1");
    store.reconnect_failed("s1", Some(reason.to_string()));
    store
}

#[test]
fn a_failed_attempt_keeps_its_reason_while_the_loop_waits() {
    let store = store_waiting_after_a_failed_attempt("Serial port /dev/ttyUSB0 is not present.");
    let s = store.get("s1").unwrap();
    assert_eq!(s.reconnect.phase, ReconnectPhase::Waiting);
    assert_eq!(
        s.last_attempt_error.as_deref(),
        Some("Serial port /dev/ttyUSB0 is not present.")
    );
    // Still waiting, so it is not the terminal error.
    assert_eq!(s.error, None);
}

#[test]
fn the_reason_survives_the_next_attempt_and_is_replaced_by_its_failure() {
    let store = store_waiting_after_a_failed_attempt("Serial port /dev/ttyUSB0 is not present.");
    store.reconnect_attempt("s1");
    assert_eq!(
        store.get("s1").unwrap().last_attempt_error.as_deref(),
        Some("Serial port /dev/ttyUSB0 is not present."),
        "kept while the next attempt is in flight"
    );
    store.reconnect_failed(
        "s1",
        Some("A different device (USB 1a86:7523) is on /dev/ttyUSB0. It was not opened.".into()),
    );
    assert_eq!(
        store.get("s1").unwrap().last_attempt_error.as_deref(),
        Some("A different device (USB 1a86:7523) is on /dev/ttyUSB0. It was not opened.")
    );
}

#[test]
fn a_successful_attempt_clears_the_reason() {
    let store = store_waiting_after_a_failed_attempt("port missing");
    store.reconnect_attempt("s1");
    store.connected("s1");
    assert_eq!(store.get("s1").unwrap().last_attempt_error, None);
}

#[test]
fn cancelling_the_loop_clears_the_reason() {
    let store = store_waiting_after_a_failed_attempt("port missing");
    store.cancel_reconnect("s1");
    assert_eq!(store.get("s1").unwrap().last_attempt_error, None);
}

#[test]
fn giving_up_moves_the_reason_to_the_terminal_error() {
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.reconnect("s1");
    let max = TERMINAL_RECONNECT_POLICY.max_attempts;
    for n in 1..max {
        store.reconnect_attempt("s1");
        store.reconnect_failed("s1", Some(format!("attempt {n} failed")));
    }
    store.reconnect_attempt("s1");
    store.reconnect_failed("s1", Some("last attempt failed".into()));
    let s = store.get("s1").unwrap();
    assert_eq!(s.status, SessionStatus::Failed);
    assert_eq!(s.error.as_deref(), Some("last attempt failed"));
    assert_eq!(s.last_attempt_error, None);
}

#[test]
fn a_restarted_loop_starts_without_a_stale_reason() {
    let store = store_waiting_after_a_failed_attempt("port missing");
    store.reconnect_attempt("s1");
    store.connected("s1");
    store.reconnect("s1");
    assert_eq!(store.get("s1").unwrap().last_attempt_error, None);
}

#[test]
fn the_reason_is_published_as_last_attempt_error() {
    let store = store_waiting_after_a_failed_attempt("port missing");
    let json = serde_json::to_value(store.get("s1").unwrap()).unwrap();
    assert_eq!(json["lastAttemptError"], "port missing");
    store.reconnect_attempt("s1");
    store.connected("s1");
    let json = serde_json::to_value(store.get("s1").unwrap()).unwrap();
    assert!(json.get("lastAttemptError").is_none(), "omitted when unset");
}

// ── The link's end cause (#5831) ─────────────────────────────────────────────

#[test]
fn the_end_cause_survives_the_reconnect_loop_and_its_give_up() {
    // The strip and the final overlay say why the session dropped, so the cause
    // outlives `reconnect` (which clears `exit`) and the give-up.
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.set_exit(
        "s1",
        Some(TerminalExit {
            reason: TerminalExitReason::Dropped,
            code: None,
        }),
    );
    store.set_end_cause("s1", Some(SessionEndCause::RemoteClosed));
    store.reconnect("s1");
    let s = store.get("s1").unwrap();
    assert_eq!(s.exit, None, "a restart clears the exit");
    assert_eq!(s.end_cause, Some(SessionEndCause::RemoteClosed));
    assert_eq!(
        store.snapshot()["sessions"]["s1"]["endCause"],
        serde_json::json!("remote_closed")
    );

    store.cancel_reconnect("s1");
    assert_eq!(
        store.get("s1").unwrap().end_cause,
        Some(SessionEndCause::RemoteClosed)
    );
}

#[test]
fn a_fresh_or_successful_connect_clears_the_end_cause() {
    let store = deterministic_store();
    store.connect("s1");
    store.connected("s1");
    store.set_end_cause("s1", Some(SessionEndCause::Timeout));
    store.connected("s1");
    assert_eq!(store.get("s1").unwrap().end_cause, None);

    store.set_end_cause("s1", Some(SessionEndCause::IoError));
    store.connect("s1");
    assert_eq!(store.get("s1").unwrap().end_cause, None);
    assert!(store.snapshot()["sessions"]["s1"].get("endCause").is_none());
}

#[test]
fn an_exit_without_a_cause_clears_an_earlier_one_and_unknown_tabs_are_ignored() {
    let store = deterministic_store();
    store.connect("s1");
    store.set_end_cause("s1", Some(SessionEndCause::DeviceGone));
    store.set_end_cause("s1", None);
    assert_eq!(store.get("s1").unwrap().end_cause, None);
    store.set_end_cause("ghost", Some(SessionEndCause::IoError));
    assert!(store.get("ghost").is_none(), "no phantom entry");
}

#[test]
fn a_dropped_exit_does_not_land_on_the_reconnect_loop_it_armed() {
    // #6567: a resilient drop (a serial port that vanished) is folded
    // `reconnect` at the backend source first; the client's `session.exited`
    // for the same drop arrives after it, then its `session.reconnect`. The
    // dropped exit must not show on the running loop in between: a reconnecting
    // tab is not exited, whichever of the two client writes the region shows.
    let store = deterministic_store();
    store.connect("tab-1");
    store.connected("tab-1");
    store.reconnect("tab-1");
    store.set_exit(
        "tab-1",
        Some(TerminalExit {
            reason: TerminalExitReason::Dropped,
            code: None,
        }),
    );
    let s = store.get("tab-1").unwrap();
    assert_eq!(s.status, SessionStatus::Reconnecting);
    assert_eq!(s.exit, None);

    // Also while an attempt is in flight.
    store.reconnect_attempt("tab-1");
    assert_eq!(
        store.reconnect_state("tab-1").map(|r| r.phase),
        Some(ReconnectPhase::Connecting)
    );
    store.set_exit(
        "tab-1",
        Some(TerminalExit {
            reason: TerminalExitReason::Dropped,
            code: None,
        }),
    );
    assert_eq!(store.get("tab-1").unwrap().exit, None);
}

#[test]
fn a_dropped_exit_still_lands_on_an_ended_or_agent_held_reconnect() {
    // The guard covers only the desktop's own running loop. After it gave up,
    // the exit is recorded as before.
    let store = deterministic_store();
    store.connect("tab-1");
    store.connected("tab-1");
    store.dropped("tab-1", None);
    store.set_exit(
        "tab-1",
        Some(TerminalExit {
            reason: TerminalExitReason::Dropped,
            code: None,
        }),
    );
    assert!(store.get("tab-1").unwrap().exit.is_some());

    // An agent transport break keeps the loop idle (#2556): its exit is kept.
    store.connect("tab-2");
    store.connected("tab-2");
    store.agent_transport_reconnecting("tab-2", None);
    store.set_exit(
        "tab-2",
        Some(TerminalExit {
            reason: TerminalExitReason::Dropped,
            code: None,
        }),
    );
    assert!(store.get("tab-2").unwrap().exit.is_some());
}
