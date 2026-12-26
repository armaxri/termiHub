//! An upload over an existing container file never destroys it before the
//! new one has fully arrived (#7360): it writes a partial beside it and moves
//! that over the destination with `mv -f`. Where that is not possible it
//! writes in place, says so, and a cancel still leaves the user's file where
//! it is.
//!
//! The container is [`HostExec`]: the executor's real commands, run on the
//! host against a scratch folder that stands in for the container's disk.

use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use super::*;
use crate::backends::docker::HostExec;
use crate::files::transfer::remote_copy::DEFAULT_RESUME_MODE;
use crate::files::transfer::remote_copy::{run_remote_copy, RemoteCopyEndpoint};
use crate::files::transfer::TransferStateTag;

const OLD: &[u8] = b"the original contents";

/// A scratch "container" folder holding [`OLD`] at `data.bin`.
struct Disk {
    dir: tempfile::TempDir,
    exec: Arc<HostExec>,
}

impl Disk {
    fn new() -> Self {
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::write(dir.path().join("data.bin"), OLD).expect("seed");
        Self {
            dir,
            exec: Arc::new(HostExec::default()),
        }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.dir.path().join(name)
    }

    /// The destination every test writes.
    fn dest(&self) -> String {
        self.path("data.bin").to_string_lossy().into_owned()
    }

    fn target(&self) -> DockerTransferTarget {
        DockerTransferTarget::with_exec("c7360", self.exec.clone())
    }

    fn read(&self, name: &str) -> Vec<u8> {
        std::fs::read(self.path(name)).expect("read")
    }

    /// The partials left in the folder.
    fn partials(&self) -> Vec<String> {
        std::fs::read_dir(self.dir.path())
            .expect("list")
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with(".termihub-part"))
            .collect()
    }
}

fn content(len: usize) -> Vec<u8> {
    (0..len).map(|i| (i % 251) as u8).collect()
}

/// An upload (or a container→container copy) onto the disk's destination,
/// running on its own task.
struct Upload {
    registry: TransferRegistry,
    handle: Arc<TransferHandle>,
    gave_up: Arc<Mutex<bool>>,
    task: tokio::task::JoinHandle<()>,
    _local: tempfile::TempDir,
}

impl Upload {
    fn queue(dest: &str, len: usize) -> (TransferRegistry, Arc<TransferHandle>) {
        let registry = TransferRegistry::new();
        let handle = registry.enqueue(
            "t7360",
            "s",
            TransferDirection::Upload,
            "data.bin",
            dest,
            len as u64,
        );
        (registry, handle)
    }

    fn sink() -> (ProgressSink, Arc<Mutex<bool>>) {
        let gave_up = Arc::new(Mutex::new(false));
        let failed = gave_up.clone();
        let sink: ProgressSink = Arc::new(move |p| {
            if p.phase == TransferPhase::Error {
                *failed.lock().expect("flag") = true;
            }
        });
        (sink, gave_up)
    }

    fn start(disk: &Disk, data: &[u8]) -> Self {
        let local = tempfile::tempdir().expect("tempdir");
        let file = local.path().join("data.bin");
        std::fs::write(&file, data).expect("write");
        let dest = disk.dest();
        let (registry, handle) = Self::queue(&dest, data.len());
        let (sink, gave_up) = Self::sink();
        let task = tokio::spawn(run_docker_transfer(
            disk.target(),
            TransferDirection::Upload,
            dest,
            file.to_string_lossy().into_owned(),
            handle.clone(),
            registry.clone(),
            sink,
            0,
        ));
        Self {
            registry,
            handle,
            gave_up,
            task,
            _local: local,
        }
    }

    /// A container→container copy of `data` (written to `source.bin` on the
    /// same disk) onto the destination.
    fn copy(disk: &Disk, data: &[u8]) -> Self {
        let src = disk.path("source.bin");
        std::fs::write(&src, data).expect("write");
        let dest = disk.dest();
        let (registry, handle) = Self::queue(&dest, data.len());
        let (sink, gave_up) = Self::sink();
        let task = tokio::spawn(run_remote_copy(
            RemoteCopyEndpoint::Docker(disk.target()),
            RemoteCopyEndpoint::Docker(disk.target()),
            src.to_string_lossy().into_owned(),
            dest,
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
            _local: tempfile::tempdir().expect("tempdir"),
        }
    }

    /// Wait until the transfer has ended (or given up), failing after 30 s.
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

/// Hold the container's writes, start `begin`, cancel it once the first
/// write is under way, then let the writes go.
async fn cancel_mid_write(disk: &Disk, begin: impl FnOnce(&Disk) -> Upload) -> Upload {
    let gate = disk.exec.gate.clone();
    gate.hold(true);
    let upload = begin(disk);
    until("the first write", || gate.writes() > 0).await;
    assert!(upload.registry.cancel("t7360"));
    // Held long enough for the executor to see the cancel first.
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(700)).await;
        gate.hold(false);
    });
    upload
}

#[tokio::test]
async fn replace_then_cancel_keeps_the_original() {
    let disk = Disk::new();
    let upload = cancel_mid_write(&disk, |d| Upload::start(d, &content(4_000_000))).await;
    assert!(!upload.handle.snapshot().in_place);

    assert_eq!(upload.end().await, TransferStateTag::Cancelled);
    assert_eq!(disk.read("data.bin"), OLD);
    assert!(
        !disk.exec.removed(&disk.dest()),
        "the destination was removed"
    );
    until("the partial is removed", || disk.partials().is_empty()).await;
}

#[tokio::test]
async fn a_completed_replace_moves_the_partial_over_and_keeps_the_mode() {
    let disk = Disk::new();
    std::fs::set_permissions(
        disk.path("data.bin"),
        std::fs::Permissions::from_mode(0o640),
    )
    .expect("chmod");
    let data = content(600_000);

    let upload = Upload::start(&disk, &data);
    assert_eq!(upload.end().await, TransferStateTag::Completed);

    assert!(disk.read("data.bin") == data);
    let mode = std::fs::metadata(disk.path("data.bin"))
        .expect("stat")
        .permissions()
        .mode();
    assert_eq!(mode & 0o7777, 0o640);
    assert!(disk.partials().is_empty(), "{:?}", disk.partials());
}

#[tokio::test]
async fn a_new_file_is_staged_and_a_cancel_leaves_nothing_behind() {
    let disk = Disk::new();
    std::fs::remove_file(disk.path("data.bin")).expect("rm");

    let upload = cancel_mid_write(&disk, |d| Upload::start(d, &content(4_000_000))).await;
    assert!(!upload.handle.snapshot().in_place);
    assert_eq!(upload.end().await, TransferStateTag::Cancelled);

    assert!(!disk.path("data.bin").exists());
    until("the partial is removed", || disk.partials().is_empty()).await;
}

#[tokio::test]
async fn a_symlinked_destination_is_written_in_place_through_the_link() {
    let disk = Disk::new();
    std::fs::rename(disk.path("data.bin"), disk.path("real.bin")).expect("mv");
    std::os::unix::fs::symlink(disk.path("real.bin"), disk.path("data.bin")).expect("ln");
    let data = content(300_000);

    let upload = Upload::start(&disk, &data);
    until("the plan", || upload.handle.snapshot().in_place).await;
    assert_eq!(upload.end().await, TransferStateTag::Completed);

    assert!(std::fs::symlink_metadata(disk.path("data.bin"))
        .expect("lstat")
        .file_type()
        .is_symlink());
    assert!(disk.read("real.bin") == data);
    assert!(disk.partials().is_empty(), "{:?}", disk.partials());
}

#[tokio::test]
async fn a_hard_linked_destination_is_written_in_place_and_a_cancel_keeps_it() {
    let disk = Disk::new();
    std::fs::hard_link(disk.path("data.bin"), disk.path("other.bin")).expect("ln");

    let upload = cancel_mid_write(&disk, |d| Upload::start(d, &content(4_000_000))).await;
    assert!(upload.handle.snapshot().in_place);
    assert_eq!(upload.end().await, TransferStateTag::Cancelled);

    // Written in place, so the bytes may be gone — but never the file, and
    // never its other name.
    assert!(disk.path("data.bin").exists());
    assert!(disk.path("other.bin").exists());
    assert!(!disk.exec.removed(&disk.dest()));
    assert!(disk.partials().is_empty(), "{:?}", disk.partials());
}

#[tokio::test]
async fn a_read_only_folder_writes_in_place() {
    let disk = Disk::new();
    std::fs::set_permissions(disk.dir.path(), std::fs::Permissions::from_mode(0o555))
        .expect("chmod");
    let probe = disk.path("probe");
    if std::fs::write(&probe, b"").is_ok() {
        // Running as root: a read-only folder does not stop us.
        let _ = std::fs::remove_file(probe);
        std::fs::set_permissions(disk.dir.path(), std::fs::Permissions::from_mode(0o755))
            .expect("chmod");
        return;
    }
    let data = content(300_000);

    let upload = Upload::start(&disk, &data);
    until("the plan", || upload.handle.snapshot().in_place).await;
    let state = upload.end().await;
    std::fs::set_permissions(disk.dir.path(), std::fs::Permissions::from_mode(0o755))
        .expect("chmod");

    assert_eq!(state, TransferStateTag::Completed);
    assert!(disk.read("data.bin") == data);
    assert!(disk.partials().is_empty(), "{:?}", disk.partials());
}

#[tokio::test]
async fn a_container_copy_replace_then_cancel_keeps_the_original() {
    let disk = Disk::new();
    let upload = cancel_mid_write(&disk, |d| Upload::copy(d, &content(4_000_000))).await;

    assert_eq!(upload.end().await, TransferStateTag::Cancelled);
    assert_eq!(disk.read("data.bin"), OLD);
    until("the partial is removed", || disk.partials().is_empty()).await;
}

#[tokio::test]
async fn a_completed_container_copy_replaces_the_destination() {
    let disk = Disk::new();
    let data = content(600_000);

    let upload = Upload::copy(&disk, &data);
    assert_eq!(upload.end().await, TransferStateTag::Completed);

    assert!(disk.read("data.bin") == data);
    assert!(disk.partials().is_empty(), "{:?}", disk.partials());
}

/// A download from the container that is larger than this computer's free
/// space fails at once with the typed `disk_full` on the local side, before
/// a byte is written (#9200). The container's file is sparse, so it claims
/// more than any disk holds while taking no space.
#[tokio::test]
async fn a_download_that_cannot_fit_locally_fails_at_once_with_disk_full() {
    let disk = Disk::new();
    let huge = disk.path("huge.bin");
    // 15 TiB: within ext4's and APFS's largest file, past any free space.
    std::fs::File::create(&huge)
        .and_then(|f| f.set_len(15 << 40))
        .expect("sparse file");
    let local = tempfile::tempdir().expect("tempdir");
    let dest = local.path().join("huge.bin");
    let registry = TransferRegistry::new();
    let handle = registry.enqueue(
        "t9200",
        "s",
        TransferDirection::Download,
        "huge.bin",
        &huge.to_string_lossy(),
        0,
    );
    let events = Arc::new(Mutex::new(Vec::new()));
    let rec = events.clone();
    let sink: ProgressSink = Arc::new(move |p| {
        rec.lock()
            .expect("events")
            .push((p.phase, p.code, p.side, p.attempt));
    });
    let task = tokio::spawn(run_docker_transfer(
        disk.target(),
        TransferDirection::Download,
        huge.to_string_lossy().into_owned(),
        dest.to_string_lossy().into_owned(),
        handle.clone(),
        registry.clone(),
        sink,
        0,
    ));
    until("the download fails", || {
        handle.state().tag() == TransferStateTag::Failed
    })
    .await;
    // A failed transfer waits for a manual retry; cancel ends it.
    assert!(registry.cancel("t9200"));
    task.await.expect("join");

    let events = events.lock().expect("events").clone();
    let failures: Vec<_> = events.iter().filter(|e| e.1.is_some()).collect();
    assert_eq!(
        failures,
        [&(
            TransferPhase::Error,
            Some("disk_full"),
            Some(TransferSide::Local),
            1
        )],
        "{events:?}"
    );
    assert!(
        !crate::files::partial::partial_path(&dest, "t9200").exists(),
        "no partial was written"
    );
    assert!(!dest.exists());
}
