//! Persisted per-host RDP server-certificate trust store (#1767).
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
//! ## On-disk format
//!
//! A single JSON object mapping host → the list of accepted fingerprints:
//!
//! ```json
//! { "server.example:3389": ["sha256:AB:CD:…", "sha256:12:34:…"] }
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

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;

use tracing::warn;

use super::trust_store_file::{self, PersistError};
use crate::connection::recovery::RecoveryWarning;

/// The trust-store file name inside the config directory.
const FILE_NAME: &str = "rdp_known_hosts.json";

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

/// A persisted per-host RDP certificate trust store.
///
/// Cheap to clone-share behind an `Arc`; all mutation goes through an internal
/// mutex and is written through to disk immediately (the store is tiny).
pub struct RdpTrustStore {
    /// Backing file, or `None` for an in-memory store (tests / no config dir).
    path: Option<PathBuf>,
    /// host → accepted fingerprints.
    entries: Mutex<BTreeMap<String, Vec<String>>>,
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
        Self {
            path: Some(path),
            entries: Mutex::new(loaded.entries),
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

    /// The fingerprints currently trusted for `host`, in stored order (empty
    /// when the host has none remembered). Used to show the previously-trusted
    /// certificate beside a *changed* one in the cert prompt (#6792), as the SSH
    /// host-key prompt does. Read from this store only, never from the server.
    pub fn fingerprints_for(&self, host: &str) -> Vec<String> {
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
    /// the session.
    pub fn remember(&self, host: &str, fingerprint: &str) {
        {
            let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
            let fps = entries.entry(host.to_string()).or_default();
            if fps.iter().any(|f| f == fingerprint) {
                return;
            }
            fps.push(fingerprint.to_string());
        }
        self.persist();
    }

    /// Snapshot every remembered host and its trusted fingerprints, for the
    /// trust-management settings UI (#1784). Cloned so callers never hold the
    /// lock; the store is tiny.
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

    /// Forget every fingerprint remembered for `host`, persisting immediately
    /// (#1784). Returns `true` when the host had remembered entries.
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
            Ok(()) => {}
            Err(PersistError::Refused(reason)) => {
                warn!(path = %path.display(), "not persisting RDP trust store: {reason}");
                *refused = Some(reason);
            }
            Err(PersistError::Io(e)) => {
                warn!(path = %path.display(), error = %e, "failed to persist RDP trust store");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FP_A: &str = "sha256:AA:BB:CC";
    const FP_B: &str = "sha256:11:22:33";

    #[test]
    fn unknown_host_prompts() {
        let store = RdpTrustStore::in_memory();
        assert_eq!(store.lookup("host:3389", FP_A), TrustLookup::Unknown);
    }

    #[test]
    fn remembered_fingerprint_is_trusted_silently() {
        let store = RdpTrustStore::in_memory();
        store.remember("host:3389", FP_A);
        assert_eq!(store.lookup("host:3389", FP_A), TrustLookup::Trusted);
        // A different host is still unknown.
        assert_eq!(store.lookup("other:3389", FP_A), TrustLookup::Unknown);
    }

    #[test]
    fn changed_fingerprint_is_flagged_as_mitm() {
        let store = RdpTrustStore::in_memory();
        store.remember("host:3389", FP_A);
        // Same host, different key → the changed/MITM case, not "unknown".
        assert_eq!(store.lookup("host:3389", FP_B), TrustLookup::Changed);
    }

    #[test]
    fn previous_fingerprints_only_on_a_changed_certificate() {
        let store = RdpTrustStore::in_memory();
        // First contact: nothing to compare against, never an invented prior.
        let first = store.lookup("host:3389", FP_A);
        assert_eq!(store.previous_fingerprints("host:3389", first), None);

        store.remember("host:3389", FP_A);
        // Trusted: no prompt, no prior.
        let trusted = store.lookup("host:3389", FP_A);
        assert_eq!(store.previous_fingerprints("host:3389", trusted), None);
        // Changed: the remembered fingerprint, read from the store (#6792).
        let changed = store.lookup("host:3389", FP_B);
        assert_eq!(
            store.previous_fingerprints("host:3389", changed),
            Some(vec![FP_A.to_string()])
        );
        // Another host's trust never leaks into this one's prior.
        assert!(store.fingerprints_for("other:3389").is_empty());
    }

    #[test]
    fn remember_is_idempotent_and_allows_rotation() {
        let store = RdpTrustStore::in_memory();
        store.remember("host:3389", FP_A);
        store.remember("host:3389", FP_A); // idempotent
        store.remember("host:3389", FP_B); // rotation: both now trusted
        assert_eq!(store.lookup("host:3389", FP_A), TrustLookup::Trusted);
        assert_eq!(store.lookup("host:3389", FP_B), TrustLookup::Trusted);
    }

    #[test]
    fn persists_and_reloads_across_instances() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().to_path_buf();
        {
            let store = RdpTrustStore::open(dir.clone());
            store.remember("host:3389", FP_A);
            assert_eq!(store.lookup("host:3389", FP_A), TrustLookup::Trusted);
        }
        // A fresh instance over the same directory sees the remembered trust.
        let reopened = RdpTrustStore::open(dir);
        assert_eq!(reopened.lookup("host:3389", FP_A), TrustLookup::Trusted);
        assert_eq!(reopened.lookup("host:3389", FP_B), TrustLookup::Changed);
    }

    /// The atomic write must leave only the store files behind — no leftover
    /// temporary write artifacts in the config directory.
    #[test]
    fn persist_leaves_no_stray_files() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().to_path_buf();
        let store = RdpTrustStore::open(dir.clone());
        store.remember("host:3389", FP_A);
        store.remember("host:3389", FP_B);

        let mut names: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        // The store file plus its format-version sidecar (#2745), nothing else.
        assert_eq!(
            names,
            vec![FILE_NAME.to_string(), format!("{FILE_NAME}.version")],
            "atomic persist must leave only the store file and its sidecar, got {names:?}"
        );
    }

    #[test]
    fn corrupt_file_starts_empty() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().to_path_buf();
        std::fs::write(dir.join(FILE_NAME), b"not json").unwrap();
        let store = RdpTrustStore::open(dir);
        assert_eq!(store.lookup("host:3389", FP_A), TrustLookup::Unknown);
    }

    #[test]
    fn entries_returns_snapshot_of_all_hosts() {
        let store = RdpTrustStore::in_memory();
        store.remember("a:3389", FP_A);
        store.remember("a:3389", FP_B);
        store.remember("b:3389", FP_A);
        let entries = store.entries();
        assert_eq!(entries.len(), 2);
        assert_eq!(
            entries.get("a:3389").unwrap(),
            &vec![FP_A.to_string(), FP_B.to_string()]
        );
        assert_eq!(entries.get("b:3389").unwrap(), &vec![FP_A.to_string()]);
    }

    #[test]
    fn forget_fingerprint_removes_one_and_keeps_others() {
        let store = RdpTrustStore::in_memory();
        store.remember("a:3389", FP_A);
        store.remember("a:3389", FP_B);
        assert!(store.forget_fingerprint("a:3389", FP_A));
        // The revoked key is now the changed/MITM case; the sibling still trusts.
        assert_eq!(store.lookup("a:3389", FP_A), TrustLookup::Changed);
        assert_eq!(store.lookup("a:3389", FP_B), TrustLookup::Trusted);
    }

    #[test]
    fn forgetting_last_fingerprint_drops_host_and_reprompts() {
        let store = RdpTrustStore::in_memory();
        store.remember("a:3389", FP_A);
        assert!(store.forget_fingerprint("a:3389", FP_A));
        // Host is gone entirely: the next contact is first contact, not "changed".
        assert_eq!(store.lookup("a:3389", FP_A), TrustLookup::Unknown);
        assert!(store.entries().is_empty());
    }

    #[test]
    fn forget_fingerprint_returns_false_when_absent() {
        let store = RdpTrustStore::in_memory();
        store.remember("a:3389", FP_A);
        assert!(!store.forget_fingerprint("a:3389", FP_B));
        assert!(!store.forget_fingerprint("missing:3389", FP_A));
        // The untouched entry is still trusted.
        assert_eq!(store.lookup("a:3389", FP_A), TrustLookup::Trusted);
    }

    #[test]
    fn forget_host_removes_all_fingerprints() {
        let store = RdpTrustStore::in_memory();
        store.remember("a:3389", FP_A);
        store.remember("a:3389", FP_B);
        assert!(store.forget_host("a:3389"));
        assert_eq!(store.lookup("a:3389", FP_A), TrustLookup::Unknown);
        // Idempotent: forgetting an already-forgotten host removes nothing.
        assert!(!store.forget_host("a:3389"));
    }

    #[test]
    fn revocations_persist_across_instances() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().to_path_buf();
        {
            let store = RdpTrustStore::open(dir.clone());
            store.remember("a:3389", FP_A);
            store.remember("a:3389", FP_B);
            store.remember("b:3389", FP_A);
            assert!(store.forget_fingerprint("a:3389", FP_A));
            assert!(store.forget_host("b:3389"));
        }
        // A fresh instance over the same directory sees the revocations.
        let reopened = RdpTrustStore::open(dir);
        assert_eq!(reopened.lookup("a:3389", FP_A), TrustLookup::Changed);
        assert_eq!(reopened.lookup("a:3389", FP_B), TrustLookup::Trusted);
        assert_eq!(reopened.lookup("b:3389", FP_A), TrustLookup::Unknown);
    }
}
