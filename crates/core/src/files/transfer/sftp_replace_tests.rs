//! An upload over an existing file never destroys it before the new one has
//! fully arrived (#7299): it writes a partial beside it and moves that over
//! the destination with `posix-rename@openssh.com`. Where that is not
//! possible it writes in place, says so, and a cancel still leaves the
//! user's file where it is.

use std::sync::Mutex;
use std::time::Duration;

use super::*;
use crate::backends::ssh::locking_sftp_test_server::{browser, Disk, SharedDisk};
use crate::files::transfer::TransferStateTag;

const REMOTE: &str = "/srv/data.bin";
const OLD: &[u8] = b"the original contents";

/// A server holding [`OLD`] at [`REMOTE`] and offering posix-rename, changed
/// by `setup`.
fn disk(setup: impl FnOnce(&mut Disk)) -> SharedDisk {
    let mut disk = Disk::default();
    disk.posix_rename = true;
    disk.files.insert(REMOTE.to_string(), OLD.to_vec());
    setup(&mut disk);
    Arc::new(Mutex::new(disk))
}

fn content(len: usize) -> Vec<u8> {
    (0..len).map(|i| (i % 251) as u8).collect()
}

/// The partials left on the server.
fn partials(disk: &SharedDisk) -> Vec<String> {
    let disk = disk.lock().expect("disk");
    disk.files
        .keys()
        .filter(|p| p.ends_with(".termihub-part"))
        .cloned()
        .collect()
}

/// An upload of `data` to [`REMOTE`] running on its own task.
struct Upload {
    registry: TransferRegistry,
    handle: Arc<TransferHandle>,
    gave_up: Arc<Mutex<bool>>,
    task: tokio::task::JoinHandle<()>,
    _dir: tempfile::TempDir,
}

impl Upload {
    async fn start(disk: &SharedDisk, data: &[u8]) -> Self {
        let dir = tempfile::tempdir().expect("tempdir");
        let local = dir.path().join("data.bin");
        std::fs::write(&local, data).expect("write");
        let registry = TransferRegistry::new();
        let handle = registry.enqueue(
            "t7299",
            "s",
            TransferDirection::Upload,
            "data.bin",
            REMOTE,
            data.len() as u64,
        );
        let gave_up = Arc::new(Mutex::new(false));
        let failed = gave_up.clone();
        let sink: ProgressSink = Arc::new(move |p| {
            if p.phase == TransferPhase::Error {
                *failed.lock().expect("flag") = true;
            }
        });
        let task = tokio::spawn(run_sftp_transfer(
            browser(disk).await,
            TransferDirection::Upload,
            REMOTE.to_string(),
            local.to_string_lossy().into_owned(),
            handle.clone(),
            registry.clone(),
            sink,
            DEFAULT_RESUME_MODE,
            0,
        ));
        Self {
            registry,
            handle,
            gave_up,
            task,
            _dir: dir,
        }
    }

    /// A remote→remote copy of `data` from a server of its own onto
    /// [`REMOTE`] on `dst`.
    async fn copy(dst: &SharedDisk, data: &[u8]) -> Self {
        use crate::files::transfer::remote_copy::{run_remote_copy, RemoteCopyEndpoint};
        let src = disk(|d| {
            d.files.insert(REMOTE.to_string(), data.to_vec());
        });
        let registry = TransferRegistry::new();
        let handle = registry.enqueue(
            "t7299",
            "s",
            TransferDirection::Upload,
            "data.bin",
            REMOTE,
            data.len() as u64,
        );
        let gave_up = Arc::new(Mutex::new(false));
        let failed = gave_up.clone();
        let sink: ProgressSink = Arc::new(move |p| {
            if p.phase == TransferPhase::Error {
                *failed.lock().expect("flag") = true;
            }
        });
        let task = tokio::spawn(run_remote_copy(
            RemoteCopyEndpoint::Sftp(browser(&src).await),
            RemoteCopyEndpoint::Sftp(browser(dst).await),
            REMOTE.to_string(),
            REMOTE.to_string(),
            handle.clone(),
            registry.clone(),
            sink,
            DEFAULT_RESUME_MODE,
            0,
        ));
        Self {
            registry,
            handle,
            gave_up,
            task,
            _dir: tempfile::tempdir().expect("tempdir"),
        }
    }

    /// Wait until the upload has ended (or given up), failing after 30 s.
    async fn end(self) -> TransferStateTag {
        let ended = async {
            loop {
                if self.task.is_finished() || *self.gave_up.lock().expect("flag") {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(30), ended)
            .await
            .expect("the upload ends");
        self.handle.state().tag()
    }
}

/// Wait until `check` holds, failing after 10 s.
async fn until(what: &str, check: impl Fn() -> bool) {
    let waited = async {
        while !check() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(10), waited)
        .await
        .unwrap_or_else(|_| panic!("timed out waiting for {what}"));
}

/// Start an upload that the server holds mid-write, cancel it, let it go.
async fn cancel_mid_write(disk: &SharedDisk) -> Upload {
    disk.lock().expect("disk").hold_writes = true;
    let upload = Upload::start(disk, &content(8_000_000)).await;
    until("the first write", || disk.lock().expect("disk").writes > 0).await;
    assert!(upload.registry.cancel("t7299"));
    // Held long enough for the executor to see the cancel first.
    let released = disk.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(700)).await;
        released.lock().expect("disk").hold_writes = false;
    });
    upload
}

#[tokio::test]
async fn replace_then_cancel_keeps_the_original() {
    let disk = disk(|_| {});
    let upload = cancel_mid_write(&disk).await;
    assert!(!upload.handle.snapshot().in_place);

    assert_eq!(upload.end().await, TransferStateTag::Cancelled);
    assert_eq!(disk.lock().expect("disk").files.get(REMOTE).unwrap(), OLD);
    until("the partial is removed", || partials(&disk).is_empty()).await;
}

#[tokio::test]
async fn a_completed_replace_moves_the_partial_over_and_keeps_the_mode() {
    let disk = disk(|d| {
        d.modes.insert(REMOTE.to_string(), 0o600);
    });
    let data = content(600_000);

    let upload = Upload::start(&disk, &data).await;
    assert_eq!(upload.end().await, TransferStateTag::Completed);

    let disk = disk.lock().expect("disk");
    assert!(disk.files.get(REMOTE).unwrap() == &data);
    assert_eq!(disk.modes.get(REMOTE), Some(&0o600));
    assert_eq!(disk.renames.len(), 1, "one atomic replace");
    assert_eq!(
        disk.renames[0].0, "/srv/.data.bin.t7299.termihub-part",
        "the partial is a hidden sibling"
    );
    assert!(!disk.files.keys().any(|p| p.ends_with(".termihub-part")));
}

#[tokio::test]
async fn a_failed_replace_leaves_the_original() {
    let disk = disk(|d| d.failing_closes = usize::MAX);
    let upload = Upload::start(&disk, &content(1000)).await;
    upload.end().await;
    assert_eq!(disk.lock().expect("disk").files.get(REMOTE).unwrap(), OLD);
}

#[tokio::test]
async fn a_fresh_upload_cancelled_leaves_nothing_behind() {
    let disk = disk(|d| {
        d.files.clear();
    });
    let upload = cancel_mid_write(&disk).await;
    assert_eq!(upload.end().await, TransferStateTag::Cancelled);
    until("the partial is removed", || {
        disk.lock().expect("disk").files.is_empty()
    })
    .await;
}

/// Without a way to replace the file in one step, the upload writes in place,
/// is flagged so, and a cancel does not delete the user's file.
async fn in_place_upload(setup: impl FnOnce(&mut Disk)) {
    let disk = disk(setup);
    let upload = cancel_mid_write(&disk).await;
    until("the upload is planned", || {
        upload.handle.snapshot().in_place
    })
    .await;

    assert_eq!(upload.end().await, TransferStateTag::Cancelled);
    let disk = disk.lock().expect("disk");
    assert!(
        disk.files.contains_key(REMOTE),
        "the original is not deleted"
    );
    assert!(disk.renames.is_empty());
    assert!(!disk.files.keys().any(|p| p.ends_with(".termihub-part")));
}

#[tokio::test]
async fn without_posix_rename_the_upload_writes_in_place() {
    in_place_upload(|d| d.posix_rename = false).await;
}

#[tokio::test]
async fn a_symlinked_destination_is_written_in_place() {
    in_place_upload(|d| {
        d.symlinks.insert(REMOTE.to_string());
    })
    .await;
}

#[tokio::test]
async fn a_hard_linked_destination_is_written_in_place() {
    in_place_upload(|d| {
        d.links.insert(REMOTE.to_string(), 2);
    })
    .await;
}

#[tokio::test]
async fn an_in_place_upload_completes_over_the_destination() {
    let disk = disk(|d| d.posix_rename = false);
    let data = content(1000);
    let upload = Upload::start(&disk, &data).await;
    assert_eq!(upload.end().await, TransferStateTag::Completed);
    assert!(disk.lock().expect("disk").files.get(REMOTE).unwrap() == &data);
}

#[tokio::test]
async fn a_copy_onto_an_existing_file_cancelled_keeps_it() {
    let dst = disk(|d| d.hold_writes = true);
    let copy = Upload::copy(&dst, &content(8_000_000)).await;
    until("the first write", || dst.lock().expect("disk").writes > 0).await;
    assert!(!copy.handle.snapshot().in_place);
    assert!(copy.registry.cancel("t7299"));
    let released = dst.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(700)).await;
        released.lock().expect("disk").hold_writes = false;
    });

    assert_eq!(copy.end().await, TransferStateTag::Cancelled);
    assert_eq!(dst.lock().expect("disk").files.get(REMOTE).unwrap(), OLD);
    until("the partial is removed", || partials(&dst).is_empty()).await;
}

#[tokio::test]
async fn a_completed_copy_replaces_the_destination_in_one_step() {
    let dst = disk(|_| {});
    let data = content(600_000);
    let copy = Upload::copy(&dst, &data).await;
    assert_eq!(copy.end().await, TransferStateTag::Completed);
    let dst = dst.lock().expect("disk");
    assert!(dst.files.get(REMOTE).unwrap() == &data);
    assert_eq!(dst.renames.len(), 1);
    assert!(!dst.files.keys().any(|p| p.ends_with(".termihub-part")));
}

#[tokio::test]
async fn an_in_place_copy_cancelled_keeps_the_destination() {
    let dst = disk(|d| {
        d.posix_rename = false;
        d.hold_writes = true;
    });
    let copy = Upload::copy(&dst, &content(8_000_000)).await;
    until("the first write", || dst.lock().expect("disk").writes > 0).await;
    assert!(copy.handle.snapshot().in_place);
    assert!(copy.registry.cancel("t7299"));
    dst.lock().expect("disk").hold_writes = false;

    assert_eq!(copy.end().await, TransferStateTag::Cancelled);
    assert!(dst.lock().expect("disk").files.contains_key(REMOTE));
}
