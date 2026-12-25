//! A rejected or timed-out auto-login (#8752): the manager forwards the
//! backend's report as an `auto-login-failure` event and keeps the session.

use super::*;
use termihub_core::connection::{AutoLoginFailure, AutoLoginFailureReason};

type Report = Option<AutoLoginFailure>;

/// A connection that reports an auto-login failure on demand, holding its
/// output open (the telnet backend keeps the session after giving up).
struct AutoLoginConnection {
    report: Arc<tokio::sync::watch::Sender<Report>>,
    output: std::sync::Mutex<Option<tokio::sync::mpsc::Sender<Vec<u8>>>>,
}

#[async_trait::async_trait]
impl ConnectionType for AutoLoginConnection {
    fn type_id(&self) -> &str {
        "auto-login-mock"
    }
    fn display_name(&self) -> &str {
        "Auto-login Mock"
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
        let (tx, rx) = tokio::sync::mpsc::channel(1);
        *self.output.lock().unwrap() = Some(tx);
        rx
    }
    fn monitoring(&self) -> Option<&dyn MonitoringProvider> {
        None
    }
    fn file_browser(&self) -> Option<&dyn FileBrowser> {
        None
    }
    fn auto_login_watch(&self) -> Option<tokio::sync::watch::Receiver<Report>> {
        Some(self.report.subscribe())
    }
}

/// An emitter recording auto-login failures and exits.
#[derive(Clone, Default)]
struct AutoLoginEmitter {
    failures: Arc<std::sync::Mutex<Vec<AutoLoginFailureEvent>>>,
    exits: Arc<std::sync::Mutex<Vec<String>>>,
}

impl EventEmitter for AutoLoginEmitter {
    fn emit_output(&self, _event: &TerminalOutputEvent) -> bool {
        true
    }
    fn emit_exit(&self, event: &TerminalExitEvent) {
        self.exits.lock().unwrap().push(event.session_id.clone());
    }
    fn emit_auto_login_failure(&self, event: &AutoLoginFailureEvent) {
        self.failures.lock().unwrap().push(event.clone());
    }
}

/// A manager whose `auto-login-mock` type shares one report channel.
fn manager() -> (SessionManager, Arc<tokio::sync::watch::Sender<Report>>) {
    let report = Arc::new(tokio::sync::watch::channel(None).0);
    let factory_report = report.clone();
    let mut registry = ConnectionTypeRegistry::new();
    registry.register(
        "auto-login-mock",
        "Auto-login Mock",
        "mock",
        Box::new(move || {
            Box::new(AutoLoginConnection {
                report: factory_report.clone(),
                output: std::sync::Mutex::new(None),
            })
        }),
    );
    (
        SessionManager::new(registry, Arc::new(FakeAgent::offline())),
        report,
    )
}

async fn open(manager: &SessionManager, emitter: &AutoLoginEmitter) -> String {
    manager
        .create_connection(
            "auto-login-mock",
            serde_json::json!({}),
            None,
            Some("tab-telnet:0"),
            false,
            true,
            emitter.clone(),
        )
        .await
        .expect("session should open")
}

fn rejected() -> AutoLoginFailure {
    AutoLoginFailure {
        reason: AutoLoginFailureReason::Rejected,
        timeout_secs: 10,
        last_output: None,
    }
}

#[tokio::test]
async fn a_failed_auto_login_is_emitted_and_keeps_the_session() {
    let (manager, report) = manager();
    let emitter = AutoLoginEmitter::default();
    let session_id = open(&manager, &emitter).await;

    report.send_replace(Some(rejected()));

    let mut emitted = false;
    for _ in 0..100 {
        if !emitter.failures.lock().unwrap().is_empty() {
            emitted = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert!(emitted, "the failure must be emitted");
    assert_eq!(
        *emitter.failures.lock().unwrap(),
        vec![AutoLoginFailureEvent {
            session_id: session_id.clone(),
            failure: rejected(),
        }]
    );
    assert!(emitter.exits.lock().unwrap().is_empty());
    assert!(manager.sessions.lock().await.contains_key(&session_id));
}

#[tokio::test]
async fn a_session_closed_before_the_report_emits_nothing() {
    let (manager, report) = manager();
    let emitter = AutoLoginEmitter::default();
    let session_id = open(&manager, &emitter).await;

    manager.close_session(&session_id).await.expect("close");
    report.send_replace(Some(rejected()));
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;

    assert!(emitter.failures.lock().unwrap().is_empty());
}

#[test]
fn the_event_serializes_in_camel_case() {
    let event = AutoLoginFailureEvent {
        session_id: "s1".into(),
        failure: rejected(),
    };
    assert_eq!(
        serde_json::to_value(&event).unwrap(),
        serde_json::json!({
            "sessionId": "s1",
            "failure": { "reason": "rejected", "timeoutSecs": 10 },
        })
    );
}
