//! FTP transfer executor — drives the queue state machine around the core
//! streaming primitive (issue #1336).
//!
//! `core`'s [`run_attempt`] moves the
//! bytes for one attempt on its own connection; this module wraps it with the
//! desktop's orchestration: acquire a per-session concurrency slot, stream with
//! throttled progress + ETA, auto-retry with exponential backoff on error,
//! honour pause/resume and cancel, and drive the [`TransferHandle`] through its
//! `Queued → Active → …` states. It never holds a browsing connection, so
//! listing stays live while transfers run.
//!
//! **Resume (#3206).** The executor runs on the shared attempt orchestration of
//! the other offset-resuming backends (`super::attempt`), so FTP resumes the
//! same way SFTP, Docker and local copies do:
//!
//! - Before every attempt it probes the server ([`probe_remote_file`]): `FEAT`
//!   says whether `REST STREAM` and `MDTM` are supported, `SIZE` + `MDTM` give
//!   the remote file's fingerprint. The source must still match the fingerprint
//!   captured when its bytes were read, and the destination must hold a prefix
//!   we wrote — otherwise the attempt restarts from zero. A crashed
//!   download's local partial is first trimmed back to the checkpoint; a
//!   crashed upload's remote partial past it cannot be trimmed over FTP, so
//!   that upload restarts from zero and says why (#5611).
//! - A server that does not advertise `REST STREAM` never gets a `REST`: the
//!   transfer restarts from zero and says why. A server that does not answer
//!   `FEAT` at all is tried, and a refused `REST` restarts from zero too.
//! - Without `MDTM` only the size can be compared, so a resume is size-only.
//! - A **rehydrated** transfer (relaunched after an app restart) starts from its
//!   persisted checkpoint when the source still matches the persisted size and
//!   mtime (#3572) — see `rehydrate_start_offset`.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use crate::backends::ftp::{
    self, probe_remote_file, run_attempt, FtpAttemptError, FtpDirection, FtpRemoteFile,
    FtpServerCaps,
};
use crate::config::FtpConfig;
use crate::errors::SessionError;
use tracing::{debug, info};

use super::attempt::{
    apply_partial_gate, drive_transfer, emit, guard_probe, guard_stall, handle_attempt_error,
    local_fingerprint, local_partial_size, probe_timed_out, refuse_short_local_space,
    rehydrate_start_offset, settle_attempt, stop_reason, trim_remote_partial, AttemptOutcome,
    AttemptsResult, LocalEnd, PartialProbe, Probed, ProgressReporter, RemoteDest, ResumeCursor,
    StopReason, STALL_TIMEOUT,
};
use super::failure::{AttemptFailure, TransferFailure, TransferSide};
use super::registry::{TransferHandle, TransferRegistry};
use super::retry::SourceFingerprint;
use super::state::TransferEvent;
use super::{ProgressSink, TransferPhase};
use crate::errors::FileError;

/// Log label for the shared attempt orchestration.
const BACKEND: &str = "FTP";

/// Error of one FTP attempt; its `Display` becomes the progress message.
#[derive(Debug, thiserror::Error)]
enum FtpTransferError {
    /// The connection or the protocol failed.
    #[error(transparent)]
    Session(#[from] SessionError),
    /// The attempt's transfer failed, with its typed cause (#9130).
    #[error(transparent)]
    Attempt(#[from] FtpAttemptError),
    /// The stall watchdog gave up on an attempt that moved no data.
    #[error("{0}")]
    Stalled(String),
    /// The finished download could not be moved over its destination.
    #[error("move the download into place: {0}")]
    Promote(std::io::Error),
    /// The finished upload could not be moved over its destination.
    #[error("move the upload into place: {0}")]
    Replace(SessionError),
    /// The destination exists and the user did not confirm replacing it
    /// (#7734).
    #[error("{0}")]
    Refused(String),
}

impl AttemptFailure for FtpTransferError {
    fn failure(&self) -> TransferFailure {
        match self {
            Self::Attempt(e) => e.failure(),
            Self::Promote(e) => TransferFailure::from_io(e, TransferSide::Local),
            Self::Session(_) | Self::Stalled(_) | Self::Replace(_) | Self::Refused(_) => {
                TransferFailure::UNTYPED
            }
        }
    }
}

/// What one probe learnt about both ends of the transfer.
struct Endpoints {
    /// What the server advertised in `FEAT`.
    caps: FtpServerCaps,
    /// Fingerprint of the source (remote for a download, local for an upload).
    source: Option<SourceFingerprint>,
    /// The destination partial (local for a download, remote for an upload).
    partial: PartialProbe,
}

/// Probe both ends of the transfer: the server (capabilities, remote size and
/// mtime) over a throwaway connection, and the local file. Fails only when the
/// server cannot be reached.
///
/// `offset` is the checkpoint the attempt resumes from (`0` = fresh). A
/// crashed transfer's partial usually runs past it (#5611):
///
/// - **download** — the local partial is trimmed back to `offset`, so the gate
///   resumes from the checkpoint (as the other executors do, #5609);
/// - **upload** — FTP has no command to shorten a remote file, and whether a
///   `REST` + `STOR` truncates past the restart point is up to the server. A
///   remote partial past the checkpoint is therefore never resumed: the gate
///   restarts from zero (`STOR` without `REST` replaces the file) and the row
///   says why.
async fn probe_endpoints(
    config: &FtpConfig,
    direction: FtpDirection,
    remote_path: &str,
    local_path: &str,
    offset: u64,
) -> Result<Endpoints, SessionError> {
    let FtpRemoteFile { caps, size, mtime } = probe_remote_file(config, remote_path).await?;
    Ok(match direction {
        FtpDirection::Download => Endpoints {
            caps,
            source: size.map(|size| SourceFingerprint { size, mtime }),
            partial: PartialProbe::measured(local_partial_size(local_path, offset).await),
        },
        FtpDirection::Upload => Endpoints {
            caps,
            source: local_fingerprint(local_path).await,
            partial: trim_remote_partial(size, offset, |_| async { Err(FileError::NotSupported) })
                .await,
        },
    })
}

/// Map the queue's stop decision onto the FTP primitive's.
fn ftp_stop(reason: StopReason) -> ftp::StopReason {
    match reason {
        StopReason::Pause => ftp::StopReason::Pause,
        StopReason::Cancel => ftp::StopReason::Cancel,
    }
}

/// Map the FTP primitive's outcome onto the shared attempt vocabulary.
fn attempt_outcome(outcome: ftp::AttemptOutcome) -> AttemptOutcome {
    match outcome {
        ftp::AttemptOutcome::Completed { transferred } => AttemptOutcome::Completed { transferred },
        ftp::AttemptOutcome::Stopped {
            transferred,
            reason,
        } => AttemptOutcome::Stopped {
            transferred,
            reason: match reason {
                ftp::StopReason::Pause => StopReason::Pause,
                ftp::StopReason::Cancel => StopReason::Cancel,
            },
        },
        ftp::AttemptOutcome::ResumeRejected => AttemptOutcome::ResumeRejected,
    }
}

/// Drop a non-zero resume offset the server cannot honour: it answered `FEAT`
/// without `REST STREAM`, so the attempt restarts from zero instead of sending a
/// `REST` it would refuse. Surfaced in the log and on the row.
fn drop_unsupported_resume(
    cursor: &mut ResumeCursor,
    caps: FtpServerCaps,
    handle: &TransferHandle,
    sink: &ProgressSink,
) {
    if cursor.offset == 0 || caps.may_resume() {
        return;
    }
    info!(
        backend = BACKEND,
        transfer_id = %handle.transfer_id,
        requested = cursor.offset,
        "server does not advertise REST STREAM in FEAT; restarting from zero"
    );
    cursor.offset = 0;
    emit(
        handle,
        sink,
        TransferPhase::Transferring,
        None,
        Some("resume not supported by server; restarting from start".to_string()),
    );
}

/// Run attempts (with auto-retry/backoff) for one Active stint. Keeps the slot
/// across transient retries; returns once the transfer completes, is cancelled,
/// is paused, or exhausts its retry budget. Before every attempt the server is
/// probed and the resume point re-verified.
async fn run_attempts(
    config: &FtpConfig,
    direction: FtpDirection,
    remote: &RemoteDest,
    local: &LocalEnd,
    cursor: &mut ResumeCursor,
    handle: &Arc<TransferHandle>,
    sink: &ProgressSink,
) -> AttemptsResult {
    // A download reads the destination; an upload writes the partial when it
    // is staged (#7299).
    let remote_path = remote.path();
    let mut attempt = 0u32;
    loop {
        if handle.is_cancelled() {
            handle.transition(TransferEvent::Cancel);
            return AttemptsResult::Cancelled;
        }
        attempt += 1;
        handle.set_attempt(attempt);

        // The probe is cancel-aware and bounded (#4672): a dead server cannot
        // park the attempt outside the stall watchdog.
        let probe = probe_endpoints(config, direction, remote_path, local.path(), cursor.offset);
        let probed = match guard_probe(probe, handle, STALL_TIMEOUT).await {
            Probed::Done(probed) => probed.map_err(FtpTransferError::Session),
            Probed::Cancelled => {
                handle.transition(TransferEvent::Cancel);
                return AttemptsResult::Cancelled;
            }
            Probed::TimedOut => Err(FtpTransferError::Stalled(probe_timed_out(
                "probe FTP server",
                STALL_TIMEOUT,
            ))),
        };
        let endpoints = match probed {
            Ok(endpoints) => endpoints,
            Err(e) => {
                if let Some(outcome) =
                    handle_attempt_error(handle, sink, attempt, &e, BACKEND).await
                {
                    return outcome;
                }
                continue;
            }
        };
        drop_unsupported_resume(cursor, endpoints.caps, handle, sink);
        apply_partial_gate(
            cursor,
            handle,
            sink,
            endpoints.source,
            endpoints.partial,
            BACKEND,
        );
        // A download that cannot fit on this computer fails before it writes
        // a byte (#9200).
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
        let attempt_fut = async {
            // A file the user did not confirm replacing (#7734).
            if direction == FtpDirection::Upload {
                if let Some(refusal) = remote.refuse_in_place(handle, offset) {
                    return Err(FtpTransferError::Refused(refusal));
                }
            }
            let outcome = run_attempt(
                config,
                direction,
                remote_path,
                local.path(),
                offset,
                |t| reporter.report(t),
                move || stop_reason(&stop_handle).map(ftp_stop),
            )
            .await
            .map(attempt_outcome)
            .map_err(FtpTransferError::Attempt)?;
            // Only a completed transfer replaces the destination.
            let outcome = local
                .finish(outcome, handle)
                .await
                .map_err(FtpTransferError::Promote)?;
            if let (AttemptOutcome::Completed { .. }, Some((work, dest))) =
                (outcome, remote.rename())
            {
                if handle.no_clobber() && ftp::probe_remote_size(config, dest).await.is_some() {
                    return Err(FtpTransferError::Refused(handle.refuse_existing(dest)));
                }
                ftp::replace_file(config, work, dest)
                    .await
                    .map_err(FtpTransferError::Replace)?;
            }
            Ok(outcome)
        };
        let result = guard_stall(
            attempt_fut,
            &progress,
            handle,
            STALL_TIMEOUT,
            FtpTransferError::Stalled,
        )
        .await;
        cursor.offset = progress.load(Ordering::Relaxed);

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

/// Best-effort cleanup on cancel: either direction removes only what the
/// transfer created — a download its local partial, an upload its remote
/// partial or a destination it created — never a file the user had (#7299).
async fn cleanup_partial(config: &FtpConfig, remote: &RemoteDest, local: &LocalEnd) {
    local.discard().await;
    if let Some(path) = remote.removable() {
        if let Err(e) = ftp::remove_file(config, path).await {
            debug!(error = %e, "could not remove the partial FTP upload (best-effort)");
        }
    }
}

/// How an upload to `remote_path` writes it (#7299): staged when the server
/// renames over an existing file, in place otherwise. Cancel-aware and
/// bounded (#4672); anything unsettled writes in place and keeps what is there.
async fn plan_upload(config: &FtpConfig, remote_path: &str, handle: &TransferHandle) -> RemoteDest {
    let staged = RemoteDest::staged(remote_path, &handle.transfer_id);
    let planned = guard_probe(
        ftp::plan_upload(config, remote_path, staged.path()),
        handle,
        STALL_TIMEOUT,
    )
    .await;
    match planned {
        Probed::Done(ftp::FtpUploadPlan::Staged) => staged,
        Probed::Done(ftp::FtpUploadPlan::InPlace { existed }) => RemoteDest::InPlace {
            dest: remote_path.to_string(),
            existed,
        },
        Probed::Cancelled | Probed::TimedOut => RemoteDest::InPlace {
            dest: remote_path.to_string(),
            existed: true,
        },
    }
}

/// Drive a queued FTP transfer to a terminal state, emitting `transfer-progress`
/// throughout. Consumes the handle registered via
/// [`TransferRegistry::enqueue`]; drops the registry entry on completion.
///
/// `start_offset` seeds the first Active stint's resume offset: `0` for a fresh
/// transfer, the persisted `resume_offset` for a **rehydrated** transfer
/// relaunched after an app restart (#3206). The checkpoint is kept only when the
/// source still matches the persisted size and mtime (see
/// `rehydrate_start_offset`) and the server supports `REST STREAM`; the
/// destination is still byte-verified before the first append.
#[allow(clippy::too_many_arguments)]
pub async fn run_ftp_transfer(
    config: FtpConfig,
    direction: FtpDirection,
    remote_path: String,
    local_path: String,
    handle: Arc<TransferHandle>,
    registry: TransferRegistry,
    sink: ProgressSink,
    start_offset: u64,
) {
    let local = LocalEnd::new(
        direction == FtpDirection::Download,
        &local_path,
        &handle.transfer_id,
    )
    .await;
    let remote = match direction {
        FtpDirection::Upload => plan_upload(&config, &remote_path, &handle).await,
        // A download only reads the remote file.
        FtpDirection::Download => RemoteDest::InPlace {
            dest: remote_path.clone(),
            existed: true,
        },
    };
    handle.set_in_place(direction == FtpDirection::Upload && remote.in_place());
    // Establish the source identity + total up front so progress/ETA are
    // meaningful and a later resume can detect a changed source.
    // The probe is cancel-aware and bounded (#4672): a cancel or a dead server
    // leaves the source unknown and falls through to `drive_transfer`, which
    // settles a cancel exactly once.
    // Offset `0`: only the source is read here, nothing is trimmed.
    let probe = probe_endpoints(&config, direction, &remote_path, local.path(), 0);
    let baseline = match guard_probe(probe, &handle, STALL_TIMEOUT).await {
        Probed::Done(Ok(endpoints)) => endpoints.source,
        Probed::Done(Err(e)) => {
            debug!(error = %e, "FTP probe failed before the transfer; source unknown");
            None
        }
        Probed::Cancelled => None,
        Probed::TimedOut => {
            debug!("FTP probe timed out before the transfer; source unknown");
            None
        }
    };
    let total = baseline.map(|fp| fp.size).unwrap_or(0);
    // A rehydrated transfer's handle was registered with its persisted total.
    let offset = rehydrate_start_offset(start_offset, &handle, baseline, BACKEND);
    handle.set_metrics(offset, total, 0);
    emit(&handle, &sink, TransferPhase::Transferring, None, None);

    let cursor = ResumeCursor {
        offset,
        total,
        baseline,
    };
    let (config, remote, local, handle, sink) = (&config, &remote, &local, &handle, &sink);
    drive_transfer(
        handle,
        &registry,
        sink,
        BACKEND,
        cursor,
        |mut cursor| async move {
            let result =
                run_attempts(config, direction, remote, local, &mut cursor, handle, sink).await;
            (result, cursor)
        },
        || cleanup_partial(config, remote, local),
    )
    .await;
}

#[cfg(test)]
#[path = "ftp_tests.rs"]
mod tests;
