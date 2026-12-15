//! Tauri commands for interactive SSH host-key trust (#1959).
//!
//! The SSH handshake blocks on an untrusted host key and emits a
//! `ssh-host-key-prompt` event; the frontend dialog replies through
//! [`ssh_host_key_decision`], unblocking the connect. [`ssh_trust_list`] /
//! [`ssh_trust_forget`] back the trust-management settings UI, mirroring the RDP
//! trust commands.
//!
//! [`ssh_keyboard_interactive_respond`] answers the sibling
//! `ssh-keyboard-interactive-prompt` (OTP / 2FA, #3371) the same way.

use std::sync::Arc;

use tauri::State;

use crate::session::ssh_host_key_verifier::SshHostKeyVerifier;
use crate::session::ssh_keyboard_interactive::SshKeyboardInteractivePrompter;
use crate::utils::errors::TerminalError;

/// Deliver the user's verdict for a pending SSH host-key prompt (#1959).
///
/// `accept` proceeds with the connection; `remember` (only meaningful with
/// `accept`) persists the fingerprint so the host is trusted silently next time.
/// Returns whether a prompt with `prompt_id` was actually waiting — a stale or
/// duplicate reply returns `false` rather than erroring.
#[tauri::command]
pub async fn ssh_host_key_decision(
    prompt_id: String,
    accept: bool,
    remember: bool,
    verifier: State<'_, Arc<SshHostKeyVerifier>>,
) -> Result<bool, TerminalError> {
    Ok(verifier.resolve(&prompt_id, accept, remember))
}

/// Answer a pending SSH keyboard-interactive (OTP / 2FA) prompt (#3371).
///
/// `responses` holds one answer per prompt of the round, in order; `None`
/// cancels the authentication. Returns whether a prompt with `prompt_id` was
/// actually waiting — a stale or duplicate reply returns `false`. Responses are
/// secrets and are never logged.
#[tauri::command]
pub async fn ssh_keyboard_interactive_respond(
    prompt_id: String,
    responses: Option<Vec<String>>,
    prompter: State<'_, Arc<SshKeyboardInteractivePrompter>>,
) -> Result<bool, TerminalError> {
    Ok(prompter.resolve(&prompt_id, responses))
}

/// One remembered SSH host and the host-key fingerprints trusted for it, for the
/// trust-management settings UI.
#[derive(Debug, Clone, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct SshTrustedHost {
    /// Host key (`host:port`) as stored in the trust store.
    pub host: String,
    /// SHA-256 host-key fingerprints trusted for this host.
    pub fingerprints: Vec<String>,
    /// The same keys, in the same order, with the key type and the date each
    /// was trusted when termiHub recorded them (#6968).
    pub keys: Vec<SshTrustedKey>,
}

/// One trusted host key with its details (#6968).
#[derive(Debug, Clone, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct SshTrustedKey {
    /// SHA-256 host-key fingerprint.
    pub fingerprint: String,
    /// The key algorithm, e.g. `ssh-ed25519`; `null` for a key remembered
    /// before termiHub recorded it.
    pub key_type: Option<String>,
    /// When the key was trusted (RFC 3339 UTC); `null` for a key remembered
    /// before termiHub recorded it.
    pub added_at: Option<String>,
}

/// List every remembered SSH host and its trusted host-key fingerprints, so the
/// settings UI can show what "Accept for host" has persisted.
#[tauri::command]
pub async fn ssh_trust_list(
    verifier: State<'_, Arc<SshHostKeyVerifier>>,
) -> Result<Vec<SshTrustedHost>, TerminalError> {
    Ok(verifier
        .trust_store()
        .trusted_keys()
        .into_iter()
        .map(|(host, keys)| SshTrustedHost {
            host,
            fingerprints: keys.iter().map(|k| k.fingerprint.clone()).collect(),
            keys: keys
                .into_iter()
                .map(|k| SshTrustedKey {
                    fingerprint: k.fingerprint,
                    key_type: k.key_type,
                    added_at: k.added_at,
                })
                .collect(),
        })
        .collect())
}

/// Revoke remembered SSH host-key trust. With `fingerprint` set, forgets just
/// that fingerprint (dropping the host once its last one is gone); without it,
/// forgets the whole host. Either way the next connect re-prompts. Returns
/// whether anything was removed.
#[tauri::command]
pub async fn ssh_trust_forget(
    host: String,
    fingerprint: Option<String>,
    verifier: State<'_, Arc<SshHostKeyVerifier>>,
) -> Result<bool, TerminalError> {
    let store = verifier.trust_store();
    Ok(match fingerprint {
        Some(fp) => store.forget_fingerprint(&host, &fp),
        None => store.forget_host(&host),
    })
}
