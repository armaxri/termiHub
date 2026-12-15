//! Terminal input an agent refuses is reported to the desktop, once per
//! session (#7345).
//!
//! The I/O task sent `connection.write` without registering its request id, so
//! the agent's error answer — the session stopped taking input, or another
//! desktop took it over — was dropped and the keys vanished without a word.
//! This drives the shipped path against the in-process [`FakeAgentSshd`]: one
//! agent-hosted tab opened through the production [`SessionManager`], input the
//! fake agent refuses, and the `terminal-input-refused` events that follow.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::test::MockRuntime;
use tauri::{Listener, Manager};
use termihub_core::connection::ConnectionTypeRegistry;

use super::fake_agent_sshd::{FakeAgentSshd, InitBehavior, ACCEPT_INPUT, REFUSE_INPUT};
use super::{AgentConnectionManager, AgentRpcClient};
use crate::session::manager::SessionManager;

/// Ceiling for any one step against the loopback fake agent.
const STEP: Duration = Duration::from_secs(20);

const AGENT: &str = "agent-refused-input";
const TAB: &str = "tab-refused-input";
const NOT_TAKING_INPUT: &str = "Session is not taking input: the write is still pending after 10 s";

fn trust_all_host_keys() {
    use termihub_core::backends::ssh::host_key::{
        set_host_key_verifier, HostKeyInfo, HostKeyVerifier,
    };
    struct TrustAll;
    #[async_trait::async_trait]
    impl HostKeyVerifier for TrustAll {
        async fn verify(&self, _info: &HostKeyInfo) -> bool {
            true
        }
    }
    let _ = set_host_key_verifier(Arc::new(TrustAll));
}

/// Send `input` to the hosted session the way a keystroke is sent.
async fn type_input(
    manager: &Arc<AgentConnectionManager<MockRuntime>>,
    remote: &str,
    input: String,
) {
    let (m, remote) = (manager.clone(), remote.to_string());
    tokio::time::timeout(
        STEP,
        tokio::task::spawn_blocking(move || m.send_session_input(AGENT, &remote, input.as_bytes())),
    )
    .await
    .expect("the input call returns")
    .expect("input join")
    .expect("the input is queued");
}

/// A request round trip: every answer the agent sent before it has been read.
async fn settle(manager: &Arc<AgentConnectionManager<MockRuntime>>) {
    let m = manager.clone();
    tokio::time::timeout(
        STEP,
        tokio::task::spawn_blocking(move || m.send_request(AGENT, "fake.echo", json!({ "n": 1 }))),
    )
    .await
    .expect("request settles")
    .expect("request join")
    .expect("request answered");
    // The event is emitted from a spawned lookup of the hosted session.
    tokio::time::sleep(Duration::from_millis(150)).await;
}

/// Wait until `seen` holds `n` events.
async fn wait_for_events(seen: &Arc<Mutex<Vec<Value>>>, n: usize) {
    let deadline = tokio::time::Instant::now() + STEP;
    while seen.lock().unwrap().len() < n {
        assert!(
            tokio::time::Instant::now() < deadline,
            "expected {n} terminal-input-refused events, saw {:?}",
            seen.lock().unwrap()
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn input_the_agent_refuses_is_reported_once_per_session_until_it_takes_input_again() {
    trust_all_host_keys();
    let server = FakeAgentSshd::serve(InitBehavior::Answer).await;
    let app = tauri::test::mock_app();
    let handle = app.handle().clone();
    let manager = Arc::new(AgentConnectionManager::new(handle.clone()));
    handle.manage(SessionManager::new(
        ConnectionTypeRegistry::new(),
        manager.clone() as Arc<dyn AgentRpcClient>,
    ));

    let (m, cfg) = (manager.clone(), server.agent_config());
    tokio::time::timeout(
        STEP,
        tokio::task::spawn_blocking(move || m.connect_agent(AGENT, &cfg, None)),
    )
    .await
    .expect("connect settles")
    .expect("connect join")
    .expect("the fake agent connects");

    // One agent-hosted tab, opened through the production session path.
    let sessions = handle.state::<SessionManager>();
    tokio::time::timeout(
        STEP,
        sessions.create_connection(
            "shell",
            json!({ "config": {} }),
            Some(AGENT),
            Some(&format!("{TAB}:0")),
            false,
            false,
            handle.clone(),
        ),
    )
    .await
    .expect("the hosted session opens in time")
    .expect("the hosted session opens");
    let hosted = sessions.agent_hosted_sessions(AGENT).await;
    assert_eq!(hosted.len(), 1, "{hosted:?}");
    let (remote, local) = (
        hosted[0].remote_session_id.clone(),
        hosted[0].session_id.clone(),
    );

    let seen: Arc<Mutex<Vec<Value>>> = Arc::default();
    let sink = seen.clone();
    app.handle()
        .listen_any("terminal-input-refused", move |event| {
            if let Ok(payload) = serde_json::from_str::<Value>(event.payload()) {
                sink.lock().unwrap().push(payload);
            }
        });

    // A burst of refused keystrokes: one notice, with the agent's reason and
    // the desktop's session id.
    for _ in 0..3 {
        type_input(
            &manager,
            &remote,
            format!("{REFUSE_INPUT}{NOT_TAKING_INPUT}"),
        )
        .await;
    }
    wait_for_events(&seen, 1).await;
    settle(&manager).await;
    assert_eq!(
        *seen.lock().unwrap(),
        vec![json!({ "sessionId": local, "reason": NOT_TAKING_INPUT })]
    );

    // A session that ended answers "Session not found": its exit tells the
    // user, the dropped input is not reported.
    type_input(
        &manager,
        &remote,
        format!("{REFUSE_INPUT}Session not found"),
    )
    .await;
    settle(&manager).await;
    assert_eq!(seen.lock().unwrap().len(), 1);

    // Once the session took input again, its next refusal is reported anew.
    type_input(&manager, &remote, ACCEPT_INPUT.to_string()).await;
    type_input(
        &manager,
        &remote,
        format!("{REFUSE_INPUT}{NOT_TAKING_INPUT}"),
    )
    .await;
    wait_for_events(&seen, 2).await;
    settle(&manager).await;
    assert_eq!(seen.lock().unwrap().len(), 2);

    manager.disconnect_agent(AGENT).expect("disconnect");
}
