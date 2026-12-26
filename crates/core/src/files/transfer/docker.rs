//! Docker transfer executor — drives the queue state machine around a
//! streaming `docker exec` copy (#3567).
//!
//! The Docker counterpart of `super::sftp::run_sftp_transfer`:
//! the same shared orchestration (`super::attempt`) — per-session slot,
//! throttled progress + ETA, pause/resume, cancel, auto-retry with backoff, the
//! stall watchdog — around the container streaming primitives in
//! [`crate::backends::docker::DockerTransferTarget`]. Each attempt runs its own
//! exec, so browsing stays live and a killed/dropped exec is simply retried.
//! Memory is bounded to one copy chunk: the file is never loaded whole (unlike
//! the browsing path's base64 `read_file` / `write_file`).
//!
//! **Resume.** A paused or retried transfer continues from the bytes actually
//! at the destination — `tail -c +N` for a download, `cat >>` for an upload —
//! re-verified before **every** attempt by the shared resume gate: the source
//! must still match its size + mtime fingerprint and the destination must hold
//! a prefix we wrote. The container is probed once per transfer for the tools
//! this needs; when it lacks one (a minimal image without `tail`, `stat` or
//! `wc`), resume is **refused** and the transfer restarts from byte zero rather
//! than risk a corrupt splice.
//!
//! **Replacing a file (#7360).** An upload over an existing container file
//! never truncates it up front: it writes a hidden partial beside it
//! (`RemoteDest::staged`, tagged with the transfer id so a relaunch finds it
//! again) and moves that over the destination with `mv -f` — a `rename` within
//! one folder — once every byte has arrived, giving it the original's mode
//! first. A cancel or a failure removes only the partial. Where staging is
//! impossible (a read-only folder, a symbolic link or a file with several hard
//! links at the destination) the upload writes in place, as it did before,
//! and the transfer says so (`inPlace`); a cancel then still keeps a file
//! that was already there.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use tokio::sync::OnceCell;
use tracing::{debug, info, warn};

use crate::backends::docker::{ContainerCaps, DockerTransferTarget, UploadPlan};
use crate::errors::FileError;
use crate::files::copy::{run_chunked_copy, ChunkedCopyOutcome, CopyPhase};

use super::attempt::{
    apply_partial_gate, close_writer, drive_transfer, emit, guard_probe, guard_stall,
    local_fingerprint, local_partial_size, map_copy_outcome, open_local_dest, open_local_read,
    probe_timed_out, refuse_short_local_space, rehydrate_start_offset, settle_attempt, stop_reason,
    trim_remote_partial, AttemptOutcome, AttemptsResult, LocalEnd, PartialProbe, Probed,
    ProgressReporter, RemoteDest, ResumeCursor, StopReason, STALL_TIMEOUT,
};
use super::failure::{AttemptFailure, TransferFailure, TransferSide};
use super::mode::{local_mode, refused};
use super::registry::{TransferHandle, TransferRegistry};
use super::state::TransferEvent;
use super::{ProgressSink, SourceFingerprint, TransferDirection, TransferPhase, CHUNK_SIZE};

/// Log label for the shared attempt orchestration.
const BACKEND: &str = "Docker";

/// Core-internal error type for the Docker executor. It never escapes (the
/// public executor returns `()`); its `Display` becomes the progress message.
#[derive(Debug, thiserror::Error)]
enum DockerTransferError {
    #[error("Docker error: {0}")]
    Exec(String),
    /// The destination exists and the user did not confirm replacing it
    /// (#7734).
    #[error("{0}")]
    Refused(String),
    /// A failure of a known cause (#9130), worded like [`Exec`](Self::Exec).
    #[error("Docker error: {0}")]
    Typed(String, TransferFailure),
}

impl DockerTransferError {
    /// A failed operation `what` on the local file, typed by its I/O kind.
    fn local(what: &str, e: &std::io::Error) -> Self {
        Self::Typed(
            format!("{what}: {e}"),
            TransferFailure::from_io(e, TransferSide::Local),
        )
    }

    /// A failed operation `what` in the container. Only the text of the
    /// command's error is known there, so its common POSIX wordings ("No space
    /// left on device", "Permission denied") type it.
    fn container(what: &str, e: impl std::fmt::Display) -> Self {
        let text = e.to_string();
        let kind = FileError::from_command_output(&text).kind();
        Self::Typed(
            format!("{what}: {text}"),
            TransferFailure::new(kind, TransferSide::Remote),
        )
    }
}

impl AttemptFailure for DockerTransferError {
    fn failure(&self) -> TransferFailure {
        match self {
            Self::Typed(_, failure) => *failure,
            Self::Exec(_) | Self::Refused(_) => TransferFailure::UNTYPED,
        }
    }
}

/// Map a chunked-copy phase error, preserving the text. `container_reads`
/// says which end the read phase touches: the container for a download, this
/// computer for an upload.
fn copy_error(
    container_reads: bool,
) -> impl Fn(CopyPhase, std::io::Error) -> DockerTransferError + Send + Copy {
    move |phase, e| {
        let what = match phase {
            CopyPhase::Read => "transfer read failed",
            CopyPhase::Write => "transfer write failed",
            CopyPhase::Flush => "transfer flush failed",
        };
        if (phase == CopyPhase::Read) == container_reads {
            DockerTransferError::container(what, e)
        } else {
            DockerTransferError::local(what, &e)
        }
    }
}

/// Whether the container's tools allow verifying and continuing a partial
/// copy in `direction`. Pure.
///
/// - download: `tail -c +N` to read from the offset **and** `stat` to prove
///   the container-side source is unchanged;
/// - upload: `wc -c` to measure the container-side partial (the local source
///   is fingerprinted locally).
fn resume_supported(caps: ContainerCaps, direction: TransferDirection) -> bool {
    match direction {
        TransferDirection::Download => caps.offset_read && caps.stat,
        TransferDirection::Upload => caps.size,
    }
}

/// Source fingerprint for `direction`: `stat` in the container for a
/// download, local metadata for an upload.
async fn source_fingerprint(
    target: &DockerTransferTarget,
    caps: ContainerCaps,
    direction: TransferDirection,
    remote_path: &str,
    local_path: &str,
) -> Option<SourceFingerprint> {
    match direction {
        TransferDirection::Download if caps.stat => target.fingerprint(remote_path).await,
        TransferDirection::Download => None,
        TransferDirection::Upload => local_fingerprint(local_path).await,
    }
}

/// Run one download attempt on its own exec, from `offset`.
async fn download_attempt<P, S>(
    target: &DockerTransferTarget,
    remote_path: &str,
    local_path: &str,
    offset: u64,
    on_progress: P,
    should_stop: S,
) -> Result<AttemptOutcome, DockerTransferError>
where
    P: FnMut(u64) + Send,
    S: Fn() -> Option<StopReason> + Send,
{
    let mut reader = target
        .open_read(remote_path, offset)
        .await
        .map_err(|e| DockerTransferError::container("open container file", e))?;
    // A partial that vanished is re-verified on the next attempt.
    let mut local = open_local_dest(local_path, offset)
        .await
        .map_err(|e| match offset {
            0 => DockerTransferError::local("open local file", &e),
            _ => DockerTransferError::Exec(format!("open local file: {e}")),
        })?;
    let outcome = run_chunked_copy(
        &mut reader,
        &mut local,
        CHUNK_SIZE,
        offset,
        should_stop,
        on_progress,
        copy_error(true),
    )
    .await?;
    close_writer(&mut local, &outcome)
        .await
        .map_err(|e| DockerTransferError::local("close local file", &e))?;
    if matches!(outcome, ChunkedCopyOutcome::Completed { .. }) {
        // EOF alone proves nothing: a killed `cat`/`tail` also ends stdout.
        // Only a clean exit means the whole file arrived.
        reader
            .finish()
            .await
            .map_err(|e| DockerTransferError::container("container read failed", e))?;
    }
    // A stopped attempt drops the reader, closing the exec stream.
    Ok(map_copy_outcome(outcome))
}

/// Run one upload attempt on its own exec, appending from `offset`.
async fn upload_attempt<P, S>(
    target: &DockerTransferTarget,
    local_path: &str,
    remote_path: &str,
    offset: u64,
    on_progress: P,
    should_stop: S,
) -> Result<AttemptOutcome, DockerTransferError>
where
    P: FnMut(u64) + Send,
    S: Fn() -> Option<StopReason> + Send,
{
    let mut local = open_local_read(local_path, offset)
        .await
        .map_err(|e| DockerTransferError::local("open local file", &e))?;
    let mut writer = target
        .open_write(remote_path, offset > 0)
        .await
        .map_err(|e| DockerTransferError::container("open container file", e))?;
    let outcome = run_chunked_copy(
        &mut local,
        &mut writer,
        CHUNK_SIZE,
        offset,
        should_stop,
        on_progress,
        copy_error(false),
    )
    .await?;
    match outcome {
        ChunkedCopyOutcome::Completed { .. } => {
            // Close stdin and wait for `cat` to exit 0: only then is the file
            // complete in the container.
            writer
                .finish()
                .await
                .map_err(|e| DockerTransferError::container("container write failed", e))?;
        }
        ChunkedCopyOutcome::Stopped { .. } => {
            // Best-effort settle so the bytes counted as sent have landed; the
            // next attempt measures the destination anyway.
            if let Err(e) = writer.finish().await {
                debug!(error = %e, "could not settle container writer after stop (best-effort)");
            }
        }
    }
    Ok(map_copy_outcome(outcome))
}

/// Probe the container once per transfer (cached across attempts and stints).
async fn ensure_caps(
    target: &DockerTransferTarget,
    caps: &OnceCell<ContainerCaps>,
) -> Result<ContainerCaps, DockerTransferError> {
    caps.get_or_try_init(|| probe_caps(target)).await.copied()
}

/// Probe the container's streaming tools; a container without `cat` cannot
/// stream at all.
async fn probe_caps(target: &DockerTransferTarget) -> Result<ContainerCaps, DockerTransferError> {
    let probed = target
        .probe()
        .await
        .map_err(|e| DockerTransferError::Exec(format!("probe container tools: {e}")))?;
    if !probed.cat {
        return Err(DockerTransferError::Exec(
            "container has no `cat`; streaming transfer unavailable".to_string(),
        ));
    }
    info!(
        container = target.container_id(),
        ?probed,
        "Docker transfer tools probed"
    );
    Ok(probed)
}

/// Re-verify the resume point before an attempt via the shared gate, over a
/// freshly-read source fingerprint and destination size. The reads are
/// cancel-aware and bounded (#4672); the gate is applied only when they finish.
#[allow(clippy::too_many_arguments)]
async fn gate_resume(
    target: &DockerTransferTarget,
    caps: ContainerCaps,
    direction: TransferDirection,
    remote_path: &str,
    local: &LocalEnd,
    cursor: &mut ResumeCursor,
    handle: &TransferHandle,
    sink: &ProgressSink,
) -> Probed<()> {
    let offset = cursor.offset;
    let probe = async {
        let current = source_fingerprint(target, caps, direction, remote_path, local.path()).await;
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
                    trim_remote_partial(target.file_size(remote_path).await, offset, |len| {
                        target.truncate_file(remote_path, len)
                    })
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
    target: &DockerTransferTarget,
    caps: &OnceCell<ContainerCaps>,
    direction: TransferDirection,
    remote: &RemoteDest,
    local: &LocalEnd,
    cursor: &mut ResumeCursor,
    handle: &Arc<TransferHandle>,
    sink: &ProgressSink,
    mode: Option<u32>,
) -> AttemptsResult {
    // A download reads the destination's path; an upload writes the partial
    // when it is staged (#7360).
    let remote_path = remote.path();
    let mut attempt = 0u32;
    loop {
        if handle.is_cancelled() {
            handle.transition(TransferEvent::Cancel);
            return AttemptsResult::Cancelled;
        }
        attempt += 1;
        handle.set_attempt(attempt);

        // The probe and the resume reads are cancel-aware and bounded
        // (#4672): a wedged daemon cannot park the attempt outside the stall
        // watchdog.
        let result = match guard_probe(ensure_caps(target, caps), handle, STALL_TIMEOUT).await {
            Probed::Done(Ok(probed))
                if cursor.offset > 0 && !resume_supported(probed, direction) =>
            {
                // Refuse rather than guess: the shared settle restarts the
                // stint from zero (without consuming a retry) and says why.
                warn!(transfer_id = %handle.transfer_id, offset = cursor.offset, ?probed, "container cannot verify a resume; restarting from zero");
                Ok(AttemptOutcome::ResumeRejected)
            }
            Probed::Done(Ok(probed)) => {
                match gate_resume(
                    target,
                    probed,
                    direction,
                    remote_path,
                    local,
                    cursor,
                    handle,
                    sink,
                )
                .await
                {
                    Probed::Done(()) => {
                        // A download that cannot fit on this computer fails
                        // before it writes a byte (#9200).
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
                    Probed::TimedOut => Err(DockerTransferError::Exec(probe_timed_out(
                        "verify resume point",
                        STALL_TIMEOUT,
                    ))),
                }
            }
            Probed::Done(Err(e)) => Err(e),
            Probed::Cancelled => {
                handle.transition(TransferEvent::Cancel);
                return AttemptsResult::Cancelled;
            }
            Probed::TimedOut => Err(DockerTransferError::Exec(probe_timed_out(
                "probe container tools",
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
            "container",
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
    target: &DockerTransferTarget,
    direction: TransferDirection,
    remote: &RemoteDest,
    local: &LocalEnd,
    cursor: &mut ResumeCursor,
    handle: &Arc<TransferHandle>,
    sink: &ProgressSink,
    mode: Option<u32>,
) -> Result<AttemptOutcome, DockerTransferError> {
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
                local.finish(outcome, handle).await.map_err(|e| {
                    DockerTransferError::Exec(format!("move the download into place: {e}"))
                })
            }
            TransferDirection::Upload => {
                // A file the user did not confirm replacing (#7734).
                if let Some(refusal) = remote.refuse_in_place(handle, offset) {
                    return Err(DockerTransferError::Refused(refusal));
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
                    if handle.no_clobber() && target.exists(dest).await == Some(true) {
                        return Err(DockerTransferError::Refused(handle.refuse_existing(dest)));
                    }
                    target.replace_with(work, dest).await.map_err(|e| {
                        DockerTransferError::Exec(format!("move the upload into place: {e}"))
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
        DockerTransferError::Exec,
    )
    .await;
    cursor.offset = progress.load(Ordering::Relaxed);
    result
}

/// Best-effort cleanup of a partial destination on cancel. Either direction
/// removes only what the transfer created — its partial, or a destination
/// that was not there when it started — never a file the user had (#7299,
/// #7360).
async fn cleanup_partial(
    target: &DockerTransferTarget,
    direction: TransferDirection,
    remote: &RemoteDest,
    local: &LocalEnd,
) {
    match direction {
        TransferDirection::Download => local.discard().await,
        TransferDirection::Upload => {
            if let Some(path) = remote.removable() {
                if let Err(e) = target.remove_file(path).await {
                    debug!(error = %e, "could not remove partial Docker upload (best-effort)");
                }
            }
        }
    }
}

/// How an upload to `remote_path` writes it (#7360): staged where the
/// container can move a partial over the destination, in place otherwise.
/// The plan is cancel-aware and bounded (#4672); anything it cannot settle
/// writes in place and keeps whatever is there.
async fn plan_upload(
    target: &DockerTransferTarget,
    remote_path: &str,
    handle: &TransferHandle,
) -> RemoteDest {
    let staged = RemoteDest::staged(remote_path, &handle.transfer_id);
    let planned = guard_probe(
        target.plan_upload(remote_path, staged.path()),
        handle,
        STALL_TIMEOUT,
    )
    .await;
    match planned {
        Probed::Done(UploadPlan::Staged) => staged,
        Probed::Done(UploadPlan::InPlace { existed }) => RemoteDest::InPlace {
            dest: remote_path.to_string(),
            existed,
        },
        Probed::Cancelled | Probed::TimedOut => RemoteDest::InPlace {
            dest: remote_path.to_string(),
            existed: true,
        },
    }
}

/// Drive a queued Docker transfer to a terminal state on the rich queue
/// model, emitting `transfer-progress` throughout (#3567).
///
/// Consumes the handle registered via [`TransferRegistry::enqueue`]; drops the
/// registry entry on completion, so the generic `transfer_pause` / `resume` /
/// `retry` / `cancel` commands work exactly as for SFTP and FTP.
///
/// `start_offset` seeds the first stint's resume offset (`0` for a fresh
/// transfer; a relaunched checkpoint passes its persisted offset). It is still
/// verified against the destination before any append.
#[allow(clippy::too_many_arguments)]
pub async fn run_docker_transfer(
    target: DockerTransferTarget,
    direction: TransferDirection,
    remote_path: String,
    local_path: String,
    handle: Arc<TransferHandle>,
    registry: TransferRegistry,
    sink: ProgressSink,
    start_offset: u64,
) {
    let mut local = LocalEnd::new(
        direction == TransferDirection::Download,
        &local_path,
        &handle.transfer_id,
    )
    .await;
    let remote = match direction {
        TransferDirection::Upload => plan_upload(&target, &remote_path, &handle).await,
        // A download only reads the container file.
        TransferDirection::Download => RemoteDest::InPlace {
            dest: remote_path.clone(),
            existed: true,
        },
    };
    handle.set_in_place(remote.in_place() && direction == TransferDirection::Upload);
    // Probe up front so the baseline fingerprint and total are meaningful; a
    // failed probe is retried by the first attempt.
    // The probe is cancel-aware and bounded (#4672): a cancel or a wedged
    // daemon leaves the source unknown and falls through to `drive_transfer`,
    // which settles a cancel exactly once.
    let caps = OnceCell::new();
    let probe = async {
        let probed = ensure_caps(&target, &caps).await.ok();
        let baseline = match probed {
            Some(c) => source_fingerprint(&target, c, direction, &remote_path, &local_path).await,
            None if direction == TransferDirection::Upload => local_fingerprint(&local_path).await,
            None => None,
        };
        let total = match (baseline, direction) {
            (Some(fp), _) => fp.size,
            (None, TransferDirection::Download) => {
                target.file_size(&remote_path).await.unwrap_or_default()
            }
            (None, TransferDirection::Upload) => 0,
        };
        let mode = match direction {
            TransferDirection::Download => target.mode(&remote_path).await,
            TransferDirection::Upload => {
                let mode = local_mode(&local_path).await;
                if let (Some(_), Some(path)) = (mode, remote.created()) {
                    if let Err(e) = target.make_private(path).await {
                        refused("make the upload owner-only", path, e);
                    }
                }
                mode
            }
        };
        (baseline, total, mode)
    };
    let (baseline, total, mode) = match guard_probe(probe, &handle, STALL_TIMEOUT).await {
        Probed::Done(probed) => probed,
        Probed::Cancelled => (None, 0, None),
        Probed::TimedOut => {
            warn!(transfer_id = %handle.transfer_id, "Docker source probe timed out; source unknown");
            (None, 0, None)
        }
    };
    local.carry_mode(mode).await;
    let offset = rehydrate_start_offset(start_offset, &handle, baseline, BACKEND);
    handle.set_metrics(offset, total, 0);
    emit(&handle, &sink, TransferPhase::Transferring, None, None);

    let cursor = ResumeCursor {
        offset,
        total,
        baseline,
    };
    let (target, caps, remote, local, handle, sink) =
        (&target, &caps, &remote, &local, &handle, &sink);
    drive_transfer(
        handle,
        &registry,
        sink,
        BACKEND,
        cursor,
        |mut cursor| async move {
            let result = run_attempts(
                target,
                caps,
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

#[cfg(all(test, unix))]
#[path = "docker_replace_tests.rs"]
mod replace_tests;

#[cfg(test)]
mod tests {
    use super::*;

    fn caps(offset_read: bool, stat: bool, size: bool) -> ContainerCaps {
        ContainerCaps {
            cat: true,
            offset_read,
            stat,
            size,
        }
    }

    #[test]
    fn download_resume_needs_offset_read_and_stat() {
        let d = TransferDirection::Download;
        assert!(resume_supported(caps(true, true, false), d));
        assert!(!resume_supported(caps(false, true, true), d));
        assert!(!resume_supported(caps(true, false, true), d));
    }

    #[test]
    fn upload_resume_needs_size() {
        let u = TransferDirection::Upload;
        assert!(resume_supported(caps(false, false, true), u));
        assert!(!resume_supported(caps(true, true, false), u));
    }

    #[test]
    fn copy_error_names_the_phase() {
        let e = copy_error(true)(CopyPhase::Write, std::io::Error::other("broken pipe"));
        assert_eq!(
            e.to_string(),
            "Docker error: transfer write failed: broken pipe"
        );
    }

    /// A container's command error is typed by its words, a local file's by
    /// its I/O kind (#9130).
    #[test]
    fn docker_errors_are_typed_by_side() {
        use crate::errors::FileErrorKind;
        let full = DockerTransferError::container(
            "container write failed",
            "cat: write error: No space left on device",
        );
        assert_eq!(
            full.failure(),
            TransferFailure::new(FileErrorKind::DiskFull, TransferSide::Remote)
        );
        let denied = DockerTransferError::container(
            "open container file",
            "sh: can't create /etc/x: Permission denied",
        );
        assert_eq!(denied.failure().kind, FileErrorKind::PermissionDenied);
        let local = copy_error(true)(
            CopyPhase::Write,
            std::io::Error::new(std::io::ErrorKind::StorageFull, "full"),
        );
        assert_eq!(
            local.failure(),
            TransferFailure::new(FileErrorKind::DiskFull, TransferSide::Local)
        );
        assert_eq!(
            DockerTransferError::Exec("probe".into()).failure(),
            TransferFailure::UNTYPED
        );
    }
}
