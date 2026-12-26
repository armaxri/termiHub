//! Ranged transfer executor — drives the queue state machine over
//! offset-addressed slices ([`RangedFileAccess`], #3587).
//!
//! The executor for a backend the desktop cannot stream through directly: an
//! agent-hosted session, whose SFTP channel, `docker exec` or WSL share lives
//! on the agent host and is reachable only one `connection.files.*` request at
//! a time. Each chunk is one self-contained request — read [`CHUNK_SIZE`]
//! bytes at an offset, or write a chunk at an offset that must equal the bytes
//! already there — so the transfer needs no long-lived stream on the far side.
//!
//! It runs the same shared orchestration (`super::attempt`) as the SFTP and
//! Docker executors: per-session slot, throttled progress + ETA, pause/resume,
//! cancel, auto-retry with backoff and the stall watchdog. Memory is bounded to
//! one chunk.
//!
//! **Resume.** A paused or retried transfer continues from the bytes actually
//! at the destination, re-verified before **every** attempt by the shared
//! resume gate: the source must still match its size + mtime fingerprint and
//! the destination must hold a prefix we wrote. On top of that, every remote
//! write states the offset it expects, and the far side refuses it when the
//! file does not hold exactly that many bytes, so a chunk can never be spliced
//! at the wrong place.
//!
//! **Replacing a file (#7361).** Where the far side can rename over a file
//! ([`RangedTransferTarget::plan_replace`]), an upload writes a hidden sibling
//! (`.<name>.<id>.termihub-part`) and moves it over the destination only once
//! every byte has arrived, exactly as the SFTP executor does. A cancel or a
//! failure then removes only that partial; the file that was there is never
//! truncated or deleted. Where it cannot — an older agent, a symbolic link,
//! a file with another hard link, a folder that takes no new file — the
//! upload writes in place as before and the row says so.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tracing::debug;

use crate::errors::FileError;
use crate::files::{FileEntry, RangedFileAccess, ReplacePlan, ReplacePreview};

use super::attempt::{
    apply_partial_gate, drive_transfer, emit, guard_probe, guard_stall, local_fingerprint,
    local_partial_size, open_local_dest, open_local_read, probe_timed_out,
    refuse_short_local_space, rehydrate_start_offset, settle_attempt, stop_reason,
    trim_remote_partial, AttemptOutcome, AttemptsResult, LocalEnd, PartialProbe, Probed,
    ProgressReporter, RemoteDest, ResumeCursor, StopReason, STALL_TIMEOUT,
};
use super::failure::{AttemptFailure, TransferFailure, TransferSide};
use super::mode::{local_mode, refused, PRIVATE_MODE};
use super::registry::{TransferHandle, TransferRegistry};
use super::state::TransferEvent;
use super::{ProgressSink, SourceFingerprint, TransferDirection, TransferPhase, CHUNK_SIZE};

/// Log label for the shared attempt orchestration.
const BACKEND: &str = "Ranged";

/// The far side of a ranged transfer: offset-addressed slices plus the two
/// metadata operations the resume gate and cancel cleanup need.
#[async_trait::async_trait]
pub trait RangedTransferTarget: RangedFileAccess {
    /// Metadata of `path` (its size and modification time fingerprint the
    /// source; its size measures a partial destination).
    async fn stat(&self, path: &str) -> Result<FileEntry, FileError>;

    /// Remove `path` — the partial upload of a cancelled transfer.
    async fn remove_file(&self, path: &str) -> Result<(), FileError>;

    /// Shorten `path` to `len` bytes — a resumed upload drops the bytes a
    /// crash left past its last checkpoint (#5611), so it resumes there instead
    /// of restarting from zero.
    ///
    /// The default answers [`FileError::NotSupported`]: the
    /// [`RangedFileAccess`] protocol has no way to shorten a file, so such an
    /// upload restarts from zero and the row says why.
    async fn truncate(&self, path: &str, len: u64) -> Result<(), FileError> {
        let _ = (path, len);
        Err(FileError::NotSupported)
    }

    /// Decide how an upload to `dest` writes it, before any byte is written
    /// (#7361): staged in the hidden sibling `partial`, which the far side
    /// then creates, or in place. See
    /// [`RangedFileAccess::replace_plan`], which is what the far side runs.
    ///
    /// The default answers [`FileError::NotSupported`]: the far side cannot
    /// replace a file in one step (an agent from before protocol 0.57.0), so
    /// the upload writes in place.
    async fn plan_replace(&self, dest: &str, partial: &str) -> Result<ReplacePlan, FileError> {
        let _ = (dest, partial);
        Err(FileError::NotSupported)
    }

    /// Whether the far side can replace a file in one step at all, when that
    /// is known without asking it (#9214): `Some(false)` for an agent that
    /// does not offer it, whose uploads always write in place. The conflict
    /// question's [`preview_write`] reads it; nothing is sent. The default is
    /// `None`: not known.
    fn replaces_in_one_step(&self) -> Option<bool> {
        None
    }

    /// Move the finished `partial` over `dest` in one step (#7361), keeping
    /// the permission bits of the file it replaces. Only called for an upload
    /// [`plan_replace`](Self::plan_replace) staged. The default answers
    /// [`FileError::NotSupported`].
    async fn replace(&self, partial: &str, dest: &str) -> Result<(), FileError> {
        let _ = (partial, dest);
        Err(FileError::NotSupported)
    }

    /// Give `path` the permission bits `mode` (#7727): how a file a transfer
    /// creates carries its source's bits, and stays owner-only while its
    /// bytes arrive. The default answers [`FileError::NotSupported`]: the
    /// file then keeps the far side's defaults.
    async fn set_mode(&self, path: &str, mode: u32) -> Result<(), FileError> {
        let _ = (path, mode);
        Err(FileError::NotSupported)
    }

    /// The real spelling of `path` on this end (#5333): symlinks, `.` and
    /// `..` resolved, a missing final name through its parent folder. The
    /// same-session copy guard compares through it, so a copy onto the
    /// source through a symlink alias never opens the source for writing.
    ///
    /// The default answers [`FileError::NotSupported`]: the guard then
    /// compares lexically.
    async fn realpath(&self, path: &str) -> Result<String, FileError> {
        let _ = path;
        Err(FileError::NotSupported)
    }

    /// The filesystem this end reaches, when it can tell (#5355): see
    /// [`FileBrowser::filesystem_id`](crate::files::FileBrowser::filesystem_id).
    /// The default is `None`: the end is never taken for another session's
    /// filesystem.
    fn filesystem_id(&self) -> Option<crate::files::shared_fs::FilesystemId> {
        None
    }

    /// A weaker sign that this end **may** reach another session's
    /// filesystem (#5430): see
    /// [`FileBrowser::filesystem_hint`](crate::files::FileBrowser::filesystem_hint).
    fn filesystem_hint(&self) -> Option<crate::files::shared_fs::FilesystemHint> {
        None
    }

    /// Whether this end takes a raw address for a name that is not valid
    /// UTF-8 (#7946): see
    /// [`FileBrowser::keeps_raw_names`](crate::files::FileBrowser::keeps_raw_names).
    /// The default asks [`filesystem_id`](Self::filesystem_id).
    fn keeps_raw_names(&self) -> bool {
        self.filesystem_id().is_some_and(|fs| fs.keeps_raw_names())
    }
}

/// Core-internal error type for the ranged executor. It never escapes (the
/// public executor returns `()`); its `Display` becomes the progress message.
/// It also carries the typed cause (#9130).
#[derive(Debug, thiserror::Error)]
#[error("{message}")]
struct RangedTransferError {
    message: String,
    failure: TransferFailure,
}

impl RangedTransferError {
    /// An error of unknown cause.
    fn untyped(message: String) -> Self {
        Self {
            message,
            failure: TransferFailure::UNTYPED,
        }
    }

    /// An error of unknown cause in `what`.
    fn remote(what: &str, e: impl std::fmt::Display) -> Self {
        Self::untyped(format!("{what}: {e}"))
    }

    /// A refused file operation `what` on the far end, typed by its kind.
    fn far(what: &str, e: &FileError) -> Self {
        Self {
            message: format!("{what}: {e}"),
            failure: TransferFailure::from_file_error(e, TransferSide::Remote),
        }
    }

    /// A failed operation `what` on the local file, typed by its I/O kind.
    fn local(what: &str, e: &std::io::Error) -> Self {
        Self {
            message: format!("{what}: {e}"),
            failure: TransferFailure::from_io(e, TransferSide::Local),
        }
    }
}

impl AttemptFailure for RangedTransferError {
    fn failure(&self) -> TransferFailure {
        self.failure
    }
}

/// Fold a `modified` timestamp string into a stable `u64` (FNV-1a), so a
/// backend reporting its mtime only as text still yields a fingerprint that
/// changes when the file is rewritten. Pure.
pub(super) fn mtime_token(modified: &str) -> Option<u64> {
    if modified.is_empty() {
        return None;
    }
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in modified.bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    Some(hash)
}

/// Size + mtime of a remote file, or `None` when absent / un-stattable. Also
/// fingerprints a ranged end of a remote→remote copy (#4115).
pub(super) async fn remote_fingerprint(
    target: &dyn RangedTransferTarget,
    path: &str,
) -> Option<SourceFingerprint> {
    let entry = target.stat(path).await.ok()?;
    Some(entry_fingerprint(&entry))
}

/// The fingerprint `entry` describes. Pure.
fn entry_fingerprint(entry: &FileEntry) -> SourceFingerprint {
    SourceFingerprint {
        size: entry.size,
        mtime: mtime_token(&entry.modified),
    }
}

/// The carried `rwx` bits `entry` describes (#7727): `None` for a folder or
/// when its permissions are not reported. Pure.
pub(super) fn entry_mode(entry: &FileEntry) -> Option<u32> {
    if entry.is_directory {
        return None;
    }
    crate::files::utils::parse_permissions(entry.permissions.as_deref()?)
}

/// Make the file a transfer creates at `path` owner-only before its first
/// byte (#7727): narrowed, or, when missing, created by an empty write and
/// then narrowed. A far side that cannot set a mode leaves the defaults and
/// creates nothing.
pub(super) async fn make_private(
    target: &dyn RangedTransferTarget,
    path: &str,
) -> Result<(), FileError> {
    // A far side that cannot set a mode answers before anything is created.
    match target.set_mode(path, PRIVATE_MODE).await {
        Err(FileError::NotFound(_)) => {
            target.write_range(path, 0, &[]).await?;
            target.set_mode(path, PRIVATE_MODE).await
        }
        set => set,
    }
}

/// Source fingerprint for `direction`: the remote file for a download, the
/// local one for an upload.
async fn source_fingerprint(
    target: &dyn RangedTransferTarget,
    direction: TransferDirection,
    remote_path: &str,
    local_path: &str,
) -> Option<SourceFingerprint> {
    match direction {
        TransferDirection::Download => remote_fingerprint(target, remote_path).await,
        TransferDirection::Upload => local_fingerprint(local_path).await,
    }
}

/// Run one download attempt from `offset`, one remote slice per chunk.
async fn download_attempt<P, S>(
    target: &dyn RangedTransferTarget,
    remote_path: &str,
    local_path: &str,
    offset: u64,
    mut on_progress: P,
    should_stop: S,
) -> Result<AttemptOutcome, RangedTransferError>
where
    P: FnMut(u64) + Send,
    S: Fn() -> Option<StopReason> + Send,
{
    // A partial that vanished is re-verified on the next attempt.
    let mut local = open_local_dest(local_path, offset)
        .await
        .map_err(|e| match offset {
            0 => RangedTransferError::local("open local file", &e),
            _ => RangedTransferError::remote("open local file", e),
        })?;
    let mut transferred = offset;
    let outcome = loop {
        if let Some(reason) = should_stop() {
            break AttemptOutcome::Stopped {
                transferred,
                reason,
            };
        }
        let chunk = target
            .read_range(remote_path, transferred, CHUNK_SIZE as u32)
            .await
            .map_err(|e| RangedTransferError::far("read remote file", &e))?;
        local
            .write_all(&chunk)
            .await
            .map_err(|e| RangedTransferError::local("write local file", &e))?;
        transferred += chunk.len() as u64;
        on_progress(transferred);
        if chunk.len() < CHUNK_SIZE {
            break AttemptOutcome::Completed { transferred };
        }
    };
    local
        .flush()
        .await
        .map_err(|e| RangedTransferError::local("flush local file", &e))?;
    Ok(outcome)
}

/// Fill `buf` from `reader` until it is full or the reader hits EOF; returns
/// the number of bytes read.
async fn fill(reader: &mut tokio::fs::File, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut filled = 0;
    while filled < buf.len() {
        match reader.read(&mut buf[filled..]).await? {
            0 => break,
            n => filled += n,
        }
    }
    Ok(filled)
}

/// Run one upload attempt from `offset`, one remote slice per chunk.
async fn upload_attempt<P, S>(
    target: &dyn RangedTransferTarget,
    local_path: &str,
    remote_path: &str,
    offset: u64,
    mut on_progress: P,
    should_stop: S,
) -> Result<AttemptOutcome, RangedTransferError>
where
    P: FnMut(u64) + Send,
    S: Fn() -> Option<StopReason> + Send,
{
    let mut local = open_local_read(local_path, offset)
        .await
        .map_err(|e| RangedTransferError::local("open local file", &e))?;
    let mut buf = vec![0u8; CHUNK_SIZE];
    let mut transferred = offset;
    loop {
        if let Some(reason) = should_stop() {
            return Ok(AttemptOutcome::Stopped {
                transferred,
                reason,
            });
        }
        let n = fill(&mut local, &mut buf)
            .await
            .map_err(|e| RangedTransferError::local("read local file", &e))?;
        // An empty source still has to exist at the destination; any other
        // EOF on a chunk boundary has nothing left to send.
        if n > 0 || transferred == 0 {
            target
                .write_range(remote_path, transferred, &buf[..n])
                .await
                .map_err(|e| match e {
                    // A partial that vanished mid-upload is re-verified on
                    // the next attempt; only a fresh write's "not found" (a
                    // missing folder) is final.
                    FileError::NotFound(_) if transferred > 0 => {
                        RangedTransferError::remote("write remote file", e)
                    }
                    e => RangedTransferError::far("write remote file", &e),
                })?;
        }
        transferred += n as u64;
        on_progress(transferred);
        if n < CHUNK_SIZE {
            return Ok(AttemptOutcome::Completed { transferred });
        }
    }
}

/// Re-verify the resume point before an attempt via the shared gate, over a
/// freshly-read source fingerprint and destination size. The reads are
/// cancel-aware and bounded (#4672); the gate is applied only when they finish.
#[allow(clippy::too_many_arguments)]
async fn gate_resume(
    target: &dyn RangedTransferTarget,
    direction: TransferDirection,
    remote_path: &str,
    local: &LocalEnd,
    cursor: &mut ResumeCursor,
    handle: &TransferHandle,
    sink: &ProgressSink,
) -> Probed<()> {
    let offset = cursor.offset;
    let probe = async {
        let current = source_fingerprint(target, direction, remote_path, local.path()).await;
        // A partial past the checkpoint (a crash kept writing after the last
        // persisted one) is trimmed back to it first (#5609, #5611).
        let partial = if offset == 0 {
            PartialProbe::default()
        } else {
            match direction {
                TransferDirection::Download => {
                    PartialProbe::measured(local_partial_size(local.path(), offset).await)
                }
                TransferDirection::Upload => {
                    let present = remote_fingerprint(target, remote_path)
                        .await
                        .map(|fp| fp.size);
                    trim_remote_partial(present, offset, |len| target.truncate(remote_path, len))
                        .await
                }
            }
        };
        (current, partial)
    };
    match guard_probe(probe, handle, STALL_TIMEOUT).await {
        Probed::Done((current, partial)) => {
            apply_partial_gate(cursor, handle, sink, current, partial, BACKEND);
            Probed::Done(())
        }
        Probed::Cancelled => Probed::Cancelled,
        Probed::TimedOut => Probed::TimedOut,
    }
}

/// Run attempts (with auto-retry/backoff) for one Active stint.
#[allow(clippy::too_many_arguments)]
async fn run_attempts(
    target: &dyn RangedTransferTarget,
    direction: TransferDirection,
    remote: &RemoteDest,
    local: &LocalEnd,
    cursor: &mut ResumeCursor,
    handle: &Arc<TransferHandle>,
    sink: &ProgressSink,
    mode: Option<u32>,
) -> AttemptsResult {
    // A download reads the remote file; an upload writes the partial when it
    // is staged (#7361).
    let remote_path = remote.path();
    let mut attempt = 0u32;
    loop {
        if handle.is_cancelled() {
            handle.transition(TransferEvent::Cancel);
            return AttemptsResult::Cancelled;
        }
        attempt += 1;
        handle.set_attempt(attempt);
        let gated = gate_resume(target, direction, remote_path, local, cursor, handle, sink).await;
        let result = match gated {
            Probed::Done(()) => {
                // A download that cannot fit on this computer fails before it
                // writes a byte (#9200).
                if let Some(outcome) = refuse_short_local_space(
                    local.download_partial(),
                    cursor,
                    handle,
                    sink,
                    attempt,
                    BACKEND,
                )
                .await
                {
                    return outcome;
                }
                run_one(target, direction, remote, local, cursor, handle, sink, mode).await
            }
            Probed::Cancelled => {
                handle.transition(TransferEvent::Cancel);
                return AttemptsResult::Cancelled;
            }
            Probed::TimedOut => Err(RangedTransferError::untyped(probe_timed_out(
                "verify resume point",
                STALL_TIMEOUT,
            ))),
        };
        if let Some(outcome) = settle_attempt(
            result,
            cursor,
            &mut attempt,
            handle,
            sink,
            BACKEND,
            "remote",
        )
        .await
        {
            return outcome;
        }
    }
}

/// Run a single attempt from `cursor.offset` under the stall watchdog,
/// advancing the cursor to the bytes it reached. An upload that creates its
/// file gives it the source's bits `mode` once complete (#7727).
#[allow(clippy::too_many_arguments)]
async fn run_one(
    target: &dyn RangedTransferTarget,
    direction: TransferDirection,
    remote: &RemoteDest,
    local: &LocalEnd,
    cursor: &mut ResumeCursor,
    handle: &Arc<TransferHandle>,
    sink: &ProgressSink,
    mode: Option<u32>,
) -> Result<AttemptOutcome, RangedTransferError> {
    let progress = Arc::new(AtomicU64::new(cursor.offset));
    let mut reporter = ProgressReporter::new(
        handle.clone(),
        sink.clone(),
        cursor.total,
        progress.clone(),
        cursor.offset,
    );
    let stop_handle = handle.clone();
    let offset = cursor.offset;
    let remote_path = remote.path();
    let attempt_fut = async {
        match direction {
            TransferDirection::Download => {
                let outcome = download_attempt(
                    target,
                    remote_path,
                    local.path(),
                    offset,
                    |t| reporter.report(t),
                    move || stop_reason(&stop_handle),
                )
                .await?;
                // Only a completed download replaces the destination.
                local
                    .finish(outcome, handle)
                    .await
                    .map_err(|e| RangedTransferError::remote("move the download into place", e))
            }
            TransferDirection::Upload => {
                // A file the user did not confirm replacing (#7734).
                if let Some(refusal) = remote.refuse_in_place(handle, offset) {
                    return Err(RangedTransferError::untyped(refusal));
                }
                let outcome = upload_attempt(
                    target,
                    local.path(),
                    remote_path,
                    offset,
                    |t| reporter.report(t),
                    move || stop_reason(&stop_handle),
                )
                .await?;
                // A created file takes the source's bits once complete
                // (#7727); one it replaces gives its own instead.
                if let (AttemptOutcome::Completed { .. }, Some(mode), Some(path)) =
                    (outcome, mode, remote.created())
                {
                    if let Err(e) = target.set_mode(path, mode).await {
                        refused("carry the source's mode", path, e);
                    }
                }
                // Only a completed upload replaces the destination.
                if let (AttemptOutcome::Completed { .. }, Some((work, dest))) =
                    (outcome, remote.rename())
                {
                    if handle.no_clobber() {
                        match target.stat(dest).await {
                            Err(FileError::NotFound(_)) => {}
                            Ok(_) => {
                                return Err(RangedTransferError::untyped(
                                    handle.refuse_existing(dest),
                                ));
                            }
                            // Not knowing what is there, move nothing over it.
                            Err(e) => {
                                return Err(RangedTransferError::remote(
                                    "check the upload's destination",
                                    e,
                                ));
                            }
                        }
                    }
                    target.replace(work, dest).await.map_err(|e| {
                        RangedTransferError::remote("move the upload into place", e)
                    })?;
                }
                Ok(outcome)
            }
        }
    };
    let result = guard_stall(
        attempt_fut,
        &progress,
        handle,
        STALL_TIMEOUT,
        RangedTransferError::untyped,
    )
    .await;
    cursor.offset = progress.load(Ordering::Relaxed);
    result
}

/// Best-effort cleanup of a partial destination on cancel. Either direction
/// removes only what the transfer created, never a file the user had (#7299):
/// an upload's own partial, or a destination that was not there before an
/// in-place upload.
async fn cleanup_partial(
    target: &dyn RangedTransferTarget,
    direction: TransferDirection,
    remote: &RemoteDest,
    local: &LocalEnd,
) {
    match direction {
        TransferDirection::Download => local.discard().await,
        TransferDirection::Upload => {
            let Some(path) = remote.removable() else {
                return;
            };
            if let Err(e) = target.remove_file(path).await {
                debug!(error = %e, "could not remove partial ranged upload (best-effort)");
            }
        }
    }
}

/// How a write to `path` on `target` is done (#7361): staged where the far
/// side can replace the file in one step, in place otherwise. Anything the
/// plan cannot settle — an older agent, a refused or failed request — writes
/// in place, and only a destination that was not there may be removed.
pub(super) async fn plan_write(
    target: &dyn RangedTransferTarget,
    path: &str,
    transfer_id: &str,
) -> RemoteDest {
    let staged = RemoteDest::staged(path, transfer_id);
    match target.plan_replace(path, staged.path()).await {
        Ok(ReplacePlan::Staged) => staged,
        Ok(ReplacePlan::InPlace { existed }) => RemoteDest::InPlace {
            dest: path.to_string(),
            existed,
        },
        Err(e) => {
            debug!(error = %e, "the far side cannot replace a file; writing in place");
            // Unknown counts as there.
            let existed = !matches!(target.stat(path).await, Err(FileError::NotFound(_)));
            RemoteDest::InPlace {
                dest: path.to_string(),
                existed,
            }
        }
    }
}

/// Tell, without changing anything on the far side, how an upload over
/// `path` would write it (#9214): the conflict question asks before the user
/// confirms "Upload and replace", where the upload's own plan cannot run (the
/// far side creates the partial).
///
/// [`ReplacePreview::InPlace`] for a far side that cannot replace a file in
/// one step ([`RangedTransferTarget::replaces_in_one_step`]) or a destination
/// that is a symbolic link; [`ReplacePreview::Unknown`] otherwise, since only
/// the far side's own plan can tell the rest (its backend, the link count).
pub async fn preview_write(target: &dyn RangedTransferTarget, path: &str) -> ReplacePreview {
    if target.replaces_in_one_step() == Some(false) {
        return ReplacePreview::InPlace;
    }
    match target.stat(path).await {
        Ok(entry) if entry.is_symlink => ReplacePreview::InPlace,
        _ => ReplacePreview::Unknown,
    }
}

/// Drive a queued ranged transfer to a terminal state on the rich queue model,
/// emitting `transfer-progress` throughout (#3587).
///
/// Consumes the handle registered via [`TransferRegistry::enqueue`]; drops the
/// registry entry on completion, so the generic `transfer_pause` / `resume` /
/// `retry` / `cancel` commands work exactly as for SFTP, FTP and Docker.
///
/// `start_offset` seeds the first stint's resume offset (`0` for a fresh
/// transfer). It is still verified against the destination before any append.
#[allow(clippy::too_many_arguments)]
pub async fn run_ranged_transfer(
    target: Arc<dyn RangedTransferTarget>,
    direction: TransferDirection,
    remote_path: String,
    local_path: String,
    handle: Arc<TransferHandle>,
    registry: TransferRegistry,
    sink: ProgressSink,
    start_offset: u64,
) {
    let target = target.as_ref();
    let mut local = LocalEnd::new(
        direction == TransferDirection::Download,
        &local_path,
        &handle.transfer_id,
    )
    .await;
    // The probe is cancel-aware and bounded (#4672): a cancel or a dead peer
    // leaves the source unknown and falls through to `drive_transfer`, which
    // settles a cancel exactly once.
    // One look at the source gives its fingerprint and the bits the file the
    // transfer creates carries (#7727).
    let probe = async {
        match direction {
            TransferDirection::Download => match target.stat(&remote_path).await {
                Ok(entry) => (Some(entry_fingerprint(&entry)), entry_mode(&entry)),
                Err(_) => (None, None),
            },
            TransferDirection::Upload => (
                local_fingerprint(&local_path).await,
                local_mode(&local_path).await,
            ),
        }
    };
    let (baseline, mode) = match guard_probe(probe, &handle, STALL_TIMEOUT).await {
        Probed::Done(probed) => probed,
        Probed::Cancelled => (None, None),
        Probed::TimedOut => {
            debug!(transfer_id = %handle.transfer_id, "ranged source probe timed out; source unknown");
            (None, None)
        }
    };
    let total = baseline.map(|fp| fp.size).unwrap_or_default();
    // Decide how an upload writes its destination before any byte is
    // (#7361). Bounded and cancel-aware (#4672); anything unsettled writes in
    // place and keeps whatever is there. A download only reads the remote.
    let untouched = || RemoteDest::InPlace {
        dest: remote_path.clone(),
        existed: true,
    };
    let remote = match direction {
        TransferDirection::Download => untouched(),
        TransferDirection::Upload => {
            let plan = plan_write(target, &remote_path, &handle.transfer_id);
            match guard_probe(plan, &handle, STALL_TIMEOUT).await {
                Probed::Done(remote) => remote,
                // Cancelled while the far side was planning: it may have
                // created the partial already. Nothing is written any more,
                // and the cancel cleanup removes that partial only.
                Probed::Cancelled => RemoteDest::staged(&remote_path, &handle.transfer_id),
                Probed::TimedOut => untouched(),
            }
        }
    };
    handle.set_in_place(remote.in_place() && direction == TransferDirection::Upload);
    // The file an upload creates is owner-only until it is complete (#7727).
    if let (TransferDirection::Upload, Some(_), Some(path)) = (direction, mode, remote.created()) {
        match guard_probe(make_private(target, path), &handle, STALL_TIMEOUT).await {
            Probed::Done(Err(e)) => refused("make the upload owner-only", path, e),
            Probed::Done(Ok(())) | Probed::Cancelled | Probed::TimedOut => {}
        }
    }
    local.carry_mode(mode).await;
    let offset = rehydrate_start_offset(start_offset, &handle, baseline, BACKEND);
    handle.set_metrics(offset, total, 0);
    emit(&handle, &sink, TransferPhase::Transferring, None, None);

    let cursor = ResumeCursor {
        offset,
        total,
        baseline,
    };
    let (remote, local, handle, sink) = (&remote, &local, &handle, &sink);
    drive_transfer(
        handle,
        &registry,
        sink,
        BACKEND,
        cursor,
        |mut cursor| async move {
            let result = run_attempts(
                target,
                direction,
                remote,
                local,
                &mut cursor,
                handle,
                sink,
                mode,
            )
            .await;
            (result, cursor)
        },
        || cleanup_partial(target, direction, remote, local),
    )
    .await;
}

#[cfg(test)]
#[path = "ranged_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "ranged_preview_tests.rs"]
mod preview_tests;
