//! #7452: after an agent reconnect the status bar lost the host's CPU, Mem
//! and Disk chips. A re-attach rebuilt the session's proxy with placeholder
//! capabilities (no monitoring, no files), so `session_get_capabilities`
//! told the frontend the session could not be monitored. Both re-attach paths
//! must ask the agent what the session can do, as a fresh connect does.

use serde_json::json;

use super::*;
use termihub_core::protocol::methods::CONNECTION_TYPES;

/// An agent that still runs `remote-1` (a shell) and says a shell can be
/// monitored and browsed.
fn reconnected_agent() -> Arc<FakeAgent> {
    Arc::new(
        FakeAgent::offline()
            .always("attach_session", Step::Ok)
            .always("close_session", Step::Ok)
            .always("register_session_output", Step::Ok)
            .always("unregister_session_output", Step::Ok)
            .always(
                "list_sessions",
                Step::Reply(json!([{
                    "session_id": "remote-1",
                    "title": "bash",
                    "type": "local",
                    "status": "running",
                    "attached": false
                }])),
            )
            .always(
                CONNECTION_TYPES,
                Step::Reply(json!({
                    "types": [{
                        "typeId": "local",
                        "displayName": "Local shell",
                        "icon": "terminal",
                        "schema": {"groups": []},
                        "capabilities": {
                            "monitoring": true,
                            "fileBrowser": true,
                            "resize": true,
                            "persistent": true
                        }
                    }]
                })),
            ),
    )
}

async fn assert_monitorable(manager: &SessionManager, session_id: &str) {
    let caps = manager
        .session_capabilities(session_id)
        .await
        .expect("the re-attached session is registered");
    assert!(caps.monitoring, "monitoring must survive the re-attach");
    assert!(caps.file_browser, "files must survive the re-attach");
    let sessions = manager.sessions.lock().await;
    let entry = sessions.get(session_id).expect("entry");
    assert!(
        entry.connection.monitoring().is_some(),
        "the re-attached proxy must offer a monitoring provider"
    );
}

/// A background (persistent) tab re-attached after the agent came back.
#[tokio::test]
async fn persistent_reattach_after_agent_reconnect_keeps_monitoring() {
    let agent = reconnected_agent();
    let mut registry = ConnectionTypeRegistry::new();
    registry.register(
        "mock",
        "Mock",
        "mock",
        Box::new(|| Box::new(MockConnection::default())),
    );
    let manager = SessionManager::new(registry, agent.clone());
    let emitter = MockPersistentEmitter::new();
    let session_id = manager
        .start_persistent_session("conn-1", "mock", json!({}), None, emitter.clone())
        .await
        .unwrap();
    {
        let mut ps = manager.persistent_sessions.lock().await;
        let record = ps.get_mut("conn-1").expect("record");
        record.agent_id = Some("agent-1".to_string());
        record.remote_session_id = Some("remote-1".to_string());
    }
    // The agent dropped: the desktop entry is gone, the record stays.
    manager.sessions.lock().await.remove(&session_id);

    manager
        .attach_persistent_tab("conn-1", "tab-1", emitter.clone())
        .await
        .expect("attach after the agent reconnect");

    assert_monitorable(&manager, &session_id).await;
}

/// A resilient agent tab re-attached by the reconnect redrive.
#[tokio::test]
async fn redrive_reattach_keeps_monitoring() {
    let agent = reconnected_agent();
    let manager = SessionManager::new(ConnectionTypeRegistry::new(), agent.clone());

    let reattach = manager
        .reattach_agent_session("tab-1", "agent-1", "remote-1", MockEventEmitter::new())
        .await
        .expect("re-attach");

    assert_monitorable(&manager, &reattach.session_id).await;
}

/// An agent that no longer lists the session keeps the defaults: the
/// re-attach itself still succeeds.
#[tokio::test]
async fn reattach_of_an_unlisted_session_still_attaches() {
    let agent = Arc::new(
        FakeAgent::offline()
            .always("attach_session", Step::Ok)
            .always("register_session_output", Step::Ok)
            .always("unregister_session_output", Step::Ok)
            .always("list_sessions", Step::Reply(json!([]))),
    );
    let manager = SessionManager::new(ConnectionTypeRegistry::new(), agent);

    let reattach = manager
        .reattach_agent_session("tab-1", "agent-1", "remote-1", MockEventEmitter::new())
        .await
        .expect("re-attach");

    let caps = manager
        .session_capabilities(&reattach.session_id)
        .await
        .expect("registered");
    assert!(!caps.monitoring);
}
