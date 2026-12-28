//! The display details that travel with the trust-store sections (#6976,
//! #8656).
//!
//! `ssh_known_hosts.meta.json` (#6968) holds each remembered SSH key's type and
//! the date it was trusted; `rdp_known_hosts.meta.json` (#8656) holds each
//! remembered RDP certificate's subject and the date it was trusted. The
//! details are display-only — trust never depends on them — so they ride along
//! **best-effort** in their section's [`BackupSection::details`]:
//!
//! - A missing, unreadable or invalid details file never fails a backup: the
//!   section is written without details.
//! - A backup without details (made before this change, or by a machine that
//!   had none) restores exactly as before; a restored key simply shows no
//!   details until it is trusted again.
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

/// A section whose store has a details file beside it.
struct DetailsSpec {
    /// The backup section id.
    section_id: &'static str,
    /// The details file name inside the config directory.
    file_name: &'static str,
    /// The detail fields kept for each key; any other field is dropped.
    fields: &'static [&'static str],
}

/// Every section with a details file.
const SPECS: &[DetailsSpec] = &[
    DetailsSpec {
        section_id: "sshKnownHosts",
        file_name: crate::session::ssh_trust_store::META_FILE_NAME,
        fields: &["key_type", "added_at"],
    },
    DetailsSpec {
        section_id: "rdpKnownHosts",
        file_name: crate::session::rdp_trust_store::META_FILE_NAME,
        fields: &["subject", "added_at"],
    },
];

/// Upper bound on a detail value (key type, subject, timestamp) kept.
const MAX_DETAIL_LEN: usize = 1024;

/// `host:port` → fingerprint → field → value.
type Details = BTreeMap<String, BTreeMap<String, BTreeMap<String, String>>>;

fn spec_for(section_id: &str) -> Option<&'static DetailsSpec> {
    SPECS.iter().find(|s| s.section_id == section_id)
}

/// The details file kept beside the store of section `section_id`, if any.
pub fn details_file_for(section_id: &str) -> Option<&'static str> {
    spec_for(section_id).map(|s| s.file_name)
}

/// Whether `file` is a details file (a file a staged restore may write).
pub fn is_details_file(file: &str) -> bool {
    SPECS.iter().any(|s| s.file_name == file)
}

/// The usable details in `doc`: only the spec's fields, as non-empty strings
/// of a sane length. Anything else is dropped, never an error.
fn sanitize(doc: &Value, spec: &DetailsSpec) -> Details {
    let mut out = Details::new();
    let Some(hosts) = doc.as_object() else {
        return out;
    };
    for (host, keys) in hosts {
        let Some(keys) = keys.as_object() else {
            continue;
        };
        for (fp, fields) in keys {
            let Some(fields) = fields.as_object() else {
                continue;
            };
            let kept: BTreeMap<String, String> = spec
                .fields
                .iter()
                .filter_map(|&name| {
                    let value = fields.get(name)?.as_str()?;
                    (!value.is_empty() && value.len() <= MAX_DETAIL_LEN)
                        .then(|| (name.to_string(), value.to_string()))
                })
                .collect();
            if !kept.is_empty() {
                out.entry(host.clone())
                    .or_default()
                    .insert(fp.clone(), kept);
            }
        }
    }
    out
}

/// The details file of `spec` on this machine, or empty when it is missing or
/// unreadable. Never fails.
fn load(spec: &DetailsSpec, config_dir: &Path) -> Details {
    let path = config_dir.join(spec.file_name);
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Details::new(),
        Err(e) => {
            warn!(path = %path.display(), error = %e, "cannot read trusted key details");
            return Details::new();
        }
    };
    match serde_json::from_slice::<Value>(&bytes) {
        Ok(doc) => sanitize(&doc, spec),
        Err(e) => {
            warn!(path = %path.display(), error = %e, "ignoring unreadable trusted key details");
            Details::new()
        }
    }
}

/// The details to back up with section `section_id`, or `None` when it has no
/// details file or the file is missing, unreadable or empty. Never fails.
pub(super) fn read(section_id: &str, config_dir: &Path) -> Option<Value> {
    let spec = spec_for(section_id)?;
    let details = load(spec, config_dir);
    if details.is_empty() {
        return None;
    }
    serde_json::to_value(details)
        .map_err(|e| warn!(error = %e, "could not back up the trusted key details"))
        .ok()
}

/// The details file to stage with the restored trust store of `section`,
/// whose final content is `final_trust` (the staged trust file's text), as
/// `(file name, content)`.
///
/// Each restored key takes its details from the backup or from this machine:
/// a Replace prefers the backup's, a Merge (which always keeps this machine's
/// keys) prefers this machine's. Details of keys the restored store does not
/// trust are dropped. `None` when the section has no details file, there is
/// nothing to write (no details and no details file here) or the trust text
/// cannot be read — never an error.
pub(super) fn prepare(
    section: &BackupSection,
    final_trust: &str,
    mode: RestoreMode,
    config_dir: &Path,
) -> Option<(&'static str, Zeroizing<String>)> {
    let spec = spec_for(&section.id)?;
    let trust: BTreeMap<String, Vec<String>> = match serde_json::from_str(final_trust) {
        Ok(trust) => trust,
        Err(e) => {
            warn!(error = %e, "not restoring trusted key details: unexpected trust store shape");
            return None;
        }
    };
    let here = load(spec, config_dir);
    let backup = section
        .details
        .as_ref()
        .map(|d| sanitize(d, spec))
        .unwrap_or_default();
    let (first, second) = match mode {
        RestoreMode::Replace => (&backup, &here),
        RestoreMode::Merge => (&here, &backup),
    };
    let mut out = Details::new();
    for (host, fingerprints) in &trust {
        for fp in fingerprints {
            let found = [first, second]
                .into_iter()
                .find_map(|details| details.get(host).and_then(|keys| keys.get(fp)));
            if let Some(details) = found {
                out.entry(host.clone())
                    .or_default()
                    .insert(fp.clone(), details.clone());
            }
        }
    }
    if out.is_empty() && !config_dir.join(spec.file_name).exists() {
        return None;
    }
    match serde_json::to_string_pretty(&out) {
        Ok(text) => Some((spec.file_name, Zeroizing::new(text))),
        Err(e) => {
            warn!(error = %e, "not restoring trusted key details");
            None
        }
    }
}
