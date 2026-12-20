//! Who owns a file: its numeric user and group ids and, where the system can
//! name them, the user and group names (#8318).
//!
//! The local listing (the desktop and an agent) fills [`FileOwner`] on Unix
//! from the entry's metadata and the host's user and group databases. SFTP
//! carries only the numeric ids, so its entries have no names. The
//! "Change owner" dialog shows the current owner from it, and the desktop
//! resolves a typed user or group name to its id with [`user_id`] and
//! [`group_id`] before it changes the owner.
//!
//! The lookups use the reentrant `getpw*_r` / `getgr*_r` calls of the C
//! library already linked through `libc`: a crate such as `uzers` would add a
//! dependency to every build of this crate (the RDP sidecar included) for
//! four calls.

use serde::{Deserialize, Serialize};

/// The owner of a file or directory: numeric ids and, when known, names.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct FileOwner {
    /// The owning user's numeric id, when the backend reports it.
    pub uid: Option<u32>,
    /// The owning group's numeric id, when the backend reports it.
    pub gid: Option<u32>,
    /// The owning user's name, when the system could resolve `uid` to one.
    pub user: Option<String>,
    /// The owning group's name, when the system could resolve `gid` to one.
    pub group: Option<String>,
}

/// Resolves ids to names for one listing, asking the system once per id.
#[derive(Debug, Default)]
pub struct OwnerNames {
    users: std::collections::HashMap<u32, Option<String>>,
    groups: std::collections::HashMap<u32, Option<String>>,
}

impl OwnerNames {
    /// The owner of an entry with these ids, names resolved where possible.
    pub fn owner(&mut self, uid: u32, gid: u32) -> FileOwner {
        let user = self
            .users
            .entry(uid)
            .or_insert_with(|| user_name(uid))
            .clone();
        let group = self
            .groups
            .entry(gid)
            .or_insert_with(|| group_name(gid))
            .clone();
        FileOwner {
            uid: Some(uid),
            gid: Some(gid),
            user,
            group,
        }
    }

    /// The owner of a local entry, from its metadata. `None` off Unix, where
    /// files have no numeric owner.
    #[cfg(unix)]
    pub fn of_metadata(&mut self, metadata: &std::fs::Metadata) -> Option<FileOwner> {
        use std::os::unix::fs::MetadataExt;
        Some(self.owner(metadata.uid(), metadata.gid()))
    }

    /// The owner of a local entry, from its metadata. `None` off Unix, where
    /// files have no numeric owner.
    #[cfg(not(unix))]
    pub fn of_metadata(&mut self, _metadata: &std::fs::Metadata) -> Option<FileOwner> {
        None
    }
}

#[cfg(unix)]
mod sys {
    use std::ffi::{CStr, CString};

    /// The first buffer size tried; grown on `ERANGE`.
    const START: usize = 1024;
    /// The largest buffer tried before giving up.
    const LIMIT: usize = 1 << 20;

    /// Run a reentrant `get*_r` lookup with a buffer that grows on `ERANGE`.
    /// `call` makes the call with the buffer, reads what it needs from the
    /// record while the buffer is alive, and returns the C error code.
    fn with_buffer(mut call: impl FnMut(&mut [libc::c_char]) -> libc::c_int) {
        let mut size = START;
        loop {
            let mut buf = vec![0 as libc::c_char; size];
            match call(&mut buf) {
                libc::ERANGE if size < LIMIT => size *= 2,
                _ => return,
            }
        }
    }

    /// A C string's text, `None` when it is null or not valid UTF-8.
    ///
    /// # Safety
    /// `ptr` must be null or point at a live NUL-terminated string.
    unsafe fn text(ptr: *const libc::c_char) -> Option<String> {
        if ptr.is_null() {
            return None;
        }
        // SAFETY: the caller guarantees a live NUL-terminated string.
        unsafe { CStr::from_ptr(ptr) }
            .to_str()
            .ok()
            .map(str::to_owned)
    }

    pub fn user_name(uid: u32) -> Option<String> {
        let mut name = None;
        with_buffer(|buf| {
            // SAFETY: an all-zero `passwd` is a valid out-parameter; the call
            // fills it with pointers into `buf`, read here while `buf` lives.
            let mut pwd: libc::passwd = unsafe { std::mem::zeroed() };
            let mut out: *mut libc::passwd = std::ptr::null_mut();
            let rc =
                unsafe { libc::getpwuid_r(uid, &mut pwd, buf.as_mut_ptr(), buf.len(), &mut out) };
            if rc == 0 && !out.is_null() {
                // SAFETY: `pw_name` points into the live `buf`.
                name = unsafe { text(pwd.pw_name) };
            }
            rc
        });
        name
    }

    pub fn group_name(gid: u32) -> Option<String> {
        let mut name = None;
        with_buffer(|buf| {
            // SAFETY: as in `user_name`, for `getgrgid_r` and `group`.
            let mut grp: libc::group = unsafe { std::mem::zeroed() };
            let mut out: *mut libc::group = std::ptr::null_mut();
            let rc =
                unsafe { libc::getgrgid_r(gid, &mut grp, buf.as_mut_ptr(), buf.len(), &mut out) };
            if rc == 0 && !out.is_null() {
                // SAFETY: `gr_name` points into the live `buf`.
                name = unsafe { text(grp.gr_name) };
            }
            rc
        });
        name
    }

    pub fn user_id(name: &str) -> Option<u32> {
        let c_name = CString::new(name).ok()?;
        let mut id = None;
        with_buffer(|buf| {
            // SAFETY: as in `user_name`, for `getpwnam_r`.
            let mut pwd: libc::passwd = unsafe { std::mem::zeroed() };
            let mut out: *mut libc::passwd = std::ptr::null_mut();
            let rc = unsafe {
                libc::getpwnam_r(
                    c_name.as_ptr(),
                    &mut pwd,
                    buf.as_mut_ptr(),
                    buf.len(),
                    &mut out,
                )
            };
            if rc == 0 && !out.is_null() {
                id = Some(pwd.pw_uid);
            }
            rc
        });
        id
    }

    pub fn group_id(name: &str) -> Option<u32> {
        let c_name = CString::new(name).ok()?;
        let mut id = None;
        with_buffer(|buf| {
            // SAFETY: as in `user_name`, for `getgrnam_r`.
            let mut grp: libc::group = unsafe { std::mem::zeroed() };
            let mut out: *mut libc::group = std::ptr::null_mut();
            let rc = unsafe {
                libc::getgrnam_r(
                    c_name.as_ptr(),
                    &mut grp,
                    buf.as_mut_ptr(),
                    buf.len(),
                    &mut out,
                )
            };
            if rc == 0 && !out.is_null() {
                id = Some(grp.gr_gid);
            }
            rc
        });
        id
    }
}

/// The name of the user with id `uid` on this host, when it has one.
#[cfg(unix)]
pub fn user_name(uid: u32) -> Option<String> {
    sys::user_name(uid)
}

/// The name of the group with id `gid` on this host, when it has one.
#[cfg(unix)]
pub fn group_name(gid: u32) -> Option<String> {
    sys::group_name(gid)
}

/// The id of the user called `name` on this host, when there is one.
#[cfg(unix)]
pub fn user_id(name: &str) -> Option<u32> {
    sys::user_id(name)
}

/// The id of the group called `name` on this host, when there is one.
#[cfg(unix)]
pub fn group_id(name: &str) -> Option<u32> {
    sys::group_id(name)
}

/// No user database off Unix: always `None`.
#[cfg(not(unix))]
pub fn user_name(_uid: u32) -> Option<String> {
    None
}

/// No group database off Unix: always `None`.
#[cfg(not(unix))]
pub fn group_name(_gid: u32) -> Option<String> {
    None
}

/// No user database off Unix: always `None`.
#[cfg(not(unix))]
pub fn user_id(_name: &str) -> Option<u32> {
    None
}

/// No group database off Unix: always `None`.
#[cfg(not(unix))]
pub fn group_id(_name: &str) -> Option<u32> {
    None
}

#[cfg(test)]
#[path = "owner_tests.rs"]
mod tests;
