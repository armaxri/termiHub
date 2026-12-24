//! Whether a WSL connection's distribution is installed (#6991).
//!
//! A saved WSL connection names its distribution. When that distribution was
//! unregistered or renamed, `wsl.exe -d <name>` prints its own error text
//! (with the code `WSL_E_DISTRO_NOT_FOUND`) into the terminal and exits, and
//! the tab read as a crashed shell. The backend now checks the name against
//! the installed distributions before it spawns and fails with a typed
//! [`ConnectFailureKind::NotFound`], so the failure screen can say "WSL
//! distribution not found" and offer **Edit connection**.
//!
//! The check is skipped when the installed list cannot be read: a broken
//! `wsl.exe --list` must never block a distribution that works. For the
//! remaining race (the distribution disappears between the check and the
//! spawn, or the list could not be read), [`NotFoundScan`] watches the start
//! of the terminal output for the code and the backend adds a one-line notice.
//!
//! Pure and platform-independent: the WSL backend is Windows-only, so this is
//! compiled on every platform under `test` and its rules are exercised by the
//! macOS/Linux CI legs too.

use crate::errors::{ConnectFailureKind, SessionError};
use crate::util::quote_name::quote_name;

/// The code `wsl.exe` prints when `-d <name>` names no installed distribution.
/// It is not localized, unlike the sentence around it.
pub(crate) const DISTRO_NOT_FOUND_CODE: &str = "WSL_E_DISTRO_NOT_FOUND";

/// How much of the start of the output [`NotFoundScan`] looks at. `wsl.exe`
/// prints its error first; a shell that started has long since printed more.
const SCAN_LIMIT: usize = 4096;

/// Whether `name` is one of the `installed` distributions. WSL treats
/// distribution names case-insensitively (`wsl -d ubuntu` starts `Ubuntu`).
pub(crate) fn is_installed(name: &str, installed: &[String]) -> bool {
    let name = name.trim();
    installed
        .iter()
        .any(|d| d.trim().eq_ignore_ascii_case(name))
}

/// The typed failure for a distribution that is not installed.
pub(crate) fn not_found_error(name: &str) -> SessionError {
    SessionError::classified(
        ConnectFailureKind::NotFound,
        format!(
            "The WSL distribution {name} is not installed.",
            name = quote_name(&name)
        ),
    )
}

/// Check `name` against the `installed` distributions before spawning.
///
/// `installed` is `None` when the list could not be read; the check then
/// passes, so a broken listing never blocks a working distribution.
pub(crate) fn check_distribution(
    name: &str,
    installed: Option<&[String]>,
) -> Result<(), SessionError> {
    match installed {
        Some(list) if !is_installed(name, list) => Err(not_found_error(name)),
        _ => Ok(()),
    }
}

/// The dim line the backend writes into the terminal when `wsl.exe` itself
/// reported the distribution missing (the race fallback): it names the
/// distribution and where to fix it.
pub(crate) fn not_found_notice(name: &str) -> Vec<u8> {
    format!(
        "\r\n\x1b[2mtermiHub: the WSL distribution {name} is not installed. \
         Edit the connection and pick an installed distribution.\x1b[0m\r\n",
        name = quote_name(&name)
    )
    .into_bytes()
}

/// Watches the start of a WSL session's output for [`DISTRO_NOT_FOUND_CODE`].
///
/// Chunks may split the code, so the scan keeps the bytes it has seen (at
/// most [`SCAN_LIMIT`]). It reports the code once, then stops looking.
#[derive(Debug, Default)]
pub(crate) struct NotFoundScan {
    seen: Vec<u8>,
    done: bool,
}

impl NotFoundScan {
    /// Feed the next output chunk. Returns `true` exactly once: on the chunk
    /// that completes the code within the first [`SCAN_LIMIT`] bytes.
    pub(crate) fn feed(&mut self, chunk: &[u8]) -> bool {
        if self.done {
            return false;
        }
        let room = SCAN_LIMIT.saturating_sub(self.seen.len());
        self.seen.extend_from_slice(&chunk[..chunk.len().min(room)]);
        let code = DISTRO_NOT_FOUND_CODE.as_bytes();
        if self.seen.windows(code.len()).any(|w| w == code) {
            self.done = true;
            self.seen = Vec::new();
            return true;
        }
        if self.seen.len() >= SCAN_LIMIT {
            self.done = true;
            self.seen = Vec::new();
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(names: &[&str]) -> Vec<String> {
        names.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn an_installed_distribution_passes() {
        let installed = list(&["Ubuntu-24.04", "Debian"]);
        assert!(check_distribution("Debian", Some(&installed)).is_ok());
    }

    #[test]
    fn names_match_case_insensitively() {
        let installed = list(&["Ubuntu-24.04"]);
        assert!(check_distribution("ubuntu-24.04", Some(&installed)).is_ok());
        assert!(check_distribution(" Ubuntu-24.04 ", Some(&installed)).is_ok());
    }

    #[test]
    fn a_missing_distribution_fails_typed_not_found() {
        let installed = list(&["Ubuntu-24.04"]);
        let err = check_distribution("Ubuntu-22.04", Some(&installed)).unwrap_err();
        assert_eq!(
            err.connect_failure_kind(),
            Some(ConnectFailureKind::NotFound)
        );
        assert!(err.user_message().contains("“Ubuntu-22.04”"));
        assert!(err.user_message().contains("not installed"));
    }

    #[test]
    fn no_distributions_installed_fails_not_found() {
        let err = check_distribution("Ubuntu", Some(&[])).unwrap_err();
        assert_eq!(
            err.connect_failure_kind(),
            Some(ConnectFailureKind::NotFound)
        );
    }

    #[test]
    fn an_unreadable_list_never_blocks() {
        assert!(check_distribution("Anything", None).is_ok());
    }

    #[test]
    fn the_scan_finds_the_code_in_one_chunk() {
        let mut scan = NotFoundScan::default();
        let out = b"There is no distribution with the supplied name.\r\n\
                    Error code: Wsl/Service/WSL_E_DISTRO_NOT_FOUND\r\n";
        assert!(scan.feed(out));
        // Once only.
        assert!(!scan.feed(out));
    }

    #[test]
    fn the_scan_finds_a_code_split_across_chunks() {
        let mut scan = NotFoundScan::default();
        assert!(!scan.feed(b"Error code: Wsl/Service/WSL_E_DIS"));
        assert!(scan.feed(b"TRO_NOT_FOUND\r\n"));
    }

    #[test]
    fn the_scan_ignores_ordinary_output() {
        let mut scan = NotFoundScan::default();
        assert!(!scan.feed(b"user@host:~$ "));
        assert!(!scan.feed(b"ls\r\nfile\r\n"));
    }

    #[test]
    fn the_scan_stops_after_the_start_of_the_output() {
        let mut scan = NotFoundScan::default();
        assert!(!scan.feed(&vec![b'x'; SCAN_LIMIT]));
        // A shell that printed the code later (e.g. `cat`-ing a log) is not
        // a missing distribution.
        assert!(!scan.feed(DISTRO_NOT_FOUND_CODE.as_bytes()));
    }

    #[test]
    fn the_notice_names_the_distribution() {
        let notice = String::from_utf8(not_found_notice("Ubuntu-22.04")).unwrap();
        assert!(notice.contains("“Ubuntu-22.04” is not installed"));
        assert!(notice.contains("Edit the connection"));
    }
}
