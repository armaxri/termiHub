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
//! **Windows PowerShell history.** On Windows, PSReadLine resolves its history
//! file through the known-folder API (`%APPDATA%` as the shell reads it from
//! the user profile), which no environment variable redirects. A Windows test
//! that types into PowerShell passes `-HistorySaveStyle SaveNothing` itself or
//! runs only on a CI runner.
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

    /// Every [`SCRATCH_VARS`] pair, for `Command::envs`.
    pub fn vars(&self) -> Vec<(String, String)> {
        vars_under(self.home())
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
    pub fn complete(&self, env: &mut HashMap<String, String>) {
        let home = env
            .get("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| self.home().to_path_buf());
        for (key, value) in vars_under(&home) {
            env.entry(key).or_insert(value);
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
