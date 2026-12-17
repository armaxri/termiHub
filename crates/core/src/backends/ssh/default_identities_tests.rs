//! A blank Key path signs in with the default identity files (#7899).
//!
//! Each test builds its own `.ssh` directory in a temp dir from the checked-in
//! fixture keys and drives the real auth flow against the in-process server;
//! nothing reads the user's `~/.ssh`.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use super::*;
use crate::backends::ssh::ki_test_server::{
    connect_accepting_keys, PasswordPolicy, Script, ScriptedPrompter,
};
use crate::config::SshConfig;
use crate::connection::connect_progress::{with_reporter, ConnectProgressReporter};

/// The passphrase of the `*_passphrase` fixtures.
const PASSPHRASE: &str = "testpass123";

const WHO: &str = "alice@default-keys-7899.invalid";

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../tests/fixtures/ssh-keys")
        .join(name)
}

fn public_key(name: &str) -> russh::keys::PublicKey {
    let text = std::fs::read_to_string(fixture(&format!("{name}.pub"))).expect("read .pub");
    russh::keys::PublicKey::from_openssh(text.trim()).expect("parse .pub")
}

/// A scratch `.ssh` directory holding `files` as `(default name, fixture)`.
fn ssh_dir(files: &[(&str, &str)]) -> tempfile::TempDir {
    let dir = tempfile::tempdir().expect("tempdir");
    for (name, fixture_name) in files {
        std::fs::copy(fixture(fixture_name), dir.path().join(name)).expect("copy key");
    }
    dir
}

/// A server that accepts only `accepted` (fixture names).
async fn server(
    accepted: &[&str],
) -> (
    russh::client::Handle<crate::backends::ssh::ki_test_server::AcceptAnyKey>,
    Arc<Mutex<crate::backends::ssh::ki_test_server::Observed>>,
) {
    let keys = accepted.iter().map(|name| public_key(name)).collect();
    let script = Script {
        rounds: Vec::new(),
        password: PasswordPolicy::Disabled,
    };
    connect_accepting_keys(script, keys).await
}

async fn sign_in(
    accepted: &[&str],
    dir: &Path,
    passphrase: Option<&str>,
) -> (Result<russh::client::AuthResult, SessionError>, Vec<String>) {
    let (mut session, observed) = server(accepted).await;
    let result = authenticate(&mut session, "alice", WHO, passphrase, dir).await;
    let offered = observed.lock().unwrap().offered_keys.clone();
    (result, offered)
}

fn key_unusable_message(result: Result<russh::client::AuthResult, SessionError>) -> String {
    let err = result.expect_err("no key could be offered");
    assert_eq!(
        err.connect_failure_kind(),
        Some(ConnectFailureKind::KeyUnusable),
        "{err:?}"
    );
    err.user_message()
}

#[test]
fn default_identities_follow_openssh_order() {
    assert_eq!(DEFAULT_IDENTITY_FILES, ["id_rsa", "id_ecdsa", "id_ed25519"]);
    assert_eq!(
        default_identities_listed(),
        "~/.ssh/id_rsa, ~/.ssh/id_ecdsa and ~/.ssh/id_ed25519"
    );
    assert_eq!(
        blank_key_path_hint(),
        "Leave blank to try ~/.ssh/id_rsa, ~/.ssh/id_ecdsa and ~/.ssh/id_ed25519 in turn, \
         as ssh does."
    );
}

/// The issue's case: the only key is `id_ed25519`, as `ssh-keygen` makes it.
#[tokio::test]
async fn only_id_ed25519_signs_in() {
    let dir = ssh_dir(&[("id_ed25519", "ed25519")]);
    let (result, offered) = sign_in(&["ed25519"], dir.path(), None).await;
    assert!(
        matches!(result, Ok(russh::client::AuthResult::Success)),
        "{result:?}"
    );
    assert_eq!(offered, ["ssh-ed25519"]);
}

/// A refused key does not end the sign-in: the next default key is offered.
#[tokio::test]
async fn a_refused_key_moves_on_to_the_next() {
    let dir = ssh_dir(&[("id_rsa", "rsa_2048"), ("id_ed25519", "ed25519")]);
    let (result, offered) = sign_in(&["ed25519"], dir.path(), None).await;
    assert!(
        matches!(result, Ok(russh::client::AuthResult::Success)),
        "{result:?}"
    );
    assert_eq!(offered.len(), 2, "{offered:?}");
    assert!(
        offered[0].starts_with("rsa-sha2-"),
        "id_rsa first: {offered:?}"
    );
    assert_eq!(offered[1], "ssh-ed25519");
}

/// The first key the server accepts ends the sign-in.
#[tokio::test]
async fn the_first_accepted_key_wins() {
    let dir = ssh_dir(&[("id_ecdsa", "ecdsa_256"), ("id_ed25519", "ed25519")]);
    let (result, offered) = sign_in(&["ecdsa_256", "ed25519"], dir.path(), None).await;
    assert!(
        matches!(result, Ok(russh::client::AuthResult::Success)),
        "{result:?}"
    );
    assert_eq!(offered, ["ecdsa-sha2-nistp256"]);
}

/// Every key refused: the server's refusal is returned, so the caller reports
/// rejected credentials as for a chosen key.
#[tokio::test]
async fn all_keys_refused_returns_the_refusal() {
    let dir = ssh_dir(&[("id_ed25519", "ed25519")]);
    let (result, offered) = sign_in(&[], dir.path(), None).await;
    assert!(
        matches!(
            result,
            Ok(russh::client::AuthResult::Failure {
                partial_success: false,
                ..
            })
        ),
        "{result:?}"
    );
    assert_eq!(offered, ["ssh-ed25519"]);
}

/// An encrypted default key is never decrypted with a passphrase nobody gave:
/// it is skipped, and the error says to choose it.
#[tokio::test]
async fn an_encrypted_key_without_passphrase_is_skipped() {
    let dir = ssh_dir(&[("id_ed25519", "ed25519_passphrase")]);
    let (result, offered) = sign_in(&["ed25519_passphrase"], dir.path(), None).await;
    assert!(offered.is_empty(), "nothing offered: {offered:?}");
    let message = key_unusable_message(result);
    assert!(
        message.contains("~/.ssh/id_ed25519 is protected by a passphrase"),
        "{message}"
    );
    assert!(message.contains("Choose the key in Key path"), "{message}");
}

/// An encrypted key is skipped while an unencrypted one still signs in.
#[tokio::test]
async fn an_encrypted_key_does_not_block_the_next() {
    let dir = ssh_dir(&[("id_rsa", "rsa_2048_passphrase"), ("id_ed25519", "ed25519")]);
    let (result, offered) = sign_in(&["ed25519"], dir.path(), None).await;
    assert!(
        matches!(result, Ok(russh::client::AuthResult::Success)),
        "{result:?}"
    );
    assert_eq!(offered, ["ssh-ed25519"]);
}

/// A configured passphrase decrypts an encrypted default key.
#[tokio::test]
async fn a_configured_passphrase_unlocks_an_encrypted_key() {
    let dir = ssh_dir(&[("id_ed25519", "ed25519_passphrase")]);
    let (result, offered) = sign_in(&["ed25519_passphrase"], dir.path(), Some(PASSPHRASE)).await;
    assert!(
        matches!(result, Ok(russh::client::AuthResult::Success)),
        "{result:?}"
    );
    assert_eq!(offered, ["ssh-ed25519"]);
}

/// A passphrase that does not fit skips the key instead of failing the connect.
#[tokio::test]
async fn a_wrong_passphrase_skips_the_key() {
    let dir = ssh_dir(&[("id_rsa", "rsa_2048_passphrase"), ("id_ed25519", "ed25519")]);
    let (result, offered) = sign_in(&["ed25519"], dir.path(), Some("not-it")).await;
    assert!(
        matches!(result, Ok(russh::client::AuthResult::Success)),
        "{result:?}"
    );
    assert_eq!(offered, ["ssh-ed25519"]);
}

/// No default key at all: the error lists where termiHub looked.
#[tokio::test]
async fn no_default_key_names_the_files_looked_for() {
    let dir = ssh_dir(&[]);
    let (result, offered) = sign_in(&["ed25519"], dir.path(), None).await;
    assert!(offered.is_empty());
    // None exists: the missing-key kind, not "unusable" (#7900).
    let err = result.expect_err("no key could be offered");
    assert_eq!(
        err.connect_failure_kind(),
        Some(ConnectFailureKind::KeyMissing),
        "{err:?}"
    );
    let message = err.user_message();
    assert!(
        message.contains("none of ~/.ssh/id_rsa, ~/.ssh/id_ecdsa and ~/.ssh/id_ed25519 exists"),
        "{message}"
    );
}

/// A file that is not a key is passed over and named.
#[tokio::test]
async fn a_broken_key_file_is_named() {
    let dir = ssh_dir(&[]);
    std::fs::write(dir.path().join("id_rsa"), "not a key\n").expect("write");
    let (result, _) = sign_in(&["ed25519"], dir.path(), None).await;
    let message = key_unusable_message(result);
    assert!(
        message.contains("~/.ssh/id_rsa cannot be used"),
        "{message}"
    );
}

/// The status line names each key as it is offered.
#[tokio::test]
async fn the_status_line_names_the_key_tried() {
    let dir = ssh_dir(&[("id_rsa", "rsa_2048"), ("id_ed25519", "ed25519")]);
    let (mut session, _observed) = server(&["ed25519"]).await;
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    let reporter = ConnectProgressReporter::new(move |u| sink.lock().unwrap().push(u));

    let result = with_reporter(
        reporter,
        authenticate(&mut session, "alice", WHO, None, dir.path()),
    )
    .await;

    assert!(
        matches!(result, Ok(russh::client::AuthResult::Success)),
        "{result:?}"
    );
    let statuses: Vec<String> = seen
        .lock()
        .unwrap()
        .iter()
        .filter_map(|u| u.status.clone())
        .collect();
    assert_eq!(
        statuses,
        [
            format!("Trying public key ~/.ssh/id_rsa for {WHO}"),
            format!("Trying public key ~/.ssh/id_ed25519 for {WHO}"),
        ]
    );
}

/// The whole key-auth flow with a blank Key path uses the default keys.
#[tokio::test]
async fn blank_key_path_signs_in_through_the_auth_flow() {
    let dir = ssh_dir(&[("id_ed25519", "ed25519")]);
    for key_path in [None, Some(String::new()), Some("  ".to_string())] {
        let (mut session, observed) = server(&["ed25519"]).await;
        let config = SshConfig {
            host: "default-keys-7899.invalid".to_string(),
            port: 22,
            username: "alice".to_string(),
            auth_method: "key".to_string(),
            key_path: key_path.clone(),
            ..SshConfig::default()
        };
        let prompter = ScriptedPrompter::new(Vec::new());
        crate::backends::ssh::auth::authenticate_with_prompter_in(
            &mut session,
            &config,
            Some(&prompter),
            dir.path(),
        )
        .await
        .unwrap_or_else(|e| panic!("{key_path:?}: {e:?}"));
        assert_eq!(observed.lock().unwrap().offered_keys, ["ssh-ed25519"]);
        assert!(prompter.seen().is_empty(), "nothing is asked");
    }
}
