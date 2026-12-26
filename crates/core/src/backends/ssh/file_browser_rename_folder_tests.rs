//! Moving a folder onto a folder of the same name over SFTP (#9154).
//!
//! The file browser moves within one session with a plain SFTP v3
//! `SSH_FXP_RENAME`, never `posix-rename@openssh.com`. OpenSSH's server
//! refuses that rename whenever the new name exists, so the move neither
//! merges nor replaces: it fails and both folders keep their files. The
//! in-process server answers the way OpenSSH does.

use std::sync::Mutex;

use super::*;
use crate::backends::ssh::locking_sftp_test_server::{browser, Disk, SharedDisk};

const MOVED: &str = "/srv/a/projects";
const EXISTING: &str = "/srv/b/projects";

/// A server with [`MOVED`] and [`EXISTING`], each holding one file, offering
/// `posix-rename@openssh.com` so a test sees the browser does not use it.
fn disk() -> SharedDisk {
    let mut disk = Disk::default();
    disk.posix_rename = true;
    for folder in ["/srv", "/srv/a", "/srv/b", MOVED, EXISTING] {
        disk.folders.insert(folder.to_string());
    }
    disk.files
        .insert(format!("{MOVED}/new.txt"), b"new".to_vec());
    disk.files
        .insert(format!("{EXISTING}/old.txt"), b"old".to_vec());
    Arc::new(Mutex::new(disk))
}

#[tokio::test]
async fn moving_a_folder_onto_a_folder_of_the_same_name_fails() {
    let disk = disk();
    let browser = browser(&disk).await;

    browser
        .rename(MOVED, EXISTING)
        .await
        .expect_err("the existing folder is neither replaced nor merged into");

    let disk = disk.lock().expect("disk");
    assert!(disk.folders.contains(MOVED), "the moved folder stays");
    assert!(disk.folders.contains(EXISTING), "the existing folder stays");
    assert!(disk.files.contains_key(&format!("{MOVED}/new.txt")));
    assert!(disk.files.contains_key(&format!("{EXISTING}/old.txt")));
    assert!(
        !disk.files.contains_key(&format!("{EXISTING}/new.txt")),
        "nothing is merged"
    );
    assert!(disk.renames.is_empty(), "no replacing posix-rename is sent");
}

#[tokio::test]
async fn moving_a_file_onto_a_folder_of_the_same_name_fails() {
    let disk = disk();
    disk.lock()
        .expect("disk")
        .files
        .insert("/srv/a/notes".to_string(), b"file".to_vec());
    disk.lock()
        .expect("disk")
        .folders
        .insert("/srv/b/notes".to_string());
    let browser = browser(&disk).await;

    browser
        .rename("/srv/a/notes", "/srv/b/notes")
        .await
        .expect_err("a folder is not replaced by a file");

    let disk = disk.lock().expect("disk");
    assert!(disk.files.contains_key("/srv/a/notes"));
    assert!(disk.folders.contains("/srv/b/notes"));
}
