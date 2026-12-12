//! The connection side work of an SSH tab runs on (#7424).
//!
//! The status-bar monitor and the process table run commands on the tab's
//! host. They used to log in a second time for that, which on a host that
//! asks a one-time code (keyboard-interactive) popped a second code dialog
//! nobody asked for, a moment after the tab had connected. Now they open
//! their exec channels on the tab's own authenticated connection, lent to
//! them as a [`LentSession`].
//!
//! Only where nothing is lent (a connector without a russh session) do they
//! still log in on their own, and then [`unattended_side_login`] never
//! prompts: a login that would have to ask anything fails with
//! [`SECOND_LOGIN_NEEDED`] instead.

use std::sync::{Arc, Weak};

use crate::config::SshConfig;
use crate::errors::{CoreError, SessionError};

use super::handler::{ForwardedChannelRegistry, SshSession};
use super::jump_host::{connect_target, GatewayHold};

/// What a lent connection's user reports once the tab's connection is gone.
pub(crate) const TAB_CONNECTION_ENDED: &str = "The tab's SSH connection has ended";

/// What a side login reports when it would have had to ask the user something
/// (a one-time code, a password, an untrusted host key).
pub(crate) const SECOND_LOGIN_NEEDED: &str =
    "Monitoring unavailable: it needs a second login to this host";

/// The tab's own connection, lent to side work (#7424).
///
/// Held weakly: a lender never keeps the connection up after the tab's shell
/// ended, and a borrower never dials a replacement on its own.
#[derive(Clone)]
pub(crate) struct LentSession(Weak<SshSession>);

impl LentSession {
    /// Lend the connection `session` points at.
    pub(crate) fn new(session: Weak<SshSession>) -> Self {
        Self(session)
    }

    /// The connection, while the tab still holds it open.
    pub(crate) fn get(&self) -> Result<Arc<SshSession>, CoreError> {
        match self.0.upgrade() {
            Some(session) if !session.is_closed() => Ok(session),
            _ => Err(CoreError::Other(TAB_CONNECTION_ENDED.to_string())),
        }
    }
}

/// A login of the side work's own, and the resources that must outlive it:
/// the pooled jump-host gateway and forwarded-channel registry keep a
/// ProxyJump chain open (#939).
pub(crate) struct OwnLogin {
    pub(crate) session: SshSession,
    _registry: ForwardedChannelRegistry,
    _gateway: Option<GatewayHold>,
}

/// Log in to `config`'s host for side work, never prompting (#7424).
///
/// Runs as an unattended connect (#3527): key or stored-password auth and an
/// already-trusted host key only. Where the attended login would have asked
/// the user, this fails with [`SECOND_LOGIN_NEEDED`], typed with the same
/// [`ConnectFailureKind`](crate::errors::ConnectFailureKind), instead of
/// popping a dialog the user did not ask for.
pub(crate) async fn unattended_side_login(
    config: &SshConfig,
    prompt_connection_name: Option<&str>,
    cancel: Option<&tokio_util::sync::CancellationToken>,
) -> Result<OwnLogin, CoreError> {
    let login =
        super::unattended::run_unattended(super::prompt_owner::with_prompt_connection_name(
            prompt_connection_name,
            connect_target(config, cancel),
        ))
        .await;
    match login {
        Ok((session, registry, gateway)) => Ok(OwnLogin {
            session,
            _registry: registry,
            _gateway: gateway,
        }),
        Err(e) => Err(second_login_refusal(e).into()),
    }
}

/// Re-word a login that would have asked the user something as
/// [`SECOND_LOGIN_NEEDED`]; any other failure stays as it is.
fn second_login_refusal(error: SessionError) -> SessionError {
    match error.connect_failure_kind() {
        Some(kind) if kind.awaits_user_decision() => {
            SessionError::classified(kind, SECOND_LOGIN_NEEDED)
        }
        _ => error,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::errors::ConnectFailureKind;

    #[test]
    fn a_login_that_would_ask_says_it_needs_a_second_login() {
        let refused = second_login_refusal(SessionError::classified(
            ConnectFailureKind::InteractionRequired,
            "keyboard-interactive round",
        ));
        assert_eq!(
            refused.connect_failure_kind(),
            Some(ConnectFailureKind::InteractionRequired)
        );
        assert!(refused.to_string().contains(SECOND_LOGIN_NEEDED));

        let untrusted = second_login_refusal(SessionError::classified(
            ConnectFailureKind::HostKeyUntrusted,
            "unknown host key",
        ));
        assert!(untrusted.to_string().contains(SECOND_LOGIN_NEEDED));
    }

    #[test]
    fn other_failures_keep_their_own_words() {
        let refused = second_login_refusal(SessionError::SpawnFailed("no route".into()));
        assert!(refused.to_string().contains("no route"));
        assert!(!refused.to_string().contains(SECOND_LOGIN_NEEDED));
    }

    #[test]
    fn a_dropped_connection_is_not_lent_any_more() {
        let lent = LentSession::new(Weak::new());
        let err = lent.get().err().expect("nothing to lend");
        assert_eq!(err.to_string(), TAB_CONNECTION_ENDED);
    }
}
