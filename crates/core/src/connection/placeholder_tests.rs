//! Tests for the placeholder rule (#9103), including the guard that runs it
//! over every backend's settings schema.

use super::*;
use crate::connection::schema::{FieldType, SettingsSchema};

fn field(placeholder: Option<&str>, default: Option<serde_json::Value>) -> SettingsField {
    SettingsField {
        key: "k".to_string(),
        label: "K".to_string(),
        description: None,
        help_text: None,
        field_type: FieldType::Text,
        required: false,
        default,
        placeholder: placeholder.map(str::to_string),
        supports_env_expansion: false,
        supports_tilde_expansion: false,
        visible_when: None,
    }
}

#[test]
fn helpers_build_the_three_forms() {
    assert_eq!(
        example_placeholder("server.example.com").as_deref(),
        Some("e.g. server.example.com")
    );
    assert_eq!(
        default_placeholder(10, Some("s")).as_deref(),
        Some("Default (10 s)")
    );
    assert_eq!(
        default_placeholder("xterm", None).as_deref(),
        Some("Default (xterm)")
    );
    assert_eq!(
        blank_placeholder("login shell").as_deref(),
        Some("Blank: login shell")
    );
}

#[test]
fn bare_values_are_violations() {
    for bare in ["root", "example.com", "45", "~ (home directory)", "None"] {
        assert!(
            placeholder_violation(&field(Some(bare), None)).is_some(),
            "{bare} must be rejected"
        );
    }
}

#[test]
fn a_placeholder_equal_to_the_default_is_a_violation() {
    let f = field(Some("xterm"), Some(serde_json::json!("xterm")));
    assert!(placeholder_violation(&f).is_some());
}

#[test]
fn prefixed_forms_pass() {
    assert!(placeholder_violation(&field(None, None)).is_none());
    assert!(
        placeholder_violation(&field(example_placeholder("deploy").as_deref(), None)).is_none()
    );
    assert!(placeholder_violation(&field(blank_placeholder("home").as_deref(), None)).is_none());
    assert!(placeholder_violation(&field(Some("e.g. "), None)).is_some());
}

#[test]
fn default_form_must_name_the_schema_default() {
    let json = |v| Some(serde_json::json!(v));
    let ok = field(default_placeholder(30, Some("s")).as_deref(), json(30));
    assert!(placeholder_violation(&ok).is_none());
    let unitless = field(default_placeholder(2, None).as_deref(), json(2));
    assert!(placeholder_violation(&unitless).is_none());
    let wrong = field(default_placeholder(45, Some("s")).as_deref(), json(30));
    assert!(placeholder_violation(&wrong).is_some());
    let prefix_only = field(Some("Default (300 s)"), json(30));
    assert!(placeholder_violation(&prefix_only).is_some());
}

#[test]
fn backend_default_must_be_stated_in_the_help() {
    let mut f = field(default_placeholder(45, Some("s")).as_deref(), None);
    assert!(placeholder_violation(&f).is_some());
    f.help_text = Some("Leave empty to use the default (45 s).".to_string());
    assert!(placeholder_violation(&f).is_none());
}

/// Every schema the editor can show, from every backend compiled in.
// Each push is gated on its backend feature, so a `vec![]` literal cannot hold them.
#[allow(clippy::vec_init_then_push)]
fn all_schemas() -> Vec<(&'static str, SettingsSchema)> {
    #[allow(unused_imports)]
    use crate::connection::ConnectionType;
    #[allow(unused_mut)]
    let mut schemas: Vec<(&'static str, SettingsSchema)> = Vec::new();
    #[cfg(feature = "local-shell")]
    schemas.push((
        "local",
        crate::backends::local_shell::LocalShell::new().settings_schema(),
    ));
    #[cfg(feature = "serial")]
    schemas.push((
        "serial",
        crate::backends::serial::Serial::new().settings_schema(),
    ));
    #[cfg(feature = "ssh")]
    schemas.push(("ssh", crate::backends::ssh::Ssh::new().settings_schema()));
    #[cfg(feature = "telnet")]
    schemas.push((
        "telnet",
        crate::backends::telnet::Telnet::new().settings_schema(),
    ));
    #[cfg(feature = "docker")]
    schemas.push((
        "docker",
        crate::backends::docker::Docker::new().settings_schema(),
    ));
    #[cfg(feature = "ftp")]
    schemas.push(("ftp", crate::backends::ftp::Ftp::new().settings_schema()));
    #[cfg(feature = "vnc")]
    schemas.push(("vnc", crate::backends::vnc::Vnc::new().settings_schema()));
    #[cfg(feature = "rdp-sidecar")]
    schemas.push((
        "rdp",
        crate::backends::rdp_sidecar::SidecarRdp::new().settings_schema(),
    ));
    // `backends` (and so `wsl_schema`) only exists when some backend is
    // compiled in; `wsl` alone off Windows builds no backend module.
    #[cfg(all(
        feature = "wsl",
        any(
            feature = "local-shell",
            feature = "serial",
            feature = "telnet",
            feature = "ssh",
            feature = "docker",
            windows,
            feature = "ftp",
            feature = "mock-remote-desktop",
            feature = "vnc",
            feature = "rdp-sidecar"
        )
    ))]
    {
        use crate::session::shell::WslDistroList;
        for list in [
            WslDistroList::Listed(vec!["Ubuntu".to_string()]),
            WslDistroList::Unreadable("wsl.exe missing".to_string()),
        ] {
            schemas.push((
                "wsl",
                crate::backends::wsl_schema::settings_schema_for(&list),
            ));
        }
    }
    schemas
}

/// The guard (#9103): no schema field shows a bare plausible value as its
/// placeholder. Each is `e.g. …`, `Blank: …`, or a `Default (…)` that
/// names the field's real default.
#[test]
fn every_schema_placeholder_follows_the_rule() {
    let violations: Vec<String> = all_schemas()
        .into_iter()
        .flat_map(|(type_id, schema)| {
            schema
                .groups
                .into_iter()
                .flat_map(|g| g.fields)
                .filter_map(move |f| placeholder_violation(&f).map(|v| format!("{type_id}: {v}")))
        })
        .collect();
    assert!(violations.is_empty(), "{violations:#?}");
}

/// Fields whose default lives in the backend show that very constant.
#[cfg(all(feature = "ssh", feature = "telnet"))]
#[test]
fn backend_default_placeholders_match_the_backend_constants() {
    use crate::config::*;
    use crate::connection::ConnectionType;
    let find = |schema: SettingsSchema, key: &str| {
        schema
            .groups
            .into_iter()
            .flat_map(|g| g.fields)
            .find(|f| f.key == key)
            .and_then(|f| f.placeholder)
            .unwrap_or_else(|| panic!("{key} has a placeholder"))
    };
    let ssh = || crate::backends::ssh::Ssh::new().settings_schema();
    let telnet = || crate::backends::telnet::Telnet::new().settings_schema();
    let cases = [
        (
            find(ssh(), "connectTimeoutSecs"),
            default_placeholder(DEFAULT_SSH_CONNECT_TIMEOUT_SECS, Some("s")),
        ),
        (
            find(ssh(), "keepaliveIntervalSecs"),
            default_placeholder(DEFAULT_SSH_KEEPALIVE_INTERVAL_SECS, Some("s")),
        ),
        (
            find(ssh(), "keepaliveMaxCount"),
            default_placeholder(DEFAULT_SSH_KEEPALIVE_MAX_COUNT, None),
        ),
        (
            find(telnet(), "connectTimeoutSecs"),
            default_placeholder(DEFAULT_TELNET_CONNECT_TIMEOUT_SECS, Some("s")),
        ),
    ];
    for (actual, expected) in cases {
        assert_eq!(Some(actual), expected);
    }
}
