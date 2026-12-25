//! A prompt-driven auto-login that gave up (#8752).
//!
//! Telnet auto-login stops when the device rejects the credentials or an
//! expected prompt never appears. The session stays open, but the tab must say
//! so: the backend reports it through
//! [`ConnectionType::auto_login_watch`](termihub_core::connection::ConnectionType::auto_login_watch),
//! and this watcher forwards it as an `auto-login-failure` event. The report
//! carries no credentials.

use serde::Serialize;
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;
use tracing::info;

use termihub_core::connection::AutoLoginFailure;

use super::{EventEmitter, SessionManager};

/// Payload of the `auto-login-failure` event. Its TypeScript twin is
/// `AutoLoginFailureEvent` in `app/src/services/events.ts` (the core type it
/// carries is generated into `src/types/generated`).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AutoLoginFailureEvent {
    /// The session whose auto-login gave up.
    pub session_id: String,
    /// Why, and with what prompt timeout.
    pub failure: AutoLoginFailure,
}

impl SessionManager {
    /// Wait for the session's backend to report a failed auto-login, then emit
    /// it. Ends without emitting when the session closes first (`cancel`, the
    /// session's reader-cancel token) or its backend ends the session (the
    /// watch sender goes with it).
    pub(super) async fn run_auto_login_watch<E: EventEmitter>(
        mut report: watch::Receiver<Option<AutoLoginFailure>>,
        session_id: String,
        emitter: E,
        cancel: CancellationToken,
    ) {
        tokio::select! {
            // A close wins over a report that raced it.
            biased;
            _ = cancel.cancelled() => {}
            settled = report.wait_for(Option::is_some) => {
                let failure = settled.ok().and_then(|f| f.clone());
                if let Some(failure) = failure {
                    info!(session_id, reason = ?failure.reason, "auto-login gave up");
                    emitter.emit_auto_login_failure(&AutoLoginFailureEvent {
                        session_id,
                        failure,
                    });
                }
            }
        }
    }
}
