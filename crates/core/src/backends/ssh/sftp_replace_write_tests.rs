//! The editor's whole-file save over SFTP (#7725) never truncates the file it
//! replaces: it writes a partial beside it and moves that over the file with
//! `posix-rename@openssh.com`. Where that is not possible it writes in place.

use std::sync::{Arc, Mutex};

use crate::backends::ssh::locking_sftp_test_server::{browser, Disk, SharedDisk};
use crate::files::FileBrowser;

const REMOTE: &str = "/etc/nginx/nginx.conf";
const OLD: &[u8] = b"server { listen 80; }\n";

/// A server holding [`OLD`] at [`REMOTE`] and offering posix-rename, changed
/// by `setup`.
fn disk(setup: impl FnOnce(&mut Disk)) -> SharedDisk {
    let mut disk = Disk::default();
    disk.posix_rename = true;
    disk.files.insert(REMOTE.to_string(), OLD.to_vec());
    setup(&mut disk);
    Arc::new(Mutex::new(disk))
}

fn file(disk: &SharedDisk, path: &str) -> Option<Vec<u8>> {
    disk.lock().expect("disk").files.get(path).cloned()
}

fn partials(disk: &SharedDisk) -> Vec<String> {
    disk.lock()
        .expect("disk")
        .files
        .keys()
        .filter(|p| p.ends_with(".termihub-part"))
        .cloned()
        .collect()
}

fn renames(disk: &SharedDisk) -> usize {
    disk.lock().expect("disk").renames.len()
}

/// A write the server fails halfway (a dropped connection, a full disk)
/// leaves the old file byte for byte, and no partial.
#[tokio::test]
async fn an_interrupted_save_leaves_the_old_file_intact() {
    let disk = disk(|d| d.failing_writes = 1);

    let result = browser(&disk).await.write_file(REMOTE, b"server {}").await;

    assert!(result.is_err(), "{result:?}");
    assert_eq!(file(&disk, REMOTE).as_deref(), Some(OLD));
    assert!(partials(&disk).is_empty(), "{:?}", partials(&disk));
    assert_eq!(renames(&disk), 0);
}

#[tokio::test]
async fn a_save_replaces_the_file_in_one_step_and_keeps_its_mode() {
    let disk = disk(|d| {
        d.modes.insert(REMOTE.to_string(), 0o640);
    });

    browser(&disk)
        .await
        .write_file(REMOTE, b"server { listen 443; }\n")
        .await
        .expect("save");

    assert_eq!(
        file(&disk, REMOTE).as_deref(),
        Some(&b"server { listen 443; }\n"[..])
    );
    assert_eq!(renames(&disk), 1);
    assert_eq!(
        disk.lock().expect("disk").modes.get(REMOTE).copied(),
        Some(0o640)
    );
    assert!(partials(&disk).is_empty());
}

#[tokio::test]
async fn a_save_creates_a_missing_file() {
    let disk = disk(|_| {});
    let path = "/etc/nginx/new.conf";

    browser(&disk)
        .await
        .write_file(path, b"hello")
        .await
        .expect("save");

    assert_eq!(file(&disk, path).as_deref(), Some(&b"hello"[..]));
    assert!(partials(&disk).is_empty());
}

/// Without `posix-rename` a rename cannot replace the file: written in place.
#[tokio::test]
async fn a_server_without_posix_rename_is_written_in_place() {
    let disk = disk(|d| d.posix_rename = false);

    browser(&disk)
        .await
        .write_file(REMOTE, b"new")
        .await
        .expect("save");

    assert_eq!(file(&disk, REMOTE).as_deref(), Some(&b"new"[..]));
    assert_eq!(renames(&disk), 0);
    assert!(partials(&disk).is_empty());
}

/// A rename would replace the link, not the file it points at.
#[tokio::test]
async fn a_symlink_is_written_in_place() {
    let disk = disk(|d| {
        d.symlinks.insert(REMOTE.to_string());
    });

    browser(&disk)
        .await
        .write_file(REMOTE, b"new")
        .await
        .expect("save");

    assert_eq!(renames(&disk), 0);
    assert!(disk.lock().expect("disk").symlinks.contains(REMOTE));
    assert_eq!(file(&disk, REMOTE).as_deref(), Some(&b"new"[..]));
}

/// A rename would split the file from its other names.
#[tokio::test]
async fn a_hard_linked_file_is_written_in_place() {
    let disk = disk(|d| {
        d.links.insert(REMOTE.to_string(), 2);
    });

    browser(&disk)
        .await
        .write_file(REMOTE, b"new")
        .await
        .expect("save");

    assert_eq!(renames(&disk), 0);
    assert_eq!(file(&disk, REMOTE).as_deref(), Some(&b"new"[..]));
}
