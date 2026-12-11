//! Which notifications may be written while a request is in flight (#7301).
//!
//! The transport loop serves one request at a time. It used to hold back
//! every ordinary notification until that request's response was written, so
//! one slow request — a `connection.create` waiting for the user's one-time
//! code, a write to a session that stopped taking input — froze the output
//! of every terminal on the agent for as long as it took.
//!
//! [`InFlight`] decides, per request, what may go out while it runs. The
//! contract it implements:
//!
//! - **Session output flows.** A `connection.output` of a session the
//!   request does not concern is written at once.
//! - **A session's notifications stay in order.** Once one notification of a
//!   session is held, every later one of that session is held behind it, and
//!   they are written, in order, right after the response.
//! - **The request's own session waits for its response,** exactly as
//!   before: the session a request names (`params.session_id`), and — for a
//!   `connection.create` — every session that did not exist when the request
//!   started. An attach's replayed buffer therefore still follows the attach
//!   response, and a new session's first output its create response.
//! - **Everything else waits, as before.** A notification that is not
//!   session output (a session's exit, error or state change, monitoring
//!   data, tool events, port-forward data) keeps its place after the
//!   response. Only output overtakes a response.
//!
//! So the only difference a desktop can observe is that output of *another*
//! session arrives before the response instead of after it — a sequence the
//! earlier loop produced whenever that output was emitted just before the
//! request arrived. No desktop needs to know which loop it talks to.
//!
//! A request line this module cannot read (not a JSON-RPC object with
//! by-name params) holds everything, which is the earlier behaviour.

use std::collections::HashSet;

use serde::Deserialize;

use crate::protocol::messages::JsonRpcNotification;
use crate::protocol::methods::{CONNECTION_CREATE, CONNECTION_OUTPUT};

/// The parts of a request line that say which session it concerns.
#[derive(Deserialize)]
struct Peek {
    #[serde(default)]
    method: Option<String>,
    #[serde(default)]
    params: Option<PeekParams>,
}

/// A request's by-name params, of which only the session matters here.
struct PeekParams {
    session_id: Option<String>,
}

impl<'de> Deserialize<'de> for PeekParams {
    /// Reads an object only. Positional params (an array) are refused: serde
    /// would otherwise take the first element for the session, whatever it is.
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ByName;

        impl<'de> serde::de::Visitor<'de> for ByName {
            type Value = PeekParams;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("by-name params")
            }

            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut map: A,
            ) -> Result<PeekParams, A::Error> {
                let mut session_id = None;
                while let Some(key) = map.next_key::<std::borrow::Cow<'de, str>>()? {
                    if key == "session_id" {
                        session_id = map.next_value::<Option<String>>()?;
                    } else {
                        map.next_value::<serde::de::IgnoredAny>()?;
                    }
                }
                Ok(PeekParams { session_id })
            }
        }

        deserializer.deserialize_map(ByName)
    }
}

/// Which sessions the in-flight request concerns.
enum Concerns {
    /// The line could not be read: hold every notification.
    Everything,
    /// The session the request names, if it names one.
    Named(Option<String>),
    /// A `connection.create`: every session not in the set, which holds the
    /// sessions that existed when the request started.
    NewSessions(HashSet<String>),
}

/// The hold state of one in-flight request.
pub(super) struct InFlight {
    concerns: Concerns,
    /// Sessions with at least one notification held during this request.
    held_sessions: HashSet<String>,
    /// The held notifications, in the order the queues handed them out.
    held: Vec<JsonRpcNotification>,
}

impl InFlight {
    /// The hold state for the request `line`.
    ///
    /// A `connection.create` must be given the sessions that already exist
    /// through [`set_existing_sessions`](Self::set_existing_sessions) before
    /// the request starts; until then it holds every session.
    pub(super) fn for_request(line: &str) -> Self {
        let concerns = match serde_json::from_str::<Peek>(line) {
            Err(_) => Concerns::Everything,
            Ok(peek) if peek.method.as_deref() == Some(CONNECTION_CREATE) => {
                Concerns::NewSessions(HashSet::new())
            }
            Ok(peek) => Concerns::Named(peek.params.and_then(|p| p.session_id)),
        };
        Self {
            concerns,
            held_sessions: HashSet::new(),
            held: Vec::new(),
        }
    }

    /// Whether the request creates a session, so the sessions that exist now
    /// must be recorded before it starts.
    pub(super) fn creates_a_session(&self) -> bool {
        matches!(self.concerns, Concerns::NewSessions(_))
    }

    /// Record the sessions that exist before a `connection.create` starts:
    /// their output keeps flowing, a session that appears later is the new
    /// one and waits for the response.
    pub(super) fn set_existing_sessions(&mut self, ids: impl IntoIterator<Item = String>) {
        if let Concerns::NewSessions(existing) = &mut self.concerns {
            existing.extend(ids);
        }
    }

    /// Offer the next queued notification: `Some` when it may be written now,
    /// `None` when it was held until the response is written.
    pub(super) fn offer(
        &mut self,
        notification: JsonRpcNotification,
    ) -> Option<JsonRpcNotification> {
        let session = notification
            .params
            .get("session_id")
            .and_then(serde_json::Value::as_str);
        let flows = match session {
            Some(session) => {
                notification.method == CONNECTION_OUTPUT
                    && !self.held_sessions.contains(session)
                    && !self.concerns(session)
            }
            None => false,
        };
        if flows {
            return Some(notification);
        }
        if let Some(session) = session {
            if !self.held_sessions.contains(session) {
                self.held_sessions.insert(session.to_owned());
            }
        }
        self.held.push(notification);
        None
    }

    /// Whether the in-flight request concerns `session`.
    fn concerns(&self, session: &str) -> bool {
        match &self.concerns {
            Concerns::Everything => true,
            Concerns::Named(own) => own.as_deref() == Some(session),
            Concerns::NewSessions(existing) => !existing.contains(session),
        }
    }

    /// The held notifications, in order, to write after the response.
    pub(super) fn into_held(self) -> Vec<JsonRpcNotification> {
        self.held
    }
}

#[cfg(test)]
#[path = "in_flight_tests.rs"]
mod tests;
