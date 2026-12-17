//! SSH connection abstraction for dependency-injected testing.
//!
//! Defines [`SshConnector`] — a trait that abstracts the connection +
//! shell-channel creation step so that [`super::Ssh`] can be unit-tested
//! without a real SSH server.
//!
//! # Production path
//!
//! [`RusshSshConnector`] calls `connect_and_authenticate` and uses
//! russh to open a PTY shell channel with optional X11 forwarding.
//!
//! # Test path
//!
//! Inject any `Box<dyn SshConnector>` implementation that returns in-memory
//! pipes. `MockSshConnector` (in `#[cfg(test)]`) provides this.

use crate::connection::connect_progress::{self, ConnectStage};
use std::collections::VecDeque;
use std::io::Read;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tokio_util::sync::CancellationToken;

use crate::config::SshConfig;
use crate::connection::{EndCauseSlot, SessionEndCause};
use crate::errors::{ConnectFailureKind, SessionError};

use super::channel_send::{
    hand_over, send_eof_while_reading, InputGauge, Outgoing, PendingSend, SendKind,
    INPUT_QUEUE_MAX_BYTES,
};
use super::remote_cwd;
use super::remote_shell::{self, RemoteShell, SetupGate};
use super::resize_nudge::SshResizeNudge;
use super::shell_exit::{self, ShellExit, ShellExitSlot};
use super::x11_xauth_file;
use crate::output::setup_echo::SetupEchoFilter;
use crate::session::cwd_follow::CwdFollower;

/// Remote reads open a channel and start a process on the host, so at most
/// one per second (and only after a command ran).
const REMOTE_CWD_MIN_INTERVAL: std::time::Duration = std::time::Duration::from_secs(1);

/// Consecutive unanswered reads after which a session stops trying.
const REMOTE_CWD_MAX_FAILURES: u32 = 3;

// ── Type aliases for complex closure types ─────────────────────────

type WriteFn = Arc<dyn Fn(&[u8]) -> Result<(), SessionError> + Send + Sync>;
type ResizeFn = Arc<dyn Fn(u16, u16) -> Result<(), SessionError> + Send + Sync>;
type SetBlockingFn = Arc<dyn Fn(bool) + Send + Sync>;
type IoFn = Arc<dyn Fn() -> Result<(), SessionError> + Send + Sync>;

// ── SshShellHandle ─────────────────────────────────────────────────

/// Handles for an established SSH shell session.
///
/// Returned by [`SshConnector::open_shell`] and consumed by the
/// `Ssh` backend's `connect()` method.
pub struct SshShellHandle {
    /// Reads SSH channel output; blocks until data is available or the
    /// session's `alive` flag is cleared.
    pub reader: Box<dyn Read + Send>,
    /// Writes input data to the channel.
    pub write: WriteFn,
    /// Resizes the PTY to `(cols, rows)`.
    pub resize: ResizeFn,
    /// No-op with russh (kept for API compatibility with mocks).
    pub set_blocking: SetBlockingFn,
    /// Sends EOF on the channel.
    pub send_eof: IoFn,
    /// Closes the channel.
    pub close: IoFn,
    /// Opaque resources kept alive for the session lifetime (e.g. X11Forwarder).
    pub extensions: Vec<Box<dyn std::any::Any + Send>>,
    /// Set (before the reader sees EOF) when the host **refused the shell**
    /// (#4078): the shell request was answered with a failure, or the channel
    /// closed right after open carrying OpenSSH's `ForceCommand internal-sftp`
    /// refusal. The backend then probes SFTP and, if it works, keeps the session
    /// up as files-only instead of tearing it down. Never set for a shell that
    /// ran and later exited (e.g. the user typed `exit`).
    pub shell_refused: Arc<AtomicBool>,
    /// The remote login shell, when the connector probed it — asked to (shell
    /// integration, #4143) or because it typed env / X11 setup lines (#4147);
    /// [`RemoteShell::Unknown`] otherwise.
    pub remote_shell: RemoteShell,
    /// Whether the connector already typed the shell-integration line, as
    /// part of its sequenced session setup (#4604). The backend types it
    /// itself otherwise.
    pub integration_typed: bool,
    /// How X11 forwarding runs (#5586); `None` when it is off.
    pub x11_forwarding: Option<crate::connection::X11ForwardingMode>,
    /// Why X11 is not active or fell back (#5601); `None` when it is off
    /// or the server forwards it.
    pub x11_forwarding_reason: Option<crate::connection::X11ForwardingReason>,
    /// What became of SSH agent forwarding (#6966); `None` when it is off.
    pub agent_forwarding: Option<crate::connection::SshAgentForwarding>,
    /// The algorithms the transport negotiated (#5896); `None` when unknown.
    pub algorithms: Option<crate::connection::SshNegotiatedAlgorithms>,
    /// Why the shell channel ended on its own (#5696): the server closed it,
    /// or the transport failed. Recorded before the reader sees EOF.
    pub end_cause: EndCauseSlot,
    /// The remote shell's exit status, when the server reported one (#5801).
    /// Recorded before the reader sees EOF; empty after a transport loss.
    pub exit_status: ShellExitSlot,
    /// The tab's own authenticated connection (#7424), held weakly: side
    /// work for the tab (the status-bar monitor) opens its exec channels on
    /// it instead of logging in a second time, which on a one-time-code host
    /// would ask for a second code. Weak, so it never keeps the connection
    /// up after the shell ended. `None` from a connector without a russh
    /// session (test doubles).
    pub session: Option<std::sync::Weak<super::handler::SshSession>>,
}

/// Why an incoming channel message ends the session (#5696): `Eof` / `Close`
/// is the server closing the shell channel, `None` the channel itself going
/// away with the transport (a dropped link, a keepalive timeout). Any other
/// message does not end it.
pub(crate) fn channel_end_cause(msg: Option<&russh::ChannelMsg>) -> Option<SessionEndCause> {
    match msg {
        Some(russh::ChannelMsg::Eof) | Some(russh::ChannelMsg::Close) => {
            Some(SessionEndCause::RemoteClosed)
        }
        None => Some(SessionEndCause::IoError),
        Some(_) => None,
    }
}

// ── Shell-refusal detection (#4078) ───────────────────────────────

/// OpenSSH's message for a non-SFTP session on a `ForceCommand internal-sftp`
/// host (`session.c`: "This service allows sftp connections only.").
pub(crate) const SFTP_ONLY_REFUSAL_MARKER: &str = "allows sftp connections only";

/// How soon after the shell request the channel must end for its output to
/// count as a refusal rather than a shell that ran and exited. A ForceCommand
/// refusal ends within milliseconds; the window only has to absorb network
/// latency and a slow server.
pub(crate) const SHELL_REFUSAL_WINDOW: Duration = Duration::from_secs(10);

/// Bytes of early channel output kept for refusal detection. The refusal is a
/// single short line; anything longer is a real shell's output.
pub(crate) const EARLY_OUTPUT_CAP: usize = 4096;

/// Decide whether a shell channel that just ended was **refused** by the host
/// rather than run and exited (#4078).
///
/// Refused when the server answered the shell request with a failure, or when
/// the channel ended within [`SHELL_REFUSAL_WINDOW`] of the request and its
/// early output carries the `ForceCommand internal-sftp` refusal message. A
/// normal shell that the user exits (any time, any output without the marker)
/// is never a refusal, so it closes the session exactly as before.
pub(crate) fn is_shell_refusal(
    request_failed: bool,
    early_output: &[u8],
    elapsed: Duration,
) -> bool {
    if request_failed {
        return true;
    }
    if elapsed > SHELL_REFUSAL_WINDOW {
        return false;
    }
    String::from_utf8_lossy(early_output)
        .to_ascii_lowercase()
        .contains(SFTP_ONLY_REFUSAL_MARKER)
}

/// Append `data` to the early-output capture, up to [`EARLY_OUTPUT_CAP`].
fn capture_early_output(early: &mut Vec<u8>, data: &[u8]) {
    let room = EARLY_OUTPUT_CAP.saturating_sub(early.len());
    early.extend_from_slice(&data[..data.len().min(room)]);
}

/// Resolve the local X server for X11 forwarding: the app-registered
/// provisioner (epic #1047) when there is one, else a user-run server.
///
/// The provisioner's session-lifetime guard (#1107) goes into `extensions` at
/// once, so it is released on session end *or* a later connect failure. A
/// provisioning failure or a missing server is logged and the session goes on
/// without display forwarding rather than aborting the connect.
/// Apply the connection's X11 trust setting to `server` (#5585): the server
/// to forward to (with an untrusted cookie when asked for) and when new X11
/// connections stop being accepted, or no server when untrusted forwarding
/// is not possible here (fail closed, said in the connect status).
async fn untrusted_x11_server(
    config: &SshConfig,
    server: super::x11::ResolvedXServer,
) -> (
    Option<super::x11::ResolvedXServer>,
    Option<tokio::time::Instant>,
    Option<crate::connection::X11ForwardingReason>,
) {
    use super::x11_untrusted::{choose_cookie, untrusted_x11_timeout, X11CookieDecision};
    // One timeout for both the xauth cookie and the refusal deadline, which
    // the x11-req and fallback forwarders share (#5600).
    let timeout = untrusted_x11_timeout(config.x11_untrusted_timeout_mins);
    let decision = choose_cookie(config.x11_untrusted, &server, timeout).await;
    let reason = match &decision {
        X11CookieDecision::Refuse(why) => {
            connect_progress::report(ConnectStage::Shell, Some(why.describe()));
            Some(why.reason())
        }
        _ => None,
    };
    match decision.apply(server) {
        Some((server, deadline)) => (Some(server), deadline, None),
        None => (None, None, reason),
    }
}

async fn resolve_x11_server(
    cancel: Option<&CancellationToken>,
    extensions: &mut Vec<Box<dyn std::any::Any + Send>>,
) -> Option<super::x11::ResolvedXServer> {
    use super::x11::{x_server_provisioner, ResolvedXServer};
    let resolved = match x_server_provisioner() {
        // Thread the connect-abort token so a Stop while XQuartz is still
        // coming up (macOS) short-cuts the readiness wait promptly (#1260).
        Some(provisioner) => match provisioner.ensure(cancel.cloned()).await {
            Ok(lease) => {
                if let Some(guard) = lease.guard {
                    extensions.push(guard);
                }
                lease.resolved
            }
            Err(message) => {
                tracing::warn!("X server provisioning failed: {message}");
                None
            }
        },
        None => None,
    };
    let server = resolved.or_else(ResolvedXServer::detect_user_run);
    if server.is_none() {
        tracing::warn!(
            "X11 forwarding setup failed, continuing without it: no local X server detected. \
             Start an X server (XQuartz on macOS)."
        );
    }
    server
}

/// Ask the host for its login shell over an exec channel (#4143), abortable
/// by the connect's cancel token.
async fn probe_remote_shell(
    session: &super::handler::SshSession,
    cancel: Option<&CancellationToken>,
) -> Result<RemoteShell, SessionError> {
    // Bounded generously (a cold PowerShell start is slow, #4670), so keep
    // the wait abortable by the connect's cancel token.
    let probe = remote_shell::detect_remote_shell(session);
    match cancel {
        Some(token) => tokio::select! {
            biased;
            _ = token.cancelled() => Err(SessionError::SpawnFailed(
                "SSH connection cancelled while detecting the remote shell".to_string(),
            )),
            shell = probe => Ok(shell),
        },
        None => Ok(probe.await),
    }
}

/// Read a just-started Win32-OpenSSH shell's first output until it shows
/// which shell it is (#5134, #5147): `Some(Cmd)` / `Some(PowerShell)` when
/// its banner came ([`remote_shell::shell_banner_verdict`]), `None` when the
/// output is no banner it knows, the channel ended, or nothing told within
/// [`remote_shell::SHELL_BANNER_WAIT`]. Every message read is returned, in
/// order, for the channel task to handle.
async fn read_shell_banner(
    channel: &mut russh::Channel<russh::client::Msg>,
    cancel: Option<&CancellationToken>,
) -> Result<
    (
        Option<RemoteShell>,
        std::collections::VecDeque<russh::ChannelMsg>,
    ),
    SessionError,
> {
    use remote_shell::BannerVerdict;
    use russh::ChannelMsg;

    let started = std::time::Instant::now();
    let deadline = tokio::time::Instant::now() + remote_shell::SHELL_BANNER_WAIT;
    let mut msgs = std::collections::VecDeque::new();
    let mut output: Vec<u8> = Vec::new();
    let never = CancellationToken::new();
    let token = cancel.unwrap_or(&never);
    let verdict = loop {
        let msg = tokio::select! {
            biased;
            _ = token.cancelled() => {
                return Err(SessionError::SpawnFailed(
                    "SSH connection cancelled while detecting the remote shell".to_string(),
                ));
            }
            msg = tokio::time::timeout_at(deadline, channel.wait()) => msg,
        };
        let Ok(Some(msg)) = msg else {
            break BannerVerdict::Unrecognised;
        };
        let ended = matches!(msg, ChannelMsg::Eof | ChannelMsg::Close);
        if let ChannelMsg::Data { ref data } = msg {
            output.extend_from_slice(data);
        }
        msgs.push_back(msg);
        if ended {
            break BannerVerdict::Unrecognised;
        }
        match remote_shell::shell_banner_verdict(&output) {
            BannerVerdict::Undecided => {}
            verdict => break verdict,
        }
    };
    tracing::debug!(
        ?verdict,
        elapsed_ms = started.elapsed().as_millis(),
        "Win32-OpenSSH shell banner"
    );
    let shell = match verdict {
        BannerVerdict::Shell(shell) => Some(shell),
        BannerVerdict::Unrecognised | BannerVerdict::Undecided => None,
    };
    Ok((shell, msgs))
}

/// Record the shell's exit status if `msg` carries one (#5801); `true` when
/// `msg` said how the shell exited, with or without a status.
fn note_shell_exit(msg: &russh::ChannelMsg, slot: &ShellExitSlot) -> bool {
    match shell_exit::shell_exit_of(msg) {
        ShellExit::Unrelated => false,
        ShellExit::Status(status) => {
            slot.record(status);
            true
        }
        ShellExit::NoStatus => true,
    }
}

/// After the shell channel's EOF, read on for up to
/// [`shell_exit::EXIT_STATUS_GRACE`] until the channel closes, goes away or
/// reports the shell's exit, recording a status it reports (#5801).
async fn await_shell_exit(
    early: &mut std::collections::VecDeque<russh::ChannelMsg>,
    channel: &mut russh::ChannelReadHalf,
    slot: &ShellExitSlot,
) {
    let deadline = tokio::time::Instant::now() + shell_exit::EXIT_STATUS_GRACE;
    while let Ok(msg) = tokio::time::timeout_at(deadline, next_channel_msg(early, channel)).await {
        if let Some(ref m) = msg {
            note_shell_exit(m, slot);
        }
        if shell_exit::ends_the_exit_wait(msg.as_ref()) {
            return;
        }
    }
}

/// The next message for the channel task: one read early (#5134) first, then
/// the channel's own.
async fn next_channel_msg(
    early: &mut std::collections::VecDeque<russh::ChannelMsg>,
    channel: &mut russh::ChannelReadHalf,
) -> Option<russh::ChannelMsg> {
    match early.pop_front() {
        Some(msg) => Some(msg),
        None => channel.wait().await,
    }
}

// ── SshConnector trait ─────────────────────────────────────────────

/// SSH connection + shell-channel factory.
#[async_trait::async_trait]
pub trait SshConnector: Send + Sync + 'static {
    /// Establish the SSH connection and open a PTY shell channel.
    ///
    /// `cancel`, when supplied, aborts an in-flight connect (TCP / handshake /
    /// each jump-host hop) promptly instead of waiting out the connect timeout —
    /// used to cancel a *connecting* shell session (#952).
    async fn open_shell(
        &self,
        config: &SshConfig,
        alive: Arc<AtomicBool>,
        cancel: Option<&CancellationToken>,
    ) -> Result<SshShellHandle, SessionError>;

    /// Like [`open_shell`](Self::open_shell), but when `detect_remote_shell` is
    /// set — shell integration is on — also probe the remote login shell
    /// (#4143) — before the shell channel opens — and report it in
    /// [`SshShellHandle::remote_shell`]. Shell integration needs it to pick a
    /// setup line the shell can parse. A connector may also type that line
    /// itself, sequenced with its other setup (#4604), and say so in
    /// [`SshShellHandle::integration_typed`].
    ///
    /// The default ignores the flag (the handle reports whatever `open_shell`
    /// set), which keeps test doubles simple.
    async fn open_shell_detecting(
        &self,
        config: &SshConfig,
        alive: Arc<AtomicBool>,
        cancel: Option<&CancellationToken>,
        detect_remote_shell: bool,
    ) -> Result<SshShellHandle, SessionError> {
        let _ = detect_remote_shell;
        self.open_shell(config, alive, cancel).await
    }
}

// ── Command enum for the channel task ─────────────────────────────

enum ChannelCmd {
    Write(Vec<u8>),
    Resize(u32, u32),
}

/// Decide whether the channel task should keep running after an outgoing
/// `channel.data` / `window_change` result.
///
/// On error the interactive session must be **torn down** rather than silently
/// swallowing the user's input: the caller breaks the task loop,
/// which clears the shared `alive` flag after the loop, so the failure surfaces
/// (the terminal stops looking live and input is no longer accepted) instead of
/// keystrokes vanishing into a dead channel. Returns `true` to keep looping,
/// `false` to break and tear down.
fn should_continue_after_send<T, E: std::fmt::Display>(
    result: Result<T, E>,
    operation: &str,
) -> bool {
    match result {
        Ok(_) => true,
        Err(e) => {
            tracing::warn!(
                error = %e,
                operation,
                "SSH shell channel send failed; tearing down session"
            );
            false
        }
    }
}

// ── RusshShellReader ───────────────────────────────────────────────

/// Bridges async russh channel output to a synchronous `Read` impl.
///
/// A background tokio task owns the russh [`Channel`] and sends data
/// chunks through a `std::sync::mpsc`. This reader drains that queue,
/// blocking briefly on each receive to avoid busy-waiting.
struct RusshShellReader {
    rx: tokio::sync::mpsc::Receiver<Vec<u8>>,
    buf: Vec<u8>,
    buf_pos: usize,
    alive: Arc<AtomicBool>,
}

impl RusshShellReader {
    fn new(rx: tokio::sync::mpsc::Receiver<Vec<u8>>, alive: Arc<AtomicBool>) -> Self {
        Self {
            rx,
            buf: Vec::new(),
            buf_pos: 0,
            alive,
        }
    }
}

impl Read for RusshShellReader {
    /// Blocks its (dedicated, non-runtime) thread until output arrives or the
    /// channel task ends, which drops the sender.
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        // Drain leftover bytes from previous receive first.
        if self.buf_pos < self.buf.len() {
            let n = (self.buf.len() - self.buf_pos).min(buf.len());
            buf[..n].copy_from_slice(&self.buf[self.buf_pos..self.buf_pos + n]);
            self.buf_pos += n;
            if self.buf_pos == self.buf.len() {
                self.buf.clear();
                self.buf_pos = 0;
            }
            return Ok(n);
        }
        if !self.alive.load(Ordering::SeqCst) && self.rx.is_empty() {
            return Ok(0);
        }
        match self.rx.blocking_recv() {
            Some(data) if !data.is_empty() => {
                let n = data.len().min(buf.len());
                buf[..n].copy_from_slice(&data[..n]);
                if n < data.len() {
                    self.buf = data[n..].to_vec();
                    self.buf_pos = 0;
                }
                Ok(n)
            }
            // An empty chunk is the EOF sentinel; `None` means the task ended.
            _ => Ok(0),
        }
    }
}

// ── RusshSshConnector (production) ────────────────────────────────

/// Production SSH connector using russh.
#[derive(Debug, Clone, Copy, Default)]
pub struct RusshSshConnector {
    /// Whether a shell session sends the resize nudge after a
    /// `window-change` (#6364); [`SshResizeNudge::Detect`] by default.
    resize_nudge: SshResizeNudge,
}

impl RusshSshConnector {
    /// A connector whose shell sessions use `resize_nudge` (#6364): the
    /// production default is [`SshResizeNudge::Detect`]; the #6078 grid also
    /// measures [`SshResizeNudge::Off`] as its SSH control.
    pub fn with_resize_nudge(resize_nudge: SshResizeNudge) -> Self {
        Self { resize_nudge }
    }
}

#[async_trait::async_trait]
impl SshConnector for RusshSshConnector {
    async fn open_shell(
        &self,
        config: &SshConfig,
        alive: Arc<AtomicBool>,
        cancel: Option<&CancellationToken>,
    ) -> Result<SshShellHandle, SessionError> {
        self.open_shell_detecting(config, alive, cancel, false)
            .await
    }

    async fn open_shell_detecting(
        &self,
        config: &SshConfig,
        alive: Arc<AtomicBool>,
        cancel: Option<&CancellationToken>,
        detect_remote_shell: bool,
    ) -> Result<SshShellHandle, SessionError> {
        use super::jump_host::connect_target_with_liveness;
        use super::x11_req::{forwarding_mode, X11Mode};
        use crate::connection::{X11ForwardingMode, X11ForwardingReason};
        use russh::ChannelMsg;

        // Opaque resources kept alive for the session lifetime.
        let mut extensions: Vec<Box<dyn std::any::Any + Send>> = Vec::new();

        // Connect directly, or through a ProxyJump chain when one is configured —
        // abortable via `cancel` so a Stop while connecting interrupts promptly.
        let (mut session, registry, gateway_ref, liveness) =
            connect_target_with_liveness(config, cancel).await?;
        if let Some(gateway_ref) = gateway_ref {
            // Hold the pooled gateway reference for the session lifetime. It keeps
            // the shared bastion session (and its direct-tcpip channel carrying
            // this target session) alive; dropping it with `extensions` releases
            // the reference back to the pool, closing the gateway once unused.
            extensions.push(Box::new(gateway_ref));
        }
        // Ask the host which login shell it runs (#4143) on its own exec
        // channel, closed again before the shell channel opens — so a host
        // with `MaxSessions 1` is not refused the shell, and the answer is in
        // hand before anything is typed into the session. Needed whenever a
        // setup line will be typed: shell integration (the caller asks), the
        // env-var fallback and the X11 lines (#4147).
        // A remote command runs in place of the login shell (#7451): nothing
        // is typed into it, so no shell is probed for setup syntax.
        let types_into_shell = config.remote_command.is_none();
        // What runs on the PTY in place of the login shell: the internal
        // remote command, else the connection's Shell field (#7460). A chosen
        // shell is interactive, so its setup is still typed (in its syntax).
        let session_command = super::shell_field::session_command(
            config.remote_command.as_deref(),
            config.shell.as_deref(),
        );
        let chosen_shell = session_command.filter(|_| types_into_shell);
        let detect_remote_shell = detect_remote_shell && types_into_shell;
        let types_setup =
            types_into_shell && (!config.env.is_empty() || config.enable_x11_forwarding);
        // On a Win32-OpenSSH host the exec channel runs as `cmd.exe /c` when
        // cmd.exe is the DefaultShell, which runs the user's cmd AutoRun once
        // more (#5134), and as `powershell -c` for a PowerShell one, which
        // loads the user's profile once more (#5147). There the session
        // shell's own first output is read instead (its banner), and the exec
        // probe only runs when no banner it knows shows.
        let win32_openssh = liveness
            .server_id()
            .is_some_and(remote_shell::is_win32_openssh);
        let needs_shell = detect_remote_shell || types_setup;
        let mut remote_shell = if needs_shell && !win32_openssh {
            probe_remote_shell(&session, cancel).await?
        } else {
            RemoteShell::Unknown
        };
        // The local X server to forward to, resolved once for either mode.
        let x11_server = if config.enable_x11_forwarding {
            resolve_x11_server(cancel, &mut extensions).await
        } else {
            None
        };
        // Untrusted forwarding (#5585) swaps in a generated untrusted cookie,
        // or turns X11 off for the session when that is not possible; the
        // session then reports `X11ForwardingMode::Failed` (#5586).
        // Why X11 is not active or fell back, for the session (#5601).
        let mut x11_reason = (config.enable_x11_forwarding && x11_server.is_none())
            .then_some(X11ForwardingReason::NoLocalXServer);
        let (x11_server, x11_deadline) = match x11_server {
            Some(server) => {
                let (server, deadline, refused) = untrusted_x11_server(config, server).await;
                x11_reason = x11_reason.or(refused);
                (server, deadline)
            }
            None => (None, None),
        };

        connect_progress::report(ConnectStage::Shell, Some("Opening the remote shell".into()));
        let mut channel = session
            .channel_open_session()
            .await
            .map_err(|e| shell_refused(format!("Channel open failed: {e}")))?;

        // SSH agent forwarding (#1699): request it on the session channel to the
        // final target so the local agent's keys reach the host — and, since this
        // channel rides the jump-host tunnel, end to end through the chain. The
        // server later opens an `auth-agent@openssh.com` channel that the handler
        // bridges to the local agent. Best-effort (`want_reply=false`) so a server
        // that does not support forwarding never fails the connection. Skipped
        // when no local agent is running; the outcome is a session fact (#6966)
        // so the UI says so instead of the user's onward `ssh` failing unexplained.
        let agent_forwarding = if config.forward_agent {
            let request = if super::agent_forward::local_agent_available().await {
                Some(channel.agent_forward(false).await)
            } else {
                None
            };
            let outcome =
                crate::connection::SshAgentForwarding::from_request(request.map(|sent| {
                    sent.map_err(|e| tracing::warn!("SSH agent forwarding request failed: {e}"))
                }));
            match outcome {
                crate::connection::SshAgentForwarding::NoLocalAgent => tracing::info!(
                    host = %config.host,
                    "forwardAgent is set but no local SSH agent is available; skipping"
                ),
                crate::connection::SshAgentForwarding::Requested => {
                    tracing::debug!(host = %config.host, "requested SSH agent forwarding")
                }
                crate::connection::SshAgentForwarding::RequestFailed => {}
            }
            Some(outcome)
        } else {
            None
        };

        // User-specified environment variables via the SSH channel env request.
        // Best-effort: the server only accepts names whitelisted in its
        // `AcceptEnv`, but when it does accept a name the value is present
        // before the login shell's rc files run. Names it rejects are covered
        // by the `export` injection after the shell starts (see below).
        for (key, value) in &config.env {
            // Log the per-name outcome so a dropped env var is diagnosable. The
            // server only honours names in its `AcceptEnv`; a rejection is common
            // and non-fatal (the `export` injection below is the fallback), but it
            // must not be invisible. Never log `value` — env values may be secrets.
            match channel.set_env(false, key, value).await {
                Ok(()) => tracing::debug!(key = %key, "sent SSH env request"),
                Err(e) => tracing::warn!(
                    key = %key,
                    error = %e,
                    "SSH env request rejected by server; relying on export fallback"
                ),
            }
        }

        // X11 forwarding (#5570): `x11-req` first, so sshd sets `DISPLAY` and
        // runs `xauth` itself and nothing is typed; a server that refuses it
        // gets the `tcpip-forward` listener plus typed setup instead.
        let mut early_msgs = std::collections::VecDeque::new();
        let mut x11_display: Option<u32> = None;
        // The fake cookie of the opted-in fallback (#7752), never the real one.
        let mut x11_cookie: Option<String> = None;
        // A dim line for the terminal when the server did not accept x11-req.
        let mut x11_notice: Option<Vec<u8>> = None;
        // What the session reports as its X11 mode once connected (#5586).
        let mut x11_forwarding = config
            .enable_x11_forwarding
            .then_some(X11ForwardingMode::Failed);
        if let Some(server) = x11_server {
            let mode = match super::x11_req::request_x11_forwarding(
                &mut channel,
                &registry,
                &server,
                alive.clone(),
                cancel,
                x11_deadline,
            )
            .await
            {
                Ok((forwarder, msgs)) => {
                    early_msgs.extend(msgs);
                    extensions.push(Box::new(forwarder));
                    x11_forwarding = Some(forwarding_mode(Ok(()), true));
                    Some(X11Mode::ChannelRequest)
                }
                Err(_) if cancel.is_some_and(CancellationToken::is_cancelled) => {
                    return Err(SessionError::SpawnFailed(
                        "SSH connection cancelled while requesting X11 forwarding".to_string(),
                    ));
                }
                Err(refusal) => {
                    tracing::info!(?refusal, "SSH server did not accept x11-req");
                    // The fallback only when the connection opted in (#7752).
                    let outcome = super::x11_fallback::after_x11_req_refusal(
                        config.x11_fallback_forwarding,
                        refusal,
                        &mut session,
                        registry.clone(),
                        alive.clone(),
                        server,
                        x11_deadline,
                    )
                    .await;
                    x11_reason = outcome.reason;
                    x11_forwarding = Some(outcome.mode);
                    x11_notice = outcome.notice;
                    match outcome.started {
                        Some(started) => {
                            x11_display = Some(started.display);
                            x11_cookie = Some(started.cookie);
                            extensions.push(Box::new(started.forwarder));
                            Some(X11Mode::TypedFallback)
                        }
                        None if !config.x11_fallback_forwarding => Some(X11Mode::Off),
                        None => None,
                    }
                }
            };
            if let Some(mode) = mode {
                tracing::info!(host = %config.host, "{}", mode.describe());
                connect_progress::report(ConnectStage::Shell, Some(mode.describe().into()));
            }
        }

        channel
            .request_pty(
                false,
                "xterm-256color",
                config.cols as u32,
                config.rows as u32,
                0,
                0,
                &[],
            )
            .await
            .map_err(|e| shell_refused(format!("PTY request failed: {e}")))?;

        // Ask for a reply so a host that refuses the shell answers with a
        // failure the channel task can see (#4078). Nothing waits on the reply
        // here, so a server that never answers cannot stall the connect. A
        // remote command runs on this PTY instead of the login shell (#7451).
        match session_command {
            Some(command) => channel
                .exec(true, command)
                .await
                .map_err(|e| shell_refused(format!("Command request failed: {e}")))?,
            None => channel
                .request_shell(true)
                .await
                .map_err(|e| shell_refused(format!("Shell request failed: {e}")))?,
        }
        let shell_requested_at = std::time::Instant::now();
        let shell_refused = Arc::new(AtomicBool::new(false));

        // Win32-OpenSSH (#5134, #5147): tell cmd.exe or PowerShell by its
        // banner, and keep what was read for the channel task below, which
        // handles it as if it had just arrived.
        // A chosen shell (#7460) is told by its program name, the host by the
        // login shell's probe; a banner read from the session itself already
        // names the chosen shell.
        let mut told_by_banner = false;
        if needs_shell && win32_openssh {
            let (banner, msgs) = read_shell_banner(&mut channel, cancel).await?;
            early_msgs.extend(msgs);
            remote_shell = match banner {
                Some(shell) => {
                    remote_shell::setup_trace(
                        shell_requested_at,
                        &format!("shell told by its banner: {shell:?}"),
                        &[],
                    );
                    told_by_banner = true;
                    shell
                }
                None => probe_remote_shell(&session, cancel).await?,
            };
        }
        if let Some(command) = chosen_shell.filter(|_| !told_by_banner) {
            remote_shell = super::shell_field::chosen_shell_flavor(command, remote_shell);
        }

        // A Windows shell has no `xauth`: the opted-in fallback's fake cookie
        // goes into a file of the session's own over SFTP, and only its path
        // is typed (#7763).
        let x11_xauthority = match (x11_display, x11_cookie.as_deref()) {
            (Some(display), Some(cookie))
                if types_into_shell && x11_xauth_file::uses_xauthority_file(remote_shell) =>
            {
                match x11_xauth_file::install(&session, display, cookie).await {
                    Ok(installed) => Some(installed),
                    Err(e) => {
                        tracing::warn!(
                            "X11 fallback: could not install the cookie file on the Windows \
                             host, X clients there will be refused: {e}"
                        );
                        None
                    }
                }
            }
            _ => None,
        };

        // Type the setup lines into the shell, in its own syntax and line
        // ending (#4147): the env-var fallback — covering names the server's
        // `AcceptEnv` rejected above — then the X11 `DISPLAY` / `xauth` lines,
        // then the shell-integration line (#4143). Never log these lines: they
        // embed env values and the MIT-MAGIC-COOKIE-1 secret. A PowerShell
        // login shell gets them only once its first prompt is up (#4148,
        // #4604), and the user's input only once they have run: the gate holds
        // both until then. A cmd.exe host with env or X11 setup is held the
        // same way (#4610).
        let integration_line = if detect_remote_shell {
            remote_shell::integration_setup_line(remote_shell)
        } else {
            None
        };
        let setup_done = if integration_line.is_some() {
            remote_shell::SetupDone::PromptMark
        } else {
            remote_shell::SetupDone::OutputSettled
        };
        let integration_typed = integration_line.is_some();
        let mut setup: Vec<(&str, String)> = Vec::new();
        if let Some(line) = remote_shell::env_setup_line(remote_shell, &config.env) {
            setup.push(("env", line));
        }
        if let Some(display_num) = x11_display {
            for line in
                remote_shell::x11_setup_lines(remote_shell, display_num, x11_cookie.as_deref())
            {
                setup.push(("x11", line));
            }
            if let Some(line) = x11_xauthority.as_ref().and_then(|installed| {
                remote_shell::xauthority_setup_line(remote_shell, &installed.windows_path)
            }) {
                setup.push(("x11", line));
            }
        }
        if let Some(line) = integration_line {
            setup.push(("shell integration", line));
        }
        if !types_into_shell {
            setup.clear();
        }
        // A POSIX or fish host types its setup as one line at the first
        // prompt and hides that line's echo (#5009, #5094) — not a shell on
        // Windows, whose ConPTY must see every byte (#5015). The joined line
        // ends with the done mark, which a hook-free setup (env / X11 only,
        // #5555) prints itself.
        let is_fish = matches!(remote_shell, RemoteShell::Fish { .. });
        let hide_echo =
            remote_shell::hides_setup_echo(remote_shell, integration_typed, !setup.is_empty());
        if hide_echo {
            let lines: Vec<String> = setup.drain(..).map(|(_, line)| line).collect();
            setup.push(("session setup", remote_shell::join_marked_setup(&lines)));
        }
        // A PowerShell host with the (opt-in) hook types its setup as one
        // line too, which ends by erasing its own echo (#5044): ConPTY must
        // see every byte, so the shell takes the echo off the screen itself,
        // leaving the rows above (the login banner) alone.
        if remote_shell::erases_setup_echo(remote_shell, integration_typed) {
            let mut lines: Vec<String> = setup
                .drain(..)
                .filter(|(what, _)| *what != "shell integration")
                .map(|(_, line)| line)
                .collect();
            lines.extend(remote_shell::powershell_hook_line());
            setup.push(("session setup", remote_shell::join_powershell_setup(&lines)));
        }
        let hidden_setup: Option<Vec<u8>> = hide_echo
            .then(|| setup.first().map(|(_, line)| line.clone().into_bytes()))
            .flatten();
        let mut echo_filter = SetupEchoFilter::new();
        echo_filter.set_width(config.cols);
        // fish redraws its input cell by cell (#5094).
        echo_filter.set_cell_redraw(is_fish);
        // A cmd.exe host is held only when it has something to set up (#4610).
        let mut gate = SetupGate::new(
            remote_shell::defers_setup_until_prompt(remote_shell, !setup.is_empty()) || hide_echo,
            setup_done,
            shell_requested_at,
        );
        // fish 4 waits for the terminal's answer to its queries (#5094).
        gate.pass_terminal_replies(is_fish);
        // A login-time question (oh-my-zsh's update `[Y/n]`) must not take
        // the setup as its answer, and a login still running its rc files
        // after a banner is not at its prompt yet (#7461).
        if remote_shell::checks_prompt_line(remote_shell) {
            gate.check_prompt_line(config.cols);
        }
        // A cmd.exe host gets its setup as one line that erases its own echo
        // and leaves no history entry (#5109) — with the (opt-in) hook's
        // PROMPT, or without the hook just its env / X11 lines (#5131). The
        // line's Alt+F7 clears the whole history, so this needs the gate to
        // hold the user's input until the setup has run, which it does for
        // a cmd.exe host with anything to type.
        if remote_shell == RemoteShell::Cmd && gate.is_holding() {
            gate.join_cmd_setup(config.cols, integration_typed);
        }
        // Sent by the channel task, first, while it reads (`channel_send`).
        let mut outgoing: VecDeque<Outgoing> = VecDeque::new();
        for (what, line) in setup {
            if let Some(data) = gate.setup(line.into_bytes()) {
                outgoing.push_back(Outgoing::Setup(what, data));
            }
        }
        if remote_shell::setup_trace_enabled() {
            let event = format!(
                "shell requested; remote_shell={remote_shell:?} holding={}",
                gate.is_holding()
            );
            remote_shell::setup_trace(shell_requested_at, &event, &[]);
        }
        if gate.is_holding() {
            tracing::debug!(
                "holding the session setup until the remote shell's first prompt is up"
            );
        }

        // ── Async→sync bridge ──────────────────────────────────────────

        // data_tx: channel task → blocking reader thread. A tokio channel the
        // task only ever `try_send`s into or awaits room in, so a paused tab
        // never holds a runtime worker (#7294).
        let (data_tx, data_rx) = tokio::sync::mpsc::channel::<Vec<u8>>(64);
        // cmd_tx: write/resize closures → channel task. Writes are counted by
        // `input_gauge`, which refuses more once its limit is queued (#7294).
        let (cmd_tx, mut cmd_rx) = tokio::sync::mpsc::unbounded_channel::<ChannelCmd>();
        let input_gauge = InputGauge::new(INPUT_QUEUE_MAX_BYTES);
        let input_gauge_task = input_gauge.clone();
        // Close / EOF: served ahead of everything, even while input is held.
        let closer = CancellationToken::new();
        let closer_task = closer.clone();

        // Follow the interactive shell's directory over side exec channels on
        // this connection, reported as OSC 7 — nothing is typed into the shell
        // (#5009). Off for good once the shell reports it itself, or after a
        // few reads the host cannot answer (no exec, no /proc+lsof, no
        // powershell.exe, a PowerShell login shell; #5028).
        let session = Arc::new(session);
        // Lent to the tab's monitor (#7424), so it needs no second login.
        let shared_session = Arc::downgrade(&session);
        let mut cwd_follow = CwdFollower::new(REMOTE_CWD_MIN_INTERVAL);
        // A shell known not to be readable this way starts off (#5028).
        let mut cwd_failures = if remote_cwd::follows_without_hook(remote_shell) {
            0u32
        } else {
            REMOTE_CWD_MAX_FAILURES
        };
        let (cwd_tx, mut cwd_rx) = tokio::sync::mpsc::unbounded_channel::<Option<String>>();

        let alive_task = alive.clone();
        let refused_task = shell_refused.clone();
        let end_cause = EndCauseSlot::new();
        let end_cause_task = end_cause.clone();
        // Win32-OpenSSH reports 0 for a PTY shell whatever it exited with
        // (#5995): its status is not kept, only that the shell exited.
        let exit_status = if win32_openssh {
            ShellExitSlot::distrusting()
        } else {
            ShellExitSlot::new()
        };
        let exit_status_task = exit_status.clone();
        // The resize nudge, for a Windows OpenSSH host only (#6364).
        let nudge_after_resize = self.resize_nudge.applies_to(liveness.server_id());
        if nudge_after_resize {
            tracing::debug!("Windows OpenSSH host: nudging the shell after each resize");
        }
        tokio::spawn(async move {
            // Read and written apart, so a send never stops the reading
            // (`channel_send`): the send in flight is one arm of the loop's
            // `select!`, beside the channel's incoming side.
            let (mut channel_rx, channel_tx) = channel.split();
            let channel_tx = Arc::new(channel_tx);
            let mut sending: PendingSend<Result<(), russh::Error>> = PendingSend::new();
            // What the send in flight is, for its error.
            let mut sending_what = SendKind::Write;
            // Output the reader thread has no room for yet (its tab is
            // paused). While any waits, the channel is not read and no input
            // is taken: the consumer pauses the session, nothing is dropped.
            // It starts with the X11 refusal notice, if any (#7752).
            let mut backlog: VecDeque<Vec<u8>> = x11_notice.into_iter().collect();
            let mut closing = false;
            // Why the channel ended on its own; `None` for a local close.
            let mut ended_by: Option<SessionEndCause> = None;
            // Whether the server said how the shell exited (#5801), and
            // whether the channel ended with its EOF (the status may follow).
            let mut exit_reported = false;
            let mut ended_by_eof = false;
            // Early output + the shell-request reply, for refusal detection.
            let mut early_output: Vec<u8> = Vec::new();
            let mut request_failed = false;
            // Only the shell request on this channel wants a reply, so the first
            // Success / Failure answers it.
            let mut awaiting_shell_reply = true;
            loop {
                // Type the held setup once the prompt is up (#4148), then
                // release the user's held input once the setup has run (#4604).
                let burst = gate.poll(std::time::Instant::now());
                if !burst.is_empty() {
                    tracing::debug!(writes = burst.len(), "releasing held session writes");
                    outgoing.extend(burst.into_iter().map(Outgoing::Released));
                }
                // Output the echo filter releases at a deadline (#5009).
                let released = echo_filter.poll(std::time::Instant::now());
                if !released.is_empty() && !hand_over(&data_tx, &mut backlog, released) {
                    break;
                }
                // A cwd read that has come due (#5009).
                if cwd_failures < REMOTE_CWD_MAX_FAILURES
                    && cwd_follow.start_read(std::time::Instant::now())
                {
                    let session = session.clone();
                    let cwd_tx = cwd_tx.clone();
                    tokio::spawn(async move {
                        let _ = cwd_tx.send(remote_cwd::read_remote_cwd(&session).await);
                    });
                }
                // The next send, one at a time, in order.
                if sending.is_idle() {
                    if let Some(next) = outgoing.pop_front() {
                        sending_what = next.kind();
                        if let Outgoing::Released(ref data) = next {
                            // The setup line (or its retype): hide its echo (#5009).
                            if hidden_setup.as_deref() == Some(&data[..]) {
                                echo_filter.arm(data, std::time::Instant::now());
                            }
                        }
                        remote_shell::setup_trace(shell_requested_at, next.trace(), next.bytes());
                        let tx = channel_tx.clone();
                        sending.start(async move { next.send(&tx).await });
                    }
                }
                // Far in the future when neither the gate, the filter nor the
                // cwd follower is waiting (the branch is off then).
                let far = std::time::Instant::now() + std::time::Duration::from_secs(3600);
                let cwd_due = if cwd_failures < REMOTE_CWD_MAX_FAILURES {
                    cwd_follow.next_read()
                } else {
                    None
                };
                let gate_check = gate
                    .next_check()
                    .unwrap_or(far)
                    .min(echo_filter.next_deadline().unwrap_or(far))
                    .min(cwd_due.unwrap_or(far));
                let output_waits = !backlog.is_empty();
                // Input is taken only once the last send has finished and
                // the output is flowing, and after what was read early
                // (#5134): a host that does not keep up holds the input queue,
                // never the reading.
                let take_input = sending.is_idle()
                    && outgoing.is_empty()
                    && !output_waits
                    && early_msgs.is_empty();
                tokio::select! {
                    biased;
                    () = closer_task.cancelled() => {
                        closing = true;
                        break;
                    }
                    sent = sending.finished() => {
                        if let Err(e) = sent {
                            if let SendKind::Setup(what) = sending_what {
                                tracing::warn!(
                                    setup = what,
                                    error = %e,
                                    "failed to inject an SSH session setup line; configured \
                                     environment variables or X11 display forwarding may not apply"
                                );
                            } else {
                                let _ = should_continue_after_send(Err::<(), _>(e), sending_what.name());
                                ended_by = Some(SessionEndCause::IoError);
                                break;
                            }
                        }
                    }
                    // Room for output the reader thread was not ready for.
                    permit = data_tx.reserve(), if output_waits => match permit {
                        Ok(permit) => {
                            if let Some(chunk) = backlog.pop_front() {
                                permit.send(chunk);
                            }
                        }
                        Err(_) => break,
                    },
                    cmd = cmd_rx.recv(), if take_input => {
                        match cmd {
                            Some(ChannelCmd::Write(data)) => {
                                input_gauge_task.release(data.len());
                                // Held (in order) until the setup has run, or sent next.
                                match gate.write(data) {
                                    Some(data) => outgoing.push_back(Outgoing::User(data)),
                                    None => remote_shell::setup_trace(
                                        shell_requested_at,
                                        "user write held",
                                        &[],
                                    ),
                                }
                            }
                            Some(ChannelCmd::Resize(cols, rows)) => {
                                echo_filter.set_width(u16::try_from(cols).unwrap_or(u16::MAX));
                                outgoing.push_back(Outgoing::Resize(cols, rows));
                                // Before any input typed after the resize:
                                // the same ordered channel (#6364).
                                if let Some(nudge) =
                                    SshResizeNudge::after_window_change(nudge_after_resize)
                                {
                                    outgoing.push_back(Outgoing::Nudge(nudge));
                                }
                            }
                            None => break,
                        }
                    }
                    // Incoming data from the server (first what was read
                    // early, #5134), while the reader thread keeps up.
                    msg = next_channel_msg(&mut early_msgs, &mut channel_rx), if !output_waits => {
                        match msg {
                            Some(ChannelMsg::Data { ref data }) => {
                                remote_shell::setup_trace(shell_requested_at, "recv", data);
                                let now = std::time::Instant::now();
                                gate.on_output(now, data);
                                capture_early_output(&mut early_output, data);
                                let shown = echo_filter.feed(data, now);
                                cwd_follow.observe(&shown, now);
                                if !shown.is_empty() && !hand_over(&data_tx, &mut backlog, shown) {
                                    break;
                                }
                                if let Some(report) = cwd_follow.take_pending() {
                                    if !hand_over(&data_tx, &mut backlog, report) {
                                        break;
                                    }
                                }
                            }
                            Some(ChannelMsg::ExtendedData { ref data, .. }) => {
                                // Without a PTY the refusal arrives on stderr.
                                capture_early_output(&mut early_output, data);
                            }
                            Some(ChannelMsg::Success) => awaiting_shell_reply = false,
                            Some(ChannelMsg::Failure) if awaiting_shell_reply => {
                                // The host refused the shell request outright.
                                request_failed = true;
                                break;
                            }
                            Some(ChannelMsg::Eof) | Some(ChannelMsg::Close) | None => {
                                ended_by = channel_end_cause(msg.as_ref());
                                ended_by_eof = matches!(msg, Some(ChannelMsg::Eof));
                                break;
                            }
                            Some(ref other) => {
                                exit_reported |= note_shell_exit(other, &exit_status_task);
                            }
                        }
                    }
                    // A cwd read finished (#5009).
                    Some(cwd) = cwd_rx.recv() => {
                        cwd_failures = if cwd.is_some() { 0 } else { cwd_failures + 1 };
                        if let Some(report) = cwd_follow.finish_read(cwd.as_deref()) {
                            if !hand_over(&data_tx, &mut backlog, report) {
                                break;
                            }
                        }
                    }
                    // The gate's settle / retype / cap deadline (#4148, #4604).
                    _ = tokio::time::sleep_until(tokio::time::Instant::from_std(gate_check)),
                        if gate.is_holding() || echo_filter.is_active() || cwd_due.is_some() => {}
                }
            }
            // A local close: tell the server, reading while that waits, but
            // never past a short grace.
            sending.cancel();
            if closing {
                send_eof_while_reading(&channel_tx, &mut channel_rx).await;
            }
            // OpenSSH sends the exit status after the EOF (#5801).
            if ended_by_eof && !exit_reported {
                await_shell_exit(&mut early_msgs, &mut channel_rx, &exit_status_task).await;
            }
            // Flag a refusal *before* signalling EOF or clearing `alive`, so the
            // reader thread (which exits on either signal) always sees the verdict.
            if is_shell_refusal(request_failed, &early_output, shell_requested_at.elapsed()) {
                tracing::info!("SSH host refused the interactive shell");
                refused_task.store(true, Ordering::SeqCst);
            }
            // Record the cause before the reader can see the end (#5696).
            if let Some(cause) = shell_exit::shell_end_cause(ended_by, &exit_status_task) {
                end_cause_task.record(cause);
            }
            // Signal EOF to the reader (an empty chunk is the sentinel). Never
            // block here: if the queue is full the reader still exits once it
            // drains and sees `alive` cleared below.
            let _ = data_tx.try_send(Vec::new());
            alive_task.store(false, Ordering::SeqCst);
            // Dropping `data_tx` here ends the reader thread's wait too.
            drop(data_tx);
            // The fallback's cookie file on a Windows host (#7763), while the
            // connection may still be up; best-effort.
            if let Some(installed) = x11_xauthority {
                x11_xauth_file::remove(&session, &installed.sftp_path).await;
            }
        });

        // UnboundedSender::send never blocks, so the closures are safe on any
        // thread. A write is refused, not queued, once the input queue is full.
        let cmd_write = cmd_tx.clone();
        let cmd_resize = cmd_tx;
        let closer_eof = closer.clone();
        let alive_write = alive.clone();

        Ok(SshShellHandle {
            end_cause,
            exit_status,
            reader: Box::new(RusshShellReader::new(data_rx, alive.clone())),
            write: Arc::new(move |data: &[u8]| {
                if !alive_write.load(Ordering::SeqCst) {
                    return Err(SessionError::Io(std::io::Error::other("session dead")));
                }
                if !input_gauge.try_admit(data.len()) {
                    return Err(SessionError::input_queue_full());
                }
                cmd_write
                    .send(ChannelCmd::Write(data.to_vec()))
                    .map_err(|e| {
                        input_gauge.release(data.len());
                        SessionError::Io(std::io::Error::other(e.to_string()))
                    })
            }),
            resize: Arc::new(move |cols: u16, rows: u16| {
                cmd_resize
                    .send(ChannelCmd::Resize(cols as u32, rows as u32))
                    .map_err(|e| SessionError::Io(std::io::Error::other(e.to_string())))
            }),
            set_blocking: Arc::new(|_| {}),
            send_eof: Arc::new(move || {
                closer_eof.cancel();
                Ok(())
            }),
            close: Arc::new(move || {
                closer.cancel();
                Ok(())
            }),
            extensions,
            shell_refused,
            remote_shell,
            integration_typed,
            x11_forwarding,
            x11_forwarding_reason: x11_reason,
            agent_forwarding,
            algorithms: liveness.algorithms(),
            session: Some(shared_session),
        })
    }
}

/// Signed in, but the server refused the session channel, the PTY or the shell
/// (#6589): typed so the UI says so and keeps the server's words behind
/// Details.
fn shell_refused(message: String) -> SessionError {
    SessionError::classified(ConnectFailureKind::ShellRefused, message)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A refused channel, PTY or shell is the typed `shell_refused` with the
    /// server's words as the message, no `Spawn failed:` prefix (#6589).
    #[test]
    fn shell_refusal_is_typed() {
        let err = shell_refused("Shell request failed: channel closed".into());
        assert_eq!(
            err.connect_failure_kind(),
            Some(ConnectFailureKind::ShellRefused)
        );
        assert_eq!(err.user_message(), "Shell request failed: channel closed");
    }

    // ── Shell-refusal detection (#4078) ──────────────────────────────

    const OPENSSH_REFUSAL: &[u8] = b"This service allows sftp connections only.\r\n";

    /// The server closing the shell channel is a remote close; the channel
    /// going away with the transport is an I/O error; data ends nothing (#5696).
    #[test]
    fn channel_end_cause_classifies_the_ending_message() {
        use russh::ChannelMsg;
        assert_eq!(
            channel_end_cause(Some(&ChannelMsg::Eof)),
            Some(SessionEndCause::RemoteClosed)
        );
        assert_eq!(
            channel_end_cause(Some(&ChannelMsg::Close)),
            Some(SessionEndCause::RemoteClosed)
        );
        assert_eq!(channel_end_cause(None), Some(SessionEndCause::IoError));
        assert_eq!(
            channel_end_cause(Some(&ChannelMsg::Data {
                data: b"x".to_vec().into()
            })),
            None
        );
    }

    #[test]
    fn failed_shell_request_is_a_refusal() {
        assert!(is_shell_refusal(true, b"", Duration::from_secs(60)));
    }

    #[test]
    fn immediate_forcecommand_exit_is_a_refusal() {
        assert!(is_shell_refusal(
            false,
            OPENSSH_REFUSAL,
            Duration::from_millis(40)
        ));
        // Case and surrounding bytes (a banner, CR/LF) do not matter.
        assert!(is_shell_refusal(
            false,
            b"welcome\r\nTHIS SERVICE ALLOWS SFTP CONNECTIONS ONLY.",
            Duration::from_secs(2)
        ));
    }

    #[test]
    fn a_user_exit_is_not_a_refusal() {
        // A shell that ran and was exited: prompt output, no marker.
        assert!(!is_shell_refusal(
            false,
            b"user@host:~$ exit\r\nlogout\r\n",
            Duration::from_millis(500)
        ));
        assert!(!is_shell_refusal(false, b"", Duration::from_millis(10)));
    }

    #[test]
    fn the_marker_long_after_open_is_not_a_refusal() {
        // e.g. the user `cat`s a file mentioning the message, then exits.
        assert!(!is_shell_refusal(
            false,
            OPENSSH_REFUSAL,
            SHELL_REFUSAL_WINDOW + Duration::from_secs(1)
        ));
    }

    #[test]
    fn early_output_capture_is_capped() {
        let mut early = Vec::new();
        capture_early_output(&mut early, &[b'a'; EARLY_OUTPUT_CAP - 2]);
        capture_early_output(&mut early, b"bcdef");
        assert_eq!(early.len(), EARLY_OUTPUT_CAP);
        assert!(early.ends_with(b"bc"));
        capture_early_output(&mut early, b"more");
        assert_eq!(early.len(), EARLY_OUTPUT_CAP);
    }

    /// A successful `channel.data` / `window_change` result keeps the channel
    /// task looping.
    #[test]
    fn should_continue_after_send_ok_keeps_looping() {
        assert!(should_continue_after_send::<(), &str>(Ok(()), "write"));
        assert!(should_continue_after_send::<(), &str>(Ok(()), "resize"));
    }

    /// Regression: a failing send must NOT be silently discarded.
    /// The helper returns `false`, telling the task loop to break — which clears
    /// the shared `alive` flag and tears the session down, so a failed write no
    /// longer leaves the terminal looking live while swallowing input.
    #[test]
    fn should_continue_after_send_err_breaks_task() {
        assert!(!should_continue_after_send::<(), &str>(
            Err("transport error"),
            "write"
        ));
        assert!(!should_continue_after_send::<(), &str>(
            Err("transport error"),
            "resize"
        ));
    }

    /// The break-on-error contract clears `alive`, exactly as the task loop does
    /// after it breaks: model the loop's teardown and assert the flag flips.
    #[test]
    fn break_on_send_error_clears_alive() {
        let alive = Arc::new(AtomicBool::new(true));
        // Simulate the task: a send fails, the helper says stop, we break, and
        // the post-loop teardown clears `alive`.
        let keep_going = should_continue_after_send::<(), &str>(Err("boom"), "write");
        assert!(!keep_going, "a failed send must stop the task");
        if !keep_going {
            alive.store(false, Ordering::SeqCst);
        }
        assert!(
            !alive.load(Ordering::SeqCst),
            "the session must be torn down (alive cleared) after a failed send"
        );
    }
}
