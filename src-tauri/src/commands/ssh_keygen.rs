//! Tauri commands behind the connection editor's "Generate new key…" and
//! "Copy public key" buttons next to Key path (#6967). The work lives in
//! [`crate::utils::ssh_keygen`]; these wrappers resolve `~` and the home
//! directory and run the file work off the async runtime.
//!
//! "Install on server…" (#7076) sends the public key to a server over a
//! one-off password-authenticated connect.
//!
//! Neither the passphrase, the password nor the private key is ever logged.

use std::path::PathBuf;

use serde_json::Value;
use tauri::State;
use termihub_core::backends::ssh::install_key::install_public_key;
use termihub_core::backends::ssh::parse_ssh_settings;
use termihub_core::config::SshConfig;
use tracing::info;
use zeroize::Zeroizing;

use crate::connection::manager::ConnectionManager;
use crate::session::manager::SessionManager;
use crate::session::prompt_connection_name::with_prompt_connection_name;
use crate::session::ssh_keyboard_interactive::with_prompt_owner;
use crate::utils::errors::TerminalError;
use crate::utils::expand::expand_config_value;
use crate::utils::ssh_keygen::{
    self, GenerateSshKeyRequest, GeneratedSshKey, SshKeyInstallOutcome, SshKeygenDefaults,
};

/// Run blocking key-file work off the async runtime.
async fn blocking<T: Send + 'static>(
    what: &'static str,
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("{what} failed: {e}"))?
}

/// Defaults for the "Generate new key…" dialog: a free path in `~/.ssh`
/// (`id_ed25519_termihub`, or the next numbered name) and `user@host`.
#[tauri::command]
pub async fn ssh_keygen_defaults() -> Result<SshKeygenDefaults, String> {
    blocking("Key defaults", || {
        let home = dirs::home_dir().ok_or("Could not find the home directory.")?;
        let path = ssh_keygen::next_free_key_path(&home.join(".ssh"));
        Ok(SshKeygenDefaults {
            path: path.display().to_string(),
            comment: ssh_keygen::default_comment(),
        })
    })
    .await
}

/// Generate an Ed25519 keypair. Never overwrites an existing file.
#[tauri::command]
pub async fn generate_ssh_key(request: GenerateSshKeyRequest) -> Result<GeneratedSshKey, String> {
    blocking("Key generation", move || {
        let GenerateSshKeyRequest {
            path,
            passphrase,
            comment,
        } = request;
        let passphrase = passphrase.map(Zeroizing::new);
        let path = PathBuf::from(expand_config_value(path.trim()));
        let key = ssh_keygen::generate_ed25519_key(
            &path,
            passphrase.as_deref().map(String::as_str),
            comment.trim(),
        )?;
        info!(
            path = %key.private_key_path,
            encrypted = passphrase.as_deref().is_some_and(|p| !p.is_empty()),
            "Generated an Ed25519 SSH key"
        );
        Ok(key)
    })
    .await
}

/// The public key (`authorized_keys` line) for a private key path: its
/// `.pub` file, or derived from the key when that is missing and the key is
/// unencrypted.
#[tauri::command]
pub async fn read_ssh_public_key(path: String) -> Result<String, String> {
    blocking("Reading the public key", move || {
        ssh_keygen::public_key_for(&path)
    })
    .await
}

/// "Install on server…" (#7076): the in-app `ssh-copy-id`.
///
/// Connects once to the server the editor's `settings` name (host, port,
/// user, jump hosts, proxy) with **password** auth and `password`, then
/// appends the public key of `key_path` to `~/.ssh/authorized_keys` there.
/// Only the public key is read and sent; the password is used for this one
/// connect and never stored or logged. The unknown-host prompt applies as on
/// any connect and names `connection_name`. A `connect_id` makes the connect
/// abortable through `cancel_connecting`.
///
/// Connect and sign-in failures are typed [`TerminalError`]s (a rejected
/// password is `auth_failed`); what the install did is the returned outcome.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn ssh_install_public_key(
    mut settings: Value,
    key_path: String,
    password: String,
    connection_name: Option<String>,
    connect_id: Option<String>,
    manager: State<'_, SessionManager>,
    conn_manager: State<'_, ConnectionManager>,
) -> Result<SshKeyInstallOutcome, TerminalError> {
    let password = Zeroizing::new(password);
    let public_key = blocking("Reading the public key", move || {
        ssh_keygen::public_key_for(&key_path)
    })
    .await
    .map_err(TerminalError::ConnectionFailed)?;
    conn_manager
        .resolve_jump_host_refs(&mut settings, None)
        .map_err(|e| TerminalError::ConnectionFailed(e.to_string()))?;
    let config = install_config(&settings, &password);

    let scope = manager.connecting_scope(connect_id.as_deref());
    let outcome = with_prompt_owner(
        connect_id.as_deref(),
        with_prompt_connection_name(
            connection_name.as_deref(),
            install_public_key(&config, &public_key, scope.token.as_ref()),
        ),
    )
    .await
    .map_err(TerminalError::from_session_spawn)?;
    Ok(outcome.into())
}

/// The connect config for an install: the editor's settings with password
/// auth and the typed password, `${VAR}`s expanded.
fn install_config(settings: &Value, password: &str) -> SshConfig {
    let mut config = parse_ssh_settings(settings);
    config.auth_method = "password".to_string();
    config.password = Some(password.to_string());
    config.key_path = None;
    config.expand()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn install_config_signs_in_with_the_typed_password() {
        let settings = serde_json::json!({
            "host": "build.example.com",
            "port": 2222,
            "username": "ci",
            "authMethod": "key",
            "keyPath": "~/.ssh/id_ed25519_termihub",
            "proxyJump": [{"host": "bastion", "port": 22, "username": "ops", "authMethod": "agent"}],
        });
        let config = install_config(&settings, "s3cret");
        assert_eq!(config.host, "build.example.com");
        assert_eq!(config.port, 2222);
        assert_eq!(config.username, "ci");
        assert_eq!(config.auth_method, "password");
        assert_eq!(config.password.as_deref(), Some("s3cret"));
        assert_eq!(config.key_path, None);
        assert_eq!(config.proxy_jump.len(), 1);
    }
}
