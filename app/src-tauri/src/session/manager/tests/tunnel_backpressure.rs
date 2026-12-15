//! A forwarded connection or a paused tab whose consumer stops reading stalls
//! only itself, never its SSH connection or a jump host's other sessions
//! (#7297, #7330).
//!
//! russh grants a channel more window as data arrives, then waits for room in
//! the channel's queue (100 messages) before it reads on. A relay that stops
//! reading its channel once the local side stops reading therefore parked the
//! whole connection: every sibling channel froze, and through a shared jump
//! host every session behind it.

use super::ssh_backpressure::{
    drain, line_echo_server, open, paste, wait_for, PASTE_CEILING, PASTE_LINES,
};
use super::ssh_exit_status::{trust_all_host_keys, PASSWORD};
use super::*;

use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use termihub_core::backends::ssh::handler::SshSession;
use termihub_core::backends::ssh::jump_host::{connect_target, GatewayHold};
use termihub_core::backends::ssh::ki_test_server::{serve_tcp, PasswordPolicy, Script, TcpServer};
use termihub_core::config::SshConfig;
use termihub_core::tunnel::{LocalForwardConfig, LocalForwarder};
use tokio::io::AsyncWriteExt;

/// How long a sibling may take to answer. It answers within milliseconds; a
/// parked connection never does.
const ANSWER_CEILING: Duration = Duration::from_secs(20);

fn script() -> Script {
    Script {
        rounds: Vec::new(),
        password: PasswordPolicy::Sole(PASSWORD),
    }
}

/// An in-process SSH server: an echoing shell plus a `direct-tcpip` relay.
async fn server() -> TcpServer {
    trust_all_host_keys();
    serve_tcp(script())
        .await
        .expect("start the in-process SSH server")
}

/// The config of a session to `server`, through `jump` when given.
fn config(server: &TcpServer, jump: Option<&TcpServer>) -> SshConfig {
    let mut settings = serde_json::json!({
        "host": "127.0.0.1",
        "port": server.addr.port(),
        "username": "tunnel-user",
        "authMethod": "password",
        "password": PASSWORD,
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
    serde_json::from_value(settings).expect("an SSH config")
}

/// A session to `server`, through `jump` when given (on the shared gateway).
async fn session(
    server: &TcpServer,
    jump: Option<&TcpServer>,
) -> (Arc<SshSession>, Option<GatewayHold>) {
    let (session, _registry, gateway) = connect_target(&config(server, jump), None)
        .await
        .expect("the SSH session opens");
    (Arc::new(session), gateway)
}

/// A TCP server that writes to every client without end and never reads.
async fn flood_server() -> u16 {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind the flood server");
    let port = listener.local_addr().expect("flood addr").port();
    tokio::spawn(async move {
        while let Ok((mut sock, _)) = listener.accept().await {
            tokio::spawn(async move {
                let chunk = vec![b'x'; 64 * 1024];
                while sock.write_all(&chunk).await.is_ok() {}
            });
        }
    });
    port
}

/// A `-L` forward on `session` to a flood server, with a local client
/// connected that never reads: a pager left open, a paused download.
async fn stalled_forward(session: &Arc<SshSession>) -> (LocalForwarder, tokio::net::TcpStream) {
    let config = LocalForwardConfig {
        local_host: "127.0.0.1".to_string(),
        local_port: 0,
        remote_host: "127.0.0.1".to_string(),
        remote_port: flood_server().await,
    };
    let forwarder = LocalForwarder::start(&config, Arc::clone(session)).expect("start the forward");
    let client = tokio::net::TcpStream::connect(forwarder.local_addr())
        .await
        .expect("connect to the forward");
    // Let the flood fill the local socket and back up into the channel.
    tokio::time::sleep(Duration::from_secs(1)).await;
    (forwarder, client)
}

/// Open a shell on `session`, type a line and wait for its echo.
async fn shell_answers(session: &SshSession, tag: &str) -> bool {
    let line = format!("echo {tag}\r");
    let round_trip = async {
        let mut channel = session.channel_open_session().await.ok()?;
        channel.request_shell(false).await.ok()?;
        channel.data(line.as_bytes()).await.ok()?;
        let mut seen = Vec::new();
        while !String::from_utf8_lossy(&seen).contains(tag) {
            match channel.wait().await? {
                russh::ChannelMsg::Data { data } => seen.extend_from_slice(&data),
                russh::ChannelMsg::Close | russh::ChannelMsg::Eof => return None,
                _ => {}
            }
        }
        Some(())
    };
    matches!(
        tokio::time::timeout(ANSWER_CEILING, round_trip).await,
        Ok(Some(()))
    )
}

/// A forwarded connection whose local client stops reading leaves a shell on
/// the same SSH connection responsive.
#[tokio::test(flavor = "multi_thread")]
async fn a_stalled_forward_does_not_freeze_a_sibling_shell() {
    let server = server().await;
    let (session, _gateway) = session(&server, None).await;
    let (_forwarder, _stalled) = stalled_forward(&session).await;

    assert!(
        shell_answers(&session, "SIBLING-SHELL").await,
        "the sibling shell never answered: the stalled forward froze the connection"
    );
}

/// Behind a jump host, a stalled forward leaves a shell on its own session
/// and a sibling session on the same gateway responsive.
#[tokio::test(flavor = "multi_thread")]
async fn a_stalled_forward_behind_a_jump_host_does_not_freeze_its_siblings() {
    let gateway = server().await;
    let target = server().await;
    let (session, _hold) = session(&target, Some(&gateway)).await;
    let (_forwarder, _stalled) = stalled_forward(&session).await;

    assert!(
        shell_answers(&session, "SAME-SESSION").await,
        "a shell on the forward's own session never answered"
    );
    let sibling = tokio::time::timeout(ANSWER_CEILING, self::session(&target, Some(&gateway)))
        .await
        .expect("a sibling session through the gateway never opened: the gateway froze");
    assert!(
        shell_answers(&sibling.0, "SIBLING-SESSION").await,
        "a sibling session through the gateway never answered"
    );
}

/// Behind one jump host, a tab whose output is paused while it is flooded
/// leaves a sibling tab on the same gateway responsive (#7330), and its own
/// output comes through once it resumes.
#[tokio::test(flavor = "multi_thread")]
async fn a_paused_tab_behind_a_jump_host_does_not_stall_its_sibling() {
    trust_all_host_keys();
    let gateway = server().await;
    let target = line_echo_server(2 * 1024 * 1024).await;
    let paused = open(&target, Some(&gateway)).await;
    let sibling = open(&target, Some(&gateway)).await;
    // Subscribed, never read: the tab is paused.
    let paused_output = paused.subscribe_output();
    let mut sibling_output = sibling.subscribe_output();

    let big = paste("PAUSED", PASTE_LINES);
    paused.write(&big).expect("paste");
    // Let the paused tab's echo back up into the gateway.
    tokio::time::sleep(Duration::from_secs(2)).await;
    sibling.write(b"echo SIBLING\r").expect("type");

    let mut seen = Vec::new();
    let deadline = Instant::now() + ANSWER_CEILING;
    while !String::from_utf8_lossy(&seen).contains("echo SIBLING") {
        let left = deadline.saturating_duration_since(Instant::now());
        match tokio::time::timeout(left, sibling_output.recv()).await {
            Ok(Some(chunk)) => seen.extend(chunk),
            Ok(None) => panic!("the sibling session ended"),
            Err(_) => {
                panic!("the sibling's echo never came back: the paused tab froze the gateway")
            }
        }
    }

    // Resumed, the paused tab's echo all comes through.
    let received = drain(paused_output);
    wait_for(
        PASTE_CEILING,
        "the resumed tab's echo never came back",
        || received.load(Ordering::SeqCst) >= big.len(),
    )
    .await;
}
