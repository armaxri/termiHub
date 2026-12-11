//! Thunar's `uca.xml` is the user's file: termiHub never rebuilds it from a
//! document it could not read completely (REL-23, #7316). Every test works in
//! a throwaway directory, never in the real `~/.config/Thunar`.

use super::*;

const PREFIX: &str = "termihub-";

const FOREIGN: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<actions>
<!-- my own -->
<action>
	<icon>utilities-terminal</icon>
	<name>Open Terminal Here</name>
	<unique-id>1616000000000000-1</unique-id>
	<command>exo-open --working-directory %f --launch TerminalEmulator</command>
	<description>Foreign action</description>
	<patterns>*</patterns>
	<directories/>
</action>
</actions>
"#;

fn ours() -> Vec<Action> {
    vec![Action {
        name: "Open in termiHub".to_string(),
        unique_id: format!("{PREFIX}open"),
        command: "/opt/termihub/termiHub spawn --entry-id open --location %f".to_string(),
        directories: true,
        other_files: false,
    }]
}

/// A scratch `Thunar/uca.xml` holding `content`.
fn uca_with(content: &[u8]) -> (tempfile::TempDir, std::path::PathBuf) {
    let dir = tempfile::tempdir().expect("scratch dir");
    let path = dir.path().join("uca.xml");
    std::fs::write(&path, content).expect("write fixture");
    (dir, path)
}

/// Register: plan, then write. What the Linux registrar does.
fn register(path: &Path) -> Result<()> {
    let xml = plan(path, &ours(), PREFIX)?;
    write(path, &xml)
}

/// The names left in the scratch directory: no temporary file may stay behind.
fn files_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .expect("list scratch dir")
        .map(|entry| {
            entry
                .expect("entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    names.sort();
    names
}

#[test]
fn a_missing_file_starts_a_fresh_document() {
    let dir = tempfile::tempdir().expect("scratch dir");
    let path = dir.path().join("uca.xml");
    register(&path).expect("register");
    let content = std::fs::read_to_string(&path).expect("read back");
    assert!(content.contains("<unique-id>termihub-open</unique-id>"));
    assert_eq!(files_in(dir.path()), ["uca.xml"]);
}

#[test]
fn the_users_actions_and_comments_are_kept() {
    let (_dir, path) = uca_with(FOREIGN.as_bytes());
    register(&path).expect("register");
    let content = std::fs::read_to_string(&path).expect("read back");
    assert!(content.contains("<!-- my own -->"));
    assert!(content.contains("<unique-id>1616000000000000-1</unique-id>"));
    assert!(content.contains("<unique-id>termihub-open</unique-id>"));

    strip(&path, PREFIX).expect("strip");
    let content = std::fs::read_to_string(&path).expect("read back");
    assert!(content.contains("Open Terminal Here"));
    assert!(!content.contains("termihub-open"));
}

#[test]
fn a_latin1_file_is_refused_and_left_untouched() {
    // "Öffnen" saved in Latin-1: 0xD6 is not valid UTF-8.
    let latin1 = FOREIGN
        .replace("Open Terminal Here", "\u{0}ffnen")
        .into_bytes();
    let latin1: Vec<u8> = latin1
        .iter()
        .map(|&b| if b == 0 { 0xD6 } else { b })
        .collect();
    assert!(String::from_utf8(latin1.clone()).is_err());
    let (dir, path) = uca_with(&latin1);

    let error = register(&path).expect_err("a Latin-1 file must be refused");
    assert!(format!("{error:#}").contains("not UTF-8"), "{error:#}");
    assert_eq!(std::fs::read(&path).expect("read back"), latin1);

    // Unregistering does not touch it either.
    assert!(strip(&path, PREFIX).is_err());
    assert_eq!(std::fs::read(&path).expect("read back"), latin1);
    assert_eq!(files_in(dir.path()), ["uca.xml"]);
}

#[test]
fn a_truncated_file_is_refused_and_left_untouched() {
    let complete = FOREIGN
        .trim_end()
        .strip_suffix("</actions>")
        .expect("fixture");
    for truncated in [
        // The document ends before </actions>.
        complete.to_string(),
        // Cut inside an action.
        FOREIGN[..FOREIGN.find("<command>").expect("fixture")].to_string(),
        // Cut inside a tag.
        FOREIGN[..FOREIGN.find("unique-id>").expect("fixture") + 4].to_string(),
    ] {
        let (_dir, path) = uca_with(truncated.as_bytes());
        let error = register(&path).expect_err("an incomplete file must be refused");
        assert!(
            format!("{error:#}").contains("left it unchanged"),
            "{error:#}"
        );
        assert_eq!(
            std::fs::read_to_string(&path).expect("read back"),
            truncated,
            "the incomplete file must stay as it was"
        );
    }
}

#[test]
fn a_file_that_is_no_actions_document_is_refused() {
    for other in [
        "<?xml version=\"1.0\"?>\n<menu><action><name>x</name></action></menu>\n",
        "just some notes\n",
        "<?xml version=\"1.0\"?>\n<actions><action></actions>\n",
    ] {
        let (_dir, path) = uca_with(other.as_bytes());
        assert!(register(&path).is_err(), "{other:?} must be refused");
        assert_eq!(std::fs::read_to_string(&path).expect("read back"), other);
    }
}

#[test]
fn an_empty_file_and_an_empty_root_are_valid_starts() {
    for empty in ["", "  \n", "<?xml version=\"1.0\"?>\n<actions/>\n"] {
        let (_dir, path) = uca_with(empty.as_bytes());
        register(&path).expect("register");
        let content = std::fs::read_to_string(&path).expect("read back");
        assert!(
            content.contains("<unique-id>termihub-open</unique-id>"),
            "{empty:?}"
        );
        assert!(content.trim_end().ends_with("</actions>"), "{empty:?}");
    }
}

#[test]
fn stripping_a_file_without_termihub_actions_writes_nothing() {
    let (_dir, path) = uca_with(FOREIGN.as_bytes());
    let before = std::fs::metadata(&path)
        .expect("stat")
        .modified()
        .expect("mtime");
    strip(&path, PREFIX).expect("strip");
    assert_eq!(std::fs::read_to_string(&path).expect("read back"), FOREIGN);
    let after = std::fs::metadata(&path)
        .expect("stat")
        .modified()
        .expect("mtime");
    assert_eq!(before, after);

    let dir = tempfile::tempdir().expect("scratch dir");
    strip(&dir.path().join("uca.xml"), PREFIX).expect("a missing file is fine");
    assert!(files_in(dir.path()).is_empty());
}

#[cfg(unix)]
#[test]
fn the_file_keeps_its_mode() {
    use std::os::unix::fs::PermissionsExt;

    let (_dir, path) = uca_with(FOREIGN.as_bytes());
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o640)).expect("chmod");
    register(&path).expect("register");
    let mode = std::fs::metadata(&path).expect("stat").permissions().mode() & 0o777;
    assert_eq!(mode, 0o640);
}

#[cfg(unix)]
#[test]
fn a_symlinked_file_stays_a_symlink() {
    let dir = tempfile::tempdir().expect("scratch dir");
    let dotfiles = dir.path().join("dotfiles");
    let config = dir.path().join("config");
    std::fs::create_dir_all(&dotfiles).expect("mkdir");
    std::fs::create_dir_all(&config).expect("mkdir");
    let real = dotfiles.join("uca.xml");
    std::fs::write(&real, FOREIGN).expect("write fixture");
    let link = config.join("uca.xml");
    std::os::unix::fs::symlink(&real, &link).expect("symlink");

    register(&link).expect("register");

    assert!(std::fs::symlink_metadata(&link)
        .expect("lstat")
        .file_type()
        .is_symlink());
    let content = std::fs::read_to_string(&real).expect("read back");
    assert!(content.contains("Open Terminal Here"));
    assert!(content.contains("termihub-open"));
}

#[cfg(unix)]
#[test]
fn an_unreadable_file_is_refused_not_replaced() {
    use std::os::unix::fs::PermissionsExt;

    let (_dir, path) = uca_with(FOREIGN.as_bytes());
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o000)).expect("chmod");
    if std::fs::read(&path).is_ok() {
        // Running as root: the mode does not keep anyone out.
        return;
    }
    let error = register(&path).expect_err("an unreadable file must be refused");
    assert!(format!("{error:#}").contains("could not read"), "{error:#}");
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).expect("chmod");
    assert_eq!(std::fs::read_to_string(&path).expect("read back"), FOREIGN);
}
