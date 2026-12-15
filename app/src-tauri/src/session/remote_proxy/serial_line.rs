//! Serial line control of agent-hosted serial sessions (#6761).
//!
//! A BREAK, a DTR / RTS change or a DTR pulse travels to the agent as
//! `connection.serialLine`, scoped to the remote session id; the agent runs it
//! in the session daemon that owns the port. The levels come back from
//! `connection.serialLineState`. An agent older than protocol 0.49.0 answers
//! method-not-found and a session without a serial line answers `null`: both
//! read as "no serial line", so the desktop hides the serial menu rows.

use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;

use termihub_core::connection::{SerialLine, SerialLineAction, SerialLineError, SerialLineState};
use termihub_core::protocol::methods::{
    SerialLineParams, SerialLineStateParams, SerialLineStateResult, CONNECTION_SERIAL_LINE,
    CONNECTION_SERIAL_LINE_STATE,
};

use crate::terminal::agent_manager::AgentRpcClient;

/// How long the menus wait for the line levels before hiding the rows.
const STATE_TIMEOUT: Duration = Duration::from_secs(5);

/// How long an action may take: longer than the agent's own bound on a
/// BREAK or pulse queued behind another, so its typed failure normally wins.
const ACTION_TIMEOUT: Duration = Duration::from_secs(30);

/// The [`SerialLine`] of one agent-hosted session.
pub(super) struct RemoteSerialLine {
    agent_id: String,
    agent_manager: Arc<dyn AgentRpcClient>,
    session_id: String,
}

impl RemoteSerialLine {
    pub(super) fn new(
        agent_id: String,
        agent_manager: Arc<dyn AgentRpcClient>,
        session_id: String,
    ) -> Self {
        Self {
            agent_id,
            agent_manager,
            session_id,
        }
    }

    /// Ask the agent and read the levels from its answer. The agent manager
    /// blocks, so the request runs off the async worker.
    async fn request(
        &self,
        method: &'static str,
        params: Value,
        timeout: Duration,
    ) -> Result<Option<SerialLineState>, SerialLineError> {
        let mgr = self.agent_manager.clone();
        let agent_id = self.agent_id.clone();
        let reply = tokio::task::spawn_blocking(move || {
            mgr.send_request_bounded(&agent_id, method, params, timeout)
        })
        .await
        .map_err(|e| SerialLineError::Remote(e.to_string()))?
        .map_err(|e| SerialLineError::Remote(e.to_string()))?;
        serde_json::from_value::<SerialLineStateResult>(reply)
            .map(|result| result.state)
            .map_err(|e| SerialLineError::Remote(format!("unreadable agent answer: {e}")))
    }
}

/// The agent answered without levels: the session has no serial line.
fn no_line() -> SerialLineError {
    SerialLineError::Remote("The agent reports no serial line for this session".to_string())
}

#[async_trait::async_trait]
impl SerialLine for RemoteSerialLine {
    async fn line_state(&self) -> Result<SerialLineState, SerialLineError> {
        let params = serde_json::to_value(SerialLineStateParams {
            session_id: self.session_id.clone(),
        })
        .map_err(|e| SerialLineError::Remote(e.to_string()))?;
        self.request(CONNECTION_SERIAL_LINE_STATE, params, STATE_TIMEOUT)
            .await?
            .ok_or_else(no_line)
    }

    async fn apply_action(
        &self,
        action: SerialLineAction,
    ) -> Result<SerialLineState, SerialLineError> {
        let params = serde_json::to_value(SerialLineParams {
            session_id: self.session_id.clone(),
            action,
        })
        .map_err(|e| SerialLineError::Remote(e.to_string()))?;
        self.request(CONNECTION_SERIAL_LINE, params, ACTION_TIMEOUT)
            .await?
            .ok_or_else(no_line)
    }
}
