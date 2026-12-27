//! "Run now…" from a schedule's row (#9551): a manual run of the schedule's
//! automation on its targets, recorded as such, that leaves its rule's timing
//! alone and never overlaps a run in flight.

use super::tests::{completed, enabled_manager, every, input, last_result, t, windows, TickAll};
use super::*;
use crate::schedules::config::{MissedRunPolicy, ScheduleRunOutcome};
use chrono::Utc;
use tempfile::TempDir;

#[test]
fn run_now_fires_to_the_listening_windows_and_records_a_manual_run() {
    let dir = TempDir::new().unwrap();
    let m = enabled_manager(&dir, MissedRunPolicy::Skip);
    m.mark_window_ready("main");
    let fire = m.run_now("s1", t(10, 2), &windows(&["main"])).unwrap();
    assert!(fire.manual);
    assert!(!fire.catch_up);
    assert_eq!(fire.schedule_id, "s1");
    let view = &m.state(t(10, 2), &Utc).unwrap().schedules[0];
    assert!(view.running);

    assert!(m
        .report(&fire.token, "main", completed(2), t(10, 3))
        .unwrap());
    let result = last_result(&m);
    assert!(result.manual);
    assert_eq!(result.outcome, ScheduleRunOutcome::Completed);
    assert_eq!(
        result.started_at.as_deref(),
        Some(t(10, 2).to_rfc3339().as_str())
    );
}

#[test]
fn run_now_leaves_the_rule_timing_alone() {
    let dir = TempDir::new().unwrap();
    let m = enabled_manager(&dir, MissedRunPolicy::Skip);
    m.mark_window_ready("main");
    let before = m.state(t(10, 2), &Utc).unwrap().schedules[0]
        .next_run_at
        .clone();
    let fire = m.run_now("s1", t(10, 2), &windows(&["main"])).unwrap();
    m.report(&fire.token, "main", completed(1), t(10, 3))
        .unwrap();
    let after = &m.state(t(10, 3), &Utc).unwrap().schedules[0];
    assert_eq!(after.next_run_at, before);
    assert!(after.schedule.last_run_at.is_none());
    // The rule still fires at 10:10.
    assert_eq!(
        m.tick_all(t(10, 10), &Utc, &windows(&["main"])).fires.len(),
        1
    );
}

#[test]
fn run_now_refuses_while_it_is_running() {
    let dir = TempDir::new().unwrap();
    let m = enabled_manager(&dir, MissedRunPolicy::Skip);
    m.mark_window_ready("main");
    m.run_now("s1", t(10, 2), &windows(&["main"])).unwrap();
    let e = m.run_now("s1", t(10, 3), &windows(&["main"])).unwrap_err();
    assert!(e.to_string().contains("already running"));
}

#[test]
fn a_due_run_during_a_manual_run_is_skipped_as_an_overlap() {
    let dir = TempDir::new().unwrap();
    let m = enabled_manager(&dir, MissedRunPolicy::Skip);
    m.mark_window_ready("main");
    m.run_now("s1", t(10, 9), &windows(&["main"])).unwrap();
    assert!(m
        .tick_all(t(10, 10), &Utc, &windows(&["main"]))
        .fires
        .is_empty());
    assert!(last_result(&m)
        .message
        .unwrap_or_default()
        .contains("still in progress"));
}

#[test]
fn run_now_needs_a_listening_window_and_a_known_schedule() {
    let dir = TempDir::new().unwrap();
    let m = enabled_manager(&dir, MissedRunPolicy::Skip);
    assert!(m.run_now("s1", t(10, 2), &windows(&["main"])).is_err());
    m.mark_window_ready("main");
    assert!(m.run_now("nope", t(10, 2), &windows(&["main"])).is_err());
}

#[test]
fn a_schedule_that_is_off_or_paused_can_still_run_now() {
    let dir = TempDir::new().unwrap();
    let m = ScheduleManager::new_test(dir.path());
    m.save(input("s1", every(10)), t(10, 0), &Utc).unwrap();
    m.set_paused(true, t(10, 0), &Utc).unwrap();
    m.mark_window_ready("main");
    let fire = m.run_now("s1", t(10, 1), &windows(&["main"])).unwrap();
    m.report(&fire.token, "main", completed(1), t(10, 2))
        .unwrap();
    assert!(last_result(&m).manual);
    let view = &m.state(t(10, 2), &Utc).unwrap().schedules[0];
    assert!(!view.schedule.enabled);
    assert!(view.schedule.confirmed_at.is_none());
}

#[test]
fn a_manual_run_nobody_settles_is_closed_as_a_manual_failure() {
    let dir = TempDir::new().unwrap();
    let m = enabled_manager(&dir, MissedRunPolicy::Skip);
    m.mark_window_ready("main");
    m.run_now("s1", t(10, 2), &windows(&["main"])).unwrap();
    m.tick_all(t(17, 0), &Utc, &windows(&["main"]));
    let failed = m.state(t(17, 0), &Utc).unwrap().schedules[0]
        .schedule
        .history
        .iter()
        .find(|r| r.outcome == ScheduleRunOutcome::Failed)
        .cloned()
        .expect("the stale manual run is recorded");
    assert!(failed.manual);
}
