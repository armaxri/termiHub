//! The host's environment for programs termiHub starts when it runs as an
//! AppImage (#7305).
//!
//! An AppImage runs with a private environment: its `AppRun` and GTK hook
//! export `LD_LIBRARY_PATH`, `PYTHONHOME`, `PYTHONPATH`, `PERLLIB`,
//! `QT_PLUGIN_PATH`, `GST_PLUGIN_SYSTEM_PATH`, `GTK_*`, `GDK_PIXBUF_MODULE_FILE`,
//! `GIO_MODULE_DIR`, `GI_TYPELIB_PATH`, `GSETTINGS_SCHEMA_DIR`, `XDG_DATA_DIRS`
//! and a `PATH` prefix, all pointing into the mounted image (`$APPDIR`). The
//! app needs them to find its own WebKitGTK; a program of the host does not.
//! A local shell that inherits them cannot start `python3` (its home is inside
//! the image), and host GUI programs load the image's GTK and GLib first.
//!
//! [`HostEnv`] is the list of changes that turns the app's environment back
//! into the host's. Every user-facing child gets it: local shells, the VS Code
//! launcher, the file manager, programs an automation runs. The app's own
//! environment is never modified.
//!
//! Outside an AppImage the list is empty and nothing changes: it is only
//! filled when `$APPDIR` is set **and** the running executable lies inside it,
//! so a `.deb` install started from a shell that merely carries another
//! AppImage's `APPDIR` is left alone.
//!
//! What is undone:
//!
//! - Every variable holding a path inside `$APPDIR`, alone or as an entry of a
//!   `:`-separated list. Those entries are dropped (with the empty entries
//!   `AppRun`'s `…:$OLD` leaves behind, which `LD_LIBRARY_PATH` would read as
//!   the working folder); a variable left with nothing is removed.
//! - Variables the AppImage sets to a value that is no path: `GTK_THEME` (the
//!   hook forces Adwaita), and the runtime's own `APPDIR`, `APPIMAGE`, `ARGV0`
//!   and `OWD` (`ARGV0` changes how zsh names every program it starts).
//! - Where a launcher saved the value it replaced, as `<NAME>_ORIG` or
//!   `APPIMAGE_ORIGINAL_<NAME>`, that value is restored as it was and the
//!   saved copy is removed. Tauri's `AppRun` saves none; stripping is what
//!   applies there.
//!
//! AppImages exist only on Linux. Elsewhere [`HostEnv::current`] is always
//! empty and [`appimage_file`] always `None`, without reading the
//! environment. [`HostEnv::from_vars`] and [`appimage_file_from`] read the
//! variables as a POSIX system writes them (`:`-separated lists, `/`-rooted
//! paths); on Windows, where neither holds, they find no AppImage either.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;

/// Variables an AppImage sets to something other than a path into `$APPDIR`.
const APPIMAGE_ONLY_VARS: &[&str] = &["APPDIR", "APPIMAGE", "ARGV0", "OWD", "GTK_THEME"];

/// The changes that turn the app's environment into the host's.
///
/// Empty outside an AppImage. See the [module docs](self).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HostEnv {
    /// `(name, Some(value))` sets a variable, `(name, None)` removes it.
    changes: Vec<(OsString, Option<OsString>)>,
}

impl HostEnv {
    /// Work out the changes for a process with the environment `vars` whose
    /// executable is `exe`. Reads nothing from the real environment.
    pub fn from_vars<I>(vars: I, exe: &Path) -> Self
    where
        I: IntoIterator<Item = (OsString, OsString)>,
    {
        let vars: Vec<(OsString, OsString)> = vars.into_iter().collect();
        let lookup = |name: &OsStr| {
            vars.iter()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.as_os_str())
        };
        let Some(appdir) = own_appdir(lookup(OsStr::new("APPDIR")), exe) else {
            return Self::default();
        };

        let mut changes: Vec<(OsString, Option<OsString>)> = Vec::new();
        let mut saved_copies: Vec<OsString> = Vec::new();
        for (name, value) in &vars {
            let named = name
                .to_str()
                .is_some_and(|name| APPIMAGE_ONLY_VARS.contains(&name));
            let cleaned = if named {
                Some(None)
            } else {
                without_appdir_entries(value, appdir)
            };
            let Some(mut cleaned) = cleaned else {
                continue;
            };
            for saved_name in saved_names(name) {
                if let Some(original) = lookup(&saved_name) {
                    cleaned = Some(original.to_os_string()).filter(|value| !value.is_empty());
                    saved_copies.push(saved_name);
                    break;
                }
            }
            changes.push((name.clone(), cleaned));
        }
        for saved in saved_copies {
            if !changes.iter().any(|(name, _)| *name == saved) {
                changes.push((saved, None));
            }
        }
        Self { changes }
    }

    /// The changes for this process, worked out once on first use. Always
    /// empty off Linux.
    pub fn current() -> &'static HostEnv {
        static CURRENT: OnceLock<HostEnv> = OnceLock::new();
        CURRENT.get_or_init(|| {
            if !cfg!(target_os = "linux") {
                return Self::default();
            }
            Self::from_current_process()
        })
    }

    /// [`HostEnv::from_vars`] over this process's environment and executable.
    fn from_current_process() -> Self {
        match std::env::current_exe() {
            Ok(exe) => {
                let host = Self::from_vars(std::env::vars_os(), &exe);
                #[cfg(feature = "tracing")]
                if !host.is_unchanged() {
                    tracing::info!(
                        variables = host.changes.len(),
                        "running as an AppImage: programs started from here get the host's \
                         environment, not the image's"
                    );
                }
                host
            }
            Err(_) => Self::default(),
        }
    }

    /// Whether there is nothing to undo (always, outside an AppImage).
    pub fn is_unchanged(&self) -> bool {
        self.changes.is_empty()
    }

    /// Each change: `(name, Some(value))` to set, `(name, None)` to remove.
    /// For command builders other than [`Command`].
    pub fn changes(&self) -> impl Iterator<Item = (&OsStr, Option<&OsStr>)> {
        self.changes
            .iter()
            .map(|(name, value)| (name.as_os_str(), value.as_deref()))
    }

    /// Give `command` the host's environment. Call it before setting the
    /// command's own variables, so those still win.
    pub fn apply<'c>(&self, command: &'c mut Command) -> &'c mut Command {
        for (name, value) in self.changes() {
            match value {
                Some(value) => command.env(name, value),
                None => command.env_remove(name),
            };
        }
        command
    }
}

/// A command for a program of the host: [`no_window_command`] with the
/// [current host environment](HostEnv::current) applied.
///
/// Use it for everything the user's desktop provides (`code`, `xdg-open`,
/// `xauth`). Identical to [`no_window_command`] outside an AppImage.
///
/// [`no_window_command`]: super::no_window::no_window_command
pub fn host_command<S: AsRef<OsStr>>(program: S) -> Command {
    let mut command = super::no_window::no_window_command(program);
    HostEnv::current().apply(&mut command);
    command
}

/// The `.AppImage` file a process with the environment `vars` and the
/// executable `exe` runs from: `$APPIMAGE`, when it is an absolute path and
/// `exe` lies inside `$APPDIR`. `None` for every other install, also one that
/// merely inherited another AppImage's variables.
///
/// The executable of an AppImage is a file of a mount that exists only while
/// the app runs (`/tmp/.mount_…/usr/bin/termihub`), with a new name on every
/// start. Whatever must outlive the run or sit beside the app (a file-manager
/// entry, the portable `data/` folder) goes by this file instead (#7316).
pub fn appimage_file_from<I>(vars: I, exe: &Path) -> Option<PathBuf>
where
    I: IntoIterator<Item = (OsString, OsString)>,
{
    let mut appdir = None;
    let mut appimage = None;
    for (name, value) in vars {
        if name == "APPDIR" {
            appdir = Some(value);
        } else if name == "APPIMAGE" {
            appimage = Some(value);
        }
    }
    own_appdir(appdir.as_deref(), exe)?;
    appimage
        .map(PathBuf::from)
        .filter(|file| file.is_absolute())
}

/// The `.AppImage` file this process runs from, worked out once; see
/// [`appimage_file_from`].
pub fn appimage_file() -> Option<&'static Path> {
    static CURRENT: OnceLock<Option<PathBuf>> = OnceLock::new();
    CURRENT
        .get_or_init(|| {
            if !cfg!(target_os = "linux") {
                return None;
            }
            let exe = std::env::current_exe().ok()?;
            appimage_file_from(std::env::vars_os(), &exe)
        })
        .as_deref()
}

/// `appdir` as a path when it is set and `exe` lies inside it: this process
/// is the AppImage's own program. Never on Windows: no AppImage runs there,
/// and its `;`-separated lists and drive-rooted paths are not what the rest
/// of this module parses.
fn own_appdir<'a>(appdir: Option<&'a OsStr>, exe: &Path) -> Option<&'a Path> {
    if !cfg!(unix) {
        return None;
    }
    let appdir = Path::new(appdir.filter(|dir| !dir.is_empty())?);
    exe_is_inside(exe, appdir).then_some(appdir)
}

/// Whether `exe` lies inside `appdir`, also when `appdir` names it through a
/// symlink (the executable's path is always resolved).
fn exe_is_inside(exe: &Path, appdir: &Path) -> bool {
    exe.starts_with(appdir)
        || std::fs::canonicalize(appdir).is_ok_and(|resolved| exe.starts_with(resolved))
}

/// `value` without its entries inside `appdir`: `None` when it has none
/// (leave the variable alone), `Some(None)` when nothing else is left (remove
/// it), `Some(Some(rest))` otherwise.
fn without_appdir_entries(value: &OsStr, appdir: &Path) -> Option<Option<OsString>> {
    let entries: Vec<_> = std::env::split_paths(value).collect();
    if !entries.iter().any(|entry| entry.starts_with(appdir)) {
        return None;
    }
    let kept = entries
        .into_iter()
        .filter(|entry| !entry.as_os_str().is_empty() && !entry.starts_with(appdir));
    // Joining only fails for an entry containing the separator, which a split
    // cannot produce.
    let rest = std::env::join_paths(kept).ok()?;
    Some(Some(rest).filter(|rest| !rest.is_empty()))
}

/// The names under which a launcher may have saved the original of `name`.
fn saved_names(name: &OsStr) -> [OsString; 2] {
    let mut suffixed = name.to_os_string();
    suffixed.push("_ORIG");
    let mut prefixed = OsString::from("APPIMAGE_ORIGINAL_");
    prefixed.push(name);
    [suffixed, prefixed]
}

#[cfg(test)]
#[path = "host_env_tests.rs"]
mod tests;
