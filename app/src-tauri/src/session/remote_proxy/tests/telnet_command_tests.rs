//! Telnet commands on agent-hosted telnet sessions: Send break (#9568) and
//! Are You There (#9570).
//!
//! The proxy asks the agent with `connection.telnetCommand`, scoped to the
//! remote session id and naming the command, only when the agent advertises
//! `telnetCommands`. An older agent and a session of another type have no
//! telnet commands; a disconnected proxy and the agent's refusal are failed
//! commands.

use super::*;
use termihub_core::connection::TelnetCommand;
use termihub_core::protocol::methods::CONNECTION_TELNET_COMMAND;

fn requests_to(mock: &FakeAgent, method: &str) -> Vec<serde_json::Value> {
    mock.requests
        .lock()
        .unwrap()
        .iter()
        .filter(|(m, _)| m == method)
        .map(|(_, p)| p.clone())
        .collect()
}

/// An agent answering the break with `step`, advertising `telnetCommands` or not.
fn telnet_agent(advertises: bool, step: Step) -> Arc<FakeAgent> {
    let mut agent = proxy_agent(json!(null)).always(CONNECTION_TELNET_COMMAND, step);
    agent.capabilities_mut().telnet_commands = advertises;
    Arc::new(agent)
}

async fn connected(mock: &Arc<FakeAgent>, session_type: &str) -> RemoteProxy {
    let mut proxy = RemoteProxy::new("agent-1".to_string(), mock.clone());
    proxy
        .connect(json!({ "type": session_type, "config": {"host": "console", "port": 7001} }))
        .await
        .expect("connect should succeed");
    proxy
}

#[tokio::test]
async fn the_agent_sends_the_command_on_the_remote_session() {
    let mock = telnet_agent(true, Step::Reply(json!({})));
    let mut proxy = connected(&mock, "telnet").await;
    for command in [TelnetCommand::Break, TelnetCommand::AreYouThere] {
        let outcome = proxy
            .send_telnet_command(command)
            .expect("a telnet session has telnet commands");
        assert!(outcome.is_ok(), "{outcome:?}");
    }
    assert_eq!(
        requests_to(&mock, CONNECTION_TELNET_COMMAND),
        vec![
            json!({ "session_id": "mock-session-1", "command": "break" }),
            json!({ "session_id": "mock-session-1", "command": "areYouThere" }),
        ]
    );
    proxy.disconnect().await.ok();
}

#[tokio::test]
async fn an_older_agent_has_no_telnet_commands_and_is_never_asked() {
    let mock = telnet_agent(false, Step::Reply(json!({})));
    let mut proxy = connected(&mock, "telnet").await;
    assert!(proxy
        .send_telnet_command(TelnetCommand::AreYouThere)
        .is_none());
    assert!(requests_to(&mock, CONNECTION_TELNET_COMMAND).is_empty());
    proxy.disconnect().await.ok();
}

#[tokio::test]
async fn other_sessions_have_no_telnet_commands() {
    let mock = telnet_agent(true, Step::Reply(json!({})));
    let mut proxy = connected(&mock, "ssh").await;
    assert!(
        proxy
            .send_telnet_command(TelnetCommand::AreYouThere)
            .is_none(),
        "an SSH session"
    );
    assert!(requests_to(&mock, CONNECTION_TELNET_COMMAND).is_empty());
    proxy.disconnect().await.ok();
}

#[tokio::test]
async fn a_refused_break_carries_the_agents_words() {
    let mock = telnet_agent(true, Step::fail("Session not running: Not connected"));
    let mut proxy = connected(&mock, "telnet").await;
    let err = proxy
        .send_telnet_command(TelnetCommand::Break)
        .expect("asked of the agent")
        .unwrap_err();
    assert!(err.to_string().contains("Not connected"), "{err}");
    proxy.disconnect().await.ok();
}

#[tokio::test]
async fn a_disconnected_proxy_fails_the_break() {
    let mock = telnet_agent(true, Step::Reply(json!({})));
    let proxy = RemoteProxy::new("agent-1".to_string(), mock.clone());
    // Never connected: the type is still "remote", and there is no session.
    let outcome = proxy
        .send_telnet_command(TelnetCommand::Break)
        .expect("asked of the proxy");
    assert!(outcome.is_err());
    assert!(requests_to(&mock, CONNECTION_TELNET_COMMAND).is_empty());
}
