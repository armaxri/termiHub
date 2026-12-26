//! Tests for the ranged transfer executor (#3587).
//!
//! They drive [`run_ranged_transfer`] against an in-memory target that follows
//! the [`RangedFileAccess`] rules exactly (a write must land at the current
//! size), with fault injection, so pause/resume, retry-from-verified-offset
//! and cancel are exercised without an agent.

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize};
use std::sync::Mutex;

use super::*;
use crate::files::transfer::{TransferProgress, TransferStateTag};

const REMOTE: &str = "/srv/data.bin";

/// Deterministic, non-repeating-per-chunk test content.
fn content(len: usize) -> Vec<u8> {
    (0..len).map(|i| (i % 251) as u8).collect()
}

fn s(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

/// An in-memory remote filesystem with fault injection.
#[derive(Default)]
struct MemTarget {
    files: Mutex<HashMap<String, Vec<u8>>>,
    /// Offsets of every `read_range`, in order.
    reads: Mutex<Vec<u64>>,
    /// Offsets of every `write_range`, in order.
    writes: Mutex<Vec<u64>>,
    /// Fail the call with this (1-based) index once.
    fail_read_call: AtomicUsize,
    fail_write_call: AtomicUsize,
    /// Number of `stat` calls so far.
    stat_calls: AtomicUsize,
    /// Park every `stat` call from this (1-based) index on forever — a dead
    /// connection (#4672). `0` never parks.
    park_stat_from: AtomicUsize,
    /// Whether `truncate` is supported (#5611); unsupported by default, like
    /// the trait's default.
    truncatable: AtomicBool,
    /// Lengths of every `truncate`, in order.
    truncates: Mutex<Vec<u64>>,
    /// Park every `read_range` call from this (1-based) index on forever: a
    /// link that died mid-transfer (#7299). `0` never parks.
    park_read_from: AtomicUsize,
    /// Called with the (1-based) index of every `read_range` (#7299).
    on_read: Mutex<Option<ReadHook>>,
    /// What `plan_replace` answers (#7361); `None` is the trait's default,
    /// an agent that cannot replace a file.
    replace_plan: Mutex<Option<PlanAnswer>>,
    /// Every `plan_replace`, as `(dest, partial)`.
    plans: Mutex<Vec<(String, String)>>,
    /// Every `replace`, as `(partial, dest)`.
    replaces: Mutex<Vec<(String, String)>>,
    /// Park every `write_range` call from this (1-based) index on forever
    /// (#7361). `0` never parks.
    park_write_from: AtomicUsize,
    /// The size `stat` reports instead of the bytes' length, so a test can
    /// offer a file too large for the disk without holding it (#9200).
    claimed_size: Mutex<Option<u64>>,
}

/// What [`MemTarget`] answers a `plan_replace` (#7361).
#[derive(Clone, Copy)]
enum PlanAnswer {
    Plan(ReplacePlan),
    /// The request fails (a dropped link, an agent error).
    Fails,
    /// The far side creates the partial, and its answer never arrives.
    CreatesThenParks,
}

/// A test's hook into [`MemTarget::read_range`].
type ReadHook = Box<dyn Fn(usize) + Send + Sync>;

impl MemTarget {
    fn with_file(data: Vec<u8>) -> Arc<Self> {
        let target = Self::default();
        target.files.lock().unwrap().insert(REMOTE.into(), data);
        Arc::new(target)
    }

    fn file(&self) -> Option<Vec<u8>> {
        self.files.lock().unwrap().get(REMOTE).cloned()
    }

    fn should_fail(trigger: &AtomicUsize, calls: usize) -> bool {
        trigger
            .compare_exchange(calls, 0, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
    }
}

#[async_trait::async_trait]
impl RangedFileAccess for MemTarget {
    async fn read_range(&self, path: &str, offset: u64, len: u32) -> Result<Vec<u8>, FileError> {
        let calls = {
            let mut reads = self.reads.lock().unwrap();
            reads.push(offset);
            reads.len()
        };
        if Self::should_fail(&self.fail_read_call, calls) {
            return Err(FileError::OperationFailed("link dropped".into()));
        }
        if let Some(hook) = self.on_read.lock().unwrap().as_ref() {
            hook(calls);
        }
        let park_from = self.park_read_from.load(Ordering::SeqCst);
        if park_from != 0 && calls >= park_from {
            std::future::pending::<()>().await;
        }
        let files = self.files.lock().unwrap();
        let data = files
            .get(path)
            .ok_or_else(|| FileError::NotFound(path.into()))?;
        let start = (offset as usize).min(data.len());
        let end = (start + len as usize).min(data.len());
        Ok(data[start..end].to_vec())
    }

    async fn write_range(&self, path: &str, offset: u64, data: &[u8]) -> Result<(), FileError> {
        let calls = {
            let mut writes = self.writes.lock().unwrap();
            writes.push(offset);
            writes.len()
        };
        if Self::should_fail(&self.fail_write_call, calls) {
            return Err(FileError::OperationFailed("link dropped".into()));
        }
        let park_from = self.park_write_from.load(Ordering::SeqCst);
        if park_from != 0 && calls >= park_from {
            std::future::pending::<()>().await;
        }
        let mut files = self.files.lock().unwrap();
        if offset == 0 {
            files.insert(path.into(), data.to_vec());
            return Ok(());
        }
        let file = files
            .get_mut(path)
            .ok_or_else(|| FileError::NotFound(path.into()))?;
        if file.len() as u64 != offset {
            return Err(crate::files::ranged::offset_mismatch(
                path,
                file.len() as u64,
                offset,
            ));
        }
        file.extend_from_slice(data);
        Ok(())
    }
}

#[async_trait::async_trait]
impl RangedTransferTarget for MemTarget {
    async fn stat(&self, path: &str) -> Result<FileEntry, FileError> {
        let call = self.stat_calls.fetch_add(1, Ordering::SeqCst) + 1;
        let park_from = self.park_stat_from.load(Ordering::SeqCst);
        if park_from != 0 && call >= park_from {
            std::future::pending::<()>().await;
        }
        let files = self.files.lock().unwrap();
        let data = files
            .get(path)
            .ok_or_else(|| FileError::NotFound(path.into()))?;
        Ok(FileEntry {
            name: "data.bin".into(),
            path: path.into(),
            size: self
                .claimed_size
                .lock()
                .unwrap()
                .unwrap_or(data.len() as u64),
            modified: "2026-10-05T12:00:00Z".into(),
            ..FileEntry::default()
        })
    }

    async fn remove_file(&self, path: &str) -> Result<(), FileError> {
        self.files.lock().unwrap().remove(path);
        Ok(())
    }

    async fn truncate(&self, path: &str, len: u64) -> Result<(), FileError> {
        if !self.truncatable.load(Ordering::SeqCst) {
            return Err(FileError::NotSupported);
        }
        self.truncates.lock().unwrap().push(len);
        let mut files = self.files.lock().unwrap();
        let file = files
            .get_mut(path)
            .ok_or_else(|| FileError::NotFound(path.into()))?;
        file.truncate(len as usize);
        Ok(())
    }

    /// As an agent that renames over a file does: a staged plan creates the
    /// partial, keeping one a resumed upload already wrote.
    async fn plan_replace(&self, dest: &str, partial: &str) -> Result<ReplacePlan, FileError> {
        let Some(answer) = *self.replace_plan.lock().unwrap() else {
            return Err(FileError::NotSupported);
        };
        self.plans
            .lock()
            .unwrap()
            .push((dest.into(), partial.into()));
        match answer {
            PlanAnswer::Plan(plan) => {
                if plan == ReplacePlan::Staged {
                    let mut files = self.files.lock().unwrap();
                    files.entry(partial.into()).or_default();
                }
                Ok(plan)
            }
            PlanAnswer::Fails => Err(FileError::OperationFailed("link dropped".into())),
            PlanAnswer::CreatesThenParks => {
                self.files
                    .lock()
                    .unwrap()
                    .entry(partial.into())
                    .or_default();
                std::future::pending().await
            }
        }
    }

    async fn replace(&self, partial: &str, dest: &str) -> Result<(), FileError> {
        self.replaces
            .lock()
            .unwrap()
            .push((partial.into(), dest.into()));
        let mut files = self.files.lock().unwrap();
        let data = files
            .remove(partial)
            .ok_or_else(|| FileError::NotFound(partial.into()))?;
        files.insert(dest.into(), data);
        Ok(())
    }
}

/// Where the download `id` to `local` keeps its bytes until it is done (#7299).
fn part_of(local: &Path, id: &str) -> std::path::PathBuf {
    crate::files::partial::partial_path(local, id)
}

/// A sink recording every emitted phase.
fn recording_sink() -> (ProgressSink, Arc<Mutex<Vec<TransferPhase>>>) {
    let phases = Arc::new(Mutex::new(Vec::new()));
    let rec = phases.clone();
    let sink: ProgressSink = Arc::new(move |p: &TransferProgress| {
        rec.lock().expect("lock").push(p.phase);
    });
    (sink, phases)
}

fn enqueue(reg: &TransferRegistry, id: &str, direction: TransferDirection) -> Arc<TransferHandle> {
    reg.enqueue(id, "agent-session", direction, "data.bin", REMOTE, 0)
}

async fn wait_for(cond: impl Fn() -> bool) {
    for _ in 0..20_000 {
        if cond() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(1)).await;
    }
    panic!("condition not reached");
}

fn run(
    target: &Arc<MemTarget>,
    direction: TransferDirection,
    local: &Path,
    handle: &Arc<TransferHandle>,
    reg: &TransferRegistry,
    sink: ProgressSink,
) -> impl std::future::Future<Output = ()> + Send + 'static {
    run_ranged_transfer(
        target.clone(),
        direction,
        REMOTE.into(),
        s(local),
        handle.clone(),
        reg.clone(),
        sink,
        0,
    )
}

#[test]
fn mtime_token_is_stable_and_tracks_the_timestamp() {
    let a = mtime_token("2026-10-05T12:00:00Z");
    assert_eq!(a, mtime_token("2026-10-05T12:00:00Z"));
    assert_ne!(a, mtime_token("2026-10-05T12:00:01Z"));
    assert_eq!(mtime_token(""), None);
}

#[tokio::test]
async fn download_moves_the_file_in_chunks_and_completes() {
    let data = content(CHUNK_SIZE * 3 + 17);
    let target = MemTarget::with_file(data.clone());
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("out.bin");
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, "dl-1", TransferDirection::Download);
    let (sink, phases) = recording_sink();

    run(
        &target,
        TransferDirection::Download,
        &local,
        &handle,
        &reg,
        sink,
    )
    .await;

    assert_eq!(std::fs::read(&local).unwrap(), data);
    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(handle.snapshot().transferred, data.len() as u64);
    assert_eq!(handle.snapshot().total, data.len() as u64);
    assert_eq!(phases.lock().unwrap().last(), Some(&TransferPhase::Done));
    assert!(reg.get("dl-1").is_none(), "registry entry dropped");
    let step = CHUNK_SIZE as u64;
    assert_eq!(
        *target.reads.lock().unwrap(),
        vec![0, step, 2 * step, 3 * step]
    );
}

#[tokio::test]
async fn upload_moves_the_file_in_chunks_and_completes() {
    let data = content(CHUNK_SIZE * 2 + 5);
    let target = Arc::new(MemTarget::default());
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("in.bin");
    std::fs::write(&local, &data).unwrap();
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, "ul-1", TransferDirection::Upload);
    let (sink, phases) = recording_sink();

    run(
        &target,
        TransferDirection::Upload,
        &local,
        &handle,
        &reg,
        sink,
    )
    .await;

    assert_eq!(target.file().unwrap(), data);
    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(phases.lock().unwrap().last(), Some(&TransferPhase::Done));
    let step = CHUNK_SIZE as u64;
    assert_eq!(*target.writes.lock().unwrap(), vec![0, step, 2 * step]);
}

#[tokio::test]
async fn an_exact_multiple_of_the_chunk_size_sends_no_empty_tail() {
    let data = content(CHUNK_SIZE * 2);
    let target = Arc::new(MemTarget::default());
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("in.bin");
    std::fs::write(&local, &data).unwrap();
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, "ul-exact", TransferDirection::Upload);
    let (sink, _) = recording_sink();

    run(
        &target,
        TransferDirection::Upload,
        &local,
        &handle,
        &reg,
        sink,
    )
    .await;

    assert_eq!(target.file().unwrap(), data);
    assert_eq!(target.writes.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn an_empty_upload_still_creates_the_remote_file() {
    let target = Arc::new(MemTarget::default());
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("empty.bin");
    std::fs::write(&local, b"").unwrap();
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, "ul-empty", TransferDirection::Upload);
    let (sink, _) = recording_sink();

    run(
        &target,
        TransferDirection::Upload,
        &local,
        &handle,
        &reg,
        sink,
    )
    .await;

    assert_eq!(target.file().unwrap(), b"");
    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
}

#[tokio::test]
async fn pause_then_resume_completes() {
    let data = content(CHUNK_SIZE * 3);
    let target = MemTarget::with_file(data.clone());
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("out.bin");
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, "pause-1", TransferDirection::Download);

    assert!(reg.pause("pause-1"));
    let (sink, _) = recording_sink();
    let task = tokio::spawn(run(
        &target,
        TransferDirection::Download,
        &local,
        &handle,
        &reg,
        sink,
    ));
    wait_for(|| handle.state().tag() == TransferStateTag::Paused).await;
    assert!(reg.resume("pause-1"));
    task.await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(std::fs::read(&local).unwrap(), data);
}

#[tokio::test]
async fn a_failed_download_chunk_retries_from_the_verified_offset() {
    let data = content(CHUNK_SIZE * 4);
    let target = MemTarget::with_file(data.clone());
    // The third read (offset 2 chunks) fails once.
    target.fail_read_call.store(3, Ordering::SeqCst);
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("out.bin");
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, "retry-dl", TransferDirection::Download);
    let (sink, _) = recording_sink();

    run(
        &target,
        TransferDirection::Download,
        &local,
        &handle,
        &reg,
        sink,
    )
    .await;

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(std::fs::read(&local).unwrap(), data);
    let step = CHUNK_SIZE as u64;
    // The retry continues at the failed chunk; it never starts over at zero.
    assert_eq!(
        *target.reads.lock().unwrap(),
        vec![0, step, 2 * step, 2 * step, 3 * step, 4 * step]
    );
}

#[tokio::test]
async fn a_failed_upload_chunk_retries_from_the_remote_size() {
    let data = content(CHUNK_SIZE * 3 + 9);
    let target = Arc::new(MemTarget::default());
    // The second write (offset 1 chunk) fails once.
    target.fail_write_call.store(2, Ordering::SeqCst);
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("in.bin");
    std::fs::write(&local, &data).unwrap();
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, "retry-ul", TransferDirection::Upload);
    let (sink, _) = recording_sink();

    run(
        &target,
        TransferDirection::Upload,
        &local,
        &handle,
        &reg,
        sink,
    )
    .await;

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(target.file().unwrap(), data);
    let step = CHUNK_SIZE as u64;
    assert_eq!(
        *target.writes.lock().unwrap(),
        vec![0, step, step, 2 * step, 3 * step]
    );
}

#[tokio::test]
async fn cancelling_an_upload_removes_the_remote_partial() {
    let target = Arc::new(MemTarget::default());
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("in.bin");
    std::fs::write(&local, content(CHUNK_SIZE * 2)).unwrap();
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, "cancel-ul", TransferDirection::Upload);

    assert!(reg.pause("cancel-ul"));
    let (sink, phases) = recording_sink();
    let task = tokio::spawn(run(
        &target,
        TransferDirection::Upload,
        &local,
        &handle,
        &reg,
        sink,
    ));
    wait_for(|| handle.state().tag() == TransferStateTag::Paused).await;
    assert!(reg.cancel("cancel-ul"));
    task.await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Cancelled);
    assert!(target.file().is_none(), "remote partial removed on cancel");
    assert_eq!(
        phases.lock().unwrap().last(),
        Some(&TransferPhase::Cancelled)
    );
}

/// Replace, then cancel: an agent-hosted upload writes in place, so the
/// row says the remote file may be left partial, and the cancel does not
/// delete the file that was there (#7299).
#[tokio::test]
async fn cancelling_a_replacing_upload_keeps_the_remote_file() {
    let target = MemTarget::with_file(b"the original".to_vec());
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("in.bin");
    std::fs::write(&local, content(CHUNK_SIZE * 2)).unwrap();
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, "replace-ul", TransferDirection::Upload);

    assert!(reg.pause("replace-ul"));
    let (sink, _phases) = recording_sink();
    let task = tokio::spawn(run(
        &target,
        TransferDirection::Upload,
        &local,
        &handle,
        &reg,
        sink,
    ));
    wait_for(|| handle.state().tag() == TransferStateTag::Paused).await;
    assert!(handle.snapshot().in_place);
    assert!(reg.cancel("replace-ul"));
    task.await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Cancelled);
    assert_eq!(target.file().as_deref(), Some(&b"the original"[..]));
}

#[tokio::test]
async fn cancelling_a_download_removes_the_local_partial() {
    let target = MemTarget::with_file(content(CHUNK_SIZE * 2));
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("out.bin");
    let part = part_of(&local, "cancel-dl");
    std::fs::write(&part, b"partial").unwrap();
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, "cancel-dl", TransferDirection::Download);

    assert!(reg.pause("cancel-dl"));
    let (sink, _) = recording_sink();
    let task = tokio::spawn(run(
        &target,
        TransferDirection::Download,
        &local,
        &handle,
        &reg,
        sink,
    ));
    wait_for(|| handle.state().tag() == TransferStateTag::Paused).await;
    assert!(reg.cancel("cancel-dl"));
    task.await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Cancelled);
    assert!(!part.exists(), "local partial removed on cancel");
    assert!(!local.exists(), "nothing lands under the destination name");
}

// ── a cancel while a probe is parked settles promptly (#4672) ───────────────

/// Run a download whose `park_stat_from`-th `stat` never resolves, cancel it
/// once that call is parked, and assert it settles as cancelled promptly,
/// exactly once, with its slot handed to a queued peer.
async fn cancel_during_parked_stat(park_stat_from: usize) {
    let target = MemTarget::with_file(content(CHUNK_SIZE * 2));
    target
        .park_stat_from
        .store(park_stat_from, Ordering::SeqCst);
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("out.bin");
    let reg = TransferRegistry::with_max_concurrent(1);
    let handle = enqueue(&reg, "parked", TransferDirection::Download);
    let peer = enqueue(&reg, "peer", TransferDirection::Download);
    let (sink, phases) = recording_sink();
    let task = tokio::spawn(run(
        &target,
        TransferDirection::Download,
        &local,
        &handle,
        &reg,
        sink,
    ));
    wait_for(|| target.stat_calls.load(Ordering::SeqCst) >= park_stat_from).await;
    // Parked inside the stint, the transfer holds the session's only slot.
    if park_stat_from > 1 {
        use crate::files::transfer::scheduler::Admission;
        assert_eq!(reg.request_slot(&peer), Admission::Queue);
    }
    assert!(reg.cancel("parked"));
    tokio::time::timeout(std::time::Duration::from_secs(5), task)
        .await
        .expect("a cancel during a parked probe settles promptly")
        .unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Cancelled);
    let phases = phases.lock().unwrap();
    let cancelled = phases
        .iter()
        .filter(|p| **p == TransferPhase::Cancelled)
        .count();
    assert_eq!(cancelled, 1, "exactly one terminal emit: {phases:?}");
    assert_eq!(phases.last(), Some(&TransferPhase::Cancelled));
    assert!(reg.get("parked").is_none(), "registry entry dropped");
    assert!(
        target.reads.lock().unwrap().is_empty(),
        "no bytes were read"
    );
    if park_stat_from > 1 {
        assert!(peer.state().is_active(), "the slot passed to the peer");
    } else {
        use crate::files::transfer::scheduler::Admission;
        assert_eq!(reg.request_slot(&peer), Admission::Run, "no slot was held");
    }
}

#[tokio::test]
async fn cancel_during_the_up_front_probe_settles_promptly() {
    cancel_during_parked_stat(1).await;
}

#[tokio::test]
async fn cancel_during_the_per_attempt_resume_probe_settles_promptly() {
    cancel_during_parked_stat(2).await;
}

// --- Relaunch after a crash (#5611) ---

/// An upload relaunched from checkpoint `start_offset` while the remote holds
/// `remote_partial` — longer than the checkpoint, as after a crash. Returns
/// the handle and every emitted row message.
async fn relaunch_upload_past_checkpoint(
    target: &Arc<MemTarget>,
    data: &[u8],
    remote_partial: &[u8],
    start_offset: u64,
) -> (Arc<TransferHandle>, Vec<String>) {
    target
        .files
        .lock()
        .unwrap()
        .insert(REMOTE.into(), remote_partial.to_vec());
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("in.bin");
    std::fs::write(&local, data).unwrap();
    let reg = TransferRegistry::new();
    let handle = reg.enqueue(
        "ul-relaunch",
        "agent-session",
        TransferDirection::Upload,
        "data.bin",
        REMOTE,
        data.len() as u64,
    );
    let fingerprint = local_fingerprint(&s(&local)).await.expect("source");
    handle.set_source_mtime(fingerprint.mtime);
    let messages = Arc::new(Mutex::new(Vec::new()));
    let rec = messages.clone();
    let sink: ProgressSink = Arc::new(move |p: &TransferProgress| {
        if let Some(m) = &p.message {
            rec.lock().unwrap().push(m.clone());
        }
    });
    run_ranged_transfer(
        target.clone(),
        TransferDirection::Upload,
        REMOTE.into(),
        s(&local),
        handle.clone(),
        reg,
        sink,
        start_offset,
    )
    .await;
    let messages = messages.lock().unwrap().clone();
    (handle, messages)
}

/// The crash left the remote partial past the checkpoint. A target that can
/// shorten it is trimmed back, and the upload resumes from the checkpoint.
#[tokio::test]
async fn a_relaunched_upload_trims_the_remote_partial_and_resumes() {
    let data = content(CHUNK_SIZE * 3 + 9);
    let checkpoint = CHUNK_SIZE as u64;
    let target = Arc::new(MemTarget::default());
    target.truncatable.store(true, Ordering::SeqCst);
    let past = &data[..CHUNK_SIZE * 2 - 7];

    let (handle, messages) =
        relaunch_upload_past_checkpoint(&target, &data, past, checkpoint).await;

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(target.file().unwrap(), data, "byte-exact");
    assert_eq!(*target.truncates.lock().unwrap(), vec![checkpoint]);
    assert_eq!(
        target.writes.lock().unwrap().first(),
        Some(&checkpoint),
        "resumed from the checkpoint, never from zero"
    );
    assert!(messages.is_empty(), "{messages:?}");
}

/// A target that cannot shorten a file (the default — an agent-hosted
/// session) restarts from zero, and the row says why.
#[tokio::test]
async fn a_relaunched_upload_past_the_checkpoint_restarts_when_untrimmable() {
    let data = content(CHUNK_SIZE * 3 + 9);
    let checkpoint = CHUNK_SIZE as u64;
    let target = Arc::new(MemTarget::default());
    let past = &data[..CHUNK_SIZE * 2 - 7];

    let (handle, messages) =
        relaunch_upload_past_checkpoint(&target, &data, past, checkpoint).await;

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(target.file().unwrap(), data, "byte-exact");
    assert!(target.truncates.lock().unwrap().is_empty());
    assert_eq!(target.writes.lock().unwrap().first(), Some(&0));
    assert!(
        messages
            .iter()
            .any(|m| m == super::super::attempt::UNTRIMMABLE_PARTIAL_NOTE),
        "{messages:?}"
    );
}

/// A relaunched download whose local partial runs past the checkpoint is
/// trimmed back and resumes from it (#5609).
#[tokio::test]
async fn a_relaunched_download_trims_the_local_partial_and_resumes() {
    let data = content(CHUNK_SIZE * 3 + 9);
    let checkpoint = CHUNK_SIZE as u64;
    let target = MemTarget::with_file(data.clone());
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("out.bin");
    std::fs::write(part_of(&local, "dl-relaunch"), &data[..CHUNK_SIZE * 2 - 7]).unwrap();
    let reg = TransferRegistry::new();
    let handle = reg.enqueue(
        "dl-relaunch",
        "agent-session",
        TransferDirection::Download,
        "data.bin",
        REMOTE,
        data.len() as u64,
    );
    let fingerprint = remote_fingerprint(target.as_ref(), REMOTE)
        .await
        .expect("source");
    handle.set_source_mtime(fingerprint.mtime);
    let (sink, _phases) = recording_sink();

    run_ranged_transfer(
        target.clone(),
        TransferDirection::Download,
        REMOTE.into(),
        s(&local),
        handle.clone(),
        reg,
        sink,
        checkpoint,
    )
    .await;

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(std::fs::read(&local).unwrap(), data);
    assert_eq!(target.reads.lock().unwrap().first(), Some(&checkpoint));
}

// ── a download never touches the file it replaces until it is done (#7299) ──

/// What the user had at the destination before the download started.
const ORIGINAL: &[u8] = b"the good copy the user already had";

/// The names in `dir`, sorted.
fn names_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

/// Replace, then cancel mid-transfer: the file that was there is still there,
/// byte for byte, and nothing else is left in the folder.
#[tokio::test]
async fn cancelling_a_replacing_download_keeps_the_original() {
    let target = MemTarget::with_file(content(CHUNK_SIZE * 3));
    // The second read never answers: the first chunk has been written.
    target.park_read_from.store(2, Ordering::SeqCst);
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("out.bin");
    std::fs::write(&local, ORIGINAL).unwrap();
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, "replace-cancel", TransferDirection::Download);
    let (sink, _) = recording_sink();
    let task = tokio::spawn(run(
        &target,
        TransferDirection::Download,
        &local,
        &handle,
        &reg,
        sink,
    ));
    wait_for(|| target.reads.lock().unwrap().len() >= 2).await;
    assert!(
        std::fs::read(&local).unwrap() == ORIGINAL,
        "a running download must not write onto the file it replaces"
    );

    assert!(reg.cancel("replace-cancel"));
    task.await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Cancelled);
    assert!(
        std::fs::read(&local).unwrap() == ORIGINAL,
        "a cancelled download must leave the original untouched"
    );
    assert_eq!(names_in(dir.path()), ["out.bin"], "no temp file left");
}

/// A failed attempt leaves the original in place while the transfer backs
/// off; the retry then completes and only then replaces it.
#[tokio::test]
async fn a_failed_replacing_download_keeps_the_original_until_it_completes() {
    let data = content(CHUNK_SIZE * 3);
    let target = MemTarget::with_file(data.clone());
    target.fail_read_call.store(2, Ordering::SeqCst);
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("out.bin");
    std::fs::write(&local, ORIGINAL).unwrap();
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, "replace-fail", TransferDirection::Download);
    let (sink, _) = recording_sink();
    let task = tokio::spawn(run(
        &target,
        TransferDirection::Download,
        &local,
        &handle,
        &reg,
        sink,
    ));
    wait_for(|| handle.state().tag() == TransferStateTag::Failed).await;
    assert!(
        std::fs::read(&local).unwrap() == ORIGINAL,
        "a failed download must not leave a truncated file under the real name"
    );

    task.await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(std::fs::read(&local).unwrap(), data);
    assert_eq!(names_in(dir.path()), ["out.bin"], "no temp file left");
    // The retry resumed from the bytes it had; it did not start over.
    assert_eq!(
        *target.reads.lock().unwrap(),
        vec![
            0,
            CHUNK_SIZE as u64,
            CHUNK_SIZE as u64,
            2 * CHUNK_SIZE as u64,
            3 * CHUNK_SIZE as u64
        ]
    );
}

/// A paused download keeps the original under the real name for as long as it
/// is paused; the resume continues from the paused offset and replaces it.
#[tokio::test]
async fn a_paused_replacing_download_keeps_the_original_and_resumes() {
    let data = content(CHUNK_SIZE * 3 + 5);
    let target = MemTarget::with_file(data.clone());
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("out.bin");
    std::fs::write(&local, ORIGINAL).unwrap();
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, "replace-pause", TransferDirection::Download);
    let pause_reg = reg.clone();
    *target.on_read.lock().unwrap() = Some(Box::new(move |call| {
        if call == 2 {
            pause_reg.pause("replace-pause");
        }
    }));
    let (sink, _) = recording_sink();
    let task = tokio::spawn(run(
        &target,
        TransferDirection::Download,
        &local,
        &handle,
        &reg,
        sink,
    ));
    wait_for(|| handle.state().tag() == TransferStateTag::Paused).await;
    assert!(
        std::fs::read(&local).unwrap() == ORIGINAL,
        "a paused download must not leave a half-written file under the real name"
    );

    assert!(reg.resume("replace-pause"));
    task.await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert_eq!(std::fs::read(&local).unwrap(), data);
    assert_eq!(names_in(dir.path()), ["out.bin"], "no temp file left");
    let step = CHUNK_SIZE as u64;
    assert_eq!(
        *target.reads.lock().unwrap(),
        vec![0, step, 2 * step, 3 * step],
        "the resume continues from the paused offset"
    );
}

/// A staged upload through an agent that renames over a file (#7361).
#[path = "ranged_replace_tests.rs"]
mod replace_tests;

/// No-clobber uploads and downloads unless Replace was confirmed (#7734).
#[path = "ranged_no_clobber_tests.rs"]
mod no_clobber_tests;

/// A download through an agent that is larger than this computer's free
/// space fails at once with the typed `disk_full` on the local side, before
/// a byte is read or written (#9200).
#[tokio::test]
async fn a_download_that_cannot_fit_locally_fails_at_once_with_disk_full() {
    let target = MemTarget::with_file(content(1024));
    *target.claimed_size.lock().unwrap() = Some(1 << 60);
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("data.bin");
    let reg = TransferRegistry::new();
    let handle = enqueue(&reg, "full", TransferDirection::Download);
    let events = Arc::new(Mutex::new(Vec::new()));
    let rec = events.clone();
    let sink: ProgressSink = Arc::new(move |p: &TransferProgress| {
        rec.lock()
            .expect("lock")
            .push((p.phase, p.code, p.side, p.attempt));
    });

    let task = tokio::spawn(run(
        &target,
        TransferDirection::Download,
        &local,
        &handle,
        &reg,
        sink,
    ));
    // A failed transfer waits for a manual retry; cancel ends it.
    wait_for(|| handle.state().tag() == TransferStateTag::Failed).await;
    assert!(reg.cancel("full"));
    task.await.unwrap();

    let events = events.lock().expect("lock").clone();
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
    assert!(target.reads.lock().unwrap().is_empty(), "nothing was read");
    assert!(!part_of(&local, "full").exists(), "no partial was written");
    assert!(!local.exists());
}
