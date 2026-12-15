//! Deleting a symbolic link over SFTP removes the link itself, never what it
//! points at (#7729): a link to a folder, and a dangling link, are deleted
//! like a file, and the folder they name keeps its contents.

use std::sync::Mutex;

use super::*;
use crate::backends::ssh::locking_sftp_test_server::{browser, Disk, SharedDisk};

const TARGET: &str = "/srv/target";
const INSIDE: &str = "/srv/target/keep.txt";
const LINK: &str = "/srv/link";

/// A server with the folder [`TARGET`] holding [`INSIDE`], and [`LINK`]
/// pointing at `link_to`.
fn disk(link_to: &str) -> SharedDisk {
    let mut disk = Disk::default();
    disk.folders.insert("/srv".to_string());
    disk.folders.insert(TARGET.to_string());
    disk.files.insert(INSIDE.to_string(), b"kept".to_vec());
    disk.link_targets
        .insert(LINK.to_string(), link_to.to_string());
    Arc::new(Mutex::new(disk))
}

#[tokio::test]
async fn deleting_a_link_to_a_folder_removes_only_the_link() {
    let disk = disk(TARGET);
    let browser = browser(&disk).await;

    browser.delete(LINK).await.expect("the link is deleted");

    let disk = disk.lock().expect("disk");
    assert!(!disk.link_targets.contains_key(LINK), "the link is gone");
    assert!(disk.folders.contains(TARGET), "the target folder stays");
    assert_eq!(
        disk.files.get(INSIDE).map(Vec::as_slice),
        Some(&b"kept"[..]),
        "the target's contents stay"
    );
}

#[tokio::test]
async fn deleting_a_dangling_link_removes_the_link() {
    let disk = disk("/srv/missing");
    let browser = browser(&disk).await;

    browser.delete(LINK).await.expect("the link is deleted");

    assert!(!disk.lock().expect("disk").link_targets.contains_key(LINK));
}

#[tokio::test]
async fn deleting_an_empty_folder_still_removes_it() {
    let disk = disk(TARGET);
    disk.lock()
        .expect("disk")
        .folders
        .insert("/srv/empty".to_string());
    let browser = browser(&disk).await;

    browser
        .delete("/srv/empty")
        .await
        .expect("the folder is deleted");

    assert!(!disk.lock().expect("disk").folders.contains("/srv/empty"));
}
