//! In-process russh SSH server offering `keyboard-interactive`, for tests of
//! the keyboard-interactive client flow (#3371).
//!
//! The server runs over a `tokio::io::duplex` pipe — no sockets, no Docker. A
//! [`Script`] describes the info-request rounds to send and the answers each
//! round expects; the client side uses [`AcceptAnyKey`] (host-key checking is
//! out of scope here) or any other handler.
//!
//! [`serve_tcp`] runs the same server on a loopback TCP port instead, for tests
//! whose SSH client lives in **another process** — the agent's session daemon
//! in the relayed-OTP end-to-end suite (#3436). Once authenticated, a session
//! channel gets a PTY and a shell that prints [`SHELL_BANNER`] and then echoes
//! its input, so a real SSH backend can finish its connect and round-trip data.
//! A few typed lines end the shell the ways a real host does (#5801):
//! `exit N` exits with status `N` (EOF, then `exit-status`, then close, in
//! OpenSSH's order), [`SHELL_HANGUP`] is a shell killed by `SIGHUP`, and
//! [`SHELL_DROP_LINK`] drops the whole connection without a word.
//!
//! Compiled for this crate's tests and, behind the `ssh-test-support` feature,
//! for other crates' tests. Never part of a shipping build.

// Test-support code: a poisoned lock or an unencodable fixed key is a bug in
// the test, and panicking is the right way to report it.
#![allow(clippy::expect_used)]

use std::borrow::Cow;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use russh::server::{Auth, Msg, Response, Session};
use russh::{Channel, ChannelId, MethodKind, MethodSet};
use zeroize::Zeroizing;

use super::keyboard_interactive::{
    KbdInteractiveAnswer, KbdInteractiveRequest, KeyboardInteractivePrompter,
};

/// What a shell opened on the test server prints first, so a client can tell
/// its session reached the shell.
pub const SHELL_BANNER: &str = "ki-test-server shell ready\r\n";

/// Typed into the shell: the shell dies of `SIGHUP` (an `exit-signal`).
pub const SHELL_HANGUP: &str = "hangup";

/// Typed into the shell: the server drops the connection without closing the
/// channel or reporting an exit, the shape of a lost link or a crashed host.
pub const SHELL_DROP_LINK: &str = "drop-link";

/// One info-request round: what the server asks and what it accepts.
#[derive(Clone)]
pub struct Round {
    /// Server-supplied challenge name.
    pub name: &'static str,
    /// Server-supplied instruction text.
    pub instructions: &'static str,
    /// `(prompt text, echo)`.
    pub prompts: Vec<(&'static str, bool)>,
    /// Answers the server accepts for this round, in prompt order.
    pub expected: Vec<&'static str>,
}

impl Round {
    /// A round with no name or instructions.
    pub fn new(prompts: Vec<(&'static str, bool)>, expected: Vec<&'static str>) -> Self {
        Self {
            name: "",
            instructions: "",
            prompts,
            expected,
        }
    }
}

/// How the server treats the `password` method.
#[derive(Clone, Copy)]
pub enum PasswordPolicy {
    /// `PasswordAuthentication no`: always refused, keyboard-interactive offered.
    Disabled,
    /// The password is accepted as the **first** factor only: a correct one
    /// yields partial success with keyboard-interactive remaining (sshd
    /// `AuthenticationMethods password,keyboard-interactive`).
    ///
    /// Before russh 0.64 the server cleared `partial_success` here, so the
    /// client took the password-fallback path; it now sees the partial success
    /// as from a real sshd (#5498). Live against OpenSSH this is covered by
    /// `core/tests/ssh_mfa.rs` (#3384).
    FirstFactor(&'static str),
    /// `PasswordAuthentication yes` on its own: the given password fully
    /// authenticates (plain password login, e.g. the app-log secrecy test, #4011).
    Sole(&'static str),
}

/// The server's behaviour.
#[derive(Clone)]
pub struct Script {
    /// The info-request rounds of one keyboard-interactive exchange.
    pub rounds: Vec<Round>,
    /// How the `password` method is treated.
    pub password: PasswordPolicy,
}

/// What the server observed, for assertions.
///
/// Ordering: `responses` and `authenticated` are recorded **before** the
/// server answers the auth message that caused them, so once the client has
/// seen that answer (success or failure) a read is exact. `shells` has no such
/// guarantee: a client that sends the shell request with `want_reply = false`
/// (as core's SSH backend does) sees nothing that orders it before a read, so
/// tests must poll it with a deadline rather than assert it directly (#3999).
#[derive(Default)]
pub struct Observed {
    /// Responses received per round (the test server is the only place that
    /// ever sees them in the clear).
    pub responses: Vec<Vec<String>>,
    /// Exchanges that ended in acceptance (keyboard-interactive, or a
    /// [`PasswordPolicy::Sole`] password login).
    pub authenticated: usize,
    /// Session channels whose shell was started (see the ordering note above).
    pub shells: usize,
    /// What reached the shells, in order (poll it, as for `shells`).
    pub shell_events: Vec<ShellEvent>,
}

/// Something a client sent to its shell.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShellEvent {
    /// Typed bytes, as they came in one channel message.
    Input(Vec<u8>),
    /// A window change to `(cols, rows)`.
    Resize(u32, u32),
}

struct KiServer {
    script: Arc<Script>,
    observed: Arc<Mutex<Observed>>,
    round: usize,
}

fn partial(round: &Round) -> Auth {
    Auth::Partial {
        name: Cow::Owned(round.name.to_string()),
        instructions: Cow::Owned(round.instructions.to_string()),
        prompts: Cow::Owned(
            round
                .prompts
                .iter()
                .map(|(p, echo)| (Cow::Owned((*p).to_string()), *echo))
                .collect(),
        ),
    }
}

fn only_keyboard_interactive() -> MethodSet {
    MethodSet::from(&[MethodKind::KeyboardInteractive][..])
}

impl russh::server::Handler for KiServer {
    type Error = russh::Error;

    async fn auth_password(&mut self, _user: &str, password: &str) -> Result<Auth, Self::Error> {
        Ok(match self.script.password {
            PasswordPolicy::Disabled => Auth::Reject {
                proceed_with_methods: Some(only_keyboard_interactive()),
                partial_success: false,
            },
            PasswordPolicy::FirstFactor(expected) if expected == password => Auth::Reject {
                proceed_with_methods: Some(only_keyboard_interactive()),
                partial_success: true,
            },
            PasswordPolicy::Sole(expected) if expected == password => {
                self.observed.lock().expect("observed").authenticated += 1;
                Auth::Accept
            }
            PasswordPolicy::FirstFactor(_) | PasswordPolicy::Sole(_) => Auth::Reject {
                proceed_with_methods: Some(MethodSet::from(
                    &[MethodKind::Password, MethodKind::KeyboardInteractive][..],
                )),
                partial_success: false,
            },
        })
    }

    async fn auth_keyboard_interactive<'a>(
        &'a mut self,
        _user: &str,
        _submethods: &str,
        response: Option<Response<'a>>,
    ) -> Result<Auth, Self::Error> {
        let Some(response) = response else {
            // Exchange start.
            self.round = 0;
            return Ok(match self.script.rounds.first() {
                Some(r) => partial(r),
                None => Auth::Accept,
            });
        };
        let answers: Vec<String> = response
            .map(|b| String::from_utf8_lossy(&b).into_owned())
            .collect();
        self.observed
            .lock()
            .expect("observed")
            .responses
            .push(answers.clone());
        let Some(round) = self.script.rounds.get(self.round) else {
            return Ok(Auth::reject());
        };
        if answers != round.expected {
            return Ok(Auth::Reject {
                proceed_with_methods: Some(only_keyboard_interactive()),
                partial_success: false,
            });
        }
        self.round += 1;
        Ok(match self.script.rounds.get(self.round) {
            Some(next) => partial(next),
            None => {
                self.observed.lock().expect("observed").authenticated += 1;
                Auth::Accept
            }
        })
    }

    async fn channel_open_session(
        &mut self,
        _channel: Channel<Msg>,
        reply: russh::server::ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        reply.accept().await;
        Ok(())
    }

    async fn pty_request(
        &mut self,
        channel: ChannelId,
        _term: &str,
        _col_width: u32,
        _row_height: u32,
        _pix_width: u32,
        _pix_height: u32,
        _modes: &[(russh::Pty, u32)],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        session.channel_success(channel)?;
        Ok(())
    }

    async fn shell_request(
        &mut self,
        channel: ChannelId,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.observed.lock().expect("observed").shells += 1;
        session.channel_success(channel)?;
        session.data(channel, SHELL_BANNER.as_bytes())?;
        Ok(())
    }

    async fn window_change_request(
        &mut self,
        _channel: ChannelId,
        col_width: u32,
        row_height: u32,
        _pix_width: u32,
        _pix_height: u32,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.observed
            .lock()
            .expect("observed")
            .shell_events
            .push(ShellEvent::Resize(col_width, row_height));
        Ok(())
    }

    /// The "shell" echoes its input, so a client can round-trip data, and
    /// ends the way a typed line asks (see the module docs).
    async fn data(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.observed
            .lock()
            .expect("observed")
            .shell_events
            .push(ShellEvent::Input(data.to_vec()));
        let line = String::from_utf8_lossy(data);
        let line = line.trim();
        if line == SHELL_DROP_LINK {
            // An error ends the server's session: the socket closes with no
            // channel close, no exit status and no disconnect message.
            return Err(russh::Error::Disconnect);
        }
        session.data(channel, data.to_vec())?;
        if line == SHELL_HANGUP {
            session.eof(channel)?;
            session.exit_signal_request(channel, russh::Sig::HUP, false, "", "")?;
            session.close(channel)?;
        } else if let Some(status) = line.strip_prefix("exit ").and_then(|n| n.parse().ok()) {
            session.eof(channel)?;
            session.exit_status_request(channel, status)?;
            session.close(channel)?;
        }
        Ok(())
    }
}

/// Client handler that trusts any host key (tests only).
pub struct AcceptAnyKey;

impl russh::client::Handler for AcceptAnyKey {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        _key: &russh::keys::PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        Ok(true)
    }
}

/// Start a scripted server and return the client end of its byte stream (not
/// yet handshaken) plus the server's observations — for tests that run the
/// handshake with their own client handler (e.g. host-key checks, #3527).
pub fn serve(script: Script) -> (tokio::io::DuplexStream, Arc<Mutex<Observed>>) {
    let server_config = server_config();
    let observed = Arc::new(Mutex::new(Observed::default()));
    let handler = KiServer {
        script: Arc::new(script),
        observed: observed.clone(),
        round: 0,
    };
    let (client_io, server_io) = tokio::io::duplex(64 * 1024);
    tokio::spawn(async move {
        if let Ok(running) = russh::server::run_stream(server_config, server_io, handler).await {
            let _ = running.await;
        }
    });
    (client_io, observed)
}

/// The server's fixed host key (deterministic, so a test can trust it).
pub(super) fn host_key() -> russh::keys::PrivateKey {
    russh::keys::PrivateKey::from(russh::keys::ssh_key::private::Ed25519Keypair::from_seed(
        &[7u8; 32],
    ))
}

pub(super) fn server_config() -> Arc<russh::server::Config> {
    config_identified_as(None)
}

/// [`server_config`], identifying as `server_id` when given (russh's own
/// identification line otherwise).
fn config_identified_as(server_id: Option<&'static str>) -> Arc<russh::server::Config> {
    let mut config = russh::server::Config {
        keys: vec![host_key()],
        auth_rejection_time: std::time::Duration::ZERO,
        auth_rejection_time_initial: Some(std::time::Duration::ZERO),
        ..Default::default()
    };
    if let Some(id) = server_id {
        config.server_id = russh::SshId::Standard(id.into());
    }
    Arc::new(config)
}

/// The server's host public key in OpenSSH form (`ssh-ed25519 AAAA…`), for a
/// test that pre-trusts it in a `known_hosts` file.
pub fn host_public_key_openssh() -> String {
    host_key()
        .public_key()
        .to_openssh()
        .expect("encode host public key")
}

/// A scripted server listening on a loopback TCP port (see [`serve_tcp`]).
/// Stops accepting when dropped.
pub struct TcpServer {
    /// The bound address (`127.0.0.1:<ephemeral port>`).
    pub addr: std::net::SocketAddr,
    /// What the server observed, across every connection.
    pub observed: Arc<Mutex<Observed>>,
    accept_task: tokio::task::JoinHandle<()>,
}

impl Drop for TcpServer {
    fn drop(&mut self) {
        self.accept_task.abort();
    }
}

/// Start a scripted server on `127.0.0.1:0`; every accepted connection runs a
/// fresh exchange of `script`. Must be called inside a Tokio runtime, which
/// then drives the server.
pub async fn serve_tcp(script: Script) -> std::io::Result<TcpServer> {
    serve_tcp_with(script, server_config()).await
}

/// [`serve_tcp`] with the server identifying itself as `server_id`
/// (`SSH-2.0-OpenSSH_for_Windows_9.5`, say), for a test of what the client
/// does differently for such a host (#6364).
pub async fn serve_tcp_identified_as(
    script: Script,
    server_id: &'static str,
) -> std::io::Result<TcpServer> {
    serve_tcp_with(script, config_identified_as(Some(server_id))).await
}

async fn serve_tcp_with(
    script: Script,
    server_config: Arc<russh::server::Config>,
) -> std::io::Result<TcpServer> {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?;
    let addr = listener.local_addr()?;
    let script = Arc::new(script);
    let observed = Arc::new(Mutex::new(Observed::default()));
    let task_observed = observed.clone();
    let accept_task = tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let handler = KiServer {
                script: script.clone(),
                observed: task_observed.clone(),
                round: 0,
            };
            let config = server_config.clone();
            tokio::spawn(async move {
                if let Ok(running) = russh::server::run_stream(config, stream, handler).await {
                    let _ = running.await;
                }
            });
        }
    });
    Ok(TcpServer {
        addr,
        observed,
        accept_task,
    })
}

/// Start a scripted server and return a connected (unauthenticated) client
/// handle plus the server's observations.
pub async fn connect(
    script: Script,
) -> (russh::client::Handle<AcceptAnyKey>, Arc<Mutex<Observed>>) {
    let (client_io, observed) = serve(script);
    let client = russh::client::connect_stream(
        Arc::new(russh::client::Config::default()),
        client_io,
        AcceptAnyKey,
    )
    .await
    .expect("client handshake");
    (client, observed)
}

/// A prompter that replays scripted answers (`None` = cancel) and records every
/// request it was shown.
#[derive(Default)]
pub struct ScriptedPrompter {
    answers: Mutex<VecDeque<Option<Vec<&'static str>>>>,
    /// Every request the prompter was shown, in order.
    pub seen: Mutex<Vec<KbdInteractiveRequest>>,
}

impl ScriptedPrompter {
    /// A prompter replaying `answers` in order (`None` = cancel).
    pub fn new(answers: Vec<Option<Vec<&'static str>>>) -> Self {
        Self {
            answers: Mutex::new(answers.into()),
            seen: Mutex::new(Vec::new()),
        }
    }

    /// A snapshot of the requests shown so far.
    pub fn seen(&self) -> Vec<KbdInteractiveRequest> {
        self.seen.lock().expect("seen").clone()
    }
}

#[async_trait]
impl KeyboardInteractivePrompter for ScriptedPrompter {
    async fn prompt(&self, request: &KbdInteractiveRequest) -> KbdInteractiveAnswer {
        self.seen.lock().expect("seen").push(request.clone());
        match self.answers.lock().expect("answers").pop_front().flatten() {
            Some(a) => KbdInteractiveAnswer::Responses(
                a.into_iter()
                    .map(|s| Zeroizing::new(s.to_string()))
                    .collect(),
            ),
            None => KbdInteractiveAnswer::Cancelled,
        }
    }
}
