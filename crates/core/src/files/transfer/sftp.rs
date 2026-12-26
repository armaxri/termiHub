//! SFTP transfer executor — drives the queue state machine around a dedicated
//! [`SftpTransferChannel`] copy.
//!
//! This is the SFTP counterpart to the FTP executor (`run_ftp_transfer`). It
//! replaced the desktop's original single-shot, cancel-only chunked copy
//! (removed in #3188), wrapping the core streaming primitive with the desktop's
//! full **queue orchestration**: acquire a
//! per-session concurrency slot, stream with throttled progress + ETA,
//! auto-retry with exponential backoff on error, honour pause/resume and
//! cancel, and drive the [`TransferHandle`] through its `Queued → Active → …`
//! states. Each attempt opens its **own** dedicated SFTP channel off the shared
//! [`SftpFileBrowser`], so the browsing session stays live during a transfer
//! and a broken channel is re-established transparently on retry.
//!
//! **Resume (hardened by #3567).** A paused or retried
//! transfer resumes from the byte offset already at the destination. Before
//! **every** attempt the resume point is re-verified on that attempt's own
//! channel (`apply_resume_gate` over the pure
//! [`decide_resume`](super::retry::decide_resume)): the source must still match
//! the size + mtime fingerprint captured when its bytes were read, and the
//! destination must hold a prefix we wrote — the resume starts from the bytes
//! actually present, so pipelined writes lost on a dropped connection never
//! leave a hole. On any doubt, or when the server rejects the seek/append open,
//! the transfer restarts from zero and surfaces which path it took. The resume
//! protocol is selectable via [`ResumeMode`] (maintainer default: [`DEFAULT_RESUME_MODE`]).

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use crate::backends::ssh::sftp_failure::{handle_io_kind, is_bare_failure_io};
use crate::backends::ssh::{
    sftp_unacked_write_window, ReplacePlan, SftpFileBrowser, SftpTransferChannel,
};
use crate::errors::{FileError, FileErrorKind};
use crate::files::copy::run_chunked_copy;
use tokio::io::AsyncWriteExt;
use tracing::{debug, warn};

pub use super::attempt::STALL_TIMEOUT;
use super::attempt::{
    apply_partial_gate, close_writer, drive_transfer, emit, guard_probe, guard_stall,
    handle_attempt_error, local_fingerprint, local_partial_size, map_copy_outcome, open_local_dest,
    open_local_read, probe_timed_out, rehydrate_start_offset, settle_attempt, stop_reason,
    trim_remote_partial, AttemptOutcome, AttemptsResult, LocalEnd, PartialProbe, Probed,
    ProgressReporter, RemoteDest, ResumeCursor, StopReason, RELEASE_TIMEOUT,
};
use super::failure::{AttemptFailure, TransferFailure, TransferSide};
use super::mode::{local_mode, refused};
use super::registry::{TransferHandle, TransferRegistry};
use super::retry::rewind_unacked;
use super::state::TransferEvent;
use super::{ProgressSink, TransferDirection, TransferPhase, CHUNK_SIZE};
use crate::files::copy::CopyPhase;

/// Log label for the shared attempt orchestration.
const BACKEND: &str = "SFTP";

/// Core-internal error type for the SFTP transfer executor.
///
/// It never escapes: all three public executors return `()`, and this type only
/// carries phase/context text into the throttled `transfer-progress` message via
/// its `Display`, plus the typed cause (#9130). Its `Display` is
/// **byte-identical** to the desktop `TerminalError::SshError` it replaced
/// (`"SSH error: {0}"`), so progress-message text is unchanged.
#[derive(Debug, thiserror::Error)]
#[error("SSH error: {message}")]
struct SftpTransferError {
    message: String,
    failure: TransferFailure,
    /// The server answered a read/write/close with the bare
    /// `SSH_FX_FAILURE`, which may hide a full disk (see [`check_disk_full`]).
    bare: bool,
}

impl SftpTransferError {
    /// An error of unknown cause.
    fn untyped(message: String) -> Self {
        Self::typed(message, TransferFailure::UNTYPED)
    }

    /// An error of a known cause.
    fn typed(message: String, failure: TransferFailure) -> Self {
        Self {
            message,
            failure,
            bare: false,
        }
    }

    /// A failed read, write or close on an open server file handle.
    fn remote_io(message: String, e: &std::io::Error) -> Self {
        Self {
            message,
            failure: TransferFailure::new(handle_io_kind(e), TransferSide::Remote),
            bare: is_bare_failure_io(e),
        }
    }

    /// A failed open or other operation on the server.
    fn remote(what: &str, e: &FileError) -> Self {
        Self::typed(
            format!("{what}: {e}"),
            TransferFailure::from_file_error(e, TransferSide::Remote),
        )
    }

    /// A failed open of the local file.
    fn local(what: &str, e: &std::io::Error) -> Self {
        Self::typed(
            format!("{what}: {e}"),
            TransferFailure::from_io(e, TransferSide::Local),
        )
    }
}

impl AttemptFailure for SftpTransferError {
    fn failure(&self) -> TransferFailure {
        self.failure
    }
}

/// The resume protocol, shared with the remote→remote copy.
pub use super::remote_copy::{ResumeMode, DEFAULT_RESUME_MODE};

/// Map a chunked-copy phase error to a [`SftpTransferError`], preserving the
/// text. `server_reads` says which end the read phase touches: the server for
/// a download, this computer for an upload; the write and flush phases touch
/// the other end.
fn copy_error(
    server_reads: bool,
) -> impl Fn(CopyPhase, std::io::Error) -> SftpTransferError + Send + Copy {
    move |phase, e| {
        let what = match phase {
            CopyPhase::Read => "read",
            CopyPhase::Write => "write",
            CopyPhase::Flush => "flush",
        };
        let message = format!("transfer {what} failed: {e}");
        if (phase == CopyPhase::Read) == server_reads {
            SftpTransferError::remote_io(message, &e)
        } else {
            SftpTransferError::typed(message, TransferFailure::from_io(&e, TransferSide::Local))
        }
    }
}

/// Type a bare `SSH_FX_FAILURE` on an upload's write or close (#9130): OpenSSH
/// answers a write that hit a full disk with it, so a `statvfs@openssh.com`
/// that shows no space left makes it a full disk. Any other failure is kept.
async fn check_disk_full(
    channel: &SftpTransferChannel,
    remote_path: &str,
    mut e: SftpTransferError,
) -> SftpTransferError {
    if e.bare && channel.out_of_space(remote_path).await {
        e.failure = TransferFailure::new(FileErrorKind::DiskFull, TransferSide::Remote);
    }
    e
}

/// Refuse an attempt up front when the rest of the file cannot fit at its
/// destination (#9135): on this computer for a download, on the server (per
/// `statvfs@openssh.com`, where offered) for an upload. A full disk is not
/// retried, so the row fails at once with the typed `disk_full` cause instead
/// of at ~95 % with a partial that keeps the disk full. An unknown size or an
/// unknown free space never refuses.
async fn check_free_space(
    channel: &SftpTransferChannel,
    direction: TransferDirection,
    remote: &RemoteDest,
    local: &LocalEnd,
    cursor: &ResumeCursor,
) -> Result<(), SftpTransferError> {
    let needed = cursor.total.saturating_sub(cursor.offset);
    if cursor.total == 0 || needed == 0 {
        return Ok(());
    }
    let (refusal, side) = match direction {
        TransferDirection::Download => (local.space_refusal(needed).await, TransferSide::Local),
        TransferDirection::Upload => {
            let mut available = channel.available_space(remote.path()).await;
            // A file written in place from its start gives its own space back.
            if let (
                RemoteDest::InPlace {
                    dest,
                    existed: true,
                },
                0,
                Some(free),
            ) = (remote, cursor.offset, available)
            {
                let own = channel.remote_file_size(dest).await.unwrap_or(0);
                available = Some(free.saturating_add(own));
            }
            let refusal = crate::files::free_space::shortfall(needed, available)
                .map(|short| short.message("the server"));
            (refusal, TransferSide::Remote)
        }
    };
    match refusal {
        Some(message) => Err(SftpTransferError::typed(
            message,
            TransferFailure::new(FileErrorKind::DiskFull, side),
        )),
        None => Ok(()),
    }
}

/// Run one download attempt on a fresh dedicated channel, resuming from
/// `offset`. A non-zero `offset` whose remote open is rejected yields
/// [`AttemptOutcome::ResumeRejected`] so the caller restarts from zero.
async fn download_attempt<P, S>(
    channel: &SftpTransferChannel,
    remote_path: &str,
    local_path: &str,
    offset: u64,
    on_progress: P,
    should_stop: S,
) -> Result<AttemptOutcome, SftpTransferError>
where
    P: FnMut(u64) + Send,
    S: Fn() -> Option<StopReason> + Send,
{
    // Remote source (the server op that a hostile server could reject at
    // offset). At offset 0 this is a plain open.
    let mut remote = match channel.open_read_at(remote_path, offset).await {
        Ok(r) => r,
        Err(e) if offset > 0 => {
            warn!(offset, error = %e, "SFTP server rejected resume read; restarting from zero");
            return Ok(AttemptOutcome::ResumeRejected);
        }
        Err(e) => return Err(SftpTransferError::remote("open remote file", &e)),
    };

    // Local destination: append to the verified partial, or truncate for a
    // fresh transfer. The partial was written by us and byte-verified by the
    // caller, so a local open/seek failure here is a genuine error.
    // A partial that vanished is no reason to give up: the next attempt
    // re-verifies it and restarts from zero, so only a fresh create is typed.
    let mut local = open_local_dest(local_path, offset).await.map_err(|e| {
        if offset > 0 {
            SftpTransferError::untyped(format!("open local file for append: {e}"))
        } else {
            SftpTransferError::local("create local file", &e)
        }
    })?;

    let copied = run_chunked_copy(
        &mut remote,
        &mut local,
        CHUNK_SIZE,
        offset,
        should_stop,
        on_progress,
        copy_error(true),
    )
    .await;
    // Done with the source: on Windows nothing else can replace or delete it
    // while it is open. All its data is here, so a failure changes nothing.
    if !matches!(
        tokio::time::timeout(RELEASE_TIMEOUT, remote.shutdown()).await,
        Ok(Ok(()))
    ) {
        debug!("could not close the SFTP download source (best-effort)");
    }
    let outcome = copied?;
    close_writer(&mut local, &outcome)
        .await
        .map_err(|e| SftpTransferError::local("close local file", &e))?;
    Ok(map_copy_outcome(outcome))
}

/// Run one upload attempt on a fresh dedicated channel, resuming from `offset`.
/// A non-zero `offset` whose remote open is rejected yields
/// [`AttemptOutcome::ResumeRejected`] so the caller restarts from zero.
async fn upload_attempt<P, S>(
    channel: &SftpTransferChannel,
    local_path: &str,
    remote_path: &str,
    offset: u64,
    on_progress: P,
    should_stop: S,
) -> Result<AttemptOutcome, SftpTransferError>
where
    P: FnMut(u64) + Send,
    S: Fn() -> Option<StopReason> + Send,
{
    // Local source: seek to the offset already sent (byte-verified by caller).
    let mut local = open_local_read(local_path, offset)
        .await
        .map_err(|e| SftpTransferError::local("open local file", &e))?;

    // Remote destination (the server op). Append (no truncate) at offset, or a
    // truncating create for a fresh transfer.
    let mut remote = if offset > 0 {
        match channel.open_write_at(remote_path, offset).await {
            Ok(w) => w,
            Err(e) => {
                warn!(offset, error = %e, "SFTP server rejected resume append; restarting from zero");
                return Ok(AttemptOutcome::ResumeRejected);
            }
        }
    } else {
        channel
            .create_write(remote_path)
            .await
            .map_err(|e| SftpTransferError::remote("create remote file", &e))?
    };

    let copied = run_chunked_copy(
        &mut local,
        &mut remote,
        CHUNK_SIZE,
        offset,
        should_stop,
        on_progress,
        copy_error(false),
    )
    .await;
    let closed = match copied {
        Ok(outcome) => close_writer(&mut remote, &outcome)
            .await
            .map(|()| outcome)
            .map_err(|e| SftpTransferError::remote_io(format!("close remote file: {e}"), &e)),
        Err(e) => Err(e),
    };
    if closed.is_err() {
        // Dropping the handle sends its close, and a server answers one
        // channel's requests in order: the next attempt, on another channel,
        // does not find the file still open (Windows locks it, #6040).
        drop(remote);
        let released = channel.remote_file_size(remote_path);
        if tokio::time::timeout(RELEASE_TIMEOUT, released)
            .await
            .is_err()
        {
            debug!("a failed SFTP upload's file may still be open");
        }
    }
    match closed {
        Ok(outcome) => Ok(map_copy_outcome(outcome)),
        Err(e) => Err(check_disk_full(channel, remote_path, e).await),
    }
}

/// Run attempts (with auto-retry/backoff) for one Active stint. Keeps the slot
/// across transient retries; returns once the transfer completes, is cancelled,
/// is paused, or exhausts its retry budget.
#[allow(clippy::too_many_arguments)]
async fn run_attempts(
    browser: &Arc<SftpFileBrowser>,
    direction: TransferDirection,
    remote: &RemoteDest,
    local: &LocalEnd,
    cursor: &mut ResumeCursor,
    handle: &Arc<TransferHandle>,
    sink: &ProgressSink,
    resume_mode: ResumeMode,
    mode: Option<u32>,
) -> AttemptsResult {
    // A download reads the destination's path; an upload writes the partial
    // when it is staged (#7299).
    let remote_path = remote.path();
    let mut attempt = 0u32;
    loop {
        if handle.is_cancelled() {
            handle.transition(TransferEvent::Cancel);
            return AttemptsResult::Cancelled;
        }
        attempt += 1;
        handle.set_attempt(attempt);

        // Open a fresh dedicated channel per attempt, so a broken channel is
        // re-established on retry and browsing stays live meanwhile. A failed
        // open keeps the requested offset: nothing is written, and the next
        // attempt re-verifies it. The open (and the resume probe after it) is
        // cancel-aware and bounded, so a dead connection cannot park the
        // attempt outside the stall watchdog (#4672).
        let opened =
            match guard_probe(browser.open_dedicated_channel(), handle, STALL_TIMEOUT).await {
                Probed::Done(Ok(c)) => Ok(c),
                Probed::Done(Err(e)) => Err(SftpTransferError::untyped(format!(
                    "open SFTP transfer channel: {e}"
                ))),
                Probed::Cancelled => {
                    handle.transition(TransferEvent::Cancel);
                    return AttemptsResult::Cancelled;
                }
                Probed::TimedOut => Err(SftpTransferError::untyped(probe_timed_out(
                    "open SFTP transfer channel",
                    STALL_TIMEOUT,
                ))),
            };
        let channel = match opened {
            Ok(c) => c,
            Err(e) => {
                if let Some(outcome) =
                    handle_attempt_error(handle, sink, attempt, &e, BACKEND).await
                {
                    return outcome;
                }
                continue;
            }
        };

        // Re-verify the resume point on this attempt's channel.
        if resume_mode == ResumeMode::RestartOnly {
            cursor.offset = 0;
        } else {
            // A partial past the checkpoint (a crash kept writing after the
            // last persisted one) is trimmed back to it first, so the gate
            // resumes there (#5609 download, #5611 upload).
            let offset = cursor.offset;
            let probe = async {
                match direction {
                    TransferDirection::Download => (
                        channel.remote_fingerprint(remote_path).await,
                        PartialProbe::measured(if offset > 0 {
                            local_partial_size(local.path(), offset).await
                        } else {
                            None
                        }),
                    ),
                    TransferDirection::Upload => (
                        local_fingerprint(local.path()).await,
                        if offset > 0 {
                            trim_remote_partial(
                                channel.remote_file_size(remote_path).await,
                                offset,
                                |len| channel.truncate_file(remote_path, len),
                            )
                            .await
                        } else {
                            PartialProbe::default()
                        },
                    ),
                }
            };
            let (current, partial) = match guard_probe(probe, handle, STALL_TIMEOUT).await {
                Probed::Done(probed) => probed,
                Probed::Cancelled => {
                    handle.transition(TransferEvent::Cancel);
                    return AttemptsResult::Cancelled;
                }
                Probed::TimedOut => {
                    // The fresh channel is wedged: fail this attempt so the
                    // retry opens another one.
                    let e = SftpTransferError::untyped(probe_timed_out(
                        "verify resume point",
                        STALL_TIMEOUT,
                    ));
                    if let Some(outcome) =
                        handle_attempt_error(handle, sink, attempt, &e, BACKEND).await
                    {
                        return outcome;
                    }
                    continue;
                }
            };
            apply_partial_gate(cursor, handle, sink, current, partial, BACKEND);
        }

        // Refuse a transfer that cannot fit before writing a byte (#9135). A
        // check that does not answer in time lets the attempt run.
        let space = check_free_space(&channel, direction, remote, local, cursor);
        match guard_probe(space, handle, STALL_TIMEOUT).await {
            Probed::Done(Err(e)) => {
                if let Some(outcome) =
                    handle_attempt_error(handle, sink, attempt, &e, BACKEND).await
                {
                    return outcome;
                }
                continue;
            }
            Probed::Cancelled => {
                handle.transition(TransferEvent::Cancel);
                return AttemptsResult::Cancelled;
            }
            Probed::Done(Ok(())) | Probed::TimedOut => {}
        }

        let started = cursor.offset;
        let progress = Arc::new(AtomicU64::new(cursor.offset));
        let mut reporter = ProgressReporter::new(
            handle.clone(),
            sink.clone(),
            cursor.total,
            progress.clone(),
            cursor.offset,
        );
        let stop_handle = handle.clone();
        let attempt_fut = async {
            match direction {
                TransferDirection::Download => {
                    let outcome = download_attempt(
                        &channel,
                        remote_path,
                        local.path(),
                        cursor.offset,
                        |t| reporter.report(t),
                        move || stop_reason(&stop_handle),
                    )
                    .await?;
                    // Only a completed download replaces the destination.
                    local.finish(outcome, handle).await.map_err(|e| {
                        SftpTransferError::untyped(format!("move the download into place: {e}"))
                    })
                }
                TransferDirection::Upload => {
                    // A file the user did not confirm replacing (#7734).
                    if let Some(refusal) = remote.refuse_in_place(handle, cursor.offset) {
                        return Err(SftpTransferError::untyped(refusal));
                    }
                    let outcome = upload_attempt(
                        &channel,
                        local.path(),
                        remote_path,
                        cursor.offset,
                        |t| reporter.report(t),
                        move || stop_reason(&stop_handle),
                    )
                    .await?;
                    // A created file takes the source's bits once complete
                    // (#7727); one it replaces gives its own instead.
                    if let (AttemptOutcome::Completed { .. }, Some(mode), Some(path)) =
                        (outcome, mode, remote.created())
                    {
                        if let Err(e) = channel.set_mode(path, mode).await {
                            refused("carry the source's mode", path, e);
                        }
                    }
                    // Only a completed upload replaces the destination.
                    if let (AttemptOutcome::Completed { .. }, Some((work, dest))) =
                        (outcome, remote.rename())
                    {
                        if handle.no_clobber() && channel.remote_file_size(dest).await.is_some() {
                            return Err(SftpTransferError::untyped(handle.refuse_existing(dest)));
                        }
                        browser.replace_with(work, dest).await.map_err(|e| {
                            SftpTransferError::untyped(format!("move the upload into place: {e}"))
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
            SftpTransferError::untyped,
        )
        .await;
        let reached = progress.load(Ordering::Relaxed);
        // An upload that failed may have left a hole among its last
        // pipelined writes (#7825): resume before them.
        cursor.offset = match (&result, direction) {
            (Err(_), TransferDirection::Upload) => {
                rewind_unacked(started, reached, sftp_unacked_write_window())
            }
            _ => reached,
        };

        if let Some(outcome) = settle_attempt(
            result,
            cursor,
            &mut attempt,
            handle,
            sink,
            BACKEND,
            "server",
        )
        .await
        {
            return outcome;
        }
    }
}

/// Best-effort cleanup of a partial destination on cancel. Either direction
/// removes only what the transfer created, never a file the user had (#7299).
async fn cleanup_partial(
    browser: &Arc<SftpFileBrowser>,
    direction: TransferDirection,
    remote: &RemoteDest,
    local: &LocalEnd,
) {
    match direction {
        TransferDirection::Download => local.discard().await,
        TransferDirection::Upload => {
            if let Some(path) = remote.removable() {
                remove_remote_partial(browser, path).await;
            }
        }
    }
}

/// Best-effort removal of a remote partial on a fresh channel.
async fn remove_remote_partial(browser: &Arc<SftpFileBrowser>, path: &str) {
    match browser.open_dedicated_channel().await {
        Ok(ch) => {
            if let Err(e) = ch.remove_partial(path).await {
                debug!(error = %e, "could not remove partial SFTP upload (best-effort)");
            }
        }
        Err(e) => debug!(error = %e, "could not open channel to clean partial SFTP upload"),
    }
}

/// Make the file an upload creates owner-only before its first byte (#7727),
/// when the source's bits are known and will be applied at the end.
async fn make_remote_private(
    browser: &Arc<SftpFileBrowser>,
    remote: &RemoteDest,
    mode: Option<u32>,
) {
    let (Some(_), Some(path)) = (mode, remote.created()) else {
        return;
    };
    let made = match browser.open_dedicated_channel().await {
        Ok(ch) => ch.make_private(path).await,
        Err(e) => Err(e),
    };
    if let Err(e) = made {
        refused("make the upload owner-only", path, e);
    }
}

/// How an upload to `remote_path` writes it (#7299): staged when the server
/// can replace the destination in one step, in place otherwise. The plan is
/// cancel-aware and bounded (#4672); anything it cannot settle writes in place
/// and keeps whatever is there.
async fn plan_upload(
    browser: &Arc<SftpFileBrowser>,
    remote_path: &str,
    handle: &TransferHandle,
) -> RemoteDest {
    let staged = RemoteDest::staged(remote_path, &handle.transfer_id);
    let planned = guard_probe(
        browser.plan_replace(remote_path, staged.path()),
        handle,
        STALL_TIMEOUT,
    )
    .await;
    match planned {
        Probed::Done(ReplacePlan::Staged) => staged,
        Probed::Done(ReplacePlan::InPlace { existed }) => RemoteDest::InPlace {
            dest: remote_path.to_string(),
            existed,
        },
        Probed::Cancelled | Probed::TimedOut => RemoteDest::InPlace {
            dest: remote_path.to_string(),
            existed: true,
        },
    }
}

/// Drive a queued SFTP transfer to a terminal state on the rich queue model,
/// emitting `transfer-progress` throughout.
///
/// Consumes the handle registered via [`TransferRegistry::enqueue`]; drops the
/// registry entry on completion. Mirrors the FTP executor `run_ftp_transfer`, so
/// the generic `transfer_pause`/`resume`/`retry` commands work for SFTP.
///
/// `start_offset` seeds the first Active stint's resume offset. It is `0` for a
/// fresh transfer; a **rehydrated** transfer relaunched from its persisted
/// checkpoint (#3199) passes its stored `resume_offset` so the first stint
/// resumes from where the previous run left off. The offset is still
/// byte-verified against the destination before any append (via
/// `run_attempts`), so a stale/divergent partial transparently restarts from
/// zero — the resume path is unchanged, only its starting point differs.
#[allow(clippy::too_many_arguments)]
pub async fn run_sftp_transfer(
    browser: Arc<SftpFileBrowser>,
    direction: TransferDirection,
    remote_path: String,
    local_path: String,
    handle: Arc<TransferHandle>,
    registry: TransferRegistry,
    sink: ProgressSink,
    resume_mode: ResumeMode,
    start_offset: u64,
) {
    let mut local = LocalEnd::new(
        direction == TransferDirection::Download,
        &local_path,
        &handle.transfer_id,
    )
    .await;
    let remote = match direction {
        TransferDirection::Upload => plan_upload(&browser, &remote_path, &handle).await,
        // A download only reads the remote file.
        TransferDirection::Download => RemoteDest::InPlace {
            dest: remote_path.clone(),
            existed: true,
        },
    };
    handle.set_in_place(remote.in_place() && direction == TransferDirection::Upload);
    // Establish the source identity + total up front so progress/ETA are
    // meaningful and a later resume can detect a changed source.
    // The probe is cancel-aware and bounded (#4672): a cancel or a dead
    // connection leaves the source unknown and falls through to
    // `drive_transfer`, which settles a cancel exactly once.
    let probe = async {
        let (baseline, mode) = match direction {
            TransferDirection::Download => match browser.open_dedicated_channel().await {
                Ok(ch) => (
                    ch.remote_fingerprint(&remote_path).await,
                    ch.remote_mode(&remote_path).await,
                ),
                Err(_) => (None, None),
            },
            TransferDirection::Upload => {
                let mode = local_mode(&local_path).await;
                make_remote_private(&browser, &remote, mode).await;
                (local_fingerprint(&local_path).await, mode)
            }
        };
        let total = match (baseline, direction) {
            (Some(fp), _) => fp.size,
            (None, TransferDirection::Download) => browser.remote_size(&remote_path).await,
            (None, TransferDirection::Upload) => 0,
        };
        (baseline, total, mode)
    };
    let (baseline, total, mode) = match guard_probe(probe, &handle, STALL_TIMEOUT).await {
        Probed::Done(probed) => probed,
        Probed::Cancelled => (None, 0, None),
        Probed::TimedOut => {
            warn!(transfer_id = %handle.transfer_id, "SFTP source probe timed out; source unknown");
            (None, 0, None)
        }
    };
    local.carry_mode(mode).await;
    // A rehydrated transfer's handle was registered with its persisted total.
    let offset = rehydrate_start_offset(start_offset, &handle, baseline, BACKEND);
    handle.set_metrics(offset, total, 0);
    emit(&handle, &sink, TransferPhase::Transferring, None, None);

    let cursor = ResumeCursor {
        offset,
        total,
        baseline,
    };
    let (browser, remote, local, handle, sink) = (&browser, &remote, &local, &handle, &sink);
    drive_transfer(
        handle,
        &registry,
        sink,
        BACKEND,
        cursor,
        |mut cursor| async move {
            let result = run_attempts(
                browser,
                direction,
                remote,
                local,
                &mut cursor,
                handle,
                sink,
                resume_mode,
                mode,
            )
            .await;
            (result, cursor)
        },
        || cleanup_partial(browser, direction, remote, local),
    )
    .await;
}

/// Drive a queued **remote→remote** SFTP copy to a terminal state on the rich
/// queue model.
///
/// A thin wrapper over the generic
/// [`run_remote_copy`](super::remote_copy::run_remote_copy) with an SFTP session
/// at both ends (#3586) — the same executor that also streams to and from Docker
/// sessions. See there for pause/resume, cancel, retry and the resume checks.
#[allow(clippy::too_many_arguments)]
pub async fn run_sftp_remote_copy(
    src_browser: Arc<SftpFileBrowser>,
    dst_browser: Arc<SftpFileBrowser>,
    src_path: String,
    dst_path: String,
    handle: Arc<TransferHandle>,
    registry: TransferRegistry,
    sink: ProgressSink,
    resume_mode: ResumeMode,
    start_offset: u64,
) {
    use super::remote_copy::{run_remote_copy, RemoteCopyEndpoint};
    run_remote_copy(
        RemoteCopyEndpoint::Sftp(src_browser),
        RemoteCopyEndpoint::Sftp(dst_browser),
        src_path,
        dst_path,
        handle,
        registry,
        sink,
        resume_mode,
        start_offset,
    )
    .await;
}

#[cfg(test)]
#[path = "sftp_close_tests.rs"]
mod close_tests;

#[cfg(test)]
#[path = "sftp_replace_tests.rs"]
mod replace_tests;

#[cfg(test)]
#[path = "sftp_disk_full_tests.rs"]
mod disk_full_tests;

#[cfg(test)]
mod tests {
    //! A cancel while the SFTP executor waits on a dead connection — the
    //! up-front probe or a per-attempt channel open — settles promptly (#4672).

    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    use tokio::net::TcpListener;
    use tokio::sync::mpsc;

    use super::*;
    use crate::config::SshConfig;
    use crate::files::transfer::attempt::CLEANUP_TIMEOUT;
    use crate::files::transfer::scheduler::Admission;
    use crate::files::transfer::{TransferProgress, TransferStateTag};

    /// An SSH server that accepts every connection and never sends its banner,
    /// so a connect parks until its (long) connect timeout. Reports each accept.
    async fn silent_ssh_server() -> (u16, mpsc::UnboundedReceiver<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let (tx, rx) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((stream, _)) = listener.accept().await {
                held.push(stream);
                let _ = tx.send(());
            }
        });
        (port, rx)
    }

    fn browser(port: u16) -> Arc<SftpFileBrowser> {
        Arc::new(SftpFileBrowser::new(SshConfig {
            host: "127.0.0.1".to_string(),
            port,
            username: "tester".to_string(),
            auth_method: "password".to_string(),
            connect_timeout_secs: Some(120),
            ..SshConfig::default()
        }))
    }

    fn recording_sink() -> (ProgressSink, Arc<Mutex<Vec<TransferPhase>>>) {
        let phases = Arc::new(Mutex::new(Vec::new()));
        let rec = phases.clone();
        let sink: ProgressSink = Arc::new(move |p: &TransferProgress| {
            rec.lock().expect("lock").push(p.phase);
        });
        (sink, phases)
    }

    /// Start a transfer against the silent server, cancel it once its first
    /// connection is parked, and assert it settles as cancelled within
    /// `deadline`, exactly once, with no slot left held.
    async fn cancel_while_connecting(direction: TransferDirection, deadline: Duration) {
        let (port, mut accepts) = silent_ssh_server().await;
        let dir = tempfile::tempdir().expect("tempdir");
        let local = dir.path().join("file.bin");
        std::fs::write(&local, b"payload").expect("write local");
        let local = local.to_string_lossy().into_owned();
        let reg = TransferRegistry::with_max_concurrent(1);
        let handle = reg.enqueue("parked", "s1", direction, "file.bin", "/srv/file.bin", 0);
        let peer = reg.enqueue("peer", "s1", direction, "other.bin", "/srv/other.bin", 0);
        let (sink, phases) = recording_sink();
        let task = tokio::spawn(run_sftp_transfer(
            browser(port),
            direction,
            "/srv/file.bin".to_string(),
            local,
            handle.clone(),
            reg.clone(),
            sink,
            DEFAULT_RESUME_MODE,
            0,
        ));
        tokio::time::timeout(Duration::from_secs(10), accepts.recv())
            .await
            .expect("the transfer connects")
            .expect("server alive");

        let start = Instant::now();
        assert!(reg.cancel("parked"));
        tokio::time::timeout(deadline, task)
            .await
            .unwrap_or_else(|_| panic!("cancel did not settle within {deadline:?}"))
            .expect("task");

        assert!(start.elapsed() < deadline);
        assert_eq!(handle.state().tag(), TransferStateTag::Cancelled);
        let phases = phases.lock().expect("lock");
        let cancelled = phases
            .iter()
            .filter(|p| **p == TransferPhase::Cancelled)
            .count();
        assert_eq!(cancelled, 1, "exactly one terminal emit: {phases:?}");
        assert_eq!(phases.last(), Some(&TransferPhase::Cancelled));
        assert!(reg.get("parked").is_none(), "registry entry dropped");
        assert!(
            peer.state().is_active() || reg.request_slot(&peer) == Admission::Run,
            "the session's slot is free again"
        );
    }

    /// A download probes the source up front over a dedicated channel.
    #[tokio::test]
    async fn cancel_during_the_up_front_probe_settles_promptly() {
        cancel_while_connecting(TransferDirection::Download, Duration::from_secs(3)).await;
    }

    /// An upload fingerprints its local source up front, so the first
    /// connection is the per-attempt channel open; the partial cleanup after
    /// the cancel dials the dead server again and is cut off by its bound.
    #[tokio::test]
    async fn cancel_during_the_per_attempt_channel_open_settles_promptly() {
        cancel_while_connecting(
            TransferDirection::Upload,
            CLEANUP_TIMEOUT + Duration::from_secs(3),
        )
        .await;
    }
}
