//! Typed credential-store read failures (#6964).
//!
//! A store that cannot be read is not a store without the secret. The connect
//! flow must tell the user that the OS keychain denied access, or that the
//! store is locked or unreachable, instead of asking for a password as if none
//! were saved. So `resolve_credential` and `resolve_named_credential` return a
//! [`CredentialReadError`] for a failed read and keep `null` for "not found".
//!
//! A store marks its own failures with a [`StoreReadFailure`] inside the
//! `anyhow::Error` it returns; [`CredentialReadError::classify`] reads that
//! mark back. Neither ever carries a stored value: only the kind, the store
//! and the OS reason.

use serde::Serialize;

use super::types::{CredentialStoreStatus, StorageMode};

/// Why a credential store could not be read.
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CredentialReadErrorKind {
    /// The master-password store is locked.
    Locked,
    /// The OS keychain holds the item but refused this build access to it,
    /// or the user declined the OS access prompt.
    AccessDenied,
    /// The platform store could not be reached (for example no Secret
    /// Service on Linux).
    Unavailable,
    /// Any other read failure.
    Failed,
}

/// A failed read of a stored secret, as the frontend receives it.
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, thiserror::Error)]
#[serde(rename_all = "camelCase")]
#[error("{message}")]
pub struct CredentialReadError {
    /// Why the read failed.
    pub kind: CredentialReadErrorKind,
    /// The storage mode that was read: `"master_password"`, `"os_keychain"`
    /// or `"none"`.
    #[cfg_attr(test, ts(type = "\"master_password\" | \"os_keychain\" | \"none\""))]
    pub store: String,
    /// The short OS or store reason, for example
    /// `PlatformFailure, OSStatus -25293 errSecAuthFailed: …`. Never a secret.
    pub reason: String,
    /// The full message, with the store's own guidance. Never a secret.
    pub message: String,
}

impl CredentialReadError {
    /// Classify the error of a failed store read.
    ///
    /// A failure the store marked with [`StoreReadFailure`] keeps its kind;
    /// an unmarked one is [`CredentialReadErrorKind::Locked`] when the store
    /// reports itself locked, else [`CredentialReadErrorKind::Failed`].
    pub fn classify(
        error: &anyhow::Error,
        mode: &StorageMode,
        status: CredentialStoreStatus,
    ) -> Self {
        let message = format!("{error:#}");
        let (kind, reason) = match error.downcast_ref::<StoreReadFailure>() {
            Some(failure) => (failure.kind, failure.reason.clone()),
            None if status == CredentialStoreStatus::Locked => {
                (CredentialReadErrorKind::Locked, error.to_string())
            }
            None => (CredentialReadErrorKind::Failed, error.to_string()),
        };
        Self {
            kind,
            store: mode.to_settings_str().to_string(),
            reason,
            message,
        }
    }

    /// An error for a request the command could not even look up (an
    /// unknown credential type).
    pub fn invalid_request(mode: &StorageMode, message: String) -> Self {
        Self {
            kind: CredentialReadErrorKind::Failed,
            store: mode.to_settings_str().to_string(),
            reason: message.clone(),
            message,
        }
    }
}

/// The mark a store puts on its own read failure, so the kind survives the
/// `anyhow::Error` it travels in. Its `Display` is the full message.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct StoreReadFailure {
    /// Why the read failed.
    pub kind: CredentialReadErrorKind,
    /// The short OS reason (see [`CredentialReadError::reason`]).
    pub reason: String,
    /// The full message, with guidance.
    pub message: String,
}

impl StoreReadFailure {
    /// Wrap the failure in an `anyhow::Error`.
    pub fn into_error(self) -> anyhow::Error {
        anyhow::Error::new(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_marked_failure_keeps_its_kind_and_reason() {
        let error = StoreReadFailure {
            kind: CredentialReadErrorKind::AccessDenied,
            reason: "OSStatus -25293 errSecAuthFailed".to_string(),
            message: "Failed to read OS keychain entry for c:password: denied".to_string(),
        }
        .into_error();
        let classified = CredentialReadError::classify(
            &error,
            &StorageMode::OsKeychain,
            CredentialStoreStatus::Unlocked,
        );
        assert_eq!(classified.kind, CredentialReadErrorKind::AccessDenied);
        assert_eq!(classified.store, "os_keychain");
        assert_eq!(classified.reason, "OSStatus -25293 errSecAuthFailed");
        assert!(classified.message.contains("denied"));
    }

    #[test]
    fn an_unmarked_failure_of_a_locked_store_is_locked() {
        let error = anyhow::anyhow!("Store is locked — unlock before accessing credentials");
        let classified = CredentialReadError::classify(
            &error,
            &StorageMode::MasterPassword,
            CredentialStoreStatus::Locked,
        );
        assert_eq!(classified.kind, CredentialReadErrorKind::Locked);
        assert_eq!(classified.store, "master_password");
    }

    #[test]
    fn an_unmarked_failure_of_an_open_store_is_failed() {
        let error = anyhow::anyhow!("disk error");
        let classified = CredentialReadError::classify(
            &error,
            &StorageMode::MasterPassword,
            CredentialStoreStatus::Unlocked,
        );
        assert_eq!(classified.kind, CredentialReadErrorKind::Failed);
        assert_eq!(classified.reason, "disk error");
    }

    #[test]
    fn serializes_camel_case_for_the_frontend() {
        let error = CredentialReadError {
            kind: CredentialReadErrorKind::AccessDenied,
            store: "os_keychain".to_string(),
            reason: "r".to_string(),
            message: "m".to_string(),
        };
        let json = serde_json::to_value(&error).unwrap();
        assert_eq!(json["kind"], "accessDenied");
        assert_eq!(json["store"], "os_keychain");
        assert_eq!(json["reason"], "r");
        assert_eq!(json["message"], "m");
    }
}
