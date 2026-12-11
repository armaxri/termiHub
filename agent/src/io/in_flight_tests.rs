//! What a request in flight lets through, holds, and in which order (#7301).

use serde_json::json;

use super::*;
use crate::protocol::methods::{CONNECTION_EXIT, CONNECTION_MONITORING_DATA};

fn request(method: &str, params: serde_json::Value) -> String {
    json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).to_string()
}

fn output(session: &str, seq: u64) -> JsonRpcNotification {
    JsonRpcNotification::new(
        CONNECTION_OUTPUT,
        json!({"session_id": session, "seq": seq}),
    )
}

fn exit(session: &str) -> JsonRpcNotification {
    JsonRpcNotification::new(
        CONNECTION_EXIT,
        json!({"session_id": session, "exit_code": null}),
    )
}

/// `(session, seq)` of an output notification.
fn tag(n: &JsonRpcNotification) -> (String, u64) {
    (
        n.params["session_id"].as_str().unwrap_or("").to_owned(),
        n.params["seq"].as_u64().unwrap_or(u64::MAX),
    )
}

/// Offer `notifications` in order; return what flowed and what was held.
fn offer_all(
    mut in_flight: InFlight,
    notifications: Vec<JsonRpcNotification>,
) -> (Vec<JsonRpcNotification>, Vec<JsonRpcNotification>) {
    let flowed = notifications
        .into_iter()
        .filter_map(|n| in_flight.offer(n))
        .collect();
    (flowed, in_flight.into_held())
}

#[test]
fn output_of_another_session_flows() {
    let in_flight = InFlight::for_request(&request("connection.write", json!({"session_id": "a"})));
    let (flowed, held) = offer_all(in_flight, vec![output("b", 0), output("c", 0)]);
    assert_eq!(flowed.len(), 2);
    assert!(held.is_empty());
}

#[test]
fn output_of_the_requests_own_session_waits_in_order() {
    let in_flight =
        InFlight::for_request(&request("connection.attach", json!({"session_id": "a"})));
    let (flowed, held) = offer_all(
        in_flight,
        vec![
            output("a", 0),
            output("b", 0),
            output("a", 1),
            output("b", 1),
        ],
    );
    let flowed: Vec<_> = flowed.iter().map(tag).collect();
    let held: Vec<_> = held.iter().map(tag).collect();
    assert_eq!(flowed, [("b".to_owned(), 0), ("b".to_owned(), 1)]);
    assert_eq!(held, [("a".to_owned(), 0), ("a".to_owned(), 1)]);
}

#[test]
fn a_request_that_names_no_session_lets_every_sessions_output_flow() {
    let in_flight = InFlight::for_request(&request("connection.list", json!({})));
    let (flowed, held) = offer_all(in_flight, vec![output("a", 0), output("b", 0)]);
    assert_eq!(flowed.len(), 2);
    assert!(held.is_empty());

    // No params at all reads the same.
    let line = json!({"jsonrpc": "2.0", "id": 1, "method": "health.check"}).to_string();
    let (flowed, _) = offer_all(InFlight::for_request(&line), vec![output("a", 0)]);
    assert_eq!(flowed.len(), 1);
}

/// The session a create brings up did not exist when it started: its output
/// waits for the create response, the existing sessions' output flows.
#[test]
fn a_create_holds_the_new_session_and_lets_existing_ones_flow() {
    let mut in_flight =
        InFlight::for_request(&request("connection.create", json!({"type": "ssh"})));
    assert!(in_flight.creates_a_session());
    in_flight.set_existing_sessions(["old".to_owned()]);

    let (flowed, held) = offer_all(
        in_flight,
        vec![output("new", 0), output("old", 0), output("new", 1)],
    );
    let flowed: Vec<_> = flowed.iter().map(tag).collect();
    let held: Vec<_> = held.iter().map(tag).collect();
    assert_eq!(flowed, [("old".to_owned(), 0)]);
    assert_eq!(held, [("new".to_owned(), 0), ("new".to_owned(), 1)]);
}

/// Without the existing sessions a create holds every session: nothing can
/// overtake by mistake.
#[test]
fn a_create_without_its_session_snapshot_holds_every_session() {
    let in_flight = InFlight::for_request(&request("connection.create", json!({})));
    let (flowed, held) = offer_all(in_flight, vec![output("a", 0)]);
    assert!(flowed.is_empty());
    assert_eq!(held.len(), 1);
}

/// Only output overtakes a response. A session's exit waits — and so does
/// every later notification of that session, so it never ends before its
/// last output.
#[test]
fn a_held_notification_holds_its_sessions_later_output() {
    let in_flight = InFlight::for_request(&request("connection.list", json!({})));
    let (flowed, held) = offer_all(
        in_flight,
        vec![output("a", 0), exit("a"), output("a", 1), output("b", 0)],
    );
    let flowed: Vec<_> = flowed.iter().map(tag).collect();
    assert_eq!(flowed, [("a".to_owned(), 0), ("b".to_owned(), 0)]);
    let held: Vec<_> = held.iter().map(|n| n.method.as_str()).collect();
    assert_eq!(held, [CONNECTION_EXIT, CONNECTION_OUTPUT]);
}

#[test]
fn notifications_without_a_session_wait_as_before() {
    let in_flight = InFlight::for_request(&request("connection.list", json!({})));
    let monitoring = JsonRpcNotification::new(
        CONNECTION_MONITORING_DATA,
        json!({"host": "h", "stats": {}}),
    );
    let update = JsonRpcNotification::new("agent.update_pending", json!({}));
    let (flowed, held) = offer_all(in_flight, vec![monitoring, output("a", 0), update]);
    assert_eq!(flowed.len(), 1);
    assert_eq!(flowed[0].method, CONNECTION_OUTPUT);
    assert_eq!(held.len(), 2);
}

/// A line that is not a by-name JSON-RPC request cannot be matched to a
/// session, so it holds everything — the loop's earlier behaviour.
#[test]
fn an_unreadable_request_holds_everything() {
    for line in [
        "not json".to_owned(),
        json!([{"jsonrpc": "2.0", "id": 1, "method": "connection.list"}]).to_string(),
        request("connection.write", json!(["a", "ZGF0YQ=="])),
        request("connection.write", json!({"session_id": 7})),
    ] {
        let (flowed, held) = offer_all(InFlight::for_request(&line), vec![output("b", 0)]);
        assert!(flowed.is_empty(), "{line}");
        assert_eq!(held.len(), 1, "{line}");
    }
}
