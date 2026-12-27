//! Settings fields that several connection types share (#8757).
//!
//! The same setting reads the same on every type: one label and one
//! description, defined once here and reused by the local shell, WSL, Docker
//! and SSH schemas. A type keeps its own setting key (saved connections must
//! keep loading) and may adjust the per-type parts (input kind, placeholder,
//! expansion flags, extended help) with struct update syntax:
//!
//! ```
//! use termihub_core::connection::shared_fields::starting_directory;
//! use termihub_core::connection::placeholder::example_placeholder;
//! use termihub_core::connection::SettingsField;
//!
//! let field = SettingsField {
//!     placeholder: example_placeholder("/workspace"),
//!     ..starting_directory("workingDirectory")
//! };
//! assert_eq!(field.label, "Starting directory");
//! ```

use super::schema::{FieldType, FilePathKind, SettingsField};
use crate::connection::placeholder::blank_placeholder;

/// Label of the directory a shell starts in.
pub const STARTING_DIRECTORY_LABEL: &str = "Starting directory";

/// Description of the directory a shell starts in.
pub const STARTING_DIRECTORY_DESCRIPTION: &str =
    "Directory the shell opens in. Empty: the shell's usual directory";

/// Label of the extra environment variables for a shell.
pub const ENVIRONMENT_VARIABLES_LABEL: &str = "Environment variables";

/// Description of the extra environment variables for a shell.
pub const ENVIRONMENT_VARIABLES_DESCRIPTION: &str =
    "Extra variables set for the shell. They replace an inherited value of the same name";

/// Label of the user a shell runs as (#9507).
pub const SHELL_USER_LABEL: &str = "User";

/// Description of the user a shell runs as (#9507).
pub const SHELL_USER_DESCRIPTION: &str = "User the shell runs as";

/// Label of the command a shell runs once it is up.
pub const INITIAL_COMMAND_LABEL: &str = "Initial command";

/// Description of the command a shell runs once it is up.
pub const INITIAL_COMMAND_DESCRIPTION: &str = "Command to run after the shell starts";

/// Label of the opt-in shell hook for command marks.
pub const SHELL_HOOK_LABEL: &str = "Command marks (shell hook)";

/// Description of the opt-in shell hook for command marks.
pub const SHELL_HOOK_DESCRIPTION: &str =
    "Add a small hook to the shell for command marks (OSC 133)";

/// What the shell hook gives you: the first sentence of every type's help.
const SHELL_HOOK_INTRO: &str = "Turn this on to jump between prompts, select or copy a \
     command's output, and see whether each command succeeded.";

/// What the hook leaves in a POSIX shell, shared by every type that types it.
const SHELL_HOOK_STAYS: &str = "The hook stays in the shell: it is in the history and in \
     `set`, and it extends PROMPT_COMMAND / precmd and PS1.";

/// How a connection type delivers the shell hook: the one part of its help
/// that differs between types (#9504).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellHookDelivery {
    /// A local shell: typed into bash / zsh, a startup option elsewhere.
    Local,
    /// A WSL distribution: a `source` line typed into bash / zsh.
    Wsl,
    /// An SSH session: typed into the remote login shell.
    Ssh,
    /// A Docker / Podman exec: typed into bash / zsh in the container.
    Docker,
}

impl ShellHookDelivery {
    /// How the hook gets into the shell, then any note only this type has.
    fn help(self) -> &'static str {
        match self {
            Self::Local => concat!(
                "termiHub types it into bash or zsh once the prompt is up and keeps it off ",
                "the screen; fish, cmd, PowerShell and Git Bash on Windows get it at start, ",
                "so nothing is typed.\n\n",
                "PowerShell: the file browser follows `cd` only with this on. The hook wraps ",
                "the `prompt` and PSConsoleHostReadLine functions and sets a few `$__th_` ",
                "variables.",
            ),
            Self::Wsl => concat!(
                "termiHub types a `source` line into bash or zsh once the prompt is up; that ",
                "line and a short notice stay visible.",
            ),
            Self::Ssh => concat!(
                "termiHub types it into the remote login shell once the prompt is up and ",
                "keeps it off the screen.\n\n",
                "On a Windows host (cmd.exe, PowerShell or Git Bash) and with a PowerShell ",
                "login shell on any host, the file browser follows `cd` only with this on: ",
                "PowerShell's location (Set-Location) is not the directory the system sees. ",
                "For cmd.exe the typed line is erased and cleared from the command history ",
                "(Alt+F7). On a PowerShell host the hook leaves one line of setup in ",
                "PowerShell's history per session: it is saved to the history file and comes ",
                "back with the up arrow.",
            ),
            Self::Docker => concat!(
                "termiHub types it into bash or zsh in the container once the prompt is up ",
                "and keeps it off the screen; other shells get nothing.",
            ),
        }
    }
}

/// The shared help text of the shell hook for `delivery`: what you get, how
/// it gets into the shell and what stays there, then a type's own note.
pub fn shell_hook_help(delivery: ShellHookDelivery) -> String {
    let help = delivery.help();
    // The type's first paragraph (how it is delivered), then the shared
    // "what stays" sentence, then any further paragraph of its own.
    let (delivered, rest) = match help.split_once("\n\n") {
        Some((first, rest)) => (first, Some(rest)),
        None => (help, None),
    };
    let mut text = format!("{SHELL_HOOK_INTRO} {delivered} {SHELL_HOOK_STAYS}");
    if let Some(rest) = rest {
        text.push_str("\n\n");
        text.push_str(rest);
    }
    text
}

/// The shared "Initial command" field under `key`: an optional line typed
/// into the shell once it waits at its prompt. Literal by default (the shell
/// expands `$VAR` / `~` itself); a type that expands it on the host says so
/// with struct update syntax.
pub fn initial_command(key: &str) -> SettingsField {
    SettingsField {
        key: key.to_string(),
        label: INITIAL_COMMAND_LABEL.to_string(),
        description: Some(INITIAL_COMMAND_DESCRIPTION.to_string()),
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

/// The shared "Command marks (shell hook)" switch under `key`: off by
/// default (#5009), with the shared help for how `delivery` types it.
pub fn shell_integration(key: &str, delivery: ShellHookDelivery) -> SettingsField {
    SettingsField {
        key: key.to_string(),
        label: SHELL_HOOK_LABEL.to_string(),
        description: Some(SHELL_HOOK_DESCRIPTION.to_string()),
        help_text: Some(shell_hook_help(delivery)),
        field_type: FieldType::Boolean,
        required: false,
        default: Some(serde_json::json!(false)),
        placeholder: None,
        supports_env_expansion: false,
        supports_tilde_expansion: false,
        visible_when: None,
    }
}

/// The shared "User" field under `key` (#9507): an optional user name the
/// shell runs as. Blank keeps the target's default user, which `default_user`
/// names in the placeholder ("the distribution's default user"). Literal: the
/// name is passed to the target verbatim, never expanded on the host.
pub fn shell_user(key: &str, default_user: &str) -> SettingsField {
    SettingsField {
        key: key.to_string(),
        label: SHELL_USER_LABEL.to_string(),
        description: Some(SHELL_USER_DESCRIPTION.to_string()),
        help_text: None,
        field_type: FieldType::Text,
        required: false,
        default: None,
        placeholder: blank_placeholder(default_user),
        supports_env_expansion: false,
        supports_tilde_expansion: false,
        visible_when: None,
    }
}

/// The shared "Starting directory" field under `key`: an optional directory
/// path with `~` and `${VAR}` expansion and a home-directory placeholder.
pub fn starting_directory(key: &str) -> SettingsField {
    SettingsField {
        key: key.to_string(),
        label: STARTING_DIRECTORY_LABEL.to_string(),
        description: Some(STARTING_DIRECTORY_DESCRIPTION.to_string()),
        help_text: None,
        field_type: FieldType::FilePath {
            kind: FilePathKind::Directory,
        },
        required: false,
        default: None,
        placeholder: blank_placeholder("home directory"),
        supports_env_expansion: true,
        supports_tilde_expansion: true,
        visible_when: None,
    }
}

/// The shared "Environment variables" field under `key`: an optional
/// key/value list whose values expand `${VAR}`.
pub fn environment_variables(key: &str) -> SettingsField {
    SettingsField {
        key: key.to_string(),
        label: ENVIRONMENT_VARIABLES_LABEL.to_string(),
        description: Some(ENVIRONMENT_VARIABLES_DESCRIPTION.to_string()),
        help_text: None,
        field_type: FieldType::KeyValueList,
        required: false,
        default: None,
        placeholder: None,
        supports_env_expansion: true,
        supports_tilde_expansion: false,
        visible_when: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn starting_directory_keeps_the_key_and_uses_the_shared_copy() {
        let f = starting_directory("workingDirectory");
        assert_eq!(f.key, "workingDirectory");
        assert_eq!(f.label, STARTING_DIRECTORY_LABEL);
        assert_eq!(
            f.description.as_deref(),
            Some(STARTING_DIRECTORY_DESCRIPTION)
        );
        assert!(!f.required);
    }

    #[test]
    fn environment_variables_keeps_the_key_and_uses_the_shared_copy() {
        let f = environment_variables("env");
        assert_eq!(f.key, "env");
        assert_eq!(f.label, ENVIRONMENT_VARIABLES_LABEL);
        assert_eq!(
            f.description.as_deref(),
            Some(ENVIRONMENT_VARIABLES_DESCRIPTION)
        );
        assert!(matches!(f.field_type, FieldType::KeyValueList));
    }

    #[test]
    fn initial_command_keeps_the_key_and_is_literal_text() {
        let f = initial_command("initialCommand");
        assert_eq!(f.key, "initialCommand");
        assert_eq!(f.label, INITIAL_COMMAND_LABEL);
        assert_eq!(f.description.as_deref(), Some(INITIAL_COMMAND_DESCRIPTION));
        assert!(matches!(f.field_type, FieldType::Text));
        assert!(!f.required);
        assert!(!f.supports_env_expansion && !f.supports_tilde_expansion);
    }

    #[test]
    fn shell_user_is_optional_literal_text_saying_what_blank_does() {
        let f = shell_user("user", "the image's default user");
        assert_eq!(f.key, "user");
        assert_eq!(f.label, SHELL_USER_LABEL);
        assert_eq!(f.description.as_deref(), Some(SHELL_USER_DESCRIPTION));
        assert!(matches!(f.field_type, FieldType::Text));
        assert!(!f.required);
        assert_eq!(f.default, None);
        assert_eq!(
            f.placeholder.as_deref(),
            Some("Blank: the image's default user")
        );
        assert!(!f.supports_env_expansion && !f.supports_tilde_expansion);
    }

    #[test]
    fn shell_integration_is_an_opt_in_switch_with_the_shared_copy() {
        let f = shell_integration("shellIntegration", ShellHookDelivery::Docker);
        assert_eq!(f.key, "shellIntegration");
        assert_eq!(f.label, SHELL_HOOK_LABEL);
        assert_eq!(f.description.as_deref(), Some(SHELL_HOOK_DESCRIPTION));
        assert!(matches!(f.field_type, FieldType::Boolean));
        assert_eq!(f.default, Some(serde_json::json!(false)));
    }

    /// #9504: every type's help starts with what you get and says what
    /// stays in the shell; none carries upgrade history, and each stays short.
    #[test]
    fn shell_hook_help_is_shared_short_and_has_no_history() {
        use ShellHookDelivery::{Docker, Local, Ssh, Wsl};
        for delivery in [Local, Wsl, Ssh, Docker] {
            let help = shell_hook_help(delivery);
            assert!(help.starts_with(SHELL_HOOK_INTRO), "{delivery:?}: {help}");
            assert!(help.contains(SHELL_HOOK_STAYS), "{delivery:?}: {help}");
            for history in ["when you updated", "switched off once", "on by default"] {
                assert!(!help.contains(history), "{delivery:?} says {history:?}");
            }
            assert!(
                help.len() < 900,
                "{delivery:?} help is {} chars",
                help.len()
            );
        }
        assert!(shell_hook_help(Local).contains("PowerShell"));
        assert!(!shell_hook_help(Docker).contains("PowerShell"));
    }

    /// Every type that has the setting shows it with the one shared label and
    /// description, whatever its key (#8757).
    #[cfg(all(
        feature = "local-shell",
        feature = "wsl",
        feature = "docker",
        feature = "ssh"
    ))]
    #[test]
    fn every_type_uses_the_shared_label_and_description() {
        use crate::backends::{docker::Docker, local_shell, ssh::Ssh, wsl_schema};
        use crate::connection::{ConnectionType, SettingsSchema};

        fn field<'a>(schema: &'a SettingsSchema, key: &str) -> &'a SettingsField {
            schema
                .groups
                .iter()
                .flat_map(|g| g.fields.iter())
                .find(|f| f.key == key)
                .unwrap_or_else(|| panic!("no field {key}"))
        }

        let local = local_shell::local_shell_settings_schema(&["bash".to_string()], None, |_| None);
        let wsl = wsl_schema::settings_schema(&["Ubuntu".to_string()]);
        let docker = Docker::new().settings_schema();
        let ssh = Ssh::default().settings_schema();

        for (schema, key) in [
            (&local, "startingDirectory"),
            (&wsl, "startingDirectory"),
            (&docker, "workingDirectory"),
        ] {
            let f = field(schema, key);
            assert_eq!(f.label, STARTING_DIRECTORY_LABEL, "{key}");
            assert_eq!(
                f.description.as_deref(),
                Some(STARTING_DIRECTORY_DESCRIPTION)
            );
        }
        for (schema, key) in [
            (&local, "envVars"),
            (&wsl, "env"),
            (&docker, "envVars"),
            (&ssh, "env"),
        ] {
            let f = field(schema, key);
            assert_eq!(f.label, ENVIRONMENT_VARIABLES_LABEL, "{key}");
            assert_eq!(
                f.description.as_deref(),
                Some(ENVIRONMENT_VARIABLES_DESCRIPTION)
            );
        }
        // The user a shell runs as (#9507): WSL and Docker, one definition.
        for (name, schema, blank) in [
            ("wsl", &wsl, "Blank: the distribution's default user"),
            ("docker", &docker, "Blank: the image's default user"),
        ] {
            let user = field(schema, "user");
            assert_eq!(user.label, SHELL_USER_LABEL, "{name}");
            assert_eq!(
                user.description.as_deref(),
                Some(SHELL_USER_DESCRIPTION),
                "{name}"
            );
            assert_eq!(user.placeholder.as_deref(), Some(blank), "{name}");
            assert!(!user.required, "{name}");
        }
        // Initial command and the shell hook (#9504): Docker too.
        for (name, schema) in [
            ("local", &local),
            ("wsl", &wsl),
            ("ssh", &ssh),
            ("docker", &docker),
        ] {
            let cmd = field(schema, "initialCommand");
            assert_eq!(cmd.label, INITIAL_COMMAND_LABEL, "{name}");
            assert_eq!(
                cmd.description.as_deref(),
                Some(INITIAL_COMMAND_DESCRIPTION),
                "{name}"
            );
            let hook = field(schema, "shellIntegration");
            assert_eq!(hook.label, SHELL_HOOK_LABEL, "{name}");
            assert_eq!(
                hook.description.as_deref(),
                Some(SHELL_HOOK_DESCRIPTION),
                "{name}"
            );
            assert_eq!(hook.default, Some(serde_json::json!(false)), "{name}");
            assert!(
                hook.help_text
                    .as_deref()
                    .is_some_and(|h| h.starts_with(SHELL_HOOK_INTRO)),
                "{name}"
            );
        }
    }
}
