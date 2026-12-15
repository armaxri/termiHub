//! Pre-init `install-shell-integration` / `uninstall-shell-integration` CLI
//! subcommands (#1368), refused while a termiHub app uses the same settings
//! (#5245 portable, #7336 every mode).
//!
//! These subcommands run before the Tauri app, yet they read-modify-write
//! `settings.json`. A running app never re-reads that file and would overwrite
//! the CLI's change on its next save, so the command refuses while one runs:
//!
//! 1. In portable mode it takes the exclusive portable data-dir lock the GUI
//!    takes (#5245).
//! 2. In every mode it takes the running-app config-dir lock
//!    ([`data_dir_lock::CONFIG_DIR_LOCK_FILE_NAME`]) **exclusively**; every
//!    running app holds it shared for its lifetime (#7336).
//!
//! If either is held, the command changes nothing (neither the OS registration
//! nor `settings.json`) and exits non-zero. The change is **not** forwarded to
//! the running instance — the user is told to use Settings there. Both are OS
//! locks, so a crashed app never blocks the command.

use crate::connection::settings::SettingsStorage;
use crate::connection::shell_integration::ShellIntegrationSettings;
use crate::utils::data_dir_lock;
use crate::utils::portable::AppMode;

/// Why a shell-integration subcommand did not complete.
#[derive(Debug)]
pub enum ShellIntegrationCliError {
    /// A termiHub instance holds the portable data dir; nothing was changed.
    /// Carries the user-facing message.
    Refused(String),
    /// Loading, (un)registering or saving failed.
    Failed(anyhow::Error),
}

/// Run the subcommand for this process: detect the app mode, take the
/// portable data-dir lock, then (un)register and persist the settings.
pub fn run(install: bool) -> Result<(), ShellIntegrationCliError> {
    let mode = match crate::utils::portable::detect_app_mode() {
        Ok(mode) => mode,
        Err(e) => {
            tracing::warn!("shell integration: app-mode detection failed, not locking: {e}");
            AppMode::Installed
        }
    };
    let override_set = std::env::var_os("TERMIHUB_CONFIG_DIR").is_some();
    // The directory `SettingsStorage::new_standalone` writes into. If it cannot
    // be resolved, opening the storage fails too, so nothing is written.
    let config_dir = match crate::utils::config_paths::resolve_config_dir(None) {
        Ok(dir) => Some(dir),
        Err(e) => {
            tracing::warn!("shell integration: config dir unresolved, not locking it: {e}");
            None
        }
    };
    apply_with_lock(
        &mode,
        override_set,
        config_dir.as_deref(),
        SettingsStorage::new_standalone,
        |settings| {
            if install {
                super::registry::register(settings)
            } else {
                super::registry::unregister(settings)
            }
        },
    )
}

/// The testable core of [`run`]: the config dir, storage construction and the
/// OS (un)registration are injected.
///
/// Both locks (the portable data-dir lock, then the running-app lock on
/// `config_dir`) are taken before `open_storage` (which may create the config
/// dir) and before `apply` (which touches the OS), and held until the save is
/// done. On a held lock neither is called and
/// [`ShellIntegrationCliError::Refused`] is returned.
pub(crate) fn apply_with_lock(
    mode: &AppMode,
    config_dir_env_override: bool,
    config_dir: Option<&std::path::Path>,
    open_storage: impl FnOnce() -> anyhow::Result<SettingsStorage>,
    apply: impl FnOnce(&mut ShellIntegrationSettings) -> anyhow::Result<()>,
) -> Result<(), ShellIntegrationCliError> {
    let _portable_lock = data_dir_lock::lock_for_cli_write(mode, config_dir_env_override)
        .map_err(ShellIntegrationCliError::Refused)?;
    let _app_lock = match config_dir {
        Some(dir) => data_dir_lock::lock_config_dir_for_cli_write(dir)
            .map_err(ShellIntegrationCliError::Refused)?,
        None => None,
    };
    let result = (|| -> anyhow::Result<()> {
        let storage = open_storage()?;
        let mut settings = storage.load_with_recovery()?.data;
        apply(&mut settings.shell_integration)?;
        storage.save(&settings)
    })();
    result.map_err(ShellIntegrationCliError::Failed)
}

#[cfg(test)]
#[path = "shell_integration_cli_tests.rs"]
mod tests;
