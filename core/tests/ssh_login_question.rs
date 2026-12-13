#![cfg(feature = "ssh-test-support")]
//! A command run in place of the login shell is not eaten by a login-time
//! question (#7451).
//!
//! Agent setup typed its commands into the host's interactive login shell. On
//! a host whose login shell first asks something that reads one key (the
//! oh-my-zsh update check's `[Y/n]`), that question swallowed the first
//! character of the typed line: the transcript showed
//! `command not found: cho`, and a line starting with `y` would have started
//! an update. With `remoteCommand` the SSH session runs that command on its
//! PTY (an exec request) instead of the login shell, so nothing asks first.
//!
//! The in-process server's login shell asks
//! [`LOGIN_QUESTION`] and takes the first typed key as its answer.
//!
//! Its own test binary: the host-key verifier is process-wide and set once.

use std::sync::Arc;
use std::time::{Duration, Instant};

use termihub_core::backends::ssh::host_key::{set_host_key_verifier, HostKeyInfo, HostKeyVerifier};
use termihub_core::backends::ssh::ki_test_server::{
    serve_tcp_login_question, PasswordPolicy, Script, ShellEvent, TcpServer, LOGIN_QUESTION,
};
use termihub_core::backends::ssh::Ssh;
use termihub_core::connection::ConnectionType;

const PASSWORD: &str = "login-question-pass";

/// The line agent setup types first.
const TYPED: &[u8] = b"echo 'Preparing termiHub agent setup, please wait...'\n";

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

fn settings(server: &TcpServer, remote_command: Option<&str>) -> serde_json::Value {
    let mut settings = serde_json::json!({
        "host": "127.0.0.1",
        "port": server.addr.port(),
        "username": "pi",
        "authMethod": "password",
        "password": PASSWORD,
        "shellIntegration": false,
    });
    if let Some(command) = remote_command {
        settings["remoteCommand"] = command.into();
    }
    settings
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

/// Wait until the typed line, or what is left of it, reached the host.
async fn wait_for_typed_line(server: &TcpServer) {
    wait_for("the typed line", || typed_input(server).ends_with(b"\n")).await;
}

/// The hazard itself: typed into the login shell, the question takes the
/// first character, and the shell runs `cho …`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_login_shell_question_eats_the_first_typed_character() {
    let server = server().await;
    let mut ssh = Ssh::new();
    ssh.connect(settings(&server, None)).await.expect("connect");
    let mut output = ssh.subscribe_output();
    let mut seen = Vec::new();
    wait_for("the login question", || {
        while let Ok(chunk) = output.try_recv() {
            seen.extend_from_slice(&chunk);
        }
        String::from_utf8_lossy(&seen).contains(LOGIN_QUESTION)
    })
    .await;

    ssh.write(TYPED).expect("type the line");
    wait_for_typed_line(&server).await;

    assert_eq!(server.observed.lock().unwrap().question_answers, b"e");
    assert_eq!(typed_input(&server), &TYPED[1..]);
    ssh.disconnect().await.expect("disconnect");
}

/// With a remote command the session never starts the login shell, so the
/// typed line reaches the command whole and no question takes any of it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_remote_command_runs_in_place_of_the_login_shell() {
    let server = server().await;
    let mut ssh = Ssh::new();
    ssh.connect(settings(&server, Some("exec sh")))
        .await
        .expect("connect");
    let _output = ssh.subscribe_output();
    let observed = server.observed.clone();
    wait_for("the remote command", || {
        observed
            .lock()
            .unwrap()
            .execs
            .iter()
            .any(|c| c == "exec sh")
    })
    .await;

    ssh.write(TYPED).expect("type the line");
    wait_for_typed_line(&server).await;

    let (shells, answers) = {
        let observed = server.observed.lock().unwrap();
        (observed.shells, observed.question_answers.clone())
    };
    assert_eq!(shells, 0, "the login shell must not start");
    assert!(
        answers.is_empty(),
        "nothing may answer a login question: {:?}",
        String::from_utf8_lossy(&answers)
    );
    assert_eq!(typed_input(&server), TYPED, "the line arrives whole");
    ssh.disconnect().await.expect("disconnect");
}
