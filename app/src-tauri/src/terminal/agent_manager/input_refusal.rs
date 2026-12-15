//! Terminal input an agent refused (#7345).
//!
//! The desktop sends terminal input as `connection.write` and does not wait
//! for the answer: a keystroke must never hold its caller for a round trip.
//! The agent does answer, though, and sometimes with an error — the session
//! stopped taking input (a write still pending after its 10 s bound, #7301),
//! or another desktop took the session over. Nobody read that answer, so the
//! keys vanished without a word while the tab stayed green.
//!
//! [`InputWrites`] remembers, per `connection.write` in flight, its request id
//! and the session it went to — never the data — so the I/O task can tell an
//! error answer from an answer it does not know. A refusal is reported once
//! per session until that session accepts input again
//! ([`emit_input_refused`], the `terminal-input-refused` event); the desktop
//! shows the same replaceable "Input wasn't sent" toast a direct session gets
//! (#7317).
//!
//! Not reported: a session that already ended. Its `connection.exit` (or the
//! tab's own close) is on the way and owns telling the user.

use std::collections::{BTreeMap, HashSet};

use tauri::{AppHandle, Emitter, Runtime};
use tracing::{info, warn};

use super::hosted_sessions_for_agent;

/// The most `connection.write` requests remembered at once. The agent answers
/// every request, so the map normally holds a handful; an agent that stopped
/// answering must not grow it without bound. Past the cap the oldest request
/// is forgotten (its late answer is then ignored, as before #7345).
pub(super) const MAX_TRACKED_INPUT_WRITES: usize = 4096;

/// The agent's answer for a session it no longer has
/// (`crates/agent/src/session/manager.rs`, `not_found`).
const SESSION_NOT_FOUND_MESSAGE: &str = "Session not found";

/// Input the agent refused, to be shown to the user.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct RefusedInput {
    /// The agent's id of the session that refused the input.
    pub(super) remote_session_id: String,
    /// The agent's reason, as it wrote it.
    pub(super) reason: String,
}

/// The `connection.write` requests of one agent connection that have no
/// answer yet, and the sessions whose refusal was already reported.
#[derive(Debug, Default)]
pub(super) struct InputWrites {
    /// Request id → the remote session the input went to. Ids only grow, so
    /// the first entry is the oldest.
    in_flight: BTreeMap<u64, String>,
    /// Sessions with a reported refusal and no accepted input since.
    reported: HashSet<String>,
}

impl InputWrites {
    /// Remember a `connection.write` that is being sent. Takes the session id
    /// the command already owns, so tracking allocates nothing per keystroke
    /// beyond the map entry.
    pub(super) fn sent(&mut self, request_id: u64, remote_session_id: String) {
        if self.in_flight.len() >= MAX_TRACKED_INPUT_WRITES {
            self.in_flight.pop_first();
        }
        self.in_flight.insert(request_id, remote_session_id);
    }

    /// The agent accepted the write `request_id`. The session takes input
    /// again, so its next refusal is reported anew. A no-op for any other id.
    pub(super) fn accepted(&mut self, request_id: u64) {
        if let Some(session) = self.in_flight.remove(&request_id) {
            if !self.reported.is_empty() {
                self.reported.remove(&session);
            }
        }
    }

    /// The agent answered `request_id` with an error. Returns what to show
    /// the user: `None` when the id is not an input write, when the session
    /// is gone (its end is reported elsewhere), or when this session's
    /// refusal was already reported and it has accepted nothing since.
    pub(super) fn refused(&mut self, request_id: u64, message: &str) -> Option<RefusedInput> {
        let remote_session_id = self.in_flight.remove(&request_id)?;
        if is_session_gone(message) {
            return None;
        }
        if !self.reported.insert(remote_session_id.clone()) {
            return None;
        }
        Some(RefusedInput {
            remote_session_id,
            reason: message.to_string(),
        })
    }

    /// The session is closed on the desktop: a new session reusing nothing of
    /// it starts unreported.
    pub(super) fn forget_session(&mut self, remote_session_id: &str) {
        self.reported.remove(remote_session_id);
    }

    /// The connection dropped: none of its requests will be answered.
    pub(super) fn clear(&mut self) {
        self.in_flight.clear();
        self.reported.clear();
    }

    /// How many writes wait for their answer.
    #[cfg(test)]
    pub(super) fn in_flight(&self) -> usize {
        self.in_flight.len()
    }
}

/// Whether the agent's error says the session no longer exists — the benign
/// case: the session ended and its exit is on the way.
pub(super) fn is_session_gone(message: &str) -> bool {
    message.trim() == SESSION_NOT_FOUND_MESSAGE
}

/// Payload of the `terminal-input-refused` event: input typed into an
/// agent-hosted session that the agent did not take (#7345).
#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub(crate) struct TerminalInputRefusedEvent {
    /// The desktop session (the tab's `sessionId`) whose input was refused.
    pub(crate) session_id: String,
    /// The agent's reason, shown under the toast's title.
    pub(crate) reason: String,
}

/// Tell the desktop that `refused` was not sent: resolve the agent's session
/// id to the desktop session that hosts it and emit `terminal-input-refused`.
/// The lookup needs the (async) session manager, so it runs on a spawned
/// task; a session with no tab (already closed, or internal) emits nothing.
pub(super) fn emit_input_refused<R: Runtime>(
    app_handle: &AppHandle<R>,
    agent_id: &str,
    refused: RefusedInput,
) {
    warn!(
        agent_id = %agent_id,
        remote_session_id = %refused.remote_session_id,
        reason = %refused.reason,
        "agent refused terminal input"
    );
    let app = app_handle.clone();
    let agent_id = agent_id.to_string();
    // Not app-owned (#3105): one-shot lookup for a single refused write.
    tauri::async_runtime::spawn(async move {
        let hosted = hosted_sessions_for_agent(&app, &agent_id).await;
        let Some(session) = hosted
            .into_iter()
            .find(|h| h.remote_session_id == refused.remote_session_id)
        else {
            info!(
                agent_id = %agent_id,
                remote_session_id = %refused.remote_session_id,
                "refused input not shown: its session has no tab"
            );
            return;
        };
        let _ = app.emit(
            "terminal-input-refused",
            TerminalInputRefusedEvent {
                session_id: session.session_id,
                reason: refused.reason,
            },
        );
    });
}

#[cfg(test)]
#[path = "input_refusal_tests.rs"]
mod tests;
