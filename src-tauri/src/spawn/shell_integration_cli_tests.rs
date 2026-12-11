//! Tests for the shell-integration CLI's locks: the portable data-dir lock
//! (#5245) and the running-app config-dir lock in every mode (#7336).

use std::cell::Cell;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use super::*;
use crate::utils::data_dir_lock::{
    acquire, acquire_config_dir_shared, acquire_config_dir_shared_within,
    CONFIG_DIR_LOCK_FILE_NAME, LOCK_FILE_NAME,
};

fn portable(data_dir: &Path) -> AppMode {
    AppMode::Portable {
        data_dir: data_dir.to_path_buf(),
    }
}

fn storage_in(data_dir: &Path) -> anyhow::Result<SettingsStorage> {
    Ok(SettingsStorage::new_for_test(
        data_dir.join("settings.json"),
    ))
}

/// Mark the settings as registered, as a successful `register` would.
fn fake_register(settings: &mut ShellIntegrationSettings) -> anyhow::Result<()> {
    settings.registered = true;
    settings.registered_exe_path = Some("/fake/termihub".to_string());
    Ok(())
}

#[test]
fn lock_free_portable_command_applies_and_saves() {
    let dir = tempfile::tempdir().unwrap();
    let data_dir = dir.path();

    apply_with_lock(
        &portable(data_dir),
        false,
        Some(data_dir),
        || storage_in(data_dir),
        fake_register,
    )
    .expect("the command proceeds when no instance holds the lock");

    let saved = storage_in(data_dir)
        .unwrap()
        .load_with_recovery()
        .unwrap()
        .data;
    assert!(saved.shell_integration.registered);
    assert_eq!(
        saved.shell_integration.registered_exe_path.as_deref(),
        Some("/fake/termihub")
    );
    // The lock was taken (its file exists) and released once the command ended.
    assert!(data_dir.join(LOCK_FILE_NAME).is_file());
    acquire(data_dir).expect("the command releases the lock when it finishes");
}

#[test]
fn held_lock_refuses_and_leaves_settings_byte_identical() {
    let dir = tempfile::tempdir().unwrap();
    let data_dir = dir.path();
    let settings_path = data_dir.join("settings.json");
    let original = br#"{"version":"1","shellIntegration":{"registered":false}}"#;
    std::fs::write(&settings_path, original).unwrap();
    let _instance_a = acquire(data_dir).expect("instance A holds the data dir");

    let opened = Cell::new(false);
    let applied = Cell::new(false);
    let result = apply_with_lock(
        &portable(data_dir),
        false,
        Some(data_dir),
        || {
            opened.set(true);
            storage_in(data_dir)
        },
        |settings| {
            applied.set(true);
            fake_register(settings)
        },
    );

    match result {
        Err(ShellIntegrationCliError::Refused(message)) => {
            assert!(message.contains("termiHub is running from this folder"));
            assert!(message.contains("Settings"));
            assert!(message.contains(&data_dir.display().to_string()));
        }
        other => panic!("expected Refused, got {other:?}"),
    }
    assert!(!opened.get(), "storage must not be opened on a held lock");
    assert!(
        !applied.get(),
        "the OS registration must not run on a held lock"
    );
    assert_eq!(std::fs::read(&settings_path).unwrap(), original);
}

#[test]
fn installed_mode_takes_only_the_config_dir_lock() {
    let dir = tempfile::tempdir().unwrap();
    let data_dir = dir.path();

    apply_with_lock(
        &AppMode::Installed,
        false,
        Some(data_dir),
        || storage_in(data_dir),
        fake_register,
    )
    .expect("installed mode proceeds when no app runs");

    assert!(!data_dir.join(LOCK_FILE_NAME).exists());
    assert!(data_dir.join(CONFIG_DIR_LOCK_FILE_NAME).is_file());
    assert!(data_dir.join("settings.json").is_file());
    // Released once the command ended: a starting app gets its shared lock.
    acquire_config_dir_shared_within(data_dir, Duration::ZERO)
        .expect("the command releases the config-dir lock when it finishes");
}

#[test]
fn config_dir_override_takes_no_lock_even_when_portable_dir_is_held() {
    // An explicit `TERMIHUB_CONFIG_DIR` means the portable `data/` is not the
    // write target, so its lock is irrelevant (matches the GUI launch).
    let portable_dir = tempfile::tempdir().unwrap();
    let config_dir = tempfile::tempdir().unwrap();
    let _instance_a = acquire(portable_dir.path()).unwrap();

    apply_with_lock(
        &portable(portable_dir.path()),
        true,
        Some(config_dir.path()),
        || storage_in(config_dir.path()),
        fake_register,
    )
    .expect("the override path proceeds");

    assert!(config_dir.path().join("settings.json").is_file());
}

#[test]
fn apply_failure_is_reported_and_nothing_is_saved() {
    let dir = tempfile::tempdir().unwrap();
    let data_dir = dir.path();

    let result = apply_with_lock(
        &portable(data_dir),
        false,
        Some(data_dir),
        || storage_in(data_dir),
        |_| Err(anyhow::anyhow!("unsupported")),
    );

    assert!(matches!(result, Err(ShellIntegrationCliError::Failed(_))));
    assert!(!data_dir.join("settings.json").exists());
}

// ---- the running-app config-dir lock, installed mode (#7336) -----------------

const SEEDED_SETTINGS: &[u8] = br#"{"version":"1","shellIntegration":{"registered":false}}"#;

/// Run the command in installed mode against `config_dir`, recording whether
/// the storage was opened or the OS registration ran.
fn run_installed(config_dir: &Path) -> (Result<(), ShellIntegrationCliError>, bool, bool) {
    let opened = Cell::new(false);
    let applied = Cell::new(false);
    let result = apply_with_lock(
        &AppMode::Installed,
        false,
        Some(config_dir),
        || {
            opened.set(true);
            storage_in(config_dir)
        },
        |settings| {
            applied.set(true);
            fake_register(settings)
        },
    );
    (result, opened.get(), applied.get())
}

fn assert_refused_untouched(config_dir: &Path) {
    let (result, opened, applied) = run_installed(config_dir);
    match result {
        Err(ShellIntegrationCliError::Refused(message)) => {
            assert!(message.contains("termiHub is running"), "{message}");
            assert!(message.contains("Use Settings in the running termiHub"));
            assert!(message.contains("Nothing was changed"));
            assert!(message.contains(&config_dir.display().to_string()));
        }
        other => panic!("expected Refused, got {other:?}"),
    }
    assert!(!opened, "storage must not be opened while an app runs");
    assert!(
        !applied,
        "the OS registration must not run while an app runs"
    );
    assert_eq!(
        std::fs::read(config_dir.join("settings.json")).unwrap(),
        SEEDED_SETTINGS
    );
}

fn assert_applies(config_dir: &Path) {
    let (result, _, applied) = run_installed(config_dir);
    result.expect("the command proceeds when no app holds the config dir");
    assert!(applied);
    let saved = storage_in(config_dir)
        .unwrap()
        .load_with_recovery()
        .unwrap()
        .data;
    assert!(saved.shell_integration.registered);
}

#[test]
fn installed_mode_refuses_while_an_app_holds_the_config_dir() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("settings.json"), SEEDED_SETTINGS).unwrap();
    let app = acquire_config_dir_shared(dir.path()).expect("the app holds its config dir");

    assert_refused_untouched(dir.path());

    drop(app);
    assert_applies(dir.path());
}

#[test]
fn two_running_apps_share_the_config_dir_and_both_block_the_cli() {
    // Several installed instances may run on one config dir: their shared
    // locks coexist, and the CLI waits for the last one to exit.
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("settings.json"), SEEDED_SETTINGS).unwrap();
    let first = acquire_config_dir_shared(dir.path()).expect("first app");
    let second = acquire_config_dir_shared_within(dir.path(), Duration::ZERO)
        .expect("a second app shares the lock");

    drop(first);
    assert_refused_untouched(dir.path());

    drop(second);
    assert_applies(dir.path());
}

#[test]
fn a_leftover_config_dir_lock_file_does_not_block() {
    // A crashed app leaves the file behind; only a live OS lock blocks.
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(CONFIG_DIR_LOCK_FILE_NAME), b"").unwrap();

    assert_applies(dir.path());
}

#[test]
fn an_app_starting_during_a_cli_write_waits_then_gets_its_lock() {
    let dir = tempfile::tempdir().unwrap();
    let cli = crate::utils::data_dir_lock::lock_config_dir_for_cli_write(dir.path())
        .expect("no app runs")
        .expect("the CLI holds the lock");

    // While the CLI writes, the app cannot take its shared lock...
    let err = acquire_config_dir_shared_within(dir.path(), Duration::ZERO).unwrap_err();
    assert_eq!(err.kind(), std::io::ErrorKind::WouldBlock);

    // ...and gets it as soon as the CLI is done.
    drop(cli);
    acquire_config_dir_shared_within(dir.path(), Duration::ZERO)
        .expect("the app locks once the CLI released");
}

// ---- release when the app process exits or crashes ---------------------------

/// Env var carrying the config dir the helper child should hold, as an app.
const HOLDER_DIR_ENV: &str = "TERMIHUB_TEST_CONFIG_DIR_LOCK_CHILD";
/// Env var asking the helper child to exit on its own once this file exists.
const HOLDER_EXIT_FILE_ENV: &str = "TERMIHUB_TEST_CONFIG_DIR_LOCK_CHILD_EXIT";
/// Line the child prints once it holds the lock.
const HOLDER_READY: &str = "CONFIG_DIR_LOCK_HELD";

/// Helper run *as a child process* by the tests below: it takes the running
/// app's shared config-dir lock exactly as app startup does, announces it, then
/// either blocks until killed or, when asked, exits without releasing it.
/// Ignored in normal runs; without the env var it is a no-op.
#[test]
#[ignore = "child process, not a test; helper: the_cli_works_again_after_the_app_process_crashes"]
fn config_dir_lock_holder_child_process() {
    let Some(dir) = std::env::var_os(HOLDER_DIR_ENV) else {
        return;
    };
    let _lock = crate::utils::data_dir_lock::lock_config_dir_for_app(Path::new(&dir))
        .expect("child takes the shared config-dir lock");
    println!("{HOLDER_READY}");
    let exit_file = std::env::var_os(HOLDER_EXIT_FILE_ENV).map(PathBuf::from);
    loop {
        if exit_file.as_deref().is_some_and(Path::exists) {
            // Exit without dropping the lock, as an app does on quit.
            std::process::exit(0);
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Spawn the helper child holding `config_dir`, and wait until it holds it.
fn spawn_holder(config_dir: &Path, exit_file: Option<&Path>) -> Child {
    let mut cmd = Command::new(std::env::current_exe().unwrap());
    cmd.args([
        "--exact",
        "spawn::shell_integration_cli::tests::config_dir_lock_holder_child_process",
        "--ignored",
        "--nocapture",
        "--test-threads=1",
    ])
    .env(HOLDER_DIR_ENV, config_dir)
    .stdout(Stdio::piped())
    .stderr(Stdio::null());
    if let Some(file) = exit_file {
        cmd.env(HOLDER_EXIT_FILE_ENV, file);
    }
    let mut child = cmd.spawn().expect("spawn the lock-holder child");
    let stdout = child.stdout.take().unwrap();
    let held = BufReader::new(stdout)
        .lines()
        .any(|line| line.unwrap().contains(HOLDER_READY));
    assert!(held, "the child never reported holding the lock");
    child
}

/// After the holder is gone, the command succeeds. Windows documents the lock
/// release after termination as prompt but not synchronous, so poll briefly.
fn assert_applies_soon(config_dir: &Path) {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let (result, _, _) = run_installed(config_dir);
        match result {
            Ok(()) => break,
            Err(ShellIntegrationCliError::Refused(_)) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(e) => panic!("the lock was not released after the holder ended: {e:?}"),
        }
    }
    assert_applies(config_dir);
}

#[test]
fn the_cli_works_again_after_the_app_process_crashes() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("settings.json"), SEEDED_SETTINGS).unwrap();
    let mut child = spawn_holder(dir.path(), None);

    // A live app in another process blocks the command.
    assert_refused_untouched(dir.path());

    // Crash it (SIGKILL / TerminateProcess — no destructors run) and reap it.
    child.kill().unwrap();
    child.wait().unwrap();

    assert_applies_soon(dir.path());
}

#[test]
fn the_cli_works_again_after_the_app_process_exits() {
    let root = tempfile::tempdir().unwrap();
    let config_dir = root.path().join("config");
    std::fs::create_dir_all(&config_dir).unwrap();
    std::fs::write(config_dir.join("settings.json"), SEEDED_SETTINGS).unwrap();
    let exit_file = root.path().join("exit-now");
    let mut child = spawn_holder(&config_dir, Some(&exit_file));

    assert_refused_untouched(&config_dir);

    std::fs::write(&exit_file, b"").unwrap();
    let status = child.wait().unwrap();
    assert!(status.success(), "the holder exits on request: {status:?}");

    assert_applies_soon(&config_dir);
}
