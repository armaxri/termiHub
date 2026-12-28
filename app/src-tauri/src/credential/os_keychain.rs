use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use termihub_core::util::quote_name::quote_name;

use anyhow::{anyhow, Context, Result};
use keyring_core::{Entry, Error as KeyringError};
use tracing::{debug, info, warn};
use zeroize::Zeroize;

use super::keychain_error;
use super::keychain_index::KeychainKeyIndex;
use super::keychain_namespace::{KeychainNamespace, IS_ISOLATED_BUILD};
use super::keychain_unread::{PlatformUnreadItems, UnreadItems};
use super::keyring_backend::open_entry;
use super::keyring_thread::off_runtime;
use super::read_error::{CredentialReadErrorKind, StoreReadFailure};
use super::types::{CredentialKey, CredentialStoreStatus, CredentialType};
use super::CredentialStore;

/// Base service name under which all termiHub credentials are stored in the
/// native OS credential store. Combined with the per-credential account name it
/// forms a unique keychain entry. Used as-is by release builds; dev and
/// test-instance builds suffix it (see [`KeychainNamespace`], #5478).
const SERVICE_NAME: &str = "termiHub";

/// Service name of the keys that seal a backup restore's deferred credential
/// import (#4414). Distinct from [`SERVICE_NAME`], so a seal key is never
/// mistaken for a credential. Namespaced like [`SERVICE_NAME`].
const RESTORE_SEAL_SERVICE: &str = "termiHub-backup-restore";

/// Account of the item [`OsKeychainStore::status`] looks up to learn whether
/// the platform store can be reached (#6964). Never written, so the lookup
/// finds nothing and reads no secret.
const REACHABILITY_PROBE_ACCOUNT: &str = "termihub-reachability-probe";

/// Whether [`OsKeychainStore::status`] probes the platform store before any
/// keychain operation told it whether the store is reachable. Not on macOS:
/// the login keychain always exists there, and a lookup while it is locked
/// would show an unlock prompt at startup. Its status follows the outcome of
/// real reads and writes instead.
const PROBES_REACHABILITY: bool = !cfg!(target_os = "macos");

/// How long an unreachable platform store is reported before it is probed
/// again, so a Secret Service that starts later is picked up.
const UNREACHABLE_RECHECK: Duration = Duration::from_secs(10);

/// What the store knows about whether the platform store can be reached.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Reachability {
    /// Nothing observed yet.
    Unknown,
    /// The last keychain call reached the platform store.
    Reachable,
    /// The platform store could not be reached, as of this instant.
    Unreachable(Instant),
}

/// How the store treats OS keychain items it has no record of in its key
/// index (#5527).
///
/// It matters only on the macOS keychain (see `keychain_unread`), where an
/// item trusts only the build that wrote it: anywhere else (and with the
/// `keyring` mock) both policies behave like [`ItemPolicy::Release`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ItemPolicy {
    /// The installed app. Items the index does not list may be the user's
    /// own, written by an older version: they are read (and so can prompt),
    /// and seeding adopts them. A write that an item this build may not read
    /// blocks replaces that item with the value being saved.
    Release,
    /// A dev or test-instance build (`IS_ISOLATED_BUILD`). Its namespace is
    /// shared by every build and profile of one checkout, so an item the
    /// index does not list belongs to another build or profile: it reads as
    /// absent without a keychain read, is never deleted, and a write
    /// replaces any item without reading it. So a rebuilt dev build with a
    /// fresh profile never sees an access prompt for an earlier build's item.
    Isolated,
}

impl ItemPolicy {
    /// The policy of the running build.
    fn current() -> Self {
        if IS_ISOLATED_BUILD {
            Self::Isolated
        } else {
            Self::Release
        }
    }
}

/// Credential store backed by the native OS credential store via
/// [`keyring-core`](https://crates.io/crates/keyring-core) and the platform
/// store of `keyring_backend`.
///
/// Maps to the macOS Keychain, the Windows Credential Manager, and the Linux
/// Secret Service depending on the platform. Each credential is stored as a
/// keychain entry keyed by a fixed service name ([`SERVICE_NAME`]) and an
/// account name derived from the [`CredentialKey`] (`"<connection-id>:<type>"`).
///
/// Unlike [`MasterPasswordStore`](super::MasterPasswordStore), there is no
/// in-app lock state: the OS store manages access (and may prompt the user).
/// The store reports [`CredentialStoreStatus::Unlocked`] unless the platform
/// store cannot be reached (no Secret Service on Linux, no keychain), which
/// it reports as [`CredentialStoreStatus::Unavailable`] (#6964).
///
/// Resolved [`keyring_core::Entry`] handles are cached per account name. A
/// single `Entry` is reused across `get`/`set`/`remove` for the same
/// credential; an `Entry` is just a lightweight handle.
///
/// Each keyring call runs through `off_runtime`, since the store is also used
/// from async commands and a keyring call on a Tokio worker panics on Linux
/// (see `keyring_thread`).
///
/// The native stores cannot be enumerated, so the store keeps a
/// [`KeychainKeyIndex`] of the key **names** it has written (never values):
/// a key is added once its keychain write succeeded and removed only once its
/// keychain delete succeeded. [`list_keys`](CredentialStore::list_keys) reads
/// the index without reading the keychain (a read that finds an item gone
/// prunes it), and an on-demand seed before an export or store switch
/// records older items; that is what lets a vault
/// export and a store switch find every stored credential (#3434, #3844).
pub struct OsKeychainStore {
    entries: Mutex<HashMap<String, Arc<Entry>>>,
    index: KeychainKeyIndex,
    /// Keychain service of the credentials: [`SERVICE_NAME`] in this build's
    /// [`KeychainNamespace`] (a throwaway name in the real-keychain tests).
    service: String,
    /// Keychain service of the backup-restore seal keys
    /// ([`RESTORE_SEAL_SERVICE`]), or `None` to import a restore right away.
    /// Injected by the constructor (see `with_index_and_seal`).
    seal_service: Option<String>,
    /// How items the index does not list are treated ([`ItemPolicy`]).
    policy: ItemPolicy,
    /// Deletes an item without reading it (the macOS keychain only).
    unread: Box<dyn UnreadItems>,
    /// Whether the platform store was reachable at the last keychain call.
    reachability: Mutex<Reachability>,
    /// Whether [`CredentialStore::status`] may probe the platform store
    /// ([`PROBES_REACHABILITY`]; injectable so both arms are tested).
    probes_reachability: bool,
    /// Every seal-key id handed out, so the opt-in real-keychain tests can
    /// delete each one they created even when an assertion fails (#4659).
    #[cfg(test)]
    issued_seal_ids: Mutex<Vec<String>>,
}

impl Default for OsKeychainStore {
    fn default() -> Self {
        Self::new()
    }
}

impl OsKeychainStore {
    /// Create a new OS keychain store whose key index lives in memory only.
    /// A backup restore into it defers its credential import (see
    /// [`Self::with_index_and_seal`]).
    pub fn new() -> Self {
        Self::with_index_and_seal(
            KeychainKeyIndex::in_memory(),
            Some(KeychainNamespace::current().name(RESTORE_SEAL_SERVICE)),
        )
    }

    /// Create a new OS keychain store whose key index is persisted at
    /// `index_path` (see [`KeychainKeyIndex`]). This is the shipped store: a
    /// backup restore into it defers its credential import.
    pub fn with_index_file(index_path: PathBuf) -> Self {
        Self::with_index_and_seal(
            KeychainKeyIndex::load(index_path),
            Some(KeychainNamespace::current().name(RESTORE_SEAL_SERVICE)),
        )
    }

    /// Create a store with an explicit key index and backup-restore seal
    /// service (#5163).
    ///
    /// `seal_service` is the keychain service of the keys that seal a backup
    /// restore's deferred credential import (#4414): `Some` defers the import
    /// (the shipped behaviour, under `RESTORE_SEAL_SERVICE`); `None` makes
    /// [`restore_seal_slot`](CredentialStore::restore_seal_slot) return `None`,
    /// so a restore imports its credentials right away. The choice is injected
    /// here rather than derived from the build, so the tested store is the
    /// shipped one.
    pub fn with_index_and_seal(index: KeychainKeyIndex, seal_service: Option<String>) -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
            index,
            service: KeychainNamespace::current().name(SERVICE_NAME),
            seal_service,
            policy: ItemPolicy::current(),
            unread: Box::new(PlatformUnreadItems),
            reachability: Mutex::new(Reachability::Unknown),
            probes_reachability: PROBES_REACHABILITY,
            #[cfg(test)]
            issued_seal_ids: Mutex::new(Vec::new()),
        }
    }

    /// Use `policy` instead of the build's own, so tests cover both arms.
    // Only the macOS-gated keychain tests use it.
    #[cfg(all(test, target_os = "macos"))]
    pub(crate) fn set_item_policy_for_test(&mut self, policy: ItemPolicy) {
        self.policy = policy;
    }

    /// Replace the platform's [`UnreadItems`], so the `keyring` mock tests
    /// can exercise the paths that need it.
    // Only the macOS-gated keychain tests use it.
    #[cfg(all(test, target_os = "macos"))]
    pub(crate) fn set_unread_items_for_test(&mut self, unread: Box<dyn UnreadItems>) {
        self.unread = unread;
    }

    /// Probe the platform store on [`CredentialStore::status`] or not,
    /// instead of the platform's choice, so tests cover both arms.
    #[cfg(test)]
    pub(crate) fn set_probes_reachability_for_test(&mut self, probes: bool) {
        self.probes_reachability = probes;
    }

    /// Record what a keychain call that returned `result` says about whether
    /// the platform store can be reached. A missing item or an access denial
    /// still reached it.
    fn observe<T>(&self, result: &std::result::Result<T, KeyringError>) {
        let next = match result {
            Err(e) if keychain_error::is_unavailable(e) => {
                Reachability::Unreachable(Instant::now())
            }
            _ => Reachability::Reachable,
        };
        *self.reachability.lock().unwrap_or_else(|e| e.into_inner()) = next;
    }

    /// The handle of the [`REACHABILITY_PROBE_ACCOUNT`] item.
    pub(crate) fn probe_entry(&self) -> Result<Arc<Entry>> {
        self.entry_for_account(REACHABILITY_PROBE_ACCOUNT)
    }

    /// Look up the probe item, which never exists, and record whether the
    /// platform store answered (#6964). Reads no secret.
    fn probe_reachability(&self) {
        let result = match self.probe_entry() {
            Ok(entry) => off_runtime(|| entry.get_password()).map(|mut value| value.zeroize()),
            Err(e) => {
                debug!(error = %e, "Could not open the OS keychain reachability probe");
                return;
            }
        };
        if let Err(e) = &result {
            if keychain_error::is_unavailable(e) {
                warn!(error = %keychain_error::describe(e), "The OS keychain cannot be reached");
            }
        }
        self.observe(&result);
    }

    /// Whether the platform store can be reached, for the first-use storage
    /// chooser (#9477): `Some(false)` when the probe found it unreachable
    /// (Linux without a Secret Service), `Some(true)` when it answered, and
    /// `None` where the store is not probed (macOS: a lookup on a locked
    /// login keychain would raise an unlock prompt).
    pub fn system_store_reachable(&self) -> Option<bool> {
        if !self.probes_reachability {
            return None;
        }
        Some(self.status() != CredentialStoreStatus::Unavailable)
    }

    /// Whether `key` is one the store must leave alone: not in the index, in
    /// an isolated build, on a keychain whose items trust only their writer
    /// (see [`ItemPolicy::Isolated`]).
    fn is_foreign(&self, key: &CredentialKey, entry: &Entry) -> bool {
        self.policy == ItemPolicy::Isolated
            && !self.index.contains(key)
            && self.unread.applies_to(entry)
    }

    /// Write `value` for `key`, replacing an item this build may not read
    /// instead of failing on it (#5527). An isolated build replaces any item
    /// without reading it first, so it never prompts.
    fn write(&self, key: &CredentialKey, entry: &Entry, value: &str) -> Result<()> {
        let replaceable = self.unread.applies_to(entry);
        if replaceable && self.policy == ItemPolicy::Isolated {
            if let Err(code) = off_runtime(|| self.unread.delete(entry)) {
                debug!(key = %key, status = %keychain_error::describe_status(code), "Could not clear an OS keychain item before writing it");
            }
        }
        let written = off_runtime(|| entry.set_password(value));
        self.observe(&written);
        let error = match written {
            Ok(()) => return Ok(()),
            Err(e) => e,
        };
        if !(replaceable && keychain_error::is_duplicate_item(&error)) {
            return Err(self.write_error(key, &error));
        }
        // An item exists that this build may not read, so `keyring` could
        // not update it: written by an earlier, differently signed build, or
        // the user declined the access prompt. The user is saving a new value
        // for this very key, so replace the item without reading it.
        if let Err(code) = off_runtime(|| self.unread.delete(entry)) {
            warn!(key = %key, status = %keychain_error::describe_status(code), "Could not remove an OS keychain item this build may not read");
            return Err(self.write_error(key, &error));
        }
        warn!(key = %key, service = %self.service, "Replaced an OS keychain item this build could not read with the value being saved");
        off_runtime(|| entry.set_password(value)).map_err(|e| {
            anyhow!(
                "Failed to write OS keychain entry for {key}: {}. The earlier item, which this \
                 build could not read, was removed; save the secret again.",
                keychain_error::describe(&e)
            )
        })
    }

    /// A store on the platform keyring under throwaway service names, with
    /// deferred restore imports enabled — for the opt-in real-keychain tests
    /// only (#4659). Never pass the production service names.
    #[cfg(test)]
    pub(crate) fn with_test_services(service: &str, seal_service: &str) -> Self {
        assert!(
            service != SERVICE_NAME && seal_service != RESTORE_SEAL_SERVICE,
            "a test must never use the real keychain service names"
        );
        let mut store = Self::with_index_and_seal(
            KeychainKeyIndex::in_memory(),
            Some(seal_service.to_string()),
        );
        store.service = service.to_string();
        store
    }

    /// The seal-key ids this store has handed out (see `issued_seal_ids`).
    #[cfg(test)]
    pub(crate) fn issued_seal_ids(&self) -> Vec<String> {
        self.issued_seal_ids
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// Drop every key from the index without touching the keychain, to
    /// simulate items written before the index existed.
    #[cfg(test)]
    pub(crate) fn forget_index_for_test(&self) {
        self.index.remove_many(&self.index.keys()).unwrap();
    }

    /// Whether the keychain holds an item for `key`: `Ok(true)`/`Ok(false)`,
    /// or the read error. The value read is zeroized immediately.
    fn exists(&self, key: &CredentialKey) -> Result<bool> {
        match self.get(key)? {
            Some(mut value) => {
                value.zeroize();
                Ok(true)
            }
            None => Ok(false),
        }
    }

    /// The error of a failed keychain write of `key`, with the keyring error
    /// and — when an item this build may not read blocks the write — what
    /// the user can do about it (#5514).
    fn write_error(&self, key: &CredentialKey, error: &KeyringError) -> anyhow::Error {
        let detail = keychain_error::describe(error);
        if keychain_error::is_duplicate_item(error) {
            anyhow!(
                "Failed to write OS keychain entry for {key}: {detail}. The keychain already holds \
                 an item for it (service {}) that this build may not change, likely written \
                 by another termiHub build. Allow access when macOS asks, or delete that item in \
                 Keychain Access, then save again.",
                quote_name(&self.service)
            )
        } else {
            anyhow!("Failed to write OS keychain entry for {key}: {detail}")
        }
    }

    /// Return a cached [`keyring_core::Entry`] for the given credential key,
    /// creating and caching it on first use.
    ///
    /// The account name is the canonical `"<connection-id>:<type>"` rendering of
    /// the key, so it round-trips through [`CredentialKey::from_map_key`].
    fn entry(&self, key: &CredentialKey) -> Result<Arc<Entry>> {
        self.entry_for_account(&key.to_string())
            .with_context(|| format!("Failed to open OS keychain entry for {key}"))
    }

    /// Return the cached [`keyring_core::Entry`] of `account`, creating it on
    /// first use.
    fn entry_for_account(&self, account: &str) -> Result<Arc<Entry>> {
        let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = entries.get(account) {
            return Ok(entry.clone());
        }
        let entry = Arc::new(open_entry(&self.service, account)?);
        entries.insert(account.to_string(), entry.clone());
        Ok(entry)
    }
}

impl CredentialStore for OsKeychainStore {
    fn get(&self, key: &CredentialKey) -> Result<Option<String>> {
        let entry = self.entry(key)?;
        if self.is_foreign(key, &entry) {
            // Another build's or profile's item: not read, so no prompt (#5527).
            return Ok(None);
        }
        let read = off_runtime(|| entry.get_password());
        self.observe(&read);
        match read {
            Ok(value) => Ok(Some(value)),
            Err(KeyringError::NoEntry) => {
                // Drift: the item was deleted outside termiHub. Prune it, so
                // the index converges without any extra keychain read.
                if self.index.contains(key) {
                    info!(key = %key, "Pruned an OS keychain index entry whose item is gone");
                    if let Err(e) = self.index.remove(key) {
                        warn!(key = %key, error = %e, "Failed to persist the pruned OS keychain key index");
                    }
                }
                Ok(None)
            }
            Err(e) if keychain_error::is_access_denied(&e) && !self.index.contains(key) => {
                // An item exists that this build may not read — written by an
                // earlier, differently signed build (every unsigned dev build
                // is), or a prompt the user declined. This store never wrote
                // it, so it holds none of this store's secrets: treat it as
                // absent rather than strand the store on it (#5514). A key the
                // store did write (indexed) stays fail-closed below.
                warn!(
                    key = %key,
                    service = %self.service,
                    error = %keychain_error::describe(&e),
                    "Ignoring an OS keychain item this build may not read and never wrote"
                );
                Ok(None)
            }
            Err(e) if keychain_error::is_access_denied(&e) => Err(StoreReadFailure {
                kind: CredentialReadErrorKind::AccessDenied,
                reason: keychain_error::describe(&e),
                message: format!(
                    "Failed to read OS keychain entry for {key}: {}. macOS did not let this \
                     termiHub build read it, usually because an earlier, differently signed \
                     build saved it (every update of an unsigned build is signed differently). \
                     Allow access when macOS asks, or enter the secret again and save it to \
                     replace the item.",
                    keychain_error::describe(&e)
                ),
            }
            .into_error()),
            Err(e) => {
                let kind = if keychain_error::is_unavailable(&e) {
                    CredentialReadErrorKind::Unavailable
                } else {
                    CredentialReadErrorKind::Failed
                };
                Err(StoreReadFailure {
                    kind,
                    reason: keychain_error::describe(&e),
                    message: format!(
                        "Failed to read OS keychain entry for {key}: {}",
                        keychain_error::describe(&e)
                    ),
                }
                .into_error())
            }
        }
    }

    fn set(&self, key: &CredentialKey, value: &str) -> Result<()> {
        let entry = self.entry(key)?;
        self.write(key, &entry, value)?;
        // The secret is stored; failing to record its name must not fail the
        // write. The in-memory index keeps it for the next successful persist.
        if let Err(e) = self.index.insert(key) {
            warn!(key = %key, error = %e, "Failed to record an OS keychain key in the index");
        }
        Ok(())
    }

    fn remove(&self, key: &CredentialKey) -> Result<()> {
        let entry = self.entry(key)?;
        if self.is_foreign(key, &entry) {
            // Not this store's item: leave it, without a read (#5527).
            return Ok(());
        }
        match off_runtime(|| entry.delete_credential()) {
            Ok(()) | Err(KeyringError::NoEntry) => {}
            Err(e) if keychain_error::is_access_denied(&e) && !self.index.contains(key) => {
                // A leftover this store never wrote and may not touch (see
                // `get`): nothing of this store's to delete (#5514).
                warn!(
                    key = %key,
                    service = %self.service,
                    error = %keychain_error::describe(&e),
                    "Left an OS keychain item this build may not delete and never wrote"
                );
                return Ok(());
            }
            Err(e) => {
                // The item may still be there: keep it indexed.
                return Err(anyhow!(
                    "Failed to delete OS keychain entry for {key}: {}",
                    keychain_error::describe(&e)
                ));
            }
        }
        if let Err(e) = self.index.remove(key) {
            warn!(key = %key, error = %e, "Failed to drop a deleted OS keychain key from the index");
        }
        Ok(())
    }

    fn restore_seal_slot(&self, id: &str) -> Option<Box<dyn super::biometric_slot::SecretSlot>> {
        let service = self.seal_service.as_deref()?;
        #[cfg(test)]
        {
            let mut ids = self
                .issued_seal_ids
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if !ids.iter().any(|known| known == id) {
                ids.push(id.to_string());
            }
        }
        Some(Box::new(super::biometric_slot::KeyringSlot::new(
            service, id,
        )))
    }

    fn remove_all_for_connection(&self, connection_id: &str) -> Result<()> {
        // OS credential stores cannot be enumerated portably through `keyring`,
        // so we delete every known credential type for the connection instead.
        // The list is `CredentialType::ALL` so it cannot drift out of date when
        // a new variant is added and leave a secret orphaned here (#2305).
        for credential_type in CredentialType::ALL {
            let key = CredentialKey::new(connection_id, credential_type);
            self.remove(&key)?;
        }
        Ok(())
    }

    fn list_keys(&self) -> Result<Vec<CredentialKey>> {
        // The native OS credential stores cannot be enumerated through the
        // `keyring` crate, so the keys come from termiHub's own index — without
        // reading the keychain. A listed key whose item has gone reads back as
        // `None` (and is pruned by that read). Items never recorded in the
        // index (written by an older version or outside termiHub) are found
        // only through `seed_key_index`, which export and store switch call.
        Ok(self.index.keys())
    }

    fn note_key_candidates(&self, keys: &[CredentialKey]) {
        if let Err(e) = self.index.add_candidates(keys) {
            warn!(error = %e, "Failed to record OS keychain key candidates in the index");
        }
    }

    fn seed_key_index(&self, candidates: &[CredentialKey]) {
        // Probe the given keys plus every recorded candidate that is not yet
        // indexed. This reads the keychain, so it only runs on demand, right
        // before a user-initiated export or store switch — never at startup —
        // so any OS access prompt appears in that context.
        let mut to_probe: Vec<CredentialKey> = Vec::new();
        for key in candidates.iter().cloned().chain(self.index.candidates()) {
            if !self.index.contains(&key) && !to_probe.contains(&key) {
                to_probe.push(key);
            }
        }
        let mut found = Vec::new();
        let mut absent = Vec::new();
        for key in to_probe {
            match self.exists(&key) {
                Ok(true) => found.push(key),
                Ok(false) => absent.push(key),
                Err(e) => {
                    // Unresolved: a recorded candidate stays for the next seed.
                    debug!(key = %key, error = %e, "Could not probe an OS keychain key for the index")
                }
            }
        }
        if !found.is_empty() {
            info!(
                seeded = found.len(),
                "Recorded existing OS keychain credentials in the key index"
            );
            if let Err(e) = self.index.insert_many(&found) {
                warn!(error = %e, "Failed to persist the seeded OS keychain key index");
            }
        }
        if let Err(e) = self.index.remove_candidates(&absent) {
            warn!(error = %e, "Failed to persist the resolved OS keychain key candidates");
        }
    }

    fn status(&self) -> CredentialStoreStatus {
        // The OS store manages access itself; there is no in-app lock state.
        // Only whether the platform store can be reached is reported (#6964).
        let known = *self.reachability.lock().unwrap_or_else(|e| e.into_inner());
        let stale = match known {
            Reachability::Unknown => true,
            Reachability::Reachable => false,
            Reachability::Unreachable(at) => at.elapsed() >= UNREACHABLE_RECHECK,
        };
        if stale && self.probes_reachability {
            self.probe_reachability();
        }
        match *self.reachability.lock().unwrap_or_else(|e| e.into_inner()) {
            Reachability::Unreachable(_) => CredentialStoreStatus::Unavailable,
            Reachability::Unknown | Reachability::Reachable => CredentialStoreStatus::Unlocked,
        }
    }

    fn keeps_secrets(&self) -> bool {
        // The chosen store, even while the platform store is unreachable.
        true
    }
}

/// Test-only support for exercising the OS keychain store against the
/// process-global `keyring` mock backend.
#[cfg(test)]
pub(crate) mod test_support {
    use std::sync::{Mutex, MutexGuard};

    /// The `keyring` mock backend is process-global, so tests that install it
    /// must not run concurrently. This mutex serializes them across modules.
    static MOCK_LOCK: Mutex<()> = Mutex::new(());

    /// Install a fresh, empty `keyring-core` mock store as the process-global
    /// default for the duration of a test. The returned guard must be held for
    /// the whole test body so the mock is not swapped out from under a
    /// concurrently running test.
    pub(crate) fn install_mock() -> MutexGuard<'static, ()> {
        let guard = MOCK_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        keyring_core::set_default_store(
            keyring_core::mock::Store::new().expect("the keyring-core mock store"),
        );
        guard
    }

    /// Install the platform's real credential store (macOS Keychain, Windows
    /// Credential Manager, Linux Secret Service) as the `keyring` default for
    /// the duration of an opt-in real-keychain test (#4659). Serialized with
    /// the mock tests through the same mutex, so no mock test ever runs on
    /// the real keyring.
    pub(crate) fn install_platform() -> MutexGuard<'static, ()> {
        let guard = MOCK_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        keyring_core::set_default_store(
            crate::credential::keyring_backend::platform_store().expect("the platform store"),
        );
        guard
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::install_mock as with_mock;
    use super::*;

    #[test]
    fn set_then_get_returns_value() {
        let _guard = with_mock();
        let store = OsKeychainStore::new();
        let key = CredentialKey::new("conn-set-get", CredentialType::Password);

        store.set(&key, "secret123").unwrap();
        assert_eq!(store.get(&key).unwrap(), Some("secret123".to_string()));
    }

    #[test]
    fn get_nonexistent_returns_none() {
        let _guard = with_mock();
        let store = OsKeychainStore::new();
        let key = CredentialKey::new("conn-missing", CredentialType::Password);

        assert_eq!(store.get(&key).unwrap(), None);
    }

    #[test]
    fn set_overwrites_existing_value() {
        let _guard = with_mock();
        let store = OsKeychainStore::new();
        let key = CredentialKey::new("conn-overwrite", CredentialType::KeyPassphrase);

        store.set(&key, "first").unwrap();
        store.set(&key, "second").unwrap();
        assert_eq!(store.get(&key).unwrap(), Some("second".to_string()));
    }

    #[test]
    fn remove_then_get_returns_none() {
        let _guard = with_mock();
        let store = OsKeychainStore::new();
        let key = CredentialKey::new("conn-remove", CredentialType::Password);

        store.set(&key, "secret").unwrap();
        store.remove(&key).unwrap();
        assert_eq!(store.get(&key).unwrap(), None);
    }

    #[test]
    fn remove_nonexistent_is_ok() {
        let _guard = with_mock();
        let store = OsKeychainStore::new();
        let key = CredentialKey::new("conn-never", CredentialType::Password);

        assert!(store.remove(&key).is_ok());
    }

    #[test]
    fn remove_all_for_connection_removes_both_types() {
        let _guard = with_mock();
        let store = OsKeychainStore::new();
        let pw = CredentialKey::new("conn-all", CredentialType::Password);
        let kp = CredentialKey::new("conn-all", CredentialType::KeyPassphrase);

        store.set(&pw, "pass").unwrap();
        store.set(&kp, "phrase").unwrap();

        store.remove_all_for_connection("conn-all").unwrap();

        assert_eq!(store.get(&pw).unwrap(), None);
        assert_eq!(store.get(&kp).unwrap(), None);
    }

    #[test]
    fn remove_all_for_connection_removes_sudo_password() {
        // Regression (#2305): deleting a connection must also delete its stored
        // sudo password. The OS store cannot be enumerated, so it deletes a
        // fixed list of credential types — that list previously omitted
        // SudoPassword, leaving the secret orphaned in the OS keychain forever.
        let _guard = with_mock();
        let store = OsKeychainStore::new();
        let pw = CredentialKey::new("conn-sudo", CredentialType::Password);
        let kp = CredentialKey::new("conn-sudo", CredentialType::KeyPassphrase);
        let sudo = CredentialKey::new("conn-sudo", CredentialType::SudoPassword);

        store.set(&pw, "pass").unwrap();
        store.set(&kp, "phrase").unwrap();
        store.set(&sudo, "elevated-secret").unwrap();

        store.remove_all_for_connection("conn-sudo").unwrap();

        assert_eq!(store.get(&pw).unwrap(), None);
        assert_eq!(store.get(&kp).unwrap(), None);
        assert_eq!(store.get(&sudo).unwrap(), None);
    }

    /// Arm `entry`'s mock to fail its next operation with `error`.
    fn arm(entry: &Entry, error: KeyringError) {
        let mock: &keyring_core::mock::Cred = entry.as_any().downcast_ref().unwrap();
        mock.set_error(error);
    }

    fn no_storage_access() -> KeyringError {
        KeyringError::NoStorageAccess("no secret service".into())
    }

    #[test]
    fn status_is_unlocked_when_the_platform_store_answers() {
        let _guard = with_mock();
        let mut store = OsKeychainStore::new();
        store.set_probes_reachability_for_test(true);
        assert_eq!(store.status(), CredentialStoreStatus::Unlocked);
        assert!(store.keeps_secrets());
    }

    #[test]
    fn status_is_unavailable_when_the_platform_store_cannot_be_reached() {
        // #6964: Settings ▸ Passwords must be able to say so.
        let _guard = with_mock();
        let mut store = OsKeychainStore::new();
        store.set_probes_reachability_for_test(true);
        arm(&store.probe_entry().unwrap(), no_storage_access());
        assert_eq!(store.status(), CredentialStoreStatus::Unavailable);
        // Still the chosen store: callers wait instead of dropping secrets.
        assert!(store.keeps_secrets());
    }

    #[test]
    fn system_store_reachability_follows_the_probe() {
        // #9477: the first-use chooser must not recommend an unreachable store.
        let _guard = with_mock();
        let mut store = OsKeychainStore::new();
        store.set_probes_reachability_for_test(true);
        assert_eq!(store.system_store_reachable(), Some(true));

        let mut unreachable = OsKeychainStore::new();
        unreachable.set_probes_reachability_for_test(true);
        arm(&unreachable.probe_entry().unwrap(), no_storage_access());
        assert_eq!(unreachable.system_store_reachable(), Some(false));
    }

    #[test]
    fn system_store_reachability_is_unknown_where_the_store_is_not_probed() {
        // macOS: probing would raise an unlock prompt, so nothing is claimed.
        let _guard = with_mock();
        let mut store = OsKeychainStore::new();
        store.set_probes_reachability_for_test(false);
        assert_eq!(store.system_store_reachable(), None);
    }

    #[test]
    fn without_probing_status_follows_real_keychain_calls() {
        let _guard = with_mock();
        let mut store = OsKeychainStore::new();
        store.set_probes_reachability_for_test(false);
        let key = CredentialKey::new("conn-reach", CredentialType::Password);
        assert_eq!(
            store.status(),
            CredentialStoreStatus::Unlocked,
            "nothing known"
        );

        arm(&store.entry(&key).unwrap(), no_storage_access());
        assert!(store.get(&key).is_err());
        assert_eq!(store.status(), CredentialStoreStatus::Unavailable);

        assert_eq!(store.get(&key).unwrap(), None, "the store answers again");
        assert_eq!(store.status(), CredentialStoreStatus::Unlocked);
    }

    #[test]
    fn an_unreachable_read_is_a_typed_unavailable_failure() {
        let _guard = with_mock();
        let store = OsKeychainStore::new();
        let key = CredentialKey::new("conn-typed", CredentialType::Password);
        arm(&store.entry(&key).unwrap(), no_storage_access());
        let err = store.get(&key).unwrap_err();
        let failure = err
            .downcast_ref::<StoreReadFailure>()
            .expect("a marked read failure");
        assert_eq!(failure.kind, CredentialReadErrorKind::Unavailable);
        assert!(
            failure.reason.contains("NoStorageAccess"),
            "{}",
            failure.reason
        );
        assert!(failure.message.contains("conn-typed:password"));
    }

    #[test]
    fn any_other_read_failure_is_typed_failed_and_never_carries_the_secret() {
        let _guard = with_mock();
        let store = OsKeychainStore::new();
        let key = CredentialKey::new("conn-bad", CredentialType::Password);
        store.set(&key, "the-secret-value").unwrap();
        arm(
            &store.entry(&key).unwrap(),
            KeyringError::BadEncoding(b"the-secret-value".to_vec()),
        );
        let err = store.get(&key).unwrap_err();
        let failure = err.downcast_ref::<StoreReadFailure>().unwrap();
        assert_eq!(failure.kind, CredentialReadErrorKind::Failed);
        assert!(!format!("{err:#}").contains("the-secret-value"));
    }

    /// A store whose index is persisted in `dir`.
    fn indexed_store(dir: &std::path::Path) -> OsKeychainStore {
        OsKeychainStore::with_index_file(dir.join(super::super::keychain_index::FILE_NAME))
    }

    fn index_file_text(dir: &std::path::Path) -> String {
        std::fs::read_to_string(dir.join(super::super::keychain_index::FILE_NAME))
            .unwrap_or_default()
    }

    #[test]
    fn list_keys_returns_every_stored_key_including_non_connection_ones() {
        // #3434: the file editor stores `sudo_password` under a host label that
        // is no saved connection id; listing must still find it.
        let _guard = with_mock();
        let dir = tempfile::tempdir().unwrap();
        let store = indexed_store(dir.path());
        let conn = CredentialKey::new("conn-list", CredentialType::Password);
        let host = CredentialKey::new("db.example.com", CredentialType::SudoPassword);
        store.set(&conn, "secret").unwrap();
        store.set(&host, "sudo-secret").unwrap();

        let mut keys = store.list_keys().unwrap();
        keys.sort_by_key(|k| k.to_string());
        assert_eq!(keys, vec![conn, host]);
    }

    #[test]
    fn remove_drops_the_key_from_the_index() {
        let _guard = with_mock();
        let dir = tempfile::tempdir().unwrap();
        let store = indexed_store(dir.path());
        let key = CredentialKey::new("conn-rm-index", CredentialType::Password);
        store.set(&key, "secret").unwrap();
        store.remove(&key).unwrap();

        assert!(store.list_keys().unwrap().is_empty());
        assert!(!index_file_text(dir.path()).contains("conn-rm-index"));
    }

    #[test]
    fn remove_all_for_connection_drops_every_type_from_the_index() {
        let _guard = with_mock();
        let dir = tempfile::tempdir().unwrap();
        let store = indexed_store(dir.path());
        for t in CredentialType::ALL {
            store
                .set(&CredentialKey::new("conn-rm-all", t), "v")
                .unwrap();
        }
        store.remove_all_for_connection("conn-rm-all").unwrap();
        assert!(store.list_keys().unwrap().is_empty());
    }

    #[test]
    fn failed_keychain_delete_keeps_the_key_indexed() {
        // A key leaves the index only after its keychain item is really gone.
        let _guard = with_mock();
        let dir = tempfile::tempdir().unwrap();
        let store = indexed_store(dir.path());
        let key = CredentialKey::new("conn-delete-fails", CredentialType::Password);
        store.set(&key, "secret").unwrap();

        let entry = store.entry(&key).unwrap();
        let mock: &keyring_core::mock::Cred = entry.as_any().downcast_ref().unwrap();
        mock.set_error(KeyringError::PlatformFailure("denied".into()));
        assert!(store.remove(&key).is_err());

        assert!(store.index.contains(&key));
        assert!(index_file_text(dir.path()).contains("conn-delete-fails:password"));
    }

    #[test]
    fn index_persists_across_store_instances() {
        let _guard = with_mock();
        let dir = tempfile::tempdir().unwrap();
        let key = CredentialKey::new("conn-persist", CredentialType::KeyPassphrase);
        indexed_store(dir.path()).set(&key, "phrase").unwrap();

        let reopened = indexed_store(dir.path());
        assert_eq!(reopened.index.keys(), vec![key]);
    }

    #[test]
    fn a_read_prunes_indexed_keys_whose_item_is_gone() {
        // Drift: an item deleted outside termiHub is dropped from the index by
        // the read that finds it missing — no extra keychain read.
        let _guard = with_mock();
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join(super::super::keychain_index::FILE_NAME),
            r#"{"version":1,"keys":["conn-gone:password"]}"#,
        )
        .unwrap();
        let store = indexed_store(dir.path());
        let gone = CredentialKey::new("conn-gone", CredentialType::Password);
        let live = CredentialKey::new("conn-live", CredentialType::Password);
        store.set(&live, "secret").unwrap();
        assert_eq!(store.list_keys().unwrap(), vec![gone.clone(), live.clone()]);

        assert_eq!(store.get(&gone).unwrap(), None);

        assert_eq!(store.list_keys().unwrap(), vec![live]);
        let text = index_file_text(dir.path());
        assert!(!text.contains("conn-gone"));
        assert!(text.contains("conn-live:password"));
    }

    /// Arm the mock entry of `key` to fail its next keychain operation, so a
    /// test can tell whether anything touched the keychain.
    fn arm_failure(store: &OsKeychainStore, key: &CredentialKey) {
        let entry = store.entry(key).unwrap();
        let mock: &keyring_core::mock::Cred = entry.as_any().downcast_ref().unwrap();
        mock.set_error(KeyringError::PlatformFailure("touched".into()));
    }

    #[test]
    fn listing_and_noting_candidates_never_read_the_keychain() {
        // Nothing but export / store switch may read the keychain (a read can
        // raise an OS access prompt on an updated unsigned build).
        let _guard = with_mock();
        let dir = tempfile::tempdir().unwrap();
        let store = indexed_store(dir.path());
        let indexed = CredentialKey::new("conn-idx", CredentialType::Password);
        let graphical = CredentialKey::new("agent-graphical:a1:vnc-1", CredentialType::Password);
        store.set(&indexed, "secret").unwrap();
        arm_failure(&store, &indexed);
        arm_failure(&store, &graphical);

        store.list_keys().unwrap();
        store.note_key_candidates(std::slice::from_ref(&graphical));

        // The armed failures are still pending: neither call read an item.
        assert!(store.get(&indexed).is_err());
        assert!(store.get(&graphical).is_err());
        assert!(index_file_text(dir.path()).contains("agent-graphical:a1:vnc-1:password"));
    }

    #[test]
    fn opening_the_store_reads_nothing() {
        // Startup opens the store (loading the index) but never probes it.
        let _guard = with_mock();
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join(super::super::keychain_index::FILE_NAME),
            r#"{"version":1,"keys":["conn-a:password"],"candidates":["agent-graphical:a:d:password"]}"#,
        )
        .unwrap();
        let store = indexed_store(dir.path());
        let candidate = CredentialKey::new("agent-graphical:a:d", CredentialType::Password);
        assert_eq!(store.index.candidates(), vec![candidate]);
        assert_eq!(
            store.list_keys().unwrap(),
            vec![CredentialKey::new("conn-a", CredentialType::Password)]
        );
    }

    #[test]
    fn seed_resolves_recorded_candidates() {
        let _guard = with_mock();
        let dir = tempfile::tempdir().unwrap();
        let store = indexed_store(dir.path());
        let present = CredentialKey::new("agent-graphical:a1:vnc-1", CredentialType::Password);
        let absent = CredentialKey::new("agent-graphical:a1:rdp-2", CredentialType::Password);
        store.set(&present, "vnc-secret").unwrap();
        store.forget_index_for_test();
        store.note_key_candidates(&[present.clone(), absent]);
        assert!(store.list_keys().unwrap().is_empty());

        store.seed_key_index(&[]);

        assert_eq!(store.list_keys().unwrap(), vec![present]);
        assert!(store.index.candidates().is_empty());
    }

    #[test]
    fn seed_indexes_candidates_present_in_the_keychain_only() {
        let _guard = with_mock();
        let dir = tempfile::tempdir().unwrap();
        let store = indexed_store(dir.path());
        let present = CredentialKey::new("conn-seed", CredentialType::Password);
        let absent = CredentialKey::new("conn-seed", CredentialType::KeyPassphrase);
        store.set(&present, "secret").unwrap();
        // Simulate an item written before the index existed.
        store.index.remove(&present).unwrap();
        assert!(store.list_keys().unwrap().is_empty());

        store.seed_key_index(&[present.clone(), absent]);

        assert_eq!(store.list_keys().unwrap(), vec![present]);
    }

    #[test]
    fn index_file_never_contains_secret_values() {
        let _guard = with_mock();
        let dir = tempfile::tempdir().unwrap();
        let store = indexed_store(dir.path());
        let secrets = [
            ("conn-v", CredentialType::Password, "pw-SECRET-1"),
            ("conn-v", CredentialType::KeyPassphrase, "kp-SECRET-2"),
            (
                "host.example",
                CredentialType::SudoPassword,
                "sudo-SECRET-3",
            ),
            (
                "agent-graphical:a1:d1",
                CredentialType::Password,
                "vnc-SECRET-4",
            ),
        ];
        for (id, t, v) in &secrets {
            store.set(&CredentialKey::new(id, t.clone()), v).unwrap();
        }
        store.note_key_candidates(&[CredentialKey::new(
            "agent-graphical:a1:d2",
            CredentialType::Password,
        )]);
        store.seed_key_index(&[CredentialKey::new("conn-v", CredentialType::Password)]);
        store.list_keys().unwrap();

        let text = index_file_text(dir.path());
        assert!(!text.is_empty());
        for (_, _, v) in &secrets {
            assert!(!text.contains(v), "index file leaked a secret value");
        }
        assert!(!text.contains("SECRET"));
    }

    /// The shipped constructors defer a restore import (#5163): the seal slot
    /// lives under the restore-seal service and round-trips a key.
    #[test]
    fn shipped_constructors_defer_restore_imports_under_the_seal_service() {
        let _guard = with_mock();
        let dir = tempfile::tempdir().unwrap();
        for store in [OsKeychainStore::new(), indexed_store(dir.path())] {
            assert_eq!(
                store.seal_service,
                Some(KeychainNamespace::current().name(RESTORE_SEAL_SERVICE))
            );
            let slot = store
                .restore_seal_slot("6f1c9d2e-0000-4000-8000-000000005163")
                .expect("a shipped store defers the import");
            assert_eq!(slot.read().unwrap(), None);
            slot.write("seal-key").unwrap();
            assert_eq!(
                slot.read().unwrap().as_deref().map(String::as_str),
                Some("seal-key")
            );
            slot.delete().unwrap();
            assert_eq!(slot.read().unwrap(), None);
        }
    }

    /// The shipped constructors address this build's keychain namespace, so a
    /// debug (test) build never resolves the installed app's names (#5478).
    #[test]
    fn shipped_constructors_use_the_build_keychain_namespace() {
        let dir = tempfile::tempdir().unwrap();
        let ns = KeychainNamespace::current();
        for store in [OsKeychainStore::new(), indexed_store(dir.path())] {
            assert_eq!(store.service, ns.name(SERVICE_NAME));
            if cfg!(debug_assertions) {
                assert_ne!(store.service, SERVICE_NAME);
                assert_ne!(store.seal_service.as_deref(), Some(RESTORE_SEAL_SERVICE));
            }
        }
    }

    /// A store built without a seal service has no seal slot, so a restore
    /// into it imports its credentials right away (#5163).
    #[test]
    fn store_without_a_seal_service_imports_restores_right_away() {
        let _guard = with_mock();
        let store = OsKeychainStore::with_index_and_seal(KeychainKeyIndex::in_memory(), None);
        assert!(store
            .restore_seal_slot("6f1c9d2e-0000-4000-8000-000000005163")
            .is_none());
        assert!(store.issued_seal_ids().is_empty());
        // The credentials themselves are unaffected.
        let key = CredentialKey::new("conn-1", CredentialType::Password);
        store.set(&key, "secret").unwrap();
        assert_eq!(store.get(&key).unwrap().as_deref(), Some("secret"));
    }

    /// An injected seal service is the one the slot uses (#5163).
    #[test]
    fn injected_seal_service_is_used_for_the_seal_slot() {
        let _guard = with_mock();
        let store = OsKeychainStore::with_index_and_seal(
            KeychainKeyIndex::in_memory(),
            Some("termiHub-test-5163-seal".to_string()),
        );
        assert_eq!(
            store.seal_service.as_deref(),
            Some("termiHub-test-5163-seal")
        );
        let id = "6f1c9d2e-0000-4000-8000-000000005163";
        assert!(store.restore_seal_slot(id).is_some());
        assert_eq!(store.issued_seal_ids(), vec![id.to_string()]);
    }

    #[test]
    fn distinct_keys_do_not_collide() {
        let _guard = with_mock();
        let store = OsKeychainStore::new();
        let a = CredentialKey::new("conn-a", CredentialType::Password);
        let b = CredentialKey::new("conn-b", CredentialType::Password);
        let c = CredentialKey::new("conn-a", CredentialType::KeyPassphrase);

        store.set(&a, "value-a").unwrap();
        store.set(&b, "value-b").unwrap();
        store.set(&c, "value-c").unwrap();

        assert_eq!(store.get(&a).unwrap(), Some("value-a".to_string()));
        assert_eq!(store.get(&b).unwrap(), Some("value-b".to_string()));
        assert_eq!(store.get(&c).unwrap(), Some("value-c".to_string()));
    }
}

#[cfg(all(test, target_os = "macos"))]
#[path = "os_keychain_denied_tests.rs"]
mod denied_tests;
