//! Protocol tests of the transport loop's ordering contract: independent
//! requests run side by side (#7343), what no request in flight concerns
//! keeps flowing (#7301, #7344), each resource stays in order, and a
//! request's own resource waits for its response.
//!
//! A scripted handler stands in for the agent's: a request whose params carry
//! `"wait": "<gate>"` (or, positionally, `["wait"]`) stays in flight until the
//! test opens that gate, the way a `connection.create` waits for the user's
//! one-time code. `"creates": "<id>"` makes the response name a new session.
//! `"asks": true` makes the request ask a keyboard-interactive round through
//! the agent's prompt hub first, on its own task, as an in-process SSH connect
//! does (#7409).

use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio_util::sync::CancellationToken;

use super::*;
use crate::io::request_lanes::MAX_IN_FLIGHT;
use crate::protocol::methods::{
    AGENT_FORWARD_CLOSE, AGENT_FORWARD_CONNECT, AGENT_FORWARD_DATA, AGENT_REQUEST_UPDATE,
    AGENT_SETTINGS_UPDATE, AGENT_SHUTDOWN, CONNECTIONS_CREATE, CONNECTIONS_LIST, CONNECTION_ATTACH,
    CONNECTION_CREATE, CONNECTION_EXIT, CONNECTION_FILES_LIST, CONNECTION_FILES_READ,
    CONNECTION_FILES_RENAME, CONNECTION_FILES_STAT, CONNECTION_FILES_WRITE_RANGE, CONNECTION_LIST,
    CONNECTION_MONITORING_DATA, CONNECTION_MONITORING_SUBSCRIBE, CONNECTION_OUTPUT,
    CONNECTION_WRITE, HEALTH_CHECK, REQUEST_CANCEL, SERVICE_START, SERVICE_STATUS, SERVICE_STOP,
    TOOL_EVENT, TOOL_START, TUNNEL_START, TUNNEL_STATUS, TUNNEL_STOP,
};
use termihub_core::protocol::errors::REQUEST_CANCELLED;
use termihub_core::protocol::methods::SSH_KEYBOARD_INTERACTIVE_PROMPT;

/// How long anything may take. Only a failing run waits this long.
const BOUND: Duration = Duration::from_secs(10);

/// How long the loop gets to do something it must not do.
const QUIET: Duration = Duration::from_millis(150);

/// The gate of a request that carries `"wait": true`.
const GATE: &str = "";

/// A handler whose `"wait"` requests stay in flight until their gate opens.
struct ScriptedHandler {
    sessions: Vec<String>,
    /// The prompt hub `"asks"` requests ask through.
    hub: Arc<crate::ki_prompt::KiPromptHub>,
    /// The ids of the requests that reached the handler, in order.
    started: Arc<Mutex<Vec<u64>>>,
    open: tokio::sync::watch::Receiver<HashSet<String>>,
}

impl RequestHandler for ScriptedHandler {
    async fn call_raw(&self, request: &str) -> (String, bool) {
        let request: Value = serde_json::from_str(request).unwrap_or(Value::Null);
        if let Some(id) = request["id"].as_u64() {
            self.started.lock().expect("started").push(id);
        }
        let params = &request["params"];
        if params["asks"] == true {
            use termihub_core::backends::ssh::keyboard_interactive::{
                KbdInteractivePrompt, KbdInteractiveRequest, KeyboardInteractivePrompter,
            };
            let round = KbdInteractiveRequest {
                host: "otp.example".into(),
                port: 22,
                username: "alice".into(),
                name: String::new(),
                instructions: String::new(),
                prompts: vec![KbdInteractivePrompt {
                    prompt: "Verification code: ".into(),
                    echo: false,
                }],
                round: 1,
                via: None,
            };
            crate::ki_prompt::HubPrompter(self.hub.clone())
                .prompt(&round)
                .await;
        }
        let gate = match &params["wait"] {
            Value::String(gate) => Some(gate.clone()),
            Value::Bool(true) => Some(GATE.to_owned()),
            _ if params[0] == "wait" => Some(GATE.to_owned()),
            _ => None,
        };
        if let Some(gate) = gate {
            // Like the session manager, a waiting create gives up when its
            // cancel signal fires (#7397).
            let cancel = crate::session::connect_cancel::current();
            let mut open = self.open.clone();
            tokio::select! {
                _ = open.wait_for(|open| open.contains(&gate)) => {}
                () = cancel.cancelled() => {
                    let response = json!({
                        "jsonrpc": "2.0",
                        "id": request["id"],
                        "error": {"code": REQUEST_CANCELLED, "message": "Connect cancelled"},
                    });
                    return (response.to_string(), false);
                }
            }
        }
        let result = match params["creates"].as_str() {
            Some(session) => json!({"session_id": session}),
            None => json!({}),
        };
        let response = json!({"jsonrpc": "2.0", "id": request["id"], "result": result});
        (response.to_string(), request["method"] == AGENT_SHUTDOWN)
    }

    async fn session_ids(&self) -> Vec<String> {
        self.sessions.clone()
    }
}

/// The loop over an in-memory pipe, driven as a desktop would.
struct Wire {
    lines: tokio::io::Lines<BufReader<tokio::io::ReadHalf<tokio::io::DuplexStream>>>,
    writer: tokio::io::WriteHalf<tokio::io::DuplexStream>,
    notify: NotificationSender,
    hub: Arc<crate::ki_prompt::KiPromptHub>,
    started: Arc<Mutex<Vec<u64>>>,
    open: tokio::sync::watch::Sender<HashSet<String>>,
    shutdown: CancellationToken,
}

impl Wire {
    /// Start the loop for an agent that already hosts `sessions`.
    fn start(sessions: &[&str]) -> Self {
        let (notify, mut notification_rx) = tokio::sync::mpsc::unbounded_channel();
        let (open, open_rx) = tokio::sync::watch::channel(HashSet::new());
        let started = Arc::new(Mutex::new(Vec::new()));
        let hub = crate::ki_prompt::KiPromptHub::new();
        hub.attach_client(notify.clone());
        let handler = ScriptedHandler {
            sessions: sessions.iter().map(|s| (*s).to_owned()).collect(),
            hub: hub.clone(),
            started: started.clone(),
            open: open_rx,
        };
        let (client, server) = tokio::io::duplex(4 * 1024 * 1024);
        let (server_rd, mut server_wr) = tokio::io::split(server);
        let (client_rd, writer) = tokio::io::split(client);
        let shutdown = CancellationToken::new();
        let loop_shutdown = shutdown.clone();
        tokio::spawn(async move {
            let mut reader = BufReader::new(server_rd);
            let _ = run_transport_loop(
                &mut reader,
                &mut server_wr,
                &handler,
                &mut notification_rx,
                loop_shutdown,
            )
            .await;
        });
        Self {
            lines: BufReader::new(client_rd).lines(),
            writer,
            notify,
            hub,
            started,
            open,
            shutdown,
        }
    }

    /// Send request `id` without waiting for anything.
    async fn send(&mut self, id: u64, method: &str, params: Value) {
        let line = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        self.writer
            .write_all(format!("{line}\n").as_bytes())
            .await
            .expect("send request");
    }

    /// The ids of the requests the handler has started, in order.
    fn started(&self) -> Vec<u64> {
        self.started.lock().expect("started").clone()
    }

    /// Send request `id` and wait until the handler has it in flight.
    async fn request_in_flight(&mut self, id: u64, method: &str, params: Value) {
        self.send(id, method, params).await;
        tokio::time::timeout(BOUND, async {
            while !self.started().contains(&id) {
                tokio::time::sleep(Duration::from_millis(2)).await;
            }
        })
        .await
        .expect("the request reaches the handler");
    }

    fn emit(&self, notification: JsonRpcNotification) {
        self.notify.send(notification).expect("loop is running");
    }

    /// Let the requests waiting at `gate` finish.
    fn open(&self, gate: &str) {
        self.open.send_modify(|open| {
            open.insert(gate.to_owned());
        });
    }

    /// Let the `"wait": true` requests finish.
    fn release(&self) {
        self.open(GATE);
    }

    /// The next line the loop writes.
    async fn next(&mut self) -> Value {
        let line = tokio::time::timeout(BOUND, self.lines.next_line())
            .await
            .expect("the loop writes a line in time")
            .expect("read")
            .expect("the loop is still running");
        serde_json::from_str(&line).expect("a JSON line")
    }

    /// Assert the loop writes nothing for a while.
    async fn expect_quiet(&mut self, why: &str) {
        let line = tokio::time::timeout(QUIET, self.lines.next_line()).await;
        assert!(line.is_err(), "{why}: {line:?}");
    }
}

impl Drop for Wire {
    fn drop(&mut self) {
        self.shutdown.cancel();
    }
}

fn output(session: &str, seq: u64) -> JsonRpcNotification {
    JsonRpcNotification::new(
        CONNECTION_OUTPUT,
        json!({"session_id": session, "seq": seq}),
    )
}

fn forward_data(stream: &str, seq: u64) -> JsonRpcNotification {
    JsonRpcNotification::new(AGENT_FORWARD_DATA, json!({"stream_id": stream, "seq": seq}))
}

fn exit(session: &str) -> JsonRpcNotification {
    JsonRpcNotification::new(
        CONNECTION_EXIT,
        json!({"session_id": session, "exit_code": null}),
    )
}

/// What a written line is: `response:<id>`, `out:<session>:<seq>`,
/// `fwd:<stream>:<seq>` or its notification method.
fn label(line: &Value) -> String {
    if line.get("method").is_none() {
        return format!("response:{}", line["id"]);
    }
    let method = line["method"].as_str().unwrap_or("");
    let params = &line["params"];
    match method {
        CONNECTION_OUTPUT => format!(
            "out:{}:{}",
            params["session_id"].as_str().unwrap_or(""),
            params["seq"]
        ),
        AGENT_FORWARD_DATA => format!(
            "fwd:{}:{}",
            params["stream_id"].as_str().unwrap_or(""),
            params["seq"]
        ),
        _ => method.to_owned(),
    }
}

async fn next_labels(wire: &mut Wire, count: usize) -> Vec<String> {
    let mut labels = Vec::with_capacity(count);
    for _ in 0..count {
        labels.push(label(&wire.next().await));
    }
    labels
}

fn waiting_create() -> Value {
    json!({"type": "ssh", "wait": true})
}

// ── Output while a request is in flight (#7301) ─────────────────────

/// A `connection.create` waits (for a one-time code) while another terminal
/// prints. Its output is written while the create is still in flight; before
/// #7301 it waited for the create to finish.
#[tokio::test]
async fn another_sessions_output_is_written_while_a_create_waits() {
    let mut wire = Wire::start(&["a"]);
    wire.request_in_flight(1, CONNECTION_CREATE, waiting_create())
        .await;

    for seq in 0..3 {
        wire.emit(output("a", seq));
    }
    assert_eq!(
        next_labels(&mut wire, 3).await,
        ["out:a:0", "out:a:1", "out:a:2"],
        "output flows, in order, before the create response"
    );

    wire.release();
    assert_eq!(label(&wire.next().await), "response:1");
}

/// A long stream of output during a long request arrives complete and in
/// order, all of it before the response.
#[tokio::test]
async fn a_long_output_stream_keeps_its_order_during_a_request() {
    let mut wire = Wire::start(&[]);
    wire.request_in_flight(1, CONNECTION_LIST, json!({"wait": true}))
        .await;

    for seq in 0..500 {
        wire.emit(output("a", seq));
        wire.emit(output("b", seq));
    }
    let mut a = Vec::new();
    let mut b = Vec::new();
    for _ in 0..1000 {
        let line = wire.next().await;
        assert_eq!(line["method"], CONNECTION_OUTPUT, "{line}");
        let seq = line["params"]["seq"].as_u64().unwrap();
        match line["params"]["session_id"].as_str().unwrap() {
            "a" => a.push(seq),
            _ => b.push(seq),
        }
    }
    assert_eq!(a, (0..500).collect::<Vec<_>>());
    assert_eq!(b, (0..500).collect::<Vec<_>>());

    wire.release();
    assert_eq!(label(&wire.next().await), "response:1");
}

/// The session a request names waits for the response, in order, while the
/// other session's output flows past it. An attach's replayed buffer so still
/// follows the attach response.
#[tokio::test]
async fn the_requests_own_session_waits_for_its_response() {
    let mut wire = Wire::start(&["a", "b"]);
    wire.request_in_flight(
        1,
        CONNECTION_ATTACH,
        json!({"session_id": "a", "wait": true}),
    )
    .await;

    wire.emit(output("a", 0));
    wire.emit(output("b", 0));
    wire.emit(output("a", 1));
    wire.emit(output("b", 1));
    assert_eq!(next_labels(&mut wire, 2).await, ["out:b:0", "out:b:1"]);
    wire.expect_quiet("the attach's own session waits").await;

    wire.release();
    assert_eq!(
        next_labels(&mut wire, 3).await,
        ["response:1", "out:a:0", "out:a:1"]
    );
}

/// The session a create brings up waits for the create response, so the
/// desktop learns the session id before that session's first output.
#[tokio::test]
async fn a_new_sessions_output_follows_its_create_response() {
    let mut wire = Wire::start(&["old"]);
    wire.request_in_flight(1, CONNECTION_CREATE, waiting_create())
        .await;

    wire.emit(output("new", 0));
    wire.emit(output("old", 0));
    wire.emit(output("new", 1));
    assert_eq!(label(&wire.next().await), "out:old:0");
    wire.expect_quiet("the new session waits for its create response")
        .await;

    wire.release();
    assert_eq!(
        next_labels(&mut wire, 3).await,
        ["response:1", "out:new:0", "out:new:1"]
    );
}

/// What was held goes out before anything emitted after the response, so a
/// session's order survives the hold.
#[tokio::test]
async fn held_output_is_written_before_what_the_session_prints_next() {
    let mut wire = Wire::start(&["a"]);
    wire.request_in_flight(
        1,
        CONNECTION_WRITE,
        json!({"session_id": "a", "wait": true}),
    )
    .await;
    wire.emit(output("a", 0));
    wire.emit(output("a", 1));
    wire.expect_quiet("the write's own session waits").await;

    wire.release();
    assert_eq!(label(&wire.next().await), "response:1");
    wire.emit(output("a", 2));
    assert_eq!(
        next_labels(&mut wire, 3).await,
        ["out:a:0", "out:a:1", "out:a:2"]
    );
}

/// A request the loop cannot match to a resource holds everything, exactly
/// as every request did before, and runs alone.
#[tokio::test]
async fn a_request_with_positional_params_holds_every_notification() {
    let mut wire = Wire::start(&["a"]);
    wire.request_in_flight(1, CONNECTION_LIST, json!(["wait"]))
        .await;

    wire.emit(output("a", 0));
    wire.emit(forward_data("s", 0));
    wire.send(2, CONNECTION_WRITE, json!({"session_id": "a"}))
        .await;
    wire.expect_quiet("nothing overtakes a request the loop cannot read")
        .await;
    assert_eq!(wire.started(), [1], "and nothing runs beside it");

    wire.release();
    let mut labels = next_labels(&mut wire, 4).await;
    assert_eq!(labels.remove(0), "response:1");
    labels.sort();
    assert_eq!(labels, ["fwd:s:0", "out:a:0", "response:2"]);
}

// ── Requests side by side (#7343) ───────────────────────────────────

/// The issue's scenario: a `connection.create` waits for a one-time code.
/// Keys typed into another terminal are delivered and answered meanwhile;
/// before, they waited for the create to finish.
#[tokio::test]
async fn input_to_another_session_is_served_while_a_create_waits() {
    let mut wire = Wire::start(&["b"]);
    wire.request_in_flight(1, CONNECTION_CREATE, waiting_create())
        .await;

    for id in 2..5 {
        wire.send(id, CONNECTION_WRITE, json!({"session_id": "b"}))
            .await;
    }
    assert_eq!(
        next_labels(&mut wire, 3).await,
        ["response:2", "response:3", "response:4"],
        "the writes are served, in order, while the create waits"
    );

    wire.release();
    assert_eq!(label(&wire.next().await), "response:1");
}

/// A session that stopped taking input keeps only its own requests waiting.
#[tokio::test]
async fn a_slow_write_delays_only_its_own_session() {
    let mut wire = Wire::start(&["a", "b"]);
    wire.request_in_flight(
        1,
        CONNECTION_WRITE,
        json!({"session_id": "a", "wait": true}),
    )
    .await;
    wire.send(2, CONNECTION_WRITE, json!({"session_id": "a"}))
        .await;
    wire.send(3, CONNECTION_WRITE, json!({"session_id": "a"}))
        .await;
    wire.send(4, CONNECTION_WRITE, json!({"session_id": "b"}))
        .await;

    assert_eq!(label(&wire.next().await), "response:4");
    wire.expect_quiet("session a's later writes wait for its first")
        .await;
    assert_eq!(wire.started(), [1, 4]);

    wire.release();
    assert_eq!(
        next_labels(&mut wire, 3).await,
        ["response:1", "response:2", "response:3"]
    );
    assert_eq!(wire.started(), [1, 4, 2, 3], "session a's order is kept");
}

/// Two connects wait for their codes at once. Each new session's output
/// follows the response that names it — not the other create's.
#[tokio::test]
async fn two_creates_run_side_by_side_and_each_holds_its_own_session() {
    let mut wire = Wire::start(&[]);
    wire.request_in_flight(
        1,
        CONNECTION_CREATE,
        json!({"wait": "first", "creates": "one"}),
    )
    .await;
    wire.request_in_flight(
        2,
        CONNECTION_CREATE,
        json!({"wait": "second", "creates": "two"}),
    )
    .await;

    wire.emit(output("one", 0));
    wire.emit(output("two", 0));
    wire.expect_quiet("both new sessions wait").await;

    wire.open("first");
    assert_eq!(next_labels(&mut wire, 2).await, ["response:1", "out:one:0"]);
    wire.emit(output("one", 1));
    assert_eq!(
        label(&wire.next().await),
        "out:one:1",
        "the first session is no longer new to the second create"
    );
    wire.expect_quiet("the second session still waits").await;

    wire.open("second");
    assert_eq!(next_labels(&mut wire, 2).await, ["response:2", "out:two:0"]);
}

/// Requests that name no resource and have no lane of their own (settings,
/// updates) keep their order among themselves, and do not keep a session's
/// input waiting.
#[tokio::test]
async fn requests_without_a_lane_stay_serial_beside_session_input() {
    let mut wire = Wire::start(&["a"]);
    wire.request_in_flight(1, AGENT_SETTINGS_UPDATE, json!({"wait": true}))
        .await;
    wire.send(2, AGENT_REQUEST_UPDATE, json!({})).await;
    wire.send(3, CONNECTION_WRITE, json!({"session_id": "a"}))
        .await;

    assert_eq!(label(&wire.next().await), "response:3");
    wire.expect_quiet("the update waits for the settings").await;

    wire.release();
    assert_eq!(
        next_labels(&mut wire, 2).await,
        ["response:1", "response:2"]
    );
}

/// A large file read on one connection delays nothing but that connection
/// (#7365): a listing in another file-browser pane, the saved connections,
/// the session list, a health check, a tunnel and a service are answered
/// while it runs. The read's own connection keeps its order.
#[tokio::test]
async fn a_slow_file_read_delays_only_its_own_connection() {
    let mut wire = Wire::start(&[]);
    wire.request_in_flight(
        1,
        CONNECTION_FILES_READ,
        json!({"connection_id": "c", "path": "/big", "wait": true}),
    )
    .await;
    wire.send(
        2,
        CONNECTION_FILES_LIST,
        json!({"connection_id": "c", "path": "/"}),
    )
    .await;
    wire.send(
        3,
        CONNECTION_FILES_LIST,
        json!({"connection_id": "d", "path": "/"}),
    )
    .await;
    wire.send(4, CONNECTION_FILES_LIST, json!({"path": "/"}))
        .await;
    wire.send(5, CONNECTIONS_LIST, json!({})).await;
    wire.send(6, CONNECTION_LIST, json!({})).await;
    wire.send(7, HEALTH_CHECK, json!({})).await;
    wire.send(8, TUNNEL_STATUS, json!({"tunnelId": "t"})).await;
    wire.send(9, SERVICE_STATUS, json!({"instanceId": "i"}))
        .await;

    let mut answered = next_labels(&mut wire, 7).await;
    answered.sort();
    assert_eq!(
        answered,
        [
            "response:3",
            "response:4",
            "response:5",
            "response:6",
            "response:7",
            "response:8",
            "response:9"
        ]
    );
    wire.expect_quiet("the listing of the read's own connection waits for it")
        .await;
    assert!(!wire.started().contains(&2));

    wire.release();
    assert_eq!(
        next_labels(&mut wire, 2).await,
        ["response:1", "response:2"]
    );
}

/// On the agent host a slow listing does not delay other reads, but a write
/// waits for it and every later request of the host waits for the write: the
/// chunks of an upload and the rename that ends it are applied in order.
#[tokio::test]
async fn a_host_write_waits_for_the_reads_before_it_and_holds_those_after() {
    let mut wire = Wire::start(&[]);
    wire.request_in_flight(
        1,
        CONNECTION_FILES_LIST,
        json!({"path": "/huge", "wait": "listing"}),
    )
    .await;
    wire.send(2, CONNECTION_FILES_STAT, json!({"path": "/f"}))
        .await;
    assert_eq!(
        label(&wire.next().await),
        "response:2",
        "a read runs beside the slow listing"
    );

    wire.send(
        3,
        CONNECTION_FILES_WRITE_RANGE,
        json!({"path": "/f", "offset": 0, "data": "", "wait": "write"}),
    )
    .await;
    wire.send(
        4,
        CONNECTION_FILES_RENAME,
        json!({"old_path": "/f", "new_path": "/g"}),
    )
    .await;
    wire.send(5, CONNECTION_FILES_STAT, json!({"path": "/g"}))
        .await;
    wire.expect_quiet("the write waits for the listing").await;
    assert_eq!(wire.started(), [1, 2]);

    wire.open("listing");
    assert_eq!(label(&wire.next().await), "response:1");
    wire.expect_quiet("the rename and the stat wait for the write")
        .await;
    assert_eq!(wire.started(), [1, 2, 3]);

    wire.open("write");
    assert_eq!(
        next_labels(&mut wire, 3).await,
        ["response:3", "response:4", "response:5"]
    );
    assert_eq!(wire.started(), [1, 2, 3, 4, 5]);
}

/// A slow `tunnel.start` or `service.start` delays the later requests of
/// that tunnel or service only, and a change to the saved connections is
/// seen by the listing sent after it.
#[tokio::test]
async fn a_slow_start_delays_only_its_own_tunnel_or_service() {
    let mut wire = Wire::start(&[]);
    wire.request_in_flight(1, TUNNEL_START, json!({"tunnelId": "t", "wait": "tunnel"}))
        .await;
    wire.request_in_flight(
        2,
        SERVICE_START,
        json!({"instanceId": "i", "wait": "service"}),
    )
    .await;
    wire.request_in_flight(3, CONNECTIONS_CREATE, json!({"name": "n", "wait": "store"}))
        .await;
    wire.send(4, TUNNEL_STOP, json!({"tunnelId": "t"})).await;
    wire.send(5, SERVICE_STOP, json!({"instanceId": "i"})).await;
    wire.send(6, CONNECTIONS_LIST, json!({})).await;
    wire.send(7, TUNNEL_STATUS, json!({"tunnelId": "u"})).await;
    wire.send(8, SERVICE_STATUS, json!({"instanceId": "j"}))
        .await;

    let mut answered = next_labels(&mut wire, 2).await;
    answered.sort();
    assert_eq!(answered, ["response:7", "response:8"]);
    wire.expect_quiet("each stop and the listing wait for their own lane")
        .await;

    wire.open("store");
    assert_eq!(
        next_labels(&mut wire, 2).await,
        ["response:3", "response:6"]
    );
    wire.open("service");
    assert_eq!(
        next_labels(&mut wire, 2).await,
        ["response:2", "response:5"]
    );
    wire.open("tunnel");
    assert_eq!(
        next_labels(&mut wire, 2).await,
        ["response:1", "response:4"]
    );
}

/// The lanes keep the loop's bounds: with more readers of one lane than may
/// run, at most the bound is in flight, the loop stops reading past what it
/// may hold, and every request is answered.
#[tokio::test]
async fn readers_of_one_lane_keep_the_bounds() {
    let mut wire = Wire::start(&[]);
    let total = 400;
    for id in 0..total {
        wire.send(
            id,
            CONNECTION_FILES_LIST,
            json!({"path": "/", "wait": true}),
        )
        .await;
    }
    tokio::time::sleep(QUIET).await;
    assert_eq!(wire.started().len(), MAX_IN_FLIGHT);

    wire.release();
    let mut answered = HashSet::new();
    for _ in 0..total {
        answered.insert(wire.next().await["id"].as_u64().expect("a response"));
    }
    assert_eq!(answered.len() as u64, total, "every request is answered");
}

/// A request that concerns the whole agent runs alone: after everything read
/// before it, and before everything read after it.
#[tokio::test]
async fn a_shutdown_waits_for_what_is_in_flight_and_nothing_passes_it() {
    let mut wire = Wire::start(&["a"]);
    wire.request_in_flight(
        1,
        CONNECTION_WRITE,
        json!({"session_id": "a", "wait": true}),
    )
    .await;
    wire.send(2, AGENT_SHUTDOWN, json!({})).await;
    wire.send(3, CONNECTION_WRITE, json!({"session_id": "a"}))
        .await;
    wire.expect_quiet("the shutdown waits for the write").await;
    assert_eq!(wire.started(), [1]);

    wire.release();
    assert_eq!(
        next_labels(&mut wire, 2).await,
        ["response:1", "response:2"]
    );
    let end = tokio::time::timeout(BOUND, wire.lines.next_line()).await;
    assert!(
        matches!(end, Ok(Ok(None))),
        "the loop stops after the shutdown response: {end:?}"
    );
    assert_eq!(wire.started(), [1, 2]);
}

/// The number of requests in flight is bounded, and so is the number held:
/// past it the loop stops reading. Nothing is lost.
#[tokio::test]
async fn requests_in_flight_and_requests_held_are_bounded() {
    let mut wire = Wire::start(&[]);
    let total = 400;
    for id in 0..total {
        wire.send(id, CONNECTION_CREATE, waiting_create()).await;
    }
    tokio::time::sleep(QUIET).await;
    assert_eq!(wire.started().len(), MAX_IN_FLIGHT);

    wire.release();
    let mut answered = HashSet::new();
    for _ in 0..total {
        answered.insert(wire.next().await["id"].as_u64().expect("a response"));
    }
    assert_eq!(answered.len() as u64, total, "every request is answered");
}

/// Output held for a write goes out with that write's response even when the
/// session's next request is already waiting: a paste, sent as a run of
/// writes, never keeps the session's own echo back until its end.
#[tokio::test]
async fn held_output_is_written_between_the_requests_of_its_session() {
    let mut wire = Wire::start(&["a"]);
    wire.request_in_flight(
        1,
        CONNECTION_WRITE,
        json!({"session_id": "a", "wait": "first"}),
    )
    .await;
    wire.send(
        2,
        CONNECTION_WRITE,
        json!({"session_id": "a", "wait": "second"}),
    )
    .await;
    wire.emit(output("a", 0));
    wire.expect_quiet("the write's own session waits").await;

    wire.open("first");
    assert_eq!(next_labels(&mut wire, 2).await, ["response:1", "out:a:0"]);

    wire.open("second");
    assert_eq!(label(&wire.next().await), "response:2");
}

// ── Streams while a request is in flight (#7344) ────────────────────

/// A VNC or RDP session tunnelled through the agent keeps updating while a
/// create waits for its code: forward data is written, in stream order, with
/// each stream's close behind its data. Before, all of it waited.
#[tokio::test]
async fn forward_data_is_written_while_a_create_waits() {
    let mut wire = Wire::start(&[]);
    wire.request_in_flight(1, CONNECTION_CREATE, waiting_create())
        .await;

    for seq in 0..3 {
        wire.emit(forward_data("vnc", seq));
        wire.emit(forward_data("rdp", seq));
    }
    wire.emit(JsonRpcNotification::new(
        AGENT_FORWARD_CLOSE,
        json!({"stream_id": "vnc"}),
    ));
    let labels = next_labels(&mut wire, 7).await;
    let of = |stream: &str| -> Vec<&str> {
        labels
            .iter()
            .filter(|l| {
                l.contains(stream) || (stream == "vnc" && l.as_str() == AGENT_FORWARD_CLOSE)
            })
            .map(String::as_str)
            .collect()
    };
    assert_eq!(
        of("vnc"),
        ["fwd:vnc:0", "fwd:vnc:1", "fwd:vnc:2", AGENT_FORWARD_CLOSE]
    );
    assert_eq!(of("rdp"), ["fwd:rdp:0", "fwd:rdp:1", "fwd:rdp:2"]);

    wire.release();
    assert_eq!(label(&wire.next().await), "response:1");
}

/// A forward stream's first bytes follow the response of the connect that
/// opens it, while another stream keeps flowing.
#[tokio::test]
async fn a_streams_data_waits_for_its_own_connect_response() {
    let mut wire = Wire::start(&[]);
    wire.request_in_flight(
        1,
        AGENT_FORWARD_CONNECT,
        json!({"stream_id": "new", "host": "10.0.0.1", "port": 5900, "wait": true}),
    )
    .await;

    wire.emit(forward_data("new", 0));
    wire.emit(forward_data("old", 0));
    wire.emit(forward_data("new", 1));
    assert_eq!(label(&wire.next().await), "fwd:old:0");
    wire.expect_quiet("the new stream waits for its connect response")
        .await;

    wire.release();
    assert_eq!(
        next_labels(&mut wire, 3).await,
        ["response:1", "fwd:new:0", "fwd:new:1"]
    );
}

/// Monitoring samples and tool events are written while a create waits.
/// What a request names still follows its response: a host's samples its
/// subscribe, a run's events its `tool.start`.
#[tokio::test]
async fn monitoring_data_and_tool_events_are_written_while_requests_wait() {
    let mut wire = Wire::start(&[]);
    wire.request_in_flight(1, CONNECTION_CREATE, waiting_create())
        .await;
    wire.request_in_flight(
        2,
        CONNECTION_MONITORING_SUBSCRIBE,
        json!({"host": "pi", "wait": "subscribe"}),
    )
    .await;
    wire.request_in_flight(
        3,
        TOOL_START,
        json!({"runId": "scan", "toolId": "ping", "wait": "start"}),
    )
    .await;
    let sample =
        |host: &str| JsonRpcNotification::new(CONNECTION_MONITORING_DATA, json!({"host": host}));
    let event =
        |run: &str| JsonRpcNotification::new(TOOL_EVENT, json!({"runId": run, "events": []}));

    wire.emit(sample("pi"));
    wire.emit(event("scan"));
    wire.emit(sample("self"));
    wire.emit(event("sweep"));
    let flowed: Vec<Value> = vec![wire.next().await, wire.next().await];
    assert_eq!(flowed[0]["params"]["host"], "self", "{flowed:?}");
    assert_eq!(flowed[1]["params"]["runId"], "sweep", "{flowed:?}");
    wire.expect_quiet("what the requests name waits for their responses")
        .await;

    wire.open("subscribe");
    assert_eq!(
        next_labels(&mut wire, 2).await,
        ["response:2", CONNECTION_MONITORING_DATA]
    );
    wire.open("start");
    assert_eq!(next_labels(&mut wire, 2).await, ["response:3", TOOL_EVENT]);

    wire.release();
    assert_eq!(label(&wire.next().await), "response:1");
}

/// A session that ends during an unrelated request is reported at once, in
/// order with its output. Before, the tab stayed "connected" until the
/// request finished.
#[tokio::test]
async fn a_sessions_exit_is_written_while_an_unrelated_request_waits() {
    let mut wire = Wire::start(&["a", "b"]);
    wire.request_in_flight(1, CONNECTION_CREATE, waiting_create())
        .await;

    wire.emit(output("a", 0));
    wire.emit(exit("a"));
    wire.emit(output("b", 0));
    assert_eq!(
        next_labels(&mut wire, 3).await,
        ["out:a:0", CONNECTION_EXIT, "out:b:0"]
    );

    wire.release();
    assert_eq!(label(&wire.next().await), "response:1");
}

/// The exit of the session a request names waits for that response, and
/// what the session emits after it stays behind it.
#[tokio::test]
async fn the_exit_of_a_requests_own_session_waits_with_what_follows_it() {
    let mut wire = Wire::start(&["a", "b"]);
    wire.request_in_flight(
        1,
        CONNECTION_ATTACH,
        json!({"session_id": "a", "wait": true}),
    )
    .await;

    wire.emit(exit("a"));
    wire.emit(output("a", 0));
    wire.emit(output("b", 0));
    assert_eq!(label(&wire.next().await), "out:b:0");
    wire.expect_quiet("the session's exit waits for the attach response")
        .await;

    wire.release();
    assert_eq!(
        next_labels(&mut wire, 3).await,
        ["response:1", CONNECTION_EXIT, "out:a:0"]
    );
}

/// A notice that names no resource waits for the requests in flight when it
/// was emitted, and for those only: a request started later does not keep
/// it back.
#[tokio::test]
async fn an_agent_notice_waits_only_for_the_requests_it_was_emitted_during() {
    let mut wire = Wire::start(&["a"]);
    wire.request_in_flight(1, CONNECTION_LIST, json!({"wait": "first"}))
        .await;
    wire.emit(JsonRpcNotification::new("agent.update_pending", json!({})));
    wire.expect_quiet("the notice waits for the request in flight")
        .await;

    wire.request_in_flight(2, CONNECTION_CREATE, json!({"wait": "second"}))
        .await;
    wire.open("first");
    assert_eq!(
        next_labels(&mut wire, 2).await,
        ["response:1", "agent.update_pending"],
        "the later create does not hold the notice"
    );

    wire.open("second");
    assert_eq!(label(&wire.next().await), "response:2");
}

// ── Cancelling a connect in flight (#7397) ──────────────────────────

/// `request.cancel` is answered at once, while the create it names waits
/// for a one-time code; the create then answers `REQUEST_CANCELLED`. Another
/// create waiting beside it is untouched.
#[tokio::test]
async fn request_cancel_ends_only_the_create_it_names() {
    let mut wire = Wire::start(&[]);
    wire.request_in_flight(1, CONNECTION_CREATE, waiting_create())
        .await;
    wire.request_in_flight(2, CONNECTION_CREATE, waiting_create())
        .await;

    wire.send(3, REQUEST_CANCEL, json!({"id": 1})).await;
    let mut lines = [wire.next().await, wire.next().await];
    lines.sort_by_key(|line| line["id"].as_u64());
    assert_eq!(lines[0]["id"], 1);
    assert_eq!(lines[0]["error"]["code"], REQUEST_CANCELLED);
    assert_eq!(
        lines[1],
        json!({"jsonrpc": "2.0", "id": 3, "result": {"cancelled": true}})
    );
    wire.expect_quiet("the other create still waits").await;

    // A late cancel of the answered create is not an error.
    wire.send(4, REQUEST_CANCEL, json!({"id": 1})).await;
    assert_eq!(wire.next().await["result"]["cancelled"], false);

    wire.release();
    assert_eq!(next_labels(&mut wire, 1).await, ["response:2"]);
    // The cancel requests never reached the handler.
    assert_eq!(wire.started(), [1, 2]);
}

/// #7409: two creates wait side by side and the **second** one's connect
/// asks for a one-time code. The round names that create, not the first one
/// still in flight, so the desktop shows it on the second tab.
#[tokio::test]
async fn a_round_names_the_create_that_asks_not_the_earliest() {
    let mut wire = Wire::start(&[]);
    wire.request_in_flight(1, CONNECTION_CREATE, waiting_create())
        .await;
    wire.request_in_flight(2, CONNECTION_CREATE, json!({"type": "ssh", "asks": true}))
        .await;

    let prompt = wire.next().await;
    assert_eq!(prompt["method"], SSH_KEYBOARD_INTERACTIVE_PROMPT);
    assert_eq!(prompt["params"]["createId"], 2, "{prompt}");
    let request_id = prompt["params"]["requestId"].as_str().expect("request id");
    assert!(wire.hub.respond(request_id, None));
    assert_eq!(next_labels(&mut wire, 1).await, ["response:2"]);

    // A request that is no create never names one.
    wire.request_in_flight(3, HEALTH_CHECK, json!({"asks": true}))
        .await;
    let prompt = wire.next().await;
    assert_eq!(prompt["method"], SSH_KEYBOARD_INTERACTIVE_PROMPT);
    assert!(prompt["params"].get("createId").is_none(), "{prompt}");
    let request_id = prompt["params"]["requestId"].as_str().expect("request id");
    assert!(wire.hub.respond(request_id, None));
    assert_eq!(next_labels(&mut wire, 1).await, ["response:3"]);

    wire.release();
    assert_eq!(next_labels(&mut wire, 1).await, ["response:1"]);
}

/// A create still waiting to start (past the running bound) that is
/// cancelled answers `REQUEST_CANCELLED` once it starts, without waiting.
#[tokio::test]
async fn a_create_cancelled_before_it_starts_never_waits() {
    let mut wire = Wire::start(&[]);
    let running = MAX_IN_FLIGHT as u64;
    for id in 0..running {
        wire.send(
            id,
            CONNECTION_CREATE,
            json!({"type": "ssh", "wait": "never"}),
        )
        .await;
    }
    wire.send(running, CONNECTION_CREATE, waiting_create())
        .await;
    tokio::time::sleep(QUIET).await;
    assert!(!wire.started().contains(&running), "past the running bound");

    wire.send(running + 1, REQUEST_CANCEL, json!({"id": running}))
        .await;
    assert_eq!(wire.next().await["result"]["cancelled"], true);
    wire.send(running + 2, REQUEST_CANCEL, json!({"id": 0}))
        .await;
    let mut lines = [wire.next().await, wire.next().await];
    lines.sort_by_key(|line| line["id"].as_u64());
    assert_eq!(lines[0]["id"], 0);
    assert_eq!(lines[0]["error"]["code"], REQUEST_CANCELLED);
    assert_eq!(lines[1]["result"]["cancelled"], true);
    // The freed slot starts the cancelled create, which answers at once.
    let line = wire.next().await;
    assert_eq!(line["id"], running);
    assert_eq!(line["error"]["code"], REQUEST_CANCELLED);
}

/// `agent.shutdown` cancels a create that waits for a one-time code instead
/// of waiting for it, then runs alone; nothing read after it passes it.
#[tokio::test]
async fn a_shutdown_cancels_a_create_in_flight() {
    let mut wire = Wire::start(&["a"]);
    wire.request_in_flight(1, CONNECTION_CREATE, waiting_create())
        .await;
    wire.send(2, AGENT_SHUTDOWN, json!({})).await;
    wire.send(3, CONNECTION_CREATE, waiting_create()).await;

    let cancelled = wire.next().await;
    assert_eq!(cancelled["id"], 1);
    assert_eq!(cancelled["error"]["code"], REQUEST_CANCELLED);
    assert_eq!(next_labels(&mut wire, 1).await, ["response:2"]);
    let end = tokio::time::timeout(BOUND, wire.lines.next_line()).await;
    assert!(
        matches!(end, Ok(Ok(None))),
        "the loop stops after the shutdown response: {end:?}"
    );
    assert_eq!(wire.started(), [1, 2]);
}

/// The desktop going away (end of input) cancels a create that waits for a
/// code nobody can type, so the loop ends instead of waiting for it.
#[tokio::test]
async fn the_end_of_input_cancels_a_create_in_flight() {
    let mut wire = Wire::start(&[]);
    wire.request_in_flight(1, CONNECTION_CREATE, waiting_create())
        .await;
    wire.writer.shutdown().await.expect("close the input");

    let cancelled = wire.next().await;
    assert_eq!(cancelled["id"], 1);
    assert_eq!(cancelled["error"]["code"], REQUEST_CANCELLED);
    let end = tokio::time::timeout(BOUND, wire.lines.next_line()).await;
    assert!(matches!(end, Ok(Ok(None))), "the loop ends: {end:?}");
}

/// A `request.cancel` without the id of the request to cancel is refused.
#[tokio::test]
async fn a_request_cancel_without_an_id_is_refused() {
    let mut wire = Wire::start(&[]);
    wire.send(1, REQUEST_CANCEL, json!({})).await;
    let line = wire.next().await;
    assert_eq!(line["id"], 1);
    assert_eq!(
        line["error"]["code"],
        termihub_core::protocol::errors::INVALID_PARAMS
    );
}
