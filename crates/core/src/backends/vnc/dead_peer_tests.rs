//! A VNC server that goes silent ends the session as an ordinary, retryable
//! drop within the shared TCP keepalive bound (#7302).
//!
//! RFB has no heartbeat: an idle server legitimately answers nothing to the
//! outstanding incremental update request, so the session relies on the
//! kernel's keepalive verdict. A loopback peer always answers keepalive probes,
//! so the test stands in for the kernel: [`KeepaliveSocket`] fails the next read
//! with `ETIMEDOUT` once the peer has been silent for
//! [`TcpKeepalivePolicy::dead_peer_bound`] — what the OS does with the policy
//! set by [`crate::net::enable_tcp_keepalive`] (its socket options are asserted
//! in `net.rs` and `tunnel.rs`). The driver must then end without a fatal
//! reason, which the graphical supervisor turns into `Reconnecting`
//! (`drop_reconnects_reattaches_pumps_and_resends_size` in src-tauri).

use std::future::Future;
use std::io;
use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, DuplexStream, ReadBuf};
use tokio::time::{Instant, Sleep};
use vnc::PixelFormat;

use super::*;
use crate::net::TcpKeepalivePolicy;

/// A client socket as the kernel runs it under the keepalive policy: every
/// byte from the peer restarts the clock, and once the peer has been silent
/// for the policy's bound the pending read fails with `TimedOut`.
struct KeepaliveSocket {
    inner: DuplexStream,
    deadline: Pin<Box<Sleep>>,
}

impl KeepaliveSocket {
    fn new(inner: DuplexStream) -> Self {
        Self {
            inner,
            deadline: Box::pin(tokio::time::sleep(TcpKeepalivePolicy::dead_peer_bound())),
        }
    }
}

impl AsyncRead for KeepaliveSocket {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let before = buf.filled().len();
        match Pin::new(&mut self.inner).poll_read(cx, buf) {
            Poll::Ready(Ok(())) => {
                if buf.filled().len() > before {
                    let next = Instant::now() + TcpKeepalivePolicy::dead_peer_bound();
                    self.deadline.as_mut().reset(next);
                }
                Poll::Ready(Ok(()))
            }
            Poll::Ready(Err(e)) => Poll::Ready(Err(e)),
            Poll::Pending => match self.deadline.as_mut().poll(cx) {
                Poll::Ready(()) => Poll::Ready(Err(io::Error::from(io::ErrorKind::TimedOut))),
                Poll::Pending => Poll::Pending,
            },
        }
    }
}

impl AsyncWrite for KeepaliveSocket {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.inner).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}

/// An RFB 3.8 server with no authentication that completes the handshake,
/// then stays connected but never sends another byte: the network to it is
/// gone. It drains what the client sends so the client never blocks on writes.
async fn silent_rfb_server(mut s: DuplexStream) {
    let mut version = [0u8; 12];
    s.write_all(b"RFB 003.008\n").await.unwrap();
    s.read_exact(&mut version).await.unwrap();
    // One security type: None (1). The client picks it.
    s.write_all(&[1, 1]).await.unwrap();
    assert_eq!(s.read_u8().await.unwrap(), 1);
    // SecurityResult OK, then the client's ClientInit (shared flag).
    s.write_all(&0u32.to_be_bytes()).await.unwrap();
    s.read_u8().await.unwrap();
    // ServerInit: 64×48, 32 bpp / depth 24 true colour, name "silent".
    let mut init = Vec::new();
    init.extend_from_slice(&64u16.to_be_bytes());
    init.extend_from_slice(&48u16.to_be_bytes());
    init.extend_from_slice(&[32, 24, 0, 1]);
    for max in [255u16, 255, 255] {
        init.extend_from_slice(&max.to_be_bytes());
    }
    init.extend_from_slice(&[16, 8, 0, 0, 0, 0]);
    init.extend_from_slice(&6u32.to_be_bytes());
    init.extend_from_slice(b"silent");
    s.write_all(&init).await.unwrap();

    let mut sink = [0u8; 1024];
    while matches!(s.read(&mut sink).await, Ok(n) if n > 0) {}
}

fn shared() -> Arc<VncShared> {
    Arc::new(VncShared {
        clipboard: VncClipboard::default(),
        ptr_x: AtomicU32::new(0),
        ptr_y: AtomicU32::new(0),
        view_only: false,
        show_remote_cursor: true,
        pixels: PixelConverter::new(PixelFormat::rgba()).unwrap(),
        failure: StdMutex::new(None),
        desktop: StdMutex::new(DesktopSize::new(desktop_size::ResolutionMode::Server)),
        held_keys: StdMutex::default(),
    })
}

#[tokio::test(start_paused = true)]
async fn a_silent_peer_ends_the_session_as_a_drop_within_the_keepalive_bound() {
    let bound = TcpKeepalivePolicy::dead_peer_bound();
    let (client_end, server_end) = tokio::io::duplex(64 * 1024);
    let server = tokio::spawn(silent_rfb_server(server_end));

    let client = VncConnector::new(KeepaliveSocket::new(client_end))
        .set_version(VncVersion::RFB38)
        .set_auth_method(async { Ok::<_, VncError>(String::new()) })
        .set_pixel_format(PixelFormat::rgba())
        .allow_shared(true)
        .add_encoding(VncEncoding::Raw)
        .build()
        .unwrap()
        .try_start()
        .await
        .expect("handshake with the silent server")
        .finish()
        .unwrap();

    let shared = shared();
    let (frame_tx, mut frame_rx) = mpsc::channel(CHANNEL_DEPTH);
    let (cursor_tx, _cursor_rx) = mpsc::channel(CHANNEL_DEPTH);
    let started = Instant::now();
    let task = tokio::spawn(drive_guarded(
        shared.clone(),
        drive(
            client,
            shared.clone(),
            CancellationToken::new(),
            frame_tx,
            cursor_tx,
        ),
    ));

    // The frame stream closing is what the supervisor reads as the drop.
    tokio::time::timeout(bound + Duration::from_secs(5), async {
        while frame_rx.recv().await.is_some() {}
    })
    .await
    .expect("a silent peer must end the session within the keepalive bound");
    let elapsed = started.elapsed();
    assert!(
        elapsed >= bound && elapsed <= bound + Duration::from_secs(1),
        "ended after {elapsed:?}, bound {bound:?}"
    );
    task.await.expect("driver ends cleanly");
    // No typed reason: an ordinary transport drop the supervisor retries,
    // not a terminal protocol failure.
    assert!(shared.fatal_error().is_none(), "{:?}", shared.fatal_error());
    server.abort();
}
