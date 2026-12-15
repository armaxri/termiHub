//! The private-key passphrase stays local (#7753).
//!
//! In `key` mode the saved secret is the key's passphrase. When the server
//! accepts the key only as a first factor (partial success) and then asks
//! "Password:" via keyboard-interactive, that question goes to the user, never
//! to the passphrase. These tests drive the real auth flow against the
//! in-process server with an encrypted fixture key; nothing touches `~/.ssh`.

use std::path::PathBuf;

use super::*;
use crate::backends::ssh::ki_test_server::{
    connect_key_first_factor, PasswordPolicy, Round, Script, ScriptedPrompter,
};
use crate::backends::ssh::unattended::run_unattended;
use crate::errors::ConnectFailureKind;

/// The passphrase of the `ed25519_passphrase` fixture.
const PASSPHRASE: &str = "testpass123";

/// The account password the server's keyboard-interactive round expects.
const ACCOUNT_PASSWORD: &str = "account-pw";

fn encrypted_key_path() -> String {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../tests/fixtures/ssh-keys/ed25519_passphrase")
        .to_string_lossy()
        .into_owned()
}

fn key_config() -> SshConfig {
    SshConfig {
        host: "key-2fa-7753.invalid".to_string(),
        port: 22,
        username: "alice".to_string(),
        auth_method: "key".to_string(),
        key_path: Some(encrypted_key_path()),
        password: Some(PASSPHRASE.to_string()),
        ..SshConfig::default()
    }
}

/// `AuthenticationMethods publickey,keyboard-interactive` with a PAM
/// "Password:" question as the second factor.
fn script() -> Script {
    Script {
        rounds: vec![Round::new(
            vec![("Password: ", false)],
            vec![ACCOUNT_PASSWORD],
        )],
        password: PasswordPolicy::Disabled,
    }
}

fn sent_passphrase(responses: &[Vec<String>]) -> bool {
    responses.iter().flatten().any(|r| r == PASSPHRASE)
}

/// The "Password:" question after a partially accepted key is asked of the
/// user; the server never receives the key passphrase.
#[tokio::test]
async fn key_partial_success_password_prompt_goes_to_the_user() {
    let (mut session, observed) = connect_key_first_factor(script()).await;
    let prompter = ScriptedPrompter::new(vec![Some(vec![ACCOUNT_PASSWORD])]);

    authenticate_with_prompter(&mut session, &key_config(), Some(&prompter))
        .await
        .expect("authenticated with the user's account password");

    let seen = prompter.seen();
    assert_eq!(seen.len(), 1, "the password question is prompted");
    assert_eq!(seen[0].prompts[0].prompt, "Password: ");
    let observed = observed.lock().unwrap();
    assert!(
        !sent_passphrase(&observed.responses),
        "the key passphrase reached the server: {:?}",
        observed.responses
    );
    assert_eq!(observed.authenticated, 1);
}

/// With no prompter the second factor cannot be answered; the connect fails
/// without sending the key passphrase.
#[tokio::test]
async fn key_partial_success_without_prompter_never_sends_the_passphrase() {
    let (mut session, observed) = connect_key_first_factor(script()).await;

    let err = authenticate_with_prompter(&mut session, &key_config(), None)
        .await
        .expect_err("no way to answer the second factor");

    assert!(
        !matches!(err, SessionError::AuthFailed),
        "a passphrase send would surface as a rejection: {err:?}"
    );
    assert!(observed.lock().unwrap().responses.is_empty());
}

/// Unattended, a key plus a second factor is `InteractionRequired`, not a
/// passphrase send.
#[tokio::test]
async fn unattended_key_with_second_factor_is_interaction_required() {
    let (mut session, observed) = connect_key_first_factor(script()).await;

    let err = run_unattended(authenticate_with_prompter(
        &mut session,
        &key_config(),
        None,
    ))
    .await
    .expect_err("an unattended connect cannot answer a second factor");

    assert_eq!(
        err.connect_failure_kind(),
        Some(ConnectFailureKind::InteractionRequired),
        "got {err:?}"
    );
    assert!(observed.lock().unwrap().responses.is_empty());
}

/// Only a saved *account* password may answer keyboard-interactive. The key
/// passphrase (`key`) and a stray saved value next to the agent (`agent`) stay
/// local; jump hops build their config the same way, so the rule covers them.
#[test]
fn saved_secret_answers_keyboard_interactive_only_as_account_password() {
    let with = |method: &str| SshConfig {
        auth_method: method.to_string(),
        password: Some("secret".to_string()),
        ..SshConfig::default()
    };
    assert_eq!(ki_saved_password(&with("password")), Some("secret"));
    assert_eq!(
        ki_saved_password(&with(AUTH_METHOD_KEYBOARD_INTERACTIVE)),
        Some("secret")
    );
    assert_eq!(ki_saved_password(&with("key")), None);
    assert_eq!(ki_saved_password(&with("agent")), None);
    let empty = SshConfig {
        auth_method: "password".to_string(),
        password: Some(String::new()),
        ..SshConfig::default()
    };
    assert_eq!(ki_saved_password(&empty), None);
}
