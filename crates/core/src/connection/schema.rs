//! Settings schema types for dynamic UI form generation.
//!
//! These types allow connection backends to declare their configuration
//! fields declaratively. The frontend renders settings forms generically
//! from these schemas, requiring zero knowledge of connection internals.

use serde::{Deserialize, Serialize};

/// Top-level settings schema containing grouped fields.
///
/// The UI renders each group as a collapsible section in the
/// connection settings form.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct SettingsSchema {
    /// Ordered list of field groups.
    pub groups: Vec<SettingsGroup>,
}

/// A named group of related settings fields.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct SettingsGroup {
    /// Machine-readable key (e.g., "connection", "authentication").
    pub key: String,
    /// Human-readable label for the group header.
    pub label: String,
    /// Fields in this group, rendered in order.
    pub fields: Vec<SettingsField>,
    /// Progressive-disclosure hint: when `true` the UI renders this group
    /// collapsed by default behind an expander (e.g. an SSH "Advanced" group),
    /// so a basic connection shows only the essential groups. Defaults to
    /// `false` (expanded), so groups that omit it are unaffected. The user can
    /// always expand it; collapsing never unregisters fields or drops values.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub collapsed: bool,
}

/// A single settings field with metadata for UI rendering and validation.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct SettingsField {
    /// Machine-readable key used as the JSON property name in settings values.
    pub key: String,
    /// Human-readable label displayed next to the input.
    pub label: String,
    /// Optional help text shown below the field.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
    /// Optional extended help text shown in a dialog when the user clicks
    /// the help icon (?) next to the field. Supports multi-line plain text.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub help_text: Option<String>,
    /// The input type and any type-specific constraints.
    pub field_type: FieldType,
    /// Whether this field must have a value before connecting.
    pub required: bool,
    /// Default value used when the user hasn't set one.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "unknown"))]
    pub default: Option<serde_json::Value>,
    /// Placeholder text shown in empty inputs.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub placeholder: Option<String>,
    /// Whether `${VAR}` placeholders are expanded at connect time.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub supports_env_expansion: bool,
    /// Whether `~` is expanded to the home directory at connect time.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub supports_tilde_expansion: bool,
    /// Conditional visibility: this field is only shown when the
    /// referenced field has the specified value.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub visible_when: Option<Condition>,
}

/// Conditional visibility rule for a settings field.
///
/// The basic rule shows the field only when the field identified by
/// [`field`](Condition::field) equals [`equals`](Condition::equals). Three
/// optional extensions make the grammar expressive enough for computed notices
/// (#4198) without hardcoding any connection UI:
///
/// - [`same_host_as`](Condition::same_host_as) compares two fields instead of
///   one field to a constant: the value checked against `equals` (a boolean)
///   is whether `field` names the same host as the field `same_host_as`, by
///   [`is_same_host`](crate::connection::graphical_files::is_same_host).
/// - [`same_name_as`](Condition::same_name_as) is the same two-field host
///   comparison with both hosts seen from this computer, by
///   [`is_same_named_host`](crate::connection::graphical_files::is_same_named_host)
///   (#4194): a loopback name is this computer, never the other host.
/// - [`negate`](Condition::negate) inverts the primary test (the `equals`
///   comparison or the host comparison), so a field can be shown when another
///   field is *not* a value, e.g. the proxy rows when Proxy Type is not
///   `none` (#4888).
/// - [`all_of`](Condition::all_of) adds conditions that must all hold too.
/// - [`any_of`](Condition::any_of) adds conditions of which at least one must
///   hold (ignored when empty).
///
/// Every extension is optional and omitted from the serialized form when
/// unset, so a schema written before it existed reads and writes unchanged.
///
/// Every condition is evaluated by `schema_defaults::is_field_visible` in core
/// and by its TypeScript mirror `isFieldVisible` in `app/src/utils/schemaDefaults.ts`;
/// the shared golden vectors keep the two in lockstep.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct Condition {
    /// Key of the field to check.
    pub field: String,
    /// Value that the field must equal for this field to be visible. With
    /// [`same_host_as`](Condition::same_host_as) it is the expected boolean
    /// outcome of the host comparison instead.
    #[cfg_attr(test, ts(type = "unknown"))]
    pub equals: serde_json::Value,
    /// Key of a second field whose value is compared with `field`'s value as a
    /// host name: the comparison is `true` when `field`'s host, as seen from
    /// that second host, is loopback or the same name. When either side is
    /// unset or empty the hosts cannot be shown to differ, so the comparison
    /// is `true` (same host).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub same_host_as: Option<String>,
    /// Key of a second field whose value is compared with `field`'s value as a
    /// host name, both as seen from this computer: the comparison is `true`
    /// when both are loopback or have the same name. As with
    /// [`same_host_as`](Condition::same_host_as), an unset or empty side
    /// compares as the same host. The key may name a value the form derives
    /// rather than a field, e.g. `fileTransferVia.host` (#4194).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub same_name_as: Option<String>,
    /// Invert the primary test: the field is visible when `field` does *not*
    /// equal `equals` (or the host comparison does not give `equals`). A
    /// missing `field` never equals `equals`, so a negated test on it holds.
    /// The [`all_of`](Condition::all_of) and [`any_of`](Condition::any_of)
    /// sub-conditions are not inverted (#4888).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(optional, as = "Option<bool>"))]
    pub negate: bool,
    /// Further conditions that must all hold as well.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(as = "Option<Vec<Condition>>", optional))]
    pub all_of: Vec<Condition>,
    /// Further conditions of which at least one must hold (when non-empty).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(as = "Option<Vec<Condition>>", optional))]
    pub any_of: Vec<Condition>,
}

/// Type of a settings field, determining the UI widget and validation rules.
///
/// Serialized as a tagged enum: `{"type": "text"}`, `{"type": "number", "min": 0}`, etc.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum FieldType {
    /// Single-line text input.
    Text,
    /// Masked password input.
    Password,
    /// Numeric input with optional min/max bounds.
    Number {
        /// Minimum allowed value (inclusive).
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        min: Option<f64>,
        /// Maximum allowed value (inclusive).
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        max: Option<f64>,
    },
    /// Boolean toggle / checkbox.
    Boolean,
    /// Dropdown select with predefined options.
    Select {
        /// Available choices.
        options: Vec<SelectOption>,
    },
    /// Serial baud rate picker (#6931): a dropdown of the common `options`
    /// plus a "Custom…" entry that accepts any other positive integer.
    ///
    /// The value is a positive integer, stored as a numeric string (as a
    /// picked option is) or a JSON number.
    BaudRate {
        /// The rates the dropdown lists.
        options: Vec<SelectOption>,
    },
    /// Free text with suggestions (#8757): an editable field whose chevron
    /// opens the `options` as a list, while any typed text is accepted too.
    ///
    /// The value is a plain string, like [`FieldType::Text`]: the options are
    /// suggestions, not a closed set, so a value nobody listed stays valid. An
    /// option whose `value` is empty stands for "leave the field empty" (e.g.
    /// an "Auto" choice).
    Combobox {
        /// The suggested values, in list order.
        options: Vec<SelectOption>,
    },
    /// Port number input (constrained to 1..=65535).
    Port,
    /// Serial device path picker — renders a dropdown populated from `list_serial_ports`.
    ///
    /// The value is stored as a plain string so that a previously configured port
    /// that is currently unplugged can still be preserved in settings.
    SerialPort,
    /// Container picker — renders a searchable list populated from the
    /// container runtime's `list_containers`, while still accepting
    /// a typed container name or ID.
    ///
    /// The value is stored as a plain string (name or ID) so a container that
    /// is currently stopped or removed is preserved in settings.
    DockerContainer,
    /// File or directory path picker.
    FilePath {
        /// Whether to accept files, directories, or both.
        kind: FilePathKind,
    },
    /// Saved-connection picker (#4194): a select listing the saved connections
    /// of type `connection_type` (plus "None"), storing the chosen connection's
    /// id as a plain string — an empty string means none. An id whose
    /// connection was deleted is kept and flagged rather than dropped.
    ///
    /// The UI exposes the picked connection's host to visibility conditions
    /// and notice placeholders as the derived value `<key>.host`. When
    /// `match_host_field` names a field, an unset picker preselects a
    /// connection whose host is that field's host.
    #[serde(rename_all = "camelCase")]
    SavedConnection {
        /// The connection type id the picker lists (e.g. `"ssh"`).
        connection_type: String,
        /// Key of the field whose host an unset picker preselects by.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        match_host_field: Option<String>,
    },
    /// List of key-value string pairs (e.g., environment variables).
    KeyValueList,
    /// List of objects with sub-fields (e.g., volume mounts).
    ObjectList {
        /// Fields for each object in the list.
        fields: Vec<SettingsField>,
    },
    /// Display-only informational or warning callout (no input, no stored value).
    ///
    /// Rendered as a highlighted banner using the field's `description` as the
    /// message. Combine with [`SettingsField::visible_when`] to show the notice
    /// only in a given state (e.g. a plain-FTP warning shown only when
    /// `tlsMode == "none"`). Because it carries no value, it is skipped by
    /// validation and never contributes to the settings JSON.
    ///
    /// The message may reference current setting values as `{{fieldKey}}`
    /// placeholders (#4198), which the UI substitutes before rendering (an
    /// unset value renders as empty), e.g. "Files go to {{sshHost}}".
    Notice {
        /// Visual severity, controlling the callout's color and icon.
        severity: NoticeSeverity,
    },
}

/// Severity of a [`FieldType::Notice`] callout.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "lowercase")]
pub enum NoticeSeverity {
    /// Neutral informational note.
    Info,
    /// Cautionary warning (e.g. insecure configuration).
    Warning,
}

/// An option in a [`FieldType::Select`] dropdown.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct SelectOption {
    /// Machine-readable value stored in settings JSON.
    pub value: String,
    /// Human-readable label shown in the dropdown.
    pub label: String,
    /// Secondary text shown muted under the label in the open list only,
    /// e.g. the executable a local shell resolves to (#6327).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
}

/// Kind of path accepted by a [`FieldType::FilePath`] field.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum FilePathKind {
    /// Only files can be selected.
    File,
    /// Only directories can be selected.
    Directory,
    /// Either files or directories can be selected.
    Any,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_schema() -> SettingsSchema {
        SettingsSchema {
            groups: vec![
                SettingsGroup {
                    collapsed: false,
                    key: "connection".to_string(),
                    label: "Connection".to_string(),
                    fields: vec![
                        SettingsField {
                            key: "host".to_string(),
                            label: "Hostname".to_string(),
                            description: Some("SSH server address".to_string()),
                            help_text: None,
                            field_type: FieldType::Text,
                            required: true,
                            default: None,
                            placeholder: Some("e.g. example.com".to_string()),
                            supports_env_expansion: true,
                            supports_tilde_expansion: false,
                            visible_when: None,
                        },
                        SettingsField {
                            key: "port".to_string(),
                            label: "Port".to_string(),
                            description: None,
                            help_text: None,
                            field_type: FieldType::Port,
                            required: true,
                            default: Some(serde_json::json!(22)),
                            placeholder: None,
                            supports_env_expansion: false,
                            supports_tilde_expansion: false,
                            visible_when: None,
                        },
                    ],
                },
                SettingsGroup {
                    collapsed: false,
                    key: "authentication".to_string(),
                    label: "Authentication".to_string(),
                    fields: vec![
                        SettingsField {
                            key: "authMethod".to_string(),
                            label: "Auth method".to_string(),
                            description: None,
                            help_text: None,
                            field_type: FieldType::Select {
                                options: vec![
                                    SelectOption {
                                        value: "key".to_string(),
                                        label: "SSH key".to_string(),
                                        description: None,
                                    },
                                    SelectOption {
                                        value: "password".to_string(),
                                        label: "Password".to_string(),
                                        description: None,
                                    },
                                ],
                            },
                            required: true,
                            default: Some(serde_json::json!("key")),
                            placeholder: None,
                            supports_env_expansion: false,
                            supports_tilde_expansion: false,
                            visible_when: None,
                        },
                        SettingsField {
                            key: "keyPath".to_string(),
                            label: "Key path".to_string(),
                            description: None,
                            help_text: None,
                            field_type: FieldType::FilePath {
                                kind: FilePathKind::File,
                            },
                            required: false,
                            default: None,
                            placeholder: Some("e.g. ~/.ssh/id_rsa".to_string()),
                            supports_env_expansion: true,
                            supports_tilde_expansion: true,
                            visible_when: Some(Condition {
                                field: "authMethod".to_string(),
                                equals: serde_json::json!("key"),
                                ..Default::default()
                            }),
                        },
                        SettingsField {
                            key: "password".to_string(),
                            label: "Password".to_string(),
                            description: None,
                            help_text: None,
                            field_type: FieldType::Password,
                            required: false,
                            default: None,
                            placeholder: None,
                            supports_env_expansion: true,
                            supports_tilde_expansion: false,
                            visible_when: Some(Condition {
                                field: "authMethod".to_string(),
                                equals: serde_json::json!("password"),
                                ..Default::default()
                            }),
                        },
                    ],
                },
            ],
        }
    }

    #[test]
    fn schema_serde_roundtrip() {
        let schema = sample_schema();
        let json = serde_json::to_string(&schema).unwrap();
        let deserialized: SettingsSchema = serde_json::from_str(&json).unwrap();
        assert_eq!(deserialized.groups.len(), 2);
        assert_eq!(deserialized.groups[0].fields.len(), 2);
        assert_eq!(deserialized.groups[1].fields.len(), 3);
    }

    #[test]
    fn field_type_text_serialization() {
        let ft = FieldType::Text;
        let json = serde_json::to_value(&ft).unwrap();
        assert_eq!(json, serde_json::json!({"type": "text"}));
    }

    #[test]
    fn field_type_number_serialization() {
        let ft = FieldType::Number {
            min: Some(0.0),
            max: Some(100.0),
        };
        let json = serde_json::to_value(&ft).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"type": "number", "min": 0.0, "max": 100.0})
        );
    }

    #[test]
    fn field_type_number_without_bounds() {
        let ft = FieldType::Number {
            min: None,
            max: None,
        };
        let json = serde_json::to_value(&ft).unwrap();
        assert_eq!(json, serde_json::json!({"type": "number"}));
    }

    #[test]
    fn field_type_select_serialization() {
        let ft = FieldType::Select {
            options: vec![SelectOption {
                value: "a".to_string(),
                label: "Option A".to_string(),
                description: None,
            }],
        };
        let json = serde_json::to_value(&ft).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "type": "select",
                "options": [{"value": "a", "label": "Option A"}]
            })
        );
    }

    #[test]
    fn field_type_port_serialization() {
        let ft = FieldType::Port;
        let json = serde_json::to_value(&ft).unwrap();
        assert_eq!(json, serde_json::json!({"type": "port"}));
    }

    #[test]
    fn field_type_baud_rate_serialization() {
        let ft = FieldType::BaudRate {
            options: vec![SelectOption {
                value: "74880".into(),
                label: "74880".into(),
                description: None,
            }],
        };
        let json = serde_json::to_value(&ft).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"type": "baudRate", "options": [{"value": "74880", "label": "74880"}]})
        );
    }

    #[test]
    fn field_type_combobox_serialization() {
        let ft = FieldType::Combobox {
            options: vec![SelectOption {
                value: String::new(),
                label: "Auto".into(),
                description: None,
            }],
        };
        let json = serde_json::to_value(&ft).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"type": "combobox", "options": [{"value": "", "label": "Auto"}]})
        );
        let back: FieldType = serde_json::from_value(json).unwrap();
        assert!(matches!(back, FieldType::Combobox { ref options } if options.len() == 1));
    }

    #[test]
    fn field_type_serial_port_serialization() {
        let ft = FieldType::SerialPort;
        let json = serde_json::to_value(&ft).unwrap();
        assert_eq!(json, serde_json::json!({"type": "serialPort"}));
    }

    #[test]
    fn field_type_docker_container_serialization() {
        let ft = FieldType::DockerContainer;
        let json = serde_json::to_value(&ft).unwrap();
        assert_eq!(json, serde_json::json!({"type": "dockerContainer"}));
        let back: FieldType = serde_json::from_value(json).unwrap();
        assert!(matches!(back, FieldType::DockerContainer));
    }

    #[test]
    fn field_type_saved_connection_serialization() {
        let ft = FieldType::SavedConnection {
            connection_type: "ssh".to_string(),
            match_host_field: Some("host".to_string()),
        };
        let json = serde_json::to_value(&ft).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "type": "savedConnection",
                "connectionType": "ssh",
                "matchHostField": "host",
            })
        );
        let back: FieldType = serde_json::from_value(
            serde_json::json!({"type": "savedConnection", "connectionType": "ssh"}),
        )
        .unwrap();
        assert!(matches!(
            back,
            FieldType::SavedConnection { ref connection_type, match_host_field: None }
                if connection_type == "ssh"
        ));
    }

    #[test]
    fn condition_negate_round_trips_and_is_omitted_when_false() {
        let cond = Condition {
            field: "proxyType".to_string(),
            equals: serde_json::json!("none"),
            negate: true,
            ..Default::default()
        };
        let json = serde_json::to_value(&cond).unwrap();
        assert_eq!(json["negate"], true);
        let back: Condition = serde_json::from_value(json).unwrap();
        assert!(back.negate);
        // The pre-#4888 form has no `negate` key and reads as not negated.
        let old: Condition =
            serde_json::from_value(serde_json::json!({"field": "a", "equals": 1})).unwrap();
        assert!(!old.negate);
        let plain = serde_json::to_value(Condition::default()).unwrap();
        assert!(plain.get("negate").is_none());
    }

    #[test]
    fn condition_same_name_as_round_trips_and_is_omitted_when_unset() {
        let cond = Condition {
            field: "host".to_string(),
            equals: serde_json::json!(false),
            same_name_as: Some("fileTransferVia.host".to_string()),
            ..Default::default()
        };
        let json = serde_json::to_value(&cond).unwrap();
        assert_eq!(json["sameNameAs"], "fileTransferVia.host");
        let plain = serde_json::to_value(Condition::default()).unwrap();
        assert!(plain.get("sameNameAs").is_none());
    }

    #[test]
    fn field_type_file_path_serialization() {
        let ft = FieldType::FilePath {
            kind: FilePathKind::Directory,
        };
        let json = serde_json::to_value(&ft).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"type": "filePath", "kind": "directory"})
        );
    }

    #[test]
    fn field_type_key_value_list_serialization() {
        let ft = FieldType::KeyValueList;
        let json = serde_json::to_value(&ft).unwrap();
        assert_eq!(json, serde_json::json!({"type": "keyValueList"}));
    }

    #[test]
    fn field_type_object_list_serialization() {
        let ft = FieldType::ObjectList {
            fields: vec![SettingsField {
                key: "name".to_string(),
                label: "Name".to_string(),
                description: None,
                help_text: None,
                field_type: FieldType::Text,
                required: true,
                default: None,
                placeholder: None,
                supports_env_expansion: false,
                supports_tilde_expansion: false,
                visible_when: None,
            }],
        };
        let json = serde_json::to_value(&ft).unwrap();
        let obj = json.as_object().unwrap();
        assert_eq!(obj["type"], "objectList");
        assert!(obj["fields"].is_array());
        assert_eq!(obj["fields"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn condition_serde_roundtrip() {
        let condition = Condition {
            field: "authMethod".to_string(),
            equals: serde_json::json!("key"),
            ..Default::default()
        };
        let json = serde_json::to_string(&condition).unwrap();
        let deserialized: Condition = serde_json::from_str(&json).unwrap();
        assert_eq!(deserialized.field, "authMethod");
        assert_eq!(deserialized.equals, serde_json::json!("key"));
    }

    #[test]
    fn file_path_kind_variants() {
        let kinds = [
            FilePathKind::File,
            FilePathKind::Directory,
            FilePathKind::Any,
        ];
        let expected = ["\"file\"", "\"directory\"", "\"any\""];
        for (kind, exp) in kinds.iter().zip(expected.iter()) {
            let json = serde_json::to_string(kind).unwrap();
            assert_eq!(json, *exp);
        }
    }

    #[test]
    fn settings_field_optional_fields_skipped() {
        let field = SettingsField {
            key: "host".to_string(),
            label: "Host".to_string(),
            description: None,
            help_text: None,
            field_type: FieldType::Text,
            required: true,
            default: None,
            placeholder: None,
            supports_env_expansion: false,
            supports_tilde_expansion: false,
            visible_when: None,
        };
        let json = serde_json::to_value(&field).unwrap();
        let obj = json.as_object().unwrap();
        assert!(!obj.contains_key("description"));
        assert!(!obj.contains_key("helpText"));
        assert!(!obj.contains_key("default"));
        assert!(!obj.contains_key("placeholder"));
        assert!(!obj.contains_key("visibleWhen"));
    }

    #[test]
    fn settings_field_camel_case_keys() {
        let field = SettingsField {
            key: "keyPath".to_string(),
            label: "Key path".to_string(),
            description: Some("Path to key".to_string()),
            help_text: None,
            field_type: FieldType::Text,
            required: true,
            default: None,
            placeholder: None,
            supports_env_expansion: true,
            supports_tilde_expansion: true,
            visible_when: Some(Condition {
                field: "auth".to_string(),
                equals: serde_json::json!("key"),
                ..Default::default()
            }),
        };
        let json = serde_json::to_value(&field).unwrap();
        let obj = json.as_object().unwrap();
        assert!(obj.contains_key("fieldType"));
        assert!(obj.contains_key("supportsEnvExpansion"));
        assert!(obj.contains_key("supportsTildeExpansion"));
        assert!(obj.contains_key("visibleWhen"));
    }

    #[test]
    fn field_type_boolean_serialization() {
        let ft = FieldType::Boolean;
        let json = serde_json::to_value(&ft).unwrap();
        assert_eq!(json, serde_json::json!({"type": "boolean"}));
    }

    #[test]
    fn field_type_password_serialization() {
        let ft = FieldType::Password;
        let json = serde_json::to_value(&ft).unwrap();
        assert_eq!(json, serde_json::json!({"type": "password"}));
    }

    #[test]
    fn nested_object_list_roundtrip() {
        let schema = SettingsSchema {
            groups: vec![SettingsGroup {
                collapsed: false,
                key: "docker".to_string(),
                label: "Docker".to_string(),
                fields: vec![SettingsField {
                    key: "volumes".to_string(),
                    label: "Volumes".to_string(),
                    description: None,
                    help_text: None,
                    field_type: FieldType::ObjectList {
                        fields: vec![
                            SettingsField {
                                key: "hostPath".to_string(),
                                label: "Host path".to_string(),
                                description: None,
                                help_text: None,
                                field_type: FieldType::FilePath {
                                    kind: FilePathKind::Directory,
                                },
                                required: true,
                                default: None,
                                placeholder: None,
                                supports_env_expansion: false,
                                supports_tilde_expansion: true,
                                visible_when: None,
                            },
                            SettingsField {
                                key: "containerPath".to_string(),
                                label: "Container path".to_string(),
                                description: None,
                                help_text: None,
                                field_type: FieldType::Text,
                                required: true,
                                default: None,
                                placeholder: None,
                                supports_env_expansion: false,
                                supports_tilde_expansion: false,
                                visible_when: None,
                            },
                            SettingsField {
                                key: "readOnly".to_string(),
                                label: "Read only".to_string(),
                                description: None,
                                help_text: None,
                                field_type: FieldType::Boolean,
                                required: false,
                                default: Some(serde_json::json!(false)),
                                placeholder: None,
                                supports_env_expansion: false,
                                supports_tilde_expansion: false,
                                visible_when: None,
                            },
                        ],
                    },
                    required: false,
                    default: None,
                    placeholder: None,
                    supports_env_expansion: false,
                    supports_tilde_expansion: false,
                    visible_when: None,
                }],
            }],
        };

        let json = serde_json::to_string(&schema).unwrap();
        let deserialized: SettingsSchema = serde_json::from_str(&json).unwrap();
        assert_eq!(deserialized.groups[0].fields[0].key, "volumes");
        if let FieldType::ObjectList { fields } = &deserialized.groups[0].fields[0].field_type {
            assert_eq!(fields.len(), 3);
            assert_eq!(fields[0].key, "hostPath");
        } else {
            panic!("expected ObjectList");
        }
    }
}
