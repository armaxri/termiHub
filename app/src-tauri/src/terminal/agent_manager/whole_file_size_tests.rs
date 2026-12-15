//! The whole-file size contract over a real agent link (#7663).
//!
//! Against the in-process [`FakeAgentSshd`], over the real connect and I/O
//! task. The fake refuses a request line over the agent's 1 MiB cap the way
//! the real agent does: with an error whose `id` is null, which no pending
//! request can be matched to.
//!
//! - A request too large for the agent is refused on this side, typed as too
//!   large, at once: never sent, never left to wait out the 60 s timeout.
//! - A reply line near the desktop's line cap (a whole-file read at the
//!   agent's cap) is delivered, and the agent link stays up.

use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use serde_json::json;
use termihub_core::errors::FileErrorKind;
use termihub_core::protocol::methods::CONNECTION_FILES_WRITE;

use super::fake_agent_sshd::{FakeAgentSshd, InitBehavior};
use super::{AgentConnectionManager, AgentRpcClient};

/// Ceiling for one step against the loopback fake agent; far below the
/// 60 s request timeout a refused write used to wait out.
const STEP: Duration = Duration::from_secs(20);

/// How soon an oversized request must fail: it never reaches the agent.
const PROMPT: Duration = Duration::from_secs(5);

const AGENT: &str = "agent-whole-file-size";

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

async fn connected() -> (
    FakeAgentSshd,
    Arc<AgentConnectionManager<tauri::test::MockRuntime>>,
    tauri::App<tauri::test::MockRuntime>,
) {
    trust_all_host_keys();
    let server = FakeAgentSshd::serve(InitBehavior::Answer).await;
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

/// A round trip still answers: the agent link is up.
async fn assert_link_up(manager: &Arc<AgentConnectionManager<tauri::test::MockRuntime>>) {
    let m = manager.clone();
    let echoed = tokio::time::timeout(
        STEP,
        tokio::task::spawn_blocking(move || m.send_request(AGENT, "fake.echo", json!({"n": 1}))),
    )
    .await
    .expect("echo settles")
    .expect("echo join")
    .expect("the link is still up");
    assert_eq!(echoed["n"], 1);
}

/// A whole-file write over the agent's line cap fails at once as too large
/// (#7663), instead of hanging until the request times out.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_oversized_write_fails_promptly_as_too_large() {
    let (server, manager, _app) = connected().await;
    let data = base64::engine::general_purpose::STANDARD.encode(vec![7u8; 1024 * 1024]);
    let m = manager.clone();
    let result = tokio::time::timeout(
        PROMPT,
        tokio::task::spawn_blocking(move || {
            m.send_file_request(
                AGENT,
                CONNECTION_FILES_WRITE,
                json!({"connection_id": "s", "path": "/big", "data": data}),
            )
        }),
    )
    .await
    .expect("an oversized write fails promptly, not after the request timeout")
    .expect("write join");

    let err = result.expect_err("too large to send");
    assert_eq!(err.kind(), FileErrorKind::TooLarge, "{err:?}");
    assert!(
        server.requests_for(CONNECTION_FILES_WRITE).is_empty(),
        "never sent"
    );
    assert_link_up(&manager).await;
    manager.disconnect_agent(AGENT).expect("disconnect");
}

/// A reply line just under the desktop's line cap — the largest a whole-file
/// read at the agent's cap produces — is delivered, and the agent link stays
/// up (#7663).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_reply_near_the_line_cap_keeps_the_connection() {
    let (_server, manager, _app) = connected().await;
    // The base64 of an 8 MiB whole-file read.
    let bytes = (8 * 1024 * 1024usize).div_ceil(3) * 4;
    let m = manager.clone();
    let reply = tokio::time::timeout(
        STEP,
        tokio::task::spawn_blocking(move || {
            m.send_request(AGENT, "fake.big_reply", json!({ "bytes": bytes }))
        }),
    )
    .await
    .expect("the reply arrives")
    .expect("reply join")
    .expect("the reply is delivered");
    assert_eq!(reply["data"].as_str().map(str::len), Some(bytes));
    assert_link_up(&manager).await;
    manager.disconnect_agent(AGENT).expect("disconnect");
}
