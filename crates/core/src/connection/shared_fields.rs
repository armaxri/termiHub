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
    }
}
