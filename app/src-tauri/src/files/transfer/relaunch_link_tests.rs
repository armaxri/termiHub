//! Tests for transfers that follow their session's reconnect (#9131).
//!
//! They drive the real session-lifecycle store through a drop, a reconnect
//! and a give-up, and the real wait list and persisted queue, so the parked
//! row, the resume onto the new session and the failure with its cause are
//! each checked where they are decided.

use super::*;
use crate::files::transfer::persist::PersistedTransferStatus;
use crate::files::transfer::relaunch::{plan_from_record, RelaunchPlan};
use crate::files::transfer::{TransferDirection, MAX_RETRIES};
use tempfile::TempDir;

const TAB: &str = "tab-1";
const DROPPED: &str = "sess-old";

fn record(id: &str) -> PersistedTransfer {
    PersistedTransfer {
        transfer_id: id.to_string(),
        session_id: DROPPED.to_string(),
        direction: TransferDirection::Download,
        file_name: "deploy.tar.gz".to_string(),
        remote_path: "/srv/deploy.tar.gz".to_string(),
        local_path: Some("/home/user/deploy.tar.gz".to_string()),
        status: PersistedTransferStatus::Active,
        transferred: 4096,
        total: 8192,
        resume_offset: 4096,
        created_at_ms: 1_000,
        updated_at_ms: 2_000,
        docker: None,
        group_id: None,
        folder_paste_id: None,
        source_mtime: None,
        remote_source: None,
        saved_connection_id: None,
        agent: None,
        graphical: None,
        no_clobber: false,
        folder_group: None,
    }
}

/// The final failure of a transfer whose connection was lost.
fn lost(id: &str) -> TransferProgress {
    TransferProgress {
        transfer_id: id.to_string(),
        session_id: DROPPED.to_string(),
        direction: TransferDirection::Download,
        file_name: "deploy.tar.gz".to_string(),
        path: "/srv/deploy.tar.gz".to_string(),
        transferred: 4096,
        total: 8192,
        phase: TransferPhase::Error,
        message: Some("Connection reset by peer".to_string()),
        state: TransferStateTag::Failed,
        speed: 0,
        total_bytes: 8192,
        eta_secs: None,
        attempt: MAX_RETRIES,
        max_attempts: MAX_RETRIES,
        in_place: false,
        code: Some(CONNECTION_LOST),
        side: Some(TransferSide::Remote),
    }
}

/// A store holding a tab whose session `DROPPED` was live, then dropped.
fn dropped_tab() -> SessionLifecycleStore {
    let store = SessionLifecycleStore::new();
    store.connect(TAB);
    store.connected(TAB);
    store.set_backend_session_id(TAB, Some(DROPPED.to_string()));
    store.reconnect(TAB);
    store
}

fn persist_with(record: &PersistedTransfer) -> (TempDir, TransferPersistenceManager) {
    let dir = TempDir::new().expect("temp dir");
    let persist = TransferPersistenceManager::new_test(dir.path());
    persist.record_registration(
        &record.transfer_id,
        &record.session_id,
        record.direction,
        &record.file_name,
        &record.remote_path,
        record.local_path.clone(),
        record.total,
    );
    // The parked row: paused at its checkpoint.
    persist.note_progress(
        &record.transfer_id,
        PersistedTransferStatus::Paused,
        record.transferred,
        record.total,
        false,
        None,
    );
    (dir, persist)
}

// ── what the tab's lifecycle says ────────────────────────────────────────────

#[test]
fn a_reconnecting_or_dropped_session_is_waited_for() {
    let store = dropped_tab();
    assert_eq!(
        link_verdict(store.get(TAB).as_ref(), DROPPED),
        LinkVerdict::Wait
    );
    // A non-resilient tab lands in Disconnected and offers Reconnect.
    store.dropped(TAB, Some("reset".to_string()));
    assert_eq!(
        link_verdict(store.get(TAB).as_ref(), DROPPED),
        LinkVerdict::Wait
    );
}

#[test]
fn the_session_is_back_once_the_tab_runs_a_new_one() {
    let store = dropped_tab();
    store.connected(TAB);
    store.set_backend_session_id(TAB, Some("sess-new".to_string()));
    assert_eq!(
        link_verdict(store.get(TAB).as_ref(), DROPPED),
        LinkVerdict::Back("sess-new".to_string())
    );
}

#[test]
fn a_tab_still_on_the_dropped_session_has_not_seen_the_drop_yet() {
    let store = SessionLifecycleStore::new();
    store.connect(TAB);
    store.connected(TAB);
    store.set_backend_session_id(TAB, Some(DROPPED.to_string()));
    assert_eq!(
        link_verdict(store.get(TAB).as_ref(), DROPPED),
        LinkVerdict::Wait
    );
}

#[test]
fn a_given_up_session_ends_the_wait() {
    // The tab was closed.
    assert_eq!(link_verdict(None, DROPPED), LinkVerdict::GaveUp);
    // The session is lost for good.
    let store = dropped_tab();
    store.session_lost(TAB, None);
    assert_eq!(
        link_verdict(store.get(TAB).as_ref(), DROPPED),
        LinkVerdict::GaveUp
    );
    // The reconnect failed.
    let store = dropped_tab();
    store.connect(TAB);
    store.connect_failed(TAB, Some("refused".to_string()));
    assert_eq!(
        link_verdict(store.get(TAB).as_ref(), DROPPED),
        LinkVerdict::GaveUp
    );
    // The user disconnected.
    let store = dropped_tab();
    store.disconnect(TAB);
    assert_eq!(
        link_verdict(store.get(TAB).as_ref(), DROPPED),
        LinkVerdict::GaveUp
    );
}

// ── which failures park ──────────────────────────────────────────────────────

#[test]
fn a_lost_connection_on_a_dropped_session_parks_on_its_tab() {
    let store = dropped_tab();
    let record = record("t1");
    let tab = park_tab(
        &lost("t1"),
        Some(&record),
        Some(TAB),
        false,
        store.get(TAB).as_ref(),
    );
    assert_eq!(tab.as_deref(), Some(TAB));
}

#[test]
fn a_failure_that_is_not_a_lost_connection_does_not_park() {
    let store = dropped_tab();
    let record = record("t1");
    let mut refused = lost("t1");
    refused.code = Some("permission_denied");
    assert_eq!(
        park_tab(
            &refused,
            Some(&record),
            Some(TAB),
            false,
            store.get(TAB).as_ref()
        ),
        None
    );
    let mut retrying = lost("t1");
    retrying.state = TransferStateTag::Active;
    assert_eq!(
        park_tab(
            &retrying,
            Some(&record),
            Some(TAB),
            false,
            store.get(TAB).as_ref()
        ),
        None
    );
}

#[test]
fn a_lost_transfer_channel_on_a_live_session_fails_as_before() {
    let store = dropped_tab();
    let record = record("t1");
    assert_eq!(
        park_tab(
            &lost("t1"),
            Some(&record),
            Some(TAB),
            true,
            store.get(TAB).as_ref()
        ),
        None
    );
}

#[test]
fn a_session_without_a_tab_or_record_or_hope_does_not_park() {
    let store = dropped_tab();
    let record = record("t1");
    let lifecycle = store.get(TAB);
    assert_eq!(
        park_tab(&lost("t1"), Some(&record), None, false, lifecycle.as_ref()),
        None
    );
    assert_eq!(
        park_tab(&lost("t1"), None, Some(TAB), false, lifecycle.as_ref()),
        None
    );
    store.session_lost(TAB, None);
    assert_eq!(
        park_tab(
            &lost("t1"),
            Some(&record),
            Some(TAB),
            false,
            store.get(TAB).as_ref()
        ),
        None
    );
}

#[test]
fn the_parked_row_is_paused_with_the_reason_and_keeps_its_cause() {
    let parked = parked_progress(&lost("t1"));
    assert_eq!(parked.state, TransferStateTag::Paused);
    assert_eq!(parked.message.as_deref(), Some(LINK_WAIT_REASON));
    assert_eq!(parked.code, Some(CONNECTION_LOST));
    assert_eq!(parked.transferred, 4096);
    // The durable queue keeps a paused record (with its offset), never
    // prunes it as it would a failed one.
    assert!(!PersistedTransferStatus::from(parked.state).is_terminal());
}

// ── settling the wait ────────────────────────────────────────────────────────

#[test]
fn the_transfer_resumes_on_the_reconnected_session_from_its_checkpoint() {
    let record = record("t1");
    let (_dir, persist) = persist_with(&record);
    let waits = persist.credential_waits();
    waits.wait_for_link("t1", TAB, DROPPED);

    let store = dropped_tab();
    let verdict = link_verdict(store.get(TAB).as_ref(), DROPPED);
    assert!(matches!(
        settle_link_wait(waits, &persist, "t1", verdict),
        LinkStep::Keep
    ));

    store.connected(TAB);
    store.set_backend_session_id(TAB, Some("sess-new".to_string()));
    let verdict = link_verdict(store.get(TAB).as_ref(), DROPPED);
    assert!(matches!(
        settle_link_wait(waits, &persist, "t1", verdict),
        LinkStep::Resume
    ));
    assert!(waits.link_wait("t1").is_none(), "it left the list");

    let rebound = persist.get_record("t1").expect("record kept");
    match plan_from_record(&rebound) {
        RelaunchPlan::Session {
            session_id, offset, ..
        } => {
            assert_eq!(session_id, "sess-new", "relaunched over the new session");
            assert_eq!(offset, 4096, "from its checkpoint");
        }
        other => panic!("expected a session relaunch, got {other:?}"),
    }
}

#[test]
fn a_given_up_session_fails_the_transfer_with_the_connection_reason() {
    let record = record("t1");
    let (_dir, persist) = persist_with(&record);
    let waits = persist.credential_waits();
    waits.wait_for_link("t1", TAB, DROPPED);

    let store = dropped_tab();
    store.session_lost(TAB, None);
    let verdict = link_verdict(store.get(TAB).as_ref(), DROPPED);
    let LinkStep::Fail(failed) = settle_link_wait(waits, &persist, "t1", verdict) else {
        panic!("a given-up session fails the transfer");
    };
    assert_eq!(failed.state, TransferStateTag::Failed);
    assert_eq!(failed.code, Some(CONNECTION_LOST));
    assert_eq!(failed.side, Some(TransferSide::Remote));
    assert_eq!(failed.message.as_deref(), Some(LINK_GAVE_UP_REASON));
    assert!(waits.link_wait("t1").is_none());
}

#[test]
fn a_transfer_the_user_resumed_or_cancelled_is_left_alone() {
    let record = record("t1");
    let (_dir, persist) = persist_with(&record);
    let waits = persist.credential_waits();
    waits.wait_for_link("t1", TAB, DROPPED);
    waits.forget("t1");
    let verdict = LinkVerdict::Back("sess-new".to_string());
    assert!(matches!(
        settle_link_wait(waits, &persist, "t1", verdict),
        LinkStep::Gone
    ));
    assert_eq!(
        persist.get_record("t1").expect("record").session_id,
        DROPPED,
        "not rebound"
    );
}

#[test]
fn the_tab_of_a_live_session_is_remembered_past_its_drop() {
    let waits = CredentialWaits::default();
    waits.note_session_tab(DROPPED, TAB);
    assert_eq!(waits.session_tab(DROPPED).as_deref(), Some(TAB));
    assert_eq!(waits.session_tab("other"), None);
}
