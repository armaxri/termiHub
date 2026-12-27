//! Concrete [`ConnectionType`](crate::connection::ConnectionType) implementations.
//!
//! These backends depend on optional platform libraries (e.g., `portable-pty`,
//! `serialport`) and are gated behind cargo features so that consumers that
//! don't need them can avoid the dependency.

#[cfg(feature = "local-shell")]
pub mod local_shell;

#[cfg(feature = "local-shell")]
mod local_shell_cwd;
// The scratch HOME/XDG/HISTFILE every real-shell test starts its shell in
// (#6759). Test-only: other crates' tests reach it through
// `shell-test-support`, which only `[dev-dependencies]` enable.
#[cfg(all(feature = "local-shell", any(test, feature = "shell-test-support")))]
pub mod local_shell_scratch_env;
// Runs the hook-free cwd following of a PTY session (#5009, #5013).
#[cfg(any(feature = "local-shell", all(feature = "wsl", windows)))]
mod cwd_follow_thread;
#[cfg(feature = "local-shell")]
mod local_shell_env;
// A connection's environment variable list, invalid names skipped (#6995).
#[cfg(any(feature = "local-shell", all(feature = "wsl", windows)))]
mod env_list;
// The exit status of a local shell that ended on its own (#5742); also the
// slot behind the WSL shell's (#5796).
#[cfg(any(feature = "local-shell", all(feature = "wsl", windows), test))]
mod local_shell_exit;
#[cfg(feature = "local-shell")]
mod local_shell_ready;
#[cfg(feature = "local-shell")]
mod local_shell_setup;
#[cfg(feature = "local-shell")]
mod local_shell_setup_watch;
// Writes a harmless record for an MSYS shell after a resize (#6078).
#[cfg(feature = "local-shell")]
pub mod local_shell_resize_nudge;
#[cfg(all(feature = "local-shell", unix))]
mod pty_unix_io;
// Re-sends a resize a running command got instead of the shell (#5096).
#[cfg(all(feature = "local-shell", unix))]
mod pty_unix_winch;

#[cfg(feature = "serial")]
pub mod serial;

#[cfg(feature = "telnet")]
pub mod telnet;

#[cfg(feature = "ssh")]
pub mod ssh;

// Outbound SOCKS/HTTP proxy dialer shared by SSH and direct VNC (#4897).
#[cfg(feature = "proxy-dial")]
pub mod proxy_dial;

#[cfg(feature = "docker")]
pub mod docker;

#[cfg(all(feature = "wsl", windows))]
pub mod wsl;

// The WSL schema and capabilities as plain data, on every platform, so the
// desktop's connection-type fixture can include WSL off Windows (#6663).
#[cfg(feature = "wsl")]
pub mod wsl_schema;

// Pure, platform-independent init-script helpers used by the Windows-only WSL
// backend (#2837). Compiled on every platform under `test` so the
// security-relevant logic is exercised by the macOS/Linux CI legs too.
#[cfg(any(all(feature = "wsl", windows), test))]
pub(crate) mod wsl_init_script;

// Pure, platform-independent argument building + `CREATE_NO_WINDOW` for the
// helper `wsl.exe` spawns (monitoring, process manager, init-script create;
// #3313). Compiled on every platform under `test`, like `wsl_init_script`.
#[cfg(any(all(feature = "wsl", windows), test))]
pub(crate) mod wsl_exec;

// Pure "is the shell ready for the shell-integration `source` line?" detector
// for the WSL setup tap — keeps the line out of a fresh distro's first-launch
// user-setup prompt (#4057). Compiled on every platform under `test`.
#[cfg(any(all(feature = "wsl", windows), test))]
pub(crate) mod wsl_shell_ready;

// Finds the WSL session's shell inside the distribution and reads its
// directory, so the file browser follows it with nothing typed (#5013).
// Compiled on every platform under `test`.
#[cfg(any(all(feature = "wsl", windows), test))]
pub(crate) mod wsl_cwd;

// Whether a WSL connection's distribution is installed, checked before the
// spawn, and the race fallback on `wsl.exe`'s own error code (#6991).
// Compiled on every platform under `test`.
#[cfg(any(all(feature = "wsl", windows), test))]
pub(crate) mod wsl_distro;

// A WSL starting directory that does not exist: checked before the spawn,
// the shell starts in home and reports the fallback (#7000). Compiled on
// every platform under `test`.
#[cfg(any(all(feature = "wsl", windows), test))]
pub(crate) mod wsl_start_dir;

// The user a WSL shell runs as (`wsl -u`), checked before the spawn (#9507).
// Compiled on every platform under `test`.
#[cfg(any(all(feature = "wsl", windows), test))]
pub(crate) mod wsl_user;

// The exit status of a WSL shell that ended on its own (#5796). Compiled on
// every platform under `test`.
#[cfg(any(all(feature = "wsl", windows), test))]
pub(crate) mod wsl_exit;

// Answers ConPTY's opening cursor-position query (portable-pty 0.9 sets
// PSUEDOCONSOLE_INHERIT_CURSOR; #3974). Wired into the Windows PTY readers;
// compiled on every platform under `test` so the logic is exercised everywhere.
#[cfg(any(all(windows, any(feature = "local-shell", feature = "wsl")), test))]
pub(crate) mod conpty_cursor;

#[cfg(feature = "ftp")]
pub mod ftp;

#[cfg(feature = "mock-remote-desktop")]
pub mod mock_remote_desktop;

#[cfg(feature = "vnc")]
pub mod vnc;

#[cfg(feature = "rdp-sidecar")]
pub mod rdp_sidecar;

// The SSH local forward a graphical connection (VNC, RDP, #4865) or a telnet
// connection (#9147) can ride.
#[cfg(all(
    feature = "ssh",
    any(feature = "vnc", feature = "rdp-sidecar", feature = "telnet")
))]
pub mod ssh_tunnel;

/// Drop the top-level `null` members of a connection-settings object (#4017).
///
/// The connection editor clears every schema field to `null` when the type
/// changes (so a shared-name field of the previous type cannot leak, #1820), so
/// an unfilled optional text field (a VNC username, the unused SSH-tunnel rows)
/// reaches the backend as an explicit `null`. `#[serde(default)]` only covers a
/// **missing** key — a `null` against a plain `String`/`u16`/`bool` field fails
/// the whole parse ("invalid type: null, expected a string"). Removing the nulls
/// lets each field fall back to its `Default`, and an `Option` field becomes
/// `None` exactly as before. Non-object values are returned unchanged.
#[cfg(any(feature = "vnc", feature = "rdp-sidecar", feature = "telnet"))]
pub(crate) fn without_null_fields(settings: serde_json::Value) -> serde_json::Value {
    match settings {
        serde_json::Value::Object(mut map) => {
            map.retain(|_, value| !value.is_null());
            serde_json::Value::Object(map)
        }
        other => other,
    }
}

// Paths below are fully qualified rather than imported: both helpers are
// feature-gated, and an ungated `use` would be unused in an `ssh`-only build.

/// The error a connect returns when it is aborted by its cancellation token.
///
/// Deliberately identical to the SSH backend's cancel path
/// (`ssh::auth::connect_and_authenticate_cancellable`), which returns
/// `SessionError::SpawnFailed("Connection cancelled")`. Returning the same
/// variant and message from every backend lets the desktop UI classify a
/// cancelled connect uniformly regardless of connection type
/// (#952).
///
/// Gated to the backends that return it (directly, or via `race_connect`).
/// SSH has its own cancel path, so an `ssh`-only build would otherwise leave
/// this dead and fail per-feature clippy under `-D warnings` (#3318).
#[cfg(any(
    feature = "local-shell",
    feature = "serial",
    feature = "telnet",
    feature = "docker",
    all(feature = "wsl", windows),
    feature = "ftp",
    feature = "mock-remote-desktop",
    feature = "vnc",
    feature = "rdp-sidecar"
))]
pub(crate) fn connect_cancelled() -> crate::errors::SessionError {
    crate::errors::SessionError::SpawnFailed("Connection cancelled".to_string())
}

/// Race an optional cancellation token against a connect future.
///
/// When `cancel` is `None`, `connect` runs to completion unchanged — the
/// non-cancelled path is behavior-identical to awaiting `connect` directly, so
/// the happy path is byte-for-byte what it was before the override existed.
///
/// When the token fires first, `connect` is dropped — which aborts its
/// in-flight, cancel-on-drop awaits (async TCP/TLS/handshake I/O) and runs any
/// RAII / `kill_on_drop` guards it holds — and [`connect_cancelled`] is
/// returned promptly instead of waiting out the connect timeout. `biased`
/// polls the token first, so an *already*-cancelled token short-circuits
/// before `connect` is ever polled: no connect work is started.
///
/// This is only correct for connect steps that register no externally-visible
/// resource until they fully succeed (so dropping one part-way leaks nothing).
/// Multi-step backends that create a durable resource mid-connect (Docker: a
/// started container) race their *pre-resource* steps with this helper but must
/// thread the token through the remaining steps and clean up on cancel, rather
/// than rely on drop.
///
/// Generic over the success type so it wraps both a whole connect
/// (`Result<()>`) and an individual step that yields a value (e.g. a runtime
/// handle).
///
/// Gated to the backends that call it: `telnet` threads its token by hand and
/// `ssh` has its own cancel path, so a telnet- or ssh-only build would otherwise
/// leave this dead and fail per-feature clippy under `-D warnings` (#3318).
#[cfg(any(
    feature = "local-shell",
    feature = "serial",
    feature = "docker",
    all(feature = "wsl", windows),
    feature = "ftp",
    feature = "mock-remote-desktop",
    feature = "vnc",
    feature = "rdp-sidecar"
))]
pub(crate) async fn race_connect<T, F>(
    cancel: Option<tokio_util::sync::CancellationToken>,
    connect: F,
) -> Result<T, crate::errors::SessionError>
where
    F: std::future::Future<Output = Result<T, crate::errors::SessionError>>,
{
    match cancel {
        Some(token) => {
            tokio::select! {
                biased;
                _ = token.cancelled() => Err(connect_cancelled()),
                res = connect => res,
            }
        }
        None => connect.await,
    }
}
