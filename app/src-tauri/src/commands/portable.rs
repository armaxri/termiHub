use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Runtime};
use zeroize::Zeroizing;

use crate::backup::restore::{PendingManifest, MANIFEST_FILE, PENDING_DIR, STAGING_DIR};
use crate::backup::{commit::MANIFEST_FORMAT_FILES_ONLY, restored_off, sections, self_starting};
use crate::utils::fs::write_atomic;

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

/// One data file of a config directory ([`sections::data_files`]) and whether
/// it exists there.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct ConfigFileStatus {
    /// The file name in the config directory.
    pub name: String,
    /// What the file holds, in the user's words ("Connections").
    pub label: String,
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
    /// Import only: the folder holding a copy of the data files as they were
    /// before the import (laid out as a data folder, so Import can bring it
    /// back). The import itself is applied when termiHub restarts.
    pub safety_copy_dir: Option<String>,
}

/// Folder in the config directory that keeps a copy of the data files from
/// before each portable import (#9837).
pub const IMPORT_SAFETY_DIR: &str = "portable-import-safety";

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

/// List every data file ([`sections::data_files`]) and whether it exists in `dir`.
#[tauri::command]
pub fn list_config_files(dir: String) -> Vec<ConfigFileStatus> {
    let base = PathBuf::from(&dir);
    sections::data_files()
        .into_iter()
        .map(|f| ConfigFileStatus {
            name: f.file_name.to_string(),
            label: f.label.to_string(),
            present: base.join(f.file_name).is_file(),
        })
        .collect()
}

/// Refuse any name that is not one of the data files, so the frontend can
/// never copy or write a file outside that list (or a path like `../x`).
fn check_names(files: &[String]) -> Result<(), String> {
    match files.iter().find(|name| !sections::is_data_file(name)) {
        Some(name) => Err(format!("{name} is not a termiHub data file")),
        None => Ok(()),
    }
}

/// Whether `a` and `b` name the same existing directory.
fn same_dir(a: &Path, b: &Path) -> bool {
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => a == b,
    }
}

/// Copy data files from `src_dir` to `dest_dir` (the export).
///
/// Only copies files that exist in `src_dir`. Returns the list of copied
/// file names and any non-fatal warnings. Deliberately not an IPC command,
/// since it would let the frontend copy between arbitrary directories.
fn copy_config_files(
    src_dir: &Path,
    dest_dir: &Path,
    files: &[String],
) -> Result<ConfigMigrationResult, String> {
    check_names(files)?;
    std::fs::create_dir_all(dest_dir)
        .map_err(|e| format!("Failed to create destination directory: {e}"))?;
    if same_dir(src_dir, dest_dir) {
        return Err("Choose a folder other than the one termiHub is using now.".to_string());
    }

    let mut files_copied = Vec::new();
    let mut warnings = Vec::new();

    for name in files {
        let src_file = src_dir.join(name);
        if !src_file.is_file() {
            warnings.push(format!("{name}: not found in source, skipped"));
            continue;
        }
        std::fs::copy(&src_file, dest_dir.join(name))
            .map_err(|e| format!("Failed to copy {name}: {e}"))?;
        files_copied.push(name.clone());
    }

    Ok(ConfigMigrationResult {
        files_copied,
        warnings,
        safety_copy_dir: None,
    })
}

#[cfg(unix)]
fn owner_only_dir(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    if let Err(e) = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700)) {
        tracing::warn!("Could not restrict {}: {e}", path.display());
    }
}

#[cfg(not(unix))]
fn owner_only_dir(_path: &Path) {}

/// Copy every data file that exists in `config_dir` into a new folder under
/// [`IMPORT_SAFETY_DIR`], before an import replaces any of them.
fn save_import_safety_copy(config_dir: &Path) -> Result<PathBuf, String> {
    let root = config_dir.join(IMPORT_SAFETY_DIR);
    let stamp = chrono::Local::now().format("%Y-%m-%d-%H%M%S");
    let mut dir = root.join(format!("termihub-before-import-{stamp}"));
    let mut n = 1;
    while dir.exists() {
        n += 1;
        dir = root.join(format!("termihub-before-import-{stamp}-{n}"));
    }
    let fail = |e: std::io::Error| {
        format!("termiHub could not save a copy of your current data, so nothing was imported: {e}")
    };
    std::fs::create_dir_all(&dir).map_err(fail)?;
    owner_only_dir(&root);
    owner_only_dir(&dir);
    for f in sections::data_files() {
        let src = config_dir.join(f.file_name);
        if src.is_file() {
            if let Err(e) = std::fs::copy(&src, dir.join(f.file_name)) {
                let _ = std::fs::remove_dir_all(&dir);
                return Err(fail(e));
            }
        }
    }
    Ok(dir)
}

/// Read and check the chosen files of the import source. Store files must be
/// stores this build can load; `settings.json` keeps this machine's own keys
/// (credential storage, permissions), exactly as a backup restore does.
fn read_import_files(
    config_dir: &Path,
    src_dir: &Path,
    files: &[String],
) -> Result<Vec<(String, Zeroizing<String>)>, String> {
    let mut out: Vec<(String, Zeroizing<String>)> = Vec::new();
    for name in files {
        if out.iter().any(|(n, _)| n == name) {
            continue;
        }
        let text = std::fs::read_to_string(src_dir.join(name))
            .map_err(|e| format!("Could not read {name} from {}: {e}", src_dir.display()))?;
        let doc: serde_json::Value = serde_json::from_str(&text)
            .map_err(|e| format!("{name} in {} is not valid: {e}", src_dir.display()))?;
        let text = match sections::spec_for_file(name) {
            Some(spec) => {
                spec.normalize(doc.clone())
                    .map_err(|e| e.message(spec.label))?;
                if name == "settings.json" {
                    let current = match sections::read_current(spec, config_dir) {
                        sections::CurrentDoc::Present(doc) => Some(doc),
                        _ => None,
                    };
                    let mut doc = doc;
                    sections::preserve_local_settings(&mut doc, current.as_ref());
                    serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())?
                } else {
                    text
                }
            }
            None => text,
        };
        out.push((name.clone(), Zeroizing::new(text)));
    }
    Ok(out)
}

/// Write `files` plus the manifest into the restore staging directory and
/// commit it as the pending restore, which the next start swaps in before any
/// store loads ([`crate::backup::pending`]), all-or-nothing with rollback.
fn stage_pending(
    config_dir: &Path,
    files: &[(String, Zeroizing<String>)],
    switched_off: &[self_starting::RestoredStart],
) -> Result<(), String> {
    let staging = config_dir.join(STAGING_DIR);
    if staging.exists() {
        std::fs::remove_dir_all(&staging)
            .map_err(|e| format!("Could not clear the import staging folder: {e}"))?;
    }
    let write_all = || -> anyhow::Result<()> {
        std::fs::create_dir_all(&staging)?;
        for (name, text) in files {
            write_atomic(&staging.join(name), text.as_bytes())?;
        }
        restored_off::stage(&staging, switched_off)?;
        let manifest = PendingManifest {
            format_version: MANIFEST_FORMAT_FILES_ONLY,
            files: files.iter().map(|(n, _)| n.clone()).collect(),
            dirs: Vec::new(),
        };
        write_atomic(
            &staging.join(MANIFEST_FILE),
            serde_json::to_string_pretty(&manifest)?,
        )?;
        std::fs::rename(&staging, config_dir.join(PENDING_DIR))?;
        Ok(())
    };
    write_all().map_err(|e| {
        let _ = std::fs::remove_dir_all(&staging);
        format!("Could not prepare the import: {e:#}")
    })
}

/// Prepare importing `files` from `src_dir` into `config_dir` (#9837).
///
/// Nothing in `config_dir` is changed here: the files are checked, a copy of
/// the current data files is saved first, and the import is staged as a
/// pending restore that the next start applies before any store loads. The
/// running app therefore cannot write its in-memory state back over the
/// imported files; the caller restarts termiHub.
///
/// What would start by itself (schedules, triggers, tunnels, file servers)
/// arrives switched off, as in a backup restore.
fn stage_import(
    config_dir: &Path,
    src_dir: &Path,
    files: &[String],
) -> Result<ConfigMigrationResult, String> {
    check_names(files)?;
    if files.is_empty() {
        return Err("Choose at least one thing to import.".to_string());
    }
    if same_dir(src_dir, config_dir) {
        return Err("That is the folder termiHub is using now; choose another one.".to_string());
    }
    if config_dir.join(PENDING_DIR).exists() {
        return Err(
            "A restore is waiting for termiHub to restart. Restart termiHub, then import again."
                .to_string(),
        );
    }
    let mut staged = read_import_files(config_dir, src_dir, files)?;
    let files_copied = staged.iter().map(|(n, _)| n.clone()).collect();
    let switched_off = self_starting::quieten(&mut staged, config_dir)
        .map_err(|e| format!("The imported data could not be checked: {e}"))?;
    let safety = save_import_safety_copy(config_dir)?;
    stage_pending(config_dir, &staged, &switched_off)?;
    Ok(ConfigMigrationResult {
        files_copied,
        warnings: Vec::new(),
        safety_copy_dir: Some(safety.to_string_lossy().into_owned()),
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
        .map_err(|e| format!("Failed to resolve config directory: {e}"))?;

    copy_config_files(&src_dir, Path::new(&dest_dir), &files)
}

/// Import config from a portable `data/` directory into the current config directory.
///
/// Stages the selected files from `src_dir` (see [`stage_import`]); they take
/// effect when the frontend restarts termiHub via
/// [`crate::commands::backup::restart_after_backup_restore`].
#[tauri::command]
pub fn import_config_from_portable(
    app_handle: AppHandle,
    src_dir: String,
    files: Vec<String>,
) -> Result<ConfigMigrationResult, String> {
    let config_dir = resolve_config_dir(Some(&app_handle))
        .map_err(|e| format!("Failed to resolve config directory: {e}"))?;

    stage_import(&config_dir, Path::new(&src_dir), &files)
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
        assert_eq!(connections.label, "Connections");
        assert!(settings.present);
        assert!(!credentials.present);
    }

    /// #9837: the list is the backup's whole list, not six hard-coded files.
    #[test]
    fn list_config_files_lists_every_backup_store_and_the_saved_passwords() {
        let dir = TempDir::new().unwrap();
        let files = list_config_files(dir.path().to_string_lossy().into_owned());
        for spec in sections::SECTIONS {
            let f = files
                .iter()
                .find(|f| f.name == spec.file_name)
                .unwrap_or_else(|| panic!("{} is missing", spec.file_name));
            assert_eq!(f.label, spec.label);
        }
        for name in [
            "credentials.enc",
            "named_credentials.json",
            "automations.json",
            "schedules.json",
            "ssh_known_hosts.json",
            "rdp_known_hosts.json",
            "ssh_known_hosts.meta.json",
            "embedded_servers.json",
        ] {
            assert!(files.iter().any(|f| f.name == name), "{name} is missing");
        }
        let mut names: Vec<_> = files.iter().map(|f| f.name.clone()).collect();
        names.sort();
        names.dedup();
        assert_eq!(names.len(), files.len(), "a file is listed twice");
    }

    /// A directory standing where a data file should be is not that file.
    #[test]
    fn list_config_files_does_not_count_a_directory_as_a_file() {
        let dir = TempDir::new().unwrap();
        std::fs::create_dir(dir.path().join("connections.json")).unwrap();
        let files = list_config_files(dir.path().to_string_lossy().into_owned());
        assert!(!files
            .iter()
            .any(|f| f.name == "connections.json" && f.present));
    }

    fn all_names() -> Vec<String> {
        sections::data_files()
            .iter()
            .map(|f| f.file_name.to_string())
            .collect()
    }

    /// Writes a loadable document for every data file into `dir`.
    fn write_every_data_file(dir: &Path, marker: &str) {
        for f in sections::data_files() {
            let text = match sections::spec_for_file(f.file_name) {
                Some(spec) => serde_json::to_string_pretty(&spec.default_doc()).unwrap(),
                None => format!("{{\"marker\":\"{marker}\"}}"),
            };
            std::fs::write(dir.join(f.file_name), text).unwrap();
        }
    }

    #[test]
    fn export_copies_every_data_file() {
        let src = TempDir::new().unwrap();
        let dest = TempDir::new().unwrap();
        write_every_data_file(src.path(), "src");

        let result = copy_config_files(src.path(), dest.path(), &all_names()).unwrap();

        assert_eq!(result.files_copied.len(), sections::data_files().len());
        assert!(result.warnings.is_empty());
        for spec in sections::SECTIONS {
            assert!(
                dest.path().join(spec.file_name).is_file(),
                "{}",
                spec.file_name
            );
        }
        assert!(dest.path().join("credentials.enc").is_file());
    }

    #[test]
    fn export_replaces_files_already_at_the_destination() {
        let src = TempDir::new().unwrap();
        let dest = TempDir::new().unwrap();
        std::fs::write(src.path().join("connections.json"), "new").unwrap();
        std::fs::write(dest.path().join("connections.json"), "old").unwrap();

        copy_config_files(src.path(), dest.path(), &["connections.json".to_string()]).unwrap();

        let text = std::fs::read_to_string(dest.path().join("connections.json")).unwrap();
        assert_eq!(text, "new");
    }

    #[test]
    fn export_warns_on_missing_files() {
        let src = TempDir::new().unwrap();
        let dest = TempDir::new().unwrap();

        let result =
            copy_config_files(src.path(), dest.path(), &["credentials.enc".to_string()]).unwrap();

        assert!(result.files_copied.is_empty());
        assert_eq!(result.warnings.len(), 1);
        assert!(result.warnings[0].contains("not found"));
    }

    #[test]
    fn export_and_import_refuse_names_outside_the_data_files() {
        let src = TempDir::new().unwrap();
        let dest = TempDir::new().unwrap();
        std::fs::write(src.path().join("secret.txt"), "x").unwrap();
        for name in [
            "secret.txt",
            "../connections.json",
            "plugins/plugin-state.json",
        ] {
            assert!(copy_config_files(src.path(), dest.path(), &[name.to_string()]).is_err());
            assert!(stage_import(dest.path(), src.path(), &[name.to_string()]).is_err());
        }
        assert!(!dest.path().join("secret.txt").exists());
    }

    /// Copying a file onto itself would truncate it.
    #[test]
    fn export_into_the_live_folder_is_refused_and_changes_nothing() {
        let dir = TempDir::new().unwrap();
        std::fs::write(dir.path().join("connections.json"), "keep").unwrap();

        let err = copy_config_files(dir.path(), dir.path(), &["connections.json".to_string()]);

        assert!(err.is_err());
        let text = std::fs::read_to_string(dir.path().join("connections.json")).unwrap();
        assert_eq!(text, "keep");
    }

    fn pending_files(config: &Path) -> Vec<String> {
        let text = std::fs::read_to_string(config.join(PENDING_DIR).join(MANIFEST_FILE)).unwrap();
        serde_json::from_str::<PendingManifest>(&text)
            .unwrap()
            .files
    }

    /// #9837: Import changes nothing in the live folder; it saves a copy of the
    /// current data and stages the files for the next start.
    #[test]
    fn import_stages_every_data_file_and_leaves_the_live_folder_alone() {
        let config = TempDir::new().unwrap();
        let src = TempDir::new().unwrap();
        std::fs::write(
            config.path().join("credentials.enc"),
            "{\"marker\":\"live\"}",
        )
        .unwrap();
        std::fs::write(config.path().join("connections.json"), "{}").unwrap();
        write_every_data_file(src.path(), "stick");

        let result = stage_import(config.path(), src.path(), &all_names()).unwrap();

        assert_eq!(result.files_copied.len(), sections::data_files().len());
        // The live files are untouched until the restart.
        let live = std::fs::read_to_string(config.path().join("credentials.enc")).unwrap();
        assert!(live.contains("live"));
        // Every data file is staged.
        let staged = pending_files(config.path());
        for name in all_names() {
            assert!(staged.contains(&name), "{name} is not staged");
        }
        // The safety copy holds the current files.
        let safety = PathBuf::from(result.safety_copy_dir.unwrap());
        assert!(safety.starts_with(config.path().join(IMPORT_SAFETY_DIR)));
        let kept = std::fs::read_to_string(safety.join("credentials.enc")).unwrap();
        assert!(kept.contains("live"));
        assert!(safety.join("connections.json").is_file());
    }

    /// The staged import is applied by the restore's startup swap, so every
    /// file (also the saved passwords) is in place after the restart.
    #[test]
    fn a_staged_import_is_applied_on_the_next_start() {
        let config = TempDir::new().unwrap();
        let src = TempDir::new().unwrap();
        std::fs::write(
            config.path().join("credentials.enc"),
            "{\"marker\":\"live\"}",
        )
        .unwrap();
        write_every_data_file(src.path(), "stick");

        stage_import(config.path(), src.path(), &all_names()).unwrap();
        let warning = crate::backup::pending::apply_pending_restore(config.path());

        assert!(warning.is_none(), "{warning:?}");
        assert!(!config.path().join(PENDING_DIR).exists());
        let creds = std::fs::read_to_string(config.path().join("credentials.enc")).unwrap();
        assert!(creds.contains("stick"));
        for spec in sections::SECTIONS {
            assert!(
                config.path().join(spec.file_name).is_file(),
                "{}",
                spec.file_name
            );
        }
    }

    /// Like a backup restore, the import never takes this machine's credential
    /// storage choice or the permissions given on it from another folder.
    #[test]
    fn import_keeps_this_machines_own_settings_keys() {
        let config = TempDir::new().unwrap();
        let src = TempDir::new().unwrap();
        let spec = sections::spec_for_file("settings.json").unwrap();
        let mut current = spec.default_doc();
        current["credentialStorageMode"] = serde_json::json!("os_keychain");
        std::fs::write(
            config.path().join("settings.json"),
            serde_json::to_string(&current).unwrap(),
        )
        .unwrap();
        let mut theirs = spec.default_doc();
        theirs["credentialStorageMode"] = serde_json::json!("master_password");
        theirs["workflowLocalProcessEnabled"] = serde_json::json!(true);
        std::fs::write(
            src.path().join("settings.json"),
            serde_json::to_string(&theirs).unwrap(),
        )
        .unwrap();

        stage_import(config.path(), src.path(), &["settings.json".to_string()]).unwrap();

        let staged: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(config.path().join(PENDING_DIR).join("settings.json"))
                .unwrap(),
        )
        .unwrap();
        assert_eq!(staged["credentialStorageMode"], "os_keychain");
        assert_eq!(
            staged.get("workflowLocalProcessEnabled"),
            current.get("workflowLocalProcessEnabled")
        );
        assert_ne!(staged["workflowLocalProcessEnabled"], true);
    }

    #[test]
    fn import_from_the_live_folder_is_refused() {
        let config = TempDir::new().unwrap();
        write_every_data_file(config.path(), "live");
        let err = stage_import(config.path(), config.path(), &all_names());
        assert!(err.is_err());
        assert!(!config.path().join(PENDING_DIR).exists());
        assert!(!config.path().join(IMPORT_SAFETY_DIR).exists());
    }

    #[test]
    fn import_is_refused_while_a_restore_waits_for_a_restart() {
        let config = TempDir::new().unwrap();
        let src = TempDir::new().unwrap();
        write_every_data_file(src.path(), "stick");
        std::fs::create_dir(config.path().join(PENDING_DIR)).unwrap();

        let err = stage_import(config.path(), src.path(), &["connections.json".to_string()]);

        assert!(err.unwrap_err().contains("restart"));
        assert!(!config.path().join(IMPORT_SAFETY_DIR).exists());
    }

    /// A store this build cannot load is refused before anything is staged.
    #[test]
    fn import_refuses_a_store_written_by_a_newer_termihub() {
        let config = TempDir::new().unwrap();
        let src = TempDir::new().unwrap();
        let spec = sections::spec_for_file("schedules.json").unwrap();
        let mut doc = spec.default_doc();
        doc["version"] = serde_json::json!("9999");
        std::fs::write(
            src.path().join("schedules.json"),
            serde_json::to_string(&doc).unwrap(),
        )
        .unwrap();

        let err = stage_import(config.path(), src.path(), &["schedules.json".to_string()]);

        assert!(err.is_err());
        assert!(!config.path().join(PENDING_DIR).exists());
        assert!(!config.path().join(IMPORT_SAFETY_DIR).exists());
    }

    #[test]
    fn import_refuses_a_file_that_is_not_json() {
        let config = TempDir::new().unwrap();
        let src = TempDir::new().unwrap();
        std::fs::write(src.path().join("credentials.enc"), "not json").unwrap();
        let err = stage_import(config.path(), src.path(), &["credentials.enc".to_string()]);
        assert!(err.is_err());
        assert!(!config.path().join(PENDING_DIR).exists());
    }
}
