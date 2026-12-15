use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};

use super::*;

const TOKEN: &str = "test-token";

async fn listener() -> TcpListener {
    TcpListener::bind("127.0.0.1:0").await.expect("bind")
}

async fn accept_into(listener: &TcpListener, handshakes: &mut Handshakes) {
    let (stream, peer) = listener.accept().await.expect("accept");
    handshakes.start(stream, peer);
}

async fn authenticate(stream: &mut TcpStream) -> String {
    let line = format!(
        "{{\"jsonrpc\":\"2.0\",\"id\":0,\"method\":\"auth\",\"params\":{{\"token\":\"{TOKEN}\"}}}}\n"
    );
    stream.write_all(line.as_bytes()).await.expect("write");
    let mut reader = BufReader::new(stream);
    let mut answer = String::new();
    reader.read_line(&mut answer).await.expect("read");
    answer
}

#[tokio::test]
async fn keepalive_is_enabled_on_accepted_sockets() {
    let listener = listener().await;
    let addr = listener.local_addr().expect("addr");
    let _client = TcpStream::connect(addr).await.expect("connect");
    let (stream, _) = listener.accept().await.expect("accept");
    enable_keepalive(&stream).expect("enable keepalive");
    assert!(socket2::SockRef::from(&stream)
        .keepalive()
        .expect("read SO_KEEPALIVE"));
}

#[tokio::test]
async fn a_silent_peer_does_not_hold_up_a_valid_handshake() {
    let listener = listener().await;
    let addr = listener.local_addr().expect("addr");
    let mut handshakes = Handshakes::new(ListenAuthToken::from_plaintext(TOKEN));

    let _silent = TcpStream::connect(addr).await.expect("connect silent");
    accept_into(&listener, &mut handshakes).await;

    let mut valid = TcpStream::connect(addr).await.expect("connect valid");
    accept_into(&listener, &mut handshakes).await;
    let answer = tokio::spawn(async move { authenticate(&mut valid).await });

    // Well inside the 10 s handshake window the silent peer is still holding.
    let client = tokio::time::timeout(Duration::from_secs(3), handshakes.next())
        .await
        .expect("the valid client waited behind the silent peer")
        .expect("valid client authenticated");
    assert_eq!(client.peer.ip(), addr.ip());
    let answer = answer.await.expect("join");
    assert!(answer.contains("\"authenticated\":true"), "{answer}");
}

#[tokio::test]
async fn a_wrong_token_yields_no_client() {
    let listener = listener().await;
    let addr = listener.local_addr().expect("addr");
    let mut handshakes = Handshakes::new(ListenAuthToken::from_plaintext(TOKEN));

    let mut intruder = TcpStream::connect(addr).await.expect("connect");
    accept_into(&listener, &mut handshakes).await;
    intruder
        .write_all(
            b"{\"jsonrpc\":\"2.0\",\"id\":0,\"method\":\"auth\",\"params\":{\"token\":\"x\"}}\n",
        )
        .await
        .expect("write");
    let outcome = tokio::time::timeout(Duration::from_secs(3), handshakes.next())
        .await
        .expect("handshake finished");
    assert!(outcome.is_none());
}

#[tokio::test]
async fn the_oldest_pending_handshake_is_evicted_past_the_bound() {
    let listener = listener().await;
    let addr = listener.local_addr().expect("addr");
    let mut handshakes = Handshakes::new(ListenAuthToken::from_plaintext(TOKEN));

    let mut silent = Vec::new();
    for _ in 0..MAX_PENDING_HANDSHAKES {
        silent.push(TcpStream::connect(addr).await.expect("connect"));
        accept_into(&listener, &mut handshakes).await;
    }
    // One more: the first silent peer is evicted and its socket closed.
    let _extra = TcpStream::connect(addr).await.expect("connect");
    accept_into(&listener, &mut handshakes).await;

    let evicted = tokio::time::timeout(Duration::from_secs(3), handshakes.next())
        .await
        .expect("the evicted handshake finished");
    assert!(evicted.is_none());

    let mut buf = [0u8; 1];
    let read = tokio::time::timeout(
        Duration::from_secs(3),
        tokio::io::AsyncReadExt::read(&mut silent[0], &mut buf),
    )
    .await
    .expect("the evicted peer's socket was closed");
    assert!(matches!(read, Ok(0) | Err(_)), "{read:?}");
}
