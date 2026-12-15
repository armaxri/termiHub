//! "Save credentials" for remote agents (#6977) means what it means for saved
//! connections (#6963): an agent's stored password or key passphrase is used
//! **if and only if** its `savePassword` flag is on.
//!
//! - [`forget_unticked_agent_secret`]: turning the flag off and saving removes
//!   the agent's stored password and key passphrase.
//! - [`ConnectionManager::mark_agent_secret_saved`]: a secret saved from the
//!   agent connect prompt turns the flag on, so the next connect reads it.
//! - [`flag_agent_if_secret_stored`]: the one-time migration step for agents
//!   that already hold a stored secret without the flag (before #6977 a
//!   prompt saved it without the flag, and password auth read it anyway).
//!
//! Agents keep their secrets in the main store under their own id. A shared
//! named credential (#3557) is never touched. Secrets are never logged.

use std::collections::HashSet;

use anyhow::{Context, Result};

use super::ConnectionManager;
use crate::connection::config::SavedRemoteAgent;
use crate::credential::named;
use crate::credential::{CredentialKey, CredentialStore, CredentialType};

/// The secrets an agent connect asks for, and the flag governs.
const PROMPTED_SECRETS: [CredentialType; 2] =
    [CredentialType::Password, CredentialType::KeyPassphrase];

/// Remove the stored password and key passphrase of an agent whose "Save
/// credentials" flag is being turned off: `previous` (as stored) had it on,
/// `next` (being saved) sets it to an explicit `false`. A copy that merely
/// lacks the flag is no untick and removes nothing.
///
/// Returns whether anything was removed. An agent that uses a shared named
/// credential keeps its entries. A failed removal (e.g. a locked
/// master-password store) is an error, so the save fails and the flag stays
/// on rather than hiding a secret that is still stored.
pub(crate) fn forget_unticked_agent_secret(
    previous: Option<&SavedRemoteAgent>,
    next: &SavedRemoteAgent,
    store: &dyn CredentialStore,
) -> Result<bool> {
    let Some(previous) = previous else {
        return Ok(false);
    };
    if previous.config.save_password != Some(true) || next.config.save_password != Some(false) {
        return Ok(false);
    }
    if named::agent_ref(next).is_some() {
        return Ok(false);
    }
    for credential_type in PROMPTED_SECRETS {
        store
            .remove(&CredentialKey::new(&previous.id, credential_type))
            .context(
                "Could not remove the saved password — unlock the credential store and save again",
            )?;
    }
    tracing::info!(
        agent_id = %previous.id,
        "Save credentials turned off: removed the agent's saved password / passphrase"
    );
    Ok(true)
}

/// Give `agent` the "Save credentials" flag when `stored` (the store's keys)
/// holds its password or passphrase but the flag is off. Returns whether it
/// changed.
pub(crate) fn flag_agent_if_secret_stored(
    agent: &mut SavedRemoteAgent,
    stored: &HashSet<String>,
) -> bool {
    if agent.config.save_password == Some(true) || named::agent_ref(agent).is_some() {
        return false;
    }
    let has_secret = PROMPTED_SECRETS
        .iter()
        .any(|t| stored.contains(&CredentialKey::new(&agent.id, t.clone()).to_string()));
    if has_secret {
        agent.config.save_password = Some(true);
    }
    has_secret
}

impl ConnectionManager {
    /// Turn "Save credentials" on for remote agent `agent_id` after its
    /// connect prompt saved the password or passphrase (#6977), so the next
    /// connect reads it.
    ///
    /// Returns whether the agent changed. An unknown id, an agent that already
    /// has the flag and one that uses a shared credential are left alone.
    pub fn mark_agent_secret_saved(&self, agent_id: &str) -> Result<bool> {
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        self.sync_from_disk(&mut store);
        let Some(agent) = store.agents.iter_mut().find(|a| a.id == agent_id) else {
            return Ok(false);
        };
        if agent.config.save_password == Some(true) || named::agent_ref(agent).is_some() {
            return Ok(false);
        }
        agent.config.save_password = Some(true);
        if let Err(e) = self.storage.save_flat(&store) {
            // Keep memory in step with the disk the next read syncs from.
            self.sync_from_disk(&mut store);
            return Err(e).context("Failed to persist the agent's Save credentials flag");
        }
        Ok(true)
    }
}
