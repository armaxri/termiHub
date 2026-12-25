//! The shell a Docker / Podman session runs (#6994).
//!
//! An empty Shell field means **Auto**: bash when the container has it, else
//! sh. A plain `/bin/sh` default gave Debian and Ubuntu images `dash` — no
//! history, no completion, arrow keys printing `^[[A` — although most
//! application images ship bash. The probe runs inside the container as part
//! of the interactive exec itself, so it costs no extra round trip and works
//! the same for new, existing and Compose containers.

use crate::connection::SelectOption;

/// Placeholder and hint text for the Shell field.
pub(super) const AUTO_SHELL_LABEL: &str = "Auto (bash, else sh)";

/// The shells the Shell field suggests (#8757): Auto (an empty value), then
/// the common container shells. Any other shell can still be typed.
pub(super) fn shell_suggestions() -> Vec<SelectOption> {
    let auto = SelectOption {
        value: String::new(),
        label: "Auto".to_string(),
        description: Some("bash when the container has it, else sh".to_string()),
    };
    std::iter::once(auto)
        .chain(
            ["bash", "sh", "zsh", "ash"]
                .into_iter()
                .map(|name| SelectOption {
                    value: name.to_string(),
                    label: name.to_string(),
                    description: None,
                }),
        )
        .collect()
}

/// The probe an empty Shell field runs: `exec` bash when it is on the
/// container's `PATH`, else `exec` sh. `exec` replaces the probing shell, so
/// the session's process is the chosen shell itself.
const AUTO_SHELL_SCRIPT: &str = "if command -v bash >/dev/null 2>&1; then exec bash; fi; exec sh";

/// The exec command for the configured `shell`: that program when one is set,
/// else the [Auto](AUTO_SHELL_SCRIPT) probe through `/bin/sh`.
pub(super) fn shell_command(shell: Option<&str>) -> Vec<String> {
    match shell.map(str::trim).filter(|s| !s.is_empty()) {
        Some(program) => vec![program.to_string()],
        None => vec![
            "/bin/sh".to_string(),
            "-c".to_string(),
            AUTO_SHELL_SCRIPT.to_string(),
        ],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suggestions_start_with_auto_then_the_common_shells() {
        let options = shell_suggestions();
        let values: Vec<&str> = options.iter().map(|o| o.value.as_str()).collect();
        assert_eq!(values, vec!["", "bash", "sh", "zsh", "ash"]);
        assert_eq!(options[0].label, "Auto");
        // Picking Auto stores the empty value, which runs the probe.
        assert_eq!(shell_command(Some(&options[0].value)), shell_command(None));
    }

    #[test]
    fn a_configured_shell_runs_as_is() {
        assert_eq!(shell_command(Some("/bin/zsh")), vec!["/bin/zsh"]);
        assert_eq!(shell_command(Some("  /bin/bash ")), vec!["/bin/bash"]);
    }

    #[test]
    fn an_empty_shell_runs_the_auto_probe() {
        for shell in [None, Some(""), Some("   ")] {
            let cmd = shell_command(shell);
            assert_eq!(cmd[..2], ["/bin/sh", "-c"], "{shell:?}");
            assert_eq!(cmd[2], AUTO_SHELL_SCRIPT);
        }
    }

    /// Run the Auto probe under the host's `/bin/sh` with a `PATH` holding
    /// only stand-in `bash` / `sh` scripts that print their name, the way the
    /// container's exec would run it. No container is started.
    #[cfg(unix)]
    fn probe_picks(with_bash: bool) -> String {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let mut names = vec!["sh"];
        if with_bash {
            names.push("bash");
        }
        for name in names {
            let path = dir.path().join(name);
            std::fs::write(&path, format!("#!/bin/sh\necho {name}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let cmd = shell_command(None);
        let out = std::process::Command::new(&cmd[0])
            .args(&cmd[1..])
            .env_clear()
            .env("PATH", dir.path())
            .env("HOME", dir.path())
            .output()
            .unwrap();
        String::from_utf8(out.stdout).unwrap().trim().to_string()
    }

    #[cfg(unix)]
    #[test]
    fn auto_picks_bash_when_the_container_has_it() {
        assert_eq!(probe_picks(true), "bash");
    }

    #[cfg(unix)]
    #[test]
    fn auto_falls_back_to_sh_without_bash() {
        assert_eq!(probe_picks(false), "sh");
    }
}
