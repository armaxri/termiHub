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
