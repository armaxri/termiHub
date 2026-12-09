//! "Install on server…" (#7076): the in-app `ssh-copy-id`.
//!
//! Connects once with the given [`SshConfig`] (the caller decides the auth;
//! the editor uses password auth), then runs one POSIX `sh` script over an exec
//! channel that appends a **public** key line to `~/.ssh/authorized_keys`:
//!
//! - `~/.ssh` is created `0700` and `authorized_keys` `0600` when missing
//!   (`umask 077`); existing modes are left alone, like `ssh-copy-id`.
//! - A line that already carries the same key type and key data (with any
//!   options or comment) counts as installed, so the key is never added twice.
//! - A file that does not end in a newline gets one first, so the key never
//!   joins the last line.
//!
//! The key travels on the command's standard input, never on its command
//! line, and only the public half is ever sent. Neither the key nor the
//! password is logged. A Win32-OpenSSH host has no POSIX shell for the script,
//! so it is reported as [`KeyInstallOutcome::NoPosixShell`] without running
//! anything.

use std::time::Duration;

use russh::keys::PublicKey;
use serde::Serialize;
use tokio_util::sync::CancellationToken;
use tracing::info;

use crate::config::SshConfig;
use crate::errors::SessionError;

use super::exec::{ssh_exec_with_stdin_timeout, SshExecOutput};
use super::jump_host::connect_target_with_liveness;
use super::remote_shell::is_win32_openssh;

/// How long the install script may run before it is abandoned.
const INSTALL_TIMEOUT: Duration = Duration::from_secs(30);

/// Printed by [`INSTALL_SCRIPT`] after it appended the key.
pub const INSTALLED_MARKER: &str = "termihub-key-install:installed";

/// Printed by [`INSTALL_SCRIPT`] when the key was already there.
pub const PRESENT_MARKER: &str = "termihub-key-install:present";

/// The remote script. It reads three lines from standard input: the key type,
/// the base64 key data, and the full `authorized_keys` line to append. Exit
/// codes 90-94 name the step that failed (see [`classify_install_output`]).
pub const INSTALL_SCRIPT: &str = r#"umask 077
IFS= read -r t || exit 90
IFS= read -r b || exit 90
IFS= read -r line || exit 90
cd || exit 91
if [ ! -d .ssh ]; then mkdir .ssh || exit 92; chmod 700 .ssh; fi
f=.ssh/authorized_keys
if [ ! -f "$f" ]; then : > "$f" || exit 93; chmod 600 "$f"; fi
if awk -v t="$t" -v b="$b" '{for (i = 1; i < NF; i++) if ($i == t && $(i + 1) == b) {found = 1; exit}} END {exit !found}' "$f"; then
  echo termihub-key-install:present
  exit 0
fi
if [ -s "$f" ] && [ -n "$(tail -c 1 "$f")" ]; then echo >> "$f" || exit 94; fi
printf '%s\n' "$line" >> "$f" || exit 94
if command -v restorecon >/dev/null 2>&1; then restorecon -F .ssh "$f" >/dev/null 2>&1; fi
echo termihub-key-install:installed
"#;

/// What installing the key did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum KeyInstallOutcome {
    /// The key was appended to `~/.ssh/authorized_keys`.
    Installed,
    /// The same key was already in `~/.ssh/authorized_keys`; nothing changed.
    AlreadyInstalled,
    /// The server runs Win32-OpenSSH (or another host without a POSIX shell),
    /// so the script cannot run there.
    NoPosixShell,
    /// The script ran but failed; `reason` says at which step and why.
    Failed {
        /// A one-line, user-facing reason.
        reason: String,
    },
}

/// A validated public key, split into what the script needs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthorizedKeyLine {
    /// The key type, e.g. `ssh-ed25519`.
    pub key_type: String,
    /// The base64 key data.
    pub key_data: String,
    /// The full line to append: type, data and the comment, if any.
    pub line: String,
}

/// Validate a public key in OpenSSH (`authorized_keys`) format and split it.
///
/// Rejects anything that is not exactly one parseable public key line, so a
/// private key, a multi-line value or an options-prefixed line never reaches
/// the server.
pub fn parse_public_key_line(text: &str) -> Result<AuthorizedKeyLine, String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("The public key is empty.".to_string());
    }
    if text.contains(['\n', '\r']) {
        return Err("The public key must be a single line.".to_string());
    }
    if text.contains("PRIVATE KEY") {
        return Err("That is a private key; only a public key can be installed.".to_string());
    }
    PublicKey::from_openssh(text).map_err(|e| format!("This is not an OpenSSH public key: {e}"))?;
    let mut parts = text.split_whitespace();
    let key_type = parts.next().unwrap_or_default().to_string();
    let key_data = parts.next().unwrap_or_default().to_string();
    let comment = parts.collect::<Vec<_>>().join(" ");
    if comment.chars().any(char::is_control) {
        return Err("The public key's comment contains control characters.".to_string());
    }
    let line = if comment.is_empty() {
        format!("{key_type} {key_data}")
    } else {
        format!("{key_type} {key_data} {comment}")
    };
    Ok(AuthorizedKeyLine {
        key_type,
        key_data,
        line,
    })
}

/// The standard input [`INSTALL_SCRIPT`] reads for `key`.
pub fn install_stdin(key: &AuthorizedKeyLine) -> String {
    format!("{}\n{}\n{}\n", key.key_type, key.key_data, key.line)
}

/// The first non-empty line of `text`, for a one-line reason.
fn first_line(text: &str) -> Option<&str> {
    text.lines().map(str::trim).find(|l| !l.is_empty())
}

/// Decide what the install script's output means.
pub fn classify_install_output(output: &SshExecOutput) -> KeyInstallOutcome {
    if output.stdout.contains(INSTALLED_MARKER) {
        return KeyInstallOutcome::Installed;
    }
    if output.stdout.contains(PRESENT_MARKER) {
        return KeyInstallOutcome::AlreadyInstalled;
    }
    let stderr = first_line(&output.stderr);
    // cmd.exe / PowerShell as the login shell: the script is not understood.
    if stderr.is_some_and(|l| {
        l.contains("is not recognized") || l.contains("The syntax of the command is incorrect")
    }) {
        return KeyInstallOutcome::NoPosixShell;
    }
    let step = match output.exit_status {
        90 => "The key could not be passed to the server.",
        91 => "The remote home directory could not be opened.",
        92 => "~/.ssh could not be created on the server.",
        93 => "~/.ssh/authorized_keys could not be created on the server.",
        94 => "~/.ssh/authorized_keys could not be written on the server.",
        127 => "The server has no shell that can run the install.",
        _ => "The server did not install the key.",
    };
    let reason = match (stderr, &output.terminated_by_signal) {
        (Some(detail), _) => format!("{step} {detail}"),
        (None, Some(signal)) => format!("{step} The command was stopped (signal {signal})."),
        (None, None) if output.exit_status != 0 => {
            format!("{step} (exit status {})", output.exit_status)
        }
        (None, None) => step.to_string(),
    };
    KeyInstallOutcome::Failed { reason }
}

/// Install `public_key` in `~/.ssh/authorized_keys` on the server `config`
/// names, connecting once (jump hosts included) and disconnecting after.
///
/// Connect and auth failures come back as the usual [`SessionError`]s (so a
/// rejected password reads as [`SessionError::AuthFailed`]); what the script
/// did comes back as a [`KeyInstallOutcome`].
pub async fn install_public_key(
    config: &SshConfig,
    public_key: &str,
    cancel: Option<&CancellationToken>,
) -> Result<KeyInstallOutcome, SessionError> {
    let key = parse_public_key_line(public_key).map_err(SessionError::InvalidConfig)?;
    crate::session::ssh::validate_ssh_config(config)?;
    info!(
        host = %config.host,
        port = config.port,
        user = %config.username,
        key_type = %key.key_type,
        "Installing a public key on the server"
    );
    let (session, _registry, _gateway, liveness) =
        connect_target_with_liveness(config, cancel).await?;
    if liveness.server_id().is_some_and(is_win32_openssh) {
        let _ = session
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;
        return Ok(KeyInstallOutcome::NoPosixShell);
    }
    let result = ssh_exec_with_stdin_timeout(
        &session,
        INSTALL_SCRIPT,
        &install_stdin(&key),
        INSTALL_TIMEOUT,
    )
    .await;
    let _ = session
        .disconnect(russh::Disconnect::ByApplication, "", "en")
        .await;
    let outcome = match result {
        Ok(output) => classify_install_output(&output),
        Err(e) => KeyInstallOutcome::Failed {
            reason: format!("The install command could not run: {e}"),
        },
    };
    info!(outcome = ?std::mem::discriminant(&outcome), "Public key install finished");
    Ok(outcome)
}

#[cfg(test)]
#[path = "install_key_tests.rs"]
mod tests;
