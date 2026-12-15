//! Transport abstraction traits for session I/O and process management.
//!
//! These traits represent the **only difference** between the desktop and agent
//! runtimes:
//!
//! - **Desktop** delivers output via Tauri events and spawns processes with
//!   `portable-pty`.
//! - **Agent** delivers output via JSON-RPC notifications and spawns processes
//!   through a daemon + Unix socket.
//!
//! The core crate defines *what* to do; consumers inject *how* by implementing
//! these traits. All methods are **synchronous** — the agent wraps calls with
//! `tokio::task::spawn_blocking` where needed (matching its existing pattern).
//!
//! Generics over these traits monomorphize at compile time, so there is no
//! dynamic dispatch overhead in hot paths.

use std::io::{Read, Write};

use crate::errors::SessionError;
use crate::session::shell::ShellCommand;

/// Output delivery mechanism — consumers inject their transport.
///
/// Desktop implementations emit Tauri events to the webview frontend.
/// Agent implementations send JSON-RPC notification frames over the
/// transport (stdio or TCP).
///
/// All methods take `&self` and are expected to be cheap (buffered I/O or
/// channel send). Implementations must be `Send + 'static` so the output
/// sink can be moved into a background reader thread.
pub trait OutputSink: Send + 'static {
    /// Deliver terminal output bytes to the frontend.
    ///
    /// `data` contains raw PTY output (potentially including ANSI escape
    /// sequences). The consumer is responsible for encoding (e.g., base64
    /// for JSON-RPC) if its transport requires it.
    fn send_output(&self, session_id: &str, data: Vec<u8>) -> Result<(), SessionError>;

    /// Notify the frontend that the session's process has exited.
    ///
    /// `exit_code` is `None` when the exit code could not be determined
    /// (e.g., the process was killed by a signal on Unix).
    fn send_exit(&self, session_id: &str, exit_code: Option<i32>) -> Result<(), SessionError>;

    /// Notify the frontend of a session-level error.
    ///
    /// This is for errors that occur *after* the session has been
    /// established (e.g., a read failure on the PTY). Pre-session errors
    /// are returned directly from the spawn call.
    fn send_error(&self, session_id: &str, message: &str) -> Result<(), SessionError>;
}

/// Handle to a spawned process — abstracts over `portable-pty` vs daemon.
///
/// Provides the minimal interface needed by the session manager to
/// interact with a running process: writing input, resizing the terminal,
/// checking liveness, and closing the session.
///
/// Implementations must be `Send` so the handle can be stored in the
/// session manager and accessed from Tauri command handlers or JSON-RPC
/// dispatch threads.
pub trait ProcessHandle: Send {
    /// Write input bytes to the process's stdin/PTY.
    ///
    /// `data` contains raw bytes (typically UTF-8 text or control
    /// sequences from the frontend's terminal emulator).
    fn write_input(&self, data: &[u8]) -> Result<(), SessionError>;

    /// Resize the process's PTY to the given dimensions.
    ///
    /// Called when the frontend terminal viewport changes size.
    fn resize(&self, cols: u16, rows: u16) -> Result<(), SessionError>;

    /// Gracefully close the process.
    ///
    /// Implementations should attempt a clean shutdown (e.g., closing the
    /// PTY master, sending SIGHUP) before forcefully killing the process.
    fn close(&self) -> Result<(), SessionError>;

    /// Check whether the process is still running.
    fn is_alive(&self) -> bool;
}

// ── LocalShell PTY injection ───────────────────────────────────────

/// Handles returned after a successful [`LocalShellSpawner::spawn`] call.
///
/// The caller stores the writer in `ConnectedState` (for `write()`),
/// hands the reader to the output-reader thread, and stores the closures
/// for resize and kill.
pub struct SpawnedShell {
    /// Synchronous writer for sending data to the shell's PTY input.
    pub writer: Box<dyn Write + Send>,
    /// Synchronous reader from the shell's PTY output.
    ///
    /// Consumed by the background reader thread spawned in `connect()`.
    pub reader: Box<dyn Read + Send>,
    /// Resize the PTY to the given `(cols, rows)`.
    pub resize: Box<dyn Fn(u16, u16) -> Result<(), SessionError> + Send + Sync>,
    /// Kill the shell process.
    ///
    /// Must be able to run concurrently with a thread blocked in
    /// [`wait_for_exit`](Self::wait_for_exit) — the native spawner backs this
    /// with an independent `portable_pty` killer handle (`clone_killer`).
    pub kill: Box<dyn Fn() + Send + Sync>,
    /// Block the calling thread until the shell process exits on its own.
    ///
    /// `connect()` runs this on a dedicated watcher thread. It is the reliable
    /// cross-platform signal that the shell ended (e.g. the user typed `exit`):
    /// on Unix the output reader also sees EOF when the child exits (the slave
    /// fd is closed), but **Windows ConPTY does not EOF the output pipe on
    /// child exit** (nor reliably when the master is later closed), so without
    /// this watcher a self-exited Windows shell was never reported as ended
    /// (issue #2704). When it returns, the watcher drives the end-of-session
    /// path directly. Returns once the child is gone — whether it exited itself
    /// or was terminated via [`kill`](Self::kill) — with the child's exit
    /// status, or `None` when it cannot be read (#5742).
    pub wait_for_exit: Box<dyn FnOnce() -> Option<i32> + Send>,
    /// Release the pseudoterminal master (best-effort).
    ///
    /// Called by the watcher once [`wait_for_exit`](Self::wait_for_exit)
    /// returns, to free the PTY and give the still-blocked reader a chance to
    /// unwind. Exit detection does **not** depend on it: the watcher already
    /// ended the session by dropping the output sender, because closing the
    /// master does not reliably EOF the reader on Windows ConPTY.
    pub close_pty: Box<dyn Fn() + Send + Sync>,
    /// Whether the shell's line editor is now reading input at a prompt
    /// (#5009), or `None` where that cannot be observed (Windows ConPTY,
    /// test doubles). The local backend types its shell-integration setup
    /// only once this reports `true`, so the setup is never echoed by the
    /// kernel ahead of the shell's own startup output.
    pub line_editor_reading: Option<Box<dyn Fn() -> bool + Send + Sync>>,
    /// Whether a program now reads a line with its echo off, a password or a
    /// code (#6014), or `None` where the terminal's settings cannot be read
    /// (Windows ConPTY has no echo flag to ask, test doubles). Read on demand
    /// only: nothing polls it.
    pub hidden_input: Option<Box<dyn Fn() -> bool + Send + Sync>>,
    /// What runs in the foreground of the shell's terminal now (#6804): the
    /// shell itself at its prompt, or the job it runs. `None` where that
    /// cannot be read (Windows ConPTY has no foreground process group, test
    /// doubles); the probe itself returns `None` when the ids are unknown.
    /// Read on demand only: nothing polls it.
    pub foreground_program:
        Option<Box<dyn Fn() -> Option<crate::connection::ForegroundProgram> + Send + Sync>>,
    /// Reads the shell's current working directory from the operating
    /// system (#5009), or `None` where that is not possible (test doubles).
    /// The local backend reports it as OSC 7, so the file browser follows the
    /// shell without anything being typed into it.
    pub cwd_probe: Option<Box<dyn Fn() -> Option<String> + Send + Sync>>,
    /// Called right after a resize. Where the resize reached a running
    /// command instead of the shell's line editor, re-sends `SIGWINCH` to
    /// the shell once it reads at its prompt again (#5096), so bash 3.2
    /// without `checkwinsize` picks up the new size. `None` where that is
    /// not possible (Windows ConPTY, test doubles).
    pub resize_catch_up: Option<Box<dyn Fn() + Send + Sync>>,
}

/// PTY / process spawn abstraction for the local shell backend.
///
/// # Production implementation
///
/// `NativeLocalShellSpawner` (in `core::backends::local_shell`) calls
/// `portable_pty::native_pty_system()` and spawns a real process.
///
/// # Test implementation
///
/// Inject a mock that returns in-memory pipes so unit tests never fork
/// a real PTY or process.
pub trait LocalShellSpawner: Send + Sync + 'static {
    /// Spawn the shell described by `command` and return I/O handles.
    ///
    /// `command` is fully resolved: program, arguments (including any
    /// shell-type-specific startup flags already added by the caller),
    /// environment variables, working directory, and PTY dimensions.
    fn spawn(&self, command: &ShellCommand) -> Result<SpawnedShell, SessionError>;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    // -- Mock implementations for compile-time trait verification ----------

    type OutputRecord = Vec<(String, Vec<u8>)>;
    type ExitRecord = Vec<(String, Option<i32>)>;
    type ErrorRecord = Vec<(String, String)>;

    /// Records all output sink calls for assertion.
    struct MockOutputSink {
        outputs: Arc<Mutex<OutputRecord>>,
        exits: Arc<Mutex<ExitRecord>>,
        errors: Arc<Mutex<ErrorRecord>>,
    }

    impl MockOutputSink {
        fn new() -> Self {
            Self {
                outputs: Arc::new(Mutex::new(Vec::new())),
                exits: Arc::new(Mutex::new(Vec::new())),
                errors: Arc::new(Mutex::new(Vec::new())),
            }
        }
    }

    impl OutputSink for MockOutputSink {
        fn send_output(&self, session_id: &str, data: Vec<u8>) -> Result<(), SessionError> {
            self.outputs
                .lock()
                .unwrap()
                .push((session_id.to_string(), data));
            Ok(())
        }

        fn send_exit(&self, session_id: &str, exit_code: Option<i32>) -> Result<(), SessionError> {
            self.exits
                .lock()
                .unwrap()
                .push((session_id.to_string(), exit_code));
            Ok(())
        }

        fn send_error(&self, session_id: &str, message: &str) -> Result<(), SessionError> {
            self.errors
                .lock()
                .unwrap()
                .push((session_id.to_string(), message.to_string()));
            Ok(())
        }
    }

    /// Minimal process handle mock.
    struct MockProcessHandle {
        alive: Arc<Mutex<bool>>,
    }

    impl ProcessHandle for MockProcessHandle {
        fn write_input(&self, _data: &[u8]) -> Result<(), SessionError> {
            Ok(())
        }

        fn resize(&self, _cols: u16, _rows: u16) -> Result<(), SessionError> {
            Ok(())
        }

        fn close(&self) -> Result<(), SessionError> {
            *self.alive.lock().unwrap() = false;
            Ok(())
        }

        fn is_alive(&self) -> bool {
            *self.alive.lock().unwrap()
        }
    }

    // -- OutputSink tests -------------------------------------------------

    #[test]
    fn output_sink_send_output() {
        let sink = MockOutputSink::new();
        sink.send_output("s1", b"hello".to_vec()).unwrap();
        let outputs = sink.outputs.lock().unwrap();
        assert_eq!(outputs.len(), 1);
        assert_eq!(outputs[0].0, "s1");
        assert_eq!(outputs[0].1, b"hello");
    }

    #[test]
    fn output_sink_send_exit_with_code() {
        let sink = MockOutputSink::new();
        sink.send_exit("s1", Some(0)).unwrap();
        let exits = sink.exits.lock().unwrap();
        assert_eq!(exits.len(), 1);
        assert_eq!(exits[0], ("s1".to_string(), Some(0)));
    }

    #[test]
    fn output_sink_send_exit_without_code() {
        let sink = MockOutputSink::new();
        sink.send_exit("s1", None).unwrap();
        let exits = sink.exits.lock().unwrap();
        assert_eq!(exits[0].1, None);
    }

    #[test]
    fn output_sink_send_error() {
        let sink = MockOutputSink::new();
        sink.send_error("s1", "read failed").unwrap();
        let errors = sink.errors.lock().unwrap();
        assert_eq!(errors.len(), 1);
        assert_eq!(errors[0], ("s1".to_string(), "read failed".to_string()));
    }

    // -- ProcessHandle tests ----------------------------------------------

    #[test]
    fn process_handle_write_input() {
        let handle = MockProcessHandle {
            alive: Arc::new(Mutex::new(true)),
        };
        handle.write_input(b"echo hello\n").unwrap();
    }

    #[test]
    fn process_handle_resize() {
        let handle = MockProcessHandle {
            alive: Arc::new(Mutex::new(true)),
        };
        handle.resize(120, 40).unwrap();
    }

    #[test]
    fn process_handle_close() {
        let handle = MockProcessHandle {
            alive: Arc::new(Mutex::new(true)),
        };
        assert!(handle.is_alive());
        handle.close().unwrap();
        assert!(!handle.is_alive());
    }

    #[test]
    fn process_handle_not_alive_after_close() {
        let handle = MockProcessHandle {
            alive: Arc::new(Mutex::new(true)),
        };
        handle.close().unwrap();
        assert!(!handle.is_alive(), "handle should not be alive after close");
    }

    // -- Trait object safety (OutputSink is object-safe) ------------------

    #[test]
    fn output_sink_is_object_safe() {
        // Verify OutputSink can be used as a trait object (dyn dispatch).
        let sink: Box<dyn OutputSink> = Box::new(MockOutputSink::new());
        sink.send_output("s1", b"data".to_vec()).unwrap();
    }

    // -- Send bound verification ------------------------------------------

    fn _assert_output_sink_send<T: OutputSink>() {}
    fn _assert_process_handle_send<T: ProcessHandle>() {}

    #[test]
    fn trait_bounds_compile() {
        _assert_output_sink_send::<MockOutputSink>();
        _assert_process_handle_send::<MockProcessHandle>();
    }
}
