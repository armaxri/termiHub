//! Tests for the public-key install (#7076). The script itself runs under the
//! local `sh` with a scratch `HOME` (Unix only), so the append, the
//! no-duplicate rule and the file modes are proven without a server and
//! without touching the real `~/.ssh`.

use super::*;

const ED25519: &str =
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDVFpwE5hEtAx73ql355V98pVGqsV+iXY6RE9gSQQPA3 me@laptop";

#[test]
fn parses_a_public_key_line() {
    let key = parse_public_key_line(&format!("  {ED25519}\n")).unwrap();
    assert_eq!(key.key_type, "ssh-ed25519");
    assert!(key.key_data.starts_with("AAAAC3Nza"));
    assert_eq!(key.line, ED25519);
}

#[test]
fn rejects_what_is_not_one_public_key() {
    assert!(parse_public_key_line("").is_err());
    assert!(parse_public_key_line("ssh-ed25519 notbase64!!").is_err());
    assert!(parse_public_key_line(&format!("{ED25519}\n{ED25519}")).is_err());
    let private = "-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----";
    let err = parse_public_key_line(private).unwrap_err();
    assert!(
        err.contains("single line") || err.contains("private"),
        "{err}"
    );
    assert!(parse_public_key_line("-----BEGIN OPENSSH PRIVATE KEY-----").is_err());
}

#[test]
fn stdin_carries_type_data_and_line() {
    let key = parse_public_key_line(ED25519).unwrap();
    let stdin = install_stdin(&key);
    let lines: Vec<&str> = stdin.lines().collect();
    assert_eq!(lines, vec!["ssh-ed25519", key.key_data.as_str(), ED25519]);
}

fn output(stdout: &str, stderr: &str, exit_status: i32) -> SshExecOutput {
    SshExecOutput {
        stdout: stdout.to_string(),
        stderr: stderr.to_string(),
        exit_status,
        terminated_by_signal: None,
    }
}

#[test]
fn classifies_the_script_output() {
    assert_eq!(
        classify_install_output(&output("termihub-key-install:installed\n", "", 0)),
        KeyInstallOutcome::Installed
    );
    assert_eq!(
        classify_install_output(&output("termihub-key-install:present\n", "", 0)),
        KeyInstallOutcome::AlreadyInstalled
    );
    assert_eq!(
        classify_install_output(&output(
            "",
            "'umask' is not recognized as an internal or external command,",
            1
        )),
        KeyInstallOutcome::NoPosixShell
    );
    match classify_install_output(&output("", "mkdir: .ssh: Permission denied\n", 92)) {
        KeyInstallOutcome::Failed { reason } => {
            assert!(reason.contains("~/.ssh could not be created"), "{reason}");
            assert!(reason.contains("Permission denied"), "{reason}");
        }
        other => panic!("expected Failed, got {other:?}"),
    }
    match classify_install_output(&output("", "", 3)) {
        KeyInstallOutcome::Failed { reason } => assert!(reason.contains("exit status 3")),
        other => panic!("expected Failed, got {other:?}"),
    }
}

#[test]
fn outcome_serializes_with_a_kind_tag() {
    let json = serde_json::to_value(KeyInstallOutcome::AlreadyInstalled).unwrap();
    assert_eq!(json, serde_json::json!({ "kind": "alreadyInstalled" }));
    let json = serde_json::to_value(KeyInstallOutcome::Failed {
        reason: "x".to_string(),
    })
    .unwrap();
    assert_eq!(json, serde_json::json!({ "kind": "failed", "reason": "x" }));
}

#[cfg(unix)]
mod script {
    use super::*;
    use std::io::Write;
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;
    use std::process::{Command, Stdio};

    /// Run [`INSTALL_SCRIPT`] under the local `sh` with `home` as `HOME`.
    fn run(home: &Path, key: &str) -> SshExecOutput {
        let key = parse_public_key_line(key).unwrap();
        let mut child = Command::new("sh")
            .arg("-c")
            .arg(INSTALL_SCRIPT)
            .env_clear()
            .env("HOME", home)
            .env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(install_stdin(&key).as_bytes())
            .unwrap();
        let out = child.wait_with_output().unwrap();
        SshExecOutput {
            stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
            exit_status: out.status.code().unwrap_or(-1),
            terminated_by_signal: None,
        }
    }

    fn mode(path: &Path) -> u32 {
        std::fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[test]
    fn creates_ssh_dir_and_file_with_private_modes() {
        let home = tempfile::tempdir().unwrap();
        let out = run(home.path(), ED25519);
        assert_eq!(
            classify_install_output(&out),
            KeyInstallOutcome::Installed,
            "{out:?}"
        );
        let dir = home.path().join(".ssh");
        let file = dir.join("authorized_keys");
        assert_eq!(mode(&dir), 0o700);
        assert_eq!(mode(&file), 0o600);
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            format!("{ED25519}\n")
        );
    }

    #[test]
    fn a_second_install_adds_nothing() {
        let home = tempfile::tempdir().unwrap();
        run(home.path(), ED25519);
        let out = run(home.path(), ED25519);
        assert_eq!(
            classify_install_output(&out),
            KeyInstallOutcome::AlreadyInstalled
        );
        let file = home.path().join(".ssh/authorized_keys");
        assert_eq!(std::fs::read_to_string(file).unwrap().lines().count(), 1);
    }

    #[test]
    fn the_same_key_with_options_or_another_comment_counts_as_installed() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join(".ssh");
        std::fs::create_dir(&dir).unwrap();
        let key = parse_public_key_line(ED25519).unwrap();
        let existing = format!(
            "no-pty,from=\"10.0.0.1\" {} {} old-comment\n",
            key.key_type, key.key_data
        );
        std::fs::write(dir.join("authorized_keys"), &existing).unwrap();
        let out = run(home.path(), ED25519);
        assert_eq!(
            classify_install_output(&out),
            KeyInstallOutcome::AlreadyInstalled
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("authorized_keys")).unwrap(),
            existing
        );
    }

    #[test]
    fn appends_after_a_last_line_without_newline_and_keeps_existing_modes() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join(".ssh");
        std::fs::create_dir(&dir).unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o750)).unwrap();
        let file = dir.join("authorized_keys");
        std::fs::write(&file, "ssh-rsa AAAAB3NzaC1yc2E other").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o640)).unwrap();
        let out = run(home.path(), ED25519);
        assert_eq!(classify_install_output(&out), KeyInstallOutcome::Installed);
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            format!("ssh-rsa AAAAB3NzaC1yc2E other\n{ED25519}\n")
        );
        assert_eq!(mode(&dir), 0o750);
        assert_eq!(mode(&file), 0o640);
    }

    #[test]
    fn reports_a_home_it_cannot_write() {
        let home = tempfile::tempdir().unwrap();
        std::fs::set_permissions(home.path(), std::fs::Permissions::from_mode(0o500)).unwrap();
        let out = run(home.path(), ED25519);
        std::fs::set_permissions(home.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        // Root may write anyway; then the install simply succeeds.
        match classify_install_output(&out) {
            KeyInstallOutcome::Failed { reason } => {
                assert!(reason.contains("~/.ssh could not be created"), "{reason}")
            }
            KeyInstallOutcome::Installed => {}
            other => panic!("unexpected {other:?}"),
        }
    }
}
