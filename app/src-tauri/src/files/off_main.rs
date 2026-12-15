//! Run a blocking local-filesystem call off the main thread (#7306).
//!
//! Tauri runs a synchronous `#[tauri::command]` on the main thread, the thread
//! that paints the window and delivers every key press. A local filesystem
//! call is not always quick: a mapped network drive whose server is gone
//! answers only after the SMB timeout (tens of seconds), a stale NFS or sshfs
//! mount can hang for minutes, a sleeping external disk has to spin up, and
//! deleting a large folder takes as long as it takes. Run on the main thread,
//! any of these froze the whole window.
//!
//! Every local file command therefore runs its filesystem call here:
//!
//! - [`run`] moves the call to the blocking pool and waits for it without
//!   blocking any thread the UI needs. It is for calls that **change**
//!   something (delete, rename, write): they may legitimately take long, and
//!   giving up on one that keeps running would misreport what happened.
//! - [`run_within`] also gives up after a limit, for calls that only **read**
//!   (list a folder, stat, read a file). The user gets a typed `timeout`
//!   failure, worded by the file browser's failure catalog
//!   (`app/src/utils/fileOpError.ts`), instead of a listing that spins for as long
//!   as the drive stays silent. The abandoned call ends on its own when the
//!   operating system gives up; it changes nothing, so dropping its answer is
//!   safe.

use std::time::Duration;

use termihub_core::errors::FileErrorKind;

use crate::files::sftp::FILE_BROWSER_BACKEND;
use crate::utils::errors::TerminalError;

/// How long a read-only local filesystem call may take before the command
/// answers with a `timeout` failure. Generous for a huge folder on a slow
/// share, well under the minutes a dead mount can hang.
pub const LOCAL_READ_TIMEOUT: Duration = Duration::from_secs(30);

/// The limit for reading a whole file's **content**: a large file on a slow
/// but working share needs longer than a listing does.
pub const LOCAL_CONTENT_READ_TIMEOUT: Duration = Duration::from_secs(120);

/// A panicked or cancelled blocking task, as the command's error.
fn join_error(what: &str, err: impl std::fmt::Display) -> TerminalError {
    TerminalError::InternalError(format!("{what} did not finish: {err}"))
}

/// The failure of a read that did not answer within `limit`: a typed
/// [`FileErrorKind::Timeout`] naming the path, which the file browser words as
/// "… did not answer in time".
pub fn timed_out(what: &str, path: &str, limit: Duration) -> TerminalError {
    TerminalError::FileOperation {
        backend: FILE_BROWSER_BACKEND,
        kind: FileErrorKind::Timeout,
        message: format!(
            "{path} did not answer within {} seconds ({what}). \
             The drive or network share may be unavailable.",
            limit.as_secs()
        ),
    }
}

/// Run the blocking filesystem call `op` on the blocking pool and return its
/// result. `what` names the call in an internal error.
pub async fn run<T, F>(what: &'static str, op: F) -> Result<T, TerminalError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, TerminalError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(op)
        .await
        .map_err(|e| join_error(what, e))?
}

/// [`run`] for a call that only reads: after `limit` it answers with
/// [`timed_out`] for `path` and lets the call end on its own.
pub async fn run_within<T, F>(
    what: &'static str,
    path: &str,
    limit: Duration,
    op: F,
) -> Result<T, TerminalError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, TerminalError> + Send + 'static,
{
    match tokio::time::timeout(limit, tauri::async_runtime::spawn_blocking(op)).await {
        Ok(joined) => joined.map_err(|e| join_error(what, e))?,
        Err(_) => {
            tracing::warn!(
                what,
                limit_secs = limit.as_secs(),
                "local filesystem call timed out"
            );
            Err(timed_out(what, path, limit))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utils::errors::IpcErrorCode;
    use std::thread;
    use std::time::Instant;

    #[test]
    fn the_call_runs_on_another_thread_than_its_caller() {
        // `block_on` polls the future on this thread, just as a synchronous
        // command runs on the main thread: a call run inline would report it.
        let caller = thread::current().id();
        let ran_on =
            tauri::async_runtime::block_on(run("thread id", || Ok(thread::current().id())))
                .expect("call");
        assert_ne!(ran_on, caller);
        let ran_on = tauri::async_runtime::block_on(run_within(
            "thread id",
            "/x",
            Duration::from_secs(5),
            || Ok(thread::current().id()),
        ))
        .expect("call");
        assert_ne!(ran_on, caller);
    }

    #[test]
    fn the_calls_own_error_passes_through() {
        let err = tauri::async_runtime::block_on(run::<(), _>("fails", || {
            Err(TerminalError::InvalidParams("nope".into()))
        }))
        .expect_err("error");
        assert!(matches!(err, TerminalError::InvalidParams(_)));
    }

    #[test]
    fn a_panicking_call_is_an_internal_error_not_a_crash() {
        let err = tauri::async_runtime::block_on(run::<(), _>("explodes", || panic!("boom")))
            .expect_err("error");
        assert_eq!(err.code(), IpcErrorCode::InternalError);
    }

    /// A read on a drive that does not answer: the command returns a typed
    /// timeout after the limit, long before the call itself ends.
    #[test]
    fn a_read_that_hangs_answers_with_a_typed_timeout() {
        let (release, parked) = std::sync::mpsc::channel::<()>();
        let started = Instant::now();
        let err = tauri::async_runtime::block_on(run_within(
            "list the folder",
            "Z:\\share",
            Duration::from_millis(50),
            move || {
                // The dead drive: answers only when the test lets it.
                let _ = parked.recv();
                Ok(())
            },
        ))
        .expect_err("timeout");
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "the command must not wait for the hung call"
        );
        assert_eq!(err.code(), IpcErrorCode::Timeout);
        let TerminalError::FileOperation { kind, message, .. } = &err else {
            panic!("a file-operation failure, got {err:?}");
        };
        assert_eq!(*kind, FileErrorKind::Timeout);
        assert!(message.contains("Z:\\share"), "{message}");
        assert!(message.contains("may be unavailable"), "{message}");
        drop(release);
    }

    #[test]
    fn a_read_that_answers_in_time_returns_its_result() {
        let value =
            tauri::async_runtime::block_on(run_within("stat", "/x", LOCAL_READ_TIMEOUT, || Ok(7)))
                .expect("value");
        assert_eq!(value, 7);
    }
}
