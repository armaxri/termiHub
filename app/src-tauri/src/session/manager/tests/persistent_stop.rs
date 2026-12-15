//! Stopping a background agent session ends it on the agent host (#7407).
//!
//! An agent disconnect removes the session's desktop entry but keeps its
//! persistent record, because the daemon on the host survives. A Stop then has
//! no desktop entry to close: it must close the session on the agent through
//! the record's `agent_id` and `remote_session_id`, not just drop the record.

use super::*;

/// A background session on `agent-1` (`remote-1`) whose desktop entry
/// `sess-1` is gone, as an agent disconnect leaves it.
async fn disconnected_background_session(manager: &SessionManager) {
    manager.persistent_sessions.lock().await.insert(
        "conn-1".to_string(),
        PersistentRecord {
            connection_id: "conn-1".to_string(),
            session_id: "sess-1".to_string(),
            attached_tabs: HashSet::new(),
            remote_session_id: Some("remote-1".to_string()),
            agent_id: Some("agent-1".to_string()),
        },
    );
}

fn closes(agent: &FakeAgent) -> Vec<Vec<String>> {
    agent.calls_to("close_session")
}

#[tokio::test]
async fn stop_after_an_agent_disconnect_closes_the_session_on_the_agent() {
    let agent = Arc::new(spy_agent());
    let manager = SessionManager::new(ConnectionTypeRegistry::new(), agent.clone());
    let emitter = MockPersistentEmitter::new();
    disconnected_background_session(&manager).await;

    manager
        .stop_persistent_session("conn-1", emitter.clone())
        .await
        .expect("the agent closed the session");

    assert_eq!(closes(&agent), vec![vec!["agent-1", "remote-1"]]);
    assert!(manager.persistent_sessions.lock().await.is_empty());
    assert_eq!(emitter.events().pop().unwrap().state, "stopped");
}

/// The product-run shape: the session was attached (desktop entry
/// re-created), then the agent dropped and its cleanup removed the entry.
#[tokio::test]
async fn stop_after_reattach_and_a_second_disconnect_closes_on_the_agent() {
    let agent = Arc::new(spy_agent());
    let manager = SessionManager::new(ConnectionTypeRegistry::new(), agent.clone());
    let emitter = MockPersistentEmitter::new();
    disconnected_background_session(&manager).await;

    manager
        .attach_persistent_tab("conn-1", "tab-1", emitter.clone())
        .await
        .expect("re-attach re-creates the desktop entry");
    // The agent drops: `emit_and_cleanup` removes the desktop entry only.
    let entry = manager.sessions.lock().await.remove("sess-1");
    assert!(entry.is_some());
    drop(entry);

    manager
        .stop_persistent_session("conn-1", emitter.clone())
        .await
        .expect("the agent closed the session");

    assert_eq!(closes(&agent), vec![vec!["agent-1", "remote-1"]]);
    assert!(manager.persistent_sessions.lock().await.is_empty());
}

/// A live desktop entry closes the session through its proxy — once, not
/// again through the record.
#[tokio::test]
async fn stop_with_a_live_desktop_entry_closes_the_agent_session_once() {
    let agent = Arc::new(spy_agent());
    let manager = SessionManager::new(ConnectionTypeRegistry::new(), agent.clone());
    let emitter = MockPersistentEmitter::new();
    disconnected_background_session(&manager).await;
    manager
        .attach_persistent_tab("conn-1", "tab-1", emitter.clone())
        .await
        .unwrap();

    manager
        .stop_persistent_session("conn-1", emitter.clone())
        .await
        .unwrap();

    assert_eq!(closes(&agent), vec![vec!["agent-1", "remote-1"]]);
    assert!(!manager.sessions.lock().await.contains_key("sess-1"));
}

/// An adopted session has no desktop entry until a tab attaches; a Stop before
/// that must still end it on the agent.
#[tokio::test]
async fn stop_of_an_adopted_unattached_session_closes_it_on_the_agent() {
    let agent = Arc::new(spy_agent());
    let manager = SessionManager::new(ConnectionTypeRegistry::new(), agent.clone());
    let emitter = MockPersistentEmitter::new();
    manager
        .adopt_persistent_session("conn-1", "agent-1", "agent-sess-1", emitter.clone())
        .await
        .unwrap();

    manager
        .stop_persistent_session("conn-1", emitter.clone())
        .await
        .unwrap();

    assert_eq!(closes(&agent), vec![vec!["agent-1", "agent-sess-1"]]);
}

/// An unreachable agent is reported, not hidden behind "stopped": the record
/// stays (the session still runs), and a later Stop tries again.
#[tokio::test]
async fn stop_reports_an_unreachable_agent_and_keeps_the_session_tracked() {
    let agent =
        Arc::new(spy_agent().on("close_session", Step::fail("Agent agent-1 not connected")));
    let manager = SessionManager::new(ConnectionTypeRegistry::new(), agent.clone());
    let emitter = MockPersistentEmitter::new();
    disconnected_background_session(&manager).await;

    let err = manager
        .stop_persistent_session("conn-1", emitter.clone())
        .await
        .expect_err("the stop did not reach the agent");
    let message = err.to_string();
    assert!(message.contains("still running"), "{message}");
    assert!(message.contains("not connected"), "{message}");
    assert!(manager
        .persistent_sessions
        .lock()
        .await
        .contains_key("conn-1"));
    assert!(
        emitter.events().iter().all(|e| e.state != "stopped"),
        "a failed stop must not report the session stopped"
    );

    manager
        .stop_persistent_session("conn-1", emitter.clone())
        .await
        .expect("the agent is back");
    assert_eq!(closes(&agent).len(), 2);
    assert!(manager.persistent_sessions.lock().await.is_empty());
    assert_eq!(emitter.events().pop().unwrap().state, "stopped");
}

/// The agent never answers the close; the request times out (#7410).
fn unanswered_close() -> Step {
    Step::Delay(
        std::time::Duration::from_millis(20),
        Box::new(Step::error(|| {
            TerminalError::Timeout("connection.close got no reply".to_string())
        })),
    )
}

/// A Stop through a live desktop entry whose close the agent refuses (or
/// never answers) is reported, not claimed done (#7410): the record stays, no
/// `stopped` is emitted, and a retry closes the session on the agent directly.
async fn assert_live_entry_stop_failure_is_reported(failure: Step, cause: &str) {
    let agent = Arc::new(spy_agent());
    let manager = SessionManager::new(ConnectionTypeRegistry::new(), agent.clone());
    let emitter = MockPersistentEmitter::new();
    disconnected_background_session(&manager).await;
    manager
        .attach_persistent_tab("conn-1", "tab-1", emitter.clone())
        .await
        .expect("attach re-creates the desktop entry");
    agent.push("close_session", failure);

    let err = manager
        .stop_persistent_session("conn-1", emitter.clone())
        .await
        .expect_err("the agent did not confirm the close");

    let message = err.to_string();
    assert!(message.contains("may still be running"), "{message}");
    assert!(message.contains(cause), "{message}");
    assert!(manager
        .persistent_sessions
        .lock()
        .await
        .contains_key("conn-1"));
    assert!(
        emitter.events().iter().all(|e| e.state != "stopped"),
        "a failed stop must not report the session stopped"
    );

    manager
        .stop_persistent_session("conn-1", emitter.clone())
        .await
        .expect("the retry closes it on the agent");
    assert_eq!(
        closes(&agent),
        vec![vec!["agent-1", "remote-1"], vec!["agent-1", "remote-1"]]
    );
    assert!(manager.persistent_sessions.lock().await.is_empty());
    assert_eq!(emitter.events().pop().unwrap().state, "stopped");
}

#[tokio::test]
async fn stop_through_a_live_entry_reports_a_refused_close() {
    assert_live_entry_stop_failure_is_reported(
        Step::fail("close refused by the agent"),
        "close refused by the agent",
    )
    .await;
}

#[tokio::test]
async fn stop_through_a_live_entry_reports_an_unanswered_close() {
    assert_live_entry_stop_failure_is_reported(unanswered_close(), "got no reply").await;
}
