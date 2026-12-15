//! Find command-line programs without relying on the GUI app's `PATH`.
//!
//! On macOS an app started from Finder, the Dock or Spotlight inherits the
//! launchd `PATH` (`/usr/bin:/bin:/usr/sbin:/sbin`). Homebrew, Nix and many
//! installers put their programs elsewhere, so a bare-name spawn of `docker`,
//! `podman` or a Homebrew shell fails there although the same program runs
//! fine from a terminal (#6990). [`find_program`] searches the inherited
//! `PATH` first and then the well-known install directories, and returns the
//! absolute path to launch.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

/// Well-known Unix install directories that the launchd `PATH` lacks, in
/// search order: Homebrew (Apple Silicon, then Intel), the per-user Nix
/// profile (`~/.nix-profile/bin`), the Nix default profile and the NixOS
/// system profile. `home` is the user's home directory; without one the
/// per-user entry is left out.
pub fn well_known_bin_dirs(home: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ];
    if let Some(home) = home {
        dirs.push(home.join(".nix-profile/bin"));
    }
    dirs.push(PathBuf::from("/nix/var/nix/profiles/default/bin"));
    dirs.push(PathBuf::from("/run/current-system/sw/bin"));
    dirs
}

/// The first `name` that `is_executable` accepts in the directories of
/// `path_var` (the `PATH` value), then in `extra_dirs`. A directory that is
/// already on `PATH` is not probed twice. Pure: the filesystem probe is
/// injected so the search order is tested against fake directory trees.
pub fn find_program(
    name: &str,
    path_var: Option<&OsStr>,
    extra_dirs: &[PathBuf],
    is_executable: impl Fn(&Path) -> bool,
) -> Option<PathBuf> {
    let path_dirs: Vec<PathBuf> = path_var
        .map(|p| std::env::split_paths(p).collect())
        .unwrap_or_default();
    let mut seen = std::collections::HashSet::new();
    path_dirs
        .iter()
        .chain(extra_dirs)
        // An empty `PATH` entry means the current directory; never launch a
        // program from wherever the app happens to run.
        .filter(|dir| dir.is_absolute())
        .filter(|dir| seen.insert((*dir).clone()))
        .map(|dir| dir.join(name))
        .find(|candidate| is_executable(candidate))
}

/// Whether `path` is a file the user can run: a directory, a non-executable
/// file or a dangling symlink is not.
#[cfg(unix)]
pub fn is_executable_file(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

/// The program to spawn for `name`: on Unix its absolute path from the live
/// `PATH`, [`well_known_bin_dirs`] and `extra_dirs` when found there, else the
/// bare name (the spawn then reports a missing program as before). On Windows
/// always the bare name, which `CreateProcess` already resolves through the
/// system `PATH`.
pub fn resolve_program(name: &str, extra_dirs: &[PathBuf]) -> String {
    #[cfg(unix)]
    {
        let mut dirs = well_known_bin_dirs(crate::config::home_directory().as_deref());
        dirs.extend_from_slice(extra_dirs);
        let path_var = std::env::var_os("PATH");
        if let Some(found) = find_program(name, path_var.as_deref(), &dirs, is_executable_file) {
            return found.to_string_lossy().into_owned();
        }
    }
    #[cfg(not(unix))]
    let _ = extra_dirs;
    name.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn well_known_dirs_cover_homebrew_and_nix() {
        let dirs = well_known_bin_dirs(Some(Path::new("/home/u")));
        assert_eq!(
            dirs,
            vec![
                PathBuf::from("/opt/homebrew/bin"),
                PathBuf::from("/usr/local/bin"),
                PathBuf::from("/home/u/.nix-profile/bin"),
                PathBuf::from("/nix/var/nix/profiles/default/bin"),
                PathBuf::from("/run/current-system/sw/bin"),
            ]
        );
        assert!(!well_known_bin_dirs(None)
            .iter()
            .any(|d| d.ends_with(".nix-profile/bin")));
    }

    #[cfg(unix)]
    mod fake_tree {
        use super::super::*;
        use std::os::unix::fs::PermissionsExt;

        fn exe(dir: &Path, name: &str) -> PathBuf {
            std::fs::create_dir_all(dir).unwrap();
            let path = dir.join(name);
            std::fs::write(&path, "#!/bin/sh\n").unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path
        }

        /// The launchd `PATH` of a Finder-launched app, rooted in `root`.
        fn gui_path(root: &Path) -> std::ffi::OsString {
            std::env::join_paths(["usr/bin", "bin", "usr/sbin", "sbin"].map(|d| root.join(d)))
                .unwrap()
        }

        #[test]
        fn finds_homebrew_docker_without_it_on_path() {
            let root = tempfile::tempdir().unwrap();
            let brew = root.path().join("opt/homebrew/bin");
            let docker = exe(&brew, "docker");
            let found = find_program(
                "docker",
                Some(&gui_path(root.path())),
                &[brew],
                is_executable_file,
            );
            assert_eq!(found, Some(docker));
        }

        #[test]
        fn finds_podman_in_the_user_nix_profile() {
            let root = tempfile::tempdir().unwrap();
            let home = root.path().join("home/u");
            let podman = exe(&home.join(".nix-profile/bin"), "podman");
            let found = find_program(
                "podman",
                Some(&gui_path(root.path())),
                &[
                    root.path().join("opt/homebrew/bin"),
                    home.join(".nix-profile/bin"),
                ],
                is_executable_file,
            );
            assert_eq!(found, Some(podman));
        }

        #[test]
        fn path_wins_over_well_known_dirs() {
            let root = tempfile::tempdir().unwrap();
            let on_path = exe(&root.path().join("usr/bin"), "docker");
            exe(&root.path().join("opt/homebrew/bin"), "docker");
            let found = find_program(
                "docker",
                Some(&gui_path(root.path())),
                &[root.path().join("opt/homebrew/bin")],
                is_executable_file,
            );
            assert_eq!(found, Some(on_path));
        }

        #[test]
        fn skips_non_executable_and_directories() {
            let root = tempfile::tempdir().unwrap();
            let brew = root.path().join("opt/homebrew/bin");
            std::fs::create_dir_all(brew.join("docker")).unwrap();
            let local = root.path().join("usr/local/bin");
            std::fs::create_dir_all(&local).unwrap();
            std::fs::write(local.join("docker"), "").unwrap();
            let found = find_program("docker", None, &[brew, local], is_executable_file);
            assert_eq!(found, None);
        }

        #[test]
        fn relative_path_entries_are_ignored() {
            let found = find_program("docker", Some(OsStr::new(".:relative/bin")), &[], |_| true);
            assert_eq!(found, None);
        }
    }
}
