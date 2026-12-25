//! `stat_sync` reports local writability (#8664), so the editor marks a
//! read-only local file before Save fails.

use super::stat_sync;

/// Make `path` read-only: mode `0444` on Unix, the read-only attribute
/// elsewhere.
fn make_read_only(path: &std::path::Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o444)).unwrap();
    }
    #[cfg(not(unix))]
    {
        let mut perms = std::fs::metadata(path).unwrap().permissions();
        perms.set_readonly(true);
        std::fs::set_permissions(path, perms).unwrap();
    }
}

/// Undo [`make_read_only`] so the temp dir can be removed.
#[allow(clippy::permissions_set_readonly_false)]
fn make_writable(path: &std::path::Path) {
    let mut perms = std::fs::metadata(path).unwrap().permissions();
    perms.set_readonly(false);
    std::fs::set_permissions(path, perms).unwrap();
}

#[test]
fn a_read_only_file_stats_as_not_writable() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("locked.txt");
    std::fs::write(&file, "hi").unwrap();
    make_read_only(&file);
    // Root may write any file, so the OS answers "writable" there.
    let root = std::fs::OpenOptions::new().write(true).open(&file).is_ok();

    let entry = stat_sync(file.to_str().unwrap()).unwrap();

    make_writable(&file);
    if root {
        return;
    }
    assert_eq!(entry.writable, Some(false));
}

#[cfg(unix)]
#[test]
fn a_writable_file_stats_as_writable() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("open.txt");
    std::fs::write(&file, "hi").unwrap();

    let entry = stat_sync(file.to_str().unwrap()).unwrap();

    assert_eq!(entry.writable, Some(true));
}

#[cfg(not(unix))]
#[test]
fn a_writable_file_is_not_reported_read_only() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("open.txt");
    std::fs::write(&file, "hi").unwrap();

    let entry = stat_sync(file.to_str().unwrap()).unwrap();

    assert_ne!(entry.writable, Some(false));
}
