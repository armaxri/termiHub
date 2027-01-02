//! Persisted per-server RDP server-certificate trust store (#1767, #10137).
//!
//! The SSH `known_hosts` analogue for RDP: it remembers the SHA-256 public-key
//! fingerprints a user has chosen to trust for a given host, so a subsequent
//! connect to a remembered host does not re-prompt, and a *changed* fingerprint
//! for a previously-trusted host is flagged as a possible man-in-the-middle.
//!
//! The store lives on the **host** (not the sidecar) because only the host knows
//! the config directory — including portable mode. The RDP sidecar merely relays
//! the fingerprint; the [`GraphicalSessionManager`](super::graphical_manager)
//! consults this store to decide whether to auto-accept, prompt, or warn.
//!
//! ## Keyed per host and port (#10137)
//!
//! Trust is keyed per server, the way SSH's trust store keys host keys: the
//! bare host on the default RDP port 3389, and `host:port` on any other port
//! (the same `host:port` form as the SSH store). Build a key with
//! [`trust_key`]; every method also accepts `host:3389` and reads it as the
//! bare host ([`canonical_key`]), so one server never has two keys. A
//! certificate trusted on one port therefore never covers another port of the
//! same host: that is a first contact and asks again.
//!
//! Stores written before #10137 keyed certificates by the bare host (which
//! then covered every port). Loading migrates them in place: a bare-host entry
//! stays trusted for the default port, and a `host:3389` entry is merged into
//! the bare host's. The file keeps its shape and version (it is still a flat
//! `key → fingerprints` map an older build reads), so the migration needs no
//! format bump; the next write stores the migrated keys.
//!
//! ## On-disk format
//!
//! A single JSON object mapping the trust key → the list of accepted
//! fingerprints:
//!
//! ```json
//! { "server.example": ["sha256:AB:CD:…"], "lab.example:3390": ["sha256:12:34:…"] }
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
//! ## Certificate details (#8656)
//!
//! The settings page shows when each remembered certificate was trusted and
//! its subject. Those details live in a second file,
//! `rdp_known_hosts.meta.json`, exactly as the SSH store keeps its key details
//! in `ssh_known_hosts.meta.json`:
//!
//! ```json
//! { "server.example": { "sha256:AB:CD:…": { "subject": "CN=server.example",
//!                                                "added_at": "2026-12-25T10:00:00Z" } } }
//! ```
//!
//! The trust file itself is untouched, so every existing store loads unchanged
//! and older builds keep reading it. The details are display-only: they never
//! decide trust. A certificate without details (remembered before this change,
//! or by an older build) shows without them; a missing or unreadable details
//! file starts empty. Details of a certificate no longer trusted are dropped
//! when it is forgotten.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tracing::warn;

use super::trust_store_file::{self, PersistError};
use crate::connection::recovery::RecoveryWarning;

/// The trust-store file name inside the config directory.
const FILE_NAME: &str = "rdp_known_hosts.json";

/// The certificate-details file name inside the config directory (#8656).
pub(crate) const META_FILE_NAME: &str = "rdp_known_hosts.meta.json";

/// The default RDP port (#10137): trust on it is keyed by the bare host.
pub const DEFAULT_RDP_PORT: u16 = 3389;

/// The trust-store key of the RDP server at `host`:`port` (#10137): the bare
/// host on [`DEFAULT_RDP_PORT`], else `host:port` as the SSH trust store
/// writes it. The certificate prompt's Host fact and Settings ▸ Trusted hosts
/// show this key.
pub fn trust_key(host: &str, port: u16) -> String {
    if port == DEFAULT_RDP_PORT {
        host.to_string()
    } else {
        format!("{host}:{port}")
    }
}

/// The port an RDP connection's `settings` dial (#10137): its `port` as a
/// number or numeric string, else [`DEFAULT_RDP_PORT`] (as the connect does
/// when it is absent). Never invents another port.
pub fn settings_port(settings: &serde_json::Value) -> u16 {
    let port = match settings.get("port") {
        Some(serde_json::Value::Number(n)) => n.as_u64(),
        Some(serde_json::Value::String(s)) => s.trim().parse::<u64>().ok(),
        _ => None,
    };
    port.and_then(|p| u16::try_from(p).ok())
        .filter(|p| *p != 0)
        .unwrap_or(DEFAULT_RDP_PORT)
}

/// `key` with an explicit default port dropped (#10137): `host:3389` is the
/// bare `host`. A key with more than one colon is an IPv6 address and is kept
/// whole, so `2001:db8::3389` is never cut.
pub fn canonical_key(key: &str) -> String {
    match key.rsplit_once(':') {
        Some((host, port))
            if !host.is_empty()
                && !host.contains(':')
                && port.parse::<u16>() == Ok(DEFAULT_RDP_PORT) =>
        {
            host.to_string()
        }
        _ => key.to_string(),
    }
}

/// Migrate entries loaded from a pre-#10137 store (#10137): every key to its
/// [`canonical_key`], merging a `host:3389` entry into the bare host's and
/// keeping each fingerprint once, in stored order (bare host first).
fn migrate_entries(entries: BTreeMap<String, Vec<String>>) -> BTreeMap<String, Vec<String>> {
    let mut out: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let (bare, explicit): (Vec<_>, Vec<_>) = entries
        .into_iter()
        .partition(|(key, _)| canonical_key(key) == *key);
    for (key, fps) in bare.into_iter().chain(explicit) {
        let merged = out.entry(canonical_key(&key)).or_default();
        for fp in fps {
            if !merged.contains(&fp) {
                merged.push(fp);
            }
        }
    }
    out
}

/// Migrate loaded certificate details the same way as the entries (#10137);
/// on a clash the bare host's details win.
fn migrate_meta(meta: CertMeta) -> CertMeta {
    let mut out = CertMeta::new();
    let (bare, explicit): (Vec<_>, Vec<_>) = meta
        .into_iter()
        .partition(|(key, _)| canonical_key(key) == *key);
    for (key, certs) in bare.into_iter().chain(explicit) {
        let merged = out.entry(canonical_key(&key)).or_default();
        for (fp, details) in certs {
            merged.entry(fp).or_insert(details);
        }
    }
    out
}

/// Display details of one remembered certificate (#8656). Both fields are
/// optional so a certificate remembered before details existed needs no
/// migration.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CertDetails {
    /// The certificate subject as the server presented it, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subject: Option<String>,
    /// When the certificate was trusted, as an RFC 3339 UTC timestamp.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub added_at: Option<String>,
}

/// `host:port` → fingerprint → details.
pub(crate) type CertMeta = BTreeMap<String, BTreeMap<String, CertDetails>>;

/// One remembered certificate with its details, for the settings UI (#8656).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrustedCert {
    /// The SHA-256 public-key fingerprint.
    pub fingerprint: String,
    /// The certificate subject, when known.
    pub subject: Option<String>,
    /// When the certificate was trusted (RFC 3339), when known.
    pub added_at: Option<String>,
}

/// The current time as the RFC 3339 UTC timestamp stored in `added_at`.
fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

/// Load the certificate-details file. Never fails: details are display-only,
/// so a missing or unreadable file starts empty (logged) rather than blocking
/// trust.
pub(crate) fn load_meta(path: &Path) -> CertMeta {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return CertMeta::new(),
        Err(e) => {
            warn!(path = %path.display(), error = %e, "cannot read RDP certificate details");
            return CertMeta::new();
        }
    };
    serde_json::from_slice(&bytes).unwrap_or_else(|e| {
        warn!(path = %path.display(), error = %e, "ignoring unreadable RDP certificate details");
        CertMeta::new()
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

/// A persisted per-server (host and port) RDP certificate trust store.
///
/// Cheap to clone-share behind an `Arc`; all mutation goes through an internal
/// mutex and is written through to disk immediately (the store is tiny).
pub struct RdpTrustStore {
    /// Backing file, or `None` for an in-memory store (tests / no config dir).
    path: Option<PathBuf>,
    /// host → accepted fingerprints.
    entries: Mutex<BTreeMap<String, Vec<String>>>,
    /// Display details per remembered certificate (#8656), persisted beside
    /// the store.
    meta: Mutex<CertMeta>,
    /// The clock stamping `added_at` (a seam for tests).
    now: fn() -> String,
    /// `Some(reason)` when the file on disk must never be written by this
    /// build (newer/unknown format, or corrupt and not backed up) — #2745.
    write_refused: Mutex<Option<String>>,
    /// Problems found when the file was loaded, drained once at startup.
    load_warnings: Mutex<Vec<RecoveryWarning>>,
}

impl RdpTrustStore {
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
        let meta = migrate_meta(load_meta(&config_dir.join(META_FILE_NAME)));
        Self {
            path: Some(path),
            entries: Mutex::new(migrate_entries(loaded.entries)),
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
            meta: Mutex::new(CertMeta::new()),
            now: now_rfc3339,
            write_refused: Mutex::new(None),
            load_warnings: Mutex::new(Vec::new()),
        }
    }

    /// Classify a presented `fingerprint` for `host` against what is remembered.
    pub fn lookup(&self, host: &str, fingerprint: &str) -> TrustLookup {
        let host = &canonical_key(host);
        let entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        match entries.get(host) {
            Some(fps) if fps.iter().any(|f| f == fingerprint) => TrustLookup::Trusted,
            Some(fps) if !fps.is_empty() => TrustLookup::Changed,
            _ => TrustLookup::Unknown,
        }
    }

    /// The fingerprints currently trusted for `host`, in stored order (empty
    /// when the host has none remembered). Used to show the previously-trusted
    /// certificate beside a *changed* one in the cert prompt (#6792), as the SSH
    /// host-key prompt does. Read from this store only, never from the server.
    pub fn fingerprints_for(&self, host: &str) -> Vec<String> {
        let host = &canonical_key(host);
        self.entries
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(host)
            .cloned()
            .unwrap_or_default()
    }

    /// The previously-trusted fingerprints to show for a prompt classified as
    /// `lookup` (#6792): the remembered ones on [`TrustLookup::Changed`], else
    /// `None` (first contact has nothing to compare against). Never invents one:
    /// an empty list is `None`.
    pub fn previous_fingerprints(&self, host: &str, lookup: TrustLookup) -> Option<Vec<String>> {
        if lookup != TrustLookup::Changed {
            return None;
        }
        let fps = self.fingerprints_for(host);
        (!fps.is_empty()).then_some(fps)
    }

    /// Remember `fingerprint` as trusted for `host` and persist immediately.
    ///
    /// Idempotent: remembering an already-trusted pair is a no-op. Persistence
    /// failures are logged, not surfaced — the in-memory decision still holds for
    /// the session. The date it was trusted is recorded (#8656).
    pub fn remember(&self, host: &str, fingerprint: &str) {
        self.remember_cert(host, fingerprint, None);
    }

    /// Remember `fingerprint` as trusted for `host` and persist immediately,
    /// recording the certificate subject and the date it was trusted for the
    /// settings UI (#8656). Idempotent: remembering an already-trusted
    /// certificate again keeps its date and only fills a missing subject.
    /// Persistence failures are logged, not surfaced.
    pub fn remember_cert(&self, host: &str, fingerprint: &str, subject: Option<&str>) {
        let host = &canonical_key(host);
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
            if details.subject.is_none() {
                if let Some(s) = subject.filter(|s| !s.is_empty()) {
                    details.subject = Some(s.to_string());
                    changed = true;
                }
            }
            if !changed {
                return;
            }
        }
        self.persist();
    }

    /// Every remembered host with its certificates and their details, for the
    /// trust-management settings UI (#8656). Certificates keep their stored
    /// order; one without recorded details has `None` for them.
    pub fn trusted_certs(&self) -> BTreeMap<String, Vec<TrustedCert>> {
        let entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        let meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        entries
            .iter()
            .map(|(host, fps)| {
                let certs = fps
                    .iter()
                    .map(|fp| {
                        let details = meta.get(host).and_then(|m| m.get(fp));
                        TrustedCert {
                            fingerprint: fp.clone(),
                            subject: details.and_then(|d| d.subject.clone()),
                            added_at: details.and_then(|d| d.added_at.clone()),
                        }
                    })
                    .collect();
                (host.clone(), certs)
            })
            .collect()
    }

    /// The certificates remembered for `host` with their details (#8656);
    /// empty when the host has none.
    #[cfg(test)]
    pub fn certs_for(&self, host: &str) -> Vec<TrustedCert> {
        self.trusted_certs()
            .remove(&canonical_key(host))
            .unwrap_or_default()
    }

    /// Use `now` to stamp `added_at` (tests).
    #[cfg(test)]
    pub fn with_clock(mut self, now: fn() -> String) -> Self {
        self.now = now;
        self
    }

    /// Snapshot every remembered host and its trusted fingerprints, for the
    /// trust-management settings UI (#1784). Cloned so callers never hold the
    /// lock; the store is tiny.
    #[cfg(test)]
    pub fn entries(&self) -> BTreeMap<String, Vec<String>> {
        self.entries
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// Forget a single `fingerprint` for `host`, persisting immediately (#1784).
    ///
    /// When the host's last fingerprint is removed the host entry is dropped
    /// entirely, so a subsequent connect is treated as first contact (prompt)
    /// rather than a changed key. Returns `true` when something was removed.
    pub fn forget_fingerprint(&self, host: &str, fingerprint: &str) -> bool {
        let host = &canonical_key(host);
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
            if removed {
                self.drop_details(host, Some(fingerprint));
            }
            removed
        };
        if removed {
            self.persist();
        }
        removed
    }

    /// Forget every fingerprint remembered for `host`, persisting immediately
    /// (#1784). Returns `true` when the host had remembered entries.
    pub fn forget_host(&self, host: &str) -> bool {
        let host = &canonical_key(host);
        let removed = {
            let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
            let removed = entries.remove(host).is_some();
            if removed {
                self.drop_details(host, None);
            }
            removed
        };
        if removed {
            self.persist();
        }
        removed
    }

    /// Put forgotten `certs` back for `host` exactly as they were listed, with
    /// their subject and original trusted-on date, and persist (#10126): the
    /// Undo of a forget on Settings ▸ Trusted hosts. A certificate trusted
    /// already is left as it is; the others are appended. Returns `true` when
    /// something was added.
    pub fn restore_certs(&self, host: &str, certs: &[TrustedCert]) -> bool {
        let host = &canonical_key(host);
        let added = {
            let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
            let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
            let mut added = false;
            for cert in certs {
                let fps = entries.entry(host.to_string()).or_default();
                if fps.iter().any(|f| f == &cert.fingerprint) {
                    continue;
                }
                fps.push(cert.fingerprint.clone());
                let details = CertDetails {
                    subject: cert.subject.clone(),
                    added_at: cert.added_at.clone(),
                };
                let host_meta = meta.entry(host.to_string()).or_default();
                if details == CertDetails::default() {
                    host_meta.remove(&cert.fingerprint);
                } else {
                    host_meta.insert(cert.fingerprint.clone(), details);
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

    /// Drop the details of one forgotten certificate of `host`, or of all its
    /// certificates when `fingerprint` is `None` (#8656).
    fn drop_details(&self, host: &str, fingerprint: Option<&str>) {
        let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        match fingerprint {
            Some(fp) => {
                if let Some(certs) = meta.get_mut(host) {
                    certs.remove(fp);
                    if certs.is_empty() {
                        meta.remove(host);
                    }
                }
            }
            None => {
                meta.remove(host);
            }
        }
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
            warn!(path = %path.display(), "not persisting RDP trust store: {reason}");
            return;
        }
        let entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        match trust_store_file::persist(path, &entries, FILE_NAME) {
            Ok(()) => self.persist_meta(path, &entries),
            Err(PersistError::Refused(reason)) => {
                warn!(path = %path.display(), "not persisting RDP trust store: {reason}");
                *refused = Some(reason);
            }
            Err(PersistError::Io(e)) => {
                warn!(path = %path.display(), error = %e, "failed to persist RDP trust store");
            }
        }
    }

    /// Write the certificate details beside the store (#8656), keeping only
    /// certificates that are still trusted. Best effort: details are
    /// display-only, so a failure is logged and never affects trust.
    fn persist_meta(&self, store_path: &Path, entries: &BTreeMap<String, Vec<String>>) {
        let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        meta.retain(|host, certs| {
            let Some(fps) = entries.get(host) else {
                return false;
            };
            certs.retain(|fp, _| fps.contains(fp));
            !certs.is_empty()
        });
        let meta_path = store_path.with_file_name(META_FILE_NAME);
        let json = match serde_json::to_string_pretty(&*meta) {
            Ok(json) => json,
            Err(e) => {
                warn!(error = %e, "cannot serialize RDP certificate details");
                return;
            }
        };
        if let Err(e) = crate::utils::fs::write_atomic(&meta_path, json) {
            warn!(path = %meta_path.display(), error = %e, "failed to persist RDP certificate details");
        }
    }
}

#[cfg(test)]
#[path = "rdp_trust_store_details_tests.rs"]
mod details_tests;

#[cfg(test)]
#[path = "rdp_trust_store_port_tests.rs"]
mod port_tests;

#[cfg(test)]
mod tests {
    use super::*;

    const FP_A: &str = "sha256:AA:BB:CC";
    const FP_B: &str = "sha256:11:22:33";

    #[test]
    fn unknown_host_prompts() {
        let store = RdpTrustStore::in_memory();
        assert_eq!(store.lookup("host", FP_A), TrustLookup::Unknown);
    }

    #[test]
    fn remembered_fingerprint_is_trusted_silently() {
        let store = RdpTrustStore::in_memory();
        store.remember("host", FP_A);
        assert_eq!(store.lookup("host", FP_A), TrustLookup::Trusted);
        // A different host is still unknown.
        assert_eq!(store.lookup("other", FP_A), TrustLookup::Unknown);
    }

    #[test]
    fn changed_fingerprint_is_flagged_as_mitm() {
        let store = RdpTrustStore::in_memory();
        store.remember("host", FP_A);
        // Same host, different key → the changed/MITM case, not "unknown".
        assert_eq!(store.lookup("host", FP_B), TrustLookup::Changed);
    }

    #[test]
    fn previous_fingerprints_only_on_a_changed_certificate() {
        let store = RdpTrustStore::in_memory();
        // First contact: nothing to compare against, never an invented prior.
        let first = store.lookup("host", FP_A);
        assert_eq!(store.previous_fingerprints("host", first), None);

        store.remember("host", FP_A);
        // Trusted: no prompt, no prior.
        let trusted = store.lookup("host", FP_A);
        assert_eq!(store.previous_fingerprints("host", trusted), None);
        // Changed: the remembered fingerprint, read from the store (#6792).
        let changed = store.lookup("host", FP_B);
        assert_eq!(
            store.previous_fingerprints("host", changed),
            Some(vec![FP_A.to_string()])
        );
        // Another host's trust never leaks into this one's prior.
        assert!(store.fingerprints_for("other").is_empty());
    }

    #[test]
    fn remember_is_idempotent_and_allows_rotation() {
        let store = RdpTrustStore::in_memory();
        store.remember("host", FP_A);
        store.remember("host", FP_A); // idempotent
        store.remember("host", FP_B); // rotation: both now trusted
        assert_eq!(store.lookup("host", FP_A), TrustLookup::Trusted);
        assert_eq!(store.lookup("host", FP_B), TrustLookup::Trusted);
    }

    #[test]
    fn persists_and_reloads_across_instances() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().to_path_buf();
        {
            let store = RdpTrustStore::open(dir.clone());
            store.remember("host", FP_A);
            assert_eq!(store.lookup("host", FP_A), TrustLookup::Trusted);
        }
        // A fresh instance over the same directory sees the remembered trust.
        let reopened = RdpTrustStore::open(dir);
        assert_eq!(reopened.lookup("host", FP_A), TrustLookup::Trusted);
        assert_eq!(reopened.lookup("host", FP_B), TrustLookup::Changed);
    }

    /// The atomic write must leave only the store files behind — no leftover
    /// temporary write artifacts in the config directory.
    #[test]
    fn persist_leaves_no_stray_files() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().to_path_buf();
        let store = RdpTrustStore::open(dir.clone());
        store.remember("host", FP_A);
        store.remember("host", FP_B);

        let mut names: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        // The store file, its details file (#8656) and its format-version
        // sidecar (#2745), nothing else.
        assert_eq!(
            names,
            vec![
                FILE_NAME.to_string(),
                format!("{FILE_NAME}.version"),
                META_FILE_NAME.to_string(),
            ],
            "atomic persist must leave only the store files, got {names:?}"
        );
    }

    #[test]
    fn corrupt_file_starts_empty() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().to_path_buf();
        std::fs::write(dir.join(FILE_NAME), b"not json").unwrap();
        let store = RdpTrustStore::open(dir);
        assert_eq!(store.lookup("host", FP_A), TrustLookup::Unknown);
    }

    #[test]
    fn entries_returns_snapshot_of_all_hosts() {
        let store = RdpTrustStore::in_memory();
        store.remember("a", FP_A);
        store.remember("a", FP_B);
        store.remember("b", FP_A);
        let entries = store.entries();
        assert_eq!(entries.len(), 2);
        assert_eq!(
            entries.get("a").unwrap(),
            &vec![FP_A.to_string(), FP_B.to_string()]
        );
        assert_eq!(entries.get("b").unwrap(), &vec![FP_A.to_string()]);
    }

    #[test]
    fn forget_fingerprint_removes_one_and_keeps_others() {
        let store = RdpTrustStore::in_memory();
        store.remember("a", FP_A);
        store.remember("a", FP_B);
        assert!(store.forget_fingerprint("a", FP_A));
        // The revoked key is now the changed/MITM case; the sibling still trusts.
        assert_eq!(store.lookup("a", FP_A), TrustLookup::Changed);
        assert_eq!(store.lookup("a", FP_B), TrustLookup::Trusted);
    }

    #[test]
    fn forgetting_last_fingerprint_drops_host_and_reprompts() {
        let store = RdpTrustStore::in_memory();
        store.remember("a", FP_A);
        assert!(store.forget_fingerprint("a", FP_A));
        // Host is gone entirely: the next contact is first contact, not "changed".
        assert_eq!(store.lookup("a", FP_A), TrustLookup::Unknown);
        assert!(store.entries().is_empty());
    }

    #[test]
    fn forget_fingerprint_returns_false_when_absent() {
        let store = RdpTrustStore::in_memory();
        store.remember("a", FP_A);
        assert!(!store.forget_fingerprint("a", FP_B));
        assert!(!store.forget_fingerprint("missing", FP_A));
        // The untouched entry is still trusted.
        assert_eq!(store.lookup("a", FP_A), TrustLookup::Trusted);
    }

    #[test]
    fn forget_host_removes_all_fingerprints() {
        let store = RdpTrustStore::in_memory();
        store.remember("a", FP_A);
        store.remember("a", FP_B);
        assert!(store.forget_host("a"));
        assert_eq!(store.lookup("a", FP_A), TrustLookup::Unknown);
        // Idempotent: forgetting an already-forgotten host removes nothing.
        assert!(!store.forget_host("a"));
    }

    #[test]
    fn revocations_persist_across_instances() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().to_path_buf();
        {
            let store = RdpTrustStore::open(dir.clone());
            store.remember("a", FP_A);
            store.remember("a", FP_B);
            store.remember("b", FP_A);
            assert!(store.forget_fingerprint("a", FP_A));
            assert!(store.forget_host("b"));
        }
        // A fresh instance over the same directory sees the revocations.
        let reopened = RdpTrustStore::open(dir);
        assert_eq!(reopened.lookup("a", FP_A), TrustLookup::Changed);
        assert_eq!(reopened.lookup("a", FP_B), TrustLookup::Trusted);
        assert_eq!(reopened.lookup("b", FP_A), TrustLookup::Unknown);
    }
}
