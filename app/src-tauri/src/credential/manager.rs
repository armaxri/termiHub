use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};

use anyhow::Result;
use tauri::{AppHandle, Emitter};
use tracing::{info, warn};

use super::auto_lock::AutoLockTimer;
use super::biometric_slot::profile_tag;
use super::biometric_unlock::{
    BiometricUnlock, BiometricUnlockError, BiometricUnlockStatus, KeyProtection, NewKey, Released,
    SecretSlot, ENABLE_REASON, UNLOCK_REASON,
};
use super::hw_key::platform_hw_key;
use super::os_auth::{
    platform_verifier, OsAuthCapability, OsAuthError, OsAuthPurpose, OsAuthSuccess, OsUserVerifier,
};
use super::types::{CredentialKey, CredentialStoreStatus, CredentialType, StorageMode};
use super::{CredentialStore, MasterPasswordStore, NullStore, OsKeychainStore};

/// Event emitted when a credential is requested but the store is locked.
const EVENT_STORE_UNLOCK_NEEDED: &str = "credential-store-unlock-needed";

/// Payload of [`EVENT_STORE_UNLOCK_NEEDED`]: which owner's read failed, so the
/// unlock dialog can name what asked and retry it after the unlock (#9318).
/// Carries ids only, never a secret.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UnlockNeededPayload {
    /// The credential key's owner id: a connection id, an agent id, or a
    /// prefixed owner such as `embedded-server:<id>:ftp`.
    pub owner_id: String,
    /// Which kind of secret was read: `"passphrase"` for a key passphrase,
    /// `"password"` for everything else.
    pub secret: &'static str,
}

impl UnlockNeededPayload {
    /// The payload for a failed read of `key`.
    pub(crate) fn for_key(key: &CredentialKey) -> Self {
        Self {
            owner_id: key.connection_id.clone(),
            secret: match key.credential_type {
                CredentialType::KeyPassphrase => "passphrase",
                _ => "password",
            },
        }
    }
}

/// Internal storage backend enum, allowing direct access to
/// backend-specific methods without trait-object downcasting.
enum StoreBackend {
    Null(NullStore),
    MasterPassword(MasterPasswordStore),
    OsKeychain(OsKeychainStore),
}

/// A store switch in progress: the new backend is active, the previous one is
/// held here (unlocked, if it was) until the switch is committed or rolled
/// back. See [`CredentialManager::begin_switch`] (#3323).
pub struct PendingStoreSwitch {
    previous: StoreBackend,
}

impl PendingStoreSwitch {
    /// The storage mode that was active before the switch began.
    pub fn previous_mode(&self) -> StorageMode {
        match self.previous {
            StoreBackend::Null(_) => StorageMode::None,
            StoreBackend::MasterPassword(_) => StorageMode::MasterPassword,
            StoreBackend::OsKeychain(_) => StorageMode::OsKeychain,
        }
    }

    /// Whether the previous store is usable (a master-password store is
    /// unlocked; the other backends have no lock state).
    pub fn previous_is_unlocked(&self) -> bool {
        match self.previous {
            StoreBackend::MasterPassword(ref s) => s.is_unlocked(),
            _ => true,
        }
    }

    /// Remove one credential from the previous store. Used when switching to
    /// `none`, so the secrets the user chose to discard do not linger (#3323).
    pub fn remove_from_previous(&self, key: &CredentialKey) -> Result<()> {
        match self.previous {
            StoreBackend::Null(ref s) => s.remove(key),
            StoreBackend::MasterPassword(ref s) => s.remove(key),
            StoreBackend::OsKeychain(ref s) => s.remove(key),
        }
    }
}

/// The master-password store's file name in the config folder.
pub const MASTER_PASSWORD_FILE_NAME: &str = "credentials.enc";

/// Manages the active credential store backend and allows runtime switching.
///
/// Wraps the active [`CredentialStore`] implementation behind a [`RwLock`]
/// so the backend can be swapped at runtime (e.g., when the user changes
/// the credential storage mode in settings). Implements [`CredentialStore`]
/// itself so it can be passed to [`ConnectionManager`] transparently.
pub struct CredentialManager {
    inner: RwLock<StoreBackend>,
    config_dir: PathBuf,
    auto_lock_timer: RwLock<Option<Arc<AutoLockTimer>>>,
    app_handle: RwLock<Option<AppHandle>>,
    /// OS user verification (Touch ID / Windows Hello) — #3433.
    os_auth: Box<dyn OsUserVerifier>,
    /// Opt-in biometric unlock of the master-password store.
    biometric: BiometricUnlock,
    /// Whether the user has made a credential-storage choice (#5187). Seeded
    /// at boot from the settings, set by every store switch and by the
    /// first-use chooser's "Don't save".
    storage_chosen: AtomicBool,
    /// Whether the system store can be reached before any choice exists
    /// (#9477), so the first-use chooser never recommends an unreachable one.
    system_store_probe: SystemStoreProbe,
}

/// Answers whether the system credential store can be reached: `None` where
/// it is not probed (macOS). See [`OsKeychainStore::system_store_reachable`].
pub type SystemStoreProbe = Box<dyn Fn() -> Option<bool> + Send + Sync>;

impl CredentialManager {
    /// Create a new credential manager with the given storage mode.
    ///
    /// The `config_dir` is used to locate the `credentials.enc` file
    /// for [`MasterPasswordStore`].
    pub fn new(mode: StorageMode, config_dir: PathBuf) -> Self {
        let backend = Self::create_backend(&mode, &config_dir);
        let profile = profile_tag(&config_dir);
        let biometric = BiometricUnlock::new(
            &config_dir,
            default_biometric_slot(&profile),
            platform_hw_key(Some(&profile)),
        )
        .with_legacy(default_legacy_biometric_keys());
        Self {
            inner: RwLock::new(backend),
            config_dir,
            auto_lock_timer: RwLock::new(None),
            app_handle: RwLock::new(None),
            os_auth: platform_verifier(),
            biometric,
            storage_chosen: AtomicBool::new(false),
            system_store_probe: default_system_store_probe(),
        }
    }

    /// Whether the system credential store can be reached (#9477), or `None`
    /// where it is not probed. Probes the platform store, so call it only
    /// while the first-use chooser may open.
    pub fn system_store_reachable(&self) -> Option<bool> {
        (self.system_store_probe)()
    }

    /// Replace the system-store reachability probe (tests: a fixed answer).
    #[cfg(test)]
    pub fn with_system_store_probe(mut self, probe: SystemStoreProbe) -> Self {
        self.system_store_probe = probe;
        self
    }

    /// Whether a credential-storage choice has been recorded (#5187). See
    /// [`super::types::storage_choice_made`] for the full rule, which also
    /// counts any active store as chosen.
    pub fn storage_choice_recorded(&self) -> bool {
        self.storage_chosen.load(Ordering::SeqCst)
    }

    /// Record (or seed at boot) whether a credential-storage choice was made.
    pub fn set_storage_choice_recorded(&self, chosen: bool) {
        self.storage_chosen.store(chosen, Ordering::SeqCst);
    }

    /// Replace the OS user verifier (tests inject a mock).
    #[cfg(test)]
    pub fn with_os_auth(mut self, verifier: Box<dyn OsUserVerifier>) -> Self {
        self.os_auth = verifier;
        self
    }

    /// Replace where the biometric-unlock wrapping key is stored (tests use
    /// an in-memory slot).
    #[cfg(test)]
    pub fn with_biometric_slot(mut self, slot: Box<dyn SecretSlot>) -> Self {
        self.biometric = BiometricUnlock::new(
            &self.config_dir,
            slot,
            Box::new(super::hw_key::NoHardwareKey::new("tests")),
        );
        self
    }

    /// Replace both biometric-unlock key stores (tests: in-memory slot +
    /// scripted OS-enforced protector).
    #[cfg(test)]
    pub fn with_biometric_keys(
        mut self,
        slot: Box<dyn SecretSlot>,
        hw: Box<dyn super::hw_key::HardwareKeyProtector>,
    ) -> Self {
        self.biometric = BiometricUnlock::new(&self.config_dir, slot, hw);
        self
    }

    /// Replace the biometric-unlock key stores and the per-machine stores of
    /// builds before #7678 that they migrate from (tests).
    #[cfg(test)]
    pub fn with_biometric_profile_keys(
        mut self,
        slot: Box<dyn SecretSlot>,
        hw: Box<dyn super::hw_key::HardwareKeyProtector>,
        legacy_slot: Box<dyn SecretSlot>,
        legacy_hw: Box<dyn super::hw_key::HardwareKeyProtector>,
    ) -> Self {
        self.biometric = BiometricUnlock::new(&self.config_dir, slot, hw).with_legacy(
            super::biometric_legacy::LegacyKeys::new(legacy_slot, legacy_hw),
        );
        self
    }

    /// Return the current storage mode.
    pub fn get_mode(&self) -> StorageMode {
        let inner = self.inner.read().unwrap_or_else(|e| e.into_inner());
        match *inner {
            StoreBackend::Null(_) => StorageMode::None,
            StoreBackend::MasterPassword(_) => StorageMode::MasterPassword,
            StoreBackend::OsKeychain(_) => StorageMode::OsKeychain,
        }
    }

    /// Switch to a new storage backend.
    ///
    /// Locks the current store (if master password), then replaces the backend.
    /// Callers are responsible for migrating credentials before switching.
    /// Equivalent to [`Self::begin_switch`] immediately followed by
    /// [`Self::commit_switch`]. Production code uses the two-phase API so a
    /// failed switch can be rolled back (#3323).
    #[cfg(test)]
    pub fn switch_store(&self, new_mode: StorageMode) -> Result<()> {
        let pending = self.begin_switch(new_mode);
        self.commit_switch(pending);
        Ok(())
    }

    /// Start a reversible store switch (#3323).
    ///
    /// Installs the backend for `new_mode` as the active store, but keeps the
    /// previous backend alive — **still unlocked** if it is a master-password
    /// store — inside the returned [`PendingStoreSwitch`]. The caller then
    /// either [`commit_switch`](Self::commit_switch)es (locking and dropping the
    /// previous store) or [`rollback_switch`](Self::rollback_switch)es (putting
    /// the previous store back exactly as it was, without a re-unlock prompt).
    pub fn begin_switch(&self, new_mode: StorageMode) -> PendingStoreSwitch {
        let new_backend = Self::create_backend(&new_mode, &self.config_dir);
        let mut inner = self.inner.write().unwrap_or_else(|e| e.into_inner());
        let previous = std::mem::replace(&mut *inner, new_backend);
        PendingStoreSwitch { previous }
    }

    /// Finish a store switch started by [`Self::begin_switch`]: lock the
    /// previous master-password store (zeroizing its secrets) and drop it.
    pub fn commit_switch(&self, pending: PendingStoreSwitch) {
        let leaving_master_password = matches!(pending.previous, StoreBackend::MasterPassword(_))
            && self.get_mode() != StorageMode::MasterPassword;
        if let StoreBackend::MasterPassword(ref old_store) = pending.previous {
            old_store.lock();
        }
        drop(pending);

        // The biometric-unlock enrollment belongs to the master-password store
        // being left; it must not survive a store switch.
        if leaving_master_password {
            if let Err(e) = self.biometric.disable() {
                warn!(error = %e, "failed to remove biometric unlock after a store switch");
            }
        }
    }

    /// Undo a store switch started by [`Self::begin_switch`]: reinstall the
    /// previous backend (in the lock state it had) and drop the new one, which
    /// locks it if it is a master-password store.
    pub fn rollback_switch(&self, pending: PendingStoreSwitch) {
        let mut inner = self.inner.write().unwrap_or_else(|e| e.into_inner());
        let abandoned = std::mem::replace(&mut *inner, pending.previous);
        drop(inner);
        drop(abandoned);
    }

    /// Drop every key from the OS keychain index without touching the
    /// keychain, to simulate items written before the index existed.
    #[cfg(test)]
    pub(crate) fn forget_keychain_index_for_test(&self) {
        let inner = self.inner.read().unwrap_or_else(|e| e.into_inner());
        if let StoreBackend::OsKeychain(ref s) = *inner {
            s.forget_index_for_test();
        }
    }

    /// Execute a closure with a reference to the inner [`MasterPasswordStore`],
    /// if the current backend is master password mode.
    ///
    /// Returns `None` if the current backend is not [`StorageMode::MasterPassword`].
    pub fn with_master_password_store<F, R>(&self, f: F) -> Option<R>
    where
        F: FnOnce(&MasterPasswordStore) -> R,
    {
        let inner = self.inner.read().unwrap_or_else(|e| e.into_inner());
        match *inner {
            StoreBackend::MasterPassword(ref store) => Some(f(store)),
            _ => None,
        }
    }

    /// Set the auto-lock timer for this credential manager.
    pub fn set_auto_lock_timer(&self, timer: Arc<AutoLockTimer>) {
        let mut guard = self
            .auto_lock_timer
            .write()
            .unwrap_or_else(|e| e.into_inner());
        *guard = Some(timer);
    }

    /// Returns whether an auto-lock timer is installed for this manager.
    ///
    /// The timer is installed once at startup; a `false` result means its
    /// background thread failed to spawn. Callers use this to gate
    /// unlocking the master-password store: without a live timer the store
    /// cannot be auto-locked after inactivity, so it must stay locked rather
    /// than be left unlocked with no mechanism to re-lock it.
    pub fn has_auto_lock_timer(&self) -> bool {
        self.auto_lock_timer
            .read()
            .map(|guard| guard.is_some())
            .unwrap_or(false)
    }

    /// Notify the auto-lock timer that the store was unlocked.
    pub fn notify_auto_lock_unlocked(&self) {
        if let Ok(guard) = self.auto_lock_timer.read() {
            if let Some(ref timer) = *guard {
                timer.notify_unlocked();
            }
        }
    }

    /// Notify the auto-lock timer that the store was locked.
    pub fn notify_auto_lock_locked(&self) {
        if let Ok(guard) = self.auto_lock_timer.read() {
            if let Some(ref timer) = *guard {
                timer.notify_locked();
            }
        }
    }

    /// Update the auto-lock timeout duration.
    pub fn set_auto_lock_timeout(&self, minutes: Option<u32>) {
        if let Ok(guard) = self.auto_lock_timer.read() {
            if let Some(ref timer) = *guard {
                timer.set_timeout(minutes);
            }
        }
    }

    /// Set the app handle used for emitting events.
    pub fn set_app_handle(&self, handle: AppHandle) {
        let mut guard = self.app_handle.write().unwrap_or_else(|e| e.into_inner());
        *guard = Some(handle);
    }

    /// Emit the unlock-needed event, naming the owner of `key`, so the UI can
    /// prompt the user for what asked.
    fn emit_unlock_needed(&self, key: &CredentialKey) {
        if let Ok(guard) = self.app_handle.read() {
            if let Some(ref handle) = *guard {
                let payload = UnlockNeededPayload::for_key(key);
                if let Err(e) = handle.emit(EVENT_STORE_UNLOCK_NEEDED, payload) {
                    warn!("Failed to emit {EVENT_STORE_UNLOCK_NEEDED}: {e}");
                }
            }
        }
    }

    /// Record credential activity on the auto-lock timer.
    fn record_activity(&self) {
        if let Ok(guard) = self.auto_lock_timer.read() {
            if let Some(ref timer) = *guard {
                timer.record_activity();
            }
        }
    }

    /// Whether the OS can verify the user for `purpose`. Never prompts.
    pub fn os_auth_capability(&self, purpose: OsAuthPurpose) -> OsAuthCapability {
        self.os_auth.capability(purpose)
    }

    /// Ask the OS to verify the logged-in user (blocks until answered).
    ///
    /// Fails closed: only an explicit OS confirmation is `Ok`. Nothing is
    /// cached — every call prompts (#3433).
    pub fn verify_user(
        &self,
        purpose: OsAuthPurpose,
        reason: &str,
    ) -> Result<OsAuthSuccess, OsAuthError> {
        self.os_auth.verify(purpose, reason, self.owner_window())
    }

    /// The native handle of termiHub's focused (or first) window, used to
    /// parent the Windows Hello prompt. `None` elsewhere.
    fn owner_window(&self) -> Option<isize> {
        #[cfg(windows)]
        {
            use tauri::Manager;
            let guard = self.app_handle.read().ok()?;
            let handle = guard.as_ref()?;
            let windows = handle.webview_windows();
            let window = windows
                .values()
                .find(|w| w.is_focused().unwrap_or(false))
                .or_else(|| windows.values().next())?;
            window.hwnd().ok().map(|hwnd| hwnd.0 as isize)
        }
        #[cfg(not(windows))]
        {
            None
        }
    }

    /// Biometric-unlock state for the UI.
    pub fn biometric_unlock_status(&self) -> BiometricUnlockStatus {
        let capability = self.os_auth.capability(OsAuthPurpose::BiometricUnlock);
        let enabled = self.get_mode() == StorageMode::MasterPassword && self.biometric.is_enabled();
        BiometricUnlockStatus {
            supported: capability.available,
            enabled,
            method_label: capability.method_label,
            reason: capability.reason,
            protection: if enabled {
                self.biometric.protection()
            } else {
                None
            },
            os_enforced_available: capability.available && self.biometric.os_enforced_available(),
        }
    }

    /// Opt in to biometric unlock: re-verify `master_password` against the
    /// unlocked store, confirm the biometric with the OS, then enroll.
    pub fn enable_biometric_unlock(
        &self,
        master_password: &str,
    ) -> Result<(), BiometricUnlockError> {
        // Check the store and password first (no OS prompt for a typo).
        self.with_master_password_store(|store| {
            if !store.is_unlocked() {
                return Err(BiometricUnlockError::store_unavailable(
                    "Unlock saved passwords before turning on biometric unlock.",
                ));
            }
            match store.verify_password(master_password) {
                Ok(true) => Ok(()),
                Ok(false) => Err(BiometricUnlockError::WrongMasterPassword {
                    message: crate::credential::master_password::WRONG_MASTER_PASSWORD_MESSAGE
                        .to_string(),
                }),
                Err(e) => Err(BiometricUnlockError::other(format!(
                    "Could not verify the master password: {e}"
                ))),
            }
        })
        .unwrap_or_else(|| Err(not_master_password_mode()))?;

        let capability = self
            .os_auth
            .capability(OsAuthPurpose::EnableBiometricUnlock);
        if !capability.available {
            return Err(BiometricUnlockError::AuthFailed {
                message: capability
                    .reason
                    .unwrap_or_else(|| "Biometric unlock is not available.".to_string()),
            });
        }
        // Prompt without holding the backend lock. Prefers an OS-enforced key
        // and falls back to app-enforced (#3534).
        let new_key =
            self.biometric
                .prepare_enrollment(ENABLE_REASON, self.owner_window(), || {
                    self.verify_user(OsAuthPurpose::EnableBiometricUnlock, ENABLE_REASON)
                })?;

        self.with_master_password_store(|store| self.biometric.enable(store, new_key))
            .unwrap_or_else(|| Err(not_master_password_mode()))
    }

    /// Unlock the master-password store with biometrics. The caller applies
    /// the auto-lock gate and notifies the timer, exactly as for a password
    /// unlock. An already-unlocked store is a no-op (no prompt).
    pub fn unlock_with_biometrics(&self) -> Result<(), BiometricUnlockError> {
        let protection = self
            .with_master_password_store(|store| {
                if store.is_unlocked() {
                    return Ok(None);
                }
                self.biometric.precheck(store).map(Some)
            })
            .unwrap_or_else(|| Err(not_master_password_mode()))?;
        let Some(protection) = protection else {
            return Ok(());
        };

        // Prompt without holding the backend lock (a prompt can stay open for
        // minutes); the enrollment is re-checked under the lock afterwards.
        // An OS-enforced key is released by the OS's own prompt, so
        // termiHub's verification is not shown in addition.
        let released = match protection {
            KeyProtection::OsEnforced => self
                .biometric
                .release_os_enforced(UNLOCK_REASON, self.owner_window())?,
            KeyProtection::App => {
                Released::App(self.verify_user(OsAuthPurpose::BiometricUnlock, UNLOCK_REASON)?)
            }
        };

        self.with_master_password_store(|store| {
            if store.is_unlocked() {
                return Ok(());
            }
            self.biometric.unlock(store, released)
        })
        .unwrap_or_else(|| Err(not_master_password_mode()))?;

        // App-enforced → OS-enforced, or a per-machine OS key of an older
        // build → a per-profile one (#7678); a no-op otherwise.
        self.upgrade_biometric_key();
        Ok(())
    }

    /// Transparently re-wrap an app-enforced enrollment under an OS-enforced
    /// key after a successful unlock, when the OS supports it (#3534). Never
    /// fails the unlock: on error or cancel the old enrollment stays and the
    /// upgrade is not retried until the next app run.
    fn upgrade_biometric_key(&self) {
        if !self.biometric.take_upgrade_opportunity() {
            return;
        }
        let key = match self
            .biometric
            .create_os_enforced_key(ENABLE_REASON, self.owner_window())
        {
            Ok(key) => key,
            Err(e) => {
                info!(reason = %e, "biometric unlock key upgrade skipped");
                return;
            }
        };
        let result = self
            .with_master_password_store(|store| {
                self.biometric.enable(store, NewKey::OsEnforced(key))
            })
            .unwrap_or_else(|| Err(not_master_password_mode()));
        match result {
            Ok(()) => info!("biometric unlock key upgraded to OS-enforced protection"),
            Err(e) => warn!(error = %e, "biometric unlock key upgrade failed; keeping the old key"),
        }
    }

    /// Opt out of biometric unlock (deletes the enrollment). Idempotent.
    pub fn disable_biometric_unlock(&self) -> Result<()> {
        self.biometric.disable()
    }

    /// Change the master password, re-wrap the restore safety-copy keys and
    /// drop the biometric-unlock enrollment, which was bound to the old key.
    pub fn change_master_password(&self, current: &str, new: &str) -> Result<()> {
        let old_key = self
            .with_master_password_store(|store| store.key_material())
            .flatten();
        self.with_master_password_store(|store| store.change_password(current, new))
            .unwrap_or_else(|| {
                Err(anyhow::anyhow!(
                    "Passwords are not saved in termiHub (Master password)"
                ))
            })?;
        // Restore safety copies are wrapped with the vault key (#7673).
        let new_key = self
            .with_master_password_store(|store| store.key_material())
            .flatten();
        if let (Some((old_key, _)), Some((new_key, _))) = (old_key, new_key) {
            crate::backup::safety_keys::rewrap_vault_keys(&self.config_dir, &old_key, &new_key);
        }
        if let Err(e) = self.biometric.disable() {
            warn!(error = %e, "failed to remove biometric unlock after a master-password change");
        }
        Ok(())
    }

    /// Every saved credential in the active store, including OS keychain items
    /// written before termiHub's key index existed (#6820).
    ///
    /// `probe_keys` are the keys derivable from saved state (connections,
    /// agents, embedded servers, shared credentials). The OS keychain cannot be
    /// enumerated, so they are first adopted into its key index when the
    /// keychain holds them ([`CredentialStore::seed_key_index`], the same seed
    /// a store switch and a vault export run); then the index is listed. Only
    /// this store's own service and account names are looked up. The seed
    /// reads the keychain, so call this only from a user-initiated action. A
    /// no-op seed for the other stores, which list every key themselves.
    pub fn list_all_credentials(&self, probe_keys: &[CredentialKey]) -> Result<Vec<CredentialKey>> {
        self.seed_key_index(probe_keys);
        self.list_keys()
    }

    /// Delete every saved credential in the active store, keeping the store
    /// itself (its mode, and a master password) in place (#6814).
    ///
    /// Removes each key [`Self::list_all_credentials`] finds, so OS keychain
    /// items that predate the key index go too (#6820). Returns how many were
    /// removed. A locked master-password store fails before anything is removed.
    pub fn remove_all_credentials(&self, probe_keys: &[CredentialKey]) -> Result<usize> {
        let keys = self.list_all_credentials(probe_keys)?;
        for key in &keys {
            self.remove(key)?;
        }
        Ok(keys.len())
    }

    /// Reset a master-password store and drop its biometric-unlock enrollment.
    /// The old file is kept as a backup (#7669), whose path is returned.
    pub fn reset_master_password_store(&self) -> Result<Option<std::path::PathBuf>> {
        let backup = self
            .with_master_password_store(MasterPasswordStore::reset)
            .unwrap_or_else(|| {
                Err(anyhow::anyhow!(
                    "Passwords are not saved in termiHub (Master password)"
                ))
            })?;
        if let Err(e) = self.biometric.disable() {
            warn!(error = %e, "failed to remove biometric unlock after a store reset");
        }
        Ok(backup)
    }

    /// Where the master-password store keeps its file, whatever mode is active.
    /// Its reset backups (#7669) sit next to it.
    pub fn master_password_file(&self) -> PathBuf {
        self.config_dir.join(MASTER_PASSWORD_FILE_NAME)
    }

    /// Set up a new master password after a reset left the master-password
    /// mode without a file (#9017), and unlock the new, empty store.
    ///
    /// Refuses when the active mode is not the master password, or when a
    /// file already exists: that store is unlocked or changed instead, never
    /// replaced.
    pub fn set_up_master_password(&self, password: &str) -> Result<()> {
        self.with_master_password_store(|store| {
            if store.has_credentials_file() {
                anyhow::bail!(
                    "A master password is already set. Unlock saved passwords or change the \
                     master password instead."
                );
            }
            store.setup(password)
        })
        .unwrap_or_else(|| {
            Err(anyhow::anyhow!(
                "Passwords are not saved in termiHub (Master password)"
            ))
        })?;
        self.notify_auto_lock_unlocked();
        Ok(())
    }

    /// Create the appropriate backend for the given mode.
    fn create_backend(mode: &StorageMode, config_dir: &Path) -> StoreBackend {
        match mode {
            StorageMode::MasterPassword => {
                let file_path = config_dir.join(MASTER_PASSWORD_FILE_NAME);
                StoreBackend::MasterPassword(MasterPasswordStore::new(file_path))
            }
            StorageMode::OsKeychain => StoreBackend::OsKeychain(OsKeychainStore::with_index_file(
                config_dir.join(super::keychain_index::FILE_NAME),
            )),
            StorageMode::None => StoreBackend::Null(NullStore),
        }
    }
}

fn not_master_password_mode() -> BiometricUnlockError {
    BiometricUnlockError::store_unavailable(
        "Biometric unlock is only available when passwords are saved in termiHub (Master password).",
    )
}

/// Where the biometric-unlock wrapping key of the profile tagged `profile`
/// lives: the OS credential store, or an in-memory slot in unit tests (never
/// the real keychain).
fn default_biometric_slot(profile: &str) -> Box<dyn SecretSlot> {
    #[cfg(test)]
    {
        let _ = profile;
        Box::new(super::biometric_slot::MemorySlot::default())
    }
    #[cfg(not(test))]
    {
        Box::new(super::biometric_slot::KeyringSlot::for_profile(profile))
    }
}

/// The system-store reachability probe: a probe-only [`OsKeychainStore`]
/// (in-memory index, never writes) that keeps its own recheck interval. Unit
/// tests get one that answers `None` (never the real keychain); they inject
/// answers through `with_system_store_probe`.
fn default_system_store_probe() -> SystemStoreProbe {
    #[cfg(test)]
    {
        Box::new(|| None)
    }
    #[cfg(not(test))]
    {
        let store = OsKeychainStore::new();
        Box::new(move || store.system_store_reachable())
    }
}

/// The per-machine biometric-unlock keys of builds before #7678, migrated to
/// per-profile names. Unit tests get none (never the real keychain); they
/// inject fakes through `with_biometric_profile_keys`.
fn default_legacy_biometric_keys() -> super::biometric_legacy::LegacyKeys {
    #[cfg(test)]
    {
        super::biometric_legacy::LegacyKeys::default()
    }
    #[cfg(not(test))]
    {
        super::biometric_legacy::LegacyKeys::new(
            Box::new(super::biometric_slot::KeyringSlot::legacy()),
            platform_hw_key(None),
        )
    }
}

impl CredentialStore for CredentialManager {
    fn get(&self, key: &CredentialKey) -> Result<Option<String>> {
        let inner = self.inner.read().unwrap_or_else(|e| e.into_inner());
        let is_master_password_mode = matches!(*inner, StoreBackend::MasterPassword(_));
        let result = match *inner {
            StoreBackend::Null(ref s) => s.get(key),
            StoreBackend::MasterPassword(ref s) => s.get(key),
            StoreBackend::OsKeychain(ref s) => s.get(key),
        };
        drop(inner);
        if result.is_err() && is_master_password_mode {
            // Credential access failed — almost certainly because the store is locked.
            // Notify the UI so it can prompt the user to unlock on demand.
            self.emit_unlock_needed(key);
        } else {
            self.record_activity();
        }
        result
    }

    fn set(&self, key: &CredentialKey, value: &str) -> Result<()> {
        let inner = self.inner.read().unwrap_or_else(|e| e.into_inner());
        let result = match *inner {
            StoreBackend::Null(ref s) => s.set(key, value),
            StoreBackend::MasterPassword(ref s) => s.set(key, value),
            StoreBackend::OsKeychain(ref s) => s.set(key, value),
        };
        drop(inner);
        self.record_activity();
        result
    }

    fn remove(&self, key: &CredentialKey) -> Result<()> {
        let inner = self.inner.read().unwrap_or_else(|e| e.into_inner());
        let result = match *inner {
            StoreBackend::Null(ref s) => s.remove(key),
            StoreBackend::MasterPassword(ref s) => s.remove(key),
            StoreBackend::OsKeychain(ref s) => s.remove(key),
        };
        drop(inner);
        self.record_activity();
        result
    }

    fn remove_all_for_connection(&self, connection_id: &str) -> Result<()> {
        let inner = self.inner.read().unwrap_or_else(|e| e.into_inner());
        let result = match *inner {
            StoreBackend::Null(ref s) => s.remove_all_for_connection(connection_id),
            StoreBackend::MasterPassword(ref s) => s.remove_all_for_connection(connection_id),
            StoreBackend::OsKeychain(ref s) => s.remove_all_for_connection(connection_id),
        };
        drop(inner);
        self.record_activity();
        result
    }

    fn list_keys(&self) -> Result<Vec<CredentialKey>> {
        let inner = self.inner.read().unwrap_or_else(|e| e.into_inner());
        let result = match *inner {
            StoreBackend::Null(ref s) => s.list_keys(),
            StoreBackend::MasterPassword(ref s) => s.list_keys(),
            StoreBackend::OsKeychain(ref s) => s.list_keys(),
        };
        drop(inner);
        self.record_activity();
        result
    }

    fn seed_key_index(&self, candidates: &[CredentialKey]) {
        let inner = self.inner.read().unwrap_or_else(|e| e.into_inner());
        if let StoreBackend::OsKeychain(ref s) = *inner {
            s.seed_key_index(candidates);
        }
    }

    fn note_key_candidates(&self, keys: &[CredentialKey]) {
        let inner = self.inner.read().unwrap_or_else(|e| e.into_inner());
        if let StoreBackend::OsKeychain(ref s) = *inner {
            s.note_key_candidates(keys);
        }
    }

    fn set_many(&self, entries: &[(CredentialKey, String)]) -> Result<()> {
        let inner = self.inner.read().unwrap_or_else(|e| e.into_inner());
        let result = match *inner {
            StoreBackend::Null(ref s) => s.set_many(entries),
            StoreBackend::MasterPassword(ref s) => s.set_many(entries),
            StoreBackend::OsKeychain(ref s) => s.set_many(entries),
        };
        drop(inner);
        self.record_activity();
        result
    }

    fn status(&self) -> CredentialStoreStatus {
        let inner = self.inner.read().unwrap_or_else(|e| e.into_inner());
        match *inner {
            StoreBackend::Null(ref s) => s.status(),
            StoreBackend::MasterPassword(ref s) => s.status(),
            StoreBackend::OsKeychain(ref s) => s.status(),
        }
    }

    fn keeps_secrets(&self) -> bool {
        let inner = self.inner.read().unwrap_or_else(|e| e.into_inner());
        match *inner {
            StoreBackend::Null(ref s) => s.keeps_secrets(),
            StoreBackend::MasterPassword(ref s) => s.keeps_secrets(),
            StoreBackend::OsKeychain(ref s) => s.keeps_secrets(),
        }
    }

    fn vault_file(&self) -> Option<PathBuf> {
        let inner = self.inner.read().unwrap_or_else(|e| e.into_inner());
        match *inner {
            StoreBackend::MasterPassword(ref s) => s.vault_file(),
            _ => None,
        }
    }

    fn restore_seal_slot(&self, id: &str) -> Option<Box<dyn super::biometric_slot::SecretSlot>> {
        let inner = self.inner.read().unwrap_or_else(|e| e.into_inner());
        match *inner {
            StoreBackend::OsKeychain(ref s) => s.restore_seal_slot(id),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::credential::types::CredentialType;

    #[test]
    fn unlock_needed_payload_names_the_owner_and_secret_kind() {
        let server = CredentialKey::new("embedded-server:s1:ftp", CredentialType::Password);
        let json = serde_json::to_value(UnlockNeededPayload::for_key(&server)).unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "ownerId": "embedded-server:s1:ftp", "secret": "password" })
        );
        let key = CredentialKey::new("conn-1", CredentialType::KeyPassphrase);
        assert_eq!(UnlockNeededPayload::for_key(&key).secret, "passphrase");
        let fields = CredentialKey::new("conn-1", CredentialType::FieldSecrets);
        assert_eq!(UnlockNeededPayload::for_key(&fields).secret, "password");
    }

    #[test]
    fn new_creates_null_store_for_none_mode() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = CredentialManager::new(StorageMode::None, dir.path().to_path_buf());
        assert_eq!(mgr.get_mode(), StorageMode::None);
        assert_eq!(mgr.status(), CredentialStoreStatus::Unavailable);
    }

    #[test]
    fn new_creates_master_password_store() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = CredentialManager::new(StorageMode::MasterPassword, dir.path().to_path_buf());
        assert_eq!(mgr.get_mode(), StorageMode::MasterPassword);
        // Not set up yet, so unavailable
        assert_eq!(mgr.status(), CredentialStoreStatus::Unavailable);
    }

    #[test]
    fn new_creates_os_keychain_store() {
        // The status probes the platform store off macOS (#6964), and a CI
        // runner may have no Secret Service, so run against the `keyring`
        // mock: a reachable store on every platform.
        let _guard = crate::credential::os_keychain::test_support::install_mock();
        let dir = tempfile::tempdir().unwrap();
        let mgr = CredentialManager::new(StorageMode::OsKeychain, dir.path().to_path_buf());
        assert_eq!(mgr.get_mode(), StorageMode::OsKeychain);
        // A reachable native store has no in-app lock state — always unlocked.
        assert_eq!(mgr.status(), CredentialStoreStatus::Unlocked);
    }

    // Regression: a thread that panics while holding the backend lock must not
    // cascade that panic to every later credential access. The lock guards use
    // `.unwrap_or_else(|e| e.into_inner())`, so a poisoned lock degrades to its
    // inner value instead of re-panicking.
    #[test]
    fn poisoned_lock_recovers_instead_of_cascading() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = Arc::new(CredentialManager::new(
            StorageMode::None,
            dir.path().to_path_buf(),
        ));

        // Poison the backend RwLock by panicking while holding a write guard.
        let poisoner = Arc::clone(&mgr);
        let handle = std::thread::spawn(move || {
            let _guard = poisoner.inner.write().unwrap();
            panic!("intentional panic to poison the credential store lock");
        });
        assert!(handle.join().is_err(), "poisoning thread should panic");
        assert!(mgr.inner.is_poisoned(), "backend lock should be poisoned");

        // Reads must still succeed via the recovered guard, not re-panic.
        assert_eq!(mgr.get_mode(), StorageMode::None);
        // Writes through the poisoned lock must also recover.
        mgr.switch_store(StorageMode::MasterPassword).unwrap();
        assert_eq!(mgr.get_mode(), StorageMode::MasterPassword);
    }

    #[test]
    fn has_auto_lock_timer_false_before_install() {
        // When the auto-lock timer thread fails to spawn, no timer is
        // installed. `has_auto_lock_timer` must report `false` so callers can
        // refuse to unlock the store (fail-safe) rather than leave credentials
        // unlocked with nothing to auto-lock them.
        let dir = tempfile::tempdir().unwrap();
        let mgr = CredentialManager::new(StorageMode::MasterPassword, dir.path().to_path_buf());
        assert!(!mgr.has_auto_lock_timer());
    }

    #[test]
    fn switch_store_changes_mode() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = CredentialManager::new(StorageMode::None, dir.path().to_path_buf());
        assert_eq!(mgr.get_mode(), StorageMode::None);

        mgr.switch_store(StorageMode::MasterPassword).unwrap();
        assert_eq!(mgr.get_mode(), StorageMode::MasterPassword);

        mgr.switch_store(StorageMode::OsKeychain).unwrap();
        assert_eq!(mgr.get_mode(), StorageMode::OsKeychain);

        mgr.switch_store(StorageMode::None).unwrap();
        assert_eq!(mgr.get_mode(), StorageMode::None);
    }

    fn unlocked_master_password_manager(dir: &Path) -> (CredentialManager, CredentialKey) {
        let mgr = CredentialManager::new(StorageMode::MasterPassword, dir.to_path_buf());
        mgr.with_master_password_store(|s| s.setup("master-pw"))
            .unwrap()
            .unwrap();
        let key = CredentialKey::new("conn-pending", CredentialType::Password);
        mgr.set(&key, "secret").unwrap();
        (mgr, key)
    }

    #[test]
    fn rollback_switch_restores_previous_store_still_unlocked() {
        let dir = tempfile::tempdir().unwrap();
        let (mgr, key) = unlocked_master_password_manager(dir.path());

        let pending = mgr.begin_switch(StorageMode::None);
        assert_eq!(mgr.get_mode(), StorageMode::None);
        assert_eq!(pending.previous_mode(), StorageMode::MasterPassword);
        assert!(pending.previous_is_unlocked());

        mgr.rollback_switch(pending);
        assert_eq!(mgr.get_mode(), StorageMode::MasterPassword);
        assert_eq!(mgr.status(), CredentialStoreStatus::Unlocked);
        assert_eq!(mgr.get(&key).unwrap(), Some("secret".to_string()));
    }

    #[test]
    fn commit_switch_locks_previous_master_password_store() {
        let dir = tempfile::tempdir().unwrap();
        let (mgr, key) = unlocked_master_password_manager(dir.path());

        let pending = mgr.begin_switch(StorageMode::None);
        mgr.commit_switch(pending);
        assert_eq!(mgr.get_mode(), StorageMode::None);

        // Re-opening the file-backed store still finds the credential: commit
        // locks the old store but never deletes its data.
        mgr.switch_store(StorageMode::MasterPassword).unwrap();
        assert_eq!(mgr.status(), CredentialStoreStatus::Locked);
        mgr.with_master_password_store(|s| s.unlock("master-pw"))
            .unwrap()
            .unwrap();
        assert_eq!(mgr.get(&key).unwrap(), Some("secret".to_string()));
    }

    #[test]
    fn remove_from_previous_clears_the_source_store() {
        let dir = tempfile::tempdir().unwrap();
        let (mgr, key) = unlocked_master_password_manager(dir.path());

        let pending = mgr.begin_switch(StorageMode::None);
        pending.remove_from_previous(&key).unwrap();
        mgr.rollback_switch(pending);
        assert_eq!(mgr.get(&key).unwrap(), None);
    }

    #[test]
    fn credential_store_trait_delegates_to_os_keychain() {
        // Install the process-global keyring mock backend (serialized so it is
        // not swapped out by a concurrently running keychain test).
        let _mock = crate::credential::os_keychain::test_support::install_mock();

        let dir = tempfile::tempdir().unwrap();
        let mgr = CredentialManager::new(StorageMode::OsKeychain, dir.path().to_path_buf());

        let key = CredentialKey::new("conn-mgr-keychain", CredentialType::Password);
        mgr.set(&key, "keychain-secret").unwrap();
        assert_eq!(mgr.get(&key).unwrap(), Some("keychain-secret".to_string()));

        mgr.remove(&key).unwrap();
        assert_eq!(mgr.get(&key).unwrap(), None);
    }

    #[test]
    fn credential_store_trait_delegates_to_null() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = CredentialManager::new(StorageMode::None, dir.path().to_path_buf());
        let key = CredentialKey::new("conn-1", CredentialType::Password);

        // NullStore always returns None/Ok
        assert_eq!(mgr.get(&key).unwrap(), None);
        assert!(mgr.set(&key, "secret").is_ok());
        assert_eq!(mgr.get(&key).unwrap(), None); // NullStore doesn't persist
    }

    #[test]
    fn set_up_master_password_after_a_reset_unlocks_a_new_empty_store() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = CredentialManager::new(StorageMode::MasterPassword, dir.path().to_path_buf());
        mgr.with_master_password_store(|s| s.setup("old-pw"))
            .unwrap()
            .unwrap();
        let key = CredentialKey::new("conn-1", CredentialType::Password);
        mgr.set(&key, "old-secret").unwrap();
        let backup = mgr.reset_master_password_store().unwrap().unwrap();
        assert_eq!(mgr.status(), CredentialStoreStatus::Unavailable);

        mgr.set_up_master_password("new-pw").unwrap();
        assert_eq!(mgr.status(), CredentialStoreStatus::Unlocked);
        assert_eq!(mgr.get(&key).unwrap(), None);
        assert!(backup.exists(), "the kept file stays");
        assert_eq!(
            mgr.master_password_file(),
            dir.path().join("credentials.enc")
        );
    }

    #[test]
    fn set_up_master_password_never_replaces_an_existing_store() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = CredentialManager::new(StorageMode::MasterPassword, dir.path().to_path_buf());
        mgr.with_master_password_store(|s| s.setup("old-pw"))
            .unwrap()
            .unwrap();
        let key = CredentialKey::new("conn-1", CredentialType::Password);
        mgr.set(&key, "kept").unwrap();
        mgr.with_master_password_store(|s| s.lock());

        assert!(mgr.set_up_master_password("other-pw").is_err());
        mgr.with_master_password_store(|s| s.unlock("old-pw"))
            .unwrap()
            .unwrap();
        assert_eq!(mgr.get(&key).unwrap(), Some("kept".to_string()));
    }

    #[test]
    fn set_up_master_password_is_refused_outside_master_password_mode() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = CredentialManager::new(StorageMode::None, dir.path().to_path_buf());
        assert!(mgr.set_up_master_password("pw").is_err());
        assert!(!dir.path().join("credentials.enc").exists());
    }

    #[test]
    fn credential_store_trait_delegates_to_master_password() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = CredentialManager::new(StorageMode::MasterPassword, dir.path().to_path_buf());

        // Set up the master password store
        mgr.with_master_password_store(|s| s.setup("test-pw"))
            .unwrap()
            .unwrap();

        let key = CredentialKey::new("conn-1", CredentialType::Password);
        mgr.set(&key, "my-secret").unwrap();
        assert_eq!(mgr.get(&key).unwrap(), Some("my-secret".to_string()));
    }

    #[test]
    fn sudo_password_round_trip_and_removal() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = CredentialManager::new(StorageMode::MasterPassword, dir.path().to_path_buf());

        // Set up the master password store
        mgr.with_master_password_store(|s| s.setup("test-pw"))
            .unwrap()
            .unwrap();

        // store -> get -> remove of a SudoPassword credential
        let sudo_key = CredentialKey::new("conn-sudo", CredentialType::SudoPassword);
        mgr.set(&sudo_key, "elevated-secret").unwrap();
        assert_eq!(
            mgr.get(&sudo_key).unwrap(),
            Some("elevated-secret".to_string())
        );
        mgr.remove(&sudo_key).unwrap();
        assert_eq!(mgr.get(&sudo_key).unwrap(), None);

        // remove_all_for_connection clears SudoPassword alongside Password/KeyPassphrase
        let pw_key = CredentialKey::new("conn-sudo", CredentialType::Password);
        let kp_key = CredentialKey::new("conn-sudo", CredentialType::KeyPassphrase);
        mgr.set(&pw_key, "pass").unwrap();
        mgr.set(&kp_key, "phrase").unwrap();
        mgr.set(&sudo_key, "elevated-secret").unwrap();

        mgr.remove_all_for_connection("conn-sudo").unwrap();

        assert_eq!(mgr.get(&pw_key).unwrap(), None);
        assert_eq!(mgr.get(&kp_key).unwrap(), None);
        assert_eq!(mgr.get(&sudo_key).unwrap(), None);
    }

    #[test]
    fn get_on_locked_store_returns_error() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = CredentialManager::new(StorageMode::MasterPassword, dir.path().to_path_buf());

        // Set up and then lock the master password store
        mgr.with_master_password_store(|s| s.setup("test-pw"))
            .unwrap()
            .unwrap();
        mgr.with_master_password_store(|s| s.lock()).unwrap();

        let key = CredentialKey::new("conn-1", CredentialType::Password);
        // get() must fail when locked; without an app_handle the emit is silently skipped
        assert!(mgr.get(&key).is_err());
    }

    #[test]
    fn with_master_password_store_returns_none_for_null() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = CredentialManager::new(StorageMode::None, dir.path().to_path_buf());
        let result = mgr.with_master_password_store(|_| 42);
        assert!(result.is_none());
    }

    #[test]
    fn with_master_password_store_returns_some_for_master_password() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = CredentialManager::new(StorageMode::MasterPassword, dir.path().to_path_buf());
        let result = mgr.with_master_password_store(|_| 42);
        assert_eq!(result, Some(42));
    }

    #[test]
    fn remove_all_credentials_empties_the_store_and_keeps_it_unlocked() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = CredentialManager::new(StorageMode::MasterPassword, dir.path().to_path_buf());
        mgr.with_master_password_store(|s| s.setup("test-pw"))
            .unwrap()
            .unwrap();
        mgr.set(&CredentialKey::new("c1", CredentialType::Password), "a")
            .unwrap();
        mgr.set(
            &CredentialKey::new("c2", CredentialType::KeyPassphrase),
            "b",
        )
        .unwrap();

        assert_eq!(mgr.remove_all_credentials(&[]).unwrap(), 2);
        assert!(mgr.list_keys().unwrap().is_empty());
        // The store and its master password stay: nothing to set up again.
        assert_eq!(mgr.status(), CredentialStoreStatus::Unlocked);
    }

    #[test]
    fn remove_all_credentials_on_an_empty_store_removes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = CredentialManager::new(StorageMode::None, dir.path().to_path_buf());
        assert_eq!(mgr.remove_all_credentials(&[]).unwrap(), 0);
    }

    /// An OS keychain manager on the `keyring` mock (never the real keychain)
    /// holding `keys`, with its key index emptied as if they were saved before
    /// the index existed (#6820).
    fn keychain_with_unindexed(dir: &std::path::Path, keys: &[CredentialKey]) -> CredentialManager {
        let mgr = CredentialManager::new(StorageMode::OsKeychain, dir.to_path_buf());
        for key in keys {
            mgr.set(key, "secret").unwrap();
        }
        match *mgr.inner.read().unwrap() {
            StoreBackend::OsKeychain(ref store) => store.forget_index_for_test(),
            _ => unreachable!("an OS keychain manager"),
        }
        assert!(mgr.list_keys().unwrap().is_empty());
        mgr
    }

    #[test]
    fn list_all_credentials_adopts_keychain_items_missing_from_the_index() {
        let _guard = crate::credential::os_keychain::test_support::install_mock();
        let dir = tempfile::tempdir().unwrap();
        let saved = CredentialKey::new("conn-old", CredentialType::Password);
        let never_saved = CredentialKey::new("conn-old", CredentialType::KeyPassphrase);
        let mgr = keychain_with_unindexed(dir.path(), std::slice::from_ref(&saved));

        let all = mgr
            .list_all_credentials(&[saved.clone(), never_saved])
            .unwrap();

        assert_eq!(all, vec![saved.clone()]);
        // Adopted: the plain index-only count now sees it as well.
        assert_eq!(mgr.list_keys().unwrap(), vec![saved]);
    }

    #[test]
    fn remove_all_credentials_deletes_keychain_items_missing_from_the_index() {
        let _guard = crate::credential::os_keychain::test_support::install_mock();
        let dir = tempfile::tempdir().unwrap();
        let old = CredentialKey::new("conn-old", CredentialType::Password);
        let mgr = keychain_with_unindexed(dir.path(), std::slice::from_ref(&old));
        let indexed = CredentialKey::new("conn-new", CredentialType::Password);
        mgr.set(&indexed, "new-secret").unwrap();

        assert_eq!(
            mgr.remove_all_credentials(std::slice::from_ref(&old))
                .unwrap(),
            2
        );

        assert_eq!(mgr.get(&old).unwrap(), None);
        assert_eq!(mgr.get(&indexed).unwrap(), None);
        assert!(mgr.list_all_credentials(&[old]).unwrap().is_empty());
    }

    #[test]
    fn remove_all_credentials_leaves_keys_it_was_not_given_to_probe() {
        // Only derivable keys are looked up, so nothing outside termiHub's own
        // naming is ever touched; an un-indexed key nobody derives stays.
        let _guard = crate::credential::os_keychain::test_support::install_mock();
        let dir = tempfile::tempdir().unwrap();
        let orphan = CredentialKey::new("conn-gone", CredentialType::Password);
        let mgr = keychain_with_unindexed(dir.path(), std::slice::from_ref(&orphan));

        assert_eq!(mgr.remove_all_credentials(&[]).unwrap(), 0);
        assert_eq!(mgr.get(&orphan).unwrap().as_deref(), Some("secret"));
    }
}
