use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

/// Represents the application's runtime mode.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum AppMode {
    /// Standard installed mode — config stored in the OS app data directory.
    Installed,
    /// Portable mode — config stored in a `data/` directory next to the executable.
    Portable {
        /// Absolute path to the portable `data/` directory.
        data_dir: PathBuf,
    },
}

impl AppMode {
    /// Returns `true` if running in portable mode.
    pub fn is_portable(&self) -> bool {
        matches!(self, AppMode::Portable { .. })
    }

    /// Returns the portable data directory, or `None` if in installed mode.
    pub fn data_dir(&self) -> Option<&Path> {
        match self {
            AppMode::Portable { data_dir } => Some(data_dir),
            AppMode::Installed => None,
        }
    }

    /// Returns the portable base directory — the folder holding the `data/`
    /// directory (next to the executable, or next to the `.app` bundle on
    /// macOS) — or `None` if in installed mode.
    ///
    /// This is what the `{PORTABLE_DIR}` path placeholder resolves to.
    pub fn base_dir(&self) -> Option<&Path> {
        self.data_dir().and_then(Path::parent)
    }
}

/// Publish the portable base directory to core's shared path expansion, so
/// every consumer of `termihub_core::config::expand_config_value` (SSH key
/// paths, serial ports, file browser, workspace paths) resolves the
/// `{PORTABLE_DIR}` placeholder. A no-op in installed mode, which leaves the
/// placeholder verbatim (#4571).
pub fn publish_portable_base_dir(app_mode: &AppMode) {
    if let Some(base_dir) = app_mode.base_dir() {
        termihub_core::config::set_portable_base_dir(base_dir.to_path_buf());
    }
}

/// Detect whether the app is running in portable mode.
///
/// Checks for:
/// 1. `portable.marker` file next to the executable (next to the `.app` bundle
///    on macOS, next to the `.AppImage` file for an AppImage)
/// 2. `data/` directory in the same place
///
/// Returns `AppMode::Portable` with the data directory path if detected,
/// otherwise `AppMode::Installed`.
pub fn detect_app_mode() -> Result<AppMode> {
    let exe_path = std::env::current_exe().context("Failed to resolve executable path")?;
    let base_dir = portable_base_dir(termihub_core::util::host_env::appimage_file(), &exe_path)?;
    Ok(detect_mode_at(&base_dir))
}

/// The folder that holds `portable.marker` and `data/`.
///
/// For an AppImage that is the folder of the `.AppImage` file (`appimage`),
/// which is where a user puts the marker. The executable itself runs from a
/// read-only mount that is gone after the run, so nothing next to it can be
/// the user's, and nothing could be stored there (#7316). Every other install
/// uses the executable's folder (the folder of the `.app` bundle on macOS).
fn portable_base_dir(appimage: Option<&Path>, exe_path: &Path) -> Result<PathBuf> {
    if let Some(dir) = appimage.and_then(Path::parent) {
        return Ok(dir.to_path_buf());
    }
    let exe_dir = exe_path
        .parent()
        .context("Failed to resolve executable directory")?;
    Ok(resolve_base_dir(exe_dir))
}

/// Decide the [`AppMode`] for a given portable base directory.
///
/// Portable mode requires a `data/` **directory** or a `portable.marker`
/// **file** next to the executable. The entry kind is checked deliberately
/// (`is_dir`/`is_file`, not `exists`): a stray regular file named `data` — or a
/// directory that merely happens to be named `portable.marker` — must not flip
/// the app into portable mode. In particular the resolved `data` path is later
/// `create_dir_all`-ed during setup, which fails when a non-directory already
/// occupies it, so a false-positive here would panic the app at startup.
///
/// Split out from [`detect_app_mode`] (which resolves the base directory from
/// the current executable) so the detection rule can be exercised directly
/// against real temporary directories in tests.
fn detect_mode_at(base_dir: &Path) -> AppMode {
    let marker_path = base_dir.join("portable.marker");
    let data_dir = base_dir.join("data");

    if marker_path.is_file() || data_dir.is_dir() {
        AppMode::Portable { data_dir }
    } else {
        AppMode::Installed
    }
}

/// On macOS the executable lives deep inside the `.app` bundle
/// (`termiHub.app/Contents/MacOS/termiHub`). The portable marker and data
/// directory should sit next to the `.app` bundle, not inside it.
#[cfg(target_os = "macos")]
fn resolve_base_dir(exe_dir: &Path) -> PathBuf {
    // Walk up: MacOS/ → Contents/ → *.app/ → parent of bundle
    if let Some(contents_dir) = exe_dir.parent() {
        if let Some(app_dir) = contents_dir.parent() {
            if app_dir.extension().is_some_and(|ext| ext == "app") {
                if let Some(bundle_parent) = app_dir.parent() {
                    return bundle_parent.to_path_buf();
                }
            }
        }
    }
    exe_dir.to_path_buf()
}

#[cfg(not(target_os = "macos"))]
fn resolve_base_dir(exe_dir: &Path) -> PathBuf {
    exe_dir.to_path_buf()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn app_mode_is_portable_returns_true_for_portable() {
        let mode = AppMode::Portable {
            data_dir: PathBuf::from("/tmp/data"),
        };
        assert!(mode.is_portable());
    }

    #[test]
    fn app_mode_is_portable_returns_false_for_installed() {
        assert!(!AppMode::Installed.is_portable());
    }

    #[test]
    fn app_mode_data_dir_returns_path_for_portable() {
        let path = PathBuf::from("/tmp/data");
        let mode = AppMode::Portable {
            data_dir: path.clone(),
        };
        assert_eq!(mode.data_dir(), Some(path.as_path()));
    }

    #[test]
    fn app_mode_data_dir_returns_none_for_installed() {
        assert!(AppMode::Installed.data_dir().is_none());
    }

    #[test]
    fn base_dir_is_parent_of_data_dir_in_portable_mode() {
        let mode = AppMode::Portable {
            data_dir: PathBuf::from("/usb/termiHub/data"),
        };
        assert_eq!(mode.base_dir(), Some(Path::new("/usb/termiHub")));
    }

    #[test]
    fn base_dir_is_none_in_installed_mode() {
        assert!(AppMode::Installed.base_dir().is_none());
    }

    #[test]
    fn detect_app_mode_returns_installed_when_no_marker() {
        // In tests, there's no portable.marker next to the test executable,
        // so we expect Installed mode (or Portable if data/ happens to exist).
        // We only verify the function doesn't panic.
        let result = detect_app_mode();
        assert!(result.is_ok());
    }

    /// #7316: the marker beside the `.AppImage` file switches portable mode
    /// on; the mounted image's own folder is never looked at.
    #[test]
    fn an_appimage_is_portable_by_the_marker_beside_its_file() {
        let stick = TempDir::new().unwrap();
        let mount = TempDir::new().unwrap();
        let exe = mount.path().join("usr/bin/termihub");
        std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
        let appimage = stick.path().join("termiHub.AppImage");
        std::fs::write(stick.path().join("portable.marker"), "").unwrap();

        let base = portable_base_dir(Some(&appimage), &exe).unwrap();
        assert_eq!(base, stick.path());
        assert_eq!(
            detect_mode_at(&base),
            AppMode::Portable {
                data_dir: stick.path().join("data")
            }
        );
    }

    #[test]
    fn a_marker_inside_the_mounted_image_does_not_make_an_appimage_portable() {
        let stick = TempDir::new().unwrap();
        let mount = TempDir::new().unwrap();
        let exe = mount.path().join("usr/bin/termihub");
        std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
        std::fs::write(exe.parent().unwrap().join("portable.marker"), "").unwrap();
        let appimage = stick.path().join("termiHub.AppImage");

        let base = portable_base_dir(Some(&appimage), &exe).unwrap();
        assert_eq!(detect_mode_at(&base), AppMode::Installed);
    }

    #[test]
    fn without_an_appimage_the_base_is_the_executables_folder() {
        let dir = TempDir::new().unwrap();
        let exe = dir.path().join("termihub");
        assert_eq!(
            portable_base_dir(None, &exe).unwrap(),
            resolve_base_dir(dir.path())
        );
    }

    #[test]
    fn detect_mode_at_portable_via_marker_file() {
        let dir = TempDir::new().unwrap();
        std::fs::write(dir.path().join("portable.marker"), "").unwrap();

        let mode = detect_mode_at(dir.path());
        assert!(mode.is_portable());
        assert_eq!(mode.data_dir(), Some(dir.path().join("data").as_path()));
    }

    #[test]
    fn detect_mode_at_portable_via_data_directory() {
        let dir = TempDir::new().unwrap();
        std::fs::create_dir_all(dir.path().join("data")).unwrap();

        let mode = detect_mode_at(dir.path());
        assert!(mode.is_portable());
        assert_eq!(mode.data_dir(), Some(dir.path().join("data").as_path()));
    }

    #[test]
    fn detect_mode_at_installed_when_empty() {
        let dir = TempDir::new().unwrap();
        assert_eq!(detect_mode_at(dir.path()), AppMode::Installed);
    }

    #[test]
    fn detect_mode_at_ignores_data_file_that_is_not_a_directory() {
        // Regression: a stray *file* named `data` (not a `data/` directory) next
        // to the executable must NOT trigger portable mode. If it did, the
        // portable-mode setup would later `create_dir_all` that path, which fails
        // when a non-directory occupies it, panicking the app at startup.
        let dir = TempDir::new().unwrap();
        std::fs::write(dir.path().join("data"), "not a directory").unwrap();

        assert_eq!(detect_mode_at(dir.path()), AppMode::Installed);
    }

    #[test]
    fn detect_mode_at_ignores_marker_that_is_a_directory() {
        // Regression: the portable marker is a *file*. A directory that merely
        // happens to be named `portable.marker` must not trigger portable mode.
        let dir = TempDir::new().unwrap();
        std::fs::create_dir_all(dir.path().join("portable.marker")).unwrap();

        assert_eq!(detect_mode_at(dir.path()), AppMode::Installed);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn resolve_base_dir_macos_inside_app_bundle() {
        let dir = TempDir::new().unwrap();
        // Simulate: /tmp/.../termiHub.app/Contents/MacOS/
        let macos_dir = dir
            .path()
            .join("termiHub.app")
            .join("Contents")
            .join("MacOS");
        std::fs::create_dir_all(&macos_dir).unwrap();

        let result = resolve_base_dir(&macos_dir);
        // Should resolve to the dir containing termiHub.app
        assert_eq!(result, dir.path());
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn resolve_base_dir_non_macos_returns_exe_dir() {
        let dir = TempDir::new().unwrap();
        let result = resolve_base_dir(dir.path());
        assert_eq!(result, dir.path());
    }
}
