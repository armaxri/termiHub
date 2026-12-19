//! Replacing a stale host key in the user's `known_hosts` file (#7819, #8252).
//!
//! When a server's key changed and the old one is recorded in
//! `~/.ssh/known_hosts`, termiHub may rewrite that entry to the new key — only
//! after the user confirmed it, naming the host, the old and the new fingerprint
//! and the file. The rules are strict:
//!
//! - only lines whose host field names the host **exactly** count: a plain
//!   `host` (port 22) or `[host]:port`, or a hashed `|1|salt|hash` form of that
//!   name. A line that covers the host only through a wildcard pattern is left
//!   alone and reported, because changing it would change trust for other
//!   hosts;
//! - only keys whose fingerprint the user confirmed are replaced, so a key
//!   added after the confirmation is kept;
//! - the first confirmed entry gets the new key in place: its host field (hashed
//!   or not), its comment and its line ending stay. Further confirmed entries
//!   for the host are dropped, so the host ends up with one new key, not
//!   several copies. When the new key is already recorded for the host, every
//!   confirmed entry is dropped;
//! - a line naming several hosts keeps its other names and its old key for
//!   them: only the matching name is taken out, and a line with that name and
//!   the new key is added right after it;
//! - `@revoked` and `@cert-authority` lines are never changed. When an
//!   `@revoked` line covers the host at all, nothing is replaced: a revocation
//!   is a deliberate decision the user makes by hand, so termiHub refuses and
//!   says which line it is;
//! - every other byte of the file — other lines, comments, line endings, a line
//!   that is not valid UTF-8 — is kept;
//! - before writing, the file is copied to `known_hosts.old` (as `ssh-keygen -R`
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
use super::known_hosts::{hashed_name_matches, host_entry_name, host_matches, split_line, Marker};

/// What replacing a host's key in a known_hosts file would change (#8252):
/// shown in the confirmation before anything is written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KnownHostsReplacePreview {
    /// The keys recorded for the host that would be replaced, once each, in
    /// file order.
    pub keys: Vec<RecordedHostKey>,
    /// 1-based numbers of lines that cover the host only through a wildcard
    /// pattern. They are never changed; the user must edit them by hand.
    pub wildcard_lines: Vec<usize>,
    /// 1-based numbers of `@revoked` lines that cover the host. While there is
    /// one, termiHub replaces nothing.
    pub revoked_lines: Vec<usize>,
}

/// The result of replacing a host's key in a known_hosts file (#8252).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KnownHostsReplacement {
    /// The old keys replaced, once each, in file order. Empty when nothing
    /// matched; the file and its backup are then not written.
    pub replaced: Vec<RecordedHostKey>,
    /// The backup of the file as it was before the change, when written.
    pub backup: Option<PathBuf>,
}

/// Why a known_hosts file could not be read or changed (#7819, #8252). In
/// every case the file itself is left as it was.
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
    /// An `@revoked` line covers the host; termiHub never replaces a key then.
    #[error(
        "{} marks a key for {name} as revoked (line {}). termiHub never changes \
         a revoked entry, so the file was not changed.",
        path.display(),
        join_lines(lines)
    )]
    Revoked {
        /// The file.
        path: PathBuf,
        /// The host's name as known_hosts records it.
        name: String,
        /// The 1-based numbers of the `@revoked` lines.
        lines: Vec<usize>,
    },
    /// The new key is not a public key termiHub can write.
    #[error("termiHub could not read the server's new key: {reason}. The file was not changed.")]
    InvalidKey {
        /// Why the key could not be read.
        reason: String,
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

fn join_lines(lines: &[usize]) -> String {
    lines
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join(", ")
}

/// What [`replace_known_host_keys`] would change for `host:port` in `file`.
/// A missing file previews as nothing to replace.
pub fn preview_known_host_replacement(
    file: &Path,
    host: &str,
    port: u16,
) -> Result<KnownHostsReplacePreview, KnownHostsEditError> {
    let Some((_, bytes)) = read(file)? else {
        return Ok(KnownHostsReplacePreview {
            keys: Vec::new(),
            wildcard_lines: Vec::new(),
            revoked_lines: Vec::new(),
        });
    };
    let scan = scan(&bytes, host, port, None, None);
    Ok(KnownHostsReplacePreview {
        keys: scan.replaced,
        wildcard_lines: scan.wildcard_lines,
        revoked_lines: scan.revoked_lines,
    })
}

/// Replace the keys with the confirmed `fingerprints` recorded for `host:port`
/// in `file` by `new_key` (OpenSSH `type base64` form), keeping a backup in
/// `<file>.old` (see the module docs).
///
/// A symlinked file is changed at its target. When nothing matches, nothing is
/// written. When an `@revoked` line covers the host, nothing is written and
/// [`KnownHostsEditError::Revoked`] says which line. On an error the file is
/// unchanged.
pub fn replace_known_host_keys(
    file: &Path,
    host: &str,
    port: u16,
    fingerprints: &[String],
    new_key: &str,
) -> Result<KnownHostsReplacement, KnownHostsEditError> {
    let new_key = NewKey::parse(new_key)?;
    let nothing = KnownHostsReplacement {
        replaced: Vec::new(),
        backup: None,
    };
    let Some((path, bytes)) = read(file)? else {
        return Ok(nothing);
    };
    let scan = scan(&bytes, host, port, Some(fingerprints), Some(&new_key));
    if !scan.revoked_lines.is_empty() {
        return Err(KnownHostsEditError::Revoked {
            path,
            name: host_entry_name(host, port),
            lines: scan.revoked_lines,
        });
    }
    if scan.replaced.is_empty() {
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
    Ok(KnownHostsReplacement {
        replaced: scan.replaced,
        backup: Some(backup),
    })
}

/// The server's new key, as it is written into the file.
struct NewKey {
    /// `type base64`, without a comment.
    text: String,
    /// Its SHA-256 fingerprint.
    fingerprint: String,
}

impl NewKey {
    fn parse(openssh: &str) -> Result<Self, KnownHostsEditError> {
        let mut fields = openssh.split_ascii_whitespace();
        let (Some(key_type), Some(base64)) = (fields.next(), fields.next()) else {
            return Err(KnownHostsEditError::InvalidKey {
                reason: "it is empty or has no key data".to_string(),
            });
        };
        let text = format!("{key_type} {base64}");
        let key = PublicKey::from_openssh(&text).map_err(|e| KnownHostsEditError::InvalidKey {
            reason: e.to_string(),
        })?;
        Ok(Self {
            fingerprint: fingerprint_sha256(&key),
            text,
        })
    }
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
    /// The file with the confirmed entries replaced.
    contents: Vec<u8>,
    /// The old keys replaced, once each, in file order.
    replaced: Vec<RecordedHostKey>,
    /// Lines that cover the host only through a wildcard pattern.
    wildcard_lines: Vec<usize>,
    /// `@revoked` lines that cover the host.
    revoked_lines: Vec<usize>,
}

/// Scan `bytes` for the entries naming `host:port` exactly whose fingerprint is
/// in `fingerprints` (every one when `None`), and build the file with the first
/// of them carrying `new_key` and the rest dropped. Without `new_key` (a
/// preview) the contents are not used.
fn scan(
    bytes: &[u8],
    host: &str,
    port: u16,
    fingerprints: Option<&[String]>,
    new_key: Option<&NewKey>,
) -> Scan {
    let name = host_entry_name(host, port);
    let mut out = Scan {
        contents: Vec::with_capacity(bytes.len() + 128),
        replaced: Vec::new(),
        wildcard_lines: Vec::new(),
        revoked_lines: Vec::new(),
    };
    let lines: Vec<&[u8]> = bytes.split_inclusive(|&b| b == b'\n').collect();
    // When the host already has the new key, it is not written a second time.
    let mut written = new_key.is_some_and(|new| {
        lines
            .iter()
            .any(|raw| names_host_with(raw, &name, &new.fingerprint))
    });
    for (index, raw) in lines.iter().enumerate() {
        let edit = edit_line(raw, &name, fingerprints);
        match edit {
            LineEdit::Keep => out.contents.extend_from_slice(raw),
            LineEdit::Wildcard => {
                out.wildcard_lines.push(index + 1);
                out.contents.extend_from_slice(raw);
            }
            LineEdit::Revoked => {
                out.revoked_lines.push(index + 1);
                out.contents.extend_from_slice(raw);
            }
            LineEdit::Matched(matched) => {
                match (new_key, written) {
                    (Some(new), false) => {
                        out.contents
                            .extend_from_slice(&matched.with_new_key(raw, new));
                        written = true;
                    }
                    _ => out.contents.extend_from_slice(&matched.without_host(raw)),
                }
                add_once(&mut out.replaced, matched.key);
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

/// Whether `raw` is an unmarked line naming `name` exactly with the key whose
/// fingerprint is `fingerprint`.
fn names_host_with(raw: &[u8], name: &str, fingerprint: &str) -> bool {
    let Ok(text) = std::str::from_utf8(raw) else {
        return false;
    };
    let Ok(Some(fields)) = split_line(text) else {
        return false;
    };
    fields.marker.is_none()
        && fields.hosts.split(',').any(|p| names_exactly(p, name))
        && line_key(fields.key_type, fields.key_base64)
            .is_some_and(|key| key.fingerprint == fingerprint)
}

/// Whether one host pattern names `name` exactly, plain or hashed.
fn names_exactly(pattern: &str, name: &str) -> bool {
    if pattern.starts_with("|1|") {
        hashed_name_matches(pattern, name)
    } else {
        pattern.eq_ignore_ascii_case(name)
    }
}

/// The key of a line, as a [`RecordedHostKey`]; `None` when it cannot be read.
fn line_key(key_type: &str, key_base64: &str) -> Option<RecordedHostKey> {
    let key = PublicKey::from_openssh(&format!("{key_type} {key_base64}")).ok()?;
    Some(RecordedHostKey {
        key_type: key.algorithm().as_str().to_string(),
        fingerprint: fingerprint_sha256(&key),
    })
}

/// What to do with one line of the file.
enum LineEdit {
    /// Keep the line byte for byte.
    Keep,
    /// Keep it, but it covers the host through a wildcard pattern.
    Wildcard,
    /// Keep it, but it is an `@revoked` line that covers the host.
    Revoked,
    /// The line records a confirmed key for the host.
    Matched(Matched),
}

/// A line that records a confirmed key for the host, by byte offsets into it.
struct Matched {
    /// The key it records.
    key: RecordedHostKey,
    /// Byte range of the host field.
    hosts: (usize, usize),
    /// Byte range of the key type and key data (`type base64`).
    key_span: (usize, usize),
    /// The host patterns that name the host exactly.
    own: Vec<String>,
    /// The other host patterns, in order.
    rest: Vec<String>,
}

impl Matched {
    /// Whether the line keeps a meaning without the host's own names: only
    /// negations left would never match anything.
    fn spent_without_host(&self) -> bool {
        self.rest.iter().all(|p| p.starts_with('!'))
    }

    /// The line without the host: nothing when no other name is left, else the
    /// line with only the host's own names taken out.
    fn without_host(&self, raw: &[u8]) -> Vec<u8> {
        if self.spent_without_host() {
            return Vec::new();
        }
        splice(raw, self.hosts, self.rest.join(",").as_bytes())
    }

    /// The line with the new key for the host: in place when the line names
    /// only the host, else the line without the host followed by a line of the
    /// host's own names and the new key.
    fn with_new_key(&self, raw: &[u8], new: &NewKey) -> Vec<u8> {
        if self.spent_without_host() {
            return splice(raw, self.key_span, new.text.as_bytes());
        }
        let mut out = self.without_host(raw);
        let ending: &[u8] = if raw.ends_with(b"\r\n") {
            b"\r\n"
        } else if raw.ends_with(b"\n") {
            b"\n"
        } else {
            // The last line had no line ending: end it, and leave the added
            // line without one, as the file was.
            out.extend_from_slice(b"\n");
            b""
        };
        out.extend_from_slice(self.own.join(",").as_bytes());
        out.push(b' ');
        out.extend_from_slice(new.text.as_bytes());
        out.extend_from_slice(ending);
        out
    }
}

/// `raw` with the byte range `range` replaced by `with`.
fn splice(raw: &[u8], (start, end): (usize, usize), with: &[u8]) -> Vec<u8> {
    let mut line = Vec::with_capacity(raw.len() + with.len());
    line.extend_from_slice(&raw[..start]);
    line.extend_from_slice(with);
    line.extend_from_slice(&raw[end..]);
    line
}

/// The byte offset of `part` (a slice of `whole`) in `whole`.
fn offset(whole: &str, part: &str) -> usize {
    part.as_ptr() as usize - whole.as_ptr() as usize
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
    match fields.marker {
        Some(Marker::Revoked) if host_matches(fields.hosts, name) => return LineEdit::Revoked,
        Some(_) => return LineEdit::Keep,
        None => {}
    }
    let (own, rest): (Vec<&str>, Vec<&str>) = fields
        .hosts
        .split(',')
        .filter(|p| !p.is_empty())
        .partition(|p| names_exactly(p, name));
    if own.is_empty() {
        if host_matches(fields.hosts, name) {
            return LineEdit::Wildcard;
        }
        return LineEdit::Keep;
    }
    let Some(key) = line_key(fields.key_type, fields.key_base64) else {
        return LineEdit::Keep;
    };
    if let Some(confirmed) = fingerprints {
        if !confirmed.contains(&key.fingerprint) {
            return LineEdit::Keep;
        }
    }
    let hosts_start = offset(text, fields.hosts);
    let key_start = offset(text, fields.key_type);
    let key_end = offset(text, fields.key_base64) + fields.key_base64.len();
    LineEdit::Matched(Matched {
        key,
        hosts: (hosts_start, hosts_start + fields.hosts.len()),
        key_span: (key_start, key_end),
        own: own.into_iter().map(str::to_string).collect(),
        rest: rest.into_iter().map(str::to_string).collect(),
    })
}

#[cfg(test)]
#[path = "known_hosts_edit_tests.rs"]
mod tests;
