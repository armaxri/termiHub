//! Resolving the existing container an attach connect targets
//! (#6588), and starting it when the user asked for that (#6993).
//!
//! An attach to a stopped container fails with the typed
//! [`ConnectFailureKind::NotRunning`](crate::errors::ConnectFailureKind)
//! error, and the failure screen offers **Start container and connect**. That
//! action reconnects with the one-shot `startStoppedContainer` setting, and
//! only then does the connect start the container. It never creates, removes
//! or changes one: it starts the container the user named, which already
//! exists, and attaches to it as usual. Because the start is part of the
//! connect, an agent-hosted Docker connection gets it too.
//!
//! The runtime is reached through the [`ExistingContainerEngine`] seam, so the
//! start-then-attach decision is testable without a live daemon.

use crate::util::quote_name::quote_name;
use tracing::{debug, info};

use crate::errors::{ConnectFailureKind, SessionError};

/// The connect setting that asks the connect to start a stopped attach
/// target. The failure screen's **Start container and connect** sets it for
/// one connect; it is never saved with a connection.
pub(crate) const START_STOPPED_SETTING: &str = "startStoppedContainer";

/// Whether the connect `settings` ask to start a stopped attach target.
pub(crate) fn start_stopped_requested(settings: &serde_json::Value) -> bool {
    settings
        .get(START_STOPPED_SETTING)
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
}

/// What an attach needs to know about its target container.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ContainerStatus {
    /// The container's full ID, when the runtime reported it.
    pub id: Option<String>,
    /// Whether the container is running.
    pub running: bool,
}

/// The container operations an attach connect needs — a seam so the
/// start-then-attach flow is testable without a live daemon.
#[async_trait::async_trait]
pub(crate) trait ExistingContainerEngine: Sync {
    /// Inspect the container `name` (a name or an ID).
    async fn inspect_status(&self, name: &str) -> Result<ContainerStatus, bollard::errors::Error>;

    /// Start the existing, stopped container `name`. The error is the
    /// runtime's own words.
    async fn start(&self, name: &str) -> Result<(), String>;
}

#[async_trait::async_trait]
impl ExistingContainerEngine for bollard::Docker {
    async fn inspect_status(&self, name: &str) -> Result<ContainerStatus, bollard::errors::Error> {
        let info = self.inspect_container(name, None).await?;
        Ok(ContainerStatus {
            running: info.state.as_ref().and_then(|s| s.running).unwrap_or(false),
            id: info.id,
        })
    }

    async fn start(&self, name: &str) -> Result<(), String> {
        self.start_container::<String>(name, None)
            .await
            .map_err(|e| e.to_string())
    }
}

/// Resolve the attach target `name` to the ID of its running container.
///
/// A missing container is [`ConnectFailureKind::NotFound`] and an unreachable
/// runtime [`ConnectFailureKind::RuntimeUnavailable`]. A stopped container is
/// [`ConnectFailureKind::NotRunning`] unless `start_if_stopped` is set: then it
/// is started and inspected again. A start that fails, or a container that
/// stops again at once, stays `NotRunning` and carries the runtime's words, so
/// the failure screen can show them.
pub(crate) async fn resolve_existing_container(
    engine: &dyn ExistingContainerEngine,
    name: &str,
    start_if_stopped: bool,
) -> Result<String, SessionError> {
    let status = engine
        .inspect_status(name)
        .await
        .map_err(|e| super::existing_container_inspect_error(name, &e))?;
    if status.running {
        return Ok(status.id.unwrap_or_else(|| name.to_string()));
    }
    if !start_if_stopped {
        return Err(super::existing_container_not_running(name));
    }

    info!(container = %name, "Starting the stopped container the user asked to start");
    let started = engine.start(name).await;
    // Inspect again either way: a start that raced another one reports an
    // error although the container now runs, and a container whose command
    // exits at once is stopped again although its start succeeded.
    let after = engine
        .inspect_status(name)
        .await
        .map_err(|e| super::existing_container_inspect_error(name, &e))?;
    if after.running {
        debug!(container = %name, "Container is running after the start");
        return Ok(after.id.unwrap_or_else(|| name.to_string()));
    }
    Err(match started {
        Err(e) => container_start_failed(name, &e),
        Ok(()) => SessionError::classified(
            ConnectFailureKind::NotRunning,
            format!(
                "Container {name} started but stopped again right away",
                name = quote_name(&name)
            ),
        ),
    })
}

/// The runtime could not start the stopped container `name` (#6993).
fn container_start_failed(name: &str, error: &str) -> SessionError {
    SessionError::classified(
        ConnectFailureKind::NotRunning,
        format!(
            "Could not start container {name}: {error}",
            name = quote_name(&name)
        ),
    )
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;

    /// A runtime holding one container, scripted per call.
    struct FakeEngine {
        /// Successive inspect results (`None`: no such container); the last
        /// one repeats.
        inspects: Mutex<Vec<Option<ContainerStatus>>>,
        start_result: Result<(), String>,
        starts: Mutex<Vec<String>>,
    }

    impl FakeEngine {
        fn new(inspects: Vec<Option<ContainerStatus>>, start_result: Result<(), String>) -> Self {
            Self {
                inspects: Mutex::new(inspects),
                start_result,
                starts: Mutex::new(Vec::new()),
            }
        }

        fn starts(&self) -> Vec<String> {
            self.starts.lock().unwrap().clone()
        }
    }

    #[async_trait::async_trait]
    impl ExistingContainerEngine for FakeEngine {
        async fn inspect_status(
            &self,
            _name: &str,
        ) -> Result<ContainerStatus, bollard::errors::Error> {
            let mut inspects = self.inspects.lock().unwrap();
            let next = if inspects.len() > 1 {
                inspects.remove(0)
            } else {
                inspects[0].clone()
            };
            next.ok_or_else(|| bollard::errors::Error::DockerResponseServerError {
                status_code: 404,
                message: "No such container: web".into(),
            })
        }

        async fn start(&self, name: &str) -> Result<(), String> {
            self.starts.lock().unwrap().push(name.to_string());
            self.start_result.clone()
        }
    }

    fn running(id: &str) -> Option<ContainerStatus> {
        Some(ContainerStatus {
            id: Some(id.to_string()),
            running: true,
        })
    }

    fn stopped() -> Option<ContainerStatus> {
        Some(ContainerStatus {
            id: Some("abc123".to_string()),
            running: false,
        })
    }

    #[tokio::test]
    async fn a_running_container_is_attached_without_a_start() {
        let engine = FakeEngine::new(vec![running("abc123")], Ok(()));
        let id = resolve_existing_container(&engine, "web", true)
            .await
            .unwrap();
        assert_eq!(id, "abc123");
        assert!(engine.starts().is_empty());
    }

    #[tokio::test]
    async fn a_stopped_container_is_not_started_unless_asked() {
        let engine = FakeEngine::new(vec![stopped()], Ok(()));
        let err = resolve_existing_container(&engine, "web", false)
            .await
            .unwrap_err();
        assert_eq!(
            err.connect_failure_kind(),
            Some(ConnectFailureKind::NotRunning)
        );
        assert_eq!(err.user_message(), "Container “web” is not running");
        assert!(engine.starts().is_empty(), "never starts without the user");
    }

    #[tokio::test]
    async fn a_stopped_container_is_started_then_attached_when_asked() {
        let engine = FakeEngine::new(vec![stopped(), running("abc123")], Ok(()));
        let id = resolve_existing_container(&engine, "web", true)
            .await
            .unwrap();
        assert_eq!(id, "abc123");
        assert_eq!(engine.starts(), vec!["web".to_string()]);
    }

    #[tokio::test]
    async fn a_failed_start_keeps_the_runtime_error() {
        let engine = FakeEngine::new(
            vec![stopped()],
            Err("Docker responded with status code 500: port is already allocated".to_string()),
        );
        let err = resolve_existing_container(&engine, "web", true)
            .await
            .unwrap_err();
        assert_eq!(
            err.connect_failure_kind(),
            Some(ConnectFailureKind::NotRunning)
        );
        assert_eq!(
            err.user_message(),
            "Could not start container “web”: Docker responded with status code 500: \
             port is already allocated"
        );
    }

    #[tokio::test]
    async fn a_start_error_on_a_container_that_now_runs_still_attaches() {
        let engine = FakeEngine::new(
            vec![stopped(), running("abc123")],
            Err("container already started".to_string()),
        );
        let id = resolve_existing_container(&engine, "web", true)
            .await
            .unwrap();
        assert_eq!(id, "abc123");
    }

    #[tokio::test]
    async fn a_container_that_stops_again_is_not_running() {
        let engine = FakeEngine::new(vec![stopped(), stopped()], Ok(()));
        let err = resolve_existing_container(&engine, "web", true)
            .await
            .unwrap_err();
        assert_eq!(
            err.connect_failure_kind(),
            Some(ConnectFailureKind::NotRunning)
        );
        assert!(err.user_message().contains("stopped again"));
    }

    #[tokio::test]
    async fn a_missing_container_is_not_found_and_never_started() {
        let engine = FakeEngine::new(vec![None], Ok(()));
        let err = resolve_existing_container(&engine, "web", true)
            .await
            .unwrap_err();
        assert_eq!(
            err.connect_failure_kind(),
            Some(ConnectFailureKind::NotFound)
        );
        assert!(engine.starts().is_empty());
    }

    #[test]
    fn the_start_setting_is_read_only_when_true() {
        assert!(start_stopped_requested(
            &serde_json::json!({ START_STOPPED_SETTING: true })
        ));
        assert!(!start_stopped_requested(
            &serde_json::json!({ START_STOPPED_SETTING: false })
        ));
        assert!(!start_stopped_requested(
            &serde_json::json!({ START_STOPPED_SETTING: "yes" })
        ));
        assert!(!start_stopped_requested(&serde_json::json!({})));
    }
}
