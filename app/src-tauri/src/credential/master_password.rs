use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, RwLock};

use aes_gcm::aead::Aead;
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use anyhow::{bail, Context, Result};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use rand::rngs::OsRng;
use rand::RngCore;
use subtle::ConstantTimeEq;
use zeroize::Zeroize;

use super::crypto::{
    aad_for_version, classify_envelope_version, derive_key, derive_key_with_cost,
    newer_version_message, too_old_version_message, Argon2Cost, EncryptedEnvelope, KdfParams,
    VersionSupport, ENVELOPE_VERSION, NONCE_LEN, SALT_LEN,
};
use super::types::{CredentialKey, CredentialStoreStatus};
use super::CredentialStore;
use crate::utils::fs::write_atomic;

/// The one message for a wrong master password (#9017). Unlock, biometric
/// setup, change master password and export re-authentication all say this, and
/// the frontend shows the same text for the typed `wrongMasterPassword` kind.
pub const WRONG_MASTER_PASSWORD_MESSAGE: &str = "Incorrect master password.";

/// A typed "the master password given was wrong" error (#9017).
///
/// Returned (inside an [`anyhow::Error`]) by
/// [`MasterPasswordStore::change_password`] so callers can tell a wrong current
/// password apart from every other failure with
/// [`anyhow::Error::downcast_ref`], never by matching the message.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error("{}", WRONG_MASTER_PASSWORD_MESSAGE)]
pub struct WrongMasterPassword;

/// Why an unlock attempt failed.
///
/// Distinguishing these lets the UI (#1144) offer the right recovery: a
/// retry for a wrong password, but a "reset store" affordance when the file is
/// unreadable/corrupt so the user isn't stuck in an infinite wrong-password loop.
#[derive(Debug)]
pub enum UnlockFailure {
    /// The password was wrong — decryption authentication failed. Retryable.
    WrongPassword,
    /// The credentials file could not be read at all — permission denied, a
    /// sharing violation (antivirus or sync software holding it), an I/O error
    /// or a missing file (#7669). The file may be intact, so the UI offers a
    /// retry and must NOT offer a reset.
    Unreadable(String),
    /// The credentials file was read but is malformed, undecodable, or a
    /// version too old to read. Not fixable by retrying the password.
    Corrupted(String),
    /// The credentials file was written by a *newer* version of termiHub than
    /// this one (`version > ENVELOPE_VERSION`) — the auto-update-then-rollback
    /// case. This is neither corruption nor a wrong password: updating
    /// termiHub will read it, so the UI must NOT offer a destructive reset.
    NewerVersion { found: u32 },
}

impl std::fmt::Display for UnlockFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            UnlockFailure::WrongPassword => {
                write!(f, "Decryption failed — wrong password")
            }
            UnlockFailure::Unreadable(detail) => {
                write!(f, "Could not read saved passwords: {detail}")
            }
            UnlockFailure::Corrupted(detail) => {
                write!(f, "Credentials file is corrupted: {detail}")
            }
            UnlockFailure::NewerVersion { found } => {
                write!(f, "{}", newer_version_message(*found))
            }
        }
    }
}

/// A parsed, validated (but still encrypted) credentials envelope.
struct SealedFile {
    version: u32,
    salt: Vec<u8>,
    nonce: Vec<u8>,
    ciphertext: Vec<u8>,
    cost: Argon2Cost,
}

/// Credential store that encrypts all credentials into a single file
/// using Argon2id key derivation and AES-256-GCM authenticated encryption.
///
/// The store has three states:
/// - **No file**: `setup()` must be called to create the initial encrypted file.
/// - **Locked**: the file exists but the master password has not been provided.
/// - **Unlocked**: credentials are decrypted in memory and available for use.
pub struct MasterPasswordStore {
    file_path: PathBuf,
    salt: RwLock<Option<Vec<u8>>>,
    credentials: RwLock<Option<HashMap<String, String>>>,
    derived_key: RwLock<Option<Vec<u8>>>,
    /// The Argon2 cost parameters the in-memory key was derived with. A vault
    /// keeps the params it was written with, so `derived_key` and the params
    /// persisted on the next save always agree even if the compiled-in
    /// constants change under an existing vault (#2362).
    kdf_cost: RwLock<Option<Argon2Cost>>,
    /// Serializes every change to the vault (#7675). Held across "change the
    /// in-memory state, snapshot, seal, write, adopt the key", so a save can
    /// never seal under a key a concurrent password change is replacing, and
    /// a password change can never write a snapshot that misses a save.
    write_gate: Mutex<()>,
    /// Test-only fault injection: when set, every vault write fails before
    /// touching the disk, as a full disk or a locked file would (#4295).
    #[cfg(test)]
    fail_writes: std::sync::atomic::AtomicBool,
    /// Test-only seam: run once right before the next vault write, so a test
    /// can race another mutation against it (#7675).
    #[cfg(test)]
    before_write_hook: std::sync::Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

impl MasterPasswordStore {
    /// Create a new store that will read/write the given file path.
    ///
    /// The store starts in a locked state. Call [`setup`](Self::setup) to
    /// create a new credentials file, or [`unlock`](Self::unlock) to open
    /// an existing one.
    pub fn new(file_path: PathBuf) -> Self {
        Self {
            file_path,
            salt: RwLock::new(None),
            credentials: RwLock::new(None),
            derived_key: RwLock::new(None),
            kdf_cost: RwLock::new(None),
            write_gate: Mutex::new(()),
            #[cfg(test)]
            fail_writes: std::sync::atomic::AtomicBool::new(false),
            #[cfg(test)]
            before_write_hook: std::sync::Mutex::new(None),
        }
    }

    /// Make every following vault write fail (or succeed again) — test-only
    /// fault injection for the rollback paths (#4295).
    #[cfg(test)]
    pub(crate) fn set_fail_writes(&self, fail: bool) {
        self.fail_writes
            .store(fail, std::sync::atomic::Ordering::SeqCst);
    }

    /// Run `hook` once, right before the next vault write — test-only (#7675).
    #[cfg(test)]
    pub(crate) fn set_before_write_hook(&self, hook: Box<dyn FnOnce() + Send>) {
        *self
            .before_write_hook
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(hook);
    }

    /// Take the vault write gate (#7675). A poisoned gate is still usable: it
    /// guards no data of its own.
    fn write_gate(&self) -> MutexGuard<'_, ()> {
        self.write_gate.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Create the initial encrypted credentials file with an empty credential
    /// map. Leaves the store in the unlocked state.
    ///
    /// Returns an error if a credentials file already exists.
    pub fn setup(&self, password: &str) -> Result<()> {
        let _gate = self.write_gate();
        if self.has_credentials_file() {
            bail!("Credentials file already exists at {:?}", self.file_path);
        }

        let mut salt = vec![0u8; SALT_LEN];
        OsRng.fill_bytes(&mut salt);

        // The derived array is wiped when the temporary drops (#7677).
        let mut key = derive_key(password, &salt)?.to_vec();
        let cost = Argon2Cost::current();

        // Write the file first and adopt the key only once it is on disk, so a
        // failed write never leaves the store unlocked without a vault behind
        // it (#4295).
        if let Err(e) = self.seal_and_write(&salt, &key, &cost, &HashMap::new()) {
            key.zeroize();
            return Err(e.context("Failed to write initial credentials file"));
        }
        self.adopt_key(salt, key, cost);
        {
            let mut creds_guard = self.credentials.write().unwrap_or_else(|e| e.into_inner());
            *creds_guard = Some(HashMap::new());
        }
        Ok(())
    }

    /// Replace the in-memory salt, key and KDF cost, zeroizing the old key.
    fn adopt_key(&self, salt: Vec<u8>, key: Vec<u8>, cost: Argon2Cost) {
        {
            let mut salt_guard = self.salt.write().unwrap_or_else(|e| e.into_inner());
            *salt_guard = Some(salt);
        }
        {
            let mut key_guard = self.derived_key.write().unwrap_or_else(|e| e.into_inner());
            if let Some(ref mut old_key) = *key_guard {
                old_key.zeroize();
            }
            *key_guard = Some(key);
        }
        {
            let mut cost_guard = self.kdf_cost.write().unwrap_or_else(|e| e.into_inner());
            *cost_guard = Some(cost);
        }
    }

    /// Decrypt the credentials file with the given master password and
    /// load credentials into memory.
    ///
    /// Returns a plain [`anyhow::Error`]; callers that need to distinguish a
    /// wrong password from a corrupt file should use
    /// [`unlock_classified`](Self::unlock_classified) instead.
    pub fn unlock(&self, password: &str) -> Result<()> {
        self.unlock_classified(password)
            .map_err(|failure| anyhow::anyhow!("{failure}"))
    }

    /// Decrypt the credentials file, distinguishing a wrong password from a
    /// corrupt/unreadable file (#1144).
    ///
    /// A failure to read, parse, base64-decode, or version-check the envelope is
    /// [`UnlockFailure::Corrupted`]; only an authenticated-decryption failure
    /// (the AEAD tag mismatch) is [`UnlockFailure::WrongPassword`].
    pub fn unlock_classified(&self, password: &str) -> std::result::Result<(), UnlockFailure> {
        let sealed = self.read_sealed()?;
        let key = derive_key_with_cost(password, &sealed.salt, &sealed.cost)
            .map_err(|e| UnlockFailure::Corrupted(format!("key derivation failed: {e}")))?;
        self.open_sealed(sealed, key.to_vec())
    }

    /// Unlock with an already-derived vault key instead of the master password.
    ///
    /// Used by biometric unlock: the key was captured from an
    /// unlocked store when the user opted in and is released from the OS
    /// credential store only after a successful OS user verification. The key
    /// is authenticated exactly like a password-derived one — a stale key (the
    /// master password changed since) fails the AEAD check and is reported as
    /// [`UnlockFailure::WrongPassword`].
    pub fn unlock_with_key(&self, key: &[u8]) -> std::result::Result<(), UnlockFailure> {
        let sealed = self.read_sealed()?;
        self.open_sealed(sealed, key.to_vec())
    }

    /// The Argon2 salt stored in the on-disk credentials file.
    ///
    /// The salt is regenerated whenever the master password changes, so its
    /// fingerprint identifies the key a biometric-unlock enrollment was made
    /// for. Reads only non-secret envelope metadata.
    pub fn file_salt(&self) -> std::result::Result<Vec<u8>, UnlockFailure> {
        Ok(self.read_sealed()?.salt)
    }

    /// A copy of the in-memory vault key and the salt it was derived with, or
    /// `None` when the store is locked.
    ///
    /// Only used to enroll biometric unlock after the master
    /// password has been re-verified; the copy is zeroized on drop.
    pub(crate) fn key_material(&self) -> Option<(zeroize::Zeroizing<Vec<u8>>, Vec<u8>)> {
        let salt = self
            .salt
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()?;
        let key = self
            .derived_key
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()?;
        Some((zeroize::Zeroizing::new(key), salt))
    }

    /// Read, parse and validate the on-disk envelope without decrypting it.
    ///
    /// A read error is [`UnlockFailure::Unreadable`]; a failure to decode,
    /// parse, base64-decode, or version-check the envelope is
    /// [`UnlockFailure::Corrupted`] (or [`UnlockFailure::NewerVersion`]).
    fn read_sealed(&self) -> std::result::Result<SealedFile, UnlockFailure> {
        let bytes =
            fs::read(&self.file_path).map_err(|e| UnlockFailure::Unreadable(e.to_string()))?;
        let raw = String::from_utf8(bytes)
            .map_err(|e| UnlockFailure::Corrupted(format!("file is not valid text: {e}")))?;
        let envelope: EncryptedEnvelope = serde_json::from_str(&raw)
            .map_err(|e| UnlockFailure::Corrupted(format!("invalid file format: {e}")))?;

        // Accept any version in the supported range; split the two out-of-range
        // cases. A too-old file is terminal corruption-class; a
        // newer-than-this-build file is the recoverable rollback case and must
        // NOT be flagged corrupt, or the UI would offer a destructive reset.
        match classify_envelope_version(envelope.version) {
            VersionSupport::Supported => {}
            VersionSupport::TooOld => {
                return Err(UnlockFailure::Corrupted(too_old_version_message(
                    envelope.version,
                )));
            }
            VersionSupport::Newer => {
                return Err(UnlockFailure::NewerVersion {
                    found: envelope.version,
                });
            }
        }

        let salt = BASE64
            .decode(&envelope.kdf.salt)
            .map_err(|e| UnlockFailure::Corrupted(format!("invalid salt encoding: {e}")))?;
        let nonce = BASE64
            .decode(&envelope.nonce)
            .map_err(|e| UnlockFailure::Corrupted(format!("invalid nonce encoding: {e}")))?;
        let ciphertext = BASE64
            .decode(&envelope.data)
            .map_err(|e| UnlockFailure::Corrupted(format!("invalid ciphertext encoding: {e}")))?;

        // Validate lengths before use: a truncated/corrupted salt would derive a
        // wrong key (masquerading as a wrong password) and a wrong-length nonce
        // would panic inside `Nonce::from_slice`. Report both as corruption (#2049).
        if salt.len() != SALT_LEN {
            return Err(UnlockFailure::Corrupted(format!(
                "invalid salt length: expected {SALT_LEN}, got {}",
                salt.len()
            )));
        }
        if nonce.len() != NONCE_LEN {
            return Err(UnlockFailure::Corrupted(format!(
                "invalid nonce length: expected {NONCE_LEN}, got {}",
                nonce.len()
            )));
        }

        // Derive from the cost parameters carried *in the file*, not the
        // compiled-in constants, so an existing vault stays decryptable even
        // after the KDF is strengthened. The params are validated first (#2362).
        let cost = Argon2Cost::from_kdf(&envelope.kdf)
            .map_err(|e| UnlockFailure::Corrupted(format!("invalid KDF params: {e}")))?;

        Ok(SealedFile {
            version: envelope.version,
            salt,
            nonce,
            ciphertext,
            cost,
        })
    }

    /// Decrypt a parsed envelope with `key` and, on success, load the
    /// credentials into memory (unlocking the store). `key` is zeroized on
    /// failure and moved into the store on success.
    fn open_sealed(
        &self,
        sealed: SealedFile,
        mut key: Vec<u8>,
    ) -> std::result::Result<(), UnlockFailure> {
        let cipher = match Aes256Gcm::new_from_slice(&key) {
            Ok(cipher) => cipher,
            Err(e) => {
                key.zeroize();
                return Err(UnlockFailure::Corrupted(format!("cipher init failed: {e}")));
            }
        };
        let nonce = Nonce::from_slice(&sealed.nonce);

        // Authenticate with the envelope's own version (bound as AAD), not the
        // current one, so a supported-but-older vault authenticates.
        let aad = aad_for_version(sealed.version);
        let payload = aes_gcm::aead::Payload {
            msg: &sealed.ciphertext,
            aad: &aad,
        };
        // An AEAD failure here is the wrong-password signal.
        let mut plaintext = match cipher.decrypt(nonce, payload) {
            Ok(plaintext) => plaintext,
            Err(_) => {
                key.zeroize();
                return Err(UnlockFailure::WrongPassword);
            }
        };

        let parsed: std::result::Result<HashMap<String, String>, _> =
            serde_json::from_slice(&plaintext);
        plaintext.zeroize();
        let credentials = match parsed {
            Ok(credentials) => credentials,
            Err(e) => {
                key.zeroize();
                return Err(UnlockFailure::Corrupted(format!(
                    "invalid decrypted data: {e}"
                )));
            }
        };

        let _gate = self.write_gate();
        self.adopt_key(sealed.salt, key, sealed.cost);
        {
            let mut creds_guard = self.credentials.write().unwrap_or_else(|e| e.into_inner());
            *creds_guard = Some(credentials);
        }

        Ok(())
    }

    /// Move the on-disk credentials file aside, if present, and clear in-memory
    /// state. Used to recover from a corrupt store or a forgotten password
    /// (#1144): after reset the store returns to the `Unavailable` state so the
    /// user can set it up afresh.
    ///
    /// The file is never deleted (#7669): it is renamed to an owner-only
    /// `credentials.enc.reset-<UTC timestamp>` next to it, whose path is
    /// returned, so a vault reset by mistake can be restored. `None` when
    /// there was no file.
    pub fn reset(&self) -> Result<Option<PathBuf>> {
        self.lock();
        if !self.file_path.exists() {
            return Ok(None);
        }
        let backup = super::reset_backup::move_aside(&self.file_path)
            .context("Failed to move the credentials file to a backup")?;
        Ok(Some(backup))
    }

    /// Delete the on-disk credentials file outright. Only for a file this
    /// process has just created and that holds nothing the user had before
    /// (a rolled-back store switch); a user-initiated reset uses
    /// [`reset`](Self::reset), which keeps a backup.
    pub fn discard_new_file(&self) -> Result<()> {
        self.lock();
        if self.file_path.exists() {
            fs::remove_file(&self.file_path).context("Failed to delete credentials file")?;
        }
        Ok(())
    }

    /// Zeroize all secrets and clear the in-memory credential map.
    pub fn lock(&self) {
        let _gate = self.write_gate();
        if let Ok(mut key_guard) = self.derived_key.write() {
            if let Some(ref mut key) = *key_guard {
                key.zeroize();
            }
            *key_guard = None;
        }
        if let Ok(mut creds_guard) = self.credentials.write() {
            if let Some(ref mut map) = *creds_guard {
                for value in map.values_mut() {
                    value.zeroize();
                }
            }
            *creds_guard = None;
        }
        if let Ok(mut salt_guard) = self.salt.write() {
            *salt_guard = None;
        }
        if let Ok(mut cost_guard) = self.kdf_cost.write() {
            *cost_guard = None;
        }
    }

    /// Returns `true` if the store is currently unlocked.
    pub fn is_unlocked(&self) -> bool {
        self.derived_key
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .is_some()
    }

    /// Change the master password. Verifies the current password, then
    /// re-encrypts all credentials with a fresh salt and the new password.
    /// Verify `password` against the unlocked store without changing any state.
    ///
    /// Re-derives the key from the password with the salt and Argon2 cost the
    /// in-memory key was derived with, and compares it with that key. Used to
    /// re-authenticate the user before sensitive operations (changing the
    /// master password, exporting the vault).
    ///
    /// Returns `Ok(false)` for a wrong password and an error when the store is
    /// locked (there is no in-memory key to compare against).
    pub fn verify_password(&self, password: &str) -> Result<bool> {
        let salt = {
            let salt_guard = self.salt.read().unwrap_or_else(|e| e.into_inner());
            salt_guard.clone().context("Store is locked")?
        };
        // Re-derive with the cost params the current key was derived with — the
        // vault may carry non-default params — so the verification compares
        // like with like (#2362).
        let cost = {
            let cost_guard = self.kdf_cost.read().unwrap_or_else(|e| e.into_inner());
            cost_guard.context("Store is locked")?
        };
        let mut candidate = derive_key_with_cost(password, &salt, &cost)?;
        let matches = {
            let key_guard = self.derived_key.read().unwrap_or_else(|e| e.into_inner());
            let stored_key = key_guard.as_ref().context("Store is locked")?;
            bool::from(candidate.as_slice().ct_eq(stored_key.as_slice()))
        };
        candidate.zeroize();
        Ok(matches)
    }

    pub fn change_password(&self, current_password: &str, new_password: &str) -> Result<()> {
        // Held to the end: no save may seal under the key being replaced, or
        // write between this snapshot and the key adoption (#7675).
        let _gate = self.write_gate();
        // Verify the current password by re-deriving the key and comparing.
        let verified = self
            .verify_password(current_password)
            .context("Store is locked — cannot change password")?;
        if !verified {
            return Err(WrongMasterPassword.into());
        }

        // Generate a new salt and derive a new key. Re-keying adopts the current
        // compiled-in cost, so changing the master password transparently
        // upgrades the vault to any strengthened KDF parameters.
        let mut new_salt = vec![0u8; SALT_LEN];
        OsRng.fill_bytes(&mut new_salt);
        let mut new_key = derive_key(new_password, &new_salt)?.to_vec();
        let new_cost = Argon2Cost::current();

        // Seal and write the vault under the new key *before* touching the
        // in-memory key (#4295). If the write fails, the store keeps
        // the old key, so memory still matches the file on disk and the next
        // save does not silently re-key the vault to the rejected password.
        let creds = self.credentials_snapshot()?;
        let written = self.seal_and_write(&new_salt, &new_key, &new_cost, &creds);
        drop(creds);
        if let Err(e) = written {
            new_key.zeroize();
            return Err(e.context("Failed to re-encrypt credentials with new password"));
        }
        self.adopt_key(new_salt, new_key, new_cost);
        Ok(())
    }

    /// Returns `true` if the credentials file exists on disk.
    pub fn has_credentials_file(&self) -> bool {
        self.file_path.exists()
    }

    /// A copy of the in-memory credential map whose values are zeroized on
    /// drop. Errors when the store is locked.
    fn credentials_snapshot(&self) -> Result<ZeroizingMap> {
        let creds_guard = self.credentials.read().unwrap_or_else(|e| e.into_inner());
        creds_guard
            .clone()
            .map(ZeroizingMap)
            .context("Cannot save — store is locked")
    }

    /// Encrypt the in-memory credential map and write it to disk atomically.
    ///
    /// The caller must hold the write gate across its in-memory change and
    /// this save (#7675); the guard parameter makes that explicit.
    fn save_to_disk(&self, _gate: &MutexGuard<'_, ()>) -> Result<()> {
        let salt = {
            let salt_guard = self.salt.read().unwrap_or_else(|e| e.into_inner());
            salt_guard
                .clone()
                .context("Cannot save — store is locked")?
        };
        let key = {
            let key_guard = self.derived_key.read().unwrap_or_else(|e| e.into_inner());
            zeroize::Zeroizing::new(key_guard.clone().context("Cannot save — store is locked")?)
        };
        let cost = {
            let cost_guard = self.kdf_cost.read().unwrap_or_else(|e| e.into_inner());
            cost_guard.context("Cannot save — store is locked")?
        };
        let creds = self.credentials_snapshot()?;
        self.seal_and_write(&salt, &key, &cost, &creds)
    }

    /// Seal `creds` under `key` (derived from `salt` with `cost`) and write the
    /// envelope to disk atomically. Touches no in-memory state, so a caller can
    /// write under a new key and adopt it only once the write succeeded.
    fn seal_and_write(
        &self,
        salt: &[u8],
        key: &[u8],
        cost: &Argon2Cost,
        creds: &HashMap<String, String>,
    ) -> Result<()> {
        #[cfg(test)]
        if self.fail_writes.load(std::sync::atomic::Ordering::SeqCst) {
            bail!("Failed to write credentials file: injected write failure");
        }
        #[cfg(test)]
        {
            let hook = self
                .before_write_hook
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .take();
            if let Some(hook) = hook {
                hook();
            }
        }

        let mut plaintext = serde_json::to_vec(creds).context("Failed to serialize credentials")?;

        let mut nonce_bytes = [0u8; NONCE_LEN];
        OsRng.fill_bytes(&mut nonce_bytes);

        let cipher = Aes256Gcm::new_from_slice(key).context("Failed to create cipher")?;
        let nonce = Nonce::from_slice(&nonce_bytes);

        // Writes always seal at the current version (upgrade-on-write): a vault
        // read at an older supported version is re-sealed at ENVELOPE_VERSION on
        // its next save, so its AAD must match the version stamped below.
        let aad = aad_for_version(ENVELOPE_VERSION);
        let payload = aes_gcm::aead::Payload {
            msg: plaintext.as_slice(),
            aad: &aad,
        };
        let ciphertext = cipher
            .encrypt(nonce, payload)
            .map_err(|e| anyhow::anyhow!("Encryption failed: {e}"))?;
        plaintext.zeroize();

        let envelope = EncryptedEnvelope {
            version: ENVELOPE_VERSION,
            kdf: KdfParams {
                algorithm: "argon2id".to_string(),
                salt: BASE64.encode(salt),
                memory_cost: cost.memory_cost,
                time_cost: cost.time_cost,
                parallelism: cost.parallelism,
            },
            nonce: BASE64.encode(nonce_bytes),
            data: BASE64.encode(&ciphertext),
        };

        let json =
            serde_json::to_string_pretty(&envelope).context("Failed to serialize envelope")?;

        // Atomic, durable write via the shared helper: it writes to a temp file
        // in the same directory, `sync_all()`s it to disk, then renames over the
        // target. The fsync *before* the rename is what makes this crash-safe —
        // it guarantees the envelope's contents are durable before the rename is
        // observable, so a crash or power loss right after the rename can never
        // leave a zero-length or partially-written credentials file behind
        // (#2324). The previous bespoke temp+rename here skipped the fsync. The
        // helper's temp file is mode 0600 on Unix, so the credentials file is no
        // longer world-readable — a strict improvement for secret material.
        write_atomic(&self.file_path, &json).context("Failed to write credentials file")?;

        Ok(())
    }
}

/// A credential map whose values are zeroized when it is dropped.
struct ZeroizingMap(HashMap<String, String>);

impl std::ops::Deref for ZeroizingMap {
    type Target = HashMap<String, String>;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl Drop for ZeroizingMap {
    fn drop(&mut self) {
        for value in self.0.values_mut() {
            value.zeroize();
        }
    }
}

impl CredentialStore for MasterPasswordStore {
    fn get(&self, key: &CredentialKey) -> Result<Option<String>> {
        let creds_guard = self.credentials.read().unwrap_or_else(|e| e.into_inner());
        let map = creds_guard
            .as_ref()
            .context("Store is locked — unlock before accessing credentials")?;
        let map_key = key.to_string();
        Ok(map.get(&map_key).cloned())
    }

    fn set(&self, key: &CredentialKey, value: &str) -> Result<()> {
        let gate = self.write_gate();
        let map_key = key.to_string();
        let previous = {
            let mut creds_guard = self.credentials.write().unwrap_or_else(|e| e.into_inner());
            let map = creds_guard
                .as_mut()
                .context("Store is locked — unlock before accessing credentials")?;
            map.insert(map_key.clone(), value.to_string())
        };
        match self.save_to_disk(&gate) {
            Ok(()) => {
                if let Some(mut replaced) = previous {
                    replaced.zeroize();
                }
                Ok(())
            }
            Err(e) => {
                // The value never reached the disk: restore the previous state
                // so connections don't use it and the next save doesn't
                // persist it (#7675).
                if let Some(map) = self
                    .credentials
                    .write()
                    .unwrap_or_else(|e| e.into_inner())
                    .as_mut()
                {
                    let rejected = match previous {
                        Some(old_value) => map.insert(map_key, old_value),
                        None => map.remove(&map_key),
                    };
                    if let Some(mut rejected) = rejected {
                        rejected.zeroize();
                    }
                }
                Err(e)
            }
        }
    }

    fn remove(&self, key: &CredentialKey) -> Result<()> {
        let gate = self.write_gate();
        let map_key = key.to_string();
        let removed = {
            let mut creds_guard = self.credentials.write().unwrap_or_else(|e| e.into_inner());
            let map = creds_guard
                .as_mut()
                .context("Store is locked — unlock before accessing credentials")?;
            map.remove(&map_key)
        };
        if let Some(mut value) = removed {
            if let Err(e) = self.save_to_disk(&gate) {
                // The entry is still on disk: put it back in memory so the
                // store keeps reflecting what is actually stored (#3323).
                if let Some(map) = self
                    .credentials
                    .write()
                    .unwrap_or_else(|e| e.into_inner())
                    .as_mut()
                {
                    map.insert(map_key, value);
                }
                return Err(e);
            }
            value.zeroize();
        }
        Ok(())
    }

    fn remove_all_for_connection(&self, connection_id: &str) -> Result<()> {
        let gate = self.write_gate();
        let mut removed: Vec<(String, String)> = {
            let mut creds_guard = self.credentials.write().unwrap_or_else(|e| e.into_inner());
            let map = creds_guard
                .as_mut()
                .context("Store is locked — unlock before accessing credentials")?;
            let prefix = format!("{connection_id}:");
            let keys_to_remove: Vec<String> = map
                .keys()
                .filter(|k| k.starts_with(&prefix))
                .cloned()
                .collect();
            keys_to_remove
                .into_iter()
                .filter_map(|k| map.remove(&k).map(|v| (k, v)))
                .collect()
        };
        if removed.is_empty() {
            return Ok(());
        }
        if let Err(e) = self.save_to_disk(&gate) {
            // The entries are still on disk: put them back in memory (#7675).
            if let Some(map) = self
                .credentials
                .write()
                .unwrap_or_else(|e| e.into_inner())
                .as_mut()
            {
                map.extend(removed);
            }
            return Err(e);
        }
        for (_, value) in removed.iter_mut() {
            value.zeroize();
        }
        Ok(())
    }

    fn list_keys(&self) -> Result<Vec<CredentialKey>> {
        let creds_guard = self.credentials.read().unwrap_or_else(|e| e.into_inner());
        let map = creds_guard
            .as_ref()
            .context("Store is locked — unlock before accessing credentials")?;
        let mut keys = Vec::new();
        for map_key in map.keys() {
            if let Some(ck) = CredentialKey::from_map_key(map_key) {
                keys.push(ck);
            }
        }
        Ok(keys)
    }

    /// Atomic batch write: every entry is applied to the in-memory map and the
    /// vault file is re-sealed **once**. If that save fails, the map is restored
    /// to its previous values so memory and disk stay consistent — the store
    /// never ends up half-imported.
    fn set_many(&self, entries: &[(CredentialKey, String)]) -> Result<()> {
        let gate = self.write_gate();
        let mut previous: Vec<(String, Option<String>)> = Vec::with_capacity(entries.len());
        {
            let mut creds_guard = self.credentials.write().unwrap_or_else(|e| e.into_inner());
            let map = creds_guard
                .as_mut()
                .context("Store is locked — unlock before accessing credentials")?;
            for (key, value) in entries {
                let map_key = key.to_string();
                let old = map.insert(map_key.clone(), value.clone());
                previous.push((map_key, old));
            }
        }

        let outcome = self.save_to_disk(&gate);

        if outcome.is_err() {
            let mut creds_guard = self.credentials.write().unwrap_or_else(|e| e.into_inner());
            if let Some(map) = creds_guard.as_mut() {
                // Restore newest-first so a key listed twice ends at its original value.
                for (map_key, old) in previous.iter().rev() {
                    let replaced = match old {
                        Some(old_value) => map.insert(map_key.clone(), old_value.clone()),
                        None => map.remove(map_key),
                    };
                    if let Some(mut discarded) = replaced {
                        discarded.zeroize();
                    }
                }
            }
        }

        for (_, old) in previous.iter_mut() {
            if let Some(ref mut old_value) = old {
                old_value.zeroize();
            }
        }
        outcome.context("Batch credential write failed and was rolled back")
    }

    fn vault_file(&self) -> Option<PathBuf> {
        Some(self.file_path.clone())
    }

    fn status(&self) -> CredentialStoreStatus {
        if self.is_unlocked() {
            CredentialStoreStatus::Unlocked
        } else if self.has_credentials_file() {
            CredentialStoreStatus::Locked
        } else {
            CredentialStoreStatus::Unavailable
        }
    }
}

impl Drop for MasterPasswordStore {
    fn drop(&mut self) {
        self.lock();
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::*;
    use crate::credential::types::CredentialType;

    fn make_store(dir: &Path) -> MasterPasswordStore {
        MasterPasswordStore::new(dir.join("credentials.enc"))
    }

    #[test]
    fn setup_creates_valid_encrypted_file() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());

        store.setup("test-password").unwrap();

        assert!(store.file_path.exists());
        let raw = fs::read_to_string(&store.file_path).unwrap();
        let envelope: EncryptedEnvelope = serde_json::from_str(&raw).unwrap();
        assert_eq!(envelope.version, 1);
        assert_eq!(envelope.kdf.algorithm, "argon2id");
    }

    #[test]
    fn unlock_with_correct_password_succeeds() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("my-password").unwrap();
        store.lock();

        assert!(!store.is_unlocked());
        store.unlock("my-password").unwrap();
        assert!(store.is_unlocked());
    }

    #[test]
    fn unlock_with_wrong_password_returns_error() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("correct").unwrap();
        store.lock();

        let result = store.unlock("wrong");
        assert!(result.is_err());
        assert!(!store.is_unlocked());
    }

    // --- (#1144): distinguish wrong-password from corrupt-file failures ---

    #[test]
    fn unlock_classified_wrong_password_reports_wrong_password() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("correct").unwrap();
        store.lock();

        let err = store.unlock_classified("wrong").unwrap_err();
        assert!(
            matches!(err, UnlockFailure::WrongPassword),
            "expected WrongPassword, got {err:?}"
        );
        assert!(!store.is_unlocked());
    }

    #[test]
    fn unlock_classified_correct_password_succeeds() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("correct").unwrap();
        store.lock();

        store.unlock_classified("correct").unwrap();
        assert!(store.is_unlocked());
    }

    #[test]
    fn unlock_classified_garbage_file_reports_corrupted() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        // Write a non-JSON file where the encrypted envelope should be.
        fs::write(&store.file_path, b"this is not a valid envelope").unwrap();

        let err = store.unlock_classified("any-password").unwrap_err();
        assert!(
            matches!(err, UnlockFailure::Corrupted(_)),
            "expected Corrupted, got {err:?}"
        );
        assert!(!store.is_unlocked());
    }

    #[test]
    fn unlock_classified_newer_version_reports_newer_variant() {
        // A newer-than-this-build version is the rollback case: it must classify
        // as the distinct `NewerVersion` variant, NOT `Corrupted` — otherwise the
        // UI offers a destructive reset for a recoverable downgrade.
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("pw").unwrap();

        let raw = fs::read_to_string(&store.file_path).unwrap();
        let mut envelope: EncryptedEnvelope = serde_json::from_str(&raw).unwrap();
        envelope.version = ENVELOPE_VERSION + 99;
        fs::write(
            &store.file_path,
            serde_json::to_string(&envelope).unwrap().as_bytes(),
        )
        .unwrap();

        let err = store.unlock_classified("pw").unwrap_err();
        assert!(
            matches!(err, UnlockFailure::NewerVersion { found } if found == ENVELOPE_VERSION + 99),
            "expected NewerVersion for a newer-than-current version, got {err:?}"
        );
    }

    #[test]
    fn unlock_classified_too_old_version_reports_corrupted() {
        // A too-old version (below the minimum supported) is terminal and
        // classifies as `Corrupted` with a clear "no longer supported" message.
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("pw").unwrap();

        let raw = fs::read_to_string(&store.file_path).unwrap();
        let mut envelope: EncryptedEnvelope = serde_json::from_str(&raw).unwrap();
        envelope.version = 0;
        fs::write(
            &store.file_path,
            serde_json::to_string(&envelope).unwrap().as_bytes(),
        )
        .unwrap();

        let err = store.unlock_classified("pw").unwrap_err();
        assert!(
            matches!(&err, UnlockFailure::Corrupted(detail) if detail.contains("no longer supported")),
            "expected Corrupted/no-longer-supported for a too-old version, got {err:?}"
        );
    }

    #[test]
    fn save_always_writes_current_envelope_version() {
        // Upgrade-on-write contract: every save stamps ENVELOPE_VERSION,
        // so a vault read at a supported-but-older version is transparently
        // re-sealed at the current version on its next mutation. Only v1 exists
        // today, so this asserts the write side of that contract directly.
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("pw").unwrap();

        let key = CredentialKey::new("conn-1", CredentialType::Password);
        store.set(&key, "secret").unwrap();

        let raw = fs::read_to_string(&store.file_path).unwrap();
        let envelope: EncryptedEnvelope = serde_json::from_str(&raw).unwrap();
        assert_eq!(envelope.version, ENVELOPE_VERSION);
    }

    #[test]
    fn unlock_classified_newer_version_not_corrupted_message() {
        // A store written by a newer build (rollback case) must give a
        // distinct "newer version" message and must NOT be reported as corrupt —
        // otherwise a recoverable downgrade looks like data loss and the UI would
        // offer a destructive "reset store".
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("pw").unwrap();

        let raw = fs::read_to_string(&store.file_path).unwrap();
        let mut envelope: EncryptedEnvelope = serde_json::from_str(&raw).unwrap();
        envelope.version = ENVELOPE_VERSION + 99;
        fs::write(
            &store.file_path,
            serde_json::to_string(&envelope).unwrap().as_bytes(),
        )
        .unwrap();

        let msg = store
            .unlock_classified("pw")
            .unwrap_err()
            .to_string()
            .to_lowercase();
        assert!(
            msg.contains("newer version"),
            "expected a distinct newer-version message, got: {msg}"
        );
        assert!(
            !msg.contains("corrupt"),
            "a downgrade must not read as corruption, got: {msg}"
        );
    }

    #[test]
    fn unlock_classified_wrong_length_nonce_reports_corrupted() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("pw").unwrap();
        store.lock();

        // Corrupt the stored nonce to a wrong (too-short) length. Before the
        // length check this panicked inside `Nonce::from_slice` (#2049).
        let raw = fs::read_to_string(&store.file_path).unwrap();
        let mut envelope: EncryptedEnvelope = serde_json::from_str(&raw).unwrap();
        envelope.nonce = BASE64.encode([0u8; NONCE_LEN - 1]);
        fs::write(
            &store.file_path,
            serde_json::to_string(&envelope).unwrap().as_bytes(),
        )
        .unwrap();

        let err = store.unlock_classified("pw").unwrap_err();
        assert!(
            matches!(err, UnlockFailure::Corrupted(_)),
            "expected Corrupted for wrong-length nonce, got {err:?}"
        );
        assert!(!store.is_unlocked());
    }

    #[test]
    fn unlock_classified_wrong_length_salt_reports_corrupted() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("pw").unwrap();
        store.lock();

        // Corrupt the stored salt to a wrong (too-short) length.
        let raw = fs::read_to_string(&store.file_path).unwrap();
        let mut envelope: EncryptedEnvelope = serde_json::from_str(&raw).unwrap();
        envelope.kdf.salt = BASE64.encode([0u8; SALT_LEN - 1]);
        fs::write(
            &store.file_path,
            serde_json::to_string(&envelope).unwrap().as_bytes(),
        )
        .unwrap();

        let err = store.unlock_classified("pw").unwrap_err();
        assert!(
            matches!(err, UnlockFailure::Corrupted(_)),
            "expected Corrupted for wrong-length salt, got {err:?}"
        );
        assert!(!store.is_unlocked());
    }

    #[test]
    fn set_then_get_returns_value() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("pw").unwrap();

        let key = CredentialKey::new("conn-1", CredentialType::Password);
        store.set(&key, "secret123").unwrap();

        let val = store.get(&key).unwrap();
        assert_eq!(val, Some("secret123".to_string()));
    }

    #[test]
    fn get_nonexistent_returns_none() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("pw").unwrap();

        let key = CredentialKey::new("no-such-conn", CredentialType::Password);
        assert_eq!(store.get(&key).unwrap(), None);
    }

    #[test]
    fn lock_clears_memory_get_returns_error() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("pw").unwrap();

        let key = CredentialKey::new("conn-1", CredentialType::Password);
        store.set(&key, "secret").unwrap();

        store.lock();

        let result = store.get(&key);
        assert!(result.is_err());
    }

    #[test]
    fn remove_then_get_returns_none() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("pw").unwrap();

        let key = CredentialKey::new("conn-1", CredentialType::Password);
        store.set(&key, "secret").unwrap();
        store.remove(&key).unwrap();

        assert_eq!(store.get(&key).unwrap(), None);
    }

    #[test]
    fn remove_all_for_connection_removes_both_types() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("pw").unwrap();

        let pw_key = CredentialKey::new("conn-1", CredentialType::Password);
        let kp_key = CredentialKey::new("conn-1", CredentialType::KeyPassphrase);
        store.set(&pw_key, "pass").unwrap();
        store.set(&kp_key, "phrase").unwrap();

        store.remove_all_for_connection("conn-1").unwrap();

        assert_eq!(store.get(&pw_key).unwrap(), None);
        assert_eq!(store.get(&kp_key).unwrap(), None);
    }

    #[test]
    fn unlock_uses_stored_kdf_params_and_round_trips() {
        use crate::credential::crypto::{encrypt_with_cost, Argon2Cost};

        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());

        // Seal a vault (empty credential map) with Argon2 params different from
        // the compiled-in constants — as a build with a strengthened KDF would
        // write. Unlock must derive from these stored params, not `ARGON2_*`
        // (#2362); before the fix this failed with a wrong-password error.
        // Cheap-but-distinct params keep this fast (#3355).
        let cost = Argon2Cost {
            time_cost: Argon2Cost::current().time_cost + 2,
            ..Argon2Cost::current()
        };
        let empty: HashMap<String, String> = HashMap::new();
        let plaintext = serde_json::to_vec(&empty).unwrap();
        let envelope = encrypt_with_cost("pw", &plaintext, &cost).unwrap();
        fs::write(
            &store.file_path,
            serde_json::to_string_pretty(&envelope).unwrap(),
        )
        .unwrap();

        store.unlock("pw").unwrap();
        assert!(store.is_unlocked());

        // A subsequent save must keep the vault's params consistent: the file
        // stays decryptable across a lock/unlock cycle rather than being
        // silently re-sealed with params that mismatch the key.
        let key = CredentialKey::new("conn-1", CredentialType::Password);
        store.set(&key, "secret").unwrap();
        store.lock();
        store.unlock("pw").unwrap();
        assert_eq!(store.get(&key).unwrap(), Some("secret".to_string()));
    }

    #[test]
    fn change_password_with_wrong_current_is_typed_and_changes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("old-pw").unwrap();
        let key = CredentialKey::new("conn-1", CredentialType::Password);
        store.set(&key, "my-secret").unwrap();

        let err = store.change_password("not-it", "new-pw").unwrap_err();
        assert!(err.downcast_ref::<WrongMasterPassword>().is_some());
        assert_eq!(err.to_string(), WRONG_MASTER_PASSWORD_MESSAGE);

        // The old password still opens the file, with the secret intact.
        store.lock();
        store.unlock("old-pw").unwrap();
        assert_eq!(store.get(&key).unwrap(), Some("my-secret".to_string()));
    }

    #[test]
    fn change_password_re_encrypts() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("old-pw").unwrap();

        let key = CredentialKey::new("conn-1", CredentialType::Password);
        store.set(&key, "my-secret").unwrap();

        store.change_password("old-pw", "new-pw").unwrap();
        store.lock();

        // Old password should no longer work.
        let result = store.unlock("old-pw");
        assert!(result.is_err());

        // New password should work and credentials should be preserved.
        store.unlock("new-pw").unwrap();
        assert_eq!(store.get(&key).unwrap(), Some("my-secret".to_string()));
    }

    #[test]
    fn file_is_valid_json_after_every_write() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("pw").unwrap();

        let key = CredentialKey::new("conn-1", CredentialType::Password);
        store.set(&key, "val1").unwrap();
        let raw = fs::read_to_string(&store.file_path).unwrap();
        assert!(serde_json::from_str::<EncryptedEnvelope>(&raw).is_ok());

        store.remove(&key).unwrap();
        let raw = fs::read_to_string(&store.file_path).unwrap();
        assert!(serde_json::from_str::<EncryptedEnvelope>(&raw).is_ok());
    }

    /// A save must leave the credentials file complete and no temporary sibling
    /// behind. `write_atomic` writes to a randomly-named temp file, fsyncs it,
    /// then renames it over the target (#2324) — so after any write the store
    /// directory holds exactly the one envelope file, fully-formed JSON, and no
    /// `.tmp` artifact from an interrupted or half-flushed write.
    #[test]
    fn save_leaves_complete_file_and_no_temp_artifact() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("pw").unwrap();

        let key = CredentialKey::new("conn-1", CredentialType::Password);
        store.set(&key, "secret").unwrap();

        // The envelope on disk is complete, valid JSON after the write.
        let raw = fs::read_to_string(&store.file_path).unwrap();
        assert!(serde_json::from_str::<EncryptedEnvelope>(&raw).is_ok());

        // Only the envelope file exists — no leftover temp sibling.
        let names: Vec<String> = fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            names,
            vec!["credentials.enc".to_string()],
            "expected only the envelope file, got {names:?}"
        );
    }

    /// On Unix the credentials file must not be world- or group-readable: it holds
    /// encrypted secrets, and `write_atomic`'s temp file is created mode 0600 and
    /// keeps those perms through the rename (#2324).
    #[cfg(unix)]
    #[test]
    fn saved_file_is_owner_only_readable() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("pw").unwrap();

        let mode = fs::metadata(&store.file_path).unwrap().permissions().mode();
        assert_eq!(
            mode & 0o077,
            0,
            "credentials file must not be group/other readable, got mode {:o}",
            mode & 0o777
        );
    }

    #[test]
    fn concurrent_reads_dont_block() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("pw").unwrap();

        let key = CredentialKey::new("conn-1", CredentialType::Password);
        store.set(&key, "concurrent-val").unwrap();

        std::thread::scope(|s| {
            let handles: Vec<_> = (0..4)
                .map(|_| {
                    s.spawn(|| {
                        let k = CredentialKey::new("conn-1", CredentialType::Password);
                        store.get(&k).unwrap()
                    })
                })
                .collect();

            for h in handles {
                assert_eq!(h.join().unwrap(), Some("concurrent-val".to_string()));
            }
        });
    }

    #[test]
    fn list_keys_returns_stored_keys() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("pw").unwrap();

        let pw_key = CredentialKey::new("conn-1", CredentialType::Password);
        let kp_key = CredentialKey::new("conn-2", CredentialType::KeyPassphrase);
        store.set(&pw_key, "a").unwrap();
        store.set(&kp_key, "b").unwrap();

        let mut keys = store.list_keys().unwrap();
        keys.sort_by_key(|a| a.to_string());

        assert_eq!(keys.len(), 2);
        assert_eq!(keys[0], pw_key);
        assert_eq!(keys[1], kp_key);
    }

    #[test]
    fn status_reflects_lock_state() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());

        // No file yet.
        assert_eq!(store.status(), CredentialStoreStatus::Unavailable);

        store.setup("pw").unwrap();
        assert_eq!(store.status(), CredentialStoreStatus::Unlocked);

        store.lock();
        assert_eq!(store.status(), CredentialStoreStatus::Locked);
    }

    #[test]
    fn has_credentials_file_reflects_existence() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());

        assert!(!store.has_credentials_file());
        store.setup("pw").unwrap();
        assert!(store.has_credentials_file());
    }

    #[test]
    fn is_unlocked_reflects_state() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());

        assert!(!store.is_unlocked());
        store.setup("pw").unwrap();
        assert!(store.is_unlocked());
        store.lock();
        assert!(!store.is_unlocked());
    }

    #[test]
    fn setup_fails_if_file_already_exists() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("pw").unwrap();

        let result = store.setup("pw2");
        assert!(result.is_err());
    }

    #[test]
    fn set_persists_across_unlock_cycles() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("pw").unwrap();

        let key = CredentialKey::new("conn-1", CredentialType::Password);
        store.set(&key, "persistent-val").unwrap();
        store.lock();

        store.unlock("pw").unwrap();
        assert_eq!(store.get(&key).unwrap(), Some("persistent-val".to_string()));
    }

    #[test]
    fn from_map_key_roundtrip() {
        let key = CredentialKey::new("my-conn-id", CredentialType::Password);
        let map_key = key.to_string();
        let parsed = CredentialKey::from_map_key(&map_key).unwrap();
        assert_eq!(parsed, key);

        let key2 = CredentialKey::new("other-conn", CredentialType::KeyPassphrase);
        let map_key2 = key2.to_string();
        let parsed2 = CredentialKey::from_map_key(&map_key2).unwrap();
        assert_eq!(parsed2, key2);

        // Invalid type string.
        assert!(CredentialKey::from_map_key("conn:unknown_type").is_none());
        // No colon.
        assert!(CredentialKey::from_map_key("nodelimiter").is_none());
    }

    // --- Re-auth + atomic batch writes for the vault import ---

    #[test]
    fn verify_password_accepts_correct_and_rejects_wrong() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("correct-pw").unwrap();

        assert!(store.verify_password("correct-pw").unwrap());
        assert!(!store.verify_password("wrong-pw").unwrap());
        assert!(!store.verify_password("correct-pW").unwrap());
        assert!(!store.verify_password("").unwrap());
        // Verification must not disturb the unlocked state.
        assert!(store.is_unlocked());
    }

    #[test]
    fn verify_password_errors_when_locked() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("pw").unwrap();
        store.lock();

        assert!(store.verify_password("pw").is_err());
    }

    #[test]
    fn set_many_writes_all_entries_in_one_save() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("pw").unwrap();

        let a = CredentialKey::new("conn-a", CredentialType::Password);
        let b = CredentialKey::new("conn-b", CredentialType::KeyPassphrase);
        store
            .set_many(&[(a.clone(), "va".to_string()), (b.clone(), "vb".to_string())])
            .unwrap();

        store.lock();
        store.unlock("pw").unwrap();
        assert_eq!(store.get(&a).unwrap(), Some("va".to_string()));
        assert_eq!(store.get(&b).unwrap(), Some("vb".to_string()));
    }

    #[test]
    fn set_many_rolls_back_memory_when_save_fails() {
        let dir = tempfile::tempdir().unwrap();
        let sub = dir.path().join("vault");
        fs::create_dir(&sub).unwrap();
        let store = make_store(&sub);
        store.setup("pw").unwrap();

        let existing = CredentialKey::new("conn-a", CredentialType::Password);
        store.set(&existing, "original").unwrap();

        // Remove the store's directory so the atomic save cannot write.
        fs::remove_dir_all(&sub).unwrap();

        let fresh = CredentialKey::new("conn-new", CredentialType::Password);
        let result = store.set_many(&[
            (existing.clone(), "overwritten".to_string()),
            (fresh.clone(), "new".to_string()),
        ]);

        assert!(result.is_err(), "a failed save must fail the batch");
        assert_eq!(
            store.get(&existing).unwrap(),
            Some("original".to_string()),
            "an overwritten entry must be restored"
        );
        assert_eq!(
            store.get(&fresh).unwrap(),
            None,
            "a newly-added entry must be removed"
        );
    }

    #[test]
    fn set_many_on_locked_store_fails_without_writing() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("pw").unwrap();
        store.lock();

        let key = CredentialKey::new("conn-a", CredentialType::Password);
        assert!(store.set_many(&[(key, "v".to_string())]).is_err());
    }

    // --- failed writes leave memory and disk in agreement (#4295) ---

    /// Assert the vault on disk still opens with `password` and holds `entry`.
    fn assert_disk_opens_with(dir: &Path, password: &str, entry: (&CredentialKey, &str)) {
        let fresh = make_store(dir);
        fresh
            .unlock(password)
            .expect("the vault on disk must still open with this password");
        assert_eq!(fresh.get(entry.0).unwrap().as_deref(), Some(entry.1));
    }

    #[test]
    fn failed_password_change_keeps_the_old_key_in_memory() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("old-pw").unwrap();
        let key = CredentialKey::new("conn-1", CredentialType::Password);
        store.set(&key, "secret").unwrap();
        let file_before = fs::read(&store.file_path).unwrap();

        store.set_fail_writes(true);
        assert!(store.change_password("old-pw", "new-pw").is_err());
        store.set_fail_writes(false);

        // Disk untouched, and memory still holds the old key.
        assert_eq!(fs::read(&store.file_path).unwrap(), file_before);
        assert!(store.is_unlocked());
        assert!(store.verify_password("old-pw").unwrap());
        assert!(!store.verify_password("new-pw").unwrap());
        assert_eq!(store.get(&key).unwrap().as_deref(), Some("secret"));
    }

    #[test]
    fn save_after_failed_password_change_still_seals_under_old_password() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("old-pw").unwrap();
        let key = CredentialKey::new("conn-1", CredentialType::Password);
        store.set(&key, "secret").unwrap();

        store.set_fail_writes(true);
        assert!(store.change_password("old-pw", "new-pw").is_err());
        store.set_fail_writes(false);

        // The next save must not silently re-key the vault to the rejected
        // password: it still opens with the old one only.
        let other = CredentialKey::new("conn-2", CredentialType::Password);
        store.set(&other, "later").unwrap();
        assert_disk_opens_with(dir.path(), "old-pw", (&other, "later"));
        assert!(make_store(dir.path()).unlock("new-pw").is_err());

        store.lock();
        store.unlock("old-pw").unwrap();
        assert_eq!(store.get(&key).unwrap().as_deref(), Some("secret"));
    }

    #[test]
    fn password_change_works_after_a_failed_attempt() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("old-pw").unwrap();
        let key = CredentialKey::new("conn-1", CredentialType::Password);
        store.set(&key, "secret").unwrap();

        store.set_fail_writes(true);
        assert!(store.change_password("old-pw", "new-pw").is_err());
        store.set_fail_writes(false);
        store.change_password("old-pw", "new-pw").unwrap();

        assert_disk_opens_with(dir.path(), "new-pw", (&key, "secret"));
        assert!(make_store(dir.path()).unlock("old-pw").is_err());
    }

    /// The audit's real-filesystem reproduction: a read-only vault directory
    /// makes the atomic write fail mid-change (#4295).
    #[cfg(unix)]
    #[test]
    fn password_change_into_read_only_dir_keeps_old_password() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let sub = dir.path().join("vault");
        fs::create_dir(&sub).unwrap();
        let store = make_store(&sub);
        store.setup("old-pw").unwrap();
        let key = CredentialKey::new("conn-1", CredentialType::Password);
        store.set(&key, "secret").unwrap();

        fs::set_permissions(&sub, fs::Permissions::from_mode(0o555)).unwrap();
        let probe = sub.join("probe");
        let read_only_enforced = fs::write(&probe, "x").is_err();
        let result = store.change_password("old-pw", "new-pw");
        fs::set_permissions(&sub, fs::Permissions::from_mode(0o755)).unwrap();
        if !read_only_enforced {
            // Running as root: permissions are not enforced, nothing to test.
            return;
        }

        assert!(result.is_err(), "the change must report the failed write");
        let other = CredentialKey::new("conn-2", CredentialType::Password);
        store.set(&other, "later").unwrap();
        assert_disk_opens_with(&sub, "old-pw", (&other, "later"));
        assert_disk_opens_with(&sub, "old-pw", (&key, "secret"));
    }

    #[test]
    fn failed_setup_leaves_the_store_locked_without_a_file() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());

        store.set_fail_writes(true);
        assert!(store.setup("pw").is_err());
        store.set_fail_writes(false);

        assert!(!store.is_unlocked());
        assert!(!store.has_credentials_file());
        assert_eq!(store.status(), CredentialStoreStatus::Unavailable);
        store.setup("pw").unwrap();
        assert!(store.is_unlocked());
    }

    // --- writes are serialized with the password change (#7675) ---

    #[test]
    fn save_racing_a_password_change_lands_under_the_new_password() {
        let dir = tempfile::tempdir().unwrap();
        let store = std::sync::Arc::new(make_store(dir.path()));
        store.setup("old-pw").unwrap();
        let existing = CredentialKey::new("conn-1", CredentialType::Password);
        store.set(&existing, "secret").unwrap();

        // Right before the password change writes its vault, a connect flow
        // saves a prompted password on another thread. It gets time to run
        // its whole save before the change's own write goes ahead.
        let racing = CredentialKey::new("conn-2", CredentialType::Password);
        let (store2, racing2) = (store.clone(), racing.clone());
        let saver = std::sync::Arc::new(std::sync::Mutex::new(None));
        let saver2 = saver.clone();
        store.set_before_write_hook(Box::new(move || {
            let handle = std::thread::spawn(move || store2.set(&racing2, "prompted"));
            std::thread::sleep(std::time::Duration::from_millis(200));
            *saver2.lock().unwrap() = Some(handle);
        }));

        store.change_password("old-pw", "new-pw").unwrap();
        let handle = saver.lock().unwrap().take().unwrap();
        handle.join().unwrap().unwrap();

        assert_disk_opens_with(dir.path(), "new-pw", (&existing, "secret"));
        assert_disk_opens_with(dir.path(), "new-pw", (&racing, "prompted"));
    }

    #[test]
    fn concurrent_saves_and_password_change_keep_every_credential() {
        for round in 0..5 {
            let dir = tempfile::tempdir().unwrap();
            let store = std::sync::Arc::new(make_store(dir.path()));
            store.setup("old-pw").unwrap();

            let barrier = std::sync::Arc::new(std::sync::Barrier::new(9));
            let writers: Vec<_> = (0..8)
                .map(|i| {
                    let (store, barrier) = (store.clone(), barrier.clone());
                    std::thread::spawn(move || {
                        barrier.wait();
                        let key =
                            CredentialKey::new(&format!("conn-{i}"), CredentialType::Password);
                        store.set(&key, &format!("value-{i}")).unwrap();
                    })
                })
                .collect();
            barrier.wait();
            store.change_password("old-pw", "new-pw").unwrap();
            for writer in writers {
                writer.join().unwrap();
            }

            let fresh = make_store(dir.path());
            fresh
                .unlock("new-pw")
                .unwrap_or_else(|e| panic!("round {round}: vault must open with new-pw: {e}"));
            for i in 0..8 {
                let key = CredentialKey::new(&format!("conn-{i}"), CredentialType::Password);
                assert_eq!(
                    fresh.get(&key).unwrap(),
                    Some(format!("value-{i}")),
                    "round {round}: credential {i} must survive the password change"
                );
            }
        }
    }

    // --- failed saves roll memory back (#7675) ---

    #[test]
    fn set_rolls_back_memory_when_save_fails() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("pw").unwrap();
        let existing = CredentialKey::new("conn-a", CredentialType::Password);
        store.set(&existing, "original").unwrap();

        store.set_fail_writes(true);
        assert!(store.set(&existing, "overwritten").is_err());
        let fresh = CredentialKey::new("conn-new", CredentialType::Password);
        assert!(store.set(&fresh, "new").is_err());
        store.set_fail_writes(false);

        assert_eq!(store.get(&existing).unwrap().as_deref(), Some("original"));
        assert_eq!(store.get(&fresh).unwrap(), None);

        // The next unrelated save must not persist the rejected values.
        let other = CredentialKey::new("conn-b", CredentialType::Password);
        store.set(&other, "later").unwrap();
        assert_disk_opens_with(dir.path(), "pw", (&existing, "original"));
        assert_eq!(
            make_store_unlocked(dir.path(), "pw").get(&fresh).unwrap(),
            None
        );
    }

    #[test]
    fn remove_all_for_connection_rolls_back_memory_when_save_fails() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(dir.path());
        store.setup("pw").unwrap();
        let password = CredentialKey::new("conn-a", CredentialType::Password);
        let passphrase = CredentialKey::new("conn-a", CredentialType::KeyPassphrase);
        store.set(&password, "pw-secret").unwrap();
        store.set(&passphrase, "key-secret").unwrap();

        store.set_fail_writes(true);
        assert!(store.remove_all_for_connection("conn-a").is_err());
        store.set_fail_writes(false);

        assert_eq!(store.get(&password).unwrap().as_deref(), Some("pw-secret"));
        assert_eq!(
            store.get(&passphrase).unwrap().as_deref(),
            Some("key-secret")
        );
    }

    fn make_store_unlocked(dir: &Path, password: &str) -> MasterPasswordStore {
        let store = make_store(dir);
        store.unlock(password).unwrap();
        store
    }
}
