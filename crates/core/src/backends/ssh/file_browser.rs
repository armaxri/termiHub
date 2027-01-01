//! SFTP-based file browser implementing [`FileBrowser`].
//!
//! Opens a dedicated SSH session for SFTP operations using russh-sftp.
//! All operations are fully async — no `spawn_blocking` needed.

use crate::files::shared_fs::FilesystemIdentity;
use std::any::Any;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use std::io::SeekFrom;

use russh_sftp::client::fs::File;
use russh_sftp::client::{RawSftpSession, SftpSession};
use russh_sftp::protocol::{OpenFlags, StatusCode};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::sync::Mutex;

use crate::config::SshConfig;
use crate::errors::FileError;
use crate::files::listing::{ListPage, PageRequest, PagedListing};
use crate::files::transfer::SourceFingerprint;
use crate::files::utils::{
    expand_home_relative, is_home_relative, is_msys_drive_path, windows_sftp_path,
};
use crate::files::{FileBrowser, FileEntry, RangedFileAccess};

use super::handler::SshSession;
use super::jump_host::{connect_target, GatewayHold};
use super::sftp;
use super::sftp_mutation::{
    ensure_copy_allowed, handle_io_error, mutation_error, not_connected, op_error, Mutation,
};
use super::sftp_ops::{self, ElevatedWriteResult, Writability};
use super::sftp_path::{self, shown, wire};

/// Map a failed SFTP `stat` to a [`FileError`]: only the server's definite
/// `NO_SUCH_FILE` is [`FileError::NotFound`] (#4299). Every other failure —
/// permission denied, a generic failure, a lost connection, a timeout — is an
/// operation failure, so a caller choosing a free name can never mistake an
/// existing file it could not stat for a missing one.
fn stat_error(path: &str, e: russh_sftp::client::error::Error) -> FileError {
    use russh_sftp::protocol::StatusCode;
    match e {
        russh_sftp::client::error::Error::Status(status)
            if status.status_code == StatusCode::NoSuchFile =>
        {
            FileError::NotFound(shown(path).into_owned())
        }
        other => FileError::OperationFailed(format!("stat failed: {other}")),
    }
}

/// State of a connected SFTP session.
struct SftpState {
    /// The SSH session carrying this SFTP channel. Kept alive for the session
    /// lifetime, and used as the exec channel for the privilege-elevated write
    /// path exposed via [`SftpAdvancedOps`]. Shared (`Arc`) so a browser can ride
    /// a session another owner holds — a VNC SSH tunnel's (#4191).
    session: Arc<SshSession>,
    /// Pooled gateway hold for a jump-host connection (`None` when direct); kept
    /// alive so the bastion session carrying this SFTP session stays open (#939).
    _gateway: Option<GatewayHold>,
    /// Shared (`Arc`) so a listing can run on the channel without holding
    /// the browser lock (#7724).
    sftp: Arc<SftpSession>,
    /// A second SFTP channel for folder listings, read one `readdir` batch at
    /// a time so a listing stops at its page (#7736). `None` when the server
    /// refused another channel: listings then read the whole folder on
    /// [`sftp`](Self::sftp), and one over the listing bound is refused.
    lister: Option<Arc<RawSftpSession>>,
    /// Whether this connection's server offers `posix-rename@openssh.com`,
    /// once something asked (#9214): a server capability, so the conflict
    /// question's replace preview learns it once per connection.
    posix_rename: std::sync::OnceLock<bool>,
}

/// The listing channel of `session`, or `None` when the server refuses it
/// (#7736): browsing still works, only a folder over the listing bound
/// cannot be paged.
async fn open_lister(session: &SshSession) -> Option<Arc<RawSftpSession>> {
    match sftp::open_listing_channel(session).await {
        Ok(raw) => Some(Arc::new(raw)),
        Err(e) => {
            tracing::warn!("SFTP listing channel unavailable, listings are not paged: {e}");
            None
        }
    }
}

/// SFTP-backed file browser for SSH connections.
///
/// The SFTP session is opened lazily on first use and reused for
/// subsequent operations. The session is dropped on disconnect.
///
/// This is the single SFTP implementation shared by the core
/// [`ConnectionType::file_browser()`](crate::connection::ConnectionType::file_browser)
/// path and the desktop file-browser/transfer command layer, whose `SftpSession`
/// wraps one of these (#2104). It reaches jump-host targets through their pooled
/// gateway via [`connect_target`] (#939).
///
/// `Clone` shares the underlying connection: the lazily-opened `SftpState` lives
/// behind an `Arc<Mutex<…>>`, so a clone points at the **same** authenticated SFTP
/// session rather than opening a new one. This lets a session-scoped caller lift an
/// *owned* handle out from under the sessions lock (via
/// [`FileBrowser::as_any`](crate::files::FileBrowser::as_any) →
/// `downcast_ref::<SftpFileBrowser>()` → `.clone()`) and move it into a background
/// transfer task, exactly as the desktop `SftpManager` hands out
/// `Arc<SftpFileBrowser>` (#2312). The shared `state` keeps the connection alive as
/// long as either the session or an in-flight transfer holds a clone.
#[derive(Clone)]
pub struct SftpFileBrowser {
    config: SshConfig,
    state: Arc<Mutex<Option<SftpState>>>,
    /// The filesystem a browser riding a borrowed session reaches (#5439),
    /// derived from the config its owner dialled; `None` derives it from
    /// [`config`](Self::config).
    identity: Option<FilesystemIdentity>,
    /// The connection name scoped around the connect that built this browser
    /// (#5943). The SFTP session opens lazily on a later task, outside that
    /// scope, so a host-key prompt its own login raises is re-scoped with it
    /// and still names the connection.
    prompt_connection_name: Option<String>,
}

impl SftpFileBrowser {
    /// A browser that dials `config` lazily. It remembers the connection name
    /// scoped around the caller (#5943) for the host-key prompt of that login.
    pub fn new(config: SshConfig) -> Self {
        Self {
            config,
            state: Arc::new(Mutex::new(None)),
            identity: None,
            prompt_connection_name: super::prompt_owner::current_prompt_connection_name(),
        }
    }

    /// The connection name a host-key prompt of this browser's own login
    /// carries (#5943), if any.
    pub fn prompt_connection_name(&self) -> Option<&str> {
        self.prompt_connection_name.as_deref()
    }

    /// Ride an **already-authenticated** SSH session another owner holds (a VNC
    /// SSH tunnel's, #4191): opens one SFTP subsystem channel on it now, with no
    /// second login and no new host-key check.
    ///
    /// The browser never reconnects on its own — it has no config to dial with —
    /// so once the owner disconnects the session (e.g. the tunnel is torn down),
    /// every operation fails rather than silently logging in again.
    ///
    /// It reports no filesystem identity: see
    /// [`from_session_identified`](Self::from_session_identified).
    pub async fn from_session(session: Arc<SshSession>) -> Result<Self, FileError> {
        Self::riding(session, None).await
    }

    /// [`from_session`](Self::from_session) for a session its owner dialled
    /// to a server of known `identity` (#5439,
    /// [`FilesystemIdentity::ssh`] of the owner's config): the browser
    /// reports it, as a browser that dialled the server itself would, so a
    /// paste between it and another session to the server is guarded. It
    /// still never dials, and holds no secret.
    pub async fn from_session_identified(
        session: Arc<SshSession>,
        identity: FilesystemIdentity,
    ) -> Result<Self, FileError> {
        Self::riding(session, Some(identity)).await
    }

    async fn riding(
        session: Arc<SshSession>,
        identity: Option<FilesystemIdentity>,
    ) -> Result<Self, FileError> {
        let sftp = sftp::open_sftp_subsystem(&session)
            .await
            .map_err(|e| FileError::OperationFailed(e.to_string()))?;
        let lister = open_lister(&session).await;
        Ok(Self {
            config: SshConfig::default(),
            state: Arc::new(Mutex::new(Some(SftpState {
                session,
                _gateway: None,
                sftp: Arc::new(sftp),
                lister,
                posix_rename: std::sync::OnceLock::new(),
            }))),
            identity: Some(identity.unwrap_or_default()),
            // A riding browser never dials, so it never raises a prompt.
            prompt_connection_name: None,
        })
    }

    /// Eagerly open the SFTP session, surfacing any connection/auth failure now
    /// rather than on the first operation.
    ///
    /// The browser otherwise connects lazily; callers that need an "open fails
    /// loudly" contract (e.g. the desktop `sftp_open` command, which returns a
    /// session id only once the connection succeeds) call this right after
    /// [`new`](Self::new).
    pub async fn connect(&self) -> Result<(), FileError> {
        self.ensure_connected().await
    }

    /// Report whether an exec (command) channel can be opened and used on the
    /// SSH connection backing this SFTP session.
    ///
    /// Runs the shared [`probe_exec_capability`](super::exec::probe_exec_capability)
    /// marker probe over an exec channel: a normal SSH+shell connection echoes it
    /// (`true`); an SFTP-only / relayed connection (e.g. `ForceCommand
    /// internal-sftp`) cannot run the command (`false`). Lets the file editor know
    /// whether privilege-elevated writes — which need a shell to run `sudo` — are
    /// possible. Pushed into core so the desktop `SftpSession` no longer forks it
    /// (#2104, issue-body item 1).
    pub async fn has_exec_capability(&self) -> Result<bool, FileError> {
        // Out of the browser lock: the probe starts a process on the server.
        let session = self.session_handle().await?;
        Ok(super::exec::probe_exec_capability(&session).await)
    }

    /// Open a **dedicated** SFTP channel on a fresh channel off the same
    /// authenticated SSH connection, wrapped in an [`SftpTransferChannel`].
    ///
    /// Used by the cancellable transfer subsystem (#1245): the returned channel
    /// owns its own SSH channel, so a chunked copy can run on it without holding
    /// this browser's lock — keeping directory listing / navigation live on the
    /// browsing channel during a transfer. Returning the [`SftpTransferChannel`]
    /// wrapper (rather than the raw russh session) keeps the russh-sftp types
    /// encapsulated in core, so the desktop transfer subsystem drives the core
    /// API rather than russh directly (#2104 item 1, #2236 item 2).
    ///
    /// The open runs **outside** the browser lock (#10039): starting an `sftp`
    /// subsystem makes the server start a process (`sftp-server.exe` on a
    /// Windows OpenSSH host), which can take seconds on a loaded host, and
    /// every listing and `stat` of this session would wait behind it.
    pub async fn open_dedicated_channel(&self) -> Result<SftpTransferChannel, FileError> {
        let session = self.session_handle().await?;
        let sftp = open_subsystem_timed(&session, "transfer")
            .await
            .map_err(|e| FileError::OperationFailed(e.to_string()))?;
        Ok(SftpTransferChannel { sftp })
    }

    /// A channel of its own to stream one file on (#8002), so its requests
    /// may wait as long as a slow link needs while the browsing session keeps
    /// the short timeout listings rely on. A server that refuses another
    /// channel streams on the browsing session, as before.
    ///
    /// Like [`open_dedicated_channel`](Self::open_dedicated_channel), the open
    /// runs outside the browser lock (#10039).
    async fn stream_channel(&self) -> Result<stream::StreamChannel, FileError> {
        self.ensure_connected().await?;
        let (session, browsing) = {
            let guard = self.state.lock().await;
            let state = guard.as_ref().ok_or_else(not_connected)?;
            (state.session.clone(), state.sftp.clone())
        };
        Ok(match open_subsystem_timed(&session, "stream").await {
            Ok(own) => stream::StreamChannel::own(own),
            Err(e) => {
                tracing::warn!(
                    "SFTP stream channel unavailable, streaming on the browsing one: {e}"
                );
                stream::StreamChannel::shared(browsing)
            }
        })
    }

    /// The channels a listing runs on, connecting first: taken out of the
    /// browser lock, so a large folder never stalls the session's other file
    /// operations (#7724).
    async fn listing_channels(
        &self,
    ) -> Result<(Arc<SftpSession>, Option<Arc<RawSftpSession>>), FileError> {
        self.ensure_connected().await?;
        let guard = self.state.lock().await;
        let state = guard.as_ref().ok_or_else(not_connected)?;
        Ok((state.sftp.clone(), state.lister.clone()))
    }

    /// What this connection's server answered about
    /// `posix-rename@openssh.com`, when something already asked (#9214).
    /// `None` before that, or while not connected.
    pub(super) async fn known_posix_rename(&self) -> Option<bool> {
        let guard = self.state.lock().await;
        guard
            .as_ref()
            .and_then(|state| state.posix_rename.get().copied())
    }

    /// Remember what this connection's server answered about
    /// `posix-rename@openssh.com` (#9214). A reconnect asks again.
    pub(super) async fn remember_posix_rename(&self, offered: bool) {
        let guard = self.state.lock().await;
        if let Some(state) = guard.as_ref() {
            let _ = state.posix_rename.set(offered);
        }
    }

    /// The authenticated SSH session this browser rides, connecting first.
    async fn session_handle(&self) -> Result<Arc<SshSession>, FileError> {
        self.ensure_connected().await?;
        let guard = self.state.lock().await;
        let state = guard.as_ref().ok_or_else(not_connected)?;
        Ok(state.session.clone())
    }

    /// Best-effort size (in bytes) of a remote file via SFTP `stat`.
    ///
    /// Returns `0` when the size is unavailable — the transfer UI treats
    /// `total == 0` as indeterminate and shows a spinner rather than a
    /// percentage. Never errors, mirroring the previous desktop behavior.
    pub async fn remote_size(&self, path: &str) -> u64 {
        if self.ensure_connected().await.is_err() {
            return 0;
        }
        let guard = self.state.lock().await;
        let Some(state) = guard.as_ref() else {
            return 0;
        };
        let Ok(path) = wire(path) else {
            return 0;
        };
        match state.sftp.metadata(path).await {
            Ok(meta) => meta.size.unwrap_or(0),
            Err(_) => 0,
        }
    }

    /// Resolve a [home-relative](is_home_relative) `path` (`~`, `~/…`) against
    /// the login directory (SFTP `realpath` of `.`). SFTP servers do not expand
    /// `~` — a `readdir` of `~` answers "No such file" — yet the file browser
    /// starts a session that reports no cwd (an SFTP-only host) at `~`. Other
    /// paths pass through without a round-trip.
    ///
    /// A Git Bash drive path (`/c/Users/me`, as that shell's hook reports its
    /// directory) becomes the server's own `/C:/Users/me` when the login
    /// directory says the server is a Windows one (#6147).
    async fn resolve_home(&self, path: &str) -> Result<String, FileError> {
        let msys = is_msys_drive_path(path);
        if !is_home_relative(path) && !msys {
            return Ok(path.to_string());
        }
        self.ensure_connected().await?;
        let guard = self.state.lock().await;
        let state = guard.as_ref().ok_or_else(not_connected)?;
        let home = sftp_ops::realpath(&state.sftp, ".").await?;
        if msys {
            return Ok(windows_sftp_path(path, &home).unwrap_or_else(|| path.to_string()));
        }
        Ok(expand_home_relative(path, &home))
    }

    /// Ensure the SFTP session is connected, opening it if needed.
    async fn ensure_connected(&self) -> Result<(), FileError> {
        let mut guard = self.state.lock().await;
        if guard.is_some() {
            return Ok(());
        }

        // Reach the target directly, or through its pooled jump-host gateway when
        // a ProxyJump chain is configured (#939). The login runs on whichever
        // task first used the browser; its host-key prompt still names the
        // connection the browser was built for (#5943).
        let (session, _registry, gateway) = super::prompt_owner::with_prompt_connection_name(
            self.prompt_connection_name.as_deref(),
            connect_target(&self.config, None),
        )
        .await
        .map_err(|e| FileError::OperationFailed(format!("SFTP connection failed: {e}")))?;

        let sftp = sftp::open_sftp_subsystem(&session)
            .await
            .map_err(|e| FileError::OperationFailed(e.to_string()))?;
        let lister = open_lister(&session).await;

        *guard = Some(SftpState {
            session: Arc::new(session),
            _gateway: gateway,
            sftp: Arc::new(sftp),
            lister,
            posix_rename: std::sync::OnceLock::new(),
        });

        Ok(())
    }
}

/// A subsystem start slower than this is logged (#10039).
const SLOW_SUBSYSTEM_OPEN: std::time::Duration = std::time::Duration::from_secs(1);

/// Start an `sftp` subsystem on its own channel of `session`, logging how
/// long a slow start took (#10039): the server starts a process for each one,
/// so a loaded host shows up here first. `purpose` names the caller.
async fn open_subsystem_timed(
    session: &SshSession,
    purpose: &'static str,
) -> Result<SftpSession, sftp::OpenSftpError> {
    let started = std::time::Instant::now();
    let opened = sftp::open_sftp_subsystem(session).await;
    let elapsed = started.elapsed();
    if elapsed >= SLOW_SUBSYSTEM_OPEN {
        tracing::info!(
            purpose,
            elapsed_ms = u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX),
            ok = opened.is_ok(),
            "slow SFTP subsystem start"
        );
    }
    opened
}

/// A dedicated SFTP channel for a single background file transfer (#1245, #2236).
///
/// Wraps a russh SFTP session bound to its **own** SSH channel, so a chunked,
/// cancellable copy runs on it without holding the browsing session's lock —
/// keeping directory listing / navigation live during a transfer. Obtained via
/// [`SftpFileBrowser::open_dedicated_channel`].
///
/// Keeping the raw russh-sftp types encapsulated behind this wrapper means the
/// desktop transfer subsystem streams through the core API (`open_read` /
/// `create_write` / `remove_file`) rather than manipulating `russh_sftp` types
/// directly (#2236 item 2). The returned file handles implement
/// [`AsyncRead`](tokio::io::AsyncRead) / [`AsyncWrite`](tokio::io::AsyncWrite),
/// so the caller drives the chunked copy loop without naming a russh type.
pub struct SftpTransferChannel {
    sftp: SftpSession,
}

/// The most bytes a [`SftpTransferChannel`] writer can report written that the
/// server has not yet acknowledged.
///
/// The writer pipelines its writes, and a server that refuses one may still
/// accept the ones after it, so the error surfaces only after later bytes were
/// counted and the file has a hole. A failed attempt therefore cannot trust its
/// last window of counted bytes: the next one resumes before it (#7825).
pub fn sftp_unacked_write_window() -> u64 {
    let config = russh_sftp::client::Config::default();
    // Each write carries at most `max_write_packet_len` bytes of data.
    config.max_concurrent_writes as u64 * u64::from(config.max_write_packet_len)
}

/// Whether `e` is the status a server gives without saying why.
fn is_bare_failure(e: &russh_sftp::client::error::Error) -> bool {
    matches!(e, russh_sftp::client::error::Error::Status(s) if s.status_code == StatusCode::Failure)
}

/// The error of a refused open. SFTP has no status for "in use": a server on
/// Windows answers a bare `Failure` for a file that another handle has open, so
/// for a file that is there that is named as the likely reason (#6040).
async fn open_failed(
    sftp: &SftpSession,
    path: &str,
    what: &str,
    e: russh_sftp::client::error::Error,
) -> FileError {
    let in_use = is_bare_failure(&e)
        && match wire(path) {
            Ok(bytes) => sftp
                .metadata(bytes)
                .await
                .is_ok_and(|meta| meta.file_type().is_file()),
            Err(_) => false,
        };
    let hint = if in_use {
        ". The file may still be open, for example in a connection that was lost"
    } else {
        ""
    };
    // A refusal that says why is typed by it (#9130): a transfer row then
    // words "you don't have permission" instead of the server's status text.
    FileError::from_kind(
        super::sftp_failure::status_kind(&e),
        format!("{what}: {e}{hint}"),
    )
}

impl SftpTransferChannel {
    /// Open an existing remote file for streaming reads (the download source).
    ///
    /// The returned handle implements [`AsyncRead`](tokio::io::AsyncRead), so the
    /// caller reads it in chunks without touching russh directly.
    pub async fn open_read(&self, path: &str) -> Result<File, FileError> {
        match self.sftp.open(wire(path)?).await {
            Ok(file) => Ok(self.streaming(file)),
            Err(e) => Err(open_failed(&self.sftp, path, "open remote file failed", e).await),
        }
    }

    /// `file`, once this channel lets its pipelined requests wait as long as a
    /// slow link needs (#7995). Each caller streams under its own stall guard,
    /// which ends a stream that stops moving.
    fn streaming(&self, file: File) -> File {
        sftp::allow_slow_streams(&self.sftp);
        file
    }

    /// Create (truncating) a remote file for streaming writes (the upload
    /// destination).
    ///
    /// The returned handle implements [`AsyncWrite`](tokio::io::AsyncWrite), so
    /// the caller writes it in chunks without touching russh directly.
    pub async fn create_write(&self, path: &str) -> Result<File, FileError> {
        match self.sftp.create(wire(path)?).await {
            Ok(file) => Ok(self.streaming(file)),
            Err(e) => Err(open_failed(&self.sftp, path, "create remote file failed", e).await),
        }
    }

    /// Create `path` as a new, empty remote file, failing when anything is
    /// already there (`CREATE | EXCLUDE`, the SFTP form of `O_EXCL`; #4299).
    ///
    /// Never truncates and never follows a dangling symbolic link, so the
    /// caller owns the file it gets. A refusal because the name is taken is
    /// reported like any other failure (SFTP v3 has no dedicated status for
    /// it); re-check the path to tell a clash from a real error.
    pub async fn create_new(&self, path: &str) -> Result<(), FileError> {
        let mut file = self
            .sftp
            .open_with_flags(
                wire(path)?,
                OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE,
            )
            .await
            .map_err(|e| {
                FileError::OperationFailed(format!("create new remote file failed: {e}"))
            })?;
        file.shutdown()
            .await
            .map_err(|e| FileError::OperationFailed(format!("close new remote file failed: {e}")))
    }

    /// Open an existing remote file for streaming reads, seeked to `offset`
    /// (the resume source for a download).
    ///
    /// Opens read-only and positions the file pointer at `offset` so the copy
    /// loop reads only the not-yet-fetched tail. `offset == 0` is equivalent to
    /// [`open_read`](Self::open_read). The returned handle implements
    /// [`AsyncRead`](tokio::io::AsyncRead).
    ///
    /// An error at a non-zero `offset` (a server that refuses `SSH_FXP_READ`
    /// past EOF, or the file having shrunk) lets the caller fall back to a
    /// restart-from-zero resume.
    pub async fn open_read_at(&self, path: &str, offset: u64) -> Result<File, FileError> {
        let mut file = self.open_read(path).await?;
        if offset > 0 {
            file.seek(SeekFrom::Start(offset)).await.map_err(|e| {
                FileError::OperationFailed(format!("seek remote read to {offset} failed: {e}"))
            })?;
        }
        Ok(file)
    }

    /// Open a remote file for streaming writes at `offset`, **without
    /// truncating** an existing partial (the resume destination for an upload).
    ///
    /// Opens with `CREATE | WRITE` (never `TRUNCATE`) and seeks to `offset`, so
    /// a resumed upload writes to byte `offset` onward and preserves the bytes
    /// already present. For a fresh (truncating) transfer use
    /// [`create_write`](Self::create_write) (`offset == 0` here does not
    /// truncate, so the caller chooses the truncating vs appending open
    /// explicitly). The returned handle implements
    /// [`AsyncWrite`](tokio::io::AsyncWrite).
    ///
    /// An error at a non-zero `offset` lets the caller fall back to a
    /// restart-from-zero resume.
    pub async fn open_write_at(&self, path: &str, offset: u64) -> Result<File, FileError> {
        let flags = OpenFlags::CREATE | OpenFlags::WRITE;
        let mut file = match self.sftp.open_with_flags(wire(path)?, flags).await {
            Ok(file) => self.streaming(file),
            Err(e) => {
                let what = "open remote file for append failed";
                return Err(open_failed(&self.sftp, path, what, e).await);
            }
        };
        if offset > 0 {
            file.seek(SeekFrom::Start(offset)).await.map_err(|e| {
                FileError::OperationFailed(format!("seek remote write to {offset} failed: {e}"))
            })?;
        }
        Ok(file)
    }

    /// Whether the filesystem holding `path` has (almost) no space left, per
    /// `statvfs@openssh.com` on its folder (#9130). `false` when the server
    /// does not offer the extension or the query fails, so a bare
    /// `SSH_FX_FAILURE` is only read as a full disk on evidence.
    pub async fn out_of_space(&self, path: &str) -> bool {
        matches!(
            self.folder_fs_info(path).await,
            Some(stat) if super::sftp_failure::no_space_left(&stat)
        )
    }

    /// Bytes free for this account on the filesystem holding `path`, per
    /// `statvfs@openssh.com` on its folder (#9135): the pre-flight check of
    /// an upload. `None` when the server does not offer the extension or the
    /// query fails, so a server that cannot say is never refused.
    pub async fn available_space(&self, path: &str) -> Option<u64> {
        self.folder_fs_info(path)
            .await
            .map(|stat| super::sftp_failure::available_bytes(&stat))
    }

    /// The `statvfs@openssh.com` reply for the folder of `path`, if the
    /// server gives one.
    async fn folder_fs_info(&self, path: &str) -> Option<russh_sftp::extensions::Statvfs> {
        // A raw (non-UTF-8) address is asked about itself: the partial a
        // failed write leaves is there.
        let folder = match path.rfind('/') {
            _ if crate::files::raw_path::is_raw_address(path) => path,
            Some(0) => "/",
            Some(i) => &path[..i],
            None => ".",
        };
        let bytes = wire(folder).ok()?;
        self.sftp.fs_info(bytes).await.ok().flatten()
    }

    /// Best-effort size (in bytes) of a remote file via SFTP `stat`, used to
    /// byte-verify a resume offset before appending.
    ///
    /// Returns `None` when the size is unavailable or the file does not exist,
    /// so the caller treats an un-stattable destination as "cannot trust the
    /// partial" and restarts from zero.
    pub async fn remote_file_size(&self, path: &str) -> Option<u64> {
        self.sftp
            .metadata(wire(path).ok()?)
            .await
            .ok()
            .and_then(|m| m.size)
    }

    /// Shorten a remote file to `len` bytes via SFTP `setstat` (size only), then
    /// confirm the new size with `stat` — how a resumed upload drops the bytes a
    /// crash left past its last checkpoint (#5611).
    ///
    /// A server that refuses the size change, or reports any other size after
    /// it, fails the call, so the caller restarts the upload from zero instead
    /// of appending to a partial it could not verify.
    pub async fn truncate_file(&self, path: &str, len: u64) -> Result<(), FileError> {
        let attrs = russh_sftp::protocol::FileAttributes {
            size: Some(len),
            ..Default::default()
        };
        self.sftp
            .set_metadata(wire(path)?, attrs)
            .await
            .map_err(|e| FileError::OperationFailed(format!("trim remote file failed: {e}")))?;
        match self.remote_file_size(path).await {
            Some(size) if size == len => Ok(()),
            other => Err(FileError::OperationFailed(format!(
                "remote file holds {other:?} bytes after the trim, expected {len}"
            ))),
        }
    }

    /// Best-effort identity (size + mtime) of a remote file via SFTP `stat`, used
    /// to detect a **source** that changed between resumed attempts
    /// (#3567). `None` when the file is absent or reports no size, so the caller
    /// cannot trust a resume against it and restarts from zero.
    pub async fn remote_fingerprint(&self, path: &str) -> Option<SourceFingerprint> {
        let meta = self.sftp.metadata(wire(path).ok()?).await.ok()?;
        Some(SourceFingerprint {
            size: meta.size?,
            mtime: meta.mtime.map(u64::from),
        })
    }

    /// The `rwx` bits of the remote file `path`, which a file a transfer
    /// creates from it carries (#7727). `None` when it is missing, a folder,
    /// or the server reports no permissions.
    pub async fn remote_mode(&self, path: &str) -> Option<u32> {
        use crate::files::transfer::mode::carried_mode;
        let meta = self.sftp.metadata(wire(path).ok()?).await.ok()?;
        if meta.is_dir() {
            return None;
        }
        meta.permissions.map(carried_mode)
    }

    /// Give the remote file `path` the bits `mode` (SFTP `setstat`).
    pub async fn set_mode(&self, path: &str, mode: u32) -> Result<(), FileError> {
        let attrs = russh_sftp::protocol::FileAttributes {
            permissions: Some(mode),
            ..Default::default()
        };
        self.sftp
            .set_metadata(wire(path)?, attrs)
            .await
            .map_err(|e| FileError::OperationFailed(format!("set remote mode failed: {e}")))
    }

    /// Make the remote file `path` owner-only before any byte is written to
    /// it (#7727): created so when missing (never truncated when there, and
    /// opened only for reading), and
    /// narrowed when the server ignored the create mode or the file was
    /// already there.
    pub async fn make_private(&self, path: &str) -> Result<(), FileError> {
        use crate::files::transfer::mode::PRIVATE_MODE;
        let attrs = russh_sftp::protocol::FileAttributes {
            permissions: Some(PRIVATE_MODE),
            ..Default::default()
        };
        // Opened for reading: nothing is written through this handle.
        let flags = OpenFlags::CREATE | OpenFlags::READ;
        let mut file = self
            .sftp
            .open_with_flags_and_attributes(wire(path)?, flags, attrs)
            .await
            .map_err(|e| FileError::OperationFailed(format!("create remote file failed: {e}")))?;
        file.shutdown()
            .await
            .map_err(|e| FileError::OperationFailed(format!("close remote file failed: {e}")))?;
        self.set_mode(path, PRIVATE_MODE).await
    }

    /// Remove a partial upload. A server on Windows refuses with a bare
    /// `Failure` while the stopped upload's handle is still open, so that is
    /// asked again for up to two seconds.
    pub async fn remove_partial(&self, path: &str) -> Result<(), FileError> {
        let mut again = 8;
        loop {
            match self.sftp.remove_file(wire(path)?).await {
                Err(e) if again > 0 && is_bare_failure(&e) => {
                    again -= 1;
                    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                }
                removed => {
                    return removed.map_err(|e| {
                        FileError::OperationFailed(format!("remove remote file failed: {e}"))
                    })
                }
            }
        }
    }

    /// Remove a remote file — used to clean up a partial upload on cancel/error.
    pub async fn remove_file(&self, path: &str) -> Result<(), FileError> {
        self.sftp
            .remove_file(wire(path)?)
            .await
            .map_err(|e| FileError::OperationFailed(format!("remove remote file failed: {e}")))
    }
}

#[async_trait::async_trait]
impl FileBrowser for SftpFileBrowser {
    async fn list_dir(&self, path: &str) -> Result<Vec<FileEntry>, FileError> {
        let path = &self.resolve_home(path).await?;
        let (channel, lister) = self.listing_channels().await?;
        // On the listing channel a folder over the bound is refused after
        // reading no more than the bound (#7736).
        let bytes = wire(path)?;
        let listed = match lister {
            Some(raw) => sftp::list_dir_raw(&raw, &bytes).await,
            None => sftp::list_dir(&channel, &bytes).await,
        };
        listed.map_err(|e| e.into_file_error(|e| op_error("readdir", path, e)))
    }

    async fn read_file(&self, path: &str) -> Result<Vec<u8>, FileError> {
        let path = &self.resolve_home(path).await?;
        let (browsing, _) = self.listing_channels().await?;

        // Reject an oversized file up front so a multi-GB / hostile file is never
        // streamed into memory. `stat` may not report a size (returns
        // `None`), in which case the bounded read below is the backstop.
        if let Ok(meta) = browsing.metadata(wire(path)?).await {
            if let Some(size) = meta.size {
                crate::files::check_read_size(size)?;
            }
        }

        let channel = self.stream_channel().await?;
        let sftp = channel.for_requests();
        let file = match sftp.open(wire(path)?).await {
            Ok(file) => file,
            Err(e) => return Err(open_failed(sftp, path, "open failed", e).await),
        };
        channel.for_streams();

        // Defense-in-depth: cap the streaming read at the limit regardless of what
        // `stat` advertised, so a server that under-reports its size cannot slip a
        // huge file past the up-front check. Read at most `limit + 1` bytes; going
        // past the limit means the file exceeds the cap.
        let limit = crate::files::MAX_REMOTE_READ_BYTES;
        let data = stream::read_to_end_and_close(file, limit)
            .await
            .map_err(|e| handle_io_error("read", path, e))?;
        if data.len() as u64 > limit {
            return Err(FileError::TooLarge {
                size: data.len() as u64,
                limit,
            });
        }

        Ok(data)
    }

    /// Saves through a partial moved over the file, so an interrupted save
    /// leaves the old file whole (#7725); see [`SftpFileBrowser::save_replacing`].
    async fn write_file(&self, path: &str, data: &[u8]) -> Result<(), FileError> {
        let path = &self.resolve_home(path).await?;
        self.save_replacing(path, data).await
    }

    async fn delete(&self, path: &str) -> Result<(), FileError> {
        let path = &self.resolve_home(path).await?;
        self.ensure_connected().await?;
        let guard = self.state.lock().await;
        let state = guard.as_ref().ok_or_else(not_connected)?;

        // `lstat`, not `stat`: a link is removed as the link itself, whatever
        // it points at, and a dangling link can be removed at all (#7729).
        let meta = state
            .sftp
            .symlink_metadata(wire(path)?)
            .await
            .map_err(|e| op_error("lstat", path, e))?;

        if meta.is_dir() {
            state
                .sftp
                .remove_dir(wire(path)?)
                .await
                .map_err(|e| op_error("rmdir", path, e))?;
        } else {
            state
                .sftp
                .remove_file(wire(path)?)
                .await
                .map_err(|e| op_error("unlink", path, e))?;
        }

        Ok(())
    }

    async fn rename(&self, from: &str, to: &str) -> Result<(), FileError> {
        let from = &self.resolve_home(from).await?;
        let to = &self.resolve_home(to).await?;
        self.ensure_connected().await?;
        let guard = self.state.lock().await;
        let state = guard.as_ref().ok_or_else(not_connected)?;

        state
            .sftp
            .rename(wire(from)?, wire(to)?)
            .await
            .map_err(|e| op_error("rename", from, e))?;

        Ok(())
    }

    async fn mkdir(&self, path: &str) -> Result<(), FileError> {
        let path = &self.resolve_home(path).await?;
        self.ensure_connected().await?;
        let guard = self.state.lock().await;
        let state = guard.as_ref().ok_or_else(not_connected)?;

        state
            .sftp
            .create_dir(wire(path)?)
            .await
            .map_err(|e| op_error("mkdir", path, e))?;

        Ok(())
    }

    async fn stat(&self, path: &str) -> Result<FileEntry, FileError> {
        let path = &self.resolve_home(path).await?;
        self.ensure_connected().await?;
        let guard = self.state.lock().await;
        let state = guard.as_ref().ok_or_else(not_connected)?;

        sftp::stat(&state.sftp, &wire(path)?)
            .await
            .map_err(|e| stat_error(path, e))
    }

    async fn set_permissions(&self, path: &str, mode: u32) -> Result<(), FileError> {
        let path = &self.resolve_home(path).await?;
        self.ensure_connected().await?;
        let guard = self.state.lock().await;
        let state = guard.as_ref().ok_or_else(not_connected)?;

        // Send an SFTP `setstat` carrying only the permission attribute (the low
        // 12 mode bits); every other field stays `None` so the server changes
        // nothing but the mode, matching `chmod` semantics.
        let attrs = russh_sftp::protocol::FileAttributes {
            permissions: Some(mode & 0o7777),
            ..Default::default()
        };
        state
            .sftp
            .set_metadata(wire(path)?, attrs)
            .await
            .map_err(|e| mutation_error(Mutation::Chmod, path, e))?;

        Ok(())
    }

    async fn set_owner(
        &self,
        path: &str,
        uid: Option<u32>,
        gid: Option<u32>,
    ) -> Result<(), FileError> {
        self.ensure_connected().await?;
        let guard = self.state.lock().await;
        let state = guard.as_ref().ok_or_else(not_connected)?;

        // The SFTP UIDGID attribute carries uid and gid together, so an
        // unspecified side is filled from the file's current metadata rather than
        // reset to 0 — matching `chown`'s "leave unchanged" semantics.
        let current = state
            .sftp
            .metadata(wire(path)?)
            .await
            .map_err(|e| mutation_error(Mutation::Chown, path, e))?;

        let attrs = russh_sftp::protocol::FileAttributes {
            uid: Some(uid.or(current.uid).unwrap_or(0)),
            gid: Some(gid.or(current.gid).unwrap_or(0)),
            ..Default::default()
        };
        state
            .sftp
            .set_metadata(wire(path)?, attrs)
            .await
            .map_err(|e| mutation_error(Mutation::Chown, path, e))?;

        Ok(())
    }

    async fn create_symlink(&self, target: &str, link_path: &str) -> Result<(), FileError> {
        self.ensure_connected().await?;
        let guard = self.state.lock().await;
        let state = guard.as_ref().ok_or_else(not_connected)?;

        // OpenSSH's sftp-server reads SSH_FXP_SYMLINK's two paths in reverse
        // order (its PROTOCOL file documents the swap), and every mainstream
        // client sends them that way. russh-sftp's `symlink(path, target)`
        // writes `path` first, so the target goes first here: the server then
        // creates `link_path` pointing at `target` (#5320).
        state
            .sftp
            .symlink(wire(target)?, wire(link_path)?)
            .await
            .map_err(|e| mutation_error(Mutation::Symlink, link_path, e))?;

        Ok(())
    }

    async fn copy(&self, src: &str, dest: &str) -> Result<(), FileError> {
        // Before the lock below: opening it takes the lock too.
        let channel = self.stream_channel().await?;
        let guard = self.state.lock().await;
        let state = guard.as_ref().ok_or_else(not_connected)?;

        // Same-backend server-side copy: stream the bytes over this SFTP session.
        // Cross-backend / remote↔remote copy is the transfer subsystem's job
        // and is deliberately not routed here.
        let src_is_dir = state
            .sftp
            .metadata(wire(src)?)
            .await
            .map(|meta| meta.is_dir())
            .unwrap_or(false);
        ensure_copy_allowed(&state.sftp, src, dest, src_is_dir).await?;
        sftp_copy_path(&state.sftp, state.lister.as_deref(), &channel, src, dest).await
    }

    /// Expose the concrete browser so a session-scoped caller holding only a
    /// `&dyn FileBrowser` can `downcast_ref::<SftpFileBrowser>()` and reach the
    /// SFTP advanced ops ([`SftpAdvancedOps`]), the exec-capability probe, and the
    /// owned transfer handle — none of which fit on the shared [`FileBrowser`]
    /// trait (#2312).
    fn as_any(&self) -> Option<&dyn Any> {
        Some(self)
    }

    fn ranged(&self) -> Option<&dyn RangedFileAccess> {
        Some(self)
    }

    fn paged_listing(&self) -> Option<&dyn PagedListing> {
        Some(self)
    }

    /// The server, user and route of this browser's config (#5355). A
    /// browser riding a borrowed session ([`from_session`](Self::from_session))
    /// has no config, so no id.
    fn filesystem_id(&self) -> Option<crate::files::shared_fs::FilesystemId> {
        match &self.identity {
            Some(identity) => identity.id.clone(),
            None => crate::files::shared_fs::FilesystemId::ssh(&self.config),
        }
    }

    /// The server whatever the login, loopback names folded (#5430): another
    /// login, or `localhost` vs `127.0.0.1`, may see the same files.
    fn filesystem_hint(&self) -> Option<crate::files::shared_fs::FilesystemHint> {
        match &self.identity {
            Some(identity) => identity.hint.clone(),
            None => crate::files::shared_fs::FilesystemHint::ssh(&self.config),
        }
    }

    /// SFTP names files by bytes and every operation decodes a raw address
    /// (#7825), also on a browser riding a borrowed session, which has no
    /// filesystem id (#7946).
    fn keeps_raw_names(&self) -> bool {
        true
    }

    /// SFTP `setstat` / `symlink` back chmod, chown and symlink creation.
    fn attribute_ops(&self) -> crate::files::FileAttributeOps {
        crate::files::FileAttributeOps::ALL
    }
}

/// Paged listings on the listing channel (#7736): a page reads the folder
/// only up to its end. Without the channel the folder is read whole and must
/// fit one listing, as before.
#[async_trait::async_trait]
impl PagedListing for SftpFileBrowser {
    async fn list_dir_page(&self, path: &str, page: PageRequest) -> Result<ListPage, FileError> {
        let path = &self.resolve_home(path).await?;
        let (channel, lister) = self.listing_channels().await?;
        let bytes = wire(path)?;
        let listed = match lister {
            Some(raw) => sftp::list_dir_page(&raw, &bytes, page).await,
            None => match sftp::list_dir(&channel, &bytes).await {
                Ok(all) => crate::files::listing::page_of_listing(all, page)
                    .map_err(sftp::ListDirError::TooLarge),
                Err(e) => Err(e),
            },
        };
        listed.map_err(|e| e.into_file_error(|e| op_error("readdir", path, e)))
    }
}

/// Offset-addressed SFTP reads and writes (#3587): what an agent-hosted SSH
/// session's queued transfer moves through, one bounded slice per call. Each
/// call holds the browsing session only for that slice, so listing stays live
/// between chunks.
#[async_trait::async_trait]
impl RangedFileAccess for SftpFileBrowser {
    async fn read_range(&self, path: &str, offset: u64, len: u32) -> Result<Vec<u8>, FileError> {
        let path = &self.resolve_home(path).await?;
        self.ensure_connected().await?;
        let guard = self.state.lock().await;
        let state = guard.as_ref().ok_or_else(not_connected)?;
        let mut file = match state.sftp.open(wire(path)?).await {
            Ok(file) => file,
            Err(e) => return Err(open_failed(&state.sftp, path, "open failed", e).await),
        };
        if offset > 0 {
            file.seek(SeekFrom::Start(offset))
                .await
                .map_err(|e| FileError::OperationFailed(format!("seek failed: {e}")))?;
        }
        let mut data = Vec::with_capacity(len as usize);
        file.take(u64::from(len))
            .read_to_end(&mut data)
            .await
            .map_err(|e| FileError::OperationFailed(format!("read failed: {e}")))?;
        Ok(data)
    }

    async fn write_range(&self, path: &str, offset: u64, data: &[u8]) -> Result<(), FileError> {
        let path = &self.resolve_home(path).await?;
        self.ensure_connected().await?;
        let guard = self.state.lock().await;
        let state = guard.as_ref().ok_or_else(not_connected)?;
        let mut file = if offset == 0 {
            match state.sftp.create(wire(path)?).await {
                Ok(file) => file,
                Err(e) => return Err(open_failed(&state.sftp, path, "create failed", e).await),
            }
        } else {
            let present = state
                .sftp
                .metadata(wire(path)?)
                .await
                .map_err(|e| FileError::OperationFailed(format!("stat failed: {e}")))?
                .size
                .unwrap_or_default();
            if present != offset {
                return Err(crate::files::ranged::offset_mismatch(path, present, offset));
            }
            let mut file = match state
                .sftp
                .open_with_flags(wire(path)?, OpenFlags::WRITE)
                .await
            {
                Ok(file) => file,
                Err(e) => return Err(open_failed(&state.sftp, path, "open failed", e).await),
            };
            file.seek(SeekFrom::Start(offset))
                .await
                .map_err(|e| FileError::OperationFailed(format!("seek failed: {e}")))?;
            file
        };
        file.write_all(data)
            .await
            .map_err(|e| FileError::OperationFailed(format!("write failed: {e}")))?;
        // Wait for every ack and close the handle, so the slice counts as
        // written only once the server has it.
        file.shutdown()
            .await
            .map_err(|e| FileError::OperationFailed(format!("write failed: {e}")))?;
        Ok(())
    }

    /// Shorten a regular remote file via SFTP `setstat` (#5736): `lstat`
    /// first, so a symlink, directory or special file in `path`'s place is
    /// refused and a `len` past the current size never extends the file; the
    /// size is measured again afterwards.
    async fn shorten(&self, path: &str, len: u64) -> Result<u64, FileError> {
        let path = &self.resolve_home(path).await?;
        self.ensure_connected().await?;
        let guard = self.state.lock().await;
        let state = guard.as_ref().ok_or_else(not_connected)?;
        let meta = state
            .sftp
            .symlink_metadata(wire(path)?)
            .await
            .map_err(|e| stat_error(path, e))?;
        if !meta.file_type().is_file() {
            return Err(crate::files::ranged::shorten_not_regular(path));
        }
        let present = meta.size.unwrap_or_default();
        if len > present {
            return Err(crate::files::ranged::shorten_would_extend(
                path, present, len,
            ));
        }
        state
            .sftp
            .set_metadata(
                wire(path)?,
                russh_sftp::protocol::FileAttributes {
                    size: Some(len),
                    ..Default::default()
                },
            )
            .await
            .map_err(|e| FileError::OperationFailed(format!("trim failed: {e}")))?;
        state
            .sftp
            .symlink_metadata(wire(path)?)
            .await
            .map_err(|e| stat_error(path, e))?
            .size
            .ok_or_else(|| FileError::OperationFailed(format!("{path}: size unknown after trim")))
    }

    /// How an upload through an agent writes `dest` (#7370): what the
    /// session daemon of an agent-hosted SSH session answers a
    /// `connection.files.rename` plan with. The same decision a direct SFTP
    /// upload takes ([`SftpFileBrowser::plan_replace`]): staged where the
    /// server offers `posix-rename@openssh.com` and `dest` is not a symbolic
    /// link or a file with another hard link, in place otherwise.
    async fn replace_plan(
        &self,
        dest: &str,
        partial: &str,
    ) -> Result<crate::files::ReplacePlan, FileError> {
        let dest = self.resolve_home(dest).await?;
        let partial = self.resolve_home(partial).await?;
        Ok(self.plan_replace(&dest, &partial).await)
    }

    /// Move the finished partial over `dest` with `posix-rename@openssh.com`
    /// (#7370), keeping the mode of the file it replaces.
    async fn replace_file(&self, partial: &str, dest: &str) -> Result<(), FileError> {
        let dest = self.resolve_home(dest).await?;
        let partial = self.resolve_home(partial).await?;
        self.replace_with(&partial, &dest).await
    }
}

/// The address of a listed entry: its raw address when its path is not valid
/// UTF-8 (#7825), else its path.
fn entry_address(entry: &FileEntry) -> String {
    match &entry.raw_path {
        Some(raw) => crate::files::raw_path::raw_address(raw),
        None => entry.path.clone(),
    }
}

/// Recursively copy `src` → `dest` within a single SFTP session (same-backend).
///
/// Boxed because it recurses across `.await`. Files are streamed through the
/// client on `channel`, under its stall guard; directories are recreated and walked;
/// nested symlinks are preserved (recreated pointing at their original target
/// rather than followed), mirroring the local recursive copy in
/// [`copy_sync`](crate::files::local::copy_sync). A top-level `src` that is itself
/// a link is followed, matching `std::fs::copy`.
fn sftp_copy_path<'a>(
    sftp: &'a SftpSession,
    lister: Option<&'a RawSftpSession>,
    channel: &'a stream::StreamChannel,
    src: &'a str,
    dest: &'a str,
) -> Pin<Box<dyn Future<Output = Result<(), FileError>> + Send + 'a>> {
    Box::pin(async move {
        let src_bytes = wire(src)?;
        let meta = sftp
            .metadata(src_bytes.clone())
            .await
            .map_err(|e| FileError::OperationFailed(format!("stat failed: {e}")))?;

        if meta.is_dir() {
            sftp.create_dir(wire(dest)?)
                .await
                .map_err(|e| FileError::OperationFailed(format!("mkdir failed: {e}")))?;

            let readdir_failed = |e: sftp::ListDirError| {
                e.into_file_error(|e| FileError::OperationFailed(format!("readdir failed: {e}")))
            };
            // A folder of any size is copied a page at a time on the
            // listing channel (#7736); without one it must fit one listing.
            let mut cursor = Some(PageRequest::first());
            while let Some(request) = cursor.take() {
                let page = match lister {
                    Some(raw) => sftp::list_dir_page(raw, &src_bytes, request)
                        .await
                        .map_err(readdir_failed)?,
                    None => ListPage {
                        entries: sftp::list_dir(sftp, &src_bytes)
                            .await
                            .map_err(readdir_failed)?,
                        next_cursor: None,
                    },
                };
                if let Some(next) = page.next_cursor.as_deref() {
                    cursor = Some(PageRequest::parse(Some(next), None)?);
                }
                for entry in page.entries {
                    // By the bytes the server listed, so a name that is not
                    // valid UTF-8 is copied as itself (#7825).
                    let child_src = entry_address(&entry);
                    let child_src_bytes = wire(&child_src)?;
                    let name = sftp_path::file_name(&child_src_bytes);
                    let child_dest = sftp_path::child(dest, name)?;
                    if entry.is_symlink {
                        // Recreate the link verbatim (do not follow it): a link with an
                        // unreadable target is skipped rather than aborting the copy.
                        // The listing shows the target lossily; its bytes are read again.
                        if let Ok(target) = sftp.read_link(child_src_bytes.clone()).await {
                            // Target first: OpenSSH's reversed SYMLINK order, as in
                            // `create_symlink`.
                            sftp.symlink(target, wire(&child_dest)?)
                                .await
                                .map_err(|e| {
                                    FileError::OperationFailed(format!("symlink failed: {e}"))
                                })?;
                        }
                    } else {
                        sftp_copy_path(sftp, lister, channel, &child_src, &child_dest).await?;
                    }
                }
            }
        } else {
            // The bytes move on the stream channel, which may wait long for
            // a reply; the walk stays on the browsing session (#8002).
            let streams = channel.for_requests();
            let reader = match streams.open(src_bytes).await {
                Ok(file) => file,
                Err(e) => return Err(open_failed(streams, src, "open failed", e).await),
            };
            let writer = match streams.create(wire(dest)?).await {
                Ok(file) => file,
                Err(e) => return Err(open_failed(streams, dest, "create failed", e).await),
            };
            channel.for_streams();
            // The copy is there only once the server has closed it (#6040).
            stream::copy(reader, stream::Writer::new(writer))
                .await
                .map_err(|e| FileError::OperationFailed(format!("copy failed: {e}")))?;
        }
        Ok(())
    })
}

/// Advanced SFTP capabilities that complement [`FileBrowser`].
///
/// [`FileBrowser`] covers the portable file operations every backend shares
/// (list/read/write/delete/rename/stat/mkdir). This companion trait exposes the
/// three SSH-specific SFTP capabilities that historically lived only on the
/// desktop `SftpSession` (#2075/#2104): the authoritative writability probe, the
/// privilege-elevated (`sudo`) write, and `realpath`/canonicalize. Both the core
/// [`SftpFileBrowser`] and the desktop `SftpSession` delegate to the single
/// implementation in [`sftp_ops`], so the security-sensitive logic can never
/// drift between them.
///
/// It is deliberately a *separate* trait rather than methods on [`FileBrowser`]:
/// backends without an SSH exec channel (local, docker, FTP) cannot offer these,
/// so they stay off the shared capability trait (`FileBrowser`, onto which the
/// former `FileBackend` was converged in #2104).
#[async_trait::async_trait]
pub trait SftpAdvancedOps: Send {
    /// Authoritatively probe whether the connecting user can write `remote_path`.
    ///
    /// Opens the **existing** file for writing (`OpenFlags::WRITE` only — no
    /// `CREATE`/`TRUNCATE`/`APPEND`) so its contents are never modified. This
    /// catches the owner-mismatch case the cheap permission hint cannot. The
    /// probe itself never hard-errors (a `PERMISSION_DENIED` maps to
    /// [`Writability::ReadOnly`], any other error to [`Writability::Unknown`]);
    /// the [`Result`] only surfaces a failure to open the SFTP session.
    async fn check_writable(&self, remote_path: &str) -> Result<Writability, FileError>;

    /// Resolve a remote path to its canonical absolute form via SFTP realpath.
    ///
    /// Passing `"."` yields the session's home directory, avoiding the fragile
    /// `/home/<user>` guess that breaks on non-Linux layouts (#1143).
    async fn realpath(&self, path: &str) -> Result<String, FileError>;

    /// Write `content` to `remote_path` with `sudo`-elevated privileges (#1328).
    ///
    /// SFTP-uploads the buffer to a termiHub-generated `/tmp/termihub-<uuid>`,
    /// then `sudo -k -S -p <unique prompt>` (under the C locale) runs a fixed
    /// `/bin/sh` script that rewrites the destination in place (preserving
    /// owner/mode/ACLs), classified locale-independently into an
    /// [`ElevatedWriteResult`] (#4290). The destination path is POSIX-quoted and passed
    /// as a positional argument, so a hostile remote path cannot inject shell
    /// commands; the password is only ever sent on stdin and is **never** logged.
    async fn write_file_content_elevated(
        &self,
        remote_path: &str,
        content: &str,
        sudo_password: &str,
    ) -> Result<ElevatedWriteResult, FileError>;
}

#[async_trait::async_trait]
impl SftpAdvancedOps for SftpFileBrowser {
    async fn check_writable(&self, remote_path: &str) -> Result<Writability, FileError> {
        self.ensure_connected().await?;
        let guard = self.state.lock().await;
        let state = guard.as_ref().ok_or_else(not_connected)?;

        Ok(sftp_ops::check_writable(&state.sftp, remote_path).await)
    }

    async fn realpath(&self, path: &str) -> Result<String, FileError> {
        self.ensure_connected().await?;
        let guard = self.state.lock().await;
        let state = guard.as_ref().ok_or_else(not_connected)?;

        sftp_ops::realpath(&state.sftp, path).await
    }

    async fn write_file_content_elevated(
        &self,
        remote_path: &str,
        content: &str,
        sudo_password: &str,
    ) -> Result<ElevatedWriteResult, FileError> {
        self.ensure_connected().await?;
        let guard = self.state.lock().await;
        let state = guard.as_ref().ok_or_else(not_connected)?;

        sftp_ops::write_file_content_elevated(
            &state.session,
            &state.sftp,
            remote_path,
            content,
            sudo_password,
        )
        .await
    }
}

#[path = "sftp_replace.rs"]
mod replace;

#[path = "sftp_stream.rs"]
mod stream;
pub use replace::{ReplacePlan, POSIX_RENAME};

#[cfg(test)]
#[path = "file_browser_shared_fs_tests.rs"]
mod shared_fs_tests;

#[cfg(test)]
#[path = "file_browser_delete_tests.rs"]
mod delete_tests;

#[cfg(test)]
#[path = "file_browser_rename_folder_tests.rs"]
mod rename_folder_tests;

#[cfg(test)]
#[path = "sftp_raw_name_tests.rs"]
mod raw_name_tests;

#[cfg(test)]
#[path = "sftp_slow_link_tests.rs"]
mod slow_link_tests;

#[cfg(test)]
#[path = "file_browser_subsystem_open_tests.rs"]
mod subsystem_open_tests;

#[cfg(test)]
mod tests {
    use super::*;

    // The companion trait must stay object-safe and `Send` so it can be held
    // behind a `Box<dyn SftpAdvancedOps>` and driven across `.await` points,
    // mirroring `FileBrowser`.
    fn _assert_object_safe(_: &dyn SftpAdvancedOps) {}
    fn _assert_send<T: Send>() {}

    /// `SftpAdvancedOps` is object-safe and `Send`.
    #[test]
    fn sftp_advanced_ops_is_send() {
        _assert_send::<Box<dyn SftpAdvancedOps>>();
    }

    /// The core `SftpFileBrowser` implements the companion trait, so the elevated
    /// write / writability / realpath capabilities are reachable through the core
    /// path — not only the desktop `SftpSession` (#2104). This is a compile-time
    /// assertion; the delegated logic itself is unit-tested in
    /// [`super::sftp_ops`] and exercised end-to-end by the SFTP integration
    /// suite (`crates/core/tests/sftp_stress.rs`).
    #[test]
    fn sftp_file_browser_implements_advanced_ops() {
        fn _assert_impl<T: SftpAdvancedOps>() {}
        _assert_impl::<SftpFileBrowser>();
    }

    /// The dedicated transfer channel must be `Send` so the desktop transfer
    /// subsystem can move it into a background copy task
    /// (`tauri::async_runtime::spawn`), holding it across `.await` points while a
    /// chunked copy runs on its own channel (#1245, #2236).
    #[test]
    fn sftp_transfer_channel_is_send() {
        _assert_send::<SftpTransferChannel>();
    }

    /// A minimal `SshConfig` for constructing a browser without connecting.
    fn test_config() -> SshConfig {
        SshConfig {
            host: "127.0.0.1".to_string(),
            port: 22,
            username: "tester".to_string(),
            ..Default::default()
        }
    }

    /// Cloning an `SftpFileBrowser` shares the same lazily-opened SFTP session
    /// (the `state` `Arc`), so an owned clone lifted out from under a session lock
    /// drives the *same* authenticated connection rather than opening a new one
    /// (#2312).
    #[test]
    fn clone_shares_the_underlying_connection_state() {
        let browser = SftpFileBrowser::new(test_config());
        let cloned = browser.clone();
        assert!(
            Arc::ptr_eq(&browser.state, &cloned.state),
            "a clone must share the same connection state Arc"
        );
    }

    /// An SFTP session supports chmod, chown and symlink creation (#4353).
    #[test]
    fn attribute_ops_reports_all_for_sftp() {
        let browser = SftpFileBrowser::new(test_config());
        let dynamic: &dyn FileBrowser = &browser;
        assert_eq!(dynamic.attribute_ops(), crate::files::FileAttributeOps::ALL);
    }

    /// `as_any` returns the concrete browser so a `&dyn FileBrowser` can be
    /// downcast to `SftpFileBrowser` to reach the SFTP advanced ops / transfer
    /// handle from the session path (#2312).
    #[test]
    fn as_any_downcasts_back_to_the_concrete_browser() {
        let browser = SftpFileBrowser::new(test_config());
        let dynamic: &dyn FileBrowser = &browser;
        let recovered = dynamic
            .as_any()
            .and_then(|any| any.downcast_ref::<SftpFileBrowser>());
        assert!(
            recovered.is_some(),
            "as_any must expose the concrete SftpFileBrowser for downcasting"
        );
    }

    fn sftp_status(code: russh_sftp::protocol::StatusCode) -> russh_sftp::client::error::Error {
        russh_sftp::client::error::Error::Status(russh_sftp::protocol::Status {
            id: 0,
            status_code: code,
            error_message: "server says".to_string(),
            language_tag: String::new(),
        })
    }

    /// Only a definite `NO_SUCH_FILE` is "not found" (#4299): a caller picking
    /// a free name must never mistake a permission or transport error on an
    /// existing file for a free name and overwrite it.
    #[test]
    fn stat_error_maps_only_no_such_file_to_not_found() {
        use russh_sftp::protocol::StatusCode;
        assert!(matches!(
            stat_error("/d/a.txt", sftp_status(StatusCode::NoSuchFile)),
            FileError::NotFound(p) if p == "/d/a.txt"
        ));
        for code in [
            StatusCode::PermissionDenied,
            StatusCode::Failure,
            StatusCode::ConnectionLost,
            StatusCode::NoConnection,
        ] {
            let mapped = stat_error("/d/a.txt", sftp_status(code));
            assert!(
                !matches!(mapped, FileError::NotFound(_)),
                "{code:?} must not read as not found: {mapped}"
            );
        }
        assert!(!matches!(
            stat_error("/d/a.txt", russh_sftp::client::error::Error::Timeout),
            FileError::NotFound(_)
        ));
    }

    /// A browser built inside a connect's connection-name scope remembers it
    /// for its own lazy login's host-key prompt (#5943); one built outside
    /// any scope carries none, and a clone shares it.
    #[tokio::test]
    async fn a_browser_remembers_the_connection_name_it_was_built_under() {
        let named = crate::backends::ssh::prompt_owner::with_prompt_connection_name(
            Some("prod files"),
            async { SftpFileBrowser::new(SshConfig::default()) },
        )
        .await;
        assert_eq!(named.prompt_connection_name(), Some("prod files"));
        assert_eq!(named.clone().prompt_connection_name(), Some("prod files"));
        let unnamed = SftpFileBrowser::new(SshConfig::default());
        assert_eq!(unnamed.prompt_connection_name(), None);
    }
}
