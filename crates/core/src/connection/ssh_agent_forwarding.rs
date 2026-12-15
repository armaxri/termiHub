//! What became of SSH agent forwarding for an open session (#6966).
//!
//! An SSH session with **Forward SSH agent** on asks the server to forward
//! the local agent, but only when a local agent is running. Before this the
//! skip was a `debug!` log only, so the user's onward `ssh` on the host failed
//! with `Permission denied (publickey)` and nothing pointed at the cause. The
//! outcome is now a session fact the desktop reads through
//! [`ConnectionType::ssh_agent_forwarding`](super::ConnectionType::ssh_agent_forwarding):
//! a notice when no local agent runs, and an "Agent forwarded" line in the SSH
//! chip's tooltip while it is requested.

use serde::{Deserialize, Serialize};

/// The outcome of the agent-forwarding request of a session with it on.
///
/// A fixed set with no free text, so it never carries a socket path; the UI
/// maps each to its copy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum SshAgentForwarding {
    /// A local agent runs and forwarding was requested on the session
    /// channel. The request is `want_reply=false`, so a server that refuses
    /// it cannot be told apart from one that accepts it.
    Requested,
    /// No local SSH agent is running (`SSH_AUTH_SOCK` unset or dangling, or
    /// the Windows OpenSSH agent stopped): forwarding was skipped.
    NoLocalAgent,
    /// A local agent runs, but sending the request failed.
    RequestFailed,
}

impl SshAgentForwarding {
    /// The outcome for a session with forwarding on: `request` is `None`
    /// when no local agent was found (so nothing was sent), else what sending
    /// the request returned.
    pub fn from_request<E>(request: Option<Result<(), E>>) -> Self {
        match request {
            None => Self::NoLocalAgent,
            Some(Ok(())) => Self::Requested,
            Some(Err(_)) => Self::RequestFailed,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_local_agent_means_nothing_was_sent() {
        assert_eq!(
            SshAgentForwarding::from_request::<()>(None),
            SshAgentForwarding::NoLocalAgent
        );
    }

    #[test]
    fn a_sent_request_is_requested() {
        assert_eq!(
            SshAgentForwarding::from_request::<()>(Some(Ok(()))),
            SshAgentForwarding::Requested
        );
    }

    #[test]
    fn a_failed_send_is_request_failed() {
        assert_eq!(
            SshAgentForwarding::from_request(Some(Err("closed"))),
            SshAgentForwarding::RequestFailed
        );
    }

    #[test]
    fn serializes_camel_case_for_the_frontend() {
        assert_eq!(
            serde_json::to_value(SshAgentForwarding::NoLocalAgent).unwrap(),
            "noLocalAgent"
        );
        assert_eq!(
            serde_json::to_value(SshAgentForwarding::RequestFailed).unwrap(),
            "requestFailed"
        );
    }
}
