//! The conflict question's replace preview over SFTP (#9214) says when an
//! "Upload and replace" would write the destination in place, and changes
//! nothing on the server while it finds out.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use crate::backends::ssh::locking_sftp_test_server::{browser, Disk, SharedDisk};
use crate::files::ReplacePreview;

const REMOTE: &str = "/srv/report.pdf";

/// A server holding a file at [`REMOTE`], changed by `setup`.
fn disk(setup: impl FnOnce(&mut Disk)) -> SharedDisk {
    let mut disk = Disk::default();
    disk.posix_rename = true;
    disk.files
        .insert(REMOTE.to_string(), b"the original".to_vec());
    setup(&mut disk);
    Arc::new(Mutex::new(disk))
}

/// Every file on the server with its bytes, and the writes and renames it
/// served: what a preview must leave exactly as it was.
fn snapshot(disk: &SharedDisk) -> (BTreeMap<String, Vec<u8>>, usize, usize) {
    let disk = disk.lock().expect("disk");
    (
        disk.files
            .iter()
            .map(|(p, b)| (p.clone(), b.clone()))
            .collect(),
        disk.writes,
        disk.renames.len(),
    )
}

async fn preview(disk: &SharedDisk) -> ReplacePreview {
    let before = snapshot(disk);
    let preview = browser(disk).await.preview_replace(REMOTE).await;
    assert_eq!(snapshot(disk), before, "the preview changed the server");
    preview
}

#[tokio::test]
async fn a_server_without_posix_rename_replaces_in_place() {
    let disk = disk(|d| d.posix_rename = false);
    assert_eq!(preview(&disk).await, ReplacePreview::InPlace);
}

#[tokio::test]
async fn a_plain_file_on_a_renaming_server_is_staged() {
    let disk = disk(|_| {});
    assert_eq!(preview(&disk).await, ReplacePreview::Staged);
}

#[tokio::test]
async fn a_symbolic_link_is_replaced_in_place() {
    let disk = disk(|d| {
        d.symlinks.insert(REMOTE.to_string());
    });
    assert_eq!(preview(&disk).await, ReplacePreview::InPlace);
}

#[tokio::test]
async fn a_file_with_another_hard_link_is_replaced_in_place() {
    let disk = disk(|d| {
        d.links.insert(REMOTE.to_string(), 2);
    });
    assert_eq!(preview(&disk).await, ReplacePreview::InPlace);
}

#[tokio::test]
async fn the_preview_creates_no_partial() {
    let disk = disk(|_| {});
    browser(&disk).await.preview_replace(REMOTE).await;
    let disk = disk.lock().expect("disk");
    assert_eq!(disk.files.keys().collect::<Vec<_>>(), [REMOTE]);
    assert_eq!(disk.open(REMOTE), (0, 0));
}

/// Whether the server offers posix-rename is learnt once per connection.
#[tokio::test]
async fn the_server_capability_is_learnt_once_per_connection() {
    let disk = disk(|d| d.posix_rename = false);
    let browser = browser(&disk).await;
    assert_eq!(
        browser.preview_replace(REMOTE).await,
        ReplacePreview::InPlace
    );
    // A new channel would now advertise it; the connection's answer stands.
    disk.lock().expect("disk").posix_rename = true;
    assert_eq!(
        browser.preview_replace(REMOTE).await,
        ReplacePreview::InPlace
    );
}
