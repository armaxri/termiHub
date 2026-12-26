#![cfg(feature = "ssh-test-support")]
//! The status-bar monitor of an SSH tab runs on the tab's own connection
//! (#7424).
//!
//! On a host that asks a one-time code (keyboard-interactive), the monitor
//! used to log in a second time, so a moment after the tab connected a second
//! code dialog popped up. Against the in-process keyboard-interactive server
//! the tab signs in once, monitoring and the process table start, and the
//! server still counts exactly one login and the prompter one question.
//!
//! Its own test binary: the keyboard-interactive prompter and the host-key
//! verifier are process-wide and set once.

use std::sync::Arc;
use std::time::{Duration, Instant};

use termihub_core::backends::ssh::host_key::{set_host_key_verifier, HostKeyInfo, HostKeyVerifier};
use termihub_core::backends::ssh::keyboard_interactive::set_keyboard_interactive_prompter;
use termihub_core::backends::ssh::ki_test_server::{
    serve_tcp, PasswordPolicy, Round, Script, ScriptedPrompter, TcpServer,
};
use termihub_core::backends::ssh::Ssh;
use termihub_core::connection::ConnectionType;
use termihub_core::monitoring::HOST_MONITORING_COMMAND;

/// The one-time code the server accepts.
const CODE: &str = "424242";

/// How long a step may take on a loaded runner; a passing run is far quicker.
const STEP_TIMEOUT: Duration = Duration::from_secs(30);

/// How long to watch for a second login once monitoring runs.
const SETTLE: Duration = Duration::from_secs(2);

/// Trusts the throwaway server's host key.
struct TrustAll;

#[async_trait::async_trait]
impl HostKeyVerifier for TrustAll {
    async fn verify(&self, _info: &HostKeyInfo) -> bool {
        true
    }
}

/// A one-time-code host: a single keyboard-interactive round no saved
/// password can answer, so every login asks the prompter.
fn one_time_code_host() -> Script {
    Script {
        rounds: vec![Round::new(vec![("Verification code: ", false)], vec![CODE])],
        password: PasswordPolicy::Disabled,
    }
}

fn settings(server: &TcpServer) -> serde_json::Value {
    serde_json::json!({
        "host": "127.0.0.1",
        "port": server.addr.port(),
        "username": "otp-user",
        "authMethod": "keyboard-interactive",
        "shellIntegration": false,
    })
}

/// Poll until `done` holds, or panic naming `what`.
async fn wait_for(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + STEP_TIMEOUT;
    while !done() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn monitoring_a_one_time_code_tab_asks_for_the_code_once() {
    let _ = set_host_key_verifier(Arc::new(TrustAll));
    // One answer only: a second question would be cancelled, failing the
    // second login it belongs to.
    let prompter = Arc::new(ScriptedPrompter::new(vec![Some(vec![CODE])]));
    assert!(
        set_keyboard_interactive_prompter(prompter.clone()),
        "this binary registers the only prompter"
    );
    let server = serve_tcp(one_time_code_host()).await.expect("serve");

    let mut ssh = Ssh::new();
    ssh.connect(settings(&server))
        .await
        .expect("the tab signs in with the code");
    let _output = ssh.subscribe_output();
    assert_eq!(server.observed.lock().unwrap().authenticated, 1);

    // Monitoring starts on the tab's connection: no login, nothing asked.
    let monitoring = ssh.monitoring_handle().expect("ssh monitors its host");
    let _subscription = monitoring
        .subscribe()
        .await
        .expect("monitoring starts without a second login");
    let observed = server.observed.clone();
    wait_for("the monitoring command on the tab's connection", || {
        observed
            .lock()
            .unwrap()
            .execs
            .iter()
            .any(|c| c == HOST_MONITORING_COMMAND)
    })
    .await;

    // The process table, too.
    let processes = ssh.process_manager().expect("ssh lists processes");
    let execs_before = observed.lock().unwrap().execs.len();
    let listing = tokio::spawn(async move {
        processes
            .list_processes(&termihub_core::monitoring::ProcessListQuery::default())
            .await
    });
    wait_for("the process listing on the tab's connection", || {
        observed.lock().unwrap().execs.len() > execs_before
    })
    .await;
    listing.abort();

    tokio::time::sleep(SETTLE).await;
    assert_eq!(
        server.observed.lock().unwrap().authenticated,
        1,
        "monitoring must not sign in a second time"
    );
    assert_eq!(
        prompter.seen().len(),
        1,
        "the code is asked for once, by the tab"
    );

    monitoring.unsubscribe().await.expect("unsubscribe");
    ssh.disconnect().await.expect("disconnect");
}
