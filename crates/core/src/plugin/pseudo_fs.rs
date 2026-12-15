//! Pseudo-filesystems a plugin's filesystem scope may never reach (#7679).
//!
//! The capability bridge opens files for a plugin in the host process, which
//! the OS sandbox does not confine. On a pseudo-filesystem such an open
//! reaches the host itself: `/proc/self/mem` is its memory (decrypted
//! credentials included), `/proc/self/environ` its environment, and macOS
//! `/dev/fd/N` duplicates its descriptor `N`. These folders are refused as
//! declared roots, by name and by filesystem type, and an opened handle on
//! such a filesystem is refused as well.

use std::path::{Component, Path};

/// The reason a declared root on a pseudo-filesystem is refused.
pub(crate) const PSEUDO_FS_REASON: &str =
    "lies on a system pseudo-filesystem (`/proc`, `/sys` or `/dev`) that exposes termiHub's own process";

/// Top-level POSIX folders that hold pseudo-filesystems: process state
/// (`/proc`), kernel objects (`/sys`) and devices and descriptors (`/dev`).
/// Compared case-insensitively, since macOS folders are.
const PSEUDO_TOP_LEVEL: &[&str] = &["proc", "sys", "dev"];

/// Whether `segment`, the first folder below `/` of a POSIX path, names a
/// pseudo-filesystem.
pub(crate) fn is_pseudo_top_level(segment: &str) -> bool {
    PSEUDO_TOP_LEVEL
        .iter()
        .any(|name| name.eq_ignore_ascii_case(segment))
}

/// Whether the absolute `path` names a pseudo-filesystem or a Windows device
/// namespace, judged from its text, or (where it exists) lies on a
/// pseudo-filesystem by type.
///
/// Pass the canonical path as well as the lexical one: a symlink to `/proc`
/// is only caught in its resolved form.
pub(crate) fn path_is_pseudo(path: &Path) -> bool {
    let mut components = path.components();
    let textual = match components.next() {
        Some(Component::RootDir) => matches!(
            components.next(),
            Some(Component::Normal(name)) if name.to_str().is_some_and(is_pseudo_top_level)
        ),
        Some(Component::Prefix(prefix)) => is_device_prefix(prefix.kind()),
        _ => false,
    };
    textual || imp::path_on_pseudo_fs(path)
}

/// Whether a Windows path prefix reaches a device namespace (`\\.\…`) or a
/// raw object-manager path (`\\?\GLOBALROOT\…`) instead of a drive or share.
fn is_device_prefix(prefix: std::path::Prefix<'_>) -> bool {
    use std::path::Prefix;
    matches!(prefix, Prefix::DeviceNS(_) | Prefix::Verbatim(_))
}

/// Whether the object open on `fd` lies on a pseudo-filesystem by type.
#[cfg(unix)]
pub(crate) fn fd_on_pseudo_fs(fd: std::os::fd::BorrowedFd<'_>) -> bool {
    imp::fd_on_pseudo_fs(fd)
}

#[cfg(target_os = "linux")]
mod imp {
    use std::os::fd::{AsRawFd, BorrowedFd};
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;

    /// `statfs` magic numbers (`linux/magic.h`) of pseudo-filesystems that
    /// expose processes, kernel objects or devices. `/dev` itself is a
    /// `devtmpfs` (the tmpfs magic), so it is refused by name only; device
    /// nodes on it are refused at open by their file type.
    const PSEUDO_MAGICS: &[u64] = &[
        0x9fa0,      // PROC_SUPER_MAGIC
        0x6265_6572, // SYSFS_MAGIC
        0x1cd1,      // DEVPTS_SUPER_MAGIC
        0x6462_6720, // DEBUGFS_MAGIC
        0x7472_6163, // TRACEFS_MAGIC
        0x7363_6673, // SECURITYFS_MAGIC
        0x0027_e0eb, // CGROUP_SUPER_MAGIC
        0x6367_7270, // CGROUP2_SUPER_MAGIC
        0xcafe_4a11, // BPF_FS_MAGIC
        0xde5e_81e4, // EFIVARFS_MAGIC
        0x6265_6570, // CONFIGFS_MAGIC
    ];

    fn is_pseudo(st: &libc::statfs) -> bool {
        // `f_type` is signed on some targets; the magics fit in 32 bits.
        #[allow(clippy::cast_sign_loss, clippy::unnecessary_cast)]
        let magic = (st.f_type as u64) & 0xffff_ffff;
        PSEUDO_MAGICS.contains(&magic)
    }

    pub(super) fn path_on_pseudo_fs(path: &Path) -> bool {
        let Ok(c) = std::ffi::CString::new(path.as_os_str().as_bytes()) else {
            return false;
        };
        // SAFETY: `statfs` is plain old data; `statfs()` fully initializes it
        // on success.
        let mut st: libc::statfs = unsafe { std::mem::zeroed() };
        // SAFETY: `c` is NUL-terminated and `st` a valid out-pointer.
        let rc = unsafe { libc::statfs(c.as_ptr(), &mut st) };
        rc == 0 && is_pseudo(&st)
    }

    pub(super) fn fd_on_pseudo_fs(fd: BorrowedFd<'_>) -> bool {
        // SAFETY: as in `path_on_pseudo_fs`.
        let mut st: libc::statfs = unsafe { std::mem::zeroed() };
        // SAFETY: `fd` is an open descriptor and `st` a valid out-pointer.
        let rc = unsafe { libc::fstatfs(fd.as_raw_fd(), &mut st) };
        rc == 0 && is_pseudo(&st)
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use std::ffi::CStr;
    use std::os::fd::{AsRawFd, BorrowedFd};
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;

    /// Filesystem type names of `/dev` (`devfs`) and its descriptor folder
    /// `/dev/fd` (`fdesc`).
    const PSEUDO_TYPES: &[&[u8]] = &[b"devfs", b"fdesc"];

    fn is_pseudo(st: &libc::statfs) -> bool {
        // SAFETY: the kernel NUL-terminates `f_fstypename` within its length.
        let name = unsafe { CStr::from_ptr(st.f_fstypename.as_ptr()) };
        PSEUDO_TYPES.contains(&name.to_bytes())
    }

    pub(super) fn path_on_pseudo_fs(path: &Path) -> bool {
        let Ok(c) = std::ffi::CString::new(path.as_os_str().as_bytes()) else {
            return false;
        };
        // SAFETY: `statfs` is plain old data; `statfs()` fully initializes it
        // on success.
        let mut st: libc::statfs = unsafe { std::mem::zeroed() };
        // SAFETY: `c` is NUL-terminated and `st` a valid out-pointer.
        let rc = unsafe { libc::statfs(c.as_ptr(), &mut st) };
        rc == 0 && is_pseudo(&st)
    }

    pub(super) fn fd_on_pseudo_fs(fd: BorrowedFd<'_>) -> bool {
        // SAFETY: as in `path_on_pseudo_fs`.
        let mut st: libc::statfs = unsafe { std::mem::zeroed() };
        // SAFETY: `fd` is an open descriptor and `st` a valid out-pointer.
        let rc = unsafe { libc::fstatfs(fd.as_raw_fd(), &mut st) };
        rc == 0 && is_pseudo(&st)
    }
}

/// No filesystem-type lookup here: the textual check and, at open, the file
/// type check carry the guarantee (Windows device paths are refused by
/// prefix, and its opens by `GetFileType`).
#[cfg(not(any(target_os = "linux", target_os = "macos")))]
mod imp {
    use std::path::Path;

    pub(super) fn path_on_pseudo_fs(_path: &Path) -> bool {
        false
    }

    #[cfg(unix)]
    pub(super) fn fd_on_pseudo_fs(_fd: std::os::fd::BorrowedFd<'_>) -> bool {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn top_level_names_are_matched_case_insensitively() {
        for name in ["proc", "sys", "dev", "PROC", "Dev"] {
            assert!(is_pseudo_top_level(name), "{name}");
        }
        for name in ["devices", "process", "system", "", "d"] {
            assert!(!is_pseudo_top_level(name), "{name}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn unix_paths_are_judged_by_their_first_folder() {
        assert!(path_is_pseudo(Path::new("/dev/null")));
        assert!(path_is_pseudo(Path::new("/proc/self/mem")));
        assert!(!path_is_pseudo(Path::new("/var/dev/proc")));
        assert!(!path_is_pseudo(Path::new("/")));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_devfs_is_recognised_by_type() {
        assert!(imp::path_on_pseudo_fs(Path::new("/dev")));
        assert!(!imp::path_on_pseudo_fs(Path::new("/usr")));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_procfs_is_recognised_by_type() {
        assert!(imp::path_on_pseudo_fs(Path::new("/proc/self")));
        assert!(!imp::path_on_pseudo_fs(Path::new("/usr")));
    }

    #[cfg(windows)]
    #[test]
    fn windows_device_namespaces_are_refused() {
        assert!(path_is_pseudo(Path::new(r"\\.\PhysicalDrive0")));
        assert!(path_is_pseudo(Path::new(
            r"\\?\GLOBALROOT\Device\HarddiskVolume1\x"
        )));
        assert!(!path_is_pseudo(Path::new(r"\\?\C:\data")));
        assert!(!path_is_pseudo(Path::new(r"\\?\UNC\srv\share\x")));
        assert!(!path_is_pseudo(Path::new(r"C:\dev")));
    }
}
