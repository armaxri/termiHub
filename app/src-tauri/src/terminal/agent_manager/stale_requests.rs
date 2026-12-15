//! Agent requests nobody waits for any more are never sent (#7318).
//!
//! A request waits in the I/O task's queue while the agent link is down. Its
//! caller gives up after its own timeout and shows the user an error, yet the
//! reconnect window is far longer: the queued request used to be replayed once
//! the link was back, so a file delete, a rename or a `connection.create` the
//! user had seen fail ran afterwards anyway. A replayed create left a remote
//! session no tab owned.
//!
//! Two rules close that:
//!
//! - **A request whose caller gave up is dropped, not sent.** The caller's
//!   end of the response channel is gone exactly when it stopped waiting, so
//!   [`caller_gave_up`] is checked for the reconnect backlog and again at the
//!   moment the task would write the request. A request already written to
//!   the agent cannot be recalled; one still queued never leaves the desktop.
//! - **A change the user asks for while the agent reconnects fails at once.**
//!   [`refused_while_reconnecting`] names the requests that change something
//!   on the agent's host for good and that only a user action sends. They get
//!   a clear "agent is reconnecting" error instead of waiting, silently, to
//!   run whenever the link returns. Everything else may queue — reads, and
//!   the requests the reconnect itself relies on (session create and attach,
//!   resize, uploads that resume from a checkpoint) — and is still dropped if
//!   its caller gives up first.

use tokio::sync::oneshot;

use termihub_core::protocol::methods::{
    CONNECTIONS_CREATE, CONNECTIONS_DELETE, CONNECTIONS_FOLDERS_CREATE, CONNECTIONS_FOLDERS_DELETE,
    CONNECTIONS_FOLDERS_UPDATE, CONNECTIONS_UPDATE, CONNECTION_FILES_COPY,
    CONNECTION_FILES_CREATE_SYMLINK, CONNECTION_FILES_DELETE, CONNECTION_FILES_MKDIR,
    CONNECTION_FILES_RENAME, CONNECTION_FILES_SET_OWNER, CONNECTION_FILES_SET_PERMISSIONS,
    CONNECTION_PROCESSES_KILL,
};

use crate::utils::errors::TerminalError;

/// Whether the caller of a queued request stopped waiting for its answer
/// (it timed out, or was dropped): the request must not be sent any more.
pub(super) fn caller_gave_up<T>(response_tx: &oneshot::Sender<T>) -> bool {
    response_tx.is_closed()
}

/// Requests that fail at once while the agent link is reconnecting: each
/// changes files, processes or saved connections on the agent's host, cannot
/// simply be repeated, and is only ever sent for a user action.
const REFUSED_WHILE_RECONNECTING: &[&str] = &[
    CONNECTION_FILES_DELETE,
    CONNECTION_FILES_RENAME,
    CONNECTION_FILES_MKDIR,
    CONNECTION_FILES_COPY,
    CONNECTION_FILES_CREATE_SYMLINK,
    CONNECTION_FILES_SET_PERMISSIONS,
    CONNECTION_FILES_SET_OWNER,
    CONNECTION_PROCESSES_KILL,
    CONNECTIONS_CREATE,
    CONNECTIONS_UPDATE,
    CONNECTIONS_DELETE,
    CONNECTIONS_FOLDERS_CREATE,
    CONNECTIONS_FOLDERS_UPDATE,
    CONNECTIONS_FOLDERS_DELETE,
];

/// Whether `method` is refused, rather than queued, while the agent link is
/// reconnecting.
pub(super) fn refused_while_reconnecting(method: &str) -> bool {
    REFUSED_WHILE_RECONNECTING.contains(&method)
}

/// The error a request refused by [`refused_while_reconnecting`] fails with:
/// the link is down, typed like every other transport loss.
pub(super) fn reconnecting_error() -> TerminalError {
    TerminalError::agent_transport_closed(
        "The agent is reconnecting, so the request was not sent. \
         Try again once the agent is connected.",
    )
}

#[cfg(test)]
#[path = "stale_requests_tests.rs"]
mod tests;
