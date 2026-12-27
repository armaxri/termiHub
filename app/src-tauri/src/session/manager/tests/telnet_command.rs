//! "Send break" on a telnet tab (#9546): the manager hands the session's
//! backend the break, which reaches the server as `IAC BRK`. Runs the real
//! telnet backend against a loopback server.

use super::*;

use std::io::Read;
use std::net::TcpListener;
use std::time::Duration;

fn telnet_manager() -> SessionManager {
    let mut registry = termihub_core::connection::ConnectionTypeRegistry::new();
    registry.register(
        "telnet",
        "Telnet",
        "telnet",
        Box::new(|| Box::new(termihub_core::backends::telnet::Telnet::new())),
    );
    SessionManager::new(registry, Arc::new(FakeAgent::offline()))
}

#[tokio::test(flavor = "multi_thread")]
async fn send_telnet_break_writes_iac_brk_to_the_server() {
    let manager = telnet_manager();
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let addr = listener.local_addr().expect("local_addr");
    let emitter = MockEventEmitter::new();
    let session_id = manager
        .create_connection(
            "telnet",
            serde_json::json!({ "host": addr.ip().to_string(), "port": addr.port() }),
            None,
            Some("tab-b:0"),
            false,
            false,
            emitter,
        )
        .await
        .expect("telnet session should open");
    let (mut peer, _) = listener.accept().expect("accept");
    peer.set_read_timeout(Some(Duration::from_secs(20)))
        .expect("read timeout");
    // The opening offer: `IAC WILL NAWS`, `IAC DO SGA`.
    let mut offer = [0u8; 6];
    peer.read_exact(&mut offer).expect("read the opening offer");

    manager
        .send_telnet_break(&session_id)
        .await
        .expect("break sent");

    let mut brk = [0u8; 2];
    peer.read_exact(&mut brk).expect("read the break");
    assert_eq!(brk, [255, 243], "IAC BRK");
}

#[tokio::test]
async fn send_telnet_break_on_an_unknown_session_is_not_found() {
    let manager = telnet_manager();
    let err = manager
        .send_telnet_break("no-such-session")
        .await
        .expect_err("unknown session");
    assert!(
        matches!(err, TerminalError::SessionNotFound(_)),
        "got {err:?}"
    );
}
