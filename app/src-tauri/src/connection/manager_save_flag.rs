//! One meaning for a connection's "Save credentials" flag (`savePassword`,
//! #6963): a stored per-connection password or key passphrase is used **if and
//! only if** the flag is on.
//!
//! Three pieces keep the flag and the store in step:
//!
//! - [`forget_unticked_secret`]: turning the flag off and saving removes the
//!   connection's stored password and key passphrase.
//! - [`ConnectionManager::mark_secret_saved`]: a secret saved from a connect
//!   prompt turns the flag on, so the next connect reads it.
//! - [`ConnectionManager::migrate_save_password_flags`]: a one-time migration
//!   for connections that already hold a stored secret without the flag (a
//!   prompt saved it before #6963), so nobody is suddenly asked again.
//!
//! Remote agents follow the same rule (#6977); their pieces live in
//! `manager_agent_save_flag.rs`.
//!
//! Shared named credentials (#3557) are never touched: they belong to every
//! connection that references them. Secrets are never logged.

use std::collections::HashSet;
use std::sync::atomic::Ordering;

use anyhow::{Context, Result};
use serde_json::Value;

use super::agent_save_flag::flag_agent_if_secret_stored;
use super::{read_external_store, ConnectionManager};
use crate::connection::config::SavedConnection;
use crate::connection::credential_scope::owner_id;
use crate::connection::tree::flatten_tree;
use crate::credential::named;
use crate::credential::{CredentialKey, CredentialStore, CredentialStoreStatus, CredentialType};

/// The settings key of the "Save credentials" flag.
const SAVE_PASSWORD_KEY: &str = "savePassword";

/// The remote-desktop types' legacy name for the flag (#3818).
const LEGACY_SAVE_TO_STORE_KEY: &str = "saveToStore";

/// The secrets a connect prompt asks for, and the flag governs.
const PROMPTED_SECRETS: [CredentialType; 2] =
    [CredentialType::Password, CredentialType::KeyPassphrase];

/// Whether `settings` have "Save credentials" on (the legacy `saveToStore`
/// counts too, as [`termihub_core::connection::normalize_save_password`]
/// merges it).
pub(crate) fn saves_secret(settings: &Value) -> bool {
    let on = |key: &str| settings.get(key).and_then(Value::as_bool) == Some(true);
    on(SAVE_PASSWORD_KEY) || on(LEGACY_SAVE_TO_STORE_KEY)
}

/// Whether `settings` turn "Save credentials" off **explicitly** — the
/// editor's unticked box sends `savePassword: false`. A copy that merely lacks
/// the key (a partial update) is not an untick and never deletes a secret.
fn unticks(settings: &Value) -> bool {
    settings.get(SAVE_PASSWORD_KEY).and_then(Value::as_bool) == Some(false)
        && !saves_secret(settings)
}

/// Turn "Save credentials" on in `settings` (normalizing the legacy key).
/// Returns `false` when the settings are not an object.
fn set_saves_secret(settings: &mut Value) -> bool {
    termihub_core::connection::normalize_save_password(settings);
    match settings.as_object_mut() {
        Some(map) => {
            map.insert(SAVE_PASSWORD_KEY.to_string(), Value::Bool(true));
            true
        }
        None => false,
    }
}

/// Remove the stored password and key passphrase of a connection whose
/// "Save credentials" flag is being turned off: `previous` (as stored) had it
/// on, `next` (being saved) sets it to `false`. Secrets are stored under the previous
/// id in `file_scope` (`None` = main store).
///
/// Returns whether anything was removed. A connection that uses a shared named
/// credential keeps its per-connection entries untouched. A failed removal
/// (e.g. a locked master-password store) is returned as an error, so the save
/// fails and the flag stays on rather than hiding a secret that is still
/// stored.
pub(crate) fn forget_unticked_secret(
    previous: Option<&SavedConnection>,
    next: &SavedConnection,
    file_scope: Option<&str>,
    store: &dyn CredentialStore,
) -> Result<bool> {
    let Some(previous) = previous else {
        return Ok(false);
    };
    if !saves_secret(&previous.config.settings) || !unticks(&next.config.settings) {
        return Ok(false);
    }
    if named::settings_ref(&next.config.settings).is_some() {
        return Ok(false);
    }
    let owner = owner_id(&previous.id, file_scope);
    for credential_type in PROMPTED_SECRETS {
        store
            .remove(&CredentialKey::new(&owner, credential_type))
            .context(
                "Could not remove the saved password — unlock the credential store and save again",
            )?;
    }
    tracing::info!(
        connection_id = %previous.id,
        "Save credentials turned off: removed the saved password / passphrase"
    );
    Ok(true)
}

/// Give `connection` the "Save credentials" flag when the store holds one of
/// its prompted secrets under `owner` but the flag is off. Returns whether it
/// changed.
fn flag_if_secret_stored(
    connection: &mut SavedConnection,
    file_scope: Option<&str>,
    stored: &HashSet<String>,
) -> bool {
    let settings = &connection.config.settings;
    if saves_secret(settings) || named::settings_ref(settings).is_some() {
        return false;
    }
    let owner = owner_id(&connection.id, file_scope);
    let has_secret = PROMPTED_SECRETS
        .iter()
        .any(|t| stored.contains(&CredentialKey::new(&owner, t.clone()).to_string()));
    has_secret && set_saves_secret(&mut connection.config.settings)
}

impl ConnectionManager {
    /// Turn "Save credentials" on for saved connection `connection_id` (in
    /// `source_file`, `None` = main store) after a connect prompt saved its
    /// password or passphrase (#6963), so the next connect reads it.
    ///
    /// A main-store id that names a remote agent turns that agent's flag on
    /// instead (#6977): agents store their secrets under their own id.
    ///
    /// Returns whether the connection or agent changed. An id that is neither
    /// (a synthesized jump-host tab) and one that already has the flag or
    /// uses a shared credential are left as they are.
    pub fn mark_secret_saved(
        &self,
        connection_id: &str,
        source_file: Option<&str>,
    ) -> Result<bool> {
        let Ok(mut connection) = self.read_connection(connection_id, source_file) else {
            if source_file.is_none() {
                return self.mark_agent_secret_saved(connection_id);
            }
            return Ok(false);
        };
        let settings = &connection.config.settings;
        if saves_secret(settings) || named::settings_ref(settings).is_some() {
            return Ok(false);
        }
        if !set_saves_secret(&mut connection.config.settings) {
            return Ok(false);
        }
        match source_file {
            None => self.save_connection(connection)?,
            Some(path) => self.save_external_connection(connection, path, None)?,
        };
        Ok(true)
    }

    /// One-time migration (#6963): every connection whose password or key
    /// passphrase is stored while its "Save credentials" flag is off gets the
    /// flag — before #6963 a prompt saved the secret without it, and password
    /// auth used it anyway. Main store, its remote agents (#6977) and every
    /// configured external file.
    ///
    /// Needs a readable store: a locked one changes nothing and the migration
    /// runs on a later call (the unlock). Returns whether a connection changed.
    pub fn migrate_save_password_flags(&self) -> bool {
        if self.save_flags_migrated.load(Ordering::SeqCst)
            || self.credential_store.status() != CredentialStoreStatus::Unlocked
        {
            return false;
        }
        let stored: HashSet<String> = match self.credential_store.list_keys() {
            Ok(keys) => keys.iter().map(ToString::to_string).collect(),
            Err(e) => {
                tracing::warn!(error = %e, "Could not list stored credentials; will retry");
                return false;
            }
        };
        let mut changed = false;
        {
            let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
            self.sync_from_disk(&mut store);
            let mut migrated = store.connections.clone();
            let mut migrated_agents = store.agents.clone();
            let mut touched = 0usize;
            for connection in migrated.iter_mut() {
                if flag_if_secret_stored(connection, None, &stored) {
                    touched += 1;
                }
            }
            for agent in migrated_agents.iter_mut() {
                if flag_agent_if_secret_stored(agent, &stored) {
                    touched += 1;
                }
            }
            if touched > 0 {
                let previous = std::mem::replace(&mut store.connections, migrated);
                let previous_agents = std::mem::replace(&mut store.agents, migrated_agents);
                if let Err(e) = self.storage.save_flat(&store) {
                    store.connections = previous;
                    store.agents = previous_agents;
                    tracing::warn!(error = %e, "Could not set the Save flag of connections with a saved password; will retry");
                    return false;
                }
                tracing::info!(
                    count = touched,
                    "Turned on Save credentials for connections and agents with a saved password"
                );
                changed = true;
            }
        }
        for path in self.configured_external_paths() {
            if !std::path::Path::new(&path).exists() {
                continue;
            }
            let scope = self.external_scope(&path);
            let ext = match read_external_store(&path) {
                Ok(ext) => ext,
                Err(e) => {
                    tracing::warn!(file = %path, error = %e, "Could not read external file to set Save flags");
                    continue;
                }
            };
            let (connections, _) = flatten_tree(&ext.children, None);
            for mut connection in connections {
                if !flag_if_secret_stored(&mut connection, Some(&scope), &stored) {
                    continue;
                }
                match self.save_external_connection(connection, &path, None) {
                    Ok(_) => changed = true,
                    Err(e) => tracing::warn!(
                        file = %path,
                        error = %e,
                        "Could not set the Save flag of an external connection with a saved password"
                    ),
                }
            }
        }
        self.save_flags_migrated.store(true, Ordering::SeqCst);
        changed
    }
}
