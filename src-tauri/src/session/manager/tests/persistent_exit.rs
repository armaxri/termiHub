//! A background agent session whose process exits is reported stopped (#7499).
//!
//! The agent says so with a `connection.exit` that carries the exit status (or
//! an end cause). Nothing is left on the host to re-attach to, so the desktop
//! drops the persistent record and emits `persistent-session-state-changed`
//! `stopped` for its connection — the "in background" count and the sidebar
//! then leave it out whether or not its tab is still open. A lost agent link
//! (no cause, no status) keeps the record: the daemon survives that.

use super::*;

use std::time::{Duration, Instant};

use termihub_core::connection::SessionEndCause;

/// Upper bound for one wait. The exit usually lands within milliseconds.
const CEILING: Duration = Duration::from_secs(20);

/// Records the persistent-session events, the agents-region exit folds and
/// the `terminal-exit`s.
#[derive(Clone, Default)]
struct ExitRecorder {
    persistent: Arc<std::sync::Mutex<Vec<PersistentSessionStateEvent>>>,
    agent_exits: Arc<std::sync::Mutex<Vec<(String, String)>>>,
    exits: Arc<std::sync::Mutex<Vec<TerminalExitEvent>>>,
}

impl EventEmitter for ExitRecorder {
    fn emit_output(&self, _event: &TerminalOutputEvent) -> bool {
        true
    }
    fn emit_exit(&self, event: &TerminalExitEvent) {
        self.exits.lock().unwrap().push(event.clone());
    }
    fn emit_persistent_state(&self, event: &PersistentSessionStateEvent) {
        self.persistent.lock().unwrap().push(event.clone());
    }
    fn fold_agent_session_exited(&self, agent_id: &str, remote_session_id: &str) {
        self.agent_exits
            .lock()
            .unwrap()
            .push((agent_id.to_string(), remote_session_id.to_string()));
    }
}

impl ExitRecorder {
    fn states(&self) -> Vec<String> {
        self.persistent
            .lock()
            .unwrap()
            .iter()
            .map(|e| e.state.clone())
            .collect()
    }
}

/// A background shell on `agent-1` for `conn-1`, with its remote session id.
async fn background_agent_shell(manager: &SessionManager, emitter: &ExitRecorder) -> String {
    let session_id = manager
        .start_persistent_session(
            "conn-1",
            "local",
            serde_json::json!({}),
            Some("agent-1"),
            emitter.clone(),
        )
        .await
        .expect("the background session starts");
    let record_remote = manager
        .persistent_sessions
        .lock()
        .await
        .get("conn-1")
        .and_then(|r| r.remote_session_id.clone())
        .expect("the record knows its agent session");
    assert_eq!(
        manager
            .sessions
            .lock()
            .await
            .get(&session_id)
            .and_then(|e| e.remote_session_id.clone()),
        Some(record_remote.clone())
    );
    record_remote
}

/// End the agent session the way the I/O task does on `connection.exit`.
fn end_on_agent(agent: &FakeAgent, cause: Option<SessionEndCause>, status: Option<i32>) {
    agent
        .session_end_slots
        .lock()
        .unwrap()
        .last()
        .expect("the proxy registered its slot")
        .record(cause, status);
    agent.session_outputs.lock().unwrap().clear();
}

async fn wait_until_exited(emitter: &ExitRecorder) {
    let deadline = Instant::now() + CEILING;
    while emitter.exits.lock().unwrap().is_empty() {
        assert!(Instant::now() < deadline, "no terminal-exit");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

async fn wait_for_stopped(manager: &SessionManager, emitter: &ExitRecorder) {
    let deadline = Instant::now() + CEILING;
    while !emitter.states().iter().any(|s| s == "stopped") {
        assert!(Instant::now() < deadline, "no stopped event");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(manager.persistent_sessions.lock().await.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_background_shell_that_exits_on_the_agent_is_reported_stopped() {
    for status in [0, 3] {
        let agent = Arc::new(FakeAgent::session_host());
        let manager = SessionManager::new(ConnectionTypeRegistry::new(), agent.clone());
        let emitter = ExitRecorder::default();
        let remote = background_agent_shell(&manager, &emitter).await;

        end_on_agent(&agent, None, Some(status));

        wait_for_stopped(&manager, &emitter).await;
        let stopped = emitter.persistent.lock().unwrap().last().cloned().unwrap();
        assert_eq!(stopped.connection_id, "conn-1");
        assert_eq!(stopped.state, "stopped");
        assert_eq!(stopped.attached_tab_count, 0);
        assert_eq!(
            *emitter.agent_exits.lock().unwrap(),
            vec![("agent-1".to_string(), remote)],
            "the agents region marks the session exited"
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_background_session_ended_with_a_cause_is_reported_stopped() {
    let agent = Arc::new(FakeAgent::session_host());
    let manager = SessionManager::new(ConnectionTypeRegistry::new(), agent.clone());
    let emitter = ExitRecorder::default();
    background_agent_shell(&manager, &emitter).await;

    end_on_agent(&agent, Some(SessionEndCause::DeviceGone), None);

    wait_for_stopped(&manager, &emitter).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_lost_agent_link_keeps_the_background_session() {
    // No cause and no status: the link dropped, the daemon on the host lives
    // on, and the next attach re-creates the desktop side.
    let agent = Arc::new(FakeAgent::session_host());
    let manager = SessionManager::new(ConnectionTypeRegistry::new(), agent.clone());
    let emitter = ExitRecorder::default();
    background_agent_shell(&manager, &emitter).await;

    end_on_agent(&agent, None, None);

    wait_until_exited(&emitter).await;
    // Give a (wrong) settle the time to land before checking it did not.
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(manager
        .persistent_sessions
        .lock()
        .await
        .contains_key("conn-1"));
    assert!(!emitter.states().iter().any(|s| s == "stopped"));
    assert!(emitter.agent_exits.lock().unwrap().is_empty());
}
