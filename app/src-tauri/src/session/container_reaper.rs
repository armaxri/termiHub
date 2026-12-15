//! Startup clean-up of Docker containers a previous run left behind (#7304).
//!
//! A Docker "new container" session owns its container and stops it on
//! disconnect. A crash, a kill or a quit that could not finish its teardown
//! leaves it running. The core backend labels every container it creates with
//! its owner, and [`termihub_core::backends::docker::reap_orphaned_containers`]
//! tears down the ones whose owner process is gone. This module runs that once
//! per start, off the startup path, and tells it which orphans to spare.
//!
//! Only containers carrying termiHub's ownership labels are ever considered —
//! never one the user created or one a session merely attached to.

use std::collections::HashSet;
use std::time::Duration;

use termihub_core::backends::docker::reap_orphaned_containers;
use termihub_core::config::ContainerRuntime;
use tracing::{debug, info};

use crate::app_tasks::AppTasks;
use crate::files::transfer::persist::PersistedTransfer;

/// How long one runtime may take to answer before the reaper gives up on it.
/// A missing runtime fails at once; this bounds a socket that hangs.
const RUNTIME_TIMEOUT: Duration = Duration::from_secs(20);

/// The containers the previous run's unfinished transfers still read from or
/// write into (#3585, #3586). They stay, even orphaned, so the user can resume
/// those transfers after the restart; deleting one could lose the only copy of
/// a file that was being downloaded.
pub fn transfer_container_ids(transfers: &[PersistedTransfer]) -> HashSet<String> {
    let mut ids = HashSet::new();
    for transfer in transfers {
        if let Some(docker) = &transfer.docker {
            ids.insert(docker.container_id.clone());
        }
        if let Some(id) = transfer
            .remote_source
            .as_ref()
            .and_then(|source| source.container_id.clone())
        {
            ids.insert(id);
        }
    }
    ids.retain(|id| !id.is_empty());
    ids
}

/// Reap orphaned containers of both runtimes in a background task owned by
/// `tasks`. Never blocks startup; a runtime that is not installed or not
/// running is skipped quietly.
pub fn spawn_orphan_reaper(tasks: &AppTasks, keep: HashSet<String>) {
    let cancel = tasks.cancellation_token();
    tasks.spawn(async move {
        for runtime in [ContainerRuntime::Docker, ContainerRuntime::Podman] {
            let reap = tokio::time::timeout(RUNTIME_TIMEOUT, reap_orphaned_containers(&runtime, &keep));
            tokio::select! {
                () = cancel.cancelled() => return,
                outcome = reap => match outcome {
                    Ok(Ok(0)) => debug!(?runtime, "No orphaned containers to reap"),
                    Ok(Ok(count)) => info!(
                        ?runtime,
                        count,
                        "Reaped containers left behind by a previous run (#7304)"
                    ),
                    Ok(Err(e)) => debug!(?runtime, "Container runtime not reaped: {e}"),
                    Err(_) => debug!(?runtime, "Container runtime did not answer the reaper in time"),
                },
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::transfer::persist::{PersistedDockerTarget, PersistedRemoteSource};

    fn transfer(json: serde_json::Value) -> PersistedTransfer {
        serde_json::from_value(json).expect("a persisted transfer")
    }

    fn base(id: &str) -> serde_json::Value {
        serde_json::json!({
            "transferId": id,
            "sessionId": "s",
            "direction": "download",
            "fileName": "f",
            "remotePath": "/f",
            "status": "paused",
            "transferred": 0,
            "total": 0,
            "resumeOffset": 0,
            "createdAtMs": 0,
            "updatedAtMs": 0,
        })
    }

    #[test]
    fn the_containers_of_unfinished_transfers_are_kept() {
        let mut target = transfer(base("a"));
        target.docker = Some(PersistedDockerTarget {
            container_id: "target-id".to_string(),
        });
        let mut source = transfer(base("b"));
        let mut remote: PersistedRemoteSource = serde_json::from_value(serde_json::json!({
            "sessionId": "s2",
            "path": "/src",
        }))
        .expect("a remote source");
        remote.container_id = Some("source-id".to_string());
        source.remote_source = Some(remote);
        let plain = transfer(base("c"));

        let keep = transfer_container_ids(&[target, source, plain]);
        assert_eq!(
            keep,
            HashSet::from(["target-id".to_string(), "source-id".to_string()])
        );
    }

    #[test]
    fn no_transfers_keep_nothing() {
        assert!(transfer_container_ids(&[]).is_empty());
    }
}
