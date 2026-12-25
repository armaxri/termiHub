//! A failed auto-login reaches the desktop, end to end (#8761).
//!
//! Drives the real `daemon_loop` over a real endpoint with real `DaemonClient`
//! connects. When the session backend reports that its auto-login gave up (a
//! telnet device rejected the credentials, or a prompt timed out), the daemon
//! tells the attached worker, which sends the desktop a
//! `connection.autoLoginFailure` notification; a worker that attaches later
//! hears it too. The report never carries the password.

use std::time::Duration;

use crate::daemon::client::DaemonClient;
use crate::daemon::transport::{self, DaemonListener};
use crate::protocol::messages::JsonRpcNotification;
use crate::protocol::methods::CONNECTION_AUTO_LOGIN_FAILURE;
use termihub_core::connection::{
    AutoLoginFailure, AutoLoginFailureReason, Capabilities, ConnectionType, OutputReceiver,
    SettingsSchema,
};
use termihub_core::errors::SessionError;

type NotificationRx = tokio::sync::mpsc::UnboundedReceiver<JsonRpcNotification>;
type ReportTx = tokio::sync::watch::Sender<Option<AutoLoginFailure>>;

/// A persistent session backend (standing in for telnet) whose auto-login
/// report the test sets through the watch sender it keeps.
struct AutoLoginConnection {
    auto_login: tokio::sync::watch::Receiver<Option<AutoLoginFailure>>,
}

#[async_trait::async_trait]
impl ConnectionType for AutoLoginConnection {
    fn type_id(&self) -> &str {
        "fake"
    }
    fn display_name(&self) -> &str {
        "Fake"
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
            persistent: true,
            terminal: true,
            tunneling: false,
        }
    }
    async fn connect(&mut self, _settings: serde_json::Value) -> Result<(), SessionError> {
        Ok(())
    }
    async fn disconnect(&mut self) -> Result<(), SessionError> {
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
        let (_tx, rx) = tokio::sync::mpsc::channel(1);
        rx
    }
    fn monitoring(&self) -> Option<&dyn termihub_core::monitoring::MonitoringProvider> {
        None
    }
    fn file_browser(&self) -> Option<&dyn termihub_core::files::FileBrowser> {
        None
    }
    fn auto_login_watch(&self) -> Option<tokio::sync::watch::Receiver<Option<AutoLoginFailure>>> {
        Some(self.auto_login.clone())
    }
}

fn unique_endpoint(tag: &str) -> String {
    let id = format!(
        "itest-8761-{tag}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    transport::session_endpoint(&id)
}

/// Run a real `daemon_loop` for a session whose auto-login report the returned
/// sender controls. The output sender is returned too: dropping it would end
/// the session.
async fn spawn_daemon(endpoint: &str) -> (ReportTx, tokio::sync::mpsc::Sender<Vec<u8>>) {
    let mut listener = DaemonListener::bind(endpoint)
        .await
        .expect("bind daemon endpoint");
    let (report_tx, report_rx) = tokio::sync::watch::channel(None);
    let (out_tx, out_rx) = tokio::sync::mpsc::channel::<Vec<u8>>(16);
    tokio::spawn(async move {
        let conn: Box<dyn ConnectionType> = Box::new(AutoLoginConnection {
            auto_login: report_rx,
        });
        let _ = super::super::daemon_loop(
            "auto-login-session",
            conn,
            out_rx,
            &mut listener,
            4096,
            None,
        )
        .await;
        listener.cleanup();
    });
    (report_tx, out_tx)
}

/// The next `connection.autoLoginFailure` notification within `within`,
/// skipping any other notification; `None` if none arrived.
async fn next_report(rx: &mut NotificationRx, within: Duration) -> Option<serde_json::Value> {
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

fn rejected() -> AutoLoginFailure {
    AutoLoginFailure {
        reason: AutoLoginFailureReason::Rejected,
        timeout_secs: 10,
        last_output: None,
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failed_auto_login_reaches_the_attached_worker_as_a_notification() {
    let endpoint = unique_endpoint("live");
    let (report, out) = spawn_daemon(&endpoint).await;
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let client = DaemonClient::connect("s-1".into(), endpoint, tx)
        .await
        .expect("worker attaches");

    // Ordinary output (here the device's prompt) is not a report.
    out.send(b"login: ".to_vec()).await.unwrap();
    assert!(
        next_report(&mut rx, Duration::from_millis(200))
            .await
            .is_none(),
        "no auto-login notice before the backend reports it"
    );

    report.send_replace(Some(AutoLoginFailure {
        reason: AutoLoginFailureReason::NoPasswordPrompt,
        timeout_secs: 7,
        last_output: Some("Passcode:".into()),
    }));
    let params = next_report(&mut rx, Duration::from_secs(5))
        .await
        .expect("the worker must report the failed auto-login to the desktop");
    assert_eq!(
        params,
        serde_json::json!({
            "session_id": "s-1",
            "failure": { "reason": "noPasswordPrompt", "timeoutSecs": 7, "lastOutput": "Passcode:" },
        })
    );
    assert!(
        client.is_alive(),
        "the session stays open for a manual sign-in"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_worker_attaching_later_hears_the_failed_auto_login_again() {
    let endpoint = unique_endpoint("later");
    let (report, _out) = spawn_daemon(&endpoint).await;
    let (tx_a, mut rx_a) = tokio::sync::mpsc::unbounded_channel();
    let _client_a = DaemonClient::connect("s-1".into(), endpoint.clone(), tx_a)
        .await
        .expect("worker A attaches");
    report.send_replace(Some(rejected()));
    next_report(&mut rx_a, Duration::from_secs(5))
        .await
        .expect("worker A hears the report");

    // Worker B takes the session over (a re-attach after a transport break,
    // or another desktop): it learns the report on attach.
    let (tx_b, mut rx_b) = tokio::sync::mpsc::unbounded_channel();
    let client_b = DaemonClient::connect("s-1".into(), endpoint, tx_b)
        .await
        .expect("worker B takes over");
    let params = next_report(&mut rx_b, Duration::from_secs(5))
        .await
        .expect("a later attach must hear the report too");
    assert_eq!(params["session_id"], "s-1");
    assert_eq!(params["failure"]["reason"], "rejected");
    assert!(client_b.is_alive());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_report_before_any_worker_reaches_the_first_attach() {
    let endpoint = unique_endpoint("early");
    let (report, _out) = spawn_daemon(&endpoint).await;
    // The device rejected the login before the worker attached.
    report.send_replace(Some(rejected()));
    tokio::time::sleep(Duration::from_millis(100)).await;
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let _client = DaemonClient::connect("s-1".into(), endpoint, tx)
        .await
        .expect("worker attaches");
    let params = next_report(&mut rx, Duration::from_secs(5))
        .await
        .expect("an early report is not lost");
    assert_eq!(params["failure"]["reason"], "rejected");
}
