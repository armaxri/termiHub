//! Duplicating a saved connection (#6841): the copy lands directly after its
//! original and takes the original's stored secrets along.
//!
//! Secrets are keyed by the connection's id (scoped by its file, #3591), so a
//! copy under a new id would otherwise prompt for the password the original
//! saved. They are copied from store to store here, in the backend, so no
//! secret ever crosses IPC or touches disk outside the credential store.

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

use super::ConnectionManager;
use crate::connection::config::SavedConnection;
use crate::connection::credential_migration::may_have_credentials;
use crate::credential::{CredentialKey, CredentialStoreStatus, CredentialType};

/// What happened to the original's stored secrets when it was duplicated.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DuplicateSecrets {
    /// The original's stored secrets now belong to the copy too.
    Copied,
    /// The original has no stored secrets, so there was nothing to copy.
    None,
    /// The original may have stored secrets, but they could not be read or
    /// written (e.g. the credential store is locked): the copy has none.
    NotCopied,
}

/// The result of [`ConnectionManager::duplicate_connection`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicatedConnection {
    /// The id the copy was saved under (recomputed from folder + name).
    pub id: String,
    /// Whether the original's stored secrets were copied.
    pub secrets: DuplicateSecrets,
}

impl ConnectionManager {
    /// Save `copy` — a duplicate of connection `original_id` in
    /// `original_source` (`None` = main store) — and copy the original's
    /// stored secrets to it.
    ///
    /// A copy in the original's file and folder is placed directly after the
    /// original; a copy pasted into another folder goes to that folder's end.
    /// A failure to copy secrets does not fail the duplicate: it is reported
    /// as [`DuplicateSecrets::NotCopied`].
    pub fn duplicate_connection(
        &self,
        copy: SavedConnection,
        original_id: &str,
        original_source: Option<&str>,
    ) -> Result<DuplicatedConnection> {
        let original = self
            .read_connection(original_id, original_source)
            .context("The connection to duplicate no longer exists")?;
        let target_source = copy.source_file.clone();
        let same_place =
            target_source.as_deref() == original_source && copy.folder_id == original.folder_id;
        let after = same_place.then_some(original_id);
        let id = match target_source.as_deref() {
            None => self.save_connection_after(copy, after)?,
            Some(path) => self.save_external_connection(copy, path, after)?,
        };
        let secrets =
            self.copy_connection_secrets(&original, original_source, &id, target_source.as_deref());
        Ok(DuplicatedConnection { id, secrets })
    }

    /// Copy every stored secret of `original` (in `original_source`) to the
    /// connection `new_id` in `target_source`, in one batch.
    fn copy_connection_secrets(
        &self,
        original: &SavedConnection,
        original_source: Option<&str>,
        new_id: &str,
        target_source: Option<&str>,
    ) -> DuplicateSecrets {
        if !may_have_credentials(original) {
            return DuplicateSecrets::None;
        }
        if self.credential_store.status() != CredentialStoreStatus::Unlocked {
            return DuplicateSecrets::NotCopied;
        }
        let mut writes: Vec<(CredentialKey, String)> = Vec::new();
        for cred_type in CredentialType::ALL {
            let from =
                self.connection_credential_key(&original.id, original_source, cred_type.clone());
            match self.credential_store.get(&from) {
                Ok(Some(value)) => {
                    let to = self.connection_credential_key(new_id, target_source, cred_type);
                    writes.push((to, value));
                }
                Ok(None) => {}
                Err(e) => {
                    tracing::warn!(key = %from, error = %e, "Could not read a secret to copy to a duplicate");
                    zeroize_values(&mut writes);
                    return DuplicateSecrets::NotCopied;
                }
            }
        }
        if writes.is_empty() {
            return DuplicateSecrets::None;
        }
        let written = self.credential_store.set_many(&writes);
        zeroize_values(&mut writes);
        match written {
            Ok(()) => DuplicateSecrets::Copied,
            Err(e) => {
                tracing::warn!(error = %e, "Could not copy secrets to a duplicated connection");
                DuplicateSecrets::NotCopied
            }
        }
    }
}

fn zeroize_values(entries: &mut [(CredentialKey, String)]) {
    for (_, value) in entries.iter_mut() {
        zeroize::Zeroize::zeroize(value);
    }
}

#[cfg(test)]
#[path = "manager_duplicate_tests.rs"]
mod tests;
