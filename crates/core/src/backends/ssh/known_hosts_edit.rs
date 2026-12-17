//! Removing a stale host key from the user's `known_hosts` file (#7819).
//!
//! When a server's key changed and the old one is recorded in
//! `~/.ssh/known_hosts`, termiHub may remove that entry — only after the user
//! confirmed it, naming the host, the old and the new fingerprint and the file.
//! It works like `ssh-keygen -R`, with stricter limits:
//!
//! - only lines whose host field names the host **exactly** count: a plain
//!   `host` (port 22) or `[host]:port`, or a hashed `|1|salt|hash` form of that
//!   name. A line that covers the host only through a wildcard pattern is left
//!   alone and reported, because removing it would drop trust for other hosts;
//! - only keys whose fingerprint the user confirmed are removed, so a key added
//!   after the confirmation is kept;
//! - `@revoked` and `@cert-authority` lines are never touched;
//! - a line naming several hosts keeps its other names: only the matching
//!   name is dropped from the host field. Every other byte of the file — other
//!   lines, comments, line endings, a line that is not valid UTF-8 — is kept;
//! - before writing, the file is copied to `known_hosts.old` (as `ssh-keygen`
//!   does), then the new contents are written to a temp file in the same
//!   directory with the original permissions and renamed over the file, so a
//!   failure leaves the original intact.
//!
//! The file is always passed in, so tests run on temp files and never on the
//! real `~/.ssh`.

use std::io::Write;
use std::path::{Path, PathBuf};

use russh::keys::PublicKey;

use super::host_key::{fingerprint_sha256, RecordedHostKey};
use super::known_hosts::{hashed_name_matches, host_entry_name, split_line};

/// What removing a host's entries from a known_hosts file would remove
/// (#7819): shown in the confirmation before anything is written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KnownHostsRemovalPreview {
    /// The keys recorded for the host that would be removed, once each, in file
    /// order.
    pub keys: Vec<RecordedHostKey>,
    /// 1-based numbers of lines that cover the host only through a wildcard
    /// pattern. They are never removed; the user must edit them by hand.
    pub wildcard_lines: Vec<usize>,
}

/// The result of removing a host's entries from a known_hosts file (#7819).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KnownHostsRemoval {
    /// The keys removed, once each, in file order. Empty when nothing matched;
    /// the file and its backup are then not written.
    pub removed: Vec<RecordedHostKey>,
    /// The backup of the file as it was before the change, when written.
    pub backup: Option<PathBuf>,
}

/// Why a known_hosts file could not be read or changed (#7819). In every case
/// the file itself is left as it was.
#[derive(Debug, thiserror::Error)]
pub enum KnownHostsEditError {
    /// The file could not be read.
    #[error("termiHub could not read {}: {source}", path.display())]
    Read {
        /// The file.
        path: PathBuf,
        /// The underlying error.
        source: std::io::Error,
    },
    /// The backup copy could not be written; the file was not changed.
    #[error(
        "termiHub could not save a backup of {} as {}: {source}. The file was not changed.",
        path.display(),
        backup.display()
    )]
    Backup {
        /// The file.
        path: PathBuf,
        /// The backup it tried to write.
        backup: PathBuf,
        /// The underlying error.
        source: std::io::Error,
    },
    /// The new contents could not be written; the file was not changed.
    #[error("termiHub could not write {}: {source}. The file was not changed.", path.display())]
    Write {
        /// The file.
        path: PathBuf,
        /// The underlying error.
        source: std::io::Error,
    },
}

/// What [`remove_known_host_keys`] would remove for `host:port` from `file`.
/// A missing file previews as nothing to remove.
pub fn preview_known_host_removal(
    file: &Path,
    host: &str,
    port: u16,
) -> Result<KnownHostsRemovalPreview, KnownHostsEditError> {
    let Some((_, bytes)) = read(file)? else {
        return Ok(KnownHostsRemovalPreview {
            keys: Vec::new(),
            wildcard_lines: Vec::new(),
        });
    };
    let scan = scan(&bytes, host, port, None);
    Ok(KnownHostsRemovalPreview {
        keys: scan.removed,
        wildcard_lines: scan.wildcard_lines,
    })
}

/// Remove the keys with the confirmed `fingerprints` recorded for `host:port`
/// from `file`, keeping a backup in `<file>.old` (see the module docs).
///
/// A symlinked file is changed at its target. When nothing matches, nothing is
/// written. On an error the file is unchanged.
pub fn remove_known_host_keys(
    file: &Path,
    host: &str,
    port: u16,
    fingerprints: &[String],
) -> Result<KnownHostsRemoval, KnownHostsEditError> {
    let nothing = KnownHostsRemoval {
        removed: Vec::new(),
        backup: None,
    };
    let Some((path, bytes)) = read(file)? else {
        return Ok(nothing);
    };
    let scan = scan(&bytes, host, port, Some(fingerprints));
    if scan.removed.is_empty() {
        return Ok(nothing);
    }
    let backup = backup_path(&path);
    std::fs::copy(&path, &backup).map_err(|source| KnownHostsEditError::Backup {
        path: path.clone(),
        backup: backup.clone(),
        source,
    })?;
    write_atomically(&path, &scan.contents)
        .map_err(|source| KnownHostsEditError::Write { path, source })?;
    Ok(KnownHostsRemoval {
        removed: scan.removed,
        backup: Some(backup),
    })
}

/// `<file>.old`, next to the file, as `ssh-keygen -R` names its backup.
fn backup_path(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(".old");
    path.with_file_name(name)
}

/// The file's real path (through a symlink) and its bytes; `None` when it does
/// not exist.
fn read(file: &Path) -> Result<Option<(PathBuf, Vec<u8>)>, KnownHostsEditError> {
    let read_error = |source| KnownHostsEditError::Read {
        path: file.to_path_buf(),
        source,
    };
    let path = match std::fs::canonicalize(file) {
        Ok(path) => path,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(read_error(e)),
    };
    match std::fs::read(&path) {
        Ok(bytes) => Ok(Some((path, bytes))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(read_error(e)),
    }
}

/// Write `contents` to a temp file beside `path` with `path`'s permissions,
/// flush it to disk and rename it over `path`.
fn write_atomically(path: &Path, contents: &[u8]) -> std::io::Result<()> {
    let permissions = std::fs::metadata(path)?.permissions();
    let dir = path.parent().unwrap_or(Path::new("."));
    let mut temp = tempfile::Builder::new()
        .prefix(".known_hosts.termihub-")
        .tempfile_in(dir)?;
    temp.write_all(contents)?;
    temp.as_file().sync_all()?;
    std::fs::set_permissions(temp.path(), permissions)?;
    temp.persist(path).map_err(|e| e.error)?;
    Ok(())
}

/// The outcome of scanning a file for a host's entries.
struct Scan {
    /// The file without the removed entries.
    contents: Vec<u8>,
    /// The keys removed, once each, in file order.
    removed: Vec<RecordedHostKey>,
    /// Lines that cover the host only through a wildcard pattern.
    wildcard_lines: Vec<usize>,
}

/// Scan `bytes` for the entries naming `host:port` exactly whose fingerprint is
/// in `fingerprints` (every one when `None`), and build the file without them.
fn scan(bytes: &[u8], host: &str, port: u16, fingerprints: Option<&[String]>) -> Scan {
    let name = host_entry_name(host, port);
    let mut out = Scan {
        contents: Vec::with_capacity(bytes.len()),
        removed: Vec::new(),
        wildcard_lines: Vec::new(),
    };
    for (index, raw) in bytes.split_inclusive(|&b| b == b'\n').enumerate() {
        match edit_line(raw, &name, fingerprints) {
            LineEdit::Keep => out.contents.extend_from_slice(raw),
            LineEdit::Wildcard => {
                out.wildcard_lines.push(index + 1);
                out.contents.extend_from_slice(raw);
            }
            LineEdit::Remove(key) => add_once(&mut out.removed, key),
            LineEdit::Rewrite(line, key) => {
                out.contents.extend_from_slice(&line);
                add_once(&mut out.removed, key);
            }
        }
    }
    out
}

fn add_once(keys: &mut Vec<RecordedHostKey>, key: RecordedHostKey) {
    if !keys.contains(&key) {
        keys.push(key);
    }
}

/// What to do with one line of the file.
enum LineEdit {
    /// Keep the line byte for byte.
    Keep,
    /// Keep it, but it covers the host through a wildcard pattern.
    Wildcard,
    /// Drop the whole line, which recorded this key for the host.
    Remove(RecordedHostKey),
    /// Replace the line (other host names stay), dropping this key for the
    /// host.
    Rewrite(Vec<u8>, RecordedHostKey),
}

/// Decide what to do with `raw` (one line, with its line ending).
fn edit_line(raw: &[u8], name: &str, fingerprints: Option<&[String]>) -> LineEdit {
    // A line that is not valid UTF-8 is not a key OpenSSH could use for us.
    let Ok(text) = std::str::from_utf8(raw) else {
        return LineEdit::Keep;
    };
    let Ok(Some(fields)) = split_line(text) else {
        return LineEdit::Keep;
    };
    if fields.marker.is_some() {
        return LineEdit::Keep;
    }
    let patterns: Vec<&str> = fields.hosts.split(',').collect();
    let names_host = |p: &&str| {
        if p.starts_with("|1|") {
            hashed_name_matches(p, name)
        } else {
            p.eq_ignore_ascii_case(name)
        }
    };
    if !patterns.iter().any(names_host) {
        if super::known_hosts::host_matches(fields.hosts, name) {
            return LineEdit::Wildcard;
        }
        return LineEdit::Keep;
    }
    let openssh = format!("{} {}", fields.key_type, fields.key_base64);
    let Ok(key) = PublicKey::from_openssh(&openssh) else {
        return LineEdit::Keep;
    };
    let recorded = RecordedHostKey {
        key_type: key.algorithm().as_str().to_string(),
        fingerprint: fingerprint_sha256(&key),
    };
    if let Some(confirmed) = fingerprints {
        if !confirmed.contains(&recorded.fingerprint) {
            return LineEdit::Keep;
        }
    }
    let rest: Vec<&str> = patterns
        .iter()
        .copied()
        .filter(|p| !p.is_empty() && !names_host(p))
        .collect();
    // Only negations left would never match anything: the line is spent.
    if rest.iter().all(|p| p.starts_with('!')) {
        return LineEdit::Remove(recorded);
    }
    // `hosts` is a slice of `text`: splice the remaining names in its place.
    let start = fields.hosts.as_ptr() as usize - text.as_ptr() as usize;
    let end = start + fields.hosts.len();
    let mut line = Vec::with_capacity(raw.len());
    line.extend_from_slice(&raw[..start]);
    line.extend_from_slice(rest.join(",").as_bytes());
    line.extend_from_slice(&raw[end..]);
    LineEdit::Rewrite(line, recorded)
}

#[cfg(test)]
#[path = "known_hosts_edit_tests.rs"]
mod tests;
