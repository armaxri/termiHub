//! A forwarder outlives a failed `accept()` (REL-19), and its stop closes
//! the connections it is relaying (REL-20), both part of #7297.

use std::sync::atomic::AtomicUsize;
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use super::accept::test_support::FailingAcceptor;
use super::channel::test_support::EchoChannelOpener;
use super::config::{DynamicForwardConfig, LocalForwardConfig};
use super::{DynamicForwarder, LocalForwarder, MAX_CONCURRENT_FORWARDED_CONNECTIONS};

/// Upper bound for one step; each takes milliseconds.
const STEP: Duration = Duration::from_secs(10);

fn local_config() -> LocalForwardConfig {
    LocalForwardConfig {
        local_host: "127.0.0.1".to_string(),
        local_port: 0,
        remote_host: "db.internal".to_string(),
        remote_port: 5432,
    }
}

/// Send `line` through `client` and read its echo back.
async fn round_trip(client: &mut TcpStream, line: &[u8]) {
    client.write_all(line).await.expect("write");
    let mut echoed = vec![0u8; line.len()];
    tokio::time::timeout(STEP, client.read_exact(&mut echoed))
        .await
        .expect("the echo came back in time")
        .expect("read the echo");
    assert_eq!(echoed, line);
}

/// Whether `client`'s connection is closed: a read ends instead of waiting.
async fn closed(client: &mut TcpStream) -> bool {
    let mut buf = [0u8; 16];
    matches!(
        tokio::time::timeout(STEP, client.read(&mut buf)).await,
        Ok(Ok(0)) | Ok(Err(_))
    )
}

/// Accept errors in a row (a client reset before accept, the process out of
/// files) leave the forwarder serving the next connection.
#[tokio::test]
async fn accept_errors_do_not_end_the_local_forwarder() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let addr = listener.local_addr().expect("addr");
    let acceptor = FailingAcceptor {
        listener,
        failures: AtomicUsize::new(3),
        kind: std::io::ErrorKind::ConnectionAborted,
    };
    let mut forwarder = LocalForwarder::start_on(
        acceptor,
        addr,
        &local_config(),
        EchoChannelOpener::new(),
        MAX_CONCURRENT_FORWARDED_CONNECTIONS,
    );
    let mut death = forwarder.take_death_signal().expect("death signal");

    let mut client = TcpStream::connect(addr).await.expect("connect");
    round_trip(&mut client, b"after three failed accepts").await;
    assert!(
        death.try_recv().is_err(),
        "the forwarder ended on an accept error"
    );
}

/// Stopping a local forward closes the connection it is relaying.
#[tokio::test]
async fn stopping_a_local_forward_closes_its_established_connections() {
    let mut forwarder =
        LocalForwarder::start_with_opener(&local_config(), EchoChannelOpener::new())
            .expect("start the forward");
    let mut client = TcpStream::connect(forwarder.local_addr())
        .await
        .expect("connect");
    round_trip(&mut client, b"established").await;

    forwarder.stop();
    assert!(
        closed(&mut client).await,
        "the relay kept running after the tunnel was stopped"
    );
}

/// Stopping a SOCKS forward closes the connection it is relaying.
#[tokio::test]
async fn stopping_a_socks_forward_closes_its_established_connections() {
    let config = DynamicForwardConfig {
        local_host: "127.0.0.1".to_string(),
        local_port: 0,
    };
    let mut forwarder = DynamicForwarder::start_with_opener(&config, EchoChannelOpener::new())
        .expect("start the forward");
    let mut client = TcpStream::connect(forwarder.local_addr())
        .await
        .expect("connect");
    // SOCKS4 CONNECT to 10.0.0.1:80, empty user id.
    client
        .write_all(&[4, 1, 0, 80, 10, 0, 0, 1, 0])
        .await
        .expect("socks request");
    let mut reply = [0u8; 8];
    tokio::time::timeout(STEP, client.read_exact(&mut reply))
        .await
        .expect("the reply came in time")
        .expect("read the reply");
    assert_eq!(reply[1], 0x5A, "the SOCKS4 request was granted");
    round_trip(&mut client, b"established").await;

    forwarder.stop();
    assert!(
        closed(&mut client).await,
        "the relay kept running after the tunnel was stopped"
    );
}
