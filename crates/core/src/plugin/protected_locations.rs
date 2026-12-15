//! Folders and files a plugin's filesystem scope may never reach because
//! writing there runs code outside the sandbox (#7683).
//!
//! Every declared `filesystemPaths` root is read-write. Two kinds of location
//! turn that write access into unsandboxed code (a read-only
//! `filesystemReadPaths` root is held to the same list, #7698, since these
//! locations also hold credentials and configuration):
//!
//! * **termiHub's install folder**: the folder of the running executable, the
//!   whole `.app` bundle on macOS and the folder holding the AppImage on Linux.
//!   Replacing the host executable runs the plugin's code at the next launch.
//! * **Code-execution locations**: login items and launchd folders on macOS,
//!   XDG autostart, systemd units and cron on Linux, the Startup folders and
//!   PowerShell profiles on Windows, and on every system the shell startup
//!   files, SSH and Git config and the per-user `bin` folders on `PATH`.
//!
//! [`PermissionSet::check_protected_folders`](super::PermissionSet::check_protected_folders)
//! refuses a root that is, contains or lies inside any of them. This is the
//! one list; the plugin documentation describes it.

use std::path::{Component, Path, PathBuf};

/// The reason a root overlapping termiHub's install folder is refused.
pub(crate) const INSTALL_REASON: &str =
    "overlaps termiHub's install folder, where writing could replace termiHub itself";

/// The reason a root overlapping a code-execution location is refused.
pub(crate) const CODE_EXEC_REASON: &str = "overlaps a location whose files run as code outside \
     the sandbox (login items, autostart, scheduled tasks, shell startup files, SSH or Git \
     config)";

/// Below the home folder on every system: shell startup files, SSH and Git
/// config, and per-user folders on `PATH`. Git Bash, MSYS2 and Cygwin read the
/// shell files on Windows too.
const HOME_COMMON: &[&str] = &[
    ".bashrc",
    ".bashrc.d",
    ".bash_profile",
    ".bash_login",
    ".bash_logout",
    ".profile",
    ".zshrc",
    ".zshenv",
    ".zprofile",
    ".zlogin",
    ".zlogout",
    ".cshrc",
    ".tcshrc",
    ".login",
    ".kshrc",
    ".mkshrc",
    ".gitconfig",
    ".ssh",
    ".config/fish",
    ".config/git",
    ".config/powershell",
    ".local/bin",
    "bin",
];

/// Below the home folder on macOS: per-user launchd jobs and login items.
#[cfg(target_os = "macos")]
const HOME_OS: &[&str] = &[
    "Library/LaunchAgents",
    "Library/LaunchDaemons",
    "Library/Application Support/com.apple.backgroundtaskmanagementagent",
];

/// Below the home folder on Linux and the BSDs: systemd user units and X11
/// session scripts.
#[cfg(all(unix, not(target_os = "macos")))]
const HOME_OS: &[&str] = &[
    ".local/share/systemd",
    ".xprofile",
    ".xinitrc",
    ".xsession",
    ".xsessionrc",
    ".pam_environment",
];

/// Below the home folder on Windows: the PowerShell profile folders.
#[cfg(windows)]
const HOME_OS: &[&str] = &["Documents/PowerShell", "Documents/WindowsPowerShell"];

/// Below the per-user config folder (`${config}`).
#[cfg(target_os = "macos")]
const CONFIG_OS: &[&str] = &[];

/// Below the per-user config folder (`${config}`): XDG autostart, systemd
/// user units and session environment, and the shells' config folders.
#[cfg(all(unix, not(target_os = "macos")))]
const CONFIG_OS: &[&str] = &[
    "autostart",
    "systemd",
    "environment.d",
    "fish",
    "git",
    "powershell",
];

/// Below the per-user config folder (`%APPDATA%`): the Startup folder.
#[cfg(windows)]
const CONFIG_OS: &[&str] = &["Microsoft/Windows/Start Menu/Programs/Startup"];

/// The per-user config folder's default location below the home folder,
/// used when the host's own config folder is not given.
#[cfg(target_os = "macos")]
const DEFAULT_CONFIG: &str = "Library/Application Support";
#[cfg(all(unix, not(target_os = "macos")))]
const DEFAULT_CONFIG: &str = ".config";
#[cfg(windows)]
const DEFAULT_CONFIG: &str = "AppData/Roaming";

/// System-wide locations on macOS: launchd jobs, system shell startup files
/// and cron/periodic jobs.
#[cfg(target_os = "macos")]
const SYSTEM: &[&str] = &[
    "/Library/LaunchAgents",
    "/Library/LaunchDaemons",
    "/Library/StartupItems",
    "/System/Library/LaunchAgents",
    "/System/Library/LaunchDaemons",
    "/etc/profile",
    "/etc/bashrc",
    "/etc/zshrc",
    "/etc/zprofile",
    "/etc/zshenv",
    "/etc/zlogin",
    "/etc/periodic",
    "/etc/crontab",
    "/usr/lib/cron",
    "/var/at",
];

/// System-wide locations on Linux and the BSDs: shell startup files, XDG
/// autostart, systemd units, init scripts, cron and the preload list.
#[cfg(all(unix, not(target_os = "macos")))]
const SYSTEM: &[&str] = &[
    "/etc/profile",
    "/etc/profile.d",
    "/etc/bash.bashrc",
    "/etc/bashrc",
    "/etc/zsh",
    "/etc/zshrc",
    "/etc/zprofile",
    "/etc/zshenv",
    "/etc/environment",
    "/etc/xdg/autostart",
    "/etc/systemd",
    "/etc/init.d",
    "/etc/rc.local",
    "/etc/crontab",
    "/etc/anacrontab",
    "/etc/cron.d",
    "/etc/cron.hourly",
    "/etc/cron.daily",
    "/etc/cron.weekly",
    "/etc/cron.monthly",
    "/etc/ld.so.preload",
    "/var/spool/cron",
    "/lib/systemd",
    "/usr/lib/systemd",
];

/// System-wide locations on Windows: the all-users Startup folder and the
/// scheduled-task folders. `C:\ProgramData` is replaced by `%ProgramData%`
/// on the host.
#[cfg(windows)]
const SYSTEM: &[&str] = &[
    r"C:\ProgramData\Microsoft\Windows\Start Menu\Programs\StartUp",
    r"C:\Windows\System32\Tasks",
    r"C:\Windows\Tasks",
];

/// termiHub's install folder and the code-execution locations of one host.
///
/// [`for_host`](Self::for_host) reads them from the running process;
/// [`new`](Self::new) and [`with_install`](Self::with_install) build them from
/// explicit folders, so tests use a fake home.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ProtectedLocations {
    install: Vec<PathBuf>,
    code_exec: Vec<PathBuf>,
}

impl ProtectedLocations {
    /// The code-execution locations for a user whose home folder is `home` and
    /// per-user config folder is `config`, plus this operating system's
    /// system-wide ones. The default config folder below `home` is protected
    /// as well, so a `None` `config` still covers the usual layout.
    #[must_use]
    pub fn new(home: Option<&Path>, config: Option<&Path>) -> Self {
        let mut code_exec: Vec<PathBuf> = SYSTEM.iter().map(PathBuf::from).collect();
        let mut configs: Vec<PathBuf> = config.map(Path::to_path_buf).into_iter().collect();
        if let Some(home) = home {
            code_exec.extend(HOME_COMMON.iter().chain(HOME_OS).map(|r| join(home, r)));
            configs.push(join(home, DEFAULT_CONFIG));
        }
        for config in &configs {
            code_exec.extend(CONFIG_OS.iter().map(|r| join(config, r)));
        }
        code_exec.dedup();
        Self {
            install: Vec::new(),
            code_exec,
        }
    }

    /// Add termiHub's install folder for the executable at `exe`: its folder,
    /// the outermost `.app` bundle it lies in, and, when running from an
    /// AppImage, the folder holding `appimage`. A symlinked `exe` protects the
    /// folders of both the link and its target.
    #[must_use]
    pub fn with_install(mut self, exe: &Path, appimage: Option<&Path>) -> Self {
        let resolved = std::fs::canonicalize(exe).ok();
        for exe in std::iter::once(exe).chain(resolved.as_deref()) {
            self.install.extend(exe.parent().map(Path::to_path_buf));
            let bundle = exe.ancestors().filter(|a| is_app_bundle(a)).last();
            self.install.extend(bundle.map(Path::to_path_buf));
        }
        self.install
            .extend(appimage.and_then(Path::parent).map(Path::to_path_buf));
        // A folder at a filesystem root (`/`, `C:\`) would refuse every root.
        self.install.retain(|dir| dir.parent().is_some());
        self.install.dedup();
        self
    }

    /// The locations of the running termiHub: the user's home and config
    /// folders, `%ProgramData%` on Windows, and the install folder of the
    /// current executable (and `$APPIMAGE`).
    #[must_use]
    pub fn for_host() -> Self {
        let home = crate::config::home_directory();
        let bases = super::PlaceholderBases::host();
        let config = bases
            .base(super::PathPlaceholder::Config)
            .map(PathBuf::from);
        let locations = Self::new(home.as_deref(), config.as_deref());
        #[cfg(windows)]
        let locations = locations.with_program_data();
        let appimage = std::env::var_os("APPIMAGE")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from);
        match std::env::current_exe() {
            Ok(exe) => locations.with_install(&exe, appimage.as_deref()),
            Err(_) => locations,
        }
    }

    /// Add the all-users Startup folder below `%ProgramData%`, where that is
    /// not `C:\ProgramData`.
    #[cfg(windows)]
    fn with_program_data(mut self) -> Self {
        if let Some(data) = std::env::var_os("ProgramData").filter(|v| !v.is_empty()) {
            self.code_exec.push(join(
                Path::new(&data),
                "Microsoft/Windows/Start Menu/Programs/StartUp",
            ));
        }
        self
    }

    /// termiHub's install folders.
    #[must_use]
    pub fn install_folders(&self) -> &[PathBuf] {
        &self.install
    }

    /// The code-execution folders and files.
    #[must_use]
    pub fn code_execution_locations(&self) -> &[PathBuf] {
        &self.code_exec
    }
}

/// A declared `filesystemPaths` entry termiHub refuses on this computer, with
/// the reason (#7699). The install preview lists these so the dialog blocks
/// the plugin before the user approves it, instead of the plugin failing to
/// load afterwards.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct RefusedFilesystemPath {
    /// The entry as declared in the manifest (e.g. `${home}/.ssh`).
    pub declared: String,
    /// Why it is refused, completing "it …" (e.g. "overlaps a location whose
    /// files run as code outside the sandbox …").
    pub reason: String,
}

/// termiHub's own folders a plugin root may not overlap, for the plugins root
/// `plugins_root`: the root itself and the config folder it lives in
/// (`<config>/plugins`), which hold settings, credentials, and every plugin's
/// files and data (#4293).
#[must_use]
pub fn app_dirs(plugins_root: &Path) -> Vec<&Path> {
    std::iter::once(plugins_root)
        .chain(plugins_root.parent().filter(|p| p.parent().is_some()))
        .collect()
}

/// The `filesystemPaths` and `filesystemReadPaths` entries of `manifest` that
/// the load-time check
/// ([`PermissionSet::check_protected_folders_with`]) refuses, each with its
/// reason, for a host whose home is `home`, whose plugins live in
/// `plugins_root` and whose protected locations are `protected`.
///
/// Each entry is checked on its own, so every refused entry is listed, not
/// only the first. Empty when the plugin would load.
///
/// [`PermissionSet::check_protected_folders_with`]: super::PermissionSet::check_protected_folders_with
#[must_use]
pub fn refused_filesystem_paths(
    manifest: &super::PluginManifest,
    plugins_root: &Path,
    home: Option<&Path>,
    protected: &ProtectedLocations,
) -> Vec<RefusedFilesystemPath> {
    let app_dirs = app_dirs(plugins_root);
    let entries = manifest
        .filesystem_paths
        .iter()
        .map(|p| (false, p))
        .chain(manifest.filesystem_read_paths.iter().map(|p| (true, p)));
    entries
        .filter_map(|(read_only, declared)| {
            let one = std::slice::from_ref(declared);
            let (read_write, read_only) = if read_only {
                (&[][..], one)
            } else {
                (one, &[][..])
            };
            let single = super::PermissionSet::from_scoped_parts(
                manifest.permissions.iter().copied(),
                read_write,
                read_only,
            );
            let err = single
                .check_protected_folders_with(home, &app_dirs, protected)
                .err()?;
            let reason = match err {
                super::PermissionError::OverBroadFilesystemPath { reason, .. } => reason.to_owned(),
                other => other.to_string(),
            };
            Some(RefusedFilesystemPath {
                declared: declared.clone(),
                reason,
            })
        })
        .collect()
}

/// `base` joined with the `/`-separated relative path `rel`.
fn join(base: &Path, rel: &str) -> PathBuf {
    rel.split('/').fold(base.to_path_buf(), |p, s| p.join(s))
}

/// Whether `path` names a macOS application bundle (`*.app`).
fn is_app_bundle(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("app"))
}

/// Whether `a` and `b` overlap: one is, contains or lies inside the other.
/// Folder names compare case-insensitively on macOS and Windows, whose
/// default filesystems are.
pub(crate) fn overlaps(a: &Path, b: &Path) -> bool {
    starts_with(a, b) || starts_with(b, a)
}

/// `path.starts_with(prefix)`, comparing components case-insensitively on
/// case-insensitive systems.
fn starts_with(path: &Path, prefix: &Path) -> bool {
    let mut components = path.components();
    prefix
        .components()
        .all(|want| components.next().is_some_and(|have| same(have, want)))
}

fn same(a: Component<'_>, b: Component<'_>) -> bool {
    if cfg!(any(windows, target_os = "macos")) {
        a.as_os_str().to_string_lossy().to_lowercase()
            == b.as_os_str().to_string_lossy().to_lowercase()
    } else {
        a == b
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overlap_is_by_whole_components() {
        assert!(overlaps(Path::new("/a/.ssh"), Path::new("/a/.ssh/config")));
        assert!(overlaps(Path::new("/a"), Path::new("/a/.ssh")));
        assert!(!overlaps(Path::new("/a/.sshfs"), Path::new("/a/.ssh")));
        assert!(!overlaps(Path::new("/a/b"), Path::new("/a/c")));
    }

    #[test]
    fn a_root_level_executable_folder_is_not_protected_wholesale() {
        let locations = ProtectedLocations::default().with_install(Path::new("/termihub"), None);
        assert!(locations.install_folders().is_empty());
    }
}
