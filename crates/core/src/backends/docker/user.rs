//! The user a Docker / Podman shell runs as (#9507).
//!
//! A Docker connection may name the user its shell runs as: a name or UID,
//! optionally with `:group` / `:GID`, as `docker exec --user` takes it. It is
//! set on the interactive exec and, in New mode, on the container termiHub
//! creates. Blank keeps the image's default user.
//!
//! A user the container does not have fails in one of two places. When the
//! engine rejects it up front (creating or starting the container or the
//! exec), the error carries the runtime's "unable to find user" text, which
//! [`map_engine_error`] turns into a typed
//! [`ConnectFailureKind::UserNotFound`]. When the engine starts the exec and
//! the runtime then fails it, the exec exits at once with 126 and the
//! session-end screen's start-failure path names the user.

use crate::connection::{shared_fields, SettingsField};
use crate::errors::{ConnectFailureKind, SessionError};
use crate::util::quote_name::quote_name;

/// Placeholder meaning of a blank User.
pub(super) const DEFAULT_USER_MEANING: &str = "the image's default user";

/// The Docker "User" field: the shared definition, with the forms Docker
/// accepts in its help.
pub(super) fn user_field() -> SettingsField {
    SettingsField {
        help_text: Some(
            "A user name or UID, optionally with a group: name, UID, name:group or \
             UID:GID. In New mode the container runs as this user too."
                .to_string(),
        ),
        ..shared_fields::shell_user("user", DEFAULT_USER_MEANING)
    }
}

/// The configured user, trimmed; `None` when blank (the image's default).
pub(super) fn configured_user(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|u| !u.is_empty())
        .map(str::to_string)
}

/// Whether an engine error says the container has no such user. Docker and
/// Podman both report `unable to find user <name>: no matching entries in
/// passwd file` (and `... in group file` for an unknown group).
fn names_unknown_user(message: &str) -> bool {
    let message = message.to_ascii_lowercase();
    message.contains("unable to find user")
        || message.contains("unable to find group")
        || message.contains("no matching entries in passwd file")
        || message.contains("no matching entries in group file")
}

/// The typed failure for a user the container does not have.
pub(super) fn user_not_found_error(user: &str) -> SessionError {
    SessionError::classified(
        ConnectFailureKind::UserNotFound,
        format!("The container has no user {}.", quote_name(user)),
    )
}

/// Map an engine error from `step` ("create exec", "start container", …):
/// an unknown configured user becomes [`ConnectFailureKind::UserNotFound`],
/// anything else the usual spawn failure.
pub(super) fn map_engine_error(
    user: Option<&str>,
    step: &str,
    error: impl std::fmt::Display,
) -> SessionError {
    let message = error.to_string();
    match user {
        Some(user) if names_unknown_user(&message) => user_not_found_error(user),
        _ => SessionError::SpawnFailed(format!("Failed to {step}: {message}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::connection::FieldType;

    #[test]
    fn a_blank_user_is_the_image_default() {
        assert_eq!(configured_user(None), None);
        assert_eq!(configured_user(Some(" ")), None);
        assert_eq!(
            configured_user(Some(" 1000:1000 ")).as_deref(),
            Some("1000:1000")
        );
    }

    #[test]
    fn the_field_is_the_shared_one_with_dockers_forms() {
        let f = user_field();
        assert_eq!(f.key, "user");
        assert_eq!(f.label, shared_fields::SHELL_USER_LABEL);
        assert!(matches!(f.field_type, FieldType::Text));
        assert_eq!(
            f.placeholder.as_deref(),
            Some("Blank: the image's default user")
        );
        assert!(f
            .help_text
            .as_deref()
            .is_some_and(|h| h.contains("UID:GID")));
    }

    #[test]
    fn an_unknown_user_from_the_engine_is_typed_and_named() {
        let engine = "Docker responded with status code 500: unable to find user bob: \
                      no matching entries in passwd file";
        let err = map_engine_error(Some("bob"), "start exec", engine);
        assert_eq!(
            err.connect_failure_kind(),
            Some(ConnectFailureKind::UserNotFound)
        );
        assert!(err.user_message().contains("\u{201C}bob\u{201D}"));
    }

    #[test]
    fn an_unknown_group_is_typed_too() {
        let engine = "unable to find group nogroup: no matching entries in group file";
        let err = map_engine_error(Some("1000:nogroup"), "create exec", engine);
        assert_eq!(
            err.connect_failure_kind(),
            Some(ConnectFailureKind::UserNotFound)
        );
    }

    #[test]
    fn other_engine_errors_stay_spawn_failures() {
        let err = map_engine_error(Some("bob"), "create exec", "container is paused");
        assert!(matches!(&err, SessionError::SpawnFailed(m)
            if m == "Failed to create exec: container is paused"));
        assert_eq!(err.connect_failure_kind(), None);
        // Without a configured user the text is never read as a user problem.
        let err = map_engine_error(None, "start exec", "unable to find user bob");
        assert!(matches!(err, SessionError::SpawnFailed(_)));
    }
}
