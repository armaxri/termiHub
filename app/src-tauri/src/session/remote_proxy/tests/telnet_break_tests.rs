//! Send break on agent-hosted telnet sessions (#9568).
//!
//! The proxy asks the agent with `connection.telnetBreak`, scoped to the
//! remote session id, only when the agent advertises `telnetBreak`. An older
//! agent and a session of another type have no telnet break; a disconnected
//! proxy and the agent's refusal are failed breaks.

use super::*;
use termihub_core::protocol::methods::CONNECTION_TELNET_BREAK;

fn requests_to(mock: &FakeAgent, method: &str) -> Vec<serde_json::Value> {
    mock.requests
        .lock()
        .unwrap()
        .iter()
        .filter(|(m, _)| m == method)
        .map(|(_, p)| p.clone())
        .collect()
}

/// An agent answering the break with `step`, advertising `telnetBreak` or not.
fn telnet_agent(advertises: bool, step: Step) -> Arc<FakeAgent> {
    let mut agent = proxy_agent(json!(null)).always(CONNECTION_TELNET_BREAK, step);
    agent.capabilities_mut().telnet_break = advertises;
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
async fn the_agent_sends_the_break_on_the_remote_session() {
    let mock = telnet_agent(true, Step::Reply(json!({})));
    let mut proxy = connected(&mock, "telnet").await;
    let outcome = proxy
        .send_telnet_break()
        .expect("a telnet session has a break");
    assert!(outcome.is_ok(), "{outcome:?}");
    assert_eq!(
        requests_to(&mock, CONNECTION_TELNET_BREAK),
        vec![json!({ "session_id": "mock-session-1" })]
    );
    proxy.disconnect().await.ok();
}

#[tokio::test]
async fn an_older_agent_has_no_telnet_break_and_is_never_asked() {
    let mock = telnet_agent(false, Step::Reply(json!({})));
    let mut proxy = connected(&mock, "telnet").await;
    assert!(proxy.send_telnet_break().is_none());
    assert!(requests_to(&mock, CONNECTION_TELNET_BREAK).is_empty());
    proxy.disconnect().await.ok();
}

#[tokio::test]
async fn other_sessions_have_no_telnet_break() {
    let mock = telnet_agent(true, Step::Reply(json!({})));
    let mut proxy = connected(&mock, "ssh").await;
    assert!(proxy.send_telnet_break().is_none(), "an SSH session");
    assert!(requests_to(&mock, CONNECTION_TELNET_BREAK).is_empty());
    proxy.disconnect().await.ok();
}

#[tokio::test]
async fn a_refused_break_carries_the_agents_words() {
    let mock = telnet_agent(true, Step::fail("Session not running: Not connected"));
    let mut proxy = connected(&mock, "telnet").await;
    let err = proxy
        .send_telnet_break()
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
    let outcome = proxy.send_telnet_break().expect("asked of the proxy");
    assert!(outcome.is_err());
    assert!(requests_to(&mock, CONNECTION_TELNET_BREAK).is_empty());
}
