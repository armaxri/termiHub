//! The one group skeleton every connection editor follows (#9102).
//!
//! Every connection type's settings form is built from the same ordered
//! groups, so knowledge from one type carries over to the next:
//!
//! 1. **Connection** — the target: host and port, the serial device, the
//!    container, the shell or the WSL distribution.
//! 2. **Authentication** — how to sign in.
//! 3. The type's own **options** groups, e.g. "Telnet options", "Line
//!    settings", "Display", "Environment".
//! 4. **Advanced**, collapsed — connect timeout, keepalive, auto-reconnect,
//!    terminal type and similar rarely changed settings.
//! 5. **Proxy**, collapsed, for the types that can go through one.
//!
//! The editor adds its own sections around the schema: General (name, type)
//! above it, the jump host right after Authentication, and Details below it.
//!
//! A type fills an [`EditorSkeleton`] and calls
//! [`into_schema`](EditorSkeleton::into_schema), so the group keys, labels,
//! order and collapsed state come from here and are never typed out per type.
//! Empty groups are left out. Only groups move: every field keeps its setting
//! key, so saved connections load unchanged.
//!
//! ```
//! use termihub_core::connection::editor_skeleton::{options_group, EditorSkeleton};
//! use termihub_core::connection::{FieldType, SettingsField};
//!
//! fn text(key: &str) -> SettingsField {
//!     SettingsField {
//!         key: key.to_string(),
//!         label: key.to_string(),
//!         description: None,
//!         help_text: None,
//!         field_type: FieldType::Text,
//!         required: false,
//!         default: None,
//!         placeholder: None,
//!         supports_env_expansion: false,
//!         supports_tilde_expansion: false,
//!         visible_when: None,
//!     }
//! }
//!
//! let schema = EditorSkeleton {
//!     connection: vec![text("host")],
//!     options: vec![options_group("telnet", "Telnet", vec![text("inputMode")])],
//!     advanced: vec![text("connectTimeoutSecs")],
//!     ..Default::default()
//! }
//! .into_schema();
//! let labels: Vec<&str> = schema.groups.iter().map(|g| g.label.as_str()).collect();
//! assert_eq!(labels, ["Connection", "Telnet options", "Advanced"]);
//! assert!(schema.groups[2].collapsed);
//! ```

use super::schema::{SettingsField, SettingsGroup, SettingsSchema};

/// Key of the target group (host and port, device, container, shell…).
pub const CONNECTION_GROUP_KEY: &str = "connection";
/// Label of the target group.
pub const CONNECTION_GROUP_LABEL: &str = "Connection";

/// Key of the sign-in group.
pub const AUTHENTICATION_GROUP_KEY: &str = "authentication";
/// Label of the sign-in group.
pub const AUTHENTICATION_GROUP_LABEL: &str = "Authentication";

/// Key of the collapsed group for rarely changed settings.
pub const ADVANCED_GROUP_KEY: &str = "advanced";
/// Label of the collapsed group for rarely changed settings.
pub const ADVANCED_GROUP_LABEL: &str = "Advanced";

/// Key of the environment group (extra variables, volumes) of a shell type.
pub const ENVIRONMENT_GROUP_KEY: &str = "environment";
/// Label of the environment group of a shell type.
pub const ENVIRONMENT_GROUP_LABEL: &str = "Environment";

/// The parts of one connection type's editor, in skeleton order.
///
/// Fill the parts the type has; [`into_schema`](Self::into_schema) lays them
/// out as the shared groups and leaves empty ones out.
#[derive(Debug, Clone, Default)]
pub struct EditorSkeleton {
    /// Fields of the **Connection** group: what to connect to.
    pub connection: Vec<SettingsField>,
    /// Fields of the **Authentication** group: how to sign in.
    pub authentication: Vec<SettingsField>,
    /// The type's own groups, in order, between Authentication and Advanced.
    /// Build the main one with [`options_group`].
    pub options: Vec<SettingsGroup>,
    /// Fields of the collapsed **Advanced** group: connect timeout,
    /// keepalive, auto-reconnect, terminal type and the like.
    pub advanced: Vec<SettingsField>,
    /// The collapsed proxy group, last, for types that can use one.
    pub proxy: Option<SettingsGroup>,
}

impl EditorSkeleton {
    /// The groups in skeleton order, leaving out every group without fields.
    pub fn into_groups(self) -> Vec<SettingsGroup> {
        let mut groups = Vec::with_capacity(self.options.len() + 4);
        groups.push(group(
            CONNECTION_GROUP_KEY,
            CONNECTION_GROUP_LABEL,
            self.connection,
            false,
        ));
        groups.push(group(
            AUTHENTICATION_GROUP_KEY,
            AUTHENTICATION_GROUP_LABEL,
            self.authentication,
            false,
        ));
        groups.extend(self.options);
        groups.push(group(
            ADVANCED_GROUP_KEY,
            ADVANCED_GROUP_LABEL,
            self.advanced,
            true,
        ));
        groups.extend(self.proxy);
        groups.retain(|g| !g.fields.is_empty());
        groups
    }

    /// The settings schema in skeleton order (see [`into_groups`](Self::into_groups)).
    pub fn into_schema(self) -> SettingsSchema {
        SettingsSchema {
            groups: self.into_groups(),
        }
    }
}

/// The type's main options group, labelled "`<protocol>` options" (e.g.
/// "Telnet options", "RDP options"), open by default.
pub fn options_group(key: &str, protocol: &str, fields: Vec<SettingsField>) -> SettingsGroup {
    group(key, &format!("{protocol} options"), fields, false)
}

/// The **Environment** options group of a shell type (extra variables and,
/// for a container, volumes), open by default.
pub fn environment_group(fields: Vec<SettingsField>) -> SettingsGroup {
    group(
        ENVIRONMENT_GROUP_KEY,
        ENVIRONMENT_GROUP_LABEL,
        fields,
        false,
    )
}

fn group(key: &str, label: &str, fields: Vec<SettingsField>, collapsed: bool) -> SettingsGroup {
    SettingsGroup {
        key: key.to_string(),
        label: label.to_string(),
        fields,
        collapsed,
    }
}

#[cfg(test)]
#[path = "editor_skeleton_tests.rs"]
mod tests;
