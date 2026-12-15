//! Serial line control of agent-hosted serial sessions (#6761).
//!
//! The proxy asks the agent with `connection.serialLineState` /
//! `connection.serialLine`, scoped to the remote session id. A `null` state,
//! an older agent's method-not-found, a non-serial session and a
//! disconnected proxy all mean "no serial line", which hides the menu rows.

use super::*;
use termihub_core::connection::{SerialLineAction, SerialLineError, SerialLineState};
use termihub_core::protocol::methods::{CONNECTION_SERIAL_LINE, CONNECTION_SERIAL_LINE_STATE};

fn requests_to(mock: &FakeAgent, method: &str) -> Vec<serde_json::Value> {
    mock.requests
        .lock()
        .unwrap()
        .iter()
        .filter(|(m, _)| m == method)
        .map(|(_, p)| p.clone())
        .collect()
}

async fn connected(mock: &Arc<FakeAgent>, session_type: &str) -> RemoteProxy {
    let mut proxy = RemoteProxy::new("agent-1".to_string(), mock.clone());
    proxy
        .connect(json!({ "type": session_type, "config": {"port": "/dev/ttyUSB0"} }))
        .await
        .expect("connect should succeed");
    proxy
}

fn levels(dtr: bool) -> serde_json::Value {
    json!({ "state": { "dtr": dtr, "rts": true, "rtsFlowControlled": false } })
}

#[tokio::test]
async fn the_agent_reports_the_levels_and_runs_the_action() {
    let mock = Arc::new(
        proxy_agent(json!(null))
            .always(CONNECTION_SERIAL_LINE_STATE, Step::Reply(levels(true)))
            .always(CONNECTION_SERIAL_LINE, Step::Reply(levels(false))),
    );
    let mut proxy = connected(&mock, "serial").await;
    let line = proxy.serial_line().expect("a serial session has a line");
    assert_eq!(
        line.line_state().await.unwrap(),
        SerialLineState {
            dtr: true,
            rts: true,
            rts_flow_controlled: false,
            baud_rate: None,
        }
    );
    let state = line
        .apply_action(SerialLineAction::PulseDtr { duration_ms: 100 })
        .await
        .unwrap();
    assert!(!state.dtr);
    assert_eq!(
        requests_to(&mock, CONNECTION_SERIAL_LINE_STATE),
        vec![json!({ "session_id": "mock-session-1" })]
    );
    assert_eq!(
        requests_to(&mock, CONNECTION_SERIAL_LINE),
        vec![json!({
            "session_id": "mock-session-1",
            "action": { "kind": "pulseDtr", "durationMs": 100 }
        })]
    );
    proxy.disconnect().await.ok();
}

#[tokio::test]
async fn an_older_agent_or_a_null_state_reports_no_line() {
    let old = Arc::new(
        proxy_agent(json!(null))
            .always(CONNECTION_SERIAL_LINE_STATE, Step::fail("Method not found")),
    );
    let mut proxy = connected(&old, "serial").await;
    let line = proxy.serial_line().expect("asked of the agent");
    assert!(
        line.line_state().await.is_err(),
        "method not found hides the rows"
    );
    proxy.disconnect().await.ok();

    let null = Arc::new(proxy_agent(json!(null)).always(
        CONNECTION_SERIAL_LINE_STATE,
        Step::Reply(json!({ "state": null })),
    ));
    let mut proxy = connected(&null, "serial").await;
    let line = proxy.serial_line().expect("asked of the agent");
    assert!(line.line_state().await.is_err());
    proxy.disconnect().await.ok();
}

#[tokio::test]
async fn a_refused_action_carries_the_agents_words() {
    let mock = Arc::new(proxy_agent(json!(null)).always(
        CONNECTION_SERIAL_LINE,
        Step::fail("RTS is driven by hardware flow control on this port"),
    ));
    let mut proxy = connected(&mock, "serial").await;
    let err = proxy
        .serial_line()
        .unwrap()
        .apply_action(SerialLineAction::SetRts { on: false })
        .await
        .unwrap_err();
    assert!(
        matches!(&err, SerialLineError::Remote(m) if m.contains("hardware flow control")),
        "{err:?}"
    );
    proxy.disconnect().await.ok();
}

#[tokio::test]
async fn other_sessions_and_a_disconnected_proxy_have_no_line() {
    let mock = Arc::new(proxy_agent(json!(null)));
    let mut proxy = connected(&mock, "ssh").await;
    assert!(proxy.serial_line().is_none(), "an SSH session has no line");
    proxy.disconnect().await.ok();

    let proxy = RemoteProxy::new("agent-1".to_string(), mock.clone());
    assert!(proxy.serial_line().is_none());
    assert!(requests_to(&mock, CONNECTION_SERIAL_LINE_STATE).is_empty());
}
