//! End to end: a self-applied agent update whose first start died before it
//! was healthy is rolled back on the next start (#7667).
//!
//! The self-apply keeps the previous binary as `<exe>.previous` and arms a boot
//! check, `<exe>.update-boot`, holding the new binary's SHA-256 and the PID of
//! the process that execs it. When that process dies before the agent is
//! healthy — a panic in startup or a state migration — the next start of the
//! new binary finds the check still armed for a dead PID. It restores
//! `.previous` over itself and execs it with the same arguments.
//!
//! Here the real agent binary plays the new one, and a shell script plays the
//! previous agent, so the test sees exactly what ran after the rollback.

#![cfg(unix)]

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};

fn agent_binary() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_termihub-agent"))
}

fn sha256_hex(path: &Path) -> String {
    hex::encode(Sha256::digest(std::fs::read(path).expect("read binary")))
}

fn sibling(exe: &Path, suffix: &str) -> PathBuf {
    let mut name = exe.file_name().expect("file name").to_os_string();
    name.push(suffix);
    exe.with_file_name(name)
}

/// A PID that belonged to a process which has exited and been reaped.
fn dead_pid() -> u32 {
    let mut child = Command::new("true").spawn().expect("spawn true");
    let pid = child.id();
    child.wait().expect("wait true");
    pid
}

/// Run `<exe> --stdio` with stdin closed and a scratch home, killing it if it
/// does not exit within a minute.
fn run_stdio(exe: &Path, home: &Path) -> std::process::Output {
    let mut child = Command::new(exe)
        .arg("--stdio")
        .env("HOME", home)
        .env("XDG_CONFIG_HOME", home.join(".config"))
        .env("XDG_DATA_HOME", home.join(".local/share"))
        .env("XDG_STATE_HOME", home.join(".local/state"))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("start the agent");
    let deadline = Instant::now() + Duration::from_secs(60);
    while child.try_wait().expect("poll agent").is_none() {
        if Instant::now() > deadline {
            let _ = child.kill();
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    child.wait_with_output().expect("agent output")
}

#[test]
fn new_agent_whose_first_start_died_is_rolled_back_and_the_old_agent_runs() {
    let install = tempfile::tempdir().expect("install dir");
    let home = tempfile::tempdir().expect("scratch home");
    let exe = install.path().join("termihub-agent");
    std::fs::copy(agent_binary(), &exe).expect("copy agent");
    let previous = sibling(&exe, ".previous");
    let old_agent = "#!/bin/sh\necho \"OLD-AGENT $*\"\n";
    std::fs::write(&previous, old_agent).expect("write old agent");
    std::fs::set_permissions(&previous, std::fs::Permissions::from_mode(0o755))
        .expect("chmod old agent");
    let marker = sibling(&exe, ".update-boot");
    let armed = format!(
        "{{\"sha256\":\"{}\",\"pid\":{}}}",
        sha256_hex(&exe),
        dead_pid()
    );
    std::fs::write(&marker, armed).expect("arm boot check");

    let out = run_stdio(&exe, home.path());
    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = String::from_utf8_lossy(&out.stderr);

    assert!(
        stdout.contains("OLD-AGENT --stdio"),
        "the previous agent must run with the same arguments.\n\
         --- stdout ---\n{stdout}\n--- stderr ---\n{stderr}"
    );
    assert_eq!(
        std::fs::read_to_string(&exe).expect("installed agent"),
        old_agent,
        "the previous agent is back at the install path"
    );
    assert!(!previous.exists(), "the backup was moved back");
    assert!(!marker.exists(), "the boot check is disarmed");
}

#[test]
fn a_boot_check_for_another_binary_leaves_the_backup_alone() {
    let install = tempfile::tempdir().expect("install dir");
    let home = tempfile::tempdir().expect("scratch home");
    let exe = install.path().join("termihub-agent");
    std::fs::copy(agent_binary(), &exe).expect("copy agent");
    let previous = sibling(&exe, ".previous");
    std::fs::write(&previous, "#!/bin/sh\necho OLD-AGENT\n").expect("write backup");
    let marker = sibling(&exe, ".update-boot");
    let stale = format!(
        "{{\"sha256\":\"{}\",\"pid\":{}}}",
        "00".repeat(32),
        dead_pid()
    );
    std::fs::write(&marker, stale).expect("arm stale boot check");

    let out = run_stdio(&exe, home.path());

    assert!(
        !String::from_utf8_lossy(&out.stdout).contains("OLD-AGENT"),
        "a boot check for other bytes must not roll back"
    );
    assert!(previous.exists(), "the desktop's backup is kept");
    assert!(!marker.exists(), "the stale boot check is dropped");
}
