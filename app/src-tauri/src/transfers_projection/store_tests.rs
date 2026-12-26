//! Unit tests for the [`TransferStore`] transitions and folds (#2229).
//!
//! Drives the store directly and asserts on the typed [`TransferEntry`] records,
//! covering the `queued → active → completed | failed | cancelled` lifecycle, the
//! derived percent/throughput folds (mirroring `app/src/types/transfer.ts`), and the
//! whole-slice `replace` mirror.

use std::collections::HashMap;

use serde_json::json;

use super::{TransferDirection, TransferProgress, TransferQueueState, TransferSeed, TransferStore};

// ── Fixtures ─────────────────────────────────────────────────────────────────

fn seed(id: &str) -> TransferSeed {
    TransferSeed {
        id: id.to_string(),
        session_id: "sess-1".to_string(),
        direction: TransferDirection::Download,
        name: "data.csv".to_string(),
        path: Some("/remote/data.csv".to_string()),
        local_path: None,
        total_bytes: Some(1000),
        group: None,
    }
}

/// A `transfer-progress` event using the rich #1336 fields.
fn progress(id: &str, state: TransferQueueState, transferred: u64) -> TransferProgress {
    TransferProgress {
        transfer_id: id.to_string(),
        session_id: "sess-1".to_string(),
        direction: TransferDirection::Download,
        file_name: "data.csv".to_string(),
        path: Some("/remote/data.csv".to_string()),
        transferred,
        total: 1000,
        phase: super::TransferPhase::Transferring,
        message: None,
        state: Some(state),
        speed: None,
        eta_secs: None,
        total_bytes: Some(1000),
        attempt: None,
        max_attempts: None,
        in_place: None,
        code: None,
        side: None,
    }
}

// ── Tests ────────────────────────────────────────────────────────────────────

#[test]
fn a_fresh_store_snapshots_empty() {
    let store = TransferStore::new();
    assert_eq!(store.snapshot(), json!({ "queue": {}, "minimized": false }));
}

#[test]
fn seed_creates_a_queued_row() {
    let store = TransferStore::new();
    store.seed(&seed("t1"), 1_000);

    let entry = store.get("t1").expect("row exists");
    assert_eq!(entry.state, TransferQueueState::Queued);
    assert_eq!(entry.transferred, 0);
    assert_eq!(entry.total_bytes, Some(1000));
    assert_eq!(entry.percent, None);
    assert_eq!(entry.speed_bytes_per_sec, None);
    assert_eq!(entry.path.as_deref(), Some("/remote/data.csv"));
    assert_eq!(entry.updated_at, 1_000);
}

#[test]
fn a_downloads_local_destination_survives_every_progress_event() {
    // The seed is the only place the destination is known (#5834); the events
    // that follow never carry it, so the finished row must keep it.
    let store = TransferStore::new();
    let mut s = seed("t1");
    s.local_path = Some("/Users/me/Downloads/data.csv".to_string());
    store.seed(&s, 1_000);
    store.progress(&progress("t1", TransferQueueState::Active, 500), 2_000);
    store.progress(&progress("t1", TransferQueueState::Completed, 1000), 3_000);

    let entry = store.get("t1").unwrap();
    assert_eq!(entry.state, TransferQueueState::Completed);
    assert_eq!(
        entry.local_path.as_deref(),
        Some("/Users/me/Downloads/data.csv")
    );
    let snap = store.snapshot();
    assert_eq!(
        snap["queue"]["t1"]["localPath"],
        json!("/Users/me/Downloads/data.csv")
    );
}

#[test]
fn a_row_without_a_local_destination_serializes_without_one() {
    let store = TransferStore::new();
    store.seed(&seed("t1"), 1_000);
    assert!(store.snapshot()["queue"]["t1"].get("localPath").is_none());
}

#[test]
fn seed_is_idempotent_and_never_overwrites_an_advanced_row() {
    let store = TransferStore::new();
    store.seed(&seed("t1"), 1_000);
    store.progress(&progress("t1", TransferQueueState::Active, 500), 2_000);

    // A late seed for the same id must not clobber the active row back to queued.
    store.seed(&seed("t1"), 3_000);
    let entry = store.get("t1").unwrap();
    assert_eq!(entry.state, TransferQueueState::Active);
    assert_eq!(entry.transferred, 500);
}

#[test]
fn a_late_seed_gives_a_finished_download_its_local_destination() {
    // A small download can finish before the frontend's seed arrives (#7310):
    // the events made the row, and only the seed knows where the file went.
    let store = TransferStore::new();
    store.progress(&progress("t1", TransferQueueState::Completed, 1000), 1_000);
    assert_eq!(store.get("t1").unwrap().local_path, None);

    let mut s = seed("t1");
    s.local_path = Some("/home/me/Downloads/data.csv".to_string());
    store.seed(&s, 2_000);

    let entry = store.get("t1").unwrap();
    assert_eq!(entry.state, TransferQueueState::Completed);
    assert_eq!(entry.transferred, 1000);
    assert_eq!(
        entry.local_path.as_deref(),
        Some("/home/me/Downloads/data.csv")
    );
    assert_eq!(
        store.snapshot()["queue"]["t1"]["localPath"],
        json!("/home/me/Downloads/data.csv")
    );
}

#[test]
fn enrich_fills_an_existing_row_but_never_inserts_one() {
    let store = TransferStore::new();
    let mut s = seed("t1");
    s.local_path = Some("/home/me/Downloads/data.csv".to_string());
    // No row yet: a seed for a transfer the engine no longer runs adds nothing.
    store.enrich(&s);
    assert!(store.get("t1").is_none());

    store.progress(&progress("t1", TransferQueueState::Completed, 1000), 1_000);
    store.enrich(&s);
    let entry = store.get("t1").unwrap();
    assert_eq!(entry.state, TransferQueueState::Completed);
    assert_eq!(
        entry.local_path.as_deref(),
        Some("/home/me/Downloads/data.csv")
    );
}

#[test]
fn a_late_seed_never_replaces_a_known_local_destination() {
    let store = TransferStore::new();
    let mut first = seed("t1");
    first.local_path = Some("/a/data.csv".to_string());
    store.seed(&first, 1_000);
    let mut second = seed("t1");
    second.local_path = Some("/b/data.csv".to_string());
    store.seed(&second, 2_000);
    assert_eq!(
        store.get("t1").unwrap().local_path.as_deref(),
        Some("/a/data.csv")
    );
}

#[test]
fn progress_upserts_and_derives_percent() {
    let store = TransferStore::new();
    store.progress(&progress("t1", TransferQueueState::Active, 250), 1_000);

    let entry = store.get("t1").unwrap();
    assert_eq!(entry.state, TransferQueueState::Active);
    assert_eq!(entry.percent, Some(25));
    assert_eq!(entry.total_bytes, Some(1000));
}

#[test]
fn progress_derives_throughput_from_the_byte_time_delta() {
    let store = TransferStore::new();
    // First active sample at t=1000ms, 100 bytes.
    store.progress(&progress("t1", TransferQueueState::Active, 100), 1_000);
    // Second at t=2000ms, 1100 bytes → 1000 bytes / 1000 ms = 1000 B/s.
    let mut p = progress("t1", TransferQueueState::Active, 1_100);
    p.total = 4000;
    p.total_bytes = Some(4000);
    store.progress(&p, 2_000);

    let entry = store.get("t1").unwrap();
    assert_eq!(entry.speed_bytes_per_sec, Some(1000));
}

#[test]
fn delta_throughput_is_ema_smoothed_by_elapsed_time() {
    // A bursty fallback sample is blended, not taken verbatim.
    let store = TransferStore::new();
    store.progress(&progress("t1", TransferQueueState::Active, 0), 0);
    // Seed: 1000 B over 1000 ms → 1000 B/s.
    store.progress(&progress("t1", TransferQueueState::Active, 1_000), 1_000);
    assert_eq!(store.get("t1").unwrap().speed_bytes_per_sec, Some(1000));
    // A 10 ms burst claiming 500 B (→ 50 000 B/s instant) barely moves it:
    // alpha = 1 - e^(-10/3000) ≈ 0.00333 → ≈ 1163 B/s.
    store.progress(&progress("t1", TransferQueueState::Active, 1_500), 1_010);
    let speed = store.get("t1").unwrap().speed_bytes_per_sec.unwrap();
    assert!(
        (1100..1250).contains(&speed),
        "burst-damped speed, got {speed}"
    );
    // A long stall with zero progress pulls the rate toward zero.
    store.progress(&progress("t1", TransferQueueState::Active, 1_500), 31_010);
    let stalled = store.get("t1").unwrap().speed_bytes_per_sec.unwrap();
    assert!(stalled < 10, "stalled speed decays, got {stalled}");
}

#[test]
fn eta_is_derived_from_remaining_bytes_and_speed() {
    let store = TransferStore::new();
    store.progress(&progress("t1", TransferQueueState::Active, 0), 0);
    let mut p = progress("t1", TransferQueueState::Active, 200);
    p.speed = Some(100);
    store.progress(&p, 1_000);
    // 800 bytes remaining at 100 B/s → 8 s.
    assert_eq!(store.get("t1").unwrap().eta_seconds, Some(8));
}

#[test]
fn backend_eta_is_preferred_and_clamped_to_one_second() {
    let store = TransferStore::new();
    let mut p = progress("t1", TransferQueueState::Active, 200);
    p.speed = Some(100);
    p.eta_secs = Some(42);
    store.progress(&p, 1_000);
    assert_eq!(store.get("t1").unwrap().eta_seconds, Some(42));
}

#[test]
fn eta_is_null_when_paused_unknown_total_or_zero_speed() {
    let store = TransferStore::new();
    // Paused → no ETA even with a speed/backend ETA.
    let mut p = progress("t1", TransferQueueState::Paused, 200);
    p.speed = Some(100);
    p.eta_secs = Some(8);
    store.progress(&p, 1_000);
    assert_eq!(store.get("t1").unwrap().eta_seconds, None);
    assert_eq!(store.get("t1").unwrap().speed_bytes_per_sec, None);

    // Unknown total → no ETA.
    let mut p = progress("t2", TransferQueueState::Active, 200);
    p.total = 0;
    p.total_bytes = None;
    p.speed = Some(100);
    store.progress(&p, 1_000);
    assert_eq!(store.get("t2").unwrap().eta_seconds, None);

    // First active sample, no speed yet → no ETA.
    store.progress(&progress("t3", TransferQueueState::Active, 200), 1_000);
    assert_eq!(store.get("t3").unwrap().eta_seconds, None);
}

#[test]
fn resume_restarts_the_rate_and_eta_estimate() {
    let store = TransferStore::new();
    store.progress(&progress("t1", TransferQueueState::Active, 0), 0);
    store.progress(&progress("t1", TransferQueueState::Active, 400), 1_000);
    assert_eq!(store.get("t1").unwrap().speed_bytes_per_sec, Some(400));
    store.progress(&progress("t1", TransferQueueState::Paused, 400), 2_000);
    // First event after resume: prev is paused → no stale speed/ETA carried over.
    store.progress(&progress("t1", TransferQueueState::Active, 450), 60_000);
    let entry = store.get("t1").unwrap();
    assert_eq!(entry.speed_bytes_per_sec, None);
    assert_eq!(entry.eta_seconds, None);
}

#[test]
fn progress_prefers_backend_measured_speed() {
    let store = TransferStore::new();
    let mut p = progress("t1", TransferQueueState::Active, 500);
    p.speed = Some(4242);
    store.progress(&p, 1_000);

    assert_eq!(store.get("t1").unwrap().speed_bytes_per_sec, Some(4242));
}

#[test]
fn completed_forces_percent_100_and_clears_speed() {
    let store = TransferStore::new();
    store.progress(&progress("t1", TransferQueueState::Active, 900), 1_000);
    store.progress(&progress("t1", TransferQueueState::Completed, 1_000), 2_000);

    let entry = store.get("t1").unwrap();
    assert_eq!(entry.state, TransferQueueState::Completed);
    assert_eq!(entry.percent, Some(100));
    assert_eq!(entry.speed_bytes_per_sec, None);
}

#[test]
fn failed_records_the_error_message() {
    let store = TransferStore::new();
    let mut p = progress("t1", TransferQueueState::Failed, 300);
    p.message = Some("connection reset".to_string());
    store.progress(&p, 1_000);

    let entry = store.get("t1").unwrap();
    assert_eq!(entry.state, TransferQueueState::Failed);
    assert_eq!(entry.error.as_deref(), Some("connection reset"));
}

#[test]
fn failed_without_a_message_uses_the_default() {
    let store = TransferStore::new();
    store.progress(&progress("t1", TransferQueueState::Failed, 300), 1_000);
    assert_eq!(
        store.get("t1").unwrap().error.as_deref(),
        Some("Transfer failed")
    );
}

/// A relaunch that needs credentials (#3876) keeps the row paused and shows why.
#[test]
fn paused_with_a_reason_records_the_reason() {
    let store = TransferStore::new();
    let mut p = progress("t1", TransferQueueState::Paused, 300);
    p.message = Some("Needs credentials — open the connection to resume".to_string());
    store.progress(&p, 1_000);

    let entry = store.get("t1").unwrap();
    assert_eq!(entry.state, TransferQueueState::Paused);
    assert_eq!(
        entry.error.as_deref(),
        Some("Needs credentials — open the connection to resume")
    );
}

/// A plain pause carries no reason.
#[test]
fn paused_without_a_reason_has_no_error() {
    let store = TransferStore::new();
    store.progress(&progress("t1", TransferQueueState::Paused, 300), 1_000);
    assert_eq!(store.get("t1").unwrap().error, None);
}

#[test]
fn legacy_phase_drives_state_when_rich_state_is_absent() {
    let store = TransferStore::new();
    let mut p = progress("t1", TransferQueueState::Active, 400);
    p.state = None;
    p.phase = super::TransferPhase::Done;
    store.progress(&p, 1_000);

    let entry = store.get("t1").unwrap();
    assert_eq!(entry.state, TransferQueueState::Completed);
    assert_eq!(entry.percent, Some(100));
}

#[test]
fn progress_carries_retry_counters_and_preserves_them_across_events() {
    let store = TransferStore::new();
    let mut p = progress("t1", TransferQueueState::Active, 200);
    p.attempt = Some(2);
    p.max_attempts = Some(5);
    store.progress(&p, 1_000);

    // A later event that omits the counters keeps the previous values.
    store.progress(&progress("t1", TransferQueueState::Active, 600), 2_000);
    let entry = store.get("t1").unwrap();
    assert_eq!(entry.attempt, Some(2));
    assert_eq!(entry.max_attempts, Some(5));
}

/// A transfer that writes its remote file in place says so on its row, so
/// the Cancel control can warn that the file may be left partial (#7299).
#[test]
fn an_in_place_transfer_is_flagged_on_its_row() {
    let store = TransferStore::new();
    let mut p = progress("t1", TransferQueueState::Active, 200);
    p.in_place = Some(true);
    store.progress(&p, 1_000);
    let entry = store.get("t1").unwrap();
    assert!(entry.in_place);
    assert_eq!(
        serde_json::to_value(&entry).unwrap()["inPlace"],
        json!(true)
    );

    store.progress(&progress("t2", TransferQueueState::Active, 200), 1_000);
    let staged = serde_json::to_value(store.get("t2").unwrap()).unwrap();
    assert!(staged.get("inPlace").is_none(), "absent when false");
}

#[test]
fn indeterminate_total_yields_null_percent() {
    let store = TransferStore::new();
    let mut p = progress("t1", TransferQueueState::Active, 500);
    p.total = 0;
    p.total_bytes = None;
    store.progress(&p, 1_000);

    let entry = store.get("t1").unwrap();
    assert_eq!(entry.total_bytes, None);
    assert_eq!(entry.percent, None);
}

#[test]
fn remove_drops_a_row_and_is_idempotent() {
    let store = TransferStore::new();
    store.seed(&seed("t1"), 1_000);
    store.remove("t1");
    assert!(store.get("t1").is_none());
    store.remove("t1"); // no panic on an absent id
    store.remove("ghost");
}

#[test]
fn clear_completed_drops_only_completed_rows() {
    let store = TransferStore::new();
    store.progress(
        &progress("done", TransferQueueState::Completed, 1_000),
        1_000,
    );
    store.progress(&progress("fail", TransferQueueState::Failed, 300), 1_000);
    store.progress(&progress("live", TransferQueueState::Active, 500), 1_000);

    store.clear_completed();
    assert!(store.get("done").is_none(), "completed dropped");
    assert!(store.get("fail").is_some(), "failed retained");
    assert!(store.get("live").is_some(), "active retained");
}

#[test]
fn clear_finished_drops_completed_failed_and_cancelled_rows() {
    let store = TransferStore::new();
    store.progress(
        &progress("done", TransferQueueState::Completed, 1_000),
        1_000,
    );
    store.progress(&progress("fail", TransferQueueState::Failed, 300), 1_000);
    store.progress(&progress("stop", TransferQueueState::Cancelled, 200), 1_000);
    store.progress(&progress("live", TransferQueueState::Active, 500), 1_000);
    store.progress(&progress("held", TransferQueueState::Paused, 100), 1_000);
    store.seed(&seed("wait"), 1_000);

    let mut removed = store.clear_finished();
    removed.sort();
    assert_eq!(removed, vec!["done", "fail", "stop"]);
    for id in ["done", "fail", "stop"] {
        assert!(store.get(id).is_none(), "{id} dropped");
    }
    for id in ["live", "held", "wait"] {
        assert!(store.get(id).is_some(), "{id} retained");
    }
    // Nothing left to clear: a second call drops nothing.
    assert!(store.clear_finished().is_empty());
}

#[test]
fn set_minimized_toggles_the_panel_flag() {
    let store = TransferStore::new();
    assert_eq!(store.snapshot()["minimized"], json!(false));
    store.set_minimized(true);
    assert_eq!(store.snapshot()["minimized"], json!(true));
    store.set_minimized(false);
    assert_eq!(store.snapshot()["minimized"], json!(false));
}

#[test]
fn replace_overwrites_the_whole_slice() {
    let store = TransferStore::new();
    store.seed(&seed("old"), 1_000);
    store.set_minimized(false);

    // Build a mirror snapshot by driving a second store, then hand its rows back.
    let source = TransferStore::new();
    source.progress(&progress("t1", TransferQueueState::Active, 400), 5_000);
    let view = source.snapshot();
    let queue: HashMap<String, super::TransferEntry> =
        serde_json::from_value(view["queue"].clone()).unwrap();

    store.replace(queue, true);
    assert!(store.get("old").is_none(), "prior rows dropped");
    assert_eq!(store.get("t1").unwrap().state, TransferQueueState::Active);
    assert_eq!(store.snapshot(), source_snapshot_minimized(&source));
}

/// The source snapshot with `minimized: true`, for comparison against a
/// `replace(_, true)`.
fn source_snapshot_minimized(source: &TransferStore) -> serde_json::Value {
    let mut view = source.snapshot();
    view["minimized"] = json!(true);
    view
}

#[test]
fn replace_with_an_empty_map_clears_everything() {
    let store = TransferStore::new();
    store.seed(&seed("t1"), 1_000);
    store.replace(HashMap::new(), false);
    assert_eq!(store.len(), 0);
    assert_eq!(store.snapshot(), json!({ "queue": {}, "minimized": false }));
}

#[test]
fn entry_json_omits_absent_optional_fields_but_keeps_nullable_ones() {
    // Parity with the frontend `TransferEntry` JSON: `path`/`error`/`attempt`/
    // `maxAttempts` are omitted when absent, while `totalBytes`/`percent`/
    // `speedBytesPerSec` serialize as `null`.
    let store = TransferStore::new();
    let mut p = progress("t1", TransferQueueState::Active, 500);
    p.path = None;
    p.total = 0;
    p.total_bytes = None;
    store.progress(&p, 1_000);

    let row = &store.snapshot()["queue"]["t1"];
    assert!(row.get("error").is_none(), "error omitted when absent");
    assert!(row.get("attempt").is_none(), "attempt omitted when absent");
    assert!(row.get("path").is_none(), "path omitted when absent");
    assert_eq!(
        row["totalBytes"],
        json!(null),
        "nullable field present as null"
    );
    assert_eq!(row["percent"], json!(null));
    assert_eq!(row["speedBytesPerSec"], json!(null));
    assert_eq!(row["etaSeconds"], json!(null));
}

// ── Folder copy groups (#9133) ───────────────────────────────────────────────

fn folder_group() -> super::TransferGroup {
    super::TransferGroup {
        id: "g1".to_string(),
        name: "site".to_string(),
        destination: "/srv/site".to_string(),
        total_files: None,
        total_bytes: None,
    }
}

#[test]
fn a_folder_copys_group_survives_every_progress_event() {
    // The seed is the only place the folder copy is known (#9133); the events
    // that follow never carry it, so the row keeps it to the end.
    let store = TransferStore::new();
    let mut s = seed("t1");
    s.group = Some(folder_group());
    store.seed(&s, 1_000);
    store.progress(&progress("t1", TransferQueueState::Active, 500), 2_000);
    store.progress(&progress("t1", TransferQueueState::Failed, 500), 3_000);

    assert_eq!(store.get("t1").unwrap().group, Some(folder_group()));
    assert_eq!(
        store.snapshot()["queue"]["t1"]["group"],
        json!({ "id": "g1", "name": "site", "destination": "/srv/site" })
    );
}

#[test]
fn a_row_outside_a_folder_copy_serializes_without_a_group() {
    let store = TransferStore::new();
    store.seed(&seed("t1"), 1_000);
    assert!(store.snapshot()["queue"]["t1"].get("group").is_none());
}

#[test]
fn a_late_seed_gives_a_row_the_events_made_its_folder_copy() {
    // A small file can finish before its seed lands: the events make the row,
    // and the late seed still files it under its folder.
    let store = TransferStore::new();
    store.progress(&progress("t1", TransferQueueState::Completed, 1000), 1_000);
    let mut s = seed("t1");
    s.group = Some(folder_group());
    store.enrich(&s);
    assert_eq!(store.get("t1").unwrap().group, Some(folder_group()));
}

#[test]
fn a_folder_copys_planned_totals_reach_the_row() {
    // The planned file count and byte total ride on the seed's group (#9215)
    // and come back on the row, so the folder row reads them from its first
    // file on.
    let store = TransferStore::new();
    let mut s = seed("t1");
    s.group = Some(super::TransferGroup {
        total_files: Some(212),
        total_bytes: Some(5_000_000),
        ..folder_group()
    });
    store.seed(&s, 1_000);
    store.progress(&progress("t1", TransferQueueState::Active, 500), 2_000);

    assert_eq!(
        store.snapshot()["queue"]["t1"]["group"],
        json!({
            "id": "g1",
            "name": "site",
            "destination": "/srv/site",
            "totalFiles": 212,
            "totalBytes": 5_000_000
        })
    );
}

#[test]
fn a_group_without_planned_totals_reads_as_before() {
    // A seed from a copy whose plan is not known omits the totals (#9215).
    let group: super::TransferGroup =
        serde_json::from_value(json!({ "id": "g1", "name": "site", "destination": "/srv/site" }))
            .unwrap();
    assert_eq!(group, folder_group());
}
