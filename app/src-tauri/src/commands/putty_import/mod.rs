//! Import saved sessions from PuTTY (#6583).
//!
//! PuTTY keeps its saved sessions and accepted SSH host keys in the Windows
//! registry. This importer reads them from there (Windows only, see
//! [`registry`]) or from a `.reg` export of that key (every OS, see
//! [`reg_file`]), maps each session onto a termiHub connection type and returns
//! a **preview**. Like the MobaXterm importer
//! ([`mobaxterm_import`](super::mobaxterm_import)) it never creates connections
//! itself: the frontend shows the preview in the same dialog components, lets
//! the user choose, and persists the chosen sessions through the normal
//! folder/connection commands. The preview rows and host-key entries reuse the
//! MobaXterm importer's types, and the host-key cache — the same format
//! MobaXterm copied from PuTTY — goes through the same strict conversion and
//! trust classification.
//!
//! - `source` — the session/host-key model both readers fill, and PuTTY's
//!   `%XX` session-name escaping.
//! - `reg_file` — the `.reg` export parser.
//! - `registry` — the Windows registry reader.
//! - `mapping` — session → termiHub connection settings, skip reasons.
//!
//! Passwords are never imported: PuTTY stores none for sessions, and the
//! proxy password it can store is never read.

mod mapping;
mod reg_file;
mod registry;
mod source;

#[cfg(test)]
mod fixture_tests;
#[cfg(test)]
mod reg_file_tests;
#[cfg(test)]
mod tests;

use std::path::Path;
use std::sync::Arc;

use serde::Serialize;
use tauri::State;

use super::import_local_paths::{annotate_missing_local, SystemProbe};
use super::mobaxterm_import::trusted_hosts::{
    host_key_entries_from_raw, import_host_keys_from_raw, StoreTrust, TrustCheck,
};
use super::mobaxterm_import::{
    HostKeyImportResult, HostKeySelection, MobaxtermHostKey, MobaxtermSession,
};
use crate::session::ssh_host_key_verifier::SshHostKeyVerifier;
use crate::utils::errors::TerminalError;

use mapping::{map_session, Outcome};
use source::{PuttySource, PUTTY_KEY};

/// Refuse files larger than this: a `.reg` export of PuTTY's key is tens of
/// kilobytes, so anything this big is not one.
const MAX_REG_BYTES: u64 = 16 * 1024 * 1024;

/// What the preview shows as the source when reading this computer's registry.
const REGISTRY_LABEL: &str = "HKEY_CURRENT_USER";

/// Error for a registry read off Windows or without any PuTTY settings.
const NO_REGISTRY: &str =
    "No saved PuTTY sessions were found on this computer. Choose a .reg export instead.";

/// The parsed PuTTY sessions and host keys, ready for preview.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct PuttyImportPreview {
    /// The `.reg` file that was read, or PuTTY's registry key when the
    /// sessions were read from this computer.
    pub source: String,
    /// Whether the sessions came from this computer's registry.
    pub from_registry: bool,
    /// Every saved session, importable and skipped, in source order. PuTTY has
    /// no folders, so `folderPath` is always empty.
    pub sessions: Vec<MobaxtermSession>,
    /// Every `SshHostKeys` entry, importable and skipped, in source order.
    pub host_keys: Vec<MobaxtermHostKey>,
}

/// Build the preview from parsed PuTTY data, classifying host keys with `trust`.
pub fn preview_source(
    source: &PuttySource,
    label: &str,
    from_registry: bool,
    trust: &dyn TrustCheck,
) -> PuttyImportPreview {
    let sessions = source
        .sessions
        .iter()
        .enumerate()
        .map(|(i, raw)| {
            let mapped = map_session(raw, &source.sessions);
            let (connection_type, settings, skip_reason) = match mapped.outcome {
                Outcome::Import {
                    connection_type,
                    settings,
                } => (Some(connection_type.to_string()), Some(settings), None),
                Outcome::Skip(reason) => (None, None, Some(reason)),
            };
            MobaxtermSession {
                key: format!("putty-{i}"),
                name: if raw.name.is_empty() {
                    format!("{} session", mapped.session_type)
                } else {
                    raw.name.clone()
                },
                folder_path: Vec::new(),
                session_type: mapped.session_type,
                target: mapped.target,
                connection_type,
                settings,
                skip_reason,
                terminal_options: None,
                notes: mapped.notes,
                missing_local: Vec::new(),
            }
        })
        .collect();
    PuttyImportPreview {
        source: label.to_string(),
        from_registry,
        sessions,
        host_keys: host_key_entries_from_raw(&source.host_keys, trust),
    }
}

/// Read and parse the `.reg` export at `path`, refusing non-files and
/// oversized files.
fn read_reg_file(path: &Path) -> Result<PuttySource, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("read {}: {e}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("{} is not a file", path.display()));
    }
    if meta.len() > MAX_REG_BYTES {
        return Err(format!(
            "{} is too large to be a PuTTY registry export",
            path.display()
        ));
    }
    let bytes = std::fs::read(path).map_err(|e| format!("read {}: {e}", path.display()))?;
    reg_file::parse_reg(&reg_file::decode(&bytes))
}

/// Read PuTTY's data from `path` (a `.reg` export) or, without a path, from
/// this computer's registry. Returns the data and the label for the preview.
fn read_source(path: Option<&str>) -> Result<(PuttySource, String), String> {
    match path {
        Some(path) => Ok((read_reg_file(Path::new(path))?, path.to_string())),
        None => registry::read_registry()
            .map(|source| (source, format!(r"{REGISTRY_LABEL}\{PUTTY_KEY}")))
            .ok_or_else(|| NO_REGISTRY.to_string()),
    }
}

/// The number of saved PuTTY sessions on this computer (#6583), for the
/// "Found N PuTTY sessions" hint. Always 0 off Windows; never fails.
#[tauri::command]
pub fn discover_putty_sessions() -> Result<u32, TerminalError> {
    let count = registry::read_registry().map_or(0, |s| s.sessions.len());
    Ok(u32::try_from(count).unwrap_or(u32::MAX))
}

/// Preview PuTTY's saved sessions and host keys: from the `.reg` export at
/// `path`, or from this computer's registry when `path` is absent. Host keys
/// are classified against termiHub's SSH trust store and `~/.ssh/known_hosts`;
/// nothing is trusted until [`import_putty_host_keys`] is called.
#[tauri::command]
pub fn preview_putty_import(
    path: Option<String>,
    verifier: State<'_, Arc<SshHostKeyVerifier>>,
) -> Result<PuttyImportPreview, TerminalError> {
    let (source, label) = read_source(path.as_deref()).map_err(TerminalError::InvalidParams)?;
    let trust = StoreTrust::new(verifier.trust_store());
    let mut preview = preview_source(&source, &label, path.is_none(), &trust);
    // Sessions from a .reg export come from another computer (#7196).
    annotate_missing_local(&mut preview.sessions, &SystemProbe::default());
    Ok(preview)
}

/// Trust the PuTTY host keys the user opted in to (#6583), from the same source
/// as the preview. The source is re-read and every selected entry re-validated
/// and re-classified, exactly as for MobaXterm: only a key that is still valid,
/// still has the fingerprint the user saw, and conflicts with nothing trusted
/// is added.
#[tauri::command]
pub fn import_putty_host_keys(
    path: Option<String>,
    selections: Vec<HostKeySelection>,
    verifier: State<'_, Arc<SshHostKeyVerifier>>,
) -> Result<HostKeyImportResult, TerminalError> {
    let (source, _) = read_source(path.as_deref()).map_err(TerminalError::InvalidParams)?;
    let store = verifier.trust_store();
    Ok(import_host_keys_from_raw(
        source.host_keys,
        &selections,
        store,
        &StoreTrust::new(store),
    ))
}
