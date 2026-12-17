//! What a session does when the SSH server does not accept `x11-req` (#7752).
//!
//! The server refused X11 forwarding (`X11Forwarding no`, the OpenSSH
//! default), or did not answer. termiHub used to fall back on its own to a
//! `tcpip-forward` listener on the server's localhost. That listener is
//! reachable by every account on the server and overrides the admin's choice,
//! so the fallback is now opt-in per connection (`x11FallbackForwarding`):
//!
//! - **Off (the default):** no listener is requested. The session runs without
//!   X11, reports [`X11ForwardingReason::FallbackOff`], and writes a dim notice
//!   into the terminal saying so.
//! - **On:** [`X11Forwarder::start`] requests the listener. Every forwarded
//!   connection must present the session's random fake cookie, which is
//!   swapped for the real one locally; only the fake cookie is typed into the
//!   shell (a Windows shell, which has no `xauth`, gets it in a file over
//!   SFTP instead, see `x11_xauth_file`, #7763). The terminal notice says the
//!   fallback is in use.

use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use super::handler::{ForwardedChannelRegistry, SshSession};
use super::x11::{ResolvedXServer, X11Forwarder};
use super::x11_req::{forwarding_mode, forwarding_reason, X11ReqRefusal};
use crate::connection::{X11ForwardingMode, X11ForwardingReason};

/// A running opted-in fallback.
pub(crate) struct StartedFallback {
    /// Holds the listener; dropping it stops the fallback.
    pub forwarder: X11Forwarder,
    /// The remote display number the listener serves (`localhost:N`).
    pub display: u32,
    /// The fake cookie (hex) to type into the shell's `xauth add`. Never the
    /// real one.
    pub cookie: String,
}

/// What [`after_x11_req_refusal`] did, for the session to record and show.
pub(crate) struct FallbackOutcome {
    /// The fallback, when the connection opted in and it started.
    pub started: Option<StartedFallback>,
    /// The session's X11 mode.
    pub mode: X11ForwardingMode,
    /// Why X11 is not server-forwarded.
    pub reason: Option<X11ForwardingReason>,
    /// A dim line for the terminal, so the outcome is never silent.
    pub notice: Option<Vec<u8>>,
}

/// Handle a server that did not accept `x11-req`: start the `tcpip-forward`
/// fallback only when `opted_in`, and say what happened either way.
pub(crate) async fn after_x11_req_refusal(
    opted_in: bool,
    refusal: X11ReqRefusal,
    session: &mut SshSession,
    registry: ForwardedChannelRegistry,
    alive: Arc<AtomicBool>,
    server: ResolvedXServer,
    deadline: Option<tokio::time::Instant>,
) -> FallbackOutcome {
    if !opted_in {
        tracing::info!(
            ?refusal,
            "X11 forwarding: the server did not accept x11-req and the fallback is off"
        );
        return FallbackOutcome {
            started: None,
            mode: X11ForwardingMode::Failed,
            reason: Some(X11ForwardingReason::FallbackOff),
            notice: Some(notice(&format!(
                "{}, so this session runs without X11. Allow X11Forwarding on the server, \
                 or turn on the X11 fallback in the connection's advanced settings",
                server_said(refusal)
            ))),
        };
    }
    let started = X11Forwarder::start(session, registry, alive, Some(server), deadline).await;
    let mode = forwarding_mode(Err(refusal), started.is_ok());
    let reason = forwarding_reason(Some(&refusal), started.is_ok());
    match started {
        Ok((forwarder, display, cookie)) => FallbackOutcome {
            started: Some(StartedFallback {
                forwarder,
                display,
                cookie,
            }),
            mode,
            reason,
            notice: Some(notice(&format!(
                "{}; using the X11 fallback this connection allows. Other users on the \
                 server can reach its display port, but only with this session's cookie",
                server_said(refusal)
            ))),
        },
        Err(e) => {
            tracing::warn!("X11 forwarding fallback failed, continuing without it: {e}");
            FallbackOutcome {
                started: None,
                mode,
                reason,
                notice: Some(notice(&format!(
                    "{} and the X11 fallback could not start, so this session runs \
                     without X11",
                    server_said(refusal)
                ))),
            }
        }
    }
}

/// How the server answered `x11-req`, as the start of a notice.
fn server_said(refusal: X11ReqRefusal) -> &'static str {
    match refusal {
        X11ReqRefusal::Refused => "The SSH server refused X11 forwarding (X11Forwarding no)",
        X11ReqRefusal::NoReply | X11ReqRefusal::ChannelGone => {
            "The SSH server did not answer the X11 forwarding request"
        }
    }
}

/// A dim termiHub line for the terminal, like the missing-directory notice.
fn notice(text: &str) -> Vec<u8> {
    format!("\x1b[2mtermiHub: {text}.\x1b[0m\r\n").into_bytes()
}

#[cfg(test)]
#[path = "x11_fallback_tests.rs"]
mod tests;
