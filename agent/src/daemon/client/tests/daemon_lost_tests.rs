//! A session daemon lost without an `MSG_EXITED` is reported to the desktop
//! (#7300).
//!
//! Before the fix the reader only cleared `alive` on an EOF, a read error or a
//! heartbeat reap: no `connection.exit` was sent, so the tab stayed
//! "Connected" and dropped every keystroke.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;

use super::super::*;
use super::recording_exit_hook;
use crate::daemon::heartbeat::HEARTBEAT_REAP_BOUND;

type NotificationRx = tokio::sync::mpsc::UnboundedReceiver<JsonRpcNotification>;

/// Every notification the reader sent, in order.
fn drain(rx: &mut NotificationRx) -> Vec<JsonRpcNotification> {
    let mut sent = Vec::new();
    while let Ok(n) = rx.try_recv() {
        sent.push(n);
    }
    sent
}

/// Assert `sent` is exactly one `connection.exit` for a lost daemon.
fn assert_one_daemon_lost_exit(sent: &[JsonRpcNotification]) {
    let exits: Vec<_> = sent
        .iter()
        .filter(|n| n.method == CONNECTION_EXIT)
        .collect();
    assert_eq!(exits.len(), 1, "exactly one connection.exit: {sent:?}");
    let exit: ConnectionExitNotification =
        serde_json::from_value(exits[0].params.clone()).expect("a connection.exit payload");
    assert_eq!(
        exit,
        ConnectionExitNotification {
            session_id: "sess".to_owned(),
            exit_code: None,
            end_cause: Some(SessionEndCause::IoError),
            exit_status: None,
        }
    );
}

/// Run the plain reader over `reader` until it returns.
async fn run_reader(reader: BoxedReader, alive: &Arc<AtomicBool>) -> NotificationRx {
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let (on_exit, _ran) = recording_exit_hook();
    reader_loop(
        reader,
        "sess",
        &tx,
        alive,
        Arc::new(Mutex::new(None)),
        on_exit,
    )
    .await;
    rx
}

/// The daemon vanishes (killed, panicked): its socket closes with no
/// `MSG_EXITED`. The desktop must hear one `connection.exit`.
#[tokio::test]
async fn daemon_socket_closed_without_exit_sends_one_connection_exit() {
    let (client_sock, server_sock) = tokio::io::duplex(64 * 1024);
    drop(server_sock);
    let alive = Arc::new(AtomicBool::new(true));

    let mut rx = run_reader(Box::new(client_sock), &alive).await;

    assert!(!alive.load(Ordering::SeqCst));
    assert_one_daemon_lost_exit(&drain(&mut rx));
}

/// Output the daemon sent before it died still reaches the desktop first.
#[tokio::test]
async fn daemon_lost_exit_follows_the_output_sent_before_it() {
    let (client_sock, mut server_sock) = tokio::io::duplex(64 * 1024);
    protocol::write_frame_async(&mut server_sock, MSG_OUTPUT, b"last words")
        .await
        .unwrap();
    drop(server_sock);
    let alive = Arc::new(AtomicBool::new(true));

    let mut rx = run_reader(Box::new(client_sock), &alive).await;

    let sent = drain(&mut rx);
    assert_eq!(
        sent.first().map(|n| n.method.as_str()),
        Some(CONNECTION_OUTPUT)
    );
    assert_eq!(
        sent.last().map(|n| n.method.as_str()),
        Some(CONNECTION_EXIT)
    );
    assert_one_daemon_lost_exit(&sent);
}

/// A frame cut off mid-way (the daemon died while writing) is a read error,
/// reported the same way.
#[tokio::test]
async fn daemon_frame_read_error_sends_one_connection_exit() {
    let (client_sock, mut server_sock) = tokio::io::duplex(64 * 1024);
    // A frame header announcing 100 payload bytes, then end-of-stream.
    server_sock
        .write_all(&[MSG_OUTPUT, 0, 0, 0, 100, b'x'])
        .await
        .unwrap();
    drop(server_sock);
    let alive = Arc::new(AtomicBool::new(true));

    let mut rx = run_reader(Box::new(client_sock), &alive).await;

    assert!(!alive.load(Ordering::SeqCst));
    assert_one_daemon_lost_exit(&drain(&mut rx));
}

/// A daemon reaped by the heartbeat as wedged (it stays connected but answers
/// nothing) ends the tab too, instead of leaving it "Connected".
#[tokio::test(start_paused = true)]
async fn daemon_reaped_by_the_heartbeat_sends_one_connection_exit() {
    let (client_sock, _daemon) = tokio::io::duplex(64 * 1024);
    let (read_half, write_half) = tokio::io::split(client_sock);
    let writer: BoxedWriter = Box::new(write_half);
    let writer: DaemonWriterHandle = Arc::new(Mutex::new(Some(writer)));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let alive = Arc::new(AtomicBool::new(true));
    let (on_exit, _ran) = recording_exit_hook();

    tokio::time::timeout(
        HEARTBEAT_REAP_BOUND + Duration::from_secs(60),
        reader_loop_with_heartbeat(Box::new(read_half), writer, true, &tx, &alive, on_exit),
    )
    .await
    .expect("the heartbeat reaps a silent daemon");

    assert!(!alive.load(Ordering::SeqCst));
    assert_one_daemon_lost_exit(&drain(&mut rx));
}

/// A real exit followed by the daemon closing its socket is one exit, with
/// the daemon's own code and no "lost" cause.
#[tokio::test]
async fn a_clean_exit_is_not_reported_as_a_lost_daemon() {
    let (client_sock, mut server_sock) = tokio::io::duplex(64 * 1024);
    protocol::write_frame_async(
        &mut server_sock,
        MSG_EXITED,
        &protocol::encode_exit(Some(0), None),
    )
    .await
    .unwrap();
    drop(server_sock);
    let alive = Arc::new(AtomicBool::new(true));

    let mut rx = run_reader(Box::new(client_sock), &alive).await;

    let sent = drain(&mut rx);
    assert_eq!(sent.len(), 1, "{sent:?}");
    let exit: ConnectionExitNotification = serde_json::from_value(sent[0].params.clone()).unwrap();
    assert_eq!(exit.end_cause, None);
}

/// A session this worker closed itself clears `alive` before it drops the
/// connection: the EOF that follows is not a lost daemon.
#[tokio::test]
async fn a_session_closed_by_this_worker_reports_no_lost_daemon() {
    let (client_sock, server_sock) = tokio::io::duplex(64 * 1024);
    drop(server_sock);
    let alive = Arc::new(AtomicBool::new(false));

    let mut rx = run_reader(Box::new(client_sock), &alive).await;

    assert!(drain(&mut rx).is_empty());
}
