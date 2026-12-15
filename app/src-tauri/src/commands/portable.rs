use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Runtime};

use crate::utils::config_paths::{resolve_app_config_dir, resolve_config_dir};
use crate::utils::portable::AppMode;

/// Frontend-facing representation of the current app mode.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct AppModeInfo {
    pub is_portable: bool,
    /// Absolute path to the portable data directory, or `null` in installed mode.
    pub data_dir: Option<String>,
}

impl From<&AppMode> for AppModeInfo {
    fn from(mode: &AppMode) -> Self {
        match mode {
            AppMode::Portable { data_dir } => AppModeInfo {
                is_portable: true,
                data_dir: Some(data_dir.to_string_lossy().into_owned()),
            },
            AppMode::Installed => AppModeInfo {
                is_portable: false,
                data_dir: None,
            },
        }
    }
}

/// Files that can be included in a config migration.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct ConfigFileStatus {
    pub name: String,
    pub present: bool,
}

/// Result of a config export or import operation.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct ConfigMigrationResult {
    pub files_copied: Vec<String>,
    pub warnings: Vec<String>,
}

/// Return the current app mode (portable vs. installed) with the data directory path.
#[tauri::command]
pub fn get_app_mode(app_mode: tauri::State<'_, AppMode>) -> AppModeInfo {
    AppModeInfo::from(app_mode.inner())
}

/// The directory this running app reads and writes its settings and
/// connections in, as an absolute path (#7140).
///
/// This is the effective directory in both modes: the portable `data/`
/// directory, a `TERMIHUB_CONFIG_DIR` override, or the OS default. Settings ▸
/// Stored data shows it so a user can find `settings.json` without the docs.
#[tauri::command]
pub fn get_config_dir(app_handle: AppHandle) -> Result<String, String> {
    config_dir_string(&app_handle)
}

/// [`get_config_dir`] over any runtime, so tests can drive it on a mock app.
fn config_dir_string<R: Runtime>(handle: &AppHandle<R>) -> Result<String, String> {
    resolve_app_config_dir(handle)
        .map(|dir| dir.to_string_lossy().into_owned())
        .map_err(|e| format!("Failed to resolve config directory: {e}"))
}

/// List config files present in a given directory.
#[tauri::command]
pub fn list_config_files(dir: String) -> Vec<ConfigFileStatus> {
    let base = PathBuf::from(&dir);
    let known = &[
        "connections.json",
        "settings.json",
        "tunnels.json",
        "embedded_servers.json",
        "credentials.enc",
        "workspaces.json",
    ];
    known
        .iter()
        .map(|name| ConfigFileStatus {
            name: name.to_string(),
            present: base.join(name).exists(),
        })
        .collect()
}

/// Copy config files from `src_dir` to `dest_dir`.
///
/// Only copies files that exist in `src_dir`. Returns the list of copied
/// file names and any non-fatal warnings. Shared helper behind
/// [`export_config_to_portable`] and [`import_config_from_portable`]; it is
/// deliberately not an IPC command, since it would let the frontend copy
/// between arbitrary directories.
fn copy_config_files(
    src_dir: String,
    dest_dir: String,
    files: Vec<String>,
) -> Result<ConfigMigrationResult, String> {
    let src = PathBuf::from(&src_dir);
    let dest = PathBuf::from(&dest_dir);

    std::fs::create_dir_all(&dest)
        .map_err(|e| format!("Failed to create destination directory: {e}"))?;

    let mut files_copied = Vec::new();
    let mut warnings = Vec::new();

    for name in &files {
        let src_file = src.join(name);
        if !src_file.exists() {
            warnings.push(format!("{name}: not found in source, skipped"));
            continue;
        }
        let dest_file = dest.join(name);
        std::fs::copy(&src_file, &dest_file).map_err(|e| format!("Failed to copy {name}: {e}"))?;
        files_copied.push(name.clone());
    }

    Ok(ConfigMigrationResult {
        files_copied,
        warnings,
    })
}

/// Export the currently active config to a portable `data/` directory.
///
/// Copies the selected config files from the current config directory to
/// `dest_dir`. Intended to be called when running in installed mode.
#[tauri::command]
pub fn export_config_to_portable(
    app_handle: AppHandle,
    dest_dir: String,
    files: Vec<String>,
) -> Result<ConfigMigrationResult, String> {
    let src_dir = resolve_config_dir(Some(&app_handle))
        .map_err(|e| format!("Failed to resolve config directory: {e}"))?
        .to_string_lossy()
        .into_owned();

    copy_config_files(src_dir, dest_dir, files)
}

/// Import config from a portable `data/` directory into the current config directory.
///
/// Copies the selected config files from `src_dir` to the current config
/// directory. Intended to be called when running in installed mode.
#[tauri::command]
pub fn import_config_from_portable(
    app_handle: AppHandle,
    src_dir: String,
    files: Vec<String>,
) -> Result<ConfigMigrationResult, String> {
    let dest_dir = resolve_config_dir(Some(&app_handle))
        .map_err(|e| format!("Failed to resolve config directory: {e}"))?
        .to_string_lossy()
        .into_owned();

    copy_config_files(src_dir, dest_dir, files)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn app_mode_info_from_installed() {
        let info = AppModeInfo::from(&AppMode::Installed);
        assert!(!info.is_portable);
        assert!(info.data_dir.is_none());
    }

    #[test]
    fn app_mode_info_from_portable() {
        let mode = AppMode::Portable {
            data_dir: PathBuf::from("/usb/termiHub/data"),
        };
        let info = AppModeInfo::from(&mode);
        assert!(info.is_portable);
        assert_eq!(info.data_dir.as_deref(), Some("/usb/termiHub/data"));
    }

    /// #7140: the reported directory is the one the app actually uses.
    #[test]
    fn config_dir_string_reports_the_effective_config_dir() {
        use crate::utils::config_paths::ConfigDirOverride;
        use tauri::Manager;

        let dir = TempDir::new().unwrap();
        let app = tauri::test::mock_app();
        app.manage(ConfigDirOverride(dir.path().to_path_buf()));

        let reported = config_dir_string(app.handle()).unwrap();
        assert_eq!(PathBuf::from(reported), dir.path());
    }

    #[test]
    fn list_config_files_shows_present_and_missing() {
        let dir = TempDir::new().unwrap();
        std::fs::write(dir.path().join("connections.json"), "[]").unwrap();
        std::fs::write(dir.path().join("settings.json"), "{}").unwrap();

        let files = list_config_files(dir.path().to_string_lossy().into_owned());
        let connections = files.iter().find(|f| f.name == "connections.json").unwrap();
        let settings = files.iter().find(|f| f.name == "settings.json").unwrap();
        let credentials = files.iter().find(|f| f.name == "credentials.enc").unwrap();

        assert!(connections.present);
        assert!(settings.present);
        assert!(!credentials.present);
    }

    /// #6028, F-5: file servers travel with the tunnels.
    #[test]
    fn list_config_files_lists_the_file_servers() {
        let dir = TempDir::new().unwrap();
        std::fs::write(dir.path().join("embedded_servers.json"), "{}").unwrap();
        let files = list_config_files(dir.path().to_string_lossy().into_owned());
        assert!(files
            .iter()
            .any(|f| f.name == "embedded_servers.json" && f.present));
    }

    #[test]
    fn copy_config_files_copies_existing_files() {
        let src = TempDir::new().unwrap();
        let dest = TempDir::new().unwrap();

        std::fs::write(src.path().join("connections.json"), "[1,2,3]").unwrap();
        std::fs::write(src.path().join("settings.json"), "{\"v\":1}").unwrap();

        let result = copy_config_files(
            src.path().to_string_lossy().into_owned(),
            dest.path().to_string_lossy().into_owned(),
            vec!["connections.json".to_string(), "settings.json".to_string()],
        )
        .unwrap();

        assert_eq!(result.files_copied.len(), 2);
        assert!(result.warnings.is_empty());
        assert!(dest.path().join("connections.json").exists());
        assert!(dest.path().join("settings.json").exists());
    }

    #[test]
    fn copy_config_files_warns_on_missing_files() {
        let src = TempDir::new().unwrap();
        let dest = TempDir::new().unwrap();

        let result = copy_config_files(
            src.path().to_string_lossy().into_owned(),
            dest.path().to_string_lossy().into_owned(),
            vec!["credentials.enc".to_string()],
        )
        .unwrap();

        assert!(result.files_copied.is_empty());
        assert_eq!(result.warnings.len(), 1);
        assert!(result.warnings[0].contains("not found"));
    }
}
