//! Ownership labels for app-created containers, and the startup reaper of the
//! ones whose owner is gone (#7304).
//!
//! A Docker "new container" session creates a container that runs
//! `tail -f /dev/null` until the session's `disconnect()` stops it. A crash, a
//! kill or an exit that never reached `disconnect()` left that container
//! running for good: nothing recorded who created it, so nothing could clean it
//! up later without risking a container the user made themselves.
//!
//! Every container the app creates now carries labels naming its owner:
//!
//! | label | value |
//! | --- | --- |
//! | `com.termihub.managed` | `true` |
//! | `com.termihub.owner-pid` | the creating process's id |
//! | `com.termihub.owner-instance` | a per-process token (tells a reused pid apart) |
//! | `com.termihub.owner-host` | the machine the creating process ran on |
//! | `com.termihub.remove-on-exit` | the session's "Remove on exit" setting |
//!
//! At startup [`reap_orphaned_containers`] lists the containers carrying
//! `com.termihub.managed=true` and tears down those whose owner process no
//! longer exists — exactly as `disconnect()` would have: stop, and remove only
//! when "Remove on exit" was on.
//!
//! **Only the app's own containers.** A container without the labels is never
//! touched: one the user created, one a session merely exec'd into, and one
//! made by an older termiHub. A container owned by another machine (a shared
//! remote daemon) or by a process that is still alive (a second running
//! instance) is left alone too. When in doubt — a label that does not parse —
//! the container stays.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use bollard::container::ListContainersOptions;
use tracing::{debug, info, warn};

use crate::config::ContainerRuntime;
use crate::errors::SessionError;

/// Marks a container as created (and so owned) by termiHub.
pub const MANAGED_LABEL: &str = "com.termihub.managed";
/// The process id of the app instance that created the container.
pub const OWNER_PID_LABEL: &str = "com.termihub.owner-pid";
/// The creating process's instance token; see [`instance_token`].
pub const OWNER_INSTANCE_LABEL: &str = "com.termihub.owner-instance";
/// The host name of the machine the creating process ran on.
pub const OWNER_HOST_LABEL: &str = "com.termihub.owner-host";
/// Whether the owning session wanted the container removed when it ends.
pub const REMOVE_ON_EXIT_LABEL: &str = "com.termihub.remove-on-exit";

/// Who is asking: this process, as recorded on the containers it creates.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Owner {
    /// This process's id.
    pub pid: u32,
    /// This process's instance token.
    pub instance: String,
    /// This machine's host name.
    pub host: String,
}

impl Owner {
    /// The running process.
    pub fn current() -> Self {
        Self {
            pid: std::process::id(),
            instance: instance_token().to_string(),
            host: gethostname::gethostname().to_string_lossy().into_owned(),
        }
    }
}

/// A token unique to this process run. A pid alone is not: the OS reuses pids,
/// so a container left by a dead instance can carry the pid of the instance
/// that now reaps. The token tells the two apart.
fn instance_token() -> &'static str {
    static TOKEN: OnceLock<String> = OnceLock::new();
    TOKEN.get_or_init(|| format!("{:032x}", rand::random::<u128>()))
}

/// The ownership labels for a container `owner` creates.
pub fn owner_labels(owner: &Owner, remove_on_exit: bool) -> HashMap<String, String> {
    HashMap::from([
        (MANAGED_LABEL.to_string(), "true".to_string()),
        (OWNER_PID_LABEL.to_string(), owner.pid.to_string()),
        (OWNER_INSTANCE_LABEL.to_string(), owner.instance.clone()),
        (OWNER_HOST_LABEL.to_string(), owner.host.clone()),
        (REMOVE_ON_EXIT_LABEL.to_string(), remove_on_exit.to_string()),
    ])
}

/// What the reaper does with one orphaned container.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReapAction {
    /// The container's full id.
    pub container_id: String,
    /// Stop it first (it is still running).
    pub stop: bool,
    /// Remove it (the session had "Remove on exit" on).
    pub remove: bool,
}

/// Decide what to do with one container, from its labels and state. Pure.
///
/// `None` means "leave it alone", which is the answer whenever the container is
/// not provably an orphan of this machine's termiHub: no ownership labels, a
/// label that does not parse, another host, or an owner that is still alive.
/// A stopped container that is kept (`remove-on-exit=false`) needs nothing.
pub fn plan_reap(
    container_id: &str,
    labels: &HashMap<String, String>,
    running: bool,
    me: &Owner,
    pid_alive: &dyn Fn(u32) -> bool,
) -> Option<ReapAction> {
    if labels.get(MANAGED_LABEL).map(String::as_str) != Some("true") {
        return None;
    }
    if labels.get(OWNER_HOST_LABEL)? != &me.host {
        return None;
    }
    let owner_pid: u32 = labels.get(OWNER_PID_LABEL)?.parse().ok()?;
    let owner_instance = labels.get(OWNER_INSTANCE_LABEL)?;
    let remove: bool = labels.get(REMOVE_ON_EXIT_LABEL)?.parse().ok()?;

    let owner_gone = if owner_pid == me.pid {
        // Our own pid: ours if the token matches, else a dead predecessor whose
        // pid this process was given.
        owner_instance != &me.instance
    } else {
        !pid_alive(owner_pid)
    };
    if !owner_gone || !(running || remove) {
        return None;
    }
    Some(ReapAction {
        container_id: container_id.to_string(),
        stop: running,
        remove,
    })
}

/// Whether the process `pid` still exists on this machine.
#[cfg(unix)]
pub fn pid_alive(pid: u32) -> bool {
    let Ok(pid) = libc::pid_t::try_from(pid) else {
        return false;
    };
    if pid <= 0 {
        return false;
    }
    // SAFETY: signal 0 performs only the existence and permission check; it
    // sends nothing and touches no memory.
    let rc = unsafe { libc::kill(pid, 0) };
    rc == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

/// Whether the process `pid` still exists on this machine.
#[cfg(windows)]
pub fn pid_alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, WAIT_TIMEOUT};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
    };
    // SAFETY: plain Win32 calls on a handle this function owns and closes.
    unsafe {
        let handle = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
        if handle.is_null() {
            // Not there, or not ours to open. Treat "cannot tell" as alive only
            // when access was denied, so a foreign live process is never
            // mistaken for a dead owner.
            const ERROR_ACCESS_DENIED: i32 = 5;
            return std::io::Error::last_os_error().raw_os_error() == Some(ERROR_ACCESS_DENIED);
        }
        let alive = WaitForSingleObject(handle, 0) == WAIT_TIMEOUT;
        CloseHandle(handle);
        alive
    }
}

/// Tear down the containers of `runtime` that a termiHub process on this
/// machine created and that outlived it. Returns how many were reaped.
///
/// Errors only when the runtime cannot be reached or listed — the usual case on
/// a machine without Docker, so callers log it quietly. A single container that
/// cannot be stopped or removed is logged and skipped.
///
/// `keep` names containers (by full id) that must survive even as orphans: the
/// ones an unfinished transfer of the previous run still reads from or writes
/// into, which the user can resume after the restart (#3585).
pub async fn reap_orphaned_containers(
    runtime: &ContainerRuntime,
    keep: &HashSet<String>,
) -> Result<usize, SessionError> {
    let client = super::connect_to_runtime(runtime).await?;
    let containers = client
        .list_containers(Some(ListContainersOptions::<String> {
            all: true,
            filters: HashMap::from([("label".to_string(), vec![format!("{MANAGED_LABEL}=true")])]),
            ..Default::default()
        }))
        .await
        .map_err(|e| SessionError::SpawnFailed(format!("Failed to list containers: {e}")))?;

    let me = Owner::current();
    let mut reaped = 0;
    for container in containers {
        let Some(id) = container.id else { continue };
        if keep.contains(&id) {
            info!(container_id = %id, "Keeping an orphaned container an unfinished transfer uses");
            continue;
        }
        let labels = container.labels.unwrap_or_default();
        let running = container.state.as_deref() == Some("running");
        let Some(action) = plan_reap(&id, &labels, running, &me, &pid_alive) else {
            debug!(container_id = %id, "Managed container has a live owner or needs nothing");
            continue;
        };
        info!(
            container_id = %id,
            stop = action.stop,
            remove = action.remove,
            "Reaping a container left behind by a termiHub process that is gone (#7304)"
        );
        if action.stop && !action.remove {
            if let Err(e) = client
                .stop_container(&id, Some(bollard::container::StopContainerOptions { t: 5 }))
                .await
            {
                warn!(container_id = %id, "Failed to stop orphaned container: {e}");
                continue;
            }
        } else {
            // Stop + remove in one step, as `disconnect()` does for "Remove on exit".
            super::teardown_container(&client, &id, true).await;
        }
        reaped += 1;
    }
    Ok(reaped)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn me() -> Owner {
        Owner {
            pid: 100,
            instance: "me".to_string(),
            host: "box".to_string(),
        }
    }

    fn labels_of(pid: u32, instance: &str, host: &str, remove: bool) -> HashMap<String, String> {
        owner_labels(
            &Owner {
                pid,
                instance: instance.to_string(),
                host: host.to_string(),
            },
            remove,
        )
    }

    const DEAD: &dyn Fn(u32) -> bool = &|_| false;
    const ALIVE: &dyn Fn(u32) -> bool = &|_| true;

    #[test]
    fn a_container_without_ownership_labels_is_never_touched() {
        // The user's own container, an exec-into-existing target, or one made by
        // an older termiHub: no labels, no reaping — even with every owner dead.
        assert_eq!(plan_reap("c", &HashMap::new(), true, &me(), DEAD), None);
        let mut partial = labels_of(7, "x", "box", true);
        partial.remove(MANAGED_LABEL);
        assert_eq!(plan_reap("c", &partial, true, &me(), DEAD), None);
        // Someone else's label that merely looks similar.
        let foreign = HashMap::from([(MANAGED_LABEL.to_string(), "yes".to_string())]);
        assert_eq!(plan_reap("c", &foreign, true, &me(), DEAD), None);
    }

    #[test]
    fn a_dead_owners_running_container_is_stopped_and_removed_per_its_setting() {
        assert_eq!(
            plan_reap("c", &labels_of(7, "x", "box", true), true, &me(), DEAD),
            Some(ReapAction {
                container_id: "c".to_string(),
                stop: true,
                remove: true
            })
        );
        // "Remove on exit" off: stopped, kept.
        assert_eq!(
            plan_reap("c", &labels_of(7, "x", "box", false), true, &me(), DEAD),
            Some(ReapAction {
                container_id: "c".to_string(),
                stop: true,
                remove: false
            })
        );
    }

    #[test]
    fn a_live_owner_keeps_its_container() {
        // A second running instance's session.
        assert_eq!(
            plan_reap("c", &labels_of(7, "x", "box", true), true, &me(), ALIVE),
            None
        );
        // This very process's session (same pid, same token).
        assert_eq!(
            plan_reap("c", &labels_of(100, "me", "box", true), true, &me(), DEAD),
            None
        );
    }

    #[test]
    fn a_dead_predecessor_with_our_reused_pid_is_reaped() {
        assert!(plan_reap(
            "c",
            &labels_of(100, "before", "box", true),
            true,
            &me(),
            ALIVE
        )
        .is_some());
    }

    #[test]
    fn another_machines_container_is_left_alone() {
        // A shared remote daemon: that pid means nothing here.
        assert_eq!(
            plan_reap("c", &labels_of(7, "x", "other", true), true, &me(), DEAD),
            None
        );
    }

    #[test]
    fn a_stopped_container_is_only_removed_when_it_was_to_be_removed() {
        assert_eq!(
            plan_reap("c", &labels_of(7, "x", "box", true), false, &me(), DEAD),
            Some(ReapAction {
                container_id: "c".to_string(),
                stop: false,
                remove: true
            })
        );
        assert_eq!(
            plan_reap("c", &labels_of(7, "x", "box", false), false, &me(), DEAD),
            None
        );
    }

    #[test]
    fn labels_that_do_not_parse_leave_the_container_alone() {
        let mut bad_pid = labels_of(7, "x", "box", true);
        bad_pid.insert(OWNER_PID_LABEL.to_string(), "seven".to_string());
        assert_eq!(plan_reap("c", &bad_pid, true, &me(), DEAD), None);
        let mut bad_flag = labels_of(7, "x", "box", true);
        bad_flag.insert(REMOVE_ON_EXIT_LABEL.to_string(), "maybe".to_string());
        assert_eq!(plan_reap("c", &bad_flag, true, &me(), DEAD), None);
    }

    #[test]
    fn this_process_is_alive_and_a_made_up_pid_is_not() {
        assert!(pid_alive(std::process::id()));
        assert!(!pid_alive(u32::MAX));
    }

    #[test]
    fn the_current_owner_is_stable_within_a_process() {
        let a = Owner::current();
        assert_eq!(a, Owner::current());
        assert_eq!(a.pid, std::process::id());
        assert_eq!(a.instance.len(), 32);
    }
}
