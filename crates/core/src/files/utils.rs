/// Format a Unix timestamp (seconds since epoch) as an RFC 3339 UTC string
/// (`YYYY-MM-DDTHH:MM:SSZ`) via the shared
/// [`format_epoch_secs_utc`](crate::util::time::format_epoch_secs_utc).
pub fn chrono_from_epoch(secs: u64) -> String {
    crate::util::time::format_epoch_secs_utc(secs)
}

/// Whether `path` names the remote home directory symbolically: exactly `~`
/// or a `~/`-prefixed path.
///
/// The frontend starts a session's file browser at `~` when the session reports
/// no working directory (an SFTP-only or FTP host has no shell, hence no
/// OSC 7). Remote protocols do not expand `~` themselves — an SFTP `readdir`
/// of `~` answers "No such file", an FTP `LIST ~` answers `450` — so each
/// remote browser resolves it against the login directory first. `~user` is
/// not treated as home.
pub fn is_home_relative(path: &str) -> bool {
    path == "~" || path.starts_with("~/")
}

/// Rewrite a [`home-relative`](is_home_relative) `path` against the absolute
/// `home` directory; any other path is returned unchanged.
///
/// `~` becomes `home` and `~/a/b` becomes `home/a/b` (without doubling a slash
/// when `home` is `/`).
pub fn expand_home_relative(path: &str, home: &str) -> String {
    if !is_home_relative(path) {
        return path.to_string();
    }
    let rest = path[1..].trim_start_matches('/');
    let base = home.trim_end_matches('/');
    match (base.is_empty(), rest.is_empty()) {
        (true, true) => "/".to_string(),
        (true, false) => format!("/{rest}"),
        (false, true) => base.to_string(),
        (false, false) => format!("{base}/{rest}"),
    }
}

/// Format Unix permission bits as an `ls`-style `rwxrwxrwx` string.
///
/// The setuid, setgid and sticky bits are folded into the execute position of
/// their class, exactly as `ls -l` shows them: `s`/`S` for setuid (owner) and
/// setgid (group), `t`/`T` for sticky (other). The lowercase letter means the
/// execute bit is also set; the uppercase one means it is not. So `0o4755`
/// becomes `rwsr-xr-x` and `0o1777` becomes `rwxrwxrwt`. Without this the
/// string dropped the special bits and the permissions editor, which pre-fills
/// from it, wrote them back as cleared (#6649).
pub fn format_permissions(perm: u32) -> String {
    let mut s = String::with_capacity(9);
    // (read, write, execute, special bit, special letter) per class.
    let classes = [
        (0o400, 0o200, 0o100, 0o4000, 's'),
        (0o040, 0o020, 0o010, 0o2000, 's'),
        (0o004, 0o002, 0o001, 0o1000, 't'),
    ];
    for (r, w, x, special, letter) in classes {
        s.push(if perm & r != 0 { 'r' } else { '-' });
        s.push(if perm & w != 0 { 'w' } else { '-' });
        let exec = perm & x != 0;
        s.push(match (perm & special != 0, exec) {
            (true, true) => letter,
            (true, false) => letter.to_ascii_uppercase(),
            (false, true) => 'x',
            (false, false) => '-',
        });
    }
    s
}

/// Derive writability from a 9-char Unix mode string (`rwxrwxrwx`).
///
/// This is the **cheap, conservative** layer of read-only detection: a file is
/// considered writable if *any* class (owner/group/other) carries a write bit,
/// because `russh-sftp` exposes no uid/gid to know which class applies to the
/// connecting user. It therefore only catches the case where *nobody* may write
/// (e.g. `r--r--r--`); the owner-mismatch case (a `rw-r--r--` file owned by
/// another user) is caught by the authoritative write-open probe instead.
///
/// Expects the 9-char form produced by [`format_permissions`] (no leading type
/// char). Returns:
/// - `Some(true)`  — a write bit is set in at least one class,
/// - `Some(false)` — all three write positions are present but unset,
/// - `None`        — the string is empty/absent or too short to interpret.
pub fn writable_from_permissions(perms: &str) -> Option<bool> {
    let bytes = perms.as_bytes();
    // Owner/group/other write bits sit at indices 1, 4, 7 of `rwxrwxrwx`.
    if bytes.len() < 9 {
        return None;
    }
    Some(bytes[1] == b'w' || bytes[4] == b'w' || bytes[7] == b'w')
}

/// The `rwx` bits (`0o777`) of an `ls`-style permission string, the inverse
/// of [`format_permissions`] without the special bits: `s`/`t` count as
/// execute set, `S`/`T` as execute unset (#7727). A leading file-type
/// character (`-rwxr-xr-x`) is skipped. `None` for anything else.
pub fn parse_permissions(perms: &str) -> Option<u32> {
    let bytes = perms.as_bytes();
    let bits = match bytes.len() {
        9 => bytes,
        10 => &bytes[1..],
        _ => return None,
    };
    let mut mode = 0;
    for (i, &c) in bits.iter().enumerate() {
        let set = match (i % 3, c) {
            (_, b'-') | (2, b'S' | b'T') => false,
            (0, b'r') | (1, b'w') | (2, b'x' | b's' | b't') => true,
            _ => return None,
        };
        mode = (mode << 1) | u32::from(set);
    }
    Some(mode)
}

/// Normalize path separators to forward slashes for cross-platform consistency.
///
/// On Windows, backslashes are replaced with forward slashes so the frontend
/// can use a single `split("/")` code path for path manipulation.
pub fn normalize_path_separators(path: &str) -> String {
    path.replace('\\', "/")
}

/// Convert MSYS-style Unix paths (e.g. `/c/Users/...`) to Windows paths (`C:/Users/...`).
///
/// Git Bash on Windows sets `$HOME` to paths like `/c/Users/username`.
/// Windows APIs cannot resolve these, so we detect the pattern (a single
/// ASCII letter after the leading `/`) and rewrite it to a drive letter.
#[cfg(windows)]
fn convert_msys_path(path: &str) -> String {
    msys_drive(path).map_or_else(
        || path.to_string(),
        |(drive, rest)| format!("{drive}:/{rest}"),
    )
}

/// The drive letter (uppercase) and the rest of an MSYS drive path: `/x` or
/// `/x/...` where `x` is a single ASCII letter.
fn msys_drive(path: &str) -> Option<(char, &str)> {
    let bytes = path.as_bytes();
    if bytes.len() >= 2
        && bytes[0] == b'/'
        && bytes[1].is_ascii_alphabetic()
        && (bytes.len() == 2 || bytes[2] == b'/')
    {
        Some((
            (bytes[1] as char).to_ascii_uppercase(),
            path[2..].trim_start_matches('/'),
        ))
    } else {
        None
    }
}

/// Whether `path` is a Git Bash / MSYS drive path (`/c`, `/c/Users/me`).
pub fn is_msys_drive_path(path: &str) -> bool {
    msys_drive(path).is_some()
}

/// The path a Windows SFTP server opens for the Git Bash drive path `path`
/// (`/c/Users/me` → `/C:/Users/me`), when `home` — the server's SFTP
/// `realpath` of `.` — says the server names folders that way (#6147).
///
/// A Git Bash login shell on a Win32-OpenSSH host reports its directory as
/// an MSYS path, which that server's SFTP does not open: it names the same
/// folder `/C:/Users/me`. `None` for any other path, and for every path of a
/// server whose home is not a drive path, where `/c/x` is a real path.
pub fn windows_sftp_path(path: &str, home: &str) -> Option<String> {
    let home = home.as_bytes();
    let windows_server =
        home.len() >= 3 && home[0] == b'/' && home[1].is_ascii_alphabetic() && home[2] == b':';
    if !windows_server {
        return None;
    }
    msys_drive(path).map(|(drive, rest)| format!("/{drive}:/{rest}"))
}

/// The Windows `FILE_ATTRIBUTE_HIDDEN` bit (`0x2`) of a file's attributes.
pub const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;

/// Whether Windows file attributes (`MetadataExt::file_attributes`) mark an
/// entry hidden, the way Explorer decides it (#7185).
///
/// Only the `HIDDEN` bit counts. `SYSTEM` alone does not: Windows sets it on
/// customised folders (a folder with a `desktop.ini`), which Explorer still
/// shows. The files Explorer hides as protected system files (`desktop.ini`,
/// `pagefile.sys`, `$Recycle.Bin`) carry `HIDDEN` too.
pub fn hidden_from_attributes(attributes: u32) -> bool {
    attributes & FILE_ATTRIBUTE_HIDDEN != 0
}

/// Normalize a filesystem path for the current platform.
///
/// On Windows this converts MSYS-style Unix paths (`/c/Users/...`) to Windows
/// drive paths (`C:/Users/...`) and replaces backslashes with forward slashes.
/// On other platforms this is equivalent to [`normalize_path_separators`].
pub fn normalize_platform_path(path: &str) -> String {
    #[cfg(windows)]
    {
        let converted = convert_msys_path(path);
        normalize_path_separators(&converted)
    }
    #[cfg(not(windows))]
    {
        normalize_path_separators(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hidden_from_attributes_reads_only_the_hidden_bit() {
        const READONLY: u32 = 0x1;
        const SYSTEM: u32 = 0x4;
        const DIRECTORY: u32 = 0x10;
        const ARCHIVE: u32 = 0x20;
        // NTUSER.DAT / AppData / desktop.ini.
        assert!(hidden_from_attributes(FILE_ATTRIBUTE_HIDDEN | ARCHIVE));
        assert!(hidden_from_attributes(FILE_ATTRIBUTE_HIDDEN | DIRECTORY));
        assert!(hidden_from_attributes(
            FILE_ATTRIBUTE_HIDDEN | SYSTEM | ARCHIVE
        ));
        // A customised folder (SYSTEM or READONLY without HIDDEN) stays shown.
        assert!(!hidden_from_attributes(SYSTEM | DIRECTORY));
        assert!(!hidden_from_attributes(READONLY | DIRECTORY));
        assert!(!hidden_from_attributes(ARCHIVE));
        assert!(!hidden_from_attributes(0));
    }

    #[test]
    fn home_relative_paths_are_recognised() {
        assert!(is_home_relative("~"));
        assert!(is_home_relative("~/pub"));
        assert!(!is_home_relative("~user"));
        assert!(!is_home_relative("/home/~"));
        assert!(!is_home_relative("pub"));
    }

    #[test]
    fn home_relative_paths_expand_against_the_login_directory() {
        assert_eq!(expand_home_relative("~", "/home/u"), "/home/u");
        assert_eq!(expand_home_relative("~/", "/home/u/"), "/home/u");
        assert_eq!(expand_home_relative("~/a/b", "/home/u"), "/home/u/a/b");
        // A chrooted FTP login reports `/` as its directory.
        assert_eq!(expand_home_relative("~", "/"), "/");
        assert_eq!(expand_home_relative("~/pub", "/"), "/pub");
        // Anything else is left alone.
        assert_eq!(expand_home_relative("/etc", "/home/u"), "/etc");
        assert_eq!(expand_home_relative("~other", "/home/u"), "~other");
    }

    #[test]
    fn chrono_from_epoch_zero() {
        assert_eq!(chrono_from_epoch(0), "1970-01-01T00:00:00Z");
    }

    #[test]
    fn chrono_from_epoch_known_timestamp() {
        // 2024-01-15 12:30:45 UTC = 1705321845
        assert_eq!(chrono_from_epoch(1705321845), "2024-01-15T12:30:45Z");
    }

    #[test]
    fn format_permissions_755() {
        assert_eq!(format_permissions(0o755), "rwxr-xr-x");
    }

    #[test]
    fn format_permissions_644() {
        assert_eq!(format_permissions(0o644), "rw-r--r--");
    }

    #[test]
    fn format_permissions_000() {
        assert_eq!(format_permissions(0o000), "---------");
    }

    #[test]
    fn parse_permissions_reads_the_rwx_bits_back() {
        for mode in [
            0o000, 0o600, 0o644, 0o755, 0o777, 0o4755, 0o2750, 0o1777, 0o4644,
        ] {
            let parsed = parse_permissions(&format_permissions(mode));
            assert_eq!(parsed, Some(mode & 0o777), "{mode:o}");
        }
        assert_eq!(parse_permissions("-rw-------"), Some(0o600));
        assert_eq!(parse_permissions(""), None);
        assert_eq!(parse_permissions("rw-"), None);
        assert_eq!(parse_permissions("rwxrwxrwq"), None);
    }

    #[test]
    fn format_permissions_777() {
        assert_eq!(format_permissions(0o777), "rwxrwxrwx");
    }

    #[test]
    fn format_permissions_keeps_special_bits() {
        // #6649: setuid/setgid/sticky must survive into the listing string.
        assert_eq!(format_permissions(0o4755), "rwsr-xr-x");
        assert_eq!(format_permissions(0o2755), "rwxr-sr-x");
        assert_eq!(format_permissions(0o1777), "rwxrwxrwt");
        assert_eq!(format_permissions(0o7777), "rwsrwsrwt");
        // Special bit without the matching execute bit is uppercase.
        assert_eq!(format_permissions(0o4644), "rwSr--r--");
        assert_eq!(format_permissions(0o2640), "rw-r-S---");
        assert_eq!(format_permissions(0o1776), "rwxrwxrwT");
        // File-type bits above the low 12 are ignored.
        assert_eq!(format_permissions(0o104_755), "rwsr-xr-x");
        assert_eq!(format_permissions(0o041_777), "rwxrwxrwt");
    }

    #[test]
    fn writable_from_permissions_read_only() {
        // `-r--r--r--` collapses to the 9-char form `r--r--r--`: no write bit.
        assert_eq!(writable_from_permissions("r--r--r--"), Some(false));
    }

    #[test]
    fn writable_from_permissions_all_writable() {
        assert_eq!(writable_from_permissions("rw-rw-rw-"), Some(true));
    }

    #[test]
    fn writable_from_permissions_owner_only_writable() {
        // Owner has write, group/other do not — writable via ANY class.
        assert_eq!(writable_from_permissions("rw-r--r--"), Some(true));
    }

    #[test]
    fn writable_from_permissions_owner_rwx() {
        assert_eq!(writable_from_permissions("rwx------"), Some(true));
    }

    #[test]
    fn writable_from_permissions_read_execute_only() {
        assert_eq!(writable_from_permissions("r-xr-xr-x"), Some(false));
    }

    #[test]
    fn writable_from_permissions_empty_is_none() {
        assert_eq!(writable_from_permissions(""), None);
    }

    #[test]
    fn writable_from_permissions_group_only_writable() {
        assert_eq!(writable_from_permissions("r--rw-r--"), Some(true));
    }

    #[test]
    fn normalize_path_separators_converts_backslashes() {
        assert_eq!(
            normalize_path_separators(r"C:\Users\foo\bar"),
            "C:/Users/foo/bar"
        );
    }

    #[test]
    fn normalize_path_separators_preserves_forward_slashes() {
        assert_eq!(
            normalize_path_separators("/unix/path/here"),
            "/unix/path/here"
        );
    }

    #[test]
    fn normalize_path_separators_handles_mixed() {
        assert_eq!(
            normalize_path_separators(r"C:\Users/foo\bar"),
            "C:/Users/foo/bar"
        );
    }

    #[test]
    fn normalize_path_separators_handles_unc_paths() {
        assert_eq!(
            normalize_path_separators(r"\\wsl$\Ubuntu\home"),
            "//wsl$/Ubuntu/home"
        );
    }

    #[test]
    fn normalize_path_separators_empty_string() {
        assert_eq!(normalize_path_separators(""), "");
    }

    // ── windows_sftp_path tests (#6147) ───────────────────────────────

    const WIN_HOME: &str = "/C:/Users/me";

    #[test]
    fn a_git_bash_drive_path_opens_on_a_windows_sftp_server() {
        assert_eq!(
            windows_sftp_path("/c/Users/me/src", WIN_HOME).as_deref(),
            Some("/C:/Users/me/src")
        );
        assert_eq!(windows_sftp_path("/d", WIN_HOME).as_deref(), Some("/D:/"));
        assert_eq!(windows_sftp_path("/d/", WIN_HOME).as_deref(), Some("/D:/"));
        assert_eq!(
            windows_sftp_path("/c/Users/me", "/c:/Users/me").as_deref(),
            Some("/C:/Users/me"),
            "a lowercase drive in the server's home is Windows too"
        );
    }

    #[test]
    fn other_paths_and_posix_servers_are_left_alone() {
        // A POSIX server: `/c/x` is a real path there.
        assert_eq!(windows_sftp_path("/c/x", "/home/me"), None);
        assert_eq!(windows_sftp_path("/c/x", "/"), None);
        assert!(is_msys_drive_path("/c/x") && !is_msys_drive_path("/cd/x"));
        // Not a single-letter drive segment, or already a Windows path.
        for path in [
            "/tmp",
            "/usr/bin",
            "/C:/Users",
            "C:/Users",
            "/",
            "",
            "~",
            "/cd/x",
        ] {
            assert_eq!(windows_sftp_path(path, WIN_HOME), None, "{path:?}");
        }
    }

    // ── normalize_platform_path tests ──────────────────────────────────

    #[cfg(windows)]
    mod platform_path_windows {
        use super::super::*;

        #[test]
        fn converts_msys_drive_path() {
            assert_eq!(normalize_platform_path("/c/Users/foo"), "C:/Users/foo");
        }

        #[test]
        fn converts_msys_uppercase_drive() {
            assert_eq!(normalize_platform_path("/D/projects"), "D:/projects");
        }

        #[test]
        fn converts_bare_drive_letter() {
            assert_eq!(normalize_platform_path("/c"), "C:/");
        }

        #[test]
        fn does_not_convert_non_drive_unix_path() {
            // /usr is not a single-letter drive, leave as-is
            assert_eq!(normalize_platform_path("/usr/bin"), "/usr/bin");
        }

        #[test]
        fn passes_through_normal_windows_path() {
            assert_eq!(
                normalize_platform_path(r"C:\Users\foo\bar"),
                "C:/Users/foo/bar"
            );
        }

        #[test]
        fn handles_empty_string() {
            assert_eq!(normalize_platform_path(""), "");
        }

        #[test]
        fn converts_backslashes_in_msys_path() {
            // Unlikely but handles mixed separators
            assert_eq!(
                normalize_platform_path("/c/Users\\foo\\bar"),
                "C:/Users/foo/bar"
            );
        }
    }

    #[cfg(not(windows))]
    mod platform_path_unix {
        use super::super::*;

        #[test]
        fn preserves_unix_paths() {
            assert_eq!(normalize_platform_path("/home/user"), "/home/user");
        }

        #[test]
        fn preserves_single_letter_unix_paths() {
            // On Unix, /c/Users is a valid path — don't transform it
            assert_eq!(normalize_platform_path("/c/Users/foo"), "/c/Users/foo");
        }

        #[test]
        fn handles_empty_string() {
            assert_eq!(normalize_platform_path(""), "");
        }
    }
}
