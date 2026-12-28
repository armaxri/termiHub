//! A rejected auto-login of an in-process agent session reaches the desktop
//! (#9622).
//!
//! On the agent, telnet runs in-process (`persistent: false`). The backend
//! reports a prompt-driven auto-login that gave up on its
//! [`auto_login_watch`](ConnectionType::auto_login_watch); the session manager
//! must relay it as `connection.autoLoginFailure`, as the session-daemon path
//! does (#8761), and tell a desktop that attaches afterwards again.

use super::*;

use termihub_core::connection::{
    AutoLoginFailure, AutoLoginFailureReason, Capabilities, ConnectionType, OutputReceiver,
    SettingsSchema,
};
use termihub_core::errors::SessionError;

use crate::protocol::methods::CONNECTION_AUTO_LOGIN_FAILURE;

type Report = Option<AutoLoginFailure>;
type WatchSlot = Arc<std::sync::Mutex<Option<tokio::sync::watch::Sender<Report>>>>;
type Rx = tokio::sync::mpsc::UnboundedReceiver<crate::protocol::messages::JsonRpcNotification>;

/// A non-persistent (in-process) backend with auto-login whose report the
/// test sets, like the telnet backend's prompt reader does.
struct AutoLoginConnection {
    report_rx: tokio::sync::watch::Receiver<Report>,
    /// Held while connected; dropping it ends the watch, as the telnet
    /// backend's session does.
    report_tx: WatchSlot,
}

#[async_trait::async_trait]
impl ConnectionType for AutoLoginConnection {
    fn type_id(&self) -> &str {
        "autologin"
    }
    fn display_name(&self) -> &str {
        "Auto-login"
    }
    fn settings_schema(&self) -> SettingsSchema {
        SettingsSchema { groups: vec![] }
    }
    fn capabilities(&self) -> Capabilities {
        Capabilities {
            monitoring: false,
            file_browser: false,
            graphical: false,
            resize: true,
            persistent: false,
            terminal: true,
            tunneling: false,
        }
    }
    async fn connect(&mut self, _settings: serde_json::Value) -> Result<(), SessionError> {
        Ok(())
    }
    async fn disconnect(&mut self) -> Result<(), SessionError> {
        self.report_tx.lock().unwrap().take();
        Ok(())
    }
    fn is_connected(&self) -> bool {
        true
    }
    fn write(&self, _data: &[u8]) -> Result<(), SessionError> {
        Ok(())
    }
    fn resize(&self, _cols: u16, _rows: u16) -> Result<(), SessionError> {
        Ok(())
    }
    fn subscribe_output(&self) -> OutputReceiver {
        // Keep the output open for the whole test: a closed channel would
        // settle the session as exited.
        let (tx, rx) = tokio::sync::mpsc::channel(1);
        std::mem::forget(tx);
        rx
    }
    fn monitoring(&self) -> Option<&dyn termihub_core::monitoring::MonitoringProvider> {
        None
    }
    fn file_browser(&self) -> Option<&dyn termihub_core::files::FileBrowser> {
        None
    }
    fn auto_login_watch(&self) -> Option<tokio::sync::watch::Receiver<Report>> {
        Some(self.report_rx.clone())
    }
}

/// A manager whose only connection type is the auto-login backend, plus the
/// notification stream it writes to and the slot the report sender lands in.
fn manager() -> (SessionManager, Rx, WatchSlot) {
    let slot: WatchSlot = Arc::default();
    let factory_slot = slot.clone();
    let mut registry = ConnectionTypeRegistry::new();
    registry.register(
        "autologin",
        "Auto-login",
        "terminal",
        Box::new(move || {
            let (tx, rx) = tokio::sync::watch::channel(None);
            *factory_slot.lock().unwrap() = Some(tx);
            Box::new(AutoLoginConnection {
                report_rx: rx,
                report_tx: factory_slot.clone(),
            })
        }),
    );
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    (SessionManager::new(tx, Arc::new(registry)), rx, slot)
}

async fn create_session(mgr: &SessionManager) -> String {
    mgr.create("autologin", "router".into(), serde_json::json!({}), None)
        .await
        .expect("in-process session created")
        .id
}

fn reject(slot: &WatchSlot) {
    slot.lock()
        .unwrap()
        .as_ref()
        .expect("the backend is connected")
        .send_replace(Some(AutoLoginFailure {
            reason: AutoLoginFailureReason::Rejected,
            timeout_secs: 10,
            last_output: None,
        }));
}

/// The next `connection.autoLoginFailure` within `within`, skipping others.
async fn next_report(rx: &mut Rx, within: Duration) -> Option<serde_json::Value> {
    tokio::time::timeout(within, async {
        loop {
            let n = rx.recv().await?;
            if n.method == CONNECTION_AUTO_LOGIN_FAILURE {
                return Some(n.params);
            }
        }
    })
    .await
    .ok()
    .flatten()
}

fn expected(session_id: &str) -> serde_json::Value {
    serde_json::json!({
        "session_id": session_id,
        "failure": { "reason": "rejected", "timeoutSecs": 10 },
    })
}

#[tokio::test]
async fn a_rejected_auto_login_reaches_the_desktop() {
    let (mgr, mut rx, slot) = manager();
    let sid = create_session(&mgr).await;

    reject(&slot);

    assert_eq!(
        next_report(&mut rx, Duration::from_secs(2)).await,
        Some(expected(&sid)),
        "the in-process session's auto-login report must reach the desktop"
    );
    assert_eq!(
        next_report(&mut rx, Duration::from_millis(200)).await,
        None,
        "the report is told once"
    );
}

#[tokio::test]
async fn no_report_while_auto_login_has_not_given_up() {
    let (mgr, mut rx, _slot) = manager();
    let _sid = create_session(&mgr).await;

    assert_eq!(
        next_report(&mut rx, Duration::from_millis(300)).await,
        None,
        "nothing to report while the auto-login has not given up"
    );
}

#[tokio::test]
async fn a_desktop_that_attaches_after_the_rejection_is_told_again() {
    let (mgr, mut rx, slot) = manager();
    let sid = create_session(&mgr).await;
    reject(&slot);
    assert_eq!(
        next_report(&mut rx, Duration::from_secs(2)).await,
        Some(expected(&sid))
    );

    mgr.detach(&sid).await.expect("detach");
    SessionManagerApi::attach(&mgr, &sid).await.expect("attach");

    assert_eq!(
        next_report(&mut rx, Duration::from_secs(2)).await,
        Some(expected(&sid)),
        "a re-attaching desktop must be told about the earlier rejection"
    );
}

#[tokio::test]
async fn a_desktop_that_attaches_without_a_rejection_is_not_told() {
    let (mgr, mut rx, _slot) = manager();
    let sid = create_session(&mgr).await;

    mgr.detach(&sid).await.expect("detach");
    SessionManagerApi::attach(&mgr, &sid).await.expect("attach");

    assert_eq!(next_report(&mut rx, Duration::from_millis(300)).await, None);
}
