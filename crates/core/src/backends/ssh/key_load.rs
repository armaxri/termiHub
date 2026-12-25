//! Loading the private key for SSH key auth, with a typed failure (#5184).
//!
//! A key that cannot be **decrypted** is a credential problem, not a broken
//! connection: the passphrase is wrong, or there is none. A wrong passphrase
//! is the typed [`SessionError::SshAuthFailed`] with the reason
//! [`PassphraseWrong`](crate::errors::SshAuthFailureReason::PassphraseWrong)
//! (#8841), told apart from a key the server refused; a missing one is the
//! plain [`SessionError::AuthFailed`]. The frontend then offers to re-enter the passphrase
//! (for a key connection the secret to re-enter is the key passphrase), and a
//! saved passphrase is kept rather than discarded (#5156).
//!
//! A key file that does not exist is the typed
//! [`ConnectFailureKind::KeyMissing`] (#7900): the fix is to pick the right
//! key path, never to re-encrypt a key. Every other load failure is the typed
//! [`ConnectFailureKind::KeyUnusable`] (#6589) with a clear message, because
//! no passphrase can fix it: the file is unreadable, it is not a private key,
//! or its format or cipher is not supported. The frontend names the key file
//! as the problem and opens the key path to fix it.
//!
//! A passphrase supplied for an **unencrypted** key is ignored, as OpenSSH
//! does, whatever the key's format (#5503).
//!
//! Unattended (#3877), an encrypted key with no passphrase is still the typed
//! `InteractionRequired` refusal, since nobody is there to type one.

use std::path::Path;

use russh::keys::PrivateKey;

use crate::errors::{ConnectFailureKind, SessionError, SshAuthFailure};

use super::legacy_pem::{self, LegacyPemError};

/// Load the private key at `key_path` for key auth.
///
/// `display` names the key in messages (the configured, unexpanded path).
/// `passphrase` is the secret to decrypt it with, if any. `unattended` turns a
/// missing passphrase into the typed unattended refusal instead of an
/// [`SessionError::AuthFailed`].
pub(super) fn load_private_key(
    key_path: &Path,
    display: &str,
    passphrase: Option<&str>,
    unattended: bool,
) -> Result<PrivateKey, SessionError> {
    let contents = std::fs::read_to_string(key_path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            key_missing(display)
        } else {
            key_unusable(format!("Failed to load key: cannot read {display}: {e}"))
        }
    })?;

    let original = match russh::keys::decode_secret_key(&contents, passphrase) {
        Ok(key) => return Ok(key),
        Err(e) => e,
    };

    // russh (re-verified on 0.65.1, #5500) can't load passphrase-protected
    // legacy-PEM EC keys (its PKCS#5 path assumes RSA and only AES-128), so
    // those go through our own loader.
    if legacy_pem::is_encrypted_ec_pem(&contents) {
        let Some(passphrase) = passphrase else {
            return Err(missing_passphrase(display, unattended));
        };
        return legacy_pem::load(&contents, passphrase).map_err(|e| match e {
            // A wrong passphrase decrypts to garbage: the padding or the SEC1
            // parse of the plaintext fails.
            LegacyPemError::Decrypt | LegacyPemError::UnsupportedCurve => passphrase_wrong(),
            LegacyPemError::UnsupportedCipher(cipher) => unsupported_cipher(display, &cipher),
            other => key_unusable(format!("Failed to load key {display}: {other}")),
        });
    }

    if !is_encrypted_key(&contents) {
        // A passphrase for an unencrypted key is superfluous (#5503): OpenSSH
        // ignores it, and russh does too for OpenSSH and PKCS#1 keys. For a
        // PKCS#8 or SEC1 PEM key russh instead tries to decrypt and fails, so
        // load it without one, for the same behaviour across every format.
        if passphrase.is_some() {
            if let Ok(key) = russh::keys::decode_secret_key(&contents, None) {
                let key_name: &str = display;
                tracing::debug!(
                    key = key_name,
                    "ignored the passphrase supplied for an unencrypted key"
                );
                return Ok(key);
            }
        }
        return Err(key_unusable(format!(
            "Failed to load key {display}: {original}"
        )));
    }
    if passphrase.is_none() {
        return Err(missing_passphrase(display, unattended));
    }
    // russh decrypts traditional PEM only with AES-128-CBC. Another cipher
    // would fail as if the passphrase were wrong, and re-entering it would
    // never help, so name the cause instead.
    if let Some(cipher) = unsupported_pem_cipher(&contents) {
        return Err(unsupported_cipher(display, &cipher));
    }
    if is_structural_error(&original) {
        return Err(key_unusable(format!(
            "Failed to load key {display}: {original}"
        )));
    }
    // An encrypted key, a passphrase, and a failed decrypt: the passphrase
    // was rejected.
    Err(passphrase_wrong())
}

/// A passphrase that does not decrypt the key (#8841): told apart from a key
/// the server refused, so only this one asks for the passphrase again.
fn passphrase_wrong() -> SessionError {
    SessionError::SshAuthFailed(SshAuthFailure::passphrase_wrong())
}

/// The failure for a PEM key encrypted with a cipher that cannot be decrypted.
///
/// Re-entering the passphrase would never help, so this names the cause.
fn unsupported_cipher(display: &str, cipher: &str) -> SessionError {
    key_unusable(format!(
        "Failed to load key {display}: the key is encrypted with {cipher}, which is not \
         supported. Re-encrypt it with `ssh-keygen -p -f {display}`."
    ))
}

/// A key that cannot be used, whatever the passphrase (#6589).
fn key_unusable(message: String) -> SessionError {
    SessionError::classified(ConnectFailureKind::KeyUnusable, message)
}

/// A key file that does not exist (#7900): the message names the path.
fn key_missing(display: &str) -> SessionError {
    SessionError::classified(
        ConnectFailureKind::KeyMissing,
        format!("SSH key file not found: {display}"),
    )
}

/// The failure for an encrypted key that has no passphrase.
fn missing_passphrase(display: &str, unattended: bool) -> SessionError {
    if unattended {
        super::unattended::passphrase_required(display)
    } else {
        SessionError::AuthFailed
    }
}

/// Whether the key text is passphrase-encrypted, read from its structure.
///
/// Mirrors the desktop's connect-time check that decides whether to ask for a
/// passphrase (`is_ssh_key_encrypted`, #885), and also covers PuTTY keys.
pub(super) fn is_encrypted_key(contents: &str) -> bool {
    // Traditional OpenSSL PEM encryption (RSA/EC/DSA): Proc-Type + DEK-Info.
    if contents.contains("Proc-Type:") && contents.contains("ENCRYPTED") {
        return true;
    }
    // Explicitly-labelled encrypted PKCS#8.
    if contents.contains("BEGIN ENCRYPTED PRIVATE KEY") {
        return true;
    }
    let trimmed = contents.trim();
    // PuTTY: an `Encryption:` header other than `none`.
    if trimmed.starts_with("PuTTY-User-Key-File-") {
        return trimmed
            .lines()
            .filter_map(|l| l.strip_prefix("Encryption:"))
            .any(|v| v.trim() != "none");
    }
    // OpenSSH format: the cipher name is authoritative ("none" = unencrypted).
    PrivateKey::from_openssh(trimmed).is_ok_and(|key| key.is_encrypted())
}

/// The cipher of a traditional (non-EC) PEM key that russh cannot decrypt.
fn unsupported_pem_cipher(contents: &str) -> Option<String> {
    let cipher = contents
        .lines()
        .find_map(|l| l.trim().strip_prefix("DEK-Info:"))?
        .split(',')
        .next()?
        .trim()
        .to_string();
    (cipher != "AES-128-CBC").then_some(cipher)
}

/// A decode error no passphrase can fix: the text is not a key russh can read.
fn is_structural_error(err: &russh::keys::Error) -> bool {
    use russh::keys::Error as E;
    matches!(
        err,
        E::CouldNotReadKey
            | E::UnsupportedKeyType { .. }
            | E::UnknownAlgorithm(_)
            | E::Decode(_)
            | E::IO(_)
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backends::ssh::auth::unattended_tests::ENCRYPTED_KEY;
    use crate::backends::ssh::legacy_pem::tests::{P384_AES128, PASSPHRASE};
    use crate::errors::ConnectFailureKind;

    /// Whether `err` says the passphrase does not decrypt the key (#8841),
    /// never the server-refusal signal.
    fn is_passphrase_wrong(err: &SessionError) -> bool {
        matches!(
            err,
            SessionError::SshAuthFailed(f)
                if f.reason == crate::errors::SshAuthFailureReason::PassphraseWrong
                    && f.accepted_methods.is_empty()
        )
    }

    /// The passphrase of [`ENCRYPTED_KEY`].
    const ENCRYPTED_KEY_PASSPHRASE: &str = "test-passphrase";

    /// A key file in a fresh temp dir; the dir lives as long as the guard.
    fn key_file(contents: &str) -> (tempfile::TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("id_test");
        std::fs::write(&path, contents).expect("write key");
        (dir, path)
    }

    fn load(contents: &str, passphrase: Option<&str>) -> Result<PrivateKey, SessionError> {
        let (_dir, path) = key_file(contents);
        load_private_key(&path, "~/.ssh/id_test", passphrase, false)
    }

    #[test]
    fn openssh_key_with_correct_passphrase_loads() {
        assert!(load(ENCRYPTED_KEY, Some(ENCRYPTED_KEY_PASSPHRASE)).is_ok());
    }

    #[test]
    fn openssh_key_with_wrong_passphrase_is_auth_failed() {
        let err = load(ENCRYPTED_KEY, Some("wrong-passphrase")).expect_err("wrong passphrase");
        assert!(is_passphrase_wrong(&err), "got {err:?}");
    }

    #[test]
    fn openssh_key_with_empty_passphrase_is_auth_failed() {
        let err = load(ENCRYPTED_KEY, Some("")).expect_err("empty passphrase");
        assert!(is_passphrase_wrong(&err), "got {err:?}");
    }

    #[test]
    fn encrypted_key_without_passphrase_is_auth_failed_when_attended() {
        let err = load(ENCRYPTED_KEY, None).expect_err("no passphrase");
        assert!(matches!(err, SessionError::AuthFailed), "got {err:?}");
    }

    #[test]
    fn encrypted_key_without_passphrase_needs_interaction_when_unattended() {
        let (_dir, path) = key_file(ENCRYPTED_KEY);
        let err = load_private_key(&path, "~/.ssh/id_test", None, true).expect_err("no passphrase");
        assert_eq!(
            err.connect_failure_kind(),
            Some(ConnectFailureKind::InteractionRequired),
            "got {err:?}"
        );
    }

    #[test]
    fn legacy_pem_ec_key_with_wrong_passphrase_is_auth_failed() {
        assert!(load(P384_AES128, Some(PASSPHRASE)).is_ok());
        let err = load(P384_AES128, Some("wrong-passphrase")).expect_err("wrong passphrase");
        assert!(is_passphrase_wrong(&err), "got {err:?}");
        let err = load(P384_AES128, None).expect_err("no passphrase");
        assert!(matches!(err, SessionError::AuthFailed), "got {err:?}");
    }

    #[test]
    fn legacy_pem_rsa_key_that_does_not_decrypt_is_auth_failed() {
        // AES-128-CBC is the cipher russh decrypts; garbage ciphertext fails
        // exactly like a wrong passphrase does.
        let pem = "-----BEGIN RSA PRIVATE KEY-----\n\
                   Proc-Type: 4,ENCRYPTED\n\
                   DEK-Info: AES-128-CBC,000102030405060708090A0B0C0D0E0F\n\
                   \n\
                   AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=\n\
                   -----END RSA PRIVATE KEY-----\n";
        let err = load(pem, Some("wrong-passphrase")).expect_err("garbage");
        assert!(is_passphrase_wrong(&err), "got {err:?}");
    }

    #[test]
    fn legacy_pem_with_unsupported_cipher_is_key_unusable() {
        let pem = "-----BEGIN RSA PRIVATE KEY-----\n\
                   Proc-Type: 4,ENCRYPTED\n\
                   DEK-Info: DES-EDE3-CBC,0001020304050607\n\
                   \n\
                   AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=\n\
                   -----END RSA PRIVATE KEY-----\n";
        let err = load(pem, Some("any")).expect_err("unsupported cipher");
        match err {
            SessionError::Classified {
                kind: ConnectFailureKind::KeyUnusable,
                message,
            } => {
                assert!(message.contains("DES-EDE3-CBC"), "{message}");
                // The re-encrypt command names the key itself (#6589).
                assert!(
                    message.contains("ssh-keygen -p -f ~/.ssh/id_test"),
                    "{message}"
                );
            }
            other => panic!("expected KeyUnusable, got {other:?}"),
        }
    }

    #[test]
    fn missing_key_file_is_key_missing() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("does-not-exist");
        for passphrase in [None, Some("pass")] {
            let err = load_private_key(&path, "~/.ssh/missing", passphrase, false)
                .expect_err("missing file");
            assert_eq!(
                err.connect_failure_kind(),
                Some(ConnectFailureKind::KeyMissing)
            );
            let msg = err.user_message();
            assert!(msg.contains("not found: ~/.ssh/missing"), "{msg}");
            assert!(!msg.contains("ssh-keygen"), "{msg}");
        }
    }

    #[test]
    fn unreadable_key_path_is_key_unusable_not_missing() {
        // A directory exists but cannot be read as a file: not "not found".
        let dir = tempfile::tempdir().expect("tempdir");
        let err = load_private_key(dir.path(), "~/.ssh", None, false).expect_err("a directory");
        assert_eq!(
            err.connect_failure_kind(),
            Some(ConnectFailureKind::KeyUnusable)
        );
        let msg = err.user_message();
        assert!(msg.contains("cannot read ~/.ssh"), "{msg}");
    }

    #[test]
    fn non_key_file_is_key_unusable() {
        for passphrase in [None, Some("pass")] {
            let err = load("this is not a private key\n", passphrase).expect_err("not a key");
            assert_eq!(
                err.connect_failure_kind(),
                Some(ConnectFailureKind::KeyUnusable),
                "{passphrase:?}: {err:?}"
            );
            assert!(err.user_message().contains("~/.ssh/id_test"), "{err:?}");
        }
    }

    #[test]
    fn encryption_is_read_from_the_key_structure() {
        assert!(is_encrypted_key(ENCRYPTED_KEY));
        assert!(is_encrypted_key(P384_AES128));
        assert!(is_encrypted_key(
            "-----BEGIN ENCRYPTED PRIVATE KEY-----\nAAAA\n-----END ENCRYPTED PRIVATE KEY-----\n"
        ));
        assert!(is_encrypted_key(
            "PuTTY-User-Key-File-3: ssh-ed25519\nEncryption: aes256-cbc\n"
        ));
        assert!(!is_encrypted_key(
            "PuTTY-User-Key-File-3: ssh-ed25519\nEncryption: none\n"
        ));
        assert!(!is_encrypted_key("not a key"));
    }
}

#[cfg(test)]
#[path = "key_load_legacy_pem_tests.rs"]
mod legacy_pem_matrix_tests;

#[cfg(test)]
#[path = "key_load_format_matrix_tests.rs"]
mod format_matrix_tests;
