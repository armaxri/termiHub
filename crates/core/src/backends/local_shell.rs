//! Local shell backend implementing [`ConnectionType`].
//!
//! Uses `portable-pty` for cross-platform PTY management via the injected
//! [`LocalShellSpawner`] trait. The default spawner (`NativeLocalShellSpawner`)
//! calls `portable_pty::native_pty_system()`; tests inject `MockLocalShellSpawner`
//! which returns in-memory pipes and never forks a real process.

use crate::connection::placeholder::example_placeholder;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use tracing::{debug, info, warn};

use crate::config::{home_directory, ShellConfig};
use crate::connection::editor_skeleton::{environment_group, options_group, EditorSkeleton};
use crate::connection::shared_fields;
use crate::connection::{
    Capabilities, Condition, ConnectionType, DirectoryFallback, FieldType, FilePathKind,
    GatedSetup, OutputReceiver, OutputSender, PromptProbe, SelectOption, SettingsField,
    SettingsSchema,
};
use crate::errors::SessionError;
use crate::files::{FileBrowser, LocalFileBrowser};
use crate::monitoring::{LocalMonitoringProvider, MonitoringProvider};
use crate::session::shell::{
    bash_env_setup_script, build_shell_command, detect_available_shells, detect_default_shell,
    detected_shell_path, osc7_setup_command, shell_kind, ShellCommand, BASH_SETUP_BOOTSTRAP,
    BASH_SETUP_ENV,
};
use crate::session::shell_start::{
    fall_back_from_missing_directory, missing_directory_notice, path_kind, program_verdict,
    shell_program_error, ProgramLookup, ProgramVerdict, ShellProgramProblem,
};
use crate::session::traits::{LocalShellSpawner, SpawnedShell};

use super::cwd_follow_thread::CwdFollowThread;
pub use super::local_shell_env::set_shell_env_override;
#[cfg(unix)]
use super::local_shell_exit::DRAIN_TIMEOUT;
use super::local_shell_exit::{ExitStatusSlot, ReaderDone, SETTLE_TIMEOUT};
use super::local_shell_ready::{ready_signal, ProbeGate, ReadySignal};
pub use super::local_shell_resize_nudge::MsysResizeNudge;
use super::local_shell_resize_nudge::ResizeNudge;
use super::local_shell_setup::{GatedHandle, TypedSetup};

use crate::output::early::EarlyOutput;
use tokio_util::sync::CancellationToken;

/// Parse the `envVars` key-value list from connection settings into a map of
/// environment variables to apply to the spawned shell.
///
/// Each entry is an object with `key`/`value` string fields (the shape produced
/// by the [`FieldType::KeyValueList`](crate::connection::FieldType) form widget).
/// Entries missing either field, or with an invalid name, are skipped (#6995).
/// On a duplicate key the last entry wins. Returns an empty map when the field
/// is absent or not an array.
fn parse_env_vars(settings: &serde_json::Value) -> HashMap<String, String> {
    super::env_list::parse_env_list(settings, "envVars", "local shell")
}

// ── NativeLocalShellSpawner ────────────────────────────────────────

/// Production spawner: opens a real PTY pair and forks a process using
/// `portable_pty::native_pty_system()`.
///
/// # Platform notes
///
/// `native_pty_system()` selects a platform-specific PTY backend:
///
/// - **Unix** — `openpty(3)` returns a master/slave pair; resizes go through
///   `TIOCSWINSZ`; the slave fd is closed in the parent after `spawn_command`
///   so the master sees EOF when the child exits.
/// - **Windows** — ConPTY (`CreatePseudoConsole`/`ResizePseudoConsole`) on
///   Windows 10 1809+; portable-pty falls back to WinPTY only when ConPTY is
///   unavailable. portable-pty prefers a `conpty.dll` next to the executable
///   over the inbox `kernel32` one: the Windows bundle ships Microsoft's
///   packaged `conpty.dll` + `OpenConsole.exe` there (#4121), because the
///   inbox host strips SIXEL/inline-image sequences. Without those files
///   (dev builds, tests) the inbox host is used; the notes below hold for
///   both hosts. ConPTY differs from Unix PTYs in three ways the rest of
///   this module relies on:
///
///   1. **Output is VT-processed by ConPTY itself.** The child writes legacy
///      console APIs (`WriteConsole`) which ConPTY translates into VT
///      sequences before they reach `reader`. The reader thread sees the
///      same byte stream as on Unix; no extra parsing is needed. VT the
///      child writes itself is re-rendered by the inbox host (which drops
///      DCS strings such as SIXEL) but forwarded verbatim by the sideloaded
///      OpenConsole host (#4121).
///   2. **Resize triggers a buffer re-flow.** `ResizePseudoConsole` fires a
///      synthetic `WINDOW_BUFFER_SIZE_EVENT` in the child, which most shells
///      (cmd, PowerShell) respond to by redrawing the prompt. This is louder
///      than Unix `TIOCSWINSZ` but is fire-and-forget — the call returns as
///      soon as the kernel queues the event.
///   3. **`kill()` terminates the ConPTY itself, not just the child.** On
///      drop, portable-pty calls `ClosePseudoConsole`, which closes the
///      pseudoconsole and signals the child via the normal shutdown path.
///      The reader thread observes EOF the same way as on Unix.
///   4. **The output pipe does NOT reach EOF when the child exits on its
///      own — nor reliably even when the pty master is closed.** Unlike a
///      Unix PTY — where closing the slave fd makes the master read EOF as
///      soon as the child exits — ConPTY keeps the reader blocked after a
///      self-exited child (e.g. the user typed `exit`), and closing the
///      pseudoconsole does not dependably unblock it either. Relying on
///      reader EOF therefore never reports the session as ended on Windows
///      (issue #2704). The backend closes this gap by watching the child
///      process directly (`SpawnedShell::wait_for_exit`) and, when it exits,
///      driving the end-of-session path itself rather than via the reader
///      (see the watcher in `connect()`); `SpawnedShell::close_pty` is only a
///      best-effort release of the ConPTY afterwards.
pub struct NativeLocalShellSpawner;

impl LocalShellSpawner for NativeLocalShellSpawner {
    fn spawn(
        &self,
        command: &crate::session::shell::ShellCommand,
    ) -> Result<SpawnedShell, SessionError> {
        self.spawn_with_resize_nudge(command, MsysResizeNudge::Detect)
    }
}

/// The PTY command for `command`: the app's environment, turned back into the
/// host's when the app runs as an AppImage (`host`, #7305), then the session's
/// own variables, which win.
pub(crate) fn pty_command(
    command: &crate::session::shell::ShellCommand,
    host: &crate::util::host_env::HostEnv,
) -> portable_pty::CommandBuilder {
    let mut cmd = portable_pty::CommandBuilder::new(&command.program);
    for arg in &command.args {
        cmd.arg(arg);
    }
    for (key, value) in host.changes() {
        match value {
            Some(value) => cmd.env(key, value),
            None => cmd.env_remove(key),
        }
    }
    // Empty outside a test-bridge build (#5055, see `local_shell_env`).
    for (key, value) in super::local_shell_env::shell_env_override() {
        cmd.env(key, value);
    }
    for (key, value) in &command.env {
        cmd.env(key, value);
    }
    if let Some(ref cwd) = command.cwd {
        cmd.cwd(cwd);
    }
    cmd
}

impl NativeLocalShellSpawner {
    /// [`spawn`](LocalShellSpawner::spawn) with a chosen resize nudge: the
    /// production spawn uses [`MsysResizeNudge::Detect`], which writes a
    /// harmless record after a resize only for a program on the MSYS runtime
    /// (#6078); the #6078 grid also measures [`MsysResizeNudge::Off`] as its
    /// control.
    pub fn spawn_with_resize_nudge(
        &self,
        command: &crate::session::shell::ShellCommand,
        resize_nudge: MsysResizeNudge,
    ) -> Result<SpawnedShell, SessionError> {
        use portable_pty::{native_pty_system, PtySize};

        let pty_system = native_pty_system();
        let pty_pair = pty_system
            .openpty(PtySize {
                rows: command.rows,
                cols: command.cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| SessionError::SpawnFailed(e.to_string()))?;

        let cmd = pty_command(command, crate::util::host_env::HostEnv::current());

        // Windows: a child inherits its parent's "ignore Ctrl+C" attribute, so
        // clear it first or `\x03` never interrupts the shell's foreground
        // program when termiHub itself was started with Ctrl+C disabled (#4981).
        if let Err(e) = crate::util::console_ctrl::restore_ctrl_c_for_children() {
            tracing::warn!("could not re-enable Ctrl+C for the shell's processes: {e}");
        }

        let child = pty_pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| SessionError::SpawnFailed(e.to_string()))?;
        drop(pty_pair.slave);

        let writer = pty_pair
            .master
            .take_writer()
            .map_err(|e| SessionError::SpawnFailed(e.to_string()))?;
        let reader = pty_pair
            .master
            .try_clone_reader()
            .map_err(|e| SessionError::SpawnFailed(e.to_string()))?;

        // Windows: portable-pty 0.9 creates the ConPTY with
        // PSUEDOCONSOLE_INHERIT_CURSOR, so conhost withholds all output until
        // its opening cursor-position query is answered. Answer it at the
        // reader seam, sharing the writer for the reply (#3974). The same
        // seam answers the DA1 query the sideloaded OpenConsole host sends
        // right after it (#4121), so both hosts start without a stall.
        #[cfg(windows)]
        let (writer, reader) = {
            use super::conpty_cursor::{CursorQueryAnswerer, SharedPtyWriter, SharedWriter};
            let shared: SharedPtyWriter = Arc::new(Mutex::new(writer));
            (
                SharedWriter(shared.clone()),
                CursorQueryAnswerer::new(reader, shared),
            )
        };

        // Unix: make the master non-blocking so a write parked on a child that
        // stopped reading stdin can be interrupted; Linux does not wake it
        // when the child is killed (#4394, see `pty_unix_io`).
        #[cfg(unix)]
        let interrupt = super::pty_unix_io::PtyInterrupt::default();
        #[cfg(unix)]
        let line_editor_reading: Option<Box<dyn Fn() -> bool + Send + Sync>>;
        #[cfg(not(unix))]
        let line_editor_reading: Option<Box<dyn Fn() -> bool + Send + Sync>> = None;
        #[cfg(unix)]
        let hidden_input: Option<Box<dyn Fn() -> bool + Send + Sync>>;
        // ConPTY has no echo flag to ask (#6014): the frontend reads the prompt.
        #[cfg(not(unix))]
        let hidden_input: Option<Box<dyn Fn() -> bool + Send + Sync>> = None;
        // What runs in the PTY's foreground (#6804): the shell at its prompt
        // or the job it runs. ConPTY has no foreground process group.
        #[cfg(not(unix))]
        let foreground_program: Option<
            Box<dyn Fn() -> Option<crate::connection::ForegroundProgram> + Send + Sync>,
        > = None;
        // The shell's directory, read from the OS (#5009): the PTY's
        // foreground process on Unix, else the shell process itself (on
        // Windows its innermost same-program descendant, #5014).
        let shell_pid = child.process_id();
        #[cfg(unix)]
        let foreground: Option<Arc<std::os::fd::OwnedFd>>;
        #[cfg(unix)]
        let foreground_program: Option<
            Box<dyn Fn() -> Option<crate::connection::ForegroundProgram> + Send + Sync>,
        >;
        // Set once the session ends, so a waiting resize catch-up gives up.
        #[cfg(unix)]
        let pty_closed = Arc::new(AtomicBool::new(false));
        #[cfg(unix)]
        let resize_catch_up: Option<Box<dyn Fn() + Send + Sync>>;
        #[cfg(not(unix))]
        let resize_catch_up: Option<Box<dyn Fn() + Send + Sync>> = None;
        #[cfg(unix)]
        let (writer, reader) = {
            use super::pty_unix_io::{nonblocking_poll_fd, InterruptibleWriter, PollingReader};
            let master_fd = pty_pair.master.as_raw_fd().ok_or_else(|| {
                SessionError::SpawnFailed("PTY master has no file descriptor".to_string())
            })?;
            let poll_fd = nonblocking_poll_fd(master_fd)
                .map_err(|e| SessionError::SpawnFailed(format!("PTY non-blocking setup: {e}")))?;
            let probe_fd = poll_fd.clone();
            line_editor_reading = Some(Box::new(move || {
                super::pty_unix_io::line_editor_reading(&probe_fd)
            }));
            let hidden_fd = poll_fd.clone();
            hidden_input = Some(Box::new(move || {
                super::pty_unix_io::hidden_input_reading(&hidden_fd)
            }));
            foreground = Some(poll_fd.clone());
            let program_fd = poll_fd.clone();
            foreground_program = Some(Box::new(move || {
                crate::connection::foreground_program::classify_foreground(
                    super::pty_unix_io::foreground_pgid(&program_fd),
                    // The shell leads its own session and process group.
                    shell_pid,
                    super::local_shell_cwd::process_name,
                )
            }));
            resize_catch_up = shell_pid.map(|pid| {
                let catch_up = super::pty_unix_winch::ResizeCatchUp::new(
                    poll_fd.clone(),
                    pid,
                    pty_closed.clone(),
                );
                Box::new(move || catch_up.after_resize()) as Box<dyn Fn() + Send + Sync>
            });
            (
                InterruptibleWriter {
                    inner: writer,
                    poll_fd: poll_fd.clone(),
                    interrupt: interrupt.clone(),
                },
                PollingReader {
                    inner: reader,
                    poll_fd,
                },
            )
        };

        // Master is stored behind an `Option` so `close_pty` can drop it,
        // releasing the pseudoterminal (a best-effort attempt to unblock the
        // reader; on Windows ConPTY this is not guaranteed — see note #4).
        let master = Arc::new(Mutex::new(Some(pty_pair.master)));

        // A killer handle split off from the child (`clone_killer`): it can
        // terminate the process from `kill()` even while the watcher thread is
        // blocked in `child.wait()` inside `wait_for_exit` (see the portable-pty
        // docs and note #4 on `NativeLocalShellSpawner`).
        let killer = Arc::new(Mutex::new(child.clone_killer()));

        let master_for_resize = master.clone();
        let master_for_close = master.clone();
        #[cfg(unix)]
        let closed_on_kill = pty_closed.clone();

        // An MSYS child loses the first key after a resize unless a harmless
        // record goes first (#6078).
        let writer: Box<dyn Write + Send> = Box::new(writer);
        let (writer, nudge) = if resize_nudge.applies_to(&command.program) {
            let nudge = ResizeNudge::new(writer);
            (nudge.writer(), Some(nudge))
        } else {
            (writer, None)
        };

        Ok(SpawnedShell {
            writer,
            reader: Box::new(reader),
            resize: Box::new(move |cols, rows| {
                let guard = master_for_resize.lock().map_err(|e| {
                    SessionError::Io(std::io::Error::other(format!("lock failed: {e}")))
                })?;
                match guard.as_ref() {
                    Some(m) => m
                        .resize(PtySize {
                            rows,
                            cols,
                            pixel_width: 0,
                            pixel_height: 0,
                        })
                        .map_err(|e| SessionError::Io(std::io::Error::other(e.to_string())))?,
                    // PTY already closed (the shell exited) — nothing to resize.
                    None => return Ok(()),
                }
                if let Some(nudge) = &nudge {
                    nudge.after_resize();
                }
                Ok(())
            }),
            kill: Box::new(move || {
                // Fail a write parked on the PTY before (and regardless of
                // whether) the kill wakes it (#4394).
                #[cfg(unix)]
                {
                    interrupt.interrupt();
                    closed_on_kill.store(true, Ordering::SeqCst);
                }
                if let Ok(mut k) = killer.lock() {
                    let _ = k.kill();
                }
            }),
            wait_for_exit: Box::new(move || {
                let mut child = child;
                // The shell's real status (#5742); a signalled death reads 1.
                // Windows codes above `i32::MAX` (NTSTATUS) keep their bits.
                child.wait().ok().map(|status| status.exit_code() as i32)
            }),
            close_pty: Box::new(move || {
                #[cfg(unix)]
                pty_closed.store(true, Ordering::SeqCst);
                if let Ok(mut guard) = master_for_close.lock() {
                    // Dropping the master closes the pseudoterminal (ConPTY on
                    // Windows), making the reader thread drain and hit EOF.
                    let _ = guard.take();
                }
            }),
            line_editor_reading,
            hidden_input,
            foreground_program,
            resize_catch_up,
            cwd_probe: Some(Box::new(move || {
                #[cfg(unix)]
                if let Some(pgid) = foreground
                    .as_deref()
                    .and_then(super::pty_unix_io::foreground_pgid)
                {
                    if let Some(cwd) = super::local_shell_cwd::process_cwd(pgid) {
                        return Some(cwd);
                    }
                }
                // No foreground process under ConPTY: the innermost shell
                // (past Git Bash's launcher) stands for it (#5014).
                #[cfg(windows)]
                return shell_pid.and_then(super::local_shell_cwd::innermost_shell_cwd);
                #[cfg(not(windows))]
                shell_pid.and_then(super::local_shell_cwd::process_cwd)
            })),
        })
    }
}

// ── ConnectedState ─────────────────────────────────────────────────

/// Internal state of an active shell connection.
struct ConnectedState {
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    resize: Box<dyn Fn(u16, u16) -> Result<(), SessionError> + Send + Sync>,
    kill: Box<dyn Fn() + Send + Sync>,
    alive: Arc<AtomicBool>,
    /// Set to `true` by a graceful [`disconnect()`](ConnectionType::disconnect)
    /// before the state is dropped, so the [`Drop`] guard below becomes a no-op.
    /// The graceful path and the guard must never both kill the child.
    disconnected: bool,
    /// The typed shell-integration setup, for bash / zsh (#5009).
    setup: Option<Arc<TypedSetup>>,
    /// The line-editor probe offered for the initial command (#5029).
    prompt_probe: Option<PromptProbe>,
    /// Behind `prompt_probe` for a shell that announces its line editor
    /// (#5455): sees the output and the user's keys.
    prompt_gate: Option<ProbeGate>,
    /// Re-sends a resize a running command got to bash at its next prompt
    /// (#5096); only for bash without the shell hook.
    resize_catch_up: Option<Box<dyn Fn() + Send + Sync>>,
    /// Whether a program reads a line with its echo off (#6014).
    hidden_input: Option<Box<dyn Fn() -> bool + Send + Sync>>,
    /// The starting directory this shell could not use (#6757).
    directory_fallback: Option<DirectoryFallback>,
    /// What runs in the PTY's foreground (#6804).
    foreground_program:
        Option<Box<dyn Fn() -> Option<crate::connection::ForegroundProgram> + Send + Sync>>,
}

impl Drop for ConnectedState {
    /// Best-effort synchronous teardown: guarantees the child
    /// process is killed even when the connected state is dropped WITHOUT a
    /// graceful [`disconnect()`](ConnectionType::disconnect) — a panic between
    /// spawn and store, an early `?` return, or a manager that forgets.
    ///
    /// Killing the child is a synchronous operation (`SIGKILL` via the killer
    /// handle split off in the spawner), so it is safe to do directly in `Drop`:
    /// no runtime is required, nothing is awaited, and nothing blocks — which is
    /// mandatory because `Drop` can run on a tokio worker thread where a
    /// `block_on` would panic or deadlock. Errors are swallowed by the `kill`
    /// closure itself, so this can never panic.
    ///
    /// When [`disconnect()`](ConnectionType::disconnect) already ran it set
    /// `disconnected = true` and this is a no-op, so the graceful path and this
    /// guard never both kill.
    fn drop(&mut self) {
        if self.disconnected {
            return;
        }
        self.alive.store(false, Ordering::SeqCst);
        (self.kill)();
    }
}

// ── LocalShell ─────────────────────────────────────────────────────

/// Local shell backend using a [`LocalShellSpawner`], implementing
/// [`ConnectionType`].
///
/// Generic over `S` so tests can inject a mock spawner without forking a
/// real PTY. The default is [`NativeLocalShellSpawner`], so callers that
/// just use `LocalShell::new()` get the production behaviour.
///
/// # Lifecycle
///
/// 1. Create with [`LocalShell::new()`] or [`LocalShell::with_spawner()`].
/// 2. Call [`connect()`](ConnectionType::connect) with settings JSON.
/// 3. Use [`write()`](ConnectionType::write),
///    [`resize()`](ConnectionType::resize),
///    [`subscribe_output()`](ConnectionType::subscribe_output) for I/O.
/// 4. Call [`disconnect()`](ConnectionType::disconnect) to clean up.
pub struct LocalShell<S: LocalShellSpawner = NativeLocalShellSpawner> {
    /// State is `None` when disconnected, `Some` when connected.
    state: Option<ConnectedState>,
    /// The output sender is stored so `subscribe_output()` can replace
    /// the channel. The reader thread also holds a reference and picks up
    /// the replacement on its next iteration.
    output_tx: Arc<Mutex<Option<OutputSender>>>,
    /// Holds the output produced between `connect` and the first
    /// `subscribe_output()`, so it reaches that subscriber (#4719).
    early_output: EarlyOutput,
    /// The current shell's exit status once it ended on its own (#5742).
    exit_status: Arc<ExitStatusSlot>,
    /// Local file browser capability.
    file_backend: LocalFileBrowser,
    /// Local-machine monitoring provider. Held in an `Arc` so
    /// [`monitoring_handle`](ConnectionType::monitoring_handle) can hand out an
    /// owned clone. Monitoring the local host needs no live session, so this is
    /// always present rather than created on `connect`.
    monitor: Arc<LocalMonitoringProvider>,
    /// Injected spawn strategy.
    spawner: S,
}

impl LocalShell<NativeLocalShellSpawner> {
    /// Create a new disconnected `LocalShell` using the native PTY spawner.
    pub fn new() -> Self {
        Self::with_spawner(NativeLocalShellSpawner)
    }
}

impl Default for LocalShell<NativeLocalShellSpawner> {
    fn default() -> Self {
        Self::new()
    }
}

impl<S: LocalShellSpawner> LocalShell<S> {
    /// Create a new disconnected `LocalShell` with an injected spawner.
    ///
    /// Useful in tests where `S = MockLocalShellSpawner`.
    pub fn with_spawner(spawner: S) -> Self {
        Self {
            state: None,
            output_tx: Arc::new(Mutex::new(None)),
            early_output: EarlyOutput::new(),
            exit_status: Arc::new(ExitStatusSlot::default()),
            file_backend: LocalFileBrowser::new(),
            monitor: Arc::new(LocalMonitoringProvider::new()),
            spawner,
        }
    }

    /// Tell the user the shell did not start in its configured directory
    /// (#6749): a dim line ahead of the shell's own output, so the fallback
    /// is never silent.
    fn announce_missing_directory(
        &self,
        missing: &std::path::Path,
        started_in: Option<&std::path::Path>,
    ) {
        warn!(missing = %missing.display(), "Starting directory not found, starting the shell in home");
        let sender = self.output_tx.lock().ok().and_then(|guard| guard.clone());
        if let Some(sender) = sender {
            // The channel was just opened, so there is room for one line.
            let _ = sender.try_send(missing_directory_notice(missing, started_in));
        }
    }
}

/// The structured [`DirectoryFallback`] for a shell started in `started_in`
/// because `missing` was not a directory (#6757).
fn directory_fallback_of(
    missing: &std::path::Path,
    started_in: Option<&std::path::Path>,
) -> DirectoryFallback {
    DirectoryFallback {
        missing: missing.display().to_string(),
        started_in: started_in.map(|dir| dir.display().to_string()),
    }
}

/// The directory fallback a local shell with `settings` gets on this host
/// (#6757), worked out the same way [`LocalShell::connect`] does.
///
/// For an agent: the shell itself runs in a session daemon, so the agent
/// reports the fallback in its `connection.create` result by checking the
/// same settings on the same host right after the shell started.
pub fn local_shell_directory_fallback(settings: &serde_json::Value) -> Option<DirectoryFallback> {
    let starting_directory = settings
        .get("startingDirectory")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(String::from)?;
    let config = ShellConfig {
        starting_directory: Some(starting_directory),
        ..ShellConfig::default()
    }
    .expand();
    let mut cwd_only = ShellCommand {
        program: String::new(),
        args: Vec::new(),
        env: Default::default(),
        cwd: config.starting_directory.map(std::path::PathBuf::from),
        cols: config.cols,
        rows: config.rows,
    };
    let missing = fall_back_from_missing_directory(&mut cwd_only, home_directory(), path_kind)?;
    Some(directory_fallback_of(&missing, cwd_only.cwd.as_deref()))
}

/// Check a custom shell path (a connection's `customShellPath`, or Settings ▸
/// Default shell ▸ Other shell…) without starting it (#7896).
///
/// The path goes through the same steps [`LocalShell::connect`] takes before
/// it spawns: `~`/`${VAR}` expansion, the shell command built from it, and the
/// program check. An empty path is [`ShellProgramProblem::NotFound`]: it names
/// no program.
pub fn check_custom_shell_path(path: &str) -> Result<(), ShellProgramProblem> {
    let path = path.trim();
    if path.is_empty() {
        return Err(ShellProgramProblem::NotFound);
    }
    let config = ShellConfig {
        shell: Some(path.to_string()),
        ..ShellConfig::default()
    }
    .expand();
    let command = build_shell_command(&config);
    match program_verdict(&command, &ProgramLookup::for_command(&command), path_kind) {
        ProgramVerdict::Spawn => Ok(()),
        ProgramVerdict::Refuse(problem) | ProgramVerdict::SpawnOrReport(problem) => Err(problem),
    }
}

/// The local shell settings schema for a given shell list (#6663).
///
/// `shells` are the offered shell kinds in order, `default_shell` is the one
/// labelled "(default)" and preselected, and `shell_path` names the binary each
/// kind runs (muted in the open list, #6327). [`LocalShell`] passes what this
/// machine detects; the desktop's connection-type fixture passes a fixed list
/// so the generated schema does not depend on the machine that generates it.
pub fn local_shell_settings_schema(
    shells: &[String],
    default_shell: Option<&str>,
    shell_path: impl Fn(&str) -> Option<String>,
) -> SettingsSchema {
    let mut shell_options: Vec<SelectOption> = shells
        .iter()
        .map(|s| {
            let label = if default_shell == Some(s.as_str()) {
                format!("{s} (default)")
            } else {
                s.clone()
            };
            SelectOption {
                value: s.clone(),
                label,
                // The binary this entry runs, muted in the open list (#6327).
                description: shell_path(s),
            }
        })
        .collect();

    shell_options.push(SelectOption {
        value: "custom".to_string(),
        label: "Custom...".to_string(),
        description: None,
    });

    // The shared editor skeleton (#9102): the shell to run is the
    // connection target; where and how it starts are Shell options.
    EditorSkeleton {
        connection: vec![
                    SettingsField {
                        key: "shell".to_string(),
                        label: "Shell".to_string(),
                        description: None,
                        help_text: None,
                        field_type: FieldType::Select {
                            options: shell_options,
                        },
                        required: true,
                        default: default_shell.map(|s| serde_json::json!(s)),
                        placeholder: None,
                        supports_env_expansion: false,
                        supports_tilde_expansion: false,
                        visible_when: None,
                    },
                    SettingsField {
                        key: "customShellPath".to_string(),
                        label: "Shell executable path".to_string(),
                        description: None,
                        help_text: None,
                        // A file, with a Choose file… button (#7896).
                        field_type: FieldType::FilePath {
                            kind: FilePathKind::File,
                        },
                        // Custom... names no shell without it (#9502).
                        required: true,
                        default: None,
                        placeholder: example_placeholder("/usr/local/bin/myshell"),
                        supports_env_expansion: true,
                        supports_tilde_expansion: true,
                        visible_when: Some(Condition {
                            field: "shell".to_string(),
                            equals: serde_json::json!("custom"),
                            ..Default::default()
                        }),
                    },
                    ],
        options: vec![
            options_group(
                "shell",
                "Shell",
                vec![
                    shared_fields::starting_directory("startingDirectory"),
                    SettingsField {
                        key: "initialCommand".to_string(),
                        label: "Initial command".to_string(),
                        description: Some("Command to run after the shell starts".to_string()),
                        help_text: None,
                        field_type: FieldType::Text,
                        required: false,
                        default: None,
                        placeholder: None,
                        supports_env_expansion: true,
                        supports_tilde_expansion: false,
                        visible_when: None,
                    },
                    SettingsField {
                        key: "shellIntegration".to_string(),
                        label: "Command marks (shell hook)".to_string(),
                        description: Some(
                            "Add a shell hook for command marks (OSC 133) and PowerShell's directory"
                                .to_string(),
                        ),
                        help_text: Some(
                            concat!(
                        "The file browser follows the shell's current directory without ",
                        "this: termiHub reads it from the operating system, and nothing is ",
                        "typed into your shell.\n\n",
                        "Turn this on for command marks — jumping between prompts, selecting ",
                        "or copying a command's output, and the success/failure marker next ",
                        "to each finished command. termiHub then types a small hook into ",
                        "bash or zsh once the prompt is up and keeps it off the screen, but ",
                        "the hook stays in the shell: it is in the shell's history, its ",
                        "functions show up in `set`, and PROMPT_COMMAND / precmd and PS1 are ",
                        "extended (bash also gets `shopt -s checkwinsize`). fish, cmd and PowerShell get it as a startup option ",
                        "instead, and Git Bash on Windows through its environment (typed ",
                        "only if your profile replaces PROMPT_COMMAND), so nothing is typed.\n\n",
                        "PowerShell: the file browser follows PowerShell's current directory ",
                        "only with this on. Its location is not the directory the operating ",
                        "system sees, so without the hook a `cd` in PowerShell is not ",
                        "followed. With it on, PowerShell's `prompt` and ",
                        "PSConsoleHostReadLine functions are wrapped and a few `$__th_` ",
                        "variables are set in the session.\n\n",
                        "Connections saved while this was on by default were switched off ",
                        "once when you updated; turn it back on here if you want it.",
                    )
                            .to_string(),
                        ),
                        field_type: FieldType::Boolean,
                        required: false,
                        default: Some(serde_json::json!(false)),
                        placeholder: None,
                        supports_env_expansion: false,
                        supports_tilde_expansion: false,
                        visible_when: None,
                    },
                ],
            ),
            environment_group(vec![shared_fields::environment_variables("envVars")]),
        ],
        ..Default::default()
    }
    .into_schema()
}

#[async_trait::async_trait]
impl<S: LocalShellSpawner> ConnectionType for LocalShell<S> {
    fn type_id(&self) -> &str {
        "local"
    }

    fn display_name(&self) -> &str {
        "Local shell"
    }

    fn settings_schema(&self) -> SettingsSchema {
        let default_shell = detect_default_shell();
        local_shell_settings_schema(
            &detect_available_shells(),
            default_shell.as_deref(),
            detected_shell_path,
        )
    }

    fn capabilities(&self) -> Capabilities {
        Capabilities {
            // Local-machine monitoring via the sysinfo-backed provider.
            monitoring: true,
            file_browser: true,
            graphical: false,
            resize: true,
            // Persistent so the agent spawns this backend inside the daemon
            // subprocess, giving each local-shell session a ring buffer that
            // survives tab detach/reattach (scrollback replay) and agent
            // restart. Matches SSH/Docker/Serial/WSL. The daemon path runs on
            // every platform (Unix domain socket on unix, named pipe on
            // windows — see `agent::daemon::transport`).
            persistent: true,
            terminal: true,
            // Local shell has no port-forwarding mechanism.
            tunneling: false,
        }
    }

    async fn connect(&mut self, settings: serde_json::Value) -> Result<(), SessionError> {
        if self.state.is_some() {
            return Err(SessionError::AlreadyExists("Already connected".to_string()));
        }

        // Parse settings into ShellConfig.
        // Fall back to legacy "shellType" key for old saved connections.
        let shell = settings
            .get("shell")
            .or_else(|| settings.get("shellType"))
            .and_then(|v| v.as_str())
            .map(String::from);

        // When "custom" is selected, use the customShellPath value instead.
        // An empty path names no program: refuse it rather than quietly
        // opening the default shell the user did not pick (#9502).
        let shell = if shell.as_deref() == Some("custom") {
            let path = settings
                .get("customShellPath")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    SessionError::classified(
                        crate::errors::ConnectFailureKind::NotFound,
                        "No shell program is set: Shell is Custom... but the shell \
                         executable path is empty",
                    )
                })?;
            Some(path.to_string())
        } else {
            shell
        };
        let starting_directory = settings
            .get("startingDirectory")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(String::from);
        let initial_command = settings
            .get("initialCommand")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(String::from);
        let has_initial_command = initial_command.is_some();
        // Off unless asked for: the directory is followed without it (#5009).
        let shell_integration = settings
            .get("shellIntegration")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let env = parse_env_vars(&settings);
        // Spawn at the size the frontend fitted, not a fixed 80x24 (#4102).
        let (cols, rows) = crate::config::terminal_size_from_settings(&settings);

        // Resolve effective shell name for OSC 7 injection below.
        let effective_shell = shell
            .clone()
            .or_else(detect_default_shell)
            .unwrap_or_else(|| "sh".to_string());

        let config = ShellConfig {
            shell: Some(effective_shell.clone()),
            starting_directory,
            initial_command,
            cols,
            rows,
            env,
        }
        .expand();

        let mut shell_cmd = build_shell_command(&config);

        // Check what the user typed before spawning, the same way on every OS
        // (#6749): a missing directory starts in home and says so below, a
        // shell program that cannot run fails with a typed kind.
        let missing_dir =
            fall_back_from_missing_directory(&mut shell_cmd, home_directory(), path_kind);
        let shell_program = shell_cmd.program.clone();
        let verdict = program_verdict(
            &shell_cmd,
            &ProgramLookup::for_command(&shell_cmd),
            path_kind,
        );
        if let ProgramVerdict::Refuse(problem) = verdict {
            return Err(shell_program_error(&shell_program, problem));
        }

        // Determine the shell-integration injection strategy (OSC 7 / 133).
        let (mut final_cmd, osc7_for_stdin) =
            apply_shell_integration(shell_cmd, &effective_shell, shell_integration);
        // Windows bash (Git Bash): hand the setup over through the
        // environment; the typed line is only the fallback (#5014).
        let bootstrapped = osc7_for_stdin.is_some() && uses_env_bootstrap(&effective_shell);
        if bootstrapped {
            bootstrap_bash_setup(&mut final_cmd);
        }

        info!(program = %final_cmd.program, "Spawning local shell");

        // Spawn PTY/process via injected spawner.
        let spawned = self.spawner.spawn(&final_cmd).map_err(|e| match verdict {
            // The lookup already knew the program was missing (#6749).
            ProgramVerdict::SpawnOrReport(problem) => shell_program_error(&shell_program, problem),
            _ => SessionError::SpawnFailed(e.to_string()),
        })?;

        let alive = Arc::new(AtomicBool::new(true));
        // A fresh slot per shell, so a reconnect never reports the last one.
        self.exit_status = Arc::new(ExitStatusSlot::default());

        // Set up the output channel. Its receiver is kept for the first subscriber, so output produced
        // before anyone subscribes waits there instead of being dropped (#4719).
        self.early_output.open(&self.output_tx);
        let directory_fallback = missing_dir.as_deref().map(|missing| {
            self.announce_missing_directory(missing, final_cmd.cwd.as_deref());
            directory_fallback_of(missing, final_cmd.cwd.as_deref())
        });

        let writer: Arc<Mutex<Box<dyn Write + Send>>> = Arc::new(Mutex::new(spawned.writer));
        // The shell-integration line typed into bash / zsh, hidden where the
        // line editor is observable (#5009).
        let observable = spawned.line_editor_reading.is_some();
        // Only where the line editor is observable can its mark be awaited,
        // and only the setup or an initial command needs it.
        let signal = if observable && (osc7_for_stdin.is_some() || has_initial_command) {
            ready_signal(&final_cmd.program)
        } else {
            ReadySignal::Canonical
        };
        let line_editor: Option<PromptProbe> = spawned.line_editor_reading.map(PromptProbe::from);
        // The initial command's probe without the setup (#5029): for a shell
        // that announces its line editor it also needs that mark (#5455).
        let prompt_gate = line_editor
            .clone()
            .filter(|_| {
                osc7_for_stdin.is_none() && has_initial_command && signal == ReadySignal::PasteMark
            })
            .map(ProbeGate::new);
        let setup = osc7_for_stdin.map(|line| {
            let setup = TypedSetup::new(
                line,
                observable,
                bootstrapped,
                signal,
                writer.clone(),
                self.output_tx.clone(),
            );
            setup.set_width(cols);
            setup
        });

        // Follow the shell's directory from the OS, reported as OSC 7 (#5009).
        let cwd_follow = spawned.cwd_probe.map(|probe| {
            CwdFollowThread::start(
                probe,
                super::local_shell_cwd::MIN_INTERVAL,
                self.output_tx.clone(),
                alive.clone(),
            )
        });

        // Spawn reader thread: bridges sync PTY reads to async tokio channel.
        let mut reader = spawned.reader;
        let reader_setup = setup.clone();
        let reader_gate = prompt_gate.clone();
        let reader_cwd = cwd_follow.clone();
        let alive_clone = alive.clone();
        let output_tx_clone = self.output_tx.clone();
        let reader_exit = self.exit_status.clone();
        // Lets the child-exit watcher wait for the last output (#5955).
        let reader_done = Arc::new(ReaderDone::default());
        let watcher_drain = reader_done.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            // Whether the PTY itself ended (EOF / read error), as opposed to the
            // session dropping its output sender.
            let mut pty_ended = false;
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => {
                        pty_ended = true;
                        break;
                    }
                    Ok(n) => {
                        let data = buf[..n].to_vec();
                        if let Some(gate) = &reader_gate {
                            gate.feed(&data);
                        }
                        // Clone the sender out of the guard and DROP the lock
                        // BEFORE the blocking send. `blocking_send` parks this
                        // thread under backpressure (full channel), so holding
                        // `output_tx` across it would stall any path that needs
                        // the same lock (teardown clearing the sender, or a
                        // disconnect) behind a reader that is itself blocked —
                        // a lockup where the session can neither drain nor be
                        // torn down. Senders are cheap to clone.
                        let sender = match output_tx_clone.lock() {
                            Ok(guard) => match guard.as_ref() {
                                Some(sender) => sender.clone(),
                                None => break,
                            },
                            Err(_) => break,
                        };
                        // Lock released above; the blocking send below can no
                        // longer stall other holders of `output_tx`.
                        let deliver = |data: Vec<u8>| match &reader_setup {
                            Some(setup) => setup.forward(data, &sender),
                            None => {
                                let _ = sender.blocking_send(data);
                            }
                        };
                        match &reader_cwd {
                            Some(cwd) => cwd.send(data, &sender, deliver),
                            None => deliver(data),
                        }
                    }
                    Err(_) => {
                        pty_ended = true;
                        break;
                    }
                }
            }
            // The PTY closes as the child exits: give the watcher a moment to
            // reap it, so the exit status is known before the output ends
            // (#5742).
            if pty_ended {
                reader_exit.wait_settled(SETTLE_TIMEOUT);
            }
            alive_clone.store(false, Ordering::SeqCst);
            if let Ok(mut guard) = output_tx_clone.lock() {
                *guard = None;
            }
            if let Some(cwd) = reader_cwd {
                cwd.stop();
            }
            reader_done.finish();
        });

        // Spawn a child-exit watcher: block until the shell process exits on
        // its own (e.g. the user typed `exit`), then drive the end-of-session
        // path DIRECTLY — do not wait for the output reader to notice.
        //
        // On Unix the reader thread sees EOF when the child exits (the slave fd
        // is closed) and runs the cleanup above, but Windows ConPTY does NOT
        // reliably EOF the reader when the child exits — nor even when the pty
        // master is later closed — so a reader-dependent scheme hangs the
        // session forever (issue #2704). Instead the watcher marks the
        // connection dead and drops the output sender itself: the exact signal
        // the reader-EOF path emits, which makes the session forwarder observe
        // the channel close and report the session ended. This is idempotent
        // with the reader's own EOF cleanup — whichever runs first ends the
        // session, the other is a no-op. `close_pty()` is then a best-effort
        // release of the ConPTY (and a chance to unblock the reader); exit
        // detection no longer depends on it. The watcher also returns when the
        // shell is terminated via `kill()` on `disconnect()`, so it never
        // outlives the session.
        let wait_for_exit = spawned.wait_for_exit;
        let close_pty = spawned.close_pty;
        let alive_for_watcher = alive.clone();
        let output_tx_for_watcher = self.output_tx.clone();
        let watcher_exit = self.exit_status.clone();
        std::thread::spawn(move || {
            let code = wait_for_exit();
            // Before the output ends, so the session owner reads it (#5742).
            watcher_exit.record(code);
            alive_for_watcher.store(false, Ordering::SeqCst);
            // On Unix the reader reaches EOF right after the child exits, but
            // the PTY may still hold the shell's last lines: let it forward
            // them before the output ends, so they arrive before the exit line
            // and are never dropped (#5955). ConPTY never EOFs the reader, so
            // Windows ends the output at once (#2704).
            #[cfg(unix)]
            watcher_drain.wait(DRAIN_TIMEOUT);
            #[cfg(not(unix))]
            drop(watcher_drain);
            if let Ok(mut guard) = output_tx_for_watcher.lock() {
                *guard = None;
            }
            close_pty();
        });

        // Type the shell-integration setup (bash / zsh; PowerShell, cmd and
        // fish already got theirs as startup arguments). Where the line
        // editor is observable it waits for the prompt so its echo can be
        // hidden (#5009); elsewhere it is typed now, as before. Failures are
        // non-fatal — the shell works without CWD tracking.
        if let Some(setup) = &setup {
            match &line_editor {
                _ if bootstrapped => setup.clone().type_unless_bootstrapped(alive.clone()),
                Some(reading) => setup
                    .clone()
                    .type_when_ready(reading.clone(), alive.clone()),
                None => setup.type_now(),
            }
        }
        // Without the typed setup, the line editor taking over the PTY is
        // also the initial command's cue (#5029), with its bracketed-paste
        // mark where the shell announces one (#5455). With the setup, the
        // prompt mark the setup brings is, so the command never lands between
        // the two.
        let prompt_probe = match &prompt_gate {
            Some(gate) => Some(gate.probe()),
            None => line_editor.filter(|_| setup.is_none() && has_line_editor(&effective_shell)),
        };

        // bash 3.2 re-reads the size after a command only with `checkwinsize`,
        // which the hook turns on (#5035). Without the hook, termiHub re-sends
        // a resize the command got (#5096). Other shells already handle it,
        // and zsh redraws a multi-line prompt badly on a needless SIGWINCH.
        let resize_catch_up = spawned
            .resize_catch_up
            .filter(|_| !shell_integration && shell_kind(&effective_shell) == "bash");

        self.state = Some(ConnectedState {
            writer,
            resize: spawned.resize,
            resize_catch_up,
            hidden_input: spawned.hidden_input,
            foreground_program: spawned.foreground_program,
            kill: spawned.kill,
            alive,
            disconnected: false,
            setup,
            prompt_probe,
            prompt_gate,
            directory_fallback,
        });

        Ok(())
    }

    /// Connect, honoring the cancellation token. Spawning a local
    /// PTY is fast and synchronous, so there is no long await to interrupt
    /// mid-connect; an *already*-cancelled token still short-circuits before
    /// the PTY is spawned, so cancellation is uniform across every backend.
    async fn connect_cancellable(
        &mut self,
        settings: serde_json::Value,
        cancel: Option<CancellationToken>,
    ) -> Result<(), SessionError> {
        super::race_connect(cancel, self.connect(settings)).await
    }

    async fn disconnect(&mut self) -> Result<(), SessionError> {
        if let Some(mut state) = self.state.take() {
            // Mark the graceful path so the `Drop` guard on `state` (which runs
            // when it goes out of scope at the end of this block) does not kill
            // the child a second time (double-teardown guard).
            state.disconnected = true;
            state.alive.store(false, Ordering::SeqCst);
            (state.kill)();
            // Clear the sender to signal the reader thread to stop.
            if let Ok(mut guard) = self.output_tx.lock() {
                *guard = None;
            }
            self.early_output.clear();
            debug!("Local shell disconnected");
        }
        Ok(())
    }

    fn is_connected(&self) -> bool {
        self.state
            .as_ref()
            .is_some_and(|s| s.alive.load(Ordering::SeqCst))
    }

    /// The starting directory the running shell could not use (#6757).
    fn directory_fallback(&self) -> Option<DirectoryFallback> {
        self.state.as_ref()?.directory_fallback.clone()
    }

    /// The shell's exit status once it ended on its own (#5742); `None`
    /// while it runs and after a deliberate disconnect.
    fn exit_code(&self) -> Option<i32> {
        self.state.as_ref().and_then(|_| self.exit_status.get())
    }

    /// Kill the child so a PTY write it stopped reading returns (#4394).
    ///
    /// A `write` parks in the kernel once the PTY input queue is full and the
    /// foreground program never reads stdin again. Closing our master fd from
    /// another thread does not wake that write, but ending the other side
    /// does:
    ///
    /// - **Unix** — the master is non-blocking and a write waits for room in
    ///   short bounded polls (`pty_unix_io`). `kill` first flags the PTY as
    ///   interrupted, so a waiting write gives up within one poll interval, then
    ///   sends `SIGHUP` to the shell (the session leader); the kernel hangs up
    ///   the terminal and signals its foreground process group. A plain
    ///   blocking write is not enough: Linux does not wake a master write
    ///   parked on a full queue when the slave is hung up and closed.
    /// - **Windows** — the console host drains the ConPTY input pipe into its
    ///   own buffer whether or not the child reads, so a write parks only if
    ///   the host itself stops reading. `kill` is `TerminateProcess` on the
    ///   shell; that returns the child-exit watcher from `wait_for_exit`, and
    ///   the watcher then runs `close_pty`, which drops the master
    ///   (`ClosePseudoConsole`). The host exits, the input pipe loses its
    ///   reader, and a parked `WriteFile` fails with a broken pipe (notes #3
    ///   and #4 on `NativeLocalShellSpawner`).
    ///
    /// `disconnect` kills again afterwards; a second kill of a dead child is
    /// harmless (the killer swallows the error).
    fn interrupt_io(&self) {
        if let Some(state) = self.state.as_ref() {
            state.alive.store(false, Ordering::SeqCst);
            (state.kill)();
        }
    }

    fn write(&self, data: &[u8]) -> Result<(), SessionError> {
        let state = self
            .state
            .as_ref()
            .ok_or_else(|| SessionError::NotRunning("Not connected".to_string()))?;
        // Input before the first prompt: the setup goes first, so it never
        // splits or swallows the user's command (#5009).
        if let Some(setup) = &state.setup {
            setup.before_input(data);
        }
        if let Some(gate) = &state.prompt_gate {
            gate.note_keys(data);
        }
        let mut writer = state.writer.lock().map_err(|e| {
            SessionError::Io(std::io::Error::other(format!("Failed to lock writer: {e}")))
        })?;
        writer.write_all(data).map_err(SessionError::Io)?;
        writer.flush().map_err(SessionError::Io)?;
        Ok(())
    }

    fn resize(&self, cols: u16, rows: u16) -> Result<(), SessionError> {
        let state = self
            .state
            .as_ref()
            .ok_or_else(|| SessionError::NotRunning("Not connected".to_string()))?;
        if let Some(setup) = &state.setup {
            setup.set_width(cols);
        }
        (state.resize)(cols, rows)?;
        if let Some(catch_up) = &state.resize_catch_up {
            catch_up();
        }
        Ok(())
    }

    fn subscribe_output(&self) -> OutputReceiver {
        self.early_output.subscribe(&self.output_tx)
    }

    fn monitoring(&self) -> Option<&dyn MonitoringProvider> {
        Some(self.monitor.as_ref() as &dyn MonitoringProvider)
    }

    fn monitoring_handle(&self) -> Option<Arc<dyn MonitoringProvider + Send + Sync>> {
        Some(self.monitor.clone() as Arc<dyn MonitoringProvider + Send + Sync>)
    }

    fn file_browser(&self) -> Option<&dyn FileBrowser> {
        Some(&self.file_backend)
    }

    fn process_manager(
        &self,
    ) -> Option<std::sync::Arc<dyn crate::monitoring::ProcessManager + Send + Sync>> {
        // The local process manager is stateless (each call builds a fresh
        // `sysinfo::System`), so a fresh handle per request is fine.
        Some(std::sync::Arc::new(
            crate::monitoring::LocalProcessManager::new(),
        ))
    }

    fn hidden_input(&self) -> Option<bool> {
        self.state
            .as_ref()?
            .hidden_input
            .as_ref()
            .map(|probe| probe())
    }

    fn foreground_program(&self) -> Option<crate::connection::ForegroundProgram> {
        self.state
            .as_ref()?
            .foreground_program
            .as_ref()
            .and_then(|probe| probe())
    }

    fn prompt_probe(&self) -> Option<PromptProbe> {
        self.state.as_ref()?.prompt_probe.clone()
    }

    fn prompt_probe_uncapped(&self) -> bool {
        self.state
            .as_ref()
            .is_some_and(|state| state.prompt_gate.is_some())
    }

    fn gated_setup(&self) -> Option<Arc<dyn GatedSetup>> {
        let setup = self.state.as_ref()?.setup.as_ref()?;
        setup
            .awaits_line_editor()
            .then(|| Arc::new(GatedHandle(setup.clone())) as Arc<dyn GatedSetup>)
    }
}

// ── Tests ──────────────────────────────────────────────────────────

/// Fold shell integration (OSC 7 CWD tracking / OSC 133 marks) into a
/// resolved shell command.
///
/// The injection is chosen by the shell's *kind* ([`shell_kind`]), so
/// path-valued shells (the agent's `/bin/bash`, `C:\...\pwsh.exe`) get the
/// same integration as their bare names (#3728). PowerShell (`powershell` /
/// `pwsh`), `cmd` and `fish` take the setup as startup flags so it runs
/// before the first prompt without echoing; every other shell gets it back as
/// the snippet to type via stdin (see [`TypedSetup`]). Returns `(command, stdin_setup)`.
/// Whether `shell` reads its prompt through a line editor that takes the
/// PTY out of canonical mode (readline, ZLE, fish's reader), so
/// `line_editor_reading` tells when it waits at its prompt (#5029). A plain
/// `sh` reads in canonical mode and would never report.
fn has_line_editor(shell: &str) -> bool {
    matches!(shell_kind(shell), "bash" | "zsh" | "fish")
}

fn apply_shell_integration(
    mut cmd: ShellCommand,
    shell: &str,
    shell_integration: bool,
) -> (ShellCommand, Option<&'static str>) {
    // Every shell starts untouched unless command marks are asked for
    // (#5009, #5017): bash/zsh/cmd are then followed from their process
    // directory. PowerShell's location is not its process directory, so
    // without the hook its `cd` is not followed — the maintainer's choice
    // over putting a hook into every PowerShell session.
    let setup = if shell_integration {
        osc7_setup_command(shell)
    } else {
        None
    };
    match shell_kind(shell) {
        "powershell" | "pwsh" => {
            if let Some(setup) = setup {
                cmd.args.push("-NoExit".to_string());
                cmd.args.push("-Command".to_string());
                cmd.args.push(setup.to_string());
            }
            (cmd, None)
        }
        "cmd" => {
            if let Some(setup) = setup {
                cmd.args.push("/K".to_string());
                cmd.args.push(setup.to_string());
            }
            (cmd, None)
        }
        // fish runs `--init-command` after its config files and before the
        // first prompt, so nothing is typed or echoed (#5009).
        "fish" => {
            if let Some(setup) = setup {
                cmd.args.push("--init-command".to_string());
                cmd.args.push(setup.to_string());
            }
            (cmd, None)
        }
        _ => (cmd, setup),
    }
}

/// Whether `shell` gets its shell-integration setup through the environment
/// rather than typed: bash on Windows, where ConPTY gives no way to hide a
/// typed line's echo (#5014). Unix hides the typed line instead.
fn uses_env_bootstrap(shell: &str) -> bool {
    cfg!(windows) && matches!(shell_kind(shell), "gitbash" | "bash")
}

/// Hand bash its shell-integration setup through the environment: the
/// [`BASH_SETUP_BOOTSTRAP`] runs it from `PROMPT_COMMAND` at the first
/// prompt, ahead of a `PROMPT_COMMAND` the user set themselves, and the
/// setup removes the bootstrap again (#5014).
fn bootstrap_bash_setup(cmd: &mut ShellCommand) {
    let theirs = cmd
        .env
        .get("PROMPT_COMMAND")
        .cloned()
        .or_else(|| std::env::var("PROMPT_COMMAND").ok())
        .filter(|pc| !pc.is_empty());
    let prompt_command = match theirs {
        Some(theirs) => format!("{BASH_SETUP_BOOTSTRAP};{theirs}"),
        None => BASH_SETUP_BOOTSTRAP.to_string(),
    };
    cmd.env.insert("PROMPT_COMMAND".to_string(), prompt_command);
    cmd.env.insert(
        BASH_SETUP_ENV.to_string(),
        bash_env_setup_script().to_string(),
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backends::local_shell_scratch_env::ScratchShellEnv;
    use crate::output::OUTPUT_CHANNEL_CAPACITY;
    use std::io::{Read, Write};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    use serial_test::serial;

    use crate::connection::validate_settings;
    use crate::session::shell::ShellCommand;
    use crate::session::traits::SpawnedShell;

    /// Generous, env-overridable ceiling for waiting on a spawned shell's first
    /// output in the PTY integration tests below.
    ///
    /// # Why this exists (#2498)
    ///
    /// The integration tests spawn a real shell, write a command, then wait for
    /// its echoed output on the async output channel. The wait is already a poll
    /// loop that returns the *instant* the expected marker arrives — but it was
    /// wrapped in a tight fixed 5s (cross-platform) / 15s (ConPTY) budget. Under
    /// a loaded Windows CI runner the first PTY output (shell startup + VT
    /// processing + echo) can legitimately arrive several seconds late, so that
    /// tight budget expired before the healthy-but-slow output showed up and the
    /// test flaked (`connect_and_receive_output`, `subscribe_output_replaces_previous`).
    ///
    /// This mirrors the agent-integration fix (#2492/#2494): reuse the same
    /// generous, env-overridable (`TERMIHUB_TEST_READY_TIMEOUT_SECS`) ceiling as
    /// the other readiness waits in the workspace. A fixed budget is a guess; a
    /// generous ceiling widens the window for a slow-but-live shell **without**
    /// slowing the passing path, because the poll loop returns as soon as the
    /// marker appears.
    ///
    /// The ceiling stays **bounded**, so the assertion stays genuine: a shell
    /// that never produces the expected output still FAILS once the deadline
    /// elapses — a real hang is never turned into a vacuous pass.
    ///
    /// A ceiling alone did not end the flake: the recurrence was not a slow
    /// shell but a `powershell.exe` cold start that stalled past the whole
    /// 60s. See [`integration_test_shell`] and `shell_startup_timeout`.
    fn pty_output_timeout() -> tokio::time::Duration {
        std::env::var("TERMIHUB_TEST_READY_TIMEOUT_SECS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .map(tokio::time::Duration::from_secs)
            .unwrap_or(tokio::time::Duration::from_secs(60))
    }

    /// Load-tolerant ceiling for a real shell's *startup* (spawn to first
    /// prompt), separate from [`pty_output_timeout`] for a command's output.
    ///
    /// Windows PowerShell 5.1's cold start on a fresh CI runner is slow and
    /// highly variable (#2498), so it gets its own, longer budget
    /// (`TERMIHUB_TEST_SHELL_STARTUP_TIMEOUT_SECS`). The wait returns as soon
    /// as the prompt appears; the ceiling only bounds a genuine hang.
    #[cfg(windows)]
    fn shell_startup_timeout() -> tokio::time::Duration {
        std::env::var("TERMIHUB_TEST_SHELL_STARTUP_TIMEOUT_SECS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .map(tokio::time::Duration::from_secs)
            .unwrap_or(tokio::time::Duration::from_secs(300))
    }

    /// Append output chunks from `rx` to `output` until `done` accepts the
    /// accumulated text (returns `true`), the channel closes, or `deadline`
    /// elapses (both return `false`).
    #[cfg(windows)]
    async fn read_output_until(
        rx: &mut crate::connection::OutputReceiver,
        output: &mut Vec<u8>,
        deadline: tokio::time::Duration,
        done: impl Fn(&str) -> bool,
    ) -> bool {
        tokio::time::timeout(deadline, async {
            while let Some(chunk) = rx.recv().await {
                output.extend_from_slice(&chunk);
                if done(&String::from_utf8_lossy(output)) {
                    return true;
                }
            }
            false
        })
        .await
        .unwrap_or(false)
    }

    /// Whether PowerShell has printed its first prompt: the OSC 133 `A`
    /// prompt-start mark from termiHub's shell integration, or the default
    /// `PS <path>>` prompt text as ConPTY renders it.
    #[cfg(windows)]
    fn powershell_prompt_shown(text: &str) -> bool {
        text.contains("\x1b]133;A")
            || text
                .rfind("PS ")
                .is_some_and(|start| text[start..].contains('>'))
    }

    /// One line per running `powershell.exe`: pid, run time, accumulated CPU
    /// time. Attached to a startup-timeout failure so a stalled process (CPU
    /// time flat) can be told apart from a slow one (CPU time climbing).
    #[cfg(windows)]
    fn powershell_process_snapshot() -> String {
        use sysinfo::{ProcessesToUpdate, System};

        let mut sys = System::new();
        sys.refresh_processes(ProcessesToUpdate::All, true);
        let lines: Vec<String> = sys
            .processes()
            .values()
            .filter(|p| p.name().eq_ignore_ascii_case("powershell.exe"))
            .map(|p| {
                format!(
                    "pid {} run {}s cpu {}ms",
                    p.pid(),
                    p.run_time(),
                    p.accumulated_cpu_time()
                )
            })
            .collect();
        if lines.is_empty() {
            "no powershell.exe running".to_string()
        } else {
            lines.join("; ")
        }
    }

    // ── MockLocalShellSpawner ────────────────────────────────────────

    /// Logs bytes written to the spawned process's stdin.
    struct LogWriter {
        log: Arc<Mutex<Vec<Vec<u8>>>>,
    }

    impl Write for LogWriter {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.log.lock().unwrap().push(buf.to_vec());
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    /// Blocks in `read()` until the sender is dropped (simulates a live process).
    ///
    /// When the sender is dropped (via `kill()`), `rx.recv()` returns `Err`,
    /// and `read()` returns `Ok(0)` (EOF), allowing the reader thread to exit cleanly.
    struct ChannelReader {
        rx: std::sync::mpsc::Receiver<Vec<u8>>,
        current: std::io::Cursor<Vec<u8>>,
    }

    impl Read for ChannelReader {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            loop {
                let n = self.current.read(buf)?;
                if n > 0 {
                    return Ok(n);
                }
                // Current buffer exhausted — wait for next chunk or EOF
                match self.rx.recv() {
                    Ok(chunk) => self.current = std::io::Cursor::new(chunk),
                    // Sender dropped → signal EOF
                    Err(_) => return Ok(0),
                }
            }
        }
    }

    struct MockLocalShellSpawner {
        /// When `true`, `spawn()` returns an error.
        should_fail: bool,
        /// Shared log of bytes written via the mock writer.
        write_log: Arc<Mutex<Vec<Vec<u8>>>>,
        /// Shared log of resize calls `(cols, rows)`.
        resize_log: Arc<Mutex<Vec<(u16, u16)>>>,
        /// Set to `true` when kill is invoked.
        killed: Arc<AtomicBool>,
        /// Number of times `kill` was invoked. Lets a test distinguish a single
        /// teardown from a double teardown (graceful `disconnect()` + Drop guard).
        kill_count: Arc<std::sync::atomic::AtomicUsize>,
        /// Dropping this sender signals EOF to the `ChannelReader`.
        reader_tx: Arc<Mutex<Option<std::sync::mpsc::SyncSender<Vec<u8>>>>>,
        /// Captures the environment of the last spawned command.
        captured_env: Arc<Mutex<Option<HashMap<String, String>>>>,
        /// Captures the working directory of the last spawned command.
        captured_cwd: Arc<Mutex<Option<Option<std::path::PathBuf>>>>,
        /// Captures the PTY size `(cols, rows)` of the last spawned command.
        captured_size: Arc<Mutex<Option<(u16, u16)>>>,
        /// Unblocks `wait_for_exit`. Sending on it (or dropping it) simulates
        /// the child process exiting — mirroring a real `exit` or `kill()`.
        /// Sends the exit status the mock child exits with (#5742).
        child_exit: Arc<Mutex<Option<std::sync::mpsc::Sender<i32>>>>,
        /// What the PTY says about hidden input (#6014); `None`: it cannot tell.
        hidden: Option<Arc<AtomicBool>>,
        /// What the PTY's foreground is (#6804); `None`: it cannot tell.
        foreground: Option<Arc<Mutex<Option<crate::connection::ForegroundProgram>>>>,
    }

    impl MockLocalShellSpawner {
        fn new() -> Self {
            Self {
                should_fail: false,
                write_log: Arc::new(Mutex::new(Vec::new())),
                resize_log: Arc::new(Mutex::new(Vec::new())),
                killed: Arc::new(AtomicBool::new(false)),
                kill_count: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
                reader_tx: Arc::new(Mutex::new(None)),
                captured_env: Arc::new(Mutex::new(None)),
                captured_cwd: Arc::new(Mutex::new(None)),
                captured_size: Arc::new(Mutex::new(None)),
                child_exit: Arc::new(Mutex::new(None)),
                hidden: None,
                foreground: None,
            }
        }

        fn failing() -> Self {
            Self {
                should_fail: true,
                ..Self::new()
            }
        }
    }

    impl LocalShellSpawner for MockLocalShellSpawner {
        fn spawn(&self, command: &ShellCommand) -> Result<SpawnedShell, SessionError> {
            if self.should_fail {
                return Err(SessionError::SpawnFailed("mock spawn failure".to_string()));
            }
            *self.captured_env.lock().unwrap() = Some(command.env.clone());
            *self.captured_cwd.lock().unwrap() = Some(command.cwd.clone());
            *self.captured_size.lock().unwrap() = Some((command.cols, command.rows));
            let write_log = self.write_log.clone();
            let resize_log = self.resize_log.clone();
            let killed = self.killed.clone();
            let kill_count = self.kill_count.clone();
            let reader_tx_slot = self.reader_tx.clone();
            let child_exit_for_kill = self.child_exit.clone();

            // Bounded-0 channel: no buffering; drop sender to signal EOF.
            let (tx, rx) = std::sync::mpsc::sync_channel::<Vec<u8>>(0);
            *reader_tx_slot.lock().unwrap() = Some(tx);

            // Exit channel: `wait_for_exit` blocks on the receiver until the
            // test signals a child exit (or the sender is dropped via kill).
            let (exit_tx, exit_rx) = std::sync::mpsc::channel::<i32>();
            *self.child_exit.lock().unwrap() = Some(exit_tx);

            Ok(SpawnedShell {
                writer: Box::new(LogWriter { log: write_log }),
                reader: Box::new(ChannelReader {
                    rx,
                    current: std::io::Cursor::new(Vec::new()),
                }),
                resize: Box::new(move |c, r| {
                    resize_log.lock().unwrap().push((c, r));
                    Ok(())
                }),
                kill: Box::new(move || {
                    killed.store(true, Ordering::SeqCst);
                    kill_count.fetch_add(1, Ordering::SeqCst);
                    // Drop the sender → ChannelReader.read() returns Ok(0) (EOF)
                    *reader_tx_slot.lock().unwrap() = None;
                    // Killing the process also ends the exit wait.
                    *child_exit_for_kill.lock().unwrap() = None;
                }),
                wait_for_exit: Box::new(move || {
                    // Blocks until the test signals an exit or the sender drops
                    // (a kill, whose status the mock cannot tell).
                    exit_rx.recv().ok()
                }),
                close_pty: Box::new(|| {
                    // Model Windows ConPTY faithfully: closing the pty master
                    // does NOT make the reader observe EOF (this is exactly what
                    // #2709's first attempt got wrong). Intentionally a no-op on
                    // the mock reader, so the reader NEVER EOFs and the session
                    // can only end via the watcher's direct signal.
                }),
                line_editor_reading: None,
                hidden_input: self.hidden.clone().map(|hidden| {
                    Box::new(move || hidden.load(Ordering::SeqCst))
                        as Box<dyn Fn() -> bool + Send + Sync>
                }),
                foreground_program: self.foreground.clone().map(|foreground| {
                    Box::new(move || foreground.lock().unwrap().clone())
                        as Box<
                            dyn Fn() -> Option<crate::connection::ForegroundProgram> + Send + Sync,
                        >
                }),
                cwd_probe: None,
                resize_catch_up: None,
            })
        }
    }

    fn valid_settings() -> serde_json::Value {
        let shells = detect_available_shells();
        let shell = shells.first().cloned().unwrap_or_else(|| "sh".to_string());
        serde_json::json!({ "shell": shell })
    }

    // ── Unit tests (no real PTY) ─────────────────────────────────────

    #[test]
    fn type_id() {
        let shell = LocalShell::new();
        assert_eq!(shell.type_id(), "local");
    }

    #[test]
    fn display_name() {
        let shell = LocalShell::new();
        assert_eq!(shell.display_name(), "Local shell");
    }

    #[test]
    fn capabilities() {
        let shell = LocalShell::new();
        let caps = shell.capabilities();
        assert!(caps.resize);
        // Local-machine monitoring is now supported.
        assert!(caps.monitoring);
        assert!(caps.file_browser);
        // Persistent so the agent runs local shells inside the daemon
        // subprocess on Unix, giving each session a ring buffer for
        // scrollback replay across detach/reattach.
        assert!(caps.persistent);
    }

    #[test]
    fn file_browser_returns_some() {
        let shell = LocalShell::new();
        assert!(shell.file_browser().is_some());
    }

    // Local-machine monitoring provider. Inverse of docker's
    // `monitoring_always_none`: the local shell now exposes a provider, and the
    // owned handle contract (a `Some` from `monitoring` implies a `Some` here)
    // must hold.
    #[test]
    fn monitoring_returns_some() {
        let shell = LocalShell::new();
        assert!(shell.monitoring().is_some());
    }

    #[test]
    fn monitoring_handle_returns_some() {
        let shell = LocalShell::new();
        assert!(shell.monitoring_handle().is_some());
    }

    #[test]
    fn not_connected_initially() {
        let shell = LocalShell::new();
        assert!(!shell.is_connected());
    }

    #[test]
    fn schema_has_shell_field() {
        let shell = LocalShell::new();
        let schema = shell.settings_schema();
        assert!(!schema.groups.is_empty());
        let fields = &schema.groups[0].fields;
        assert!(fields.iter().any(|f| f.key == "shell"));
    }

    #[test]
    fn schema_shell_options_not_empty() {
        let shell = LocalShell::new();
        let schema = shell.settings_schema();
        let shell_field = schema.groups[0]
            .fields
            .iter()
            .find(|f| f.key == "shell")
            .unwrap();
        if let FieldType::Select { options } = &shell_field.field_type {
            assert!(!options.is_empty(), "shell options should not be empty");
        } else {
            panic!("expected Select field type for shell");
        }
    }

    #[test]
    fn schema_default_shell_has_default_label() {
        let shell = LocalShell::new();
        let schema = shell.settings_schema();
        let shell_field = schema.groups[0]
            .fields
            .iter()
            .find(|f| f.key == "shell")
            .unwrap();
        if let FieldType::Select { options } = &shell_field.field_type {
            let default_shell = detect_default_shell();
            if let Some(ref ds) = default_shell {
                let default_opt = options.iter().find(|o| o.value == *ds);
                assert!(default_opt.is_some(), "default shell should be in options");
                assert!(
                    default_opt.unwrap().label.ends_with("(default)"),
                    "default shell label should end with '(default)', got: {}",
                    default_opt.unwrap().label
                );
            }
            for opt in options {
                if Some(opt.value.as_str()) != default_shell.as_deref() {
                    assert!(
                        !opt.label.contains("(default)"),
                        "non-default shell '{}' should not have '(default)' in label",
                        opt.value
                    );
                }
            }
        } else {
            panic!("expected Select field type for shell");
        }
    }

    #[test]
    fn schema_includes_custom_shell_option() {
        let shell = LocalShell::new();
        let schema = shell.settings_schema();
        let shell_field = schema.groups[0]
            .fields
            .iter()
            .find(|f| f.key == "shell")
            .unwrap();
        if let FieldType::Select { options } = &shell_field.field_type {
            let custom_opt = options.iter().find(|o| o.value == "custom");
            assert!(
                custom_opt.is_some(),
                "expected 'custom' option in shell select"
            );
            assert_eq!(custom_opt.unwrap().label, "Custom...");
        } else {
            panic!("expected Select field type for shell");
        }
    }

    #[test]
    fn schema_shell_options_carry_their_binary_path() {
        let shell = LocalShell::new();
        let schema = shell.settings_schema();
        let shell_field = schema.groups[0]
            .fields
            .iter()
            .find(|f| f.key == "shell")
            .unwrap();
        let FieldType::Select { options } = &shell_field.field_type else {
            panic!("expected Select field type for shell");
        };
        for opt in options {
            if opt.value == "custom" {
                // "Custom..." names no binary of its own.
                assert_eq!(opt.description, None);
            } else {
                // Each detected shell shows the binary it runs (#6327).
                assert_eq!(opt.description, detected_shell_path(&opt.value));
            }
        }
        #[cfg(unix)]
        for opt in options.iter().filter(|o| o.value != "custom") {
            let path = opt
                .description
                .as_deref()
                .expect("a found shell has a path");
            assert!(path.starts_with('/'), "{} -> {path}", opt.value);
        }
    }

    #[test]
    fn schema_has_custom_shell_path_field() {
        let shell = LocalShell::new();
        let schema = shell.settings_schema();
        let fields = &schema.groups[0].fields;
        let path_field = fields.iter().find(|f| f.key == "customShellPath");
        assert!(path_field.is_some(), "expected customShellPath field");
        let f = path_field.unwrap();
        assert!(f.supports_tilde_expansion);
        assert!(f.supports_env_expansion);
        assert!(
            f.visible_when.is_some(),
            "customShellPath should have visible_when condition"
        );
        // Required while shown, so an empty Custom... path blocks Save (#9502).
        assert!(f.required);
        let condition = f.visible_when.as_ref().unwrap();
        assert_eq!(condition.field, "shell");
        assert_eq!(condition.equals, serde_json::json!("custom"));
        // Picked with a file chooser, like Settings ▸ Other shell… (#7896).
        assert!(matches!(
            f.field_type,
            FieldType::FilePath {
                kind: FilePathKind::File
            }
        ));
    }

    #[test]
    fn schema_has_starting_directory() {
        let shell = LocalShell::new();
        let schema = shell.settings_schema();
        let dir_field = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == "startingDirectory");
        assert!(dir_field.is_some());
        let f = dir_field.unwrap();
        assert!(!f.required);
        assert!(f.supports_tilde_expansion);
        assert!(f.supports_env_expansion);
    }

    #[test]
    fn schema_has_initial_command() {
        let shell = LocalShell::new();
        let schema = shell.settings_schema();
        let cmd_field = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == "initialCommand");
        assert!(cmd_field.is_some());
        let f = cmd_field.unwrap();
        assert!(!f.required);
    }

    #[test]
    fn write_when_disconnected_errors() {
        let shell = LocalShell::new();
        let result = shell.write(b"hello");
        assert!(result.is_err());
    }

    #[test]
    fn resize_when_disconnected_errors() {
        let shell = LocalShell::new();
        let result = shell.resize(80, 24);
        assert!(result.is_err());
    }

    #[test]
    fn validation_missing_shell_fails() {
        let shell = LocalShell::new();
        let schema = shell.settings_schema();
        let settings = serde_json::json!({});
        let errors = validate_settings(&schema, &settings);
        assert!(!errors.is_empty());
        assert!(errors.iter().any(|e| e.field == "shell"));
    }

    #[test]
    fn validation_valid_settings_passes() {
        let shell = LocalShell::new();
        let schema = shell.settings_schema();
        let shells = detect_available_shells();
        if let Some(first_shell) = shells.first() {
            let settings = serde_json::json!({
                "shell": first_shell,
            });
            let errors = validate_settings(&schema, &settings);
            assert!(errors.is_empty(), "errors: {errors:?}");
        }
    }

    #[test]
    fn default_creates_disconnected() {
        let shell = LocalShell::default();
        assert!(!shell.is_connected());
    }

    // ── DI unit tests (use mock spawner, no real PTY) ────────────────

    #[tokio::test]
    async fn spawn_failure_propagates_as_connect_error() {
        let mut shell = LocalShell::with_spawner(MockLocalShellSpawner::failing());
        let result = shell.connect(valid_settings()).await;
        assert!(result.is_err(), "connect should fail when spawner fails");
        assert!(!shell.is_connected());
    }

    /// #6749: a missing starting directory starts the shell in home and says
    /// so in the terminal, the same way on every OS.
    #[tokio::test]
    async fn missing_starting_directory_starts_in_home_with_a_notice() {
        let mock = MockLocalShellSpawner::new();
        let captured_cwd = mock.captured_cwd.clone();
        let mut shell = LocalShell::with_spawner(mock);
        let gone = tempfile::tempdir().unwrap().path().join("build");
        let mut settings = valid_settings();
        settings["startingDirectory"] = gone.to_string_lossy().into_owned().into();
        shell.connect(settings).await.expect("connect");

        let cwd = captured_cwd.lock().unwrap().clone().expect("spawned");
        let home = home_directory().filter(|home| home.is_dir());
        assert_eq!(cwd, home, "the shell starts in home");

        let mut rx = shell.subscribe_output();
        let first = rx.try_recv().expect("the notice is the first output");
        let text = String::from_utf8_lossy(&first);
        assert!(
            text.contains("not found") && text.contains(&*gone.to_string_lossy()),
            "notice names the missing directory: {text:?}"
        );
        // #6757: the same fact, structured, for the desktop's strip.
        let fallback = shell.directory_fallback().expect("reported");
        assert_eq!(fallback.missing, gone.display().to_string());
        assert_eq!(
            fallback.started_in,
            home.map(|home| home.display().to_string())
        );
        shell.disconnect().await.ok();
        assert_eq!(shell.directory_fallback(), None, "cleared on disconnect");
    }

    /// #6757: the agent's settings-only check agrees with the shell's own.
    #[test]
    fn settings_only_directory_fallback_matches_connect() {
        let gone = tempfile::tempdir().unwrap().path().join("build");
        let fallback = local_shell_directory_fallback(&serde_json::json!({
            "startingDirectory": gone.to_string_lossy(),
        }))
        .expect("a missing directory falls back");
        assert_eq!(fallback.missing, gone.display().to_string());
        let home = home_directory().filter(|home| home.is_dir());
        assert_eq!(
            fallback.started_in,
            home.map(|home| home.display().to_string())
        );

        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            local_shell_directory_fallback(&serde_json::json!({
                "startingDirectory": dir.path().to_string_lossy(),
            })),
            None
        );
        assert_eq!(local_shell_directory_fallback(&serde_json::json!({})), None);
        assert_eq!(
            local_shell_directory_fallback(&serde_json::json!({ "startingDirectory": "" })),
            None
        );
    }

    /// #6749: an existing starting directory is used without a notice.
    #[tokio::test]
    async fn existing_starting_directory_gets_no_notice() {
        let mut shell = LocalShell::with_spawner(MockLocalShellSpawner::new());
        let dir = tempfile::tempdir().unwrap();
        let mut settings = valid_settings();
        settings["startingDirectory"] = dir.path().to_string_lossy().into_owned().into();
        shell.connect(settings).await.expect("connect");
        let mut rx = shell.subscribe_output();
        assert!(rx.try_recv().is_err(), "nothing written before the shell");
        assert_eq!(shell.directory_fallback(), None);
        shell.disconnect().await.ok();
    }

    /// #6749: a custom shell path that does not exist fails with a typed
    /// `not_found` naming it, before anything is spawned.
    #[tokio::test]
    async fn missing_custom_shell_fails_typed_without_spawning() {
        let mock = MockLocalShellSpawner::new();
        let captured_env = mock.captured_env.clone();
        let mut shell = LocalShell::with_spawner(mock);
        let missing = tempfile::tempdir().unwrap().path().join("mysh");
        let settings = serde_json::json!({
            "shell": "custom",
            "customShellPath": missing.to_string_lossy(),
        });
        let err = shell.connect(settings).await.expect_err("must fail");
        assert_eq!(
            err.connect_failure_kind(),
            Some(crate::errors::ConnectFailureKind::NotFound)
        );
        assert!(err.user_message().contains(&*missing.to_string_lossy()));
        assert!(captured_env.lock().unwrap().is_none(), "nothing spawned");
        assert!(!shell.is_connected());
    }

    /// #9502: Custom... with an empty (or blank, or absent) path fails with
    /// a typed `not_found`, never opening the default shell instead.
    #[tokio::test]
    async fn empty_custom_shell_path_is_refused_not_defaulted() {
        for settings in [
            serde_json::json!({ "shell": "custom", "customShellPath": "" }),
            serde_json::json!({ "shell": "custom", "customShellPath": "   " }),
            serde_json::json!({ "shell": "custom" }),
        ] {
            let mock = MockLocalShellSpawner::new();
            let captured_env = mock.captured_env.clone();
            let mut shell = LocalShell::with_spawner(mock);
            let err = shell.connect(settings).await.expect_err("must fail");
            assert_eq!(
                err.connect_failure_kind(),
                Some(crate::errors::ConnectFailureKind::NotFound)
            );
            assert!(err
                .user_message()
                .contains("shell executable path is empty"));
            assert!(captured_env.lock().unwrap().is_none(), "nothing spawned");
            assert!(!shell.is_connected());
        }
    }

    /// #6749: a custom shell file without execute permission is typed
    /// `permission_denied`.
    #[cfg(unix)]
    #[tokio::test]
    async fn non_executable_custom_shell_fails_as_permission_denied() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let program = dir.path().join("mysh");
        std::fs::write(&program, b"#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o644)).unwrap();
        let mut shell = LocalShell::with_spawner(MockLocalShellSpawner::new());
        let settings = serde_json::json!({
            "shell": "custom",
            "customShellPath": program.to_string_lossy(),
        });
        let err = shell.connect(settings).await.expect_err("must fail");
        assert_eq!(
            err.connect_failure_kind(),
            Some(crate::errors::ConnectFailureKind::PermissionDenied)
        );
    }

    /// #6749: a bare shell name not found on PATH is still tried (Windows
    /// may find it where termiHub did not look); when the spawn fails, the
    /// failure is typed `not_found`.
    #[tokio::test]
    async fn missing_bare_shell_name_types_the_spawn_failure() {
        let settings = serde_json::json!({ "shell": "termihub-no-such-shell-6749" });
        let mut shell = LocalShell::with_spawner(MockLocalShellSpawner::failing());
        let err = shell
            .connect(settings.clone())
            .await
            .expect_err("must fail");
        assert_eq!(
            err.connect_failure_kind(),
            Some(crate::errors::ConnectFailureKind::NotFound)
        );
        assert!(err.user_message().contains("termihub-no-such-shell-6749"));

        let mock = MockLocalShellSpawner::new();
        let captured_env = mock.captured_env.clone();
        let mut shell = LocalShell::with_spawner(mock);
        shell
            .connect(settings)
            .await
            .expect("the spawn is still tried");
        assert!(captured_env.lock().unwrap().is_some());
        shell.disconnect().await.ok();
    }

    #[tokio::test]
    async fn connect_already_connected_fails_with_mock() {
        let mock = MockLocalShellSpawner::new();
        let mut shell = LocalShell::with_spawner(mock);

        shell
            .connect(valid_settings())
            .await
            .expect("first connect");
        let result = shell.connect(valid_settings()).await;
        assert!(result.is_err(), "second connect should fail");

        shell.disconnect().await.ok();
    }

    /// Whether a program reads hidden input is asked of the PTY (#6014): what it
    /// says now, nothing before the shell runs, and "cannot tell" where the PTY
    /// has no echo flag to ask.
    #[tokio::test]
    async fn hidden_input_is_what_the_pty_says_now() {
        let hidden = Arc::new(AtomicBool::new(false));
        let mut shell = LocalShell::with_spawner(MockLocalShellSpawner {
            hidden: Some(hidden.clone()),
            ..MockLocalShellSpawner::new()
        });
        assert_eq!(shell.hidden_input(), None);
        shell.connect(valid_settings()).await.expect("connect");
        assert_eq!(shell.hidden_input(), Some(false));
        hidden.store(true, Ordering::SeqCst);
        assert_eq!(shell.hidden_input(), Some(true));

        let mut blind = LocalShell::with_spawner(MockLocalShellSpawner::new());
        blind.connect(valid_settings()).await.expect("connect");
        assert_eq!(blind.hidden_input(), None);
    }

    /// The foreground program is asked of the PTY (#6804): what it says now,
    /// nothing before the shell runs, and "cannot tell" where the PTY has no
    /// foreground process group to ask.
    #[tokio::test]
    async fn foreground_program_is_what_the_pty_says_now() {
        use crate::connection::ForegroundProgram;
        let idle = ForegroundProgram {
            is_shell: true,
            name: Some("bash".into()),
        };
        let make = ForegroundProgram {
            is_shell: false,
            name: Some("make".into()),
        };
        let foreground = Arc::new(Mutex::new(Some(idle.clone())));
        let mut shell = LocalShell::with_spawner(MockLocalShellSpawner {
            foreground: Some(foreground.clone()),
            ..MockLocalShellSpawner::new()
        });
        assert_eq!(shell.foreground_program(), None);
        shell.connect(valid_settings()).await.expect("connect");
        assert_eq!(shell.foreground_program(), Some(idle));
        *foreground.lock().unwrap() = Some(make.clone());
        assert_eq!(shell.foreground_program(), Some(make));
        *foreground.lock().unwrap() = None;
        assert_eq!(shell.foreground_program(), None);

        let mut blind = LocalShell::with_spawner(MockLocalShellSpawner::new());
        blind.connect(valid_settings()).await.expect("connect");
        assert_eq!(blind.foreground_program(), None);
    }

    /// A pre-cancelled token short-circuits before the shell is spawned and
    /// surfaces the shared cancellation error, leaving the backend disconnected.
    #[tokio::test]
    async fn connect_cancellable_precancelled_aborts_before_spawn() {
        let mut shell = LocalShell::with_spawner(MockLocalShellSpawner::new());
        let token = CancellationToken::new();
        token.cancel();
        let result = shell
            .connect_cancellable(valid_settings(), Some(token))
            .await;
        assert!(
            matches!(&result, Err(SessionError::SpawnFailed(m)) if m.contains("cancelled")),
            "expected cancellation error, got {result:?}"
        );
        assert!(!shell.is_connected());
    }

    /// With a live (uncancelled) token — or none — the cancellable path connects
    /// exactly as `connect` does.
    #[tokio::test]
    async fn connect_cancellable_none_connects_normally() {
        let mut shell = LocalShell::with_spawner(MockLocalShellSpawner::new());
        shell
            .connect_cancellable(valid_settings(), None)
            .await
            .expect("connect should succeed");
        assert!(shell.is_connected());
        shell.disconnect().await.ok();
    }

    #[test]
    fn parse_env_vars_reads_key_value_pairs() {
        let settings = serde_json::json!({
            "envVars": [
                { "key": "FOO", "value": "bar" },
                { "key": "BAZ", "value": "qux" },
            ]
        });
        let env = parse_env_vars(&settings);
        assert_eq!(env.len(), 2);
        assert_eq!(env.get("FOO").map(String::as_str), Some("bar"));
        assert_eq!(env.get("BAZ").map(String::as_str), Some("qux"));
    }

    #[test]
    fn parse_env_vars_skips_incomplete_entries() {
        let settings = serde_json::json!({
            "envVars": [
                { "key": "FOO", "value": "bar" },
                { "key": "NO_VALUE" },
                { "value": "orphan" },
            ]
        });
        let env = parse_env_vars(&settings);
        assert_eq!(env.len(), 1);
        assert_eq!(env.get("FOO").map(String::as_str), Some("bar"));
    }

    /// #6995: an invalid name is skipped instead of failing the spawn.
    #[test]
    fn parse_env_vars_skips_invalid_names() {
        let settings = serde_json::json!({
            "envVars": [
                { "key": "FOO", "value": "bar" },
                { "key": "", "value": "" },
                { "key": "MY VAR", "value": "x" },
                { "key": "A=B", "value": "x" },
                { "key": "1X", "value": "x" },
            ]
        });
        let env = parse_env_vars(&settings);
        assert_eq!(env.len(), 1);
        assert_eq!(env.get("FOO").map(String::as_str), Some("bar"));
    }

    #[test]
    fn parse_env_vars_absent_field_is_empty() {
        assert!(parse_env_vars(&serde_json::json!({})).is_empty());
        assert!(parse_env_vars(&serde_json::json!({ "envVars": "nope" })).is_empty());
    }

    #[test]
    fn schema_has_env_vars_key_value_field() {
        let shell = LocalShell::new();
        let schema = shell.settings_schema();
        let field = schema
            .groups
            .iter()
            .flat_map(|g| &g.fields)
            .find(|f| f.key == "envVars")
            .expect("envVars field present in schema");
        assert!(matches!(field.field_type, FieldType::KeyValueList));
    }

    /// #4102: the frontend puts the fitted `cols`/`rows` into the settings;
    /// the PTY must be spawned at exactly that size, not a fixed 80x24.
    #[tokio::test]
    async fn connect_spawns_pty_at_settings_size() {
        let mock = MockLocalShellSpawner::new();
        let captured_size = mock.captured_size.clone();
        let resize_log = mock.resize_log.clone();

        let mut shell = LocalShell::with_spawner(mock);
        let mut settings = valid_settings();
        settings["cols"] = serde_json::json!(117);
        settings["rows"] = serde_json::json!(36);
        shell.connect(settings).await.expect("connect");

        assert_eq!(*captured_size.lock().unwrap(), Some((117, 36)));
        assert!(
            resize_log.lock().unwrap().is_empty(),
            "the initial size must come from the spawn, not a follow-up resize"
        );
        shell.disconnect().await.ok();
    }

    /// #4102: absent or invalid `cols`/`rows` fall back to 80x24.
    #[tokio::test]
    async fn connect_spawns_pty_at_default_size_when_absent_or_invalid() {
        for extra in [
            serde_json::json!({}),
            serde_json::json!({"cols": 0, "rows": -3}),
            serde_json::json!({"cols": "wide", "rows": 99999}),
        ] {
            let mock = MockLocalShellSpawner::new();
            let captured_size = mock.captured_size.clone();
            let mut shell = LocalShell::with_spawner(mock);
            let mut settings = valid_settings();
            for (k, v) in extra.as_object().unwrap() {
                settings[k] = v.clone();
            }
            shell.connect(settings).await.expect("connect");
            assert_eq!(
                *captured_size.lock().unwrap(),
                Some((80, 24)),
                "settings extra: {extra}"
            );
            shell.disconnect().await.ok();
        }
    }

    /// The desktop merges a workspace's session defaults into a new
    /// local shell's settings as *leading* `envVars` entries plus a
    /// `startingDirectory`. The spawned process must see both, and a
    /// connection entry of the same name (placed after) must win.
    #[tokio::test]
    async fn connect_applies_workspace_merged_env_and_directory() {
        let mock = MockLocalShellSpawner::new();
        let captured_env = mock.captured_env.clone();
        let captured_cwd = mock.captured_cwd.clone();

        let mut shell = LocalShell::with_spawner(mock);
        let shells = detect_available_shells();
        let sh = shells.first().cloned().unwrap_or_else(|| "sh".to_string());
        let dir = std::env::temp_dir();
        let settings = serde_json::json!({
            "shell": sh,
            "startingDirectory": dir.to_string_lossy(),
            "envVars": [
                { "key": "TERMIHUB_WS_ONLY", "value": "workspace" },
                { "key": "TERMIHUB_SHARED", "value": "workspace" },
                { "key": "TERMIHUB_SHARED", "value": "connection" },
            ],
        });
        shell.connect(settings).await.expect("connect");

        let env = captured_env
            .lock()
            .unwrap()
            .clone()
            .expect("spawn should have captured a command");
        assert_eq!(
            env.get("TERMIHUB_WS_ONLY").map(String::as_str),
            Some("workspace")
        );
        assert_eq!(
            env.get("TERMIHUB_SHARED").map(String::as_str),
            Some("connection"),
            "the connection's entry (last) must win over the workspace default"
        );
        let cwd = captured_cwd
            .lock()
            .unwrap()
            .clone()
            .expect("spawn should have captured a command");
        assert!(cwd.is_some(), "an existing starting directory must be used");

        shell.disconnect().await.ok();
    }

    #[tokio::test]
    async fn connect_applies_env_vars_to_spawned_command() {
        let mock = MockLocalShellSpawner::new();
        let captured_env = mock.captured_env.clone();

        let mut shell = LocalShell::with_spawner(mock);
        let shells = detect_available_shells();
        let sh = shells.first().cloned().unwrap_or_else(|| "sh".to_string());
        let settings = serde_json::json!({
            "shell": sh,
            "envVars": [
                { "key": "TERMIHUB_CONN_VAR", "value": "connection-value" },
            ],
        });
        shell.connect(settings).await.expect("connect");

        let env = captured_env
            .lock()
            .unwrap()
            .clone()
            .expect("spawn should have captured a command");
        assert_eq!(
            env.get("TERMIHUB_CONN_VAR").map(String::as_str),
            Some("connection-value"),
            "connection env var should reach the spawned process environment"
        );
        // Standard terminal vars remain alongside the custom one.
        assert_eq!(env.get("TERM").map(String::as_str), Some("xterm-256color"));

        shell.disconnect().await.ok();
    }

    #[tokio::test]
    async fn resize_delegated_to_spawner() {
        let mock = MockLocalShellSpawner::new();
        let resize_log = mock.resize_log.clone();

        let mut shell = LocalShell::with_spawner(mock);
        shell.connect(valid_settings()).await.expect("connect");

        shell.resize(120, 40).expect("resize");
        shell.resize(80, 24).expect("resize");

        {
            let log = resize_log.lock().unwrap();
            assert_eq!(log.len(), 2);
            assert_eq!(log[0], (120, 40));
            assert_eq!(log[1], (80, 24));
        }

        shell.disconnect().await.ok();
    }

    #[tokio::test]
    async fn disconnect_invokes_kill() {
        let mock = MockLocalShellSpawner::new();
        let killed = mock.killed.clone();

        let mut shell = LocalShell::with_spawner(mock);
        shell.connect(valid_settings()).await.expect("connect");
        assert!(!killed.load(Ordering::SeqCst));

        shell.disconnect().await.expect("disconnect");
        assert!(
            killed.load(Ordering::SeqCst),
            "kill should be called on disconnect"
        );
    }

    /// Regression test. When a connected `LocalShell` is dropped WITHOUT
    /// a graceful `disconnect()` — a panic between spawn and store, an early `?`
    /// return, or a manager that forgets — the child process must still be killed
    /// by the `Drop` guard on `ConnectedState`, so the OS resource never leaks.
    #[tokio::test]
    async fn drop_without_disconnect_kills_child() {
        let mock = MockLocalShellSpawner::new();
        let killed = mock.killed.clone();
        let kill_count = mock.kill_count.clone();

        let mut shell = LocalShell::with_spawner(mock);
        shell.connect(valid_settings()).await.expect("connect");
        assert!(!killed.load(Ordering::SeqCst));

        // Drop the whole backend without ever calling disconnect().
        drop(shell);

        assert!(
            killed.load(Ordering::SeqCst),
            "Drop must kill the child best-effort when disconnect() was skipped"
        );
        assert_eq!(
            kill_count.load(Ordering::SeqCst),
            1,
            "Drop guard should kill exactly once"
        );
    }

    /// Double-teardown guard. A graceful `disconnect()` already
    /// kills the child; the subsequent drop of the taken `ConnectedState` must
    /// NOT kill again. Asserting the kill count stays at 1 across disconnect +
    /// drop proves the guard (`disconnected` flag) makes Drop a no-op on the
    /// graceful path — without it, disconnect's kill plus Drop's kill would be 2.
    #[tokio::test]
    async fn disconnect_then_drop_kills_only_once() {
        let mock = MockLocalShellSpawner::new();
        let kill_count = mock.kill_count.clone();

        let mut shell = LocalShell::with_spawner(mock);
        shell.connect(valid_settings()).await.expect("connect");

        shell.disconnect().await.expect("disconnect");
        assert_eq!(
            kill_count.load(Ordering::SeqCst),
            1,
            "graceful disconnect kills once (Drop of the taken state must be a no-op)"
        );

        // Dropping the (now stateless) backend must not kill again.
        drop(shell);
        assert_eq!(
            kill_count.load(Ordering::SeqCst),
            1,
            "Drop after a graceful disconnect must not kill again (double-teardown guard)"
        );
    }

    #[tokio::test]
    async fn write_routed_through_mock_writer() {
        let mock = MockLocalShellSpawner::new();
        let write_log = mock.write_log.clone();

        let mut shell = LocalShell::with_spawner(mock);
        shell.connect(valid_settings()).await.expect("connect");
        shell.write(b"hello world").expect("write");

        {
            let log = write_log.lock().unwrap();
            let all_bytes: Vec<u8> = log.iter().flat_map(|v| v.iter().copied()).collect();
            assert!(
                all_bytes.windows(11).any(|w| w == b"hello world"),
                "write_log should contain 'hello world', got: {all_bytes:?}"
            );
        }

        shell.disconnect().await.ok();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn osc7_setup_injected_via_stdin_for_bash() {
        let mock = MockLocalShellSpawner::new();
        let write_log = mock.write_log.clone();

        let mut shell = LocalShell::with_spawner(mock);
        let settings = serde_json::json!({
            "shell": "bash",
            "shellIntegration": true,
        });
        shell.connect(settings).await.expect("connect");

        // After connect(), the OSC7 hook is written to stdin.
        {
            let log = write_log.lock().unwrap();
            let all: Vec<u8> = log.iter().flat_map(|v| v.iter().copied()).collect();
            let text = String::from_utf8_lossy(&all);
            assert!(
                text.contains("__termihub_osc7") || text.contains("PROMPT_COMMAND"),
                "OSC7 hook should be written to stdin for bash, got: {text:?}"
            );
        }

        shell.disconnect().await.ok();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn osc7_not_injected_via_stdin_when_disabled() {
        let mock = MockLocalShellSpawner::new();
        let write_log = mock.write_log.clone();

        let mut shell = LocalShell::with_spawner(mock);
        let settings = serde_json::json!({
            "shell": "bash",
            "shellIntegration": false,
        });
        shell.connect(settings).await.expect("connect");

        {
            let log = write_log.lock().unwrap();
            let all: Vec<u8> = log.iter().flat_map(|v| v.iter().copied()).collect();
            let text = String::from_utf8_lossy(&all);
            assert!(
                !text.contains("__termihub_osc7"),
                "OSC7 should not be written when shellIntegration=false, got: {text:?}"
            );
        }

        shell.disconnect().await.ok();
    }

    #[tokio::test]
    async fn disconnect_when_not_connected_is_noop_with_mock() {
        let mut shell = LocalShell::with_spawner(MockLocalShellSpawner::new());
        shell.disconnect().await.expect("should not fail");
    }

    #[tokio::test]
    async fn is_connected_true_after_connect_with_mock() {
        let mock = MockLocalShellSpawner::new();
        let mut shell = LocalShell::with_spawner(mock);
        shell.connect(valid_settings()).await.expect("connect");
        assert!(shell.is_connected());
        shell.disconnect().await.ok();
    }

    /// #5742: a shell that exits on its own reports its real status by the
    /// time its output ends, and a deliberate disconnect drops it.
    #[tokio::test]
    async fn child_exit_reports_the_real_exit_status() {
        let mock = MockLocalShellSpawner::new();
        let child_exit = mock.child_exit.clone();

        let mut shell = LocalShell::with_spawner(mock);
        shell.connect(valid_settings()).await.expect("connect");
        let mut rx = shell.subscribe_output();
        assert_eq!(shell.exit_code(), None, "no status while the shell runs");

        if let Some(tx) = child_exit.lock().unwrap().as_ref() {
            tx.send(3).expect("watcher listening");
        }
        let ended = tokio::time::timeout(std::time::Duration::from_secs(10), async {
            while rx.recv().await.is_some() {}
        })
        .await;
        assert!(
            ended.is_ok(),
            "the session should end after the child exits"
        );
        assert_eq!(shell.exit_code(), Some(3), "known once the output ended");

        shell.disconnect().await.ok();
        assert_eq!(shell.exit_code(), None, "a disconnect drops the status");
    }

    /// #5955: the PTY can still hold the shell's last lines when the child is
    /// reaped. The output must carry them before it ends, so the exit line
    /// that follows the end of output comes after them and none are dropped.
    #[cfg(unix)]
    #[tokio::test]
    async fn child_exit_keeps_the_last_output_before_the_end() {
        let mock = MockLocalShellSpawner::new();
        let child_exit = mock.child_exit.clone();
        let reader_tx = mock.reader_tx.clone();

        let mut shell = LocalShell::with_spawner(mock);
        shell.connect(valid_settings()).await.expect("connect");
        let mut rx = shell.subscribe_output();

        if let Some(tx) = child_exit.lock().unwrap().as_ref() {
            tx.send(3).expect("watcher listening");
        }
        // The child is gone; its last line is still in the PTY, then EOF.
        let tail = reader_tx.lock().unwrap().clone().expect("reader feed");
        tail.send(b"none found.\r\n".to_vec())
            .expect("reader reading");
        drop(tail);
        *reader_tx.lock().unwrap() = None;

        let mut out = Vec::new();
        let ended = tokio::time::timeout(std::time::Duration::from_secs(10), async {
            while let Some(chunk) = rx.recv().await {
                out.extend_from_slice(&chunk);
            }
        })
        .await;
        assert!(
            ended.is_ok(),
            "the session should end after the child exits"
        );
        assert!(
            String::from_utf8_lossy(&out).contains("none found."),
            "the last line must arrive before the output ends: {out:?}"
        );
        assert_eq!(shell.exit_code(), Some(3));
        shell.disconnect().await.ok();
    }

    /// Regression for #2704. On Windows the PTY (ConPTY) output pipe does not
    /// reach EOF when the shell process exits on its own — and, as #2709's first
    /// attempt discovered, not even when the pty master is later closed — so the
    /// output reader thread stays blocked forever. Before the child-exit
    /// watcher drove the exit directly, the session was never reported as ended:
    /// typing `exit` left the tab "alive" forever.
    ///
    /// The mock reproduces this faithfully: the child exits (`wait_for_exit`
    /// returns) while the reader is still blocked, and `close_pty()` is a no-op
    /// on the reader (it NEVER EOFs). The session must therefore end purely from
    /// the watcher's direct signal — dropping the output sender and flipping
    /// `is_connected()` to false, the signal the session manager forwards as
    /// "Session ended". A reader-EOF-dependent fix (like the first #2709
    /// attempt) fails this test, mirroring the real-Windows failure.
    #[tokio::test]
    async fn child_exit_ends_session_even_without_reader_eof() {
        let mock = MockLocalShellSpawner::new();
        let child_exit = mock.child_exit.clone();

        let mut shell = LocalShell::with_spawner(mock);
        shell.connect(valid_settings()).await.expect("connect");
        let mut rx = shell.subscribe_output();
        assert!(shell.is_connected());

        // The shell process exits on its own; the reader does NOT see EOF
        // (mirrors Windows ConPTY keeping the pseudoconsole open).
        if let Some(tx) = child_exit.lock().unwrap().as_ref() {
            // Tolerate a dropped receiver: without the watcher there is nothing
            // listening, and the point of this test is that the session must
            // still be driven to end — so a failed signal must surface as the
            // drain timeout below, not as an early panic here.
            let _ = tx.send(0);
        }

        // The watcher must close the PTY, closing the output channel.
        let ended = tokio::time::timeout(std::time::Duration::from_secs(10), async {
            while rx.recv().await.is_some() {}
            true
        })
        .await;
        assert!(
            ended.unwrap_or(false),
            "session should end after the child exits, even without reader EOF"
        );
        assert!(
            !shell.is_connected(),
            "is_connected() should be false once the shell has exited"
        );

        shell.disconnect().await.ok();
    }

    /// Regression test. The PTY reader thread must NOT hold the
    /// `output_tx` mutex while parked in `blocking_send` under backpressure
    /// (a full output channel with a slow/absent consumer). If it did, any
    /// other path needing that lock — teardown clearing the sender, or a
    /// `disconnect()` — would stall forever behind the blocked reader, a
    /// lockup where the session can neither drain nor be torn down.
    ///
    /// This drives the mock reader into exactly that state: it subscribes but
    /// never drains, feeds more chunks than the channel holds so the reader
    /// parks in `blocking_send`, then asserts the `output_tx` lock is still
    /// acquirable. With the pre-fix code (guard held across the send) the lock
    /// is held permanently and this assertion never succeeds; with the fix
    /// (clone the sender out, drop the guard, then send) it is free.
    #[tokio::test]
    async fn reader_releases_output_lock_across_blocking_send() {
        let mock = MockLocalShellSpawner::new();
        let reader_tx = mock.reader_tx.clone();

        let mut shell = LocalShell::with_spawner(mock);
        shell.connect(valid_settings()).await.expect("connect");

        // Subscribe but deliberately NEVER drain: the output channel
        // (capacity OUTPUT_CHANNEL_CAPACITY) fills and stays full.
        let rx = shell.subscribe_output();

        // Feed more chunks than the channel can hold from a background thread.
        // The reader forwards the first OUTPUT_CHANNEL_CAPACITY successfully,
        // then parks in `blocking_send` on the full channel. The feeder ends up
        // parked on the rendezvous send once the reader stops receiving — that
        // is expected; teardown below drains it out.
        let feeder = std::thread::spawn(move || {
            for _ in 0..(OUTPUT_CHANNEL_CAPACITY + 4) {
                let sender = reader_tx.lock().unwrap().clone();
                match sender {
                    Some(tx) => {
                        if tx.send(vec![b'x']).is_err() {
                            break;
                        }
                    }
                    None => break,
                }
            }
        });

        // Give the reader time to fill the channel and park in `blocking_send`.
        std::thread::sleep(std::time::Duration::from_millis(300));

        // The reader is now parked on a full channel. `output_tx` must still be
        // acquirable — poll `try_lock` for a bounded window. Pre-fix, the reader
        // holds the guard for the duration of the (never-returning) send, so
        // this never succeeds and the test fails at the deadline.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        let mut acquired = false;
        while std::time::Instant::now() < deadline {
            if shell.output_tx.try_lock().is_ok() {
                acquired = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(
            acquired,
            "output_tx must be acquirable while the reader is parked in \
             blocking_send — the lock must not be held across the send"
        );

        // Teardown: dropping the receiver unblocks the parked send, and
        // disconnect clears the sender so the reader observes None and exits;
        // the feeder then drains out. Keeps the test from leaking parked threads.
        drop(rx);
        shell.disconnect().await.ok();
        let _ = feeder.join();
    }

    // ── Integration tests (spawn real shells, require PTY) ───────────
    //
    // Every test below that spawns a real shell is tagged
    // `#[serial(local_pty)]`: each one launches a full shell process behind a
    // PTY (ConPTY + conhost on Windows), and running a handful of those at once
    // on an oversubscribed CI runner only adds startup contention. They are
    // short, so serializing them costs well under a second on the green path.

    /// The shell the *cross-platform* PTY integration tests spawn.
    ///
    /// These tests exercise `LocalShell`'s own plumbing (spawn, output
    /// streaming, subscriber replacement, exit detection, teardown) — not any
    /// particular shell — so they must use a shell whose startup is fast and
    /// deterministic on every CI platform.
    ///
    /// # Why not the platform default on Windows (#2498)
    ///
    /// `detect_available_shells().first()` is a PowerShell (`pwsh` when
    /// installed, else Windows PowerShell 5.1) on Windows. On the Windows CI runner its startup intermittently
    /// stalls for over a minute: in the failing runs the ConPTY emitted its
    /// init sequence (`ESC[?9001h ESC[?1004h`) immediately and then *nothing*
    /// for the full 60s budget — no `Clear-Host`, no prompt, not even the echo
    /// of the typed-ahead command — while `cmd.exe` sessions spawned in the
    /// same second completed in under a second. The stall is inside
    /// `powershell.exe` startup (a .NET/AMSI cold start on the runner), not in
    /// `LocalShell`: typed-ahead input sits in the console input buffer and is
    /// not lost. No deadline makes a test deterministic against an external
    /// process that stalls for an unbounded time, so the plumbing tests use
    /// `cmd` on Windows (the ConPTY + child-exit-watcher paths they cover are
    /// shell-agnostic). PowerShell-specific coverage lives in
    /// `windows_powershell_spawn_echo_resize_teardown`, which waits for the
    /// first prompt with its own load-tolerant startup budget.
    fn integration_test_shell() -> String {
        if cfg!(windows) {
            "cmd".to_string()
        } else {
            detect_available_shells()
                .into_iter()
                .next()
                .expect("at least one shell available")
        }
    }

    #[tokio::test]
    #[serial(local_pty)]
    async fn connect_and_receive_output() {
        let mut shell = ScratchShellEnv::new().local_shell();

        let shell_name = integration_test_shell();

        let settings = serde_json::json!({
            "shell": shell_name,
        });

        shell.connect(settings).await.expect("connect failed");
        assert!(shell.is_connected());

        let mut rx = shell.subscribe_output();
        shell.write(b"echo HELLO_TERMIHUB\r").expect("write failed");

        let mut output = Vec::new();
        let deadline = pty_output_timeout();
        let result = tokio::time::timeout(deadline, async {
            while let Some(chunk) = rx.recv().await {
                output.extend_from_slice(&chunk);
                let text = String::from_utf8_lossy(&output);
                if text.contains("HELLO_TERMIHUB") {
                    return true;
                }
            }
            false
        })
        .await;

        assert!(
            result.unwrap_or(false),
            "expected HELLO_TERMIHUB in output, got: {}",
            String::from_utf8_lossy(&output)
        );

        shell.resize(120, 40).expect("resize failed");
        shell.disconnect().await.expect("disconnect failed");
        assert!(!shell.is_connected());
    }

    /// Real-PTY regression for #2704: typing `exit` must end the session on
    /// every platform. This is the guard for the Windows ConPTY exit-detection
    /// gap — on Unix the reader EOFs on child exit anyway, but on Windows the
    /// output pipe does not, so without the child-exit watcher the output
    /// channel here would never close and the assertion would time out.
    #[tokio::test]
    #[serial(local_pty)]
    async fn typing_exit_ends_the_session() {
        let mut shell = ScratchShellEnv::new().local_shell();

        let shell_name = integration_test_shell();
        let settings = serde_json::json!({ "shell": shell_name });

        shell.connect(settings).await.expect("connect failed");
        assert!(shell.is_connected());

        let mut rx = shell.subscribe_output();
        // Let the shell start and print its prompt so `exit` is not typed into
        // a still-starting shell (best-effort; the PTY buffers input regardless).
        let _ = tokio::time::timeout(pty_output_timeout(), rx.recv()).await;

        // Submit with CR (`\r`), NOT LF (`\n`). CR is the byte a terminal sends
        // for Enter and the only line terminator the Windows default shell
        // (PowerShell/cmd) accepts under ConPTY — sending `\n` there is merely
        // echoed and never submits, so the shell never exits and this test
        // hangs (this is what bit #2709's earlier iterations). On Unix the PTY
        // line discipline (ICRNL) / readline treats CR as Enter too, so CR is
        // the correct universal submit byte — and it matches the app's default
        // line ending (`DEFAULT_LINE_ENDING = "cr"`, see `app/src/utils/lineEndings.ts`).
        shell.write(b"exit\r").expect("write exit failed");

        // The session must end: the reader hits EOF (Unix) or the child-exit
        // watcher closes the ConPTY (Windows), closing the output channel.
        let ended = tokio::time::timeout(pty_output_timeout(), async {
            while rx.recv().await.is_some() {}
            true
        })
        .await;

        assert!(
            ended.unwrap_or(false),
            "shell session did not end after typing `exit`"
        );
        assert!(
            !shell.is_connected(),
            "is_connected() should be false after the shell exits"
        );

        shell.disconnect().await.ok();
    }

    #[tokio::test]
    #[serial(local_pty)]
    async fn connect_already_connected_fails() {
        let mut shell = ScratchShellEnv::new().local_shell();
        let shell_name = integration_test_shell();
        let settings = serde_json::json!({ "shell": shell_name });

        shell
            .connect(settings.clone())
            .await
            .expect("first connect");
        let result = shell.connect(settings).await;
        assert!(result.is_err());

        shell.disconnect().await.ok();
    }

    #[tokio::test]
    #[serial(local_pty)]
    async fn subscribe_output_replaces_previous() {
        let mut shell = ScratchShellEnv::new().local_shell();
        let shell_name = integration_test_shell();
        let settings = serde_json::json!({ "shell": shell_name });

        shell.connect(settings).await.expect("connect failed");

        let _rx1 = shell.subscribe_output();
        let mut rx2 = shell.subscribe_output();

        shell.write(b"echo TEST_REPLACE\r").expect("write failed");

        let mut output = Vec::new();
        let deadline = pty_output_timeout();
        let _ = tokio::time::timeout(deadline, async {
            while let Some(chunk) = rx2.recv().await {
                output.extend_from_slice(&chunk);
                if String::from_utf8_lossy(&output).contains("TEST_REPLACE") {
                    return;
                }
            }
        })
        .await;

        assert!(
            String::from_utf8_lossy(&output).contains("TEST_REPLACE"),
            "expected output on second subscriber"
        );

        shell.disconnect().await.ok();
    }

    /// Regression for #4719: output the shell writes before the first
    /// `subscribe_output()` (its first prompt, say) reaches that subscriber
    /// instead of a channel whose receiver `connect` had already dropped.
    #[tokio::test]
    async fn output_before_the_first_subscribe_is_delivered() {
        let mock = MockLocalShellSpawner::new();
        let reader_tx = mock.reader_tx.clone();
        let mut shell = LocalShell::with_spawner(mock);
        shell.connect(valid_settings()).await.expect("connect");

        let sender = reader_tx.lock().unwrap().clone().expect("mock reader");
        sender
            .send(b"early-prompt$ ".to_vec())
            .expect("feed reader");
        // Let the reader thread forward it before anyone subscribes.
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;

        let mut rx = shell.subscribe_output();
        let chunk = tokio::time::timeout(std::time::Duration::from_secs(10), rx.recv())
            .await
            .expect("early output must arrive");
        assert_eq!(chunk.as_deref(), Some(&b"early-prompt$ "[..]));

        shell.disconnect().await.ok();
    }

    #[tokio::test]
    async fn disconnect_when_not_connected_is_noop() {
        let mut shell = LocalShell::new();
        shell
            .disconnect()
            .await
            .expect("disconnect should not fail");
    }

    /// Regression test for #408: the OSC 7 hook is installed in local bash
    /// sessions — its prompt emits OSC 7 — while its typed setup stays off
    /// the screen (#5009).
    #[cfg(unix)]
    #[tokio::test]
    #[serial(local_pty)]
    async fn osc7_setup_injected_for_bash() {
        use std::path::Path;

        if !Path::new("/bin/bash").exists() && !Path::new("/usr/bin/bash").exists() {
            eprintln!("bash not found — skipping OSC 7 injection test");
            return;
        }

        let mut shell = ScratchShellEnv::new().local_shell();
        let settings = serde_json::json!({ "shell": "bash", "shellIntegration": true });

        shell.connect(settings).await.expect("connect failed");
        let mut rx = shell.subscribe_output();

        let mut output = Vec::new();
        let deadline = pty_output_timeout();
        let found = tokio::time::timeout(deadline, async {
            while let Some(chunk) = rx.recv().await {
                output.extend_from_slice(&chunk);
                let text = String::from_utf8_lossy(&output);
                if text.contains("\x1b]7;file://") && text.contains("\x1b]133;A") {
                    return true;
                }
            }
            false
        })
        .await;

        let text = String::from_utf8_lossy(&output);
        assert!(
            found.unwrap_or(false),
            "expected the hook's OSC 7 / OSC 133;A prompt in bash output, got: {text:?}"
        );
        assert!(
            !text.contains("__termihub_osc7"),
            "the typed setup must not be shown: {text:?}"
        );

        shell.disconnect().await.ok();
    }

    // ── Windows-gated ConPTY integration tests ──────────────────────
    //
    // Mirror the cross-platform integration tests above, but pin the shell
    // to `powershell` / `cmd` so a regression in ConPTY-backed shell defaults
    // fails fast on the Windows CI matrix. They exercise:
    //
    //   1. PTY spawn via `portable_pty::native_pty_system()`, which selects
    //      the ConPTY backend on Windows 10 1809+.
    //   2. Output streaming — verifies the reader thread bridges ConPTY's
    //      synchronous reader to the async output channel without dropping
    //      or reordering chunks across the ConPTY VT processor.
    //   3. `resize()` — ConPTY's `ResizePseudoConsole` has different timing
    //      semantics than Unix `TIOCSWINSZ` (it can fire a synthetic
    //      `WINDOW_BUFFER_SIZE_EVENT` and trigger a prompt redraw); the
    //      call must succeed without error.
    //   4. Clean teardown — the kill closure must terminate the child and
    //      the reader thread must observe EOF.

    /// Windows-only: spawn PowerShell via the native ConPTY-backed
    /// spawner, wait for its first prompt, run a command, observe its
    /// *output* (not the echo of the typed command), resize the PTY, and
    /// disconnect cleanly.
    ///
    /// # Startup vs. command deadline (#2498)
    ///
    /// Windows PowerShell 5.1 has a slow and highly variable cold start on a
    /// fresh CI runner (.NET/AMSI/Defender initialisation), and every past
    /// failure of this test was that cold start, never `LocalShell`: ConPTY
    /// painted its initial screen and then `powershell.exe` printed nothing
    /// before a single 60s deadline covering startup *and* the command ran
    /// out. So the two phases now have separate, event-driven waits:
    ///
    /// 1. Startup: read until PowerShell's first prompt appears, bounded by
    ///    the load-tolerant [`shell_startup_timeout`].
    /// 2. Command: only then write the command, and read until its output
    ///    appears, bounded by the ordinary [`pty_output_timeout`].
    ///
    /// Both waits return the instant their marker arrives, so the green path
    /// is as fast as before. A PowerShell that never starts still fails, with
    /// a snapshot of the `powershell.exe` processes (CPU time, run time) in
    /// the message so a stall can be told apart from a slow start.
    #[cfg(windows)]
    #[tokio::test]
    #[serial(local_pty)]
    async fn windows_powershell_spawn_echo_resize_teardown() {
        let mut shell = ScratchShellEnv::new().local_shell();
        let settings = serde_json::json!({ "shell": "powershell" });

        let started = std::time::Instant::now();
        shell
            .connect(settings)
            .await
            .expect("powershell connect failed");
        assert!(shell.is_connected());
        let mut rx = shell.subscribe_output();

        let mut output = Vec::new();
        let ready = read_output_until(
            &mut rx,
            &mut output,
            shell_startup_timeout(),
            powershell_prompt_shown,
        )
        .await;
        assert!(
            ready,
            "PowerShell printed no prompt within {:?}; output: {:?}; processes: {}",
            shell_startup_timeout(),
            String::from_utf8_lossy(&output),
            powershell_process_snapshot()
        );
        eprintln!(
            "windows_powershell_spawn_echo_resize_teardown: prompt after {:?}",
            started.elapsed()
        );

        // The marker is assembled at run time, so the echo of the typed
        // command line (which contains `'HELLO_' + 'WINDOWS_PS'`) cannot
        // satisfy the wait. Only PowerShell actually executing it can.
        // `Write-Output` exists in Windows PowerShell 5.1 and PowerShell 7;
        // CR is the byte a terminal sends for Enter.
        output.clear();
        shell
            .write(b"Write-Output ('HELLO_' + 'WINDOWS_PS')\r")
            .expect("write failed");
        let ran = read_output_until(&mut rx, &mut output, pty_output_timeout(), |text| {
            text.contains("HELLO_WINDOWS_PS")
        })
        .await;
        assert!(
            ran,
            "expected HELLO_WINDOWS_PS in PowerShell output, got: {:?}",
            String::from_utf8_lossy(&output)
        );
        eprintln!(
            "windows_powershell_spawn_echo_resize_teardown: command output after {:?}",
            started.elapsed()
        );

        // ConPTY resize: portable-pty forwards this to `ResizePseudoConsole`,
        // which fires a synthetic `WINDOW_BUFFER_SIZE_EVENT` in the child.
        // PowerShell may redraw its prompt as a result — the resize call
        // itself must not return an error.
        shell.resize(120, 40).expect("resize after PS spawn failed");

        shell.disconnect().await.expect("disconnect failed");
        assert!(!shell.is_connected());
    }

    /// Windows-only: spawn `cmd.exe` via the native ConPTY-backed spawner,
    /// write a command, observe its output, resize the PTY, and disconnect
    /// cleanly. `cmd.exe` has a different startup banner and prompt-redraw
    /// cadence than PowerShell under ConPTY, so it is tested separately.
    #[cfg(windows)]
    #[tokio::test]
    #[serial(local_pty)]
    async fn windows_cmd_spawn_echo_resize_teardown() {
        let mut shell = ScratchShellEnv::new().local_shell();
        let settings = serde_json::json!({ "shell": "cmd" });

        shell.connect(settings).await.expect("cmd connect failed");
        assert!(shell.is_connected());

        let mut rx = shell.subscribe_output();
        shell
            .write(b"echo HELLO_WINDOWS_CMD\r\n")
            .expect("write failed");

        let mut output = Vec::new();
        let deadline = pty_output_timeout();
        let result = tokio::time::timeout(deadline, async {
            while let Some(chunk) = rx.recv().await {
                output.extend_from_slice(&chunk);
                if String::from_utf8_lossy(&output).contains("HELLO_WINDOWS_CMD") {
                    return true;
                }
            }
            false
        })
        .await;

        assert!(
            result.unwrap_or(false),
            "expected HELLO_WINDOWS_CMD in cmd output, got: {}",
            String::from_utf8_lossy(&output)
        );

        shell
            .resize(120, 40)
            .expect("resize after cmd spawn failed");

        shell.disconnect().await.expect("disconnect failed");
        assert!(!shell.is_connected());
    }

    /// Windows-only: verify that `resize()` is accepted by ConPTY at multiple
    /// distinct sizes back-to-back. Unix PTYs coalesce rapid `TIOCSWINSZ`
    /// calls in the kernel; ConPTY processes each `ResizePseudoConsole` as a
    /// separate buffer-resize event, so back-to-back resizes are the more
    /// interesting failure mode to exercise.
    #[cfg(windows)]
    #[tokio::test]
    #[serial(local_pty)]
    async fn windows_back_to_back_resizes_under_conpty() {
        let mut shell = ScratchShellEnv::new().local_shell();
        let settings = serde_json::json!({ "shell": "cmd" });

        shell
            .connect(settings)
            .await
            .expect("cmd connect for resize test failed");

        for (cols, rows) in [(80, 24), (132, 43), (200, 50), (80, 24)] {
            shell.resize(cols, rows).unwrap_or_else(|e| {
                panic!("resize to {cols}x{rows} failed: {e}");
            });
        }

        shell.disconnect().await.ok();
    }

    /// Visible text of a raw terminal stream: CSI, OSC and two-character
    /// escapes dropped, as the test's stand-in for what the screen shows.
    #[cfg(windows)]
    fn visible_text(raw: &str) -> String {
        let mut out = String::new();
        let mut chars = raw.chars().peekable();
        while let Some(c) = chars.next() {
            if c != '\x1b' {
                out.push(c);
                continue;
            }
            match chars.next() {
                Some('[') => {
                    for c in chars.by_ref() {
                        if ('@'..='~').contains(&c) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    while let Some(c) = chars.next() {
                        if c == '\x07' || (c == '\x1b' && chars.next_if_eq(&'\\').is_some()) {
                            break;
                        }
                    }
                }
                _ => {}
            }
        }
        out
    }

    /// The first sequence after `from` in `raw` that wipes the screen (erase
    /// display, erase scrollback, reset, alternate screen), if any.
    #[cfg(windows)]
    fn wipe_after(raw: &str, from: usize) -> Option<&'static str> {
        ["\x1b[2J", "\x1b[3J", "\x1bc", "\x1b[?1049h", "\x1b[?1047h"]
            .into_iter()
            .find(|wipe| raw[from..].contains(wipe))
    }

    /// The payloads of every OSC 7 / OSC 9;9 cwd report in `raw`.
    #[cfg(windows)]
    fn cwd_reports(raw: &str) -> Vec<&str> {
        let mut found = Vec::new();
        for osc in ["\x1b]7;", "\x1b]9;9;"] {
            for (at, _) in raw.match_indices(osc) {
                let body = &raw[at + osc.len()..];
                if let Some(end) = body.find(['\x07', '\x1b']) {
                    found.push(&body[..end]);
                }
            }
        }
        found
    }

    /// Read `rx` until no output arrived for `quiet`.
    #[cfg(windows)]
    async fn drain_until_quiet(
        rx: &mut crate::connection::OutputReceiver,
        output: &mut Vec<u8>,
        quiet: tokio::time::Duration,
    ) {
        while let Ok(Some(chunk)) = tokio::time::timeout(quiet, rx.recv()).await {
            output.extend_from_slice(&chunk);
        }
    }

    /// #5017: a local PowerShell / cmd session keeps what the user's profile
    /// printed at startup (and cmd its banner) — termiHub's startup setup
    /// neither clears the screen nor shows any of its own text. With the
    /// command-mark hook off, nothing of termiHub's exists in a PowerShell
    /// session (stock `prompt` and `PSConsoleHostReadLine`, no `__th_`
    /// variables) and cmd's `cd` is still followed from its process; with it
    /// on, both follow `cd` through their hook.
    ///
    /// Needs a profile that prints `TERMIHUB_TEST_PROFILE_MARKER`: a
    /// PowerShell `profile.ps1` (Windows PowerShell and pwsh) and cmd's
    /// `AutoRun`. The dispatched Windows lane writes them on its throwaway
    /// runner; it is ignored elsewhere so a developer's own profile is never
    /// touched.
    #[cfg(windows)]
    #[tokio::test]
    #[serial(local_pty)]
    #[ignore = "needs a profile printing TERMIHUB_TEST_PROFILE_MARKER; \
                lane: integration-fixtures.yml#native-sshd"]
    async fn windows_shell_start_keeps_profile_output_and_follows_cd() {
        let marker = std::env::var("TERMIHUB_TEST_PROFILE_MARKER")
            .expect("TERMIHUB_TEST_PROFILE_MARKER names the line the test profile prints");
        let target = std::env::temp_dir().join(format!("th5017-{}", std::process::id()));
        std::fs::create_dir_all(&target).expect("scratch dir");
        let target_name = target.file_name().unwrap().to_string_lossy().to_lowercase();

        let mut shells = vec!["powershell", "cmd"];
        if detect_available_shells().iter().any(|s| s == "pwsh") {
            shells.insert(1, "pwsh");
        }
        let mut failures = Vec::new();
        for shell_name in shells {
            for hook in [false, true] {
                let tag = format!(
                    "{shell_name} (command marks {})",
                    if hook { "on" } else { "off" }
                );
                let mut shell = ScratchShellEnv::new().local_shell();
                let settings = serde_json::json!({
                    "shell": shell_name,
                    "shellIntegration": hook,
                });
                shell.connect(settings).await.expect("connect failed");
                let mut rx = shell.subscribe_output();
                let is_cmd = shell_name == "cmd";

                // Up to the first prompt after the profile's line, then until
                // the start has settled.
                let mut output = Vec::new();
                let marker_ref = marker.as_str();
                let started =
                    read_output_until(&mut rx, &mut output, shell_startup_timeout(), |t| {
                        t.find(marker_ref).is_some_and(|at| {
                            let rest = &t[at + marker_ref.len()..];
                            if is_cmd {
                                rest.contains('>')
                            } else {
                                powershell_prompt_shown(rest)
                            }
                        })
                    })
                    .await;
                drain_until_quiet(&mut rx, &mut output, tokio::time::Duration::from_secs(3)).await;
                let raw = String::from_utf8_lossy(&output).into_owned();
                eprintln!("[5017] {tag} start, raw: {raw:?}");
                if !started {
                    failures.push(format!("{tag}: no profile line + prompt: {raw:?}"));
                    shell.disconnect().await.ok();
                    continue;
                }
                let at = raw.find(marker_ref).unwrap();
                if let Some(wipe) = wipe_after(&raw, at) {
                    failures.push(format!("{tag}: {wipe:?} wiped the profile's line: {raw:?}"));
                }
                let shown = visible_text(&raw);
                for setup in [
                    "__th_",
                    "function prompt",
                    "PROMPT=",
                    "Clear-Host",
                    "cls",
                    "$E]",
                ] {
                    if shown.contains(setup) {
                        failures.push(format!("{tag}: setup text {setup:?} on screen: {shown:?}"));
                    }
                }
                if is_cmd && !hook && !shown.contains("Microsoft") {
                    failures.push(format!("{tag}: cmd's banner missing: {shown:?}"));
                }

                // PowerShell's footprint: termiHub's variables, and whether
                // `prompt` / `PSConsoleHostReadLine` are termiHub's wrappers.
                // The marker is assembled at run time so the echo of the typed
                // line cannot satisfy the wait.
                if !is_cmd {
                    output.clear();
                    shell
                        .write(
                            b"$p=(Get-Command prompt).Definition;\
                              $r=(Get-Command PSConsoleHostReadLine -ErrorAction SilentlyContinue).Definition;\
                              Write-Output ('FP' + '=' + \
                              @(Get-Variable -Scope Global -Name '__th_*' -ErrorAction SilentlyContinue).Count + \
                              '|' + ($p -match '133|__th_') + '|' + ($r -match '133|__th_') + '|END')\r",
                        )
                        .expect("write footprint probe");
                    read_output_until(&mut rx, &mut output, pty_output_timeout(), |t| {
                        visible_text(t)
                            .lines()
                            .any(|l| l.contains("FP=") && l.contains("|END"))
                    })
                    .await;
                    let text = visible_text(&String::from_utf8_lossy(&output));
                    let line = text
                        .lines()
                        .find(|l| l.contains("FP=") && l.contains("|END"))
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    eprintln!("[5017] {tag} footprint (vars|prompt|readline): {line}");
                    let untouched = line.ends_with("FP=0|False|False|END");
                    if hook == untouched {
                        failures.push(format!(
                            "{tag}: termiHub's PowerShell footprint is {line:?}, expected {}",
                            if hook { "the hook" } else { "none" }
                        ));
                    }
                }

                // The file browser follows `cd`: OSC 7 from PowerShell's hook
                // or cmd's passive follower, OSC 9;9 from cmd's hook. Without
                // the hook PowerShell's location is not followed (its process
                // directory does not change), so it is not checked.
                if hook || is_cmd {
                    output.clear();
                    let cd = format!("cd \"{}\"\r", target.display());
                    shell.write(cd.as_bytes()).expect("write cd");
                    let followed =
                        read_output_until(&mut rx, &mut output, pty_output_timeout(), |t| {
                            cwd_reports(t)
                                .iter()
                                .any(|cwd| cwd.to_lowercase().contains(&target_name))
                        })
                        .await;
                    if !followed {
                        failures.push(format!(
                            "{tag}: no cwd report for {} after cd: {:?}",
                            target.display(),
                            String::from_utf8_lossy(&output)
                        ));
                    }
                }
                shell.disconnect().await.ok();
            }
        }
        let _ = std::fs::remove_dir_all(&target);
        assert!(failures.is_empty(), "{}", failures.join("\n\n"));
    }

    /// Old saved connections use `"shellType"` instead of `"shell"`.
    #[tokio::test]
    #[serial(local_pty)]
    async fn connect_with_legacy_shell_type_key() {
        let mut shell = ScratchShellEnv::new().local_shell();
        let shell_name = integration_test_shell();

        let settings = serde_json::json!({ "shellType": shell_name });

        shell
            .connect(settings)
            .await
            .expect("connect with legacy shellType key should succeed");
        assert!(shell.is_connected());

        shell.disconnect().await.ok();
    }

    // ── Shell-integration injection for path-valued shells (#3728) ──

    fn bare_command(program: &str) -> ShellCommand {
        ShellCommand {
            program: program.to_string(),
            args: vec![],
            env: HashMap::new(),
            cwd: None,
            cols: 80,
            rows: 24,
        }
    }

    #[test]
    fn shell_integration_pwsh_path_uses_startup_args() {
        let pwsh = r"C:\Program Files\PowerShell\7\pwsh.exe";
        let (cmd, stdin) = apply_shell_integration(bare_command(pwsh), pwsh, true);
        assert!(stdin.is_none(), "pwsh setup must not go via stdin");
        assert_eq!(cmd.args[0], "-NoExit");
        assert_eq!(cmd.args[1], "-Command");
        assert_eq!(Some(cmd.args[2].as_str()), osc7_setup_command("powershell"));
    }

    #[test]
    fn shell_integration_pwsh_name_uses_startup_args() {
        let (cmd, stdin) = apply_shell_integration(bare_command("pwsh"), "pwsh", true);
        assert!(stdin.is_none());
        assert!(cmd.args.iter().any(|a| a == "-NoExit"));
    }

    #[test]
    fn shell_integration_cmd_path_uses_k_flag() {
        let cmd_path = r"C:\Windows\system32\CMD.EXE";
        let (cmd, stdin) = apply_shell_integration(bare_command(cmd_path), cmd_path, true);
        assert!(stdin.is_none());
        assert_eq!(cmd.args[0], "/K");
        assert_eq!(Some(cmd.args[1].as_str()), osc7_setup_command("cmd"));
    }

    #[test]
    fn shell_integration_bash_path_injects_via_stdin() {
        let (cmd, stdin) = apply_shell_integration(bare_command("/bin/bash"), "/bin/bash", true);
        assert!(cmd.args.is_empty());
        assert_eq!(stdin, osc7_setup_command("bash"));
        assert!(stdin.is_some());
    }

    /// #5009: new local and SSH connections start with the command-mark
    /// hook off — the form's default and the backend's fallback agree.
    #[test]
    fn new_connections_default_to_no_shell_hook() {
        #[allow(unused_mut)]
        let mut schemas = vec![LocalShell::new().settings_schema()];
        #[cfg(feature = "ssh")]
        schemas.push(crate::backends::ssh::Ssh::new().settings_schema());
        for schema in schemas {
            let field = schema
                .groups
                .iter()
                .flat_map(|g| g.fields.iter())
                .find(|f| f.key == "shellIntegration")
                .expect("shellIntegration field");
            assert_eq!(field.default, Some(serde_json::json!(false)));
        }
    }

    /// fish gets its setup as `--init-command`: run before the first prompt,
    /// never typed, so never echoed (#5009).
    #[test]
    fn shell_integration_fish_uses_init_command() {
        let (cmd, stdin) =
            apply_shell_integration(bare_command("/opt/homebrew/bin/fish"), "fish", true);
        assert!(stdin.is_none(), "fish setup must not be typed");
        assert_eq!(cmd.args[0], "--init-command");
        assert_eq!(Some(cmd.args[1].as_str()), osc7_setup_command("fish"));
        assert!(
            !cmd.args[1].contains("echo "),
            "prints nothing: {}",
            cmd.args[1]
        );
    }

    #[test]
    fn shell_integration_off_types_nothing_into_posix_shells() {
        for shell in ["/bin/bash", "zsh", "fish"] {
            let (cmd, stdin) = apply_shell_integration(bare_command(shell), shell, false);
            assert!(stdin.is_none(), "{shell}");
            assert!(cmd.args.is_empty(), "{shell}");
        }
    }

    /// With the setting off, PowerShell and cmd start untouched: no
    /// `-NoExit -Command` / `/K` setup, so no wrapped `prompt`, no
    /// `$global:__th_si`, no `PROMPT` change (#5017, as #5009 for bash/zsh).
    /// cmd's directory is still followed from its process; PowerShell's is
    /// not (its location is not its process directory) until command marks
    /// are turned on.
    #[test]
    fn windows_shells_start_untouched_with_the_setting_off() {
        for shell in [
            "powershell",
            "pwsh",
            r"C:\Program Files\PowerShell\7\pwsh.exe",
            r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe",
            "cmd",
            r"C:\Windows\system32\cmd.exe",
        ] {
            let (cmd, stdin) = apply_shell_integration(bare_command(shell), shell, false);
            assert!(stdin.is_none(), "{shell}");
            assert!(cmd.args.is_empty(), "{shell}: {:?}", cmd.args);
        }
    }

    #[test]
    fn shell_integration_unknown_path_gets_nothing() {
        let (cmd, stdin) =
            apply_shell_integration(bare_command("/opt/x/bin/mysh"), "/opt/x/bin/mysh", true);
        assert!(stdin.is_none());
        assert!(cmd.args.is_empty());
    }
}

#[cfg(all(test, unix))]
#[path = "local_shell_osc133_tests.rs"]
mod osc133_tests;

#[cfg(all(test, unix))]
#[path = "local_shell_setup_echo_tests.rs"]
mod setup_echo_tests;

#[cfg(all(test, unix))]
#[path = "local_shell_banner_rows_tests.rs"]
mod banner_rows_tests;

#[cfg(all(test, unix))]
#[path = "local_shell_side_effect_tests.rs"]
mod side_effect_tests;

#[cfg(all(test, unix))]
#[path = "local_shell_interrupt_tests.rs"]
mod interrupt_tests;

#[cfg(all(test, unix))]
#[path = "local_shell_env_bootstrap_tests.rs"]
mod env_bootstrap_tests;

#[cfg(all(test, windows))]
#[path = "local_shell_git_bash_tests.rs"]
mod git_bash_tests;

#[cfg(all(test, unix))]
#[path = "local_shell_startup_prompt_tests.rs"]
mod startup_prompt_tests;

#[cfg(test)]
#[path = "local_shell_exit_status_tests.rs"]
mod exit_status_tests;

#[cfg(test)]
#[path = "local_shell_custom_path_tests.rs"]
mod custom_path_tests;

#[cfg(all(test, unix))]
#[path = "local_shell_host_env_tests.rs"]
mod host_env_tests;
