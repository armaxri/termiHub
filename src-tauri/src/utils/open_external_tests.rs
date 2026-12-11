//! Links are opened with the host's environment from an AppImage (#7347).

use std::ffi::OsString;
use std::path::Path;

use super::*;

/// The environment Tauri's `AppRun` and GTK hook give the app, with the
/// executable inside the mounted image.
fn appimage_env() -> (Vec<(OsString, OsString)>, &'static str) {
    let appdir = "/tmp/.mount_termiHabc123";
    let vars = [
        ("APPDIR", appdir.to_string()),
        ("APPIMAGE", "/home/me/Apps/termiHub.AppImage".to_string()),
        ("LD_LIBRARY_PATH", format!("{appdir}/usr/lib")),
        ("GIO_MODULE_DIR", format!("{appdir}/usr/lib/gio/modules")),
        ("GTK_THEME", "Adwaita".to_string()),
        ("XDG_DATA_DIRS", format!("{appdir}/usr/share:/usr/share")),
        ("HOME", "/home/me".to_string()),
    ]
    .into_iter()
    .map(|(name, value)| (OsString::from(name), OsString::from(value)))
    .collect();
    (vars, "/tmp/.mount_termiHabc123/usr/bin/termihub")
}

#[test]
fn http_https_and_mailto_links_are_accepted() {
    for url in [
        "https://github.com/armaxri/termiHub",
        "http://127.0.0.1:8080/index.html?a=1&b=two#top",
        "mailto:someone@example.com?subject=termiHub",
    ] {
        assert_eq!(
            validate_external_url(url).ok().as_deref(),
            Some(url),
            "{url}"
        );
    }
}

#[test]
fn the_link_is_handed_on_as_parsed() {
    assert_eq!(
        validate_external_url("  HTTPS://Example.com  ")
            .ok()
            .as_deref(),
        Some("https://example.com/")
    );
}

#[test]
fn every_other_scheme_is_refused_before_a_launcher_sees_it() {
    for url in [
        "file:///etc/passwd",
        "javascript:alert(1)",
        "vscode://settings",
        "smb://server/share",
        "data:text/html,<script>alert(1)</script>",
        "ms-msdt:/id PCWDiagnostic",
    ] {
        assert!(
            matches!(
                validate_external_url(url),
                Err(TerminalError::InvalidParams(_))
            ),
            "{url}"
        );
    }
}

#[test]
fn a_string_that_is_no_absolute_url_is_refused() {
    for url in ["", "   ", "example.com", "/usr/bin/xterm", "-h", "--help"] {
        assert!(
            matches!(
                validate_external_url(url),
                Err(TerminalError::InvalidParams(_))
            ),
            "{url:?}"
        );
    }
}

/// AppImages exist only on Linux; `HostEnv` recognises one only on Unix
/// (`own_appdir` is `None` on Windows), like core's own tests.
#[cfg(unix)]
#[test]
fn from_an_appimage_the_launchers_get_the_host_environment() {
    use std::ffi::OsStr;

    let (vars, exe) = appimage_env();
    let host = HostEnv::from_vars(vars, Path::new(exe));
    assert!(!host.is_unchanged());

    let url = "https://github.com/armaxri/termiHub";
    let commands = url_open_commands(url, &host);
    assert!(!commands.is_empty());
    for command in &commands {
        let told: Vec<_> = command.get_envs().collect();
        // The image's library and GIO paths are gone …
        for removed in ["LD_LIBRARY_PATH", "GIO_MODULE_DIR", "GTK_THEME", "APPDIR"] {
            assert!(
                told.contains(&(OsStr::new(removed), None)),
                "{removed} still reaches {command:?}"
            );
        }
        // … a list keeps the host's entries …
        assert!(
            told.contains(&(OsStr::new("XDG_DATA_DIRS"), Some(OsStr::new("/usr/share")))),
            "{command:?}"
        );
        // … what the image never touched is left alone, and the link is passed.
        assert!(!told.iter().any(|(name, _)| *name == OsStr::new("HOME")));
        assert!(command.get_args().any(|arg| arg == url), "{command:?}");
    }
}

#[test]
fn an_install_that_is_no_appimage_changes_nothing() {
    let url = "https://github.com/armaxri/termiHub";
    // A `.deb` install started from a shell that carries another AppImage's
    // variables: the executable is not inside `$APPDIR`.
    let (vars, _) = appimage_env();
    let host = HostEnv::from_vars(vars, Path::new("/usr/bin/termihub"));
    assert!(host.is_unchanged());

    let plain = open::commands(url);
    let ours = url_open_commands(url, &host);
    assert_eq!(ours.len(), plain.len());
    for (ours, plain) in ours.iter().zip(&plain) {
        // Exactly the `open` crate's own environment (none on Unix; on
        // Windows its `powershell.exe` launcher carries `OPEN_RS_TARGET`).
        assert_eq!(
            ours.get_envs().collect::<Vec<_>>(),
            plain.get_envs().collect::<Vec<_>>(),
            "{ours:?}"
        );
        assert_eq!(ours.get_program(), plain.get_program());
        assert_eq!(
            ours.get_args().collect::<Vec<_>>(),
            plain.get_args().collect::<Vec<_>>()
        );
    }
}

/// Off Unix no AppImage runs: even the image's own variables and an
/// executable inside `$APPDIR` leave the launchers untouched.
#[cfg(not(unix))]
#[test]
fn off_unix_an_appimage_environment_changes_nothing() {
    let (vars, exe) = appimage_env();
    let host = HostEnv::from_vars(vars, Path::new(exe));
    assert!(host.is_unchanged());

    let url = "https://github.com/armaxri/termiHub";
    let plain = open::commands(url);
    let ours = url_open_commands(url, &host);
    assert_eq!(ours.len(), plain.len());
    for (ours, plain) in ours.iter().zip(&plain) {
        assert_eq!(
            ours.get_envs().collect::<Vec<_>>(),
            plain.get_envs().collect::<Vec<_>>(),
            "{ours:?}"
        );
    }
}

#[test]
fn the_first_launcher_that_starts_wins() {
    let missing = || Command::new("termihub-test-no-such-launcher-7347");
    #[cfg(unix)]
    let works = || {
        let mut c = Command::new("sh");
        c.args(["-c", "exit 0"]);
        c
    };
    #[cfg(windows)]
    let works = || {
        let mut c = Command::new("cmd");
        c.args(["/C", "exit 0"]);
        c
    };

    assert!(spawn_first(vec![missing(), works()]).is_ok());
    assert!(spawn_first(vec![works(), missing()]).is_ok());
}

#[test]
fn no_launcher_at_all_is_an_error_not_a_silent_success() {
    let missing = || Command::new("termihub-test-no-such-launcher-7347");
    let err = spawn_first(vec![missing(), missing()]).unwrap_err();
    assert_eq!(err.kind(), std::io::ErrorKind::NotFound);
    assert_eq!(
        spawn_first(Vec::new()).unwrap_err().kind(),
        std::io::ErrorKind::NotFound
    );
}
