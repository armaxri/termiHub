//! Bind-address validation for the `--listen` TCP transport (#7664).
//!
//! The transport is plaintext: the auth token, keystrokes, keyboard-interactive
//! answers and file contents all travel unencrypted. So the listener binds to a
//! loopback address only, unless the operator explicitly opts in with
//! [`INSECURE_REMOTE_FLAG`]. Only IP literals (and `localhost`) are taken: a
//! host name would need resolving, and what it resolves to can change after the
//! check.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};

/// CLI flag that allows `--listen` to bind a non-loopback address.
pub const INSECURE_REMOTE_FLAG: &str = "--listen-insecure-remote";

/// A validated `--listen` bind address.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ListenTarget {
    /// The address to bind.
    pub addr: SocketAddr,
    /// `true` when the address is not loopback (only possible with the opt-in
    /// flag): the caller must warn loudly.
    pub remote: bool,
}

/// Why a `--listen` address was refused.
#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum ListenAddrError {
    /// Not an `IP:port` (or `localhost:port`) literal.
    #[error("invalid --listen address {0:?}: expected IP:port, e.g. 127.0.0.1:7685 or [::1]:7685")]
    Invalid(String),
    /// A non-loopback address without the opt-in flag.
    #[error(
        "refusing to listen on non-loopback address {0}: the --listen transport is \
         unencrypted, so the auth token and all traffic could be read on the network. \
         Use an SSH tunnel to a loopback address, or pass --listen-insecure-remote to \
         accept the risk"
    )]
    NonLoopback(SocketAddr),
}

/// Parse and validate a `--listen` address.
///
/// Loopback addresses (`127.0.0.0/8`, `::1`, IPv4-mapped loopback, and
/// `localhost`, which maps to `127.0.0.1`) are always accepted. Any other
/// address is refused unless `allow_insecure_remote` is set.
pub fn parse_listen_addr(
    raw: &str,
    allow_insecure_remote: bool,
) -> Result<ListenTarget, ListenAddrError> {
    let addr = parse_socket_addr(raw).ok_or_else(|| ListenAddrError::Invalid(raw.to_string()))?;
    let remote = !is_loopback(addr.ip());
    if remote && !allow_insecure_remote {
        return Err(ListenAddrError::NonLoopback(addr));
    }
    Ok(ListenTarget { addr, remote })
}

fn parse_socket_addr(raw: &str) -> Option<SocketAddr> {
    if let Ok(addr) = raw.parse::<SocketAddr>() {
        return Some(addr);
    }
    let port = raw.strip_prefix("localhost:")?.parse::<u16>().ok()?;
    Some(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port))
}

fn is_loopback(ip: IpAddr) -> bool {
    ip.to_canonical().is_loopback()
}

/// The positional `--listen` address in `args` (the full argv), if any.
///
/// Flags (anything starting with `--`) are skipped, so neither
/// `--allow-self-update` nor [`INSECURE_REMOTE_FLAG`] is mistaken for the
/// address; values of flags that take one (`--update-strategy <s>`) are
/// skipped too.
pub fn listen_addr_arg(args: &[String]) -> Option<&str> {
    let mut rest = args.iter().skip(2);
    while let Some(arg) = rest.next() {
        if arg == "--update-strategy" {
            rest.next();
            continue;
        }
        if !arg.starts_with("--") {
            return Some(arg.as_str());
        }
    }
    None
}

/// Whether the operator passed [`INSECURE_REMOTE_FLAG`].
pub fn insecure_remote_requested(args: &[String]) -> bool {
    args.iter().any(|a| a == INSECURE_REMOTE_FLAG)
}

#[cfg(test)]
#[path = "listen_addr_tests.rs"]
mod tests;
