//! End-to-end test of the session-less request lanes (#7365).
//!
//! The lanes have protocol-loop tests with a scripted handler. This suite
//! drives the **real** agent binary over stdio and a slow file operation: a
//! `connection.files.read` the agent holds open until the test releases it
//! (the debug-build `TERMIHUB_AGENT_TEST_READ_GATE` hook) — a stand-in for a
//! large file read over a slow link. A FIFO no longer serves: a whole-file
//! read refuses anything but a regular file (#7663).
//!
//! What it proves:
//!
//! - while a file read on one connection is still running, a file listing in
//!   another file-browser pane (the agent host), `connections.list`,
//!   `connection.list` and `health.check` are answered;
//! - the read's own connection keeps its order: its next request is answered
//!   after the read;
//! - on the agent host a slow read delays no other read, while a write sent
//!   after it waits for it and the request after the write sees the write.
//!
//! The agent runs with `HOME` and the XDG folders pointed at a scratch dir.
//! Unix only, like the lanes' other end-to-end checks.
//!
//! ```sh
//! cargo test -p termihub-agent --test session_less_lanes_integration
//! ```

#![cfg(unix)]

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::Duration;

use base64::Engine as _;
use serde_json::{json, Value};
use tempfile::TempDir;
use termihub_core::backends::local_shell_scratch_env::ScratchShellEnv;

mod common;

use common::daemon_reaper::DaemonGuard;
use common::parent_death::GuardedSpawn;

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;

/// Budget for one response. Generous for a loaded runner; a passing run
/// returns as soon as the agent answers.
const STEP_TIMEOUT: Duration = Duration::from_secs(60);

/// How long the agent gets to answer a request it must keep waiting.
const QUIET: Duration = Duration::from_millis(400);

/// A real `termihub-agent --stdio` worker with a scratch home.
struct StdioAgent {
    child: Child,
    stdin: ChildStdin,
    lines: Receiver<String>,
    /// Responses read while waiting for another one, by request id.
    answered: HashMap<u64, Value>,
    next_id: u64,
    home: TempDir,
}

impl StdioAgent {
    /// An agent whose whole-file reads of `slow` wait for [`release`].
    fn spawn(slow: &Path) -> Self {
        let home = TempDir::new().expect("temp home");
        let stderr = std::fs::File::create(home.path().join("agent.stderr")).expect("stderr file");
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_termihub-agent"));
        cmd.arg("--stdio")
            // The suite saves a local connection: whatever shell the agent
            // might start gets the scratch shell environment (#6759). First,
            // so this agent's own scratch home and XDG folders below win.
            .envs(ScratchShellEnv::shared().vars())
            // Never the developer's real home, config, state or history.
            .env("HOME", home.path())
            .env("XDG_CONFIG_HOME", home.path().join(".config"))
            .env("XDG_DATA_HOME", home.path().join(".local/share"))
            .env("XDG_STATE_HOME", home.path().join(".local/state"))
            .env("HISTFILE", home.path().join(".history"))
            // `initialize` must not start a `docker info` child.
            .env("TERMIHUB_AGENT_SKIP_DOCKER_PROBE", "1")
            .env("TERMIHUB_AGENT_TEST_READ_GATE", slow)
            .envs(common::isolated_registry_env(home.path()))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(stderr);
        let mut child = {
            let _fork = common::fork_guard();
            cmd.spawn_guarded().expect("spawn agent")
        };
        let stdin = child.stdin.take().expect("piped stdin");
        let stdout = child.stdout.take().expect("piped stdout");
        let (tx, lines) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        Self {
            child,
            stdin,
            lines,
            answered: HashMap::new(),
            next_id: 1,
            home,
        }
    }

    fn stderr_log(&self) -> String {
        std::fs::read_to_string(self.home.path().join("agent.stderr")).unwrap_or_default()
    }

    /// Send one request without waiting for its response; returns its id.
    fn send(&mut self, method: &str, params: Value) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        let line = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        writeln!(self.stdin, "{line}").expect("write to agent");
        self.stdin.flush().expect("flush agent stdin");
        id
    }

    /// Read lines for at most `budget`, keeping every response.
    fn read_for(&mut self, budget: Duration, until: Option<u64>) {
        let deadline = std::time::Instant::now() + budget;
        loop {
            if until.is_some_and(|id| self.answered.contains_key(&id)) {
                return;
            }
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            let Ok(line) = self.lines.recv_timeout(left) else {
                return;
            };
            let Ok(msg) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if msg.get("method").is_some() {
                continue;
            }
            if let Some(id) = msg["id"].as_u64() {
                self.answered.insert(id, msg);
            }
        }
    }

    /// The successful result of request `id`, waiting for it if need be.
    fn result(&mut self, id: u64) -> Value {
        self.read_for(STEP_TIMEOUT, Some(id));
        let Some(response) = self.answered.remove(&id) else {
            panic!(
                "no response to request {id}; agent stderr:\n{}",
                self.stderr_log()
            );
        };
        assert!(response.get("error").is_none(), "request {id}: {response}");
        response["result"].clone()
    }

    /// Whether request `id` is still unanswered after the agent had time.
    fn still_waiting(&mut self, id: u64) -> bool {
        self.read_for(QUIET, Some(id));
        !self.answered.contains_key(&id)
    }

    fn rpc(&mut self, method: &str, params: Value) -> Value {
        let id = self.send(method, params);
        self.result(id)
    }

    fn initialize(&mut self) {
        self.rpc(
            "initialize",
            json!({
                "protocolVersion": "0.24.0",
                "client": "session-less-lanes-e2e",
                "clientVersion": "0.0.1",
            }),
        );
    }
}

impl Drop for StdioAgent {
    fn drop(&mut self) {
        // Kill by the exact PID we spawned.
        let _ = self.child.kill();
        let _ = self.child.wait();
        // The isolated registry lives in `home`; reap it by the PID serving it.
        drop(DaemonGuard::discover(&common::isolated_registry_endpoint(
            self.home.path(),
        )));
    }
}

/// The file at `path`, holding `data`, whose whole-file read the agent holds
/// until [`release`].
fn slow_file(path: &Path, data: &[u8]) {
    std::fs::write(path, data).expect("slow file");
}

/// Let the held read of `path` finish.
fn release(path: &Path) {
    let mut marker = path.as_os_str().to_owned();
    marker.push(".release");
    std::fs::write(marker, b"").expect("release marker");
}

fn path_str(path: &Path) -> &str {
    path.to_str().expect("a UTF-8 path")
}

/// The "done when" of #7365: a file listing in one file-browser pane and
/// `connections.list` are answered while a large file read on another
/// connection of the same agent is still running.
#[test]
fn a_slow_file_read_on_one_connection_delays_no_other_request() {
    let files = TempDir::new().expect("remote folder");
    std::fs::write(files.path().join("a.txt"), b"a").expect("seed");
    let slow = files.path().join("slow.bin");
    slow_file(&slow, b"slow bytes");
    let mut agent = StdioAgent::spawn(&slow);
    agent.initialize();

    // A saved local connection: its files are the agent host's, reached
    // through a connection of their own.
    let saved = agent.rpc(
        "connections.create",
        json!({"name": "Files", "type": "local", "config": {}}),
    );
    let connection = saved["id"].as_str().expect("the connection id").to_owned();

    let read = agent.send(
        "connection.files.read",
        json!({"connection_id": connection, "path": path_str(&slow)}),
    );
    let own_listing = agent.send(
        "connection.files.list",
        json!({"connection_id": connection, "path": path_str(files.path())}),
    );

    // Another pane, the saved connections, the sessions, the heartbeat.
    let listing = agent.rpc(
        "connection.files.list",
        json!({"path": path_str(files.path())}),
    );
    let names: Vec<&str> = listing["entries"]
        .as_array()
        .expect("entries")
        .iter()
        .filter_map(|entry| entry["name"].as_str())
        .collect();
    assert!(names.contains(&"a.txt"), "{names:?}");
    let connections = agent.rpc("connections.list", json!({}));
    assert!(connections.to_string().contains(&connection));
    agent.rpc("connection.list", json!({}));
    assert_eq!(agent.rpc("health.check", json!({}))["status"], "ok");

    assert!(
        agent.still_waiting(read),
        "the read is still held; agent stderr:\n{}",
        agent.stderr_log()
    );
    assert!(
        agent.still_waiting(own_listing),
        "the read's own connection keeps its order"
    );

    release(&slow);
    let data = agent.result(read);
    assert_eq!(
        B64.decode(data["data"].as_str().expect("data"))
            .expect("base64"),
        b"slow bytes"
    );
    agent.result(own_listing);
}

/// On the agent host a slow read delays no other read. A write sent after it
/// waits for it, and the request sent after the write sees the write: no
/// request passes an earlier one that changes what it reads.
#[test]
fn a_host_write_keeps_its_place_between_the_reads() {
    let files = TempDir::new().expect("remote folder");
    let slow = files.path().join("slow.bin");
    slow_file(&slow, b"x");
    let mut agent = StdioAgent::spawn(&slow);
    agent.initialize();
    let target = files.path().join("target.txt");
    std::fs::write(&target, b"old").expect("seed");

    let read = agent.send("connection.files.read", json!({"path": path_str(&slow)}));
    // A read beside the slow read.
    let before = agent.rpc("connection.files.stat", json!({"path": path_str(&target)}));
    assert_eq!(before["size"], 3);

    let write = agent.send(
        "connection.files.write",
        json!({"path": path_str(&target), "data": B64.encode(b"the new content")}),
    );
    let after = agent.send("connection.files.stat", json!({"path": path_str(&target)}));
    assert!(
        agent.still_waiting(write),
        "the write waits for the read sent before it"
    );
    assert!(
        agent.still_waiting(after),
        "the stat waits for the write sent before it"
    );
    assert_eq!(std::fs::read(&target).expect("target"), b"old");

    release(&slow);
    agent.result(read);
    agent.result(write);
    assert_eq!(agent.result(after)["size"], 15);
    assert_eq!(std::fs::read(&target).expect("target"), b"the new content");
}
