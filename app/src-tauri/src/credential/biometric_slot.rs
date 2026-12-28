//! Where the app-enforced biometric-unlock wrapping key is kept (#3433).
//!
//! The app-enforced path stores a random wrapping key in the OS credential
//! store (macOS login Keychain / Windows Credential Manager) and only reads
//! it after termiHub's own OS verification. The OS-enforced path (#3534) is
//! [`HardwareKeyProtector`](super::hw_key::HardwareKeyProtector) instead.
//!
//! Both keys are named per config folder ([`profile_tag`], #7678): the
//! installed app and a portable copy (or a second config folder) on one
//! machine each keep their own key. Builds before #7678 used one
//! per-machine name ([`LEGACY_ACCOUNT`]); such an item is migrated once it
//! has opened this profile's vault.

use std::path::Path;
use std::sync::{Arc, Mutex};

use anyhow::{Context, Result};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use super::keychain_namespace::KeychainNamespace;
use super::keyring_thread::off_runtime;

/// Base OS credential-store service name for the wrapping key. Distinct from the
/// `termiHub` service used by OS-keychain credential storage; namespaced per
/// build like it (see [`KeychainNamespace`], #5478).
const KEYRING_SERVICE: &str = "termiHub-biometric-unlock";
/// OS credential-store account name of the wrapping key before #7678: one
/// per machine, shared by every config folder. Now only a migration source.
pub const LEGACY_ACCOUNT: &str = "master-password-store";
/// Bytes of the config folder's SHA-256 kept in [`profile_tag`].
const PROFILE_TAG_BYTES: usize = 8;

/// A stable tag naming one termiHub profile (config folder) in the OS
/// credential store: the first 8 bytes, as hex, of the SHA-256 of the
/// canonical config folder path. The same folder always yields the same tag
/// however it is spelled; a folder that cannot be canonicalized (it does not
/// exist yet) is hashed as given.
pub fn profile_tag(config_dir: &Path) -> String {
    let canonical = std::fs::canonicalize(config_dir).unwrap_or_else(|_| config_dir.to_path_buf());
    let digest = Sha256::digest(canonical.as_os_str().as_encoded_bytes());
    hex::encode(&digest[..PROFILE_TAG_BYTES])
}

/// The OS credential-store account of the wrapping key for the profile
/// tagged `tag` (see [`profile_tag`]).
pub fn profile_account(tag: &str) -> String {
    format!("{LEGACY_ACCOUNT}-{tag}")
}

/// Where the wrapping key is kept. Abstracted so tests never touch the real
/// OS credential store.
pub trait SecretSlot: Send + Sync {
    /// Read the stored secret, `None` when there is none.
    fn read(&self) -> Result<Option<Zeroizing<String>>>;
    /// Store (or replace) the secret.
    fn write(&self, value: &str) -> Result<()>;
    /// Delete the secret. Deleting a missing secret is not an error.
    fn delete(&self) -> Result<()>;
}

impl<T: SecretSlot + ?Sized> SecretSlot for Arc<T> {
    fn read(&self) -> Result<Option<Zeroizing<String>>> {
        (**self).read()
    }

    fn write(&self, value: &str) -> Result<()> {
        (**self).write(value)
    }

    fn delete(&self) -> Result<()> {
        (**self).delete()
    }
}

/// [`SecretSlot`] in the native OS credential store via `keyring-core`.
///
/// [`Self::for_profile`] holds a profile's biometric-unlock wrapping key;
/// [`Self::new`] names any other entry (a backup restore's seal key, #4414).
/// Unit tests use `MemorySlot` instead, except the opt-in real-keychain tests
/// (#4659).
pub struct KeyringSlot {
    service: String,
    account: String,
    entry: Mutex<Option<Arc<keyring_core::Entry>>>,
}

impl KeyringSlot {
    /// The wrapping-key slot of the profile tagged `tag` (see [`profile_tag`]).
    pub fn for_profile(tag: &str) -> Self {
        Self::new(
            &KeychainNamespace::current().name(KEYRING_SERVICE),
            &profile_account(tag),
        )
    }

    /// The per-machine wrapping-key slot of builds before #7678, read only to
    /// migrate it.
    pub fn legacy() -> Self {
        Self::new(
            &KeychainNamespace::current().name(KEYRING_SERVICE),
            LEGACY_ACCOUNT,
        )
    }

    /// A slot for the OS credential-store entry `service`/`account`.
    pub fn new(service: &str, account: &str) -> Self {
        Self {
            service: service.to_string(),
            account: account.to_string(),
            entry: Mutex::new(None),
        }
    }

    fn entry(&self) -> Result<Arc<keyring_core::Entry>> {
        let mut guard = self.entry.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = guard.as_ref() {
            return Ok(entry.clone());
        }
        let entry = Arc::new(
            super::keyring_backend::open_entry(&self.service, &self.account).with_context(
                || {
                    format!(
                        "Failed to open the entry {} in {}",
                        self.service,
                        super::store_name::system_store_name().place
                    )
                },
            )?,
        );
        *guard = Some(entry.clone());
        Ok(entry)
    }
}

// Every keyring call runs through `off_runtime`: these are reached from async
// commands (change master password, store switch, reset), and on Linux a
// keyring call on a Tokio worker panics (see `keyring_thread`).
impl SecretSlot for KeyringSlot {
    fn read(&self) -> Result<Option<Zeroizing<String>>> {
        let entry = self.entry()?;
        match off_runtime(|| entry.get_password()) {
            Ok(value) => Ok(Some(Zeroizing::new(value))),
            Err(keyring_core::Error::NoEntry) => Ok(None),
            Err(e) => Err(e).with_context(|| format!("Failed to read the {} secret", self.service)),
        }
    }

    fn write(&self, value: &str) -> Result<()> {
        let entry = self.entry()?;
        off_runtime(|| entry.set_password(value))
            .with_context(|| format!("Failed to store the {} secret", self.service))
    }

    fn delete(&self) -> Result<()> {
        let entry = self.entry()?;
        match off_runtime(|| entry.delete_credential()) {
            Ok(()) | Err(keyring_core::Error::NoEntry) => Ok(()),
            Err(e) => {
                Err(e).with_context(|| format!("Failed to delete the {} secret", self.service))
            }
        }
    }
}

/// In-memory [`SecretSlot`] for tests.
#[cfg(test)]
#[derive(Default)]
pub struct MemorySlot {
    value: Mutex<Option<String>>,
    /// When set, `write` fails (to exercise rollback).
    pub fail_writes: std::sync::atomic::AtomicBool,
}

#[cfg(test)]
impl MemorySlot {
    /// Whether a secret is currently stored.
    pub fn has_value(&self) -> bool {
        self.value.lock().unwrap().is_some()
    }

    /// Replace the stored secret directly (simulates tampering / loss).
    pub fn overwrite(&self, value: Option<&str>) {
        *self.value.lock().unwrap() = value.map(str::to_string);
    }
}

#[cfg(test)]
impl SecretSlot for MemorySlot {
    fn read(&self) -> Result<Option<Zeroizing<String>>> {
        Ok(self.value.lock().unwrap().clone().map(Zeroizing::new))
    }

    fn write(&self, value: &str) -> Result<()> {
        if self.fail_writes.load(std::sync::atomic::Ordering::SeqCst) {
            anyhow::bail!("simulated write failure");
        }
        *self.value.lock().unwrap() = Some(value.to_string());
        Ok(())
    }

    fn delete(&self) -> Result<()> {
        *self.value.lock().unwrap() = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The default slot's service is namespaced per build, so a debug build
    /// never addresses the installed app's wrapping key (#5478). Constructing
    /// a slot does not touch the keychain.
    #[test]
    fn default_slot_uses_the_build_keychain_namespace() {
        for slot in [
            KeyringSlot::for_profile("0123456789abcdef"),
            KeyringSlot::legacy(),
        ] {
            assert_eq!(
                slot.service,
                KeychainNamespace::current().name(KEYRING_SERVICE)
            );
            if cfg!(debug_assertions) {
                assert_ne!(slot.service, KEYRING_SERVICE);
            }
        }
    }

    /// Each profile's wrapping key has its own account (#7678); the legacy
    /// account keeps its pre-#7678 name so it can be migrated.
    #[test]
    fn profile_slots_are_named_per_config_folder() {
        assert_eq!(KeyringSlot::legacy().account, LEGACY_ACCOUNT);
        assert_eq!(
            KeyringSlot::for_profile("0123456789abcdef").account,
            "master-password-store-0123456789abcdef"
        );
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let tag = profile_tag(a.path());
        assert_eq!(tag.len(), PROFILE_TAG_BYTES * 2);
        assert!(tag.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(tag, profile_tag(b.path()));
        // A folder that does not exist yet still gets a stable tag.
        let missing = a.path().join("not-yet");
        assert_eq!(profile_tag(&missing), profile_tag(&missing));
    }
}
