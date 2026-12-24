//! Guarded local-process execution for the `run-local-process` workflow step
//! (#1857) — the highest-risk step in the Workflow Automation epic (#1851),
//! because it runs a program on the **user's own machine** rather than streaming
//! text into a remote session.
//!
//! The security model is layered:
//!
//! 1. **Decided at the trust boundary.** [`run_local_process`] starts a program only
//!    when [`super::local_process_policy`] says so, from the persisted settings:
//!    experimental features and the opt-in must be on (#5988), and the program must
//!    be on the user's list or be the file the user approved for this run (#5994).
//!    A command of an automation that is not the user's own must have been confirmed
//!    as it is, or be approved for this run (#6019).
//!    It then starts exactly the file that was judged. That module states the rule
//!    and what it does not protect against (the window itself, above all).
//! 2. **Direct argv — never a shell.** The program is spawned with
//!    [`tokio::process::Command`] from `program` + a discrete `args` vector. No
//!    shell is ever involved and no argument is concatenated into a command line,
//!    so workflow-controlled strings cannot be interpreted as shell syntax.
//! 3. **Bounded and observable.** Execution is wrapped in a timeout, can be
//!    cancelled through [`cancel_local_process`], streams stdout/stderr back as
//!    events, and surfaces the process exit code.
//!
//! The spawn/stream/bound core lives in [`execute_local_process`] with no Tauri
//! dependency so the guardrails can be unit-tested directly.

use std::collections::HashMap;
use std::path::Path;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use termihub_core::util::quote_name::quote_name;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::Command;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use tracing::{debug, warn};

use super::local_process_policy::{self, LocalProcessCheck, Program, SearchEnv};
use crate::automations::manager::AutomationManager;
use crate::automations::trust::{ConfirmedCommand, Standing};
use crate::connection::settings::{AppSettings, SettingsStorage};
use crate::utils::child_job::{end_tree_with, TreeKill};
use crate::utils::errors::TerminalError;

/// Tauri event carrying one streamed line of a local process's output, keyed by
/// `run_id` so the frontend can route it to the right workflow run view.
pub const EVENT_LOCAL_PROCESS_OUTPUT: &str = "workflow-local-process-output";

/// Default execution timeout when the caller does not specify one (30s).
const DEFAULT_TIMEOUT_MS: u64 = 30_000;
/// Hard upper bound on the execution timeout (10 minutes) so a caller cannot ask
/// for an effectively unbounded process.
const MAX_TIMEOUT_MS: u64 = 600_000;

/// Bound on buffered local-process output lines before the reader task applies
/// backpressure. Once this many lines are queued the reader `.await`s
/// the send instead of growing the queue, which stalls the pipe read and lets the
/// OS pipe buffer back the child off — bounding memory with **zero dropped
/// output**. Output completeness is a correctness requirement here: a dropped line
/// would silently corrupt the terminal/run view, so backpressure (not drop) is the
/// only acceptable overflow policy. Generous so a briefly-stalled frontend rarely
/// throttles a well-behaved process.
const LOCAL_PROCESS_OUTPUT_QUEUE_CAP: usize = 1024;

/// One streamed line of local-process output.
#[derive(Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[cfg_attr(test, ts(rename = "LocalProcessOutputChunk"))]
#[serde(rename_all = "camelCase")]
struct LocalProcessOutputEvent {
    /// The run id this output belongs to.
    run_id: String,
    /// Which stream produced the line: `"stdout"` or `"stderr"`.
    #[cfg_attr(test, ts(type = "\"stdout\" | \"stderr\""))]
    stream: String,
    /// The line of text (without its trailing newline).
    line: String,
}

/// The terminal outcome of a local-process execution, returned to the runner.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct LocalProcessOutcome {
    /// The process exit code, or `None` when the process was killed (cancelled or
    /// timed out) and so never reported one.
    pub exit_code: Option<i32>,
    /// `true` when the process was killed because it exceeded the timeout.
    pub timed_out: bool,
    /// `true` when the process was killed because the run was cancelled.
    pub cancelled: bool,
}

/// Registry of in-flight local processes, keyed by `run_id`, so a run can be
/// cancelled from the frontend. Managed Tauri state; the inner map is `Arc`-shared
/// so a spawned execution can clear its own entry on completion.
#[derive(Default, Clone)]
pub struct LocalProcessRegistry {
    active: Arc<Mutex<HashMap<String, Arc<CancellationToken>>>>,
    /// The children that are running right now, for [`Self::cancel_all`].
    running: RunningChildren,
}

/// What ends a child's whole tree besides its process id: its Windows job
/// object (#7335). Always `None` on Unix, where the process group does it.
type ChildTree = Option<Arc<dyn TreeKill>>;

/// The process ids of the children that are running right now (#7304), each
/// with its job object where it has one (#7335).
///
/// A run's cancel token is honoured by its own task, which then kills the
/// child — too late when the app is exiting, because the task dies with the
/// process and `kill_on_drop` never runs. The app teardown instead kills
/// synchronously, through [`RunningChildren::kill_all`].
#[derive(Default, Clone)]
pub(crate) struct RunningChildren {
    pids: Arc<Mutex<HashMap<u32, ChildTree>>>,
}

impl RunningChildren {
    /// Record a spawned child, and the job it was put into, until the returned
    /// guard is dropped.
    fn track(&self, pid: u32, tree: ChildTree) -> RunningChild {
        self.pids
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(pid, tree);
        RunningChild {
            pid,
            children: self.clone(),
        }
    }

    /// Kill every recorded child and what it started now: through its job
    /// object on Windows, its process group on Unix. Returns how many were
    /// signalled.
    pub(crate) fn kill_all(&self) -> usize {
        let children: Vec<(u32, ChildTree)> = self
            .pids
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .drain()
            .collect();
        for (pid, tree) in &children {
            end_tree_with(tree.as_deref(), || kill_process_tree(*pid));
        }
        children.len()
    }

    #[cfg(test)]
    fn pids(&self) -> Vec<u32> {
        self.pids
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .keys()
            .copied()
            .collect()
    }
}

/// Forgets its child when dropped — after the child was reaped, so its pid can
/// no longer be signalled once the OS may hand it to another process.
struct RunningChild {
    pid: u32,
    children: RunningChildren,
}

impl Drop for RunningChild {
    fn drop(&mut self) {
        self.children
            .pids
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&self.pid);
    }
}

/// Kill the child `pid` and everything it started.
///
/// On Unix the child leads its own process group (see
/// [`execute_local_process_tracked`]), so one signal to the group reaches the
/// programs it spawned as well.
#[cfg(unix)]
fn kill_process_tree(pid: u32) {
    let Ok(pgid) = libc::pid_t::try_from(pid) else {
        return;
    };
    // Never signal group 0 or 1: that would be this app's own group, or init.
    if pgid <= 1 {
        return;
    }
    // SAFETY: plain syscall with a pid this module recorded for a child it
    // spawned as a group leader; no memory is touched.
    unsafe {
        libc::killpg(pgid, libc::SIGKILL);
    }
}

/// Kill the child `pid` alone: the fallback for a child that could not be
/// put into a job object. Programs it started are reached through the job
/// ([`contain_child`], #7335), not from here.
#[cfg(windows)]
fn kill_process_tree(pid: u32) {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};
    // SAFETY: plain Win32 calls on a handle this function owns and closes.
    unsafe {
        let handle = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if handle.is_null() {
            return;
        }
        TerminateProcess(handle, 1);
        CloseHandle(handle);
    }
}

impl LocalProcessRegistry {
    /// Stop every in-flight run now, for the app teardown (#7304): cancel each
    /// run's token and kill its child synchronously, so no `run-local-process`
    /// program keeps running — without its timeout — after the app is gone.
    /// Returns how many children were killed.
    pub fn cancel_all(&self) -> usize {
        if let Ok(map) = self.active.lock() {
            for token in map.values() {
                token.cancel();
            }
        }
        self.running.kill_all()
    }

    /// Register a run and return its cancellation token, cancelling any prior run
    /// registered under the same id first.
    fn register(&self, run_id: &str) -> Arc<CancellationToken> {
        let token = Arc::new(CancellationToken::new());
        if let Ok(mut map) = self.active.lock() {
            if let Some(prev) = map.insert(run_id.to_string(), token.clone()) {
                prev.cancel();
            }
        }
        token
    }

    /// Cancel an in-flight run. Returns `true` if one was registered.
    fn cancel(&self, run_id: &str) -> bool {
        let token = self
            .active
            .lock()
            .ok()
            .and_then(|map| map.get(run_id).cloned());
        match token {
            Some(token) => {
                token.cancel();
                true
            }
            None => false,
        }
    }

    /// Drop a run's entry once it finishes, but only when the registry still holds
    /// *this* token instance (so a re-registered id is left untouched).
    fn complete(&self, run_id: &str, token: &Arc<CancellationToken>) {
        if let Ok(mut map) = self.active.lock() {
            if map
                .get(run_id)
                .is_some_and(|stored| Arc::ptr_eq(stored, token))
            {
                map.remove(run_id);
            }
        }
    }
}

/// The settings as they are on disk now. `None` when they are missing, unreadable,
/// corrupt or newer: then nothing starts. Never repairs or resets the file.
fn persisted_settings<R: Runtime>(app_handle: &AppHandle<R>) -> Option<AppSettings> {
    SettingsStorage::new(app_handle).ok()?.peek()
}

/// What starting `program` now would do: allowed, ask the user, or refused. The
/// frontend asks this before it starts a program, so it holds no rule of its own.
#[tauri::command]
pub fn check_local_process<R: Runtime>(
    program: String,
    args: Vec<String>,
    automation_chain: Vec<String>,
    app_handle: AppHandle<R>,
) -> LocalProcessCheck {
    local_process_policy::check(
        persisted_settings(&app_handle).as_ref(),
        &program,
        &SearchEnv::current(),
        |path| standing(&app_handle, &automation_chain, &program, &args, path),
    )
}

/// What is known about the automations behind a command (#6019): `chain` are their
/// ids, the one the run started with first.
fn standing<R: Runtime>(
    app_handle: &AppHandle<R>,
    chain: &[String],
    program: &str,
    args: &[String],
    path: &Path,
) -> Standing {
    app_handle
        .try_state::<AutomationManager>()
        .map_or(Standing::Unknown, |manager| {
            manager.standing(chain, program, args, path)
        })
}

/// The user confirmed a command of an automation that is not their own (#6019): it
/// is not asked about again. `path` is the file that was shown; when the program
/// is another file by now, nothing is remembered.
#[tauri::command]
pub fn confirm_local_process<R: Runtime>(
    program: String,
    args: Vec<String>,
    automation_chain: Vec<String>,
    path: String,
    app_handle: AppHandle<R>,
) -> Result<(), TerminalError> {
    let refused = TerminalError::AutomationError;
    let judged = local_process_policy::judge(
        persisted_settings(&app_handle).as_ref(),
        &program,
        &SearchEnv::current(),
    )
    .map_err(refused)?;
    if judged.program.path.to_str() != Some(path.as_str()) {
        return Err(TerminalError::AutomationError(format!(
            "{path} was confirmed, but it is {} now.",
            judged.program.path.display(),
            path = quote_name(&path)
        )));
    }
    app_handle
        .try_state::<AutomationManager>()
        .ok_or_else(|| TerminalError::AutomationError("No automations are loaded.".into()))?
        .confirm_command(&automation_chain, &program, &args, &judged.program.path)
}

/// A command the user confirmed for an imported automation, for the settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct ConfirmedLocalCommand {
    /// Names it when it is revoked.
    pub key: String,
    /// The file and the arguments. Absent when an earlier build kept only a hash.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub path: Option<String>,
    /// Every argument.
    pub args: Vec<String>,
}

/// The confirmed commands of one imported automation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct ConfirmedLocalCommands {
    pub automation_id: String,
    /// Absent when there is no such automation here.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub automation_name: Option<String>,
    pub commands: Vec<ConfirmedLocalCommand>,
}

/// The commands the user confirmed for imported automations (#6057).
#[tauri::command]
pub fn list_confirmed_local_commands(
    manager: State<'_, AutomationManager>,
) -> Result<Vec<ConfirmedLocalCommands>, TerminalError> {
    Ok(manager
        .confirmed_commands()?
        .into_iter()
        .map(|a| ConfirmedLocalCommands {
            automation_id: a.automation_id,
            automation_name: a.name,
            commands: a
                .commands
                .into_iter()
                .map(|command| {
                    let key = command.key();
                    let (path, args) = match command {
                        ConfirmedCommand::Command { path, args } => (Some(path), args),
                        ConfirmedCommand::Hash(_) => (None, Vec::new()),
                    };
                    ConfirmedLocalCommand { key, path, args }
                })
                .collect(),
        })
        .collect())
}

/// Take confirmations back (#6057): one command of an automation, all of one
/// automation (no `key`), or all (no `automation_id`).
#[tauri::command]
pub fn revoke_confirmed_local_commands(
    automation_id: Option<String>,
    key: Option<String>,
    manager: State<'_, AutomationManager>,
) -> Result<(), TerminalError> {
    manager.revoke_confirmed(automation_id.as_deref(), key.as_deref())
}

/// Which of these entries of the list are programs that run whatever they are told
/// to (#6057). An entry that resolves to no file is judged by its name.
#[tauri::command]
pub fn interpreters_among(programs: Vec<String>) -> Vec<String> {
    let env = SearchEnv::current();
    programs
        .into_iter()
        .filter(|program| local_process_policy::is_interpreter_entry(program, &env))
        .collect()
}

/// Clamp a caller-requested timeout into `[1ms, MAX_TIMEOUT_MS]`, applying the
/// default when unset.
fn resolve_timeout(timeout_ms: Option<u64>) -> Duration {
    Duration::from_millis(
        timeout_ms
            .unwrap_or(DEFAULT_TIMEOUT_MS)
            .clamp(1, MAX_TIMEOUT_MS),
    )
}

/// Stream every line from `reader` to `tx`, tagged with `stream`. Ends when the
/// pipe closes (the child exited or was killed).
fn spawn_reader<R>(
    reader: Option<R>,
    stream: &'static str,
    tx: mpsc::Sender<(&'static str, String)>,
) -> tokio::task::JoinHandle<()>
where
    R: AsyncRead + Unpin + Send + 'static,
{
    // Not app-owned (#3105): request-scoped pipe reader; ends at the process's EOF.
    tokio::spawn(async move {
        let Some(reader) = reader else {
            return;
        };
        let mut lines = BufReader::new(reader).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            // Backpressure, never drop: a full queue makes this
            // `.await` rather than grow, throttling the read so the OS pipe backs
            // the child off. `send` errors only when the consumer is gone — the
            // process's output is no longer wanted, so stop reading then.
            if tx.send((stream, line)).await.is_err() {
                break;
            }
        }
    })
}

/// The command [`execute_local_process`] starts: `program` with the discrete
/// `args`, piped output, and the environment of the host (`host`).
fn local_process_command(
    program: &Program,
    args: &[String],
    host: &termihub_core::util::host_env::HostEnv,
) -> Command {
    // Direct argv — NEVER a shell. `program` + discrete `args`, no interpolation.
    // The judged file itself: the OS gets no name to search for again.
    let mut command = Command::new(&program.path);
    // Run from the AppImage, the program gets the host's environment, not the
    // image's private library and Python paths (#7305). No change elsewhere.
    host.apply(command.as_std_mut());
    // A program found by its name still sees that name.
    #[cfg(unix)]
    if let Some(name) = &program.bare_name {
        command.arg0(name);
    }
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    // Its own process group (#7304): killing the group stops what it started too.
    #[cfg(unix)]
    command.process_group(0);
    // Suppress the console-window flash on Windows. No-op elsewhere.
    // (`tokio::process::Command::creation_flags` is inherent — no `CommandExt`.)
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// Spawn `program` with the discrete `args`, stream its output as `(stream, line)`
/// pairs on `output_tx`, and wait for it to finish — bounded by `timeout` and
/// cancellable through `token`.
///
/// **This is the security-critical core.** The program is spawned via
/// [`tokio::process::Command`] with `program` + `args` passed as a discrete
/// argument vector: no shell, no string interpolation, so a workflow-controlled
/// argument (even one containing spaces, quotes, or shell metacharacters) reaches
/// the program as a single, literal argument and can never be reinterpreted as a
/// command line. Kept free of any Tauri dependency so the guardrails are unit
/// testable.
#[cfg(test)]
async fn execute_local_process(
    program: &Program,
    args: &[String],
    timeout: Duration,
    token: &CancellationToken,
    output_tx: mpsc::Sender<(&'static str, String)>,
) -> Result<LocalProcessOutcome, TerminalError> {
    let running = RunningChildren::default();
    execute_local_process_tracked(program, args, timeout, token, output_tx, &running).await
}

/// [`execute_local_process`], recording the child in `running` while it runs so
/// the app teardown can kill it (#7304). The child leads its own process group
/// on Unix, so a kill — on cancel, on timeout or at teardown — also reaches
/// the programs it started.
async fn execute_local_process_tracked(
    program: &Program,
    args: &[String],
    timeout: Duration,
    token: &CancellationToken,
    output_tx: mpsc::Sender<(&'static str, String)>,
    running: &RunningChildren,
) -> Result<LocalProcessOutcome, TerminalError> {
    let shown = program.path.display();

    let mut command = local_process_command(
        program,
        args,
        termihub_core::util::host_env::HostEnv::current(),
    );

    let mut child = command.spawn().map_err(|e| {
        TerminalError::AutomationError(format!(
            "failed to spawn local process {shown}: {e}",
            shown = quote_name(&shown)
        ))
    })?;

    // Windows: a kill-on-close job, so a kill reaches what the child starts,
    // and the tree does not outlive a crashed app (#7335).
    let tree = contain_child(&child);

    // Known to the app teardown until the child was reaped below.
    let tracked = child.id().map(|pid| running.track(pid, tree.clone()));

    let stdout_task = spawn_reader(child.stdout.take(), "stdout", output_tx.clone());
    let stderr_task = spawn_reader(child.stderr.take(), "stderr", output_tx);

    // Wait for the child, bounded by the timeout and the cancel token. The wait
    // future is scoped so its mutable borrow of `child` is released before we may
    // need to kill the child in the cancel/timeout branches.
    enum Ending {
        Exited(std::process::ExitStatus),
        WaitErr(std::io::Error),
        Cancelled,
        TimedOut,
    }
    let ending = {
        let wait_fut = child.wait();
        tokio::pin!(wait_fut);
        tokio::select! {
            _ = token.cancelled() => Ending::Cancelled,
            _ = tokio::time::sleep(timeout) => Ending::TimedOut,
            res = &mut wait_fut => match res {
                Ok(status) => Ending::Exited(status),
                Err(e) => Ending::WaitErr(e),
            },
        }
    };

    let outcome = match ending {
        Ending::Exited(status) => {
            // It ended by itself: what it started on purpose (an editor, a
            // browser) stays, as on Unix, when the job is closed below.
            if let Some(tree) = &tree {
                tree.let_go();
            }
            LocalProcessOutcome {
                exit_code: status.code(),
                timed_out: false,
                cancelled: false,
            }
        }
        Ending::WaitErr(e) => {
            return Err(TerminalError::AutomationError(format!(
                "failed while waiting for local process {shown}: {e}",
                shown = quote_name(&shown)
            )));
        }
        Ending::Cancelled => {
            kill_child_tree(&mut child, tree.as_deref());
            let _ = child.wait().await;
            LocalProcessOutcome {
                exit_code: None,
                timed_out: false,
                cancelled: true,
            }
        }
        Ending::TimedOut => {
            kill_child_tree(&mut child, tree.as_deref());
            let _ = child.wait().await;
            LocalProcessOutcome {
                exit_code: None,
                timed_out: true,
                cancelled: false,
            }
        }
    };

    // The child was reaped: its pid must not be signalled any more.
    drop(tracked);

    // Let the readers drain any buffered output now the pipes have closed.
    let _ = stdout_task.await;
    let _ = stderr_task.await;

    Ok(outcome)
}

/// Kill `child` and what it started: the rest of its process group on Unix,
/// its job object (`tree`) on Windows. A child that already exited has no id
/// and nothing left to kill.
fn kill_child_tree(child: &mut tokio::process::Child, tree: Option<&dyn TreeKill>) {
    if let Some(pid) = child.id() {
        end_tree_with(tree, || kill_process_tree(pid));
    }
    let _ = child.start_kill();
}

/// Put a spawned child into a kill-on-close job object (#7335): a kill then
/// ends the programs it started too, and Windows ends the whole tree when
/// termiHub itself dies without its teardown. `None` when Windows refuses;
/// the child is then ended by its id alone, as before.
#[cfg(windows)]
fn contain_child(child: &tokio::process::Child) -> ChildTree {
    let job =
        crate::utils::child_job::ChildJob::for_child(child.raw_handle()?, "run-local-process")?;
    Some(Arc::new(job))
}

/// Unix needs no job: the child leads its own process group.
#[cfg(not(windows))]
fn contain_child(_child: &tokio::process::Child) -> ChildTree {
    None
}

/// Spawn a guarded local process for a `run-local-process` workflow step.
///
/// Starts only what [`local_process_policy::authorize`] allows (`approved_path` is
/// the file the user approved for this run, if it is not on the list), then delegates to [`execute_local_process`], forwarding streamed
/// output as [`EVENT_LOCAL_PROCESS_OUTPUT`] events and returning the exit
/// outcome. Awaits completion so the caller learns the exit status.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // The arguments of the IPC call.
pub async fn run_local_process<R: Runtime>(
    run_id: String,
    program: String,
    args: Vec<String>,
    automation_chain: Vec<String>,
    timeout_ms: Option<u64>,
    approved_path: Option<String>,
    registry: State<'_, LocalProcessRegistry>,
    app_handle: AppHandle<R>,
) -> Result<LocalProcessOutcome, TerminalError> {
    // GUARDRAIL: decided here, from the persisted settings, whatever the frontend
    // says about the run. Nothing between this and the spawn looks the program up.
    let program = local_process_policy::authorize(
        persisted_settings(&app_handle).as_ref(),
        &program,
        approved_path.as_deref(),
        &SearchEnv::current(),
        |path| standing(&app_handle, &automation_chain, &program, &args, path),
    )
    .map_err(|reason| {
        warn!(run_id, reason, "refused local-process step");
        TerminalError::AutomationError(reason)
    })?;

    let timeout = resolve_timeout(timeout_ms);
    debug!(run_id, program = %program.path.display(), ?timeout, "spawning guarded local process");

    let token = registry.register(&run_id);
    let registry_handle = registry.inner().clone();

    // Forward streamed output lines to the frontend as events. Bounded so a
    // stalled frontend throttles the process reader (backpressure) rather than
    // letting the queue grow without limit. Output is never dropped.
    let (tx, mut rx) = mpsc::channel::<(&'static str, String)>(LOCAL_PROCESS_OUTPUT_QUEUE_CAP);
    let emit_task = {
        let app = app_handle.clone();
        let run_id = run_id.clone();
        // Not app-owned (#3105): request-scoped; cancelling could drop buffered process output.
        tokio::spawn(async move {
            while let Some((stream, line)) = rx.recv().await {
                let _ = app.emit(
                    EVENT_LOCAL_PROCESS_OUTPUT,
                    LocalProcessOutputEvent {
                        run_id: run_id.clone(),
                        stream: stream.to_string(),
                        line,
                    },
                );
            }
        })
    };

    let outcome = execute_local_process_tracked(
        &program,
        &args,
        timeout,
        &token,
        tx,
        &registry_handle.running,
    )
    .await;

    // The channel senders are dropped when execute_local_process returns, so the
    // emit task drains and ends on its own.
    let _ = emit_task.await;
    registry_handle.complete(&run_id, &token);

    outcome
}

/// Cancel an in-flight local process by its `run_id`. Returns `true` if a run was
/// registered under that id.
#[tauri::command]
pub fn cancel_local_process(run_id: String, registry: State<'_, LocalProcessRegistry>) -> bool {
    registry.cancel(&run_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An automation of the user's own that runs `program` with any one argument.
    #[cfg(unix)]
    fn manage_automation<R: Runtime>(app: &tauri::App<R>, dir: &Path, program: &str) {
        use crate::automations::storage::StoreFile;
        let manager = AutomationManager::with_storage(StoreFile::in_dir(dir)).unwrap();
        manager
            .save(automation("mine", program))
            .expect("the automation is saved");
        app.manage(manager);
    }

    #[cfg(unix)]
    fn automation(id: &str, program: &str) -> crate::automations::config::Automation {
        serde_json::from_value(serde_json::json!({ "id": id, "name": id, "steps": [
            { "kind": "run-local-process", "program": program, "args": ["${file}"] }
        ]}))
        .unwrap()
    }

    /// #6019: the command of an imported automation starts only when the user
    /// confirmed or approved it, also when the program is on the list.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_command_of_an_imported_automation_is_confirmed_first() {
        use crate::automations::trust::SaveOrigin;
        use crate::utils::config_paths::ConfigDirOverride;

        let dir = tempfile::TempDir::new().unwrap();
        let app = tauri::test::mock_app();
        app.manage(ConfigDirOverride(dir.path().to_path_buf()));
        app.manage(LocalProcessRegistry::default());
        manage_automation(&app, dir.path(), "/usr/bin/touch");
        app.state::<AutomationManager>()
            .save_from(automation("theirs", "/usr/bin/touch"), SaveOrigin::Import)
            .unwrap();
        SettingsStorage::new(app.handle())
            .unwrap()
            .save(&AppSettings {
                experimental_features_enabled: Some(true),
                workflow_local_process_enabled: true,
                workflow_local_process_allowlist: vec!["/usr/bin/touch".into()],
                ..AppSettings::default()
            })
            .unwrap();
        let marker = |name: &str| dir.path().join(name).display().to_string();
        let run = |chain: &str, file: String, approved: Option<&str>| {
            run_local_process(
                "run-1".into(),
                "/usr/bin/touch".into(),
                vec![file],
                vec![chain.into()],
                Some(5_000),
                approved.map(str::to_string),
                app.state(),
                app.handle().clone(),
            )
        };
        // Attributed to one's own, to the imported one, to nothing.
        assert!(run("mine", marker("a"), None).await.is_ok());
        for chain in ["theirs", "gone"] {
            let reason = run(chain, marker("b"), None).await.unwrap_err().to_string();
            assert!(reason.contains("was not started"), "{reason}");
            assert!(!dir.path().join("b").exists());
        }
        assert!(run("theirs", marker("c"), Some("/usr/bin/touch"))
            .await
            .is_ok());
        assert!(run("theirs", marker("c"), None).await.is_err(), "once only");

        let confirm = |file: String, path: &str| {
            confirm_local_process(
                "/usr/bin/touch".into(),
                vec![file],
                vec!["theirs".into()],
                path.into(),
                app.handle().clone(),
            )
        };
        assert!(confirm(marker("d"), "/usr/bin/true").is_err());
        assert!(run("theirs", marker("d"), None).await.is_err());
        confirm(marker("d"), "/usr/bin/touch").unwrap();
        assert!(run("theirs", marker("d"), None).await.is_ok());
        assert!(run("theirs", marker("e"), None).await.is_err());
        assert!(!dir.path().join("e").exists());
    }

    /// Without the automations nothing is known about a command, so a program on the
    /// list does not start by itself.
    #[cfg(unix)]
    #[tokio::test]
    async fn without_the_automations_the_list_does_not_count() {
        use crate::utils::config_paths::ConfigDirOverride;

        let dir = tempfile::TempDir::new().unwrap();
        let app = tauri::test::mock_app();
        app.manage(ConfigDirOverride(dir.path().to_path_buf()));
        app.manage(LocalProcessRegistry::default());
        SettingsStorage::new(app.handle())
            .unwrap()
            .save(&AppSettings {
                experimental_features_enabled: Some(true),
                workflow_local_process_enabled: true,
                workflow_local_process_allowlist: vec!["/usr/bin/touch".into()],
                ..AppSettings::default()
            })
            .unwrap();
        let marker = dir.path().join("spawned");
        let result = run_local_process(
            "run-1".into(),
            "/usr/bin/touch".into(),
            vec![marker.display().to_string()],
            vec!["mine".into()],
            Some(5_000),
            None,
            app.state(),
            app.handle().clone(),
        )
        .await;
        assert!(result.is_err());
        assert!(!marker.exists());
    }

    /// The real command against settings on disk: with any control off it returns
    /// an error and no process is created; with all on it runs.
    #[cfg(unix)]
    #[tokio::test]
    async fn the_command_spawns_only_with_every_control_on() {
        use crate::utils::config_paths::ConfigDirOverride;
        use tauri::Manager;

        for (experimental, enabled, listed) in [
            (None, true, true),
            (Some(false), true, true),
            (Some(true), false, true),
            (Some(true), true, false),
            (Some(true), true, true),
        ] {
            let dir = tempfile::TempDir::new().unwrap();
            let app = tauri::test::mock_app();
            app.manage(ConfigDirOverride(dir.path().to_path_buf()));
            app.manage(LocalProcessRegistry::default());
            manage_automation(&app, dir.path(), "/usr/bin/touch");
            SettingsStorage::new(app.handle())
                .unwrap()
                .save(&AppSettings {
                    experimental_features_enabled: experimental,
                    workflow_local_process_enabled: enabled,
                    workflow_local_process_allowlist: if listed {
                        vec!["/usr/bin/touch".into()]
                    } else {
                        Vec::new()
                    },
                    ..AppSettings::default()
                })
                .unwrap();
            let marker = dir.path().join("spawned");

            let result = run_local_process(
                "run-1".into(),
                "/usr/bin/touch".into(),
                vec![marker.display().to_string()],
                vec!["mine".into()],
                Some(5_000),
                None,
                app.state(),
                app.handle().clone(),
            )
            .await;

            let allowed = experimental == Some(true) && enabled && listed;
            let case = format!("experimental {experimental:?}, opt-in {enabled}, listed {listed}");
            assert_eq!(result.is_ok(), allowed, "{case}: {result:?}");
            assert_eq!(marker.exists(), allowed, "{case}");
        }
    }

    /// #5994: with both switches on, a program that is not on the allowlist is
    /// never spawned, whatever the caller says about the run.
    #[cfg(unix)]
    #[tokio::test]
    async fn an_unlisted_program_is_never_spawned() {
        use crate::utils::config_paths::ConfigDirOverride;
        use tauri::Manager;

        let dir = tempfile::TempDir::new().unwrap();
        let app = tauri::test::mock_app();
        app.manage(ConfigDirOverride(dir.path().to_path_buf()));
        app.manage(LocalProcessRegistry::default());
        manage_automation(&app, dir.path(), "/usr/bin/touch");
        SettingsStorage::new(app.handle())
            .unwrap()
            .save(&AppSettings {
                experimental_features_enabled: Some(true),
                workflow_local_process_enabled: true,
                workflow_local_process_allowlist: vec!["/usr/bin/true".into()],
                ..AppSettings::default()
            })
            .unwrap();
        let marker = dir.path().join("spawned");
        let result = run_local_process(
            "run-1".into(),
            "/usr/bin/touch".into(),
            vec![marker.display().to_string()],
            vec!["mine".into()],
            Some(5_000),
            None,
            app.state(),
            app.handle().clone(),
        )
        .await;
        assert!(result.is_err());
        assert!(!marker.exists());
    }

    /// Drain the output channel into a flat list of `(stream, line)` pairs.
    #[cfg(unix)] // only the unix-gated argv tests inspect output
    fn collect_output(mut rx: mpsc::Receiver<(&'static str, String)>) -> Vec<(String, String)> {
        let mut out = Vec::new();
        while let Ok((stream, line)) = rx.try_recv() {
            out.push((stream.to_string(), line));
        }
        out
    }

    /// A judged program, as the policy hands it over.
    fn program(path: &str) -> Program {
        Program {
            path: path.into(),
            bare_name: None,
        }
    }

    /// From the AppImage a program an automation runs gets the host's
    /// environment, not the image's (#7305); the image here is synthetic.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_local_process_does_not_see_the_appimage_environment() {
        use std::ffi::OsString;
        use termihub_core::util::host_env::HostEnv;

        let d = "/tmp/.mount_termiHabc123";
        let image = [
            ("APPDIR", d.to_string()),
            ("PYTHONHOME", format!("{d}/usr/")),
            ("LD_LIBRARY_PATH", format!("{d}/usr/lib/:")),
            ("PATH", format!("{d}/usr/bin/:/usr/bin:/bin")),
        ]
        .map(|(k, v)| (OsString::from(k), OsString::from(v)));
        let exe = format!("{d}/usr/bin/termihub");
        let host = HostEnv::from_vars(image.clone(), Path::new(&exe));

        let env_of = |host: &HostEnv| {
            let mut command = local_process_command(&program("/usr/bin/env"), &[], host);
            // The app's (image's) environment, as the child would inherit it.
            command.as_std_mut().envs(image.iter().cloned());
            host.apply(command.as_std_mut());
            command
        };
        let out = env_of(&host).output().await.expect("run env");
        let seen = String::from_utf8_lossy(&out.stdout).into_owned();
        assert!(!seen.contains(d), "the image leaked:\n{seen}");
        assert!(!seen.contains("PYTHONHOME="), "{seen}");
        assert!(seen.contains("PATH=/usr/bin:/bin\n"), "{seen}");

        // What the command itself was told, before any environment is faked.
        let command = local_process_command(&program("/usr/bin/env"), &[], &host);
        let told: Vec<_> = command.as_std().get_envs().collect();
        assert!(told.contains(&(std::ffi::OsStr::new("PYTHONHOME"), None)));
        // Outside an AppImage the command is told nothing.
        let plain = local_process_command(&program("/usr/bin/env"), &[], &HostEnv::default());
        assert_eq!(plain.as_std().get_envs().count(), 0);
    }

    /// Whether the process `pid` still exists.
    #[cfg(unix)]
    fn alive(pid: i32) -> bool {
        // SAFETY: signal 0 only checks for existence.
        unsafe { libc::kill(pid, 0) == 0 }
    }

    /// Poll until `done` holds, for at most five seconds.
    #[cfg(unix)]
    async fn eventually(mut done: impl FnMut() -> bool) -> bool {
        for _ in 0..500 {
            if done() {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        done()
    }

    /// #7304: the app teardown kills a running child at once — and the program
    /// that child started — without waiting for the run's own task, which dies
    /// with the app (as does the run's timeout).
    #[cfg(unix)]
    #[tokio::test]
    async fn teardown_kills_a_running_child_and_what_it_started() {
        let registry = LocalProcessRegistry::default();
        let token = registry.register("run-1");
        let (tx, mut rx) = mpsc::channel(LOCAL_PROCESS_OUTPUT_QUEUE_CAP);
        let running = registry.running.clone();
        // The shell starts a grandchild, prints its pid, then both sleep.
        let args = ["-c".to_string(), "sleep 300 & echo $!; wait".to_string()];
        let run = tokio::spawn(async move {
            let sh = program("/bin/sh");
            // A token nobody cancels: only the pid kill may end this run.
            let never = CancellationToken::new();
            execute_local_process_tracked(
                &sh,
                &args,
                Duration::from_secs(300),
                &never,
                tx,
                &running,
            )
            .await
        });
        let (_, line) = tokio::time::timeout(Duration::from_secs(5), rx.recv())
            .await
            .expect("the shell prints the grandchild's pid")
            .expect("output");
        let grandchild: i32 = line.trim().parse().expect("a pid");
        assert!(alive(grandchild));
        assert_eq!(registry.running.pids().len(), 1);

        assert_eq!(registry.cancel_all(), 1);
        assert!(token.is_cancelled(), "the run's token is cancelled too");

        let outcome = tokio::time::timeout(Duration::from_secs(5), run)
            .await
            .expect("the killed run returns")
            .unwrap()
            .unwrap();
        assert_eq!(outcome.exit_code, None, "killed by a signal");
        assert!(
            eventually(|| !alive(grandchild)).await,
            "the grandchild died with its process group"
        );
        assert!(registry.running.pids().is_empty());
        // Nothing left: a second teardown call kills nothing.
        assert_eq!(registry.cancel_all(), 0);
    }

    /// A finished run leaves no pid behind for a later teardown to signal.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_finished_child_is_forgotten() {
        let running = RunningChildren::default();
        let (tx, _rx) = mpsc::channel(LOCAL_PROCESS_OUTPUT_QUEUE_CAP);
        let token = CancellationToken::new();
        execute_local_process_tracked(
            &program("/usr/bin/true"),
            &[],
            Duration::from_secs(5),
            &token,
            tx,
            &running,
        )
        .await
        .unwrap();
        assert!(running.pids().is_empty());
        assert_eq!(running.kill_all(), 0);
    }

    /// The judged file is what starts, under the name it was asked for by.
    #[cfg(unix)]
    #[tokio::test]
    async fn the_judged_file_starts_and_sees_its_bare_name() {
        let (tx, rx) = mpsc::channel(LOCAL_PROCESS_OUTPUT_QUEUE_CAP);
        let token = CancellationToken::new();
        let judged = Program {
            path: "/bin/sh".into(),
            bare_name: Some("shown-name".into()),
        };
        let args = ["-c".to_string(), "echo \"$0\"".to_string()];
        execute_local_process(&judged, &args, Duration::from_secs(5), &token, tx)
            .await
            .unwrap();
        assert_eq!(
            collect_output(rx),
            vec![("stdout".to_string(), "shown-name".to_string())]
        );
    }

    /// A program the user approved for this run starts without being listed, and
    /// only as the file that was approved.
    #[cfg(unix)]
    #[tokio::test]
    async fn an_approved_program_starts_only_as_the_file_that_was_approved() {
        use crate::utils::config_paths::ConfigDirOverride;
        use tauri::Manager;

        let dir = tempfile::TempDir::new().unwrap();
        let app = tauri::test::mock_app();
        app.manage(ConfigDirOverride(dir.path().to_path_buf()));
        app.manage(LocalProcessRegistry::default());
        manage_automation(&app, dir.path(), "/usr/bin/touch");
        let storage = SettingsStorage::new(app.handle()).unwrap();
        storage
            .save(&AppSettings {
                experimental_features_enabled: Some(true),
                workflow_local_process_enabled: true,
                ..AppSettings::default()
            })
            .unwrap();
        for (approved, starts) in [("/usr/bin/true", false), ("/usr/bin/touch", true)] {
            let marker = dir.path().join("spawned");
            let result = run_local_process(
                "run-1".into(),
                "/usr/bin/touch".into(),
                vec![marker.display().to_string()],
                vec!["mine".into()],
                Some(5_000),
                Some(approved.into()),
                app.state(),
                app.handle().clone(),
            )
            .await;
            assert_eq!(result.is_ok(), starts, "{approved}: {result:?}");
            assert_eq!(marker.exists(), starts, "{approved}");
        }
    }

    /// Unreadable settings refuse, and the check never repairs or resets the file.
    #[cfg(unix)]
    #[tokio::test]
    async fn unreadable_settings_refuse_and_are_left_alone() {
        use crate::utils::config_paths::ConfigDirOverride;
        use tauri::Manager;

        let on = r#""experimentalFeaturesEnabled":true,"workflowLocalProcessEnabled":true"#;
        for raw in [
            "{ not json".to_string(),
            format!(
                r#"{{"version":"9999",{on},"workflowLocalProcessAllowlist":["/usr/bin/touch"]}}"#
            ),
            format!(r#"{{"version":"1",{on},"workflowLocalProcessAllowlist":"/usr/bin/touch"}}"#),
            format!(
                r#"{{"version":"1",{on},"workflowLocalProcessAllowlist":["/usr/bin/touch",7]}}"#
            ),
        ] {
            let dir = tempfile::TempDir::new().unwrap();
            let file = dir.path().join("settings.json");
            std::fs::write(&file, &raw).unwrap();
            let app = tauri::test::mock_app();
            app.manage(ConfigDirOverride(dir.path().to_path_buf()));
            app.manage(LocalProcessRegistry::default());
            let marker = dir.path().join("spawned");
            // Also when the window says that the user approved it.
            for approved in [None, Some("/usr/bin/touch".to_string())] {
                let result = run_local_process(
                    "run-1".into(),
                    "/usr/bin/touch".into(),
                    vec![marker.display().to_string()],
                    vec!["mine".into()],
                    Some(5_000),
                    approved,
                    app.state(),
                    app.handle().clone(),
                )
                .await;
                assert!(
                    result.unwrap_err().to_string().contains("cannot be read"),
                    "{raw}"
                );
            }
            let verdict = check_local_process(
                "/usr/bin/touch".into(),
                Vec::new(),
                vec!["mine".into()],
                app.handle().clone(),
            );
            assert!(
                matches!(verdict, LocalProcessCheck::Refused { .. }),
                "{raw}"
            );
            assert!(!marker.exists());
            assert_eq!(std::fs::read_to_string(&file).unwrap(), raw);
            assert_eq!(
                std::fs::read_dir(dir.path()).unwrap().count(),
                1,
                "no backup file"
            );
        }
    }

    /// GUARDRAIL: a space-containing argument is passed as a single discrete argv
    /// entry — never split or shell-interpreted. `printf '[%s]\n'` re-applies its
    /// format once per argument, so one argument prints `[a b]` while two would
    /// print `[a]` then `[b]`.
    #[cfg(unix)]
    #[tokio::test]
    async fn passes_args_as_discrete_argv_no_shell() {
        let (tx, rx) = mpsc::channel(LOCAL_PROCESS_OUTPUT_QUEUE_CAP);
        let token = CancellationToken::new();
        let args = vec!["[%s]\n".to_string(), "a b".to_string()];
        let outcome = execute_local_process(
            &program("/usr/bin/printf"),
            &args,
            Duration::from_secs(5),
            &token,
            tx,
        )
        .await
        .expect("printf should run");
        assert_eq!(outcome.exit_code, Some(0));
        let lines: Vec<String> = collect_output(rx)
            .into_iter()
            .filter(|(s, _)| s == "stdout")
            .map(|(_, l)| l)
            .collect();
        // A single `[a b]` line proves "a b" arrived as ONE argument. A shell (or
        // a split) would have produced `[a]` and `[b]`.
        assert_eq!(lines, vec!["[a b]".to_string()]);
    }

    /// GUARDRAIL: a shell metacharacter in an argument is inert — it reaches the
    /// program literally rather than being interpreted. `printf` echoes it back
    /// verbatim; no subshell runs.
    #[cfg(unix)]
    #[tokio::test]
    async fn shell_metacharacters_in_args_are_literal() {
        let (tx, rx) = mpsc::channel(LOCAL_PROCESS_OUTPUT_QUEUE_CAP);
        let token = CancellationToken::new();
        let args = vec!["%s\n".to_string(), "; rm -rf / && echo pwned".to_string()];
        let outcome = execute_local_process(
            &program("/usr/bin/printf"),
            &args,
            Duration::from_secs(5),
            &token,
            tx,
        )
        .await
        .expect("printf should run");
        assert_eq!(outcome.exit_code, Some(0));
        let lines: Vec<String> = collect_output(rx)
            .into_iter()
            .filter(|(s, _)| s == "stdout")
            .map(|(_, l)| l)
            .collect();
        assert_eq!(lines, vec!["; rm -rf / && echo pwned".to_string()]);
    }

    /// GUARDRAIL: the process exit code is surfaced.
    #[cfg(unix)]
    #[tokio::test]
    async fn surfaces_nonzero_exit_status() {
        let (tx, _rx) = mpsc::channel(LOCAL_PROCESS_OUTPUT_QUEUE_CAP);
        let token = CancellationToken::new();
        // `sh -c 'exit 3'` is spawned as a direct argv (no shell wrapping by us);
        // it deterministically exits 3.
        let args = vec!["-c".to_string(), "exit 3".to_string()];
        let outcome = execute_local_process(
            &program("/bin/sh"),
            &args,
            Duration::from_secs(5),
            &token,
            tx,
        )
        .await
        .expect("sh should run");
        assert_eq!(outcome.exit_code, Some(3));
        assert!(!outcome.timed_out);
        assert!(!outcome.cancelled);
    }

    /// GUARDRAIL: a process that outlives the timeout is killed and reported as
    /// timed out (no exit code).
    #[cfg(unix)]
    #[tokio::test]
    async fn enforces_timeout() {
        let (tx, _rx) = mpsc::channel(LOCAL_PROCESS_OUTPUT_QUEUE_CAP);
        let token = CancellationToken::new();
        let args = vec!["30".to_string()];
        let outcome = execute_local_process(
            &program("/bin/sleep"),
            &args,
            Duration::from_millis(150),
            &token,
            tx,
        )
        .await
        .expect("sleep should spawn");
        assert!(outcome.timed_out, "expected timeout: {outcome:?}");
        assert!(!outcome.cancelled);
        assert_eq!(outcome.exit_code, None);
    }

    /// GUARDRAIL: cancelling the token kills the process and reports cancelled.
    #[cfg(unix)]
    #[tokio::test]
    async fn cancel_terminates_process() {
        let (tx, _rx) = mpsc::channel(LOCAL_PROCESS_OUTPUT_QUEUE_CAP);
        let token = CancellationToken::new();
        let cancel_token = token.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(150)).await;
            cancel_token.cancel();
        });
        let args = vec!["30".to_string()];
        let outcome = execute_local_process(
            &program("/bin/sleep"),
            &args,
            Duration::from_secs(30),
            &token,
            tx,
        )
        .await
        .expect("sleep should spawn");
        assert!(outcome.cancelled, "expected cancelled: {outcome:?}");
        assert!(!outcome.timed_out);
        assert_eq!(outcome.exit_code, None);
    }

    /// Windows equivalent of the exit-status guardrail: `cmd /c exit 3` exits 3.
    #[cfg(windows)]
    #[tokio::test]
    async fn surfaces_nonzero_exit_status_windows() {
        let (tx, _rx) = mpsc::channel(LOCAL_PROCESS_OUTPUT_QUEUE_CAP);
        let token = CancellationToken::new();
        let args = vec!["/c".to_string(), "exit 3".to_string()];
        let outcome =
            execute_local_process(&program("cmd"), &args, Duration::from_secs(5), &token, tx)
                .await
                .expect("cmd should run");
        assert_eq!(outcome.exit_code, Some(3));
        assert!(!outcome.timed_out);
        assert!(!outcome.cancelled);
    }

    /// Windows equivalent of the timeout guardrail: a long ping outlives a short
    /// timeout and is killed.
    #[cfg(windows)]
    #[tokio::test]
    async fn enforces_timeout_windows() {
        let (tx, _rx) = mpsc::channel(LOCAL_PROCESS_OUTPUT_QUEUE_CAP);
        let token = CancellationToken::new();
        // ping -n 30 keeps the process alive well past the timeout.
        let args = vec!["-n".to_string(), "30".to_string(), "127.0.0.1".to_string()];
        let outcome = execute_local_process(
            &program("ping"),
            &args,
            Duration::from_millis(200),
            &token,
            tx,
        )
        .await
        .expect("ping should spawn");
        assert!(outcome.timed_out, "expected timeout: {outcome:?}");
        assert_eq!(outcome.exit_code, None);
    }

    /// A job that counts its kills and says it ended the tree.
    #[derive(Default)]
    struct CountingJob {
        kills: std::sync::atomic::AtomicUsize,
    }

    impl TreeKill for CountingJob {
        fn kill_tree(&self) -> bool {
            self.kills.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            true
        }

        fn let_go(&self) {}
    }

    /// #7335: the teardown ends a child that has a job through that job (which
    /// reaches what the child started), and forgets it; a child whose run
    /// already ended is not touched.
    #[test]
    fn teardown_ends_a_tracked_child_through_its_job() {
        let running = RunningChildren::default();
        let job = Arc::new(CountingJob::default());
        let finished = Arc::new(CountingJob::default());
        // Ids no process has: nothing real is ever signalled by this test.
        let guard = running.track(u32::MAX, Some(job.clone()));
        drop(running.track(u32::MAX - 1, Some(finished.clone())));
        assert_eq!(running.pids(), vec![u32::MAX]);

        assert_eq!(running.kill_all(), 1);

        let kills = |job: &CountingJob| job.kills.load(std::sync::atomic::Ordering::SeqCst);
        assert_eq!(kills(&job), 1);
        assert_eq!(kills(&finished), 0);
        assert!(running.pids().is_empty());
        assert_eq!(running.kill_all(), 0, "nothing left for a second teardown");
        drop(guard);
    }

    /// A shell whose second `ping` (the grandchild) is started a second after
    /// the shell, so after the shell was put into its job, and prints to the
    /// run's output for a minute.
    #[cfg(windows)]
    fn shell_with_a_grandchild() -> (Program, Vec<String>) {
        let script = "ping -n 2 127.0.0.1 >NUL & ping -n 60 127.0.0.1";
        (program("cmd"), vec!["/c".to_string(), script.to_string()])
    }

    /// Whether the run's output ends within ten seconds: the pipe closes only
    /// once every process holding it has ended.
    #[cfg(windows)]
    async fn output_ends(rx: &mut mpsc::Receiver<(&'static str, String)>) -> bool {
        tokio::time::timeout(Duration::from_secs(10), async {
            while rx.recv().await.is_some() {}
        })
        .await
        .is_ok()
    }

    /// #7335: on Windows a cancelled run ends the programs its child started
    /// too (the job object), not only the child. Left alone, the grandchild
    /// would hold the output open for a minute.
    #[cfg(windows)]
    #[tokio::test]
    async fn cancel_ends_what_the_child_started_windows() {
        let (tx, mut rx) = mpsc::channel(LOCAL_PROCESS_OUTPUT_QUEUE_CAP);
        let token = CancellationToken::new();
        let cancel = token.clone();
        let (cmd, args) = shell_with_a_grandchild();
        let run = tokio::spawn(async move {
            execute_local_process(&cmd, &args, Duration::from_secs(120), &token, tx).await
        });
        let first = tokio::time::timeout(Duration::from_secs(15), rx.recv()).await;
        assert!(matches!(first, Ok(Some(_))), "the grandchild prints");

        cancel.cancel();

        assert!(
            output_ends(&mut rx).await,
            "the grandchild outlived the cancel"
        );
        let outcome = tokio::time::timeout(Duration::from_secs(10), run)
            .await
            .expect("the cancelled run returns")
            .unwrap()
            .unwrap();
        assert!(outcome.cancelled);
    }

    /// #7335: the app teardown ends the child's whole tree on Windows as well.
    #[cfg(windows)]
    #[tokio::test]
    async fn teardown_ends_what_the_child_started_windows() {
        let registry = LocalProcessRegistry::default();
        let running = registry.running.clone();
        let (tx, mut rx) = mpsc::channel(LOCAL_PROCESS_OUTPUT_QUEUE_CAP);
        let (cmd, args) = shell_with_a_grandchild();
        let run = tokio::spawn(async move {
            // A token nobody cancels: only the teardown may end this run.
            let never = CancellationToken::new();
            execute_local_process_tracked(
                &cmd,
                &args,
                Duration::from_secs(120),
                &never,
                tx,
                &running,
            )
            .await
        });
        let first = tokio::time::timeout(Duration::from_secs(15), rx.recv()).await;
        assert!(matches!(first, Ok(Some(_))), "the grandchild prints");
        assert_eq!(registry.running.pids().len(), 1);

        assert_eq!(registry.cancel_all(), 1);

        assert!(
            output_ends(&mut rx).await,
            "the grandchild outlived the teardown"
        );
        let outcome = tokio::time::timeout(Duration::from_secs(10), run)
            .await
            .expect("the killed run returns")
            .unwrap()
            .unwrap();
        assert_eq!(outcome.exit_code, Some(1), "ended through the job");
        assert!(registry.running.pids().is_empty());
    }

    /// #7335: a child that ends by itself leaves what it started running: the
    /// job is released, not closed over its processes. PowerShell's
    /// `Start-Process` starts the second shell without handing it the run's
    /// output pipes, so the run returns (and its job is closed) while that
    /// shell still waits; it can only write the marker if it survived that.
    #[cfg(windows)]
    #[tokio::test]
    async fn a_finished_child_leaves_what_it_started_running_windows() {
        let (tx, _rx) = mpsc::channel(LOCAL_PROCESS_OUTPUT_QUEUE_CAP);
        let token = CancellationToken::new();
        let marker = std::env::temp_dir().join(format!("termihub-7335-{}.txt", std::process::id()));
        let _ = std::fs::remove_file(&marker);
        let script = format!(
            "Start-Process -WindowStyle Hidden -FilePath cmd.exe -ArgumentList \
             '/c ping -n 4 127.0.0.1 >NUL & echo done > {}'",
            marker.display()
        );
        let args = ["-NoProfile", "-NonInteractive", "-Command", script.as_str()].map(String::from);
        let outcome = execute_local_process(
            &program("powershell"),
            &args,
            Duration::from_secs(60),
            &token,
            tx,
        )
        .await
        .expect("powershell should run");
        assert_eq!(outcome.exit_code, Some(0));

        let mut written = false;
        for _ in 0..150 {
            if marker.exists() {
                written = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let _ = std::fs::remove_file(&marker);
        assert!(written, "what the child started was ended with the run");
    }

    #[test]
    fn resolve_timeout_applies_default_and_bounds() {
        assert_eq!(
            resolve_timeout(None),
            Duration::from_millis(DEFAULT_TIMEOUT_MS)
        );
        assert_eq!(resolve_timeout(Some(0)), Duration::from_millis(1));
        assert_eq!(
            resolve_timeout(Some(MAX_TIMEOUT_MS * 10)),
            Duration::from_millis(MAX_TIMEOUT_MS)
        );
    }

    /// The output channel is bounded and applies **backpressure**, not
    /// dropping. A full buffer rejects an eager `try_send` (so the reader would
    /// `.await` instead of growing the queue); once the consumer drains, the held
    /// line is delivered — nothing is lost, and order is preserved.
    #[tokio::test]
    async fn output_channel_applies_backpressure_without_dropping() {
        let (tx, mut rx) = mpsc::channel::<(&'static str, String)>(1);

        // Fill the single buffer slot.
        tx.send(("stdout", "first".to_string())).await.unwrap();

        // The buffer is full: an eager send cannot be accepted — a real reader
        // would suspend on `send().await` here rather than queue more (bounded
        // memory), and crucially the line is NOT discarded.
        match tx.try_send(("stdout", "second".to_string())) {
            Err(mpsc::error::TrySendError::Full((stream, line))) => {
                assert_eq!(stream, "stdout");
                assert_eq!(line, "second");
            }
            other => panic!("expected a Full backpressure signal, got {other:?}"),
        }

        // Draining frees a slot; the previously-blocked line then flows through in
        // order — throttled, never dropped.
        assert_eq!(rx.recv().await.unwrap(), ("stdout", "first".to_string()));
        tx.send(("stdout", "second".to_string())).await.unwrap();
        assert_eq!(rx.recv().await.unwrap(), ("stdout", "second".to_string()));
    }

    /// Every produced line survives the bounded channel in order, even
    /// when the buffer is far smaller than the number of lines — the reader is
    /// throttled by backpressure, and no line is skipped or reordered.
    #[tokio::test]
    async fn spawn_reader_preserves_all_lines_in_order_under_backpressure() {
        use tokio::io::AsyncWriteExt;

        // A tiny (capacity-1) channel guarantees the reader hits backpressure
        // repeatedly while the consumer drains one line at a time.
        let (tx, mut rx) = mpsc::channel::<(&'static str, String)>(1);
        let (client, mut server) = tokio::io::duplex(64);

        // Feed 50 numbered lines, then drop the writer to signal EOF.
        tokio::spawn(async move {
            for i in 0..50 {
                server
                    .write_all(format!("line{i}\n").as_bytes())
                    .await
                    .unwrap();
            }
            drop(server);
        });

        let handle = spawn_reader(Some(client), "stdout", tx);

        let mut got = Vec::new();
        while let Some((stream, line)) = rx.recv().await {
            assert_eq!(stream, "stdout");
            got.push(line);
        }
        handle.await.unwrap();

        let expected: Vec<String> = (0..50).map(|i| format!("line{i}")).collect();
        assert_eq!(
            got, expected,
            "all lines must arrive exactly once, in order"
        );
    }
}
