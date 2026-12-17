//! Browsing into a folder whose name is not valid UTF-8 (#7842): its listing
//! addresses every child by its raw bytes, and every local operation the file
//! browser runs on such a child acts on it, never on the twin folder whose
//! name really is the lossy string.
//!
//! Linux only: ext4 and tmpfs hold such a name, while APFS refuses it.

use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::PathBuf;

use super::*;
use crate::files::raw_path::{address_of, address_of_bytes, fs_path, raw_address};

/// A folder holding `caf\xE9/` (with `notes.txt` inside) and its lossy twin
/// `caf\u{FFFD}/` (with a decoy `notes.txt`).
fn seed() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().expect("tempdir");
    let raw = dir.path().join(std::ffi::OsStr::from_bytes(b"caf\xE9"));
    std::fs::create_dir(&raw).expect("a Linux filesystem holds the name");
    std::fs::write(raw.join("notes.txt"), b"real").expect("write");
    let twin = dir.path().join("caf\u{FFFD}");
    std::fs::create_dir(&twin).expect("twin");
    std::fs::write(twin.join("notes.txt"), b"decoy").expect("decoy");
    (dir, raw)
}

/// The listed raw address of the folder `caf\xE9` in `dir`.
fn folder_address(dir: &Path) -> String {
    let listed = list_dir_sync(dir.to_str().expect("utf-8")).expect("list");
    let raw: Vec<_> = listed.iter().filter(|e| e.undecodable_name).collect();
    assert_eq!(raw.len(), 1, "{listed:?}");
    raw_address(raw[0].raw_path.as_deref().expect("raw path"))
}

fn twin_notes(dir: &Path) -> Vec<u8> {
    std::fs::read(dir.join("caf\u{FFFD}").join("notes.txt")).expect("twin intact")
}

#[test]
fn a_raw_folder_lists_children_by_their_bytes() {
    let (dir, raw) = seed();
    let folder = folder_address(dir.path());
    let listed = list_dir_sync(&folder).expect("list the raw folder");
    assert_eq!(listed.len(), 1, "{listed:?}");
    let child = &listed[0];
    assert_eq!(child.name, "notes.txt");
    assert!(!child.undecodable_name, "its own name decodes");
    // The child's address is the parent's bytes, `/`, and its own bytes.
    let mut bytes = raw.as_os_str().as_bytes().to_vec();
    bytes.extend_from_slice(b"/notes.txt");
    let address = raw_address(child.raw_path.as_deref().expect("raw path"));
    assert_eq!(address, address_of_bytes(&bytes));
    assert_eq!(read_regular_file(&address, 1024).expect("read"), b"real");
    // Its stat answers the same address.
    let stat = stat_sync(&address).expect("stat");
    assert_eq!(stat.raw_path, child.raw_path);
}

#[test]
fn new_entries_go_into_the_raw_folder_not_its_twin() {
    let (dir, raw) = seed();
    let folder = folder_address(dir.path());
    let child = |name: &str| {
        let mut bytes = raw.as_os_str().as_bytes().to_vec();
        bytes.push(b'/');
        bytes.extend_from_slice(name.as_bytes());
        address_of_bytes(&bytes)
    };
    mkdir_sync(&child("sub")).expect("mkdir");
    mkdir_all_sync(&child("deep/er")).expect("mkdir -p");
    create_new_file_sync(&child("new.txt"), b"x").expect("create");
    set_permissions_sync(&child("new.txt"), 0o600).expect("chmod");
    create_symlink_sync("notes.txt", &child("link")).expect("symlink");
    rename_no_replace_sync(&child("new.txt"), &child("moved.txt")).expect("rename");

    let mut names: Vec<_> = std::fs::read_dir(&raw)
        .expect("read_dir")
        .map(|e| e.expect("entry").file_name().into_vec())
        .collect();
    names.sort();
    let expected: Vec<Vec<u8>> = ["deep", "link", "moved.txt", "notes.txt", "sub"]
        .iter()
        .map(|n| n.as_bytes().to_vec())
        .collect();
    assert_eq!(names, expected);
    assert_eq!(
        std::fs::read_dir(dir.path().join("caf\u{FFFD}"))
            .expect("twin")
            .count(),
        1
    );
    assert_eq!(list_dir_sync(&folder).expect("list").len(), 5);
}

#[test]
fn a_raw_folder_copies_with_its_bytes_and_leaves_the_twin_alone() {
    let (dir, raw) = seed();
    let folder = folder_address(dir.path());
    let dest = address_of(&dir.path().join("copy"));
    copy_sync(&folder, &dest, true).expect("copy the folder");
    assert_eq!(
        std::fs::read(dir.path().join("copy/notes.txt")).expect("copied"),
        b"real"
    );

    // A copy beside it keeps the bytes of its name.
    let mut beside = raw.as_os_str().as_bytes().to_vec();
    beside.extend_from_slice(b" 2");
    copy_sync(&folder, &address_of_bytes(&beside), true).expect("copy beside");
    let copied = fs_path(&address_of_bytes(&beside)).expect("decode");
    assert_eq!(
        std::fs::read(copied.join("notes.txt")).expect("copied"),
        b"real"
    );
    assert_eq!(twin_notes(dir.path()), b"decoy");

    // Deleting the raw folder removes it, not its twin.
    delete_sync(&folder, true).expect("delete");
    assert!(!raw.exists());
    assert_eq!(twin_notes(dir.path()), b"decoy");
}
