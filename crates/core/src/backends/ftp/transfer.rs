//! FTP streaming upload/download — a single, resumable transfer *attempt*
//! (issue #1336).
//!
//! This module owns only the byte-moving I/O for **one** attempt: it opens its
//! own dedicated control+data connection (so concurrent transfers and live
//! browsing never contend on a shared stream), optionally issues `REST
//! <offset>` to resume a partial transfer, then streams the file in fixed
//! chunks. Between chunks it invokes a caller-supplied `on_progress` callback
//! and a `should_stop` probe, so the desktop's queue orchestrator (retry /
//! backoff / pause / cancel / ETA) can live entirely outside `core` and drive
//! this primitive.
//!
//! Streaming (rather than buffering the whole file) is what makes progress,
//! pause, and cancel possible; `suppaftp`'s `retr_as_stream` / `put_with_stream`
//! expose the data connection as an async reader/writer for exactly this.

use std::collections::HashMap;
use std::io::SeekFrom;
use tokio::io::AsyncSeekExt;
use tracing::{debug, warn};

use crate::config::FtpConfig;
use crate::errors::SessionError;
use crate::files::copy::{run_chunked_copy, ChunkedCopyOutcome, CopyPhase};
use crate::files::transfer::{AttemptFailure, TransferFailure, TransferSide};

use super::establish;

/// Chunk size for the FTP copy loop. Sourced from the single canonical
/// [`crate::files::copy::CHUNK_SIZE`] so the SFTP and FTP paths share one 256 KiB
/// tuning value rather than each declaring their own.
pub const FTP_CHUNK_SIZE: usize = crate::files::copy::CHUNK_SIZE;

/// Direction of an FTP transfer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FtpDirection {
    /// Remote → local.
    Download,
    /// Local → remote.
    Upload,
}

/// Why an in-flight attempt stopped short of completion (partial bytes kept).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopReason {
    /// The user requested a pause; the transfer can resume via `REST`.
    Pause,
    /// The user requested cancellation; the caller cleans up the partial file.
    Cancel,
}

/// Outcome of a single [`run_attempt`] call.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AttemptOutcome {
    /// The file was transferred to EOF. `transferred` is the total byte count.
    Completed { transferred: u64 },
    /// The `should_stop` probe asked to stop. `transferred` is the byte count
    /// reached so far (usable as a `REST` offset on the next attempt).
    Stopped {
        transferred: u64,
        reason: StopReason,
    },
    /// The server refused `REST <offset>` for a non-zero offset, so the
    /// transfer cannot continue from it; the caller restarts from byte zero.
    /// Nothing was transferred.
    ResumeRejected,
}

/// What an FTP server advertises in its `FEAT` reply (RFC 2389) that matters
/// for resuming a transfer (#3206).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FtpServerCaps {
    /// The server answered `FEAT`. When it did not (a legacy server), nothing
    /// is known and both `REST` and `MDTM` are simply tried.
    pub feat_answered: bool,
    /// `REST STREAM` (RFC 3659): a `RETR`/`STOR` can restart at a byte offset.
    pub rest_stream: bool,
    /// `MDTM` (RFC 3659): the server reports a file's modification time.
    pub mdtm: bool,
}

impl FtpServerCaps {
    /// Capabilities of a server that did not answer `FEAT`.
    pub fn unknown() -> Self {
        Self {
            feat_answered: false,
            rest_stream: false,
            mdtm: false,
        }
    }

    /// Read the capabilities from a parsed `FEAT` reply. Feature names and
    /// values are compared case-insensitively; only `REST STREAM` counts as
    /// offset restart support.
    pub fn from_features(features: &HashMap<String, Option<String>>) -> Self {
        let mut caps = Self {
            feat_answered: true,
            rest_stream: false,
            mdtm: false,
        };
        for (name, value) in features {
            if name.eq_ignore_ascii_case("MDTM") {
                caps.mdtm = true;
            } else if name.eq_ignore_ascii_case("REST") {
                caps.rest_stream = value.as_deref().is_some_and(|v| {
                    v.split_whitespace()
                        .any(|m| m.eq_ignore_ascii_case("STREAM"))
                });
            }
        }
        caps
    }

    /// Whether a transfer may try to continue from a non-zero offset: the
    /// server advertised `REST STREAM`, or it did not answer `FEAT` (then a
    /// refused `REST` falls back to a restart from zero).
    pub fn may_resume(&self) -> bool {
        !self.feat_answered || self.rest_stream
    }

    /// Whether to ask the server for a modification time (`MDTM`): advertised,
    /// or unknown because `FEAT` went unanswered.
    pub fn may_query_mtime(&self) -> bool {
        !self.feat_answered || self.mdtm
    }
}

/// A remote file as seen by [`probe_remote_file`]: the server's capabilities
/// plus the file's size and modification time, where known.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FtpRemoteFile {
    /// What the server advertised in `FEAT`.
    pub caps: FtpServerCaps,
    /// `SIZE` of the file; `None` when absent or `SIZE` is unsupported.
    pub size: Option<u64>,
    /// `MDTM` of the file in Unix seconds; `None` when absent or `MDTM` is
    /// unsupported (a resume then falls back to a size-only check).
    pub mtime: Option<u64>,
}

/// A failed FTP transfer attempt: the error, whose `Display` is the progress
/// message, and its typed cause (#9130).
#[derive(Debug, thiserror::Error)]
#[error("{error}")]
pub struct FtpAttemptError {
    /// What failed.
    pub error: SessionError,
    /// Why, when known: the reply code or the local I/O kind.
    pub failure: TransferFailure,
}

impl FtpAttemptError {
    /// The server refused `what` (`FTP RETR`, `FTP STOR finalize`, …): typed
    /// by its reply code — `452` / `552` a full disk, `550` by the server's
    /// words, a dropped connection as such.
    fn reply(what: &str, e: suppaftp::FtpError) -> Self {
        let kind = super::file_browser::reply_kind(&e);
        Self {
            error: SessionError::SpawnFailed(format!("{what}: {e}")),
            failure: TransferFailure::new(kind, TransferSide::Remote),
        }
    }

    /// The data connection failed under `what` (`FTP data read`, …).
    fn data(what: &str, e: std::io::Error) -> Self {
        Self {
            failure: TransferFailure::from_io(&e, TransferSide::Remote),
            error: SessionError::SpawnFailed(format!("{what}: {e}")),
        }
    }

    /// The local file failed: typed by its I/O kind.
    fn local(e: std::io::Error) -> Self {
        Self {
            failure: TransferFailure::from_io(&e, TransferSide::Local),
            error: SessionError::Io(e),
        }
    }
}

impl From<SessionError> for FtpAttemptError {
    /// An error of unknown cause (connecting, an out-of-range offset).
    fn from(error: SessionError) -> Self {
        Self {
            error,
            failure: TransferFailure::UNTYPED,
        }
    }
}

impl From<std::io::Error> for FtpAttemptError {
    fn from(e: std::io::Error) -> Self {
        Self::local(e)
    }
}

impl AttemptFailure for FtpAttemptError {
    fn failure(&self) -> TransferFailure {
        self.failure
    }
}

/// Convert a `u64` resume offset into the `usize` that `suppaftp`'s
/// `resume_transfer` (`REST`) expects, without the silent truncation of an
/// `offset as usize` cast on 32-bit targets. On 64-bit hosts every offset fits;
/// on a 32-bit target an offset beyond `usize::MAX` is rejected with a clear
/// error instead of wrapping to a bogus (small) `REST` position that would
/// corrupt the resumed transfer.
fn resume_offset_to_usize(offset: u64) -> Result<usize, SessionError> {
    usize::try_from(offset).map_err(|_| {
        SessionError::SpawnFailed(format!(
            "FTP resume offset {offset} exceeds this platform's addressable range"
        ))
    })
}

/// Best-effort probe of a remote file's size (`SIZE`), opening a throwaway
/// connection. `None` when the server does not support `SIZE` or the file is
/// unavailable (the caller then renders an indeterminate progress bar).
pub async fn probe_remote_size(config: &FtpConfig, remote_path: &str) -> Option<u64> {
    let mut stream = establish(config).await.ok()?;
    let size = stream.size(remote_path).await.ok().map(|s| s as u64);
    let _ = stream.quit().await;
    size
}

/// Probe `remote_path` and the server on one throwaway connection (#3206):
/// `FEAT` for the capabilities, then `SIZE`, then `MDTM` when the server may
/// support it. Only the connection itself failing is an error; an unanswered
/// `FEAT`, `SIZE` or `MDTM` just leaves that part unknown.
pub async fn probe_remote_file(
    config: &FtpConfig,
    remote_path: &str,
) -> Result<FtpRemoteFile, SessionError> {
    let mut stream = establish(config)
        .await
        .map_err(|e| SessionError::SpawnFailed(format!("FTP connect for transfer probe: {e}")))?;
    let caps = match stream.feat().await {
        Ok(features) => FtpServerCaps::from_features(&features),
        Err(e) => {
            debug!(error = %e, "FTP server did not answer FEAT; capabilities unknown");
            FtpServerCaps::unknown()
        }
    };
    let size = stream.size(remote_path).await.ok().map(|s| s as u64);
    let mtime = if caps.may_query_mtime() {
        match stream.mdtm(remote_path).await {
            Ok(at) => u64::try_from(at.and_utc().timestamp()).ok(),
            Err(e) => {
                debug!(error = %e, remote_path, "FTP MDTM unavailable");
                None
            }
        }
    } else {
        None
    };
    let _ = stream.quit().await;
    Ok(FtpRemoteFile { caps, size, mtime })
}

/// Run one FTP transfer attempt on a dedicated connection, resuming from
/// `offset` bytes via `REST` when `offset > 0`.
///
/// - `on_progress(transferred)` is called after each chunk with the cumulative
///   byte count (including `offset`).
/// - `should_stop()` is polled before each chunk; returning `Some(reason)`
///   stops the attempt promptly and yields [`AttemptOutcome::Stopped`].
///
/// A server refusing `REST` for a non-zero `offset` yields
/// [`AttemptOutcome::ResumeRejected`] (nothing is transferred) so the caller
/// can restart from zero. Other I/O or protocol errors bubble up as
/// [`SessionError`]; the caller decides whether to retry (using the bytes
/// already reported via `on_progress`).
pub async fn run_attempt<P, S>(
    config: &FtpConfig,
    direction: FtpDirection,
    remote_path: &str,
    local_path: &str,
    offset: u64,
    on_progress: P,
    should_stop: S,
) -> Result<AttemptOutcome, FtpAttemptError>
where
    P: FnMut(u64) + Send,
    S: Fn() -> Option<StopReason> + Send,
{
    let mut stream = establish(config)
        .await
        .map_err(|e| SessionError::SpawnFailed(format!("FTP connect for transfer: {e}")))?;

    if offset > 0 {
        let rest = resume_offset_to_usize(offset)?;
        if let Err(e) = stream.resume_transfer(rest).await {
            warn!(offset, error = %e, "FTP server rejected REST; the transfer restarts from zero");
            let _ = stream.quit().await;
            return Ok(AttemptOutcome::ResumeRejected);
        }
    }

    let outcome = match direction {
        FtpDirection::Download => {
            download(
                &mut stream,
                remote_path,
                local_path,
                offset,
                on_progress,
                should_stop,
            )
            .await
        }
        FtpDirection::Upload => {
            upload(
                &mut stream,
                remote_path,
                local_path,
                offset,
                on_progress,
                should_stop,
            )
            .await
        }
    };

    // Close the control connection best-effort regardless of outcome.
    let _ = stream.quit().await;
    outcome
}

/// Stream a remote file into `local_path`, resuming from `offset`.
async fn download<P, S>(
    stream: &mut super::AsyncRustlsFtpStream,
    remote_path: &str,
    local_path: &str,
    offset: u64,
    on_progress: P,
    should_stop: S,
) -> Result<AttemptOutcome, FtpAttemptError>
where
    P: FnMut(u64) + Send,
    S: Fn() -> Option<StopReason> + Send,
{
    // A local path that is not valid UTF-8 comes as its raw address (#7853).
    let local_path = crate::files::raw_path::fs_path(local_path)?;
    // Resume appends to the existing partial; a fresh transfer truncates.
    let mut local = if offset > 0 {
        let mut f = tokio::fs::OpenOptions::new()
            .write(true)
            .open(local_path)
            .await?;
        f.seek(SeekFrom::Start(offset)).await?;
        f
    } else {
        tokio::fs::File::create(local_path).await?
    };

    let mut data = stream
        .retr_as_stream(remote_path)
        .await
        .map_err(|e| FtpAttemptError::reply("FTP RETR", e))?;

    // Data-connection reads carry the "FTP data read" prefix; the local file
    // write/flush keep the plain `?` (`SessionError::Io`) mapping.
    let outcome = run_chunked_copy(
        &mut data,
        &mut local,
        FTP_CHUNK_SIZE,
        offset,
        should_stop,
        on_progress,
        |phase, e| match phase {
            CopyPhase::Read => FtpAttemptError::data("FTP data read", e),
            CopyPhase::Write | CopyPhase::Flush => FtpAttemptError::local(e),
        },
    )
    .await?;

    match outcome {
        ChunkedCopyOutcome::Stopped {
            transferred,
            reason,
        } => Ok(AttemptOutcome::Stopped {
            transferred,
            reason,
        }),
        ChunkedCopyOutcome::Completed { transferred } => {
            stream
                .finalize_retr_stream(data)
                .await
                .map_err(|e| FtpAttemptError::reply("FTP RETR finalize", e))?;
            Ok(AttemptOutcome::Completed { transferred })
        }
    }
}

/// Stream `local_path` to a remote file, resuming from `offset`.
async fn upload<P, S>(
    stream: &mut super::AsyncRustlsFtpStream,
    remote_path: &str,
    local_path: &str,
    offset: u64,
    on_progress: P,
    should_stop: S,
) -> Result<AttemptOutcome, FtpAttemptError>
where
    P: FnMut(u64) + Send,
    S: Fn() -> Option<StopReason> + Send,
{
    let mut local = tokio::fs::File::open(crate::files::raw_path::fs_path(local_path)?).await?;
    if offset > 0 {
        local.seek(SeekFrom::Start(offset)).await?;
    }

    let mut data = stream
        .put_with_stream(remote_path)
        .await
        .map_err(|e| FtpAttemptError::reply("FTP STOR", e))?;

    // Local file reads keep the plain `?` (`SessionError::Io`) mapping; the
    // data-connection write/flush carry the "FTP data write/flush" prefixes.
    let outcome = run_chunked_copy(
        &mut local,
        &mut data,
        FTP_CHUNK_SIZE,
        offset,
        should_stop,
        on_progress,
        |phase, e| match phase {
            CopyPhase::Read => FtpAttemptError::local(e),
            CopyPhase::Write => FtpAttemptError::data("FTP data write", e),
            CopyPhase::Flush => FtpAttemptError::data("FTP data flush", e),
        },
    )
    .await?;

    match outcome {
        ChunkedCopyOutcome::Stopped {
            transferred,
            reason,
        } => {
            close_stopped_upload(stream, data).await;
            Ok(AttemptOutcome::Stopped {
                transferred,
                reason,
            })
        }
        ChunkedCopyOutcome::Completed { transferred } => {
            stream
                .finalize_put_stream(data)
                .await
                .map_err(|e| FtpAttemptError::reply("FTP STOR finalize", e))?;
            Ok(AttemptOutcome::Completed { transferred })
        }
    }
}

/// How long a stopped upload waits for the server to confirm the closed file.
const STOPPED_UPLOAD_CLOSE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

/// Close a stopped upload's data connection and wait for the server's reply,
/// so the partial file holds every byte written before the attempt reports.
///
/// Dropping the stream instead left the server still receiving (or the bytes
/// unsent) when the stop was reported: a `SIZE` straight after could read 0,
/// and a resume then restarted from a smaller offset. Best effort and bounded:
/// a failure or timeout only costs resume progress, never data.
async fn close_stopped_upload<W>(stream: &mut super::AsyncRustlsFtpStream, data: W)
where
    W: tokio::io::AsyncWriteExt + Unpin,
{
    match tokio::time::timeout(
        STOPPED_UPLOAD_CLOSE_TIMEOUT,
        stream.finalize_put_stream(data),
    )
    .await
    {
        Ok(Ok(())) => {}
        Ok(Err(e)) => debug!("FTP stopped upload close: {e}"),
        Err(_) => debug!("FTP stopped upload close timed out"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::errors::FileErrorKind;

    fn reply(status: suppaftp::Status, body: &str) -> suppaftp::FtpError {
        suppaftp::FtpError::UnexpectedResponse(suppaftp::types::Response {
            status,
            body: body.as_bytes().to_vec(),
        })
    }

    /// A refused STOR/RETR is typed by its reply (#9130): 452 and 552 are a
    /// full disk on the server, a 550 goes by the server's words.
    #[test]
    fn a_refused_transfer_is_typed_by_its_reply() {
        use suppaftp::Status;
        let cases = [
            (
                reply(Status::ExceededStorage, "552 Disk full"),
                FileErrorKind::DiskFull,
            ),
            (
                reply(Status::RequestedActionNotTaken, "452 Insufficient storage"),
                FileErrorKind::DiskFull,
            ),
            (
                reply(Status::FileUnavailable, "550 Permission denied."),
                FileErrorKind::PermissionDenied,
            ),
            (
                reply(Status::FileUnavailable, "550 /a: No such file or directory"),
                FileErrorKind::NotFound,
            ),
            (
                reply(Status::TransferAborted, "426 Aborted"),
                FileErrorKind::ConnectionLost,
            ),
        ];
        for (err, kind) in cases {
            let e = FtpAttemptError::reply("FTP STOR finalize", err);
            assert_eq!(
                e.failure(),
                TransferFailure::new(kind, TransferSide::Remote)
            );
            assert!(e
                .to_string()
                .starts_with("Spawn failed: FTP STOR finalize: "));
        }
    }

    #[test]
    fn a_local_file_error_is_typed_on_this_computer() {
        let e = FtpAttemptError::local(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "denied",
        ));
        assert_eq!(
            e.failure(),
            TransferFailure::new(FileErrorKind::PermissionDenied, TransferSide::Local)
        );
        let from_io: FtpAttemptError =
            std::io::Error::new(std::io::ErrorKind::StorageFull, "full").into();
        assert_eq!(from_io.failure().kind, FileErrorKind::DiskFull);
        let untyped: FtpAttemptError = SessionError::SpawnFailed("connect".into()).into();
        assert_eq!(untyped.failure(), TransferFailure::UNTYPED);
    }

    #[test]
    fn direction_is_copy_and_comparable() {
        assert_eq!(FtpDirection::Download, FtpDirection::Download);
        assert_ne!(FtpDirection::Download, FtpDirection::Upload);
    }

    #[test]
    fn stop_reason_variants_distinct() {
        assert_ne!(StopReason::Pause, StopReason::Cancel);
    }

    /// The FTP chunk size is not an independent literal — it is the one
    /// canonical `core::files::copy::CHUNK_SIZE`, so it can never silently drift
    /// from the value the SFTP path uses.
    #[test]
    fn ftp_chunk_size_is_the_shared_core_constant() {
        assert_eq!(FTP_CHUNK_SIZE, crate::files::copy::CHUNK_SIZE);
        assert_eq!(FTP_CHUNK_SIZE, 256 * 1024);
    }

    #[test]
    fn resume_offset_converts_typical_values_exactly() {
        assert_eq!(resume_offset_to_usize(0).unwrap(), 0);
        assert_eq!(resume_offset_to_usize(1024).unwrap(), 1024);
        assert_eq!(
            resume_offset_to_usize(u32::MAX as u64).unwrap(),
            u32::MAX as usize
        );
    }

    /// On 64-bit hosts `usize == u64`, so even the maximum offset round-trips
    /// with no truncation.
    #[test]
    #[cfg(target_pointer_width = "64")]
    fn resume_offset_accepts_full_u64_range_on_64bit() {
        assert_eq!(resume_offset_to_usize(u64::MAX).unwrap(), usize::MAX);
    }

    /// On a 32-bit target an offset beyond `usize::MAX` is rejected rather than
    /// silently truncated (which `offset as usize` would do).
    #[test]
    #[cfg(target_pointer_width = "32")]
    fn resume_offset_rejects_out_of_range_on_32bit() {
        let over = usize::MAX as u64 + 1;
        assert!(resume_offset_to_usize(over).is_err());
    }

    #[test]
    fn completed_and_stopped_carry_byte_counts() {
        let c = AttemptOutcome::Completed { transferred: 42 };
        let s = AttemptOutcome::Stopped {
            transferred: 10,
            reason: StopReason::Pause,
        };
        assert_ne!(c, s);
        match c {
            AttemptOutcome::Completed { transferred } => assert_eq!(transferred, 42),
            _ => panic!("expected Completed"),
        }
    }
}
