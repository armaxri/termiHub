//! Persisted per-host SSH host-key trust store (#1959).
//!
//! termiHub's own `known_hosts`: it remembers the SHA-256 host-key fingerprints
//! a user has chosen to trust for a given `host:port`, so a later connect to a
//! remembered host does not re-prompt, and a *changed* fingerprint for a
//! previously-trusted host is flagged as a possible man-in-the-middle. It is the
//! direct sibling of the RDP certificate trust store
//! ([`RdpTrustStore`](super::rdp_trust_store)) and shares its shape and on-disk
//! format, differing only in the file name and that fingerprints are SSH host
//! keys rather than RDP certificates.
//!
//! The user's real `~/.ssh/known_hosts` is consulted first (in the SSH handler,
//! which holds the parsed key) as an accept-fast-path; this store covers the
//! trust-on-first-use decisions termiHub makes interactively, keeping them out
//! of the user's system file.
//!
//! ## On-disk format
//!
//! A single JSON object mapping `host:port` → the list of accepted fingerprints:
//!
//! ```json
//! { "server.example:22": ["SHA256:AB…", "SHA256:12…"] }
//! ```
//!
//! Multiple fingerprints per host are allowed (a host may legitimately rotate
//! its key, exactly as `known_hosts` tolerates), so "remember" appends rather
//! than replaces. A presented fingerprint that matches *any* stored entry for
//! the host is trusted; one that matches none while the host has entries is the
//! changed / MITM case.
//!
//! The format version is kept in a `<file>.version` sidecar, and loading is
//! version-gated with backup + per-entry salvage of a corrupt file (#2745) —
//! see [`trust_store_file`](super::trust_store_file).
//!
//! ## Key details (#6968)
//!
//! The settings page shows each remembered key's type and the date it was
//! trusted. Those details live in a second file, `ssh_known_hosts.meta.json`:
//!
//! ```json
//! { "server.example:22": { "SHA256:AB…": { "key_type": "ssh-ed25519",
//!                                          "added_at": "2026-12-08T10:00:00Z" } } }
//! ```
//!
//! The trust file itself is untouched, so every existing store loads unchanged
//! and older builds keep reading it. The details are display-only: they never
//! decide trust. A key without details (remembered before this change, or by
//! an older build) shows without them; a missing or unreadable details file
//! starts empty. Details of a key no longer trusted are dropped on the next
//! write.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tracing::warn;

use super::trust_store_file::{self, PersistError};
use crate::connection::recovery::RecoveryWarning;

/// The trust-store file name inside the config directory.
const FILE_NAME: &str = "ssh_known_hosts.json";

/// The key-details file name inside the config directory (#6968).
pub(crate) const META_FILE_NAME: &str = "ssh_known_hosts.meta.json";

/// Display details of one remembered key (#6968). Both fields are optional so
/// a key remembered before details existed needs no migration.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeyDetails {
    /// The key algorithm, e.g. `ssh-ed25519`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key_type: Option<String>,
    /// When the key was trusted, as an RFC 3339 UTC timestamp.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub added_at: Option<String>,
}

/// `host:port` → fingerprint → details.
pub(crate) type KeyMeta = BTreeMap<String, BTreeMap<String, KeyDetails>>;

/// One remembered key with its details, for the settings UI (#6968).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrustedKey {
    /// The SHA-256 fingerprint in OpenSSH `SHA256:BASE64` form.
    pub fingerprint: String,
    /// The key algorithm, when known.
    pub key_type: Option<String>,
    /// When the key was trusted (RFC 3339), when known.
    pub added_at: Option<String>,
}

/// The current time as the RFC 3339 UTC timestamp stored in `added_at`.
fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

/// Load the key-details file. Never fails: details are display-only, so a
/// missing or unreadable file starts empty (logged) rather than blocking trust.
pub(crate) fn load_meta(path: &Path) -> KeyMeta {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return KeyMeta::new(),
        Err(e) => {
            warn!(path = %path.display(), error = %e, "cannot read SSH key details");
            return KeyMeta::new();
        }
    };
    serde_json::from_slice(&bytes).unwrap_or_else(|e| {
        warn!(path = %path.display(), error = %e, "ignoring unreadable SSH key details");
        KeyMeta::new()
    })
}

/// The verdict of consulting the trust store for a presented fingerprint.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrustLookup {
    /// The host+fingerprint pair is already trusted: accept without prompting.
    Trusted,
    /// The host has no remembered fingerprint: first contact, prompt the user.
    Unknown,
    /// The host is remembered but with a *different* fingerprint: possible MITM,
    /// warn prominently before proceeding.
    Changed,
}

/// A persisted per-host SSH host-key trust store.
///
/// Cheap to clone-share behind an `Arc`; all mutation goes through an internal
/// mutex and is written through to disk immediately (the store is tiny).
pub struct SshTrustStore {
    /// Backing file, or `None` for an in-memory store (tests / no config dir).
    path: Option<PathBuf>,
    /// `host:port` → accepted fingerprints.
    entries: Mutex<BTreeMap<String, Vec<String>>>,
    /// Display details per remembered key (#6968), persisted beside the store.
    meta: Mutex<KeyMeta>,
    /// The clock stamping `added_at` (a seam for tests).
    now: fn() -> String,
    /// `Some(reason)` when the file on disk must never be written by this
    /// build (newer/unknown format, or corrupt and not backed up) — #2745.
    write_refused: Mutex<Option<String>>,
    /// Problems found when the file was loaded, drained once at startup.
    load_warnings: Mutex<Vec<RecoveryWarning>>,
}

impl SshTrustStore {
    /// Open (or start) a trust store backed by `FILE_NAME` inside `config_dir`.
    ///
    /// Never fails. A missing file starts empty ("nothing remembered yet"). The
    /// load is version-gated and recovers corruption per entry (#2745, see
    /// [`trust_store_file`]): a newer-format file is left intact and never
    /// written, a corrupt one is backed up and salvaged. Problems are available
    /// from [`Self::take_load_warnings`].
    pub fn open(config_dir: PathBuf) -> Self {
        let path = config_dir.join(FILE_NAME);
        let loaded = trust_store_file::load(&path, FILE_NAME);
        let meta = load_meta(&config_dir.join(META_FILE_NAME));
        Self {
            path: Some(path),
            entries: Mutex::new(loaded.entries),
            meta: Mutex::new(meta),
            now: now_rfc3339,
            write_refused: Mutex::new(loaded.write_refused),
            load_warnings: Mutex::new(loaded.warnings),
        }
    }

    /// An in-memory store that never touches disk. Used by tests and as a safe
    /// fallback when no config directory could be resolved.
    pub fn in_memory() -> Self {
        Self {
            path: None,
            entries: Mutex::new(BTreeMap::new()),
            meta: Mutex::new(KeyMeta::new()),
            now: now_rfc3339,
            write_refused: Mutex::new(None),
            load_warnings: Mutex::new(Vec::new()),
        }
    }

    /// Classify a presented `fingerprint` for `host` against what is remembered.
    pub fn lookup(&self, host: &str, fingerprint: &str) -> TrustLookup {
        let entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        match entries.get(host) {
            Some(fps) if fps.iter().any(|f| f == fingerprint) => TrustLookup::Trusted,
            Some(fps) if !fps.is_empty() => TrustLookup::Changed,
            _ => TrustLookup::Unknown,
        }
    }

    /// Remember `fingerprint` as trusted for `host` and persist immediately.
    ///
    /// Idempotent: remembering an already-trusted pair is a no-op. Persistence
    /// failures are logged, not surfaced — the in-memory decision still holds for
    /// the session.
    #[cfg(test)]
    pub fn remember(&self, host: &str, fingerprint: &str) {
        self.remember_key(host, fingerprint, None);
    }

    /// Remember `fingerprint` as trusted for `host` and persist immediately,
    /// recording the key's type and the date it was trusted for the settings
    /// UI (#6968). Idempotent: remembering an already-trusted key again keeps
    /// its date and only fills a missing key type. Persistence failures are
    /// logged, not surfaced.
    pub fn remember_key(&self, host: &str, fingerprint: &str, key_type: Option<&str>) {
        {
            let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
            let fps = entries.entry(host.to_string()).or_default();
            let known = fps.iter().any(|f| f == fingerprint);
            if !known {
                fps.push(fingerprint.to_string());
            }
            let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
            let details = meta
                .entry(host.to_string())
                .or_default()
                .entry(fingerprint.to_string())
                .or_default();
            let mut changed = !known;
            if !known && details.added_at.is_none() {
                details.added_at = Some((self.now)());
            }
            if details.key_type.is_none() {
                if let Some(t) = key_type {
                    details.key_type = Some(t.to_string());
                    changed = true;
                }
            }
            if !changed {
                return;
            }
        }
        self.persist();
    }

    /// Trust `fingerprint` as the **only** key for `host`, dropping any key
    /// remembered before, and persist immediately. Used when the user replaces
    /// a changed key (#5627), so the old key is no longer trusted. The key's
    /// type and today's date are recorded (#6968).
    pub fn replace(&self, host: &str, fingerprint: &str, key_type: Option<&str>) {
        {
            let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
            entries.insert(host.to_string(), vec![fingerprint.to_string()]);
            let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
            meta.insert(
                host.to_string(),
                BTreeMap::from([(fingerprint.to_string(), self.details(key_type))]),
            );
        }
        self.persist();
    }

    /// Fresh details for a key trusted now.
    fn details(&self, key_type: Option<&str>) -> KeyDetails {
        KeyDetails {
            key_type: key_type.map(str::to_string),
            added_at: Some((self.now)()),
        }
    }

    /// Remember `fingerprint` for `host` **only** when the host has nothing
    /// remembered yet, checking and inserting under one lock (#4852).
    ///
    /// Used by bulk imports, which must never add a key beside a *different*
    /// trusted one (that would silently trust a possibly-MITM key). Returns the
    /// lookup verdict before the call: `Unknown` means the key was added,
    /// `Trusted` that it already was, `Changed` that it was refused.
    pub fn remember_if_unknown(
        &self,
        host: &str,
        fingerprint: &str,
        key_type: Option<&str>,
    ) -> TrustLookup {
        let verdict = {
            let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
            let verdict = match entries.get(host) {
                Some(fps) if fps.iter().any(|f| f == fingerprint) => TrustLookup::Trusted,
                Some(fps) if !fps.is_empty() => TrustLookup::Changed,
                _ => TrustLookup::Unknown,
            };
            if verdict == TrustLookup::Unknown {
                entries.insert(host.to_string(), vec![fingerprint.to_string()]);
                self.meta.lock().unwrap_or_else(|e| e.into_inner()).insert(
                    host.to_string(),
                    BTreeMap::from([(fingerprint.to_string(), self.details(key_type))]),
                );
            }
            verdict
        };
        if verdict == TrustLookup::Unknown {
            self.persist();
        }
        verdict
    }

    /// The fingerprints currently trusted for `host`, in stored order (empty
    /// when the host has none remembered). Used to surface the previously-trusted
    /// key alongside a *changed* one in the host-key prompt so the user can
    /// compare what changed.
    pub fn fingerprints_for(&self, host: &str) -> Vec<String> {
        self.entries
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(host)
            .cloned()
            .unwrap_or_default()
    }

    /// The key types (e.g. `ssh-ed25519`) recorded for `host`'s trusted keys,
    /// in stored order and each once (#7770). Keys remembered without a type
    /// are skipped; empty when the host has none.
    pub fn key_types_for(&self, host: &str) -> Vec<String> {
        let entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        let meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        let (Some(fps), Some(details)) = (entries.get(host), meta.get(host)) else {
            return Vec::new();
        };
        let mut types: Vec<String> = Vec::new();
        for key_type in fps
            .iter()
            .filter_map(|fp| details.get(fp).and_then(|d| d.key_type.as_ref()))
        {
            if !types.contains(key_type) {
                types.push(key_type.clone());
            }
        }
        types
    }

    /// Snapshot every remembered host and its trusted fingerprints, for the
    /// trust-management settings UI. Cloned so callers never hold the lock; the
    /// store is tiny.
    #[cfg(test)]
    pub fn entries(&self) -> BTreeMap<String, Vec<String>> {
        self.entries
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// Every remembered host with its keys and their details, for the
    /// trust-management settings UI (#6968). Keys keep their stored order; a
    /// key without recorded details has `None` for them.
    pub fn trusted_keys(&self) -> BTreeMap<String, Vec<TrustedKey>> {
        let entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        let meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        entries
            .iter()
            .map(|(host, fps)| {
                let keys = fps
                    .iter()
                    .map(|fp| {
                        let details = meta.get(host).and_then(|m| m.get(fp));
                        TrustedKey {
                            fingerprint: fp.clone(),
                            key_type: details.and_then(|d| d.key_type.clone()),
                            added_at: details.and_then(|d| d.added_at.clone()),
                        }
                    })
                    .collect();
                (host.clone(), keys)
            })
            .collect()
    }

    /// The keys remembered for `host` with their details (#6968); empty when
    /// the host has none.
    #[cfg(test)]
    pub fn keys_for(&self, host: &str) -> Vec<TrustedKey> {
        self.trusted_keys().remove(host).unwrap_or_default()
    }

    /// Use `now` to stamp `added_at` (tests).
    #[cfg(test)]
    pub fn with_clock(mut self, now: fn() -> String) -> Self {
        self.now = now;
        self
    }

    /// Forget a single `fingerprint` for `host`, persisting immediately.
    ///
    /// When the host's last fingerprint is removed the host entry is dropped
    /// entirely, so a subsequent connect is treated as first contact (prompt)
    /// rather than a changed key. Returns `true` when something was removed.
    pub fn forget_fingerprint(&self, host: &str, fingerprint: &str) -> bool {
        let removed = {
            let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
            let Some(fps) = entries.get_mut(host) else {
                return false;
            };
            let before = fps.len();
            fps.retain(|f| f != fingerprint);
            let removed = fps.len() != before;
            if fps.is_empty() {
                entries.remove(host);
            }
            removed
        };
        if removed {
            self.persist();
        }
        removed
    }

    /// Forget every fingerprint remembered for `host`, persisting immediately.
    /// Returns `true` when the host had remembered entries.
    pub fn forget_host(&self, host: &str) -> bool {
        let removed = {
            let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
            entries.remove(host).is_some()
        };
        if removed {
            self.persist();
        }
        removed
    }

    /// Put forgotten `keys` back for `host` exactly as they were listed, with
    /// their key type and original trusted-on date, and persist (#10126): the
    /// Undo of a forget on Settings ▸ Trusted hosts. A key trusted already is
    /// left as it is; the others are appended. Returns `true` when something
    /// was added.
    pub fn restore_keys(&self, host: &str, keys: &[TrustedKey]) -> bool {
        let added = {
            let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
            let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
            let mut added = false;
            for key in keys {
                let fps = entries.entry(host.to_string()).or_default();
                if fps.iter().any(|f| f == &key.fingerprint) {
                    continue;
                }
                fps.push(key.fingerprint.clone());
                let details = KeyDetails {
                    key_type: key.key_type.clone(),
                    added_at: key.added_at.clone(),
                };
                let host_meta = meta.entry(host.to_string()).or_default();
                if details == KeyDetails::default() {
                    host_meta.remove(&key.fingerprint);
                } else {
                    host_meta.insert(key.fingerprint.clone(), details);
                }
                added = true;
            }
            if entries.get(host).is_some_and(Vec::is_empty) {
                entries.remove(host);
            }
            meta.retain(|_, m| !m.is_empty());
            added
        };
        if added {
            self.persist();
        }
        added
    }

    /// Drain the problems found when the store was loaded (newer format,
    /// corruption, salvage), for the startup recovery notice.
    pub fn take_load_warnings(&self) -> Vec<RecoveryWarning> {
        std::mem::take(&mut *self.load_warnings.lock().unwrap_or_else(|e| e.into_inner()))
    }

    /// Whether this store refuses to write its file (it is in a newer or
    /// unknown format, or corrupt and could not be backed up). Decisions still
    /// hold in memory for the session.
    #[cfg(test)]
    pub fn is_write_refused(&self) -> bool {
        self.write_refused
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_some()
    }

    /// Write the current entries to disk (no-op for an in-memory store, or when
    /// the file must not be overwritten — see [`trust_store_file::persist`]).
    fn persist(&self) {
        let Some(path) = &self.path else { return };
        let mut refused = self.write_refused.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(reason) = refused.as_ref() {
            warn!(path = %path.display(), "not persisting SSH trust store: {reason}");
            return;
        }
        let entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        match trust_store_file::persist(path, &entries, FILE_NAME) {
            Ok(()) => self.persist_meta(path, &entries),
            Err(PersistError::Refused(reason)) => {
                warn!(path = %path.display(), "not persisting SSH trust store: {reason}");
                *refused = Some(reason);
            }
            Err(PersistError::Io(e)) => {
                warn!(path = %path.display(), error = %e, "failed to persist SSH trust store");
            }
        }
    }

    /// Write the key details beside the store (#6968), keeping only keys that
    /// are still trusted. Best effort: details are display-only, so a failure
    /// is logged and never affects trust.
    fn persist_meta(&self, store_path: &Path, entries: &BTreeMap<String, Vec<String>>) {
        let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        meta.retain(|host, keys| {
            let Some(fps) = entries.get(host) else {
                return false;
            };
            keys.retain(|fp, _| fps.contains(fp));
            !keys.is_empty()
        });
        let meta_path = store_path.with_file_name(META_FILE_NAME);
        let json = match serde_json::to_string_pretty(&*meta) {
            Ok(json) => json,
            Err(e) => {
                warn!(error = %e, "cannot serialize SSH key details");
                return;
            }
        };
        if let Err(e) = crate::utils::fs::write_atomic(&meta_path, json) {
            warn!(path = %meta_path.display(), error = %e, "failed to persist SSH key details");
        }
    }
}

#[cfg(test)]
#[path = "ssh_trust_store_tests.rs"]
mod tests;
