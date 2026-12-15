//! Tests for per-config-folder biometric-unlock key names (#7678).
//!
//! Two termiHub profiles on one machine (the installed app and a portable
//! copy, or a second config folder) used to share one keychain item, so each
//! overwrote the other's wrapping key and the next failed unlock deleted it
//! for both. Keys are now named per config folder; an item under the old
//! per-machine name is migrated once, after it has proven it belongs to this
//! profile by opening its vault.
//!
//! Everything runs against a fake keychain ([`FakeKeychain`]), a scripted
//! [`MockHwKey`] per OS-enforced item and [`MockVerifier`]: no real keychain,
//! no real prompt.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

use super::*;
use crate::credential::biometric_slot::{profile_account, profile_tag, LEGACY_ACCOUNT};
use crate::credential::hw_key::mock::{HwCall, MockHwKey};
use crate::credential::os_auth::mock::MockVerifier;
use crate::credential::types::{CredentialKey, CredentialStoreStatus, CredentialType};
use crate::credential::{CredentialManager, CredentialStore, StorageMode};

const MASTER: &str = "master-pw";
const FINGERPRINT: [u8; 32] = [0xA1; 32];

/// One shared credential store: items keyed by account name, like the OS
/// keychain entries of one service.
#[derive(Clone, Default)]
struct FakeKeychain(Arc<Mutex<HashMap<String, String>>>);

impl FakeKeychain {
    fn slot(&self, account: &str) -> Box<dyn SecretSlot> {
        Box::new(FakeItem {
            keychain: self.clone(),
            account: account.to_string(),
        })
    }

    fn has(&self, account: &str) -> bool {
        self.0.lock().unwrap().contains_key(account)
    }

    fn value(&self, account: &str) -> Option<String> {
        self.0.lock().unwrap().get(account).cloned()
    }
}

struct FakeItem {
    keychain: FakeKeychain,
    account: String,
}

impl SecretSlot for FakeItem {
    fn read(&self) -> anyhow::Result<Option<Zeroizing<String>>> {
        Ok(self.keychain.value(&self.account).map(Zeroizing::new))
    }

    fn write(&self, value: &str) -> anyhow::Result<()> {
        self.keychain
            .0
            .lock()
            .unwrap()
            .insert(self.account.clone(), value.to_string());
        Ok(())
    }

    fn delete(&self) -> anyhow::Result<()> {
        self.keychain.0.lock().unwrap().remove(&self.account);
        Ok(())
    }
}

fn secret_key() -> CredentialKey {
    CredentialKey::new("conn-1", CredentialType::Password)
}

fn verifier() -> Box<MockVerifier> {
    Box::new(MockVerifier::succeeding(16, Some(FINGERPRINT)))
}

/// The per-profile account a build after #7678 uses for `dir`.
fn account_for(dir: &Path) -> String {
    profile_account(&profile_tag(dir))
}

/// A manager as built before #7678: its app-enforced key lives under the
/// per-machine [`LEGACY_ACCOUNT`] and its OS-enforced key is `legacy_hw`.
fn old_build(dir: &Path, keychain: &FakeKeychain, legacy_hw: Arc<MockHwKey>) -> CredentialManager {
    CredentialManager::new(StorageMode::MasterPassword, dir.to_path_buf())
        .with_os_auth(verifier())
        .with_biometric_keys(keychain.slot(LEGACY_ACCOUNT), Box::new(legacy_hw))
}

/// A manager as built after #7678: per-profile names, with the per-machine
/// items as the migration source.
fn new_build(
    dir: &Path,
    keychain: &FakeKeychain,
    hw: Arc<MockHwKey>,
    legacy_hw: Arc<MockHwKey>,
) -> CredentialManager {
    CredentialManager::new(StorageMode::MasterPassword, dir.to_path_buf())
        .with_os_auth(verifier())
        .with_biometric_profile_keys(
            keychain.slot(&account_for(dir)),
            Box::new(hw),
            keychain.slot(LEGACY_ACCOUNT),
            Box::new(legacy_hw),
        )
}

/// Set up a store with one secret in `mgr`, turn biometric unlock on, lock.
fn set_up_and_enroll(mgr: &CredentialManager) {
    mgr.with_master_password_store(|s| s.setup(MASTER))
        .unwrap()
        .unwrap();
    mgr.set(&secret_key(), "s3cret-value").unwrap();
    mgr.enable_biometric_unlock(MASTER).unwrap();
    lock(mgr);
}

fn lock(mgr: &CredentialManager) {
    mgr.with_master_password_store(|s| s.lock()).unwrap();
}

fn assert_unlocked(mgr: &CredentialManager) {
    assert_eq!(mgr.status(), CredentialStoreStatus::Unlocked);
    assert_eq!(
        mgr.get(&secret_key()).unwrap().as_deref(),
        Some("s3cret-value")
    );
}

fn unavailable_hw() -> Arc<MockHwKey> {
    Arc::new(MockHwKey::unavailable())
}

// --- naming ---

#[test]
fn two_config_folders_get_distinct_item_names() {
    let a = tempfile::tempdir().unwrap();
    let b = tempfile::tempdir().unwrap();

    assert_ne!(profile_tag(a.path()), profile_tag(b.path()));
    assert_ne!(account_for(a.path()), account_for(b.path()));
    assert_ne!(account_for(a.path()), LEGACY_ACCOUNT);
    assert_ne!(account_for(b.path()), LEGACY_ACCOUNT);

    // Stable: the same folder, however it is spelled, keeps its name.
    assert_eq!(profile_tag(a.path()), profile_tag(a.path()));
    let sub = a.path().join("sub");
    std::fs::create_dir(&sub).unwrap();
    assert_eq!(profile_tag(a.path()), profile_tag(&sub.join("..")));
}

// --- no collision ---

#[test]
fn portable_and_installed_copies_no_longer_collide() {
    for available in [false, true] {
        let keychain = FakeKeychain::default();
        let installed_dir = tempfile::tempdir().unwrap();
        let portable_dir = tempfile::tempdir().unwrap();
        let installed_hw = Arc::new(MockHwKey::available(false));
        let portable_hw = Arc::new(MockHwKey::available(false));
        installed_hw.set_available(available);
        portable_hw.set_available(available);

        let installed = new_build(
            installed_dir.path(),
            &keychain,
            installed_hw.clone(),
            unavailable_hw(),
        );
        let portable = new_build(
            portable_dir.path(),
            &keychain,
            portable_hw.clone(),
            unavailable_hw(),
        );
        set_up_and_enroll(&installed);
        // The portable copy turns biometric unlock on after the installed app.
        set_up_and_enroll(&portable);

        for _ in 0..2 {
            installed.unlock_with_biometrics().unwrap();
            assert_unlocked(&installed);
            portable.unlock_with_biometrics().unwrap();
            assert_unlocked(&portable);
            lock(&installed);
            lock(&portable);
        }
        assert!(installed.biometric_unlock_status().enabled);
        assert!(portable.biometric_unlock_status().enabled);
        assert!(
            !keychain.has(LEGACY_ACCOUNT),
            "nothing is written under the per-machine name any more"
        );
        if !available {
            assert!(keychain.has(&account_for(installed_dir.path())));
            assert!(keychain.has(&account_for(portable_dir.path())));
        }
    }
}

// --- migration ---

#[test]
fn legacy_app_key_is_migrated_once_and_still_unlocks() {
    let keychain = FakeKeychain::default();
    let dir = tempfile::tempdir().unwrap();
    set_up_and_enroll(&old_build(dir.path(), &keychain, unavailable_hw()));
    let legacy_value = keychain.value(LEGACY_ACCOUNT).expect("old build key");

    let mgr = new_build(dir.path(), &keychain, unavailable_hw(), unavailable_hw());
    mgr.unlock_with_biometrics().unwrap();
    assert_unlocked(&mgr);
    assert_eq!(
        keychain.value(&account_for(dir.path())).as_deref(),
        Some(legacy_value.as_str()),
        "the key moves to the per-profile name"
    );
    assert!(
        !keychain.has(LEGACY_ACCOUNT),
        "the per-machine item is gone"
    );

    // Later unlocks use the per-profile item only.
    for _ in 0..2 {
        lock(&mgr);
        mgr.unlock_with_biometrics().unwrap();
        assert_unlocked(&mgr);
    }
    assert!(!keychain.has(LEGACY_ACCOUNT));

    // A fresh run (new manager) still unlocks without the legacy item.
    let next_run = new_build(dir.path(), &keychain, unavailable_hw(), unavailable_hw());
    next_run.unlock_with_biometrics().unwrap();
    assert_unlocked(&next_run);
}

#[test]
fn legacy_os_enforced_key_is_migrated_once_and_still_unlocks() {
    for create_prompts in [false, true] {
        let keychain = FakeKeychain::default();
        let dir = tempfile::tempdir().unwrap();
        let legacy_hw = Arc::new(MockHwKey::available(create_prompts));
        set_up_and_enroll(&old_build(dir.path(), &keychain, legacy_hw.clone()));
        assert!(legacy_hw.has_key());

        let hw = Arc::new(MockHwKey::available(create_prompts));
        let mgr = new_build(dir.path(), &keychain, hw.clone(), legacy_hw.clone());
        mgr.unlock_with_biometrics().unwrap();
        assert_unlocked(&mgr);
        assert_eq!(
            mgr.biometric_unlock_status().protection,
            Some(KeyProtection::OsEnforced)
        );
        assert!(hw.has_key(), "a per-profile OS key replaces the old one");
        assert!(!legacy_hw.has_key(), "the per-machine OS key is deleted");

        let legacy_releases = || {
            legacy_hw
                .calls()
                .iter()
                .filter(|c| **c == HwCall::Release)
                .count()
        };
        let before = legacy_releases();
        for _ in 0..2 {
            lock(&mgr);
            mgr.unlock_with_biometrics().unwrap();
            assert_unlocked(&mgr);
        }
        assert_eq!(legacy_releases(), before, "migrated once");
        assert!(keychain.value(LEGACY_ACCOUNT).is_none());
    }
}

#[test]
fn legacy_key_of_another_profile_is_left_alone() {
    // Before #7678 the portable copy enrolled last, so the per-machine item
    // holds the portable copy's key. The installed app's enrollment no
    // longer matches it: only the installed app's enrollment is dropped.
    let keychain = FakeKeychain::default();
    let installed_dir = tempfile::tempdir().unwrap();
    let portable_dir = tempfile::tempdir().unwrap();
    set_up_and_enroll(&old_build(
        installed_dir.path(),
        &keychain,
        unavailable_hw(),
    ));
    set_up_and_enroll(&old_build(portable_dir.path(), &keychain, unavailable_hw()));
    let portable_key = keychain.value(LEGACY_ACCOUNT).unwrap();

    let installed = new_build(
        installed_dir.path(),
        &keychain,
        unavailable_hw(),
        unavailable_hw(),
    );
    assert!(matches!(
        installed.unlock_with_biometrics(),
        Err(BiometricUnlockError::Invalidated { .. })
    ));
    assert_eq!(
        keychain.value(LEGACY_ACCOUNT).as_deref(),
        Some(portable_key.as_str()),
        "another profile's key is never deleted"
    );

    let portable = new_build(
        portable_dir.path(),
        &keychain,
        unavailable_hw(),
        unavailable_hw(),
    );
    portable.unlock_with_biometrics().unwrap();
    assert_unlocked(&portable);
    assert!(!keychain.has(LEGACY_ACCOUNT));
    assert!(keychain.has(&account_for(portable_dir.path())));
}

#[test]
fn turning_off_an_unmigrated_enrollment_deletes_only_its_own_legacy_key() {
    let keychain = FakeKeychain::default();
    let dir = tempfile::tempdir().unwrap();
    set_up_and_enroll(&old_build(dir.path(), &keychain, unavailable_hw()));

    // The legacy key is this profile's: turning biometric unlock off drops it.
    let mgr = new_build(dir.path(), &keychain, unavailable_hw(), unavailable_hw());
    mgr.disable_biometric_unlock().unwrap();
    assert!(!keychain.has(LEGACY_ACCOUNT));

    // The legacy key is another profile's: it stays.
    let other_dir = tempfile::tempdir().unwrap();
    set_up_and_enroll(&old_build(other_dir.path(), &keychain, unavailable_hw()));
    let theirs = keychain.value(LEGACY_ACCOUNT).unwrap();
    let mine_dir = tempfile::tempdir().unwrap();
    let mine = new_build(
        mine_dir.path(),
        &keychain,
        unavailable_hw(),
        unavailable_hw(),
    );
    set_up_and_enroll(&mine);
    mine.disable_biometric_unlock().unwrap();
    assert_eq!(
        keychain.value(LEGACY_ACCOUNT).as_deref(),
        Some(theirs.as_str())
    );
    assert!(!keychain.has(&account_for(mine_dir.path())));
}
