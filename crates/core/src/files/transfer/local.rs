//! Local transfer executor — drives the queue state machine around a chunked
//! host-filesystem copy (#3567).
//!
//! The local counterpart of `super::docker::run_docker_transfer` and
//! `run_sftp_transfer`: the same shared orchestration (`super::attempt`) —
//! per-session slot, throttled progress + ETA, pause/resume, cancel, auto-retry
//! with backoff, the stall watchdog — around a plain `tokio::fs` copy. It backs
//! every user-visible **file** copy on the local disk: copy/paste between local
//! folders, a Save-as of a local file, and an OS drop onto the local pane.
//!
//! **WSL.** A WSL tab browses its distribution through the host's
//! `\\wsl.localhost\<distro>` / `\\wsl$\<distro>` UNC share (the frontend maps
//! the Linux path onto it), so a local ↔ WSL copy is a host-path copy like any
//! other and runs through this executor unchanged — there is no WSL-specific
//! (and so no `cfg(windows)`) code here.
//!
//! **Bounded memory.** The file streams through one [`CHUNK_SIZE`] buffer; it is
//! never loaded whole.
//!
//! **Atomic destination.** Bytes land in a hidden sibling temp file
//! ([`partial_path`]) that is renamed over the destination only once the copy
//! completed and was synced, so a cancelled, paused or failed copy never leaves
//! a half-written file under the destination name — and an existing file at the
//! destination survives a cancel untouched. (Every executor that writes a
//! *local* destination does the same since #7299, through
//! [`crate::files::partial`]. An upload still writes the remote file in place
//! and deletes the partial on cancel: a remote rename is not guaranteed to
//! replace an existing file, or to be available at all.)
//! A cancel removes the temp file; a pause or a permanent failure keeps it so a
//! resume / manual retry can continue from it.
//!
//! **Resume.** A paused or retried copy continues from the bytes already in the
//! temp file, re-verified before **every** attempt by the shared resume gate:
//! the source must still match its size + mtime fingerprint and the temp file
//! must hold a prefix we wrote; any doubt restarts from byte zero.
//!
//! **Metadata.** The temp file is owner-only while its bytes arrive, and the
//! source's permission bits are applied to it before the rename (#7727),
//! matching `std::fs::copy` (which the direct path uses);
//! like `std::fs::copy`, the modification time is not preserved.
//!
//! **Paths that are not valid UTF-8.** `src` and `dest` are addresses: a path
//! that is not valid UTF-8 comes as its raw address (#7853,
//! [`crate::files::raw_path`]) and is decoded into its bytes wherever a file
//! is opened, so such a file gets a queue row, progress and resume like any
//! other. Its partial is built on the destination's bytes.
//!
//! **Direct-copy threshold.** A file at or below [`DIRECT_COPY_MAX_BYTES`] is
//! copied directly (see [`should_queue_local_copy`]): it finishes faster than a
//! queue row could render, so tracking it would only add noise. A directory is
//! split file by file by [`super::local_folder`] (#3605): its large files are
//! queued here, everything else is copied directly.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use tracing::debug;

use crate::files::copy::{run_chunked_copy, ChunkedCopyOutcome, CopyPhase};

use crate::files::raw_path::{address_of, display_path};

use super::attempt::{
    apply_resume_gate, close_writer, drive_transfer, emit, guard_stall, local_fingerprint,
    local_fs_path, local_partial_size, map_copy_outcome, open_local_dest, open_local_read,
    refuse_short_local_space, rehydrate_start_offset, settle_attempt, stop_reason, AttemptOutcome,
    AttemptsResult, ProgressReporter, ResumeCursor, StopReason, STALL_TIMEOUT,
};
use super::failure::{AttemptFailure, TransferFailure, TransferSide};
use super::registry::{TransferHandle, TransferRegistry};
use super::state::TransferEvent;
use super::{ProgressSink, TransferPhase, CHUNK_SIZE};

/// Log label for the shared attempt orchestration.
const BACKEND: &str = "Local";

/// The reserved session id local copies are queued under: they have no live
/// session, but the registry schedules concurrency per session id and the
/// persisted queue records one, so every local copy shares this one.
pub const LOCAL_TRANSFER_SESSION: &str = "local";

/// Largest file (in bytes) that is copied directly rather than through the
/// transfer queue: 8 MiB — 32 copy chunks, well under a second on any local
/// disk (and typically well under one on a WSL share), so a queue row would
/// flash and vanish. Anything bigger gets progress, pause/resume, cancel and
/// retry.
pub const DIRECT_COPY_MAX_BYTES: u64 = 8 * 1024 * 1024;

/// Whether a local file copy of `size` bytes should run through the transfer
/// queue (`true`) or be copied directly (`false`). Pure.
pub fn should_queue_local_copy(size: u64) -> bool {
    size > DIRECT_COPY_MAX_BYTES
}

/// Core-internal error type for the local executor. It never escapes (the
/// public executor returns `()`); its `Display` becomes the progress message.
/// Both ends are on this computer, so a typed cause names the local side
/// (#9130).
#[derive(Debug, thiserror::Error)]
#[error("Local copy error: {message}")]
struct LocalTransferError {
    message: String,
    failure: TransferFailure,
}

impl LocalTransferError {
    /// An error of unknown cause.
    fn untyped(message: String) -> Self {
        Self {
            message,
            failure: TransferFailure::UNTYPED,
        }
    }

    /// A failed file operation `what`, typed by its I/O kind.
    fn io(what: &str, e: &std::io::Error) -> Self {
        Self {
            message: format!("{what}: {e}"),
            failure: TransferFailure::from_io(e, TransferSide::Local),
        }
    }
}

impl AttemptFailure for LocalTransferError {
    fn failure(&self) -> TransferFailure {
        self.failure
    }
}

/// Map a chunked-copy phase error, preserving the text.
fn copy_error(phase: CopyPhase, e: std::io::Error) -> LocalTransferError {
    let what = match phase {
        CopyPhase::Read => "read failed",
        CopyPhase::Write => "write failed",
        CopyPhase::Flush => "flush failed",
    };
    LocalTransferError::io(what, &e)
}

/// The hidden sibling temp file a copy to `dest` writes into before the final
/// rename. Pure.
///
/// Lives in the destination's own directory (so the rename never crosses a
/// filesystem) and carries a tag from `transfer_id`, so two copies to the same
/// name never share a temp file while a relaunched transfer (same id) finds its
/// own partial again. A raw address `dest` (#7853) gets a partial beside the
/// path it names, built on its bytes.
pub fn partial_path(dest: &str, transfer_id: &str) -> PathBuf {
    crate::files::partial::partial_path(&fs_path_or_as_is(dest), transfer_id)
}

/// The filesystem path `path` stands for; a raw address that does not decode
/// stays as given, so opening it fails instead of naming another file.
fn fs_path_or_as_is(path: &str) -> PathBuf {
    local_fs_path(path).unwrap_or_else(|_| PathBuf::from(path))
}

/// Make sure the destination's parent directory exists (as `copy_sync` does).
async fn ensure_parent(path: &Path) -> std::io::Result<()> {
    match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => tokio::fs::create_dir_all(parent).await,
        _ => Ok(()),
    }
}

/// Promote a completed temp file to the destination: sync it, give it the
/// source's permission bits, and atomically rename it over `dest`.
///
/// A copy that must not replace an existing file (#7743) refuses a `dest`
/// that is there by then — also one spelled in another case in a folder
/// that does not tell names apart by case — and records the refusal on
/// `handle`, so it is not retried.
async fn finalize(
    src: &str,
    part: &Path,
    dest: &str,
    handle: &TransferHandle,
) -> Result<(), LocalTransferError> {
    let io = |what: &str, e: std::io::Error| LocalTransferError::io(what, &e);
    let file = tokio::fs::OpenOptions::new()
        .write(true)
        .open(part)
        .await
        .map_err(|e| io("reopen temp file", e))?;
    file.sync_all().await.map_err(|e| io("sync temp file", e))?;
    drop(file);
    let src = local_fs_path(src).map_err(|e| io("read source permissions", e))?;
    let dest_path = local_fs_path(dest).map_err(|e| io("move temp file into place", e))?;
    let perms = tokio::fs::metadata(src)
        .await
        .map_err(|e| io("read source permissions", e))?
        .permissions();
    tokio::fs::set_permissions(part, perms)
        .await
        .map_err(|e| io("apply source permissions", e))?;
    if !handle.no_clobber() {
        return tokio::fs::rename(part, &dest_path)
            .await
            .map_err(|e| io("move temp file into place", e));
    }
    crate::files::partial::promote_new(part, &dest_path)
        .await
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                LocalTransferError::untyped(handle.refuse_existing(&display_path(dest)))
            } else {
                io("move temp file into place", e)
            }
        })
}

/// Run one copy attempt from `offset` into the temp file `part`, renaming it
/// over `dest` when the source reaches EOF.
async fn copy_attempt<P, S>(
    src: &str,
    part: &Path,
    dest: &str,
    handle: &TransferHandle,
    offset: u64,
    on_progress: P,
    should_stop: S,
) -> Result<AttemptOutcome, LocalTransferError>
where
    P: FnMut(u64) + Send,
    S: Fn() -> Option<StopReason> + Send,
{
    let mut reader = open_local_read(src, offset)
        .await
        .map_err(|e| LocalTransferError::io("open source", &e))?;
    ensure_parent(part)
        .await
        .map_err(|e| LocalTransferError::io("create destination folder", &e))?;
    // Owner-only while the bytes arrive; `finalize` gives it the source's
    // bits (#7727).
    if offset == 0 {
        super::mode::make_local_private(part)
            .await
            .map_err(|e| LocalTransferError::io("create temp file", &e))?;
    }
    // The partial's own address: its folder may not be valid UTF-8 (#7853).
    let mut writer = open_local_dest(&address_of(part), offset)
        .await
        .map_err(|e| {
            // A partial that vanished is re-verified on the next attempt.
            if offset > 0 {
                LocalTransferError::untyped(format!("open temp file: {e}"))
            } else {
                LocalTransferError::io("open temp file", &e)
            }
        })?;
    let outcome = run_chunked_copy(
        &mut reader,
        &mut writer,
        CHUNK_SIZE,
        offset,
        should_stop,
        on_progress,
        copy_error,
    )
    .await?;
    close_writer(&mut writer, &outcome)
        .await
        .map_err(|e| LocalTransferError::io("close temp file", &e))?;
    drop(writer);
    if matches!(outcome, ChunkedCopyOutcome::Completed { .. }) {
        finalize(src, part, dest, handle).await?;
    }
    Ok(map_copy_outcome(outcome))
}

/// Re-verify the resume point before an attempt via the shared gate, over a
/// freshly-read source fingerprint and temp-file size.
async fn gate_resume(
    src: &str,
    part: &Path,
    cursor: &mut ResumeCursor,
    handle: &TransferHandle,
    sink: &ProgressSink,
) {
    let current = local_fingerprint(src).await;
    let present = if cursor.offset == 0 {
        None
    } else {
        local_partial_size(&address_of(part), cursor.offset).await
    };
    apply_resume_gate(cursor, handle, sink, current, present, BACKEND);
}

/// Run a single attempt from `cursor.offset` under the stall watchdog,
/// advancing the cursor to the bytes it reached.
async fn run_one(
    src: &str,
    part: &Path,
    dest: &str,
    cursor: &mut ResumeCursor,
    handle: &Arc<TransferHandle>,
    sink: &ProgressSink,
) -> Result<AttemptOutcome, LocalTransferError> {
    let progress = Arc::new(AtomicU64::new(cursor.offset));
    let mut reporter = ProgressReporter::new(
        handle.clone(),
        sink.clone(),
        cursor.total,
        progress.clone(),
        cursor.offset,
    );
    let stop_handle = handle.clone();
    let attempt = copy_attempt(
        src,
        part,
        dest,
        handle,
        cursor.offset,
        |t| reporter.report(t),
        move || stop_reason(&stop_handle),
    );
    let result = guard_stall(
        attempt,
        &progress,
        handle,
        STALL_TIMEOUT,
        LocalTransferError::untyped,
    )
    .await;
    cursor.offset = progress.load(Ordering::Relaxed);
    result
}

/// Run attempts (with auto-retry/backoff) for one Active stint.
async fn run_attempts(
    src: &str,
    part: &Path,
    dest: &str,
    cursor: &mut ResumeCursor,
    handle: &Arc<TransferHandle>,
    sink: &ProgressSink,
) -> AttemptsResult {
    let mut attempt = 0u32;
    loop {
        if handle.is_cancelled() {
            handle.transition(TransferEvent::Cancel);
            return AttemptsResult::Cancelled;
        }
        attempt += 1;
        handle.set_attempt(attempt);
        gate_resume(src, part, cursor, handle, sink).await;
        // A copy that cannot fit on its disk fails before it writes a byte
        // (#9200).
        if let Some(outcome) = refuse_short_local_space(
            Some(part.to_path_buf()),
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
        let result = run_one(src, part, dest, cursor, handle, sink).await;
        if let Some(outcome) =
            settle_attempt(result, cursor, &mut attempt, handle, sink, BACKEND, "disk").await
        {
            return outcome;
        }
    }
}

/// Best-effort removal of the temp file on cancel. The destination name is
/// never touched: it still holds whatever was there before the copy started.
async fn cleanup_partial(part: &Path) {
    match tokio::fs::remove_file(part).await {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => debug!(error = %e, "could not remove partial local copy (best-effort)"),
    }
}

/// Drive a queued local file copy `src` → `dest` to a terminal state on the
/// rich queue model, emitting `transfer-progress` throughout
/// (#3567).
///
/// Consumes the handle registered via [`TransferRegistry::enqueue`] (under
/// [`LOCAL_TRANSFER_SESSION`]); drops the registry entry on completion, so the
/// generic `transfer_pause` / `resume` / `retry` / `cancel` commands work
/// exactly as for SFTP, FTP and Docker.
///
/// `start_offset` seeds the first stint's resume offset (`0` for a fresh copy;
/// a relaunched checkpoint passes its persisted offset). It is still verified
/// against the temp file before any append.
pub async fn run_local_transfer(
    src: String,
    dest: String,
    handle: Arc<TransferHandle>,
    registry: TransferRegistry,
    sink: ProgressSink,
    start_offset: u64,
) {
    let part = partial_path(&dest, &handle.transfer_id);
    let baseline = local_fingerprint(&src).await;
    let total = baseline.map(|fp| fp.size).unwrap_or_default();
    let offset = rehydrate_start_offset(start_offset, &handle, baseline, BACKEND);
    handle.set_metrics(offset, total, 0);
    emit(&handle, &sink, TransferPhase::Transferring, None, None);

    let cursor = ResumeCursor {
        offset,
        total,
        baseline,
    };
    let (src, part, dest, handle, sink) = (&src, &part, &dest, &handle, &sink);
    drive_transfer(
        handle,
        &registry,
        sink,
        BACKEND,
        cursor,
        |mut cursor| async move {
            let result = run_attempts(src, part, dest, &mut cursor, handle, sink).await;
            (result, cursor)
        },
        || cleanup_partial(part),
    )
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::transfer::{TransferDirection, TransferProgress, TransferStateTag};
    use std::sync::atomic::AtomicUsize;
    use std::sync::Mutex;

    /// Deterministic, non-repeating-per-chunk test content.
    fn content(len: usize) -> Vec<u8> {
        (0..len).map(|i| (i % 251) as u8).collect()
    }

    fn s(p: &Path) -> String {
        p.to_string_lossy().into_owned()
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

    fn enqueue(reg: &TransferRegistry, id: &str, dest: &str, total: u64) -> Arc<TransferHandle> {
        reg.enqueue(
            id,
            LOCAL_TRANSFER_SESSION,
            TransferDirection::Download,
            "f",
            dest,
            total,
        )
    }

    /// A handle for a copy that may replace its destination.
    fn replacing() -> Arc<TransferHandle> {
        enqueue(&TransferRegistry::new(), "attempt", "dest", 0)
    }

    #[test]
    fn threshold_keeps_small_files_direct() {
        assert!(!should_queue_local_copy(0));
        assert!(!should_queue_local_copy(DIRECT_COPY_MAX_BYTES));
        assert!(should_queue_local_copy(DIRECT_COPY_MAX_BYTES + 1));
    }

    #[test]
    fn partial_path_is_a_hidden_tagged_sibling() {
        let p = partial_path("/data/out/big.iso", "3f2a-9b1c-77de-0000");
        assert_eq!(p, Path::new("/data/out/.big.iso.3f2a9b1c.termihub-part"));
        // Windows / WSL UNC paths as the frontend passes them (forward slashes).
        let p = partial_path("//wsl$/Ubuntu/home/u/a.bin", "abcdef123456");
        assert_eq!(
            p,
            Path::new("//wsl$/Ubuntu/home/u/.a.bin.abcdef12.termihub-part")
        );
    }

    #[test]
    fn partial_path_of_a_raw_address_is_built_on_its_bytes() {
        use crate::files::raw_path::{address_of_bytes, raw_bytes};
        let dest = address_of_bytes(b"/data/caf\xE9/big.iso");
        let part = partial_path(&dest, "3f2a-9b1c-77de-0000");
        // `address_of` gives the partial's bytes back, so they are compared
        // without asking the OS.
        let part_address = address_of(&part);
        if cfg!(unix) {
            assert_eq!(
                raw_bytes(&part_address).as_deref(),
                Some(&b"/data/caf\xE9/.big.iso.3f2a9b1c.termihub-part"[..])
            );
        } else {
            // Off Unix a raw address decodes to nothing: it stays as given,
            // and opening it fails.
            assert!(part.to_string_lossy().contains("termihub-part"));
        }
    }

    #[test]
    fn copy_error_names_the_phase() {
        let e = copy_error(CopyPhase::Read, std::io::Error::other("eio"));
        assert_eq!(e.to_string(), "Local copy error: read failed: eio");
    }

    /// A local copy's failure is typed on this computer (#9130).
    #[test]
    fn local_errors_are_typed_by_their_io_kind() {
        use crate::errors::FileErrorKind;
        use std::io::{Error, ErrorKind as K};
        for (io, kind) in [
            (K::PermissionDenied, FileErrorKind::PermissionDenied),
            (K::NotFound, FileErrorKind::NotFound),
            (K::StorageFull, FileErrorKind::DiskFull),
        ] {
            let e = copy_error(CopyPhase::Write, Error::new(io, "x"));
            assert_eq!(
                e.failure(),
                TransferFailure::new(kind, TransferSide::Local),
                "{io:?}"
            );
            let opened = LocalTransferError::io("open source", &Error::new(io, "x"));
            assert_eq!(opened.failure().kind, kind);
        }
        assert_eq!(
            LocalTransferError::untyped("stalled".into()).failure(),
            TransferFailure::UNTYPED
        );
    }

    #[tokio::test]
    async fn attempt_copies_in_chunks_and_renames_on_completion() {
        let dir = tempfile::tempdir().expect("tempdir");
        let data = content(CHUNK_SIZE * 3 + 17);
        let src = dir.path().join("src.bin");
        std::fs::write(&src, &data).expect("write");
        let dest = dir.path().join("nested/dst.bin");
        let part = partial_path(&s(&dest), "t1");

        let mut reports = Vec::new();
        let outcome = copy_attempt(
            &s(&src),
            &part,
            &s(&dest),
            &replacing(),
            0,
            |t| reports.push(t),
            || None,
        )
        .await
        .expect("copy");

        assert_eq!(
            outcome,
            AttemptOutcome::Completed {
                transferred: data.len() as u64
            }
        );
        // One progress report per chunk → the copy really was chunked.
        assert_eq!(reports.len(), 4);
        assert_eq!(std::fs::read(&dest).expect("read"), data);
        assert!(!part.exists(), "temp file must be renamed away");
    }

    #[tokio::test]
    async fn stopped_attempt_never_touches_the_destination_and_resumes_from_offset() {
        let dir = tempfile::tempdir().expect("tempdir");
        let data = content(CHUNK_SIZE * 4);
        let src = dir.path().join("src.bin");
        std::fs::write(&src, &data).expect("write");
        let dest = dir.path().join("dst.bin");
        std::fs::write(&dest, b"previous contents").expect("seed dest");
        let part = partial_path(&s(&dest), "t2");

        // Pause after two chunks.
        let chunks = AtomicUsize::new(0);
        let outcome = copy_attempt(
            &s(&src),
            &part,
            &s(&dest),
            &replacing(),
            0,
            |_| {
                chunks.fetch_add(1, Ordering::SeqCst);
            },
            || (chunks.load(Ordering::SeqCst) >= 2).then_some(StopReason::Pause),
        )
        .await
        .expect("copy");
        let reached = (CHUNK_SIZE * 2) as u64;
        assert_eq!(
            outcome,
            AttemptOutcome::Stopped {
                transferred: reached,
                reason: StopReason::Pause,
            }
        );
        // The destination name still holds the old file; the partial is aside.
        assert_eq!(std::fs::read(&dest).expect("read"), b"previous contents");
        assert_eq!(std::fs::metadata(&part).expect("part").len(), reached);

        // Resume from the offset: only the tail is copied.
        let mut reports = Vec::new();
        let outcome = copy_attempt(
            &s(&src),
            &part,
            &s(&dest),
            &replacing(),
            reached,
            |t| reports.push(t),
            || None,
        )
        .await
        .expect("resume");
        assert_eq!(
            outcome,
            AttemptOutcome::Completed {
                transferred: data.len() as u64
            }
        );
        assert_eq!(reports.first().copied(), Some(reached + CHUNK_SIZE as u64));
        assert_eq!(std::fs::read(&dest).expect("read"), data);
        assert!(!part.exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn completed_copy_carries_the_source_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().expect("tempdir");
        let src = dir.path().join("run.sh");
        std::fs::write(&src, b"#!/bin/sh\n").expect("write");
        std::fs::set_permissions(&src, std::fs::Permissions::from_mode(0o750)).expect("chmod");
        let dest = dir.path().join("copy.sh");
        let part = partial_path(&s(&dest), "t3");
        copy_attempt(&s(&src), &part, &s(&dest), &replacing(), 0, |_| {}, || None)
            .await
            .expect("copy");
        let mode = std::fs::metadata(&dest).expect("meta").permissions().mode();
        assert_eq!(mode & 0o777, 0o750);
    }

    #[tokio::test]
    async fn executor_completes_and_emits_done() {
        let dir = tempfile::tempdir().expect("tempdir");
        let data = content(CHUNK_SIZE * 2 + 5);
        let src = dir.path().join("src.bin");
        std::fs::write(&src, &data).expect("write");
        let dest = dir.path().join("out/dst.bin");
        let reg = TransferRegistry::new();
        let handle = enqueue(&reg, "done-1", &s(&dest), 0);
        let (sink, phases) = recording_sink();

        run_local_transfer(s(&src), s(&dest), handle.clone(), reg.clone(), sink, 0).await;

        assert_eq!(std::fs::read(&dest).expect("read"), data);
        assert_eq!(handle.state().tag(), TransferStateTag::Completed);
        assert_eq!(handle.snapshot().transferred, data.len() as u64);
        assert_eq!(
            phases.lock().expect("lock").last(),
            Some(&TransferPhase::Done)
        );
        assert!(reg.get("done-1").is_none(), "registry entry dropped");
        assert!(!partial_path(&s(&dest), "done-1").exists());
    }

    #[tokio::test]
    async fn executor_cancel_removes_the_partial_and_keeps_the_destination() {
        let dir = tempfile::tempdir().expect("tempdir");
        let src = dir.path().join("src.bin");
        std::fs::write(&src, content(CHUNK_SIZE * 2)).expect("write");
        let dest = dir.path().join("dst.bin");
        std::fs::write(&dest, b"keep me").expect("seed dest");
        let reg = TransferRegistry::new();
        let handle = enqueue(&reg, "cancel-1", &s(&dest), 0);
        let part = partial_path(&s(&dest), "cancel-1");
        // A partial from an earlier stint that the cancel must clean up.
        std::fs::write(&part, b"partial").expect("seed part");

        // Pause at the first chunk boundary, then cancel while paused.
        assert!(reg.pause("cancel-1"));
        let (sink, phases) = recording_sink();
        let task = tokio::spawn(run_local_transfer(
            s(&src),
            s(&dest),
            handle.clone(),
            reg.clone(),
            sink,
            0,
        ));
        wait_for(|| handle.state().tag() == TransferStateTag::Paused).await;
        assert!(reg.cancel("cancel-1"));
        task.await.expect("join");

        assert_eq!(handle.state().tag(), TransferStateTag::Cancelled);
        assert!(!part.exists(), "partial removed on cancel");
        assert_eq!(std::fs::read(&dest).expect("read"), b"keep me");
        assert_eq!(
            phases.lock().expect("lock").last(),
            Some(&TransferPhase::Cancelled)
        );
    }

    #[tokio::test]
    async fn executor_pause_then_resume_completes() {
        let dir = tempfile::tempdir().expect("tempdir");
        let data = content(CHUNK_SIZE * 3);
        let src = dir.path().join("src.bin");
        std::fs::write(&src, &data).expect("write");
        let dest = dir.path().join("dst.bin");
        let reg = TransferRegistry::new();
        let handle = enqueue(&reg, "pause-1", &s(&dest), 0);

        assert!(reg.pause("pause-1"));
        let (sink, _) = recording_sink();
        let task = tokio::spawn(run_local_transfer(
            s(&src),
            s(&dest),
            handle.clone(),
            reg.clone(),
            sink,
            0,
        ));
        wait_for(|| handle.state().tag() == TransferStateTag::Paused).await;
        assert!(!dest.exists(), "nothing at the destination while paused");
        assert!(reg.resume("pause-1"));
        task.await.expect("join");

        assert_eq!(handle.state().tag(), TransferStateTag::Completed);
        assert_eq!(std::fs::read(&dest).expect("read"), data);
    }

    #[tokio::test]
    async fn executor_resumes_a_relaunched_checkpoint_from_its_partial() {
        let dir = tempfile::tempdir().expect("tempdir");
        let data = content(CHUNK_SIZE * 2);
        let src = dir.path().join("src.bin");
        std::fs::write(&src, &data).expect("write");
        let dest = dir.path().join("dst.bin");
        let reg = TransferRegistry::new();
        let total = data.len() as u64;
        let handle = enqueue(&reg, "relaunch-1", &s(&dest), total);
        // A marker prefix proves the copy appended to the partial instead of
        // restarting (a real partial would hold the source's own bytes).
        let offset = 1000u64;
        std::fs::write(partial_path(&s(&dest), "relaunch-1"), vec![b'X'; 1000]).expect("part");

        let (sink, _) = recording_sink();
        run_local_transfer(s(&src), s(&dest), handle, reg, sink, offset).await;

        let out = std::fs::read(&dest).expect("read");
        assert_eq!(out.len(), data.len());
        assert!(out[..1000].iter().all(|&b| b == b'X'));
        assert_eq!(&out[1000..], &data[1000..]);
    }

    #[tokio::test]
    async fn executor_restarts_when_the_source_changed_since_the_checkpoint() {
        let dir = tempfile::tempdir().expect("tempdir");
        let data = content(CHUNK_SIZE + 3);
        let src = dir.path().join("src.bin");
        std::fs::write(&src, &data).expect("write");
        let dest = dir.path().join("dst.bin");
        let reg = TransferRegistry::new();
        // The persisted total no longer matches the source's size.
        let handle = enqueue(&reg, "changed-1", &s(&dest), 42);
        std::fs::write(partial_path(&s(&dest), "changed-1"), vec![b'X'; 1000]).expect("part");

        let (sink, _) = recording_sink();
        run_local_transfer(s(&src), s(&dest), handle, reg, sink, 1000).await;

        assert_eq!(std::fs::read(&dest).expect("read"), data);
    }

    /// A copy larger than its disk's free space fails at once with the typed
    /// `disk_full` on the local side, before a byte is written (#9200). The
    /// source is a sparse file, so it claims more than any disk holds while
    /// taking no space; Unix only, as NTFS reserves a file's length.
    #[cfg(unix)]
    #[tokio::test]
    async fn executor_refuses_a_copy_that_cannot_fit_with_disk_full() {
        let dir = tempfile::tempdir().expect("tempdir");
        let src = dir.path().join("huge.bin");
        // 15 TiB: within ext4's and APFS's largest file, past any free space.
        std::fs::File::create(&src)
            .and_then(|f| f.set_len(15 << 40))
            .expect("sparse source");
        let dest = dir.path().join("dst.bin");
        let reg = TransferRegistry::new();
        let handle = enqueue(&reg, "full-1", &s(&dest), 0);
        let events = Arc::new(Mutex::new(Vec::new()));
        let rec = events.clone();
        let sink: ProgressSink = Arc::new(move |p: &TransferProgress| {
            rec.lock()
                .expect("lock")
                .push((p.phase, p.code, p.side, p.attempt));
        });
        let task = tokio::spawn(run_local_transfer(
            s(&src),
            s(&dest),
            handle.clone(),
            reg.clone(),
            sink,
            0,
        ));
        wait_for(|| handle.state().tag() == TransferStateTag::Failed).await;
        // A failed transfer waits for a manual retry; cancel ends it.
        assert!(reg.cancel("full-1"));
        task.await.expect("join");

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
        assert!(!partial_path(&s(&dest), "full-1").exists(), "no partial");
        assert!(!dest.exists());
    }

    #[tokio::test]
    async fn executor_fails_permanently_on_a_missing_source_without_a_destination() {
        let dir = tempfile::tempdir().expect("tempdir");
        let src = dir.path().join("missing.bin");
        let dest = dir.path().join("dst.bin");
        let reg = TransferRegistry::new();
        let handle = enqueue(&reg, "missing-1", &s(&dest), 0);
        let (sink, phases) = recording_sink();
        let task = tokio::spawn(run_local_transfer(
            s(&src),
            s(&dest),
            handle.clone(),
            reg.clone(),
            sink,
            0,
        ));
        // Retryable failures back off first; the Error phase marks the
        // permanent one, after the retry budget is spent.
        wait_for(|| phases.lock().expect("lock").contains(&TransferPhase::Error)).await;
        assert_eq!(handle.state().tag(), TransferStateTag::Failed);
        assert!(!dest.exists());
        // A failed transfer waits for a manual retry; cancel ends it.
        assert!(reg.cancel("missing-1"));
        task.await.expect("join");
        assert_eq!(handle.state().tag(), TransferStateTag::Cancelled);
    }

    /// A path whose name is not valid UTF-8, given to the executor as its raw
    /// address (#7853). Linux only: APFS refuses such a name.
    #[cfg(target_os = "linux")]
    fn raw_child(dir: &Path, name: &[u8]) -> (PathBuf, String) {
        use std::os::unix::ffi::OsStrExt;
        let path = dir.join(std::ffi::OsStr::from_bytes(name));
        let address = address_of(&path);
        assert!(crate::files::raw_path::is_raw_address(&address));
        (path, address)
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn executor_copies_a_raw_named_file_by_its_bytes() {
        let dir = tempfile::tempdir().expect("tempdir");
        let data = content(CHUNK_SIZE * 2 + 9);
        let (src, src_address) = raw_child(dir.path(), b"caf\xE9.bin");
        std::fs::write(&src, &data).expect("write");
        // Its lossy twin must stay untouched.
        let twin = dir.path().join("caf\u{FFFD}.copy.bin");
        std::fs::write(&twin, b"twin").expect("twin");
        let (dest, dest_address) = raw_child(dir.path(), b"caf\xE9.copy.bin");
        let reg = TransferRegistry::new();
        let handle = enqueue(&reg, "raw-1", &dest_address, 0);
        let (sink, phases) = recording_sink();

        run_local_transfer(
            src_address,
            dest_address.clone(),
            handle.clone(),
            reg,
            sink,
            0,
        )
        .await;

        assert_eq!(handle.state().tag(), TransferStateTag::Completed);
        assert_eq!(std::fs::read(&dest).expect("read"), data);
        assert_eq!(std::fs::read(&twin).expect("twin"), b"twin");
        assert!(!partial_path(&dest_address, "raw-1").exists());
        assert_eq!(
            phases.lock().expect("lock").last(),
            Some(&TransferPhase::Done)
        );
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn executor_resumes_a_raw_named_copy_from_its_partial() {
        let dir = tempfile::tempdir().expect("tempdir");
        let data = content(CHUNK_SIZE * 2);
        let (src, src_address) = raw_child(dir.path(), b"src\xFF.bin");
        std::fs::write(&src, &data).expect("write");
        let (folder, _) = raw_child(dir.path(), b"out\xFE");
        std::fs::create_dir(&folder).expect("mkdir");
        let (dest, dest_address) = raw_child(&folder, b"dst.bin");
        let reg = TransferRegistry::new();
        let handle = enqueue(&reg, "raw-2", &dest_address, data.len() as u64);
        // The partial sits in the raw folder, beside the destination.
        let part = partial_path(&dest_address, "raw-2");
        assert_eq!(part.parent(), Some(folder.as_path()));
        std::fs::write(&part, vec![b'X'; 1000]).expect("part");

        let (sink, _) = recording_sink();
        run_local_transfer(src_address, dest_address, handle, reg, sink, 1000).await;

        let out = std::fs::read(&dest).expect("read");
        assert!(
            out[..1000].iter().all(|&b| b == b'X'),
            "appended to the partial"
        );
        assert_eq!(&out[1000..], &data[1000..]);
    }

    /// Poll `cond` (yielding to the executor) until it holds, bounded.
    async fn wait_for(cond: impl Fn() -> bool) {
        for _ in 0..20_000 {
            if cond() {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(1)).await;
        }
        panic!("condition not reached");
    }
}

/// A copy the user did not confirm as a Replace (#7743).
#[cfg(test)]
#[path = "local_no_clobber_tests.rs"]
mod no_clobber_tests;
