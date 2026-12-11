//! Protocol tests of the transport loop's ordering contract (#7301): session
//! output keeps flowing while a request is in flight, each session stays in
//! order, and a request's own session waits for its response.
//!
//! A scripted handler stands in for the agent's: a request whose params carry
//! `"wait": true` (or, positionally, `["wait"]`) stays in flight until the
//! test releases it, the way a `connection.create` waits for the user's
//! one-time code.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio_util::sync::CancellationToken;

use super::*;
use crate::protocol::methods::{
    CONNECTION_ATTACH, CONNECTION_CREATE, CONNECTION_EXIT, CONNECTION_LIST,
    CONNECTION_MONITORING_DATA, CONNECTION_OUTPUT, CONNECTION_WRITE,
};

/// How long anything may take. Only a failing run waits this long.
const BOUND: Duration = Duration::from_secs(10);

/// How long the loop gets to write something it must not write.
const QUIET: Duration = Duration::from_millis(150);

/// A handler whose `"wait": true` requests stay in flight until released.
struct ScriptedHandler {
    sessions: Vec<String>,
    /// Requests that reached the handler.
    started: Arc<AtomicUsize>,
    release: tokio::sync::watch::Receiver<bool>,
}

impl RequestHandler for ScriptedHandler {
    async fn call_raw(&self, request: &str) -> (String, bool) {
        self.started.fetch_add(1, Ordering::SeqCst);
        let request: Value = serde_json::from_str(request).unwrap_or(Value::Null);
        if request["params"]["wait"] == true || request["params"][0] == "wait" {
            let mut release = self.release.clone();
            let _ = release.wait_for(|released| *released).await;
        }
        let response = json!({"jsonrpc": "2.0", "id": request["id"], "result": {}});
        (response.to_string(), false)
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
    started: Arc<AtomicUsize>,
    release: tokio::sync::watch::Sender<bool>,
    shutdown: CancellationToken,
}

impl Wire {
    /// Start the loop for an agent that already hosts `sessions`.
    fn start(sessions: &[&str]) -> Self {
        let (notify, mut notification_rx) = tokio::sync::mpsc::unbounded_channel();
        let (release, release_rx) = tokio::sync::watch::channel(false);
        let started = Arc::new(AtomicUsize::new(0));
        let handler = ScriptedHandler {
            sessions: sessions.iter().map(|s| (*s).to_owned()).collect(),
            started: started.clone(),
            release: release_rx,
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
            started,
            release,
            shutdown,
        }
    }

    /// Send request `id` and wait until the handler has it in flight.
    async fn request_in_flight(&mut self, id: u64, method: &str, params: Value) {
        let before = self.started.load(Ordering::SeqCst);
        let line = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        self.writer
            .write_all(format!("{line}\n").as_bytes())
            .await
            .expect("send request");
        tokio::time::timeout(BOUND, async {
            while self.started.load(Ordering::SeqCst) == before {
                tokio::time::sleep(Duration::from_millis(2)).await;
            }
        })
        .await
        .expect("the request reaches the handler");
    }

    fn emit(&self, notification: JsonRpcNotification) {
        self.notify.send(notification).expect("loop is running");
    }

    /// Let the in-flight request finish.
    fn release(&self) {
        self.release.send(true).expect("handler is waiting");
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

/// What a written line is: `out:<session>:<seq>`, `response:<id>` or its
/// notification method.
fn label(line: &Value) -> String {
    if line.get("method").is_none() {
        return format!("response:{}", line["id"]);
    }
    let method = line["method"].as_str().unwrap_or("");
    if method == CONNECTION_OUTPUT {
        return format!(
            "out:{}:{}",
            line["params"]["session_id"].as_str().unwrap_or(""),
            line["params"]["seq"]
        );
    }
    method.to_owned()
}

async fn next_labels(wire: &mut Wire, count: usize) -> Vec<String> {
    let mut labels = Vec::with_capacity(count);
    for _ in 0..count {
        labels.push(label(&wire.next().await));
    }
    labels
}

/// The issue's scenario: a `connection.create` waits (for a one-time code)
/// while another terminal prints. Its output is written while the create is
/// still in flight; before, it waited for the create to finish.
#[tokio::test]
async fn another_sessions_output_is_written_while_a_create_waits() {
    let mut wire = Wire::start(&["a"]);
    wire.request_in_flight(1, CONNECTION_CREATE, json!({"type": "ssh", "wait": true}))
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
    wire.request_in_flight(1, CONNECTION_CREATE, json!({"type": "ssh", "wait": true}))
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

/// Only output overtakes a response: a session's exit keeps its place after
/// it, and the output that follows the exit stays behind the exit.
#[tokio::test]
async fn a_sessions_exit_waits_and_keeps_its_later_output_behind_it() {
    let mut wire = Wire::start(&["a", "b"]);
    wire.request_in_flight(1, CONNECTION_LIST, json!({"wait": true}))
        .await;

    wire.emit(output("a", 0));
    wire.emit(JsonRpcNotification::new(
        CONNECTION_EXIT,
        json!({"session_id": "a", "exit_code": null}),
    ));
    wire.emit(output("a", 1));
    wire.emit(output("b", 0));
    assert_eq!(next_labels(&mut wire, 2).await, ["out:a:0", "out:b:0"]);
    wire.expect_quiet("the exit waits for the response").await;

    wire.release();
    assert_eq!(
        next_labels(&mut wire, 3).await,
        ["response:1", CONNECTION_EXIT, "out:a:1"]
    );
}

/// Notifications that are not session output wait for the response as they
/// always did.
#[tokio::test]
async fn other_notifications_still_wait_for_the_response() {
    let mut wire = Wire::start(&["a"]);
    wire.request_in_flight(1, CONNECTION_LIST, json!({"wait": true}))
        .await;

    wire.emit(JsonRpcNotification::new(
        CONNECTION_MONITORING_DATA,
        json!({"host": "h", "stats": {}}),
    ));
    wire.emit(output("a", 0));
    assert_eq!(label(&wire.next().await), "out:a:0");
    wire.expect_quiet("monitoring data waits for the response")
        .await;

    wire.release();
    assert_eq!(
        next_labels(&mut wire, 2).await,
        ["response:1", CONNECTION_MONITORING_DATA]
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

/// A request the loop cannot match to a session holds everything, exactly as
/// every request did before.
#[tokio::test]
async fn a_request_with_positional_params_holds_every_notification() {
    let mut wire = Wire::start(&["a"]);
    wire.request_in_flight(1, CONNECTION_LIST, json!(["wait"]))
        .await;

    wire.emit(output("a", 0));
    wire.expect_quiet("nothing overtakes a request the loop cannot read")
        .await;

    wire.release();
    assert_eq!(next_labels(&mut wire, 2).await, ["response:1", "out:a:0"]);
}
