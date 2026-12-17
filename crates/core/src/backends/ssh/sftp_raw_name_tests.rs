//! Names that are not valid UTF-8 over SFTP (#7825), against the in-process
//! server: a listing flags such a name and carries its bytes as `raw_path`,
//! and every operation given its raw address acts on that file, never on
//! the decoy whose real name is the lossy string.

use std::sync::Mutex;

use tokio::io::AsyncReadExt;

use super::*;
use crate::backends::ssh::locking_sftp_test_server::{browser, key, Disk, SharedDisk};
use crate::files::raw_path::{encode_bytes, raw_address};

/// A Latin-1 file name: not valid UTF-8.
const RAW: &[u8] = b"/srv/caf\xE9.txt";
/// The lossy spelling of [`RAW`], the real name of a decoy file.
const DECOY: &str = "/srv/caf\u{FFFD}.txt";

/// A server holding the raw file and its decoy in `/srv`.
fn disk() -> SharedDisk {
    let mut disk = Disk::default();
    disk.folders.insert("/srv".to_string());
    disk.files.insert(key(RAW), b"latin-1".to_vec());
    disk.files.insert(DECOY.to_string(), b"decoy".to_vec());
    Arc::new(Mutex::new(disk))
}

fn raw_of(bytes: &[u8]) -> String {
    raw_address(&encode_bytes(bytes))
}

fn file(disk: &SharedDisk, bytes: &[u8]) -> Option<Vec<u8>> {
    disk.lock().expect("disk").files.get(&key(bytes)).cloned()
}

fn decoy_kept(disk: &SharedDisk) {
    assert_eq!(
        file(disk, DECOY.as_bytes()).as_deref(),
        Some(&b"decoy"[..]),
        "the decoy is untouched"
    );
}

#[tokio::test]
async fn a_listing_flags_the_name_and_carries_its_bytes() {
    let disk = disk();
    let browser = browser(&disk).await;

    let listed = browser.list_dir("/srv").await.expect("list");
    let raw: Vec<_> = listed.iter().filter(|e| e.undecodable_name).collect();
    assert_eq!(raw.len(), 1, "only the Latin-1 name is flagged: {listed:?}");
    assert_eq!(raw[0].name, "caf\u{FFFD}.txt");
    assert_eq!(raw[0].raw_path.as_deref(), Some(encode_bytes(RAW).as_str()));

    let decoy = listed.iter().find(|e| !e.undecodable_name).expect("decoy");
    assert_eq!(decoy.path, DECOY);
    assert_eq!(decoy.raw_path, None);
}

#[tokio::test]
async fn read_and_stat_by_raw_address_reach_the_raw_file() {
    let disk = disk();
    let browser = browser(&disk).await;
    let address = raw_of(RAW);

    assert_eq!(browser.read_file(&address).await.expect("read"), b"latin-1");
    assert_eq!(browser.read_file(DECOY).await.expect("decoy"), b"decoy");

    let stat = browser.stat(&address).await.expect("stat");
    assert!(stat.undecodable_name);
    assert_eq!(stat.raw_path.as_deref(), Some(encode_bytes(RAW).as_str()));
    assert_eq!(stat.size, 7);
}

#[tokio::test]
async fn write_rename_and_delete_by_raw_address_touch_only_the_raw_file() {
    let disk = disk();
    let browser = browser(&disk).await;
    let address = raw_of(RAW);

    browser.write_file(&address, b"saved").await.expect("save");
    assert_eq!(file(&disk, RAW).as_deref(), Some(&b"saved"[..]));
    decoy_kept(&disk);

    let renamed = raw_of(b"/srv/na\xEFve.txt");
    browser.rename(&address, &renamed).await.expect("rename");
    assert_eq!(file(&disk, RAW), None);
    assert_eq!(
        file(&disk, b"/srv/na\xEFve.txt").as_deref(),
        Some(&b"saved"[..])
    );
    decoy_kept(&disk);

    browser.delete(&renamed).await.expect("delete");
    assert_eq!(file(&disk, b"/srv/na\xEFve.txt"), None);
    decoy_kept(&disk);
}

#[tokio::test]
async fn a_raw_folder_lists_its_children_by_their_bytes() {
    let disk = disk();
    let browser = browser(&disk).await;
    let folder = raw_of(b"/srv/d\xE9p\xF4t");

    browser.mkdir(&folder).await.expect("mkdir");
    let child = sftp_path::child(&folder, b"notes.txt").expect("child");
    browser.write_file(&child, b"inside").await.expect("write");
    assert_eq!(
        file(&disk, b"/srv/d\xE9p\xF4t/notes.txt").as_deref(),
        Some(&b"inside"[..])
    );

    let listed = browser.list_dir(&folder).await.expect("list");
    assert_eq!(listed.len(), 1, "{listed:?}");
    let entry = &listed[0];
    assert_eq!(entry.name, "notes.txt");
    assert!(!entry.undecodable_name, "the name itself is valid UTF-8");
    let address = raw_address(entry.raw_path.as_deref().expect("raw path"));
    assert_eq!(address, child, "one location, one spelling");
}

#[tokio::test]
async fn a_copy_and_a_transfer_read_keep_the_bytes() {
    let disk = disk();
    let browser = browser(&disk).await;
    let address = raw_of(RAW);
    let copy = raw_of(b"/srv/caf\xE9 copy.txt");

    browser.copy(&address, &copy).await.expect("copy");
    assert_eq!(
        file(&disk, b"/srv/caf\xE9 copy.txt").as_deref(),
        Some(&b"latin-1"[..])
    );

    let channel = browser.open_dedicated_channel().await.expect("channel");
    let mut read = channel.open_read(&address).await.expect("open");
    let mut data = Vec::new();
    read.read_to_end(&mut data).await.expect("read");
    assert_eq!(data, b"latin-1");
    assert_eq!(channel.remote_file_size(&copy).await, Some(7));
    decoy_kept(&disk);
}

#[tokio::test]
async fn a_malformed_raw_address_is_refused_and_touches_nothing() {
    let disk = disk();
    let browser = browser(&disk).await;
    let before = disk.lock().expect("disk").files.clone();

    for bad in [raw_address("Z"), raw_of(b"/srv/a\0b")] {
        assert!(browser.read_file(&bad).await.is_err());
        assert!(browser.delete(&bad).await.is_err());
        assert!(browser.write_file(&bad, b"x").await.is_err());
    }
    assert_eq!(disk.lock().expect("disk").files, before);
}
