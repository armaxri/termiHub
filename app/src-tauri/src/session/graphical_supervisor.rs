//! Per-session supervisor for graphical remote-desktop sessions (#3364).
//!
//! The supervisor owns one graphical session's pumps (frame, cursor, remote
//! clipboard and — for RDP — cert-prompt) and drives the unified auto-reconnect engine
//! ([`reconnect_reducer`]) when the stream drops unexpectedly. It is the
//! graphical twin of the tunnel/agent reconnect loops: the same canonical
//! reducer and [`BackoffConfig`] schedule, not a second engine.
//!
//! # Lifecycle of a drop
//!
//! ```text
//! Active ──drop──▶ Reconnecting(n) ──backoff──▶ re-dial ──first frame──▶ Active
//!                        ▲                         │
//!                        └──── failure (budget) ◀──┘
//!                                    │ budget spent
//!                                    ▼
//!                              Disconnected (manual reconnect prompt)
//! ```
//!
//! - **Auto-Reconnect on** ([`auto_reconnect_enabled`], default on): the drop
//!   arms the backoff schedule ([`GRAPHICAL_BACKOFF`], the shared reconnect
//!   policy: 1 s doubling to 30 s with bounded jitter, at most
//!   [`MAX_RECONNECT_ATTEMPTS`] attempts). Each attempt re-dials a fresh backend
//!   instance with the session's original settings, swaps it into the shared
//!   connection slot (so input/resize/clipboard commands reach it), re-attaches
//!   the pumps and re-sends the last requested size.
//! - **An attempt succeeds only once the new stream paints a frame.** A re-dial
//!   whose `connect` returns but whose stream closes before any frame (RDP
//!   negotiates asynchronously in its sidecar, so an unreachable host looks like
//!   this) counts as a *failed* attempt. Otherwise such a flapping server would
//!   reset the budget on every dial and loop forever.
//! - **Auto-Reconnect off / budget spent**: rest in `Disconnected` (the manual
//!   reconnect prompt), as before.
//! - **One budget.** The canonical engine is the only reconnect authority
//!   (#4321): [`SessionStateMachine`] has no attempt cap of its own and only
//!   records the attempt the engine entered, for the emitted state.
//!
//! # Non-retryable ends (never auto-reconnect)
//!
//! - **User disconnect / Cancel** — the manager aborts this task, which also
//!   aborts the side pumps (they live in a [`JoinSet`]) and any in-flight
//!   backoff sleep or re-dial.
//! - **Authentication rejected** on a re-dial ([`SessionError::AuthFailed`]) →
//!   `AuthFailed`; an invalid configuration → `ConnectFailed`. The same
//!   settings can never succeed.
//! - **Authentication rejected after `connect()` returned** (#3390). The RDP
//!   sidecar negotiates asynchronously, so a rejected credential surfaces only
//!   as the stream closing — with the typed reason on
//!   [`GraphicalBackend::fatal_error`](termihub_core::connection::GraphicalBackend::fatal_error).
//!   A [`SessionError::AuthFailed`] there rests in `AuthFailed` on the first
//!   connect and on every re-dial alike, never consuming a retry.
//! - **First connect failed asynchronously** (#3390): when the initial
//!   generation ends before painting and the backend reports any other typed
//!   failure, the session rests in `ConnectFailed` — the same outcome a
//!   synchronous `connect()` error gets. (On a *re-dial* such a failure is an
//!   ordinary failed attempt, so an unreachable host is still retried.)
//! - **Server protocol error** (#3479): the backend reports
//!   [`SessionError::ProtocolError`] on `fatal_error` when the server sent data
//!   the client cannot handle (a malformed message, an unsupported encoding or
//!   pixel format, undecodable image data) or its protocol driver panicked. The
//!   session rests in `Disconnected` **with that reason as the message** and no
//!   retry — on the first connect, mid-session and on a re-dial alike. A
//!   re-dial would meet the same server behaviour, so even one automatic retry
//!   only delays the explanation; the user can still reconnect manually.
//!   Transport drops (no typed reason) keep the normal retry budget.
//! - **Hostile frame stream**: when the [`FrameGuard`] aborts the
//!   pump after persistently invalid frames, the session is treated as
//!   **terminal** — `Disconnected` with [`REJECTED_FRAMES_MESSAGE`] and no
//!   retry. Re-dialling the same server would most likely replay the same
//!   hostile stream in a loop; the user can still reconnect manually.
//! - **A decision only the user can make** (#6756): a failure whose typed
//!   kind [awaits the user](termihub_core::errors::ConnectFailureKind::awaits_user_decision)
//!   — a certificate rejected in the trust prompt (`host_key_untrusted`), or a
//!   server asking for input nobody typed (`interaction_required`) — rests in
//!   `ConnectFailed` with its code, on the first connect and on a re-dial
//!   alike, whether `connect()` returned it or the backend reported it later.
//!   The frontend shows the Review certificate screen, as for a rejected SSH
//!   host key (#5185); a re-dial would only re-open the same decision.
//! - **Server ended the session on purpose** (#4321): the backend reports
//!   [`SessionError::ServerClosed`] on `fatal_error` — an RDP remote logoff, an
//!   administrator disconnect or any other graceful server-side end. The session
//!   rests in `ServerClosed` ("Session ended by the server", with a manual
//!   Reconnect) and is never re-dialled, on the first connect, mid-session and on
//!   a re-dial alike. VNC has no protocol-level "session ended" signal — its
//!   server just closes the socket — so a VNC close stays an ordinary drop.
//! - **Evicted** does not exist for graphical sessions: they have no
//!   daemon-side single-attach ownership, so there is nothing that can evict
//!   them. Should one ever be added it must join the list above.
//!
//! [`FrameGuard`]: crate::session::frame_guard::FrameGuard

use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use tokio::sync::{Mutex, Notify};
use tokio::task::JoinSet;
use tracing::{debug, info, warn};

use termihub_core::connection::{
    CertPromptReceiver, ClipboardTextReceiver, ConnectionType, ConnectionTypeRegistry,
    CursorReceiver, FrameReceiver, GraphicalState, SessionStateMachine, MAX_RECONNECT_ATTEMPTS,
};
use termihub_core::errors::SessionError;
use termihub_core::reconnect_backoff::{
    policy_for, reconnect_reducer, BackoffConfig, ReconnectEvent, ReconnectKind, ReconnectPhase,
    ReconnectState, INITIAL_RECONNECT_STATE,
};

use crate::session::frame_guard::REJECTED_FRAMES_MESSAGE;
use crate::session::graphical_held_input::{deliver_releases, lock_held, SharedHeldInput};
use crate::session::graphical_manager::{
    cert_pump, clipboard_pump, cursor_pump, emit_coded_state, emit_reconnecting, failure_code,
    failure_message, frame_pump, Activation, GraphicalEventSink, LastClipboard, OnReactivated,
    PendingCert,
};
use crate::session::rdp_trust_store::RdpTrustStore;
use crate::utils::errors::IpcErrorCode;

#[cfg(doc)]
use termihub_core::connection::auto_reconnect_enabled;

/// Graphical auto-reconnect policy on the canonical engine (#3364) — the
/// shared `RECONNECT_POLICY` (#3730): a 1 s first retry doubling to a
/// 30 s ceiling, at most [`MAX_RECONNECT_ATTEMPTS`] (10) attempts, with bounded
/// jitter. The same schedule terminal tabs, tunnels, the agent transport and
/// monitoring follow. (Before #3730 graphical sessions gave up after 3
/// jitterless attempts.)
pub(crate) const GRAPHICAL_BACKOFF: BackoffConfig = policy_for(ReconnectKind::Graphical);

// The attempt counter the frontend renders ("Attempt n of N") must match the
// budget the engine actually enforces.
const _: () = assert!(GRAPHICAL_BACKOFF.max_attempts == MAX_RECONNECT_ATTEMPTS as i64);

/// Upper bound on one re-dial, so a black-holed host cannot pin an attempt
/// (and the "Attempt n of N" overlay) indefinitely.
pub(crate) const RECONNECT_DIAL_TIMEOUT: Duration = Duration::from_secs(30);

/// A resolution the tab asked for: pixels plus the client's display scale in
/// percent (#6928), which an RDP server uses to scale its UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct RequestedSize {
    pub(crate) width: u16,
    pub(crate) height: u16,
    pub(crate) scale_percent: Option<u32>,
}

/// The size most recently requested for a session, re-sent to the backend
/// after a reconnect so the remote matches the canvas again.
pub(crate) type LastSize = Arc<StdMutex<Option<RequestedSize>>>;

/// The receivers of one connected backend instance ("generation").
pub(crate) struct Generation {
    pub(crate) frames: FrameReceiver,
    pub(crate) cursor: CursorReceiver,
    pub(crate) cert: Option<CertPromptReceiver>,
    /// Server-originated clipboard text (#4836), when the backend has a text
    /// clipboard.
    pub(crate) clipboard: Option<ClipboardTextReceiver>,
}

impl Generation {
    /// Subscribe to a freshly connected backend's framebuffer surface.
    pub(crate) fn subscribe(connection: &dyn ConnectionType) -> Result<Self, String> {
        let backend = connection.graphical().ok_or_else(|| {
            "connected graphical backend did not expose a framebuffer surface".to_string()
        })?;
        Ok(Self {
            frames: backend.subscribe_frames(),
            cursor: backend.subscribe_cursor(),
            cert: backend.subscribe_cert_prompts(),
            clipboard: backend.subscribe_clipboard(),
        })
    }
}

/// How a generation's frame stream ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct PumpEnd {
    /// The [`FrameGuard`](crate::session::frame_guard::FrameGuard) cut off a
    /// persistently hostile stream.
    pub(crate) aborted: bool,
    /// At least one frame reached the frontend.
    pub(crate) painted: bool,
}

/// Why a re-dial failed.
enum DialError {
    /// Worth another attempt (transport error, timeout): why it failed and
    /// its typed code, shown while the loop waits for the next (#9388).
    Retryable(String, Option<IpcErrorCode>),
    /// Never retry: rest in this state with this message and typed code.
    Terminal(GraphicalState, String, Option<IpcErrorCode>),
}

/// Drives one graphical session's pumps and its auto-reconnect loop.
pub(crate) struct Supervisor<S: GraphicalEventSink> {
    pub(crate) session_id: String,
    pub(crate) type_id: String,
    /// Keys the RDP certificate trust store for the cert pump, with `port`.
    pub(crate) host: String,
    /// The port the connection dials; keys the trust store with `host`
    /// (#10137).
    pub(crate) port: u16,
    /// The original connect settings — `Some` only when Auto-Reconnect is on,
    /// so a session that will never re-dial does not retain its credentials.
    pub(crate) redial_settings: Option<serde_json::Value>,
    pub(crate) registry: Arc<ConnectionTypeRegistry>,
    pub(crate) connection: Arc<Mutex<Box<dyn ConnectionType>>>,
    pub(crate) state: Arc<Mutex<SessionStateMachine>>,
    pub(crate) last_size: LastSize,
    pub(crate) trust_store: Arc<RdpTrustStore>,
    pub(crate) pending_cert: PendingCert,
    /// The session's clipboard push state (#4836) — `Some` only when the
    /// connection's Clipboard Sync is on, so a session with it off never pushes
    /// a remote copy to the frontend.
    pub(crate) clipboard_push: Option<LastClipboard>,
    /// Held keys / buttons (#3402), released on the fresh connection after a
    /// re-dial so nothing stays stuck across the reconnect.
    pub(crate) held: SharedHeldInput,
    /// The agent port forward's last open failure when the session is routed
    /// through an agent (#3241): a re-dial that failed because the tunnel could
    /// not open reports that reason instead of the backend's bare EOF.
    pub(crate) forward_error: Option<crate::session::agent_port_forward::ForwardErrorSlot>,
    /// Backoff jitter source: [`system_jitter`](termihub_core::reconnect_backoff::system_jitter)
    /// in production, a constant under the paused-time tests.
    pub(crate) jitter: fn() -> f64,
    /// Run when a reconnected generation lifts the session back to `Active`
    /// (#4230), so waiting side-channel transfers can resume.
    pub(crate) on_reactivated: Option<OnReactivated>,
    /// Why the host gave up on a session that was never established (#6062).
    pub(crate) establish_failure: crate::session::graphical_manager::EstablishFailure,
    /// Ends a backoff wait at once (#9388): the tab's Retry now.
    pub(crate) retry_now: Arc<Notify>,
    pub(crate) sink: S,
}

impl<S: GraphicalEventSink> Supervisor<S> {
    /// Run the session until it ends for good: pump `first`, and after each
    /// unexpected drop either reconnect (and pump the new generation) or rest
    /// in a terminal / manual-prompt state.
    pub(crate) async fn run(self, first: Generation) {
        let mut jitter = self.jitter;
        let mut engine = INITIAL_RECONNECT_STATE;
        let mut generation = first;
        let mut retrying = false;
        loop {
            let end = self.run_generation(generation, retrying).await;
            if !retrying && !self.ever_established().await {
                // It never got in (#6062): a connect failure, never a dropped session.
                let (state, message, code) = self.never_established(end).await;
                warn!(session_id = %self.session_id, ?state, %message, "graphical session ended before it was established");
                self.rest_coded(state, Some(message), code).await;
                return;
            }
            if let Some((state, message, code)) = self.fatal_rest(end, retrying).await {
                warn!(session_id = %self.session_id, ?state, %message, "graphical session ended with a typed failure; not auto-reconnecting");
                self.rest_coded(state, Some(message), code).await;
                return;
            }
            if end.aborted {
                warn!(session_id = %self.session_id, "hostile frame stream; not auto-reconnecting");
                self.rest(
                    GraphicalState::Disconnected,
                    Some(REJECTED_FRAMES_MESSAGE.into()),
                )
                .await;
                return;
            }
            if self.redial_settings.is_none() {
                self.rest(GraphicalState::Disconnected, None).await;
                return;
            }
            // A reconnected stream that painted proved its attempt; one that
            // closed before any frame is a failed attempt, not a fresh drop.
            let failed_attempt = retrying && !end.painted;
            let last_error = if failed_attempt {
                Some(self.closed_before_paint_reason().await)
            } else {
                None
            };
            let event = if failed_attempt {
                ReconnectEvent::Failure
            } else {
                if retrying {
                    engine = self.step(&engine, ReconnectEvent::Success, &mut jitter);
                }
                ReconnectEvent::Drop
            };
            engine = self.step(&engine, event, &mut jitter);
            match self.reconnect(engine, last_error).await {
                Some((next, state)) => {
                    generation = next;
                    engine = state;
                    retrying = true;
                }
                None => return,
            }
        }
    }

    /// Whether the generation that just ended carries a typed, non-retryable
    /// failure (#3390): the resting state and message, or `None` to fall through
    /// to the ordinary drop / reconnect handling.
    ///
    /// - [`SessionError::AuthFailed`] always rests in `AuthFailed`.
    /// - [`SessionError::ProtocolError`] always rests in `Disconnected` with its
    ///   reason (#3479): the server would replay the same data on a re-dial.
    /// - [`SessionError::ServerClosed`] always rests in `ServerClosed` with the
    ///   server's reason (#4321): the server ended the session on purpose, and a
    ///   re-dial would log the user straight back in.
    /// - A failure that [awaits the user](termihub_core::errors::ConnectFailureKind::awaits_user_decision)
    ///   always rests in `ConnectFailed` with its code (#6756): a rejected
    ///   certificate ends auto-reconnect on the Review certificate screen.
    /// - Any other typed failure rests in `ConnectFailed` only for the first
    ///   generation that never painted — the asynchronous twin of a failed
    ///   initial `connect()`.
    ///
    /// The resting failure carries its typed [`IpcErrorCode`] (#5380) — e.g.
    /// `refused` for a closed RDP port — so the frontend shows the same heading
    /// a terminal tab does, with the message as the detail.
    async fn fatal_rest(
        &self,
        end: PumpEnd,
        retrying: bool,
    ) -> Option<(GraphicalState, String, Option<IpcErrorCode>)> {
        let fatal = {
            let slot = self.connection.lock().await;
            slot.graphical().and_then(|backend| backend.fatal_error())
        }?;
        let code = failure_code(&fatal);
        match fatal {
            ref e if e.is_auth_failed() => {
                Some((GraphicalState::AuthFailed, fatal.to_string(), code))
            }
            SessionError::ProtocolError(reason) => {
                Some((GraphicalState::Disconnected, reason, None))
            }
            SessionError::ServerClosed(reason) => {
                Some((GraphicalState::ServerClosed, reason, None))
            }
            other if awaits_user_decision(&other) => {
                Some((GraphicalState::ConnectFailed, failure_message(&other), code))
            }
            other if !retrying && !end.painted && !end.aborted => {
                Some((GraphicalState::ConnectFailed, failure_message(&other), code))
            }
            _ => None,
        }
    }

    /// Whether the session was ever `Active` (#6062).
    async fn ever_established(&self) -> bool {
        !matches!(
            self.state.lock().await.state(),
            GraphicalState::Connecting | GraphicalState::Authenticating
        )
    }

    /// The resting failure of a session that ended before it was established
    /// (#6062): the host's own reason (it timed out), else the backend's typed one,
    /// else that the helper ended.
    async fn never_established(
        &self,
        end: PumpEnd,
    ) -> (GraphicalState, String, Option<IpcErrorCode>) {
        let given_up = self
            .establish_failure
            .lock()
            .ok()
            .and_then(|mut slot| slot.take());
        if let Some((message, code)) = given_up {
            return (GraphicalState::ConnectFailed, message, code);
        }
        if let Some(rest) = self.fatal_rest(end, false).await {
            return rest;
        }
        let message = self.explain(
            "The remote desktop helper ended before the session was established. \
             Retry, or check the connection's host and credentials."
                .to_string(),
        );
        (GraphicalState::ConnectFailed, message, None)
    }

    /// One transition of the canonical reconnect engine.
    fn step(
        &self,
        state: &ReconnectState,
        event: ReconnectEvent,
        rand: &mut dyn FnMut() -> f64,
    ) -> ReconnectState {
        reconnect_reducer(state, event, &GRAPHICAL_BACKOFF, rand)
    }

    /// Pump one generation until its frame stream ends. The cursor and cert
    /// pumps live in a [`JoinSet`], so they are aborted with the generation —
    /// and with this task, when a user disconnect aborts it.
    async fn run_generation(&self, generation: Generation, reconnecting: bool) -> PumpEnd {
        let mut side = JoinSet::new();
        side.spawn(cursor_pump(
            self.session_id.clone(),
            generation.cursor,
            self.sink.clone(),
        ));
        if let Some(cert) = generation.cert {
            side.spawn(cert_pump(
                self.session_id.clone(),
                self.host.clone(),
                self.port,
                cert,
                self.sink.clone(),
                self.connection.clone(),
                self.trust_store.clone(),
                self.pending_cert.clone(),
            ));
        }
        if let (Some(changes), Some(last)) = (generation.clipboard, &self.clipboard_push) {
            side.spawn(clipboard_pump(
                self.session_id.clone(),
                changes,
                last.clone(),
                self.sink.clone(),
            ));
        }
        let activate = reconnecting.then(|| Activation {
            state: self.state.clone(),
            on_active: self.on_reactivated.clone(),
        });
        let end = frame_pump(
            self.session_id.clone(),
            generation.frames,
            self.sink.clone(),
            activate,
        )
        .await;
        side.abort_all();
        end
    }

    /// Why a re-dial whose stream closed before its first frame failed: the
    /// backend's typed reason when it gave one, else the tunnel's, else that
    /// it closed (#9388).
    async fn closed_before_paint_reason(&self) -> (String, Option<IpcErrorCode>) {
        let fatal = {
            let slot = self.connection.lock().await;
            slot.graphical().and_then(|backend| backend.fatal_error())
        };
        match fatal {
            Some(e) => (failure_message(&e), failure_code(&e)),
            None => (
                self.explain("The connection closed before the remote desktop appeared.".into()),
                None,
            ),
        }
    }

    /// Walk the backoff schedule from `engine` (which a drop or failure just
    /// armed), re-dialling until one attempt connects. `last_error` is why the
    /// attempt that armed it failed, if one did. Returns the new generation
    /// plus the engine state to resolve once it paints, or `None` when the
    /// session came to rest (budget spent, terminal error, closed).
    ///
    /// Each backoff wait ends early on [`retry_now`](Self::retry_now) (#9388).
    async fn reconnect(
        &self,
        mut engine: ReconnectState,
        mut last_error: Option<(String, Option<IpcErrorCode>)>,
    ) -> Option<(Generation, ReconnectState)> {
        let mut jitter = self.jitter;
        while engine.phase == ReconnectPhase::Waiting {
            let delay = Duration::from_millis(engine.delay_ms.max(0) as u64);
            engine = self.step(&engine, ReconnectEvent::Attempt, &mut jitter);
            if !self
                .begin_attempt(engine.attempt, delay, last_error.clone())
                .await
            {
                return None;
            }
            tokio::select! {
                () = tokio::time::sleep(delay) => {}
                () = self.retry_now.notified() => {
                    debug!(session_id = %self.session_id, attempt = engine.attempt, "graphical re-dial brought forward by Retry now");
                }
            }
            match self.dial().await {
                Ok(generation) => {
                    info!(session_id = %self.session_id, attempt = engine.attempt, "graphical re-dial connected");
                    return Some((generation, engine));
                }
                Err(DialError::Terminal(state, message, code)) => {
                    warn!(session_id = %self.session_id, %message, "graphical re-dial hit a non-retryable error");
                    self.rest_coded(state, Some(message), code).await;
                    return None;
                }
                Err(DialError::Retryable(message, code)) => {
                    debug!(session_id = %self.session_id, attempt = engine.attempt, %message, "graphical re-dial failed");
                    last_error = Some((message, code));
                    engine = self.step(&engine, ReconnectEvent::Failure, &mut jitter);
                }
            }
        }
        // The last attempt's typed code rides along (#9886), so the gave-up
        // screen names the cause and offers its next steps.
        let (message, code) = match last_error {
            Some((err, code)) => (
                format!("Reconnect failed after {} attempts: {err}", engine.attempt),
                code,
            ),
            None => (
                format!("Reconnect failed after {} attempts", engine.attempt),
                None,
            ),
        };
        self.rest_coded(GraphicalState::Disconnected, Some(message), code)
            .await;
        None
    }

    /// Enter `Reconnecting` for the engine's `attempt` and tell the frontend
    /// when it re-dials and why the previous attempt failed (#9388).
    /// Returns `false` when the user closed the session meanwhile — a Stop is
    /// never overridden by Auto-Reconnect.
    async fn begin_attempt(
        &self,
        attempt: i64,
        delay: Duration,
        last_error: Option<(String, Option<IpcErrorCode>)>,
    ) -> bool {
        let mut sm = self.state.lock().await;
        let attempt = u32::try_from(attempt).unwrap_or(u32::MAX);
        if sm.enter_reconnecting(attempt) != GraphicalState::Reconnecting {
            return false;
        }
        emit_reconnecting(&self.sink, &self.session_id, attempt, delay, last_error);
        true
    }

    /// Settle the session in a resting state (no retry running).
    /// A rejected credential is always the typed `auth_failed` (#5380).
    async fn rest(&self, target: GraphicalState, message: Option<String>) {
        let code = (target == GraphicalState::AuthFailed).then_some(IpcErrorCode::AuthFailed);
        self.rest_coded(target, message, code).await;
    }

    /// [`rest`](Self::rest) with the failure's typed [`IpcErrorCode`] (#5380).
    async fn rest_coded(
        &self,
        target: GraphicalState,
        message: Option<String>,
        code: Option<IpcErrorCode>,
    ) {
        let mut sm = self.state.lock().await;
        if sm.state() == GraphicalState::Closed {
            return;
        }
        let state = match target {
            GraphicalState::AuthFailed => sm.auth_failed(),
            GraphicalState::ConnectFailed => sm.connect_failed(),
            GraphicalState::ServerClosed => sm.server_closed(),
            _ => sm.disconnected(),
        };
        emit_coded_state(
            &self.sink,
            &self.session_id,
            state,
            sm.reconnect_attempt(),
            message,
            code,
        );
    }

    /// The tunnel failure behind a failed re-dial, if any, else `message`.
    fn explain(&self, message: String) -> String {
        self.forward_error
            .as_ref()
            .and_then(|slot| slot.lock().ok().and_then(|g| g.clone()))
            .unwrap_or(message)
    }

    /// Re-dial a fresh backend instance with the original settings, swap it
    /// into the shared connection slot, retire the dead one, and re-send the
    /// last requested size.
    async fn dial(&self) -> Result<Generation, DialError> {
        let Some(settings) = self.redial_settings.clone() else {
            return Err(DialError::Terminal(
                GraphicalState::Disconnected,
                "auto-reconnect is off".to_string(),
                None,
            ));
        };
        let mut fresh = self
            .registry
            .create(&self.type_id)
            .map_err(|e| DialError::Terminal(GraphicalState::ConnectFailed, e.to_string(), None))?;
        match tokio::time::timeout(RECONNECT_DIAL_TIMEOUT, fresh.connect(settings)).await {
            Err(_) => {
                return Err(DialError::Retryable(
                    format!(
                        "connect timed out after {}s",
                        RECONNECT_DIAL_TIMEOUT.as_secs()
                    ),
                    Some(IpcErrorCode::Timeout),
                ))
            }
            Ok(Err(e)) if e.is_auth_failed() => {
                return Err(DialError::Terminal(
                    GraphicalState::AuthFailed,
                    e.to_string(),
                    Some(IpcErrorCode::AuthFailed),
                ))
            }
            Ok(Err(e @ SessionError::InvalidConfig(_))) => {
                return Err(DialError::Terminal(
                    GraphicalState::ConnectFailed,
                    e.to_string(),
                    None,
                ))
            }
            Ok(Err(e)) if awaits_user_decision(&e) => {
                return Err(DialError::Terminal(
                    GraphicalState::ConnectFailed,
                    failure_message(&e),
                    failure_code(&e),
                ))
            }
            Ok(Err(e)) => {
                return Err(DialError::Retryable(
                    // A typed failure without its `Spawn failed:` prefix:
                    // the tab shows it as the last attempt's reason (#9388).
                    self.explain(failure_message(&e)),
                    failure_code(&e),
                ));
            }
            Ok(Ok(())) => {}
        }
        let generation = Generation::subscribe(fresh.as_ref())
            .map_err(|message| DialError::Retryable(message, None))?;

        let mut dead = {
            let mut slot = self.connection.lock().await;
            let dead = std::mem::replace(&mut *slot, fresh);
            // Whatever was held when the transport dropped is released on the
            // new connection (a server may keep a dead client's keys down) and
            // forgotten, so the session resumes with nothing pressed (#3402).
            let stale = lock_held(&self.held).take_release_events();
            if let Some(backend) = slot.graphical() {
                deliver_releases(backend, &self.session_id, stale).await;
            }
            dead
        };
        if let Err(e) = dead.disconnect().await {
            debug!(session_id = %self.session_id, error = %e, "retiring dropped graphical connection");
        }

        let size = self.last_size.lock().ok().and_then(|g| *g);
        if let Some(size) = size {
            let slot = self.connection.lock().await;
            if let Some(backend) = slot.graphical() {
                if let Err(e) = backend
                    .resize_scaled(size.width, size.height, size.scale_percent)
                    .await
                {
                    debug!(session_id = %self.session_id, error = %e, "re-sending size after reconnect failed");
                }
            }
        }
        Ok(generation)
    }
}

/// Whether `err` waits on a decision only the user can make (#6756) — a
/// rejected certificate or host key, or input nobody typed — or is a host key
/// revoked in known_hosts (#7818), so no automatic re-dial may answer it.
fn awaits_user_decision(err: &SessionError) -> bool {
    err.connect_failure_kind()
        .is_some_and(|kind| kind.ends_auto_reconnect())
}

#[cfg(test)]
#[path = "graphical_supervisor_tests.rs"]
mod tests;
