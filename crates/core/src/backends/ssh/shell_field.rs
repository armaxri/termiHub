//! The SSH connection's **Shell** field (#7460).
//!
//! Empty (the default), the session starts the account's login shell with a
//! plain `shell` request, as before. Set, the session runs the field's text
//! on its PTY instead (an SSH `exec` request), the way `ssh -t host zsh`
//! does: the host's login shell starts it, so a bare name is looked up on the
//! host's `PATH` and arguments such as `zsh -l` are passed through. The text
//! is sent as written, never rewritten into a syntax the login shell might
//! not speak (cmd.exe and PowerShell have no `exec`).
//!
//! Unlike the internal `remoteCommand` (#7451), the chosen program is an
//! interactive shell, so the session still types its setup into it: the
//! env-var fallback, the X11 lines and the shell-integration hook. They are
//! typed in the chosen shell's syntax, told by its program name
//! ([`chosen_shell_flavor`]); a shell termiHub does not know gets nothing
//! typed, the same as a login shell whose probe found nothing.

use super::remote_shell::RemoteShell;

/// The command an SSH session runs in place of the login shell, if any.
///
/// The internal `remote_command` (#7451) wins over the Shell field: agent
/// setup runs a plain `sh` whatever shell the connection names. An empty or
/// blank Shell field means the login shell.
pub fn session_command<'a>(
    remote_command: Option<&'a str>,
    shell: Option<&'a str>,
) -> Option<&'a str> {
    remote_command.or_else(|| shell.map(str::trim).filter(|s| !s.is_empty()))
}

/// Whether `shell` (as the login-shell probe classified it) runs on a
/// Windows host.
fn on_windows_host(shell: RemoteShell) -> bool {
    matches!(
        shell,
        RemoteShell::WindowsPosix
            | RemoteShell::Fish { windows: true, .. }
            | RemoteShell::PowerShell
            | RemoteShell::Cmd
    )
}

/// The program a Shell field names, lower-cased, without directory or
/// `.exe`: `/usr/bin/zsh -l` → `zsh`, `"C:\Program Files\PowerShell\7\pwsh.exe"`
/// → `pwsh`.
fn program_name(command: &str) -> String {
    let command = command.trim();
    let program = match command.strip_prefix('"') {
        Some(rest) => rest.split('"').next().unwrap_or(rest),
        None => command.split_whitespace().next().unwrap_or(""),
    };
    let base = program.rsplit(['/', '\\']).next().unwrap_or(program);
    let base = base.to_ascii_lowercase();
    match base.strip_suffix(".exe") {
        Some(stem) => stem.to_string(),
        None => base,
    }
}

/// The flavour of the shell a Shell field names, for typing its setup.
///
/// `login` is what the login-shell probe found: it says which kind of host
/// this is (Windows or not) and, for fish, which version runs there. When it
/// found nothing ([`RemoteShell::Unknown`]) the chosen shell is unknown too,
/// so nothing is typed, as without a Shell field.
///
/// - a POSIX shell (`bash`, `zsh`, `sh`, `dash`, `ksh`...) gets the POSIX
///   setup, unfiltered on a Windows host as for a Git Bash login shell
/// - `fish` gets the fish setup. Its version is only known when the login
///   shell is fish as well; otherwise no hook line is typed (fish 4 marks
///   its prompts by itself, and a fish 3 hook would be typed into fish 4)
/// - `pwsh` / `powershell` get the PowerShell setup, `cmd` the cmd.exe one
///   (on a Windows host only)
/// - anything else (`tcsh`, `nu`, a script...) is unknown: nothing is typed
pub fn chosen_shell_flavor(command: &str, login: RemoteShell) -> RemoteShell {
    if login == RemoteShell::Unknown {
        return RemoteShell::Unknown;
    }
    let windows = on_windows_host(login);
    match program_name(command).as_str() {
        "sh" | "bash" | "zsh" | "dash" | "ash" | "ksh" | "ksh93" | "mksh" | "pdksh" | "oksh"
        | "yash" | "posh" | "busybox" => {
            if windows {
                RemoteShell::WindowsPosix
            } else {
                RemoteShell::Posix
            }
        }
        "fish" => match login {
            RemoteShell::Fish { .. } => login,
            _ => RemoteShell::Fish {
                native_integration: true,
                windows,
            },
        },
        "pwsh" | "powershell" => {
            if windows {
                RemoteShell::PowerShell
            } else {
                RemoteShell::UnixPowerShell
            }
        }
        "cmd" if windows => RemoteShell::Cmd,
        _ => RemoteShell::Unknown,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_empty_shell_field_starts_the_login_shell() {
        for shell in [None, Some(""), Some("   ")] {
            assert_eq!(session_command(None, shell), None, "{shell:?}");
        }
    }

    #[test]
    fn a_shell_field_is_run_as_written_trimmed() {
        assert_eq!(session_command(None, Some("/bin/zsh")), Some("/bin/zsh"));
        assert_eq!(session_command(None, Some("  zsh -l ")), Some("zsh -l"));
    }

    #[test]
    fn the_internal_remote_command_wins_over_the_shell_field() {
        assert_eq!(
            session_command(Some("exec sh"), Some("/bin/zsh")),
            Some("exec sh")
        );
        assert_eq!(session_command(Some("exec sh"), None), Some("exec sh"));
    }

    #[test]
    fn program_names_drop_path_arguments_case_and_exe() {
        assert_eq!(program_name("/usr/bin/zsh -l"), "zsh");
        assert_eq!(program_name("bash"), "bash");
        assert_eq!(
            program_name(r#""C:\Program Files\PowerShell\7\pwsh.exe" -NoLogo"#),
            "pwsh"
        );
        assert_eq!(program_name(r"C:\Windows\System32\CMD.EXE"), "cmd");
        assert_eq!(program_name(""), "");
    }

    #[test]
    fn a_posix_shell_gets_the_posix_setup_on_either_host() {
        for login in [
            RemoteShell::Posix,
            RemoteShell::UnixPowerShell,
            RemoteShell::Fish {
                native_integration: false,
                windows: false,
            },
        ] {
            for shell in ["/bin/zsh", "bash -l", "sh", "/usr/bin/dash", "ksh"] {
                assert_eq!(
                    chosen_shell_flavor(shell, login),
                    RemoteShell::Posix,
                    "{shell} from {login:?}"
                );
            }
        }
        for login in [RemoteShell::Cmd, RemoteShell::PowerShell] {
            assert_eq!(
                chosen_shell_flavor(r"C:\msys64\usr\bin\bash.exe", login),
                RemoteShell::WindowsPosix
            );
        }
    }

    #[test]
    fn fish_keeps_the_login_fish_version_or_types_no_hook() {
        let fish3 = RemoteShell::Fish {
            native_integration: false,
            windows: false,
        };
        assert_eq!(chosen_shell_flavor("fish", fish3), fish3);
        assert_eq!(
            chosen_shell_flavor("/usr/local/bin/fish", RemoteShell::Posix),
            RemoteShell::Fish {
                native_integration: true,
                windows: false,
            }
        );
    }

    #[test]
    fn powershell_and_cmd_follow_the_host() {
        assert_eq!(
            chosen_shell_flavor("pwsh", RemoteShell::Posix),
            RemoteShell::UnixPowerShell
        );
        assert_eq!(
            chosen_shell_flavor("powershell.exe", RemoteShell::Cmd),
            RemoteShell::PowerShell
        );
        assert_eq!(
            chosen_shell_flavor("cmd.exe", RemoteShell::PowerShell),
            RemoteShell::Cmd
        );
        assert_eq!(
            chosen_shell_flavor("cmd", RemoteShell::Posix),
            RemoteShell::Unknown
        );
    }

    #[test]
    fn an_unknown_shell_or_host_types_nothing() {
        for shell in ["tcsh", "nu", "/opt/bin/my-shell.py", ""] {
            assert_eq!(
                chosen_shell_flavor(shell, RemoteShell::Posix),
                RemoteShell::Unknown,
                "{shell}"
            );
        }
        assert_eq!(
            chosen_shell_flavor("/bin/zsh", RemoteShell::Unknown),
            RemoteShell::Unknown
        );
    }
}
