//! Closing an ad-hoc agent tab reports a `connection.close` the agent refused
//! or never answered (#7410), instead of claiming the session ended. The
//! desktop side is released either way: the tab closes, and the session, which
//! may still run on the host, is left to the agent's Active sessions list.

use super::*;

use std::time::Duration;

/// Open an ad-hoc telnet tab hosted on `agent-1`.
async fn open_agent_tab(manager: &SessionManager, emitter: &MockEventEmitter) -> String {
    manager
        .create_connection(
            "telnet",
            serde_json::json!({ "config": { "host": "10.0.0.5", "port": 23 } }),
            Some("agent-1"),
            Some("tab-1:0"),
            false,
            false,
            emitter.clone(),
        )
        .await
        .expect("the agent-hosted session opens")
}

async fn assert_close_failure_is_reported(failure: Step, cause: &str) {
    let agent = Arc::new(FakeAgent::session_host());
    let manager = SessionManager::new(ConnectionTypeRegistry::new(), agent.clone());
    let emitter = MockEventEmitter::new();
    let session_id = open_agent_tab(&manager, &emitter).await;
    agent.push("close_session", failure);

    let err = manager
        .close_session(&session_id)
        .await
        .expect_err("the agent did not confirm the close");

    let message = err.to_string();
    assert!(message.contains("may still be running"), "{message}");
    assert!(message.contains("agent-1"), "{message}");
    assert!(message.contains(cause), "{message}");
    // The desktop side is released all the same: the tab is closed.
    assert!(!manager.sessions.lock().await.contains_key(&session_id));
    assert_eq!(agent.calls_to("close_session").len(), 1);
}

#[tokio::test]
async fn closing_an_agent_tab_reports_a_refused_close() {
    assert_close_failure_is_reported(Step::fail("close refused"), "close refused").await;
}

#[tokio::test]
async fn closing_an_agent_tab_reports_an_unanswered_close() {
    let unanswered = Step::Delay(
        Duration::from_millis(20),
        Box::new(Step::error(|| {
            TerminalError::Timeout("connection.close got no reply".to_string())
        })),
    );
    assert_close_failure_is_reported(unanswered, "got no reply").await;
}

#[tokio::test]
async fn closing_an_agent_tab_the_agent_confirms_succeeds() {
    let agent = Arc::new(FakeAgent::session_host());
    let manager = SessionManager::new(ConnectionTypeRegistry::new(), agent.clone());
    let emitter = MockEventEmitter::new();
    let session_id = open_agent_tab(&manager, &emitter).await;

    manager
        .close_session(&session_id)
        .await
        .expect("a confirmed close succeeds");

    assert_eq!(agent.calls_to("close_session").len(), 1);
}
