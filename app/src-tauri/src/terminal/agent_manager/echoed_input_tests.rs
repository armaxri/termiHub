//! A large paste into an agent session whose shell echoes it never hangs the
//! agent connection (#7294).
//!
//! The I/O task awaited each write to the agent's channel while nothing read
//! that channel. The agent's echo (many small `connection.output` messages)
//! filled russh's queue for the channel, russh's connection task waited for
//! room there, stopped taking the task's sends, and the write waited for
//! good: every tab, request and file browser on the agent froze. The paste
//! here is past the agent's SSH window, so the writes wait on the window
//! while the echo piles up.

use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use serde_json::json;

use super::fake_agent_sshd::{FakeAgentSshd, InitBehavior};
use super::AgentConnectionManager;

/// Ceiling for one connect or request against the loopback fake agent.
const STEP: Duration = Duration::from_secs(20);

/// Ceiling for the whole paste to reach the agent.
const PASTE_CEILING: Duration = Duration::from_secs(90);

/// Lines in the paste: about 3.4 MB, past the agent's 2 MiB window.
const PASTE_LINES: usize = 200_000;

const AGENT: &str = "agent-echo";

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

/// Input bytes the fake agent has received through `connection.write`.
fn typed_bytes(server: &FakeAgentSshd) -> usize {
    let b64 = base64::engine::general_purpose::STANDARD;
    server
        .requests_for(termihub_core::protocol::methods::CONNECTION_WRITE)
        .iter()
        .filter_map(|params| params["data"].as_str().and_then(|d| b64.decode(d).ok()))
        .map(|data| data.len())
        .sum()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_paste_the_agent_echoes_reaches_it_whole_and_the_agent_stays_responsive() {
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

    let paste: Vec<u8> = (0..PASTE_LINES)
        .map(|n| format!("echo AGENT:{n}\r"))
        .collect::<String>()
        .into_bytes();
    let expected = paste.len();
    let m = manager.clone();
    let writer =
        tokio::task::spawn_blocking(move || m.send_session_input(AGENT, "remote-1", &paste));

    let deadline = tokio::time::Instant::now() + PASTE_CEILING;
    while typed_bytes(&server) < expected {
        assert!(
            tokio::time::Instant::now() < deadline,
            "the agent saw {} of {expected} pasted bytes: the connection hung",
            typed_bytes(&server)
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(typed_bytes(&server), expected);
    tokio::time::timeout(STEP, writer)
        .await
        .expect("the paste call returns")
        .expect("paste join")
        .expect("the paste is accepted");

    // The connection still answers requests.
    let m = manager.clone();
    tokio::time::timeout(
        STEP,
        tokio::task::spawn_blocking(move || m.send_request(AGENT, "fake.echo", json!({ "n": 1 }))),
    )
    .await
    .expect("request settles")
    .expect("request join")
    .expect("request answered");
    manager.disconnect_agent(AGENT).expect("disconnect");
}
