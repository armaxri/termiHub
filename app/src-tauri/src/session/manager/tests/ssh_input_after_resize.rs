//! What is typed right behind a resize reaches an SSH shell whole and after it
//! (#6074).
//!
//! A Windows host lost the first character of a line typed behind two quick
//! resizes (`cho` for `echo`). The whole path from `send_input` to the server
//! runs here, so a loss or a reordering on our side of the wire would show.
//!
//! A Windows OpenSSH host also gets the resize nudge (#6364) right behind each
//! resize, before the typed line; any other host gets exactly what was sent.

use super::ssh_exit_status::{open_tab, server, server_identified_as, CEILING, PASSWORD};
use super::*;

use std::time::{Duration, Instant};

use termihub_core::backends::ssh::ki_test_server::{ShellEvent, TcpServer};
use termihub_core::backends::ssh::resize_nudge::RESIZE_NUDGE;
use termihub_core::backends::ssh::Ssh;

use std::sync::atomic::Ordering;

use super::ssh_backpressure::{
    drain, line_echo_server, open, paste, typed_bytes, wait_for, PASTE_CEILING, PASTE_LINES,
    SLOW_WINDOW,
};
use crate::session::registry::build_desktop_registry;

/// Resize/type rounds, each one resize pair (a panel closing and opening) and
/// the line typed behind it.
const ROUNDS: u16 = 50;

#[tokio::test(flavor = "multi_thread")]
async fn a_line_typed_behind_a_resize_reaches_the_shell_whole_and_after_it() {
    // russh's own identification: not Windows OpenSSH, so no nudge, not a
    // byte more than was typed (#6364).
    type_behind_resizes(server().await, false).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_windows_openssh_host_gets_the_nudge_behind_each_resize() {
    let server = server_identified_as("SSH-2.0-OpenSSH_for_Windows_9.5").await;
    type_behind_resizes(server, true).await;
}

/// Lines typed faster than the session sends them, each echoed by the
/// shell: far more echoes than russh queues for one channel (100) come back
/// before the session has sent the last line (it hung after about 220 here).
const BURST: usize = 5000;

/// A burst of typed lines all reaches a shell that echoes every one
/// (#6364's nudge made this the daily Windows red, run 48514747856).
///
/// The session's channel task took queued input before the server's output,
/// so with input queued it read nothing; once the library's buffer for the
/// channel was full its connection task waited for room there and stopped
/// taking the task's sends, and the task waited on a send: the session hung.
/// Each line is queued straight on the backend, faster than any send.
#[tokio::test(flavor = "multi_thread")]
async fn a_burst_of_lines_the_shell_echoes_all_reaches_it() {
    let server = server().await;
    let mut backend = Ssh::new();
    backend
        .connect(serde_json::json!({
            "host": "127.0.0.1",
            "port": server.addr.port(),
            "username": "exit-status-user",
            "authMethod": "password",
            "password": PASSWORD,
            "shellIntegration": false,
        }))
        .await
        .expect("the SSH session opens");
    // Whatever the shell prints is read, as the terminal would.
    let mut output = backend.subscribe_output();
    tokio::spawn(async move { while output.recv().await.is_some() {} });

    let mut expected = Vec::new();
    for n in 0..BURST {
        let line = format!("echo BURST:{n}\r");
        backend.write(line.as_bytes()).expect("type");
        expected.push(ShellEvent::Input(line.into_bytes()));
    }

    let deadline = Instant::now() + CEILING;
    loop {
        let seen = server.observed.lock().unwrap().shell_events.clone();
        if seen.len() >= expected.len() {
            assert_eq!(seen, expected);
            return;
        }
        assert!(
            Instant::now() < deadline,
            "the shell saw {} of {} lines",
            seen.len(),
            expected.len()
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// The burst above as one paste (#7294): its echo comes back as one message
/// per line, far past what the session's channel task once took in while a
/// send waited (256), so the task stopped reading and the session hung for
/// good. A paste of any size now goes through and comes back whole.
#[tokio::test(flavor = "multi_thread")]
async fn a_paste_whose_echo_is_far_past_any_queue_all_reaches_the_shell_and_back() {
    let server = line_echo_server(SLOW_WINDOW).await;
    let backend = open(&server, None).await;
    let received = drain(backend.subscribe_output());

    let big = paste("BURST", PASTE_LINES);
    backend.write(&big).expect("paste");

    wait_for(
        PASTE_CEILING,
        "the shell did not see the whole paste",
        || typed_bytes(&server) >= big.len(),
    )
    .await;
    wait_for(
        PASTE_CEILING,
        "the paste's echo did not all come back",
        || received.load(Ordering::SeqCst) >= big.len(),
    )
    .await;
    assert_eq!(typed_bytes(&server), big.len());
}

/// Resize and type `ROUNDS` times; the shell must see exactly that, in order,
/// with the resize nudge right behind each resize when `nudged`.
async fn type_behind_resizes(server: TcpServer, nudged: bool) {
    let manager = SessionManager::new(build_desktop_registry(), Arc::new(FakeAgent::offline()));
    let emitter = MockEventEmitter::new();
    let session_id = open_tab(&manager, &emitter, &server, false).await;
    // The initial size, if any: only what this test sends is compared.
    let mut expected = server.observed.lock().unwrap().shell_events.clone();

    for round in 0..ROUNDS {
        for rows in [36, 31] {
            manager.resize(&session_id, 85, rows).await.expect("resize");
            expected.push(ShellEvent::Resize(85, u32::from(rows)));
            if nudged {
                expected.push(ShellEvent::Input(RESIZE_NUDGE.to_vec()));
            }
        }
        let line = format!("echo ROUND:{round}:$((40+2)):\r");
        manager
            .send_input(&session_id, line.as_bytes())
            .await
            .expect("type");
        expected.push(ShellEvent::Input(line.into_bytes()));
    }

    let deadline = Instant::now() + CEILING;
    loop {
        let seen = server.observed.lock().unwrap().shell_events.clone();
        if seen.len() >= expected.len() {
            assert_eq!(seen, expected);
            return;
        }
        assert!(Instant::now() < deadline, "the shell saw only {seen:?}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}
