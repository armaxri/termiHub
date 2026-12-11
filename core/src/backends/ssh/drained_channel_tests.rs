//! [`DrainedChannel`] against the in-process SSH server's `direct-tcpip`
//! relay (#7297).

use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::*;
use crate::backends::ssh::ki_test_server::{connect, AcceptAnyKey, PasswordPolicy, Script};

const PASSWORD: &str = "drained-pass";

/// Upper bound for one step; each takes milliseconds.
const STEP: Duration = Duration::from_secs(10);

/// An authenticated session to the in-process server.
async fn session() -> russh::client::Handle<AcceptAnyKey> {
    let (mut client, _observed) = connect(Script {
        rounds: Vec::new(),
        password: PasswordPolicy::Sole(PASSWORD),
    })
    .await;
    let auth = client
        .authenticate_password("drained-user", PASSWORD)
        .await
        .expect("authenticate");
    assert!(auth.success(), "password auth must succeed");
    client
}

/// A loopback server that answers each client with `serve`.
async fn target<F, Fut>(serve: F) -> u16
where
    F: Fn(tokio::net::TcpStream) -> Fut + Send + 'static,
    Fut: std::future::Future<Output = ()> + Send + 'static,
{
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let port = listener.local_addr().expect("addr").port();
    tokio::spawn(async move {
        while let Ok((sock, _)) = listener.accept().await {
            tokio::spawn(serve(sock));
        }
    });
    port
}

async fn open(
    client: &russh::client::Handle<AcceptAnyKey>,
    port: u16,
) -> russh::Channel<russh::client::Msg> {
    client
        .channel_open_direct_tcpip("127.0.0.1", u32::from(port), "127.0.0.1", 0)
        .await
        .expect("open direct-tcpip")
}

#[tokio::test(flavor = "multi_thread")]
async fn relays_both_ways_and_ends_at_the_peers_end() {
    let client = session().await;
    let port = target(|mut sock| async move {
        let (mut rd, mut wr) = sock.split();
        let _ = tokio::io::copy(&mut rd, &mut wr).await;
        let _ = wr.shutdown().await;
    })
    .await;
    let mut channel = DrainedChannel::new(open(&client, port).await);

    channel.write_all(b"round trip").await.expect("write");
    channel.shutdown().await.expect("send EOF");
    let mut echoed = Vec::new();
    tokio::time::timeout(STEP, channel.read_to_end(&mut echoed))
        .await
        .expect("the echo ended in time")
        .expect("read the echo");
    assert_eq!(echoed, b"round trip");
}

/// A reader that never reads overflows its buffer: the channel is severed
/// and the reader sees an error, while the connection stays usable.
#[tokio::test(flavor = "multi_thread")]
async fn an_unread_flood_severs_only_its_own_channel() {
    let client = session().await;
    let flood = target(|mut sock| async move {
        let chunk = vec![b'x'; 64 * 1024];
        while sock.write_all(&chunk).await.is_ok() {}
    })
    .await;
    let mut flooded = DrainedChannel::with_limit(open(&client, flood).await, 1024 * 1024);
    let severed = flooded.severed();
    tokio::time::timeout(STEP, severed.cancelled())
        .await
        .expect("the unread channel was severed");

    let mut sink = Vec::new();
    let read = tokio::time::timeout(STEP, flooded.read_to_end(&mut sink))
        .await
        .expect("the read ended in time");
    assert_eq!(
        read.expect_err("an overflowed channel reads as an error")
            .kind(),
        std::io::ErrorKind::ConnectionAborted
    );
    assert!(sink.len() <= 1024 * 1024, "buffered past the limit");

    // The connection still opens and relays another channel.
    let echo = target(|mut sock| async move {
        let (mut rd, mut wr) = sock.split();
        let _ = tokio::io::copy(&mut rd, &mut wr).await;
    })
    .await;
    let mut sibling = DrainedChannel::new(
        tokio::time::timeout(STEP, open(&client, echo))
            .await
            .expect("a sibling channel opened in time"),
    );
    sibling.write_all(b"sibling").await.expect("write");
    let mut back = [0u8; 7];
    tokio::time::timeout(STEP, sibling.read_exact(&mut back))
        .await
        .expect("the sibling answered in time")
        .expect("read");
    assert_eq!(&back, b"sibling");
}
