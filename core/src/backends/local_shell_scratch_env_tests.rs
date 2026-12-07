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
    let mut vars: HashMap<_, _> = env.vars().into_iter().collect();
    let module_path = vars.remove(POWERSHELL_MODULE_PATH_VAR);
    assert_eq!(
        module_path.is_some(),
        cfg!(windows),
        "PSModulePath only on Windows"
    );
    if let Some(module_path) = module_path {
        let first = module_path.split(';').next().unwrap_or_default();
        assert_eq!(Path::new(first), env.powershell_module_dir());
    }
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
    assert_eq!(entries.len(), env.vars().len());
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

// --- Windows PowerShell history (#6766) -------------------------------------

#[test]
fn the_psreadline_shim_is_written_into_the_scratch_module_folder() {
    let env = ScratchShellEnv::new();
    let dir = env.powershell_module_dir();
    assert!(dir.starts_with(env.home()));
    let shim = dir.join("PSReadLine").join("PSReadLine.psm1");
    let text = std::fs::read_to_string(&shim).expect("shim written");
    assert_eq!(text, PSREADLINE_SHIM);
}

#[test]
fn the_shim_saves_no_history_and_predicts_none() {
    // The shim must load the real module (never itself) and then switch
    // history off, keep its path in the scratch home and stop predictions.
    for needle in [
        "Get-Module -ListAvailable -Name PSReadLine",
        "-not $_.ModuleBase.StartsWith($shimRoot",
        "Import-Module -Name $real.Path -Global",
        "-HistorySaveStyle SaveNothing",
        "-HistorySavePath $history",
        "-PredictionSource None",
    ] {
        assert!(PSREADLINE_SHIM.contains(needle), "shim lacks {needle:?}");
    }
    // The history path it sets is `powershell_history()` relative to the home.
    let env = ScratchShellEnv::new();
    let rel = env
        .powershell_history()
        .strip_prefix(env.home())
        .expect("under home")
        .to_string_lossy()
        .replace('\\', "/");
    assert!(PSREADLINE_SHIM.contains(&format!("'{rel}'")), "{rel}");
}

#[test]
fn the_module_path_puts_the_shim_then_both_personal_folders_first() {
    let env = ScratchShellEnv::new();
    let documents = Path::new(r"C:\Users\dev\OneDrive\Documents");
    let inherited = r"C:\Program Files\WindowsPowerShell\Modules;C:\Windows\system32\WindowsPowerShell\v1.0\Modules";
    let value = env.powershell_module_path(documents, inherited);
    let entries: Vec<&str> = value.split(';').collect();
    assert_eq!(Path::new(entries[0]), env.powershell_module_dir());
    assert_eq!(
        Path::new(entries[1]),
        documents.join("PowerShell").join("Modules")
    );
    assert_eq!(
        Path::new(entries[2]),
        documents.join("WindowsPowerShell").join("Modules")
    );
    assert_eq!(&entries[3..], inherited.split(';').collect::<Vec<_>>());
}

#[test]
fn the_module_path_drops_duplicates_and_empty_entries_of_the_inherited_one() {
    let env = ScratchShellEnv::new();
    let documents = Path::new(r"C:\Users\dev\Documents");
    let personal = documents
        .join("PowerShell")
        .join("Modules")
        .to_string_lossy()
        .to_uppercase();
    let inherited = format!(r"{personal}\;;C:\Mods;c:\mods\;C:\Other");
    let value = env.powershell_module_path(documents, &inherited);
    let entries: Vec<&str> = value.split(';').collect();
    assert_eq!(&entries[3..], [r"C:\Mods", r"C:\Other"]);
    assert!(entries.iter().all(|e| !e.is_empty()));
}

#[test]
fn complete_with_adds_the_module_path_unless_the_test_sets_one() {
    let env = ScratchShellEnv::new();
    let documents = Path::new(r"C:\Users\dev\Documents");
    let extra = env.powershell_vars(documents, r"C:\Mods");

    let mut vars = map(&[("TERM", "xterm-256color")]);
    env.complete_with(&mut vars, extra.clone());
    assert_eq!(vars[POWERSHELL_MODULE_PATH_VAR], extra[0].1);
    assert!(vars[POWERSHELL_MODULE_PATH_VAR]
        .starts_with(&*env.powershell_module_dir().to_string_lossy()));

    // A test's own value wins, whatever its letter case (Windows ignores it).
    let mut own = map(&[("PSMODULEPATH", r"C:\Own")]);
    env.complete_with(&mut own, extra);
    assert_eq!(own["PSMODULEPATH"], r"C:\Own");
    assert!(!own.contains_key(POWERSHELL_MODULE_PATH_VAR));
}

#[test]
fn complete_adds_the_module_path_only_on_windows() {
    let env = ScratchShellEnv::new();
    let mut vars = HashMap::new();
    env.complete(&mut vars);
    assert_eq!(vars.contains_key(POWERSHELL_MODULE_PATH_VAR), cfg!(windows));
}

#[test]
fn the_spawner_gives_a_powershell_the_shim_on_windows() {
    let env = ScratchShellEnv::new();
    let recording = Recording::default();
    let spawner = env.spawner_over(recording.clone());
    let mut pwsh = command(HashMap::new());
    pwsh.program = "pwsh.exe".to_string();
    let _ = spawner.spawn(&pwsh);
    let seen = recording.0.lock().expect("lock").clone().expect("spawned");
    match seen.get(POWERSHELL_MODULE_PATH_VAR) {
        Some(value) if cfg!(windows) => {
            let first = value.split(';').next().unwrap_or_default();
            assert_eq!(Path::new(first), env.powershell_module_dir());
        }
        None if !cfg!(windows) => {}
        other => panic!("unexpected PSModulePath {other:?}"),
    }
}
