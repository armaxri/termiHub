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
//! Like a real `sshd`, a [`serve_tcp`] server never stops reading the client
//! while its own output waits to be sent (see `reading_client`), and its
//! socket buffers are pinned near Windows' loopback ones, so every platform
//! runs the buffering Windows does.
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
use tokio::io::{AsyncRead, AsyncWrite};
use zeroize::Zeroizing;

use super::keyboard_interactive::{
    KbdInteractiveAnswer, KbdInteractiveRequest, KeyboardInteractivePrompter,
};
use super::remote_shell::SHELL_PROBE_COMMAND;

/// A [`serve_tcp`] server's loopback socket buffers, each way: about what
/// Windows' loopback gives, so a transport stall shows up on every platform.
/// Not smaller: Linux slows a loopback connection to a crawl once a buffer is
/// below its 64 KiB segment, which would test the link, not the client.
pub const SOCKET_BUFFER: usize = 64 * 1024;

/// What `reading_client` holds of the client's bytes that the server's
/// session has not read yet: more than the 2 MiB SSH window plus packet
/// framing, so the pump never stops reading a client that keeps to its
/// windows.
pub const RELAY_BUFFER: usize = 4 * 1024 * 1024;

/// Serve `stream` the way a real `sshd` does: reading the client the whole
/// time the server's own output waits to be sent (#7294, #7422).
///
/// russh's session loop does not read while it writes a batch out. With russh
/// on both ends of one connection, a paste one way and its echo the other
/// fill both directions' socket buffers, each end waits in its write for the
/// other to read, and the transport deadlocks before the client's own I/O is
/// ever tested. Windows' loopback buffers hit that; a real server is OpenSSH,
/// whose poll loop keeps reading. A pump reads the client into a buffer of
/// [`RELAY_BUFFER`] that the session reads from, so the client's writes never
/// wait on the session's. The session writes to the socket directly: its
/// output queues in russh, not in a buffer of its own, so one channel's
/// flood never holds up another channel's output behind it.
fn reading_client(stream: tokio::net::TcpStream) -> impl AsyncRead + AsyncWrite + Unpin + Send {
    use tokio::io::AsyncWriteExt;
    let sock = socket2::SockRef::from(&stream);
    let _ = sock.set_send_buffer_size(SOCKET_BUFFER);
    let _ = sock.set_recv_buffer_size(SOCKET_BUFFER);
    let (mut from_client, to_client) = stream.into_split();
    let (unread, mut pump) = tokio::io::simplex(RELAY_BUFFER);
    tokio::spawn(async move {
        let _ = tokio::io::copy(&mut from_client, &mut pump).await;
        let _ = pump.shutdown().await;
    });
    tokio::io::join(unread, to_client)
}

/// What a shell opened on the test server prints first, so a client can tell
/// its session reached the shell.
pub const SHELL_BANNER: &str = "ki-test-server shell ready\r\n";

/// Typed into the shell: the shell dies of `SIGHUP` (an `exit-signal`).
pub const SHELL_HANGUP: &str = "hangup";

/// Typed into the shell: the server drops the connection without closing the
/// channel or reporting an exit, the shape of a lost link or a crashed host.
pub const SHELL_DROP_LINK: &str = "drop-link";

/// What a [`serve_tcp_login_question`] login shell asks before its prompt:
/// the oh-my-zsh update question, which reads one key (#7451).
pub const LOGIN_QUESTION: &str = "[oh-my-zsh] Would you like to update? [Y/n] ";

/// The prompt a [`serve_tcp_posix_login`] login shell shows once it is ready
/// for commands (#7461): after its banner, or once its question is answered.
pub const LOGIN_PROMPT: &str = "pi@ki-test-server:~$ ";

/// What a [`serve_tcp_posix_login`] host answers the shell probe with: a
/// POSIX login shell, so the session types its setup in POSIX syntax (#7461).
const POSIX_PROBE_ANSWER: &str =
    "termihub_shell_probe %OS% termihub_shell_probe_os linux-gnu termihub_shell_probe_end\n";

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
    /// `crates/core/tests/ssh_mfa.rs` (#3384).
    FirstFactor(&'static str),
    /// `PasswordAuthentication no` without keyboard-interactive: the server
    /// accepts public keys only (OpenSSH's `Permission denied (publickey)`,
    /// #8842).
    NotOffered,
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
    /// The commands of exec channels, in order (poll it, as for `shells`):
    /// what side work, such as a session's monitor (#7424), ran on the host.
    pub execs: Vec<String>,
    /// The keys a [`LOGIN_QUESTION`] took as its answer (#7451): typed input
    /// a login shell's startup question swallowed before its prompt.
    pub question_answers: Vec<u8>,
    /// The algorithm of every public key the client signed in with, in
    /// order, accepted or not (`ssh-ed25519`, `rsa-sha2-512`, ...).
    pub offered_keys: Vec<String>,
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
    /// Echo each typed line as its own message, the way a PTY echoes a paste
    /// in many small pieces (#7294), instead of one message per packet.
    line_echo: bool,
    /// Channels that are not the shell: jump-host relays, and exec channels
    /// (a session's cwd reads, #5009, feed a script on stdin). Their data is
    /// never the shell's input: not echoed, not counted.
    not_shells: std::collections::HashSet<ChannelId>,
    /// The login shell asks [`LOGIN_QUESTION`] first (#7451), and an exec
    /// request on a channel with a PTY runs its command as an interactive
    /// program that asks nothing, the way `sh` does there.
    login_question: bool,
    /// Channels that asked for a PTY.
    pty_channels: std::collections::HashSet<ChannelId>,
    /// Login shells whose question still waits for its one key.
    asking: std::collections::HashSet<ChannelId>,
    /// The host answers the shell probe as a POSIX login shell, which shows
    /// [`LOGIN_PROMPT`] once it is ready (#7461): after its banner, or after
    /// its [`LOGIN_QUESTION`] is answered.
    posix_login: bool,
    /// Any verified public key is accepted as the **first** factor only: it
    /// yields partial success with keyboard-interactive remaining (sshd
    /// `AuthenticationMethods publickey,keyboard-interactive`, #7753).
    key_first_factor: bool,
    /// Public keys accepted as the sole factor, as in an `authorized_keys`
    /// file; any other key is refused.
    accepted_keys: Vec<russh::keys::PublicKey>,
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
            PasswordPolicy::NotOffered => Auth::Reject {
                proceed_with_methods: Some(MethodSet::from(&[MethodKind::PublicKey][..])),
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

    async fn auth_publickey(
        &mut self,
        _user: &str,
        key: russh::server::VerifiedPublicKey<'_>,
    ) -> Result<Auth, Self::Error> {
        let mut observed = self.observed.lock().expect("observed");
        observed
            .offered_keys
            .push(key.algorithm.as_str().to_string());
        let accepted = self
            .accepted_keys
            .iter()
            .any(|k| k.key_data() == key.public_key.key_data());
        if accepted {
            observed.authenticated += 1;
            return Ok(Auth::Accept);
        }
        drop(observed);
        Ok(if self.key_first_factor {
            Auth::Reject {
                proceed_with_methods: Some(only_keyboard_interactive()),
                partial_success: true,
            }
        } else {
            Auth::reject()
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

    /// A jump host (#7294): relay the channel to the address asked for on
    /// loopback, so a test can chain a session through this server. The
    /// channel is always read (into an unbounded queue), so this test server
    /// never parks its own connection the way a bare relay would.
    async fn channel_open_direct_tcpip(
        &mut self,
        channel: Channel<Msg>,
        host_to_connect: &str,
        port_to_connect: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: russh::server::ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let Ok(port) = u16::try_from(port_to_connect) else {
            return Ok(());
        };
        let Ok(target) = tokio::net::TcpStream::connect((host_to_connect, port)).await else {
            return Ok(());
        };
        self.not_shells.insert(channel.id());
        reply.accept().await;
        let (mut from_client, to_client) = channel.split();
        let (mut from_target, mut to_target) = target.into_split();
        let (queue_tx, mut queue_rx) = tokio::sync::mpsc::unbounded_channel::<Vec<u8>>();
        tokio::spawn(async move {
            while let Some(msg) = from_client.wait().await {
                match msg {
                    russh::ChannelMsg::Data { data } => {
                        if queue_tx.send(data.to_vec()).is_err() {
                            break;
                        }
                    }
                    russh::ChannelMsg::Eof | russh::ChannelMsg::Close => break,
                    _ => {}
                }
            }
        });
        tokio::spawn(async move {
            while let Some(data) = queue_rx.recv().await {
                if to_target.write_all(&data).await.is_err() {
                    break;
                }
            }
            let _ = to_target.shutdown().await;
        });
        tokio::spawn(async move {
            let mut buf = vec![0u8; 32 * 1024];
            loop {
                match from_target.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if to_client.data(&buf[..n]).await.is_err() {
                            break;
                        }
                    }
                }
            }
            let _ = to_client.eof().await;
        });
        Ok(())
    }

    /// An exec channel is no shell: its stdin is not typed input (#7422).
    /// Recorded, then left unanswered, as russh's default does.
    async fn exec_request(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.observed
            .lock()
            .expect("observed")
            .execs
            .push(String::from_utf8_lossy(data).into_owned());
        if self.posix_login && data == SHELL_PROBE_COMMAND.as_bytes() {
            // The session asks which login shell the host runs (#7461).
            self.not_shells.insert(channel);
            session.channel_success(channel)?;
            session.data(channel, POSIX_PROBE_ANSWER.as_bytes())?;
            session.exit_status_request(channel, 0)?;
            session.eof(channel)?;
            session.close(channel)?;
            return Ok(());
        }
        if self.login_question && self.pty_channels.contains(&channel) {
            // A command on a PTY (#7451): an interactive program, no login.
            session.channel_success(channel)?;
            session.data(channel, SHELL_BANNER.as_bytes())?;
            return Ok(());
        }
        self.not_shells.insert(channel);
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
        self.pty_channels.insert(channel);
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
        if self.login_question {
            session.data(channel, LOGIN_QUESTION.as_bytes())?;
            self.asking.insert(channel);
        } else if self.posix_login {
            session.data(channel, LOGIN_PROMPT.as_bytes())?;
        }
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
        if self.not_shells.contains(&channel) {
            // Russh hands a relayed channel's data here too (the relay has it),
            // and an exec channel's stdin is no typed input (#7422).
            return Ok(());
        }
        // A pending login question takes the first key as its answer.
        let data = match data.split_first() {
            Some((key, rest)) if self.asking.remove(&channel) => {
                self.observed
                    .lock()
                    .expect("observed")
                    .question_answers
                    .push(*key);
                if self.posix_login {
                    // Answered: the login goes on to the shell's prompt.
                    session.data(channel, format!("\r\n{LOGIN_PROMPT}").into_bytes())?;
                }
                rest
            }
            _ => data,
        };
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
        if self.line_echo {
            for piece in data.split_inclusive(|b| *b == b'\r' || *b == b'\n') {
                session.data(channel, piece.to_vec())?;
            }
        } else {
            session.data(channel, data.to_vec())?;
        }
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
    serve_with(script, false)
}

/// [`serve`] whose server accepts any public key as the first factor only
/// (partial success, keyboard-interactive remaining), as sshd does with
/// `AuthenticationMethods publickey,keyboard-interactive` (#7753).
pub fn serve_key_first_factor(script: Script) -> (tokio::io::DuplexStream, Arc<Mutex<Observed>>) {
    serve_with(script, true)
}

/// [`serve`] whose server accepts exactly `accepted` public keys as the sole
/// factor, as an `authorized_keys` file does (#7899).
pub fn serve_accepting_keys(
    script: Script,
    accepted: Vec<russh::keys::PublicKey>,
) -> (tokio::io::DuplexStream, Arc<Mutex<Observed>>) {
    serve_with_keys(script, false, accepted)
}

fn serve_with(
    script: Script,
    key_first_factor: bool,
) -> (tokio::io::DuplexStream, Arc<Mutex<Observed>>) {
    serve_with_keys(script, key_first_factor, Vec::new())
}

fn serve_with_keys(
    script: Script,
    key_first_factor: bool,
    accepted_keys: Vec<russh::keys::PublicKey>,
) -> (tokio::io::DuplexStream, Arc<Mutex<Observed>>) {
    let server_config = server_config();
    let observed = Arc::new(Mutex::new(Observed::default()));
    let handler = KiServer {
        script: Arc::new(script),
        observed: observed.clone(),
        round: 0,
        line_echo: false,
        not_shells: Default::default(),
        login_question: false,
        pty_channels: Default::default(),
        asking: Default::default(),
        posix_login: false,
        key_first_factor,
        accepted_keys,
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
    serve_tcp_with(script, server_config(), false, false, false).await
}

/// [`serve_tcp`] whose host runs a POSIX login shell (#7461): it answers the
/// session's shell probe, so the session types its setup (env fallback, X11,
/// shell integration), and its shell shows [`LOGIN_PROMPT`] when it is ready.
/// With `asks` the shell first asks [`LOGIN_QUESTION`] and takes the first
/// typed key as the answer, as oh-my-zsh's update check does; the prompt
/// follows the answer.
pub async fn serve_tcp_posix_login(script: Script, asks: bool) -> std::io::Result<TcpServer> {
    serve_tcp_with(script, server_config(), false, asks, true).await
}

/// [`serve_tcp`] whose login shell asks [`LOGIN_QUESTION`] before its prompt
/// and takes the first typed key as the answer, as oh-my-zsh's update check
/// does (#7451). A command run on a PTY (an exec request) asks nothing.
pub async fn serve_tcp_login_question(script: Script) -> std::io::Result<TcpServer> {
    serve_tcp_with(script, server_config(), false, true, false).await
}

/// [`serve_tcp`] with a shell that echoes every typed line as its own
/// message (#7294): a large paste comes back as many small messages, the
/// way a real PTY echoes it. `window_size` is the window the server gives
/// each channel: a small one makes a paste wait on window adjusts while its
/// echo comes back, as over a slow link.
pub async fn serve_tcp_line_echo(script: Script, window_size: u32) -> std::io::Result<TcpServer> {
    let config = russh::server::Config {
        keys: vec![host_key()],
        auth_rejection_time: std::time::Duration::ZERO,
        auth_rejection_time_initial: Some(std::time::Duration::ZERO),
        window_size,
        ..Default::default()
    };
    serve_tcp_with(script, Arc::new(config), true, false, false).await
}

/// [`serve_tcp`] with the server identifying itself as `server_id`
/// (`SSH-2.0-OpenSSH_for_Windows_9.5`, say), for a test of what the client
/// does differently for such a host (#6364).
pub async fn serve_tcp_identified_as(
    script: Script,
    server_id: &'static str,
) -> std::io::Result<TcpServer> {
    serve_tcp_with(
        script,
        config_identified_as(Some(server_id)),
        false,
        false,
        false,
    )
    .await
}

async fn serve_tcp_with(
    script: Script,
    server_config: Arc<russh::server::Config>,
    line_echo: bool,
    login_question: bool,
    posix_login: bool,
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
                line_echo,
                not_shells: Default::default(),
                login_question,
                pty_channels: Default::default(),
                asking: Default::default(),
                posix_login,
                key_first_factor: false,
                accepted_keys: Vec::new(),
            };
            let config = server_config.clone();
            let stream = reading_client(stream);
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
    connect_stream(serve(script)).await
}

/// [`connect`] to a [`serve_accepting_keys`] server (#7899).
pub async fn connect_accepting_keys(
    script: Script,
    accepted: Vec<russh::keys::PublicKey>,
) -> (russh::client::Handle<AcceptAnyKey>, Arc<Mutex<Observed>>) {
    connect_stream(serve_accepting_keys(script, accepted)).await
}

/// [`connect`] to a [`serve_key_first_factor`] server (#7753).
pub async fn connect_key_first_factor(
    script: Script,
) -> (russh::client::Handle<AcceptAnyKey>, Arc<Mutex<Observed>>) {
    connect_stream(serve_key_first_factor(script)).await
}

async fn connect_stream(
    (client_io, observed): (tokio::io::DuplexStream, Arc<Mutex<Observed>>),
) -> (russh::client::Handle<AcceptAnyKey>, Arc<Mutex<Observed>>) {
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
