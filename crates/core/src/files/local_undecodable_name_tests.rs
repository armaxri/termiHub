//! Names that are not valid UTF-8 (#7728): a listing decodes them lossily,
//! so their name and path stand for the file only approximately. An
//! operation on such a path is refused with a clear error, never run against
//! another file whose name really is the lossy string.

use super::*;

/// The lossy spelling of `caf\xE9.txt` (a Latin-1 name).
const LOSSY: &str = "caf\u{FFFD}.txt";

/// Create `caf\xE9.txt` in `dir`; `None` where the filesystem refuses a
/// name that is not valid UTF-8 (APFS does).
#[cfg(unix)]
fn latin1_file(dir: &Path) -> Option<std::path::PathBuf> {
    use std::os::unix::ffi::OsStrExt;
    let path = dir.join(std::ffi::OsStr::from_bytes(b"caf\xE9.txt"));
    std::fs::write(&path, b"latin-1").ok().map(|()| path)
}

#[cfg(unix)]
#[test]
fn a_name_that_is_not_utf8_is_reported_not_acted_on_lossily() {
    let dir = tempfile::tempdir().expect("tempdir");
    let Some(raw) = latin1_file(dir.path()) else {
        return; // This filesystem cannot hold such a name.
    };
    // A real file whose name is the lossy string.
    let decoy = dir.path().join(LOSSY);
    std::fs::write(&decoy, b"decoy").expect("decoy");

    let listed = list_dir_sync(dir.path().to_str().expect("utf-8 tempdir")).expect("list");
    let lossy: Vec<_> = listed.iter().filter(|e| e.name == LOSSY).collect();
    assert_eq!(lossy.len(), 2, "both are listed: {listed:?}");

    for entry in lossy {
        let err = delete_sync(&entry.path, false).expect_err("refused");
        assert_eq!(err.kind(), std::io::ErrorKind::InvalidData);
        assert!(err.to_string().contains("not valid UTF-8"), "{err}");

        let target = dir.path().join("renamed.txt");
        let err = rename_sync(&entry.path, target.to_str().expect("utf-8")).expect_err("refused");
        assert_eq!(err.kind(), std::io::ErrorKind::InvalidData);
        let err = rename_no_replace_sync(&entry.path, target.to_str().expect("utf-8"))
            .expect_err("refused");
        assert_eq!(err.kind(), std::io::ErrorKind::InvalidData);
        let err =
            copy_sync(&entry.path, target.to_str().expect("utf-8"), false).expect_err("refused");
        assert_eq!(err.kind(), std::io::ErrorKind::InvalidData);
        assert!(read_regular_file(&entry.path, 1024).is_err());
    }
    assert_eq!(std::fs::read(&raw).expect("raw"), b"latin-1");
    assert_eq!(std::fs::read(&decoy).expect("decoy"), b"decoy");
    assert!(!dir.path().join("renamed.txt").exists());
}

#[test]
fn a_real_name_with_the_replacement_character_still_works() {
    let dir = tempfile::tempdir().expect("tempdir");
    let file = dir.path().join(LOSSY);
    std::fs::write(&file, b"x").expect("seed");
    let path = file.to_str().expect("utf-8").to_string();
    assert_eq!(read_regular_file(&path, 16).expect("read"), b"x");
    delete_sync(&path, false).expect("delete");
    assert!(!file.exists());
}

/// The listing flags the entry whose real name is not valid UTF-8, and only
/// that one: a real name with U+FFFD beside it is not flagged (#7735).
#[cfg(unix)]
#[test]
fn a_listing_flags_only_the_name_that_is_not_utf8() {
    let dir = tempfile::tempdir().expect("tempdir");
    let Some(_raw) = latin1_file(dir.path()) else {
        return; // This filesystem cannot hold such a name.
    };
    std::fs::write(dir.path().join(LOSSY), b"decoy").expect("decoy");
    std::fs::write(dir.path().join("plain.txt"), b"x").expect("plain");

    let listed = list_dir_sync(dir.path().to_str().expect("utf-8 tempdir")).expect("list");
    let flagged: Vec<_> = listed.iter().filter(|e| e.undecodable_name).collect();
    assert_eq!(flagged.len(), 1, "{listed:?}");
    assert_eq!(flagged[0].name, LOSSY);
    assert_eq!(listed.len(), 3);
}

#[test]
fn a_real_name_with_the_replacement_character_is_not_flagged() {
    let dir = tempfile::tempdir().expect("tempdir");
    let file = dir.path().join(LOSSY);
    std::fs::write(&file, b"x").expect("seed");
    let listed = list_dir_sync(dir.path().to_str().expect("utf-8 tempdir")).expect("list");
    assert_eq!(listed.len(), 1);
    assert!(!listed[0].undecodable_name);
    let stat = stat_sync(file.to_str().expect("utf-8")).expect("stat");
    assert!(!stat.undecodable_name);
}

// ── Acting by raw bytes (#7824) ──────────────────────────────────────────
//
// Linux only: ext4 and tmpfs hold any byte string as a name, while APFS
// refuses a name that is not valid UTF-8, so these cannot run on macOS.

/// A folder holding `caf\xE9.txt` and a decoy literally named `caf�.txt`;
/// returns the raw address the listing hands out for the Latin-1 file.
#[cfg(target_os = "linux")]
fn listed_raw_address(dir: &Path) -> String {
    latin1_file(dir).expect("Linux filesystems hold a name that is not utf-8");
    std::fs::write(dir.join(LOSSY), b"decoy").expect("decoy");
    let listed = list_dir_sync(dir.to_str().expect("utf-8 tempdir")).expect("list");
    let flagged: Vec<_> = listed.iter().filter(|e| e.undecodable_name).collect();
    assert_eq!(flagged.len(), 1, "{listed:?}");
    let decoy = listed.iter().find(|e| !e.undecodable_name).expect("decoy");
    assert_eq!(decoy.raw_path, None, "a utf-8 path carries no raw path");
    let raw = flagged[0].raw_path.as_deref().expect("a raw path");
    super::super::raw_path::raw_address(raw)
}

#[cfg(target_os = "linux")]
#[test]
fn a_raw_address_reads_and_stats_the_file_not_its_twin() {
    let dir = tempfile::tempdir().expect("tempdir");
    let address = listed_raw_address(dir.path());
    assert_eq!(read_regular_file(&address, 1024).expect("read"), b"latin-1");
    let stat = stat_sync(&address).expect("stat");
    assert!(stat.undecodable_name);
    assert_eq!(stat.name, LOSSY);
    assert_eq!(stat.size, 7);
    assert_eq!(
        stat.path,
        format!("{}/{LOSSY}", dir.path().to_str().expect("utf-8"))
    );
    assert_eq!(
        stat.raw_path
            .map(|r| super::super::raw_path::raw_address(&r)),
        Some(address)
    );
}

#[cfg(target_os = "linux")]
#[test]
fn a_raw_address_renames_the_file_to_a_utf8_name() {
    let dir = tempfile::tempdir().expect("tempdir");
    let address = listed_raw_address(dir.path());
    let fixed = dir.path().join("cafe.txt");
    rename_no_replace_sync(&address, fixed.to_str().expect("utf-8")).expect("rename");
    assert_eq!(std::fs::read(&fixed).expect("renamed"), b"latin-1");
    assert_eq!(
        std::fs::read(dir.path().join(LOSSY)).expect("twin"),
        b"decoy"
    );
    let names: Vec<_> = list_dir_sync(dir.path().to_str().expect("utf-8"))
        .expect("list")
        .into_iter()
        .map(|e| (e.name, e.undecodable_name))
        .collect();
    assert_eq!(names.len(), 2, "{names:?}");
    assert!(names.iter().all(|(_, flagged)| !flagged), "{names:?}");
}

#[cfg(target_os = "linux")]
#[test]
fn a_raw_address_deletes_and_copies_the_file_not_its_twin() {
    let dir = tempfile::tempdir().expect("tempdir");
    let address = listed_raw_address(dir.path());
    let saved = dir.path().join("saved.txt");
    copy_sync(&address, saved.to_str().expect("utf-8"), false).expect("copy");
    assert_eq!(std::fs::read(&saved).expect("saved"), b"latin-1");

    delete_sync(&address, false).expect("delete");
    assert!(
        std::fs::read(dir.path().join(LOSSY)).is_ok(),
        "the twin stays"
    );
    assert!(stat_sync(&address).is_err(), "the Latin-1 file is gone");
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn the_local_browser_acts_on_a_raw_address() {
    use crate::files::FileBrowser;
    let dir = tempfile::tempdir().expect("tempdir");
    let address = listed_raw_address(dir.path());
    let browser = LocalFileBrowser::new();
    assert_eq!(browser.read_file(&address).await.expect("read"), b"latin-1");
    let ranged = browser.ranged().expect("ranged");
    assert_eq!(
        ranged.read_range(&address, 4, 3).await.expect("range"),
        b"n-1"
    );
    browser.write_file(&address, b"new").await.expect("write");
    assert_eq!(browser.read_file(&address).await.expect("reread"), b"new");
    browser.delete(&address).await.expect("delete");
    assert_eq!(
        std::fs::read(dir.path().join(LOSSY)).expect("twin"),
        b"decoy"
    );
}

/// A raw address is never mistaken for a path: an error names the file by
/// its lossy spelling, as the listing shows it.
#[cfg(unix)]
#[test]
fn a_missing_raw_address_fails_by_its_lossy_name() {
    use std::os::unix::ffi::OsStrExt;
    let dir = tempfile::tempdir().expect("tempdir");
    let missing = dir.path().join(std::ffi::OsStr::from_bytes(b"gone\xE9"));
    let raw = super::super::raw_path::raw_path_of(&missing).expect("not utf-8");
    let address = super::super::raw_path::raw_address(&raw);
    let err = stat_sync(&address).expect_err("missing");
    assert!(err.to_string().contains("gone\u{FFFD}"), "{err}");
    assert!(!err.to_string().contains('\0'), "{err}");
}

/// The raw address decodes to the path's bytes whatever they are, so its
/// handling runs on macOS too, with a name APFS accepts (#7824).
#[cfg(unix)]
#[test]
fn every_operation_decodes_a_raw_address() {
    use super::super::raw_path::{encode_bytes, raw_address};
    use std::os::unix::ffi::OsStrExt;
    let dir = tempfile::tempdir().expect("tempdir");
    let file = dir.path().join("plain.txt");
    std::fs::write(&file, b"abc").expect("seed");
    let address = |p: &Path| raw_address(&encode_bytes(p.as_os_str().as_bytes()));

    assert_eq!(
        read_regular_file(&address(&file), 16).expect("read"),
        b"abc"
    );
    let stat = stat_sync(&address(&file)).expect("stat");
    assert_eq!((stat.name.as_str(), stat.size), ("plain.txt", 3));
    assert!(!stat.undecodable_name && stat.raw_path.is_none());

    let copied = dir.path().join("copied.txt");
    copy_sync(&address(&file), &address(&copied), false).expect("copy");
    let moved = dir.path().join("moved.txt");
    rename_no_replace_sync(&address(&copied), &address(&moved)).expect("rename");
    let err = rename_no_replace_sync(&address(&moved), &address(&file)).expect_err("taken");
    assert_eq!(err.kind(), std::io::ErrorKind::AlreadyExists);
    assert!(err.to_string().contains("plain.txt"), "{err}");
    delete_sync(&address(&moved), false).expect("delete");

    let names: Vec<_> = list_dir_sync(&address(dir.path()))
        .expect("list")
        .into_iter()
        .map(|e| e.name)
        .collect();
    assert_eq!(names, vec!["plain.txt"]);
}
