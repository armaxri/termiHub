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

/// Every built-in type's editor layout and a saved config of it (#9102),
/// each compiled with its backend's feature. The shared helpers serve only
/// some types in a single-feature build.
#[cfg(any(
    feature = "ssh",
    feature = "telnet",
    feature = "ftp",
    feature = "serial",
    feature = "local-shell",
    feature = "wsl",
    feature = "docker",
    feature = "vnc",
    feature = "rdp-sidecar"
))]
#[cfg_attr(
    not(all(
        feature = "ssh",
        feature = "telnet",
        feature = "ftp",
        feature = "serial",
        feature = "local-shell",
        feature = "wsl",
        feature = "docker",
        feature = "vnc",
        feature = "rdp-sidecar"
    )),
    allow(dead_code)
)]
mod built_in_types {
    use super::*;

    /// One group as the layout tests compare it: key, label, collapsed.
    type Group = (&'static str, &'static str, bool);

    const CONNECTION: Group = ("connection", "Connection", false);
    const AUTHENTICATION: Group = ("authentication", "Authentication", false);
    const ENVIRONMENT: Group = ("environment", "Environment", false);
    const ADVANCED: Group = ("advanced", "Advanced", true);
    const PROXY: Group = ("proxy", "Proxy", true);

    fn assert_layout(schema: &SettingsSchema, expected: &[Group]) {
        assert_eq!(layout(&schema.groups), expected);
    }

    /// Every key of a saved config is still a field of the schema, the schema
    /// accepts the config, and no field key was renamed or dropped (#9102):
    /// moving groups must never orphan a saved setting.
    fn assert_saved_config_loads(
        schema: &SettingsSchema,
        saved: &serde_json::Value,
        keys: &[&str],
    ) {
        let schema_keys: Vec<&str> = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .map(|f| f.key.as_str())
            .collect();
        let mut sorted = schema_keys.clone();
        sorted.sort_unstable();
        let mut expected = keys.to_vec();
        expected.sort_unstable();
        assert_eq!(sorted, expected, "the schema's field keys changed");
        for key in saved.as_object().expect("a settings object").keys() {
            assert!(
                schema_keys.contains(&key.as_str()),
                "saved key {key} is not a field"
            );
        }
        let errors = crate::connection::validation::validate_settings(schema, saved);
        assert!(errors.is_empty(), "{errors:?}");
    }

    #[cfg(feature = "ssh")]
    #[test]
    fn ssh_follows_the_skeleton_and_loads_saved_settings() {
        use crate::backends::ssh::{parse_ssh_settings, Ssh};
        use crate::connection::ConnectionType;
        let schema = Ssh::default().settings_schema();
        assert_layout(&schema, &[CONNECTION, AUTHENTICATION, ADVANCED, PROXY]);
        let saved = serde_json::json!({
            "host": "server.example.com", "port": 2222, "username": "deploy",
            "authMethod": "key", "keyPath": "~/.ssh/id_ed25519", "savePassword": false,
            "shell": "zsh", "enableX11Forwarding": false, "connectTimeoutSecs": 15,
            "keepaliveIntervalSecs": 30, "keepaliveMaxCount": 3,
            "env": [{ "key": "LANG", "value": "C.UTF-8" }],
            "initialCommand": "cd /srv", "shellIntegration": false, "autoReconnect": true,
            "onReconnectCommand": "tmux attach", "proxyType": "none"
        });
        assert_saved_config_loads(
            &schema,
            &saved,
            &[
                "host",
                "port",
                "username",
                "authMethod",
                "password",
                "keyPath",
                "savePassword",
                "shell",
                "enableX11Forwarding",
                "x11Untrusted",
                "x11UntrustedTimeoutMins",
                "x11FallbackForwarding",
                "connectTimeoutSecs",
                "keepaliveIntervalSecs",
                "keepaliveMaxCount",
                "env",
                "initialCommand",
                "shellIntegration",
                "autoReconnect",
                "onReconnectCommand",
                "proxyType",
                "proxyHost",
                "proxyPort",
                "proxyUsername",
                "proxyPassword",
            ],
        );
        let config = parse_ssh_settings(&saved);
        assert_eq!(config.host, "server.example.com");
        assert_eq!(config.port, 2222);
        assert_eq!(config.connect_timeout_secs, Some(15));
    }

    #[cfg(feature = "telnet")]
    #[test]
    fn telnet_follows_the_skeleton_and_loads_saved_settings() {
        use crate::backends::telnet::Telnet;
        use crate::config::TelnetConfig;
        use crate::connection::ConnectionType;
        let schema = Telnet::new().settings_schema();
        assert_layout(
            &schema,
            &[
                CONNECTION,
                AUTHENTICATION,
                ("telnet", "Telnet options", false),
                ADVANCED,
            ],
        );
        let saved = serde_json::json!({
            "host": "192.168.1.1", "port": 2323, "connectTimeoutSecs": 20,
            "terminalType": "vt100", "inputMode": "line", "autoReconnect": true,
            "authMethod": "password", "username": "admin", "savePassword": true,
            "loginPrompt": "login:", "passwordPrompt": "Password:", "autoLoginTimeoutSecs": 15
        });
        assert_saved_config_loads(
            &schema,
            &saved,
            &[
                "host",
                "port",
                "connectTimeoutSecs",
                "terminalType",
                "inputMode",
                "autoReconnect",
                "authMethod",
                "username",
                "password",
                "savePassword",
                "loginPrompt",
                "passwordPrompt",
                "autoLoginTimeoutSecs",
            ],
        );
        let config: TelnetConfig = serde_json::from_value(saved).expect("saved telnet loads");
        assert_eq!(config.port, 2323);
        assert_eq!(config.connect_timeout_secs, Some(20));
    }

    #[cfg(feature = "ftp")]
    #[test]
    fn ftp_follows_the_skeleton_and_loads_saved_settings() {
        use crate::backends::ftp::Ftp;
        use crate::config::FtpConfig;
        use crate::connection::ConnectionType;
        let schema = Ftp::new().settings_schema();
        assert_layout(
            &schema,
            &[
                CONNECTION,
                AUTHENTICATION,
                ("ftp", "FTP options", false),
                ADVANCED,
            ],
        );
        let saved = serde_json::json!({
            "host": "ftp.example.com", "port": 990, "tlsMode": "implicit", "anonymous": false,
            "username": "user", "mode": "passive", "transferType": "binary",
            "initialDirectory": "/pub", "connectTimeoutSecs": 45, "keepAliveSecs": 60
        });
        assert_saved_config_loads(
            &schema,
            &saved,
            &[
                "host",
                "port",
                "tlsMode",
                "tlsWarning",
                "anonymous",
                "username",
                "password",
                "savePassword",
                "mode",
                "transferType",
                "initialDirectory",
                "connectTimeoutSecs",
                "keepAliveSecs",
            ],
        );
        let config: FtpConfig = serde_json::from_value(saved).expect("saved ftp loads");
        assert_eq!(config.port, 990);
    }

    #[cfg(feature = "serial")]
    #[test]
    fn serial_follows_the_skeleton_and_loads_saved_settings() {
        use crate::backends::serial::Serial;
        use crate::config::SerialConfig;
        use crate::connection::ConnectionType;
        let schema = Serial::new().settings_schema();
        assert_layout(
            &schema,
            &[
                CONNECTION,
                ("serial", "Serial options", false),
                ("lineSettings", "Line settings", true),
                ADVANCED,
            ],
        );
        let saved = serde_json::json!({
            "port": "/dev/ttyUSB0", "baudRate": "9600", "localEcho": true, "autoReconnect": true,
            "dataBits": "7", "parity": "even", "stopBits": "2", "flowControl": "hardware"
        });
        assert_saved_config_loads(
            &schema,
            &saved,
            &[
                "port",
                "baudRate",
                "localEcho",
                "autoReconnect",
                "dataBits",
                "parity",
                "stopBits",
                "flowControl",
            ],
        );
        let config: SerialConfig = serde_json::from_value(saved).expect("saved serial loads");
        assert_eq!(config.baud_rate, 9600);
        assert_eq!(config.data_bits, 7);
    }

    #[cfg(feature = "local-shell")]
    #[test]
    fn local_shell_follows_the_skeleton_and_loads_saved_settings() {
        use crate::backends::local_shell::local_shell_settings_schema;
        let schema = local_shell_settings_schema(&["bash".to_string()], Some("bash"), |_| None);
        assert_layout(
            &schema,
            &[CONNECTION, ("shell", "Shell options", false), ENVIRONMENT],
        );
        let saved = serde_json::json!({
            "shell": "bash", "startingDirectory": "~/src", "initialCommand": "ls",
            "shellIntegration": false, "envVars": [{ "key": "A", "value": "1" }]
        });
        assert_saved_config_loads(
            &schema,
            &saved,
            &[
                "shell",
                "customShellPath",
                "startingDirectory",
                "initialCommand",
                "shellIntegration",
                "envVars",
            ],
        );
    }

    // `backends` holds the WSL schema off Windows only alongside another
    // backend, as in an `--all-features` run.
    #[cfg(all(feature = "wsl", any(windows, feature = "local-shell")))]
    #[test]
    fn wsl_follows_the_skeleton_and_loads_saved_settings() {
        use crate::backends::wsl_schema::settings_schema;
        use crate::config::WslConfig;
        let schema = settings_schema(&["Ubuntu".to_string()]);
        assert_layout(
            &schema,
            &[CONNECTION, ("wsl", "WSL options", false), ENVIRONMENT],
        );
        let saved = serde_json::json!({
            "distribution": "Ubuntu", "user": "root", "startingDirectory": "/home/me",
            "initialCommand": "ls",
            "shellIntegration": true, "env": [{ "key": "A", "value": "1" }]
        });
        assert_saved_config_loads(
            &schema,
            &saved,
            &[
                "distribution",
                "user",
                "startingDirectory",
                "initialCommand",
                "shellIntegration",
                "env",
            ],
        );
        // The environment list is read by the WSL backend itself, not this struct.
        let mut core = saved.clone();
        if let Some(o) = core.as_object_mut() {
            o.remove("env");
        }
        let config: WslConfig = serde_json::from_value(core).expect("saved wsl loads");
        assert_eq!(config.distribution, "Ubuntu");
        assert_eq!(config.user.as_deref(), Some("root"));
    }

    #[cfg(feature = "docker")]
    #[test]
    fn docker_follows_the_skeleton_and_loads_saved_settings() {
        use crate::backends::docker::Docker;
        use crate::config::DockerConfig;
        use crate::connection::ConnectionType;
        let schema = Docker::new().settings_schema();
        assert_layout(
            &schema,
            &[CONNECTION, ("docker", "Docker options", false), ENVIRONMENT],
        );
        let saved = serde_json::json!({
            "containerMode": "new", "image": "ubuntu:24.04", "runtime": "auto", "shell": "bash",
            "user": "1000:1000", "workingDirectory": "/work", "initialCommand": "ls",
            "shellIntegration": false, "removeOnExit": true,
            "envVars": [{ "key": "A", "value": "1" }],
            "volumes": [{ "hostPath": "/tmp", "containerPath": "/tmp", "readOnly": false }]
        });
        assert_saved_config_loads(
            &schema,
            &saved,
            &[
                "containerMode",
                "image",
                "runtime",
                "existingContainer",
                "composeService",
                "shell",
                "user",
                "workingDirectory",
                "initialCommand",
                "shellIntegration",
                "removeOnExit",
                "envVars",
                "volumes",
            ],
        );
        let config: DockerConfig = serde_json::from_value(saved).expect("saved docker loads");
        assert_eq!(config.image, "ubuntu:24.04");
        assert_eq!(config.user.as_deref(), Some("1000:1000"));
    }

    /// The graphical options groups between Authentication and Advanced.
    #[cfg(any(feature = "vnc", feature = "rdp-sidecar"))]
    const DISPLAY: Group = ("display", "Display", false);
    #[cfg(any(feature = "vnc", feature = "rdp-sidecar"))]
    const FEATURES: Group = ("features", "Features", false);

    #[cfg(feature = "vnc")]
    #[test]
    fn vnc_follows_the_skeleton_and_loads_saved_settings() {
        use crate::backends::vnc::{vnc_settings_schema, VncConfig};
        let schema = vnc_settings_schema();
        assert_layout(
            &schema,
            &[
                CONNECTION,
                AUTHENTICATION,
                DISPLAY,
                FEATURES,
                ("vnc", "VNC options", false),
                ("fileTransfer", "File transfer", false),
                ADVANCED,
                PROXY,
            ],
        );
        let saved = serde_json::json!({
            "host": "vnc.example.com", "port": 5901, "username": "me", "savePassword": false,
            "scaleMode": "fit", "viewOnly": false, "clipboardSync": true, "autoReconnect": true,
            "connectTimeoutSecs": 40, "preferredEncoding": "zrle", "showRemoteCursor": true,
            "fileTransfer": false, "proxyType": "none"
        });
        let keys: Vec<&str> = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .map(|f| f.key.as_str())
            .collect();
        assert_saved_config_loads(&schema, &saved, &keys);
        let config = VncConfig::from_settings(saved).expect("saved vnc loads");
        assert_eq!(config.port, 5901);
    }

    #[cfg(feature = "rdp-sidecar")]
    #[test]
    fn rdp_follows_the_skeleton_and_loads_saved_settings() {
        use crate::backends::rdp_sidecar::config::{rdp_settings_schema, RdpConfig};
        let schema = rdp_settings_schema();
        assert_layout(
            &schema,
            &[
                CONNECTION,
                AUTHENTICATION,
                DISPLAY,
                FEATURES,
                ("rdp", "RDP options", false),
                ADVANCED,
                PROXY,
            ],
        );
        let saved = serde_json::json!({
            "host": "rdp.example.com", "port": 3390, "username": "me", "domain": "CORP",
            "savePassword": false, "scaleMode": "fit", "viewOnly": false, "clipboardSync": true,
            "autoReconnect": true, "connectTimeoutSecs": 40, "securityMode": "auto",
            "proxyType": "none"
        });
        let keys: Vec<&str> = schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .map(|f| f.key.as_str())
            .collect();
        assert_saved_config_loads(&schema, &saved, &keys);
        let config = RdpConfig::from_settings(saved).expect("saved rdp loads");
        assert_eq!(config.port, 3390);
    }
}
