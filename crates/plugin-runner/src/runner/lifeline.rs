//! Ways the runner ends **without** the main loop (#7681).
//!
//! The main loop is also the thread that runs every plugin call. A plugin
//! stuck in `write_input`, `resize`, `create_backend` or `close` therefore
//! keeps it from ever seeing that the host is gone. Two mechanisms make sure
//! the runner still never outlives the host:
//!
//! * **Exit grace.** When the reader thread reaches end of stream or a
//!   violation, it arms [`arm_exit_grace`]: if the main loop has not ended the
//!   process within [`EXIT_GRACE`], a timer thread ends it hard.
//! * **Parent watch (macOS).** macOS has no `PR_SET_PDEATHSIG`, so
//!   [`watch_parent`] waits on a `kqueue` `EVFILT_PROC` / `NOTE_EXIT` for the
//!   parent from a dedicated thread (polling `getppid()` if the `kqueue` cannot
//!   be set up) and ends the process hard when the host dies, even if the
//!   channel somehow stays open.
//!
//! Linux keeps `PR_SET_PDEATHSIG` and Windows its kill-on-close job object; the
//! exit grace applies on every platform, for a host that closed the channel
//! but stays alive.
//!
//! "Hard" means [`hard_exit`]: `_exit` on Unix, `TerminateProcess` on Windows.
//! No destructor, `atexit` handler or DLL-detach routine runs, so plugin code
//! cannot block the exit.

use std::time::Duration;

/// How long the main loop gets to wind down by itself after the host closed
/// the channel (or broke the protocol) before the process ends hard. Matches
/// the host's own wait for a runner to exit before it kills it.
pub(crate) const EXIT_GRACE: Duration = Duration::from_secs(2);

/// End the process at once with `code`, running no destructor, `atexit`
/// handler or DLL-detach code a plugin could block.
pub(crate) fn hard_exit(code: i32) -> ! {
    #[cfg(unix)]
    {
        // SAFETY: `_exit` has no preconditions and never returns.
        unsafe { libc::_exit(code) }
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, TerminateProcess};
        // SAFETY: terminates this process; the pseudo handle needs no closing.
        // Exit codes are unsigned on Windows; ours are all small and positive.
        unsafe { TerminateProcess(GetCurrentProcess(), code as u32) };
        // Not reached: `TerminateProcess` on the current process does not
        // return. Should it ever, still never fall back to a clean exit.
        std::process::abort()
    }
}

/// Arm the exit grace: unless the process has ended by then, end it hard with
/// `code` after [`EXIT_GRACE`]. If the timer thread cannot be started, end it
/// hard right away: the host is gone, so nothing is lost.
pub(crate) fn arm_exit_grace(code: i32) {
    if !arm(EXIT_GRACE, move || hard_exit(code)) {
        hard_exit(code);
    }
}

/// Run `fire` on a dedicated thread after `grace`; `false` if the thread could
/// not be started.
pub(crate) fn arm(grace: Duration, fire: impl FnOnce() + Send + 'static) -> bool {
    std::thread::Builder::new()
        .name("plugin-runner-exit-grace".to_owned())
        .spawn(move || {
            std::thread::sleep(grace);
            fire();
        })
        .is_ok()
}

/// macOS: end the process hard as soon as the parent (the host) exits, from a
/// dedicated thread that never depends on the main loop. Call it first thing,
/// before the sandbox is applied. If the parent is already gone, the process
/// ends here.
#[cfg(target_os = "macos")]
pub(crate) fn watch_parent() {
    use super::exit;

    // SAFETY: `getppid` has no preconditions.
    let parent = unsafe { libc::getppid() };
    if parent == 1 {
        // Already re-parented to launchd: the host is gone.
        hard_exit(exit::OK);
    }
    // Registered here, on the calling thread, so a parent that dies from now
    // on is caught; one that died just before is caught by the `getppid`
    // check of the polling fallback (`kevent` refuses a dead pid).
    let queue = macos::exit_queue(parent);
    let spawned = std::thread::Builder::new()
        .name("plugin-runner-parent-watch".to_owned())
        .spawn(move || {
            if let Some(queue) = queue {
                macos::wait_for_exit(&queue);
            }
            // No queue, or waiting on it failed: poll instead.
            // SAFETY: `getppid` has no preconditions.
            while unsafe { libc::getppid() } == parent {
                std::thread::sleep(macos::POLL_INTERVAL);
            }
            hard_exit(exit::OK);
        });
    if spawned.is_err() {
        // Without a watcher the runner could outlive the host: refuse to run.
        hard_exit(exit::OK);
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use std::os::fd::{FromRawFd, OwnedFd};
    use std::os::raw::c_int;
    use std::time::Duration;

    /// How often the fallback re-checks `getppid()`.
    pub(super) const POLL_INTERVAL: Duration = Duration::from_millis(250);

    /// A `kqueue` with a one-shot `NOTE_EXIT` filter on `pid`; `None` if it
    /// could not be set up (including: `pid` already exited).
    pub(super) fn exit_queue(pid: libc::pid_t) -> Option<OwnedFd> {
        // SAFETY: `kqueue` has no preconditions.
        let raw = unsafe { libc::kqueue() };
        if raw < 0 {
            return None;
        }
        // SAFETY: a fresh descriptor from `kqueue`, owned from here on.
        let queue = unsafe { OwnedFd::from_raw_fd(raw) };
        let change = libc::kevent {
            ident: pid as usize,
            filter: libc::EVFILT_PROC,
            flags: libc::EV_ADD | libc::EV_ONESHOT,
            fflags: libc::NOTE_EXIT,
            data: 0,
            udata: std::ptr::null_mut(),
        };
        // SAFETY: one valid change, no event buffer, on a queue we own.
        let rc = unsafe {
            libc::kevent(
                fd(&queue),
                &change,
                1,
                std::ptr::null_mut(),
                0,
                std::ptr::null(),
            )
        };
        (rc == 0).then_some(queue)
    }

    /// Block until the watched process exits. Returns early only if waiting
    /// failed; the caller then falls back to polling.
    pub(super) fn wait_for_exit(queue: &OwnedFd) {
        loop {
            // SAFETY: `kevent` writes at most one event into `event`.
            let mut event: libc::kevent = unsafe { std::mem::zeroed() };
            // SAFETY: no changes, a one-event buffer, no timeout.
            let n = unsafe {
                libc::kevent(
                    fd(queue),
                    std::ptr::null(),
                    0,
                    &mut event,
                    1,
                    std::ptr::null(),
                )
            };
            if n > 0 && event.fflags & libc::NOTE_EXIT != 0 {
                return;
            }
            if n < 0 && std::io::Error::last_os_error().kind() != std::io::ErrorKind::Interrupted {
                return;
            }
        }
    }

    fn fd(queue: &OwnedFd) -> c_int {
        use std::os::fd::AsRawFd;
        queue.as_raw_fd()
    }
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc::channel;
    use std::time::Instant;

    use super::*;

    #[test]
    fn the_grace_timer_fires_after_the_grace_and_not_before() {
        let (tx, rx) = channel();
        let armed_at = Instant::now();
        assert!(arm(Duration::from_millis(150), move || {
            let _ = tx.send(Instant::now());
        }));
        let fired_at = rx
            .recv_timeout(Duration::from_secs(5))
            .expect("the timer fires");
        assert!(fired_at - armed_at >= Duration::from_millis(150));
    }

    /// Set in the child process of
    /// [`the_exit_grace_ends_a_process_whose_main_thread_is_stuck`].
    const CHILD_ENV: &str = "TERMIHUB_RUNNER_LIFELINE_CHILD";

    /// Child half: arm the real exit grace, then block this thread forever —
    /// a main loop stuck in a plugin call. Does nothing in a normal run.
    #[test]
    fn lifeline_child_blocks_after_arming() {
        if std::env::var_os(CHILD_ENV).is_none() {
            return;
        }
        arm_exit_grace(42);
        loop {
            std::thread::park();
        }
    }

    /// The exit grace ends the whole process, hard and with its code, while
    /// the main thread is stuck (#7681).
    #[test]
    fn the_exit_grace_ends_a_process_whose_main_thread_is_stuck() {
        let exe = std::env::current_exe().unwrap();
        let started = Instant::now();
        let mut child = std::process::Command::new(exe)
            .args([
                "--exact",
                "runner::lifeline::tests::lifeline_child_blocks_after_arming",
                "--test-threads=1",
            ])
            .env(CHILD_ENV, "1")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let deadline = started + EXIT_GRACE + Duration::from_secs(5);
        let status = loop {
            if let Some(status) = child.try_wait().unwrap() {
                break status;
            }
            if Instant::now() > deadline {
                // Kill only the child this test started.
                let _ = child.kill();
                let _ = child.wait();
                panic!("the exit grace did not end the stuck process");
            }
            std::thread::sleep(Duration::from_millis(20));
        };
        assert_eq!(status.code(), Some(42));
        assert!(started.elapsed() >= EXIT_GRACE);
    }

    /// macOS: the `kqueue` reports the exit of a watched process.
    #[cfg(target_os = "macos")]
    #[test]
    fn the_exit_queue_reports_a_watched_process_exiting() {
        let mut child = std::process::Command::new("/bin/sleep")
            .arg("30")
            .spawn()
            .unwrap();
        let queue = macos::exit_queue(child.id() as libc::pid_t).expect("a kqueue on the child");
        let (tx, rx) = channel();
        std::thread::spawn(move || {
            macos::wait_for_exit(&queue);
            let _ = tx.send(());
        });
        assert!(rx.recv_timeout(Duration::from_millis(200)).is_err());
        child.kill().unwrap();
        child.wait().unwrap();
        rx.recv_timeout(Duration::from_secs(5))
            .expect("NOTE_EXIT is reported");
    }

    /// macOS: a process that already exited cannot be watched; the caller
    /// then falls back to polling `getppid()`.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_process_that_already_exited_cannot_be_watched() {
        let mut child = std::process::Command::new("/usr/bin/true").spawn().unwrap();
        let pid = child.id() as libc::pid_t;
        child.wait().unwrap();
        assert!(macos::exit_queue(pid).is_none());
    }
}
