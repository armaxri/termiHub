//! What requests in flight let through, hold, and in which order (#7301,
//! #7343, #7344).

use serde_json::json;

use super::*;
use crate::protocol::methods::{
    AGENT_FORWARD_DATA, CONNECTION_EXIT, CONNECTION_MONITORING_DATA, CONNECTION_OUTPUT, TOOL_EVENT,
};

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

fn forward_data(stream: &str, seq: u64) -> JsonRpcNotification {
    JsonRpcNotification::new(AGENT_FORWARD_DATA, json!({"stream_id": stream, "seq": seq}))
}

fn notice() -> JsonRpcNotification {
    JsonRpcNotification::new("agent.update_pending", json!({}))
}

/// `(resource, seq)` of an output or forward-data notification.
fn tag(n: &JsonRpcNotification) -> (String, u64) {
    let id = n.params["session_id"]
        .as_str()
        .or(n.params["stream_id"].as_str())
        .unwrap_or("");
    (id.to_owned(), n.params["seq"].as_u64().unwrap_or(u64::MAX))
}

fn tags(notifications: &[JsonRpcNotification]) -> Vec<(String, u64)> {
    notifications.iter().map(tag).collect()
}

fn t(id: &str, seq: u64) -> (String, u64) {
    (id.to_owned(), seq)
}

/// A gate with the request `line` in flight, and its token.
fn in_flight(line: &str) -> (InFlight, u64) {
    let mut gate = InFlight::default();
    let token = gate.start(RequestScope::of(line));
    (gate, token)
}

/// Offer `notifications` in order; return what flowed.
fn offer_all(
    gate: &mut InFlight,
    notifications: Vec<JsonRpcNotification>,
) -> Vec<JsonRpcNotification> {
    notifications
        .into_iter()
        .filter_map(|n| gate.offer(n))
        .collect()
}

#[test]
fn nothing_is_held_while_no_request_is_in_flight() {
    let mut gate = InFlight::default();
    let flowed = offer_all(
        &mut gate,
        vec![output("a", 0), notice(), forward_data("s", 0)],
    );
    assert_eq!(flowed.len(), 3);
    assert_eq!(gate.held_len(), 0);
}

#[test]
fn output_of_another_session_flows() {
    let (mut gate, _) = in_flight(&request("connection.write", json!({"session_id": "a"})));
    let flowed = offer_all(&mut gate, vec![output("b", 0), output("c", 0)]);
    assert_eq!(flowed.len(), 2);
    assert_eq!(gate.held_len(), 0);
}

#[test]
fn output_of_the_requests_own_session_waits_in_order() {
    let (mut gate, token) = in_flight(&request("connection.attach", json!({"session_id": "a"})));
    let flowed = offer_all(
        &mut gate,
        vec![
            output("a", 0),
            output("b", 0),
            output("a", 1),
            output("b", 1),
        ],
    );
    assert_eq!(tags(&flowed), [t("b", 0), t("b", 1)]);
    assert_eq!(tags(&gate.finish(token, "{}")), [t("a", 0), t("a", 1)]);
    assert_eq!(gate.held_len(), 0);
}

/// #7344: what is not session output flows too, unless a request names it.
#[test]
fn forward_data_monitoring_and_tool_events_flow_past_an_unrelated_request() {
    let (mut gate, _) = in_flight(&request("connection.attach", json!({"session_id": "a"})));
    let flowed = offer_all(
        &mut gate,
        vec![
            forward_data("vnc", 0),
            JsonRpcNotification::new(CONNECTION_MONITORING_DATA, json!({"host": "self"})),
            JsonRpcNotification::new(TOOL_EVENT, json!({"runId": "r", "events": []})),
            exit("b"),
        ],
    );
    assert_eq!(flowed.len(), 4);
}

/// Each kind of resource a request names waits for its response.
#[test]
fn a_request_holds_the_stream_host_or_run_it_names() {
    for (method, params, held, flows) in [
        (
            "agent.forward.connect",
            json!({"stream_id": "s", "host": "10.0.0.1", "port": 5900}),
            forward_data("s", 0),
            forward_data("t", 0),
        ),
        (
            "connection.monitoring.subscribe",
            json!({"host": "pi"}),
            JsonRpcNotification::new(CONNECTION_MONITORING_DATA, json!({"host": "pi"})),
            JsonRpcNotification::new(CONNECTION_MONITORING_DATA, json!({"host": "self"})),
        ),
        (
            "tool.start",
            json!({"runId": "r", "toolId": "ping"}),
            JsonRpcNotification::new(TOOL_EVENT, json!({"runId": "r", "events": []})),
            JsonRpcNotification::new(TOOL_EVENT, json!({"runId": "q", "events": []})),
        ),
    ] {
        let (mut gate, token) = in_flight(&request(method, params));
        assert!(gate.offer(held).is_none(), "{method}");
        assert!(gate.offer(flows).is_some(), "{method}");
        assert_eq!(gate.finish(token, "{}").len(), 1, "{method}");
    }
}

/// An id means its own kind of resource: a session and a stream with the
/// same id are different things.
#[test]
fn a_session_and_a_stream_with_one_id_are_different_resources() {
    let (mut gate, _) = in_flight(&request("connection.write", json!({"session_id": "x"})));
    assert!(gate.offer(forward_data("x", 0)).is_some());
    assert!(gate.offer(output("x", 0)).is_none());
}

/// A notification that names two resources waits when either is concerned,
/// and then keeps both in order behind it.
#[test]
fn a_notification_of_two_resources_keeps_both_in_order() {
    let (mut gate, token) = in_flight(&request("connection.attach", json!({"session_id": "a"})));
    let open = JsonRpcNotification::new(
        "agent.forward.open",
        json!({"session_id": "a", "stream_id": "s"}),
    );
    assert!(gate.offer(open).is_none());
    assert!(
        gate.offer(forward_data("s", 0)).is_none(),
        "the stream's data stays behind its held open"
    );
    let released: Vec<String> = gate
        .finish(token, "{}")
        .into_iter()
        .map(|n| n.method)
        .collect();
    assert_eq!(released, ["agent.forward.open", AGENT_FORWARD_DATA]);
}

#[test]
fn a_request_that_names_no_resource_holds_no_resource() {
    let (mut gate, _) = in_flight(&request("connection.list", json!({})));
    assert_eq!(
        offer_all(&mut gate, vec![output("a", 0), exit("a")]).len(),
        2
    );

    // No params at all reads the same.
    let line = json!({"jsonrpc": "2.0", "id": 1, "method": "health.check"}).to_string();
    let (mut gate, _) = in_flight(&line);
    assert_eq!(offer_all(&mut gate, vec![output("a", 0)]).len(), 1);
}

/// The session a create brings up did not exist when it started: its
/// notifications wait for the create response, the existing sessions' flow.
#[test]
fn a_create_holds_the_new_session_and_lets_existing_ones_flow() {
    let mut scope = RequestScope::of(&request("connection.create", json!({"type": "ssh"})));
    assert!(scope.creates_a_session());
    scope.set_existing_sessions(["old".to_owned()]);
    let mut gate = InFlight::default();
    let token = gate.start(scope);

    let flowed = offer_all(
        &mut gate,
        vec![output("new", 0), output("old", 0), output("new", 1)],
    );
    assert_eq!(tags(&flowed), [t("old", 0)]);
    assert_eq!(
        tags(&gate.finish(token, r#"{"result":{"session_id":"new"}}"#)),
        [t("new", 0), t("new", 1)]
    );
}

/// Without the existing sessions a create holds every session: nothing can
/// overtake by mistake.
#[test]
fn a_create_without_its_session_snapshot_holds_every_session() {
    let (mut gate, _) = in_flight(&request("connection.create", json!({})));
    assert!(offer_all(&mut gate, vec![output("a", 0)]).is_empty());
    assert_eq!(gate.held_len(), 1);
}

/// Two creates in flight: the session one of them names in its response is
/// released then, and is no longer new to the other.
#[test]
fn a_finished_creates_session_is_released_while_another_create_waits() {
    let mut gate = InFlight::default();
    let create = || RequestScope::of(&request("connection.create", json!({})));
    let mut first = create();
    first.set_existing_sessions([]);
    let first = gate.start(first);
    let mut second = create();
    second.set_existing_sessions([]);
    let second = gate.start(second);

    assert!(offer_all(&mut gate, vec![output("one", 0), output("two", 0)]).is_empty());
    assert_eq!(
        tags(&gate.finish(first, r#"{"result":{"session_id":"one"}}"#)),
        [t("one", 0)]
    );
    assert!(gate.offer(output("one", 1)).is_some());
    assert!(gate.offer(output("two", 1)).is_none());
    assert_eq!(
        tags(&gate.finish(second, r#"{"result":{"session_id":"two"}}"#)),
        [t("two", 0), t("two", 1)]
    );
}

/// A session a request names is one the desktop knows: a create in flight
/// does not take it for the session it is bringing up.
#[test]
fn a_session_named_by_a_request_is_not_new_to_a_create() {
    let mut gate = InFlight::default();
    let mut create = RequestScope::of(&request("connection.create", json!({})));
    create.set_existing_sessions([]);
    gate.start(create);

    // Attached from the host's sessions while the create waits.
    let attach = gate.start(RequestScope::of(&request(
        "connection.attach",
        json!({"session_id": "host"}),
    )));
    assert!(
        gate.offer(output("host", 0)).is_none(),
        "waits for the attach"
    );
    assert_eq!(tags(&gate.finish(attach, "{}")), [t("host", 0)]);
    assert!(gate.offer(output("host", 1)).is_some());
}

/// Once a notification of a resource waits, what the resource emits later
/// waits behind it, and a second request that names the resource keeps both.
#[test]
fn a_held_notification_holds_its_resources_later_ones() {
    let mut gate = InFlight::default();
    let named = |method: &str| RequestScope::of(&request(method, json!({"session_id": "a"})));
    let attach = gate.start(named("connection.attach"));
    let resize = gate.start(named("connection.resize"));
    assert!(gate.offer(exit("a")).is_none());

    assert!(
        gate.finish(attach, "{}").is_empty(),
        "the resize names it too"
    );
    assert!(gate.offer(output("a", 0)).is_none());
    let released: Vec<String> = gate
        .finish(resize, "{}")
        .into_iter()
        .map(|n| n.method)
        .collect();
    assert_eq!(released, [CONNECTION_EXIT, CONNECTION_OUTPUT]);

    // Held behind an earlier one even though no request names it any more.
    let other = gate.start(named("connection.attach"));
    assert!(gate.offer(output("a", 1)).is_none());
    let unrelated = gate.start(RequestScope::of(&request("connection.list", json!({}))));
    assert_eq!(gate.finish(other, "{}").len(), 1);
    assert!(gate.offer(output("a", 2)).is_some());
    assert!(gate.finish(unrelated, "{}").is_empty());
}

/// A notice that names no resource waits for the requests in flight when it
/// was held — not for one started later — and notices keep their order.
#[test]
fn a_notice_waits_for_the_requests_in_flight_when_it_was_emitted() {
    let mut gate = InFlight::default();
    let first = gate.start(RequestScope::of(&request("connection.list", json!({}))));
    assert!(gate.offer(notice()).is_none());
    let second = gate.start(RequestScope::of(&request("connection.create", json!({}))));
    assert!(gate.offer(notice()).is_none());

    assert_eq!(gate.finish(first, "{}").len(), 1, "the first notice only");
    assert_eq!(gate.finish(second, "{}").len(), 1);
    assert_eq!(gate.held_len(), 0);
}

/// A line that is not a by-name JSON-RPC request cannot be matched to a
/// resource, so it runs alone and holds everything — the serial loop's
/// behaviour. So do the two requests that concern the whole agent.
#[test]
fn an_unreadable_request_runs_alone_and_holds_everything() {
    for line in [
        "not json".to_owned(),
        json!([{"jsonrpc": "2.0", "id": 1, "method": "connection.list"}]).to_string(),
        request("connection.write", json!(["a", "ZGF0YQ=="])),
        request("connection.write", json!({"session_id": 7})),
        request("tool.start", json!({"runId": ["r"]})),
        json!({"jsonrpc": "2.0", "id": 1, "params": {}}).to_string(),
        request("initialize", json!({})),
        request("agent.shutdown", json!({})),
    ] {
        assert_eq!(RequestScope::of(&line).route(), &Route::Alone, "{line}");
        let (mut gate, token) = in_flight(&line);
        let flowed = offer_all(
            &mut gate,
            vec![output("b", 0), forward_data("s", 0), notice()],
        );
        assert!(flowed.is_empty(), "{line}");
        assert_eq!(gate.finish(token, "{}").len(), 3, "{line}");
    }
}

/// Where each request runs: with its resource, with the requests that name
/// none, or beside anything.
#[test]
fn a_request_is_routed_by_the_first_resource_it_names() {
    let route = |method: &str, params| RequestScope::of(&request(method, params)).route().clone();
    let write_a = route("connection.write", json!({"session_id": "a"}));
    assert_eq!(
        write_a,
        route("connection.resize", json!({"session_id": "a"}))
    );
    assert_ne!(
        write_a,
        route("connection.write", json!({"session_id": "b"}))
    );
    assert_ne!(
        write_a,
        route("agent.forward.data", json!({"stream_id": "a"}))
    );
    assert!(matches!(
        write_a,
        Route::Ordered(Lane::Resource(_), Access::Exclusive)
    ));

    // The stream, not the target host, orders a forward connect.
    assert_eq!(
        route(
            "agent.forward.connect",
            json!({"host": "h", "stream_id": "s", "port": 1})
        ),
        route("agent.forward.data", json!({"stream_id": "s"}))
    );
    assert_eq!(
        route("agent.settingsUpdate", json!({})),
        Route::Ordered(Lane::General, Access::Exclusive)
    );
    assert_eq!(route("connection.create", json!({})), Route::Independent);
    assert_eq!(
        route("tool.run", json!({"toolId": "ping"})),
        Route::Independent
    );
}

fn route_of(method: &str, params: serde_json::Value) -> Route {
    RequestScope::of(&request(method, params)).route().clone()
}

/// File requests are ordered by the connection they reach (#7365): one
/// connection's requests keep their order, the agent host's readers run side
/// by side, and a slow one delays no other connection.
#[test]
fn a_file_request_is_ordered_with_its_connection_only() {
    let list_c = route_of(
        "connection.files.list",
        json!({"connection_id": "c", "path": "/"}),
    );
    assert_eq!(
        list_c,
        Route::Ordered(Lane::Files(Some("c".into())), Access::Exclusive),
        "a session daemon serves one request at a time"
    );
    assert_eq!(
        list_c,
        route_of(
            "connection.files.write_range",
            json!({"connection_id": "c", "path": "/f", "offset": 0, "data": ""})
        )
    );
    assert_ne!(
        list_c,
        route_of(
            "connection.files.list",
            json!({"connection_id": "d", "path": "/"})
        )
    );

    let host = Lane::Files(None);
    for (method, access) in [
        ("connection.files.list", Access::Shared),
        ("connection.files.read", Access::Shared),
        ("connection.files.read_range", Access::Shared),
        ("connection.files.stat", Access::Shared),
        ("connection.files.realpath", Access::Shared),
        ("connection.files.write", Access::Exclusive),
        ("connection.files.write_range", Access::Exclusive),
        ("connection.files.truncate", Access::Exclusive),
        ("connection.files.delete", Access::Exclusive),
        ("connection.files.rename", Access::Exclusive),
        ("connection.files.mkdir", Access::Exclusive),
        ("connection.files.set_permissions", Access::Exclusive),
        ("connection.files.set_owner", Access::Exclusive),
        ("connection.files.create_symlink", Access::Exclusive),
        ("connection.files.copy", Access::Exclusive),
    ] {
        assert_eq!(
            route_of(method, json!({"path": "/"})),
            Route::Ordered(host.clone(), access),
            "{method}"
        );
        assert_eq!(
            route_of(method, json!({"connection_id": null, "path": "/"})),
            Route::Ordered(host.clone(), access),
            "{method} with a null connection"
        );
    }

    assert_eq!(
        route_of("connection.processes.list", json!({})),
        Route::Ordered(Lane::Processes(None), Access::Shared)
    );
    assert_eq!(
        route_of(
            "connection.processes.kill",
            json!({"connection_id": "c", "pid": 1, "signal": "term"})
        ),
        Route::Ordered(Lane::Processes(Some("c".into())), Access::Exclusive)
    );
}

/// Tunnels and services have a lane each, the saved connections share one,
/// and a listing that reads what no session-less request changes runs beside
/// anything (#7365).
#[test]
fn tunnels_services_and_the_store_have_lanes_of_their_own() {
    let tunnel = |id: &str| Lane::Tunnel(id.to_owned());
    assert_eq!(
        route_of("tunnel.start", json!({"tunnelId": "t", "forward": {}})),
        Route::Ordered(tunnel("t"), Access::Exclusive)
    );
    assert_eq!(
        route_of("tunnel.stop", json!({"tunnelId": "t"})),
        Route::Ordered(tunnel("t"), Access::Exclusive)
    );
    assert_eq!(
        route_of("tunnel.status", json!({"tunnelId": "u"})),
        Route::Ordered(tunnel("u"), Access::Shared)
    );

    let service = |id: &str| Lane::Service(id.to_owned());
    for method in [
        "service.start",
        "service.stop",
        "service.pause",
        "service.resume",
    ] {
        assert_eq!(
            route_of(method, json!({"instanceId": "i"})),
            Route::Ordered(service("i"), Access::Exclusive),
            "{method}"
        );
    }
    assert_eq!(
        route_of("service.status", json!({"instanceId": "i"})),
        Route::Ordered(service("i"), Access::Shared)
    );
    // The activity log of a hosted server belongs to its instance.
    assert_eq!(
        route_of("embedded_server.activity", json!({"serverId": "i"})),
        Route::Ordered(service("i"), Access::Shared)
    );
    assert_eq!(
        route_of("embedded_server.clear_activity", json!({"serverId": "i"})),
        Route::Ordered(service("i"), Access::Exclusive)
    );

    assert_eq!(
        route_of("connections.list", json!({})),
        Route::Ordered(Lane::Store, Access::Shared)
    );
    for method in [
        "connections.create",
        "connections.update",
        "connections.delete",
        "connections.folders.create",
        "connections.folders.update",
        "connections.folders.delete",
    ] {
        assert_eq!(
            route_of(method, json!({"id": "x"})),
            Route::Ordered(Lane::Store, Access::Exclusive),
            "{method}"
        );
    }

    for method in [
        "health.check",
        "connection.list",
        "connection.list_host_sessions",
        "connection.types",
        "agent.list_connections",
        "agent.crash_reports.list",
        "agent.crash_reports.read",
        "agent.logs.list",
        "agent.logs.read",
        "tool.list",
        "service.list",
        "docker.list_containers",
        "serial.list_ports",
        "host.addresses",
    ] {
        assert_eq!(route_of(method, json!({})), Route::Independent, "{method}");
    }
}

/// What is not known to be independent stays on the general lane, one at a
/// time: settings, updates, a method this agent does not know, and a request
/// whose lane id is missing or not a string.
#[test]
fn what_cannot_be_sorted_stays_on_the_general_lane() {
    let general = Route::Ordered(Lane::General, Access::Exclusive);
    for (method, params) in [
        ("agent.settingsUpdate", json!({"settings": {}})),
        ("agent.request_update", json!({})),
        ("agent.request_deferred_update", json!({})),
        ("agent.cancel_deferred_update", json!({})),
        ("some.future.method", json!({"connection_id": "c"})),
        ("connection.files.list", json!({"connection_id": 7})),
        ("connection.files.list", json!({"connection_id": ["c"]})),
        ("tunnel.start", json!({})),
        ("tunnel.stop", json!({"tunnelId": {"id": "t"}})),
        ("service.start", json!({"serviceId": "http_server"})),
        ("service.stop", json!({"instanceId": 1})),
    ] {
        assert_eq!(
            route_of(method, params.clone()),
            general,
            "{method} {params}"
        );
    }
    // No params at all: the agent host.
    let line = json!({"jsonrpc": "2.0", "id": 1, "method": "connection.files.list"}).to_string();
    assert_eq!(
        RequestScope::of(&line).route(),
        &Route::Ordered(Lane::Files(None), Access::Shared)
    );
}

/// A request that names a session is ordered with that session, whatever
/// else it names: the lanes of #7365 sort only what names no resource.
#[test]
fn a_resource_wins_over_a_session_less_lane() {
    assert_eq!(
        route_of(
            "connection.files.list",
            json!({"connection_id": "c", "session_id": "a", "path": "/"})
        ),
        route_of("connection.write", json!({"session_id": "a"}))
    );
}

/// #7665: a request spelled in the positional form or with `\u` escapes is
/// routed by the method jsonrpsee dispatches, not run alone.
#[test]
fn a_positional_or_escaped_request_is_routed_by_its_method() {
    let plain = RequestScope::of(&request("tool.run", json!({})));
    let positional = r#"["2.0",1,"tool.run",{}]"#;
    assert_eq!(RequestScope::of(positional), plain);
    let escaped = r#"{"jsonrpc":"2.0","id":1,"method":"tool.run","params":{}}"#;
    assert_eq!(RequestScope::of(escaped), plain);
    assert_eq!(plain.route(), &Route::Independent);
}
