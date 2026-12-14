//! `termihub-rdp-helper` — the RDP sidecar binary (#1747).
//!
//! IronRDP's CredSSP crypto (`picky`/`sspi`) and `russh` pin mutually
//! incompatible RustCrypto pre-releases, and Cargo allows one version per crate
//! per lockfile (#1725). This crate is therefore **excluded from the workspace**
//! (`[workspace].exclude`) and carries its **own `Cargo.lock`**, so IronRDP
//! resolves in a graph with no russh. The desktop (`termihub-core`'s `SidecarRdp`
//! adapter) spawns this binary per RDP session and speaks the framed
//! [`termihub_core::backends::rdp_sidecar::protocol`] IPC over stdio.
//!
//! Lifecycle: read one [`HostMessage::Connect`] (credentials included) from
//! stdin, connect + authenticate, then stream decoded frames / cursor updates
//! out on stdout while applying host input read from stdin. All logging goes to
//! stderr so it never corrupts the binary IPC stream on stdout.

// TOOL-010: enforce the "no `.unwrap()`/`.expect()`/`panic!` in production Rust"
// policy (see `.claude/CLAUDE.md` -> Rust). Denied for non-test builds; test code
// (`#[cfg(test)]` modules and `tests/` crates) is exempt via `not(test)`.
// scripts/internal/check-crate-policy.mjs fails CI if a crate root drops it.
#![cfg_attr(
    not(test),
    deny(clippy::unwrap_used, clippy::expect_used, clippy::panic)
)]

// Compressed rdpsnd audio decoding (#1812): gated to the same platforms as the
// audio sink and its `symphonia` decoder dependency (macOS/Windows/Linux).
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
mod adpcm;
mod audio;
mod cert;
mod channel_limits;
mod clipboard;
mod cliprdr_channel;
mod dib;
mod drive;
mod failure;
mod folder_watch;
mod host_clipboard;
mod host_clipboard_watch;
mod input;
mod keyboard_layout;
mod keymap;
mod monitors;
mod nla;
mod panic_report;
#[cfg(test)]
mod pdu_regression_tests;
mod rdp;
#[cfg(test)]
mod rdpsnd_regression_tests;
mod redirect;
mod resize_gate;
mod sandbox;
#[cfg(test)]
mod session_regression_tests;

use anyhow::{bail, Context, Result};
use termihub_core::backends::rdp_sidecar::protocol::SidecarMessage;
use termihub_core::backends::rdp_sidecar::protocol::{read_message, write_message, HostMessage};
use termihub_core::connection::GraphicalState;

#[tokio::main]
async fn main() {
    // Logs go to stderr; stdout is the binary IPC channel and must stay clean.
    // The desktop pipes stderr into its own log one line at a time (#4320), so
    // each record is one plain line: no colour codes, no timestamp (the
    // desktop stamps it), the level first so the desktop keeps it.
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_ansi(false)
        .without_time()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();
    // A panic becomes one ERROR line the desktop records with its message.
    panic_report::install();

    let code = match run().await {
        Ok(()) => 0,
        Err(e) => {
            // One line (`{:#}` joins the context chain), so the desktop log
            // records the whole reason as a single error entry.
            tracing::error!("rdp sidecar exiting: {e:#}");
            1
        }
    };
    // Exit explicitly instead of returning from `main` (#3609). Returning drops
    // the runtime, which waits for its blocking tasks — and `tokio::io::stdin`
    // keeps one parked in a blocking read of the host pipe for as long as the
    // host holds it open. When the *server* ends the session (logoff, a
    // rejected logon on a TLS-only server, a dropped transport) the sidecar
    // would then linger with its stdout open, so the desktop never saw EOF and
    // the tab never learned the session was gone. Every IPC message is already
    // flushed by `write_message`.
    std::process::exit(code);
}

/// Run one sidecar session: announce `Connecting`, read the host's `Connect`,
/// then drive the RDP session until it ends.
async fn run() -> Result<()> {
    let mut stdin = tokio::io::stdin();
    let mut stdout = tokio::io::stdout();

    write_message(
        &mut stdout,
        &SidecarMessage::State(GraphicalState::Connecting),
    )
    .await
    .context("failed to write initial state")?;

    // The first message must be Connect; its RdpConfig carries the credentials,
    // which is why they arrive over stdin rather than argv/env.
    let cfg = match read_message::<_, HostMessage>(&mut stdin).await {
        Ok(HostMessage::Connect(cfg)) => *cfg,
        Ok(other) => bail!("expected Connect as the first message, got {other:?}"),
        Err(e) => bail!("failed to read Connect message: {e}"),
    };

    if let Err(e) = rdp::run_session(cfg, &mut stdin, &mut stdout).await {
        // Surface the failure to the host, then exit non-zero. The typed
        // `Failure` (auth vs connect, #3390) goes first so a current desktop
        // records the reason before the terminal `Error`; an older desktop
        // cannot decode it and ends the session exactly as the `Error` would.
        // A refused security negotiation also names the server's failure
        // code (#7108).
        let message = failure::failure_message(&e);
        let failure = SidecarMessage::Failure {
            kind: failure::classify(&e),
            message: message.clone(),
        };
        let _ = write_message(&mut stdout, &failure).await;
        let _ = write_message(&mut stdout, &SidecarMessage::Error(message)).await;
        return Err(e);
    }

    Ok(())
}
