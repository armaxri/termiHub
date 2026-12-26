//! The telnet connection's **SSH route** (#9147): reaching the telnet server
//! through the shared Jump host chain an SSH, RDP or VNC connection uses (#9101).
//!
//! The route is the settings key `proxyJump` (legacy alias `jumpHosts`), a list
//! of hops ordered outermost → innermost, parsed exactly as for the graphical
//! types by [`SshTunnelSettings`]. With hops set, the telnet server is dialed
//! through an SSH local forward on the innermost hop — the shared
//! `backends::ssh_tunnel::SshTunnel`, which walks the outer hops through the
//! pooled jump-host gateway — and the telnet socket connects to the forward's
//! loopback port. Saved-connection hops are resolved to inline hops by the
//! desktop layer before the settings reach core; an unresolved one is refused.
//!
//! Telnet never had the old one-hop "SSH tunnel" rows or a Proxy group, so only
//! the `proxyJump` chain turns the route on.
//!
//! The tunnel needs the `ssh` feature. A build without it (no shipping binary
//! does that) refuses a telnet connection that has jump hosts instead of
//! silently dialing the target directly.

use crate::config::SshConfig;
use crate::connection::graphical_ssh_tunnel::SshTunnelSettings;
use crate::errors::SessionError;

/// What keeps the route open for the session's lifetime: dropping it closes
/// the SSH forward, which ends the telnet socket riding it.
#[cfg(feature = "ssh")]
pub(super) type RouteGuard = crate::backends::ssh_tunnel::SshTunnel;

/// Without the `ssh` feature there is never a route to hold.
#[cfg(not(feature = "ssh"))]
pub(super) enum RouteGuard {}

/// The SSH server the forward runs on — the innermost hop, with the outer hops
/// as its own `proxy_jump` chain — or `None` when the connection has no jump
/// hosts and the telnet server is dialed directly.
pub(super) fn route_ssh_config(
    settings: &serde_json::Value,
) -> Result<Option<SshConfig>, SessionError> {
    let route = SshTunnelSettings::from_settings(settings)
        .map_err(|e| SessionError::InvalidConfig(format!("Invalid jump host settings: {e}")))?;
    Ok(route.uses_route().then(|| route.ssh_config()))
}

/// Open the SSH local forward to `<target_host>:<target_port>` (as seen from
/// the innermost hop) and return its loopback port plus the guard that keeps
/// it open.
#[cfg(feature = "ssh")]
pub(super) async fn open(
    ssh_config: &SshConfig,
    target_host: String,
    target_port: u16,
) -> Result<(u16, RouteGuard), SessionError> {
    let tunnel = RouteGuard::establish(ssh_config, target_host, target_port).await?;
    Ok((tunnel.local_port, tunnel))
}

/// Without the `ssh` feature a route cannot be opened; refuse rather than
/// bypass the jump hosts.
#[cfg(not(feature = "ssh"))]
pub(super) async fn open(
    _ssh_config: &SshConfig,
    _target_host: String,
    _target_port: u16,
) -> Result<(u16, RouteGuard), SessionError> {
    Err(SessionError::InvalidConfig(
        "Jump hosts are not available in this build".to_string(),
    ))
}
