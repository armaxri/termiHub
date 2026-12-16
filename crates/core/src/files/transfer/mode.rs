//! The permission bits of a file a transfer creates (#7727).
//!
//! A new file carries its source's `rwx` bits ([`carried_mode`]), as OpenSSH
//! `sftp` does: a `0600` secret stays `0600` and a `0755` script keeps its
//! execute bits. Setuid, setgid and sticky are never carried. While its bytes
//! arrive, the file is owner-only ([`PRIVATE_MODE`]), so a half-written
//! secret is never readable by anyone else; the source's bits are applied
//! once every byte has arrived, before the final rename. A file that
//! replaces an existing one takes that file's bits instead, as before.
//!
//! Where the source's bits are unknown (a Windows source, an end that does
//! not report them, FTP), nothing changes: the file gets the defaults.
//!
//! Applying the bits is best-effort, like the rest of the metadata: a
//! refused `chmod` is logged and never fails a finished transfer.
#![cfg_attr(
    not(any(feature = "ssh", feature = "docker", feature = "local-transfer")),
    allow(dead_code, reason = "an FTP transfer keeps the default bits")
)]

use std::path::Path;

/// The bits a new file carries from a source with `mode`: `rwx` only.
pub(crate) const fn carried_mode(mode: u32) -> u32 {
    mode & 0o777
}

/// The bits of a file a transfer creates while its bytes arrive.
pub(crate) const PRIVATE_MODE: u32 = 0o600;

/// The carried bits of the local file `path`, or `None` where the OS has no
/// `rwx` bits (Windows) or the file cannot be read.
#[cfg(unix)]
pub(super) async fn local_mode(path: &str) -> Option<u32> {
    use std::os::unix::fs::PermissionsExt;
    let meta = tokio::fs::metadata(path).await.ok()?;
    meta.is_file()
        .then(|| carried_mode(meta.permissions().mode()))
}

/// The carried bits of the local file `path`: Windows has none to carry.
#[cfg(not(unix))]
pub(super) async fn local_mode(path: &str) -> Option<u32> {
    let _ = path;
    None
}

/// Give the local file `path` the bits `mode`.
#[cfg(unix)]
pub(super) async fn set_local_mode(path: &Path, mode: u32) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    tokio::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).await
}

/// Windows has no `rwx` bits to set.
#[cfg(not(unix))]
pub(super) async fn set_local_mode(path: &Path, mode: u32) -> std::io::Result<()> {
    let _ = (path, mode);
    Ok(())
}

/// Make the local file `path` owner-only before any byte is written to it:
/// it is created that way when missing (never truncated when there), and an
/// existing one is narrowed.
#[cfg(unix)]
pub(super) async fn make_local_private(path: &Path) -> std::io::Result<()> {
    let file = tokio::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .mode(PRIVATE_MODE)
        .open(path)
        .await?;
    drop(file);
    set_local_mode(path, PRIVATE_MODE).await
}

/// Windows has no `rwx` bits: nothing to narrow.
#[cfg(not(unix))]
pub(super) async fn make_local_private(path: &Path) -> std::io::Result<()> {
    let _ = path;
    Ok(())
}

/// Log a refused step of [`carried_mode`] handling: never fatal.
pub(super) fn refused(step: &str, path: &str, e: impl std::fmt::Display) {
    tracing::debug!(path, error = %e, "could not {step} (best-effort)");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_rwx_bits_are_carried() {
        assert_eq!(carried_mode(0o100_600), 0o600);
        assert_eq!(carried_mode(0o4755), 0o755);
        assert_eq!(carried_mode(0o1777), 0o777);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_private_file_is_created_owner_only_and_keeps_its_bytes() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().expect("tempdir");
        let fresh = dir.path().join("fresh");
        make_local_private(&fresh).await.expect("create");
        let mode = std::fs::metadata(&fresh)
            .expect("meta")
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, PRIVATE_MODE);

        let kept = dir.path().join("kept");
        std::fs::write(&kept, b"resumed").expect("write");
        std::fs::set_permissions(&kept, std::fs::Permissions::from_mode(0o644)).expect("chmod");
        make_local_private(&kept).await.expect("narrow");
        let mode = std::fs::metadata(&kept).expect("meta").permissions().mode();
        assert_eq!(mode & 0o777, PRIVATE_MODE);
        assert_eq!(std::fs::read(&kept).expect("read"), b"resumed");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn the_local_mode_is_the_rwx_bits_of_a_file() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().expect("tempdir");
        let file = dir.path().join("run.sh");
        std::fs::write(&file, b"#!/bin/sh\n").expect("write");
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o4755)).expect("chmod");
        assert_eq!(local_mode(&file.to_string_lossy()).await, Some(0o755));
        assert_eq!(local_mode(&dir.path().to_string_lossy()).await, None);
        assert_eq!(local_mode("/no/such/file").await, None);
    }
}
