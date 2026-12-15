//! termiHub's install folder and code-execution locations as plugin
//! filesystem roots (#7683).
//!
//! Every declared root is read-write. Writing into termiHub's own install
//! folder replaces the host executable, and writing into a login, autostart or
//! shell-startup location runs code with the user's full rights at the next
//! login, launch or shell. Either is a way out of the sandbox, so such a root,
//! anything inside it and any folder containing it must be refused at load,
//! while ordinary user folders stay allowed.
//!
//! Every test uses a fake home inside a temporary folder; nothing here reads or
//! writes the real home's startup files.

use std::path::{Path, PathBuf};

use tempfile::TempDir;

use super::security::{PermissionError, PermissionSet};
use super::{PluginPermission, ProtectedLocations};

/// A fake home folder below a temporary folder, created on disk so the
/// symlink-resolved comparisons behave as on a real host.
struct FakeHome {
    tmp: TempDir,
}

impl FakeHome {
    fn new() -> Self {
        let fake = Self {
            tmp: TempDir::new().unwrap(),
        };
        std::fs::create_dir_all(fake.home()).unwrap();
        fake
    }

    fn home(&self) -> PathBuf {
        self.tmp.path().join("home").join("alice")
    }

    fn at(&self, rel: &str) -> PathBuf {
        rel.split('/')
            .fold(self.home(), |path, segment| path.join(segment))
    }

    /// Create `rel` below the fake home as a file (with its folders).
    fn touch(&self, rel: &str) -> PathBuf {
        let path = self.at(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, b"# startup file\n").unwrap();
        path
    }
}

fn permissions(root: &Path) -> PermissionSet {
    PermissionSet::from_parts(
        [PluginPermission::Filesystem],
        &[root.to_string_lossy().into_owned()],
    )
}

/// The load-time check with only the home folder known, as the existing
/// callers pass it.
fn check(home: &Path, root: &Path) -> Result<(), PermissionError> {
    permissions(root).check_protected_folders(Some(home), &[])
}

/// The load-time check against explicit protected locations.
fn check_with(
    home: &Path,
    root: &Path,
    locations: &ProtectedLocations,
) -> Result<(), PermissionError> {
    permissions(root).check_protected_folders_with(Some(home), &[], locations)
}

#[track_caller]
fn assert_refused(result: Result<(), PermissionError>, root: &Path, reason_part: &str) {
    match result {
        Err(PermissionError::OverBroadFilesystemPath { reason, .. }) => assert!(
            reason.contains(reason_part),
            "{} refused for an unexpected reason: {reason}",
            root.display()
        ),
        other => panic!("{} must be refused, got {other:?}", root.display()),
    }
}

#[track_caller]
fn assert_allowed(result: Result<(), PermissionError>, root: &Path) {
    assert!(
        result.is_ok(),
        "{} must stay allowed: {result:?}",
        root.display()
    );
}

/// Shell startup files, SSH and Git config, and folders on `PATH`, in every
/// operating system's home folder (Git Bash and WSL read these on Windows).
const HOME_CODE_EXEC: &[&str] = &[
    ".bashrc",
    ".bash_profile",
    ".bash_login",
    ".bash_logout",
    ".profile",
    ".zshrc",
    ".zshenv",
    ".zprofile",
    ".zlogin",
    ".gitconfig",
    ".ssh",
    ".ssh/authorized_keys",
    ".ssh/config",
    ".config/fish",
    ".config/fish/config.fish",
    ".config/git",
    ".config/powershell",
    ".local/bin",
    ".local/bin/ls",
];

#[test]
fn shell_startup_files_ssh_and_git_config_are_refused() {
    let fake = FakeHome::new();
    fake.touch(".bashrc");
    fake.touch(".ssh/authorized_keys");
    for rel in HOME_CODE_EXEC {
        let root = fake.at(rel);
        assert_refused(check(&fake.home(), &root), &root, "outside the sandbox");
    }
}

#[test]
fn a_folder_containing_a_protected_location_is_refused() {
    let fake = FakeHome::new();
    fake.touch(".local/bin/tool");
    // `.local` holds `.local/bin`, `.config` holds the fish and Git config.
    for rel in [".local", ".config"] {
        let root = fake.at(rel);
        assert!(
            matches!(
                check(&fake.home(), &root),
                Err(PermissionError::OverBroadFilesystemPath { .. })
            ),
            "{} must be refused",
            root.display()
        );
    }
}

#[cfg(unix)]
#[test]
fn a_symlink_to_a_protected_location_is_refused() {
    let fake = FakeHome::new();
    fake.touch(".ssh/config");
    let link = fake.at("ssh-link");
    std::os::unix::fs::symlink(fake.at(".ssh"), &link).unwrap();
    assert_refused(check(&fake.home(), &link), &link, "outside the sandbox");
}

#[test]
fn ordinary_user_folders_stay_allowed() {
    let fake = FakeHome::new();
    fake.touch(".bashrc");
    for rel in [
        "captures",
        ".kube",
        ".sshfs",
        ".bashrc-notes",
        ".config/k8s-exec",
        ".local/share/app-logs",
        "Documents/logs",
        "Library/Logs/app",
    ] {
        let root = fake.at(rel);
        assert_allowed(check(&fake.home(), &root), &root);
    }
}

#[cfg(target_os = "macos")]
#[test]
fn macos_login_items_and_launchd_folders_are_refused() {
    let fake = FakeHome::new();
    let refused = [
        fake.at("Library/LaunchAgents"),
        fake.at("Library/LaunchAgents/com.example.evil.plist"),
        fake.at("Library/LaunchDaemons"),
        fake.at("Library/Application Support/com.apple.backgroundtaskmanagementagent"),
        // Case differs; macOS folders are case-insensitive.
        fake.at("library/launchagents"),
        // An ancestor of LaunchAgents.
        fake.at("Library"),
        PathBuf::from("/Library/LaunchAgents"),
        PathBuf::from("/Library/LaunchDaemons"),
        PathBuf::from("/Library/LaunchDaemons/com.example.plist"),
        PathBuf::from("/Library"),
        PathBuf::from("/etc/zshrc"),
        PathBuf::from("/private/etc/zprofile"),
    ];
    for root in refused {
        assert_refused(check(&fake.home(), &root), &root, "outside the sandbox");
    }
    for root in [
        fake.at("Library/Logs/app"),
        fake.at("Library/Application Support/k8s-exec"),
        PathBuf::from("/Library/Logs/app"),
    ] {
        assert_allowed(check(&fake.home(), &root), &root);
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
#[test]
fn xdg_autostart_systemd_and_cron_locations_are_refused() {
    let fake = FakeHome::new();
    let refused = [
        fake.at(".config/autostart"),
        fake.at(".config/autostart/evil.desktop"),
        fake.at(".config/systemd/user"),
        fake.at(".config/systemd"),
        fake.at(".config/environment.d"),
        fake.at(".local/share/systemd/user"),
        fake.at(".xprofile"),
        PathBuf::from("/etc/xdg/autostart"),
        PathBuf::from("/etc/profile"),
        PathBuf::from("/etc/profile.d"),
        PathBuf::from("/etc/systemd/system"),
        PathBuf::from("/etc/cron.d"),
        PathBuf::from("/var/spool/cron"),
        // An ancestor of `/etc/profile`.
        PathBuf::from("/etc"),
    ];
    for root in refused {
        assert_refused(check(&fake.home(), &root), &root, "outside the sandbox");
    }
    for root in [
        fake.at(".config/k8s-exec"),
        fake.at(".local/share/app"),
        PathBuf::from("/var/log/app"),
        PathBuf::from("/srv/captures"),
    ] {
        assert_allowed(check(&fake.home(), &root), &root);
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
#[test]
fn a_custom_xdg_config_folder_is_protected_too() {
    let fake = FakeHome::new();
    let xdg = fake.tmp.path().join("xdg-config");
    std::fs::create_dir_all(&xdg).unwrap();
    let locations = ProtectedLocations::new(Some(&fake.home()), Some(&xdg));
    for root in [
        xdg.join("autostart"),
        xdg.join("systemd").join("user"),
        xdg.join("fish"),
    ] {
        assert_refused(
            check_with(&fake.home(), &root, &locations),
            &root,
            "outside the sandbox",
        );
    }
    let ok = xdg.join("k8s-exec");
    assert_allowed(check_with(&fake.home(), &ok, &locations), &ok);
}

#[cfg(windows)]
#[test]
fn windows_startup_folders_and_powershell_profiles_are_refused() {
    let fake = FakeHome::new();
    let startup = "AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup";
    let refused = [
        fake.at(startup),
        fake.at(&format!("{startup}/evil.lnk")),
        // An ancestor of the Startup folder.
        fake.at("AppData/Roaming/Microsoft/Windows/Start Menu"),
        fake.at("Documents/PowerShell"),
        fake.at("Documents/WindowsPowerShell/profile.ps1"),
        PathBuf::from(r"C:\ProgramData\Microsoft\Windows\Start Menu\Programs\StartUp"),
        // Case differs; Windows folders are case-insensitive.
        PathBuf::from(r"c:\programdata\microsoft\windows\start menu\programs\startup"),
    ];
    for root in refused {
        assert_refused(check(&fake.home(), &root), &root, "outside the sandbox");
    }
    for root in [
        fake.at("Documents/logs"),
        fake.at("AppData/Roaming/k8s-exec"),
        PathBuf::from(r"C:\ProgramData\k8s-exec"),
    ] {
        assert_allowed(check(&fake.home(), &root), &root);
    }
}

#[cfg(windows)]
#[test]
fn a_custom_appdata_startup_folder_is_protected_too() {
    let fake = FakeHome::new();
    let appdata = fake.tmp.path().join("roaming");
    std::fs::create_dir_all(&appdata).unwrap();
    let locations = ProtectedLocations::new(Some(&fake.home()), Some(&appdata));
    let root = appdata
        .join("Microsoft")
        .join("Windows")
        .join("Start Menu")
        .join("Programs")
        .join("Startup");
    assert_refused(
        check_with(&fake.home(), &root, &locations),
        &root,
        "outside the sandbox",
    );
}

#[test]
fn the_install_folder_and_its_ancestors_are_refused() {
    let fake = FakeHome::new();
    let opt = fake.tmp.path().join("opt");
    let install = opt.join("termihub");
    std::fs::create_dir_all(install.join("resources")).unwrap();
    let exe = install.join("termihub");
    std::fs::write(&exe, b"binary").unwrap();
    let locations = ProtectedLocations::new(Some(&fake.home()), None).with_install(&exe, None);
    for root in [
        install.clone(),
        install.join("resources"),
        exe.clone(),
        opt.clone(),
    ] {
        assert_refused(
            check_with(&fake.home(), &root, &locations),
            &root,
            "install folder",
        );
    }
    let ok = opt.join("other-tool");
    assert_allowed(check_with(&fake.home(), &ok, &locations), &ok);
}

#[test]
fn the_whole_macos_app_bundle_is_refused() {
    let fake = FakeHome::new();
    let apps = fake.tmp.path().join("Applications");
    let bundle = apps.join("termiHub.app");
    let macos = bundle.join("Contents").join("MacOS");
    std::fs::create_dir_all(&macos).unwrap();
    std::fs::create_dir_all(bundle.join("Contents").join("Resources")).unwrap();
    let exe = macos.join("termihub");
    std::fs::write(&exe, b"binary").unwrap();
    let locations = ProtectedLocations::new(Some(&fake.home()), None).with_install(&exe, None);
    for root in [
        bundle.clone(),
        bundle.join("Contents"),
        bundle.join("Contents").join("Resources"),
        bundle.join("Contents").join("Info.plist"),
        macos.clone(),
        apps.clone(),
    ] {
        assert_refused(
            check_with(&fake.home(), &root, &locations),
            &root,
            "install folder",
        );
    }
    let ok = apps.join("Other.app");
    assert_allowed(check_with(&fake.home(), &ok, &locations), &ok);
}

#[test]
fn the_appimage_folder_is_refused() {
    let fake = FakeHome::new();
    let apps = fake.tmp.path().join("apps");
    std::fs::create_dir_all(&apps).unwrap();
    let appimage = apps.join("termiHub.AppImage");
    std::fs::write(&appimage, b"appimage").unwrap();
    // Inside an AppImage the executable runs from a temporary mount.
    let mount = fake
        .tmp
        .path()
        .join(".mount_termiHx")
        .join("usr")
        .join("bin");
    let exe = mount.join("termihub");
    let locations =
        ProtectedLocations::new(Some(&fake.home()), None).with_install(&exe, Some(&appimage));
    for root in [apps.clone(), appimage.clone(), mount.clone()] {
        assert_refused(
            check_with(&fake.home(), &root, &locations),
            &root,
            "install folder",
        );
    }
    let ok = fake.tmp.path().join("captures");
    assert_allowed(check_with(&fake.home(), &ok, &locations), &ok);
}

#[cfg(unix)]
#[test]
fn a_symlinked_install_protects_the_link_and_its_target() {
    let fake = FakeHome::new();
    let real = fake.tmp.path().join("real").join("termihub-1.0");
    std::fs::create_dir_all(&real).unwrap();
    let real_exe = real.join("termihub");
    std::fs::write(&real_exe, b"binary").unwrap();
    let bin = fake.tmp.path().join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let link_exe = bin.join("termihub");
    std::os::unix::fs::symlink(&real_exe, &link_exe).unwrap();
    // A folder symlink into the install folder, declared as a root.
    let dir_link = fake.tmp.path().join("install-link");
    std::os::unix::fs::symlink(&real, &dir_link).unwrap();

    let locations = ProtectedLocations::new(Some(&fake.home()), None).with_install(&link_exe, None);
    for root in [bin.clone(), real.clone(), dir_link.clone()] {
        assert_refused(
            check_with(&fake.home(), &root, &locations),
            &root,
            "install folder",
        );
    }
}

#[test]
fn the_host_locations_cover_the_running_executable() {
    let exe = std::env::current_exe().unwrap();
    let folder = exe.parent().unwrap().to_path_buf();
    let fake = FakeHome::new();
    assert_refused(
        check_with(&fake.home(), &folder, &ProtectedLocations::for_host()),
        &folder,
        "install folder",
    );
}

// ── Install preview (#7699) ─────────────────────────────────────────────────

/// A theme plugin requesting `filesystem` access to `roots`.
fn manifest_with_roots(roots: &[PathBuf]) -> super::PluginManifest {
    let paths: Vec<String> = roots
        .iter()
        .map(|r| r.to_string_lossy().into_owned())
        .collect();
    serde_json::from_value(serde_json::json!({
        "id": "acme-tool", "name": "Acme Tool", "version": "1.0.0",
        "author": "t", "description": "d", "license": "MIT", "apiVersion": "1.0",
        "platforms": ["linux", "macos", "windows"], "permissions": ["filesystem"],
        "filesystemPaths": paths,
        "extensions": { "theme": { "themes": [
            { "id": "dark", "name": "Dark", "file": "themes/dark.json" }
        ] } }
    }))
    .unwrap()
}

#[test]
fn the_install_preview_lists_a_protected_root_before_approval() {
    let fake = FakeHome::new();
    fake.touch(".ssh/config");
    let ssh = fake.at(".ssh");
    let captures = fake.at("captures");
    let plugins_root = fake.tmp.path().join("config").join("plugins");
    let manifest = manifest_with_roots(&[captures, ssh.clone()]);

    let refused = super::refused_filesystem_paths(
        &manifest,
        &plugins_root,
        Some(&fake.home()),
        &ProtectedLocations::new(Some(&fake.home()), None),
    );

    assert_eq!(refused.len(), 1, "only `.ssh` is refused: {refused:?}");
    assert_eq!(refused[0].declared, ssh.to_string_lossy());
    assert!(
        refused[0].reason.contains("outside the sandbox"),
        "unexpected reason: {}",
        refused[0].reason
    );
}

#[test]
fn the_install_preview_refuses_nothing_for_a_safe_root() {
    let fake = FakeHome::new();
    let plugins_root = fake.tmp.path().join("config").join("plugins");
    let manifest = manifest_with_roots(&[fake.at("captures")]);

    let refused = super::refused_filesystem_paths(
        &manifest,
        &plugins_root,
        Some(&fake.home()),
        &ProtectedLocations::new(Some(&fake.home()), None),
    );

    assert!(refused.is_empty(), "a safe root is refused: {refused:?}");
}

#[test]
fn the_install_preview_refuses_termihubs_own_plugins_folder() {
    let fake = FakeHome::new();
    let plugins_root = fake.tmp.path().join("config").join("plugins");
    std::fs::create_dir_all(&plugins_root).unwrap();
    let manifest = manifest_with_roots(&[plugins_root.join("other-plugin")]);

    let refused = super::refused_filesystem_paths(
        &manifest,
        &plugins_root,
        Some(&fake.home()),
        &ProtectedLocations::new(Some(&fake.home()), None),
    );

    assert_eq!(refused.len(), 1, "{refused:?}");
    assert!(refused[0].reason.contains("plugins folder"));
}
