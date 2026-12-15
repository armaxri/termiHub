//! `connection.reconnect` notifications (#5396).
//!
//! An agent-hosted serial session reopens its port on the agent host, in
//! place, after its USB adapter drops, and reports each step of that loop. This
//! module routes a step to the tab hosting that remote session and folds it
//! into the shared `session-lifecycle` region
//! ([`fold_agent_session_reconnect`]), so the tab's reconnect strip shows the
//! attempt, the countdown, the reason and the give-up.
//!
//! An agent older than protocol 0.37.0 never sends the notification: its
//! session ends on a drop, exactly as before.
//!
//! A `reconnected` step also tells the tab whether ModemManager may take the
//! reopened port's first bytes (#7497): it is emitted as the
//! [`SERIAL_ADVISORY_EVENT`], with the desktop session id, so the tab's note
//! follows the reopen. An agent older than 0.62.0 sends no advisory, and the
//! event then clears the note.

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Runtime};
use tracing::{info, warn};

use termihub_core::connection::SerialPortAdvisory;
use termihub_core::protocol::methods::{ConnectionReconnectNotification, SessionReconnectStatus};

use super::hosted_sessions_for_agent;
use crate::session::manager::AgentHostedSession;
use crate::session_projection::projection::fold_agent_session_reconnect;

/// Route a live `connection.reconnect` notification. Resolving the tab needs
/// the (async) session manager, so the fold runs on a spawned task; the step's
/// sequence number keeps out-of-order folds from undoing a newer step.
pub(super) fn handle_session_reconnect_notification<R: Runtime>(
    app_handle: &AppHandle<R>,
    agent_id: &str,
    params: &Value,
) {
    let notification =
        match serde_json::from_value::<ConnectionReconnectNotification>(params.clone()) {
            Ok(n) => n,
            Err(e) => {
                warn!(agent_id, "malformed connection.reconnect dropped: {e}");
                return;
            }
        };
    info!(
        agent_id,
        remote_session_id = %notification.session_id,
        seq = notification.seq,
        status = ?notification.status,
        "agent session reconnecting in place"
    );
    // The reopened port starts its first bytes over (#7509), so the desktop's
    // hops are traced again (keyed by the remote session, as on create).
    if matches!(
        notification.status,
        SessionReconnectStatus::Reconnected { .. }
    ) {
        termihub_core::session::serial_trace::sessions().begin(&notification.session_id);
    }
    let app = app_handle.clone();
    let agent_id = agent_id.to_string();
    // Not app-owned (#3105): one-shot fold for a single agent notification.
    tauri::async_runtime::spawn(async move {
        let hosted = hosted_sessions_for_agent(&app, &agent_id).await;
        fold_reconnect_hosted_sessions(&app, &hosted, &notification);
    });
}

/// The Tauri event that carries a reopened serial port's ModemManager
/// advisory to its tab (#7497).
pub(crate) const SERIAL_ADVISORY_EVENT: &str = "serial-advisory";

/// Payload of the [`SERIAL_ADVISORY_EVENT`]: the desktop session whose agent
/// reopened its serial port in place, and the reopened port's advisory
/// (`null` when nothing may probe it). Its TypeScript twin is
/// `SerialAdvisoryEvent` in `app/src/services/events.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialAdvisoryEvent {
    /// The desktop backend session id hosting the agent session.
    pub session_id: String,
    /// The reopened port's advisory, or `null`.
    pub advisory: Option<SerialPortAdvisory>,
}

/// The advisory event a reconnect step raises for the hosted session `h`:
/// only a `reconnected` step does.
pub(crate) fn serial_advisory_event(
    h: &AgentHostedSession,
    status: &SessionReconnectStatus,
) -> Option<SerialAdvisoryEvent> {
    match status {
        SessionReconnectStatus::Reconnected { serial_advisory } => Some(SerialAdvisoryEvent {
            session_id: h.session_id.clone(),
            advisory: serial_advisory.clone(),
        }),
        _ => None,
    }
}

/// Fold a reconnect step onto the tab hosting its remote session, if any.
pub(crate) fn fold_reconnect_hosted_sessions<R: Runtime>(
    app_handle: &AppHandle<R>,
    hosted: &[AgentHostedSession],
    notification: &ConnectionReconnectNotification,
) {
    for h in hosted
        .iter()
        .filter(|h| h.remote_session_id == notification.session_id)
    {
        fold_agent_session_reconnect(
            app_handle,
            &h.tab_id,
            notification.seq,
            &notification.status,
        );
        if let Some(event) = serial_advisory_event(h, &notification.status) {
            let _ = app_handle.emit(SERIAL_ADVISORY_EVENT, event);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hosted() -> AgentHostedSession {
        AgentHostedSession {
            remote_session_id: "remote-1".into(),
            session_id: "local-1".into(),
            tab_id: "tab-1".into(),
        }
    }

    /// #7497: a `reconnected` step carries its advisory to the desktop
    /// session, keyed by the desktop id; an older agent's step clears it.
    #[test]
    fn a_reconnected_step_raises_the_advisory_event() {
        let advisory = SerialPortAdvisory {
            port: "/dev/ttyUSB0".into(),
            prober: "ModemManager".into(),
        };
        let event = serial_advisory_event(
            &hosted(),
            &SessionReconnectStatus::Reconnected {
                serial_advisory: Some(advisory.clone()),
            },
        );
        assert_eq!(
            event,
            Some(SerialAdvisoryEvent {
                session_id: "local-1".into(),
                advisory: Some(advisory),
            })
        );
        let cleared = serial_advisory_event(
            &hosted(),
            &SessionReconnectStatus::Reconnected {
                serial_advisory: None,
            },
        );
        assert_eq!(cleared.and_then(|e| e.advisory), None);
    }

    #[test]
    fn other_steps_raise_no_advisory_event() {
        let waiting = SessionReconnectStatus::Connecting {
            attempt: 1,
            reason: None,
        };
        assert_eq!(serial_advisory_event(&hosted(), &waiting), None);
        let gave_up = SessionReconnectStatus::GaveUp { reason: None };
        assert_eq!(serial_advisory_event(&hosted(), &gave_up), None);
    }
}
