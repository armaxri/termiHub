//! Tests for [`super::check_custom_shell_path`] (#7896): Settings ▸ Default
//! shell checks an "Other shell…" path the way a saved local-shell
//! connection's `customShellPath` is checked when it connects.

use super::check_custom_shell_path;
use crate::session::shell_start::ShellProgramProblem;

/// An executable file in a fresh temp dir, returned with the dir guard.
fn executable_file(name: &str) -> (tempfile::TempDir, std::path::PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let program = dir.path().join(name);
    std::fs::write(&program, b"#!/bin/sh\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    (dir, program)
}

#[test]
fn an_executable_file_passes() {
    let (_dir, program) = executable_file("mysh");
    assert_eq!(check_custom_shell_path(&program.to_string_lossy()), Ok(()));
}

#[test]
fn a_missing_file_is_not_found() {
    let dir = tempfile::tempdir().unwrap();
    let missing = dir.path().join("no-such-shell");
    assert_eq!(
        check_custom_shell_path(&missing.to_string_lossy()),
        Err(ShellProgramProblem::NotFound)
    );
}

#[test]
fn a_directory_is_not_a_program() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(
        check_custom_shell_path(&dir.path().to_string_lossy()),
        Err(ShellProgramProblem::IsDirectory)
    );
}

#[cfg(unix)]
#[test]
fn a_file_without_execute_permission_is_not_executable() {
    use std::os::unix::fs::PermissionsExt;
    let (_dir, program) = executable_file("mysh");
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert_eq!(
        check_custom_shell_path(&program.to_string_lossy()),
        Err(ShellProgramProblem::NotExecutable)
    );
}

/// An empty path names no program: connect would fall back to the
/// detected default, which is not what "Other shell…" asked for.
#[test]
fn an_empty_path_is_not_found() {
    assert_eq!(
        check_custom_shell_path(""),
        Err(ShellProgramProblem::NotFound)
    );
    assert_eq!(
        check_custom_shell_path("   "),
        Err(ShellProgramProblem::NotFound)
    );
}

#[test]
fn a_known_shell_path_checks_its_program() {
    // A path whose file name is a known shell kind is still checked where it
    // points, not looked up by its kind.
    let dir = tempfile::tempdir().unwrap();
    let missing = dir.path().join("zsh");
    assert_eq!(
        check_custom_shell_path(&missing.to_string_lossy()),
        Err(ShellProgramProblem::NotFound)
    );
}
