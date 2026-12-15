//! The WSL connection type's settings schema and capabilities (#6663).
//!
//! The WSL backend (`backends::wsl`) only compiles and registers on Windows,
//! but its schema is plain data: this module builds it on every platform from
//! a given distribution list, so the desktop's golden connection-type fixture
//! (`app/src-tauri/src/ipc_wire_fixtures.rs`) can serialise the real WSL form with
//! fixed distributions on the macOS/Linux machines that generate it.

use crate::connection::{
    Capabilities, FieldType, FilePathKind, SelectOption, SettingsField, SettingsGroup,
    SettingsSchema,
};

/// The WSL connection type's machine-readable identifier.
pub const TYPE_ID: &str = "wsl";
/// The WSL connection type's display name.
pub const DISPLAY_NAME: &str = "WSL";
/// The WSL connection type's icon identifier.
pub const ICON: &str = "wsl";

/// The WSL settings schema offering `distros` (the first is the default).
pub fn settings_schema(distros: &[String]) -> SettingsSchema {
    let distro_options: Vec<SelectOption> = distros
        .iter()
        .map(|d| SelectOption {
            value: d.clone(),
            label: d.clone(),
            description: None,
        })
        .collect();

    SettingsSchema {
        groups: vec![SettingsGroup {
            collapsed: false,
            key: "wsl".to_string(),
            label: "WSL".to_string(),
            fields: vec![
                SettingsField {
                    key: "distribution".to_string(),
                    label: "Distribution".to_string(),
                    description: None,
                    help_text: None,
                    field_type: FieldType::Select {
                        options: distro_options,
                    },
                    required: true,
                    default: distros.first().map(|d| serde_json::json!(d)),
                    placeholder: None,
                    supports_env_expansion: false,
                    supports_tilde_expansion: false,
                    visible_when: None,
                },
                SettingsField {
                    key: "startingDirectory".to_string(),
                    label: "Starting directory".to_string(),
                    description: Some(
                        "Directory to start the shell in (defaults to home)".to_string(),
                    ),
                    help_text: None,
                    field_type: FieldType::FilePath {
                        kind: FilePathKind::Directory,
                    },
                    required: false,
                    default: None,
                    placeholder: Some("~ (home directory)".to_string()),
                    // WSL paths are literal: values are handed to `wsl --cd`
                    // and resolved by the Linux guest, so host-side `~` /
                    // `${VAR}` expansion (which resolves against the Windows
                    // host) would corrupt a valid Linux path. See
                    // `docs/architecture/core.md#wsl-settings-are-literal`.
                    supports_env_expansion: false,
                    supports_tilde_expansion: false,
                    visible_when: None,
                },
                SettingsField {
                    key: "initialCommand".to_string(),
                    label: "Initial command".to_string(),
                    description: Some("Command to run after the shell starts".to_string()),
                    help_text: None,
                    field_type: FieldType::Text,
                    required: false,
                    default: None,
                    placeholder: None,
                    // Literal: passed verbatim to the WSL guest (see startingDirectory).
                    supports_env_expansion: false,
                    supports_tilde_expansion: false,
                    visible_when: None,
                },
                SettingsField {
                    key: "shellIntegration".to_string(),
                    label: "Command marks (shell hook)".to_string(),
                    description: Some(
                        "Type a small hook into the distribution's shell for command marks (OSC 133)"
                            .to_string(),
                    ),
                    help_text: Some(concat!(
                        "The file browser follows the shell's current directory without ",
                        "this: termiHub reads it from the shell's process inside the ",
                        "distribution, and nothing is typed into your shell.\n\n",
                        "Turn this on for command marks — jumping between prompts, ",
                        "selecting or copying a command's output, and the success/failure ",
                        "marker next to each finished command. termiHub then types a ",
                        "`source` line into bash or zsh once the prompt is up; that line and ",
                        "a short notice stay visible, and the hook stays in the shell: it is ",
                        "in the shell's history, its functions show up in `set`, and ",
                        "PROMPT_COMMAND / precmd and PS1 are extended (bash also gets ",
                        "`shopt -s checkwinsize`).\n\n",
                        "WSL connections saved while this was on by default were switched ",
                        "off once when you updated; turn it back on here if you want it.",
                    ).to_string()),
                    field_type: FieldType::Boolean,
                    required: false,
                    default: Some(serde_json::json!(false)),
                    placeholder: None,
                    supports_env_expansion: false,
                    supports_tilde_expansion: false,
                    visible_when: None,
                },
                SettingsField {
                    key: "env".to_string(),
                    label: "Environment variables".to_string(),
                    description: Some(
                        "Additional environment variables for the WSL shell".to_string(),
                    ),
                    help_text: Some(concat!(
                        "These are set in the Win32 environment of `wsl.exe` and shared into ",
                        "the Linux side by adding their names to `WSLENV`, so they are present ",
                        "in the distribution's shell. Values cross verbatim (no path ",
                        "translation).",
                    ).to_string()),
                    field_type: FieldType::KeyValueList,
                    required: false,
                    default: None,
                    placeholder: None,
                    // Literal: values cross into the guest verbatim via WSLENV.
                    supports_env_expansion: false,
                    supports_tilde_expansion: false,
                    visible_when: None,
                },
            ],
        }],
    }
}

/// The WSL connection type's capabilities.
pub fn capabilities() -> Capabilities {
    Capabilities {
        // A WSL distribution is Linux with `/proc`, monitored via
        // `wsl.exe -d <distro>` (#3182).
        monitoring: true,
        file_browser: true,
        graphical: false,
        resize: true,
        persistent: true,
        terminal: true,
        // WSL has no port-forwarding mechanism.
        tunneling: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_distribution_is_the_default_and_options_follow_the_list() {
        let distros = vec!["Ubuntu-24.04".to_string(), "Debian".to_string()];
        let schema = settings_schema(&distros);
        let field = &schema.groups[0].fields[0];
        assert_eq!(field.key, "distribution");
        assert_eq!(field.default, Some(serde_json::json!("Ubuntu-24.04")));
        let FieldType::Select { options } = &field.field_type else {
            panic!("distribution is a select");
        };
        let values: Vec<&str> = options.iter().map(|o| o.value.as_str()).collect();
        assert_eq!(values, ["Ubuntu-24.04", "Debian"]);
    }

    #[test]
    fn no_distributions_leaves_the_select_empty_without_a_default() {
        let schema = settings_schema(&[]);
        let field = &schema.groups[0].fields[0];
        assert_eq!(field.default, None);
        assert!(matches!(&field.field_type, FieldType::Select { options } if options.is_empty()));
    }
}
