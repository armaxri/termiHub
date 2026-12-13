//! The `connection.create` requests a transport loop may cancel (#7397).
//!
//! Every create read from the desktop gets a [`CancellationToken`], kept here
//! by its JSON-RPC id from the moment it is read until its response is
//! written. The loop fires one token for the desktop's `request.cancel`, and
//! every token for `agent.shutdown` and when the desktop goes away. The
//! request runs inside [`crate::session::connect_cancel::scope`], where the
//! session manager reads the token and tears the half-made connection down.
//!
//! A create cancelled before it starts (it still waits behind the running
//! limit) answers `REQUEST_CANCELLED` as soon as it starts, without
//! connecting.

use std::borrow::Cow;
use std::collections::HashMap;

use serde::Deserialize;
use serde_json::{json, Value};
use termihub_core::protocol::errors::INVALID_PARAMS;
use termihub_core::protocol::methods::{
    RequestCancelParams, RequestCancelResult, ServiceStopParams,
};
use tokio_util::sync::CancellationToken;

use crate::protocol::methods::{AGENT_SHUTDOWN, CONNECTION_CREATE, REQUEST_CANCEL, SERVICE_STOP};

/// What the loop does with a line before it schedules it.
#[derive(Debug, PartialEq)]
pub(super) enum Peeked {
    /// A `connection.create`: register it, keyed by this id.
    Create(String),
    /// `agent.shutdown`: cancel every create first.
    Shutdown,
    /// A `request.cancel`: answered by the loop at once.
    Cancel {
        /// The cancel request's own id, for its response.
        id: Value,
        /// The params, if they parse.
        params: Option<RequestCancelParams>,
    },
    /// A `service.stop` of this instance: cancel its start in flight first
    /// (#7429), then schedule it as usual.
    ServiceStop(String),
    /// Anything else.
    Other,
}

/// The method and id of a request line, with the params skipped unless the
/// line is a `request.cancel`.
#[derive(Deserialize)]
struct Head<'a> {
    #[serde(borrow, default)]
    method: Option<Cow<'a, str>>,
    #[serde(default)]
    id: Option<Value>,
}

#[derive(Deserialize)]
struct StopLine {
    #[serde(default)]
    params: Option<ServiceStopParams>,
}

#[derive(Deserialize)]
struct CancelLine {
    #[serde(default)]
    params: Option<RequestCancelParams>,
}

impl Peeked {
    /// Classify `line`. Cheap for the lines that matter least: a line that
    /// names none of the four methods (terminal input, file chunks) is not
    /// parsed.
    pub(super) fn of(line: &str) -> Self {
        if ![
            CONNECTION_CREATE,
            AGENT_SHUTDOWN,
            REQUEST_CANCEL,
            SERVICE_STOP,
        ]
        .iter()
        .any(|m| line.contains(m))
        {
            return Self::Other;
        }
        let Ok(head) = serde_json::from_str::<Head<'_>>(line) else {
            return Self::Other;
        };
        match (head.method.as_deref(), head.id) {
            (Some(CONNECTION_CREATE), Some(id)) => Self::Create(key(&id)),
            (Some(AGENT_SHUTDOWN), _) => Self::Shutdown,
            (Some(REQUEST_CANCEL), Some(id)) => Self::Cancel {
                id,
                params: serde_json::from_str::<CancelLine>(line)
                    .ok()
                    .and_then(|l| l.params),
            },
            (Some(SERVICE_STOP), _) => serde_json::from_str::<StopLine>(line)
                .ok()
                .and_then(|l| l.params)
                .map_or(Self::Other, |p| Self::ServiceStop(p.instance_id)),
            _ => Self::Other,
        }
    }
}

/// The map key of a request id: its JSON text, so `7` and `"7"` differ.
fn key(id: &Value) -> String {
    id.to_string()
}

/// The cancellable creates of one transport loop.
#[derive(Default)]
pub(super) struct ConnectCancels {
    tokens: HashMap<String, CancellationToken>,
}

impl ConnectCancels {
    /// Register the create with id `key`, read just now. Its token is
    /// already cancelled when the loop is shutting down or the desktop has
    /// gone, so it never connects.
    pub(super) fn register(&mut self, key: String, closing: bool) {
        let token = CancellationToken::new();
        if closing {
            token.cancel();
        }
        self.tokens.insert(key, token);
    }

    /// The token of the create with id `key`, when it starts.
    pub(super) fn token(&self, key: &str) -> Option<CancellationToken> {
        self.tokens.get(key).cloned()
    }

    /// The create with id `key` has answered.
    pub(super) fn finished(&mut self, key: &str) {
        self.tokens.remove(key);
    }

    /// Cancel the create with id `id`. Returns whether one was in flight.
    pub(super) fn cancel(&self, id: &Value) -> bool {
        match self.tokens.get(&key(id)) {
            Some(token) if !token.is_cancelled() => {
                token.cancel();
                true
            }
            _ => false,
        }
    }

    /// Cancel every create in flight (`agent.shutdown`, the desktop left).
    pub(super) fn cancel_all(&self) {
        for token in self.tokens.values() {
            token.cancel();
        }
    }

    /// Answer a `request.cancel` with id `id`, cancelling its target.
    pub(super) fn answer(&self, id: Value, params: Option<RequestCancelParams>) -> String {
        let Some(params) = params else {
            return json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": {
                    "code": INVALID_PARAMS,
                    "message": "Invalid params for request.cancel: expected {\"id\": <request id>}",
                },
            })
            .to_string();
        };
        let result = RequestCancelResult {
            cancelled: self.cancel(&params.id),
        };
        json!({"jsonrpc": "2.0", "id": id, "result": result}).to_string()
    }
}

#[cfg(test)]
#[path = "connect_cancels_tests.rs"]
mod tests;
