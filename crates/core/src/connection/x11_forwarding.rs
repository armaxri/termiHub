//! How X11 forwarding runs for an open session (#5586).
//!
//! An SSH session with X11 forwarding on asks the server with `x11-req`
//! first, and falls back to a `tcpip-forward` listener plus typed `DISPLAY`
//! setup when the server does not accept it and the connection opted in to
//! that fallback (#5570, #7752). This records which of
//! those the session ended up with, so the UI can say so after the connect.

use serde::{Deserialize, Serialize};

/// Which way X11 forwarding runs for a session with it turned on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum X11ForwardingMode {
    /// The server accepted `x11-req`: it set `DISPLAY` itself and nothing was
    /// typed into the shell.
    ServerForwarded,
    /// The server refused `x11-req` (e.g. `X11Forwarding no`), so `DISPLAY`
    /// is set by the typed fallback.
    FallbackRefused,
    /// The server did not answer `x11-req` in time, so `DISPLAY` is set by
    /// the typed fallback.
    FallbackNoReply,
    /// X11 forwarding is on but could not be set up (no local X server, the
    /// server refused it with the fallback off, or the fallback failed). The
    /// session runs without it.
    Failed,
}

/// Why X11 forwarding is not active for a session, or why it fell back to
/// the typed setup (#5601). A fixed set with no free text, so a reason never
/// carries a path, a cookie or other secret; the UI maps each to its copy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum X11ForwardingReason {
    /// No local X server was found or could be started: no X11.
    NoLocalXServer,
    /// The server refused `x11-req`; the typed fallback runs.
    ServerRefused,
    /// The server did not answer `x11-req`; the typed fallback runs.
    ServerNoReply,
    /// Untrusted forwarding is on, but the local X server has no SECURITY
    /// extension (XQuartz, VcXsrv): no X11.
    UntrustedNoSecurityExtension,
    /// Untrusted forwarding is on, but no `xauth` program was found: no X11.
    UntrustedXauthMissing,
    /// Untrusted forwarding is on, but `xauth` failed (or the local display
    /// cannot be named for it): no X11.
    UntrustedXauthFailed,
    /// The server did not accept `x11-req` and the typed fallback could not
    /// start either: no X11.
    FallbackFailed,
    /// The server did not accept `x11-req`, and the connection has not opted
    /// in to the `tcpip-forward` fallback (#7752): no X11.
    FallbackOff,
}
