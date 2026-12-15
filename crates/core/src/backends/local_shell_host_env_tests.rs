//! A local shell started from the AppImage gets the host's environment, not
//! the image's (#7305). The image's environment is synthetic: the test never
//! changes this process's own.

use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::path::Path;

use super::pty_command;
use crate::session::shell::ShellCommand;
use crate::util::host_env::HostEnv;

const APPDIR: &str = "/tmp/.mount_termiHabc123";

fn shell(env: &[(&str, &str)]) -> ShellCommand {
    ShellCommand {
        program: "/bin/sh".to_string(),
        args: vec!["-l".to_string()],
        env: env
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect::<HashMap<_, _>>(),
        cwd: None,
        cols: 80,
        rows: 24,
    }
}

/// The host environment of an AppImage whose `AppRun` put the image first in
/// `PATH`, and which (for the test) also claims `HOME` and `TERM`: two
/// variables this test process really has or sets.
fn appimage_host() -> HostEnv {
    let d = APPDIR;
    let vars = [
        ("APPDIR", d.to_string()),
        ("PATH", format!("{d}/usr/bin/:/usr/local/bin:/usr/bin")),
        ("PYTHONHOME", format!("{d}/usr/")),
        ("HOME", format!("{d}/home")),
        ("TERM", format!("{d}/term")),
    ]
    .map(|(k, v)| (OsString::from(k), OsString::from(v)));
    HostEnv::from_vars(vars, Path::new(&format!("{d}/usr/bin/termihub")))
}

#[test]
fn the_shell_gets_the_cleaned_path_and_loses_the_images_variables() {
    let cmd = pty_command(&shell(&[]), &appimage_host());
    assert_eq!(
        cmd.get_env("PATH"),
        Some(OsStr::new("/usr/local/bin:/usr/bin"))
    );
    assert_eq!(cmd.get_env("PYTHONHOME"), None);
    // Inherited from this test process, removed because the image set it.
    assert_eq!(cmd.get_env("HOME"), None);
}

#[test]
fn outside_an_appimage_the_shell_inherits_everything() {
    let cmd = pty_command(&shell(&[]), &HostEnv::default());
    assert_eq!(
        cmd.get_env("PATH").map(OsStr::to_os_string),
        std::env::var_os("PATH")
    );
    assert_eq!(
        cmd.get_env("HOME").map(OsStr::to_os_string),
        std::env::var_os("HOME")
    );
}

#[test]
fn the_sessions_own_variables_win_over_the_host_environment() {
    let cmd = pty_command(
        &shell(&[("TERM", "xterm-256color"), ("PYTHONHOME", "/opt/py")]),
        &appimage_host(),
    );
    assert_eq!(cmd.get_env("TERM"), Some(OsStr::new("xterm-256color")));
    assert_eq!(cmd.get_env("PYTHONHOME"), Some(OsStr::new("/opt/py")));
}
