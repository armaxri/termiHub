//! Accept-side plumbing of the `--listen` TCP transport (#7664): TCP keepalive
//! on accepted sockets, and the pre-auth handshakes, which run side by side so
//! a peer that never authenticates cannot hold up anyone else.

use std::collections::VecDeque;
use std::net::SocketAddr;
use std::time::Duration;

use tokio::io::BufReader;
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
use tokio::net::TcpStream;
use tokio::task::{AbortHandle, JoinSet};
use tracing::{debug, warn};

use crate::io::auth::{authenticate_connection, AuthOutcome, ListenAuthToken};

/// How long a freshly-accepted `--listen` client has to complete the auth
/// handshake before it is dropped. Handshakes run concurrently and only a
/// successful one takes the active-client slot, so this only bounds how long a
/// silent peer occupies one of the [`MAX_PENDING_HANDSHAKES`] places.
pub(crate) const AUTH_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);

/// How many pre-auth handshakes run at once. A new connection beyond this
/// evicts the oldest pending one, so a peer flooding the port with silent
/// connections cannot keep a legitimate client from ever starting its
/// handshake: the newest arrival always gets its turn.
pub(crate) const MAX_PENDING_HANDSHAKES: usize = 16;

/// Idle time before the first TCP keepalive probe on an accepted socket.
const KEEPALIVE_IDLE: Duration = Duration::from_secs(30);
/// Time between keepalive probes.
const KEEPALIVE_INTERVAL: Duration = Duration::from_secs(10);
/// Unanswered probes before the kernel declares the peer dead.
const KEEPALIVE_RETRIES: u32 = 3;

/// A client that passed the auth handshake.
pub(crate) struct AuthenticatedClient {
    pub reader: BufReader<OwnedReadHalf>,
    pub writer: OwnedWriteHalf,
    pub peer: SocketAddr,
}

/// Turn on TCP keepalive for an accepted socket, so a peer that vanished
/// without a FIN (laptop sleep, Wi-Fi change) is detected in about a minute
/// instead of never (idle) or after the kernel's retransmission timeout.
pub(crate) fn enable_keepalive(stream: &TcpStream) -> std::io::Result<()> {
    let keepalive = socket2::TcpKeepalive::new().with_time(KEEPALIVE_IDLE);
    #[cfg(any(
        target_os = "linux",
        target_os = "android",
        target_os = "macos",
        target_os = "ios",
        target_os = "freebsd",
        target_os = "netbsd",
        target_os = "windows",
    ))]
    let keepalive = keepalive
        .with_interval(KEEPALIVE_INTERVAL)
        .with_retries(KEEPALIVE_RETRIES);
    socket2::SockRef::from(stream).set_tcp_keepalive(&keepalive)
}

/// The pre-auth handshakes in flight, bounded by [`MAX_PENDING_HANDSHAKES`].
pub(crate) struct Handshakes {
    token: ListenAuthToken,
    tasks: JoinSet<Option<AuthenticatedClient>>,
    /// Oldest first, for eviction.
    order: VecDeque<(SocketAddr, AbortHandle)>,
}

impl Handshakes {
    pub(crate) fn new(token: ListenAuthToken) -> Self {
        Self {
            token,
            tasks: JoinSet::new(),
            order: VecDeque::new(),
        }
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.tasks.is_empty()
    }

    /// Start the handshake of a newly accepted connection, evicting the oldest
    /// pending one when the bound is reached.
    pub(crate) fn start(&mut self, stream: TcpStream, peer: SocketAddr) {
        self.order.retain(|(_, handle)| !handle.is_finished());
        while self.order.len() >= MAX_PENDING_HANDSHAKES {
            if let Some((oldest, handle)) = self.order.pop_front() {
                warn!(
                    "{MAX_PENDING_HANDSHAKES} auth handshakes pending; dropping the oldest, {oldest}"
                );
                handle.abort();
            }
        }
        let handle = self
            .tasks
            .spawn(handshake(stream, peer, self.token.clone()));
        self.order.push_back((peer, handle));
    }

    /// The next finished handshake: `Some` client when it authenticated.
    /// Pends forever while none is in flight (guard the call with
    /// [`Handshakes::is_empty`]).
    pub(crate) async fn next(&mut self) -> Option<AuthenticatedClient> {
        match self.tasks.join_next().await {
            Some(Ok(client)) => client,
            Some(Err(e)) if e.is_cancelled() => None,
            Some(Err(e)) => {
                warn!("auth handshake task failed: {e}");
                None
            }
            None => std::future::pending().await,
        }
    }
}

/// Run the fail-closed auth gate on one connection. The client must present
/// the per-instance token as its very first message, within
/// [`AUTH_HANDSHAKE_TIMEOUT`], before any RPC is dispatched.
async fn handshake(
    stream: TcpStream,
    peer: SocketAddr,
    token: ListenAuthToken,
) -> Option<AuthenticatedClient> {
    let (reader_half, mut writer) = stream.into_split();
    let mut reader = BufReader::new(reader_half);
    let auth = tokio::time::timeout(
        AUTH_HANDSHAKE_TIMEOUT,
        authenticate_connection(&mut reader, &mut writer, &token),
    )
    .await;
    match auth {
        Ok(Ok(AuthOutcome::Authenticated)) => {
            debug!("Client {peer} authenticated");
            Some(AuthenticatedClient {
                reader,
                writer,
                peer,
            })
        }
        Ok(Ok(AuthOutcome::Rejected)) => {
            warn!("Rejected unauthenticated client {peer}");
            None
        }
        Ok(Err(e)) => {
            warn!("Auth handshake I/O error for {peer}, dropping client: {e}");
            None
        }
        Err(_) => {
            warn!("Auth handshake timed out for {peer}, dropping client");
            None
        }
    }
}

#[cfg(test)]
#[path = "tcp_accept_tests.rs"]
mod tests;
