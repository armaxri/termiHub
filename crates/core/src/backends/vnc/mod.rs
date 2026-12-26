//! VNC (RFB) graphical remote-desktop backend.
//!
//! Implements the protocol-agnostic [`GraphicalBackend`] trait (#1680) over the
//! RFB wire protocol using the `vnc-rs` client. Decode happens here, in Rust:
//! the backend negotiates the connection, decodes framebuffer updates into the
//! shared [`FrameUpdate`] / [`CursorUpdate`] stream, translates the shared
//! [`InputEvent`]s into RFB `KeyEvent` / `PointerEvent`, and bridges the
//! clipboard via RFB `ServerCutText` / `ClientCutText` — or, when the server
//! supports it, the Extended Clipboard (UTF-8 text and `dib` images, #3472;
//! see `clipboard`). Everything the user
//! touches — canvas, toolbar, overlays, input, clipboard, scaling — belongs to
//! the shared layer and is untouched here; this module is the wire adapter only.
//!
//! It drops in beside the mock (#1680) and the coming RDP backend (#1682) under
//! the same trait: a new `backends/vnc/` module, a schema, and one additive
//! registry `register(...)` call — no shared match arm, no editor switch.

mod budget;
mod clipboard;
mod config;
mod desktop_size;
mod frame;
mod jpeg;
mod keymap;
mod pixel;
mod tunnel;

pub use config::{vnc_settings_schema, VncConfig, VNC_BASE_PORT};

use crate::util::quote_name::quote_name;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex as StdMutex};

use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;
use tracing::{debug, warn};
use vnc::{
    ClientKeyEvent, ClientMouseEvent, TlsVerify, VencryptConfig, VncConnector, VncEncoding,
    VncError, VncEvent, VncVersion, X11Event,
};

use crate::backends::ssh::handler::SshSession;
use crate::connection::clipboard_dib::image_to_dib;
use crate::connection::graphical_files::is_same_host;
use crate::connection::{
    AuthKind, Capabilities, ClipboardImage, ClipboardTextReceiver, ConnectionType, CursorReceiver,
    CursorShape, CursorUpdate, DirtyRect, FrameReceiver, FrameUpdate, GraphicalBackend,
    GraphicalCapabilities, InputEvent, MonitorLayout, MonitorRect, MultiMonitorCapability,
    OutputReceiver, SettingsSchema,
};
use crate::connection::{FileChannelPolicy, FileSideChannel, FileSideChannelKind};
use crate::errors::{ConnectFailureKind, SessionError};
use crate::files::FileBrowser;
use crate::monitoring::MonitoringProvider;

use budget::{ByteBudgetSender, MAX_QUEUED_CURSOR_BYTES, MAX_QUEUED_FRAME_BYTES};
use clipboard::VncClipboard;
use desktop_size::{DesktopSize, ResizeOutcome};
use frame::FrameShadow;
use pixel::PixelConverter;

/// Bounded channel depth for frames / cursor updates (backpressure).
const CHANNEL_DEPTH: usize = 16;

/// How often the driver polls decoded events and drives incremental refreshes.
const POLL_INTERVAL: std::time::Duration = std::time::Duration::from_millis(30);

/// Shared, interior-mutable state touched by both the driver task and the
/// `GraphicalBackend` command methods.
struct VncShared {
    /// The mirrored remote clipboard (text and, via the Extended Clipboard,
    /// images — #3472), surfaced via `get_clipboard` / `get_clipboard_image`.
    clipboard: VncClipboard,
    /// Last pointer X/Y (framebuffer pixels), so a server cursor-shape update can
    /// be positioned even though RFB carries no server cursor *position*.
    ptr_x: AtomicU32,
    ptr_y: AtomicU32,
    /// Suppress input when the session is view-only.
    view_only: bool,
    /// Whether server cursor shapes are rendered.
    show_remote_cursor: bool,
    /// Converts `RawImage` pixels from the negotiated RFB pixel format (32-bit
    /// RGBA or 16-bit high color, #3464) into the shared RGBA frame contract.
    pixels: PixelConverter,
    /// The typed reason the session ended because the server sent data this
    /// client cannot handle (#3479), surfaced through
    /// [`GraphicalBackend::fatal_error`]. Recorded by the driver **before** it
    /// drops the frame sender, so it is set by the time the supervisor sees the
    /// stream close. `None` for a transport drop or a user disconnect.
    failure: StdMutex<Option<String>>,
    /// Remote-resolution negotiation (ExtendedDesktopSize, #3463), touched by
    /// the driver (layout events) and [`GraphicalBackend::resize`].
    desktop: StdMutex<DesktopSize>,
    /// The keysym each held key was pressed with, so its release sends the
    /// same keysym even when the layout character changed in between (#6929).
    held_keys: StdMutex<keymap::HeldKeysyms>,
}

impl VncShared {
    /// Feed a decoded event to the remote-resolution state; returns the
    /// `SetDesktopSize` it made due, if any (#3463).
    fn desktop_event(&self, event: &VncEvent) -> Option<X11Event> {
        let mut desktop = self.desktop.lock().ok()?;
        desktop
            .on_event(event, std::time::Instant::now())
            .map(X11Event::SetDesktopSize)
    }

    /// A dynamic resize request from the frontend (#3463).
    fn desktop_request(&self, width: u16, height: u16) -> ResizeOutcome {
        match self.desktop.lock() {
            Ok(mut desktop) => desktop.request(width, height, std::time::Instant::now()),
            Err(_) => ResizeOutcome::default(),
        }
    }

    /// The server's reported screens, when it has more than one (#3696).
    fn desktop_screens(&self) -> Vec<MonitorRect> {
        self.desktop
            .lock()
            .map(|desktop| desktop.screens())
            .unwrap_or_default()
    }

    /// A runtime monitor-layout change (#3696): the `SetDesktopSize` to send,
    /// or the reason the server's layout is kept.
    fn desktop_set_monitors(&self, layout: MonitorLayout) -> Result<Option<X11Event>, String> {
        let mut desktop = self
            .desktop
            .lock()
            .map_err(|_| "VNC desktop state unavailable".to_string())?;
        desktop
            .set_monitors(layout, std::time::Instant::now())
            .map(|request| request.map(X11Event::SetDesktopSize))
    }

    fn supports_dynamic_resize(&self) -> bool {
        self.desktop
            .lock()
            .is_ok_and(|desktop| desktop.supports_dynamic_resize())
    }

    /// Record the first fatal reason; later ones are consequences of it.
    fn record_failure(&self, message: String) {
        if let Ok(mut slot) = self.failure.lock() {
            slot.get_or_insert(message);
        }
    }

    /// The recorded reason as the shared typed error.
    fn fatal_error(&self) -> Option<SessionError> {
        let guard = self.failure.lock().ok()?;
        guard.clone().map(SessionError::ProtocolError)
    }
}

/// Live runtime of a connected VNC session.
struct VncRuntime {
    /// A clone of the RFB client for sending input / clipboard (methods take `&self`).
    client: vnc::VncClient,
    shared: Arc<VncShared>,
    cancel: CancellationToken,
    /// SSH tunnel kept alive for the session lifetime, if the transport uses one.
    tunnel: Option<tunnel::SshTunnel>,
    /// The file-transfer side channel the tunnel offers (#4191): `Some` only
    /// with a tunnel, the connection's File Transfer opt-in, and not view-only.
    file_channel: Option<FileSideChannel>,
    /// The filesystem the tunnel's server is (#5439), from the config it
    /// dialled: `Some` exactly when there is a tunnel.
    tunnel_identity: Option<crate::files::shared_fs::FilesystemIdentity>,
}

/// VNC/RFB graphical remote-desktop connection.
pub struct Vnc {
    runtime: Option<Arc<VncRuntime>>,
    frame_rx: StdMutex<Option<FrameReceiver>>,
    cursor_rx: StdMutex<Option<CursorReceiver>>,
    task: Option<JoinHandle<()>>,
}

impl Vnc {
    /// Create a new, disconnected VNC backend.
    pub fn new() -> Self {
        Self {
            runtime: None,
            frame_rx: StdMutex::new(None),
            cursor_rx: StdMutex::new(None),
            task: None,
        }
    }
}

impl Default for Vnc {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for Vnc {
    fn drop(&mut self) {
        if let Some(rt) = &self.runtime {
            rt.cancel.cancel();
        }
        if let Some(task) = self.task.take() {
            task.abort();
        }
    }
}

/// Translate a DOM `MouseEvent.buttons` bitmask (bit0 left, bit1 right, bit2
/// middle) into an RFB pointer button mask (RFC 6143 §7.5.5: bit0 button1/left,
/// bit1 button2/middle, bit2 button3/right).
fn dom_buttons_to_rfb(buttons: u8) -> u8 {
    let mut rfb = 0u8;
    if buttons & 0b001 != 0 {
        rfb |= 1 << 0; // left → button 1
    }
    if buttons & 0b010 != 0 {
        rfb |= 1 << 2; // DOM right → button 3
    }
    if buttons & 0b100 != 0 {
        rfb |= 1 << 1; // DOM middle → button 2
    }
    rfb
}

/// Encode the chosen client encodings for `cfg`, honoring the raw/ZRLE
/// preference and whether the remote cursor is wanted. `Raw` is always included
/// (RFC requirement); `DesktopSizePseudo` lets the server announce resolution
/// changes. `ExtendedDesktopSizePseudo` is added only for the dynamic and fixed
/// resolution modes (#3463), so the default server mode negotiates exactly as
/// before.
///
/// `Tight` is advertised ahead of ZRLE when compression is wanted — it is the
/// most bandwidth-efficient common encoding, and its photographic sub-rects
/// arrive as JPEG, decoded via [`jpeg::decode_jpeg_rgba`] into the shared frame
/// stream (#1715). It is omitted under a raw preference so "Raw" stays truly
/// uncompressed. A lossy quality choice adds the Tight JPEG-quality and
/// compression-level pseudo-encodings (#3464); lossless sends neither, so the
/// server never switches to JPEG.
fn encodings_for(cfg: &VncConfig) -> Vec<VncEncoding> {
    let mut encs = Vec::new();
    if !cfg.prefers_raw() {
        encs.push(VncEncoding::Tight);
        encs.push(VncEncoding::Zrle);
        if let Some((jpeg, compress)) = cfg.tight_levels() {
            encs.push(VncEncoding::TightJpegQuality(jpeg));
            encs.push(VncEncoding::TightCompressLevel(compress));
        }
    }
    encs.push(VncEncoding::CopyRect);
    encs.push(VncEncoding::Raw);
    if cfg.show_remote_cursor {
        encs.push(VncEncoding::CursorPseudo);
    }
    encs.push(VncEncoding::DesktopSizePseudo);
    if cfg.desktop_size().negotiates_layout() {
        encs.push(VncEncoding::ExtendedDesktopSizePseudo);
    }
    // UTF-8 text and `dib` images through the Extended Clipboard (#3472); a
    // server without it ignores the number and the legacy clipboard stays.
    encs.push(VncEncoding::ExtendedClipboardPseudo { images: true });
    encs
}

impl Vnc {
    /// Send a protocol-agnostic input event to the remote, translated to RFB.
    async fn forward_input(rt: &VncRuntime, event: InputEvent) -> Result<(), SessionError> {
        if rt.shared.view_only {
            return Ok(());
        }
        match event {
            InputEvent::Key {
                code,
                pressed,
                keysym,
            } => {
                let keysym = rt
                    .shared
                    .held_keys
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .resolve(&code, pressed, keysym);
                if let Some(keysym) = keysym {
                    rt.client
                        .input(X11Event::KeyEvent(ClientKeyEvent {
                            keycode: keysym,
                            down: pressed,
                        }))
                        .await
                        .map_err(map_vnc_err)?;
                }
            }
            InputEvent::Pointer { x, y, buttons } => {
                rt.shared.ptr_x.store(x, Ordering::Relaxed);
                rt.shared.ptr_y.store(y, Ordering::Relaxed);
                rt.client
                    .input(X11Event::PointerEvent(ClientMouseEvent {
                        position_x: x as u16,
                        position_y: y as u16,
                        bottons: dom_buttons_to_rfb(buttons),
                    }))
                    .await
                    .map_err(map_vnc_err)?;
            }
            InputEvent::Wheel {
                x,
                y,
                delta_x: _,
                delta_y,
            } => {
                rt.shared.ptr_x.store(x, Ordering::Relaxed);
                rt.shared.ptr_y.store(y, Ordering::Relaxed);
                // RFB models the wheel as button 4 (up) / button 5 (down):
                // a press followed immediately by a release.
                if delta_y != 0.0 {
                    let bit = if delta_y < 0.0 { 1 << 3 } else { 1 << 4 };
                    let (px, py) = (x as u16, y as u16);
                    rt.client
                        .input(X11Event::PointerEvent(ClientMouseEvent {
                            position_x: px,
                            position_y: py,
                            bottons: bit,
                        }))
                        .await
                        .map_err(map_vnc_err)?;
                    rt.client
                        .input(X11Event::PointerEvent(ClientMouseEvent {
                            position_x: px,
                            position_y: py,
                            bottons: 0,
                        }))
                        .await
                        .map_err(map_vnc_err)?;
                }
            }
        }
        Ok(())
    }
}

/// Build the [`VencryptConfig`] the connector uses when the server offers
/// VeNCrypt (security type 19), resolving the TLS verification mode from `cfg`.
///
/// For the `"ca"` mode the PEM bundle is read from disk here so a bad path fails
/// with an actionable [`SessionError`] before the connection is attempted.
/// The SSH file side channel a connected VNC session offers (#4191): only with
/// an SSH tunnel up, the File Transfer opt-in on, and not view-only. The file
/// host is the SSH host the forward runs on — the innermost jump host (#9101,
/// #9244), or the old tunnel's gateway; it is the desktop host when the VNC
/// target, as seen from that host, is loopback or that host itself.
fn tunnel_file_channel(cfg: &VncConfig, has_tunnel: bool) -> Option<FileSideChannel> {
    let policy = FileChannelPolicy {
        file_transfer: cfg.file_transfer,
        view_only: cfg.view_only,
        not_offered: false,
    };
    if !has_tunnel || policy.refusal().is_some() {
        return None;
    }
    let (host, user) = cfg.file_route_endpoint();
    Some(FileSideChannel {
        kind: FileSideChannelKind::Ssh,
        same_host: is_same_host(&cfg.host, &host),
        host,
        user,
        linked_connection: None,
    })
}

async fn build_vencrypt_config(cfg: &VncConfig) -> Result<VencryptConfig, SessionError> {
    let verify = match cfg.tls_verify_mode() {
        "insecure" => TlsVerify::Insecure,
        "ca" => {
            let path = cfg
                .tls_ca_path
                .as_deref()
                .map(str::trim)
                .filter(|p| !p.is_empty())
                .ok_or_else(|| {
                    SessionError::InvalidConfig(
                        "VNC TLS verification is set to a custom CA but no CA bundle path was \
                         provided"
                            .to_string(),
                    )
                })?;
            let pem = tokio::fs::read(path).await.map_err(|e| {
                SessionError::InvalidConfig(format!(
                    "failed to read VNC TLS CA bundle {path}: {e}",
                    path = quote_name(&path)
                ))
            })?;
            TlsVerify::CaPem(pem)
        }
        _ => TlsVerify::Roots,
    };
    Ok(VencryptConfig {
        username: cfg.username.clone(),
        server_name: cfg
            .tls_server_name
            .clone()
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| cfg.host.clone()),
        verify,
    })
}

/// Map a `vnc-rs` error to a [`SessionError`], distinguishing auth rejection,
/// TLS failures and unsupported security types so the message is actionable
/// (#6590).
fn map_vnc_err(e: VncError) -> SessionError {
    match e {
        // Typed, so the graphical manager never auto-reconnects into a
        // credential rejection (#3364).
        VncError::WrongPassword => SessionError::AuthFailed,
        // RFB 3.8 says why it rejected the password ("password check failed!"),
        // also when none was sent: an auth failure, so the tab asks for the
        // password instead of showing a generic error (#6566).
        VncError::AuthRejected(reason) => {
            tracing::info!(%reason, "VNC server rejected the password");
            SessionError::AuthFailed
        }
        VncError::NoPassword => SessionError::InvalidConfig(
            "VNC server requires a password but none was provided".to_string(),
        ),
        // A TLS (VeNCrypt) handshake or certificate verification failure, or
        // an unusable CA bundle: the fix is in the connection's TLS settings
        // (#6590). The library's text stays as the detail.
        VncError::Tls(detail) => SessionError::classified(ConnectFailureKind::TlsFailed, detail),
        // The server offers no security type (or VeNCrypt version / sub-type)
        // this client supports (#6590): the fix is on the server.
        VncError::UnsupportedSecurity(detail) => {
            SessionError::classified(ConnectFailureKind::SecurityUnsupported, detail)
        }
        VncError::InvalidSecurityTyep(kind) => SessionError::classified(
            ConnectFailureKind::SecurityUnsupported,
            format!("the server chose unknown security type {kind}"),
        ),
        other => SessionError::SpawnFailed(format!("VNC error: {other}")),
    }
}

/// Lead-in of every user-facing VNC protocol-error message (#3479).
const PROTOCOL_ERROR_PREFIX: &str = "The VNC server sent data termiHub can't handle";

/// Classify an error that ended a running VNC session (#3479).
///
/// Returns the user-facing reason for a **server protocol failure** — data the
/// server sent that this client cannot handle — or `None` for a transport-level
/// end (connection reset, EOF, TLS/transport errors, a closed client), which
/// stays an ordinary, retryable drop. A protocol failure is terminal: the
/// supervisor does not auto-reconnect into it, because a re-dial would most
/// likely meet the same server behaviour again.
fn protocol_failure_reason(e: &VncError) -> Option<String> {
    let detail = match e {
        VncError::Protocol(msg) => msg.clone(),
        VncError::UnsupportedEncoding(encoding) => format!("unsupported encoding {encoding}"),
        VncError::WrongPixelFormat => "unsupported pixel format".to_string(),
        VncError::InvalidImageData => "image data that cannot be decoded".to_string(),
        VncError::WrongServerMessage => "an unknown server message".to_string(),
        VncError::InvalidSecurityTyep(kind) => format!("unknown security type {kind}"),
        VncError::Internal(msg) => return Some(internal_failure_reason(msg)),
        _ => return None,
    };
    Some(format!("{PROTOCOL_ERROR_PREFIX}: {detail}"))
}

/// The user-facing reason for a caught panic in the VNC client or driver
/// (#3473 / #3479). Treated like a protocol failure: terminal, no auto-retry.
fn internal_failure_reason(detail: &str) -> String {
    format!("The VNC session ended because of an internal client error: {detail}")
}

/// The driver task: polls decoded RFB events, maintains the shadow framebuffer,
/// emits shared frame/cursor updates, mirrors the clipboard, and drives
/// incremental framebuffer-update requests. Ends when cancelled or on RFB error.
async fn drive(
    client: vnc::VncClient,
    shared: Arc<VncShared>,
    cancel: CancellationToken,
    frame_tx: mpsc::Sender<FrameUpdate>,
    cursor_tx: mpsc::Sender<CursorUpdate>,
) {
    let mut shadow = FrameShadow::new();
    // #3511: bound the channels to the frame pump by bytes, not only by count.
    let mut frame_tx = ByteBudgetSender::new(frame_tx, MAX_QUEUED_FRAME_BYTES);
    let mut cursor_tx = ByteBudgetSender::new(cursor_tx, MAX_QUEUED_CURSOR_BYTES);
    // Prime the first full frame.
    if client.input(X11Event::FullRefresh).await.is_err() {
        return;
    }
    let mut request_outstanding = true;

    let mut ticker = tokio::time::interval(POLL_INTERVAL);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    loop {
        tokio::select! {
            _ = cancel.cancelled() => break,
            _ = ticker.tick() => {
                let mut got_event = false;
                let mut full_refresh = false;
                loop {
                    match client.poll_event().await {
                        Ok(Some(event)) => {
                            got_event = true;
                            // #3463: a changed framebuffer is undefined until the
                            // server repaints it, so ask for a full update.
                            full_refresh |= resizes_shadow(&event, &shadow);
                            if let Some(request) = shared.desktop_event(&event) {
                                if let Err(e) = client.input(request).await {
                                    warn!(error = %e, "vnc SetDesktopSize not sent");
                                }
                            }
                            if !handle_event(event, &mut shadow, &shared, &mut frame_tx, &mut cursor_tx).await {
                                return; // channel closed downstream — session gone
                            }
                        }
                        Ok(None) => break,
                        Err(e) => {
                            debug!(error = %e, "vnc session ended");
                            if let Some(reason) = protocol_failure_reason(&e) {
                                shared.record_failure(reason);
                            }
                            return;
                        }
                    }
                }
                // Keep exactly one incremental request outstanding: refill it
                // once the previous one has been answered, so an idle desktop
                // doesn't pile up requests and input stays responsive.
                if got_event {
                    request_outstanding = false;
                }
                if full_refresh {
                    if client.input(X11Event::FullRefresh).await.is_err() {
                        return;
                    }
                    request_outstanding = true;
                }
                if !request_outstanding {
                    if client.input(X11Event::Refresh).await.is_err() {
                        return;
                    }
                    request_outstanding = true;
                }
            }
        }
    }
}

/// Whether `event` changes the size of an already-sized shadow framebuffer
/// (#3463). The first `SetResolution` (from `ServerInit`) is not a change: the
/// driver primes that frame itself.
fn resizes_shadow(event: &VncEvent, shadow: &FrameShadow) -> bool {
    match event {
        VncEvent::SetResolution(screen) => {
            let size = (u32::from(screen.width), u32::from(screen.height));
            shadow.width() != 0 && size != (shadow.width(), shadow.height())
        }
        _ => false,
    }
}

/// Poll a future inside [`std::panic::catch_unwind`], turning a panic into an
/// `Err` carrying the panic message (#3473).
struct CatchUnwind<F>(std::pin::Pin<Box<F>>);

impl<F: std::future::Future> std::future::Future for CatchUnwind<F> {
    type Output = Result<F::Output, String>;

    fn poll(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Self::Output> {
        let inner = self.0.as_mut();
        match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| inner.poll(cx))) {
            Ok(std::task::Poll::Pending) => std::task::Poll::Pending,
            Ok(std::task::Poll::Ready(out)) => std::task::Poll::Ready(Ok(out)),
            Err(panic) => {
                let msg = panic
                    .downcast_ref::<&str>()
                    .map(|s| (*s).to_string())
                    .or_else(|| panic.downcast_ref::<String>().cloned())
                    .unwrap_or_else(|| "unknown panic".to_string());
                std::task::Poll::Ready(Err(msg))
            }
        }
    }
}

/// Task boundary for the VNC driver (#3473, belt-and-braces): the vendored
/// client no longer panics on server input, but if anything in the driver ever
/// does, contain it here and end the session cleanly. Unwinding drops the
/// frame/cursor senders, so the graphical manager sees the stream close; the
/// panic is recorded on `shared` as the session's typed fatal reason (#3479),
/// so the session rests in `Disconnected` with that message and no auto-retry.
async fn drive_guarded<F: std::future::Future<Output = ()>>(shared: Arc<VncShared>, driver: F) {
    if let Err(msg) = CatchUnwind(Box::pin(driver)).await {
        warn!(panic = %msg, "vnc driver panicked — session ended");
        shared.record_failure(internal_failure_reason(&msg));
    }
}

/// Decode a Tight JPEG sub-rect at `(x, y)`, blit it into the shadow, and return
/// the [`DirtyRect`] to emit downstream — or `None` when the JPEG is malformed or
/// lands out of bounds, in which case it is logged and dropped so a bad update
/// never corrupts the shadow (mirroring how Raw handles a size mismatch).
///
/// The decoded pixel dimensions are authoritative for the blit; a full frame
/// arriving before any resolution event grows the shadow to fit, exactly as the
/// Raw path does.
///
/// The JPEG is still decoded here even though the desktop webview can decode it
/// itself (#4424): the shadow framebuffer must hold real pixels so a later
/// CopyRect that reads this region resolves correctly, and an RGBA-only
/// subscriber (or a webview whose decode failed) needs the decoded rect. The
/// compressed bytes ride along in [`DirtyRect::jpeg`] so the IPC hop can send
/// them instead of the ~10x larger RGBA.
fn jpeg_dirty_rect(shadow: &mut FrameShadow, x: u32, y: u32, jpeg: Vec<u8>) -> Option<DirtyRect> {
    let decoded = match jpeg::decode_jpeg_rgba(&jpeg) {
        Ok(d) => d,
        Err(e) => {
            warn!(error = %e, "vnc tight jpeg decode failed — dropped");
            return None;
        }
    };
    let (w, h) = (decoded.width, decoded.height);
    if shadow.width() == 0 || shadow.height() == 0 {
        shadow.resize(x + w, y + h);
    }
    if !shadow.blit(x, y, w, h, &decoded.rgba) {
        warn!(x, y, w, h, "vnc tight jpeg rect out of bounds — dropped");
        return None;
    }
    Some(DirtyRect {
        x,
        y,
        width: w,
        height: h,
        data: decoded.rgba,
        jpeg: Some(jpeg),
    })
}

/// Handle one decoded RFB event. Returns `false` if a downstream channel closed
/// (the session should end).
async fn handle_event(
    event: VncEvent,
    shadow: &mut FrameShadow,
    shared: &VncShared,
    frame_tx: &mut ByteBudgetSender<FrameUpdate>,
    cursor_tx: &mut ByteBudgetSender<CursorUpdate>,
) -> bool {
    match event {
        VncEvent::SetResolution(screen) => {
            shadow.resize(screen.width as u32, screen.height as u32);
            // Resize the canvas; the server repaints on the next request.
            frame_tx
                .send(FrameUpdate {
                    width: shadow.width(),
                    height: shadow.height(),
                    rects: Vec::new(),
                })
                .await
        }
        VncEvent::RawImage(rect, data) => {
            let (x, y, w, h) = (
                rect.x as u32,
                rect.y as u32,
                rect.width as u32,
                rect.height as u32,
            );
            // Cope with a full frame arriving before any resolution event.
            if shadow.width() == 0 || shadow.height() == 0 {
                shadow.resize(x + w, y + h);
            }
            let len = data.len();
            // Negotiated-format pixels → the shared RGBA contract (#3464).
            let Some(data) = shared.pixels.to_rgba(data, (w as usize) * (h as usize)) else {
                warn!(w, h, len, "vnc raw image size mismatch — dropped");
                return true;
            };
            shadow.blit(x, y, w, h, &data);
            frame_tx
                .send(FrameUpdate {
                    width: shadow.width(),
                    height: shadow.height(),
                    rects: vec![DirtyRect {
                        x,
                        y,
                        width: w,
                        height: h,
                        data,
                        jpeg: None,
                    }],
                })
                .await
        }
        VncEvent::Copy(dst, src) => {
            let (w, h) = (dst.width as u32, dst.height as u32);
            if !shadow.copy_rect(dst.x as u32, dst.y as u32, src.x as u32, src.y as u32, w, h) {
                return true;
            }
            let Some(data) = shadow.extract(dst.x as u32, dst.y as u32, w, h) else {
                return true;
            };
            frame_tx
                .send(FrameUpdate {
                    width: shadow.width(),
                    height: shadow.height(),
                    rects: vec![DirtyRect {
                        x: dst.x as u32,
                        y: dst.y as u32,
                        width: w,
                        height: h,
                        data,
                        jpeg: None,
                    }],
                })
                .await
        }
        VncEvent::SetCursor(rect, data) => {
            if !shared.show_remote_cursor {
                return true;
            }
            let (w, h) = (rect.width as u32, rect.height as u32);
            let shape = if w == 0 || h == 0 || data.len() != (w as usize) * (h as usize) * 4 {
                None // empty / malformed cursor → hide
            } else {
                Some(CursorShape {
                    width: w,
                    height: h,
                    hotspot_x: rect.x as u32,
                    hotspot_y: rect.y as u32,
                    data,
                })
            };
            cursor_tx
                .send(CursorUpdate {
                    x: shared.ptr_x.load(Ordering::Relaxed),
                    y: shared.ptr_y.load(Ordering::Relaxed),
                    visible: shape.is_some(),
                    shape,
                })
                .await
        }
        VncEvent::JpegImage(rect, data) => {
            // Tight's photographic sub-rect: a self-describing JPEG independent of
            // the negotiated RFB pixel format. Decode to RGBA, fold into the
            // shadow, and emit a dirty-rect like any other encoding.
            let Some(dirty) = jpeg_dirty_rect(shadow, rect.x as u32, rect.y as u32, data) else {
                return true; // malformed / out of bounds — already logged, dropped
            };
            frame_tx
                .send(FrameUpdate {
                    width: shadow.width(),
                    height: shadow.height(),
                    rects: vec![dirty],
                })
                .await
        }
        VncEvent::Text(_) | VncEvent::ClipboardCapabilities(_) | VncEvent::ClipboardDib(_) => {
            shared.clipboard.on_event(&event).await
        }
        VncEvent::Error(err) => {
            match protocol_failure_reason(&err) {
                Some(reason) => {
                    warn!(error = %err, "vnc protocol error — session ended");
                    shared.record_failure(reason);
                }
                None => debug!(error = %err, "vnc transport error — session ended"),
            }
            false
        }
        // Bell, SetPixelFormat — no shared surface to route to; safely ignored.
        _ => true,
    }
}

#[async_trait::async_trait]
impl ConnectionType for Vnc {
    fn type_id(&self) -> &str {
        "vnc"
    }

    fn display_name(&self) -> &str {
        "VNC"
    }

    fn settings_schema(&self) -> SettingsSchema {
        vnc_settings_schema()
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
        let cfg = VncConfig::from_settings(settings)
            .map_err(|e| SessionError::InvalidConfig(format!("Invalid VNC settings: {e}")))?;
        if cfg.host.is_empty() {
            return Err(SessionError::InvalidConfig(
                "VNC host is required".to_string(),
            ));
        }

        // Establish transport (direct TCP or SSH tunnel).
        let (stream, tunnel) = tunnel::connect_transport(&cfg).await?;

        // Resolve VeNCrypt TLS verification (auto-negotiated when the server
        // offers security type 19; falls back to VncAuth/None otherwise).
        let vencrypt = build_vencrypt_config(&cfg).await?;

        // Negotiate RFB in the chosen pixel format (32-bit RGBA, which the
        // shared canvas blits directly, or 16-bit high color, expanded to RGBA
        // by the pixel converter — #3464).
        let pixel_format = cfg.pixel_format();
        let pixels = PixelConverter::new(pixel_format).map_err(SessionError::InvalidConfig)?;
        let password = cfg.password.clone();
        let client = VncConnector::new(stream)
            .set_version(VncVersion::RFB38)
            .set_auth_method(async move { Ok::<_, VncError>(password) })
            .set_pixel_format(pixel_format)
            .allow_shared(true)
            .set_vencrypt(vencrypt);
        let client = encodings_for(&cfg)
            .into_iter()
            .fold(client, |c, enc| c.add_encoding(enc));
        let client = client
            .build()
            .map_err(map_vnc_err)?
            .try_start()
            .await
            .map_err(map_vnc_err)?
            .finish()
            .map_err(map_vnc_err)?;

        let shared = Arc::new(VncShared {
            clipboard: VncClipboard::default(),
            ptr_x: AtomicU32::new(0),
            ptr_y: AtomicU32::new(0),
            view_only: cfg.view_only,
            show_remote_cursor: cfg.show_remote_cursor,
            pixels,
            failure: StdMutex::new(None),
            desktop: StdMutex::new(cfg.desktop_size()),
            held_keys: StdMutex::default(),
        });
        let cancel = CancellationToken::new();
        let (frame_tx, frame_rx) = mpsc::channel(CHANNEL_DEPTH);
        let (cursor_tx, cursor_rx) = mpsc::channel(CHANNEL_DEPTH);

        let task = tokio::spawn(drive_guarded(
            shared.clone(),
            drive(
                client.clone(),
                shared.clone(),
                cancel.clone(),
                frame_tx,
                cursor_tx,
            ),
        ));

        self.frame_rx = StdMutex::new(Some(frame_rx));
        self.cursor_rx = StdMutex::new(Some(cursor_rx));
        self.runtime = Some(Arc::new(VncRuntime {
            client,
            shared,
            cancel,
            file_channel: tunnel_file_channel(&cfg, tunnel.is_some()),
            tunnel_identity: tunnel.is_some().then(|| {
                crate::files::shared_fs::FilesystemIdentity::ssh(&cfg.tunnel_ssh_config())
            }),
            tunnel,
        }));
        self.task = Some(task);
        Ok(())
    }

    /// Connect, aborting transport setup (direct TCP or SSH tunnel), VeNCrypt
    /// TLS negotiation and RFB handshake promptly when `cancel` fires instead
    /// of waiting them out. Nothing is stored on `self` until
    /// [`connect`](Self::connect) fully succeeds, and the transport/tunnel are
    /// held in locals whose `Drop` tears them down, so dropping the in-flight
    /// connect on cancel leaks nothing.
    async fn connect_cancellable(
        &mut self,
        settings: serde_json::Value,
        cancel: Option<CancellationToken>,
    ) -> Result<(), SessionError> {
        super::race_connect(cancel, self.connect(settings)).await
    }

    async fn disconnect(&mut self) -> Result<(), SessionError> {
        if let Some(rt) = self.runtime.take() {
            rt.cancel.cancel();
            let _ = rt.client.close().await;
        }
        if let Some(task) = self.task.take() {
            task.abort();
        }
        self.frame_rx = StdMutex::new(None);
        self.cursor_rx = StdMutex::new(None);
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
impl GraphicalBackend for Vnc {
    fn graphical_capabilities(&self) -> GraphicalCapabilities {
        GraphicalCapabilities {
            // VeNCrypt adds username+password (Plain sub-auth); the connector
            // negotiates it automatically when the server offers security type 19.
            auth_kinds: vec![
                AuthKind::None,
                AuthKind::Password,
                AuthKind::UsernamePassword,
            ],
            // Dynamic mode on a server that has not refused or lacked RFB
            // ExtendedDesktopSize (#3463); otherwise the frontend scales.
            supports_dynamic_resize: self
                .runtime
                .as_ref()
                .is_some_and(|rt| rt.shared.supports_dynamic_resize()),
            supports_clipboard: true,
            // Images need the RFB Extended Clipboard with `dib`, which only
            // some servers announce (#3472); the standard clipboard is text.
            supports_clipboard_image: self
                .runtime
                .as_ref()
                .is_some_and(|rt| rt.shared.clipboard.images_supported()),
            view_only_capable: true,
            // A multi-screen SetDesktopSize (RFB ExtendedDesktopSize), honored
            // only by servers that support it (#3696).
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
            return Err(SessionError::NotRunning("vnc not connected".to_string()));
        };
        Self::forward_input(rt, event).await
    }

    /// Follow the tab in the dynamic resolution mode through RFB
    /// `SetDesktopSize` (#3463); a no-op in the server and fixed modes. A
    /// server without ExtendedDesktopSize, or one that refused a request, is
    /// reported as an error so the frontend can tell the user it scales
    /// locally instead; the session itself continues unchanged.
    async fn resize(&self, width_px: u16, height_px: u16) -> Result<(), SessionError> {
        let Some(rt) = &self.runtime else {
            return Err(SessionError::NotRunning("vnc not connected".to_string()));
        };
        let outcome = rt.shared.desktop_request(width_px, height_px);
        if let Some(request) = outcome.request {
            rt.client
                .input(X11Event::SetDesktopSize(request))
                .await
                .map_err(map_vnc_err)?;
        }
        match outcome.notice {
            Some(notice) => Err(SessionError::ProtocolError(notice)),
            None => Ok(()),
        }
    }

    /// Ask the server for a non-incremental framebuffer update (#4017).
    ///
    /// A static desktop sends nothing after the first full frame, so a canvas
    /// that subscribed after that frame went out (or a window that adopted the
    /// session, #1904) would stay blank forever. The answer flows through the
    /// driver's normal event loop like any other update.
    async fn request_full_frame(&self) -> Result<(), SessionError> {
        let Some(rt) = &self.runtime else {
            return Err(SessionError::NotRunning("vnc not connected".to_string()));
        };
        rt.client
            .input(X11Event::FullRefresh)
            .await
            .map_err(map_vnc_err)
    }

    /// The server's own screen layout, when it reports more than one screen
    /// through RFB ExtendedDesktopSize (#3696) — whether requested by this
    /// client or configured on a multi-head server.
    fn monitor_layout(&self) -> Vec<MonitorRect> {
        self.runtime
            .as_ref()
            .map(|rt| rt.shared.desktop_screens())
            .unwrap_or_default()
    }

    /// Request a new multi-screen layout (#3696). A server without
    /// ExtendedDesktopSize keeps its layout; that is reported as an error so
    /// the frontend can say why, and the session continues unchanged.
    async fn set_monitor_layout(&self, layout: MonitorLayout) -> Result<(), SessionError> {
        let Some(rt) = &self.runtime else {
            return Err(SessionError::NotRunning("vnc not connected".to_string()));
        };
        match rt.shared.desktop_set_monitors(layout) {
            Ok(Some(request)) => rt.client.input(request).await.map_err(map_vnc_err),
            Ok(None) => Ok(()),
            Err(notice) => Err(SessionError::ProtocolError(notice)),
        }
    }

    async fn get_clipboard(&self) -> Option<String> {
        self.runtime.as_ref()?.shared.clipboard.text().await
    }

    /// Every `ServerCutText` the server sends (#4836).
    fn subscribe_clipboard(&self) -> Option<ClipboardTextReceiver> {
        Some(self.runtime.as_ref()?.shared.clipboard.subscribe())
    }

    async fn get_clipboard_image(&self) -> Option<ClipboardImage> {
        self.runtime.as_ref()?.shared.clipboard.image().await
    }

    /// Push an image through the Extended Clipboard's `dib` format (#3472).
    /// A server that did not announce `dib` has no image clipboard.
    async fn set_clipboard_image(&self, image: ClipboardImage) -> Result<(), SessionError> {
        let Some(rt) = &self.runtime else {
            return Err(SessionError::NotRunning("vnc not connected".to_string()));
        };
        if rt.shared.view_only {
            return Ok(());
        }
        if !rt.shared.clipboard.images_supported() {
            return Err(SessionError::NotRunning(
                "the VNC server does not support clipboard images".to_string(),
            ));
        }
        rt.client
            .input(X11Event::CopyDib(image_to_dib(&image)))
            .await
            .map_err(map_vnc_err)
    }

    async fn set_clipboard(&self, text: String) -> Result<(), SessionError> {
        let Some(rt) = &self.runtime else {
            return Err(SessionError::NotRunning("vnc not connected".to_string()));
        };
        if rt.shared.view_only {
            return Ok(());
        }
        rt.client
            .input(X11Event::CopyText(text))
            .await
            .map_err(map_vnc_err)
    }
    /// The server-protocol failure (or caught driver panic) that ended the
    /// session (#3479); `None` for a transport drop or before one happened.
    fn fatal_error(&self) -> Option<SessionError> {
        self.runtime.as_ref()?.shared.fatal_error()
    }

    /// The SSH tunnel's file side channel when the connection opted in (#4191).
    fn file_side_channel(&self) -> Option<FileSideChannel> {
        self.runtime.as_ref()?.file_channel.clone()
    }

    /// The tunnel's SSH session, only alongside an opted-in SSH side channel.
    fn file_side_channel_ssh_session(&self) -> Option<Arc<SshSession>> {
        let rt = self.runtime.as_ref()?;
        rt.file_channel.as_ref()?;
        rt.tunnel.as_ref()?.ssh_session()
    }

    /// The tunnel server's filesystem, alongside an opted-in side channel.
    fn file_side_channel_identity(&self) -> Option<crate::files::shared_fs::FilesystemIdentity> {
        let rt = self.runtime.as_ref()?;
        rt.file_channel.as_ref()?;
        rt.tunnel_identity.clone()
    }
}

#[cfg(test)]
mod dead_peer_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use vnc::{PixelFormat, Rect};

    #[test]
    fn tunnel_file_channel_needs_tunnel_opt_in_and_not_view_only() {
        let cfg = VncConfig {
            host: "localhost".to_string(),
            use_ssh_tunnel: true,
            ssh_host: "tiger-box".to_string(),
            ssh_username: "arne".to_string(),
            file_transfer: true,
            ..VncConfig::default()
        };
        let channel = tunnel_file_channel(&cfg, true).unwrap();
        assert_eq!(channel.kind, FileSideChannelKind::Ssh);
        assert_eq!(channel.host, "tiger-box");
        assert_eq!(channel.user, "arne");
        assert!(channel.same_host);

        let gateway = VncConfig {
            host: "10.0.4.17".to_string(),
            ..cfg.clone()
        };
        assert!(!tunnel_file_channel(&gateway, true).unwrap().same_host);

        assert!(
            tunnel_file_channel(&cfg, false).is_none(),
            "direct: no route"
        );
        let off = VncConfig {
            file_transfer: false,
            ..cfg.clone()
        };
        assert!(tunnel_file_channel(&off, true).is_none(), "off by default");
        let view_only = VncConfig {
            view_only: true,
            ..cfg
        };
        assert!(tunnel_file_channel(&view_only, true).is_none());
    }

    fn hop(host: &str, username: &str) -> crate::config::JumpHostConfig {
        crate::config::JumpHostConfig {
            host: host.to_string(),
            username: username.to_string(),
            ..crate::config::JumpHostConfig::default()
        }
    }

    #[test]
    fn tunnel_file_channel_through_a_jump_host_names_that_host_and_account() {
        // #9244: since #9101 the route is the jump-host chain and the old
        // `ssh*` rows are empty; the channel must not read them.
        let cfg = VncConfig {
            host: "127.0.0.1".to_string(),
            proxy_jump: vec![hop("tiger-box", "arne")],
            file_transfer: true,
            ..VncConfig::default()
        };
        let channel = tunnel_file_channel(&cfg, true).unwrap();
        assert_eq!(channel.kind, FileSideChannelKind::Ssh);
        assert_eq!(channel.host, "tiger-box");
        assert_eq!(channel.user, "arne");
        assert!(channel.same_host, "loopback as seen from the jump host");

        let elsewhere = VncConfig {
            host: "10.0.4.17".to_string(),
            ..cfg
        };
        assert!(!tunnel_file_channel(&elsewhere, true).unwrap().same_host);
    }

    #[test]
    fn tunnel_file_channel_through_a_chain_uses_the_innermost_hop() {
        let cfg = VncConfig {
            host: "inner".to_string(),
            proxy_jump: vec![hop("bastion", "ops"), hop("inner", "arne")],
            // A stale old tunnel row loses to the chain.
            ssh_host: "old-gateway".to_string(),
            ssh_username: "old".to_string(),
            file_transfer: true,
            ..VncConfig::default()
        };
        let channel = tunnel_file_channel(&cfg, true).unwrap();
        assert_eq!(channel.host, "inner");
        assert_eq!(channel.user, "arne");
        assert!(channel.same_host);
        assert_eq!(cfg.file_route_endpoint(), ("inner".into(), "arne".into()));
    }

    #[test]
    fn disconnected_backend_has_no_file_side_channel() {
        let v = Vnc::new();
        assert!(GraphicalBackend::file_side_channel(&v).is_none());
        assert!(v.file_side_channel_ssh_session().is_none());
    }

    #[test]
    fn metadata_and_capabilities() {
        let v = Vnc::new();
        assert_eq!(v.type_id(), "vnc");
        assert_eq!(v.display_name(), "VNC");
        let caps = v.capabilities();
        assert!(caps.graphical);
        assert!(!caps.terminal);
        assert!(!caps.file_browser);
    }

    #[test]
    fn graphical_none_until_connected() {
        assert!(Vnc::new().graphical().is_none());
    }

    #[test]
    fn schema_is_vnc_schema() {
        let schema = Vnc::new().settings_schema();
        let keys: Vec<&str> = schema.groups.iter().map(|g| g.key.as_str()).collect();
        assert_eq!(
            keys,
            vec![
                "connection",
                "authentication",
                "display",
                "features",
                "vnc",
                "fileTransfer",
                "advanced",
                "proxy"
            ]
        );
    }

    #[test]
    fn button_mask_remaps_dom_to_rfb() {
        assert_eq!(dom_buttons_to_rfb(0b001), 0b001); // left → button 1
        assert_eq!(dom_buttons_to_rfb(0b010), 0b100); // DOM right → button 3
        assert_eq!(dom_buttons_to_rfb(0b100), 0b010); // DOM middle → button 2
        assert_eq!(dom_buttons_to_rfb(0b111), 0b111); // all three
        assert_eq!(dom_buttons_to_rfb(0), 0);
    }

    #[test]
    fn encodings_include_raw_always() {
        let raw_cfg = VncConfig {
            preferred_encoding: "raw".to_string(),
            ..Default::default()
        };
        let encs = encodings_for(&raw_cfg);
        assert!(encs.contains(&VncEncoding::Raw));
        // Raw preference omits the compressed encodings.
        assert!(!encs.contains(&VncEncoding::Zrle));
        assert!(!encs.contains(&VncEncoding::Tight));

        let zrle_cfg = VncConfig::default();
        let encs = encodings_for(&zrle_cfg);
        assert!(encs.contains(&VncEncoding::Zrle));
        assert!(encs.contains(&VncEncoding::Raw));
        assert!(encs.contains(&VncEncoding::CursorPseudo));
    }

    #[test]
    fn extended_desktop_size_is_advertised_only_for_dynamic_and_fixed() {
        let with_mode = |mode: &str| {
            encodings_for(&VncConfig {
                resolution_mode: mode.to_string(),
                ..Default::default()
            })
        };
        // The default server mode negotiates exactly as before #3463.
        assert!(
            !encodings_for(&VncConfig::default()).contains(&VncEncoding::ExtendedDesktopSizePseudo)
        );
        assert!(!with_mode("server").contains(&VncEncoding::ExtendedDesktopSizePseudo));
        for mode in ["dynamic", "fixed"] {
            let encs = with_mode(mode);
            assert!(
                encs.contains(&VncEncoding::ExtendedDesktopSizePseudo),
                "{mode}"
            );
            assert!(encs.contains(&VncEncoding::DesktopSizePseudo), "{mode}");
        }
    }

    #[test]
    fn only_a_real_size_change_asks_for_a_full_refresh() {
        let res = |width, height| VncEvent::SetResolution(vnc::Screen { width, height });
        let mut shadow = FrameShadow::new();
        // The ServerInit size is not a change: the driver primes that frame.
        assert!(!resizes_shadow(&res(640, 480), &shadow));
        shadow.resize(640, 480);
        assert!(!resizes_shadow(&res(640, 480), &shadow));
        assert!(resizes_shadow(&res(800, 600), &shadow));
        assert!(!resizes_shadow(&VncEvent::Bell, &shadow));
    }

    #[test]
    fn shared_state_turns_a_due_layout_request_into_set_desktop_size() {
        let shared = VncShared {
            desktop: StdMutex::new(DesktopSize::new(desktop_size::ResolutionMode::Fixed {
                width: 1280,
                height: 720,
            })),
            held_keys: StdMutex::default(),
            ..Arc::into_inner(test_shared()).unwrap()
        };
        let layout = VncEvent::DesktopLayout(vnc::ExtendedDesktopSize {
            reason: vnc::DesktopSizeReason::Server,
            status: vnc::DesktopSizeStatus::Ok,
            width: 1024,
            height: 768,
            screens: vec![],
        });
        match shared.desktop_event(&layout) {
            Some(X11Event::SetDesktopSize(req)) => assert_eq!((req.width, req.height), (1280, 720)),
            other => panic!("expected SetDesktopSize, got {other:?}"),
        }
        assert!(!shared.supports_dynamic_resize());
        assert_eq!(shared.desktop_request(900, 700), ResizeOutcome::default());
    }

    #[test]
    fn encodings_offer_tight_when_compressed() {
        // Tight is advertised under the default (compressed) preference, ahead of
        // ZRLE, so a Tight-capable server can use the most efficient encoding.
        let encs = encodings_for(&VncConfig::default());
        assert!(encs.contains(&VncEncoding::Tight));
        let tight = encs.iter().position(|e| *e == VncEncoding::Tight);
        let zrle = encs.iter().position(|e| *e == VncEncoding::Zrle);
        assert!(tight < zrle, "Tight should be preferred over ZRLE");
    }

    /// A solid 16×16 red Tight JPEG sub-rect fixture (shared with `jpeg` tests).
    const RED_JPEG_16X16: &[u8] = include_bytes!("testdata/red_16x16.jpg");

    fn test_shared() -> Arc<VncShared> {
        test_shared_with(PixelFormat::rgba())
    }

    fn test_shared_with(format: PixelFormat) -> Arc<VncShared> {
        Arc::new(VncShared {
            clipboard: VncClipboard::default(),
            ptr_x: AtomicU32::new(0),
            ptr_y: AtomicU32::new(0),
            view_only: false,
            show_remote_cursor: true,
            pixels: PixelConverter::new(format).unwrap(),
            failure: StdMutex::new(None),
            desktop: StdMutex::new(DesktopSize::new(desktop_size::ResolutionMode::Server)),
            held_keys: StdMutex::default(),
        })
    }

    #[tokio::test]
    async fn drive_guard_contains_a_panicking_driver() {
        let (tx, mut rx) = mpsc::channel::<u8>(1);
        let shared = test_shared();
        let task = tokio::spawn(drive_guarded(shared.clone(), async move {
            let _tx = tx;
            panic!("hostile server");
        }));
        // The task completes normally (no JoinError) and the channel closes.
        task.await.expect("panic must not escape the driver task");
        assert!(rx.recv().await.is_none());
        // The panic is the session's typed, terminal end reason (#3479).
        match shared.fatal_error() {
            Some(SessionError::ProtocolError(msg)) => {
                assert!(msg.contains("internal client error"), "{msg}");
                assert!(msg.contains("hostile server"), "{msg}");
            }
            other => panic!("expected a protocol error, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn drive_guard_passes_through_a_normal_driver() {
        let shared = test_shared();
        let task = tokio::spawn(drive_guarded(shared.clone(), async {}));
        task.await.expect("normal completion");
        assert!(shared.fatal_error().is_none());
    }

    /// A rejected VNC password is a typed auth failure, also when an RFB 3.8
    /// server gives its reason (#6566): the tab then asks for the password
    /// instead of showing "Spawn failed: … password check failed!".
    #[test]
    fn a_rejected_password_maps_to_auth_failed() {
        assert!(matches!(
            map_vnc_err(VncError::WrongPassword),
            SessionError::AuthFailed
        ));
        assert!(matches!(
            map_vnc_err(VncError::AuthRejected("password check failed!".into())),
            SessionError::AuthFailed
        ));
        assert!(matches!(
            map_vnc_err(VncError::General("denied".into())),
            SessionError::SpawnFailed(_)
        ));
    }

    /// A VeNCrypt TLS failure — the configured CA does not accept the server
    /// certificate — is the typed `tls_failed` with the library text as its
    /// detail, not "Spawn failed: VNC error: …" (#6590).
    #[test]
    fn a_tls_failure_maps_to_tls_failed() {
        let detail = "VeNCrypt TLS handshake failed: invalid peer certificate: UnknownIssuer";
        let err = map_vnc_err(VncError::Tls(detail.into()));
        assert_eq!(
            err.connect_failure_kind(),
            Some(ConnectFailureKind::TlsFailed)
        );
        assert_eq!(err.user_message(), detail);
    }

    /// A server whose security types (or VeNCrypt version / sub-types) this
    /// client cannot use is the typed `security_unsupported` (#6590).
    #[test]
    fn an_unsupported_security_type_maps_to_security_unsupported() {
        for e in [
            VncError::UnsupportedSecurity("server offered no supported security type".into()),
            VncError::InvalidSecurityTyep(42),
        ] {
            let err = map_vnc_err(e);
            assert_eq!(
                err.connect_failure_kind(),
                Some(ConnectFailureKind::SecurityUnsupported),
                "{err:?}"
            );
            assert!(!err.user_message().starts_with("Spawn failed"));
        }
    }

    /// Every server-protocol `VncError` kind maps to a user-facing reason
    /// (#3479); transport-level kinds stay `None` (an ordinary, retryable drop).
    #[test]
    fn protocol_failure_reason_classifies_each_error_kind() {
        let reason = |e: VncError| protocol_failure_reason(&e);
        assert_eq!(
            reason(VncError::UnsupportedEncoding(7)).as_deref(),
            Some("The VNC server sent data termiHub can't handle: unsupported encoding 7")
        );
        assert_eq!(
            reason(VncError::Protocol("rectangle too large".into())).as_deref(),
            Some("The VNC server sent data termiHub can't handle: rectangle too large")
        );
        assert_eq!(
            reason(VncError::WrongPixelFormat).as_deref(),
            Some("The VNC server sent data termiHub can't handle: unsupported pixel format")
        );
        assert_eq!(
            reason(VncError::InvalidImageData).as_deref(),
            Some(
                "The VNC server sent data termiHub can't handle: image data that cannot be decoded"
            )
        );
        assert!(reason(VncError::WrongServerMessage)
            .is_some_and(|r| r.starts_with(PROTOCOL_ERROR_PREFIX)));
        assert!(reason(VncError::Internal("decoder task: boom".into()))
            .is_some_and(|r| r.contains("internal client error") && r.contains("boom")));

        // Transport ends are not protocol failures.
        let io = std::io::Error::from(std::io::ErrorKind::ConnectionReset);
        assert!(reason(VncError::IoError(io)).is_none());
        assert!(reason(VncError::ClientNotRunning).is_none());
        assert!(reason(VncError::ConnectError).is_none());
        assert!(reason(VncError::Tls("bad record".into())).is_none());
        assert!(reason(VncError::General("Channel closed".into())).is_none());
    }

    /// A protocol-error event ends the session and records the typed reason the
    /// supervisor reads on stream close (#3479).
    #[tokio::test]
    async fn protocol_error_event_records_a_typed_fatal_error() {
        let shared = test_shared();
        let (frame_tx, _frame_rx) = mpsc::channel(1);
        let (cursor_tx, _cursor_rx) = mpsc::channel(1);
        let mut frame_tx = ByteBudgetSender::new(frame_tx, 1024);
        let mut cursor_tx = ByteBudgetSender::new(cursor_tx, 1024);
        let mut shadow = FrameShadow::new();
        let event = VncEvent::Error(Arc::new(VncError::UnsupportedEncoding(7)));
        let keep_going =
            handle_event(event, &mut shadow, &shared, &mut frame_tx, &mut cursor_tx).await;
        assert!(!keep_going, "a protocol error ends the session");
        match shared.fatal_error() {
            Some(SessionError::ProtocolError(msg)) => {
                assert!(msg.contains("unsupported encoding 7"), "{msg}");
            }
            other => panic!("expected a protocol error, got {other:?}"),
        }
    }

    /// A transport-error event ends the session without a fatal reason, so the
    /// supervisor treats it as an ordinary drop and may auto-reconnect.
    #[tokio::test]
    async fn transport_error_event_records_no_fatal_error() {
        let shared = test_shared();
        let (frame_tx, _frame_rx) = mpsc::channel(1);
        let (cursor_tx, _cursor_rx) = mpsc::channel(1);
        let mut frame_tx = ByteBudgetSender::new(frame_tx, 1024);
        let mut cursor_tx = ByteBudgetSender::new(cursor_tx, 1024);
        let mut shadow = FrameShadow::new();
        let io = std::io::Error::from(std::io::ErrorKind::ConnectionReset);
        let event = VncEvent::Error(Arc::new(VncError::IoError(io)));
        let keep_going =
            handle_event(event, &mut shadow, &shared, &mut frame_tx, &mut cursor_tx).await;
        assert!(!keep_going);
        assert!(shared.fatal_error().is_none());
    }

    /// Only the first reason is kept; later errors are its consequences.
    #[test]
    fn record_failure_keeps_the_first_reason() {
        let shared = test_shared();
        shared.record_failure("first".into());
        shared.record_failure("second".into());
        assert!(matches!(
            shared.fatal_error(),
            Some(SessionError::ProtocolError(m)) if m == "first"
        ));
    }

    #[test]
    fn disconnected_backend_has_no_fatal_error() {
        assert!(GraphicalBackend::fatal_error(&Vnc::new()).is_none());
    }

    #[test]
    fn jpeg_dirty_rect_decodes_and_blits_into_shadow() {
        let mut shadow = FrameShadow::new();
        shadow.resize(32, 32);
        let dirty =
            jpeg_dirty_rect(&mut shadow, 4, 8, RED_JPEG_16X16.to_vec()).expect("decoded rect");
        assert_eq!(
            (dirty.x, dirty.y, dirty.width, dirty.height),
            (4, 8, 16, 16)
        );
        assert_eq!(dirty.data.len(), 16 * 16 * 4);
        // The compressed source rides along for the webview (#4424).
        assert_eq!(dirty.jpeg.as_deref(), Some(RED_JPEG_16X16));
        // The shadow now holds the decoded pixels at the target position.
        let center = shadow.extract(4 + 8, 8 + 8, 1, 1).unwrap();
        assert!(center[0] > 200 && center[1] < 50 && center[2] < 50); // ~red
        assert_eq!(center[3], 255); // opaque
    }

    #[test]
    fn jpeg_dirty_rect_grows_shadow_from_zero() {
        // A JPEG arriving before any resolution event grows the shadow to fit.
        let mut shadow = FrameShadow::new();
        let dirty =
            jpeg_dirty_rect(&mut shadow, 0, 0, RED_JPEG_16X16.to_vec()).expect("decoded rect");
        assert_eq!((dirty.width, dirty.height), (16, 16));
        assert_eq!(shadow.width(), 16);
        assert_eq!(shadow.height(), 16);
    }

    #[test]
    fn jpeg_dirty_rect_rejects_out_of_bounds() {
        let mut shadow = FrameShadow::new();
        shadow.resize(16, 16);
        // A 16×16 rect at (8,8) exceeds the 16×16 shadow → dropped, no panic.
        assert!(jpeg_dirty_rect(&mut shadow, 8, 8, RED_JPEG_16X16.to_vec()).is_none());
    }

    #[test]
    fn jpeg_dirty_rect_rejects_garbage() {
        let mut shadow = FrameShadow::new();
        shadow.resize(16, 16);
        assert!(jpeg_dirty_rect(&mut shadow, 0, 0, vec![0xff, 0x00, 0x13, 0x37]).is_none());
    }

    #[test]
    fn lossless_quality_sends_no_tight_quality_hints() {
        let encs = encodings_for(&VncConfig::default());
        assert!(!encs.iter().any(|e| matches!(
            e,
            VncEncoding::TightJpegQuality(_) | VncEncoding::TightCompressLevel(_)
        )));
    }

    #[test]
    fn lossy_quality_adds_tight_pseudo_encodings_after_tight() {
        let cfg = VncConfig {
            quality: "low".to_string(),
            ..Default::default()
        };
        let encs = encodings_for(&cfg);
        let tight = encs.iter().position(|e| *e == VncEncoding::Tight).unwrap();
        let jpeg = encs
            .iter()
            .position(|e| *e == VncEncoding::TightJpegQuality(2))
            .expect("jpeg quality level");
        let compress = encs
            .iter()
            .position(|e| *e == VncEncoding::TightCompressLevel(9))
            .expect("compression level");
        assert!(tight < jpeg && tight < compress);
        assert_eq!(VncEncoding::TightJpegQuality(2).wire_value(), -30);
        assert_eq!(VncEncoding::TightCompressLevel(9).wire_value(), -247);
    }

    #[test]
    fn raw_preference_sends_no_tight_quality_hints() {
        let cfg = VncConfig {
            preferred_encoding: "raw".to_string(),
            quality: "high".to_string(),
            ..Default::default()
        };
        let encs = encodings_for(&cfg);
        assert!(!encs.contains(&VncEncoding::Tight));
        assert!(!encs.contains(&VncEncoding::TightJpegQuality(8)));
    }

    fn rect(x: u16, y: u16, width: u16, height: u16) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    /// Run `events` through [`handle_event`] and collect the emitted frames.
    async fn frames_for(format: PixelFormat, events: Vec<VncEvent>) -> Vec<FrameUpdate> {
        let shared = test_shared_with(format);
        let (frame_tx, mut frame_rx) = mpsc::channel(16);
        let (cursor_tx, _cursor_rx) = mpsc::channel(16);
        let mut frame_tx = ByteBudgetSender::new(frame_tx, 1 << 20);
        let mut cursor_tx = ByteBudgetSender::new(cursor_tx, 1 << 20);
        let mut shadow = FrameShadow::new();
        for event in events {
            assert!(handle_event(event, &mut shadow, &shared, &mut frame_tx, &mut cursor_tx).await);
        }
        drop(frame_tx);
        let mut out = Vec::new();
        while let Ok(frame) = frame_rx.try_recv() {
            out.push(frame);
        }
        out
    }

    fn le565(pixels: &[u16]) -> Vec<u8> {
        pixels.iter().flat_map(|p| p.to_le_bytes()).collect()
    }

    #[tokio::test]
    async fn rgb565_raw_image_is_emitted_as_rgba() {
        let frames = frames_for(
            PixelFormat::rgb565(),
            vec![
                VncEvent::SetResolution((4, 1).into()),
                VncEvent::RawImage(rect(1, 0, 2, 1), le565(&[0xF800, 0x001F])),
            ],
        )
        .await;
        let dirty = &frames.last().unwrap().rects[0];
        assert_eq!((dirty.x, dirty.width, dirty.height), (1, 2, 1));
        assert_eq!(dirty.data, vec![255, 0, 0, 255, 0, 0, 255, 255]);
    }

    #[tokio::test]
    async fn copy_rect_after_rgb565_image_copies_rgba_pixels() {
        let frames = frames_for(
            PixelFormat::rgb565(),
            vec![
                VncEvent::SetResolution((4, 1).into()),
                VncEvent::RawImage(rect(0, 0, 2, 1), le565(&[0x07E0, 0xFFFF])),
                VncEvent::Copy(rect(2, 0, 2, 1), rect(0, 0, 2, 1)),
            ],
        )
        .await;
        let copied = &frames.last().unwrap().rects[0];
        assert_eq!((copied.x, copied.width), (2, 2));
        assert_eq!(copied.data, vec![0, 255, 0, 255, 255, 255, 255, 255]);
    }

    /// #4424: the JPEG bytes pass through to the frame stream, but the shadow
    /// still gets the decoded pixels, so a later CopyRect reading the JPEG's
    /// region emits the real (decoded) RGBA rather than stale black.
    #[tokio::test]
    async fn copy_rect_after_jpeg_rect_copies_the_decoded_pixels() {
        let frames = frames_for(
            PixelFormat::rgba(),
            vec![
                VncEvent::SetResolution((32, 16).into()),
                VncEvent::JpegImage(rect(0, 0, 16, 16), RED_JPEG_16X16.to_vec()),
                VncEvent::Copy(rect(16, 0, 16, 16), rect(0, 0, 16, 16)),
            ],
        )
        .await;
        assert_eq!(frames.len(), 3);
        let jpeg_rect = &frames[1].rects[0];
        assert_eq!(jpeg_rect.jpeg.as_deref(), Some(RED_JPEG_16X16));
        let copied = &frames[2].rects[0];
        assert_eq!(
            (copied.x, copied.y, copied.width, copied.height),
            (16, 0, 16, 16)
        );
        // A CopyRect is resolved from the shadow, so it is plain RGBA only.
        assert!(copied.jpeg.is_none());
        assert_eq!(
            copied.data, jpeg_rect.data,
            "copy must equal the decoded JPEG"
        );
        let mid = ((8 * 16) + 8) * 4;
        assert!(copied.data[mid] > 200 && copied.data[mid + 1] < 50, "~red");
        assert_eq!(copied.data[mid + 3], 255);
    }

    #[tokio::test]
    async fn rgb565_raw_image_of_the_wrong_size_is_dropped() {
        let frames = frames_for(
            PixelFormat::rgb565(),
            vec![
                VncEvent::SetResolution((4, 1).into()),
                // 32-bit-sized payload for a 16-bit session.
                VncEvent::RawImage(rect(0, 0, 2, 1), vec![0; 8]),
            ],
        )
        .await;
        assert_eq!(frames.len(), 1, "only the resize frame is emitted");
    }

    #[tokio::test]
    async fn rgba_raw_image_keeps_its_colours_and_is_opaque() {
        let frames = frames_for(
            PixelFormat::rgba(),
            vec![
                VncEvent::SetResolution((1, 1).into()),
                VncEvent::RawImage(rect(0, 0, 1, 1), vec![1, 2, 3, 0]),
            ],
        )
        .await;
        assert_eq!(frames.last().unwrap().rects[0].data, vec![1, 2, 3, 255]);
    }

    #[test]
    fn no_cursor_encoding_when_disabled() {
        let cfg = VncConfig {
            show_remote_cursor: false,
            ..Default::default()
        };
        assert!(!encodings_for(&cfg).contains(&VncEncoding::CursorPseudo));
    }

    #[tokio::test]
    async fn connect_requires_host() {
        let mut v = Vnc::new();
        let err = v.connect(serde_json::json!({})).await.unwrap_err();
        assert!(matches!(err, SessionError::InvalidConfig(_)));
    }

    /// A pre-cancelled token aborts the connect before any transport / TLS / RFB
    /// I/O (the config names a would-be-real host) and surfaces the shared
    /// cancellation error, leaving the backend disconnected.
    #[tokio::test]
    async fn connect_cancellable_precancelled_aborts_before_connecting() {
        let mut v = Vnc::new();
        let token = CancellationToken::new();
        token.cancel();
        let result = v
            .connect_cancellable(
                serde_json::json!({ "host": "vnc.example.com", "port": 5900 }),
                Some(token),
            )
            .await;
        assert!(
            matches!(&result, Err(SessionError::SpawnFailed(m)) if m.contains("cancelled")),
            "expected cancellation error, got {result:?}"
        );
        assert!(!v.is_connected());
    }

    /// With no token the cancellable path behaves exactly as `connect`: a
    /// missing host fails the same way.
    #[tokio::test]
    async fn connect_cancellable_none_matches_connect() {
        let plain = Vnc::new().connect(serde_json::json!({})).await;
        let cancellable = Vnc::new()
            .connect_cancellable(serde_json::json!({}), None)
            .await;
        assert!(matches!(plain, Err(SessionError::InvalidConfig(_))));
        assert!(matches!(cancellable, Err(SessionError::InvalidConfig(_))));
    }

    #[tokio::test]
    async fn graphical_methods_error_when_disconnected() {
        let v = Vnc::new();
        assert!(v
            .send_input(InputEvent::Key {
                code: "KeyA".to_string(),
                pressed: true,
                keysym: None
            })
            .await
            .is_err());
        assert!(v.get_clipboard().await.is_none());
        assert!(v.set_clipboard("x".to_string()).await.is_err());
        assert!(v.get_clipboard_image().await.is_none());
        let image = ClipboardImage::new(1, 1, vec![0; 4]).unwrap();
        assert!(v.set_clipboard_image(image).await.is_err());
    }

    #[test]
    fn encodings_always_offer_the_extended_clipboard_with_images() {
        // #3472: opt in to UTF-8 text and `dib` images in every mode; a server
        // without the extension ignores the number.
        for raw in [false, true] {
            let cfg = VncConfig {
                preferred_encoding: if raw { "raw" } else { "zrle" }.to_string(),
                ..VncConfig::default()
            };
            assert!(encodings_for(&cfg)
                .contains(&VncEncoding::ExtendedClipboardPseudo { images: true }));
        }
    }

    #[test]
    fn graphical_capabilities_advertise_password_and_clipboard() {
        let caps = Vnc::new().graphical_capabilities();
        assert!(caps.auth_kinds.contains(&AuthKind::Password));
        assert!(caps.auth_kinds.contains(&AuthKind::None));
        // VeNCrypt Plain (#1714) surfaces as username+password.
        assert!(caps.auth_kinds.contains(&AuthKind::UsernamePassword));
        assert!(caps.supports_clipboard);
        // Images need a connected server that announced Extended Clipboard `dib`.
        assert!(!caps.supports_clipboard_image);
        assert_eq!(caps.multi_monitor, MultiMonitorCapability::supported());
        assert!(Vnc::new().monitor_layout().is_empty());
        assert!(caps.view_only_capable);
        assert!(!caps.supports_dynamic_resize);
    }

    // --- VeNCrypt config resolution (#1714) ---

    /// An agent-routed connection dials `127.0.0.1:<forward>` but must still
    /// verify the certificate against the real server name (#3241).
    #[tokio::test]
    async fn vencrypt_server_name_prefers_the_tls_server_name_override() {
        let cfg = VncConfig {
            host: "127.0.0.1".to_string(),
            tls_server_name: Some("vnc.example.com".to_string()),
            ..VncConfig::default()
        };
        let ve = build_vencrypt_config(&cfg).await.unwrap();
        assert_eq!(ve.server_name, "vnc.example.com");
    }

    #[tokio::test]
    async fn vencrypt_config_defaults_to_system_roots() {
        let cfg = VncConfig {
            host: "vnc.example.com".to_string(),
            username: "bob".to_string(),
            ..VncConfig::default()
        };
        let ve = build_vencrypt_config(&cfg).await.unwrap();
        assert_eq!(ve.username, "bob");
        assert_eq!(ve.server_name, "vnc.example.com");
    }

    #[tokio::test]
    async fn vencrypt_config_insecure_ok() {
        let cfg = VncConfig {
            tls_verify: "insecure".to_string(),
            ..VncConfig::default()
        };
        assert!(build_vencrypt_config(&cfg).await.is_ok());
    }

    #[tokio::test]
    async fn vencrypt_config_ca_without_path_errors() {
        let cfg = VncConfig {
            tls_verify: "ca".to_string(),
            tls_ca_path: None,
            ..VncConfig::default()
        };
        let err = build_vencrypt_config(&cfg).await.unwrap_err();
        assert!(matches!(err, SessionError::InvalidConfig(_)));
    }

    #[tokio::test]
    async fn vencrypt_config_ca_missing_file_errors() {
        let cfg = VncConfig {
            tls_verify: "ca".to_string(),
            tls_ca_path: Some("/nonexistent/path/to/ca.pem".to_string()),
            ..VncConfig::default()
        };
        let err = build_vencrypt_config(&cfg).await.unwrap_err();
        assert!(matches!(err, SessionError::InvalidConfig(_)));
    }
}
