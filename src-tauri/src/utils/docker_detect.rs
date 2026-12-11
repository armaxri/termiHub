//! Docker / Podman availability and image probes.
//!
//! Every probe spawns through [`host_command`], so the GUI-subsystem app never
//! flashes a console window on Windows (#3814) and, run from an AppImage, the
//! CLI and its credential helpers get the host's environment (#7305).
//!
//! The CLI is spawned by its absolute path when it is found on `PATH` or in a
//! well-known install directory (Homebrew, Nix, the Docker Desktop and Podman
//! installers): an app started from Finder gets the launchd `PATH`, which has
//! none of those, so a bare `docker` never ran there (#6990).

use std::path::PathBuf;

use termihub_core::util::host_env::host_command;
use termihub_core::util::program_dirs::resolve_program;

/// Install directories of the container CLIs beyond the shared well-known
/// ones: Docker Desktop's user-level install (`~/.docker/bin`) and the
/// Podman macOS installer (`/opt/podman/bin`).
fn container_cli_dirs() -> Vec<PathBuf> {
    let mut dirs = vec![PathBuf::from("/opt/podman/bin")];
    if let Some(home) = termihub_core::config::home_directory() {
        dirs.push(home.join(".docker/bin"));
    }
    dirs
}

/// The program to spawn for the container CLI `name` (`docker` / `podman`).
fn container_cli(name: &str) -> String {
    resolve_program(name, &container_cli_dirs())
}

/// Check if Docker is available and running.
pub fn is_docker_available() -> bool {
    host_command(container_cli("docker"))
        .args(["info"])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// Whether the Docker CLI is installed, whether or not its engine is running.
///
/// `docker --version` answers from the client alone, so it succeeds with the
/// daemon stopped; the Session Picker uses it to show "Docker — not running"
/// instead of dropping the section (#6996).
pub fn is_docker_installed() -> bool {
    cli_answers_version("docker")
}

/// Whether the Podman CLI is installed, whether or not its machine is running
/// (#6996). See [`is_docker_installed`].
pub fn is_podman_installed() -> bool {
    cli_answers_version("podman")
}

/// Whether the container CLI `name` runs and answers `--version`.
fn cli_answers_version(name: &str) -> bool {
    host_command(container_cli(name))
        .args(["--version"])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// List locally available Docker images as "repository:tag" strings.
///
/// Filters out images with `<none>` repository or tag.
pub fn list_docker_images() -> Vec<String> {
    let output = host_command(container_cli("docker"))
        .args(["images", "--format", "{{.Repository}}:{{.Tag}}"])
        .output();

    match output {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout)
            .lines()
            .filter(|line| !line.contains("<none>"))
            .map(|s| s.to_string())
            .collect(),
        _ => Vec::new(),
    }
}

/// Check if Podman is available and running.
pub fn is_podman_available() -> bool {
    host_command(container_cli("podman"))
        .args(["info"])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// List locally available Podman images as "repository:tag" strings.
///
/// Filters out images with `<none>` repository or tag.
pub fn list_podman_images() -> Vec<String> {
    let output = host_command(container_cli("podman"))
        .args(["images", "--format", "{{.Repository}}:{{.Tag}}"])
        .output();

    match output {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout)
            .lines()
            .filter(|line| !line.contains("<none>"))
            .map(|s| s.to_string())
            .collect(),
        _ => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn container_cli_is_a_path_or_the_bare_name() {
        for name in ["docker", "podman"] {
            let program = container_cli(name);
            assert!(
                program == name || program.ends_with(&format!("/{name}")),
                "{name} -> {program}"
            );
        }
    }

    #[test]
    fn container_cli_dirs_include_the_podman_installer() {
        assert!(container_cli_dirs().contains(&PathBuf::from("/opt/podman/bin")));
    }

    #[test]
    fn docker_available_returns_bool() {
        // Should not panic regardless of whether Docker is installed
        let _available = is_docker_available();
    }

    #[test]
    fn installed_probes_return_bool() {
        // Only asks the CLI for its version: never starts an engine, and must
        // not panic whether or not Docker / Podman is installed.
        let _docker = is_docker_installed();
        let _podman = is_podman_installed();
    }

    #[test]
    fn a_missing_cli_is_not_installed() {
        assert!(!cli_answers_version("termihub-no-such-container-cli-6996"));
    }

    #[test]
    fn list_images_returns_vec() {
        // Should not panic regardless of whether Docker is installed
        let images = list_docker_images();
        // If Docker is not available, we get an empty vec
        assert!(images.len() < 100_000, "Unreasonably many images detected");
    }

    #[test]
    fn podman_available_returns_bool() {
        // Should not panic regardless of whether Podman is installed
        let _available = is_podman_available();
    }

    #[test]
    fn list_podman_images_returns_vec() {
        // Should not panic regardless of whether Podman is installed
        let images = list_podman_images();
        // If Podman is not available, we get an empty vec
        assert!(images.len() < 100_000, "Unreasonably many images detected");
    }
}
