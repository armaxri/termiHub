//! Settings schema for the telnet connection type (rendered by `DynamicForm`).

use crate::config::DEFAULT_TELNET_CONNECT_TIMEOUT_SECS;
use crate::connection::editor_skeleton::{options_group, EditorSkeleton};
use crate::connection::placeholder::{default_placeholder, example_placeholder};
use crate::connection::save_password::{
    SAVE_PASSWORD_DESCRIPTION, SAVE_PASSWORD_KEY, SAVE_PASSWORD_LABEL,
};
use crate::connection::{Condition, FieldType, SelectOption, SettingsField, SettingsSchema};
use crate::util::quote_name::quote_name;

use super::auto_login::{
    DEFAULT_AUTO_LOGIN_TIMEOUT_SECS, DEFAULT_LOGIN_PROMPT, DEFAULT_PASSWORD_PROMPT,
};
use super::negotiation::{InputMode, DEFAULT_TERMINAL_TYPE};
use super::AUTH_METHOD_AUTO_LOGIN;

/// Help text shown on the auto-login fields: telnet is unencrypted.
const CLEARTEXT_WARNING: &str = "Warning: telnet is unencrypted. The username and password are \
     sent in cleartext and can be read by anyone on the network path. Only use auto-login on \
     trusted networks, and prefer SSH where the device supports it.";

/// A field with every optional property unset.
fn field(key: &str, label: &str, field_type: FieldType) -> SettingsField {
    SettingsField {
        key: key.to_string(),
        label: label.to_string(),
        description: None,
        help_text: None,
        field_type,
        required: false,
        default: None,
        placeholder: None,
        supports_env_expansion: false,
        supports_tilde_expansion: false,
        visible_when: None,
    }
}

/// Visible only when auto-login is selected.
fn when_auto_login() -> Option<Condition> {
    Some(Condition {
        field: "authMethod".to_string(),
        equals: serde_json::json!(AUTH_METHOD_AUTO_LOGIN),
        ..Default::default()
    })
}

/// The telnet settings schema in the shared editor skeleton (#9102):
/// Connection (host, port), Authentication (optional auto-login), Telnet
/// options (input mode) and a collapsed Advanced group (connect timeout,
/// auto-reconnect, terminal type).
pub(super) fn settings_schema() -> SettingsSchema {
    EditorSkeleton {
        connection: connection_fields(),
        authentication: authentication_fields(),
        options: vec![options_group("telnet", "Telnet", vec![input_mode_field()])],
        advanced: vec![
            connect_timeout_field(),
            auto_reconnect_field(),
            terminal_type_field(),
        ],
        ..Default::default()
    }
    .into_schema()
}

fn connection_fields() -> Vec<SettingsField> {
    vec![
        SettingsField {
            required: true,
            placeholder: example_placeholder("192.168.1.1"),
            supports_env_expansion: true,
            ..field("host", "Host", FieldType::Text)
        },
        SettingsField {
            required: true,
            default: Some(serde_json::json!(23)),
            ..field("port", "Port", FieldType::Port)
        },
    ]
}

fn connect_timeout_field() -> SettingsField {
    SettingsField {
        description: Some("Seconds to wait for the TCP connection before giving up".to_string()),
        help_text: Some(format!(
            "Bounds how long a connection to an unreachable host blocks before \
                     failing. Leave empty to use the default \
                     ({DEFAULT_TELNET_CONNECT_TIMEOUT_SECS} s)."
        )),
        placeholder: default_placeholder(DEFAULT_TELNET_CONNECT_TIMEOUT_SECS, Some("s")),
        ..field(
            "connectTimeoutSecs",
            "Connect timeout (s)",
            FieldType::Number {
                min: Some(1.0),
                max: Some(300.0),
            },
        )
    }
}

fn terminal_type_field() -> SettingsField {
    SettingsField {
        description: Some("Terminal type reported to the server".to_string()),
        help_text: Some(format!(
            "Sent when the server asks for the terminal type (TERMINAL-TYPE, \
                     RFC 1091); it usually becomes TERM on the remote side. Use \"vt100\" \
                     for older devices that do not know {DEFAULT_TERMINAL_TYPE}.",
            DEFAULT_TERMINAL_TYPE = quote_name(&DEFAULT_TERMINAL_TYPE)
        )),
        default: Some(serde_json::json!(DEFAULT_TERMINAL_TYPE)),
        placeholder: default_placeholder(DEFAULT_TERMINAL_TYPE, None),
        ..field("terminalType", "Terminal type", FieldType::Text)
    }
}

/// The telnet "Auto-reconnect" switch (#5390): **off by default** — retrying a
/// closed telnet session is opt-in per connection.
fn auto_reconnect_field() -> SettingsField {
    SettingsField {
        description: Some("Retry a dropped connection with backoff into the same tab".to_string()),
        help_text: Some(
            "Off by default. When on, termiHub re-establishes a dropped telnet \
             connection with a growing pause (up to 10 attempts, pauses of at most \
             30 s) instead of showing the manual reconnect prompt. The remote session \
             is not preserved: the reconnect opens a fresh telnet session (and runs \
             auto-login again when it is set up). Stop the retry with Cancel on the \
             reconnect strip."
                .to_string(),
        ),
        default: Some(serde_json::json!(
            crate::connection::auto_reconnect_default_for("telnet")
        )),
        ..field(
            crate::connection::AUTO_RECONNECT_KEY,
            "Auto-reconnect",
            FieldType::Boolean,
        )
    }
}

fn input_mode_field() -> SettingsField {
    SettingsField {
        description: Some("How typed input is echoed and sent".to_string()),
        help_text: Some(
            "Character: every keystroke is sent immediately and the server echoes it \
             (accepts the server's ECHO and SUPPRESS-GO-AHEAD options). Right for \
             almost every server and network device.\n\nLine: termiHub echoes and \
             edits the line locally (Backspace, Ctrl+U) and sends it on Enter. Use \
             this for line-oriented devices that never echo. While the server echoes \
             (for example at a password prompt) keystrokes are passed straight \
             through."
                .to_string(),
        ),
        default: Some(serde_json::json!(InputMode::CHARACTER)),
        ..field(
            "inputMode",
            "Input mode",
            FieldType::Select {
                options: vec![
                    SelectOption {
                        value: InputMode::CHARACTER.to_string(),
                        label: "Character (server echo)".to_string(),
                        description: None,
                    },
                    SelectOption {
                        value: InputMode::LINE.to_string(),
                        label: "Line (local echo & editing)".to_string(),
                        description: None,
                    },
                ],
            },
        )
    }
}

fn authentication_fields() -> Vec<SettingsField> {
    vec![
        SettingsField {
            description: Some("How to log in after connecting".to_string()),
            help_text: Some(format!(
                "Manual: type your credentials in the terminal.\n\nAuto-login: termiHub \
                     types the username and password for you when the login and password \
                     prompts appear. If a prompt does not appear in time, auto-login stops \
                     and the session stays interactive.\n\n{CLEARTEXT_WARNING}"
            )),
            default: Some(serde_json::json!("none")),
            ..field(
                "authMethod",
                "Method",
                FieldType::Select {
                    options: vec![
                        SelectOption {
                            value: "none".to_string(),
                            label: "Manual".to_string(),
                            description: None,
                        },
                        SelectOption {
                            value: AUTH_METHOD_AUTO_LOGIN.to_string(),
                            label: "Auto-login (username & password)".to_string(),
                            description: None,
                        },
                    ],
                },
            )
        },
        SettingsField {
            description: Some("Sent at the login prompt".to_string()),
            help_text: Some(format!(
                "Leave empty for devices that only ask for a password.\n\n\
                     {CLEARTEXT_WARNING}"
            )),
            supports_env_expansion: true,
            visible_when: when_auto_login(),
            ..field("username", "Username", FieldType::Text)
        },
        SettingsField {
            description: Some("Sent at the password prompt".to_string()),
            help_text: Some(format!(
                "Kept in saved passwords when {SAVE_PASSWORD_LABEL} is on, never \
                     in the connection file. Leave empty to be asked when connecting.\n\n\
                     {CLEARTEXT_WARNING}",
                SAVE_PASSWORD_LABEL = quote_name(&SAVE_PASSWORD_LABEL)
            )),
            visible_when: when_auto_login(),
            ..field("password", "Password", FieldType::Password)
        },
        SettingsField {
            description: Some(SAVE_PASSWORD_DESCRIPTION.to_string()),
            help_text: Some(
                "When enabled, termiHub adds the password to saved passwords \
                     (Settings ▸ Passwords) so you are not asked on every \
                     connection. The password is never written to the connection file."
                    .to_string(),
            ),
            default: Some(serde_json::json!(false)),
            visible_when: when_auto_login(),
            ..field(SAVE_PASSWORD_KEY, SAVE_PASSWORD_LABEL, FieldType::Boolean)
        },
        SettingsField {
            description: Some(
                "Text that ends the login prompt; separate alternatives with |".to_string(),
            ),
            help_text: Some(prompt_help(DEFAULT_LOGIN_PROMPT)),
            placeholder: default_placeholder(prompt_list_text(DEFAULT_LOGIN_PROMPT), None),
            visible_when: when_auto_login(),
            ..field("loginPrompt", "Login prompt", FieldType::Text)
        },
        SettingsField {
            description: Some(
                "Text that ends the password prompt; separate alternatives with |".to_string(),
            ),
            help_text: Some(prompt_help(DEFAULT_PASSWORD_PROMPT)),
            placeholder: default_placeholder(prompt_list_text(DEFAULT_PASSWORD_PROMPT), None),
            visible_when: when_auto_login(),
            ..field("passwordPrompt", "Password prompt", FieldType::Text)
        },
        SettingsField {
            description: Some("Seconds to wait for each prompt".to_string()),
            help_text: Some(format!(
                "If the expected prompt does not appear within this time, auto-login \
                     stops and the session stays interactive. Leave empty to use the \
                     default ({DEFAULT_AUTO_LOGIN_TIMEOUT_SECS} s)."
            )),
            placeholder: default_placeholder(DEFAULT_AUTO_LOGIN_TIMEOUT_SECS, Some("s")),
            visible_when: when_auto_login(),
            ..field(
                "autoLoginTimeoutSecs",
                "Prompt timeout (s)",
                FieldType::Number {
                    min: Some(1.0),
                    max: Some(300.0),
                },
            )
        },
    ]
}

/// A `|`-separated prompt list as the editor shows it, with spaces around
/// each `|` so the alternatives read apart: `login: | username:`.
fn prompt_list_text(prompts: &str) -> String {
    prompts
        .split('|')
        .map(str::trim)
        .collect::<Vec<_>>()
        .join(" | ")
}

/// Help for a prompt field. The field has no schema default (#10238): it
/// stays empty and the backend falls back to `default`, which the help and
/// the `Default (…)` placeholder both name.
fn prompt_help(default: &str) -> String {
    format!(
        "Case-insensitive. Matched against the end of the server output. Leave \
         empty to use the default ({}).",
        prompt_list_text(default)
    )
}
