//! Open an external link in the desktop's browser or mail program (#7347).
//!
//! The webview used to call the opener plugin's `openUrl` itself. The plugin
//! starts the desktop's launcher (`xdg-open`, `gio open`, …) with the app's
//! environment, and from an AppImage that is the image's private
//! `LD_LIBRARY_PATH`, `GTK_*`, `GIO_MODULE_DIR` and `XDG_DATA_DIRS`: the
//! browser and everything it starts inherited them. Every other program the
//! backend starts already gets the host's environment (#7305,
//! `termihub_core::util::host_env`); links were the one path left.
//!
//! All links now go through the `open_external_url` command
//! (`crate::commands::open_external`):
//!
//! - [`validate_external_url`] accepts only `http:`, `https:` and `mailto:`
//!   — the allowlist the webview's `safeOpenExternal` applies and the removed
//!   `opener:allow-open-url` capability carried. It is checked again here, so
//!   a compromised webview cannot hand the launcher a `file:` URL or a custom
//!   protocol handler.
//! - From an AppImage the launchers of the `open` crate are started with the
//!   [`HostEnv`] applied ([`url_open_commands`], [`open_with_host_env`]); the
//!   crate leaves that to its caller.
//! - Every other install opens the link through the opener plugin, exactly
//!   as before.

use std::ffi::OsStr;
use std::process::{Command, Stdio};

use termihub_core::util::host_env::HostEnv;

use crate::utils::errors::TerminalError;

/// The URL schemes a link may have. Mirrors `ALLOWED_PROTOCOLS` in
/// `app/src/utils/safeOpenExternal.ts`.
pub const ALLOWED_SCHEMES: &[&str] = &["http", "https", "mailto"];

/// Check that `url` is an absolute URL with an allowed scheme and return it
/// as parsed (normalized), ready for the launcher.
///
/// Anything else — `file:`, `javascript:`, a custom protocol handler, a
/// relative or malformed string — is refused before a launcher sees it.
pub fn validate_external_url(url: &str) -> Result<String, TerminalError> {
    let parsed = tauri::Url::parse(url.trim()).map_err(|e| {
        TerminalError::InvalidParams(format!("not a link that can be opened: {url} ({e})"))
    })?;
    if !ALLOWED_SCHEMES.contains(&parsed.scheme()) {
        return Err(TerminalError::InvalidParams(format!(
            "only http, https and mailto links can be opened, not {}:",
            parsed.scheme()
        )));
    }
    Ok(parsed.into())
}

/// The desktop's launchers for `target`, in the order to try them, each with
/// the host's environment (`host`). With an empty `host` they are the `open`
/// crate's own commands, unchanged.
pub fn url_open_commands(target: impl AsRef<OsStr>, host: &HostEnv) -> Vec<Command> {
    let mut commands = open::commands(target);
    for command in &mut commands {
        host.apply(command);
    }
    commands
}

/// Start the first of `commands` that starts, detached from this process's
/// standard streams. The launcher is reaped on a thread of its own: it may
/// outlive this call.
pub fn spawn_first(commands: Vec<Command>) -> std::io::Result<()> {
    let mut last_error = std::io::Error::new(
        std::io::ErrorKind::NotFound,
        "no program to open it with was found",
    );
    for mut command in commands {
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        match command.spawn() {
            Ok(mut child) => {
                std::thread::spawn(move || {
                    let _ = child.wait();
                });
                return Ok(());
            }
            Err(e) => last_error = e,
        }
    }
    Err(last_error)
}

/// Open the validated `url` with the host's environment: the first launcher
/// that starts wins. Used instead of the opener plugin when the app runs as
/// an AppImage.
pub fn open_with_host_env(url: &str, host: &HostEnv) -> std::io::Result<()> {
    spawn_first(url_open_commands(url, host))
}

#[cfg(test)]
#[path = "open_external_tests.rs"]
mod tests;
