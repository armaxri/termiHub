//! Backend-neutral attempt orchestration shared by the offset-resuming transfer
//! executors — SFTP (`super::sftp`), Docker (`super::docker`) and the local disk
//! (`super::local`) (#3567).
//!
//! Lifted out of the SFTP executor so every streaming backend drives the queue
//! state machine the same way:
//!
//! - the per-attempt vocabulary ([`StopReason`], [`AttemptOutcome`],
//!   [`AttemptsResult`]) and the throttled [`ProgressReporter`];
//! - the slot / pause / resume / cancel waits and the retry/backoff policy
//!   ([`handle_attempt_error`], [`settle_attempt`]);
//! - the per-transfer [`ResumeCursor`] and the before-every-attempt resume gate
//!   over the pure [`decide_resume`];
//! - the stall watchdog ([`guard_stall`]) that turns a wedged attempt into a
//!   retryable failure;
//! - the outer stint loop ([`drive_transfer`]) that acquires a slot, runs one
//!   Active stint, and settles pause / cancel / permanent failure.
//!
//! Every backend keeps only its own streaming primitive and its error type.

use std::any::Any;
use std::fmt::Display;
use std::future::Future;
use std::panic::AssertUnwindSafe;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::task::Poll;
use std::time::{Duration, Instant};

use tracing::{debug, error, info, warn};

use super::failure::{AttemptFailure, TransferFailure};
use super::registry::{TransferHandle, TransferRegistry};
use super::retry::{decide_resume, ResumeDecision, SourceFingerprint};
use super::state::{TransferEvent, TransferStateTag};
use super::{ProgressSink, ThroughputMeter, TransferPhase, TransferProgress, PROGRESS_THROTTLE};
use crate::errors::FileError;
use crate::files::copy::ChunkedCopyOutcome;

/// Why an in-flight attempt stopped short of completion (partial bytes kept).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum StopReason {
    /// The user requested a pause; the transfer can resume from the offset.
    Pause,
    /// The user requested cancellation; the caller cleans up the partial file.
    Cancel,
}

/// Outcome of running one transfer attempt.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum AttemptOutcome {
    /// The file was transferred to EOF. `transferred` is the total byte count.
    Completed { transferred: u64 },
    /// The `should_stop` probe asked to stop. `transferred` is the byte count
    /// reached so far (usable as a resume offset on the next attempt).
    Stopped {
        transferred: u64,
        reason: StopReason,
    },
    /// The peer cannot continue from a non-zero offset (a server rejecting the
    /// seek/append open, a container lacking the offset-read tool); the caller
    /// restarts this stint from byte zero. Never produced by the local
    /// executor (a local file can always be seeked), so it is unused when
    /// `local-transfer` is the only executor compiled in.
    #[cfg_attr(
        not(any(test, feature = "ssh", feature = "docker", feature = "ftp")),
        expect(dead_code, reason = "only the ssh/docker/ftp executors produce it")
    )]
    ResumeRejected,
}

/// Result of the retry loop for one Active stint.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum AttemptsResult {
    Completed,
    Cancelled,
    Paused,
    FailedPermanent,
}

/// Map a live handle's control flags to a stop decision for the copy loop.
pub(super) fn stop_reason(handle: &TransferHandle) -> Option<StopReason> {
    if handle.is_cancelled() {
        Some(StopReason::Cancel)
    } else if handle.take_pause_request() {
        Some(StopReason::Pause)
    } else {
        None
    }
}

/// Emit a `transfer-progress` event for `handle`'s current snapshot.
pub(super) fn emit(
    handle: &TransferHandle,
    sink: &ProgressSink,
    phase: TransferPhase,
    eta_secs: Option<u64>,
    message: Option<String>,
) {
    let snap = handle.snapshot();
    sink(&TransferProgress::from_snapshot(
        &snap, phase, eta_secs, message,
    ));
}

/// Emit the `transfer-progress` event of a failed attempt: its message and its
/// typed cause (#9130), so the row can word the reason and the next step.
fn emit_failure(
    handle: &TransferHandle,
    sink: &ProgressSink,
    phase: TransferPhase,
    message: String,
    failure: TransferFailure,
) {
    let snap = handle.snapshot();
    sink(&TransferProgress::from_snapshot(&snap, phase, None, Some(message)).with_failure(failure));
}

/// Report a failed attempt that is about to be retried (#9131).
///
/// The handle is `Failed { retryable }` during the backoff, but the transfer
/// moves on by itself, so the event reads `active` (as the next attempt's will)
/// and carries the attempt's error, its typed cause and the attempt count. A
/// row then says "Connection lost, retrying (2 of 3)…" instead of flashing a
/// failure, and the durable queue keeps the record it would prune for a
/// `failed` one. The next attempt's first progress event carries no message,
/// which clears the reason.
fn emit_retrying(
    handle: &TransferHandle,
    sink: &ProgressSink,
    message: String,
    failure: TransferFailure,
) {
    let snap = handle.snapshot();
    let mut progress =
        TransferProgress::from_snapshot(&snap, TransferPhase::Transferring, None, Some(message))
            .with_failure(failure);
    progress.state = TransferStateTag::Active;
    sink(&progress);
}

/// Throttled progress reporter shared across chunks of one attempt.
pub(super) struct ProgressReporter {
    handle: Arc<TransferHandle>,
    sink: ProgressSink,
    total: u64,
    progress: Arc<AtomicU64>,
    meter: ThroughputMeter,
    last_emit: Instant,
    last_sample: Instant,
    last_bytes: u64,
}

impl ProgressReporter {
    pub(super) fn new(
        handle: Arc<TransferHandle>,
        sink: ProgressSink,
        total: u64,
        progress: Arc<AtomicU64>,
        start_bytes: u64,
    ) -> Self {
        let now = Instant::now();
        Self {
            handle,
            sink,
            total,
            progress,
            meter: ThroughputMeter::default(),
            last_emit: now,
            last_sample: now,
            last_bytes: start_bytes,
        }
    }

    pub(super) fn report(&mut self, transferred: u64) {
        self.progress.store(transferred, Ordering::Relaxed);
        let now = Instant::now();
        let dt = now.saturating_duration_since(self.last_sample);
        let delta = transferred.saturating_sub(self.last_bytes);
        self.meter.record(delta, dt);
        self.last_sample = now;
        self.last_bytes = transferred;

        let speed = self.meter.speed_bps();
        self.handle.set_metrics(transferred, self.total, speed);

        if now.saturating_duration_since(self.last_emit) >= PROGRESS_THROTTLE {
            let eta = self.meter.eta_secs(self.total.saturating_sub(transferred));
            emit(
                &self.handle,
                &self.sink,
                TransferPhase::Transferring,
                eta,
                None,
            );
            self.last_emit = now;
        }
    }
}

/// Wait until a queued transfer is promoted to Active (returns `true`) or is
/// cancelled while waiting (returns `false`).
async fn wait_for_active(handle: &Arc<TransferHandle>, registry: &TransferRegistry) -> bool {
    use super::scheduler::Admission;
    // Cancelled before it ever asked (e.g. during an up-front probe, #4672):
    // settle without taking a slot.
    if handle.is_cancelled() {
        return false;
    }
    if registry.request_slot(handle) == Admission::Run {
        return true;
    }
    loop {
        if handle.is_cancelled() {
            return false;
        }
        if handle.state().is_active() {
            return true;
        }
        handle.wait_for_signal().await;
    }
}

/// Wait for a resume/retry request (returns `true`) or a cancel (returns
/// `false`) on a paused/failed transfer.
async fn wait_for_resume(handle: &Arc<TransferHandle>) -> bool {
    loop {
        if handle.is_cancelled() {
            return false;
        }
        if handle.take_resume_request() {
            return true;
        }
        handle.wait_for_signal().await;
    }
}

/// Sleep for `delay`, returning `true` if the transfer was cancelled meanwhile.
async fn cancellable_backoff(handle: &Arc<TransferHandle>, delay: Duration) -> bool {
    tokio::select! {
        _ = tokio::time::sleep(delay) => handle.is_cancelled(),
        _ = handle.wait_for_signal() => handle.is_cancelled(),
    }
}

/// Translate a [`ChunkedCopyOutcome`] into an [`AttemptOutcome`].
#[cfg_attr(
    not(any(feature = "ssh", feature = "docker", feature = "local-transfer")),
    allow(
        dead_code,
        reason = "the FTP executor streams through its own primitive"
    )
)]
pub(super) fn map_copy_outcome(outcome: ChunkedCopyOutcome<StopReason>) -> AttemptOutcome {
    match outcome {
        ChunkedCopyOutcome::Completed { transferred } => AttemptOutcome::Completed { transferred },
        ChunkedCopyOutcome::Stopped {
            transferred,
            reason,
        } => AttemptOutcome::Stopped {
            transferred,
            reason,
        },
    }
}

/// Close an attempt's writer and wait until it is closed (#6040).
///
/// A complete copy is complete only then: pipelined writes are acknowledged
/// asynchronously, a server may hold data back until the close, and it reports
/// there that it could not keep it. After an attempt stopped short (pause /
/// cancel) it is best effort, so the bytes counted as transferred have landed;
/// the next attempt byte-verifies the destination anyway.
#[cfg_attr(
    not(any(feature = "ssh", feature = "docker", feature = "local-transfer")),
    allow(
        dead_code,
        reason = "the FTP executor streams through its own primitive"
    )
)]
pub(super) async fn close_writer<W: tokio::io::AsyncWrite + Unpin>(
    writer: &mut W,
    outcome: &ChunkedCopyOutcome<StopReason>,
) -> std::io::Result<()> {
    use tokio::io::AsyncWriteExt;
    let closed = match tokio::time::timeout(STALL_TIMEOUT, writer.shutdown()).await {
        Ok(closed) => closed,
        Err(_) => Err(std::io::Error::new(
            std::io::ErrorKind::TimedOut,
            "no answer to the close",
        )),
    };
    match (outcome, closed) {
        (ChunkedCopyOutcome::Stopped { .. }, Err(e)) => {
            debug!(error = %e, "could not settle writer after stop (best-effort)");
            Ok(())
        }
        (_, closed) => closed,
    }
}

/// Longest a failed or finished attempt waits for the far end to close a file
/// whose data no longer matters (a failed attempt's destination, a source).
#[cfg_attr(
    not(any(feature = "ssh", feature = "docker")),
    allow(dead_code, reason = "only a remote end is waited for")
)]
pub(super) const RELEASE_TIMEOUT: Duration = Duration::from_secs(5);

/// Resume bookkeeping carried across the attempts and Active stints of one
/// transfer (#3567).
#[derive(Debug, Clone, Copy)]
pub(super) struct ResumeCursor {
    /// Bytes the previous attempt reached — the *requested* resume offset,
    /// re-verified by [`apply_resume_gate`] before the next attempt appends.
    pub(super) offset: u64,
    /// Source size (`0` = unknown).
    pub(super) total: u64,
    /// Source identity when the bytes now at the destination were read.
    pub(super) baseline: Option<SourceFingerprint>,
}

/// How a **rehydrated** transfer (relaunched from its persisted checkpoint,
/// #3199) starts, decided by [`decide_rehydrate`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum RehydrateStart {
    /// Nothing to resume (the checkpoint is at byte zero).
    Fresh,
    /// Keep the checkpoint. `verified` is `true` when the source mtime matched
    /// the persisted one, `false` when only the size could be compared (a
    /// legacy record without an mtime, or a server that reports none).
    Resume { verified: bool },
    /// The source size no longer matches the persisted total (or the source
    /// can no longer be stat'ed) → restart from zero.
    RestartSizeChanged,
    /// Same size, but the source mtime differs from the persisted one: the
    /// file was rewritten while the app was closed (#3572) → restart from zero.
    RestartMtimeChanged,
}

impl RehydrateStart {
    /// The byte offset the first stint starts from, given the checkpoint.
    pub(super) fn offset(self, start_offset: u64) -> u64 {
        match self {
            RehydrateStart::Resume { .. } => start_offset,
            _ => 0,
        }
    }
}

/// Decide how a rehydrated transfer starts (#3199, #3572). Pure.
///
/// The persisted checkpoint carries the source's `total` size and, since
/// #3572, its mtime when the checkpointed bytes were read. The source must
/// still match both: a changed size, or a changed mtime at the same size (a
/// same-size rewrite while the app was closed), restarts from zero instead of
/// splicing two versions. When either side has no mtime (a legacy record, or a
/// server that does not report one) only the size can be compared, and the
/// resume is marked unverified. The destination is still byte-verified before
/// the first append.
pub(super) fn decide_rehydrate(
    start_offset: u64,
    persisted_total: u64,
    persisted_mtime: Option<u64>,
    current: Option<SourceFingerprint>,
) -> RehydrateStart {
    if start_offset == 0 {
        return RehydrateStart::Fresh;
    }
    if persisted_total > 0 && current.map(|fp| fp.size) != Some(persisted_total) {
        return RehydrateStart::RestartSizeChanged;
    }
    match (persisted_mtime, current.and_then(|fp| fp.mtime)) {
        (Some(before), Some(now)) if before != now => RehydrateStart::RestartMtimeChanged,
        (Some(_), Some(_)) => RehydrateStart::Resume { verified: true },
        _ => RehydrateStart::Resume { verified: false },
    }
}

/// The offset a rehydrated transfer starts from, with the persisted total and
/// mtime read off `handle` (seeded from the checkpoint by the relaunch). Logs
/// why a checkpoint is discarded or only size-verified, then records the
/// current source mtime on the handle so the next checkpoint persists it.
/// `backend` labels the logs.
pub(super) fn rehydrate_start_offset(
    start_offset: u64,
    handle: &TransferHandle,
    current: Option<SourceFingerprint>,
    backend: &'static str,
) -> u64 {
    let persisted_total = handle.snapshot().total;
    let persisted_mtime = handle.source_mtime();
    let start = decide_rehydrate(start_offset, persisted_total, persisted_mtime, current);
    let id = &handle.transfer_id;
    let current_mtime = current.and_then(|fp| fp.mtime);
    match start {
        RehydrateStart::Fresh | RehydrateStart::Resume { verified: true } => {}
        RehydrateStart::Resume { verified: false } => {
            info!(backend, transfer_id = %id, start_offset, ?persisted_mtime, ?current_mtime,
                "resuming checkpoint with a size-only check; no source mtime to compare, \
                 so the resume is unverified");
        }
        RehydrateStart::RestartSizeChanged => {
            info!(backend, transfer_id = %id, start_offset, persisted_total, ?current,
                "source size changed since the checkpoint; restarting from zero");
        }
        RehydrateStart::RestartMtimeChanged => {
            info!(backend, transfer_id = %id, start_offset, ?persisted_mtime, ?current_mtime,
                "source modified since the checkpoint (same size, new mtime); restarting from zero");
        }
    }
    handle.set_source_mtime(current_mtime);
    start.offset(start_offset)
}

/// Adopt `current` as the source baseline for a copy (re)starting from byte
/// zero, refreshing the known total.
pub(super) fn rebase_cursor(
    cursor: &mut ResumeCursor,
    handle: &TransferHandle,
    current: Option<SourceFingerprint>,
) {
    cursor.baseline = current;
    handle.set_source_mtime(current.and_then(|fp| fp.mtime));
    if let Some(fp) = current {
        cursor.total = fp.size;
    }
    handle.set_metrics(cursor.offset, cursor.total, 0);
}

/// Re-verify the resume point immediately before an attempt appends
/// (#3567), using the source fingerprint and destination size just
/// read over the attempt's own channel.
///
/// Runs before **every** attempt, not once per stint: a retry after a dropped
/// connection must not trust the optimistic byte counter (pipelined writes can
/// be lost in flight — seeking past them would leave a hole), and the source
/// may have changed while the transfer was paused or backing off. Any doubt
/// restarts from byte zero, which is always correct. `backend` labels the logs.
#[cfg_attr(
    not(feature = "local-transfer"),
    allow(
        dead_code,
        reason = "only the local-disk executor gates through apply_resume_gate"
    )
)]
pub(super) fn apply_resume_gate(
    cursor: &mut ResumeCursor,
    handle: &TransferHandle,
    sink: &ProgressSink,
    current: Option<SourceFingerprint>,
    present: Option<u64>,
    backend: &'static str,
) {
    apply_partial_gate(
        cursor,
        handle,
        sink,
        current,
        PartialProbe::measured(present),
        backend,
    );
}

/// [`apply_resume_gate`] over a destination partial that may carry a reason
/// why it cannot be trusted ([`PartialProbe::restart_note`]). When the gate
/// then restarts from zero because the partial failed its byte-verify, that
/// reason is emitted on the row, so the restart is never silent (#5611).
pub(super) fn apply_partial_gate(
    cursor: &mut ResumeCursor,
    handle: &TransferHandle,
    sink: &ProgressSink,
    current: Option<SourceFingerprint>,
    partial: PartialProbe,
    backend: &'static str,
) {
    let PartialProbe {
        present,
        restart_note,
    } = partial;
    if cursor.offset == 0 {
        rebase_cursor(cursor, handle, current);
        return;
    }
    let requested = cursor.offset;
    let decision = decide_resume(requested, cursor.baseline, current, present, cursor.total);
    cursor.offset = decision.offset();
    if cursor.offset == 0 {
        rebase_cursor(cursor, handle, current);
    }
    let id = &handle.transfer_id;
    match decision {
        ResumeDecision::Resume(offset) => {
            info!(backend, transfer_id = %id, requested, offset, "resuming from verified offset");
        }
        ResumeDecision::Fresh => {}
        ResumeDecision::RestartSourceChanged => {
            info!(backend, transfer_id = %id, requested, ?current, "source changed; restarting from zero");
            // Emitted after the rebase, so the event already shows the restart.
            emit(
                handle,
                sink,
                TransferPhase::Transferring,
                None,
                Some("source file changed; restarting from start".to_string()),
            );
        }
        ResumeDecision::RestartUnverified => {
            info!(backend, transfer_id = %id, requested, ?present, ?restart_note, "partial failed byte-verify; restarting from zero");
            if let Some(note) = restart_note {
                emit(handle, sink, TransferPhase::Transferring, None, Some(note));
            }
        }
    }
}

/// What a resume probe found at the destination: the bytes present there and,
/// when the partial could not be brought back to the checkpoint, why — the
/// reason the row shows if the gate then restarts from zero (#5611).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(super) struct PartialProbe {
    /// Bytes at the destination right now (`None` = absent / un-stattable).
    pub present: Option<u64>,
    /// Why the partial runs past the checkpoint and stays there.
    pub restart_note: Option<String>,
}

impl PartialProbe {
    /// A measured partial with nothing to explain.
    pub fn measured(present: Option<u64>) -> Self {
        Self {
            present,
            restart_note: None,
        }
    }
}

/// Row message for an upload (or a remote-to-remote copy, #5737) whose remote
/// partial runs past the checkpoint on a protocol that cannot shorten a remote
/// file (FTP, an agent-hosted session).
pub(super) const UNTRIMMABLE_PARTIAL_NOTE: &str =
    "remote partial is past the last checkpoint and cannot be trimmed; restarting from start";

/// Bring a resumed **upload's** remote partial back to the `requested`
/// checkpoint before the resume gate checks it (#5611) — the remote twin of
/// [`local_partial_size`].
///
/// After a crash the remote partial usually holds bytes written after the
/// last persisted checkpoint, and the gate restarts a destination "longer than
/// we wrote" from zero. `truncate(len)` shortens the remote file to `len`
/// bytes and confirms it (SFTP `setstat` size, `truncate` in a container);
/// once it succeeds the gate sees the checkpoint itself and resumes there,
/// still byte-verified against the unchanged source.
///
/// A partial no longer than the checkpoint is left as is. A protocol that
/// cannot shorten a remote file answers [`FileError::NotSupported`], and a
/// failed trim any other error: the untrimmed size is reported, so the gate
/// restarts from zero (a fresh upload truncates, which is always correct), and
/// the probe carries the reason for the row.
pub(super) async fn trim_remote_partial<F, Fut>(
    present: Option<u64>,
    requested: u64,
    truncate: F,
) -> PartialProbe
where
    F: FnOnce(u64) -> Fut,
    Fut: Future<Output = Result<(), FileError>>,
{
    let Some(size) = present else {
        return PartialProbe::measured(None);
    };
    if requested == 0 || size <= requested {
        return PartialProbe::measured(present);
    }
    match truncate(requested).await {
        Ok(()) => {
            debug!(
                present = size,
                requested, "trimmed the remote partial to its checkpoint"
            );
            PartialProbe::measured(Some(requested))
        }
        Err(FileError::NotSupported) => {
            info!(
                present = size,
                requested, "remote partial past the checkpoint cannot be trimmed"
            );
            PartialProbe {
                present,
                restart_note: Some(UNTRIMMABLE_PARTIAL_NOTE.to_string()),
            }
        }
        Err(e) => {
            warn!(present = size, requested, error = %e, "could not trim the remote partial");
            PartialProbe {
                present,
                restart_note: Some(format!(
                    "could not trim the remote partial to the last checkpoint ({e}); \
                     restarting from start"
                )),
            }
        }
    }
}

/// The filesystem path a transfer's local `path` stands for: a raw address
/// (a path that is not valid UTF-8, #7853) decoded into its bytes, any other
/// path as it is. Every local file a transfer touches goes through this, so
/// the queue carries such a path as its raw address end to end.
pub(super) fn local_fs_path(path: &str) -> std::io::Result<std::path::PathBuf> {
    crate::files::raw_path::fs_path(path)
}

/// Identity (size + mtime) of a local file, for the source-change gate.
pub(super) async fn local_fingerprint(path: &str) -> Option<SourceFingerprint> {
    let meta = tokio::fs::metadata(local_fs_path(path).ok()?).await.ok()?;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .and_then(|d| u64::try_from(d.as_nanos()).ok());
    Some(SourceFingerprint {
        size: meta.len(),
        mtime,
    })
}

/// Size of a local file, or `None` when absent / un-stattable.
pub(super) async fn local_size(path: &str) -> Option<u64> {
    let path = local_fs_path(path).ok()?;
    tokio::fs::metadata(path).await.map(|m| m.len()).ok()
}

/// Size of a resumed download's local partial, trimmed to the `requested`
/// offset first (#5609).
///
/// The copy keeps writing between the checkpoints it persists, so after a
/// crash the partial is usually longer than the checkpoint a relaunch resumes
/// from. Those extra bytes are dropped (they are fetched again), so the
/// resume gate sees the checkpoint itself rather than a partial "longer than
/// we wrote", which it would restart from zero. A shorter partial is left as
/// is; a failed trim reports the untrimmed size, so the gate still restarts.
pub(super) async fn local_partial_size(path: &str, requested: u64) -> Option<u64> {
    let present = local_size(path).await?;
    if requested == 0 || present <= requested {
        return Some(present);
    }
    let trimmed = async {
        let file = tokio::fs::OpenOptions::new()
            .write(true)
            .open(local_fs_path(path)?)
            .await?;
        file.set_len(requested).await?;
        file.sync_all().await
    };
    match trimmed.await {
        Ok(()) => {
            debug!(
                present,
                requested, "trimmed the local partial to its checkpoint"
            );
            Some(requested)
        }
        Err(e) => {
            warn!(present, requested, error = %e, "could not trim the local partial");
            Some(present)
        }
    }
}

/// Open the local destination for a resumed download: the existing partial is
/// opened for writing and the file pointer is seeked to `offset` so the copy
/// appends rather than truncates. A zero offset creates/truncates the file.
#[cfg_attr(
    not(any(feature = "ssh", feature = "docker", feature = "local-transfer")),
    allow(
        dead_code,
        reason = "the FTP executor streams through its own primitive"
    )
)]
pub(super) async fn open_local_dest(
    local_path: &str,
    offset: u64,
) -> std::io::Result<tokio::fs::File> {
    use tokio::io::AsyncSeekExt;
    let local_path = local_fs_path(local_path)?;
    if offset == 0 {
        return tokio::fs::File::create(local_path).await;
    }
    let mut f = tokio::fs::OpenOptions::new()
        .write(true)
        .open(local_path)
        .await?;
    f.seek(std::io::SeekFrom::Start(offset)).await?;
    Ok(f)
}

/// Open the local source for a resumed upload: the file is opened for reading
/// and seeked to `offset` so only the not-yet-sent tail is streamed.
#[cfg_attr(
    not(any(feature = "ssh", feature = "docker", feature = "local-transfer")),
    allow(
        dead_code,
        reason = "the FTP executor streams through its own primitive"
    )
)]
pub(super) async fn open_local_read(
    local_path: &str,
    offset: u64,
) -> std::io::Result<tokio::fs::File> {
    use tokio::io::AsyncSeekExt;
    let mut f = tokio::fs::File::open(local_fs_path(local_path)?).await?;
    if offset > 0 {
        f.seek(std::io::SeekFrom::Start(offset)).await?;
    }
    Ok(f)
}

/// The local file of a transfer (#7299).
///
/// For an **upload** it is the source, read as is. For a **download** it is the
/// destination, and the attempts never write it: they write a hidden sibling
/// ([`crate::files::partial::partial_path`], tagged with the transfer id so a
/// relaunch finds it again) that [`finish`](Self::finish) renames over the
/// destination once the transfer has completed. Until then the destination
/// holds whatever was there before — a cancel, a pause or a failure leaves it
/// untouched — and [`discard`](Self::discard) removes only the partial.
///
/// A local path that is not valid UTF-8 is given as its raw address
/// (#7853): the partial is then built on its bytes, and `work` is the
/// partial's own address.
#[derive(Debug, Clone)]
pub(super) struct LocalEnd {
    /// The path the attempts open: the source, or the download's partial,
    /// as an address ([`local_fs_path`] decodes it).
    work: String,
    /// The download's destination; `None` for an upload.
    replaces: Option<std::path::PathBuf>,
    /// The bits a download carries from its source when it creates the
    /// destination (#7727); `None` when the source's bits are unknown.
    mode: Option<u32>,
}

impl LocalEnd {
    /// The local end of a transfer of `local_path`: the source of an upload,
    /// or (`download`) the destination that the partial will replace.
    pub(super) async fn new(download: bool, local_path: &str, transfer_id: &str) -> Self {
        if !download {
            return Self {
                work: local_path.to_string(),
                replaces: None,
                mode: None,
            };
        }
        use crate::files::partial::{partial_path, resolve_destination};
        use crate::files::raw_path::address_of;
        // A path that does not decode stays as given; opening it fails.
        let requested =
            local_fs_path(local_path).unwrap_or_else(|_| std::path::PathBuf::from(local_path));
        // A link at the destination keeps pointing at the file that is replaced.
        let resolved = resolve_destination(&requested).await;
        let dest = match resolved.to_str() {
            Some(_) => resolved,
            None => requested,
        };
        let part = partial_path(&dest, transfer_id);
        Self {
            work: address_of(&part),
            replaces: Some(dest),
            mode: None,
        }
    }

    /// Carry the remote source's bits `mode` onto a download (#7727): the
    /// partial is owner-only from now on, while its bytes arrive, and takes
    /// the source's bits just before it becomes a new destination. `None`
    /// (the source's bits are unknown) keeps the defaults. An upload's source
    /// is never touched.
    #[cfg_attr(
        not(any(feature = "ssh", feature = "docker", feature = "local-transfer")),
        allow(dead_code, reason = "an FTP transfer keeps the default bits")
    )]
    pub(super) async fn carry_mode(&mut self, mode: Option<u32>) {
        if self.replaces.is_none() || mode.is_none() {
            return;
        }
        self.mode = mode;
        let part = self.work_path();
        if let Err(e) = super::mode::make_local_private(&part).await {
            super::mode::refused("make the partial owner-only", &self.work, e);
        }
    }

    /// The path an attempt reads (upload) or writes (download).
    pub(super) fn path(&self) -> &str {
        &self.work
    }

    /// [`path`](Self::path) on the filesystem. `work` is either a path or
    /// an address built by [`crate::files::raw_path::address_of`], which
    /// always decodes; a source given as a malformed raw address stays as
    /// it is and fails to open.
    fn work_path(&self) -> std::path::PathBuf {
        local_fs_path(&self.work).unwrap_or_else(|_| std::path::PathBuf::from(&self.work))
    }

    /// Settle a download attempt: when it `Completed`, move the partial over
    /// the destination. An upload, or an attempt that stopped short, passes
    /// through. A failed move fails the attempt, so it is retried from the
    /// partial, which is still complete.
    ///
    /// A transfer that must not replace an existing file (#7734) refuses a
    /// destination that is there by then — also one spelled in another case
    /// in a folder that does not tell names apart by case — and records the
    /// refusal on `handle`, so it is not retried.
    pub(super) async fn finish(
        &self,
        outcome: AttemptOutcome,
        handle: &TransferHandle,
    ) -> std::io::Result<AttemptOutcome> {
        if let (Some(dest), AttemptOutcome::Completed { .. }) = (&self.replaces, outcome) {
            let part = self.work_path();
            let part = part.as_path();
            // The source's bits; a file this replaces gives its own instead.
            if let Some(mode) = self.mode {
                if let Err(e) = super::mode::set_local_mode(part, mode).await {
                    super::mode::refused("carry the source's mode", &self.work, e);
                }
            }
            if handle.no_clobber() {
                crate::files::partial::promote_new(part, dest)
                    .await
                    .map_err(|e| {
                        if e.kind() == std::io::ErrorKind::AlreadyExists {
                            let refusal = handle.refuse_existing(&dest.to_string_lossy());
                            std::io::Error::new(e.kind(), refusal)
                        } else {
                            e
                        }
                    })?;
            } else {
                crate::files::partial::promote(part, dest).await?;
            }
        }
        Ok(outcome)
    }

    /// The refusal of a download whose remaining `needed` bytes cannot fit on
    /// this computer (#9135), checked on the partial's filesystem before an
    /// attempt writes it. `None` for an upload, or when it fits, or when the
    /// OS does not say how much is free.
    #[cfg_attr(
        not(feature = "ssh"),
        allow(dead_code, reason = "the SFTP executor asks for the message itself")
    )]
    pub(super) async fn space_refusal(&self, needed: u64) -> Option<String> {
        local_space_refusal(&self.download_partial()?, needed).await
    }

    /// The partial a download writes on this computer; `None` for an upload,
    /// which writes nothing here.
    pub(super) fn download_partial(&self) -> Option<std::path::PathBuf> {
        self.replaces.as_ref().map(|_| self.work_path())
    }

    /// Best-effort removal of a cancelled download's partial. The destination
    /// is never touched, and neither is an upload's source.
    pub(super) async fn discard(&self) {
        if self.replaces.is_none() {
            return;
        }
        if let Err(e) = crate::files::partial::discard(&self.work_path()).await {
            debug!(error = %e, "could not remove a partial download (best-effort)");
        }
    }
}

/// The remote file an upload or a remote→remote copy writes (#7299).
///
/// Where the server can replace a file in one step, the attempts write a
/// hidden sibling ([`crate::files::partial::remote_partial_path`], tagged with
/// the transfer id so a relaunch finds it again), which is moved over the
/// destination once the transfer has completed: until then the destination
/// holds whatever was there before. Otherwise the attempts write the
/// destination itself, as every upload did before, and a stopped transfer may
/// leave it partly written.
///
/// Either way a cancel removes only what the transfer itself created — the
/// partial, or a destination that was not there when it started — never a
/// file the user already had.
#[cfg_attr(
    not(any(
        feature = "ssh",
        feature = "docker",
        feature = "ftp",
        feature = "local-transfer"
    )),
    allow(
        dead_code,
        reason = "only the SFTP, FTP, Docker and ranged executors stage a remote file"
    )
)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RemoteDest {
    /// Write `work`, then move it over `dest`.
    Staged { work: String, dest: String },
    /// Write `dest` itself. `existed`: a file was there when the transfer
    /// was planned, so a cancel leaves it as it is.
    InPlace { dest: String, existed: bool },
}

#[cfg_attr(
    not(any(
        feature = "ssh",
        feature = "docker",
        feature = "ftp",
        feature = "local-transfer"
    )),
    allow(
        dead_code,
        reason = "only the SFTP, FTP, Docker and ranged executors stage a remote file"
    )
)]
impl RemoteDest {
    /// A staged write to `dest` for the transfer `transfer_id`.
    pub(crate) fn staged(dest: &str, transfer_id: &str) -> Self {
        RemoteDest::Staged {
            work: crate::files::partial::remote_partial_path(dest, transfer_id),
            dest: dest.to_string(),
        }
    }

    /// The path the attempts write.
    pub(crate) fn path(&self) -> &str {
        match self {
            RemoteDest::Staged { work, .. } => work,
            RemoteDest::InPlace { dest, .. } => dest,
        }
    }

    /// Whether the attempts write the destination itself (so a stopped
    /// transfer may leave it partly written).
    pub(crate) fn in_place(&self) -> bool {
        matches!(self, RemoteDest::InPlace { .. })
    }

    /// The file this transfer creates (#7727): the staged partial, or a
    /// destination that was not there. `None` when it writes the user's
    /// existing file in place, which keeps its own bits.
    #[cfg_attr(
        not(any(feature = "ssh", feature = "docker", feature = "local-transfer")),
        allow(dead_code, reason = "an FTP transfer keeps the default bits")
    )]
    pub(crate) fn created(&self) -> Option<&str> {
        // Exactly what a cancel may remove: what the transfer itself made.
        self.removable()
    }

    /// The `(partial, destination)` a completed transfer moves, if staged.
    pub(crate) fn rename(&self) -> Option<(&str, &str)> {
        match self {
            RemoteDest::Staged { work, dest } => Some((work, dest)),
            RemoteDest::InPlace { .. } => None,
        }
    }

    /// The refusal of an in-place write (#7734) by a transfer that must not
    /// replace an existing file, when the destination was there as it was
    /// planned and nothing of this transfer has been written yet (`offset`
    /// 0). Recorded on `handle`, so it is not retried. A staged write is
    /// checked just before its final move instead.
    pub(crate) fn refuse_in_place(&self, handle: &TransferHandle, offset: u64) -> Option<String> {
        match self {
            RemoteDest::InPlace {
                dest,
                existed: true,
            } if offset == 0 && handle.no_clobber() => Some(handle.refuse_existing(dest)),
            _ => None,
        }
    }

    /// The file a cancel may remove: the partial, or a destination the
    /// transfer created. `None` when that would remove the user's file.
    pub(crate) fn removable(&self) -> Option<&str> {
        match self {
            RemoteDest::Staged { work, .. } => Some(work),
            RemoteDest::InPlace {
                dest,
                existed: false,
            } => Some(dest),
            RemoteDest::InPlace { existed: true, .. } => None,
        }
    }
}

/// How long an attempt may go without moving a single byte before it is
/// abandoned as stalled and retried (#3567).
///
/// A transfer channel's pipelined SFTP requests wait far longer than this for
/// their replies (`stream_request_timeout` in `backends::ssh::sftp`, #7995), so
/// on a slow link the requests queued behind others do not fail while data
/// still arrives, and a channel that dies mid-transfer is ended by this guard
/// instead (with its pause/cancel); a `docker exec` stream whose daemon
/// connection wedges behaves the same. It must stay within the SFTP module's
/// `STREAM_STALL_BOUND`. Progress advances once per 256 KiB chunk, so 60 s only
/// trips below ~4 KiB/s — a link that slow is indistinguishable from a dead
/// one, and a false trip merely retries from the verified offset.
pub const STALL_TIMEOUT: Duration = Duration::from_secs(60);

/// How often [`guard_stall`] samples progress and the cancel flag.
const STALL_TICK: Duration = Duration::from_millis(250);

/// Drive one attempt under a stall watchdog: resolves with the attempt's own
/// result, with [`AttemptOutcome::Stopped`]/`Cancel` as soon as the transfer is
/// cancelled (even while an I/O call is wedged — the attempt future is dropped,
/// which tears down its channel / exec stream), or with `stalled(..)` once
/// `progress` has not moved for `stall_timeout` — which the retry loop treats
/// like any other failed attempt (backoff, fresh channel, verified resume).
pub(super) async fn guard_stall<F, E>(
    attempt: F,
    progress: &AtomicU64,
    handle: &TransferHandle,
    stall_timeout: Duration,
    stalled: fn(String) -> E,
) -> Result<AttemptOutcome, E>
where
    F: std::future::Future<Output = Result<AttemptOutcome, E>>,
{
    tokio::pin!(attempt);
    let mut last = progress.load(Ordering::Relaxed);
    let mut last_change = Instant::now();
    let mut tick = tokio::time::interval(STALL_TICK);
    loop {
        tokio::select! {
            result = &mut attempt => return result,
            _ = tick.tick() => {
                let now = progress.load(Ordering::Relaxed);
                if handle.is_cancelled() {
                    return Ok(AttemptOutcome::Stopped {
                        transferred: now,
                        reason: StopReason::Cancel,
                    });
                }
                if now != last {
                    last = now;
                    last_change = Instant::now();
                } else if last_change.elapsed() >= stall_timeout {
                    return Err(stalled(format!(
                        "transfer stalled: no data moved for {}s",
                        stall_timeout.as_secs()
                    )));
                }
            }
        }
    }
}

/// How one guarded probe ended — see [`guard_probe`].
#[derive(Debug)]
pub(super) enum Probed<T> {
    /// The probe resolved with its own output.
    Done(T),
    /// The transfer was cancelled while the probe was still pending; the probe
    /// future was dropped.
    Cancelled,
    /// The probe made no progress for the whole timeout (a dead connection).
    TimedOut,
}

/// Run a probe or channel open that moves no transfer bytes — a fingerprint,
/// a capability probe, a dedicated-channel open — so that cancellation and a
/// dead connection both interrupt it (#4672).
///
/// Resolves with the probe's output, with [`Probed::Cancelled`] as soon as the
/// handle's token is cancelled (immediately when it already was — the probe is
/// then never polled), or with [`Probed::TimedOut`] once `timeout` elapses. A
/// cancelled or timed-out probe is dropped, which tears down whatever it was
/// waiting on. The caller decides how each outcome settles: an up-front probe
/// falls through to [`drive_transfer`], which settles a cancel exactly once;
/// a per-attempt probe returns [`AttemptsResult::Cancelled`] or treats the
/// timeout as a failed attempt.
pub(super) async fn guard_probe<F: Future>(
    probe: F,
    handle: &TransferHandle,
    timeout: Duration,
) -> Probed<F::Output> {
    tokio::select! {
        biased;
        _ = handle.token.cancelled() => Probed::Cancelled,
        output = probe => Probed::Done(output),
        _ = tokio::time::sleep(timeout) => Probed::TimedOut,
    }
}

/// The message of a probe that timed out after `timeout`.
pub(super) fn probe_timed_out(what: &str, timeout: Duration) -> String {
    format!("{what}: timed out after {}s", timeout.as_secs())
}

/// The refusal of writing `needed` more bytes to `work` on this computer
/// (#9135): "Not enough space on this computer: …", or `None` when it fits
/// or the OS does not say how much is free.
async fn local_space_refusal(work: &std::path::Path, needed: u64) -> Option<String> {
    let available = crate::files::free_space::local_available_async(work).await;
    crate::files::free_space::shortfall(needed, available)
        .map(|short| short.message("this computer"))
}

/// A transfer refused before it starts because the rest of it cannot fit on
/// this computer (#9200); its typed cause is `disk_full` on the local side.
#[cfg(any(feature = "docker", feature = "ftp", feature = "local-transfer"))]
#[derive(Debug)]
struct NoLocalSpace(String);

#[cfg(any(feature = "docker", feature = "ftp", feature = "local-transfer"))]
impl Display for NoLocalSpace {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

#[cfg(any(feature = "docker", feature = "ftp", feature = "local-transfer"))]
impl AttemptFailure for NoLocalSpace {
    fn failure(&self) -> TransferFailure {
        TransferFailure::new(
            crate::errors::FileErrorKind::DiskFull,
            super::failure::TransferSide::Local,
        )
    }
}

/// Refuse an attempt up front when the rest of the file cannot fit where it
/// is written on this computer (#9200), the way the SFTP executor does
/// (#9135). `work` is the file the attempt writes here (a download's
/// partial, a local copy's temp file), or `None` when it writes nothing
/// here. Call it after the resume gate settled `cursor.offset`.
///
/// Returns `Some(..)` when the stint ends: the transfer fails at once with
/// the typed `disk_full` cause (a full disk is not retried), or it was
/// cancelled during the check. An unknown size, an unknown free space or a
/// check that does not answer in time lets the attempt run.
#[cfg(any(feature = "docker", feature = "ftp", feature = "local-transfer"))]
pub(super) async fn refuse_short_local_space(
    work: Option<std::path::PathBuf>,
    cursor: &ResumeCursor,
    handle: &Arc<TransferHandle>,
    sink: &ProgressSink,
    attempt: u32,
    backend: &'static str,
) -> Option<AttemptsResult> {
    let work = work?;
    let needed = cursor.total.saturating_sub(cursor.offset);
    if cursor.total == 0 || needed == 0 {
        return None;
    }
    let refusal = match guard_probe(local_space_refusal(&work, needed), handle, STALL_TIMEOUT).await
    {
        Probed::Done(refusal) => refusal?,
        Probed::Cancelled => {
            handle.transition(TransferEvent::Cancel);
            return Some(AttemptsResult::Cancelled);
        }
        Probed::TimedOut => return None,
    };
    handle_attempt_error(handle, sink, attempt, &NoLocalSpace(refusal), backend).await
}

/// Apply the retry/backoff policy after a failed attempt. Returns `Some(...)`
/// when the stint should end (cancelled while backing off, or the retry budget
/// is exhausted), or `None` to loop and retry from the current offset.
pub(super) async fn handle_attempt_error<E: Display + AttemptFailure>(
    handle: &Arc<TransferHandle>,
    sink: &ProgressSink,
    attempt: u32,
    e: &E,
    backend: &'static str,
) -> Option<AttemptsResult> {
    let failure = e.failure();
    // A destination the user did not confirm replacing is still there on the
    // next attempt (#7734): fail for good, so the prompt can ask. No
    // permission, a missing path or a full disk stays so until someone acts
    // (#9130): fail at once instead of spending the retry budget.
    let delay = if handle.take_refusal() || !failure.retry_may_help() {
        None
    } else {
        super::backoff_delay(attempt)
    };
    match delay {
        Some(delay) => {
            handle.transition(TransferEvent::Fail { attempt });
            warn!(backend, transfer_id = %handle.transfer_id, attempt, error = %e, "transfer attempt failed; retrying");
            emit_retrying(handle, sink, e.to_string(), failure);
            if cancellable_backoff(handle, delay).await {
                handle.transition(TransferEvent::Cancel);
                return Some(AttemptsResult::Cancelled);
            }
            handle.transition(TransferEvent::Retry);
            handle.transition(TransferEvent::Activate);
            None
        }
        None => {
            handle.transition(TransferEvent::FailFinal { attempt });
            warn!(backend, transfer_id = %handle.transfer_id, attempt, error = %e, "transfer failed permanently");
            emit_failure(handle, sink, TransferPhase::Error, e.to_string(), failure);
            Some(AttemptsResult::FailedPermanent)
        }
    }
}

/// Settle one attempt's result into the cursor and the handle's state.
/// Returns `Some(..)` when the stint ends, or `None` to run another attempt
/// (a rejected offset-resume, or a transient failure that is being retried).
///
/// `peer` names the far end in the restart message ("server", "container").
pub(super) async fn settle_attempt<E: Display + AttemptFailure>(
    result: Result<AttemptOutcome, E>,
    cursor: &mut ResumeCursor,
    attempt: &mut u32,
    handle: &Arc<TransferHandle>,
    sink: &ProgressSink,
    backend: &'static str,
    peer: &'static str,
) -> Option<AttemptsResult> {
    match result {
        Ok(AttemptOutcome::Completed { transferred }) => {
            cursor.offset = transferred;
            handle.set_metrics(transferred, cursor.total.max(transferred), 0);
            handle.transition(TransferEvent::Complete);
            Some(AttemptsResult::Completed)
        }
        Ok(AttemptOutcome::Stopped {
            transferred,
            reason: StopReason::Cancel,
        }) => {
            cursor.offset = transferred;
            handle.transition(TransferEvent::Cancel);
            Some(AttemptsResult::Cancelled)
        }
        Ok(AttemptOutcome::Stopped {
            transferred,
            reason: StopReason::Pause,
        }) => {
            cursor.offset = transferred;
            handle.transition(TransferEvent::Pause);
            Some(AttemptsResult::Paused)
        }
        Ok(AttemptOutcome::ResumeRejected) => {
            // The peer refused the offset open. Restart this stint from zero
            // (surfaced via `warn!` at the rejection); do not consume a retry.
            cursor.offset = 0;
            *attempt -= 1;
            emit(
                handle,
                sink,
                TransferPhase::Transferring,
                None,
                Some(format!(
                    "resume not supported by {peer}; restarting from start"
                )),
            );
            None
        }
        Err(e) => handle_attempt_error(handle, sink, *attempt, &e, backend).await,
    }
}

/// Upper bound on the best-effort partial cleanup after a cancel (#4672).
///
/// Removing a partial upload opens a fresh channel to the peer, and when the
/// cancel was the user's answer to a dead connection that open would park
/// forever — keeping the row `active` and its slot taken. Past this bound the
/// partial is left behind (logged) and the cancel settles anyway.
pub(super) const CLEANUP_TIMEOUT: Duration = Duration::from_secs(5);

/// Run the cancel `cleanup` under [`CLEANUP_TIMEOUT`].
async fn bounded_cleanup<C, CFut>(handle: &TransferHandle, backend: &'static str, cleanup: &C)
where
    C: Fn() -> CFut,
    CFut: Future<Output = ()>,
{
    if tokio::time::timeout(CLEANUP_TIMEOUT, cleanup())
        .await
        .is_err()
    {
        warn!(backend, transfer_id = %handle.transfer_id, "partial cleanup after cancel timed out; leaving it behind");
    }
}

/// Settle a transfer that ends as cancelled: clean up the partial, emit the
/// terminal event, and drop the registry entry.
async fn finish_cancelled<C, CFut>(
    handle: &Arc<TransferHandle>,
    registry: &TransferRegistry,
    sink: &ProgressSink,
    backend: &'static str,
    cleanup: &C,
) where
    C: Fn() -> CFut,
    CFut: Future<Output = ()>,
{
    handle.transition(TransferEvent::Cancel);
    bounded_cleanup(handle, backend, cleanup).await;
    emit(handle, sink, TransferPhase::Cancelled, None, None);
    registry.drop_entry(&handle.transfer_id);
}

/// User-facing prefix of the terminal message emitted when a transfer's
/// executor task panics (#4671).
pub(super) const CRASH_MESSAGE: &str = "transfer task crashed";

/// Poll `fut` to completion, catching a panic raised while polling it — the
/// async counterpart of [`std::panic::catch_unwind`], without pulling in
/// `futures-util` (optional in core).
async fn catch_unwind<F: Future>(fut: F) -> std::thread::Result<F::Output> {
    let mut fut = Box::pin(fut);
    std::future::poll_fn(move |cx| {
        match std::panic::catch_unwind(AssertUnwindSafe(|| fut.as_mut().poll(cx))) {
            Ok(Poll::Ready(output)) => Poll::Ready(Ok(output)),
            Ok(Poll::Pending) => Poll::Pending,
            Err(panic) => Poll::Ready(Err(panic)),
        }
    })
    .await
}

/// The human-readable message of a caught panic payload.
fn panic_message(panic: &(dyn Any + Send)) -> &str {
    panic
        .downcast_ref::<&str>()
        .copied()
        .or_else(|| panic.downcast_ref::<String>().map(String::as_str))
        .unwrap_or("unknown panic")
}

/// Settle a transfer whose executor panicked (#4671): move the handle to a
/// terminal state, emit it once with a clear message, and drop the registry
/// entry so its concurrency slot is released and a queued peer is promoted.
///
/// Exactly once: when the handle no longer owns its registry entry the
/// executor already emitted its terminal state and dropped it (the panic came
/// later), so nothing is emitted again.
fn settle_crashed(
    handle: &Arc<TransferHandle>,
    registry: &TransferRegistry,
    sink: &ProgressSink,
    backend: &'static str,
    panic: &(dyn Any + Send),
) {
    let reason = panic_message(panic);
    let owns_entry = registry
        .get(&handle.transfer_id)
        .is_some_and(|live| Arc::ptr_eq(&live, handle));
    error!(backend, transfer_id = %handle.transfer_id, reason, owns_entry, "transfer task panicked");
    if !owns_entry {
        return;
    }
    let phase = match handle.settle_crashed() {
        TransferStateTag::Completed => TransferPhase::Done,
        TransferStateTag::Cancelled => TransferPhase::Cancelled,
        _ => TransferPhase::Error,
    };
    let message = format!("{CRASH_MESSAGE}: {reason}");
    // A panicking sink must not keep the slot leaked: drop the entry regardless.
    if std::panic::catch_unwind(AssertUnwindSafe(|| {
        emit(handle, sink, phase, None, Some(message));
    }))
    .is_err()
    {
        error!(backend, transfer_id = %handle.transfer_id, "progress sink panicked settling a crashed transfer");
    }
    registry.drop_entry(&handle.transfer_id);
}

/// Drive a queued transfer to a terminal state: acquire (or re-acquire) a
/// concurrency slot, run one Active stint via `stint`, and settle the result —
/// done, cancelled (with `cleanup` of the partial destination), paused (slot
/// released until a resume), or permanently failed (slot released, handle kept
/// for a manual retry). Consumes the handle's registry entry on exit.
///
/// A panic anywhere in the stint loop (a stint, the cleanup, a wait) is caught
/// and settles the transfer as failed with a [`CRASH_MESSAGE`], releasing its
/// slot — otherwise the row would stay `queued`/`active` forever and block
/// every later transfer on the session (#4671).
///
/// The cursor is threaded through `stint` by value (it is `Copy`), which keeps
/// the stint future free of higher-ranked borrows so the whole transfer future
/// stays `Send` for `tokio::spawn`.
pub(super) async fn drive_transfer<S, SFut, C, CFut>(
    handle: &Arc<TransferHandle>,
    registry: &TransferRegistry,
    sink: &ProgressSink,
    backend: &'static str,
    cursor: ResumeCursor,
    stint: S,
    cleanup: C,
) where
    S: FnMut(ResumeCursor) -> SFut,
    SFut: Future<Output = (AttemptsResult, ResumeCursor)>,
    C: Fn() -> CFut,
    CFut: Future<Output = ()>,
{
    let driven = drive_stints(handle, registry, sink, backend, cursor, stint, cleanup);
    if let Err(panic) = catch_unwind(driven).await {
        settle_crashed(handle, registry, sink, backend, &*panic);
    }
}

/// The stint loop of [`drive_transfer`], run under its panic guard.
async fn drive_stints<S, SFut, C, CFut>(
    handle: &Arc<TransferHandle>,
    registry: &TransferRegistry,
    sink: &ProgressSink,
    backend: &'static str,
    mut cursor: ResumeCursor,
    mut stint: S,
    cleanup: C,
) where
    S: FnMut(ResumeCursor) -> SFut,
    SFut: Future<Output = (AttemptsResult, ResumeCursor)>,
    C: Fn() -> CFut,
    CFut: Future<Output = ()>,
{
    loop {
        if !wait_for_active(handle, registry).await {
            finish_cancelled(handle, registry, sink, backend, &cleanup).await;
            return;
        }
        emit(handle, sink, TransferPhase::Transferring, None, None);

        let (result, next) = stint(cursor).await;
        cursor = next;
        match result {
            AttemptsResult::Completed => {
                info!(backend, transfer_id = %handle.transfer_id, transferred = cursor.offset, "transfer complete");
                emit(handle, sink, TransferPhase::Done, None, None);
                registry.drop_entry(&handle.transfer_id);
                return;
            }
            AttemptsResult::Cancelled => {
                info!(backend, transfer_id = %handle.transfer_id, "transfer cancelled");
                bounded_cleanup(handle, backend, &cleanup).await;
                emit(handle, sink, TransferPhase::Cancelled, None, None);
                registry.drop_entry(&handle.transfer_id);
                return;
            }
            AttemptsResult::Paused => {
                // Release the slot so a queued peer can run while paused.
                registry.release_slot(handle);
                emit(handle, sink, TransferPhase::Transferring, None, None);
                if !wait_for_resume(handle).await {
                    finish_cancelled(handle, registry, sink, backend, &cleanup).await;
                    return;
                }
                // Paused → Queued, and say so: with every slot taken the transfer
                // waits in the queue, and without this event its row would keep
                // showing "paused" until a slot frees up (a Resume all over a
                // full session).
                handle.transition(TransferEvent::Resume);
                emit(handle, sink, TransferPhase::Transferring, None, None);
            }
            AttemptsResult::FailedPermanent => {
                // Release the slot; keep the handle for a manual retry.
                registry.release_slot(handle);
                if !wait_for_resume(handle).await {
                    finish_cancelled(handle, registry, sink, backend, &cleanup).await;
                    return;
                }
                handle.set_attempt(0);
                // Failed → Queued; as after a resume, a retry that waits for a
                // slot reads queued.
                handle.transition(TransferEvent::ManualRetry);
                emit(handle, sink, TransferPhase::Transferring, None, None);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::transfer::registry::TransferRegistry;
    use crate::files::transfer::{TransferDirection, TransferProgress, TransferStateTag};
    use std::sync::Mutex;

    /// A download that cannot fit on this computer is refused before it
    /// writes its partial (#9135); one that fits, and an upload's source,
    /// are not.
    #[cfg(feature = "ssh")]
    #[tokio::test]
    async fn a_download_that_cannot_fit_locally_is_refused() {
        let dir = tempfile::tempdir().expect("tempdir");
        let dest = dir.path().join("big.iso").to_string_lossy().into_owned();
        let download = LocalEnd::new(true, &dest, "space").await;
        let refusal = download.space_refusal(u64::MAX / 2).await;
        assert!(
            refusal
                .as_deref()
                .is_some_and(|r| r.starts_with("Not enough space on this computer: ")),
            "{refusal:?}"
        );
        assert_eq!(download.space_refusal(1).await, None);
        let upload = LocalEnd::new(false, &dest, "space").await;
        assert_eq!(upload.space_refusal(u64::MAX / 2).await, None);
    }

    /// The engine abandons a quiet attempt after 60 s (#3567). The UI's stall
    /// notice (#9176, `STALL_NOTICE_SECONDS` in the Transfer Queue) only warns
    /// after 10 s without data; it must not shorten or replace this abort.
    #[test]
    fn stall_timeout_stays_sixty_seconds() {
        assert_eq!(STALL_TIMEOUT, Duration::from_secs(60));
    }

    fn fp(size: u64, mtime: u64) -> Option<SourceFingerprint> {
        Some(SourceFingerprint {
            size,
            mtime: Some(mtime),
        })
    }

    /// A handle plus a sink that records every emitted progress message.
    fn harness() -> (Arc<TransferHandle>, ProgressSink, Arc<Mutex<Vec<String>>>) {
        let reg = TransferRegistry::new();
        let handle = reg.enqueue("t1", "s1", TransferDirection::Upload, "f", "/f", 0);
        let messages = Arc::new(Mutex::new(Vec::new()));
        let sink_messages = messages.clone();
        let sink: ProgressSink = Arc::new(move |p: &TransferProgress| {
            if let Some(m) = &p.message {
                sink_messages.lock().expect("lock").push(m.clone());
            }
        });
        (handle, sink, messages)
    }

    #[derive(Debug)]
    struct TestErr(String);
    impl Display for TestErr {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str(&self.0)
        }
    }
    impl AttemptFailure for TestErr {
        fn failure(&self) -> TransferFailure {
            TransferFailure::UNTYPED
        }
    }

    // ── a permanent cause is not retried (#9130) ─────────────────────────────

    /// An attempt error of a known cause.
    struct TypedErr(TransferFailure);
    impl Display for TypedErr {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            write!(f, "refused: {:?}", self.0.kind)
        }
    }
    impl AttemptFailure for TypedErr {
        fn failure(&self) -> TransferFailure {
            self.0
        }
    }

    /// An active handle plus a sink recording every `(phase, code, side)`.
    #[allow(clippy::type_complexity)]
    fn typed_harness() -> (
        Arc<TransferHandle>,
        ProgressSink,
        Arc<Mutex<Vec<(TransferPhase, Option<&'static str>, Option<TransferSide>)>>>,
    ) {
        let reg = TransferRegistry::new();
        let handle = reg.enqueue("t1", "s1", TransferDirection::Upload, "f", "/f", 0);
        handle.transition(TransferEvent::Activate);
        let log = Arc::new(Mutex::new(Vec::new()));
        let sink_log = log.clone();
        let sink: ProgressSink = Arc::new(move |p: &TransferProgress| {
            sink_log
                .lock()
                .expect("lock")
                .push((p.phase, p.code, p.side));
        });
        (handle, sink, log)
    }

    use crate::errors::FileErrorKind;
    use crate::files::transfer::TransferSide;

    #[tokio::test]
    async fn a_permanent_cause_fails_on_the_first_attempt() {
        for kind in [
            FileErrorKind::PermissionDenied,
            FileErrorKind::NotFound,
            FileErrorKind::DiskFull,
        ] {
            let (handle, sink, log) = typed_harness();
            let err = TypedErr(TransferFailure::new(kind, TransferSide::Remote));
            let settled = handle_attempt_error(&handle, &sink, 1, &err, "T").await;
            assert_eq!(settled, Some(AttemptsResult::FailedPermanent), "{kind:?}");
            assert_eq!(
                log.lock().expect("lock").as_slice(),
                [(
                    TransferPhase::Error,
                    Some(kind.code()),
                    Some(TransferSide::Remote)
                )],
                "{kind:?}"
            );
            assert_eq!(
                handle.state(),
                crate::files::transfer::TransferState::Failed {
                    attempt: 1,
                    retryable: false
                }
            );
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_transient_cause_is_retried_and_says_why() {
        let (handle, sink, log) = typed_harness();
        let err = TypedErr(TransferFailure::new(
            FileErrorKind::ConnectionLost,
            TransferSide::Remote,
        ));
        let settled = handle_attempt_error(&handle, &sink, 1, &err, "T").await;
        assert_eq!(settled, None, "a lost connection is retried");
        assert_eq!(
            log.lock().expect("lock").as_slice(),
            [(
                TransferPhase::Transferring,
                Some("connection_lost"),
                Some(TransferSide::Remote)
            )]
        );
    }

    /// A retried attempt reads as still moving, with its cause and count
    /// (#9131): the row says "Connection lost, retrying…", not "failed".
    #[tokio::test(start_paused = true)]
    async fn a_retried_attempt_reads_active_with_its_cause_and_attempt() {
        let reg = TransferRegistry::new();
        let handle = reg.enqueue("t1", "s1", TransferDirection::Upload, "f", "/f", 0);
        handle.transition(TransferEvent::Activate);
        handle.set_attempt(2);
        let log = Arc::new(Mutex::new(Vec::new()));
        let sink_log = log.clone();
        let sink: ProgressSink = Arc::new(move |p: &TransferProgress| {
            sink_log.lock().expect("lock").push(p.clone());
        });
        let err = TypedErr(TransferFailure::new(
            FileErrorKind::ConnectionLost,
            TransferSide::Remote,
        ));
        assert_eq!(
            handle_attempt_error(&handle, &sink, 2, &err, "T").await,
            None
        );
        let log = log.lock().expect("lock");
        let event = log.first().expect("a retrying event");
        assert_eq!(event.state, TransferStateTag::Active);
        assert_eq!(event.phase, TransferPhase::Transferring);
        assert_eq!(event.attempt, 2);
        assert_eq!(event.code, Some("connection_lost"));
        assert!(event
            .message
            .as_deref()
            .is_some_and(|m| m.contains("ConnectionLost")));
    }

    #[tokio::test(start_paused = true)]
    async fn an_untyped_failure_is_retried_without_a_code() {
        let (handle, sink, log) = typed_harness();
        let settled = handle_attempt_error(&handle, &sink, 1, &TestErr("boom".into()), "T").await;
        assert_eq!(settled, None);
        assert_eq!(
            log.lock().expect("lock").as_slice(),
            [(TransferPhase::Transferring, None, None)]
        );
    }

    // ── a panicking executor settles exactly once (#4671) ────────────────────

    /// A sink recording every emitted `(phase, state, message)`.
    type CrashLog = Arc<
        Mutex<
            Vec<(
                TransferPhase,
                crate::files::transfer::TransferStateTag,
                Option<String>,
            )>,
        >,
    >;

    fn crash_sink() -> (ProgressSink, CrashLog) {
        let log: CrashLog = Arc::new(Mutex::new(Vec::new()));
        let rec = log.clone();
        let sink: ProgressSink = Arc::new(move |p: &TransferProgress| {
            rec.lock()
                .expect("lock")
                .push((p.phase, p.state, p.message.clone()));
        });
        (sink, log)
    }

    fn explode() -> AttemptsResult {
        panic!("stint exploded")
    }

    fn crash_cursor() -> ResumeCursor {
        ResumeCursor {
            offset: 0,
            total: 10,
            baseline: None,
        }
    }

    async fn no_cleanup_needed() {}

    #[tokio::test]
    async fn a_panicking_stint_settles_failed_once_and_frees_its_slot() {
        use crate::files::transfer::scheduler::Admission;
        use crate::files::transfer::TransferStateTag;
        let reg = TransferRegistry::with_max_concurrent(1);
        let h = reg.enqueue("t1", "s1", TransferDirection::Upload, "f", "/f", 10);
        let peer = reg.enqueue("t2", "s1", TransferDirection::Upload, "g", "/g", 10);
        let (sink, log) = crash_sink();
        let (reg2, peer2) = (reg.clone(), peer.clone());
        drive_transfer(
            &h,
            &reg,
            &sink,
            "test",
            crash_cursor(),
            move |c| {
                // The peer queues behind the slot this transfer now holds.
                assert_eq!(reg2.request_slot(&peer2), Admission::Queue);
                async move { (explode(), c) }
            },
            no_cleanup_needed,
        )
        .await;

        let log = log.lock().expect("lock");
        let terminal: Vec<_> = log
            .iter()
            .filter(|(phase, ..)| *phase != TransferPhase::Transferring)
            .collect();
        assert_eq!(terminal.len(), 1, "exactly one terminal emit: {log:?}");
        let (phase, state, message) = log.last().expect("an emit").clone();
        assert_eq!(phase, TransferPhase::Error);
        assert_eq!(state, TransferStateTag::Failed);
        let message = message.expect("a crash message");
        assert!(message.starts_with(CRASH_MESSAGE), "{message}");
        assert!(message.contains("stint exploded"), "{message}");
        assert!(reg.get("t1").is_none(), "the crashed entry is dropped");
        assert_eq!(h.snapshot().state, TransferStateTag::Failed);
        assert!(
            peer.state().is_active(),
            "the released slot promotes the queued peer"
        );
    }

    /// A panic after the executor already moved to a terminal state (here: in
    /// the cleanup after a cancel) keeps that state and still settles once.
    #[tokio::test]
    async fn a_panicking_cleanup_after_cancel_settles_cancelled_once() {
        use crate::files::transfer::TransferStateTag;
        let reg = TransferRegistry::with_max_concurrent(1);
        let h = reg.enqueue("t1", "s1", TransferDirection::Upload, "f", "/f", 10);
        let (sink, log) = crash_sink();
        let h2 = h.clone();
        drive_transfer(
            &h,
            &reg,
            &sink,
            "test",
            crash_cursor(),
            move |c| {
                h2.transition(TransferEvent::Cancel);
                async move { (AttemptsResult::Cancelled, c) }
            },
            || async {
                explode();
            },
        )
        .await;

        let log = log.lock().expect("lock");
        let terminal: Vec<_> = log
            .iter()
            .filter(|(phase, ..)| *phase != TransferPhase::Transferring)
            .collect();
        assert_eq!(terminal.len(), 1, "exactly one terminal emit: {log:?}");
        let (phase, state, message) = terminal[0].clone();
        assert_eq!(phase, TransferPhase::Cancelled);
        assert_eq!(state, TransferStateTag::Cancelled);
        assert!(message.expect("crash message").starts_with(CRASH_MESSAGE));
        assert!(reg.get("t1").is_none());
    }

    /// The app-quit `cancel_all` sweep settles a queued transfer cancelled
    /// (#4387). It used to set a process-wide teardown flag, so this test hung
    /// the folder group-cancel test whenever it ran first; the flag is now
    /// scoped to this registry (#4675).
    #[tokio::test]
    async fn cancel_all_settles_a_queued_transfer_cancelled() {
        use crate::files::transfer::TransferStateTag;
        let reg = TransferRegistry::new();
        let h = reg.enqueue("t1", "s1", TransferDirection::Upload, "f", "/f", 10);
        let (sink, log) = crash_sink();
        assert_eq!(reg.cancel_all(), 1);
        assert!(reg.is_queue_teardown());
        let h2 = h.clone();
        drive_transfer(
            &h,
            &reg,
            &sink,
            "test",
            crash_cursor(),
            // Like a real stint: the copy loop sees the tripped token and stops.
            move |c| {
                assert!(h2.is_cancelled(), "cancel_all tripped the token");
                h2.transition(TransferEvent::Cancel);
                async move { (AttemptsResult::Cancelled, c) }
            },
            no_cleanup_needed,
        )
        .await;
        let (phase, state, _) = log.lock().expect("lock").last().expect("emit").clone();
        assert_eq!(phase, TransferPhase::Cancelled);
        assert_eq!(state, TransferStateTag::Cancelled);
        assert!(reg.get("t1").is_none());
        assert!(
            !TransferRegistry::new().is_queue_teardown(),
            "teardown does not leak to other registries"
        );
    }

    /// A panic after the terminal emit and entry drop must not emit again.
    #[tokio::test]
    async fn a_panic_after_settling_emits_nothing_more() {
        let reg = TransferRegistry::new();
        let h = reg.enqueue("t1", "s1", TransferDirection::Upload, "f", "/f", 10);
        let (sink, log) = crash_sink();
        h.transition(TransferEvent::Activate);
        h.transition(TransferEvent::Complete);
        emit(&h, &sink, TransferPhase::Done, None, None);
        reg.drop_entry("t1");
        let panic: Box<dyn Any + Send> = Box::new("late panic");
        settle_crashed(&h, &reg, &sink, "test", &*panic);
        assert_eq!(
            log.lock().expect("lock").len(),
            1,
            "no second terminal emit"
        );
    }

    #[test]
    fn map_copy_outcome_preserves_bytes_and_reason() {
        assert_eq!(
            map_copy_outcome(ChunkedCopyOutcome::Completed { transferred: 42 }),
            AttemptOutcome::Completed { transferred: 42 }
        );
        assert_eq!(
            map_copy_outcome(ChunkedCopyOutcome::Stopped {
                transferred: 10,
                reason: StopReason::Pause,
            }),
            AttemptOutcome::Stopped {
                transferred: 10,
                reason: StopReason::Pause,
            }
        );
    }

    fn fp_no_mtime(size: u64) -> Option<SourceFingerprint> {
        Some(SourceFingerprint { size, mtime: None })
    }

    #[test]
    fn rehydrate_fresh_transfer_starts_at_zero() {
        assert_eq!(
            decide_rehydrate(0, 1000, Some(1), fp(1000, 1)),
            RehydrateStart::Fresh
        );
        assert_eq!(RehydrateStart::Fresh.offset(0), 0);
    }

    /// Same size and same mtime across the relaunch: the checkpoint is kept.
    #[test]
    fn rehydrate_same_size_same_mtime_resumes() {
        let start = decide_rehydrate(400, 1000, Some(7), fp(1000, 7));
        assert_eq!(start, RehydrateStart::Resume { verified: true });
        assert_eq!(start.offset(400), 400);
    }

    /// A source rewritten to the same size while the app was closed (#3572):
    /// the mtime differs, so the copy restarts from zero instead of splicing.
    #[test]
    fn rehydrate_same_size_different_mtime_restarts() {
        let start = decide_rehydrate(400, 1000, Some(7), fp(1000, 8));
        assert_eq!(start, RehydrateStart::RestartMtimeChanged);
        assert_eq!(start.offset(400), 0);
    }

    #[test]
    fn rehydrate_different_size_restarts() {
        let start = decide_rehydrate(400, 1000, Some(7), fp(1200, 7));
        assert_eq!(start, RehydrateStart::RestartSizeChanged);
        assert_eq!(start.offset(400), 0);
        // A source that can no longer be stat'ed cannot be trusted either.
        assert_eq!(
            decide_rehydrate(400, 1000, Some(7), None),
            RehydrateStart::RestartSizeChanged
        );
    }

    /// A server that reports no mtime (now or at the checkpoint) falls back to
    /// the size-only check; the resume is marked unverified.
    #[test]
    fn rehydrate_remote_without_mtime_falls_back_to_size_only() {
        let start = decide_rehydrate(400, 1000, Some(7), fp_no_mtime(1000));
        assert_eq!(start, RehydrateStart::Resume { verified: false });
        assert_eq!(start.offset(400), 400);
        assert_eq!(
            decide_rehydrate(400, 1000, Some(7), fp_no_mtime(1200)),
            RehydrateStart::RestartSizeChanged
        );
    }

    /// A record persisted before the mtime existed (legacy `transfers.json`)
    /// carries none: size-only, unverified.
    #[test]
    fn rehydrate_legacy_record_without_mtime_falls_back_to_size_only() {
        assert_eq!(
            decide_rehydrate(400, 1000, None, fp(1000, 7)),
            RehydrateStart::Resume { verified: false }
        );
        assert_eq!(
            decide_rehydrate(400, 1000, None, fp(1200, 7)),
            RehydrateStart::RestartSizeChanged
        );
        // Unknown persisted total → nothing to compare; the destination is
        // still byte-verified before the first append.
        assert_eq!(
            decide_rehydrate(400, 0, None, fp(1200, 1)),
            RehydrateStart::Resume { verified: false }
        );
    }

    /// The executor-facing wrapper reads the persisted mtime off the handle
    /// and, whatever it decides, records the current source mtime there so the
    /// next checkpoint persists the new baseline.
    #[test]
    fn rehydrate_start_offset_reads_and_refreshes_handle_mtime() {
        let (handle, _sink, _messages) = harness();
        handle.set_metrics(0, 1000, 0);
        handle.set_source_mtime(Some(7));
        assert_eq!(
            rehydrate_start_offset(400, &handle, fp(1000, 7), "test"),
            400
        );
        assert_eq!(handle.source_mtime(), Some(7));

        assert_eq!(rehydrate_start_offset(400, &handle, fp(1000, 9), "test"), 0);
        assert_eq!(handle.source_mtime(), Some(9));

        assert_eq!(
            rehydrate_start_offset(400, &handle, fp_no_mtime(1000), "test"),
            400
        );
        assert_eq!(handle.source_mtime(), None);
    }

    /// Restarting from zero on the resume gate adopts the new source mtime.
    #[test]
    fn rebase_records_source_mtime_on_handle() {
        let (handle, _sink, _messages) = harness();
        let mut cursor = ResumeCursor {
            offset: 0,
            total: 0,
            baseline: None,
        };
        rebase_cursor(&mut cursor, &handle, fp(1000, 42));
        assert_eq!(handle.source_mtime(), Some(42));
    }

    #[test]
    fn gate_resumes_exact_partial_without_message() {
        let (handle, sink, messages) = harness();
        let mut cursor = ResumeCursor {
            offset: 300,
            total: 1000,
            baseline: fp(1000, 7),
        };
        apply_resume_gate(&mut cursor, &handle, &sink, fp(1000, 7), Some(300), "T");
        assert_eq!(cursor.offset, 300);
        assert_eq!(cursor.baseline, fp(1000, 7));
        assert!(messages.lock().expect("lock").is_empty());
    }

    #[test]
    fn gate_never_seeks_past_bytes_that_landed() {
        // The optimistic counter says 300, but only 250 bytes reached the
        // destination before the drop → resume from 250 (no hole).
        let (handle, sink, _) = harness();
        let mut cursor = ResumeCursor {
            offset: 300,
            total: 1000,
            baseline: fp(1000, 7),
        };
        apply_resume_gate(&mut cursor, &handle, &sink, fp(1000, 7), Some(250), "T");
        assert_eq!(cursor.offset, 250);
    }

    #[test]
    fn gate_restarts_and_rebases_when_source_changed() {
        let (handle, sink, messages) = harness();
        let mut cursor = ResumeCursor {
            offset: 300,
            total: 1000,
            baseline: fp(1000, 7),
        };
        apply_resume_gate(&mut cursor, &handle, &sink, fp(1500, 9), Some(300), "T");
        assert_eq!(cursor.offset, 0);
        assert_eq!(cursor.total, 1500);
        assert_eq!(cursor.baseline, fp(1500, 9));
        assert_eq!(handle.snapshot().total, 1500);
        assert_eq!(handle.snapshot().transferred, 0);
        assert_eq!(
            messages.lock().expect("lock").as_slice(),
            ["source file changed; restarting from start"]
        );
    }

    #[test]
    fn gate_restarts_when_destination_is_unverifiable() {
        let (handle, sink, _) = harness();
        let mut cursor = ResumeCursor {
            offset: 300,
            total: 1000,
            baseline: fp(1000, 7),
        };
        apply_resume_gate(&mut cursor, &handle, &sink, fp(1000, 7), Some(400), "T");
        assert_eq!(cursor.offset, 0);
        let mut cursor = ResumeCursor {
            offset: 300,
            total: 1000,
            baseline: fp(1000, 7),
        };
        apply_resume_gate(&mut cursor, &handle, &sink, fp(1000, 7), None, "T");
        assert_eq!(cursor.offset, 0);
    }

    #[test]
    fn gate_fresh_attempt_adopts_current_source_as_baseline() {
        let (handle, sink, _) = harness();
        let mut cursor = ResumeCursor {
            offset: 0,
            total: 0,
            baseline: None,
        };
        apply_resume_gate(&mut cursor, &handle, &sink, fp(800, 3), None, "T");
        assert_eq!(cursor.offset, 0);
        assert_eq!(cursor.baseline, fp(800, 3));
        assert_eq!(cursor.total, 800);
    }

    #[tokio::test]
    async fn resume_rejected_restarts_without_consuming_a_retry() {
        let (handle, sink, messages) = harness();
        let mut cursor = ResumeCursor {
            offset: 300,
            total: 1000,
            baseline: fp(1000, 7),
        };
        let mut attempt = 2;
        let settled = settle_attempt::<TestErr>(
            Ok(AttemptOutcome::ResumeRejected),
            &mut cursor,
            &mut attempt,
            &handle,
            &sink,
            "T",
            "container",
        )
        .await;
        assert_eq!(settled, None);
        assert_eq!(cursor.offset, 0);
        assert_eq!(attempt, 1);
        assert_eq!(
            messages.lock().expect("lock").as_slice(),
            ["resume not supported by container; restarting from start"]
        );
    }

    #[tokio::test]
    async fn a_malformed_raw_address_opens_nothing() {
        // `"\0raw:Z"` is no base64url: refused, never taken for a path.
        let bad = "\0raw:Z";
        assert!(local_fs_path(bad).is_err());
        assert_eq!(local_fingerprint(bad).await, None);
        assert_eq!(local_size(bad).await, None);
        assert!(open_local_read(bad, 0).await.is_err());
        assert!(open_local_dest(bad, 0).await.is_err());
        assert_eq!(
            local_fs_path("/a/b").unwrap(),
            std::path::PathBuf::from("/a/b")
        );
    }

    /// A transfer's local end whose path is not valid UTF-8 (#7853): read,
    /// written and promoted by its bytes. Linux only: APFS refuses the name.
    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn a_raw_local_end_is_read_and_written_by_its_bytes() {
        use crate::files::raw_path::{address_of, is_raw_address};
        use std::os::unix::ffi::OsStrExt;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let dir = tempfile::tempdir().expect("tempdir");
        let src = dir.path().join(std::ffi::OsStr::from_bytes(b"in\xE9.bin"));
        std::fs::write(&src, b"payload").expect("write");
        let src_address = address_of(&src);
        assert_eq!(local_size(&src_address).await, Some(7));
        assert!(local_fingerprint(&src_address).await.is_some());
        let mut text = String::new();
        open_local_read(&src_address, 3)
            .await
            .expect("open")
            .read_to_string(&mut text)
            .await
            .expect("read");
        assert_eq!(text, "load");

        // A download into such a path writes a partial beside it. The
        // partial's own name is the lossy text of the destination's (as
        // `partial_path` builds it), so in this text folder its address is
        // plain text; `finish` still promotes it onto the raw destination.
        let dest = dir.path().join(std::ffi::OsStr::from_bytes(b"out\xE9.bin"));
        let dest_address = address_of(&dest);
        assert!(is_raw_address(&dest_address));
        let local = LocalEnd::new(true, &dest_address, "raw-end").await;
        let part = crate::files::partial::partial_path(&dest, "raw-end");
        assert_eq!(part.parent(), Some(dir.path()));
        assert_eq!(local.path(), address_of(&part));
        let mut f = open_local_dest(local.path(), 0).await.expect("create");
        f.write_all(b"fresh").await.expect("write");
        f.sync_all().await.expect("sync");
        drop(f);
        assert_eq!(local_partial_size(local.path(), 0).await, Some(5));
        let handle = TransferRegistry::new().enqueue(
            "raw-end",
            "s",
            TransferDirection::Download,
            "f",
            "p",
            5,
        );
        local
            .finish(AttemptOutcome::Completed { transferred: 5 }, &handle)
            .await
            .expect("finish");
        assert_eq!(std::fs::read(&dest).expect("dest"), b"fresh");
        assert!(!part.exists(), "the partial was moved onto the destination");

        // In a folder whose name is not valid UTF-8 the partial's address is
        // raw too: it is built on the folder's bytes.
        let folder = dir.path().join(std::ffi::OsStr::from_bytes(b"dir\xFF"));
        std::fs::create_dir(&folder).expect("mkdir");
        let nested = address_of(&folder.join("a.bin"));
        let local = LocalEnd::new(true, &nested, "raw-dir").await;
        assert!(is_raw_address(local.path()));
        assert_eq!(
            local_fs_path(local.path()).expect("decodes").parent(),
            Some(folder.as_path())
        );
    }

    #[tokio::test]
    async fn local_fingerprint_tracks_size_and_rewrites() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("src.bin");
        let path_str = path.to_str().expect("utf8");
        assert_eq!(local_fingerprint(path_str).await, None);
        std::fs::write(&path, b"hello").expect("write");
        let first = local_fingerprint(path_str).await.expect("fingerprint");
        assert_eq!(first.size, 5);
        assert!(first.mtime.is_some());
        std::fs::write(&path, b"hello world").expect("rewrite");
        let second = local_fingerprint(path_str).await.expect("fingerprint");
        assert!(!first.same_source(&second));
        assert_eq!(local_size(path_str).await, Some(11));
    }

    /// #5609: after a crash the local partial holds the bytes written after
    /// the last persisted checkpoint too. They are trimmed off, so the resume
    /// gate sees exactly the checkpoint and resumes from it instead of
    /// restarting a "longer than we wrote" partial from zero.
    #[tokio::test]
    async fn local_partial_size_trims_bytes_past_the_checkpoint() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("dst.part");
        let path_str = path.to_str().expect("utf8");
        assert_eq!(
            local_partial_size(path_str, 4).await,
            None,
            "absent stays absent"
        );
        std::fs::write(&path, b"abcdefgh").expect("write");
        assert_eq!(local_partial_size(path_str, 8).await, Some(8));
        assert_eq!(
            local_partial_size(path_str, 10).await,
            Some(8),
            "shorter is kept"
        );
        assert_eq!(local_partial_size(path_str, 5).await, Some(5));
        assert_eq!(std::fs::read(&path).expect("read"), b"abcde");

        let (handle, sink, _) = harness();
        let mut cursor = ResumeCursor {
            offset: 3,
            total: 100,
            baseline: fp(100, 7),
        };
        let present = local_partial_size(path_str, cursor.offset).await;
        apply_resume_gate(&mut cursor, &handle, &sink, fp(100, 7), present, "T");
        assert_eq!(cursor.offset, 3, "resumes from the checkpoint");
        assert_eq!(std::fs::read(&path).expect("read"), b"abc");
    }

    /// #5611: a crashed upload's remote partial runs past the checkpoint. A
    /// protocol that can shorten it is trimmed back, so the gate resumes from
    /// the checkpoint instead of restarting from zero.
    #[tokio::test]
    async fn trim_remote_partial_trims_past_the_checkpoint_and_resumes() {
        let trimmed = Arc::new(Mutex::new(Vec::new()));
        let rec = trimmed.clone();
        let partial = trim_remote_partial(Some(900), 600, |len| async move {
            rec.lock().expect("lock").push(len);
            Ok(())
        })
        .await;
        assert_eq!(partial, PartialProbe::measured(Some(600)));
        assert_eq!(trimmed.lock().expect("lock").as_slice(), [600]);

        let (handle, sink, messages) = harness();
        let mut cursor = ResumeCursor {
            offset: 600,
            total: 1000,
            baseline: fp(1000, 7),
        };
        apply_partial_gate(&mut cursor, &handle, &sink, fp(1000, 7), partial, "T");
        assert_eq!(cursor.offset, 600, "resumes from the checkpoint");
        assert!(messages.lock().expect("lock").is_empty());
    }

    /// A partial at or below the checkpoint, an absent one, and a fresh
    /// transfer are never trimmed.
    #[tokio::test]
    async fn trim_remote_partial_leaves_a_verified_partial_alone() {
        let never = |_len: u64| async { panic!("must not trim") };
        assert_eq!(
            trim_remote_partial(Some(600), 600, never).await,
            PartialProbe::measured(Some(600))
        );
        assert_eq!(
            trim_remote_partial(Some(400), 600, never).await,
            PartialProbe::measured(Some(400))
        );
        assert_eq!(
            trim_remote_partial(None, 600, never).await,
            PartialProbe::measured(None)
        );
        assert_eq!(
            trim_remote_partial(Some(900), 0, never).await,
            PartialProbe::measured(Some(900))
        );
    }

    /// A protocol that cannot shorten a remote file keeps the untrimmed size,
    /// so the gate restarts from zero — and the row says why.
    #[tokio::test]
    async fn an_untrimmable_remote_partial_restarts_with_a_reason() {
        let partial =
            trim_remote_partial(Some(900), 600, |_| async { Err(FileError::NotSupported) }).await;
        assert_eq!(partial.present, Some(900));
        let (handle, sink, messages) = harness();
        let mut cursor = ResumeCursor {
            offset: 600,
            total: 1000,
            baseline: fp(1000, 7),
        };
        apply_partial_gate(&mut cursor, &handle, &sink, fp(1000, 7), partial, "T");
        assert_eq!(cursor.offset, 0, "restarts from zero");
        assert_eq!(
            messages.lock().expect("lock").as_slice(),
            [UNTRIMMABLE_PARTIAL_NOTE]
        );
    }

    /// A trim that fails restarts from zero with the failure on the row.
    #[tokio::test]
    async fn a_failed_remote_trim_restarts_with_the_error() {
        let partial = trim_remote_partial(Some(900), 600, |_| async {
            Err(FileError::PermissionDenied("/f".into()))
        })
        .await;
        let (handle, sink, messages) = harness();
        let mut cursor = ResumeCursor {
            offset: 600,
            total: 1000,
            baseline: fp(1000, 7),
        };
        apply_partial_gate(&mut cursor, &handle, &sink, fp(1000, 7), partial, "T");
        assert_eq!(cursor.offset, 0);
        let messages = messages.lock().expect("lock");
        assert_eq!(messages.len(), 1);
        assert!(
            messages[0].starts_with("could not trim the remote partial"),
            "{messages:?}"
        );
    }

    #[tokio::test]
    async fn open_local_dest_truncates_fresh_and_appends_at_offset() {
        use tokio::io::AsyncWriteExt;
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("dst.bin");
        let path_str = path.to_str().expect("utf8");
        std::fs::write(&path, b"stale-content").expect("write");
        let mut f = open_local_dest(path_str, 0).await.expect("create");
        f.write_all(b"abc").await.expect("write");
        f.flush().await.expect("flush");
        drop(f);
        assert_eq!(std::fs::read(&path).expect("read"), b"abc");
        let mut f = open_local_dest(path_str, 3).await.expect("append");
        f.write_all(b"def").await.expect("write");
        f.flush().await.expect("flush");
        drop(f);
        assert_eq!(std::fs::read(&path).expect("read"), b"abcdef");
    }

    #[tokio::test]
    async fn guard_stall_passes_through_a_finished_attempt() {
        let (handle, _, _) = harness();
        let progress = AtomicU64::new(0);
        let result = guard_stall(
            async { Ok(AttemptOutcome::Completed { transferred: 9 }) },
            &progress,
            &handle,
            Duration::from_secs(5),
            TestErr,
        )
        .await;
        assert!(matches!(
            result,
            Ok(AttemptOutcome::Completed { transferred: 9 })
        ));
    }

    #[tokio::test]
    async fn guard_stall_fails_a_wedged_attempt() {
        let (handle, _, _) = harness();
        let progress = AtomicU64::new(42);
        let result = guard_stall(
            std::future::pending(),
            &progress,
            &handle,
            Duration::from_millis(300),
            TestErr,
        )
        .await;
        let err = result.expect_err("a wedged attempt must fail as stalled");
        assert!(err.to_string().contains("stalled"), "{err}");
    }

    #[tokio::test]
    async fn guard_stall_tolerates_slow_but_moving_progress() {
        let (handle, _, _) = harness();
        let progress = Arc::new(AtomicU64::new(0));
        let mover = progress.clone();
        let attempt = async move {
            // Moves a byte every 200 ms for ~1.2 s: longer than the stall
            // timeout overall, but never idle for that long.
            for i in 1..=6u64 {
                tokio::time::sleep(Duration::from_millis(200)).await;
                mover.store(i, Ordering::Relaxed);
            }
            Ok(AttemptOutcome::Completed { transferred: 6 })
        };
        let result = guard_stall(
            attempt,
            &progress,
            &handle,
            Duration::from_millis(700),
            TestErr,
        )
        .await;
        assert!(matches!(
            result,
            Ok(AttemptOutcome::Completed { transferred: 6 })
        ));
    }

    #[tokio::test]
    async fn guard_stall_cancels_a_wedged_attempt_promptly() {
        let reg = TransferRegistry::new();
        let handle = reg.enqueue("c1", "s1", TransferDirection::Upload, "f", "/f", 0);
        assert!(reg.cancel("c1"));
        let progress = AtomicU64::new(7);
        let result = guard_stall(
            std::future::pending(),
            &progress,
            &handle,
            Duration::from_secs(60),
            TestErr,
        )
        .await;
        assert!(matches!(
            result,
            Ok(AttemptOutcome::Stopped {
                transferred: 7,
                reason: StopReason::Cancel,
            })
        ));
    }

    // ── drive_transfer termination paths (#4387) ─────────────────────────────
    //
    // Nothing heals a row stuck non-terminal, and the registry keeps no record
    // of a finished transfer: every way a transfer ends must emit its terminal
    // state through the sink (which the app folds into the authoritative
    // transfers projection) *before* the registry entry is dropped. These pin
    // each path.

    /// A sink recording every emitted `(phase, state)` pair.
    type Recorded = Arc<Mutex<Vec<(TransferPhase, TransferStateTag)>>>;

    fn recording_sink() -> (ProgressSink, Recorded) {
        let events: Recorded = Arc::new(Mutex::new(Vec::new()));
        let rec = events.clone();
        let sink: ProgressSink = Arc::new(move |p: &TransferProgress| {
            rec.lock().expect("lock").push((p.phase, p.state));
        });
        (sink, events)
    }

    fn cursor() -> ResumeCursor {
        ResumeCursor {
            offset: 0,
            total: 10,
            baseline: None,
        }
    }

    fn last(events: &Recorded) -> (TransferPhase, TransferStateTag) {
        *events
            .lock()
            .expect("lock")
            .last()
            .expect("at least one emit")
    }

    async fn no_cleanup() {}

    /// Run `drive_transfer` for `handle` with a scripted stint sequence.
    async fn drive(
        handle: &Arc<TransferHandle>,
        registry: &TransferRegistry,
        sink: &ProgressSink,
        script: Vec<(Option<TransferEvent>, AttemptsResult)>,
    ) {
        let script = Arc::new(Mutex::new(std::collections::VecDeque::from(script)));
        let h = handle.clone();
        drive_transfer(
            handle,
            registry,
            sink,
            "test",
            cursor(),
            move |c| {
                let (event, result) = script
                    .lock()
                    .expect("lock")
                    .pop_front()
                    .expect("stint script exhausted");
                if let Some(event) = event {
                    h.transition(event);
                }
                async move { (result, c) }
            },
            no_cleanup,
        )
        .await;
    }

    #[tokio::test]
    async fn completed_transfer_emits_completed_before_dropping_its_entry() {
        let reg = TransferRegistry::new();
        let h = reg.enqueue("t1", "s1", TransferDirection::Upload, "f", "/f", 10);
        let (sink, events) = recording_sink();
        drive(
            &h,
            &reg,
            &sink,
            vec![(Some(TransferEvent::Complete), AttemptsResult::Completed)],
        )
        .await;
        assert_eq!(
            last(&events),
            (TransferPhase::Done, TransferStateTag::Completed)
        );
        assert!(reg.get("t1").is_none(), "entry dropped after the emit");
    }

    #[tokio::test]
    async fn cancelled_stint_emits_cancelled() {
        let reg = TransferRegistry::new();
        let h = reg.enqueue("t1", "s1", TransferDirection::Upload, "f", "/f", 10);
        let (sink, events) = recording_sink();
        drive(
            &h,
            &reg,
            &sink,
            vec![(Some(TransferEvent::Cancel), AttemptsResult::Cancelled)],
        )
        .await;
        assert_eq!(
            last(&events),
            (TransferPhase::Cancelled, TransferStateTag::Cancelled)
        );
        assert!(reg.get("t1").is_none());
    }

    /// A transfer cancelled while still queued behind a busy slot never runs a
    /// stint, yet must still emit its terminal `cancelled` state.
    #[tokio::test]
    async fn cancel_while_queued_for_a_slot_emits_cancelled() {
        let reg = TransferRegistry::with_max_concurrent(1);
        let busy = reg.enqueue("busy", "s1", TransferDirection::Upload, "f", "/f", 10);
        assert_eq!(
            reg.request_slot(&busy),
            super::super::scheduler::Admission::Run
        );
        let h = reg.enqueue("t1", "s1", TransferDirection::Upload, "g", "/g", 10);
        let (sink, events) = recording_sink();
        reg.cancel("t1");
        // The script is empty: a stint must never run for this transfer.
        drive(&h, &reg, &sink, vec![]).await;
        assert_eq!(
            last(&events),
            (TransferPhase::Cancelled, TransferStateTag::Cancelled)
        );
        assert!(reg.get("t1").is_none());
    }

    #[tokio::test]
    async fn pause_then_cancel_emits_cancelled() {
        let reg = TransferRegistry::new();
        let h = reg.enqueue("t1", "s1", TransferDirection::Upload, "f", "/f", 10);
        let (sink, events) = recording_sink();
        reg.cancel("t1");
        drive(
            &h,
            &reg,
            &sink,
            vec![(Some(TransferEvent::Pause), AttemptsResult::Paused)],
        )
        .await;
        assert_eq!(
            last(&events),
            (TransferPhase::Cancelled, TransferStateTag::Cancelled)
        );
        assert!(reg.get("t1").is_none());
    }

    /// Wait (yielding) until the last recorded emit is `want`.
    async fn until_last(events: &Recorded, want: (TransferPhase, TransferStateTag)) {
        for _ in 0..10_000 {
            if events.lock().expect("lock").last() == Some(&want) {
                return;
            }
            tokio::task::yield_now().await;
        }
        panic!("the last emit never became {want:?}: {:?}", events.lock());
    }

    /// A paused transfer resumed while every slot of its session is taken waits
    /// in the queue, and says so: its row reads `queued`, not `paused`, until a
    /// slot frees up (a Resume all over a full session).
    #[tokio::test]
    async fn resume_with_every_slot_taken_emits_queued() {
        let reg = TransferRegistry::with_max_concurrent(1);
        let h = reg.enqueue("t1", "s1", TransferDirection::Upload, "f", "/f", 10);
        let (sink, events) = recording_sink();
        let control = async {
            until_last(
                &events,
                (TransferPhase::Transferring, TransferStateTag::Paused),
            )
            .await;
            // Another transfer takes the slot the pause released.
            let busy = reg.enqueue("busy", "s1", TransferDirection::Upload, "g", "/g", 10);
            assert_eq!(
                reg.request_slot(&busy),
                super::super::scheduler::Admission::Run
            );
            reg.resume("t1");
            until_last(
                &events,
                (TransferPhase::Transferring, TransferStateTag::Queued),
            )
            .await;
            reg.cancel("t1");
        };
        tokio::join!(
            drive(
                &h,
                &reg,
                &sink,
                vec![(Some(TransferEvent::Pause), AttemptsResult::Paused)],
            ),
            control
        );
        assert_eq!(
            last(&events),
            (TransferPhase::Cancelled, TransferStateTag::Cancelled)
        );
    }

    /// Exhausted retries leave the transfer `failed` (the attempt loop emits the
    /// error); a later cancel of that failed transfer settles it `cancelled`.
    #[tokio::test]
    async fn failed_then_cancelled_emits_cancelled() {
        let reg = TransferRegistry::new();
        let h = reg.enqueue("t1", "s1", TransferDirection::Upload, "f", "/f", 10);
        let (sink, events) = recording_sink();
        reg.cancel("t1");
        drive(
            &h,
            &reg,
            &sink,
            vec![(
                Some(TransferEvent::Fail {
                    attempt: crate::files::transfer::MAX_RETRIES,
                }),
                AttemptsResult::FailedPermanent,
            )],
        )
        .await;
        assert_eq!(
            last(&events),
            (TransferPhase::Cancelled, TransferStateTag::Cancelled)
        );
        assert!(reg.get("t1").is_none());
    }
}
