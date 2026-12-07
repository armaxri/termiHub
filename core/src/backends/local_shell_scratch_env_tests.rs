//! Unit tests for [`ScratchShellEnv`] (#6759). None of them starts a shell:
//! the spawner is checked against a recording inner spawner.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use super::*;

fn map(pairs: &[(&str, &str)]) -> HashMap<String, String> {
    pairs
        .iter()
        .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
        .collect()
}

fn command(env: HashMap<String, String>) -> ShellCommand {
    ShellCommand {
        program: "bash".to_string(),
        args: vec![],
        env,
        cwd: None,
        cols: 80,
        rows: 24,
    }
}

/// Records the environment of the command it is asked to spawn and fails.
#[derive(Default, Clone)]
struct Recording(Arc<Mutex<Option<HashMap<String, String>>>>);

impl LocalShellSpawner for Recording {
    fn spawn(&self, command: &ShellCommand) -> Result<SpawnedShell, SessionError> {
        *self.0.lock().expect("lock") = Some(command.env.clone());
        Err(SessionError::SpawnFailed("recorded".to_string()))
    }
}

#[test]
fn every_variable_points_into_the_scratch_home() {
    let env = ScratchShellEnv::new();
    let vars: HashMap<_, _> = env.vars().into_iter().collect();
    assert_eq!(vars.len(), SCRATCH_VARS.len());
    for key in SCRATCH_VARS {
        let value = vars.get(key).unwrap_or_else(|| panic!("{key} missing"));
        assert!(
            Path::new(value).starts_with(env.home()),
            "{key}={value} is outside {}",
            env.home().display()
        );
    }
    assert_eq!(vars["HOME"], env.home().to_string_lossy());
    assert_eq!(vars["ZDOTDIR"], env.home().to_string_lossy());
    assert_eq!(vars["HISTFILE"], env.histfile().to_string_lossy());
}

#[test]
fn the_home_is_not_the_developers() {
    let env = ScratchShellEnv::new();
    assert!(env.home().starts_with(std::env::temp_dir()));
    if let Some(real) = std::env::var_os("HOME") {
        assert_ne!(env.home(), Path::new(&real));
    }
}

#[test]
fn fish_and_powershell_history_live_under_the_scratch_data_home() {
    let env = ScratchShellEnv::new();
    let data = env.home().join(".local/share");
    assert!(env.fish_history().starts_with(&data));
    assert!(env.powershell_history().starts_with(&data));
    assert!(env.fish_history().parent().expect("dir").is_dir());
    assert!(env.powershell_history().parent().expect("dir").is_dir());
    for sub in [".config", ".local/state", ".cache"] {
        assert!(env.home().join(sub).is_dir(), "{sub} not created");
    }
    assert!(
        env.home().join(".zshenv").is_file(),
        "an empty .zshenv keeps zsh's new-user menu away"
    );
}

#[test]
fn complete_fills_every_missing_variable_from_the_scratch_home() {
    let env = ScratchShellEnv::new();
    let mut vars = map(&[("TERM", "xterm-256color")]);
    env.complete(&mut vars);
    let expected: HashMap<_, _> = env.vars().into_iter().collect();
    for key in SCRATCH_VARS {
        assert_eq!(vars[key], expected[key], "{key}");
    }
    assert_eq!(vars["TERM"], "xterm-256color");
}

#[test]
fn complete_keeps_a_tests_own_home_and_derives_the_rest_from_it() {
    let env = ScratchShellEnv::new();
    let own = tempfile::tempdir().expect("own home");
    let own_str = own.path().to_string_lossy().into_owned();
    let mut vars = map(&[("HOME", &own_str), ("HISTFILE", "/scratch/custom")]);
    env.complete(&mut vars);
    assert_eq!(vars["HOME"], own_str);
    assert_eq!(vars["HISTFILE"], "/scratch/custom");
    assert_eq!(vars["ZDOTDIR"], own_str);
    for key in [
        "XDG_CONFIG_HOME",
        "XDG_DATA_HOME",
        "XDG_STATE_HOME",
        "XDG_CACHE_HOME",
    ] {
        assert!(
            Path::new(&vars[key]).starts_with(own.path()),
            "{key}={}",
            vars[key]
        );
    }
}

#[test]
fn env_vars_json_is_a_connection_env_list() {
    let env = ScratchShellEnv::new();
    let list = env.env_vars_json();
    let entries = list.as_array().expect("array");
    assert_eq!(entries.len(), SCRATCH_VARS.len());
    assert_eq!(entries[0]["key"], "HOME");
    assert_eq!(entries[0]["value"], env.home().to_string_lossy().as_ref());
}

#[test]
fn the_spawner_hands_the_completed_environment_to_the_inner_spawner() {
    let env = ScratchShellEnv::new();
    let recording = Recording::default();
    let spawner = env.spawner_over(recording.clone());
    let result = spawner.spawn(&command(map(&[("ZDOTDIR", "/own/zdotdir")])));
    assert!(
        result.is_err(),
        "the recording spawner never starts anything"
    );
    let seen = recording.0.lock().expect("lock").clone().expect("spawned");
    assert_eq!(seen["ZDOTDIR"], "/own/zdotdir");
    assert_eq!(seen["HOME"], env.home().to_string_lossy());
    assert_eq!(seen["HISTFILE"], env.histfile().to_string_lossy());
}

#[test]
fn a_local_shell_keeps_its_scratch_directory_alive() {
    let home = {
        let env = ScratchShellEnv::new();
        let shell = env.local_shell();
        let home = env.home().to_path_buf();
        drop(env);
        assert!(home.is_dir(), "the shell still holds the directory");
        drop(shell);
        home
    };
    assert!(!home.exists(), "the directory goes with the last holder");
}

#[test]
fn the_shared_environment_is_one_directory_for_the_process() {
    let first = ScratchShellEnv::shared();
    let second = ScratchShellEnv::shared();
    assert_eq!(first.home(), second.home());
    assert!(first.home().is_dir());
}
