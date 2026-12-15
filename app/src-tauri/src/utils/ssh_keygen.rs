//! SSH key generation and public-key lookup for the connection editor (#6967).
//!
//! "Generate new key…" writes a fresh Ed25519 keypair in OpenSSH format next
//! to the Key path field, and "Copy public key" reads the public half of the
//! selected private key so the user can paste it into a server's
//! `authorized_keys`, GitHub or a cloud console.
//!
//! Safety rules:
//! - A generated key **never overwrites** an existing file: the private key
//!   and its `.pub` file are created with `create_new`, and both names are
//!   checked first (a dangling symlink counts as taken).
//! - The private key is written `0600` on Unix (the `.pub` file `0644`), and
//!   it is encrypted with the passphrase when one is given (bcrypt-pbkdf +
//!   AES-256-CTR, the `ssh-keygen` default).
//! - Neither the passphrase nor the private key is ever logged; both are
//!   held in zeroizing buffers.
//!
//! Every function takes explicit paths so tests run against a temp dir and
//! never touch the real `~/.ssh`.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use rand::RngCore;
use russh::keys::ssh_key::private::{Ed25519Keypair, KeypairData};
use russh::keys::ssh_key::{Cipher, Kdf, LineEnding, PrivateKey, PublicKey};
use russh::keys::HashAlg;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::utils::expand::expand_config_value;
use crate::utils::ssh_key_validate::is_ssh_key_encrypted;

/// File name of the first suggested key in the SSH directory.
pub const DEFAULT_KEY_NAME: &str = "id_ed25519_termihub";

/// bcrypt-pbkdf rounds for an encrypted key: the `ssh-keygen` default.
const BCRYPT_ROUNDS: u32 = 16;

/// bcrypt-pbkdf salt length in bytes: the `ssh-keygen` default.
const BCRYPT_SALT_LEN: usize = 16;

/// How many numbered names (`…_2`, `…_3`, …) to try for a free default.
const MAX_NAME_ATTEMPTS: u32 = 1000;

/// Defaults the "Generate new key…" dialog starts from.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct SshKeygenDefaults {
    /// A free private-key path: `~/.ssh/id_ed25519_termihub`, or the next
    /// numbered name when that one (or its `.pub`) is taken.
    pub path: String,
    /// The key comment, `user@host`.
    pub comment: String,
}

/// What the dialog asks the backend to generate.
///
/// Deliberately not `Debug`, so the passphrase can never reach a log line.
#[derive(Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct GenerateSshKeyRequest {
    /// Private-key path; `~` is expanded. The public key goes to `<path>.pub`.
    pub path: String,
    /// Optional passphrase; empty or absent writes an unencrypted key.
    #[cfg_attr(test, ts(optional))]
    pub passphrase: Option<String>,
    /// Key comment (usually `user@host`).
    pub comment: String,
}

/// The key that was written.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct GeneratedSshKey {
    /// Absolute path of the private key (what the Key path field takes).
    pub private_key_path: String,
    /// Absolute path of the `.pub` file.
    pub public_key_path: String,
    /// The public key in `authorized_keys` format.
    pub public_key: String,
    /// SHA-256 fingerprint, `SHA256:…`.
    pub fingerprint: String,
}

/// What "Install on server…" did (#7076); mirrors the core
/// `KeyInstallOutcome`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SshKeyInstallOutcome {
    /// The key was appended to `~/.ssh/authorized_keys`.
    Installed,
    /// The same key was already there; nothing changed.
    AlreadyInstalled,
    /// The server has no POSIX shell (e.g. Win32-OpenSSH) to run the install.
    NoPosixShell,
    /// The install ran but failed; `reason` says why.
    Failed {
        /// A one-line, user-facing reason.
        reason: String,
    },
}

impl From<termihub_core::backends::ssh::install_key::KeyInstallOutcome> for SshKeyInstallOutcome {
    fn from(outcome: termihub_core::backends::ssh::install_key::KeyInstallOutcome) -> Self {
        use termihub_core::backends::ssh::install_key::KeyInstallOutcome as Core;
        match outcome {
            Core::Installed => Self::Installed,
            Core::AlreadyInstalled => Self::AlreadyInstalled,
            Core::NoPosixShell => Self::NoPosixShell,
            Core::Failed { reason } => Self::Failed { reason },
        }
    }
}

/// The `.pub` path next to a private key: `<path>.pub`.
pub fn public_key_path(private_key: &Path) -> PathBuf {
    let mut name = private_key.as_os_str().to_owned();
    name.push(".pub");
    PathBuf::from(name)
}

/// Whether anything (file, directory or dangling symlink) sits at `path`.
fn taken(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

/// The first free key path in `ssh_dir`: [`DEFAULT_KEY_NAME`], then
/// `…_2`, `…_3` and so on. A name is free only when neither the private key
/// nor its `.pub` file exists.
pub fn next_free_key_path(ssh_dir: &Path) -> PathBuf {
    let free = |p: &PathBuf| !taken(p) && !taken(&public_key_path(p));
    let first = ssh_dir.join(DEFAULT_KEY_NAME);
    if free(&first) {
        return first;
    }
    (2..=MAX_NAME_ATTEMPTS)
        .map(|n| ssh_dir.join(format!("{DEFAULT_KEY_NAME}_{n}")))
        .find(free)
        // Never reached in practice; generation still refuses to overwrite.
        .unwrap_or(first)
}

/// `user@host` for the key comment, from the environment and the OS host name.
pub fn default_comment() -> String {
    let user = std::env::var("USER")
        .or_else(|_| std::env::var("USERNAME"))
        .unwrap_or_default();
    let host = gethostname::gethostname().to_string_lossy().into_owned();
    match (user.is_empty(), host.is_empty()) {
        (false, false) => format!("{user}@{host}"),
        (false, true) => user,
        (true, false) => host,
        (true, true) => String::new(),
    }
}

/// Generate an Ed25519 keypair at `path` (and `<path>.pub`).
///
/// Refuses, without writing anything, when either file already exists. The
/// private key is encrypted with `passphrase` when it is non-empty. On a
/// failure after the private key was created, that file is removed again so
/// no half-written keypair is left behind.
pub fn generate_ed25519_key(
    path: &Path,
    passphrase: Option<&str>,
    comment: &str,
) -> Result<GeneratedSshKey, String> {
    check_target(path)?;
    let pub_path = public_key_path(path);

    let key = new_ed25519_key(comment)?;
    let public_line = key
        .public_key()
        .to_openssh()
        .map_err(|e| format!("Could not encode the public key: {e}"))?;
    let fingerprint = key.fingerprint(HashAlg::Sha256).to_string();
    let private_pem = match passphrase.filter(|p| !p.is_empty()) {
        Some(pass) => encrypt(&key, pass)?,
        None => key.clone(),
    }
    .to_openssh(LineEnding::LF)
    .map_err(|e| format!("Could not encode the private key: {e}"))?;

    if let Some(dir) = path.parent().filter(|d| !d.as_os_str().is_empty()) {
        ensure_key_dir(dir)?;
    }
    write_new(path, private_pem.as_bytes(), 0o600)?;
    if let Err(e) = write_new(&pub_path, format!("{public_line}\n").as_bytes(), 0o644) {
        // Only ever our own, just-created file.
        let _ = fs::remove_file(path);
        return Err(e);
    }

    Ok(GeneratedSshKey {
        private_key_path: path.display().to_string(),
        public_key_path: pub_path.display().to_string(),
        public_key: public_line,
        fingerprint,
    })
}

/// Refuse a target that is empty, a `.pub` name, or already taken.
fn check_target(path: &Path) -> Result<(), String> {
    if path.as_os_str().is_empty() || path.file_name().is_none() {
        return Err("Choose a file name for the new key.".to_string());
    }
    if path.extension().is_some_and(|ext| ext == "pub") {
        return Err(
            "Choose a name for the private key. The .pub file is written next to it.".to_string(),
        );
    }
    if taken(path) {
        return Err(format!(
            "{} already exists. Choose another name; termiHub never overwrites a key.",
            path.display()
        ));
    }
    let pub_path = public_key_path(path);
    if taken(&pub_path) {
        return Err(format!(
            "{} already exists. Choose another name; termiHub never overwrites a key.",
            pub_path.display()
        ));
    }
    Ok(())
}

/// A fresh Ed25519 key from the OS random source.
fn new_ed25519_key(comment: &str) -> Result<PrivateKey, String> {
    let mut seed = Zeroizing::new([0u8; 32]);
    rand::rngs::OsRng.fill_bytes(&mut *seed);
    let keypair = Ed25519Keypair::from_seed(&seed);
    PrivateKey::new(KeypairData::Ed25519(keypair), comment)
        .map_err(|e| format!("Could not create the key: {e}"))
}

/// Encrypt `key` the way `ssh-keygen` does: bcrypt-pbkdf + AES-256-CTR.
fn encrypt(key: &PrivateKey, passphrase: &str) -> Result<PrivateKey, String> {
    let mut salt = vec![0u8; BCRYPT_SALT_LEN];
    rand::rngs::OsRng.fill_bytes(&mut salt);
    let checkint = rand::rngs::OsRng.next_u32();
    let kdf = Kdf::Bcrypt {
        salt,
        rounds: BCRYPT_ROUNDS,
    };
    key.encrypt_with(Cipher::Aes256Ctr, kdf, checkint, passphrase)
        .map_err(|e| format!("Could not encrypt the key: {e}"))
}

/// Create the key's directory when missing; a new directory is `0700` on Unix,
/// like `~/.ssh`. An existing directory is left as it is.
fn ensure_key_dir(dir: &Path) -> Result<(), String> {
    if dir.is_dir() {
        return Ok(());
    }
    fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
            .map_err(|e| format!("Could not protect {}: {e}", dir.display()))?;
    }
    Ok(())
}

/// Write `bytes` to a file that must not exist yet, with `mode` on Unix.
/// A failed write removes the partly written file.
fn write_new(path: &Path, bytes: &[u8], #[allow(unused)] mode: u32) -> Result<(), String> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(mode);
    }
    let mut file = options.open(path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            format!(
                "{} already exists. Choose another name; termiHub never overwrites a key.",
                path.display()
            )
        } else {
            format!("Could not write {}: {e}", path.display())
        }
    })?;
    if let Err(e) = file.write_all(bytes).and_then(|()| file.sync_all()) {
        drop(file);
        let _ = fs::remove_file(path);
        return Err(format!("Could not write {}: {e}", path.display()));
    }
    Ok(())
}

/// The public key, in `authorized_keys` format, for the private key at `path`.
///
/// Reads `<path>.pub` when it exists (a `.pub` path itself is read as is).
/// Without one, the public key is derived from the private key, which works
/// only for an unencrypted key: an encrypted key without a `.pub` file is
/// refused with a message saying so.
pub fn public_key_for(path: &str) -> Result<String, String> {
    if path.trim().is_empty() {
        return Err("Choose a key file first.".to_string());
    }
    let expanded = PathBuf::from(expand_config_value(path));
    if expanded.extension().is_some_and(|ext| ext == "pub") {
        return read_public_key_file(&expanded);
    }
    let pub_path = public_key_path(&expanded);
    if pub_path.is_file() {
        return read_public_key_file(&pub_path);
    }
    derive_public_key(&expanded)
}

/// Read and check an OpenSSH public key file.
fn read_public_key_file(path: &Path) -> Result<String, String> {
    let text =
        fs::read_to_string(path).map_err(|e| format!("Could not read {}: {e}", path.display()))?;
    let line = text
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with('#'))
        .ok_or_else(|| format!("{} is empty.", path.display()))?;
    PublicKey::from_openssh(line)
        .map_err(|_| format!("{} is not an OpenSSH public key.", path.display()))?;
    Ok(line.to_string())
}

/// Derive the public key from an unencrypted private key file.
fn derive_public_key(path: &Path) -> Result<String, String> {
    if !path.is_file() {
        return Err(format!("{} was not found.", path.display()));
    }
    let path_str = path.to_string_lossy();
    if is_ssh_key_encrypted(&path_str)? {
        return Err(format!(
            "This key is protected by a passphrase and has no {} file next to it, \
             so its public key cannot be read.",
            public_key_path(path)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| ".pub".to_string())
        ));
    }
    let contents = Zeroizing::new(
        fs::read_to_string(path).map_err(|e| format!("Could not read {}: {e}", path.display()))?,
    );
    let key = russh::keys::decode_secret_key(&contents, None)
        .map_err(|_| "This file is not a private key termiHub can read.".to_string())?;
    key.public_key()
        .to_openssh()
        .map_err(|e| format!("Could not encode the public key: {e}"))
}

#[cfg(test)]
#[path = "ssh_keygen_tests.rs"]
mod tests;
