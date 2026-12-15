//! Tests for the shared entry-name rule (#7293).

use super::*;

/// The vectors shared with the frontend mirror (`app/src/utils/remoteEntryName.ts`).
const VECTORS: &str =
    include_str!("../../../../app/src/test/fixtures/entry-names/entry-name-vectors.json");

#[derive(serde::Deserialize)]
struct Vector {
    name: String,
    posix: Option<String>,
    windows: Option<String>,
}

#[derive(serde::Deserialize)]
struct Vectors {
    vectors: Vec<Vector>,
}

fn reason(result: Result<(), EntryNameProblem>) -> Option<String> {
    result.err().map(|p| p.as_str().to_string())
}

#[test]
fn check_entry_name_matches_the_shared_vectors() {
    let parsed: Vectors = serde_json::from_str(VECTORS).expect("vectors parse");
    assert!(parsed.vectors.len() > 20, "the vector set is not empty");
    for v in &parsed.vectors {
        assert_eq!(
            reason(check_entry_name(&v.name, false)),
            v.posix,
            "posix: {:?}",
            v.name
        );
        assert_eq!(
            reason(check_entry_name(&v.name, true)),
            v.windows,
            "windows: {:?}",
            v.name
        );
    }
}

#[test]
fn problem_wire_names_match_serde() {
    for p in [
        EntryNameProblem::Empty,
        EntryNameProblem::DotName,
        EntryNameProblem::Separator,
        EntryNameProblem::ControlCharacter,
        EntryNameProblem::DrivePrefix,
        EntryNameProblem::WindowsInvalidCharacter,
        EntryNameProblem::WindowsReservedName,
        EntryNameProblem::TrailingDotOrSpace,
    ] {
        let json = serde_json::to_value(p).expect("serialize");
        assert_eq!(json, serde_json::Value::String(p.as_str().to_string()));
        assert!(!p.to_string().is_empty());
    }
}

#[test]
fn sanitize_neutralises_traversal_and_separators() {
    assert_eq!(sanitize_entry_name("../../.bashrc"), ".._.._.bashrc");
    assert_eq!(sanitize_entry_name("a/b\\c"), "a_b_c");
    assert_eq!(sanitize_entry_name(".."), "download");
    assert_eq!(sanitize_entry_name("."), "download");
    assert_eq!(sanitize_entry_name(""), "download");
}

#[test]
fn sanitize_prefixes_windows_reserved_names() {
    assert_eq!(sanitize_entry_name("CON"), "_CON");
    assert_eq!(sanitize_entry_name("nul.txt"), "_nul.txt");
    assert_eq!(sanitize_entry_name("CONSOLE"), "CONSOLE");
}

#[test]
fn sanitized_names_always_pass_the_check() {
    let parsed: Vectors = serde_json::from_str(VECTORS).expect("vectors parse");
    for v in &parsed.vectors {
        let clean = sanitize_entry_name(&v.name);
        assert_eq!(
            check_entry_name(&clean, true),
            Ok(()),
            "{:?} -> {clean:?}",
            v.name
        );
    }
}

#[test]
fn listable_names_drop_only_impossible_posix_names() {
    for bad in ["", ".", "..", "../x", "a/b", "/etc/passwd", "nul\0byte"] {
        assert!(!is_listable_name(bad), "{bad:?}");
    }
    // Legal on a Linux host: listed, and rejected only where a copy lands.
    for ok in ["a\\b", "..\\..\\x.bat", "CON", "tab\there", "x.txt"] {
        assert!(is_listable_name(ok), "{ok:?}");
    }
}

#[test]
fn retain_listable_drops_forged_rows() {
    let entry = |name: &str| FileEntry {
        name: name.to_string(),
        path: format!("/d/{name}"),
        ..FileEntry::default()
    };
    let kept = retain_listable(
        vec![
            entry("ok.txt"),
            entry("../../.zshrc"),
            entry(".."),
            entry("a\\b"),
        ],
        "test",
    );
    let names: Vec<&str> = kept.iter().map(|e| e.name.as_str()).collect();
    assert_eq!(names, ["ok.txt", "a\\b"]);
}

#[test]
fn download_destination_refuses_parent_components() {
    let dir = tempfile::tempdir().expect("tempdir");
    let escape = dir.path().join("sub").join("..").join("..").join("x.txt");
    assert_eq!(
        check_download_destination(&escape.to_string_lossy()),
        Err(DestinationRefusal::NotContained)
    );
    let fine = dir.path().join("x.txt");
    assert_eq!(check_download_destination(&fine.to_string_lossy()), Ok(()));
}

#[cfg(windows)]
#[test]
fn download_destination_refuses_backslash_traversal_on_windows() {
    let dir = tempfile::tempdir().expect("tempdir");
    let joined = format!("{}/..\\..\\x.bat", dir.path().to_string_lossy());
    assert_eq!(
        check_download_destination(&joined),
        Err(DestinationRefusal::NotContained)
    );
    let reserved = format!("{}/CON", dir.path().to_string_lossy());
    assert_eq!(
        check_download_destination(&reserved),
        Err(DestinationRefusal::UnsafeName(
            EntryNameProblem::WindowsReservedName
        ))
    );
}

#[cfg(unix)]
#[test]
fn download_destination_refuses_a_symlink_that_leaves_its_folder() {
    let dir = tempfile::tempdir().expect("tempdir");
    let outside = tempfile::tempdir().expect("tempdir");
    let target = outside.path().join("victim");
    std::fs::write(&target, b"x").expect("write");
    let link = dir.path().join("link");
    std::os::unix::fs::symlink(&target, &link).expect("symlink");
    assert_eq!(
        check_download_destination(&link.to_string_lossy()),
        Err(DestinationRefusal::SymlinkEscapes)
    );

    // A link to a sibling in the same folder stays inside it.
    let sibling = dir.path().join("real");
    std::fs::write(&sibling, b"x").expect("write");
    let inner = dir.path().join("inner");
    std::os::unix::fs::symlink(&sibling, &inner).expect("symlink");
    assert_eq!(check_download_destination(&inner.to_string_lossy()), Ok(()));
}
