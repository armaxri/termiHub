//! Local files and devices that imported sessions refer to (#7196).
//!
//! Sessions imported from another computer (a PuTTY `.reg` export, a MobaXterm
//! `.mxtsessions` file) keep that computer's key files, serial ports and start
//! folders. [`annotate_missing_local`] checks each of them on this computer and
//! records the ones that are not here on the preview row, so the preview can
//! warn before the import instead of every session failing on its first
//! connect. [`locate_import_key_files`] backs the preview's "Look for them in…"
//! fix: it finds files with the same names in a folder the user picked.
//!
//! Only existence is checked: no key file is ever opened or read.

use std::cell::OnceCell;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

use super::mobaxterm_import::MobaxtermSession;
use crate::utils::errors::TerminalError;

/// A key file, serial port or start folder an imported session refers to that
/// is not on this computer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct MissingLocalPath {
    /// `"keyFile"`, `"serialPort"` or `"startFolder"`.
    pub kind: String,
    /// JSON pointer of the setting in the session's `settings`
    /// (`/keyPath`, `/proxyJump/0/keyPath`, `/sshKeyPath`, `/port`,
    /// `/startingDirectory`).
    pub setting: String,
    /// The value as imported.
    pub path: String,
}

/// A key file found by name in the folder the user picked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct LocatedKeyFile {
    /// The key path as imported.
    pub original: String,
    /// The file of the same name in the picked folder.
    pub found: String,
}

/// What exists on this computer. A trait so tests need no real devices.
pub trait LocalProbe {
    /// Whether `path` is an existing file.
    fn is_file(&self, path: &Path) -> bool;
    /// Whether `path` is an existing directory.
    fn is_dir(&self, path: &Path) -> bool;
    /// Whether the serial port `port` is present.
    fn serial_port_present(&self, port: &str) -> bool;
}

/// The real file system and serial port list. The port list is enumerated
/// only when a session actually uses a serial port, and only once.
#[derive(Default)]
pub struct SystemProbe {
    ports: OnceCell<Vec<String>>,
}

impl LocalProbe for SystemProbe {
    fn is_file(&self, path: &Path) -> bool {
        path.is_file()
    }

    fn is_dir(&self, path: &Path) -> bool {
        path.is_dir()
    }

    fn serial_port_present(&self, port: &str) -> bool {
        let ports = self
            .ports
            .get_or_init(termihub_core::session::serial::list_serial_ports);
        port_in_list(port, ports) || (port.starts_with('/') && Path::new(port).exists())
    }
}

/// Whether `port` is in `ports`. Windows port names are case-insensitive.
pub fn port_in_list(port: &str, ports: &[String]) -> bool {
    ports
        .iter()
        .any(|p| p == port || (cfg!(windows) && p.eq_ignore_ascii_case(port)))
}

/// Expand a leading `~` like the connection backends do before using a path.
fn local_path(raw: &str) -> PathBuf {
    PathBuf::from(termihub_core::config::expand_tilde_only(raw))
}

/// The non-empty string at `pointer` in `settings`.
fn string_at<'a>(settings: &'a Value, pointer: &str) -> Option<&'a str> {
    settings
        .pointer(pointer)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

/// Every key-file setting of one session, as JSON pointers.
fn key_pointers(settings: &Value) -> Vec<String> {
    let mut pointers = vec!["/keyPath".to_string(), "/sshKeyPath".to_string()];
    if let Some(hops) = settings.get("proxyJump").and_then(Value::as_array) {
        pointers.extend((0..hops.len()).map(|i| format!("/proxyJump/{i}/keyPath")));
    }
    pointers
}

/// The local files and devices `session` refers to that `probe` cannot find.
pub fn missing_local(session: &MobaxtermSession, probe: &dyn LocalProbe) -> Vec<MissingLocalPath> {
    let Some(settings) = session.settings.as_ref() else {
        return Vec::new();
    };
    let mut missing = Vec::new();
    let mut push = |kind: &str, setting: String, path: &str| {
        missing.push(MissingLocalPath {
            kind: kind.to_string(),
            setting,
            path: path.to_string(),
        });
    };
    for pointer in key_pointers(settings) {
        if let Some(path) = string_at(settings, &pointer) {
            if !probe.is_file(&local_path(path)) {
                push("keyFile", pointer, path);
            }
        }
    }
    match session.connection_type.as_deref() {
        Some("serial") => {
            if let Some(port) = string_at(settings, "/port") {
                if !probe.serial_port_present(port) {
                    push("serialPort", "/port".to_string(), port);
                }
            }
        }
        Some("local") => {
            if let Some(dir) = string_at(settings, "/startingDirectory") {
                if !probe.is_dir(&local_path(dir)) {
                    push("startFolder", "/startingDirectory".to_string(), dir);
                }
            }
        }
        _ => {}
    }
    missing
}

/// Record on every importable preview row the local files and devices it
/// refers to that are not on this computer. Skipped rows have no settings,
/// so nothing is recorded for them.
pub fn annotate_missing_local(sessions: &mut [MobaxtermSession], probe: &dyn LocalProbe) {
    for session in sessions.iter_mut() {
        session.missing_local = missing_local(session, probe);
    }
}

/// The file name of a path from any OS: `C:\keys\id.ppk` and `/home/me/id`
/// both work, whichever OS this runs on.
pub fn file_name_of(path: &str) -> Option<&str> {
    path.rsplit(['/', '\\'])
        .next()
        .map(str::trim)
        .filter(|name| !name.is_empty() && *name != "." && *name != "..")
}

/// For each of `paths`, the file with the same name in `folder`, where one
/// exists. Paths without such a file are left out.
pub fn locate_in_folder(
    folder: &Path,
    paths: &[String],
    probe: &dyn LocalProbe,
) -> Vec<LocatedKeyFile> {
    let mut located = Vec::new();
    for original in paths {
        let Some(name) = file_name_of(original) else {
            continue;
        };
        let candidate = folder.join(name);
        if probe.is_file(&candidate)
            && !located
                .iter()
                .any(|l: &LocatedKeyFile| &l.original == original)
        {
            located.push(LocatedKeyFile {
                original: original.clone(),
                found: candidate.to_string_lossy().into_owned(),
            });
        }
    }
    located
}

/// Find the key files `paths` by file name in `folder`, which the user picked
/// for the import preview's "Look for them in…" (#7196). Only checks that a
/// file of that name exists; nothing is read.
#[tauri::command]
pub fn locate_import_key_files(
    folder: String,
    paths: Vec<String>,
) -> Result<Vec<LocatedKeyFile>, TerminalError> {
    let folder = PathBuf::from(folder);
    if !folder.is_dir() {
        return Err(TerminalError::InvalidParams(format!(
            "{} is not a folder",
            folder.display()
        )));
    }
    Ok(locate_in_folder(&folder, &paths, &SystemProbe::default()))
}

#[cfg(test)]
#[path = "import_local_paths_tests.rs"]
mod tests;
