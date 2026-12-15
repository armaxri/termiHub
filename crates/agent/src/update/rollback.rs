//! Keep the previous agent binary through a self-update, and put it back when
//! the new binary does not come up (#3064, #7667).
//!
//! The self-apply swaps the running binary and re-execs it. Three things guard
//! that swap:
//!
//! 1. **The backup.** The running binary is copied to `<exe>.previous` first.
//!    The desktop's deploy keeps its backup under the same name
//!    ([`AGENT_BACKUP_SUFFIX`]), so its leftover-backup recovery also repairs a
//!    self-update whose new binary never runs any code (a `dyld` failure).
//! 2. **The start probe.** Before the re-exec, `<new> --version` must print an
//!    agent version within [`PROBE_TIMEOUT`]. A binary that cannot start at all
//!    is caught here and the previous one is restored, with no exec.
//! 3. **The boot check.** Right before the re-exec, `<exe>.update-boot` records
//!    the new binary's SHA-256 and the PID that execs it. The new agent removes
//!    the check (and the backup) once it is healthy, see
//!    [`cleanup_stale_update_backup`]. When a start of the `--stdio` or
//!    `--listen` worker finds the check still armed for a PID that is gone, the
//!    first start died before it was healthy (a panic in startup or a state
//!    migration). [`guard_update_boot`] then restores `.previous` and execs it
//!    with the same arguments.
//!
//! The check only ever acts on the binary it was armed for: a marker whose
//! digest does not match the installed binary (the desktop deployed another
//! one since) is dropped, and the backup is left alone.

use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::Context;
use serde::{Deserialize, Serialize};
use termihub_core::agent_release_asset::AGENT_BACKUP_SUFFIX;
use tracing::{debug, info, warn};

use crate::state::persistence::AgentState;

/// Suffix of the boot check written next to the binary (`<exe>.update-boot`).
const BOOT_MARKER_SUFFIX: &str = ".update-boot";

/// Name the self-update backup had before #7667. Removed when found.
const LEGACY_BACKUP_SUFFIX: &str = ".backup";

/// How long the start probe waits for `<new> --version`. Generous: the first
/// exec of a new binary on macOS is held while the system assesses it.
pub(super) const PROBE_TIMEOUT: Duration = Duration::from_secs(30);

/// `<exe><suffix>`, a sibling of `exe`.
fn sibling(exe: &Path, suffix: &str) -> PathBuf {
    let mut name = exe
        .file_name()
        .map(|n| n.to_os_string())
        .unwrap_or_default();
    name.push(suffix);
    exe.with_file_name(name)
}

/// Path of the backup kept for the agent binary at `exe`: `<exe>.previous`.
///
/// A fixed name: there is only one live binary, and both the new agent and the
/// desktop must find the backup without knowing a random name.
pub(super) fn backup_path_for(exe: &Path) -> PathBuf {
    sibling(exe, AGENT_BACKUP_SUFFIX)
}

/// Path of the boot check for the agent binary at `exe`.
pub(super) fn boot_marker_path_for(exe: &Path) -> PathBuf {
    sibling(exe, BOOT_MARKER_SUFFIX)
}

/// The armed boot check: which binary was exec'd, and by which process.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct BootMarker {
    /// Lowercase-hex SHA-256 of the new binary.
    pub sha256: String,
    /// PID of the process that exec'd it (an exec keeps the PID).
    pub pid: u32,
}

/// Read the boot check at `marker`; `None` when absent or unreadable.
pub(super) fn read_boot_marker(marker: &Path) -> Option<BootMarker> {
    let bytes = std::fs::read(marker).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Arm the boot check for the binary at `exe`, whose digest is `sha256`,
/// about to be exec'd by `pid`.
pub(super) fn arm_boot_check(exe: &Path, sha256: &str, pid: u32) -> anyhow::Result<()> {
    let marker = BootMarker {
        sha256: sha256.trim().to_ascii_lowercase(),
        pid,
    };
    let path = boot_marker_path_for(exe);
    crate::fs::write_atomic(&path, serde_json::to_vec(&marker)?)
        .with_context(|| format!("arm the update boot check at {}", path.display()))
}

fn remove_quietly(path: &Path) {
    match std::fs::remove_file(path) {
        Ok(()) => debug!("Removed {}", path.display()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => warn!("Could not remove {}: {e}", path.display()),
    }
}

/// Lowercase-hex SHA-256 of the file at `path`.
fn file_sha256(path: &Path) -> Option<String> {
    use sha2::{Digest, Sha256};
    let mut file = std::fs::File::open(path).ok()?;
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher).ok()?;
    Some(hex::encode(hasher.finalize()))
}

/// The boot check armed for exactly the binary at `exe`, if any. A marker that
/// is unreadable or was armed for other bytes is removed.
fn marker_for_this_binary(exe: &Path) -> Option<BootMarker> {
    let path = boot_marker_path_for(exe);
    if !path.exists() {
        return None;
    }
    let marker = read_boot_marker(&path).filter(|m| file_sha256(exe).as_ref() == Some(&m.sha256));
    if marker.is_none() {
        debug!("Dropping an update boot check that is not for this binary");
        remove_quietly(&path);
    }
    marker
}

/// What a starting worker does about an armed boot check.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum BootVerdict {
    /// Start normally.
    Proceed,
    /// The new binary's first start died before it was healthy: restore the
    /// previous binary.
    RollBack,
}

/// Decide whether the binary at `exe`, starting as `own_pid`, must roll back.
///
/// It rolls back only when a boot check is armed for these exact bytes, a
/// backup exists, and the PID that exec'd them is neither this process nor
/// still running (another worker may legitimately be mid-start).
pub(super) fn boot_verdict(
    exe: &Path,
    own_pid: u32,
    is_alive: impl Fn(u32) -> bool,
) -> BootVerdict {
    let Some(marker) = marker_for_this_binary(exe) else {
        return BootVerdict::Proceed;
    };
    if !backup_path_for(exe).exists() {
        remove_quietly(&boot_marker_path_for(exe));
        return BootVerdict::Proceed;
    }
    if marker.pid == own_pid || is_alive(marker.pid) {
        return BootVerdict::Proceed;
    }
    BootVerdict::RollBack
}

/// Whether a process with `pid` exists.
pub(super) fn pid_is_alive(pid: u32) -> bool {
    let Ok(raw) = i32::try_from(pid) else {
        return false;
    };
    if raw <= 0 {
        return false;
    }
    match nix::sys::signal::kill(nix::unistd::Pid::from_raw(raw), None) {
        Ok(()) => true,
        Err(errno) => errno == nix::errno::Errno::EPERM,
    }
}

/// Restore the previous binary over the failed new one at `exe` and disarm
/// the boot check. The staged update that failed (same digest) is dropped from
/// the state at `state_path`, so the next idle does not apply it again.
pub(super) fn roll_back(exe: &Path, state_path: &Path) -> anyhow::Result<()> {
    let marker = read_boot_marker(&boot_marker_path_for(exe));
    restore_backup(&backup_path_for(exe), exe)?;
    remove_quietly(&boot_marker_path_for(exe));
    let Some(marker) = marker else {
        return Ok(());
    };
    let is_failed = |s: &AgentState| {
        s.update.pending_update.as_ref().is_some_and(|p| {
            p.expected_sha256
                .as_deref()
                .is_some_and(|d| d.trim().eq_ignore_ascii_case(&marker.sha256))
        })
    };
    if state_path.exists() && is_failed(&AgentState::load_from(state_path)) {
        AgentState::mutate_locked(state_path, |s| {
            if is_failed(s) {
                s.update.pending_update = None;
            }
        });
        warn!("Dropped the staged agent update that failed to start");
    }
    Ok(())
}

/// Startup guard for the `--stdio` and `--listen` workers: when the running
/// binary is a self-applied update whose first start died before it was
/// healthy, restore the previous binary and exec it with the same arguments.
///
/// Returns `Ok(())` to start normally. On a rollback it only returns when the
/// exec of the restored binary failed.
pub fn guard_update_boot() -> anyhow::Result<()> {
    let Ok(exe) = std::env::current_exe() else {
        return Ok(());
    };
    if boot_verdict(&exe, std::process::id(), pid_is_alive) == BootVerdict::Proceed {
        return Ok(());
    }
    warn!(
        "The updated agent at {} did not start up last time; restoring the previous agent",
        exe.display()
    );
    roll_back(&exe, &AgentState::default_path())?;
    Err(reexec(&exe))
}

/// Remove the self-update backup once the new agent is healthy.
///
/// Called when the worker's session manager is up. The backup and the boot
/// check go only when the check was armed for this binary — a backup the
/// desktop's deploy is holding is never touched. The pre-#7667 `<exe>.backup`
/// is removed when found. Best effort: failures are logged, never fatal.
pub fn cleanup_stale_update_backup(exe: &Path) {
    remove_quietly(&sibling(exe, LEGACY_BACKUP_SUFFIX));
    if marker_for_this_binary(exe).is_some() {
        info!("The updated agent started up; removing the previous binary");
        remove_quietly(&backup_path_for(exe));
        remove_quietly(&boot_marker_path_for(exe));
    }
}

/// Copy the running binary at `current` to `backup` (overwriting a stale one),
/// keeping its contents and mode. A copy keeps `current` in place, so the live
/// swap never has a window without a target.
pub(super) fn back_up_current_binary(current: &Path, backup: &Path) -> anyhow::Result<()> {
    std::fs::copy(current, backup).with_context(|| {
        format!(
            "copy current binary {} -> backup {}",
            current.display(),
            backup.display()
        )
    })?;
    Ok(())
}

/// Move the backup at `backup` over `dst`, atomically (a same-directory
/// rename, so `dst` is never absent). Consumes the backup.
pub(super) fn restore_backup(backup: &Path, dst: &Path) -> anyhow::Result<()> {
    std::fs::rename(backup, dst)
        .with_context(|| format!("restore backup {} over {}", backup.display(), dst.display()))
}

/// Run `<exe> --version` and require an agent version line within `timeout`.
pub(super) fn probe_starts(exe: &Path, timeout: Duration) -> anyhow::Result<()> {
    use std::io::Read;
    use std::process::{Command, Stdio};

    let mut child = Command::new(exe)
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .with_context(|| format!("run {} --version", exe.display()))?;
    let deadline = std::time::Instant::now() + timeout;
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if std::time::Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            anyhow::bail!(
                "{} --version did not finish within {timeout:?}",
                exe.display()
            );
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let mut out = String::new();
    if let Some(mut stdout) = child.stdout.take() {
        let _ = stdout.read_to_string(&mut out);
    }
    if !status.success() || !out.starts_with("termihub-agent ") {
        anyhow::bail!(
            "{} --version exited with {status} and printed {:?}",
            exe.display(),
            out.trim()
        );
    }
    Ok(())
}

/// Swap the `verified` copy over `current`, prove it starts, arm the boot
/// check and exec it.
///
/// `probe` and `exec` are the start probe and the re-exec; production passes
/// [`probe_starts`] and `reexec`. `exec` replaces the process image on success
/// and so only returns its error. Whenever this returns, `current` holds the
/// previous binary again (or the error says it could not be restored).
pub(super) fn swap_and_reexec(
    verified: tempfile::NamedTempFile,
    current: &Path,
    sha256: &str,
    probe: impl FnOnce(&Path) -> anyhow::Result<()>,
    exec: impl FnOnce(&Path) -> anyhow::Error,
) -> anyhow::Result<()> {
    let backup = backup_path_for(current);
    back_up_current_binary(current, &backup)
        .with_context(|| format!("back up current agent binary at {}", current.display()))?;

    if let Err(e) = super::apply::install_verified(verified, current)
        .with_context(|| format!("replace agent binary at {}", current.display()))
    {
        // `current` still holds the old binary: drop the backup.
        remove_quietly(&backup);
        return Err(e);
    }

    let failure = match probe(current) {
        Err(e) => e.context("the updated agent did not start"),
        Ok(()) => match arm_boot_check(current, sha256, std::process::id()) {
            Err(e) => e,
            Ok(()) => {
                let err = exec(current);
                remove_quietly(&boot_marker_path_for(current));
                err
            }
        },
    };
    restore_after_failure(&backup, current, failure)
}

/// Put the previous binary back after the update failed with `failure`.
fn restore_after_failure(
    backup: &Path,
    current: &Path,
    failure: anyhow::Error,
) -> anyhow::Result<()> {
    match restore_backup(backup, current) {
        Ok(()) => {
            info!(
                "{failure:#}; restored the previous working binary at {}",
                current.display()
            );
            Err(failure)
        }
        Err(restore_err) => {
            warn!(
                "{failure:#}, and restoring the backup binary ALSO failed: {restore_err:#}; \
                 on-disk agent at {} may be the un-runnable new binary",
                current.display()
            );
            Err(failure.context(format!(
                "backup restore also failed ({restore_err:#}); on-disk agent at {} may be \
                 un-runnable",
                current.display()
            )))
        }
    }
}

/// Re-exec `exe` with this process's arguments. Only returns on failure.
///
/// A plain `execv(2)`, **not** `std::process::Command::exec`: the latter calls
/// `execvp(3)`, which on `ENOEXEC` retries the file under `/bin/sh`. That
/// "exec" succeeds, the shell refuses the binary and exits, and the agent is
/// gone without the restore ever running (#3064).
pub(super) fn reexec(exe: &Path) -> anyhow::Error {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let inner = || -> anyhow::Result<std::convert::Infallible> {
        let path = CString::new(exe.as_os_str().as_bytes()).context("NUL in path")?;
        // argv[0] is the executable path, then the original arguments.
        let mut argv = vec![path.clone()];
        for arg in std::env::args_os().skip(1) {
            argv.push(CString::new(arg.as_bytes()).context("NUL in argument")?);
        }
        Ok(nix::unistd::execv(&path, &argv).map_err(std::io::Error::from)?)
    };
    match inner() {
        Ok(never) => match never {},
        Err(e) => anyhow::anyhow!("re-exec of {} failed: {e:#}", exe.display()),
    }
}

#[cfg(test)]
#[path = "rollback_tests.rs"]
mod tests;
