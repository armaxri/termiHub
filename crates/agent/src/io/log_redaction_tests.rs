//! The debug log never carries file contents, and never one huge line
//! (#7729).

use std::io;
use std::sync::{Arc, Mutex, OnceLock};

use base64::Engine;
use termihub_core::protocol::methods as pm;
use tracing_subscriber::fmt::MakeWriter;

use super::*;

/// File bytes no log line may contain, in either form.
const SECRET: &[u8] = b"-----BEGIN OPENSSH PRIVATE KEY----- hunter2 secret contents";

fn secret_b64() -> String {
    base64::engine::general_purpose::STANDARD.encode(SECRET)
}

fn write_request(method: &str) -> String {
    serde_json::json!({
        "jsonrpc": "2.0",
        "id": 7,
        "method": method,
        "params": {
            "connection_id": "c1",
            "path": "/home/u/.ssh/id_ed25519",
            "offset": 0,
            "data": secret_b64(),
        }
    })
    .to_string()
}

fn assert_no_payload(logged: &str) {
    assert!(
        !logged.contains(&secret_b64()),
        "base64 body logged: {logged}"
    );
    assert!(!logged.contains("hunter2"), "file bytes logged: {logged}");
}

#[test]
fn a_files_write_request_logs_its_path_and_size_but_not_its_body() {
    for method in [pm::CONNECTION_FILES_WRITE, pm::CONNECTION_FILES_WRITE_RANGE] {
        let logged = request_for_log(&write_request(method)).into_owned();
        assert_no_payload(&logged);
        assert!(logged.contains(method), "method kept: {logged}");
        assert!(
            logged.contains("/home/u/.ssh/id_ed25519"),
            "path kept: {logged}"
        );
        assert!(
            logged.contains(&format!("{} bytes", SECRET.len())),
            "byte count logged: {logged}"
        );
    }
}

#[test]
fn a_files_read_response_logs_its_size_but_not_its_body() {
    let response = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 7,
        "result": { "data": secret_b64(), "size": SECRET.len(), "eof": true }
    })
    .to_string();
    let logged = response_for_log(&response).into_owned();
    assert_no_payload(&logged);
    assert!(
        logged.contains(&format!("{} bytes", SECRET.len())),
        "{logged}"
    );
    assert!(logged.contains("\"id\":7"), "id kept: {logged}");
}

#[test]
fn other_lines_are_logged_as_they_are() {
    let line = r#"{"jsonrpc":"2.0","id":1,"method":"connection.files.list","params":{"path":"/"}}"#;
    assert_eq!(request_for_log(line), line);
    let response = r#"{"jsonrpc":"2.0","id":1,"result":{"entries":[]}}"#;
    assert_eq!(response_for_log(response), response);
}

#[test]
fn a_long_line_is_capped() {
    let line = format!("{{\"x\":\"{}\"}}", "é".repeat(100_000));
    let logged = capped(&line);
    assert!(
        logged.len() <= MAX_LOGGED_LINE + 64,
        "capped: {}",
        logged.len()
    );
    assert!(
        logged.contains(&format!("{} bytes", line.len())),
        "total noted"
    );
    assert_eq!(capped("short"), "short");
}

/// A `MakeWriter` that appends into a shared buffer.
#[derive(Clone, Default)]
struct Buf(Arc<Mutex<Vec<u8>>>);

impl io::Write for Buf {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0.lock().expect("buf").extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl<'a> MakeWriter<'a> for Buf {
    type Writer = Buf;
    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

/// Debug-level log capture for the current thread, until the guard drops.
pub(crate) struct DebugCapture {
    buf: Buf,
    _guard: tracing::subscriber::DefaultGuard,
}

impl DebugCapture {
    /// Start capturing everything logged at debug level on this thread.
    pub(crate) fn start() -> Self {
        use tracing::subscriber::NoSubscriber;
        use tracing::Dispatch;
        // Pin two no-op dispatchers so a parallel test cannot cache a shared
        // callsite's interest as `never` for this subscriber.
        static PINNED: OnceLock<[Dispatch; 2]> = OnceLock::new();
        PINNED.get_or_init(|| {
            [
                Dispatch::new(NoSubscriber::default()),
                Dispatch::new(NoSubscriber::default()),
            ]
        });
        let buf = Buf::default();
        let subscriber = tracing_subscriber::fmt()
            .with_writer(buf.clone())
            .with_max_level(tracing::Level::DEBUG)
            .with_ansi(false)
            .finish();
        let guard = tracing::subscriber::set_default(subscriber);
        Self { buf, _guard: guard }
    }

    /// Everything logged so far.
    pub(crate) fn output(&self) -> String {
        let bytes = self.buf.0.lock().expect("buf").clone();
        String::from_utf8(bytes).expect("utf-8")
    }
}

/// Everything `run` logs at debug level, through the transport's own calls.
fn debug_output(run: impl FnOnce()) -> String {
    let capture = DebugCapture::start();
    run();
    capture.output()
}

#[test]
fn the_transport_debug_log_never_carries_a_files_write_body() {
    let output = debug_output(|| {
        crate::io::transport::log_received(&write_request(pm::CONNECTION_FILES_WRITE));
    });
    assert!(
        output.contains("Received"),
        "the request was logged: {output}"
    );
    assert_no_payload(&output);
}

#[test]
fn an_unparsable_file_write_logs_none_of_its_text() {
    let line = write_request(pm::CONNECTION_FILES_WRITE);
    let broken = &line[..line.len() - 2];
    let logged = request_for_log(broken).into_owned();
    assert_no_payload(&logged);
    assert!(logged.contains("unparsable"), "{logged}");
}

/// `request` with every `.` of its method name spelled as a JSON escape, which
/// any JSON reader (jsonrpsee included) decodes back to the plain name.
fn escaped(request: &str, method: &str) -> String {
    let plain = format!("\"{method}\"");
    assert!(request.contains(&plain), "{request}");
    request.replace(&plain, &format!("\"{}\"", method.replace('.', "\\u002e")))
}

#[test]
fn an_escaped_files_write_request_logs_no_body() {
    for method in [pm::CONNECTION_FILES_WRITE, pm::CONNECTION_FILES_WRITE_RANGE] {
        let line = escaped(&write_request(method), method);
        let logged = request_for_log(&line).into_owned();
        assert_no_payload(&logged);
        assert!(
            logged.contains(&format!("{} bytes", SECRET.len())),
            "byte count logged: {logged}"
        );
    }
}

#[test]
fn the_transport_debug_log_never_carries_an_escaped_files_write_body() {
    let line = escaped(
        &write_request(pm::CONNECTION_FILES_WRITE),
        pm::CONNECTION_FILES_WRITE,
    );
    let output = debug_output(|| crate::io::transport::log_received(&line));
    assert!(output.contains("Received"), "logged: {output}");
    assert_no_payload(&output);
}

#[test]
fn a_files_write_with_an_escaped_data_member_logs_no_body() {
    let line = escaped(
        &write_request(pm::CONNECTION_FILES_WRITE),
        pm::CONNECTION_FILES_WRITE,
    )
    .replace("\"data\"", "\"d\\u0061ta\"");
    assert_no_payload(&request_for_log(&line));
}

#[test]
fn a_files_write_with_a_repeated_method_member_logs_no_body() {
    // A JSON reader keeps one copy of a repeated member; whichever copy names
    // the file write, the body must not be logged.
    let body = format!(
        r#""params":{{"connection_id":"c1","path":"/k","data":"{}"}}"#,
        secret_b64()
    );
    for (first, second) in [
        (pm::CONNECTION_FILES_WRITE, pm::CONNECTION_FILES_LIST),
        (pm::CONNECTION_FILES_LIST, pm::CONNECTION_FILES_WRITE),
    ] {
        let line =
            format!(r#"{{"jsonrpc":"2.0","id":1,"method":"{first}","method":"{second}",{body}}}"#);
        assert_no_payload(&request_for_log(&line));
    }
}

#[test]
fn a_positional_files_write_logs_no_body() {
    let line = serde_json::json!([
        "2.0",
        7,
        pm::CONNECTION_FILES_WRITE,
        { "connection_id": "c1", "path": "/k", "data": secret_b64() }
    ])
    .to_string();
    assert_no_payload(&request_for_log(&line));
}

#[test]
fn an_unparsable_escaped_files_write_logs_none_of_its_text() {
    let line = escaped(
        &write_request(pm::CONNECTION_FILES_WRITE),
        pm::CONNECTION_FILES_WRITE,
    );
    let broken = &line[..line.len() - 2];
    let logged = request_for_log(broken).into_owned();
    assert_no_payload(&logged);
    assert!(logged.contains("unparsable"), "{logged}");
}

#[test]
fn an_escaped_files_read_logs_no_body_on_either_line() {
    let request = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 7,
        "method": pm::CONNECTION_FILES_READ,
        "params": { "connection_id": "c1", "path": "/k" }
    })
    .to_string();
    let request = escaped(&request, pm::CONNECTION_FILES_READ);
    let response = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 7,
        "result": { "data": secret_b64(), "size": SECRET.len(), "eof": true }
    })
    .to_string();
    let output = debug_output(|| {
        crate::io::transport::log_received(&request);
        crate::io::transport::log_sent(&response);
    });
    assert!(output.contains("Received"), "request logged: {output}");
    assert!(output.contains("Sending"), "response logged: {output}");
    assert_no_payload(&output);
}

#[test]
fn secret_members_are_recognised_by_name() {
    for name in [
        "password",
        "sshPassword",
        "proxy_password",
        "keyPassphrase",
        "key-passphrase",
        "privateKey",
        "authToken",
        "apiToken",
        "secret",
        "credentials",
    ] {
        assert!(is_secret_member(name), "{name} is a secret");
    }
    for name in [
        "keyPath",
        "updateAuthTokenPath",
        "credentialRef",
        "passwordPrompt",
        "authMethod",
        "username",
        "host",
        "data",
    ] {
        assert!(!is_secret_member(name), "{name} is not a secret");
    }
}

#[test]
fn a_connection_create_request_logs_its_shape_but_not_its_password() {
    let line = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "connection.create",
        "params": {"type": "ssh", "config": {
            "host": "h", "password": "hunter2", "savePassword": true,
            "jumpHosts": [{"host": "j", "keyPassphrase": "hunter2"}],
        }}
    })
    .to_string();
    let logged = request_for_log(&line).into_owned();
    assert!(!logged.contains("hunter2"), "secret logged: {logged}");
    assert!(logged.contains("connection.create"), "{logged}");
    assert!(logged.contains("\"savePassword\":true"), "{logged}");
    assert!(logged.contains(REDACTED), "{logged}");
}
