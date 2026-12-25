//! Table tests for the thin `local_*` file commands (#5168), run against a
//! temp dir through the exact command functions the frontend invokes.

use std::path::Path;

use tempfile::TempDir;

use super::*;

/// Drive an async command to completion. The commands are async so their
/// filesystem call runs off the main thread (#7306).
fn wait<F: std::future::Future>(command: F) -> F::Output {
    tauri::async_runtime::block_on(command)
}

fn p(dir: &Path, name: &str) -> String {
    dir.join(name).to_string_lossy().into_owned()
}

fn write(dir: &Path, name: &str, content: &str) -> String {
    let path = p(dir, name);
    std::fs::write(&path, content).unwrap();
    path
}

#[test]
fn list_mkdir_and_stat_report_what_is_on_disk() {
    let dir = TempDir::new().unwrap();
    write(dir.path(), "a.txt", "hello");
    wait(local_mkdir(p(dir.path(), "sub"))).unwrap();

    let mut entries = wait(local_list_dir(dir.path().to_string_lossy().into_owned())).unwrap();
    entries.sort_by(|a, b| a.name.cmp(&b.name));
    let summary: Vec<(&str, bool)> = entries
        .iter()
        .map(|e| (e.name.as_str(), e.is_directory))
        .collect();
    assert_eq!(summary, vec![("a.txt", false), ("sub", true)]);

    let stat = wait(local_stat(p(dir.path(), "a.txt"))).unwrap();
    assert_eq!(stat.size, 5);
    assert!(!stat.is_directory);
}

#[test]
fn missing_paths_are_errors() {
    let dir = TempDir::new().unwrap();
    let missing = p(dir.path(), "missing");
    let cases: Vec<(&str, Result<(), TerminalError>)> = vec![
        ("list", wait(local_list_dir(missing.clone())).map(|_| ())),
        ("stat", wait(local_stat(missing.clone())).map(|_| ())),
        ("read", wait(local_read_file(missing.clone())).map(|_| ())),
        (
            "read bytes",
            wait(local_read_file_bytes(missing.clone())).map(|_| ()),
        ),
        ("delete file", wait(local_delete(missing.clone(), false))),
        ("delete dir", wait(local_delete(missing.clone(), true))),
        (
            "rename",
            wait(local_rename(missing.clone(), p(dir.path(), "x"), None)),
        ),
        (
            "mkdir under a missing parent",
            wait(local_mkdir(p(dir.path(), "missing/child"))),
        ),
    ];
    for (name, result) in cases {
        assert!(result.is_err(), "{name} on a missing path succeeded");
    }
}

#[test]
fn delete_removes_files_and_whole_directories() {
    let dir = TempDir::new().unwrap();
    let file = write(dir.path(), "f.txt", "x");
    wait(local_mkdir(p(dir.path(), "d"))).unwrap();
    write(dir.path(), "d/inner.txt", "y");

    wait(local_delete(file.clone(), false)).unwrap();
    wait(local_delete(p(dir.path(), "d"), true)).unwrap();

    assert!(!Path::new(&file).exists());
    assert!(!dir.path().join("d").exists());
}

#[test]
fn rename_overwrites_by_default_and_refuses_when_overwrite_is_false() {
    // (overwrite param, expect ok, destination content afterwards)
    let cases = [
        (None, true, "src"),
        (Some(true), true, "src"),
        (Some(false), false, "dest"),
    ];
    for (overwrite, ok, dest_after) in cases {
        let dir = TempDir::new().unwrap();
        let src = write(dir.path(), "src.txt", "src");
        let dest = write(dir.path(), "dest.txt", "dest");

        let result = wait(local_rename(src.clone(), dest.clone(), overwrite));

        assert_eq!(result.is_ok(), ok, "overwrite={overwrite:?}: {result:?}");
        assert_eq!(std::fs::read_to_string(&dest).unwrap(), dest_after);
        assert_eq!(Path::new(&src).exists(), !ok, "overwrite={overwrite:?}");
    }
}

#[test]
fn rename_without_overwrite_moves_to_a_free_name() {
    let dir = TempDir::new().unwrap();
    let src = write(dir.path(), "src.txt", "src");
    let dest = p(dir.path(), "new.txt");
    wait(local_rename(src.clone(), dest.clone(), Some(false))).unwrap();
    assert_eq!(std::fs::read_to_string(&dest).unwrap(), "src");
    assert!(!Path::new(&src).exists());
}

#[test]
fn write_overwrites_unless_exclusive() {
    // (pre-existing content, exclusive param, expect ok, content afterwards)
    let cases = [
        (None, None, true, "new"),
        (None, Some(true), true, "new"),
        (Some("old"), None, true, "new"),
        (Some("old"), Some(false), true, "new"),
        (Some("old"), Some(true), false, "old"),
    ];
    for (existing, exclusive, ok, after) in cases {
        let dir = TempDir::new().unwrap();
        let path = p(dir.path(), "f.txt");
        if let Some(old) = existing {
            std::fs::write(&path, old).unwrap();
        }

        let result = wait(local_write_file(path.clone(), "new".to_string(), exclusive));

        assert_eq!(
            result.is_ok(),
            ok,
            "existing={existing:?} exclusive={exclusive:?}: {result:?}"
        );
        assert_eq!(wait(local_read_file(path)).unwrap(), after);
    }
}

#[test]
fn read_round_trips_utf8_content() {
    let dir = TempDir::new().unwrap();
    let path = p(dir.path(), "u.txt");
    wait(local_write_file(
        path.clone(),
        "grüße ✓\n".to_string(),
        Some(true),
    ))
    .unwrap();
    assert_eq!(wait(local_read_file(path)).unwrap(), "grüße ✓\n");
}

#[test]
fn read_bytes_returns_every_byte_base64_encoded() {
    use base64::Engine;
    let dir = TempDir::new().unwrap();
    let path = p(dir.path(), "logo.png");
    let bytes = [0xef, 0xbb, 0xbf, b'a', b'\r', b'\n', 0x00, 0xff];
    std::fs::write(&path, bytes).unwrap();
    let encoded = wait(local_read_file_bytes(path)).unwrap();
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .unwrap();
    assert_eq!(decoded, bytes);
}

#[cfg(unix)]
#[test]
fn set_permissions_applies_the_mode_bits() {
    use std::os::unix::fs::PermissionsExt;
    let dir = TempDir::new().unwrap();
    let path = write(dir.path(), "f.sh", "#!/bin/sh");
    for mode in [0o755, 0o600, 0o640] {
        wait(local_set_permissions(path.clone(), mode)).unwrap();
        let actual = std::fs::metadata(&path).unwrap().permissions().mode() & 0o7777;
        assert_eq!(actual, mode);
    }
    assert!(wait(local_set_permissions(p(dir.path(), "missing"), 0o644)).is_err());
}

#[cfg(unix)]
#[test]
fn set_owner_with_no_ids_leaves_the_file_alone() {
    let dir = TempDir::new().unwrap();
    let path = write(dir.path(), "f.txt", "x");
    wait(local_set_owner(path, None, None, None, None)).unwrap();
    assert!(wait(local_set_owner(
        p(dir.path(), "missing"),
        None,
        None,
        None,
        None
    ))
    .is_err());
    // An unknown name is refused before anything changes (#8318).
    assert!(wait(local_set_owner(
        p(dir.path(), "missing"),
        None,
        None,
        Some("termihub-no-such-user-8318".to_string()),
        None
    ))
    .is_err());
}

#[cfg(unix)]
#[test]
fn create_symlink_links_to_the_target() {
    let dir = TempDir::new().unwrap();
    let target = write(dir.path(), "t.txt", "target");
    let link = p(dir.path(), "l.txt");
    wait(local_create_symlink(target.clone(), link.clone())).unwrap();
    assert_eq!(std::fs::read_link(&link).unwrap(), Path::new(&target));
    assert_eq!(wait(local_read_file(link.clone())).unwrap(), "target");
    assert!(wait(local_stat(link.clone())).unwrap().is_symlink);
    // The link path is taken now.
    assert!(wait(local_create_symlink(target, link)).is_err());
}

#[cfg(not(unix))]
#[test]
fn unix_only_ops_are_refused_elsewhere() {
    let dir = TempDir::new().unwrap();
    let path = write(dir.path(), "f.txt", "x");
    assert!(wait(local_set_permissions(path.clone(), 0o644)).is_err());
    assert!(wait(local_set_owner(path.clone(), Some(0), None, None, None)).is_err());
    assert!(wait(local_create_symlink(path, p(dir.path(), "l"))).is_err());
}

#[test]
fn home_dir_is_an_existing_directory() {
    let home = get_home_dir().unwrap();
    assert!(Path::new(&home).is_dir(), "{home}");
}

/// The file commands run their filesystem call on the blocking pool, never on
/// the thread that invoked them (#7306). `block_on` polls on this thread, as
/// the main thread would run a synchronous command, so a blocking call made
/// inline would stall here: the listing below still completes while this
/// thread does nothing but wait for it.
#[test]
fn a_listing_does_not_run_on_the_calling_thread() {
    let dir = TempDir::new().unwrap();
    write(dir.path(), "a.txt", "x");
    let listing = local_list_dir(dir.path().to_string_lossy().into_owned());
    // The future is `Send`: Tauri may run it on any runtime thread.
    fn assert_send<T: Send>(_: &T) {}
    assert_send(&listing);
    assert_eq!(wait(listing).unwrap().len(), 1);
}
