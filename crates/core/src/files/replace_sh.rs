//! The staged upload's plan and swap as POSIX `sh` programs (#7360, #7375),
//! for the backends that reach their files through a shell rather than a
//! filesystem the process can open: a Docker container (`docker exec`) and a
//! WSL distribution (`wsl.exe --exec sh`).
//!
//! - [`PLAN_UPLOAD_SCRIPT`] decides, before any byte is written, whether an
//!   upload writes a hidden partial and swaps it into place, or writes the
//!   destination itself; [`parse_replace_plan`] reads its answer.
//! - [`REPLACE_SCRIPT`] moves the finished partial over the destination with
//!   `mv -f` within one folder (a `rename(2)`).
//!
//! **No shell injection.** Both scripts are fixed constants; the paths reach
//! them only as positional arguments (`sh -c SCRIPT sh DEST PARTIAL`) and are
//! always referenced quoted, so no path byte is ever parsed as shell syntax.

use super::ReplacePlan;
use crate::errors::FileError;

/// Decide how an upload writes the file `$1` (#7360), before any byte is
/// written, and print one token:
///
/// - `staged`: `$1` is missing or a plain file with one name, and the partial
///   `$2` beside it could be created (it is kept, not truncated, so a resumed
///   upload continues it);
/// - `inplace-new`: nothing is at `$1`, but the partial cannot be used;
/// - `inplace-existing`: `$1` is a symbolic link (a move would replace the
///   link, not the file it points at), not a plain file, has more than one
///   hard link (a move would split it from its other names), or its folder
///   does not let us create the partial.
///
/// The link count comes from `stat -c %h` (GNU, busybox) or `stat -f %l`
/// (BSD); a system that offers neither is taken at one link.
pub(crate) const PLAN_UPLOAD_SCRIPT: &str = r#"if [ -L "$1" ]; then echo inplace-existing; exit 0; fi
e=new
if [ -e "$1" ]; then
  [ -f "$1" ] || { echo inplace-existing; exit 0; }
  n=$(stat -c %h -- "$1" 2>/dev/null || stat -f %l -- "$1" 2>/dev/null)
  case $n in ''|*[!0-9]*) ;; *) [ "$n" -gt 1 ] && { echo inplace-existing; exit 0; } ;; esac
  e=existing
fi
command -v mv >/dev/null 2>&1 || { echo "inplace-$e"; exit 0; }
if [ -L "$2" ] || { [ -e "$2" ] && [ ! -f "$2" ]; }; then echo "inplace-$e"; exit 0; fi
if ( : >> "$2" ) 2>/dev/null; then echo staged; else echo "inplace-$e"; fi
exit 0"#;

/// Move the finished partial `$1` over `$2` in one step (#7360). The checks
/// of the plan are made again first (#7375): a `$2` that has since become a
/// symbolic link, a directory, a special file or a file with another hard
/// link prints `refused` and nothing is moved ([`parse_replace_outcome`]). A
/// partial that is not a plain file fails. Otherwise the partial takes the
/// permission bits and, where allowed, the owner of the plain file it
/// replaces (a file written in place would have kept them); both are
/// best-effort. `mv` within one folder is a `rename`, so `$2` holds either the
/// old file or the new one, never a mix.
pub(crate) const REPLACE_SCRIPT: &str = r#"if [ -L "$1" ] || [ ! -f "$1" ]; then echo 'partial is not a regular file' >&2; exit 1; fi
if [ -L "$2" ] || { [ -e "$2" ] && [ ! -f "$2" ]; }; then echo refused; exit 0; fi
if [ -f "$2" ]; then
  n=$(stat -c %h -- "$2" 2>/dev/null || stat -f %l -- "$2" 2>/dev/null)
  case $n in ''|*[!0-9]*) ;; *) [ "$n" -gt 1 ] && { echo refused; exit 0; } ;; esac
  m=$(stat -c %a -- "$2" 2>/dev/null || stat -f %Lp -- "$2" 2>/dev/null)
  case $m in ''|*[!0-7]*) ;; *) chmod "$m" "$1" 2>/dev/null ;; esac
  o=$(stat -c %u:%g -- "$2" 2>/dev/null || stat -f %u:%g -- "$2" 2>/dev/null)
  case $o in ''|*[!0-9:]*) ;; *) chown "$o" "$1" 2>/dev/null ;; esac
fi
exec mv -f "$1" "$2""#;

/// What [`write_file_script`] runs after its two helper functions: the save
/// itself, with base64 on stdin, `$1` the destination and `$2` the partial.
///
/// An in-place write is chosen before stdin is read, so nothing is lost on
/// the way. A destination that has turned into a link or a second name
/// between the plan and the swap (`refused`) is written in place from the
/// finished partial.
#[cfg(feature = "docker")]
const WRITE_FILE_BODY: &str = r#"p=inplace
if [ ! -e "$1" ] || [ -w "$1" ]; then p=$(plan "$1" "$2"); fi
if [ "$p" = staged ]; then
  if base64 -d > "$2" && r=$(replace "$2" "$1"); then
    if [ "$r" = refused ]; then cat -- "$2" > "$1"; s=$?; rm -f -- "$2"; exit $s; fi
    exit 0
  fi
  rm -f -- "$2"
  exit 1
fi
base64 -d > "$1""#;

/// The editor's whole-file save as one `sh` program (#7725), run as
/// `sh -c SCRIPT sh DEST PARTIAL` with the new contents base64 encoded on
/// stdin. It uses the upload's plan ([`PLAN_UPLOAD_SCRIPT`]) and swap
/// ([`REPLACE_SCRIPT`]): the contents are decoded into the partial, which
/// then takes the destination's mode and, where allowed, owner, and is moved
/// over it. A decode that fails or is cut off removes the partial and leaves
/// the destination whole. A destination we may not write, a symbolic link,
/// a file with another hard link, or a folder that refuses the partial is
/// written in place, as before. Paths reach it only as quoted positionals.
#[cfg(feature = "docker")]
pub(crate) fn write_file_script() -> String {
    format!("plan() {{\n{PLAN_UPLOAD_SCRIPT}\n}}\nreplace() {{\n{REPLACE_SCRIPT}\n}}\n{WRITE_FILE_BODY}")
}

/// Read the output of a [`REPLACE_SCRIPT`] that exited cleanly: `refused`
/// means the destination can no longer be replaced by a rename and nothing
/// was moved ([`FileError::NotSupported`], as `fs_replace_file` answers).
/// Pure.
pub(crate) fn parse_replace_outcome(output: &str) -> Result<(), FileError> {
    if output.trim() == "refused" {
        Err(FileError::NotSupported)
    } else {
        Ok(())
    }
}

/// Parse [`PLAN_UPLOAD_SCRIPT`] output. Anything unexpected writes in place
/// over a file taken to exist, so nothing is ever moved over it or removed.
/// Pure.
pub(crate) fn parse_replace_plan(output: &str) -> ReplacePlan {
    match output.trim() {
        "staged" => ReplacePlan::Staged,
        "inplace-new" => ReplacePlan::InPlace { existed: false },
        _ => ReplacePlan::InPlace { existed: true },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plan_output_is_parsed_conservatively() {
        assert_eq!(parse_replace_plan("staged\n"), ReplacePlan::Staged);
        assert_eq!(
            parse_replace_plan("inplace-new\n"),
            ReplacePlan::InPlace { existed: false }
        );
        for other in ["inplace-existing\n", "", "sh: mv: not found"] {
            assert_eq!(
                parse_replace_plan(other),
                ReplacePlan::InPlace { existed: true },
                "{other:?}"
            );
        }
    }

    #[test]
    fn scripts_reference_paths_only_as_quoted_positionals() {
        for script in [PLAN_UPLOAD_SCRIPT, REPLACE_SCRIPT] {
            for (i, _) in script.match_indices('$') {
                let rest = &script[i + 1..];
                // A quoted positional, or one of the scripts' own variables
                // (`$n`, `$m`, `$o`, `$e`) — never a path byte.
                let quoted =
                    (rest.starts_with('1') || rest.starts_with('2')) && script[..i].ends_with('"');
                let own = ["n", "m", "o", "e", "("]
                    .iter()
                    .any(|v| rest.starts_with(v));
                assert!(quoted || own, "{script}");
            }
        }
    }

    /// Run `script` with `sh -c` on the host, the paths as positionals.
    #[cfg(unix)]
    fn run(script: &str, a: &std::path::Path, b: &std::path::Path) -> std::process::Output {
        std::process::Command::new("sh")
            .arg("-c")
            .arg(script)
            .arg("sh")
            .arg(a)
            .arg(b)
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .output()
            .expect("run sh")
    }

    #[cfg(unix)]
    fn plan(dest: &std::path::Path, partial: &std::path::Path) -> ReplacePlan {
        let out = run(PLAN_UPLOAD_SCRIPT, dest, partial);
        parse_replace_plan(&String::from_utf8_lossy(&out.stdout))
    }

    /// The scripts' decisions on a real POSIX `sh` (#7375): what a WSL
    /// distribution and a container run.
    #[cfg(unix)]
    #[test]
    fn the_plan_stages_only_a_plain_file_with_one_name() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("a.txt");
        let partial = dir.path().join(".a.txt.t.termihub-part");

        // Nothing there yet: staged, and the partial is created.
        assert_eq!(plan(&dest, &partial), ReplacePlan::Staged);
        assert!(partial.is_file());
        std::fs::remove_file(&partial).unwrap();

        // A plain file: staged.
        std::fs::write(&dest, b"old").unwrap();
        assert_eq!(plan(&dest, &partial), ReplacePlan::Staged);
        std::fs::remove_file(&partial).unwrap();

        // A second hard link: in place, the file counted as there.
        let other = dir.path().join("b.txt");
        std::fs::hard_link(&dest, &other).unwrap();
        assert_eq!(
            plan(&dest, &partial),
            ReplacePlan::InPlace { existed: true }
        );
        assert!(!partial.exists(), "an in-place plan creates no partial");
        std::fs::remove_file(&other).unwrap();

        // A symbolic link: in place.
        let link = dir.path().join("link.txt");
        std::os::unix::fs::symlink(&dest, &link).unwrap();
        assert_eq!(
            plan(&link, &partial),
            ReplacePlan::InPlace { existed: true }
        );

        // A directory where the partial goes: in place, the destination new.
        let fresh = dir.path().join("fresh.txt");
        std::fs::create_dir(&partial).unwrap();
        assert_eq!(
            plan(&fresh, &partial),
            ReplacePlan::InPlace { existed: false }
        );
    }

    /// The swap refuses a destination the plan would not have staged, and
    /// moves nothing (#7375).
    #[cfg(unix)]
    #[test]
    fn the_swap_refuses_a_link_and_a_second_name_and_moves_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("a.txt");
        let partial = dir.path().join(".a.txt.t.termihub-part");
        std::fs::write(&dest, b"old").unwrap();
        std::fs::write(&partial, b"new").unwrap();

        let other = dir.path().join("b.txt");
        std::fs::hard_link(&dest, &other).unwrap();
        let out = run(REPLACE_SCRIPT, &partial, &dest);
        assert!(out.status.success(), "{out:?}");
        let refused = parse_replace_outcome(&String::from_utf8_lossy(&out.stdout));
        assert!(matches!(refused, Err(FileError::NotSupported)), "{out:?}");
        assert_eq!(std::fs::read(&dest).unwrap(), b"old");
        assert_eq!(std::fs::read(&partial).unwrap(), b"new");
        std::fs::remove_file(&other).unwrap();

        let link = dir.path().join("link.txt");
        std::os::unix::fs::symlink(&dest, &link).unwrap();
        let out = run(REPLACE_SCRIPT, &partial, &link);
        let refused = parse_replace_outcome(&String::from_utf8_lossy(&out.stdout));
        assert!(matches!(refused, Err(FileError::NotSupported)), "{out:?}");
        assert!(link.is_symlink());
        assert!(partial.is_file());

        // A partial that is not a plain file is never moved.
        let not_a_file = dir.path().join(".dir.termihub-part");
        std::fs::create_dir(&not_a_file).unwrap();
        let out = run(REPLACE_SCRIPT, &not_a_file, &dest);
        assert!(!out.status.success(), "{out:?}");
        assert_eq!(std::fs::read(&dest).unwrap(), b"old");
    }

    #[test]
    fn only_refused_is_read_as_a_refused_swap() {
        assert!(matches!(
            parse_replace_outcome("refused\n"),
            Err(FileError::NotSupported)
        ));
        assert!(parse_replace_outcome("").is_ok());
    }

    /// The swap keeps the mode of the file it replaces and moves the partial
    /// over it whole.
    #[cfg(unix)]
    #[test]
    fn the_swap_moves_the_partial_over_and_keeps_the_mode() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("a.txt");
        let partial = dir.path().join(".a.txt.t.termihub-part");
        std::fs::write(&dest, b"old").unwrap();
        std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o640)).unwrap();
        std::fs::write(&partial, b"the new contents").unwrap();

        let out = run(REPLACE_SCRIPT, &partial, &dest);
        assert!(out.status.success(), "{out:?}");
        assert!(parse_replace_outcome(&String::from_utf8_lossy(&out.stdout)).is_ok());
        assert_eq!(std::fs::read(&dest).unwrap(), b"the new contents");
        assert!(!partial.exists());
        let mode = std::fs::metadata(&dest).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o640);
    }
}

#[cfg(all(test, unix, feature = "docker"))]
#[path = "replace_sh_write_tests.rs"]
mod write_tests;
