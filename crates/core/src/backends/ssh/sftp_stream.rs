//! The files a browsing session streams: the editor's open and save, and the
//! copy within one session (#8002).
//!
//! russh-sftp pipelines up to 16 reads or writes per file, and the last
//! request of a full window waits for every reply queued before it. The
//! browsing session's 10 s request timeout therefore ended these streams on a
//! slow link while data still arrived. That timeout belongs to the session,
//! and it must stay short so a listing or a `stat` on a dead server gives up
//! fast, so a stream runs on a channel of its own instead, as a transfer
//! does ([`SftpTransferChannel`](super::SftpTransferChannel)). There its
//! requests may wait as long as a slow link needs
//! ([`sftp::allow_slow_streams`]), and a guard here ends a stream that stops
//! moving: each read or write must move within [`STREAM_STALL_BOUND`].

use std::future::Future;
use std::io;
use std::sync::Arc;

use russh_sftp::client::fs::File;
use russh_sftp::client::SftpSession;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::sftp::{self, STREAM_STALL_BOUND};

/// The SFTP session a stream runs on.
pub(super) struct StreamChannel {
    sftp: Arc<SftpSession>,
    /// Whether the session is the stream's own. When the server refused
    /// another channel the stream runs on the browsing session, whose short
    /// timeout is left alone.
    own: bool,
}

impl StreamChannel {
    /// A channel of the stream's own.
    pub(super) fn own(sftp: SftpSession) -> Self {
        Self {
            sftp: Arc::new(sftp),
            own: true,
        }
    }

    /// The browsing session, for a server that refused another channel.
    pub(super) fn shared(sftp: Arc<SftpSession>) -> Self {
        Self { sftp, own: false }
    }

    /// The session, with the short timeout for the lone requests that open a
    /// file.
    pub(super) fn for_requests(&self) -> &SftpSession {
        if self.own {
            sftp::keep_requests_short(&self.sftp);
        }
        &self.sftp
    }

    /// Let the requests of the files now open wait as long as a slow link
    /// needs. The guards below end a stream that stops moving.
    pub(super) fn for_streams(&self) {
        if self.own {
            sftp::allow_slow_streams(&self.sftp);
        }
    }
}

/// The error of a stream that did not move for [`STREAM_STALL_BOUND`].
fn stalled() -> io::Error {
    io::Error::new(
        io::ErrorKind::TimedOut,
        format!(
            "the transfer stalled: nothing moved for {} s",
            STREAM_STALL_BOUND.as_secs()
        ),
    )
}

/// `step`, failed as stalled when it does not finish within `bound`.
async fn within<T>(
    bound: std::time::Duration,
    step: impl Future<Output = io::Result<T>>,
) -> io::Result<T> {
    tokio::time::timeout(bound, step)
        .await
        .unwrap_or_else(|_| Err(stalled()))
}

/// Read `file` to its end, but no more than `limit` bytes, and close it: a
/// file longer than that returns `limit + 1` bytes, so the caller can tell.
///
/// The close is awaited, not left to the drop: the stream's channel is not
/// the one the caller's next request goes on, so a handle closed on drop may
/// still be open on the server when, say, the editor saves the file it just
/// read, and a server that locks open files refuses that save.
pub(super) async fn read_to_end_and_close(mut file: File, limit: u64) -> io::Result<Vec<u8>> {
    let read = read_to_end(&mut file, limit).await;
    close_reader(file, &read).await;
    read
}

/// Close a file a stream read, after a read that ended with `read`, and wait
/// for the server's reply within [`STREAM_STALL_BOUND`]. The bytes read are
/// whole either way, so a refused close is only logged; after a stall the
/// file is closed on drop, without waiting again.
pub(super) async fn close_reader<T>(mut file: File, read: &io::Result<T>) {
    if matches!(read, Err(e) if e.kind() == io::ErrorKind::TimedOut) {
        return;
    }
    if let Err(e) = within(STREAM_STALL_BOUND, file.shutdown()).await {
        tracing::warn!("SFTP: closing a file that was read failed: {e}");
    }
}

/// Read `file` to its end, but no more than `limit` bytes.
///
/// Each read returns once the oldest pipelined reply is in, so each must
/// finish within [`STREAM_STALL_BOUND`].
async fn read_to_end(file: &mut File, limit: u64) -> io::Result<Vec<u8>> {
    let mut data = Vec::new();
    let mut buf = vec![0u8; 256 * 1024];
    let cap = usize::try_from(limit.saturating_add(1)).unwrap_or(usize::MAX);
    while data.len() < cap {
        let want = buf.len().min(cap - data.len());
        let n = within(STREAM_STALL_BOUND, file.read(&mut buf[..want])).await?;
        if n == 0 {
            break;
        }
        data.extend_from_slice(&buf[..n]);
    }
    Ok(data)
}

/// A file a stream writes, counting the write requests it sent.
pub(super) struct Writer {
    file: File,
    requests: u32,
}

impl Writer {
    pub(super) fn new(file: File) -> Self {
        Self { file, requests: 0 }
    }

    /// Write all of `data` and close the file: [`finish`](Self::finish)
    /// of a stream of one piece.
    pub(super) async fn write_all_and_close(mut self, data: &[u8]) -> io::Result<()> {
        let written = self.write_all(data).await;
        self.finish(written).await
    }

    /// Queue all of `data`. A write returns at once while the pipeline has
    /// room and otherwise once the oldest write is acknowledged, so each must
    /// finish within [`STREAM_STALL_BOUND`].
    async fn write_all(&mut self, mut data: &[u8]) -> io::Result<()> {
        while !data.is_empty() {
            let n = within(STREAM_STALL_BOUND, self.file.write(data)).await?;
            if n == 0 {
                return Err(io::ErrorKind::WriteZero.into());
            }
            // Each write that returns sent one request.
            self.requests = self.requests.saturating_add(1);
            data = &data[n..];
        }
        Ok(())
    }

    /// Close the file after a stream that ended with `streamed`, and return
    /// the first error.
    ///
    /// The handle is closed even after a refused write, so the caller can
    /// remove the file at once: a server on Windows refuses to remove a file
    /// that is still open. A stream that stalled is not waited on again.
    async fn finish(mut self, streamed: io::Result<()>) -> io::Result<()> {
        if let Err(e) = &streamed {
            if e.kind() == io::ErrorKind::TimedOut {
                return streamed;
            }
        }
        let closed = self.close().await;
        streamed.and(closed)
    }

    /// Wait for every acknowledgement and close the file. Each reply still
    /// outstanding, and the close, gets [`STREAM_STALL_BOUND`].
    async fn close(&mut self) -> io::Result<()> {
        let window = russh_sftp::client::Config::default().max_concurrent_writes;
        let outstanding = self.requests.min(u32::try_from(window).unwrap_or(u32::MAX));
        let bound = STREAM_STALL_BOUND.saturating_mul(outstanding.saturating_add(1));
        let closed = within(bound, self.file.shutdown()).await;
        if let Err(e) = &closed {
            if e.kind() != io::ErrorKind::TimedOut {
                // A refused write ends the wait before the close is sent:
                // the second call waits for the rest and sends it.
                let _ = within(bound, self.file.shutdown()).await;
            }
        }
        closed
    }
}

/// Copy `reader` to the end into `writer`, then close both, waiting for the
/// server (see [`read_to_end_and_close`]).
pub(super) async fn copy(mut reader: File, mut writer: Writer) -> io::Result<()> {
    let streamed = pump(&mut reader, &mut writer).await;
    close_reader(reader, &streamed).await;
    writer.finish(streamed).await
}

async fn pump(reader: &mut File, writer: &mut Writer) -> io::Result<()> {
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = within(STREAM_STALL_BOUND, reader.read(&mut buf)).await?;
        if n == 0 {
            return Ok(());
        }
        writer.write_all(&buf[..n]).await?;
    }
}
