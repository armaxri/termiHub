#![cfg(all(feature = "telnet", feature = "ssh-test-support"))]
//! A telnet connection reaches its server through the shared Jump host
//! route (#9147), the `proxyJump` chain SSH, RDP and VNC use (#9101).
//!
//! The jump hosts are the in-process SSH server (`ki_test_server`), which
//! relays `direct-tcpip` channels to loopback; the telnet server is a plain
//! loopback listener. No Docker. The test proves the bytes really ride the
//! SSH forward: the telnet server sees its peer connect only after the hop
//! has authenticated, greets the client through it, receives typed input,
//! and sees the connection close when the telnet session disconnects.
//!
//! Its own test binary: the host-key verifier and the known_hosts override
//! are process-wide and set once.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;
use std::time::{Duration, Instant};

use termihub_core::backends::ssh::host_key::{
    set_host_key_verifier, set_known_hosts_file_override, HostKeyInfo, HostKeyVerifier,
};
use termihub_core::backends::ssh::ki_test_server::{serve_tcp, PasswordPolicy, Script, TcpServer};
use termihub_core::backends::telnet::Telnet;
use termihub_core::connection::{ConnectionType, OutputReceiver};

const HOP_PASSWORD: &str = "hop-s3cret";
const GREETING: &str = "console-behind-the-bastion";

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

/// Trust the in-process jump host and read an empty known_hosts instead of
/// the machine's own files.
fn trust_the_test_server() {
    let dir = tempfile::tempdir().expect("tempdir").keep();
    let _ = set_known_hosts_file_override(dir.join("known_hosts"));
    let _ = set_host_key_verifier(Arc::new(TrustAll));
}

async fn jump_host() -> TcpServer {
    serve_tcp(Script {
        rounds: Vec::new(),
        password: PasswordPolicy::Sole(HOP_PASSWORD),
    })
    .await
    .expect("serve the jump host")
}

fn hop(server: &TcpServer, user: &str) -> serde_json::Value {
    serde_json::json!({
        "host": "127.0.0.1", "port": server.addr.port(), "username": user,
        "authMethod": "password", "password": HOP_PASSWORD,
    })
}

/// A loopback telnet server that accepts one client, greets it and hands the
/// accepted socket back.
fn telnet_server() -> (u16, std::thread::JoinHandle<TcpStream>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let port = listener.local_addr().expect("addr").port();
    let accept = std::thread::spawn(move || {
        let (mut peer, _) = listener.accept().expect("accept");
        peer.write_all(format!("{GREETING}\r\n").as_bytes())
            .expect("greet");
        peer.set_read_timeout(Some(STEP_TIMEOUT))
            .expect("read timeout");
        peer
    });
    (port, accept)
}

/// Read output until it contains `needle`, or panic.
async fn output_contains(rx: &mut OutputReceiver, needle: &str) {
    let mut seen = Vec::new();
    let deadline = Instant::now() + STEP_TIMEOUT;
    while !String::from_utf8_lossy(&seen).contains(needle) {
        let left = deadline.saturating_duration_since(Instant::now());
        match tokio::time::timeout(left, rx.recv()).await {
            Ok(Some(chunk)) => seen.extend_from_slice(&chunk),
            Ok(None) => panic!("output ended before {needle:?}"),
            Err(_) => panic!("timed out waiting for {needle:?}"),
        }
    }
}

/// Read from the telnet server's socket until `needle` arrived (the client's
/// negotiation offer comes first), or panic.
fn server_receives(peer: &mut TcpStream, needle: &[u8]) {
    let mut seen = Vec::new();
    let mut buf = [0u8; 256];
    while !seen.windows(needle.len()).any(|w| w == needle) {
        let n = peer.read(&mut buf).expect("server read");
        assert!(n > 0, "the client closed before sending {needle:?}");
        seen.extend_from_slice(&buf[..n]);
    }
}

/// Read until the client's side of the connection is closed.
fn server_sees_close(peer: &mut TcpStream) {
    let mut buf = [0u8; 256];
    loop {
        match peer.read(&mut buf) {
            Ok(0) => return,
            Ok(_) => {}
            // A reset is a close too.
            Err(e) if e.kind() != std::io::ErrorKind::WouldBlock => return,
            Err(e) => panic!("the connection stayed open: {e}"),
        }
    }
}

async fn round_trip(chain: serde_json::Value, servers: &[&TcpServer]) {
    let (port, accept) = telnet_server();
    let mut telnet = Telnet::new();
    telnet
        .connect(serde_json::json!({
            // Reached from the innermost hop, not from here.
            "host": "127.0.0.1", "port": port,
            "proxyJump": chain,
        }))
        .await
        .expect("connect through the jump host");
    let mut peer = accept.join().expect("accept thread");
    let mut output = telnet.subscribe_output();
    output_contains(&mut output, GREETING).await;
    for server in servers {
        assert!(
            server.observed.lock().unwrap().authenticated >= 1,
            "every hop signs in"
        );
    }

    telnet.write(b"show version\r").expect("type");
    server_receives(&mut peer, b"show version");

    telnet.disconnect().await.expect("disconnect");
    server_sees_close(&mut peer);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn telnet_connects_through_one_jump_host() {
    trust_the_test_server();
    let bastion = jump_host().await;
    round_trip(serde_json::json!([hop(&bastion, "one-hop")]), &[&bastion]).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn telnet_connects_through_a_two_hop_chain() {
    trust_the_test_server();
    let edge = jump_host().await;
    let inner = jump_host().await;
    round_trip(
        serde_json::json!([hop(&edge, "edge-user"), hop(&inner, "inner-user")]),
        &[&edge, &inner],
    )
    .await;
}
