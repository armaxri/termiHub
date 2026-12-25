//! SSH authentication utilities using russh.
//!
//! Provides [`connect_and_authenticate()`] for establishing an authenticated
//! russh session, and [`check_ssh_agent_status()`] for querying SSH agent
//! availability.

use crate::connection::connect_progress::{self, ConnectStage};
use std::path::PathBuf;
use std::sync::Arc;

use tokio_util::sync::CancellationToken;

use crate::config::expand_config_value;
use crate::config::SshConfig;
use crate::errors::{ConnectFailureKind, SessionError, SshAuthFailure, SshAuthFailureReason};

use super::handler::{
    ForwardedChannelRegistry, HandshakeContext, HostKeyRefusal, LivenessWatch, SshSession,
    TermiHubHandler,
};
use super::host_key::{HostKeyVerifier, HOST_KEY_PROMPT_TIMEOUT};
use super::keyboard_interactive::{
    keyboard_interactive_prompter, offers_keyboard_interactive, run_keyboard_interactive,
    KeyboardInteractivePrompter, KiContext, KiMode, AUTH_METHOD_KEYBOARD_INTERACTIVE,
};
use super::prompt_clock::{timeout_excluding_prompts, PromptClock};

/// Connect to an SSH server, perform handshake, and authenticate.
///
/// Returns an authenticated session handle and a channel registry for
/// remote-port-forward notifications. Most callers only need the handle;
/// the registry is used by `RemoteForwarder` and the X11 event loop.
///
/// The connect is bounded by [`SshConfig::connect_timeout`] so an unreachable
/// host fails fast rather than blocking until the OS TCP timeout (#841).
pub async fn connect_and_authenticate(
    config: &SshConfig,
) -> Result<(SshSession, ForwardedChannelRegistry), SessionError> {
    connect_and_authenticate_cancellable(config, None).await
}

/// Like [`connect_and_authenticate`], but additionally abortable via a
/// [`CancellationToken`].
///
/// Cancelling the token (e.g. when a tunnel is stopped mid-connect) aborts the
/// in-flight TCP connect / SSH handshake promptly instead of waiting out the
/// connect timeout or the OS TCP timeout (#841). The whole connect is also
/// bounded by [`SshConfig::connect_timeout`].
pub async fn connect_and_authenticate_cancellable(
    config: &SshConfig,
    cancel: Option<CancellationToken>,
) -> Result<(SshSession, ForwardedChannelRegistry), SessionError> {
    let (session, registry, _liveness) =
        connect_and_authenticate_cancellable_with_liveness(config, cancel).await?;
    Ok((session, registry))
}

/// Like [`connect_and_authenticate_cancellable`], but also returns the native
/// session-[`LivenessWatch`] (#1297) so a tunnel supervisor can observe true
/// session death (transport failure / peer disconnect / keepalive miss) without
/// polling a throwaway channel. Non-tunnel callers use the plain variant, which
/// drops the watch.
pub async fn connect_and_authenticate_cancellable_with_liveness(
    config: &SshConfig,
    cancel: Option<CancellationToken>,
) -> Result<(SshSession, ForwardedChannelRegistry, LivenessWatch), SessionError> {
    let timeout = config.connect_timeout();
    let connect = async {
        // Time the user spends answering a keyboard-interactive prompt (#3371)
        // or the host-key trust prompt (#5185) does not count against the
        // network connect timeout.
        timeout_excluding_prompts(timeout, do_connect_and_authenticate(config))
            .await
            .map_err(|_| {
                SessionError::classified(
                    ConnectFailureKind::Timeout,
                    format!("Connection timed out after {}s", timeout.as_secs()),
                )
            })?
    };

    match cancel {
        Some(token) => {
            tokio::select! {
                biased;
                _ = token.cancelled() => {
                    Err(SessionError::SpawnFailed("Connection cancelled".to_string()))
                }
                res = connect => res,
            }
        }
        None => connect.await,
    }
}

/// Establish the TCP connection, run the SSH handshake, and authenticate.
///
/// Kept separate so [`connect_and_authenticate_cancellable_with_liveness`] can
/// wrap it in a timeout and an optional cancellation `select!`.
async fn do_connect_and_authenticate(
    config: &SshConfig,
) -> Result<(SshSession, ForwardedChannelRegistry, LivenessWatch), SessionError> {
    // Async connect so the surrounding connect timeout / cancellation token can
    // interrupt a hung connect; a blocking std connect would ignore them (#841).
    // With an outbound proxy configured (#4867) the stream is tunnelled through
    // it; the SSH handshake below — and host-key verification — still runs
    // against the target host.
    let tokio_tcp =
        super::proxy::connect_tcp(&config.host, config.port, config.proxy.as_ref()).await?;

    // Configure TCP keepalives on the connected socket before the SSH
    // handshake so a half-open transport is torn down promptly. Shared with the
    // telnet backend via `crate::net` to keep the tuning identical (#1123).
    crate::net::enable_tcp_keepalive(&tokio_tcp);

    handshake_and_authenticate(config, tokio_tcp).await
}

/// Run the SSH handshake over an established byte stream and authenticate.
///
/// Shared by the direct-TCP path ([`do_connect_and_authenticate`]) and the
/// jump-host path ([`connect_and_authenticate_over_channel`]). The transport is
/// any async byte stream: a [`tokio::net::TcpStream`] for a direct connection, or
/// a forwarded `direct-tcpip` channel stream for a hop.
async fn handshake_and_authenticate<S>(
    config: &SshConfig,
    stream: S,
) -> Result<(SshSession, ForwardedChannelRegistry, LivenessWatch), SessionError>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    handshake_and_authenticate_with(config, stream, None).await
}

/// [`handshake_and_authenticate`] with an explicit host-key verifier in place of
/// the process-wide one (`None` = the process-wide one). The override exists for
/// tests, since the global verifier can be registered only once per process.
pub(super) async fn handshake_and_authenticate_with<S>(
    config: &SshConfig,
    stream: S,
    verifier: Option<Arc<dyn HostKeyVerifier>>,
) -> Result<(SshSession, ForwardedChannelRegistry, LivenessWatch), SessionError>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let russh_config = Arc::new(russh::client::Config {
        // SSH-level keepalives: send every `keepalive_interval` (default 30 s),
        // abort after `keepalive_max_count` unanswered (default 3). Both are
        // configurable per connection and fall back to the historical
        // defaults when unset, so existing connections are unchanged. On
        // exhaustion russh ends the session task and fires the handler's
        // `disconnected`, which drives the native liveness watch (#1297).
        keepalive_interval: Some(config.keepalive_interval()),
        keepalive_max: config.keepalive_max_count() as usize,
        // Offer the host-key types known_hosts already records for this host
        // first, as OpenSSH does (#7754), then those termiHub's own trust store
        // remembers (#7770): the genuine server then presents the recorded key
        // rather than one of another type that would warn.
        preferred: russh::Preferred {
            key: std::borrow::Cow::Owned(super::host_key::preferred_host_key_algorithms(
                &config.host,
                config.port,
                verifier.clone(),
            )),
            ..russh::Preferred::default()
        },
        ..Default::default()
    });

    // Enable agent-channel bridging on this session only when the connection
    // opted into forwarding (#1699). Jump hops build a minimal config with the
    // default (`false`), so a hop never bridges the agent.
    let (handler, registry, liveness) = TermiHubHandler::new_with_forwarding(
        config.host.clone(),
        config.port,
        config.forward_agent,
    );
    // The host-key check runs on russh's session task, so hand it what only
    // this task knows (#3527, #5185): whether the connect is unattended (verify
    // without prompting), the connect deadline (paused while a trust prompt is
    // open), the prompt owner and connection name the trust prompt names (#5243,
    // #5943), and a signal
    // that fires if this task stops waiting — an abort or a connect timeout
    // drops this future, the drop guard cancels the token, and the open prompt
    // is dismissed instead of lingering for a connect that no longer exists. A refusal is recorded so it surfaces typed below.
    let handshake = HandshakeContext {
        unattended: super::unattended::is_unattended(),
        clock: PromptClock::capture(),
        owner: super::prompt_owner::current_prompt_owner(),
        connection_name: super::prompt_owner::current_prompt_connection_name(),
        role: super::prompt_owner::current_prompt_host_role(),
        verifier,
        ..HandshakeContext::default()
    };
    let outcome = handshake.outcome.clone();
    let abandon_on_drop = handshake.abandoned.clone().drop_guard();
    let handler = handler.with_handshake(handshake);

    connect_progress::report(
        ConnectStage::HostKey,
        Some(format!(
            "Verifying host key of {}:{}",
            config.host, config.port
        )),
    );
    let handshake = russh::client::connect_stream(russh_config, stream, handler).await;
    // The handshake finished (either way) while this task was still waiting:
    // nothing to dismiss.
    abandon_on_drop.disarm();
    let refusal = outcome.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let mut session = handshake.map_err(|e| host_key_error(config, refusal, e))?;

    connect_progress::report(ConnectStage::Authenticate, Some(auth_status(config)));
    authenticate(&mut session, config).await?;

    Ok((session, registry, liveness))
}

/// The error for a failed SSH handshake, classified by why the host key was
/// refused, if it was (#3527, #5185).
fn host_key_error(
    config: &SshConfig,
    refusal: Option<HostKeyRefusal>,
    e: russh::Error,
) -> SessionError {
    let at = format!("{}:{}", config.host, config.port);
    let unattended = super::unattended::is_unattended();
    match refusal {
        Some(HostKeyRefusal::NotTrusted) if unattended => SessionError::classified(
            ConnectFailureKind::HostKeyUntrusted,
            format!(
                "The host key of {at} is not trusted yet; connect once \
                 interactively to review and trust it"
            ),
        ),
        // The user deliberately said no: not a failure of the handshake, and
        // nothing a plain retry would fix (#5185).
        Some(HostKeyRefusal::RejectedByUser) => SessionError::classified(
            ConnectFailureKind::HostKeyUntrusted,
            format!("You rejected the host key of {at}, so the connection was not made"),
        ),
        // Revoked in known_hosts (#7754): refused outright, and no retry or
        // interactive connect would change that. Typed apart from a rejected
        // key, so the UI does not offer to review it (#7818). The message
        // names the refused key, so the failure screen can show it (#7859).
        Some(HostKeyRefusal::Revoked(key)) => {
            SessionError::classified(ConnectFailureKind::HostKeyRevoked, key.revoked_message(&at))
        }
        Some(HostKeyRefusal::PromptTimedOut) => SessionError::classified(
            ConnectFailureKind::Timeout,
            format!(
                "The host key of {at} was not confirmed within {}s",
                HOST_KEY_PROMPT_TIMEOUT.as_secs()
            ),
        ),
        // Only reachable if the abandon signal fired while this task still
        // waited, which the drop guard rules out; report it as cancelled.
        Some(HostKeyRefusal::Abandoned) => {
            SessionError::SpawnFailed("Connection cancelled".to_string())
        }
        // No algorithm both sides support (#6589): an old or locked-down
        // server. Typed so the UI says so instead of quoting russh's lists.
        None if matches!(e, russh::Error::NoCommonAlgo { .. }) => SessionError::classified(
            ConnectFailureKind::NoCommonAlgorithm,
            format!("SSH handshake with {at} failed: {e}"),
        ),
        // The strict headless default refused without asking anybody (#1969):
        // keep the established handshake error.
        Some(HostKeyRefusal::NotTrusted) | None => {
            SessionError::SpawnFailed(format!("SSH handshake failed: {e}"))
        }
    }
}

/// Establish and authenticate an SSH session over an existing forwarded channel.
///
/// The `channel` must be a `direct-tcpip` channel opened on a previous hop's
/// session (via [`channel_open_direct_tcpip`](russh::client::Handle::channel_open_direct_tcpip))
/// targeting the next hop or the final target `host:port`. The russh handshake
/// runs over the channel's byte stream, wrapped so its writes never wait
/// (#7294). Used by the jump-host connect path.
///
/// Unlike [`connect_and_authenticate_cancellable`], this has **no built-in
/// timeout or cancellation** — a hop that accepts the channel but never speaks
/// SSH would hang. The caller must bound it; the jump-host path does so per hop
/// via `run_hop_step`.
pub async fn connect_and_authenticate_over_channel(
    config: &SshConfig,
    channel: russh::Channel<russh::client::Msg>,
) -> Result<(SshSession, ForwardedChannelRegistry), SessionError> {
    let (session, registry, _liveness) =
        connect_and_authenticate_over_channel_with_liveness(config, channel).await?;
    Ok((session, registry))
}

/// Like [`connect_and_authenticate_over_channel`], but also returns the native
/// session-[`LivenessWatch`] (#1297) for the jump-host tunnel path. Non-tunnel
/// jump-host callers use the plain variant, which drops the watch.
pub async fn connect_and_authenticate_over_channel_with_liveness(
    config: &SshConfig,
    channel: russh::Channel<russh::client::Msg>,
) -> Result<(SshSession, ForwardedChannelRegistry, LivenessWatch), SessionError> {
    // Writes never wait on the gateway's window, so the session cannot park
    // the gateway's connection while it sends (#7294).
    handshake_and_authenticate(config, super::hop_stream::HopStream::new(channel)).await
}

/// Perform SSH authentication on an already-connected session.
///
/// Runs the configured primary method (`agent` / `key` / `password`, or
/// `keyboard-interactive`), then — when the server asks for more — continues
/// with keyboard-interactive (#3371): as a second factor after a partial
/// success, or as a fallback after a refused password when the server offers
/// it. See [`keyboard_interactive`](super::keyboard_interactive) for the
/// prompt flow and the password auto-answer heuristic.
/// The status line shown while authenticating with `config`'s method (#5068).
fn auth_status(config: &SshConfig) -> String {
    let who = format!("{}@{}", config.username, config.host);
    match config.auth_method.as_str() {
        AUTH_METHOD_KEYBOARD_INTERACTIVE => format!("Keyboard-interactive login as {who}"),
        "agent" => format!("Trying SSH agent keys for {who}"),
        // A blank Key path names each default key as it is tried (#7899).
        "key" => match chosen_key_path(config) {
            Some(path) => format!("Trying public key {path} for {who}"),
            None => format!("Trying the default SSH keys for {who}"),
        },
        _ => format!("Password login as {who}"),
    }
}

async fn authenticate(session: &mut SshSession, config: &SshConfig) -> Result<(), SessionError> {
    // A registered-but-unavailable prompter (the agent's relay with no capable
    // desktop attached, #3375) is the same as none: auto-answer only.
    let prompter = keyboard_interactive_prompter().filter(|p| p.is_available());
    authenticate_with_prompter(session, config, prompter.as_deref()).await
}

/// The Key path the user chose, or `None` for a blank one, which signs in
/// with the default identity files (#7899).
fn chosen_key_path(config: &SshConfig) -> Option<&str> {
    config.key_path.as_deref().filter(|s| !s.trim().is_empty())
}

/// [`authenticate`] with an explicit keyboard-interactive prompter, generic over
/// the client handler so tests can drive it against an in-process server.
async fn authenticate_with_prompter<H>(
    session: &mut russh::client::Handle<H>,
    config: &SshConfig,
    prompter: Option<&dyn KeyboardInteractivePrompter>,
) -> Result<(), SessionError>
where
    H: russh::client::Handler,
{
    let ssh_dir = super::default_identities::default_ssh_dir();
    authenticate_with_prompter_in(session, config, prompter, &ssh_dir).await
}

/// [`authenticate_with_prompter`] with the directory a blank Key path takes
/// its default identity files from (`~/.ssh` outside tests, #7899).
pub(super) async fn authenticate_with_prompter_in<H>(
    session: &mut russh::client::Handle<H>,
    config: &SshConfig,
    prompter: Option<&dyn KeyboardInteractivePrompter>,
    ssh_dir: &std::path::Path,
) -> Result<(), SessionError>
where
    H: russh::client::Handler,
{
    let ki = KiContext {
        host: &config.host,
        port: config.port,
        username: &config.username,
        password: ki_saved_password(config),
    };

    let primary = match config.auth_method.as_str() {
        AUTH_METHOD_KEYBOARD_INTERACTIVE => {
            return run_keyboard_interactive(session, &ki, KiMode::Explicit, prompter).await;
        }

        "agent" => authenticate_with_agent(session, &config.username).await?,

        "key" => {
            let passphrase = config.password.as_deref();
            // Unattended (#3877), an empty stored passphrase is no passphrase:
            // an encrypted key then fails fast instead of trying `""`.
            let unattended = super::unattended::is_unattended();
            let passphrase = if unattended {
                passphrase.filter(|p| !p.is_empty())
            } else {
                passphrase
            };
            match chosen_key_path(config) {
                Some(key_path) => {
                    authenticate_with_key_file(
                        session,
                        &config.username,
                        key_path,
                        passphrase,
                        unattended,
                    )
                    .await?
                }
                // A blank Key path: the default identity files, as `ssh`
                // tries them (#7899). An empty passphrase was never typed.
                None => {
                    super::default_identities::authenticate(
                        session,
                        &config.username,
                        &format!("{}@{}", config.username, config.host),
                        passphrase.filter(|p| !p.is_empty()),
                        ssh_dir,
                    )
                    .await?
                }
            }
        }

        _ => {
            // Default: password auth.
            let password = config.password.as_deref().unwrap_or("");
            // An unattended connect never asks for a missing password (#3877):
            // fail fast, typed, without sending an empty one.
            if password.is_empty() && super::unattended::is_unattended() {
                return Err(super::unattended::password_required(&config.host));
            }
            session
                .authenticate_password(&config.username, password)
                .await
                .map_err(|e| SessionError::SpawnFailed(format!("Password auth failed: {e}")))?
        }
    };

    match continuation_after(&config.auth_method, &primary) {
        Continuation::Done => Ok(()),
        Continuation::KeyboardInteractive(mode) => {
            run_keyboard_interactive(session, &ki, mode, prompter).await
        }
        // Genuine credential rejection (wrong password/passphrase or refused
        // key). Surface the typed, locale-independent discriminant so the
        // frontend can gate the destructive stored-credential discard on the
        // machine-stable signal rather than on English message text.
        // A transport/protocol error *during* the auth exchange is a different
        // failure and keeps its `SpawnFailed` mapping above. A refused key and
        // a method the server does not offer carry their cause (#8841, #8842).
        Continuation::Rejected(None) => Err(SessionError::AuthFailed),
        Continuation::Rejected(Some(failure)) => Err(SessionError::SshAuthFailed(failure)),
    }
}

/// Sign in with the private key the user chose at `key_path_str`.
async fn authenticate_with_key_file<H: russh::client::Handler>(
    session: &mut russh::client::Handle<H>,
    username: &str,
    key_path_str: &str,
    passphrase: Option<&str>,
    unattended: bool,
) -> Result<russh::client::AuthResult, SessionError> {
    let key_path = PathBuf::from(expand_config_value(key_path_str));

    // A decrypt failure is a typed credential rejection (#5184).
    let key_pair =
        super::key_load::load_private_key(&key_path, key_path_str, passphrase, unattended)?;

    // For RSA keys, negotiate the strongest hash the server accepts
    // (rsa-sha2-512/256); the choice is ignored for ed25519/ecdsa keys.
    let hash_alg = session
        .best_supported_rsa_hash()
        .await
        .map_err(|e| SessionError::SpawnFailed(format!("Key auth failed: {e}")))?
        .flatten();

    session
        .authenticate_publickey(
            username,
            russh::keys::PrivateKeyWithHashAlg::new(Arc::new(key_pair), hash_alg),
        )
        .await
        .map_err(|e| SessionError::SpawnFailed(format!("Key auth failed: {e}")))
}

/// The saved secret keyboard-interactive may auto-answer with (#7753).
///
/// Only an account password qualifies. In `key` mode the saved secret is the
/// private key's passphrase, a local secret no server may ever see; in `agent`
/// mode a saved value is not the account password either. For both, a
/// second-factor question (even a "Password:" one) goes to the user, or fails
/// an unattended connect with `InteractionRequired`. Jump hops authenticate
/// through the same flow, so the rule covers them too.
fn ki_saved_password(config: &SshConfig) -> Option<&str> {
    match config.auth_method.as_str() {
        "key" | "agent" => None,
        _ => config.password.as_deref().filter(|p| !p.is_empty()),
    }
}

/// What to do after the primary auth method returned `result`.
#[derive(Debug, PartialEq, Eq)]
enum Continuation {
    /// Authenticated.
    Done,
    /// Continue with keyboard-interactive in the given mode (#3371).
    KeyboardInteractive(KiMode),
    /// Credentials rejected, with the cause when the server's answer shows
    /// it (#8841, #8842).
    Rejected(Option<SshAuthFailure>),
}

/// Decide whether a primary-method result is final or should continue with
/// keyboard-interactive (#3371).
///
/// - Success → done.
/// - Partial success with keyboard-interactive remaining → second factor.
/// - A refused `password` while the server offers keyboard-interactive →
///   password fallback (PAM / `PasswordAuthentication no`).
/// - Anything else (e.g. a refused key without partial success) → rejected, as
///   before: a key-configured connection never turns into a surprise prompt.
///   The rejection names its cause from the server's remaining methods (see
///   [`rejection_cause`]).
fn continuation_after(auth_method: &str, result: &russh::client::AuthResult) -> Continuation {
    match result {
        russh::client::AuthResult::Success => Continuation::Done,
        russh::client::AuthResult::Failure {
            remaining_methods,
            partial_success,
        } => {
            if !offers_keyboard_interactive(remaining_methods) {
                Continuation::Rejected(rejection_cause(
                    auth_method,
                    remaining_methods,
                    *partial_success,
                ))
            } else if *partial_success {
                Continuation::KeyboardInteractive(KiMode::SecondFactor)
            } else if auth_method != "key" && auth_method != "agent" {
                Continuation::KeyboardInteractive(KiMode::PasswordFallback)
            } else {
                Continuation::Rejected(rejection_cause(auth_method, remaining_methods, false))
            }
        }
    }
}

/// The cause of a refused primary method, read from the methods the server
/// still accepts (its last `USERAUTH_FAILURE`, #8841, #8842):
///
/// - the method itself is not among them → the server does not accept it at
///   all ([`MethodNotOffered`](SshAuthFailureReason::MethodNotOffered)), so no
///   secret for it can work;
/// - a `key` connection whose method is still offered → the server refused
///   this key ([`KeyRefused`](SshAuthFailureReason::KeyRefused)), so its
///   passphrase was right;
/// - anything else (a wrong password, a partial success, an empty list) →
///   `None`, the plain rejection the frontend already handles.
fn rejection_cause(
    auth_method: &str,
    remaining: &russh::MethodSet,
    partial_success: bool,
) -> Option<SshAuthFailure> {
    if partial_success || remaining.is_empty() {
        return None;
    }
    let configured = match auth_method {
        "key" | "agent" => russh::MethodKind::PublicKey,
        AUTH_METHOD_KEYBOARD_INTERACTIVE => return None,
        _ => russh::MethodKind::Password,
    };
    let accepted_methods = remaining
        .iter()
        .filter(|kind| **kind != russh::MethodKind::None)
        .map(|kind| <&str>::from(kind).to_string())
        .collect::<Vec<_>>();
    let reason = if !remaining.contains(&configured) {
        SshAuthFailureReason::MethodNotOffered
    } else if auth_method == "key" {
        SshAuthFailureReason::KeyRefused
    } else {
        return None;
    };
    Some(SshAuthFailure {
        reason,
        accepted_methods,
    })
}

/// Try each identity offered by the SSH agent until one succeeds (Unix).
#[cfg(unix)]
async fn authenticate_with_agent<H: russh::client::Handler>(
    session: &mut russh::client::Handle<H>,
    username: &str,
) -> Result<russh::client::AuthResult, SessionError> {
    let agent = russh::keys::agent::client::AgentClient::connect_env()
        .await
        .map_err(|e| {
            SessionError::classified(
                ConnectFailureKind::AgentAuthFailed,
                format!("SSH agent connect failed: {e}"),
            )
        })?;
    authenticate_with_agent_client(session, username, agent).await
}

/// Try each identity offered by the SSH agent until one succeeds (Windows OpenSSH named pipe).
#[cfg(windows)]
async fn authenticate_with_agent<H: russh::client::Handler>(
    session: &mut russh::client::Handle<H>,
    username: &str,
) -> Result<russh::client::AuthResult, SessionError> {
    let agent =
        russh::keys::agent::client::AgentClient::connect_named_pipe(r"\\.\pipe\openssh-ssh-agent")
            .await
            .map_err(|e| {
                SessionError::classified(
                    ConnectFailureKind::AgentAuthFailed,
                    format!("SSH agent connect failed: {e}"),
                )
            })?;
    authenticate_with_agent_client(session, username, agent).await
}

/// Drive public-key authentication using the keys held by a connected SSH agent.
///
/// `russh` 0.61 drives agent auth through [`authenticate_publickey_with`], which
/// signs each challenge via the agent (which implements `Signer`). Certificate
/// identities are skipped — termiHub only authenticates with plain public keys.
#[cfg(any(unix, windows))]
async fn authenticate_with_agent_client<H, S>(
    session: &mut russh::client::Handle<H>,
    username: &str,
    mut agent: russh::keys::agent::client::AgentClient<S>,
) -> Result<russh::client::AuthResult, SessionError>
where
    H: russh::client::Handler,
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let identities = agent.request_identities().await.map_err(|e| {
        SessionError::classified(
            ConnectFailureKind::AgentAuthFailed,
            format!("SSH agent list keys failed: {e}"),
        )
    })?;
    let public_keys = usable_agent_keys(identities)?;

    // Negotiate the RSA hash once; ignored for ed25519/ecdsa agent keys.
    let hash_alg = session
        .best_supported_rsa_hash()
        .await
        .map_err(|e| {
            SessionError::classified(
                ConnectFailureKind::AgentAuthFailed,
                format!("Agent auth failed: {e}"),
            )
        })?
        .flatten();

    let mut last = russh::client::AuthResult::Failure {
        remaining_methods: russh::MethodSet::empty(),
        partial_success: false,
    };
    for public_key in public_keys {
        let result = session
            .authenticate_publickey_with(username, public_key, hash_alg, &mut agent)
            .await
            .map_err(|e| {
                SessionError::classified(
                    ConnectFailureKind::AgentAuthFailed,
                    format!("Agent auth failed: {e}"),
                )
            })?;
        // Stop on success, and on a partial success: the key was accepted and
        // the server now wants a second factor (#3371).
        if matches!(
            result,
            russh::client::AuthResult::Success
                | russh::client::AuthResult::Failure {
                    partial_success: true,
                    ..
                }
        ) {
            return Ok(result);
        }
        last = result;
    }
    Ok(last)
}

/// The plain public keys an SSH agent offered, in its order.
///
/// An agent that offers none (running but empty, e.g. the Windows `ssh-agent`
/// service before `ssh-add`) is an agent failure, not a credential rejection:
/// nothing was ever tried against the server, so "check the username,
/// password, or key" would point the user the wrong way (#5606).
/// Certificate identities are skipped, as before.
#[cfg(any(unix, windows))]
fn usable_agent_keys(
    identities: Vec<russh::keys::agent::AgentIdentity>,
) -> Result<Vec<russh::keys::PublicKey>, SessionError> {
    use russh::keys::agent::AgentIdentity;

    let keys: Vec<_> = identities
        .into_iter()
        .filter_map(|identity| match identity {
            AgentIdentity::PublicKey { key, .. } => Some(key),
            _ => None,
        })
        .collect();
    if keys.is_empty() {
        return Err(SessionError::classified(
            ConnectFailureKind::AgentAuthFailed,
            "The SSH agent holds no keys. Add one with ssh-add.",
        ));
    }
    Ok(keys)
}

/// SSH agent authentication is not supported on this platform.
#[cfg(not(any(unix, windows)))]
async fn authenticate_with_agent<H: russh::client::Handler>(
    _session: &mut russh::client::Handle<H>,
    _username: &str,
) -> Result<russh::client::AuthResult, SessionError> {
    Err(SessionError::SpawnFailed(
        "SSH agent authentication is not supported on this platform".to_string(),
    ))
}

/// Check whether the SSH agent is running or stopped.
///
/// - **Windows**: tries to open the `openssh-ssh-agent` named pipe.
/// - **Unix**: checks if `SSH_AUTH_SOCK` is set and the socket file exists.
///
/// Returns `"running"` or `"stopped"`.
pub fn check_ssh_agent_status() -> String {
    #[cfg(target_os = "windows")]
    {
        use std::fs::OpenOptions;
        let pipe_path = r"\\.\pipe\openssh-ssh-agent";
        match OpenOptions::new().read(true).open(pipe_path) {
            Ok(_) => "running".to_string(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => "stopped".to_string(),
            Err(_) => "running".to_string(),
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        agent_status_for_sock(std::env::var_os("SSH_AUTH_SOCK"))
    }
}

/// Resolve the agent status from an explicit `SSH_AUTH_SOCK` value (Unix).
///
/// The env-reading core of [`check_ssh_agent_status`]: an unset/empty path is
/// `"stopped"`, a path that exists is `"running"`, and a dangling path is
/// `"stopped"`. Keeping the env read out of this function lets tests exercise
/// each case by value, without mutating the process-global `SSH_AUTH_SOCK` and
/// racing other parallel tests (#2127).
#[cfg(not(target_os = "windows"))]
fn agent_status_for_sock(sock: Option<std::ffi::OsString>) -> String {
    use std::path::Path;
    match sock {
        Some(sock_path) if !sock_path.is_empty() => {
            if Path::new(&sock_path).exists() {
                "running".to_string()
            } else {
                "stopped".to_string()
            }
        }
        _ => "stopped".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    /// Spawn a TCP listener that accepts one connection but never speaks SSH,
    /// so the handshake hangs. Returns the bound port.
    async fn spawn_silent_ssh_server() -> u16 {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let port = listener.local_addr().expect("local_addr").port();
        tokio::spawn(async move {
            // Accept and hold the connection open without sending a banner.
            if let Ok((stream, _)) = listener.accept().await {
                tokio::time::sleep(Duration::from_secs(30)).await;
                drop(stream);
            }
        });
        port
    }

    fn silent_config(port: u16, connect_timeout_secs: u64) -> SshConfig {
        SshConfig {
            host: "127.0.0.1".to_string(),
            port,
            username: "tester".to_string(),
            auth_method: "password".to_string(),
            connect_timeout_secs: Some(connect_timeout_secs),
            ..SshConfig::default()
        }
    }

    /// The handshake against a server that never sends a banner must fail within
    /// the configured connect timeout rather than hanging (#841).
    #[tokio::test]
    async fn connect_times_out_on_silent_server() {
        let port = spawn_silent_ssh_server().await;
        let config = silent_config(port, 1);

        let start = Instant::now();
        let result = connect_and_authenticate(&config).await;
        let elapsed = start.elapsed();

        let err = match result {
            Ok(_) => panic!("connect should time out"),
            Err(e) => e,
        };
        assert!(
            err.to_string().contains("timed out"),
            "unexpected error: {err}"
        );
        assert!(
            elapsed < Duration::from_secs(5),
            "timeout took too long: {elapsed:?}"
        );
    }

    /// Cancelling the token mid-handshake aborts the connect promptly, well
    /// before the (long) connect timeout would fire (#841).
    #[tokio::test]
    async fn connect_aborts_when_token_cancelled() {
        let port = spawn_silent_ssh_server().await;
        let config = silent_config(port, 30);

        let token = CancellationToken::new();
        let cancel_handle = token.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(100)).await;
            cancel_handle.cancel();
        });

        let start = Instant::now();
        let result = connect_and_authenticate_cancellable(&config, Some(token)).await;
        let elapsed = start.elapsed();

        let err = match result {
            Ok(_) => panic!("connect should be cancelled"),
            Err(e) => e,
        };
        assert!(
            err.to_string().contains("cancelled"),
            "unexpected error: {err}"
        );
        assert!(
            elapsed < Duration::from_secs(2),
            "cancellation took too long: {elapsed:?}"
        );
    }

    // ── keyboard-interactive continuation (#3371) ─────────────────────

    use crate::backends::ssh::ki_test_server::{
        connect as ki_connect, PasswordPolicy, Round, Script, ScriptedPrompter,
    };

    fn failure(methods: &[russh::MethodKind], partial: bool) -> russh::client::AuthResult {
        russh::client::AuthResult::Failure {
            remaining_methods: russh::MethodSet::from(methods),
            partial_success: partial,
        }
    }

    #[test]
    fn continuation_decisions() {
        use russh::MethodKind::{KeyboardInteractive as Ki, Password, PublicKey};
        use SshAuthFailureReason::KeyRefused;
        assert_eq!(
            continuation_after("password", &russh::client::AuthResult::Success),
            Continuation::Done
        );
        // Second factor after any primary method.
        for method in ["key", "agent", "password"] {
            assert_eq!(
                continuation_after(method, &failure(&[Ki], true)),
                Continuation::KeyboardInteractive(KiMode::SecondFactor),
                "{method}"
            );
        }
        // Refused password with keyboard-interactive offered → fallback.
        assert_eq!(
            continuation_after("password", &failure(&[Password, Ki], false)),
            Continuation::KeyboardInteractive(KiMode::PasswordFallback)
        );
        // A refused key never turns into a surprise prompt; it says the
        // server refused the key, so no passphrase is asked again (#8841).
        assert_eq!(
            continuation_after("key", &failure(&[PublicKey, Ki], false)),
            Continuation::Rejected(Some(cause(
                KeyRefused,
                &["publickey", "keyboard-interactive"]
            )))
        );
        // An agent's keys refused: nothing to re-enter, no cause claimed.
        assert_eq!(
            continuation_after("agent", &failure(&[PublicKey, Ki], false)),
            Continuation::Rejected(None)
        );
        // A wrong password on a server that accepts passwords: the plain
        // rejection, which asks for the password again.
        assert_eq!(
            continuation_after("password", &failure(&[Password], false)),
            Continuation::Rejected(None)
        );
    }

    fn cause(reason: SshAuthFailureReason, methods: &[&str]) -> SshAuthFailure {
        SshAuthFailure {
            reason,
            accepted_methods: methods.iter().map(|m| (*m).to_string()).collect(),
        }
    }

    /// A server that does not accept the configured method names what it
    /// accepts, so the frontend never asks for the same secret again (#8842).
    #[test]
    fn a_method_the_server_does_not_offer_names_the_accepted_ones() {
        use russh::MethodKind::{Password, PublicKey};
        use SshAuthFailureReason::MethodNotOffered;
        // Password connection to a publickey-only server.
        assert_eq!(
            continuation_after("password", &failure(&[PublicKey], false)),
            Continuation::Rejected(Some(cause(MethodNotOffered, &["publickey"])))
        );
        // Key connection to a password-only server.
        assert_eq!(
            continuation_after("key", &failure(&[Password], false)),
            Continuation::Rejected(Some(cause(MethodNotOffered, &["password"])))
        );
        // Agent connection to a password-only server.
        assert_eq!(
            continuation_after("agent", &failure(&[Password], false)),
            Continuation::Rejected(Some(cause(MethodNotOffered, &["password"])))
        );
        // No list (an empty agent's placeholder answer): no claim.
        assert_eq!(
            continuation_after("key", &failure(&[], false)),
            Continuation::Rejected(None)
        );
        // A partial success that needs a factor termiHub cannot answer: no claim.
        assert_eq!(
            continuation_after("key", &failure(&[Password], true)),
            Continuation::Rejected(None)
        );
    }

    fn ki_config(auth_method: &str, password: Option<&str>) -> SshConfig {
        SshConfig {
            host: "bastion.test".to_string(),
            port: 22,
            username: "alice".to_string(),
            auth_method: auth_method.to_string(),
            password: password.map(str::to_string),
            ..SshConfig::default()
        }
    }

    /// `PasswordAuthentication no` + PAM: the refused password falls back to
    /// keyboard-interactive, the password prompt is auto-answered, and the OTP
    /// is asked of the user.
    #[tokio::test]
    async fn password_falls_back_to_keyboard_interactive_with_otp() {
        let (mut session, observed) = ki_connect(Script {
            rounds: vec![
                Round::new(vec![("Password: ", false)], vec!["hunter2"]),
                Round::new(vec![("Verification code: ", false)], vec!["314159"]),
            ],
            password: PasswordPolicy::Disabled,
        })
        .await;
        let prompter = ScriptedPrompter::new(vec![Some(vec!["314159"])]);

        authenticate_with_prompter(
            &mut session,
            &ki_config("password", Some("hunter2")),
            Some(&prompter),
        )
        .await
        .expect("authenticated");
        assert_eq!(prompter.seen().len(), 1, "only the OTP is prompted");
        assert_eq!(observed.lock().unwrap().responses.len(), 2);
    }

    /// [`PasswordPolicy::FirstFactor`] with a correct OTP: the in-process server
    /// cannot send a real partial success (russh clears the flag), so the client
    /// sees "password refused, keyboard-interactive offered" and completes the
    /// login through the password-fallback path, prompting only for the OTP.
    ///
    /// The genuine partial-success → [`KiMode::SecondFactor`] path is covered
    /// live against OpenSSH by `crates/core/tests/ssh_mfa.rs` (#3384).
    #[tokio::test]
    async fn first_factor_policy_completes_via_password_fallback_with_otp() {
        let (mut session, _observed) = ki_connect(Script {
            rounds: vec![Round::new(
                vec![("Verification code: ", false)],
                vec!["271828"],
            )],
            password: PasswordPolicy::FirstFactor("hunter2"),
        })
        .await;
        let prompter = ScriptedPrompter::new(vec![Some(vec!["271828"])]);

        authenticate_with_prompter(
            &mut session,
            &ki_config("password", Some("hunter2")),
            Some(&prompter),
        )
        .await
        .expect("authenticated");
        let seen = prompter.seen();
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].prompts[0].prompt, "Verification code: ");
    }

    /// `AuthenticationMethods password,keyboard-interactive` with a mistyped OTP.
    ///
    /// The accepted password is a partial success, so the exchange runs in
    /// [`KiMode::SecondFactor`] and the wrong code is the typed
    /// `SecondFactorFailed` — the saved password survives. Since russh 0.64
    /// (#773) the in-process server reports that partial success like a real
    /// sshd (0.61 cleared it, #5498); end to end against OpenSSH this is
    /// `crates/core/tests/ssh_mfa.rs` (#3384).
    #[tokio::test]
    async fn wrong_otp_after_partial_password_success_is_second_factor_failed() {
        let (mut session, _observed) = ki_connect(Script {
            rounds: vec![Round::new(
                vec![("Verification code: ", false)],
                vec!["271828"],
            )],
            password: PasswordPolicy::FirstFactor("hunter2"),
        })
        .await;
        let prompter = ScriptedPrompter::new(vec![Some(vec!["000000"])]);

        let err = authenticate_with_prompter(
            &mut session,
            &ki_config("password", Some("hunter2")),
            Some(&prompter),
        )
        .await
        .expect_err("rejected");
        assert!(
            matches!(err, SessionError::SecondFactorFailed),
            "got {err:?}"
        );
    }

    /// The password is refused outright (no partial success) and only
    /// keyboard-interactive is offered; a wrong one-time code there is
    /// `AuthFailed`: nothing proves the saved password was accepted, so the
    /// typed OTP rejection conservatively does not claim a second factor.
    #[tokio::test]
    async fn wrong_otp_without_accepted_password_evidence_stays_auth_failed() {
        let (mut session, _observed) = ki_connect(Script {
            rounds: vec![Round::new(
                vec![("Verification code: ", false)],
                vec!["271828"],
            )],
            password: PasswordPolicy::Disabled,
        })
        .await;
        let prompter = ScriptedPrompter::new(vec![Some(vec!["000000"])]);

        let err = authenticate_with_prompter(
            &mut session,
            &ki_config("password", Some("hunter2")),
            Some(&prompter),
        )
        .await
        .expect_err("rejected");
        assert!(matches!(err, SessionError::AuthFailed), "got {err:?}");
    }

    /// PAM password fallback: the saved password is auto-answered and accepted,
    /// then the user mistypes the OTP → `SecondFactorFailed`, so the saved
    /// password survives (#3376).
    #[tokio::test]
    async fn password_fallback_wrong_otp_is_second_factor_failed() {
        let (mut session, _observed) = ki_connect(Script {
            rounds: vec![
                Round::new(vec![("Password: ", false)], vec!["hunter2"]),
                Round::new(vec![("Verification code: ", false)], vec!["314159"]),
            ],
            password: PasswordPolicy::Disabled,
        })
        .await;
        let prompter = ScriptedPrompter::new(vec![Some(vec!["000000"])]);

        let err = authenticate_with_prompter(
            &mut session,
            &ki_config("password", Some("hunter2")),
            Some(&prompter),
        )
        .await
        .expect_err("rejected");
        assert!(
            matches!(err, SessionError::SecondFactorFailed),
            "got {err:?}"
        );
    }

    /// PAM password fallback with a stale saved password: the auto-answered
    /// password round is rejected → the typed `AuthFailed` (discard allowed).
    #[tokio::test]
    async fn password_fallback_wrong_saved_password_is_auth_failed() {
        let (mut session, _observed) = ki_connect(Script {
            rounds: vec![
                Round::new(vec![("Password: ", false)], vec!["hunter2"]),
                Round::new(vec![("Verification code: ", false)], vec!["314159"]),
            ],
            password: PasswordPolicy::Disabled,
        })
        .await;
        let prompter = ScriptedPrompter::new(vec![]);

        let err = authenticate_with_prompter(
            &mut session,
            &ki_config("password", Some("stale")),
            Some(&prompter),
        )
        .await
        .expect_err("rejected");
        assert!(matches!(err, SessionError::AuthFailed), "got {err:?}");
        assert!(prompter.seen().is_empty());
    }

    /// The explicit `keyboard-interactive` method skips the password method
    /// entirely and prompts; cancelling is a typed cancel.
    #[tokio::test]
    async fn explicit_method_prompts_and_cancel_is_typed() {
        let (mut session, _observed) = ki_connect(Script {
            rounds: vec![Round::new(vec![("Verification code: ", false)], vec!["1"])],
            password: PasswordPolicy::Disabled,
        })
        .await;
        let prompter = ScriptedPrompter::new(vec![None]);

        let err = authenticate_with_prompter(
            &mut session,
            &ki_config(AUTH_METHOD_KEYBOARD_INTERACTIVE, None),
            Some(&prompter),
        )
        .await
        .expect_err("cancelled");
        assert!(matches!(err, SessionError::AuthCancelled), "got {err:?}");
        assert_eq!(prompter.seen().len(), 1);
    }

    /// An agent that is reachable but holds no key fails as an agent problem
    /// naming the agent, not as a credential rejection (#5606).
    #[cfg(any(unix, windows))]
    #[test]
    fn empty_agent_is_an_agent_failure_not_a_rejection() {
        let err = usable_agent_keys(Vec::new()).expect_err("no keys");
        assert_eq!(
            err.connect_failure_kind(),
            Some(ConnectFailureKind::AgentAuthFailed)
        );
        assert!(!matches!(err, SessionError::AuthFailed), "got {err:?}");
        let text = err.to_string();
        assert!(text.contains("SSH agent holds no keys"), "{text}");
        assert!(text.contains("ssh-add"), "{text}");
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn agent_public_keys_are_tried_in_the_agents_order() {
        use russh::keys::agent::AgentIdentity;
        use russh::keys::PublicKey;

        let key = PublicKey::from_openssh(
            "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILBvP9JJiAzsVGhVeydIdLU44iAIoHavZA7GwyoBQ8SZ a",
        )
        .expect("test key");
        let identities = vec![
            AgentIdentity::PublicKey {
                key: key.clone(),
                comment: "first".into(),
            },
            AgentIdentity::PublicKey {
                key: key.clone(),
                comment: "second".into(),
            },
        ];
        let keys = usable_agent_keys(identities).expect("usable keys");
        assert_eq!(keys, vec![key.clone(), key]);
    }

    #[test]
    fn check_ssh_agent_status_returns_valid_value() {
        let status = check_ssh_agent_status();
        assert!(
            status == "running" || status == "stopped",
            "unexpected status: {status}"
        );
    }

    /// The status seam maps each `SSH_AUTH_SOCK` shape to running/stopped by
    /// value, so these cases never touch the process-global env and cannot race
    /// sibling tests (#2127).
    #[cfg(not(target_os = "windows"))]
    #[test]
    fn agent_status_for_sock_maps_each_case() {
        // Unset and empty are both "stopped" — no live agent.
        assert_eq!(agent_status_for_sock(None), "stopped");
        assert_eq!(
            agent_status_for_sock(Some(std::ffi::OsString::new())),
            "stopped"
        );
        // A path that does not exist is a dangling socket — "stopped".
        assert_eq!(
            agent_status_for_sock(Some("/nonexistent/thub-2127-agent.sock".into())),
            "stopped"
        );
        // A path that exists reads as "running" (existence is all the check does).
        assert_eq!(
            agent_status_for_sock(Some(std::env::temp_dir().into_os_string())),
            "running"
        );
    }
}

#[cfg(test)]
#[path = "auth_unattended_tests.rs"]
pub(super) mod unattended_tests;

#[cfg(test)]
#[path = "auth_key_passphrase_tests.rs"]
mod key_passphrase_tests;

#[cfg(test)]
#[path = "auth_progress_tests.rs"]
mod progress_tests;

#[cfg(test)]
#[path = "auth_host_key_tests.rs"]
mod host_key_tests;

#[cfg(test)]
#[path = "auth_failure_cause_tests.rs"]
mod failure_cause_tests;
