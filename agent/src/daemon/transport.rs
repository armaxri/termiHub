//! Transport abstraction for the session daemon.
//!
//! The persistent-session daemon and its agent-side client exchange
//! length-prefixed frames (see [`super::protocol`]) over a local IPC channel.
//! The cross-platform bind/accept/connect plumbing is delegated to the shared
//! [`termihub_core::ipc`] transport, so the same daemon logic runs over a
//! **Unix domain socket** on unix and a **Windows named pipe** on windows.
//!
//! Both transports are restricted to the current user via the core
//! [`ListenerSecurity::CurrentUserOnly`] policy: on unix a `0o700` socket
//! directory and socket file, on windows a per-pipe DACL that grants access
//! only to the current user's SID and `LocalSystem`. The daemon reclaims its
//! own per-session path on restart via [`StaleReclaim::Unconditional`], and the
//! client [`connect`] retries briefly while the daemon binds its endpoint
//! during slow cold-start.
//!
//! ```text
//!  bind() ──► DaemonListener ──► accept() ──► (BoxedReader, BoxedWriter)
//!  connect(endpoint) ─────────────────────► (BoxedReader, BoxedWriter)
//! ```
//!
//! The concrete socket/pipe types are erased behind [`BoxedReader`] and
//! [`BoxedWriter`] so the daemon event loop in [`super::process`] is fully
//! platform-independent. This module keeps only the daemon's **session-policy**
//! path helpers ([`session_endpoint`], [`endpoint_alive`], [`remove_session_files`]);
//! the transport primitives live in [`termihub_core::ipc`].

use std::io;
use std::time::Duration;

/// Env var overriding the host-wide registry endpoint.
///
/// The registry endpoint is otherwise a fixed per-user path, which is exactly
/// what makes it a rendezvous — workers find it without being told. That also
/// means every agent of one user on one machine shares it, so tests (and
/// side-by-side development checkouts) need a way to opt into an isolated one
/// rather than fighting over the live socket. Mirrors the session daemon's
/// existing `TERMIHUB_SOCKET_PATH`. A worker that sets it also passes it to any
/// registry it spawns, via the inherited environment.
pub const REGISTRY_ENDPOINT_ENV: &str = "TERMIHUB_REGISTRY_ENDPOINT";

use termihub_core::ipc::{
    self, ListenerOptions, ListenerSecurity, LocalSocketListener, StaleReclaim,
};

/// Boxed reader/writer halves, re-exported from the shared core transport.
pub use termihub_core::ipc::{BoxedReader, BoxedWriter};

// `connect` is the client side of the transport, exercised by the round-trip
// tests below; the production agent client and Windows launcher are wired onto
// it in #767, so it reads as dead code in the plain binary build until then.

/// How long [`connect`] waits for the daemon endpoint to appear before failing.
///
/// Generous on purpose: a freshly spawned daemon only binds its endpoint after
/// cold-starting a detached process and spawning its PTY/shell, which can take
/// several seconds on a loaded CI runner (Windows ConPTY especially). The
/// launcher races this connect against the daemon process exiting (see
/// `session::manager`), so a daemon that dies before binding fails fast — this
/// long window only applies while the daemon is still alive but slow to bind.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
/// How long [`connect_for_recovery`] waits for an **already-running** daemon
/// endpoint to accept before giving up on it.
///
/// Short on purpose, and the mirror image of [`CONNECT_TIMEOUT`]'s reasoning.
/// Recovery targets a daemon that a *previous* agent process bound long ago, so
/// a live daemon is already in its accept loop and connects instantly — there is
/// no slow-bind window to wait out. The spawn path can afford the long window
/// because it races the connect against the daemon process exiting (see
/// `session::manager`); recovery has no such process to race, so the retry loop
/// is its only bound. Retrying `ConnectionRefused` for the full 30s against a
/// dead daemon whose socket file merely lingers is exactly what stalled a fresh
/// agent's startup — and therefore the desktop's `initialize` handshake — after a
/// reconnect (#2476). This only needs to cover scheduling jitter for a live
/// daemon; a dead-but-lingering socket fast-fails within it.
const RECOVERY_CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
/// How often [`connect`] retries while the endpoint is not yet available.
const CONNECT_POLL_INTERVAL: Duration = Duration::from_millis(50);

/// A listening daemon endpoint, restricted to the current user, bound through
/// the shared [`termihub_core::ipc`] transport.
pub struct DaemonListener {
    inner: LocalSocketListener,
}

impl DaemonListener {
    /// Bind a listener at `endpoint`, creating a current-user-only endpoint
    /// (`0o700` socket dir + file on unix, per-user DACL on windows) and
    /// unconditionally reclaiming any stale endpoint left by a previous daemon.
    /// The endpoint appearing signals readiness to connecting clients.
    ///
    /// This is the **per-session** daemon policy: the endpoint path embeds a
    /// unique session id, so exactly one daemon can ever want it and reclaiming
    /// it unconditionally is safe. Roles whose endpoint is a *singleton*
    /// rendezvous that several processes may race for must use
    /// [`bind_singleton`](Self::bind_singleton) instead.
    pub async fn bind(endpoint: &str) -> io::Result<Self> {
        Self::bind_with_reclaim(endpoint, StaleReclaim::Unconditional).await
    }

    /// Bind a listener at a **singleton** `endpoint` — one that any number of
    /// processes may race to own (the host-wide registry daemon, ADR-11).
    ///
    /// Identical to [`bind`](Self::bind) but for the stale-reclaim policy:
    /// [`StaleReclaim::IfProbeDead`] only clears the path when a connect probe
    /// shows nothing is listening, so a **live** owner keeps it and this bind
    /// fails with [`io::ErrorKind::AddrInUse`]. That is what makes a spawn race
    /// safe: the loser sees `AddrInUse`, exits, and connects to the winner
    /// instead of silently stealing the endpoint out from under it. On windows
    /// `first_pipe_instance(true)` already rejects a live owner.
    pub async fn bind_singleton(endpoint: &str) -> io::Result<Self> {
        Self::bind_with_reclaim(endpoint, StaleReclaim::IfProbeDead).await
    }

    async fn bind_with_reclaim(endpoint: &str, stale_reclaim: StaleReclaim) -> io::Result<Self> {
        let inner = LocalSocketListener::bind_with_options(
            endpoint,
            ListenerOptions {
                security: ListenerSecurity::CurrentUserOnly,
                stale_reclaim,
            },
        )
        .await?;
        Ok(Self { inner })
    }

    /// Accept the next agent connection, returning erased read/write halves.
    pub async fn accept(&mut self) -> io::Result<(BoxedReader, BoxedWriter)> {
        self.inner.accept().await
    }

    /// Remove the endpoint. Call on daemon shutdown.
    pub fn cleanup(&self) {
        self.inner.cleanup();
    }
}

/// Connect to a daemon endpoint, retrying briefly while the endpoint is not yet
/// present (the daemon binds it during slow startup work).
pub async fn connect(endpoint: &str) -> io::Result<(BoxedReader, BoxedWriter)> {
    ipc::connect_with_retry(endpoint, CONNECT_TIMEOUT, CONNECT_POLL_INTERVAL).await
}

/// Connect to an **already-running** daemon during session recovery, failing
/// fast on a dead daemon whose socket file merely lingers.
///
/// Same as [`connect`] but bounded by the short [`RECOVERY_CONNECT_TIMEOUT`]
/// instead of [`CONNECT_TIMEOUT`]. Use this on the recovery path, where a live
/// daemon is already accepting and a dead-but-lingering socket must not stall the
/// fresh agent's startup for 30s (#2476). See [`RECOVERY_CONNECT_TIMEOUT`].
pub async fn connect_for_recovery(endpoint: &str) -> io::Result<(BoxedReader, BoxedWriter)> {
    ipc::connect_with_retry(endpoint, RECOVERY_CONNECT_TIMEOUT, CONNECT_POLL_INTERVAL).await
}

#[cfg(unix)]
pub use unix_impl::{
    agent_forward_endpoint, endpoint_alive, ensure_agent_forward_dir, ki_prompt_endpoint,
    registry_endpoint, remove_session_files, session_endpoint, socket_dir,
};
// allow(unused_imports): `agent_forward_endpoint` has only unix-side consumers
// in some builds; kept to mirror the unix surface. There is no windows
// `ensure_agent_forward_dir`: a named pipe lives in the machine-global
// `\\.\pipe\` namespace and needs no directory, and its only caller (the
// unix-socket relay listener) is unix-only — a windows no-op was dead code that
// the windows clippy gate rejects (#3312).
#[cfg(windows)]
#[allow(unused_imports)]
pub use windows_impl::{
    agent_forward_endpoint, endpoint_alive, ki_prompt_endpoint, registry_endpoint,
    remove_session_files, session_endpoint,
};

// ── Unix session-path helpers ───────────────────────────────────────

#[cfg(unix)]
mod unix_impl {
    use std::io;
    use std::path::{Path, PathBuf};

    /// Compute the default endpoint (socket path) for a session.
    pub fn session_endpoint(session_id: &str) -> String {
        socket_dir()
            .join(format!("session-{session_id}.sock"))
            .to_string_lossy()
            .into_owned()
    }

    /// Compute the ssh-agent relay socket path for a session (#1727).
    ///
    /// A sibling of the per-session daemon socket in the same per-user `0o700`
    /// directory. Exported to the session daemon as `SSH_AUTH_SOCK`, it lets the
    /// daemon's core SSH bridge reach the desktop's agent over the JSON-RPC
    /// transport as if it were a normal local agent.
    pub fn agent_forward_endpoint(session_id: &str) -> String {
        socket_dir()
            .join(format!("session-{session_id}-agent.sock"))
            .to_string_lossy()
            .into_owned()
    }

    /// Compute the keyboard-interactive prompt-relay socket path for a session
    /// (#3375): a sibling of the daemon socket through which the session daemon
    /// asks the worker (→ the desktop) to answer OTP / 2FA prompts.
    pub fn ki_prompt_endpoint(session_id: &str) -> String {
        socket_dir()
            .join(format!("session-{session_id}-ki.sock"))
            .to_string_lossy()
            .into_owned()
    }

    /// Compute the endpoint (socket path) for the host-wide registry daemon.
    ///
    /// A **singleton** sibling of the per-session sockets in the same per-user
    /// `0o700` directory (ADR-11): one registry per user per host, which is what
    /// makes it a rendezvous every worker of that user can find without being
    /// told where it is. Because the dir is already per-user, the file name
    /// needs no user component. Overridable via
    /// [`REGISTRY_ENDPOINT_ENV`](super::REGISTRY_ENDPOINT_ENV).
    pub fn registry_endpoint() -> String {
        if let Ok(endpoint) = std::env::var(super::REGISTRY_ENDPOINT_ENV) {
            if !endpoint.is_empty() {
                return endpoint;
            }
        }
        socket_dir()
            .join("registry.sock")
            .to_string_lossy()
            .into_owned()
    }

    /// Cheap liveness pre-check: whether the socket file is present on disk.
    ///
    /// A bound daemon keeps its socket file; recovery uses this to skip dead
    /// sessions without paying the [`super::connect`] retry timeout.
    pub fn endpoint_alive(endpoint: &str) -> bool {
        Path::new(endpoint).exists()
    }

    /// Reclaim the on-disk files a dead session daemon leaves behind (AGT-019).
    ///
    /// A daemon killed with `SIGKILL` (or that crashed) never runs
    /// [`DaemonListener::cleanup`](super::DaemonListener::cleanup), so its
    /// per-session socket (`session-<id>.sock`), ssh-agent relay socket
    /// (`session-<id>-agent.sock`), and legacy log (`session-<id>.log`)
    /// linger in the per-user socket dir indefinitely — nothing but the owner
    /// rebinding its *own* path would ever remove them. Session recovery calls
    /// this once it has positively determined a session is **dead** (its
    /// endpoint is gone, or a recovery-intent connect failed) — never for a live
    /// session or one a live peer still owns — so a dead daemon's files are no
    /// longer leaked. Best-effort: a missing file is not an error.
    ///
    /// A session started by a pre-#7298 agent lives in the legacy
    /// `/tmp/termihub/uid-<uid>` directory (its absolute socket path is in
    /// `state.json`, which is how recovery still reaches it), so the same file
    /// names are reclaimed there too. Unlinking never follows a symlink.
    pub fn remove_session_files(session_id: &str) {
        let legacy = termihub_core::ipc::runtime_dir::legacy_runtime_dir(
            termihub_core::ipc::runtime_dir::effective_uid(),
        );
        remove_session_files_in(&[socket_dir(), legacy], session_id);
    }

    /// [`remove_session_files`] over explicit directories (testable without
    /// touching the real per-user or legacy dirs).
    pub(super) fn remove_session_files_in(dirs: &[PathBuf], session_id: &str) {
        for dir in dirs {
            for name in session_file_names(session_id) {
                let _ = std::fs::remove_file(dir.join(name));
            }
        }
    }

    /// Every file name a session may leave in the socket dir.
    ///
    /// The `.log` is the per-session stderr log older agents kept beside the
    /// socket. Daemon stderr now goes to a capped capture file in the agent's
    /// log dir (#4319, [`crate::file_log::open_daemon_stderr`]); the old name is
    /// still reclaimed so an upgrade leaves nothing behind.
    fn session_file_names(session_id: &str) -> [String; 4] {
        [
            format!("session-{session_id}.sock"),
            format!("session-{session_id}-agent.sock"),
            format!("session-{session_id}-ki.sock"),
            format!("session-{session_id}.log"),
        ]
    }

    /// Get the per-user socket directory.
    ///
    /// Resolved once per process by
    /// [`runtime_dir_for`](termihub_core::ipc::runtime_dir::runtime_dir_for):
    /// `$HOME/.cache/termihub/<host>` when the home is a safe base, else
    /// `/tmp/termihub-<uid>` directly under the sticky `/tmp` (#7298). Neither
    /// has a shared parent another user could create first, which is what made
    /// the old `/tmp/termihub/uid-<uid>` layout unusable for every user but the
    /// first on a shared host. Scoped by the effective uid and the user's own
    /// home (AGT-020), never the spoofable `USER` env var. The
    /// [`ListenerSecurity::CurrentUserOnly`](termihub_core::ipc::ListenerSecurity)
    /// bind verifies the directory (owned by us, mode `0o700`, not a symlink)
    /// before binding into it.
    ///
    /// Every process of one user on one host — worker, registry daemon,
    /// session daemons — inherits the same `HOME` and so resolves the same
    /// directory.
    pub fn socket_dir() -> PathBuf {
        static DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
        DIR.get_or_init(|| termihub_core::ipc::runtime_dir::runtime_dir_for(&runtime_env()).0)
            .clone()
    }

    /// The environment the socket dir is resolved from: the process's own
    /// (`HOME`, uid, host name, and the
    /// [`RUNTIME_DIR_ENV`](termihub_core::ipc::runtime_dir::RUNTIME_DIR_ENV)
    /// override).
    #[cfg(not(test))]
    fn runtime_env() -> termihub_core::ipc::runtime_dir::RuntimeDirEnv {
        termihub_core::ipc::runtime_dir::RuntimeDirEnv::from_process()
    }

    /// Under test, the socket dir is a per-process scratch directory in the
    /// system tmp: unit tests must never bind into the developer's real home
    /// (#7298), and the path stays short enough for `sun_path`. The same
    /// pattern as the manager's test-only `default_state_path`.
    #[cfg(test)]
    fn runtime_env() -> termihub_core::ipc::runtime_dir::RuntimeDirEnv {
        let mut env = termihub_core::ipc::runtime_dir::RuntimeDirEnv::from_process();
        env.override_dir = Some(env.tmp_dir.join(format!(
            "termihub-test-{}-{}",
            env.uid,
            std::process::id()
        )));
        env
    }

    /// Ensure the per-user socket directory exists (mode `0700`, owned by us) so
    /// the ssh-agent relay can bind its listener there before spawning the
    /// daemon (#1727). The daemon's own socket dir is created lazily on first
    /// bind; the relay binds first, so it must create it explicitly.
    pub fn ensure_agent_forward_dir() -> io::Result<()> {
        ensure_socket_dir(&socket_dir())
    }

    /// Ensure the socket directory exists with mode `0700` and is genuinely
    /// owned by the current user, refusing a squatted/symlinked directory
    /// (AGT-020). Delegates to the shared core helper so the ownership check is
    /// applied identically here and on the listener bind path.
    fn ensure_socket_dir(dir: &Path) -> io::Result<()> {
        termihub_core::ipc::ensure_private_dir(dir)
    }
}

// ── Windows session-path helpers ────────────────────────────────────

#[cfg(windows)]
mod windows_impl {
    /// Compute the default endpoint (pipe name) for a session.
    ///
    /// Pipe names live in the `\\.\pipe\` namespace and are unique per session.
    pub fn session_endpoint(session_id: &str) -> String {
        format!(r"\\.\pipe\termihub-session-{session_id}")
    }

    /// Compute the ssh-agent relay pipe name for a session (#2038).
    ///
    /// A per-session sibling of the daemon's own pipe, uniquely named so it never
    /// collides with the agent host's *real* `\\.\pipe\openssh-ssh-agent`.
    /// Injected into the session daemon via
    /// [`AGENT_PIPE_ENV`](termihub_core::backends::ssh::agent_forward::AGENT_PIPE_ENV),
    /// it lets the daemon's core SSH bridge reach the desktop's agent over the
    /// JSON-RPC transport as if it were a normal local agent — the Windows analog
    /// of the unix `SSH_AUTH_SOCK` relay socket (#1727).
    pub fn agent_forward_endpoint(session_id: &str) -> String {
        format!(r"\\.\pipe\termihub-agent-forward-{session_id}")
    }

    /// Compute the keyboard-interactive prompt-relay pipe name for a session
    /// (#3375) — the Windows analog of the unix `session-<id>-ki.sock`.
    pub fn ki_prompt_endpoint(session_id: &str) -> String {
        format!(r"\\.\pipe\termihub-ki-prompt-{session_id}")
    }

    /// Compute the pipe name for the host-wide registry daemon (ADR-11).
    ///
    /// Unlike the per-session pipes, this name is a **singleton** rendezvous
    /// with no unique component, so it must carry the user itself: the
    /// `\\.\pipe\` namespace is machine-global, and unix gets its per-user
    /// scoping for free from the `0o700` socket *directory* that has no windows
    /// analog. Two users on one host therefore get two distinct pipes — matching
    /// the "one registry per user per host" rule — on top of the per-user DACL
    /// that keeps each one unreachable by the other. Overridable via
    /// [`REGISTRY_ENDPOINT_ENV`](super::REGISTRY_ENDPOINT_ENV).
    pub fn registry_endpoint() -> String {
        if let Ok(endpoint) = std::env::var(super::REGISTRY_ENDPOINT_ENV) {
            if !endpoint.is_empty() {
                return endpoint;
            }
        }
        // AGT-020: scope the machine-global pipe *name* by the current user's
        // real SID, not the spoofable `USERNAME` env var. The pipe's per-user
        // DACL already enforces access; deriving the name from the SID removes
        // the cross-user name collision when `USERNAME` is unset/spoofed. The SID
        // lookup for our own process token does not fail in practice; only on the
        // theoretical error do we fall back to the previous `USERNAME` scoping,
        // never to a shared fixed "unknown" bucket by choice.
        let ident = termihub_core::ipc::current_user_sid_string().unwrap_or_else(|_| {
            std::env::var("USERNAME").unwrap_or_else(|_| "unknown".to_string())
        });
        format!(r"\\.\pipe\termihub-registry-{ident}")
    }

    /// No-op on windows: named pipes and their instances vanish with the daemon
    /// process, so a crashed daemon leaves no socket/log files to reclaim
    /// (AGT-019 is unix-only).
    pub fn remove_session_files(_session_id: &str) {}

    /// Cheap liveness pre-check: whether a named-pipe instance exists.
    ///
    /// Uses `WaitNamedPipeW` with a 1 ms timeout, which does not consume an
    /// instance. Recovery uses this to skip dead sessions without paying the
    /// [`super::connect`] retry timeout. A non-existent pipe yields
    /// `ERROR_FILE_NOT_FOUND` (not alive); a busy one yields `ERROR_SEM_TIMEOUT`
    /// (the daemon is up but every instance is momentarily connected → alive).
    pub fn endpoint_alive(endpoint: &str) -> bool {
        use windows_sys::Win32::Foundation::{GetLastError, ERROR_SEM_TIMEOUT};
        use windows_sys::Win32::System::Pipes::WaitNamedPipeW;

        let wide: Vec<u16> = endpoint.encode_utf16().chain(std::iter::once(0)).collect();
        // SAFETY: `wide` is a valid null-terminated UTF-16 string.
        if unsafe { WaitNamedPipeW(wide.as_ptr(), 1) } != 0 {
            return true;
        }
        unsafe { GetLastError() == ERROR_SEM_TIMEOUT }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::protocol;
    use std::sync::atomic::{AtomicU32, Ordering};

    /// Generate a unique session id so concurrent tests don't collide on the
    /// same socket path / pipe name.
    fn unique_session(tag: &str) -> String {
        static COUNTER: AtomicU32 = AtomicU32::new(0);
        format!(
            "itest-{tag}-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        )
    }

    #[test]
    fn session_endpoint_contains_session_id() {
        let endpoint = session_endpoint("abc-123");
        assert!(endpoint.contains("abc-123"), "endpoint was {endpoint}");
    }

    #[cfg(unix)]
    #[test]
    fn unix_endpoint_is_per_user_socket_path() {
        let endpoint = session_endpoint("xyz");
        let dir = socket_dir();
        assert!(
            endpoint.starts_with(&*dir.to_string_lossy()),
            "got {endpoint}"
        );
        assert!(endpoint.ends_with("session-xyz.sock"), "got {endpoint}");
    }

    /// Guard (#7298): unit tests bind into a per-process scratch dir, never
    /// the developer's real home or the legacy shared `/tmp/termihub`.
    #[cfg(unix)]
    #[test]
    fn socket_dir_under_test_is_a_scratch_dir_outside_the_real_home() {
        let dir = socket_dir();
        if let Some(home) = std::env::var_os("HOME").filter(|h| !h.is_empty()) {
            assert!(
                !dir.starts_with(&home),
                "unit tests must not use the real HOME, got {}",
                dir.display()
            );
        }
        assert!(!dir.starts_with("/tmp/termihub"), "got {}", dir.display());
        let name = dir.file_name().map(|n| n.to_string_lossy().into_owned());
        assert_eq!(
            name,
            Some(format!(
                "termihub-test-{}-{}",
                termihub_core::ipc::runtime_dir::effective_uid(),
                std::process::id()
            ))
        );
    }

    /// AGT-020: the per-user socket dir must be scoped by the user's own
    /// identity (their verified home, or the uid), never the spoofable `USER`
    /// env var, so a hostile `USER` cannot redirect the path and two
    /// `USER`-unset users cannot collide on a shared `unknown` bucket.
    #[cfg(unix)]
    #[test]
    fn session_endpoint_scopes_by_uid_not_user_env() {
        let endpoint = session_endpoint("agt020");
        // Below the home prefix (which legitimately names the user) or in the
        // `/tmp/termihub-<uid>` fallback, `USER` must not appear as a segment.
        let home = std::env::var("HOME").unwrap_or_default();
        let rest = endpoint
            .strip_prefix(home.as_str())
            .filter(|_| !home.is_empty())
            .unwrap_or(&endpoint);
        if let Ok(user) = std::env::var("USER") {
            if !user.is_empty() {
                assert!(
                    !rest.contains(&format!("/{user}/")),
                    "endpoint must not be scoped by the USER env var, got {endpoint}"
                );
            }
        }
    }

    /// AGT-019: a dead daemon's lingering socket, ssh-agent relay socket, and log
    /// files are all reclaimed by `remove_session_files`.
    #[cfg(unix)]
    #[test]
    fn remove_session_files_reclaims_sock_relay_and_log() {
        use std::io::Write;

        let session = unique_session("reclaim");
        ensure_agent_forward_dir().expect("ensure socket dir");

        // Materialize exactly the three files a SIGKILLed daemon leaves behind.
        let sock = session_endpoint(&session);
        let relay = agent_forward_endpoint(&session);
        let log = session_endpoint(&session).replace(".sock", ".log");
        for path in [&sock, &relay, &log] {
            let mut f = std::fs::File::create(path).expect("create session file");
            f.write_all(b"x").expect("write session file");
            assert!(std::path::Path::new(path).exists(), "precondition: {path}");
        }

        remove_session_files(&session);

        for path in [&sock, &relay, &log] {
            assert!(
                !std::path::Path::new(path).exists(),
                "remove_session_files must reclaim {path}"
            );
        }
    }

    /// #7298 migration: a session started by a pre-#7298 agent keeps its files
    /// in the legacy `/tmp/termihub/uid-<uid>` dir; reclaiming a dead session
    /// clears them there as well as in the new dir.
    #[cfg(unix)]
    #[test]
    fn remove_session_files_also_reclaims_the_legacy_dir() {
        let new_dir = tempfile::tempdir().expect("new dir");
        let legacy_dir = tempfile::tempdir().expect("legacy dir");
        let session = unique_session("legacy");
        let names = [
            format!("session-{session}.sock"),
            format!("session-{session}-agent.sock"),
            format!("session-{session}-ki.sock"),
            format!("session-{session}.log"),
        ];
        let keep = legacy_dir.path().join("session-other.sock");
        std::fs::write(&keep, b"x").expect("unrelated file");
        for dir in [new_dir.path(), legacy_dir.path()] {
            for name in &names {
                std::fs::write(dir.join(name), b"x").expect("session file");
            }
        }

        unix_impl::remove_session_files_in(
            &[
                new_dir.path().to_path_buf(),
                legacy_dir.path().to_path_buf(),
            ],
            &session,
        );

        for dir in [new_dir.path(), legacy_dir.path()] {
            for name in &names {
                assert!(!dir.join(name).exists(), "{name} left in {}", dir.display());
            }
        }
        assert!(keep.exists(), "another session's file must be kept");
    }

    #[cfg(windows)]
    #[test]
    fn windows_endpoint_is_pipe_name() {
        let endpoint = session_endpoint("xyz");
        assert!(endpoint.starts_with(r"\\.\pipe\"), "got {endpoint}");
        assert!(endpoint.contains("xyz"), "got {endpoint}");
    }

    /// Round-trip a frame through the platform transport: bind a listener,
    /// accept on one task, connect from another, and echo a frame back.
    #[tokio::test]
    async fn bind_accept_connect_round_trip() {
        let endpoint = session_endpoint(&unique_session("rt"));

        let mut listener = DaemonListener::bind(&endpoint)
            .await
            .expect("bind listener");
        let server = tokio::spawn(async move {
            let (mut reader, mut writer) = listener.accept().await.expect("accept");
            let frame = protocol::read_frame_async(&mut reader)
                .await
                .expect("read frame")
                .expect("frame present");
            protocol::write_frame_async(&mut writer, frame.msg_type, &frame.payload)
                .await
                .expect("echo frame");
            listener.cleanup();
        });

        let (mut reader, mut writer) = connect(&endpoint).await.expect("client connect");
        protocol::write_frame_async(&mut writer, protocol::MSG_INPUT, b"hello")
            .await
            .expect("client write");
        let echoed = protocol::read_frame_async(&mut reader)
            .await
            .expect("client read")
            .expect("frame present");

        assert_eq!(echoed.msg_type, protocol::MSG_INPUT);
        assert_eq!(echoed.payload, b"hello");

        server.await.expect("server task");
    }

    /// A second connection to the same listener must also succeed (verifies the
    /// listener stages a fresh instance after each accept on windows).
    #[tokio::test]
    async fn listener_accepts_sequential_connections() {
        let endpoint = session_endpoint(&unique_session("seq"));

        let mut listener = DaemonListener::bind(&endpoint)
            .await
            .expect("bind listener");
        let server = tokio::spawn(async move {
            for _ in 0..2 {
                let (mut reader, mut writer) = listener.accept().await.expect("accept");
                let frame = protocol::read_frame_async(&mut reader)
                    .await
                    .expect("read frame")
                    .expect("frame present");
                protocol::write_frame_async(&mut writer, frame.msg_type, &frame.payload)
                    .await
                    .expect("echo frame");
            }
            listener.cleanup();
        });

        for i in 0..2u8 {
            let (mut reader, mut writer) = connect(&endpoint).await.expect("client connect");
            protocol::write_frame_async(&mut writer, protocol::MSG_INPUT, &[i])
                .await
                .expect("client write");
            let echoed = protocol::read_frame_async(&mut reader)
                .await
                .expect("client read")
                .expect("frame present");
            assert_eq!(echoed.payload, vec![i]);
            // Drop the connection so the daemon's accept loop advances.
            drop(reader);
            drop(writer);
        }

        server.await.expect("server task");
    }

    /// Env var carrying the socket path for [`bind_lingering_socket_helper`].
    ///
    /// Set by [`connect_for_recovery_fast_fails_dead_lingering_socket`] only on
    /// the child test process it spawns; absent in every normal test run.
    #[cfg(unix)]
    const LINGERING_SOCKET_ENV: &str = "TERMIHUB_TEST_LINGERING_SOCKET";

    /// Child-process helper for
    /// [`connect_for_recovery_fast_fails_dead_lingering_socket`].
    ///
    /// A **no-op** in a normal test run: it does nothing unless the parent test
    /// re-execs this binary with [`LINGERING_SOCKET_ENV`] pointing at a socket
    /// path. In that mode it binds a real listener at the path and leaks it, so
    /// when this process exits the kernel reclaims the listening socket while the
    /// socket *file* lingers on disk. That is the whole point: a socket whose
    /// owning process has truly exited deterministically refuses connections,
    /// whereas an in-process close does not (see the parent test).
    #[cfg(unix)]
    #[test]
    fn bind_lingering_socket_helper() {
        let Ok(path) = std::env::var(LINGERING_SOCKET_ENV) else {
            return;
        };
        let listener =
            std::os::unix::net::UnixListener::bind(&path).expect("helper: bind lingering socket");
        // Keep it bound until the process exits, so the socket file is left behind
        // exactly as a SIGKILLed daemon leaves it. Process exit — not this drop —
        // is what reclaims the socket, so `forget` vs `drop` is immaterial to
        // correctness; forgetting just makes the intent ("still listening at exit")
        // explicit.
        std::mem::forget(listener);
    }

    /// Regression for #2476: recovery must fast-fail a dead daemon whose socket
    /// file merely lingers, instead of retrying `ConnectionRefused` for the full
    /// 30s [`CONNECT_TIMEOUT`].
    ///
    /// A dead-but-lingering socket is the exact state a killed session daemon
    /// leaves behind (the file persists after the process dies). Before the fix,
    /// `recover_sessions` connected via the spawn-path 30s timeout and blocked the
    /// fresh agent's startup — and thus the desktop's `initialize` handshake —
    /// after a reconnect, the "transport restored but stuck Reconnecting" symptom.
    /// [`connect_for_recovery`] must give up well within [`CONNECT_TIMEOUT`].
    ///
    /// The dead daemon is simulated by a **separate process that binds the socket
    /// and then exits** ([`bind_lingering_socket_helper`]), not by binding and
    /// closing a listener in this process. That distinction is load-bearing and is
    /// what fixed the #2500 flake: on macOS under parallel-test load, a just-closed
    /// in-process AF_UNIX listener stays *transiently connectable* (the kernel
    /// defers teardown while the owning process is still alive), so `connect`
    /// intermittently *succeeded* against the supposedly-dead socket. A socket
    /// whose owning process has actually exited is fully reclaimed by the kernel,
    /// so it refuses connections deterministically — which is precisely the state
    /// production recovery meets, and the only faithful simulation of it.
    #[cfg(unix)]
    #[tokio::test]
    async fn connect_for_recovery_fast_fails_dead_lingering_socket() {
        use std::time::Instant;

        // The per-user socket dir must exist before the child binds into it.
        ensure_agent_forward_dir().expect("ensure socket dir");
        let address = session_endpoint(&unique_session("recovery-dead"));

        // Re-exec this test binary to run only the bind-and-exit helper, handing it
        // the socket path via the environment. When it returns, the child process
        // has exited and left a genuinely-dead socket file behind.
        let exe = std::env::current_exe().expect("current test exe");
        let output = std::process::Command::new(exe)
            .args([
                "--exact",
                "--test-threads=1",
                "-q",
                "daemon::transport::tests::bind_lingering_socket_helper",
            ])
            .env(LINGERING_SOCKET_ENV, &address)
            .output()
            .expect("run lingering-socket helper");
        assert!(
            output.status.success(),
            "lingering-socket helper failed: {status}\nstdout: {out}\nstderr: {err}",
            status = output.status,
            out = String::from_utf8_lossy(&output.stdout),
            err = String::from_utf8_lossy(&output.stderr),
        );
        assert!(
            endpoint_alive(&address),
            "the lingering socket file should still exist (endpoint_alive true)"
        );

        let start = Instant::now();
        let result = connect_for_recovery(&address).await;
        let elapsed = start.elapsed();

        // Two independent guarantees, both from the #2476/#2491 recovery fix:
        //  (1) a dead-but-lingering socket is rejected, not silently treated as a
        //      live daemon;
        assert!(
            result.is_err(),
            "connecting to a dead-but-lingering socket must fail (got a live \
             connection to a socket whose owning process has exited)"
        );
        //  (2) it fast-fails nowhere near the 30s spawn-path timeout. Generous
        //      bound (well above RECOVERY_CONNECT_TIMEOUT + retry jitter, well below
        //      CONNECT_TIMEOUT) so it never flakes on a loaded runner yet still
        //      trips if recovery ever regresses to the long path.
        assert!(
            elapsed < Duration::from_secs(10),
            "connect_for_recovery took {elapsed:?} — a dead-but-lingering socket \
             must fast-fail, not pay the {CONNECT_TIMEOUT:?} spawn-path timeout (#2476)"
        );

        let _ = std::fs::remove_file(&address);
    }

    /// Windows analog of
    /// [`connect_for_recovery_fast_fails_dead_lingering_socket`] (AGT-026):
    /// recovery must fast-fail a dead daemon over the **named-pipe** transport,
    /// bounded by the short [`RECOVERY_CONNECT_TIMEOUT`] rather than the 30s
    /// spawn-path [`CONNECT_TIMEOUT`].
    ///
    /// The dead-daemon *state* differs by platform, so the faithful simulation
    /// does too. A unix daemon's socket **file lingers** on disk after the
    /// process dies, so the unix test must bind-and-exit a child to reproduce a
    /// genuinely-dead-but-present socket. A Windows named pipe has no such
    /// artifact: every instance is closed by the OS when its owning process
    /// exits, so a killed daemon leaves **no pipe at all** — `remove_session_files`
    /// is a no-op on windows and `endpoint_alive` reports the name as absent. A
    /// pipe name that was never bound is therefore the faithful reproduction of
    /// the exact state production recovery meets on windows: a dead session whose
    /// pipe is gone.
    ///
    /// Against that state `connect` fails with `ERROR_FILE_NOT_FOUND`, which the
    /// core transport treats as a retryable "endpoint not ready yet" error.
    /// Before the #2476/#2491 recovery fix, `recover_sessions` connected via the
    /// spawn-path 30s timeout and retried that error for the full window,
    /// stalling the fresh agent's startup — and thus the desktop's `initialize`
    /// handshake — after a reconnect ("transport restored but stuck
    /// Reconnecting"). [`connect_for_recovery`] must give up well within
    /// [`CONNECT_TIMEOUT`]. If it ever regresses to the long timeout, connecting
    /// to this absent pipe would retry `ERROR_FILE_NOT_FOUND` for ~30s and trip
    /// the elapsed-time assertion below.
    #[cfg(windows)]
    #[tokio::test]
    async fn connect_for_recovery_fast_fails_dead_named_pipe() {
        use std::time::Instant;

        // A per-run-unique pipe name that no daemon ever bound: the faithful
        // windows analog of a killed daemon's now-gone pipe (see above).
        let address = session_endpoint(&unique_session("recovery-dead"));

        // Precondition: nothing owns this pipe (endpoint_alive false), exactly
        // the state production recovery meets for a dead windows session.
        assert!(
            !endpoint_alive(&address),
            "no daemon should own the freshly-generated pipe name {address}"
        );

        let start = Instant::now();
        let result = connect_for_recovery(&address).await;
        let elapsed = start.elapsed();

        // Two guarantees mirroring the unix regression, both from #2476/#2491:
        //  (1) a dead daemon (gone pipe) is rejected, not silently connected to;
        assert!(
            result.is_err(),
            "connecting to a dead daemon's absent pipe must fail, not succeed"
        );
        //  (2) it fast-fails nowhere near the 30s spawn-path timeout. Generous
        //      bound (well above RECOVERY_CONNECT_TIMEOUT + retry jitter, well
        //      below CONNECT_TIMEOUT) so it never flakes on a loaded CI runner yet
        //      still trips if recovery ever regresses to the long path.
        assert!(
            elapsed < Duration::from_secs(10),
            "connect_for_recovery took {elapsed:?} — a dead daemon's absent pipe \
             must fast-fail, not pay the {CONNECT_TIMEOUT:?} spawn-path timeout (#2476)"
        );
    }
}
