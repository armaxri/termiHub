//! Handing input to a backend's writer task through a bounded queue (#7317).
//!
//! The serial and Docker backends write through a task that owns the port or
//! the exec's stdin; [`ConnectionType::write`](super::ConnectionType::write) is
//! synchronous and only queues the bytes for it. When the device stops taking
//! input — a serial line held off by RTS/CTS, a container program that no
//! longer reads its stdin — the writer stalls and the queue fills.
//!
//! A full queue used to be reported as a plain "Write failed", which the
//! desktop files under "the session already ended" and logs at DEBUG: the
//! keystrokes past the queue were dropped without a word while the tab stayed
//! green, and the device later received a command stream with holes in it.
//!
//! [`queue_input`] instead reports a full queue as
//! [`SessionError::input_queue_full`]: nothing was sent, the caller may retry.
//! The session manager does — it holds the caller back until there is room,
//! and fails with a timeout that says so if there never is (#7294).

use tokio::sync::mpsc::error::TrySendError;
use tokio::sync::mpsc::Sender;

use crate::errors::SessionError;

/// Queue `data` for a backend's writer task.
///
/// # Errors
///
/// [`SessionError::input_queue_full`] when the queue has no room (retryable,
/// nothing was queued), or an I/O error when the writer task is gone (the
/// session ended).
pub fn queue_input(queue: &Sender<Vec<u8>>, data: &[u8]) -> Result<(), SessionError> {
    match queue.try_send(data.to_vec()) {
        Ok(()) => Ok(()),
        Err(TrySendError::Full(_)) => Err(SessionError::input_queue_full()),
        Err(TrySendError::Closed(_)) => Err(SessionError::Io(std::io::Error::other(
            "Write failed: the session's writer has stopped",
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn input_is_queued_in_order_while_there_is_room() {
        let (tx, mut rx) = tokio::sync::mpsc::channel(2);
        queue_input(&tx, b"a").unwrap();
        queue_input(&tx, b"b").unwrap();
        assert_eq!(rx.recv().await.as_deref(), Some(&b"a"[..]));
        assert_eq!(rx.recv().await.as_deref(), Some(&b"b"[..]));
    }

    #[tokio::test]
    async fn a_full_queue_is_retryable_and_loses_nothing_that_was_queued() {
        let (tx, mut rx) = tokio::sync::mpsc::channel(1);
        queue_input(&tx, b"first").unwrap();
        let full = queue_input(&tx, b"second").unwrap_err();
        assert!(
            full.is_input_queue_full(),
            "a full queue must not read as a dead session: {full}"
        );
        // Room again: the retry goes through, after what was queued before.
        assert_eq!(rx.recv().await.as_deref(), Some(&b"first"[..]));
        queue_input(&tx, b"second").unwrap();
        assert_eq!(rx.recv().await.as_deref(), Some(&b"second"[..]));
    }

    #[tokio::test]
    async fn a_stopped_writer_is_a_failed_write_not_a_full_queue() {
        let (tx, rx) = tokio::sync::mpsc::channel(1);
        drop(rx);
        let gone = queue_input(&tx, b"x").unwrap_err();
        assert!(!gone.is_input_queue_full());
    }
}
