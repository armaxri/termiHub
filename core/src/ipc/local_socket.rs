//! Protocol-agnostic local-IPC transport: a Unix domain socket on unix and a
//! Windows named pipe on windows, behind one small bind/accept/connect API.
//!
//! The transport moves opaque byte streams — it imposes no framing — so any
//! protocol (NDJSON request/response, length-prefixed binary frames, …) can be
//! layered on top. Concrete socket/pipe types are erased behind [`BoxedReader`]
//! and [`BoxedWriter`] so consumers stay fully platform-independent.
//!
//! ```text
//!  bind(address) ─► LocalSocketListener ─► accept() ─► (BoxedReader, BoxedWriter)
//!  connect(address) ───────────────────────────────► (BoxedReader, BoxedWriter)
//! ```
//!
//! Semantics are deliberately **fail-fast one-shot** by default:
//! - [`connect`] tries once and returns the underlying error immediately (no
//!   retry) — suited to a "is a rendezvous instance already running?" probe.
//! - [`LocalSocketListener::bind`] only reclaims a socket path that is *stale*
//!   (present on disk but with nothing listening); if a live instance owns the
//!   endpoint, `bind` fails so the caller can treat that as "not the
//!   rendezvous". On windows this maps to `first_pipe_instance(true)`.
//!
//! Consumers that need a **retrying** connect or a **security-hardened**
//! listener (e.g. the agent session daemon) express that policy additively
//! rather than baking it into the fail-fast primitives:
//! - [`connect_with_retry`] wraps [`connect`] with a bounded retry loop.
//! - [`LocalSocketListener::bind_with_options`] takes a [`ListenerOptions`]
//!   selecting a [`ListenerSecurity`] policy (unix `0o700` / windows per-user
//!   DACL) and a [`StaleReclaim`] policy (conservative probe vs. unconditional
//!   removal). The plain [`LocalSocketListener::bind`] is exactly
//!   `bind_with_options` with the default (inherit permissions, probe-then-
//!   remove) options, so existing rendezvous callers are unchanged.

use std::io;
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncWrite};

/// Boxed reader half of a local-IPC connection (Unix socket or named pipe).
pub type BoxedReader = Box<dyn AsyncRead + Send + Unpin>;
/// Boxed writer half of a local-IPC connection (Unix socket or named pipe).
pub type BoxedWriter = Box<dyn AsyncWrite + Send + Unpin>;

/// Permission policy applied to a listener endpoint at bind time.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ListenerSecurity {
    /// Default OS permissions — no extra hardening. This is what the desktop
    /// spawn rendezvous uses.
    #[default]
    Inherit,
    /// Restrict the endpoint to the current user only. On unix the socket's
    /// parent directory and the socket file are set to `0o700`; on windows the
    /// pipe is created with a per-user DACL granting `GENERIC_ALL` to the
    /// current user's SID and `LocalSystem`. The named-pipe DACL is the direct
    /// security analog of the Unix socket's `0o700` permissions.
    CurrentUserOnly,
}

/// How [`LocalSocketListener::bind_with_options`] reclaims a pre-existing
/// endpoint path.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum StaleReclaim {
    /// Only remove a unix socket file if a connect probe shows nothing is
    /// listening; a live owner keeps its path and the subsequent `bind` fails
    /// with `AddrInUse` (the "not the rendezvous" signal). No-op on windows,
    /// where `first_pipe_instance(true)` already rejects a live owner.
    #[default]
    IfProbeDead,
    /// Unconditionally remove any pre-existing unix socket file before binding
    /// — the owner reclaims its own per-session path on restart. No-op on
    /// windows (a crashed owner's pipe vanishes with its process, so there is
    /// never a stale path to reclaim).
    Unconditional,
}

/// Options controlling how a [`LocalSocketListener`] binds its endpoint.
#[derive(Clone, Copy, Debug, Default)]
pub struct ListenerOptions {
    /// Permission hardening applied to the bound endpoint.
    pub security: ListenerSecurity,
    /// How a pre-existing endpoint path is reclaimed.
    pub stale_reclaim: StaleReclaim,
}

#[cfg(unix)]
pub(crate) use unix_impl::ensure_private_dir_as;
#[cfg(unix)]
pub use unix_impl::{connect, ensure_private_dir, LocalSocketListener};
#[cfg(windows)]
pub use windows_impl::{connect, current_user_sid_string, LocalSocketListener};

#[cfg(unix)]
use unix_impl::is_retryable;
#[cfg(windows)]
use windows_impl::is_retryable;

/// Connect to `address`, retrying while the endpoint is not yet available.
///
/// Repeatedly calls the fail-fast [`connect`] until it succeeds or `timeout`
/// elapses, sleeping `poll_interval` between tries whenever the connect fails
/// with a "not ready yet" error (the endpoint owner is still binding during
/// slow startup work). Once the deadline passes, the last underlying error is
/// returned. A *non*-retryable error (e.g. a permission failure) is returned
/// immediately, so a caller racing this against the owner process exiting still
/// fails fast on a real error.
///
/// The retry policy lives here in one place; only the per-platform "endpoint
/// not ready yet" error predicate differs and is supplied internally.
pub async fn connect_with_retry(
    address: &str,
    timeout: Duration,
    poll_interval: Duration,
) -> io::Result<(BoxedReader, BoxedWriter)> {
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        match connect(address).await {
            Ok(halves) => return Ok(halves),
            Err(e) if is_retryable(&e) && tokio::time::Instant::now() < deadline => {
                tokio::time::sleep(poll_interval).await;
            }
            Err(e) => return Err(e),
        }
    }
}

// ── Unix domain socket transport ────────────────────────────────────

#[cfg(unix)]
mod unix_impl {
    use super::{BoxedReader, BoxedWriter, ListenerOptions, ListenerSecurity, StaleReclaim};
    use std::io;
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
    use std::path::{Path, PathBuf};
    use tokio::net::{UnixListener, UnixStream};

    /// A listening Unix domain socket.
    pub struct LocalSocketListener {
        listener: UnixListener,
        path: PathBuf,
        /// Whether to verify each accepted peer is the same local user
        /// (AGT-022). Set when bound with [`ListenerSecurity::CurrentUserOnly`];
        /// the endpoint is already `0o700`, so this is a defence-in-depth check
        /// that a same-uid peer is on the other end of every accepted socket.
        verify_peer_uid: bool,
    }

    impl LocalSocketListener {
        /// Bind a listener at the socket path `address`, reclaiming a stale
        /// socket file if present.
        ///
        /// "Stale" means the file exists on disk but nothing is listening: a
        /// connect probe fails, so the file is safe to remove (a crashed
        /// instance left it behind). If a *live* instance owns the path, the
        /// probe succeeds, the file is left untouched, and the subsequent
        /// `bind` fails with `AddrInUse` — the caller's "not the rendezvous"
        /// signal.
        ///
        /// Equivalent to [`Self::bind_with_options`] with the default options
        /// (inherit permissions, probe-then-remove).
        pub async fn bind(address: &str) -> io::Result<Self> {
            Self::bind_with_options(address, ListenerOptions::default()).await
        }

        /// Bind a listener at the socket path `address`, applying the given
        /// [`ListenerOptions`] security and stale-reclaim policies.
        pub async fn bind_with_options(
            address: &str,
            options: ListenerOptions,
        ) -> io::Result<Self> {
            let path = PathBuf::from(address);

            // Security (pre-bind): ensure the socket's parent directory exists,
            // is restricted to the current user, and is genuinely owned by us
            // (not a squatted/symlinked directory), so the endpoint is only
            // reachable by — and bound inside a tree controlled by — its owner.
            if options.security == ListenerSecurity::CurrentUserOnly {
                if let Some(parent) = path.parent() {
                    ensure_private_dir(parent)?;
                }
            }

            // Reclaim any pre-existing socket file.
            match options.stale_reclaim {
                StaleReclaim::IfProbeDead => {
                    if path.exists() && UnixStream::connect(&path).await.is_err() {
                        let _ = std::fs::remove_file(&path);
                    }
                }
                StaleReclaim::Unconditional => {
                    let _ = std::fs::remove_file(&path);
                }
            }

            let listener = UnixListener::bind(&path)?;

            // Security (post-bind): restrict the socket file itself.
            if options.security == ListenerSecurity::CurrentUserOnly {
                std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700))?;
            }

            Ok(Self {
                listener,
                path,
                verify_peer_uid: options.security == ListenerSecurity::CurrentUserOnly,
            })
        }

        /// Accept the next client connection, returning erased read/write halves.
        ///
        /// On a [`ListenerSecurity::CurrentUserOnly`] endpoint the peer's uid is
        /// verified (AGT-022): a connection from a *different* local user is
        /// dropped and logged, and the loop keeps waiting for a legitimate
        /// same-user client — so a foreign-uid peer never surfaces as an error to
        /// the daemon's accept loop. The uid check fails **open**: if the peer
        /// credential cannot be read it is allowed, so a transient `getsockopt`
        /// failure can never reject a legitimate same-user reconnect (the `0o700`
        /// endpoint is the primary gate; this is defence-in-depth).
        pub async fn accept(&mut self) -> io::Result<(BoxedReader, BoxedWriter)> {
            loop {
                let (stream, _addr) = self.listener.accept().await?;
                if self.verify_peer_uid && !peer_is_current_user(&stream) {
                    // Foreign-user peer: drop it and keep listening.
                    drop(stream);
                    continue;
                }
                let (reader, writer) = stream.into_split();
                return Ok((Box::new(reader), Box::new(writer)));
            }
        }

        /// Remove the socket file. Call on listener shutdown when the endpoint
        /// owns a per-session path that should not outlive the process.
        pub fn cleanup(&self) {
            let _ = std::fs::remove_file(&self.path);
        }
    }

    /// The current process's effective user id — the owner of every directory
    /// and socket this process creates.
    fn current_uid() -> u32 {
        crate::ipc::runtime_dir::effective_uid()
    }

    /// Whether the peer connected on `stream` is the **same local user** as this
    /// process (AGT-022).
    ///
    /// Reads the peer's uid from the accepted socket and compares it against our
    /// effective *and* real uid — for a normal (non-setuid) daemon these are
    /// equal, so this is simply "same user", but accepting either avoids a false
    /// reject under an euid/ruid split. Only a *positively different* uid is
    /// rejected. If the credential cannot be read the connection is **allowed**
    /// (fail-open): the endpoint is already `0o700`-restricted, so this is a
    /// second layer, and a false reject would break a legitimate reconnect.
    fn peer_is_current_user(stream: &UnixStream) -> bool {
        use std::os::unix::io::AsRawFd;
        match peer_uid(stream.as_raw_fd()) {
            Ok(peer) => {
                // SAFETY: `geteuid`/`getuid` have no preconditions and never fail.
                let euid = unsafe { libc::geteuid() };
                let ruid = unsafe { libc::getuid() };
                if peer == euid || peer == ruid {
                    true
                } else {
                    // Daemon stderr is redirected to its per-session log file, so
                    // this rejection is captured there (tracing is an optional
                    // core feature, so this always-compiled module logs directly).
                    eprintln!(
                        "termihub: rejecting local-IPC peer uid {peer} on a \
                         current-user-only endpoint (our uid {euid}) — refusing a \
                         foreign-user connection (AGT-022)"
                    );
                    false
                }
            }
            Err(e) => {
                eprintln!(
                    "termihub: could not read local-IPC peer credential ({e}); \
                     allowing the connection (endpoint is already 0o700-restricted)"
                );
                true
            }
        }
    }

    /// Read the connecting peer's uid from an accepted Unix-domain-socket fd.
    ///
    /// Linux exposes it via `SO_PEERCRED`; macOS/BSD via `getpeereid`. Both
    /// report the peer's credentials as of `connect(2)`, which is what lets the
    /// accept side authenticate the connecting user.
    #[cfg(target_os = "linux")]
    pub(super) fn peer_uid(fd: std::os::unix::io::RawFd) -> io::Result<u32> {
        let mut cred = libc::ucred {
            pid: 0,
            uid: 0,
            gid: 0,
        };
        let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
        // SAFETY: `fd` is a valid connected socket for the lifetime of this call;
        // `cred`/`len` are correctly sized out-params for SO_PEERCRED.
        let rc = unsafe {
            libc::getsockopt(
                fd,
                libc::SOL_SOCKET,
                libc::SO_PEERCRED,
                &mut cred as *mut libc::ucred as *mut libc::c_void,
                &mut len,
            )
        };
        if rc != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(cred.uid)
    }

    /// Read the connecting peer's uid via `getpeereid` on macOS/BSD.
    #[cfg(not(target_os = "linux"))]
    pub(super) fn peer_uid(fd: std::os::unix::io::RawFd) -> io::Result<u32> {
        let mut uid: libc::uid_t = 0;
        let mut gid: libc::gid_t = 0;
        // SAFETY: `fd` is a valid connected socket for the lifetime of this call;
        // `uid`/`gid` are valid out-params for `getpeereid`.
        let rc = unsafe { libc::getpeereid(fd, &mut uid, &mut gid) };
        if rc != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(uid)
    }

    /// Build a "refusing to use directory" permission error (AGT-020).
    fn unsafe_dir_error(dir: &Path, reason: String) -> io::Error {
        io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!("refusing to use IPC directory {}: {reason}", dir.display()),
        )
    }

    /// Assert the per-user endpoint dir's *parent* is not an attacker-squattable
    /// directory (AGT-020).
    ///
    /// The parent may be a shared location (e.g. `/tmp` for the
    /// `/tmp/termihub-<uid>` fallback, see [`crate::ipc::runtime_dir`]). It is safe only
    /// if we own it, or it is a sticky-bit directory (the `/tmp` model, where a
    /// non-owner can neither rename nor delete our subdirectory). A plain
    /// directory owned by another local user is a swap/rename vector, so refuse
    /// it rather than trusting a leaf created inside it. Uses
    /// [`symlink_metadata`](std::fs::symlink_metadata) so a symlinked parent is
    /// rejected, not followed.
    fn assert_safe_parent(parent: &Path, uid: u32) -> io::Result<()> {
        let meta = match std::fs::symlink_metadata(parent) {
            Ok(m) => m,
            // Nothing we created (e.g. the filesystem root); leave it be.
            Err(_) => return Ok(()),
        };
        if !meta.file_type().is_dir() {
            return Err(unsafe_dir_error(
                parent,
                "parent path is not a directory (possible symlink attack)".to_string(),
            ));
        }
        let sticky = meta.mode() & 0o1000 != 0;
        if meta.uid() != uid && !sticky {
            return Err(unsafe_dir_error(
                parent,
                format!(
                    "shared parent is owned by uid {} and is not sticky — refusing a squattable parent",
                    meta.uid()
                ),
            ));
        }
        Ok(())
    }

    /// Ensure `dir` exists, is restricted to the current user (`0o700`), and is
    /// genuinely a private directory **we own** — failing closed on a
    /// pre-existing directory that another local user squatted or symlinked
    /// (AGT-020).
    ///
    /// Ownership and the not-a-symlink check are verified with
    /// [`symlink_metadata`](std::fs::symlink_metadata) *before* the directory is
    /// chmod'd, so a planted symlink is rejected rather than followed (which
    /// would otherwise chmod the attacker's target) and a foreign-owned
    /// directory is never trusted. The mode is only checked after we tighten it,
    /// so a freshly `create_dir_all`'d directory left group-readable by the
    /// umask is corrected rather than rejected. The shared parent is checked with
    /// `assert_safe_parent`.
    ///
    /// Shared so the same fail-closed hardening applies both here (listener bind)
    /// and to the agent's ssh-agent relay directory creation.
    pub fn ensure_private_dir(dir: &Path) -> io::Result<()> {
        ensure_private_dir_as(dir, current_uid())
    }

    /// [`ensure_private_dir`] for an explicit `uid` (the owner every checked
    /// directory must have). Production passes the effective uid; tests pass a
    /// different one to simulate a second local user without root (#7298).
    ///
    /// Missing directories are created `0o700` (no umask-dependent `0755`
    /// intermediates), and after tightening the leaf is re-checked with
    /// [`verify_private_dir`](crate::ipc::runtime_dir::verify_private_dir): owner
    /// `uid`, mode exactly `0o700`, not a symlink.
    pub(crate) fn ensure_private_dir_as(dir: &Path, uid: u32) -> io::Result<()> {
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)?;

        // Verify ownership + not-a-symlink BEFORE chmod (see doc comment).
        let meta = std::fs::symlink_metadata(dir)?;
        if !meta.file_type().is_dir() {
            return Err(unsafe_dir_error(
                dir,
                "path is not a directory (possible symlink attack)".to_string(),
            ));
        }
        if meta.uid() != uid {
            return Err(unsafe_dir_error(
                dir,
                format!(
                    "owned by uid {} not the current user (uid {uid})",
                    meta.uid()
                ),
            ));
        }
        if let Some(parent) = dir.parent() {
            assert_safe_parent(parent, uid)?;
        }

        // Now safe to tighten to 0o700: we own it and it is a real directory.
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
        crate::ipc::runtime_dir::verify_private_dir(dir, uid)
    }

    /// Connect once to a socket path, failing fast if nothing is listening.
    pub async fn connect(address: &str) -> io::Result<(BoxedReader, BoxedWriter)> {
        let (reader, writer) = UnixStream::connect(address).await?.into_split();
        Ok((Box::new(reader), Box::new(writer)))
    }

    /// Whether a failed [`connect`] means "endpoint not ready yet" (worth a
    /// retry) rather than a fatal error.
    pub(super) fn is_retryable(e: &io::Error) -> bool {
        matches!(
            e.kind(),
            io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
        )
    }
}

// ── Windows named-pipe transport ────────────────────────────────────

#[cfg(windows)]
mod windows_impl {
    use super::{BoxedReader, BoxedWriter, ListenerOptions, ListenerSecurity};
    use std::ffi::c_void;
    use std::io;
    use std::os::windows::io::{AsRawHandle, RawHandle};

    use termihub_win_security::ProtectedDacl;
    use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeServer, ServerOptions};

    use windows_sys::Win32::Foundation::{
        ERROR_ACCESS_DENIED, ERROR_FILE_NOT_FOUND, ERROR_PIPE_BUSY,
    };

    /// A listening Windows named pipe.
    ///
    /// Named pipes serve one client per server instance, so the listener keeps
    /// the next (not-yet-connected) instance ready and stages a fresh one each
    /// time a client is accepted. When a [`ListenerSecurity::CurrentUserOnly`]
    /// policy is used, every instance is created with the same per-user DACL.
    pub struct LocalSocketListener {
        name: String,
        /// The per-user security descriptor applied to each pipe instance, or
        /// `None` for the default (inherit) permission policy.
        security: Option<ProtectedDacl>,
        /// The next pipe instance, waiting for a client to connect.
        next: Option<NamedPipeServer>,
        /// Whether to verify each accepted peer is the same local user
        /// (AGT-022). Set when bound with [`ListenerSecurity::CurrentUserOnly`];
        /// the pipe already carries a per-user DACL, so this is a defence-in-depth
        /// check that a same-SID peer is on the other end of every accepted pipe,
        /// mirroring the unix `verify_peer_uid`.
        verify_peer_sid: bool,
    }

    impl LocalSocketListener {
        /// Bind the first pipe instance at pipe name `address`.
        ///
        /// `first_pipe_instance(true)` fails if another instance already owns
        /// the pipe — the caller's "not the rendezvous" signal, the exact
        /// analog of the unix `AddrInUse` case (its native `ERROR_ACCESS_DENIED`
        /// is remapped to `AddrInUse` by [`as_addr_in_use`]).
        ///
        /// Equivalent to [`Self::bind_with_options`] with the default options
        /// (inherit permissions).
        pub async fn bind(address: &str) -> io::Result<Self> {
            Self::bind_with_options(address, ListenerOptions::default()).await
        }

        /// Bind the first pipe instance at pipe name `address`, applying the
        /// given [`ListenerOptions`] security policy.
        ///
        /// `stale_reclaim` has no analog on windows: `first_pipe_instance(true)`
        /// already rejects a live owner, and a crashed owner's pipe vanishes
        /// with its process, so there is never a stale path to reclaim.
        pub async fn bind_with_options(
            address: &str,
            options: ListenerOptions,
        ) -> io::Result<Self> {
            let security = match options.security {
                ListenerSecurity::CurrentUserOnly => {
                    Some(ProtectedDacl::current_user_and_system()?)
                }
                ListenerSecurity::Inherit => None,
            };
            let next = create_instance(address, security.as_ref(), true).map_err(as_addr_in_use)?;
            Ok(Self {
                name: address.to_string(),
                security,
                next: Some(next),
                verify_peer_sid: options.security == ListenerSecurity::CurrentUserOnly,
            })
        }

        /// Accept the next client connection, returning erased read/write halves.
        ///
        /// On a [`ListenerSecurity::CurrentUserOnly`] endpoint the connected
        /// peer's SID is verified (AGT-022): a connection from a *different*
        /// local user is dropped and logged, and the loop keeps waiting for a
        /// legitimate same-user client — so a foreign-SID peer never surfaces as
        /// an error to the daemon's accept loop. The SID check fails **open**: if
        /// the peer identity cannot be read the connection is allowed, so a
        /// transient lookup failure can never reject a legitimate same-user
        /// reconnect (the per-user DACL is the primary gate; this is
        /// defence-in-depth, mirroring the unix peer-uid check).
        pub async fn accept(&mut self) -> io::Result<(BoxedReader, BoxedWriter)> {
            loop {
                // The listener normally always holds a pending instance, but if
                // staging a fresh one failed on a previous accept (the `?` below
                // after `take()`), re-stage it here instead of panicking. The
                // instance stays in `self.next` while awaiting `connect()`, so a
                // cancelled accept future does not lose it.
                let server = match &mut self.next {
                    Some(server) => server,
                    slot @ None => {
                        slot.insert(create_instance(&self.name, self.security.as_ref(), false)?)
                    }
                };
                server.connect().await?;

                // Hand off the connected instance and stage a fresh one for the
                // next client before serving this one, so no client races into a
                // missing pipe.
                let Some(connected) = self.next.take() else {
                    return Err(io::Error::other(
                        "named-pipe listener lost its pending instance",
                    ));
                };
                self.next = Some(create_instance(&self.name, self.security.as_ref(), false)?);

                if self.verify_peer_sid && !peer_is_current_user(connected.as_raw_handle()) {
                    // Foreign-user peer: dropping the connected instance
                    // disconnects it; loop back to the freshly staged instance
                    // and keep listening (never error the accept loop).
                    drop(connected);
                    continue;
                }

                let (reader, writer) = tokio::io::split(connected);
                return Ok((Box::new(reader), Box::new(writer)));
            }
        }

        /// No-op on windows: the pipe disappears when its instances are dropped.
        pub fn cleanup(&self) {}
    }

    /// Translate a lost first-instance bind race into [`io::ErrorKind::AddrInUse`].
    ///
    /// `first_pipe_instance(true)` fails with `ERROR_ACCESS_DENIED` (5) when
    /// another instance already owns the pipe name — that is `CreateNamedPipe`'s
    /// documented signal for "the rendezvous is already taken". Unix reports the
    /// same lost race as `AddrInUse`, and singleton binders (e.g. the registry
    /// daemon in `run_registry_daemon_at`) match on `AddrInUse` to treat losing
    /// the race as a graceful exit. Without this remap the Windows loser surfaces
    /// a raw `PermissionDenied`, the `AddrInUse` arm never matches, and the
    /// process exits with a hard error instead of quietly deferring to the winner.
    fn as_addr_in_use(e: io::Error) -> io::Error {
        if e.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32) {
            io::Error::new(io::ErrorKind::AddrInUse, e)
        } else {
            e
        }
    }

    /// Whether the peer connected on a named-pipe server `pipe_handle` is the
    /// **same local user** as this process (AGT-022 — the windows analog of the
    /// unix `peer_is_current_user`).
    ///
    /// Resolves the connected client's SID (client PID → process token →
    /// `TokenUser`) and compares it against our own SID. Only a *positively
    /// different* SID is rejected. If either SID cannot be read the connection is
    /// **allowed** (fail-open): the pipe's per-user DACL is the primary gate, so
    /// this is a second layer, and a false reject would break a legitimate
    /// same-user reconnect.
    fn peer_is_current_user(pipe_handle: RawHandle) -> bool {
        match termihub_win_security::peer_sid_string(pipe_handle) {
            Ok(peer_sid) => match termihub_win_security::current_user_sid_string() {
                Ok(our_sid) if peer_sid == our_sid => true,
                Ok(our_sid) => {
                    // Daemon stderr is redirected to its per-session log file, so
                    // this rejection is captured there (tracing is an optional
                    // core feature, so this always-compiled module logs directly).
                    eprintln!(
                        "termihub: rejecting local-IPC peer SID {peer_sid} on a \
                         current-user-only named pipe (our SID {our_sid}) — refusing \
                         a foreign-user connection (AGT-022)"
                    );
                    false
                }
                Err(e) => {
                    eprintln!(
                        "termihub: could not read our own SID ({e}); allowing the \
                         local-IPC connection (the pipe's per-user DACL already \
                         restricts access)"
                    );
                    true
                }
            },
            Err(e) => {
                eprintln!(
                    "termihub: could not read local-IPC peer SID ({e}); allowing \
                     the connection (the pipe's per-user DACL already restricts \
                     access)"
                );
                true
            }
        }
    }

    /// Create a named-pipe server instance, optionally with a per-user security
    /// descriptor.
    fn create_instance(
        name: &str,
        security: Option<&ProtectedDacl>,
        first: bool,
    ) -> io::Result<NamedPipeServer> {
        match security {
            Some(security) => {
                // SAFETY: `security` outlives this call (owned by the
                // `LocalSocketListener`), and `security_attributes` points at a
                // valid `SECURITY_ATTRIBUTES` whose descriptor is owned and freed
                // by `security`.
                unsafe {
                    ServerOptions::new()
                        .first_pipe_instance(first)
                        .create_with_security_attributes_raw(
                            name,
                            security.security_attributes() as *mut c_void,
                        )
                }
            }
            None => ServerOptions::new().first_pipe_instance(first).create(name),
        }
    }

    /// Connect once to a pipe name, failing fast if it is not present.
    pub async fn connect(address: &str) -> io::Result<(BoxedReader, BoxedWriter)> {
        let client = ClientOptions::new().open(address)?;
        let (reader, writer) = tokio::io::split(client);
        Ok((Box::new(reader), Box::new(writer)))
    }

    /// The current process user's SID in string form (e.g. `S-1-5-21-…`).
    ///
    /// Exposed so a caller naming a machine-global resource (a `\\.\pipe\` name)
    /// can scope it by the real user identity instead of a spoofable env var
    /// (AGT-020). The pipe's per-user DACL still enforces access; this only makes
    /// the *name* itself collision-free across users.
    pub fn current_user_sid_string() -> io::Result<String> {
        termihub_win_security::current_user_sid_string()
    }

    /// Whether a failed [`connect`] means "endpoint not ready yet" (worth a
    /// retry) rather than a fatal error: the pipe is not yet created
    /// (`ERROR_FILE_NOT_FOUND`) or every instance is momentarily busy
    /// (`ERROR_PIPE_BUSY`).
    pub(super) fn is_retryable(e: &io::Error) -> bool {
        matches!(
            e.raw_os_error(),
            Some(code)
                if code == ERROR_FILE_NOT_FOUND as i32 || code == ERROR_PIPE_BUSY as i32
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// Monotonic per-process counter for building unique endpoint addresses.
    static COUNTER: AtomicU32 = AtomicU32::new(0);

    /// Build a unique per-process endpoint address so concurrent tests don't
    /// collide on the same socket path / pipe name.
    fn unique_address(tag: &str) -> String {
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();
        #[cfg(unix)]
        {
            std::env::temp_dir()
                .join(format!("termihub-core-ipc-{tag}-{pid}-{n}.sock"))
                .to_string_lossy()
                .into_owned()
        }
        #[cfg(windows)]
        {
            format!(r"\\.\pipe\termihub-core-ipc-{tag}-{pid}-{n}")
        }
    }

    /// Round-trip opaque bytes through the platform transport: bind, accept on a
    /// server task, connect from the client, echo the bytes back.
    #[tokio::test]
    async fn bind_accept_connect_round_trip() {
        let address = unique_address("rt");
        let mut listener = LocalSocketListener::bind(&address).await.expect("bind");

        let server = tokio::spawn(async move {
            let (mut reader, mut writer) = listener.accept().await.expect("accept");
            let mut buf = [0u8; 5];
            reader.read_exact(&mut buf).await.expect("server read");
            writer.write_all(&buf).await.expect("server echo");
            writer.flush().await.expect("server flush");
        });

        let (mut reader, mut writer) = connect(&address).await.expect("connect");
        writer.write_all(b"hello").await.expect("client write");
        writer.flush().await.expect("client flush");
        let mut got = [0u8; 5];
        reader.read_exact(&mut got).await.expect("client read");
        assert_eq!(&got, b"hello");

        server.await.expect("server task");
    }

    /// A second connection to the same listener must also succeed (verifies the
    /// listener stages a fresh instance after each accept on windows).
    #[tokio::test]
    async fn listener_accepts_sequential_connections() {
        let address = unique_address("seq");
        let mut listener = LocalSocketListener::bind(&address).await.expect("bind");

        let server = tokio::spawn(async move {
            for _ in 0..2 {
                let (mut reader, mut writer) = listener.accept().await.expect("accept");
                let mut b = [0u8; 1];
                reader.read_exact(&mut b).await.expect("server read");
                writer.write_all(&b).await.expect("server echo");
                writer.flush().await.expect("server flush");
            }
        });

        for i in 0..2u8 {
            let (mut reader, mut writer) = connect(&address).await.expect("connect");
            writer.write_all(&[i]).await.expect("client write");
            writer.flush().await.expect("client flush");
            let mut got = [0u8; 1];
            reader.read_exact(&mut got).await.expect("client read");
            assert_eq!(got[0], i);
            drop(reader);
            drop(writer);
        }

        server.await.expect("server task");
    }

    /// `connect` fails fast (does not hang/retry) when no listener is present.
    #[tokio::test]
    async fn connect_fails_fast_when_absent() {
        let address = unique_address("absent");
        let result = connect(&address).await;
        assert!(result.is_err(), "connect to a dead endpoint must error");
    }

    /// [`connect_with_retry`] waits for an endpoint that only appears after a
    /// delay, then connects successfully.
    #[tokio::test]
    async fn connect_with_retry_waits_for_a_late_listener() {
        let address = unique_address("retry-late");

        let listener_address = address.clone();
        let server = tokio::spawn(async move {
            // Bind only after a delay so the first connect attempts fail with a
            // retryable "endpoint not ready yet" error.
            tokio::time::sleep(Duration::from_millis(150)).await;
            let mut listener = LocalSocketListener::bind(&listener_address)
                .await
                .expect("bind");
            let (mut reader, mut writer) = listener.accept().await.expect("accept");
            let mut buf = [0u8; 2];
            reader.read_exact(&mut buf).await.expect("server read");
            writer.write_all(&buf).await.expect("server echo");
            writer.flush().await.expect("server flush");
        });

        let (mut reader, mut writer) =
            connect_with_retry(&address, Duration::from_secs(5), Duration::from_millis(20))
                .await
                .expect("retry connect should succeed once the listener appears");
        writer.write_all(b"hi").await.expect("client write");
        writer.flush().await.expect("client flush");
        let mut got = [0u8; 2];
        reader.read_exact(&mut got).await.expect("client read");
        assert_eq!(&got, b"hi");

        server.await.expect("server task");
    }

    /// [`connect_with_retry`] gives up once the timeout elapses when the
    /// endpoint never appears, honoring the timeout window.
    #[tokio::test]
    async fn connect_with_retry_times_out_when_endpoint_never_appears() {
        let address = unique_address("retry-timeout");
        let start = tokio::time::Instant::now();
        let result = connect_with_retry(
            &address,
            Duration::from_millis(200),
            Duration::from_millis(20),
        )
        .await;
        assert!(
            result.is_err(),
            "retry connect must fail when no listener ever appears"
        );
        assert!(
            start.elapsed() >= Duration::from_millis(200),
            "retry connect should honor the timeout window before giving up"
        );
    }

    /// A stale unix socket file (present on disk, nothing listening) is removed
    /// so `bind` succeeds — the crashed-instance recovery path.
    #[cfg(unix)]
    #[tokio::test]
    async fn bind_reclaims_stale_unix_socket() {
        let address = unique_address("stale");

        // Bind then drop a listener: tokio does not unlink the socket file on
        // drop, so the path is left behind with nothing listening (stale).
        let first = tokio::net::UnixListener::bind(&address).expect("first bind");
        drop(first);
        assert!(
            std::path::Path::new(&address).exists(),
            "stale socket file should remain on disk"
        );

        // A fresh bind must reclaim the stale path and be usable.
        let mut listener = LocalSocketListener::bind(&address)
            .await
            .expect("bind reclaims stale socket");
        let server = tokio::spawn(async move {
            let (mut reader, mut writer) = listener.accept().await.expect("accept");
            let mut b = [0u8; 2];
            reader.read_exact(&mut b).await.expect("server read");
            writer.write_all(&b).await.expect("server echo");
            writer.flush().await.expect("server flush");
        });
        let (mut reader, mut writer) = connect(&address).await.expect("connect");
        writer.write_all(b"ok").await.expect("write");
        writer.flush().await.expect("flush");
        let mut got = [0u8; 2];
        reader.read_exact(&mut got).await.expect("read");
        assert_eq!(&got, b"ok");
        server.await.expect("server task");
    }

    /// Binding an endpoint a live instance already owns fails (the "not the
    /// rendezvous" signal), rather than stealing it.
    #[cfg(unix)]
    #[tokio::test]
    async fn bind_rejects_live_endpoint() {
        let address = unique_address("live");
        let _held = LocalSocketListener::bind(&address)
            .await
            .expect("first bind");
        let second = LocalSocketListener::bind(&address).await;
        assert!(
            second.is_err(),
            "binding an endpoint owned by a live listener must fail"
        );
    }

    /// The [`ListenerSecurity::CurrentUserOnly`] policy creates the socket's
    /// parent directory and the socket file with `0o700` permissions (the unix
    /// analog of the windows per-user DACL).
    #[cfg(unix)]
    #[tokio::test]
    async fn current_user_only_binds_0700_dir_and_socket() {
        use std::os::unix::fs::PermissionsExt;

        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("termihub-core-ipc-perm-{}-{n}", std::process::id()));
        // Ensure a clean slate so the policy is what creates the directory.
        let _ = std::fs::remove_dir_all(&dir);
        let address = dir.join("perm.sock").to_string_lossy().into_owned();

        let listener = LocalSocketListener::bind_with_options(
            &address,
            ListenerOptions {
                security: ListenerSecurity::CurrentUserOnly,
                stale_reclaim: StaleReclaim::Unconditional,
            },
        )
        .await
        .expect("bind with current-user policy");

        let dir_mode = std::fs::metadata(&dir)
            .expect("dir metadata")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(
            dir_mode, 0o700,
            "socket dir must be 0o700, got {dir_mode:o}"
        );

        let file_mode = std::fs::metadata(&address)
            .expect("socket metadata")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(
            file_mode, 0o700,
            "socket file must be 0o700, got {file_mode:o}"
        );

        listener.cleanup();
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// AGT-020: a `CurrentUserOnly` bind must refuse to bind inside a directory
    /// reached through a symlink (an attacker could plant it to redirect the
    /// endpoint into a directory they control), rather than following it.
    #[cfg(unix)]
    #[tokio::test]
    async fn current_user_only_rejects_symlinked_dir() {
        use std::os::unix::fs::symlink;

        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let base = std::env::temp_dir().join(format!(
            "termihub-core-ipc-symlink-{}-{n}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&base);
        let real = base.join("real");
        let link = base.join("link");
        std::fs::create_dir_all(&real).expect("create real dir");
        symlink(&real, &link).expect("create symlink to real dir");

        // The socket's parent directory is the symlink → the ownership check must
        // reject it before binding.
        let address = link.join("s.sock").to_string_lossy().into_owned();
        let result = LocalSocketListener::bind_with_options(
            &address,
            ListenerOptions {
                security: ListenerSecurity::CurrentUserOnly,
                stale_reclaim: StaleReclaim::Unconditional,
            },
        )
        .await;
        assert!(
            result.is_err(),
            "bind must refuse a symlinked endpoint directory (AGT-020)"
        );

        let _ = std::fs::remove_dir_all(&base);
    }

    /// AGT-020: `ensure_private_dir` creates a fresh directory as `0o700` and
    /// accepts it (a directory we own with private perms is the normal path).
    #[cfg(unix)]
    #[test]
    fn ensure_private_dir_creates_and_accepts_owned_dir() {
        use std::os::unix::fs::PermissionsExt;

        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("termihub-core-ipc-priv-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);

        ensure_private_dir(&dir).expect("owned fresh dir must be accepted");

        let mode = std::fs::metadata(&dir)
            .expect("dir metadata")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o700, "dir must be tightened to 0o700, got {mode:o}");

        // Idempotent: a second call on the now-existing owned dir still succeeds.
        ensure_private_dir(&dir).expect("second call on owned dir must succeed");

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// AGT-022: a `CurrentUserOnly` listener must still accept a connection from
    /// the **same** local user (the normal, and only, legitimate case: the
    /// desktop/agent and its session daemon all run as one user). The peer-uid
    /// check must never reject or hang a same-user connect — that would break
    /// every legitimate session reconnect. Regression guard for the check not
    /// mis-firing on the same user.
    #[cfg(unix)]
    #[tokio::test]
    async fn current_user_only_accepts_same_user_connection() {
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "termihub-core-ipc-peer-ok-{}-{n}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let address = dir.join("s.sock").to_string_lossy().into_owned();

        let mut listener = LocalSocketListener::bind_with_options(
            &address,
            ListenerOptions {
                security: ListenerSecurity::CurrentUserOnly,
                stale_reclaim: StaleReclaim::Unconditional,
            },
        )
        .await
        .expect("bind current-user-only listener");

        let server = tokio::spawn(async move {
            // If a same-user peer were wrongly rejected, this accept would hang
            // and the test would time out — exactly the reconnect-breaking
            // failure the check must avoid.
            let (mut reader, mut writer) = listener.accept().await.expect("accept same-user");
            let mut b = [0u8; 2];
            reader.read_exact(&mut b).await.expect("server read");
            writer.write_all(&b).await.expect("server echo");
            writer.flush().await.expect("server flush");
        });

        let (mut reader, mut writer) = connect(&address).await.expect("same-user connect");
        writer.write_all(b"ok").await.expect("client write");
        writer.flush().await.expect("client flush");
        let mut got = [0u8; 2];
        reader.read_exact(&mut got).await.expect("client read");
        assert_eq!(&got, b"ok", "same-user round-trip must succeed");

        server.await.expect("server task");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// AGT-022 (windows): a `CurrentUserOnly` named-pipe listener must still
    /// accept a connection from the **same** local user — the normal, and only,
    /// legitimate case (the desktop/agent and its session daemon all run as one
    /// user). The peer-SID check must never reject or hang a same-user connect:
    /// that would break every legitimate session reconnect. Regression guard for
    /// the check not mis-firing on the same user, exercising the real
    /// client-PID → process-token → `TokenUser` SID lookup path.
    #[cfg(windows)]
    #[tokio::test]
    async fn current_user_only_accepts_same_user_connection() {
        let address = unique_address("peer-ok");

        let mut listener = LocalSocketListener::bind_with_options(
            &address,
            ListenerOptions {
                security: ListenerSecurity::CurrentUserOnly,
                stale_reclaim: StaleReclaim::Unconditional,
            },
        )
        .await
        .expect("bind current-user-only listener");

        let server = tokio::spawn(async move {
            // If a same-user peer were wrongly rejected, this accept would hang
            // and the test would time out — exactly the reconnect-breaking
            // failure the SID check must avoid.
            let (mut reader, mut writer) = listener.accept().await.expect("accept same-user");
            let mut b = [0u8; 2];
            reader.read_exact(&mut b).await.expect("server read");
            writer.write_all(&b).await.expect("server echo");
            writer.flush().await.expect("server flush");
        });

        let (mut reader, mut writer) =
            connect_with_retry(&address, Duration::from_secs(5), Duration::from_millis(20))
                .await
                .expect("same-user connect");
        writer.write_all(b"ok").await.expect("client write");
        writer.flush().await.expect("client flush");
        let mut got = [0u8; 2];
        reader.read_exact(&mut got).await.expect("client read");
        assert_eq!(&got, b"ok", "same-user round-trip must succeed");

        server.await.expect("server task");
    }

    /// #4322 (windows): every instance of a `CurrentUserOnly` pipe — the first
    /// and each one the listener re-stages after an accept — carries the shared
    /// helper's protected DACL granting the current user and `LocalSystem` only.
    /// Read through the connected client handle, so it checks the descriptor the
    /// kernel actually stored, not the one the listener meant to pass.
    #[cfg(windows)]
    #[tokio::test]
    async fn current_user_only_pipe_instances_carry_the_protected_dacl() {
        use std::os::windows::io::AsRawHandle;
        use termihub_win_security::{current_user_sid_string, dacl_of_handle, LOCAL_SYSTEM_SID};
        use tokio::net::windows::named_pipe::ClientOptions;

        let address = unique_address("dacl");
        let mut listener = LocalSocketListener::bind_with_options(
            &address,
            ListenerOptions {
                security: ListenerSecurity::CurrentUserOnly,
                stale_reclaim: StaleReclaim::Unconditional,
            },
        )
        .await
        .expect("bind current-user-only listener");
        let server = tokio::spawn(async move {
            let mut held = Vec::new();
            for _ in 0..2 {
                held.push(listener.accept().await.expect("accept"));
            }
            held
        });

        let user = current_user_sid_string().expect("current user SID");
        // Each client stays connected so the next connect reaches a fresh
        // instance.
        let mut clients = Vec::new();
        for instance in ["first", "re-staged"] {
            let client = loop {
                match ClientOptions::new().open(&address) {
                    Ok(client) => break client,
                    Err(e) if super::is_retryable(&e) => {
                        tokio::time::sleep(Duration::from_millis(20)).await;
                    }
                    Err(e) => panic!("connect to the {instance} instance: {e}"),
                }
            };
            let summary = dacl_of_handle(client.as_raw_handle()).expect("read pipe DACL");
            assert!(
                summary.grants_full_control_to_exactly(&[&user, LOCAL_SYSTEM_SID]),
                "{instance} instance DACL: {summary:?}"
            );
            clients.push(client);
        }
        server.await.expect("server task");
        drop(clients);
    }

    /// AGT-022: the peer-credential helper reads the uid of the process on the
    /// other end of a Unix socket. On a same-process socket pair that uid is our
    /// own — this exercises the real `SO_PEERCRED`/`getpeereid` syscall path so a
    /// platform quirk in reading the credential is caught, without needing a
    /// second uid (which CI cannot provide to test a foreign-uid rejection).
    #[cfg(unix)]
    #[test]
    fn peer_uid_of_socket_pair_is_current_user() {
        use std::os::unix::io::AsRawFd;

        let (a, _b) = std::os::unix::net::UnixStream::pair().expect("socketpair");
        let peer = super::unix_impl::peer_uid(a.as_raw_fd()).expect("read peer uid");
        // SAFETY: `getuid`/`geteuid` never fail.
        let ours_real = unsafe { libc::getuid() };
        let ours_effective = unsafe { libc::geteuid() };
        assert!(
            peer == ours_real || peer == ours_effective,
            "peer uid {peer} must match our uid (real {ours_real}, effective {ours_effective})"
        );
    }
}
