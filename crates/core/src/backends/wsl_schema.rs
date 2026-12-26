//! The WSL connection type's settings schema and capabilities (#6663).
//!
//! The WSL backend (`backends::wsl`) only compiles and registers on Windows,
//! but its schema is plain data: this module builds it on every platform from
//! a given distribution list, so the desktop's golden connection-type fixture
//! (`app/src-tauri/src/ipc_wire_fixtures.rs`) can serialise the real WSL form with
//! fixed distributions on the macOS/Linux machines that generate it.

use crate::connection::editor_skeleton::{environment_group, options_group, EditorSkeleton};
use crate::connection::shared_fields;
use crate::connection::{
    Capabilities, FieldType, NoticeSeverity, SelectOption, SettingsField, SettingsSchema,
};
use crate::session::shell::WslDistroList;

/// The WSL connection type's machine-readable identifier.
pub const TYPE_ID: &str = "wsl";
/// The WSL connection type's display name.
pub const DISPLAY_NAME: &str = "WSL";
/// The WSL connection type's icon identifier.
pub const ICON: &str = "wsl";

/// Key of the notice shown when the distribution list could not be read
/// (#8848). The desktop form renders it with a Refresh action.
pub const LIST_UNREADABLE_NOTICE_KEY: &str = "distributionListUnreadable";

/// The WSL settings schema offering `distros` (the first is the default). An
/// empty list means no distribution is installed.
pub fn settings_schema(distros: &[String]) -> SettingsSchema {
    settings_schema_for(&WslDistroList::from_distros(distros.to_vec()))
}

/// The notice text for a distribution list that could not be read (#8848).
pub fn list_unreadable_message(reason: &str) -> String {
    let reason = reason.trim().trim_end_matches('.');
    format!(
        "termiHub couldn't list your WSL distributions: {reason}. Check that WSL works \
         (run wsl --status), then refresh, or type the distribution's name."
    )
}

/// The Distribution field(s) for `list` (#6991, #8848).
///
/// A known list offers a select (empty when none is installed, which the
/// desktop replaces with an install hint). An unreadable list must never
/// block a working distribution, so it shows a notice with the reason and
/// lets the user type the name in a text field; the connect-time not-found check still
/// catches a wrong one.
fn distribution_fields(list: &WslDistroList) -> Vec<SettingsField> {
    let field = |field_type, default, placeholder: Option<&str>| SettingsField {
        key: "distribution".to_string(),
        label: "Distribution".to_string(),
        description: None,
        help_text: None,
        field_type,
        required: true,
        default,
        placeholder: placeholder.map(str::to_string),
        supports_env_expansion: false,
        supports_tilde_expansion: false,
        visible_when: None,
    };
    match list {
        WslDistroList::Unreadable(reason) => vec![
            SettingsField {
                key: LIST_UNREADABLE_NOTICE_KEY.to_string(),
                label: String::new(),
                description: Some(list_unreadable_message(reason)),
                help_text: None,
                field_type: FieldType::Notice {
                    severity: NoticeSeverity::Warning,
                },
                required: false,
                default: None,
                placeholder: None,
                supports_env_expansion: false,
                supports_tilde_expansion: false,
                visible_when: None,
            },
            field(FieldType::Text, None, Some("e.g. Ubuntu")),
        ],
        WslDistroList::Listed(_) | WslDistroList::NoneInstalled => {
            let distros = list.installed().unwrap_or_default();
            let options = distros
                .iter()
                .map(|d| SelectOption {
                    value: d.clone(),
                    label: d.clone(),
                    description: None,
                })
                .collect();
            vec![field(
                FieldType::Select { options },
                distros.first().map(|d| serde_json::json!(d)),
                None,
            )]
        }
    }
}

/// The WSL settings schema for what listing the distributions found (#8848).
pub fn settings_schema_for(list: &WslDistroList) -> SettingsSchema {
    let options = vec![
        SettingsField {
            // WSL paths are literal: values are handed to `wsl --cd`
            // and resolved by the Linux guest, so host-side `~` /
            // `${VAR}` expansion (which resolves against the Windows
            // host) would corrupt a valid Linux path. See
            // `docs/architecture/core.md#wsl-settings-are-literal`.
            supports_env_expansion: false,
            supports_tilde_expansion: false,
            ..shared_fields::starting_directory("startingDirectory")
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
            help_text: Some(
                concat!(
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
                )
                .to_string(),
            ),
            field_type: FieldType::Boolean,
            required: false,
            default: Some(serde_json::json!(false)),
            placeholder: None,
            supports_env_expansion: false,
            supports_tilde_expansion: false,
            visible_when: None,
        },
    ];
    let environment = vec![SettingsField {
        help_text: Some(
            concat!(
                "These are set in the Win32 environment of `wsl.exe` and shared into ",
                "the Linux side by adding their names to `WSLENV`, so they are present ",
                "in the distribution's shell. Values cross verbatim (no path ",
                "translation).",
            )
            .to_string(),
        ),
        // Literal: values cross into the guest verbatim via WSLENV.
        supports_env_expansion: false,
        ..shared_fields::environment_variables("env")
    }];

    // The shared editor skeleton (#9102): the distribution is the connection
    // target; where and how its shell starts are WSL options.
    EditorSkeleton {
        connection: distribution_fields(list),
        options: vec![
            options_group("wsl", "WSL", options),
            environment_group(environment),
        ],
        ..Default::default()
    }
    .into_schema()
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
        assert!(field.required);
        assert!(
            schema.groups[0]
                .fields
                .iter()
                .all(|f| f.key != LIST_UNREADABLE_NOTICE_KEY),
            "none installed shows no unreadable notice"
        );
    }

    #[test]
    fn an_unreadable_list_explains_why_and_takes_a_typed_name() {
        let list = WslDistroList::Unreadable("The service cannot be started.".to_string());
        let schema = settings_schema_for(&list);
        let fields = &schema.groups[0].fields;

        let notice = &fields[0];
        assert_eq!(notice.key, LIST_UNREADABLE_NOTICE_KEY);
        assert!(matches!(
            notice.field_type,
            FieldType::Notice {
                severity: NoticeSeverity::Warning
            }
        ));
        assert_eq!(
            notice.description.as_deref(),
            Some(
                "termiHub couldn't list your WSL distributions: The service cannot be started. \
                 Check that WSL works (run wsl --status), then refresh, or type the \
                 distribution's name."
            )
        );

        // A typed name is accepted: free text, still required, no default.
        let distribution = &fields[1];
        assert_eq!(distribution.key, "distribution");
        assert!(distribution.required);
        assert_eq!(distribution.default, None);
        assert!(matches!(distribution.field_type, FieldType::Text));
    }

    #[test]
    fn a_known_list_keeps_the_same_fields_after_the_distribution() {
        let listed = settings_schema(&["Ubuntu".to_string()]);
        let unreadable = settings_schema_for(&WslDistroList::Unreadable("x".to_string()));
        let keys = |s: &SettingsSchema| -> Vec<String> {
            s.groups
                .iter()
                .flat_map(|g| g.fields.iter())
                .map(|f| f.key.clone())
                .collect()
        };
        assert_eq!(keys(&listed)[1..], keys(&unreadable)[2..]);
    }

    /// A field by key, in whichever group the editor skeleton put it.
    fn field<'a>(schema: &'a SettingsSchema, key: &str) -> &'a SettingsField {
        schema
            .groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == key)
            .unwrap_or_else(|| panic!("WSL schema has a `{key}` field"))
    }

    #[test]
    fn distribution_is_required() {
        let schema = settings_schema(&["Ubuntu".to_string()]);
        assert!(field(&schema, "distribution").required);
    }

    #[test]
    fn starting_directory_is_optional_and_literal() {
        let schema = settings_schema(&["Ubuntu".to_string()]);
        let f = field(&schema, "startingDirectory");
        assert!(!f.required);
        // WSL values are literal: the connect path never expands them, and
        // host-side expansion would corrupt Linux paths.
        assert!(!f.supports_tilde_expansion);
        assert!(!f.supports_env_expansion);
    }

    #[test]
    fn no_field_advertises_expansion() {
        // Regression guard for the literal-path contract, over every group
        // (see `docs/architecture/core.md#wsl-settings-are-literal`).
        let listed = settings_schema(&["Ubuntu".to_string()]);
        let unreadable = settings_schema_for(&WslDistroList::Unreadable("x".to_string()));
        for schema in [&listed, &unreadable] {
            for f in schema.groups.iter().flat_map(|g| g.fields.iter()) {
                assert!(
                    !f.supports_env_expansion,
                    "WSL field `{}` must not advertise env expansion",
                    f.key
                );
                assert!(
                    !f.supports_tilde_expansion,
                    "WSL field `{}` must not advertise tilde expansion",
                    f.key
                );
            }
        }
    }

    #[test]
    fn shell_hook_is_opt_in() {
        // #5013: nothing is typed into a WSL shell unless the user opts in.
        let schema = settings_schema(&["Ubuntu".to_string()]);
        let hook = field(&schema, "shellIntegration");
        assert_eq!(hook.default, Some(serde_json::json!(false)));
        assert_eq!(hook.label, "Command marks (shell hook)");
    }

    #[test]
    fn initial_command_is_optional() {
        let schema = settings_schema(&["Ubuntu".to_string()]);
        assert!(!field(&schema, "initialCommand").required);
    }

    #[test]
    fn env_is_an_optional_key_value_list() {
        let schema = settings_schema(&["Ubuntu".to_string()]);
        let env = field(&schema, "env");
        assert!(matches!(env.field_type, FieldType::KeyValueList));
        assert!(!env.required);
    }
}
