//! Tests for the Docker session's initial-command cue and shell hook (#9504).

use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::super::{exit, ConnectedState, Docker};
use super::*;
use crate::connection::ConnectionType;
use crate::output::prompt_settle::PROMPT_SETTLE;
use crate::output::setup_echo::{SETUP_DONE_MARK, SETUP_DONE_PRINTF_OCTAL};

const PROMPT: &[u8] = b"root@box:/# ";

fn settled_after(start: Instant) -> Instant {
    start + PROMPT_SETTLE + Duration::from_millis(1)
}

#[test]
fn bash_zsh_auto_and_plain_sh_take_the_hook_other_programs_do_not() {
    for shell in [
        None,
        Some(""),
        Some("bash"),
        Some("/bin/zsh"),
        Some("sh"),
        Some("ash"),
    ] {
        assert!(hook_line(shell).is_some(), "{shell:?}");
    }
    for shell in [Some("fish"), Some("/usr/bin/python3"), Some("pwsh")] {
        assert!(hook_line(shell).is_none(), "{shell:?}");
    }
}

#[test]
fn the_hook_line_is_one_hidden_line_that_ends_with_the_done_mark() {
    let line = hook_line(None).unwrap();
    assert!(line.starts_with(' '), "kept out of the history: {line}");
    assert!(
        line.ends_with(&format!("{SETUP_DONE_PRINTF_OCTAL}\n")),
        "{line}"
    );
    assert_eq!(line.matches('\n').count(), 1, "one typed line");
    assert!(line.contains("__termihub_osc7"), "carries the hook: {line}");
}

/// Run the hook line in a real shell (non-interactive, scratch HOME) and
/// return its stdout and stderr, or `None` when the host lacks the shell.
#[cfg(unix)]
fn run_in(shell: &str) -> Option<(Vec<u8>, String)> {
    let home = tempfile::tempdir().unwrap();
    let out = std::process::Command::new(shell)
        .arg("-c")
        .arg(hook_line(Some(shell)).unwrap())
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", home.path())
        .env("HISTFILE", home.path().join("history"))
        .output()
        .ok()?;
    assert!(out.status.success(), "{shell}: {out:?}");
    Some((
        out.stdout,
        String::from_utf8_lossy(&out.stderr).into_owned(),
    ))
}

/// The line parses and runs without an error in bash, zsh and a plain sh
/// (dash where the host has it), and always prints the end mark the echo
/// filter waits for.
#[cfg(unix)]
#[test]
fn the_hook_line_runs_cleanly_in_bash_zsh_and_plain_sh() {
    let mut ran = 0;
    for shell in [
        "/bin/bash",
        "/bin/zsh",
        "/bin/sh",
        "/bin/dash",
        "/usr/bin/dash",
    ] {
        if !std::path::Path::new(shell).exists() {
            continue;
        }
        let (stdout, stderr) = run_in(shell).expect("spawn");
        assert!(stderr.is_empty(), "{shell} printed an error: {stderr}");
        assert!(stdout.ends_with(SETUP_DONE_MARK), "{shell}: {stdout:?}");
        ran += 1;
    }
    assert!(ran >= 2, "no shells to run the hook in");
}

/// In bash the hook is really installed: the prompt hook is defined and
/// PROMPT_COMMAND runs it.
#[cfg(unix)]
#[test]
fn the_hook_line_installs_the_prompt_hook_in_bash() {
    if !std::path::Path::new("/bin/bash").exists() {
        return;
    }
    let script = format!(
        "{}type __termihub_osc7 >/dev/null && echo \"PC=$PROMPT_COMMAND\"",
        hook_line(Some("bash")).unwrap()
    );
    let out = std::process::Command::new("/bin/bash")
        .arg("-c")
        .arg(script)
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(stdout.contains("PC=__termihub_osc7"), "{stdout}");
}

#[test]
fn without_the_hook_output_passes_and_the_command_waits_for_a_prompt() {
    let tap = ExecTap::new(None, 80);
    let start = Instant::now();
    assert!(!tap.ready_for_command(start), "no output yet");
    assert_eq!(tap.feed(b"Welcome\r\n", start), b"Welcome\r\n");
    assert!(
        !tap.ready_for_command(settled_after(start)),
        "a line break is no prompt"
    );
    assert_eq!(tap.feed(PROMPT, start), PROMPT);
    assert!(!tap.ready_for_command(start), "not quiet yet");
    assert!(tap.ready_for_command(settled_after(start)));
    assert!(tap.take_hook(start).is_none(), "nothing to type");
}

/// The hook's echo, its output and its end mark never reach the terminal;
/// the initial command waits for the hook, then for the next prompt.
#[test]
fn the_hook_echo_is_hidden_and_the_command_waits_for_it() {
    let line = hook_line(Some("bash")).unwrap();
    let tap = ExecTap::new(Some(line.clone()), 200);
    let start = Instant::now();
    assert_eq!(tap.feed(PROMPT, start), PROMPT);
    assert!(
        !tap.ready_for_command(settled_after(start)),
        "the hook goes in first"
    );

    let typed = tap.take_hook(settled_after(start)).expect("the hook line");
    assert_eq!(typed, line.as_bytes());
    assert!(tap.take_hook(start).is_none(), "typed once");

    // The shell echoes the line, runs it and prints its end mark.
    let t = settled_after(start);
    let mut echo = line.trim_end().as_bytes().to_vec();
    echo.extend_from_slice(b"\r\n");
    let mut shown = tap.feed(&echo, t);
    shown.extend(tap.feed(SETUP_DONE_MARK, t));
    shown.extend(tap.feed(PROMPT, t));
    // The redrawn prompt is measured until it goes quiet.
    let later = t + Duration::from_secs(1);
    shown.extend(tap.poll(later));
    shown.extend(tap.flush());
    let text = String::from_utf8_lossy(&shown);
    assert!(
        !text.contains("__termihub_osc7"),
        "the echo showed: {text:?}"
    );
    assert!(
        !shown
            .windows(SETUP_DONE_MARK.len())
            .any(|w| w == SETUP_DONE_MARK),
        "the end mark showed"
    );
    assert!(text.contains("root@box"), "the prompt is shown: {text:?}");
    assert!(tap.ready_for_command(later + PROMPT_SETTLE));
}

/// Nothing is typed blind: without a prompt the hook is skipped after its
/// cap, and the initial command no longer waits for it.
#[tokio::test(start_paused = true)]
async fn the_hook_is_skipped_without_a_prompt() {
    let tap = ExecTap::new(hook_line(None), 80);
    let alive = Arc::new(AtomicBool::new(true));
    let typed = Arc::new(std::sync::Mutex::new(Vec::new()));
    let sink = typed.clone();
    type_hook_when_ready(tap.clone(), alive, move |line| async move {
        sink.lock().unwrap().push(line);
    })
    .await;
    assert!(typed.lock().unwrap().is_empty(), "typed without a prompt");
    assert!(
        tap.take_hook(Instant::now()).is_none(),
        "the hook was dropped"
    );
}

#[tokio::test]
async fn the_hook_is_typed_once_the_prompt_settles() {
    let tap = ExecTap::new(hook_line(None), 80);
    tap.feed(PROMPT, Instant::now());
    let alive = Arc::new(AtomicBool::new(true));
    let typed = Arc::new(std::sync::Mutex::new(Vec::new()));
    let sink = typed.clone();
    tokio::time::timeout(
        Duration::from_secs(5),
        type_hook_when_ready(tap, alive, move |line| async move {
            sink.lock().unwrap().push(line);
        }),
    )
    .await
    .expect("typed after the prompt settled");
    assert_eq!(typed.lock().unwrap().len(), 1);
}

/// A Docker session with an exec whose stdin is the returned receiver.
fn session_with(tap: Arc<ExecTap>) -> Option<(Docker, tokio::sync::mpsc::Receiver<Vec<u8>>)> {
    let client = bollard::Docker::connect_with_local_defaults().ok()?;
    let (stdin_tx, stdin_rx) = tokio::sync::mpsc::channel::<Vec<u8>>(8);
    let mut docker = Docker::new();
    docker.state = Some(ConnectedState {
        client,
        container_id: "termihub-9504-hook-test-nonexistent".to_string(),
        exec_id: "none".to_string(),
        manage_container: false,
        remove_on_exit: false,
        alive: Arc::new(AtomicBool::new(true)),
        exit_status: exit::ExitStatusSlot::default(),
        stdin_tx,
        tap,
        // Already "disconnected": dropping it touches no container.
        disconnected: true,
    });
    Some((docker, stdin_rx))
}

/// The session owner times a Docker connection's initial command by the
/// session's prompt probe (#9504): it reports the prompt once the exec's
/// output settled there.
#[tokio::test]
async fn the_prompt_probe_reports_a_settled_prompt() {
    assert!(
        Docker::new().prompt_probe().is_none(),
        "no probe before connect"
    );
    let tap = ExecTap::new(None, 80);
    let Some((docker, _stdin)) = session_with(tap.clone()) else {
        return; // no client constructable here
    };
    let probe = docker
        .prompt_probe()
        .expect("a connected session has a probe");
    assert!(!probe(), "no prompt yet");
    tap.feed(PROMPT, Instant::now());
    tokio::time::sleep(PROMPT_SETTLE + Duration::from_millis(50)).await;
    assert!(probe(), "the settled prompt counts");
}

/// Keys typed before the hook went in send the hook first, so the two
/// never interleave.
#[tokio::test]
async fn input_before_the_hook_sends_the_hook_first() {
    let line = hook_line(Some("bash")).unwrap();
    let Some((docker, mut stdin)) = session_with(ExecTap::new(Some(line.clone()), 80)) else {
        return;
    };
    docker.write(b"ls\n").unwrap();
    docker.write(b"pwd\n").unwrap();
    assert_eq!(stdin.recv().await.unwrap(), line.as_bytes());
    assert_eq!(stdin.recv().await.unwrap(), b"ls\n");
    assert_eq!(stdin.recv().await.unwrap(), b"pwd\n");
}
