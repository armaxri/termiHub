//! A file a transfer creates carries the permission bits of its source
//! (#7727), as OpenSSH `sftp` does: a `0600` secret stays `0600` and a `0755`
//! script keeps its execute bits, in every direction — upload, download,
//! local copy and a copy between two sessions. Only the `rwx` bits
//! (`mode & 0o777`) are carried, never setuid, setgid or sticky.
//!
//! While the bytes arrive, the file a transfer creates is owner-only (`0600`),
//! so a half-written secret is never readable by anyone else. A file that
//! replaces an existing one keeps that file's bits, as before.
//!
//! Each end is the real executor against an in-process stand-in: the
//! writable SFTP test server, a host folder behind [`HostExec`] for a
//! container, and the local filesystem behind the ranged protocol for an
//! agent-hosted session.

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::backends::docker::{DockerTransferTarget, HostExec};
use crate::backends::ssh::locking_sftp_test_server::{browser, Disk, SharedDisk};
use crate::errors::FileError;
use crate::files::transfer::docker::run_docker_transfer;
use crate::files::transfer::local::run_local_transfer;
use crate::files::transfer::ranged::{run_ranged_transfer, RangedTransferTarget};
use crate::files::transfer::remote_copy::{
    run_remote_copy, RemoteCopyEndpoint, DEFAULT_RESUME_MODE,
};
use crate::files::transfer::sftp::run_sftp_transfer;
use crate::files::transfer::{
    ProgressSink, TransferDirection, TransferHandle, TransferRegistry, TransferStateTag,
};
use crate::files::{FileBrowser, FileEntry, LocalFileBrowser, RangedFileAccess, ReplacePlan};

const REMOTE: &str = "/srv/secret.env";
const DATA: &[u8] = b"API_TOKEN=do-not-share\n";

fn s(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

/// The permission bits of a local file.
fn mode_of(path: &Path) -> u32 {
    std::fs::metadata(path).expect("meta").permissions().mode() & 0o7777
}

/// Write `data` to `path` and give it `mode`.
fn write_with_mode(path: &Path, data: &[u8], mode: u32) {
    std::fs::write(path, data).expect("write");
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).expect("chmod");
}

/// The partials in `dir`.
fn partials(dir: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(dir)
        .expect("list")
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| s(p).ends_with(".termihub-part"))
        .collect()
}

fn queue(direction: TransferDirection) -> (TransferRegistry, Arc<TransferHandle>) {
    let registry = TransferRegistry::new();
    let handle = registry.enqueue(
        "t7727",
        "s",
        direction,
        "secret.env",
        REMOTE,
        DATA.len() as u64,
    );
    (registry, handle)
}

fn sink() -> ProgressSink {
    Arc::new(|_| {})
}

/// Wait for a transfer task and return its end state, failing after 30 s.
async fn finished(task: tokio::task::JoinHandle<()>, handle: &TransferHandle) -> TransferStateTag {
    tokio::time::timeout(Duration::from_secs(30), task)
        .await
        .expect("the transfer ends")
        .expect("task");
    handle.state().tag()
}

/// Wait until `check` holds, failing after 10 s.
async fn until(what: &str, check: impl Fn() -> bool) {
    let waited = async {
        while !check() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(10), waited)
        .await
        .unwrap_or_else(|_| panic!("timed out waiting for {what}"));
}

// ── SFTP ───────────────────────────────────────────────────────────

/// An SFTP server holding [`DATA`] at [`REMOTE`] with `mode`.
fn sftp_source(mode: u32) -> SharedDisk {
    let mut disk = Disk::default();
    disk.posix_rename = true;
    disk.files.insert(REMOTE.to_string(), DATA.to_vec());
    disk.modes.insert(REMOTE.to_string(), mode);
    Arc::new(Mutex::new(disk))
}

/// An empty SFTP server; `posix_rename` decides staged or in-place uploads.
fn sftp_empty(posix_rename: bool) -> SharedDisk {
    let mut disk = Disk::default();
    disk.posix_rename = posix_rename;
    Arc::new(Mutex::new(disk))
}

fn remote_mode(disk: &SharedDisk, path: &str) -> Option<u32> {
    disk.lock().expect("disk").modes.get(path).copied()
}

async fn sftp_download(disk: &SharedDisk, local: &Path) -> TransferStateTag {
    let (registry, handle) = queue(TransferDirection::Download);
    let task = tokio::spawn(run_sftp_transfer(
        browser(disk).await,
        TransferDirection::Download,
        REMOTE.to_string(),
        s(local),
        handle.clone(),
        registry,
        sink(),
        DEFAULT_RESUME_MODE,
        0,
    ));
    finished(task, &handle).await
}

fn sftp_upload_task(
    disk: SharedDisk,
    local: &Path,
) -> (tokio::task::JoinHandle<()>, Arc<TransferHandle>) {
    let (registry, handle) = queue(TransferDirection::Upload);
    let local = s(local);
    let task = tokio::spawn({
        let handle = handle.clone();
        async move {
            run_sftp_transfer(
                browser(&disk).await,
                TransferDirection::Upload,
                REMOTE.to_string(),
                local,
                handle,
                registry,
                sink(),
                DEFAULT_RESUME_MODE,
                0,
            )
            .await;
        }
    });
    (task, handle)
}

async fn sftp_upload(disk: &SharedDisk, local: &Path) -> TransferStateTag {
    let (task, handle) = sftp_upload_task(disk.clone(), local);
    finished(task, &handle).await
}

#[tokio::test]
async fn sftp_download_keeps_a_secret_owner_only() {
    let dir = tempfile::tempdir().expect("tempdir");
    let local = dir.path().join("secret.env");
    let state = sftp_download(&sftp_source(0o600), &local).await;
    assert_eq!(state, TransferStateTag::Completed);
    assert_eq!(std::fs::read(&local).expect("read"), DATA);
    assert_eq!(mode_of(&local), 0o600);
}

#[tokio::test]
async fn sftp_download_keeps_the_execute_bits() {
    let dir = tempfile::tempdir().expect("tempdir");
    let local = dir.path().join("deploy.sh");
    let state = sftp_download(&sftp_source(0o755), &local).await;
    assert_eq!(state, TransferStateTag::Completed);
    assert_eq!(mode_of(&local), 0o755);
}

#[tokio::test]
async fn sftp_download_never_carries_setuid() {
    let dir = tempfile::tempdir().expect("tempdir");
    let local = dir.path().join("helper");
    let state = sftp_download(&sftp_source(0o4755), &local).await;
    assert_eq!(state, TransferStateTag::Completed);
    assert_eq!(mode_of(&local), 0o755);
}

/// Replacing a file keeps that file's bits (the documented behaviour).
#[tokio::test]
async fn sftp_download_over_a_file_keeps_its_bits() {
    let dir = tempfile::tempdir().expect("tempdir");
    let local = dir.path().join("secret.env");
    write_with_mode(&local, b"old", 0o640);
    let state = sftp_download(&sftp_source(0o755), &local).await;
    assert_eq!(state, TransferStateTag::Completed);
    assert_eq!(std::fs::read(&local).expect("read"), DATA);
    assert_eq!(mode_of(&local), 0o640);
}

#[tokio::test]
async fn sftp_upload_keeps_a_secret_owner_only() {
    for posix_rename in [true, false] {
        let dir = tempfile::tempdir().expect("tempdir");
        let local = dir.path().join("secret.env");
        write_with_mode(&local, DATA, 0o600);
        let disk = sftp_empty(posix_rename);
        let state = sftp_upload(&disk, &local).await;
        assert_eq!(state, TransferStateTag::Completed, "staged: {posix_rename}");
        let held = disk.lock().expect("disk").files.get(REMOTE).cloned();
        assert_eq!(held.as_deref(), Some(DATA), "staged: {posix_rename}");
        assert_eq!(
            remote_mode(&disk, REMOTE),
            Some(0o600),
            "staged: {posix_rename}"
        );
    }
}

#[tokio::test]
async fn sftp_upload_keeps_the_execute_bits() {
    for posix_rename in [true, false] {
        let dir = tempfile::tempdir().expect("tempdir");
        let local = dir.path().join("deploy.sh");
        write_with_mode(&local, DATA, 0o755);
        let disk = sftp_empty(posix_rename);
        let state = sftp_upload(&disk, &local).await;
        assert_eq!(state, TransferStateTag::Completed, "staged: {posix_rename}");
        assert_eq!(
            remote_mode(&disk, REMOTE),
            Some(0o755),
            "staged: {posix_rename}"
        );
    }
}

/// The file an upload creates is owner-only while its bytes arrive, so a
/// secret is never readable by others on the server, not even half-written.
#[tokio::test]
async fn sftp_upload_writes_into_an_owner_only_file() {
    for posix_rename in [true, false] {
        let dir = tempfile::tempdir().expect("tempdir");
        let local = dir.path().join("deploy.sh");
        write_with_mode(&local, DATA, 0o755);
        let disk = sftp_empty(posix_rename);
        disk.lock().expect("disk").hold_writes = true;
        let (task, handle) = sftp_upload_task(disk.clone(), &local);
        until("the first write", || disk.lock().expect("disk").writes > 0).await;
        {
            let held = disk.lock().expect("disk");
            let written: Vec<&String> = held.files.keys().collect();
            assert_eq!(written.len(), 1, "one file is written: {written:?}");
            assert_eq!(
                held.modes.get(written[0]).copied(),
                Some(0o600),
                "staged: {posix_rename}"
            );
        }
        disk.lock().expect("disk").hold_writes = false;
        assert_eq!(finished(task, &handle).await, TransferStateTag::Completed);
        assert_eq!(remote_mode(&disk, REMOTE), Some(0o755));
    }
}

/// Uploading over a file keeps that file's bits (the documented behaviour).
#[tokio::test]
async fn sftp_upload_over_a_file_keeps_its_bits() {
    let dir = tempfile::tempdir().expect("tempdir");
    let local = dir.path().join("secret.env");
    write_with_mode(&local, DATA, 0o755);
    let disk = sftp_source(0o640);
    let state = sftp_upload(&disk, &local).await;
    assert_eq!(state, TransferStateTag::Completed);
    assert_eq!(remote_mode(&disk, REMOTE), Some(0o640));
}

#[tokio::test]
async fn sftp_to_sftp_copy_carries_the_source_bits() {
    for (mode, posix_rename) in [(0o600, true), (0o600, false), (0o755, true), (0o755, false)] {
        let src = sftp_source(mode);
        let dst = sftp_empty(posix_rename);
        let (registry, handle) = queue(TransferDirection::Upload);
        let task = tokio::spawn(run_remote_copy(
            RemoteCopyEndpoint::Sftp(browser(&src).await),
            RemoteCopyEndpoint::Sftp(browser(&dst).await),
            REMOTE.to_string(),
            REMOTE.to_string(),
            handle.clone(),
            registry,
            sink(),
            DEFAULT_RESUME_MODE,
            0,
        ));
        let state = finished(task, &handle).await;
        assert_eq!(
            state,
            TransferStateTag::Completed,
            "{mode:o} {posix_rename}"
        );
        assert_eq!(
            remote_mode(&dst, REMOTE),
            Some(mode),
            "{mode:o} staged: {posix_rename}"
        );
    }
}

// ── Docker ─────────────────────────────────────────────────────────

/// A scratch folder standing in for a container's disk.
struct Container {
    dir: tempfile::TempDir,
    exec: Arc<HostExec>,
}

impl Container {
    fn new() -> Self {
        Self {
            dir: tempfile::tempdir().expect("tempdir"),
            exec: Arc::new(HostExec::default()),
        }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.dir.path().join(name)
    }

    fn target(&self) -> DockerTransferTarget {
        DockerTransferTarget::with_exec("c7727", self.exec.clone())
    }
}

async fn docker_transfer(
    container: &Container,
    direction: TransferDirection,
    remote: &Path,
    local: &Path,
) -> TransferStateTag {
    let (registry, handle) = queue(direction);
    let task = tokio::spawn(run_docker_transfer(
        container.target(),
        direction,
        s(remote),
        s(local),
        handle.clone(),
        registry,
        sink(),
        0,
    ));
    finished(task, &handle).await
}

#[tokio::test]
async fn docker_upload_carries_the_source_bits() {
    for mode in [0o600, 0o755] {
        let container = Container::new();
        let dir = tempfile::tempdir().expect("tempdir");
        let local = dir.path().join("secret.env");
        write_with_mode(&local, DATA, mode);
        let remote = container.path("secret.env");
        let state = docker_transfer(&container, TransferDirection::Upload, &remote, &local).await;
        assert_eq!(state, TransferStateTag::Completed, "{mode:o}");
        assert_eq!(std::fs::read(&remote).expect("read"), DATA);
        assert_eq!(mode_of(&remote), mode, "{mode:o}");
    }
}

#[tokio::test]
async fn docker_upload_writes_into_an_owner_only_file() {
    let container = Container::new();
    let dir = tempfile::tempdir().expect("tempdir");
    let local = dir.path().join("deploy.sh");
    write_with_mode(&local, DATA, 0o755);
    let remote = container.path("deploy.sh");
    let gate = container.exec.gate.clone();
    gate.hold(true);
    let (registry, handle) = queue(TransferDirection::Upload);
    let task = tokio::spawn(run_docker_transfer(
        container.target(),
        TransferDirection::Upload,
        s(&remote),
        s(&local),
        handle.clone(),
        registry,
        sink(),
        0,
    ));
    until("the first write", || gate.writes() > 0).await;
    let written = partials(container.dir.path());
    assert_eq!(written.len(), 1, "the upload writes its partial");
    assert_eq!(mode_of(&written[0]), 0o600);
    gate.hold(false);
    assert_eq!(finished(task, &handle).await, TransferStateTag::Completed);
    assert_eq!(mode_of(&remote), 0o755);
}

#[tokio::test]
async fn docker_download_carries_the_source_bits() {
    for mode in [0o600, 0o755] {
        let container = Container::new();
        let remote = container.path("secret.env");
        write_with_mode(&remote, DATA, mode);
        let dir = tempfile::tempdir().expect("tempdir");
        let local = dir.path().join("secret.env");
        let state = docker_transfer(&container, TransferDirection::Download, &remote, &local).await;
        assert_eq!(state, TransferStateTag::Completed, "{mode:o}");
        assert_eq!(std::fs::read(&local).expect("read"), DATA);
        assert_eq!(mode_of(&local), mode, "{mode:o}");
    }
}

#[tokio::test]
async fn docker_to_docker_copy_carries_the_source_bits() {
    for mode in [0o600, 0o755] {
        let container = Container::new();
        let src = container.path("source.env");
        write_with_mode(&src, DATA, mode);
        let dest = container.path("copy.env");
        let (registry, handle) = queue(TransferDirection::Upload);
        let task = tokio::spawn(run_remote_copy(
            RemoteCopyEndpoint::Docker(container.target()),
            RemoteCopyEndpoint::Docker(container.target()),
            s(&src),
            s(&dest),
            handle.clone(),
            registry,
            sink(),
            DEFAULT_RESUME_MODE,
            0,
        ));
        assert_eq!(
            finished(task, &handle).await,
            TransferStateTag::Completed,
            "{mode:o}"
        );
        assert_eq!(mode_of(&dest), mode, "{mode:o}");
    }
}

// ── Ranged (an agent-hosted session) ───────────────────────────────

/// The local filesystem behind the ranged protocol: what an agent serves
/// for a session on its own host. Reads can be held, to look at a download
/// while its bytes arrive.
#[derive(Default)]
struct HostRanged {
    fs: LocalFileBrowser,
    hold_reads: AtomicBool,
    reads: AtomicUsize,
}

#[async_trait::async_trait]
impl RangedFileAccess for HostRanged {
    async fn read_range(&self, path: &str, offset: u64, len: u32) -> Result<Vec<u8>, FileError> {
        self.reads.fetch_add(1, Ordering::SeqCst);
        while self.hold_reads.load(Ordering::SeqCst) {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        self.fs.read_range(path, offset, len).await
    }

    async fn write_range(&self, path: &str, offset: u64, data: &[u8]) -> Result<(), FileError> {
        self.fs.write_range(path, offset, data).await
    }

    async fn replace_plan(&self, dest: &str, partial: &str) -> Result<ReplacePlan, FileError> {
        self.fs.replace_plan(dest, partial).await
    }

    async fn replace_file(&self, partial: &str, dest: &str) -> Result<(), FileError> {
        self.fs.replace_file(partial, dest).await
    }
}

#[async_trait::async_trait]
impl RangedTransferTarget for HostRanged {
    async fn stat(&self, path: &str) -> Result<FileEntry, FileError> {
        FileBrowser::stat(&self.fs, path).await
    }

    async fn remove_file(&self, path: &str) -> Result<(), FileError> {
        FileBrowser::delete(&self.fs, path).await
    }

    async fn plan_replace(&self, dest: &str, partial: &str) -> Result<ReplacePlan, FileError> {
        self.fs.replace_plan(dest, partial).await
    }

    async fn replace(&self, partial: &str, dest: &str) -> Result<(), FileError> {
        self.fs.replace_file(partial, dest).await
    }

    async fn set_mode(&self, path: &str, mode: u32) -> Result<(), FileError> {
        self.fs.set_permissions(path, mode).await
    }
}

fn ranged_task(
    target: Arc<HostRanged>,
    direction: TransferDirection,
    remote: &Path,
    local: &Path,
) -> (tokio::task::JoinHandle<()>, Arc<TransferHandle>) {
    let (registry, handle) = queue(direction);
    let task = tokio::spawn(run_ranged_transfer(
        target,
        direction,
        s(remote),
        s(local),
        handle.clone(),
        registry,
        sink(),
        0,
    ));
    (task, handle)
}

#[tokio::test]
async fn ranged_upload_carries_the_source_bits() {
    for mode in [0o600, 0o755] {
        let far = tempfile::tempdir().expect("tempdir");
        let near = tempfile::tempdir().expect("tempdir");
        let local = near.path().join("secret.env");
        write_with_mode(&local, DATA, mode);
        let remote = far.path().join("secret.env");
        let (task, handle) = ranged_task(
            Arc::new(HostRanged::default()),
            TransferDirection::Upload,
            &remote,
            &local,
        );
        assert_eq!(
            finished(task, &handle).await,
            TransferStateTag::Completed,
            "{mode:o}"
        );
        assert_eq!(std::fs::read(&remote).expect("read"), DATA);
        assert_eq!(mode_of(&remote), mode, "{mode:o}");
    }
}

#[tokio::test]
async fn ranged_download_carries_the_source_bits() {
    for mode in [0o600, 0o755] {
        let far = tempfile::tempdir().expect("tempdir");
        let near = tempfile::tempdir().expect("tempdir");
        let remote = far.path().join("secret.env");
        write_with_mode(&remote, DATA, mode);
        let local = near.path().join("secret.env");
        let (task, handle) = ranged_task(
            Arc::new(HostRanged::default()),
            TransferDirection::Download,
            &remote,
            &local,
        );
        assert_eq!(
            finished(task, &handle).await,
            TransferStateTag::Completed,
            "{mode:o}"
        );
        assert_eq!(std::fs::read(&local).expect("read"), DATA);
        assert_eq!(mode_of(&local), mode, "{mode:o}");
    }
}

/// A download's partial is owner-only while its bytes arrive, so a secret is
/// never readable by other local users, not even half-written.
#[tokio::test]
async fn a_download_writes_into_an_owner_only_partial() {
    let far = tempfile::tempdir().expect("tempdir");
    let near = tempfile::tempdir().expect("tempdir");
    let remote = far.path().join("deploy.sh");
    write_with_mode(&remote, DATA, 0o755);
    let local = near.path().join("deploy.sh");
    let target = Arc::new(HostRanged::default());
    target.hold_reads.store(true, Ordering::SeqCst);
    let (task, handle) = ranged_task(target.clone(), TransferDirection::Download, &remote, &local);
    until("the first read", || target.reads.load(Ordering::SeqCst) > 0).await;
    let written = partials(near.path());
    assert_eq!(written.len(), 1, "the download writes its partial");
    assert_eq!(mode_of(&written[0]), 0o600);
    target.hold_reads.store(false, Ordering::SeqCst);
    assert_eq!(finished(task, &handle).await, TransferStateTag::Completed);
    assert_eq!(mode_of(&local), 0o755);
}

#[tokio::test]
async fn ranged_to_docker_copy_carries_the_source_bits() {
    for mode in [0o600, 0o755] {
        let far = tempfile::tempdir().expect("tempdir");
        let src = far.path().join("secret.env");
        write_with_mode(&src, DATA, mode);
        let container = Container::new();
        let dest = container.path("secret.env");
        let (registry, handle) = queue(TransferDirection::Upload);
        let task = tokio::spawn(run_remote_copy(
            RemoteCopyEndpoint::Ranged(Arc::new(HostRanged::default())),
            RemoteCopyEndpoint::Docker(container.target()),
            s(&src),
            s(&dest),
            handle.clone(),
            registry,
            sink(),
            DEFAULT_RESUME_MODE,
            0,
        ));
        assert_eq!(
            finished(task, &handle).await,
            TransferStateTag::Completed,
            "{mode:o}"
        );
        assert_eq!(mode_of(&dest), mode, "{mode:o}");
    }
}

#[tokio::test]
async fn docker_to_ranged_copy_carries_the_source_bits() {
    for mode in [0o600, 0o755] {
        let container = Container::new();
        let src = container.path("secret.env");
        write_with_mode(&src, DATA, mode);
        let far = tempfile::tempdir().expect("tempdir");
        let dest = far.path().join("secret.env");
        let (registry, handle) = queue(TransferDirection::Upload);
        let task = tokio::spawn(run_remote_copy(
            RemoteCopyEndpoint::Docker(container.target()),
            RemoteCopyEndpoint::Ranged(Arc::new(HostRanged::default())),
            s(&src),
            s(&dest),
            handle.clone(),
            registry,
            sink(),
            DEFAULT_RESUME_MODE,
            0,
        ));
        assert_eq!(
            finished(task, &handle).await,
            TransferStateTag::Completed,
            "{mode:o}"
        );
        assert_eq!(mode_of(&dest), mode, "{mode:o}");
    }
}

// ── Local copy ─────────────────────────────────────────────────────

#[tokio::test]
async fn local_copy_carries_the_source_bits() {
    for mode in [0o600, 0o755] {
        let dir = tempfile::tempdir().expect("tempdir");
        let src = dir.path().join("secret.env");
        write_with_mode(&src, DATA, mode);
        let dest = dir.path().join("copy.env");
        let (registry, handle) = queue(TransferDirection::Upload);
        let task = tokio::spawn(run_local_transfer(
            s(&src),
            s(&dest),
            handle.clone(),
            registry,
            sink(),
            0,
        ));
        assert_eq!(
            finished(task, &handle).await,
            TransferStateTag::Completed,
            "{mode:o}"
        );
        assert_eq!(mode_of(&dest), mode, "{mode:o}");
    }
}
