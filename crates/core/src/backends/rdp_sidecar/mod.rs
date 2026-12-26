//! RDP graphical remote-desktop backend, via a **separately-built sidecar**.
//!
//! IronRDP's CredSSP crypto (`picky`/`sspi`) and `russh` pin mutually
//! incompatible RustCrypto pre-releases, and Cargo allows one version per crate
//! per lockfile (#1725). So the RDP decoder cannot live in the same build unit
//! as the SSH backend. #1747's resolution: put the IronRDP-linking code in a
//! workspace-**excluded** crate with its own `Cargo.lock` — the
//! `termihub-rdp-helper` sidecar (`../../../../rdp-sidecar/`) — and keep only
//! this thin adapter in `termihub-core`. The adapter links no RDP crate; it
//! spawns the sidecar per session and bridges its [`protocol`] IPC into the
//! shared #1680 layer.
//!
//! ```text
//!            shared frontend (canvas / input / clipboard)   ← 100% untouched
//!                     ▲ FrameUpdate/CursorUpdate │ InputEvent
//!            ┌────────┴───────────────────────────▼─────────┐
//!            │ SidecarRdp  (this file — GraphicalBackend)    │   termihub-core
//!            └────────▲ SidecarMessage ──── HostMessage ▼────┘   (no IronRDP)
//!                     │        stdout  ↑↓  stdin          │
//!            ┌────────┴───────────────────────────▼─────────┐
//!            │ termihub-rdp-helper (IronRDP)                 │   excluded crate
//!            └───────────────────────────────────────────────┘   (own Cargo.lock)
//! ```
//!
//! It registers additively beside VNC (#1681) and the mock (#1680) under the
//! same [`GraphicalBackend`] trait — one `register(...)` call, no shared match
//! arm — and, reporting `graphical: true`, is experimental-gated (#1705) with no
//! per-protocol wiring.
//!
//! ## v1 scope
//!
//! Connect (TLS/NLA) → decode frames → keyboard/pointer/wheel input → server
//! cursor → Display-Control dynamic resize (#1755) → CLIPRDR text clipboard both
//! ways (#1756) → RDPDR drive redirection of one opted-in folder (#1757) →
//! rdpsnd audio output played on the host (#1764; macOS, Windows and Linux). CLIPRDR file
//! transfer remains a sequenced follow-up. Every one of these is configured
//! purely through [`config::RdpConfig`] (`driveRedirection` / `sharedFolderPath`
//! / `driveName` / `audioRedirection`), which flows to the sidecar in
//! `HostMessage::Connect`, so this adapter needs no per-feature wiring — audio in
//! particular is decoded **and played** inside the sidecar process, never
//! crossing this IPC boundary.

pub mod config;
pub mod integrity;
pub mod protocol;
mod proxy;
pub mod sidecar_log;
mod tunnel;

pub use config::{host_supports_clipboard_delayed_render, rdp_settings_schema};

use crate::util::quote_name::quote_name;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};

use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::{mpsc, Mutex};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;
use tracing::{debug, warn};

use crate::connection::{
    AuthKind, Capabilities, CertPrompt, CertPromptReceiver, ClipboardImage, ClipboardTextReceiver,
    ConnectionType, CursorReceiver, FrameReceiver, GraphicalBackend, GraphicalCapabilities,
    GraphicalState, InputEvent, MonitorLayout, MonitorRect, MultiMonitorCapability,
    NegotiatedSecurity, OutputReceiver, RemoteClipboardFile, SettingsSchema,
};
use crate::errors::{ConnectFailureKind, SessionError};
use crate::files::FileBrowser;
use crate::monitoring::MonitoringProvider;

use config::RdpConfig;
use protocol::{read_message, write_message, HostMessage, SidecarFailureKind, SidecarMessage};

/// Bounded channel depth for frames / cursor updates / input (backpressure).
const CHANNEL_DEPTH: usize = 32;

/// Longest the host waits for the helper to take a message. One that has not
/// read a whole queue of them by then is stuck, and nothing may wait for it
/// forever: a caller holds the session's lock (#6030).
const HELPER_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// Longest a disconnect waits to tell the helper before it is killed.
const DISCONNECT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(1);

/// Longest a clipboard file fetch waits for its next chunk, which the server
/// may have to read from a slow disk first.
const FETCH_STALL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

/// Windows `CREATE_NO_WINDOW` process-creation flag (#1758).
///
/// The desktop is a GUI-subsystem process; spawning the console-subsystem
/// sidecar from it makes Windows allocate a fresh console, which flashes a
/// window on every RDP connect. This flag gives the child no console at all.
/// stdin, stdout and stderr are all piped, so those handles (and the sidecar's
/// stderr logging, forwarded by [`sidecar_log`]) are unaffected — only the phantom console goes away.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Environment variable that overrides the sidecar binary path (dev + tests).
pub const HELPER_PATH_ENV: &str = "TERMIHUB_RDP_HELPER";

/// The sidecar binary's file name, as built by `scripts/build-rdp-sidecar.*`.
#[cfg(windows)]
pub const HELPER_BIN_NAME: &str = "termihub-rdp-helper.exe";
/// The sidecar binary's file name, as built by `scripts/build-rdp-sidecar.*`.
#[cfg(not(windows))]
pub const HELPER_BIN_NAME: &str = "termihub-rdp-helper";

/// Resolve the sidecar binary to a single **absolute** path: `$TERMIHUB_RDP_HELPER`,
/// then next to the running executable (where Tauri places a bundled sidecar),
/// then a `PATH` lookup of the bare name.
///
/// Resolving the bare-name fallback to an absolute path here — rather than
/// deferring it to the OS at spawn — is a security requirement, not a
/// convenience. The pre-spawn integrity check hashes this exact path
/// and `Command::new` spawns it: if it were a bare name, `sha256_hex_of_file`
/// would open it **relative to CWD** while spawn resolves it via **`PATH`** —
/// potentially two different files, so the digest would verify one binary and a
/// different one would run. A `which`-style `PATH` lookup pins the exact file
/// the OS would execute, guaranteeing hash-file == spawn-file.
///
/// When the helper is on none of these, the bare name is returned unchanged so a
/// genuinely-missing binary still surfaces as an actionable spawn error — and,
/// in a release build with an embedded digest, hashing that name fails and
/// refuses to spawn (fail-closed). No divergent binary can execute: spawn of a
/// bare name searches `PATH` (never CWD), which we just proved is empty.
pub fn resolve_helper_binary() -> PathBuf {
    resolve_helper_binary_with(&HelperSearch {
        override_path: std::env::var_os(HELPER_PATH_ENV),
        current_exe: std::env::current_exe().ok(),
        search_path: std::env::var_os("PATH"),
        cwd: std::env::current_dir().ok(),
    })
}

/// The process-environment inputs [`resolve_helper_binary`] consults, gathered
/// up front so the resolution logic is a pure function of them.
///
/// Production fills this from the real environment; tests pass their own
/// values instead of mutating the process-global environment, which would race
/// every concurrently running test that reads it (e.g. local-shell PTY spawns
/// resolving the shell through `PATH` — #3419).
struct HelperSearch {
    /// Value of `$TERMIHUB_RDP_HELPER`, if set.
    override_path: Option<std::ffi::OsString>,
    /// Path of the running executable, if known.
    current_exe: Option<PathBuf>,
    /// Value of `$PATH`, if set.
    search_path: Option<std::ffi::OsString>,
    /// Working directory relative `PATH` entries resolve against.
    cwd: Option<PathBuf>,
}

/// Pure core of [`resolve_helper_binary`]; see there for the resolution order
/// and why the fallback must be absolute.
fn resolve_helper_binary_with(search: &HelperSearch) -> PathBuf {
    if let Some(p) = &search.override_path {
        let p = PathBuf::from(p);
        if p.is_file() {
            return p;
        }
        warn!(
            path = %p.display(),
            "{HELPER_PATH_ENV} is set but is not a file — falling back to default resolution"
        );
    }
    if let Some(dir) = search.current_exe.as_deref().and_then(Path::parent) {
        let cand = dir.join(HELPER_BIN_NAME);
        if cand.is_file() {
            return cand;
        }
    }
    // Resolve the bare name to the absolute path `Command::new` would execute, so
    // hashing and spawning reference the same file. Fall back to the
    // bare name only when it is on no `PATH` entry (fail-closed, see above).
    let cwd = search.cwd.clone().unwrap_or_default();
    which::which_in(HELPER_BIN_NAME, search.search_path.as_ref(), cwd)
        .unwrap_or_else(|_| PathBuf::from(HELPER_BIN_NAME))
}

/// Verify `helper` against the build-time digest (see [`integrity`]) and spawn
/// it with piped stdin/stdout, returning the child and the [`integrity::PinnedHelper`]
/// the caller must [`confirm_after_spawn`](integrity::PinnedHelper::confirm_after_spawn)
/// before writing anything to it.
///
/// A helper that cannot be launched — most commonly a dev checkout where the
/// sidecar was never built — fails with the typed
/// [`ConnectFailureKind::HelperUnavailable`] (#6590), whose message names
/// `scripts/build-rdp-sidecar.sh` and [`HELPER_PATH_ENV`] for a developer. The
/// failure screen leads with user copy ("reinstall termiHub") and keeps that
/// text behind Details.
fn spawn_helper(
    helper: &Path,
    override_active: bool,
    expected_sha256: Option<&str>,
) -> Result<(tokio::process::Child, integrity::PinnedHelper), SessionError> {
    let pinned = integrity::verify_helper_integrity(helper, override_active, expected_sha256)
        .map_err(helper_unavailable)?;
    let mut command = pinned.command().map_err(helper_unavailable)?;
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        // Piped, not inherited (#4320): a bundled GUI app has no
        // stderr, so the sidecar's logs and panics would vanish. The connect
        // path forwards it into the desktop log via [`sidecar_log`].
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    // Suppress the console-window flash on Windows (#1758). No-op elsewhere.
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    let child = command.spawn().map_err(|e| {
        helper_unavailable(format!(
            "failed to launch RDP helper {}: {e}. Build it with \
             scripts/build-rdp-sidecar.sh (or set {HELPER_PATH_ENV}).",
            quote_name(&helper.display())
        ))
    })?;
    Ok((child, pinned))
}

/// The typed failure for an RDP helper that is missing, unreadable, fails its
/// integrity check or cannot be launched (#6590). The developer-facing detail
/// (build script, override variable) is logged and kept as the message, which
/// the failure screen shows only behind Details.
fn helper_unavailable(message: String) -> SessionError {
    warn!(%message, "the RDP helper is unavailable");
    SessionError::classified(ConnectFailureKind::HelperUnavailable, message)
}

/// Wrap a message as a [`SessionError::Io`] (its inner type is a
/// [`std::io::Error`], so a plain string needs boxing).
fn io_error(message: impl Into<String>) -> SessionError {
    SessionError::Io(std::io::Error::other(message.into()))
}

/// Hard ceiling on the number of chunks a single clipboard fetch may consume
/// before it is treated as an abusive stream. Bounds the loop even
/// when the remote advertised no size; with 8 MiB chunks this still allows an
/// enormous legitimate transfer while stopping an endless stream dead.
const MAX_CLIPBOARD_FETCH_CHUNKS: u64 = 1_000_000;

/// What to do with a clipboard-fetch chunk once it has passed the progress,
/// ordering and size guards computed by [`plan_clipboard_chunk`].
#[derive(Debug, PartialEq, Eq)]
enum ChunkPlan {
    /// Write the chunk's bytes, then keep reading more chunks.
    Continue,
    /// Write the chunk's bytes, flush, and finish the fetch.
    Finish,
}

/// Validate an incoming clipboard-fetch chunk before any bytes touch disk and
/// decide whether it completes the transfer.
///
/// This is the guard that keeps the fetch loop from hanging. Every
/// non-final chunk must make forward progress — a zero-length non-final chunk
/// is rejected outright, so a buggy or hostile sidecar cannot stream endless
/// empty chunks that never trip the size cap and never set `last`. As a further
/// backstop the total chunk count is bounded, guaranteeing termination even
/// when the remote advertised no size. Kept pure so the guard is unit-testable
/// without a live sidecar or real sockets.
///
/// * `position` – the chunk's declared byte offset (must equal `written`).
/// * `data_len` – the chunk's payload length in bytes.
/// * `last` – whether the remote marked this the final chunk.
/// * `written` – bytes already staged for this fetch.
/// * `chunk_index` – count of chunks already accepted for this fetch.
/// * `cap` – the advertised total size, if any; extra bytes beyond it are refused.
fn plan_clipboard_chunk(
    position: u64,
    data_len: u64,
    last: bool,
    written: u64,
    chunk_index: u64,
    cap: Option<u64>,
) -> Result<ChunkPlan, String> {
    if chunk_index >= MAX_CLIPBOARD_FETCH_CHUNKS {
        return Err(format!(
            "clipboard file fetch exceeded {MAX_CLIPBOARD_FETCH_CHUNKS} chunks without completing"
        ));
    }
    // Chunks must arrive in order and stay contiguous.
    if position != written {
        return Err(format!(
            "clipboard file chunk out of order (expected {written}, got {position})"
        ));
    }
    // A zero-length non-final chunk makes no progress: it leaves `written`
    // unchanged so the size cap is never tripped and `last` may never arrive.
    // Reject it rather than looping forever.
    if data_len == 0 && !last {
        return Err("clipboard file sent an empty non-final chunk".to_string());
    }
    // A lying remote cannot make us write past the advertised size.
    if let Some(max) = cap {
        if written.saturating_add(data_len) > max {
            return Err("clipboard file exceeded its advertised size".to_string());
        }
    }
    Ok(if last {
        ChunkPlan::Finish
    } else {
        ChunkPlan::Continue
    })
}

/// Validate a remote-supplied basename before it becomes a host temp-file name
/// (#1793) — defence in depth over the sidecar's own sanitisation. Rejects an
/// empty name, `.`/`..`, and anything carrying a path separator, drive-letter
/// colon or NUL, so a hostile name can never escape the per-fetch staging
/// directory. Returns the name unchanged when it is safe.
fn sanitize_leaf(name: &str) -> Option<&str> {
    if name.is_empty() || name == "." || name == ".." {
        return None;
    }
    if name.contains(['/', '\\', '\0', ':']) {
        return None;
    }
    Some(name)
}

/// Build the staging path a fetched clipboard file's bytes are written to
/// (#1793): a per-fetch subdirectory of the app temp dir (the OS temp dir, or
/// the portable `data/tmp/` in portable mode, #5764) holding the sanitized
/// basename. A fresh directory per `request_id` means two files with the same
/// name never collide, and the sanitized leaf cannot escape it.
fn staged_path_for(meta: &RemoteClipboardFile, request_id: u64) -> Result<PathBuf, SessionError> {
    let name = sanitize_leaf(&meta.name)
        .ok_or_else(|| io_error(format!("unsafe clipboard file name {:?}", meta.name)))?;
    let dir = crate::config::app_temp_dir().join(format!(
        "termihub-rdp-clip-{}-{}",
        std::process::id(),
        request_id
    ));
    std::fs::create_dir_all(&dir)
        .map_err(|e| io_error(format!("failed to create clipboard staging dir: {e}")))?;
    Ok(dir.join(name))
}

/// Removes an in-flight fetch's channel registration when the
/// `fetch_remote_clipboard_file` call returns, however it returns — so a
/// cancelled or failed fetch never leaks its slot in [`SidecarShared::fetches`].
struct FetchGuard {
    shared: Arc<SidecarShared>,
    request_id: u64,
}

impl Drop for FetchGuard {
    fn drop(&mut self) {
        if let Ok(mut fetches) = self.shared.fetches.lock() {
            fetches.remove(&self.request_id);
        }
    }
}

/// One event of an in-flight remote-clipboard file fetch (#1793), routed from the
/// reader task to the `fetch_remote_clipboard_file` caller by `request_id`.
#[derive(Debug)]
enum FetchEvent {
    /// One streamed chunk; `last` marks the final one.
    Chunk {
        position: u64,
        data: Vec<u8>,
        last: bool,
    },
    /// The fetch failed (unknown/withdrawn index, remote read error).
    Error(String),
}

/// Shared, interior-mutable state touched by the reader task and the
/// `GraphicalBackend` command methods.
struct SidecarShared {
    /// Latest remote clipboard text, surfaced via `get_clipboard`.
    clipboard: Mutex<String>,
    /// Notified on every remote CLIPRDR text copy the sidecar forwards, so the
    /// desktop can push it into an open clipboard panel (#4836).
    clipboard_changes: tokio::sync::watch::Sender<String>,
    /// The image the remote most recently copied, validated against
    /// the clipboard-image caps; cleared when the remote copies text or files
    /// instead, so a stale image is never offered for the newer copy.
    clipboard_image: Mutex<Option<ClipboardImage>>,
    /// The files the remote most recently copied, surfaced for a local paste
    /// (delayed rendering, #1793). Replaced wholesale on each remote copy.
    remote_clipboard_files: Mutex<Vec<RemoteClipboardFile>>,
    /// In-flight file fetches keyed by request id: the reader task forwards each
    /// [`FetchEvent`] to the waiting `fetch_remote_clipboard_file` call (#1793).
    fetches: StdMutex<HashMap<u64, mpsc::UnboundedSender<FetchEvent>>>,
    /// Suppress input when the session is view-only.
    view_only: bool,
    /// The typed fatal reason the sidecar reported via
    /// [`SidecarMessage::Failure`] before exiting (#3390), surfaced through
    /// [`GraphicalBackend::fatal_error`]. `None` for an ordinary drop — and
    /// always for an older sidecar that predates the message.
    failure: StdMutex<Option<(SidecarFailureKind, String)>>,
    /// The multi-monitor layout the session was opened with, or last set at
    /// runtime (#3696). `None` for a single-monitor session.
    monitor_layout: StdMutex<Option<MonitorLayout>>,
    /// How far the sidecar's connect has got (#4320): it leaves
    /// [`ConnectPhase::Pending`] once the session goes active or ends, which
    /// is what [`GraphicalBackend::wait_until_established`] awaits.
    phase: tokio::sync::watch::Sender<ConnectPhase>,
    /// The sidecar's last lifecycle state (#6062): `Connecting` while it dials,
    /// `Authenticating` once it signs in.
    helper_state: tokio::sync::watch::Sender<GraphicalState>,
    /// The security protocol the server selected (#9119), from the sidecar's
    /// [`SidecarMessage::Security`]; a redirected session keeps the last hop's.
    /// `None` until reported — and always for an older sidecar.
    security: StdMutex<Option<NegotiatedSecurity>>,
}

/// The connect outcome the host has observed from the sidecar (#4320).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ConnectPhase {
    /// TCP / TLS / CredSSP still in progress inside the sidecar.
    Pending,
    /// The sidecar reported the session active (or sent its first frame).
    Established,
    /// The sidecar's output ended before the session was established.
    Ended,
}

impl SidecarShared {
    /// Fresh shared state for a session that has not been established yet.
    fn new(view_only: bool, monitor_layout: Option<MonitorLayout>) -> Self {
        Self {
            clipboard: Mutex::new(String::new()),
            clipboard_changes: tokio::sync::watch::Sender::default(),
            clipboard_image: Mutex::new(None),
            remote_clipboard_files: Mutex::new(Vec::new()),
            fetches: StdMutex::new(HashMap::new()),
            view_only,
            failure: StdMutex::new(None),
            monitor_layout: StdMutex::new(monitor_layout),
            phase: tokio::sync::watch::channel(ConnectPhase::Pending).0,
            helper_state: tokio::sync::watch::channel(GraphicalState::Connecting).0,
            security: StdMutex::new(None),
        }
    }

    /// Record that the session is established; a no-op once it has ended.
    fn mark_established(&self) {
        self.phase.send_if_modified(|phase| {
            let pending = *phase == ConnectPhase::Pending;
            if pending {
                *phase = ConnectPhase::Established;
            }
            pending
        });
    }

    /// Record that the sidecar's output ended; an established session stays
    /// established (it *was* reached).
    fn mark_ended(&self) {
        self.phase.send_if_modified(|phase| {
            let pending = *phase == ConnectPhase::Pending;
            if pending {
                *phase = ConnectPhase::Ended;
            }
            pending
        });
    }

    /// Wait for the first definitive connect outcome (#4320).
    async fn wait_until_established(&self) -> Result<(), SessionError> {
        let mut phase = self.phase.subscribe();
        let reached = phase
            .wait_for(|phase| *phase != ConnectPhase::Pending)
            .await
            .map(|phase| *phase);
        match reached {
            Ok(ConnectPhase::Established) => Ok(()),
            _ => Err(self.fatal_error().unwrap_or_else(|| {
                SessionError::ConnectionFailed(
                    "the RDP helper ended before the session was established".to_string(),
                )
            })),
        }
    }

    /// Map the recorded sidecar failure onto the shared typed error (#3390).
    fn fatal_error(&self) -> Option<SessionError> {
        let guard = self.failure.lock().ok()?;
        let (kind, message) = guard.as_ref()?;
        Some(failure_to_session_error(*kind, message))
    }
}

/// The shared [`SessionError`] for a typed sidecar failure (#3390): a credential
/// rejection is [`SessionError::AuthFailed`] — the same typed discriminant every
/// other backend reports — a timeout the typed [`ConnectFailureKind::Timeout`],
/// a deliberate server end [`SessionError::ServerClosed`] (#4321), a server
/// protocol failure [`SessionError::ProtocolError`] (#4509), a refused /
/// unreachable / unresolvable host the matching typed [`ConnectFailureKind`]
/// (#5380), a rejected certificate or failed TLS upgrade its typed kind
/// (#6590), a refused security negotiation the typed
/// [`ConnectFailureKind::SecurityUnsupported`] (#7108), and anything else a
/// connect failure.
fn failure_to_session_error(kind: SidecarFailureKind, message: &str) -> SessionError {
    match kind {
        SidecarFailureKind::Auth => SessionError::AuthFailed,
        SidecarFailureKind::Connect => SessionError::ConnectionFailed(message.to_string()),
        // The typed timeout discriminant every other connect timeout carries
        // (#4320), so Test connection and the error overlay classify it.
        SidecarFailureKind::Timeout => SessionError::Classified {
            kind: ConnectFailureKind::Timeout,
            message: message.to_string(),
        },
        SidecarFailureKind::ServerClosed => SessionError::ServerClosed(message.to_string()),
        SidecarFailureKind::Protocol => SessionError::ProtocolError(message.to_string()),
        // The typed TCP connect categories every other backend reports (#5380).
        SidecarFailureKind::Refused => {
            SessionError::classified(ConnectFailureKind::Refused, message)
        }
        SidecarFailureKind::Unreachable => {
            SessionError::classified(ConnectFailureKind::Unreachable, message)
        }
        SidecarFailureKind::Dns => SessionError::classified(ConnectFailureKind::Dns, message),
        // A certificate the user rejected is the same typed kind as a rejected
        // SSH host key and a declined Test-connection review (#6590, #6645);
        // a failed TLS upgrade has its own.
        SidecarFailureKind::CertificateRejected => {
            SessionError::classified(ConnectFailureKind::HostKeyUntrusted, message)
        }
        SidecarFailureKind::Tls => SessionError::classified(ConnectFailureKind::TlsFailed, message),
        // The server refused the offered security protocols (#7108), as a VNC
        // server offering no usable security type does (#6590).
        SidecarFailureKind::SecurityUnsupported => {
            SessionError::classified(ConnectFailureKind::SecurityUnsupported, message)
        }
    }
}

/// Live runtime of a connected sidecar session.
struct SidecarRuntime {
    /// Messages flow to the sidecar's stdin over this channel (via the writer task).
    to_sidecar: mpsc::Sender<HostMessage>,
    shared: Arc<SidecarShared>,
    /// Monotonic id allocator correlating a `FetchClipboardFile` to its streamed
    /// chunk responses (#1793).
    next_fetch_id: AtomicU64,
    cancel: CancellationToken,
    /// The loopback forward the sidecar's TCP connection rides — the SSH
    /// tunnel (#4865) or the direct connection's outbound proxy (#4899) — kept
    /// alive for the session. It also closes when `cancel` fires (teardown, or
    /// the sidecar exiting on its own), not only when this runtime is dropped.
    _tunnel: Option<tunnel::RdpForward>,
}

impl SidecarRuntime {
    /// Queue `message` for the helper. Fails when the session has ended, or when
    /// the helper does not take messages any more.
    async fn send(&self, message: HostMessage) -> Result<(), SessionError> {
        use mpsc::error::SendTimeoutError;
        self.to_sidecar
            .send_timeout(message, HELPER_TIMEOUT)
            .await
            .map_err(|e| match e {
                SendTimeoutError::Closed(_) => {
                    SessionError::NotRunning("rdp session ended".to_string())
                }
                SendTimeoutError::Timeout(_) => helper_not_responding(),
            })
    }

    /// [`send`](Self::send) for an update that an ended session does not need.
    async fn update(&self, message: HostMessage) -> Result<(), SessionError> {
        match self.send(message).await {
            Err(SessionError::NotRunning(_)) => Ok(()),
            sent => sent,
        }
    }
}

/// The helper runs and does not take messages.
fn helper_not_responding() -> SessionError {
    io_error("the RDP helper does not respond")
}

/// RDP graphical remote-desktop connection backed by the IronRDP sidecar.
pub struct SidecarRdp {
    runtime: Option<Arc<SidecarRuntime>>,
    frame_rx: StdMutex<Option<FrameReceiver>>,
    cursor_rx: StdMutex<Option<CursorReceiver>>,
    cert_prompt_rx: StdMutex<Option<CertPromptReceiver>>,
    tasks: Vec<JoinHandle<()>>,
}

impl SidecarRdp {
    /// Create a new, disconnected RDP sidecar backend.
    pub fn new() -> Self {
        Self {
            runtime: None,
            frame_rx: StdMutex::new(None),
            cursor_rx: StdMutex::new(None),
            cert_prompt_rx: StdMutex::new(None),
            tasks: Vec::new(),
        }
    }

    fn teardown(&mut self) {
        if let Some(rt) = self.runtime.take() {
            rt.cancel.cancel();
        }
        for task in self.tasks.drain(..) {
            task.abort();
        }
        self.frame_rx = StdMutex::new(None);
        self.cursor_rx = StdMutex::new(None);
        self.cert_prompt_rx = StdMutex::new(None);
    }
}

impl Default for SidecarRdp {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for SidecarRdp {
    fn drop(&mut self) {
        self.teardown();
    }
}

/// The cursor updates that wait for their consumer, as one: where the cursor is
/// now and its last new shape. A consumer that does not keep up, or that nobody
/// is, must not hold up what else comes from the helper (#6030).
#[derive(Default)]
struct CursorMailbox {
    pending: StdMutex<Option<crate::connection::CursorUpdate>>,
    arrived: tokio::sync::Notify,
}

impl CursorMailbox {
    fn put(&self, mut update: crate::connection::CursorUpdate) {
        let mut pending = self
            .pending
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if update.shape.is_none() {
            update.shape = pending.take().and_then(|older| older.shape);
        }
        *pending = Some(update);
        drop(pending);
        self.arrived.notify_one();
    }

    fn take(&self) -> Option<crate::connection::CursorUpdate> {
        self.pending
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take()
    }

    /// Deliver to `cursor_tx` until its receiver is gone.
    async fn deliver(&self, cursor_tx: &mpsc::Sender<crate::connection::CursorUpdate>) {
        loop {
            self.arrived.notified().await;
            let Ok(permit) = cursor_tx.reserve().await else {
                return;
            };
            if let Some(update) = self.take() {
                permit.send(update);
            }
        }
    }
}

/// Drive the sidecar → host direction: read framed [`SidecarMessage`]s and route
/// each to the shared frame / cursor / clipboard surfaces. Runs until cancelled,
/// the pipe closes (sidecar exited), a fatal `Error`, or a downstream channel
/// closes. Cancels the token on exit so the writer/supervisor stop too.
///
/// Generic over the reader so the loopback tests can drive it over an in-memory
/// duplex pipe, standing in for the real `ChildStdout`.
async fn run_reader<R>(
    reader: R,
    frame_tx: mpsc::Sender<crate::connection::FrameUpdate>,
    cursor_tx: mpsc::Sender<crate::connection::CursorUpdate>,
    cert_prompt_tx: mpsc::Sender<CertPrompt>,
    shared: Arc<SidecarShared>,
    cancel: CancellationToken,
) where
    R: AsyncRead + Unpin,
{
    let cursor = CursorMailbox::default();
    // Dropping the routes at any point is fine: the pipe ends with them.
    tokio::select! {
        _ = cancel.cancelled() => {}
        _ = cursor.deliver(&cursor_tx) => {}
        _ = route_messages(reader, frame_tx, &cursor, cert_prompt_tx, &shared) => {}
    }
    // Any typed failure is recorded by now, so a waiter sees its reason.
    shared.mark_ended();
    cancel.cancel();
}

/// Route the helper's messages until its pipe, the session or a consumer ends.
async fn route_messages<R>(
    mut reader: R,
    frame_tx: mpsc::Sender<crate::connection::FrameUpdate>,
    mailbox: &CursorMailbox,
    cert_prompt_tx: mpsc::Sender<CertPrompt>,
    shared: &SidecarShared,
) where
    R: AsyncRead + Unpin,
{
    loop {
        match read_message::<_, SidecarMessage>(&mut reader).await {
            Ok(SidecarMessage::Frame(frame)) => {
                shared.mark_established();
                if frame_tx.send(frame).await.is_err() {
                    break;
                }
            }
            Ok(SidecarMessage::Cursor(cursor)) => {
                mailbox.put(cursor);
            }
            Ok(SidecarMessage::Clipboard(text)) => {
                // A newer remote copy: any earlier image is stale. (A copy
                // offering both text and an image sends the text first,
                // then the image, so the image still lands.)
                *shared.clipboard_image.lock().await = None;
                *shared.clipboard.lock().await = text.clone();
                shared.clipboard_changes.send_replace(text);
            }
            Ok(SidecarMessage::ClipboardImage(image)) => {
                // Re-validate at the trust boundary: the sidecar
                // already capped it, but the desktop never trusts the pipe.
                match image.validate() {
                    Ok(()) => {
                        debug!(
                            width = image.width,
                            height = image.height,
                            "remote clipboard image received"
                        );
                        *shared.clipboard_image.lock().await = Some(image);
                    }
                    Err(violation) => {
                        warn!(%violation, "rejected remote clipboard image");
                        *shared.clipboard_image.lock().await = None;
                    }
                }
            }
            Ok(SidecarMessage::RemoteClipboardFiles(files)) => {
                // The remote copied files; surface the list for a local
                // paste (#1793). Bytes are fetched later, on demand.
                debug!(count = files.len(), "remote clipboard file list surfaced");
                *shared.clipboard_image.lock().await = None;
                *shared.remote_clipboard_files.lock().await = files;
            }
            Ok(SidecarMessage::ClipboardFileChunk {
                request_id,
                position,
                data,
                last,
            }) => {
                // Route the chunk to the waiting fetch; a dropped receiver
                // (caller gave up) just discards it.
                if let Ok(fetches) = shared.fetches.lock() {
                    if let Some(tx) = fetches.get(&request_id) {
                        let _ = tx.send(FetchEvent::Chunk {
                            position,
                            data,
                            last,
                        });
                    }
                }
            }
            Ok(SidecarMessage::ClipboardFileError {
                request_id,
                message,
            }) => {
                if let Ok(fetches) = shared.fetches.lock() {
                    if let Some(tx) = fetches.get(&request_id) {
                        let _ = tx.send(FetchEvent::Error(message));
                    }
                }
            }
            Ok(SidecarMessage::CertPrompt {
                fingerprint,
                subject,
                issuer,
                host,
                redirected_from,
                redirect_hop,
            }) => {
                // Forward the untrusted-cert prompt up to the manager,
                // which owns the trust store + user dialog (#1767). If the
                // receiver is gone the session is tearing down anyway.
                if cert_prompt_tx
                    .send(CertPrompt {
                        fingerprint,
                        subject,
                        issuer,
                        host,
                        redirected_from,
                        redirect_hop,
                    })
                    .await
                    .is_err()
                {
                    break;
                }
            }
            Ok(SidecarMessage::State(state)) => {
                debug!(?state, "rdp sidecar state");
                shared.helper_state.send_replace(state);
                if state == GraphicalState::Active {
                    shared.mark_established();
                }
            }
            Ok(SidecarMessage::Security(security)) => {
                debug!(?security, "rdp sidecar negotiated security");
                if let Ok(mut slot) = shared.security.lock() {
                    *slot = Some(security);
                }
            }
            Ok(SidecarMessage::Failure { kind, message }) => {
                // The typed reason for the fatal `Error` that follows
                // (#3390). Record it — the frame channel closes when this
                // reader exits, so the supervisor always sees it by then —
                // and keep reading until that `Error` / EOF.
                warn!(?kind, %message, "rdp sidecar reported a typed failure");
                if let Ok(mut failure) = shared.failure.lock() {
                    *failure = Some((kind, message));
                }
            }
            Ok(SidecarMessage::Error(err)) => {
                warn!(%err, "rdp sidecar reported a fatal error");
                break;
            }
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                debug!("rdp sidecar closed its output");
                break;
            }
            Err(e) => {
                warn!(error = %e, "rdp sidecar read error");
                break;
            }
        }
    }
}

/// Drive the host → sidecar direction: forward queued [`HostMessage`]s to the
/// sidecar's stdin. Runs until cancelled, the queue closes, or a write fails.
///
/// Generic over the writer so the loopback tests can drive it over an in-memory
/// duplex pipe, standing in for the real `ChildStdin`.
async fn run_writer<W>(
    mut writer: W,
    mut rx: mpsc::Receiver<HostMessage>,
    cancel: CancellationToken,
) where
    W: AsyncWrite + Unpin,
{
    loop {
        tokio::select! {
            _ = cancel.cancelled() => break,
            maybe = rx.recv() => {
                let Some(msg) = maybe else { break };
                if let Err(e) = write_message(&mut writer, &msg).await {
                    warn!(error = %e, "rdp sidecar write error");
                    break;
                }
            }
        }
    }
}

/// Send the connect request, the first message to a fresh helper.
async fn send_connect<W: AsyncWrite + Unpin>(
    stdin: &mut W,
    cfg: RdpConfig,
) -> Result<(), SessionError> {
    let request = HostMessage::Connect(Box::new(cfg));
    match tokio::time::timeout(HELPER_TIMEOUT, write_message(stdin, &request)).await {
        Ok(Ok(())) => Ok(()),
        Ok(Err(e)) => Err(SessionError::SpawnFailed(format!(
            "failed to send RDP connect request: {e}"
        ))),
        Err(_) => Err(helper_not_responding()),
    }
}

/// Own the child process: kill it on cancel, and reap it when it exits on its
/// own.
///
/// A self-exit deliberately does **not** cancel the session: the reader drains
/// the sidecar's stdout to EOF (which follows the exit) and cancels then.
/// Cancelling here would race the reader and could drop the sidecar's final
/// [`SidecarMessage::Failure`] / `Error` frames still buffered in the pipe — the
/// typed auth-failure signal (#3390).
async fn supervise(mut child: tokio::process::Child, cancel: CancellationToken) {
    tokio::select! {
        _ = cancel.cancelled() => {
            let _ = child.start_kill();
            let _ = child.wait().await;
        }
        status = child.wait() => {
            debug!(?status, "rdp sidecar process exited; reader finishes at EOF");
        }
    }
}

impl SidecarRdp {
    /// Map a settings JSON value to a validated [`RdpConfig`].
    fn parse_config(settings: serde_json::Value) -> Result<RdpConfig, SessionError> {
        // An editor-cleared field arrives as `null` (#4017); treat it as unset.
        let mut cfg = RdpConfig::from_settings(settings)
            .map_err(|e| SessionError::InvalidConfig(format!("Invalid RDP settings: {e}")))?;
        if cfg.host.is_empty() {
            return Err(SessionError::InvalidConfig(
                "RDP host is required".to_string(),
            ));
        }
        // `clipboard_delayed_render` is host-controlled, not a connection-editor
        // field: stamp it from the host OS capability (#1804) so the sidecar only
        // surfaces the delayed remote-clipboard file list where this build can bind
        // it to the OS clipboard. Everywhere else it stays off and the eager
        // shared-folder download (#1765) remains the behaviour, so nothing
        // regresses on a platform without the binding.
        cfg.clipboard_delayed_render = config::host_supports_clipboard_delayed_render();
        Ok(cfg)
    }
}

#[async_trait::async_trait]
impl ConnectionType for SidecarRdp {
    fn type_id(&self) -> &str {
        "rdp"
    }

    fn display_name(&self) -> &str {
        "RDP"
    }

    fn settings_schema(&self) -> SettingsSchema {
        rdp_settings_schema()
    }

    fn establishes_after_connect(&self) -> bool {
        true
    }

    fn capabilities(&self) -> Capabilities {
        Capabilities {
            monitoring: false,
            file_browser: false,
            // Graphical + terminal-less: routed through the GraphicalSessionManager
            // into a remote-desktop canvas tab. `graphical: true` also gates it as
            // experimental (#1705) with no per-protocol wiring.
            graphical: true,
            resize: false,
            persistent: false,
            terminal: false,
            tunneling: false,
        }
    }

    async fn connect(&mut self, settings: serde_json::Value) -> Result<(), SessionError> {
        if self.runtime.is_some() {
            return Err(SessionError::AlreadyExists("Already connected".to_string()));
        }
        let tunnel_settings = tunnel::tunnel_settings(&settings)?;
        // The Proxy rows, like the tunnel rows, live outside `RdpConfig`, so
        // the proxy password never enters the sidecar's connect payload.
        let direct_proxy = proxy::direct_proxy(&settings, &tunnel_settings);
        let mut cfg = Self::parse_config(settings)?;
        let view_only = cfg.view_only;
        // Open the SSH tunnel (#4865) or dial the outbound proxy (#4899) first,
        // so a gateway or proxy failure — a rejected host key or credential —
        // surfaces before a sidecar is spawned. The sidecar then dials the
        // forward's loopback port; the gateway's and proxy's credentials never
        // enter its connect payload.
        let ssh_tunnel = tunnel::open(&tunnel_settings, direct_proxy.as_ref(), &mut cfg).await?;
        drop(tunnel_settings);
        drop(direct_proxy);

        // Resolve to a single ABSOLUTE path once, then hash and spawn *that same
        // path* — never the bare name — so the integrity check verifies the exact
        // file `Command::new` executes. See [`resolve_helper_binary`].
        let helper = resolve_helper_binary();
        // Refuse to launch a sidecar whose bytes do not match the SHA-256
        // embedded at build time (#1762) — a tampered/corrupted/wrong-arch
        // helper fails the connection here, before it can run. The check is
        // skipped when the $TERMIHUB_RDP_HELPER override is set (dev/test) or no
        // digest was embedded (dev/branch builds); see [`integrity`].
        //
        // The digest is computed from a single retained file handle, and the
        // spawn is built from that same handle (#2835): Linux execs
        // `/proc/self/fd/<n>` (the hashed inode, no path re-lookup); Windows holds
        // a write/delete-denying share mode across the spawn; macOS (no
        // `fexecve`) checks the path still names the hashed inode before and after
        // the spawn. The per-OS residual guarantee is documented in [`integrity`].
        let override_active = std::env::var_os(HELPER_PATH_ENV).is_some();
        let (mut child, pinned) =
            spawn_helper(&helper, override_active, integrity::EXPECTED_HELPER_SHA256)?;
        // Re-verify the pinned file before the child is sent anything — the
        // connect payload below carries credentials. On a mismatch the child is
        // killed (fail-closed) and never sees them.
        if let Err(e) = pinned.confirm_after_spawn() {
            let _ = child.start_kill();
            let _ = child.wait().await;
            return Err(helper_unavailable(e));
        }
        drop(pinned);

        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| SessionError::SpawnFailed("RDP helper stdin unavailable".to_string()))?;
        let stdout = child.stdout.take().ok_or_else(|| {
            SessionError::SpawnFailed("RDP helper stdout unavailable".to_string())
        })?;
        let stderr = child.stderr.take();

        // The connect payload — credentials included — travels over stdin, never
        // argv/env. It is always the first message.
        let monitor_layout = cfg.multi_monitor_layout();
        send_connect(&mut stdin, cfg).await?;

        let shared = Arc::new(SidecarShared::new(view_only, monitor_layout));
        let cancel = CancellationToken::new();
        let (frame_tx, frame_rx) = mpsc::channel(CHANNEL_DEPTH);
        let (cursor_tx, cursor_rx) = mpsc::channel(CHANNEL_DEPTH);
        let (cert_prompt_tx, cert_prompt_rx) = mpsc::channel(CHANNEL_DEPTH);
        let (to_sidecar, sidecar_rx) = mpsc::channel(CHANNEL_DEPTH);

        let reader_task = tokio::spawn(run_reader(
            stdout,
            frame_tx,
            cursor_tx,
            cert_prompt_tx,
            shared.clone(),
            cancel.clone(),
        ));
        let writer_task = tokio::spawn(run_writer(stdin, sidecar_rx, cancel.clone()));
        let supervisor_task = tokio::spawn(supervise(child, cancel.clone()));
        let tasks = vec![reader_task, writer_task, supervisor_task];
        if let Some(live) = &ssh_tunnel {
            live.close_with(&cancel);
        }
        // Forward the helper's logs and panics into the desktop log (#4320).
        // Runs to the pipe's EOF, which follows the helper's exit,
        // so a dying sidecar's last words are still captured; it is detached
        // rather than aborted on teardown for the same reason.
        if let Some(stderr) = stderr {
            tokio::spawn(sidecar_log::forward_stderr(stderr));
        }

        self.frame_rx = StdMutex::new(Some(frame_rx));
        self.cursor_rx = StdMutex::new(Some(cursor_rx));
        self.cert_prompt_rx = StdMutex::new(Some(cert_prompt_rx));
        self.tasks = tasks;
        self.runtime = Some(Arc::new(SidecarRuntime {
            to_sidecar,
            shared,
            next_fetch_id: AtomicU64::new(1),
            cancel,
            _tunnel: ssh_tunnel,
        }));
        Ok(())
    }

    /// Connect, aborting sidecar launch and the connect-request handshake
    /// promptly when `cancel` fires. The helper child is spawned
    /// with `kill_on_drop(true)` and nothing is stored on `self` until
    /// [`connect`](Self::connect) fully succeeds, so dropping the in-flight
    /// connect on cancel kills the helper and leaks nothing. (The RDP transport
    /// / TLS / auth negotiation itself runs inside the sidecar, bounded by the
    /// connect timeout, and is surfaced asynchronously after `connect` returns
    /// — await [`GraphicalBackend::wait_until_established`] for its verdict.)
    async fn connect_cancellable(
        &mut self,
        settings: serde_json::Value,
        cancel: Option<CancellationToken>,
    ) -> Result<(), SessionError> {
        super::race_connect(cancel, self.connect(settings)).await
    }

    async fn disconnect(&mut self) -> Result<(), SessionError> {
        if let Some(rt) = &self.runtime {
            // Best-effort graceful shutdown before the supervisor kills the child.
            // One that does not read (or has nothing to read it) is just killed.
            let told = rt.to_sidecar.send(HostMessage::Disconnect);
            let _ = tokio::time::timeout(DISCONNECT_TIMEOUT, told).await;
        }
        self.teardown();
        Ok(())
    }

    fn is_connected(&self) -> bool {
        self.runtime.is_some()
    }

    fn write(&self, _data: &[u8]) -> Result<(), SessionError> {
        // Graphical session: no terminal byte stream.
        Ok(())
    }

    fn resize(&self, _cols: u16, _rows: u16) -> Result<(), SessionError> {
        // Terminal (cols/rows) resize is meaningless; pixel resize is on the
        // GraphicalBackend trait.
        Ok(())
    }

    fn subscribe_output(&self) -> OutputReceiver {
        let (_tx, rx) = mpsc::channel(1);
        rx
    }

    fn monitoring(&self) -> Option<&dyn MonitoringProvider> {
        None
    }

    fn file_browser(&self) -> Option<&dyn FileBrowser> {
        None
    }

    fn graphical(&self) -> Option<&dyn GraphicalBackend> {
        if self.runtime.is_some() {
            Some(self as &dyn GraphicalBackend)
        } else {
            None
        }
    }
}

#[async_trait::async_trait]
impl GraphicalBackend for SidecarRdp {
    fn graphical_capabilities(&self) -> GraphicalCapabilities {
        GraphicalCapabilities {
            // RDP authenticates with username+password, negotiating NLA (CredSSP)
            // when available.
            auth_kinds: vec![AuthKind::UsernamePassword, AuthKind::Nla],
            // Dynamic resize renegotiates the remote resolution over the Display
            // Control channel in the sidecar (#1755).
            supports_dynamic_resize: true,
            // Text clipboard bridges bidirectionally over the CLIPRDR channel in
            // the sidecar (#1756).
            supports_clipboard: true,
            // Images bridge both ways as CF_DIB over CLIPRDR.
            supports_clipboard_image: true,
            view_only_capable: true,
            // The client monitor layout goes out in the GCC Conference Create
            // Request (TS_UD_CS_MONITOR) and, at runtime, over Display Control
            // (#3696).
            multi_monitor: MultiMonitorCapability::supported(),
        }
    }

    fn subscribe_frames(&self) -> FrameReceiver {
        if let Ok(mut guard) = self.frame_rx.lock() {
            if let Some(rx) = guard.take() {
                return rx;
            }
        }
        let (_tx, rx) = mpsc::channel(1);
        rx
    }

    fn subscribe_cursor(&self) -> CursorReceiver {
        if let Ok(mut guard) = self.cursor_rx.lock() {
            if let Some(rx) = guard.take() {
                return rx;
            }
        }
        let (_tx, rx) = mpsc::channel(1);
        rx
    }

    async fn send_input(&self, event: InputEvent) -> Result<(), SessionError> {
        let Some(rt) = &self.runtime else {
            return Err(SessionError::NotRunning("rdp not connected".to_string()));
        };
        if rt.shared.view_only {
            return Ok(());
        }
        rt.send(HostMessage::Input(event)).await
    }

    async fn resize(&self, width_px: u16, height_px: u16) -> Result<(), SessionError> {
        let Some(rt) = &self.runtime else {
            return Err(SessionError::NotRunning("rdp not connected".to_string()));
        };
        // The sidecar renegotiates the remote resolution over the Display
        // Control channel and emits a resized framebuffer (#1755).
        rt.update(HostMessage::Resize {
            width: width_px,
            height: height_px,
        })
        .await
    }

    async fn resize_scaled(
        &self,
        width_px: u16,
        height_px: u16,
        scale_percent: Option<u32>,
    ) -> Result<(), SessionError> {
        let Some(scale_percent) = scale_percent else {
            return GraphicalBackend::resize(self, width_px, height_px).await;
        };
        let Some(rt) = &self.runtime else {
            return Err(SessionError::NotRunning("rdp not connected".to_string()));
        };
        // The server also scales its UI to the client's HiDPI display (#6928).
        rt.update(HostMessage::ResizeScaled {
            width: width_px,
            height: height_px,
            scale_percent,
        })
        .await
    }

    fn monitor_layout(&self) -> Vec<MonitorRect> {
        self.runtime
            .as_ref()
            .and_then(|rt| rt.shared.monitor_layout.lock().ok()?.clone())
            .map(|layout| layout.framebuffer_rects())
            .unwrap_or_default()
    }

    async fn set_monitor_layout(&self, layout: MonitorLayout) -> Result<(), SessionError> {
        let Some(rt) = &self.runtime else {
            return Err(SessionError::NotRunning("rdp not connected".to_string()));
        };
        // The sidecar sends the layout as one Display Control monitor-layout
        // PDU; the server answers with a resized (combined) framebuffer (#3696).
        rt.send(HostMessage::SetMonitorLayout(layout.monitors().to_vec()))
            .await?;
        if let Ok(mut current) = rt.shared.monitor_layout.lock() {
            *current = Some(layout);
        }
        Ok(())
    }

    async fn get_clipboard(&self) -> Option<String> {
        let rt = self.runtime.as_ref()?;
        let text = rt.shared.clipboard.lock().await.clone();
        if text.is_empty() {
            None
        } else {
            Some(text)
        }
    }

    /// Every remote CLIPRDR text copy the sidecar forwards (#4836).
    fn subscribe_clipboard(&self) -> Option<ClipboardTextReceiver> {
        Some(self.runtime.as_ref()?.shared.clipboard_changes.subscribe())
    }

    async fn set_clipboard(&self, text: String) -> Result<(), SessionError> {
        let Some(rt) = &self.runtime else {
            return Err(SessionError::NotRunning("rdp not connected".to_string()));
        };
        if rt.shared.view_only {
            return Ok(());
        }
        // Forwarded to the sidecar, which mirrors the text to the remote over the
        // CLIPRDR channel (#1756).
        rt.update(HostMessage::SetClipboard(text)).await
    }

    async fn get_clipboard_image(&self) -> Option<ClipboardImage> {
        let rt = self.runtime.as_ref()?;
        rt.shared.clipboard_image.lock().await.clone()
    }

    async fn set_clipboard_image(&self, image: ClipboardImage) -> Result<(), SessionError> {
        let Some(rt) = &self.runtime else {
            return Err(SessionError::NotRunning("rdp not connected".to_string()));
        };
        if rt.shared.view_only {
            return Ok(());
        }
        // Bound it before it reaches the IPC frame (an oversize image would fail
        // the sidecar write) — the sidecar re-checks on its side too.
        image
            .validate()
            .map_err(|v| SessionError::InvalidConfig(format!("clipboard image rejected: {v}")))?;
        // Forwarded to the sidecar, which advertises CF_DIB to the remote and
        // serves the image when the remote pastes.
        rt.update(HostMessage::SetClipboardImage(image)).await
    }

    async fn remote_clipboard_files(&self) -> Vec<RemoteClipboardFile> {
        let Some(rt) = &self.runtime else {
            return Vec::new();
        };
        rt.shared.remote_clipboard_files.lock().await.clone()
    }

    async fn fetch_remote_clipboard_file(&self, index: u32) -> Result<PathBuf, SessionError> {
        let rt = self
            .runtime
            .as_ref()
            .ok_or_else(|| SessionError::NotRunning("rdp not connected".to_string()))?;

        // The file must be one the sidecar surfaced (#1793): the remote can only
        // ever serve an advertised index, and its name is already sanitized.
        let meta = {
            let files = rt.shared.remote_clipboard_files.lock().await;
            files
                .iter()
                .find(|f| f.index == index)
                .cloned()
                .ok_or_else(|| {
                    SessionError::InvalidConfig(format!("unknown clipboard file index {index}"))
                })?
        };
        if meta.is_dir {
            return Err(SessionError::InvalidConfig(format!(
                "clipboard entry {index} is a directory"
            )));
        }

        // Register a channel for this fetch before asking, so no chunk can race in
        // ahead of us.
        let request_id = rt.next_fetch_id.fetch_add(1, Ordering::Relaxed);
        let (tx, mut rx) = mpsc::unbounded_channel::<FetchEvent>();
        rt.shared
            .fetches
            .lock()
            .map_err(|_| SessionError::NotRunning("rdp session state poisoned".to_string()))?
            .insert(request_id, tx);

        // Ensure the registration is removed however we leave this function.
        let _guard = FetchGuard {
            shared: rt.shared.clone(),
            request_id,
        };

        rt.send(HostMessage::FetchClipboardFile { request_id, index })
            .await?;

        // Stage the bytes into a sanitized, per-fetch temp file, writing each
        // chunk straight to disk so memory stays bounded regardless of file size.
        // `std::fs` (not `tokio::fs`) matches the sidecar's own file handling and
        // avoids requiring tokio's `fs` feature, which core is built without when
        // it is a dependency of the sidecar; each write is at most one 8 MiB chunk.
        use std::io::Write;
        let staged = staged_path_for(&meta, request_id)?;
        let mut file = std::fs::File::create(&staged)
            .map_err(|e| io_error(format!("failed to stage clipboard file: {e}")))?;
        let cap = meta.size; // advertised size; extra bytes beyond it are refused
        let mut written: u64 = 0;
        let mut chunk_index: u64 = 0;
        loop {
            // A sidecar that exits mid-fetch ends the reader task, which cancels
            // the session token; stop waiting then instead of hanging the paste
            // forever on chunks that will never come (#4004).
            let event = tokio::select! {
                event = rx.recv() => event,
                _ = rt.cancel.cancelled() => None,
                // The helper is alive and the server never answers (#6030).
                _ = tokio::time::sleep(FETCH_STALL_TIMEOUT) => {
                    return Err(io_error(format!(
                        "the server sent no data of {} for {}s",
                        meta.name,
                        FETCH_STALL_TIMEOUT.as_secs()
                    )));
                }
            };
            match event {
                Some(FetchEvent::Chunk {
                    position,
                    data,
                    last,
                }) => {
                    // Validate ordering, forward progress and the size cap before
                    // writing anything: an empty non-final chunk or an
                    // unbounded chunk stream is refused instead of hanging.
                    let plan = plan_clipboard_chunk(
                        position,
                        data.len() as u64,
                        last,
                        written,
                        chunk_index,
                        cap,
                    )
                    .map_err(io_error)?;
                    chunk_index += 1;
                    file.write_all(&data)
                        .map_err(|e| io_error(format!("failed to stage chunk: {e}")))?;
                    written += data.len() as u64;
                    if plan == ChunkPlan::Finish {
                        file.flush()
                            .map_err(|e| io_error(format!("failed to flush stage: {e}")))?;
                        return Ok(staged);
                    }
                }
                Some(FetchEvent::Error(message)) => {
                    return Err(io_error(format!(
                        "remote clipboard file fetch failed: {message}"
                    )));
                }
                // The reader task ended (session torn down) before the final chunk.
                None => {
                    return Err(SessionError::NotRunning(
                        "rdp session ended during clipboard fetch".to_string(),
                    ));
                }
            }
        }
    }

    fn subscribe_cert_prompts(&self) -> Option<CertPromptReceiver> {
        self.cert_prompt_rx.lock().ok().and_then(|mut g| g.take())
    }

    async fn send_cert_decision(&self, accept: bool, remember: bool) -> Result<(), SessionError> {
        let Some(rt) = &self.runtime else {
            return Err(SessionError::NotRunning("rdp not connected".to_string()));
        };
        // Route the verdict down to the sidecar, which is blocking its connect on
        // it (#1767). `remember` is informational here — the host already
        // persisted (or not) before calling.
        rt.send(HostMessage::CertDecision { accept, remember })
            .await
    }

    fn fatal_error(&self) -> Option<SessionError> {
        self.runtime.as_ref()?.shared.fatal_error()
    }

    fn connect_states(&self) -> Option<tokio::sync::watch::Receiver<GraphicalState>> {
        Some(self.runtime.as_ref()?.shared.helper_state.subscribe())
    }

    fn negotiated_security(&self) -> Option<NegotiatedSecurity> {
        let shared = &self.runtime.as_ref()?.shared;
        shared.security.lock().ok().and_then(|slot| *slot)
    }

    async fn wait_until_established(&self) -> Result<(), SessionError> {
        match &self.runtime {
            Some(rt) => rt.shared.wait_until_established().await,
            None => Err(SessionError::NotRunning(
                "rdp session not connected".to_string(),
            )),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::connection::{CursorUpdate, DirtyRect, FrameUpdate};

    #[test]
    fn metadata_and_capabilities() {
        let r = SidecarRdp::new();
        assert_eq!(r.type_id(), "rdp");
        assert_eq!(r.display_name(), "RDP");
        let caps = r.capabilities();
        assert!(caps.graphical);
        assert!(!caps.terminal);
        assert!(!caps.file_browser);
    }

    #[test]
    fn graphical_none_until_connected() {
        assert!(SidecarRdp::new().graphical().is_none());
    }

    // ── missing helper (#4004) ────────────────────────────────────────────────

    /// Assert a helper-launch failure is actionable: it names the missing path,
    /// the build script and the override env var.
    fn assert_actionable_missing_helper(
        result: Result<(), SessionError>,
        path: &Path,
        label: &str,
    ) {
        // Typed, so the failure screen shows user copy, not this text (#6590).
        let msg = match result {
            Err(SessionError::Classified {
                kind: ConnectFailureKind::HelperUnavailable,
                message,
            }) => message,
            other => panic!("{label}: expected HelperUnavailable, got {other:?}"),
        };
        assert!(
            msg.contains(&path.display().to_string()),
            "{label}: names the helper path: {msg}"
        );
        assert!(
            msg.contains("scripts/build-rdp-sidecar.sh"),
            "{label}: names the build script: {msg}"
        );
        assert!(
            msg.contains(HELPER_PATH_ENV),
            "{label}: names the override: {msg}"
        );
    }

    /// A dev checkout that never built the sidecar (no embedded digest, or the
    /// `$TERMIHUB_RDP_HELPER` override pointing nowhere) gets the actionable
    /// "failed to launch RDP helper" error instead of a bare spawn error.
    #[tokio::test]
    async fn missing_helper_yields_actionable_launch_error() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join(HELPER_BIN_NAME);
        for (override_active, label) in [(false, "no digest"), (true, "override")] {
            let result = spawn_helper(&missing, override_active, None).map(|_| ());
            if let Err(SessionError::Classified { message: m, .. }) = &result {
                assert!(
                    m.starts_with("failed to launch RDP helper"),
                    "{label}: launch failure: {m}"
                );
            }
            assert_actionable_missing_helper(result, &missing, label);
        }
    }

    /// With a build-time digest embedded (release builds), a missing helper
    /// fails the integrity read before any spawn — and that message is just as
    /// actionable as the launch failure.
    #[tokio::test]
    async fn missing_helper_with_embedded_digest_is_actionable() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join(HELPER_BIN_NAME);
        let digest = "0".repeat(64);
        let result = spawn_helper(&missing, false, Some(&digest)).map(|_| ());
        if let Err(SessionError::Classified { message: m, .. }) = &result {
            assert!(
                m.contains("for integrity verification"),
                "fails the integrity read: {m}"
            );
        }
        assert_actionable_missing_helper(result, &missing, "embedded digest");
    }

    /// A helper whose bytes do not match the embedded digest is the same typed
    /// `helper_unavailable` as a missing one (#6590): a damaged install the
    /// user fixes by reinstalling, never by retrying.
    #[tokio::test]
    async fn damaged_helper_is_helper_unavailable() {
        let dir = tempfile::tempdir().unwrap();
        let damaged = dir.path().join(HELPER_BIN_NAME);
        std::fs::write(&damaged, b"not the helper").unwrap();
        let digest = "0".repeat(64);
        let result = spawn_helper(&damaged, false, Some(&digest)).map(|_| ());
        match result {
            Err(err) => {
                assert_eq!(
                    err.connect_failure_kind(),
                    Some(ConnectFailureKind::HelperUnavailable),
                    "{err:?}"
                );
                assert!(err.user_message().contains("integrity check failed"));
            }
            Ok(()) => panic!("a damaged helper must not launch"),
        }
    }

    // ── clipboard-fetch progress guard ────────────────────────────────────────

    /// Replays a chunk stream through `plan_clipboard_chunk` exactly as the fetch
    /// loop does (advancing `written`/`chunk_index`, stopping on `Finish`), so
    /// the guard can be exercised deterministically without a live sidecar. A
    /// stream that never yields `Finish` and never errors would hang the real
    /// loop; here that shows up as running off the end of `chunks`.
    fn drive_fetch(chunks: &[(u64, u64, bool)], cap: Option<u64>) -> Result<u64, String> {
        let mut written: u64 = 0;
        for (chunk_index, &(position, data_len, last)) in (0_u64..).zip(chunks.iter()) {
            let plan = plan_clipboard_chunk(position, data_len, last, written, chunk_index, cap)?;
            written += data_len;
            if plan == ChunkPlan::Finish {
                return Ok(written);
            }
        }
        // The stream ended without a final chunk — the real loop would keep
        // awaiting more (or see the channel close); surface it distinctly.
        Err("stream ended without a final chunk".to_string())
    }

    #[test]
    fn empty_non_final_chunk_is_rejected_not_looped() {
        // A single empty non-final chunk must error immediately rather than
        // leaving the loop waiting forever.
        let err = drive_fetch(&[(0, 0, false)], Some(100)).unwrap_err();
        assert!(err.contains("empty non-final chunk"), "got: {err}");
    }

    #[test]
    fn endless_empty_non_final_stream_terminates_with_error() {
        // A peer streaming nothing but empty non-final chunks must be stopped;
        // the guard fails on the first one so this can never spin.
        let stream = vec![(0u64, 0u64, false); 10_000];
        let err = drive_fetch(&stream, None).unwrap_err();
        assert!(err.contains("empty non-final chunk"), "got: {err}");
    }

    #[test]
    fn normal_multi_chunk_transfer_succeeds() {
        // Three ordered non-empty chunks, the last flagged final, complete fine.
        let stream = vec![(0, 4, false), (4, 4, false), (8, 2, true)];
        assert_eq!(drive_fetch(&stream, Some(10)).unwrap(), 10);
    }

    #[test]
    fn empty_final_chunk_is_allowed() {
        // A zero-byte file (empty but final chunk) is legitimate and must end.
        assert_eq!(drive_fetch(&[(0, 0, true)], Some(0)).unwrap(), 0);
    }

    #[test]
    fn out_of_order_chunk_is_rejected() {
        let err = drive_fetch(&[(0, 4, false), (99, 4, true)], None).unwrap_err();
        assert!(err.contains("out of order"), "got: {err}");
    }

    #[test]
    fn exceeding_advertised_size_is_rejected() {
        let err = drive_fetch(&[(0, 4, false), (4, 8, true)], Some(10)).unwrap_err();
        assert!(err.contains("exceeded its advertised size"), "got: {err}");
    }

    #[test]
    fn chunk_count_ceiling_is_enforced() {
        // At the ceiling the next chunk is rejected regardless of its contents,
        // bounding the loop even when no size was advertised.
        let plan = plan_clipboard_chunk(0, 4, false, 0, MAX_CLIPBOARD_FETCH_CHUNKS, None);
        assert!(plan.unwrap_err().contains("without completing"));
    }

    #[test]
    fn schema_is_rdp_schema() {
        let schema = SidecarRdp::new().settings_schema();
        let keys: Vec<&str> = schema.groups.iter().map(|g| g.key.as_str()).collect();
        assert_eq!(
            keys,
            vec![
                "connection",
                "authentication",
                "display",
                "features",
                "rdp",
                "advanced",
                "proxy"
            ]
        );
    }

    #[test]
    fn graphical_capabilities_advertise_username_password_and_nla() {
        let caps = SidecarRdp::new().graphical_capabilities();
        assert!(caps.auth_kinds.contains(&AuthKind::UsernamePassword));
        assert!(caps.auth_kinds.contains(&AuthKind::Nla));
        assert!(caps.view_only_capable);
        assert!(caps.supports_dynamic_resize);
        assert!(caps.supports_clipboard);
        assert!(caps.supports_clipboard_image);
        assert_eq!(caps.multi_monitor, MultiMonitorCapability::supported());
    }

    /// Regression (#4017): editor-cleared fields arrive as `null`; a plain
    /// `String` field (domain, username, shared folder) must treat that as unset
    /// rather than failing the whole parse.
    #[test]
    fn parse_config_treats_null_fields_as_unset() {
        let cfg = SidecarRdp::parse_config(serde_json::json!({
            "host": "example.com",
            "username": null,
            "domain": null,
            "securityMode": null,
            "sharedFolderPath": null,
            "width": null,
        }))
        .expect("null fields must not fail the parse");
        assert_eq!(cfg.host, "example.com");
        assert_eq!(cfg.username, "");
        assert_eq!(cfg.domain, "");
        assert_eq!(cfg.security_mode, RdpConfig::default().security_mode);
        assert_eq!(cfg.width, None);
    }

    #[test]
    fn parse_config_stamps_delayed_render_from_host_capability() {
        // The flag is never taken from the settings JSON — it is host-controlled.
        // Whatever the JSON says, parse_config overwrites it with the build's OS
        // capability (#1804), so a platform without the binding never surfaces the
        // delayed list.
        let cfg = SidecarRdp::parse_config(serde_json::json!({
            "host": "example.com",
            "clipboardDelayedRender": true,
        }))
        .unwrap();
        assert_eq!(
            cfg.clipboard_delayed_render,
            config::host_supports_clipboard_delayed_render()
        );

        // Absent from the JSON, it is still stamped from the host capability.
        let cfg = SidecarRdp::parse_config(serde_json::json!({ "host": "example.com" })).unwrap();
        assert_eq!(
            cfg.clipboard_delayed_render,
            config::host_supports_clipboard_delayed_render()
        );
    }

    #[tokio::test]
    async fn connect_requires_host() {
        let mut r = SidecarRdp::new();
        let err = r.connect(serde_json::json!({})).await.unwrap_err();
        assert!(matches!(err, SessionError::InvalidConfig(_)));
        // No child was spawned, so nothing is connected.
        assert!(!r.is_connected());
    }

    /// A pre-cancelled token aborts the connect before the sidecar helper is
    /// launched and surfaces the shared cancellation error, leaving the backend
    /// disconnected. The config is otherwise valid, so only the
    /// token stops it.
    #[tokio::test]
    async fn connect_cancellable_precancelled_aborts_before_spawn() {
        let mut r = SidecarRdp::new();
        let token = CancellationToken::new();
        token.cancel();
        let result = r
            .connect_cancellable(
                serde_json::json!({ "host": "rdp.example.com", "port": 3389 }),
                Some(token),
            )
            .await;
        assert!(
            matches!(&result, Err(SessionError::SpawnFailed(m)) if m.contains("cancelled")),
            "expected cancellation error, got {result:?}"
        );
        assert!(!r.is_connected());
    }

    /// With no token the cancellable path behaves exactly as `connect`: a
    /// missing host fails the same way, with no child spawned.
    #[tokio::test]
    async fn connect_cancellable_none_matches_connect() {
        let plain = SidecarRdp::new().connect(serde_json::json!({})).await;
        let cancellable = SidecarRdp::new()
            .connect_cancellable(serde_json::json!({}), None)
            .await;
        assert!(matches!(plain, Err(SessionError::InvalidConfig(_))));
        assert!(matches!(cancellable, Err(SessionError::InvalidConfig(_))));
    }

    #[tokio::test]
    async fn connect_rejects_malformed_settings() {
        let mut r = SidecarRdp::new();
        // `port` must be a number; a string is a hard config error, not a spawn.
        let err = r
            .connect(serde_json::json!({ "host": "h", "port": "not-a-number" }))
            .await
            .unwrap_err();
        assert!(matches!(err, SessionError::InvalidConfig(_)));
    }

    #[tokio::test]
    async fn graphical_methods_error_when_disconnected() {
        let r = SidecarRdp::new();
        assert!(r
            .send_input(InputEvent::Key {
                code: "KeyA".to_string(),
                pressed: true,
                keysym: None,
            })
            .await
            .is_err());
        assert!(r.get_clipboard().await.is_none());
        assert!(r.set_clipboard("x".to_string()).await.is_err());
        // `resize` exists on both ConnectionType and GraphicalBackend; the
        // graphical (pixel) one is the trait method under test.
        assert!(GraphicalBackend::resize(&r, 800, 600).await.is_err());
    }

    #[test]
    fn helper_env_override_resolves_to_existing_file() {
        let tmp = tempfile::tempdir().unwrap();
        let fake = tmp.path().join("termihub-rdp-helper");
        std::fs::write(&fake, b"#!/bin/sh\n").unwrap();
        // Inject the override instead of mutating the process environment (#3419).
        let resolved = resolve_helper_binary_with(&HelperSearch {
            override_path: Some(fake.clone().into_os_string()),
            current_exe: None,
            search_path: None,
            cwd: None,
        });
        assert_eq!(resolved, fake);
    }

    /// The bare-name fallback must resolve to the ABSOLUTE path the OS
    /// would execute from PATH, so the pre-spawn integrity check hashes the exact
    /// file `Command::new` later spawns.
    ///
    /// Before the fix `resolve_helper_binary` returned the bare `HELPER_BIN_NAME`
    /// when neither the override nor the next-to-exe candidate existed. That bare
    /// name is opened by `sha256_hex_of_file` **relative to CWD**, while spawn
    /// resolves it via **PATH** — potentially two different files (and in a
    /// release build with an embedded digest, hashing the nonexistent relative
    /// path errors and refuses to spawn even when a valid helper is on PATH).
    ///
    /// This test plants a fake helper on PATH (and nowhere the earlier branches
    /// look) and asserts the resolved path is absolute, is that exact file, and
    /// hashes to that file's bytes — i.e. hash-file == spawn-file. It fails
    /// (non-absolute bare name) without the fix.
    #[test]
    fn bare_name_resolves_to_absolute_path_on_path() {
        let tmp = tempfile::tempdir().unwrap();
        let helper = tmp.path().join(HELPER_BIN_NAME);
        std::fs::write(&helper, b"fake helper bytes").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = std::fs::metadata(&helper).unwrap().permissions();
            perms.set_mode(0o755);
            std::fs::set_permissions(&helper, perms).unwrap();
        }

        // Inject the search inputs rather than mutating the process-global PATH:
        // a temporary PATH races every concurrently running test that resolves a
        // binary through it (local-shell PTY spawns failed to find their shell,
        // #3419). No override (so the first branch is skipped), no executable dir
        // (so the second is too), and a search path holding only the temp dir (so
        // the bare name resolves there and nowhere else).
        let resolved = resolve_helper_binary_with(&HelperSearch {
            override_path: None,
            current_exe: None,
            search_path: Some(tmp.path().as_os_str().to_owned()),
            cwd: std::env::current_dir().ok(),
        });

        // The bug returned a bare, relative name; the fix returns an absolute one.
        assert!(
            resolved.is_absolute(),
            "resolve_helper_binary must return an absolute path, got {resolved:?}"
        );
        // ...and it is exactly the file we planted on PATH — the one spawn runs.
        assert_eq!(
            std::fs::canonicalize(&resolved).unwrap(),
            std::fs::canonicalize(&helper).unwrap()
        );
        // So the integrity check hashes the exact bytes that would be spawned.
        assert_eq!(
            integrity::sha256_hex_of_file(&resolved).unwrap(),
            integrity::sha256_hex_of_file(&helper).unwrap()
        );
    }

    fn test_shared() -> Arc<SidecarShared> {
        Arc::new(SidecarShared::new(false, None))
    }

    /// End-to-end bridge over an in-memory pipe: a `SidecarMessage::Frame`
    /// "written by the sidecar" must surface on the frame receiver the shared
    /// #1680 canvas subscribes to. This is the loopback that proves a decoded
    /// RDP frame reaches the shared layer, without a live RDP server or the real
    /// helper binary.
    #[tokio::test]
    async fn reader_routes_frame_to_shared_receiver() {
        let (mut sidecar_stdout, host_read) = tokio::io::duplex(1024 * 1024);
        let (frame_tx, mut frame_rx) = mpsc::channel(CHANNEL_DEPTH);
        let (cursor_tx, _cursor_rx) = mpsc::channel(CHANNEL_DEPTH);
        let (cert_tx, _cert_rx) = mpsc::channel(CHANNEL_DEPTH);
        let cancel = CancellationToken::new();
        let reader = tokio::spawn(run_reader(
            host_read,
            frame_tx,
            cursor_tx,
            cert_tx,
            test_shared(),
            cancel.clone(),
        ));

        let frame = FrameUpdate {
            width: 2,
            height: 1,
            rects: vec![DirtyRect {
                x: 0,
                y: 0,
                width: 2,
                height: 1,
                data: vec![10, 20, 30, 40, 50, 60, 70, 80],
                jpeg: None,
            }],
        };
        write_message(&mut sidecar_stdout, &SidecarMessage::Frame(frame.clone()))
            .await
            .unwrap();

        let got = frame_rx
            .recv()
            .await
            .expect("a frame must reach the canvas");
        assert_eq!(got, frame);

        cancel.cancel();
        let _ = reader.await;
    }

    #[tokio::test]
    async fn reader_mirrors_clipboard_and_stops_on_eof() {
        let (mut sidecar_stdout, host_read) = tokio::io::duplex(1024 * 1024);
        let (frame_tx, _frame_rx) = mpsc::channel(CHANNEL_DEPTH);
        let (cursor_tx, mut cursor_rx) = mpsc::channel(CHANNEL_DEPTH);
        let (cert_tx, _cert_rx) = mpsc::channel(CHANNEL_DEPTH);
        let shared = test_shared();
        // A remote copy also notifies the desktop's clipboard push (#4836).
        let mut clipboard_changes = shared.clipboard_changes.subscribe();
        let cancel = CancellationToken::new();
        let reader = tokio::spawn(run_reader(
            host_read,
            frame_tx,
            cursor_tx,
            cert_tx,
            shared.clone(),
            cancel.clone(),
        ));

        write_message(
            &mut sidecar_stdout,
            &SidecarMessage::Cursor(CursorUpdate {
                x: 3,
                y: 4,
                visible: true,
                shape: None,
            }),
        )
        .await
        .unwrap();
        write_message(
            &mut sidecar_stdout,
            &SidecarMessage::Clipboard("copied".to_string()),
        )
        .await
        .unwrap();

        let cursor = cursor_rx.recv().await.unwrap();
        assert_eq!((cursor.x, cursor.y), (3, 4));

        // Closing the sidecar's stdout ends the reader and cancels the session.
        drop(sidecar_stdout);
        let _ = reader.await;
        assert!(cancel.is_cancelled());
        assert_eq!(&*shared.clipboard.lock().await, "copied");
        assert!(clipboard_changes.has_changed().unwrap());
        assert_eq!(*clipboard_changes.borrow_and_update(), "copied");
    }

    /// The writer forwards a queued `HostMessage` to what would be the sidecar's
    /// stdin — proving input travels the other direction across the boundary.
    #[tokio::test]
    async fn writer_forwards_input_to_sidecar_stdin() {
        let (host_write, mut sidecar_stdin) = tokio::io::duplex(1024 * 1024);
        let (tx, rx) = mpsc::channel(CHANNEL_DEPTH);
        let cancel = CancellationToken::new();
        let writer = tokio::spawn(run_writer(host_write, rx, cancel.clone()));

        let ev = InputEvent::Pointer {
            x: 7,
            y: 8,
            buttons: 0b001,
        };
        tx.send(HostMessage::Input(ev.clone())).await.unwrap();

        let got = read_message::<_, HostMessage>(&mut sidecar_stdin)
            .await
            .unwrap();
        assert_eq!(got, HostMessage::Input(ev));

        cancel.cancel();
        let _ = writer.await;
    }

    /// A pixel resize must cross the boundary to the sidecar's stdin as a
    /// `HostMessage::Resize` — the seam that carries #1755's Display Control
    /// resize request, proven over a loopback pipe without the real helper.
    #[tokio::test]
    async fn writer_forwards_resize_to_sidecar_stdin() {
        let (host_write, mut sidecar_stdin) = tokio::io::duplex(1024 * 1024);
        let (tx, rx) = mpsc::channel(CHANNEL_DEPTH);
        let cancel = CancellationToken::new();
        let writer = tokio::spawn(run_writer(host_write, rx, cancel.clone()));

        tx.send(HostMessage::Resize {
            width: 1600,
            height: 900,
        })
        .await
        .unwrap();

        let got = read_message::<_, HostMessage>(&mut sidecar_stdin)
            .await
            .unwrap();
        assert_eq!(
            got,
            HostMessage::Resize {
                width: 1600,
                height: 900,
            }
        );

        cancel.cancel();
        let _ = writer.await;
    }

    /// An untrusted-cert prompt written by the sidecar must surface on the
    /// cert-prompt receiver the manager subscribes to (#1767) — the loopback
    /// that proves the prompt reaches the trust-decision layer without a live RDP
    /// server or an untrusted certificate.
    #[tokio::test]
    async fn reader_forwards_cert_prompt() {
        let (mut sidecar_stdout, host_read) = tokio::io::duplex(1024 * 1024);
        let (frame_tx, _frame_rx) = mpsc::channel(CHANNEL_DEPTH);
        let (cursor_tx, _cursor_rx) = mpsc::channel(CHANNEL_DEPTH);
        let (cert_tx, mut cert_rx) = mpsc::channel(CHANNEL_DEPTH);
        let cancel = CancellationToken::new();
        let reader = tokio::spawn(run_reader(
            host_read,
            frame_tx,
            cursor_tx,
            cert_tx,
            test_shared(),
            cancel.clone(),
        ));

        write_message(
            &mut sidecar_stdout,
            &SidecarMessage::CertPrompt {
                fingerprint: "sha256:AB:CD".to_string(),
                subject: Some("CN=rdsh-07".to_string()),
                issuer: None,
                host: Some("rdsh-07.corp.example".to_string()),
                redirected_from: Some("desk.example".to_string()),
                redirect_hop: Some(1),
            },
        )
        .await
        .unwrap();

        let prompt = cert_rx
            .recv()
            .await
            .expect("cert prompt must reach the manager");
        assert_eq!(prompt.fingerprint, "sha256:AB:CD");
        assert_eq!(prompt.subject.as_deref(), Some("CN=rdsh-07"));
        // The redirect context reaches the manager intact (#8475).
        assert_eq!(prompt.host.as_deref(), Some("rdsh-07.corp.example"));
        assert_eq!(prompt.redirected_from.as_deref(), Some("desk.example"));
        assert_eq!(prompt.redirect_hop, Some(1));

        cancel.cancel();
        let _ = reader.await;
    }

    #[tokio::test]
    async fn reader_stops_on_fatal_error_message() {
        let (mut sidecar_stdout, host_read) = tokio::io::duplex(1024 * 1024);
        let (frame_tx, _frame_rx) = mpsc::channel(CHANNEL_DEPTH);
        let (cursor_tx, _cursor_rx) = mpsc::channel(CHANNEL_DEPTH);
        let (cert_tx, _cert_rx) = mpsc::channel(CHANNEL_DEPTH);
        let cancel = CancellationToken::new();
        let reader = tokio::spawn(run_reader(
            host_read,
            frame_tx,
            cursor_tx,
            cert_tx,
            test_shared(),
            cancel.clone(),
        ));
        write_message(
            &mut sidecar_stdout,
            &SidecarMessage::Error("auth failed".to_string()),
        )
        .await
        .unwrap();
        // A fatal Error ends the reader and cancels the session.
        let _ = reader.await;
        assert!(cancel.is_cancelled());
        // Consume state variant to keep the import used across cfgs.
        let _ = SidecarMessage::State(GraphicalState::AuthFailed);
    }

    /// Drive the reader over `script` (then EOF) and return the fatal error it
    /// recorded, plus whether the frame channel closed (#3390).
    async fn fatal_after(script: Vec<SidecarMessage>) -> (Option<SessionError>, bool) {
        let (mut sidecar_stdout, host_read) = tokio::io::duplex(1024 * 1024);
        let (frame_tx, mut frame_rx) = mpsc::channel(CHANNEL_DEPTH);
        let (cursor_tx, _cursor_rx) = mpsc::channel(CHANNEL_DEPTH);
        let (cert_tx, _cert_rx) = mpsc::channel(CHANNEL_DEPTH);
        let shared = test_shared();
        let reader = tokio::spawn(run_reader(
            host_read,
            frame_tx,
            cursor_tx,
            cert_tx,
            shared.clone(),
            CancellationToken::new(),
        ));
        for msg in &script {
            write_message(&mut sidecar_stdout, msg).await.unwrap();
        }
        drop(sidecar_stdout);
        // The frame channel closing is what the supervisor observes; the typed
        // reason must already be recorded by then.
        let closed = frame_rx.recv().await.is_none();
        let fatal = shared.fatal_error();
        let _ = reader.await;
        (fatal, closed)
    }

    #[tokio::test]
    async fn the_helper_states_are_followed_while_it_connects() {
        let (mut sidecar_stdout, host_read) = tokio::io::duplex(1024 * 1024);
        let (frame_tx, _frame_rx) = mpsc::channel(CHANNEL_DEPTH);
        let (cursor_tx, _cursor_rx) = mpsc::channel(CHANNEL_DEPTH);
        let (cert_tx, _cert_rx) = mpsc::channel(CHANNEL_DEPTH);
        let shared = test_shared();
        let mut states = shared.helper_state.subscribe();
        assert_eq!(*states.borrow(), GraphicalState::Connecting);
        let _reader = tokio::spawn(run_reader(
            host_read,
            frame_tx,
            cursor_tx,
            cert_tx,
            shared.clone(),
            CancellationToken::new(),
        ));
        for state in [GraphicalState::Authenticating, GraphicalState::Active] {
            write_message(&mut sidecar_stdout, &SidecarMessage::State(state))
                .await
                .unwrap();
            states.changed().await.unwrap();
            assert_eq!(*states.borrow_and_update(), state);
        }
    }

    #[tokio::test]
    async fn typed_auth_failure_maps_to_auth_failed() {
        let (fatal, closed) = fatal_after(vec![
            SidecarMessage::State(GraphicalState::AuthFailed),
            SidecarMessage::Failure {
                kind: SidecarFailureKind::Auth,
                message: "CredSSP logon failure".to_string(),
            },
            SidecarMessage::Error("CredSSP logon failure".to_string()),
        ])
        .await;
        assert!(closed);
        assert!(matches!(fatal, Some(SessionError::AuthFailed)), "{fatal:?}");
    }

    #[tokio::test]
    async fn typed_connect_failure_maps_to_connection_failed() {
        let (fatal, _) = fatal_after(vec![
            SidecarMessage::Failure {
                kind: SidecarFailureKind::Connect,
                message: "RDP TCP connect failed".to_string(),
            },
            SidecarMessage::Error("RDP TCP connect failed".to_string()),
        ])
        .await;
        match fatal {
            Some(SessionError::ConnectionFailed(msg)) => {
                assert_eq!(msg, "RDP TCP connect failed")
            }
            other => panic!("expected ConnectionFailed, got {other:?}"),
        }
    }

    /// A refused / unreachable / unresolvable host (#5380) keeps its typed
    /// connect category, so the RDP tab shows the same heading a terminal does.
    #[tokio::test]
    async fn typed_tcp_failures_map_to_classified_kinds() {
        for (kind, expected) in [
            (SidecarFailureKind::Refused, ConnectFailureKind::Refused),
            (
                SidecarFailureKind::Unreachable,
                ConnectFailureKind::Unreachable,
            ),
            (SidecarFailureKind::Dns, ConnectFailureKind::Dns),
            (SidecarFailureKind::Timeout, ConnectFailureKind::Timeout),
        ] {
            let (fatal, _) = fatal_after(vec![SidecarMessage::Failure {
                kind,
                message: "RDP TCP connect to h:3389 failed: refused".to_string(),
            }])
            .await;
            let fatal = fatal.expect("a typed failure is recorded");
            assert_eq!(fatal.connect_failure_kind(), Some(expected), "{kind:?}");
            assert_eq!(
                fatal.user_message(),
                "RDP TCP connect to h:3389 failed: refused"
            );
        }
    }

    /// A rejected certificate and a failed TLS upgrade (#6590) keep their typed
    /// kinds, so the RDP tab says what happened instead of "Connection failed".
    #[tokio::test]
    async fn typed_certificate_and_tls_failures_map_to_classified_kinds() {
        for (kind, expected, message) in [
            (
                SidecarFailureKind::CertificateRejected,
                ConnectFailureKind::HostKeyUntrusted,
                "you rejected the RDP server certificate (server key sha256:AA)",
            ),
            (
                SidecarFailureKind::Tls,
                ConnectFailureKind::TlsFailed,
                "RDP TLS upgrade failed: received fatal alert: HandshakeFailure",
            ),
            (
                SidecarFailureKind::SecurityUnsupported,
                ConnectFailureKind::SecurityUnsupported,
                "negotiation failure: server requires Enhanced RDP Security with CredSSP",
            ),
        ] {
            let (fatal, _) = fatal_after(vec![SidecarMessage::Failure {
                kind,
                message: message.to_string(),
            }])
            .await;
            let fatal = fatal.expect("a typed failure is recorded");
            assert_eq!(fatal.connect_failure_kind(), Some(expected), "{kind:?}");
            assert_eq!(fatal.user_message(), message);
        }
    }

    /// A deliberate server end (#4321) is typed, so the supervisor rests the
    /// session instead of auto-reconnecting.
    #[tokio::test]
    async fn typed_server_close_maps_to_server_closed() {
        let (fatal, closed) = fatal_after(vec![
            SidecarMessage::State(GraphicalState::ServerClosed),
            SidecarMessage::Failure {
                kind: SidecarFailureKind::ServerClosed,
                message: "The user logged off.".to_string(),
            },
        ])
        .await;
        assert!(closed);
        match fatal {
            Some(SessionError::ServerClosed(reason)) => assert_eq!(reason, "The user logged off."),
            other => panic!("expected ServerClosed, got {other:?}"),
        }
    }

    /// A server protocol failure (#4509) carries its reason verbatim.
    #[tokio::test]
    async fn typed_protocol_failure_maps_to_protocol_error() {
        let (fatal, _) = fatal_after(vec![SidecarMessage::Failure {
            kind: SidecarFailureKind::Protocol,
            message: "The RDP server sent data termiHub can't process.".to_string(),
        }])
        .await;
        match fatal {
            Some(SessionError::ProtocolError(reason)) => {
                assert_eq!(reason, "The RDP server sent data termiHub can't process.")
            }
            other => panic!("expected ProtocolError, got {other:?}"),
        }
    }

    /// An older sidecar (no `Failure` frame) and an ordinary drop keep today's
    /// behavior: no typed reason, so the supervisor treats it as a plain drop.
    #[tokio::test]
    async fn untyped_error_or_plain_eof_reports_no_fatal_reason() {
        let (fatal, closed) = fatal_after(vec![
            SidecarMessage::State(GraphicalState::AuthFailed),
            SidecarMessage::Error("auth failed".to_string()),
        ])
        .await;
        assert!(closed);
        assert!(fatal.is_none(), "{fatal:?}");

        let (fatal, closed) =
            fatal_after(vec![SidecarMessage::State(GraphicalState::Active)]).await;
        assert!(closed);
        assert!(fatal.is_none(), "{fatal:?}");
    }

    #[test]
    fn disconnected_backend_reports_no_fatal_reason() {
        assert!(GraphicalBackend::fatal_error(&SidecarRdp::new()).is_none());
    }

    // --- Remote→host delayed rendering (#1793) ---

    #[tokio::test]
    async fn reader_stores_surfaced_remote_clipboard_files() {
        let (mut sidecar_stdout, host_read) = tokio::io::duplex(1024 * 1024);
        let (frame_tx, _f) = mpsc::channel(CHANNEL_DEPTH);
        let (cursor_tx, _c) = mpsc::channel(CHANNEL_DEPTH);
        let (cert_tx, _ce) = mpsc::channel(CHANNEL_DEPTH);
        let shared = test_shared();
        let cancel = CancellationToken::new();
        let reader = tokio::spawn(run_reader(
            host_read,
            frame_tx,
            cursor_tx,
            cert_tx,
            shared.clone(),
            cancel.clone(),
        ));

        let files = vec![RemoteClipboardFile {
            name: "report.pdf".to_string(),
            relative_path: None,
            size: Some(10),
            is_dir: false,
            index: 0,
        }];
        write_message(
            &mut sidecar_stdout,
            &SidecarMessage::RemoteClipboardFiles(files.clone()),
        )
        .await
        .unwrap();

        drop(sidecar_stdout);
        let _ = reader.await;
        assert_eq!(*shared.remote_clipboard_files.lock().await, files);
    }

    /// A sidecar that exits mid-fetch (it tore its session down on a CLIPRDR
    /// error, #4004) must fail the pending paste promptly instead of leaving it
    /// waiting forever on chunks that will never come.
    #[tokio::test]
    async fn fetch_remote_clipboard_file_fails_when_the_sidecar_exits_mid_fetch() {
        let (host_write, mut sidecar_stdin) = tokio::io::duplex(1024 * 1024);
        let (sidecar_stdout, host_read) = tokio::io::duplex(1024 * 1024);
        let (frame_tx, _f) = mpsc::channel(CHANNEL_DEPTH);
        let (cursor_tx, _c) = mpsc::channel(CHANNEL_DEPTH);
        let (cert_tx, _ce) = mpsc::channel(CHANNEL_DEPTH);
        let (to_sidecar, sidecar_rx) = mpsc::channel(CHANNEL_DEPTH);
        let shared = Arc::new(SidecarShared {
            remote_clipboard_files: Mutex::new(vec![RemoteClipboardFile {
                name: "hello.txt".to_string(),
                relative_path: None,
                size: Some(5),
                is_dir: false,
                index: 0,
            }]),
            ..SidecarShared::new(false, None)
        });
        let cancel = CancellationToken::new();
        let reader = tokio::spawn(run_reader(
            host_read,
            frame_tx,
            cursor_tx,
            cert_tx,
            shared.clone(),
            cancel.clone(),
        ));
        let writer = tokio::spawn(run_writer(host_write, sidecar_rx, cancel.clone()));
        // A fake sidecar that receives the fetch request, then exits without
        // answering: its stdout closes.
        let fake = tokio::spawn(async move {
            let msg = read_message::<_, HostMessage>(&mut sidecar_stdin)
                .await
                .expect("fetch request");
            assert!(matches!(msg, HostMessage::FetchClipboardFile { .. }));
            drop(sidecar_stdout);
        });
        let rdp = SidecarRdp {
            runtime: Some(Arc::new(SidecarRuntime {
                to_sidecar,
                shared: shared.clone(),
                next_fetch_id: AtomicU64::new(1),
                cancel: cancel.clone(),
                _tunnel: None,
            })),
            frame_rx: StdMutex::new(None),
            cursor_rx: StdMutex::new(None),
            cert_prompt_rx: StdMutex::new(None),
            tasks: Vec::new(),
        };

        let result = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            rdp.fetch_remote_clipboard_file(0),
        )
        .await
        .expect("the fetch must not hang after the sidecar exited");
        assert!(
            matches!(result, Err(SessionError::NotRunning(_))),
            "expected NotRunning, got {result:?}"
        );
        assert!(shared.fetches.lock().unwrap().is_empty());
        let _ = reader.await;
        let _ = writer.await;
        let _ = fake.await;
    }

    /// The full host round-trip: `fetch_remote_clipboard_file` sends a
    /// `FetchClipboardFile`, a fake sidecar streams the bytes back, and the reader
    /// routes them into a sanitized, bounded staging file whose contents match.
    #[tokio::test]
    async fn fetch_remote_clipboard_file_stages_streamed_bytes() {
        let (host_write, mut sidecar_stdin) = tokio::io::duplex(1024 * 1024);
        let (mut sidecar_stdout, host_read) = tokio::io::duplex(1024 * 1024);
        let (frame_tx, _f) = mpsc::channel(CHANNEL_DEPTH);
        let (cursor_tx, _c) = mpsc::channel(CHANNEL_DEPTH);
        let (cert_tx, _ce) = mpsc::channel(CHANNEL_DEPTH);
        let (to_sidecar, sidecar_rx) = mpsc::channel(CHANNEL_DEPTH);

        let shared = Arc::new(SidecarShared {
            remote_clipboard_files: Mutex::new(vec![RemoteClipboardFile {
                name: "hello.txt".to_string(),
                relative_path: None,
                size: Some(5),
                is_dir: false,
                index: 0,
            }]),
            ..SidecarShared::new(false, None)
        });
        let cancel = CancellationToken::new();
        let reader = tokio::spawn(run_reader(
            host_read,
            frame_tx,
            cursor_tx,
            cert_tx,
            shared.clone(),
            cancel.clone(),
        ));
        let writer = tokio::spawn(run_writer(host_write, sidecar_rx, cancel.clone()));

        // A fake sidecar: on the fetch request, stream the file back in two chunks.
        let fake = tokio::spawn(async move {
            let msg = read_message::<_, HostMessage>(&mut sidecar_stdin)
                .await
                .expect("fetch request");
            let HostMessage::FetchClipboardFile { request_id, index } = msg else {
                panic!("expected FetchClipboardFile, got {msg:?}");
            };
            assert_eq!(index, 0);
            for (position, data, last) in
                [(0u64, b"hel".to_vec(), false), (3u64, b"lo".to_vec(), true)]
            {
                write_message(
                    &mut sidecar_stdout,
                    &SidecarMessage::ClipboardFileChunk {
                        request_id,
                        position,
                        data,
                        last,
                    },
                )
                .await
                .unwrap();
            }
            // Keep stdout open until the test tears down.
            sidecar_stdout
        });

        let rdp = SidecarRdp {
            runtime: Some(Arc::new(SidecarRuntime {
                to_sidecar,
                shared: shared.clone(),
                next_fetch_id: AtomicU64::new(1),
                cancel: cancel.clone(),
                _tunnel: None,
            })),
            frame_rx: StdMutex::new(None),
            cursor_rx: StdMutex::new(None),
            cert_prompt_rx: StdMutex::new(None),
            tasks: Vec::new(),
        };

        let staged = rdp
            .fetch_remote_clipboard_file(0)
            .await
            .expect("fetch should stage the file");
        assert_eq!(std::fs::read(&staged).unwrap(), b"hello");
        // The staged file keeps the sanitized basename.
        assert_eq!(staged.file_name().unwrap().to_str().unwrap(), "hello.txt");
        // The fetch registration was cleaned up.
        assert!(shared.fetches.lock().unwrap().is_empty());

        // Clean up the per-fetch staging directory.
        if let Some(parent) = staged.parent() {
            let _ = std::fs::remove_dir_all(parent);
        }
        cancel.cancel();
        let _ = reader.await;
        let _ = writer.await;
        let _ = fake.await;
    }

    #[tokio::test]
    async fn fetch_rejects_an_unknown_index_without_touching_the_sidecar() {
        // No runtime files surfaced → an unknown index fails fast as InvalidConfig,
        // and (with no runtime) a disconnected backend reports NotRunning.
        let disconnected = SidecarRdp::new();
        assert!(disconnected.remote_clipboard_files().await.is_empty());
        assert!(matches!(
            disconnected.fetch_remote_clipboard_file(0).await,
            Err(SessionError::NotRunning(_))
        ));
    }

    #[test]
    fn sanitize_leaf_rejects_separators_and_traversal() {
        assert_eq!(sanitize_leaf("ok.txt"), Some("ok.txt"));
        assert!(sanitize_leaf("").is_none());
        assert!(sanitize_leaf("..").is_none());
        assert!(sanitize_leaf(".").is_none());
        assert!(sanitize_leaf("a/b").is_none());
        assert!(sanitize_leaf("a\\b").is_none());
        assert!(sanitize_leaf("C:evil").is_none());
        assert!(sanitize_leaf("nul\0byte").is_none());
    }

    // ── multi-monitor (#3696) ─────────────────────────────────────────────────

    #[tokio::test]
    async fn resize_scaled_sends_the_display_scale_only_when_given() {
        // #6928: a HiDPI tab's scale rides the resize; without one the plain
        // resize message is sent, as before.
        let (rdp, mut rx) = rdp_with_channel(false);
        rdp.resize_scaled(2400, 1600, Some(200)).await.unwrap();
        assert_eq!(
            rx.recv().await,
            Some(HostMessage::ResizeScaled {
                width: 2400,
                height: 1600,
                scale_percent: 200,
            })
        );
        rdp.resize_scaled(1280, 800, None).await.unwrap();
        assert_eq!(
            rx.recv().await,
            Some(HostMessage::Resize {
                width: 1280,
                height: 800,
            })
        );
    }

    #[tokio::test]
    async fn monitor_layout_is_empty_for_single_monitor_and_disconnected() {
        assert!(SidecarRdp::new().monitor_layout().is_empty());
        let (rdp, _rx) = rdp_with_channel(false);
        assert!(rdp.monitor_layout().is_empty());
    }

    #[tokio::test]
    async fn set_monitor_layout_forwards_to_the_sidecar_and_is_reported() {
        let (rdp, mut rx) = rdp_with_channel(false);
        let layout = MonitorLayout::normalize(&[
            MonitorRect::new(-1280, 0, 1280, 1024),
            MonitorRect {
                primary: true,
                ..MonitorRect::new(0, 0, 1920, 1080)
            },
        ])
        .unwrap();
        rdp.set_monitor_layout(layout.clone()).await.unwrap();
        assert_eq!(
            rx.recv().await,
            Some(HostMessage::SetMonitorLayout(layout.monitors().to_vec()))
        );
        // Reported in framebuffer coordinates: the left monitor starts at 0.
        let fb = rdp.monitor_layout();
        assert_eq!((fb[0].x, fb[0].width), (0, 1280));
        assert_eq!((fb[1].x, fb[1].width), (1280, 1920));
    }

    #[tokio::test]
    async fn set_monitor_layout_errors_when_disconnected() {
        let layout = MonitorLayout::side_by_side(2, 800, 600).unwrap();
        assert!(SidecarRdp::new().set_monitor_layout(layout).await.is_err());
    }

    // ── image clipboard ───────────────────────────────────────────────────────

    fn rdp_with_channel(view_only: bool) -> (SidecarRdp, mpsc::Receiver<HostMessage>) {
        let (to_sidecar, rx) = mpsc::channel(CHANNEL_DEPTH);
        let shared = Arc::new(SidecarShared::new(view_only, None));
        let rdp = SidecarRdp {
            runtime: Some(Arc::new(SidecarRuntime {
                to_sidecar,
                shared,
                next_fetch_id: AtomicU64::new(1),
                cancel: CancellationToken::new(),
                _tunnel: None,
            })),
            frame_rx: StdMutex::new(None),
            cursor_rx: StdMutex::new(None),
            cert_prompt_rx: StdMutex::new(None),
            tasks: Vec::new(),
        };
        (rdp, rx)
    }

    #[tokio::test]
    async fn reader_stores_a_remote_image_and_clears_it_on_a_newer_text_copy() {
        let (mut sidecar_stdout, host_read) = tokio::io::duplex(1024 * 1024);
        let (frame_tx, _frame_rx) = mpsc::channel(CHANNEL_DEPTH);
        let (cursor_tx, _cursor_rx) = mpsc::channel(CHANNEL_DEPTH);
        let (cert_tx, _cert_rx) = mpsc::channel(CHANNEL_DEPTH);
        let shared = test_shared();
        let cancel = CancellationToken::new();
        let reader = tokio::spawn(run_reader(
            host_read,
            frame_tx,
            cursor_tx,
            cert_tx,
            shared.clone(),
            cancel.clone(),
        ));

        let image = ClipboardImage::new(1, 1, vec![1, 2, 3, 4]).unwrap();
        write_message(
            &mut sidecar_stdout,
            &SidecarMessage::ClipboardImage(image.clone()),
        )
        .await
        .unwrap();
        // Poll until the reader has processed it.
        for _ in 0..100 {
            if shared.clipboard_image.lock().await.is_some() {
                break;
            }
            tokio::task::yield_now().await;
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        assert_eq!(*shared.clipboard_image.lock().await, Some(image));

        write_message(
            &mut sidecar_stdout,
            &SidecarMessage::Clipboard("newer".to_string()),
        )
        .await
        .unwrap();
        drop(sidecar_stdout);
        let _ = reader.await;
        assert_eq!(&*shared.clipboard.lock().await, "newer");
        assert!(shared.clipboard_image.lock().await.is_none());
    }

    #[tokio::test]
    async fn reader_rejects_a_malformed_remote_image() {
        let (mut sidecar_stdout, host_read) = tokio::io::duplex(1024 * 1024);
        let (frame_tx, _frame_rx) = mpsc::channel(CHANNEL_DEPTH);
        let (cursor_tx, _cursor_rx) = mpsc::channel(CHANNEL_DEPTH);
        let (cert_tx, _cert_rx) = mpsc::channel(CHANNEL_DEPTH);
        let shared = test_shared();
        let cancel = CancellationToken::new();
        let reader = tokio::spawn(run_reader(
            host_read,
            frame_tx,
            cursor_tx,
            cert_tx,
            shared.clone(),
            cancel.clone(),
        ));
        // Bypass the constructor: an oversize claim with a tiny buffer, as a
        // hostile or buggy sidecar could send.
        let bogus = ClipboardImage {
            width: 100_000,
            height: 1,
            rgba: vec![0; 4],
        };
        write_message(&mut sidecar_stdout, &SidecarMessage::ClipboardImage(bogus))
            .await
            .unwrap();
        drop(sidecar_stdout);
        let _ = reader.await;
        assert!(shared.clipboard_image.lock().await.is_none());
    }

    #[tokio::test]
    async fn set_clipboard_image_forwards_a_valid_image_to_the_sidecar() {
        let (rdp, mut rx) = rdp_with_channel(false);
        let image = ClipboardImage::new(2, 1, vec![0; 8]).unwrap();
        rdp.set_clipboard_image(image.clone()).await.unwrap();
        assert_eq!(rx.recv().await, Some(HostMessage::SetClipboardImage(image)));
    }

    #[tokio::test]
    async fn set_clipboard_image_rejects_an_invalid_image_without_sending() {
        let (rdp, mut rx) = rdp_with_channel(false);
        let bogus = ClipboardImage {
            width: 3,
            height: 3,
            rgba: vec![0; 4],
        };
        assert!(matches!(
            rdp.set_clipboard_image(bogus).await,
            Err(SessionError::InvalidConfig(_))
        ));
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn view_only_never_pushes_a_local_image() {
        let (rdp, mut rx) = rdp_with_channel(true);
        let image = ClipboardImage::new(1, 1, vec![0; 4]).unwrap();
        rdp.set_clipboard_image(image).await.unwrap();
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn image_clipboard_is_unavailable_when_disconnected() {
        let r = SidecarRdp::new();
        assert!(r.get_clipboard_image().await.is_none());
        let image = ClipboardImage::new(1, 1, vec![0; 4]).unwrap();
        assert!(matches!(
            r.set_clipboard_image(image).await,
            Err(SessionError::NotRunning(_))
        ));
    }
}

#[cfg(test)]
#[path = "establish_tests.rs"]
mod establish_tests;

#[cfg(test)]
#[path = "unresponsive_tests.rs"]
mod unresponsive_tests;
