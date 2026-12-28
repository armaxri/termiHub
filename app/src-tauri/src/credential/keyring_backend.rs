//! The native OS credential store behind `keyring-core` (#9902).
//!
//! keyring 4 split the old all-in-one `keyring` crate into `keyring-core`
//! (the [`Entry`] API and the `mock` store) plus one crate per platform store.
//! This module picks the platform store and opens entries in it:
//!
//! - **macOS**: `apple-native-keyring-store`'s keychain store. A generic
//!   password in the login (User) keychain whose service and account are the
//!   entry's service and user.
//! - **Windows**: `windows-native-keyring-store`. A generic credential whose
//!   target name is `<user>.<service>`, with Enterprise persistence.
//! - **Linux**: `zbus-secret-service-keyring-store`, behind [`linux`]'s
//!   wrapper. An item with the attributes `service`, `username` and
//!   `target = default` in the default collection.
//!
//! Each mapping is the one keyring 3.6 used, so every item an earlier build
//! wrote stays readable, and the identity tests below pin it.
//!
//! Production never sets the process-global `keyring-core` default store.
//! [`open_entry`] opens the entry in the platform store unless a test
//! installed one (the mock, or the platform store for the opt-in
//! real-keychain tests). That is what keyring 3 did too: its platform builder
//! was the fallback when no default had been set.

use std::sync::Arc;

use keyring_core::{CredentialStore, Entry, Result};

/// Open the entry `service`/`account`: in the store a test installed as the
/// `keyring-core` default, else in the platform store. Contacts no store.
pub(crate) fn open_entry(service: &str, account: &str) -> Result<Entry> {
    let store = match keyring_core::get_default_store() {
        Some(store) => store,
        None => platform_store()?,
    };
    Entry::new_in_store(&store, service, account)
}

/// The native credential store of this platform. Creating it contacts no
/// store: the Linux one connects to the Secret Service on each operation.
#[cfg(target_os = "macos")]
pub(crate) fn platform_store() -> Result<Arc<CredentialStore>> {
    Ok(apple_native_keyring_store::keychain::Store::new()?)
}

/// The native credential store of this platform. Creating it contacts no
/// store: the Linux one connects to the Secret Service on each operation.
#[cfg(windows)]
pub(crate) fn platform_store() -> Result<Arc<CredentialStore>> {
    Ok(windows_native_keyring_store::Store::new()?)
}

/// The native credential store of this platform. Creating it contacts no
/// store: the Linux one connects to the Secret Service on each operation.
#[cfg(target_os = "linux")]
pub(crate) fn platform_store() -> Result<Arc<CredentialStore>> {
    Ok(linux::SecretServiceStore::new())
}

/// No native credential store is built in for this platform.
#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
pub(crate) fn platform_store() -> Result<Arc<CredentialStore>> {
    Err(keyring_core::Error::NotSupportedByStore(
        "termiHub can't keep saved passwords in the system on this platform".to_string(),
    ))
}

#[cfg(target_os = "linux")]
pub(crate) mod linux {
    //! The Secret Service store, opened per operation.
    //!
    //! `zbus_secret_service_keyring_store::Store::new` connects to the Secret
    //! Service right away and keeps that one session. keyring 3 connected on
    //! every operation instead, so a missing Secret Service failed only the
    //! operation (the store reported it unreachable, #6964) and one started
    //! later was picked up. [`SecretServiceStore`] keeps that behaviour: its
    //! entries connect for each operation and report a failed connection as
    //! that operation's error.
    //!
    //! Entries carry the modifier `target = default`, so they search for and
    //! create exactly the items keyring 3 did: attributes `service`,
    //! `username` and `target = default`, created in the default collection.

    use std::any::Any;
    use std::collections::HashMap;
    use std::sync::Arc;

    use keyring_core::api::{Credential, CredentialApi, CredentialStoreApi};
    use keyring_core::{Entry, Result};

    /// The `target` of every entry: keyring 3's default target, which it
    /// wrote as an item attribute and searched by.
    pub(crate) const TARGET: &str = "default";

    /// The modifiers each entry is built with in the Secret Service store.
    pub(crate) fn entry_modifiers() -> HashMap<&'static str, &'static str> {
        HashMap::from([("target", TARGET)])
    }

    /// The Secret Service store whose entries connect per operation.
    #[derive(Debug)]
    pub(crate) struct SecretServiceStore;

    impl SecretServiceStore {
        pub(crate) fn new() -> Arc<Self> {
            Arc::new(Self)
        }
    }

    impl CredentialStoreApi for SecretServiceStore {
        fn vendor(&self) -> String {
            "termiHub Secret Service store (zbus-secret-service-keyring-store, per operation)"
                .to_string()
        }

        fn id(&self) -> String {
            "termihub-secret-service".to_string()
        }

        fn build(
            &self,
            service: &str,
            user: &str,
            modifiers: Option<&HashMap<&str, &str>>,
        ) -> Result<Entry> {
            if modifiers.is_some_and(|m| !m.is_empty()) {
                return Err(keyring_core::Error::NotSupportedByStore(
                    "termiHub's Secret Service entries take no modifiers".to_string(),
                ));
            }
            Ok(Entry::new_with_credential(Arc::new(SecretServiceCred {
                service: service.to_string(),
                user: user.to_string(),
            })))
        }

        fn as_any(&self) -> &dyn Any {
            self
        }
    }

    /// An entry of [`SecretServiceStore`]: its service and user.
    #[derive(Debug)]
    pub(crate) struct SecretServiceCred {
        pub(crate) service: String,
        pub(crate) user: String,
    }

    impl SecretServiceCred {
        /// Connect to the Secret Service and open this entry there.
        fn open(&self) -> Result<Entry> {
            let store = zbus_secret_service_keyring_store::Store::new()?;
            store.build(&self.service, &self.user, Some(&entry_modifiers()))
        }
    }

    impl CredentialApi for SecretServiceCred {
        fn set_password(&self, password: &str) -> Result<()> {
            self.open()?.set_password(password)
        }

        fn set_secret(&self, secret: &[u8]) -> Result<()> {
            self.open()?.set_secret(secret)
        }

        fn get_password(&self) -> Result<String> {
            self.open()?.get_password()
        }

        fn get_secret(&self) -> Result<Vec<u8>> {
            self.open()?.get_secret()
        }

        fn get_attributes(&self) -> Result<HashMap<String, String>> {
            self.open()?.get_attributes()
        }

        fn update_attributes(&self, attributes: &HashMap<&str, &str>) -> Result<()> {
            self.open()?.update_attributes(attributes)
        }

        fn delete_credential(&self) -> Result<()> {
            self.open()?.delete_credential()
        }

        fn get_credential(&self) -> Result<Option<Arc<Credential>>> {
            // Fails with `NoEntry` when there is no item; this entry stands
            // for the item it found.
            self.open()?.get_credential().map(|_| None)
        }

        fn get_specifiers(&self) -> Option<(String, String)> {
            Some((self.service.clone(), self.user.clone()))
        }

        fn as_any(&self) -> &dyn Any {
            self
        }
    }
}

#[cfg(test)]
mod tests {
    //! Pin the identity of an entry in the platform store: the keychain item
    //! keyring 3.6 wrote for the same service and account (#9902). Building
    //! an entry contacts no store, so these never touch a real keychain.

    use super::*;

    const SERVICE: &str = "termiHub-identity-test";
    const ACCOUNT: &str = "conn-1:password";

    fn platform_entry() -> Entry {
        let store = platform_store().expect("the platform store");
        Entry::new_in_store(&store, SERVICE, ACCOUNT).expect("an entry")
    }

    #[test]
    fn the_entry_keeps_its_service_and_account() {
        assert_eq!(
            platform_entry().get_specifiers(),
            Some((SERVICE.to_string(), ACCOUNT.to_string()))
        );
    }

    /// keyring 3.6 `MacCredential::new_with_target(None, ..)`: the User
    /// keychain, service = service, account = user.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_macos_entry_is_the_login_keychain_generic_password() {
        use apple_native_keyring_store::keychain::{Cred, MacKeychainDomain};
        let entry = platform_entry();
        let cred: &Cred = entry.as_any().downcast_ref().expect("a keychain cred");
        assert_eq!(cred.domain, MacKeychainDomain::User);
        assert_eq!(cred.service, SERVICE);
        assert_eq!(cred.account, ACCOUNT);
    }

    /// keyring 3.6 `WinCredential::new_with_target(None, ..)`: target name
    /// `format!("{user}.{service}")`, persisted `CRED_PERSIST_ENTERPRISE`.
    #[cfg(windows)]
    #[test]
    fn a_windows_entry_is_the_user_dot_service_generic_credential() {
        // The store's credential type is crate-private; its `Debug` shows
        // the target name and persistence the entry reads and writes.
        let shown = format!("{:?}", platform_entry());
        assert!(
            shown.contains(r#"target_name: "conn-1:password.termiHub-identity-test""#),
            "{shown}"
        );
        assert!(shown.contains("persistence: Enterprise"), "{shown}");
    }

    /// keyring 3.6 `SsCredential::new_with_target(None, ..)`: attributes
    /// `service`, `username` and `target = "default"`, searched by all
    /// three and created in the default collection.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_linux_entry_searches_and_creates_keyring_3_items() {
        let entry = platform_entry();
        let cred: &linux::SecretServiceCred = entry
            .as_any()
            .downcast_ref()
            .expect("a secret service cred");
        assert_eq!(cred.service, SERVICE);
        assert_eq!(cred.user, ACCOUNT);
        assert_eq!(
            linux::entry_modifiers(),
            std::collections::HashMap::from([("target", "default")])
        );
    }

    #[test]
    fn a_test_installed_default_store_takes_precedence() {
        let _guard = super::super::os_keychain::test_support::install_mock();
        let entry = open_entry(SERVICE, ACCOUNT).expect("an entry");
        assert!(entry
            .as_any()
            .downcast_ref::<keyring_core::mock::Cred>()
            .is_some());
    }
}
