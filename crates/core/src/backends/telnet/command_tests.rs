//! Telnet commands: break (`IAC BRK`, #9546) and Are You There (`IAC AYT`,
//! #9570). The exact bytes on the wire, and the refusal while disconnected.
//! Uses a real loopback TCP peer.

use super::*;
use crate::connection::TelnetCommand;
use std::io::Read;
use std::net::TcpListener;
use std::time::Instant;

/// Upper bound for the peer to see the bytes. They usually arrive at once.
const CEILING: Duration = Duration::from_secs(20);

/// Connect a [`Telnet`] in `mode` to a loopback peer and return both ends.
async fn connect_to_peer(mode: &str) -> (Telnet, TcpStream) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let addr = listener.local_addr().expect("local_addr");
    let accept = std::thread::spawn(move || listener.accept());
    let mut telnet = Telnet::new();
    telnet
        .connect(serde_json::json!({
            "host": addr.ip().to_string(),
            "port": addr.port(),
            "inputMode": mode,
        }))
        .await
        .expect("connect");
    let (peer, _) = accept.join().expect("accept thread").expect("accept");
    peer.set_read_timeout(Some(Duration::from_millis(50)))
        .expect("read timeout");
    (telnet, peer)
}

/// Read from `peer` until what it received ends with `suffix`.
fn read_until_suffix(peer: &mut TcpStream, suffix: &[u8]) -> Vec<u8> {
    let deadline = Instant::now() + CEILING;
    let mut received = Vec::new();
    let mut buf = [0u8; 256];
    while !received.ends_with(suffix) {
        assert!(
            Instant::now() < deadline,
            "peer never received {suffix:?}; got {received:?}"
        );
        match peer.read(&mut buf) {
            Ok(0) => panic!("peer closed; got {received:?}"),
            Ok(n) => received.extend_from_slice(&buf[..n]),
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) => {}
            Err(e) => panic!("peer read failed: {e}"),
        }
    }
    received
}

#[tokio::test]
async fn send_telnet_break_writes_iac_brk() {
    let (telnet, mut peer) = connect_to_peer("character").await;
    // The opening offer comes first; wait for it so the break stands alone.
    read_until_suffix(&mut peer, &[IAC, DO, negotiation::OPT_SGA]);

    telnet
        .send_telnet_command(TelnetCommand::Break)
        .expect("telnet has a break")
        .expect("break sent");

    assert_eq!(read_until_suffix(&mut peer, &[IAC, 243]), vec![255, 243]);
}

#[tokio::test]
async fn send_telnet_break_leaves_line_mode_input_unsent() {
    let (telnet, mut peer) = connect_to_peer("line").await;
    read_until_suffix(&mut peer, &[IAC, WILL, negotiation::OPT_NAWS]);

    // A half-typed line stays in the editor; only the break goes out.
    telnet.write(b"conf").expect("typed");
    telnet
        .send_telnet_command(TelnetCommand::Break)
        .expect("telnet has a break")
        .expect("break sent");
    assert_eq!(read_until_suffix(&mut peer, &[IAC, 243]), vec![IAC, 243]);

    telnet.write(b"\r").expect("enter");
    let line = read_until_suffix(&mut peer, b"conf\r\n");
    assert_eq!(line, b"conf\r\n");
}

#[test]
fn send_telnet_break_while_disconnected_is_refused() {
    let telnet = Telnet::new();
    let result = telnet
        .send_telnet_command(TelnetCommand::Break)
        .expect("telnet has a break");
    assert!(
        matches!(result, Err(SessionError::NotRunning(_))),
        "got {result:?}"
    );
}

#[tokio::test]
async fn send_telnet_command_writes_iac_ayt() {
    let (telnet, mut peer) = connect_to_peer("character").await;
    read_until_suffix(&mut peer, &[IAC, DO, negotiation::OPT_SGA]);

    telnet
        .send_telnet_command(TelnetCommand::AreYouThere)
        .expect("telnet has Are You There")
        .expect("AYT sent");

    assert_eq!(
        read_until_suffix(&mut peer, &[0xFF, 0xF6]),
        vec![0xFF, 0xF6]
    );
}

#[test]
fn send_are_you_there_while_disconnected_is_refused() {
    let telnet = Telnet::new();
    let result = telnet
        .send_telnet_command(TelnetCommand::AreYouThere)
        .expect("telnet has Are You There");
    assert!(
        matches!(result, Err(SessionError::NotRunning(_))),
        "got {result:?}"
    );
}
