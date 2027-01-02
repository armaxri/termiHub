//! Tauri commands for interactive SSH host-key trust (#1959).
//!
//! The SSH handshake blocks on an untrusted host key and emits a
//! `ssh-host-key-prompt` event; the frontend dialog replies through
//! [`ssh_host_key_decision`], unblocking the connect. [`ssh_trust_list`] /
//! [`ssh_trust_forget`] / [`ssh_trust_restore`] back the trust-management
//! settings UI, mirroring the RDP trust commands.
//!
//! [`ssh_keyboard_interactive_respond`] answers the sibling
//! `ssh-keyboard-interactive-prompt` (OTP / 2FA, #3371) the same way.
//!
//! [`ssh_known_hosts_replace_preview`] / [`ssh_known_hosts_replace`] let the
//! changed-key prompt replace a stale key in the user's `known_hosts` with the
//! presented one after a confirmation (#7819, #8252).

use std::path::Path;
use std::sync::Arc;

use tauri::State;
use termihub_core::backends::ssh::host_key::{
    preview_known_host_replacement, replace_known_host_keys, user_known_hosts_file, RecordedHostKey,
};

use crate::session::ssh_host_key_verifier::{PromptedHostKey, SshHostKeyVerifier};
use crate::session::ssh_keyboard_interactive::SshKeyboardInteractivePrompter;
use crate::session::ssh_trust_store::TrustedKey;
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

/// One trusted host key with its details (#6968). Also what
/// [`ssh_trust_restore`] takes back (#10126).
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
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

/// Forget remembered SSH host-key trust. With `fingerprint` set, forgets just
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

/// Put forgotten host keys back for `host`, with their key type and original
/// trusted-on date (#10126): the Undo of a forget on Settings ▸ Trusted hosts.
/// Keys already trusted are left as they are. Returns whether anything was
/// added.
#[tauri::command]
pub async fn ssh_trust_restore(
    host: String,
    keys: Vec<SshTrustedKey>,
    verifier: State<'_, Arc<SshHostKeyVerifier>>,
) -> Result<bool, TerminalError> {
    let keys: Vec<TrustedKey> = keys
        .into_iter()
        .map(|k| TrustedKey {
            fingerprint: k.fingerprint,
            key_type: k.key_type,
            added_at: k.added_at,
        })
        .collect();
    Ok(verifier.trust_store().restore_keys(&host, &keys))
}

/// A host key recorded in known_hosts, as the replace confirmation shows it
/// (#7819, #8252).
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

/// What replacing a host's key in the user's known_hosts would change
/// (#8252), for the confirmation shown before anything is written.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct SshKnownHostsReplacePreview {
    /// The file that would change; `null` when the home directory is unknown.
    pub file: Option<String>,
    /// The keys recorded for the host that the new key would replace.
    pub keys: Vec<SshKnownHostKey>,
    /// Lines that cover the host only through a wildcard pattern; termiHub
    /// never changes them.
    pub wildcard_lines: Vec<u32>,
    /// `@revoked` lines that cover the host; while there is one, termiHub
    /// replaces nothing.
    pub revoked_lines: Vec<u32>,
    /// Why the file could not be read, in words for the user.
    pub error: Option<String>,
}

/// The outcome of replacing a host's key in the user's known_hosts (#8252).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "outcome", rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub enum SshKnownHostsReplacement {
    /// The old keys now read as the new key; the file before the change is
    /// in `backup`.
    Replaced {
        file: String,
        backup: String,
        replaced: Vec<SshKnownHostKey>,
    },
    /// No confirmed key is recorded for the host any more; nothing was
    /// written.
    NothingReplaced { file: String },
    /// The file could not be changed and is as it was; `reason` says why.
    Failed {
        file: Option<String>,
        reason: String,
    },
}

/// Preview replacing the key of `host:port` in the user's known_hosts
/// (#8252).
#[tauri::command]
pub async fn ssh_known_hosts_replace_preview(
    host: String,
    port: u16,
) -> Result<SshKnownHostsReplacePreview, TerminalError> {
    Ok(preview_at(user_known_hosts_file().as_deref(), &host, port))
}

/// Replace the keys with the confirmed `fingerprints` recorded for the host of
/// the pending prompt `prompt_id` in the user's known_hosts by the key that
/// prompt asks about, after the user confirmed it (#8252). The key comes from
/// the prompt, never from the caller. A backup is written first; on failure
/// the file is unchanged.
#[tauri::command]
pub async fn ssh_known_hosts_replace(
    prompt_id: String,
    fingerprints: Vec<String>,
    verifier: State<'_, Arc<SshHostKeyVerifier>>,
) -> Result<SshKnownHostsReplacement, TerminalError> {
    let file = user_known_hosts_file();
    let Some(key) = verifier.prompted_key(&prompt_id) else {
        return Ok(SshKnownHostsReplacement::Failed {
            file: file.as_deref().map(display),
            reason: PROMPT_GONE.to_string(),
        });
    };
    Ok(replace_at(file.as_deref(), &key, &fingerprints))
}

/// The reason given when there is no home directory to find known_hosts in.
const NO_HOME: &str =
    "termiHub could not find your home directory, so it cannot change known_hosts.";

/// The reason given when the prompt was answered or its connect ended.
const PROMPT_GONE: &str =
    "The connection attempt behind this prompt has ended, so termiHub did not change known_hosts.";

fn display(path: &Path) -> String {
    path.display().to_string()
}

fn line_numbers(lines: Vec<usize>) -> Vec<u32> {
    lines
        .into_iter()
        .map(|n| u32::try_from(n).unwrap_or(u32::MAX))
        .collect()
}

/// [`ssh_known_hosts_replace_preview`] for an injected `file`.
fn preview_at(file: Option<&Path>, host: &str, port: u16) -> SshKnownHostsReplacePreview {
    let Some(file) = file else {
        return SshKnownHostsReplacePreview {
            file: None,
            keys: Vec::new(),
            wildcard_lines: Vec::new(),
            revoked_lines: Vec::new(),
            error: Some(NO_HOME.to_string()),
        };
    };
    let mut out = SshKnownHostsReplacePreview {
        file: Some(display(file)),
        keys: Vec::new(),
        wildcard_lines: Vec::new(),
        revoked_lines: Vec::new(),
        error: None,
    };
    match preview_known_host_replacement(file, host, port) {
        Ok(preview) => {
            out.keys = preview.keys.into_iter().map(Into::into).collect();
            out.wildcard_lines = line_numbers(preview.wildcard_lines);
            out.revoked_lines = line_numbers(preview.revoked_lines);
        }
        Err(e) => out.error = Some(e.to_string()),
    }
    out
}

/// [`ssh_known_hosts_replace`] for an injected `file` and prompted `key`.
fn replace_at(
    file: Option<&Path>,
    key: &PromptedHostKey,
    fingerprints: &[String],
) -> SshKnownHostsReplacement {
    let Some(file) = file else {
        return SshKnownHostsReplacement::Failed {
            file: None,
            reason: NO_HOME.to_string(),
        };
    };
    match replace_known_host_keys(file, &key.host, key.port, fingerprints, &key.public_key) {
        Ok(done) => match done.backup {
            Some(backup) if !done.replaced.is_empty() => {
                tracing::info!(
                    file = %file.display(),
                    host = %key.host,
                    port = key.port,
                    replaced = done.replaced.len(),
                    "replaced a stale host key in known_hosts after confirmation"
                );
                SshKnownHostsReplacement::Replaced {
                    file: display(file),
                    backup: display(&backup),
                    replaced: done.replaced.into_iter().map(Into::into).collect(),
                }
            }
            _ => SshKnownHostsReplacement::NothingReplaced {
                file: display(file),
            },
        },
        Err(e) => {
            tracing::warn!(file = %file.display(), error = %e, "could not change known_hosts");
            SshKnownHostsReplacement::Failed {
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
    const NEW_KEY: &str =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAICiH/XInTaWEkjc02WF1n/O5ypuoc/j8XMLlY9CRkplT";

    fn temp_known_hosts(contents: &str) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("known_hosts");
        std::fs::write(&file, contents).unwrap();
        (dir, file)
    }

    fn prompted(host: &str) -> PromptedHostKey {
        PromptedHostKey {
            host: host.to_string(),
            port: 22,
            public_key: NEW_KEY.to_string(),
        }
    }

    #[test]
    fn preview_then_replace_names_the_file_and_the_backup() {
        let (_dir, file) = temp_known_hosts(&format!("server.example {OLD_KEY}\n"));
        let preview = preview_at(Some(&file), "server.example", 22);
        assert_eq!(preview.error, None);
        assert_eq!(preview.file, Some(display(&file)));
        assert_eq!(preview.keys.len(), 1);
        assert!(preview.revoked_lines.is_empty());
        let fps = vec![preview.keys[0].fingerprint.clone()];
        match replace_at(Some(&file), &prompted("server.example"), &fps) {
            SshKnownHostsReplacement::Replaced {
                backup, replaced, ..
            } => {
                assert!(backup.ends_with("known_hosts.old"));
                assert_eq!(replaced, preview.keys);
            }
            other => panic!("expected Replaced, got {other:?}"),
        }
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            format!("server.example {NEW_KEY}\n")
        );
    }

    #[test]
    fn nothing_matching_writes_nothing() {
        let (_dir, file) = temp_known_hosts(&format!("other.example {OLD_KEY}\n"));
        let outcome = replace_at(
            Some(&file),
            &prompted("server.example"),
            &["SHA256:x".into()],
        );
        assert!(matches!(
            outcome,
            SshKnownHostsReplacement::NothingReplaced { .. }
        ));
    }

    #[test]
    fn a_revoked_line_previews_and_fails_with_its_reason() {
        let (_dir, file) = temp_known_hosts(&format!(
            "server.example {OLD_KEY}\n@revoked server.example {NEW_KEY}\n"
        ));
        let preview = preview_at(Some(&file), "server.example", 22);
        assert_eq!(preview.revoked_lines, vec![2]);
        let fps = vec![preview.keys[0].fingerprint.clone()];
        match replace_at(Some(&file), &prompted("server.example"), &fps) {
            SshKnownHostsReplacement::Failed { reason, .. } => {
                assert!(reason.contains("revoked (line 2)"), "{reason}")
            }
            other => panic!("expected Failed, got {other:?}"),
        }
    }

    #[test]
    fn no_home_directory_fails_honestly() {
        let outcome = replace_at(None, &prompted("server.example"), &[]);
        assert_eq!(
            outcome,
            SshKnownHostsReplacement::Failed {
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
        let outcome = replace_at(Some(&file), &prompted("server.example"), &fps);
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        if writable {
            return;
        }
        match outcome {
            SshKnownHostsReplacement::Failed { reason, .. } => {
                assert!(reason.contains("not changed"), "{reason}")
            }
            other => panic!("expected Failed, got {other:?}"),
        }
    }
}
