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
    push(&mut lanes, 7, "agent.settingsUpdate", json!({}));
    push(&mut lanes, 8, "agent.request_update", json!({}));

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

fn files(lanes: &mut RequestLanes, id: u64, method: &str, connection: Option<&str>) {
    push(
        lanes,
        id,
        &format!("connection.files.{method}"),
        json!({"connection_id": connection, "path": "/p"}),
    );
}

/// A slow file request delays only the requests of its own connection
/// (#7365): another connection, the agent host, the saved connections, a
/// tunnel and a service all start beside it.
#[test]
fn a_file_request_keeps_only_its_own_connection_waiting() {
    let mut lanes = RequestLanes::default();
    files(&mut lanes, 1, "read", Some("c"));
    files(&mut lanes, 2, "list", Some("c"));
    files(&mut lanes, 3, "list", Some("d"));
    files(&mut lanes, 4, "list", None);
    push(&mut lanes, 5, "connections.list", json!({}));
    push(&mut lanes, 6, "tunnel.status", json!({"tunnelId": "t"}));
    push(&mut lanes, 7, "service.start", json!({"instanceId": "i"}));
    push(&mut lanes, 8, "connection.list", json!({}));
    push(&mut lanes, 9, "agent.settingsUpdate", json!({}));

    let started = start_all(&mut lanes);
    assert_eq!(ids(&started), [1, 3, 4, 5, 6, 7, 8, 9]);

    lanes.finished(&started[0].1);
    assert_eq!(ids(&start_all(&mut lanes)), [2]);
}

/// The requests of one connection that is not the agent host run one at a
/// time, readers too: its session daemon serves them in order.
#[test]
fn the_requests_of_one_connection_run_one_at_a_time() {
    let mut lanes = RequestLanes::default();
    files(&mut lanes, 1, "list", Some("c"));
    files(&mut lanes, 2, "stat", Some("c"));
    files(&mut lanes, 3, "mkdir", Some("c"));
    for expected in 1..=3 {
        let started = start_all(&mut lanes);
        assert_eq!(ids(&started), [expected]);
        lanes.finished(&started[0].1);
    }
    assert!(lanes.is_idle());
}

/// Readers of the agent host run side by side. A request that changes
/// something waits for every earlier one, and nothing read after it starts
/// before it has finished: no request passes one it could affect.
#[test]
fn readers_share_a_lane_and_never_pass_a_writer() {
    let mut lanes = RequestLanes::default();
    files(&mut lanes, 1, "list", None);
    files(&mut lanes, 2, "stat", None);
    files(&mut lanes, 3, "write_range", None);
    files(&mut lanes, 4, "list", None);
    files(&mut lanes, 5, "rename", None);
    files(&mut lanes, 6, "stat", None);
    files(&mut lanes, 7, "read_range", None);

    let readers = start_all(&mut lanes);
    assert_eq!(ids(&readers), [1, 2], "the readers ahead of the write");

    lanes.finished(&readers[0].1);
    assert!(
        start_all(&mut lanes).is_empty(),
        "the write waits for the second reader, the later readers for the write"
    );
    lanes.finished(&readers[1].1);
    let write = start_all(&mut lanes);
    assert_eq!(ids(&write), [3], "the write runs alone on its lane");

    lanes.finished(&write[0].1);
    let listing = start_all(&mut lanes);
    assert_eq!(ids(&listing), [4], "the rename waits for the listing");

    lanes.finished(&listing[0].1);
    let rename = start_all(&mut lanes);
    assert_eq!(ids(&rename), [5]);

    lanes.finished(&rename[0].1);
    let last = start_all(&mut lanes);
    assert_eq!(ids(&last), [6, 7]);
    for (_, route) in &last {
        lanes.finished(route);
    }
    assert!(lanes.is_idle());
}

/// Changes to the saved connections keep their order, and a listing sent
/// after a change sees it.
#[test]
fn the_saved_connections_change_in_the_order_sent() {
    let mut lanes = RequestLanes::default();
    push(&mut lanes, 1, "connections.create", json!({"name": "a"}));
    push(&mut lanes, 2, "connections.list", json!({}));
    push(&mut lanes, 3, "connections.list", json!({}));
    push(&mut lanes, 4, "connections.delete", json!({"id": "a"}));

    let create = start_all(&mut lanes);
    assert_eq!(ids(&create), [1]);
    lanes.finished(&create[0].1);
    let listings = start_all(&mut lanes);
    assert_eq!(ids(&listings), [2, 3]);
    lanes.finished(&listings[1].1);
    assert!(start_all(&mut lanes).is_empty());
    lanes.finished(&listings[0].1);
    assert_eq!(ids(&start_all(&mut lanes)), [4]);
}

/// One tunnel's or service's requests keep their order; another one's start
/// beside them.
#[test]
fn a_tunnel_and_a_service_are_ordered_with_themselves_only() {
    let mut lanes = RequestLanes::default();
    push(&mut lanes, 1, "tunnel.start", json!({"tunnelId": "t"}));
    push(&mut lanes, 2, "tunnel.stop", json!({"tunnelId": "t"}));
    push(&mut lanes, 3, "tunnel.start", json!({"tunnelId": "u"}));
    push(&mut lanes, 4, "service.start", json!({"instanceId": "i"}));
    push(
        &mut lanes,
        5,
        "embedded_server.activity",
        json!({"serverId": "i"}),
    );
    push(&mut lanes, 6, "service.status", json!({"instanceId": "j"}));

    let started = start_all(&mut lanes);
    assert_eq!(ids(&started), [1, 3, 4, 6]);
    lanes.finished(&started[0].1);
    assert_eq!(ids(&start_all(&mut lanes)), [2]);
    lanes.finished(&started[2].1);
    assert_eq!(ids(&start_all(&mut lanes)), [5]);
}

/// The bound on what runs at once holds for readers of one lane as well.
#[test]
fn readers_of_one_lane_are_bounded_too() {
    let mut lanes = RequestLanes::default();
    for id in 0..(MAX_IN_FLIGHT as u64 + 5) {
        files(&mut lanes, id, "list", None);
    }
    let started = start_all(&mut lanes);
    assert_eq!(started.len(), MAX_IN_FLIGHT);
    lanes.finished(&started[0].1);
    assert_eq!(start_all(&mut lanes).len(), 1);
}
