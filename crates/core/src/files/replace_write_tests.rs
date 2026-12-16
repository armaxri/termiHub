//! Tests for the whole-file save that replaces a file in one step (#7725).
//!
//! The editor, "New file" and the VS Code flow save a whole file at once. An
//! interrupted save must leave the old file, never a truncated one.

use std::io::Write;

use super::*;
#[cfg(unix)]
use crate::files::{FileBrowser, LocalFileBrowser};

fn dir() -> tempfile::TempDir {
    tempfile::tempdir().expect("tempdir")
}

/// The partials left in `dir`.
fn partials(dir: &Path) -> Vec<String> {
    std::fs::read_dir(dir)
        .expect("read_dir")
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with(crate::files::partial::PARTIAL_SUFFIX))
        .collect()
}

/// A save that breaks off halfway (a lost connection, a full disk, a crash of
/// the writer) leaves the old file byte for byte, and no partial.
#[test]
fn an_interrupted_save_leaves_the_old_file_intact() {
    let dir = dir();
    let dest = dir.path().join("sshd_config");
    std::fs::write(&dest, b"PermitRootLogin no\nPort 22\n").unwrap();

    let result = write_replacing_with(&dest, |file| {
        file.write_all(b"PermitRoot")?;
        Err(std::io::Error::other("connection lost"))
    });

    assert!(result.is_err(), "{result:?}");
    assert_eq!(
        std::fs::read(&dest).unwrap(),
        b"PermitRootLogin no\nPort 22\n"
    );
    assert!(
        partials(dir.path()).is_empty(),
        "{:?}",
        partials(dir.path())
    );
}

/// An interrupted save of a file that was not there creates nothing.
#[test]
fn an_interrupted_save_of_a_new_file_leaves_nothing() {
    let dir = dir();
    let dest = dir.path().join("new.conf");

    let result = write_replacing_with(&dest, |file| {
        file.write_all(b"half")?;
        Err(std::io::Error::other("disk full"))
    });

    assert!(result.is_err());
    assert!(!dest.exists());
    assert!(partials(dir.path()).is_empty());
}

#[test]
fn a_save_replaces_the_contents_in_one_step() {
    let dir = dir();
    let dest = dir.path().join("a.txt");
    std::fs::write(&dest, b"the old and much longer contents").unwrap();

    let outcome = write_replacing_sync(&dest, b"new").unwrap();

    assert_eq!(outcome, WriteOutcome::Replaced);
    assert_eq!(std::fs::read(&dest).unwrap(), b"new");
    assert!(partials(dir.path()).is_empty());
}

#[test]
fn a_save_creates_a_missing_file() {
    let dir = dir();
    let dest = dir.path().join("new.txt");

    assert_eq!(
        write_replacing_sync(&dest, b"hello").unwrap(),
        WriteOutcome::Replaced
    );
    assert_eq!(std::fs::read(&dest).unwrap(), b"hello");
    assert!(partials(dir.path()).is_empty());
}

#[tokio::test]
async fn the_async_save_writes_the_file() {
    let dir = dir();
    let dest = dir.path().join("a.txt");
    std::fs::write(&dest, b"old").unwrap();

    let outcome = write_replacing(dest.clone(), b"new".to_vec())
        .await
        .unwrap();

    assert_eq!(outcome, WriteOutcome::Replaced);
    assert_eq!(std::fs::read(&dest).unwrap(), b"new");
}

/// A save into a missing folder fails, as an in-place write did.
#[test]
fn a_save_into_a_missing_folder_fails() {
    let dir = dir();
    let dest = dir.path().join("nope").join("a.txt");

    assert!(write_replacing_sync(&dest, b"x").is_err());
}

#[cfg(unix)]
mod unix {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    use super::*;

    fn mode(path: &Path) -> u32 {
        std::fs::metadata(path).unwrap().permissions().mode() & 0o7777
    }

    fn chmod(path: &Path, mode: u32) {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    }

    fn inode(path: &Path) -> u64 {
        std::fs::metadata(path).unwrap().ino()
    }

    #[test]
    fn a_save_keeps_the_mode_of_the_file_it_replaces() {
        for wanted in [0o640, 0o755, 0o600] {
            let dir = dir();
            let dest = dir.path().join("script.sh");
            std::fs::write(&dest, b"old").unwrap();
            chmod(&dest, wanted);
            let before = inode(&dest);

            write_replacing_sync(&dest, b"#!/bin/sh\necho new\n").unwrap();

            assert_eq!(mode(&dest), wanted, "mode {wanted:o}");
            assert_ne!(inode(&dest), before, "the file was replaced, not rewritten");
        }
    }

    #[test]
    fn a_save_keeps_the_owner_of_the_file_it_replaces() {
        let dir = dir();
        let dest = dir.path().join("a.txt");
        std::fs::write(&dest, b"old").unwrap();
        let before = std::fs::metadata(&dest).unwrap();

        write_replacing_sync(&dest, b"new").unwrap();

        let after = std::fs::metadata(&dest).unwrap();
        assert_eq!((after.uid(), after.gid()), (before.uid(), before.gid()));
    }

    /// A rename would split the file from its other names: written in place,
    /// so every name sees the new contents.
    #[test]
    fn a_file_with_another_hard_link_is_written_in_place() {
        let dir = dir();
        let dest = dir.path().join("a.txt");
        let other = dir.path().join("b.txt");
        std::fs::write(&dest, b"old").unwrap();
        std::fs::hard_link(&dest, &other).unwrap();

        let outcome = write_replacing_sync(&dest, b"new").unwrap();

        assert_eq!(outcome, WriteOutcome::InPlace);
        assert_eq!(std::fs::read(&other).unwrap(), b"new");
        assert!(partials(dir.path()).is_empty());
    }

    /// A rename would replace the link, not the file it points at: written
    /// through the link, which stays a link.
    #[test]
    fn a_symlink_is_written_through_and_stays_a_link() {
        let dir = dir();
        let target = dir.path().join("target.conf");
        let link = dir.path().join("link.conf");
        std::fs::write(&target, b"old").unwrap();
        std::os::unix::fs::symlink(&target, &link).unwrap();

        let outcome = write_replacing_sync(&link, b"new").unwrap();

        assert_eq!(outcome, WriteOutcome::InPlace);
        assert!(link.is_symlink());
        assert_eq!(std::fs::read(&target).unwrap(), b"new");
    }

    /// A rename would get around the write protection an in-place write
    /// respects: the save fails, and the file is untouched.
    #[test]
    fn a_read_only_file_is_not_replaced() {
        let dir = dir();
        let dest = dir.path().join("a.txt");
        std::fs::write(&dest, b"old").unwrap();
        chmod(&dest, 0o444);
        if std::fs::OpenOptions::new().write(true).open(&dest).is_ok() {
            return; // running as root: nothing is read-only
        }

        assert!(write_replacing_sync(&dest, b"new").is_err());
        assert_eq!(std::fs::read(&dest).unwrap(), b"old");
        assert!(partials(dir.path()).is_empty());
    }

    /// A folder that refuses the partial still takes the save, in place.
    #[test]
    fn an_unwritable_folder_is_written_in_place() {
        let dir = dir();
        let folder = dir.path().join("locked");
        std::fs::create_dir(&folder).unwrap();
        let dest = folder.join("a.txt");
        std::fs::write(&dest, b"old").unwrap();
        chmod(&folder, 0o555);
        let root = std::fs::write(folder.join("probe"), b"").is_ok();

        let outcome = write_replacing_sync(&dest, b"new");

        chmod(&folder, 0o755);
        if root {
            return; // running as root: every folder is writable
        }
        assert_eq!(outcome.unwrap(), WriteOutcome::InPlace);
        assert_eq!(std::fs::read(&dest).unwrap(), b"new");
    }

    /// The editor's save on the local file browser (and an agent's, which
    /// runs the same browser on its host) replaces the file in one step and
    /// keeps its mode.
    #[tokio::test]
    async fn the_local_browser_save_replaces_the_file_and_keeps_its_mode() {
        let dir = dir();
        let dest = dir.path().join("nginx.conf");
        std::fs::write(&dest, b"old").unwrap();
        chmod(&dest, 0o640);
        let before = inode(&dest);

        LocalFileBrowser::new()
            .write_file(dest.to_str().unwrap(), b"new")
            .await
            .unwrap();

        assert_eq!(std::fs::read(&dest).unwrap(), b"new");
        assert_eq!(mode(&dest), 0o640);
        assert_ne!(inode(&dest), before);
        assert!(partials(dir.path()).is_empty());
    }
}
