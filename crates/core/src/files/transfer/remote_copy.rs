//! Remote→remote copy executor — streams a file from one session straight into
//! another **through the desktop**, with no local staging file, as ONE tracked
//! transfer (generalised by #3586).
//!
//! Either end can be an SFTP session (a dedicated channel per attempt), a
//! Docker session (a streaming `docker exec` per attempt) or a ranged session
//! (an agent-hosted session moved in 256 KiB offset-addressed slices, #4115),
//! so any pairing of them — including agent→agent — runs the same way. The copy
//! rides the shared attempt orchestration of the other offset-resuming
//! executors (`super::attempt`): a per-session slot, throttled progress + ETA,
//! pause/resume, cancel (which removes only what the copy created), auto-retry
//! with backoff, and the stall watchdog. Memory stays bounded to one copy
//! chunk; the file is never loaded whole.
//!
//! **Resume.** Before **every** attempt the resume point is re-verified over
//! that attempt's own access to each end (`apply_partial_gate`): the source must
//! still match the size + mtime fingerprint captured when its bytes were read,
//! and the destination must hold a prefix we wrote. A destination partial that
//! runs past the checkpoint (a crash kept writing after the last persisted
//! one) is first trimmed back to it through the destination end's truncate
//! (SFTP `setstat` size, a container's `truncate`/`dd`, a ranged end's
//! `RangedTransferTarget::truncate`), so a relaunched copy resumes from the
//! checkpoint (#5737); an end that cannot trim restarts from zero and the row
//! says why. An end that cannot verify
//! or continue a partial (a container without `tail`/`stat` or `wc`, a server
//! refusing the seek/append open) restarts the copy from byte zero and says
//! why. A copy **relaunched** after an app restart keeps its checkpoint only
//! while the source still has the persisted size and mtime (#3572, #3847).
//!
//! FTP endpoints are not supported here: the FTP executor pairs a remote file
//! with a local one inside one attempt and exposes no standalone streaming
//! reader/writer, so a copy involving FTP keeps the byte-based fallback.

use std::io;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use tokio::io::{AsyncRead, AsyncWrite};
use tracing::{debug, warn};

use crate::errors::{FileError, FileErrorKind};
use crate::files::copy::{run_chunked_copy, ChunkedCopyOutcome, CopyPhase};
use crate::files::paste_guard::{check_across, AcrossEnd, PathResolver};
use crate::files::shared_fs::{sharing, FilesystemHint, FilesystemId, Sharing};

use super::attempt::{
    apply_partial_gate, drive_transfer, emit, guard_probe, guard_stall, handle_attempt_error,
    map_copy_outcome, probe_timed_out, rehydrate_start_offset, settle_attempt, stop_reason,
    trim_remote_partial, AttemptOutcome, AttemptsResult, PartialProbe, Probed, ProgressReporter,
    RemoteDest, ResumeCursor, StopReason, RELEASE_TIMEOUT, STALL_TIMEOUT,
};
use super::failure::{AttemptFailure, TransferFailure, TransferSide};
#[cfg(feature = "local-transfer")]
use super::ranged::RangedTransferTarget;
use super::registry::{TransferHandle, TransferRegistry};
use super::retry::rewind_unacked;
use super::state::TransferEvent;
use super::{ProgressSink, SourceFingerprint, TransferPhase, CHUNK_SIZE};

#[path = "remote_copy_endpoints.rs"]
mod endpoints;

#[cfg(feature = "docker")]
use crate::backends::docker::DockerTransferTarget;
#[cfg(feature = "ssh")]
use crate::backends::ssh::SftpFileBrowser;

/// Log label for the shared attempt orchestration.
const BACKEND: &str = "remote-to-remote";

/// Resume protocol for streaming transfers.
///
/// **Maintainer default: [`DEFAULT_RESUME_MODE`] = [`ResumeMode::Resume`].**
/// A resumed transfer byte-verifies the destination and continues from the
/// offset; if an end rejects the seek/append open it transparently restarts
/// from zero and surfaces which path was taken. Flip [`DEFAULT_RESUME_MODE`] to
/// [`ResumeMode::RestartOnly`] to always restart from zero (never attempt an
/// offset-resume) — e.g. against a server known to mishandle random-access I/O.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ResumeMode {
    /// Byte-verified offset-resume with automatic restart-from-zero fallback.
    #[default]
    Resume,
    /// Always restart from byte zero on resume/retry.
    RestartOnly,
}

/// The maintainer-selectable default resume protocol. See
/// [`ResumeMode`].
pub const DEFAULT_RESUME_MODE: ResumeMode = ResumeMode::Resume;

/// One end of a remote→remote copy.
pub enum RemoteCopyEndpoint {
    /// An SFTP-backed session: each attempt opens its own dedicated channel.
    #[cfg(feature = "ssh")]
    Sftp(Arc<SftpFileBrowser>),
    /// A Docker-backed session: each attempt streams through its own exec.
    #[cfg(feature = "docker")]
    Docker(DockerTransferTarget),
    /// A session reached through offset-addressed slices — an agent-hosted
    /// session whose agent serves `fileRanges` (#4115): one 256 KiB
    /// `read_range` / `write_range` request per chunk.
    #[cfg(feature = "local-transfer")]
    Ranged(Arc<dyn RangedTransferTarget>),
}

impl RemoteCopyEndpoint {
    fn into_endpoint(self) -> Arc<dyn CopyEndpoint> {
        match self {
            #[cfg(feature = "ssh")]
            RemoteCopyEndpoint::Sftp(browser) => Arc::new(endpoints::SftpEndpoint::new(browser)),
            #[cfg(feature = "docker")]
            RemoteCopyEndpoint::Docker(target) => Arc::new(endpoints::DockerEndpoint::new(target)),
            #[cfg(feature = "local-transfer")]
            RemoteCopyEndpoint::Ranged(target) => Arc::new(endpoints::RangedEndpoint::new(target)),
        }
    }
}

impl RemoteCopyEndpoint {
    /// How this end resolves a path to its real spelling (#5330): the SFTP
    /// server's `realpath`, the container's `readlink -f`, or a ranged
    /// (agent-hosted) end's own `RangedTransferTarget::realpath`
    /// with the lexical check as the floor (#5333).
    pub fn path_resolver(&self) -> PathResolver {
        match self {
            #[cfg(feature = "ssh")]
            RemoteCopyEndpoint::Sftp(browser) => {
                PathResolver::Sftp(Box::new(browser.as_ref().clone()))
            }
            #[cfg(feature = "docker")]
            RemoteCopyEndpoint::Docker(target) => PathResolver::Docker(target.clone()),
            #[cfg(feature = "local-transfer")]
            RemoteCopyEndpoint::Ranged(target) => PathResolver::Ranged(target.clone()),
        }
    }
}

impl RemoteCopyEndpoint {
    /// The filesystem this end reaches, when it can tell (#5355): the SFTP
    /// browser's server, the container, a ranged end's own
    /// `RangedTransferTarget::filesystem_id`.
    pub fn filesystem_id(&self) -> Option<FilesystemId> {
        match self {
            #[cfg(feature = "ssh")]
            RemoteCopyEndpoint::Sftp(browser) => {
                crate::files::FileBrowser::filesystem_id(browser.as_ref())
            }
            #[cfg(feature = "docker")]
            RemoteCopyEndpoint::Docker(target) => {
                (!target.container_id().is_empty()).then(|| FilesystemId::Docker {
                    container_id: target.container_id().to_string(),
                })
            }
            #[cfg(feature = "local-transfer")]
            RemoteCopyEndpoint::Ranged(target) => target.filesystem_id(),
        }
    }

    /// Whether this end takes a raw address for a name that is not valid
    /// UTF-8 (#7946): an SFTP end always (#7825), a ranged end when its
    /// session keeps raw names (an agent host, an agent-hosted SSH session
    /// on an agent that says it decodes them), a container never.
    pub fn keeps_raw_names(&self) -> bool {
        match self {
            #[cfg(feature = "ssh")]
            RemoteCopyEndpoint::Sftp(browser) => {
                crate::files::FileBrowser::keeps_raw_names(browser.as_ref())
            }
            #[cfg(feature = "docker")]
            RemoteCopyEndpoint::Docker(_) => false,
            #[cfg(feature = "local-transfer")]
            RemoteCopyEndpoint::Ranged(target) => target.keeps_raw_names(),
        }
    }

    /// A weaker sign that this end may reach another's filesystem (#5430):
    /// the SFTP browser's server under any login, a ranged end's own
    /// `RangedTransferTarget::filesystem_hint`. A
    /// container has none: its id is already exact.
    pub fn filesystem_hint(&self) -> Option<FilesystemHint> {
        match self {
            #[cfg(feature = "ssh")]
            RemoteCopyEndpoint::Sftp(browser) => {
                crate::files::FileBrowser::filesystem_hint(browser.as_ref())
            }
            #[cfg(feature = "docker")]
            RemoteCopyEndpoint::Docker(_) => None,
            #[cfg(feature = "local-transfer")]
            RemoteCopyEndpoint::Ranged(target) => target.filesystem_hint(),
        }
    }

    /// The entry at `path` on this end, or `None` when it cannot show one:
    /// what confirms a pair that only may share a filesystem (#5430).
    async fn stat(&self, path: &str) -> Option<crate::files::FileEntry> {
        match self {
            #[cfg(feature = "ssh")]
            RemoteCopyEndpoint::Sftp(browser) => {
                crate::files::FileBrowser::stat(browser.as_ref(), path)
                    .await
                    .ok()
            }
            #[cfg(feature = "docker")]
            RemoteCopyEndpoint::Docker(_) => {
                let _ = path;
                None
            }
            #[cfg(feature = "local-transfer")]
            RemoteCopyEndpoint::Ranged(target) => target.stat(path).await.ok(),
        }
    }
}

/// Refuse a copy whose source and destination are on the **same** end and
/// resolve to the same file (#5330), before anything is opened.
///
/// The executor creates (truncates) the destination before it reads the
/// source, so a copy of a file onto itself (the same path, a respelled path
/// or a symlink alias) would empty it. The caller passes the one end both
/// paths live on, so call this only when the two ends of a copy are the same
/// session. A path the end cannot resolve is not a refusal.
pub async fn ensure_copy_within_allowed(
    end: &RemoteCopyEndpoint,
    src_path: &str,
    dst_path: &str,
) -> Result<(), FileError> {
    end.path_resolver()
        .ensure_copy_allowed(src_path, dst_path, false)
        .await
}

/// Refuse a copy between two **different** sessions that may reach one
/// filesystem (#5355, #5430) when the source and destination are the same
/// file, before anything is opened.
///
/// Two agent-hosted local sessions on one agent, two SSH sessions to one
/// server, two sessions on one container: the executor would truncate the
/// source through the destination end. Each path is resolved by its own end
/// ([`check_across`]); a pair that only *may* share a filesystem (another
/// login, a loopback alias) is refused only when the source shows the same
/// entry on both ends. Ends that do not share a filesystem, or cannot tell,
/// are never refused.
pub async fn ensure_copy_across_allowed(
    src_end: &RemoteCopyEndpoint,
    src_path: &str,
    dst_end: &RemoteCopyEndpoint,
    dst_path: &str,
) -> Result<(), FileError> {
    let sharing = sharing(
        (
            src_end.filesystem_id().as_ref(),
            dst_end.filesystem_id().as_ref(),
        ),
        (
            src_end.filesystem_hint().as_ref(),
            dst_end.filesystem_hint().as_ref(),
        ),
    );
    if sharing == Sharing::No {
        return Ok(());
    }
    let (src_resolver, dst_resolver) = (src_end.path_resolver(), dst_end.path_resolver());
    check_across(
        src_path,
        dst_path,
        false,
        sharing,
        AcrossEnd {
            resolve: |p: String| {
                let r = &src_resolver;
                async move { r.resolve(&p).await }
            },
            stat: |p: String| async move { src_end.stat(&p).await },
        },
        AcrossEnd {
            resolve: |p: String| {
                let r = &dst_resolver;
                async move { r.resolve(&p).await }
            },
            stat: |p: String| async move { dst_end.stat(&p).await },
        },
    )
    .await
}

/// Refuse a copy whose destination is a raw address (a name that is not
/// valid UTF-8, [`crate::files::raw_path`]) on an end that cannot take one
/// (#7946), before anything is opened. The frontend skips such a name onto
/// that end already; this keeps a raw address from reaching a backend that
/// would send it on as text.
pub fn ensure_raw_name_kept(dst_end: &RemoteCopyEndpoint, dst_path: &str) -> Result<(), FileError> {
    if !crate::files::raw_path::is_raw_address(dst_path) || dst_end.keeps_raw_names() {
        return Ok(());
    }
    Err(FileError::OperationFailed(format!(
        "copy to {} refused: the destination cannot hold a name that is not valid UTF-8",
        crate::files::raw_path::display_path(dst_path)
    )))
}

impl std::fmt::Debug for RemoteCopyEndpoint {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            #[cfg(feature = "ssh")]
            RemoteCopyEndpoint::Sftp(_) => f.write_str("Sftp"),
            #[cfg(feature = "docker")]
            RemoteCopyEndpoint::Docker(target) => f.debug_tuple("Docker").field(target).finish(),
            #[cfg(feature = "local-transfer")]
            RemoteCopyEndpoint::Ranged(_) => f.write_str("Ranged"),
        }
    }
}

/// Error of one attempt; its `Display` becomes the progress message, prefixed
/// by the end that failed ("SSH error: …", "Docker error: …").
///
/// It keeps the typed cause the failing end gave (#9157), always on the
/// remote side: both ends of a remote→remote copy are remote.
#[derive(Debug, thiserror::Error)]
#[error("{message}")]
pub(crate) struct RemoteCopyError {
    message: String,
    failure: TransferFailure,
    /// The destination answered a write or close with a failure that says
    /// nothing (an SFTP server's bare `SSH_FX_FAILURE`), which may hide a
    /// full disk: see [`RemoteCopyError::check_disk_full`].
    bare: bool,
}

impl AttemptFailure for RemoteCopyError {
    fn failure(&self) -> TransferFailure {
        self.failure
    }
}

impl RemoteCopyError {
    /// An error of unknown cause, worded `message`.
    fn untyped(message: String) -> Self {
        Self {
            message,
            failure: TransferFailure::UNTYPED,
            bare: false,
        }
    }

    /// An error of unknown cause on the end whose messages start `prefix`.
    fn at(prefix: &str, what: impl std::fmt::Display) -> Self {
        Self::untyped(format!("{prefix}: {what}"))
    }

    /// An error of cause `kind` on the end whose messages start `prefix`.
    fn typed_at(prefix: &str, what: impl std::fmt::Display, kind: FileErrorKind) -> Self {
        Self {
            message: format!("{prefix}: {what}"),
            failure: TransferFailure::new(kind, TransferSide::Remote),
            bare: false,
        }
    }

    /// A failed read, write or close of `link`'s stream, typed by that end.
    fn stream(
        prefix: &str,
        what: impl std::fmt::Display,
        link: &dyn EndpointLink,
        e: &io::Error,
    ) -> Self {
        Self {
            bare: link.is_bare_failure(e),
            ..Self::typed_at(prefix, what, link.stream_failure(e))
        }
    }

    /// Type a bare failure on the destination's write or close (#9157), as
    /// the SFTP upload does: a destination that shows no space left at
    /// `path` makes it a full disk. Any other failure is kept.
    async fn check_disk_full(mut self, dst: &dyn EndpointLink, path: &str) -> Self {
        if self.bare && dst.out_of_space(path).await {
            self.failure = TransferFailure::new(FileErrorKind::DiskFull, TransferSide::Remote);
        }
        self
    }
}

/// Why opening a stream failed.
#[derive(Debug)]
pub(crate) enum OpenError {
    /// The end refused to continue from a non-zero offset; restart from zero.
    /// Only an SFTP server refuses an offset open (a container is probed for
    /// its tools up front instead).
    #[cfg_attr(
        not(any(test, feature = "ssh")),
        expect(dead_code, reason = "only the SFTP end refuses an offset open")
    )]
    ResumeRejected(String),
    /// Any other failure, worded and typed by the end (#9157): retried with
    /// backoff unless its cause is permanent.
    Failed(String, FileErrorKind),
}

/// One end of a copy, as the engine drives it.
#[async_trait]
pub(crate) trait CopyEndpoint: Send + Sync {
    /// Names this end in the restart message ("server", "container").
    fn peer(&self) -> &'static str;
    /// Prefix of this end's error messages ("SSH error", "Docker error").
    fn error_prefix(&self) -> &'static str;
    /// Open this end for one attempt (a fresh channel / a probed container).
    async fn link(&self) -> Result<Box<dyn EndpointLink>, String>;
    /// Best-effort removal of a partial destination.
    async fn remove_partial(&self, path: &str);
    /// The most written bytes this end may count before the peer acknowledged
    /// them (#7825). A failed attempt resumes before them, since a refused
    /// write among them leaves a hole. Zero for an end that does not pipeline.
    fn unacked_write_window(&self) -> u64 {
        0
    }
    /// How a copy writes `path` on this end (#7299): staged where the end can
    /// replace a file in one step, in place otherwise. The default writes in
    /// place and never removes what is there.
    async fn plan_write(&self, path: &str, transfer_id: &str) -> RemoteDest {
        let _ = transfer_id;
        RemoteDest::InPlace {
            dest: path.to_string(),
            existed: true,
        }
    }
    /// Move a finished staged `partial` over `dest` in one step. Only called
    /// for a destination [`plan_write`](Self::plan_write) staged.
    async fn replace(&self, partial: &str, dest: &str) -> Result<(), FileError> {
        let _ = (partial, dest);
        Err(FileError::OperationFailed(
            "this end cannot replace a file".to_string(),
        ))
    }
    /// The cause of a failed operation on this end (#9157). By default the
    /// error's own [`FileError::kind`].
    fn file_failure(&self, e: &FileError) -> FileErrorKind {
        e.kind()
    }
}

/// One attempt's access to an end.
#[async_trait]
pub(crate) trait EndpointLink: Send + Sync {
    /// Size + mtime of `path`, or `None` when absent / un-stattable.
    async fn fingerprint(&self, path: &str) -> Option<SourceFingerprint>;
    /// Size of `path`, or `None` when absent / unmeasurable.
    async fn file_size(&self, path: &str) -> Option<u64>;
    /// Whether this end can verify an unchanged source and read from an offset.
    fn can_resume_read(&self) -> bool;
    /// Whether this end can measure a partial destination to append to it.
    fn can_resume_write(&self) -> bool;
    /// Shorten `path` to `len` bytes and confirm it — how a resumed copy drops
    /// the bytes a crash left past its last checkpoint (#5737).
    /// [`FileError::NotSupported`] when this end cannot shorten a file.
    async fn truncate(&self, path: &str, len: u64) -> Result<(), FileError>;
    /// Stream `path` from byte `offset`.
    async fn open_read(&self, path: &str, offset: u64) -> Result<Box<dyn CopyReader>, OpenError>;
    /// Write `path` from byte `offset` (a truncating create at `0`).
    async fn open_write(&self, path: &str, offset: u64) -> Result<Box<dyn CopyWriter>, OpenError>;
    /// The `rwx` bits of the source `path`, which the file a copy creates
    /// carries (#7727). The default: unknown, so the defaults apply.
    async fn mode(&self, path: &str) -> Option<u32> {
        let _ = path;
        None
    }
    /// Make the file a copy creates at `path` owner-only before its first
    /// byte (#7727). [`FileError::NotSupported`] by default.
    async fn make_private(&self, path: &str) -> Result<(), FileError> {
        let _ = path;
        Err(FileError::NotSupported)
    }
    /// Give `path` the bits `mode` (#7727). [`FileError::NotSupported`] by
    /// default.
    async fn set_mode(&self, path: &str, mode: u32) -> Result<(), FileError> {
        let _ = (path, mode);
        Err(FileError::NotSupported)
    }
    /// The cause of a failed read, write or close of one of this end's
    /// streams (#9157). By default the error's [`io::ErrorKind`].
    fn stream_failure(&self, e: &io::Error) -> FileErrorKind {
        FileErrorKind::from_io(e.kind())
    }
    /// Whether a failed write or close of this end's stream is a failure that
    /// says nothing and may hide a full disk (an SFTP server's bare
    /// `SSH_FX_FAILURE`). `false` by default.
    fn is_bare_failure(&self, e: &io::Error) -> bool {
        let _ = e;
        false
    }
    /// Whether the filesystem holding `path` has (almost) no space left.
    /// `false` by default, and whenever this end cannot tell.
    async fn out_of_space(&self, path: &str) -> bool {
        let _ = path;
        false
    }
}

/// A source stream.
#[async_trait]
pub(crate) trait CopyReader: AsyncRead + Unpin + Send {
    /// After EOF: confirm the whole file was read (a killed `cat` also ends
    /// its stdout).
    async fn finish(self: Box<Self>) -> io::Result<()>;
}

/// A destination stream.
#[async_trait]
pub(crate) trait CopyWriter: AsyncWrite + Unpin + Send {
    /// Close the stream and confirm the bytes landed.
    async fn finish(self: Box<Self>) -> io::Result<()>;
}

/// Map a chunked-copy phase error to the end it happened on, typed by that
/// end (#9157).
fn copy_error(phase: CopyPhase, e: io::Error, ends: AttemptEnds<'_>) -> RemoteCopyError {
    let (prefix, link, what) = match phase {
        CopyPhase::Read => (ends.src_prefix, ends.src, "read"),
        CopyPhase::Write => (ends.dst_prefix, ends.dst, "write"),
        CopyPhase::Flush => (ends.dst_prefix, ends.dst, "flush"),
    };
    let message = format!("transfer {what} failed: {e}");
    let error = RemoteCopyError::stream(prefix, message, link, &e);
    if phase == CopyPhase::Read {
        // Only the destination's writes can hit a full disk.
        RemoteCopyError {
            bare: false,
            ..error
        }
    } else {
        error
    }
}

/// How long a failed write waits for the destination to say why it failed.
/// Covers the container command's exit wait.
const FAILED_WRITE_SETTLE: Duration = Duration::from_secs(10);

/// Type a destination write that failed for a cause a retry may cure (or no
/// known cause) by the destination's own close (#9629). A container `cat`
/// that could not open its file may exit before the copy's first write
/// reaches it; that write then fails with a bare broken pipe, and only the
/// command's exit code and stderr ("Permission denied") say why. The close's
/// cause wins when it is permanent, or when the write had none; otherwise the
/// write's error is kept.
async fn type_failed_write(
    error: RemoteCopyError,
    writer: Box<dyn CopyWriter>,
    ends: AttemptEnds<'_>,
) -> RemoteCopyError {
    if !error.failure.retry_may_help() {
        return error;
    }
    match tokio::time::timeout(FAILED_WRITE_SETTLE, writer.finish()).await {
        Ok(Err(e)) => {
            let closed = RemoteCopyError::stream(
                ends.dst_prefix,
                format!("write failed: {e}"),
                ends.dst,
                &e,
            );
            let explains = closed.failure != TransferFailure::UNTYPED
                && (error.failure == TransferFailure::UNTYPED || !closed.failure.retry_may_help());
            if explains {
                closed
            } else {
                error
            }
        }
        Ok(Ok(())) | Err(_) => error,
    }
}

/// Which end refused an offset open, recorded by the attempt for the restart
/// message.
const REJECTED_NONE: u8 = 0;
const REJECTED_SRC: u8 = 1;
const REJECTED_DST: u8 = 2;

/// Both ends of one attempt.
#[derive(Clone, Copy)]
struct AttemptEnds<'a> {
    src: &'a dyn EndpointLink,
    dst: &'a dyn EndpointLink,
    src_prefix: &'static str,
    dst_prefix: &'static str,
    src_path: &'a str,
    dst_path: &'a str,
}

/// Run one copy attempt from `offset`: open both streams and move the bytes.
async fn copy_attempt<P, S>(
    ends: AttemptEnds<'_>,
    offset: u64,
    rejected_by: &AtomicU8,
    on_progress: P,
    should_stop: S,
) -> Result<AttemptOutcome, RemoteCopyError>
where
    P: FnMut(u64) + Send,
    S: Fn() -> Option<StopReason> + Send,
{
    let mut reader = match ends.src.open_read(ends.src_path, offset).await {
        Ok(r) => r,
        Err(OpenError::ResumeRejected(e)) => {
            warn!(offset, error = %e, "source rejected the resume read; restarting from zero");
            rejected_by.store(REJECTED_SRC, Ordering::Relaxed);
            return Ok(AttemptOutcome::ResumeRejected);
        }
        Err(OpenError::Failed(e, kind)) => {
            return Err(RemoteCopyError::typed_at(ends.src_prefix, e, kind))
        }
    };
    let mut writer = match ends.dst.open_write(ends.dst_path, offset).await {
        Ok(w) => w,
        Err(OpenError::ResumeRejected(e)) => {
            warn!(offset, error = %e, "destination rejected the resume append; restarting from zero");
            rejected_by.store(REJECTED_DST, Ordering::Relaxed);
            return Ok(AttemptOutcome::ResumeRejected);
        }
        Err(OpenError::Failed(e, kind)) => {
            return Err(RemoteCopyError::typed_at(ends.dst_prefix, e, kind))
        }
    };

    let write_failed = AtomicBool::new(false);
    let copied = run_chunked_copy(
        &mut reader,
        &mut writer,
        CHUNK_SIZE,
        offset,
        should_stop,
        on_progress,
        |phase, e| {
            if phase != CopyPhase::Read {
                write_failed.store(true, Ordering::Relaxed);
            }
            copy_error(phase, e, ends)
        },
    )
    .await;
    let settled = match copied {
        Ok(outcome @ ChunkedCopyOutcome::Completed { .. }) => {
            // Settle both ends even when the source failed, so the bytes that
            // were counted have landed before the next attempt measures them.
            let read = reader.finish().await;
            let write = writer.finish().await;
            read.map_err(|e| {
                let error = RemoteCopyError::stream(
                    ends.src_prefix,
                    format!("read failed: {e}"),
                    ends.src,
                    &e,
                );
                RemoteCopyError {
                    bare: false,
                    ..error
                }
            })
            .and(write.map_err(|e| {
                RemoteCopyError::stream(ends.dst_prefix, format!("write failed: {e}"), ends.dst, &e)
            }))
            .map(|()| outcome)
        }
        Ok(outcome @ ChunkedCopyOutcome::Stopped { .. }) => {
            // Close the source, then best-effort settle the destination so the
            // bytes counted as sent have landed; the next attempt measures the
            // destination anyway.
            drop(reader);
            match tokio::time::timeout(STALL_TIMEOUT, writer.finish()).await {
                Ok(Ok(())) => {}
                Ok(Err(e)) => debug!(error = %e, "could not settle destination after stop"),
                Err(_) => debug!("settling destination after stop timed out"),
            }
            Ok(outcome)
        }
        Err(e) => {
            drop(reader);
            if write_failed.load(Ordering::Relaxed) {
                Err(type_failed_write(e, writer, ends).await)
            } else {
                drop(writer);
                Err(e)
            }
        }
    };
    if settled.is_err() {
        // The destination's close is on its way, and an SFTP server answers one
        // channel's requests in order: the next attempt, on another channel,
        // does not find the file still open (Windows locks it, #6040).
        let released = ends.dst.file_size(ends.dst_path);
        if tokio::time::timeout(RELEASE_TIMEOUT, released)
            .await
            .is_err()
        {
            debug!("a failed copy's destination may still be open");
        }
    }
    match settled {
        Ok(outcome) => Ok(map_copy_outcome(outcome)),
        Err(e) => Err(e.check_disk_full(ends.dst, ends.dst_path).await),
    }
}

/// Both endpoints and paths of a copy.
#[derive(Clone, Copy)]
struct Ends<'a> {
    src: &'a dyn CopyEndpoint,
    dst: &'a dyn CopyEndpoint,
    src_path: &'a str,
    /// The path the attempts write: the staged partial, or the destination.
    dst_path: &'a str,
    /// A staged copy's `(partial, destination)`, moved on completion (#7299).
    rename: Option<(&'a str, &'a str)>,
    /// The file the copy creates and the source's bits it takes once
    /// complete (#7727), when both are known.
    carry: Option<(&'a str, u32)>,
    /// How the destination is written, for the no-clobber refusal of an
    /// in-place write (#7743).
    planned: &'a RemoteDest,
}

/// Open both ends for one attempt.
async fn open_links(
    ends: Ends<'_>,
) -> Result<(Box<dyn EndpointLink>, Box<dyn EndpointLink>), RemoteCopyError> {
    let src =
        ends.src.link().await.map_err(|e| {
            RemoteCopyError::at(ends.src.error_prefix(), format!("open source: {e}"))
        })?;
    let dst = ends.dst.link().await.map_err(|e| {
        RemoteCopyError::at(ends.dst.error_prefix(), format!("open destination: {e}"))
    })?;
    Ok((src, dst))
}

/// Run a single attempt from `cursor.offset` under the stall watchdog,
/// advancing the cursor to the bytes it reached. Returns the attempt's result
/// and the peer that refused an offset open, if one did.
async fn run_one(
    ends: Ends<'_>,
    src: &dyn EndpointLink,
    dst: &dyn EndpointLink,
    cursor: &mut ResumeCursor,
    handle: &Arc<TransferHandle>,
    sink: &ProgressSink,
) -> (Result<AttemptOutcome, RemoteCopyError>, &'static str) {
    let progress = Arc::new(AtomicU64::new(cursor.offset));
    let mut reporter = ProgressReporter::new(
        handle.clone(),
        sink.clone(),
        cursor.total,
        progress.clone(),
        cursor.offset,
    );
    let stop_handle = handle.clone();
    let rejected_by = AtomicU8::new(REJECTED_NONE);
    let offset = cursor.offset;
    let attempt_fut = async {
        // A file the user did not confirm replacing (#7743).
        if let Some(refusal) = ends.planned.refuse_in_place(handle, offset) {
            return Err(RemoteCopyError::at(ends.dst.error_prefix(), refusal));
        }
        let outcome = copy_attempt(
            AttemptEnds {
                src,
                dst,
                src_prefix: ends.src.error_prefix(),
                dst_prefix: ends.dst.error_prefix(),
                src_path: ends.src_path,
                dst_path: ends.dst_path,
            },
            cursor.offset,
            &rejected_by,
            |t| reporter.report(t),
            move || stop_reason(&stop_handle),
        )
        .await?;
        // A created file takes the source's bits once complete (#7727); one
        // it replaces gives its own instead.
        if let (AttemptOutcome::Completed { .. }, Some((path, mode))) = (outcome, ends.carry) {
            if let Err(e) = dst.set_mode(path, mode).await {
                super::mode::refused("carry the source's mode", path, e);
            }
        }
        // Only a completed copy replaces the destination (#7299). A failed
        // move is retried: the partial is still complete.
        if let (AttemptOutcome::Completed { .. }, Some((work, dest))) = (outcome, ends.rename) {
            // A destination that appeared — or was there all along — is not
            // replaced without a confirmed Replace (#7743).
            if handle.no_clobber() && dst.file_size(dest).await.is_some() {
                return Err(RemoteCopyError::at(
                    ends.dst.error_prefix(),
                    handle.refuse_existing(dest),
                ));
            }
            ends.dst.replace(work, dest).await.map_err(|e| {
                RemoteCopyError::typed_at(
                    ends.dst.error_prefix(),
                    format!("move the copy into place: {e}"),
                    ends.dst.file_failure(&e),
                )
            })?;
        }
        Ok(outcome)
    };
    let result = guard_stall(
        attempt_fut,
        &progress,
        handle,
        STALL_TIMEOUT,
        RemoteCopyError::untyped,
    )
    .await;
    let reached = progress.load(Ordering::Relaxed);
    cursor.offset = if result.is_err() {
        rewind_unacked(offset, reached, ends.dst.unacked_write_window())
    } else {
        reached
    };
    let peer = match rejected_by.load(Ordering::Relaxed) {
        REJECTED_SRC => ends.src.peer(),
        _ => ends.dst.peer(),
    };
    (result, peer)
}

/// Run attempts (with auto-retry/backoff) for one Active stint. Keeps the slot
/// across transient retries; returns once the copy completes, is cancelled, is
/// paused, or exhausts its retry budget.
async fn run_attempts(
    ends: Ends<'_>,
    cursor: &mut ResumeCursor,
    handle: &Arc<TransferHandle>,
    sink: &ProgressSink,
    resume_mode: ResumeMode,
) -> AttemptsResult {
    let mut attempt = 0u32;
    loop {
        if handle.is_cancelled() {
            handle.transition(TransferEvent::Cancel);
            return AttemptsResult::Cancelled;
        }
        attempt += 1;
        handle.set_attempt(attempt);

        // Fresh access to both ends per attempt, so a broken channel or exec
        // is re-established on retry and browsing stays live meanwhile. A
        // failed open keeps the requested offset: nothing was written, and
        // the next attempt re-verifies it. The opens (and the resume probe
        // after them) are cancel-aware and bounded (#4672), so a dead peer
        // cannot park the attempt outside the stall watchdog.
        let opened = match guard_probe(open_links(ends), handle, STALL_TIMEOUT).await {
            Probed::Done(opened) => opened,
            Probed::Cancelled => {
                handle.transition(TransferEvent::Cancel);
                return AttemptsResult::Cancelled;
            }
            Probed::TimedOut => Err(RemoteCopyError::untyped(probe_timed_out(
                "open copy endpoints",
                STALL_TIMEOUT,
            ))),
        };
        let (src, dst) = match opened {
            Ok(links) => links,
            Err(e) => {
                if let Some(outcome) =
                    handle_attempt_error(handle, sink, attempt, &e, BACKEND).await
                {
                    return outcome;
                }
                continue;
            }
        };

        if resume_mode == ResumeMode::RestartOnly {
            cursor.offset = 0;
        }
        let (result, peer) = if cursor.offset > 0 && !src.can_resume_read() {
            // Refuse rather than guess: the shared settle restarts the stint
            // from zero (without consuming a retry) and says why.
            warn!(transfer_id = %handle.transfer_id, offset = cursor.offset, "source cannot verify a resume; restarting from zero");
            (Ok(AttemptOutcome::ResumeRejected), ends.src.peer())
        } else if cursor.offset > 0 && !dst.can_resume_write() {
            warn!(transfer_id = %handle.transfer_id, offset = cursor.offset, "destination cannot verify a resume; restarting from zero");
            (Ok(AttemptOutcome::ResumeRejected), ends.dst.peer())
        } else {
            // Re-verify the resume point on this attempt's access.
            let resuming = cursor.offset > 0;
            // A destination partial past the checkpoint (a crash kept writing
            // after the last persisted one) is trimmed back to it first, so
            // the gate resumes there instead of restarting (#5737).
            let offset = cursor.offset;
            let probe = async {
                let current = src.fingerprint(ends.src_path).await;
                let partial = if resuming {
                    trim_remote_partial(dst.file_size(ends.dst_path).await, offset, |len| {
                        dst.truncate(ends.dst_path, len)
                    })
                    .await
                } else {
                    PartialProbe::default()
                };
                (current, partial)
            };
            match guard_probe(probe, handle, STALL_TIMEOUT).await {
                Probed::Done((current, partial)) => {
                    apply_partial_gate(cursor, handle, sink, current, partial, BACKEND);
                    run_one(ends, src.as_ref(), dst.as_ref(), cursor, handle, sink).await
                }
                Probed::Cancelled => {
                    handle.transition(TransferEvent::Cancel);
                    return AttemptsResult::Cancelled;
                }
                Probed::TimedOut => (
                    Err(RemoteCopyError::untyped(probe_timed_out(
                        "verify resume point",
                        STALL_TIMEOUT,
                    ))),
                    ends.src.peer(),
                ),
            }
        };

        if let Some(outcome) =
            settle_attempt(result, cursor, &mut attempt, handle, sink, BACKEND, peer).await
        {
            return outcome;
        }
    }
}

/// Drive a queued remote→remote copy between `src` and `dst` to a terminal
/// state (the engine behind [`run_remote_copy`]).
#[allow(clippy::too_many_arguments)]
pub(crate) async fn run_copy(
    src: Arc<dyn CopyEndpoint>,
    dst: Arc<dyn CopyEndpoint>,
    src_path: String,
    dst_path: String,
    handle: Arc<TransferHandle>,
    registry: TransferRegistry,
    sink: ProgressSink,
    resume_mode: ResumeMode,
    start_offset: u64,
) {
    // Establish the source identity + total up front so progress/ETA are
    // meaningful and a later resume can detect a changed source.
    // A failed open is retried by the first attempt.
    // The probe is cancel-aware and bounded (#4672): a cancel or a dead peer
    // leaves the source unknown and falls through to `drive_transfer`, which
    // settles a cancel exactly once.
    let probe = async {
        match src.link().await {
            Ok(link) => {
                let baseline = link.fingerprint(&src_path).await;
                let total = match baseline {
                    Some(fp) => fp.size,
                    None => link.file_size(&src_path).await.unwrap_or_default(),
                };
                (baseline, total, link.mode(&src_path).await)
            }
            Err(e) => {
                debug!(error = %e, "could not stat the copy source up front");
                (None, 0, None)
            }
        }
    };
    let (baseline, total, mode) = match guard_probe(probe, &handle, STALL_TIMEOUT).await {
        Probed::Done(probed) => probed,
        Probed::Cancelled => (None, 0, None),
        Probed::TimedOut => {
            debug!(transfer_id = %handle.transfer_id, "copy source probe timed out; source unknown");
            (None, 0, None)
        }
    };
    // Decide how the destination is written before any byte is (#7299).
    // Bounded and cancel-aware; anything unsettled writes in place and keeps
    // whatever is there.
    let planned = guard_probe(
        dst.plan_write(&dst_path, &handle.transfer_id),
        &handle,
        STALL_TIMEOUT,
    )
    .await;
    let dest = match planned {
        Probed::Done(dest) => dest,
        Probed::Cancelled | Probed::TimedOut => RemoteDest::InPlace {
            dest: dst_path.clone(),
            existed: true,
        },
    };
    handle.set_in_place(dest.in_place());
    // The file the copy creates is owner-only until it is complete (#7727).
    let carry = mode.zip(dest.created()).map(|(mode, path)| (path, mode));
    if let Some((path, _)) = carry {
        let private = async {
            dst.link()
                .await?
                .make_private(path)
                .await
                .map_err(|e| e.to_string())
        };
        match guard_probe(private, &handle, STALL_TIMEOUT).await {
            Probed::Done(Err(e)) => super::mode::refused("make the copy owner-only", path, e),
            Probed::Done(Ok(())) | Probed::Cancelled | Probed::TimedOut => {}
        }
    }
    // A relaunched copy's handle was registered with its persisted total.
    let offset = rehydrate_start_offset(start_offset, &handle, baseline, BACKEND);
    handle.set_metrics(offset, total, 0);
    emit(&handle, &sink, TransferPhase::Transferring, None, None);

    let cursor = ResumeCursor {
        offset,
        total,
        baseline,
    };
    let ends = Ends {
        src: src.as_ref(),
        dst: dst.as_ref(),
        src_path: &src_path,
        dst_path: dest.path(),
        rename: dest.rename(),
        carry,
        planned: &dest,
    };
    let removable = dest.removable();
    let (handle, sink) = (&handle, &sink);
    drive_transfer(
        handle,
        &registry,
        sink,
        BACKEND,
        cursor,
        |mut cursor| async move {
            let result = run_attempts(ends, &mut cursor, handle, sink, resume_mode).await;
            (result, cursor)
        },
        // A cancel removes only what the copy created (#7299).
        || async move {
            if let Some(path) = removable {
                ends.dst.remove_partial(path).await;
            }
        },
    )
    .await;
}

/// Drive a queued **remote→remote** copy to a terminal state on the rich queue
/// model, emitting `transfer-progress` throughout (#3586).
///
/// Streams `src_path` on `src` directly into `dst_path` on `dst` **through the
/// desktop** — no local staging file — as ONE tracked transfer. Either end may
/// be SFTP, Docker or ranged (an agent-hosted session, #4115). It shares the
/// slot orchestration, throttled progress + ETA, pause/resume, auto-retry with backoff, and byte-verified offset resume
/// of the other executors, so the generic `transfer_pause` / `resume` /
/// `retry` / `cancel` commands work for it too. Progress is measured on the
/// write (destination) side; cancel removes only what the copy created.
///
/// `start_offset` is `0` for a fresh copy and the persisted `resume_offset`
/// for a copy **relaunched** after an app restart (#3206): the checkpoint is
/// kept only while the source still matches the persisted size and mtime, and
/// the destination is byte-verified before the first append.
#[allow(clippy::too_many_arguments)]
pub async fn run_remote_copy(
    src: RemoteCopyEndpoint,
    dst: RemoteCopyEndpoint,
    src_path: String,
    dst_path: String,
    handle: Arc<TransferHandle>,
    registry: TransferRegistry,
    sink: ProgressSink,
    resume_mode: ResumeMode,
    start_offset: u64,
) {
    run_copy(
        src.into_endpoint(),
        dst.into_endpoint(),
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
#[path = "remote_copy_tests.rs"]
mod tests;
