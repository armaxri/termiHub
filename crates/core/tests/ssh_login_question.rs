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
//! An ordinary SSH tab keeps its login shell, so the session's own typed setup
//! (the env fallback, X11, shell integration) must not reach such a question
//! either (#7461): it waits until the question is answered and a prompt is up.
//! [`serve_tcp_posix_login`] answers the shell probe as a POSIX host, so the
//! session really types that setup.
//!
//! Its own test binary: the host-key verifier is process-wide and set once.

use std::sync::Arc;
use std::time::{Duration, Instant};

use termihub_core::backends::ssh::host_key::{set_host_key_verifier, HostKeyInfo, HostKeyVerifier};
use termihub_core::backends::ssh::ki_test_server::{
    serve_tcp_login_question, serve_tcp_posix_login, PasswordPolicy, Script, ShellEvent, TcpServer,
    LOGIN_PROMPT, LOGIN_QUESTION,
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

fn script() -> Script {
    Script {
        rounds: Vec::new(),
        password: PasswordPolicy::Sole(PASSWORD),
    }
}

async fn server() -> TcpServer {
    let _ = set_host_key_verifier(Arc::new(TrustAll));
    serve_tcp_login_question(script()).await.expect("serve")
}

/// A POSIX host whose login shell asks [`LOGIN_QUESTION`] first when `asks`.
async fn posix_server(asks: bool) -> TcpServer {
    let _ = set_host_key_verifier(Arc::new(TrustAll));
    serve_tcp_posix_login(script(), asks).await.expect("serve")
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

/// The env var an ordinary SSH tab sets, typed as the fallback (#7461).
const ENV_LINE: &[u8] = b" export TERMIHUB_7461='set'";

/// How long the session is watched for typing into a pending question: well
/// past the first prompt's settle time, the moment setup used to be typed.
const QUIET_WINDOW: Duration = Duration::from_millis(1500);

/// An ordinary SSH tab with an env var, shell integration on or off.
fn tab_settings(server: &TcpServer, shell_integration: bool) -> serde_json::Value {
    let mut settings = settings(server, None);
    settings["shellIntegration"] = shell_integration.into();
    settings["env"] = serde_json::json!({ "TERMIHUB_7461": "set" });
    settings
}

/// Collects a session's output until `needle` shows.
async fn wait_for_output(
    output: &mut termihub_core::connection::OutputReceiver,
    seen: &mut Vec<u8>,
    needle: &str,
) {
    wait_for(needle, || {
        while let Ok(chunk) = output.try_recv() {
            seen.extend_from_slice(&chunk);
        }
        String::from_utf8_lossy(seen).contains(needle)
    })
    .await;
}

/// The session's setup on a tab whose login shell asks a question first:
/// nothing is typed while it waits, the user's answer reaches it, and the
/// setup follows at the prompt.
async fn setup_waits_for_the_login_question(shell_integration: bool) {
    let server = posix_server(true).await;
    let mut ssh = Ssh::new();
    ssh.connect(tab_settings(&server, shell_integration))
        .await
        .expect("connect");
    let mut output = ssh.subscribe_output();
    let mut seen = Vec::new();
    wait_for_output(&mut output, &mut seen, LOGIN_QUESTION).await;

    tokio::time::sleep(QUIET_WINDOW).await;
    {
        let observed = server.observed.lock().unwrap();
        assert!(
            observed.question_answers.is_empty(),
            "the setup answered the login question: {:?}",
            String::from_utf8_lossy(&observed.question_answers)
        );
    }
    assert!(
        typed_input(&server).is_empty(),
        "nothing may be typed while the question waits: {:?}",
        String::from_utf8_lossy(&typed_input(&server))
    );

    // The user answers; the login goes on to its prompt, where the setup runs.
    ssh.write(b"n").expect("answer the question");
    wait_for("the setup line", || {
        typed_input(&server)
            .windows(ENV_LINE.len())
            .any(|w| w == ENV_LINE)
    })
    .await;
    assert_eq!(server.observed.lock().unwrap().question_answers, b"n");
    assert!(
        typed_input(&server).starts_with(ENV_LINE),
        "the setup arrives whole: {:?}",
        String::from_utf8_lossy(&typed_input(&server))
    );
    ssh.disconnect().await.expect("disconnect");
}

/// #7461: with shell integration off the setup (the env fallback) used to be
/// typed once the question's output settled, so its first byte answered it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn env_setup_waits_for_a_login_question_without_shell_integration() {
    setup_waits_for_the_login_question(false).await;
}

/// The same with shell integration on: its line is typed with the env one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn env_setup_waits_for_a_login_question_with_shell_integration() {
    setup_waits_for_the_login_question(true).await;
}

/// No question: the setup is typed at the first prompt, as before, well
/// before the gate's cap.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn env_setup_is_typed_at_the_first_prompt_when_nothing_asks() {
    let server = posix_server(false).await;
    let mut ssh = Ssh::new();
    let started = Instant::now();
    ssh.connect(tab_settings(&server, false))
        .await
        .expect("connect");
    let mut output = ssh.subscribe_output();
    let mut seen = Vec::new();
    wait_for_output(&mut output, &mut seen, LOGIN_PROMPT).await;
    wait_for("the setup line", || {
        typed_input(&server).starts_with(ENV_LINE)
    })
    .await;
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "typed at the prompt, not at the cap: {:?}",
        started.elapsed()
    );
    assert!(server.observed.lock().unwrap().question_answers.is_empty());
    ssh.disconnect().await.expect("disconnect");
}
