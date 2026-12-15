//! In-process SSH server standing in for a remote `termihub-agent` (#4304).
//!
//! Lets the connect / handshake / reap regression tests drive the real
//! [`AgentConnectionManager::connect_agent`] path — russh connect, password
//! auth, exec, `initialize` — on every PR, with no `sshd` binary and no agent
//! build. It serves a loopback TCP port with:
//!
//! * password auth for [`LOGIN_PASSWORD`];
//! * exec channels that accept any command (the agent launch line);
//! * an `initialize` handler whose behaviour the test picks: never answer
//!   ([`InitBehavior::Stall`]), answer at once ([`InitBehavior::Answer`]), or
//!   answer only once the test opens a gate ([`InitBehavior::AnswerWhenReleased`]).
//!
//! It also serves two test-only methods for the stdout framing tests (#4303):
//! `fake.echo` answers with its params — preceded by a `fake.note`
//! notification — one byte per SSH data message, so every chunk boundary lands
//! inside a line and inside each multi-byte character; `fake.flood` streams
//! `params.bytes` bytes with no newline. Every other JSON-RPC line is ignored.
//!
//! For the output flow control tests (#4416) it records every request it
//! receives ([`FakeAgentSshd::requests`]), can advertise the `outputFlow`
//! capability ([`InitBehavior::AnswerWithOutputFlow`]), and serves
//! `fake.output_flood`: `params.chunks` `connection.output` notifications of
//! `params.size` bytes for `params.session_id`, followed by the answer.
//!
//! It echoes `connection.write` input back as `connection.output`, in
//! messages of a few hundred bytes, like an echoing shell (#7294).
//!
//! Input starting with [`REFUSE_INPUT`] is answered with an error instead,
//! and [`ACCEPT_INPUT`] with a result (#7345).
//!
//! Like a real `sshd`, it never stops reading the desktop while its own output
//! waits to be sent (see [`full_duplex`]); its socket buffers are pinned
//! small so every platform runs the tight buffering Windows' loopback has.
//!
//! For the reconnect give-up test (#4404) it answers `connection.create`,
//! `connection.attach` and `connection.types`, so `SessionManager` can open an
//! agent-hosted session over it.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use russh::server::{Auth, Msg, Session};
use russh::{Channel, ChannelId};
use termihub_core::ipc::ndjson::LineSplitter;
use tokio::io::AsyncWriteExt;
use tokio::sync::{watch, Notify};

use crate::terminal::backend::RemoteAgentConfig;

/// Input the fake agent refuses: it answers the `connection.write` with an
/// error whose message is the rest of the input (#7345).
pub(super) const REFUSE_INPUT: &str = "fake:refuse:";

/// Input the fake agent accepts with an answer, like the real agent (#7345).
pub(super) const ACCEPT_INPUT: &str = "fake:accept";

/// The account password the server accepts.
pub(super) const LOGIN_PASSWORD: &str = "Fake-Agent-Login-Pw-4304";

/// How the fake agent treats the desktop's `initialize` request.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum InitBehavior {
    /// Read the request and never answer it — a wedged agent.
    Stall,
    /// Answer straight away with a minimal valid `InitializeResult`.
    Answer,
    /// Answer once [`FakeAgentSshd::release`] is called.
    AnswerWhenReleased,
    /// Answer straight away, reporting [`SPLIT_AGENT_VERSION`] as the agent
    /// version, one byte per SSH data message (#4303).
    AnswerInOneByteChunks,
    /// Answer straight away as a protocol 0.27.0 agent advertising the
    /// `outputFlow` capability (#4416).
    AnswerWithOutputFlow,
    /// Answer the first `initialize` as [`RICH_AGENT_VERSION`] (`outputFlow`,
    /// `fileRanges`, `hostFileAttributeOps`), every later one as a minimal
    /// [`MINIMAL_AGENT_VERSION`] agent — a downgrade across a reconnect (#4440).
    /// Unix-only, like the transport-sever tests that drive it.
    #[cfg(unix)]
    DowngradeOnReconnect,
    /// The reverse of [`InitBehavior::DowngradeOnReconnect`]: minimal first,
    /// rich on every reconnect — an update across a reconnect (#4440).
    #[cfg(unix)]
    UpgradeOnReconnect,
    /// Answer the first `initialize` at once and never answer a later one — an
    /// agent that wedges across a reconnect, so every reconnect attempt's
    /// handshake times out (#4404). Unix-only, like the transport sever.
    #[cfg(unix)]
    StallOnReconnect,
    /// Answer straight away as a protocol 0.59.0 agent advertising
    /// `requestCancel` (#7397).
    AnswerWithRequestCancel,
    /// No agent installed: the exec "succeeds", the remote shell prints
    /// `not found` on stderr, exits 127 and closes the channel (#5608).
    NotInstalled,
}

/// The agent version the rich `initialize` answer reports (#4440).
#[cfg(unix)]
pub(super) const RICH_AGENT_VERSION: &str = "0.29.0-fake";

/// The agent version the minimal `initialize` answer reports (#4440).
#[cfg(unix)]
pub(super) const MINIMAL_AGENT_VERSION: &str = "0.26.0-fake";

/// One JSON-RPC request the fake agent received: `(method, params)`.
pub(super) type ReceivedRequest = (String, serde_json::Value);

/// The non-ASCII agent version [`InitBehavior::AnswerInOneByteChunks`] reports.
pub(super) const SPLIT_AGENT_VERSION: &str = "0.0.0-Übersicht-€-😀";

/// Bytes of typed input per `connection.output` echo message (#7294).
const ECHO_PIECE: usize = 256;

/// The fake's loopback socket buffers, each way: as tight as Windows' loopback,
/// so a transport stall the desktop could cause shows up on every platform.
const SOCKET_BUFFER: usize = 8 * 1024;

/// What [`full_duplex`] holds for the fake's SSH session, each way: more than
/// the 2 MiB SSH window plus packet framing, so the pump never stops reading
/// a peer that keeps to its window.
const RELAY_BUFFER: usize = 4 * 1024 * 1024;

/// Bytes per data message `fake.flood` writes.
const FLOOD_CHUNK: usize = 32 * 1024;

/// The real agent's cap on one incoming request line (1 MiB).
const AGENT_MAX_LINE: usize = 1_048_576;

/// A running fake agent endpoint; stops accepting when dropped.
pub(super) struct FakeAgentSshd {
    pub(super) port: u16,
    /// `initialize` requests received so far (one per connect attempt that
    /// reached the handshake).
    inits: Arc<AtomicUsize>,
    init_seen: Arc<Notify>,
    release: watch::Sender<bool>,
    accept_task: tokio::task::JoinHandle<()>,
    /// Every request received, in arrival order (#4416).
    requests: Arc<std::sync::Mutex<Vec<ReceivedRequest>>>,
}

impl Drop for FakeAgentSshd {
    fn drop(&mut self) {
        self.accept_task.abort();
    }
}

/// Serve `stream` the way a real `sshd` does: reading the desktop the whole
/// time its own output waits to be sent (#7294 on Windows).
///
/// russh's session loop does not read while it writes a batch out. With russh
/// on both ends of one connection, a paste one way and its echo the other
/// fill both directions' socket buffers, each end waits in its write for the
/// other to read, and the transport deadlocks before the desktop's own I/O is
/// ever tested. Windows' small loopback buffers hit that after a few hundred
/// KiB; a real agent sits behind OpenSSH, whose poll loop keeps reading. Two
/// pumps between the socket and russh restore that: each reads its side for
/// as long as the other side's buffer has room, and [`RELAY_BUFFER`] is more
/// than an end that keeps to its SSH window can have in flight. Whatever the
/// desktop does to its own channel still reaches russh's flow control
/// unchanged.
fn full_duplex(stream: tokio::net::TcpStream) -> tokio::io::DuplexStream {
    let sock = socket2::SockRef::from(&stream);
    let _ = sock.set_send_buffer_size(SOCKET_BUFFER);
    let _ = sock.set_recv_buffer_size(SOCKET_BUFFER);
    let (session_end, pump_end) = tokio::io::duplex(RELAY_BUFFER);
    let (mut from_desktop, mut to_desktop) = stream.into_split();
    let (mut from_session, mut to_session) = tokio::io::split(pump_end);
    tokio::spawn(async move {
        let _ = tokio::io::copy(&mut from_desktop, &mut to_session).await;
        let _ = to_session.shutdown().await;
    });
    tokio::spawn(async move {
        let _ = tokio::io::copy(&mut from_session, &mut to_desktop).await;
        let _ = to_desktop.shutdown().await;
    });
    session_end
}

impl FakeAgentSshd {
    /// Start the server on an ephemeral loopback port. Must be called inside a
    /// Tokio runtime, which then drives it.
    pub(super) async fn serve(behavior: InitBehavior) -> Self {
        Self::serve_on(0, behavior).await
    }

    /// Start the server on loopback `port` (`0`: an ephemeral one), e.g. to
    /// bring an endpoint back on the port a reconnect loop keeps dialing
    /// (#5339).
    pub(super) async fn serve_on(port: u16, behavior: InitBehavior) -> Self {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", port))
            .await
            .expect("bind the fake agent SSH server");
        let port = listener.local_addr().expect("fake agent address").port();
        let config = Arc::new(russh::server::Config {
            keys: vec![russh::keys::PrivateKey::from(
                russh::keys::ssh_key::private::Ed25519Keypair::from_seed(&[43u8; 32]),
            )],
            auth_rejection_time: Duration::ZERO,
            auth_rejection_time_initial: Some(Duration::ZERO),
            ..Default::default()
        });
        let inits = Arc::new(AtomicUsize::new(0));
        let init_seen = Arc::new(Notify::new());
        let (release, release_rx) = watch::channel(false);
        let requests: Arc<std::sync::Mutex<Vec<ReceivedRequest>>> = Arc::default();
        let task_requests = requests.clone();
        let task_inits = inits.clone();
        let task_seen = init_seen.clone();
        let accept_task = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let handler = FakeAgentHandler {
                    behavior,
                    inits: task_inits.clone(),
                    init_seen: task_seen.clone(),
                    release: release_rx.clone(),
                    lines: LineSplitter::new(),
                    requests: task_requests.clone(),
                    sessions_created: AtomicUsize::new(0),
                    deferred: Vec::new(),
                    held_creates: Vec::new(),
                };
                let config = config.clone();
                let stream = full_duplex(stream);
                tokio::spawn(async move {
                    if let Ok(running) = russh::server::run_stream(config, stream, handler).await {
                        let _ = running.await;
                    }
                });
            }
        });
        Self {
            port,
            inits,
            init_seen,
            release,
            accept_task,
            requests,
        }
    }

    /// Every request received so far, in arrival order (#4416).
    pub(super) fn requests(&self) -> Vec<ReceivedRequest> {
        self.requests.lock().unwrap().clone()
    }

    /// The params of every request for `method` received so far.
    pub(super) fn requests_for(&self, method: &str) -> Vec<serde_json::Value> {
        self.requests()
            .into_iter()
            .filter(|(m, _)| m == method)
            .map(|(_, params)| params)
            .collect()
    }

    /// The agent connect config pointing at this server.
    pub(super) fn agent_config(&self) -> RemoteAgentConfig {
        RemoteAgentConfig {
            host: "127.0.0.1".to_string(),
            port: self.port,
            username: "fake-agent-user".to_string(),
            auth_method: "password".to_string(),
            password: Some(LOGIN_PASSWORD.to_string()),
            key_path: None,
            save_password: None,
            agent_path: Some("/opt/fake/termihub-agent".to_string()),
            external_connection_files: vec![],
            ..Default::default()
        }
    }

    /// How many `initialize` requests have arrived.
    pub(super) fn inits(&self) -> usize {
        self.inits.load(Ordering::SeqCst)
    }

    /// Wait until at least `n` `initialize` requests have arrived, i.e. the
    /// desktop is past SSH auth and parked in the handshake read.
    pub(super) async fn wait_for_inits(&self, n: usize, within: Duration) {
        let deadline = tokio::time::Instant::now() + within;
        while self.inits() < n {
            let notified = self.init_seen.notified();
            if self.inits() >= n {
                break;
            }
            if tokio::time::timeout_at(deadline, notified).await.is_err() {
                panic!(
                    "fake agent saw {} initialize request(s), expected {n} within {within:?}",
                    self.inits()
                );
            }
        }
    }

    /// Let every held (and future) [`InitBehavior::AnswerWhenReleased`] answer go out.
    pub(super) fn release(&self) {
        let _ = self.release.send(true);
    }
}

/// A minimal valid `initialize` answer for request `id`.
fn initialize_answer(id: u64) -> String {
    initialize_answer_with_version(id, "0.0.0-fake")
}

/// An `initialize` answer from a protocol 0.27.0 agent advertising
/// `outputFlow` (#4416).
fn initialize_answer_with_output_flow(id: u64) -> String {
    ndjson_line(&serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": {
            "protocolVersion": "0.27.0",
            "agentVersion": "0.0.0-fake",
            "clientId": "fake-client",
            "capabilities": { "connectionTypes": [], "maxSessions": 20, "outputFlow": true },
        },
    }))
}

/// An `initialize` answer from a protocol 0.29.0 agent advertising
/// `outputFlow`, `fileRanges` and `hostFileAttributeOps` (#4440).
#[cfg(unix)]
fn initialize_answer_rich(id: u64) -> String {
    ndjson_line(&serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": {
            "protocolVersion": "0.29.0",
            "agentVersion": RICH_AGENT_VERSION,
            "clientId": "fake-client",
            "capabilities": {
                "connectionTypes": [],
                "maxSessions": 20,
                "outputFlow": true,
                "fileRanges": true,
                "hostFileAttributeOps": { "permissions": true, "owner": false, "symlink": true },
            },
        },
    }))
}

/// An `initialize` answer from a protocol 0.59.0 agent advertising
/// `requestCancel` (#7397).
fn initialize_answer_with_request_cancel(id: u64) -> String {
    ndjson_line(&serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": {
            "protocolVersion": "0.59.0",
            "agentVersion": "0.0.0-fake",
            "clientId": "fake-client",
            "capabilities": { "connectionTypes": [], "maxSessions": 20, "requestCancel": true },
        },
    }))
}

/// [`initialize_answer`] reporting `agent_version`.
fn initialize_answer_with_version(id: u64, agent_version: &str) -> String {
    let mut line = serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": {
            "protocol_version": "0.13.0",
            "agent_version": agent_version,
            "client_id": "fake-client",
            "capabilities": { "connectionTypes": [], "maxSessions": 20 },
        },
    })
    .to_string();
    line.push('\n');
    line
}

struct FakeAgentHandler {
    behavior: InitBehavior,
    inits: Arc<AtomicUsize>,
    init_seen: Arc<Notify>,
    release: watch::Receiver<bool>,
    lines: LineSplitter,
    requests: Arc<std::sync::Mutex<Vec<ReceivedRequest>>>,
    /// `connection.create` requests answered on this connection.
    sessions_created: AtomicUsize,
    /// `fake.defer` requests not answered yet: id and params (#7343).
    deferred: Vec<(u64, serde_json::Value)>,
    /// Ids of `connection.create` requests held open — their config carries
    /// `"fakeHold": true`, like a connect waiting for a one-time code — until
    /// a `request.cancel` names them (#7397).
    held_creates: Vec<u64>,
}

/// Queue `bytes` on `channel` one byte per SSH data message.
fn send_one_byte_at_a_time(session: &mut Session, channel: ChannelId, bytes: &[u8]) {
    for byte in bytes {
        let _ = session.data(channel, vec![*byte]);
    }
}

/// One NDJSON line for `value`.
fn ndjson_line(value: &serde_json::Value) -> String {
    let mut line = value.to_string();
    line.push('\n');
    line
}

impl FakeAgentHandler {
    /// Note one `initialize` request and answer it as configured.
    fn on_initialize(&self, channel: ChannelId, id: u64, session: &mut Session) {
        self.inits.fetch_add(1, Ordering::SeqCst);
        self.init_seen.notify_waiters();
        match self.behavior {
            #[cfg(unix)]
            InitBehavior::DowngradeOnReconnect | InitBehavior::UpgradeOnReconnect => {
                // The counter is shared by every connection, so the first
                // connect's `initialize` is the one that brought it to 1.
                let first = self.inits.load(Ordering::SeqCst) == 1;
                let rich = first == (self.behavior == InitBehavior::DowngradeOnReconnect);
                let answer = if rich {
                    initialize_answer_rich(id)
                } else {
                    initialize_answer_with_version(id, MINIMAL_AGENT_VERSION)
                };
                let _ = session.data(channel, answer.into_bytes());
            }
            #[cfg(unix)]
            InitBehavior::StallOnReconnect => {
                if self.inits.load(Ordering::SeqCst) == 1 {
                    let _ = session.data(channel, initialize_answer(id).into_bytes());
                }
            }
            InitBehavior::Stall | InitBehavior::NotInstalled => {}
            InitBehavior::Answer => {
                let _ = session.data(channel, initialize_answer(id).into_bytes());
            }
            InitBehavior::AnswerWithOutputFlow => {
                let _ = session.data(channel, initialize_answer_with_output_flow(id).into_bytes());
            }
            InitBehavior::AnswerWithRequestCancel => {
                let _ = session.data(
                    channel,
                    initialize_answer_with_request_cancel(id).into_bytes(),
                );
            }
            InitBehavior::AnswerInOneByteChunks => {
                let answer = initialize_answer_with_version(id, SPLIT_AGENT_VERSION);
                send_one_byte_at_a_time(session, channel, answer.as_bytes());
            }
            InitBehavior::AnswerWhenReleased => {
                let handle = session.handle();
                let mut release = self.release.clone();
                tokio::spawn(async move {
                    if release.wait_for(|open| *open).await.is_ok() {
                        let _ = handle
                            .data(channel, initialize_answer(id).into_bytes())
                            .await;
                    }
                });
            }
        }
    }
}

impl russh::server::Handler for FakeAgentHandler {
    type Error = russh::Error;

    async fn auth_password(&mut self, _user: &str, password: &str) -> Result<Auth, Self::Error> {
        Ok(if password == LOGIN_PASSWORD {
            Auth::Accept
        } else {
            Auth::reject()
        })
    }

    async fn channel_open_session(
        &mut self,
        _channel: Channel<Msg>,
        reply: russh::server::ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        // Everything is answered through the handler callbacks; an unread
        // channel object would only fill up, so it is dropped right away.
        reply.accept().await;
        Ok(())
    }

    async fn exec_request(
        &mut self,
        channel: ChannelId,
        _data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        session.channel_success(channel)?;
        if self.behavior == InitBehavior::NotInstalled {
            let not_found = b"sh: 1: /opt/fake/termihub-agent: not found\n".to_vec();
            session.extended_data(channel, 1, not_found)?;
            session.eof(channel)?;
            session.exit_status_request(channel, 127)?;
            session.close(channel)?;
        }
        Ok(())
    }

    /// The desktop's JSON-RPC lines on the agent's stdin.
    async fn data(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        let lines: Vec<String> = self.lines.push(data).filter_map(Result::ok).collect();
        let mut messages: Vec<serde_json::Value> = Vec::new();
        for line in lines {
            // The real agent refuses a line over its 1 MiB cap with an error
            // it cannot address: `id` is null (#7663).
            if line.len() > AGENT_MAX_LINE {
                let refused = serde_json::json!({
                    "jsonrpc": "2.0", "id": null,
                    "error": { "code": -32700, "message": "Message exceeds 1 MiB size limit" },
                });
                let _ = session.data(channel, ndjson_line(&refused).into_bytes());
                continue;
            }
            if let Ok(msg) = serde_json::from_str(line.trim()) {
                messages.push(msg);
            }
        }
        for msg in messages {
            let Some(id) = msg.get("id").and_then(|i| i.as_u64()) else {
                continue;
            };
            let params = msg.get("params").cloned().unwrap_or_default();
            if let Some(method) = msg.get("method").and_then(|m| m.as_str()) {
                self.requests
                    .lock()
                    .unwrap()
                    .push((method.to_string(), params.clone()));
            }
            match msg.get("method").and_then(|m| m.as_str()) {
                Some("initialize") => self.on_initialize(channel, id, session),
                Some("fake.echo") => {
                    let note = serde_json::json!({
                        "jsonrpc": "2.0", "method": "fake.note", "params": params,
                    });
                    let reply = serde_json::json!({ "jsonrpc": "2.0", "id": id, "result": params });
                    let wire = ndjson_line(&note) + &ndjson_line(&reply);
                    send_one_byte_at_a_time(session, channel, wire.as_bytes());
                }
                // Enough of a session host for `SessionManager` to open one
                // agent-hosted session through the real proxy (#4404).
                Some("connection.create") if params["config"]["fakeHold"] == true => {
                    self.held_creates.push(id);
                }
                // Cancels a held create (#7397): answers the cancel, then the
                // create with `REQUEST_CANCELLED`, as a 0.59.0 agent does.
                Some("request.cancel") => {
                    let target = params["id"].as_u64();
                    let held = self.held_creates.iter().position(|h| Some(*h) == target);
                    let reply = serde_json::json!({
                        "jsonrpc": "2.0", "id": id, "result": { "cancelled": held.is_some() },
                    });
                    let _ = session.data(channel, ndjson_line(&reply).into_bytes());
                    if let Some(pos) = held {
                        let create = self.held_creates.remove(pos);
                        let reply = serde_json::json!({
                            "jsonrpc": "2.0",
                            "id": create,
                            "error": {
                                "code": termihub_core::protocol::errors::REQUEST_CANCELLED,
                                "message": "Connect cancelled",
                            },
                        });
                        let _ = session.data(channel, ndjson_line(&reply).into_bytes());
                    }
                }
                Some("connection.create") => {
                    let n = self.sessions_created.fetch_add(1, Ordering::SeqCst) + 1;
                    let reply = serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "session_id": format!("fake-session-{n}"),
                            "title": "fake",
                            "type": params["type"].as_str().unwrap_or("shell"),
                            "status": "running",
                            "created_at": "2026-01-01T00:00:00Z",
                        },
                    });
                    let _ = session.data(channel, ndjson_line(&reply).into_bytes());
                }
                Some("connection.attach") => {
                    let reply = serde_json::json!({ "jsonrpc": "2.0", "id": id, "result": {} });
                    let _ = session.data(channel, ndjson_line(&reply).into_bytes());
                }
                Some("connection.types") => {
                    let reply = serde_json::json!({
                        "jsonrpc": "2.0", "id": id, "result": { "types": [] },
                    });
                    let _ = session.data(channel, ndjson_line(&reply).into_bytes());
                }
                // An echoing shell (#7294): typed input comes back as
                // `connection.output`, in many small messages, the way a PTY
                // echoes a paste.
                Some("connection.write") => {
                    let b64 = base64::engine::general_purpose::STANDARD;
                    let sid = params["session_id"].as_str().unwrap_or_default();
                    let typed = params["data"]
                        .as_str()
                        .and_then(|d| b64.decode(d).ok())
                        .unwrap_or_default();
                    // A session that refuses input (#7345): `fake:refuse:<why>`
                    // is answered with an error, `fake:accept` with a result.
                    if let Some(why) = typed.strip_prefix(REFUSE_INPUT.as_bytes()) {
                        let reply = serde_json::json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "error": {
                                "code": termihub_core::protocol::errors::SESSION_NOT_FOUND,
                                "message": String::from_utf8_lossy(why),
                                "data": { "session_id": sid },
                            },
                        });
                        let _ = session.data(channel, ndjson_line(&reply).into_bytes());
                        continue;
                    }
                    if typed == ACCEPT_INPUT.as_bytes() {
                        let reply = serde_json::json!({ "jsonrpc": "2.0", "id": id, "result": {} });
                        let _ = session.data(channel, ndjson_line(&reply).into_bytes());
                        continue;
                    }
                    for piece in typed.chunks(ECHO_PIECE) {
                        let note = serde_json::json!({
                            "jsonrpc": "2.0",
                            "method": "connection.output",
                            "params": { "session_id": sid, "data": b64.encode(piece) },
                        });
                        let _ = session.data(channel, ndjson_line(&note).into_bytes());
                    }
                }
                // An agent that runs requests side by side answers them in
                // completion order (0.56.0, #7343): `fake.defer` is answered
                // only by a later `fake.answer_deferred`, which answers
                // itself first and then the deferred ones, newest first.
                // Each result is the params of the request it answers.
                Some("fake.defer") => self.deferred.push((id, params)),
                Some("fake.answer_deferred") => {
                    let mut answers = vec![(id, params)];
                    answers.extend(self.deferred.drain(..).rev());
                    for (id, result) in answers {
                        let reply =
                            serde_json::json!({ "jsonrpc": "2.0", "id": id, "result": result });
                        let _ = session.data(channel, ndjson_line(&reply).into_bytes());
                    }
                }
                Some("fake.output_flood") => {
                    let handle = session.handle();
                    tokio::spawn(async move {
                        let sid = params["session_id"]
                            .as_str()
                            .unwrap_or_default()
                            .to_string();
                        let chunks = params["chunks"].as_u64().unwrap_or(0);
                        let size = params["size"].as_u64().unwrap_or(1) as usize;
                        let b64 = base64::engine::general_purpose::STANDARD;
                        let reply = serde_json::json!({ "jsonrpc": "2.0", "id": id, "result": {} });
                        // `"reply": "first"` answers before the output, the
                        // order of an agent that holds every notification
                        // while a request is in flight (before 0.55.0, #7301).
                        // By default the output comes first, as a newer agent
                        // writes another session's output during a request.
                        let reply_first = params["reply"] == "first";
                        if reply_first
                            && handle
                                .data(channel, ndjson_line(&reply).into_bytes())
                                .await
                                .is_err()
                        {
                            return;
                        }
                        for i in 0..chunks {
                            // Each chunk is filled with its own index byte, so
                            // a lost or reordered chunk is visible.
                            let data = vec![(i % 251) as u8; size];
                            let note = serde_json::json!({
                                "jsonrpc": "2.0",
                                "method": "connection.output",
                                "params": { "session_id": sid, "data": b64.encode(&data) },
                            });
                            if handle
                                .data(channel, ndjson_line(&note).into_bytes())
                                .await
                                .is_err()
                            {
                                return;
                            }
                        }
                        if !reply_first {
                            let _ = handle.data(channel, ndjson_line(&reply).into_bytes()).await;
                        }
                    });
                }
                // A reply whose `result.data` holds `bytes` characters on one
                // line: a whole-file read reply near the desktop's cap (#7663).
                Some("fake.big_reply") => {
                    let bytes = params["bytes"].as_u64().unwrap_or(0) as usize;
                    let reply = serde_json::json!({
                        "jsonrpc": "2.0", "id": id, "result": { "data": "x".repeat(bytes) },
                    });
                    let handle = session.handle();
                    tokio::spawn(async move {
                        let _ = handle.data(channel, ndjson_line(&reply).into_bytes()).await;
                    });
                }
                Some("fake.flood") => {
                    let total = params.get("bytes").and_then(|b| b.as_u64()).unwrap_or(0);
                    let handle = session.handle();
                    tokio::spawn(async move {
                        let mut sent: u64 = 0;
                        while sent < total {
                            let n = FLOOD_CHUNK.min((total - sent) as usize);
                            if handle.data(channel, vec![b'x'; n]).await.is_err() {
                                break;
                            }
                            sent += n as u64;
                        }
                    });
                }
                _ => {}
            }
        }
        Ok(())
    }
}
