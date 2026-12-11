//! A forwarded SSH channel that is always read, so one stalled consumer only
//! stalls its own channel (#7297, #7330).
//!
//! russh grants a channel more window as its data arrives, not as it is
//! consumed, then hands the data to the channel's queue (100 messages) and
//! waits there for room. A channel nobody reads therefore parks the
//! connection's task, and every channel on that connection stops with it:
//! sibling tunnels, the terminals on the connection and, through a shared
//! jump host, every session behind it. Since russh 0.65 gives no way to hold
//! a channel's window back, a reader that stops reading cannot close the
//! window either.
//!
//! [`DrainedChannel`] takes the channel's data off russh's queue as it
//! arrives, into a buffer of its own that its reader empties. The buffer is
//! bounded per channel:
//!
//! - A forwarded connection (tunnel, X11, agent) buffers at most
//!   [`FORWARD_BUFFER_LIMIT`]. When its local reader has fallen that far
//!   behind, that one channel is closed and its relay is severed
//!   ([`DrainedChannel::severed`]); the connection and its other channels go
//!   on.
//! - The channel a session behind a jump host speaks SSH over is bounded by
//!   that session's own channel windows: once the session stops reading, its
//!   server can send no more than its windows allow.
//!   [`HOP_BUFFER_LIMIT`] is only a backstop far above that.

use std::io;
use std::pin::Pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::task::{Context, Poll};

use russh::client::Msg;
use russh::{Channel, ChannelMsg, ChannelReadHalf, ChannelWriteHalf};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

/// Most bytes a forwarded connection buffers for a local reader that has
/// stopped reading, before that one connection is closed.
pub const FORWARD_BUFFER_LIMIT: usize = 8 * 1024 * 1024;

/// Most bytes buffered for a session behind a jump host. That session's own
/// channel windows bound what its server can send once it stops reading, so
/// this is only a backstop; it allows for the overhead of many small packets.
pub const HOP_BUFFER_LIMIT: usize = 256 * 1024 * 1024;

/// What the drain hands the reader.
enum Chunk {
    Data(Vec<u8>),
    Eof,
    Overflow,
}

/// A russh channel as a byte stream that never leaves russh waiting.
///
/// Reads come from a buffer that a task of its own fills from the channel as
/// data arrives; writes go to the channel and wait for its window as usual,
/// in the writer's task, never in russh's. Dropping it closes the channel.
pub struct DrainedChannel {
    reader: DrainedReader,
    writer: DrainedWriter,
}

impl DrainedChannel {
    /// Drain `channel` with the [`FORWARD_BUFFER_LIMIT`] of a forwarded
    /// connection.
    pub fn new(channel: Channel<Msg>) -> Self {
        Self::with_limit(channel, FORWARD_BUFFER_LIMIT)
    }

    /// Drain `channel`, buffering at most `limit` unread bytes. Must be
    /// called inside a Tokio runtime.
    pub fn with_limit(channel: Channel<Msg>, limit: usize) -> Self {
        let (read, write) = channel.split();
        let (tx, rx) = unbounded_channel();
        let (alive_tx, alive_rx) = oneshot::channel();
        let buffered = Arc::new(AtomicUsize::new(0));
        let severed = CancellationToken::new();
        let writer = DrainedWriter {
            inner: Box::pin(write.make_writer()),
            _alive: alive_tx,
        };
        tokio::spawn(drain(
            read,
            write,
            Drain {
                tx,
                buffered: Arc::clone(&buffered),
                limit,
                severed: severed.clone(),
                writer_gone: alive_rx,
            },
        ));
        Self {
            reader: DrainedReader {
                rx,
                current: Vec::new(),
                pos: 0,
                buffered,
                state: ReadState::Open,
                severed,
            },
            writer,
        }
    }

    /// Cancelled once the channel overflowed and was closed: a relay ends on
    /// it even while its local side is not reading.
    pub fn severed(&self) -> CancellationToken {
        self.reader.severed.clone()
    }

    /// Split into the reading and the writing side. The channel closes once
    /// both are dropped.
    pub fn into_parts(self) -> (DrainedReader, DrainedWriter) {
        (self.reader, self.writer)
    }
}

/// The task's share of a [`DrainedChannel`].
struct Drain {
    tx: UnboundedSender<Chunk>,
    buffered: Arc<AtomicUsize>,
    limit: usize,
    severed: CancellationToken,
    /// Resolves once the writing side is dropped.
    writer_gone: oneshot::Receiver<()>,
}

/// Move the channel's data into the reader's buffer until the channel or the
/// reader ends, then close the channel once the writer is done too.
async fn drain(mut read: ChannelReadHalf, write: ChannelWriteHalf<Msg>, d: Drain) {
    loop {
        let msg = tokio::select! {
            biased;
            _ = d.tx.closed() => break,
            msg = read.wait() => msg,
        };
        match msg {
            Some(ChannelMsg::Data { data }) => {
                let len = data.len();
                if d.buffered.load(Ordering::Acquire) + len > d.limit {
                    tracing::warn!(
                        limit = d.limit,
                        "a forwarded channel's reader fell too far behind; closing that channel"
                    );
                    let _ = d.tx.send(Chunk::Overflow);
                    d.severed.cancel();
                    // Closed below; the writer need not finish first.
                    drop(read);
                    let _ = write.close().await;
                    return;
                }
                d.buffered.fetch_add(len, Ordering::AcqRel);
                if d.tx.send(Chunk::Data(data.into())).is_err() {
                    break;
                }
            }
            Some(ChannelMsg::Eof) => {
                let _ = d.tx.send(Chunk::Eof);
            }
            Some(ChannelMsg::Close) | None => break,
            Some(_) => {}
        }
    }
    // Nothing waits on this channel's queue any more: russh's sends to it
    // fail at once instead of parking the connection.
    drop(read);
    // If the channel ended first, the reader now sees its end.
    let Drain {
        tx, writer_gone, ..
    } = d;
    drop(tx);
    let _ = writer_gone.await;
    let _ = write.close().await;
}

enum ReadState {
    Open,
    Eof,
    Overflowed,
}

/// The reading side of a [`DrainedChannel`].
pub struct DrainedReader {
    rx: UnboundedReceiver<Chunk>,
    current: Vec<u8>,
    pos: usize,
    buffered: Arc<AtomicUsize>,
    state: ReadState,
    severed: CancellationToken,
}

impl AsyncRead for DrainedReader {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let this = &mut *self;
        loop {
            if this.pos < this.current.len() {
                let n = buf.remaining().min(this.current.len() - this.pos);
                buf.put_slice(&this.current[this.pos..this.pos + n]);
                this.pos += n;
                this.buffered.fetch_sub(n, Ordering::AcqRel);
                return Poll::Ready(Ok(()));
            }
            match this.state {
                ReadState::Eof => return Poll::Ready(Ok(())),
                ReadState::Overflowed => {
                    return Poll::Ready(Err(io::Error::new(
                        io::ErrorKind::ConnectionAborted,
                        "the forwarded channel was closed: its reader fell too far behind",
                    )))
                }
                ReadState::Open => {}
            }
            match this.rx.poll_recv(cx) {
                Poll::Ready(Some(Chunk::Data(data))) => {
                    this.current = data;
                    this.pos = 0;
                }
                Poll::Ready(Some(Chunk::Eof)) | Poll::Ready(None) => this.state = ReadState::Eof,
                Poll::Ready(Some(Chunk::Overflow)) => this.state = ReadState::Overflowed,
                Poll::Pending => return Poll::Pending,
            }
        }
    }
}

/// The writing side of a [`DrainedChannel`]: the channel's own writer, which
/// waits for the channel's window. Shutting it down sends EOF.
pub struct DrainedWriter {
    inner: Pin<Box<dyn AsyncWrite + Send>>,
    /// Dropped with the writer, which tells the drain it may close.
    _alive: oneshot::Sender<()>,
}

impl AsyncWrite for DrainedWriter {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        self.inner.as_mut().poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.inner.as_mut().poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.inner.as_mut().poll_shutdown(cx)
    }
}

impl AsyncRead for DrainedChannel {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.reader).poll_read(cx, buf)
    }
}

impl AsyncWrite for DrainedChannel {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.writer).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.writer).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.writer).poll_shutdown(cx)
    }
}

/// Copy both ways between `local` and `channel` until both ends close, or
/// until `severed` fires (the channel overflowed): then end at once, even
/// with the local side not reading, so the local connection closes too.
pub async fn relay<L, C>(
    local: &mut L,
    channel: &mut C,
    severed: Option<CancellationToken>,
) -> io::Result<(u64, u64)>
where
    L: AsyncRead + AsyncWrite + Unpin + ?Sized,
    C: AsyncRead + AsyncWrite + Unpin + ?Sized,
{
    let Some(severed) = severed else {
        return tokio::io::copy_bidirectional(local, channel).await;
    };
    tokio::select! {
        result = tokio::io::copy_bidirectional(local, channel) => result,
        _ = severed.cancelled() => Err(io::Error::new(
            io::ErrorKind::ConnectionAborted,
            "the forwarded channel was closed: its reader fell too far behind",
        )),
    }
}

#[cfg(test)]
#[path = "drained_channel_tests.rs"]
mod tests;
