//! An OpenSSH `known_hosts` reader (#7754).
//!
//! russh's own reader (`russh::keys::check_known_hosts*`) is minimal: it splits
//! lines on single spaces, ignores `@revoked` / `@cert-authority` markers,
//! matches host names only exactly or hashed, aborts the whole lookup on the
//! first matching line it cannot parse, and reads only `~/.ssh/known_hosts`.
//! Every one of those gaps turned a possible man-in-the-middle into an ordinary
//! first-contact prompt. `ssh-key`'s `known_hosts` module parses markers but is
//! just as strict about separators and does no host matching, so this module
//! does the parsing and matching itself, the way OpenSSH's `hostfile.c` does:
//!
//! - fields are split on any run of spaces or tabs; `#` comments and blank lines
//!   are skipped;
//! - a line that cannot be read is skipped with a log, never fatal;
//! - host fields are comma-separated patterns with `*` / `?` wildcards and `!`
//!   negation, or a hashed `|1|salt|hash` name (HMAC-SHA1);
//! - `@revoked` keys are reported as [`KnownHostsStatus::Revoked`];
//!   `@cert-authority` keys are not host keys (termiHub does not verify host
//!   certificates); a host such a line covers is flagged
//!   ([`KnownHostsVerdict::cert_authority`]) so the prompt can say so (#7769);
//! - a host recorded only with keys of other algorithms is
//!   [`KnownHostsStatus::KnownOtherAlgorithm`], not unknown;
//! - several files are read in order (the user's, then the system-wide one).

use std::path::{Path, PathBuf};

use data_encoding::BASE64;
use hmac::{Hmac, KeyInit, Mac};
use russh::keys::{Algorithm, PublicKey};
use sha1::Sha1;
use tracing::{debug, warn};

use super::host_key::{fingerprint_sha256, KnownHostsStatus, KnownHostsVerdict, RecordedHostKey};

/// The marker a known_hosts line may start with.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Marker {
    /// `@revoked`: the key must never be accepted.
    Revoked,
    /// `@cert-authority`: the key is a CA that signs host certificates.
    CertAuthority,
}

/// One known_hosts line whose host patterns match the host being checked.
struct Entry {
    marker: Option<Marker>,
    key: PublicKey,
}

/// The fields of one known_hosts line, before its key is decoded.
pub(super) struct Fields<'a> {
    pub(super) marker: Option<Marker>,
    pub(super) hosts: &'a str,
    pub(super) key_type: &'a str,
    pub(super) key_base64: &'a str,
}

/// Look `key` up for `host:port` in `files`, in order.
///
/// A revoked key wins over everything, then a recorded match; a recorded key of
/// the same algorithm makes the key [`KnownHostsStatus::Changed`], a host known
/// only under other algorithms is [`KnownHostsStatus::KnownOtherAlgorithm`].
/// `previous` lists the recorded keys the presented one would replace. Missing
/// files and an empty host give [`KnownHostsStatus::Unknown`]. A verdict other
/// than a match or a revocation is flagged
/// [`cert_authority`](KnownHostsVerdict::cert_authority) when an
/// `@cert-authority` line covers the host (#7769).
pub(crate) fn lookup(
    host: &str,
    port: u16,
    key: &PublicKey,
    files: &[PathBuf],
) -> KnownHostsVerdict {
    let entries = matching_entries(host, port, files);
    let same_key = |e: &&Entry| e.key.key_data() == key.key_data();
    if entries
        .iter()
        .filter(|e| e.marker == Some(Marker::Revoked))
        .any(|e| same_key(&e))
    {
        return verdict(KnownHostsStatus::Revoked, Vec::new());
    }
    let recorded: Vec<&Entry> = entries.iter().filter(|e| e.marker.is_none()).collect();
    if recorded.iter().any(same_key) {
        return verdict(KnownHostsStatus::Match, Vec::new());
    }
    let cert_authority = entries
        .iter()
        .any(|e| e.marker == Some(Marker::CertAuthority));
    if cert_authority {
        warn!(
            host = %host,
            port,
            "known_hosts trusts a certificate authority for this host, but termiHub does not \
             support SSH host certificates; the plain host key is checked instead"
        );
    }
    let algorithm = key.algorithm();
    let same_type: Vec<&Entry> = recorded
        .iter()
        .copied()
        .filter(|e| same_key_type(&e.key.algorithm(), &algorithm))
        .collect();
    let mut found = if !same_type.is_empty() {
        verdict(KnownHostsStatus::Changed, same_type)
    } else if !recorded.is_empty() {
        verdict(KnownHostsStatus::KnownOtherAlgorithm, recorded)
    } else {
        verdict(KnownHostsStatus::Unknown, Vec::new())
    };
    found.cert_authority = cert_authority;
    found
}

/// A verdict listing `previous` keys once each, in file order, not flagged
/// [`cert_authority`](KnownHostsVerdict::cert_authority).
fn verdict(status: KnownHostsStatus, previous: Vec<&Entry>) -> KnownHostsVerdict {
    let mut keys: Vec<RecordedHostKey> = Vec::new();
    for entry in previous {
        let recorded = RecordedHostKey {
            key_type: entry.key.algorithm().as_str().to_string(),
            fingerprint: fingerprint_sha256(&entry.key),
        };
        if !keys.contains(&recorded) {
            keys.push(recorded);
        }
    }
    KnownHostsVerdict {
        status,
        previous: keys,
        cert_authority: false,
    }
}

/// The algorithms of the (non-revoked, non-CA) keys recorded for `host:port`
/// in `files`, once each, in file order.
pub(crate) fn recorded_algorithms(host: &str, port: u16, files: &[PathBuf]) -> Vec<Algorithm> {
    let mut algorithms = Vec::new();
    for entry in matching_entries(host, port, files) {
        let algorithm = entry.key.algorithm();
        if entry.marker.is_none() && !algorithms.contains(&algorithm) {
            algorithms.push(algorithm);
        }
    }
    algorithms
}

/// `default` reordered so the host-key algorithms of the `recorded` key types
/// come first, as OpenSSH orders `HostKeyAlgorithms` for a known host. Nothing
/// is added or dropped; each group keeps `default`'s order. A recorded `ssh-rsa`
/// key promotes every RSA signature variant (`rsa-sha2-512`, `rsa-sha2-256`, …).
pub(crate) fn preferred_key_order(recorded: &[Algorithm], default: &[Algorithm]) -> Vec<Algorithm> {
    let is_recorded = |a: &Algorithm| recorded.iter().any(|r| same_key_type(r, a));
    let (mut known, other): (Vec<Algorithm>, Vec<Algorithm>) =
        default.iter().cloned().partition(is_recorded);
    known.extend(other);
    known
}

/// Whether two algorithms are the same key type. RSA keys are one type whatever
/// the signature hash (`ssh-rsa` in the file, `rsa-sha2-512` on the wire).
fn same_key_type(a: &Algorithm, b: &Algorithm) -> bool {
    matches!((a, b), (Algorithm::Rsa { .. }, Algorithm::Rsa { .. })) || a == b
}

/// The name known_hosts records a host under: `host` on port 22, else
/// `[host]:port`. Host names compare case-insensitively.
pub(super) fn host_entry_name(host: &str, port: u16) -> String {
    let host = host.to_ascii_lowercase();
    if port == 22 {
        host
    } else {
        format!("[{host}]:{port}")
    }
}

/// Whether a known_hosts host field matches `name` (already in
/// [`host_entry_name`] form).
///
/// The field is a comma-separated list of patterns with `*` and `?`
/// wildcards, or hashed `|1|salt|hash` names. A matching `!pattern` excludes
/// the host even when another pattern matches; negations alone never match.
pub(crate) fn host_matches(patterns: &str, name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    let mut matched = false;
    for pattern in patterns.split(',').filter(|p| !p.is_empty()) {
        if pattern.starts_with("|1|") {
            matched |= hashed_name_matches(pattern, &name);
        } else if let Some(negated) = pattern.strip_prefix('!') {
            if glob_matches(negated.to_ascii_lowercase().as_bytes(), name.as_bytes()) {
                return false;
            }
        } else if glob_matches(pattern.to_ascii_lowercase().as_bytes(), name.as_bytes()) {
            matched = true;
        }
    }
    matched
}

/// Whether a hashed `|1|base64(salt)|base64(hmac)` entry is `name`.
pub(super) fn hashed_name_matches(pattern: &str, name: &str) -> bool {
    let mut parts = pattern.trim_start_matches("|1|").splitn(2, '|');
    let (Some(salt), Some(hash)) = (parts.next(), parts.next()) else {
        return false;
    };
    let (Ok(salt), Ok(hash)) = (
        BASE64.decode(salt.as_bytes()),
        BASE64.decode(hash.as_bytes()),
    ) else {
        return false;
    };
    let Ok(mac) = Hmac::<Sha1>::new_from_slice(&salt) else {
        return false;
    };
    mac.chain_update(name.as_bytes())
        .verify_slice(&hash)
        .is_ok()
}

/// Shell-style `*` / `?` matching of a whole `text` (OpenSSH `match_pattern`).
fn glob_matches(pattern: &[u8], text: &[u8]) -> bool {
    let (mut p, mut t) = (0, 0);
    // Where the last `*` was, and the text position it is retried from.
    let mut star: Option<(usize, usize)> = None;
    while t < text.len() {
        match pattern.get(p) {
            Some(b'*') => {
                star = Some((p, t));
                p += 1;
            }
            Some(&c) if c == b'?' || c == text[t] => {
                p += 1;
                t += 1;
            }
            _ => match star {
                Some((sp, st)) => {
                    p = sp + 1;
                    t = st + 1;
                    star = Some((sp, st + 1));
                }
                None => return false,
            },
        }
    }
    pattern[p..].iter().all(|&c| c == b'*')
}

/// Every line of `files` whose host patterns match `host:port`, with its key
/// decoded. Unreadable lines are skipped one at a time (#7754).
fn matching_entries(host: &str, port: u16, files: &[PathBuf]) -> Vec<Entry> {
    if host.is_empty() {
        return Vec::new();
    }
    let name = host_entry_name(host, port);
    let mut entries = Vec::new();
    for file in files {
        let Some(text) = read_file(file) else {
            continue;
        };
        for (index, line) in text.lines().enumerate() {
            if let Some(entry) = matching_entry(line, &name, file, index + 1) {
                entries.push(entry);
            }
        }
    }
    entries
}

/// The entry `line` records for `name`, or `None` when the line is blank, a
/// comment, for another host, or cannot be read (logged).
fn matching_entry(line: &str, name: &str, file: &Path, line_no: usize) -> Option<Entry> {
    let fields = match split_line(line) {
        Ok(Some(fields)) => fields,
        Ok(None) => return None,
        Err(why) => {
            debug!(file = %file.display(), line = line_no, "skipping known_hosts line: {why}");
            return None;
        }
    };
    if !host_matches(fields.hosts, name) {
        return None;
    }
    let openssh = format!("{} {}", fields.key_type, fields.key_base64);
    match PublicKey::from_openssh(&openssh) {
        Ok(key) => Some(Entry {
            marker: fields.marker,
            key,
        }),
        Err(e) => {
            warn!(
                file = %file.display(),
                line = line_no,
                key_type = fields.key_type,
                error = %e,
                "skipping a known_hosts line for this host whose key cannot be read"
            );
            None
        }
    }
}

/// Split a known_hosts line into its fields: `Ok(None)` for a blank or comment
/// line, `Err` for a line that is not a host-key entry.
pub(super) fn split_line(line: &str) -> Result<Option<Fields<'_>>, &'static str> {
    let mut fields = line.split_ascii_whitespace();
    let Some(first) = fields.next() else {
        return Ok(None);
    };
    if first.starts_with('#') {
        return Ok(None);
    }
    let (marker, hosts) = match first {
        "@revoked" => (Some(Marker::Revoked), fields.next()),
        "@cert-authority" => (Some(Marker::CertAuthority), fields.next()),
        m if m.starts_with('@') => return Err("unknown marker"),
        hosts => (None, Some(hosts)),
    };
    match (hosts, fields.next(), fields.next()) {
        (Some(hosts), Some(key_type), Some(key_base64)) => Ok(Some(Fields {
            marker,
            hosts,
            key_type,
            key_base64,
        })),
        _ => Err("missing host, key type or key"),
    }
}

/// The contents of a known_hosts file; `None` when it is missing (normal) or
/// unreadable (logged). Invalid UTF-8 is replaced, so one bad byte costs only
/// its line.
fn read_file(path: &Path) -> Option<String> {
    match std::fs::read(path) {
        Ok(bytes) => Some(String::from_utf8_lossy(&bytes).into_owned()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => {
            warn!(file = %path.display(), error = %e, "could not read known_hosts file");
            None
        }
    }
}

/// The known_hosts files to consult, in order: the user's
/// `<home>/.ssh/known_hosts`, then the system-wide `global` file (read-only).
pub(crate) fn known_hosts_files(home: Option<&Path>, global: Option<&Path>) -> Vec<PathBuf> {
    home.map(|home| home.join(".ssh").join("known_hosts"))
        .into_iter()
        .chain(global.map(Path::to_path_buf))
        .collect()
}

/// The system-wide known_hosts file OpenSSH reads: `/etc/ssh/ssh_known_hosts`,
/// or `%ProgramData%\ssh\ssh_known_hosts` on Windows (Win32-OpenSSH).
pub(crate) fn global_known_hosts_file() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        let program_data = std::env::var_os("ProgramData")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\ProgramData"));
        Some(program_data.join("ssh").join("ssh_known_hosts"))
    }
    #[cfg(not(windows))]
    {
        Some(PathBuf::from("/etc/ssh/ssh_known_hosts"))
    }
}

#[cfg(test)]
#[path = "known_hosts_tests.rs"]
mod tests;
