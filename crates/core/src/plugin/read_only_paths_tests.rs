//! Read-only filesystem roots, declared as `filesystemReadPaths` (#7698).
//!
//! A `filesystemPaths` root is read-write. A plugin that only reads logs or
//! captures declares its folders as `filesystemReadPaths` instead: the
//! capability bridge reads, stats and lists inside them, and refuses every
//! write (create, truncate, append) there with a permission error. The entry
//! rules, placeholders and load-time protected-folder checks are those of
//! `filesystemPaths`, and the native trust binding and the update access diff
//! name read-only folders on their own.
//!
//! Every test works in temporary folders; nothing here touches the real home.

use std::path::{Path, PathBuf};

use tempfile::TempDir;

use super::access_diff::PluginAccessDiff;
use super::capabilities::{guarded_list_dir, guarded_read_chunk, guarded_stat, guarded_write};
use super::manifest::{parse_manifest, PluginManifest};
use super::native_trust::{ApprovedAccess, NativeTrustSnapshot};
use super::path_placeholders::PlaceholderBases;
use super::protected_locations::{refused_filesystem_paths, ProtectedLocations};
use super::security::{FilesystemAccess, PermissionError, PermissionSet};
use super::{ManifestValidationError, PluginPermission};
use termihub_plugin_api::{PluginStatus, PluginWriteMode};

/// A terminal-backend manifest with the `filesystem` permission and the given
/// `filesystemPaths` / `filesystemReadPaths` JSON arrays (`None` omits the
/// field).
fn manifest(read_write: Option<&str>, read_only: Option<&str>) -> PluginManifest {
    let mut extra = String::new();
    if let Some(paths) = read_write {
        extra.push_str(&format!(r#""filesystemPaths": {paths},"#));
    }
    if let Some(paths) = read_only {
        extra.push_str(&format!(r#""filesystemReadPaths": {paths},"#));
    }
    let json = format!(
        r#"{{
            "id": "ro-test", "name": "Read-only Test", "version": "1.0.0",
            "author": "tester", "description": "d", "license": "MIT",
            "apiVersion": "1.0", "platforms": ["linux", "macos", "windows"],
            "permissions": ["terminal", "filesystem"],
            {extra}
            "extensions": {{ "terminalBackend": {{
                "connectionType": "ro", "displayName": "Ro", "configSchema": {{}}
            }} }}
        }}"#
    );
    parse_manifest(&json).expect("manifest parses")
}

fn json_list(paths: &[&Path]) -> String {
    serde_json::to_string(
        &paths
            .iter()
            .map(|p| p.to_str().unwrap().to_owned())
            .collect::<Vec<_>>(),
    )
    .unwrap()
}

/// A permission set with `filesystem`, the read-write roots `rw` and the
/// read-only roots `ro`.
fn perms(rw: &[&Path], ro: &[&Path]) -> PermissionSet {
    let own = |paths: &[&Path]| -> Vec<String> {
        paths
            .iter()
            .map(|p| p.to_str().unwrap().to_owned())
            .collect()
    };
    PermissionSet::from_scoped_parts(
        [PluginPermission::Terminal, PluginPermission::Filesystem],
        &own(rw),
        &own(ro),
    )
}

/// A temporary folder with a `logs` folder holding `app.log`.
struct Tree {
    tmp: TempDir,
}

impl Tree {
    fn new() -> Self {
        let tree = Self {
            tmp: TempDir::new().unwrap(),
        };
        std::fs::create_dir_all(tree.logs()).unwrap();
        std::fs::write(tree.logs().join("app.log"), b"line one\n").unwrap();
        tree
    }

    fn logs(&self) -> PathBuf {
        self.tmp.path().join("logs")
    }
}

fn read(permissions: &PermissionSet, path: &Path) -> Result<Vec<u8>, PluginStatus> {
    guarded_read_chunk(permissions, path.to_str().unwrap(), 0, 1 << 20).map(|(bytes, _)| bytes)
}

fn write(
    permissions: &PermissionSet,
    path: &Path,
    mode: PluginWriteMode,
) -> Result<(), PluginStatus> {
    guarded_write(permissions, path.to_str().unwrap(), b"written", mode)
}

// --- Manifest ---------------------------------------------------------------

#[test]
fn the_manifest_parses_and_validates_read_only_paths() {
    let m = manifest(None, Some(r#"["/var/log/app", "${home}/captures"]"#));
    assert_eq!(
        m.filesystem_read_paths,
        ["/var/log/app", "${home}/captures"]
    );
    assert!(m.filesystem_paths.is_empty());
    m.validate().expect("valid read-only entries");
}

#[test]
fn a_manifest_without_read_only_paths_serialises_without_the_field() {
    let m = manifest(Some(r#"["/var/log/app"]"#), None);
    assert!(m.filesystem_read_paths.is_empty());
    let json = serde_json::to_value(&m).unwrap();
    assert!(json.get("filesystemReadPaths").is_none(), "{json}");
}

#[test]
fn read_only_entries_follow_the_filesystem_paths_rules() {
    for bad in [
        r#"[""]"#,
        r#"["relative/logs"]"#,
        r#"["/"]"#,
        r#"["/var/../etc"]"#,
        r#"["${nope}/logs"]"#,
    ] {
        match manifest(None, Some(bad)).validate() {
            Err(ManifestValidationError::InvalidFilesystemPath { field, .. }) => {
                assert_eq!(field, "filesystemReadPaths", "{bad}");
            }
            other => panic!("{bad} must be refused: {other:?}"),
        }
    }
    let err = manifest(None, Some(r#"["relative"]"#))
        .validate()
        .unwrap_err();
    assert!(
        err.to_string().contains("`filesystemReadPaths`"),
        "the error names the field: {err}"
    );
}

// --- Permission consistency ---------------------------------------------------

#[test]
fn read_only_paths_alone_satisfy_the_filesystem_permission() {
    let tree = Tree::new();
    let m = manifest(None, Some(&json_list(&[&tree.logs()])));
    PermissionSet::from_manifest(&m)
        .check_consistency(&m.extensions)
        .expect("filesystem with only read-only paths is consistent");
}

#[test]
fn read_only_paths_without_the_filesystem_permission_are_refused() {
    let tree = Tree::new();
    let set = PermissionSet::from_scoped_parts(
        [PluginPermission::Terminal],
        &[],
        &[tree.logs().to_str().unwrap().to_owned()],
    );
    let m = manifest(None, None);
    assert_eq!(
        set.check_consistency(&m.extensions),
        Err(PermissionError::PathsWithoutFilesystem)
    );
}

#[test]
fn an_invalid_read_only_entry_that_skipped_validation_fails_the_load() {
    let set = PermissionSet::from_scoped_parts(
        [PluginPermission::Terminal, PluginPermission::Filesystem],
        &[],
        &["relative".to_owned()],
    );
    let m = manifest(None, None);
    assert!(matches!(
        set.check_consistency(&m.extensions),
        Err(PermissionError::InvalidFilesystemPath { .. })
    ));
    assert!(set.filesystem().roots().is_empty());
}

// --- Scope checks ---------------------------------------------------------------

#[test]
fn reading_inside_a_read_only_root_is_allowed() {
    let tree = Tree::new();
    let set = perms(&[], &[&tree.logs()]);
    let file = tree.logs().join("app.log");
    assert!(set.check_path(&file).is_ok());
    assert!(set.check_path_for(&file, FilesystemAccess::Read).is_ok());
    assert_eq!(set.filesystem().read_only_roots(), [tree.logs()]);
    assert!(set.filesystem().roots().contains(&tree.logs()));
}

#[test]
fn writing_inside_a_read_only_root_is_refused() {
    let tree = Tree::new();
    let set = perms(&[], &[&tree.logs()]);
    for target in [
        tree.logs().join("app.log"),
        tree.logs().join("new.log"),
        tree.logs().join("sub").join("deeper.log"),
        tree.logs(),
    ] {
        assert!(
            matches!(
                set.check_path_for(&target, FilesystemAccess::Write),
                Err(PermissionError::ReadOnlyPath { .. })
            ),
            "{} must be read-only",
            target.display()
        );
    }
}

#[test]
fn writing_outside_every_root_is_still_out_of_scope() {
    let tree = Tree::new();
    let set = perms(&[], &[&tree.logs()]);
    let outside = tree.tmp.path().join("elsewhere.txt");
    assert!(matches!(
        set.check_path_for(&outside, FilesystemAccess::Write),
        Err(PermissionError::PathOutsideScope { .. })
    ));
    assert!(matches!(
        set.check_path_for(&outside, FilesystemAccess::Read),
        Err(PermissionError::PathOutsideScope { .. })
    ));
}

#[test]
fn a_read_write_root_inside_a_read_only_root_stays_writable() {
    let tree = Tree::new();
    let out = tree.logs().join("exports");
    std::fs::create_dir_all(&out).unwrap();
    let set = perms(&[&out], &[&tree.logs()]);
    assert!(set
        .check_path_for(&out.join("report.csv"), FilesystemAccess::Write)
        .is_ok());
    assert!(matches!(
        set.check_path_for(&tree.logs().join("app.log"), FilesystemAccess::Write),
        Err(PermissionError::ReadOnlyPath { .. })
    ));
}

#[test]
fn a_read_only_root_inside_a_read_write_root_is_writable_through_the_wider_grant() {
    let tree = Tree::new();
    let inner = tree.logs().join("archive");
    std::fs::create_dir_all(&inner).unwrap();
    let set = perms(&[&tree.logs()], &[&inner]);
    assert!(set
        .check_path_for(&inner.join("old.log"), FilesystemAccess::Write)
        .is_ok());
}

#[cfg(unix)]
#[test]
fn a_symlink_from_a_read_write_root_into_a_read_only_root_cannot_write_there() {
    let tree = Tree::new();
    let rw = tree.tmp.path().join("scratch");
    std::fs::create_dir_all(&rw).unwrap();
    std::os::unix::fs::symlink(tree.logs(), rw.join("link")).unwrap();
    let set = perms(&[&rw], &[&tree.logs()]);
    // The link resolves into the read-only root, outside the read-write one.
    assert!(matches!(
        set.check_path_for(&rw.join("link").join("app.log"), FilesystemAccess::Write),
        Err(PermissionError::ReadOnlyPath { .. })
    ));
}

// --- Capability bridge ----------------------------------------------------------

#[test]
fn the_bridge_reads_stats_and_lists_a_read_only_root() {
    let tree = Tree::new();
    let set = perms(&[], &[&tree.logs()]);
    assert_eq!(
        read(&set, &tree.logs().join("app.log")).unwrap(),
        b"line one\n"
    );
    let meta = guarded_stat(&set, tree.logs().join("app.log").to_str().unwrap()).unwrap();
    assert!(meta.exists && !meta.is_dir);
    assert_eq!(
        guarded_list_dir(&set, tree.logs().to_str().unwrap()).unwrap(),
        ["app.log"]
    );
}

#[test]
fn every_bridge_write_into_a_read_only_root_is_a_permission_denial() {
    let tree = Tree::new();
    let set = perms(&[], &[&tree.logs()]);
    let existing = tree.logs().join("app.log");
    let fresh = tree.logs().join("fresh.log");
    for (target, mode) in [
        (&existing, PluginWriteMode::Truncate),
        (&existing, PluginWriteMode::Append),
        (&fresh, PluginWriteMode::CreateNew),
        (&fresh, PluginWriteMode::Truncate),
    ] {
        assert_eq!(
            write(&set, target, mode),
            Err(PluginStatus::PermissionDenied),
            "{} {mode:?}",
            target.display()
        );
    }
    assert_eq!(
        std::fs::read(&existing).unwrap(),
        b"line one\n",
        "unchanged"
    );
    assert!(!fresh.exists(), "nothing was created");
}

#[test]
fn the_bridge_still_writes_into_a_read_write_root_next_to_a_read_only_one() {
    let tree = Tree::new();
    let rw = tree.tmp.path().join("out");
    std::fs::create_dir_all(&rw).unwrap();
    let set = perms(&[&rw], &[&tree.logs()]);
    write(&set, &rw.join("a.txt"), PluginWriteMode::Truncate).unwrap();
    assert_eq!(std::fs::read(rw.join("a.txt")).unwrap(), b"written");
}

// --- Load-time protected-folder checks --------------------------------------------

#[test]
fn the_protected_folder_checks_apply_to_read_only_roots() {
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home").join("alice");
    let ssh = home.join(".ssh");
    std::fs::create_dir_all(&ssh).unwrap();
    let app = home.join(".config").join("termihub");
    std::fs::create_dir_all(&app).unwrap();
    let locations = ProtectedLocations::new(Some(&home), None);
    for (root, reason) in [
        (home.clone(), "home folder"),
        (tmp.path().to_path_buf(), "home folder"),
        (app.clone(), "termiHub's own"),
        (ssh.clone(), "run as code"),
    ] {
        let set = perms(&[], &[&root]);
        match set.check_protected_folders_with(Some(&home), &[&app], &locations) {
            Err(PermissionError::OverBroadFilesystemPath {
                reason: got, path, ..
            }) => {
                assert!(got.contains(reason), "{}: {got}", root.display());
                assert_eq!(path, root.to_str().unwrap());
            }
            other => panic!("{} must be refused: {other:?}", root.display()),
        }
    }
}

#[test]
fn the_install_preview_lists_refused_read_only_entries() {
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home").join("alice");
    std::fs::create_dir_all(home.join(".ssh")).unwrap();
    let plugins = home.join(".config").join("termihub").join("plugins");
    std::fs::create_dir_all(&plugins).unwrap();
    let fine = tmp.path().join("logs");
    std::fs::create_dir_all(&fine).unwrap();
    let ssh = home.join(".ssh");
    let m = manifest(None, Some(&json_list(&[&fine, &ssh])));
    let refused = refused_filesystem_paths(
        &m,
        &plugins,
        Some(&home),
        &ProtectedLocations::new(Some(&home), None),
    );
    assert_eq!(refused.len(), 1, "{refused:?}");
    assert_eq!(refused[0].declared, ssh.to_str().unwrap());
}

// --- Native trust binding and the update access diff -------------------------------

fn bases() -> PlaceholderBases {
    PlaceholderBases::new(Some("/home/alice"), Some("/home/alice/.config"))
}

#[test]
fn trust_binds_read_only_folders_on_their_own() {
    let m = manifest(
        Some(r#"["/srv/out"]"#),
        Some(r#"["${home}/logs/", "/var/log/app"]"#),
    );
    let access = ApprovedAccess::from_manifest_with_bases(&m, &bases());
    assert_eq!(access.filesystem_paths, ["/srv/out"]);
    assert_eq!(
        access.filesystem_read_paths,
        ["/home/alice/logs", "/var/log/app"]
    );
    let added = access.added_since(None);
    assert!(added.contains(&"/srv/out".to_owned()), "{added:?}");
    assert!(
        added.contains(&"/var/log/app (read-only)".to_owned()),
        "{added:?}"
    );
}

#[test]
fn turning_a_read_only_folder_read_write_asks_again() {
    let before = manifest(None, Some(r#"["/var/log/app"]"#));
    let after = manifest(Some(r#"["/var/log/app"]"#), None);
    let approved = ApprovedAccess::from_manifest_with_bases(&before, &bases());
    let now = ApprovedAccess::from_manifest_with_bases(&after, &bases());
    assert_eq!(now.added_since(Some(&approved)), ["/var/log/app"]);
    let diff = PluginAccessDiff::between_with_bases(&before, &after, &bases());
    assert!(diff.adds_access());
    assert_eq!(diff.added.filesystem_paths[0].folder, "/var/log/app");
    assert_eq!(diff.removed.filesystem_read_paths[0].folder, "/var/log/app");
}

#[test]
fn the_access_diff_lists_added_read_only_folders() {
    let before = manifest(Some(r#"["/srv/out"]"#), None);
    let after = manifest(Some(r#"["/srv/out"]"#), Some(r#"["${home}/logs"]"#));
    let diff = PluginAccessDiff::between_with_bases(&before, &after, &bases());
    assert!(diff.adds_access());
    assert!(diff.added.filesystem_paths.is_empty());
    assert_eq!(diff.added.filesystem_read_paths.len(), 1);
    assert_eq!(diff.added.filesystem_read_paths[0].declared, "${home}/logs");
    assert_eq!(
        diff.added.filesystem_read_paths[0].folder,
        "/home/alice/logs"
    );
}

#[test]
fn the_trust_digest_of_a_manifest_without_read_only_paths_is_unchanged() {
    // An existing acknowledgment must keep matching: the canonical document of
    // a manifest without `filesystemReadPaths` carries no trace of the field.
    let m = manifest(Some(r#"["/srv/out"]"#), None);
    let access = ApprovedAccess::from_manifest_with_bases(&m, &bases());
    let json = serde_json::to_value(&access).unwrap();
    assert!(json.get("filesystemReadPaths").is_none(), "{json}");
    let with_ro = manifest(Some(r#"["/srv/out"]"#), Some(r#"["/var/log/app"]"#));
    assert_ne!(
        NativeTrustSnapshot::with_bases("sha256:00", &m, &bases()).access_digest,
        NativeTrustSnapshot::with_bases("sha256:00", &with_ro, &bases()).access_digest,
        "a read-only folder is part of the trusted access"
    );
}
