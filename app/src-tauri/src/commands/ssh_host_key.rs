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
//!
//! [`ssh_known_hosts_removal_preview`] / [`ssh_known_hosts_remove`] let the
//! changed-key prompt remove a stale entry from the user's `known_hosts`
//! after a confirmation (#7819).

use std::path::Path;
use std::sync::Arc;

use tauri::State;
use termihub_core::backends::ssh::host_key::{
    preview_known_host_removal, remove_known_host_keys, user_known_hosts_file, RecordedHostKey,
};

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

/// A host key recorded in known_hosts, as the removal confirmation shows it
/// (#7819).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct SshKnownHostKey {
    /// The key algorithm, e.g. `ssh-ed25519`.
    pub key_type: String,
    /// The SHA-256 fingerprint in OpenSSH `SHA256:BASE64` form.
    pub fingerprint: String,
}

impl From<RecordedHostKey> for SshKnownHostKey {
    fn from(key: RecordedHostKey) -> Self {
        Self {
            key_type: key.key_type,
            fingerprint: key.fingerprint,
        }
    }
}

/// What removing a host's entries from the user's known_hosts would remove
/// (#7819), for the confirmation shown before anything is written.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct SshKnownHostsRemovalPreview {
    /// The file that would change; `null` when the home directory is unknown.
    pub file: Option<String>,
    /// The keys recorded for the host that would be removed.
    pub keys: Vec<SshKnownHostKey>,
    /// Lines that cover the host only through a wildcard pattern; termiHub
    /// never removes them.
    pub wildcard_lines: Vec<u32>,
    /// Why the file could not be read, in words for the user.
    pub error: Option<String>,
}

/// The outcome of removing a host's entries from the user's known_hosts
/// (#7819).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "outcome", rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub enum SshKnownHostsRemoval {
    /// The keys were removed; the file before the change is in `backup`.
    Removed {
        file: String,
        backup: String,
        removed: Vec<SshKnownHostKey>,
    },
    /// No confirmed key is recorded for the host any more; nothing was
    /// written.
    NothingRemoved { file: String },
    /// The file could not be changed and is as it was; `reason` says why.
    Failed {
        file: Option<String>,
        reason: String,
    },
}

/// Preview removing `host:port` from the user's known_hosts (#7819).
#[tauri::command]
pub async fn ssh_known_hosts_removal_preview(
    host: String,
    port: u16,
) -> Result<SshKnownHostsRemovalPreview, TerminalError> {
    Ok(preview_at(user_known_hosts_file().as_deref(), &host, port))
}

/// Remove the keys with the confirmed `fingerprints` recorded for `host:port`
/// from the user's known_hosts, after the user confirmed it (#7819). A backup
/// is written first; on failure the file is unchanged.
#[tauri::command]
pub async fn ssh_known_hosts_remove(
    host: String,
    port: u16,
    fingerprints: Vec<String>,
) -> Result<SshKnownHostsRemoval, TerminalError> {
    Ok(remove_at(
        user_known_hosts_file().as_deref(),
        &host,
        port,
        &fingerprints,
    ))
}

/// The reason given when there is no home directory to find known_hosts in.
const NO_HOME: &str =
    "termiHub could not find your home directory, so it cannot change known_hosts.";

fn display(path: &Path) -> String {
    path.display().to_string()
}

/// [`ssh_known_hosts_removal_preview`] for an injected `file`.
fn preview_at(file: Option<&Path>, host: &str, port: u16) -> SshKnownHostsRemovalPreview {
    let Some(file) = file else {
        return SshKnownHostsRemovalPreview {
            file: None,
            keys: Vec::new(),
            wildcard_lines: Vec::new(),
            error: Some(NO_HOME.to_string()),
        };
    };
    let (keys, wildcard_lines, error) = match preview_known_host_removal(file, host, port) {
        Ok(preview) => (
            preview.keys.into_iter().map(Into::into).collect(),
            preview
                .wildcard_lines
                .into_iter()
                .map(|n| u32::try_from(n).unwrap_or(u32::MAX))
                .collect(),
            None,
        ),
        Err(e) => (Vec::new(), Vec::new(), Some(e.to_string())),
    };
    SshKnownHostsRemovalPreview {
        file: Some(display(file)),
        keys,
        wildcard_lines,
        error,
    }
}

/// [`ssh_known_hosts_remove`] for an injected `file`.
fn remove_at(
    file: Option<&Path>,
    host: &str,
    port: u16,
    fingerprints: &[String],
) -> SshKnownHostsRemoval {
    let Some(file) = file else {
        return SshKnownHostsRemoval::Failed {
            file: None,
            reason: NO_HOME.to_string(),
        };
    };
    match remove_known_host_keys(file, host, port, fingerprints) {
        Ok(done) => match done.backup {
            Some(backup) if !done.removed.is_empty() => {
                tracing::info!(
                    file = %file.display(),
                    host,
                    port,
                    removed = done.removed.len(),
                    "removed a stale host key from known_hosts after confirmation"
                );
                SshKnownHostsRemoval::Removed {
                    file: display(file),
                    backup: display(&backup),
                    removed: done.removed.into_iter().map(Into::into).collect(),
                }
            }
            _ => SshKnownHostsRemoval::NothingRemoved {
                file: display(file),
            },
        },
        Err(e) => {
            tracing::warn!(file = %file.display(), error = %e, "could not change known_hosts");
            SshKnownHostsRemoval::Failed {
                file: Some(display(file)),
                reason: e.to_string(),
            }
        }
    }
}

#[cfg(test)]
mod known_hosts_tests {
    //! Every test uses a temp file; nothing reads or writes the real `~/.ssh`.

    use std::path::PathBuf;

    use super::*;

    const OLD_KEY: &str =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGvPs1dLFaPzeD8R5jSSrKLm3WqqOHx4W3e7VGFqojXJ";
    const OLD_FP: &str = "SHA256:";

    fn temp_known_hosts(contents: &str) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("known_hosts");
        std::fs::write(&file, contents).unwrap();
        (dir, file)
    }

    #[test]
    fn preview_then_remove_names_the_file_and_the_backup() {
        let (_dir, file) = temp_known_hosts(&format!("server.example {OLD_KEY}\n"));
        let preview = preview_at(Some(&file), "server.example", 22);
        assert_eq!(preview.error, None);
        assert_eq!(preview.file, Some(display(&file)));
        assert_eq!(preview.keys.len(), 1);
        assert!(preview.keys[0].fingerprint.starts_with(OLD_FP));
        let fps = vec![preview.keys[0].fingerprint.clone()];
        match remove_at(Some(&file), "server.example", 22, &fps) {
            SshKnownHostsRemoval::Removed {
                backup, removed, ..
            } => {
                assert!(backup.ends_with("known_hosts.old"));
                assert_eq!(removed, preview.keys);
            }
            other => panic!("expected Removed, got {other:?}"),
        }
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "");
    }

    #[test]
    fn nothing_matching_writes_nothing() {
        let (_dir, file) = temp_known_hosts(&format!("other.example {OLD_KEY}\n"));
        let outcome = remove_at(Some(&file), "server.example", 22, &["SHA256:x".into()]);
        assert!(matches!(
            outcome,
            SshKnownHostsRemoval::NothingRemoved { .. }
        ));
    }

    #[test]
    fn no_home_directory_fails_honestly() {
        let outcome = remove_at(None, "server.example", 22, &[]);
        assert_eq!(
            outcome,
            SshKnownHostsRemoval::Failed {
                file: None,
                reason: NO_HOME.to_string()
            }
        );
        assert_eq!(preview_at(None, "h", 22).error.as_deref(), Some(NO_HOME));
    }

    #[cfg(unix)]
    #[test]
    fn an_unwritable_file_fails_with_its_reason() {
        use std::os::unix::fs::PermissionsExt;
        let (dir, file) = temp_known_hosts(&format!("server.example {OLD_KEY}\n"));
        let fps = vec![preview_at(Some(&file), "server.example", 22).keys[0]
            .fingerprint
            .clone()];
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o500)).unwrap();
        let writable = std::fs::write(dir.path().join("probe"), b"").is_ok();
        let outcome = remove_at(Some(&file), "server.example", 22, &fps);
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        if writable {
            return;
        }
        match outcome {
            SshKnownHostsRemoval::Failed { reason, .. } => {
                assert!(reason.contains("not changed"), "{reason}")
            }
            other => panic!("expected Failed, got {other:?}"),
        }
    }
}
