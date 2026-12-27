//! The user a WSL shell runs as (#9507).
//!
//! A WSL connection may name the user its shell runs as; termiHub passes it
//! to `wsl.exe -u <user>`. Blank keeps the distribution's default user. A
//! user the distribution does not have would make `wsl.exe` print its own
//! error into the terminal and exit, so the backend checks the name inside
//! the distribution first ([`USER_CHECK_SH`]) and fails with a typed
//! [`ConnectFailureKind::UserNotFound`] before it spawns. A check that cannot
//! answer (wsl.exe broken, timed out, no `id`) never blocks: the user is
//! passed on and `wsl.exe` reports any problem itself.
//!
//! The helpers that act on this session's shell inside the distribution (the
//! starting-directory check, the shell-hook script, the directory probe) run
//! as the same user ([`with_user`]): a file created 0600 by the default user
//! is unreadable to another user's shell, and that shell's `/proc` entries are
//! only readable to its own user.
//!
//! Pure and platform-independent: the WSL backend is Windows-only, so this is
//! compiled on every platform under `test` and its rules are exercised by the
//! macOS/Linux CI legs too.

use super::wsl_exec::distro_sh_args;
use crate::errors::{ConnectFailureKind, SessionError};
use crate::util::quote_name::quote_name;

/// The exit status [`USER_CHECK_SH`] uses for a user the distribution does
/// not have. Distinct from `wsl.exe`'s own failures (`-1`) and `sh`'s (`1`,
/// `2`, `126`, `127`).
pub(crate) const MISSING_EXIT: i32 = 3;

/// POSIX `sh` program that checks the user `$1` exists inside the
/// distribution. Exits 0 when it does, [`MISSING_EXIT`] when it does not, and
/// 2 when there is no `id` to ask (an unknown answer).
pub(crate) const USER_CHECK_SH: &str = "command -v id >/dev/null 2>&1 || exit 2; \
     id -u -- \"$1\" >/dev/null 2>&1 && exit 0; exit 3";

/// Whether a user exists in the distribution, as far as the check could tell.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum UserCheck {
    /// The user exists.
    Present,
    /// The distribution has no such user.
    Missing,
    /// The check could not tell; the user is passed on unchecked.
    Unknown,
}

/// The configured user, trimmed; `None` when blank (the default user).
pub(crate) fn configured_user(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|u| !u.is_empty())
        .map(str::to_string)
}

/// The `wsl.exe` arguments that run [`USER_CHECK_SH`] for `user` inside
/// `distribution`. `user` is a positional argument, never spliced into the
/// program.
pub(crate) fn user_check_args(distribution: &str, user: &str) -> Vec<String> {
    distro_sh_args(distribution, USER_CHECK_SH, &[user])
}

/// Read the outcome of [`USER_CHECK_SH`] from its exit status (`None` when
/// `wsl.exe` could not be run).
pub(crate) fn classify_user_check(exit: Option<i32>) -> UserCheck {
    match exit {
        Some(0) => UserCheck::Present,
        Some(MISSING_EXIT) => UserCheck::Missing,
        _ => UserCheck::Unknown,
    }
}

/// The typed failure for a user `distribution` does not have.
pub(crate) fn user_not_found_error(distribution: &str, user: &str) -> SessionError {
    SessionError::classified(
        ConnectFailureKind::UserNotFound,
        format!(
            "The WSL distribution {distribution} has no user {user}.",
            distribution = quote_name(distribution),
            user = quote_name(user),
        ),
    )
}

/// Fail before the spawn when the check found the user missing; any other
/// answer lets the spawn go ahead.
pub(crate) fn check_user(
    distribution: &str,
    user: &str,
    check: UserCheck,
) -> Result<(), SessionError> {
    match check {
        UserCheck::Missing => Err(user_not_found_error(distribution, user)),
        UserCheck::Present | UserCheck::Unknown => Ok(()),
    }
}

/// `args` (which start `-d <distro>`) run as `user`: `-u <user>` goes right
/// after the distribution. Unchanged without a user, or when `args` do not
/// start with `-d <distro>`.
pub(crate) fn with_user(mut args: Vec<String>, user: Option<&str>) -> Vec<String> {
    if let Some(user) = user {
        if args.len() >= 2 && args[0] == "-d" {
            args.splice(2..2, ["-u".to_string(), user.to_string()]);
        }
    }
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_blank_user_is_the_default_user() {
        assert_eq!(configured_user(None), None);
        assert_eq!(configured_user(Some("")), None);
        assert_eq!(configured_user(Some("   ")), None);
        assert_eq!(configured_user(Some(" root ")).as_deref(), Some("root"));
    }

    #[test]
    fn the_check_passes_the_user_as_an_argument() {
        let args = user_check_args("Ubuntu", "bob; rm -rf /");
        assert_eq!(
            args,
            [
                "-d",
                "Ubuntu",
                "--exec",
                "sh",
                "-c",
                USER_CHECK_SH,
                "sh",
                "bob; rm -rf /"
            ]
        );
    }

    #[test]
    fn the_check_reads_present_missing_and_unknown() {
        assert_eq!(classify_user_check(Some(0)), UserCheck::Present);
        assert_eq!(classify_user_check(Some(MISSING_EXIT)), UserCheck::Missing);
        assert_eq!(classify_user_check(Some(2)), UserCheck::Unknown);
        assert_eq!(classify_user_check(Some(127)), UserCheck::Unknown);
        assert_eq!(classify_user_check(None), UserCheck::Unknown);
    }

    #[test]
    fn a_missing_user_fails_typed_and_names_the_user() {
        let err = check_user("Ubuntu", "bob", UserCheck::Missing).unwrap_err();
        assert_eq!(
            err.connect_failure_kind(),
            Some(ConnectFailureKind::UserNotFound)
        );
        let message = err.user_message();
        assert!(message.contains("\u{201C}bob\u{201D}"), "{message}");
        assert!(message.contains("\u{201C}Ubuntu\u{201D}"), "{message}");
    }

    #[test]
    fn a_present_or_unknown_user_never_blocks() {
        assert!(check_user("Ubuntu", "root", UserCheck::Present).is_ok());
        assert!(check_user("Ubuntu", "root", UserCheck::Unknown).is_ok());
    }

    #[test]
    fn with_user_goes_right_after_the_distribution() {
        let args = with_user(distro_sh_args("Ubuntu", "true", &[]), Some("root"));
        assert_eq!(
            args,
            ["-d", "Ubuntu", "-u", "root", "--exec", "sh", "-c", "true"]
        );
    }

    #[test]
    fn with_user_keeps_args_without_a_user() {
        let args = distro_sh_args("Ubuntu", "true", &[]);
        assert_eq!(with_user(args.clone(), None), args);
        // Not a `-d <distro>` invocation: left alone.
        let other = vec!["--list".to_string()];
        assert_eq!(with_user(other.clone(), Some("root")), other);
    }
}
