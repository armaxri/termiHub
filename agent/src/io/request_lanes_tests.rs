//! Which request starts when (#7343).

use serde_json::json;

use super::*;

fn line(id: u64, method: &str, params: serde_json::Value) -> String {
    json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}).to_string()
}

fn push(lanes: &mut RequestLanes, id: u64, method: &str, params: serde_json::Value) {
    let line = line(id, method, params);
    let scope = RequestScope::of(&line);
    lanes.push(line, scope);
}

fn write(lanes: &mut RequestLanes, id: u64, session: &str) {
    push(
        lanes,
        id,
        "connection.write",
        json!({"session_id": session}),
    );
}

/// The id of a started request.
fn id(waiting: &Waiting) -> u64 {
    serde_json::from_str::<serde_json::Value>(&waiting.line).expect("json")["id"]
        .as_u64()
        .expect("id")
}

/// Start everything that may start now; the ids and routes, in start order.
fn start_all(lanes: &mut RequestLanes) -> Vec<(u64, Route)> {
    std::iter::from_fn(|| lanes.start_next())
        .map(|w| (id(&w), w.scope.route().clone()))
        .collect()
}

fn ids(started: &[(u64, Route)]) -> Vec<u64> {
    started.iter().map(|(id, _)| *id).collect()
}

#[test]
fn requests_of_one_session_run_one_at_a_time_in_order() {
    let mut lanes = RequestLanes::default();
    write(&mut lanes, 1, "a");
    write(&mut lanes, 2, "a");
    write(&mut lanes, 3, "a");

    for expected in 1..=3 {
        let started = start_all(&mut lanes);
        assert_eq!(ids(&started), [expected]);
        lanes.finished(&started[0].1);
    }
    assert!(lanes.is_idle());
}

#[test]
fn requests_of_different_resources_run_side_by_side() {
    let mut lanes = RequestLanes::default();
    write(&mut lanes, 1, "a");
    write(&mut lanes, 2, "a");
    write(&mut lanes, 3, "b");
    push(
        &mut lanes,
        4,
        "agent.forward.data",
        json!({"stream_id": "s"}),
    );
    push(&mut lanes, 5, "connection.create", json!({}));
    push(&mut lanes, 6, "connection.create", json!({}));
    push(&mut lanes, 7, "connections.list", json!({}));
    push(&mut lanes, 8, "connection.list", json!({}));

    let started = start_all(&mut lanes);
    assert_eq!(ids(&started), [1, 3, 4, 5, 6, 7]);
    assert_eq!(lanes.pending(), 8);

    // The general lane frees: its next request starts, session a's does not.
    lanes.finished(&started[5].1);
    assert_eq!(ids(&start_all(&mut lanes)), [8]);
    lanes.finished(&started[0].1);
    assert_eq!(ids(&start_all(&mut lanes)), [2]);
}

#[test]
fn a_request_that_runs_alone_waits_for_the_older_ones_and_blocks_the_younger() {
    let mut lanes = RequestLanes::default();
    write(&mut lanes, 1, "a");
    write(&mut lanes, 2, "a");
    push(&mut lanes, 3, "agent.shutdown", json!({}));
    write(&mut lanes, 4, "b");
    push(&mut lanes, 5, "connection.create", json!({}));

    let first = start_all(&mut lanes);
    assert_eq!(ids(&first), [1], "nothing passes the shutdown");
    lanes.finished(&first[0].1);
    let second = start_all(&mut lanes);
    assert_eq!(
        ids(&second),
        [2],
        "the older request of its lane goes first"
    );
    lanes.finished(&second[0].1);
    let alone = start_all(&mut lanes);
    assert_eq!(ids(&alone), [3]);
    assert!(start_all(&mut lanes).is_empty(), "it runs alone");
    lanes.finished(&alone[0].1);
    assert_eq!(ids(&start_all(&mut lanes)), [4, 5]);
}

#[test]
fn at_most_the_bound_runs_at_once() {
    let mut lanes = RequestLanes::default();
    for id in 0..(MAX_IN_FLIGHT as u64 + 3) {
        push(&mut lanes, id, "connection.create", json!({}));
    }
    let started = start_all(&mut lanes);
    assert_eq!(started.len(), MAX_IN_FLIGHT);
    assert_eq!(lanes.pending(), MAX_IN_FLIGHT + 3);

    lanes.finished(&started[0].1);
    assert_eq!(start_all(&mut lanes).len(), 1, "one finished, one starts");
}

#[test]
fn nothing_starts_without_a_change() {
    let mut lanes = RequestLanes::default();
    assert!(lanes.start_next().is_none());
    write(&mut lanes, 1, "a");
    write(&mut lanes, 2, "a");
    assert_eq!(ids(&start_all(&mut lanes)), [1]);
    assert!(lanes.start_next().is_none());
    assert!(!lanes.is_idle());
}
