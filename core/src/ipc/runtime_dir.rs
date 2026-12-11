//! Per-user runtime directory for local IPC endpoints (unix, #7298 / SEC-02).
//!
//! The agent binds every per-session daemon socket, the registry endpoint and
//! the ssh-agent / keyboard-interactive relay sockets inside one per-user
//! directory. That directory used to be `/tmp/termihub/uid-<uid>`: the first
//! user's agent created the **shared** parent `/tmp/termihub` as its own `0755`
//! directory, so every other user on the host failed with `EACCES` (and any local
//! user could deny the agent to everyone by creating `/tmp/termihub` first).
//!
//! The directory now has **no shared parent that we create**. It is resolved, in
//! order, to the first base that is usable:
//!
//! 1. `$HOME/.termihub/<host-tag>` — when `$HOME` is an absolute, real
//!    (not symlinked) directory owned by the current user that no other user can
//!    write to, and the resulting socket paths fit the `sun_path` limit. Nobody
//!    else can pre-create or hijack anything below it. The host tag (8 hex
//!    digits of a stable hash of the host name) keeps two machines that share an
//!    NFS home from probing — and reclaiming — each other's live sockets, while
//!    keeping the path short.
//! 2. `<tmp>/termihub-<uid>` directly under the sticky system `/tmp`, created
//!    `0o700` and verified. A squatter can still make it unusable (fail closed),
//!    but only for a user that has no usable home.
//!
//! `$XDG_RUNTIME_DIR` is deliberately **not** used: `pam_systemd` removes it
//! when the user's last login session ends, and termiHub's session daemons are
//! built to outlive exactly that (a dropped desktop connection reconnects to
//! them later). Their sockets would vanish with the directory and the sessions
//! could not be recovered.
//!
//! Whatever base is chosen, [`ensure_runtime_dir`] verifies the leaf with
//! `lstat` before use: owned by the effective uid, mode exactly `0o700`, and not
//! a symlink. Anything else is refused with a clear error rather than used.
//!
//! Resolution is pure over a [`RuntimeDirEnv`], so tests inject the uid, home,
//! host name and tmp base instead of needing root or a second real user. Both
//! the agent (which binds and connects) and any other caller resolve through
//! [`runtime_dir_for`], so they always agree on the path.

use std::io;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

/// Env var naming an explicit runtime directory, overriding the resolution.
///
/// Mirrors the agent's existing `TERMIHUB_SOCKET_PATH` /
/// `TERMIHUB_REGISTRY_ENDPOINT` overrides: tests (and side-by-side development
/// checkouts) point an agent at a scratch directory so it never writes into
/// the developer's real home. Only an absolute path is honoured. The directory
/// is still created `0o700` and verified (owner, mode, not a symlink) on bind.
pub const RUNTIME_DIR_ENV: &str = "TERMIHUB_RUNTIME_DIR";

/// Directory name used under the chosen base.
const DIR_NAME: &str = "termihub";

/// `sun_path` capacity including the trailing NUL. macOS/BSD allow 104 bytes,
/// Linux 108; the smaller bound keeps one layout valid everywhere.
const SUN_PATH_MAX: usize = 104;

/// Longest file name bound inside the runtime directory. Production names
/// are at most 55 bytes (`session-<36-char uuid>-agent.sock`); the headroom
/// covers the longer synthetic session ids the agent's own tests bind.
const MAX_ENDPOINT_NAME_LEN: usize = 68;

/// The process facts the runtime directory is resolved from.
///
/// [`RuntimeDirEnv::from_process`] reads them from the running process; tests
/// build one by hand to simulate another user (a different `uid` and home)
/// without root.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimeDirEnv {
    /// The effective uid every directory must be owned by.
    pub uid: u32,
    /// `$HOME`, if set.
    pub home: Option<PathBuf>,
    /// The machine's host name (hashed into the home-based path).
    pub hostname: String,
    /// The system temp base, normally the canonical `/tmp`.
    pub tmp_dir: PathBuf,
    /// An explicit directory from [`RUNTIME_DIR_ENV`], used as is (it is still
    /// verified like any other before anything is bound in it).
    pub override_dir: Option<PathBuf>,
}

impl RuntimeDirEnv {
    /// Read the environment of the running process.
    ///
    /// `/tmp` is canonicalised (it is a symlink to `/private/tmp` on macOS) so
    /// the sticky-parent check sees the real directory. `$TMPDIR` is ignored on
    /// purpose: it is per-user on macOS but long enough to overflow `sun_path`.
    pub fn from_process() -> Self {
        let home = std::env::var_os("HOME")
            .filter(|h| !h.is_empty())
            .map(PathBuf::from);
        let hostname = gethostname::gethostname().to_string_lossy().into_owned();
        let tmp_dir = std::fs::canonicalize("/tmp").unwrap_or_else(|_| PathBuf::from("/tmp"));
        let override_dir = std::env::var_os(RUNTIME_DIR_ENV)
            .map(PathBuf::from)
            .filter(|d| d.is_absolute());
        Self {
            uid: effective_uid(),
            home,
            hostname,
            tmp_dir,
            override_dir,
        }
    }
}

/// Which base [`runtime_dir_for`] chose.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RuntimeDirSource {
    /// An explicit [`RUNTIME_DIR_ENV`] directory.
    Override,
    /// `$HOME/.termihub/<host-tag>`.
    Home,
    /// `<tmp>/termihub-<uid>`.
    Tmp,
}

/// The effective uid of the calling process.
pub fn effective_uid() -> u32 {
    // SAFETY: `geteuid` has no preconditions and never fails.
    unsafe { libc::geteuid() }
}

/// Resolve the per-user runtime directory for `env` **without** creating it.
///
/// Deterministic for a given environment, so every process of one user on one
/// host (worker, registry daemon, session daemons) picks the same directory.
/// Only the *bases* are inspected here; the directory itself is created and
/// verified by [`ensure_runtime_dir`] (or by a `CurrentUserOnly` bind).
pub fn runtime_dir_for(env: &RuntimeDirEnv) -> (PathBuf, RuntimeDirSource) {
    if let Some(dir) = &env.override_dir {
        return (dir.clone(), RuntimeDirSource::Override);
    }
    if let Some(dir) = home_candidate(env) {
        return (dir, RuntimeDirSource::Home);
    }
    (
        env.tmp_dir.join(format!("{DIR_NAME}-{}", env.uid)),
        RuntimeDirSource::Tmp,
    )
}

/// Resolve the runtime directory for `env`, create it `0o700` if missing, and
/// verify it is safe to bind into (see [`verify_private_dir`]).
///
/// Fails closed: a directory that another user pre-created, a symlink, or one
/// whose mode cannot be made exactly `0o700` is refused with a
/// [`io::ErrorKind::PermissionDenied`] error naming the path and the reason.
pub fn ensure_runtime_dir(env: &RuntimeDirEnv) -> io::Result<PathBuf> {
    let (dir, _) = runtime_dir_for(env);
    super::local_socket::ensure_private_dir_as(&dir, env.uid)?;
    Ok(dir)
}

/// Verify that `dir` is a private directory of `uid`: a real directory (checked
/// with `lstat`, so a symlink is refused rather than followed), owned by `uid`,
/// with mode exactly `0o700`.
pub fn verify_private_dir(dir: &Path, uid: u32) -> io::Result<()> {
    let meta = std::fs::symlink_metadata(dir)?;
    if meta.file_type().is_symlink() {
        return Err(refuse(dir, "it is a symlink".to_string()));
    }
    if !meta.file_type().is_dir() {
        return Err(refuse(dir, "it is not a directory".to_string()));
    }
    if meta.uid() != uid {
        return Err(refuse(
            dir,
            format!(
                "owned by uid {} not the current user (uid {uid})",
                meta.uid()
            ),
        ));
    }
    let mode = meta.mode() & 0o7777;
    if mode != 0o700 {
        return Err(refuse(dir, format!("mode is {mode:o}, expected 700")));
    }
    Ok(())
}

/// The pre-#7298 location, `/tmp/termihub/uid-<uid>`.
///
/// Never created or bound any more. Sessions started by an older agent keep
/// their absolute socket path in the agent's state file, so they are recovered
/// from there; this path is only used to reclaim their leftover files.
pub fn legacy_runtime_dir(uid: u32) -> PathBuf {
    PathBuf::from("/tmp/termihub").join(format!("uid-{uid}"))
}

/// `$HOME/.termihub/<host-tag>`, when the home directory is a safe base and
/// the socket paths below it fit `sun_path`.
fn home_candidate(env: &RuntimeDirEnv) -> Option<PathBuf> {
    let home = env.home.as_deref()?;
    if !home.is_absolute() || !home_is_safe_base(home, env.uid) {
        return None;
    }
    let dir = home
        .join(format!(".{DIR_NAME}"))
        .join(host_tag(&env.hostname));
    fits_sun_path(&dir).then_some(dir)
}

/// A home directory is a safe base when it is a real directory (not a symlink)
/// owned by `uid` that neither group nor others can write to — otherwise
/// another user could plant `.termihub` in it.
fn home_is_safe_base(home: &Path, uid: u32) -> bool {
    match std::fs::symlink_metadata(home) {
        Ok(meta) => meta.file_type().is_dir() && meta.uid() == uid && meta.mode() & 0o022 == 0,
        Err(_) => false,
    }
}

/// Whether every endpoint file name fits under `dir` within `sun_path`.
fn fits_sun_path(dir: &Path) -> bool {
    // dir + '/' + name + NUL
    dir.as_os_str().as_bytes().len() + 1 + MAX_ENDPOINT_NAME_LEN < SUN_PATH_MAX
}

/// A short, stable tag for `hostname`: the 32-bit FNV-1a hash as 8 hex
/// digits. FNV-1a is fixed by definition, so every agent version on the host
/// derives the same tag (unlike `std`'s hasher, whose output may change).
fn host_tag(hostname: &str) -> String {
    let hash = hostname.bytes().fold(0x811c_9dc5_u32, |h, b| {
        (h ^ u32::from(b)).wrapping_mul(0x0100_0193)
    });
    format!("{hash:08x}")
}

fn refuse(dir: &Path, reason: String) -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        format!("refusing to use IPC directory {}: {reason}", dir.display()),
    )
}

#[cfg(test)]
#[path = "runtime_dir_tests.rs"]
mod tests;
