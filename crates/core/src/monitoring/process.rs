//! Process listing and termination — types, parsers, and the cross-backend
//! [`ProcessManager`] seam.
//!
//! The monitoring subsystem surfaces aggregate [`SystemStats`](super::SystemStats)
//! per backend but has no per-process view and no way to terminate a process.
//! This module adds both, mirroring the monitoring provider split:
//!
//! * A backend exposes an optional [`ProcessManager`] (see
//!   [`ConnectionType::process_manager`](crate::connection::ConnectionType::process_manager)).
//!   Backends with no notion of processes (serial, telnet, …) return `None` and
//!   the capability is simply absent.
//! * Linux-like remotes (SSH / Docker / WSL) share one implementation,
//!   [`ExecProcessManager`], which runs [`process_list_command`] / a `kill`
//!   command over the backend's own exec transport (a [`ProcessExecSource`],
//!   the process twin of `ProcStatsSource`). Where `/proc` is readable the
//!   list samples CPU time twice in that one exec, so the CPU column is
//!   current use (see [`process_sample`](super::process_sample)). One exec per
//!   refresh — never one per process.
//! * The local machine uses a `sysinfo`-based manager (see
//!   `local_process`), gated behind the `local-shell` feature.
//!
//! ## Kill safety
//!
//! Termination is destructive, so this module is deliberately conservative:
//!
//! * Only a fixed set of named signals can be sent ([`KillSignal`]), SIGTERM
//!   by default. A signal a host cannot deliver fails with a typed
//!   [`ProcessError::UnsupportedSignal`] — it is never swapped for another
//!   signal (in particular never silently escalated to a terminate).
//! * A kill always targets an exact numeric [`pid`](ProcessInfo::pid). The pid
//!   is a `u32`, so a kill can never degrade into a name-matched sweep, and the
//!   remote command built by [`build_kill_command`] interpolates only that
//!   integer and a fixed signal name — no user text reaches the shell.
//! * Every failure is a typed [`ProcessError`]; nothing is silently swallowed.

use serde::{Deserialize, Serialize};

use crate::errors::CoreError;

/// Maximum number of processes returned by a single list.
///
/// The list is the top consumers by the requested [`ProcessSortKey`] (CPU or
/// memory), after the optional name/user/pid filter of a [`ProcessListQuery`].
/// A hard cap keeps the payload — and the rendered table — bounded regardless
/// of how many processes the host runs. The UI states the cap in visible text.
pub const MAX_PROCESSES: usize = 50;

/// The command run on Linux-like hosts (SSH / Docker / WSL) to list processes
/// ranked by CPU. See [`process_list_command`] for the per-sort-key variant.
///
/// One exec per refresh. Where `/proc` is readable it samples every process's
/// CPU time twice about 0.5 s apart, so the CPU column is *current* use, as on
/// local and agent hosts (#9339) — not `ps pcpu`'s lifetime average. It then
/// prints `ps -eo pid,user,pcpu,pmem,comm` for the user name and `pmem`; a `ps`
/// without `--sort` (macOS, BusyBox) is retried without it. Parsed by
/// [`parse_process_list_output`](super::process_sample::parse_process_list_output).
///
/// `export LC_ALL=C LANG=C;` pins a stable locale so `pcpu` / `pmem` are
/// dot-decimal and ungrouped regardless of the remote's `$LANG` (mirrors
/// [`MONITORING_COMMAND`](super::MONITORING_COMMAND)). The body runs under
/// `sh -c` so a fish or zsh login shell runs it the same. The list is not
/// filtered remotely: the cap and the filter are applied after parsing, so no
/// user text ever reaches the shell.
pub const PROCESS_LIST_COMMAND: &str = super::process_sample::process_list_script!("-pcpu");

/// [`PROCESS_LIST_COMMAND`] with `ps` ranked by memory instead of CPU.
pub const PROCESS_LIST_BY_MEMORY_COMMAND: &str =
    super::process_sample::process_list_script!("-pmem");

/// The list command for a sort key (#9208). Both are fixed strings: the sort
/// key picks one of two constants, never interpolates anything.
pub fn process_list_command(sort_by: ProcessSortKey) -> &'static str {
    match sort_by {
        ProcessSortKey::Cpu => PROCESS_LIST_COMMAND,
        ProcessSortKey::Memory => PROCESS_LIST_BY_MEMORY_COMMAND,
    }
}

/// Which column ranks the processes before the [`MAX_PROCESSES`] cap (#9208).
///
/// Sorting by memory must surface the memory hogs, so the host ranks by the
/// chosen key *before* truncating — re-sorting a CPU top-50 is not enough.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum ProcessSortKey {
    /// Highest CPU usage first. The default, and all an older agent can do.
    #[default]
    Cpu,
    /// Highest resident memory first.
    Memory,
}

/// What a process list asks the host for (#9208).
///
/// Serialized camelCase; both fields default, so `{}` is the old request (top
/// CPU, unfiltered).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase", default)]
pub struct ProcessListQuery {
    /// The key that ranks the processes before the cap.
    pub sort_by: ProcessSortKey,
    /// Keep only processes whose name or user contains this text (case
    /// insensitive), or whose pid equals it. Blank = no filter. Applied by the
    /// manager after collection, never passed to a shell.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub filter: Option<String>,
}

impl ProcessListQuery {
    /// The filter text, trimmed, or `None` when blank.
    pub fn filter_text(&self) -> Option<&str> {
        self.filter
            .as_deref()
            .map(str::trim)
            .filter(|f| !f.is_empty())
    }
}

/// The result of a process list (#9208): the rows plus how the host chose them.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct ProcessListing {
    /// At most [`limit`](Self::limit) rows, ordered by the requested key.
    pub processes: Vec<ProcessInfo>,
    /// The key that picked which processes made the cut. Differs from the
    /// requested key only on an agent too old to rank by it (it ranks by CPU);
    /// the UI says so rather than presenting a CPU top-N as a memory top-N.
    pub ranked_by: ProcessSortKey,
    /// The cap that was applied ([`MAX_PROCESSES`]), for the visible
    /// "Top 50 by …" line.
    pub limit: u32,
    /// `false` when the host ignored the query (an agent older than #9208):
    /// it sent its CPU top-N, and the filter and order were applied to those
    /// rows only. The UI then says the list is not the whole host's answer.
    pub query_applied: bool,
    /// `true` when the host could not measure current CPU use and
    /// [`ProcessInfo::cpu_percent`] is `ps`'s average instead (a remote with
    /// no readable `/proc`, #9339). The UI marks the column then.
    #[serde(default)]
    pub cpu_is_average: bool,
}

impl ProcessListing {
    /// A listing ranked by `ranked_by` and capped at [`MAX_PROCESSES`], with
    /// current CPU values.
    pub fn new(processes: Vec<ProcessInfo>, ranked_by: ProcessSortKey) -> Self {
        Self {
            processes,
            ranked_by,
            limit: MAX_PROCESSES as u32,
            query_applied: true,
            cpu_is_average: false,
        }
    }

    /// The same listing, marked as carrying `ps` averages when
    /// `cpu_is_average` is set.
    pub fn with_cpu_is_average(mut self, cpu_is_average: bool) -> Self {
        self.cpu_is_average = cpu_is_average;
        self
    }
}

impl ProcessListing {
    /// The listing for a reply from another host that may predate #9208
    /// (an older agent or session daemon).
    ///
    /// `ranked_by` is what the reply says it ranked by. `None` means the host
    /// ignored the query: it ranked by CPU and did not filter, so the filter
    /// and the requested order are applied here to the rows it sent, and the
    /// listing honestly reports [`ProcessSortKey::Cpu`] as the ranking.
    pub fn from_reply(
        processes: Vec<ProcessInfo>,
        ranked_by: Option<ProcessSortKey>,
        query: &ProcessListQuery,
    ) -> Self {
        match ranked_by {
            Some(key) => Self::new(processes, key),
            None => Self {
                query_applied: false,
                ..Self::new(apply_query(processes, query), ProcessSortKey::Cpu)
            },
        }
    }
}

/// `true` when `process` matches the trimmed, non-empty `filter`: the name or
/// user contains it (case insensitive), or the pid equals it.
pub fn process_matches_filter(process: &ProcessInfo, filter: &str) -> bool {
    let needle = filter.to_lowercase();
    if let Ok(pid) = needle.parse::<u32>() {
        if process.pid == pid {
            return true;
        }
    }
    process.name.to_lowercase().contains(&needle) || process.user.to_lowercase().contains(&needle)
}

/// Filter, rank and cap a full process list for `query` — the single shared
/// place the filter, the ordering and the [`MAX_PROCESSES`] cap live.
///
/// Expects the *whole* list (not a pre-capped one): ranking before capping is
/// what lets a memory query surface a low-CPU memory hog.
pub fn apply_query(mut processes: Vec<ProcessInfo>, query: &ProcessListQuery) -> Vec<ProcessInfo> {
    if let Some(filter) = query.filter_text() {
        processes.retain(|p| process_matches_filter(p, filter));
    }
    let key = |p: &ProcessInfo| match query.sort_by {
        ProcessSortKey::Cpu => p.cpu_percent,
        ProcessSortKey::Memory => p.memory_percent,
    };
    // Stable sort: ties keep the host's order.
    processes.sort_by(|a, b| {
        key(b)
            .partial_cmp(&key(a))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    processes.truncate(MAX_PROCESSES);
    processes
}

/// A single process as shown in the process table.
///
/// Field naming is `camelCase` on the wire to match the frontend/agent JSON
/// convention (as with [`SystemStats`](super::SystemStats)).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct ProcessInfo {
    /// Numeric process id — the exact, only target a kill ever uses.
    pub pid: u32,
    /// Process/command name (`comm` on `ps`, the executable name on `sysinfo`).
    pub name: String,
    /// Owning user name. Empty string when the source cannot resolve it.
    pub user: String,
    /// Current CPU use as a percentage of one core, so it may exceed 100 on
    /// multi-core hosts (the `ps`/`top` convention). `0.0` when the source has
    /// no delta yet. On a host that cannot sample, it is `ps`'s average and
    /// the listing's [`cpu_is_average`](ProcessListing::cpu_is_average) says so.
    pub cpu_percent: f64,
    /// Resident memory as a percentage of total RAM.
    pub memory_percent: f64,
    /// Resident memory in kB when the source reports it (local `sysinfo`).
    /// `None` for `ps`-sourced remotes, which report only `pmem` percentage in
    /// the single round-trip.
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number | null"))]
    pub memory_kb: Option<u64>,
}

/// The signal to deliver to a process (#3209).
///
/// The common POSIX job-control and termination signals. Every variant is sent
/// by *name* (`kill -s <NAME>` remotely, the matching `sysinfo` signal locally),
/// never by number, because numbers such as SIGUSR1 or SIGSTOP differ between
/// Linux and macOS. Windows local processes have no POSIX signals, so only
/// [`KillSignal::supported_on_windows`] signals can be honoured there.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum KillSignal {
    /// SIGTERM — polite, catchable termination request. The default.
    #[default]
    Term,
    /// SIGKILL — forced, uncatchable termination.
    Kill,
    /// SIGINT — interrupt, as from Ctrl+C.
    Int,
    /// SIGHUP — hang up; many daemons reload their configuration on it.
    Hup,
    /// SIGQUIT — quit, usually with a core dump.
    Quit,
    /// SIGSTOP — suspend the process. Uncatchable; resumed by SIGCONT.
    Stop,
    /// SIGCONT — resume a stopped process.
    Cont,
    /// SIGUSR1 — application-defined.
    Usr1,
    /// SIGUSR2 — application-defined.
    Usr2,
}

impl KillSignal {
    /// Every signal, in menu order. TERM (the default quick action) is first.
    pub const ALL: [KillSignal; 9] = [
        KillSignal::Term,
        KillSignal::Kill,
        KillSignal::Int,
        KillSignal::Hup,
        KillSignal::Quit,
        KillSignal::Stop,
        KillSignal::Cont,
        KillSignal::Usr1,
        KillSignal::Usr2,
    ];

    /// The signal name as `kill` expects it after `-s` (e.g. `"TERM"`).
    pub fn as_name(self) -> &'static str {
        match self {
            KillSignal::Term => "TERM",
            KillSignal::Kill => "KILL",
            KillSignal::Int => "INT",
            KillSignal::Hup => "HUP",
            KillSignal::Quit => "QUIT",
            KillSignal::Stop => "STOP",
            KillSignal::Cont => "CONT",
            KillSignal::Usr1 => "USR1",
            KillSignal::Usr2 => "USR2",
        }
    }

    /// `true` when a Windows local process can honour this signal. Windows has
    /// no POSIX signals: the only thing it can do is terminate the process, so
    /// only the two terminating signals are accepted.
    pub fn supported_on_windows(self) -> bool {
        matches!(self, KillSignal::Term | KillSignal::Kill)
    }
}

/// Build the remote shell command that kills exactly `pid` with `signal`.
///
/// `kill -s <NAME> <pid>` targets a single numeric pid; the only interpolated
/// values are a fixed signal name and an integer, so no caller-supplied text
/// ever reaches the shell and the command can never become a name-matched
/// `pkill`-style sweep.
pub fn build_kill_command(pid: u32, signal: KillSignal) -> String {
    format!(
        "export LC_ALL=C LANG=C; kill -s {} {}",
        signal.as_name(),
        pid
    )
}

/// Parse the output of [`PROCESS_LIST_COMMAND`] into [`ProcessInfo`] rows.
///
/// Robustness contract (this output comes from an untrusted remote):
/// * The header line (`PID USER …`) is skipped naturally — its first column
///   does not parse as a `u32`.
/// * Any line whose pid / cpu / mem columns do not parse, or that has too few
///   columns, is **skipped**, never panicked on.
/// * At most [`MAX_PROCESSES`] rows are returned, in the host's order (the
///   command's `--sort`). [`ExecProcessManager`] uses the uncapped rows +
///   [`apply_query`] instead, so a filter sees every row before the cap.
pub fn parse_ps_output(output: &str) -> Vec<ProcessInfo> {
    let mut rows = parse_ps_rows(output);
    rows.truncate(MAX_PROCESSES);
    rows
}

/// Parse every row of `ps -eo pid,user,pcpu,pmem,comm` output, uncapped and in
/// the host's order. Malformed lines (and the header) are skipped, never
/// panicked on — this output comes from an untrusted remote.
pub fn parse_ps_rows(output: &str) -> Vec<ProcessInfo> {
    let mut processes = Vec::new();

    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        // Columns: pid user pcpu pmem comm. `split_whitespace` collapses runs of
        // spaces; `comm` is last and may (rarely) contain spaces, so the first
        // four columns are taken positionally and everything after is the name.
        let cols: Vec<&str> = trimmed.split_whitespace().collect();
        if cols.len() < 5 {
            continue;
        }

        let pid: u32 = match cols[0].parse() {
            Ok(p) => p,
            Err(_) => continue, // header row or garbage — skip.
        };
        let user = cols[1].to_string();
        let cpu_percent: f64 = match cols[2].parse() {
            Ok(c) => c,
            Err(_) => continue,
        };
        let memory_percent: f64 = match cols[3].parse() {
            Ok(m) => m,
            Err(_) => continue,
        };
        // `comm` is the remaining columns joined — handles the rare name with a
        // space without misattributing a numeric column.
        let name = cols[4..].join(" ");
        if name.is_empty() {
            continue;
        }

        processes.push(ProcessInfo {
            pid,
            name,
            user,
            cpu_percent,
            memory_percent,
            memory_kb: None,
        });
    }

    processes
}

/// Truncate a process list to [`MAX_PROCESSES`], keeping the highest CPU first.
///
/// Shorthand for [`apply_query`] with the default query (CPU, no filter).
pub fn sort_and_cap(processes: Vec<ProcessInfo>) -> Vec<ProcessInfo> {
    apply_query(processes, &ProcessListQuery::default())
}

/// A typed error from a [`ProcessManager`] operation.
///
/// A destructive operation must fail loudly and specifically, never as an opaque
/// string. This crosses the Tauri IPC boundary to the frontend, where it is
/// serialized (see the [`Serialize`] impl below) as the same
/// `{ code, message, details }` envelope the desktop `TerminalError` uses, so the
/// frontend's `parseBackendError` renders its clean `message` unchanged and can
/// branch on the stable `code`.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ProcessError {
    /// This backend has no process management (serial, telnet, a graphical
    /// backend, …). The UI capability-gates on this so it is a defensive
    /// backstop rather than an expected path.
    #[error("process management is not supported for this connection")]
    NotSupported,

    /// The target process does not exist (already exited, or a stale pid).
    #[error("process {0} not found")]
    NotFound(u32),

    /// The operation was refused for lack of privilege (e.g. killing a process
    /// owned by another user without the rights to do so).
    #[error("permission denied: {0}")]
    PermissionDenied(String),

    /// Listing failed (transport/exec error, unparseable output).
    #[error("failed to list processes: {0}")]
    ListFailed(String),

    /// The host cannot deliver this signal (a Windows local process only
    /// supports terminate, or a remote `kill` does not know the signal name).
    #[error("signal SIG{} is not supported here: {reason}", .signal.as_name())]
    UnsupportedSignal { signal: KillSignal, reason: String },

    /// Killing failed for a reason other than the specific cases above.
    #[error("failed to kill process {pid}: {message}")]
    KillFailed { pid: u32, message: String },

    /// The session runs on a remote agent too old to manage processes in it:
    /// an agent-hosted SSH / Docker / WSL session on an agent that predates
    /// protocol 0.20.0 (#3210). The fix is on the user's side — update the
    /// agent — so the UI shows that instead of a generic failure.
    #[error("this session's agent is too old to manage its processes; update the agent")]
    AgentOutdated,
}

impl ProcessError {
    /// A stable, locale-independent machine code for this error — the `code`
    /// field of the IPC envelope, mirroring `TerminalError`'s scheme so the
    /// frontend can classify structurally rather than by matching English text.
    pub fn code(&self) -> &'static str {
        match self {
            ProcessError::NotSupported => "process_not_supported",
            ProcessError::NotFound(_) => "process_not_found",
            ProcessError::PermissionDenied(_) => "process_permission_denied",
            ProcessError::ListFailed(_) => "process_list_failed",
            ProcessError::UnsupportedSignal { .. } => "process_signal_not_supported",
            ProcessError::KillFailed { .. } => "process_kill_failed",
            ProcessError::AgentOutdated => "process_agent_outdated",
        }
    }
}

impl From<CoreError> for ProcessError {
    fn from(e: CoreError) -> Self {
        ProcessError::ListFailed(e.to_string())
    }
}

impl Serialize for ProcessError {
    /// Serialize as the structured IPC error envelope `{ code, message, details }`
    /// so the frontend renders `message` and can branch on `code` — identical in
    /// shape to how `TerminalError` crosses the boundary.
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        use serde::ser::SerializeStruct;
        let mut envelope = serializer.serialize_struct("ProcessError", 3)?;
        envelope.serialize_field("code", self.code())?;
        envelope.serialize_field("message", &self.to_string())?;
        envelope.serialize_field("details", &Option::<()>::None)?;
        envelope.end()
    }
}

/// Result of running a single command over a backend's exec transport.
///
/// Unlike `ProcStatsSource` (which needs only stdout),
/// a kill must know whether the command *succeeded*, so this carries stderr and
/// the exit status too. `exit_status` is `None` when the transport cannot report
/// one (it is then inferred from stderr).
#[derive(Debug, Clone, Default)]
pub struct ProcessCommandOutput {
    /// Captured stdout.
    pub stdout: String,
    /// Captured stderr (used to classify a kill failure).
    pub stderr: String,
    /// Process exit status, when the transport reports it.
    pub exit_status: Option<i32>,
}

/// A backend's exec transport for process operations — the process twin of
/// `ProcStatsSource`.
///
/// Implementations run an arbitrary command in the target (an SSH exec channel,
/// `docker exec`, `wsl.exe -d <distro>`) and return its captured output. Used by
/// [`ExecProcessManager`] for both listing and killing so neither the `ps`
/// parsing nor the kill-result classification is re-implemented per backend.
#[async_trait::async_trait]
pub trait ProcessExecSource: Send + Sync + 'static {
    /// Run `command` in the target and return its captured output.
    async fn exec(&self, command: &str) -> Result<ProcessCommandOutput, CoreError>;
}

/// Cross-backend process management capability.
///
/// Obtained from [`ConnectionType::process_manager`](crate::connection::ConnectionType::process_manager).
/// A backend that returns `None` has no process capability at all.
#[async_trait::async_trait]
pub trait ProcessManager: Send + Sync {
    /// List the top [`MAX_PROCESSES`] processes for `query`: filtered, then
    /// ranked by its sort key before the cap.
    async fn list_processes(
        &self,
        query: &ProcessListQuery,
    ) -> Result<ProcessListing, ProcessError>;

    /// Terminate `pid` with `signal`. Targets the exact pid only.
    async fn kill_process(&self, pid: u32, signal: KillSignal) -> Result<(), ProcessError>;
}

/// Classify a failed remote `kill` from its captured output.
///
/// `kill` writes a diagnostic to stderr and exits non-zero. The two cases worth
/// distinguishing for the user are "no such process" (the process already went
/// away — effectively success from their point of view, but reported honestly)
/// and "operation not permitted" (a privilege problem). A `kill` that rejects
/// the signal name maps to [`ProcessError::UnsupportedSignal`]. Everything else
/// is a generic [`ProcessError::KillFailed`].
fn classify_kill_failure(
    pid: u32,
    signal: KillSignal,
    output: &ProcessCommandOutput,
) -> ProcessError {
    let stderr = output.stderr.to_ascii_lowercase();
    if stderr.contains("no such process") {
        ProcessError::NotFound(pid)
    } else if stderr.contains("invalid signal")
        || stderr.contains("unknown signal")
        || stderr.contains("bad signal")
    {
        // The remote `kill` does not know this signal name.
        ProcessError::UnsupportedSignal {
            signal,
            reason: output.stderr.trim().to_string(),
        }
    } else if stderr.contains("not permitted") || stderr.contains("permission denied") {
        ProcessError::PermissionDenied(output.stderr.trim().to_string())
    } else {
        let message = if output.stderr.trim().is_empty() {
            match output.exit_status {
                Some(code) => format!("kill exited with status {code}"),
                None => "kill failed".to_string(),
            }
        } else {
            output.stderr.trim().to_string()
        };
        ProcessError::KillFailed { pid, message }
    }
}

/// `true` when a captured command output indicates success.
///
/// A `None` exit status (transport cannot report one) is treated as success
/// only when stderr is empty — otherwise a diagnostic on stderr is taken as a
/// failure to classify.
fn command_succeeded(output: &ProcessCommandOutput) -> bool {
    match output.exit_status {
        Some(0) => true,
        Some(_) => false,
        None => output.stderr.trim().is_empty(),
    }
}

/// [`ProcessManager`] for Linux-like exec backends (SSH / Docker / WSL).
///
/// Runs [`process_list_command`] / [`build_kill_command`] over a
/// [`ProcessExecSource`], parses the current-CPU samples and the `ps` table,
/// and ranks with [`apply_query`]. One exec per operation.
pub struct ExecProcessManager {
    source: std::sync::Arc<dyn ProcessExecSource>,
}

impl ExecProcessManager {
    /// Wrap an exec source as a process manager.
    pub fn new(source: std::sync::Arc<dyn ProcessExecSource>) -> Self {
        Self { source }
    }
}

#[async_trait::async_trait]
impl ProcessManager for ExecProcessManager {
    async fn list_processes(
        &self,
        query: &ProcessListQuery,
    ) -> Result<ProcessListing, ProcessError> {
        let output = self
            .source
            .exec(process_list_command(query.sort_by))
            .await
            .map_err(|e| ProcessError::ListFailed(e.to_string()))?;
        // `ps` may exit non-zero on some minimal hosts while still producing a
        // usable table; parse whatever stdout we got. Only a total absence of
        // parseable rows is a failure.
        let sample = super::process_sample::parse_process_list_output(&output.stdout);
        let rows = sample.processes;
        if rows.is_empty() && !command_succeeded(&output) {
            let detail = if output.stderr.trim().is_empty() {
                "ps produced no parseable output".to_string()
            } else {
                output.stderr.trim().to_string()
            };
            return Err(ProcessError::ListFailed(detail));
        }
        // Rank and filter here too, not only through `--sort`: a `ps` that
        // ignores the sort flag must still yield the right top-N.
        Ok(ProcessListing::new(apply_query(rows, query), query.sort_by)
            .with_cpu_is_average(sample.cpu_is_average))
    }

    async fn kill_process(&self, pid: u32, signal: KillSignal) -> Result<(), ProcessError> {
        let command = build_kill_command(pid, signal);
        let output = self
            .source
            .exec(&command)
            .await
            .map_err(|e| ProcessError::KillFailed {
                pid,
                message: e.to_string(),
            })?;
        if command_succeeded(&output) {
            Ok(())
        } else {
            Err(classify_kill_failure(pid, signal, &output))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};

    // ── KillSignal mapping ──────────────────────────────────────────────

    /// Every signal with its `kill -s` name and its camelCase wire value.
    const SIGNAL_TABLE: [(KillSignal, &str, &str); 9] = [
        (KillSignal::Term, "TERM", "term"),
        (KillSignal::Kill, "KILL", "kill"),
        (KillSignal::Int, "INT", "int"),
        (KillSignal::Hup, "HUP", "hup"),
        (KillSignal::Quit, "QUIT", "quit"),
        (KillSignal::Stop, "STOP", "stop"),
        (KillSignal::Cont, "CONT", "cont"),
        (KillSignal::Usr1, "USR1", "usr1"),
        (KillSignal::Usr2, "USR2", "usr2"),
    ];

    #[test]
    fn kill_signal_names_are_the_kill_s_names() {
        for (signal, name, _) in SIGNAL_TABLE {
            assert_eq!(signal.as_name(), name, "{signal:?}");
        }
    }

    #[test]
    fn kill_signal_all_lists_every_signal_once_with_term_first() {
        assert_eq!(KillSignal::ALL.len(), SIGNAL_TABLE.len());
        for (signal, _, _) in SIGNAL_TABLE {
            assert_eq!(
                KillSignal::ALL.iter().filter(|s| **s == signal).count(),
                1,
                "{signal:?}"
            );
        }
        // TERM is the default quick action, so it leads the menu.
        assert_eq!(KillSignal::ALL[0], KillSignal::Term);
        assert_eq!(KillSignal::default(), KillSignal::Term);
    }

    #[test]
    fn kill_signal_serde_is_camel_case() {
        for (signal, _, wire) in SIGNAL_TABLE {
            assert_eq!(
                serde_json::to_string(&signal).unwrap(),
                format!("\"{wire}\"")
            );
            let back: KillSignal = serde_json::from_str(&format!("\"{wire}\"")).unwrap();
            assert_eq!(back, signal);
        }
        // An unknown signal is rejected at deserialization, never coerced.
        assert!(serde_json::from_str::<KillSignal>("\"segv\"").is_err());
    }

    #[test]
    fn only_term_and_kill_are_supported_on_windows() {
        for (signal, _, _) in SIGNAL_TABLE {
            let expected = matches!(signal, KillSignal::Term | KillSignal::Kill);
            assert_eq!(signal.supported_on_windows(), expected, "{signal:?}");
        }
    }

    // ── build_kill_command targets the EXACT pid + signal ───────────────

    #[test]
    fn build_kill_command_uses_exact_pid_and_signal() {
        assert_eq!(
            build_kill_command(4321, KillSignal::Term),
            "export LC_ALL=C LANG=C; kill -s TERM 4321"
        );
        assert_eq!(
            build_kill_command(9, KillSignal::Kill),
            "export LC_ALL=C LANG=C; kill -s KILL 9"
        );
    }

    #[test]
    fn build_kill_command_carries_every_signal_name() {
        for (signal, name, _) in SIGNAL_TABLE {
            assert_eq!(
                build_kill_command(77, signal),
                format!("export LC_ALL=C LANG=C; kill -s {name} 77")
            );
        }
    }

    #[test]
    fn build_kill_command_never_contains_a_wildcard_or_name() {
        // A regression guard: the command must be a numeric-pid kill, never a
        // name-matched sweep (no `pkill`, `killall`, `-r`, or `*`).
        let cmd = build_kill_command(1234, KillSignal::Kill);
        assert!(cmd.contains(" 1234"));
        assert!(!cmd.contains("pkill"));
        assert!(!cmd.contains("killall"));
        assert!(!cmd.contains('*'));
    }

    // ── parse_ps_output ─────────────────────────────────────────────────

    const PS_SAMPLE: &str = "\
  PID USER             %CPU %MEM COMMAND
    1 root              0.0  0.1 systemd
  842 alice            12.5  3.4 firefox
 1337 bob               5.2  1.0 node
";

    #[test]
    fn parse_ps_output_skips_header_and_parses_rows() {
        let procs = parse_ps_output(PS_SAMPLE);
        assert_eq!(procs.len(), 3);

        assert_eq!(procs[0].pid, 1);
        assert_eq!(procs[0].user, "root");
        assert_eq!(procs[0].cpu_percent, 0.0);
        assert_eq!(procs[0].memory_percent, 0.1);
        assert_eq!(procs[0].name, "systemd");
        assert_eq!(procs[0].memory_kb, None);

        assert_eq!(procs[1].pid, 842);
        assert_eq!(procs[1].user, "alice");
        assert_eq!(procs[1].cpu_percent, 12.5);
        assert_eq!(procs[1].memory_percent, 3.4);
        assert_eq!(procs[1].name, "firefox");

        assert_eq!(procs[2].pid, 1337);
        assert_eq!(procs[2].name, "node");
    }

    #[test]
    fn parse_ps_output_skips_malformed_lines_without_panicking() {
        let input = "\
  PID USER             %CPU %MEM COMMAND
    1 root              0.0  0.1 systemd
garbage line with too few
  abc root              1.0  1.0 notapid
  842 alice            12.5  3.4 firefox
   99 nan_user          x.y  1.0 badcpu
";
        let procs = parse_ps_output(input);
        // Only the two well-formed rows survive; the header, the short line, the
        // non-numeric pid, and the non-numeric cpu are all skipped.
        assert_eq!(procs.len(), 2);
        assert_eq!(procs[0].pid, 1);
        assert_eq!(procs[1].pid, 842);
    }

    #[test]
    fn parse_ps_output_handles_command_names_with_spaces() {
        let input = "  PID USER %CPU %MEM COMMAND\n 200 root 1.0 2.0 my daemon proc\n";
        let procs = parse_ps_output(input);
        assert_eq!(procs.len(), 1);
        assert_eq!(procs[0].name, "my daemon proc");
        assert_eq!(procs[0].pid, 200);
    }

    #[test]
    fn parse_ps_output_caps_at_max_processes() {
        let mut input = String::from("  PID USER %CPU %MEM COMMAND\n");
        for i in 0..(MAX_PROCESSES + 25) {
            input.push_str(&format!("{} root 1.0 1.0 proc{}\n", 1000 + i, i));
        }
        let procs = parse_ps_output(&input);
        assert_eq!(procs.len(), MAX_PROCESSES);
        // Truncation keeps the first (highest-CPU, per the command's sort) rows.
        assert_eq!(procs[0].pid, 1000);
    }

    #[test]
    fn parse_ps_output_empty_input_is_empty_not_panic() {
        assert!(parse_ps_output("").is_empty());
        assert!(parse_ps_output("   \n  \n").is_empty());
    }

    #[test]
    fn sort_and_cap_sorts_desc_and_truncates() {
        let mk = |pid: u32, cpu: f64| ProcessInfo {
            pid,
            name: format!("p{pid}"),
            user: "u".into(),
            cpu_percent: cpu,
            memory_percent: 0.0,
            memory_kb: None,
        };
        let mut input = vec![mk(1, 5.0), mk(2, 50.0), mk(3, 20.0)];
        for i in 0..MAX_PROCESSES {
            input.push(mk(1000 + i as u32, 0.0));
        }
        let out = sort_and_cap(input);
        assert_eq!(out.len(), MAX_PROCESSES);
        assert_eq!(out[0].pid, 2); // 50%
        assert_eq!(out[1].pid, 3); // 20%
        assert_eq!(out[2].pid, 1); // 5%
    }

    // ── sort key + filter (#9208) ───────────────────────────────────────

    fn proc_(pid: u32, name: &str, user: &str, cpu: f64, mem: f64) -> ProcessInfo {
        ProcessInfo {
            pid,
            name: name.into(),
            user: user.into(),
            cpu_percent: cpu,
            memory_percent: mem,
            memory_kb: None,
        }
    }

    /// 60 busy, small processes plus one idle memory hog: the hog is outside
    /// the CPU top-50 but must lead the memory top-50.
    fn busy_host_with_memory_hog() -> Vec<ProcessInfo> {
        let mut all: Vec<ProcessInfo> = (0..60)
            .map(|i| proc_(1000 + i, &format!("worker{i}"), "app", 10.0 + i as f64, 0.1))
            .collect();
        all.push(proc_(4242, "leaky-java", "svc", 0.0, 61.5));
        all
    }

    #[test]
    fn memory_query_surfaces_a_low_cpu_memory_hog() {
        let by_cpu = apply_query(busy_host_with_memory_hog(), &ProcessListQuery::default());
        assert_eq!(by_cpu.len(), MAX_PROCESSES);
        assert!(
            by_cpu.iter().all(|p| p.pid != 4242),
            "hog is not a CPU top-50"
        );

        let query = ProcessListQuery {
            sort_by: ProcessSortKey::Memory,
            filter: None,
        };
        let by_mem = apply_query(busy_host_with_memory_hog(), &query);
        assert_eq!(by_mem.len(), MAX_PROCESSES);
        assert_eq!(
            by_mem[0].pid, 4242,
            "the memory hog leads the memory top-50"
        );
    }

    #[test]
    fn filter_matches_name_user_or_pid_case_insensitively() {
        let p = proc_(4242, "Leaky-Java", "svc", 0.0, 1.0);
        assert!(process_matches_filter(&p, "leaky"));
        assert!(process_matches_filter(&p, "JAVA"));
        assert!(process_matches_filter(&p, "svc"));
        assert!(process_matches_filter(&p, "4242"));
        assert!(!process_matches_filter(&p, "424"), "a pid matches exactly");
        assert!(!process_matches_filter(&p, "node"));
    }

    #[test]
    fn filter_sees_rows_beyond_the_cap() {
        let query = ProcessListQuery {
            sort_by: ProcessSortKey::Cpu,
            filter: Some("  leaky ".into()),
        };
        let out = apply_query(busy_host_with_memory_hog(), &query);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].pid, 4242);
    }

    #[test]
    fn blank_filter_is_no_filter() {
        let query = ProcessListQuery {
            sort_by: ProcessSortKey::Cpu,
            filter: Some("   ".into()),
        };
        assert_eq!(query.filter_text(), None);
        assert_eq!(
            apply_query(busy_host_with_memory_hog(), &query).len(),
            MAX_PROCESSES
        );
    }

    #[test]
    fn reply_from_an_old_host_is_filtered_here_and_reports_cpu_ranking() {
        let old_reply = apply_query(busy_host_with_memory_hog(), &ProcessListQuery::default());
        let query = ProcessListQuery {
            sort_by: ProcessSortKey::Memory,
            filter: Some("worker5".into()),
        };
        let listing = ProcessListing::from_reply(old_reply, None, &query);
        assert_eq!(listing.ranked_by, ProcessSortKey::Cpu);
        assert!(!listing.query_applied);
        assert!(!listing.processes.is_empty());
        assert!(listing.processes.iter().all(|p| p.name.contains("worker5")));

        let new_reply = vec![proc_(4242, "leaky-java", "svc", 0.0, 61.5)];
        let listing =
            ProcessListing::from_reply(new_reply.clone(), Some(ProcessSortKey::Memory), &query);
        assert_eq!(listing.ranked_by, ProcessSortKey::Memory);
        assert!(listing.query_applied);
        assert_eq!(
            listing.processes, new_reply,
            "a new host's rows are kept as sent"
        );
    }

    #[test]
    fn process_list_command_sorts_by_the_requested_key() {
        assert!(process_list_command(ProcessSortKey::Cpu).contains("--sort=-pcpu"));
        assert!(process_list_command(ProcessSortKey::Memory).contains("--sort=-pmem"));
    }

    #[test]
    fn query_serde_is_camel_case_and_defaults() {
        let q: ProcessListQuery = serde_json::from_str("{}").unwrap();
        assert_eq!(q, ProcessListQuery::default());
        let q = ProcessListQuery {
            sort_by: ProcessSortKey::Memory,
            filter: Some("node".into()),
        };
        assert_eq!(
            serde_json::to_value(&q).unwrap(),
            serde_json::json!({ "sortBy": "memory", "filter": "node" })
        );
    }

    #[tokio::test]
    async fn exec_manager_memory_query_runs_pmem_ps_and_ranks_by_memory() {
        let mut ps = String::from("  PID USER %CPU %MEM COMMAND\n");
        // A `ps` that ignored `--sort` and printed CPU order: the manager must
        // still rank by memory itself.
        for p in busy_host_with_memory_hog().iter().rev() {
            ps.push_str(&format!(
                "{} {} {} {} {}\n",
                p.pid, p.user, p.cpu_percent, p.memory_percent, p.name
            ));
        }
        let src = Arc::new(FakeExecSource::new(&ps, ProcessCommandOutput::default()));
        let mgr = ExecProcessManager::new(src.clone());
        let query = ProcessListQuery {
            sort_by: ProcessSortKey::Memory,
            filter: None,
        };
        let listing = mgr.list_processes(&query).await.expect("list");
        assert_eq!(listing.ranked_by, ProcessSortKey::Memory);
        assert_eq!(listing.processes.len(), MAX_PROCESSES);
        assert_eq!(listing.processes[0].pid, 4242);
        let cmds = src.commands.lock().unwrap();
        assert_eq!(cmds.len(), 1);
        assert!(cmds[0].contains("--sort=-pmem"), "{}", cmds[0]);
    }

    #[tokio::test]
    async fn exec_manager_filter_never_reaches_the_shell() {
        let src = Arc::new(FakeExecSource::new(
            PS_SAMPLE,
            ProcessCommandOutput::default(),
        ));
        let mgr = ExecProcessManager::new(src.clone());
        let query = ProcessListQuery {
            sort_by: ProcessSortKey::Cpu,
            filter: Some("node; rm -rf /".into()),
        };
        let listing = mgr.list_processes(&query).await.expect("list");
        assert!(listing.processes.is_empty());
        let cmds = src.commands.lock().unwrap();
        assert!(!cmds[0].contains("rm -rf"), "{}", cmds[0]);
        assert!(!cmds[0].contains("node"), "{}", cmds[0]);
    }

    // ── kill failure classification ─────────────────────────────────────

    #[test]
    fn classify_kill_failure_maps_no_such_process_to_not_found() {
        let out = ProcessCommandOutput {
            stdout: String::new(),
            stderr: "kill: (4321): No such process".into(),
            exit_status: Some(1),
        };
        assert_eq!(
            classify_kill_failure(4321, KillSignal::Term, &out),
            ProcessError::NotFound(4321)
        );
    }

    #[test]
    fn classify_kill_failure_maps_not_permitted_to_permission_denied() {
        let out = ProcessCommandOutput {
            stdout: String::new(),
            stderr: "kill: (1): Operation not permitted".into(),
            exit_status: Some(1),
        };
        matches!(
            classify_kill_failure(1, KillSignal::Term, &out),
            ProcessError::PermissionDenied(_)
        )
        .then_some(())
        .expect("not-permitted must map to PermissionDenied");
    }

    #[test]
    fn classify_kill_failure_generic_when_unknown() {
        let out = ProcessCommandOutput {
            stdout: String::new(),
            stderr: "kill: something weird".into(),
            exit_status: Some(2),
        };
        match classify_kill_failure(7, KillSignal::Term, &out) {
            ProcessError::KillFailed { pid, .. } => assert_eq!(pid, 7),
            other => panic!("expected KillFailed, got {other:?}"),
        }
    }

    #[test]
    fn classify_kill_failure_maps_invalid_signal_to_unsupported() {
        for stderr in [
            "sh: kill: USR1: invalid signal specification",
            "kill: unknown signal USR1; valid signals:",
            "kill: bad signal name USR1",
        ] {
            let out = ProcessCommandOutput {
                stdout: String::new(),
                stderr: stderr.into(),
                exit_status: Some(1),
            };
            match classify_kill_failure(9, KillSignal::Usr1, &out) {
                ProcessError::UnsupportedSignal { signal, reason } => {
                    assert_eq!(signal, KillSignal::Usr1);
                    assert!(reason.contains(stderr.trim()), "{reason}");
                }
                other => panic!("expected UnsupportedSignal for {stderr:?}, got {other:?}"),
            }
        }
    }

    #[test]
    fn command_succeeded_rules() {
        assert!(command_succeeded(&ProcessCommandOutput {
            exit_status: Some(0),
            ..Default::default()
        }));
        assert!(!command_succeeded(&ProcessCommandOutput {
            exit_status: Some(1),
            ..Default::default()
        }));
        // No exit status + empty stderr = success; + stderr = failure.
        assert!(command_succeeded(&ProcessCommandOutput {
            exit_status: None,
            stderr: "  ".into(),
            ..Default::default()
        }));
        assert!(!command_succeeded(&ProcessCommandOutput {
            exit_status: None,
            stderr: "boom".into(),
            ..Default::default()
        }));
    }

    // ── ExecProcessManager over a fake source ───────────────────────────

    struct FakeExecSource {
        /// Records the exact commands run, in order.
        commands: Arc<Mutex<Vec<String>>>,
        calls: Arc<AtomicUsize>,
        list_output: String,
        kill_output: ProcessCommandOutput,
        fail_exec: bool,
    }

    impl FakeExecSource {
        fn new(list_output: &str, kill_output: ProcessCommandOutput) -> Self {
            Self {
                commands: Arc::new(Mutex::new(Vec::new())),
                calls: Arc::new(AtomicUsize::new(0)),
                list_output: list_output.to_string(),
                kill_output,
                fail_exec: false,
            }
        }
    }

    #[async_trait::async_trait]
    impl ProcessExecSource for FakeExecSource {
        async fn exec(&self, command: &str) -> Result<ProcessCommandOutput, CoreError> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.commands.lock().unwrap().push(command.to_string());
            if self.fail_exec {
                return Err(CoreError::Other("transport down".into()));
            }
            if command.contains("ps -eo") {
                Ok(ProcessCommandOutput {
                    stdout: self.list_output.clone(),
                    stderr: String::new(),
                    exit_status: Some(0),
                })
            } else {
                Ok(self.kill_output.clone())
            }
        }
    }

    #[tokio::test]
    async fn exec_manager_lists_processes() {
        let src = Arc::new(FakeExecSource::new(
            PS_SAMPLE,
            ProcessCommandOutput::default(),
        ));
        let mgr = ExecProcessManager::new(src.clone());
        let listing = mgr
            .list_processes(&ProcessListQuery::default())
            .await
            .expect("list");
        assert_eq!(listing.ranked_by, ProcessSortKey::Cpu);
        assert_eq!(listing.limit, MAX_PROCESSES as u32);
        let procs = listing.processes;
        assert_eq!(procs.len(), 3);
        assert_eq!(procs[0].name, "firefox");
        // Exactly one exec — never one per process.
        assert_eq!(src.calls.load(Ordering::SeqCst), 1);
        assert!(src.commands.lock().unwrap()[0].contains("ps -eo pid,user,pcpu,pmem,comm"));
    }

    /// A 2-core host where `ps pcpu` (lifetime average) and current use
    /// disagree: the list must rank by current use (#9339).
    const SAMPLED_OUTPUT: &str = "\
@@termihub-proc-sample
cpu  1000 0 0 9000
cpu0 500 0 0 4500
cpu1 500 0 0 4500
700 (idled-daemon) S 1 700 700 0 -1 0 0 0 0 0 100 0 0 0 20 0 1 0 5 0 0
900 (old-build) S 1 900 900 0 -1 0 0 0 0 0 50000 0 0 0 20 0 1 0 5 0 0
@@termihub-proc-sample
cpu  1100 0 0 9100
cpu0 550 0 0 4550
cpu1 550 0 0 4550
700 (idled-daemon) S 1 700 700 0 -1 0 0 0 0 0 190 0 0 0 20 0 1 0 5 0 0
900 (old-build) S 1 900 900 0 -1 0 0 0 0 0 50000 0 0 0 20 0 1 0 5 0 0
@@termihub-ps
  PID USER %CPU %MEM COMMAND
  900 ci   60.0  2.0 old-build
  700 svc   0.4  1.0 idled-daemon
";

    #[tokio::test]
    async fn exec_manager_ranks_by_current_cpu_not_the_ps_average() {
        let src = Arc::new(FakeExecSource::new(
            SAMPLED_OUTPUT,
            ProcessCommandOutput::default(),
        ));
        let mgr = ExecProcessManager::new(src.clone());
        let listing = mgr
            .list_processes(&ProcessListQuery::default())
            .await
            .expect("list");
        assert!(!listing.cpu_is_average);
        assert_eq!(listing.processes[0].name, "idled-daemon");
        assert_eq!(listing.processes[0].cpu_percent, 90.0);
        assert_eq!(listing.processes[1].cpu_percent, 0.0);
        // Still one exec, sampling inside it.
        assert_eq!(src.calls.load(Ordering::SeqCst), 1);
        assert!(src.commands.lock().unwrap()[0].contains("/proc/stat"));
    }

    #[tokio::test]
    async fn exec_manager_marks_a_host_without_proc_as_average() {
        let src = Arc::new(FakeExecSource::new(
            PS_SAMPLE,
            ProcessCommandOutput::default(),
        ));
        let listing = ExecProcessManager::new(src)
            .list_processes(&ProcessListQuery::default())
            .await
            .expect("list");
        assert!(listing.cpu_is_average);
        assert_eq!(listing.processes[0].cpu_percent, 12.5);
    }

    #[test]
    fn listing_without_cpu_is_average_deserializes_as_current() {
        let listing: ProcessListing = serde_json::from_value(serde_json::json!({
            "processes": [], "rankedBy": "cpu", "limit": 50, "queryApplied": true
        }))
        .unwrap();
        assert!(!listing.cpu_is_average);
    }

    #[tokio::test]
    async fn exec_manager_kill_sends_exact_pid_and_signal() {
        let src = Arc::new(FakeExecSource::new(
            "",
            ProcessCommandOutput {
                exit_status: Some(0),
                ..Default::default()
            },
        ));
        let mgr = ExecProcessManager::new(src.clone());
        mgr.kill_process(5555, KillSignal::Kill)
            .await
            .expect("kill");
        let cmds = src.commands.lock().unwrap();
        assert_eq!(cmds.len(), 1);
        assert_eq!(cmds[0], "export LC_ALL=C LANG=C; kill -s KILL 5555");
    }

    #[tokio::test]
    async fn exec_manager_kill_maps_no_such_process() {
        let src = Arc::new(FakeExecSource::new(
            "",
            ProcessCommandOutput {
                stderr: "kill: (5555): No such process".into(),
                exit_status: Some(1),
                ..Default::default()
            },
        ));
        let mgr = ExecProcessManager::new(src);
        let err = mgr.kill_process(5555, KillSignal::Term).await.unwrap_err();
        assert_eq!(err, ProcessError::NotFound(5555));
    }

    #[tokio::test]
    async fn exec_manager_list_transport_error_is_typed() {
        let mut src = FakeExecSource::new("", ProcessCommandOutput::default());
        src.fail_exec = true;
        let mgr = ExecProcessManager::new(Arc::new(src));
        let err = mgr
            .list_processes(&ProcessListQuery::default())
            .await
            .unwrap_err();
        matches!(err, ProcessError::ListFailed(_))
            .then_some(())
            .expect("transport error must be a typed ListFailed");
    }

    #[test]
    fn process_error_serializes_as_ipc_envelope() {
        let json = serde_json::to_string(&ProcessError::NotSupported).unwrap();
        assert!(
            json.contains("\"code\":\"process_not_supported\""),
            "{json}"
        );
        assert!(json.contains("\"message\""));
        assert!(json.contains("\"details\":null"));

        let json = serde_json::to_string(&ProcessError::NotFound(42)).unwrap();
        assert!(json.contains("\"code\":\"process_not_found\""), "{json}");
        // The human message carries the pid.
        assert!(json.contains("42"), "{json}");
    }

    #[test]
    fn unsupported_signal_error_names_the_signal_and_reason() {
        let err = ProcessError::UnsupportedSignal {
            signal: KillSignal::Usr1,
            reason: "Windows can only terminate processes".into(),
        };
        assert_eq!(err.code(), "process_signal_not_supported");
        let msg = err.to_string();
        assert!(msg.contains("SIGUSR1"), "{msg}");
        assert!(
            msg.contains("Windows can only terminate processes"),
            "{msg}"
        );
        let json = serde_json::to_string(&err).unwrap();
        assert!(
            json.contains("\"code\":\"process_signal_not_supported\""),
            "{json}"
        );
    }

    #[tokio::test]
    async fn exec_manager_kill_sends_non_terminating_signal_by_name() {
        let src = Arc::new(FakeExecSource::new(
            "",
            ProcessCommandOutput {
                exit_status: Some(0),
                ..Default::default()
            },
        ));
        let mgr = ExecProcessManager::new(src.clone());
        mgr.kill_process(5555, KillSignal::Cont)
            .await
            .expect("signal");
        let cmds = src.commands.lock().unwrap();
        assert_eq!(cmds[0], "export LC_ALL=C LANG=C; kill -s CONT 5555");
    }

    #[tokio::test]
    async fn exec_manager_kill_maps_invalid_signal_to_unsupported() {
        // A remote whose `kill` does not know the signal name (a stripped-down
        // shell) must surface a clear unsupported-signal error.
        let src = Arc::new(FakeExecSource::new(
            "",
            ProcessCommandOutput {
                stderr: "sh: kill: USR2: invalid signal specification".into(),
                exit_status: Some(1),
                ..Default::default()
            },
        ));
        let mgr = ExecProcessManager::new(src);
        let err = mgr.kill_process(5555, KillSignal::Usr2).await.unwrap_err();
        assert!(
            matches!(
                err,
                ProcessError::UnsupportedSignal {
                    signal: KillSignal::Usr2,
                    ..
                }
            ),
            "{err:?}"
        );
    }

    #[test]
    fn process_error_codes_are_stable() {
        assert_eq!(ProcessError::NotSupported.code(), "process_not_supported");
        assert_eq!(ProcessError::NotFound(1).code(), "process_not_found");
        assert_eq!(
            ProcessError::PermissionDenied("x".into()).code(),
            "process_permission_denied"
        );
        assert_eq!(
            ProcessError::ListFailed("x".into()).code(),
            "process_list_failed"
        );
        assert_eq!(
            ProcessError::KillFailed {
                pid: 1,
                message: "x".into()
            }
            .code(),
            "process_kill_failed"
        );
        assert_eq!(ProcessError::AgentOutdated.code(), "process_agent_outdated");
    }

    /// An agent too old to serve agent-hosted sessions (#3210) crosses the IPC
    /// boundary with its own stable code and a message telling the user to
    /// update the agent — never the generic "not supported" text.
    #[test]
    fn agent_outdated_serializes_with_an_update_the_agent_message() {
        let json = serde_json::to_value(ProcessError::AgentOutdated).unwrap();
        assert_eq!(json["code"], "process_agent_outdated");
        let message = json["message"].as_str().unwrap();
        assert!(message.contains("update the agent"), "{message}");
    }
}
