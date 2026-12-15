//! Seed corpus writer for the agent wire fuzz targets (#7665).
//!
//! `cargo run --bin gen-seeds -- <corpus-root>` writes, under
//! `<corpus-root>/<target>/`, seeds built from real wire examples:
//!
//! * every JSON message in `docs/remote-protocol.md` (its code blocks), as
//!   request lines, desktop-side lines and an NDJSON stream;
//! * the request shapes the pre-parser unit tests pin (create, cancel,
//!   shutdown, service stop, keyboard-interactive answer, update RPCs);
//! * an encoded log frame and an unframed stderr line;
//! * daemon frames from the real encoder.
//!
//! Seeds are regenerated on every run, so they follow protocol changes without
//! a committed binary corpus.

use std::path::{Path, PathBuf};

use serde_json::Value;
use termihub_agent::daemon::protocol as daemon;
use termihub_core::connection::SessionEndCause;
use termihub_core::protocol::log_frame::{encode_line, LogFrame};

/// The request lines the pre-parser unit tests pin.
const FIXTURE_REQUESTS: &[&str] = &[
    r#"{"jsonrpc":"2.0","id":7,"method":"connection.create","params":{"type":"ssh"}}"#,
    r#"{"jsonrpc":"2.0","id":"7","method":"connection.create","params":{}}"#,
    r#"{"jsonrpc":"2.0","id":3,"method":"agent.shutdown","params":{}}"#,
    r#"{"jsonrpc":"2.0","id":4,"method":"request.cancel","params":{"id":7}}"#,
    r#"{"jsonrpc":"2.0","id":3,"method":"service.stop","params":{"instanceId":"srv-1"}}"#,
    r#"{"jsonrpc":"2.0","id":7,"method":"ssh.keyboard_interactive.respond","params":{"requestId":"r","responses":["x"]}}"#,
    r#"{"jsonrpc":"2.0","id":1,"method":"agent.request_update","params":{"authToken":"t"}}"#,
    r#"{"jsonrpc":"2.0","id":1,"method":"connection.write","params":{"session_id":"s","data":"aGk="}}"#,
    r#"{"jsonrpc":"2.0","id":1,"method":"connection.files.write","params":{"connection_id":"c","path":"/x"}}"#,
    r#"{"jsonrpc":"2.0","id":1,"method":"tunnel.start","params":{"tunnelId":"t"}}"#,
];

fn write(dir: &Path, name: &str, bytes: &[u8]) {
    std::fs::create_dir_all(dir).expect("create the corpus dir");
    std::fs::write(dir.join(name), bytes).expect("write a seed");
}

/// Every JSON object in the code blocks of the protocol doc, one line each.
fn protocol_doc_messages() -> Vec<String> {
    let doc = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../docs/remote-protocol.md");
    let text = std::fs::read_to_string(&doc).expect("read docs/remote-protocol.md");
    let mut messages = Vec::new();
    let mut block: Option<String> = None;
    for line in text.lines() {
        if line.trim_start().starts_with("```") {
            match block.take() {
                Some(body) => messages.extend(json_objects(&body)),
                None => block = Some(String::new()),
            }
            continue;
        }
        if let Some(body) = &mut block {
            body.push_str(line);
            body.push('\n');
        }
    }
    messages
}

/// The block as one JSON object, or each of its lines that is one.
fn json_objects(body: &str) -> Vec<String> {
    let as_line = |text: &str| match serde_json::from_str::<Value>(text) {
        Ok(value @ Value::Object(_)) => Some(value.to_string()),
        _ => None,
    };
    if let Some(whole) = as_line(body) {
        return vec![whole];
    }
    body.lines()
        .filter_map(|line| as_line(line.trim().trim_end_matches("\\n")))
        .collect()
}

fn main() {
    let root = PathBuf::from(
        std::env::args_os()
            .nth(1)
            .expect("usage: gen-seeds <corpus-root>"),
    );
    let doc = protocol_doc_messages();
    assert!(
        !doc.is_empty(),
        "no JSON examples found in docs/remote-protocol.md"
    );

    let peek = root.join("agent_peek_consistency");
    let desktop = root.join("desktop_parse_message");
    let requests = FIXTURE_REQUESTS.iter().map(|s| s.to_string());
    for (index, line) in requests.chain(doc.iter().cloned()).enumerate() {
        write(&peek, &format!("seed-{index:03}"), line.as_bytes());
        write(&desktop, &format!("seed-{index:03}"), line.as_bytes());
    }
    let stream = doc.join("\n") + "\n";
    write(&desktop, "seed-stream", stream.as_bytes());

    // ndjson_split: cap byte, plan count, plan, stream.
    let ndjson = root.join("ndjson_split");
    for (name, cap, plan) in [
        ("seed-one-chunk", 63u8, &[][..]),
        ("seed-small-chunks", 40, &[1u8, 3, 7, 2][..]),
        ("seed-tight-cap", 8, &[5u8, 15][..]),
    ] {
        let mut seed = vec![cap, u8::try_from(plan.len()).expect("a short plan")];
        seed.extend_from_slice(plan);
        seed.extend_from_slice("{\"a\":\"é😀\"}\n".as_bytes());
        seed.extend_from_slice(stream.as_bytes());
        write(&ndjson, name, &seed);
    }

    // log_frame: mode 0 = a raw stderr line.
    let frames = root.join("log_frame");
    let frame = LogFrame {
        ts: "2026-12-15T10:00:00Z".into(),
        level: "INFO".into(),
        target: "termihub_agent::io::stdio".into(),
        msg: "connected \"x\"\n".into(),
        cid: Some("c-1".into()),
        fields: [("session_id".to_string(), "s".to_string())].into(),
    };
    for (name, line) in [
        ("seed-framed", encode_line(&frame)),
        (
            "seed-unframed",
            "thread 'main' panicked at src/main.rs:1:1".into(),
        ),
        ("seed-future", "@termihub-log/2 {}".into()),
    ] {
        let mut seed = vec![0u8];
        seed.extend_from_slice(line.as_bytes());
        write(&frames, name, &seed);
    }

    // daemon_frame: cap byte (x4), plan count 0, then frames.
    let mut wire = vec![255u8, 0];
    wire.extend(daemon::encode_frame(daemon::MSG_INPUT, b"ls\n"));
    wire.extend(daemon::encode_frame(
        daemon::MSG_RESIZE,
        &daemon::encode_resize(80, 24),
    ));
    wire.extend(daemon::encode_frame(
        daemon::MSG_EXITED,
        &daemon::encode_exit(Some(3), Some(SessionEndCause::RemoteClosed)),
    ));
    wire.extend(daemon::encode_frame(daemon::MSG_PING, &[]));
    write(&root.join("daemon_frame"), "seed-frames", &wire);
}
