//! Tests for the shared connection editor skeleton (#9102).

use super::*;
use crate::connection::FieldType;

fn field(key: &str) -> SettingsField {
    SettingsField {
        key: key.to_string(),
        label: key.to_string(),
        description: None,
        help_text: None,
        field_type: FieldType::Text,
        required: false,
        default: None,
        placeholder: None,
        supports_env_expansion: false,
        supports_tilde_expansion: false,
        visible_when: None,
    }
}

fn layout(groups: &[SettingsGroup]) -> Vec<(&str, &str, bool)> {
    groups
        .iter()
        .map(|g| (g.key.as_str(), g.label.as_str(), g.collapsed))
        .collect()
}

#[test]
fn groups_come_in_skeleton_order() {
    let proxy = SettingsGroup {
        key: "proxy".to_string(),
        label: "Proxy".to_string(),
        fields: vec![field("proxyType")],
        collapsed: true,
    };
    let groups = EditorSkeleton {
        // Filled out of order on purpose: the order is the skeleton's.
        proxy: Some(proxy),
        advanced: vec![field("connectTimeoutSecs")],
        options: vec![
            options_group("rdp", "RDP", vec![field("securityMode")]),
            environment_group(vec![field("env")]),
        ],
        authentication: vec![field("username")],
        connection: vec![field("host")],
    }
    .into_groups();
    assert_eq!(
        layout(&groups),
        [
            ("connection", "Connection", false),
            ("authentication", "Authentication", false),
            ("rdp", "RDP options", false),
            ("environment", "Environment", false),
            ("advanced", "Advanced", true),
            ("proxy", "Proxy", true),
        ]
    );
}

#[test]
fn empty_groups_are_left_out() {
    let groups = EditorSkeleton {
        connection: vec![field("port")],
        options: vec![options_group("serial", "Serial", Vec::new())],
        ..Default::default()
    }
    .into_groups();
    assert_eq!(layout(&groups), [("connection", "Connection", false)]);
}

#[test]
fn fields_keep_their_keys_and_order() {
    let schema = EditorSkeleton {
        connection: vec![field("host"), field("port")],
        ..Default::default()
    }
    .into_schema();
    let keys: Vec<&str> = schema.groups[0]
        .fields
        .iter()
        .map(|f| f.key.as_str())
        .collect();
    assert_eq!(keys, ["host", "port"]);
}
