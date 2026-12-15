//! The user-facing name of this platform's system credential store (#7192).
//!
//! Backend messages name the store the user actually has — "the macOS
//! Keychain", "Windows Credential Manager", "the Secret Service keyring" —
//! never a generic "OS Keychain". The names are word-for-word with the
//! frontend's `credentialStoreName` (`app/src/utils/platform.ts`, #7183), so a
//! backend refusal reads the same as the frontend's own copy.

/// The platform families that name their credential store differently.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StorePlatform {
    /// macOS: the login Keychain.
    MacOs,
    /// Windows: Credential Manager.
    Windows,
    /// Linux and every other target: a Secret Service keyring.
    Other,
}

impl StorePlatform {
    /// The platform this build runs on.
    pub const fn current() -> Self {
        if cfg!(target_os = "macos") {
            StorePlatform::MacOs
        } else if cfg!(windows) {
            StorePlatform::Windows
        } else {
            StorePlatform::Other
        }
    }
}

/// How the system credential store is named in user-facing text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CredentialStoreName {
    /// The option label, e.g. "macOS Keychain".
    pub label: &'static str,
    /// The store as a place in a sentence, e.g. "the macOS Keychain".
    pub place: &'static str,
}

/// The store name for `platform`.
pub const fn credential_store_name(platform: StorePlatform) -> CredentialStoreName {
    match platform {
        StorePlatform::MacOs => CredentialStoreName {
            label: "macOS Keychain",
            place: "the macOS Keychain",
        },
        StorePlatform::Windows => CredentialStoreName {
            label: "Windows Credential Manager",
            place: "Windows Credential Manager",
        },
        StorePlatform::Other => CredentialStoreName {
            label: "Secret Service keyring",
            place: "the Secret Service keyring",
        },
    }
}

/// The store name for the platform this build runs on.
pub const fn system_store_name() -> CredentialStoreName {
    credential_store_name(StorePlatform::current())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_each_platform_store_like_the_frontend() {
        let mac = credential_store_name(StorePlatform::MacOs);
        assert_eq!(mac.label, "macOS Keychain");
        assert_eq!(mac.place, "the macOS Keychain");
        let win = credential_store_name(StorePlatform::Windows);
        assert_eq!(win.label, "Windows Credential Manager");
        assert_eq!(win.place, "Windows Credential Manager");
        let other = credential_store_name(StorePlatform::Other);
        assert_eq!(other.label, "Secret Service keyring");
        assert_eq!(other.place, "the Secret Service keyring");
    }

    #[test]
    fn no_store_name_is_the_generic_os_keychain() {
        for platform in [
            StorePlatform::MacOs,
            StorePlatform::Windows,
            StorePlatform::Other,
        ] {
            let name = credential_store_name(platform);
            // "macOS Keychain" is fine; a bare "OS Keychain" is not.
            assert_ne!(name.label, "OS Keychain");
            assert!(!name.place.contains(" OS Keychain"), "{name:?}");
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn this_build_names_the_macos_keychain() {
        assert_eq!(StorePlatform::current(), StorePlatform::MacOs);
        assert_eq!(system_store_name().label, "macOS Keychain");
    }

    #[cfg(windows)]
    #[test]
    fn this_build_names_windows_credential_manager() {
        assert_eq!(StorePlatform::current(), StorePlatform::Windows);
        assert_eq!(system_store_name().label, "Windows Credential Manager");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn this_build_names_the_secret_service_keyring() {
        assert_eq!(StorePlatform::current(), StorePlatform::Other);
        assert_eq!(system_store_name().label, "Secret Service keyring");
    }
}
