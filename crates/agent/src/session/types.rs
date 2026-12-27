//! Session types for the generic connection-based session manager.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use chrono::{DateTime, Utc};
use serde::Serialize;

use crate::daemon::client::DaemonClient;
use crate::session::output_budget::OutputBudget;
use termihub_core::connection::ConnectionType;

/// Current status of a session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionStatus {
    Running,
    /// The session's backend process exited on its own (daemon `MSG_EXITED`/EOF,
    /// or an in-process connection whose output channel closed) rather than being
    /// explicitly closed by a client. Such a session lingers in the map so the
    /// desktop can still see and clean it up, but is no longer counted as active.
    Exited,
}

impl SessionStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Exited => "exited",
        }
    }
}

/// How the connection is hosted within the agent.
pub enum SessionBackend {
    /// Connection running in a daemon subprocess with ring-buffer replay.
    ///
    /// Used for persistent connection types (SSH, Docker, etc.). The daemon
    /// survives agent restarts and is reconnectable on both unix (Unix domain
    /// socket) and windows (named pipe).
    Daemon(DaemonClient),

    /// Connection running in-process.
    ///
    /// Used for non-persistent connection types.
    InProcess {
        /// Shared so a write or resize runs outside the manager's sessions
        /// lock (#4476): the I/O holds a clone, and the session's turn, until
        /// the backend returns. `disconnect` needs the only reference, which
        /// whoever holds the turn has.
        connection: Arc<dyn ConnectionType>,
        /// Handle for the background output-forwarding task.
        output_task: Option<tokio::task::JoinHandle<()>>,
        /// Relays the backend's auto-login report to the desktop (#9622);
        /// `None` for a backend without auto-login.
        auto_login_task: Option<tokio::task::JoinHandle<()>>,
        /// Cleared by the output-forwarder when the connection's output channel
        /// closes (the backend process exited / hit EOF on its own), so the
        /// manager can settle the session to [`SessionStatus::Exited`] (#2369).
        alive: Arc<AtomicBool>,
        /// The desktop's output pause/resume switch (#4416) combined with the
        /// transport byte budget (#4439), shared with the output-forwarder's
        /// pump: while paused it stops reading the connection's bounded output
        /// channel, so the PTY backpressures the program.
        flow: OutputBudget,
    },

    /// No-op stub backend for testing. All operations succeed silently.
    #[cfg(test)]
    Stub { alive: Arc<AtomicBool> },
}

impl SessionBackend {
    /// Whether the backend's underlying process/connection is still alive.
    ///
    /// Returns `false` once the backend has exited on its own — a daemon that
    /// sent `MSG_EXITED` or closed its connection (EOF), or an in-process
    /// connection whose output channel closed — even though the session has not
    /// been explicitly closed. This is what lets the manager settle such a
    /// session to [`SessionStatus::Exited`] instead of leaving it `Running`
    /// forever (#2369).
    pub fn is_alive(&self) -> bool {
        match self {
            SessionBackend::Daemon(client) => client.is_alive(),
            SessionBackend::InProcess { alive, .. } => alive.load(Ordering::SeqCst),
            #[cfg(test)]
            SessionBackend::Stub { alive } => alive.load(Ordering::SeqCst),
        }
    }
}

/// Internal session model tracking a single terminal connection.
pub struct SessionInfo {
    pub id: String,
    pub title: String,
    /// Connection type identifier (e.g., `"local"`, `"ssh"`, `"serial"`).
    pub type_id: String,
    pub status: SessionStatus,
    pub created_at: DateTime<Utc>,
    pub last_activity: DateTime<Utc>,
    pub attached: bool,
    pub backend: SessionBackend,
    /// ID of the saved connection definition this session was created from.
    /// Lets clients re-link an active session to its source definition
    /// (e.g. to derive the persistent connection ID for reattach).
    pub definition_id: Option<String>,
    /// This session's operation turn (#4286): held across the session's
    /// daemon I/O, which runs **outside** the manager's `sessions` lock, so
    /// operations on this session still run one at a time and in arrival
    /// order while other sessions are not held up. Also identifies the entry:
    /// a session replaced under the same id gets a new turn.
    pub turn: SessionTurn,
}

/// The per-session operation turn (see [`SessionInfo::turn`]). Tokio's mutex
/// queues waiters fairly, so turns are taken in the order they were requested.
pub type SessionTurn = Arc<tokio::sync::Mutex<()>>;

/// Read-only snapshot of session state, returned from list/create.
#[derive(Debug, Clone)]
pub struct SessionSnapshot {
    pub id: String,
    pub title: String,
    pub type_id: String,
    pub status: SessionStatus,
    pub created_at: DateTime<Utc>,
    pub last_activity: DateTime<Utc>,
    pub attached: bool,
    pub definition_id: Option<String>,
}

/// Who currently controls a session on this host (#3369).
///
/// Sessions are single-attach: at most one desktop's worker holds the daemon
/// writer at a time. Since #3369 a worker's start-up recovery no longer adopts
/// orphaned sessions, so a running session can also be held by nobody.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionHolder {
    /// This worker (the requesting desktop) holds the session.
    Me,
    /// Nobody holds it: it runs unattached until a desktop opens it.
    Nobody,
    /// Another live worker (another desktop) holds it; taking it over evicts it.
    Other,
}

impl SessionHolder {
    /// Wire value of the `holder` field in `connection.list_host_sessions`.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Me => "self",
            Self::Nobody => "none",
            Self::Other => "other",
        }
    }
}

/// A session running on this host together with who controls it (#3369).
#[derive(Debug, Clone)]
pub struct HostSessionSnapshot {
    pub snapshot: SessionSnapshot,
    pub holder: SessionHolder,
}

impl SessionInfo {
    /// Create a read-only snapshot of this session's state.
    pub fn snapshot(&self) -> SessionSnapshot {
        SessionSnapshot {
            id: self.id.clone(),
            title: self.title.clone(),
            type_id: self.type_id.clone(),
            status: self.status.clone(),
            created_at: self.created_at,
            last_activity: self.last_activity,
            attached: self.attached,
            definition_id: self.definition_id.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_holder_wire_values() {
        assert_eq!(SessionHolder::Me.as_str(), "self");
        assert_eq!(SessionHolder::Nobody.as_str(), "none");
        assert_eq!(SessionHolder::Other.as_str(), "other");
    }

    #[test]
    fn session_status_as_str() {
        assert_eq!(SessionStatus::Running.as_str(), "running");
        assert_eq!(SessionStatus::Exited.as_str(), "exited");
    }

    #[test]
    fn session_status_serializes_lowercase() {
        let v = serde_json::to_value(SessionStatus::Running).unwrap();
        assert_eq!(v, "running");
        let v = serde_json::to_value(SessionStatus::Exited).unwrap();
        assert_eq!(v, "exited");
    }
}
