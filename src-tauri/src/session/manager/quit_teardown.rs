//! Closing sessions when the app quits (#7304).
//!
//! A confirmed quit used to exit the process with every session still open: no
//! `disconnect()` and no `Drop` ran. For most backends the OS cleans up — a
//! local shell dies with its PTY, a socket closes — but a Docker "new
//! container" session owns a container that only `disconnect()` stops, so each
//! quit left one running for good.
//!
//! [`SessionManager::close_local_sessions`] is the app teardown's answer: it
//! closes every session this process itself hosts, all at once, and waits a
//! bounded time for them. Sessions hosted by an agent are **not** closed: they
//! are meant to outlive the desktop, and dropping the transport on exit
//! detaches from them exactly as before.

use std::time::Duration;

use tracing::{info, warn};

use super::SessionManager;

/// What [`SessionManager::close_local_sessions`] achieved.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct QuitCloseOutcome {
    /// Sessions this process hosted when the teardown ran.
    pub local_sessions: usize,
    /// Whether every one of them finished closing within the bound.
    pub completed: bool,
}

impl SessionManager {
    /// Close every session hosted by this process and wait up to `timeout` for
    /// the closes to finish. Agent-hosted sessions are left running.
    ///
    /// The closes run concurrently, so one slow backend does not use up the
    /// others' time. A close still running at the bound is abandoned to the
    /// process exit; a Docker container it had not stopped yet carries its
    /// owner labels and is reaped at the next start.
    pub async fn close_local_sessions(&self, timeout: Duration) -> QuitCloseOutcome {
        let ids: Vec<String> = {
            let sessions = self.sessions.lock().await;
            sessions
                .iter()
                .filter(|(_, entry)| {
                    entry.remote_session_id.is_none() && entry.info.agent_id.is_none()
                })
                .map(|(id, _)| id.clone())
                .collect()
        };
        if ids.is_empty() {
            return QuitCloseOutcome {
                local_sessions: 0,
                completed: true,
            };
        }
        let mut closes = tokio::task::JoinSet::new();
        for id in &ids {
            let manager = self.clone();
            let id = id.clone();
            closes.spawn(async move {
                if let Err(e) = manager.close_session(&id).await {
                    warn!(session_id = %id, "Closing a session on quit failed: {e}");
                }
            });
        }
        let all_closed = async { while closes.join_next().await.is_some() {} };
        let completed = tokio::time::timeout(timeout, all_closed).await.is_ok();
        // A close still running keeps going until the process exits; dropping
        // the set would abort it half-way.
        closes.detach_all();
        if completed {
            info!(
                count = ids.len(),
                "Closed the local sessions on quit (#7304)"
            );
        } else {
            warn!(
                count = ids.len(),
                ?timeout,
                "Closing the local sessions on quit timed out; proceeding with exit (#7304)"
            );
        }
        QuitCloseOutcome {
            local_sessions: ids.len(),
            completed,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    use termihub_core::connection::{
        Capabilities, ConnectionType, ConnectionTypeRegistry, OutputReceiver, SettingsSchema,
    };
    use termihub_core::errors::SessionError;
    use termihub_core::files::FileBrowser;
    use termihub_core::monitoring::MonitoringProvider;

    use super::*;
    use crate::terminal::agent_manager::AgentRpcClient;
    use crate::test_support::FakeAgent;

    /// A connection whose `disconnect()` records that it ran, after `delay`.
    struct Closing {
        disconnected: Arc<AtomicBool>,
        delay: Duration,
    }

    #[async_trait::async_trait]
    impl ConnectionType for Closing {
        fn type_id(&self) -> &str {
            "closing"
        }
        fn display_name(&self) -> &str {
            "Closing"
        }
        fn settings_schema(&self) -> SettingsSchema {
            SettingsSchema { groups: vec![] }
        }
        fn capabilities(&self) -> Capabilities {
            Capabilities {
                monitoring: false,
                file_browser: false,
                graphical: false,
                resize: false,
                persistent: false,
                terminal: true,
                tunneling: false,
            }
        }
        async fn connect(&mut self, _: serde_json::Value) -> Result<(), SessionError> {
            Ok(())
        }
        async fn disconnect(&mut self) -> Result<(), SessionError> {
            tokio::time::sleep(self.delay).await;
            self.disconnected.store(true, Ordering::SeqCst);
            Ok(())
        }
        fn is_connected(&self) -> bool {
            true
        }
        fn write(&self, _: &[u8]) -> Result<(), SessionError> {
            Ok(())
        }
        fn resize(&self, _: u16, _: u16) -> Result<(), SessionError> {
            Ok(())
        }
        fn subscribe_output(&self) -> OutputReceiver {
            let (_tx, rx) = tokio::sync::mpsc::channel(1);
            rx
        }
        fn monitoring(&self) -> Option<&dyn MonitoringProvider> {
            None
        }
        fn file_browser(&self) -> Option<&dyn FileBrowser> {
            None
        }
    }

    fn manager() -> SessionManager {
        let agent: Arc<dyn AgentRpcClient> = Arc::new(FakeAgent::default());
        SessionManager::new(ConnectionTypeRegistry::new(), agent)
    }

    fn closing(delay: Duration) -> (Box<dyn ConnectionType>, Arc<AtomicBool>) {
        let flag = Arc::new(AtomicBool::new(false));
        (
            Box::new(Closing {
                disconnected: flag.clone(),
                delay,
            }),
            flag,
        )
    }

    #[tokio::test]
    async fn a_quit_disconnects_every_local_session() {
        // #7304: without this a Docker "new container" tab leaks its container.
        let manager = manager();
        let (a, a_closed) = closing(Duration::ZERO);
        let (b, b_closed) = closing(Duration::ZERO);
        manager.insert_test_session("a", a).await;
        manager.insert_test_session("b", b).await;

        let outcome = manager.close_local_sessions(Duration::from_secs(5)).await;

        assert_eq!(
            outcome,
            QuitCloseOutcome {
                local_sessions: 2,
                completed: true
            }
        );
        assert!(a_closed.load(Ordering::SeqCst));
        assert!(b_closed.load(Ordering::SeqCst));
        assert!(!manager.has_session("a").await);
        assert!(!manager.has_session("b").await);
    }

    #[tokio::test]
    async fn a_quit_leaves_agent_hosted_sessions_running() {
        // They outlive the desktop by design; closing one would end the remote
        // program the user expects to find again.
        let manager = manager();
        let (remote, remote_closed) = closing(Duration::ZERO);
        manager
            .insert_test_remote_session("remote", remote, "agent-1", "r1")
            .await;

        let outcome = manager.close_local_sessions(Duration::from_secs(5)).await;

        assert_eq!(outcome.local_sessions, 0);
        assert!(outcome.completed);
        assert!(!remote_closed.load(Ordering::SeqCst));
        assert!(manager.has_session("remote").await);
    }

    #[tokio::test(start_paused = true)]
    async fn a_stuck_close_cannot_hold_the_exit_and_does_not_starve_the_others() {
        let manager = manager();
        let (stuck, stuck_closed) = closing(Duration::from_secs(3600));
        let (quick, quick_closed) = closing(Duration::from_millis(10));
        manager.insert_test_session("stuck", stuck).await;
        manager.insert_test_session("quick", quick).await;

        let outcome = manager.close_local_sessions(Duration::from_secs(3)).await;

        assert_eq!(
            outcome,
            QuitCloseOutcome {
                local_sessions: 2,
                completed: false
            }
        );
        assert!(quick_closed.load(Ordering::SeqCst));
        assert!(!stuck_closed.load(Ordering::SeqCst));
    }
}
