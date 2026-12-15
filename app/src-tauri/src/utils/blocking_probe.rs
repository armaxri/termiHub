//! Run a blocking host probe off the main thread (#6423).
//!
//! Tauri runs a synchronous `#[tauri::command]` on the main thread. On Windows
//! that thread also completes every webview IPC request and every fetch the
//! page makes from the app's own origin, so a probe that spawns an external
//! program (`docker info`, `podman info`, `cmd /c code --version`) froze the
//! whole app for as long as the program took. On a cold Windows runner the
//! first `docker info` took 20–60 s: the connection editor probes the container
//! runtimes when it opens, so its Save, every other IPC call and every
//! screenshot stalled until the probe returned.
//!
//! [`run_blocking_probe`] moves the probe to the blocking pool, so the main
//! thread stays free, and logs how long it took (a `WARN` past [`SLOW_PROBE`])
//! so a slow probe names itself in the app log.

use std::time::{Duration, Instant};

/// A probe slower than this is logged at `WARN`: a user waits on it.
pub const SLOW_PROBE: Duration = Duration::from_secs(2);

/// Run `probe` on the blocking pool and return its result.
///
/// `what` names the probe in the log. If the probe panics, `fallback` is
/// returned instead, the same answer as a probe that found nothing.
pub async fn run_blocking_probe<T, F>(what: &'static str, fallback: T, probe: F) -> T
where
    T: Send + 'static,
    F: FnOnce() -> T + Send + 'static,
{
    let started = Instant::now();
    let result = tauri::async_runtime::spawn_blocking(probe).await;
    log_probe_duration(what, started.elapsed());
    match result {
        Ok(value) => value,
        Err(err) => {
            tracing::warn!(probe = what, error = %err, "host probe failed");
            fallback
        }
    }
}

fn log_probe_duration(what: &'static str, elapsed: Duration) {
    let elapsed_ms = elapsed.as_millis() as u64;
    if is_slow(elapsed) {
        tracing::warn!(probe = what, elapsed_ms, "slow host probe");
    } else {
        tracing::debug!(probe = what, elapsed_ms, "host probe finished");
    }
}

fn is_slow(elapsed: Duration) -> bool {
    elapsed >= SLOW_PROBE
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;

    #[test]
    fn the_probe_runs_on_another_thread_than_its_caller() {
        // `block_on` polls the future on this thread, just as a synchronous
        // command runs on the main thread: a probe run inline would report it.
        let caller = thread::current().id();
        let probe_thread =
            tauri::async_runtime::block_on(run_blocking_probe("thread id", None, || {
                Some(thread::current().id())
            }));
        assert_ne!(probe_thread, Some(caller));
        assert!(probe_thread.is_some());
    }

    #[test]
    fn a_panicking_probe_returns_the_fallback() {
        let answer =
            tauri::async_runtime::block_on(run_blocking_probe("panics", false, || -> bool {
                panic!("probe exploded")
            }));
        assert!(!answer);
    }

    #[test]
    fn a_probe_past_the_threshold_counts_as_slow() {
        assert!(!is_slow(Duration::from_millis(1999)));
        assert!(is_slow(SLOW_PROBE));
        assert!(is_slow(Duration::from_secs(40)));
    }
}
