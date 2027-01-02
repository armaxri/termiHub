//! Protocol-agnostic graphical remote-desktop abstraction.
//!
//! This is the framebuffer-oriented sibling of the byte-stream
//! [`ConnectionType`](super::ConnectionType) trait. Where a terminal connection
//! exposes `write(&[u8])` / `subscribe_output() -> bytes`, a graphical
//! connection exposes a stream of **protocol-agnostic** frame and cursor
//! updates, a protocol-agnostic input channel, pixel-based resize, and text
//! clipboard access.
//!
//! Decode happens in the backend (Rust): VNC (RFB) and RDP (IronRDP) backends
//! both decode on the wire and emit the *same* [`FrameUpdate`] / [`CursorUpdate`]
//! events, so the entire user-facing frontend (canvas, toolbar, overlays, input
//! capture, clipboard, resize) is protocol-blind and shared. The seam between
//! "same for the user" and "different on the wire" is drawn exactly at the
//! [`GraphicalBackend`] trait boundary.
//!
//! A graphical connection type reports [`Capabilities::graphical`](super::Capabilities::graphical)
//! `= true` and [`Capabilities::terminal`](super::Capabilities::terminal) `= false`,
//! flows through the *same* [`ConnectionTypeRegistry`](super::ConnectionTypeRegistry),
//! connection editor, sidebar, and credential store as every other type, and
//! exposes its framebuffer surface via
//! [`ConnectionType::graphical()`](super::ConnectionType::graphical) — exactly
//! the way FTP exposes a file browser via `file_browser()`.

use super::editor_skeleton::EditorSkeleton;
use super::schema::{FieldType, SelectOption, SettingsField, SettingsGroup};
use crate::connection::placeholder::{default_placeholder, example_placeholder};
use crate::errors::SessionError;
use serde::{Deserialize, Serialize};

/// Build a [`SettingsField`] with all optional metadata cleared; callers
/// override the fields they care about via struct-update syntax.
fn field(key: &str, label: &str, field_type: FieldType) -> SettingsField {
    SettingsField {
        key: key.to_string(),
        label: label.to_string(),
        description: None,
        help_text: None,
        field_type,
        required: false,
        default: None,
        placeholder: None,
        supports_env_expansion: false,
        supports_tilde_expansion: false,
        visible_when: None,
    }
}

/// Convenience constructor for a [`SelectOption`].
fn opt(value: &str, label: &str) -> SelectOption {
    SelectOption {
        value: value.to_string(),
        label: label.to_string(),
        description: None,
    }
}

/// The Scale mode select's one-line description (#9448). What each mode does
/// is the frontend's per-option choice help, like the other bare-word choices.
pub const SCALE_MODE_DESCRIPTION: &str = "How the remote desktop fits this tab";

/// Default connect timeout, in seconds, for a graphical (VNC/RDP) connect when
/// the settings carry no usable `connectTimeoutSecs` (#4298). The desktop's
/// VNC connect and the RDP sidecar both fall back to this value.
pub const GRAPHICAL_CONNECT_TIMEOUT_DEFAULT_SECS: u64 = 30;

/// Upper cap, in seconds, on a configured graphical connect timeout, so a typo
/// can never make the connect effectively unbounded (#4298).
pub const GRAPHICAL_CONNECT_TIMEOUT_MAX_SECS: u64 = 600;

/// The unified `connectTimeoutSecs` editor row (#2901) for graphical
/// connections (#4402): same key and label as SSH/telnet, bounded by the
/// graphical default and cap the backends already enforce.
fn connect_timeout_field() -> SettingsField {
    SettingsField {
        default: Some(serde_json::json!(GRAPHICAL_CONNECT_TIMEOUT_DEFAULT_SECS)),
        placeholder: default_placeholder(GRAPHICAL_CONNECT_TIMEOUT_DEFAULT_SECS, Some("s")),
        description: Some(
            "Seconds to wait for the connection and protocol handshake before giving up"
                .to_string(),
        ),
        help_text: Some(format!(
            "Bounds how long a connection to an unreachable or unresponsive host \
             blocks before failing. The budget covers the TCP connect (or SSH tunnel), \
             TLS and the protocol handshake. Leave empty to use the default \
             ({GRAPHICAL_CONNECT_TIMEOUT_DEFAULT_SECS} s); values above \
             {GRAPHICAL_CONNECT_TIMEOUT_MAX_SECS} s are capped."
        )),
        ..field(
            super::connect_timeout::CONNECT_TIMEOUT_KEY,
            "Connect timeout (s)",
            FieldType::Number {
                min: Some(1.0),
                max: Some(GRAPHICAL_CONNECT_TIMEOUT_MAX_SECS as f64),
            },
        )
    }
}

/// The **shared field base** every graphical remote-desktop connection editor
/// renders, identically, through the existing `DynamicForm`.
///
/// This is the anti-collision seam on the schema side: a protocol backend
/// (VNC #1681, RDP #1682) builds its own [`super::SettingsSchema`] as
/// `shared_field_base()` **plus** its own extra group(s) — it never edits a
/// hand-written editor switch and never duplicates these rows. Returned as the
/// shared [`EditorSkeleton`] (#9102) so a backend appends its protocol-specific
/// options group and its proxy group in the skeleton's order.
///
/// Parts: **Connection** (host, port), **Authentication** (username, then the
/// password right after it, then save password — #5835), the **Display**
/// (scale mode) and **Features** (view only, clipboard sync) options groups,
/// and the collapsed **Advanced** group (connect timeout, auto-reconnect), where
/// every other type keeps them too (#9102). Connection holds only the address,
/// so the editor's route section lands right after Host / Port (#5626, #5835).
///
/// Color depth and a fixed remote resolution are deliberately **not** shared:
/// only protocols that actually honor them expose them, by
/// appending their own rows to the **Display** group (RDP does; vnc-rs only
/// negotiates 32-bit true-color and cannot request a desktop size, so VNC
/// shows neither).
pub fn shared_field_base(default_port: u16) -> EditorSkeleton {
    EditorSkeleton {
        connection: vec![
            SettingsField {
                required: true,
                supports_env_expansion: true,
                placeholder: example_placeholder("host.example.com"),
                ..field("host", "Host", FieldType::Text)
            },
            SettingsField {
                required: true,
                default: Some(serde_json::json!(default_port)),
                ..field("port", "Port", FieldType::Port)
            },
        ],
        authentication: vec![
            SettingsField {
                supports_env_expansion: true,
                ..field("username", "Username", FieldType::Text)
            },
            SettingsField {
                ..field("password", "Password", FieldType::Password)
            },
            SettingsField {
                default: Some(serde_json::json!(false)),
                description: Some(super::save_password::SAVE_PASSWORD_DESCRIPTION.to_string()),
                // The key every other connection type uses, so the desktop
                // routes the password into the credential store (#3818).
                ..field(
                    super::save_password::SAVE_PASSWORD_KEY,
                    super::save_password::SAVE_PASSWORD_LABEL,
                    FieldType::Boolean,
                )
            },
        ],
        options: vec![
            SettingsGroup {
                collapsed: false,
                key: "display".to_string(),
                label: "Display".to_string(),
                fields: vec![SettingsField {
                    default: Some(serde_json::json!("fit")),
                    description: Some(SCALE_MODE_DESCRIPTION.to_string()),
                    ..field(
                        "scaleMode",
                        "Scale mode",
                        FieldType::Select {
                            options: vec![
                                opt("fit", "Fit to tab"),
                                opt("pixel", "1:1 pixel"),
                                opt("match", "Resize remote to tab"),
                            ],
                        },
                    )
                }],
            },
            SettingsGroup {
                collapsed: false,
                key: "features".to_string(),
                label: "Features".to_string(),
                fields: vec![
                    SettingsField {
                        default: Some(serde_json::json!(false)),
                        description: Some(
                            "Observe only — suppress all keyboard/mouse input".to_string(),
                        ),
                        ..field("viewOnly", "View only", FieldType::Boolean)
                    },
                    SettingsField {
                        default: Some(serde_json::json!(true)),
                        description: Some(
                            "Share text copied here or on the remote desktop".to_string(),
                        ),
                        ..field(CLIPBOARD_SYNC_KEY, "Clipboard sync", FieldType::Boolean)
                    },
                ],
            },
        ],
        advanced: vec![
            connect_timeout_field(),
            SettingsField {
                default: Some(serde_json::json!(
                    super::auto_reconnect::AUTO_RECONNECT_DEFAULT
                )),
                description: Some(
                    "Automatically retry (up to 10 times, with backoff) after an unexpected drop"
                        .to_string(),
                ),
                ..field(
                    super::auto_reconnect::AUTO_RECONNECT_KEY,
                    "Auto-reconnect",
                    FieldType::Boolean,
                )
            },
        ],
        proxy: None,
    }
}

/// Async receiver for decoded frame updates from a graphical backend.
pub type FrameReceiver = tokio::sync::mpsc::Receiver<FrameUpdate>;

/// Async receiver for cursor-shape / position updates from a graphical backend.
pub type CursorReceiver = tokio::sync::mpsc::Receiver<CursorUpdate>;

/// Async receiver for interactive server-certificate trust prompts (#1767).
pub type CertPromptReceiver = tokio::sync::mpsc::Receiver<CertPrompt>;

/// Async receiver for server-originated clipboard text (#4836).
///
/// A `watch` channel: only the remote's latest copy matters, so a slow
/// consumer sees the newest text rather than a backlog, and a backend never
/// blocks on it. The value is the remote clipboard text (empty before the
/// first copy); every remote copy marks it changed, even when the text repeats.
pub type ClipboardTextReceiver = tokio::sync::watch::Receiver<String>;

/// Settings key of the shared "Clipboard sync" toggle: text copied on either
/// side reaches the other side's clipboard (#4836, #6927).
pub const CLIPBOARD_SYNC_KEY: &str = "clipboardSync";

/// Whether a graphical connection's settings enable clipboard sync (#4836):
/// the [`CLIPBOARD_SYNC_KEY`] boolean, defaulting to on like its schema field
/// when it is missing or not a boolean.
pub fn clipboard_sync_enabled(settings: &serde_json::Value) -> bool {
    settings
        .get(CLIPBOARD_SYNC_KEY)
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(true)
}

/// A server-certificate trust prompt raised by a graphical backend that reached
/// an untrusted certificate and needs an interactive accept/reject decision
/// (RDP, #1767). The `fingerprint` (SHA-256 of the server public key) is the
/// identity the host keys its persisted trust store on; `subject`/`issuer` are
/// best-effort human context for the dialog.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CertPrompt {
    /// SHA-256 fingerprint of the server public key (`sha256:AB:CD:…`).
    pub fingerprint: String,
    /// Certificate subject, when the backend could extract it.
    pub subject: Option<String>,
    /// Certificate issuer, when the backend could extract it.
    pub issuer: Option<String>,
    /// The host this certificate belongs to, when it is not the connection's
    /// configured host: the RDP sidecar followed a server redirection to
    /// another server (#5137). The host keys its trust store on this name
    /// instead, so the new server is trusted (or not) on its own identity and
    /// is never silently accepted under the broker's. `None` means the
    /// connection's own host.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    /// The server that redirected the session to `host` (#8475), so the
    /// trust dialog can say where the user was sent from. `None` unless `host`
    /// is a redirect target. Context only: it never changes the trust decision.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub redirected_from: Option<String>,
    /// Which redirection of the session reached `host`, counted from 1
    /// (#8475). `None` unless `host` is a redirect target.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub redirect_hop: Option<u32>,
}

/// A single decoded, dirty rectangle of the remote framebuffer.
///
/// `data` is tightly-packed RGBA (`width * height * 4` bytes), row-major, in the
/// rectangle's own coordinate space. The frontend blits it into the shared
/// `<canvas>` at (`x`, `y`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct DirtyRect {
    /// X offset of the rectangle within the framebuffer, in pixels.
    pub x: u32,
    /// Y offset of the rectangle within the framebuffer, in pixels.
    pub y: u32,
    /// Rectangle width in pixels.
    pub width: u32,
    /// Rectangle height in pixels.
    pub height: u32,
    /// Tightly-packed RGBA pixel data (`width * height * 4` bytes).
    ///
    /// The desktop app sends it to the webview as raw bytes in a binary frame
    /// message (#4291), not through this serde form. Backends should keep rects
    /// small (dirty regions only) so the payload stays bounded.
    pub data: Vec<u8>,
    /// The compressed source of `data`, when the backend received this rect as
    /// a self-describing baseline JPEG (VNC Tight, #4424).
    ///
    /// `data` stays authoritative: it is always the decoded RGBA, which keeps
    /// the VNC shadow framebuffer (CopyRect) and every RGBA-only consumer
    /// correct. The desktop app may send these bytes to a webview that decodes
    /// JPEG itself instead of `data`, cutting the IPC cost by roughly an order
    /// of magnitude for photographic content. In-process only: never part of
    /// the serde form.
    #[serde(skip)]
    #[cfg_attr(test, ts(skip))]
    pub jpeg: Option<Vec<u8>>,
}

impl DirtyRect {
    /// Whether `data`'s length matches `width * height * 4`.
    ///
    /// A malformed rect (wrong-sized buffer) must never be emitted; callers use
    /// this in debug assertions / tests.
    pub fn is_well_formed(&self) -> bool {
        // Checked: `u32::MAX² * 4` overflows `u64`, which would panic in debug
        // builds on a hostile rect — an overflow can never match any real length.
        rgba_len(self.width, self.height) == Some(self.data.len() as u64)
    }
}

/// A protocol-agnostic framebuffer update: the current full dimensions plus the
/// list of dirty rectangles that changed since the previous update.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct FrameUpdate {
    /// Full framebuffer width in pixels.
    pub width: u32,
    /// Full framebuffer height in pixels.
    pub height: u32,
    /// Dirty rectangles to blit. Empty is a valid no-op (e.g. a keep-alive).
    pub rects: Vec<DirtyRect>,
}

// ── Shared frame bounds ────────────────────────────────────────────

/// Upper bound on either framebuffer dimension, in pixels, for **every**
/// graphical backend.
///
/// Framebuffer sizes are ultimately **untrusted**: a VNC server advertises its
/// own resolution, and the RDP sidecar relays whatever the RDP server negotiated.
/// The frontend sizes an offscreen canvas straight from
/// [`FrameUpdate::width`]/[`FrameUpdate::height`], and the VNC shadow allocates
/// `width * height * 4` bytes, so without a shared cap a single hostile update
/// drives an unbounded allocation.
///
/// 8192 covers 4K/5K panels and dual-4K spans while bounding one RGBA
/// framebuffer to `8192 * 8192 * 4` = 256 MiB. It is enforced once, at the shared
/// layer every backend's frames flow through ([`FrameUpdate::sanitize`], called
/// by the desktop's frame pump), so no backend — mock, VNC or RDP — can bypass
/// it. Backends may additionally clamp lower (the mock caps at 1920).
pub const MAX_FRAMEBUFFER_DIMENSION: u32 = 8192;

/// Bytes per pixel in the shared RGBA frame contract.
pub const FRAME_BYTES_PER_PIXEL: u64 = 4;

/// Expected RGBA byte length of a `width × height` region, or `None` if the
/// product overflows `u64` (only possible for hostile, absurd dimensions).
pub fn rgba_len(width: u32, height: u32) -> Option<u64> {
    u64::from(width)
        .checked_mul(u64::from(height))?
        .checked_mul(FRAME_BYTES_PER_PIXEL)
}

/// Why a whole [`FrameUpdate`] was rejected by [`FrameUpdate::sanitize`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum FrameViolation {
    /// A framebuffer dimension was zero — nothing can be drawn into it.
    #[error("framebuffer has a zero dimension ({width}x{height})")]
    ZeroDimension {
        /// Advertised width.
        width: u32,
        /// Advertised height.
        height: u32,
    },
    /// A framebuffer dimension exceeded [`MAX_FRAMEBUFFER_DIMENSION`].
    #[error(
        "framebuffer {width}x{height} exceeds the {max}x{max} cap",
        max = MAX_FRAMEBUFFER_DIMENSION
    )]
    Oversize {
        /// Advertised width.
        width: u32,
        /// Advertised height.
        height: u32,
    },
}

/// Why a single [`DirtyRect`] was dropped by [`FrameUpdate::sanitize`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum RectViolation {
    /// Zero-width or zero-height rectangle.
    #[error("dirty rect has a zero dimension")]
    Empty,
    /// The rectangle does not lie fully within the framebuffer (including an
    /// `x + width` / `y + height` that overflows).
    #[error("dirty rect lies outside the framebuffer")]
    OutOfBounds,
    /// `data.len()` does not equal `width * height * 4`.
    #[error("dirty rect data length {actual} does not match width*height*4")]
    LengthMismatch {
        /// The actual byte length of `data`.
        actual: usize,
    },
}

/// The outcome of [`FrameUpdate::sanitize`] on an acceptable framebuffer size:
/// the frame with every invalid rectangle removed, plus what was removed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SanitizedFrame {
    /// The frame, now containing only in-bounds, well-formed rectangles.
    pub frame: FrameUpdate,
    /// Rectangles that were dropped, with the reason for each.
    pub dropped: Vec<RectViolation>,
}

impl SanitizedFrame {
    /// Whether the frame carried rectangles but **none** survived — i.e. the
    /// update was entirely garbage (as opposed to a legitimate empty resize /
    /// keep-alive, or a frame where only some rects were bad).
    pub fn is_fully_rejected(&self) -> bool {
        !self.dropped.is_empty() && self.frame.rects.is_empty()
    }
}

impl DirtyRect {
    /// Validate this rectangle against a `fb_width × fb_height` framebuffer
    /// using overflow-checked arithmetic. Never panics on hostile values.
    pub fn check_within(&self, fb_width: u32, fb_height: u32) -> Result<(), RectViolation> {
        if self.width == 0 || self.height == 0 {
            return Err(RectViolation::Empty);
        }
        let fits_x = self
            .x
            .checked_add(self.width)
            .is_some_and(|right| right <= fb_width);
        let fits_y = self
            .y
            .checked_add(self.height)
            .is_some_and(|bottom| bottom <= fb_height);
        if !fits_x || !fits_y {
            return Err(RectViolation::OutOfBounds);
        }
        if !self.is_well_formed() {
            return Err(RectViolation::LengthMismatch {
                actual: self.data.len(),
            });
        }
        Ok(())
    }
}

impl FrameUpdate {
    /// Enforce the shared frame bounds on an (untrusted) backend update.
    ///
    /// - A zero or over-[`MAX_FRAMEBUFFER_DIMENSION`] framebuffer rejects the
    ///   **whole** frame: resizing the canvas to it is never safe.
    /// - Otherwise each rectangle that is empty, extends past the framebuffer,
    ///   or whose byte length is not `width * height * 4` is dropped
    ///   individually; the valid remainder is kept.
    ///
    /// This only inspects and filters — it never allocates from the untrusted
    /// sizes — so it is safe to call on any frame a backend produces.
    pub fn sanitize(mut self) -> Result<SanitizedFrame, FrameViolation> {
        let (width, height) = (self.width, self.height);
        if width == 0 || height == 0 {
            return Err(FrameViolation::ZeroDimension { width, height });
        }
        if width > MAX_FRAMEBUFFER_DIMENSION || height > MAX_FRAMEBUFFER_DIMENSION {
            return Err(FrameViolation::Oversize { width, height });
        }
        let mut dropped = Vec::new();
        self.rects
            .retain(|rect| match rect.check_within(width, height) {
                Ok(()) => true,
                Err(violation) => {
                    dropped.push(violation);
                    false
                }
            });
        Ok(SanitizedFrame {
            frame: self,
            dropped,
        })
    }
}

/// A protocol-agnostic cursor update.
///
/// Backends emit these when the remote pointer moves or its shape changes. When
/// `shape` is `None`, only the position/visibility changed and the frontend
/// keeps the current cursor image.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct CursorUpdate {
    /// Cursor X position within the framebuffer, in pixels.
    pub x: u32,
    /// Cursor Y position within the framebuffer, in pixels.
    pub y: u32,
    /// Whether the remote cursor is visible.
    pub visible: bool,
    /// Optional new cursor shape. `None` = position/visibility change only.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub shape: Option<CursorShape>,
}

/// An RGBA cursor bitmap with its hotspot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct CursorShape {
    /// Cursor image width in pixels.
    pub width: u32,
    /// Cursor image height in pixels.
    pub height: u32,
    /// Hotspot X within the image.
    pub hotspot_x: u32,
    /// Hotspot Y within the image.
    pub hotspot_y: u32,
    /// Tightly-packed RGBA pixel data (`width * height * 4` bytes).
    pub data: Vec<u8>,
}

/// Upper bound on either cursor-bitmap dimension, in pixels.
///
/// A [`CursorShape`] is `width * height * 4` bytes of server-supplied RGBA, so
/// the frontend would size an image from untrusted dimensions. Real pointers are
/// 32–64 px (up to ~128 px under heavy HiDPI scaling); 256 leaves ample room
/// while bounding one cursor bitmap to `256 * 256 * 4` = 256 KiB. Enforced once,
/// at the shared cursor pump every backend's cursor updates flow through
/// ([`CursorUpdate::sanitize`]), so no backend — mock, VNC or RDP — can bypass it.
pub const MAX_CURSOR_DIMENSION: u32 = 256;

/// Why a [`CursorShape`] was rejected by [`CursorShape::check`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum CursorViolation {
    /// A cursor dimension was zero — there is no image to draw.
    #[error("cursor shape has a zero dimension ({width}x{height})")]
    ZeroDimension {
        /// Advertised width.
        width: u32,
        /// Advertised height.
        height: u32,
    },
    /// A cursor dimension exceeded [`MAX_CURSOR_DIMENSION`].
    #[error(
        "cursor shape {width}x{height} exceeds the {max}x{max} cap",
        max = MAX_CURSOR_DIMENSION
    )]
    Oversize {
        /// Advertised width.
        width: u32,
        /// Advertised height.
        height: u32,
    },
    /// The hotspot does not lie inside the cursor image.
    #[error("cursor hotspot ({hotspot_x},{hotspot_y}) lies outside the image")]
    HotspotOutside {
        /// Advertised hotspot X.
        hotspot_x: u32,
        /// Advertised hotspot Y.
        hotspot_y: u32,
    },
    /// `data.len()` does not equal `width * height * 4`.
    #[error("cursor shape data length {actual} does not match width*height*4")]
    LengthMismatch {
        /// The actual byte length of `data`.
        actual: usize,
    },
}

impl CursorShape {
    /// Validate this (untrusted) cursor bitmap against the shared bound:
    /// non-zero and within [`MAX_CURSOR_DIMENSION`] on both axes, hotspot
    /// strictly inside the image, and exactly `width * height * 4` bytes.
    ///
    /// Uses overflow-checked arithmetic and never allocates, so it is safe on
    /// any shape a backend produces.
    pub fn check(&self) -> Result<(), CursorViolation> {
        let (width, height) = (self.width, self.height);
        if width == 0 || height == 0 {
            return Err(CursorViolation::ZeroDimension { width, height });
        }
        if width > MAX_CURSOR_DIMENSION || height > MAX_CURSOR_DIMENSION {
            return Err(CursorViolation::Oversize { width, height });
        }
        if self.hotspot_x >= width || self.hotspot_y >= height {
            return Err(CursorViolation::HotspotOutside {
                hotspot_x: self.hotspot_x,
                hotspot_y: self.hotspot_y,
            });
        }
        let length_ok = rgba_len(width, height)
            .and_then(|len| usize::try_from(len).ok())
            .is_some_and(|len| len == self.data.len());
        if !length_ok {
            return Err(CursorViolation::LengthMismatch {
                actual: self.data.len(),
            });
        }
        Ok(())
    }
}

impl CursorUpdate {
    /// Enforce the shared cursor bound on an (untrusted) backend update.
    ///
    /// An invalid [`shape`](Self::shape) is removed — the update is kept as a
    /// position/visibility change, so the frontend keeps its current cursor
    /// image — and the violation is returned for logging. A valid shape, or an
    /// update without one, passes through unchanged.
    pub fn sanitize(mut self) -> (CursorUpdate, Option<CursorViolation>) {
        let violation = self.shape.as_ref().and_then(|shape| shape.check().err());
        if violation.is_some() {
            self.shape = None;
        }
        (self, violation)
    }
}

/// A protocol-agnostic input event travelling from the frontend to the backend.
///
/// The backend encodes it to the wire protocol (RFB `KeyEvent`/`PointerEvent`
/// or an RDP input PDU). Pointer coordinates are already reverse-scaled to
/// framebuffer pixels by the shared frontend helper before they arrive here.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum InputEvent {
    /// A key press or release, keyed by a protocol-agnostic identifier
    /// (the browser `KeyboardEvent.code`, e.g. `"Enter"`, `"KeyA"`, `"ControlLeft"`).
    Key {
        /// Physical key identifier (`KeyboardEvent.code`).
        code: String,
        /// `true` for keydown, `false` for keyup.
        pressed: bool,
        /// The X11 keysym of the character the user's keyboard layout produced
        /// (`KeyboardEvent.key`), for a printable key (#6929). VNC types this
        /// instead of the US character at the physical position; protocols that
        /// send scancodes (RDP) ignore it. `None` for non-printing keys, which
        /// map from `code`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        keysym: Option<u32>,
    },
    /// A pointer move / button change. `buttons` is a bitmask matching the DOM
    /// `MouseEvent.buttons` convention (bit 0 = left, bit 1 = right, bit 2 = middle).
    Pointer {
        /// X in framebuffer pixels.
        x: u32,
        /// Y in framebuffer pixels.
        y: u32,
        /// Pressed-button bitmask (DOM `MouseEvent.buttons` convention).
        buttons: u8,
    },
    /// A scroll-wheel event, in framebuffer pixels-ish deltas.
    Wheel {
        /// X in framebuffer pixels.
        x: u32,
        /// Y in framebuffer pixels.
        y: u32,
        /// Horizontal wheel delta.
        delta_x: f64,
        /// Vertical wheel delta.
        delta_y: f64,
    },
}

/// An authentication scheme a graphical backend can negotiate.
///
/// The shared connection editor is protocol-blind; a backend advertises what it
/// supports so the frontend can, e.g., show a security warning for insecure
/// schemes. Serialized lowercase.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AuthKind {
    /// No authentication (open server).
    None,
    /// A single password (classic VNC / RFB).
    Password,
    /// Username + password (RDP, VeNCrypt).
    UsernamePassword,
    /// Network Level Authentication (RDP CredSSP).
    Nla,
}

/// Static descriptor of what a graphical backend supports.
///
/// Advertised by [`GraphicalBackend::graphical_capabilities`] so the shared
/// frontend can enable/disable toolbar affordances (clipboard button, view-only
/// badge) without knowing the protocol.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphicalCapabilities {
    /// Authentication schemes this backend can negotiate.
    pub auth_kinds: Vec<AuthKind>,
    /// Whether the backend can request a new session resolution at runtime
    /// (RDP Display Control Channel / VNC `SetDesktopSize`).
    pub supports_dynamic_resize: bool,
    /// Whether the backend syncs text clipboard both ways.
    pub supports_clipboard: bool,
    /// Whether the backend bridges clipboard **images**: RDP yes
    /// (CLIPRDR `CF_DIB`); VNC once the server announces the RFB Extended
    /// Clipboard's `dib` format (#3472) — so it can change after connect.
    /// Defaults to `false` when absent.
    #[serde(default)]
    pub supports_clipboard_image: bool,
    /// Whether the backend can run in view-only mode (input suppressed).
    pub view_only_capable: bool,
    /// Multi-monitor support (#3696): whether the backend can open a session
    /// spanning several monitors, and how many. Defaults to unsupported when
    /// absent.
    #[serde(default)]
    pub multi_monitor: super::graphical_monitors::MultiMonitorCapability,
}

/// Metadata for one file the remote copied to its clipboard, surfaced to the
/// host so it can offer the file for a local paste and fetch the bytes on demand
/// — **delayed rendering** (#1793).
///
/// The [`index`](Self::index) is the file's position in the remote's advertised
/// file list; it is the opaque token the host passes back to
/// [`GraphicalBackend::fetch_remote_clipboard_file`] to pull the bytes. The
/// remote only ever selects an advertised index, never a path, so it can never
/// coax the host into fetching a file it did not copy. `name`/`relative_path`
/// are already sanitized by the backend before they are surfaced (no `..`,
/// absolute paths, drive letters, `:`/NUL, or reserved device names), but the
/// host re-validates them before they reach any local path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct RemoteClipboardFile {
    /// Sanitized basename (no path separators).
    pub name: String,
    /// Sanitized `/`-separated directory portion within the copied collection, or
    /// `None` for a top-level entry — lets the host rebuild a copied tree.
    pub relative_path: Option<String>,
    /// File size when the remote advertised it; `None` means "resolve on fetch".
    #[cfg_attr(test, ts(type = "number | null"))]
    pub size: Option<u64>,
    /// Whether this entry is a directory (no bytes to fetch, offered only so the
    /// host can recreate the folder).
    pub is_dir: bool,
    /// Position in the remote's advertised file list — the fetch token.
    pub index: u32,
}

/// The security protocol a remote-desktop session negotiated with its server
/// (#9119) — which decides whether the credentials were checked while the
/// session was established.
///
/// In RDP's Auto mode the server picks: with CredSSP (NLA) the server verifies
/// the credentials before the session starts; with plain TLS the client skips
/// CredSSP and the server decides only inside the session, after a Test has
/// torn down. Serialized camelCase (`"credSsp"`, `"tls"`) for the Test
/// connection's result.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum NegotiatedSecurity {
    /// CredSSP / Network Level Authentication: the server checked the
    /// credentials before the session became active.
    CredSsp,
    /// TLS without CredSSP: the credentials travel in the session's logon and
    /// were not checked while the session was established.
    Tls,
}

/// The shared graphical-session lifecycle state.
///
/// Identical for every protocol: the frontend renders overlays and the tab
/// state-dot purely from this. Serialized camelCase for the
/// `remote-desktop-state` event payload.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum GraphicalState {
    /// Establishing the transport (TCP / TLS).
    Connecting,
    /// Transport up, negotiating authentication.
    Authenticating,
    /// Authenticated and painting frames.
    Active,
    /// A resize was requested; awaiting the new resolution.
    Resizing,
    /// The connection dropped unexpectedly and no automatic retry is running:
    /// auto-reconnect is off, its attempt budget is exhausted, or the drop was
    /// non-retryable (a hostile frame stream). The frontend shows the manual
    /// reconnect prompt. A drop that *will* be retried goes straight to
    /// [`Reconnecting`](Self::Reconnecting).
    Disconnected,
    /// Actively retrying after an unexpected drop.
    Reconnecting,
    /// The server ended the session on purpose — the user logged off remotely
    /// or an administrator disconnected it. Never auto-reconnected; the
    /// frontend offers a manual Reconnect.
    ServerClosed,
    /// Authentication was rejected.
    AuthFailed,
    /// The transport failed to establish (network / TLS error).
    ConnectFailed,
    /// The session ended (user disconnect or dismissed error). Terminal state.
    Closed,
}

impl GraphicalState {
    /// Whether this is a terminal state (no further transitions).
    pub fn is_terminal(self) -> bool {
        matches!(
            self,
            GraphicalState::Closed | GraphicalState::ServerClosed | GraphicalState::ConnectFailed
        )
    }

    /// Whether a session in this state is live (painting or about to).
    pub fn is_live(self) -> bool {
        matches!(self, GraphicalState::Active | GraphicalState::Resizing)
    }
}

/// Maximum automatic reconnect attempts after an unexpected drop — the shared
/// reconnect policy's budget (#3730), the same one terminal tabs,
/// tunnels, the agent transport and monitoring use.
pub const MAX_RECONNECT_ATTEMPTS: u32 =
    crate::reconnect_backoff::policy_for(crate::reconnect_backoff::ReconnectKind::Graphical)
        .max_attempts as u32;

/// Pure, protocol-agnostic driver of the shared session state machine.
///
/// Holds no I/O; it exists so the transition rules are unit-testable without a
/// backend or Tauri. The
/// [`GraphicalSessionManager`](../../session) drives it in response to backend
/// and user events and emits `remote-desktop-state` on each change.
///
/// It does **not** own the reconnect budget (#4321): the session supervisor
/// runs the canonical `reconnect_reducer` engine, which decides whether
/// another attempt is allowed, and reports each attempt here through
/// [`enter_reconnecting`](Self::enter_reconnecting) so the emitted state
/// carries the attempt the frontend renders.
///
/// [`Closed`](GraphicalState::Closed) — the user's Stop / disconnect — is
/// sticky: no later backend or reconnect event leaves it.
#[derive(Debug, Clone)]
pub struct SessionStateMachine {
    state: GraphicalState,
    reconnect_attempt: u32,
}

impl Default for SessionStateMachine {
    fn default() -> Self {
        Self::new()
    }
}

impl SessionStateMachine {
    /// Create a machine in the initial `Connecting` state.
    pub fn new() -> Self {
        Self {
            state: GraphicalState::Connecting,
            reconnect_attempt: 0,
        }
    }

    /// The current state.
    pub fn state(&self) -> GraphicalState {
        self.state
    }

    /// The auto-reconnect attempt most recently entered (1-based), or `0` when
    /// none has run since the last successful `Active`.
    pub fn reconnect_attempt(&self) -> u32 {
        self.reconnect_attempt
    }

    /// Whether the user ended the session (sticky).
    fn is_closed(&self) -> bool {
        self.state == GraphicalState::Closed
    }

    /// Move to `target` unless the user already closed the session.
    fn set(&mut self, target: GraphicalState) -> GraphicalState {
        if !self.is_closed() {
            self.state = target;
        }
        self.state
    }

    /// The transport came up; move `Connecting`/`Reconnecting` → `Authenticating`.
    pub fn transport_up(&mut self) -> GraphicalState {
        if matches!(
            self.state,
            GraphicalState::Connecting | GraphicalState::Reconnecting
        ) {
            self.state = GraphicalState::Authenticating;
        }
        self.state
    }

    /// Authentication succeeded and the first frame arrived; become `Active`.
    ///
    /// Resets the reconnect attempt — a fresh live session starts over.
    pub fn activated(&mut self) -> GraphicalState {
        if matches!(
            self.state,
            GraphicalState::Authenticating
                | GraphicalState::Connecting
                | GraphicalState::Reconnecting
                | GraphicalState::Resizing
        ) {
            self.state = GraphicalState::Active;
            self.reconnect_attempt = 0;
        }
        self.state
    }

    /// A resize was requested while `Active`.
    pub fn resize_requested(&mut self) -> GraphicalState {
        if self.state == GraphicalState::Active {
            self.state = GraphicalState::Resizing;
        }
        self.state
    }

    /// The new resolution arrived; `Resizing` → `Active`.
    pub fn resize_complete(&mut self) -> GraphicalState {
        if self.state == GraphicalState::Resizing {
            self.state = GraphicalState::Active;
        }
        self.state
    }

    /// The reconnect engine started auto-reconnect attempt `attempt` (1-based);
    /// move to `Reconnecting` from any state but `Closed`. The engine has
    /// already checked its budget, so there is no cap here.
    pub fn enter_reconnecting(&mut self, attempt: u32) -> GraphicalState {
        if !self.is_closed() {
            self.state = GraphicalState::Reconnecting;
            self.reconnect_attempt = attempt;
        }
        self.state
    }

    /// The session dropped and no automatic retry is running (auto-reconnect
    /// off, budget spent, or a non-retryable drop): rest in `Disconnected`, the
    /// manual reconnect prompt. Keeps the last attempt for the overlay.
    pub fn disconnected(&mut self) -> GraphicalState {
        self.set(GraphicalState::Disconnected)
    }

    /// Authentication was rejected.
    pub fn auth_failed(&mut self) -> GraphicalState {
        self.set(GraphicalState::AuthFailed)
    }

    /// The transport failed to establish.
    pub fn connect_failed(&mut self) -> GraphicalState {
        self.set(GraphicalState::ConnectFailed)
    }

    /// The server ended the session on purpose (a remote logoff, an admin
    /// disconnect): rest in `ServerClosed` with no automatic retry.
    pub fn server_closed(&mut self) -> GraphicalState {
        self.set(GraphicalState::ServerClosed)
    }

    /// The user (or a manual dismiss) ended the session. Always terminal.
    pub fn closed(&mut self) -> GraphicalState {
        self.state = GraphicalState::Closed;
        self.state
    }
}

/// Framebuffer-oriented capability trait, the sibling of
/// [`ConnectionType`](super::ConnectionType).
///
/// Exposed via [`ConnectionType::graphical()`](super::ConnectionType::graphical)
/// once a graphical connection is connected. All methods take `&self` (interior
/// mutability behind channels/mutexes) so a single `&dyn GraphicalBackend` can
/// be shared by the frame pump and the command handlers.
#[async_trait::async_trait]
pub trait GraphicalBackend: Send + Sync {
    /// Static capability descriptor (auth kinds, dynamic resize, clipboard, view-only).
    fn graphical_capabilities(&self) -> GraphicalCapabilities;

    /// Subscribe to decoded frame updates.
    ///
    /// Returns a receiver yielding [`FrameUpdate`]s. Like
    /// [`ConnectionType::subscribe_output`](super::ConnectionType::subscribe_output),
    /// only one subscriber is active at a time; calling again replaces it.
    fn subscribe_frames(&self) -> FrameReceiver;

    /// Subscribe to cursor updates.
    fn subscribe_cursor(&self) -> CursorReceiver;

    /// Forward a protocol-agnostic input event to the remote.
    ///
    /// No-op when the session is view-only.
    async fn send_input(&self, event: InputEvent) -> Result<(), SessionError>;

    /// Request a new session resolution in pixels.
    ///
    /// Backends that cannot resize the remote keep the negotiated resolution and
    /// return `Ok(())`; the frontend scales the canvas instead. A backend whose
    /// remote refused (or turned out not to support) a client resize may return
    /// an error carrying the user-facing reason (VNC, #3463); the session keeps
    /// running at its current size either way.
    async fn resize(&self, width_px: u16, height_px: u16) -> Result<(), SessionError>;

    /// [`resize`](Self::resize) carrying the client's display scale in percent
    /// (200 on a Retina screen, #6928), so a server that can scale its UI does.
    ///
    /// The default ignores the scale; RDP passes it on as the desktop scale
    /// factor of its Display Control layout.
    async fn resize_scaled(
        &self,
        width_px: u16,
        height_px: u16,
        scale_percent: Option<u32>,
    ) -> Result<(), SessionError> {
        let _ = scale_percent;
        self.resize(width_px, height_px).await
    }

    /// Ask the backend to re-emit a full framebuffer frame.
    ///
    /// Used when a window (re)attaches to a still-live session — a cross-window
    /// tab move (#1904). The framebuffer is canvas memory in the source window
    /// and cannot cross a native-window boundary, so the destination canvas is
    /// blank/stale until the next full frame. This forces a prompt repaint
    /// instead of waiting for the protocol's next natural keyframe. Backends that
    /// cannot force a keyframe return `Ok(())` (the default); the frontend then
    /// simply waits for the next natural frame.
    async fn request_full_frame(&self) -> Result<(), SessionError> {
        Ok(())
    }

    /// The session's current monitor layout in **framebuffer** coordinates
    /// (#3696): one rectangle per remote monitor, `(0, 0)` being the top-left
    /// of the combined framebuffer. The frontend offers a per-monitor viewport
    /// for each. Empty (the default) for a single-monitor session.
    fn monitor_layout(&self) -> Vec<super::graphical_monitors::MonitorRect> {
        Vec::new()
    }

    /// Replace the session's monitor layout at runtime (#3696) — e.g. after a
    /// local display was added in the "all local displays" mode. Backends
    /// without multi-monitor support keep their layout and return `Ok(())`.
    async fn set_monitor_layout(
        &self,
        _layout: super::graphical_monitors::MonitorLayout,
    ) -> Result<(), SessionError> {
        Ok(())
    }

    /// Read the remote clipboard text, if any / supported.
    async fn get_clipboard(&self) -> Option<String>;

    /// Push local clipboard text to the remote.
    async fn set_clipboard(&self, text: String) -> Result<(), SessionError>;

    /// The image the remote most recently copied to its clipboard,
    /// already converted to RGBA and validated against the clipboard-image caps.
    /// `None` when the backend has no image clipboard, or the remote's latest
    /// copy was not an image. Defaults to `None`.
    async fn get_clipboard_image(&self) -> Option<super::ClipboardImage> {
        None
    }

    /// Push a local clipboard image to the remote. The caller has
    /// validated it against the clipboard-image caps. View-only sessions drop it
    /// (`Ok(())`). Backends without an image clipboard (a VNC server without
    /// Extended Clipboard `dib`) return [`SessionError::NotRunning`]. Defaults to
    /// unsupported.
    async fn set_clipboard_image(&self, image: super::ClipboardImage) -> Result<(), SessionError> {
        let _ = image;
        Err(SessionError::NotRunning(
            "image clipboard is not supported by this backend".to_string(),
        ))
    }

    /// The files the remote most recently copied to its clipboard, surfaced for a
    /// local paste (#1793). Empty when the backend does not support remote→host
    /// file transfer, the feature is not opted in, or the remote copied no files
    /// (it copied text, an image, or nothing). The bytes are **not** fetched here
    /// — that is deferred to [`Self::fetch_remote_clipboard_file`], which pulls
    /// them on the paste gesture (delayed rendering). Defaults to empty.
    async fn remote_clipboard_files(&self) -> Vec<RemoteClipboardFile> {
        Vec::new()
    }

    /// Fetch the bytes of one surfaced remote-clipboard file on demand (delayed
    /// rendering, #1793), streaming them into a sanitized, bounded local staging
    /// file and returning its path. `index` is the
    /// [`RemoteClipboardFile::index`] of an entry a prior
    /// [`Self::remote_clipboard_files`] surfaced — the only files a fetch can
    /// name. Backends without remote→host file transfer return
    /// [`SessionError::NotRunning`]. Defaults to unsupported.
    async fn fetch_remote_clipboard_file(
        &self,
        index: u32,
    ) -> Result<std::path::PathBuf, SessionError> {
        let _ = index;
        Err(SessionError::NotRunning(
            "remote clipboard file transfer is not supported by this backend".to_string(),
        ))
    }

    /// Subscribe to interactive server-certificate trust prompts (#1767).
    ///
    /// Backends that never need a trust decision (VNC, the mock) return `None`
    /// (the default); the RDP sidecar returns a receiver that yields a
    /// [`CertPrompt`] whenever the server presents an untrusted certificate. The
    /// [`GraphicalSessionManager`](../../../termihub/session) consults its trust
    /// store and either auto-accepts or surfaces the prompt to the user.
    fn subscribe_cert_prompts(&self) -> Option<CertPromptReceiver> {
        None
    }

    /// Subscribe to server-originated clipboard text changes (#4836).
    ///
    /// Each remote copy (VNC `ServerCutText`, RDP CLIPRDR text) updates the
    /// returned receiver, so the desktop can push it into an open clipboard
    /// panel instead of waiting for the next [`Self::get_clipboard`] pull.
    /// Backends without a text clipboard return `None` (the default). Only
    /// meaningful once connected; a fresh backend instance after a reconnect
    /// hands out a fresh receiver.
    fn subscribe_clipboard(&self) -> Option<ClipboardTextReceiver> {
        None
    }

    /// Deliver the user's (or trust store's) verdict for a pending
    /// [`CertPrompt`] (#1767): `accept` proceeds with the connection, and
    /// `remember` reports whether the host persisted the fingerprint (the
    /// backend does not persist anything itself). No-op for backends that never
    /// prompt.
    async fn send_cert_decision(&self, accept: bool, remember: bool) -> Result<(), SessionError> {
        let _ = (accept, remember);
        Ok(())
    }

    /// Wait until the session reaches a **definitive connect outcome**: `Ok(())`
    /// once it is established (connected and authenticated), or the typed
    /// reason it failed (#4320).
    ///
    /// Backends that establish (and authenticate) inside `connect()` — VNC, the
    /// mock — are already established when `connect()` returns, so the default
    /// resolves immediately. The RDP sidecar negotiates TCP, TLS and CredSSP/NLA
    /// asynchronously *after* `connect()` returns; it resolves once the sidecar
    /// reports the session active, or fails with the sidecar's typed failure
    /// ([`fatal_error`](Self::fatal_error)) once it gives up. Test connection
    /// awaits this, bounded by its own timeout and cancel, so it reports a real
    /// verdict instead of "the helper started". A pending certificate prompt
    /// ([`subscribe_cert_prompts`](Self::subscribe_cert_prompts)) blocks it
    /// until a decision is sent.
    async fn wait_until_established(&self) -> Result<(), SessionError> {
        Ok(())
    }

    /// The backend's own lifecycle while it establishes the session (#6062), for a
    /// backend that does so after `connect()` returned: the RDP sidecar reports
    /// `Connecting` while it dials and `Authenticating` once it signs in. `None`
    /// (the default) for a backend that is established when `connect()` returns;
    /// the host then reports `Authenticating` itself, before `connect()`.
    fn connect_states(&self) -> Option<tokio::sync::watch::Receiver<GraphicalState>> {
        None
    }

    /// The security protocol the session negotiated (#9119), once the backend
    /// knows it. The RDP sidecar reports it after the X.224 negotiation; `None`
    /// (the default) for a backend with no such choice, or before it is known.
    fn negotiated_security(&self) -> Option<NegotiatedSecurity> {
        None
    }

    /// The typed reason this backend's session ended fatally, when the backend
    /// learned one **after** `connect()` returned (#3390).
    ///
    /// Backends that establish (and authenticate) inside `connect()` report
    /// connect failures from `connect()` itself. VNC returns
    /// [`SessionError::ProtocolError`] once a running session ended because the
    /// server sent data it cannot handle, or its driver panicked (#3479); the
    /// mock returns `None` (the default). The RDP sidecar negotiates asynchronously, so a rejected
    /// credential only surfaces once its frame stream has closed; it then
    /// returns [`SessionError::AuthFailed`] for a credential rejection or
    /// [`SessionError::ConnectionFailed`] for any other connect-time failure.
    /// The session supervisor consults this when the frame stream ends, so an
    /// auth rejection rests in `AuthFailed` instead of burning auto-reconnect
    /// attempts, and a protocol error rests in `Disconnected` with its reason
    /// instead of re-dialling into the same server behaviour. `None` means "no
    /// typed reason" — an ordinary drop.
    fn fatal_error(&self) -> Option<SessionError> {
        None
    }

    /// The side channel this backend's own transport offers for file transfer
    /// (#4191): VNC's SSH tunnel resolves to a
    /// [`FileSideChannelKind::Ssh`](super::FileSideChannelKind::Ssh) channel on
    /// the SSH host.
    ///
    /// `None` (the default) when the transport has no side channel, the
    /// connection did not opt into file transfer, or the session is view-only.
    /// An agent route is not visible here — the backend dials a loopback port
    /// forward — so the desktop's graphical session manager resolves that one
    /// and gives it precedence
    /// ([`resolve_file_side_channel`](super::graphical_files::resolve_file_side_channel)).
    fn file_side_channel(&self) -> Option<super::FileSideChannel> {
        None
    }

    /// The authenticated SSH session carrying this backend's transport, for
    /// opening an SFTP subsystem channel on it (#4191) — no second login, and the
    /// host key was already verified when the tunnel connected.
    ///
    /// Returned only when [`file_side_channel`](Self::file_side_channel) is an
    /// SSH channel, and only while the tunnel is up: the session is disconnected
    /// when the tunnel is torn down (its cancellation token fires), which ends
    /// every SFTP channel opened on it. `None` by default.
    #[cfg(feature = "ssh")]
    fn file_side_channel_ssh_session(
        &self,
    ) -> Option<std::sync::Arc<crate::backends::ssh::handler::SshSession>> {
        None
    }

    /// The filesystem [`file_side_channel_ssh_session`](Self::file_side_channel_ssh_session)
    /// reaches, derived from the config the tunnel dialled (#5439), so the
    /// side channel's browser reports the same identity as a direct SFTP
    /// session to that server. `None` by default: no identity, never taken
    /// for another session's filesystem.
    #[cfg(feature = "ssh")]
    fn file_side_channel_identity(&self) -> Option<crate::files::shared_fs::FilesystemIdentity> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn _assert_object_safe(_: &dyn GraphicalBackend) {}

    #[test]
    fn dirty_rect_well_formed_check() {
        let ok = DirtyRect {
            x: 0,
            y: 0,
            width: 2,
            height: 1,
            data: vec![0; 8],
            jpeg: None,
        };
        assert!(ok.is_well_formed());
        let bad = DirtyRect {
            x: 0,
            y: 0,
            width: 2,
            height: 1,
            data: vec![0; 7],
            jpeg: None,
        };
        assert!(!bad.is_well_formed());
    }

    #[test]
    fn input_event_serializes_tagged() {
        let ev = InputEvent::Key {
            code: "Enter".to_string(),
            pressed: true,
            keysym: None,
        };
        let json = serde_json::to_value(&ev).unwrap();
        assert_eq!(json["kind"], "key");
        assert_eq!(json["code"], "Enter");
        assert_eq!(json["pressed"], true);

        let ptr = InputEvent::Pointer {
            x: 10,
            y: 20,
            buttons: 1,
        };
        let json = serde_json::to_value(&ptr).unwrap();
        assert_eq!(json["kind"], "pointer");
        assert_eq!(json["x"], 10);
    }

    #[test]
    fn graphical_state_serializes_camel_case() {
        let json = serde_json::to_value(GraphicalState::ServerClosed).unwrap();
        assert_eq!(json, serde_json::json!("serverClosed"));
        let json = serde_json::to_value(GraphicalState::Connecting).unwrap();
        assert_eq!(json, serde_json::json!("connecting"));
    }

    #[test]
    fn happy_path_reaches_active() {
        let mut sm = SessionStateMachine::new();
        assert_eq!(sm.state(), GraphicalState::Connecting);
        assert_eq!(sm.transport_up(), GraphicalState::Authenticating);
        assert_eq!(sm.activated(), GraphicalState::Active);
        assert!(sm.state().is_live());
    }

    #[test]
    fn resize_round_trip() {
        let mut sm = SessionStateMachine::new();
        sm.transport_up();
        sm.activated();
        assert_eq!(sm.resize_requested(), GraphicalState::Resizing);
        assert_eq!(sm.resize_complete(), GraphicalState::Active);
    }

    #[test]
    fn resize_requested_only_from_active() {
        let mut sm = SessionStateMachine::new();
        // Still Connecting — resize request must be ignored.
        assert_eq!(sm.resize_requested(), GraphicalState::Connecting);
    }

    #[test]
    fn enter_reconnecting_tracks_the_engine_attempt_without_a_cap_of_its_own() {
        // The canonical reconnect engine owns the budget (#4321); the machine
        // only records which attempt is running, whatever number it is.
        let mut sm = SessionStateMachine::new();
        sm.transport_up();
        sm.activated();
        for attempt in 1..=MAX_RECONNECT_ATTEMPTS + 2 {
            assert_eq!(sm.enter_reconnecting(attempt), GraphicalState::Reconnecting);
            assert_eq!(sm.reconnect_attempt(), attempt);
        }
    }

    #[test]
    fn disconnected_rests_from_any_open_state_and_keeps_the_attempt() {
        for prepare in [
            |_: &mut SessionStateMachine| {},
            |sm: &mut SessionStateMachine| {
                sm.transport_up();
            },
            |sm: &mut SessionStateMachine| {
                sm.transport_up();
                sm.activated();
            },
            |sm: &mut SessionStateMachine| {
                sm.enter_reconnecting(4);
            },
        ] {
            let mut sm = SessionStateMachine::new();
            prepare(&mut sm);
            let attempt = sm.reconnect_attempt();
            assert_eq!(sm.disconnected(), GraphicalState::Disconnected);
            assert_eq!(sm.reconnect_attempt(), attempt);
        }
    }

    #[test]
    fn activation_resets_the_reconnect_attempt() {
        let mut sm = SessionStateMachine::new();
        sm.transport_up();
        sm.activated();
        sm.enter_reconnecting(3);
        assert_eq!(sm.reconnect_attempt(), 3);
        // A genuine reconnect that reaches Active starts the count over.
        sm.transport_up();
        sm.activated();
        assert_eq!(sm.reconnect_attempt(), 0);
    }

    #[test]
    fn auth_failure_is_not_live() {
        let mut sm = SessionStateMachine::new();
        sm.transport_up();
        assert_eq!(sm.auth_failed(), GraphicalState::AuthFailed);
        assert!(!sm.state().is_live());
        assert!(!sm.state().is_terminal());
    }

    #[test]
    fn closed_and_server_closed_are_terminal() {
        let mut sm = SessionStateMachine::new();
        assert_eq!(sm.closed(), GraphicalState::Closed);
        assert!(sm.state().is_terminal());

        let mut sm2 = SessionStateMachine::new();
        sm2.transport_up();
        sm2.activated();
        assert_eq!(sm2.server_closed(), GraphicalState::ServerClosed);
        assert!(sm2.state().is_terminal());
    }

    #[test]
    fn server_close_during_a_reconnect_keeps_the_attempt() {
        let mut sm = SessionStateMachine::new();
        sm.enter_reconnecting(2);
        assert_eq!(sm.server_closed(), GraphicalState::ServerClosed);
        assert_eq!(sm.reconnect_attempt(), 2);
    }

    #[test]
    fn a_user_close_is_sticky() {
        // The user's Stop (#4321): nothing a backend or the reconnect engine
        // reports afterwards may reopen the session.
        let mut sm = SessionStateMachine::new();
        sm.transport_up();
        sm.activated();
        sm.closed();
        assert_eq!(sm.enter_reconnecting(1), GraphicalState::Closed);
        assert_eq!(sm.disconnected(), GraphicalState::Closed);
        assert_eq!(sm.server_closed(), GraphicalState::Closed);
        assert_eq!(sm.auth_failed(), GraphicalState::Closed);
        assert_eq!(sm.connect_failed(), GraphicalState::Closed);
        assert_eq!(sm.transport_up(), GraphicalState::Closed);
        assert_eq!(sm.activated(), GraphicalState::Closed);
        assert_eq!(sm.reconnect_attempt(), 0);
    }

    #[test]
    fn shared_field_base_groups_and_keys() {
        let groups = shared_field_base(5900).into_groups();
        let keys: Vec<&str> = groups.iter().map(|g| g.key.as_str()).collect();
        assert_eq!(
            keys,
            vec![
                "connection",
                "authentication",
                "display",
                "features",
                "advanced"
            ]
        );
        // The shared base carries the credential + display + feature rows every
        // graphical protocol shares; a protocol backend appends only its own group.
        let all_field_keys: Vec<&str> = groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .map(|f| f.key.as_str())
            .collect();
        for expected in [
            "host",
            "port",
            "username",
            "password",
            "savePassword",
            "scaleMode",
            "viewOnly",
            "clipboardSync",
            "autoReconnect",
            "connectTimeoutSecs",
        ] {
            assert!(
                all_field_keys.contains(&expected),
                "shared base must contain {expected}"
            );
        }
        // One save option, the key every other type uses (#3818): the legacy
        // `saveToStore` row was never read, so it must not come back.
        assert!(!all_field_keys.contains(&"saveToStore"));
    }

    #[test]
    fn scale_mode_speaks_of_the_tab_in_one_line() {
        // #9448: one word ("tab") for what the remote desktop fills, no
        // "framebuffer", and a one-line description; the per-option help lives
        // in the frontend's choice help.
        let groups = shared_field_base(5900).into_groups();
        let field = groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == "scaleMode")
            .expect("scaleMode row");
        assert_eq!(
            field.description.as_deref(),
            Some("How the remote desktop fits this tab")
        );
        let FieldType::Select { options } = &field.field_type else {
            panic!("scaleMode must be a select");
        };
        let labels: Vec<(&str, &str)> = options
            .iter()
            .map(|o| (o.value.as_str(), o.label.as_str()))
            .collect();
        assert_eq!(
            labels,
            vec![
                ("fit", "Fit to tab"),
                ("pixel", "1:1 pixel"),
                ("match", "Resize remote to tab")
            ]
        );
    }

    #[test]
    fn shared_field_base_exposes_unified_connect_timeout() {
        // #4402: the graphical editor exposes the unified connect timeout under
        // the same key and label as SSH/telnet, bounded like the backends.
        let groups = shared_field_base(5900).into_groups();
        let field = groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == super::super::CONNECT_TIMEOUT_KEY)
            .expect("the shared base must expose connectTimeoutSecs");
        assert_eq!(field.key, "connectTimeoutSecs");
        assert_eq!(field.label, "Connect timeout (s)");
        assert!(!field.required);
        assert_eq!(field.default, Some(serde_json::json!(30)));
        assert!(
            matches!(
                field.field_type,
                FieldType::Number {
                    min: Some(min),
                    max: Some(max),
                } if min == 1.0 && max == 600.0
            ),
            "unexpected field type: {:?}",
            field.field_type
        );
        assert_eq!(GRAPHICAL_CONNECT_TIMEOUT_DEFAULT_SECS, 30);
        assert_eq!(GRAPHICAL_CONNECT_TIMEOUT_MAX_SECS, 600);
    }

    #[test]
    fn shared_field_base_connection_holds_only_the_address() {
        // #5835: the SSH tunnel group a backend inserts after Connection sits
        // right after Host / Port; the password follows the username.
        let groups = shared_field_base(5900).into_groups();
        let keys =
            |i: usize| -> Vec<&str> { groups[i].fields.iter().map(|f| f.key.as_str()).collect() };
        assert_eq!(keys(0), vec!["host", "port"]);
        assert_eq!(keys(1), vec!["username", "password", "savePassword"]);
    }

    /// #8300: VNC and RDP's save switch carries the one label and
    /// description every connection type shares.
    #[test]
    fn shared_field_base_save_switch_uses_shared_label() {
        use super::super::save_password::{
            SAVE_PASSWORD_DESCRIPTION, SAVE_PASSWORD_KEY, SAVE_PASSWORD_LABEL,
        };
        let groups = shared_field_base(5900).into_groups();
        let field = groups
            .iter()
            .flat_map(|g| g.fields.iter())
            .find(|f| f.key == SAVE_PASSWORD_KEY)
            .expect("the shared base must expose savePassword");
        assert_eq!(field.label, SAVE_PASSWORD_LABEL);
        assert_eq!(
            field.description.as_deref(),
            Some(SAVE_PASSWORD_DESCRIPTION)
        );
    }

    #[test]
    fn shared_field_base_port_default_is_protocol_supplied() {
        let groups = shared_field_base(3389).into_groups();
        let port = groups[0].fields.iter().find(|f| f.key == "port").unwrap();
        assert_eq!(port.default, Some(serde_json::json!(3389)));
    }

    #[test]
    fn graphical_capabilities_round_trip() {
        let caps = GraphicalCapabilities {
            auth_kinds: vec![AuthKind::Password, AuthKind::None],
            supports_dynamic_resize: true,
            supports_clipboard: true,
            supports_clipboard_image: false,
            view_only_capable: true,
            multi_monitor: super::super::graphical_monitors::MultiMonitorCapability::supported(),
        };
        let json = serde_json::to_value(&caps).unwrap();
        assert_eq!(json["supportsDynamicResize"], true);
        assert_eq!(json["viewOnlyCapable"], true);
        assert_eq!(
            json["multiMonitor"],
            serde_json::json!({ "supported": true, "maxMonitors": 16 })
        );
        let back: GraphicalCapabilities = serde_json::from_value(json.clone()).unwrap();
        assert_eq!(back.auth_kinds.len(), 2);
        assert_eq!(back, caps);

        // Capabilities serialized before #3696 carry no multi-monitor field.
        let mut legacy = json;
        legacy.as_object_mut().unwrap().remove("multiMonitor");
        let back: GraphicalCapabilities = serde_json::from_value(legacy).unwrap();
        assert!(!back.multi_monitor.supported);
    }

    // ── Shared frame bounds: hostile frame streams ─────────────────────

    fn rect(x: u32, y: u32, width: u32, height: u32) -> DirtyRect {
        DirtyRect {
            x,
            y,
            width,
            height,
            data: vec![0u8; (width as usize) * (height as usize) * 4],
            jpeg: None,
        }
    }

    fn frame(width: u32, height: u32, rects: Vec<DirtyRect>) -> FrameUpdate {
        FrameUpdate {
            width,
            height,
            rects,
        }
    }

    #[test]
    fn sanitize_accepts_well_formed_frame_unchanged() {
        let f = frame(640, 480, vec![rect(0, 0, 640, 480), rect(10, 20, 4, 4)]);
        let out = f.clone().sanitize().expect("valid frame");
        assert_eq!(out.frame, f);
        assert!(out.dropped.is_empty());
        assert!(!out.is_fully_rejected());
    }

    #[test]
    fn sanitize_accepts_frame_at_exact_cap() {
        let max = MAX_FRAMEBUFFER_DIMENSION;
        let out = frame(max, max, Vec::new()).sanitize().expect("at cap");
        assert_eq!((out.frame.width, out.frame.height), (max, max));
        // An empty resize / keep-alive is not "fully rejected".
        assert!(!out.is_fully_rejected());
    }

    #[test]
    fn sanitize_rejects_oversize_framebuffer_before_any_allocation() {
        // Server-advertised 65535x65535 (RFB u16 max) and u32::MAX: rejected on
        // the dimensions alone — no rect data is ever sized from them.
        for (w, h) in [
            (MAX_FRAMEBUFFER_DIMENSION + 1, 1),
            (1, MAX_FRAMEBUFFER_DIMENSION + 1),
            (65_535, 65_535),
            (u32::MAX, u32::MAX),
        ] {
            assert_eq!(
                frame(w, h, Vec::new()).sanitize(),
                Err(FrameViolation::Oversize {
                    width: w,
                    height: h
                }),
                "{w}x{h} must be rejected"
            );
        }
    }

    #[test]
    fn sanitize_rejects_zero_dimension_framebuffer() {
        assert_eq!(
            frame(0, 480, vec![rect(0, 0, 1, 1)]).sanitize(),
            Err(FrameViolation::ZeroDimension {
                width: 0,
                height: 480
            })
        );
    }

    #[test]
    fn sanitize_drops_rects_outside_the_framebuffer() {
        let good = rect(0, 0, 8, 8);
        let f = frame(
            100,
            100,
            vec![
                rect(96, 0, 8, 8),  // spills past the right edge
                rect(0, 96, 8, 8),  // spills past the bottom edge
                rect(100, 0, 1, 1), // starts exactly at the edge
                good.clone(),
            ],
        );
        let out = f.sanitize().expect("fb size is fine");
        assert_eq!(out.frame.rects, vec![good]);
        assert_eq!(out.dropped, vec![RectViolation::OutOfBounds; 3]);
        assert!(!out.is_fully_rejected());
    }

    #[test]
    fn sanitize_drops_rects_whose_offsets_overflow() {
        // x + width overflows u32: must be OutOfBounds, never a wrap-around
        // that lands "inside" the framebuffer, and never a panic.
        let hostile = DirtyRect {
            x: u32::MAX,
            y: u32::MAX,
            width: 2,
            height: 2,
            data: vec![0u8; 16],
            jpeg: None,
        };
        let out = frame(100, 100, vec![hostile]).sanitize().expect("fb ok");
        assert!(out.frame.rects.is_empty());
        assert_eq!(out.dropped, vec![RectViolation::OutOfBounds]);
        assert!(out.is_fully_rejected());
    }

    #[test]
    fn sanitize_drops_rects_with_mismatched_byte_length() {
        let mut short = rect(0, 0, 4, 4);
        short.data.pop();
        let mut long = rect(0, 0, 4, 4);
        long.data.push(0);
        let out = frame(10, 10, vec![short, long]).sanitize().expect("fb ok");
        assert!(out.frame.rects.is_empty());
        assert_eq!(
            out.dropped,
            vec![
                RectViolation::LengthMismatch { actual: 63 },
                RectViolation::LengthMismatch { actual: 65 },
            ]
        );
        assert!(out.is_fully_rejected());
    }

    #[test]
    fn sanitize_drops_empty_rects() {
        let out = frame(10, 10, vec![rect(0, 0, 0, 5), rect(0, 0, 5, 0)])
            .sanitize()
            .expect("fb ok");
        assert_eq!(out.dropped, vec![RectViolation::Empty; 2]);
    }

    #[test]
    fn is_well_formed_never_overflows_on_hostile_dims() {
        // u32::MAX² * 4 overflows u64; the old unchecked multiply panicked in
        // debug builds. It must now simply report "not well formed".
        let hostile = DirtyRect {
            x: 0,
            y: 0,
            width: u32::MAX,
            height: u32::MAX,
            data: Vec::new(),
            jpeg: None,
        };
        assert!(!hostile.is_well_formed());
        assert_eq!(rgba_len(u32::MAX, u32::MAX), None);
        assert_eq!(rgba_len(2, 3), Some(24));
    }

    // ── Shared cursor bound: hostile cursor shapes ────────────────────

    fn shape(width: u32, height: u32, hotspot_x: u32, hotspot_y: u32) -> CursorShape {
        CursorShape {
            width,
            height,
            hotspot_x,
            hotspot_y,
            data: vec![0u8; (width as usize) * (height as usize) * 4],
        }
    }

    fn cursor(shape: Option<CursorShape>) -> CursorUpdate {
        CursorUpdate {
            x: 12,
            y: 34,
            visible: true,
            shape,
        }
    }

    #[test]
    fn cursor_check_accepts_well_formed_shapes() {
        assert_eq!(shape(32, 32, 0, 0).check(), Ok(()));
        assert_eq!(shape(1, 1, 0, 0).check(), Ok(()));
        let max = MAX_CURSOR_DIMENSION;
        assert_eq!(shape(max, max, max - 1, max - 1).check(), Ok(()));
    }

    #[test]
    fn cursor_check_rejects_zero_dimension() {
        assert_eq!(
            shape(0, 16, 0, 0).check(),
            Err(CursorViolation::ZeroDimension {
                width: 0,
                height: 16
            })
        );
        assert!(matches!(
            shape(16, 0, 0, 0).check(),
            Err(CursorViolation::ZeroDimension { .. })
        ));
    }

    #[test]
    fn cursor_check_rejects_oversize_before_touching_data() {
        // No allocation from the hostile sizes: data is empty.
        for (w, h) in [
            (MAX_CURSOR_DIMENSION + 1, 1),
            (1, MAX_CURSOR_DIMENSION + 1),
            (65_535, 65_535),
            (u32::MAX, u32::MAX),
        ] {
            let hostile = CursorShape {
                width: w,
                height: h,
                hotspot_x: 0,
                hotspot_y: 0,
                data: Vec::new(),
            };
            assert_eq!(
                hostile.check(),
                Err(CursorViolation::Oversize {
                    width: w,
                    height: h
                }),
                "{w}x{h}"
            );
        }
    }

    #[test]
    fn cursor_check_rejects_hotspot_outside_image() {
        for (hx, hy) in [(16, 0), (0, 16), (u32::MAX, u32::MAX)] {
            assert_eq!(
                shape(16, 16, hx, hy).check(),
                Err(CursorViolation::HotspotOutside {
                    hotspot_x: hx,
                    hotspot_y: hy
                })
            );
        }
    }

    #[test]
    fn cursor_check_rejects_length_mismatch() {
        let mut short = shape(8, 8, 0, 0);
        short.data.pop();
        assert_eq!(
            short.check(),
            Err(CursorViolation::LengthMismatch { actual: 255 })
        );
        let mut long = shape(8, 8, 0, 0);
        long.data.push(0);
        assert_eq!(
            long.check(),
            Err(CursorViolation::LengthMismatch { actual: 257 })
        );
    }

    #[test]
    fn cursor_sanitize_strips_invalid_shape_but_keeps_position() {
        let (out, violation) = cursor(Some(shape(16, 16, 99, 0))).sanitize();
        assert_eq!(out, cursor(None));
        assert!(matches!(
            violation,
            Some(CursorViolation::HotspotOutside { .. })
        ));
    }

    #[test]
    fn cursor_sanitize_passes_valid_or_shapeless_updates_unchanged() {
        let valid = cursor(Some(shape(16, 16, 3, 4)));
        assert_eq!(valid.clone().sanitize(), (valid, None));
        let moved = cursor(None);
        assert_eq!(moved.clone().sanitize(), (moved, None));
    }
}
