use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use tokio::net::TcpListener;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender};
use tokio::sync::Mutex;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;
use tracing::{info, warn};

use crate::handler::dispatch::AgentHandler;
use crate::io::auth::ListenAuthToken;
use crate::io::tcp_accept::{enable_keepalive, AuthenticatedClient, Handshakes};
use crate::io::transport::run_transport_loop_with_priority;
use crate::io::update_auth::UpdateAuth;
use crate::ki_prompt::KiPromptHub;
use crate::monitoring::orphan_reaper::orphan_grace_from_env;
use crate::monitoring::{MonitoringManager, MonitoringManagerApi};
use crate::protocol::messages::JsonRpcNotification;
use crate::registry::build_registry;
use crate::registry_daemon::client::{RegistryClient, RegistryConfig};
use crate::service::AgentServiceRegistry;
use crate::session::definitions::{ConnectionStore, ConnectionStoreApi};
use crate::session::manager::SessionManager;

/// How long a replaced or stopping client's transport loop gets to wind down
/// after it is cancelled. A loop stuck writing to a dead peer (full send
/// buffer, no ACKs) never reaches its cancellation point; past this grace it is
/// dropped, which closes the socket.
const CLIENT_STOP_GRACE: std::time::Duration = std::time::Duration::from_secs(2);

/// Run the NDJSON transport loop over a TCP listener.
///
/// Binds to `addr` (validated by [`crate::io::listen_addr`]) and serves one
/// *active* client at a time (#7664). Every accepted socket gets TCP keepalive
/// and runs its auth handshake concurrently with the others (bounded, see
/// [`crate::io::tcp_accept`]); only a successful auth takes the active-client
/// slot, so an unauthenticated peer cannot block anyone. A client that
/// authenticates while another is active replaces it (last writer wins, as
/// sessions do), so a stale half-open client can never lock the agent out. The `SessionManager`, the
/// hosted-service registry and the notification channel are shared across
/// connections, so sessions and agent-hosted services (#3910) persist when a
/// client disconnects and reconnects. Monitoring subscriptions persist too,
/// but only for a grace period after the client disconnects (#5306, see
/// [`crate::monitoring::orphan_reaper`]).
///
/// The accept loop exits when the cancellation token is triggered.
pub async fn run_tcp_listener(
    addr: SocketAddr,
    shutdown: CancellationToken,
    allow_self_update: bool,
    update_strategy: crate::update::UpdateStrategy,
) -> anyhow::Result<()> {
    let (notification_tx, notification_rx) =
        tokio::sync::mpsc::unbounded_channel::<JsonRpcNotification>();
    // SSH keyboard-interactive prompts (#3375), drained even mid-request.
    let (priority_tx, priority_rx) = tokio::sync::mpsc::unbounded_channel::<JsonRpcNotification>();
    let registry = Arc::new(build_registry());
    let session_manager = SessionManager::new(notification_tx.clone(), registry).into_arc();
    let connection_store = Arc::new(ConnectionStore::new(ConnectionStore::default_path()));
    let update_tx = notification_tx.clone();
    let test_update_tx = notification_tx.clone();
    let registry_tx = notification_tx.clone();
    let tool_tx = notification_tx.clone();
    let monitoring_manager = Arc::new(MonitoringManager::new(
        notification_tx,
        connection_store.clone(),
    ));
    // Monitors outlive a client disconnect so a reconnect keeps streaming, but
    // only for this grace: then no client can receive them and they are
    // stopped (#5306).
    let monitoring_orphan_grace = orphan_grace_from_env();

    // Join the host-wide registry (ADR-11). One per process, shared by every
    // client this listener serves — the same lifetime as the `SessionManager`
    // above, and for the same reason: it is host state, not client state.
    let registry_client = Arc::new(RegistryClient::start(
        RegistryConfig::default(),
        registry_tx,
        shutdown.child_token(),
    ));

    // Agent-hosted services (embedded servers, HTTP monitors) are host state
    // too: one registry for every connection, so a service one client started
    // stays reachable from the next instead of being orphaned (#3910).
    let service_registry = Arc::new(AgentServiceRegistry::with_builtin_services());

    // Ensure default shell connection exists on first run
    connection_store.ensure_default_shell().await;

    // Recover sessions from previous agent run
    session_manager.recover_sessions().await;

    // Reclaim pre-existing orphan session files whose state entry was lost too
    // (#2807). In the background: probing a dead socket takes up to the short
    // recovery connect timeout, which must not delay the `initialize` handshake.
    let sweep_manager = session_manager.clone();
    tokio::spawn(async move {
        sweep_manager.sweep_orphan_session_files().await;
    });

    // Optional background GitHub self-update check (off unless opted in).
    crate::update::spawn_self_update_task(
        crate::update::UpdateConfig::from_env(
            allow_self_update,
            update_strategy,
            env!("CARGO_PKG_VERSION"),
        ),
        session_manager.clone(),
        update_tx,
        shutdown.child_token(),
    );

    // Test-only (#1546): arm the deferred-update E2E hook when the env gate is
    // set. Seeded AFTER `SessionManager::new` so the #1551 startup prune has
    // already run and cannot sweep the record we just staged. Compiled out of
    // release builds entirely: `TestUpdateHook` is an inert no-op that
    // never reads the environment there, so this is a completely untouched code
    // path in production.
    let test_update = crate::update::TestUpdateHook::from_env();
    test_update.seed(&session_manager).await;

    // Test-only (#1579): stretch the startup window so a regression test can
    // observe the bind/accept ordering deterministically. `None` — and so a
    // zero-cost no-op — in production. Runs BEFORE the bind below so that the
    // simulated slow init happens while the port is still un-connectable,
    // exactly as the real #1551 startup work now does.
    startup_test_delay().await;

    // Generate the per-instance auth token and write its 0600 file BEFORE the
    // listener binds. Writing it first guarantees the file
    // exists by the time the port is connectable, so the legitimate launcher can
    // read it. A failure here is fatal: the `--listen` transport must never come
    // up unauthenticated (fail closed).
    let auth_token = ListenAuthToken::generate_and_persist()?;

    // Bind and announce readiness only now, after all the startup work above
    // has finished (#1579). Binding earlier makes `Listening on …` a lie: the
    // kernel accepts connections into the listen backlog the instant the socket
    // is bound, so a client's `connect` succeeds while this task is still deep
    // in `SessionManager::new`'s #1551 binary byte-compare, `ensure_default_shell`
    // and `recover_sessions` — and then the client's `initialize` stalls with no
    // reader until the accept loop below is finally reached. By binding last, the
    // log line is a true readiness signal and an early client is cleanly refused
    // (the desktop retries with backoff) instead of accepted-then-stalled.
    let listener = TcpListener::bind(addr).await?;
    info!("Listening on {}", listener.local_addr()?);

    let ctx = Arc::new(ClientContext {
        session_manager: session_manager.clone(),
        connection_store,
        monitoring_manager: monitoring_manager.clone(),
        service_registry: service_registry.clone(),
        registry_client,
        tool_tx,
        priority_tx,
        auth_token: auth_token.clone(),
        test_update,
        test_update_tx,
        monitoring_orphan_grace,
        channels: Arc::new(Mutex::new(ClientChannels {
            notification_rx,
            priority_rx,
        })),
    });
    let mut handshakes = Handshakes::new(auth_token);
    let mut active: Option<ActiveClient> = None;

    loop {
        tokio::select! {
            _ = shutdown.cancelled() => {
                info!("Shutdown signal received, stopping TCP listener");
                break;
            }

            accept_result = listener.accept() => {
                // A transient accept() error (e.g. the peer aborted the pending
                // connection, or the process briefly hit its file-descriptor
                // limit under load) must not tear down the whole listener — that
                // would drop every other client and exit the agent. Log and keep
                // accepting; a short yield avoids a busy-spin if the condition
                // persists.
                let (stream, peer) = match accept_result {
                    Ok(conn) => conn,
                    Err(e) => {
                        warn!("accept() failed, continuing to listen: {}", e);
                        tokio::time::sleep(Duration::from_millis(20)).await;
                        continue;
                    }
                };
                info!("Client connected from {}", peer);
                if let Err(e) = enable_keepalive(&stream) {
                    warn!("could not enable TCP keepalive for {peer}: {e}");
                }
                handshakes.start(stream, peer);
            }

            authenticated = handshakes.next(), if !handshakes.is_empty() => {
                let Some(client) = authenticated else { continue };
                if let Some(previous) = active.take() {
                    info!(
                        "Client {} authenticated; it replaces the active client {}",
                        client.peer, previous.peer
                    );
                    previous.stop().await;
                }
                active = Some(ActiveClient::start(ctx.clone(), client, shutdown.child_token()));
            }

            _ = ActiveClient::finished(&mut active) => {
                active = None;
            }
        }
    }

    if let Some(client) = active.take() {
        client.stop().await;
    }

    // Agent shutting down: stop monitoring, hosted services and all sessions
    info!("Shutting down — stopping monitoring, hosted services and all sessions");
    monitoring_manager.shutdown().await;
    service_registry.stop_all().await;
    session_manager.close_all().await;

    // Best-effort hygiene: remove the per-instance token file. A stale file is
    // harmless (the next start overwrites it before the port is connectable), so
    // a failure is logged, not fatal.
    crate::io::auth::remove_token_file();

    Ok(())
}

/// The notification channels a client's transport loop drains. One set for
/// the whole listener; the active client holds the lock while it runs.
struct ClientChannels {
    notification_rx: UnboundedReceiver<JsonRpcNotification>,
    priority_rx: UnboundedReceiver<JsonRpcNotification>,
}

/// Host state shared by every client the listener serves.
struct ClientContext {
    session_manager: Arc<SessionManager>,
    connection_store: Arc<ConnectionStore>,
    monitoring_manager: Arc<MonitoringManager>,
    service_registry: Arc<AgentServiceRegistry>,
    registry_client: Arc<RegistryClient>,
    tool_tx: UnboundedSender<JsonRpcNotification>,
    priority_tx: UnboundedSender<JsonRpcNotification>,
    auth_token: ListenAuthToken,
    test_update: crate::update::TestUpdateHook,
    test_update_tx: UnboundedSender<JsonRpcNotification>,
    monitoring_orphan_grace: Duration,
    channels: Arc<Mutex<ClientChannels>>,
}

/// The client currently served, running in its own task.
struct ActiveClient {
    peer: SocketAddr,
    stop: CancellationToken,
    task: JoinHandle<()>,
}

impl ActiveClient {
    fn start(
        ctx: Arc<ClientContext>,
        client: AuthenticatedClient,
        stop: CancellationToken,
    ) -> Self {
        let peer = client.peer;
        let task = tokio::spawn(serve_client(ctx, client, stop.clone()));
        Self { peer, stop, task }
    }

    /// Resolves when the active client's task ends on its own (disconnect,
    /// error, `agent.shutdown`); pends forever while there is none.
    async fn finished(active: &mut Option<Self>) {
        match active {
            Some(client) => {
                if let Err(e) = (&mut client.task).await {
                    warn!("client {} task failed: {e}", client.peer);
                }
            }
            None => std::future::pending().await,
        }
    }

    /// Stop the client and wait until its cleanup (detach, deregister) is done,
    /// so the next client starts from a clean slate.
    async fn stop(self) {
        self.stop.cancel();
        if let Err(e) = self.task.await {
            warn!("client {} task failed: {e}", self.peer);
        }
    }
}

/// Serve one authenticated client until it disconnects or is stopped, then
/// detach its sessions so they stay alive for the next client.
async fn serve_client(
    ctx: Arc<ClientContext>,
    client: AuthenticatedClient,
    stop: CancellationToken,
) {
    let AuthenticatedClient {
        mut reader,
        mut writer,
        peer,
    } = client;
    let mut channels = ctx.channels.clone().lock_owned().await;

    // Drain stale notifications from the previous connection. Buffered data
    // is preserved in serial ring buffers and replayed on attach, so these
    // are not needed.
    while channels.notification_rx.try_recv().is_ok() {}
    while channels.priority_rx.try_recv().is_ok() {}

    // Test-only (#1546): re-announce the staged update to the client that just
    // attached. This has to sit AFTER the drain above — anything queued before
    // a client connects is discarded — which is exactly why a staged update is
    // otherwise never replayed on attach and the deferred path is unreachable
    // from a live test. Inert (and compiled out) in release builds.
    ctx.test_update
        .notify_attached(&ctx.test_update_tx, env!("CARGO_PKG_VERSION"));

    // A failure to build the per-connection handler must not kill the
    // listener — drop this client and keep serving the rest.
    let handler = match AgentHandler::with_service_registry(
        ctx.session_manager.clone(),
        ctx.connection_store.clone() as Arc<dyn ConnectionStoreApi>,
        ctx.monitoring_manager.clone() as Arc<dyn MonitoringManagerApi>,
        ctx.service_registry.clone(),
    ) {
        Ok(handler) => handler
            .with_registry_client(ctx.registry_client.clone())
            .with_notification_sender(ctx.tool_tx.clone())
            .with_ki_prompt_relay(KiPromptHub::global(), ctx.priority_tx.clone())
            // #3213: the update RPCs require this instance's token again, on
            // top of the handshake.
            .with_update_auth(UpdateAuth::new(
                ctx.auth_token.clone(),
                crate::io::auth::token_file_path(),
            )),
        Err(e) => {
            warn!(
                "failed to build handler for {}, dropping client: {}",
                peer, e
            );
            return;
        }
    };

    // Counted from here to the disconnect below, so a reap armed by the
    // previous client's disconnect is cancelled (#5306).
    ctx.monitoring_manager.client_connected();

    let ClientChannels {
        notification_rx,
        priority_rx,
    } = &mut *channels;
    let transport = run_transport_loop_with_priority(
        &mut reader,
        &mut writer,
        &handler,
        notification_rx,
        priority_rx,
        stop.clone(),
    );
    let result = tokio::select! {
        result = transport => result,
        () = async {
            stop.cancelled().await;
            tokio::time::sleep(CLIENT_STOP_GRACE).await;
        } => Err(anyhow::anyhow!(
            "transport loop did not stop within {CLIENT_STOP_GRACE:?}; dropped"
        )),
    };

    match result {
        Ok(()) => info!("Client {} disconnected", peer),
        Err(e) => warn!("Client {} error: {}", peer, e),
    }

    // Clear this client from the registry now that its connection has ended
    // (the handler is per-connection in listen mode).
    handler.deregister_client().await;

    // Detach all sessions so they remain alive for the next client.
    ctx.session_manager.detach_all().await;

    // Arm the orphan-monitor reap: stopped after the grace unless a client
    // connects first (#5306).
    ctx.monitoring_manager
        .client_disconnected(ctx.monitoring_orphan_grace);
}

/// Test-only startup delay gate (#1579).
///
/// When `TERMIHUB_TEST_STARTUP_DELAY_MS` is set to a positive integer, sleep
/// that many milliseconds on the startup path just before the listener binds.
/// This lets `crates/agent/tests/tcp_listener_readiness.rs` reproduce the class of slow
/// init (`SessionManager::new`'s #1551 binary byte-compare, session recovery)
/// that made the accept-before-ready race observable, without depending on real
/// machine load.
///
/// This is pure test scaffolding, so it is compiled **only into debug builds**
/// (`#[cfg(debug_assertions)]`). The `crates/agent/tests/tcp_listener_readiness.rs`
/// integration test spawns `CARGO_BIN_EXE_termihub-agent`, which cargo builds in
/// the same (debug) profile as the test, so the hook is present exactly where
/// that regression test needs it. In `--release` builds the whole hook — env
/// lookup and all — is gone, replaced by the empty no-op below, so
/// no test scaffolding or env-var-triggered behaviour ships in the release agent.
#[cfg(debug_assertions)]
async fn startup_test_delay() {
    if let Some(ms) = std::env::var("TERMIHUB_TEST_STARTUP_DELAY_MS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .filter(|ms| *ms > 0)
    {
        tokio::time::sleep(std::time::Duration::from_millis(ms)).await;
    }
}

/// Release build of [`startup_test_delay`]: a no-op. The #1579 startup-delay
/// scaffolding is compiled out of release agent binaries entirely.
#[cfg(not(debug_assertions))]
async fn startup_test_delay() {}
