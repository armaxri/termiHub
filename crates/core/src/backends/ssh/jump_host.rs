//! SSH jump host (`ProxyJump`) connection support.
//!
//! Establishes an authenticated SSH session on a target host that is only
//! reachable through one or more bastion hops, mirroring OpenSSH's `-J` /
//! `ProxyJump`. Each hop is connected in turn; the connection to hop N+1 (or the
//! final target) is tunnelled over a `direct-tcpip` channel opened on hop N's
//! session — the same primitive the SSH tunnel forwarders use.
//!
//! Gateway sessions are pooled and shared (see [`session_pool`](super::session_pool)):
//! multiple connections that reach their targets through the same bastion reuse a
//! single gateway `russh` session via [`connect_target_through_pooled_gateway`].

use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use tokio_util::sync::CancellationToken;

use crate::config::{JumpHostConfig, SshConfig, SshProxyConfig};
use crate::errors::{ConnectFailureKind, JumpHostFailure, SessionError};

use super::auth::{
    connect_and_authenticate_cancellable, connect_and_authenticate_cancellable_with_liveness,
    connect_and_authenticate_over_channel_with_liveness,
};
use super::handler::{ForwardedChannelRegistry, LivenessWatch, SshSession};
use super::host_key::HostKeyRole;
use super::prompt_clock::timeout_excluding_prompts;
use super::prompt_owner::with_prompt_host_role;
use super::session_pool::{shared_gateway_pool, PooledRef, SshGateway};

/// A reference-counted hold on a pooled, shared gateway session.
///
/// Returned by [`connect_target`] (and [`connect_target_through_pooled_gateway`])
/// for jump-host connections; keep it alive for the lifetime of the target
/// session it carries, and drop it afterwards to release the gateway back to the
/// pool.
pub type GatewayHold = PooledRef<Arc<SshGateway>>;

/// An authenticated SSH session on the target, reached through a jump-host chain.
///
/// The intermediate hop sessions are retained in [`intermediates`](Self::intermediates):
/// dropping them would tear down the `direct-tcpip` channels that carry the
/// target session, so the caller must keep this struct (or at least
/// `intermediates`) alive for the lifetime of [`session`](Self::session).
pub struct JumpHostConnection {
    /// Authenticated session on the final target host.
    pub session: SshSession,
    /// Forwarded-channel registry for the target session (X11 / remote forwards).
    pub registry: ForwardedChannelRegistry,
    /// Bastion / intermediate hop sessions kept alive to hold the chain open.
    pub intermediates: Vec<SshSession>,
}

/// The connect state of a single node on a jump-host path during a live probe.
///
/// Drives the per-hop status indicators in the **Show Connection Path** popover
/// (#962): each node starts implicitly *pending* (no event yet), flips to
/// [`Connecting`](HopStatus::Connecting) when the probe begins that step, then
/// resolves to [`Connected`](HopStatus::Connected) or [`Failed`](HopStatus::Failed).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HopStatus {
    /// The probe is currently establishing this node's connection.
    Connecting,
    /// This node was reached and authenticated successfully.
    Connected,
    /// This node could not be reached / authenticated.
    Failed,
}

/// A single per-hop status update emitted while probing a connection path.
///
/// `index` is the node's zero-based position along the path **excluding** the
/// local "You" origin: gateway hops come first (outermost → innermost), and the
/// final target is the last index (`index == total - 1`). `total` is the count of
/// such nodes (gateway hops + target), so the UI can map an update straight onto
/// the rendered chain. `message` carries the failure reason for
/// [`HopStatus::Failed`] and is empty otherwise.
#[derive(Debug, Clone)]
pub struct HopProgress {
    /// Zero-based node index along the path (gateway hops then target).
    pub index: usize,
    /// Total probed nodes (gateway hops + target).
    pub total: usize,
    /// Node host.
    pub host: String,
    /// Node port.
    pub port: u16,
    /// Current connect status of this node.
    pub status: HopStatus,
    /// Failure reason for [`HopStatus::Failed`]; empty otherwise.
    pub message: String,
}

/// Probe the full connection path to `target` — every jump-host hop in order and
/// then the target itself — reporting each node's live status through
/// `on_progress`, and tearing the probe connections down again when done.
///
/// This backs the **Show Connection Path** popover's live per-hop status (#962).
/// It reuses the same per-hop connect primitives as the real connect path
/// ([`connect_gateway_chain`] semantics: first hop direct, subsequent hops over
/// `direct-tcpip` channels, the target over the innermost gateway) so a probe
/// exercises the exact reachability/auth the eventual session would, but it does
/// **not** touch the shared gateway pool and drops everything on return — it is a
/// transient reachability check, not a session.
///
/// For each node the callback fires once with [`HopStatus::Connecting`] before the
/// attempt and once with the resolved [`HopStatus::Connected`] /
/// [`HopStatus::Failed`] after. On the first failure the probe stops and returns
/// the error; nodes past the failure get no event (the UI leaves them pending).
/// `cancel` aborts an in-flight probe promptly (see `run_hop_step`).
///
/// A direct (no jump host) target is a single-node path (`total == 1`).
pub async fn probe_connection_path(
    target: &SshConfig,
    cancel: Option<&CancellationToken>,
    on_progress: &mut (dyn FnMut(HopProgress) + Send),
) -> Result<(), SessionError> {
    let hops = &target.proxy_jump;
    let total = hops.len() + 1;

    // Walk the gateway chain, reporting each hop, keeping intermediate sessions
    // alive so the next hop's channel can be opened over the previous one.
    let mut current: Option<SshSession> = None;
    // Earlier hop sessions whose channels carry the chain; dropped at the end.
    let mut keep_alive: Vec<SshSession> = Vec::new();

    for (idx, hop) in hops.iter().enumerate() {
        let cfg = hop_config(hop, idx, target.proxy.as_ref());
        on_progress(HopProgress {
            index: idx,
            total,
            host: cfg.host.clone(),
            port: cfg.port,
            status: HopStatus::Connecting,
            message: String::new(),
        });

        let label = JumpHostFailure::hop_label(idx, &cfg.host, cfg.port);
        let result = match current.take() {
            // First hop: direct TCP connect + auth, bounded by its timeout/cancel.
            None => run_hop_step(&label, cfg.connect_timeout(), cancel, async {
                with_prompt_host_role(
                    hop_role(idx, hops.len()),
                    connect_and_authenticate_cancellable(&cfg, cancel.cloned()),
                )
                .await
            })
            .await
            .map(|(session, _registry)| session),
            // Subsequent hops: tunnel over the preceding hop's session.
            Some(prev) => {
                let res = with_prompt_host_role(
                    hop_role(idx, hops.len()),
                    connect_hop_over_channel(&prev, &cfg, &label, cancel),
                )
                .await
                .map(|(session, _registry)| session);
                keep_alive.push(prev);
                res
            }
        };

        match result {
            Ok(session) => {
                on_progress(HopProgress {
                    index: idx,
                    total,
                    host: cfg.host.clone(),
                    port: cfg.port,
                    status: HopStatus::Connected,
                    message: String::new(),
                });
                current = Some(session);
            }
            Err(e) => {
                on_progress(HopProgress {
                    index: idx,
                    total,
                    host: cfg.host.clone(),
                    port: cfg.port,
                    status: HopStatus::Failed,
                    message: e.to_string(),
                });
                return Err(e);
            }
        }
    }

    // Final node: the target itself (direct when there were no hops, otherwise
    // reached over the innermost gateway session).
    let target_index = total - 1;
    on_progress(HopProgress {
        index: target_index,
        total,
        host: target.host.clone(),
        port: target.port,
        status: HopStatus::Connecting,
        message: String::new(),
    });

    let target_result = match current.take() {
        None => connect_and_authenticate_cancellable(target, cancel.cloned())
            .await
            .map(|(session, _registry)| session),
        Some(gateway) => {
            let label = format!("target {}:{}", target.host, target.port);
            let res = with_prompt_host_role(
                target_role(hops.len()),
                connect_hop_over_channel(&gateway, target, &label, cancel),
            )
            .await
            .map(|(session, _registry)| session);
            keep_alive.push(gateway);
            res
        }
    };

    match target_result {
        Ok(_session) => {
            on_progress(HopProgress {
                index: target_index,
                total,
                host: target.host.clone(),
                port: target.port,
                status: HopStatus::Connected,
                message: String::new(),
            });
            Ok(())
        }
        Err(e) => {
            on_progress(HopProgress {
                index: target_index,
                total,
                host: target.host.clone(),
                port: target.port,
                status: HopStatus::Failed,
                message: e.to_string(),
            });
            Err(e)
        }
    }
    // `keep_alive`, `current`, and the target session drop here, tearing the probe
    // connections down — the probe leaves no lingering sessions.
}

/// Bound a single hop's connect step by a per-hop timeout and an optional
/// cancellation token, naming the hop in any failure.
///
/// The channel-based connect path (`channel_open_direct_tcpip` +
/// [`connect_and_authenticate_over_channel`]) has no timeout of its own, so a
/// hung or blackholed intermediate hop would otherwise block the whole chain
/// indefinitely (#938). Wrapping each hop step here gives OpenSSH-like per-hop
/// `ConnectTimeout` semantics and a clear "which hop hung" error. Cancelling the
/// token aborts a hung hop promptly instead of waiting out the timeout, mirroring
/// [`connect_and_authenticate_cancellable`](super::auth::connect_and_authenticate_cancellable).
/// The shell and tunnel connect paths thread a real token here (#952); the
/// non-pooled [`connect_through_jump_hosts`] helper passes `None`.
async fn run_hop_step<T, F>(
    hop_label: &str,
    timeout: Duration,
    cancel: Option<&CancellationToken>,
    step: F,
) -> Result<T, SessionError>
where
    F: Future<Output = Result<T, SessionError>>,
{
    let bounded = async {
        // Keyboard-interactive prompt time is excluded from the hop budget
        // (#3371), like the direct connect timeout.
        timeout_excluding_prompts(timeout, step)
            .await
            .map_err(|_| {
                SessionError::classified(
                    ConnectFailureKind::Timeout,
                    format!(
                        "Jump host {hop_label} timed out after {}s",
                        timeout.as_secs()
                    ),
                )
            })?
    };

    match cancel {
        Some(token) => {
            tokio::select! {
                biased;
                _ = token.cancelled() => Err(SessionError::SpawnFailed(format!(
                    "Jump host {hop_label} connection cancelled"
                ))),
                res = bounded => res,
            }
        }
        None => bounded.await,
    }
}

/// Reach `cfg` over a `direct-tcpip` channel opened on `current`, bounded by the
/// hop's per-hop timeout and `cancel` (see [`run_hop_step`]).
///
/// Shared by every channel-tunnelled step — each intermediate gateway hop and the
/// final target — which differ only in the config and the label.
async fn connect_hop_over_channel(
    current: &SshSession,
    cfg: &SshConfig,
    label: &str,
    cancel: Option<&CancellationToken>,
) -> Result<(SshSession, ForwardedChannelRegistry), SessionError> {
    let (session, registry, _liveness) =
        connect_hop_over_channel_with_liveness(current, cfg, label, cancel).await?;
    Ok((session, registry))
}

/// Like [`connect_hop_over_channel`], but also surfaces the target session's
/// native [`LivenessWatch`] (#1297). Used for the **final target** hop on the
/// tunnel path so its supervisor can observe session death; the intermediate
/// gateway hops use the plain variant (a hop's death surfaces through the target
/// session that rides over it).
async fn connect_hop_over_channel_with_liveness(
    current: &SshSession,
    cfg: &SshConfig,
    label: &str,
    cancel: Option<&CancellationToken>,
) -> Result<(SshSession, ForwardedChannelRegistry, LivenessWatch), SessionError> {
    run_hop_step(label, cfg.connect_timeout(), cancel, async {
        let channel = current
            .channel_open_direct_tcpip(&cfg.host, cfg.port as u32, "localhost", 0)
            .await
            .map_err(|e| {
                SessionError::SpawnFailed(format!("Jump host {label} channel failed: {e}"))
            })?;
        connect_and_authenticate_over_channel_with_liveness(cfg, channel).await
    })
    .await
}

/// Label a hop's connect failure with its hop (#8889: every hop, not only the
/// first), keeping the typed interactive-auth outcomes intact: a dismissed
/// keyboard-interactive prompt stays [`SessionError::AuthCancelled`] (a cancel,
/// not a failure — #3371) and a rejected one-time code stays
/// [`SessionError::SecondFactorFailed`] (so the UI says "verification code
/// rejected" — #3376). Every other failure becomes a hop-labelled
/// `SpawnFailed` — never the hop's `AuthFailed`, which would discard the
/// target's saved credential — and the label is what
/// [`JumpHostFailure::from_message`] reads. A failure already naming its hop (a
/// hop timeout or channel failure) is returned unchanged.
fn label_hop_error(e: SessionError, idx: usize, cfg: &SshConfig) -> SessionError {
    match e {
        SessionError::AuthCancelled | SessionError::SecondFactorFailed => e,
        other if JumpHostFailure::from_message(&other.to_string()).is_some() => other,
        other => {
            let message = format!(
                "{}: {other}",
                JumpHostFailure::label(idx, &cfg.host, cfg.port)
            );
            // Keep a typed connect-failure kind (a hop timeout, an SSH-agent
            // failure) so the UI can still pick its hint structurally.
            match other.connect_failure_kind() {
                Some(kind) => SessionError::classified(kind, message),
                None => SessionError::SpawnFailed(message),
            }
        }
    }
}

/// The connection config for hop `idx` of a chain: the hop's own settings, plus
/// — for the first hop only — the connection's outbound `proxy` (#4867). Later
/// hops ride the SSH channel of the hop before them, so a proxy never applies
/// to them.
fn hop_config(hop: &JumpHostConfig, idx: usize, proxy: Option<&SshProxyConfig>) -> SshConfig {
    let mut cfg = hop.to_ssh_config();
    if idx == 0 {
        cfg.proxy = proxy.cloned();
    }
    cfg
}

/// Stable pool key for a jump-host chain.
///
/// Two connections whose chains resolve to the same ordered hops share one
/// pooled gateway session. A hop is identified by its saved-connection id when
/// present, otherwise by its `user@host:port` (inline hops, which is what the
/// editor currently writes). The outbound proxy the first hop is dialled
/// through (#4867) is part of the key, so connections that reach the same
/// bastion through different proxies (or none) never share a gateway.
pub fn gateway_pool_key(hops: &[JumpHostConfig], proxy: Option<&SshProxyConfig>) -> String {
    let mut key = String::from("gateway");
    if let Some(p) = proxy {
        // Identity only — never the password.
        key.push_str(&format!(
            "|proxy:{}:{}@{}:{}",
            p.proxy_type.label(),
            p.username.as_deref().unwrap_or(""),
            p.host,
            p.port
        ));
    }
    for hop in hops {
        key.push('|');
        match hop.connection_id.as_deref() {
            Some(id) if !id.is_empty() => {
                key.push_str("id:");
                key.push_str(id);
            }
            _ => {
                key.push_str(&hop.username);
                key.push('@');
                key.push_str(&hop.host);
                key.push(':');
                key.push_str(&hop.port.to_string());
            }
        }
    }
    key
}

/// Connect the jump-host chain and return an authenticated session on the
/// innermost gateway hop, plus the outer-hop sessions kept alive to hold it.
///
/// Hops are ordered outermost → innermost (`ssh -J edge,bastion` ⇒
/// `[edge, bastion]`). The first hop is reached by a direct TCP connection —
/// dialled through `proxy` when the connection has an outbound proxy (#4867);
/// each subsequent hop is reached over a `direct-tcpip` channel opened on the
/// preceding hop's session.
///
/// Every hop is bounded by its [`SshConfig::connect_timeout`] — the hop's own
/// per-hop `connect_timeout_secs` override (#951), or the default when unset — and
/// a failure names the offending hop, so a hung intermediate hop fails within its
/// budget instead of hanging the whole chain (#938).
///
/// Returns an error if `hops` is empty.
pub async fn connect_gateway_chain(
    hops: &[JumpHostConfig],
    proxy: Option<&SshProxyConfig>,
    cancel: Option<&CancellationToken>,
) -> Result<SshGateway, SessionError> {
    let first = hops
        .first()
        .ok_or_else(|| SessionError::SpawnFailed("Jump host chain is empty".to_string()))?;

    // First hop: an ordinary direct TCP connection (through the outbound proxy
    // when one is set, #4867), bounded by its connect timeout (#841) and
    // abortable via `cancel` (#952). Label any failure.
    let first_cfg = hop_config(first, 0, proxy);
    let (mut current, mut registry) = with_prompt_host_role(
        hop_role(0, hops.len()),
        connect_and_authenticate_cancellable(&first_cfg, cancel.cloned()),
    )
    .await
    .map_err(|e| label_hop_error(e, 0, &first_cfg))?;
    let mut intermediate_sessions: Vec<SshSession> = Vec::new();

    // Each subsequent hop: open a direct-tcpip channel on the current session to
    // the next hop, then handshake/authenticate the next session over it — the
    // whole step bounded by the hop's timeout and `cancel`.
    for (idx, hop) in hops.iter().enumerate().skip(1) {
        let cfg = hop.to_ssh_config();
        let label = JumpHostFailure::hop_label(idx, &cfg.host, cfg.port);
        let (next, next_registry) = with_prompt_host_role(
            hop_role(idx, hops.len()),
            connect_hop_over_channel(&current, &cfg, &label, cancel),
        )
        .await
        .map_err(|e| label_hop_error(e, idx, &cfg))?;
        intermediate_sessions.push(current);
        current = next;
        registry = next_registry;
    }

    Ok(SshGateway {
        session: current,
        registry,
        intermediate_sessions,
    })
}

/// Open a `direct-tcpip` channel from `gateway` to `target` and authenticate the
/// target session over it, bounded by the target's connect timeout (#938) and
/// `cancel` (#952).
async fn open_target_over_gateway(
    gateway: &SshSession,
    target: &SshConfig,
    cancel: Option<&CancellationToken>,
) -> Result<(SshSession, ForwardedChannelRegistry), SessionError> {
    let (session, registry, _liveness) =
        open_target_over_gateway_with_liveness(gateway, target, cancel).await?;
    Ok((session, registry))
}

/// Like [`open_target_over_gateway`], but also surfaces the target session's
/// native [`LivenessWatch`] (#1297) for the jump-host tunnel path.
async fn open_target_over_gateway_with_liveness(
    gateway: &SshSession,
    target: &SshConfig,
    cancel: Option<&CancellationToken>,
) -> Result<(SshSession, ForwardedChannelRegistry, LivenessWatch), SessionError> {
    let label = format!("target {}:{}", target.host, target.port);
    with_prompt_host_role(
        target_role(target.proxy_jump.len()),
        connect_hop_over_channel_with_liveness(gateway, target, &label, cancel),
    )
    .await
}

/// Connect to `target` through its [`SshConfig::proxy_jump`] chain, reusing a
/// **pooled, shared** gateway session.
///
/// The gateway chain for `target.proxy_jump` is acquired from the process-wide
/// [`shared_gateway_pool`] — created once and shared (reference-counted) by every
/// connection that uses the same chain. A `direct-tcpip` channel is then opened
/// on the gateway to `target.host:target.port` and the target session is
/// authenticated over it.
///
/// The returned [`PooledRef`] holds the gateway reference: keep it alive for the
/// lifetime of the returned session and drop it (after the session ends) to
/// release the gateway back to the pool. `target.proxy_jump` must be non-empty.
///
/// `cancel` aborts an in-flight connect — both the (single-flight) gateway-chain
/// creation and the target handshake — promptly instead of waiting out the
/// per-hop timeouts (#952).
pub async fn connect_target_through_pooled_gateway(
    target: &SshConfig,
    cancel: Option<&CancellationToken>,
) -> Result<
    (
        SshSession,
        ForwardedChannelRegistry,
        PooledRef<Arc<SshGateway>>,
    ),
    SessionError,
> {
    let (session, registry, gateway, _liveness) =
        connect_target_through_pooled_gateway_with_liveness(target, cancel).await?;
    Ok((session, registry, gateway))
}

/// Like [`connect_target_through_pooled_gateway`], but also returns the target
/// session's native [`LivenessWatch`] (#1297) so a jump-host tunnel supervisor
/// can observe true session death without polling. Non-tunnel callers use the
/// plain variant, which drops the watch.
pub async fn connect_target_through_pooled_gateway_with_liveness(
    target: &SshConfig,
    cancel: Option<&CancellationToken>,
) -> Result<
    (
        SshSession,
        ForwardedChannelRegistry,
        PooledRef<Arc<SshGateway>>,
        LivenessWatch,
    ),
    SessionError,
> {
    let pool = shared_gateway_pool();
    let key = gateway_pool_key(&target.proxy_jump, target.proxy.as_ref());

    let gateway = pool
        .get_or_create_live(
            &key,
            // Don't reuse a pooled gateway whose chain has dropped — a closed
            // innermost or intermediate session can no longer carry a
            // direct-tcpip channel to the target. Evict it and redial (#1315).
            |gw| !gw.session.is_closed() && gw.intermediate_sessions.iter().all(|s| !s.is_closed()),
            || async {
                connect_gateway_chain(&target.proxy_jump, target.proxy.as_ref(), cancel)
                    .await
                    .map(Arc::new)
            },
        )
        .await?;

    let (session, registry, liveness) =
        open_target_over_gateway_with_liveness(&gateway.session, target, cancel).await?;
    Ok((session, registry, gateway, liveness))
}

/// Connect to `target`, honoring its [`SshConfig::proxy_jump`] chain.
///
/// When `proxy_jump` is empty this is a plain `connect_and_authenticate`; when
/// it is non-empty the target is reached through its **pooled, shared** gateway
/// (see [`connect_target_through_pooled_gateway`]) and a [`GatewayHold`] is
/// returned to keep that gateway alive for the session's lifetime (`None` for a
/// direct connection).
///
/// This is the single entry point every SSH provider — the shell connector, the
/// SFTP file browser, and monitoring — uses so they all reach a jump-host target
/// through the bastion instead of attempting a (failing) direct connection
/// (#939), sharing one gateway session across the connection's providers.
///
/// `cancel`, when supplied, aborts an in-flight connect (direct handshake or each
/// jump-host hop) promptly instead of waiting out the connect timeout — used to
/// cancel a still-connecting shell session (#952). Providers that have no
/// cancellation signal (SFTP, monitoring) pass `None`.
pub async fn connect_target(
    target: &SshConfig,
    cancel: Option<&CancellationToken>,
) -> Result<(SshSession, ForwardedChannelRegistry, Option<GatewayHold>), SessionError> {
    let (session, registry, gateway, _liveness) =
        connect_target_with_liveness(target, cancel).await?;
    Ok((session, registry, gateway))
}

/// Like [`connect_target`], but also returns the target session's
/// [`LivenessWatch`], which carries the server's SSH identification line
/// (#5134): the shell connector reads it to tell a Win32-OpenSSH host.
pub async fn connect_target_with_liveness(
    target: &SshConfig,
    cancel: Option<&CancellationToken>,
) -> Result<
    (
        SshSession,
        ForwardedChannelRegistry,
        Option<GatewayHold>,
        LivenessWatch,
    ),
    SessionError,
> {
    if target.proxy_jump.is_empty() {
        let (session, registry, liveness) =
            connect_and_authenticate_cancellable_with_liveness(target, cancel.cloned()).await?;
        Ok((session, registry, None, liveness))
    } else {
        let (session, registry, gateway, liveness) =
            connect_target_through_pooled_gateway_with_liveness(target, cancel).await?;
        Ok((session, registry, Some(gateway), liveness))
    }
}

/// Connect to `target` through its [`SshConfig::proxy_jump`] chain with a
/// **dedicated** (non-pooled) gateway chain.
///
/// Used where session sharing is not applicable (e.g. one-off, non-pooled
/// callers and the `SSH-JUMP-01` integration test). For the terminal and tunnel
/// connect paths prefer [`connect_target_through_pooled_gateway`].
pub async fn connect_through_jump_hosts(
    target: &SshConfig,
) -> Result<JumpHostConnection, SessionError> {
    let SshGateway {
        session: gateway,
        registry: _gateway_registry,
        mut intermediate_sessions,
    } = connect_gateway_chain(&target.proxy_jump, target.proxy.as_ref(), None).await?;

    let (session, registry) = open_target_over_gateway(&gateway, target, None).await?;

    // Retain the innermost gateway alongside the outer hops: dropping any of them
    // would close the direct-tcpip channels carrying the target session.
    intermediate_sessions.push(gateway);

    Ok(JumpHostConnection {
        session,
        registry,
        intermediates: intermediate_sessions,
    })
}

/// The trust-prompt role of hop `idx` (0-based) of a chain of `count` jump
/// hosts (#6968): 1-based, so the prompt reads "jump host 1 of 2".
fn hop_role(idx: usize, count: usize) -> Option<HostKeyRole> {
    Some(HostKeyRole::JumpHost {
        index: idx + 1,
        count,
    })
}

/// The trust-prompt role of the target reached through `hops` jump hosts
/// (#6968); `None` for a direct connect, whose prompt needs no role.
fn target_role(hops: usize) -> Option<HostKeyRole> {
    (hops > 0).then_some(HostKeyRole::Target { hops })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    fn hop(host: &str, port: u16, user: &str) -> JumpHostConfig {
        JumpHostConfig {
            host: host.to_string(),
            port,
            username: user.to_string(),
            auth_method: "agent".to_string(),
            ..JumpHostConfig::default()
        }
    }

    /// A first-hop failure is hop-labelled, but the typed interactive-auth
    /// outcomes survive so the UI neither shows a cancel as a failure (#3371)
    /// nor a mistyped one-time code as a credential rejection (#3376).
    #[test]
    fn first_hop_error_keeps_typed_interactive_auth_outcomes() {
        let cfg = hop("bastion", 2200, "u").to_ssh_config();
        assert!(matches!(
            label_hop_error(SessionError::SecondFactorFailed, 0, &cfg),
            SessionError::SecondFactorFailed
        ));
        assert!(matches!(
            label_hop_error(SessionError::AuthCancelled, 0, &cfg),
            SessionError::AuthCancelled
        ));
        let labelled = label_hop_error(SessionError::AuthFailed, 0, &cfg);
        assert!(
            matches!(&labelled, SessionError::SpawnFailed(m)
                if m == "Jump host hop 1 (bastion:2200): Authentication failed"),
            "got {labelled:?}"
        );
    }

    /// A first-hop failure with a typed connect-failure kind keeps that kind
    /// through the hop label.
    #[test]
    fn first_hop_error_keeps_connect_failure_kind() {
        let cfg = hop("bastion", 2200, "u").to_ssh_config();
        let labelled = label_hop_error(
            SessionError::classified(ConnectFailureKind::AgentAuthFailed, "Agent auth failed: x"),
            0,
            &cfg,
        );
        assert_eq!(
            labelled.connect_failure_kind(),
            Some(ConnectFailureKind::AgentAuthFailed)
        );
        assert!(labelled.to_string().contains("hop 1 (bastion:2200)"));
    }

    /// A failure at any hop names that hop structurally (#8889): a refused
    /// second hop keeps its `refused` kind and reads back as hop index 1, so
    /// the editor points at that hop's port, not the target's.
    #[test]
    fn later_hop_error_names_its_hop_index() {
        let cfg = hop("inner", 2222, "u").to_ssh_config();
        let labelled = label_hop_error(
            SessionError::classified(ConnectFailureKind::Refused, "Connection refused"),
            1,
            &cfg,
        );
        assert_eq!(
            labelled.connect_failure_kind(),
            Some(ConnectFailureKind::Refused)
        );
        let failure = JumpHostFailure::from_message(&labelled.user_message())
            .expect("a hop failure names its hop");
        assert_eq!(failure.hop, 1);
        assert_eq!(failure.host, "inner");
        assert_eq!(failure.port, 2222);
        assert!(!failure.auth_rejected);
    }

    /// A hop's rejected sign-in is never the target's `AuthFailed` (that
    /// would discard the target's saved credential), but it says it was one.
    #[test]
    fn hop_auth_failure_is_named_without_becoming_the_targets() {
        let cfg = hop("bastion", 22, "u").to_ssh_config();
        let labelled = label_hop_error(SessionError::AuthFailed, 0, &cfg);
        assert!(!labelled.is_auth_failed());
        let failure = JumpHostFailure::from_message(&labelled.to_string()).expect("hop named");
        assert_eq!(failure.hop, 0);
        assert!(failure.auth_rejected);
    }

    /// A failure already naming its hop (a hop timeout) is not labelled twice.
    #[test]
    fn hop_error_already_labelled_is_kept() {
        let cfg = hop("inner", 22, "u").to_ssh_config();
        let timed_out = SessionError::classified(
            ConnectFailureKind::Timeout,
            "Jump host hop 2 (inner:22) timed out after 2s",
        );
        let labelled = label_hop_error(timed_out, 1, &cfg);
        assert_eq!(
            labelled.user_message(),
            "Jump host hop 2 (inner:22) timed out after 2s"
        );
    }

    /// Build an SSH target config with the given inline jump-host chain. A short
    /// per-hop connect timeout keeps the probe tests fast.
    fn target_with_hops(host: &str, port: u16, hops: Vec<JumpHostConfig>) -> SshConfig {
        SshConfig {
            host: host.to_string(),
            port,
            username: "u".to_string(),
            auth_method: "agent".to_string(),
            connect_timeout_secs: Some(2),
            proxy_jump: hops,
            ..SshConfig::default()
        }
    }

    /// Probing a target whose first jump host is unreachable must report that hop
    /// `Connecting` then `Failed`, stop there (no event for later nodes), and
    /// return the error. `total` reflects gateway hops + target (#962).
    #[tokio::test]
    async fn probe_reports_connecting_then_failed_on_unreachable_first_hop() {
        // Port 1 is reserved and refuses connections fast → quick deterministic fail.
        let mut hop = hop("127.0.0.1", 1, "u");
        hop.connect_timeout_secs = Some(2);
        let target = target_with_hops("10.255.255.1", 22, vec![hop]);

        let mut events: Vec<HopProgress> = Vec::new();
        let result = probe_connection_path(&target, None, &mut |p| events.push(p)).await;

        assert!(
            result.is_err(),
            "unreachable first hop should fail the probe"
        );
        assert_eq!(
            events.len(),
            2,
            "expected Connecting + Failed, got {events:?}"
        );

        assert_eq!(events[0].index, 0);
        assert_eq!(events[0].total, 2, "1 hop + target");
        assert_eq!(events[0].host, "127.0.0.1");
        assert_eq!(events[0].status, HopStatus::Connecting);

        assert_eq!(events[1].index, 0);
        assert_eq!(events[1].status, HopStatus::Failed);
        assert!(
            !events[1].message.is_empty(),
            "failure should carry a reason"
        );

        // The target node (index 1) must never have been touched.
        assert!(
            events.iter().all(|e| e.index == 0),
            "probe must stop at the failed hop: {events:?}"
        );
    }

    /// A direct (no jump host) target whose host is unreachable is a single-node
    /// path (`total == 1`): the target node reports `Connecting` then `Failed`.
    #[tokio::test]
    async fn probe_direct_target_is_single_node_path() {
        let target = target_with_hops("127.0.0.1", 1, vec![]);

        let mut events: Vec<HopProgress> = Vec::new();
        let result = probe_connection_path(&target, None, &mut |p| events.push(p)).await;

        assert!(result.is_err());
        assert_eq!(events.len(), 2, "Connecting + Failed for the single node");
        assert!(events.iter().all(|e| e.index == 0 && e.total == 1));
        assert_eq!(events[0].status, HopStatus::Connecting);
        assert_eq!(events[1].status, HopStatus::Failed);
    }

    #[test]
    fn pool_key_is_stable_for_equal_inline_chains() {
        let a = vec![hop("bastion", 22, "admin")];
        let b = vec![hop("bastion", 22, "admin")];
        assert_eq!(gateway_pool_key(&a, None), gateway_pool_key(&b, None));
    }

    #[test]
    fn pool_key_differs_for_different_hosts() {
        let a = vec![hop("bastion-a", 22, "admin")];
        let b = vec![hop("bastion-b", 22, "admin")];
        assert_ne!(gateway_pool_key(&a, None), gateway_pool_key(&b, None));
    }

    #[test]
    fn pool_key_distinguishes_hop_order_and_count() {
        let one = vec![hop("edge", 22, "u")];
        let two = vec![hop("edge", 22, "u"), hop("inner", 22, "u")];
        let swapped = vec![hop("inner", 22, "u"), hop("edge", 22, "u")];
        assert_ne!(gateway_pool_key(&one, None), gateway_pool_key(&two, None));
        assert_ne!(
            gateway_pool_key(&two, None),
            gateway_pool_key(&swapped, None)
        );
    }

    #[test]
    fn pool_key_prefers_connection_id_when_present() {
        let mut by_id = hop("ignored-host", 99, "ignored");
        by_id.connection_id = Some("Work/bastion".to_string());
        assert_eq!(gateway_pool_key(&[by_id], None), "gateway|id:Work/bastion");
    }

    fn socks(host: &str, password: &str) -> SshProxyConfig {
        SshProxyConfig {
            proxy_type: crate::config::SshProxyType::Socks5,
            host: host.to_string(),
            port: 1080,
            username: Some("alice".to_string()),
            password: Some(password.to_string()),
        }
    }

    #[test]
    fn pool_key_separates_proxied_chains_without_the_password() {
        // #4867: the same bastion through different proxies (or none) must not
        // share a gateway, and the key must never carry the proxy password.
        let hops = vec![hop("bastion", 22, "admin")];
        let direct = gateway_pool_key(&hops, None);
        let via_a = gateway_pool_key(&hops, Some(&socks("proxy-a", "pw-one")));
        let via_b = gateway_pool_key(&hops, Some(&socks("proxy-b", "pw-one")));
        assert_ne!(direct, via_a);
        assert_ne!(via_a, via_b);
        assert_eq!(
            via_a,
            gateway_pool_key(&hops, Some(&socks("proxy-a", "pw-two")))
        );
        assert!(!via_a.contains("pw-one"), "{via_a}");
    }

    #[test]
    fn only_the_first_hop_is_dialled_through_the_proxy() {
        let proxy = socks("proxy", "pw");
        let first = hop_config(&hop("edge", 22, "u"), 0, Some(&proxy));
        let second = hop_config(&hop("inner", 22, "u"), 1, Some(&proxy));
        assert_eq!(first.proxy.as_ref(), Some(&proxy));
        assert!(second.proxy.is_none());
    }

    /// A hung hop step (one that never resolves) must fail within the per-hop
    /// timeout — surfacing *which* hop hung — instead of blocking the whole
    /// chain indefinitely (#938).
    #[tokio::test]
    async fn hop_step_times_out_and_names_the_hop() {
        let label = "hop 2 (bastion:22)";
        let start = Instant::now();
        let result: Result<(), SessionError> =
            run_hop_step(label, Duration::from_secs(1), None, async {
                // A blackholed intermediate hop never completes the handshake.
                tokio::time::sleep(Duration::from_secs(30)).await;
                Ok(())
            })
            .await;
        let elapsed = start.elapsed();

        let err = result.expect_err("hung hop should time out");
        let msg = err.to_string();
        assert!(msg.contains("timed out"), "unexpected error: {msg}");
        assert!(msg.contains(label), "error should name the hop: {msg}");
        assert!(
            elapsed < Duration::from_secs(5),
            "timeout took too long: {elapsed:?}"
        );
    }

    /// Cancelling the token mid-connect aborts a hung hop promptly, well before
    /// the per-hop timeout would fire (#938).
    #[tokio::test]
    async fn hop_step_aborts_when_token_cancelled() {
        let label = "hop 2 (bastion:22)";
        let token = CancellationToken::new();
        let cancel_handle = token.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(100)).await;
            cancel_handle.cancel();
        });

        let start = Instant::now();
        let result: Result<(), SessionError> =
            run_hop_step(label, Duration::from_secs(30), Some(&token), async {
                tokio::time::sleep(Duration::from_secs(30)).await;
                Ok(())
            })
            .await;
        let elapsed = start.elapsed();

        let err = result.expect_err("cancelled hop should fail");
        let msg = err.to_string();
        assert!(msg.contains("cancelled"), "unexpected error: {msg}");
        assert!(msg.contains(label), "error should name the hop: {msg}");
        assert!(
            elapsed < Duration::from_secs(2),
            "cancellation took too long: {elapsed:?}"
        );
    }

    /// A hop that completes within budget returns its value untouched, and the
    /// per-hop timeout/cancellation wrapper adds no overhead on the happy path.
    /// #6968: hops are numbered 1-based over the chain; a target names how
    /// many hops it sits behind, and a direct target has no role.
    #[test]
    fn hop_and_target_roles_number_the_path() {
        assert_eq!(
            hop_role(0, 2),
            Some(HostKeyRole::JumpHost { index: 1, count: 2 })
        );
        assert_eq!(
            hop_role(1, 2),
            Some(HostKeyRole::JumpHost { index: 2, count: 2 })
        );
        assert_eq!(target_role(2), Some(HostKeyRole::Target { hops: 2 }));
        assert_eq!(target_role(0), None);
    }

    #[tokio::test]
    async fn hop_step_passes_through_on_success() {
        let token = CancellationToken::new();
        let result = run_hop_step(
            "hop 2 (bastion:22)",
            Duration::from_secs(1),
            Some(&token),
            async { Ok::<_, SessionError>(42) },
        )
        .await;
        assert_eq!(result.expect("hop should succeed"), 42);
    }
}
