//! The SSH key details that travel with the trusted-host-keys section (#6976).
//!
//! `ssh_known_hosts.meta.json` (#6968) holds each remembered key's type and
//! the date it was trusted. The details are display-only — trust never depends
//! on them — so they ride along **best-effort** in the `sshKnownHosts`
//! section's [`BackupSection::details`]:
//!
//! - A missing, unreadable or invalid details file never fails a backup: the
//!   section is written without details.
//! - A backup without details (made before this change, or by a machine that
//!   had none) restores exactly as before; a restored key simply shows no type
//!   or date until it is trusted again.
//! - Unusable details in a backup never fail a restore: they are ignored.
//! - A restore only keeps details of keys the restored trust store holds, so
//!   the details can never add, drop or change a trusted key.
//!
//! The details file is staged and swapped in with the trust store
//! ([`super::pending`]), so both change together or not at all.

use std::collections::BTreeMap;
use std::path::Path;

use serde_json::Value;
use tracing::warn;
use zeroize::Zeroizing;

use super::{BackupSection, RestoreMode};
use crate::session::ssh_trust_store::{load_meta, KeyDetails, KeyMeta, META_FILE_NAME};

/// The section whose store has a details file.
pub const SECTION_ID: &str = "sshKnownHosts";

/// The details file name inside the config directory.
pub const FILE_NAME: &str = META_FILE_NAME;

/// Upper bound on a key type or timestamp kept from a backup.
const MAX_DETAIL_LEN: usize = 256;

/// Whether `file` is the details file (a file a staged restore may write).
pub fn is_details_file(file: &str) -> bool {
    file == FILE_NAME
}

/// The details to back up with section `section_id`, or `None` when it has no
/// details file or the file is missing, unreadable or empty. Never fails.
pub(super) fn read(section_id: &str, config_dir: &Path) -> Option<Value> {
    if section_id != SECTION_ID {
        return None;
    }
    let meta = load_meta(&config_dir.join(FILE_NAME));
    if meta.is_empty() {
        return None;
    }
    serde_json::to_value(meta)
        .map_err(|e| warn!(error = %e, "could not back up the SSH key details"))
        .ok()
}

/// A backup's details, or empty when it has none or they are unusable.
fn backup_details(section: &BackupSection) -> KeyMeta {
    let Some(details) = &section.details else {
        return KeyMeta::new();
    };
    serde_json::from_value(details.clone()).unwrap_or_else(|e| {
        warn!(error = %e, "ignoring unreadable SSH key details in the backup");
        KeyMeta::new()
    })
}

/// Drop a field that is too long to be a real key type or timestamp.
fn sanitize(details: &KeyDetails) -> KeyDetails {
    let keep = |field: &Option<String>| {
        field
            .as_ref()
            .filter(|v| !v.is_empty() && v.len() <= MAX_DETAIL_LEN)
            .cloned()
    };
    KeyDetails {
        key_type: keep(&details.key_type),
        added_at: keep(&details.added_at),
    }
}

/// The details file to stage with the restored trust store whose final
/// content is `final_trust` (the staged `ssh_known_hosts.json` text).
///
/// Each restored key takes its details from the backup or from this machine:
/// a Replace prefers the backup's, a Merge (which always keeps this machine's
/// keys) prefers this machine's. Details of keys the restored store does not
/// trust are dropped. `None` when there is nothing to write (no details and no
/// details file here) or the trust text cannot be read — never an error.
pub(super) fn prepare(
    section: &BackupSection,
    final_trust: &str,
    mode: RestoreMode,
    config_dir: &Path,
) -> Option<Zeroizing<String>> {
    let trust: BTreeMap<String, Vec<String>> = match serde_json::from_str(final_trust) {
        Ok(trust) => trust,
        Err(e) => {
            warn!(error = %e, "not restoring SSH key details: unexpected trust store shape");
            return None;
        }
    };
    let path = config_dir.join(FILE_NAME);
    let here = load_meta(&path);
    let backup = backup_details(section);
    let (first, second) = match mode {
        RestoreMode::Replace => (&backup, &here),
        RestoreMode::Merge => (&here, &backup),
    };
    let mut out = KeyMeta::new();
    for (host, fingerprints) in &trust {
        for fp in fingerprints {
            let found = [first, second]
                .into_iter()
                .filter_map(|meta| meta.get(host).and_then(|keys| keys.get(fp)))
                .map(sanitize)
                .find(|d| d.key_type.is_some() || d.added_at.is_some());
            if let Some(details) = found {
                out.entry(host.clone())
                    .or_default()
                    .insert(fp.clone(), details);
            }
        }
    }
    if out.is_empty() && !path.exists() {
        return None;
    }
    match serde_json::to_string_pretty(&out) {
        Ok(text) => Some(Zeroizing::new(text)),
        Err(e) => {
            warn!(error = %e, "not restoring SSH key details");
            None
        }
    }
}
