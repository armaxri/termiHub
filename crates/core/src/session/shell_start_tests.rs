//! Unit tests for the local-shell start-up checks (#6749).

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use super::*;

/// A fake filesystem: every listed path has the given kind, the rest is missing.
fn fs(entries: &[(&str, PathKind)]) -> impl Fn(&Path) -> PathKind {
    let map: HashMap<PathBuf, PathKind> = entries
        .iter()
        .map(|(path, kind)| (PathBuf::from(path), *kind))
        .collect();
    move |path| map.get(path).copied().unwrap_or(PathKind::Missing)
}

const EXEC: PathKind = PathKind::File { executable: true };
const NOEXEC: PathKind = PathKind::File { executable: false };
const DIR: PathKind = PathKind::Directory;

fn command(program: &str, cwd: Option<&str>) -> ShellCommand {
    ShellCommand {
        program: program.to_string(),
        args: vec![],
        env: HashMap::new(),
        cwd: cwd.map(PathBuf::from),
        cols: 80,
        rows: 24,
    }
}

fn unix_lookup(dirs: &[&str]) -> ProgramLookup {
    ProgramLookup {
        search_dirs: dirs.iter().map(PathBuf::from).collect(),
        extensions: vec![],
        backslash_is_separator: false,
    }
}

// ── Starting directory ─────────────────────────────────────────────────

#[test]
fn existing_directory_is_kept() {
    let mut cmd = command("zsh", Some("/work/proj"));
    let missing = fall_back_from_missing_directory(
        &mut cmd,
        Some(PathBuf::from("/home/u")),
        fs(&[("/work/proj", DIR), ("/home/u", DIR)]),
    );
    assert_eq!(missing, None);
    assert_eq!(cmd.cwd, Some(PathBuf::from("/work/proj")));
}

#[test]
fn missing_directory_falls_back_to_home_and_is_reported() {
    let mut cmd = command("zsh", Some("/work/proj/build"));
    let missing = fall_back_from_missing_directory(
        &mut cmd,
        Some(PathBuf::from("/home/u")),
        fs(&[("/home/u", DIR)]),
    );
    assert_eq!(missing, Some(PathBuf::from("/work/proj/build")));
    assert_eq!(cmd.cwd, Some(PathBuf::from("/home/u")));
}

#[test]
fn a_file_as_directory_counts_as_missing() {
    let mut cmd = command("zsh", Some("/work/notes.txt"));
    let missing = fall_back_from_missing_directory(
        &mut cmd,
        Some(PathBuf::from("/home/u")),
        fs(&[("/work/notes.txt", NOEXEC), ("/home/u", DIR)]),
    );
    assert_eq!(missing, Some(PathBuf::from("/work/notes.txt")));
    assert_eq!(cmd.cwd, Some(PathBuf::from("/home/u")));
}

#[test]
fn missing_home_leaves_the_directory_to_the_pty_default() {
    let mut cmd = command("zsh", Some("/gone"));
    let missing =
        fall_back_from_missing_directory(&mut cmd, Some(PathBuf::from("/home/u")), fs(&[]));
    assert_eq!(missing, Some(PathBuf::from("/gone")));
    assert_eq!(cmd.cwd, None);
}

#[test]
fn no_directory_set_is_left_alone() {
    let mut cmd = command("zsh", None);
    let missing =
        fall_back_from_missing_directory(&mut cmd, Some(PathBuf::from("/home/u")), fs(&[]));
    assert_eq!(missing, None);
    assert_eq!(cmd.cwd, None);
}

#[test]
fn notice_names_both_directories_and_is_dim() {
    let notice = missing_directory_notice(Path::new("/work/build"), Some(Path::new("/home/u")));
    let text = String::from_utf8(notice).unwrap();
    assert!(text.starts_with("\x1b[2m"), "dim: {text:?}");
    assert!(text.ends_with("\x1b[0m\r\n"), "reset + newline: {text:?}");
    assert!(text.contains("starting directory /work/build not found"));
    assert!(text.contains("started in /home/u"));
}

#[test]
fn notice_without_a_fallback_says_default_directory() {
    let text = String::from_utf8(missing_directory_notice(Path::new("/gone"), None)).unwrap();
    assert!(
        text.contains("started in the default directory"),
        "{text:?}"
    );
}

// ── Shell program ──────────────────────────────────────────────────────

#[test]
fn absolute_executable_passes() {
    let lookup = unix_lookup(&[]);
    assert_eq!(
        check_shell_program(
            "/opt/foo/mysh",
            None,
            &lookup,
            fs(&[("/opt/foo/mysh", EXEC)])
        ),
        Ok(())
    );
}

#[test]
fn absolute_missing_is_not_found() {
    let lookup = unix_lookup(&["/bin"]);
    assert_eq!(
        check_shell_program("/opt/foo", None, &lookup, fs(&[("/bin/foo", EXEC)])),
        Err(ShellProgramProblem::NotFound)
    );
}

#[test]
fn absolute_non_executable_is_reported() {
    let lookup = unix_lookup(&[]);
    assert_eq!(
        check_shell_program("/opt/mysh", None, &lookup, fs(&[("/opt/mysh", NOEXEC)])),
        Err(ShellProgramProblem::NotExecutable)
    );
}

#[test]
fn absolute_directory_is_reported() {
    let lookup = unix_lookup(&[]);
    assert_eq!(
        check_shell_program("/opt", None, &lookup, fs(&[("/opt", DIR)])),
        Err(ShellProgramProblem::IsDirectory)
    );
}

#[test]
fn relative_path_resolves_against_the_working_directory() {
    let lookup = unix_lookup(&[]);
    let probe = fs(&[("/work/bin/mysh", EXEC)]);
    assert_eq!(
        check_shell_program("bin/mysh", Some(Path::new("/work")), &lookup, &probe),
        Ok(())
    );
    assert_eq!(
        check_shell_program("bin/mysh", Some(Path::new("/elsewhere")), &lookup, &probe),
        Err(ShellProgramProblem::NotFound)
    );
}

#[test]
fn bare_name_is_found_on_path() {
    let lookup = unix_lookup(&["/usr/local/bin", "/bin"]);
    assert_eq!(
        check_shell_program("zsh", None, &lookup, fs(&[("/bin/zsh", EXEC)])),
        Ok(())
    );
}

#[test]
fn bare_name_missing_from_path_is_not_found() {
    let lookup = unix_lookup(&["/usr/local/bin", "/bin"]);
    assert_eq!(
        check_shell_program("fish", None, &lookup, fs(&[("/bin/zsh", EXEC)])),
        Err(ShellProgramProblem::NotFound)
    );
}

#[test]
fn an_executable_later_on_path_wins_over_an_unusable_earlier_one() {
    let lookup = unix_lookup(&["/a", "/b"]);
    assert_eq!(
        check_shell_program(
            "sh",
            None,
            &lookup,
            fs(&[("/a/sh", NOEXEC), ("/b/sh", EXEC)])
        ),
        Ok(())
    );
}

#[test]
fn bare_name_only_present_without_execute_bit_is_not_executable() {
    let lookup = unix_lookup(&["/a", "/b"]);
    assert_eq!(
        check_shell_program(
            "sh",
            None,
            &lookup,
            fs(&[("/a/sh", DIR), ("/b/sh", NOEXEC)])
        ),
        Err(ShellProgramProblem::NotExecutable)
    );
}

#[test]
fn empty_path_entries_are_skipped() {
    let lookup = unix_lookup(&["", "/bin"]);
    assert_eq!(
        check_shell_program("sh", None, &lookup, fs(&[("sh", EXEC)])),
        Err(ShellProgramProblem::NotFound)
    );
}

#[test]
fn windows_lookup_tries_pathext_extensions() {
    let lookup = ProgramLookup {
        search_dirs: vec![PathBuf::from("C:/Windows/System32")],
        extensions: vec![".COM".into(), ".EXE".into()],
        backslash_is_separator: true,
    };
    let probe = fs(&[("C:/Windows/System32/cmd.EXE", EXEC)]);
    assert_eq!(check_shell_program("cmd", None, &lookup, &probe), Ok(()));
    // A name that already has an extension is tried as given only.
    assert_eq!(
        check_shell_program("cmd.bat", None, &lookup, &probe),
        Err(ShellProgramProblem::NotFound)
    );
}

#[test]
fn backslash_makes_a_path_only_on_windows() {
    let windows = ProgramLookup {
        backslash_is_separator: true,
        ..ProgramLookup::default()
    };
    assert!(windows.is_path(r"C:\tools\nu.exe"));
    assert!(!unix_lookup(&[]).is_path(r"weird\name"));
    assert!(unix_lookup(&[]).is_path("/bin/sh"));
    assert!(!unix_lookup(&[]).is_path("zsh"));
}

// ── Verdict and error ──────────────────────────────────────────────────

#[test]
fn verdict_refuses_an_unusable_path_before_spawning() {
    let lookup = unix_lookup(&["/bin"]);
    assert_eq!(
        program_verdict(&command("/opt/nope", None), &lookup, fs(&[])),
        ProgramVerdict::Refuse(ShellProgramProblem::NotFound)
    );
}

#[test]
fn verdict_spawns_a_missing_bare_name_but_keeps_the_finding() {
    let lookup = unix_lookup(&["/bin"]);
    assert_eq!(
        program_verdict(&command("nushell-x", None), &lookup, fs(&[])),
        ProgramVerdict::SpawnOrReport(ShellProgramProblem::NotFound)
    );
}

#[test]
fn verdict_spawns_a_found_program() {
    let lookup = unix_lookup(&["/bin"]);
    assert_eq!(
        program_verdict(&command("zsh", None), &lookup, fs(&[("/bin/zsh", EXEC)])),
        ProgramVerdict::Spawn
    );
}

#[test]
fn errors_carry_typed_kinds_and_name_the_program() {
    let err = shell_program_error("/opt/foo", ShellProgramProblem::NotFound);
    assert_eq!(
        err.connect_failure_kind(),
        Some(ConnectFailureKind::NotFound)
    );
    assert!(err.user_message().contains("/opt/foo"));

    for problem in [
        ShellProgramProblem::NotExecutable,
        ShellProgramProblem::IsDirectory,
    ] {
        let err = shell_program_error("/opt/foo", problem);
        assert_eq!(
            err.connect_failure_kind(),
            Some(ConnectFailureKind::PermissionDenied)
        );
        assert!(err.user_message().contains("/opt/foo"));
    }
}

#[test]
fn for_command_prefers_the_shells_own_path() {
    let mut cmd = command("zsh", None);
    let dir = if cfg!(windows) {
        r"C:\only-here"
    } else {
        "/only-here"
    };
    cmd.env.insert("PATH".into(), dir.into());
    let lookup = ProgramLookup::for_command(&cmd);
    assert_eq!(lookup.search_dirs.first(), Some(&PathBuf::from(dir)));
}

// ── Live probe ─────────────────────────────────────────────────────────

#[test]
fn live_probe_tells_directories_files_and_missing_apart() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("f");
    std::fs::write(&file, b"x").unwrap();
    assert_eq!(path_kind(dir.path()), PathKind::Directory);
    assert!(matches!(path_kind(&file), PathKind::File { .. }));
    assert_eq!(path_kind(&dir.path().join("nope")), PathKind::Missing);
}

#[cfg(unix)]
#[test]
fn live_probe_reads_the_execute_bit() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("sh");
    std::fs::write(&file, b"#!/bin/sh\n").unwrap();
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert_eq!(path_kind(&file), PathKind::File { executable: false });
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(path_kind(&file), PathKind::File { executable: true });
}
