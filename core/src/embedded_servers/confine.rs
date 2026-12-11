//! One rule for every embedded file server: **never leave the shared folder**
//! (#7315, audit SEC-04).
//!
//! The user shares one folder. Whatever a request names, the file that is read
//! or written must lie inside that folder *after* every symbolic link on the
//! way has been followed:
//!
//! - a link that points **outside** the shared folder is refused, whether it is
//!   the requested file itself or a folder on the way to it;
//! - a link that stays **inside** the shared folder works like the file or
//!   folder it points at.
//!
//! The FTP server gets this from its storage backend (`unftp-sbe-fs`); the HTTP
//! and TFTP servers get it from the checks here, which resolve the path through
//! the filesystem and compare it with the resolved root. A purely lexical
//! check (`..` removed) is not enough: it never sees a link.
//!
//! The check and the open that follows are two steps, so someone who can
//! already write into the shared folder could swap a link in between them. The
//! TFTP server narrows that on Unix by opening the resolved file with
//! `O_NOFOLLOW`; its uploads never open the destination at all (they create a
//! new temporary file and rename it into place).

use std::io;
use std::path::{Path, PathBuf};

/// Where a requested path really is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Resolved {
    /// It exists, at this real path inside the shared folder.
    Inside(PathBuf),
    /// Nothing is there (or a link on the way points at nothing).
    Missing,
    /// It exists, but outside the shared folder.
    Outside,
}

/// The shared folder's real path.
pub(super) async fn real_root(root: &Path) -> io::Result<PathBuf> {
    tokio::fs::canonicalize(root).await
}

/// Follow every link in `candidate` and say whether it ends inside `root`.
///
/// An I/O error other than "not found" (a link loop, a folder that may not be
/// searched) is returned as is: the caller refuses the request.
pub(super) async fn resolve_existing(root: &Path, candidate: &Path) -> io::Result<Resolved> {
    let root = real_root(root).await?;
    match tokio::fs::canonicalize(candidate).await {
        Ok(real) if real.starts_with(&root) => Ok(Resolved::Inside(real)),
        Ok(_) => Ok(Resolved::Outside),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Resolved::Missing),
        Err(e) => Err(e),
    }
}

/// Where a file written under the name `candidate` must be created.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum WriteTarget {
    /// The real path of the file to create or replace, inside the shared
    /// folder. Its parent folder exists.
    Inside(PathBuf),
    /// The folder the file would go into does not exist.
    MissingParent,
    /// The file, or the folder it would go into, is outside the shared folder
    /// (or is a link whose target cannot be checked).
    Outside,
}

/// Resolve the destination of a write to `candidate` (a path that is lexically
/// under `root`).
///
/// The parent folder must really be inside `root`. A destination that is a
/// link is followed: the write replaces the file it points at when that is
/// inside `root`, and is refused otherwise (including a link that points at
/// nothing, whose target cannot be checked).
pub(super) async fn resolve_for_write(root: &Path, candidate: &Path) -> io::Result<WriteTarget> {
    let root = real_root(root).await?;
    let (Some(parent), Some(name)) = (candidate.parent(), candidate.file_name()) else {
        return Ok(WriteTarget::Outside);
    };
    let parent = match tokio::fs::canonicalize(parent).await {
        Ok(real) if real.starts_with(&root) => real,
        Ok(_) => return Ok(WriteTarget::Outside),
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(WriteTarget::MissingParent),
        Err(e) => return Err(e),
    };
    let dest = parent.join(name);
    let is_link = tokio::fs::symlink_metadata(&dest)
        .await
        .is_ok_and(|meta| meta.file_type().is_symlink());
    if !is_link {
        return Ok(WriteTarget::Inside(dest));
    }
    match tokio::fs::canonicalize(&dest).await {
        Ok(real) if real.starts_with(&root) => Ok(WriteTarget::Inside(real)),
        _ => Ok(WriteTarget::Outside),
    }
}

/// Open the resolved file `path` for reading without following a link in its
/// last component: the path was resolved a moment ago, so a link there now was
/// swapped in after the check.
pub(super) async fn open_resolved(path: &Path) -> io::Result<tokio::fs::File> {
    let mut options = tokio::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    options.custom_flags(libc::O_NOFOLLOW);
    options.open(path).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_plain_file_resolves_inside_and_a_missing_one_is_missing() {
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::write(dir.path().join("a.txt"), b"x").expect("write");
        let root = real_root(dir.path()).await.expect("root");

        let found = resolve_existing(dir.path(), &dir.path().join("a.txt")).await;
        assert_eq!(
            found.expect("resolve"),
            Resolved::Inside(root.join("a.txt"))
        );
        let missing = resolve_existing(dir.path(), &dir.path().join("nope.txt")).await;
        assert_eq!(missing.expect("resolve"), Resolved::Missing);
    }

    #[tokio::test]
    async fn a_new_file_in_the_root_is_a_write_target_and_a_missing_folder_is_not() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = real_root(dir.path()).await.expect("root");

        let target = resolve_for_write(dir.path(), &dir.path().join("new.bin")).await;
        assert_eq!(
            target.expect("resolve"),
            WriteTarget::Inside(root.join("new.bin"))
        );
        let nested = resolve_for_write(dir.path(), &dir.path().join("no/new.bin")).await;
        assert_eq!(nested.expect("resolve"), WriteTarget::MissingParent);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn links_are_followed_and_judged_by_where_they_end() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path().join("shared");
        let outside = dir.path().join("outside");
        std::fs::create_dir_all(&root).expect("root");
        std::fs::create_dir_all(&outside).expect("outside");
        std::fs::write(outside.join("secret"), b"s").expect("secret");
        std::fs::write(root.join("real"), b"r").expect("real");
        symlink(outside.join("secret"), root.join("leak")).expect("leak");
        symlink(&outside, root.join("away")).expect("away");
        symlink(root.join("real"), root.join("alias")).expect("alias");
        symlink(outside.join("gone"), root.join("dangling")).expect("dangling");
        let real = real_root(&root).await.expect("root");

        for name in ["leak", "away", "away/secret"] {
            let got = resolve_existing(&root, &root.join(name)).await.expect(name);
            assert_eq!(got, Resolved::Outside, "{name}");
        }
        let alias = resolve_existing(&root, &root.join("alias")).await;
        assert_eq!(alias.expect("alias"), Resolved::Inside(real.join("real")));
        let dangling = resolve_existing(&root, &root.join("dangling")).await;
        assert_eq!(dangling.expect("dangling"), Resolved::Missing);

        for name in ["leak", "away/secret", "away/new", "dangling"] {
            let got = resolve_for_write(&root, &root.join(name))
                .await
                .expect(name);
            assert_eq!(got, WriteTarget::Outside, "{name}");
        }
        let alias = resolve_for_write(&root, &root.join("alias")).await;
        assert_eq!(
            alias.expect("alias"),
            WriteTarget::Inside(real.join("real"))
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn open_resolved_refuses_a_link_swapped_in_for_the_file() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::write(dir.path().join("real"), b"r").expect("real");
        symlink(dir.path().join("real"), dir.path().join("link")).expect("link");

        assert!(open_resolved(&dir.path().join("real")).await.is_ok());
        assert!(open_resolved(&dir.path().join("link")).await.is_err());
    }
}
