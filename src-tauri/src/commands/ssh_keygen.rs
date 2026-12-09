//! Tauri commands behind the connection editor's "Generate new key…" and
//! "Copy public key" buttons next to Key path (#6967). The work lives in
//! [`crate::utils::ssh_keygen`]; these wrappers resolve `~` and the home
//! directory and run the file work off the async runtime.
//!
//! Neither the passphrase nor the private key is ever logged.

use std::path::PathBuf;

use tracing::info;
use zeroize::Zeroizing;

use crate::utils::expand::expand_config_value;
use crate::utils::ssh_keygen::{self, GenerateSshKeyRequest, GeneratedSshKey, SshKeygenDefaults};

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
