//! The unified **save password** connection setting (#3818).
//!
//! Every connection type that can keep its password in the desktop credential
//! store exposes the choice under **one** settings key, [`SAVE_PASSWORD_KEY`]
//! (`"savePassword"`) — SSH, Telnet, agents and the remote-desktop (VNC/RDP)
//! types alike. The desktop only ever routes a password into the credential
//! store when this key is `true`.
//!
//! The remote-desktop schema used to offer a separate `saveToStore` key
//! ([`LEGACY_SAVE_TO_STORE_KEY`]) that no code read, so a direct VNC/RDP
//! password was never saved. The legacy key is **accepted on read** wherever a
//! connection's settings bag is deserialized (see
//! [`settings_bag`](super::auto_reconnect::settings_bag)) and rewritten by
//! [`normalize_save_password`]; only the unified key is ever written.

use serde_json::Value;

/// The unified settings key for "keep this password in the credential store".
pub const SAVE_PASSWORD_KEY: &str = "savePassword";

/// The label of the [`SAVE_PASSWORD_KEY`] switch, the same on every connection
/// type (#8300).
///
/// "Credentials", not "password": for SSH key authentication the switch saves
/// the key's passphrase, so "Save password" would misname it there, while
/// "Save credentials" is accurate for every type (SSH password or passphrase,
/// Telnet, VNC and RDP passwords).
pub const SAVE_PASSWORD_LABEL: &str = "Save credentials";

/// The one-line description under the [`SAVE_PASSWORD_LABEL`] switch, the same
/// on every connection type (#8300).
pub const SAVE_PASSWORD_DESCRIPTION: &str = "Store credentials for automatic login";

/// The legacy remote-desktop key, accepted on read and rewritten to
/// [`SAVE_PASSWORD_KEY`].
pub const LEGACY_SAVE_TO_STORE_KEY: &str = "saveToStore";

/// Rewrite a legacy `saveToStore` entry in a connection settings bag to the
/// unified `savePassword` key, in place.
///
/// Either flag set to `true` means the user asked for the password to be kept,
/// so the result is `savePassword: true` when **either** key was `true`;
/// otherwise the unified key keeps its own value, or takes the legacy value
/// when it had none. A bag without the legacy key, or a non-object value, is
/// left untouched.
///
/// Returns `true` when the bag was changed.
pub fn normalize_save_password(settings: &mut Value) -> bool {
    let Some(map) = settings.as_object_mut() else {
        return false;
    };
    let Some(legacy) = map.remove(LEGACY_SAVE_TO_STORE_KEY) else {
        return false;
    };
    let current = map.get(SAVE_PASSWORD_KEY).and_then(Value::as_bool);
    let merged = match (current, legacy.as_bool()) {
        (Some(true), _) | (_, Some(true)) => Value::Bool(true),
        (Some(false), _) => Value::Bool(false),
        (None, _) => legacy,
    };
    map.insert(SAVE_PASSWORD_KEY.to_string(), merged);
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn legacy_true_becomes_save_password() {
        let mut v = json!({ "host": "h", "saveToStore": true });
        assert!(normalize_save_password(&mut v));
        assert_eq!(v, json!({ "host": "h", "savePassword": true }));
    }

    #[test]
    fn legacy_false_becomes_save_password_false() {
        let mut v = json!({ "saveToStore": false });
        assert!(normalize_save_password(&mut v));
        assert_eq!(v, json!({ "savePassword": false }));
    }

    #[test]
    fn either_flag_true_wins() {
        let mut v = json!({ "savePassword": false, "saveToStore": true });
        assert!(normalize_save_password(&mut v));
        assert_eq!(v, json!({ "savePassword": true }));

        let mut v = json!({ "savePassword": true, "saveToStore": false });
        assert!(normalize_save_password(&mut v));
        assert_eq!(v, json!({ "savePassword": true }));
    }

    #[test]
    fn bag_without_legacy_key_is_untouched() {
        let mut v = json!({ "host": "h", "savePassword": true });
        assert!(!normalize_save_password(&mut v));
        assert_eq!(v, json!({ "host": "h", "savePassword": true }));

        let mut v = json!(null);
        assert!(!normalize_save_password(&mut v));
        assert_eq!(v, json!(null));
    }
}
