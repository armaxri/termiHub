//! Tauri commands for the unified backup and restore.
//!
//! The export returns the backup file **text**; [`save_backup_file`] then
//! writes it, atomically and verified, to the path the user picked in a save
//! dialog (#7671). The restore takes that text back.
//! Plaintext credentials never cross the IPC boundary (they are always sealed
//! in the vault section), and every passphrase received here is zeroized once
//! used.

use std::path::PathBuf;
use std::sync::Arc;

use tauri::{AppHandle, State};
use tauri_plugin_fs::FsExt;
use tracing::{info, warn};
use zeroize::Zeroizing;

use crate::backup::commit::ApplyExtras;
use crate::backup::safety_copy::{
    self, KeyringSafetyKeys, RestoreSafetyNotice, SafetyKeys, StoredSafetyKeys,
};
use crate::backup::self_starting::RestoredStart;
use crate::backup::{
    export, restore, restored_off, save, BackupCredentialsPreview, BackupExportOptions,
    BackupExportResult, BackupHeader, BackupRestorePreview, BackupRestoreRequest,
    BackupRestoreResult, BackupSectionInfo,
};
use crate::commands::credential_vault::known_owners;
use crate::connection::manager::ConnectionManager;
use crate::connection::settings::LastBackup;
use crate::credential::vault::{self, VaultError};
use crate::credential::{CredentialManager, CredentialStore};
use crate::utils::config_paths::resolve_config_dir;

/// Where the safety-copy keys are kept for the store `manager` uses: wrapped
/// with the vault key in master-password mode, the OS keychain otherwise
/// (#7673).
fn safety_keys(config_dir: &std::path::Path, manager: &CredentialManager) -> StoredSafetyKeys {
    StoredSafetyKeys::for_store(config_dir, manager, Box::new(KeyringSafetyKeys))
}

fn config_dir(app: &AppHandle) -> Result<PathBuf, VaultError> {
    resolve_config_dir(Some(app)).map_err(|e| VaultError::Other {
        message: format!("Could not resolve the config directory: {e}"),
    })
}

/// List every section a backup can carry, with whether it exists here.
#[tauri::command]
pub fn list_backup_sections(app: AppHandle) -> Result<Vec<BackupSectionInfo>, VaultError> {
    Ok(export::section_infos(&config_dir(&app)?))
}

/// Create a backup and return its file text.
///
/// `passphrase` is required when the backup is encrypted or includes the
/// credential vault; it must meet the export-passphrase rules and differ from
/// the master password. Including credentials needs the same re-authentication
/// as a vault export (`master_password` in master-password mode; a fresh OS
/// user verification — Touch ID / Windows Hello — in OS-keychain mode, #3433).
///
/// This is async because Argon2id key derivation is CPU-intensive.
#[tauri::command]
pub async fn export_backup(
    options: BackupExportOptions,
    passphrase: Option<String>,
    master_password: Option<String>,
    app: AppHandle,
    manager: State<'_, Arc<CredentialManager>>,
    connection_manager: State<'_, ConnectionManager>,
) -> Result<BackupExportResult, VaultError> {
    let passphrase = passphrase.map(Zeroizing::new);
    let master_password = master_password.map(Zeroizing::new);
    let master = master_password.as_deref().map(String::as_str);
    info!(
        sections = options.sections.len(),
        credentials = options.include_credentials,
        encrypt = options.encrypt,
        "Exporting backup"
    );

    if options.encrypt || options.include_credentials {
        let pass = passphrase
            .as_deref()
            .map(String::as_str)
            .unwrap_or_default();
        vault::validate_export_passphrase(pass, master)?;
    }

    let created_at = chrono::Utc::now().to_rfc3339();
    let mut credential_count = None;
    let credentials = if options.include_credentials {
        let owner_ids: Vec<String> = known_owners(&connection_manager, &app)
            .map_err(|e| VaultError::Other {
                message: format!("Could not read the saved connections: {e}"),
            })?
            .into_keys()
            .collect();
        let pass = passphrase
            .as_deref()
            .map(String::as_str)
            .unwrap_or_default();
        let (sealed, count) =
            export::seal_credentials(&manager, master, pass, &owner_ids, created_at.clone())?;
        credential_count = Some(count);
        Some(sealed)
    } else {
        None
    };

    let built = export::build(
        &config_dir(&app)?,
        &options,
        passphrase.as_deref().map(String::as_str),
        credentials,
        created_at,
        env!("CARGO_PKG_VERSION").to_string(),
    )?;
    for warning in &built.warnings {
        warn!("backup export: {warning}");
    }
    info!(
        sections = ?built.sections,
        credentials = ?credential_count,
        "backup exported"
    );
    Ok(BackupExportResult {
        json: built.json,
        sections: built.sections,
        credential_count,
        warnings: built.warnings,
    })
}

/// Save a backup's text to the path the user picked in the save dialog.
///
/// Atomic and verified (#7671): written to a temp file next to the target,
/// flushed, read back and checked, then renamed over the target. Any file
/// already there stays byte-identical unless the new one verified. Only a path
/// the save dialog granted is written.
///
/// This is async so a slow USB stick or network share never blocks the UI.
///
/// Once the file verified, the time and file name are recorded as the last
/// backup (#8577), so Settings ▸ Backup & restore says when the setup was last
/// protected. Failing to record it never fails the backup itself.
#[tauri::command]
pub async fn save_backup_file(
    app: AppHandle,
    path: String,
    json: String,
) -> Result<(), VaultError> {
    let path = PathBuf::from(path);
    save::ensure_dialog_path(&path, app.fs_scope().is_allowed(&path))?;
    let file_name = last_backup_file_name(&path);
    tauri::async_runtime::spawn_blocking(move || save::save_backup_file(&path, &json))
        .await
        .map_err(|e| VaultError::Other {
            message: format!("Saving the backup stopped unexpectedly: {e}"),
        })??;
    record_last_backup(&app, file_name, chrono::Utc::now().to_rfc3339());
    Ok(())
}

/// The name a saved backup is recorded under: the file name, without its folder.
fn last_backup_file_name(path: &std::path::Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

/// Record the backup just saved as the last one, and reflect it into the
/// settings region so the page updates (#8577).
fn record_last_backup<R: tauri::Runtime>(app: &AppHandle<R>, file_name: String, time: String) {
    let saved = crate::commands::connection::update_settings_and_fold(app, |settings| {
        settings.last_backup = Some(LastBackup { time, file_name });
        Ok::<(), std::convert::Infallible>(())
    });
    if let Some(Err(e)) = saved {
        warn!("Failed to record the last backup: {e}");
    }
}

/// Read a backup's cleartext header (no passphrase needed).
#[tauri::command]
pub fn read_backup_header(json: String) -> Result<BackupHeader, VaultError> {
    restore::header(&json)
}

/// What a file that is not a backup is instead, when it is another termiHub
/// file (a connections export, an older password export), so Restore backup
/// can offer the matching import (#6813). Reads only the file's shape.
#[tauri::command]
pub fn classify_backup_file(json: String) -> Option<restore::OtherFileKind> {
    restore::other_file_kind(&json)
}

/// Decrypt a backup and preview what restoring it would do. Writes nothing.
///
/// This is async because Argon2id key derivation is CPU-intensive.
#[tauri::command]
pub async fn preview_backup_restore(
    json: String,
    passphrase: Option<String>,
    app: AppHandle,
    manager: State<'_, Arc<CredentialManager>>,
    connection_manager: State<'_, ConnectionManager>,
) -> Result<BackupRestorePreview, VaultError> {
    let passphrase = passphrase.map(Zeroizing::new);
    let opened = restore::open(&json, passphrase.as_deref().map(String::as_str))?;
    let config_dir = config_dir(&app)?;

    let mut owners = known_owners(&connection_manager, &app).unwrap_or_else(|e| {
        warn!("Could not read saved connections for the restore preview: {e}");
        Default::default()
    });
    for (id, name) in restore::backup_owner_names(&opened) {
        owners.entry(id).or_insert(name);
    }

    Ok(restore::plan(&opened, &config_dir, |vault_contents| {
        let unavailable = |reason: String| BackupCredentialsPreview {
            available: false,
            unavailable_reason: Some(reason),
            preview: None,
        };
        if let Err(e) = vault::authorize_import(&manager) {
            return unavailable(e.to_string());
        }
        match vault::plan_import(vault_contents, &**manager, &manager.get_mode(), &owners) {
            Ok(preview) => BackupCredentialsPreview {
                available: true,
                unavailable_reason: None,
                preview: Some(preview),
            },
            Err(e) => unavailable(e.to_string()),
        }
    }))
}

/// Restore the chosen parts of a backup.
///
/// All-or-nothing: the chosen stores are staged and committed together with
/// the credential import; any failure leaves everything unchanged. The staged
/// stores are applied on the next start — when `restartRequired` is set the
/// frontend restarts the app via [`restart_after_backup_restore`].
///
/// Unless `safety_copy` is `false`, everything the restore changes is saved
/// first as an encrypted safety copy (#6811), and the restore is refused when
/// that fails; `source` names the restored backup in the notice that offers to
/// undo it.
///
/// This is async because Argon2id key derivation is CPU-intensive.
#[tauri::command]
pub async fn apply_backup_restore(
    json: String,
    passphrase: Option<String>,
    request: BackupRestoreRequest,
    safety_copy: Option<bool>,
    source: Option<String>,
    app: AppHandle,
    manager: State<'_, Arc<CredentialManager>>,
) -> Result<BackupRestoreResult, VaultError> {
    let passphrase = passphrase.map(Zeroizing::new);
    info!(
        sections = request.sections.len(),
        credentials = ?request.credentials,
        "Restoring backup"
    );
    let opened = restore::open(&json, passphrase.as_deref().map(String::as_str))?;
    if request.credentials.is_some() {
        vault::authorize_import(&manager)?;
    }
    // Always handed over: a section from an older backup may carry plaintext
    // passwords (embedded servers before #3514) that must go into the store.
    let store: &dyn CredentialStore = &**manager;
    let config_dir = config_dir(&app)?;
    let keys = safety_keys(&config_dir, &manager);
    let extras = ApplyExtras {
        safety_copy: safety_copy.unwrap_or(true).then(|| {
            (
                &keys as &dyn SafetyKeys,
                source.unwrap_or_else(|| "a backup".to_string()),
            )
        }),
        ..ApplyExtras::default()
    };
    crate::backup::commit::apply_with(&opened, &config_dir, &request, Some(store), extras)
}

/// The one-time notice after a restore that can be undone, or after an undo
/// (#6811). Also applies the safety copies' retention rule.
#[tauri::command]
pub fn get_restore_safety_notice(
    app: AppHandle,
    manager: State<'_, Arc<CredentialManager>>,
) -> Result<Option<RestoreSafetyNotice>, VaultError> {
    let config_dir = config_dir(&app)?;
    let keys = safety_keys(&config_dir, &manager);
    Ok(safety_copy::notice(&config_dir, &keys))
}

/// The last restore's kept safety copy, also after its notice was closed, so
/// Settings ▸ Backup & restore can still undo that restore (#7895). Applies the
/// safety copies' retention rule like [`get_restore_safety_notice`].
#[tauri::command]
pub fn get_kept_restore_safety_copy(
    app: AppHandle,
    manager: State<'_, Arc<CredentialManager>>,
) -> Result<Option<RestoreSafetyNotice>, VaultError> {
    let config_dir = config_dir(&app)?;
    let keys = safety_keys(&config_dir, &manager);
    Ok(safety_copy::kept(&config_dir, &keys))
}

/// The user has seen the restore notice; the safety copy is kept until the
/// retention rule removes it.
#[tauri::command]
pub fn dismiss_restore_safety_notice(app: AppHandle) -> Result<(), VaultError> {
    safety_copy::dismiss(&config_dir(&app)?).map_err(|e| VaultError::Other {
        message: format!("The notice could not be removed: {e:#}"),
    })
}

/// Delete the last restore's safety copy: the user does not want it kept.
#[tauri::command]
pub fn delete_restore_safety_copy(
    app: AppHandle,
    manager: State<'_, Arc<CredentialManager>>,
) -> Result<(), VaultError> {
    let config_dir = config_dir(&app)?;
    safety_copy::delete(&config_dir, &safety_keys(&config_dir, &manager));
    Ok(())
}

/// Undo the last restore from its safety copy (#6811). All-or-nothing like a
/// restore; when `restartRequired` is set the frontend restarts the app via
/// [`restart_after_backup_restore`].
///
/// This is async because Argon2id key derivation is CPU-intensive.
#[tauri::command]
pub async fn undo_backup_restore(
    app: AppHandle,
    manager: State<'_, Arc<CredentialManager>>,
) -> Result<BackupRestoreResult, VaultError> {
    let config_dir = config_dir(&app)?;
    if safety_copy::undoable(&config_dir).is_some_and(|r| r.credentials) {
        vault::authorize_import(&manager)?;
    }
    let store: &dyn CredentialStore = &**manager;
    let keys = safety_keys(&config_dir, &manager);
    safety_copy::undo(&config_dir, Some(store), &keys)
}

/// What the last restores left switched off and the user has not dealt with (#6056).
#[tauri::command]
pub fn list_restored_off(app: AppHandle) -> Result<Vec<RestoredStart>, VaultError> {
    Ok(restored_off::list(&config_dir(&app)?))
}

/// The user has seen what the last restores left switched off.
#[tauri::command]
pub fn dismiss_restored_off(app: AppHandle) -> Result<(), VaultError> {
    restored_off::dismiss(&config_dir(&app)?).map_err(|e| VaultError::Other {
        message: format!("The list could not be removed: {e}"),
    })
}

/// Restart termiHub so a staged restore is applied before any store loads.
///
/// Relaunches the current executable directly with this instance's
/// environment and arguments ([`crate::utils::relaunch`]), never through
/// Tauri's `request_restart`, which on macOS goes through LaunchServices and
/// drops the environment — a dev or test instance would come back on the
/// default profile (#5647). A relaunch that cannot be started is returned as
/// an error and the app keeps running.
#[tauri::command]
pub fn restart_after_backup_restore(app: AppHandle) -> Result<(), String> {
    info!("Restarting to apply the backup restore");
    crate::utils::relaunch::relaunch_app(&app, &crate::utils::relaunch::OsSpawner).map_err(|e| {
        tracing::error!("Could not relaunch after the backup restore: {e}");
        format!(
            "The backup was restored, but termiHub could not restart itself ({e}). \
             Quit and start termiHub again to load it."
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn last_backup_is_recorded_by_file_name_only() {
        let path = std::path::Path::new("/Users/me/Backups/termihub-backup-2026-12-20.json");
        assert_eq!(
            last_backup_file_name(path),
            "termihub-backup-2026-12-20.json"
        );
    }
}
