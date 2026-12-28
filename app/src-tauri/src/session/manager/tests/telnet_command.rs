//! "Send break" (#9546) and "Are you there" (#9570) on a telnet tab: the
//! manager hands the session's backend the command, which reaches the server
//! as `IAC BRK` or `IAC AYT`. Runs the real telnet backend against a loopback
//! server.

use super::*;
use termihub_core::connection::TelnetCommand;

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
async fn send_telnet_command_writes_iac_brk_and_iac_ayt_to_the_server() {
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
        .send_telnet_command(&session_id, TelnetCommand::Break)
        .await
        .expect("break sent");

    let mut brk = [0u8; 2];
    peer.read_exact(&mut brk).expect("read the break");
    assert_eq!(brk, [255, 243], "IAC BRK");

    manager
        .send_telnet_command(&session_id, TelnetCommand::AreYouThere)
        .await
        .expect("AYT sent");
    let mut ayt = [0u8; 2];
    peer.read_exact(&mut ayt).expect("read the AYT");
    assert_eq!(ayt, [0xFF, 0xF6], "IAC AYT");
}

#[tokio::test]
async fn send_telnet_command_on_an_unknown_session_is_not_found() {
    let manager = telnet_manager();
    let err = manager
        .send_telnet_command("no-such-session", TelnetCommand::AreYouThere)
        .await
        .expect_err("unknown session");
    assert!(
        matches!(err, TerminalError::SessionNotFound(_)),
        "got {err:?}"
    );
}
