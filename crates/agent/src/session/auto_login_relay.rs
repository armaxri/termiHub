//! Relay an in-process session's auto-login report to the desktop (#9622).
//!
//! A backend with prompt-driven auto-login (telnet) reports a login that gave
//! up on its [`auto_login_watch`](ConnectionType::auto_login_watch). On the
//! agent, telnet runs in-process (`persistent: false`), so no session daemon
//! relays the report (#8761): the session manager does, through the same
//! `connection.autoLoginFailure` notification, once when it arrives and again
//! to a desktop that attaches afterwards — as the daemon tells every worker
//! that attaches.

use termihub_core::connection::ConnectionType;
use tokio::task::JoinHandle;
use tracing::info;

use crate::daemon::client::auto_login_failure_notification_of;
use crate::io::transport::NotificationSender;

/// Watch `connection`'s auto-login and tell the desktop once it gives up.
///
/// `None` for a backend without auto-login. The task ends on its own once the
/// report is sent or the backend's session ends (its sender drops); the
/// session owner aborts it on close.
pub fn spawn(
    connection: &dyn ConnectionType,
    session_id: &str,
    notification_tx: NotificationSender,
) -> Option<JoinHandle<()>> {
    let mut watch = connection.auto_login_watch()?;
    let session_id = session_id.to_string();
    Some(tokio::spawn(async move {
        let failure = match watch.wait_for(Option::is_some).await {
            Ok(failure) => failure.clone(),
            Err(_) => return,
        };
        if let Some(failure) = failure {
            info!("Auto-login of session {session_id} gave up; the session stays open");
            let _ = notification_tx.send(auto_login_failure_notification_of(&session_id, failure));
        }
    }))
}

/// Tell a desktop that (re-)attaches to the session about an auto-login that
/// already gave up. Nothing when it has not, or for a backend without one.
pub fn replay(
    connection: &dyn ConnectionType,
    session_id: &str,
    notification_tx: &NotificationSender,
) {
    let failure = connection
        .auto_login_watch()
        .and_then(|watch| watch.borrow().clone());
    if let Some(failure) = failure {
        let _ = notification_tx.send(auto_login_failure_notification_of(session_id, failure));
    }
}
