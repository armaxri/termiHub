//! End-to-end test of relayed SSH keyboard-interactive (OTP / 2FA) prompts
//! (#3436, follow-up to #3375).
//!
//! Every hop of the relay has unit coverage with a mock on the far side. This
//! suite drives the **real** chain instead:
//!
//! ```text
//! test (desktop stand-in) ⇄ agent worker (--stdio) ⇄ session daemon ⇄ sshd
//! ```
//!
//! - The "sshd" is core's in-process keyboard-interactive server
//!   (`termihub_core::backends::ssh::ki_test_server`, exposed through the
//!   `ssh-test-support` feature) listening on a loopback TCP port. It asks a
//!   password round, then a one-time-code round — the shape of a PAM stack that
//!   adds an OTP after the password. No Docker, so this runs in per-PR CI.
//! - The worker is the real `termihub-agent --stdio` binary. The SSH connect of
//!   an agent-hosted session happens in a **separate session-daemon process**
//!   the worker spawns, whose prompts reach the worker over the per-session
//!   relay socket and the desktop as `ssh.keyboard_interactive.prompt`.
//!
//! Host-key trust: the daemon checks the server key against
//! `~/.ssh/known_hosts` (no verifier is registered in an agent). Each agent runs
//! with `HOME` pointed at a temp dir whose `known_hosts` trusts only this
//! server's fixed key, which also isolates the agent's config and state from
//! the developer's real ones.
//!
//! Every OS (#5160): the daemon, relay and known-hosts plumbing are the same
//! code on Windows, where the daemon's endpoint is a named pipe and the agent's
//! home comes from `USERPROFILE`. The suite drives a `--stdio` worker, not the
//! `--listen` cold starts the Windows leg runs serially (#2495, #3615).
//!
//! ```sh
//! cargo test -p termihub-agent --test ki_prompt_integration
//! ```

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde_json::{json, Value};
use tempfile::TempDir;
use termihub_core::backends::ssh::ki_test_server::{
    host_public_key_openssh, serve_tcp, PasswordPolicy, Round, Script, TcpServer,
};
use termihub_core::protocol::errors;
use termihub_core::protocol::methods as pm;

mod common;

use common::daemon_reaper::{session_endpoint_in, DaemonGuard};
use common::parent_death::GuardedSpawn;

/// The saved password the connection carries (auto-answered, never relayed).
const PASSWORD: &str = "hunter2";
/// The one-time code the server accepts.
const GOOD_CODE: &str = "123456";
/// The OTP prompt text — must not look like a password prompt, so core relays
/// it instead of auto-answering it.
const OTP_PROMPT: &str = "Verification code: ";

/// Budget for one step (a response or a notification). Generous: a create
/// spawns a daemon process and runs a full SSH handshake, which can be slow on
/// a loaded runner; a passing run returns as soon as the message arrives.
const STEP_TIMEOUT: Duration = Duration::from_secs(60);

/// How often [`wait_until`] re-checks its condition.
const POLL_INTERVAL: Duration = Duration::from_millis(10);

/// Poll `observe` until it returns `want` or [`STEP_TIMEOUT`] passes; panics
/// with the last value seen and `context` on timeout.
///
/// For server-side counters the client gets no acknowledgement for: the
/// value lands on the server's own runtime at some point after the client's
/// message was sent, so reading it once right after is a race (#3999). A
/// passing run returns on the first check that matches.
fn wait_until<T: PartialEq + std::fmt::Debug>(
    what: &str,
    want: T,
    mut observe: impl FnMut() -> T,
    context: impl Fn() -> String,
) {
    let deadline = Instant::now() + STEP_TIMEOUT;
    loop {
        let seen = observe();
        if seen == want {
            return;
        }
        if Instant::now() >= deadline {
            panic!(
                "{what}: expected {want:?}, still {seen:?} after {STEP_TIMEOUT:?}; {}",
                context()
            );
        }
        std::thread::sleep(POLL_INTERVAL);
    }
}

fn agent_binary() -> &'static str {
    env!("CARGO_BIN_EXE_termihub-agent")
}

/// Password round (auto-answered from the saved password), then an OTP round.
fn two_factor_script() -> Script {
    Script {
        rounds: vec![
            Round::new(vec![("Password: ", false)], vec![PASSWORD]),
            Round::new(vec![(OTP_PROMPT, false)], vec![GOOD_CODE]),
        ],
        password: PasswordPolicy::Disabled,
    }
}

/// The 2FA server, driven by its own runtime (the agent side is plain
/// blocking process I/O). Field order matters: the server drops before the
/// runtime that drives it.
struct Fixture {
    server: TcpServer,
    _rt: tokio::runtime::Runtime,
}

impl Fixture {
    fn start() -> Self {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("tokio runtime");
        let server = rt
            .block_on(serve_tcp(two_factor_script()))
            .expect("start keyboard-interactive server");
        Self { server, _rt: rt }
    }

    fn port(&self) -> u16 {
        self.server.addr.port()
    }

    /// Responses the server received, per round, across all connections.
    fn responses(&self) -> Vec<Vec<String>> {
        self.server.observed.lock().unwrap().responses.clone()
    }

    fn authenticated(&self) -> usize {
        self.server.observed.lock().unwrap().authenticated
    }

    /// Shell requests the server has processed. The SSH backend sends the
    /// shell request without asking for a reply (`want_reply = false`), so
    /// nothing the client sees orders it before this read — wait for it with
    /// [`wait_until`], never assert it directly.
    fn shells(&self) -> usize {
        self.server.observed.lock().unwrap().shells
    }

    /// Settings for an agent `ssh` session to this server.
    fn ssh_config(&self, auth_method: &str) -> Value {
        json!({
            "host": "127.0.0.1",
            "port": self.port(),
            "username": "alice",
            "authMethod": auth_method,
            "password": PASSWORD,
            "enableMonitoring": false,
            "enableFileBrowser": false,
        })
    }
}

/// A real `termihub-agent --stdio` worker playing against a test "desktop".
struct StdioAgent {
    child: Child,
    stdin: ChildStdin,
    lines: Receiver<String>,
    /// Messages read while waiting for something else, in arrival order.
    stash: VecDeque<Value>,
    next_id: u64,
    home: TempDir,
    /// Session daemons to reap if a test fails before closing them.
    daemons: Vec<DaemonGuard>,
    /// The agent session named by the last relayed prompt.
    last_prompt_session: Option<String>,
    /// The `connection.create` named by the last relayed prompt (#7409).
    last_prompt_create: Option<Value>,
}

impl StdioAgent {
    /// Spawn an agent whose `HOME` trusts `fixture`'s host key.
    fn spawn(fixture: &Fixture) -> Self {
        let home = TempDir::new().expect("temp home");
        let ssh_dir = home.path().join(".ssh");
        std::fs::create_dir_all(&ssh_dir).expect("create .ssh");
        std::fs::write(
            ssh_dir.join("known_hosts"),
            format!(
                "[127.0.0.1]:{} {}\n",
                fixture.port(),
                host_public_key_openssh()
            ),
        )
        .expect("write known_hosts");
        let stderr = std::fs::File::create(home.path().join("agent.stderr")).expect("stderr file");

        let mut cmd = Command::new(agent_binary());
        cmd.arg("--stdio")
            // `~/.ssh/known_hosts`: windows resolves `~` from USERPROFILE.
            .env("HOME", home.path())
            .env("USERPROFILE", home.path())
            .env("XDG_CONFIG_HOME", home.path().join(".config"))
            .env("XDG_DATA_HOME", home.path().join(".local/share"))
            .env("XDG_STATE_HOME", home.path().join(".local/state"))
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
            stash: VecDeque::new(),
            next_id: 1,
            home,
            daemons: Vec::new(),
            last_prompt_session: None,
            last_prompt_create: None,
        }
    }

    fn stderr_log(&self) -> String {
        std::fs::read_to_string(self.home.path().join("agent.stderr")).unwrap_or_default()
    }

    /// Send a request and return its id.
    fn send(&mut self, method: &str, params: Value) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        let line = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        writeln!(self.stdin, "{line}").expect("write to agent");
        self.stdin.flush().expect("flush agent stdin");
        id
    }

    /// The first message (stashed or new) matching `pred`; others are stashed.
    fn wait_for(&mut self, what: &str, pred: impl Fn(&Value) -> bool) -> Value {
        if let Some(pos) = self.stash.iter().position(&pred) {
            return self.stash.remove(pos).expect("stashed message");
        }
        let deadline = Instant::now() + STEP_TIMEOUT;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            let line = match self.lines.recv_timeout(left) {
                Ok(line) => line,
                Err(e) => panic!(
                    "no {what} from the agent ({e}); agent stderr:\n{}",
                    self.stderr_log()
                ),
            };
            let Ok(msg) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if pred(&msg) {
                return msg;
            }
            self.stash.push_back(msg);
        }
    }

    fn response(&mut self, id: u64) -> Value {
        self.wait_for(&format!("response to request {id}"), |m| {
            m["id"] == json!(id) && m.get("method").is_none()
        })
    }

    fn rpc(&mut self, method: &str, params: Value) -> Value {
        let id = self.send(method, params);
        self.response(id)
    }

    /// `initialize`, advertising the prompt relay or not (an older desktop).
    /// The agent advertises its own relay support either way; what an older
    /// desktop changes is whether the agent may send it prompts.
    fn initialize(&mut self, prompt_capable: bool) -> Value {
        let mut params = json!({
            "protocolVersion": "0.23.0",
            "client": "ki-prompt-e2e",
            "clientVersion": "0.0.1",
        });
        if prompt_capable {
            params["clientCapabilities"] = json!({"keyboardInteractivePrompts": true});
        }
        let resp = self.rpc("initialize", params);
        assert_eq!(
            resp["result"]["capabilities"]["keyboardInteractivePrompts"], true,
            "initialize: {resp}"
        );
        resp
    }

    /// Start an `ssh` create; returns the request id.
    fn start_create(&mut self, config: Value) -> u64 {
        self.send(
            pm::CONNECTION_CREATE,
            json!({"type": "ssh", "title": "otp-e2e", "config": config}),
        )
    }

    /// Wait for the relayed OTP round and check what the desktop is shown.
    fn expect_otp_prompt(&mut self, port: u16) -> String {
        let prompt = self.wait_for("ssh.keyboard_interactive.prompt", |m| {
            m["method"] == pm::SSH_KEYBOARD_INTERACTIVE_PROMPT
        });
        let p = &prompt["params"];
        self.last_prompt_session = p["sessionId"].as_str().map(str::to_string);
        self.last_prompt_create = p.get("createId").cloned();
        assert_eq!(p["host"], "127.0.0.1", "{prompt}");
        assert_eq!(p["port"], json!(port), "{prompt}");
        assert_eq!(p["username"], "alice", "{prompt}");
        assert_eq!(p["prompts"].as_array().map(Vec::len), Some(1), "{prompt}");
        assert_eq!(p["prompts"][0]["prompt"], OTP_PROMPT, "{prompt}");
        assert_eq!(p["prompts"][0]["echo"], false, "{prompt}");
        p["requestId"]
            .as_str()
            .expect("prompt requestId")
            .to_string()
    }

    /// Answer a relayed round (`None` = the user cancelled the dialog).
    fn respond(&mut self, request_id: &str, answer: Option<&str>) {
        let responses = answer.map(|a| json!([a])).unwrap_or(Value::Null);
        let resp = self.rpc(
            pm::SSH_KEYBOARD_INTERACTIVE_RESPOND,
            json!({"requestId": request_id, "responses": responses}),
        );
        assert_eq!(resp["result"]["accepted"], true, "respond: {resp}");
    }

    /// Whether any relayed prompt reached this desktop.
    fn saw_prompt(&self) -> bool {
        self.stash
            .iter()
            .any(|m| m["method"] == pm::SSH_KEYBOARD_INTERACTIVE_PROMPT)
    }
}

impl Drop for StdioAgent {
    fn drop(&mut self) {
        // Kill by the exact PID we spawned; session daemons are reaped by
        // their `DaemonGuard`s (endpoint-verified PIDs) as `daemons` drops.
        let _ = self.child.kill();
        let _ = self.child.wait();
        // The isolated registry lives in `home`; reap it by the PID serving it.
        drop(DaemonGuard::discover(&common::isolated_registry_endpoint(
            self.home.path(),
        )));
    }
}

fn decode_output(msg: &Value) -> String {
    let b64 = msg["params"]["data"].as_str().unwrap_or("");
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .unwrap_or_default();
    String::from_utf8_lossy(&bytes).into_owned()
}

/// Create an `ssh` session on `fixture`, answering the OTP round with the
/// good code; returns its id once the daemon reaped later is registered.
fn create_session(agent: &mut StdioAgent, fixture: &Fixture) -> String {
    let create = agent.start_create(fixture.ssh_config("password"));
    let request_id = agent.expect_otp_prompt(fixture.port());
    agent.respond(&request_id, Some(GOOD_CODE));

    let resp = agent.response(create);
    let session_id = resp["result"]["session_id"]
        .as_str()
        .unwrap_or_else(|| panic!("create failed: {resp}"))
        .to_string();
    if let Some(guard) = DaemonGuard::discover(&session_endpoint_in(agent.home.path(), &session_id))
    {
        agent.daemons.push(guard);
    }
    session_id
}

/// Attach `session_id` and wait until the server started its shell.
fn attach_shell(agent: &mut StdioAgent, fixture: &Fixture, session_id: &str) {
    let attach = agent.rpc(pm::CONNECTION_ATTACH, json!({"session_id": session_id}));
    assert!(attach["result"].is_object(), "attach failed: {attach}");
    // The shell request carries no reply, so attach can return before the
    // server has handled it (#3999): wait for the count, bounded.
    wait_until(
        "shell requests the server processed",
        1,
        || fixture.shells(),
        || format!("agent stderr:\n{}", agent.stderr_log()),
    );
}

/// Type `line` into the session's shell.
fn type_line(agent: &mut StdioAgent, session_id: &str, line: &str) {
    let write = agent.rpc(
        pm::CONNECTION_WRITE,
        json!({
            "session_id": session_id,
            "data": base64::engine::general_purpose::STANDARD.encode(format!("{line}\n")),
        }),
    );
    assert!(write.get("error").is_none(), "write failed: {write}");
}

/// A correct one-time code completes the connect: the session is created, the
/// daemon's SSH session reaches the server's shell, and data round-trips.
#[test]
fn answered_otp_prompt_connects_the_session() {
    let fixture = Fixture::start();
    let mut agent = StdioAgent::spawn(&fixture);
    agent.initialize(true);

    let session_id = create_session(&mut agent, &fixture);

    // The saved password was auto-answered; only the OTP was relayed.
    assert_eq!(
        fixture.responses(),
        vec![vec![PASSWORD.to_string()], vec![GOOD_CODE.to_string()]]
    );
    assert_eq!(fixture.authenticated(), 1);

    attach_shell(&mut agent, &fixture, &session_id);

    // Round-trip data through the daemon's SSH channel: the server's shell
    // echoes what it receives.
    let marker = "otp-e2e-echo-marker";
    type_line(&mut agent, &session_id, marker);
    agent.wait_for("the echoed marker", |m| {
        m["method"] == pm::CONNECTION_OUTPUT && decode_output(m).contains(marker)
    });

    let close = agent.rpc(pm::CONNECTION_CLOSE, json!({"session_id": session_id}));
    assert!(close.get("error").is_none(), "close failed: {close}");
}

/// #5801: a shell the user exits with a status on an agent-hosted SSH session
/// ends it with a `connection.exit` that carries the status, so the desktop
/// shows "[Process exited with code 5]" and does not reconnect the tab.
#[test]
fn exited_ssh_shell_reports_its_status_on_connection_exit() {
    let fixture = Fixture::start();
    let mut agent = StdioAgent::spawn(&fixture);
    agent.initialize(true);
    let session_id = create_session(&mut agent, &fixture);
    attach_shell(&mut agent, &fixture, &session_id);

    type_line(&mut agent, &session_id, "exit 5");
    let exit = agent.wait_for("connection.exit", |m| {
        m["method"] == pm::CONNECTION_EXIT && m["params"]["session_id"] == json!(session_id)
    });
    assert_eq!(exit["params"]["exit_status"], 5, "{exit}");
    assert_eq!(exit["params"]["end_cause"], "remote_closed", "{exit}");
}

/// #7301: a second session's connect waits for its one-time code — for as
/// long as the user takes — and the first session's terminal keeps printing
/// meanwhile. Before, the agent held every session's output until the waiting
/// `connection.create` finished.
#[test]
fn another_sessions_output_flows_while_a_create_waits_for_its_otp() {
    let fixture = Fixture::start();
    let mut agent = StdioAgent::spawn(&fixture);
    agent.initialize(true);
    let first = create_session(&mut agent, &fixture);
    attach_shell(&mut agent, &fixture, &first);

    // Type into the first session and start the second connect right behind
    // it: the echo comes back while that connect waits for its code.
    let marker = "output-during-otp-wait";
    let write = agent.send(
        pm::CONNECTION_WRITE,
        json!({
            "session_id": first,
            "data": base64::engine::general_purpose::STANDARD.encode(format!("{marker}\n")),
        }),
    );
    let create = agent.start_create(fixture.ssh_config("password"));
    let request_id = agent.expect_otp_prompt(fixture.port());

    // The prompt is unanswered, so the create is still in flight.
    agent.wait_for("the first session's output during the OTP wait", |m| {
        m["method"] == pm::CONNECTION_OUTPUT
            && m["params"]["session_id"] == json!(first)
            && decode_output(m).contains(marker)
    });
    assert!(
        !agent
            .stash
            .iter()
            .any(|m| m["id"] == json!(create) && m.get("method").is_none()),
        "the create must still be waiting for its code"
    );
    assert!(agent.response(write).get("error").is_none());

    agent.respond(&request_id, Some(GOOD_CODE));
    let resp = agent.response(create);
    let second = resp["result"]["session_id"]
        .as_str()
        .unwrap_or_else(|| panic!("create failed: {resp}"))
        .to_string();
    if let Some(guard) = DaemonGuard::discover(&session_endpoint_in(agent.home.path(), &second)) {
        agent.daemons.push(guard);
    }

    for session_id in [first, second] {
        let close = agent.rpc(pm::CONNECTION_CLOSE, json!({"session_id": session_id}));
        assert!(close.get("error").is_none(), "close failed: {close}");
    }
}

/// Whether the response to request `id` has arrived (it stays stashed).
fn answered(agent: &StdioAgent, id: u64) -> bool {
    agent
        .stash
        .iter()
        .any(|m| m["id"] == json!(id) && m.get("method").is_none())
}

/// Answer the waiting create's prompt and close the given sessions plus the
/// one it brings up.
fn finish_create_and_close(
    agent: &mut StdioAgent,
    create: u64,
    request_id: &str,
    mut sessions: Vec<String>,
) {
    agent.respond(request_id, Some(GOOD_CODE));
    let resp = agent.response(create);
    let created = resp["result"]["session_id"]
        .as_str()
        .unwrap_or_else(|| panic!("create failed: {resp}"))
        .to_string();
    if let Some(guard) = DaemonGuard::discover(&session_endpoint_in(agent.home.path(), &created)) {
        agent.daemons.push(guard);
    }
    sessions.push(created);
    for session_id in sessions {
        let close = agent.rpc(pm::CONNECTION_CLOSE, json!({"session_id": session_id}));
        assert!(close.get("error").is_none(), "close failed: {close}");
    }
}

/// #7343: a `connection.create` waits for its one-time code — for as long as
/// the user takes — and keys typed into another terminal of the agent are
/// delivered meanwhile. Before, the agent served requests one at a time: the
/// write waited behind the create, so the terminal took no input until the
/// new connection was open or had failed.
#[test]
fn input_reaches_another_session_while_a_create_waits_for_its_otp() {
    let fixture = Fixture::start();
    let mut agent = StdioAgent::spawn(&fixture);
    agent.initialize(true);
    let first = create_session(&mut agent, &fixture);
    attach_shell(&mut agent, &fixture, &first);

    // The second connect is waiting for its code before anything is typed.
    let create = agent.start_create(fixture.ssh_config("password"));
    let request_id = agent.expect_otp_prompt(fixture.port());

    let marker = "input-during-otp-wait";
    let write = agent.send(
        pm::CONNECTION_WRITE,
        json!({
            "session_id": first,
            "data": base64::engine::general_purpose::STANDARD.encode(format!("{marker}\n")),
        }),
    );
    // A resize and a listing are served as well.
    let resize = agent.send(
        pm::CONNECTION_RESIZE,
        json!({"session_id": first, "cols": 100, "rows": 30}),
    );
    let list = agent.send(pm::CONNECTION_LIST, json!({}));

    assert!(agent.response(write).get("error").is_none());
    assert!(agent.response(resize).get("error").is_none());
    assert!(agent.response(list)["result"].is_object());
    agent.wait_for("the echo of what was typed during the OTP wait", |m| {
        m["method"] == pm::CONNECTION_OUTPUT
            && m["params"]["session_id"] == json!(first)
            && decode_output(m).contains(marker)
    });
    assert!(
        !answered(&agent, create),
        "the create must still be waiting for its code"
    );

    finish_create_and_close(&mut agent, create, &request_id, vec![first]);
}

/// #7344: a port-forward stream through the agent (a VNC or RDP session) keeps
/// carrying data in both directions while a `connection.create` waits for its
/// one-time code. Before, the agent held the stream's data until the create
/// finished, and did not read what the desktop sent.
#[test]
fn forward_data_flows_while_a_create_waits_for_its_otp() {
    use std::io::Read as _;

    let fixture = Fixture::start();
    let mut agent = StdioAgent::spawn(&fixture);
    agent.initialize(true);

    // The forward's target: a loopback socket this test holds the far end of.
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind target");
    let target_port = listener.local_addr().expect("target address").port();
    let stream_id = "fwd-during-otp-wait";
    let connect = agent.rpc(
        pm::AGENT_FORWARD_CONNECT,
        json!({"stream_id": stream_id, "host": "127.0.0.1", "port": target_port}),
    );
    assert!(connect.get("error").is_none(), "connect failed: {connect}");
    let (mut target, _) = listener.accept().expect("the agent connects to the target");
    target
        .set_read_timeout(Some(STEP_TIMEOUT))
        .expect("read timeout");

    let create = agent.start_create(fixture.ssh_config("password"));
    let request_id = agent.expect_otp_prompt(fixture.port());

    // Target → desktop: bytes the target sends during the wait arrive.
    let b64 = base64::engine::general_purpose::STANDARD;
    target
        .write_all(b"frame-during-otp-wait")
        .expect("target writes");
    let mut received = String::new();
    while !received.contains("frame-during-otp-wait") {
        let data = agent.wait_for("forward data during the OTP wait", |m| {
            m["method"] == pm::AGENT_FORWARD_DATA && m["params"]["stream_id"] == json!(stream_id)
        });
        received.push_str(&decode_output(&data));
    }

    // Desktop → target: bytes the desktop sends during the wait arrive.
    let sent = b"input-during-otp-wait";
    let data = agent.send(
        pm::AGENT_FORWARD_DATA,
        json!({"stream_id": stream_id, "data": b64.encode(sent)}),
    );
    let mut got = vec![0u8; sent.len()];
    target
        .read_exact(&mut got)
        .expect("the target reads what the desktop sent");
    assert_eq!(got, sent);
    assert!(agent.response(data).get("error").is_none());
    assert!(
        !answered(&agent, create),
        "the create must still be waiting for its code"
    );

    let close = agent.rpc(pm::AGENT_FORWARD_CLOSE, json!({"stream_id": stream_id}));
    assert!(close.get("error").is_none(), "close failed: {close}");
    finish_create_and_close(&mut agent, create, &request_id, Vec::new());
}

/// Dismissing the dialog fails the create with the typed `AUTH_CANCELLED`, and
/// the code is never sent to the server.
#[test]
fn cancelled_otp_prompt_fails_with_auth_cancelled() {
    let fixture = Fixture::start();
    let mut agent = StdioAgent::spawn(&fixture);
    agent.initialize(true);

    let create = agent.start_create(fixture.ssh_config("password"));
    let request_id = agent.expect_otp_prompt(fixture.port());
    agent.respond(&request_id, None);

    let resp = agent.response(create);
    assert_eq!(
        resp["error"]["code"],
        json!(errors::AUTH_CANCELLED),
        "{resp}"
    );
    assert_eq!(fixture.responses(), vec![vec![PASSWORD.to_string()]]);
    assert_eq!(fixture.authenticated(), 0);
}

/// A wrong code after the accepted password is a second-factor failure
/// (`SECOND_FACTOR_FAILED`), not a credential rejection — so the desktop keeps
/// the saved password.
#[test]
fn wrong_otp_code_fails_with_second_factor_failed() {
    let fixture = Fixture::start();
    let mut agent = StdioAgent::spawn(&fixture);
    agent.initialize(true);

    let create = agent.start_create(fixture.ssh_config("password"));
    let request_id = agent.expect_otp_prompt(fixture.port());
    agent.respond(&request_id, Some("000000"));

    let resp = agent.response(create);
    assert_eq!(
        resp["error"]["code"],
        json!(errors::SECOND_FACTOR_FAILED),
        "{resp}"
    );
    assert_eq!(
        fixture.responses(),
        vec![vec![PASSWORD.to_string()], vec!["000000".to_string()]]
    );
    assert_eq!(fixture.authenticated(), 0);
}

/// An older desktop never advertises the prompt relay: the agent must not send
/// it a prompt it cannot show, and a server that insists on an OTP fails the
/// create with the "no prompt is available here" message.
#[test]
fn old_desktop_without_the_capability_gets_no_prompt_and_a_clear_error() {
    let fixture = Fixture::start();
    let mut agent = StdioAgent::spawn(&fixture);
    agent.initialize(false);

    let create = agent.start_create(fixture.ssh_config("keyboard-interactive"));
    let resp = agent.response(create);
    let message = resp["error"]["message"].as_str().unwrap_or_default();
    assert!(
        message.contains("no prompt is available here"),
        "expected the no-prompt error, got: {resp}"
    );
    assert!(!agent.saw_prompt(), "an old desktop was sent a prompt");
    // The saved password was still auto-answered; the OTP round was not.
    assert_eq!(fixture.responses(), vec![vec![PASSWORD.to_string()]]);
    assert_eq!(fixture.authenticated(), 0);
}

/// The PIDs of `agent`'s session daemons for `session_id`, read from the
/// process table by parent PID and argument list (unix only; a daemon is a
/// direct child of its worker, AGT-018).
#[cfg(unix)]
fn session_daemon_pids(agent: &StdioAgent, session_id: &str) -> Vec<u32> {
    let out = Command::new("ps")
        .args(["-A", "-o", "pid=,ppid=,command="])
        .output()
        .expect("run ps");
    let parent = agent.child.id();
    let needle = format!("--daemon {session_id}");
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            let pid: u32 = fields.next()?.parse().ok()?;
            let ppid: u32 = fields.next()?.parse().ok()?;
            let command = fields.collect::<Vec<_>>().join(" ");
            (ppid == parent && command.contains(&needle)).then_some(pid)
        })
        .collect()
}

/// Wait for the relayed OTP round; returns `(round id, agent session id)`.
fn expect_otp_prompt_of_session(agent: &mut StdioAgent, port: u16) -> (String, String) {
    let request_id = agent.expect_otp_prompt(port);
    // The daemon's round names the session it connects (`expect_otp_prompt`
    // consumed the notification; the session id is in the agent's list).
    let list = agent.rpc(pm::CONNECTION_LIST, json!({}));
    assert_eq!(
        list["result"]["sessions"].as_array().map(Vec::len),
        Some(0),
        "a connect in flight is not a session yet: {list}"
    );
    let session_id = agent
        .last_prompt_session
        .clone()
        .expect("a daemon round names its session");
    (request_id, session_id)
}

/// Check that nothing of a cancelled connect is left: the round was
/// withdrawn, no session is listed and (unix) its daemon is gone.
fn expect_torn_down(agent: &mut StdioAgent, request_id: &str, session_id: &str) {
    let closed = agent.wait_for("ssh.keyboard_interactive.closed", |m| {
        m["method"] == pm::SSH_KEYBOARD_INTERACTIVE_CLOSED
    });
    assert_eq!(closed["params"]["requestId"], request_id, "{closed}");
    #[cfg(unix)]
    wait_until(
        "session daemons left for the cancelled connect",
        Vec::<u32>::new(),
        || session_daemon_pids(agent, session_id),
        || format!("agent stderr:\n{}", agent.stderr_log()),
    );
    #[cfg(not(unix))]
    let _ = session_id;
}

/// #7397: `request.cancel` ends a connect that waits for its one-time code.
/// The create answers `REQUEST_CANCELLED`, the dialog is withdrawn, the
/// session daemon is gone and no session is left; the code is never sent.
#[test]
fn request_cancel_tears_down_a_create_waiting_for_its_otp() {
    let fixture = Fixture::start();
    let mut agent = StdioAgent::spawn(&fixture);
    let init = agent.initialize(true);
    assert_eq!(
        init["result"]["capabilities"]["requestCancel"], true,
        "{init}"
    );

    let create = agent.start_create(fixture.ssh_config("password"));
    let (request_id, session_id) = expect_otp_prompt_of_session(&mut agent, fixture.port());
    #[cfg(unix)]
    assert_eq!(
        session_daemon_pids(&agent, &session_id).len(),
        1,
        "the daemon is up and waits for the code"
    );

    let cancel = agent.rpc(pm::REQUEST_CANCEL, json!({"id": create}));
    assert_eq!(cancel["result"]["cancelled"], true, "{cancel}");
    let resp = agent.response(create);
    assert_eq!(
        resp["error"]["code"],
        json!(errors::REQUEST_CANCELLED),
        "{resp}"
    );
    expect_torn_down(&mut agent, &request_id, &session_id);

    let list = agent.rpc(pm::CONNECTION_LIST, json!({}));
    assert_eq!(list["result"]["sessions"], json!([]), "{list}");
    assert_eq!(fixture.responses(), vec![vec![PASSWORD.to_string()]]);
    assert_eq!(fixture.authenticated(), 0);

    // A late cancel is not an error, and the agent keeps serving.
    let late = agent.rpc(pm::REQUEST_CANCEL, json!({"id": create}));
    assert_eq!(late["result"]["cancelled"], false, "{late}");
    let session = create_session(&mut agent, &fixture);
    let close = agent.rpc(pm::CONNECTION_CLOSE, json!({"session_id": session}));
    assert!(close.get("error").is_none(), "close failed: {close}");
}

/// #7397: `agent.shutdown` no longer waits for a connect that waits for its
/// one-time code: the create is cancelled and torn down, then the agent
/// answers the shutdown.
#[test]
fn shutdown_cancels_a_create_waiting_for_its_otp() {
    let fixture = Fixture::start();
    let mut agent = StdioAgent::spawn(&fixture);
    agent.initialize(true);

    let create = agent.start_create(fixture.ssh_config("password"));
    let (request_id, session_id) = expect_otp_prompt_of_session(&mut agent, fixture.port());

    let shutdown = agent.send(pm::AGENT_SHUTDOWN, json!({}));
    let resp = agent.response(create);
    assert_eq!(
        resp["error"]["code"],
        json!(errors::REQUEST_CANCELLED),
        "{resp}"
    );
    let done = agent.response(shutdown);
    assert!(done["result"].is_object(), "shutdown failed: {done}");
    expect_torn_down(&mut agent, &request_id, &session_id);
    assert_eq!(fixture.authenticated(), 0);
}

/// #7409: two connects to the agent wait side by side and only the **second**
/// one is asked for a one-time code. Its round names that create's request id
/// — not the first create's, which is still in flight — so the desktop shows
/// the dialog on the second tab.
#[test]
fn a_round_names_the_create_that_asked_while_another_create_waits() {
    let fixture = Fixture::start();
    let mut agent = StdioAgent::spawn(&fixture);
    agent.initialize(true);

    // The first connect's server accepts TCP and never speaks SSH, so the
    // create stays in flight without ever prompting.
    let silent = std::net::TcpListener::bind("127.0.0.1:0").expect("bind silent server");
    let silent_port = silent.local_addr().expect("silent address").port();
    let first = agent.start_create(json!({
        "host": "127.0.0.1",
        "port": silent_port,
        "username": "alice",
        "authMethod": "password",
        "password": PASSWORD,
        "connectTimeoutSecs": 120,
        "enableMonitoring": false,
        "enableFileBrowser": false,
    }));
    let second = agent.start_create(fixture.ssh_config("password"));
    let request_id = agent.expect_otp_prompt(fixture.port());
    assert_eq!(
        agent.last_prompt_create,
        Some(json!(second)),
        "the round must name the create that asked (first was {first})"
    );
    assert!(!answered(&agent, first), "the first create still waits");

    agent.respond(&request_id, Some(GOOD_CODE));
    let resp = agent.response(second);
    let session_id = resp["result"]["session_id"]
        .as_str()
        .unwrap_or_else(|| panic!("create failed: {resp}"))
        .to_string();
    if let Some(guard) = DaemonGuard::discover(&session_endpoint_in(agent.home.path(), &session_id))
    {
        agent.daemons.push(guard);
    }

    // The first connect never prompted; cancel it (#7397).
    let cancel = agent.rpc(pm::REQUEST_CANCEL, json!({"id": first}));
    assert_eq!(cancel["result"]["cancelled"], true, "{cancel}");
    let resp = agent.response(first);
    assert_eq!(
        resp["error"]["code"],
        json!(errors::REQUEST_CANCELLED),
        "{resp}"
    );
    let close = agent.rpc(pm::CONNECTION_CLOSE, json!({"session_id": session_id}));
    assert!(close.get("error").is_none(), "close failed: {close}");
    drop(silent);
}
