//! Tests for the self-update backup and the post-exec rollback (#7667).

use super::*;

use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::time::Duration;

use crate::state::persistence::{AgentState, PendingUpdate};

const PROBE_TIMEOUT: Duration = Duration::from_secs(10);

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(bytes))
}

/// Write an executable shell script to `path`.
fn write_script(path: &Path, body: &str) {
    std::fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

/// A stand-in agent binary that prints `termihub-agent <version>`.
fn agent_script(version: &str) -> String {
    format!("#!/bin/sh\necho \"termihub-agent {version}\"\n")
}

/// The staged, verified copy the apply path hands to the swap.
fn verified_copy(dir: &Path, bytes: &[u8]) -> tempfile::NamedTempFile {
    let mut file = tempfile::NamedTempFile::new_in(dir).unwrap();
    file.write_all(bytes).unwrap();
    file
}

/// What `<exe> --version` prints, or `None` when it does not run.
fn run_version(exe: &Path) -> Option<String> {
    let out = std::process::Command::new(exe)
        .arg("--version")
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// A PID that belonged to a process which has exited and been reaped.
fn dead_pid() -> u32 {
    let mut child = std::process::Command::new("true").spawn().unwrap();
    let pid = child.id();
    child.wait().unwrap();
    pid
}

/// The installed binary, its backup and its boot marker in a fresh dir.
struct Install {
    _dir: tempfile::TempDir,
    exe: PathBuf,
    backup: PathBuf,
    marker: PathBuf,
}

fn install(installed: &[u8]) -> Install {
    let dir = tempfile::tempdir().unwrap();
    let exe = dir.path().join("termihub-agent");
    std::fs::write(&exe, installed).unwrap();
    std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
    let backup = backup_path_for(&exe);
    let marker = boot_marker_path_for(&exe);
    Install {
        _dir: dir,
        exe,
        backup,
        marker,
    }
}

// ── One backup name for the agent and the desktop ─────────────────────

#[test]
fn backup_name_is_the_desktops_previous_suffix() {
    let exe = Path::new("/opt/termihub/termihub-agent");
    assert_eq!(
        backup_path_for(exe),
        PathBuf::from(format!(
            "/opt/termihub/termihub-agent{}",
            termihub_core::agent_release_asset::AGENT_BACKUP_SUFFIX
        ))
    );
    assert_eq!(
        backup_path_for(exe),
        PathBuf::from("/opt/termihub/termihub-agent.previous"),
        "the desktop's recovery probes `<path>.previous`"
    );
}

#[test]
fn back_up_current_binary_copies_bytes_and_keeps_the_original() {
    let i = install(b"WORKING-BINARY");
    back_up_current_binary(&i.exe, &i.backup).unwrap();
    assert_eq!(std::fs::read(&i.backup).unwrap(), b"WORKING-BINARY");
    assert!(i.exe.exists(), "a copy, not a move");
}

#[test]
fn restore_backup_restores_the_original_bytes_and_consumes_the_backup() {
    let i = install(b"BAD-NEW-BINARY");
    std::fs::write(&i.backup, b"GOOD-OLD-BINARY").unwrap();
    restore_backup(&i.backup, &i.exe).unwrap();
    assert_eq!(std::fs::read(&i.exe).unwrap(), b"GOOD-OLD-BINARY");
    assert!(!i.backup.exists());
}

// ── The swap: probe before the exec ────────────────────────────────────

#[test]
fn new_binary_that_exits_at_once_is_rolled_back_and_the_old_version_runs_again() {
    let i = install(agent_script("1.0.0").as_bytes());
    let new = b"#!/bin/sh\nexit 1\n";
    let verified = verified_copy(i.exe.parent().unwrap(), new);

    let err = swap_and_reexec(
        verified,
        &i.exe,
        &sha256_hex(new),
        |exe| probe_starts(exe, PROBE_TIMEOUT),
        |_| panic!("a binary that does not start must never be exec'd"),
    )
    .expect_err("an update that does not start must fail");

    assert!(
        format!("{err:#}").contains("did not start"),
        "the error says why: {err:#}"
    );
    assert_eq!(
        run_version(&i.exe).as_deref(),
        Some("termihub-agent 1.0.0"),
        "the previous agent must run again"
    );
    assert!(!i.backup.exists(), "the backup was moved back");
    assert!(!i.marker.exists(), "no boot check is left armed");
}

#[test]
fn probe_refuses_a_binary_that_is_not_an_agent() {
    let i = install(b"#!/bin/sh\necho hello\n");
    assert!(probe_starts(&i.exe, PROBE_TIMEOUT).is_err());
}

#[test]
fn probe_refuses_a_binary_that_hangs() {
    let i = install(b"#!/bin/sh\nsleep 30\n");
    let started = std::time::Instant::now();
    assert!(probe_starts(&i.exe, Duration::from_millis(300)).is_err());
    assert!(
        started.elapsed() < Duration::from_secs(10),
        "killed at the timeout"
    );
}

#[test]
fn healthy_new_binary_is_exec_d_with_the_boot_check_armed() {
    let i = install(agent_script("1.0.0").as_bytes());
    let new = agent_script("2.0.0");
    let digest = sha256_hex(new.as_bytes());
    let verified = verified_copy(i.exe.parent().unwrap(), new.as_bytes());

    let mut seen = None;
    let err = swap_and_reexec(
        verified,
        &i.exe,
        &digest,
        |exe| probe_starts(exe, PROBE_TIMEOUT),
        |exe| {
            seen = Some((
                run_version(exe),
                std::fs::read(&i.backup).ok(),
                read_boot_marker(&i.marker),
            ));
            anyhow::anyhow!("simulated exec failure")
        },
    )
    .expect_err("a returning exec is a failure");

    let (version, backup, marker) = seen.expect("the new binary was exec'd");
    assert_eq!(version.as_deref(), Some("termihub-agent 2.0.0"));
    assert_eq!(
        backup.as_deref(),
        Some(agent_script("1.0.0").as_bytes()),
        "the previous binary is kept as `.previous` across the exec"
    );
    let marker = marker.expect("the boot check is armed before the exec");
    assert_eq!(marker.sha256, digest);
    assert_eq!(marker.pid, std::process::id());

    // The exec "failed": the previous binary is back and nothing is armed.
    assert!(format!("{err:#}").contains("simulated exec failure"));
    assert_eq!(run_version(&i.exe).as_deref(), Some("termihub-agent 1.0.0"));
    assert!(!i.backup.exists());
    assert!(!i.marker.exists());
}

// ── The boot check on the next start ───────────────────────────────────

fn armed(new: &[u8], pid: u32) -> Install {
    let i = install(new);
    std::fs::write(&i.backup, agent_script("1.0.0")).unwrap();
    std::fs::set_permissions(&i.backup, std::fs::Permissions::from_mode(0o755)).unwrap();
    arm_boot_check(&i.exe, &sha256_hex(new), pid).unwrap();
    i
}

#[test]
fn no_marker_means_no_rollback() {
    let i = install(b"AGENT");
    std::fs::write(&i.backup, b"DESKTOP-BACKUP").unwrap();
    assert_eq!(boot_verdict(&i.exe, 1, |_| false), BootVerdict::Proceed);
    assert!(i.backup.exists(), "the desktop's own backup is not touched");
}

#[test]
fn boot_whose_process_died_before_it_was_healthy_rolls_back() {
    let pid = dead_pid();
    let i = armed(b"NEW-AGENT", pid);
    assert_eq!(
        boot_verdict(&i.exe, std::process::id(), pid_is_alive),
        BootVerdict::RollBack
    );
}

#[test]
fn the_re_exec_d_process_itself_proceeds() {
    let i = armed(b"NEW-AGENT", 4242);
    assert_eq!(boot_verdict(&i.exe, 4242, |_| false), BootVerdict::Proceed);
    assert!(i.marker.exists(), "still armed until it is healthy");
}

#[test]
fn a_second_worker_while_the_first_boot_runs_proceeds() {
    let i = armed(b"NEW-AGENT", 4242);
    assert_eq!(
        boot_verdict(&i.exe, 7, |pid| pid == 4242),
        BootVerdict::Proceed
    );
    assert!(i.marker.exists());
}

#[test]
fn a_marker_for_another_binary_is_dropped_and_the_backup_kept() {
    let i = armed(b"NEW-AGENT", 4242);
    std::fs::write(&i.exe, b"DEPLOYED-BY-THE-DESKTOP").unwrap();
    assert_eq!(boot_verdict(&i.exe, 7, |_| false), BootVerdict::Proceed);
    assert!(!i.marker.exists(), "a stale marker is removed");
    assert!(i.backup.exists(), "a backup it does not own is kept");
}

#[test]
fn a_marker_without_a_backup_is_dropped() {
    let i = armed(b"NEW-AGENT", 4242);
    std::fs::remove_file(&i.backup).unwrap();
    assert_eq!(boot_verdict(&i.exe, 7, |_| false), BootVerdict::Proceed);
    assert!(!i.marker.exists());
}

#[test]
fn a_garbled_marker_is_dropped() {
    let i = armed(b"NEW-AGENT", 4242);
    std::fs::write(&i.marker, b"{not json").unwrap();
    assert_eq!(boot_verdict(&i.exe, 7, |_| false), BootVerdict::Proceed);
    assert!(!i.marker.exists());
}

fn pending(sha256: &str) -> PendingUpdate {
    PendingUpdate {
        version: "9.9.9".to_string(),
        binary_path: "/nonexistent/termihub-agent".to_string(),
        staged_at: "2026-12-15T00:00:00Z".to_string(),
        expected_sha256: Some(sha256.to_string()),
        signature: None,
        pinned_version: None,
        held: false,
    }
}

#[test]
fn roll_back_restores_the_previous_binary_and_drops_the_failed_update() {
    let new = b"#!/bin/sh\nexit 1\n";
    let i = armed(new, dead_pid());
    let state_dir = tempfile::tempdir().unwrap();
    let state_path = state_dir.path().join("state.json");
    let mut state = AgentState::default();
    state.update.pending_update = Some(pending(&sha256_hex(new).to_uppercase()));
    state.save_to(&state_path);

    roll_back(&i.exe, &state_path).unwrap();

    assert_eq!(
        run_version(&i.exe).as_deref(),
        Some("termihub-agent 1.0.0"),
        "the previous agent runs again"
    );
    assert!(!i.backup.exists());
    assert!(!i.marker.exists());
    assert!(
        AgentState::load_from(&state_path)
            .update
            .pending_update
            .is_none(),
        "the update that failed to start is not re-applied on the next idle"
    );
    assert!(
        AgentState::load_from(&state_path)
            .update
            .is_rolled_back(&sha256_hex(new)),
        "the digest is remembered so the self-update poll does not stage it again"
    );
}

#[test]
fn roll_back_keeps_a_different_pending_update() {
    let i = armed(b"NEW-AGENT", dead_pid());
    let state_dir = tempfile::tempdir().unwrap();
    let state_path = state_dir.path().join("state.json");
    let mut state = AgentState::default();
    state.update.pending_update = Some(pending("00ff"));
    state.save_to(&state_path);

    roll_back(&i.exe, &state_path).unwrap();

    assert!(AgentState::load_from(&state_path)
        .update
        .pending_update
        .is_some());
}

#[test]
fn roll_back_without_state_writes_none() {
    let i = armed(b"NEW-AGENT", dead_pid());
    let state_dir = tempfile::tempdir().unwrap();
    let state_path = state_dir.path().join("state.json");
    roll_back(&i.exe, &state_path).unwrap();
    assert!(!state_path.exists());
}

#[test]
fn pid_liveness() {
    assert!(pid_is_alive(std::process::id()));
    assert!(!pid_is_alive(dead_pid()));
    assert!(!pid_is_alive(0));
    assert!(!pid_is_alive(u32::MAX));
}

// ── A healthy boot cleans up ───────────────────────────────────────────

#[test]
fn healthy_update_removes_the_backup_and_the_marker() {
    let i = armed(b"NEW-AGENT", 4242);
    cleanup_stale_update_backup(&i.exe);
    assert!(!i.backup.exists(), "the backup is no longer needed");
    assert!(!i.marker.exists());
    assert_eq!(std::fs::read(&i.exe).unwrap(), b"NEW-AGENT");
}

#[test]
fn healthy_start_without_an_update_keeps_the_desktops_backup() {
    let i = install(b"AGENT");
    std::fs::write(&i.backup, b"DESKTOP-BACKUP").unwrap();
    let legacy = i.exe.with_file_name("termihub-agent.backup");
    std::fs::write(&legacy, b"OLD-SELF-UPDATE-BACKUP").unwrap();

    cleanup_stale_update_backup(&i.exe);

    assert!(
        i.backup.exists(),
        "a backup this agent did not make is kept"
    );
    assert!(!legacy.exists(), "the old `.backup` name is cleaned up");
    // A second call is a no-op, never an error.
    cleanup_stale_update_backup(&i.exe);
}

#[test]
fn healthy_start_of_another_binary_keeps_the_backup() {
    let i = armed(b"NEW-AGENT", 4242);
    std::fs::write(&i.exe, b"DEPLOYED-BY-THE-DESKTOP").unwrap();
    cleanup_stale_update_backup(&i.exe);
    assert!(i.backup.exists());
    assert!(!i.marker.exists());
}

#[test]
fn script_helper_writes_an_executable() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("s");
    write_script(&p, "echo termihub-agent 3.0.0");
    assert_eq!(run_version(&p).as_deref(), Some("termihub-agent 3.0.0"));
}
