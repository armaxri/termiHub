//! The accept side of the local and dynamic forwarders (#7297, REL-19).
//!
//! An `accept()` error is nearly always about the one connection being
//! accepted or a passing shortage, not the listener: a client that reset
//! before it was accepted (ECONNABORTED, WSAECONNRESET), or the process at
//! its file limit (EMFILE, ENFILE). Ending the forwarder on any error took a
//! tunnel down for a port probe. [`AcceptBackoff`] waits a little longer after
//! each error in a row and lets the loop go on; only an error that says the
//! listener itself is unusable ends it.

use std::future::Future;
use std::io;
use std::sync::Arc;
use std::time::Duration;

use tokio::net::TcpStream;

use super::local_forward::{ActiveConnection, ForwarderStats};

/// First wait after an accept error.
const FIRST_DELAY: Duration = Duration::from_millis(10);

/// Longest wait between accept attempts while errors keep coming.
const MAX_DELAY: Duration = Duration::from_secs(1);

/// Where a forwarder takes its connections from: the bound listener, or a
/// test's stand-in that fails on purpose.
pub(crate) trait Acceptor: Send + 'static {
    /// Accept the next connection.
    fn accept(&self) -> impl std::future::Future<Output = io::Result<TcpStream>> + Send;
}

impl Acceptor for tokio::net::TcpListener {
    async fn accept(&self) -> io::Result<TcpStream> {
        tokio::net::TcpListener::accept(self)
            .await
            .map(|(stream, _)| stream)
    }
}

/// The wait before the next accept after errors in a row.
#[derive(Debug, Default)]
pub(crate) struct AcceptBackoff {
    next: Option<Duration>,
}

impl AcceptBackoff {
    /// An accept succeeded: the next error starts the waits over.
    pub(crate) fn reset(&mut self) {
        self.next = None;
    }

    /// How long to wait after `error` before accepting again, or `None` when
    /// the listener itself is unusable and the forwarder must end.
    pub(crate) fn after(&mut self, error: &io::Error) -> Option<Duration> {
        if is_fatal(error) {
            return None;
        }
        let delay = self.next.unwrap_or(FIRST_DELAY);
        self.next = Some((delay * 2).min(MAX_DELAY));
        Some(delay)
    }
}

/// Accept connections from `listener` and serve each with `serve` until the
/// listener is unusable or the task is aborted.
///
/// At most `max_concurrent` connections are served at once (CORE-027); one
/// over that is closed at once. The served connections belong to this loop:
/// aborting its task (a stop) aborts them all, so established connections
/// close with the forwarder (#7297, REL-20). `label` names the forwarder in
/// the log.
pub(crate) async fn accept_loop<A, F, Fut>(
    listener: A,
    label: &str,
    max_concurrent: usize,
    stats: Arc<ForwarderStats>,
    mut serve: F,
) where
    A: Acceptor,
    F: FnMut(TcpStream) -> Fut,
    Fut: Future<Output = ()> + Send + 'static,
{
    // A permit is acquired before spawning the relay and held inside the task
    // via an owned permit, so it frees automatically when the relay ends.
    let limiter = Arc::new(tokio::sync::Semaphore::new(max_concurrent));
    let mut relays = tokio::task::JoinSet::new();
    let mut backoff = AcceptBackoff::default();
    loop {
        let accepted = tokio::select! {
            accepted = listener.accept() => accepted,
            Some(_) = relays.join_next(), if !relays.is_empty() => continue,
        };
        match accepted {
            Ok(stream) => {
                backoff.reset();
                // At capacity: drop (close) the excess connection instead of
                // spawning an unbounded task; never blocks the accept loop.
                let Ok(permit) = Arc::clone(&limiter).try_acquire_owned() else {
                    tracing::warn!(
                        "{label} at capacity ({max_concurrent} concurrent connections); \
                         dropping incoming connection"
                    );
                    drop(stream);
                    continue;
                };
                let active = ActiveConnection::new(&stats);
                let served = serve(stream);
                relays.spawn(async move {
                    let _permit = permit;
                    let _active = active;
                    served.await;
                });
            }
            // A failed accept is about that one connection or a passing
            // shortage, not the listener (REL-19): wait, then go on.
            Err(e) => match backoff.after(&e) {
                Some(delay) => {
                    tracing::warn!("{label} accept error, retrying: {e}");
                    tokio::time::sleep(delay).await;
                }
                None => {
                    tracing::error!("{label} accept error: {e}");
                    return;
                }
            },
        }
    }
}

/// Whether `error` says the listening socket itself cannot accept any more.
fn is_fatal(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::InvalidInput | io::ErrorKind::Unsupported
    )
}

#[cfg(test)]
pub(crate) mod test_support {
    //! An [`Acceptor`] that fails a given number of times before it accepts.

    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;

    /// Accepts from `listener` after failing `failures` times with `kind`.
    pub(crate) struct FailingAcceptor {
        pub(crate) listener: tokio::net::TcpListener,
        pub(crate) failures: AtomicUsize,
        pub(crate) kind: io::ErrorKind,
    }

    impl Acceptor for FailingAcceptor {
        async fn accept(&self) -> io::Result<TcpStream> {
            let left = self.failures.load(Ordering::SeqCst);
            if left > 0 {
                self.failures.store(left - 1, Ordering::SeqCst);
                return Err(io::Error::new(self.kind, "injected accept error"));
            }
            Acceptor::accept(&self.listener).await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transient_errors_back_off_up_to_a_ceiling_and_reset() {
        let mut backoff = AcceptBackoff::default();
        let aborted = io::Error::from(io::ErrorKind::ConnectionAborted);
        assert_eq!(backoff.after(&aborted), Some(FIRST_DELAY));
        assert_eq!(backoff.after(&aborted), Some(FIRST_DELAY * 2));
        for _ in 0..20 {
            backoff.after(&aborted);
        }
        assert_eq!(backoff.after(&aborted), Some(MAX_DELAY));
        backoff.reset();
        assert_eq!(backoff.after(&aborted), Some(FIRST_DELAY));
    }

    #[test]
    fn running_out_of_files_is_transient() {
        let mut backoff = AcceptBackoff::default();
        // EMFILE on every Unix the app ships on.
        #[cfg(unix)]
        assert!(backoff.after(&io::Error::from_raw_os_error(24)).is_some());
        assert!(backoff
            .after(&io::Error::from(io::ErrorKind::ConnectionReset))
            .is_some());
    }

    #[test]
    fn an_unusable_listener_is_fatal() {
        let mut backoff = AcceptBackoff::default();
        assert_eq!(
            backoff.after(&io::Error::from(io::ErrorKind::InvalidInput)),
            None
        );
    }
}
