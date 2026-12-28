//! Test-only helpers for the named-credential registry.

use super::{NamedCredentialRegistry, NamedSecretLookup};
use crate::credential::{CredentialStore, CredentialType};
use anyhow::Result;

impl NamedCredentialRegistry {
    /// The secret of credential `id`, or `None` for any missing reason
    /// ([`NamedCredentialRegistry::lookup`] says which).
    pub(crate) fn resolve(
        &self,
        store: &dyn CredentialStore,
        id: &str,
        credential_type: &CredentialType,
    ) -> Result<Option<String>> {
        Ok(match self.lookup(store, id, credential_type)? {
            NamedSecretLookup::Found(secret) => Some(secret),
            NamedSecretLookup::Missing(_) => None,
        })
    }
}
