//! Parse a connection's environment variable list (#6995).
//!
//! The local shell (`envVars`) and WSL (`env`) settings carry a list of
//! `{ "key", "value" }` objects from the connection editor. The editor now
//! rejects bad names, but a hand-edited or older connections file may still
//! hold one, so the backends skip such an entry with a warning instead of
//! failing the spawn: an empty name, a name with spaces or `=`, or one that
//! starts with a digit.

use std::collections::HashMap;

/// Longest accepted variable name (mirrors the editor and the workspace rule).
const MAX_ENV_NAME_LEN: usize = 256;

/// Whether `name` is a portable environment variable name:
/// `[A-Za-z_][A-Za-z0-9_]*`, at most 256 bytes.
pub(crate) fn is_valid_env_name(name: &str) -> bool {
    let mut chars = name.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    name.len() <= MAX_ENV_NAME_LEN
        && (first.is_ascii_alphabetic() || first == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Read the key/value list at `field` of `settings` into a map.
///
/// Entries missing `key` or `value` are skipped. A fully blank entry (empty
/// name and value) is skipped silently; any other entry with an invalid name
/// is skipped with a warning naming `backend`. On a duplicate name the last
/// entry wins. Returns an empty map when the field is absent or not an array.
pub(crate) fn parse_env_list(
    settings: &serde_json::Value,
    field: &str,
    backend: &str,
) -> HashMap<String, String> {
    let Some(items) = settings.get(field).and_then(|v| v.as_array()) else {
        return HashMap::new();
    };
    items
        .iter()
        .filter_map(|item| {
            let key = item.get("key").and_then(|v| v.as_str())?;
            let value = item.get("value").and_then(|v| v.as_str())?;
            if is_valid_env_name(key) {
                return Some((key.to_string(), value.to_string()));
            }
            if !(key.is_empty() && value.is_empty()) {
                tracing::warn!(
                    "{backend}: skipping environment variable with invalid name {key:?} \
                     (use letters, digits and underscores, not starting with a digit)"
                );
            }
            None
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn accepts_portable_names() {
        assert!(is_valid_env_name("PATH"));
        assert!(is_valid_env_name("_my_var2"));
        assert!(is_valid_env_name(&"A".repeat(256)));
    }

    #[test]
    fn rejects_invalid_names() {
        for name in ["", "1X", "MY VAR", "A=B", "MY-VAR", "ÄB"] {
            assert!(!is_valid_env_name(name), "{name:?} should be invalid");
        }
        assert!(!is_valid_env_name(&"A".repeat(257)));
    }

    #[test]
    fn skips_invalid_and_blank_entries() {
        let settings = json!({
            "envVars": [
                { "key": "GOOD", "value": "1" },
                { "key": "", "value": "" },
                { "key": "", "value": "orphan" },
                { "key": "BAD NAME", "value": "x" },
                { "key": "A=B", "value": "x" },
                { "key": "9LIVES", "value": "x" },
                { "key": "NO_VALUE" },
            ]
        });
        let env = parse_env_list(&settings, "envVars", "test");
        assert_eq!(env.len(), 1);
        assert_eq!(env.get("GOOD").map(String::as_str), Some("1"));
    }

    #[test]
    fn last_duplicate_wins() {
        let settings = json!({ "env": [
            { "key": "A", "value": "1" },
            { "key": "A", "value": "2" },
        ]});
        let env = parse_env_list(&settings, "env", "test");
        assert_eq!(env.get("A").map(String::as_str), Some("2"));
    }

    #[test]
    fn absent_or_malformed_field_is_empty() {
        assert!(parse_env_list(&json!({}), "envVars", "test").is_empty());
        assert!(parse_env_list(&json!({ "envVars": "nope" }), "envVars", "test").is_empty());
    }
}
