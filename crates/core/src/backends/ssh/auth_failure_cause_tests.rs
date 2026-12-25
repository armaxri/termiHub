//! An SSH sign-in failure names its cause (#8841, #8842).
//!
//! A wrong key passphrase, a key the server refused and a sign-in method the
//! server does not accept each reach the frontend as their own typed failure,
//! so it asks for the passphrase again only when the passphrase was wrong and
//! never asks again for a secret no server answer can accept. These tests
//! drive the real auth flow against the in-process server with checked-in
//! fixture keys; nothing reads the user's `~/.ssh`.

use std::path::PathBuf;

use super::*;
use crate::backends::ssh::ki_test_server::{
    connect, connect_accepting_keys, PasswordPolicy, Script,
};

/// The passphrase of the `*_passphrase` fixtures.
const PASSPHRASE: &str = "testpass123";

fn fixture(name: &str) -> String {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../tests/fixtures/ssh-keys")
        .join(name)
        .to_string_lossy()
        .into_owned()
}

fn config(auth_method: &str, key_path: Option<String>, secret: &str) -> SshConfig {
    SshConfig {
        host: "auth-cause-8841.invalid".to_string(),
        port: 22,
        username: "alice".to_string(),
        auth_method: auth_method.to_string(),
        key_path,
        password: Some(secret.to_string()),
        ..SshConfig::default()
    }
}

fn script(password: PasswordPolicy) -> Script {
    Script {
        rounds: Vec::new(),
        password,
    }
}

/// The failure's cause, asserting it is still a credential failure.
fn cause_of(err: &SessionError) -> &SshAuthFailure {
    assert!(err.is_auth_failed(), "a credential failure: {err:?}");
    match err {
        SessionError::SshAuthFailed(failure) => failure,
        other => panic!("expected a failure with its cause, got {other:?}"),
    }
}

/// The message never echoes the secret that was tried.
fn assert_no_secret(err: &SessionError, secret: &str) {
    let rendered = format!("{err} {err:?}");
    assert!(!rendered.contains(secret), "secret leaked: {rendered}");
}

/// A wrong passphrase is the local decrypt failure: nothing reaches the
/// server, and the frontend asks for the passphrase again.
#[tokio::test]
async fn a_wrong_passphrase_is_passphrase_wrong() {
    let (mut session, observed) =
        connect_accepting_keys(script(PasswordPolicy::Disabled), Vec::new()).await;
    let cfg = config("key", Some(fixture("ed25519_passphrase")), "not-the-pass");

    let err = authenticate_with_prompter(&mut session, &cfg, None)
        .await
        .expect_err("rejected");

    let cause = cause_of(&err);
    assert_eq!(cause.reason, SshAuthFailureReason::PassphraseWrong);
    assert!(cause.accepted_methods.is_empty());
    assert!(
        observed.lock().unwrap().offered_keys.is_empty(),
        "never sent"
    );
    assert_no_secret(&err, "not-the-pass");
}

/// The right passphrase for a key the server does not list: `KeyRefused`, so
/// the frontend never loops on the passphrase prompt.
#[tokio::test]
async fn a_refused_key_is_key_refused_not_a_passphrase_failure() {
    let (mut session, observed) =
        connect_accepting_keys(script(PasswordPolicy::Disabled), Vec::new()).await;
    let cfg = config("key", Some(fixture("ed25519_passphrase")), PASSPHRASE);

    let err = authenticate_with_prompter(&mut session, &cfg, None)
        .await
        .expect_err("rejected");

    let cause = cause_of(&err);
    assert_eq!(cause.reason, SshAuthFailureReason::KeyRefused);
    assert!(
        cause.accepted_methods.iter().any(|m| m == "publickey"),
        "{cause:?}"
    );
    assert_eq!(
        observed.lock().unwrap().offered_keys.len(),
        1,
        "offered once"
    );
    assert_no_secret(&err, PASSPHRASE);
}

/// A password connection to a server that accepts public keys only: the
/// failure names the accepted list, so nobody is asked for a password again.
#[tokio::test]
async fn a_password_to_a_publickey_only_server_is_method_not_offered() {
    let (mut session, _observed) = connect(script(PasswordPolicy::NotOffered)).await;
    let cfg = config("password", None, "hunter2-secret");

    let err = authenticate_with_prompter(&mut session, &cfg, None)
        .await
        .expect_err("rejected");

    let cause = cause_of(&err);
    assert_eq!(cause.reason, SshAuthFailureReason::MethodNotOffered);
    assert_eq!(cause.accepted_methods, ["publickey"]);
    assert_no_secret(&err, "hunter2-secret");
    // The cause crosses a text-only boundary (the agent relay) intact.
    assert_eq!(
        SshAuthFailure::from_message(&err.to_string()).as_ref(),
        Some(cause)
    );
}
