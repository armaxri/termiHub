//! Closing a tab whose agent connect is still in flight cancels it on the
//! agent (#7397).
//!
//! Against the in-process [`FakeAgentSshd`], over the real connect and I/O
//! task: an owned `connection.create` the fake agent holds open (as a
//! connect waits for a one-time code) is cancelled with `request.cancel` by
//! the id it went out with, and its `REQUEST_CANCELLED` answer reaches the
//! caller as [`TerminalError::Cancelled`], not as a failure. An agent that
//! does not advertise `requestCancel` is never sent the request.

use std::sync::Arc;
use std::time::Duration;

use serde_json::json;
use termihub_core::protocol::methods::{CONNECTION_CREATE, REQUEST_CANCEL};

use super::fake_agent_sshd::{FakeAgentSshd, InitBehavior};
use super::AgentConnectionManager;
use crate::utils::errors::TerminalError;

/// Ceiling for one step against the loopback fake agent.
const STEP: Duration = Duration::from_secs(20);

const AGENT: &str = "agent-request-cancel";
const TAB: &str = "tab-request-cancel:0";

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

/// Connect a manager to a fake agent that answers `initialize` per `behavior`.
async fn connected(
    behavior: InitBehavior,
) -> (
    FakeAgentSshd,
    Arc<AgentConnectionManager<tauri::test::MockRuntime>>,
    tauri::App<tauri::test::MockRuntime>,
) {
    trust_all_host_keys();
    let server = FakeAgentSshd::serve(behavior).await;
    let app = tauri::test::mock_app();
    let manager = Arc::new(AgentConnectionManager::new(app.handle().clone()));
    let (m, cfg) = (manager.clone(), server.agent_config());
    tokio::time::timeout(
        STEP,
        tokio::task::spawn_blocking(move || m.connect_agent(AGENT, &cfg, None)),
    )
    .await
    .expect("connect settles")
    .expect("connect join")
    .expect("the fake agent connects");
    (server, manager, app)
}

/// Start an owned create the fake agent holds open, and wait until it has it.
async fn held_create(
    server: &FakeAgentSshd,
    manager: &Arc<AgentConnectionManager<tauri::test::MockRuntime>>,
) -> tokio::task::JoinHandle<Result<super::AgentSessionInfo, TerminalError>> {
    let m = manager.clone();
    let create = tokio::task::spawn_blocking(move || {
        m.create_session_owned(
            AGENT,
            "ssh",
            json!({ "fakeHold": true }),
            None,
            None,
            Some(TAB),
            None,
            false,
        )
    });
    let deadline = tokio::time::Instant::now() + STEP;
    while server.requests_for(CONNECTION_CREATE).is_empty() {
        assert!(
            tokio::time::Instant::now() < deadline,
            "the create reaches the agent"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    create
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn closing_the_tab_cancels_its_create_on_the_agent() {
    let (server, manager, _app) = connected(InitBehavior::AnswerWithRequestCancel).await;
    assert!(manager.get_capabilities(AGENT).unwrap().request_cancel);
    let create = held_create(&server, &manager).await;

    manager.cancel_owned_creates(TAB);

    let result = tokio::time::timeout(STEP, create)
        .await
        .expect("the create ends at once")
        .expect("create join");
    assert!(
        matches!(result, Err(TerminalError::Cancelled)),
        "a cancelled connect is cancelled, not failed: {result:?}"
    );
    // One cancel, naming the create by the id it went out with: the fake
    // agent answers the create only for a matching id.
    assert_eq!(server.requests_for(REQUEST_CANCEL).len(), 1);
    manager.disconnect_agent(AGENT).expect("disconnect");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_agent_without_request_cancel_is_never_sent_one() {
    let (server, manager, _app) = connected(InitBehavior::Answer).await;
    assert!(!manager.get_capabilities(AGENT).unwrap().request_cancel);
    let create = held_create(&server, &manager).await;

    manager.cancel_owned_creates(TAB);
    // Nothing more goes out: a round-trip request proves the queue drained.
    let m = manager.clone();
    tokio::time::timeout(
        STEP,
        tokio::task::spawn_blocking(move || m.send_request(AGENT, "fake.echo", json!({}))),
    )
    .await
    .expect("request settles")
    .expect("request join")
    .expect("request answered");
    assert!(server.requests_for(REQUEST_CANCEL).is_empty());

    manager.disconnect_agent(AGENT).expect("disconnect");
    let result = tokio::time::timeout(STEP, create)
        .await
        .expect("the create ends with the connection")
        .expect("create join");
    assert!(result.is_err(), "{result:?}");
}
