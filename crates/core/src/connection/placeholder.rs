//! The one placeholder rule for every settings field (#9103).
//!
//! A placeholder must never read as a value. An empty input showing `root`
//! next to "Still needed: username" looks filled in, and a bare `45` in a
//! timeout field looks like a setting the user made. So every schema
//! placeholder takes one of three forms, each built by one helper here:
//!
//! - [`example_placeholder`]: an example value, `e.g. server.example.com`.
//! - [`default_placeholder`]: the value an empty field falls back to,
//!   `Default (10 s)`, generated from the field's real default and unit.
//! - [`blank_placeholder`]: what leaving the field empty means when that is
//!   not a single value, `Blank: login shell`.
//!
//! [`placeholder_violation`] checks a field against the rule; the guard test
//! runs it over every backend's schema.

use std::fmt::Display;

use super::schema::SettingsField;

/// Prefix of an example placeholder.
pub const EXAMPLE_PREFIX: &str = "e.g. ";
/// Prefix of a placeholder that names the field's default.
pub const DEFAULT_PREFIX: &str = "Default (";
/// Prefix of a placeholder that says what an empty field means.
pub const BLANK_PREFIX: &str = "Blank: ";

/// An example-value placeholder: `e.g. <example>`.
pub fn example_placeholder(example: &str) -> Option<String> {
    Some(format!("{EXAMPLE_PREFIX}{example}"))
}

/// The text a default renders as inside `Default (…)`: the value, then the
/// unit if there is one (`10 s`, `xterm`).
pub fn default_text(default: impl Display, unit: Option<&str>) -> String {
    match unit {
        Some(unit) => format!("{default} {unit}"),
        None => default.to_string(),
    }
}

/// A placeholder naming the value an empty field falls back to:
/// `Default (10 s)`. Pass the same constant the backend falls back to, so the
/// placeholder can never disagree with it.
pub fn default_placeholder(default: impl Display, unit: Option<&str>) -> Option<String> {
    Some(format!("{DEFAULT_PREFIX}{})", default_text(default, unit)))
}

/// A placeholder saying what an empty field means when that is not one value:
/// `Blank: <meaning>`.
pub fn blank_placeholder(meaning: &str) -> Option<String> {
    Some(format!("{BLANK_PREFIX}{meaning}"))
}

/// Renders a JSON default the way [`default_placeholder`] shows it: strings
/// without quotes, numbers and booleans as written.
fn json_default_text(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

/// Checks `field`'s placeholder against the rule, returning why it breaks it.
///
/// - No placeholder is fine.
/// - `e.g. …` and `Blank: …` need text after the prefix.
/// - `Default (…)` must name the field's real default. A field with a schema
///   `default` must show exactly that value (plus an optional unit). A field
///   whose default lives in the backend (schema `default` unset, so the form
///   leaves it empty) must name the same text in its description or help, so
///   the two texts come from one place.
/// - Anything else, a bare plausible value, is a violation.
pub fn placeholder_violation(field: &SettingsField) -> Option<String> {
    let placeholder = field.placeholder.as_deref()?;
    let key = &field.key;
    for prefix in [EXAMPLE_PREFIX, BLANK_PREFIX] {
        if let Some(rest) = placeholder.strip_prefix(prefix) {
            return rest.trim().is_empty().then(|| {
                format!("{key}: placeholder {placeholder:?} has nothing after the prefix")
            });
        }
    }
    let Some(inner) = placeholder
        .strip_prefix(DEFAULT_PREFIX)
        .and_then(|rest| rest.strip_suffix(')'))
    else {
        return Some(format!(
            "{key}: placeholder {placeholder:?} reads as a value; use \
             example_placeholder, default_placeholder or blank_placeholder"
        ));
    };
    match &field.default {
        Some(default) => {
            let value = json_default_text(default);
            let matches = inner == value
                || inner
                    .strip_prefix(&value)
                    .is_some_and(|unit| unit.starts_with(' ') && unit.len() > 1);
            (!matches).then(|| {
                format!("{key}: placeholder {placeholder:?} does not name the default {value:?}")
            })
        }
        None => {
            let documented = [&field.description, &field.help_text]
                .into_iter()
                .flatten()
                .any(|text| text.contains(inner));
            (!documented).then(|| {
                format!(
                    "{key}: placeholder {placeholder:?} names a default that neither the \
                     schema default nor the field's help states"
                )
            })
        }
    }
}

#[cfg(test)]
#[path = "placeholder_tests.rs"]
mod tests;
