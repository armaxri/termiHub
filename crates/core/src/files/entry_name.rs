//! One rule for file names that come from somewhere else (#7293).
//!
//! A remote listing (SFTP, FTP, Docker, an agent) names its entries, and the
//! copy engines join those names onto a folder the user chose. A name is only
//! safe to join when it is exactly **one path component** on the machine that
//! receives it: `../../.zshrc` from a hostile server, or `..\..\Startup\x.bat`
//! (a legal Linux file name) on a Windows client, would otherwise write outside
//! that folder.
//!
//! This module is the single source of that rule:
//!
//! - [`check_entry_name`] *rejects* a name, with a typed reason. The copy
//!   engines skip and report a rejected entry; they never rename it.
//! - [`sanitize_entry_name`] *rewrites* a name into a safe component. Only the
//!   drag-out staging copy uses it: its files live in a private folder the user
//!   never named, so a rewritten name cannot overwrite anything of theirs.
//! - [`is_listable_name`] and [`retain_listable`] drop the rows a listing can
//!   only produce when it is broken or hostile (a name with `/` or NUL, `.`,
//!   `..`), at each backend's listing.
//! - [`check_download_destination`] is the second line of defence in the
//!   backend write path.
//!
//! The frontend mirrors [`check_entry_name`] in `app/src/utils/remoteEntryName.ts`;
//! both are checked against `app/src/test/fixtures/entry-names/entry-name-vectors.json`
//! so they cannot drift.

use std::fmt;
use std::path::Component;

use super::FileEntry;

/// Characters no Windows file name may contain (besides the separators and
/// control characters, which every platform rejects).
const WINDOWS_INVALID_CHARS: &[char] = &['<', '>', ':', '"', '|', '?', '*'];

/// Device names Windows reserves in every folder, with or without an extension
/// (`NUL.txt` opens the null device).
const WINDOWS_RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$", "COM0", "COM1", "COM2", "COM3", "COM4",
    "COM5", "COM6", "COM7", "COM8", "COM9", "COM¹", "COM²", "COM³", "LPT0", "LPT1", "LPT2", "LPT3",
    "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9", "LPT¹", "LPT²", "LPT³",
];

/// Why a name is not a single safe path component.
///
/// The wire names (`snake_case`) match the reasons of the frontend mirror.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EntryNameProblem {
    /// The name is empty.
    Empty,
    /// The name is `.` or `..`.
    DotName,
    /// The name contains `/` or `\`.
    Separator,
    /// The name contains NUL or another control character.
    ControlCharacter,
    /// The name starts with a drive prefix such as `C:`.
    DrivePrefix,
    /// A character Windows does not allow in a file name (`<>:"|?*`).
    WindowsInvalidCharacter,
    /// A device name Windows reserves (`CON`, `NUL.txt`, `COM1`, …).
    WindowsReservedName,
    /// Windows drops a trailing dot or space, so the file would get another name.
    TrailingDotOrSpace,
}

impl EntryNameProblem {
    /// The stable wire name of the reason, as the frontend mirror spells it.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Empty => "empty",
            Self::DotName => "dot_name",
            Self::Separator => "separator",
            Self::ControlCharacter => "control_character",
            Self::DrivePrefix => "drive_prefix",
            Self::WindowsInvalidCharacter => "windows_invalid_character",
            Self::WindowsReservedName => "windows_reserved_name",
            Self::TrailingDotOrSpace => "trailing_dot_or_space",
        }
    }
}

impl fmt::Display for EntryNameProblem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let text = match self {
            Self::Empty => "the name is empty",
            Self::DotName => "the name is “.” or “..”",
            Self::Separator => "the name contains a path separator",
            Self::ControlCharacter => "the name contains a control character",
            Self::DrivePrefix => "the name starts with a drive letter",
            Self::WindowsInvalidCharacter => "the name contains a character Windows does not allow",
            Self::WindowsReservedName => "the name is reserved on Windows",
            Self::TrailingDotOrSpace => "the name ends with a dot or a space",
        };
        f.write_str(text)
    }
}

/// Whether `name` is a Windows device name (`CON`, `nul.txt`, `COM1.tar.gz`):
/// the part before the first dot, trailing spaces ignored, compared without case.
pub fn is_windows_reserved_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").trim_end_matches(' ');
    WINDOWS_RESERVED_NAMES
        .iter()
        .any(|reserved| reserved.eq_ignore_ascii_case(stem))
}

/// Whether `name` starts with a drive prefix (`C:`, `c:foo`).
fn has_drive_prefix(name: &str) -> bool {
    let mut chars = name.chars();
    matches!(
        (chars.next(), chars.next()),
        (Some(letter), Some(':')) if letter.is_ascii_alphabetic()
    )
}

/// Check that `name` is exactly one safe path component.
///
/// Every platform rejects an empty name, `.`, `..`, both separators (`/` and
/// `\`, so a UNC prefix is covered too), NUL and other control characters, and
/// a drive prefix. With `windows` set, the rules of a Windows destination apply
/// as well: reserved device names, the characters `<>:"|?*`, and a trailing
/// dot or space (which Windows strips, so the file would land under another
/// name).
pub fn check_entry_name(name: &str, windows: bool) -> Result<(), EntryNameProblem> {
    if name.is_empty() {
        return Err(EntryNameProblem::Empty);
    }
    if name == "." || name == ".." {
        return Err(EntryNameProblem::DotName);
    }
    if name.contains(['/', '\\']) {
        return Err(EntryNameProblem::Separator);
    }
    if name.chars().any(char::is_control) {
        return Err(EntryNameProblem::ControlCharacter);
    }
    if has_drive_prefix(name) {
        return Err(EntryNameProblem::DrivePrefix);
    }
    if windows {
        if name.contains(WINDOWS_INVALID_CHARS) {
            return Err(EntryNameProblem::WindowsInvalidCharacter);
        }
        if name.ends_with(['.', ' ']) {
            return Err(EntryNameProblem::TrailingDotOrSpace);
        }
        if is_windows_reserved_name(name) {
            return Err(EntryNameProblem::WindowsReservedName);
        }
    }
    Ok(())
}

/// [`check_entry_name`] with the rules of the machine this code runs on, for a
/// name about to become a local file.
pub fn check_local_entry_name(name: &str) -> Result<(), EntryNameProblem> {
    check_entry_name(name, cfg!(windows))
}

/// Rewrite a name from a remote listing into a single safe local component.
///
/// Only for a copy into a private folder the user never named (the drag-out
/// staging copy): separators and the characters Windows does not allow become
/// `_`, other control characters are dropped, a trailing dot or space is
/// trimmed, a Windows device name gets a `_` prefix, and a name that would still
/// resolve to the folder itself (`""`, `.`, `..`) falls back to `download`. A
/// copy into a folder the user chose rejects with [`check_entry_name`] instead.
pub fn sanitize_entry_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|c| !c.is_control() || *c == '\0')
        .map(|c| {
            if c == '/' || c == '\\' || c == '\0' || WINDOWS_INVALID_CHARS.contains(&c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    // Windows silently strips trailing dots/spaces, which could collide names.
    let trimmed = cleaned.trim_end_matches(['.', ' ']);
    if trimmed.is_empty() {
        "download".to_string()
    } else if is_windows_reserved_name(trimmed) {
        format!("_{trimmed}")
    } else {
        trimmed.to_string()
    }
}

/// Whether a listing row's name can be a real entry of a POSIX directory: not
/// empty, not `.` or `..`, and free of `/` and NUL. A row failing this was
/// forged or corrupted by the server (or by a parser it confused), so it names
/// no file the user could act on.
///
/// `\`, control characters and Windows-only rules are not checked here: those
/// are legal names on a Linux host, so the entry is listed, and the copy engines
/// reject it only where it would land unsafely.
pub fn is_listable_name(name: &str) -> bool {
    !name.is_empty() && name != "." && name != ".." && !name.contains(['/', '\0'])
}

/// Drop the rows of a remote listing whose name fails [`is_listable_name`],
/// logging each one (with the core `tracing` feature). `backend` names the source in the log (`sftp`, `ftp`, …).
pub fn retain_listable(entries: Vec<FileEntry>, backend: &str) -> Vec<FileEntry> {
    entries
        .into_iter()
        .filter(|entry| {
            let ok = is_listable_name(&entry.name);
            // Logged when the consumer opts into the core `tracing` feature.
            #[cfg(feature = "tracing")]
            if !ok {
                tracing::warn!(
                    backend,
                    name = ?entry.name,
                    "Dropped a listing row whose name is not a single path component"
                );
            }
            #[cfg(not(feature = "tracing"))]
            let _ = backend;
            ok
        })
        .collect()
}

/// Why the backend refused a local download destination.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DestinationRefusal {
    /// The path has no file name, or a `..` / `.` component.
    NotContained,
    /// The final component is not a safe name on this machine.
    UnsafeName(EntryNameProblem),
    /// The final component is a symbolic link that points outside its folder.
    SymlinkEscapes,
}

impl fmt::Display for DestinationRefusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotContained => f.write_str("the destination path leaves its folder"),
            Self::UnsafeName(problem) => write!(f, "{problem}"),
            Self::SymlinkEscapes => {
                f.write_str("the destination is a symbolic link that points outside its folder")
            }
        }
    }
}

/// Second line of defence for a download (#7293): refuse to write `local_path`
/// unless it stays inside the folder it names.
///
/// The copy engines join validated names onto the folder the user chose, so a
/// path that reaches here with a `..` or `.` component, a final component that
/// is not one safe name on this machine ([`check_local_entry_name`]), or a
/// final component that is a symbolic link resolving outside its parent folder
/// can only come from a name that slipped past them. Components are parsed with
/// this platform's separators, so on Windows a `\` inside a joined name counts.
pub fn check_download_destination(local_path: &str) -> Result<(), DestinationRefusal> {
    // A raw address (#7842) is checked as the path it names.
    let decoded =
        super::raw_path::fs_path(local_path).map_err(|_| DestinationRefusal::NotContained)?;
    let path = decoded.as_path();
    if path
        .components()
        .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
    {
        return Err(DestinationRefusal::NotContained);
    }
    let Some(name) = path.file_name() else {
        return Err(DestinationRefusal::NotContained);
    };
    check_local_entry_name(&name.to_string_lossy()).map_err(DestinationRefusal::UnsafeName)?;
    let is_symlink = std::fs::symlink_metadata(path)
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false);
    if is_symlink {
        let parent = path.parent().and_then(|p| std::fs::canonicalize(p).ok());
        let target = std::fs::canonicalize(path).ok();
        let contained = match (parent, target) {
            (Some(parent), Some(target)) => target.parent() == Some(parent.as_path()),
            _ => false,
        };
        if !contained {
            return Err(DestinationRefusal::SymlinkEscapes);
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "entry_name_tests.rs"]
mod tests;
