#![cfg(feature = "ssh-test-support")]
//! The SSH connection's Shell field picks the shell the tab runs (#7460).
//!
//! The field was read into `SshConfig.shell` and then ignored: the session
//! always sent a plain `shell` request, so the host's login shell started
//! whatever the user entered. Set, the session now runs the field's text on
//! its PTY (an exec request, as `ssh -t host zsh` does) in place of the login
//! shell. Empty, the login shell starts exactly as before.
//!
//! The in-process server records exec commands and counts shell requests; an
//! exec on a PTY channel runs as an interactive program that echoes input.
//!
//! Its own test binary: the host-key verifier is process-wide and set once.

use std::sync::Arc;
use std::time::{Duration, Instant};

use termihub_core::backends::ssh::host_key::{set_host_key_verifier, HostKeyInfo, HostKeyVerifier};
use termihub_core::backends::ssh::ki_test_server::{
    serve_tcp_login_question, PasswordPolicy, Script, ShellEvent, TcpServer,
};
use termihub_core::backends::ssh::Ssh;
use termihub_core::connection::ConnectionType;

const PASSWORD: &str = "shell-field-pass";

/// A line the user types into the tab.
const TYPED: &[u8] = b"echo hello\n";

/// How long a step may take on a loaded runner; a passing run is far quicker.
const STEP_TIMEOUT: Duration = Duration::from_secs(30);

/// Trusts the throwaway server's host key.
struct TrustAll;

#[async_trait::async_trait]
impl HostKeyVerifier for TrustAll {
    async fn verify(&self, _info: &HostKeyInfo) -> bool {
        true
    }
}

async fn server() -> TcpServer {
    let _ = set_host_key_verifier(Arc::new(TrustAll));
    serve_tcp_login_question(Script {
        rounds: Vec::new(),
        password: PasswordPolicy::Sole(PASSWORD),
    })
    .await
    .expect("serve")
}

/// Settings with no typed setup (no integration, env or X11), so no login
/// shell probe runs: the in-process server does not answer one.
fn settings(server: &TcpServer, shell: &str) -> serde_json::Value {
    serde_json::json!({
        "host": "127.0.0.1",
        "port": server.addr.port(),
        "username": "pi",
        "authMethod": "password",
        "password": PASSWORD,
        "shellIntegration": false,
        "shell": shell,
    })
}

/// Everything the server's shell (or PTY program) received as typed input.
fn typed_input(server: &TcpServer) -> Vec<u8> {
    server
        .observed
        .lock()
        .unwrap()
        .shell_events
        .iter()
        .filter_map(|e| match e {
            ShellEvent::Input(bytes) => Some(bytes.clone()),
            ShellEvent::Resize(..) => None,
        })
        .flatten()
        .collect()
}

/// Poll until `done` holds, or panic naming `what`.
async fn wait_for(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + STEP_TIMEOUT;
    while !done() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// A Shell field runs that shell on the PTY; the login shell never starts.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_shell_field_runs_that_shell_in_place_of_the_login_shell() {
    let server = server().await;
    let mut ssh = Ssh::new();
    ssh.connect(settings(&server, " /bin/zsh -l "))
        .await
        .expect("connect");
    let _output = ssh.subscribe_output();
    let observed = server.observed.clone();
    wait_for("the chosen shell", || {
        observed
            .lock()
            .unwrap()
            .execs
            .iter()
            .any(|c| c == "/bin/zsh -l")
    })
    .await;

    ssh.write(TYPED).expect("type the line");
    wait_for("the typed line", || typed_input(&server).ends_with(b"\n")).await;

    assert_eq!(
        server.observed.lock().unwrap().shells,
        0,
        "the login shell must not start"
    );
    assert_eq!(typed_input(&server), TYPED, "the line reaches the shell");
    ssh.disconnect().await.expect("disconnect");
}

/// An empty Shell field starts the login shell, as before (#7460).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_empty_shell_field_starts_the_login_shell() {
    let server = server().await;
    let mut ssh = Ssh::new();
    ssh.connect(settings(&server, "   "))
        .await
        .expect("connect");
    let _output = ssh.subscribe_output();
    let observed = server.observed.clone();
    wait_for("the login shell", || observed.lock().unwrap().shells == 1).await;

    assert!(
        server.observed.lock().unwrap().execs.is_empty(),
        "no command may run in place of the login shell"
    );
    ssh.disconnect().await.expect("disconnect");
}

/// The internal remote command (agent setup, #7451) wins over the field.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_internal_remote_command_wins_over_the_shell_field() {
    let server = server().await;
    let mut ssh = Ssh::new();
    let mut settings = settings(&server, "/bin/zsh");
    settings["remoteCommand"] = "exec sh".into();
    ssh.connect(settings).await.expect("connect");
    let _output = ssh.subscribe_output();
    let observed = server.observed.clone();
    wait_for("the remote command", || {
        !observed.lock().unwrap().execs.is_empty()
    })
    .await;

    let (execs, shells) = {
        let observed = server.observed.lock().unwrap();
        (observed.execs.clone(), observed.shells)
    };
    assert_eq!(execs, vec!["exec sh".to_string()]);
    assert_eq!(shells, 0);
    ssh.disconnect().await.expect("disconnect");
}
