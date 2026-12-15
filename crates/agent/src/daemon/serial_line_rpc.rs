//! Serial line control for daemon-hosted serial sessions (#6761).
//!
//! An agent-hosted serial session is persistent, so its port lives in the
//! session daemon, not in the worker. The worker therefore cannot reach the
//! port's [`SerialLineControl`](termihub_core::connection::SerialLineControl)
//! directly; it asks the daemon over the frame protocol instead:
//!
//! - In the connect handshake the daemon sets [`CAP2_SERIAL_LINE`] in the
//!   second [`MSG_CAPABILITIES`] flag byte when its backend is a serial port.
//!   A daemon started by an older agent never sets it, so the worker never
//!   sends it a request it would silently drop, and reports "no serial line".
//! - The worker sends [`MSG_SERIAL_LINE_REQUEST`] (JSON [`SerialLineRequest`])
//!   and awaits the matching [`MSG_SERIAL_LINE_RESPONSE`] (JSON
//!   [`SerialLineResponse`]) by request id.
//!
//! The daemon runs every action through the backend's own [`SerialLine`]
//! seam, asked afresh for each request, so a port that was reopened in place
//! (#5396) is the one acted on. Requests arrive only from the connection that
//! holds the session (single-attach), and replies go only to it.
//!
//! [`CAP2_SERIAL_LINE`]: super::protocol::CAP2_SERIAL_LINE
//! [`MSG_CAPABILITIES`]: super::protocol::MSG_CAPABILITIES
//! [`MSG_SERIAL_LINE_RESPONSE`]: super::protocol::MSG_SERIAL_LINE_RESPONSE

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;
use tracing::debug;

use termihub_core::connection::{SerialLine, SerialLineAction, SerialLineError, SerialLineState};

use super::client::{write_frame_timed, DaemonWriterHandle};
use super::protocol::MSG_SERIAL_LINE_REQUEST;

/// Upper bound on one action inside the daemon. A BREAK or DTR pulse lasts at
/// most [`MAX_LINE_PULSE_MS`](termihub_core::connection::serial_line::MAX_LINE_PULSE_MS)
/// and actions on one port run one after another, so this leaves room for a
/// couple of queued pulses. A timed-out action still restores its line.
pub const DAEMON_OP_TIMEOUT: Duration = Duration::from_secs(15);

/// How long the worker waits for a reply; longer than [`DAEMON_OP_TIMEOUT`] so
/// the daemon's own timeout (a typed failure) normally wins.
pub const REPLY_TIMEOUT: Duration = Duration::from_secs(20);

/// What a daemon answers while its serial port is down and being reopened.
const PORT_REOPENING: &str = "The serial port is reconnecting";

/// A serial line request from the worker to the daemon.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SerialLineRequest {
    /// Correlates the reply.
    pub id: u64,
    #[serde(flatten)]
    pub op: SerialLineOp,
}

/// The operation a [`SerialLineRequest`] asks for.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum SerialLineOp {
    /// Read the lines' current levels.
    State,
    /// Run one line action.
    Apply { action: SerialLineAction },
}

/// The daemon's reply to a [`SerialLineRequest`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SerialLineResponse {
    /// The request's id.
    pub id: u64,
    pub outcome: SerialLineOutcome,
}

/// What a [`SerialLineOp`] produced: the lines' levels afterwards, or why not.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum SerialLineOutcome {
    State { state: SerialLineState },
    Failed { error: WireSerialLineError },
}

/// A [`SerialLineError`] as it crosses the daemon socket.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum WireSerialLineError {
    /// RTS was set while hardware flow control drives it.
    RtsFlowControlled,
    /// A BREAK or pulse duration out of range.
    InvalidDuration { duration_ms: u32 },
    /// A baud rate of 0 (#6931).
    InvalidBaudRate { baud_rate: u32 },
    /// The port cannot switch its baud rate while open (#6931).
    BaudRateUnsupported,
    /// The port refused the change; `message` is the OS error.
    Io { message: String },
    /// The action could not run at all (the port is being reopened, the
    /// daemon timed out); `message` is worded for the user.
    Unavailable { message: String },
}

impl From<SerialLineError> for WireSerialLineError {
    fn from(e: SerialLineError) -> Self {
        match e {
            SerialLineError::RtsFlowControlled => Self::RtsFlowControlled,
            SerialLineError::InvalidDuration(duration_ms) => Self::InvalidDuration { duration_ms },
            SerialLineError::InvalidBaudRate(baud_rate) => Self::InvalidBaudRate { baud_rate },
            SerialLineError::BaudRateUnsupported => Self::BaudRateUnsupported,
            SerialLineError::Io(e) => Self::Io {
                message: e.to_string(),
            },
            SerialLineError::Remote(message) => Self::Unavailable { message },
        }
    }
}

impl From<WireSerialLineError> for SerialLineError {
    fn from(e: WireSerialLineError) -> Self {
        match e {
            WireSerialLineError::RtsFlowControlled => Self::RtsFlowControlled,
            WireSerialLineError::InvalidDuration { duration_ms } => {
                Self::InvalidDuration(duration_ms)
            }
            WireSerialLineError::InvalidBaudRate { baud_rate } => Self::InvalidBaudRate(baud_rate),
            WireSerialLineError::BaudRateUnsupported => Self::BaudRateUnsupported,
            WireSerialLineError::Io { message } => Self::Io(std::io::Error::other(message)),
            WireSerialLineError::Unavailable { message } => Self::Remote(message),
        }
    }
}

// ── Daemon side ─────────────────────────────────────────────────────

/// Run `op` on the backend's serial `line`, bounded by [`DAEMON_OP_TIMEOUT`].
/// No line (the port is being reopened) is a typed "unavailable".
pub async fn serve(line: Option<Arc<dyn SerialLine>>, op: SerialLineOp) -> SerialLineOutcome {
    let Some(line) = line else {
        return failed(SerialLineError::Remote(PORT_REOPENING.to_string()));
    };
    let result = match op {
        SerialLineOp::State => tokio::time::timeout(DAEMON_OP_TIMEOUT, line.line_state()).await,
        SerialLineOp::Apply { action } => {
            tokio::time::timeout(DAEMON_OP_TIMEOUT, line.apply_action(action)).await
        }
    };
    match result {
        Ok(Ok(state)) => SerialLineOutcome::State { state },
        Ok(Err(e)) => failed(e),
        Err(_) => failed(SerialLineError::Remote(format!(
            "The serial line action timed out after {DAEMON_OP_TIMEOUT:?}"
        ))),
    }
}

fn failed(e: SerialLineError) -> SerialLineOutcome {
    SerialLineOutcome::Failed { error: e.into() }
}

// ── Worker side ─────────────────────────────────────────────────────

/// Per-client serial line state shared between a [`DaemonClient`], its reader
/// task and the [`DaemonSerialLine`]s handed out for it.
///
/// [`DaemonClient`]: super::client::DaemonClient
#[derive(Debug, Default)]
pub struct SerialLineChannel {
    /// Whether the connected daemon advertised serial line control.
    supported: AtomicBool,
    next_id: AtomicU64,
    pending: Mutex<HashMap<u64, oneshot::Sender<SerialLineOutcome>>>,
}

impl SerialLineChannel {
    /// Whether the connected daemon serves serial line requests.
    pub fn supported(&self) -> bool {
        self.supported.load(Ordering::SeqCst)
    }

    /// Record the connected daemon's advertised support.
    pub fn set_supported(&self, supported: bool) {
        self.supported.store(supported, Ordering::SeqCst);
    }

    /// Reserve a request id and the receiver its reply is delivered to.
    pub fn register(&self) -> (u64, oneshot::Receiver<SerialLineOutcome>) {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst) + 1;
        let (tx, rx) = oneshot::channel();
        self.lock().insert(id, tx);
        (id, rx)
    }

    /// Drop a request that will not be answered (failed write, timeout).
    fn forget(&self, id: u64) {
        self.lock().remove(&id);
    }

    /// Route a [`MSG_SERIAL_LINE_RESPONSE`](super::protocol::MSG_SERIAL_LINE_RESPONSE)
    /// payload to its waiter. Malformed or unknown replies are dropped.
    pub fn deliver(&self, payload: &[u8]) {
        let response: SerialLineResponse = match serde_json::from_slice(payload) {
            Ok(r) => r,
            Err(e) => {
                debug!("Malformed serial line reply from daemon: {e}");
                return;
            }
        };
        match self.lock().remove(&response.id) {
            Some(tx) => {
                let _ = tx.send(response.outcome);
            }
            None => debug!("Serial line reply for unknown request {}", response.id),
        }
    }

    /// Fail every pending request (the daemon connection ended or changed).
    pub fn fail_all(&self) {
        self.lock().clear();
    }

    /// Number of requests awaiting a reply.
    #[cfg(test)]
    pub fn pending_len(&self) -> usize {
        self.lock().len()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<u64, oneshot::Sender<SerialLineOutcome>>> {
        self.pending.lock().unwrap_or_else(|p| p.into_inner())
    }
}

/// [`SerialLine`] of a daemon-hosted serial session: forwards each request to
/// the session daemon, which runs it on the port it owns.
pub struct DaemonSerialLine {
    writer: DaemonWriterHandle,
    channel: Arc<SerialLineChannel>,
}

impl DaemonSerialLine {
    pub fn new(writer: DaemonWriterHandle, channel: Arc<SerialLineChannel>) -> Self {
        Self { writer, channel }
    }

    /// Send `op` and await the lines' levels it produced.
    async fn call(&self, op: SerialLineOp) -> Result<SerialLineState, SerialLineError> {
        let (id, rx) = self.channel.register();
        let payload = serde_json::to_vec(&SerialLineRequest { id, op })
            .map_err(|e| SerialLineError::Remote(format!("encode serial line request: {e}")))?;
        let sent = {
            let mut guard = self.writer.lock().await;
            match guard.as_mut() {
                Some(writer) => write_frame_timed(writer, MSG_SERIAL_LINE_REQUEST, &payload)
                    .await
                    .map_err(|e| e.to_string()),
                None => Err("the session is not attached".to_string()),
            }
        };
        if let Err(e) = sent {
            self.channel.forget(id);
            return Err(SerialLineError::Remote(e));
        }
        match tokio::time::timeout(REPLY_TIMEOUT, rx).await {
            Ok(Ok(SerialLineOutcome::State { state })) => Ok(state),
            Ok(Ok(SerialLineOutcome::Failed { error })) => Err(error.into()),
            Ok(Err(_)) => Err(SerialLineError::Remote(
                "the session daemon connection closed".to_string(),
            )),
            Err(_) => {
                self.channel.forget(id);
                Err(SerialLineError::Remote(format!(
                    "no reply from the session daemon in {REPLY_TIMEOUT:?}"
                )))
            }
        }
    }
}

#[async_trait::async_trait]
impl SerialLine for DaemonSerialLine {
    async fn line_state(&self) -> Result<SerialLineState, SerialLineError> {
        self.call(SerialLineOp::State).await
    }

    async fn apply_action(
        &self,
        action: SerialLineAction,
    ) -> Result<SerialLineState, SerialLineError> {
        self.call(SerialLineOp::Apply { action }).await
    }
}

#[cfg(test)]
mod tests;
