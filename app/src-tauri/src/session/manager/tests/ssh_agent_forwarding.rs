//! The SSH agent-forwarding outcome (#6966): the manager answers it for an
//! open session, so the tab can say forwarding was skipped for want of a
//! local agent.

use super::*;
use termihub_core::connection::SshAgentForwarding;

/// A connection reporting a fixed agent-forwarding outcome once connected.
struct AgentFwdConnection {
    outcome: Option<SshAgentForwarding>,
    output: std::sync::Mutex<Option<tokio::sync::mpsc::Sender<Vec<u8>>>>,
}

#[async_trait::async_trait]
impl ConnectionType for AgentFwdConnection {
    fn type_id(&self) -> &str {
        "agent-fwd-mock"
    }
    fn display_name(&self) -> &str {
        "Agent Fwd Mock"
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
    fn ssh_agent_forwarding(&self) -> Option<SshAgentForwarding> {
        self.outcome
    }
}

/// The outcome the manager answers for a backend reporting `outcome`.
async fn answered(outcome: Option<SshAgentForwarding>) -> Option<SshAgentForwarding> {
    let mut registry = ConnectionTypeRegistry::new();
    registry.register(
        "agent-fwd-mock",
        "Agent Fwd Mock",
        "mock",
        Box::new(move || {
            Box::new(AgentFwdConnection {
                outcome,
                output: std::sync::Mutex::new(None),
            })
        }),
    );
    let manager = SessionManager::new(registry, Arc::new(FakeAgent::offline()));
    let session_id = manager
        .create_connection(
            "agent-fwd-mock",
            serde_json::json!({}),
            None,
            Some("tab-agent-fwd:0"),
            false,
            true,
            MockEventEmitter::default(),
        )
        .await
        .expect("session should open");
    manager.ssh_agent_forwarding(&session_id).await
}

#[tokio::test]
async fn the_backend_agent_forwarding_outcome_is_answered() {
    for outcome in [
        SshAgentForwarding::Requested,
        SshAgentForwarding::NoLocalAgent,
        SshAgentForwarding::RequestFailed,
    ] {
        assert_eq!(answered(Some(outcome)).await, Some(outcome));
    }
    assert_eq!(answered(None).await, None);
}

#[tokio::test]
async fn an_unknown_session_answers_none() {
    let manager = SessionManager::new(
        ConnectionTypeRegistry::new(),
        Arc::new(FakeAgent::offline()),
    );
    assert_eq!(manager.ssh_agent_forwarding("missing").await, None);
}
