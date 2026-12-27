//! The two pumps of a Docker session's interactive exec (#7317): exec output
//! to the session's output channel, and queued input to the exec's stdin.
//!
//! Both used to be written inline in `connect`, against the Docker engine's
//! stream types, so neither could be tested without an engine — and both lost
//! data quietly:
//!
//! * The reader **discarded** whatever the exec printed before the first
//!   subscriber (a shell's first prompt, a banner): `connect` starts the reader,
//!   the consumer subscribes only after `connect` returns. Every other backend
//!   keeps that output through
//!   [`EarlyOutput`](crate::output::early::EarlyOutput) (#4719); Docker opened
//!   no channel at all until someone subscribed.
//! * The stdin writer **exited** on a write error and told nobody: the session
//!   stayed "connected" while everything typed went into a queue nobody read.
//!
//! Here they are generic over the stream and the writer, so the tests drive
//! them with in-memory ones.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::Instant;

use futures_util::{Stream, StreamExt};
use tokio::io::{AsyncWrite, AsyncWriteExt};
use tokio::sync::mpsc::Receiver;
use tracing::warn;

use super::hook::ExecTap;
use crate::connection::OutputSender;

/// Forward the exec's `output` to the session's current output sender until
/// the stream ends or fails, the session is no longer `alive`, or nobody can
/// receive any more. Each chunk goes through `tap` first (#9504): it watches
/// for a settled prompt and, while the shell hook's echo is held back, its
/// deadlines are served too. What it still holds is shown when output ends.
///
/// The sender is looked up per chunk, so a re-subscribe takes over at once.
/// `connect` opens the channel before this starts, so output from before the
/// first subscriber waits in it (bounded: a reader that fills it waits rather
/// than dropping). No sender at all means the session was disconnected.
pub(super) async fn forward_exec_output<S, E>(
    mut output: S,
    alive: &AtomicBool,
    output_tx: &Mutex<Option<OutputSender>>,
    tap: &ExecTap,
) where
    S: Stream<Item = Result<Vec<u8>, E>> + Unpin,
    E: std::fmt::Display,
{
    while alive.load(Ordering::SeqCst) {
        let next = match tap.next_deadline() {
            // `next()` is cancel-safe: a deadline first loses no chunk.
            Some(deadline) => tokio::select! {
                item = output.next() => Some(item),
                () = tokio::time::sleep_until(deadline.into()) => None,
            },
            None => Some(output.next().await),
        };
        let bytes = match next {
            None => tap.poll(Instant::now()),
            Some(Some(Ok(bytes))) => tap.feed(&bytes, Instant::now()),
            Some(Some(Err(e))) => {
                warn!("Docker exec output error: {e}");
                break;
            }
            Some(None) => break,
        };
        if !send(output_tx, bytes).await {
            return;
        }
    }
    let _ = send(output_tx, tap.flush()).await;
}

/// Send `bytes` (if any) to the current output sender; `false` once nobody
/// can receive any more.
async fn send(output_tx: &Mutex<Option<OutputSender>>, bytes: Vec<u8>) -> bool {
    if bytes.is_empty() {
        return true;
    }
    // Clone the sender out of the lock before awaiting.
    let sender = output_tx
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone();
    match sender {
        Some(sender) => sender.send(bytes).await.is_ok(),
        None => false,
    }
}

/// Forward queued input to the exec's stdin until the queue closes (the
/// session is being torn down) or a write fails.
///
/// A failed write means the exec's connection is gone. The session is then
/// marked dead and its stored output sender dropped, so the session owner sees
/// the output end and reports the disconnect — as the serial writer does
/// — instead of a live-looking tab that swallows input.
pub(super) async fn run_stdin_writer<W>(
    mut input: W,
    mut stdin_rx: Receiver<Vec<u8>>,
    alive: &AtomicBool,
    output_tx: &Mutex<Option<OutputSender>>,
) where
    W: AsyncWrite + Unpin,
{
    while alive.load(Ordering::SeqCst) {
        let Some(data) = stdin_rx.recv().await else {
            return;
        };
        let written = async {
            input.write_all(&data).await?;
            input.flush().await
        }
        .await;
        if let Err(e) = written {
            warn!(error = %e, "Docker exec stdin write failed; marking session disconnected");
            alive.store(false, Ordering::SeqCst);
            output_tx
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .take();
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::time::Duration;

    use super::*;
    use crate::output::early::EarlyOutput;

    type Chunk = Result<Vec<u8>, std::io::Error>;

    /// What the exec printed before anyone subscribed reaches the first
    /// subscriber (#7317): the first prompt is not lost.
    #[tokio::test]
    async fn output_from_before_the_first_subscriber_is_delivered() {
        let alive = Arc::new(AtomicBool::new(true));
        let output_tx = Arc::new(Mutex::new(None));
        let early = EarlyOutput::new();
        // What `connect` does before it starts the reader.
        early.open(&output_tx);

        let (feed, exec_output) = tokio::sync::mpsc::channel::<Chunk>(8);
        let reader = {
            let alive = alive.clone();
            let output_tx = output_tx.clone();
            tokio::spawn(async move {
                let stream = tokio_stream_of(exec_output);
                forward_exec_output(stream, &alive, &output_tx, &ExecTap::new(None, 80)).await;
            })
        };
        feed.send(Ok(b"Welcome\r\n".to_vec())).await.unwrap();
        feed.send(Ok(b"root@box:/# ".to_vec())).await.unwrap();
        // Let the reader forward both before anyone subscribes.
        tokio::time::sleep(Duration::from_millis(20)).await;

        let mut rx = early.subscribe(&output_tx);
        assert_eq!(rx.recv().await.as_deref(), Some(&b"Welcome\r\n"[..]));
        assert_eq!(rx.recv().await.as_deref(), Some(&b"root@box:/# "[..]));

        // Later output keeps flowing to that subscriber.
        feed.send(Ok(b"ls\r\n".to_vec())).await.unwrap();
        assert_eq!(rx.recv().await.as_deref(), Some(&b"ls\r\n"[..]));

        drop(feed);
        reader.await.unwrap();
    }

    /// With no sender left (the session was disconnected) the reader stops
    /// instead of reading the exec's output into nothing.
    #[tokio::test]
    async fn the_reader_stops_when_the_session_has_no_output_channel() {
        let alive = AtomicBool::new(true);
        let output_tx = Mutex::new(None);
        let (feed, exec_output) = tokio::sync::mpsc::channel::<Chunk>(8);
        feed.send(Ok(b"late".to_vec())).await.unwrap();
        // `feed` stays open: only the missing sender can end the reader.
        tokio::time::timeout(
            Duration::from_secs(5),
            forward_exec_output(
                tokio_stream_of(exec_output),
                &alive,
                &output_tx,
                &ExecTap::new(None, 80),
            ),
        )
        .await
        .expect("the reader must stop");
        drop(feed);
    }

    /// A failed stdin write ends the session visibly (#7317): not connected any
    /// more, and the output channel closes so the owner sees the end.
    #[tokio::test]
    async fn a_failed_stdin_write_marks_the_session_dead() {
        let alive = AtomicBool::new(true);
        let output_tx = Mutex::new(None);
        let early = EarlyOutput::new();
        early.open(&output_tx);
        let mut rx = early.subscribe(&output_tx);

        // The exec's connection is gone: the other end of the pipe was dropped.
        let (stdin, exec_end) = tokio::io::duplex(8);
        drop(exec_end);
        let (stdin_tx, stdin_rx) = tokio::sync::mpsc::channel(4);
        stdin_tx.send(b"ls\n".to_vec()).await.unwrap();

        tokio::time::timeout(
            Duration::from_secs(5),
            run_stdin_writer(stdin, stdin_rx, &alive, &output_tx),
        )
        .await
        .expect("the writer must return on a failed write");

        assert!(
            !alive.load(Ordering::SeqCst),
            "the session must read as dead"
        );
        assert!(
            rx.recv().await.is_none(),
            "the output channel must close so the owner sees the session end"
        );
    }

    /// The queue closing is a normal teardown: nothing is marked dead by it.
    #[tokio::test]
    async fn a_closed_input_queue_ends_the_writer_quietly() {
        let alive = AtomicBool::new(true);
        let output_tx = Mutex::new(None);
        let early = EarlyOutput::new();
        early.open(&output_tx);

        let (stdin, mut exec_end) = tokio::io::duplex(64);
        let (stdin_tx, stdin_rx) = tokio::sync::mpsc::channel(4);
        stdin_tx.send(b"echo hi\n".to_vec()).await.unwrap();
        drop(stdin_tx);
        run_stdin_writer(stdin, stdin_rx, &alive, &output_tx).await;

        let mut got = vec![0u8; 8];
        tokio::io::AsyncReadExt::read_exact(&mut exec_end, &mut got)
            .await
            .unwrap();
        assert_eq!(&got, b"echo hi\n");
        assert!(alive.load(Ordering::SeqCst));
        assert!(output_tx.lock().unwrap().is_some());
    }

    /// A channel receiver as a `Stream`, without a `tokio-stream` dependency.
    fn tokio_stream_of(rx: Receiver<Chunk>) -> impl Stream<Item = Chunk> + Unpin {
        Box::pin(futures_util::stream::unfold(rx, |mut rx| async move {
            rx.recv().await.map(|item| (item, rx))
        }))
    }
}
