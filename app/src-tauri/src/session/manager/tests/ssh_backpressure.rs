//! Heavy echoed input never hangs an SSH session, its jump-host siblings or
//! the backend (#7294).
//!
//! russh queues a channel's incoming messages (100) and its connection task
//! waits for room there before it reads on; it takes outgoing messages from
//! a second queue (10). A session that waits on a send while it reads nothing
//! hangs its whole connection. The shell here echoes every typed line as its
//! own message, the way a PTY echoes a paste, so a paste of many lines comes
//! back as far more messages than any queue holds.

use super::ssh_exit_status::{trust_all_host_keys, PASSWORD};
use super::*;

use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use termihub_core::backends::ssh::ki_test_server::{
    serve_tcp, serve_tcp_line_echo, PasswordPolicy, Script, ShellEvent, TcpServer,
};
use termihub_core::backends::ssh::Ssh;
use termihub_core::connection::OutputReceiver;

/// Lines in one paste: their echo is hundreds of times what russh queues.
pub(super) const PASTE_LINES: usize = 50_000;

/// Upper bound for a paste to go through and come back. It usually takes a
/// few seconds in a debug build.
pub(super) const PASTE_CEILING: Duration = Duration::from_secs(90);

fn script() -> Script {
    Script {
        rounds: Vec::new(),
        password: PasswordPolicy::Sole(PASSWORD),
    }
}

/// A slow link's window: a paste waits on window adjusts while its echo
/// comes back.
pub(super) const SLOW_WINDOW: u32 = 64 * 1024;

/// russh's default window (2 MiB).
const DEFAULT_WINDOW: u32 = 2 * 1024 * 1024;

/// A shell that echoes each line as its own message, with `window`.
pub(super) async fn line_echo_server(window: u32) -> TcpServer {
    trust_all_host_keys();
    serve_tcp_line_echo(script(), window)
        .await
        .expect("start the in-process SSH server")
}

/// `lines` lines of `tag`, as one paste.
pub(super) fn paste(tag: &str, lines: usize) -> Vec<u8> {
    (0..lines)
        .map(|n| format!("echo {tag}:{n}\r"))
        .collect::<String>()
        .into_bytes()
}

/// Settings for a session to `server`, through `jump` when given.
fn settings(server: &TcpServer, jump: Option<&TcpServer>) -> serde_json::Value {
    let mut settings = serde_json::json!({
        "host": "127.0.0.1",
        "port": server.addr.port(),
        "username": "backpressure-user",
        "authMethod": "password",
        "password": PASSWORD,
        "shellIntegration": false,
    });
    if let Some(jump) = jump {
        settings["proxyJump"] = serde_json::json!([{
            "host": "127.0.0.1",
            "port": jump.addr.port(),
            "username": "gateway-user",
            "authMethod": "password",
            "password": PASSWORD,
        }]);
    }
    settings
}

/// An open SSH session to `server`, through `jump` when given.
pub(super) async fn open(server: &TcpServer, jump: Option<&TcpServer>) -> Ssh {
    let mut backend = Ssh::new();
    backend
        .connect(settings(server, jump))
        .await
        .expect("the SSH session opens");
    backend
}

/// Read `output` the way the terminal does, counting the bytes.
pub(super) fn drain(mut output: OutputReceiver) -> Arc<AtomicUsize> {
    let received = Arc::new(AtomicUsize::new(0));
    let counter = received.clone();
    tokio::spawn(async move {
        while let Some(chunk) = output.recv().await {
            counter.fetch_add(chunk.len(), Ordering::SeqCst);
        }
    });
    received
}

/// Input bytes the server's shells have seen so far.
pub(super) fn typed_bytes(server: &TcpServer) -> usize {
    server
        .observed
        .lock()
        .unwrap()
        .shell_events
        .iter()
        .map(|event| match event {
            ShellEvent::Input(data) => data.len(),
            ShellEvent::Resize(..) => 0,
        })
        .sum()
}

/// Wait until `done` holds, failing with `what` at `ceiling`.
pub(super) async fn wait_for(ceiling: Duration, what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + ceiling;
    while !done() {
        assert!(Instant::now() < deadline, "{what}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// Behind one jump host, a session pasting far more than any queue holds
/// goes through and leaves a sibling session on the same gateway responsive.
/// The target's channel task waited on a send without reading, and its
/// connection task waited on a write to the gateway channel without reading
/// it; either parked the target connection, which stopped reading its
/// gateway channel, parked the gateway and froze every session behind it.
#[tokio::test(flavor = "multi_thread")]
async fn a_saturated_session_behind_a_jump_host_does_not_freeze_its_sibling() {
    trust_all_host_keys();
    let gateway = serve_tcp(script()).await.expect("start the gateway");
    // A wide window, so the gateway channel carries enough echo to fill its
    // queues.
    let target = line_echo_server(DEFAULT_WINDOW).await;
    let saturated = open(&target, Some(&gateway)).await;
    let sibling = open(&target, Some(&gateway)).await;
    let saturated_output = drain(saturated.subscribe_output());
    let mut sibling_output = sibling.subscribe_output();

    // Past the server's 2 MiB window, so the paste waits on the window while
    // its echo piles up.
    let big = paste("SATURATE", PASTE_LINES * 3);
    saturated.write(&big).expect("paste");
    // Let the paste's echo pile up before the sibling types.
    tokio::time::sleep(Duration::from_millis(300)).await;
    sibling.write(b"echo SIBLING\r").expect("type");

    let mut seen = Vec::new();
    // It comes back within milliseconds; a frozen gateway never answers.
    let deadline = Instant::now() + Duration::from_secs(20);
    while !String::from_utf8_lossy(&seen).contains("echo SIBLING") {
        let left = deadline.saturating_duration_since(Instant::now());
        match tokio::time::timeout(left, sibling_output.recv()).await {
            Ok(Some(chunk)) => seen.extend(chunk),
            Ok(None) => panic!("the sibling session ended"),
            Err(_) => panic!("the sibling's echo never came back: the gateway froze"),
        }
    }

    wait_for(
        PASTE_CEILING,
        "the saturated session's paste never came back",
        || saturated_output.load(Ordering::SeqCst) >= big.len(),
    )
    .await;
}

/// Shell sessions whose output nobody reads (paused tabs), more of them than
/// the runtime has workers, leave the backend running. Each one's channel
/// task held a worker in a blocking send to its reader thread, so with all
/// workers held nothing else ran (resume included).
#[test]
fn more_paused_sessions_than_workers_do_not_stall_the_backend() {
    const WORKERS: usize = 2;
    const TABS: usize = WORKERS * 2;
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(WORKERS)
        .enable_all()
        .build()
        .expect("runtime");

    let (server, tabs, big) = rt.block_on(async {
        // A wide window, so the paste is sent while the output backs up.
        let server = line_echo_server(DEFAULT_WINDOW).await;
        let mut tabs = Vec::new();
        for _ in 0..TABS {
            let backend = open(&server, None).await;
            // Subscribed, never read: the tab is paused.
            let output = backend.subscribe_output();
            tabs.push((backend, output));
        }
        let big = paste("PAUSED", PASTE_LINES / 4);
        for (backend, _) in &tabs {
            backend.write(&big).expect("paste");
        }
        (server, tabs, big)
    });
    // Let every tab's output back up.
    std::thread::sleep(Duration::from_secs(2));

    let (tx, rx) = std::sync::mpsc::channel();
    rt.spawn(async move {
        let _ = tx.send(());
    });
    let responsive = rx.recv_timeout(Duration::from_secs(10)).is_ok();
    if !responsive {
        // The workers are wedged for good; do not wait for them.
        rt.shutdown_background();
        panic!("the runtime ran nothing while {TABS} tabs were paused");
    }

    // Resumed, every paste goes through.
    let expected = big.len() * TABS;
    let finished = rt.block_on(async {
        let mut backends = Vec::new();
        let mut counters = Vec::new();
        for (backend, output) in tabs {
            counters.push(drain(output));
            backends.push(backend);
        }
        let deadline = Instant::now() + PASTE_CEILING;
        while Instant::now() < deadline {
            let echoed = counters
                .iter()
                .all(|c| c.load(Ordering::SeqCst) >= big.len());
            if typed_bytes(&server) >= expected && echoed {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        false
    });
    rt.shutdown_background();
    assert!(finished, "a resumed tab's paste never finished");
}
