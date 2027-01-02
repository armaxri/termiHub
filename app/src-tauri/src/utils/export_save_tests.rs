//! Saving an export to the user's chosen file (#7687): atomic, verified by
//! reading it back, and never at the cost of the file already there.

use std::path::Path;

use super::{
    ensure_dialog_path, read_back, save_export_file, save_export_file_with, save_text_file,
    save_text_file_with, verify_written, SaveMode,
};

/// The user's existing export: arbitrary bytes that must survive.
fn old_export_bytes() -> Vec<u8> {
    let mut bytes = b"{\"version\":\"1\",\"connections\":\"".to_vec();
    bytes.extend((0..8192).map(|i| b'a' + (i % 26) as u8));
    bytes.extend(b"\"}");
    bytes
}

fn new_export() -> String {
    r#"{"version":"1","folders":[],"connections":[{"id":"a","name":"web"}]}"#.to_string()
}

fn names_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

#[test]
fn saves_an_export_and_it_reads_back_identical() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("termihub-connections.json");

    save_export_file(&path, &new_export(), SaveMode::Private).unwrap();

    assert_eq!(std::fs::read_to_string(&path).unwrap(), new_export());
    assert_eq!(names_in(dir.path()), vec!["termihub-connections.json"]);
}

#[test]
fn replaces_an_existing_export() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("termihub-connections.json");
    std::fs::write(&path, old_export_bytes()).unwrap();

    save_export_file(&path, &new_export(), SaveMode::KeepElseShared).unwrap();

    assert_eq!(std::fs::read_to_string(&path).unwrap(), new_export());
    assert_eq!(names_in(dir.path()), vec!["termihub-connections.json"]);
}

/// A write torn mid-way (the share dropped, the disk filled up) is caught by
/// the read-back before the rename, so the old file is still there.
#[test]
fn a_write_torn_mid_way_leaves_the_old_file_byte_identical() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("termihub-connections.json");
    let old = old_export_bytes();
    std::fs::write(&path, &old).unwrap();

    let err = save_export_file_with(
        &path,
        &new_export(),
        SaveMode::Private,
        |written, expected| {
            let full = std::fs::read(written).unwrap();
            std::fs::write(written, &full[..full.len() / 2]).unwrap();
            verify_written(written, expected)
        },
    )
    .unwrap_err();

    assert!(err.contains("left unchanged"), "{err}");
    assert_eq!(std::fs::read(&path).unwrap(), old);
    assert_eq!(names_in(dir.path()), vec!["termihub-connections.json"]);
}

/// The write itself failing (here: the folder cannot be written) leaves the
/// old file byte-identical too.
#[cfg(unix)]
#[test]
fn a_failed_write_leaves_the_old_file_byte_identical() {
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("shared-connections.json");
    let old = old_export_bytes();
    std::fs::write(&path, &old).unwrap();
    std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o555)).unwrap();
    // Root ignores directory permissions; the scenario cannot be staged then.
    let probe = dir.path().join("probe");
    if std::fs::write(&probe, b"x").is_ok() {
        let _ = std::fs::remove_file(&probe);
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o755)).unwrap();
        return;
    }

    let result = save_export_file(&path, &new_export(), SaveMode::KeepElseShared);
    std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o755)).unwrap();

    let err = result.unwrap_err();
    assert!(err.contains("left unchanged"), "{err}");
    assert_eq!(std::fs::read(&path).unwrap(), old);
    assert_eq!(names_in(dir.path()), vec!["shared-connections.json"]);
}

#[test]
fn the_read_back_reports_a_mismatch() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("out.json");
    let json = new_export();

    std::fs::write(&path, &json).unwrap();
    verify_written(&path, &json).unwrap();

    // Truncated.
    std::fs::write(&path, &json[..json.len() - 5]).unwrap();
    assert!(verify_written(&path, &json).is_err());

    // Same length, different bytes.
    let flipped = json.replacen("web", "wib", 1);
    assert_eq!(flipped.len(), json.len());
    std::fs::write(&path, &flipped).unwrap();
    assert!(verify_written(&path, &json).is_err());

    // Missing.
    std::fs::remove_file(&path).unwrap();
    assert!(verify_written(&path, &json).is_err());
}

#[test]
fn refuses_text_that_is_not_json_and_keeps_the_old_file() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("out.json");
    let old = old_export_bytes();
    std::fs::write(&path, &old).unwrap();

    assert!(save_export_file(&path, "{\"truncated\":", SaveMode::Private).is_err());
    assert!(save_export_file(&path, "", SaveMode::Private).is_err());

    assert_eq!(std::fs::read(&path).unwrap(), old);
    assert_eq!(names_in(dir.path()), vec!["out.json"]);
}

/// A private save is always `0600`; a shared one keeps the mode of the file it
/// replaces, and a new shared file is readable by others (`0644`), as a file
/// the webview wrote used to be.
#[cfg(unix)]
#[test]
fn file_mode_follows_the_save_mode() {
    use std::os::unix::fs::PermissionsExt;
    let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("team.json");
    std::fs::write(&path, b"old").unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o664)).unwrap();

    save_export_file(&path, &new_export(), SaveMode::KeepElseShared).unwrap();
    assert_eq!(mode(&path), 0o664);

    save_export_file(&path, &new_export(), SaveMode::Private).unwrap();
    assert_eq!(mode(&path), 0o600);

    let fresh = dir.path().join("fresh.json");
    save_export_file(&fresh, &new_export(), SaveMode::KeepElseShared).unwrap();
    assert_eq!(
        mode(&fresh),
        0o644,
        "a new shared file is readable by others"
    );

    let secret = dir.path().join("secret.json");
    save_export_file(&secret, &new_export(), SaveMode::Private).unwrap();
    assert_eq!(mode(&secret), 0o600);
}

#[test]
fn only_the_path_the_save_dialog_granted_is_written() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("out.json");

    ensure_dialog_path(&path, true).unwrap();
    assert!(ensure_dialog_path(&path, false).is_err());
    assert!(ensure_dialog_path(Path::new("relative/out.json"), true).is_err());
}

/// A plain-text export (a CSV, a log, an HTML page) is saved the same atomic,
/// verified way, without the JSON check (#10200).
#[test]
fn saves_a_text_export_that_is_not_json() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("ping-example.com.csv");
    std::fs::write(&path, old_export_bytes()).unwrap();
    let csv = "seq,latency_ms\n1,12.5\n";

    save_text_file(&path, csv, SaveMode::KeepElseShared).unwrap();

    assert_eq!(std::fs::read_to_string(&path).unwrap(), csv);
    assert_eq!(names_in(dir.path()), vec!["ping-example.com.csv"]);
}

#[test]
fn saves_an_empty_text_export() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("empty.txt");

    save_text_file(&path, "", SaveMode::KeepElseShared).unwrap();

    assert_eq!(std::fs::read_to_string(&path).unwrap(), "");
}

/// A torn text write is caught by the read-back before the rename, so the old
/// file is still there (#10200).
#[test]
fn a_torn_text_write_leaves_the_old_file_byte_identical() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("results.csv");
    let old = old_export_bytes();
    std::fs::write(&path, &old).unwrap();

    let err = save_text_file_with(
        &path,
        "host,port\n10.0.0.1,22\n",
        SaveMode::KeepElseShared,
        |written, expected| {
            let full = std::fs::read(written).unwrap();
            std::fs::write(written, &full[..full.len() / 2]).unwrap();
            read_back(written, expected)
        },
    )
    .unwrap_err();

    assert!(err.contains("left unchanged"), "{err}");
    assert!(err.contains("results.csv"), "{err}");
    assert_eq!(std::fs::read(&path).unwrap(), old);
    assert_eq!(names_in(dir.path()), vec!["results.csv"]);
}
