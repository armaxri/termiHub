//! The byte stream a session behind a jump host runs over (#7294).
//!
//! A session behind a jump host speaks SSH over a `direct-tcpip` channel of
//! the gateway's session. russh's connection task writes its packets inline
//! and reads nothing while a write waits. Over a bare channel stream, that
//! write waits for the gateway channel's window; the window adjust arrives
//! on the gateway's connection, which waits to hand this session's incoming
//! packets to the stream nobody reads: a large paste behind a jump host hung
//! its session for good.
//!
//! [`HopStream`] takes every write at once and hands it to a task of its own
//! that sends it on the channel, so the session's connection task always goes
//! back to reading. Its queue holds what that session has sent and the
//! gateway has not yet taken, which the session's own channel windows bound:
//! a channel's data waits for that window before russh writes it.
//!
//! Reads come from a [`DrainedChannel`] (#7330): the gateway channel is
//! always read into a buffer of its own, so a session behind the gateway that
//! stops reading (a paused tab) cannot park the gateway's connection and with
//! it every other session on the gateway. Once that session stops reading,
//! its server can send no more than the session's own channel windows, which
//! bounds the buffer.

use std::io;
use std::pin::Pin;
use std::task::{Context, Poll};

use russh::client::Msg;
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::sync::mpsc::{unbounded_channel, UnboundedSender};

use super::drained_channel::{DrainedChannel, DrainedReader, HOP_BUFFER_LIMIT};

/// A gateway channel as a byte stream whose writes never wait.
pub(super) struct HopStream {
    read: DrainedReader,
    write: Option<UnboundedSender<Vec<u8>>>,
}

impl HopStream {
    /// Wrap `channel`; its writes go out from a task this spawns, which ends
    /// once the stream is shut down or dropped.
    pub(super) fn new(channel: russh::Channel<Msg>) -> Self {
        let (read, mut write) = DrainedChannel::with_limit(channel, HOP_BUFFER_LIMIT).into_parts();
        let (tx, mut rx) = unbounded_channel::<Vec<u8>>();
        tokio::spawn(async move {
            while let Some(data) = rx.recv().await {
                if write.write_all(&data).await.is_err() {
                    return;
                }
            }
            let _ = write.shutdown().await;
        });
        Self {
            read,
            write: Some(tx),
        }
    }
}

impl AsyncRead for HopStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.read).poll_read(cx, buf)
    }
}

impl AsyncWrite for HopStream {
    fn poll_write(
        self: Pin<&mut Self>,
        _cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        let sent = self
            .write
            .as_ref()
            .is_some_and(|tx| tx.send(buf.to_vec()).is_ok());
        if sent {
            Poll::Ready(Ok(buf.len()))
        } else {
            Poll::Ready(Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "jump host channel closed",
            )))
        }
    }

    fn poll_flush(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        // The writer task sends what is queued, then shuts the channel down.
        self.write = None;
        Poll::Ready(Ok(()))
    }
}
