//! In-place reopen of an agent-hosted serial port after it drops (#5396).
//!
//! A direct serial tab reopens its port through the desktop's backend redrive
//! (#5390). An agent-hosted serial session lives in a session daemon on the
//! agent host, so the port it uses is only visible there. This module puts the
//! reopen where the port is: [`SerialReopen`] wraps the serial backend inside
//! the daemon and, when the port drops, keeps the **same session** alive while
//! it retries on the shared reconnect policy
//! ([`policy_for`]`(`[`ReconnectKind::Terminal`]`)`).
//!
//! # Identity
//!
//! Each attempt asks the core resolver, [`resolve_reconnect_port`], with the
//! agent host's own [`SerialPortProbe`] — the same rules as a direct tab:
//!
//! - the configured port is reopened only when the device on it is the device
//!   that was open before the drop (when the platform can read a USB identity);
//! - a different or unidentifiable device is never opened;
//! - a renamed port is followed only on a unique serial-number match.
//!
//! # What the desktop sees
//!
//! Every step is published on a watch channel as a [`ReopenStatus`]: waiting
//! (attempt *n*, the backoff window, the reason), connecting, reconnected or
//! gave up. The daemon loop forwards it to the attached worker as
//! [`MSG_RECONNECT`](super::protocol::MSG_RECONNECT), and the worker forwards
//! it to the desktop as a `connection.reconnect` notification, which drives the
//! tab's reconnect strip.
//!
//! # Ending
//!
//! A device that is not there does not use up attempts (#7111): the loop
//! publishes `waiting` with `waitingForDevice`, checks the port every
//! [`DEVICE_PRESENCE_POLL_MS`] and opens it as soon as the device is back. It
//! waits for as long as the session lives. Only a real open error on a present
//! port counts toward the policy's limit.
//!
//! A busy port is such an error. Right after a replug a port prober such as
//! ModemManager may hold the new port for a few seconds (#7440); the open then
//! fails with "in use" and the next attempt follows on the policy's backoff,
//! so a short probe only delays the reopen and the retry stays bounded by the
//! policy's limit. No extra busy retry is layered on top.
//!
//! At the policy's attempt limit the loop publishes `gaveUp`, records the
//! [`SessionEndCause::DeviceGone`] end cause (#5783) and closes the session
//! output, so the daemon ends the session and the desktop ends its tab with
//! "device disconnected" instead of leaving it open. A kill (the desktop's Stop, or a tab close) runs
//! [`ConnectionType::disconnect`], which cancels the loop.
//!
//! Only a serial session whose Auto-Reconnect setting is on is wrapped
//! ([`wants_reopen`]); every other session runs its backend unchanged.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;
use tracing::{info, warn, Instrument};

use termihub_core::backends::serial::mark_reopen_after_drop;
use termihub_core::config::SerialConfig;
use termihub_core::connection::{
    auto_reconnect_enabled_for, Capabilities, ConnectionType, EndCauseSlot, OutputReceiver,
    OutputSender, SerialLineControl, SerialPortAdvisory, SessionEndCause, SettingsSchema,
};
use termihub_core::errors::SessionError;
use termihub_core::files::FileBrowser;
use termihub_core::monitoring::MonitoringProvider;
use termihub_core::protocol::methods::SessionReconnectStatus;
use termihub_core::reconnect_backoff::{
    policy_for, reconnect_reducer, system_jitter, BackoffConfig, ReconnectEvent, ReconnectKind,
    ReconnectPhase, INITIAL_RECONNECT_STATE,
};
use termihub_core::session::serial_reconnect::{
    resolve_reconnect_port, ReconnectPortResolution, SerialDeviceIdentity, SerialPortProbe,
    DEVICE_PRESENCE_POLL_MS,
};

/// The connection type id of the serial backend.
const SERIAL_TYPE_ID: &str = "serial";

/// Capacity of the session output channel the wrapper hands the daemon.
const OUTPUT_CHANNEL_CAPACITY: usize = 64;

/// Builds a fresh, unconnected serial backend for each (re)open.
pub(crate) type ConnectionFactory = Arc<dyn Fn() -> Box<dyn ConnectionType> + Send + Sync>;

/// The jitter source of the backoff windows (injectable for tests).
pub(crate) type JitterFn = Box<dyn FnMut() -> f64 + Send + Sync>;

/// One published reconnect step: the status and its per-session sequence
/// number, which only ever grows, so a desktop can drop a late or replayed one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct ReopenStatus {
    /// Grows by one with every published step of this session.
    pub(crate) seq: u64,
    /// The step.
    #[serde(flatten)]
    pub(crate) status: SessionReconnectStatus,
}

impl ReopenStatus {
    /// Whether the step belongs to a running loop (waiting or connecting), i.e.
    /// a worker attaching now needs to hear it.
    pub(crate) fn is_running(&self) -> bool {
        matches!(
            self.status,
            SessionReconnectStatus::Waiting { .. } | SessionReconnectStatus::Connecting { .. }
        )
    }

    /// Whether the port was just reopened.
    pub(crate) fn is_reconnected(&self) -> bool {
        matches!(self.status, SessionReconnectStatus::Reconnected { .. })
    }

    /// Whether the loop gave up.
    pub(crate) fn is_gave_up(&self) -> bool {
        matches!(self.status, SessionReconnectStatus::GaveUp { .. })
    }
}

/// The receiving end of a session's reconnect steps; `None` until the first.
pub(crate) type ReopenStatusRx = watch::Receiver<Option<ReopenStatus>>;

/// Whether a daemon session of `type_id` with `settings` reopens its port in
/// place after a drop: a serial session with Auto-Reconnect on (the serial
/// default, #5390).
pub(crate) fn wants_reopen(type_id: &str, settings: &Value) -> bool {
    type_id == SERIAL_TYPE_ID && auto_reconnect_enabled_for(type_id, settings)
}

/// The configured port of a serial settings bag, with `${env:…}` expanded as
/// the backend does on connect.
fn configured_port(settings: &Value) -> Option<String> {
    let config: SerialConfig = serde_json::from_value(settings.clone()).ok()?;
    let port = config.expand().port;
    (!port.is_empty()).then_some(port)
}

/// `settings` for a reopen: its `port` replaced (a reopen may follow a renamed
/// port), and marked as a reopen after a drop, so the backend flushes the
/// reopened port's output queue before the first write (#7509).
fn with_port(mut settings: Value, port: &str) -> Value {
    if let Some(map) = settings.as_object_mut() {
        map.insert("port".to_string(), Value::String(port.to_string()));
    }
    mark_reopen_after_drop(&mut settings);
    settings
}

/// A serial backend that reopens its port in place after it drops (see the
/// module docs).
pub(crate) struct SerialReopen {
    factory: ConnectionFactory,
    probe: Arc<dyn SerialPortProbe>,
    policy: BackoffConfig,
    jitter: Option<JitterFn>,
    /// Metadata only (type id, schema, capabilities); never connected.
    meta: Box<dyn ConnectionType>,
    /// The open backend; `None` while the port is down.
    inner: Arc<Mutex<Option<Box<dyn ConnectionType>>>>,
    output_tx: Option<OutputSender>,
    output_rx: Mutex<Option<OutputReceiver>>,
    status_tx: Arc<watch::Sender<Option<ReopenStatus>>>,
    /// Why the session ended on its own: the device is gone (#5783).
    end_cause: EndCauseSlot,
    cancel: CancellationToken,
    task: Option<JoinHandle<()>>,
}

impl SerialReopen {
    /// A wrapper that opens its backends with `factory`, checks ports with
    /// `probe` and retries on the shared terminal reconnect policy.
    pub(crate) fn new(factory: ConnectionFactory, probe: Arc<dyn SerialPortProbe>) -> Self {
        Self::with_policy(
            factory,
            probe,
            policy_for(ReconnectKind::Terminal),
            Box::new(system_jitter),
        )
    }

    /// [`new`](Self::new) with an explicit policy and jitter source.
    pub(crate) fn with_policy(
        factory: ConnectionFactory,
        probe: Arc<dyn SerialPortProbe>,
        policy: BackoffConfig,
        jitter: JitterFn,
    ) -> Self {
        let meta = factory();
        let (output_tx, output_rx) = mpsc::channel(OUTPUT_CHANNEL_CAPACITY);
        let (status_tx, _) = watch::channel(None);
        Self {
            factory,
            probe,
            policy,
            jitter: Some(jitter),
            meta,
            inner: Arc::new(Mutex::new(None)),
            output_tx: Some(output_tx),
            output_rx: Mutex::new(Some(output_rx)),
            status_tx: Arc::new(status_tx),
            end_cause: EndCauseSlot::new(),
            cancel: CancellationToken::new(),
            task: None,
        }
    }

    /// The session's reconnect steps.
    pub(crate) fn status_watch(&self) -> ReopenStatusRx {
        self.status_tx.subscribe()
    }

    fn lock_inner(&self) -> std::sync::MutexGuard<'_, Option<Box<dyn ConnectionType>>> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }
}

impl Drop for SerialReopen {
    fn drop(&mut self) {
        self.cancel.cancel();
        if let Some(task) = self.task.take() {
            task.abort();
        }
    }
}

#[async_trait::async_trait]
impl ConnectionType for SerialReopen {
    fn type_id(&self) -> &str {
        self.meta.type_id()
    }

    fn display_name(&self) -> &str {
        self.meta.display_name()
    }

    fn settings_schema(&self) -> SettingsSchema {
        self.meta.settings_schema()
    }

    fn capabilities(&self) -> Capabilities {
        self.meta.capabilities()
    }

    async fn connect(&mut self, settings: Value) -> Result<(), SessionError> {
        let Some(output_tx) = self.output_tx.take() else {
            return Err(SessionError::AlreadyExists("Already connected".to_string()));
        };
        let mut conn = (self.factory)();
        if let Err(e) = conn.connect(settings.clone()).await {
            self.output_tx = Some(output_tx);
            return Err(e);
        }
        let rx = conn.subscribe_output();
        let configured = configured_port(&settings);
        // The device that is open now; a reopen must find the same one.
        let remembered = configured.as_deref().and_then(|p| self.probe.identity(p));
        *self.lock_inner() = Some(conn);

        let supervisor = Supervisor {
            factory: Arc::clone(&self.factory),
            probe: Arc::clone(&self.probe),
            policy: self.policy,
            jitter: self
                .jitter
                .take()
                .unwrap_or_else(|| Box::new(system_jitter)),
            inner: Arc::clone(&self.inner),
            output_tx,
            status_tx: Arc::clone(&self.status_tx),
            end_cause: self.end_cause.clone(),
            cancel: self.cancel.clone(),
            settings,
            configured,
            remembered,
            seq: 0,
        };
        // In the session's span, so the reopen's log lines carry the session.
        self.task = Some(tokio::spawn(
            supervisor.run(rx).instrument(tracing::Span::current()),
        ));
        Ok(())
    }

    async fn disconnect(&mut self) -> Result<(), SessionError> {
        self.cancel.cancel();
        if let Some(task) = self.task.take() {
            let _ = task.await;
        }
        let conn = self.lock_inner().take();
        match conn {
            Some(mut conn) => conn.disconnect().await,
            None => Ok(()),
        }
    }

    fn is_connected(&self) -> bool {
        self.lock_inner().as_ref().is_some_and(|c| c.is_connected())
    }

    fn interrupt_io(&self) {
        if let Some(conn) = self.lock_inner().as_ref() {
            conn.interrupt_io();
        }
    }

    fn write(&self, data: &[u8]) -> Result<(), SessionError> {
        match self.lock_inner().as_ref() {
            Some(conn) => conn.write(data),
            // The port is down and being reopened: the input has nowhere to go.
            None => Err(SessionError::NotRunning(
                "Serial port is reconnecting".to_string(),
            )),
        }
    }

    fn resize(&self, cols: u16, rows: u16) -> Result<(), SessionError> {
        match self.lock_inner().as_ref() {
            Some(conn) => conn.resize(cols, rows),
            None => Ok(()),
        }
    }

    fn subscribe_output(&self) -> OutputReceiver {
        let taken = self
            .output_rx
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        taken.unwrap_or_else(|| {
            // Only one subscriber: a second one gets a closed channel.
            let (_tx, rx) = mpsc::channel(1);
            rx
        })
    }

    fn monitoring(&self) -> Option<&dyn MonitoringProvider> {
        None
    }

    fn file_browser(&self) -> Option<&dyn FileBrowser> {
        None
    }

    /// The line control of the port that is open now (#6761); `None` while
    /// the port is down and being reopened. A reopened port starts with DTR
    /// and RTS raised, as the OS opens it.
    fn serial_line_control(&self) -> Option<Arc<SerialLineControl>> {
        self.lock_inner()
            .as_ref()
            .and_then(|conn| conn.serial_line_control())
    }

    /// The ModemManager advisory of the port that is open now (#7497); `None`
    /// while the port is down and being reopened.
    fn serial_advisory(&self) -> Option<SerialPortAdvisory> {
        self.lock_inner()
            .as_ref()
            .and_then(|conn| conn.serial_advisory())
    }

    /// [`SessionEndCause::DeviceGone`] once the port dropped for good (#5783):
    /// the reopen gave up, or there was no port to reopen. `None` while the
    /// session runs or reopens, and after a deliberate stop.
    fn end_cause(&self) -> Option<SessionEndCause> {
        if self.cancel.is_cancelled() {
            return None;
        }
        self.end_cause.get()
    }
}

/// The task that forwards the open port's output and runs the reopen loop
/// after a drop.
struct Supervisor {
    factory: ConnectionFactory,
    probe: Arc<dyn SerialPortProbe>,
    policy: BackoffConfig,
    jitter: JitterFn,
    inner: Arc<Mutex<Option<Box<dyn ConnectionType>>>>,
    output_tx: OutputSender,
    status_tx: Arc<watch::Sender<Option<ReopenStatus>>>,
    end_cause: EndCauseSlot,
    cancel: CancellationToken,
    settings: Value,
    configured: Option<String>,
    remembered: Option<SerialDeviceIdentity>,
    seq: u64,
}

impl Supervisor {
    async fn run(mut self, mut rx: OutputReceiver) {
        loop {
            if !self.forward(&mut rx).await {
                return;
            }
            // The port dropped: release the dead backend.
            let dead = self.inner.lock().unwrap_or_else(|e| e.into_inner()).take();
            if let Some(mut dead) = dead {
                let _ = dead.disconnect().await;
            }
            let Some(configured) = self.configured.clone() else {
                // Nothing to reopen: the device is gone for good.
                self.end_cause.record(SessionEndCause::DeviceGone);
                return;
            };
            match self.reopen(&configured).await {
                Some((conn, next_rx)) => {
                    *self.inner.lock().unwrap_or_else(|e| e.into_inner()) = Some(conn);
                    rx = next_rx;
                }
                // Gave up or stopped: dropping `output_tx` ends the session.
                // A give-up says why before the output closes (#5783).
                None => {
                    if !self.cancel.is_cancelled() {
                        self.end_cause.record(SessionEndCause::DeviceGone);
                    }
                    return;
                }
            }
        }
    }

    /// Forward output until the port's channel closes (`true`) or the session
    /// is stopped / its reader is gone (`false`).
    async fn forward(&self, rx: &mut OutputReceiver) -> bool {
        loop {
            let chunk = tokio::select! {
                biased;
                _ = self.cancel.cancelled() => return false,
                chunk = rx.recv() => chunk,
            };
            let Some(chunk) = chunk else {
                return true;
            };
            tokio::select! {
                biased;
                _ = self.cancel.cancelled() => return false,
                sent = self.output_tx.send(chunk) => {
                    if sent.is_err() {
                        return false;
                    }
                }
            }
        }
    }

    fn publish(&mut self, status: SessionReconnectStatus) {
        self.seq += 1;
        self.status_tx.send_replace(Some(ReopenStatus {
            seq: self.seq,
            status,
        }));
    }

    /// Wait for the configured device to come back (#7111), checking every
    /// [`DEVICE_PRESENCE_POLL_MS`]. The wait counts no attempt and never gives
    /// up; it publishes a `waiting` step with `waiting_for_device` (`attempt`
    /// is `counted`, the real attempts so far) and a new one whenever the
    /// reason changes, e.g. a different device appears on the name. `Some`
    /// carries the port to open once the device is back; `None` means the
    /// session was stopped.
    async fn wait_for_device(
        &mut self,
        configured: &str,
        counted: i64,
        mut resolution: ReconnectPortResolution,
    ) -> Option<String> {
        let poll = Duration::from_millis(DEVICE_PRESENCE_POLL_MS);
        let mut published: Option<String> = None;
        loop {
            if let ReconnectPortResolution::Reopen { port } = resolution {
                return Some(port);
            }
            let reason = resolution
                .waiting_reason(configured)
                .unwrap_or_else(|| format!("Serial port {configured} is not available."));
            if published.as_deref() != Some(reason.as_str()) {
                self.publish(SessionReconnectStatus::Waiting {
                    attempt: counted,
                    delay_ms: 0,
                    reason: Some(reason.clone()),
                    waiting_for_device: Some(configured.to_string()),
                });
                published = Some(reason);
            }
            tokio::select! {
                biased;
                _ = self.cancel.cancelled() => return None,
                _ = tokio::time::sleep(poll) => {}
            }
            resolution = resolve_reconnect_port(configured, self.remembered.as_ref(), &*self.probe);
        }
    }

    /// Run one reconnect loop. `Some` carries the reopened backend and its
    /// output; `None` means the loop gave up or the session was stopped.
    async fn reopen(
        &mut self,
        configured: &str,
    ) -> Option<(Box<dyn ConnectionType>, OutputReceiver)> {
        info!(
            port = configured,
            "Serial port dropped; reopening it in place"
        );
        let policy = self.policy;
        let mut state = reconnect_reducer(
            &INITIAL_RECONNECT_STATE,
            ReconnectEvent::Drop,
            &policy,
            &mut *self.jitter,
        );
        let mut reason = format!("Serial port {configured} disconnected.");
        loop {
            self.publish(SessionReconnectStatus::Waiting {
                attempt: state.attempt,
                delay_ms: state.delay_ms,
                reason: Some(reason.clone()),
                waiting_for_device: None,
            });
            let delay = Duration::from_millis(u64::try_from(state.delay_ms).unwrap_or(0));
            tokio::select! {
                biased;
                _ = self.cancel.cancelled() => return None,
                _ = tokio::time::sleep(delay) => {}
            }
            // The device must be there before anything is opened. While it is
            // not, wait for it; the wait counts no attempt (#7111).
            let port =
                match resolve_reconnect_port(configured, self.remembered.as_ref(), &*self.probe) {
                    ReconnectPortResolution::Reopen { port } => port,
                    other => {
                        self.wait_for_device(configured, state.attempt, other)
                            .await?
                    }
                };
            state = reconnect_reducer(&state, ReconnectEvent::Attempt, &policy, &mut *self.jitter);
            self.publish(SessionReconnectStatus::Connecting {
                attempt: state.attempt,
                reason: Some(reason.clone()),
            });

            let mut conn = (self.factory)();
            match conn.connect(with_port(self.settings.clone(), &port)).await {
                Ok(()) => {
                    if self.cancel.is_cancelled() {
                        let _ = conn.disconnect().await;
                        return None;
                    }
                    info!(port = %port, "Serial port reopened");
                    let rx = conn.subscribe_output();
                    // ModemManager may take the first bytes of the reopened
                    // port (#7497): the desktop says so on the tab.
                    self.publish(SessionReconnectStatus::Reconnected {
                        serial_advisory: conn.serial_advisory(),
                    });
                    return Some((conn, rx));
                }
                Err(e) => {
                    // A real open error on a present port: it counts.
                    reason = format!("Serial port {port} could not be opened: {e}");
                }
            }

            state = reconnect_reducer(&state, ReconnectEvent::Failure, &policy, &mut *self.jitter);
            if state.phase == ReconnectPhase::Gaveup {
                warn!(
                    port = configured,
                    "Serial port could not be reopened; giving up"
                );
                self.publish(SessionReconnectStatus::GaveUp {
                    reason: Some(reason),
                });
                return None;
            }
        }
    }
}

#[cfg(test)]
mod tests;
