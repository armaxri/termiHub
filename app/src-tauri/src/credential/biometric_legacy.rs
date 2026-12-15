//! The per-machine biometric-unlock keys of builds before #7678.
//!
//! Those builds named the app-enforced key (`termiHub-biometric-unlock` /
//! `master-password-store`) and the OS-enforced key (`…-v2`) once per
//! machine, so every termiHub profile on the machine shared them. The keys
//! are now named per config folder; a legacy key is still *read* as a
//! fallback, and moved to the per-profile name once it has opened this
//! profile's vault — which proves it is this profile's key and not another
//! profile's. A legacy key that does not open the vault is never deleted: it
//! may belong to the other profile.

use std::sync::atomic::{AtomicBool, Ordering};

use tracing::{info, warn};
use zeroize::Zeroizing;

use super::biometric_slot::SecretSlot;
use super::hw_key::{HardwareKeyProtector, HwKeyError, WrappingKey};

/// The legacy key stores of one [`BiometricUnlock`](super::biometric_unlock::BiometricUnlock).
#[derive(Default)]
pub struct LegacyKeys {
    slot: Option<Box<dyn SecretSlot>>,
    hw: Option<Box<dyn HardwareKeyProtector>>,
    /// Set when the last OS-enforced release came from the legacy key; the
    /// key is re-created under the per-profile name after the unlock.
    hw_in_use: AtomicBool,
}

impl LegacyKeys {
    /// Legacy stores to migrate from: the app-enforced `slot` and the
    /// OS-enforced `hw` key.
    pub fn new(slot: Box<dyn SecretSlot>, hw: Box<dyn HardwareKeyProtector>) -> Self {
        Self {
            slot: Some(slot),
            hw: Some(hw),
            hw_in_use: AtomicBool::new(false),
        }
    }

    /// The legacy app-enforced key, `None` when there is none (or no legacy
    /// store is configured).
    pub fn read_app_key(&self) -> anyhow::Result<Option<Zeroizing<String>>> {
        match &self.slot {
            Some(slot) => slot.read(),
            None => Ok(None),
        }
    }

    /// Move the legacy app-enforced key, which just opened this profile's
    /// vault, to the profile's own slot. Never fails the unlock: on error the
    /// legacy key stays and the move is retried on the next unlock.
    pub fn migrate_app_key(&self, own: &dyn SecretSlot, encoded_key: &str) {
        let Some(legacy) = &self.slot else { return };
        if let Err(e) = own.write(encoded_key) {
            warn!(error = %e, "failed to move the biometric unlock key to its per-profile name");
            return;
        }
        if let Err(e) = legacy.delete() {
            warn!(error = %e, "failed to delete the per-machine biometric unlock key");
        }
        info!("biometric unlock key moved to its per-profile name");
    }

    /// Delete the legacy app-enforced key when `is_ours` confirms it opens
    /// this profile's enrollment. Another profile's key is left alone.
    pub fn delete_app_key_if_ours(&self, is_ours: impl FnOnce(&str) -> bool) {
        let Some(legacy) = &self.slot else { return };
        let Ok(Some(encoded_key)) = legacy.read() else {
            return;
        };
        if !is_ours(&encoded_key) {
            return;
        }
        if let Err(e) = legacy.delete() {
            warn!(error = %e, "failed to delete the per-machine biometric unlock key");
        }
    }

    /// Release the legacy OS-enforced key (prompts), after the per-profile
    /// key turned out to be missing. `None` when no legacy key store is
    /// configured.
    pub fn release_hw(
        &self,
        reason: &str,
        owner_window: Option<isize>,
    ) -> Option<Result<WrappingKey, HwKeyError>> {
        let hw = self.hw.as_ref()?;
        let result = hw.release(reason, owner_window);
        self.hw_in_use.store(result.is_ok(), Ordering::SeqCst);
        Some(result)
    }

    /// Whether the current enrollment was last opened with the legacy
    /// OS-enforced key, so it still needs re-creating under the per-profile
    /// name.
    pub fn hw_in_use(&self) -> bool {
        self.hw_in_use.load(Ordering::SeqCst)
    }

    /// Forget that the legacy OS-enforced key was used (the enrollment it
    /// opened is gone or was rejected). The key itself is kept: it may be
    /// another profile's.
    pub fn forget_hw(&self) {
        self.hw_in_use.store(false, Ordering::SeqCst);
    }

    /// The enrollment the legacy OS-enforced key opened now has a
    /// per-profile key: delete the legacy one.
    pub fn retire_hw(&self) {
        if !self.hw_in_use.swap(false, Ordering::SeqCst) {
            return;
        }
        if let Some(hw) = &self.hw {
            if let Err(e) = hw.delete() {
                warn!(error = %e, "failed to delete the per-machine OS-enforced biometric key");
            }
        }
    }
}
