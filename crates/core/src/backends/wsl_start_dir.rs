//! A WSL connection whose starting directory does not exist (#7000).
//!
//! A WSL connection passes its starting directory to `wsl.exe --cd <dir>`.
//! When that directory is missing inside the distribution, `wsl.exe` fails
//! the launch with its own text and the tab reads as a crashed shell. The
//! local shell instead starts in home and shows the "Starting directory not
//! found" strip with **Edit connection** (#6757). The WSL backend now does the
//! same: before it spawns, it checks the directory, starts in home (`--cd ~`)
//! when it is missing, writes the same dim notice line, and reports a
//! [`DirectoryFallback`].
//!
//! The check is run inside the distribution for a Linux path (`/…`, `~`,
//! `~/…`) with [`DIR_CHECK_SH`], and on the Windows side for a Windows path
//! (`C:\…`, `\\server\…`). A check that cannot answer (wsl.exe broken, timed
//! out, no `sh`) never blocks: the directory is passed on as before.
//!
//! Pure and platform-independent: the WSL backend is Windows-only, so this is
//! compiled on every platform under `test` and its rules are exercised by the
//! macOS/Linux CI legs too.

use super::wsl_exec::distro_sh_args;
use crate::connection::DirectoryFallback;

/// The home directory as `wsl.exe --cd` understands it.
pub(crate) const HOME_DIR: &str = "~";

/// The exit status [`DIR_CHECK_SH`] uses for a missing directory. Distinct
/// from `wsl.exe`'s own failures (`-1`) and `sh`'s (`1`, `2`, `126`, `127`).
pub(crate) const MISSING_EXIT: i32 = 3;

/// POSIX `sh` program that checks `$1` is a directory inside the
/// distribution. `~` and `~/…` are resolved against `$HOME`. A missing
/// directory prints `$HOME` (where the shell starts instead) and exits with
/// [`MISSING_EXIT`].
pub(crate) const DIR_CHECK_SH: &str =
    "d=$1; case $d in \"~\") d=$HOME ;; \"~/\"*) d=$HOME/${d#\"~/\"} ;; esac; \
     [ -d \"$d\" ] && exit 0; printf '%s' \"$HOME\"; exit 3";

/// Whether a starting directory exists, as far as the check could tell.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum StartDirState {
    /// The directory exists.
    Present,
    /// The directory does not exist. Carries the home directory the shell
    /// starts in instead, when the check could read it.
    Missing { home: Option<String> },
    /// The check could not tell; the directory is passed on unchanged.
    Unknown,
}

/// Where a starting directory lives, which decides how it is checked.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum StartDirKind {
    /// A path inside the distribution: `/…`, `~` or `~/…`.
    Linux,
    /// A Windows path: `C:\…`, `C:/…` or `\\server\share\…`.
    Windows,
    /// Anything else (a relative path): left to `wsl.exe`.
    Other,
}

/// Classify a starting directory, as `wsl.exe --cd` reads it.
pub(crate) fn start_dir_kind(dir: &str) -> StartDirKind {
    let bytes = dir.as_bytes();
    if dir.starts_with('/') || dir == HOME_DIR || dir.starts_with("~/") {
        StartDirKind::Linux
    } else if dir.starts_with("\\\\")
        || (bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && matches!(bytes[2], b'\\' | b'/'))
    {
        StartDirKind::Windows
    } else {
        StartDirKind::Other
    }
}

/// The `wsl.exe` arguments that run [`DIR_CHECK_SH`] for `dir` inside
/// `distribution`. `dir` is a positional argument, never spliced into the
/// program.
pub(crate) fn dir_check_args(distribution: &str, dir: &str) -> Vec<String> {
    distro_sh_args(distribution, DIR_CHECK_SH, &[dir])
}

/// Read the outcome of [`DIR_CHECK_SH`]: its exit status (`None` when
/// `wsl.exe` could not be run) and its stdout.
pub(crate) fn classify_dir_check(exit: Option<i32>, stdout: &[u8]) -> StartDirState {
    match exit {
        Some(0) => StartDirState::Present,
        Some(MISSING_EXIT) => {
            let home = String::from_utf8_lossy(stdout).trim().to_string();
            StartDirState::Missing {
                home: (!home.is_empty()).then_some(home),
            }
        }
        _ => StartDirState::Unknown,
    }
}

/// How the WSL shell starts: the `--cd` argument, and the fallback to report
/// when the configured directory was missing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct StartPlan {
    /// The value for `wsl.exe --cd`, or `None` to pass no `--cd`.
    pub cd: Option<String>,
    /// Set when the configured directory is missing and the shell starts in
    /// home instead.
    pub fallback: Option<DirectoryFallback>,
}

/// Decide how the shell starts for the configured `dir`. `check` is asked
/// only for a directory worth checking (not for no directory or plain `~`).
pub(crate) fn plan_start_dir(
    dir: Option<&str>,
    check: impl FnOnce(&str) -> StartDirState,
) -> StartPlan {
    let Some(dir) = dir.filter(|d| !d.trim().is_empty()) else {
        return StartPlan {
            cd: None,
            fallback: None,
        };
    };
    if dir == HOME_DIR {
        return StartPlan {
            cd: Some(dir.to_string()),
            fallback: None,
        };
    }
    match check(dir) {
        StartDirState::Missing { home } => StartPlan {
            cd: Some(HOME_DIR.to_string()),
            fallback: Some(DirectoryFallback {
                missing: dir.to_string(),
                started_in: Some(home.unwrap_or_else(|| HOME_DIR.to_string())),
            }),
        },
        StartDirState::Present | StartDirState::Unknown => StartPlan {
            cd: Some(dir.to_string()),
            fallback: None,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn missing(home: Option<&str>) -> StartDirState {
        StartDirState::Missing {
            home: home.map(String::from),
        }
    }

    #[test]
    fn no_directory_passes_no_cd_and_is_not_checked() {
        for dir in [None, Some(""), Some("  ")] {
            let plan = plan_start_dir(dir, |_| panic!("must not check"));
            assert_eq!(plan.cd, None);
            assert_eq!(plan.fallback, None);
        }
    }

    #[test]
    fn home_is_passed_on_without_a_check() {
        let plan = plan_start_dir(Some("~"), |_| panic!("must not check"));
        assert_eq!(plan.cd.as_deref(), Some("~"));
        assert_eq!(plan.fallback, None);
    }

    #[test]
    fn a_present_directory_is_passed_on() {
        let plan = plan_start_dir(Some("/srv/app"), |d| {
            assert_eq!(d, "/srv/app");
            StartDirState::Present
        });
        assert_eq!(plan.cd.as_deref(), Some("/srv/app"));
        assert_eq!(plan.fallback, None);
    }

    #[test]
    fn a_missing_directory_starts_in_home_and_reports_the_fallback() {
        let plan = plan_start_dir(Some("/srv/gone"), |_| missing(Some("/home/u")));
        assert_eq!(plan.cd.as_deref(), Some("~"));
        assert_eq!(
            plan.fallback,
            Some(DirectoryFallback {
                missing: "/srv/gone".into(),
                started_in: Some("/home/u".into()),
            })
        );
    }

    #[test]
    fn a_missing_directory_with_an_unknown_home_names_tilde() {
        let plan = plan_start_dir(Some("~/gone"), |_| missing(None));
        assert_eq!(plan.cd.as_deref(), Some("~"));
        let fallback = plan.fallback.expect("reported");
        assert_eq!(fallback.missing, "~/gone");
        assert_eq!(fallback.started_in.as_deref(), Some("~"));
    }

    #[test]
    fn an_unanswered_check_never_blocks() {
        let plan = plan_start_dir(Some("/srv/app"), |_| StartDirState::Unknown);
        assert_eq!(plan.cd.as_deref(), Some("/srv/app"));
        assert_eq!(plan.fallback, None);
    }

    #[test]
    fn kinds_follow_wsl_cd_rules() {
        assert_eq!(start_dir_kind("/home/u"), StartDirKind::Linux);
        assert_eq!(start_dir_kind("~"), StartDirKind::Linux);
        assert_eq!(start_dir_kind("~/src"), StartDirKind::Linux);
        assert_eq!(start_dir_kind("C:\\Users\\u"), StartDirKind::Windows);
        assert_eq!(start_dir_kind("d:/work"), StartDirKind::Windows);
        assert_eq!(start_dir_kind("\\\\server\\share"), StartDirKind::Windows);
        assert_eq!(start_dir_kind("src"), StartDirKind::Other);
        assert_eq!(start_dir_kind("~user"), StartDirKind::Other);
        assert_eq!(start_dir_kind("C:"), StartDirKind::Other);
    }

    #[test]
    fn the_check_passes_the_directory_as_an_argument() {
        let hostile = "/srv/$(rm -rf ~)/'a b'";
        let args = dir_check_args("Ubuntu", hostile);
        assert_eq!(
            args,
            vec![
                "-d",
                "Ubuntu",
                "--exec",
                "sh",
                "-c",
                DIR_CHECK_SH,
                "sh",
                hostile
            ]
        );
    }

    #[test]
    fn check_outcomes_classify() {
        assert_eq!(classify_dir_check(Some(0), b""), StartDirState::Present);
        assert_eq!(
            classify_dir_check(Some(MISSING_EXIT), b"/home/u"),
            missing(Some("/home/u"))
        );
        assert_eq!(
            classify_dir_check(Some(MISSING_EXIT), b" \n"),
            missing(None)
        );
        // wsl.exe's own failure, sh failures, and no process at all.
        for exit in [Some(-1), Some(1), Some(127), None] {
            assert_eq!(classify_dir_check(exit, b"x"), StartDirState::Unknown);
        }
    }

    /// The program itself, run by a real `sh` where there is one: the same
    /// POSIX shell rules apply inside the distribution.
    #[cfg(unix)]
    #[test]
    fn the_check_program_runs_under_sh() {
        let home = std::env::temp_dir().join(format!("dev2-wsl-start-dir-{}", std::process::id()));
        std::fs::create_dir_all(home.join("src")).unwrap();
        let run = |dir: &str| {
            let out = std::process::Command::new("sh")
                .args(["-c", DIR_CHECK_SH, "sh", dir])
                .env("HOME", &home)
                .output()
                .expect("run sh");
            classify_dir_check(out.status.code(), &out.stdout)
        };
        let home_str = home.display().to_string();
        assert_eq!(run(&home_str), StartDirState::Present);
        assert_eq!(run("~"), StartDirState::Present);
        assert_eq!(run("~/src"), StartDirState::Present);
        assert_eq!(run("~/gone"), missing(Some(&home_str)));
        assert_eq!(run("/no/such/dir/7000"), missing(Some(&home_str)));
        // A name with spaces and shell syntax is one argument, never code.
        assert_eq!(run("/no/such/$(echo x) 'a b'"), missing(Some(&home_str)));
        std::fs::remove_dir_all(&home).ok();
    }
}
