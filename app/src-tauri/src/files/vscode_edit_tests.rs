//! "Edit in VS Code" for a remote file (#7726): the copy outlives a failed
//! upload, an unchanged copy is not uploaded, a file changed on the server is
//! not overwritten unasked, the upload replaces the file in one step, the copy
//! is owner-only, and a copy left by a quit is swept at the next start.
//!
//! The server is the in-memory SFTP server of `termihub-core`; VS Code itself
//! never runs: a test edits the copy the way VS Code would.

#[cfg(unix)]
use std::path::Path;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use termihub_core::backends::ssh::locking_sftp_test_server::{browser, Disk, SharedDisk};
use termihub_core::backends::ssh::SftpFileBrowser;

use super::*;

const REMOTE: &str = "/etc/nginx/nginx.conf";
const OLD: &[u8] = b"server { listen 80; }\n";
const EDITED: &[u8] = b"server { listen 8080; }\n";

/// A server holding [`OLD`] at [`REMOTE`] that offers posix-rename.
fn disk() -> SharedDisk {
    let mut disk = Disk::default();
    disk.posix_rename = true;
    disk.files.insert(REMOTE.to_string(), OLD.to_vec());
    Arc::new(Mutex::new(disk))
}

fn remote(disk: &SharedDisk) -> Option<Vec<u8>> {
    disk.lock().expect("disk").files.get(REMOTE).cloned()
}

fn writes(disk: &SharedDisk) -> usize {
    disk.lock().expect("disk").writes
}

struct Fixture {
    disk: SharedDisk,
    browser: Arc<SftpFileBrowser>,
    root: PathBuf,
    _tmp: tempfile::TempDir,
}

impl Fixture {
    async fn new() -> Self {
        let disk = disk();
        let browser = browser(&disk).await;
        let tmp = tempfile::tempdir().expect("tempdir");
        let root = tmp.path().join("cache").join("vscode-edit");
        prepare_root(&root, true).expect("prepare the edit folder");
        Self {
            disk,
            browser,
            root,
            _tmp: tmp,
        }
    }

    async fn begin(&self) -> EditSession {
        begin(self.browser.as_ref(), &self.root, REMOTE)
            .await
            .expect("download the copy")
    }
}

/// Edit the copy the way VS Code saves it.
fn edit(session: &EditSession, data: &[u8]) {
    std::fs::write(&session.local_path, data).expect("edit the copy");
}

// --- Defect 1: a failed upload kept nothing ---

#[tokio::test]
async fn a_failed_upload_keeps_the_edited_copy_and_says_where() {
    let f = Fixture::new().await;
    let session = f.begin().await;
    edit(&session, EDITED);
    f.disk.lock().expect("disk").failing_writes = 1;

    let outcome = finish(f.browser.as_ref(), &session, false).await;

    assert!(matches!(outcome, EditOutcome::Failed(_)), "{outcome:?}");
    assert_eq!(
        std::fs::read(&session.local_path).ok().as_deref(),
        Some(EDITED)
    );
    assert_eq!(read_state(&session.dir), Some(EditState::Kept));
    assert!(session.local_path.starts_with(&f.root));
}

#[tokio::test]
async fn a_saved_edit_uploads_and_removes_the_copy() {
    let f = Fixture::new().await;
    let session = f.begin().await;
    edit(&session, EDITED);

    let outcome = finish(f.browser.as_ref(), &session, false).await;

    assert_eq!(outcome, EditOutcome::Saved);
    assert_eq!(remote(&f.disk).as_deref(), Some(EDITED));
    assert!(!session.dir.exists(), "the copy is gone after a save");
}

// --- Defect 2: every close uploaded, over any change on the server ---

#[tokio::test]
async fn an_unchanged_copy_is_not_uploaded() {
    let f = Fixture::new().await;
    let session = f.begin().await;
    let before = writes(&f.disk);

    let outcome = finish(f.browser.as_ref(), &session, false).await;

    assert_eq!(outcome, EditOutcome::Unchanged);
    assert_eq!(writes(&f.disk), before, "nothing was written");
    assert!(!session.dir.exists());
}

#[tokio::test]
async fn a_file_changed_on_the_server_is_not_overwritten_unasked() {
    let f = Fixture::new().await;
    let session = f.begin().await;
    let theirs = b"server { listen 443 ssl; }\n".to_vec();
    f.disk
        .lock()
        .expect("disk")
        .files
        .insert(REMOTE.to_string(), theirs.clone());
    edit(&session, EDITED);

    let outcome = finish(f.browser.as_ref(), &session, false).await;

    assert_eq!(outcome, EditOutcome::Conflict);
    assert_eq!(remote(&f.disk), Some(theirs), "the server's change stays");
    assert_eq!(
        std::fs::read(&session.local_path).ok().as_deref(),
        Some(EDITED)
    );
    assert_eq!(read_state(&session.dir), Some(EditState::Kept));

    // The user chose to overwrite.
    let outcome = finish(f.browser.as_ref(), &session, true).await;
    assert_eq!(outcome, EditOutcome::Saved);
    assert_eq!(remote(&f.disk).as_deref(), Some(EDITED));
}

#[tokio::test]
async fn a_file_deleted_on_the_server_is_a_conflict() {
    let f = Fixture::new().await;
    let session = f.begin().await;
    f.disk.lock().expect("disk").files.remove(REMOTE);
    edit(&session, EDITED);

    let outcome = finish(f.browser.as_ref(), &session, false).await;

    assert_eq!(outcome, EditOutcome::Conflict);
    assert_eq!(remote(&f.disk), None);
}

// --- Defect 3: the upload truncated the file and wrote it in place ---

#[tokio::test]
async fn an_interrupted_upload_leaves_the_server_file_whole() {
    let f = Fixture::new().await;
    let session = f.begin().await;
    edit(&session, EDITED);
    f.disk.lock().expect("disk").failing_writes = 1;

    let _ = finish(f.browser.as_ref(), &session, false).await;

    assert_eq!(remote(&f.disk).as_deref(), Some(OLD), "not truncated");
    let leftovers: Vec<String> = f
        .disk
        .lock()
        .expect("disk")
        .files
        .keys()
        .filter(|p| p.as_str() != REMOTE)
        .cloned()
        .collect();
    assert!(leftovers.is_empty(), "{leftovers:?}");
}

// --- Defect 4: the copy sat in a shared folder, readable by anyone ---

#[cfg(unix)]
#[tokio::test]
async fn the_copy_is_owner_only() {
    use std::os::unix::fs::PermissionsExt;
    let mode = |p: &Path| std::fs::metadata(p).expect("stat").permissions().mode() & 0o777;
    let f = Fixture::new().await;

    let session = f.begin().await;

    assert_eq!(mode(&f.root), 0o700);
    assert_eq!(mode(&session.dir), 0o700);
    assert_eq!(mode(&session.local_path), 0o600);
}

#[cfg(unix)]
#[test]
fn an_edit_folder_that_is_a_symlink_is_refused() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let elsewhere = tmp.path().join("planted");
    std::fs::create_dir(&elsewhere).expect("mkdir");
    let root = tmp.path().join("vscode-edit");
    std::os::unix::fs::symlink(&elsewhere, &root).expect("symlink");

    assert!(prepare_root(&root, true).is_err());
}

#[test]
fn the_installed_edit_folder_is_never_the_shared_temp_folder() {
    use crate::utils::app_dirs::vscode_edit_dir;
    use crate::utils::portable::AppMode;

    let shared = std::env::temp_dir().join("termihub-edit");
    assert_ne!(vscode_edit_dir(&AppMode::Installed, None), shared);
    assert_eq!(
        vscode_edit_dir(&AppMode::Installed, Some(PathBuf::from("/os/cache"))),
        PathBuf::from("/os/cache/termihub/vscode-edit")
    );
}

// --- Defect 5: a quit while VS Code was open leaked the copy for good ---

#[tokio::test]
async fn the_start_sweep_removes_abandoned_copies_and_keeps_unsaved_edits() {
    let f = Fixture::new().await;
    let untouched = f.begin().await;
    let edited = f.begin().await;
    edit(&edited, EDITED);
    let failed = f.begin().await;
    edit(&failed, EDITED);
    f.disk.lock().expect("disk").failing_writes = 1;
    let _ = finish(f.browser.as_ref(), &failed, false).await;
    let stray = f.root.join("half-made");
    std::fs::create_dir(&stray).expect("mkdir");

    // A later process: the one that began the edits is gone.
    let report = sweep(&f.root, std::process::id().wrapping_add(1), |_| false);

    assert!(!untouched.dir.exists(), "an unchanged copy is removed");
    assert!(!stray.exists(), "a folder without a record is removed");
    assert!(failed.local_path.exists(), "a failed upload is kept");
    assert!(edited.local_path.exists(), "an edit never uploaded is kept");
    assert_eq!(read_state(&edited.dir), Some(EditState::Kept));
    let mut kept = report.kept.clone();
    kept.sort();
    let mut expected = vec![edited.local_path.clone(), failed.local_path.clone()];
    expected.sort();
    assert_eq!(kept, expected);
}

#[tokio::test]
async fn the_start_sweep_leaves_another_running_instance_alone() {
    let f = Fixture::new().await;
    let session = f.begin().await;

    let report = sweep(&f.root, std::process::id().wrapping_add(1), |_| true);

    assert!(session.local_path.exists());
    assert!(report.kept.is_empty());
}
