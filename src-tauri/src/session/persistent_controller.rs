//! Persistent-session management facade over the [`SessionManager`].
//!
//! Extracted from [`SessionManager`](super::manager::SessionManager) (#2111,
//! follow-up to the file-ops seam #2076 and the monitoring seam #2110) as the
//! last and highest-coupling of the three `SessionManager` seams. Every method
//! here is the exact logic that lived inline on the manager: the persistent
//! registry bookkeeping, the idempotency checks, the emitted
//! `persistent-session-state-changed` events, the lock ordering, the error
//! messages, and — crucially — the reconnect path that re-creates a
//! [`RemoteProxy`] and re-spawns the output reader after an agent SSH drop are
//! exactly what lived on the manager.
//!
//! Unlike [`FileOps`](super::file_ops::FileOps) and
//! [`MonitoringController`](super::monitoring_controller::MonitoringController),
//! which borrow only isolated maps, this facade borrows the whole
//! [`SessionManager`]. The reason is genuine coupling, not convenience: the
//! persistent cluster drives the manager's own session lifecycle —
//! [`start_persistent_session`](PersistentController::start_persistent_session)
//! calls [`SessionManager::create_connection`],
//! [`stop_persistent_session`](PersistentController::stop_persistent_session)
//! calls [`SessionManager::close_session`], and
//! [`attach_persistent_tab`](PersistentController::attach_persistent_tab) reuses
//! `SessionManager::start_output_buffer` and `SessionManager::run_output_reader`
//! and re-inserts a `SessionEntry` into the shared `sessions` map. It still
//! carries no state of its own; the manager constructs one on demand via
//! `SessionManager::persistent`, and the persistent registry (`persistent_sessions`)
//! remains a field on the manager.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use tokio::sync::{Mutex, OwnedMutexGuard};
use tokio_util::sync::CancellationToken;
use tracing::{info, warn};

use termihub_core::connection::{ConnectionType, OutputReplay};
use termihub_core::protocol::methods::SessionGetBufferResult;

use crate::connection::id_changes::ConnectionIdRemap;
use crate::terminal::agent_manager::AgentRpcClient;
use crate::utils::errors::TerminalError;

use super::line_ending::LineEnding;
use super::manager::{
    EventEmitter, PersistentAttach, PersistentRecord, PersistentSessionStateEvent, SessionEntry,
    SessionInfo, SessionManager, SessionOrigin, TabBinding,
};
use super::output_capture::ScrollbackReplay;
use super::remote_proxy::{ReattachOutcome, RemoteProxy};

/// How long a repaint waits for the buffer the agent sends again on an attach.
/// It is on its way already; past this the repaint shows what is here.
const CATCH_UP_TIMEOUT: Duration = Duration::from_secs(2);

/// How often the wait looks.
const CATCH_UP_POLL: Duration = Duration::from_millis(5);

/// The re-creations in progress, keyed by session id (#6033).
pub(super) type Recreations = Arc<StdMutex<HashMap<String, Arc<Mutex<()>>>>>;

/// Remove `session_id`'s entry when `lock` is it and only the map and one more
/// handle hold it: nobody else waits. A waiter takes its clone under the same
/// lock, so it cannot appear in between.
fn remove_if_unwaited(recreations: &Recreations, session_id: &str, lock: &Arc<Mutex<()>>) {
    let mut recreations = recreations
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let unwaited = recreations
        .get(session_id)
        .is_some_and(|held| Arc::ptr_eq(held, lock) && Arc::strong_count(held) == 2);
    if unwaited {
        recreations.remove(session_id);
    }
}

/// A wait for a re-creation in progress; given up, it removes the entry it
/// would have left behind (#6110).
struct Waiting<'a> {
    recreations: &'a Recreations,
    session_id: &'a str,
    lock: Arc<Mutex<()>>,
}

impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        // Once the lock is taken its guard holds it too: this removes nothing.
        remove_if_unwaited(self.recreations, self.session_id, &self.lock);
    }
}

/// Holds the re-creation of one persistent session; the entry goes when nobody
/// else waits for it.
pub(super) struct Recreating {
    recreations: Recreations,
    session_id: String,
    guard: OwnedMutexGuard<()>,
}

impl Recreating {
    /// Wait for a re-creation of `session_id` in progress, then hold it.
    async fn begin(recreations: &Recreations, session_id: &str) -> Self {
        let lock = recreations
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .entry(session_id.to_string())
            .or_default()
            .clone();
        let _waiting = Waiting {
            recreations,
            session_id,
            lock: lock.clone(),
        };
        let guard = lock.lock_owned().await;
        Self {
            recreations: recreations.clone(),
            session_id: session_id.to_string(),
            guard,
        }
    }
}

impl Drop for Recreating {
    fn drop(&mut self) {
        remove_if_unwaited(
            &self.recreations,
            &self.session_id,
            OwnedMutexGuard::mutex(&self.guard),
        );
    }
}

/// Settle the persistent session backed by `session_id`, whose session ended on
/// its agent for good (#7499): its process exited, so there is no daemon left
/// to re-attach to. The record goes and `persistent-session-state-changed`
/// reports `stopped` for its connection, exactly as a Stop does, so the
/// background-session count and the sidebar drop it whether or not a tab is
/// still open. A session no persistent record points at changes nothing.
pub(super) async fn settle_ended_persistent<E: EventEmitter>(
    registry: &Mutex<HashMap<String, PersistentRecord>>,
    emitter: &E,
    session_id: &str,
) {
    let ended: Vec<PersistentRecord> = {
        let mut ps = registry.lock().await;
        let ids: Vec<String> = ps
            .iter()
            .filter(|(_, record)| record.session_id == session_id)
            .map(|(connection_id, _)| connection_id.clone())
            .collect();
        ids.iter().filter_map(|id| ps.remove(id)).collect()
    };
    for record in ended {
        emitter.emit_persistent_state(&PersistentSessionStateEvent {
            connection_id: record.connection_id.clone(),
            session_id: Some(record.session_id.clone()),
            state: "stopped".to_string(),
            attached_tab_count: 0,
            error_message: None,
        });
        info!(
            connection_id = %record.connection_id,
            session_id,
            "Persistent session ended on its agent; reported it stopped"
        );
    }
}

/// Borrowing facade exposing the manager's persistent-session operations.
///
/// Holds only a borrow of the [`SessionManager`], so it carries no state of its
/// own; the manager constructs one on demand via
/// [`SessionManager::persistent`](super::manager::SessionManager). Each method
/// mirrors the persistent-session operation that previously lived inline on the
/// manager and delegates back to the manager for the shared session-lifecycle
/// primitives (`create_connection`, `close_session`, `run_output_reader`).
pub(super) struct PersistentController<'a> {
    manager: &'a SessionManager,
}

impl<'a> PersistentController<'a> {
    /// Wrap the manager whose persistent registry this facade drives.
    pub(super) fn new(manager: &'a SessionManager) -> Self {
        Self { manager }
    }

    /// Start a persistent session for `connection_id`.
    ///
    /// Creates a backend session and registers it in the persistent registry.
    /// Returns the new session ID. If a session for this connection already exists,
    /// returns `Ok(existing_session_id)` without creating a duplicate.
    pub(super) async fn start_persistent_session<E: EventEmitter>(
        &self,
        connection_id: &str,
        type_id: &str,
        settings: serde_json::Value,
        agent_id: Option<&str>,
        emitter: E,
    ) -> Result<String, TerminalError> {
        // Idempotency: if already running return the existing session ID.
        {
            let ps = self.manager.persistent_sessions.lock().await;
            if let Some(record) = ps.get(connection_id) {
                let sessions = self.manager.sessions.lock().await;
                if sessions.contains_key(&record.session_id) {
                    return Ok(record.session_id.clone());
                }
                // Session is registered but backend entry is gone (crashed) — fall through.
            }
        }

        let origin = SessionOrigin::new(Some(connection_id), agent_id, &settings);
        let session_id = self
            .manager
            .create_connection(
                type_id,
                settings,
                agent_id,
                None,
                false,
                false,
                emitter.clone(),
            )
            .await?;
        // A persistent session is opened for its saved connection: bind it and
        // resume the transfers waiting for it, like any other create (#4301).
        // The agent definition is read from the settings it was opened with.
        self.manager.on_session_opened(&session_id, &origin).await;

        // Capture the agent-side remote session ID so that attach_persistent_tab
        // can re-create the RemoteProxy if the desktop session is cleaned up after
        // an agent SSH disconnect (while the daemon itself survives).
        let remote_session_id = {
            let sessions = self.manager.sessions.lock().await;
            sessions
                .get(&session_id)
                .and_then(|e| e.remote_session_id.clone())
        };

        {
            let mut ps = self.manager.persistent_sessions.lock().await;
            ps.insert(
                connection_id.to_string(),
                PersistentRecord {
                    connection_id: connection_id.to_string(),
                    session_id: session_id.clone(),
                    attached_tabs: HashSet::new(),
                    remote_session_id,
                    agent_id: agent_id.map(|s| s.to_string()),
                },
            );
        }

        emitter.emit_persistent_state(&PersistentSessionStateEvent {
            connection_id: connection_id.to_string(),
            session_id: Some(session_id.clone()),
            state: "running".to_string(),
            attached_tab_count: 0,
            error_message: None,
        });

        info!(connection_id, session_id, "Persistent session started");
        Ok(session_id)
    }

    /// Adopt an already-running agent session into the persistent registry.
    ///
    /// Used when the desktop discovers a surviving agent session (e.g. via
    /// the sidebar's Active Sessions list after a tab close) and wants to
    /// re-attach to it with full scrollback replay. Inserts a
    /// [`PersistentRecord`] pointing at the existing agent session without
    /// spawning a new one. The desktop's `sessions` map is intentionally
    /// left untouched — the next `attach_persistent_tab` call detects the
    /// missing entry and re-creates the `RemoteProxy` via
    /// [`RemoteProxy::reconnect_existing`].
    ///
    /// Idempotent: if a record already exists for `connection_id` and points
    /// at the same agent session, this is a no-op. If it points at a
    /// different session id, returns an error so callers can decide whether
    /// to stop the old one first.
    pub(super) async fn adopt_persistent_session<E: EventEmitter>(
        &self,
        connection_id: &str,
        agent_id: &str,
        agent_session_id: &str,
        emitter: E,
    ) -> Result<String, TerminalError> {
        let session_id = agent_session_id.to_string();

        let mut ps = self.manager.persistent_sessions.lock().await;
        if let Some(existing) = ps.get(connection_id) {
            if existing.remote_session_id.as_deref() == Some(agent_session_id) {
                return Ok(existing.session_id.clone());
            }
            return Err(TerminalError::SpawnFailed(format!(
                "Background session {connection_id} already adopted with a different agent session"
            )));
        }

        ps.insert(
            connection_id.to_string(),
            PersistentRecord {
                connection_id: connection_id.to_string(),
                session_id: session_id.clone(),
                attached_tabs: HashSet::new(),
                remote_session_id: Some(session_id.clone()),
                agent_id: Some(agent_id.to_string()),
            },
        );
        drop(ps);

        emitter.emit_persistent_state(&PersistentSessionStateEvent {
            connection_id: connection_id.to_string(),
            session_id: Some(session_id.clone()),
            state: "running".to_string(),
            attached_tab_count: 0,
            error_message: None,
        });

        info!(
            connection_id,
            agent_id, agent_session_id, "Adopted existing agent persistent session"
        );
        Ok(session_id)
    }

    /// Stop a persistent session for `connection_id`.
    ///
    /// Closes the backend session and removes the persistent registry entry.
    /// No-op if the session is not registered as persistent.
    ///
    /// An agent-hosted session whose desktop entry is gone — removed by an
    /// agent disconnect, or never created for an adopted session — is closed
    /// on the agent directly through the record's `agent_id` and
    /// `remote_session_id` (#7407); closing only the desktop entry would leave
    /// the daemon running on the host. When the agent cannot be reached or
    /// refuses, the record is kept (the session still runs) and the error is
    /// returned instead of reporting the session stopped.
    pub(super) async fn stop_persistent_session<E: EventEmitter>(
        &self,
        connection_id: &str,
        emitter: E,
    ) -> Result<(), TerminalError> {
        let record = {
            let mut ps = self.manager.persistent_sessions.lock().await;
            ps.remove(connection_id)
        };

        let Some(record) = record else {
            return Ok(());
        };

        {
            // An attach re-creating the desktop entry finishes first, so the
            // entry is either here (closed below, which closes it on the agent)
            // or gone for good (#6033).
            let _recreating =
                Recreating::begin(&self.manager.persistent_recreations, &record.session_id).await;
            let desktop_alive = self
                .manager
                .sessions
                .lock()
                .await
                .contains_key(&record.session_id);
            if !desktop_alive {
                if let Err(e) = self.close_on_agent(&record).await {
                    warn!(
                        connection_id,
                        session_id = %record.session_id,
                        "Background session could not be stopped on its agent: {e}"
                    );
                    self.manager
                        .persistent_sessions
                        .lock()
                        .await
                        .entry(connection_id.to_string())
                        .or_insert(record);
                    return Err(e);
                }
            }
        }

        // A live entry closes through its proxy. If the agent refuses or never
        // answers that close, the session may still run on the host: keep the
        // record so the row stays listed and a retry closes it on the agent
        // directly (the entry is gone by then), as above (#7410).
        if let Err(e) = self.manager.close_session(&record.session_id).await {
            warn!(
                connection_id,
                session_id = %record.session_id,
                "Background session could not be stopped through its desktop entry: {e}"
            );
            self.manager
                .persistent_sessions
                .lock()
                .await
                .entry(connection_id.to_string())
                .or_insert(record);
            return Err(e);
        }

        emitter.emit_persistent_state(&PersistentSessionStateEvent {
            connection_id: connection_id.to_string(),
            session_id: Some(record.session_id.clone()),
            state: "stopped".to_string(),
            attached_tab_count: 0,
            error_message: None,
        });

        info!(connection_id, session_id = %record.session_id, "Persistent session stopped");
        Ok(())
    }

    /// Close `record`'s session on its agent (`connection.close`; the agent
    /// adopts a session left running unattached so it can end it). A record
    /// that is not agent-hosted has nothing to close remotely.
    async fn close_on_agent(&self, record: &PersistentRecord) -> Result<(), TerminalError> {
        let (Some(agent_id), Some(remote_sid)) =
            (record.agent_id.clone(), record.remote_session_id.clone())
        else {
            return Ok(());
        };
        let agent_mgr = self.manager.agent_manager.clone();
        let (aid, sid) = (agent_id.clone(), remote_sid.clone());
        // The RPC blocks on its reply; keep the tokio worker free (see attach).
        tokio::task::spawn_blocking(move || agent_mgr.close_session(&aid, &sid))
            .await
            .map_err(|e| TerminalError::SpawnFailed(format!("spawn_blocking join: {e}")))?
            .map_err(|e| {
                TerminalError::RemoteError(format!(
                    "Background session {remote_sid} is still running on agent {agent_id}: \
                     stopping it there failed ({e})"
                ))
            })?;
        info!(agent_id, remote_session_id = %remote_sid, "Closed background session on agent");
        Ok(())
    }

    /// Register `tab_id` as attached to the persistent session for `connection_id`.
    ///
    /// Returns the new attached-tab count. Returns an error if the session is not
    /// registered and cannot be reconnected.
    ///
    /// When the agent SSH connection drops, `emit_and_cleanup` removes the desktop
    /// session from `sessions` but leaves the `PersistentRecord` intact because the
    /// daemon process on the remote host is still alive. The next `attach_persistent_tab`
    /// call detects the missing session entry and calls
    /// [`RemoteProxy::reconnect_existing`] to re-establish the desktop side, reusing
    /// the same session ID so the tab's `existingSessionId` prop keeps working without
    /// any frontend state update.
    ///
    /// When that re-attach is refused because **another desktop holds the
    /// session** (SM-003, #3404) the desktop entry is still re-created and the
    /// tab bound to it (so an explicit Reclaim can take the session over and
    /// resume output), and the result reports
    /// [`PersistentAttach::held_by_peer`] for the caller to fold the tab
    /// `Evicted` — not an error.
    pub(super) async fn attach_persistent_tab<E: EventEmitter>(
        &self,
        connection_id: &str,
        tab_id: &str,
        emitter: E,
    ) -> Result<PersistentAttach, TerminalError> {
        // Phase 1: Read record info without holding the persistent_sessions lock so we
        // never hold it simultaneously with the sessions lock (avoids deadlock ordering).
        let (session_id, opt_agent_id, opt_remote_sid) = {
            let ps = self.manager.persistent_sessions.lock().await;
            let record = ps.get(connection_id).ok_or_else(|| {
                TerminalError::SessionNotFound(format!(
                    "No background session for connection {connection_id}"
                ))
            })?;
            (
                record.session_id.clone(),
                record.agent_id.clone(),
                record.remote_session_id.clone(),
            )
        };

        // Phase 2: Check if the backend session is alive. If not, try to re-create
        // the RemoteProxy by reconnecting to the surviving daemon on the agent.
        // One re-creation per session at a time (#6033): two would each register
        // an output route and insert an entry, and the entry could end up with
        // the one whose route gets nothing. A second attach waits here, then finds
        // the session alive; after a failed one it tries itself.
        let _recreating =
            Recreating::begin(&self.manager.persistent_recreations, &session_id).await;
        let session_alive = self.manager.sessions.lock().await.contains_key(&session_id);
        // A live session keeps what its re-creation learned (#6110).
        let mut held_by_peer = session_alive
            && self
                .manager
                .held_persistent
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .contains(&session_id);
        if !session_alive {
            match (opt_agent_id, opt_remote_sid) {
                (Some(agent_id), Some(remote_sid)) => {
                    // Re-create the RemoteProxy for the daemon that survived the disconnect.
                    // This calls register_session_output + attach_session synchronously, so
                    // buffer replay will be in-flight before subscribe_output() bridges it.
                    //
                    // `attach_session` internally uses `oneshot::Receiver::blocking_recv`,
                    // which parks the calling thread; run on the blocking thread pool so the
                    // tokio worker stays free to drive `agent_io_task` and deliver the reply.
                    let agent_mgr = self.manager.agent_manager.clone();
                    let agent_id_clone = agent_id.clone();
                    let remote_sid_clone = remote_sid.clone();
                    let (mut proxy, outcome) = tokio::task::spawn_blocking(move || {
                        RemoteProxy::reconnect_existing(agent_id_clone, remote_sid_clone, agent_mgr)
                    })
                    .await
                    .map_err(|e| TerminalError::SpawnFailed(format!("spawn_blocking join: {e}")))?
                    .map_err(|e| TerminalError::SpawnFailed(e.to_string()))?;
                    // Its monitoring and files, as a fresh connect has them (#7452).
                    proxy.adopt_listed_session_capabilities().await;
                    held_by_peer = outcome == ReattachOutcome::HeldByPeer;
                    {
                        let mut held = self
                            .manager
                            .held_persistent
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        if held_by_peer {
                            held.insert(session_id.clone());
                        } else {
                            held.remove(&session_id);
                        }
                    }

                    let output_rx = proxy.subscribe_output();

                    // Deterministic-teardown handle for the output reader spawned
                    // below (CONC-011), so `close_session` can stop it directly.
                    let reader_cancel = CancellationToken::new();

                    // Flow control for the re-created session (#4416), as on create.
                    let io = super::manager::session_io::SessionIo::default();
                    let output_flow = self.manager.output_flow_for(Some(agent_id.as_str()), &io);

                    // Re-insert under the same session_id so the tab's existingSessionId
                    // prop and the TerminalOutputDispatcher's pendingOutput buffer both
                    // continue to work without any frontend state update.
                    let capture = {
                        let mut sessions = self.manager.sessions.lock().await;
                        let capture = self.manager.start_output_buffer(&session_id);
                        sessions.insert(
                            session_id.clone(),
                            SessionEntry {
                                connection: std::sync::Arc::new(proxy),
                                info: SessionInfo {
                                    id: session_id.clone(),
                                    title: "Background session".to_string(),
                                    connection_type: "remote".to_string(),
                                    alive: true,
                                    agent_id: Some(agent_id.clone()),
                                    spawned: false,
                                    x11_forwarding: None,
                                    x11_forwarding_reason: None,
                                },
                                remote_session_id: Some(remote_sid),
                                line_ending: LineEnding::default(),
                                reader_cancel: reader_cancel.clone(),
                                io,
                                capture: capture.clone(),
                            },
                        );
                        capture
                    };

                    // Spawn output reader for the re-created session.
                    self.manager.spawn_output_reader(
                        session_id.clone(),
                        output_rx,
                        emitter.clone(),
                        None,
                        capture,
                        reader_cancel,
                        output_flow,
                    );

                    if held_by_peer {
                        // SM-003 (#3404): bind the tab to the re-created entry so an
                        // explicit Reclaim (`reclaim_session`, resolved through this
                        // identity bridge) can take the session over. Only when no
                        // tab is bound yet — an existing binding is left alone.
                        self.manager
                            .session_tab_ids
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner)
                            .entry(session_id.clone())
                            .or_insert_with(|| TabBinding {
                                tab_id: tab_id.to_string(),
                                resilient: false,
                                agent_id: Some(agent_id.clone()),
                            });
                        info!(
                            connection_id,
                            session_id = %session_id,
                            "Persistent session re-attach refused: held by another desktop (SM-003)"
                        );
                    } else {
                        info!(
                            connection_id,
                            session_id = %session_id,
                            "Persistent session backend re-created after agent reconnect"
                        );
                    }
                }
                _ => {
                    return Err(TerminalError::SessionNotFound(format!(
                        "Background session {} for connection {} is no longer alive",
                        session_id, connection_id
                    )));
                }
            }
        }

        // Phase 3: Register tab attachment.
        let count = {
            let mut ps = self.manager.persistent_sessions.lock().await;
            let record = ps.get_mut(connection_id).ok_or_else(|| {
                TerminalError::SessionNotFound(format!(
                    "No background session for connection {connection_id}"
                ))
            })?;
            record.attached_tabs.insert(tab_id.to_string());
            record.attached_tabs.len() as u32
        };

        let state = if count > 0 { "attached" } else { "running" }.to_string();
        emitter.emit_persistent_state(&PersistentSessionStateEvent {
            connection_id: connection_id.to_string(),
            session_id: Some(session_id.clone()),
            state,
            attached_tab_count: count,
            error_message: None,
        });

        Ok(PersistentAttach {
            session_id,
            count,
            held_by_peer,
        })
    }

    /// Unregister `tab_id` from the persistent session identified by `session_id`.
    ///
    /// Keeps the backend session alive. Returns the new attached-tab count.
    /// No-op (returns 0) if the session is not in the persistent registry.
    pub(super) async fn detach_persistent_tab<E: EventEmitter>(
        &self,
        session_id: &str,
        tab_id: &str,
        emitter: E,
    ) -> Result<u32, TerminalError> {
        let (connection_id, count) = {
            let mut ps = self.manager.persistent_sessions.lock().await;
            let Some(record) = ps.values_mut().find(|r| r.session_id == session_id) else {
                return Ok(0);
            };
            record.attached_tabs.remove(tab_id);
            let count = record.attached_tabs.len() as u32;
            (record.connection_id.clone(), count)
        };

        let state = if count > 0 { "attached" } else { "running" }.to_string();
        emitter.emit_persistent_state(&PersistentSessionStateEvent {
            connection_id: connection_id.clone(),
            session_id: Some(session_id.to_string()),
            state,
            attached_tab_count: count,
            error_message: None,
        });

        info!(
            session_id,
            tab_id,
            remaining = count,
            "Tab detached from persistent session"
        );
        Ok(count)
    }

    /// List all registered persistent sessions and their current state (test
    /// introspection only, #4344).
    #[cfg(test)]
    pub(super) async fn list_persistent_sessions(
        &self,
    ) -> Vec<super::manager::PersistentSessionSummary> {
        let ps = self.manager.persistent_sessions.lock().await;
        ps.values()
            .map(|r| super::manager::PersistentSessionSummary {
                connection_id: r.connection_id.clone(),
                session_id: r.session_id.clone(),
                attached_tab_count: r.attached_tabs.len() as u32,
            })
            .collect()
    }

    /// The scrollback of an agent-hosted session, for a repaint, and where it
    /// ends in the session's output stream.
    ///
    /// What this desktop captured is the replay; the agent's own buffer, which
    /// may be configured larger, only adds what came before it. A failed fetch
    /// is an error only when nothing was captured either.
    pub(super) async fn get_remote_session_buffer(
        &self,
        session_id: &str,
    ) -> Result<ScrollbackReplay, TerminalError> {
        // A resumed session's repaint ends where it was resumed (#7043).
        let resumed_at = self.manager.take_resume_point(session_id);
        let mut replay = self.read_remote_session_buffer(session_id).await?;
        if let Some(point) = resumed_at {
            let place = self
                .manager
                .read_capture(session_id, |_, replay| point.end_in_stream(replay))
                .await;
            if let Some(BufferPlace::At(end)) = place {
                replay.end_at(end);
            }
        }
        Ok(replay)
    }

    /// [`get_remote_session_buffer`](Self::get_remote_session_buffer) up to
    /// what the session printed last.
    async fn read_remote_session_buffer(
        &self,
        session_id: &str,
    ) -> Result<ScrollbackReplay, TerminalError> {
        let asked_after = self
            .manager
            .read_capture(session_id, |_, replay| replay.map(|r| r.id))
            .await
            .flatten();
        let older = match self.fetch_remote_buffer(session_id).await {
            Ok(older) => AgentBuffer {
                asked_after,
                ..older
            },
            Err(e) => {
                let replay = self.manager.replay_scrollback(session_id).await;
                if replay.data.is_empty() {
                    return Err(e);
                }
                warn!(session_id, error = %e, "agent buffer not read; using the capture");
                return Ok(replay);
            }
        };
        // The capture, not the agent's buffer, decides where the replay ends
        // (#5990): only it knows which live output it already holds. After an
        // attach the buffer is still arriving as live output, so wait for it:
        // a replay that ends in the middle would put whatever the tab writes
        // next in the middle of the history.
        let full = tokio::time::timeout(CATCH_UP_TIMEOUT, self.catch_up(session_id, &older)).await;
        let mut replay = match full {
            Ok(Some(replay)) => replay,
            // Too late, or it is not known where the agent's buffer belongs.
            Ok(None) | Err(_) => self
                .manager
                .read_capture(session_id, |capture, _| capture.snapshot())
                .await
                // The session ended meanwhile: there is nothing to repaint.
                .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?,
        };
        replay.coming = replay.data.is_empty() && !older.data.is_empty();
        Ok(replay)
    }

    /// Wait until `session_id`'s capture holds everything `older` held, and
    /// take it with the history before it. `None` when the session ended or
    /// `older` cannot be placed in its output.
    async fn catch_up(&self, session_id: &str, older: &AgentBuffer) -> Option<ScrollbackReplay> {
        loop {
            let step = self
                .manager
                .read_capture(session_id, |capture, replay| {
                    match older.end_in_stream(replay) {
                        BufferPlace::At(end) if capture.end_offset() >= end => {
                            Some(Some(capture.snapshot_after(&older.data, end)))
                        }
                        BufferPlace::Unknown => Some(None),
                        // The replay, or the rest of it, is on its way.
                        BufferPlace::At(_) | BufferPlace::NotYet => None,
                    }
                })
                .await?;
            match step {
                Some(result) => return result,
                None => tokio::time::sleep(CATCH_UP_POLL).await,
            }
        }
    }

    /// The agent's own buffer of `session_id`: `session.getBuffer` over
    /// JSON-RPC, which reads the daemon's ring buffer non-destructively.
    async fn fetch_remote_buffer(&self, session_id: &str) -> Result<AgentBuffer, TerminalError> {
        let (agent_id, remote_sid) = {
            let sessions = self.manager.sessions.lock().await;
            let entry = sessions
                .get(session_id)
                .ok_or_else(|| TerminalError::SessionNotFound(session_id.to_string()))?;
            let agent_id =
                entry.info.agent_id.clone().ok_or_else(|| {
                    TerminalError::RemoteError("not a remote session".to_string())
                })?;
            let remote_sid = entry.remote_session_id.clone().ok_or_else(|| {
                TerminalError::RemoteError("remote session ID unavailable".to_string())
            })?;
            (agent_id, remote_sid)
        };

        fetch_agent_buffer(self.manager.agent_manager.clone(), agent_id, remote_sid).await
    }
}

/// The agent's own buffer of its session `remote_sid`: `session.getBuffer`
/// over JSON-RPC, which reads the daemon's ring buffer non-destructively.
pub(super) async fn fetch_agent_buffer(
    agent_manager: Arc<dyn AgentRpcClient>,
    agent_id: String,
    remote_sid: String,
) -> Result<AgentBuffer, TerminalError> {
    // Run the sync RPC on the blocking thread pool — its internal
    // `oneshot::Receiver::blocking_recv` would otherwise park a tokio worker.
    let result = tokio::task::spawn_blocking(move || {
        agent_manager.send_request(
            &agent_id,
            "session.getBuffer",
            serde_json::json!({ "session_id": remote_sid }),
        )
    })
    .await
    .map_err(|e| TerminalError::RemoteError(format!("spawn_blocking join: {e}")))?
    .map_err(|e| TerminalError::RemoteError(e.to_string()))?;

    let result: SessionGetBufferResult = serde_json::from_value(result)
        .map_err(|e| TerminalError::RemoteError(format!("session.getBuffer result: {e}")))?;

    use base64::Engine;
    let data = base64::engine::general_purpose::STANDARD
        .decode(&result.data)
        .map_err(|e| TerminalError::RemoteError(format!("base64 decode error: {e}")))?;
    Ok(AgentBuffer {
        data,
        replay_id: result.replay_id,
        end_position: result.end_position,
        asked_after: None,
    })
}

/// The agent's own buffer of a session.
pub(super) struct AgentBuffer {
    pub(super) data: Vec<u8>,
    /// Where `data` ends, counted from this replay (#5990).
    replay_id: Option<u64>,
    /// `None` from an agent that does not say (before 0.45.0).
    end_position: Option<u64>,
    /// The last replay that had arrived here when the buffer was requested.
    pub(super) asked_after: Option<u64>,
}

/// Where an [`AgentBuffer`] ends in the session's output stream.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum BufferPlace {
    At(u64),
    /// Its replay has not arrived here yet.
    NotYet,
    /// It cannot be told: an older agent, or a replay after it came first.
    Unknown,
}

impl AgentBuffer {
    /// Place the buffer by `replay`, the last one that arrived here.
    pub(super) fn end_in_stream(&self, replay: Option<OutputReplay>) -> BufferPlace {
        let Some(position) = self.end_position else {
            return BufferPlace::Unknown;
        };
        match (self.replay_id, replay) {
            (Some(id), Some(replay)) if replay.id == id => BufferPlace::At(replay.start + position),
            // Ids only name replays; those of two agent workers have no order.
            (Some(id), Some(_)) if self.asked_after == Some(id) => BufferPlace::Unknown,
            (Some(_), _) => BufferPlace::NotYet,
            (None, None) => BufferPlace::At(position),
            // Nothing was sent again on an attach that came after `replay`.
            (None, Some(_)) => BufferPlace::Unknown,
        }
    }
}

/// Re-key the persistent registry after saved connections' ids changed (#3595).
///
/// A saved connection's id is its tree path, so a rename or move changes it;
/// the registry (keyed by connection id) and each record's `connection_id`
/// follow, so attach/stop/start from the renamed connection reach its running
/// session. The batch applies simultaneously: a chain `a→b, b→c` moves `a` to
/// `b` and `b` to `c`, and a swap `a→b, b→a` exchanges the two records.
///
/// A record whose new key is taken by a record that does not move away (a
/// stale entry — the tree cannot hold two connections with one id) keeps its
/// old key and is logged: the running session is never dropped from the
/// registry. Returns a `persistent-session-state-changed` event for every
/// moved record, carrying its new connection id and its current state.
pub(super) fn rekey_persistent_registry(
    registry: &mut HashMap<String, PersistentRecord>,
    remap: &ConnectionIdRemap,
) -> Vec<PersistentSessionStateEvent> {
    let moving: Vec<(String, String)> = registry
        .keys()
        .filter_map(|old| remap.new_id(old).map(|new| (old.clone(), new.to_string())))
        .collect();
    if moving.is_empty() {
        return Vec::new();
    }
    let vacated: HashSet<&str> = moving.iter().map(|(old, _)| old.as_str()).collect();
    let mut taken: HashSet<String> = registry
        .keys()
        .filter(|k| !vacated.contains(k.as_str()))
        .cloned()
        .collect();
    let (movable, blocked): (Vec<_>, Vec<_>) = moving
        .into_iter()
        .partition(|(_, new)| taken.insert(new.clone()));
    for (old, new) in &blocked {
        tracing::warn!(
            old_id = %old,
            new_id = %new,
            "Persistent session keeps its old connection id: the new id is already registered"
        );
    }
    // Take every moving record out first, then re-insert under the new keys, so
    // a swap or chain never overwrites a record that has yet to move.
    let records: Vec<(String, PersistentRecord)> = movable
        .into_iter()
        .filter_map(|(old, new)| registry.remove(&old).map(|record| (new, record)))
        .collect();
    let mut events = Vec::with_capacity(records.len());
    for (new, mut record) in records {
        record.connection_id = new.clone();
        let count = record.attached_tabs.len() as u32;
        events.push(PersistentSessionStateEvent {
            connection_id: new.clone(),
            session_id: Some(record.session_id.clone()),
            state: if count > 0 { "attached" } else { "running" }.to_string(),
            attached_tab_count: count,
            error_message: None,
        });
        info!(connection_id = %new, session_id = %record.session_id, "Persistent session follows its connection's new id");
        registry.insert(new, record);
    }
    events.sort_by(|a, b| a.connection_id.cmp(&b.connection_id));
    events
}

#[cfg(test)]
mod buffer_place_tests {
    use super::*;

    /// Place a buffer `(replay_id, end_position)` that was requested after replay
    /// `asked_after`, when `replay` is the last one that arrived.
    fn place_after(
        asked_after: Option<u64>,
        buffer: (Option<u64>, Option<u64>),
        replay: Option<(u64, u64)>,
    ) -> BufferPlace {
        AgentBuffer {
            data: Vec::new(),
            replay_id: buffer.0,
            end_position: buffer.1,
            asked_after,
        }
        .end_in_stream(replay.map(|(id, start)| OutputReplay { id, start }))
    }

    fn place(buffer: (Option<u64>, Option<u64>), replay: Option<(u64, u64)>) -> BufferPlace {
        place_after(None, buffer, replay)
    }

    #[test]
    fn a_buffer_is_placed_by_the_replay_it_counts_from() {
        for asked_after in [None, Some(3), Some(4)] {
            assert_eq!(
                place_after(asked_after, (Some(4), Some(10)), Some((4, 3))),
                BufferPlace::At(13)
            );
        }
        // The answer overtook the replay.
        assert_eq!(place((Some(4), Some(10)), None), BufferPlace::NotYet);
        // A later replay overtook the answer.
        assert_eq!(
            place_after(Some(4), (Some(4), Some(10)), Some((5, 30))),
            BufferPlace::Unknown
        );
        // No replay on this attach: counted from the start.
        assert_eq!(place((None, Some(10)), None), BufferPlace::At(10));
        assert_eq!(place((None, Some(10)), Some((5, 3))), BufferPlace::Unknown);
        // An older agent says nothing, whatever arrived.
        assert_eq!(place((None, None), None), BufferPlace::Unknown);
    }

    /// #6007: after a reconnect another agent worker names the replays, and its
    /// ids may be smaller or larger than those of the worker before.
    #[test]
    fn an_answer_that_overtook_the_replay_of_a_new_worker_waits_for_it() {
        for old in [3, 9] {
            assert_eq!(
                place_after(Some(old), (Some(4), Some(10)), Some((old, 0))),
                BufferPlace::NotYet,
                "old id {old}"
            );
        }
    }

    /// A re-creation that somebody waits for stays held for them, also against a
    /// third attach; the entry goes once nobody waits (#6033).
    #[tokio::test]
    async fn a_re_creation_is_held_for_whoever_waits_for_it() {
        let recreations = Recreations::default();
        let first = Recreating::begin(&recreations, "sess-1").await;
        let second = tokio::spawn({
            let recreations = recreations.clone();
            async move { Recreating::begin(&recreations, "sess-1").await }
        });
        tokio::time::sleep(Duration::from_millis(20)).await;
        drop(first);
        let second = second.await.unwrap();

        let third = tokio::time::timeout(
            Duration::from_millis(50),
            Recreating::begin(&recreations, "sess-1"),
        )
        .await;
        assert!(third.is_err(), "a third attach ran beside the second");
        drop(second);

        drop(Recreating::begin(&recreations, "sess-1").await);
        assert!(recreations.lock().unwrap().is_empty());
    }

    /// A waiter that gives up after the holder let go leaves no entry behind (#6110).
    #[tokio::test]
    async fn a_waiter_that_gives_up_leaves_nothing_behind() {
        let recreations = Recreations::default();
        let first = Recreating::begin(&recreations, "sess-1").await;
        let second = tokio::spawn({
            let recreations = recreations.clone();
            async move { Recreating::begin(&recreations, "sess-1").await }
        });
        tokio::time::sleep(Duration::from_millis(20)).await;
        // Let go and give up before the waiter runs again.
        drop(first);
        second.abort();
        assert!(second.await.is_err_and(|e| e.is_cancelled()));
        assert!(recreations.lock().unwrap().is_empty());
    }
}
