//! Checks a local shell's start-up inputs before it is spawned (#6749).
//!
//! A local shell depends on two things the user typed: its **starting
//! directory** and its **shell program**. When either is wrong the PTY layer
//! behaves differently per OS: on macOS/Linux `portable-pty` silently starts a
//! missing directory's shell in home, on Windows the spawn fails with a raw
//! `os error 267`. A missing shell program surfaced as an unclassified
//! "Spawn failed: Unable to spawn …".
//!
//! These checks run before the spawn, the same way on every OS:
//!
//! - [`fall_back_from_missing_directory`] starts a shell whose directory is
//!   missing in home, and reports it so the user is told
//!   ([`missing_directory_notice`]) instead of left guessing.
//! - [`check_shell_program`] finds a missing or non-executable shell program,
//!   which [`shell_program_error`] turns into a typed
//!   [`ConnectFailureKind`] the UI shows with a hint.
//!
//! The filesystem is reached only through an injected probe, so every rule is
//! unit-testable on any platform; [`path_kind`] is the live probe.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use crate::errors::{ConnectFailureKind, SessionError};
use crate::session::shell::ShellCommand;

/// What a path holds, as far as starting a shell goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PathKind {
    /// Nothing exists there.
    Missing,
    /// A directory.
    Directory,
    /// A file (or another non-directory entry), executable or not.
    File {
        /// Whether the OS would run it.
        executable: bool,
    },
}

/// The live filesystem's [`PathKind`] for `path`.
///
/// On Unix a file is executable when any execute bit is set. On Windows every
/// file counts as executable, and an entry that cannot be opened but exists —
/// an app execution alias such as a Store-installed `pwsh.exe` — counts as an
/// executable file, because it runs.
pub fn path_kind(path: &Path) -> PathKind {
    match std::fs::metadata(path) {
        Ok(meta) if meta.is_dir() => PathKind::Directory,
        Ok(meta) => PathKind::File {
            executable: is_executable(&meta),
        },
        Err(_) if cfg!(windows) && std::fs::symlink_metadata(path).is_ok() => {
            PathKind::File { executable: true }
        }
        Err(_) => PathKind::Missing,
    }
}

#[cfg(unix)]
fn is_executable(meta: &std::fs::Metadata) -> bool {
    use std::os::unix::fs::PermissionsExt;
    meta.permissions().mode() & 0o111 != 0
}

#[cfg(not(unix))]
fn is_executable(_meta: &std::fs::Metadata) -> bool {
    true
}

/// Start a shell whose working directory is missing in `home` instead.
///
/// Returns the missing directory when `command.cwd` names something that is
/// not a directory; `command.cwd` then becomes `home`, or `None` (the PTY
/// layer's own default) when home is not a directory either. Returns `None`
/// and leaves the command unchanged when the directory exists or none is set.
pub fn fall_back_from_missing_directory(
    command: &mut ShellCommand,
    home: Option<PathBuf>,
    kind_of: impl Fn(&Path) -> PathKind,
) -> Option<PathBuf> {
    let cwd = command.cwd.as_deref()?;
    if kind_of(cwd) == PathKind::Directory {
        return None;
    }
    let missing = cwd.to_path_buf();
    command.cwd = home.filter(|home| kind_of(home) == PathKind::Directory);
    Some(missing)
}

/// The dim line written into the terminal when the shell started somewhere
/// else than its configured directory (#6749), so the fallback is never
/// silent. `started_in` is where it started, if known.
pub fn missing_directory_notice(missing: &Path, started_in: Option<&Path>) -> Vec<u8> {
    let started = started_in
        .map(|dir| dir.display().to_string())
        .unwrap_or_else(|| "the default directory".to_string());
    format!(
        "\x1b[2mtermiHub: starting directory {} not found, started in {started}\x1b[0m\r\n",
        missing.display()
    )
    .into_bytes()
}

/// Why a shell program cannot be started.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellProgramProblem {
    /// No such file, or nothing of that name on `PATH`.
    NotFound,
    /// The path names a directory.
    IsDirectory,
    /// The file exists but is not executable.
    NotExecutable,
}

impl ShellProgramProblem {
    /// The worse of two findings: an existing but unusable program says more
    /// than "not found", so it wins.
    fn worse(self, other: Self) -> Self {
        fn rank(problem: ShellProgramProblem) -> u8 {
            match problem {
                ShellProgramProblem::NotFound => 0,
                ShellProgramProblem::IsDirectory => 1,
                ShellProgramProblem::NotExecutable => 2,
            }
        }
        if rank(other) > rank(self) {
            other
        } else {
            self
        }
    }
}

/// Where a bare program name is looked up.
#[derive(Debug, Clone, Default)]
pub struct ProgramLookup {
    /// The directories searched for a bare name, in order.
    pub search_dirs: Vec<PathBuf>,
    /// Extensions tried on a name that has none (Windows `PATHEXT`, with the
    /// leading dot); empty elsewhere.
    pub extensions: Vec<String>,
    /// Whether `\` separates path components (Windows).
    pub backslash_is_separator: bool,
}

impl ProgramLookup {
    /// The lookup the PTY layer would do for `command` on this host: the
    /// `PATH` the shell gets (its own environment's, else termiHub's), plus on
    /// Windows the `PATHEXT` extensions and the system directories
    /// `CreateProcess` also searches.
    pub fn for_command(command: &ShellCommand) -> Self {
        let windows = cfg!(windows);
        let env_var = |name: &str| -> Option<std::ffi::OsString> {
            command
                .env
                .iter()
                .find(|(key, _)| {
                    if windows {
                        key.eq_ignore_ascii_case(name)
                    } else {
                        key.as_str() == name
                    }
                })
                .map(|(_, value)| value.into())
                .or_else(|| std::env::var_os(name))
        };
        let mut search_dirs: Vec<PathBuf> = env_var("PATH")
            .map(|path| std::env::split_paths(&path).collect())
            .unwrap_or_default();
        let mut extensions = Vec::new();
        if windows {
            if let Some(root) = std::env::var_os("SYSTEMROOT") {
                let root = PathBuf::from(root);
                search_dirs.push(root.join("System32"));
                search_dirs.push(root);
            }
            if let Some(dir) = std::env::current_exe()
                .ok()
                .and_then(|exe| exe.parent().map(Path::to_path_buf))
            {
                search_dirs.push(dir);
            }
            let pathext = env_var("PATHEXT")
                .map(|value| value.to_string_lossy().into_owned())
                .unwrap_or_else(|| ".COM;.EXE;.BAT;.CMD".to_string());
            extensions = pathext
                .split(';')
                .filter(|ext| ext.starts_with('.') && ext.len() > 1)
                .map(str::to_string)
                .collect();
        }
        Self {
            search_dirs,
            extensions,
            backslash_is_separator: windows,
        }
    }

    /// Whether `program` names a path rather than a bare name to look up.
    pub fn is_path(&self, program: &str) -> bool {
        program.contains('/') || (self.backslash_is_separator && program.contains('\\'))
    }

    /// `base`, then `base` with each extension when it has none.
    fn candidates(&self, base: &Path) -> Vec<PathBuf> {
        let mut candidates = vec![base.to_path_buf()];
        if base.extension().is_none() {
            for ext in &self.extensions {
                let mut name = base.as_os_str().to_os_string();
                name.push(ext);
                candidates.push(PathBuf::from(name));
            }
        }
        candidates
    }
}

/// Check that `program` names something the OS can run, without running it.
///
/// A path (`/opt/foo/bin/mysh`, `C:\tools\nu.exe`) is checked where it points;
/// a relative one is resolved against `cwd`, the shell's working directory. A
/// bare name (`zsh`, `pwsh`) is searched in the lookup's directories. The
/// first executable candidate wins; otherwise the most telling problem is
/// returned (not executable, then a directory, then not found).
pub fn check_shell_program(
    program: &str,
    cwd: Option<&Path>,
    lookup: &ProgramLookup,
    kind_of: impl Fn(&Path) -> PathKind,
) -> Result<(), ShellProgramProblem> {
    let resolve = |path: &Path| -> PathBuf {
        match cwd {
            Some(cwd) if path.is_relative() => cwd.join(path),
            _ => path.to_path_buf(),
        }
    };
    let bases: Vec<PathBuf> = if lookup.is_path(program) {
        vec![resolve(Path::new(program))]
    } else {
        lookup
            .search_dirs
            .iter()
            .filter(|dir| !dir.as_os_str().is_empty())
            .map(|dir| resolve(dir).join(program))
            .collect()
    };
    let mut problem = ShellProgramProblem::NotFound;
    for candidate in bases.iter().flat_map(|base| lookup.candidates(base)) {
        match kind_of(&candidate) {
            PathKind::File { executable: true } => return Ok(()),
            PathKind::File { executable: false } => {
                problem = problem.worse(ShellProgramProblem::NotExecutable)
            }
            PathKind::Directory => problem = problem.worse(ShellProgramProblem::IsDirectory),
            PathKind::Missing => {}
        }
    }
    Err(problem)
}

/// The typed error for a shell program that cannot be started (#6749):
/// `not_found` for a missing one, `permission_denied` for a directory or a
/// file without execute permission. The message names the program; the UI
/// supplies the heading and the hint from the kind.
pub fn shell_program_error(program: &str, problem: ShellProgramProblem) -> SessionError {
    match problem {
        ShellProgramProblem::NotFound => SessionError::classified(
            ConnectFailureKind::NotFound,
            format!("The shell program {program} was not found"),
        ),
        ShellProgramProblem::IsDirectory => SessionError::classified(
            ConnectFailureKind::PermissionDenied,
            format!("The shell program {program} is a directory, not a program"),
        ),
        ShellProgramProblem::NotExecutable => SessionError::classified(
            ConnectFailureKind::PermissionDenied,
            format!("The shell program {program} is not executable"),
        ),
    }
}

/// What a spawn of `command` should do about its program, decided before
/// spawning (#6749).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProgramVerdict {
    /// Spawn it.
    Spawn,
    /// A path that cannot be run: fail now with this problem, no spawn.
    Refuse(ShellProgramProblem),
    /// A bare name not found where termiHub looked. Spawn anyway — on Windows
    /// the child's `PATH` comes from the registry and may hold it — and report
    /// this problem only if the spawn fails.
    SpawnOrReport(ShellProgramProblem),
}

/// The [`ProgramVerdict`] for `command`.
pub fn program_verdict(
    command: &ShellCommand,
    lookup: &ProgramLookup,
    kind_of: impl Fn(&Path) -> PathKind,
) -> ProgramVerdict {
    match check_shell_program(&command.program, command.cwd.as_deref(), lookup, kind_of) {
        Ok(()) => ProgramVerdict::Spawn,
        Err(problem) if lookup.is_path(&command.program) => ProgramVerdict::Refuse(problem),
        Err(problem) => ProgramVerdict::SpawnOrReport(problem),
    }
}

#[cfg(test)]
#[path = "shell_start_tests.rs"]
mod tests;
