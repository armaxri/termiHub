//! Tauri commands that show and forget a connection's saved secrets by name
//! only (#6965). See [`crate::credential::saved_secrets`]: nothing here reads
//! a secret's value, so opening the connection editor or Settings ▸ Passwords
//! never raises an OS keychain prompt.

use std::sync::Arc;

use tauri::{AppHandle, State};
use tracing::{debug, info};

use crate::commands::credential_vault::known_owners;
use crate::connection::manager::ConnectionManager;
use crate::credential::saved_secrets::{self, SavedSecretOwner, StoredConnectionSecrets};
use crate::credential::{CredentialManager, CredentialType};

/// Which of a connection's (or remote agent's) password and key passphrase
/// are saved — never their values — for the connection editor's
/// "saved · Clear" row. `source_file` scopes the lookup to an external
/// connection file (#3591).
///
/// Returns `null` when the store cannot list its keys (a locked master
/// password store): the editor then shows nothing rather than guessing.
#[tauri::command]
pub fn list_stored_connection_secrets(
    connection_id: String,
    source_file: Option<String>,
    manager: State<'_, Arc<CredentialManager>>,
    connection_manager: State<'_, ConnectionManager>,
) -> Result<Option<StoredConnectionSecrets>, String> {
    let owner = connection_manager
        .connection_credential_key(
            &connection_id,
            source_file.as_deref(),
            CredentialType::Password,
        )
        .connection_id;
    match saved_secrets::stored_connection_secrets(&**manager, &owner) {
        Ok(found) => Ok(Some(found)),
        Err(e) => {
            debug!(connection_id = %connection_id, error = %e, "Saved secret names unavailable");
            Ok(None)
        }
    }
}

/// Remove a connection's saved password and/or key passphrase: the editor's
/// Clear, applied on Save. A refused removal (locked store) is an error, so
/// the save stops instead of claiming the secret is gone.
#[tauri::command]
pub fn clear_connection_secrets(
    connection_id: String,
    source_file: Option<String>,
    password: bool,
    key_passphrase: bool,
    manager: State<'_, Arc<CredentialManager>>,
    connection_manager: State<'_, ConnectionManager>,
) -> Result<(), String> {
    let owner = connection_manager
        .connection_credential_key(
            &connection_id,
            source_file.as_deref(),
            CredentialType::Password,
        )
        .connection_id;
    info!(connection_id = %connection_id, password, key_passphrase, "Clearing saved connection secrets");
    saved_secrets::clear_connection_secrets(
        &**manager,
        &owner,
        StoredConnectionSecrets {
            password,
            key_passphrase,
        },
    )
    .map_err(|e| format!("{e:#}"))
}

/// Every connection, remote agent or server with a saved secret, for the
/// Settings ▸ Passwords list. Built from the store's key listing and the
/// saved connections' names; shared credentials are listed in their own
/// section and left out.
///
/// Returns `null` when the store cannot list its keys (locked).
#[tauri::command]
pub fn list_saved_secret_owners(
    app_handle: AppHandle,
    manager: State<'_, Arc<CredentialManager>>,
    connection_manager: State<'_, ConnectionManager>,
) -> Result<Option<Vec<SavedSecretOwner>>, String> {
    let names = known_owners(&connection_manager, &app_handle)?;
    match saved_secrets::saved_secret_owners(&**manager, &names) {
        Ok(owners) => Ok(Some(owners)),
        Err(e) => {
            debug!(error = %e, "Saved secret owners unavailable");
            Ok(None)
        }
    }
}

/// Forget every saved secret of one owner (an id from
/// [`list_saved_secret_owners`]). Returns how many secrets were removed.
#[tauri::command]
pub fn forget_saved_secrets(
    owner_id: String,
    manager: State<'_, Arc<CredentialManager>>,
) -> Result<u32, String> {
    info!(owner_id = %owner_id, "Forgetting saved secrets");
    saved_secrets::forget_saved_secrets(&**manager, &owner_id).map_err(|e| format!("{e:#}"))
}
