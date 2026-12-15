//! The RDP connection's **Security** setting (`securityMode`) and its removed
//! "Legacy RDP" value (#7108).
//!
//! The editor used to offer `"rdp"` ("Legacy RDP (insecure)", Standard RDP
//! Security with RC4). termiHub's RDP stack cannot speak it — IronRDP only has
//! the unencrypted variant meant for local named pipes — so the option silently
//! selected TLS. It is gone; a saved `"rdp"` value is rewritten to `"auto"` on
//! every read path ([`normalize_rdp_security_mode`], called from
//! [`super::normalize_connection_settings`]). Auto offers TLS and NLA, so a
//! server the old option reached with TLS is still reached.

use serde_json::Value;

/// The built-in RDP connection type id.
pub const RDP_TYPE_ID: &str = "rdp";

/// The RDP settings key for the security mode.
pub const SECURITY_MODE_KEY: &str = "securityMode";

/// The removed "Legacy RDP" security value.
pub const LEGACY_RDP_SECURITY: &str = "rdp";

/// The value a removed legacy security mode is migrated to.
pub const MIGRATED_RDP_SECURITY: &str = "auto";

/// Rewrite the removed legacy `securityMode: "rdp"` in an RDP settings bag to
/// `"auto"`, in place. Any other value, a bag without the key and a non-object
/// value are left untouched.
///
/// Returns `true` when the bag was changed.
pub fn normalize_rdp_security_mode(settings: &mut Value) -> bool {
    let Some(mode) = settings
        .as_object_mut()
        .and_then(|map| map.get_mut(SECURITY_MODE_KEY))
    else {
        return false;
    };
    if mode
        .as_str()
        .is_some_and(|value| value.eq_ignore_ascii_case(LEGACY_RDP_SECURITY))
    {
        *mode = Value::String(MIGRATED_RDP_SECURITY.to_string());
        true
    } else {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn legacy_value_becomes_auto() {
        let mut v = json!({ "host": "h", "securityMode": "rdp" });
        assert!(normalize_rdp_security_mode(&mut v));
        assert_eq!(v, json!({ "host": "h", "securityMode": "auto" }));

        let mut v = json!({ "securityMode": "RDP" });
        assert!(normalize_rdp_security_mode(&mut v));
        assert_eq!(v, json!({ "securityMode": "auto" }));
    }

    #[test]
    fn current_values_are_untouched() {
        for mode in ["auto", "nla", "tls", ""] {
            let mut v = json!({ "securityMode": mode });
            assert!(!normalize_rdp_security_mode(&mut v), "{mode}");
            assert_eq!(v, json!({ "securityMode": mode }));
        }
    }

    #[test]
    fn bag_without_the_key_or_non_object_is_untouched() {
        let mut v = json!({ "host": "h" });
        assert!(!normalize_rdp_security_mode(&mut v));
        assert_eq!(v, json!({ "host": "h" }));

        let mut v = json!(null);
        assert!(!normalize_rdp_security_mode(&mut v));
        assert_eq!(v, json!(null));
    }
}
