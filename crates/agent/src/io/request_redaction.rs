//! Which request lines carry secrets, read before the request is dispatched.
//!
//! The transport loop logs every line it reads, and `call_raw` logs every line
//! it dispatches. Two kinds of request must never reach a log:
//!
//! - `ssh.keyboard_interactive.respond` carries one-time codes and passwords
//!   (#3375). The transport loop also dispatches it at once, even while
//!   another request (the `connection.create` waiting for this very answer) is
//!   in flight.
//! - The update RPCs carry the update auth token (#3213).
//!
//! Both checks read only the `method` member (every other member is skipped
//! without being copied), so a check itself never duplicates the secrets.

use termihub_core::protocol::methods::SSH_KEYBOARD_INTERACTIVE_RESPOND;

use crate::protocol::methods::{
    AGENT_CANCEL_DEFERRED_UPDATE, AGENT_REQUEST_DEFERRED_UPDATE, AGENT_REQUEST_UPDATE,
};

/// Whether a raw JSON-RPC line is an `ssh.keyboard_interactive.respond`
/// request — which carries one-time codes / passwords and so must never be
/// logged, and which the transport loop must dispatch even while another
/// request (the `connection.create` waiting on this very answer) is in flight.
pub fn is_secret_bearing_request(line: &str) -> bool {
    #[derive(serde::Deserialize)]
    struct MethodOnly<'a> {
        #[serde(borrow)]
        method: Option<std::borrow::Cow<'a, str>>,
    }
    serde_json::from_str::<MethodOnly<'_>>(line)
        .ok()
        .and_then(|m| m.method)
        .is_some_and(|m| m == SSH_KEYBOARD_INTERACTIVE_RESPOND)
}

/// Whether a raw request line is an update RPC — it carries the update auth
/// token, so its body must never be logged.
pub fn carries_update_auth_token(line: &str) -> bool {
    #[derive(serde::Deserialize)]
    struct MethodOnly<'a> {
        #[serde(borrow)]
        method: Option<std::borrow::Cow<'a, str>>,
    }
    serde_json::from_str::<MethodOnly<'_>>(line)
        .ok()
        .and_then(|m| m.method)
        .is_some_and(|m| {
            m == AGENT_REQUEST_UPDATE
                || m == AGENT_REQUEST_DEFERRED_UPDATE
                || m == AGENT_CANCEL_DEFERRED_UPDATE
        })
}
