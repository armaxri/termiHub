//! The keys an SSH connection with a blank Key path signs in with (#7899).
//!
//! `ssh` without `-i` tries the default identity files in `~/.ssh`, one after
//! the other, until the server accepts one. termiHub does the same, in
//! OpenSSH's order (`fill_default_options` in OpenSSH's `readconf.c`):
//! `id_rsa`, `id_ecdsa`, `id_ed25519`. A file that does not exist is passed
//! over, as `ssh` does.
//!
//! Left out of OpenSSH's list:
//! - `id_ecdsa_sk` and `id_ed25519_sk`: FIDO security keys sign on the
//!   hardware token, which russh cannot drive.
//! - `id_dsa` and `id_xmss`: DSA is gone from OpenSSH 10 and russh, and XMSS
//!   is an experimental build option.
//!
//! **No passphrase prompt for a key the user did not choose.** `ssh` asks for
//! the passphrase of an encrypted default key once the server would accept
//! it. termiHub asks for passphrases before it connects, and only for a key
//! the user picked: a blank Key path never prompts (the desktop's
//! `is_ssh_key_encrypted` says "not encrypted" for it). So an encrypted
//! default key is skipped, unless a passphrase is configured, in which case
//! it is tried with that passphrase; a passphrase that does not decrypt it
//! skips it as well. When no key could even be offered, the error names each
//! file and why, so the user can choose the key (and then be asked for its
//! passphrase).

use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::config::expand_config_value;
use crate::connection::connect_progress::{self, ConnectStage};
use crate::errors::{ConnectFailureKind, SessionError};

/// The default identity files in `~/.ssh`, in the order they are tried.
pub const DEFAULT_IDENTITY_FILES: [&str; 3] = ["id_rsa", "id_ecdsa", "id_ed25519"];

/// The directory the default identity files are looked up in: `~/.ssh` of the
/// user the connect runs as (on an agent host, the agent's own user).
pub(super) fn default_ssh_dir() -> PathBuf {
    PathBuf::from(expand_config_value("~/.ssh"))
}

/// How a default identity file is named to the user: `~/.ssh/<name>`.
pub(super) fn display_path(name: &str) -> String {
    format!("~/.ssh/{name}")
}

/// The default identity files as the user reads them, in order:
/// `~/.ssh/id_rsa, ~/.ssh/id_ecdsa and ~/.ssh/id_ed25519`.
pub fn default_identities_listed() -> String {
    let paths: Vec<String> = DEFAULT_IDENTITY_FILES
        .iter()
        .map(|name| display_path(name))
        .collect();
    match paths.split_last() {
        Some((last, [])) => last.clone(),
        Some((last, rest)) => format!("{} and {last}", rest.join(", ")),
        None => String::new(),
    }
}

/// What the Key path field says a blank path does.
pub fn blank_key_path_hint() -> String {
    format!(
        "Leave blank to try {} in turn, as ssh does.",
        default_identities_listed()
    )
}

/// One default identity file and what became of it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct TriedKey {
    /// The file as the user reads it (`~/.ssh/id_ed25519`).
    pub display: String,
    /// What happened to it.
    pub outcome: TriedOutcome,
}

/// What became of one default identity file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum TriedOutcome {
    /// There is no such file.
    Missing,
    /// Passphrase-protected, and no passphrase was configured: skipped.
    NeedsPassphrase,
    /// Passphrase-protected, and the configured passphrase did not decrypt it.
    WrongPassphrase,
    /// It could not be loaded; the message says why.
    Unusable(String),
    /// Offered to the server, which did not accept it.
    Refused,
}

/// Sign in with the default identity files in `ssh_dir`, the way `ssh`
/// without `-i` does (see the module docs).
///
/// Returns the server's answer to the last key offered: success, a partial
/// success that continues with a second factor, or a refusal. When no file
/// could be offered at all, fails with [`ConnectFailureKind::KeyMissing`]
/// when none exists, else [`ConnectFailureKind::KeyUnusable`], naming each
/// file (see [`no_usable_default_key`]).
pub(super) async fn authenticate<H: russh::client::Handler>(
    session: &mut russh::client::Handle<H>,
    username: &str,
    who: &str,
    passphrase: Option<&str>,
    ssh_dir: &Path,
) -> Result<russh::client::AuthResult, SessionError> {
    let mut tried = Vec::with_capacity(DEFAULT_IDENTITY_FILES.len());
    let mut last = None;
    let mut hash_alg = None;

    for name in DEFAULT_IDENTITY_FILES {
        let display = display_path(name);
        let key = match load(&ssh_dir.join(name), &display, passphrase) {
            Ok(key) => key,
            Err(outcome) => {
                tried.push(TriedKey { display, outcome });
                continue;
            }
        };

        connect_progress::report(
            ConnectStage::Authenticate,
            Some(format!("Trying public key {display} for {who}")),
        );
        // For RSA keys, the strongest hash the server accepts; asked once,
        // and ignored for ed25519/ecdsa keys.
        let alg = match hash_alg {
            Some(alg) => alg,
            None => {
                let alg = session
                    .best_supported_rsa_hash()
                    .await
                    .map_err(|e| SessionError::SpawnFailed(format!("Key auth failed: {e}")))?
                    .flatten();
                *hash_alg.insert(alg)
            }
        };
        let result = session
            .authenticate_publickey(
                username,
                russh::keys::PrivateKeyWithHashAlg::new(Arc::new(key), alg),
            )
            .await
            .map_err(|e| SessionError::SpawnFailed(format!("Key auth failed: {e}")))?;
        match result {
            russh::client::AuthResult::Failure {
                partial_success: false,
                ..
            } => {
                let key_name: &str = &display;
                tracing::debug!(key = key_name, "the server did not accept a default key");
                tried.push(TriedKey {
                    display,
                    outcome: TriedOutcome::Refused,
                });
                last = Some(result);
            }
            // Accepted, or accepted as the first of two factors.
            done => return Ok(done),
        }
    }

    last.ok_or_else(|| no_usable_default_key(&tried))
}

/// Load one default identity file, or say why it is passed over.
fn load(
    path: &Path,
    display: &str,
    passphrase: Option<&str>,
) -> Result<russh::keys::PrivateKey, TriedOutcome> {
    let contents = match std::fs::read_to_string(path) {
        Ok(contents) => contents,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(TriedOutcome::Missing),
        Err(e) => return Err(TriedOutcome::Unusable(format!("cannot read it: {e}"))),
    };
    if passphrase.is_none() && super::key_load::is_encrypted_key(&contents) {
        return Err(TriedOutcome::NeedsPassphrase);
    }
    // Never unattended here: an encrypted key without a passphrase was
    // skipped above, so no load below could ask for one.
    super::key_load::load_private_key(path, display, passphrase, false).map_err(|e| match e {
        SessionError::AuthFailed => TriedOutcome::WrongPassphrase,
        other => TriedOutcome::Unusable(other.to_string()),
    })
}

/// The failure when no default identity file could be offered to the server.
///
/// When none of the files exists it is the typed
/// [`ConnectFailureKind::KeyMissing`] (#7900), else
/// [`ConnectFailureKind::KeyUnusable`]. Either way the frontend opens the Key
/// path: choosing the key there is the fix in every case (a missing key, or
/// one that needs its passphrase asked).
pub(super) fn no_usable_default_key(tried: &[TriedKey]) -> SessionError {
    let found: Vec<String> = tried
        .iter()
        .filter_map(|t| {
            let why = match &t.outcome {
                TriedOutcome::Missing | TriedOutcome::Refused => return None,
                TriedOutcome::NeedsPassphrase => "is protected by a passphrase".to_string(),
                TriedOutcome::WrongPassphrase => {
                    "is protected by a different passphrase".to_string()
                }
                TriedOutcome::Unusable(reason) => format!("cannot be used ({reason})"),
            };
            Some(format!("{} {why}", t.display))
        })
        .collect();
    if found.is_empty() {
        return SessionError::classified(
            ConnectFailureKind::KeyMissing,
            format!(
                "No SSH key found: the Key path is empty, and none of {} exists. \
                 Choose your private key in Key path.",
                default_identities_listed()
            ),
        );
    }
    SessionError::classified(
        ConnectFailureKind::KeyUnusable,
        format!(
            "No SSH key could be used: the Key path is empty, and {}. \
             Choose the key in Key path; termiHub then asks for its passphrase if it has one.",
            found.join("; ")
        ),
    )
}

#[cfg(test)]
#[path = "default_identities_tests.rs"]
mod tests;
