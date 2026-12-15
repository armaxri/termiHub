//! Hardening of the `--listen` TCP transport (#7664).
//!
//! - A peer that connects and never authenticates must not hold up a valid
//!   client: pre-auth handshakes run side by side, and only a successful auth
//!   takes the active-client slot.
//! - An authenticated client takes over from the active one, so a stale
//!   (half-open) client can never lock the agent out.
//! - A peer that fails auth leaves the active client alone.
//! - A non-loopback bind address is refused unless `--listen-insecure-remote`
//!   is given.
//!
//! Every test is named `live_agent_tcp_*` so Windows CI runs it in the
//! isolated serial job (#2495, #3615). Loopback sockets only.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use tempfile::TempDir;
use termihub_core::backends::local_shell_scratch_env::ScratchShellEnv;

mod common;

use common::parent_death::GuardedSpawn;

/// The agent's pre-auth handshake deadline (`AUTH_HANDSHAKE_TIMEOUT`).
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a valid client may take to get its `initialize` answer while a
/// silent peer sits in the handshake. Well under [`HANDSHAKE_TIMEOUT`]: before
/// #7664 the valid client queued behind the silent one for the whole 10 s.
const PROMPT_ANSWER: Duration = Duration::from_secs(5);
const STARTUP_TIMEOUT: Duration = Duration::from_secs(30);

fn agent_binary() -> &'static str {
    env!("CARGO_BIN_EXE_termihub-agent")
}

/// A spawned agent, killed on drop, with its config dir and bound address.
struct Agent {
    child: Child,
    config_home: TempDir,
    addr: String,
}

impl Drop for Agent {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn agent_command(config_home: &TempDir, listen_args: &[&str]) -> Command {
    let mut cmd = Command::new(agent_binary());
    cmd.arg("--listen")
        .args(listen_args)
        .envs(ScratchShellEnv::shared().vars())
        .envs(common::isolated_registry_env(config_home.path()))
        .env("XDG_CONFIG_HOME", config_home.path())
        .env("TERMIHUB_AGENT_WORKER_THREADS", "2")
        .env("TERMIHUB_AGENT_SKIP_DOCKER_PROBE", "1")
        .env("RUST_LOG", "info")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    cmd
}

fn spawn_agent() -> Agent {
    let config_home = TempDir::new().expect("temp config dir");
    let mut child = {
        let _guard = common::fork_guard();
        agent_command(&config_home, &["127.0.0.1:0"])
            .spawn_guarded()
            .expect("spawn agent")
    };
    let stderr = child.stderr.take().expect("piped stderr");
    let addr = read_listen_addr(stderr);
    Agent {
        child,
        config_home,
        addr,
    }
}

/// Wait for `Listening on <addr>`, then keep draining stderr in the background.
fn read_listen_addr(stderr: std::process::ChildStderr) -> String {
    let mut reader = BufReader::new(stderr);
    let deadline = Instant::now() + STARTUP_TIMEOUT;
    let mut found = None;
    while Instant::now() < deadline {
        let mut line = String::new();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {
                if let Some(rest) = line.split("Listening on ").nth(1) {
                    found = rest.split_whitespace().next().map(str::to_string);
                    break;
                }
            }
            Err(e) => panic!("reading agent stderr: {e}"),
        }
    }
    std::thread::spawn(move || {
        let mut sink = Vec::new();
        let _ = reader.read_to_end(&mut sink);
    });
    found.expect("agent never logged a `Listening on` address")
}

fn connect(addr: &str) -> TcpStream {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        match TcpStream::connect(addr) {
            Ok(s) => return s,
            Err(e) if Instant::now() >= deadline => panic!("connect {addr}: {e}"),
            Err(_) => std::thread::sleep(Duration::from_millis(50)),
        }
    }
}

/// Read one line byte-wise (so nothing past the newline is buffered away).
fn read_line_raw(stream: &mut TcpStream) -> std::io::Result<Option<String>> {
    let mut out = Vec::new();
    let mut byte = [0u8; 1];
    loop {
        if stream.read(&mut byte)? == 0 {
            return Ok(None);
        }
        if byte[0] == b'\n' {
            return Ok(Some(String::from_utf8_lossy(&out).into_owned()));
        }
        out.push(byte[0]);
    }
}

/// Send `initialize` (id `id`) and return its response, skipping notifications.
fn initialize(stream: &mut TcpStream, id: i64, within: Duration) -> serde_json::Value {
    stream.set_read_timeout(Some(within)).expect("read timeout");
    let request = format!(
        concat!(
            r#"{{"jsonrpc":"2.0","id":{},"method":"initialize","params":"#,
            r#"{{"protocolVersion":"0.3.0","client":"hardening-test","#,
            r#""clientVersion":"1.0.0","agentSettings":{{}}}}}}"#,
            "\n"
        ),
        id
    );
    stream
        .write_all(request.as_bytes())
        .expect("write initialize");
    loop {
        let line = read_line_raw(stream)
            .unwrap_or_else(|e| panic!("no initialize answer within {within:?}: {e}"))
            .expect("agent closed the connection before answering initialize");
        let value: serde_json::Value =
            serde_json::from_str(&line).unwrap_or_else(|e| panic!("not JSON: {e}: {line}"));
        if value["id"].as_i64() == Some(id) {
            return value;
        }
    }
}

/// A connected, authenticated and initialized client.
fn ready_client(agent: &Agent, token: &str) -> TcpStream {
    let mut stream = connect(&agent.addr);
    stream
        .set_read_timeout(Some(HANDSHAKE_TIMEOUT))
        .expect("read timeout");
    common::authenticate_raw(&mut stream, token);
    let reply = initialize(&mut stream, 1, Duration::from_secs(15));
    assert!(reply["result"].is_object(), "initialize failed: {reply}");
    stream
}

/// Whether the agent closed `stream` within `within` (reads until EOF/error).
fn closed_within(stream: &mut TcpStream, within: Duration) -> bool {
    let deadline = Instant::now() + within;
    stream
        .set_read_timeout(Some(Duration::from_millis(200)))
        .expect("read timeout");
    let mut buf = [0u8; 4096];
    while Instant::now() < deadline {
        match stream.read(&mut buf) {
            Ok(0) => return true,
            Ok(_) => {}
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) => {}
            Err(_) => return true,
        }
    }
    false
}

#[test]
fn live_agent_tcp_silent_peer_does_not_delay_a_valid_client() {
    let agent = spawn_agent();
    let token = common::read_listen_token(agent.config_home.path());

    // A peer that connects and never says a word sits in the handshake.
    let _silent = connect(&agent.addr);
    std::thread::sleep(Duration::from_millis(200));

    let started = Instant::now();
    let mut client = connect(&agent.addr);
    client
        .set_read_timeout(Some(PROMPT_ANSWER))
        .expect("read timeout");
    common::authenticate_raw(&mut client, &token);
    let reply = initialize(&mut client, 1, PROMPT_ANSWER);
    assert!(reply["result"].is_object(), "initialize failed: {reply}");
    let elapsed = started.elapsed();
    assert!(
        elapsed < PROMPT_ANSWER,
        "the valid client waited {elapsed:?} behind a silent peer"
    );
}

#[test]
fn live_agent_tcp_authenticated_client_takes_over_an_active_one() {
    let agent = spawn_agent();
    let token = common::read_listen_token(agent.config_home.path());

    // The first client stays connected and idle — as a half-open client would.
    let mut stale = ready_client(&agent, &token);

    let mut fresh = connect(&agent.addr);
    fresh
        .set_read_timeout(Some(PROMPT_ANSWER))
        .expect("read timeout");
    common::authenticate_raw(&mut fresh, &token);
    let reply = initialize(&mut fresh, 2, PROMPT_ANSWER);
    assert!(reply["result"].is_object(), "initialize failed: {reply}");

    assert!(
        closed_within(&mut stale, Duration::from_secs(10)),
        "the replaced client's connection was not closed"
    );
}

#[test]
fn live_agent_tcp_failed_auth_does_not_displace_the_active_client() {
    let agent = spawn_agent();
    let token = common::read_listen_token(agent.config_home.path());
    let mut active = ready_client(&agent, &token);

    let mut intruder = connect(&agent.addr);
    intruder
        .set_read_timeout(Some(HANDSHAKE_TIMEOUT))
        .expect("read timeout");
    let bad = format!("{}\n", common::auth_request_line("not-the-token"));
    intruder.write_all(bad.as_bytes()).expect("write bad auth");
    let answer = read_line_raw(&mut intruder).expect("read rejection");
    if let Some(line) = answer {
        let value: serde_json::Value = serde_json::from_str(&line).expect("rejection JSON");
        assert!(value["error"].is_object(), "bad token accepted: {line}");
    }

    // The active client still gets answers.
    let reply = initialize(&mut active, 3, PROMPT_ANSWER);
    assert!(reply["result"].is_object(), "initialize failed: {reply}");
}

#[test]
fn live_agent_tcp_refuses_a_non_loopback_bind_without_the_flag() {
    let config_home = TempDir::new().expect("temp config dir");
    let mut child = {
        let _guard = common::fork_guard();
        agent_command(&config_home, &["0.0.0.0:0"])
            .spawn_guarded()
            .expect("spawn agent")
    };
    let deadline = Instant::now() + STARTUP_TIMEOUT;
    let status = loop {
        if let Some(status) = child.try_wait().expect("try_wait") {
            break status;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            panic!("agent kept running on a non-loopback bind without the opt-in flag");
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    let mut stderr = String::new();
    child
        .stderr
        .take()
        .expect("piped stderr")
        .read_to_string(&mut stderr)
        .expect("read stderr");
    assert!(!status.success(), "agent exited successfully: {stderr}");
    assert!(
        stderr.contains("--listen-insecure-remote"),
        "the refusal must name the opt-in flag: {stderr}"
    );
    assert!(
        !stderr.contains("Listening on"),
        "the agent bound a non-loopback address: {stderr}"
    );
}
