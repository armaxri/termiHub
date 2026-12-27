//! `connection.telnetBreak` against a real telnet session (#9568): the agent
//! hosts the telnet backend in-process and the break reaches a loopback
//! server as `IAC BRK`.

use super::*;

use std::io::Read;
use std::net::TcpListener;
use std::time::Duration;

#[tokio::test(flavor = "multi_thread")]
async fn telnet_break_writes_iac_brk_to_the_server() {
    let handler = make_handler();
    dispatch(&handler, "initialize", init_params(), 1).await;

    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let port = listener.local_addr().expect("local_addr").port();
    let created = dispatch(
        &handler,
        "connection.create",
        json!({ "type": "telnet", "config": { "host": "127.0.0.1", "port": port } }),
        2,
    )
    .await;
    let session_id = created["result"]["session_id"]
        .as_str()
        .unwrap_or_else(|| panic!("telnet session should open: {created}"))
        .to_string();
    // The desktop attaches right after the create; the attach holds it.
    let attached = dispatch(
        &handler,
        "connection.attach",
        json!({ "session_id": session_id }),
        3,
    )
    .await;
    assert!(attached.get("error").is_none(), "attach: {attached}");
    let (mut peer, _) = listener.accept().expect("accept");
    peer.set_read_timeout(Some(Duration::from_secs(20)))
        .expect("read timeout");
    // The opening offer: `IAC WILL NAWS`, `IAC DO SGA`.
    let mut offer = [0u8; 6];
    peer.read_exact(&mut offer).expect("read the opening offer");

    let r = dispatch(
        &handler,
        pm::CONNECTION_TELNET_BREAK,
        json!({ "session_id": session_id }),
        4,
    )
    .await;
    assert_eq!(r["result"], json!({}), "{r}");

    let mut brk = [0u8; 2];
    peer.read_exact(&mut brk).expect("read the break");
    assert_eq!(brk, [255, 243], "IAC BRK");
}

#[tokio::test]
async fn telnet_break_on_an_unknown_session_is_not_found() {
    let (handler, _) = make_handler_with_manager();
    dispatch(&handler, "initialize", init_params(), 1).await;
    let r = dispatch(
        &handler,
        pm::CONNECTION_TELNET_BREAK,
        json!({ "session_id": "no-such-session" }),
        2,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::SESSION_NOT_FOUND, "{r}");
}
