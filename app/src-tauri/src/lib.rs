// Enforce the "no `.unwrap()`/`.expect()`/`panic!` in production Rust"
// policy (see `.claude/CLAUDE.md` → Rust). Denied for non-test builds; test code
// (`#[cfg(test)]` modules and `tests/` crates) is exempt via `not(test)`.
#![cfg_attr(
    not(test),
    deny(clippy::unwrap_used, clippy::expect_used, clippy::panic)
)]

/// Shared "desktop controls a service hosted on a remote agent" control layer:
/// the periodic agent `*.status` poller lifecycle reused by the embedded-server,
/// HTTP-monitor, and tunnel managers.
mod agent_service;
/// Agents authority (#2226, #2139): the shared `agents`
/// projection region + `agent.*` intents modeling the agents slice
/// (the ordered agent list + per-agent sessions/definitions/folders). Drives the
/// live UI (stateless-UI inversion complete, #2283) — see [`agents_projection`].
mod agents_projection;
/// Owned background-task tracking for deterministic shutdown: an
/// app-wide [`tokio_util::task::TaskTracker`] + [`tokio_util::sync::CancellationToken`]
/// held in managed state, so long-lived background tasks are cancelled and
/// awaited (bounded) at teardown instead of outliving it — see [`app_tasks`].
mod app_tasks;
/// The merged macro + workflow model, its store, run history and the boot
/// migration from the legacy macro and workflow files (#5818).
pub mod automations;
mod backup;
/// Ordered application boot phases: the wiring the
/// Tauri `setup()` callback runs, extracted from the former god-closure into
/// phase functions called in the identical order — see [`boot`].
mod boot;
/// Broadcast-membership authority (#2242, #2139, part of
/// #2206 / #2152): the client-scoped `broadcast@<clientId>` projection region +
/// `broadcast.*` intents modeling the `appStore` broadcast-input membership slice
/// (which tabs receive mirrored input, #1955 / #1956 / #1958). Drives the live UI
/// (stateless-UI inversion complete, #2283) — the frontend renders the broadcast
/// UI from the region and routes the membership actions through the intents; the
/// former `appStore` reducers were removed — see [`broadcast_projection`].
mod broadcast_projection;
mod cli;
mod commands;
mod connection;
/// Connections-tree authority (#2225, #2139/#2153): the shared
/// `connections` projection region + `connection.*` intents, wrapping the
/// existing saved-connection authority (`crate::connection`). Drives the live UI
/// (stateless-UI inversion complete, #2283) — see [`connections_projection`].
mod connections_projection;
mod credential;
mod embedded_servers;
/// File-browser view authority (#2228, #2139/#2153): the
/// client-scoped `file-browser@<clientId>` region + `fileBrowser.*` intents
/// modeling the file-browser UI state (browser panes, active mode, clipboard).
/// Drives the live UI (stateless-UI inversion complete, #2283). See
/// [`file_browser_projection`].
mod file_browser_projection;
/// File-system access: local FS, session-scoped SFTP ops, and the cancellable
/// transfer subsystem (public so integration tests can drive the transfer
/// subsystem / `TransferRegistry` directly — issue #1245).
pub mod files;
/// Layout authority (#2151, #2139): the client-scoped
/// `layout@<clientId>` projection region + `layout.*` intents, built on the
/// ported panel-tree algebra (#2143). Authoritative for panel-tree structure and
/// driving the live UI (inversion #2543/#2544, appStore mirror fields deleted in
/// #2562) — see [`layout`].
mod layout;
/// Native Linux X11 `CLIPBOARD`-selection binding for pasting remote-copied RDP
/// clipboard files into local apps with delayed rendering (`text/uri-list`) —
/// the X11 `CLIPBOARD` owner (#1815) plus the native-Wayland `wlr-data-control`
/// data source (#1847). Linux-only.
#[cfg(target_os = "linux")]
mod linux_clipboard;
/// Native macOS `NSPasteboard` binding for pasting remote-copied RDP clipboard
/// files into local apps with delayed rendering (#1804). macOS-only.
#[cfg(target_os = "macos")]
mod macos_clipboard;
/// Native macOS Services provider wiring the app-level "Open in termiHub"
/// Services-menu entry (#1409). macOS-only.
#[cfg(target_os = "macos")]
mod macos_services;
mod macros;
mod network;
mod plugin_protocol;
/// Native-plugin sandbox status (#4188, plugin OS-sandbox phase 6): the shared,
/// read-only `plugin-sandbox` projection region the Settings badges and the
/// bridge-denial toasts render from — see [`plugin_sandbox_projection`].
mod plugin_sandbox_projection;
/// Stateless-UI projection substrate (#2149): server-authoritative per-region
/// versioned diff channels with multi-subscriber fan-out. Public so integration
/// tests can drive the projector directly.
pub mod projection;
/// Authoritative restore-cohort state machine (#2206, #2139):
/// the client-scoped `restore-cohort@<clientId>` projection region + `restore.*`
/// intents, modelling the startup restore/launch cohort aggregation (#1146 /
/// #1227) on top of the ported restore-decision engine (`termihub_core::restore_mode`,
/// #2145). The sole source of truth driving the live UI's aggregate summary toast
/// (reducer removal) — see [`restore_cohort_projection`].
mod restore_cohort_projection;
pub mod run_location;
/// Scheduled workflows and macros: the backend-owned scheduler.
mod schedules;
mod session;
mod session_history;
/// Session-lifecycle authority (#2152, #2139): the
/// shared `session-lifecycle` projection region + `session.*` intents, built on
/// the ported auto-reconnect engine (#2144). Drives the live UI (stateless-UI
/// inversion complete, #2283) — see [`session_projection`].
mod session_projection;
/// App-settings authority (#2227, #2139/#2153): the shared
/// `settings` projection region + `settings.*` intents modeling the
/// `AppSettings` document (the persisted user-preferences slice), held as an
/// opaque JSON document. Drives the live UI (stateless-UI inversion complete,
/// #2283) — see [`settings_projection`].
mod settings_projection;
mod spawn;
/// System-monitor authority (#2224, #2139): the shared
/// `system-monitors` projection region + `monitor.*` intents, built on the
/// monitoring types shared with the agent crate (`termihub_core::monitoring`).
/// Drives the live UI (stateless-UI inversion complete, #2283) — see
/// [`system_monitor_projection`].
mod system_monitor_projection;
mod terminal;
/// Transfer-queue authority (#2229, #2139 / #2153): the shared
/// `transfers` projection region + `transfer.*` intents modeling the
/// Transfer Queue slice (per-transfer queue-row lifecycle + panel-minimized
/// flag). Drives the live UI (stateless-UI inversion complete, #2283). See
/// [`transfers_projection`].
mod transfers_projection;
mod tunnel;
mod utils;
/// Multi-window foundation (#1900): window creation/labelling, the
/// `session_id → owning_window` ownership map, and the tab hand-off queue.
mod window;
/// Native Windows clipboard binding for pasting remote-copied RDP clipboard files
/// into local apps with delayed rendering (`CF_HDROP`, #1814). Windows-only.
#[cfg(windows)]
mod windows_clipboard;
/// Workflow-run authority (#2243, #2139, part of
/// #2206 / #2152): the client-scoped `workflow-run@<clientId>` projection region
/// + `workflow.*` intents modeling the workflow-run state machine
/// (in-flight run progress + the dismissible local-process output panel, #1852 /
/// #1865). Drives the live UI (stateless-UI inversion complete, #2283) — see
/// [`workflow_projection`].
mod workflow_projection;
mod workflows;
mod workspace;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tauri::{Emitter, Manager, RunEvent, WindowEvent};
use tracing::{info, warn};

use connection::manager::ConnectionManager;
use connection::recovery::{RecoveryWarning, RecoveryWarningKind};
use connection::settings::{AppSettings, SettingsStorage};
use credential::{AutoLockTimer, CredentialManager, StorageMode};
use files::transfer::TransferRegistry;
use network::NetworkManager;
use session::manager::SessionManager;
use session::registry::build_desktop_registry;
use terminal::agent_manager::{AgentConnectionManager, AgentRpcClient};
use utils::config_paths::DirOutcome;
use utils::file_log;

/// Build the shared X server lifecycle manager (issue #1049).
///
/// On Windows it provides a managed VcXsrv instance; on other platforms it is a
/// report-only no-op that adopts the system's existing X server. The default
/// policy is to stop the managed server once the last X11 session closes.
///
/// The managed-server binary resolver returns the winget-installed `vcxsrv.exe`
/// at its canonical location (#1318). Adoption of an already-running X server
/// works on any platform; spawning a managed server is Windows-only (`cfg!(windows)`),
/// and if VcXsrv isn't installed the resolver surfaces a clear error pointing the
/// user at the X Servers panel to install it via winget.
///
/// The cookie provider (#1050) writes `.Xauthority` files under a temp
/// subdirectory; the files are ephemeral, regenerated per server start and
/// removed on stop.
fn build_xserver_manager() -> terminal::xserver::XServerManager {
    use terminal::xserver::auth::FileXAuthProvider;
    use terminal::xserver::manager::{CommandLauncher, TcpPortProbe};

    // The portable `data/tmp/` in portable mode (#5764), otherwise a per-user,
    // owner-only folder in the OS temp dir (#7726).
    let mode = utils::portable::detect_app_mode().unwrap_or(utils::portable::AppMode::Installed);
    let auth_dir = utils::app_dirs::xserver_auth_dir(&mode);

    terminal::xserver::XServerManager::new(
        Box::new(TcpPortProbe),
        Box::new(CommandLauncher),
        Box::new(terminal::xserver::windows::resolve_vcxsrv_path),
        Box::new(FileXAuthProvider::new(auth_dir, !mode.is_portable())),
        cfg!(windows),
        true,
    )
}

/// Handle a `termiHub spawn ...` invocation detected from the raw process
/// arguments before Tauri initialises (#1364).
///
/// A `--new-window` request always launches a fresh instance; otherwise the
/// request is forwarded to an already-running instance over the per-user IPC
/// rendezvous. On a successful forward the process exits. If no instance is
/// reachable (or the endpoint cannot be resolved), the request is returned so
/// the caller can launch as the running instance and handle it in `setup()`.
fn handle_spawn_command(request: spawn::SpawnRequest) -> Option<spawn::SpawnRequest> {
    if request.new_window {
        return Some(request);
    }

    let endpoint = match spawn::SpawnEndpoint::for_current_user() {
        Ok(endpoint) => endpoint,
        Err(e) => {
            eprintln!("Could not resolve spawn endpoint: {e}");
            return Some(request);
        }
    };

    match spawn::forward_to_running_instance(&endpoint, &request) {
        Ok(_response) => std::process::exit(0),
        Err(_) => Some(request),
    }
}

/// Handle the pre-init `install-shell-integration` / `uninstall-shell-integration`
/// subcommands (#1368). In portable mode the data-dir lock is taken first; if a
/// running instance holds it, the command changes nothing and exits non-zero
/// (#5245). Otherwise it applies the OS context-menu (un)registration, persists
/// the updated registration facts, and exits. Never returns — the process
/// terminates with a status code reflecting success or failure.
fn handle_shell_integration_command(install: bool) -> ! {
    use spawn::shell_integration_cli::ShellIntegrationCliError;
    match spawn::shell_integration_cli::run(install) {
        Ok(()) => {
            let action = if install { "installed" } else { "removed" };
            println!("Shell integration {action}.");
            std::process::exit(0);
        }
        Err(ShellIntegrationCliError::Refused(message)) => {
            eprintln!("{message}");
            std::process::exit(utils::data_dir_lock::HELD_EXIT_CODE);
        }
        Err(ShellIntegrationCliError::Failed(e)) => {
            eprintln!("Shell integration command failed: {e:#}");
            std::process::exit(1);
        }
    }
}

/// How long the app teardown waits for this process's sessions to close
/// (#7304). A Docker "new container" session stops its container here; one that
/// takes longer is reaped at the next start.
const QUIT_SESSION_CLOSE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);

/// How long the exit waits for the app teardown to finish (#7304): the session
/// closes plus the owned-task shutdown, each bounded on its own, and a margin.
/// A teardown that hangs past this is abandoned so the app always exits.
const TEARDOWN_EXIT_WAIT: std::time::Duration = std::time::Duration::from_secs(9);

/// Run app-wide teardown (local processes, tunnels, embedded/X servers, HTTP
/// monitors, transfers, sessions, owned tasks) when the app is actually going
/// away.
///
/// The asynchronous part is spawned off the event-loop thread: calling `emit()`
/// (or otherwise re-entering Tauri) directly inside a `RunEvent` handler
/// re-borrows a `RefCell` Tauri already holds mutably and panics, so the
/// cleanup runs on the async runtime. It is **not** left to race the process
/// exit (#7304): `RunEvent::Exit` waits for it through
/// [`wait_for_app_teardown`], bounded.
///
/// Invoked when the last window closes on Windows/Linux, and on an explicit quit
/// on macOS (where last-window-close instead keeps the app alive) — see the
/// per-OS policy in [`window::should_teardown_on_last_window`] /
/// [`window::quit::decide_exit_request`] (#1903, #4296).
fn run_app_teardown(app_handle: &tauri::AppHandle) {
    // Run once: an exit can reach here from both its exit path and
    // `RunEvent::Exit` (#4296).
    if let Some(quit) = app_handle.try_state::<window::quit::QuitCoordinator>() {
        if !quit.take_teardown() {
            return;
        }
    }
    // Remove this process's drag-out staging dirs (#3457) synchronously, so the
    // staged remote copies never outlive the app even if exit races the task below.
    if let Some(staging) = app_handle.try_state::<files::drag_out::DragOutStaging>() {
        staging.cleanup_all();
    }
    // Scrub every retained agent reattach secret (#3661) synchronously, so an
    // orderly quit never leaves a resolved agent password in memory past teardown.
    if let Some(agents) = app_handle.try_state::<Arc<dyn AgentRpcClient>>() {
        agents.clear_all_retained_agent_configs();
    }
    // The stored last session is final from here (#7304): the teardown below
    // closes the sessions, and a window reacting to its tabs closing must not
    // save a session without the tabs the user quit with.
    if let Some(last_session) =
        app_handle.try_state::<workspace::last_session::LastSessionManager>()
    {
        last_session.finalize();
    }
    // Kill every workflow `run-local-process` child synchronously (#7304): its
    // own task — and with it its timeout and `kill_on_drop` — dies with the app,
    // so nothing else would ever stop it.
    if let Some(processes) = app_handle.try_state::<commands::local_process::LocalProcessRegistry>()
    {
        let killed = processes.cancel_all();
        if killed > 0 {
            info!(
                killed,
                "Killed running local-process steps on teardown (#7304)"
            );
        }
    }
    let handle = app_handle.clone();
    tauri::async_runtime::spawn(async move {
        run_async_app_teardown(&handle).await;
        // Let a waiting exit go (#7304).
        if let Some(quit) = handle.try_state::<window::quit::QuitCoordinator>() {
            quit.mark_teardown_finished();
        }
    });
}

/// The asynchronous half of [`run_app_teardown`].
async fn run_async_app_teardown(handle: &tauri::AppHandle) {
    if let Some(mgr) = handle.try_state::<Arc<tunnel::tunnel_manager::TunnelManager>>() {
        mgr.stop_all();
    }
    if let Some(mgr) =
        handle.try_state::<Arc<embedded_servers::server_manager::EmbeddedServerManager>>()
    {
        mgr.stop_all();
    }
    // Stop the managed X server so no orphan vcxsrv.exe is left behind
    // (issue #1049). Adopted external servers are untouched.
    if let Some(mgr) = handle.try_state::<Arc<terminal::xserver::XServerManager>>() {
        mgr.stop();
    }
    // Cancel all HTTP monitor poll loops so in-flight reqwest requests are
    // aborted rather than abandoned on exit (#1147).
    if let Some(mgr) = handle.try_state::<Arc<NetworkManager>>() {
        mgr.stop_all_http_monitors();
    }
    // Cancel every in-flight transfer *before* closing sessions, so no
    // half-written file keeps a dedicated channel open during teardown
    // (#1245).
    if let Some(reg) = handle.try_state::<TransferRegistry>() {
        reg.cancel_all();
    }
    // Close the sessions this process hosts (#7304). The process exit ends
    // most of them anyway, but a Docker "new container" session only stops
    // its container in `disconnect()`: without this every quit with such a
    // tab open left a container running for good. Agent-hosted sessions are
    // not closed — they are meant to outlive the desktop. Session-scoped
    // SSH+SFTP connections go with their owning sessions (#2314).
    if let Some(sessions) = handle.try_state::<session::manager::SessionManager>() {
        sessions
            .close_local_sessions(QUIT_SESSION_CLOSE_TIMEOUT)
            .await;
    }

    // Deterministic owned-task shutdown. After the managers above
    // have signalled their own resources to stop, cancel the app-wide token
    // and wait — bounded — for every task spawned via `AppTasks` to finish,
    // so no tracked background task outlives teardown. This teardown task is
    // itself *not* tracked (bare `async_runtime::spawn`), so awaiting the
    // tracker cannot deadlock against the caller; the bound guarantees a
    // wedged task cannot hang exit.
    if let Some(tasks) = handle.try_state::<app_tasks::AppTasks>() {
        match tasks.shutdown(app_tasks::DEFAULT_SHUTDOWN_TIMEOUT).await {
            app_tasks::ShutdownOutcome::Completed => {
                info!("All owned background tasks finished on teardown")
            }
            app_tasks::ShutdownOutcome::TimedOut => warn!(
                timeout = ?app_tasks::DEFAULT_SHUTDOWN_TIMEOUT,
                "Owned-task shutdown timed out; proceeding with exit"
            ),
        }
    }
}

/// Hold the exit until the app teardown finished, bounded (#7304).
///
/// The teardown's asynchronous half runs on the async runtime while the exit
/// continues on the event-loop thread; without this the process ended
/// underneath it, so stopping the X server, cancelling transfers and closing
/// sessions only happened when the worker happened to win. Called from
/// `RunEvent::Exit`, where the event loop has finished: nothing re-enters Tauri
/// from this thread, it only waits on a condition variable.
fn wait_for_app_teardown(app_handle: &tauri::AppHandle) {
    let Some(quit) = app_handle.try_state::<window::quit::QuitCoordinator>() else {
        return;
    };
    if quit.wait_teardown_finished(TEARDOWN_EXIT_WAIT) {
        info!("App teardown finished before exit (#7304)");
    } else {
        warn!(
            timeout = ?TEARDOWN_EXIT_WAIT,
            "App teardown did not finish in time; exiting anyway (#7304)"
        );
    }
}

/// Which startup storage location is being prepared. Selects the wording of the
/// [`RecoveryWarning`] and the degrade-on-total-failure behavior when the
/// directory cannot be created.
#[derive(Clone, Copy)]
enum StartupStorage {
    /// The portable `data/` directory. On total failure the override is dropped
    /// so the app falls back to the OS default config location.
    PortableData,
    /// The per-user config directory. On total failure the preferred path is
    /// kept best-effort so later storage init still has a target.
    Config,
}

impl StartupStorage {
    /// The `file_name` bucket the warning is grouped under in the UI.
    fn file_name(self) -> &'static str {
        match self {
            StartupStorage::PortableData => "portable data directory",
            StartupStorage::Config => "config directory",
        }
    }

    /// Human-readable label for the directory in warning messages.
    fn label(self) -> &'static str {
        match self {
            StartupStorage::PortableData => "portable data",
            StartupStorage::Config => "configuration",
        }
    }
}

/// Build the [`RecoveryWarning`] for a failure to even *resolve* the config
/// directory (before any creation is attempted).
///
/// Split out so the "resolve failed -> temporary fallback + warn the user" path
/// is unit-testable without a Tauri `AppHandle`.
fn config_resolve_failure_warning(error: &str, fallback: &Path) -> RecoveryWarning {
    RecoveryWarning {
        kind: RecoveryWarningKind::Recovered,
        backup_path: None,
        file_name: StartupStorage::Config.file_name().to_string(),
        message: format!(
            "Could not determine the configuration directory. Using temporary storage at {}; \
             settings and credentials may not persist across restarts.",
            fallback.display()
        ),
        details: Some(error.to_string()),
    }
}

/// Map a directory-creation [`DirOutcome`] to the path startup should use plus an
/// optional [`RecoveryWarning`] describing any degradation.
///
/// This is what turns an unwritable config/data location into a user-visible
/// warning (surfaced via `get_recovery_warnings`) instead of only a log line,
/// while never panicking. `preferred` is the originally
/// intended directory — used in the warning detail and as the best-effort path
/// when even the temporary fallback cannot be created.
///
/// Returns `(None, _)` only for [`StartupStorage::PortableData`] total failure,
/// where startup drops the portable override and uses the OS default location.
fn resolve_startup_dir(
    outcome: DirOutcome,
    kind: StartupStorage,
    preferred: &Path,
) -> (Option<PathBuf>, Option<RecoveryWarning>) {
    match outcome {
        DirOutcome::Preferred(dir) => (Some(dir), None),
        DirOutcome::Fallback { dir, error } => {
            let warning = RecoveryWarning {
                kind: RecoveryWarningKind::Recovered,
                backup_path: None,
                file_name: kind.file_name().to_string(),
                message: format!(
                    "Could not create the {} directory. Using temporary storage at {}; data may \
                     not persist across restarts.",
                    kind.label(),
                    dir.display()
                ),
                details: Some(format!("{} ({error})", preferred.display())),
            };
            (Some(dir), Some(warning))
        }
        DirOutcome::Failed {
            preferred_error,
            fallback_error,
        } => {
            let chosen = match kind {
                StartupStorage::PortableData => None,
                StartupStorage::Config => Some(preferred.to_path_buf()),
            };
            let warning = RecoveryWarning {
                kind: RecoveryWarningKind::Recovered,
                backup_path: None,
                file_name: kind.file_name().to_string(),
                message: format!(
                    "Could not create the {} directory or a temporary fallback. Continuing \
                     best-effort; data may not persist across restarts.",
                    kind.label()
                ),
                details: Some(format!(
                    "{} ({preferred_error}); fallback failed ({fallback_error})",
                    preferred.display()
                )),
            };
            (chosen, Some(warning))
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() -> anyhow::Result<()> {
    // The clock the startup phases are measured from (#6427).
    boot::startup_phases::mark_start();
    // A process started by "Restore and restart" (#5647) refuses to start when
    // it lost the instance's isolation, and waits for the instance that
    // relaunched it to exit (releasing its locks) before anything else runs.
    // A test-bridge build restarted by the Windows Installer after an in-app
    // update gets its identity back from its arguments first (#6298).
    #[cfg(feature = "test-bridge")]
    utils::installer_identity::adopt_identity_args();
    utils::relaunch::prepare_relaunched_process();

    // Pre-init CLI routing: `spawn` / `(un)install-shell-integration` must be
    // handled from the raw args before the Tauri window is created, since
    // `cli().matches()` is only available inside `setup()` (#1364). A spawn
    // request this instance must handle itself (no running instance accepted
    // the forward) is threaded into `setup()` via `pending_spawn`.
    let raw_args: Vec<String> = std::env::args().skip(1).collect();

    // Top-level `--version`/`-V`, `--help`/`-h` and `--list-workspaces` must
    // print and exit before any window, spawn IPC, or logging setup, so they
    // work headlessly with no display (#2655). `tauri_plugin_cli`'s matches are
    // only available inside `setup()` (after the window is built), so these are
    // routed here from the raw args, ahead of the spawn/shell-integration
    // classification below. This also runs before the single-instance plugin,
    // which exits a second process during plugin setup — so the listing prints
    // even while an instance is already running (#3854).
    if let Some(flag) = cli::classify_info_flag(&raw_args) {
        cli::handle_info_flag(flag);
    }

    let pending_spawn = match spawn::classify_command(&raw_args) {
        spawn::Command::Spawn(request) => handle_spawn_command(request),
        spawn::Command::InstallShellIntegration => handle_shell_integration_command(true),
        spawn::Command::UninstallShellIntegration => handle_shell_integration_command(false),
        spawn::Command::None => None,
    };

    // Under the headless test bridge on macOS, turn off AppKit window occlusion
    // detection *before* NSApplication launches (it reads this user default
    // while launching). Without it, macOS marks the unfocused test window
    // occluded and WebKit throttles the page's timers, stalling the
    // frontend-driven agent-reconnect engine (#2480). setup() runs too late for
    // this default, so it must happen here. macOS-only, test-bridge-only, so
    // production/default is byte-identical.
    #[cfg(all(target_os = "macos", feature = "test-bridge"))]
    if utils::test_bridge::is_test_bridge_enabled() {
        utils::macos_unthrottle::pre_launch_disable_occlusion_detection();
    }

    // Portable mode: take the exclusive lock on the `data/` dir before any store
    // is built, so the same portable folder cannot run twice and clobber its own
    // config/session files (#3100). A contended lock shows an error and exits
    // here; the OS releases the lock when this process exits or crashes. Bound
    // for the whole of `run()` (the builder below runs the app to completion).
    //
    // ORDER (#5210): this must precede `init_tracing`, which opens the durable
    // log file — in portable mode that is `<data>/logs/termihub.log`, so a
    // refused second launch would otherwise still write the shared dir. The step
    // runs under a file-less scoped subscriber (warnings/errors to stderr, so the
    // refusal stays visible), and its buffered events are replayed once the
    // global subscriber is live. Installed mode takes no lock and logs nothing here.
    let (_data_dir_lock, early_lock_log) =
        boot::early_log::run_buffered(utils::data_dir_lock::lock_portable_data_dir_or_exit);

    // Build and install the global tracing subscriber. The ring buffer, durable file sink,
    // reloadable per-layer filter, and the load-bearing subscriber layer-attachment order all live
    // in `boot::logging::init_tracing` now; it returns the values threaded into the builder below.
    // The startup log lines and the panic hook stay here so they still run, in order, right after
    // the subscriber is live.
    let boot::logging::TracingInit {
        log_buffer,
        file_reload_handle,
        app_handle_slot,
        file_log_status,
    } = boot::logging::init_tracing();

    // The first lines of every run: they mark the run boundary in an appended
    // file and record the version a later post-mortem will need.
    match (&file_log_status, file_log::log_file_path()) {
        (Ok(()), Some(path)) => info!(
            version = env!("CARGO_PKG_VERSION"),
            pid = std::process::id(),
            log_file = %path.display(),
            "termiHub starting"
        ),
        (Err(e), _) => {
            info!(
                version = env!("CARGO_PKG_VERSION"),
                pid = std::process::id(),
                "termiHub starting"
            );
            warn!("Application log file unavailable, logging to memory only: {e}");
        }
        (Ok(()), None) => unreachable!("the writer opened, so a log path resolves"),
    }

    // Re-emit the data-dir lock's own log lines into the now-live sinks.
    early_lock_log.replay();

    // Durable panic reporting. Installed right after the subscriber is
    // live so a crash lands in the ring buffer and the synchronous file sink
    // before the process unwinds — the highest-value post-mortem event, which
    // otherwise leaves no trace in `termihub.log`.
    // It also leaves a redacted local crash report.
    utils::panic_hook::install(
        file_log::log_dir().map(|d| termihub_core::diagnostics::crash_report::crash_dir_in(&d)),
    );

    // Every app-owned write location follows the app mode (#5764): in portable
    // mode temp/staging files go to `data/tmp/` (emptied now and at exit), and
    // Tauri's cache/log/webview dirs are redirected into `data/` below.
    let app_mode = utils::portable::detect_app_mode().unwrap_or_else(|e| {
        warn!("Failed to detect app mode, defaulting to installed: {e}");
        utils::portable::AppMode::Installed
    });
    utils::app_dirs::publish_app_temp_dir(&app_mode);
    // Copies "Edit in VS Code" left behind when the app quit go; copies with
    // edits the server never got stay (#7726). Off the boot path.
    std::thread::spawn(commands::files::sweep_vscode_edits);
    let exit_app_mode = app_mode.clone();

    // Shared X server manager (#1049), held as an `Arc` so the provisioner
    // (#1052) and the Tauri commands can both reference the same instance.
    let x_server_manager = Arc::new(build_xserver_manager());

    // Registry routing connect-time X server download-consent replies (#1116)
    // from the `x_server_connect_consent_reply` command back to the paused
    // connect. Shared between that command and the provisioner.
    let x_server_consent_registry = Arc::new(terminal::xserver::ConnectConsentRegistry::new());

    // Assemble the Tauri builder prelude — plugins, eagerly-constructed managed
    // state, the conditional single-instance / test-bridge plugins, and the
    // plugin URI-scheme protocol. The terminal
    // `.setup(..).invoke_handler(..).build(..).run(..)` chain stays here verbatim.
    let builder = boot::builder::build(
        &x_server_manager,
        &x_server_consent_registry,
        log_buffer,
        file_reload_handle,
    );

    builder
        .setup(move |app| {
            // Tauri built the config window and its webview before this hook
            // (on Windows: the WebView2 environment and controller), #6427.
            boot::startup_phases::record(boot::startup_phases::BootPhase::Setup);
            // The in-app updater (#5758): registered only when the release
            // config gave this build an updater public key.
            commands::update_install::register(app);
            // Windows/Linux: the saved theme's title bar and background before
            // the frontend loads, so a light theme does not flash dark (#7187).
            window::chrome::apply_startup_appearance(app);
            // The phases run in the order fixed (and documented) by
            // `boot::sequence::run_setup_phases`.
            boot::sequence::run_setup_phases(&mut boot::sequence::LivePhases {
                app,
                app_handle_slot: &app_handle_slot,
                x_server_manager: &x_server_manager,
                x_server_consent_registry: &x_server_consent_registry,
                pending_spawn,
            });
            // Delete expired session transcripts from the default folder (#7761).
            if let Some(connections) = app.try_state::<connection::manager::ConnectionManager>() {
                session::session_log::spawn_startup_retention_sweep(&connections.get_settings());
            }

            boot::startup_phases::record(boot::startup_phases::BootPhase::SetupDone);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // Remote-desktop (graphical) commands — protocol-blind (#1680)
            commands::remote_desktop::remote_desktop_connect,
            commands::remote_desktop::remote_desktop_cancel_connect,
            commands::remote_desktop::remote_desktop_retry_reconnect_now,
            commands::remote_desktop::remote_desktop_resize,
            commands::remote_desktop::remote_desktop_request_full_frame,
            commands::remote_desktop::remote_desktop_subscribe_frames,
            commands::remote_desktop::remote_desktop_unsubscribe_frames,
            commands::remote_desktop::remote_desktop_set_frame_jpeg,
            commands::remote_desktop::remote_desktop_pending_cert_prompt,
            commands::remote_desktop::remote_desktop_file_channel,
            commands::remote_desktop::remote_desktop_upload,
            commands::remote_desktop_browse::remote_desktop_open_file_browser,
            commands::remote_desktop_browse::remote_desktop_file_browser_source,
            commands::remote_desktop_monitors::remote_desktop_monitor_layout,
            commands::remote_desktop_monitors::remote_desktop_set_monitor_layout,
            commands::remote_desktop::remote_desktop_send_input,
            commands::remote_desktop::remote_desktop_release_input,
            commands::remote_desktop::remote_desktop_send_clipboard,
            commands::remote_desktop::remote_desktop_get_clipboard,
            commands::remote_desktop::remote_desktop_remote_clipboard_files,
            commands::remote_desktop::remote_desktop_bind_clipboard_files,
            commands::remote_desktop_image::remote_desktop_clipboard_image_info,
            commands::remote_desktop_image::remote_desktop_copy_clipboard_image,
            commands::remote_desktop_image::remote_desktop_send_clipboard_image,
            commands::remote_desktop::remote_desktop_cert_decision,
            commands::remote_desktop::remote_desktop_disconnect,
            commands::remote_desktop::rdp_trust_list,
            commands::remote_desktop::rdp_trust_forget,
            commands::remote_desktop::rdp_trust_restore,
            // SSH host-key trust (#1959)
            commands::ssh_host_key::ssh_host_key_decision,
            commands::ssh_host_key::ssh_trust_list,
            commands::ssh_host_key::ssh_trust_forget,
            commands::ssh_host_key::ssh_trust_restore,
            commands::ssh_host_key::ssh_known_hosts_replace_preview,
            commands::ssh_host_key::ssh_known_hosts_replace,
            // SSH keyboard-interactive / OTP prompts (#3371)
            commands::ssh_host_key::ssh_keyboard_interactive_respond,
            // Stateless-UI projection substrate (#2149)
            commands::projection::intent_dispatch,
            commands::projection::projection_subscribe,
            commands::projection::projection_unsubscribe,
            commands::projection::projection_resync,
            // Plugin management layer (#1992)
            commands::plugin::list_plugins,
            commands::plugin::preview_plugin,
            commands::plugin::get_plugin_host_platform,
            commands::plugin::install_plugin,
            commands::plugin::uninstall_plugin,
            commands::plugin::enable_plugin,
            commands::plugin::disable_plugin,
            commands::plugin::get_plugin_settings,
            commands::plugin::update_plugin_settings,
            commands::plugin::read_plugin_file,
            // Plugin code-signing (#2036)
            commands::plugin::assess_plugin_trust,
            commands::plugin::list_trusted_publishers,
            commands::plugin::revoke_trusted_publisher,
            // Native-plugin trust gate: default-off + per-plugin ack
            commands::plugin::get_native_plugin_trust,
            commands::plugin::set_native_plugins_enabled,
            commands::plugin::acknowledge_native_plugin,
            commands::plugin::revoke_native_plugin_trust,
            // Opt-in plugin update check; downloads verify, never install
            commands::plugin_update::check_plugin_updates,
            commands::plugin_update::download_plugin_update,
            commands::plugin_index::fetch_plugin_index,
            commands::plugin_index::download_plugin_from_index,
            commands::plugin_index::download_plugin_from_url,
            // Session commands (replaces old terminal commands)
            commands::session::create_connection,
            commands::session::test_connection,
            commands::session::test_connection_cert_decision,
            commands::session::cancel_connecting,
            commands::connection_path::probe_connection_path_cmd,
            commands::connection_path::cancel_connection_path_probe,
            commands::ssh_config_import::import_ssh_config_hosts,
            commands::ssh_config_import::import_ssh_config_connections,
            commands::inventory_import::import_inventory_hosts,
            commands::mobaxterm_import::discover_mobaxterm_configs,
            commands::mobaxterm_import::preview_mobaxterm_import,
            commands::mobaxterm_import::import_mobaxterm_host_keys,
            commands::import_local_paths::locate_import_key_files,
            commands::putty_import::discover_putty_sessions,
            commands::putty_import::preview_putty_import,
            commands::putty_import::import_putty_host_keys,
            commands::session::get_connection_types,
            commands::session::rescan_connection_type,
            commands::session::send_input,
            commands::session::set_session_line_ending,
            commands::session::send_held_initial_command,
            commands::session::resize_terminal,
            commands::session::set_terminal_output_paused,
            commands::session::close_terminal,
            commands::session::reclaim_session,
            commands::session::list_local_sessions,
            commands::session::list_available_shells,
            commands::session::list_wsl_distributions,
            commands::session::get_default_shell,
            commands::session::check_custom_shell_path,
            commands::session::list_serial_ports,
            commands::session::list_serial_port_infos,
            commands::session::check_docker_available,
            commands::session::list_docker_containers,
            commands::session::check_podman_available,
            commands::session::validate_ssh_key,
            commands::session::is_ssh_key_encrypted,
            commands::ssh_keygen::ssh_keygen_defaults,
            commands::ssh_keygen::generate_ssh_key,
            commands::ssh_keygen::read_ssh_public_key,
            commands::ssh_keygen::ssh_install_public_key,
            // Session-based file browsing
            commands::session::session_list_files,
            commands::session::session_list_files_page,
            commands::session::session_read_file,
            commands::session::session_stat,
            commands::session::session_write_file,
            commands::session::session_upload_local_file,
            commands::session::session_download_to_local_file,
            commands::session::session_delete_file,
            commands::session::session_rename_file,
            commands::session::session_mkdir,
            commands::session::session_set_permissions,
            commands::session::session_set_owner,
            commands::session::session_create_symlink,
            commands::session::session_copy,
            commands::session::session_check_paste,
            // Session-scoped SFTP advanced ops & transfers (#2312)
            commands::session::session_realpath,
            commands::session::session_check_writable,
            commands::session::session_write_file_elevated,
            commands::session::session_has_exec_capability,
            commands::session::session_file_capabilities,
            commands::session::session_download,
            commands::session::session_upload,
            commands::session::session_upload_replace_preview,
            commands::session::session_supports_transfer_queue,
            commands::session::session_keeps_raw_names,
            commands::session::session_vscode_open_remote,
            // Session-based monitoring
            commands::session::session_get_capabilities,
            commands::session::session_input_hidden,
            commands::session::session_foreground_program,
            commands::session::session_monitoring_open,
            commands::session::session_monitoring_close,
            commands::session::session_monitoring_set_paused,
            commands::session::session_monitoring_set_interval,
            commands::session::session_monitoring_cancel,
            // Process list + kill
            commands::session::list_processes,
            commands::session::get_ssh_algorithms,
            commands::session::get_directory_fallback,
            commands::session::get_serial_advisory,
            commands::session::get_ssh_agent_forwarding,
            commands::session::get_serial_line_state,
            commands::session::get_serial_input_lines,
            commands::session::serial_line_control,
            commands::session::send_telnet_command,
            commands::session::kill_process,
            // Session output logging (#1960)
            commands::session::session_logging_start,
            commands::session::session_logging_stop,
            commands::session::session_logging_status,
            // Persistent session management
            commands::session::start_persistent_session,
            commands::session::adopt_persistent_session,
            commands::session::stop_persistent_session,
            commands::session::attach_persistent_tab,
            commands::session::detach_persistent_tab,
            commands::session::get_agent_session_buffer,
            commands::session::take_resumed_agent_session,
            commands::session::agent_session_ids,
            // Connection management
            commands::connection::load_connections_and_folders,
            commands::connection::save_connection,
            commands::connection::duplicate_connection,
            commands::connection::delete_connection,
            commands::connection::save_folder,
            commands::connection::move_folder,
            commands::connection::delete_folder,
            commands::connection::get_settings,
            commands::connection::save_settings,
            commands::shell_integration::get_shell_integration_status,
            commands::shell_integration::install_shell_integration,
            commands::shell_integration::uninstall_shell_integration,
            commands::shell_integration::save_shell_integration_settings,
            commands::shell_integration::remember_spawn_choice,
            commands::spawn::list_spawn_options,
            commands::spawn::resolve_container_spawn,
            commands::spawn::resolve_shell_spawn,
            commands::spawn::take_pending_spawn,
            commands::connection::move_connection_to_file,
            commands::connection::save_connection_to_file,
            commands::connection::reload_external_connections,
            commands::connection::save_remote_agent,
            commands::connection::delete_remote_agent,
            commands::connection::reorder_remote_agents,
            commands::connection::reorder_connections,
            commands::connection::reorder_favorites,
            commands::connection::export_connections_encrypted,
            commands::connection::preview_import,
            commands::connection::import_connections_with_credentials,
            commands::connection::get_recovery_warnings,
            // SFTP transfer cancellation (shared transfer-registry model; #1245).
            // The standalone UUID `sftp_*` session commands were retired in #2314;
            // SSH file browsing/transfer now goes through the `session_*` path.
            // Generic transfer-queue controls (shared model; #1336)
            commands::transfer::transfer_pause,
            commands::transfer::transfer_resume,
            commands::transfer::transfer_cancel,
            commands::transfer::transfer_retry,
            commands::transfer::session_copy_remote,
            commands::transfer::session_supports_remote_copy,
            commands::transfer::folder_paste_begin,
            commands::transfer::folder_paste_end,
            commands::transfer::folder_paste_link_transfer,
            commands::transfer::folder_paste_take_interrupted,
            commands::file_bookmarks::list_file_browser_bookmarks,
            commands::file_bookmarks::add_file_browser_bookmark,
            commands::file_bookmarks::rename_file_browser_bookmark,
            commands::file_bookmarks::remove_file_browser_bookmark,
            commands::files::get_home_dir,
            commands::files::local_list_dir,
            commands::files::local_list_drives,
            commands::files::drag_out_create_staging,
            commands::files::drag_out_discard_staging,
            commands::files::drag_out_stage_session,
            commands::files::drag_out_start,
            commands::files::local_copy_start,
            commands::files::local_mkdir,
            commands::files::local_delete,
            commands::files::local_move_to_trash,
            commands::files::local_restore_from_trash,
            commands::files::local_show_trash,
            commands::files::local_rename,
            commands::files::local_set_permissions,
            commands::files::local_set_owner,
            commands::files::local_create_symlink,
            commands::files::local_read_file,
            commands::files::local_read_file_bytes,
            commands::files::local_stat,
            commands::files::local_write_file,
            commands::files::local_open_folder,
            commands::files::watch_local_file,
            commands::files::unwatch_local_file,
            commands::files::watch_local_dir,
            commands::files::unwatch_local_dir,
            commands::files::vscode_available,
            commands::files::vscode_open_local,
            commands::files::vscode_edit_upload,
            // Agent management
            commands::agent::connect_agent,
            commands::agent::cancel_connect_agent,
            commands::agent::disconnect_agent,
            commands::agent::cancel_agent_update_reconnect,
            // Test-bridge-only: registered only when the bridge is
            // compiled in, so release builds expose no transport-sever command.
            #[cfg(feature = "test-bridge")]
            commands::agent::test_sever_agent_transport,
            commands::agent::prune_dead_agents,
            commands::agent::shutdown_agent,
            commands::agent::apply_agent_settings,
            commands::agent::request_agent_deferred_update,
            commands::agent::cancel_agent_deferred_update,
            commands::agent::request_agent_update,
            commands::agent::list_agent_sessions,
            commands::agent::list_agent_host_sessions,
            commands::agent_docker::list_agent_docker_containers,
            commands::agent_serial::list_agent_serial_ports,
            commands::agent_serial::list_agent_addresses,
            commands::agent::take_over_agent_session,
            commands::agent::close_agent_session,
            commands::agent::list_agent_connections,
            commands::agent::save_agent_definition,
            commands::agent::update_agent_definition,
            commands::agent::delete_agent_definition,
            commands::agent::create_agent_folder,
            commands::agent::update_agent_folder,
            commands::agent::delete_agent_folder,
            commands::agent::detect_agent_arch,
            commands::agent::check_local_agent_binary,
            commands::agent::setup_remote_agent,
            commands::agent::cancel_agent_setup,
            commands::agent::update_agent,
            commands::agent::update_agent_force,
            commands::agent::list_agent_hosts,
            // Logs
            commands::logs::get_logs,
            commands::logs::clear_logs,
            commands::logs::record_frontend_log,
            commands::logs::set_file_log_level,
            commands::logs::get_log_file_path,
            commands::diagnostics::get_crash_report_notice,
            commands::diagnostics::acknowledge_crash_reports,
            commands::diagnostics::read_crash_report,
            commands::diagnostics::preview_diagnostics_bundle,
            commands::diagnostics::preview_diagnostics_entry,
            commands::diagnostics::list_crash_reports,
            commands::diagnostics::export_diagnostics_bundle,
            commands::diagnostics::redact_diagnostic_text,
            commands::diagnostics::list_agent_crash_reports,
            commands::diagnostics::list_agent_logs,
            commands::diagnostics::get_agent_crash_notices,
            commands::diagnostics::acknowledge_agent_crash_notice,
            commands::diagnostics::read_agent_crash_report,
            // Workspaces
            commands::workspace::get_workspaces,
            commands::workspace::load_workspace,
            commands::workspace::save_workspace,
            commands::workspace::delete_workspace,
            commands::workspace::reorder_workspaces,
            commands::workspace::list_workspace_folders,
            commands::workspace::save_workspace_folders,
            commands::workspace::delete_workspace_folder,
            commands::workspace::move_workspaces_to_folder,
            commands::workspace::duplicate_workspace,
            commands::workspace::set_active_workspace,
            commands::workspace::get_active_workspace,
            commands::workspace::get_cli_workspace,
            commands::workspace::export_workspaces,
            commands::workspace::import_workspaces,
            commands::workspace::save_last_session,
            commands::workspace::load_last_session,
            commands::workspace::clear_last_session,
            // Startup session-restore decision logic, wired to core (#2200)
            commands::restore_mode::restore_resolve_mode,
            commands::restore_mode::restore_summarize_last_session,
            commands::restore_mode::restore_filter_session_by_selection,
            // Multi-window foundation (#1900)
            commands::window::open_window,
            commands::window::claim_session,
            commands::window::release_session,
            commands::window::list_session_owners,
            commands::window::focus_window,
            commands::window::list_windows,
            commands::window_drop::window_at_drop_point,
            commands::window_drop::move_window_to_drop_point,
            commands::window_geometry::restore_window_geometry,
            commands::window::report_window_tab_count,
            commands::window::report_window_layout,
            commands::window::collect_window_layouts,
            commands::window::is_session_saver,
            commands::window::take_pending_window_restore,
            commands::window::take_pending_handoffs,
            commands::window::send_handoff_to_window,
            commands::window::replay_session_scrollback,
            // Explicit-quit handshake (#4296)
            commands::window::quit_window_ready,
            commands::window::quit_window_prompting,
            commands::window::quit_window_listening,
            commands::window::cancel_quit,
            // A restart termiHub starts asks the quit's question (#8569)
            commands::window::quit_request_reason,
            commands::window::quit_lead_window,
            commands::window::request_restart_consent,
            commands::window::restart_app,
            // Windows/Linux app chrome (#7187)
            commands::window::request_app_quit,
            commands::window::set_window_appearance,
            commands::window::set_window_title,
            // Test-bridge-only (#3657): a normal quit so an
            // LLVM-instrumented test build writes its coverage profile.
            #[cfg(feature = "test-bridge")]
            commands::window::test_exit_app,
            // Test-bridge-only (#7064): lay windows out for the
            // tear-off grades.
            #[cfg(feature = "test-bridge")]
            commands::window::test_move_window,
            // Test-bridge-only (#4122): fs access for a stubbed
            // native-dialog path, the grant a real dialog pick makes.
            #[cfg(feature = "test-bridge")]
            commands::test_dialog::test_allow_dialog_path,
            // Session history
            commands::session_history::get_session_history,
            commands::session_history::record_session,
            commands::session_history::set_history_entry_pinned,
            commands::session_history::mark_history_entry_promoted,
            commands::session_history::remove_history_entry,
            commands::session_history::clear_session_history,
            // Automations (#5818): the merged macro + workflow store
            commands::automations::list_automations,
            commands::automations::get_automation,
            commands::automations::save_automation,
            commands::automations::import_automation,
            commands::automations::delete_automation,
            commands::automations::reorder_automations,
            commands::automations::list_automation_folders,
            commands::automations::save_automation_folders,
            commands::automations::delete_automation_folder,
            commands::automations::move_automations_to_folder,
            commands::automations::list_automation_runs,
            commands::automations::record_automation_run,
            commands::automations::clear_automation_run_history,
            // Scheduled runs
            commands::schedules::list_schedules,
            commands::schedules::save_schedule,
            commands::schedules::delete_schedule,
            commands::schedules::reorder_schedules,
            commands::schedules::set_schedule_enabled,
            commands::schedules::set_schedules_paused,
            commands::schedules::run_schedule_now,
            commands::schedules::preview_schedule_next_run,
            commands::schedules::clear_schedule_history,
            commands::schedules::report_schedule_run,
            commands::schedules::register_schedule_window,
            commands::schedules::ack_schedule_run,
            commands::schedules::schedule_run_coverage,
            commands::local_process::check_local_process,
            commands::local_process::run_local_process,
            commands::local_process::confirm_local_process,
            commands::local_process::list_confirmed_local_commands,
            commands::local_process::revoke_confirmed_local_commands,
            commands::local_process::interpreters_among,
            commands::local_process::cancel_local_process,
            // Network diagnostics
            commands::network::network_port_scan,
            commands::network::network_port_scan_cancel,
            commands::network::probe_target_reachable,
            commands::network::network_ping_start,
            commands::network::network_ping_stop,
            commands::network::network_ping_sweep,
            commands::network::network_ping_sweep_cancel,
            commands::network::network_dns_lookup,
            commands::network::network_open_ports,
            commands::network::network_traceroute,
            commands::network::network_traceroute_cancel,
            commands::network::network_wol_send,
            commands::network::network_wol_devices_list,
            commands::network::network_wol_device_save,
            commands::network::network_wol_device_delete,
            commands::network::network_wol_device_reorder,
            commands::network::list_network_tool_runs,
            commands::network::record_network_tool_run,
            commands::network::delete_network_tool_run,
            commands::network::clear_network_tool_history,
            commands::network::network_http_monitor_start,
            commands::network::network_http_monitor_update,
            commands::network::network_http_monitor_stop,
            commands::network::network_http_monitor_remove,
            commands::network::network_http_monitor_pause,
            commands::network::network_http_monitor_resume,
            commands::network::network_http_monitor_stop_all,
            commands::network::network_http_monitor_list,
            commands::network::network_http_monitor_folders,
            commands::network::network_http_monitor_save_folders,
            commands::network::network_http_monitor_delete_folder,
            commands::network::network_http_monitor_move_to_folder,
            commands::network::network_http_monitor_reorder,
            commands::network::list_http_monitor_checks,
            commands::network::clear_http_monitor_history,
            commands::network::set_network_tool_run_location,
            // Embedded servers
            commands::embedded_servers::save_embedded_server,
            commands::embedded_servers::delete_embedded_server,
            commands::embedded_servers::reorder_embedded_servers,
            commands::embedded_servers::save_embedded_server_folders,
            commands::embedded_servers::delete_embedded_server_folder,
            commands::embedded_servers::move_embedded_servers_to_folder,
            commands::embedded_servers::get_embedded_server_activity,
            commands::embedded_servers::clear_embedded_server_activity,
            commands::embedded_servers::start_embedded_server,
            commands::embedded_servers::stop_embedded_server,
            commands::embedded_servers::check_embedded_servers,
            commands::embedded_servers::get_service_events,
            commands::embedded_servers::restore_embedded_server,
            commands::embedded_servers::keep_embedded_server_running,
            commands::embedded_servers::list_network_interfaces,
            // Credentials
            commands::credential::get_credential_store_status,
            commands::credential::count_saved_credentials,
            commands::credential::count_all_saved_credentials,
            commands::credential::delete_all_saved_credentials,
            commands::credential::unlock_credential_store,
            commands::credential::reset_credential_store,
            commands::credential::lock_credential_store,
            commands::credential::change_master_password,
            commands::credential::set_up_master_password,
            commands::credential::switch_credential_store,
            commands::credential::mark_credential_storage_chosen,
            commands::credential::store_credential,
            commands::credential::resolve_credential,
            commands::credential::resolve_field_secrets,
            commands::credential::store_field_secrets,
            commands::credential::list_stored_field_secret_keys,
            commands::credential::clear_field_secrets,
            commands::saved_secrets::list_stored_connection_secrets,
            commands::saved_secrets::clear_connection_secrets,
            commands::saved_secrets::list_saved_secret_owners,
            commands::saved_secrets::forget_saved_secrets,
            commands::credential::set_auto_lock_timeout,
            commands::named_credential::list_named_credentials,
            commands::named_credential::create_named_credential,
            commands::named_credential::rename_named_credential,
            commands::named_credential::rotate_named_credential,
            commands::named_credential::delete_named_credential,
            commands::named_credential::resolve_named_credential,
            commands::os_auth::get_os_auth_info,
            commands::os_auth::enable_biometric_unlock,
            commands::os_auth::disable_biometric_unlock,
            commands::os_auth::unlock_credential_store_biometric,
            commands::credential_vault::preview_credential_vault_import,
            commands::credential_vault::import_credential_vault,
            commands::credential_vault::list_credential_reset_backups,
            commands::credential_vault::preview_credential_reset_restore,
            commands::credential_vault::restore_credential_reset_backup,
            // Unified backup and restore
            commands::backup::list_backup_sections,
            commands::backup::export_backup,
            commands::backup::save_backup_file,
            commands::export_file::save_export_file,
            commands::backup::read_backup_header,
            commands::backup::preview_backup_restore,
            commands::backup::apply_backup_restore,
            commands::backup::list_restored_off,
            commands::backup::dismiss_restored_off,
            commands::backup::get_restore_safety_notice,
            commands::backup::get_kept_restore_safety_copy,
            commands::backup::dismiss_restore_safety_notice,
            commands::backup::undo_backup_restore,
            commands::backup::delete_restore_safety_copy,
            commands::backup::classify_backup_file,
            commands::backup::restart_after_backup_restore,
            // Portable mode
            commands::portable::get_app_mode,
            commands::portable::get_config_dir,
            commands::portable::list_config_files,
            commands::portable::export_config_to_portable,
            commands::portable::import_config_from_portable,
            // About screen: bundled third-party license notices
            commands::about::get_third_party_notices,
            commands::open_external::open_external_url,
            // Update checker
            commands::update::get_app_info,
            commands::update::check_for_updates,
            commands::update::skip_update_version,
            commands::update::clear_skipped_version,
            commands::update::set_update_auto_check,
            // In-app updater (#5758): download + verify, then install + restart
            commands::update_install::download_app_update,
            commands::update_install::install_app_update_and_restart,
            // X server provisioning
            commands::xserver::x_server_status,
            commands::xserver::x_server_ensure,
            commands::xserver::x_server_stop,
            commands::xserver::x_server_install_dependency,
            commands::xserver::x_server_connect_consent_reply,
        ])
        .build({
            // `mut` is only needed for the test-bridge CSP relaxation below
            // (feature = "test-bridge"); release builds never mutate the context.
            // Generated by build.rs (`tauri_build::CodegenContext`), not the
            // `generate_context!()` macro, so a fresh build does not compile
            // this crate twice (#3916). The generated code `.unwrap()`s and
            // `.expect()`s internally, exactly as the macro's output did (same
            // tauri-codegen). Macro output was exempt from the no-panic lints as
            // external-macro code; `include!`d code is not, so allow them for
            // this one generated statement only.
            #[allow(clippy::unwrap_used, clippy::expect_used)]
            let mut context = tauri::tauri_build_context!();
            // Portable mode: cache, log and webview data dirs live in `data/`,
            // and on macOS (where WKWebView's data folder cannot move) the
            // windows use an in-memory web data store (#5764).
            context.config_mut().app.app_directories_override =
                utils::app_dirs::directories_override(&app_mode);
            if utils::app_dirs::use_ephemeral_webview_store(&app_mode) {
                for window in &mut context.config_mut().app.windows {
                    window.incognito = true;
                }
            }
            // In WebSocket test-bridge mode, widen `connect-src` so the in-app
            // bridge's `ws://127.0.0.1:<port>` client (`app/src/testbridge/wsClient.ts`)
            // is permitted by the built bundle's secure-origin (`tauri://localhost`)
            // CSP — otherwise WebKit rejects the socket with `SecurityError` and the
            // automated full-app system-test lane never connects (#2480).
            //
            // Test-bridge-only: the relaxation is compiled out of release
            // builds entirely, so no shipped binary can widen its CSP at runtime —
            // the released CSP is byte-identical to `tauri.conf.json`.
            #[cfg(feature = "test-bridge")]
            utils::test_bridge::relax_csp_if_test_bridge(
                &mut context.config_mut().app.security.csp,
            );
            // `build` creates the main window and its webview next (#6427).
            boot::startup_phases::record_main_window_create();
            context
        })
        .map_err(|e| anyhow::anyhow!("error while building tauri application: {e}"))?
        .run(move |app_handle, event| {
            // Shutdown breadcrumbs (#1570). The 2026-07-17 post-mortem could only
            // establish that termiHub had exited *cleanly* by reading Apple's
            // unified log — the app itself recorded nothing on the way out. These
            // three events make the clean-exit path self-evident from termiHub's
            // own log, and their *absence* before a restart is what distinguishes
            // a clean shutdown from a kill or a crash.
            match &event {
                RunEvent::WindowEvent {
                    label,
                    event: WindowEvent::CloseRequested { .. },
                    ..
                } => info!(window = %label, "Window close requested"),
                RunEvent::ExitRequested { .. } => info!("Exit requested, shutting down"),
                RunEvent::Exit => info!("termiHub exited cleanly"),
                _ => {}
            }

            // Per-OS quit policy (#1903) + explicit-quit decision (#4296). On
            // macOS, closing the last window does NOT quit the app (WKWebView
            // convention: it stays in the Dock). An explicit quit (Cmd+Q / menu
            // Quit / `AppHandle::exit`, `code == Some`) with windows open is
            // prevented until every window agreed through the same decision the
            // window close uses; see `window::quit`. A proceeding exit runs the
            // teardown that the last window's Destroyed did not already run.
            if let RunEvent::ExitRequested { code, api, .. } = &event {
                let phase = app_handle
                    .try_state::<window::quit::QuitCoordinator>()
                    .map_or(window::quit::QuitPhase::Confirmed, |q| q.phase());
                let decision = window::quit::decide_exit_request(
                    *code,
                    cfg!(target_os = "macos"),
                    app_handle.webview_windows().len(),
                    phase,
                );
                match decision {
                    window::quit::ExitDecision::KeepAliveInDock => {
                        info!("Last window closed; keeping app alive (macOS Dock) (#1903)");
                        api.prevent_exit();
                    }
                    window::quit::ExitDecision::PreventAndPrompt
                    | window::quit::ExitDecision::PreventWhilePrompting => {
                        api.prevent_exit();
                        window::quit::start_quit_flow(app_handle);
                    }
                    window::quit::ExitDecision::Proceed => {
                        if code.is_some() || cfg!(target_os = "macos") {
                            info!("Quit proceeding; running app-wide teardown (#1903)");
                            run_app_teardown(app_handle);
                        }
                    }
                }
            }

            // An exit that bypassed `ExitRequested` (macOS `terminate:` from the
            // Dock's Quit, logout or shutdown) still gets its teardown (#4296).
            if let RunEvent::Exit = &event {
                run_app_teardown(app_handle);
                // The teardown runs on the async runtime: wait for it (bounded)
                // so the process does not end underneath it (#7304).
                wait_for_app_teardown(app_handle);
                utils::app_dirs::clean_app_temp_dir(&exit_app_mode);
                // A relaunch was already spawned (#5647): finish the exit the way
                // Tauri's own restart does — clean up, then exit with code 0
                // rather than the restart exit code.
                if utils::relaunch::relaunch_pending() {
                    info!("Exiting for the relaunch");
                    app_handle.cleanup_before_exit();
                    std::process::exit(0);
                }
            }

            // On macOS the app can outlive its windows; a Dock-icon click with no
            // open windows must recreate one so the app is reachable again. The
            // richer restore-on-reopen behaviour is #1905; this creates a fresh
            // empty window (as a "Move to Window" / "New Window" destination).
            #[cfg(target_os = "macos")]
            if let RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } = &event
            {
                if app_handle.webview_windows().is_empty() {
                    info!("Reopen with no windows; recreating a window (#1903)");
                    // macOS-only, so the Windows WebView2 sync-creation
                    // deadlock (#4024) cannot apply to this event handler.
                    if let Err(e) = commands::window::open_blank_window(app_handle) {
                        tracing::error!("Failed to recreate window on reopen: {e}");
                    }
                }
            }

            // A moved or resized window re-saves the session (#7057): the
            // main window persists on `window-layout-changed`, debounced, and
            // reads every window's live geometry then.
            if let RunEvent::WindowEvent {
                label,
                event: WindowEvent::Moved(_) | WindowEvent::Resized(_),
                ..
            } = &event
            {
                // Before the save below reads it: where the window is now,
                // for the rect it had before a maximize (#7329).
                if let Some(moved) = app_handle.get_webview_window(label) {
                    commands::window_geometry::track_window_geometry(&moved);
                }
                use crate::window::events::WindowEventSink;
                if let Err(e) = app_handle.window_layout_changed() {
                    tracing::debug!("Failed to emit window-layout-changed on move/resize: {e}");
                }
            }

            if let RunEvent::WindowEvent {
                label,
                event: WindowEvent::Destroyed,
                ..
            } = &event
            {
                commands::window_geometry::forget_window_geometry(label);
                // Release any session ownership held by the destroyed window so the
                // `session_id → window` map never points at a window that no longer
                // exists (#1900). Cheap, synchronous, safe on the event-loop thread.
                if let Some(wm) = app_handle.try_state::<window::WindowManager>() {
                    let released = wm.release_all_for_window(label);
                    if !released.is_empty() {
                        info!(
                            window = %label,
                            count = released.len(),
                            "Released session ownership for destroyed window (#1900)"
                        );
                    }
                    // Drop the window's reported tab count (#1910) so the
                    // "Move to Window ▸" picker never lists a stale count for a
                    // window that no longer exists.
                    wm.forget_tab_count(label);
                    // Free the window's number so the next new window reuses
                    // it (#8681): two open windows read "Main window" and
                    // "Window 2", never "Window 7".
                    wm.release_label(label);
                    // Drop the window's reported layout slice (#1925) so an
                    // assembled last-session / workspace document never carries a
                    // window that no longer exists. A surviving window's next
                    // layout change re-persists without it.
                    wm.forget_layout(label);
                }
                // Release the destroyed window's projection client identities
                // and detach their subscriptions (#3444), so a later
                // window can never inherit them and dead sinks do not linger.
                if let Some(ps) = app_handle.try_state::<commands::projection::ProjectionState>() {
                    ps.release_principal(label);
                }
                // A window destroyed while a quit awaits its answer can no longer
                // answer; stop waiting on it (#4296).
                // When it led the quit, another window takes the lead (#9150).
                window::quit::on_window_gone(app_handle, label);
                // Drop the window's binary remote-desktop frame channels (#4291).
                if let Some(frames) = app_handle
                    .try_state::<session::remote_desktop_frames::RemoteDesktopFrameChannels>(
                ) {
                    frames.remove_window(label);
                }

                // App-wide teardown (tunnels, embedded/X servers, transfers, SFTP)
                // must only run when the *last* window closes — i.e. the app is
                // actually going away. With multi-window (#1900) a secondary window
                // closing must not tear down resources the remaining windows still
                // use.
                let is_last_window = app_handle.webview_windows().is_empty();
                if !is_last_window {
                    info!(
                        window = %label,
                        "Secondary window destroyed; skipping app-wide teardown (#1900)"
                    );
                    // Notify the remaining windows that the window set shrank so
                    // the status-bar affordance (#1902) refreshes its count.
                    // emit() must run off the event-loop thread: calling it
                    // directly here re-enters a RefCell Tauri already holds.
                    let handle = app_handle.clone();
                    tauri::async_runtime::spawn(async move {
                        use crate::window::events::WindowEventSink;
                        if let Err(e) = handle.windows_changed() {
                            tracing::warn!("Failed to emit windows-changed on destroy: {e}");
                        }
                        // The session no longer holds the destroyed window:
                        // the saving window re-persists it now (#7303), rather
                        // than at some later layout change.
                        if let Err(e) = handle.window_layout_changed() {
                            tracing::debug!("Failed to emit window-layout-changed on destroy: {e}");
                        }
                        // The destroyed window's sessions were just released
                        // (release_all_for_window above), so push the ownership
                        // change too (#1985) — a surviving window refreshes its
                        // mirror without waiting on a transfer-progress event.
                        if let Err(e) = handle.session_ownership_changed() {
                            tracing::warn!(
                                "Failed to emit session-ownership-changed on destroy: {e}"
                            );
                        }
                    });
                    return;
                }

                // Last window closed. Per-OS policy (#1903): Windows/Linux quit
                // now, so tear down here; macOS keeps the app alive in the Dock,
                // deferring teardown to an explicit quit (handled above in
                // `ExitRequested`) so a reopened window still has its resources.
                if window::should_teardown_on_last_window() {
                    info!(window = %label, "Last window closed; running app-wide teardown (#1903)");
                    run_app_teardown(app_handle);
                } else {
                    info!(
                        window = %label,
                        "Last window closed on macOS; app stays alive, teardown deferred (#1903)"
                    );
                }
            }
        });
    Ok(())
}

#[cfg(test)]
mod startup_storage_tests;

#[cfg(test)]
mod ipc_wire_fixtures;

#[cfg(test)]
mod test_support;
