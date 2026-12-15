//! Serial line control of a daemon-hosted serial port, end to end (#6761).
//!
//! Drives the real `daemon_loop` over a real endpoint with a real
//! `DaemonClient`. The backend stands in for a serial port: its line control
//! runs on a fake line port that records every change, so a BREAK, DTR and
//! RTS sent by the worker are seen reaching "the port" inside the daemon. A
//! backend without a serial line advertises nothing, and the worker hands out
//! no line.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::daemon::client::DaemonClient;
use crate::daemon::transport::{self, DaemonListener};
use termihub_core::connection::{
    Capabilities, ConnectionType, OutputReceiver, SerialLineAction, SerialLineControl,
    SerialLineError, SerialLinePort, SerialLineState, SettingsSchema,
};
use termihub_core::errors::SessionError;

/// A line port that records every change.
#[derive(Default)]
struct RecordingPort {
    calls: Mutex<Vec<String>>,
}

impl SerialLinePort for RecordingPort {
    fn set_break(&self, on: bool) -> std::io::Result<()> {
        self.calls.lock().unwrap().push(format!("break={on}"));
        Ok(())
    }
    fn set_dtr(&self, on: bool) -> std::io::Result<()> {
        self.calls.lock().unwrap().push(format!("dtr={on}"));
        Ok(())
    }
    fn set_rts(&self, on: bool) -> std::io::Result<()> {
        self.calls.lock().unwrap().push(format!("rts={on}"));
        Ok(())
    }
    // The input lines (#6770) are not read by these tests.
    fn read_dsr(&self) -> std::io::Result<bool> {
        Ok(false)
    }
    fn read_cts(&self) -> std::io::Result<bool> {
        Ok(false)
    }
    fn read_cd(&self) -> std::io::Result<bool> {
        Ok(false)
    }
    fn read_ri(&self) -> std::io::Result<bool> {
        Ok(false)
    }
}

/// A persistent backend standing in for a serial port (or, without
/// `line`, for any other session).
struct LineConnection {
    line: Option<Arc<SerialLineControl>>,
}

#[async_trait::async_trait]
impl ConnectionType for LineConnection {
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
            resize: false,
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
    fn serial_line_control(&self) -> Option<Arc<SerialLineControl>> {
        self.line.clone()
    }
}

fn unique_endpoint(tag: &str) -> String {
    let id = format!(
        "itest-6761-{tag}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    transport::session_endpoint(&id)
}

/// Run a real `daemon_loop` for `connection`. The output sender is returned:
/// dropping it would end the session.
async fn spawn_daemon(
    endpoint: &str,
    connection: LineConnection,
) -> tokio::sync::mpsc::Sender<Vec<u8>> {
    let mut listener = DaemonListener::bind(endpoint)
        .await
        .expect("bind daemon endpoint");
    let (out_tx, out_rx) = tokio::sync::mpsc::channel::<Vec<u8>>(16);
    tokio::spawn(async move {
        let conn: Box<dyn ConnectionType> = Box::new(connection);
        let _ = super::super::daemon_loop(
            "serial-line-session",
            conn,
            out_rx,
            &mut listener,
            4096,
            None,
        )
        .await;
        listener.cleanup();
    });
    out_tx
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn line_actions_reach_the_daemons_port() {
    let port = Arc::new(RecordingPort::default());
    let control = Arc::new(SerialLineControl::new(port.clone(), true));
    let endpoint = unique_endpoint("live");
    let _out = spawn_daemon(
        &endpoint,
        LineConnection {
            line: Some(control),
        },
    )
    .await;
    let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
    let client = DaemonClient::connect("s-1".into(), endpoint, tx)
        .await
        .expect("worker attaches");
    let line = client.serial_line().expect("a serial daemon serves it");

    assert_eq!(
        line.line_state().await.unwrap(),
        SerialLineState {
            dtr: true,
            rts: true,
            rts_flow_controlled: true,
            baud_rate: None,
        }
    );
    line.apply_action(SerialLineAction::SendBreak { duration_ms: 5 })
        .await
        .unwrap();
    let state = line
        .apply_action(SerialLineAction::SetDtr { on: false })
        .await
        .unwrap();
    assert!(!state.dtr);
    let refused = line
        .apply_action(SerialLineAction::SetRts { on: false })
        .await
        .unwrap_err();
    assert!(matches!(refused, SerialLineError::RtsFlowControlled));
    assert_eq!(
        *port.calls.lock().unwrap(),
        vec!["break=true", "break=false", "dtr=false"]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_backend_without_a_serial_line_hands_out_none() {
    let endpoint = unique_endpoint("none");
    let out = spawn_daemon(&endpoint, LineConnection { line: None }).await;
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let client = DaemonClient::connect("s-1".into(), endpoint, tx)
        .await
        .expect("worker attaches");
    // Output after Ready proves the capabilities before it were read.
    out.send(b"banner".to_vec()).await.unwrap();
    let _ = tokio::time::timeout(Duration::from_secs(5), rx.recv()).await;
    assert!(client.serial_line().is_none());
}
