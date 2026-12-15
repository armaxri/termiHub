//! Root-anchored filesystem opens for the plugin capability bridge (#4391).
//!
//! [`FilesystemScope::check`](super::FilesystemScope::check) canonicalizes a
//! requested path and proves it lies under a declared root. Opening the
//! resolved path **by name** afterwards leaves a window: a component inside the
//! root can be swapped for a symlink pointing outside it (by the plugin, through
//! its own write access to the root, or by another process) between the check
//! and the open, and a by-name open would follow it out of scope.
//!
//! The functions here close that window by never resolving a path by name
//! beyond the canonical root:
//!
//! * **Linux** — `openat2(RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS)` relative to a
//!   handle on the root, so the kernel refuses any symlink and any escape.
//!   Kernels or sandboxes without `openat2` fall back to the macOS walk.
//! * **Unix (macOS, and the Linux fallback)** — a per-component walk from the
//!   root handle with `openat(O_NOFOLLOW | O_DIRECTORY)`, then the leaf with
//!   `O_NOFOLLOW`: a symlink anywhere in the path fails the open (`ELOOP` /
//!   `ENOTDIR`) instead of being followed.
//! * **Windows** — the root is opened with `FILE_FLAG_OPEN_REPARSE_POINT` and
//!   its final path (`GetFinalPathNameByHandleW`) must equal the canonical
//!   root; then each component is opened with `NtCreateFile` relative to its
//!   parent's handle and `FILE_OPEN_REPARSE_POINT`, and any symlink, junction
//!   or mount point (a name-surrogate reparse point) is refused, never
//!   followed (#7684). The leaf — even a newly created one — is therefore
//!   opened inside a verified directory, so nothing is created outside the
//!   root. Handles are opened without `FILE_SHARE_DELETE` (they pin the path).
//!
//! Only **regular files and directories** are served (#7679). On Unix every
//! open uses `O_NONBLOCK` (cleared again once the handle is accepted), so a
//! FIFO cannot block a bridge worker waiting for a peer; the handle is then
//! `fstat`ed and refused unless it is a regular file or directory, and
//! `fstatfs`ed and refused if it lies on a pseudo-filesystem (`/proc/self/mem`
//! is a regular file by type). On Windows a handle that is not a file or
//! directory, or whose `GetFileType` is not `FILE_TYPE_DISK`, is refused.
//!
//! As defence in depth, every opened handle's real path is re-verified against
//! the canonical root where that is cheap (`/proc/self/fd` on Linux,
//! `F_GETPATH` on macOS, `GetFinalPathNameByHandleW` on Windows); a mismatch is
//! refused as an escape.
//!
//! These opens run **after** the scope check, never instead of it: the check
//! still decides *whether* a path is in scope; this module guarantees that the
//! object actually opened is the one the check approved.

use std::ffi::OsString;
use std::fs::File;
use std::path::{Component, Path};

/// Why an anchored open failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AnchoredError {
    /// The path no longer resolves inside the root without following a
    /// symlink — a component was swapped after the scope check. Reported to the
    /// plugin as a permission denial.
    Escape,
    /// The path names something other than a regular file or directory (a
    /// FIFO, socket or device), or lies on a pseudo-filesystem such as
    /// `/proc` (#7679). Reported to the plugin as a permission denial.
    Special,
    /// A component of the path does not exist.
    NotFound,
    /// Any other I/O failure.
    Io,
}

/// How [`open_write`] opens its target, mirroring the ABI's write modes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WriteMode {
    /// Create if missing, truncate if present.
    Truncate,
    /// Create if missing, append if present.
    Append,
    /// Create; fail if the path already exists.
    CreateNew,
}

/// Metadata of an anchored [`stat`] that found its target.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Stat {
    /// Whether the target is a directory.
    pub(crate) is_dir: bool,
    /// The target's length in bytes.
    pub(crate) len: u64,
}

/// The components of `resolved` below `root`, all plain names.
///
/// Both paths are canonical (the scope check produced them), so the remainder
/// holds no `.`/`..`/root components; anything else is refused as an escape.
fn relative_components<'a>(
    root: &Path,
    resolved: &'a Path,
) -> Result<Vec<&'a std::ffi::OsStr>, AnchoredError> {
    let rest = resolved
        .strip_prefix(root)
        .map_err(|_| AnchoredError::Escape)?;
    rest.components()
        .map(|c| match c {
            Component::Normal(name) => Ok(name),
            _ => Err(AnchoredError::Escape),
        })
        .collect()
}

/// Whether `real` (an opened handle's real path) lies at or under `root`.
#[cfg_attr(
    not(any(target_os = "linux", target_os = "macos", windows)),
    allow(dead_code, reason = "no cheap fd-path lookup on this platform")
)]
fn within(root: &Path, real: &Path) -> bool {
    real == root || real.starts_with(root)
}

/// Open the existing file `resolved` (under the canonical `root`) for reading.
pub(crate) fn open_read(root: &Path, resolved: &Path) -> Result<File, AnchoredError> {
    imp::open_read(root, resolved)
}

/// Open `resolved` (under the canonical `root`) for writing per `mode`,
/// creating it inside its (existing) parent directory where `mode` allows.
pub(crate) fn open_write(
    root: &Path,
    resolved: &Path,
    mode: WriteMode,
) -> Result<File, AnchoredError> {
    imp::open_write(root, resolved, mode)
}

/// Metadata of `resolved` (under the canonical `root`), or `None` if it does
/// not exist. A symlink at the leaf is refused, never followed.
pub(crate) fn stat(root: &Path, resolved: &Path) -> Result<Option<Stat>, AnchoredError> {
    imp::stat(root, resolved)
}

/// The entry names of the directory `resolved` (under the canonical `root`),
/// in the host's directory order, read through the anchored directory handle.
/// `.` and `..` are omitted.
pub(crate) fn list_dir(
    root: &Path,
    resolved: &Path,
) -> Result<impl Iterator<Item = OsString>, AnchoredError> {
    imp::list_dir(root, resolved)
}

#[cfg(unix)]
mod imp {
    use super::{relative_components, AnchoredError, Stat, WriteMode};
    use std::ffi::{CStr, CString, OsStr, OsString};
    use std::fs::File;
    use std::os::fd::{AsFd, AsRawFd, FromRawFd, IntoRawFd, OwnedFd, RawFd};
    use std::os::unix::ffi::{OsStrExt, OsStringExt};
    use std::path::Path;

    /// Flags for walking an intermediate directory component.
    const DIR_FLAGS: libc::c_int =
        libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;

    /// The mode a newly created file gets (before the umask), as `std` uses.
    const CREATE_MODE: libc::mode_t = 0o666;

    fn c_string(name: &OsStr) -> Result<CString, AnchoredError> {
        CString::new(name.as_bytes()).map_err(|_| AnchoredError::Io)
    }

    fn last_error() -> std::io::Error {
        std::io::Error::last_os_error()
    }

    /// `lstat`-style metadata of `name` in `dir`, never following a symlink.
    fn lstat_at(dir: RawFd, name: &CStr) -> Option<libc::stat> {
        // SAFETY: `stat` is plain old data, so a zeroed value is valid and
        // `fstatat` fully initializes it on success.
        let mut st: libc::stat = unsafe { std::mem::zeroed() };
        // SAFETY: `dir` is an open descriptor, `name` a NUL-terminated string,
        // and `st` a valid out-pointer for the duration of the call.
        let rc = unsafe { libc::fstatat(dir, name.as_ptr(), &mut st, libc::AT_SYMLINK_NOFOLLOW) };
        (rc == 0).then_some(st)
    }

    fn is_symlink(st: &libc::stat) -> bool {
        (st.st_mode & libc::S_IFMT) == libc::S_IFLNK
    }

    /// Classify a failed `openat` of `name` in `dir`. A symlink in the way
    /// (`ELOOP`, or `ENOTDIR` where the platform reports a refused
    /// `O_NOFOLLOW | O_DIRECTORY` that way) is an escape attempt.
    fn classify(dir: RawFd, name: &CStr, err: &std::io::Error) -> AnchoredError {
        match err.raw_os_error() {
            Some(libc::ELOOP) | Some(libc::EXDEV) => AnchoredError::Escape,
            Some(libc::ENOENT) => AnchoredError::NotFound,
            // A FIFO without a reader (opened for writing with `O_NONBLOCK`),
            // a socket, or a device without a driver (#7679).
            Some(libc::ENXIO) => AnchoredError::Special,
            _ if lstat_at(dir, name).is_some_and(|st| is_symlink(&st)) => AnchoredError::Escape,
            _ => AnchoredError::Io,
        }
    }

    fn openat(
        dir: RawFd,
        name: &CStr,
        flags: libc::c_int,
        mode: libc::mode_t,
    ) -> Result<OwnedFd, AnchoredError> {
        // SAFETY: `dir` is an open descriptor and `name` a NUL-terminated
        // string; the mode is passed as the variadic `c_uint` `openat` expects.
        let fd = unsafe { libc::openat(dir, name.as_ptr(), flags, libc::c_uint::from(mode)) };
        if fd < 0 {
            let err = last_error();
            return Err(classify(dir, name, &err));
        }
        // SAFETY: `fd` is a freshly opened descriptor that nothing else owns.
        Ok(unsafe { OwnedFd::from_raw_fd(fd) })
    }

    /// Open the canonical root itself. It was canonicalized by the scope check,
    /// so its last component is not a symlink unless one was swapped in since.
    fn open_root(root: &Path) -> Result<OwnedFd, AnchoredError> {
        let path = c_string(root.as_os_str())?;
        // SAFETY: `path` is NUL-terminated; `open` takes no mode without O_CREAT.
        let fd = unsafe { libc::open(path.as_ptr(), DIR_FLAGS) };
        if fd < 0 {
            return Err(match last_error().raw_os_error() {
                Some(libc::ELOOP) | Some(libc::ENOTDIR) => AnchoredError::Escape,
                Some(libc::ENOENT) => AnchoredError::NotFound,
                _ => AnchoredError::Io,
            });
        }
        // SAFETY: `fd` is a freshly opened descriptor that nothing else owns.
        Ok(unsafe { OwnedFd::from_raw_fd(fd) })
    }

    /// Walk `components` below `root_fd` one directory at a time with
    /// `O_NOFOLLOW`, returning a handle on the last one (or a duplicate of the
    /// root for none).
    fn walk(root_fd: &OwnedFd, components: &[&OsStr]) -> Result<OwnedFd, AnchoredError> {
        let mut current = root_fd.try_clone().map_err(|_| AnchoredError::Io)?;
        for name in components {
            let name = c_string(name)?;
            current = openat(current.as_raw_fd(), &name, DIR_FLAGS, 0)?;
        }
        Ok(current)
    }

    /// `openat2(RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS)` of `components` below
    /// `root_fd`. `None` when the kernel (or a seccomp filter) does not offer
    /// `openat2`, so the caller falls back to the per-component walk.
    #[cfg(target_os = "linux")]
    fn openat2_beneath(
        root_fd: &OwnedFd,
        components: &[&OsStr],
        flags: libc::c_int,
        mode: libc::mode_t,
    ) -> Option<Result<OwnedFd, AnchoredError>> {
        let joined: std::path::PathBuf = if components.is_empty() {
            ".".into()
        } else {
            components.iter().collect()
        };
        let path = match c_string(joined.as_os_str()) {
            Ok(p) => p,
            Err(e) => return Some(Err(e)),
        };
        // SAFETY: `open_how` is plain old data; zero is a valid value for each
        // field (and is required for the reserved/unused ones).
        let mut how: libc::open_how = unsafe { std::mem::zeroed() };
        how.flags = u64::try_from(flags | libc::O_CLOEXEC).unwrap_or(0);
        how.mode = if flags & libc::O_CREAT != 0 {
            u64::from(mode)
        } else {
            0
        };
        how.resolve = libc::RESOLVE_BENEATH | libc::RESOLVE_NO_SYMLINKS;
        // SAFETY: `root_fd` is an open descriptor, `path` NUL-terminated, and
        // `how` a valid `open_how` of the size passed.
        let rc = unsafe {
            libc::syscall(
                libc::SYS_openat2,
                root_fd.as_raw_fd(),
                path.as_ptr(),
                std::ptr::addr_of!(how),
                std::mem::size_of::<libc::open_how>(),
            )
        };
        if rc < 0 {
            let err = last_error();
            return match err.raw_os_error() {
                // Unavailable (old kernel, seccomp profile) or an argument this
                // kernel rejects: the per-component walk is equally safe.
                // `ENOTDIR` is ambiguous here (a leaf symlink refused by
                // `O_NOFOLLOW | O_DIRECTORY`, or a plain file in the way), so
                // let the walk classify it component by component.
                Some(libc::ENOSYS) | Some(libc::EPERM) | Some(libc::EINVAL) | Some(libc::E2BIG)
                | Some(libc::ENOTDIR) => None,
                Some(libc::ELOOP) | Some(libc::EXDEV) => Some(Err(AnchoredError::Escape)),
                Some(libc::ENOENT) => Some(Err(AnchoredError::NotFound)),
                Some(libc::ENXIO) => Some(Err(AnchoredError::Special)),
                _ => Some(Err(AnchoredError::Io)),
            };
        }
        let Ok(fd) = RawFd::try_from(rc) else {
            return Some(Err(AnchoredError::Io));
        };
        // SAFETY: `fd` is a freshly opened descriptor that nothing else owns.
        Some(Ok(unsafe { OwnedFd::from_raw_fd(fd) }))
    }

    /// Open `components` below `root_fd` with `flags`, refusing any symlink.
    fn open_beneath(
        root_fd: &OwnedFd,
        components: &[&OsStr],
        flags: libc::c_int,
        mode: libc::mode_t,
    ) -> Result<OwnedFd, AnchoredError> {
        #[cfg(target_os = "linux")]
        if let Some(result) = openat2_beneath(root_fd, components, flags, mode) {
            return result;
        }
        walk_open(root_fd, components, flags, mode)
    }

    /// The portable form of [`open_beneath`]: walk the parents with
    /// `O_NOFOLLOW | O_DIRECTORY`, then open the leaf with `O_NOFOLLOW`. Used on
    /// macOS, and on Linux when `openat2` is unavailable.
    fn walk_open(
        root_fd: &OwnedFd,
        components: &[&OsStr],
        flags: libc::c_int,
        mode: libc::mode_t,
    ) -> Result<OwnedFd, AnchoredError> {
        let flags = flags | libc::O_NOFOLLOW | libc::O_CLOEXEC;
        match components.split_last() {
            None => openat(root_fd.as_raw_fd(), c".", flags, mode),
            Some((leaf, parents)) => {
                let parent = walk(root_fd, parents)?;
                openat(parent.as_raw_fd(), &c_string(leaf)?, flags, mode)
            }
        }
    }

    /// The real path the kernel associates with `fd`, where that is cheap.
    #[cfg(target_os = "linux")]
    fn fd_path(fd: RawFd) -> Option<std::path::PathBuf> {
        std::fs::read_link(format!("/proc/self/fd/{fd}")).ok()
    }

    /// The real path the kernel associates with `fd`, where that is cheap.
    #[cfg(target_os = "macos")]
    fn fd_path(fd: RawFd) -> Option<std::path::PathBuf> {
        let mut buf = vec![0u8; libc::PATH_MAX as usize + 1];
        // SAFETY: `F_GETPATH` writes at most `MAXPATHLEN` (== `PATH_MAX`)
        // bytes, NUL included, into the buffer, which is larger than that.
        let rc = unsafe { libc::fcntl(fd, libc::F_GETPATH, buf.as_mut_ptr()) };
        if rc < 0 {
            return None;
        }
        let len = buf.iter().position(|&b| b == 0)?;
        buf.truncate(len);
        Some(OsString::from_vec(buf).into())
    }

    /// No cheap descriptor-to-path lookup on this platform; the anchored open
    /// alone carries the guarantee.
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    fn fd_path(_fd: RawFd) -> Option<std::path::PathBuf> {
        None
    }

    /// Refuse a handle on anything but a regular file or directory, or on a
    /// pseudo-filesystem (#7679).
    fn check_object(fd: &OwnedFd) -> Result<(), AnchoredError> {
        // SAFETY: `stat` is plain old data, so a zeroed value is valid and
        // `fstat` fully initializes it on success.
        let mut st: libc::stat = unsafe { std::mem::zeroed() };
        // SAFETY: `fd` is an open descriptor and `st` a valid out-pointer.
        if unsafe { libc::fstat(fd.as_raw_fd(), &mut st) } != 0 {
            return Err(AnchoredError::Io);
        }
        let kind = st.st_mode & libc::S_IFMT;
        if kind != libc::S_IFREG && kind != libc::S_IFDIR {
            return Err(AnchoredError::Special);
        }
        if crate::plugin::pseudo_fs::fd_on_pseudo_fs(fd.as_fd()) {
            return Err(AnchoredError::Special);
        }
        Ok(())
    }

    /// Clear the `O_NONBLOCK` an accepted handle was opened with, so reads
    /// and writes on it behave normally.
    fn clear_nonblock(fd: &OwnedFd) -> Result<(), AnchoredError> {
        // SAFETY: `fd` is an open descriptor; `F_GETFL` takes no argument.
        let flags = unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_GETFL) };
        // SAFETY: `fd` is an open descriptor; `F_SETFL` takes an int.
        if flags < 0
            || unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_SETFL, flags & !libc::O_NONBLOCK) } < 0
        {
            return Err(AnchoredError::Io);
        }
        Ok(())
    }

    /// Accept a freshly opened leaf: it must be a regular file or directory
    /// off any pseudo-filesystem, and still lie under `root`.
    fn accept(root: &Path, fd: OwnedFd) -> Result<File, AnchoredError> {
        check_object(&fd)?;
        verify(root, &fd)?;
        clear_nonblock(&fd)?;
        Ok(File::from(fd))
    }

    /// Defence in depth: refuse a handle whose real path left the root.
    fn verify(root: &Path, fd: &OwnedFd) -> Result<(), AnchoredError> {
        match fd_path(fd.as_raw_fd()) {
            Some(real) if !super::within(root, &real) => Err(AnchoredError::Escape),
            _ => Ok(()),
        }
    }

    /// Open `resolved` for reading through the per-component walk only,
    /// bypassing `openat2`, so tests exercise the Linux fallback too.
    #[cfg(test)]
    pub(super) fn open_read_walk_only(root: &Path, resolved: &Path) -> Result<File, AnchoredError> {
        let components = relative_components(root, resolved)?;
        let root_fd = open_root(root)?;
        let fd = walk_open(&root_fd, &components, libc::O_RDONLY | libc::O_NONBLOCK, 0)?;
        accept(root, fd)
    }

    fn open_file(
        root: &Path,
        resolved: &Path,
        flags: libc::c_int,
        mode: libc::mode_t,
    ) -> Result<File, AnchoredError> {
        let components = relative_components(root, resolved)?;
        let root_fd = open_root(root)?;
        // `O_NONBLOCK`: a FIFO without a peer fails or returns at once rather
        // than blocking this worker; `accept` refuses it and clears the flag.
        let fd = open_beneath(&root_fd, &components, flags | libc::O_NONBLOCK, mode)?;
        accept(root, fd)
    }

    pub(super) fn open_read(root: &Path, resolved: &Path) -> Result<File, AnchoredError> {
        open_file(root, resolved, libc::O_RDONLY, 0)
    }

    pub(super) fn open_write(
        root: &Path,
        resolved: &Path,
        mode: WriteMode,
    ) -> Result<File, AnchoredError> {
        let flags = match mode {
            WriteMode::Truncate => libc::O_WRONLY | libc::O_CREAT | libc::O_TRUNC,
            WriteMode::Append => libc::O_WRONLY | libc::O_CREAT | libc::O_APPEND,
            WriteMode::CreateNew => libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL,
        };
        open_file(root, resolved, flags, CREATE_MODE)
    }

    pub(super) fn stat(root: &Path, resolved: &Path) -> Result<Option<Stat>, AnchoredError> {
        let components = relative_components(root, resolved)?;
        let root_fd = open_root(root)?;
        let (dir, leaf) = match components.split_last() {
            None => (root_fd, c".".to_owned()),
            Some((leaf, parents)) => {
                let dir = match open_beneath(&root_fd, parents, DIR_FLAGS, 0) {
                    Ok(dir) => dir,
                    Err(AnchoredError::NotFound) => return Ok(None),
                    Err(e) => return Err(e),
                };
                (dir, c_string(leaf)?)
            }
        };
        verify(root, &dir)?;
        let Some(st) = lstat_at(dir.as_raw_fd(), &leaf) else {
            return match last_error().raw_os_error() {
                Some(libc::ENOENT) | Some(libc::ENOTDIR) => Ok(None),
                _ => Err(AnchoredError::Io),
            };
        };
        if is_symlink(&st) {
            return Err(AnchoredError::Escape);
        }
        Ok(Some(Stat {
            is_dir: (st.st_mode & libc::S_IFMT) == libc::S_IFDIR,
            len: u64::try_from(st.st_size).unwrap_or(0),
        }))
    }

    /// A directory stream read from an anchored descriptor; closed on drop.
    pub(super) struct Dir(std::ptr::NonNull<libc::DIR>);

    impl Iterator for Dir {
        type Item = OsString;

        fn next(&mut self) -> Option<OsString> {
            loop {
                // SAFETY: `self.0` is an open stream owned by this `Dir`.
                let entry = unsafe { libc::readdir(self.0.as_ptr()) };
                if entry.is_null() {
                    return None;
                }
                // SAFETY: a non-null `readdir` result points at a valid entry
                // whose `d_name` is NUL-terminated, until the next call.
                let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) };
                let bytes = name.to_bytes();
                if bytes == b"." || bytes == b".." {
                    continue;
                }
                return Some(OsString::from_vec(bytes.to_vec()));
            }
        }
    }

    impl Drop for Dir {
        fn drop(&mut self) {
            // SAFETY: `self.0` is an open stream owned by this `Dir`, closed
            // exactly once here (which also closes its descriptor).
            unsafe {
                libc::closedir(self.0.as_ptr());
            }
        }
    }

    pub(super) fn list_dir(root: &Path, resolved: &Path) -> Result<Dir, AnchoredError> {
        let components = relative_components(root, resolved)?;
        let root_fd = open_root(root)?;
        let fd = open_beneath(&root_fd, &components, libc::O_RDONLY | libc::O_DIRECTORY, 0)?;
        check_object(&fd)?;
        verify(root, &fd)?;
        let raw = fd.into_raw_fd();
        // SAFETY: `raw` is an open directory descriptor whose ownership passes
        // to the stream on success.
        let stream = unsafe { libc::fdopendir(raw) };
        match std::ptr::NonNull::new(stream) {
            Some(stream) => Ok(Dir(stream)),
            None => {
                // SAFETY: `fdopendir` failed, so `raw` is still ours to close.
                drop(unsafe { OwnedFd::from_raw_fd(raw) });
                Err(AnchoredError::Io)
            }
        }
    }
}

#[cfg(windows)]
mod imp {
    use super::{relative_components, AnchoredError, Stat, WriteMode};
    use std::ffi::{OsStr, OsString};
    use std::fs::{File, OpenOptions};
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::path::{Path, PathBuf};
    use windows_sys::Wdk::Foundation::OBJECT_ATTRIBUTES;
    use windows_sys::Wdk::Storage::FileSystem::{
        NtCreateFile, FILE_CREATE, FILE_DIRECTORY_FILE, FILE_NON_DIRECTORY_FILE, FILE_OPEN,
        FILE_OPEN_IF, FILE_OPEN_REPARSE_POINT, FILE_SYNCHRONOUS_IO_NONALERT,
        NTCREATEFILE_CREATE_DISPOSITION, NTCREATEFILE_CREATE_OPTIONS,
    };
    use windows_sys::Win32::Foundation::{RtlNtStatusToDosError, HANDLE, UNICODE_STRING};
    use windows_sys::Win32::Storage::FileSystem::{
        FileAttributeTagInfo, GetFileInformationByHandleEx, GetFileType, GetFinalPathNameByHandleW,
        FILE_ACCESS_RIGHTS, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_NORMAL,
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_TAG_INFO, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_LIST_DIRECTORY,
        FILE_NAME_NORMALIZED, FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE,
        FILE_TRAVERSE, FILE_TYPE_DISK, FILE_WRITE_DATA, SYNCHRONIZE, VOLUME_NAME_DOS,
    };
    use windows_sys::Win32::System::Kernel::OBJ_CASE_INSENSITIVE;
    use windows_sys::Win32::System::IO::IO_STATUS_BLOCK;

    /// The bit `IsReparseTagNameSurrogate` tests: the reparse point stands in
    /// for another named object (a symlink, junction or mount point), so
    /// opening "through" it would land somewhere else. Other reparse points
    /// (cloud-file placeholders, deduplicated files) are not redirections.
    const NAME_SURROGATE_BIT: u32 = 0x2000_0000;

    /// Access for walking an intermediate directory (and for the root).
    const DIR_ACCESS: FILE_ACCESS_RIGHTS = FILE_LIST_DIRECTORY | FILE_TRAVERSE;

    /// No `FILE_SHARE_DELETE`: while a handle is held, neither it nor (on
    /// NTFS) any ancestor directory can be renamed or replaced.
    const SHARE: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE;

    fn io_error(err: &std::io::Error) -> AnchoredError {
        if err.kind() == std::io::ErrorKind::NotFound {
            AnchoredError::NotFound
        } else {
            AnchoredError::Io
        }
    }

    /// Map a failed `NTSTATUS` the way the Win32 layer would.
    fn nt_error(status: i32) -> AnchoredError {
        // SAFETY: a pure status-code translation with no pointers.
        let code = unsafe { RtlNtStatusToDosError(status) };
        match i32::try_from(code) {
            Ok(code) => io_error(&std::io::Error::from_raw_os_error(code)),
            Err(_) => AnchoredError::Io,
        }
    }

    /// The handle's final, fully resolved path (`\\?\C:\…`, the same form
    /// `std::fs::canonicalize` — and so the canonical root — uses).
    fn final_path(handle: &OwnedHandle) -> Option<PathBuf> {
        let mut buf: Vec<u16> = vec![0; 512];
        loop {
            let cap = u32::try_from(buf.len()).ok()?;
            // SAFETY: the handle is open for the duration of the call and
            // `buf` is a writable buffer of `cap` UTF-16 units.
            let len = unsafe {
                GetFinalPathNameByHandleW(
                    handle.as_raw_handle(),
                    buf.as_mut_ptr(),
                    cap,
                    FILE_NAME_NORMALIZED | VOLUME_NAME_DOS,
                )
            };
            let len = usize::try_from(len).ok()?;
            if len == 0 {
                return None;
            }
            if len < buf.len() {
                buf.truncate(len);
                return Some(OsString::from_wide(&buf).into());
            }
            // Too small: `len` is the size needed, NUL included.
            buf.resize(len + 1, 0);
        }
    }

    /// The object's attributes, refusing a symlink, junction or mount point
    /// (any name-surrogate reparse point): it was opened as itself
    /// (`FILE_OPEN_REPARSE_POINT`) and must not be used as what it points to.
    fn refuse_link(handle: &OwnedHandle) -> Result<u32, AnchoredError> {
        let mut info = FILE_ATTRIBUTE_TAG_INFO {
            FileAttributes: 0,
            ReparseTag: 0,
        };
        let size = u32::try_from(std::mem::size_of::<FILE_ATTRIBUTE_TAG_INFO>())
            .map_err(|_| AnchoredError::Io)?;
        // SAFETY: the handle is open and `info` is a writable buffer of `size`
        // bytes of the type `FileAttributeTagInfo` fills.
        let ok = unsafe {
            GetFileInformationByHandleEx(
                handle.as_raw_handle(),
                FileAttributeTagInfo,
                std::ptr::addr_of_mut!(info).cast(),
                size,
            )
        };
        if ok == 0 {
            return Err(AnchoredError::Io);
        }
        let reparse = info.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0;
        if reparse && info.ReparseTag & NAME_SURROGATE_BIT != 0 {
            return Err(AnchoredError::Escape);
        }
        Ok(info.FileAttributes)
    }

    /// Open the canonical root itself, not following a reparse point at it,
    /// and prove it is still the real directory the scope check resolved.
    fn open_root(root: &Path, access: FILE_ACCESS_RIGHTS) -> Result<OwnedHandle, AnchoredError> {
        let file = OpenOptions::new()
            .access_mode(access | DIR_ACCESS | FILE_READ_ATTRIBUTES | SYNCHRONIZE)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
            .share_mode(SHARE)
            .open(root)
            .map_err(|e| io_error(&e))?;
        let handle = OwnedHandle::from(file);
        // A junction swapped in for the root is opened as itself: refused.
        if refuse_link(&handle)? & FILE_ATTRIBUTE_DIRECTORY == 0 {
            return Err(AnchoredError::Escape);
        }
        // A reparse point swapped into an ancestor *of* the root was followed
        // by this by-name open (nothing is created: it opens an existing
        // directory); the handle then lies elsewhere.
        match final_path(&handle) {
            Some(real) if real == root => Ok(handle),
            Some(_) => Err(AnchoredError::Escape),
            None => Err(AnchoredError::Io),
        }
    }

    /// `NtCreateFile` of the single component `name` relative to the
    /// directory handle `parent`, with `FILE_OPEN_REPARSE_POINT`: a reparse
    /// point at `name` is opened as itself, never followed. Nothing above
    /// `parent` is resolved by name, so nothing outside it is touched.
    fn open_relative(
        parent: &OwnedHandle,
        name: &OsStr,
        access: FILE_ACCESS_RIGHTS,
        disposition: NTCREATEFILE_CREATE_DISPOSITION,
        options: NTCREATEFILE_CREATE_OPTIONS,
    ) -> Result<OwnedHandle, AnchoredError> {
        let wide: Vec<u16> = name.encode_wide().collect();
        let bytes = wide
            .len()
            .checked_mul(2)
            .and_then(|n| u16::try_from(n).ok())
            .ok_or(AnchoredError::Io)?;
        let unicode = UNICODE_STRING {
            Length: bytes,
            MaximumLength: bytes,
            Buffer: wide.as_ptr().cast_mut(),
        };
        let attributes = OBJECT_ATTRIBUTES {
            Length: u32::try_from(std::mem::size_of::<OBJECT_ATTRIBUTES>())
                .map_err(|_| AnchoredError::Io)?,
            RootDirectory: parent.as_raw_handle(),
            ObjectName: &unicode,
            // Win32 name lookups are case-insensitive; match them.
            Attributes: OBJ_CASE_INSENSITIVE.unsigned_abs(),
            SecurityDescriptor: std::ptr::null(),
            SecurityQualityOfService: std::ptr::null(),
        };
        let mut handle: HANDLE = std::ptr::null_mut();
        // SAFETY: `IO_STATUS_BLOCK` is plain old data (a status/pointer union
        // and a length), so a zeroed value is valid; the call fills it.
        let mut io: IO_STATUS_BLOCK = unsafe { std::mem::zeroed() };
        // SAFETY: every pointer is valid for the duration of the call:
        // `attributes` (whose name buffer `wide` outlives it) and the two
        // out-parameters; `parent` is an open directory handle.
        let status = unsafe {
            NtCreateFile(
                &mut handle,
                access | FILE_READ_ATTRIBUTES | SYNCHRONIZE,
                &attributes,
                &mut io,
                std::ptr::null(),
                FILE_ATTRIBUTE_NORMAL,
                SHARE,
                disposition,
                options | FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT,
                std::ptr::null(),
                0,
            )
        };
        if status < 0 {
            return Err(nt_error(status));
        }
        // SAFETY: `handle` was just opened by `NtCreateFile` and nothing else
        // owns it.
        Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
    }

    /// Walk `components` below `root` one directory at a time, refusing any
    /// symlink, junction or mount point — the Windows counterpart of the Unix
    /// `openat(O_NOFOLLOW)` walk.
    fn walk(root: OwnedHandle, components: &[&OsStr]) -> Result<OwnedHandle, AnchoredError> {
        let mut current = root;
        for name in components {
            let next = open_relative(&current, name, DIR_ACCESS, FILE_OPEN, FILE_DIRECTORY_FILE)?;
            refuse_link(&next)?;
            current = next;
        }
        Ok(current)
    }

    /// How a leaf is opened.
    struct Leaf {
        access: FILE_ACCESS_RIGHTS,
        disposition: NTCREATEFILE_CREATE_DISPOSITION,
        options: NTCREATEFILE_CREATE_OPTIONS,
    }

    impl Leaf {
        const fn open(access: FILE_ACCESS_RIGHTS, options: NTCREATEFILE_CREATE_OPTIONS) -> Self {
            Self {
                access,
                disposition: FILE_OPEN,
                options,
            }
        }
    }

    /// Open `resolved` (under `root`) through the handle-relative walk, so
    /// the leaf — even a newly created one — lands in a verified directory
    /// inside the root, then prove the handle is a regular file or directory
    /// on a disk that still lies under `root`.
    fn open_anchored(root: &Path, resolved: &Path, leaf: &Leaf) -> Result<File, AnchoredError> {
        let components = relative_components(root, resolved)?;
        let handle = match components.split_last() {
            None if leaf.disposition != FILE_OPEN => return Err(AnchoredError::Io),
            None => open_root(root, leaf.access)?,
            Some((name, parents)) => {
                let parent = walk(open_root(root, 0)?, parents)?;
                let handle =
                    open_relative(&parent, name, leaf.access, leaf.disposition, leaf.options)?;
                refuse_link(&handle)?;
                handle
            }
        };
        // Only regular files and directories on a disk are served: never a
        // device, pipe or console handle (#7679).
        // SAFETY: the handle is open for the duration of the call.
        if unsafe { GetFileType(handle.as_raw_handle()) } != FILE_TYPE_DISK {
            return Err(AnchoredError::Special);
        }
        // Defence in depth: the walk never left the root, so the handle's
        // final path must lie under it.
        match final_path(&handle) {
            Some(real) if super::within(root, &real) => Ok(File::from(handle)),
            Some(_) => Err(AnchoredError::Escape),
            None => Err(AnchoredError::Io),
        }
    }

    pub(super) fn open_read(root: &Path, resolved: &Path) -> Result<File, AnchoredError> {
        open_anchored(root, resolved, &Leaf::open(FILE_GENERIC_READ, 0))
    }

    pub(super) fn open_write(
        root: &Path,
        resolved: &Path,
        mode: WriteMode,
    ) -> Result<File, AnchoredError> {
        // Not `FILE_OVERWRITE_IF`: truncation waits until the handle is
        // verified, so a swapped-in object is never truncated through.
        let (access, disposition) = match mode {
            WriteMode::Truncate => (FILE_GENERIC_WRITE, FILE_OPEN_IF),
            // Append-only access (as `std` uses): every write lands at the end.
            WriteMode::Append => (FILE_GENERIC_WRITE & !FILE_WRITE_DATA, FILE_OPEN_IF),
            WriteMode::CreateNew => (FILE_GENERIC_WRITE, FILE_CREATE),
        };
        let leaf = Leaf {
            access,
            disposition,
            options: FILE_NON_DIRECTORY_FILE,
        };
        let file = open_anchored(root, resolved, &leaf)?;
        if mode == WriteMode::Truncate {
            file.set_len(0).map_err(|_| AnchoredError::Io)?;
        }
        Ok(file)
    }

    pub(super) fn stat(root: &Path, resolved: &Path) -> Result<Option<Stat>, AnchoredError> {
        // Attributes only, so a file the user cannot read still stats.
        match open_anchored(root, resolved, &Leaf::open(FILE_READ_ATTRIBUTES, 0)) {
            Ok(file) => {
                let meta = file.metadata().map_err(|_| AnchoredError::Io)?;
                Ok(Some(Stat {
                    is_dir: meta.is_dir(),
                    len: meta.len(),
                }))
            }
            Err(AnchoredError::NotFound) => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// A directory listing read while the verified directory handle is held.
    pub(super) struct Dir {
        /// Pins the directory (no `FILE_SHARE_DELETE`) for the listing.
        _handle: File,
        entries: std::fs::ReadDir,
    }

    impl Iterator for Dir {
        type Item = OsString;

        fn next(&mut self) -> Option<OsString> {
            self.entries
                .by_ref()
                .flatten()
                .next()
                .map(|e| e.file_name())
        }
    }

    pub(super) fn list_dir(root: &Path, resolved: &Path) -> Result<Dir, AnchoredError> {
        let leaf = Leaf::open(DIR_ACCESS, FILE_DIRECTORY_FILE);
        let handle = open_anchored(root, resolved, &leaf)?;
        // The held handle stops the directory (and its ancestors) from being
        // renamed or replaced, so this by-name read sees the verified object.
        let entries = std::fs::read_dir(resolved).map_err(|e| io_error(&e))?;
        Ok(Dir {
            _handle: handle,
            entries,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugin::manifest::PluginPermission;
    use crate::plugin::security::{PermissionSet, ScopedPath};
    use std::io::{Read, Write};

    /// The scope check for `path` under a filesystem grant on `root` — run
    /// separately from the open, as the bridge does, so a test can mutate the
    /// tree in between.
    fn check(root: &Path, path: &Path) -> ScopedPath {
        let roots = vec![root.to_str().unwrap().to_owned()];
        PermissionSet::from_parts([PluginPermission::Filesystem], &roots)
            .check_path_anchored(path, crate::plugin::FilesystemAccess::Write)
            .expect("in scope at check time")
    }

    fn read_all(mut file: File) -> Vec<u8> {
        let mut buf = Vec::new();
        file.read_to_end(&mut buf).unwrap();
        buf
    }

    #[test]
    fn relative_components_strip_the_root() {
        let root = Path::new("/r/root");
        assert_eq!(
            relative_components(root, Path::new("/r/root/a/b")),
            Ok(vec![std::ffi::OsStr::new("a"), std::ffi::OsStr::new("b")])
        );
        assert_eq!(relative_components(root, root), Ok(vec![]));
        assert_eq!(
            relative_components(root, Path::new("/r/other")),
            Err(AnchoredError::Escape)
        );
    }

    /// A scratch tree: `<tmp>/root/sub/data.txt` in scope and
    /// `<tmp>/outside/{secret.txt,dir/}` out of it.
    struct Tree {
        _tmp: tempfile::TempDir,
        root: std::path::PathBuf,
        /// The swap tests point a symlink (Unix) or junction (Windows) here.
        outside: std::path::PathBuf,
    }

    fn tree() -> Tree {
        let tmp = tempfile::TempDir::new().unwrap();
        let root = tmp.path().join("root");
        let outside = tmp.path().join("outside");
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::create_dir_all(outside.join("dir")).unwrap();
        std::fs::write(root.join("sub/data.txt"), b"in scope").unwrap();
        std::fs::write(outside.join("secret.txt"), b"top secret").unwrap();
        std::fs::write(outside.join("dir/hidden.txt"), b"hidden").unwrap();
        Tree {
            _tmp: tmp,
            root,
            outside,
        }
    }

    #[test]
    fn in_scope_operations_work() {
        let t = tree();
        let data = t.root.join("sub/data.txt");

        let s = check(&t.root, &data);
        assert_eq!(
            read_all(open_read(&s.root, &s.resolved).unwrap()),
            b"in scope"
        );

        let s = check(&t.root, &data);
        open_write(&s.root, &s.resolved, WriteMode::Truncate)
            .unwrap()
            .write_all(b"new")
            .unwrap();
        open_write(&s.root, &s.resolved, WriteMode::Append)
            .unwrap()
            .write_all(b"+more")
            .unwrap();
        assert_eq!(std::fs::read(&data).unwrap(), b"new+more");

        assert_eq!(
            stat(&s.root, &s.resolved).unwrap(),
            Some(Stat {
                is_dir: false,
                len: 8
            })
        );
        let sub = check(&t.root, &t.root.join("sub"));
        assert!(stat(&sub.root, &sub.resolved).unwrap().unwrap().is_dir);
        let root = check(&t.root, &t.root);
        assert!(stat(&root.root, &root.resolved).unwrap().unwrap().is_dir);

        let missing = check(&t.root, &t.root.join("sub/missing"));
        assert_eq!(stat(&missing.root, &missing.resolved).unwrap(), None);
        let missing_parent = check(&t.root, &t.root.join("nope/missing"));
        assert_eq!(
            stat(&missing_parent.root, &missing_parent.resolved).unwrap(),
            None
        );

        let names: Vec<OsString> = list_dir(&root.root, &root.resolved).unwrap().collect();
        assert_eq!(names, vec![OsString::from("sub")]);
        let names: Vec<OsString> = list_dir(&sub.root, &sub.resolved).unwrap().collect();
        assert_eq!(names, vec![OsString::from("data.txt")]);
    }

    #[test]
    fn new_files_are_created_inside_scope() {
        let t = tree();
        let fresh = t.root.join("sub/fresh.txt");
        let s = check(&t.root, &fresh);
        open_write(&s.root, &s.resolved, WriteMode::CreateNew)
            .unwrap()
            .write_all(b"created")
            .unwrap();
        assert_eq!(std::fs::read(&fresh).unwrap(), b"created");
        // Create-new on an existing file is an I/O error, not an escape.
        assert_eq!(
            open_write(&s.root, &s.resolved, WriteMode::CreateNew).err(),
            Some(AnchoredError::Io)
        );
        // Truncate/append create a missing file too.
        for (name, mode) in [("t.txt", WriteMode::Truncate), ("a.txt", WriteMode::Append)] {
            let s = check(&t.root, &t.root.join(name));
            open_write(&s.root, &s.resolved, mode).unwrap();
            assert!(t.root.join(name).is_file());
        }
        // A missing parent directory is not created.
        let deep = check(&t.root, &t.root.join("no/such/dir.txt"));
        assert_eq!(
            open_write(&deep.root, &deep.resolved, WriteMode::Truncate).err(),
            Some(AnchoredError::NotFound)
        );
    }

    /// Replace `path` (inside the root) with a symlink to `target`.
    #[cfg(unix)]
    fn swap_for_symlink(path: &Path, target: &Path) {
        if path.is_dir() {
            std::fs::rename(path, path.with_extension("moved")).unwrap();
        } else if path.exists() {
            std::fs::remove_file(path).unwrap();
        }
        std::os::unix::fs::symlink(target, path).unwrap();
    }

    /// The race #4391 closes: a directory component inside the root is swapped
    /// for a symlink to outside **after** the scope check approved the path.
    /// Every operation must refuse it rather than follow it out of scope.
    #[cfg(unix)]
    #[test]
    fn a_directory_swapped_for_a_symlink_after_the_check_is_refused() {
        let t = tree();
        let sub = t.root.join("sub");
        // All checks happen while `sub` is still a real directory ...
        let read = check(&t.root, &sub.join("secret.txt"));
        let _ = std::fs::write(sub.join("secret.txt"), b"decoy");
        let write = check(&t.root, &sub.join("secret.txt"));
        let create = check(&t.root, &sub.join("planted.txt"));
        let stat_child = check(&t.root, &sub.join("secret.txt"));
        let list = check(&t.root, &sub);
        let list_nested = check(&t.root, &sub);

        // ... then `sub` becomes a symlink to the out-of-scope directory.
        swap_for_symlink(&sub, &t.outside);

        assert_eq!(
            open_read(&read.root, &read.resolved).err(),
            Some(AnchoredError::Escape)
        );
        assert_eq!(
            imp::open_read_walk_only(&read.root, &read.resolved).err(),
            Some(AnchoredError::Escape)
        );
        for mode in [WriteMode::Truncate, WriteMode::Append, WriteMode::CreateNew] {
            assert_eq!(
                open_write(&write.root, &write.resolved, mode).err(),
                Some(AnchoredError::Escape)
            );
        }
        assert_eq!(
            open_write(&create.root, &create.resolved, WriteMode::CreateNew).err(),
            Some(AnchoredError::Escape)
        );
        assert_eq!(
            stat(&stat_child.root, &stat_child.resolved),
            Err(AnchoredError::Escape)
        );
        assert_eq!(
            list_dir(&list.root, &list.resolved).err(),
            Some(AnchoredError::Escape)
        );
        assert_eq!(
            list_dir(&list_nested.root, &list_nested.resolved).err(),
            Some(AnchoredError::Escape)
        );

        // Nothing outside the root was read, truncated or created.
        assert_eq!(
            std::fs::read(t.outside.join("secret.txt")).unwrap(),
            b"top secret"
        );
        assert!(!t.outside.join("planted.txt").exists());
    }

    /// The leaf itself swapped for a symlink to an out-of-scope file after the
    /// check: it is refused, and the target is neither read nor truncated.
    #[cfg(unix)]
    #[test]
    fn a_file_swapped_for_a_symlink_after_the_check_is_refused() {
        let t = tree();
        let data = t.root.join("sub/data.txt");
        let s = check(&t.root, &data);

        swap_for_symlink(&data, &t.outside.join("secret.txt"));

        assert_eq!(
            open_read(&s.root, &s.resolved).err(),
            Some(AnchoredError::Escape)
        );
        assert_eq!(
            imp::open_read_walk_only(&s.root, &s.resolved).err(),
            Some(AnchoredError::Escape)
        );
        for mode in [WriteMode::Truncate, WriteMode::Append, WriteMode::CreateNew] {
            assert!(open_write(&s.root, &s.resolved, mode).is_err());
        }
        assert_eq!(stat(&s.root, &s.resolved), Err(AnchoredError::Escape));
        assert_eq!(
            std::fs::read(t.outside.join("secret.txt")).unwrap(),
            b"top secret"
        );
    }

    /// A dangling symlink planted at a not-yet-existing write target after the
    /// check is not followed to create a file outside the root.
    #[cfg(unix)]
    #[test]
    fn a_planted_dangling_symlink_is_not_followed_on_create() {
        let t = tree();
        let target = t.root.join("sub/new.txt");
        let s = check(&t.root, &target);

        std::os::unix::fs::symlink(t.outside.join("created.txt"), &target).unwrap();

        for mode in [WriteMode::Truncate, WriteMode::Append, WriteMode::CreateNew] {
            assert!(open_write(&s.root, &s.resolved, mode).is_err());
        }
        assert!(!t.outside.join("created.txt").exists());
    }

    /// The declared root itself swapped for a symlink after the check.
    #[cfg(unix)]
    #[test]
    fn a_root_swapped_for_a_symlink_after_the_check_is_refused() {
        let t = tree();
        let s = check(&t.root, &t.root.join("sub/data.txt"));
        let listing = check(&t.root, &t.root);

        swap_for_symlink(&t.root, &t.outside);

        assert_eq!(
            open_read(&s.root, &s.resolved).err(),
            Some(AnchoredError::Escape)
        );
        assert_eq!(
            list_dir(&listing.root, &listing.resolved).err(),
            Some(AnchoredError::Escape)
        );
    }

    /// Make `link` a junction to the directory `target`. Junctions, unlike
    /// symlinks, need no privilege, so a sandboxed plugin (or any process)
    /// can plant one.
    #[cfg(windows)]
    fn junction(link: &Path, target: &Path) {
        let status = std::process::Command::new("cmd")
            .arg("/C")
            .arg("mklink")
            .arg("/J")
            .arg(link)
            .arg(target)
            .stdout(std::process::Stdio::null())
            .status()
            .expect("run mklink");
        assert!(status.success(), "mklink /J {link:?} {target:?} failed");
    }

    /// Replace the directory `path` (inside the root) with a junction to
    /// `target`.
    #[cfg(windows)]
    fn swap_for_junction(path: &Path, target: &Path) {
        std::fs::rename(path, path.with_extension("moved")).unwrap();
        junction(path, target);
    }

    /// The names in `dir`, sorted, so a test can prove nothing was created.
    #[cfg(windows)]
    fn names_in(dir: &Path) -> Vec<OsString> {
        let mut names: Vec<OsString> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        names.sort();
        names
    }

    /// #7684: an ancestor directory swapped for a junction to outside the root
    /// after the check. Every operation is refused, and — the point of the
    /// handle-relative walk — no file is created outside the root before the
    /// refusal.
    #[cfg(windows)]
    #[test]
    fn a_directory_swapped_for_a_junction_after_the_check_is_refused() {
        let t = tree();
        let sub = t.root.join("sub");
        let existing = check(&t.root, &sub.join("secret.txt"));
        let planted: Vec<(WriteMode, ScopedPath)> = [
            (WriteMode::Truncate, "t.txt"),
            (WriteMode::Append, "a.txt"),
            (WriteMode::CreateNew, "c.txt"),
        ]
        .into_iter()
        .map(|(mode, name)| (mode, check(&t.root, &sub.join(name))))
        .collect();
        let list = check(&t.root, &sub);
        let before = names_in(&t.outside);

        swap_for_junction(&sub, &t.outside);

        assert_eq!(
            open_read(&existing.root, &existing.resolved).err(),
            Some(AnchoredError::Escape)
        );
        for mode in [WriteMode::Truncate, WriteMode::Append, WriteMode::CreateNew] {
            assert_eq!(
                open_write(&existing.root, &existing.resolved, mode).err(),
                Some(AnchoredError::Escape)
            );
        }
        for (mode, s) in &planted {
            assert_eq!(
                open_write(&s.root, &s.resolved, *mode).err(),
                Some(AnchoredError::Escape)
            );
        }
        assert_eq!(
            stat(&existing.root, &existing.resolved),
            Err(AnchoredError::Escape)
        );
        assert_eq!(
            list_dir(&list.root, &list.resolved).err(),
            Some(AnchoredError::Escape)
        );

        // Nothing outside the root was read, truncated or created.
        assert_eq!(
            std::fs::read(t.outside.join("secret.txt")).unwrap(),
            b"top secret"
        );
        assert_eq!(names_in(&t.outside), before);
    }

    /// A junction at the leaf — swapped in for a directory, or planted at a
    /// not-yet-existing write target — is opened as itself and refused.
    #[cfg(windows)]
    #[test]
    fn a_leaf_junction_is_refused() {
        let t = tree();
        let sub = t.root.join("sub");
        let leaf = check(&t.root, &sub);
        let target = check(&t.root, &t.root.join("new"));
        let before = names_in(&t.outside.join("dir"));

        swap_for_junction(&sub, &t.outside);
        junction(&t.root.join("new"), &t.outside.join("dir"));

        assert_eq!(
            open_read(&leaf.root, &leaf.resolved).err(),
            Some(AnchoredError::Escape)
        );
        assert_eq!(stat(&leaf.root, &leaf.resolved), Err(AnchoredError::Escape));
        assert_eq!(
            list_dir(&leaf.root, &leaf.resolved).err(),
            Some(AnchoredError::Escape)
        );
        for mode in [WriteMode::Truncate, WriteMode::Append, WriteMode::CreateNew] {
            assert!(open_write(&target.root, &target.resolved, mode).is_err());
        }
        assert_eq!(names_in(&t.outside.join("dir")), before);
    }

    /// The declared root itself swapped for a junction after the check.
    #[cfg(windows)]
    #[test]
    fn a_root_swapped_for_a_junction_after_the_check_is_refused() {
        let t = tree();
        let s = check(&t.root, &t.root.join("sub/data.txt"));
        let create = check(&t.root, &t.root.join("planted.txt"));
        let listing = check(&t.root, &t.root);
        let before = names_in(&t.outside);

        swap_for_junction(&t.root, &t.outside);

        assert_eq!(
            open_read(&s.root, &s.resolved).err(),
            Some(AnchoredError::Escape)
        );
        assert_eq!(
            open_write(&create.root, &create.resolved, WriteMode::CreateNew).err(),
            Some(AnchoredError::Escape)
        );
        assert_eq!(
            list_dir(&listing.root, &listing.resolved).err(),
            Some(AnchoredError::Escape)
        );
        assert_eq!(names_in(&t.outside), before);
    }
}
