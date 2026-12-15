//! Which connections have a saved secret, from the store's key index alone
//! (#6965).
//!
//! The connection editor shows "saved · Clear" under a connection's password
//! or key passphrase, and Settings ▸ Passwords lists every connection with a
//! saved secret. Neither may read a secret's value to decide that: on the OS
//! Keychain a read can raise a macOS access prompt just because the user
//! opened the editor. So everything here works from
//! [`CredentialStore::list_keys`], which lists key **names** (the OS Keychain
//! answers from termiHub's own key index, the master-password store from its
//! decrypted map) and never returns a value.
//!
//! The OS Keychain's index can miss an item saved before the index existed
//! (#5527); such an item reads as not saved here until an export or store
//! switch adopts it into the index.

use std::collections::{BTreeMap, HashMap};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

use super::named::OWNER_PREFIX as NAMED_CREDENTIAL_PREFIX;
use super::{CredentialKey, CredentialStore, CredentialType};

/// Which of a connection's own prompted secrets are saved — never their
/// values — for the connection editor's "saved · Clear" row (#6965).
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredConnectionSecrets {
    /// A password (password authentication) is saved.
    pub password: bool,
    /// A key passphrase (key authentication) is saved.
    pub key_passphrase: bool,
}

/// One kind of saved secret, as Settings ▸ Passwords names it.
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SavedSecretKind {
    /// The connection's password.
    Password,
    /// The passphrase of the connection's SSH key.
    KeyPassphrase,
    /// A `sudo` password for elevated saves.
    SudoPassword,
    /// Other secret fields (e.g. a tunnel or jump-host password).
    Field,
}

impl From<&CredentialType> for SavedSecretKind {
    fn from(t: &CredentialType) -> Self {
        match t {
            CredentialType::Password => Self::Password,
            CredentialType::KeyPassphrase => Self::KeyPassphrase,
            CredentialType::SudoPassword => Self::SudoPassword,
            CredentialType::FieldSecrets => Self::Field,
        }
    }
}

/// One owner (a saved connection, a remote agent, an embedded server, …)
/// with saved secrets, for the Settings ▸ Passwords list (#6965).
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedSecretOwner {
    /// The id the secrets are stored under (file-scoped for a connection of an
    /// external file, #3591). Passed back to forget them.
    pub owner_id: String,
    /// Its display name, or `None` when nothing termiHub knows owns it any
    /// more (a deleted connection's left-over secret).
    pub name: Option<String>,
    /// The kinds of secret saved for it, sorted.
    pub kinds: Vec<SavedSecretKind>,
}

/// Which of `owner`'s password and key passphrase are saved in `store`,
/// from its key listing only. Fails when the store cannot list (locked).
pub fn stored_connection_secrets(
    store: &dyn CredentialStore,
    owner: &str,
) -> Result<StoredConnectionSecrets> {
    let mut found = StoredConnectionSecrets::default();
    for key in store.list_keys()? {
        if key.connection_id != owner {
            continue;
        }
        match key.credential_type {
            CredentialType::Password => found.password = true,
            CredentialType::KeyPassphrase => found.key_passphrase = true,
            _ => {}
        }
    }
    Ok(found)
}

/// Remove `owner`'s saved password and/or key passphrase, as the editor's
/// Clear asks on Save. Removing a secret that is not stored is a no-op.
pub fn clear_connection_secrets(
    store: &dyn CredentialStore,
    owner: &str,
    which: StoredConnectionSecrets,
) -> Result<()> {
    let types = [
        (which.password, CredentialType::Password),
        (which.key_passphrase, CredentialType::KeyPassphrase),
    ];
    for (_, credential_type) in types.into_iter().filter(|(on, _)| *on) {
        store
            .remove(&CredentialKey::new(owner, credential_type))
            .context(
                "Could not remove the saved password — unlock the credential store and save again",
            )?;
    }
    Ok(())
}

/// Every owner with a saved secret in `store`, named from `names` (owner id →
/// display name), sorted by name with unknown owners last. Shared named
/// credentials (#3557) are left out: they have their own section and are
/// deleted there.
pub fn saved_secret_owners(
    store: &dyn CredentialStore,
    names: &HashMap<String, String>,
) -> Result<Vec<SavedSecretOwner>> {
    let mut by_owner: BTreeMap<String, Vec<SavedSecretKind>> = BTreeMap::new();
    for key in store.list_keys()? {
        if key.connection_id.starts_with(NAMED_CREDENTIAL_PREFIX) {
            continue;
        }
        let kinds = by_owner.entry(key.connection_id.clone()).or_default();
        let kind = SavedSecretKind::from(&key.credential_type);
        if !kinds.contains(&kind) {
            kinds.push(kind);
        }
    }
    let mut owners: Vec<SavedSecretOwner> = by_owner
        .into_iter()
        .map(|(owner_id, mut kinds)| {
            kinds.sort();
            SavedSecretOwner {
                name: names.get(&owner_id).cloned(),
                owner_id,
                kinds,
            }
        })
        .collect();
    owners.sort_by(|a, b| match (&a.name, &b.name) {
        (Some(x), Some(y)) => x
            .to_lowercase()
            .cmp(&y.to_lowercase())
            .then_with(|| a.owner_id.cmp(&b.owner_id)),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => a.owner_id.cmp(&b.owner_id),
    });
    Ok(owners)
}

/// Remove every secret saved for `owner` that the store lists, and return how
/// many were removed. A shared named credential is refused: it belongs to
/// every connection that uses it.
pub fn forget_saved_secrets(store: &dyn CredentialStore, owner: &str) -> Result<u32> {
    if owner.starts_with(NAMED_CREDENTIAL_PREFIX) {
        anyhow::bail!("A shared credential is deleted under Shared credentials");
    }
    let mut removed = 0u32;
    for key in store.list_keys()? {
        if key.connection_id != owner {
            continue;
        }
        store
            .remove(&key)
            .with_context(|| format!("Could not remove the saved {}", key.credential_type))?;
        removed += 1;
    }
    Ok(removed)
}

#[cfg(test)]
#[path = "saved_secrets_tests.rs"]
mod tests;
