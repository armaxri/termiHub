//! Local-machine process listing + termination via `sysinfo`.
//!
//! [`LocalProcessManager`] implements [`ProcessManager`] for the machine the
//! process runs on. It is used by the desktop's local-shell backend and by the
//! agent for its own host, mirroring how [`LocalCollector`](super::LocalCollector)
//! backs local monitoring.
//!
//! Cross-platform: `sysinfo` lists processes uniformly on every platform. Kill
//! is the one place platforms diverge — Unix delivers the exact requested
//! signal via [`sysinfo::Process::kill_with`]; Windows has no POSIX signals, so
//! only the terminating signals (TERM/KILL) are accepted and both terminate the
//! process ([`sysinfo::Process::kill`], which calls `TerminateProcess`). Any
//! other signal on Windows is a typed [`ProcessError::UnsupportedSignal`]. The mapping is
//! isolated in small, unit-tested functions so the "right signal to the right
//! pid" contract is verifiable without spawning a victim process.

use std::time::Duration;

use sysinfo::{Pid, ProcessesToUpdate, System, Users};

use crate::monitoring::process::{
    apply_query, KillSignal, ProcessError, ProcessInfo, ProcessListQuery, ProcessListing,
    ProcessManager,
};

/// Time to wait between the two CPU snapshots `sysinfo` needs to derive a
/// per-process CPU percentage. `sysinfo::MINIMUM_CPU_UPDATE_INTERVAL` is the
/// documented floor below which the second refresh reports 0.
fn cpu_settle_interval() -> Duration {
    // A hair above the documented minimum so the second refresh is always valid.
    sysinfo::MINIMUM_CPU_UPDATE_INTERVAL + Duration::from_millis(20)
}

/// [`ProcessManager`] for the local machine.
///
/// Stateless — each call builds a fresh `sysinfo::System` on a blocking thread,
/// so concurrent list/kill calls never share mutable refresh state.
#[derive(Debug, Clone, Default)]
pub struct LocalProcessManager;

impl LocalProcessManager {
    /// Create a local process manager.
    pub fn new() -> Self {
        Self
    }
}

/// Collect the local process list (blocking `sysinfo` work).
///
/// Refreshes twice, `cpu_settle_interval()` apart, so `cpu_usage()` reports a
/// real percentage rather than 0. Resolves each pid's owning user name. Returns
/// every process, uncapped and unsorted. The caller (an async `ProcessManager`)
/// runs this on a blocking thread.
fn collect_local_processes() -> Vec<ProcessInfo> {
    let mut sys = System::new();
    sys.refresh_processes(ProcessesToUpdate::All, true);
    std::thread::sleep(cpu_settle_interval());
    sys.refresh_processes(ProcessesToUpdate::All, true);

    let users = Users::new_with_refreshed_list();
    let total_memory = sys.total_memory(); // bytes

    sys.processes()
        .values()
        .map(|proc_| {
            let memory_bytes = proc_.memory();
            let memory_percent = if total_memory > 0 {
                memory_bytes as f64 / total_memory as f64 * 100.0
            } else {
                0.0
            };
            let user = proc_
                .user_id()
                .and_then(|uid| users.get_user_by_id(uid))
                .map(|u| u.name().to_string())
                .unwrap_or_default();
            ProcessInfo {
                pid: proc_.pid().as_u32(),
                name: proc_.name().to_string_lossy().to_string(),
                user,
                cpu_percent: proc_.cpu_usage() as f64,
                memory_percent,
                memory_kb: Some(memory_bytes / 1024),
            }
        })
        .collect()
}

/// Map a [`KillSignal`] to the `sysinfo` signal used on Unix.
///
/// Isolated + unit-tested so the signal choice is verifiable without
/// terminating a real process.
#[cfg(unix)]
fn to_sysinfo_signal(signal: KillSignal) -> sysinfo::Signal {
    use sysinfo::Signal;
    match signal {
        KillSignal::Term => Signal::Term,
        KillSignal::Kill => Signal::Kill,
        KillSignal::Int => Signal::Interrupt,
        KillSignal::Hup => Signal::Hangup,
        KillSignal::Quit => Signal::Quit,
        KillSignal::Stop => Signal::Stop,
        KillSignal::Cont => Signal::Continue,
        KillSignal::Usr1 => Signal::User1,
        KillSignal::Usr2 => Signal::User2,
    }
}

/// Reject a signal a Windows local process cannot receive.
///
/// Windows has no POSIX signals; the only operation is terminate, so only
/// signals that mean "terminate" are accepted. Compiled on every platform under
/// test so the policy is checked on any CI host.
#[cfg(any(windows, test))]
fn check_windows_signal(signal: KillSignal) -> Result<(), ProcessError> {
    if signal.supported_on_windows() {
        Ok(())
    } else {
        Err(ProcessError::UnsupportedSignal {
            signal,
            reason: "Windows can only terminate a local process (SIGTERM or SIGKILL)".to_string(),
        })
    }
}

/// Terminate `pid` with `signal` on the local machine (blocking `sysinfo` work).
///
/// Unix delivers the exact signal via `kill_with`; if the platform does not
/// know that signal (`kill_with` returns `None`) it is a typed
/// [`ProcessError::UnsupportedSignal`] — never a fallback to another signal.
/// Windows accepts only TERM/KILL, both of which terminate. Targets the exact
/// numeric pid only — never a name match.
fn kill_local_process(pid: u32, signal: KillSignal) -> Result<(), ProcessError> {
    // Reject an undeliverable signal before touching the process at all.
    #[cfg(windows)]
    check_windows_signal(signal)?;

    let mut sys = System::new();
    let sys_pid = Pid::from_u32(pid);
    sys.refresh_processes(ProcessesToUpdate::Some(&[sys_pid]), true);

    let Some(proc_) = sys.process(sys_pid) else {
        return Err(ProcessError::NotFound(pid));
    };

    #[cfg(unix)]
    {
        // `kill_with` returns `None` only if the platform does not know the
        // signal. Never substitute another signal: a user who asked for SIGCONT
        // must not get a terminate.
        let Some(delivered) = proc_.kill_with(to_sysinfo_signal(signal)) else {
            return Err(ProcessError::UnsupportedSignal {
                signal,
                reason: "this platform does not support the signal".to_string(),
            });
        };
        if delivered {
            Ok(())
        } else {
            Err(ProcessError::KillFailed {
                pid,
                message: format!("failed to deliver {} to process", signal.as_name()),
            })
        }
    }

    #[cfg(not(unix))]
    {
        // Windows: no POSIX signals — TERM and KILL (the only signals
        // `check_windows_signal` lets through) both terminate the process.
        if proc_.kill() {
            Ok(())
        } else {
            Err(ProcessError::KillFailed {
                pid,
                message: "failed to terminate process".to_string(),
            })
        }
    }
}

#[async_trait::async_trait]
impl ProcessManager for LocalProcessManager {
    async fn list_processes(
        &self,
        query: &ProcessListQuery,
    ) -> Result<ProcessListing, ProcessError> {
        let all = tokio::task::spawn_blocking(collect_local_processes)
            .await
            .map_err(|e| ProcessError::ListFailed(format!("process listing task failed: {e}")))?;
        // Filter and rank the whole list before the cap, so a memory query
        // surfaces the memory hogs rather than re-sorting a CPU top-N.
        Ok(ProcessListing::new(apply_query(all, query), query.sort_by))
    }

    async fn kill_process(&self, pid: u32, signal: KillSignal) -> Result<(), ProcessError> {
        tokio::task::spawn_blocking(move || kill_local_process(pid, signal))
            .await
            .map_err(|e| ProcessError::KillFailed {
                pid,
                message: format!("kill task failed: {e}"),
            })?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn signal_mapping_is_exact() {
        use sysinfo::Signal;
        let expected = [
            (KillSignal::Term, Signal::Term),
            (KillSignal::Kill, Signal::Kill),
            (KillSignal::Int, Signal::Interrupt),
            (KillSignal::Hup, Signal::Hangup),
            (KillSignal::Quit, Signal::Quit),
            (KillSignal::Stop, Signal::Stop),
            (KillSignal::Cont, Signal::Continue),
            (KillSignal::Usr1, Signal::User1),
            (KillSignal::Usr2, Signal::User2),
        ];
        assert_eq!(expected.len(), KillSignal::ALL.len());
        for (signal, sys) in expected {
            assert_eq!(to_sysinfo_signal(signal), sys, "{signal:?}");
        }
    }

    #[test]
    fn windows_accepts_only_terminating_signals() {
        for signal in KillSignal::ALL {
            let result = check_windows_signal(signal);
            if signal.supported_on_windows() {
                assert_eq!(result, Ok(()), "{signal:?}");
            } else {
                match result {
                    Err(ProcessError::UnsupportedSignal { signal: s, reason }) => {
                        assert_eq!(s, signal);
                        assert!(reason.contains("Windows"), "{reason}");
                    }
                    other => panic!("{signal:?} must be unsupported on Windows, got {other:?}"),
                }
            }
        }
    }

    /// End-to-end on a real child: the requested signal (not a fallback
    /// terminate) is what the process receives.
    #[cfg(unix)]
    #[tokio::test]
    async fn kill_delivers_the_requested_signal_to_a_real_process() {
        use std::os::unix::process::ExitStatusExt;
        let mut child = std::process::Command::new("sleep")
            .arg("30")
            .spawn()
            .expect("spawn sleep");
        let pid = child.id();
        LocalProcessManager::new()
            .kill_process(pid, KillSignal::Hup)
            .await
            .expect("deliver SIGHUP");
        let status = child.wait().expect("wait for child");
        // SIGHUP is 1 on every Unix.
        assert_eq!(status.signal(), Some(1), "{status:?}");
    }

    #[tokio::test]
    async fn list_processes_returns_capped_nonempty_list() {
        let mgr = LocalProcessManager::new();
        let procs = mgr
            .list_processes(&ProcessListQuery::default())
            .await
            .expect("local list should succeed")
            .processes;
        // The running test process itself guarantees at least one entry.
        assert!(!procs.is_empty(), "expected at least this test process");
        assert!(
            procs.len() <= crate::monitoring::process::MAX_PROCESSES,
            "list must be capped at MAX_PROCESSES"
        );
        // Sorted by descending CPU.
        for pair in procs.windows(2) {
            assert!(
                pair[0].cpu_percent >= pair[1].cpu_percent,
                "list must be sorted by descending CPU"
            );
        }
        // Every entry has a real pid and name.
        assert!(procs.iter().all(|p| p.pid > 0));
        assert!(procs.iter().all(|p| !p.name.is_empty()));
    }

    #[tokio::test]
    async fn memory_query_ranks_by_memory_and_filter_finds_this_process() {
        use crate::monitoring::process::ProcessSortKey;
        let mgr = LocalProcessManager::new();
        let listing = mgr
            .list_processes(&ProcessListQuery {
                sort_by: ProcessSortKey::Memory,
                filter: None,
            })
            .await
            .expect("local list should succeed");
        assert_eq!(listing.ranked_by, ProcessSortKey::Memory);
        for pair in listing.processes.windows(2) {
            assert!(pair[0].memory_percent >= pair[1].memory_percent);
        }

        // Filtering by our own pid finds this test process even when it is
        // not a top-50 consumer.
        let me = std::process::id();
        let listing = mgr
            .list_processes(&ProcessListQuery {
                sort_by: ProcessSortKey::Cpu,
                filter: Some(me.to_string()),
            })
            .await
            .expect("local list should succeed");
        assert!(listing.processes.iter().any(|p| p.pid == me));
    }

    #[tokio::test]
    async fn kill_nonexistent_pid_is_not_found() {
        let mgr = LocalProcessManager::new();
        // A pid that is astronomically unlikely to exist.
        let err = mgr
            .kill_process(4_000_000_000, KillSignal::Term)
            .await
            .expect_err("killing a nonexistent pid must error");
        assert_eq!(err, ProcessError::NotFound(4_000_000_000));
    }
}
