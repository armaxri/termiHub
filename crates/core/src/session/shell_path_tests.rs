//! Shells resolve to the absolute path they were detected at, so they start
//! from a Finder-launched app whose `PATH` is the launchd one (#6990).
//!
//! Every test builds a fake root with the installed shells as real executable
//! files and maps the candidate paths into it, so nothing depends on the
//! shells of the machine running the tests.

use super::*;
use crate::session::shell_start::{program_verdict, PathKind, ProgramLookup, ProgramVerdict};
use std::os::unix::fs::PermissionsExt;

/// A fake filesystem root holding the given absolute paths as executables.
struct FakeTree {
    root: tempfile::TempDir,
}

impl FakeTree {
    fn with(executables: &[&str]) -> Self {
        let root = tempfile::tempdir().unwrap();
        let tree = Self { root };
        for path in executables {
            let file = tree.real(Path::new(path));
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, "#!/bin/sh\n").unwrap();
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        tree
    }

    /// Where the absolute `path` lives inside the fake root.
    fn real(&self, path: &Path) -> PathBuf {
        self.root
            .path()
            .join(path.strip_prefix("/").unwrap_or(path))
    }

    fn present(&self, path: &str) -> bool {
        is_executable_file(&self.real(Path::new(path)))
    }

    /// The detected path of a shell kind in this tree.
    fn detected(&self, kind: &str, home: Option<&Path>) -> Option<String> {
        unix_shell_path(kind, home, |p| self.present(p))
    }

    /// [`path_kind`](crate::session::shell_start::path_kind) inside the tree.
    fn kind_of(&self, path: &Path) -> PathKind {
        crate::session::shell_start::path_kind(&self.real(path))
    }
}

/// The lookup a Finder-launched app gets: the launchd `PATH`, which has no
/// `/opt/homebrew/bin` and no `/usr/local/bin`.
fn gui_lookup() -> ProgramLookup {
    ProgramLookup {
        search_dirs: ["/usr/bin", "/bin", "/usr/sbin", "/sbin"]
            .map(PathBuf::from)
            .to_vec(),
        extensions: Vec::new(),
        backslash_is_separator: false,
    }
}

fn command_for(tree: &FakeTree, shell: &str, home: Option<&Path>) -> ShellCommand {
    let (program, args) = shell_to_command_with(shell, |kind| tree.detected(kind, home));
    ShellCommand {
        program,
        args,
        env: HashMap::new(),
        cwd: None,
        cols: 80,
        rows: 24,
    }
}

#[test]
fn homebrew_shells_launch_by_their_detected_path() {
    let tree = FakeTree::with(&[
        "/bin/zsh",
        "/opt/homebrew/bin/fish",
        "/opt/homebrew/bin/nu",
        "/opt/homebrew/bin/pwsh",
    ]);
    for (shell, program, args) in [
        ("fish", "/opt/homebrew/bin/fish", vec!["--login"]),
        ("nushell", "/opt/homebrew/bin/nu", vec!["--login"]),
        ("pwsh", "/opt/homebrew/bin/pwsh", vec!["-NoLogo"]),
        ("powershell", "/opt/homebrew/bin/pwsh", vec!["-NoLogo"]),
        ("zsh", "/bin/zsh", vec!["--login"]),
    ] {
        let cmd = command_for(&tree, shell, None);
        assert_eq!(cmd.program, program, "{shell}");
        assert_eq!(cmd.args, args, "{shell}");
        // The launchd PATH would not find the bare name; the path starts.
        assert_eq!(
            program_verdict(&cmd, &gui_lookup(), |p| tree.kind_of(p)),
            ProgramVerdict::Spawn,
            "{shell} must start from a Finder-launched app"
        );
    }
}

#[test]
fn bare_name_on_gui_path_fails_which_is_the_bug() {
    // Without the detected path the bare name is not on the launchd PATH.
    let tree = FakeTree::with(&["/opt/homebrew/bin/fish"]);
    let (program, args) = shell_to_command_with("fish", |_| None);
    let cmd = ShellCommand {
        program,
        args,
        env: HashMap::new(),
        cwd: None,
        cols: 80,
        rows: 24,
    };
    assert!(matches!(
        program_verdict(&cmd, &gui_lookup(), |p| tree.kind_of(p)),
        ProgramVerdict::SpawnOrReport(_)
    ));
}

#[test]
fn user_nix_profile_shells_are_detected_and_launched() {
    let tree = FakeTree::with(&["/bin/zsh", "/home/u/.nix-profile/bin/fish"]);
    let home = PathBuf::from("/home/u");
    let shells = unix_shells_present(Some(&home), |p| tree.present(p));
    assert_eq!(shells, vec!["zsh", "fish"]);
    let cmd = command_for(&tree, "fish", Some(&home));
    assert_eq!(cmd.program, "/home/u/.nix-profile/bin/fish");
    assert_eq!(
        program_verdict(&cmd, &gui_lookup(), |p| tree.kind_of(p)),
        ProgramVerdict::Spawn
    );
}

#[test]
fn nixos_system_profile_shells_are_detected() {
    let tree = FakeTree::with(&["/bin/sh", "/run/current-system/sw/bin/bash"]);
    assert_eq!(
        unix_shells_present(None, |p| tree.present(p)),
        vec!["bash", "sh"]
    );
    assert_eq!(
        tree.detected("bash", None).as_deref(),
        Some("/run/current-system/sw/bin/bash")
    );
}

/// `default_shell_from_env` against the fake tree.
fn default_in(tree: &FakeTree, shell_env: &str) -> Option<String> {
    default_shell_from_env(
        Some(shell_env),
        |kind| tree.detected(kind, None),
        |p| tree.present(p),
        |a, b| a == b,
    )
}

#[test]
fn default_shell_that_is_the_detected_binary_is_its_kind() {
    let tree = FakeTree::with(&["/bin/zsh", "/opt/homebrew/bin/fish"]);
    assert_eq!(default_in(&tree, "/bin/zsh").as_deref(), Some("zsh"));
    assert_eq!(
        default_in(&tree, "/opt/homebrew/bin/fish").as_deref(),
        Some("fish")
    );
}

#[test]
fn homebrew_bash_default_keeps_its_path_not_system_bash() {
    let tree = FakeTree::with(&["/bin/bash", "/opt/homebrew/bin/bash"]);
    let default = default_in(&tree, "/opt/homebrew/bin/bash").unwrap();
    assert_eq!(default, "/opt/homebrew/bin/bash");
    let cmd = command_for(&tree, &default, None);
    assert_eq!(cmd.program, "/opt/homebrew/bin/bash");
    // Launched as a login shell, like the `bash` kind.
    assert_eq!(cmd.args, vec!["--login"]);
    assert_eq!(
        program_verdict(&cmd, &gui_lookup(), |p| tree.kind_of(p)),
        ProgramVerdict::Spawn
    );
}

#[test]
fn unknown_default_shell_keeps_its_path_and_gets_an_entry() {
    let tree = FakeTree::with(&["/bin/zsh", "/home/u/.local/bin/xonsh"]);
    let default = default_in(&tree, "/home/u/.local/bin/xonsh").unwrap();
    assert_eq!(default, "/home/u/.local/bin/xonsh");

    let mut shells = unix_shells_present(None, |p| tree.present(p));
    push_default_path_entry(&mut shells, Some(default.clone()));
    assert_eq!(shells, vec!["zsh".to_string(), default.clone()]);
    // A second push does not duplicate it.
    push_default_path_entry(&mut shells, Some(default.clone()));
    assert_eq!(shells.len(), 2);

    let cmd = command_for(&tree, &default, None);
    assert_eq!(cmd.program, default);
    assert!(cmd.args.is_empty(), "an unknown shell gets no flags");
    assert_eq!(
        program_verdict(&cmd, &gui_lookup(), |p| tree.kind_of(p)),
        ProgramVerdict::Spawn
    );
}

#[test]
fn kind_default_adds_no_entry() {
    let mut shells = vec!["zsh".to_string()];
    push_default_path_entry(&mut shells, Some("zsh".to_string()));
    push_default_path_entry(&mut shells, None);
    assert_eq!(shells, vec!["zsh"]);
}

#[test]
fn missing_default_shell_path_falls_back_to_its_kind() {
    let tree = FakeTree::with(&["/bin/zsh"]);
    assert_eq!(
        default_in(&tree, "/opt/homebrew/bin/fish").as_deref(),
        Some("fish")
    );
}

#[test]
fn same_file_follows_symlinks() {
    let dir = tempfile::tempdir().unwrap();
    let real = dir.path().join("zsh");
    std::fs::write(&real, "").unwrap();
    let link = dir.path().join("link-zsh");
    std::os::unix::fs::symlink(&real, &link).unwrap();
    let (real, link) = (real.to_str().unwrap(), link.to_str().unwrap());
    assert!(same_file(real, link));
    assert!(same_file("/no/such/a", "/no/such/a"));
    assert!(!same_file("/no/such/a", "/no/such/b"));
}

#[test]
fn path_entry_is_its_own_binary() {
    assert_eq!(
        detected_shell_path("/opt/homebrew/bin/bash").as_deref(),
        Some("/opt/homebrew/bin/bash")
    );
}
