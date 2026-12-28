//! [`ConnectionType`] implementation that forwards all calls to a remote
//! agent via JSON-RPC through [`AgentConnectionManager`].
//!
//! The desktop creates a `RemoteProxy` instead of a concrete backend when
//! the user specifies an `agent_id`. All terminal I/O, file browsing, and
//! monitoring operations are proxied to the agent over the SSH transport.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

/// Default monitoring collection interval in milliseconds (#1233).
///
/// Matches the agent's own default; `set_interval` overrides it per subscription.
const DEFAULT_MONITORING_INTERVAL_MS: u64 = 2000;

/// Channel capacity for the status-derivation driver's stats/status streams.
///
/// Matches the SSH provider's sizing: stats are frequent (small buffer),
/// status transitions are rare.
const MONITORING_CHANNEL_CAPACITY: usize = 16;
const MONITORING_STATUS_CHANNEL_CAPACITY: usize = 8;

/// Key of the remote connect settings carrying the desktop `session_id` that
/// [`RemoteProxy`] forwards as `connection.create`'s `correlation_id` (#3085).
pub(crate) const CORRELATION_ID_KEY: &str = "correlationId";

/// Why an unattended connect of an agent-hosted target was refused on an agent
/// older than protocol 0.23.0 (#3877), tagged `agent_outdated`.
pub(crate) const AGENT_TOO_OLD_FOR_UNATTENDED: &str = "agent too old for unattended connect";

/// Grace added on top of the collection interval before a *missing* agent
/// sample counts as one failed collect.
///
/// A sample can arrive slightly late under agent-runner load without meaning the
/// stream has dropped; the grace absorbs that jitter. `DEFAULT_STALE_THRESHOLD`
/// consecutive missed windows are still required before the monitor reports
/// `Stale`, so a single late sample never flaps the indicator.
const MONITORING_FRESHNESS_GRACE_MS: u64 = 1000;

// Note: `Mutex` is used only for fields that need interior mutability
// through `&self` (remote_session_id, remote_type_id, etc.).
// `file_browser_proxy` and `monitoring_proxy` use plain `Option` because
// they are only set in `connect(&mut self)` and cleared in
// `disconnect(&mut self)`, so mutable access is guaranteed.

use serde_json::Value;
use tracing::{debug, warn};

use termihub_core::connection::{
    AutoLoginFailure, Capabilities, ConnectionType, DirectoryFallback, OutputReceiver,
    OutputReplay, SerialLine, SerialPortAdvisory, SessionEndCause, SettingsSchema,
    SshNegotiatedAlgorithms, TelnetCommand,
};
use termihub_core::errors::{CoreError, FileError, SessionError};
use termihub_core::files::paste_guard::PathCanonicalizer;
use termihub_core::files::shared_fs::{FilesystemHint, FilesystemId};
use termihub_core::files::{FileAttributeOps, FileBrowser, FileEntry};
use termihub_core::monitoring::{
    agent_recovery_budget, CollectLoopState, KillSignal, MonitorStatus, MonitorStatusReason,
    MonitorStatusSender, MonitoringProvider, MonitoringReceiver, MonitoringSender,
    MonitoringSubscription, ProcessError, ProcessListQuery, ProcessListing, ProcessManager,
    DEFAULT_STALE_THRESHOLD,
};
use termihub_core::protocol::methods::{
    ConnectionTypesResult, FilesListResult, FilesReadResult, MonitoringStatusNotification,
    MonitoringSubscribeParams, MonitoringUnsubscribeParams, ProcessesListResult,
    SshAlgorithmsParams, SshAlgorithmsResult, TelnetCommandParams, CONNECTION_SSH_ALGORITHMS,
    CONNECTION_TELNET_COMMAND,
};
use termihub_core::session::serial_trace::{self, TracePoint};

use crate::session::ssh_keyboard_interactive::current_prompt_owner;
use crate::terminal::agent_manager::auto_login::AutoLoginSender;
use crate::terminal::agent_manager::{AgentRpcClient, SessionEndSlot};
use crate::terminal::backend::{OutputPosition, OutputSender, OUTPUT_CHANNEL_CAPACITY};
use crate::utils::errors::TerminalError;

/// A [`ConnectionType`] implementation that proxies all operations to a
/// remote agent via JSON-RPC.
///
/// Created by the [`SessionManager`](super::manager::SessionManager) when
/// `agent_id` is provided during connection creation.
pub struct RemoteProxy {
    agent_id: String,
    /// The remote session ID assigned by the agent after `connection.create`.
    remote_session_id: Mutex<Option<String>>,
    agent_manager: Arc<dyn AgentRpcClient>,
    /// The type_id of the remote connection (e.g., "local", "ssh").
    remote_type_id: Mutex<String>,
    /// Capabilities reported by the agent for this connection type.
    remote_capabilities: Mutex<Capabilities>,
    /// std output channel for receiving data from agent_manager.
    std_output_rx: Mutex<Option<mpsc::Receiver<Vec<u8>>>>,
    /// Where the agent's last replay starts in the session's output (#5990).
    output_position: OutputPosition,
    /// Whether the proxy is connected to a remote session.
    connected: AtomicBool,
    /// File browser proxy (set during connect if supported).
    file_browser_proxy: Option<RemoteFileBrowserProxy>,
    /// Monitoring proxy (set during connect if supported).
    monitoring_proxy: Option<Arc<RemoteMonitoringProxy>>,
    /// Process manager proxy (list / kill), set up on connect when the remote
    /// session can be inspected.
    process_proxy: Option<Arc<RemoteProcessProxy>>,
    /// The remote session's files-only verdict (#4081): flipped by the agent
    /// manager when the agent reports `connection.filesOnly` — the session's
    /// SSH host refused the shell but serves files. Read through
    /// [`files_only_watch`](ConnectionType::files_only_watch).
    files_only: tokio::sync::watch::Sender<bool>,
    /// The remote session's auto-login report (#8761): set by the agent
    /// manager when the agent reports `connection.autoLoginFailure` — the
    /// session's telnet auto-login was rejected or timed out. Read through
    /// [`auto_login_watch`](ConnectionType::auto_login_watch).
    auto_login: AutoLoginSender,
    /// How the remote session ended on its own: recorded by the agent manager
    /// when the agent's `connection.exit` carries an `end_cause` (#5732) or a
    /// real `exit_status` (#5742), read through
    /// [`end_cause`](ConnectionType::end_cause) and
    /// [`exit_code`](ConnectionType::exit_code) once the output stream ended.
    /// Empty for an agent older than protocol 0.38.0.
    end_cause: SessionEndSlot,
    /// A hosted local shell's missing starting directory, from the agent's
    /// `connection.create` result (#6757). `None` for an older agent.
    directory_fallback: Option<DirectoryFallback>,
    /// A hosted serial session's ModemManager advisory, from the agent's
    /// `connection.create` result (#7497). `None` for an older agent. An
    /// in-place reopen's advisory reaches the tab as the `serial-advisory`
    /// event instead.
    serial_advisory: Option<SerialPortAdvisory>,
}

impl RemoteProxy {
    /// Create a new disconnected `RemoteProxy`.
    ///
    /// Call [`connect()`](ConnectionType::connect) with settings JSON
    /// containing `type` and connection-specific parameters to establish
    /// the remote session.
    pub fn new(agent_id: String, agent_manager: Arc<dyn AgentRpcClient>) -> Self {
        Self {
            agent_id,
            remote_session_id: Mutex::new(None),
            agent_manager,
            remote_type_id: Mutex::new("remote".to_string()),
            remote_capabilities: Mutex::new(Capabilities {
                monitoring: false,
                file_browser: false,
                graphical: false,
                resize: true,
                persistent: false,
                terminal: true,
                // Placeholder until the agent reports; the remote's real
                // capabilities (incl. tunneling) replace these on connect.
                tunneling: false,
            }),
            std_output_rx: Mutex::new(None),
            output_position: OutputPosition::default(),
            connected: AtomicBool::new(false),
            file_browser_proxy: None,
            monitoring_proxy: None,
            process_proxy: None,
            files_only: tokio::sync::watch::channel(false).0,
            auto_login: tokio::sync::watch::channel(None).0,
            end_cause: SessionEndSlot::new(),
            directory_fallback: None,
            serial_advisory: None,
        }
    }

    fn agent_id(&self) -> &str {
        &self.agent_id
    }

    pub fn remote_session_id(&self) -> Option<String> {
        self.remote_session_id.lock().ok()?.clone()
    }

    /// Re-establish a desktop-side connection to an existing daemon session on the
    /// agent without creating a new session via JSON-RPC.
    ///
    /// Called by [`SessionManager::attach_persistent_tab`] when the desktop's
    /// session entry was cleaned up after an agent SSH disconnect, but the daemon
    /// process survived on the remote host. Registers a fresh output channel and
    /// calls `attach_session` so the daemon sends a buffer replay.
    ///
    /// The caller must insert the returned proxy into `SessionManager::sessions`
    /// under the **same** session ID that was stored in `PersistentRecord` so that
    /// the tab's `existingSessionId` prop and the pending-output buffer in
    /// `TerminalOutputDispatcher` continue to work without any frontend state update.
    ///
    /// A plain re-attach refused because **another desktop holds the session**
    /// (the typed [`TerminalError::SessionHeldByPeer`], #3404) is not a
    /// failure: the proxy is still returned — its output channel stays registered
    /// — with [`ReattachOutcome::HeldByPeer`], so the caller can keep the tab's
    /// desktop session entry and fold it `Evicted`. An explicit Reclaim (takeover
    /// attach) then resumes output on that same channel.
    pub fn reconnect_existing(
        agent_id: String,
        remote_session_id: String,
        agent_manager: Arc<dyn AgentRpcClient>,
    ) -> Result<(Self, ReattachOutcome), SessionError> {
        // Unbounded: the I/O task never blocks or drops output (#4416).
        let (std_tx, std_rx) = mpsc::channel::<Vec<u8>>();
        let output_position = OutputPosition::default();

        agent_manager
            .register_session_output(
                &agent_id,
                &remote_session_id,
                OutputSender::new(std_tx, output_position.clone()),
            )
            .map_err(|e| SessionError::SpawnFailed(e.to_string()))?;

        // A files-only session (#4081) says so again on this attach.
        let files_only = tokio::sync::watch::channel(false).0;
        register_files_only(&*agent_manager, &agent_id, &remote_session_id, &files_only);
        // So does a failed auto-login (#8761).
        let auto_login = tokio::sync::watch::channel(None).0;
        register_auto_login(&*agent_manager, &agent_id, &remote_session_id, &auto_login);
        let end_cause = SessionEndSlot::new();
        register_session_end(&*agent_manager, &agent_id, &remote_session_id, &end_cause);

        let outcome = match agent_manager.attach_session(&agent_id, &remote_session_id) {
            Ok(()) => ReattachOutcome::Attached,
            Err(TerminalError::SessionHeldByPeer(_)) => ReattachOutcome::HeldByPeer,
            Err(e) => {
                // Nothing will stream on a failed re-attach: drop the sender so
                // the agent manager does not keep a dead route.
                let _ = agent_manager.unregister_session_output(&agent_id, &remote_session_id);
                return Err(SessionError::SpawnFailed(e.to_string()));
            }
        };

        let proxy = Self {
            agent_id,
            remote_session_id: Mutex::new(Some(remote_session_id)),
            agent_manager,
            remote_type_id: Mutex::new("remote".to_string()),
            remote_capabilities: Mutex::new(Capabilities {
                monitoring: false,
                file_browser: false,
                graphical: false,
                resize: true,
                persistent: true,
                terminal: true,
                // Placeholder until the agent reports; the remote's real
                // capabilities (incl. tunneling) replace these on connect.
                tunneling: false,
            }),
            std_output_rx: Mutex::new(Some(std_rx)),
            output_position,
            connected: AtomicBool::new(true),
            file_browser_proxy: None,
            monitoring_proxy: None,
            process_proxy: None,
            files_only,
            auto_login,
            end_cause,
            // A re-attach is not a start: the strip was shown when it started.
            directory_fallback: None,
            serial_advisory: None,
        };
        Ok((proxy, outcome))
    }
}

/// How long the security popover waits for the agent's
/// `connection.sshAlgorithms` answer (#5896) before it falls back.
const SSH_ALGORITHMS_TIMEOUT: Duration = Duration::from_secs(5);

/// How long a telnet command may take (#9568): longer than the agent's own
/// write timeout on a stalled server, so its typed failure normally wins.
const TELNET_COMMAND_TIMEOUT: Duration = Duration::from_secs(30);

/// The algorithms in a `connection.sshAlgorithms` result (#5896); `None` for
/// a `null` answer or one this desktop cannot read.
fn parse_ssh_algorithms(value: Value) -> Option<SshNegotiatedAlgorithms> {
    serde_json::from_value::<SshAlgorithmsResult>(value)
        .ok()?
        .algorithms
}

/// Map a failed agent `connection.create` to the core error the connect
/// returns. A rejected credential stays the typed [`SessionError::AuthFailed`]
/// (#3089) so the session manager folds the terminal `authFailed` state for an
/// agent tab just as for a direct one; every other failure keeps its
/// stringified `SpawnFailed` form (and any `[thub-code:*]` marker in it).
fn create_error_to_session_error(e: TerminalError) -> SessionError {
    match e {
        // The message carries an SSH failure's cause (#8841, #8842).
        TerminalError::AuthFailed(message) => SessionError::auth_failed_from_message(&message),
        other => SessionError::SpawnFailed(other.to_string()),
    }
}

/// How a [`RemoteProxy::reconnect_existing`] re-attach resolved (#3404).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReattachOutcome {
    /// The plain attach succeeded; this desktop controls the session.
    Attached,
    /// The plain attach was refused because another desktop holds the session.
    /// The output channel is registered, but nothing streams until an
    /// explicit Reclaim takes the session over.
    HeldByPeer,
}

#[async_trait::async_trait]
impl ConnectionType for RemoteProxy {
    fn type_id(&self) -> &str {
        // Return a static string; callers wanting the actual remote type
        // should check session info.
        "remote"
    }

    fn display_name(&self) -> &str {
        "Remote"
    }

    fn settings_schema(&self) -> SettingsSchema {
        // Remote connections use the agent's schema, not a local one.
        SettingsSchema { groups: vec![] }
    }

    fn capabilities(&self) -> Capabilities {
        self.remote_capabilities
            .lock()
            .map(|c| c.clone())
            .unwrap_or(Capabilities {
                monitoring: false,
                file_browser: false,
                graphical: false,
                resize: true,
                persistent: false,
                terminal: true,
                tunneling: false,
            })
    }

    async fn connect(&mut self, settings: Value) -> Result<(), SessionError> {
        self.connect_cancellable(settings, None).await
    }

    /// Connect to the remote session, abortable via an optional cancellation
    /// token.
    ///
    /// Cancelling the token aborts the in-flight agent handshake (create /
    /// attach / capability query) promptly instead of running it to completion,
    /// and tears down any session already created on the agent so no orphan is
    /// left behind (#1122). Without a token this behaves exactly like
    /// [`connect`](Self::connect).
    async fn connect_cancellable(
        &mut self,
        settings: Value,
        cancel: Option<tokio_util::sync::CancellationToken>,
    ) -> Result<(), SessionError> {
        // Fast path: no token → run the handshake directly.
        let Some(cancel) = cancel else {
            return self.run_connect_handshake(settings, None).await;
        };

        // Already cancelled before we even start: nothing was created, so just
        // report the cancellation without touching the agent.
        if cancel.is_cancelled() {
            return Err(SessionError::SpawnFailed(
                "remote connect cancelled".to_string(),
            ));
        }

        // Tracks the session ID created on the agent so a mid-handshake cancel
        // can close it (no orphan). Populated by the handshake as soon as
        // `create_session` succeeds — or, when the create completes only after
        // the connect was abandoned, closed right there (#3437).
        let created_sid: Arc<Mutex<CreateSlot>> = Arc::new(Mutex::new(CreateSlot::default()));

        let agent_id = self.agent_id.clone();
        let agent_manager = self.agent_manager.clone();

        tokio::select! {
            biased;
            _ = cancel.cancelled() => {
                // Cancellation fired first: drop the handshake future (releasing
                // its &mut self borrow), then tear down any session the agent
                // already created so it does not linger.
                let sid = created_sid.lock().ok().and_then(|mut slot| slot.abandon());
                if let Some(sid) = sid {
                    let _ = agent_manager.unregister_session_output(&agent_id, &sid);
                    // close_session's internal blocking_recv must not run on a
                    // tokio worker — offload to the blocking pool.
                    let _ = tokio::task::spawn_blocking(move || {
                        agent_manager.close_session(&agent_id, &sid)
                    })
                    .await;
                }
                Err(SessionError::SpawnFailed(
                    "remote connect cancelled".to_string(),
                ))
            }
            result = self.run_connect_handshake(settings, Some(created_sid.clone())) => result,
        }
    }

    async fn disconnect(&mut self) -> Result<(), SessionError> {
        let remote_sid = self.remote_session_id();
        let mut close_failure: Option<String> = None;

        if let Some(sid) = remote_sid {
            // Unregister monitoring channel if monitoring was active.
            if self.monitoring_proxy.is_some() {
                let _ = self
                    .agent_manager
                    .unregister_monitoring_output(self.agent_id(), &sid);
            }

            // Detach from output.
            let _ = self
                .agent_manager
                .unregister_session_output(self.agent_id(), &sid);

            // Close the session on the agent. Runs on the blocking thread pool
            // to keep `oneshot::Receiver::blocking_recv` off a tokio worker.
            let mgr = self.agent_manager.clone();
            let agent_id_owned = self.agent_id.clone();
            let closed =
                tokio::task::spawn_blocking(move || mgr.close_session(&agent_id_owned, &sid))
                    .await
                    .map_err(|e| e.to_string())
                    .and_then(|r| r.map_err(|e| e.to_string()));
            // A close the agent refused or never answered leaves the session
            // running on the host (#7410): report it, after the local state
            // below is released all the same (this desktop is done with it).
            close_failure = closed.err();
        }

        // Clear local state.
        if let Ok(mut sid) = self.remote_session_id.lock() {
            *sid = None;
        }
        if let Ok(mut rx) = self.std_output_rx.lock() {
            *rx = None;
        }
        self.file_browser_proxy = None;
        self.monitoring_proxy = None;
        self.process_proxy = None;
        self.directory_fallback = None;
        self.serial_advisory = None;

        self.connected.store(false, Ordering::SeqCst);
        debug!(agent_id = self.agent_id(), "Remote proxy disconnected");
        match close_failure {
            Some(cause) => Err(SessionError::ConnectionFailed(cause)),
            None => Ok(()),
        }
    }

    fn is_connected(&self) -> bool {
        self.connected.load(Ordering::SeqCst) && self.agent_manager.is_connected(self.agent_id())
    }

    fn write(&self, data: &[u8]) -> Result<(), SessionError> {
        let remote_sid = self
            .remote_session_id()
            .ok_or_else(|| SessionError::NotRunning("Not connected".to_string()))?;
        self.agent_manager
            .send_session_input(self.agent_id(), &remote_sid, data)
            .map_err(|e| SessionError::Io(std::io::Error::other(e.to_string())))
    }

    fn resize(&self, cols: u16, rows: u16) -> Result<(), SessionError> {
        let remote_sid = self
            .remote_session_id()
            .ok_or_else(|| SessionError::NotRunning("Not connected".to_string()))?;
        self.agent_manager
            .resize_session(self.agent_id(), &remote_sid, cols, rows)
            .map_err(|e| SessionError::Io(std::io::Error::other(e.to_string())))
    }

    fn output_replay(&self) -> Option<OutputReplay> {
        self.output_position.replay()
    }

    fn subscribe_output(&self) -> OutputReceiver {
        let (tokio_tx, tokio_rx) = tokio::sync::mpsc::channel(OUTPUT_CHANNEL_CAPACITY);

        // Take the std receiver and bridge it to the tokio channel. The bridge
        // blocks while the bounded tokio channel is full (a paused output
        // reader), so the backlog waits in the unbounded std channel — never
        // dropped — while the agent itself is paused (#4416).
        let std_rx = self.std_output_rx.lock().ok().and_then(|mut r| r.take());
        let remote_sid = self.remote_session_id().unwrap_or_default();

        if let Some(std_rx) = std_rx {
            std::thread::spawn(move || {
                while let Ok(data) = std_rx.recv() {
                    serial_trace::sessions().record(&remote_sid, TracePoint::DesktopPump, &data);
                    if tokio_tx.blocking_send(data).is_err() {
                        break;
                    }
                }
            });
        }

        tokio_rx
    }

    fn monitoring(&self) -> Option<&dyn MonitoringProvider> {
        self.monitoring_proxy
            .as_ref()
            .map(|p| p.as_ref() as &dyn MonitoringProvider)
    }

    fn monitoring_handle(&self) -> Option<Arc<dyn MonitoringProvider + Send + Sync>> {
        self.monitoring_proxy
            .as_ref()
            .map(|p| p.clone() as Arc<dyn MonitoringProvider + Send + Sync>)
    }

    fn file_browser(&self) -> Option<&dyn FileBrowser> {
        self.file_browser_proxy
            .as_ref()
            .map(|p| p as &dyn FileBrowser)
    }

    fn process_manager(&self) -> Option<Arc<dyn ProcessManager + Send + Sync>> {
        self.process_proxy
            .as_ref()
            .map(|p| p.clone() as Arc<dyn ProcessManager + Send + Sync>)
    }

    /// The algorithms the remote session's SSH transport negotiated (#5896),
    /// asked of the agent when the status bar's security popover opens.
    /// `None` when not connected, for a non-SSH session, and for an agent
    /// older than protocol 0.44.0 (method not found) — the popover then says
    /// only "Encrypted (SSH)".
    async fn ssh_algorithms(&self) -> Option<SshNegotiatedAlgorithms> {
        let session_id = self.remote_session_id()?;
        let mgr = self.agent_manager.clone();
        let agent_id = self.agent_id.clone();
        let params = serde_json::to_value(SshAlgorithmsParams { session_id }).ok()?;
        let reply = tokio::task::spawn_blocking(move || {
            mgr.send_request_bounded(
                &agent_id,
                CONNECTION_SSH_ALGORITHMS,
                params,
                SSH_ALGORITHMS_TIMEOUT,
            )
        })
        .await
        .ok()?;
        match reply {
            Ok(value) => parse_ssh_algorithms(value),
            Err(e) => {
                debug!(agent_id = %self.agent_id, "no SSH algorithms from the agent: {e}");
                None
            }
        }
    }

    /// Line control of the remote session's serial port (#6761), run by the
    /// agent in the session daemon that owns it. Handed out for a serial
    /// session and for a re-attached one whose type the proxy never learned
    /// ("remote"); the agent answers "no serial line" for anything else, and
    /// an agent older than protocol 0.49.0 answers method-not-found — both
    /// hide the desktop's serial menu rows. `None` while disconnected.
    fn serial_line(&self) -> Option<Arc<dyn SerialLine>> {
        let session_id = self.remote_session_id()?;
        let type_id = self.remote_type_id.lock().ok()?.clone();
        if type_id != "serial" && type_id != "remote" {
            return None;
        }
        Some(Arc::new(serial_line::RemoteSerialLine::new(
            self.agent_id.clone(),
            self.agent_manager.clone(),
            session_id,
        )))
    }

    /// A telnet command — break (#9568) or Are You There (#9570) — on the
    /// remote telnet session, written by the agent in its own connection to
    /// the server (`connection.telnetCommand`). `None` for a session the proxy
    /// knows is not telnet and for an agent that does not advertise
    /// `telnetCommands` (older than protocol 0.67.0), so the session manager
    /// refuses it as for any session without telnet commands. A
    /// re-attached session whose type the proxy never learned ("remote") asks,
    /// and the agent refuses anything but telnet. Blocks up to the request
    /// bound; the session manager runs it on a blocking thread.
    fn send_telnet_command(&self, command: TelnetCommand) -> Option<Result<(), SessionError>> {
        let type_id = self.remote_type_id.lock().ok()?.clone();
        if type_id != "telnet" && type_id != "remote" {
            return None;
        }
        let supported = self
            .agent_manager
            .get_capabilities(&self.agent_id)
            .is_some_and(|caps| caps.telnet_commands);
        if !supported {
            return None;
        }
        let Some(session_id) = self.remote_session_id() else {
            return Some(Err(SessionError::NotRunning("Not connected".to_string())));
        };
        let remote = |message: String| SessionError::Io(std::io::Error::other(message));
        let params = match serde_json::to_value(TelnetCommandParams {
            session_id,
            command,
        }) {
            Ok(params) => params,
            Err(e) => return Some(Err(remote(e.to_string()))),
        };
        Some(
            self.agent_manager
                .send_request_bounded(
                    &self.agent_id,
                    CONNECTION_TELNET_COMMAND,
                    params,
                    TELNET_COMMAND_TIMEOUT,
                )
                .map(|_| ())
                .map_err(|e| remote(e.to_string())),
        )
    }

    /// The agent's files-only verdict for the remote session (#4081), so the
    /// session manager folds `filesOnly` onto an agent tab exactly as for a
    /// direct SSH session. Stays `false` on an agent that never reports it.
    fn files_only_watch(&self) -> Option<tokio::sync::watch::Receiver<bool>> {
        Some(self.files_only.subscribe())
    }

    /// The agent's auto-login report for the remote session (#8761), so the
    /// session manager emits `auto-login-failure` for an agent-hosted telnet
    /// tab exactly as for a direct one. Stays `None` on an agent that never
    /// reports it (older than protocol 0.64.0) and for every other backend.
    fn auto_login_watch(&self) -> Option<tokio::sync::watch::Receiver<Option<AutoLoginFailure>>> {
        Some(self.auto_login.subscribe())
    }

    /// Why the remote session ended on its own (#5732), as the agent reported
    /// it on `connection.exit`. `None` while it runs, for an agent older than
    /// protocol 0.38.0, and when the agent's backend could not tell — the tab
    /// then reads "connection lost".
    fn end_cause(&self) -> Option<SessionEndCause> {
        self.end_cause.end_cause()
    }

    /// The remote session's real process exit status (#5742): a shell on the
    /// agent the user exited reports its code. `None` while it runs, for an
    /// agent older than protocol 0.39.0, and for a session without a process
    /// of its own.
    fn exit_code(&self) -> Option<i32> {
        self.end_cause.exit_status()
    }

    /// A hosted local shell that started in home because its directory is
    /// missing (#6757), as the agent's `connection.create` reported it.
    fn directory_fallback(&self) -> Option<DirectoryFallback> {
        self.directory_fallback.clone()
    }

    fn serial_advisory(&self) -> Option<SerialPortAdvisory> {
        self.serial_advisory.clone()
    }
}

/// Register `end_cause` as the slot the remote session's end cause is
/// recorded in (#5732). Best-effort: without it the session ends as it did
/// before protocol 0.38.0.
fn register_session_end(
    agent_manager: &dyn AgentRpcClient,
    agent_id: &str,
    remote_session_id: &str,
    end_cause: &SessionEndSlot,
) {
    if let Err(e) =
        agent_manager.register_session_end(agent_id, remote_session_id, end_cause.clone())
    {
        warn!(
            agent_id,
            remote_session_id, "end-cause route not registered: {e}"
        );
    }
}

/// Register `files_only` as the route of the remote session's files-only
/// verdict (#4081). Best-effort: without the route the session simply never
/// shows as files-only, as with an agent that does not report it.
fn register_files_only(
    agent_manager: &dyn AgentRpcClient,
    agent_id: &str,
    remote_session_id: &str,
    files_only: &tokio::sync::watch::Sender<bool>,
) {
    if let Err(e) =
        agent_manager.register_files_only(agent_id, remote_session_id, files_only.clone())
    {
        warn!(
            agent_id,
            remote_session_id, "files-only route not registered: {e}"
        );
    }
}

/// Register `auto_login` as the route of the remote session's auto-login
/// report (#8761). Best-effort: without the route the tab simply shows no
/// strip, as with an agent that does not report it.
fn register_auto_login(
    agent_manager: &dyn AgentRpcClient,
    agent_id: &str,
    remote_session_id: &str,
    auto_login: &AutoLoginSender,
) {
    if let Err(e) =
        agent_manager.register_auto_login(agent_id, remote_session_id, auto_login.clone())
    {
        warn!(
            agent_id,
            remote_session_id, "auto-login route not registered: {e}"
        );
    }
}

/// The agent session a cancellable connect created, shared between the
/// handshake and its cancel branch so exactly one side closes a session the
/// connect no longer wants (#1122, #3437).
#[derive(Debug, Default)]
pub(crate) struct CreateSlot {
    sid: Option<String>,
    abandoned: bool,
}

impl CreateSlot {
    /// Record the created session. Returns `false` when the connect was
    /// already abandoned — the caller must then close the session itself.
    pub(crate) fn publish(&mut self, sid: &str) -> bool {
        if self.abandoned {
            return false;
        }
        self.sid = Some(sid.to_string());
        true
    }

    /// Mark the connect abandoned, returning the session to close (if one was
    /// already created).
    pub(crate) fn abandon(&mut self) -> Option<String> {
        self.abandoned = true;
        self.sid.clone()
    }
}

impl RemoteProxy {
    /// Refuse an unattended connect this proxy's agent cannot honor (#3877):
    /// an agent older than protocol 0.23.0 (no `unattendedConnect`) with the
    /// `agent_outdated` code, and an agent that is not connected (no
    /// capabilities known) plainly — neither is asked anything.
    fn check_unattended_supported(&self) -> Result<(), SessionError> {
        match self.agent_manager.get_capabilities(self.agent_id()) {
            Some(caps) if caps.unattended_connect => Ok(()),
            Some(_) => Err(SessionError::SpawnFailed(crate::utils::errors::with_code(
                crate::utils::errors::codes::AGENT_OUTDATED,
                AGENT_TOO_OLD_FOR_UNATTENDED,
            ))),
            None => Err(SessionError::SpawnFailed(
                "The agent is not connected".to_string(),
            )),
        }
    }

    /// Run the agent connect handshake (create session, register + attach
    /// output, query capabilities) and populate the proxy's state.
    ///
    /// When `created_sid` is `Some`, the created remote session ID is written
    /// into it immediately after `create_session` returns so a concurrent
    /// cancellation (see [`connect_cancellable`](ConnectionType::connect_cancellable))
    /// can tear the session down.
    async fn run_connect_handshake(
        &mut self,
        settings: Value,
        created_sid: Option<Arc<Mutex<CreateSlot>>>,
    ) -> Result<(), SessionError> {
        if self.connected.load(Ordering::SeqCst) {
            return Err(SessionError::AlreadyExists(
                "Already connected to remote session".to_string(),
            ));
        }

        let RemoteSessionTarget {
            session_type,
            config,
            definition_id,
        } = RemoteSessionTarget::from_settings(&settings);

        // The frontend puts the tab's title inside the connection settings,
        // which `SessionManager::create_connection` wraps under `config` (like
        // `definitionId` below), so look there too. Without it the agent named
        // every session "local session" (#5829).
        let title = settings
            .get("title")
            .or_else(|| config.get("title"))
            .and_then(|v| v.as_str())
            .map(String::from);

        // The desktop session id this connect runs for (#3085): sent
        // as `connection.create`'s `correlation_id` so the agent logs the
        // session under the same id as `termihub.log`. Set by
        // `SessionManager::create_connection`; absent for other callers.
        let correlation_id = settings
            .get(CORRELATION_ID_KEY)
            .and_then(|v| v.as_str())
            .map(String::from);

        // An unattended connect (a scheduled run, #3877) runs this handshake
        // inside core's never-prompt scope. The agent honors it only from
        // protocol 0.23.0 (`unattendedConnect`); an older agent would ignore the
        // flag and connect attended, so it is never asked.
        let unattended = termihub_core::backends::ssh::unattended::is_unattended();
        if unattended {
            self.check_unattended_supported()?;
        }

        // Store the remote type for metadata.
        if let Ok(mut t) = self.remote_type_id.lock() {
            *t = session_type.clone();
        }

        // Create the session on the agent.
        //
        // The agent_manager helpers internally call `oneshot::Receiver::blocking_recv`,
        // which parks the calling thread until the io task delivers the response.
        // When called directly from an async task (Tauri's `create_connection` command),
        // the parked tokio worker never wakes from the cross-task `tx.send`, so we run
        // the blocking calls on the dedicated blocking thread pool via `spawn_blocking`.
        let mgr = self.agent_manager.clone();
        let agent_id_owned = self.agent_id.clone();
        let session_type_owned = session_type.clone();
        let title_owned = title.clone();
        let config_owned = config.clone();
        let definition_id_owned = definition_id.clone();
        let correlation_id_owned = correlation_id.clone();
        // The desktop connect this create runs for (#3437): an OTP round the
        // agent relays while it runs belongs to that connect's tab.
        let owner = current_prompt_owner();
        let slot_blocking = created_sid.clone();
        let session_info = tokio::task::spawn_blocking(move || {
            let info = mgr.create_session_owned(
                &agent_id_owned,
                &session_type_owned,
                config_owned,
                title_owned.as_deref(),
                definition_id_owned.as_deref(),
                owner.as_deref(),
                correlation_id_owned.as_deref(),
                unattended,
            )?;
            // Publish the created session ID so a concurrent cancellation can
            // tear it down (no orphan) even though we have not finished
            // attaching yet. Done here, not after the `.await`: a cancel drops
            // the awaiting future, but this blocking create still completes —
            // when the connect was already abandoned, close the session now.
            if let Some(cell) = &slot_blocking {
                let abandoned = cell
                    .lock()
                    .map(|mut slot| !slot.publish(&info.session_id))
                    .unwrap_or(false);
                if abandoned {
                    let _ = mgr.close_session(&agent_id_owned, &info.session_id);
                    return Err(TerminalError::Cancelled);
                }
            }
            Ok(info)
        })
        .await
        .map_err(|e| SessionError::SpawnFailed(format!("spawn_blocking join: {e}")))?
        .map_err(create_error_to_session_error)?;

        let remote_sid = session_info.session_id.clone();
        self.directory_fallback = session_info.directory_fallback.clone();
        self.serial_advisory = session_info.serial_advisory.clone();
        // Trace a serial session's first bytes through the desktop (#7440),
        // from before the output route and the attach. A no-op unless the
        // `serial_trace` target is asked for by name.
        if session_type == "serial" {
            serial_trace::sessions().begin(&remote_sid);
        }

        // Set up output channel: an unbounded std channel the agent I/O task
        // never blocks or drops on (#4416, see `OutputSender`), bridged into the
        // session's bounded tokio channel in subscribe_output().
        let (std_tx, std_rx) = mpsc::channel::<Vec<u8>>();
        self.output_position = OutputPosition::default();

        // Register the output sender with the agent manager.
        // `register_session_output` does not block on a response — just pushes a
        // command into the io task's channel — so it's safe to call directly here.
        self.agent_manager
            .register_session_output(
                self.agent_id(),
                &remote_sid,
                OutputSender::new(std_tx, self.output_position.clone()),
            )
            .map_err(|e| SessionError::SpawnFailed(e.to_string()))?;
        // Route the agent's files-only verdict for this session to us (#4081).
        // The agent may decide before this lands; the route then gets it late.
        self.files_only.send_replace(false);
        register_files_only(
            &*self.agent_manager,
            self.agent_id(),
            &remote_sid,
            &self.files_only,
        );
        // And its auto-login report (#8761), on a fresh watch: the session
        // manager's watcher of a previous connect must not see this one's.
        self.auto_login = tokio::sync::watch::channel(None).0;
        register_auto_login(
            &*self.agent_manager,
            self.agent_id(),
            &remote_sid,
            &self.auto_login,
        );
        // Route why the session ends to us (#5732); a fresh slot per session.
        self.end_cause = SessionEndSlot::new();
        register_session_end(
            &*self.agent_manager,
            self.agent_id(),
            &remote_sid,
            &self.end_cause,
        );

        // Attach to the session to start receiving output. Same reasoning as
        // `create_session` above: must run on the blocking thread pool.
        let mgr = self.agent_manager.clone();
        let agent_id_owned = self.agent_id.clone();
        let remote_sid_owned = remote_sid.clone();
        tokio::task::spawn_blocking(move || mgr.attach_session(&agent_id_owned, &remote_sid_owned))
            .await
            .map_err(|e| SessionError::SpawnFailed(format!("spawn_blocking join: {e}")))?
            .map_err(|e| SessionError::SpawnFailed(e.to_string()))?;

        // Store state.
        if let Ok(mut sid) = self.remote_session_id.lock() {
            *sid = Some(remote_sid.clone());
        }
        if let Ok(mut rx) = self.std_output_rx.lock() {
            *rx = Some(std_rx);
        }

        // Query capabilities from the agent for this session type.
        self.adopt_session_capabilities(&session_type, &config, definition_id.clone(), &remote_sid)
            .await?;

        self.connected.store(true, Ordering::SeqCst);
        debug!(
            agent_id = self.agent_id(),
            remote_session_id = %remote_sid,
            "Remote proxy connected"
        );

        Ok(())
    }
}

/// File browser proxy that forwards operations to a remote agent.
///
/// Returned by `ConnectionType::file_browser()` on `RemoteProxy`.
#[derive(Clone)]
pub struct RemoteFileBrowserProxy {
    agent_id: String,
    remote_session_id: String,
    agent_manager: Arc<dyn AgentRpcClient>,
    /// The agent predates agent-hosted session file browsing (#3242): every
    /// operation fails with the `agent_outdated` code — the file browser says
    /// to update the agent — without a request the agent would only reject.
    agent_outdated: bool,
    /// The agent serves offset-addressed slices (`fileRanges`, protocol
    /// 0.26.0, #3587), so the session can run queued transfers (see
    /// [`ranged`]).
    file_ranges: bool,
    /// The agent shortens files (`fileTruncate`, protocol 0.41.0, #5736), so
    /// a crashed queued upload resumes from its checkpoint (see
    /// [`RangedTransferTarget::truncate`]).
    ///
    /// [`RangedTransferTarget::truncate`]: termihub_core::files::transfer::ranged::RangedTransferTarget::truncate
    file_truncate: bool,
    /// The agent renames over a file (`fileReplace`, protocol 0.57.0,
    /// #7361), so a queued upload is staged in a partial and moved into
    /// place when it is done (see [`RangedTransferTarget::plan_replace`]).
    ///
    /// [`RangedTransferTarget::plan_replace`]: termihub_core::files::transfer::ranged::RangedTransferTarget::plan_replace
    file_replace: bool,
    /// The agent-side saved connection definition the session was opened
    /// from, if any — with `agent_id`, the identity a queued transfer records
    /// so a relaunch after a restart can find the reopened session (#4114).
    definition_id: Option<String>,
    /// The filesystem the hosted session browses, when the desktop can tell
    /// (#5355; [`hosted_filesystem`]): what lets a paste between two
    /// sessions on one agent host run the same-file guard.
    filesystem: Option<FilesystemId>,
    /// A weaker sign of what the hosted session browses (#5430;
    /// [`hosted_filesystem_hint`]), confirmed by the entry itself before a
    /// cross-session paste is refused.
    filesystem_hint: Option<FilesystemHint>,
    /// Which of chmod / chown / symlink the hosted backend performs (#4353),
    /// resolved from the hosted session type and the agent's reported host
    /// support (#4601) by [`hosted_attribute_ops`].
    attribute_ops: FileAttributeOps,
    /// Whether the hosted session takes a raw address for a name that is not
    /// valid UTF-8 (#7946), resolved by [`hosted_keeps_raw_names`].
    raw_names: bool,
}

/// The filesystem an agent-hosted session of `session_type` with `config`
/// browses, when the desktop can tell (#5355): a local session browses the
/// agent host itself; an SSH session the server, user and route its inline
/// config names, as dialled from that agent. Anything else (Docker, FTP,
/// WSL, an SSH session opened from a saved definition without an inline
/// host) has no id, so it is never taken for another session's filesystem.
pub(crate) fn hosted_filesystem(
    agent_id: &str,
    session_type: &str,
    config: &Value,
) -> Option<FilesystemId> {
    let backend = match session_type {
        "local" => FilesystemId::Local,
        "ssh" => {
            let ssh = serde_json::from_value::<termihub_core::config::SshConfig>(config.clone());
            FilesystemId::ssh(&ssh.ok()?)?
        }
        _ => return None,
    };
    Some(FilesystemId::Agent {
        agent_id: agent_id.to_string(),
        backend: Box::new(backend),
    })
}

/// A weaker sign of what an agent-hosted session browses (#5430): an SSH
/// session's server under any login (its inline config), or, opened from a
/// saved definition without an inline host, that definition on this agent.
/// Two sessions with equal hints are refused a paste only when the source
/// shows the same entry through both. Every other session type has none:
/// two Docker sessions of one definition can be two containers.
pub(crate) fn hosted_filesystem_hint(
    agent_id: &str,
    session_type: &str,
    config: &Value,
    definition_id: Option<&str>,
) -> Option<FilesystemHint> {
    if session_type != "ssh" {
        return None;
    }
    let inline = serde_json::from_value::<termihub_core::config::SshConfig>(config.clone())
        .ok()
        .and_then(|ssh| FilesystemHint::ssh(&ssh));
    let backend = match (inline, definition_id) {
        (Some(server), _) => server,
        (None, Some(definition_id)) if !definition_id.is_empty() => {
            return Some(FilesystemHint::AgentDefinition {
                agent_id: agent_id.to_string(),
                definition_id: definition_id.to_string(),
            })
        }
        _ => return None,
    };
    Some(FilesystemHint::Agent {
        agent_id: agent_id.to_string(),
        backend: Box::new(backend),
    })
}

/// The attribute operations (chmod / chown / symlink) an agent-hosted session
/// of `session_type` supports (#4353).
///
/// The agent forwards `connection.files.set_permissions`, `set_owner` and
/// `create_symlink` to the hosted session's own file browser: an SSH session's
/// SFTP browser implements all three; the Docker, FTP and WSL browsers answer
/// `NotSupported`, so they are not offered. A local session's filesystem is the
/// agent host's own: a 0.29.0+ agent reports what it performs as
/// `host_ops` (`capabilities.hostFileAttributeOps`, #4601) — none on a Windows
/// host. For an older agent (`host_ops` is `None`) a local session falls back
/// to all three. Nothing is offered when the agent is too old to browse the
/// session at all.
pub(crate) fn hosted_attribute_ops(
    session_type: &str,
    agent_outdated: bool,
    host_ops: Option<FileAttributeOps>,
) -> FileAttributeOps {
    if agent_outdated {
        return FileAttributeOps::NONE;
    }
    match session_type {
        "ssh" => FileAttributeOps::ALL,
        "local" => host_ops.unwrap_or(FileAttributeOps::ALL),
        _ => FileAttributeOps::NONE,
    }
}

/// Whether an agent-hosted session of `session_type` takes a raw address
/// (a path that is not valid UTF-8, by its bytes) for a name copied onto it
/// from another session (#7853, #7946). A local session is the agent host's
/// own filesystem, which the agent decodes raw addresses for. An SSH session
/// sends them to its SFTP server, which names files by bytes, only on an
/// agent that says so (`sshRawPaths`, protocol 0.63.0): an older one would
/// send the raw address to the server as text. Nothing else holds such a
/// name, and nothing does when the agent is too old to browse the session.
pub(crate) fn hosted_keeps_raw_names(
    session_type: &str,
    agent_outdated: bool,
    ssh_raw_paths: bool,
) -> bool {
    match session_type {
        "local" => true,
        "ssh" => !agent_outdated && ssh_raw_paths,
        _ => false,
    }
}

mod ranged;
mod serial_line;
mod session_caps;
pub(crate) use ranged::{confirm_truncated, replace_plan, truncate_params};
use session_caps::RemoteSessionTarget;

/// Message of the `agent_outdated` file-browser failure (#3242).
const FILES_AGENT_OUTDATED: &str =
    "the remote agent is too old to browse files in this session; update the agent";

impl RemoteFileBrowserProxy {
    /// Run a sync `send_request` on the blocking thread pool so its internal
    /// `oneshot::Receiver::blocking_recv` does not park a tokio worker thread.
    async fn rpc(
        &self,
        method: &'static str,
        params: impl serde::Serialize,
    ) -> Result<Value, FileError> {
        if self.agent_outdated {
            return Err(FileError::OperationFailed(crate::utils::errors::with_code(
                crate::utils::errors::codes::AGENT_OUTDATED,
                FILES_AGENT_OUTDATED,
            )));
        }
        // Serialize the shared param DTO into the RPC `Value` here so every
        // call site stays a one-liner.
        let params =
            serde_json::to_value(&params).map_err(|e| FileError::OperationFailed(e.to_string()))?;
        let mgr = self.agent_manager.clone();
        let agent_id = self.agent_id.clone();
        // The file-request path keeps the agent's typed answer (not found,
        // permission denied, already exists, a dropped link) as the matching
        // `FileError`, so the file browser gets a code per cause (#6592).
        tokio::task::spawn_blocking(move || mgr.send_file_request(&agent_id, method, params))
            .await
            .map_err(|e| FileError::OperationFailed(format!("spawn_blocking join: {e}")))?
    }
}

/// Builders for the `connection.files.*` JSON-RPC request params.
///
/// These are factored out of the [`FileBrowser`] impl below as pure functions
/// that return the shared `core::protocol::methods` param DTOs: the
/// desktop and the agent share one definition of each request wire shape, so the
/// field names can no longer silently drift. Callers serialize the returned DTO
/// (`RemoteFileBrowserProxy::rpc` takes `impl Serialize`). The wire bytes are
/// pinned byte-for-byte against the pre-migration `json!` in the `wire_contract`
/// tests.
///
/// `delete` is the notable asymmetry — `FilesDeleteParams` is the only files DTO
/// with `#[serde(rename_all = "camelCase")]`, so it serializes to
/// `connectionId`/`isDirectory` while its siblings use snake_case.
mod files_params {
    use termihub_core::protocol::methods::{
        FilesCopyParams, FilesCreateSymlinkParams, FilesDeleteParams, FilesListParams,
        FilesMkdirParams, FilesReadParams, FilesRealpathParams, FilesRenameParams,
        FilesSetOwnerParams, FilesSetPermissionsParams, FilesStatParams, FilesWriteParams,
    };

    pub(super) fn list(connection_id: &str, path: &str) -> FilesListParams {
        FilesListParams {
            connection_id: Some(connection_id.to_string()),
            path: path.to_string(),
            cursor: None,
            limit: None,
        }
    }

    /// One page of a folder listing (#7736).
    pub(super) fn list_page(
        connection_id: &str,
        path: &str,
        page: termihub_core::files::PageRequest,
    ) -> FilesListParams {
        let (cursor, limit) = page.to_wire();
        FilesListParams {
            cursor,
            limit: Some(limit),
            ..list(connection_id, path)
        }
    }

    pub(super) fn read(connection_id: &str, path: &str) -> FilesReadParams {
        FilesReadParams {
            connection_id: Some(connection_id.to_string()),
            path: path.to_string(),
        }
    }

    pub(super) fn write(connection_id: &str, path: &str, data_b64: &str) -> FilesWriteParams {
        FilesWriteParams {
            connection_id: Some(connection_id.to_string()),
            path: path.to_string(),
            data: data_b64.to_string(),
        }
    }

    /// `FilesDeleteParams` serializes to `connectionId`/`isDirectory` (camelCase).
    /// `isDirectory` is advisory: the agent self-detects the entry kind via
    /// `stat` and discards this hint (`crates/agent/src/handler/dispatch.rs`), but the
    /// field must be present for the agent's `params.parse()` to succeed. The
    /// [`FileBrowser::delete`] trait carries no directory flag to forward here,
    /// so a benign `false` is sent purely to satisfy the required field.
    pub(super) fn delete(connection_id: &str, path: &str) -> FilesDeleteParams {
        FilesDeleteParams {
            connection_id: Some(connection_id.to_string()),
            path: path.to_string(),
            is_directory: false,
        }
    }

    /// The trait's `from`/`to` map onto the agent's `old_path`/`new_path`.
    pub(super) fn rename(connection_id: &str, from: &str, to: &str) -> FilesRenameParams {
        FilesRenameParams {
            connection_id: Some(connection_id.to_string()),
            old_path: from.to_string(),
            new_path: to.to_string(),
            ..FilesRenameParams::default()
        }
    }

    pub(super) fn stat(connection_id: &str, path: &str) -> FilesStatParams {
        FilesStatParams {
            connection_id: Some(connection_id.to_string()),
            path: path.to_string(),
        }
    }

    pub(super) fn mkdir(connection_id: &str, path: &str) -> FilesMkdirParams {
        FilesMkdirParams {
            connection_id: Some(connection_id.to_string()),
            path: path.to_string(),
        }
    }

    /// `mode` carries the low 12 mode bits.
    pub(super) fn set_permissions(
        connection_id: &str,
        path: &str,
        mode: u32,
    ) -> FilesSetPermissionsParams {
        FilesSetPermissionsParams {
            connection_id: Some(connection_id.to_string()),
            path: path.to_string(),
            mode,
        }
    }

    /// A `None` `uid`/`gid` side serializes as JSON `null` and leaves that owner
    /// component unchanged on the agent.
    pub(super) fn set_owner(
        connection_id: &str,
        path: &str,
        uid: Option<u32>,
        gid: Option<u32>,
    ) -> FilesSetOwnerParams {
        FilesSetOwnerParams {
            connection_id: Some(connection_id.to_string()),
            path: path.to_string(),
            uid,
            gid,
        }
    }

    pub(super) fn create_symlink(
        connection_id: &str,
        target: &str,
        link_path: &str,
    ) -> FilesCreateSymlinkParams {
        FilesCreateSymlinkParams {
            connection_id: Some(connection_id.to_string()),
            target: target.to_string(),
            link_path: link_path.to_string(),
        }
    }

    pub(super) fn copy(connection_id: &str, src: &str, dest: &str) -> FilesCopyParams {
        FilesCopyParams {
            connection_id: Some(connection_id.to_string()),
            src: src.to_string(),
            dest: dest.to_string(),
        }
    }

    pub(super) fn realpath(connection_id: &str, path: &str) -> FilesRealpathParams {
        FilesRealpathParams {
            connection_id: Some(connection_id.to_string()),
            path: path.to_string(),
        }
    }
}

/// Parse an agent's `connection.files.list` reply into the shared
/// `FilesListResult` DTO, dropping the rows whose name is not one path
/// component: the agent host is remote, so its names are as untrusted as an SFTP
/// server's (#7293).
fn parse_files_list_reply(result: serde_json::Value) -> Result<Vec<FileEntry>, FileError> {
    parse_files_list_page(result).map(|page| page.entries)
}

/// [`parse_files_list_reply`] keeping the cursor of the next page (#7736).
fn parse_files_list_page(
    result: serde_json::Value,
) -> Result<termihub_core::files::ListPage, FileError> {
    serde_json::from_value::<FilesListResult>(result)
        .map(|r| termihub_core::files::ListPage {
            entries: termihub_core::files::entry_name::retain_listable(r.entries, "agent"),
            next_cursor: r.next_cursor,
        })
        .map_err(|e| FileError::OperationFailed(e.to_string()))
}

/// One page per `connection.files.list` request (#7736). An agent from
/// before paging ignores the cursor and limit and answers the whole folder
/// without a cursor, which ends the walk after its first page.
#[async_trait::async_trait]
impl termihub_core::files::PagedListing for RemoteFileBrowserProxy {
    async fn list_dir_page(
        &self,
        path: &str,
        page: termihub_core::files::PageRequest,
    ) -> Result<termihub_core::files::ListPage, FileError> {
        let result = self
            .rpc(
                termihub_core::protocol::methods::CONNECTION_FILES_LIST,
                files_params::list_page(&self.remote_session_id, path, page),
            )
            .await?;
        parse_files_list_page(result)
    }
}

#[async_trait::async_trait]
impl FileBrowser for RemoteFileBrowserProxy {
    async fn list_dir(&self, path: &str) -> Result<Vec<FileEntry>, FileError> {
        let result = self
            .rpc(
                termihub_core::protocol::methods::CONNECTION_FILES_LIST,
                files_params::list(&self.remote_session_id, path),
            )
            .await?;

        parse_files_list_reply(result)
    }

    /// One whole-file read, or ranged slices for a file over the whole-file
    /// limit (#7663): an agent refuses a whole-file read over 8 MiB, since
    /// its reply line would pass the desktop's line cap.
    async fn read_file(&self, path: &str) -> Result<Vec<u8>, FileError> {
        if let Some(ranged) = self.ranged() {
            // A failed stat leaves the whole-file read to answer.
            if let Ok(entry) = FileBrowser::stat(self, path).await {
                if !entry.is_directory
                    && termihub_core::files::check_whole_file_read(entry.size).is_err()
                {
                    termihub_core::files::check_read_size(entry.size)?;
                    return termihub_core::files::whole_file::read_in_ranges(ranged, path).await;
                }
            }
        }
        let result = self
            .rpc(
                termihub_core::protocol::methods::CONNECTION_FILES_READ,
                files_params::read(&self.remote_session_id, path),
            )
            .await?;

        // Parse the reply into the shared `FilesReadResult` DTO.
        let parsed = serde_json::from_value::<FilesReadResult>(result)
            .map_err(|e| FileError::OperationFailed(e.to_string()))?;
        base64_decode(&parsed.data)
    }

    /// One whole-file write, or ranged slices for content over the
    /// whole-file limit (#7663): one request line cannot carry it. Without
    /// ranged access that is too large, refused before anything is sent.
    async fn write_file(&self, path: &str, data: &[u8]) -> Result<(), FileError> {
        use base64::Engine;
        if let Err(too_large) = termihub_core::files::check_whole_file_write(data.len() as u64) {
            if self.ranged().is_none() {
                return Err(too_large);
            }
            return termihub_core::files::whole_file::write_in_ranges(self, path, data).await;
        }
        let encoded = base64::engine::general_purpose::STANDARD.encode(data);
        self.rpc(
            termihub_core::protocol::methods::CONNECTION_FILES_WRITE,
            files_params::write(&self.remote_session_id, path, &encoded),
        )
        .await?;
        Ok(())
    }

    async fn delete(&self, path: &str) -> Result<(), FileError> {
        self.rpc(
            termihub_core::protocol::methods::CONNECTION_FILES_DELETE,
            files_params::delete(&self.remote_session_id, path),
        )
        .await?;
        Ok(())
    }

    async fn rename(&self, from: &str, to: &str) -> Result<(), FileError> {
        self.rpc(
            termihub_core::protocol::methods::CONNECTION_FILES_RENAME,
            files_params::rename(&self.remote_session_id, from, to),
        )
        .await?;
        Ok(())
    }

    async fn stat(&self, path: &str) -> Result<FileEntry, FileError> {
        let result = self
            .rpc(
                termihub_core::protocol::methods::CONNECTION_FILES_STAT,
                files_params::stat(&self.remote_session_id, path),
            )
            .await?;

        serde_json::from_value(result).map_err(|e| FileError::OperationFailed(e.to_string()))
    }

    async fn mkdir(&self, path: &str) -> Result<(), FileError> {
        self.rpc(
            termihub_core::protocol::methods::CONNECTION_FILES_MKDIR,
            files_params::mkdir(&self.remote_session_id, path),
        )
        .await?;
        Ok(())
    }

    async fn set_permissions(&self, path: &str, mode: u32) -> Result<(), FileError> {
        self.rpc(
            termihub_core::protocol::methods::CONNECTION_FILES_SET_PERMISSIONS,
            files_params::set_permissions(&self.remote_session_id, path, mode),
        )
        .await?;
        Ok(())
    }

    async fn set_owner(
        &self,
        path: &str,
        uid: Option<u32>,
        gid: Option<u32>,
    ) -> Result<(), FileError> {
        self.rpc(
            termihub_core::protocol::methods::CONNECTION_FILES_SET_OWNER,
            files_params::set_owner(&self.remote_session_id, path, uid, gid),
        )
        .await?;
        Ok(())
    }

    async fn create_symlink(&self, target: &str, link_path: &str) -> Result<(), FileError> {
        self.rpc(
            termihub_core::protocol::methods::CONNECTION_FILES_CREATE_SYMLINK,
            files_params::create_symlink(&self.remote_session_id, target, link_path),
        )
        .await?;
        Ok(())
    }

    fn attribute_ops(&self) -> FileAttributeOps {
        self.attribute_ops
    }

    async fn copy(&self, src: &str, dest: &str) -> Result<(), FileError> {
        self.rpc(
            termihub_core::protocol::methods::CONNECTION_FILES_COPY,
            files_params::copy(&self.remote_session_id, src, dest),
        )
        .await?;
        Ok(())
    }

    /// Lets a session-scoped caller recover the proxy itself — how a queued
    /// transfer gets an owned handle to it (#3587).
    fn as_any(&self) -> Option<&dyn std::any::Any> {
        Some(self)
    }

    fn ranged(&self) -> Option<&dyn termihub_core::files::RangedFileAccess> {
        self.file_ranges
            .then_some(self as &dyn termihub_core::files::RangedFileAccess)
    }

    fn paged_listing(&self) -> Option<&dyn termihub_core::files::PagedListing> {
        Some(self)
    }

    /// The agent resolves real paths (`connection.files.realpath`, #5333), so
    /// a same-session paste through a symlink alias is refused. An agent
    /// too old to browse the session is not asked at all.
    fn path_canonicalizer(&self) -> Option<&dyn PathCanonicalizer> {
        (!self.agent_outdated).then_some(self as &dyn PathCanonicalizer)
    }

    /// The agent host, or the server an SSH session reaches (#5355).
    fn filesystem_id(&self) -> Option<FilesystemId> {
        self.filesystem.clone()
    }

    /// The server under any login, or the saved definition (#5430).
    fn filesystem_hint(&self) -> Option<FilesystemHint> {
        self.filesystem_hint.clone()
    }

    /// The agent host, or an SSH session on an agent that decodes raw
    /// addresses for it (#7946; [`hosted_keeps_raw_names`]).
    fn keeps_raw_names(&self) -> bool {
        self.raw_names
    }
}

/// A path's real spelling, resolved on the agent host or inside the
/// agent-hosted session (protocol 0.36.0, #5333). An older agent answers
/// "method not found", which the paste guard treats like any unresolved
/// path: it falls back to its lexical check.
#[async_trait::async_trait]
impl PathCanonicalizer for RemoteFileBrowserProxy {
    async fn realpath(&self, path: &str) -> Result<String, FileError> {
        let result = self
            .rpc(
                termihub_core::protocol::methods::CONNECTION_FILES_REALPATH,
                files_params::realpath(&self.remote_session_id, path),
            )
            .await?;
        serde_json::from_value::<termihub_core::protocol::methods::FilesRealpathResult>(result)
            .map(|r| r.path)
            .map_err(|e| FileError::OperationFailed(e.to_string()))
    }
}

/// Process manager proxy that forwards list/kill to a remote agent.
///
/// Returned by `ConnectionType::process_manager()` on `RemoteProxy`. Holds the
/// scope `connection_id` the agent expects (`None` for a local agent session,
/// the remote session id otherwise) so the agent resolves the same host the
/// session runs on.
pub struct RemoteProcessProxy {
    agent_id: String,
    connection_id: Option<String>,
    agent_manager: Arc<dyn AgentRpcClient>,
    /// The agent predates agent-hosted session processes (#3210): every
    /// operation answers [`ProcessError::AgentOutdated`] without a request the
    /// agent would only reject.
    agent_outdated: bool,
}

/// Builders for the `connection.processes.*` JSON-RPC request params.
///
/// Return the shared `core::protocol::methods` param DTOs, so the
/// desktop and agent share one definition of each `connection.processes.*`
/// request shape; the `wire_contract` tests pin the bytes. Both use snake_case
/// defaults; `signal` serializes as the camelCase `KillSignal` (`"term"`,
/// `"kill"`, `"usr1"`, …).
mod processes_params {
    use termihub_core::monitoring::{KillSignal, ProcessListQuery, ProcessSortKey};
    use termihub_core::protocol::methods::{ProcessKillParams, ProcessesListParams};

    /// The default query (CPU, no filter) sends the pre-0.66.0 request
    /// unchanged; anything else adds `sort_by` / `filter`, which an older
    /// agent ignores (#9208).
    pub(super) fn list(
        connection_id: Option<&str>,
        query: &ProcessListQuery,
    ) -> ProcessesListParams {
        ProcessesListParams {
            connection_id: connection_id.map(str::to_string),
            sort_by: (query.sort_by != ProcessSortKey::Cpu).then_some(query.sort_by),
            filter: query.filter_text().map(str::to_string),
        }
    }

    pub(super) fn kill(
        connection_id: Option<&str>,
        pid: u32,
        signal: KillSignal,
    ) -> ProcessKillParams {
        ProcessKillParams {
            connection_id: connection_id.map(str::to_string),
            pid,
            signal,
        }
    }
}

/// Map a failed process-management `send_request` to a [`ProcessError`].
///
/// An agent that lacks the capability — it answered `PROCESS_NOT_SUPPORTED`, or
/// it predates the method and answered `METHOD_NOT_FOUND` — is surfaced by
/// `send_request` as [`TerminalError::AgentUnsupported`] and becomes
/// [`ProcessError::NotSupported`]. The classification uses the agent's JSON-RPC
/// code, never the message text (#3408). Every other failure is a kill failure
/// (when `pid` is set) or a list failure.
fn map_process_rpc_error(e: TerminalError, pid: Option<u32>) -> ProcessError {
    if matches!(e, TerminalError::AgentUnsupported(_)) {
        return ProcessError::NotSupported;
    }
    let msg = e.to_string();
    match pid {
        Some(pid) => ProcessError::KillFailed { pid, message: msg },
        None => ProcessError::ListFailed(msg),
    }
}

impl RemoteProcessProxy {
    /// Run a sync `send_request` on the blocking pool (mirrors
    /// [`RemoteFileBrowserProxy::rpc`]) and map the outcome to [`ProcessError`].
    ///
    /// `is_kill` selects the fallback error variant so a transport/agent failure
    /// is reported as a kill or a list failure appropriately; the agent's
    /// `PROCESS_NOT_SUPPORTED` / `METHOD_NOT_FOUND` code (surfaced by
    /// `send_request` as [`TerminalError::AgentUnsupported`]) is mapped to
    /// [`ProcessError::NotSupported`] by code, never by message text (#3408).
    async fn rpc(
        &self,
        method: &'static str,
        params: impl serde::Serialize,
        pid: Option<u32>,
    ) -> Result<Value, ProcessError> {
        let params =
            serde_json::to_value(&params).map_err(|e| ProcessError::ListFailed(e.to_string()))?;
        let mgr = self.agent_manager.clone();
        let agent_id = self.agent_id.clone();
        let result =
            tokio::task::spawn_blocking(move || mgr.send_request(&agent_id, method, params))
                .await
                .map_err(|e| ProcessError::ListFailed(format!("spawn_blocking join: {e}")))?;
        result.map_err(|e| map_process_rpc_error(e, pid))
    }
}

#[async_trait::async_trait]
impl ProcessManager for RemoteProcessProxy {
    async fn list_processes(
        &self,
        query: &ProcessListQuery,
    ) -> Result<ProcessListing, ProcessError> {
        if self.agent_outdated {
            return Err(ProcessError::AgentOutdated);
        }
        let result = self
            .rpc(
                termihub_core::protocol::methods::CONNECTION_PROCESSES_LIST,
                processes_params::list(self.connection_id.as_deref(), query),
                None,
            )
            .await?;
        // Parse the reply into the shared `ProcessesListResult` DTO. An agent
        // older than 0.66.0 sends no `ranked_by`: it ranked by CPU and did not
        // filter, so the filter is applied here to its CPU top-N (#9208).
        serde_json::from_value::<ProcessesListResult>(result)
            .map(|r| {
                ProcessListing::from_reply(r.processes, r.ranked_by, query)
                    .with_cpu_is_average(r.cpu_is_average)
            })
            .map_err(|e| ProcessError::ListFailed(e.to_string()))
    }

    async fn kill_process(&self, pid: u32, signal: KillSignal) -> Result<(), ProcessError> {
        if self.agent_outdated {
            return Err(ProcessError::AgentOutdated);
        }
        self.rpc(
            termihub_core::protocol::methods::CONNECTION_PROCESSES_KILL,
            processes_params::kill(self.connection_id.as_deref(), pid, signal),
            Some(pid),
        )
        .await
        .map(|_| ())
    }
}

/// Monitoring proxy that forwards operations to a remote agent.
pub struct RemoteMonitoringProxy {
    agent_id: String,
    /// The host key used for subscribe/unsubscribe requests and output routing.
    /// "self" for local sessions; the remote session ID for SSH sessions.
    monitoring_host: String,
    agent_manager: Arc<dyn AgentRpcClient>,
    /// Current collection interval in ms (#1233). `set_interval` re-subscribes
    /// the agent with the new cadence; `subscribe` reads it for the initial ask.
    ///
    /// Shared (`Arc`) so the spawned status-derivation driver can read the live
    /// cadence when computing its sample-freshness window.
    interval_ms: Arc<AtomicU64>,
    /// Desktop-side pause state for an agent-mediated monitor.
    ///
    /// Pause now propagates to the agent's poller too (#3001): `set_paused`
    /// unsubscribes the agent on pause and re-subscribes on resume (reusing the
    /// existing verbs), so the remote host stops sampling/streaming while
    /// paused. This channel keeps the desktop in sync in the meantime: the
    /// status-derivation driver watches it and, while paused, holds the badge at
    /// `Paused` and drops any sample still in flight — so the UI never desyncs
    /// from the "paused" label even before the agent acts on the RPC. A `watch`
    /// channel so a `set_paused` on the provider steers the running driver
    /// immediately (each `subscribe` takes a fresh receiver).
    paused_tx: tokio::sync::watch::Sender<bool>,
    /// Whether the monitor is open — set by `subscribe`, cleared by
    /// `unsubscribe` (#5318). Read under the agent host gate by pause, resume
    /// and interval changes, so none of them re-subscribes (resurrects) a
    /// monitor a stop already took down, nor stops one that was never opened.
    subscribed: AtomicBool,
    /// The agent predates agent-hosted session monitoring (#3871): `subscribe`
    /// fails with the `agent_outdated` code — the status bar says to update the
    /// agent — without a request the agent would only reject.
    agent_outdated: bool,
}

/// Message of the `agent_outdated` subscribe failure (#3871).
const MONITORING_AGENT_OUTDATED: &str =
    "the remote agent is too old to monitor this session; update the agent";

impl RemoteMonitoringProxy {
    /// Build a proxy that monitors a chosen agent's **own** host — the "self"
    /// sentinel — independent of any session's transport (#2593).
    ///
    /// Used when a system monitor's run-location resolves to an agent: the
    /// desktop routes `connection.monitoring.subscribe` for host `"self"`
    /// through that agent, so the streamed samples come from the agent host
    /// itself. The interval starts at the shared default and can be re-tuned via
    /// [`MonitoringProvider::set_interval`].
    pub fn for_agent_self(agent_id: String, agent_manager: Arc<dyn AgentRpcClient>) -> Self {
        Self {
            agent_id,
            monitoring_host: "self".to_string(),
            agent_manager,
            interval_ms: Arc::new(AtomicU64::new(DEFAULT_MONITORING_INTERVAL_MS)),
            paused_tx: tokio::sync::watch::channel(false).0,
            subscribed: AtomicBool::new(false),
            agent_outdated: false,
        }
    }

    /// Run a sync `send_request` on the blocking thread pool so its internal
    /// `oneshot::Receiver::blocking_recv` does not park a tokio worker thread.
    async fn rpc(
        &self,
        method: &'static str,
        params: impl serde::Serialize,
    ) -> Result<Value, CoreError> {
        let params = serde_json::to_value(&params).map_err(|e| CoreError::Other(e.to_string()))?;
        let mgr = self.agent_manager.clone();
        let agent_id = self.agent_id.clone();
        tokio::task::spawn_blocking(move || mgr.send_request(&agent_id, method, params))
            .await
            .map_err(|e| CoreError::Other(format!("spawn_blocking join: {e}")))?
            .map_err(|e| CoreError::Other(e.to_string()))
    }

    /// Send `connection.monitoring.subscribe` for this host at `interval_ms`.
    async fn send_subscribe(&self, interval_ms: u64) -> Result<Value, CoreError> {
        self.rpc(
            termihub_core::protocol::methods::CONNECTION_MONITORING_SUBSCRIBE,
            MonitoringSubscribeParams {
                host: self.monitoring_host.clone(),
                interval_ms: Some(interval_ms),
            },
        )
        .await
    }

    /// Stop the agent's poller for a pause (#3001), under the host gate (#5318).
    ///
    /// A pause the agent does not confirm is handled like a failed stop: the
    /// desktop stays `Paused` (the user asked for it, and the driver already
    /// drops samples), and the unsubscribe is retried in the background until
    /// the agent confirms it or a resume supersedes it — so the remote host is
    /// never left sampling behind a Paused badge.
    async fn pause_agent_poller(&self) {
        let _gate =
            super::agent_monitor_stops::hold_host(&self.agent_id, &self.monitoring_host).await;
        // Not open (never subscribed, or stopped): there is no agent loop to
        // pause. Resumed meanwhile: the resume re-subscribed it, so stopping it
        // now would undo the user's later choice.
        if !self.subscribed.load(Ordering::SeqCst) || !*self.paused_tx.borrow() {
            return;
        }
        let result = self
            .rpc(
                termihub_core::protocol::methods::CONNECTION_MONITORING_UNSUBSCRIBE,
                MonitoringUnsubscribeParams {
                    host: self.monitoring_host.clone(),
                },
            )
            .await;
        if let Err(e) = result {
            warn!(
                host = %self.monitoring_host,
                error = %e,
                "Agent did not confirm the monitoring pause; stopping its poller in the background"
            );
            super::agent_monitor_stops::defer_stop(
                &self.agent_id,
                &self.monitoring_host,
                self.agent_manager.clone(),
            );
        }
    }

    /// Restart the agent's poller for a resume (#3001), under the host gate
    /// (#5318).
    ///
    /// The re-subscribe supersedes any stop still owed for the host (a pause
    /// the agent did not confirm), so a late retry cannot stop the resumed
    /// monitor. The poller restarts at the current cadence *before* the
    /// desktop driver un-holds, so fresh samples are already flowing; the
    /// agent's `subscribe` replaces any existing subscription in place.
    async fn resume_agent_poller(&self) {
        let _gate =
            super::agent_monitor_stops::hold_host(&self.agent_id, &self.monitoring_host).await;
        if self.subscribed.load(Ordering::SeqCst) {
            super::agent_monitor_stops::supersede(&self.agent_id, &self.monitoring_host);
            let interval_ms = self.interval_ms.load(Ordering::SeqCst);
            if let Err(e) = self.send_subscribe(interval_ms).await {
                // The monitor shows running again and keeps its route, so a
                // later sample still recovers it and its close stops the
                // agent; the status driver reports the gap meanwhile.
                warn!(
                    host = %self.monitoring_host,
                    error = %e,
                    "Failed to resume agent monitoring poller"
                );
            }
        }
        self.paused_tx.send_replace(false);
    }
}

/// Derive the observable [`MonitorStatus`] for an agent-mediated monitor from
/// the *actual* sample flow, and forward samples to the consumer.
///
/// The agent runs the real collect loop and streams samples over JSON-RPC; the
/// desktop only receives them. Unlike the direct-SSH provider, this side cannot
/// observe a collect success/failure directly, so it infers them:
///
/// - a sample arriving within the freshness window is a successful collect
///   (`CollectLoopState::on_success` → `Live`);
/// - no sample within `interval + grace` is a missed collect
///   (`on_failure`); `DEFAULT_STALE_THRESHOLD` consecutive misses → `Stale`;
/// - once `Stale`, if the agent transport is down (`transport_alive` is
///   `false`, i.e. the agent-connection layer is reconnecting) the monitor
///   reports `Reconnecting`. A later sample recovers it to `Live`;
/// - **bounded `Connecting`/`Reconnecting` (#3300).** If no first sample
///   arrives — or none after entering `Reconnecting` — within
///   `CollectLoopState::pre_live_failure_limit` consecutive freshness windows
///   (3 × the stale threshold, 6 windows by default: ≈18 s at the 2 s default
///   interval, comfortably past the agent's 10 s collect timeout so a slow
///   first agent sample still lands), the monitor resolves to `Offline`
///   instead of hanging. Unlike the direct providers the driver does not end
///   on `Offline`: the subscription stays registered, so a sample that does
///   arrive later still recovers to `Live`.
///
/// **Agent-reported status (#3321).** A current agent reports every
/// collect-loop transition as a `connection.monitoring.status` notification,
/// routed here on `reports_rx`. A report is applied as-is
/// ([`CollectLoopState::apply_reported`]) — the agent observes its own collects
/// and re-dials, which the desktop can only guess at. Once an agent has sent a
/// report, a non-`Live` status it reported (or that the desktop inferred) is no
/// longer advanced by missed samples while the agent transport is up: the agent
/// will report `Reconnecting`/`Offline`/`Live` itself, and its reconnect
/// campaign legitimately outlasts the desktop's short pre-`Live` bound. An older
/// agent never reports, so the driver keeps inferring exactly as before.
///
/// **Bounded `Stale` (#3321).** With the agent transport up, a `Stale` monitor
/// never escalates to `Reconnecting` (that needs a dead transport), so an agent
/// whose own loop gave up and stopped streaming would leave the badge `Stale`
/// forever. The driver therefore accrues the silent time while `Stale` (or, for
/// a reporting agent, any non-`Live` status) with the transport up, and resolves
/// `Offline` once it reaches [`agent_recovery_budget`] for the current interval
/// — the worst case in which the agent's loop either recovers or ends itself
/// (217 s at the 2 s default: 2 stale collects + 6 pre-`Live` collects at
/// `interval + 10 s` collect timeout, plus the 121 s reconnect backoff). Any
/// sample or agent report restarts the count, and a late sample still recovers
/// `Offline` to `Live`.
///
/// **Pause (#3001).** Pausing an agent-hosted monitor unsubscribes the
/// agent's poller (`set_paused` → `connection.monitoring.unsubscribe`), so the
/// remote host stops sampling/streaming. This driver also honours pause on the
/// desktop so the UI stays in sync in the gap before the agent acts: while
/// `paused_rx` reads `true` it emits `Paused`, then **discards** any sample
/// still in flight (no forward to `stats_tx`, no freshness/`Stale` accounting),
/// so the numbers freeze at the last reading and the badge stays `Paused`.
/// Resuming re-subscribes the agent and emits `Live`; the next fresh sample
/// flows through again.
///
/// The loop ends when the consumer drops `stats_tx` (tab closed), the agent
/// registration is torn down on `unsubscribe`/`disconnect` (closing `raw_rx`),
/// or the provider is dropped (closing `paused_rx`). A closed `reports_rx`
/// only means no reports will arrive (inference continues).
#[allow(clippy::too_many_arguments)]
async fn drive_monitor_status<F>(
    mut raw_rx: MonitoringReceiver,
    stats_tx: MonitoringSender,
    status_tx: MonitorStatusSender,
    interval_ms: Arc<AtomicU64>,
    grace: Duration,
    transport_alive: F,
    mut paused_rx: tokio::sync::watch::Receiver<bool>,
    reports_rx: tokio::sync::mpsc::Receiver<MonitoringStatusNotification>,
) where
    F: Fn() -> bool + Send,
{
    let mut loop_state = CollectLoopState::with_threshold(DEFAULT_STALE_THRESHOLD);
    let mut reports_rx = Some(reports_rx);
    // Whether this agent has ever reported its own status (#3321).
    let mut agent_reports = false;
    // Silent time accrued toward the `Stale` bound (#3321).
    let mut silent = Duration::ZERO;

    // Honour a monitor that starts paused (the pause state survives a
    // re-subscribe on the provider).
    if *paused_rx.borrow_and_update() && loop_state.pause().is_some() {
        let _ = status_tx.send(loop_state.update()).await;
    }

    loop {
        // Paused: keep the agent subscription open but discard whatever it keeps
        // streaming, and never count it for freshness — the badge holds `Paused`
        // and the numbers stay frozen at the last reading.
        if loop_state.is_paused() {
            tokio::select! {
                changed = paused_rx.changed() => {
                    if changed.is_err() {
                        break; // provider dropped: subscription is going away
                    }
                    if !*paused_rx.borrow_and_update() {
                        // Resumed: announce Live; the next fresh sample keeps it Live.
                        if loop_state.resume().is_some() {
                            let _ = status_tx.send(loop_state.update()).await;
                        }
                    }
                }
                raw = raw_rx.recv() => match raw {
                    // Drop samples that arrive while paused.
                    Some(_) => {}
                    // Raw channel closed: the subscription was torn down.
                    None => break,
                },
                // Pause is owned by the desktop: note that the agent reports,
                // but do not apply a report while paused.
                report = next_report(&mut reports_rx) => match report {
                    Some(_) => agent_reports = true,
                    None => reports_rx = None,
                },
            }
            continue;
        }

        let interval = Duration::from_millis(interval_ms.load(Ordering::SeqCst).max(1));
        let freshness = interval.saturating_add(grace);

        // `biased`: pause first, then agent reports, then samples. The agent
        // sends a status report before the sample it concerns and the I/O task
        // routes both in wire order, so draining reports first never applies a
        // report older than a sample already seen.
        tokio::select! {
            biased;
            changed = paused_rx.changed() => {
                if changed.is_err() {
                    break; // provider dropped
                }
                if *paused_rx.borrow_and_update() && loop_state.pause().is_some() {
                    let _ = status_tx.send(loop_state.update()).await;
                }
            }
            report = next_report(&mut reports_rx) => match report {
                Some(report) => {
                    // The agent's own view of its loop wins over inference.
                    agent_reports = true;
                    silent = Duration::ZERO;
                    // Emit on a status *or* reason change: an agent that
                    // re-reports `Offline` with a different cause must still
                    // update the badge text (#3301).
                    let before = loop_state.update();
                    loop_state.apply_reported(report.status, report.reason);
                    let after = loop_state.update();
                    if after != before {
                        debug!(
                            host = %report.host,
                            status = ?after.status,
                            reason = ?after.reason,
                            "Agent reported monitoring status"
                        );
                        let _ = status_tx.send(after).await;
                    }
                }
                // Reports channel closed: this client routes none; keep inferring.
                None => reports_rx = None,
            },
            recv = tokio::time::timeout(freshness, raw_rx.recv()) => match recv {
                Ok(Some(stats)) => {
                    // Fresh sample: forward it, then mark the loop Live.
                    if stats_tx.send(stats).await.is_err() {
                        break; // consumer gone
                    }
                    silent = Duration::ZERO;
                    if loop_state.on_success().is_some() {
                        let _ = status_tx.send(loop_state.update()).await;
                    }
                }
                // Raw channel closed: the subscription was torn down. Stop cleanly
                // (no status emit — the session is going away).
                Ok(None) => break,
                Err(_elapsed) => {
                    let alive = transport_alive();
                    // A reporting agent owns its non-Live transitions while its
                    // transport is up (#3321); otherwise infer as before.
                    let agent_owns_status = agent_reports
                        && alive
                        && matches!(
                            loop_state.status(),
                            MonitorStatus::Connecting
                                | MonitorStatus::Stale
                                | MonitorStatus::Reconnecting
                        );
                    if !agent_owns_status {
                        // No fresh sample within the window: count a missed collect.
                        if loop_state.on_failure().is_some() {
                            // With the agent transport up, a missed sample is the
                            // agent going quiet, not a lost connection (#3301).
                            if alive {
                                loop_state.attribute(MonitorStatusReason::Silent);
                            }
                            let _ = status_tx.send(loop_state.update()).await;
                        }
                        // Sustained drop: if the agent transport itself is down,
                        // the agent-connection layer is re-establishing it, so
                        // surface Reconnecting rather than leaving the numbers
                        // merely dimmed.
                        if loop_state.should_begin_reconnect()
                            && !alive
                            && loop_state.begin_reconnect().is_some()
                        {
                            // The agent transport itself is down (#3301).
                            loop_state.attribute(MonitorStatusReason::Transport);
                            let _ = status_tx.send(loop_state.update()).await;
                        }
                    }
                    // Bounded Stale (#3321): with the transport up, an agent that
                    // stopped streaming has recovered or ended its loop within
                    // its recovery budget — resolve Offline rather than leave the
                    // badge Stale forever.
                    let bounded = alive
                        && (agent_owns_status || loop_state.status() == MonitorStatus::Stale);
                    if bounded {
                        silent = silent.saturating_add(freshness);
                        if silent >= agent_recovery_budget(interval) {
                            silent = Duration::ZERO;
                            if loop_state.exhaust_reconnect().is_some() {
                                // Transport up, yet no sample or report within the
                                // budget: the agent went silent (#3301).
                                loop_state.attribute(MonitorStatusReason::Silent);
                                warn!(
                                    budget_secs = agent_recovery_budget(interval).as_secs(),
                                    "Agent monitor sent no sample or status within its \
                                     recovery budget: Offline"
                                );
                                let _ = status_tx.send(loop_state.update()).await;
                            }
                        }
                    } else {
                        silent = Duration::ZERO;
                    }
                }
            },
        }
    }
}

/// Next agent status report, or pending forever once there is no channel.
async fn next_report(
    reports_rx: &mut Option<tokio::sync::mpsc::Receiver<MonitoringStatusNotification>>,
) -> Option<MonitoringStatusNotification> {
    match reports_rx {
        Some(rx) => rx.recv().await,
        None => std::future::pending().await,
    }
}

#[async_trait::async_trait]
impl MonitoringProvider for RemoteMonitoringProxy {
    async fn subscribe(&self) -> Result<MonitoringSubscription, CoreError> {
        if self.agent_outdated {
            return Err(CoreError::Other(termihub_core::errors::with_code(
                crate::utils::errors::codes::AGENT_OUTDATED,
                MONITORING_AGENT_OUTDATED,
            )));
        }
        // Raw channel fed directly by the agent's monitoring notifications. A
        // status-derivation driver (below) is interposed between this and the
        // consumer so the reported `MonitorStatus` follows the *actual* sample
        // flow instead of a hardcoded `Live`.
        let (raw_tx, raw_rx) = tokio::sync::mpsc::channel(MONITORING_CHANNEL_CAPACITY);

        // Register monitoring channel so agent_manager routes notifications to it.
        self.agent_manager
            .register_monitoring_output(&self.agent_id, &self.monitoring_host, raw_tx)
            .map_err(|e| CoreError::Other(e.to_string()))?;

        // Route the agent's own status reports (#3321). An older agent never
        // sends them; the driver then infers status from the sample flow alone.
        let (reports_tx, reports_rx) =
            tokio::sync::mpsc::channel(MONITORING_STATUS_CHANNEL_CAPACITY);
        if let Err(e) = self.agent_manager.register_monitoring_status_output(
            &self.agent_id,
            &self.monitoring_host,
            reports_tx,
        ) {
            warn!(
                host = %self.monitoring_host,
                error = %e,
                "Failed to route agent monitoring status reports; inferring status"
            );
        }

        // Send subscribe request to agent at the currently-configured cadence
        // (#1233); the frontend may later change it via `set_interval`. The
        // gate supersedes any stop still owed for this agent host and keeps a
        // late retry of it from racing this subscribe (#5301).
        let gate =
            super::agent_monitor_stops::begin_subscribe(&self.agent_id, &self.monitoring_host)
                .await;
        self.subscribed.store(true, Ordering::SeqCst);
        if let Err(e) = self
            .send_subscribe(self.interval_ms.load(Ordering::SeqCst))
            .await
        {
            // The open failed, but the agent may have acted on the request —
            // a timed-out subscribe can still have started its collect loop.
            // Drop the output route (nothing will consume it) and stop the
            // agent half in the background until the agent confirms (#5305).
            // Deferred while still holding the gate, so the stop targets this
            // failed generation: a reopen waiting on the gate supersedes it.
            self.subscribed.store(false, Ordering::SeqCst);
            let _ = self
                .agent_manager
                .unregister_monitoring_output(&self.agent_id, &self.monitoring_host);
            super::agent_monitor_stops::defer_stop(
                &self.agent_id,
                &self.monitoring_host,
                self.agent_manager.clone(),
            );
            drop(gate);
            return Err(e);
        }
        drop(gate);

        // Consumer-facing channels. The driver forwards each fresh agent sample
        // onto `stats_tx` and drives `status_tx` from a `CollectLoopState`: a
        // sample arriving marks the loop `Live`; missing samples past the
        // freshness window mark it `Stale`; and once stale with the agent
        // transport down (reconnect underway) it reports `Reconnecting`. This
        // mirrors the direct-SSH provider's status machine (#1229/#1230) so a
        // mid-stream drop dims the numbers instead of freezing them as live.
        let (stats_tx, stats_rx) = tokio::sync::mpsc::channel(MONITORING_CHANNEL_CAPACITY);
        let (status_tx, status_rx) = tokio::sync::mpsc::channel(MONITORING_STATUS_CHANNEL_CAPACITY);

        let agent_manager = self.agent_manager.clone();
        let agent_id = self.agent_id.clone();
        let interval_ms = self.interval_ms.clone();
        let paused_rx = self.paused_tx.subscribe();
        // Not app-owned (#3105): session-scoped; ends when the sample feed or consumer closes.
        tokio::spawn(drive_monitor_status(
            raw_rx,
            stats_tx,
            status_tx,
            interval_ms,
            Duration::from_millis(MONITORING_FRESHNESS_GRACE_MS),
            move || agent_manager.is_connected(&agent_id),
            paused_rx,
            reports_rx,
        ));

        Ok(MonitoringSubscription {
            stats: stats_rx,
            status: status_rx,
        })
    }

    async fn unsubscribe(&self) -> Result<(), CoreError> {
        if self.agent_outdated {
            // Never subscribed (#3871): nothing to stop.
            return Ok(());
        }
        // Closed from here on: a pause, resume or interval change still in
        // flight must not re-subscribe the agent behind this stop (#5318).
        self.subscribed.store(false, Ordering::SeqCst);
        // Unregister monitoring channel before telling the agent to stop. This
        // closes the status-derivation driver's feed, so the desktop half of
        // the monitor is gone whatever the agent answers.
        let _ = self
            .agent_manager
            .unregister_monitoring_output(&self.agent_id, &self.monitoring_host);

        // Hold the host gate across the request and a possible deferred stop,
        // so a reopen racing this close cannot be stopped by it (#5305).
        let _gate =
            super::agent_monitor_stops::hold_host(&self.agent_id, &self.monitoring_host).await;
        let result = self
            .rpc(
                termihub_core::protocol::methods::CONNECTION_MONITORING_UNSUBSCRIBE,
                MonitoringUnsubscribeParams {
                    host: self.monitoring_host.clone(),
                },
            )
            .await;
        if result.is_err() {
            // The agent did not confirm the stop, so its collect loop may still
            // run — a TCP-listen agent keeps it across a client disconnect.
            // Keep retrying in the background until it does (#5301).
            super::agent_monitor_stops::defer_stop(
                &self.agent_id,
                &self.monitoring_host,
                self.agent_manager.clone(),
            );
        }
        result.map(|_| ())
    }

    async fn set_interval(&self, interval: std::time::Duration) {
        // The agent's `connection.monitoring.subscribe` replaces an existing
        // subscription, so re-issuing it with the new cadence changes the
        // interval in place (#1233). The output channel stays registered.
        let ms = (interval.as_millis() as u64).max(1);
        self.interval_ms.store(ms, Ordering::SeqCst);
        if self.agent_outdated {
            return;
        }
        // Under the host gate, so the re-subscribe is ordered against a stop
        // or pause of this host (#5318). A monitor that is not running on the
        // agent — not opened yet, stopped, or paused — only records the
        // cadence: the next subscribe or resume reads it. Re-subscribing it
        // here would resurrect a loop the user stopped.
        let _gate =
            super::agent_monitor_stops::hold_host(&self.agent_id, &self.monitoring_host).await;
        if !self.subscribed.load(Ordering::SeqCst) || *self.paused_tx.borrow() {
            return;
        }
        // A running monitor re-subscribes: supersede any stop still owed for
        // the host, so its retry cannot stop the monitor after this lands.
        super::agent_monitor_stops::supersede(&self.agent_id, &self.monitoring_host);
        if let Err(e) = self.send_subscribe(ms).await {
            warn!(host = %self.monitoring_host, error = %e, "Failed to update agent monitoring interval");
        }
    }

    async fn set_paused(&self, paused: bool) {
        if self.agent_outdated {
            self.paused_tx.send_replace(paused);
            return;
        }
        // Propagate pause/resume to the agent so its remote poller actually
        // stops sampling/streaming while paused, instead of only being honoured
        // on the desktop (#3001). This reuses the existing subscribe/unsubscribe
        // verbs rather than inventing a parallel pause channel, so it is fully
        // back-compat: every agent already implements both.
        //
        // The desktop-side steering stays too: while paused the
        // status-derivation driver holds the badge at `Paused` and drops any
        // sample still in flight, so the UI never desyncs from the "paused"
        // label even in the gap before the agent acts on the RPC. `send_replace`
        // updates the value even with no live subscriber (a later `subscribe`
        // reads it).
        //
        // Both halves run under the agent host gate, like subscribe and
        // unsubscribe (#5318), so a pause, a resume, an interval change and a
        // deferred stop's retry are ordered on the agent.
        if paused {
            // Steer the desktop driver first so no late sample slips through,
            // then stop the remote poller. The output channel stays registered,
            // so a later resume routes fresh samples back to the same driver.
            self.paused_tx.send_replace(true);
            self.pause_agent_poller().await;
        } else {
            self.resume_agent_poller().await;
        }
        debug!(
            host = %self.monitoring_host,
            paused,
            "Agent-mediated monitor pause propagated to the agent poller (#3001)"
        );
    }

    async fn cancel_connect(&self) {
        // Cancelling an agent-mediated connect requires a protocol addition;
        // tracked as a follow-up to #1233. Unsubscribing already stops the loop.
        debug!(
            host = %self.monitoring_host,
            "Cancel not yet supported for agent-mediated monitoring (follow-up to #1233)"
        );
    }
}

/// Decode a base64 string to bytes.
fn base64_decode(input: &str) -> Result<Vec<u8>, FileError> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .decode(input)
        .map_err(|e| FileError::OperationFailed(format!("Base64 decode failed: {e}")))
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use serde_json::json;

    use super::*;
    use crate::test_support::agent_rpc::{Gate, Responder, Step};
    use crate::test_support::FakeAgent;
    use crate::utils::errors::TerminalError;

    // ── The proxy suites' agent: the shared FakeAgent ─────────────────

    /// The agent double for the proxy suites (#5372): the shared [`FakeAgent`]
    /// answering every request with `reply` (e.g. a `connection.types` list;
    /// `Value::Null` for none) unless a test's `responder` handles it, every
    /// create with the session `mock-session-1`, and the rest of the session
    /// plumbing with `Ok`. It reports no capabilities until a test sets some
    /// through [`FakeAgent::capabilities_mut`].
    fn proxy_agent(reply: serde_json::Value) -> FakeAgent {
        FakeAgent {
            disconnected: true,
            ..FakeAgent::default()
        }
        .always("send_request", Step::Reply(reply))
        .always("create_session_owned", Step::NewSession)
        .always(
            "create_session",
            Step::Reply(json!({
                "session_id": "mock-session-1",
                "title": "Mock Session",
                "type": "local",
                "status": "running",
                "attached": false,
            })),
        )
        .always("attach_session", Step::Ok)
        .always("close_session", Step::Ok)
        .always("list_sessions", Step::Reply(json!([])))
        .always("register_session_output", Step::Ok)
        .always("unregister_session_output", Step::Ok)
        .always("send_session_input", Step::Ok)
        .always("resize_session", Step::Ok)
        .always("disconnect_agent", Step::Ok)
    }

    /// `(agent_id, session_type)` of every `create_session`, in order.
    fn created_sessions(mock: &FakeAgent) -> Vec<(String, String)> {
        mock.calls_to("create_session")
            .into_iter()
            .map(|args| (args[0].clone(), args[1].clone()))
            .collect()
    }

    /// The `definition_id` of every `create_session`, in order.
    fn created_definition_ids(mock: &FakeAgent) -> Vec<Option<String>> {
        mock.calls_to("create_session")
            .into_iter()
            .map(|args| Some(args[3].clone()).filter(|id| id != "-"))
            .collect()
    }

    /// The `unattended` flag of every owned create, in order (#3877).
    fn created_unattended(mock: &FakeAgent) -> Vec<bool> {
        mock.calls_to("create_session_owned")
            .into_iter()
            .map(|args| args[4] == "true")
            .collect()
    }

    /// The host of every `register_monitoring_output`, in order.
    fn registered_monitoring_hosts(mock: &FakeAgent) -> Vec<String> {
        mock.calls_to("register_monitoring_output")
            .into_iter()
            .map(|args| args[1].clone())
            .collect()
    }

    fn make_proxy() -> RemoteProxy {
        RemoteProxy::new(
            "agent-1".to_string(),
            Arc::new(proxy_agent(serde_json::Value::Null)),
        )
    }

    // ── Compile-time trait checks ─────────────────────────────────────

    fn _assert_send<T: Send>() {}

    #[test]
    fn remote_proxy_is_send() {
        _assert_send::<RemoteProxy>();
    }

    #[test]
    fn remote_file_browser_proxy_is_send() {
        _assert_send::<RemoteFileBrowserProxy>();
    }

    #[test]
    fn remote_monitoring_proxy_is_send() {
        _assert_send::<RemoteMonitoringProxy>();
    }

    fn _assert_file_browser_compiles(proxy: &RemoteProxy) {
        let _: Option<&dyn FileBrowser> = proxy.file_browser();
        let _: Option<&dyn MonitoringProvider> = proxy.monitoring();
    }

    // ── Behaviour tests using the proxy agent ───────────────────────────

    #[test]
    fn new_proxy_is_not_connected() {
        let proxy = make_proxy();
        assert!(!proxy.is_connected());
    }

    #[tokio::test]
    async fn connect_calls_create_and_attach_session() {
        let mock = Arc::new(proxy_agent(serde_json::Value::Null));
        let mut proxy = RemoteProxy::new("agent-1".to_string(), mock.clone());

        let settings = json!({ "type": "local", "config": {} });
        proxy
            .connect(settings)
            .await
            .expect("connect should succeed");

        let sessions = created_sessions(&mock);
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].0, "agent-1");
        assert_eq!(sessions[0].1, "local");
    }

    /// Deliver a `connection.filesOnly` notification for `remote_sid` through
    /// the mock's real files-only routing (#4081).
    fn notify_files_only(mock: &FakeAgent, remote_sid: &str) {
        use crate::terminal::agent_manager::files_only::route_files_only_notification;
        assert!(route_files_only_notification(
            &mut mock.files_only_routes.lock().unwrap(),
            "agent-1",
            termihub_core::protocol::methods::CONNECTION_FILES_ONLY,
            &json!({ "session_id": remote_sid }),
        ));
    }

    /// #4081: the agent's `connection.filesOnly` for the proxy's remote session
    /// drives `files_only_watch`, so the session manager folds `filesOnly`
    /// onto an agent tab like a direct SSH one.
    #[tokio::test]
    async fn files_only_notification_drives_the_files_only_watch() {
        let mock = Arc::new(proxy_agent(serde_json::Value::Null));
        let mut proxy = RemoteProxy::new("agent-1".to_string(), mock.clone());
        proxy
            .connect(json!({ "type": "ssh", "config": {} }))
            .await
            .expect("connect should succeed");
        let mut watch = proxy
            .files_only_watch()
            .expect("an agent session reports files-only");
        assert!(!*watch.borrow(), "not files-only until the agent says so");

        // A verdict for another session leaves this one alone.
        notify_files_only(&mock, "someone-else");
        assert!(!*watch.borrow());

        notify_files_only(&mock, "mock-session-1");
        tokio::time::timeout(Duration::from_secs(1), watch.wait_for(|f| *f))
            .await
            .expect("the watch flips promptly")
            .expect("the sender is alive");
    }

    /// #4081: the agent decides right after `connection.create` answers, so its
    /// verdict can arrive before the proxy registered its route — it must not
    /// be lost.
    #[tokio::test]
    async fn files_only_verdict_before_the_route_is_not_lost() {
        let mock = Arc::new(proxy_agent(serde_json::Value::Null));
        notify_files_only(&mock, "mock-session-1");
        let mut proxy = RemoteProxy::new("agent-1".to_string(), mock.clone());
        proxy
            .connect(json!({ "type": "ssh", "config": {} }))
            .await
            .expect("connect should succeed");
        assert!(*proxy.files_only_watch().unwrap().borrow());
    }

    /// #4081: a re-attached proxy (after a transport break) hears the verdict
    /// the agent repeats on attach.
    #[test]
    fn reattached_proxy_follows_the_files_only_verdict() {
        let mock = Arc::new(proxy_agent(serde_json::Value::Null));
        let (proxy, _outcome) =
            RemoteProxy::reconnect_existing("agent-1".into(), "remote-7".into(), mock.clone())
                .expect("re-attach succeeds");
        let watch = proxy.files_only_watch().unwrap();
        assert!(!*watch.borrow());
        notify_files_only(&mock, "remote-7");
        assert!(*watch.borrow());
    }

    /// #4081: disconnecting drops the route, so a late verdict for the closed
    /// session is not kept around.
    #[tokio::test]
    async fn disconnect_drops_the_files_only_route() {
        let mock = Arc::new(proxy_agent(serde_json::Value::Null));
        let mut proxy = RemoteProxy::new("agent-1".to_string(), mock.clone());
        proxy
            .connect(json!({ "type": "ssh", "config": {} }))
            .await
            .expect("connect should succeed");
        let watch = proxy.files_only_watch().unwrap();
        proxy.disconnect().await.unwrap();
        notify_files_only(&mock, "mock-session-1");
        assert!(!*watch.borrow(), "a closed session's route is gone");
    }

    /// `SessionManager::create_connection` wraps the frontend's settings under a
    /// `config` key before calling `RemoteProxy::connect`, so `definitionId` (set
    /// by the frontend alongside `title` and the connection's own settings) lives
    /// at `settings.config.definitionId`, not at the top level. This regression
    /// test pins the lookup so the agent reattach path (which depends on the
    /// agent storing definition_id) stays wired up.
    #[tokio::test]
    async fn connect_forwards_definition_id_from_wrapped_settings() {
        let mock = Arc::new(proxy_agent(serde_json::Value::Null));
        let mut proxy = RemoteProxy::new("agent-1".to_string(), mock.clone());

        let settings = json!({
            "type": "local",
            "config": {
                "shell": "/bin/zsh",
                "title": "Build Shell",
                "definitionId": "def-42",
            },
        });
        proxy
            .connect(settings)
            .await
            .expect("connect should succeed");

        let ids = created_definition_ids(&mock);
        assert_eq!(ids.as_slice(), &[Some("def-42".to_string())]);
    }

    /// #5829: the tab's title rides inside the wrapped settings too, and must
    /// reach the agent, or the agent names the session "local session".
    #[tokio::test]
    async fn connect_forwards_title_from_wrapped_settings() {
        let mock = Arc::new(proxy_agent(serde_json::Value::Null));
        let mut proxy = RemoteProxy::new("agent-1".to_string(), mock.clone());

        let settings = json!({
            "type": "local",
            "config": { "shell": "/bin/bash", "title": "pi · bash 2" },
        });
        proxy
            .connect(settings)
            .await
            .expect("connect should succeed");

        let titles: Vec<String> = mock
            .calls_to("create_session")
            .into_iter()
            .map(|args| args[2].clone())
            .collect();
        assert_eq!(titles, ["pi · bash 2"]);
    }

    #[tokio::test]
    async fn connect_forwards_no_definition_id_when_absent() {
        let mock = Arc::new(proxy_agent(serde_json::Value::Null));
        let mut proxy = RemoteProxy::new("agent-1".to_string(), mock.clone());

        let settings = json!({ "type": "local", "config": { "shell": "/bin/zsh" } });
        proxy
            .connect(settings)
            .await
            .expect("connect should succeed");

        let ids = created_definition_ids(&mock);
        assert_eq!(ids.as_slice(), &[None]);
    }

    #[tokio::test]
    async fn connect_twice_returns_error() {
        let mut proxy = make_proxy();
        let settings = json!({ "type": "local", "config": {} });
        proxy
            .connect(settings.clone())
            .await
            .expect("first connect");
        let result = proxy.connect(settings).await;
        assert!(result.is_err(), "second connect should fail");

        proxy.disconnect().await.ok();
    }

    #[tokio::test]
    async fn disconnect_clears_connected_state() {
        let mut proxy = make_proxy();
        let settings = json!({ "type": "local", "config": {} });
        proxy.connect(settings).await.expect("connect");

        proxy.disconnect().await.expect("disconnect");

        // is_connected checks both local flag and mock.is_connected()
        // After disconnect the local flag is false.
        assert!(!proxy.is_connected());
    }

    /// A `connection.close` the agent refuses is reported, not swallowed
    /// (#7410): the session may still run on the host. The proxy still lets go
    /// of it locally.
    #[tokio::test]
    async fn disconnect_reports_a_refused_close() {
        let mut proxy = RemoteProxy::new(
            "agent-1".to_string(),
            Arc::new(
                proxy_agent(serde_json::Value::Null)
                    .on("close_session", Step::fail("close refused")),
            ),
        );
        proxy
            .connect(json!({ "type": "local", "config": {} }))
            .await
            .expect("connect");

        let err = proxy
            .disconnect()
            .await
            .expect_err("a refused close must be reported");

        assert!(err.to_string().contains("close refused"), "{err}");
        assert!(!proxy.is_connected());
        assert_eq!(proxy.remote_session_id(), None);
    }

    #[tokio::test]
    async fn write_after_connect_succeeds() {
        let mut proxy = make_proxy();
        proxy
            .connect(json!({ "type": "local", "config": {} }))
            .await
            .expect("connect");

        let result = proxy.write(b"hello");
        assert!(result.is_ok());

        proxy.disconnect().await.ok();
    }

    #[tokio::test]
    async fn resize_after_connect_succeeds() {
        let mut proxy = make_proxy();
        proxy
            .connect(json!({ "type": "local", "config": {} }))
            .await
            .expect("connect");

        let result = proxy.resize(120, 40);
        assert!(result.is_ok());

        proxy.disconnect().await.ok();
    }

    #[test]
    fn write_before_connect_returns_error() {
        let proxy = make_proxy();
        assert!(proxy.write(b"data").is_err());
    }

    #[test]
    fn resize_before_connect_returns_error() {
        let proxy = make_proxy();
        assert!(proxy.resize(80, 24).is_err());
    }

    /// Build a mock client that responds to `connection.types` with monitoring=true for "local".
    fn make_mock_with_local_monitoring() -> Arc<FakeAgent> {
        Arc::new(proxy_agent(json!({
            "types": [
                {
                    "typeId": "local",
                    "displayName": "Local shell",
                    "icon": "terminal",
                    "schema": {"groups": []},
                    "capabilities": {
                        "monitoring": true,
                        "fileBrowser": false,
                        "resize": true,
                        "persistent": false
                    }
                }
            ]
        })))
    }

    #[tokio::test]
    async fn monitoring_proxy_uses_self_for_local_session() {
        let mock = make_mock_with_local_monitoring();
        let mut proxy = RemoteProxy::new("agent-1".to_string(), mock.clone());

        proxy
            .connect(json!({ "type": "local", "config": {} }))
            .await
            .expect("connect should succeed");

        // Monitoring should be available.
        assert!(
            proxy.monitoring().is_some(),
            "monitoring() should return Some for local session with monitoring capability"
        );

        // Subscribe — this sends monitoring subscribe to agent.
        let _rx = proxy
            .monitoring()
            .unwrap()
            .subscribe()
            .await
            .expect("subscribe should succeed");

        // The host registered and sent to the agent must be "self".
        {
            let registered = registered_monitoring_hosts(&mock);
            assert_eq!(
                registered.as_slice(),
                ["self"],
                "local session monitoring should register under 'self'"
            );
        }

        {
            let sent = mock.requests();
            let subscribe_req = sent
                .iter()
                .find(|(m, _)| m == "connection.monitoring.subscribe")
                .expect("subscribe request should have been sent");
            assert_eq!(
                subscribe_req.1["host"].as_str(),
                Some("self"),
                "subscribe request host must be 'self' for local session"
            );
        }

        proxy.disconnect().await.ok();
    }

    /// #3001: pausing an agent-hosted monitor must propagate to the agent so its
    /// remote poller stops sampling/streaming — not merely be honoured on the
    /// desktop. Resuming must re-subscribe the agent to restart the poller. The
    /// fix reuses the existing subscribe/unsubscribe verbs (every agent already
    /// implements them), so it needs no protocol addition and stays back-compat.
    /// Before the fix `set_paused` sent no RPC at all, so the agent kept polling.
    #[tokio::test]
    async fn pausing_agent_monitor_stops_remote_poller_and_resume_restarts_it() {
        let mock = Arc::new(proxy_agent(serde_json::Value::Null));
        let proxy = RemoteMonitoringProxy::for_agent_self("agent-1".to_string(), mock.clone());
        // Only an open monitor has an agent poller to pause (#5318).
        let _subscription = proxy.subscribe().await.expect("subscribe");
        mock.requests.lock().unwrap().clear();

        // Pause: the agent's poller must be told to stop so it stops wasting
        // remote CPU/bandwidth while paused.
        proxy.set_paused(true).await;
        {
            let sent = mock.requests();
            assert!(
                sent.iter().any(|(m, p)| m == "connection.monitoring.unsubscribe"
                    && p["host"].as_str() == Some("self")),
                "pausing an agent monitor must send unsubscribe to stop the remote poller, got: {sent:?}"
            );
        }

        // Resume: the agent must be re-subscribed so its poller restarts.
        mock.requests.lock().unwrap().clear();
        proxy.set_paused(false).await;
        {
            let sent = mock.requests();
            assert!(
                sent.iter().any(|(m, p)| m == "connection.monitoring.subscribe"
                    && p["host"].as_str() == Some("self")),
                "resuming an agent monitor must re-subscribe to restart the remote poller, got: {sent:?}"
            );
        }
    }

    #[tokio::test]
    async fn monitoring_proxy_uses_session_id_for_ssh_session() {
        let mut mock = proxy_agent(json!({
            "types": [
                {
                    "typeId": "ssh",
                    "displayName": "SSH",
                    "icon": "ssh",
                    "schema": {"groups": []},
                    "capabilities": {
                        "monitoring": true,
                        "fileBrowser": false,
                        "resize": true,
                        "persistent": true
                    }
                }
            ]
        }));
        // A 0.21.0+ agent monitors its sessions (#3871).
        mock.capabilities_mut().session_monitoring = true;
        let mock = Arc::new(mock);
        let mut proxy = RemoteProxy::new("agent-1".to_string(), mock.clone());

        proxy
            .connect(json!({ "type": "ssh", "config": {"host": "server", "port": 22} }))
            .await
            .expect("connect should succeed");

        assert!(proxy.monitoring().is_some());

        let _rx = proxy
            .monitoring()
            .unwrap()
            .subscribe()
            .await
            .expect("subscribe should succeed");

        // For non-local sessions, host should be the remote session ID.
        {
            let registered = registered_monitoring_hosts(&mock);
            assert_eq!(registered.len(), 1);
            assert_ne!(
                registered[0], "self",
                "ssh session monitoring should NOT register under 'self'"
            );
            assert_eq!(
                registered[0], "mock-session-1",
                "ssh session should use the remote session ID"
            );
        }

        proxy.disconnect().await.ok();
    }

    /// The frontend sends `type: "shell"` but the agent normalises it to `"local"`.
    /// The desktop must map "shell" → "local" when looking up capabilities so that
    /// monitoring is enabled and the host is set to "self".
    #[tokio::test]
    async fn monitoring_proxy_uses_self_for_shell_alias() {
        let mock = make_mock_with_local_monitoring();
        let mut proxy = RemoteProxy::new("agent-1".to_string(), mock.clone());

        // Frontend passes "shell" as the type (the common alias).
        proxy
            .connect(json!({ "type": "shell", "config": {} }))
            .await
            .expect("connect should succeed");

        assert!(
            proxy.monitoring().is_some(),
            "monitoring() should return Some when type is 'shell' (alias for 'local')"
        );

        let _rx = proxy
            .monitoring()
            .unwrap()
            .subscribe()
            .await
            .expect("subscribe should succeed");

        let registered = registered_monitoring_hosts(&mock);
        assert_eq!(
            registered.as_slice(),
            ["self"],
            "'shell' session monitoring should register under 'self' (same as 'local')"
        );
    }

    // ── Regression: blocking_recv must not deadlock on a tokio worker ─

    /// The agent for the deadlock regression: it faithfully reproduces the real
    /// `AgentConnectionManager` response delivery. Its request, create, attach
    /// and close calls answer through [`Step::CrossTask`]: they block on a
    /// `oneshot::Receiver` whose value is sent by a separate `tokio::spawn`ed
    /// task, as the real `agent_io_task` delivers responses across tasks.
    ///
    /// If a caller invokes `create_session` directly from an async tokio task
    /// (instead of inside `spawn_blocking`), the `Receiver::blocking_recv()`
    /// parks the current runtime worker; in that scenario the cross-task
    /// `tx.send` wake can fail to re-schedule the parked worker and the await
    /// hangs forever — the exact symptom that prompted this regression test.
    fn blocking_recv_agent() -> FakeAgent {
        let cross = |step| Step::CrossTask(Box::new(step));
        FakeAgent {
            disconnected: true,
            ..FakeAgent::default()
        }
        .always("send_request", cross(Step::Ok))
        .always(
            "create_session",
            cross(Step::Reply(json!({
                "session_id": "mock-session-1",
                "title": "Mock Session",
                "type": "local",
                "status": "running",
                "attached": false,
            }))),
        )
        .always("attach_session", cross(Step::Ok))
        .always("close_session", cross(Step::Ok))
        .always("list_sessions", Step::Reply(json!([])))
        .always("register_session_output", Step::Ok)
        .always("unregister_session_output", Step::Ok)
        .always("send_session_input", Step::Ok)
        .always("resize_session", Step::Ok)
        .always("disconnect_agent", Step::Ok)
    }

    /// Regression for the local-agent shell hang: `RemoteProxy::connect`
    /// invokes sync `agent_manager` helpers that internally call
    /// `oneshot::Receiver::blocking_recv`. When invoked directly from an
    /// async tokio task on a single-worker multi-thread runtime, the call
    /// hangs because the parked worker cannot service the task that
    /// completes the oneshot. The fix wraps each blocking call in
    /// `tokio::task::spawn_blocking`, which runs on the dedicated blocking
    /// thread pool. We exercise the pattern on a `worker_threads = 1`
    /// runtime so that the deadlock is forced if the fix regresses.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn connect_does_not_deadlock_on_blocking_recv() {
        let mock = Arc::new(blocking_recv_agent());
        let mut proxy = RemoteProxy::new("agent-1".to_string(), mock);

        let result = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            proxy.connect(json!({ "type": "local", "config": {} })),
        )
        .await;

        assert!(
            result.is_ok(),
            "RemoteProxy::connect must complete without deadlocking on cross-task oneshot wake-ups"
        );
        result
            .unwrap()
            .expect("connect should succeed against the blocking-recv mock");
    }

    // ── Regression #1122: cancel must abort the remote-proxy handshake ─

    /// An agent whose first `attach_session` blocks until `attach` opens, so a
    /// cancellation can fire *during* the handshake. `create_session` returns
    /// `mock-session-1` immediately, and every call is recorded so the test
    /// can assert the partially established session was torn down (no orphan).
    fn hanging_attach_agent(attach: &Gate) -> FakeAgent {
        proxy_agent(serde_json::Value::Null).on(
            "attach_session",
            Step::Hang(attach.clone(), Box::new(Step::Ok)),
        )
    }

    /// The remote session ids passed to `close_session`, in order.
    fn closed_sessions(mock: &FakeAgent) -> Vec<String> {
        mock.calls_to("close_session")
            .into_iter()
            .map(|args| args[1].clone())
            .collect()
    }

    /// `(owner, correlation_id)` of every `create_session_owned`, in order.
    fn owned_creates(mock: &FakeAgent) -> Vec<(Option<String>, Option<String>)> {
        let given = |arg: &String| Some(arg.clone()).filter(|a| a != "-");
        mock.calls_to("create_session_owned")
            .iter()
            .map(|args| (given(&args[2]), given(&args[3])))
            .collect()
    }

    /// Regression for #1122: cancelling the token mid-handshake aborts the
    /// remote-proxy connect. The proxy must return an error, must NOT report
    /// itself connected, and must tear down the session it created on the agent
    /// so no orphan is left behind.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn connect_cancellable_aborts_handshake_and_cleans_up() {
        use tokio_util::sync::CancellationToken;

        // The gate is never released, so `attach_session` hangs until cancel
        // (the guard opens it when the test ends, freeing the blocked thread).
        let attach = Gate::new();
        let _release = attach.open_on_drop();
        let mock = Arc::new(hanging_attach_agent(&attach));
        let mut proxy = RemoteProxy::new("agent-1".to_string(), mock.clone());

        let token = CancellationToken::new();

        // Fire the cancel shortly after connect begins, while attach is blocked.
        let cancel_token = token.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            cancel_token.cancel();
        });

        let result = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            proxy.connect_cancellable(json!({ "type": "local", "config": {} }), Some(token)),
        )
        .await
        .expect("connect_cancellable must not hang after cancellation");

        assert!(
            result.is_err(),
            "a cancelled remote connect must return an error"
        );
        assert!(
            !proxy.is_connected(),
            "a cancelled remote connect must not leave the proxy connected"
        );
        assert!(
            proxy.remote_session_id().is_none(),
            "a cancelled remote connect must not retain a remote session ID"
        );

        // The session created on the agent must be torn down (no orphan). The
        // proxy created "mock-session-1" and must close it on cancel.
        let closed = closed_sessions(&mock);
        assert!(
            closed.iter().any(|s| s == "mock-session-1"),
            "the partially established remote session must be closed on cancel, got: {closed:?}"
        );
    }

    /// #3437: the agent create runs on behalf of the connect scoped with
    /// `with_prompt_owner` (so its relayed OTP rounds belong to that tab), and a
    /// create that completes only *after* the connect was cancelled — the tab
    /// was closed while the agent waited on the OTP — is closed on the agent,
    /// leaving no orphan session behind.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn create_completing_after_cancel_is_closed_and_carries_the_owner() {
        use crate::session::ssh_keyboard_interactive::with_prompt_owner;
        use tokio_util::sync::CancellationToken;

        let attach = Gate::new();
        let create = Gate::new();
        let _release = (attach.open_on_drop(), create.open_on_drop());
        // The owned create blocks until `create` opens (#3437).
        let mock = Arc::new(hanging_attach_agent(&attach).on(
            "create_session_owned",
            Step::Hang(create.clone(), Box::new(Step::NewSession)),
        ));
        let mut proxy = RemoteProxy::new("agent-1".to_string(), mock.clone());

        let token = CancellationToken::new();
        let cancel_token = token.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            cancel_token.cancel();
        });

        let result = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            with_prompt_owner(
                Some("tab-a:0"),
                proxy.connect_cancellable(json!({ "type": "ssh", "config": {} }), Some(token)),
            ),
        )
        .await
        .expect("connect_cancellable must not hang after cancellation");
        assert!(result.is_err(), "a cancelled remote connect must fail");
        // The owner is the connect's tab; no `correlationId` in the settings:
        // the create sends none (#3085).
        assert_eq!(
            owned_creates(&mock),
            vec![(Some("tab-a:0".to_string()), None)]
        );
        assert!(
            closed_sessions(&mock).is_empty(),
            "the create has not completed yet"
        );

        // The agent's create now completes (e.g. the OTP was answered just as
        // the tab closed): the abandoned session must be closed, not orphaned.
        create.open();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while closed_sessions(&mock).is_empty() {
            assert!(
                std::time::Instant::now() < deadline,
                "late-created session was never closed"
            );
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert_eq!(closed_sessions(&mock), vec!["mock-session-1".to_string()]);
        assert!(!proxy.is_connected());
    }

    // ── connection.files.* wire-contract round-trip ──
    //
    // The desktop hand-builds the `connection.files.*` request params in
    // `files_params` with no compile-time link to the agent's parameter structs
    // (`termihub_agent::protocol::methods`). These tests serialize each desktop
    // request and deserialize it into the agent's real struct — a serde
    // round-trip that fails to compile-or-parse the moment the two sides drift.
    // They need no live agent and no Docker, so they gate every PR (the live
    // agent path only runs in the dark nightly integration lane).
    //
    // Before the fix these fail: `rename` sent `{from,to}` (agent requires
    // `old_path`/`new_path`) and `delete` omitted the required `isDirectory`
    // and sent snake `connection_id` where the camelCase-only `FilesDeleteParams`
    // expects `connectionId`.
    mod wire_contract {
        use super::super::{files_params, processes_params};
        use serde_json::json;
        use termihub_core::monitoring::KillSignal;

        const CONN: &str = "session-42";
        const PATH: &str = "/home/user/file.txt";

        // The builders return the shared `core::protocol::methods` param
        // DTOs (the agent deserializes the same types). Each test pins the wire by
        // comparing `to_value(<builder>)` with the exact pre-migration hand-built
        // `json!` — a change is a WIRE BREAK.

        #[test]
        fn processes_list_params_match_hand_built_json() {
            assert_eq!(
                serde_json::to_value(processes_params::list(
                    Some(CONN),
                    &termihub_core::monitoring::ProcessListQuery::default()
                ))
                .unwrap(),
                json!({ "connection_id": CONN }),
            );
            // The local (`None`) scope stays a JSON `null`, not a string.
            assert_eq!(
                serde_json::to_value(processes_params::list(
                    None,
                    &termihub_core::monitoring::ProcessListQuery::default()
                ))
                .unwrap(),
                json!({ "connection_id": null }),
            );
        }

        #[test]
        fn process_kill_params_match_hand_built_json() {
            assert_eq!(
                serde_json::to_value(processes_params::kill(Some(CONN), 4321, KillSignal::Kill))
                    .unwrap(),
                json!({ "connection_id": CONN, "pid": 4321, "signal": "kill" }),
            );
        }

        #[test]
        fn rename_params_match_hand_built_json() {
            assert_eq!(
                serde_json::to_value(files_params::rename(CONN, "/old/name.txt", "/new/name.txt"))
                    .unwrap(),
                json!({
                    "connection_id": CONN,
                    "old_path": "/old/name.txt",
                    "new_path": "/new/name.txt",
                }),
            );
        }

        #[test]
        fn delete_params_match_hand_built_json() {
            // `FilesDeleteParams` is the camelCase outlier: connectionId/isDirectory.
            assert_eq!(
                serde_json::to_value(files_params::delete(CONN, PATH)).unwrap(),
                json!({ "connectionId": CONN, "path": PATH, "isDirectory": false }),
            );
        }

        #[test]
        fn list_read_write_stat_mkdir_params_match_hand_built_json() {
            assert_eq!(
                serde_json::to_value(files_params::list(CONN, PATH)).unwrap(),
                json!({ "connection_id": CONN, "path": PATH }),
            );
            assert_eq!(
                serde_json::to_value(files_params::read(CONN, PATH)).unwrap(),
                json!({ "connection_id": CONN, "path": PATH }),
            );
            assert_eq!(
                serde_json::to_value(files_params::write(CONN, PATH, "ZGF0YQ==")).unwrap(),
                json!({ "connection_id": CONN, "path": PATH, "data": "ZGF0YQ==" }),
            );
            assert_eq!(
                serde_json::to_value(files_params::stat(CONN, PATH)).unwrap(),
                json!({ "connection_id": CONN, "path": PATH }),
            );
            assert_eq!(
                serde_json::to_value(files_params::mkdir(CONN, PATH)).unwrap(),
                json!({ "connection_id": CONN, "path": PATH }),
            );
        }

        #[test]
        fn set_permissions_params_match_hand_built_json() {
            assert_eq!(
                serde_json::to_value(files_params::set_permissions(CONN, PATH, 0o755)).unwrap(),
                json!({ "connection_id": CONN, "path": PATH, "mode": 0o755 }),
            );
        }

        #[test]
        fn set_owner_params_match_hand_built_json() {
            assert_eq!(
                serde_json::to_value(files_params::set_owner(CONN, PATH, Some(1000), Some(50)))
                    .unwrap(),
                json!({ "connection_id": CONN, "path": PATH, "uid": 1000, "gid": 50 }),
            );
            // A `None` side stays a JSON `null` (owner component left unchanged).
            assert_eq!(
                serde_json::to_value(files_params::set_owner(CONN, PATH, None, Some(50))).unwrap(),
                json!({ "connection_id": CONN, "path": PATH, "uid": null, "gid": 50 }),
            );
        }

        #[test]
        fn create_symlink_params_match_hand_built_json() {
            assert_eq!(
                serde_json::to_value(files_params::create_symlink(CONN, "/real", "/link")).unwrap(),
                json!({ "connection_id": CONN, "target": "/real", "link_path": "/link" }),
            );
        }

        #[test]
        fn copy_params_match_hand_built_json() {
            assert_eq!(
                serde_json::to_value(files_params::copy(CONN, "/a", "/b")).unwrap(),
                json!({ "connection_id": CONN, "src": "/a", "dest": "/b" }),
            );
        }

        /// `connection.files.realpath` (#5333): snake_case like its siblings,
        /// and what the agent parses.
        #[test]
        fn realpath_params_match_hand_built_json() {
            let v = serde_json::to_value(files_params::realpath(CONN, "/a/link")).unwrap();
            assert_eq!(v, json!({ "connection_id": CONN, "path": "/a/link" }));
            let parsed: termihub_core::protocol::methods::FilesRealpathParams =
                serde_json::from_value(v).unwrap();
            assert_eq!(parsed.path, "/a/link");
        }
    }

    // ── Agent-mediated monitor status derivation ───────────────────────

    mod status_driver {
        use std::sync::atomic::AtomicU64;
        use std::sync::Arc;
        use std::time::Duration;

        use tokio::sync::mpsc;

        use super::super::drive_monitor_status;
        use termihub_core::monitoring::{
            agent_recovery_budget, CollectLoopState, MonitorStatus, MonitorStatusReason,
            MonitorStatusReceiver, MonitorStatusUpdate, SystemStats,
        };
        use termihub_core::protocol::methods::MonitoringStatusNotification;

        /// A reports channel whose sender is already gone: an older agent (or
        /// client) that never reports status (#3321).
        fn no_reports() -> mpsc::Receiver<MonitoringStatusNotification> {
            mpsc::channel(1).1
        }

        fn report(
            status: MonitorStatus,
            reason: Option<MonitorStatusReason>,
        ) -> MonitoringStatusNotification {
            MonitoringStatusNotification {
                host: "self".to_string(),
                status,
                reason,
            }
        }

        /// Await the next status transition within a (paused-clock) deadline
        /// long enough to cover the agent recovery budget.
        async fn next_status_within(
            rx: &mut MonitorStatusReceiver,
            deadline: Duration,
        ) -> MonitorStatus {
            next_update_within(rx, deadline).await.status
        }

        /// Like [`next_status_within`], but the whole update (status + reason).
        async fn next_update_within(
            rx: &mut MonitorStatusReceiver,
            deadline: Duration,
        ) -> MonitorStatusUpdate {
            tokio::time::timeout(deadline, rx.recv())
                .await
                .expect("a status transition should arrive before the deadline")
                .expect("status channel should stay open")
        }

        /// Test cadence: 20 ms interval + 30 ms grace = 50 ms freshness windows.
        const INTERVAL_MS: u64 = 20;
        const GRACE: Duration = Duration::from_millis(30);
        const WINDOW: Duration = Duration::from_millis(50);

        /// A syntactically valid stats sample (values are irrelevant to the
        /// status logic — only that a sample *arrived*).
        fn sample() -> SystemStats {
            SystemStats {
                hostname: "agent-host".to_string(),
                uptime_seconds: 1.0,
                load_average: [0.1, 0.1, 0.1],
                cpu_usage_percent: 5.0,
                memory_total_kb: 16_000_000,
                memory_available_kb: 12_000_000,
                memory_used_percent: 25.0,
                disk_total_kb: 50_000_000,
                disk_used_kb: 20_000_000,
                disk_used_percent: 40.0,
                os_info: "Linux".to_string(),
                swap_total_kb: 2_000_000,
                swap_used_kb: 500_000,
                swap_used_percent: 25.0,
                net_rx_bytes_per_sec: 1024.0,
                net_tx_bytes_per_sec: 512.0,
                per_core_cpu_percent: vec![25.0, 75.0],
                ..Default::default()
            }
        }

        /// Await the next status transition, failing if none arrives in time.
        async fn next_status(rx: &mut MonitorStatusReceiver) -> MonitorStatus {
            next_update(rx).await.status
        }

        /// Await the next status update (status + reason, #3301).
        async fn next_update(rx: &mut MonitorStatusReceiver) -> MonitorStatusUpdate {
            next_update_within(rx, Duration::from_secs(5)).await
        }

        /// While samples flow the monitor is `Live`; when the agent
        /// samples stop (a mid-stream drop) the derived status flips to `Stale`
        /// — it does NOT stay frozen at `Live`. The old code hardcoded `Live`
        /// and emitted it exactly once, so the `Stale` assertion below is the
        /// one it could never satisfy.
        #[tokio::test]
        async fn samples_flowing_is_live_then_drop_is_stale_not_frozen_live() {
            let (raw_tx, raw_rx) = mpsc::channel::<SystemStats>(16);
            let (stats_tx, mut stats_rx) = mpsc::channel(16);
            let (status_tx, mut status_rx) = mpsc::channel(8);
            // Tight interval + grace so the freshness window is short in tests.
            let interval = Arc::new(AtomicU64::new(20));
            let (_paused_tx, paused_rx) = tokio::sync::watch::channel(false);

            let handle = tokio::spawn(drive_monitor_status(
                raw_rx,
                stats_tx,
                status_tx,
                interval,
                Duration::from_millis(30),
                || true, // transport stays up: a merely-slow agent, not a drop
                paused_rx,
                no_reports(),
            ));

            // A fresh sample: the monitor reports Live and forwards the sample.
            raw_tx.send(sample()).await.expect("send sample");
            assert_eq!(
                next_status(&mut status_rx).await,
                MonitorStatus::Live,
                "a fresh agent sample must report Live"
            );
            assert!(
                stats_rx.recv().await.is_some(),
                "the sample must be forwarded to the consumer"
            );

            // Stop sending samples: the freshness timeout must surface Stale
            // (DEFAULT_STALE_THRESHOLD = 2 missed windows), not frozen Live.
            assert_eq!(
                next_status(&mut status_rx).await,
                MonitorStatus::Stale,
                "a stalled agent sample stream must report Stale, not frozen Live"
            );

            drop(raw_tx);
            handle
                .await
                .expect("driver task should end when raw channel closes");
        }

        /// When the agent *transport* is down (reconnect underway), a
        /// sustained sample drop escalates past `Stale` to `Reconnecting`.
        #[tokio::test]
        async fn transport_down_escalates_stale_to_reconnecting() {
            let (raw_tx, raw_rx) = mpsc::channel::<SystemStats>(16);
            let (stats_tx, _stats_rx) = mpsc::channel(16);
            let (status_tx, mut status_rx) = mpsc::channel(8);
            let interval = Arc::new(AtomicU64::new(20));
            let (_paused_tx, paused_rx) = tokio::sync::watch::channel(false);

            let handle = tokio::spawn(drive_monitor_status(
                raw_rx,
                stats_tx,
                status_tx,
                interval,
                Duration::from_millis(30),
                || false, // transport is down → reconnect underway
                paused_rx,
                no_reports(),
            ));

            // First sample establishes Live, then the stream stops.
            raw_tx.send(sample()).await.expect("send sample");
            assert_eq!(next_status(&mut status_rx).await, MonitorStatus::Live);
            assert_eq!(next_status(&mut status_rx).await, MonitorStatus::Stale);
            assert_eq!(
                next_status(&mut status_rx).await,
                MonitorStatus::Reconnecting,
                "a drop with a dead agent transport must escalate to Reconnecting"
            );

            drop(raw_tx);
            handle
                .await
                .expect("driver task should end when raw channel closes");
        }

        /// #3300: an agent that never streams a first sample must not leave the
        /// monitor in `Connecting` forever: after `pre_live_failure_limit`
        /// missed freshness windows it resolves to `Offline`. A sample that
        /// arrives later still recovers it to `Live` (the driver keeps going).
        #[tokio::test(start_paused = true)]
        async fn no_first_sample_resolves_offline_then_a_late_sample_recovers() {
            let (raw_tx, raw_rx) = mpsc::channel::<SystemStats>(16);
            let (stats_tx, mut stats_rx) = mpsc::channel(16);
            let (status_tx, mut status_rx) = mpsc::channel(8);
            let interval = Arc::new(AtomicU64::new(20));
            let (_paused_tx, paused_rx) = tokio::sync::watch::channel(false);
            let started = tokio::time::Instant::now();

            let handle = tokio::spawn(drive_monitor_status(
                raw_rx,
                stats_tx,
                status_tx,
                interval,
                Duration::from_millis(30),
                || true, // agent reachable, it just never streams
                paused_rx,
                no_reports(),
            ));

            assert_eq!(
                next_status(&mut status_rx).await,
                MonitorStatus::Offline,
                "no first agent sample must resolve Connecting -> Offline"
            );
            let limit = CollectLoopState::new().pre_live_failure_limit();
            assert_eq!(
                started.elapsed(),
                Duration::from_millis(50) * limit,
                "Offline after exactly `pre_live_failure_limit` freshness windows"
            );

            raw_tx.send(sample()).await.expect("send late sample");
            assert_eq!(
                next_status(&mut status_rx).await,
                MonitorStatus::Live,
                "a late agent sample still recovers the monitor"
            );
            assert!(
                stats_rx.recv().await.is_some(),
                "the late sample is forwarded"
            );

            drop(raw_tx);
            handle
                .await
                .expect("driver task should end when raw channel closes");
        }

        /// #3300: a slow first agent sample that lands inside the generous bound
        /// (well past the `Stale` threshold) goes straight to `Live` — the
        /// bound must not kill a monitor whose first collect is merely slow.
        #[tokio::test(start_paused = true)]
        async fn a_slow_first_sample_within_the_bound_goes_live() {
            let (raw_tx, raw_rx) = mpsc::channel::<SystemStats>(16);
            let (stats_tx, _stats_rx) = mpsc::channel(16);
            let (status_tx, mut status_rx) = mpsc::channel(8);
            let interval = Arc::new(AtomicU64::new(20));
            let (_paused_tx, paused_rx) = tokio::sync::watch::channel(false);

            let handle = tokio::spawn(drive_monitor_status(
                raw_rx,
                stats_tx,
                status_tx,
                interval,
                Duration::from_millis(30),
                || true,
                paused_rx,
                no_reports(),
            ));

            // One window short of the bound (50 ms windows).
            let limit = CollectLoopState::new().pre_live_failure_limit();
            tokio::time::sleep(Duration::from_millis(50) * (limit - 1) + Duration::from_millis(10))
                .await;
            raw_tx.send(sample()).await.expect("send slow first sample");
            assert_eq!(
                next_status(&mut status_rx).await,
                MonitorStatus::Live,
                "a slow first sample inside the bound must go Live, not Offline"
            );

            drop(raw_tx);
            handle
                .await
                .expect("driver task should end when raw channel closes");
        }

        /// #3300: while the agent transport is down the monitor reports
        /// `Reconnecting`; if no sample arrives within the bound it resolves to
        /// `Offline` rather than staying `Reconnecting` forever.
        #[tokio::test(start_paused = true)]
        async fn reconnecting_without_a_sample_resolves_offline() {
            let (raw_tx, raw_rx) = mpsc::channel::<SystemStats>(16);
            let (stats_tx, _stats_rx) = mpsc::channel(16);
            let (status_tx, mut status_rx) = mpsc::channel(8);
            let interval = Arc::new(AtomicU64::new(20));
            let (_paused_tx, paused_rx) = tokio::sync::watch::channel(false);

            let handle = tokio::spawn(drive_monitor_status(
                raw_rx,
                stats_tx,
                status_tx,
                interval,
                Duration::from_millis(30),
                || false, // agent transport down → reconnect underway
                paused_rx,
                no_reports(),
            ));

            raw_tx.send(sample()).await.expect("send sample");
            assert_eq!(next_status(&mut status_rx).await, MonitorStatus::Live);
            assert_eq!(next_status(&mut status_rx).await, MonitorStatus::Stale);
            assert_eq!(
                next_status(&mut status_rx).await,
                MonitorStatus::Reconnecting
            );
            assert_eq!(
                next_status(&mut status_rx).await,
                MonitorStatus::Offline,
                "a reconnect that never yields a sample must resolve to Offline"
            );

            drop(raw_tx);
            handle
                .await
                .expect("driver task should end when raw channel closes");
        }

        /// #3300: a paused agent monitor ignores missed windows — it never
        /// resolves to `Offline` while paused, however long the pause lasts.
        #[tokio::test(start_paused = true)]
        async fn paused_monitor_never_resolves_offline() {
            let (raw_tx, raw_rx) = mpsc::channel::<SystemStats>(16);
            let (stats_tx, _stats_rx) = mpsc::channel(16);
            let (status_tx, mut status_rx) = mpsc::channel(8);
            let interval = Arc::new(AtomicU64::new(20));
            let (_paused_tx, paused_rx) = tokio::sync::watch::channel(true);

            let handle = tokio::spawn(drive_monitor_status(
                raw_rx,
                stats_tx,
                status_tx,
                interval,
                Duration::from_millis(30),
                || true,
                paused_rx,
                no_reports(),
            ));

            assert_eq!(next_status(&mut status_rx).await, MonitorStatus::Paused);
            tokio::time::sleep(Duration::from_secs(60)).await;
            assert!(
                status_rx.try_recv().is_err(),
                "a paused monitor must not transition while paused"
            );

            drop(raw_tx);
            handle
                .await
                .expect("driver task should end when raw channel closes");
        }

        /// Pausing an agent-hosted monitor must actually take effect on
        /// the desktop even though the agent keeps streaming. While paused the
        /// driver emits `Paused`, drops the samples the agent keeps pushing (they
        /// must NOT reach the consumer, and must NOT flip the badge back to
        /// `Live`), then resumes cleanly — emitting `Live` and forwarding samples
        /// again. Before the fix `set_paused` was a no-op, so the discarded
        /// samples flowed through and each one re-emitted `Live`, desyncing the
        /// UI from its "paused" label.
        #[tokio::test]
        async fn pause_stops_forwarding_and_holds_paused_then_resumes() {
            let (raw_tx, raw_rx) = mpsc::channel::<SystemStats>(16);
            let (stats_tx, mut stats_rx) = mpsc::channel(16);
            let (status_tx, mut status_rx) = mpsc::channel(8);
            // A generous freshness window so a stalled stream does not race the
            // pause assertions with a spurious `Stale`.
            let interval = Arc::new(AtomicU64::new(10_000));
            let (paused_tx, paused_rx) = tokio::sync::watch::channel(false);

            let handle = tokio::spawn(drive_monitor_status(
                raw_rx,
                stats_tx,
                status_tx,
                interval,
                Duration::from_millis(30),
                || true, // transport stays up throughout
                paused_rx,
                no_reports(),
            ));

            // Establish Live with a first sample.
            raw_tx.send(sample()).await.expect("send sample");
            assert_eq!(next_status(&mut status_rx).await, MonitorStatus::Live);
            assert!(
                stats_rx.recv().await.is_some(),
                "the pre-pause sample must be forwarded"
            );

            // Pause: the driver must emit Paused.
            paused_tx.send_replace(true);
            assert_eq!(
                next_status(&mut status_rx).await,
                MonitorStatus::Paused,
                "pausing an agent monitor must report Paused on the desktop"
            );

            // Samples the agent keeps streaming while paused must be discarded:
            // neither forwarded to the consumer nor allowed to re-emit Live.
            raw_tx.send(sample()).await.expect("send sample");
            raw_tx.send(sample()).await.expect("send sample");
            assert!(
                tokio::time::timeout(Duration::from_millis(150), stats_rx.recv())
                    .await
                    .is_err(),
                "a paused agent monitor must not forward the samples it keeps receiving"
            );
            assert!(
                tokio::time::timeout(Duration::from_millis(150), status_rx.recv())
                    .await
                    .is_err(),
                "a paused agent monitor must not flip its badge back to Live"
            );

            // Resume: the driver emits Live and forwards fresh samples again.
            paused_tx.send_replace(false);
            assert_eq!(
                next_status(&mut status_rx).await,
                MonitorStatus::Live,
                "resuming must report Live"
            );
            raw_tx.send(sample()).await.expect("send sample");
            assert!(
                stats_rx.recv().await.is_some(),
                "a resumed monitor must forward samples again"
            );

            drop(raw_tx);
            handle
                .await
                .expect("driver task should end when raw channel closes");
        }

        // ── Bounded Stale + agent-reported status (#3321) ────────────────

        /// #3321 regression: an older agent (no status reports) whose loop gave
        /// up stops streaming while its transport stays up. The monitor goes
        /// `Stale` and — instead of staying `Stale` forever — resolves `Offline`
        /// once the agent's full recovery budget has elapsed. A late sample
        /// still recovers it to `Live`.
        #[tokio::test(start_paused = true)]
        async fn old_agent_stale_with_transport_up_resolves_offline_after_budget() {
            let (raw_tx, raw_rx) = mpsc::channel::<SystemStats>(16);
            let (stats_tx, mut stats_rx) = mpsc::channel(16);
            let (status_tx, mut status_rx) = mpsc::channel(8);
            let interval = Arc::new(AtomicU64::new(INTERVAL_MS));
            let (_paused_tx, paused_rx) = tokio::sync::watch::channel(false);

            let handle = tokio::spawn(drive_monitor_status(
                raw_rx,
                stats_tx,
                status_tx,
                interval,
                GRACE,
                || true, // agent transport stays up; its monitor loop ended
                paused_rx,
                no_reports(),
            ));

            raw_tx.send(sample()).await.expect("send sample");
            assert_eq!(next_status(&mut status_rx).await, MonitorStatus::Live);
            assert!(stats_rx.recv().await.is_some());
            let last_sample = tokio::time::Instant::now();
            assert_eq!(next_status(&mut status_rx).await, MonitorStatus::Stale);

            let budget = agent_recovery_budget(Duration::from_millis(INTERVAL_MS));
            assert_eq!(
                next_status_within(&mut status_rx, budget * 2).await,
                MonitorStatus::Offline,
                "a Stale monitor with a live agent transport must not stay Stale forever"
            );
            let elapsed = last_sample.elapsed();
            assert!(
                elapsed >= budget && elapsed <= budget + WINDOW * 3,
                "Offline once the agent recovery budget ({budget:?}) is spent, got {elapsed:?}"
            );

            raw_tx.send(sample()).await.expect("send late sample");
            assert_eq!(
                next_status(&mut status_rx).await,
                MonitorStatus::Live,
                "a late sample still recovers the monitor (#3322)"
            );

            drop(raw_tx);
            handle.await.expect("driver ends when raw channel closes");
        }

        /// #3321: a sample arriving inside the bound keeps the monitor alive —
        /// the bound restarts, so a merely-slow recovery never goes Offline.
        #[tokio::test(start_paused = true)]
        async fn a_sample_inside_the_stale_bound_recovers_and_restarts_it() {
            let (raw_tx, raw_rx) = mpsc::channel::<SystemStats>(16);
            let (stats_tx, _stats_rx) = mpsc::channel(16);
            let (status_tx, mut status_rx) = mpsc::channel(8);
            let interval = Arc::new(AtomicU64::new(INTERVAL_MS));
            let (_paused_tx, paused_rx) = tokio::sync::watch::channel(false);

            let handle = tokio::spawn(drive_monitor_status(
                raw_rx,
                stats_tx,
                status_tx,
                interval,
                GRACE,
                || true,
                paused_rx,
                no_reports(),
            ));

            raw_tx.send(sample()).await.expect("send sample");
            assert_eq!(next_status(&mut status_rx).await, MonitorStatus::Live);
            assert_eq!(next_status(&mut status_rx).await, MonitorStatus::Stale);

            let budget = agent_recovery_budget(Duration::from_millis(INTERVAL_MS));
            tokio::time::sleep(budget - WINDOW * 4).await;
            raw_tx.send(sample()).await.expect("send recovering sample");
            assert_eq!(next_status(&mut status_rx).await, MonitorStatus::Live);
            // The next drop starts a fresh bound: Stale again, not Offline.
            assert_eq!(next_status(&mut status_rx).await, MonitorStatus::Stale);

            drop(raw_tx);
            handle.await.expect("driver ends when raw channel closes");
        }

        /// #3321: a reporting agent's status is applied as-is, over inference —
        /// including a parse-typed `Offline` the desktop could never infer.
        #[tokio::test(start_paused = true)]
        async fn agent_reported_status_is_applied_over_inference() {
            let (raw_tx, raw_rx) = mpsc::channel::<SystemStats>(16);
            let (stats_tx, mut stats_rx) = mpsc::channel(16);
            let (status_tx, mut status_rx) = mpsc::channel(8);
            let (reports_tx, reports_rx) = mpsc::channel(8);
            // A long cadence, so no missed-sample inference interferes.
            let interval = Arc::new(AtomicU64::new(60_000));
            let (_paused_tx, paused_rx) = tokio::sync::watch::channel(false);

            let handle = tokio::spawn(drive_monitor_status(
                raw_rx,
                stats_tx,
                status_tx,
                interval,
                GRACE,
                || true,
                paused_rx,
                reports_rx,
            ));

            reports_tx
                .send(report(MonitorStatus::Live, None))
                .await
                .expect("report");
            assert_eq!(next_status(&mut status_rx).await, MonitorStatus::Live);
            // A sample after the matching report does not re-emit Live.
            raw_tx.send(sample()).await.expect("send sample");
            assert!(stats_rx.recv().await.is_some());

            reports_tx
                .send(report(
                    MonitorStatus::Stale,
                    Some(MonitorStatusReason::Transport),
                ))
                .await
                .expect("report");
            assert_eq!(
                next_status(&mut status_rx).await,
                MonitorStatus::Stale,
                "the agent's Stale is applied immediately, without waiting two windows"
            );
            reports_tx
                .send(report(
                    MonitorStatus::Reconnecting,
                    Some(MonitorStatusReason::Transport),
                ))
                .await
                .expect("report");
            assert_eq!(
                next_status(&mut status_rx).await,
                MonitorStatus::Reconnecting,
                "Reconnecting is reported even though the agent transport is up"
            );
            reports_tx
                .send(report(
                    MonitorStatus::Offline,
                    Some(MonitorStatusReason::Parse),
                ))
                .await
                .expect("report");
            assert_eq!(
                next_update(&mut status_rx).await,
                MonitorStatusUpdate::with_reason(
                    MonitorStatus::Offline,
                    Some(MonitorStatusReason::Parse)
                ),
                "the agent's parse reason is carried through to the consumer (#3301)"
            );

            // A later sample (e.g. after a re-subscribe) still recovers.
            raw_tx.send(sample()).await.expect("send sample");
            assert_eq!(next_status(&mut status_rx).await, MonitorStatus::Live);

            drop(raw_tx);
            handle.await.expect("driver ends when raw channel closes");
        }

        /// #3321: while a reporting agent says it is `Reconnecting` (transport
        /// up), missed samples must not cut its reconnect campaign short with
        /// the desktop's 6-window pre-Live bound — only the full recovery budget
        /// resolves it `Offline`, and every agent report restarts that budget.
        #[tokio::test(start_paused = true)]
        async fn reporting_agent_reconnect_is_bounded_by_the_recovery_budget_only() {
            let (raw_tx, raw_rx) = mpsc::channel::<SystemStats>(16);
            let (stats_tx, _stats_rx) = mpsc::channel(16);
            let (status_tx, mut status_rx) = mpsc::channel(8);
            let (reports_tx, reports_rx) = mpsc::channel(8);
            let interval = Arc::new(AtomicU64::new(INTERVAL_MS));
            let (_paused_tx, paused_rx) = tokio::sync::watch::channel(false);

            let handle = tokio::spawn(drive_monitor_status(
                raw_rx,
                stats_tx,
                status_tx,
                interval,
                GRACE,
                || true,
                paused_rx,
                reports_rx,
            ));

            reports_tx
                .send(report(MonitorStatus::Live, None))
                .await
                .expect("report");
            assert_eq!(next_status(&mut status_rx).await, MonitorStatus::Live);
            reports_tx
                .send(report(
                    MonitorStatus::Reconnecting,
                    Some(MonitorStatusReason::Transport),
                ))
                .await
                .expect("report");
            assert_eq!(
                next_status(&mut status_rx).await,
                MonitorStatus::Reconnecting
            );

            // Far past the pre-Live bound (6 windows): still Reconnecting.
            let limit = CollectLoopState::new().pre_live_failure_limit();
            tokio::time::sleep(WINDOW * limit * 10).await;
            assert!(
                status_rx.try_recv().is_err(),
                "the agent's reconnect must not be cut short by the pre-Live bound"
            );

            // A repeated report (no visible change) restarts the budget.
            reports_tx
                .send(report(
                    MonitorStatus::Reconnecting,
                    Some(MonitorStatusReason::Transport),
                ))
                .await
                .expect("report");
            tokio::task::yield_now().await;
            let restarted = tokio::time::Instant::now();

            let budget = agent_recovery_budget(Duration::from_millis(INTERVAL_MS));
            assert_eq!(
                next_status_within(&mut status_rx, budget * 2).await,
                MonitorStatus::Offline,
                "an agent that goes silent mid-reconnect is still bounded"
            );
            assert!(
                restarted.elapsed() >= budget,
                "the report restarted the budget"
            );

            // The agent finally reports Live again.
            reports_tx
                .send(report(MonitorStatus::Live, None))
                .await
                .expect("report");
            assert_eq!(next_status(&mut status_rx).await, MonitorStatus::Live);

            drop(raw_tx);
            handle.await.expect("driver ends when raw channel closes");
        }

        /// #3321: an agent report never overrides a desktop pause.
        #[tokio::test(start_paused = true)]
        async fn agent_reports_are_ignored_while_paused() {
            let (raw_tx, raw_rx) = mpsc::channel::<SystemStats>(16);
            let (stats_tx, _stats_rx) = mpsc::channel(16);
            let (status_tx, mut status_rx) = mpsc::channel(8);
            let (reports_tx, reports_rx) = mpsc::channel(8);
            let interval = Arc::new(AtomicU64::new(INTERVAL_MS));
            let (_paused_tx, paused_rx) = tokio::sync::watch::channel(true);

            let handle = tokio::spawn(drive_monitor_status(
                raw_rx,
                stats_tx,
                status_tx,
                interval,
                GRACE,
                || true,
                paused_rx,
                reports_rx,
            ));

            assert_eq!(next_status(&mut status_rx).await, MonitorStatus::Paused);
            reports_tx
                .send(report(
                    MonitorStatus::Offline,
                    Some(MonitorStatusReason::Transport),
                ))
                .await
                .expect("report");
            tokio::time::sleep(Duration::from_secs(600)).await;
            assert!(
                status_rx.try_recv().is_err(),
                "a paused monitor holds Paused regardless of agent reports"
            );

            drop(raw_tx);
            handle.await.expect("driver ends when raw channel closes");
        }

        /// #3301: a re-report that keeps the status but changes the cause is
        /// still forwarded, so the badge text follows the agent's latest reason.
        #[tokio::test(start_paused = true)]
        async fn reported_reason_change_is_forwarded_without_a_status_change() {
            let (raw_tx, raw_rx) = mpsc::channel::<SystemStats>(16);
            let (stats_tx, _stats_rx) = mpsc::channel(16);
            let (status_tx, mut status_rx) = mpsc::channel(8);
            let (reports_tx, reports_rx) = mpsc::channel(8);
            let interval = Arc::new(AtomicU64::new(60_000));
            let (_paused_tx, paused_rx) = tokio::sync::watch::channel(false);

            let handle = tokio::spawn(drive_monitor_status(
                raw_rx,
                stats_tx,
                status_tx,
                interval,
                GRACE,
                || true,
                paused_rx,
                reports_rx,
            ));

            for reason in [MonitorStatusReason::Transport, MonitorStatusReason::Parse] {
                reports_tx
                    .send(report(MonitorStatus::Offline, Some(reason)))
                    .await
                    .expect("report");
                assert_eq!(
                    next_update(&mut status_rx).await,
                    MonitorStatusUpdate::with_reason(MonitorStatus::Offline, Some(reason))
                );
            }
            // An identical re-report emits nothing.
            reports_tx
                .send(report(
                    MonitorStatus::Offline,
                    Some(MonitorStatusReason::Parse),
                ))
                .await
                .expect("report");
            tokio::time::sleep(Duration::from_millis(10)).await;
            assert!(status_rx.try_recv().is_err(), "no change, no emit");

            drop(raw_tx);
            handle.await.expect("driver ends when raw channel closes");
        }

        /// #3301: with the agent transport up, an (older, non-reporting) agent
        /// that stops streaming is attributed `Silent` — "no data from agent" —
        /// on both the inferred `Stale` and the bounded `Offline`, never
        /// "connection lost".
        #[tokio::test(start_paused = true)]
        async fn silent_agent_with_transport_up_is_attributed_silent() {
            let (raw_tx, raw_rx) = mpsc::channel::<SystemStats>(16);
            let (stats_tx, _stats_rx) = mpsc::channel(16);
            let (status_tx, mut status_rx) = mpsc::channel(8);
            let interval = Arc::new(AtomicU64::new(INTERVAL_MS));
            let (_paused_tx, paused_rx) = tokio::sync::watch::channel(false);

            let handle = tokio::spawn(drive_monitor_status(
                raw_rx,
                stats_tx,
                status_tx,
                interval,
                GRACE,
                || true,
                paused_rx,
                no_reports(),
            ));

            raw_tx.send(sample()).await.expect("send sample");
            assert_eq!(
                next_update(&mut status_rx).await,
                MonitorStatusUpdate::new(MonitorStatus::Live)
            );
            assert_eq!(
                next_update(&mut status_rx).await,
                MonitorStatusUpdate::with_reason(
                    MonitorStatus::Stale,
                    Some(MonitorStatusReason::Silent)
                )
            );
            let budget = agent_recovery_budget(Duration::from_millis(INTERVAL_MS));
            assert_eq!(
                next_update_within(&mut status_rx, budget * 2).await,
                MonitorStatusUpdate::with_reason(
                    MonitorStatus::Offline,
                    Some(MonitorStatusReason::Silent)
                ),
                "the bounded-Stale Offline is the agent going silent"
            );

            drop(raw_tx);
            handle.await.expect("driver ends when raw channel closes");
        }

        /// #3301: with the agent transport down, the inferred `Reconnecting`
        /// and the eventual `Offline` are transport failures ("connection lost").
        #[tokio::test(start_paused = true)]
        async fn dead_agent_transport_is_attributed_transport() {
            let (raw_tx, raw_rx) = mpsc::channel::<SystemStats>(16);
            let (stats_tx, _stats_rx) = mpsc::channel(16);
            let (status_tx, mut status_rx) = mpsc::channel(8);
            let interval = Arc::new(AtomicU64::new(INTERVAL_MS));
            let (_paused_tx, paused_rx) = tokio::sync::watch::channel(false);
            let alive = Arc::new(std::sync::atomic::AtomicBool::new(true));
            let alive_probe = alive.clone();

            let handle = tokio::spawn(drive_monitor_status(
                raw_rx,
                stats_tx,
                status_tx,
                interval,
                GRACE,
                move || alive_probe.load(std::sync::atomic::Ordering::SeqCst),
                paused_rx,
                no_reports(),
            ));

            raw_tx.send(sample()).await.expect("send sample");
            assert_eq!(next_status(&mut status_rx).await, MonitorStatus::Live);
            alive.store(false, std::sync::atomic::Ordering::SeqCst);

            assert_eq!(
                next_update(&mut status_rx).await,
                MonitorStatusUpdate::with_reason(
                    MonitorStatus::Stale,
                    Some(MonitorStatusReason::Transport)
                )
            );
            assert_eq!(
                next_update(&mut status_rx).await,
                MonitorStatusUpdate::with_reason(
                    MonitorStatus::Reconnecting,
                    Some(MonitorStatusReason::Transport)
                )
            );
            assert_eq!(
                next_update(&mut status_rx).await,
                MonitorStatusUpdate::with_reason(
                    MonitorStatus::Offline,
                    Some(MonitorStatusReason::Transport)
                ),
                "a dead agent transport resolves Offline as a lost connection"
            );

            drop(raw_tx);
            handle.await.expect("driver ends when raw channel closes");
        }
    }

    /// Agent-hosted process list + kill routing and the old-agent fallback (#3210).
    mod process_tests;

    /// Agent-hosted session monitoring routing and the old-agent fallback (#3871).
    mod monitoring_tests;

    /// File browsing of agent-hosted sessions (#3242).
    mod files_tests;

    /// Unattended connects of agent-hosted targets: routing + gating (#3877).
    mod unattended_tests;

    /// Ranged slices and queued transfers of agent-hosted sessions (#3587).
    mod ranged_tests;

    /// Relaunching agent-hosted queued transfers after a restart (#4114).
    mod relaunch_tests;

    /// Same-session pastes resolved on the agent host (#5333).
    mod realpath_tests;

    /// Crashed agent-hosted uploads trimmed back to their checkpoint (#5736).
    mod truncate_tests;

    /// A staged upload through an agent that renames over a file (#7361).
    mod replace_tests;

    /// Whole-file reads and writes keep to the agent's size contract (#7663).
    mod whole_file_tests;

    /// Paged listings of folders over the listing bound (#7736).
    mod paged_listing_tests;

    /// The negotiated SSH algorithms of agent-hosted sessions (#5896).
    mod ssh_algorithms_tests;

    /// A hosted local shell's directory fallback (#6757).
    mod directory_fallback_tests;

    /// A hosted telnet session's failed auto-login (#8761).
    mod auto_login_tests;

    /// Serial line control of agent-hosted serial sessions (#6761).
    mod serial_line_tests;

    /// Telnet commands on agent-hosted telnet sessions (#9568, #9570).
    mod telnet_command_tests;

    /// Pastes between two sessions that reach one filesystem (#5355).
    mod cross_session_tests;

    /// Pastes between two sessions that only may share a filesystem (#5430).
    mod hinted_session_tests;

    /// #3408: a process RPC is "not supported" by the agent's code (surfaced as
    /// `AgentUnsupported`), never by message text.
    #[test]
    fn process_rpc_error_classifies_not_supported_by_code() {
        assert!(matches!(
            map_process_rpc_error(TerminalError::AgentUnsupported("x".into()), None),
            ProcessError::NotSupported
        ));
        assert!(matches!(
            map_process_rpc_error(TerminalError::AgentUnsupported("x".into()), Some(7)),
            ProcessError::NotSupported
        ));
        // The old text match's trigger phrase with no unsupported code is a real
        // failure now.
        let text = "Process management is not yet supported for 'x' sessions";
        assert!(matches!(
            map_process_rpc_error(TerminalError::RemoteError(text.into()), None),
            ProcessError::ListFailed(m) if m.contains(text)
        ));
        assert!(matches!(
            map_process_rpc_error(TerminalError::RemoteError(text.into()), Some(7)),
            ProcessError::KillFailed { pid: 7, .. }
        ));
    }

    /// A hostile agent host lists names that are not one path component
    /// (#7293); they never reach the copy engines as paths.
    #[test]
    fn files_list_reply_drops_names_that_are_not_one_component() {
        let row = |name: &str| {
            json!({ "name": name, "path": format!("/d/{name}"), "isDirectory": false,
                    "size": 1, "modified": "", "permissions": null, "writable": null })
        };
        let reply = json!({ "entries": [
            row("ok.txt"), row("../../.zshrc"), row("a/b"), row(".."), row("..\\x.bat"),
        ]});
        let names: Vec<String> = parse_files_list_reply(reply)
            .expect("parse")
            .into_iter()
            .map(|e| e.name)
            .collect();
        assert_eq!(names, ["ok.txt", "..\\x.bat"]);
    }
}
