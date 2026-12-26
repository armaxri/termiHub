use std::path::{Path, PathBuf};

use crate::config::expand_tilde_only;
use crate::errors::FileError;

use super::owner::OwnerNames;
use super::raw_path::{display_path, fs_path, raw_path_of};
use super::utils::{chrono_from_epoch, normalize_path_separators, normalize_platform_path};
use super::FileEntry;

/// List directory contents, filtering out `.` and `..`.
///
/// Results are sorted with directories first, then by name (case-insensitive).
pub fn list_dir_sync(path: &str) -> Result<Vec<FileEntry>, std::io::Error> {
    let dir = normalized_fs_path(path)?;
    let entries = std::fs::read_dir(&dir)?;

    let mut result = Vec::new();
    // One user/group lookup per distinct id for the whole listing (#8318).
    let mut owners = OwnerNames::default();
    for entry in entries {
        let entry = entry?;
        let os_name = entry.file_name();
        // A name that is not valid UTF-8 is listed lossily and flagged (#7735).
        let undecodable_name = os_name.to_str().is_none();
        let name = os_name.to_string_lossy().to_string();

        if name == "." || name == ".." {
            continue;
        }

        // `DirEntry::metadata()` uses `symlink_metadata` semantics (it does NOT
        // follow the link), so a symlink's own type/size lands here. Resolving
        // through `resolve_entry_metadata` follows the link for `is_directory`
        // (and stats) so a symlink-to-dir is navigable, while a dangling/looping
        // link degrades to the link's own metadata instead of aborting the list.
        //
        // An entry removed between `read_dir` and this stat (a busy directory
        // such as `$HOME`, where other processes churn temp files) is skipped
        // rather than failing the whole listing (#2805).
        let own_metadata = match entry.metadata() {
            Ok(metadata) => metadata,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e),
        };
        let file_type = entry.file_type().ok();
        let is_symlink_entry = file_type.is_some_and(|ft| ft.is_symlink());
        // The entry's own attribute, not a link target's (#7185).
        let hidden = attribute_hidden(&own_metadata);
        let (metadata, is_directory) =
            resolve_entry_metadata(&entry.path(), is_symlink_entry, own_metadata);
        let size = metadata.len();

        let modified = metadata
            .modified()
            .ok()
            .and_then(|t| {
                t.duration_since(std::time::UNIX_EPOCH)
                    .ok()
                    .map(|d| chrono_from_epoch(d.as_secs()))
            })
            .unwrap_or_default();

        let permissions = get_permissions(&metadata);
        let owner = owners.of_metadata(&metadata);

        // The non-following `file_type` detects the link and `read_link` records
        // its target; `is_directory` above already reflects the followed target,
        // so a symlink-to-dir is both flagged `is_symlink` and navigable.
        let (is_symlink, symlink_target) = read_symlink(file_type, &entry.path());

        let full_path = normalize_path_separators(&entry.path().to_string_lossy());
        // A path that is not valid UTF-8 is addressed by its bytes (#7824).
        let raw_path = raw_path_of(&entry.path());

        result.push(FileEntry {
            name,
            path: full_path,
            is_directory,
            size,
            modified,
            permissions,
            // Writability is derived only for the desktop SFTP browser (#1324).
            writable: None,
            is_symlink,
            symlink_target,
            hidden,
            undecodable_name,
            raw_path,
            owner,
        });
    }

    result.sort_by(|a, b| {
        b.is_directory
            .cmp(&a.is_directory)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    Ok(result)
}

/// Get permission string from metadata (Unix only).
#[cfg(unix)]
fn get_permissions(metadata: &std::fs::Metadata) -> Option<String> {
    use super::utils::format_permissions;
    use std::os::unix::fs::PermissionsExt;
    Some(format_permissions(metadata.permissions().mode()))
}

/// On non-Unix platforms, permissions are not available in rwx format.
#[cfg(not(unix))]
fn get_permissions(_metadata: &std::fs::Metadata) -> Option<String> {
    None
}

/// Whether the current user may write `path` (#8664): `access(2)` with
/// `W_OK`, which follows a symlink and accounts for the owner, the groups,
/// ACLs and a read-only mount. `Some(false)` only for a definite refusal
/// (`EACCES`, `EPERM`, `EROFS`); `None` when the check itself fails (a
/// dangling link, a path that vanished).
#[cfg(unix)]
fn local_writable(path: &Path, _metadata: &std::fs::Metadata) -> Option<bool> {
    let c = c_path(path).ok()?;
    // SAFETY: `c` is a NUL-terminated path that outlives the call.
    if unsafe { libc::access(c.as_ptr(), libc::W_OK) } == 0 {
        return Some(true);
    }
    match std::io::Error::last_os_error().raw_os_error() {
        Some(libc::EACCES) | Some(libc::EPERM) | Some(libc::EROFS) => Some(false),
        _ => None,
    }
}

/// Off Unix only the read-only attribute is known (#8664): it says
/// `Some(false)`; otherwise `None`, since an ACL may still refuse the write.
#[cfg(not(unix))]
fn local_writable(_path: &Path, metadata: &std::fs::Metadata) -> Option<bool> {
    metadata.permissions().readonly().then_some(false)
}

/// Whether the entry's Windows attributes mark it hidden (#7185); see
/// [`hidden_from_attributes`](super::utils::hidden_from_attributes).
#[cfg(windows)]
fn attribute_hidden(metadata: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    super::utils::hidden_from_attributes(metadata.file_attributes())
}

/// No hidden attribute outside Windows: a hidden entry is a dot-name there,
/// which the frontend checks from the name.
#[cfg(not(windows))]
fn attribute_hidden(_metadata: &std::fs::Metadata) -> bool {
    false
}

/// The filesystem path `path` stands for, normalised as a listing and a stat
/// take it: a raw address (#7824) decoded, any other path normalised for the
/// platform.
fn normalized_fs_path(path: &str) -> std::io::Result<PathBuf> {
    match super::raw_path::decode_raw_address(path) {
        Some(decoded) => decoded,
        None => Ok(PathBuf::from(normalize_platform_path(path))),
    }
}

/// What a lossy decode puts in place of bytes that are not valid UTF-8.
const REPLACEMENT_CHARACTER: char = '\u{FFFD}';

/// Refuse `path` when its last name stands for a name that is not valid
/// UTF-8 (#7728).
///
/// A listing decodes such a name lossily (its bytes become U+FFFD), so the
/// path it reports no longer names the file: it names nothing, or another
/// file whose name really is the lossy string. When the folder holds a name
/// that is not valid UTF-8 and decodes to `path`'s last name, the operation is
/// refused with [`std::io::ErrorKind::InvalidData`] instead of acting on the
/// wrong file. A real name with U+FFFD in a folder without such a twin is
/// addressed as usual. Free unless `path` contains U+FFFD; a raw address
/// (#7824) never does, as it names the file by its bytes.
pub fn ensure_addressable(path: &str) -> std::io::Result<()> {
    if !path.contains(REPLACEMENT_CHARACTER) {
        return Ok(());
    }
    let normalized = normalize_platform_path(path);
    let p = Path::new(&normalized);
    let Some(name) = p.file_name() else {
        return Ok(());
    };
    let folder = match p.parent() {
        Some(f) if !f.as_os_str().is_empty() => f,
        _ => Path::new("."),
    };
    let Ok(entries) = std::fs::read_dir(folder) else {
        return Ok(());
    };
    let ambiguous = entries.flatten().any(|e| {
        let n = e.file_name();
        n.to_str().is_none() && n.to_string_lossy() == name.to_string_lossy()
    });
    if ambiguous {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!(
                "{path}: the name is not valid UTF-8, so termiHub cannot address it safely; \
                 rename it in a terminal first"
            ),
        ));
    }
    Ok(())
}

/// Map `std::io::Error` to `FileError` based on error kind.
///
/// Every other kind keeps its [`std::io::ErrorKind`] (a full disk, a name
/// that is taken) so the failure gets its typed code (#6592).
/// A raw address (#7824) is named by its lossy decode, as the listing shows it.
fn map_io_error(e: std::io::Error, path: &str) -> FileError {
    FileError::from_io_at(e, &display_path(path))
}

/// Open `path` for reading without blocking on a FIFO that has no writer.
/// `O_NONBLOCK` changes nothing for a regular file.
pub(super) fn open_for_read(path: &Path) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK);
    }
    options.open(path)
}

/// Read the whole regular file `path`, at most `cap` bytes (#7663).
///
/// A directory fails as one; any other file that is not regular — a device
/// such as `/dev/zero` that never ends, a FIFO, a socket — is refused, so a
/// read can neither run until memory is gone nor block forever. The size is
/// checked before reading, and the read itself stops one byte past `cap`,
/// so a file that grows while it is read cannot run past it either. Over
/// `cap` is [`FileError::TooLarge`].
pub fn read_regular_file(path: &str, cap: u64) -> Result<Vec<u8>, FileError> {
    use std::io::Read;

    ensure_addressable(path).map_err(|e| map_io_error(e, path))?;
    let p = normalized_fs_path(path).map_err(|e| map_io_error(e, path))?;
    let p = p.as_path();
    // Refuse before opening: opening a FIFO for reading blocks without
    // `O_NONBLOCK`, which only Unix has.
    let meta = std::fs::metadata(p).map_err(|e| map_io_error(e, path))?;
    check_regular(&meta, path)?;
    let file = open_for_read(p).map_err(|e| map_io_error(e, path))?;
    // The path may have been swapped between the stat and the open: check
    // what was actually opened.
    let meta = file.metadata().map_err(|e| map_io_error(e, path))?;
    check_regular(&meta, path)?;
    if meta.len() > cap {
        return Err(FileError::TooLarge {
            size: meta.len(),
            limit: cap,
        });
    }
    let mut data = Vec::with_capacity(meta.len() as usize);
    file.take(cap.saturating_add(1))
        .read_to_end(&mut data)
        .map_err(|e| map_io_error(e, path))?;
    if data.len() as u64 > cap {
        return Err(FileError::TooLarge {
            size: data.len() as u64,
            limit: cap,
        });
    }
    Ok(data)
}

/// Refuse anything but a regular file for a whole-file or ranged read.
pub(super) fn check_regular(meta: &std::fs::Metadata, path: &str) -> Result<(), FileError> {
    if meta.is_dir() {
        return Err(map_io_error(
            std::io::Error::from(std::io::ErrorKind::IsADirectory),
            path,
        ));
    }
    if !meta.is_file() {
        return Err(FileError::OperationFailed(format!(
            "{path}: not a regular file; refusing to read it"
        )));
    }
    Ok(())
}

/// Synchronous stat for a single path.
pub fn stat_sync(path: &str) -> Result<FileEntry, FileError> {
    let fs = normalized_fs_path(path).map_err(|e| map_io_error(e, path))?;
    let p = fs.as_path();
    // `symlink_metadata` never follows, so it succeeds even for a dangling or
    // looping link and tells us whether the path itself is a symlink.
    let own_metadata = std::fs::symlink_metadata(p).map_err(|e| map_io_error(e, path))?;
    // `FileType` is `Copy`, so capture it before `own_metadata` is moved below.
    let own_file_type = own_metadata.file_type();
    let is_symlink_entry = own_file_type.is_symlink();
    let hidden = attribute_hidden(&own_metadata);
    // Follow the link (when it is one) so `is_directory`/size/modified describe
    // the target and a symlink-to-dir stats as navigable; a dangling/looping
    // link degrades to the link's own metadata rather than erroring the stat.
    let (metadata, is_directory) = resolve_entry_metadata(p, is_symlink_entry, own_metadata);

    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| display_path(path).into_owned());
    // Only a raw address (#7824) can name a path that is not valid UTF-8.
    let undecodable_name = p.file_name().is_some_and(|n| n.to_str().is_none());

    let modified = metadata
        .modified()
        .ok()
        .and_then(|t| {
            t.duration_since(std::time::UNIX_EPOCH)
                .ok()
                .map(|d| chrono_from_epoch(d.as_secs()))
        })
        .unwrap_or_default();

    let permissions = get_permissions(&metadata);

    // The non-following file type (from `own_metadata`) decides the symlink flag
    // and `read_link` records its target.
    let (is_symlink, symlink_target) = read_symlink(Some(own_file_type), p);

    Ok(FileEntry {
        name,
        path: normalize_path_separators(&display_path(path)),
        is_directory,
        size: metadata.len(),
        modified,
        permissions,
        // A single stat asks the OS whether this user may write the file, so
        // the editor marks a local read-only file before Save fails (#8664).
        // Listings leave it unset: one access check per entry is not worth it.
        writable: local_writable(p, &metadata),
        is_symlink,
        symlink_target,
        hidden,
        undecodable_name,
        raw_path: raw_path_of(p),
        owner: OwnerNames::default().of_metadata(&metadata),
    })
}

// ── Mutation operations (shared sync core) ───────────────────────────────
//
// Single-source-of-truth filesystem mutations shared by the async
// [`LocalFileBrowser`] (which offloads each to `spawn_blocking`) and the
// desktop's synchronous Tauri command wrappers (`app/src-tauri/src/files/local.rs`).
// Each op used to exist as a sync copy in `src-tauri` and an async copy here, and
// the two drifted; both now route through these. Every function
// returns the raw [`std::io::Error`] so each caller keeps its own error mapping —
// the browser to [`FileError`] via [`map_io_error`], the desktop wrapper to
// `TerminalError::Io` — preserving the exact error each surfaced before.
//
// Paths are used verbatim: leading-`~` expansion stays in the async browser layer
// ([`expand_tilde_only`]), which the desktop wrappers deliberately do not apply.

/// Create a single directory, without creating missing parents.
///
/// Uses [`std::fs::create_dir`], so it fails when the parent is missing and
/// returns `AlreadyExists` when the target exists — the desktop "New Folder"
/// semantics, where surfacing "already exists" to the UI is intentional. This is
/// deliberately distinct from [`mkdir_all_sync`], the
/// [`FileBrowser::mkdir`](super::browser::FileBrowser::mkdir) behaviour.
pub fn mkdir_sync(path: &str) -> std::io::Result<()> {
    std::fs::create_dir(fs_path(path)?)
}

/// Create a directory and any missing parent directories.
///
/// Uses [`std::fs::create_dir_all`] — the
/// [`FileBrowser::mkdir`](super::browser::FileBrowser::mkdir) contract, which
/// succeeds when the directory already exists.
pub fn mkdir_all_sync(path: &str) -> std::io::Result<()> {
    std::fs::create_dir_all(fs_path(path)?)
}

/// Delete a file or directory.
///
/// `is_directory` selects `remove_dir_all` (recursive) vs `remove_file`. The
/// desktop passes the frontend's flag directly; the `FileBrowser` impl derives
/// it from a prior `stat`.
pub fn delete_sync(path: &str, is_directory: bool) -> std::io::Result<()> {
    ensure_addressable(path)?;
    let path = fs_path(path)?;
    if is_directory {
        std::fs::remove_dir_all(path)
    } else {
        std::fs::remove_file(path)
    }
}

/// Rename (move) a file or directory (`std::fs::rename`).
///
/// Silently replaces an existing `to`; see [`rename_no_replace_sync`] for the
/// no-clobber variant the file browser's rename uses (#5157).
pub fn rename_sync(from: &str, to: &str) -> std::io::Result<()> {
    ensure_addressable(from)?;
    std::fs::rename(fs_path(from)?, fs_path(to)?)
}

/// Rename (move) a file or directory, refusing to replace an existing `to`.
///
/// Fails with [`std::io::ErrorKind::AlreadyExists`] when `to` already exists,
/// so a rename the user did not confirm as a replacement can never clobber an
/// entry that appeared after the file browser's exists-check (#5157). The check
/// is atomic where the OS offers it:
///
/// - Linux: `renameat2(RENAME_NOREPLACE)`.
/// - macOS: `renamex_np(RENAME_EXCL)`.
/// - Windows: `MoveFileExW` without `MOVEFILE_REPLACE_EXISTING`.
///
/// Elsewhere, or when the filesystem does not support the atomic flag (e.g.
/// some network filesystems answer `EINVAL`), it falls back to a
/// check-then-rename that leaves a small TOCTOU window.
///
/// A case-only rename (`notes.txt` → `Notes.txt`) on a case-insensitive
/// filesystem resolves `to` to `from` itself; that is not a conflict and takes
/// the plain rename.
pub fn rename_no_replace_sync(from: &str, to: &str) -> std::io::Result<()> {
    ensure_addressable(from)?;
    let (from, to_path) = (fs_path(from)?, fs_path(to)?);
    let label = display_path(to);
    if is_same_entry(&from, &to_path) {
        return std::fs::rename(from, to_path);
    }
    match rename_no_replace_atomic(&from, &to_path, &label) {
        Some(result) => result,
        None => rename_no_replace_checked(&from, &to_path, &label),
    }
}

/// Whether `a` and `b` name the same filesystem entry (a case-only rename on a
/// case-insensitive filesystem). `false` when either side is missing.
#[cfg(unix)]
fn is_same_entry(a: &Path, b: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (std::fs::symlink_metadata(a), std::fs::symlink_metadata(b)) {
        (Ok(ma), Ok(mb)) => ma.dev() == mb.dev() && ma.ino() == mb.ino(),
        _ => false,
    }
}

/// Whether `a` and `b` name the same filesystem entry. Windows filesystems are
/// case-insensitive, so a case-only spelling difference is the same entry.
#[cfg(not(unix))]
fn is_same_entry(a: &Path, b: &Path) -> bool {
    a.as_os_str().eq_ignore_ascii_case(b.as_os_str()) && std::fs::symlink_metadata(a).is_ok()
}

/// The non-atomic fallback of [`rename_no_replace_sync`]: refuse when `to`
/// exists, else rename. Racy against a concurrent creator of `to`. `label`
/// names `to` in the error.
fn rename_no_replace_checked(from: &Path, to: &Path, label: &str) -> std::io::Result<()> {
    if std::fs::symlink_metadata(to).is_ok() {
        return Err(already_exists(label));
    }
    std::fs::rename(from, to)
}

fn already_exists(path: &str) -> std::io::Error {
    std::io::Error::new(
        std::io::ErrorKind::AlreadyExists,
        format!("{path} already exists"),
    )
}

#[cfg(unix)]
fn c_path(path: &Path) -> std::io::Result<std::ffi::CString> {
    use std::os::unix::ffi::OsStrExt;
    std::ffi::CString::new(path.as_os_str().as_bytes())
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e))
}

/// Map a no-replace rename's `-1` result, or `None` when the filesystem does
/// not support the flag (so the caller falls back to the checked rename).
#[cfg(any(target_os = "linux", target_os = "android", target_os = "macos"))]
fn no_replace_result(rc: libc::c_int, to: &str) -> Option<std::io::Result<()>> {
    if rc == 0 {
        return Some(Ok(()));
    }
    let err = std::io::Error::last_os_error();
    match err.raw_os_error() {
        Some(libc::EEXIST) => Some(Err(already_exists(to))),
        Some(libc::EINVAL) | Some(libc::ENOSYS) | Some(libc::ENOTSUP) => None,
        _ => Some(Err(err)),
    }
}

#[cfg(any(target_os = "linux", target_os = "android"))]
fn rename_no_replace_atomic(from: &Path, to: &Path, label: &str) -> Option<std::io::Result<()>> {
    let (cf, ct) = match (c_path(from), c_path(to)) {
        (Ok(cf), Ok(ct)) => (cf, ct),
        (Err(e), _) | (_, Err(e)) => return Some(Err(e)),
    };
    // SAFETY: both pointers are valid NUL-terminated C strings for the call.
    let rc = unsafe {
        libc::renameat2(
            libc::AT_FDCWD,
            cf.as_ptr(),
            libc::AT_FDCWD,
            ct.as_ptr(),
            libc::RENAME_NOREPLACE as _,
        )
    };
    no_replace_result(rc, label)
}

#[cfg(target_os = "macos")]
fn rename_no_replace_atomic(from: &Path, to: &Path, label: &str) -> Option<std::io::Result<()>> {
    let (cf, ct) = match (c_path(from), c_path(to)) {
        (Ok(cf), Ok(ct)) => (cf, ct),
        (Err(e), _) | (_, Err(e)) => return Some(Err(e)),
    };
    // SAFETY: both pointers are valid NUL-terminated C strings for the call.
    let rc = unsafe { libc::renamex_np(cf.as_ptr(), ct.as_ptr(), libc::RENAME_EXCL) };
    no_replace_result(rc, label)
}

#[cfg(windows)]
fn rename_no_replace_atomic(from: &Path, to: &Path, label: &str) -> Option<std::io::Result<()>> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{ERROR_ALREADY_EXISTS, ERROR_FILE_EXISTS};
    use windows_sys::Win32::Storage::FileSystem::MoveFileExW;

    let wide = |p: &Path| -> Vec<u16> {
        p.as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    };
    let (wf, wt) = (wide(from), wide(to));
    // No flags: without MOVEFILE_REPLACE_EXISTING the move fails when `to`
    // exists (and, like `std::fs::rename`, it does not copy across volumes).
    // SAFETY: both pointers are valid NUL-terminated UTF-16 strings for the call.
    let ok = unsafe { MoveFileExW(wf.as_ptr(), wt.as_ptr(), 0) };
    if ok != 0 {
        return Some(Ok(()));
    }
    let err = std::io::Error::last_os_error();
    match err.raw_os_error().map(|c| c as u32) {
        Some(ERROR_ALREADY_EXISTS) | Some(ERROR_FILE_EXISTS) => Some(Err(already_exists(label))),
        _ => Some(Err(err)),
    }
}

#[cfg(not(any(
    target_os = "linux",
    target_os = "android",
    target_os = "macos",
    windows
)))]
fn rename_no_replace_atomic(_from: &Path, _to: &Path, _label: &str) -> Option<std::io::Result<()>> {
    None
}

/// Create an empty file, refusing to replace an existing one.
///
/// `OpenOptions::create_new` is an atomic `O_CREAT | O_EXCL` (`CREATE_NEW` on
/// Windows), so "New File" can never truncate an entry that appeared after the
/// file browser's exists-check (#5157). Fails with
/// [`std::io::ErrorKind::AlreadyExists`] when `path` exists.
pub fn create_new_file_sync(path: &str, content: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(fs_path(path)?)?;
    file.write_all(content)
}

/// Change the permission bits (chmod) of a path (Unix only).
///
/// Only the low 12 mode bits (the nine `rwx` bits plus setuid/setgid/sticky) are
/// applied; higher file-type bits are masked off. Non-Unix platforms have no
/// `rwx` model, so this is Unix-only and each caller supplies its own
/// "unsupported" sentinel there (the error types differ per caller).
#[cfg(unix)]
pub fn set_permissions_sync(path: &str, mode: u32) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(
        fs_path(path)?,
        std::fs::Permissions::from_mode(mode & 0o7777),
    )
}

/// Change the owner (`uid`) and/or group (`gid`) of a path (chown, Unix only).
///
/// A `None` id leaves that side unchanged: it maps to `-1` cast to the platform
/// `uid_t`/`gid_t`, the `chown(2)` sentinel meaning "do not change". Non-Unix
/// platforms have no numeric-owner model, so this is Unix-only and each caller
/// supplies its own "unsupported" sentinel there.
#[cfg(unix)]
pub fn set_owner_sync(path: &str, uid: Option<u32>, gid: Option<u32>) -> std::io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let c_path = CString::new(fs_path(path)?.as_os_str().as_bytes())
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e))?;
    // `(uid_t)-1` / `(gid_t)-1` (i.e. u32::MAX) tells chown(2) to leave that id
    // unchanged, so an unspecified side is preserved.
    let uid_arg = uid.unwrap_or(u32::MAX) as libc::uid_t;
    let gid_arg = gid.unwrap_or(u32::MAX) as libc::gid_t;
    // SAFETY: `c_path` is a valid NUL-terminated C string held alive across the
    // call; `chown` only reads it plus the two numeric ids and returns a status.
    let rc = unsafe { libc::chown(c_path.as_ptr(), uid_arg, gid_arg) };
    if rc == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

/// Create a symbolic link at `link_path` pointing at `target` (Unix only).
///
/// `target` is stored verbatim (relative or dangling links are created as-is,
/// mirroring `ln -s`). Non-Unix local symlink creation needs elevated privileges
/// and a file-vs-dir choice this portable op does not carry, so it is Unix-only.
#[cfg(unix)]
pub fn create_symlink_sync(target: &str, link_path: &str) -> std::io::Result<()> {
    // The link may go into a folder whose name is not valid UTF-8 (#7842).
    std::os::unix::fs::symlink(target, fs_path(link_path)?)
}

/// Copy a file or directory tree to a new location.
///
/// For a file, uses [`std::fs::copy`], first creating any missing parent
/// directories of `dest`. For a directory, recursively copies the tree via
/// `copy_dir_recursive`, preserving the structure.
///
/// This is the single home for the recursive local copy that previously lived
/// only in `src-tauri`, off the shared [`FileBrowser`](super::browser::FileBrowser)
/// abstraction and therefore unreachable + untested elsewhere. It is a free
/// function (like [`list_dir_sync`] / [`stat_sync`]) rather than a trait method:
/// only the local filesystem needs it, and the remote backends' chunked copy is
/// a separate transport concern.
///
/// A copy of a file onto itself (by any spelling, a symlink or a hard link) or
/// of a folder onto or into itself is refused with an
/// [`InvalidInput`](std::io::ErrorKind::InvalidInput) error before anything is
/// created or truncated (#5325): `std::fs::copy` truncates its destination, so
/// it would empty the source, and the folder copy would recurse into its own
/// output.
pub fn copy_sync(src: &str, dest: &str, is_directory: bool) -> std::io::Result<()> {
    ensure_addressable(src)?;
    super::copy_guard::ensure_local_copy_allowed_io(src, dest, is_directory)?;
    let (src, dest) = (fs_path(src)?, fs_path(dest)?);
    if is_directory {
        copy_dir_recursive(&src, &dest)
    } else {
        // Ensure the destination's parent directory exists.
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::copy(src, dest)?;
        Ok(())
    }
}

/// Recursively copy a directory and all its contents.
///
/// Symlinks are checked **before** the directory case (`entry.file_type()` does
/// not follow links) and are recreated as symlinks pointing at their original
/// target rather than being followed. This avoids two problems: `std::fs::copy`
/// erroring on a symlink-to-directory (which would abort the whole copy and
/// leave a partial tree behind), and unbounded recursion should a link form a
/// loop back into the tree.
fn copy_dir_recursive(src: &Path, dest: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dest)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let src_path = entry.path();
        let dest_path = dest.join(entry.file_name());
        if file_type.is_symlink() {
            copy_symlink(&src_path, &dest_path)?;
        } else if file_type.is_dir() {
            copy_dir_recursive(&src_path, &dest_path)?;
        } else {
            std::fs::copy(&src_path, &dest_path)?;
        }
    }
    Ok(())
}

/// Recreate a symlink at `dest` pointing at the same target as the one at `src`.
///
/// The link is copied verbatim (its target is not followed or resolved), so a
/// broken or relative link is preserved as-is. On Windows the file/dir variant
/// is chosen from the resolved target's kind, defaulting to a file symlink when
/// the target cannot be stat'd (e.g. a broken link).
pub(crate) fn copy_symlink(src: &Path, dest: &Path) -> std::io::Result<()> {
    let target = std::fs::read_link(src)?;
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&target, dest)?;
    }
    #[cfg(windows)]
    {
        // Follows the link to learn whether the target is a directory; a broken
        // link (metadata fails) falls back to a file symlink.
        let target_is_dir = std::fs::metadata(src).map(|m| m.is_dir()).unwrap_or(false);
        if target_is_dir {
            std::os::windows::fs::symlink_dir(&target, dest)?;
        } else {
            std::os::windows::fs::symlink_file(&target, dest)?;
        }
    }
    Ok(())
}

/// Resolve the metadata that describes an entry, following a symlink to its
/// target so a symlink-to-directory is navigable-as-directory.
///
/// Returns the effective [`Metadata`](std::fs::Metadata) plus the `is_directory`
/// flag. `own_metadata` is the entry's own (non-following) metadata:
///
/// - Not a symlink → the entry's own metadata already describes it.
/// - Symlink whose target resolves → the target's metadata, so `is_directory`
///   (and size/modified) reflect what the link points at.
/// - Symlink that is dangling or forms a loop → following fails, so we degrade
///   to the link's own metadata with `is_directory = false`. A single bad link
///   therefore never aborts a directory listing or a stat.
///
/// This mirrors the shared [`FileEntry`] semantics used by the FTP listing
/// parser (`is_symlink`/`symlink_target` flag the link; `is_directory` describes
/// navigability), extended to follow the target because the local filesystem —
/// unlike an FTP listing — can cheaply resolve it.
fn resolve_entry_metadata(
    path: &Path,
    is_symlink: bool,
    own_metadata: std::fs::Metadata,
) -> (std::fs::Metadata, bool) {
    if is_symlink {
        match std::fs::metadata(path) {
            Ok(target) => {
                let is_dir = target.is_dir();
                (target, is_dir)
            }
            // Dangling or looping link: keep the link's own metadata, not a dir.
            Err(_) => (own_metadata, false),
        }
    } else {
        let is_dir = own_metadata.is_dir();
        (own_metadata, is_dir)
    }
}

/// Derive `(is_symlink, symlink_target)` from a (non-following) file type.
///
/// When `file_type` reports a symlink, the target is read with `read_link`
/// (cheap: one syscall, only for links). Any read failure degrades to `None`
/// rather than erroring, so a broken or unreadable link still lists.
fn read_symlink(file_type: Option<std::fs::FileType>, path: &Path) -> (bool, Option<String>) {
    if file_type.is_some_and(|ft| ft.is_symlink()) {
        let target = std::fs::read_link(path)
            .ok()
            .map(|t| t.to_string_lossy().into_owned());
        (true, target)
    } else {
        (false, None)
    }
}

/// [`FileBrowser`](super::browser::FileBrowser) capability for the local
/// filesystem.
///
/// A thin wrapper around the local filesystem operations (`list_dir_sync` /
/// `stat_sync`, blocking I/O offloaded to `spawn_blocking`) that implements the
/// `FileBrowser` capability returned by `ConnectionType::file_browser()`. It is
/// the single local-filesystem file capability across desktop and agent (#2104);
/// each method expands a leading `~` so callers can pass `~`-relative paths.
pub struct LocalFileBrowser;

impl LocalFileBrowser {
    /// Create a new `LocalFileBrowser`.
    pub fn new() -> Self {
        Self
    }
}

impl Default for LocalFileBrowser {
    fn default() -> Self {
        Self::new()
    }
}

#[async_trait::async_trait]
impl super::browser::FileBrowser for LocalFileBrowser {
    async fn list_dir(&self, path: &str) -> Result<Vec<FileEntry>, FileError> {
        let path = expand_tilde_only(path);
        tokio::task::spawn_blocking(move || {
            list_dir_sync(&path).map_err(|e| map_io_error(e, &path))
        })
        .await
        .map_err(|e| FileError::OperationFailed(e.to_string()))?
    }

    async fn read_file(&self, path: &str) -> Result<Vec<u8>, FileError> {
        let path = expand_tilde_only(path);
        tokio::task::spawn_blocking(move || read_regular_file(&path, super::MAX_REMOTE_READ_BYTES))
            .await
            .map_err(|e| FileError::OperationFailed(e.to_string()))?
    }

    /// Saves through a partial renamed over the file, so an interrupted save
    /// leaves the old file whole (#7725); see
    /// [`write_replacing_sync`](super::replace::write_replacing_sync).
    async fn write_file(&self, path: &str, data: &[u8]) -> Result<(), FileError> {
        let path = expand_tilde_only(path);
        let data = data.to_vec();
        tokio::task::spawn_blocking(move || {
            fs_path(&path)
                .and_then(|dest| super::replace::write_replacing_sync(&dest, &data))
                .map(drop)
                .map_err(|e| map_io_error(e, &path))
        })
        .await
        .map_err(|e| FileError::OperationFailed(e.to_string()))?
    }

    async fn delete(&self, path: &str) -> Result<(), FileError> {
        let path = expand_tilde_only(path);
        // `stat` re-expands the (already absolute) path idempotently, then the
        // directory flag it reports picks `remove_dir_all` vs `remove_file`.
        let entry = super::browser::FileBrowser::stat(self, &path).await?;
        tokio::task::spawn_blocking(move || {
            delete_sync(&path, entry.is_directory).map_err(|e| map_io_error(e, &path))
        })
        .await
        .map_err(|e| FileError::OperationFailed(e.to_string()))?
    }

    async fn rename(&self, from: &str, to: &str) -> Result<(), FileError> {
        let old = expand_tilde_only(from);
        let new = expand_tilde_only(to);
        tokio::task::spawn_blocking(move || {
            rename_sync(&old, &new).map_err(|e| map_io_error(e, &old))
        })
        .await
        .map_err(|e| FileError::OperationFailed(e.to_string()))?
    }

    async fn stat(&self, path: &str) -> Result<FileEntry, FileError> {
        let path = expand_tilde_only(path);
        tokio::task::spawn_blocking(move || stat_sync(&path))
            .await
            .map_err(|e| FileError::OperationFailed(e.to_string()))?
    }

    async fn mkdir(&self, path: &str) -> Result<(), FileError> {
        let path = expand_tilde_only(path);
        tokio::task::spawn_blocking(move || {
            mkdir_all_sync(&path).map_err(|e| map_io_error(e, &path))
        })
        .await
        .map_err(|e| FileError::OperationFailed(e.to_string()))?
    }

    async fn set_permissions(&self, path: &str, mode: u32) -> Result<(), FileError> {
        set_permissions_impl(&expand_tilde_only(path), mode).await
    }

    async fn set_owner(
        &self,
        path: &str,
        uid: Option<u32>,
        gid: Option<u32>,
    ) -> Result<(), FileError> {
        set_owner_impl(&expand_tilde_only(path), uid, gid).await
    }

    async fn create_symlink(&self, target: &str, link_path: &str) -> Result<(), FileError> {
        // Only the link's own path is `~`-expanded; the target is stored verbatim
        // so a relative or `~`-relative target survives exactly as typed.
        create_symlink_impl(target, &expand_tilde_only(link_path)).await
    }

    async fn copy(&self, src: &str, dest: &str) -> Result<(), FileError> {
        let src = expand_tilde_only(src);
        let dest = expand_tilde_only(dest);
        // Self-detect the entry kind (mirrors `delete`): a directory triggers the
        // recursive copy, a file the single-file copy.
        let entry = super::browser::FileBrowser::stat(self, &src).await?;
        let is_directory = entry.is_directory;
        tokio::task::spawn_blocking(move || {
            // Refuse a copy onto or into itself as its own typed error (#5325),
            // before `copy_sync` (which checks again for its other callers).
            super::copy_guard::ensure_local_copy_allowed(&src, &dest, is_directory)?;
            copy_sync(&src, &dest, is_directory).map_err(|e| map_io_error(e, &src))
        })
        .await
        .map_err(|e| FileError::OperationFailed(e.to_string()))?
    }

    fn ranged(&self) -> Option<&dyn super::RangedFileAccess> {
        Some(self)
    }

    /// chmod / chown / symlink are implemented on Unix only; elsewhere they
    /// answer `NotSupported`.
    fn attribute_ops(&self) -> super::FileAttributeOps {
        super::FileAttributeOps::all_if(cfg!(unix))
    }

    /// `canonicalize` (#5333), so a same-session paste through a symlink alias
    /// is refused.
    fn path_canonicalizer(&self) -> Option<&dyn super::paste_guard::PathCanonicalizer> {
        Some(self)
    }

    /// This host's own disk (#5355).
    fn filesystem_id(&self) -> Option<super::shared_fs::FilesystemId> {
        Some(super::shared_fs::FilesystemId::Local)
    }
}

/// The local filesystem's real spelling of a path (#5333).
#[async_trait::async_trait]
impl super::paste_guard::PathCanonicalizer for LocalFileBrowser {
    async fn realpath(&self, path: &str) -> Result<String, FileError> {
        super::paste_guard::local_realpath(path).await
    }
}

/// Offset-addressed access to the local filesystem (#3587): what an
/// agent-hosted local session's queued transfer reads and writes through.
#[async_trait::async_trait]
impl super::RangedFileAccess for LocalFileBrowser {
    async fn read_range(&self, path: &str, offset: u64, len: u32) -> Result<Vec<u8>, FileError> {
        let path = expand_tilde_only(path);
        let fs = fs_path(&path).map_err(|e| map_io_error(e, &path))?;
        super::ranged::fs_read_range(fs, display_path(&path).into_owned(), offset, len).await
    }

    async fn write_range(&self, path: &str, offset: u64, data: &[u8]) -> Result<(), FileError> {
        let path = expand_tilde_only(path);
        let fs = fs_path(&path).map_err(|e| map_io_error(e, &path))?;
        super::ranged::fs_write_range(fs, display_path(&path).into_owned(), offset, data.to_vec())
            .await
    }

    /// An atomic `O_CREAT | O_EXCL` create (#4433): what the agent's
    /// host-level exclusive create, used to claim an upload's name, runs on.
    async fn create_new(&self, path: &str, data: &[u8]) -> Result<(), FileError> {
        let path = expand_tilde_only(path);
        let fs = fs_path(&path).map_err(|e| map_io_error(e, &path))?;
        super::ranged::fs_create_new(fs, display_path(&path).into_owned(), data.to_vec()).await
    }

    /// Shorten a regular file without following a symlink (#5736): what the
    /// agent's `connection.files.truncate` runs on for the agent host and an
    /// agent-hosted local session.
    async fn shorten(&self, path: &str, len: u64) -> Result<u64, FileError> {
        let path = expand_tilde_only(path);
        let fs = fs_path(&path).map_err(|e| map_io_error(e, &path))?;
        super::ranged::fs_shorten(fs, display_path(&path).into_owned(), len).await
    }

    /// Whether `dest` can be replaced by a rename, creating `partial` to
    /// prove it (#7361): what the agent's `connection.files.rename` with
    /// `replace` and `plan` runs on for the agent host.
    async fn replace_plan(
        &self,
        dest: &str,
        partial: &str,
    ) -> Result<super::ReplacePlan, FileError> {
        let dest = expand_tilde_only(dest);
        let partial = expand_tilde_only(partial);
        let dest = fs_path(&dest).map_err(|e| map_io_error(e, &dest))?;
        let partial = fs_path(&partial).map_err(|e| map_io_error(e, &partial))?;
        Ok(super::replace::fs_replace_plan(dest, partial).await)
    }

    /// `rename(2)` over `dest`, keeping its mode (#7361).
    async fn replace_file(&self, partial: &str, dest: &str) -> Result<(), FileError> {
        let dest = expand_tilde_only(dest);
        let partial = expand_tilde_only(partial);
        let dest_fs = fs_path(&dest).map_err(|e| map_io_error(e, &dest))?;
        let partial = fs_path(&partial).map_err(|e| map_io_error(e, &partial))?;
        super::replace::fs_replace_file(partial, dest_fs, display_path(&dest).into_owned()).await
    }
}

/// Apply Unix permission bits to a local path (Unix only).
#[cfg(unix)]
async fn set_permissions_impl(path: &str, mode: u32) -> Result<(), FileError> {
    let path = path.to_string();
    tokio::task::spawn_blocking(move || {
        set_permissions_sync(&path, mode).map_err(|e| map_io_error(e, &path))
    })
    .await
    .map_err(|e| FileError::OperationFailed(e.to_string()))?
}

/// On non-Unix platforms there is no `rwx` permission model to set.
#[cfg(not(unix))]
async fn set_permissions_impl(_path: &str, _mode: u32) -> Result<(), FileError> {
    Err(FileError::NotSupported)
}

/// Change the owner/group of a local path (Unix only).
#[cfg(unix)]
async fn set_owner_impl(path: &str, uid: Option<u32>, gid: Option<u32>) -> Result<(), FileError> {
    let path = path.to_string();
    tokio::task::spawn_blocking(move || {
        set_owner_sync(&path, uid, gid).map_err(|e| map_io_error(e, &path))
    })
    .await
    .map_err(|e| FileError::OperationFailed(e.to_string()))?
}

/// On non-Unix platforms there is no numeric-owner model to set.
#[cfg(not(unix))]
async fn set_owner_impl(
    _path: &str,
    _uid: Option<u32>,
    _gid: Option<u32>,
) -> Result<(), FileError> {
    Err(FileError::NotSupported)
}

/// Create a symlink on the local filesystem (Unix only).
#[cfg(unix)]
async fn create_symlink_impl(target: &str, link_path: &str) -> Result<(), FileError> {
    let target = target.to_string();
    let link_path = link_path.to_string();
    tokio::task::spawn_blocking(move || {
        create_symlink_sync(&target, &link_path).map_err(|e| map_io_error(e, &link_path))
    })
    .await
    .map_err(|e| FileError::OperationFailed(e.to_string()))?
}

/// On non-Unix platforms local symlink creation is not supported.
#[cfg(not(unix))]
async fn create_symlink_impl(_target: &str, _link_path: &str) -> Result<(), FileError> {
    Err(FileError::NotSupported)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The local filesystem performs chmod / chown / symlink on Unix only
    /// (#4353).
    #[test]
    fn attribute_ops_follow_the_platform() {
        let browser = LocalFileBrowser::new();
        let dynamic: &dyn crate::files::FileBrowser = &browser;
        let expected = if cfg!(unix) {
            crate::files::FileAttributeOps::ALL
        } else {
            crate::files::FileAttributeOps::NONE
        };
        assert_eq!(dynamic.attribute_ops(), expected);
    }

    #[test]
    fn list_dir_sync_empty() {
        let dir = tempfile::tempdir().unwrap();
        let entries = list_dir_sync(dir.path().to_str().unwrap()).unwrap();
        assert!(entries.is_empty());
    }

    /// A plain file is never attribute-hidden; outside Windows not even a
    /// dot-name is (the frontend reads the name itself, #7185).
    #[test]
    fn list_dir_sync_leaves_plain_and_dot_entries_unhidden() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("plain.txt"), b"x").unwrap();
        std::fs::write(dir.path().join(".dotfile"), b"x").unwrap();
        let entries = list_dir_sync(dir.path().to_str().unwrap()).unwrap();
        assert_eq!(entries.len(), 2);
        assert!(entries.iter().all(|e| !e.hidden), "{entries:?}");
        let stat = stat_sync(dir.path().join("plain.txt").to_str().unwrap()).unwrap();
        assert!(!stat.hidden);
    }

    /// The Windows `HIDDEN` attribute reaches `FileEntry::hidden` in both a
    /// listing and a stat (#7185).
    #[cfg(windows)]
    #[test]
    fn list_dir_sync_reads_the_windows_hidden_attribute() {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{
            SetFileAttributesW, FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_SYSTEM,
        };
        let dir = tempfile::tempdir().unwrap();
        let set_attributes = |name: &str, attributes: u32| {
            let path = dir.path().join(name);
            let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
            // SAFETY: `wide` is a NUL-terminated UTF-16 path that outlives the call.
            let ok = unsafe { SetFileAttributesW(wide.as_ptr(), attributes) };
            assert_ne!(ok, 0, "SetFileAttributesW({name})");
        };
        std::fs::write(dir.path().join("NTUSER.DAT"), b"x").unwrap();
        std::fs::write(dir.path().join("desktop.ini"), b"x").unwrap();
        std::fs::write(dir.path().join("visible.txt"), b"x").unwrap();
        std::fs::create_dir(dir.path().join("AppData")).unwrap();
        set_attributes("NTUSER.DAT", FILE_ATTRIBUTE_HIDDEN);
        set_attributes("desktop.ini", FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM);
        set_attributes("AppData", FILE_ATTRIBUTE_HIDDEN);

        let entries = list_dir_sync(dir.path().to_str().unwrap()).unwrap();
        let hidden = |name: &str| entries.iter().find(|e| e.name == name).unwrap().hidden;
        assert!(hidden("NTUSER.DAT"));
        assert!(hidden("desktop.ini"));
        assert!(hidden("AppData"));
        assert!(!hidden("visible.txt"));
        let stat = stat_sync(dir.path().join("NTUSER.DAT").to_str().unwrap()).unwrap();
        assert!(stat.hidden);

        // Clear the attributes so the temp dir removes cleanly.
        for name in ["NTUSER.DAT", "desktop.ini", "AppData"] {
            set_attributes(name, 0x80 /* FILE_ATTRIBUTE_NORMAL */);
        }
    }

    // ── Shared sync mutation ops ─────────────────────────────────────
    //
    // The single implementation behind both the async `LocalFileBrowser` and the
    // desktop's sync Tauri wrappers. Covered here so the shared ops are tested
    // once at the source.

    #[test]
    fn mkdir_sync_creates_single_directory() {
        let dir = tempfile::tempdir().unwrap();
        let new_dir = dir.path().join("new_dir");
        mkdir_sync(new_dir.to_str().unwrap()).unwrap();
        assert!(new_dir.is_dir());
    }

    #[test]
    fn mkdir_sync_errors_when_target_exists() {
        // The desktop "New Folder" semantics rely on this: a second create of the
        // same name must fail (AlreadyExists) so the UI can report the clash.
        let dir = tempfile::tempdir().unwrap();
        let existing = dir.path().join("dup");
        std::fs::create_dir(&existing).unwrap();
        let err = mkdir_sync(existing.to_str().unwrap()).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::AlreadyExists);
    }

    #[test]
    fn mkdir_sync_errors_when_parent_missing() {
        // create_dir (not create_dir_all) must NOT create intermediate parents.
        let dir = tempfile::tempdir().unwrap();
        let nested = dir.path().join("missing_parent/child");
        assert!(mkdir_sync(nested.to_str().unwrap()).is_err());
        assert!(!nested.exists());
    }

    #[test]
    fn mkdir_all_sync_creates_missing_parents_and_is_idempotent() {
        let dir = tempfile::tempdir().unwrap();
        let nested = dir.path().join("a/b/c");
        mkdir_all_sync(nested.to_str().unwrap()).unwrap();
        assert!(nested.is_dir());
        // Idempotent: re-creating an existing tree succeeds (unlike mkdir_sync).
        mkdir_all_sync(nested.to_str().unwrap()).unwrap();
    }

    #[test]
    fn delete_sync_removes_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("f.txt");
        std::fs::write(&file, "bye").unwrap();
        delete_sync(file.to_str().unwrap(), false).unwrap();
        assert!(!file.exists());
    }

    #[test]
    fn delete_sync_removes_directory_recursively() {
        let dir = tempfile::tempdir().unwrap();
        let sub = dir.path().join("d");
        std::fs::create_dir(&sub).unwrap();
        std::fs::write(sub.join("inner.txt"), "x").unwrap();
        delete_sync(sub.to_str().unwrap(), true).unwrap();
        assert!(!sub.exists());
    }

    #[test]
    fn rename_sync_moves_file() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("old.txt");
        let new = dir.path().join("new.txt");
        std::fs::write(&old, "content").unwrap();
        rename_sync(old.to_str().unwrap(), new.to_str().unwrap()).unwrap();
        assert!(!old.exists());
        assert_eq!(std::fs::read_to_string(&new).unwrap(), "content");
    }

    /// A folder `name` in a new subfolder `parent` of `root`, holding
    /// `files` (name, contents).
    fn folder_with(
        root: &Path,
        parent: &str,
        name: &str,
        files: &[(&str, &str)],
    ) -> std::path::PathBuf {
        let dir = root.join(parent).join(name);
        std::fs::create_dir_all(&dir).unwrap();
        for (file, contents) in files {
            std::fs::write(dir.join(file), contents).unwrap();
        }
        dir
    }

    /// A move of a folder onto a folder of the same name that holds files
    /// (#9154) — the file browser's confirmed move — neither merges nor
    /// replaces: the rename fails and both folders keep their files.
    #[test]
    fn rename_sync_fails_onto_a_folder_that_holds_files() {
        let root = tempfile::tempdir().unwrap();
        let from = folder_with(root.path(), "a", "projects", &[("new.txt", "n")]);
        let to = folder_with(root.path(), "b", "projects", &[("old.txt", "o")]);
        rename_sync(from.to_str().unwrap(), to.to_str().unwrap())
            .expect_err("a folder that holds files is not replaced");
        assert_eq!(std::fs::read_to_string(from.join("new.txt")).unwrap(), "n");
        assert_eq!(std::fs::read_to_string(to.join("old.txt")).unwrap(), "o");
        assert!(!to.join("new.txt").exists(), "nothing is merged");
    }

    /// A file moved onto a folder of the same name fails too (#9154).
    #[test]
    fn rename_sync_fails_to_move_a_file_onto_a_folder() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir(root.path().join("a")).unwrap();
        let from = root.path().join("a").join("projects");
        std::fs::write(&from, "file").unwrap();
        let to = folder_with(root.path(), "b", "projects", &[("old.txt", "o")]);
        rename_sync(from.to_str().unwrap(), to.to_str().unwrap())
            .expect_err("a folder is not replaced by a file");
        assert_eq!(std::fs::read_to_string(&from).unwrap(), "file");
        assert_eq!(std::fs::read_to_string(to.join("old.txt")).unwrap(), "o");
    }

    #[test]
    fn rename_no_replace_sync_moves_file_when_target_is_free() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("old.txt");
        let new = dir.path().join("new.txt");
        std::fs::write(&old, "content").unwrap();
        rename_no_replace_sync(old.to_str().unwrap(), new.to_str().unwrap()).unwrap();
        assert!(!old.exists());
        assert_eq!(std::fs::read_to_string(&new).unwrap(), "content");
    }

    #[test]
    fn rename_no_replace_sync_refuses_an_existing_file() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("config.yaml.bak");
        let new = dir.path().join("config.yaml");
        std::fs::write(&old, "backup").unwrap();
        std::fs::write(&new, "live").unwrap();
        let err = rename_no_replace_sync(old.to_str().unwrap(), new.to_str().unwrap())
            .expect_err("an existing target must not be replaced");
        assert_eq!(err.kind(), std::io::ErrorKind::AlreadyExists);
        // Both entries are untouched.
        assert_eq!(std::fs::read_to_string(&old).unwrap(), "backup");
        assert_eq!(std::fs::read_to_string(&new).unwrap(), "live");
    }

    #[test]
    fn rename_no_replace_sync_refuses_an_existing_directory() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("a");
        let new = dir.path().join("b");
        std::fs::create_dir(&old).unwrap();
        std::fs::create_dir(&new).unwrap();
        let err = rename_no_replace_sync(old.to_str().unwrap(), new.to_str().unwrap())
            .expect_err("an existing (even empty) directory must not be replaced");
        assert_eq!(err.kind(), std::io::ErrorKind::AlreadyExists);
        assert!(old.is_dir());
    }

    #[test]
    fn rename_no_replace_sync_allows_a_case_only_rename() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("notes.txt");
        let new = dir.path().join("Notes.txt");
        std::fs::write(&old, "n").unwrap();
        // Succeeds on case-sensitive and case-insensitive filesystems alike.
        rename_no_replace_sync(old.to_str().unwrap(), new.to_str().unwrap()).unwrap();
        let names: Vec<String> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec!["Notes.txt".to_string()]);
    }

    #[test]
    fn rename_no_replace_checked_refuses_an_existing_target() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("old.txt");
        let new = dir.path().join("new.txt");
        std::fs::write(&old, "a").unwrap();
        std::fs::write(&new, "b").unwrap();
        let err = rename_no_replace_checked(&old, &new, "new.txt").unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(std::fs::read_to_string(&new).unwrap(), "b");
    }

    #[test]
    fn create_new_file_sync_creates_and_refuses_to_truncate() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("notes.txt");
        let path = file.to_str().unwrap();
        create_new_file_sync(path, b"").unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"");
        std::fs::write(&file, "keep me").unwrap();
        let err = create_new_file_sync(path, b"").unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "keep me");
    }

    #[cfg(unix)]
    #[test]
    fn set_permissions_sync_masks_to_low_12_bits() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("run.sh");
        std::fs::write(&file, "#!/bin/sh\n").unwrap();
        // Pass a full stat-style mode (S_IFREG | 0o755): type bits must be masked.
        set_permissions_sync(file.to_str().unwrap(), 0o100755).unwrap();
        let mode = std::fs::metadata(&file).unwrap().permissions().mode();
        assert_eq!(mode & 0o7777, 0o755);
    }

    // ── Recursive local copy ─────────────────────────────────────────

    #[test]
    fn copy_sync_file_preserves_content_and_source() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("source.txt");
        let dest = dir.path().join("dest.txt");
        std::fs::write(&src, "copy me").unwrap();

        copy_sync(src.to_str().unwrap(), dest.to_str().unwrap(), false).unwrap();
        assert_eq!(std::fs::read_to_string(&dest).unwrap(), "copy me");
        // A copy, not a move: the source survives.
        assert!(src.exists());
    }

    #[test]
    fn copy_sync_file_creates_missing_parent_dirs() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("source.txt");
        let dest = dir.path().join("a/b/c/dest.txt");
        std::fs::write(&src, "deep copy").unwrap();

        copy_sync(src.to_str().unwrap(), dest.to_str().unwrap(), false).unwrap();
        assert_eq!(std::fs::read_to_string(&dest).unwrap(), "deep copy");
    }

    #[test]
    fn copy_sync_directory_recursively() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("src_dir");
        std::fs::create_dir_all(src.join("sub")).unwrap();
        std::fs::write(src.join("file.txt"), "hello").unwrap();
        std::fs::write(src.join("sub/nested.txt"), "nested").unwrap();

        let dest = dir.path().join("dest_dir");
        copy_sync(src.to_str().unwrap(), dest.to_str().unwrap(), true).unwrap();

        assert!(dest.is_dir());
        assert_eq!(
            std::fs::read_to_string(dest.join("file.txt")).unwrap(),
            "hello"
        );
        assert!(dest.join("sub").is_dir());
        assert_eq!(
            std::fs::read_to_string(dest.join("sub/nested.txt")).unwrap(),
            "nested"
        );
        assert!(src.is_dir(), "source tree survives a copy");
    }

    #[cfg(unix)]
    #[test]
    fn copy_sync_directory_preserves_nested_symlinks() {
        use std::os::unix::fs::symlink;

        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("src_dir");
        std::fs::create_dir_all(src.join("realsub")).unwrap();
        std::fs::write(src.join("a.txt"), "hi").unwrap();
        std::fs::write(src.join("realsub/b.txt"), "nested").unwrap();

        // A symlink-to-dir is the regression trigger: `entry.file_type()` reports
        // it as a symlink (not a dir), so a naive `std::fs::copy` follows the
        // link, finds a directory, and errors — aborting the whole copy.
        symlink(src.join("realsub"), src.join("link_to_dir")).unwrap();
        symlink(src.join("a.txt"), src.join("link_to_file")).unwrap();

        let dest = dir.path().join("dest_dir");
        copy_sync(src.to_str().unwrap(), dest.to_str().unwrap(), true).unwrap();

        // Real entries are copied.
        assert_eq!(std::fs::read_to_string(dest.join("a.txt")).unwrap(), "hi");
        assert_eq!(
            std::fs::read_to_string(dest.join("realsub/b.txt")).unwrap(),
            "nested"
        );

        // Both symlinks are preserved AS symlinks (not dereferenced), pointing at
        // their original targets.
        let dir_link = dest.join("link_to_dir");
        assert!(
            std::fs::symlink_metadata(&dir_link).unwrap().is_symlink(),
            "link_to_dir should be preserved as a symlink"
        );
        assert_eq!(std::fs::read_link(&dir_link).unwrap(), src.join("realsub"));

        let file_link = dest.join("link_to_file");
        assert!(
            std::fs::symlink_metadata(&file_link).unwrap().is_symlink(),
            "link_to_file should be preserved as a symlink"
        );
        assert_eq!(std::fs::read_link(&file_link).unwrap(), src.join("a.txt"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn set_permissions_changes_local_mode() {
        use super::super::browser::FileBrowser;
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("script.sh");
        std::fs::write(&file, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();

        let browser = LocalFileBrowser::new();
        browser
            .set_permissions(file.to_str().unwrap(), 0o755)
            .await
            .unwrap();

        let mode = std::fs::metadata(&file).unwrap().permissions().mode();
        // Only the low 12 bits are the chmod payload; the file-type bits vary.
        assert_eq!(mode & 0o7777, 0o755);
    }

    /// The local listing (also what the agent serves) carries setuid and
    /// sticky in the permission string, so the editor can keep them (#6649).
    #[cfg(unix)]
    #[test]
    fn list_dir_sync_reports_special_bits() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let shared = dir.path().join("shared");
        std::fs::create_dir(&shared).unwrap();
        std::fs::set_permissions(&shared, std::fs::Permissions::from_mode(0o1777)).unwrap();
        let helper = dir.path().join("helper");
        std::fs::write(&helper, "x").unwrap();
        std::fs::set_permissions(&helper, std::fs::Permissions::from_mode(0o4755)).unwrap();

        let entries = list_dir_sync(dir.path().to_str().unwrap()).unwrap();
        let perms = |name: &str| {
            entries
                .iter()
                .find(|e| e.name == name)
                .and_then(|e| e.permissions.clone())
        };
        assert_eq!(perms("shared").as_deref(), Some("rwxrwxrwt"));
        assert_eq!(perms("helper").as_deref(), Some("rwsr-xr-x"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn set_permissions_masks_high_bits() {
        use super::super::browser::FileBrowser;
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("f.txt");
        std::fs::write(&file, "x").unwrap();

        let browser = LocalFileBrowser::new();
        // Pass a full stat-style mode (0o100600): the S_IFREG type bits must be
        // masked off, leaving just 0o600.
        browser
            .set_permissions(file.to_str().unwrap(), 0o100600)
            .await
            .unwrap();

        let mode = std::fs::metadata(&file).unwrap().permissions().mode();
        assert_eq!(mode & 0o7777, 0o600);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn set_owner_to_current_ids_is_a_safe_no_op_change() {
        // chown to the process's own uid/gid always succeeds without privilege,
        // so it exercises the real `libc::chown` path without needing root.
        use super::super::browser::FileBrowser;

        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("owned.txt");
        std::fs::write(&file, "x").unwrap();

        // SAFETY: getuid/getgid take no arguments and only read process ids.
        let (uid, gid) = unsafe { (libc::getuid(), libc::getgid()) };

        let browser = LocalFileBrowser::new();
        browser
            .set_owner(file.to_str().unwrap(), Some(uid), Some(gid))
            .await
            .unwrap();

        // A `None`/`None` call is a no-op that must still succeed.
        browser
            .set_owner(file.to_str().unwrap(), None, None)
            .await
            .unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn create_symlink_round_trips_through_readlink() {
        use super::super::browser::FileBrowser;

        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("real.txt");
        std::fs::write(&target, "hi").unwrap();
        let link = dir.path().join("link.txt");

        let browser = LocalFileBrowser::new();
        browser
            .create_symlink(target.to_str().unwrap(), link.to_str().unwrap())
            .await
            .unwrap();

        assert!(std::fs::symlink_metadata(&link).unwrap().is_symlink());
        assert_eq!(std::fs::read_link(&link).unwrap(), target);
        // The link resolves to the target's content.
        assert_eq!(std::fs::read_to_string(&link).unwrap(), "hi");
    }

    #[tokio::test]
    async fn browser_copy_file_is_content_equal_and_keeps_source() {
        use super::super::browser::FileBrowser;

        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("src.txt");
        let dest = dir.path().join("dest.txt");
        std::fs::write(&src, "copy me").unwrap();

        let browser = LocalFileBrowser::new();
        browser
            .copy(src.to_str().unwrap(), dest.to_str().unwrap())
            .await
            .unwrap();

        assert_eq!(std::fs::read_to_string(&dest).unwrap(), "copy me");
        assert!(src.exists(), "copy must not remove the source");
    }

    #[tokio::test]
    async fn browser_copy_directory_recurses_and_self_detects_kind() {
        // `copy` takes no is_directory flag — it self-detects via `stat`, so a
        // directory must still be copied recursively.
        use super::super::browser::FileBrowser;

        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("tree");
        std::fs::create_dir_all(src.join("sub")).unwrap();
        std::fs::write(src.join("a.txt"), "a").unwrap();
        std::fs::write(src.join("sub/b.txt"), "b").unwrap();
        let dest = dir.path().join("tree_copy");

        let browser = LocalFileBrowser::new();
        browser
            .copy(src.to_str().unwrap(), dest.to_str().unwrap())
            .await
            .unwrap();

        assert_eq!(std::fs::read_to_string(dest.join("a.txt")).unwrap(), "a");
        assert_eq!(
            std::fs::read_to_string(dest.join("sub/b.txt")).unwrap(),
            "b"
        );
    }

    #[test]
    fn list_dir_sync_returns_files_with_metadata() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("hello.txt"), "world").unwrap();
        std::fs::create_dir(dir.path().join("subdir")).unwrap();

        let entries = list_dir_sync(dir.path().to_str().unwrap()).unwrap();
        assert_eq!(entries.len(), 2);

        let file_entry = entries.iter().find(|e| e.name == "hello.txt").unwrap();
        assert!(!file_entry.is_directory);
        assert_eq!(file_entry.size, 5);
        assert!(!file_entry.modified.is_empty());

        let dir_entry = entries.iter().find(|e| e.name == "subdir").unwrap();
        assert!(dir_entry.is_directory);
    }

    #[test]
    fn list_dir_sync_sorts_directories_first() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a_file.txt"), "content").unwrap();
        std::fs::create_dir(dir.path().join("z_dir")).unwrap();
        std::fs::write(dir.path().join("b_file.txt"), "content").unwrap();
        std::fs::create_dir(dir.path().join("a_dir")).unwrap();

        let entries = list_dir_sync(dir.path().to_str().unwrap()).unwrap();
        assert_eq!(entries.len(), 4);

        // Directories should come first, sorted by name
        assert!(entries[0].is_directory);
        assert_eq!(entries[0].name, "a_dir");
        assert!(entries[1].is_directory);
        assert_eq!(entries[1].name, "z_dir");

        // Files after directories, sorted by name
        assert!(!entries[2].is_directory);
        assert_eq!(entries[2].name, "a_file.txt");
        assert!(!entries[3].is_directory);
        assert_eq!(entries[3].name, "b_file.txt");
    }

    #[cfg(unix)]
    #[test]
    fn list_dir_sync_flags_symlink_with_target() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("real.txt"), "hi").unwrap();
        symlink(dir.path().join("real.txt"), dir.path().join("link.txt")).unwrap();

        let entries = list_dir_sync(dir.path().to_str().unwrap()).unwrap();

        let link = entries.iter().find(|e| e.name == "link.txt").unwrap();
        assert!(link.is_symlink, "link.txt should be flagged as a symlink");
        assert!(
            link.symlink_target
                .as_deref()
                .unwrap()
                .ends_with("real.txt"),
            "target should point at real.txt, got {:?}",
            link.symlink_target
        );

        let real = entries.iter().find(|e| e.name == "real.txt").unwrap();
        assert!(!real.is_symlink);
        assert_eq!(real.symlink_target, None);
    }

    #[cfg(unix)]
    #[test]
    fn list_dir_sync_symlink_to_directory_is_navigable() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("real_dir")).unwrap();
        symlink(dir.path().join("real_dir"), dir.path().join("dir_link")).unwrap();

        let entries = list_dir_sync(dir.path().to_str().unwrap()).unwrap();

        let link = entries.iter().find(|e| e.name == "dir_link").unwrap();
        assert!(link.is_symlink, "dir_link should be flagged as a symlink");
        assert!(
            link.is_directory,
            "a symlink pointing at a directory must be navigable-as-directory"
        );
        assert!(
            link.symlink_target
                .as_deref()
                .unwrap()
                .ends_with("real_dir"),
            "target should point at real_dir, got {:?}",
            link.symlink_target
        );
    }

    /// Full fixture: a real dir, a symlink→dir, a symlink→file and a
    /// dangling symlink must each be labelled correctly, and the single bad
    /// (dangling) link must never abort the whole listing.
    #[cfg(unix)]
    #[test]
    fn list_dir_sync_labels_every_symlink_kind() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();

        // (a) a real directory
        std::fs::create_dir(dir.path().join("real_dir")).unwrap();
        // (b) a symlink pointing to that directory
        symlink(dir.path().join("real_dir"), dir.path().join("dir_link")).unwrap();
        // (c) a symlink pointing to a regular file
        std::fs::write(dir.path().join("real_file"), "hi").unwrap();
        symlink(dir.path().join("real_file"), dir.path().join("file_link")).unwrap();
        // (d) a dangling symlink (target never exists)
        symlink(
            dir.path().join("does_not_exist"),
            dir.path().join("dangling_link"),
        )
        .unwrap();

        let entries = list_dir_sync(dir.path().to_str().unwrap()).unwrap();

        let real_dir = entries.iter().find(|e| e.name == "real_dir").unwrap();
        assert!(real_dir.is_directory);
        assert!(!real_dir.is_symlink);
        assert_eq!(real_dir.symlink_target, None);

        let dir_link = entries.iter().find(|e| e.name == "dir_link").unwrap();
        assert!(dir_link.is_symlink);
        assert!(dir_link.is_directory, "symlink→dir is a directory");
        assert!(dir_link.symlink_target.is_some());

        let file_link = entries.iter().find(|e| e.name == "file_link").unwrap();
        assert!(file_link.is_symlink);
        assert!(!file_link.is_directory, "symlink→file is not a directory");
        assert!(file_link.symlink_target.is_some());

        let dangling = entries.iter().find(|e| e.name == "dangling_link").unwrap();
        assert!(dangling.is_symlink, "a dangling link is still a symlink");
        assert!(
            !dangling.is_directory,
            "an unresolvable symlink is not a directory"
        );
        assert!(
            dangling.symlink_target.is_some(),
            "the link text is recorded even when the target is missing"
        );
    }

    #[cfg(unix)]
    #[test]
    fn stat_sync_symlink_to_directory_is_navigable() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("real_dir")).unwrap();
        let link_path = dir.path().join("dir_link");
        symlink(dir.path().join("real_dir"), &link_path).unwrap();

        let entry = stat_sync(link_path.to_str().unwrap()).unwrap();
        assert!(entry.is_symlink);
        assert!(entry.is_directory, "symlink→dir must stat as a directory");
        assert!(entry.symlink_target.is_some());
    }

    #[cfg(unix)]
    #[test]
    fn stat_sync_dangling_symlink_does_not_error() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let link_path = dir.path().join("dangling_link");
        symlink(dir.path().join("does_not_exist"), &link_path).unwrap();

        // Following the target would fail (NotFound); stat must still succeed by
        // describing the link itself.
        let entry = stat_sync(link_path.to_str().unwrap()).unwrap();
        assert!(entry.is_symlink);
        assert!(!entry.is_directory);
        assert!(entry.symlink_target.is_some());
    }

    #[cfg(unix)]
    #[test]
    fn stat_sync_flags_symlink() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("real.txt"), "hi").unwrap();
        let link_path = dir.path().join("link.txt");
        symlink(dir.path().join("real.txt"), &link_path).unwrap();

        let entry = stat_sync(link_path.to_str().unwrap()).unwrap();
        assert!(entry.is_symlink);
        assert!(entry
            .symlink_target
            .as_deref()
            .unwrap()
            .ends_with("real.txt"));
    }

    #[test]
    fn list_dir_sync_nonexistent_directory() {
        let result = list_dir_sync("/nonexistent/path/abc123");
        assert!(result.is_err());
    }

    #[test]
    fn list_dir_sync_path_uses_forward_slashes() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("test.txt"), "x").unwrap();

        let entries = list_dir_sync(dir.path().to_str().unwrap()).unwrap();
        assert_eq!(entries.len(), 1);
        assert!(!entries[0].path.contains('\\'));
    }

    // ── LocalFileBrowser (FileBrowser) tests ─────────────────────────
    //
    // `LocalFileBrowser` is the single local-filesystem capability behind
    // `ConnectionType::file_browser()` for both desktop and agent (#2104). These
    // exercise the browser directly, including the leading-`~` expansion it must
    // provide so the agent's file commands keep resolving `~` after the parallel
    // agent `LocalFileBackend` was retired.
    use super::super::browser::FileBrowser;

    #[tokio::test]
    async fn browser_list_and_stat_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), "hi").unwrap();
        std::fs::create_dir(dir.path().join("sub")).unwrap();

        let browser = LocalFileBrowser::new();
        let entries = browser
            .list_dir(dir.path().to_str().unwrap())
            .await
            .unwrap();
        assert_eq!(entries.len(), 2);
        // Directories sort first (inherited from `list_dir_sync`).
        assert!(entries[0].is_directory);
        assert_eq!(entries[0].name, "sub");

        let stat = browser
            .stat(dir.path().join("a.txt").to_str().unwrap())
            .await
            .unwrap();
        assert_eq!(stat.name, "a.txt");
        assert_eq!(stat.size, 2);
    }

    #[tokio::test]
    async fn browser_read_write_delete_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("f.bin");
        let path = file.to_str().unwrap();

        let browser = LocalFileBrowser::new();
        browser.write_file(path, b"payload").await.unwrap();
        assert_eq!(browser.read_file(path).await.unwrap(), b"payload");

        // `delete` self-detects the entry kind via `stat` (no `is_directory`
        // flag), the behaviour the retired `FileBackend::delete` took a hint for.
        browser.delete(path).await.unwrap();
        assert!(!file.exists());
    }

    // The two tilde tests read the real process home variable (as production
    // does), so no test in this binary may mutate it — inject a lookup instead
    // (see `home_directory_from`, `RedactionContext::from_lookup`). A temporary
    // `HOME` override elsewhere made these fail intermittently under parallel
    // runs (#2805).
    //
    // They run on Windows too (MT-AGENT-25, #3685): there `~` resolves to
    // `USERPROFILE`, and the browser reports paths with forward slashes, so the
    // expected home is normalized the same way.
    fn expected_home_dir() -> String {
        #[cfg(windows)]
        let var = "USERPROFILE";
        #[cfg(not(windows))]
        let var = "HOME";
        let home = std::env::var(var).unwrap_or_else(|_| panic!("{var} must be set"));
        normalize_path_separators(&home)
    }

    #[tokio::test]
    async fn browser_list_tilde_expands_to_home_dir() {
        let home = expected_home_dir();
        let browser = LocalFileBrowser::new();
        let entries = browser
            .list_dir("~")
            .await
            .expect("listing '~' should work");
        for entry in entries {
            assert!(
                entry.path.starts_with(&home),
                "entry path '{}' does not start with the home dir '{}'",
                entry.path,
                home
            );
        }
    }

    #[tokio::test]
    async fn browser_stat_tilde_expands_to_home_dir() {
        let home = expected_home_dir();
        let browser = LocalFileBrowser::new();
        let entry = browser.stat("~").await.expect("stat of '~' should work");
        assert_eq!(
            entry.path, home,
            "stat path should be the expanded home dir"
        );
        assert!(entry.is_directory);
    }

    #[test]
    fn browser_is_send() {
        fn assert_send<T: Send>() {}
        assert_send::<Box<dyn FileBrowser>>();
        assert_send::<LocalFileBrowser>();
    }
}

#[cfg(test)]
#[path = "local_copy_self_tests.rs"]
mod copy_self_tests;

#[cfg(test)]
#[path = "local_read_bound_tests.rs"]
mod read_bound_tests;

/// Folders whose name is not valid UTF-8, browsed into by their raw
/// address (#7842). Linux only: APFS refuses such a name.
#[cfg(all(test, target_os = "linux"))]
#[path = "local_raw_folder_tests.rs"]
mod raw_folder_tests;

#[cfg(test)]
#[path = "local_undecodable_name_tests.rs"]
mod undecodable_name_tests;

/// The single-file stat reports whether the user may write the file (#8664).
#[cfg(test)]
#[path = "local_writable_tests.rs"]
mod writable_tests;
