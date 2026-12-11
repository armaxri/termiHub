//! Remote (`ssh -R`) port-forward engine, shared by desktop and agent (#2185).
//!
//! Requests a `tcpip_forward` on the SSH server so the **server** binds the
//! listen socket, then receives each incoming channel via the
//! [`ForwardedChannelRegistry`] and relays it to a target resolved from the
//! tunnel host's network (`local_host:local_port`). Lifted from the desktop
//! `tunnel` module into core so the identical engine runs on the desktop **or**
//! on a remote agent — SSH's own semantics are invariant, only the machine that
//! hosts the tunnel (and thus resolves the forward target) moves (S3, part of
//! #2139). See `docs/concepts/future/stateless-ui-agent-tunnel-endpoints.html`.

use std::collections::HashMap;
use std::sync::{Arc, MutexGuard, Weak};
use std::time::Duration;

use tokio::sync::mpsc::UnboundedSender;

use crate::backends::ssh::drained_channel::{relay, DrainedChannel};
use crate::backends::ssh::handler::{ForwardedChannelRegistry, IncomingChannel, SshSession};

use super::config::{RemoteForwardConfig, TunnelStats};
use super::local_forward::{ActiveConnection, ForwarderStats};
use super::MAX_CONCURRENT_FORWARDED_CONNECTIONS;

/// Lock the forwarded-channel registry, recovering the guard if the mutex was
/// poisoned by a panicking forwarder task (CORE-028).
///
/// The registry is a plain bound-port → sender `HashMap` that stays structurally
/// valid across a panic, so recovering the guard is safe and — unlike
/// `.lock().unwrap()` — stops one failed forwarder from cascading panics into
/// every other tunnel that shares the registry.
fn lock_registry(
    registry: &ForwardedChannelRegistry,
) -> MutexGuard<'_, HashMap<u32, UnboundedSender<IncomingChannel>>> {
    registry
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// How long a stop waits for the server to acknowledge `cancel-tcpip-forward`
/// before giving up; the session is released (closing the connection, and with
/// it the listener) either way.
const CANCEL_FORWARD_TIMEOUT: Duration = Duration::from_secs(5);

/// The registry's map type, for the forwarder's non-owning handle on it.
type RegistryMap = crate::backends::ssh::handler::ForwardedChannels;

/// Manages a remote port forwarding tunnel.
///
/// Registers a `tcpip_forward` on the SSH server and receives incoming channels
/// via the [`ForwardedChannelRegistry`], then relays each to a target reachable
/// from the tunnel host (`local_host:local_port`).
pub struct RemoteForwarder {
    task_handle: Option<tokio::task::JoinHandle<()>>,
    stats: Arc<ForwarderStats>,
    /// A **weak** handle on the session's forwarded-channel registry (#5169).
    ///
    /// The session's handler owns the registry, and with it this forward's
    /// channel sender. Holding it weakly here means that when the server ends
    /// the connection — and the handler is dropped with russh's session task —
    /// the sender drops, the forward loop's receiver closes and the death
    /// signal fires. A strong handle kept the sender alive forever, so a
    /// server-side disconnect was never observed.
    registry: Weak<RegistryMap>,
    bound_port: u32,
    /// The address the forward was requested on, for `cancel-tcpip-forward`.
    remote_host: String,
    /// Shared so a stop can send `cancel-tcpip-forward` from a spawned task.
    session: Arc<SshSession>,
    /// Fires when the forward loop exits (the server-side channel source closed),
    /// so the tunnel supervisor can observe forwarder death (#1243, GAP 2).
    death: Option<tokio::sync::oneshot::Receiver<()>>,
}

impl RemoteForwarder {
    /// Start a remote port forwarding tunnel (synchronous entry point).
    ///
    /// Wraps [`start_async`](Self::start_async) with `block_in_place` so the
    /// desktop's synchronous forwarder-build path is unchanged. Requires a
    /// multi-thread tokio runtime (the desktop and agent both use one).
    ///
    /// Calls `tcpip_forward` on the SSH server to request it to listen on
    /// `config.remote_host:config.remote_port`. Incoming channels are routed
    /// via the `registry` and forwarded to `config.local_host:config.local_port`.
    pub fn start(
        config: &RemoteForwardConfig,
        session: SshSession,
        registry: ForwardedChannelRegistry,
    ) -> Result<Self, std::io::Error> {
        tokio::task::block_in_place(|| {
            tokio::runtime::Handle::current().block_on(Self::start_async(config, session, registry))
        })
    }

    /// Start a remote port forwarding tunnel from an async context.
    ///
    /// The agent-hosted path calls this directly (it is already async), avoiding
    /// the `block_in_place` hop the desktop needs from its synchronous builder.
    pub async fn start_async(
        config: &RemoteForwardConfig,
        session: SshSession,
        registry: ForwardedChannelRegistry,
    ) -> Result<Self, std::io::Error> {
        let remote_host = config.remote_host.clone();
        let remote_port = config.remote_port as u32;

        let bound_port = session
            .tcpip_forward(remote_host.clone(), remote_port)
            .await
            .map_err(|e| std::io::Error::other(e.to_string()))?;

        tracing::info!(
            "Remote forward listening on {}:{} (bound port {})",
            remote_host,
            config.remote_port,
            bound_port
        );

        let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<IncomingChannel>();
        lock_registry(&registry).insert(bound_port, tx);

        let stats = Arc::new(ForwarderStats::new());
        let stats_clone = Arc::clone(&stats);
        let local_host = config.local_host.clone();
        let local_port = config.local_port;

        let (death_tx, death_rx) = tokio::sync::oneshot::channel();
        let task_handle = tokio::spawn(async move {
            let _death = death_tx;
            Self::forward_loop(rx, &local_host, local_port, stats_clone).await;
        });

        Ok(Self {
            task_handle: Some(task_handle),
            stats,
            registry: Arc::downgrade(&registry),
            bound_port,
            remote_host,
            session: Arc::new(session),
            death: Some(death_rx),
        })
    }

    /// The port the SSH server actually bound. Equals `config.remote_port` for a
    /// fixed request; when `0` was requested the server picks an ephemeral port
    /// and returns it here.
    pub fn bound_port(&self) -> u32 {
        self.bound_port
    }

    /// Get current tunnel statistics.
    pub fn get_stats(&self) -> TunnelStats {
        self.stats.to_tunnel_stats()
    }

    /// Take the forwarder-death receiver (once) for the tunnel supervisor.
    pub fn take_death_signal(&mut self) -> Option<tokio::sync::oneshot::Receiver<()>> {
        self.death.take()
    }

    /// Stop the forwarder: abort the forward loop and with it every relay it
    /// started (#7297, REL-20), deregister from the channel registry, and ask
    /// the server to close its listener.
    ///
    /// The server-side listener belongs to the SSH connection, so aborting the
    /// local loop alone left it accepting until the session ended (#5169). The
    /// `cancel-tcpip-forward` request is sent from a spawned task (this is
    /// synchronous and runs from `Drop`); without a runtime it is skipped and the
    /// listener closes with the session instead. Idempotent.
    pub fn stop(&mut self) {
        let Some(handle) = self.task_handle.take() else {
            return;
        };
        handle.abort();
        // Recover the guard on poison so deregistration still runs even after a
        // sibling forwarder panicked while holding the lock (CORE-028).
        if let Some(registry) = self.registry.upgrade() {
            lock_registry(&registry).remove(&self.bound_port);
        }
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            let session = Arc::clone(&self.session);
            let host = self.remote_host.clone();
            let port = self.bound_port;
            runtime.spawn(async move {
                let cancel = session.cancel_tcpip_forward(host, port);
                match tokio::time::timeout(CANCEL_FORWARD_TIMEOUT, cancel).await {
                    Ok(Ok(())) => {}
                    Ok(Err(e)) => tracing::debug!("cancel-tcpip-forward for port {port}: {e}"),
                    Err(_) => tracing::debug!("cancel-tcpip-forward for port {port} timed out"),
                }
            });
        }
    }

    async fn forward_loop(
        mut rx: tokio::sync::mpsc::UnboundedReceiver<IncomingChannel>,
        local_host: &str,
        local_port: u16,
        stats: Arc<ForwarderStats>,
    ) {
        // Bound the number of concurrently-relayed channels (CORE-027). A permit
        // is acquired before spawning the relay and held inside the task via an
        // owned permit, so it frees automatically when the relay ends.
        let limiter = Arc::new(tokio::sync::Semaphore::new(
            MAX_CONCURRENT_FORWARDED_CONNECTIONS,
        ));
        // Owns the relays: a stop aborts this loop, and dropping the set aborts
        // every relay in it (#7297, REL-20).
        let mut relays = tokio::task::JoinSet::new();
        loop {
            let incoming = tokio::select! {
                incoming = rx.recv() => incoming,
                Some(_) = relays.join_next(), if !relays.is_empty() => continue,
            };
            let Some(incoming) = incoming else { break };
            // At capacity: drop (close) the excess incoming channel instead of
            // spawning an unbounded task. `try_acquire_owned` never blocks the
            // forward loop.
            let permit = match Arc::clone(&limiter).try_acquire_owned() {
                Ok(permit) => permit,
                Err(_) => {
                    tracing::warn!(
                        "Remote forward at capacity ({} concurrent connections); \
                         dropping incoming channel",
                        MAX_CONCURRENT_FORWARDED_CONNECTIONS
                    );
                    drop(incoming);
                    continue;
                }
            };
            let active = ActiveConnection::new(&stats);
            let local_addr = format!("{}:{}", local_host, local_port);
            let stats = Arc::clone(&stats);
            relays.spawn(async move {
                let _permit = permit;
                let _active = active;
                // Always read, so a local target that stops reading stalls
                // only this channel (#7297).
                let channel = DrainedChannel::new(incoming.channel);
                let severed = channel.severed();
                relay_to_local(channel, &local_addr, &stats, Some(severed)).await;
            });
        }
    }
}

impl Drop for RemoteForwarder {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Relay a single incoming forwarded channel to the configured local target.
///
/// Generic over the channel byte stream so the relay/stats-accounting logic is
/// unit-testable with an in-memory stream — the production caller passes the
/// incoming channel as a [`DrainedChannel`] (#2044, #7297).
async fn relay_to_local<S>(
    mut channel_stream: S,
    local_addr: &str,
    stats: &ForwarderStats,
    severed: Option<tokio_util::sync::CancellationToken>,
) where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let mut tcp = match tokio::net::TcpStream::connect(local_addr).await {
        Ok(s) => s,
        Err(e) => {
            tracing::error!(
                "Remote forward: failed to connect to local {}: {}",
                local_addr,
                e
            );
            // What it is for refused here (#6028, slice 10).
            stats.note_refused();
            return;
        }
    };

    if let Ok((sent, received)) = relay(&mut tcp, &mut channel_stream, severed).await {
        stats.add_bytes_sent(sent);
        stats.add_bytes_received(received);
    }
}

#[cfg(test)]
mod tests {
    //! Unit tests for the remote forwarder's per-channel relay to a local
    //! target, driven with an in-memory duplex standing in for the SSH channel
    //! plus a loopback echo server as the local target (#2044). The
    //! `tcpip_forward` request itself needs a live SSH session and is covered by
    //! the integration lanes; here we lock in the relay + stats-accounting path
    //! that previously sat at 0% coverage.

    use std::time::Duration;

    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use super::*;

    /// Spawn a loopback TCP echo server, returning its `host:port`.
    async fn spawn_echo_server() -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind echo server");
        let addr = listener.local_addr().expect("addr").to_string();
        tokio::spawn(async move {
            while let Ok((mut sock, _)) = listener.accept().await {
                tokio::spawn(async move {
                    // Echo every byte back until the relay half-closes, then shut
                    // our own write half down cleanly. Draining to EOF before
                    // closing (rather than dropping the socket abruptly) makes the
                    // teardown a graceful FIN instead of a windows-loopback RST —
                    // an RST made the relay's `copy_bidirectional` return `Err`,
                    // which skipped the stats update and flaked the byte-count
                    // assertion below on windows CI (#2395).
                    let (mut rd, mut wr) = sock.split();
                    let _ = tokio::io::copy(&mut rd, &mut wr).await;
                    let _ = wr.shutdown().await;
                });
            }
        });
        addr
    }

    /// A loopback address that can never be connected to. Port `0` is not a
    /// connectable target, so `TcpStream::connect` fails immediately on every
    /// platform — deterministic, with no bind-then-drop probe that could race a
    /// busy CI runner (#2280).
    const UNREACHABLE_LOCAL_ADDR: &str = "127.0.0.1:0";

    #[tokio::test]
    async fn relays_channel_to_local_target_and_records_stats() {
        let addr = spawn_echo_server().await;
        let stats = Arc::new(ForwarderStats::new());

        // `channel_stream` stands in for the SSH channel; `peer` is the remote
        // side that would write into it.
        let (channel_stream, mut peer) = tokio::io::duplex(64 * 1024);
        let stats_clone = Arc::clone(&stats);
        let addr_clone = addr.clone();
        let relay = tokio::spawn(async move {
            relay_to_local(channel_stream, &addr_clone, &stats_clone, None).await;
        });

        peer.write_all(b"hello").await.expect("write to channel");
        // Half-close the channel's write side so `copy_bidirectional` sees EOF on
        // the channel->local direction; the local target then closes its end,
        // ending the copy so the byte counts are recorded. Draining the echo with
        // `read_to_end` (instead of an exact read then an immediate `drop(peer)`)
        // lets the relay finish its own shutdown gracefully, so the copy returns
        // `Ok` deterministically rather than racing into an `Err` that would drop
        // the stats — the windows flake fixed here (#2395).
        peer.shutdown().await.expect("half-close channel");

        let mut echoed = Vec::new();
        peer.read_to_end(&mut echoed).await.expect("read echo");
        assert_eq!(&echoed, b"hello", "channel <-> local relay round-trips");

        // `peer` stays alive until after the relay task is joined; dropping it
        // early raced the relay's channel shutdown.
        tokio::time::timeout(Duration::from_secs(3), relay)
            .await
            .expect("relay finished")
            .expect("relay task ok");

        let snap = stats.to_tunnel_stats();
        assert_eq!(snap.bytes_sent, 5);
        assert_eq!(snap.bytes_received, 5);
    }

    #[tokio::test]
    async fn relay_to_unreachable_local_target_is_a_no_op() {
        let stats = Arc::new(ForwarderStats::new());
        let (channel_stream, _peer) = tokio::io::duplex(1024);

        // Should return promptly without panicking and without recording bytes.
        tokio::time::timeout(
            Duration::from_secs(3),
            relay_to_local(channel_stream, UNREACHABLE_LOCAL_ADDR, &stats, None),
        )
        .await
        .expect("relay returns on connect failure");

        let snap = stats.to_tunnel_stats();
        assert_eq!(snap.bytes_sent, 0);
        assert_eq!(snap.bytes_received, 0);
        // What it is for refused here (#6028, slice 10).
        assert_eq!(snap.refused, 1);
    }

    /// CORE-028: a forwarder task panicking while it holds the registry lock
    /// must not turn every later registry access into a panic. The production
    /// accessor recovers the poisoned guard, so `start`'s insert and `stop`'s
    /// remove keep working for all the other tunnels sharing the registry.
    #[test]
    fn lock_registry_recovers_from_poison() {
        let registry: ForwardedChannelRegistry = Arc::default();

        // Poison the mutex the way a panicking forwarder task would: panic while
        // holding the lock. `catch_unwind` keeps the test process alive.
        let to_poison = Arc::clone(&registry);
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = to_poison.lock().expect("first lock");
            panic!("simulated forwarder panic while holding registry lock");
        }));
        assert!(result.is_err(), "closure should have panicked");
        assert!(
            registry.lock().is_err(),
            "mutex must be poisoned after the panic"
        );

        // The production accessor still yields a usable guard instead of
        // propagating the poison as another panic.
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        lock_registry(&registry).insert(4242, tx);
        assert_eq!(
            lock_registry(&registry).len(),
            1,
            "recovered guard must expose the inserted entry"
        );
    }
}
