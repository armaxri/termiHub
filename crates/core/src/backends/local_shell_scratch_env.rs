//! A scratch `HOME` / `ZDOTDIR` / `XDG_*` / `HISTFILE` for every test that
//! starts a real shell (#6759).
//!
//! A test that runs a real bash, zsh, fish, sh or PowerShell on the developer's
//! machine must never read the developer's dotfiles or write to their shell
//! history: on 2026-11-10 a test run wrote 52 lines into a real PowerShell
//! history. [`ScratchShellEnv`] is the one place that builds the isolated
//! environment, and it is how every real-shell test in `termihub-core`,
//! `termihub-agent` and the desktop starts its shell:
//!
//! - [`ScratchShellEnv::local_shell`] builds a [`LocalShell`] whose spawner
//!   ([`ScratchShellSpawner`]) completes the environment of every shell it
//!   starts, whatever the connection settings say;
//! - [`ScratchShellEnv::vars`] gives the pairs for a `std::process::Command`
//!   (a bash run directly, or an agent binary whose shells inherit its
//!   environment);
//! - [`ScratchShellEnv::complete`] fills in a [`ShellCommand`] spawned through
//!   the native spawner directly.
//!
//! The variables, all under one temporary directory that is removed once the
//! last clone of the [`ScratchShellEnv`] (and every shell built from it) is
//! dropped:
//!
//! | Variable          | Value                    | Covers                          |
//! | ----------------- | ------------------------ | ------------------------------- |
//! | `HOME`            | `<dir>`                  | every `~/.…rc`, `~/.bash_sessions` |
//! | `ZDOTDIR`         | `<dir>`                  | zsh's rc files and `.zsh_history` |
//! | `XDG_CONFIG_HOME` | `<dir>/.config`          | `fish/config.fish`, pwsh profile (Unix) |
//! | `XDG_DATA_HOME`   | `<dir>/.local/share`     | fish and PSReadLine history (Unix) |
//! | `XDG_STATE_HOME`  | `<dir>/.local/state`     | per-user state                  |
//! | `XDG_CACHE_HOME`  | `<dir>/.cache`           | per-user caches                 |
//! | `HISTFILE`        | `<dir>/.th_history`      | bash and zsh history            |
//!
//! Fish keeps its history in `$XDG_DATA_HOME/fish/fish_history`
//! ([`ScratchShellEnv::fish_history`]) and PowerShell on Unix in
//! `$XDG_DATA_HOME/powershell/PSReadLine/ConsoleHost_history.txt`
//! ([`ScratchShellEnv::powershell_history`]); both directories are created.
//! An empty `.zshenv` keeps zsh from starting its new-user menu; a test
//! that needs its own rc files writes them into [`ScratchShellEnv::home`].
//!
//! A test that builds its own temporary home and passes `HOME` in its
//! settings keeps it: [`ScratchShellEnv::complete`] then derives every
//! variable the test did not set from that `HOME`, so an inherited
//! `ZDOTDIR` / `XDG_*` / `HISTFILE` of the developer's never reaches the shell.
//!
//! **Windows PowerShell history (#6766).** On Windows, PSReadLine resolves its
//! history file through the `AppData` known folder, which no environment
//! variable redirects. So on Windows the scratch environment also sets
//! `PSModulePath`, with a shim module named `PSReadLine`
//! ([`ScratchShellEnv::powershell_module_dir`]) first: PowerShell imports the
//! shim where it would import PSReadLine, and the shim loads the real module
//! and sets `-HistorySaveStyle SaveNothing`, the history path to
//! [`ScratchShellEnv::powershell_history`] and `-PredictionSource None`. It is
//! the same shim the system-test harness puts on its test apps' path
//! (`tests/system/termihub_harness/psreadline.py`, #5055).
//! `PSModulePath` is applied after `portable-pty`'s registry-merged base
//! environment, like every variable of a [`ShellCommand`], so it reaches the
//! shell. The shim is written on every platform, but only Windows needs it:
//! there `vars()` and `complete()` add the `PSModulePath` pair.
//!
//! Test-only: compiled for this crate's tests and, behind the
//! `shell-test-support` feature, for other crates' tests. Only
//! `[dev-dependencies]` enable that feature. `scripts/internal/
//! check-shell-test-isolation.mjs` fails when a test starts a real shell
//! without it.

// A test-support module: a broken scratch directory must fail the calling test.
#![allow(
    clippy::expect_used,
    reason = "test-support module: a scratch directory that cannot be made fails the test"
)]

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use super::local_shell::{LocalShell, NativeLocalShellSpawner};
use crate::errors::SessionError;
use crate::session::shell::ShellCommand;
use crate::session::traits::{LocalShellSpawner, SpawnedShell};

/// Every variable [`ScratchShellEnv`] sets, in the order it sets them.
pub const SCRATCH_VARS: [&str; 7] = [
    "HOME",
    "ZDOTDIR",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",
    "HISTFILE",
];

/// The history file name under the scratch home.
const HISTFILE_NAME: &str = ".th_history";

/// The folder under the scratch home that goes first on PowerShell's
/// `PSModulePath` (Windows); it holds the `PSReadLine` shim module.
const POWERSHELL_MODULES_DIR: &str = ".termihub-psmodules";

/// The `PSReadLine` shim module (`<modules>/PSReadLine/PSReadLine.psm1`).
///
/// PowerShell imports it at startup where it would import PSReadLine. It
/// loads the real PSReadLine (the next one on `PSModulePath`), then makes it
/// save no history at all, keep the history path inside the scratch home
/// (`<home>/.local/share/powershell/PSReadLine/ConsoleHost_history.txt`) and
/// predict nothing from history, so the developer's history is neither
/// written nor shown in a test's output.
pub const PSREADLINE_SHIM: &str = r#"# termiHub test PSReadLine shim (#6766). Never used outside tests.
#
# ScratchShellEnv (crates/core/src/backends/local_shell_scratch_env.rs) writes this
# module into a scratch HOME and puts its folder first on PSModulePath, so a
# PowerShell a test starts imports it where it would import PSReadLine. It
# loads the real PSReadLine and then keeps the developer's history untouched.

$shimRoot = Split-Path -Parent $PSScriptRoot
$real = Get-Module -ListAvailable -Name PSReadLine |
    Where-Object { -not $_.ModuleBase.StartsWith($shimRoot, [StringComparison]::OrdinalIgnoreCase) } |
    Select-Object -First 1
if ($null -eq $real) { return }
Import-Module -Name $real.Path -Global

$scratchHome = Split-Path -Parent $shimRoot
$history = Join-Path $scratchHome '.local/share/powershell/PSReadLine/ConsoleHost_history.txt'
Set-PSReadLineOption -HistorySavePath $history -HistorySaveStyle SaveNothing
if ((Get-Command Set-PSReadLineOption).Parameters.ContainsKey('PredictionSource')) {
    Set-PSReadLineOption -PredictionSource None
}
"#;

/// A throwaway home for real shells started by tests. Cheap to clone: clones
/// share one directory, removed when the last one is dropped.
#[derive(Clone)]
pub struct ScratchShellEnv {
    dir: Arc<tempfile::TempDir>,
}

impl ScratchShellEnv {
    /// Create the scratch directory with its XDG, fish and PowerShell
    /// subdirectories.
    pub fn new() -> Self {
        let dir = tempfile::Builder::new()
            .prefix("termihub-shell-home-")
            .tempdir()
            .expect("create a scratch shell HOME");
        let env = Self { dir: Arc::new(dir) };
        for sub in [
            env.fish_history().parent().map(Path::to_path_buf),
            env.powershell_history().parent().map(Path::to_path_buf),
            Some(env.home().join(".config")),
            Some(env.home().join(".local/state")),
            Some(env.home().join(".cache")),
        ]
        .into_iter()
        .flatten()
        {
            std::fs::create_dir_all(&sub).expect("create a scratch shell directory");
        }
        let shim = env.powershell_module_dir().join("PSReadLine");
        std::fs::create_dir_all(&shim).expect("create the scratch PSReadLine shim folder");
        std::fs::write(shim.join("PSReadLine.psm1"), PSREADLINE_SHIM)
            .expect("write the scratch PSReadLine shim");
        // With no startup file at all in ZDOTDIR, zsh's `zsh/newuser` module
        // starts the interactive `zsh-newuser-install` menu where a distro
        // ships it, and the shell waits on it. An empty `.zshenv` is enough.
        std::fs::write(env.home().join(".zshenv"), "").expect("create a scratch .zshenv");
        env
    }

    /// One scratch environment for the whole test process, for processes that
    /// outlive the function that starts them (an agent binary whose shells
    /// inherit its environment). Its directory stays until the OS cleans the
    /// temporary directory.
    pub fn shared() -> &'static ScratchShellEnv {
        static SHARED: OnceLock<ScratchShellEnv> = OnceLock::new();
        SHARED.get_or_init(ScratchShellEnv::new)
    }

    /// The scratch `HOME` (also `ZDOTDIR`).
    pub fn home(&self) -> &Path {
        self.dir.path()
    }

    /// The scratch `HISTFILE` (bash, zsh).
    pub fn histfile(&self) -> PathBuf {
        self.home().join(HISTFILE_NAME)
    }

    /// Where fish keeps its history under the scratch `XDG_DATA_HOME`.
    pub fn fish_history(&self) -> PathBuf {
        self.home().join(".local/share/fish/fish_history")
    }

    /// Where PowerShell on Unix keeps its PSReadLine history under the scratch
    /// `XDG_DATA_HOME`.
    pub fn powershell_history(&self) -> PathBuf {
        self.home()
            .join(".local/share/powershell/PSReadLine/ConsoleHost_history.txt")
    }

    /// The folder that goes first on PowerShell's `PSModulePath` on Windows;
    /// it holds the `PSReadLine` shim ([`PSREADLINE_SHIM`]).
    pub fn powershell_module_dir(&self) -> PathBuf {
        self.home().join(POWERSHELL_MODULES_DIR)
    }

    /// The `PSModulePath` that loads the shim before the real PSReadLine: the
    /// shim folder, both personal module folders under `documents`, then the
    /// `inherited` entries not already listed.
    ///
    /// The order matters. PowerShell 7 puts its personal, shared and
    /// `$PSHOME` module folders at the front unless they are already listed;
    /// with its personal folder listed right after the shim it inserts the
    /// other two after that folder, so the shim stays first. Windows
    /// PowerShell 5.1 uses the list as given, and adds its own personal folder
    /// only when the variable is unchanged, so that one is listed too.
    pub fn powershell_module_path(&self, documents: &Path, inherited: &str) -> String {
        let head = [
            self.powershell_module_dir(),
            documents.join("PowerShell").join("Modules"),
            documents.join("WindowsPowerShell").join("Modules"),
        ]
        .map(|p| p.to_string_lossy().into_owned());
        let norm = |entry: &str| entry.trim_end_matches(['\\', '/']).to_lowercase();
        let mut seen: std::collections::HashSet<String> = head.iter().map(|e| norm(e)).collect();
        let mut entries: Vec<String> = head.to_vec();
        for entry in inherited.split(';') {
            if !entry.is_empty() && seen.insert(norm(entry)) {
                entries.push(entry.to_string());
            }
        }
        entries.join(";")
    }

    /// The PowerShell pairs for a Windows shell: `PSModulePath` with the
    /// shim first (see [`Self::powershell_module_path`]).
    pub fn powershell_vars(&self, documents: &Path, inherited: &str) -> Vec<(String, String)> {
        vec![(
            POWERSHELL_MODULE_PATH_VAR.to_string(),
            self.powershell_module_path(documents, inherited),
        )]
    }

    /// The pairs this platform adds to [`SCRATCH_VARS`]: on Windows the
    /// PowerShell ones, built from the user's Documents folder and this
    /// process's `PSModulePath`; nothing elsewhere.
    fn platform_vars(&self) -> Vec<(String, String)> {
        #[cfg(windows)]
        {
            let documents = windows_documents_dir().unwrap_or_else(|| {
                PathBuf::from(std::env::var_os("USERPROFILE").unwrap_or_default()).join("Documents")
            });
            let inherited = std::env::var(POWERSHELL_MODULE_PATH_VAR).unwrap_or_default();
            self.powershell_vars(&documents, &inherited)
        }
        #[cfg(not(windows))]
        {
            Vec::new()
        }
    }

    /// Every [`SCRATCH_VARS`] pair, plus `PSModulePath` on Windows, for
    /// `Command::envs`.
    pub fn vars(&self) -> Vec<(String, String)> {
        let mut vars = vars_under(self.home());
        vars.extend(self.platform_vars());
        vars
    }

    /// The pairs as a connection's `envVars` (`[{ "key", "value" }]`).
    pub fn env_vars_json(&self) -> serde_json::Value {
        serde_json::Value::Array(
            self.vars()
                .into_iter()
                .map(|(key, value)| serde_json::json!({ "key": key, "value": value }))
                .collect(),
        )
    }

    /// Fill in every [`SCRATCH_VARS`] entry `env` does not set. With no `HOME`
    /// in `env` they point into the scratch directory; with one, they are
    /// derived from that `HOME`, so a test's own temporary home keeps working.
    /// On Windows it also adds the shim `PSModulePath` unless `env` sets one
    /// (in any letter case).
    pub fn complete(&self, env: &mut HashMap<String, String>) {
        self.complete_with(env, self.platform_vars());
    }

    /// [`Self::complete`] with `extra` (the platform pairs) passed in, so the
    /// Windows behaviour is testable everywhere.
    pub fn complete_with(&self, env: &mut HashMap<String, String>, extra: Vec<(String, String)>) {
        let home = env
            .get("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| self.home().to_path_buf());
        for (key, value) in vars_under(&home) {
            env.entry(key).or_insert(value);
        }
        for (key, value) in extra {
            // Windows variable names ignore case: never add a second spelling.
            if !env.keys().any(|k| k.eq_ignore_ascii_case(&key)) {
                env.insert(key, value);
            }
        }
    }

    /// A native-PTY [`ScratchShellSpawner`] over this directory.
    pub fn spawner(&self) -> ScratchShellSpawner {
        self.spawner_over(NativeLocalShellSpawner)
    }

    /// A [`ScratchShellSpawner`] that completes the environment and then
    /// hands the command to `inner`.
    pub fn spawner_over<S: LocalShellSpawner>(&self, inner: S) -> ScratchShellSpawner<S> {
        ScratchShellSpawner {
            env: self.clone(),
            inner,
        }
    }

    /// A disconnected [`LocalShell`] whose every shell starts in this scratch
    /// environment. The shell keeps the directory alive.
    pub fn local_shell(&self) -> LocalShell<ScratchShellSpawner> {
        LocalShell::with_spawner(self.spawner())
    }
}

impl Default for ScratchShellEnv {
    fn default() -> Self {
        Self::new()
    }
}

/// The variable PowerShell finds its modules through.
pub const POWERSHELL_MODULE_PATH_VAR: &str = "PSModulePath";

/// The user's Documents known folder, where both PowerShells keep their
/// personal module folders, or `None` when the shell API cannot say.
#[cfg(windows)]
fn windows_documents_dir() -> Option<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::System::Com::CoTaskMemFree;
    use windows_sys::Win32::UI::Shell::{FOLDERID_Documents, SHGetKnownFolderPath};

    let mut raw: windows_sys::core::PWSTR = std::ptr::null_mut();
    // SAFETY: a plain Win32 call with a valid GUID and out-pointer; the
    // function allocates the string, freed below whatever it returned.
    let hr =
        unsafe { SHGetKnownFolderPath(&FOLDERID_Documents, 0, std::ptr::null_mut(), &mut raw) };
    let path = if hr >= 0 && !raw.is_null() {
        // SAFETY: on success `raw` is a NUL-terminated UTF-16 string.
        let wide = unsafe {
            let len = (0..).take_while(|&i| *raw.add(i) != 0).count();
            std::slice::from_raw_parts(raw, len)
        };
        Some(PathBuf::from(std::ffi::OsString::from_wide(wide)))
    } else {
        None
    };
    // SAFETY: `raw` is null or the buffer SHGetKnownFolderPath allocated.
    unsafe { CoTaskMemFree(raw as *const core::ffi::c_void) };
    path
}

/// The [`SCRATCH_VARS`] pairs for a home at `home`.
fn vars_under(home: &Path) -> Vec<(String, String)> {
    let path = |rel: &str| {
        if rel.is_empty() {
            home.to_string_lossy().into_owned()
        } else {
            home.join(rel).to_string_lossy().into_owned()
        }
    };
    SCRATCH_VARS
        .iter()
        .zip([
            "",
            "",
            ".config",
            ".local/share",
            ".local/state",
            ".cache",
            HISTFILE_NAME,
        ])
        .map(|(key, rel)| ((*key).to_string(), path(rel)))
        .collect()
}

/// A [`LocalShellSpawner`] that gives every shell the scratch environment of
/// its [`ScratchShellEnv`] (see [`ScratchShellEnv::complete`]) before `inner`
/// starts it.
pub struct ScratchShellSpawner<S: LocalShellSpawner = NativeLocalShellSpawner> {
    env: ScratchShellEnv,
    inner: S,
}

impl<S: LocalShellSpawner> ScratchShellSpawner<S> {
    /// The scratch environment this spawner applies.
    pub fn env(&self) -> &ScratchShellEnv {
        &self.env
    }
}

impl<S: LocalShellSpawner> LocalShellSpawner for ScratchShellSpawner<S> {
    fn spawn(&self, command: &ShellCommand) -> Result<SpawnedShell, SessionError> {
        let mut command = command.clone();
        self.env.complete(&mut command.env);
        self.inner.spawn(&command)
    }
}

#[cfg(test)]
#[path = "local_shell_scratch_env_tests.rs"]
mod tests;
