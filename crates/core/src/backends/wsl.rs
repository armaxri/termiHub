//! WSL (Windows Subsystem for Linux) backend implementing
//! [`ConnectionType`](crate::connection::ConnectionType).
//!
//! Uses `portable-pty` to spawn WSL distributions via `wsl.exe -d <distro>`.
//! This is a Windows-only backend — the entire module is gated with
//! `#[cfg(windows)]` at the module declaration in `backends/mod.rs`.

use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use tracing::{debug, info, warn};

use super::cwd_follow_thread::{CwdFollowThread, CwdProbe};
use super::wsl_cwd::{probe_args, WslShellTracker};
use super::wsl_distro::{check_distribution, not_found_notice, NotFoundScan};
use super::wsl_exec::{
    can_plan_in_distribution, distro_sh_args, parse_readlink_targets, plan_upload_args,
    readlink_targets_args, replace_args, wsl_upload_plan, CREATE_NO_WINDOW, READLINK_BATCH,
};
use super::wsl_exit::{run_exit_watcher, status_code, WslExit};
use super::wsl_init_script::{
    choose_delivery, distro_create_args, init_script_contents, source_line, InitDelivery,
};
use super::wsl_schema;
use super::wsl_shell_ready::{wait_for_shell_ready, ReadyTimings};
use super::wsl_start_dir::{
    classify_dir_check, dir_check_args, plan_start_dir, start_dir_kind, StartDirKind,
    StartDirState, StartPlan,
};
use super::wsl_user::{
    check_user, classify_user_check, configured_user, user_check_args, with_user, UserCheck,
};
use crate::config::WslConfig;
use crate::connection::{
    Capabilities, ConnectionType, DirectoryFallback, OutputReceiver, OutputSender, SettingsSchema,
};
use crate::errors::{CoreError, FileError, SessionError};
use crate::files::{FileBrowser, FileEntry};
use crate::monitoring::{
    ExecMonitoringProvider, ExecProcessManager, MonitoringProvider, ProcStatsSource,
    ProcessCommandOutput, ProcessExecSource, ProcessManager, MONITORING_COMMAND,
};
use crate::session::shell::{
    list_wsl_distros, osc7_setup_command, shell_to_command, WslDistroList,
};
use crate::session::shell_start::missing_directory_notice;

use crate::output::early::EarlyOutput;
use tokio_util::sync::CancellationToken;

/// WSL backend using portable-pty, implementing [`ConnectionType`].
///
/// # Lifecycle
///
/// 1. Create with [`Wsl::new()`] (disconnected state).
/// 2. Call [`connect()`](ConnectionType::connect) with settings JSON
///    containing at least a `distribution` field.
/// 3. Use [`write()`](ConnectionType::write),
///    [`resize()`](ConnectionType::resize),
///    [`subscribe_output()`](ConnectionType::subscribe_output) for I/O.
/// 4. Call [`disconnect()`](ConnectionType::disconnect) to clean up.
pub struct Wsl {
    /// State is `None` when disconnected, `Some` when connected.
    state: Option<ConnectedState>,
    /// The output sender is stored so `subscribe_output()` can replace
    /// the channel. The reader thread also holds a reference and picks up
    /// the replacement on its next iteration.
    output_tx: Arc<Mutex<Option<OutputSender>>>,
    /// Holds the output produced between `connect` and the first
    /// `subscribe_output()`, so it reaches that subscriber (#4719).
    early_output: EarlyOutput,
    /// File browser provider, created on connect.
    file_browser_provider: Option<Arc<WslFileBrowser>>,
    /// System-monitoring provider, created on connect (#3182). Reads `/proc`
    /// inside the distribution via `wsl.exe -d <distro>` through the shared
    /// exec-based provider.
    /// Shared (`Arc`) so [`monitoring_handle`](ConnectionType::monitoring_handle)
    /// can hand it out — the agent's session daemon runs it (#3871).
    monitoring_provider: Option<Arc<ExecMonitoringProvider>>,
    /// Process manager (list / kill via `wsl.exe -d <distro>`), created on
    /// connect.
    process_manager: Option<Arc<ExecProcessManager>>,
}

/// Internal state of an active WSL connection.
struct ConnectedState {
    master: Arc<Mutex<Box<dyn MasterPty + Send>>>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    alive: Arc<AtomicBool>,
    /// Kills `wsl.exe`; split off the child (`clone_killer`), which the
    /// child-exit watcher owns while it blocks in `wait` (#5796).
    killer: Arc<Mutex<Box<dyn portable_pty::ChildKiller + Send + Sync>>>,
    /// The shell's exit status once it ended on its own (#5796).
    exit: Arc<WslExit>,
    /// The starting directory that was missing and where the shell started
    /// instead (#7000); `None` when it started where it was asked to.
    directory_fallback: Option<DirectoryFallback>,
    /// Set to `true` by a graceful [`disconnect()`](ConnectionType::disconnect)
    /// before the state is dropped, so the [`Drop`] guard below becomes a no-op.
    /// The graceful path and the guard must never both kill the child.
    disconnected: bool,
}

impl Drop for ConnectedState {
    /// Best-effort synchronous teardown: guarantees the `wsl.exe`
    /// child process is killed even when the connected state is dropped WITHOUT a
    /// graceful [`disconnect()`](ConnectionType::disconnect) — a panic between
    /// spawn and store, an early `?` return, or a manager that forgets.
    ///
    /// Killing the child is a synchronous operation (`portable_pty::Child::kill`),
    /// so it is safe to do directly in `Drop`: no runtime is required, nothing is
    /// awaited, and nothing blocks — which is mandatory because `Drop` can run on
    /// a tokio worker thread where a `block_on` would panic or deadlock. The kill
    /// error is swallowed, so this can never panic. This mirrors the local-shell
    /// backend's guard.
    ///
    /// When [`disconnect()`](ConnectionType::disconnect) already ran it set
    /// `disconnected = true` and this is a no-op, so the graceful path and this
    /// guard never both kill the child.
    fn drop(&mut self) {
        if self.disconnected {
            return;
        }
        self.alive.store(false, Ordering::SeqCst);
        self.exit.mark_deliberate();
        if let Ok(mut killer) = self.killer.lock() {
            let _ = killer.kill();
        }
    }
}

/// Detect the Windows UNC prefix for accessing a WSL distribution's filesystem.
///
/// Windows 11 (Build 22000+) introduced `\\wsl.localhost\<distro>` as the
/// preferred and more reliable path. Older systems use the legacy `\\wsl$\<distro>`
/// path. This function probes which prefix is currently accessible and returns
/// the best available option.
fn wsl_unc_prefix(distribution: &str) -> String {
    let localhost = format!("\\\\wsl.localhost\\{}", distribution);
    if std::fs::metadata(format!("{}\\", localhost)).is_ok() {
        localhost
    } else {
        format!("\\\\wsl$\\{}", distribution)
    }
}

/// File browser for WSL distributions via Windows UNC paths.
///
/// Accesses the WSL filesystem through Windows' built-in UNC path support.
/// On Windows 11 (Build 22000+) the preferred path is `\\wsl.localhost\<distro>\`;
/// older systems fall back to the legacy `\\wsl$\<distro>\` path.
/// All paths presented to the user are Linux-style (e.g., `/home/user`);
/// UNC path translation is handled internally.
pub(crate) struct WslFileBrowser {
    /// Windows UNC prefix, e.g. `\\wsl.localhost\Ubuntu` or `\\wsl$\Ubuntu`.
    /// Detected at construction via [`wsl_unc_prefix`].
    unc_prefix: String,
    /// Distribution name, used to read symlink targets inside the distro
    /// (see [`resolve_symlink_targets`]).
    distribution: String,
}

impl WslFileBrowser {
    #[cfg(all(windows, test))]
    pub(crate) fn new(distribution: String) -> Self {
        let unc_prefix = wsl_unc_prefix(&distribution);
        Self {
            unc_prefix,
            distribution,
        }
    }

    /// Test-only constructor that bypasses UNC prefix detection.
    #[cfg(test)]
    pub(crate) fn new_with_prefix(distribution: String, unc_prefix: String) -> Self {
        Self {
            unc_prefix,
            distribution,
        }
    }

    /// Convert a Linux path to a Windows UNC path for the WSL distribution.
    ///
    /// `/home/user` → `\\wsl.localhost\Ubuntu\home\user`  (Windows 11+)
    /// `/home/user` → `\\wsl$\Ubuntu\home\user`           (legacy)
    fn to_unc_path(&self, linux_path: &str) -> String {
        let win_path = linux_path.replace('/', "\\");
        format!("{}{}", self.unc_prefix, win_path)
    }

    /// Build a Linux path from a parent directory and file name.
    ///
    /// Ensures a single `/` separator between parent and name.
    fn join_linux_path(parent: &str, name: &str) -> String {
        if parent.ends_with('/') {
            format!("{parent}{name}")
        } else {
            format!("{parent}/{name}")
        }
    }
}

/// Map `std::io::Error` to `FileError` based on error kind.
///
/// Every other kind keeps its [`std::io::ErrorKind`] (a full disk, a name
/// that is taken) so the failure gets its typed code (#6592).
fn map_io_error(e: std::io::Error, path: &str) -> FileError {
    FileError::from_io_at(e, path)
}

/// Derive `(is_symlink, symlink_target)` for a UNC path.
///
/// `symlink_metadata` does not follow the link, so it reveals whether the path
/// itself is a symbolic link (a WSL symlink surfaces as a reparse point over
/// the UNC mount); `read_link` then reads the target best-effort. Any failure
/// degrades to `(false, None)` / `None` so a broken or unreadable link still
/// lists (#1523).
fn read_symlink_unc(unc_path: &str) -> (bool, Option<String>) {
    let is_symlink = std::fs::symlink_metadata(unc_path)
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false);
    if is_symlink {
        let target = std::fs::read_link(unc_path)
            .ok()
            .map(|t| t.to_string_lossy().into_owned());
        (true, target)
    } else {
        (false, None)
    }
}

/// Fill in the target of every symlink entry the UNC share could not read.
///
/// Windows sees a WSL symlink over `\\wsl$` as a reparse point it can flag but
/// not resolve (`read_link` fails), so the target is read **inside the
/// distribution** instead: one `wsl.exe --exec sh` per [`READLINK_BATCH`] links,
/// running `readlink` on their Linux paths (#1523, #4008). Best-effort — a
/// failed spawn leaves the targets `None`, and the listing still succeeds.
fn resolve_symlink_targets(distribution: &str, entries: &mut [FileEntry]) {
    use std::os::windows::process::CommandExt;

    if distribution.is_empty() {
        return;
    }
    let pending: Vec<usize> = entries
        .iter()
        .enumerate()
        .filter(|(_, e)| e.is_symlink && e.symlink_target.is_none())
        .map(|(i, _)| i)
        .collect();
    for batch in pending.chunks(READLINK_BATCH) {
        let paths: Vec<&str> = batch.iter().map(|&i| entries[i].path.as_str()).collect();
        let output = std::process::Command::new("wsl.exe")
            .args(readlink_targets_args(distribution, &paths))
            .stdin(std::process::Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        match output {
            Ok(out) => {
                let targets = parse_readlink_targets(&out.stdout, batch.len());
                for (&i, target) in batch.iter().zip(targets) {
                    entries[i].symlink_target = target;
                }
            }
            Err(e) => debug!("WSL symlink targets not read via wsl.exe: {e}"),
        }
    }
}

/// Build a `FileEntry` from filesystem metadata.
///
/// `unc_path` is the Windows UNC path backing this entry; it is used to detect
/// symlink status and read the link target (the `metadata` argument follows the
/// link, so it cannot report link status on its own).
fn entry_from_metadata(
    name: String,
    path: String,
    metadata: &std::fs::Metadata,
    unc_path: &str,
) -> FileEntry {
    use crate::files::utils::chrono_from_epoch;

    let modified = metadata
        .modified()
        .ok()
        .and_then(|t| {
            t.duration_since(std::time::UNIX_EPOCH)
                .ok()
                .map(|d| chrono_from_epoch(d.as_secs()))
        })
        .unwrap_or_default();

    let (is_symlink, symlink_target) = read_symlink_unc(unc_path);

    FileEntry {
        name,
        path,
        is_directory: metadata.is_dir(),
        size: metadata.len(),
        modified,
        // Unix permissions are not available via UNC paths on Windows.
        permissions: None,
        // No permission info over UNC → writability is unknown.
        writable: None,
        is_symlink,
        symlink_target,
        hidden: false,
        // The callers pass an already lossily decoded name (#7735).
        undecodable_name: false,
        raw_path: None,
        owner: None,
    }
}

#[async_trait::async_trait]
impl FileBrowser for WslFileBrowser {
    async fn list_dir(&self, path: &str) -> Result<Vec<FileEntry>, FileError> {
        let unc_path = self.to_unc_path(path);
        let linux_parent = path.to_string();
        let distribution = self.distribution.clone();
        tokio::task::spawn_blocking(move || {
            let entries =
                std::fs::read_dir(&unc_path).map_err(|e| map_io_error(e, &linux_parent))?;

            let mut result = Vec::new();
            for entry in entries {
                let entry = entry.map_err(|e| map_io_error(e, &linux_parent))?;
                let name = entry.file_name().to_string_lossy().to_string();

                if name == "." || name == ".." {
                    continue;
                }

                let metadata = entry
                    .metadata()
                    .map_err(|e| map_io_error(e, &linux_parent))?;
                let full_path = WslFileBrowser::join_linux_path(&linux_parent, &name);
                let entry_unc = entry.path();
                let entry_unc = entry_unc.to_string_lossy();
                result.push(entry_from_metadata(name, full_path, &metadata, &entry_unc));
            }
            resolve_symlink_targets(&distribution, &mut result);

            result.sort_by(|a, b| {
                b.is_directory
                    .cmp(&a.is_directory)
                    .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            });

            Ok(result)
        })
        .await
        .map_err(|e| FileError::OperationFailed(e.to_string()))?
    }

    async fn read_file(&self, path: &str) -> Result<Vec<u8>, FileError> {
        let unc_path = self.to_unc_path(path);
        let linux_path = path.to_string();
        tokio::task::spawn_blocking(move || {
            std::fs::read(&unc_path).map_err(|e| map_io_error(e, &linux_path))
        })
        .await
        .map_err(|e| FileError::OperationFailed(e.to_string()))?
    }

    async fn write_file(&self, path: &str, data: &[u8]) -> Result<(), FileError> {
        let unc_path = self.to_unc_path(path);
        let linux_path = path.to_string();
        let data = data.to_vec();
        tokio::task::spawn_blocking(move || {
            // Through a partial renamed over the file (#7725); a share that
            // refuses either is written in place, as before.
            crate::files::write_replacing_sync(std::path::Path::new(&unc_path), &data)
                .map(drop)
                .map_err(|e| map_io_error(e, &linux_path))
        })
        .await
        .map_err(|e| FileError::OperationFailed(e.to_string()))?
    }

    async fn delete(&self, path: &str) -> Result<(), FileError> {
        let unc_path = self.to_unc_path(path);
        let linux_path = path.to_string();
        tokio::task::spawn_blocking(move || {
            let metadata =
                std::fs::metadata(&unc_path).map_err(|e| map_io_error(e, &linux_path))?;
            if metadata.is_dir() {
                std::fs::remove_dir_all(&unc_path).map_err(|e| map_io_error(e, &linux_path))
            } else {
                std::fs::remove_file(&unc_path).map_err(|e| map_io_error(e, &linux_path))
            }
        })
        .await
        .map_err(|e| FileError::OperationFailed(e.to_string()))?
    }

    async fn rename(&self, from: &str, to: &str) -> Result<(), FileError> {
        let unc_from = self.to_unc_path(from);
        let unc_to = self.to_unc_path(to);
        let linux_from = from.to_string();
        tokio::task::spawn_blocking(move || {
            std::fs::rename(&unc_from, &unc_to).map_err(|e| map_io_error(e, &linux_from))
        })
        .await
        .map_err(|e| FileError::OperationFailed(e.to_string()))?
    }

    async fn stat(&self, path: &str) -> Result<FileEntry, FileError> {
        let unc_path = self.to_unc_path(path);
        let linux_path = path.to_string();
        let distribution = self.distribution.clone();
        tokio::task::spawn_blocking(move || {
            let metadata =
                std::fs::metadata(&unc_path).map_err(|e| map_io_error(e, &linux_path))?;
            let name = std::path::Path::new(&linux_path)
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| linux_path.clone());
            let mut entry = entry_from_metadata(name, linux_path, &metadata, &unc_path);
            resolve_symlink_targets(&distribution, std::slice::from_mut(&mut entry));
            Ok(entry)
        })
        .await
        .map_err(|e| FileError::OperationFailed(e.to_string()))?
    }

    async fn mkdir(&self, path: &str) -> Result<(), FileError> {
        let unc_path = self.to_unc_path(path);
        let linux_path = path.to_string();
        tokio::task::spawn_blocking(move || {
            std::fs::create_dir_all(&unc_path).map_err(|e| map_io_error(e, &linux_path))
        })
        .await
        .map_err(|e| FileError::OperationFailed(e.to_string()))?
    }

    /// WSL is browsed through the Windows `\\wsl$` UNC path, which has no faithful
    /// Unix-mode setter, so chmod is not supported here.
    async fn set_permissions(&self, _path: &str, _mode: u32) -> Result<(), FileError> {
        Err(FileError::NotSupported)
    }

    /// The `\\wsl$` UNC path has no faithful Unix owner setter, so chown is
    /// unsupported here.
    async fn set_owner(
        &self,
        _path: &str,
        _uid: Option<u32>,
        _gid: Option<u32>,
    ) -> Result<(), FileError> {
        Err(FileError::NotSupported)
    }

    /// The `\\wsl$` UNC path cannot faithfully create a Unix symlink, so it is
    /// unsupported here.
    async fn create_symlink(&self, _target: &str, _link_path: &str) -> Result<(), FileError> {
        Err(FileError::NotSupported)
    }

    /// Same-backend copy is not exposed for the `\\wsl$` UNC path.
    async fn copy(&self, _src: &str, _dest: &str) -> Result<(), FileError> {
        Err(FileError::NotSupported)
    }

    fn ranged(&self) -> Option<&dyn crate::files::RangedFileAccess> {
        Some(self)
    }
}

/// Offset-addressed access through the `\\wsl$` UNC share (#3587): what an
/// agent-hosted WSL session's queued transfer reads and writes through.
#[async_trait::async_trait]
impl crate::files::RangedFileAccess for WslFileBrowser {
    async fn read_range(&self, path: &str, offset: u64, len: u32) -> Result<Vec<u8>, FileError> {
        let unc_path = self.to_unc_path(path);
        crate::files::ranged::fs_read_range(unc_path.into(), path.to_string(), offset, len).await
    }

    async fn write_range(&self, path: &str, offset: u64, data: &[u8]) -> Result<(), FileError> {
        let unc_path = self.to_unc_path(path);
        crate::files::ranged::fs_write_range(
            unc_path.into(),
            path.to_string(),
            offset,
            data.to_vec(),
        )
        .await
    }

    /// Shorten a regular file through the UNC share (#5736).
    async fn shorten(&self, path: &str, len: u64) -> Result<u64, FileError> {
        let unc_path = self.to_unc_path(path);
        crate::files::ranged::fs_shorten(unc_path.into(), path.to_string(), len).await
    }

    /// How an upload into an agent-hosted WSL session writes `dest` (#7375).
    ///
    /// Decided **inside the distribution** (`wsl.exe --exec sh`) with the
    /// plan a container runs: the `\\wsl$` share reports no hard-link count,
    /// so from Windows a file with a second name cannot be told apart.
    /// Staged when `dest` is missing or a plain file with one name and its
    /// folder takes the partial; in place otherwise. Never fails: when the
    /// distribution cannot answer, the upload writes in place, and a `dest`
    /// the share does not show as missing counts as existing.
    async fn replace_plan(
        &self,
        dest: &str,
        partial: &str,
    ) -> Result<crate::files::ReplacePlan, FileError> {
        let distribution = self.distribution.clone();
        let (dest, partial) = (dest.to_string(), partial.to_string());
        let unc_dest = self.to_unc_path(&dest);
        let plan = tokio::task::spawn_blocking(move || {
            let output = can_plan_in_distribution(&distribution, &dest, &partial)
                .then(|| run_in_distribution(&plan_upload_args(&distribution, &dest, &partial)))
                .and_then(|out| {
                    out.inspect_err(|e| debug!("WSL upload not planned in the distribution: {e}"))
                        .ok()
                });
            wsl_upload_plan(output.as_deref(), || {
                match std::fs::symlink_metadata(&unc_dest) {
                    Ok(_) => Some(true),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some(false),
                    Err(_) => None,
                }
            })
        })
        .await;
        Ok(plan.unwrap_or(crate::files::ReplacePlan::InPlace { existed: true }))
    }

    /// Move the finished partial over `dest` with `mv -f` inside the
    /// distribution (#7375), keeping the mode and, where allowed, the owner
    /// of the file it replaces. A `dest` that has become a symbolic link, a
    /// directory, a special file or a file with another hard link is refused
    /// with [`FileError::NotSupported`]. On any error `dest` is unchanged.
    async fn replace_file(&self, partial: &str, dest: &str) -> Result<(), FileError> {
        if !can_plan_in_distribution(&self.distribution, dest, partial) {
            return Err(FileError::NotSupported);
        }
        let args = replace_args(&self.distribution, partial, dest);
        let out = tokio::task::spawn_blocking(move || run_in_distribution(&args))
            .await
            .map_err(|e| FileError::OperationFailed(e.to_string()))??;
        crate::files::replace_sh::parse_replace_outcome(&out)
    }
}

/// Run a helper `wsl.exe` with `args` (no console window) and answer its
/// stdout; a spawn failure or an unclean exit is an error carrying stderr.
/// Blocking.
fn run_in_distribution(args: &[String]) -> Result<String, FileError> {
    let out = crate::util::no_window::no_window_command("wsl.exe")
        .args(args)
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| FileError::OperationFailed(format!("wsl.exe could not start: {e}")))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(FileError::OperationFailed(format!(
            "wsl.exe exited with {}: {}",
            out.status,
            String::from_utf8_lossy(&out.stderr).trim()
        )))
    }
}

/// Convert a Windows absolute path to its WSL `/mnt/` equivalent.
///
/// `C:\Users\foo\bar.sh` → `/mnt/c/Users/foo/bar.sh`
///
/// Returns `None` if the path does not start with a drive-letter prefix.
/// Used to build `/mnt/` paths for WSL env-var values that reference Windows files.
// This whole module is `#[cfg(all(feature = "wsl", windows))]`, and the helper is
// exercised only by the unit tests below, so it has no non-test caller in the
// Windows lib build.
#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "only the unit tests below call it; kept for WSL /mnt/ mapping"
    )
)]
pub(crate) fn windows_path_to_wsl_path(win_path: &str) -> Option<String> {
    use std::path::{Component, Path};

    let mut components = Path::new(win_path).components();
    let drive_prefix = match components.next()? {
        Component::Prefix(p) => p.as_os_str().to_string_lossy().to_string(),
        _ => return None,
    };
    let drive = drive_prefix.trim_end_matches(':').to_ascii_lowercase();
    if drive.len() != 1
        || !drive
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic())
    {
        return None;
    }
    // Consume the root separator (`\`) that follows the drive prefix.
    if let Some(Component::RootDir) = components.clone().next() {
        components.next();
    }
    let rest: std::path::PathBuf = components.collect();
    let rest_str = rest.to_string_lossy().replace('\\', "/");
    if rest_str.is_empty() {
        Some(format!("/mnt/{drive}"))
    } else {
        Some(format!("/mnt/{drive}/{rest_str}"))
    }
}

/// How long the starting-directory check may take (#7000). A cold WSL 2 VM
/// boots inside it; past this the directory is passed on unchecked.
const START_DIR_CHECK_TIMEOUT: Duration = Duration::from_secs(20);

/// Whether the starting directory `dir` exists for `distribution` (#7000):
/// checked inside the distribution for a Linux path, on the Windows side for
/// a Windows path. Blocking: it may run `wsl.exe`. A Linux path is checked
/// as `user` (`~` is that user's home, #9507).
fn check_start_dir(distribution: &str, user: Option<&str>, dir: &str) -> StartDirState {
    match start_dir_kind(dir) {
        StartDirKind::Linux => {
            match crate::util::no_window::no_window_command("wsl.exe")
                .args(with_user(dir_check_args(distribution, dir), user))
                .stdin(std::process::Stdio::null())
                .output()
            {
                Ok(out) => classify_dir_check(out.status.code(), &out.stdout),
                Err(_) => StartDirState::Unknown,
            }
        }
        StartDirKind::Windows => match std::fs::metadata(dir) {
            Ok(meta) if meta.is_dir() => StartDirState::Present,
            Ok(_) => StartDirState::Missing { home: None },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                StartDirState::Missing { home: None }
            }
            Err(_) => StartDirState::Unknown,
        },
        StartDirKind::Other => StartDirState::Unknown,
    }
}

/// Plan the `--cd` of a WSL shell (#7000), running the check off the async
/// runtime and within [`START_DIR_CHECK_TIMEOUT`]. A check that fails or
/// times out passes the directory on unchanged.
async fn plan_wsl_start_dir(
    distribution: &str,
    user: Option<&str>,
    dir: Option<&str>,
) -> StartPlan {
    let unchecked = plan_start_dir(dir, |_| StartDirState::Unknown);
    let distribution = distribution.to_string();
    let user = user.map(String::from);
    let dir = dir.map(String::from);
    let task = tokio::task::spawn_blocking(move || {
        plan_start_dir(dir.as_deref(), |d| {
            check_start_dir(&distribution, user.as_deref(), d)
        })
    });
    match tokio::time::timeout(START_DIR_CHECK_TIMEOUT, task).await {
        Ok(Ok(plan)) => plan,
        _ => {
            warn!("could not check the WSL starting directory; passing it on");
            unchecked
        }
    }
}

/// Whether `user` exists in `distribution` (#9507), asked off the async
/// runtime and within [`START_DIR_CHECK_TIMEOUT`]. A check that fails or
/// times out is [`UserCheck::Unknown`] and never blocks the spawn.
async fn wsl_user_check(distribution: &str, user: &str) -> UserCheck {
    let args = user_check_args(distribution, user);
    let task = tokio::task::spawn_blocking(move || {
        crate::util::no_window::no_window_command("wsl.exe")
            .args(args)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .ok()
            .and_then(|status| status.code())
    });
    match tokio::time::timeout(START_DIR_CHECK_TIMEOUT, task).await {
        Ok(Ok(exit)) => classify_user_check(exit),
        _ => {
            warn!("could not check the WSL user; passing it on");
            UserCheck::Unknown
        }
    }
}

/// The directory fallback a WSL shell with `settings` gets on this host
/// (#7008), worked out the same way [`Wsl`]'s `connect` does (#7000).
///
/// For an agent: the shell itself runs in a session daemon, so the agent
/// reports the fallback in its `connection.create` result by checking the
/// same settings on the same host right after the shell started, as it does
/// for a local shell. `None` for settings without a distribution, without a
/// directory, or when the check could not tell.
pub async fn wsl_directory_fallback(settings: &serde_json::Value) -> Option<DirectoryFallback> {
    let config = parse_wsl_config(settings).ok()?;
    plan_wsl_start_dir(
        &config.distribution,
        config.user.as_deref(),
        config.starting_directory.as_deref(),
    )
    .await
    .fallback
}

/// Parse the connection settings into a [`WslConfig`].
///
/// `distribution` is required. The PTY size is read from the `cols`/`rows` the
/// frontend fitted (80x24 when absent or invalid) so the shell starts at the
/// right width (#4102).
fn parse_wsl_config(settings: &serde_json::Value) -> Result<WslConfig, SessionError> {
    let distribution = settings
        .get("distribution")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            SessionError::InvalidConfig("Missing required field: distribution".to_string())
        })?
        .to_string();
    let opt_str = |key: &str| -> Option<String> {
        settings
            .get(key)
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(String::from)
    };
    let (cols, rows) = crate::config::terminal_size_from_settings(settings);
    Ok(WslConfig {
        distribution,
        user: configured_user(settings.get("user").and_then(|v| v.as_str())),
        starting_directory: opt_str("startingDirectory"),
        initial_command: opt_str("initialCommand"),
        cols,
        rows,
        env: parse_wsl_env(settings),
    })
}

/// Parse the `env` key/value list from connection settings into a map of
/// environment variables to apply to the WSL distribution.
///
/// Each entry is an object with `key`/`value` string fields (the shape produced
/// by the `KeyValueList` form widget). Entries missing either field, or with an
/// invalid name, are skipped (#6995) — so `WSLENV` never lists an empty name or
/// one with `:` or `/`. On a duplicate key the last entry wins. Returns an
/// empty map when the field is absent or not an array.
fn parse_wsl_env(settings: &serde_json::Value) -> std::collections::HashMap<String, String> {
    super::env_list::parse_env_list(settings, "env", "WSL")
}

/// Build the `WSLENV` value that shares the given variable names across the
/// Win32↔WSL boundary.
///
/// `wsl.exe` inherits the launching process's Win32 environment, but a variable
/// only crosses into the Linux side if its name is listed in `WSLENV`. Names are
/// joined with `:` and appended to any pre-existing `WSLENV` (passed as
/// `existing`) so a caller-provided `WSLENV` is preserved. No per-variable flag
/// is used, so the values cross verbatim (no `/p` path translation) — correct
/// for arbitrary string values. `names` is assumed pre-sorted for determinism.
fn build_wslenv(existing: Option<&str>, names: &[String]) -> String {
    let joined = names.join(":");
    match existing.map(str::trim).filter(|s| !s.is_empty()) {
        Some(existing) => format!("{existing}:{joined}"),
        None => joined,
    }
}

// ---------------------------------------------------------------------------
// Silent setup task
// ---------------------------------------------------------------------------

/// Generate a per-session Linux path for the transient WSL setup script:
/// `/tmp/.termihub_init-<uuid-v4>`.
///
/// # Why a fresh UUID per session
///
/// A fixed, world-readable path like `/tmp/.termihub_init` is a classic
/// symlink/pre-creation race: another local user or process inside the distro
/// can pre-create or symlink the path to redirect the write or read the init
/// content, and two concurrent WSL sessions writing the same file clobber each
/// other. A fresh v4 UUID makes the name unpredictable, which defeats both the
/// pre-creation/symlink race and the concurrent-session clobber. It mirrors the
/// `/tmp/termihub-<uuid>` pattern already used by the SSH sftp elevated-write
/// path. The name is entirely tool-generated, so no user or remote text ever
/// forms the path.
fn init_script_linux_path() -> String {
    format!("/tmp/.termihub_init-{}", uuid::Uuid::new_v4())
}

/// Wait for `needle` to appear in the stream from `rx`, up to `timeout`.
/// Returns `true` if found, `false` on timeout or closed channel.
#[cfg(test)]
async fn wait_for_bytes(
    rx: &mut tokio::sync::mpsc::Receiver<Vec<u8>>,
    needle: &[u8],
    timeout: Duration,
) -> bool {
    let mut buf: Vec<u8> = Vec::new();
    let result = tokio::time::timeout(timeout, async {
        while let Some(chunk) = rx.recv().await {
            buf.extend_from_slice(&chunk);
            if buf.windows(needle.len()).any(|w| w == needle) {
                return true;
            }
            // Keep a rolling tail — two needle-lengths avoids unbounded growth
            // while still catching needles that span chunk boundaries.
            let keep = (needle.len() * 2).max(256);
            if buf.len() > keep {
                let drain = buf.len() - keep;
                buf.drain(..drain);
            }
        }
        false
    })
    .await;
    result.unwrap_or(false)
}

/// Write raw bytes to the PTY writer, flushing immediately.
///
/// A failed write silently loses user input, so surface the error via a warning
/// rather than discarding it — the write stays best-effort (non-fatal).
fn pty_write(writer: &Arc<Mutex<Box<dyn Write + Send>>>, data: &[u8]) {
    if let Ok(mut w) = writer.lock() {
        if let Err(e) = write_and_flush(&mut *w, data) {
            warn!(error = %e, "WSL PTY write failed; terminal input may be lost");
        }
    }
}

/// Write all bytes and flush, returning the first error encountered.
///
/// Split out from [`pty_write`] so the failure path is unit-testable without a
/// real PTY.
fn write_and_flush(w: &mut dyn Write, data: &[u8]) -> std::io::Result<()> {
    w.write_all(data)?;
    w.flush()
}

/// Upper bound on the distro-side init-script create. On expiry the child is
/// killed and the setup falls back (see [`choose_delivery`]).
const DISTRO_CREATE_TIMEOUT: Duration = Duration::from_secs(5);

/// Create the init script **inside the distribution** with mode `0600` (#2837).
///
/// Runs [`CREATE_INIT_SCRIPT_SH`](super::wsl_init_script::CREATE_INIT_SCRIPT_SH)
/// via `wsl.exe --exec sh -c …` (no login-shell re-parsing) with the script
/// content on stdin — never on a command line. The program sets `umask 077`,
/// rejects any pre-existing entry or symlink, and creates the file with
/// `noclobber` (O_EXCL). All of that logic is pure and unit-tested in
/// [`super::wsl_init_script`]; this function is only the process I/O.
fn create_init_script_in_distro(
    distribution: &str,
    user: Option<&str>,
    path: &str,
    contents: &[u8],
) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};

    let args = distro_create_args(distribution, path)
        .ok_or_else(|| "refusing unsafe init-script path or distribution".to_string())?;
    // Created as the shell's user, so its 0600 file is readable to the shell.
    let args = with_user(args, user);
    let mut child = Command::new("wsl.exe")
        .args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("spawn wsl.exe: {e}"))?;

    // Write the content, then drop stdin so `cat` sees EOF. A rejected create
    // exits without reading, so a write error here is reported via the exit
    // status below rather than returned early (the child must still be reaped).
    let write_result = match child.stdin.take() {
        Some(mut stdin) => stdin.write_all(contents).map_err(|e| e.to_string()),
        None => Err("wsl.exe stdin unavailable".to_string()),
    };

    let deadline = std::time::Instant::now() + DISTRO_CREATE_TIMEOUT;
    let status = loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) => break status,
            None if std::time::Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("timed out creating init script in distro".to_string());
            }
            None => std::thread::sleep(Duration::from_millis(25)),
        }
    };
    if !status.success() {
        return Err(format!("distro-side create exited with {status}"));
    }
    write_result
}

/// Legacy Windows-side write over the UNC path, used only when the
/// distro-side `0600` create fails.
///
/// `create_new` (CREATE_NEW / O_EXCL semantics) makes the open fail if the path
/// already exists, so a pre-created file or symlink is rejected rather than
/// followed/clobbered. The 9p mount cannot carry a unix mode from Windows, so
/// the file gets the default mode — hence this is only the fallback.
fn write_init_script_unc(unc_script_path: &str, contents: &[u8]) -> Result<(), String> {
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(unc_script_path)
        .map_err(|e| e.to_string())?;
    file.write_all(contents).map_err(|e| e.to_string())?;
    file.flush().map_err(|e| e.to_string())
}

/// Async task that injects the WSL OSC 7 CWD hook after the shell is ready.
///
/// # Why temp file instead of stdin injection
///
/// Writing the setup command directly to the PTY stdin has two show-stopping
/// problems:
///
/// 1. The PTY line discipline echoes every byte written to the master before
///    the shell executes it, so the raw command is always visible.
/// 2. ZSH ZLE re-displays input characters through its own write path even
///    when kernel echo is off (`stty -echo`), so the command stays visible
///    in zsh regardless of terminal echo settings.
///
/// Sourcing a file sidesteps both issues: the `source` line is the only
/// thing that appears, and the file contents are read and executed entirely
/// out of band — ZLE never sees them. The script itself prints a visible
/// notice so the user knows what termiHub is doing.
///
/// # Protocol
///
/// 1. Wait for the shell to be ready ([`wait_for_shell_ready`]): an OSC 7 /
///    OSC 133 prompt marker, or 500 ms of quiet after visible output (zsh /
///    other shells), or a still-streaming shell at the 5 s deadline. Never
///    while the distro's first-launch user setup (`Enter new UNIX username:`)
///    or another input prompt is waiting, and never blind before any output
///    (#4057); those wait up to 10 min for a shell prompt, then skip.
///
/// 2. Create the setup script at a per-session path (see
///    [`init_script_linux_path`]) **inside the distribution** with mode `0600`
///    (#2837, [`create_init_script_in_distro`]). The shell is already up at
///    this point, so the short-lived second `wsl.exe` does not race WSL
///    initialization (the `Wsl/Service/E_UNEXPECTED` case). If that fails,
///    fall back to the Windows-side UNC `create_new` write
///    ([`write_init_script_unc`]), which keeps the unpredictable name + O_EXCL
///    but cannot set a unix mode.
///
/// 3. Inject `source <init-path> 2>/dev/null` into the PTY. The
///    `source` line is echoed/displayed (unavoidable), and the script's own
///    `echo` message appears on the next line before the prompt returns.
///    The script removes itself with a trailing `rm -f`.
///
/// If neither file can be created, fall back to direct injection — the setup
/// command will be visible, but CWD tracking still works.
async fn wsl_setup(
    mut tap_rx: tokio::sync::mpsc::Receiver<Vec<u8>>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    setup_cmd: &'static str,
    distribution: String,
    user: Option<String>,
    unc_prefix: String,
) {
    // Phase 1 — wait for the shell to be ready. On a never-launched distro the
    // PTY is running the first-launch user setup, not a shell: never type into
    // it (#4057). If no shell prompt follows within the setup cap, skip the
    // injection — the next session (setup done) gets shell integration.
    if !wait_for_shell_ready(&mut tap_rx, ReadyTimings::DEFAULT).await {
        info!("WSL setup: no shell prompt confirmed; skipping shell-integration injection");
        return;
    }

    // Phase 2 — create the setup script. The path is unpredictable per session;
    // the script self-cleans via its trailing `rm -f`.
    let init_path = init_script_linux_path();
    let script = init_script_contents(setup_cmd, &init_path);
    // e.g. /tmp/.termihub_init-<uuid> → \\wsl.localhost\Ubuntu\tmp\.termihub_init-<uuid>
    let unc_script_path = format!("{}{}", unc_prefix, init_path.replace('/', "\\"));

    let task_path = init_path.clone();
    let delivery = tokio::task::spawn_blocking(move || {
        let distro = create_init_script_in_distro(
            &distribution,
            user.as_deref(),
            &task_path,
            script.as_bytes(),
        );
        if let Err(e) = &distro {
            warn!("WSL setup: distro-side 0600 create failed ({e}); trying UNC write");
        }
        choose_delivery(distro.is_ok(), || {
            match write_init_script_unc(&unc_script_path, script.as_bytes()) {
                Ok(()) => true,
                Err(e) => {
                    warn!("WSL setup: could not write init script via UNC ({e})");
                    false
                }
            }
        })
    })
    .await
    .unwrap_or(InitDelivery::DirectInjection);

    match delivery {
        InitDelivery::SourceDistroFile | InitDelivery::SourceUncFile => {
            // Phase 3 — inject `source`. The line is echoed in the terminal;
            // the script's echo message appears on the next line.
            pty_write(&writer, source_line(&init_path).as_bytes());
            debug!("WSL setup: init script created ({delivery:?}) and sourced");
        }
        InitDelivery::DirectInjection => {
            warn!("WSL setup: falling back to direct injection");
            pty_write(&writer, setup_cmd.as_bytes());
            pty_write(&writer, b"\n");
        }
    }
    // Dropping tap_rx signals the reader thread to stop tapping.
}

/// A WSL cwd probe spawns `wsl.exe`, so it runs at most this often.
const CWD_MIN_INTERVAL: Duration = Duration::from_secs(1);

/// Upper bound on one cwd probe; a slower distribution just reports later.
const CWD_PROBE_TIMEOUT: Duration = Duration::from_secs(3);

/// The cwd probe of a session whose `wsl.exe` was spawned at `spawned_at`:
/// runs [`WSL_CWD_SCRIPT`](super::wsl_cwd::WSL_CWD_SCRIPT) in the
/// distribution and picks this session's shell ([`WslShellTracker`]). Once
/// the tracker gives up it returns `None` without spawning anything.
fn wsl_cwd_probe(
    distribution: String,
    user: Option<String>,
    spawned_at: std::time::Instant,
) -> CwdProbe {
    let tracker = Mutex::new(WslShellTracker::new());
    Box::new(move || {
        let mut tracker = tracker.lock().ok()?;
        if tracker.gave_up() {
            return None;
        }
        let stdout = run_cwd_probe(&distribution, user.as_deref());
        let cwd = tracker.read(stdout.as_deref(), spawned_at.elapsed());
        if tracker.gave_up() {
            info!(%distribution, "WSL cwd following: shell not found; stopped");
        }
        cwd
    })
}

/// Run the cwd probe script in `distribution`; its stdout, or `None` when it
/// could not run or exceeded [`CWD_PROBE_TIMEOUT`].
/// Runs as the shell's `user`: only that user can read its shell's `/proc`.
fn run_cwd_probe(distribution: &str, user: Option<&str>) -> Option<Vec<u8>> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};

    let mut child = Command::new("wsl.exe")
        .args(with_user(probe_args(distribution), user))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        buf
    });
    let deadline = std::time::Instant::now() + CWD_PROBE_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(10));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                debug!("WSL cwd probe timed out");
                return None;
            }
        }
    }
    reader.join().ok()
}

// ---------------------------------------------------------------------------

impl Wsl {
    /// Create a new disconnected `Wsl` instance.
    pub fn new() -> Self {
        Self {
            state: None,
            output_tx: Arc::new(Mutex::new(None)),
            early_output: EarlyOutput::new(),
            file_browser_provider: None,
            monitoring_provider: None,
            process_manager: None,
        }
    }

    /// Say in the terminal that the starting directory was missing (#7000),
    /// in the local shell's dim line (#6749), ahead of the shell's output.
    fn announce_missing_directory(&self, fallback: &DirectoryFallback) {
        warn!(missing = %fallback.missing, "WSL starting directory not found, starting in home");
        let sender = self.output_tx.lock().ok().and_then(|guard| guard.clone());
        if let Some(sender) = sender {
            // The channel was just opened, so there is room for one line.
            let _ = sender.try_send(missing_directory_notice(
                std::path::Path::new(&fallback.missing),
                fallback.started_in.as_deref().map(std::path::Path::new),
            ));
        }
    }
}

/// A [`ProcStatsSource`] that runs the monitoring command inside a WSL
/// distribution via `wsl.exe -d <distro> --exec sh -c …` (#3182), spawned with
/// `CREATE_NO_WINDOW` so the periodic poll never flashes a console (#3313).
///
/// A WSL distribution is Linux with `/proc`, so its stats are gathered with the
/// exact same [`MONITORING_COMMAND`] + [`parse_stats`](crate::monitoring::parse_stats)
/// as the SSH backend; only the exec differs. `wsl.exe` is a blocking child
/// process, so the collect runs on a blocking thread.
struct WslProcStatsSource {
    distribution: String,
}

#[async_trait::async_trait]
impl ProcStatsSource for WslProcStatsSource {
    async fn collect_proc(&self) -> Result<String, CoreError> {
        let distribution = self.distribution.clone();
        // Run the compound command in one `sh -c` inside the distro. As with the
        // SSH/Docker exec, the exit status is intentionally ignored: `parse_stats`
        // tolerates a missing trailing leg, so returning whatever stdout was
        // produced yields more metrics than failing on a non-zero exit. `wsl.exe`
        // passes the Linux command's stdout through as raw bytes.
        let output = tokio::task::spawn_blocking(move || {
            use std::os::windows::process::CommandExt;
            std::process::Command::new("wsl.exe")
                .args(distro_sh_args(&distribution, MONITORING_COMMAND, &[]))
                .creation_flags(CREATE_NO_WINDOW)
                .output()
        })
        .await
        .map_err(|e| CoreError::Other(format!("wsl monitoring task failed to join: {e}")))??;

        Ok(String::from_utf8_lossy(&output.stdout).to_string())
    }
}

/// A [`ProcessExecSource`] that runs process commands (`ps` / `kill`) inside a
/// WSL distribution via `wsl.exe -d <distro> --exec sh -c …`,
/// spawned with `CREATE_NO_WINDOW` (#3313).
///
/// Unlike monitoring (stdout only), a kill needs stderr and the exit status, so
/// all three are captured. `wsl.exe` is a blocking child, so the exec runs on a
/// blocking thread.
struct WslProcessExecSource {
    distribution: String,
}

#[async_trait::async_trait]
impl ProcessExecSource for WslProcessExecSource {
    async fn exec(&self, command: &str) -> Result<ProcessCommandOutput, CoreError> {
        let distribution = self.distribution.clone();
        let command = command.to_string();
        let output = tokio::task::spawn_blocking(move || {
            use std::os::windows::process::CommandExt;
            std::process::Command::new("wsl.exe")
                .args(distro_sh_args(&distribution, &command, &[]))
                .creation_flags(CREATE_NO_WINDOW)
                .output()
        })
        .await
        .map_err(|e| CoreError::Other(format!("wsl process task failed to join: {e}")))??;

        Ok(ProcessCommandOutput {
            stdout: String::from_utf8_lossy(&output.stdout).to_string(),
            stderr: String::from_utf8_lossy(&output.stderr).to_string(),
            exit_status: output.status.code(),
        })
    }
}

/// Build the WSL process manager for a connected distribution.
fn wsl_process_manager(distribution: String) -> ExecProcessManager {
    ExecProcessManager::new(Arc::new(WslProcessExecSource { distribution }))
}

/// Build the WSL monitoring provider for a connected distribution.
///
/// Called from [`Wsl::connect`](Wsl) with the distribution name, mirroring how
/// the file browser is wired.
fn wsl_monitoring_provider(distribution: String) -> ExecMonitoringProvider {
    ExecMonitoringProvider::new(Arc::new(WslProcStatsSource { distribution }))
}

impl Default for Wsl {
    fn default() -> Self {
        Self::new()
    }
}

#[async_trait::async_trait]
impl ConnectionType for Wsl {
    fn type_id(&self) -> &str {
        wsl_schema::TYPE_ID
    }

    fn display_name(&self) -> &str {
        wsl_schema::DISPLAY_NAME
    }

    fn settings_schema(&self) -> SettingsSchema {
        wsl_schema::settings_schema_for(&list_wsl_distros())
    }

    fn capabilities(&self) -> Capabilities {
        wsl_schema::capabilities()
    }

    async fn connect(&mut self, settings: serde_json::Value) -> Result<(), SessionError> {
        if self.state.is_some() {
            return Err(SessionError::AlreadyExists("Already connected".to_string()));
        }

        // Parse settings into WslConfig.
        let config = parse_wsl_config(&settings)?;
        let distribution = config.distribution.clone();
        // The typed hook is opt-in, for command marks only (#5013); the file
        // browser follows the shell without it (`wsl_cwd_probe`).
        let shell_integration = settings
            .get("shellIntegration")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        // A distribution that was unregistered or renamed fails here with a
        // typed not-found, before `wsl.exe` prints its own error into the
        // terminal (#6991). An unreadable list never blocks the spawn.
        let listing = tokio::task::spawn_blocking(list_wsl_distros)
            .await
            .unwrap_or_else(|e| WslDistroList::Unreadable(e.to_string()));
        check_distribution(&config.distribution, listing.installed())?;

        // A user the distribution does not have fails here, typed, before
        // `wsl.exe -u` prints its own error into the terminal (#9507).
        if let Some(ref user) = config.user {
            check_user(
                &config.distribution,
                user,
                wsl_user_check(&config.distribution, user).await,
            )?;
        }

        // Resolve the WSL command via the shared shell helper.
        let shell_key = format!("wsl:{}", config.distribution);
        let (program, mut args) = shell_to_command(&shell_key);

        // Run the shell as the configured user (#9507).
        if let Some(ref user) = config.user {
            args.push("-u".into());
            args.push(user.clone());
        }

        // Add the starting directory as the --cd argument if specified. A
        // missing one starts the shell in home instead of failing the launch,
        // like the local shell (#7000).
        let start = plan_wsl_start_dir(
            &config.distribution,
            config.user.as_deref(),
            config.starting_directory.as_deref(),
        )
        .await;
        if let Some(ref dir) = start.cd {
            args.push("--cd".into());
            args.push(dir.clone());
        }

        info!(
            program = %program,
            distribution = %config.distribution,
            "Spawning WSL shell"
        );

        // Spawn PTY.
        let pty_system = native_pty_system();
        let pty_pair = pty_system
            .openpty(PtySize {
                rows: config.rows,
                cols: config.cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| SessionError::SpawnFailed(e.to_string()))?;

        let mut command = CommandBuilder::new(&program);
        for arg in &args {
            command.arg(arg);
        }
        // Pre-set PROMPT_COMMAND via env var for immediate CWD tracking.
        // WSL bash inherits Windows environment variables, so this fires even
        // before .bashrc runs.  The async setup task below upgrades it to the
        // full __termihub_osc7 hook (with zsh support) once the shell is ready.
        if shell_integration {
            command.env("PROMPT_COMMAND", r#"printf '\e]7;file://%s\a' "$PWD""#);
        }
        // Set TERM for the WSL environment.
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");

        // Per-connection environment variables. `wsl.exe` inherits this Win32
        // environment, but a variable only reaches the Linux side if its name is
        // listed in `WSLENV`. Set each var on the launch environment and append
        // its name (sorted for determinism) to `WSLENV`, preserving any existing
        // `WSLENV` from the parent process.
        if !config.env.is_empty() {
            let mut names: Vec<String> = config.env.keys().cloned().collect();
            names.sort();
            for name in &names {
                if let Some(value) = config.env.get(name) {
                    command.env(name, value);
                }
            }
            let wslenv = build_wslenv(std::env::var("WSLENV").ok().as_deref(), &names);
            command.env("WSLENV", wslenv);
        }

        // Ctrl+C reaches the Linux side through `wsl.exe`, which must not
        // inherit an "ignore Ctrl+C" attribute from termiHub (#4981).
        if let Err(e) = crate::util::console_ctrl::restore_ctrl_c_for_children() {
            warn!("could not re-enable Ctrl+C for the WSL shell: {e}");
        }

        let spawned_at = std::time::Instant::now();
        let child = pty_pair
            .slave
            .spawn_command(command)
            .map_err(|e| SessionError::SpawnFailed(e.to_string()))?;

        // Drop slave — we only need master.
        drop(pty_pair.slave);

        let writer = pty_pair
            .master
            .take_writer()
            .map_err(|e| SessionError::SpawnFailed(e.to_string()))?;

        let alive = Arc::new(AtomicBool::new(true));
        let killer = Arc::new(Mutex::new(child.clone_killer()));
        let exit = Arc::new(WslExit::default());

        // Set up output channel.  Preserve an existing sender if a subscriber
        // already called subscribe_output() before connect(). Otherwise keep the
        // new channel's receiver for the first subscriber, so early PTY output
        // (including the first PROMPT_COMMAND / OSC 7 emission) is not dropped
        // before the caller starts listening (#4719).
        let pre_subscribed = self
            .output_tx
            .lock()
            .map_err(|e| SessionError::SpawnFailed(format!("Failed to lock output_tx: {e}")))?
            .is_some();
        if !pre_subscribed {
            self.early_output.open(&self.output_tx);
        }
        if let Some(ref fallback) = start.fallback {
            self.announce_missing_directory(fallback);
        }

        // Spawn reader thread: bridges sync PTY reads to async tokio channel.
        // Also tees a copy of each chunk to the setup task until the setup task
        // drops its receiver (signalled by blocking_send returning Err).
        let reader = pty_pair
            .master
            .try_clone_reader()
            .map_err(|e| SessionError::SpawnFailed(e.to_string()))?;

        // Wrap the writer in an Arc so ConnectedState, the setup task and the
        // ConPTY cursor-query answerer can share it.
        let writer_arc: Arc<Mutex<Box<dyn Write + Send>>> = Arc::new(Mutex::new(writer));
        let setup_writer = writer_arc.clone();

        // portable-pty 0.9 creates the ConPTY with PSUEDOCONSOLE_INHERIT_CURSOR,
        // so conhost withholds all output until its opening cursor-position
        // query is answered. Answer it at the reader seam (#3974).
        let mut reader = super::conpty_cursor::CursorQueryAnswerer::new(reader, writer_arc.clone());

        // Setup tap: the setup task subscribes here to watch for the shell-ready
        // OSC 7 signal and the stty echo-off sentinel without stealing bytes from
        // the main output channel.
        let (tap_tx, tap_rx) = tokio::sync::mpsc::channel::<Vec<u8>>(128);

        // Follow the shell's directory from `/proc` inside the distribution,
        // reported as OSC 7 — nothing typed into the shell (#5013).
        let cwd_follow = CwdFollowThread::start(
            wsl_cwd_probe(distribution.clone(), config.user.clone(), spawned_at),
            CWD_MIN_INTERVAL,
            self.output_tx.clone(),
            alive.clone(),
        );

        let alive_clone = alive.clone();
        let output_tx_clone = self.output_tx.clone();
        let reader_exit = exit.clone();
        // The race fallback (#6991): `wsl.exe` itself reports the distribution
        // missing, so a dim line under its error says what to fix.
        let missing_notice = not_found_notice(&distribution);
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            let mut not_found_scan = NotFoundScan::default();
            // Whether the PTY itself ended (EOF / read error), as opposed to the
            // session dropping its output sender.
            let mut pty_ended = false;
            // Own the tap sender; dropped when setup task closes its receiver.
            let mut tap: Option<tokio::sync::mpsc::Sender<Vec<u8>>> = Some(tap_tx);
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => {
                        pty_ended = true;
                        break;
                    }
                    Ok(n) => {
                        let data = buf[..n].to_vec();
                        // Forward to setup tap while it is still active.
                        if let Some(ref tx) = tap {
                            if tx.blocking_send(data.clone()).is_err() {
                                // Setup task finished — stop tapping.
                                tap = None;
                            }
                        }
                        // Forward to main output subscriber. Clone the sender out
                        // of the guard and DROP the lock BEFORE the blocking
                        // send. `blocking_send` parks this thread under
                        // backpressure (full channel), so holding `output_tx`
                        // across it would stall any path that needs the same lock
                        // (teardown clearing the sender, or a disconnect) behind
                        // a reader that is itself blocked — a lockup where the
                        // session can neither drain nor be torn down.
                        // Senders are cheap to clone.
                        let sender = match output_tx_clone.lock() {
                            Ok(guard) => match guard.as_ref() {
                                Some(sender) => sender.clone(),
                                None => break,
                            },
                            Err(_) => break,
                        };
                        // Lock released above; the blocking send below can no
                        // longer stall other holders of `output_tx`.
                        let missing = not_found_scan.feed(&data);
                        cwd_follow.send(data, &sender, |d| {
                            let _ = sender.blocking_send(d);
                        });
                        if missing {
                            let _ = sender.blocking_send(missing_notice.clone());
                        }
                    }
                    Err(_) => {
                        pty_ended = true;
                        break;
                    }
                }
            }
            // The PTY can close as `wsl.exe` exits: give the watcher a moment to
            // reap it, so the exit status is known before the output ends.
            if pty_ended {
                reader_exit.output_ended();
            }
            // Close the channel so subscribers see `None` and don't block
            // forever waiting for output from a process that has already exited.
            if let Ok(mut guard) = output_tx_clone.lock() {
                *guard = None;
            }
            alive_clone.store(false, Ordering::SeqCst);
            cwd_follow.stop();
        });

        // Child-exit watcher (#5796): `wsl.exe` exits with the Linux shell's
        // status. Record it, then end the session directly — ConPTY does not
        // reliably EOF the reader when the child exits (#2704). Idempotent with
        // the reader's own cleanup; also returns after a deliberate kill.
        let watcher_exit = exit.clone();
        let watcher_alive = alive.clone();
        let watcher_output_tx = self.output_tx.clone();
        std::thread::spawn(move || {
            let mut child = child;
            run_exit_watcher(
                move || {
                    child
                        .wait()
                        .ok()
                        .map(|status| status_code(status.exit_code()))
                },
                &watcher_exit,
                &watcher_alive,
                &watcher_output_tx,
            );
        });

        self.state = Some(ConnectedState {
            master: Arc::new(Mutex::new(pty_pair.master)),
            writer: writer_arc,
            alive,
            killer,
            exit,
            directory_fallback: start.fallback,
            disconnected: false,
        });

        // Detect the UNC prefix once; share it between the file browser and
        // the silent setup task so we don't do the filesystem probe twice.
        let unc_prefix = wsl_unc_prefix(&distribution);
        self.file_browser_provider = Some(Arc::new(WslFileBrowser {
            unc_prefix: unc_prefix.clone(),
            distribution: distribution.clone(),
        }));

        // Create the system-monitoring provider (#3182): reads `/proc` inside the
        // distribution via `wsl.exe -d <distro>`.
        self.monitoring_provider = Some(Arc::new(wsl_monitoring_provider(distribution.clone())));
        self.process_manager = Some(Arc::new(wsl_process_manager(distribution.clone())));

        // Spawn the setup task when shell integration is enabled.  It watches
        // the tap channel for the first OSC 7 emission from the PROMPT_COMMAND
        // env var (= shell ready, .bashrc has run, systemd startup noise is
        // done), then creates the hook file inside the distro with mode 0600
        // (UNC write as fallback) and sources it (#2837).
        if shell_integration {
            if let Some(setup_cmd) = osc7_setup_command(&shell_key) {
                tokio::spawn(wsl_setup(
                    tap_rx,
                    setup_writer,
                    setup_cmd,
                    distribution.clone(),
                    config.user.clone(),
                    unc_prefix,
                ));
            }
        }

        Ok(())
    }

    /// Connect, honoring the cancellation token. Spawning the WSL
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
            state.exit.mark_deliberate();
            if let Ok(mut killer) = state.killer.lock() {
                let _ = killer.kill();
            }
            // Clear the sender to signal the reader thread to stop.
            if let Ok(mut guard) = self.output_tx.lock() {
                *guard = None;
            }
            self.early_output.clear();
            self.file_browser_provider = None;
            self.monitoring_provider = None;
            self.process_manager = None;
            debug!("WSL shell disconnected");
        }
        Ok(())
    }

    fn is_connected(&self) -> bool {
        self.state
            .as_ref()
            .is_some_and(|s| s.alive.load(Ordering::SeqCst))
    }

    /// Kill `wsl.exe` so a tab close is not held up by a parked ConPTY write
    /// (#4394), mirroring the local shell's `interrupt_io`.
    ///
    /// The console host drains the ConPTY input pipe into its own buffer, so
    /// a write parks only if the host itself stops reading. Terminating the
    /// child ends the session's only client; `disconnect`, which runs as soon
    /// as the write returns, then drops the master (`ClosePseudoConsole`),
    /// which closes the input pipe and fails any write still parked on it.
    /// The master is not closed here: `ClosePseudoConsole` can block until
    /// the host drains its output, and this hook must not block.
    ///
    /// `disconnect` kills again afterwards; killing a dead child is harmless.
    fn interrupt_io(&self) {
        if let Some(state) = self.state.as_ref() {
            state.alive.store(false, Ordering::SeqCst);
            state.exit.mark_deliberate();
            if let Ok(mut killer) = state.killer.lock() {
                let _ = killer.kill();
            }
        }
    }

    /// The shell's exit status once it ended on its own (#5796): `wsl.exe`
    /// exits with the Linux shell's status. `None` while running and after a
    /// deliberate disconnect.
    fn exit_code(&self) -> Option<i32> {
        self.state.as_ref().and_then(|s| s.exit.code())
    }

    /// The starting directory that was missing inside the distribution and
    /// where the shell started instead (#7000). `None` while disconnected.
    fn directory_fallback(&self) -> Option<DirectoryFallback> {
        self.state.as_ref()?.directory_fallback.clone()
    }

    fn write(&self, data: &[u8]) -> Result<(), SessionError> {
        let state = self
            .state
            .as_ref()
            .ok_or_else(|| SessionError::NotRunning("Not connected".to_string()))?;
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
        let master = state.master.lock().map_err(|e| {
            SessionError::Io(std::io::Error::other(format!("Failed to lock master: {e}")))
        })?;
        master
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| SessionError::Io(std::io::Error::other(e.to_string())))?;
        Ok(())
    }

    fn subscribe_output(&self) -> OutputReceiver {
        self.early_output.subscribe(&self.output_tx)
    }

    fn monitoring(&self) -> Option<&dyn MonitoringProvider> {
        self.monitoring_provider
            .as_ref()
            .map(|p| p.as_ref() as &dyn MonitoringProvider)
    }

    fn monitoring_handle(&self) -> Option<Arc<dyn MonitoringProvider + Send + Sync>> {
        self.monitoring_provider
            .as_ref()
            .map(|p| p.clone() as Arc<dyn MonitoringProvider + Send + Sync>)
    }

    fn file_browser(&self) -> Option<&dyn FileBrowser> {
        self.file_browser_provider
            .as_ref()
            .map(|p| p.as_ref() as &dyn FileBrowser)
    }

    fn file_browser_handle(&self) -> Option<Arc<dyn FileBrowser + Send + Sync>> {
        self.file_browser_provider
            .as_ref()
            .map(|p| p.clone() as Arc<dyn FileBrowser + Send + Sync>)
    }

    fn process_manager(&self) -> Option<Arc<dyn ProcessManager + Send + Sync>> {
        self.process_manager
            .as_ref()
            .map(|p| p.clone() as Arc<dyn ProcessManager + Send + Sync>)
    }
}

// Live tests against a real distribution, gated by `TERMIHUB_REQUIRE_WSL` (#4008).
#[cfg(test)]
#[path = "wsl_live_tests.rs"]
mod live_tests;

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::{init_script_linux_path, wait_for_bytes, *};
    use crate::connection::{validate_settings, FieldType, SettingsField};

    /// #4102: the PTY is spawned at the `cols`/`rows` the frontend passes.
    #[test]
    fn parse_wsl_config_reads_terminal_size() {
        let settings = serde_json::json!({
            "distribution": "Ubuntu",
            "cols": 117,
            "rows": 36,
        });
        let config = parse_wsl_config(&settings).unwrap();
        assert_eq!((config.cols, config.rows), (117, 36));
    }

    /// #4102: absent or invalid `cols`/`rows` fall back to 80x24.
    #[test]
    fn parse_wsl_config_defaults_terminal_size() {
        for settings in [
            serde_json::json!({"distribution": "Ubuntu"}),
            serde_json::json!({"distribution": "Ubuntu", "cols": 0, "rows": "x"}),
        ] {
            let config = parse_wsl_config(&settings).unwrap();
            assert_eq!((config.cols, config.rows), (80, 24), "settings: {settings}");
        }
    }

    #[test]
    fn parse_wsl_config_requires_distribution() {
        let err = parse_wsl_config(&serde_json::json!({"cols": 100})).unwrap_err();
        assert!(matches!(err, SessionError::InvalidConfig(_)));
    }

    #[test]
    fn parse_wsl_config_reads_the_user() {
        // #9507: `user` is trimmed; blank or absent is the default user.
        let cfg = parse_wsl_config(&serde_json::json!({
            "distribution": "Ubuntu",
            "user": " root ",
        }))
        .unwrap();
        assert_eq!(cfg.user.as_deref(), Some("root"));
        for settings in [
            serde_json::json!({"distribution": "Ubuntu"}),
            serde_json::json!({"distribution": "Ubuntu", "user": "  "}),
        ] {
            assert_eq!(parse_wsl_config(&settings).unwrap().user, None);
        }
    }

    #[test]
    fn type_id() {
        let wsl = Wsl::new();
        assert_eq!(wsl.type_id(), "wsl");
    }

    /// A pre-cancelled token short-circuits before the WSL PTY is spawned and
    /// surfaces the shared cancellation error, leaving the backend disconnected.
    #[tokio::test]
    async fn connect_cancellable_precancelled_aborts_before_spawn() {
        let mut wsl = Wsl::new();
        let token = CancellationToken::new();
        token.cancel();
        let result = wsl
            .connect_cancellable(serde_json::json!({ "distribution": "Ubuntu" }), Some(token))
            .await;
        assert!(
            matches!(&result, Err(SessionError::SpawnFailed(m)) if m.contains("cancelled")),
            "expected cancellation error, got {result:?}"
        );
        assert!(!wsl.is_connected());
    }

    /// With no token the cancellable path behaves exactly as `connect`: a
    /// missing distribution fails the same way.
    #[tokio::test]
    async fn connect_cancellable_none_matches_connect() {
        let plain = Wsl::new().connect(serde_json::json!({})).await;
        let cancellable = Wsl::new()
            .connect_cancellable(serde_json::json!({}), None)
            .await;
        assert!(matches!(plain, Err(SessionError::InvalidConfig(_))));
        assert!(matches!(cancellable, Err(SessionError::InvalidConfig(_))));
    }

    /// A `Write` that always fails, to exercise the PTY-write error path.
    struct FailingWriter;

    impl std::io::Write for FailingWriter {
        fn write(&mut self, _buf: &[u8]) -> std::io::Result<usize> {
            Err(std::io::Error::new(
                std::io::ErrorKind::BrokenPipe,
                "pty gone",
            ))
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Err(std::io::Error::new(
                std::io::ErrorKind::BrokenPipe,
                "pty gone",
            ))
        }
    }

    #[test]
    fn write_and_flush_surfaces_write_error() {
        // Regression: a failed PTY write must be surfaced (an error
        // the caller can log), not silently discarded.
        let mut w = FailingWriter;
        let err = super::write_and_flush(&mut w, b"hello").unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::BrokenPipe);
    }

    #[test]
    fn write_and_flush_ok_on_healthy_writer() {
        let mut buf: Vec<u8> = Vec::new();
        super::write_and_flush(&mut buf, b"hello").unwrap();
        assert_eq!(buf, b"hello");
    }

    #[test]
    fn display_name() {
        let wsl = Wsl::new();
        assert_eq!(wsl.display_name(), "WSL");
    }

    #[test]
    fn capabilities() {
        let wsl = Wsl::new();
        let caps = wsl.capabilities();
        assert!(caps.resize);
        // A distribution is Linux with `/proc`, monitored via `wsl.exe` (#3182).
        assert!(caps.monitoring);
        assert!(caps.file_browser);
        assert!(caps.persistent);
    }

    #[test]
    fn not_connected_initially() {
        let wsl = Wsl::new();
        assert!(!wsl.is_connected());
    }

    // The schema's field contents are covered on every platform by the
    // tests in `wsl_schema.rs`; these check the registered backend serves
    // that schema. Fields are looked up by key across all groups, because
    // the shared editor skeleton (#9102) decides which group holds them.
    fn schema_field(schema: &SettingsSchema, key: &str) -> Option<SettingsField> {
        schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == key)
            .cloned()
    }

    #[test]
    fn schema_has_distribution_field() {
        let schema = Wsl::new().settings_schema();
        let distro = schema_field(&schema, "distribution").expect("distribution field");
        assert!(distro.required);
    }

    #[test]
    fn schema_serves_the_wsl_options_and_environment() {
        let schema = Wsl::new().settings_schema();
        for key in [
            "startingDirectory",
            "initialCommand",
            "shellIntegration",
            "env",
        ] {
            assert!(
                schema_field(&schema, key).is_some(),
                "WSL schema is missing `{key}`"
            );
        }
    }

    // -----------------------------------------------------------------------
    // Environment-variable parsing / WSLENV boundary crossing
    // -----------------------------------------------------------------------

    #[test]
    fn parse_wsl_env_reads_key_value_array() {
        let settings = serde_json::json!({
            "distribution": "Ubuntu",
            "env": [
                {"key": "FOO", "value": "bar"},
                {"key": "BAZ", "value": "qux"}
            ]
        });
        let env = super::parse_wsl_env(&settings);
        assert_eq!(env.len(), 2);
        assert_eq!(env.get("FOO").map(String::as_str), Some("bar"));
        assert_eq!(env.get("BAZ").map(String::as_str), Some("qux"));
    }

    /// #6995: an invalid name never reaches `WSLENV`.
    #[test]
    fn parse_wsl_env_skips_invalid_names() {
        let settings = serde_json::json!({
            "env": [
                {"key": "FOO", "value": "bar"},
                {"key": "", "value": "x"},
                {"key": "A:B", "value": "x"},
                {"key": "A/B", "value": "x"}
            ]
        });
        let env = super::parse_wsl_env(&settings);
        assert_eq!(env.len(), 1);
        assert_eq!(env.get("FOO").map(String::as_str), Some("bar"));
    }

    #[test]
    fn parse_wsl_env_empty_and_missing() {
        assert!(super::parse_wsl_env(&serde_json::json!({ "env": [] })).is_empty());
        assert!(super::parse_wsl_env(&serde_json::json!({})).is_empty());
        // Malformed (not an array) → empty, never panics.
        assert!(super::parse_wsl_env(&serde_json::json!({ "env": "nope" })).is_empty());
    }

    #[test]
    fn build_wslenv_no_existing() {
        let names = vec!["FOO".to_string(), "BAR".to_string()];
        assert_eq!(super::build_wslenv(None, &names), "FOO:BAR");
    }

    #[test]
    fn build_wslenv_appends_to_existing() {
        let names = vec!["FOO".to_string()];
        assert_eq!(
            super::build_wslenv(Some("EXISTING/p"), &names),
            "EXISTING/p:FOO"
        );
    }

    #[test]
    fn build_wslenv_empty_existing_is_ignored() {
        let names = vec!["FOO".to_string()];
        assert_eq!(super::build_wslenv(Some(""), &names), "FOO");
        assert_eq!(super::build_wslenv(Some("   "), &names), "FOO");
    }

    #[test]
    fn write_when_disconnected_errors() {
        let wsl = Wsl::new();
        let result = wsl.write(b"hello");
        assert!(result.is_err());
    }

    #[test]
    fn resize_when_disconnected_errors() {
        let wsl = Wsl::new();
        let result = wsl.resize(80, 24);
        assert!(result.is_err());
    }

    #[test]
    fn validation_missing_distribution_fails() {
        let wsl = Wsl::new();
        let schema = wsl.settings_schema();
        let settings = serde_json::json!({});
        let errors = validate_settings(&schema, &settings);
        assert!(!errors.is_empty());
        assert!(errors.iter().any(|e| e.field == "distribution"));
    }

    #[test]
    fn default_creates_disconnected() {
        let wsl = Wsl::default();
        assert!(!wsl.is_connected());
    }

    #[tokio::test]
    async fn disconnect_when_not_connected_is_noop() {
        let mut wsl = Wsl::new();
        wsl.disconnect().await.expect("disconnect should not fail");
    }

    #[test]
    fn file_browser_none_when_disconnected() {
        let wsl = Wsl::new();
        assert!(wsl.file_browser().is_none());
        assert!(wsl.file_browser_handle().is_none());
    }

    // --- Drop guard -------------------------------------------------------

    use std::sync::atomic::AtomicUsize;

    /// Kill-counting stand-in for the child killer split off a real child.
    #[derive(Debug)]
    struct MockKiller {
        kills: Arc<AtomicUsize>,
    }

    impl portable_pty::ChildKiller for MockKiller {
        fn kill(&mut self) -> std::io::Result<()> {
            self.kills.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }

        fn clone_killer(&self) -> Box<dyn portable_pty::ChildKiller + Send + Sync> {
            Box::new(MockKiller {
                kills: self.kills.clone(),
            })
        }
    }

    /// Build a `ConnectedState` backed by a real (process-less) ConPTY master and
    /// a kill-counting mock killer. Only `killer` and `alive` are load-bearing for
    /// the Drop guard; the master is a genuine pseudoterminal so the struct is
    /// constructed exactly as `connect()` builds it.
    fn drop_test_state(
        disconnected: bool,
        alive: Arc<AtomicBool>,
        kills: Arc<AtomicUsize>,
    ) -> ConnectedState {
        let pty = native_pty_system()
            .openpty(PtySize::default())
            .expect("openpty");
        ConnectedState {
            master: Arc::new(Mutex::new(pty.master)),
            writer: Arc::new(Mutex::new(
                Box::new(std::io::sink()) as Box<dyn Write + Send>
            )),
            alive,
            killer: Arc::new(Mutex::new(Box::new(MockKiller { kills }))),
            exit: Arc::new(WslExit::default()),
            directory_fallback: None,
            disconnected,
        }
    }

    /// Regression test. Dropping a connected WSL state WITHOUT a graceful
    /// `disconnect()` must still kill the child process best-effort via the
    /// `Drop` guard, so the `wsl.exe` process never leaks.
    #[tokio::test]
    async fn drop_without_disconnect_kills_child() {
        let alive = Arc::new(AtomicBool::new(true));
        let kills = Arc::new(AtomicUsize::new(0));
        let state = drop_test_state(false, alive.clone(), kills.clone());

        // Drop the state without ever calling disconnect().
        drop(state);

        assert_eq!(
            kills.load(Ordering::SeqCst),
            1,
            "Drop must kill the child best-effort when disconnect() was skipped"
        );
        assert!(
            !alive.load(Ordering::SeqCst),
            "Drop must mark the session dead"
        );
    }

    /// Double-teardown guard. A graceful `disconnect()` already
    /// killed the child and set `disconnected = true`; the subsequent drop of the
    /// taken state must be a pure no-op — it must NOT kill again nor touch
    /// `alive`.
    #[tokio::test]
    async fn drop_after_disconnect_flag_is_noop() {
        let alive = Arc::new(AtomicBool::new(true));
        let kills = Arc::new(AtomicUsize::new(0));
        let state = drop_test_state(true, alive.clone(), kills.clone());

        drop(state);

        assert_eq!(
            kills.load(Ordering::SeqCst),
            0,
            "Drop with the disconnected flag set must not kill the child again"
        );
        assert!(
            alive.load(Ordering::SeqCst),
            "Drop with the disconnected flag set must not touch alive"
        );
    }

    /// #4394: a tab close calls `interrupt_io` (through `&self`, while a write
    /// may still hold the connection) before the exclusive disconnect. It must
    /// kill the child and mark the session dead; the later `disconnect` still
    /// runs its own teardown.
    #[tokio::test]
    async fn interrupt_io_kills_the_child_through_a_shared_ref() {
        let alive = Arc::new(AtomicBool::new(true));
        let kills = Arc::new(AtomicUsize::new(0));
        let mut wsl = Wsl::new();
        wsl.state = Some(drop_test_state(false, alive.clone(), kills.clone()));

        wsl.interrupt_io();

        assert_eq!(kills.load(Ordering::SeqCst), 1, "interrupt_io kills");
        assert!(!alive.load(Ordering::SeqCst), "and marks the session dead");
        assert!(!wsl.is_connected());

        wsl.disconnect().await.expect("disconnect");
        assert_eq!(
            kills.load(Ordering::SeqCst),
            2,
            "disconnect still kills (idempotent) and the Drop guard does not"
        );
    }

    #[tokio::test]
    async fn interrupt_io_when_not_connected_is_noop() {
        Wsl::new().interrupt_io();
    }

    /// #5796: a shell that exited on its own reports its status while the
    /// state is held; a deliberate disconnect leaves none.
    #[tokio::test]
    async fn exit_code_reports_the_recorded_status_until_disconnect() {
        let mut wsl = Wsl::new();
        assert_eq!(wsl.exit_code(), None, "not connected");
        let state = drop_test_state(false, Arc::new(AtomicBool::new(true)), Default::default());
        let exit = state.exit.clone();
        wsl.state = Some(state);
        assert_eq!(wsl.exit_code(), None, "still running");

        exit.child_exited(Some(3));
        assert_eq!(wsl.exit_code(), Some(3));

        wsl.disconnect().await.expect("disconnect");
        assert_eq!(wsl.exit_code(), None, "after a deliberate disconnect");
    }

    /// #7000: a shell started in home because its starting directory was
    /// missing reports the fallback while connected, and none afterwards.
    #[tokio::test]
    async fn directory_fallback_is_reported_until_disconnect() {
        let mut wsl = Wsl::new();
        assert_eq!(wsl.directory_fallback(), None, "not connected");
        let mut state = drop_test_state(false, Arc::new(AtomicBool::new(true)), Default::default());
        let fallback = DirectoryFallback {
            missing: "/srv/gone".into(),
            started_in: Some("/home/u".into()),
        };
        state.directory_fallback = Some(fallback.clone());
        wsl.state = Some(state);
        assert_eq!(wsl.directory_fallback(), Some(fallback));

        wsl.disconnect().await.expect("disconnect");
        assert_eq!(wsl.directory_fallback(), None, "cleared on disconnect");
    }

    /// #7008: the settings-only check an agent reports. A missing Windows-side
    /// directory is checked without `wsl.exe`, so this runs on any Windows
    /// host; no distribution, no directory or plain `~` reports nothing.
    #[tokio::test]
    async fn settings_only_directory_fallback_reports_a_missing_windows_dir() {
        let gone = tempfile::tempdir().unwrap().path().join("build");
        let gone = gone.to_string_lossy().to_string();
        let fallback = wsl_directory_fallback(&serde_json::json!({
            "distribution": "Ubuntu",
            "startingDirectory": gone,
        }))
        .await
        .expect("reported");
        assert_eq!(fallback.missing, gone);
        assert_eq!(fallback.started_in.as_deref(), Some("~"));

        let here = tempfile::tempdir().unwrap();
        for settings in [
            serde_json::json!({ "distribution": "Ubuntu",
                "startingDirectory": here.path().to_string_lossy() }),
            serde_json::json!({ "distribution": "Ubuntu" }),
            serde_json::json!({ "distribution": "Ubuntu", "startingDirectory": "~" }),
            serde_json::json!({ "startingDirectory": gone }),
        ] {
            assert_eq!(wsl_directory_fallback(&settings).await, None, "{settings}");
        }
    }

    /// #5796: the status of a child termiHub killed (tab close) is not the
    /// shell's own.
    #[tokio::test]
    async fn exit_code_is_none_after_interrupt_io_kills_the_child() {
        let mut wsl = Wsl::new();
        let state = drop_test_state(false, Arc::new(AtomicBool::new(true)), Default::default());
        let exit = state.exit.clone();
        wsl.state = Some(state);

        wsl.interrupt_io();
        // The watcher then reaps the killed child.
        exit.child_exited(Some(1));
        assert_eq!(wsl.exit_code(), None);
    }

    // -----------------------------------------------------------------------
    // Silent setup helpers
    // -----------------------------------------------------------------------

    /// The init script path must be an absolute Linux path so `source` works.
    #[test]
    fn init_script_path_is_absolute() {
        assert!(
            init_script_linux_path().starts_with('/'),
            "init script path must be an absolute Linux path"
        );
    }

    /// Regression test: the WSL init script must use an
    /// unpredictable, per-session path (not the old fixed `/tmp/.termihub_init`),
    /// which defeats the symlink/pre-creation race and the concurrent-session
    /// clobber.
    #[test]
    fn init_script_path_is_per_session_and_unpredictable() {
        let a = init_script_linux_path();
        let b = init_script_linux_path();

        // (a) absolute — required so the WSL shell `source` command resolves it.
        assert!(a.starts_with('/'), "init script path must be absolute");

        // (b) per-session unique — two generations must differ, so two
        //     concurrent WSL sessions never share one file.
        assert_ne!(a, b, "two generations must produce distinct paths");

        // (c) unpredictable — never the old fixed constant, and the suffix is a
        //     valid v4 UUID, so a local attacker cannot pre-create the path.
        assert_ne!(
            a, "/tmp/.termihub_init",
            "must not reuse the old predictable path"
        );
        let suffix = a
            .strip_prefix("/tmp/.termihub_init-")
            .expect("path must have the expected /tmp/.termihub_init-<uuid> shape");
        uuid::Uuid::parse_str(suffix).expect("path suffix must be a valid UUID");
    }

    #[tokio::test]
    async fn wait_for_bytes_finds_needle() {
        let (tx, mut rx) = tokio::sync::mpsc::channel::<Vec<u8>>(8);
        tx.send(b"hello world".to_vec()).await.unwrap();
        let found = wait_for_bytes(&mut rx, b"world", Duration::from_millis(500)).await;
        assert!(found);
    }

    #[tokio::test]
    async fn wait_for_bytes_times_out_when_not_found() {
        let (_tx, mut rx) = tokio::sync::mpsc::channel::<Vec<u8>>(8);
        let found = wait_for_bytes(&mut rx, b"needle", Duration::from_millis(50)).await;
        assert!(!found);
    }

    #[tokio::test]
    async fn wait_for_bytes_handles_split_chunks() {
        // needle spans two separate chunks
        let (tx, mut rx) = tokio::sync::mpsc::channel::<Vec<u8>>(8);
        tx.send(b"foo__TERMI".to_vec()).await.unwrap();
        tx.send(b"HUB__bar".to_vec()).await.unwrap();
        let found = wait_for_bytes(&mut rx, b"__TERMIHUB__", Duration::from_millis(500)).await;
        assert!(found);
    }

    #[tokio::test]
    async fn wait_for_bytes_false_on_closed_channel() {
        let (tx, mut rx) = tokio::sync::mpsc::channel::<Vec<u8>>(8);
        drop(tx);
        let found = wait_for_bytes(&mut rx, b"anything", Duration::from_millis(500)).await;
        assert!(!found);
    }

    // `wait_for_shell_ready` (readiness + first-launch setup) is tested on every
    // platform in `wsl_shell_ready` (#4057).

    // -----------------------------------------------------------------------
    // WslFileBrowser unit tests
    // -----------------------------------------------------------------------

    #[test]
    fn to_unc_path_root() {
        let browser =
            WslFileBrowser::new_with_prefix("Ubuntu".to_string(), r"\\wsl$\Ubuntu".to_string());
        assert_eq!(browser.to_unc_path("/"), r"\\wsl$\Ubuntu\");
    }

    #[test]
    fn to_unc_path_home() {
        let browser =
            WslFileBrowser::new_with_prefix("Ubuntu".to_string(), r"\\wsl$\Ubuntu".to_string());
        assert_eq!(
            browser.to_unc_path("/home/user"),
            r"\\wsl$\Ubuntu\home\user"
        );
    }

    #[test]
    fn to_unc_path_nested() {
        let browser =
            WslFileBrowser::new_with_prefix("Debian".to_string(), r"\\wsl$\Debian".to_string());
        assert_eq!(
            browser.to_unc_path("/var/log/syslog"),
            r"\\wsl$\Debian\var\log\syslog"
        );
    }

    #[test]
    fn to_unc_path_distro_with_spaces() {
        let browser = WslFileBrowser::new_with_prefix(
            "Ubuntu 22.04".to_string(),
            r"\\wsl$\Ubuntu 22.04".to_string(),
        );
        assert_eq!(browser.to_unc_path("/home"), r"\\wsl$\Ubuntu 22.04\home");
    }

    #[test]
    fn to_unc_path_uses_wsl_localhost_when_available() {
        // If \\wsl.localhost\Ubuntu is accessible, new() should prefer it.
        // We can't guarantee WSL is running in unit tests, so just verify the
        // new_with_prefix constructor produces the expected path.
        let browser = WslFileBrowser::new_with_prefix(
            "Ubuntu".to_string(),
            r"\\wsl.localhost\Ubuntu".to_string(),
        );
        assert_eq!(
            browser.to_unc_path("/home/user"),
            r"\\wsl.localhost\Ubuntu\home\user"
        );
    }

    /// Without a distribution to ask (#7375), a WSL upload writes in place:
    /// a destination the share shows counts as existing, so a cancel keeps
    /// it, and the swap is not attempted.
    #[tokio::test]
    async fn a_wsl_upload_that_cannot_be_planned_in_the_distribution_writes_in_place() {
        use crate::files::{RangedFileAccess, ReplacePlan};
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::write(dir.path().join("a.txt"), b"x").expect("seed");
        let browser =
            WslFileBrowser::new_with_prefix(String::new(), dir.path().display().to_string());
        assert_eq!(
            browser
                .replace_plan("/a.txt", "/.a.txt.t.termihub-part")
                .await
                .expect("the plan never fails"),
            ReplacePlan::InPlace { existed: true }
        );
        assert_eq!(
            browser
                .replace_plan("/new.txt", "/.new.txt.t.termihub-part")
                .await
                .expect("the plan never fails"),
            ReplacePlan::InPlace { existed: false }
        );
        assert!(!dir.path().join(".new.txt.t.termihub-part").exists());
        assert!(matches!(
            browser
                .replace_file("/.a.txt.t.termihub-part", "/a.txt")
                .await,
            Err(FileError::NotSupported)
        ));
        assert_eq!(std::fs::read(dir.path().join("a.txt")).expect("read"), b"x");
    }

    #[test]
    fn join_linux_path_no_trailing_slash() {
        assert_eq!(
            WslFileBrowser::join_linux_path("/home/user", "file.txt"),
            "/home/user/file.txt"
        );
    }

    #[test]
    fn join_linux_path_with_trailing_slash() {
        assert_eq!(
            WslFileBrowser::join_linux_path("/home/user/", "file.txt"),
            "/home/user/file.txt"
        );
    }

    #[test]
    fn join_linux_path_root() {
        assert_eq!(WslFileBrowser::join_linux_path("/", "etc"), "/etc");
    }

    #[test]
    fn map_io_error_not_found() {
        let err = super::map_io_error(
            std::io::Error::new(std::io::ErrorKind::NotFound, "gone"),
            "/home/user/missing",
        );
        assert!(matches!(err, FileError::NotFound(_)));
    }

    #[test]
    fn map_io_error_permission_denied() {
        let err = super::map_io_error(
            std::io::Error::new(std::io::ErrorKind::PermissionDenied, "nope"),
            "/root/secret",
        );
        assert!(matches!(err, FileError::PermissionDenied(_)));
    }

    #[test]
    fn map_io_error_other() {
        let err = super::map_io_error(std::io::Error::other("boom"), "/some/path");
        assert_eq!(err.kind(), crate::errors::FileErrorKind::Failed);
        assert_eq!(err.detail(), "/some/path: boom");
    }

    #[test]
    fn entry_from_metadata_builds_correct_entry() {
        let dir = tempfile::tempdir().unwrap();
        let file_path = dir.path().join("test.txt");
        std::fs::write(&file_path, "hello").unwrap();

        let metadata = std::fs::metadata(&file_path).unwrap();
        let entry = super::entry_from_metadata(
            "test.txt".to_string(),
            "/home/user/test.txt".to_string(),
            &metadata,
            &file_path.to_string_lossy(),
        );

        assert_eq!(entry.name, "test.txt");
        assert_eq!(entry.path, "/home/user/test.txt");
        assert!(!entry.is_directory);
        assert_eq!(entry.size, 5);
        assert!(!entry.modified.is_empty());
        // Permissions are None (UNC paths don't expose Unix permissions)
        assert!(entry.permissions.is_none());
        // A regular file is not a symlink and carries no target.
        assert!(!entry.is_symlink);
        assert_eq!(entry.symlink_target, None);
    }

    #[test]
    fn entry_from_metadata_directory() {
        let dir = tempfile::tempdir().unwrap();
        let sub = dir.path().join("subdir");
        std::fs::create_dir(&sub).unwrap();

        let metadata = std::fs::metadata(&sub).unwrap();
        let entry = super::entry_from_metadata(
            "subdir".to_string(),
            "/home/user/subdir".to_string(),
            &metadata,
            &sub.to_string_lossy(),
        );

        assert_eq!(entry.name, "subdir");
        assert!(entry.is_directory);
        assert!(!entry.is_symlink);
    }

    /// `read_symlink_unc` reports a regular file as a non-link with no target.
    #[test]
    fn read_symlink_unc_regular_file_is_not_link() {
        let dir = tempfile::tempdir().unwrap();
        let file_path = dir.path().join("real.txt");
        std::fs::write(&file_path, "hi").unwrap();

        let (is_symlink, target) = super::read_symlink_unc(&file_path.to_string_lossy());
        assert!(!is_symlink);
        assert_eq!(target, None);
    }

    /// `read_symlink_unc` flags a symlink and reads its target. WSL symlinks
    /// surface as reparse points over the UNC mount; here a real filesystem
    /// symlink stands in. Creating a symlink on Windows needs privilege, so the
    /// test degrades to a no-op if creation is not permitted.
    #[test]
    fn read_symlink_unc_flags_symlink_with_target() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("real.txt");
        std::fs::write(&real, "hi").unwrap();
        let link = dir.path().join("link.txt");

        #[cfg(windows)]
        let created = std::os::windows::fs::symlink_file(&real, &link).is_ok();
        #[cfg(unix)]
        let created = std::os::unix::fs::symlink(&real, &link).is_ok();

        if !created {
            eprintln!("symlink creation not permitted — skipping");
            return;
        }

        let (is_symlink, target) = super::read_symlink_unc(&link.to_string_lossy());
        assert!(is_symlink, "link.txt should be flagged as a symlink");
        assert!(
            target.as_deref().unwrap_or_default().ends_with("real.txt"),
            "target should point at real.txt, got {target:?}"
        );
    }

    // -----------------------------------------------------------------------
    // WslFileBrowser async tests (using tempdir as filesystem stand-in)
    //
    // These tests exercise the FileBrowser trait implementation by creating
    // a WslFileBrowser that points to a tempdir via a synthetic UNC prefix.
    // On non-Windows platforms, the UNC paths won't resolve, so these tests
    // are Windows-only. However, the path conversion and helper logic is
    // tested cross-platform above.
    // -----------------------------------------------------------------------

    #[cfg(windows)]
    mod file_browser_integration {
        use super::super::*;
        use crate::connection::FieldType;
        use crate::files::FileBrowser;

        /// Helper to create a WslFileBrowser that uses a real WSL distribution.
        /// Returns `None` if no WSL distributions are installed.
        fn create_test_browser() -> Option<WslFileBrowser> {
            let wsl = Wsl::new();
            let schema = wsl.settings_schema();
            let distro_field = schema.groups[0]
                .fields
                .iter()
                .find(|f| f.key == "distribution")
                .unwrap();

            if let FieldType::Select { options } = &distro_field.field_type {
                options
                    .first()
                    .map(|o| WslFileBrowser::new(o.value.clone()))
            } else {
                None
            }
        }

        #[tokio::test]
        async fn list_dir_root() {
            let Some(browser) = create_test_browser() else {
                eprintln!("No WSL distributions — skipping");
                return;
            };

            let entries = browser.list_dir("/").await;
            assert!(entries.is_ok(), "list_dir('/') failed: {entries:?}");
            let entries = entries.unwrap();
            // Root should have common directories like etc, home, usr
            assert!(
                entries.iter().any(|e| e.name == "etc"),
                "expected 'etc' in root listing"
            );
        }

        #[tokio::test]
        async fn stat_root() {
            let Some(browser) = create_test_browser() else {
                eprintln!("No WSL distributions — skipping");
                return;
            };

            let stat = browser.stat("/").await;
            assert!(stat.is_ok(), "stat('/') failed: {stat:?}");
            let stat = stat.unwrap();
            assert!(stat.is_directory);
        }

        #[tokio::test]
        async fn read_write_delete_round_trip() {
            let Some(browser) = create_test_browser() else {
                eprintln!("No WSL distributions — skipping");
                return;
            };

            let test_path = "/tmp/termihub_wsl_test_484.txt";
            let data = b"hello from WSL file browser test";

            // Write
            browser
                .write_file(test_path, data)
                .await
                .expect("write_file failed");

            // Read back
            let read_data = browser
                .read_file(test_path)
                .await
                .expect("read_file failed");
            assert_eq!(read_data, data);

            // Stat
            let stat = browser.stat(test_path).await.expect("stat failed");
            assert_eq!(stat.name, "termihub_wsl_test_484.txt");
            assert!(!stat.is_directory);
            assert_eq!(stat.size, data.len() as u64);

            // Delete
            browser.delete(test_path).await.expect("delete failed");

            // Verify deleted
            let result = browser.stat(test_path).await;
            assert!(result.is_err());
        }

        #[tokio::test]
        async fn rename_file() {
            let Some(browser) = create_test_browser() else {
                eprintln!("No WSL distributions — skipping");
                return;
            };

            let from = "/tmp/termihub_wsl_rename_from_484.txt";
            let to = "/tmp/termihub_wsl_rename_to_484.txt";

            browser
                .write_file(from, b"rename test")
                .await
                .expect("write failed");

            browser.rename(from, to).await.expect("rename failed");

            // Original should be gone
            assert!(browser.stat(from).await.is_err());

            // New path should exist
            let data = browser.read_file(to).await.expect("read failed");
            assert_eq!(data, b"rename test");

            // Cleanup
            browser.delete(to).await.ok();
        }

        #[tokio::test]
        async fn list_dir_nonexistent_returns_error() {
            let Some(browser) = create_test_browser() else {
                eprintln!("No WSL distributions — skipping");
                return;
            };

            let result = browser.list_dir("/nonexistent_dir_termihub_484").await;
            assert!(result.is_err());
        }

        #[tokio::test]
        async fn read_nonexistent_returns_error() {
            let Some(browser) = create_test_browser() else {
                eprintln!("No WSL distributions — skipping");
                return;
            };

            let result = browser
                .read_file("/nonexistent_file_termihub_484.txt")
                .await;
            assert!(result.is_err());
        }

        #[tokio::test]
        async fn list_dir_returns_linux_paths() {
            let Some(browser) = create_test_browser() else {
                eprintln!("No WSL distributions — skipping");
                return;
            };

            let entries = browser.list_dir("/").await.expect("list_dir failed");
            for entry in &entries {
                assert!(
                    entry.path.starts_with('/'),
                    "expected Linux path starting with '/', got: {}",
                    entry.path
                );
                assert!(
                    !entry.path.contains('\\'),
                    "path should not contain backslashes: {}",
                    entry.path
                );
            }
        }

        #[tokio::test]
        async fn list_dir_sorts_directories_first() {
            let Some(browser) = create_test_browser() else {
                eprintln!("No WSL distributions — skipping");
                return;
            };

            let entries = browser.list_dir("/").await.expect("list_dir failed");
            // Find the transition point from directories to files
            let mut seen_file = false;
            for entry in &entries {
                if !entry.is_directory {
                    seen_file = true;
                } else if seen_file {
                    panic!(
                        "directory '{}' appeared after a file in sorted listing",
                        entry.name
                    );
                }
            }
        }
    }

    // -----------------------------------------------------------------------
    // Integration tests (spawn real WSL) — Windows-only
    // -----------------------------------------------------------------------

    #[cfg(windows)]
    #[tokio::test]
    async fn connect_and_receive_output() {
        let wsl = Wsl::new();
        let schema = wsl.settings_schema();

        // Find the distribution field and get the first option.
        let distro_field = schema.groups[0]
            .fields
            .iter()
            .find(|f| f.key == "distribution")
            .unwrap();

        let distro = if let FieldType::Select { options } = &distro_field.field_type {
            if options.is_empty() {
                eprintln!("No WSL distributions installed — skipping integration test");
                return;
            }
            options[0].value.clone()
        } else {
            panic!("expected Select field type for distribution");
        };

        let mut wsl = Wsl::new();
        let settings = serde_json::json!({ "distribution": distro });

        wsl.connect(settings).await.expect("connect failed");
        assert!(wsl.is_connected());

        let mut rx = wsl.subscribe_output();

        wsl.write(b"echo HELLO_WSL_TERMIHUB\n")
            .expect("write failed");

        let mut output = Vec::new();
        let deadline = tokio::time::Duration::from_secs(5);
        let result = tokio::time::timeout(deadline, async {
            while let Some(chunk) = rx.recv().await {
                output.extend_from_slice(&chunk);
                let text = String::from_utf8_lossy(&output);
                if text.contains("HELLO_WSL_TERMIHUB") {
                    return true;
                }
            }
            false
        })
        .await;

        assert!(
            result.unwrap_or(false),
            "expected HELLO_WSL_TERMIHUB in output, got: {}",
            String::from_utf8_lossy(&output)
        );

        wsl.resize(120, 40).expect("resize failed");

        wsl.disconnect().await.expect("disconnect failed");
        assert!(!wsl.is_connected());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn connect_already_connected_fails() {
        let wsl_instance = Wsl::new();
        let schema = wsl_instance.settings_schema();
        let distro_field = schema.groups[0]
            .fields
            .iter()
            .find(|f| f.key == "distribution")
            .unwrap();

        let distro = if let FieldType::Select { options } = &distro_field.field_type {
            if options.is_empty() {
                eprintln!("No WSL distributions installed — skipping integration test");
                return;
            }
            options[0].value.clone()
        } else {
            panic!("expected Select field type for distribution");
        };

        let mut wsl = Wsl::new();
        let settings = serde_json::json!({ "distribution": distro });

        wsl.connect(settings.clone()).await.expect("first connect");
        let result = wsl.connect(settings).await;
        assert!(result.is_err());

        wsl.disconnect().await.ok();
    }

    /// Verify that OSC 7 CWD sequences are emitted after each bash prompt in
    /// WSL sessions.  With the silent init-file approach the setup is invisible
    /// (no echo), so we check for the actual OSC 7 escape bytes (`ESC ] 7 ;`)
    /// in the PTY output triggered by sending a newline to bash.
    #[cfg(windows)]
    #[tokio::test]
    async fn osc7_setup_injected_for_wsl() {
        let wsl_instance = Wsl::new();
        let schema = wsl_instance.settings_schema();
        let distro_field = schema.groups[0]
            .fields
            .iter()
            .find(|f| f.key == "distribution")
            .unwrap();

        let distro = if let FieldType::Select { options } = &distro_field.field_type {
            if options.is_empty() {
                eprintln!("No WSL distributions installed — skipping OSC 7 injection test");
                return;
            }
            options[0].value.clone()
        } else {
            panic!("expected Select field type for distribution");
        };

        let mut wsl = Wsl::new();
        let settings = serde_json::json!({ "distribution": distro });

        wsl.connect(settings).await.expect("connect failed");
        let mut rx = wsl.subscribe_output();

        // Explicitly emit OSC 7 followed by a sentinel echo.  This bypasses
        // PROMPT_COMMAND timing and tests the full path:
        //   bash alive → command runs → OSC 7 bytes → ConPTY → PTY reader → channel.
        // The sentinel ("__OSC7_DONE__") lets us distinguish two failure modes:
        //   1. Sentinel found, no OSC 7  → ConPTY consumed the OSC 7 bytes (real bug).
        //   2. Neither found             → bash unresponsive (WSL resource exhaustion).
        let _ = wsl.write(b"printf '\\033]7;file:///termihub_test\\007'; echo __OSC7_DONE__\n");

        let mut output = Vec::new();
        let deadline = tokio::time::Duration::from_secs(12);
        let _ = tokio::time::timeout(deadline, async {
            while let Some(chunk) = rx.recv().await {
                output.extend_from_slice(&chunk);
                let text = String::from_utf8_lossy(&output);
                // Stop early once we have both or the sentinel (no point waiting more).
                if output.windows(4).any(|w| w == b"\x1b]7;") || text.contains("__OSC7_DONE__") {
                    return;
                }
            }
        })
        .await;

        let output_text = String::from_utf8_lossy(&output);

        // Skip on known WSL service error strings (crash / resource exhaustion).
        if output_text.contains("E_UNEXPECTED")
            || output_text.contains("Wsl/Service")
            || output_text.contains("Fehler")
        {
            eprintln!("WSL service error — skipping OSC 7 test (resource exhaustion)");
            wsl.disconnect().await.ok();
            return;
        }

        // The sentinel "__OSC7_DONE__" appears in the PTY echo of the command
        // (once) and then again as the actual output of `echo __OSC7_DONE__`
        // (a second time) when bash executes it.  If we see it only once, bash
        // never ran the command — WSL was unresponsive under parallel load.
        let sentinel_count = output_text.matches("__OSC7_DONE__").count();
        if sentinel_count < 2 {
            eprintln!(
                "bash unresponsive (sentinel seen {sentinel_count}× < 2) — skipping OSC 7 test"
            );
            wsl.disconnect().await.ok();
            return;
        }

        // Bash ran the command; verify OSC 7 bytes made it through ConPTY.
        assert!(
            output.windows(4).any(|w| w == b"\x1b]7;"),
            "bash ran printf but OSC 7 bytes missing — ConPTY may be consuming them.\
             \noutput: {:?}",
            output_text
        );

        wsl.disconnect().await.ok();
    }

    #[cfg(windows)]
    #[test]
    fn schema_distribution_options_not_empty_on_wsl_host() {
        let wsl = Wsl::new();
        let schema = wsl.settings_schema();
        let distro_field = schema.groups[0]
            .fields
            .iter()
            .find(|f| f.key == "distribution")
            .unwrap();
        if let FieldType::Select { options } = &distro_field.field_type {
            // This test only passes if WSL is installed with at least one distro.
            // On CI without WSL it will be empty, which is acceptable.
            if !options.is_empty() {
                assert!(
                    options.iter().all(|o| !o.value.is_empty()),
                    "distribution options should have non-empty values"
                );
            }
        } else {
            panic!("expected Select field type for distribution");
        }
    }

    #[cfg(windows)]
    #[test]
    fn validation_valid_settings_passes() {
        let wsl = Wsl::new();
        let schema = wsl.settings_schema();
        let distro_field = schema.groups[0]
            .fields
            .iter()
            .find(|f| f.key == "distribution")
            .unwrap();

        if let FieldType::Select { options } = &distro_field.field_type {
            if let Some(first) = options.first() {
                let settings = serde_json::json!({ "distribution": first.value });
                let errors = validate_settings(&schema, &settings);
                assert!(errors.is_empty(), "errors: {errors:?}");
            }
        }
    }

    // -----------------------------------------------------------------------
    // windows_path_to_wsl_path
    // -----------------------------------------------------------------------

    // -----------------------------------------------------------------------
    // windows_path_to_wsl_path
    // -----------------------------------------------------------------------

    #[cfg(windows)]
    #[test]
    fn wsl_path_basic_c_drive() {
        let result = windows_path_to_wsl_path(r"C:\Users\foo\bar.sh");
        assert_eq!(result, Some("/mnt/c/Users/foo/bar.sh".to_string()));
    }

    #[cfg(windows)]
    #[test]
    fn wsl_path_lowercase_drive() {
        let result = windows_path_to_wsl_path(r"d:\tmp\file.sh");
        assert_eq!(result, Some("/mnt/d/tmp/file.sh".to_string()));
    }

    #[cfg(windows)]
    #[test]
    fn wsl_path_drive_root() {
        let result = windows_path_to_wsl_path(r"C:\");
        assert!(result.is_some(), "drive root should produce a /mnt/ path");
        assert!(
            result.unwrap().starts_with("/mnt/c"),
            "drive root should start with /mnt/c"
        );
    }

    #[cfg(windows)]
    #[test]
    fn wsl_path_invalid_no_drive() {
        let result = windows_path_to_wsl_path("/unix/style/path");
        assert!(result.is_none(), "unix-style path should return None");
    }
}
