//! Where a restore safety copy's key is kept (#7673).
//!
//! - **Master-password mode:** the key is wrapped (AES-256-GCM) with a key
//!   derived from the vault key and kept beside the copy, in
//!   `restore-safety/keys/<id>.json`. Opening the copy needs the unlocked
//!   vault, so it is as safe as the vault itself, and no OS keychain is needed.
//!   While the vault is locked a new copy cannot be saved.
//! - **Every other mode:** the key is kept in the OS credential store, as
//!   before.
//!
//! A key is read from wherever it was saved: a wrapped key file when there is
//! one, the OS credential store otherwise (copies saved before #7673).

use std::path::{Path, PathBuf};

use aes_gcm::aead::{Aead, Payload};
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use anyhow::{bail, Context, Result};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use hkdf::Hkdf;
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use tracing::warn;
use zeroize::Zeroizing;

use super::safety_copy::{SafetyKeys, SAFETY_DIR};
use crate::credential::biometric_slot::SecretSlot;
use crate::credential::CredentialManager;
use crate::utils::fs::write_atomic;

/// Folder in [`SAFETY_DIR`] that holds the vault-wrapped keys.
pub const KEYS_DIR: &str = "keys";

const WRAP_INFO: &[u8] = b"termiHub restore safety copy key wrap v1";
const WRAP_VERSION: u32 = 1;
const NONCE_LEN: usize = 12;

/// Where new safety-copy keys go.
pub enum SafetyKeyHome {
    /// The OS credential store (OS-keychain mode, or no credential storage).
    Keychain,
    /// Master-password mode: wrapped with the vault key; `None` while the
    /// vault is locked.
    Vault(Option<Zeroizing<Vec<u8>>>),
}

#[derive(Serialize, Deserialize)]
struct WrappedKey {
    version: u32,
    nonce: String,
    data: String,
}

/// The shipped [`SafetyKeys`]: vault-wrapped key files in master-password
/// mode, the OS credential store otherwise.
pub struct StoredSafetyKeys {
    dir: PathBuf,
    vault_mode: bool,
    wrap_key: Option<Zeroizing<[u8; 32]>>,
    keychain: Box<dyn SafetyKeys>,
}

impl StoredSafetyKeys {
    /// Keys under `config_dir`, with new ones going to `home`; `keychain` is
    /// the OS credential store.
    pub fn new(config_dir: &Path, home: SafetyKeyHome, keychain: Box<dyn SafetyKeys>) -> Self {
        let (vault_mode, wrap_key) = match home {
            SafetyKeyHome::Keychain => (false, None),
            SafetyKeyHome::Vault(key) => (true, key.and_then(|k| wrap_key(&k))),
        };
        Self {
            dir: keys_dir(config_dir),
            vault_mode,
            wrap_key,
            keychain,
        }
    }

    /// The keys for the credential store `manager` currently uses.
    pub fn for_store(
        config_dir: &Path,
        manager: &CredentialManager,
        keychain: Box<dyn SafetyKeys>,
    ) -> Self {
        let home = match manager.with_master_password_store(|s| s.key_material()) {
            Some(material) => SafetyKeyHome::Vault(material.map(|(key, _)| key)),
            None => SafetyKeyHome::Keychain,
        };
        Self::new(config_dir, home, keychain)
    }
}

impl SafetyKeys for StoredSafetyKeys {
    fn slot(&self, id: &str) -> Box<dyn SecretSlot> {
        Box::new(StoredSlot {
            path: self.dir.join(format!("{id}.json")),
            id: id.to_string(),
            vault_mode: self.vault_mode,
            wrap_key: self.wrap_key.clone(),
            keychain: self.keychain.slot(id),
        })
    }
}

struct StoredSlot {
    path: PathBuf,
    id: String,
    vault_mode: bool,
    wrap_key: Option<Zeroizing<[u8; 32]>>,
    keychain: Box<dyn SecretSlot>,
}

const LOCKED: &str = "the saved passwords are locked: unlock them with your master password first";

impl SecretSlot for StoredSlot {
    fn read(&self) -> Result<Option<Zeroizing<String>>> {
        if !self.path.is_file() {
            return self.keychain.read();
        }
        let key = self.wrap_key.as_ref().context(LOCKED)?;
        let text = std::fs::read_to_string(&self.path).context("reading the wrapped key")?;
        let wrapped: WrappedKey = serde_json::from_str(&text).context("the wrapped key")?;
        let value = unwrap(&wrapped, key, &self.id)?;
        Ok(Some(value))
    }

    fn write(&self, value: &str) -> Result<()> {
        if !self.vault_mode {
            return self.keychain.write(value);
        }
        let key = self.wrap_key.as_ref().context(LOCKED)?;
        write_wrapped(&self.path, &wrap(value, key, &self.id)?)
    }

    fn delete(&self) -> Result<()> {
        if !self.path.exists() {
            // A key saved before #7673 is in the OS credential store.
            return self.keychain.delete();
        }
        std::fs::remove_file(&self.path).context("deleting the wrapped key")
    }
}

fn keys_dir(config_dir: &Path) -> PathBuf {
    config_dir.join(SAFETY_DIR).join(KEYS_DIR)
}

/// A key for wrapping only, derived from the vault key so the vault key
/// itself is never used for anything else.
fn wrap_key(vault_key: &[u8]) -> Option<Zeroizing<[u8; 32]>> {
    let mut out = Zeroizing::new([0u8; 32]);
    Hkdf::<Sha256>::new(None, vault_key)
        .expand(WRAP_INFO, out.as_mut())
        .ok()?;
    Some(out)
}

fn aad(id: &str) -> Vec<u8> {
    format!("termiHub-restore-safety-copy:{id}").into_bytes()
}

fn wrap(value: &str, key: &[u8; 32], id: &str) -> Result<WrappedKey> {
    let cipher = Aes256Gcm::new_from_slice(key).context("wrapping key")?;
    let mut nonce = [0u8; NONCE_LEN];
    OsRng.fill_bytes(&mut nonce);
    let aad = aad(id);
    let data = cipher
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: value.as_bytes(),
                aad: &aad,
            },
        )
        .map_err(|_| anyhow::anyhow!("the key could not be wrapped"))?;
    Ok(WrappedKey {
        version: WRAP_VERSION,
        nonce: BASE64.encode(nonce),
        data: BASE64.encode(data),
    })
}

fn unwrap(wrapped: &WrappedKey, key: &[u8; 32], id: &str) -> Result<Zeroizing<String>> {
    if wrapped.version != WRAP_VERSION {
        bail!("the wrapped key has an unknown version {}", wrapped.version);
    }
    let nonce = BASE64.decode(&wrapped.nonce).context("the key's nonce")?;
    if nonce.len() != NONCE_LEN {
        bail!("the wrapped key is damaged");
    }
    let data = BASE64.decode(&wrapped.data).context("the wrapped key")?;
    let cipher = Aes256Gcm::new_from_slice(key).context("wrapping key")?;
    let aad = aad(id);
    let plain = Zeroizing::new(
        cipher
            .decrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: &data,
                    aad: &aad,
                },
            )
            .map_err(|_| {
                anyhow::anyhow!("the key does not open with this vault's master password")
            })?,
    );
    let text = std::str::from_utf8(&plain).context("the unwrapped key")?;
    Ok(Zeroizing::new(text.to_string()))
}

fn write_wrapped(path: &Path, wrapped: &WrappedKey) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    write_atomic(path, serde_json::to_string_pretty(wrapped)?)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Err(e) = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)) {
            warn!("Could not restrict {}: {e}", path.display());
        }
    }
    Ok(())
}

/// Delete the wrapped key of the copy `id`, if it has one. Returns whether it
/// had one (else its key, if any, is in the OS credential store).
pub(super) fn remove_wrapped(config_dir: &Path, id: &str) -> bool {
    let path = keys_dir(config_dir).join(format!("{id}.json"));
    if !path.exists() {
        return false;
    }
    if let Err(e) = std::fs::remove_file(&path) {
        warn!("Could not remove {}: {e}", path.display());
    }
    true
}

/// Delete every wrapped key whose id is not in `keep`.
pub(super) fn sweep_wrapped(config_dir: &Path, keep: &[String]) {
    let Ok(entries) = std::fs::read_dir(keys_dir(config_dir)) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let Some(id) = name.strip_suffix(".json") else {
            continue;
        };
        if uuid::Uuid::parse_str(id).is_ok() && !keep.iter().any(|k| k == id) {
            remove_wrapped(config_dir, id);
        }
    }
}

/// Re-wrap every safety-copy key after a master-password change, so the
/// copies stay usable with the new password. Best effort: a key that cannot
/// be re-wrapped is logged and left as it was.
pub fn rewrap_vault_keys(config_dir: &Path, old_vault_key: &[u8], new_vault_key: &[u8]) {
    let Ok(entries) = std::fs::read_dir(keys_dir(config_dir)) else {
        return;
    };
    let (Some(old), Some(new)) = (wrap_key(old_vault_key), wrap_key(new_vault_key)) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let Some(id) = name.strip_suffix(".json") else {
            continue;
        };
        let outcome = (|| -> Result<()> {
            let wrapped: WrappedKey = serde_json::from_str(&std::fs::read_to_string(&path)?)?;
            let value = unwrap(&wrapped, &old, id)?;
            write_wrapped(&path, &wrap(&value, &new, id)?)
        })();
        if let Err(e) = outcome {
            warn!(key_id = id, "Could not re-wrap a safety-copy key: {e:#}");
        }
    }
}
