//! Async file browsing capability trait for connection types.
//!
//! `FileBrowser` is the single file-capability interface returned by
//! [`ConnectionType::file_browser()`](crate::connection::ConnectionType::file_browser)
//! and implemented by every backend (local, WSL, FTP, Docker, SFTP, and the
//! desktop remote proxy). It is also the agent's file backend — the former,
//! near-duplicate `FileBackend` trait was retired in favour of it (#2104).

use std::any::Any;

use crate::errors::FileError;
use crate::files::listing::PagedListing;
use crate::files::paste_guard::PathCanonicalizer;
use crate::files::shared_fs::{FilesystemHint, FilesystemId};
use crate::files::{FileAttributeOps, FileEntry, RangedFileAccess};

/// Async file browsing capability exposed by connection types.
///
/// Connection types that support file browsing return
/// `Some(&dyn FileBrowser)` from
/// [`ConnectionType::file_browser()`](crate::connection::ConnectionType::file_browser).
///
/// The bound is `Send` (not `Send + Sync`): implementations are moved into a
/// single owning task (e.g. boxed as `Box<dyn FileBrowser>` in the agent
/// dispatch, or held behind an `Arc` per SFTP session) and never shared by
/// reference across threads, so `Send` alone keeps the async command futures
/// `Send` without forcing every backend to be `Sync`. `delete` takes no
/// `is_directory` flag — it self-detects a directory via `stat`.
#[async_trait::async_trait]
pub trait FileBrowser: Send {
    /// List directory contents at the given path.
    async fn list_dir(&self, path: &str) -> Result<Vec<FileEntry>, FileError>;

    /// Read a file's contents, returning raw bytes.
    async fn read_file(&self, path: &str) -> Result<Vec<u8>, FileError>;

    /// Write raw bytes to a file, creating or overwriting it.
    async fn write_file(&self, path: &str, data: &[u8]) -> Result<(), FileError>;

    /// Delete a file or directory at the given path.
    async fn delete(&self, path: &str) -> Result<(), FileError>;

    /// Rename or move a file or directory.
    async fn rename(&self, from: &str, to: &str) -> Result<(), FileError>;

    /// Get metadata for a single file or directory.
    async fn stat(&self, path: &str) -> Result<FileEntry, FileError>;

    /// Create a directory (and any missing parent directories) at the given path.
    async fn mkdir(&self, path: &str) -> Result<(), FileError>;

    /// Change the permission bits (chmod) of a file or directory.
    ///
    /// `mode` carries the low 12 bits of a Unix mode — the nine `rwxrwxrwx`
    /// permission bits plus the setuid/setgid/sticky bits (e.g. `0o755`). Any
    /// higher bits (the file-type bits) are ignored by implementations.
    ///
    /// Backends that can change permissions implement it — the SFTP browser (an
    /// SFTP `setstat`) and the local filesystem on Unix (`std::fs::set_permissions`).
    /// A backend that cannot (FTP, Docker, WSL, or a non-Unix local filesystem)
    /// returns [`FileError::NotSupported`] so the caller fails cleanly rather than
    /// silently. It is a required method (not a defaulted one) because
    /// `#[async_trait]` would otherwise add a `Self: Sync` bound that the
    /// `Send`-only `dyn FileBrowser` cannot satisfy.
    async fn set_permissions(&self, path: &str, mode: u32) -> Result<(), FileError>;

    /// Change the owner (`uid`) and/or group (`gid`) of a file or directory (chown).
    ///
    /// `uid`/`gid` are optional so a caller can change just one — `None` leaves
    /// that side unchanged (the `chown(2)` "-1 means keep" semantics). A call with
    /// both `None` is a no-op that still succeeds.
    ///
    /// Backends that can change ownership implement it — the SFTP browser (an SFTP
    /// `setstat` carrying the uid/gid attribute pair, filling the unspecified side
    /// from a prior `stat` since the SFTP wire attribute sets both together) and
    /// the local filesystem on Unix (`libc::chown`). A backend that cannot (FTP,
    /// Docker, WSL, or a non-Unix local filesystem) returns
    /// [`FileError::NotSupported`] so the caller fails cleanly rather than
    /// silently, exactly as [`set_permissions`](Self::set_permissions) does. It is
    /// a required method (not defaulted) for the same reason `set_permissions` is:
    /// `#[async_trait]` would otherwise add a `Self: Sync` bound the `Send`-only
    /// `dyn FileBrowser` cannot satisfy.
    async fn set_owner(
        &self,
        path: &str,
        uid: Option<u32>,
        gid: Option<u32>,
    ) -> Result<(), FileError>;

    /// Create a symbolic link at `link_path` pointing at `target`.
    ///
    /// `target` is stored verbatim (it may be relative or dangling — the link is
    /// created regardless, mirroring `ln -s`). The existing `list_dir`/`stat`
    /// surface already *reads* links (`is_symlink`/`symlink_target`); this is the
    /// write side.
    ///
    /// Backends that can create links implement it — the SFTP browser (an SFTP
    /// `symlink`) and the local filesystem on Unix (`std::os::unix::fs::symlink`).
    /// A backend that cannot (FTP, Docker, WSL, or a non-Unix local filesystem —
    /// Windows local symlink creation needs elevated privileges and a target-kind
    /// choice this portable op does not carry) returns [`FileError::NotSupported`],
    /// as [`set_permissions`](Self::set_permissions) does. Required (not defaulted)
    /// for the same `Send`-only reason.
    async fn create_symlink(&self, target: &str, link_path: &str) -> Result<(), FileError>;

    /// Copy a file or directory tree from `src` to `dest` **within this backend**.
    ///
    /// This is a same-backend copy only — both paths live on the connection this
    /// browser serves. Cross-backend / remote↔remote copy is a separate transport
    /// concern handled by the transfer subsystem, not this method.
    /// Directories are copied recursively; the entry kind is self-detected via
    /// `stat`, so callers pass no `is_directory` flag (matching `delete`).
    ///
    /// The local filesystem copies natively (recursive, preserving nested
    /// symlinks); the SFTP browser streams the bytes server-side over its own
    /// channel. A backend with no copy primitive (FTP, Docker, WSL) returns
    /// [`FileError::NotSupported`], as [`set_permissions`](Self::set_permissions)
    /// does. Required (not defaulted) for the same `Send`-only reason.
    async fn copy(&self, src: &str, dest: &str) -> Result<(), FileError>;

    /// Optional downcast hook to the concrete browser type behind this
    /// `&dyn FileBrowser`.
    ///
    /// The shared capability surface is deliberately uniform, but a
    /// session-scoped caller that holds only a `&dyn FileBrowser` sometimes needs
    /// the backend-specific advanced operations that cannot live on this trait —
    /// for SSH, the SFTP advanced ops (`realpath` / `check_writable` /
    /// privilege-elevated write) and the owned transfer handle exposed by
    /// `SftpFileBrowser`. Backends that
    /// offer such capabilities override this to return `Some(self)`, letting the
    /// caller `downcast_ref` to the concrete type; the default returns `None`, so
    /// no other backend is affected (#2312).
    fn as_any(&self) -> Option<&dyn Any> {
        None
    }

    /// Offset-addressed reads and writes on this backend, when it supports
    /// them (#3587).
    ///
    /// The chunked, resumable transfer of an agent-hosted session moves a file
    /// one bounded slice at a time through this capability (see
    /// [`RangedFileAccess`]). The default returns `None`: such a backend keeps
    /// whole-file [`read_file`](Self::read_file) / [`write_file`](Self::write_file)
    /// only, and its agent-hosted sessions stay on the byte-based path.
    fn ranged(&self) -> Option<&dyn RangedFileAccess> {
        None
    }

    /// Page-at-a-time folder listings on this backend, when it reads a folder
    /// in pages itself (#7736).
    ///
    /// [`listing::list_page`](crate::files::listing::list_page) pages through
    /// it; the default `None` pages a backend from its whole
    /// [`list_dir`](Self::list_dir) instead. A backend whose `list_dir` is
    /// refused over the listing bound (SFTP, a peer that answers in one
    /// reply) must offer it, or a large folder cannot be listed at all.
    fn paged_listing(&self) -> Option<&dyn PagedListing> {
        None
    }

    /// Which of [`set_permissions`](Self::set_permissions),
    /// [`set_owner`](Self::set_owner) and [`create_symlink`](Self::create_symlink)
    /// this browser actually performs rather than answering
    /// [`FileError::NotSupported`] (#4353).
    ///
    /// The default is [`FileAttributeOps::NONE`]; a backend that implements
    /// them (SFTP, the Unix local filesystem, and the desktop proxies that
    /// forward to such a backend on an agent) overrides it. The file-browser
    /// UI shows its permission, owner and symlink actions only for what this
    /// reports.
    fn attribute_ops(&self) -> FileAttributeOps {
        FileAttributeOps::NONE
    }

    /// How this backend resolves a path to its real spelling, when it can
    /// (#5333): the local filesystem's `canonicalize`, FTP's `CWD` + `PWD`, an
    /// agent's `connection.files.realpath`.
    ///
    /// The same-session paste guard
    /// ([`paste_guard::ensure_paste_allowed`](crate::files::paste_guard::ensure_paste_allowed))
    /// resolves both paths through it, so a symlink alias cannot slip past
    /// the guard. The default is `None`: the guard compares lexically. SFTP
    /// and Docker resolve through their own downcast
    /// ([`PathResolver::of_browser`](crate::files::paste_guard::PathResolver::of_browser)).
    fn path_canonicalizer(&self) -> Option<&dyn PathCanonicalizer> {
        None
    }

    /// The filesystem this browser reaches, when the backend can tell
    /// (#5355): the desktop's own disk, an SSH or FTP server as one login
    /// sees it, a container, or one of these on an agent.
    ///
    /// A paste between two **different** sessions with the same id is a
    /// paste within one filesystem, so it runs the same-file guard of
    /// [`paste_guard`](crate::files::paste_guard). The default is `None`:
    /// such a browser is never taken for another session's filesystem.
    fn filesystem_id(&self) -> Option<FilesystemId> {
        None
    }

    /// A weaker sign that this browser **may** reach another session's
    /// filesystem (#5430): the same SSH server under any login, a loopback
    /// server under another name, one saved agent definition. A
    /// cross-session paste between browsers with equal hints is refused only
    /// when the source shows the same entry through both
    /// ([`shared_fs::same_entry`](crate::files::shared_fs::same_entry)). The
    /// default is `None`.
    fn filesystem_hint(&self) -> Option<FilesystemHint> {
        None
    }

    /// Whether this browser holds a name as bytes and takes a raw address for
    /// it ([`crate::files::raw_path`]), so a name that is not valid UTF-8 can
    /// be written here by its bytes, also from another session (#7946). The
    /// default asks the filesystem
    /// ([`FilesystemId::keeps_raw_names`](crate::files::shared_fs::FilesystemId::keeps_raw_names));
    /// a browser that cannot tell its filesystem keeps none.
    fn keeps_raw_names(&self) -> bool {
        self.filesystem_id().is_some_and(|fs| fs.keeps_raw_names())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Verify FileBrowser is object-safe and Send.
    fn _assert_object_safe(_: &dyn FileBrowser) {}
    fn _assert_send<T: Send>() {}

    #[test]
    fn file_browser_is_send() {
        _assert_send::<Box<dyn FileBrowser>>();
    }
}
