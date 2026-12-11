//! Terminal input an agent refused is reported once per session (#7345).

use super::*;

const NOT_TAKING_INPUT: &str = "Session is not taking input: the write is still pending after 10 s";
const TAKEN_OVER: &str = "Session was taken over by another desktop";

#[test]
fn a_refused_write_is_reported_with_the_agents_reason() {
    let mut writes = InputWrites::default();
    writes.sent(7, "remote-1".to_string());

    assert_eq!(
        writes.refused(7, NOT_TAKING_INPUT),
        Some(RefusedInput {
            remote_session_id: "remote-1".to_string(),
            reason: NOT_TAKING_INPUT.to_string(),
        })
    );
    assert_eq!(writes.in_flight(), 0);
}

#[test]
fn a_burst_of_refused_writes_is_reported_once_per_session() {
    let mut writes = InputWrites::default();
    for id in 1..=5 {
        writes.sent(id, "remote-1".to_string());
    }
    writes.sent(6, "remote-2".to_string());

    let reported: Vec<_> = (1..=6)
        .filter_map(|id| writes.refused(id, NOT_TAKING_INPUT))
        .map(|r| r.remote_session_id)
        .collect();

    assert_eq!(reported, ["remote-1", "remote-2"]);
}

#[test]
fn a_session_that_took_input_again_reports_its_next_refusal() {
    let mut writes = InputWrites::default();
    writes.sent(1, "remote-1".to_string());
    assert!(writes.refused(1, NOT_TAKING_INPUT).is_some());

    writes.sent(2, "remote-1".to_string());
    writes.accepted(2);
    writes.sent(3, "remote-1".to_string());

    assert!(writes.refused(3, TAKEN_OVER).is_some());
}

#[test]
fn an_accepted_write_leaves_nothing_behind() {
    let mut writes = InputWrites::default();
    writes.sent(1, "remote-1".to_string());
    writes.accepted(1);

    assert_eq!(writes.in_flight(), 0);
    // Its answer is consumed: a stray error for the same id reports nothing.
    assert_eq!(writes.refused(1, NOT_TAKING_INPUT), None);
}

#[test]
fn an_error_for_a_request_that_is_not_an_input_write_is_ignored() {
    let mut writes = InputWrites::default();
    writes.sent(1, "remote-1".to_string());

    // E.g. the answer to a fire-and-forget resize.
    assert_eq!(writes.refused(2, "Session not running"), None);
    writes.accepted(99);
    assert_eq!(writes.in_flight(), 1);
}

#[test]
fn input_to_a_session_that_ended_is_not_reported() {
    let mut writes = InputWrites::default();
    writes.sent(1, "remote-1".to_string());
    writes.sent(2, "remote-1".to_string());

    assert_eq!(writes.refused(1, "Session not found"), None);
    // The benign answer does not use up the session's one report.
    assert!(writes.refused(2, NOT_TAKING_INPUT).is_some());
}

#[test]
fn a_closed_session_starts_unreported() {
    let mut writes = InputWrites::default();
    writes.sent(1, "remote-1".to_string());
    assert!(writes.refused(1, NOT_TAKING_INPUT).is_some());

    writes.forget_session("remote-1");
    writes.sent(2, "remote-1".to_string());

    assert!(writes.refused(2, NOT_TAKING_INPUT).is_some());
}

#[test]
fn a_dropped_connection_forgets_every_write() {
    let mut writes = InputWrites::default();
    writes.sent(1, "remote-1".to_string());
    writes.sent(2, "remote-1".to_string());
    assert!(writes.refused(1, NOT_TAKING_INPUT).is_some());

    writes.clear();

    assert_eq!(writes.in_flight(), 0);
    // Request ids restart their meaning on the new connection.
    assert_eq!(writes.refused(2, NOT_TAKING_INPUT), None);
    writes.sent(3, "remote-1".to_string());
    assert!(writes.refused(3, NOT_TAKING_INPUT).is_some());
}

#[test]
fn an_agent_that_never_answers_cannot_grow_the_map_without_bound() {
    let mut writes = InputWrites::default();
    for id in 0..(MAX_TRACKED_INPUT_WRITES as u64 + 10) {
        writes.sent(id, "remote-1".to_string());
    }

    assert_eq!(writes.in_flight(), MAX_TRACKED_INPUT_WRITES);
    // The oldest were forgotten, the newest are still tracked.
    assert_eq!(writes.refused(0, NOT_TAKING_INPUT), None);
    assert!(writes
        .refused(MAX_TRACKED_INPUT_WRITES as u64 + 9, NOT_TAKING_INPUT)
        .is_some());
}

#[test]
fn only_the_agents_not_found_answer_counts_as_a_gone_session() {
    assert!(is_session_gone("Session not found"));
    assert!(!is_session_gone(NOT_TAKING_INPUT));
    assert!(!is_session_gone(TAKEN_OVER));
}

#[test]
fn the_event_payload_names_the_desktop_session_in_camel_case() {
    let event = TerminalInputRefusedEvent {
        session_id: "local-1".to_string(),
        reason: NOT_TAKING_INPUT.to_string(),
    };
    assert_eq!(
        serde_json::to_value(event).unwrap(),
        serde_json::json!({ "sessionId": "local-1", "reason": NOT_TAKING_INPUT })
    );
}
