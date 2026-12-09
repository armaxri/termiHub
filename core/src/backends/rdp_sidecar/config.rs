//! RDP connection settings: the deserialized config plus the schema the shared
//! connection editor renders.
//!
//! The schema is the **shared field base** (#1680) plus RDP-specific rows —
//! layered through the existing schema system, so the user sees the same editor
//! as every other graphical type, only the protocol-specific rows differ. This
//! is the additive seam: the RDP backend never edits a hand-written editor
//! switch. Unlike VNC, RDP carries a **domain** field, a **security-mode**
//! select (Auto / NLA / TLS / legacy RDP), and **certificate-error** handling.
//!
//! Ported from the parked #1682 branch. Unchanged except that [`RdpConfig`] now
//! also derives [`Serialize`]: it crosses the sidecar IPC boundary
//! (`HostMessage::Connect`) as the connect payload, so it must round-trip.

use serde::{Deserialize, Serialize};

use crate::connection::graphical_monitors::{
    deserialize_monitor_count, deserialize_monitor_rects, monitor_fields, resolve_monitor_layout,
    MonitorLayout, MonitorMode, MonitorRect, MONITORS_SINGLE,
};
use crate::connection::graphical_resolution::{
    DEFAULT_FIXED_HEIGHT, DEFAULT_FIXED_WIDTH, RESOLUTION_MODE_DYNAMIC,
};
use crate::connection::graphical_ssh_tunnel::insert_ssh_tunnel_group;
use crate::connection::proxy_settings::direct_proxy_group;
use crate::connection::schema::{Condition, FieldType, SelectOption, SettingsField, SettingsGroup};
use crate::connection::{
    fixed_resolution_fields, is_fixed_mode, normalize_fixed_size, shared_field_base, SettingsSchema,
};

/// Standard RDP TCP port.
pub const RDP_DEFAULT_PORT: u16 = 3389;

/// Default initial desktop width requested from the server in the dynamic
/// resolution mode, in pixels.
pub const DEFAULT_WIDTH: u16 = 1280;
/// Default initial desktop height requested from the server in the dynamic
/// resolution mode, in pixels.
pub const DEFAULT_HEIGHT: u16 = 800;

/// The security mode the client negotiates with the RDP server.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SecurityMode {
    /// Let the server pick the strongest mutually-supported protocol.
    Auto,
    /// Network Level Authentication (CredSSP) — the secure default for modern hosts.
    Nla,
    /// TLS (standard RDP security over TLS) without CredSSP pre-authentication.
    Tls,
    /// Legacy "Standard RDP Security" (RC4). Insecure; shown behind a warning.
    Rdp,
}

impl SecurityMode {
    /// Parse the schema select value (`"auto" | "nla" | "tls" | "rdp"`),
    /// defaulting to [`SecurityMode::Auto`] for unknown/empty input.
    pub fn from_value(value: &str) -> Self {
        match value.to_ascii_lowercase().as_str() {
            "nla" => SecurityMode::Nla,
            "tls" => SecurityMode::Tls,
            "rdp" => SecurityMode::Rdp,
            _ => SecurityMode::Auto,
        }
    }

    /// Whether this mode is the insecure legacy RC4 path (the frontend shows a
    /// security warning for it).
    pub fn is_legacy(self) -> bool {
        matches!(self, SecurityMode::Rdp)
    }
}

/// Deserialized RDP connection settings.
///
/// A superset of the shared field base plus the RDP-specific rows. Unknown keys
/// (e.g. frontend-only `scaleMode`, `autoReconnect`) are ignored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RdpConfig {
    /// Target host.
    pub host: String,
    /// TCP port (defaults to 3389).
    pub port: u16,
    /// Username for authentication.
    pub username: String,
    /// Password for authentication.
    pub password: String,
    /// Windows domain (RDP-specific; VNC has none). Empty means no domain.
    pub domain: String,
    /// Security mode select value: `"auto" | "nla" | "tls" | "rdp"`.
    pub security_mode: String,
    /// Accept a mismatched / untrusted server certificate instead of failing.
    pub ignore_cert_errors: bool,
    /// Suppress all keyboard/mouse input when `true`.
    pub view_only: bool,
    /// Resolution mode select (`"dynamic" | "fixed"`, PROD-026). Only
    /// `"fixed"` makes [`Self::width`] / [`Self::height`] take effect; anything
    /// else (including the empty value of a pre-PROD-026 config) is dynamic.
    pub resolution_mode: String,
    /// Fixed desktop width in pixels (fixed resolution mode only).
    pub width: Option<u16>,
    /// Fixed desktop height in pixels (fixed resolution mode only).
    pub height: Option<u16>,
    /// Color depth select (`"32" | "24" | "16"`). Older configs may carry `"8"`
    /// from the former shared select; RDP has no usable 8-bit path here, so it
    /// maps to 32 like any unknown value.
    pub color_depth: String,
    /// Opt in to drive redirection (RDPDR): expose [`Self::shared_folder_path`]
    /// to the remote session as a mapped drive. Off by default; enabling it with
    /// no valid path is a no-op (#1757).
    pub drive_redirection: bool,
    /// The single local folder shared with the remote when
    /// [`Self::drive_redirection`] is on. Only this folder is exposed — never the
    /// whole filesystem (#1757).
    pub shared_folder_path: String,
    /// User-visible name for the redirected drive; the remote shows it as
    /// "`<drive_name>` on termiHub". Defaults to `termiHub` when empty (#1757).
    pub drive_name: String,
    /// Opt in to audio output redirection (rdpsnd): play the remote session's
    /// audio on the local host. Off by default; the sidecar advertises PCM
    /// formats and plays received `wave` PDUs through a host output device
    /// (#1764). Playback works on macOS, Windows and Linux (ALSA, #1772); a
    /// host without an output device plays nothing and the session continues.
    pub audio_redirection: bool,
    /// Opt in to CLIPRDR file transfer (#1765): when the remote copies files to
    /// its clipboard, download them into the shared folder ([`Self::shared_folder_path`]).
    /// Requires [`Self::drive_redirection`] and a valid shared folder — that
    /// folder is already remote-writable via drive redirection, so receiving
    /// clipboard files into it grants the remote no new local access. Off by
    /// default.
    pub clipboard_file_transfer: bool,
    /// Opt in to advertising files copied to the **host OS clipboard** to the
    /// remote so the user can paste them into the session (#1808). Independent of
    /// drive redirection and the shared folder: host-clipboard files are served
    /// from their real host paths, never the shared folder, so this needs no
    /// [`Self::shared_folder_path`] / [`Self::drive_redirection`]. Still gated by
    /// [`Self::view_only`] and the sidecar's serve bounds. Off by default; the
    /// shared-folder opt-in ([`Self::clipboard_file_transfer`]) is unaffected.
    pub paste_local_files: bool,
    /// Surface remote-copied clipboard files to the host OS clipboard with
    /// **delayed rendering** instead of eagerly downloading them into the shared
    /// folder (#1793): the sidecar sends the host only the file *list* on a
    /// remote copy and streams a file's bytes over CLIPRDR on demand when the
    /// user actually pastes locally. Off by default — a host that cannot bind its
    /// OS clipboard's delayed-render hook leaves this unset and keeps the eager
    /// [`Self::clipboard_file_transfer`] shared-folder path as the fallback. Set
    /// by the host process, not the connection editor: it reflects a host OS
    /// capability, not a user preference, so it is not part of
    /// [`rdp_settings_schema`].
    pub clipboard_delayed_render: bool,
    /// Monitor mode select (`"single" | "all" | "custom"`, #3696). Anything
    /// else — including the empty value of a pre-#3696 config — is single.
    pub monitors: String,
    /// Monitor count for the custom mode (2..=16).
    #[serde(deserialize_with = "deserialize_monitor_count")]
    pub monitor_count: Option<u8>,
    /// The concrete layout stamped by the frontend at connect time from the
    /// local display geometry (#3696). Not part of the editor schema.
    #[serde(deserialize_with = "deserialize_monitor_rects")]
    pub monitor_layout: Vec<MonitorRect>,
    /// The unified connect timeout (`connectTimeoutSecs`, #2901) in seconds.
    /// The sidecar bounds its TCP connect and the X.224 / TLS / CredSSP
    /// negotiation by it (#4320, #4401). `None` (absent, `null` or not a
    /// whole number) means [`DEFAULT_CONNECT_TIMEOUT_SECS`]; see
    /// [`connect_timeout`](Self::connect_timeout).
    #[serde(deserialize_with = "deserialize_connect_timeout_secs")]
    pub connect_timeout_secs: Option<u64>,
    /// The server's real name, for TLS SNI and the CredSSP service principal,
    /// when [`host`](Self::host) is a loopback port forward. Not an editor
    /// field: the host process sets it when it dials the server through an SSH
    /// tunnel (#4865), so `host` is `127.0.0.1` but NLA still names the real
    /// server. `None` means `host` itself; see [`server_name`](Self::server_name).
    pub tls_server_name: Option<String>,
    /// The client display's scale in percent (`desktopScalePercent`; 200 on a
    /// Retina screen), sent as the RDP desktop scale factor so the server
    /// scales its UI to the HiDPI resolution (#6928). Not an editor field: the
    /// tab sets it at connect when it matches the remote to the window. `None`
    /// sends no scale; see [`desktop_scale_factor`](Self::desktop_scale_factor).
    pub desktop_scale_percent: Option<u32>,
}

/// The lowest desktop scale factor RDP honours, in percent (MS-RDPBCGR 2.2.1.3.2).
pub const MIN_DESKTOP_SCALE_PERCENT: u32 = 100;

/// The highest desktop scale factor RDP honours, in percent (MS-RDPBCGR 2.2.1.3.2).
pub const MAX_DESKTOP_SCALE_PERCENT: u32 = 500;

/// A desktop scale factor within RDP's range (#6928): `None` below
/// [`MIN_DESKTOP_SCALE_PERCENT`] (the server would ignore it), at most
/// [`MAX_DESKTOP_SCALE_PERCENT`].
pub fn clamp_desktop_scale_percent(percent: u32) -> Option<u32> {
    (percent >= MIN_DESKTOP_SCALE_PERCENT).then(|| percent.min(MAX_DESKTOP_SCALE_PERCENT))
}

/// Default bound on the sidecar's TCP connect and RDP negotiation when the
/// settings carry no usable `connectTimeoutSecs` — the same 30 s every other
/// graphical connect uses (#4298).
pub const DEFAULT_CONNECT_TIMEOUT_SECS: u64 =
    crate::connection::graphical::GRAPHICAL_CONNECT_TIMEOUT_DEFAULT_SECS;

/// Upper cap on a configured connect timeout, so a typo can never make the
/// connect effectively unbounded.
pub const MAX_CONNECT_TIMEOUT_SECS: u64 =
    crate::connection::graphical::GRAPHICAL_CONNECT_TIMEOUT_MAX_SECS;

/// Read `connectTimeoutSecs` leniently: a whole number is kept, anything else
/// (`null`, a string, a fraction) is treated as unset rather than failing the
/// whole settings parse — the same tolerance the desktop's own graphical
/// connect timeout applies.
fn deserialize_connect_timeout_secs<'de, D>(deserializer: D) -> Result<Option<u64>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Lenient {
        Secs(u64),
        Other(serde::de::IgnoredAny),
    }
    Ok(match Option::<Lenient>::deserialize(deserializer)? {
        Some(Lenient::Secs(secs)) => Some(secs),
        Some(Lenient::Other(_)) | None => None,
    })
}

impl Default for RdpConfig {
    fn default() -> Self {
        Self {
            host: String::new(),
            port: RDP_DEFAULT_PORT,
            username: String::new(),
            password: String::new(),
            domain: String::new(),
            security_mode: "auto".to_string(),
            ignore_cert_errors: false,
            view_only: false,
            resolution_mode: RESOLUTION_MODE_DYNAMIC.to_string(),
            width: None,
            height: None,
            color_depth: "32".to_string(),
            drive_redirection: false,
            shared_folder_path: String::new(),
            drive_name: String::new(),
            audio_redirection: false,
            clipboard_file_transfer: false,
            paste_local_files: false,
            clipboard_delayed_render: false,
            monitors: MONITORS_SINGLE.to_string(),
            monitor_count: None,
            monitor_layout: Vec::new(),
            connect_timeout_secs: None,
            tls_server_name: None,
            desktop_scale_percent: None,
        }
    }
}

/// Whether this host build can bind remote-copied clipboard files onto the OS
/// clipboard for a delayed-render local paste (#1804).
///
/// **macOS** has the native `NSPasteboard` promised-data binding
/// (`src-tauri/src/macos_clipboard.rs`, #1804), **Windows** has the `CF_HDROP`
/// delayed-render binding (`src-tauri/src/windows_clipboard.rs`, #1814), and
/// **Linux** has the X11 `CLIPBOARD`-selection `text/uri-list` binding
/// (`src-tauri/src/linux_clipboard.rs`, #1815), so those are the platforms where
/// the sidecar surfaces the file list for delayed rendering; every other platform
/// keeps the eager shared-folder download (#1765) as the fallback. The host
/// process stamps [`RdpConfig::clipboard_delayed_render`] from this at connect
/// time — it reflects a platform capability, not a user preference, so it is
/// deliberately absent from [`rdp_settings_schema`]. The native-Wayland delayed
/// data source is still a follow-up (X11 covers Wayland via XWayland); wiring one
/// here is a single-line change.
pub const fn host_supports_clipboard_delayed_render() -> bool {
    cfg!(any(target_os = "macos", target_os = "linux", windows))
}

impl RdpConfig {
    /// Parse connection settings, treating an explicit `null` member like a
    /// missing one (#4017) — the same rule as the VNC config's
    /// `from_settings`. Shared by the direct connect and the agent-routed
    /// forward (#4284), so both resolve the same target.
    pub fn from_settings(settings: serde_json::Value) -> Result<Self, serde_json::Error> {
        serde_json::from_value(crate::backends::without_null_fields(settings))
    }

    /// The name the sidecar presents to the server for TLS SNI and CredSSP:
    /// [`tls_server_name`](Self::tls_server_name) when set (a tunnelled
    /// connection, #4865), otherwise [`host`](Self::host).
    pub fn server_name(&self) -> &str {
        self.tls_server_name
            .as_deref()
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .unwrap_or(self.host.as_str())
    }

    /// The bound on the sidecar's TCP connect and RDP negotiation (#4320,
    /// #4401): a positive `connectTimeoutSecs` capped at
    /// [`MAX_CONNECT_TIMEOUT_SECS`], otherwise [`DEFAULT_CONNECT_TIMEOUT_SECS`].
    pub fn connect_timeout(&self) -> std::time::Duration {
        let secs = self
            .connect_timeout_secs
            .filter(|secs| *secs > 0)
            .map_or(DEFAULT_CONNECT_TIMEOUT_SECS, |secs| {
                secs.min(MAX_CONNECT_TIMEOUT_SECS)
            });
        std::time::Duration::from_secs(secs)
    }

    /// The effective TCP port to reach the RDP server on.
    pub fn effective_port(&self) -> u16 {
        if self.port == 0 {
            RDP_DEFAULT_PORT
        } else {
            self.port
        }
    }

    /// The negotiated [`SecurityMode`].
    pub fn security(&self) -> SecurityMode {
        SecurityMode::from_value(&self.security_mode)
    }

    /// The desktop scale factor to request at connect (#6928): the client's
    /// display scale within RDP's 100..=500 % range, or `None` (no scaling)
    /// when none was given, or when the session's size is not driven by the
    /// tab — a fixed resolution or a multi-monitor layout keeps the server's
    /// own scale.
    pub fn desktop_scale_factor(&self) -> Option<u32> {
        if self.is_fixed_resolution() || self.multi_monitor_layout().is_some() {
            return None;
        }
        self.desktop_scale_percent
            .and_then(clamp_desktop_scale_percent)
    }

    /// Whether the user pinned the remote to a fixed resolution (PROD-026).
    pub fn is_fixed_resolution(&self) -> bool {
        is_fixed_mode(&self.resolution_mode)
    }

    /// The fixed desktop size, normalized into the range every server accepts
    /// (200..=8192, even width), or `None` in the dynamic mode. A fixed mode
    /// with a missing dimension falls back to the editor's 1920x1080 default.
    pub fn fixed_size(&self) -> Option<(u16, u16)> {
        self.is_fixed_resolution().then(|| {
            normalize_fixed_size(
                self.width.unwrap_or(DEFAULT_FIXED_WIDTH),
                self.height.unwrap_or(DEFAULT_FIXED_HEIGHT),
            )
        })
    }

    /// The initial desktop size to request: the fixed size in the fixed mode,
    /// otherwise the dynamic default (the canvas then drives the size through
    /// "Match window" resizes). Stale `width` / `height` values left in a config
    /// switched back to dynamic are deliberately ignored.
    ///
    /// A multi-monitor session (#3696) requests the bounding box of its layout.
    pub fn desktop_size(&self) -> (u16, u16) {
        match self.multi_monitor_layout() {
            Some(layout) => layout.desktop_size(),
            None => self.single_monitor_size(),
        }
    }

    /// The fixed size, or the dynamic default, ignoring any monitor layout.
    fn single_monitor_size(&self) -> (u16, u16) {
        self.fixed_size().unwrap_or((DEFAULT_WIDTH, DEFAULT_HEIGHT))
    }

    /// The multi-monitor layout this connection asks for, or `None` for a
    /// single-monitor session (#3696). The custom mode without a stamped layout
    /// uses the single-monitor size for every monitor.
    pub fn multi_monitor_layout(&self) -> Option<MonitorLayout> {
        resolve_monitor_layout(
            MonitorMode::from_settings(&self.monitors, self.monitor_count),
            &self.monitor_layout,
            self.single_monitor_size(),
        )
    }

    /// The initial desktop width to request (see [`Self::desktop_size`]).
    pub fn desktop_width(&self) -> u16 {
        self.desktop_size().0
    }

    /// The initial desktop height to request (see [`Self::desktop_size`]).
    pub fn desktop_height(&self) -> u16 {
        self.desktop_size().1
    }

    /// The bitmap color depth to negotiate, in bits per pixel: 16, 24 or 32 —
    /// exactly the depths IronRDP both negotiates (`HighColorDepth`) and decodes
    /// (fast-path 16/24/32-bit bitmaps). Unknown / empty / legacy `"8"` → 32.
    pub fn color_depth_bpp(&self) -> u32 {
        match self.color_depth.trim() {
            "16" => 16,
            "24" => 24,
            _ => 32,
        }
    }

    /// The canonicalised root folder to redirect as a drive, or `None` when
    /// redirection is off, unconfigured, or the path is not an existing
    /// directory (#1757).
    ///
    /// Resolving here — in the sidecar's own process, on the same machine as the
    /// files — means an invalid or disabled path simply announces no device,
    /// exposing nothing. Only this exact folder is ever shared.
    pub fn shared_drive_root(&self) -> Option<std::path::PathBuf> {
        if !self.drive_redirection {
            return None;
        }
        let path = self.shared_folder_path.trim();
        if path.is_empty() {
            return None;
        }
        let canonical = std::fs::canonicalize(path).ok()?;
        canonical.is_dir().then_some(canonical)
    }

    /// Whether audio output redirection (rdpsnd playback) is opted in (#1764).
    pub fn audio_enabled(&self) -> bool {
        self.audio_redirection
    }

    /// The canonicalised destination folder for files received over CLIPRDR file
    /// transfer, or `None` when the feature is off or the shared folder is not a
    /// valid directory (#1765).
    ///
    /// File transfer reuses the drive-redirection share root: that folder is
    /// already exposed read-write to the remote via #1757, so receiving
    /// clipboard files into it exposes nothing further. Gating on
    /// [`Self::shared_drive_root`] keeps the "only this one opted-in folder"
    /// guarantee in a single place.
    pub fn clipboard_download_dir(&self) -> Option<std::path::PathBuf> {
        if !self.clipboard_file_transfer {
            return None;
        }
        self.shared_drive_root()
    }

    /// Whether the sidecar should advertise files copied to the host OS clipboard
    /// to the remote so the user can paste them into the session (#1808).
    ///
    /// Decoupled from drive redirection and [`Self::clipboard_download_dir`]:
    /// host-clipboard files are served from their real host paths, so this needs
    /// no shared folder. View-only suppression and the sidecar's serve bounds
    /// (8 MiB chunking; the remote only selects advertised indices) still apply —
    /// they are enforced in the sidecar, which combines this with `view_only`.
    pub fn host_clipboard_files_enabled(&self) -> bool {
        self.paste_local_files
    }

    /// Whether the sidecar should surface remote-copied clipboard files to the
    /// host for delayed rendering rather than eagerly downloading them (#1793).
    ///
    /// Only meaningful when clipboard file transfer is opted in
    /// ([`Self::clipboard_download_dir`] resolves): with no shared folder there is
    /// nothing to fall back to, and the whole file path stays off. Gating both on
    /// the same opt-in keeps the "one opted-in folder" guarantee in one place.
    pub fn clipboard_delayed_render_enabled(&self) -> bool {
        self.clipboard_delayed_render && self.clipboard_download_dir().is_some()
    }

    /// The user-visible label for the redirected drive, defaulting to `termiHub`
    /// when unset (#1757).
    pub fn drive_label(&self) -> String {
        let name = self.drive_name.trim();
        if name.is_empty() {
            "termiHub".to_string()
        } else {
            name.to_string()
        }
    }
}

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

/// Only shown when the legacy `rdp` security mode is selected — the certificate
/// toggle is meaningful for the TLS-bearing modes; it is always visible so the
/// user can pre-toggle it, but the warning wording lives in the frontend.
fn when_security_is(mode: &str) -> Option<Condition> {
    Some(Condition {
        field: "securityMode".to_string(),
        equals: serde_json::json!(mode),
        ..Default::default()
    })
}

/// Show a field only when the boolean field `field` is enabled — used to hide
/// the drive-redirection path/name rows until redirection is turned on (#1757).
fn when_field_is_true(field: &str) -> Option<Condition> {
    Some(Condition {
        field: field.to_string(),
        equals: serde_json::json!(true),
        ..Default::default()
    })
}

/// The RDP color-depth select: only the depths the sidecar actually negotiates
/// and decodes (see [`RdpConfig::color_depth_bpp`]).
fn color_depth_field() -> SettingsField {
    let opt = |value: &str, label: &str| SelectOption {
        value: value.to_string(),
        label: label.to_string(),
        description: None,
    };
    SettingsField {
        default: Some(serde_json::json!("32")),
        description: Some(
            "Bits per pixel requested from the server. Lower depths use less bandwidth."
                .to_string(),
        ),
        ..field(
            "colorDepth",
            "Color depth",
            FieldType::Select {
                options: vec![
                    opt("32", "32-bit (true color)"),
                    opt("24", "24-bit"),
                    opt("16", "16-bit (high color)"),
                ],
            },
        )
    }
}

/// The RDP **Domain** field. It sits in the Authentication group right under
/// Username (#6933), where a rejected sign-in's "check the user name, domain and
/// password" hint sends the user.
fn domain_field() -> SettingsField {
    SettingsField {
        supports_env_expansion: true,
        description: Some(
            "Windows domain for authentication. Leave empty for a local account or a \
             user@domain UPN."
                .to_string(),
        ),
        placeholder: Some("WORKGROUP".to_string()),
        ..field("domain", "Domain", FieldType::Text)
    }
}

/// The RDP connection editor schema: the shared field base with **Domain**
/// under Username, plus the RDP-specific **RDP Options** group (security mode,
/// certificate handling) and the shared **SSH Tunnel** group (#4865).
pub fn rdp_settings_schema() -> SettingsSchema {
    let mut groups = shared_field_base(RDP_DEFAULT_PORT);
    if let Some(auth) = groups.iter_mut().find(|g| g.key == "authentication") {
        let at = auth
            .fields
            .iter()
            .position(|f| f.key == "username")
            .map_or(0, |i| i + 1);
        auth.fields.insert(at, domain_field());
    }
    if let Some(display) = groups.iter_mut().find(|g| g.key == "display") {
        display.fields.extend(fixed_resolution_fields());
        display.fields.push(color_depth_field());
        display.fields.extend(monitor_fields());
    }

    groups.push(SettingsGroup {
        collapsed: false,
        key: "rdp".to_string(),
        label: "RDP options".to_string(),
        fields: vec![
            SettingsField {
                default: Some(serde_json::json!("auto")),
                description: Some("Will not connect? Try Auto, then TLS.".to_string()),
                ..field(
                    "securityMode",
                    "Security",
                    FieldType::Select {
                        options: vec![
                            SelectOption {
                                value: "auto".to_string(),
                                label: "Auto (recommended)".to_string(),
                                description: None,
                            },
                            SelectOption {
                                value: "nla".to_string(),
                                label: "NLA (CredSSP)".to_string(),
                                description: None,
                            },
                            SelectOption {
                                value: "tls".to_string(),
                                label: "TLS".to_string(),
                                description: None,
                            },
                            SelectOption {
                                value: "rdp".to_string(),
                                label: "Legacy RDP (insecure)".to_string(),
                                description: None,
                            },
                        ],
                    },
                )
            },
            SettingsField {
                default: Some(serde_json::json!(false)),
                description: Some(
                    "Connect even when the server certificate is untrusted or its name does not \
                     match. Reduces security — use only for hosts you trust."
                        .to_string(),
                ),
                ..field(
                    "ignoreCertErrors",
                    "Ignore Certificate Errors",
                    FieldType::Boolean,
                )
            },
            SettingsField {
                default: Some(serde_json::json!(false)),
                description: Some(
                    "Share a local folder with the remote session as a mapped drive. The remote \
                     can read and write the files in that folder — enable only for hosts you \
                     trust."
                        .to_string(),
                ),
                ..field(
                    "driveRedirection",
                    "Redirect a local drive",
                    FieldType::Boolean,
                )
            },
            SettingsField {
                supports_env_expansion: true,
                supports_tilde_expansion: true,
                visible_when: when_field_is_true("driveRedirection"),
                description: Some(
                    "The single local folder exposed to the remote when drive redirection is on. \
                     Only this folder is shared, never the whole filesystem."
                        .to_string(),
                ),
                placeholder: Some("/path/to/shared/folder".to_string()),
                ..field("sharedFolderPath", "Shared folder", FieldType::Text)
            },
            SettingsField {
                visible_when: when_field_is_true("driveRedirection"),
                description: Some(
                    "Name the redirected drive appears under in the remote session (shown as \
                     \"<name> on termiHub\"). Defaults to \"termiHub\"."
                        .to_string(),
                ),
                placeholder: Some("termiHub".to_string()),
                ..field("driveName", "Drive name", FieldType::Text)
            },
            SettingsField {
                default: Some(serde_json::json!(false)),
                description: Some("Play the remote session's audio on this computer.".to_string()),
                ..field(
                    "audioRedirection",
                    "Redirect audio output",
                    FieldType::Boolean,
                )
            },
            SettingsField {
                default: Some(serde_json::json!(false)),
                visible_when: when_field_is_true("driveRedirection"),
                description: Some(
                    "Save files copied to the clipboard on the remote into the shared folder. \
                     Requires drive redirection; files land only in that already-shared folder."
                        .to_string(),
                ),
                ..field(
                    "clipboardFileTransfer",
                    "Receive clipboard files",
                    FieldType::Boolean,
                )
            },
            SettingsField {
                default: Some(serde_json::json!(false)),
                description: Some(
                    "Let files you copy on this computer be pasted into the remote session. Does \
                     not need a shared folder — copied files are read from their real location \
                     only when the remote pastes."
                        .to_string(),
                ),
                ..field(
                    "pasteLocalFiles",
                    "Paste local files into remote",
                    FieldType::Boolean,
                )
            },
        ],
    });

    // Reach the server through an SSH local forward — the same group VNC has.
    // The host process runs the tunnel; the sidecar only ever sees the loopback
    // endpoint, never the gateway credentials (see `SidecarRdp::connect`).
    // Placed right after Connection, next to Host / Port (#5626).
    insert_ssh_tunnel_group(&mut groups, "RDP");

    // Outbound proxy for a direct connection (#4899), collapsed and shown only
    // with the SSH tunnel off. Like the tunnel, the host process dials it and
    // hands the sidecar a loopback forward; its rows are not part of
    // `RdpConfig`, so the proxy password never reaches the sidecar.
    groups.push(direct_proxy_group("RDP"));

    // Silence the unused helper if no field currently uses a security condition;
    // keeping it available documents the conditional-visibility seam.
    let _ = when_security_is;

    SettingsSchema { groups }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_target_port_3389() {
        let cfg = RdpConfig::default();
        assert_eq!(cfg.port, 3389);
        assert_eq!(cfg.effective_port(), 3389);
        assert_eq!(cfg.security(), SecurityMode::Auto);
        assert!(!cfg.ignore_cert_errors);
    }

    // A secret containing `$`, `${VAR}`, and a leading `~` — all valid password
    // characters. If the config layer ran it through shell/env/tilde expansion
    // the `${VAR}` would resolve to the process-environment value (a secret-leak
    // channel) and the leading `~` would become a home path (corruption), so a
    // verbatim round-trip is the guarantee this locks (TBE-013 / SEC-001).
    const SECRET_WITH_METACHARS: &str = "~p@$$${TERMIHUB_TEST_SECRET_LEAK}w0rd";

    #[test]
    fn rdp_password_is_never_shell_expanded() {
        // RdpConfig has no `expand()`: the credential deserialized from the
        // connection settings must reach the sidecar verbatim. Set the leak var
        // so any accidental `${VAR}` expansion would be caught red-handed.
        temp_env::with_var(
            "TERMIHUB_TEST_SECRET_LEAK",
            Some("leaked-env-value"),
            || {
                let cfg: RdpConfig = serde_json::from_value(serde_json::json!({
                    "host": "h",
                    "username": "user",
                    "password": SECRET_WITH_METACHARS,
                }))
                .unwrap();
                assert_eq!(
                    cfg.password, SECRET_WITH_METACHARS,
                    "RDP password must be preserved verbatim (no expansion, no env leak)"
                );
            },
        );
    }

    #[test]
    fn zero_port_falls_back_to_default() {
        let cfg = RdpConfig {
            port: 0,
            ..Default::default()
        };
        assert_eq!(cfg.effective_port(), 3389);
    }

    #[test]
    fn security_mode_parses_all_values() {
        assert_eq!(SecurityMode::from_value("auto"), SecurityMode::Auto);
        assert_eq!(SecurityMode::from_value("NLA"), SecurityMode::Nla);
        assert_eq!(SecurityMode::from_value("tls"), SecurityMode::Tls);
        assert_eq!(SecurityMode::from_value("rdp"), SecurityMode::Rdp);
        // Unknown → Auto.
        assert_eq!(SecurityMode::from_value("bogus"), SecurityMode::Auto);
        assert!(SecurityMode::Rdp.is_legacy());
        assert!(!SecurityMode::Nla.is_legacy());
    }

    #[test]
    fn desktop_size_defaults_and_overrides() {
        let cfg = RdpConfig::default();
        assert!(!cfg.is_fixed_resolution());
        assert_eq!(cfg.fixed_size(), None);
        assert_eq!(cfg.desktop_width(), DEFAULT_WIDTH);
        assert_eq!(cfg.desktop_height(), DEFAULT_HEIGHT);
        let sized: RdpConfig = serde_json::from_value(serde_json::json!({
            "host": "h", "resolutionMode": "fixed", "width": 1920, "height": 1080
        }))
        .unwrap();
        assert!(sized.is_fixed_resolution());
        assert_eq!(sized.fixed_size(), Some((1920, 1080)));
        assert_eq!(sized.desktop_width(), 1920);
        assert_eq!(sized.desktop_height(), 1080);
    }

    #[test]
    fn dynamic_mode_ignores_stale_fixed_dimensions() {
        // A connection switched back from Fixed keeps its (hidden) width/height
        // in the saved settings; dynamic must not start at that stale size.
        let cfg: RdpConfig = serde_json::from_value(serde_json::json!({
            "host": "h", "resolutionMode": "dynamic", "width": 1920, "height": 1080
        }))
        .unwrap();
        assert_eq!(cfg.desktop_size(), (DEFAULT_WIDTH, DEFAULT_HEIGHT));
        // A pre-PROD-026 config (no mode at all) is dynamic too.
        let legacy = RdpConfig {
            resolution_mode: String::new(),
            width: Some(1600),
            height: Some(900),
            ..Default::default()
        };
        assert_eq!(legacy.fixed_size(), None);
    }

    #[test]
    fn fixed_size_is_normalized_into_the_accepted_range() {
        let fixed = |w: Option<u16>, h: Option<u16>| RdpConfig {
            resolution_mode: "fixed".to_string(),
            width: w,
            height: h,
            ..Default::default()
        };
        // Odd width rounds down to even (MS-RDPEDISP); height is kept.
        assert_eq!(fixed(Some(1281), Some(721)).fixed_size(), Some((1280, 721)));
        // Out-of-range values clamp to 200..=8192.
        assert_eq!(fixed(Some(0), Some(50)).fixed_size(), Some((200, 200)));
        assert_eq!(
            fixed(Some(10_000), Some(9000)).fixed_size(),
            Some((8192, 8192))
        );
        // A missing dimension falls back to the editor default.
        assert_eq!(fixed(None, None).fixed_size(), Some((1920, 1080)));
    }

    #[test]
    fn schema_exposes_resolution_and_supported_color_depths() {
        let schema = rdp_settings_schema();
        let display = schema
            .groups
            .iter()
            .find(|g| g.key == "display")
            .expect("display group");
        let keys: Vec<&str> = display.fields.iter().map(|f| f.key.as_str()).collect();
        assert_eq!(
            keys,
            vec![
                "scaleMode",
                "resolutionMode",
                "width",
                "height",
                "colorDepth",
                "monitors",
                "monitorCount"
            ]
        );
        let depth = display
            .fields
            .iter()
            .find(|f| f.key == "colorDepth")
            .expect("color depth row");
        let FieldType::Select { options } = &depth.field_type else {
            panic!("color depth must be a select");
        };
        let values: Vec<&str> = options.iter().map(|o| o.value.as_str()).collect();
        // Exactly the depths IronRDP negotiates and decodes — no 8-bit.
        assert_eq!(values, vec!["32", "24", "16"]);
        for opt in options {
            let cfg = RdpConfig {
                color_depth: opt.value.clone(),
                ..Default::default()
            };
            assert_eq!(cfg.color_depth_bpp().to_string(), opt.value);
        }
    }

    #[test]
    fn single_monitor_is_the_default_and_ignores_a_stale_layout() {
        let cfg: RdpConfig = serde_json::from_value(serde_json::json!({
            "host": "h",
            "monitorLayout": [
                { "x": 0, "y": 0, "width": 1024, "height": 768, "primary": true },
                { "x": 1024, "y": 0, "width": 1024, "height": 768 }
            ]
        }))
        .unwrap();
        assert_eq!(cfg.monitors, "single");
        assert!(cfg.multi_monitor_layout().is_none());
        assert_eq!(cfg.desktop_size(), (DEFAULT_WIDTH, DEFAULT_HEIGHT));
    }

    #[test]
    fn all_displays_mode_requests_the_layout_bounding_box() {
        let cfg: RdpConfig = serde_json::from_value(serde_json::json!({
            "host": "h",
            "monitors": "all",
            "monitorLayout": [
                { "x": 0, "y": 0, "width": 1024, "height": 768, "primary": true },
                { "x": 1024, "y": 0, "width": 1024, "height": 768 }
            ]
        }))
        .unwrap();
        let layout = cfg.multi_monitor_layout().expect("two monitors");
        assert_eq!(layout.monitors().len(), 2);
        assert_eq!(cfg.desktop_size(), (2048, 768));
    }

    #[test]
    fn custom_mode_without_a_layout_repeats_the_single_size() {
        let cfg: RdpConfig = serde_json::from_value(serde_json::json!({
            "host": "h",
            "monitors": "custom",
            "monitorCount": 3,
            "resolutionMode": "fixed",
            "width": 1024,
            "height": 768
        }))
        .unwrap();
        assert_eq!(cfg.desktop_size(), (3072, 768));
    }

    #[test]
    fn a_malformed_monitor_layout_never_fails_the_connect() {
        let cfg: RdpConfig = serde_json::from_value(serde_json::json!({
            "host": "h",
            "monitors": "all",
            "monitorCount": "lots",
            "monitorLayout": "garbage"
        }))
        .unwrap();
        assert!(cfg.monitor_layout.is_empty());
        assert!(cfg.multi_monitor_layout().is_none());
    }

    #[test]
    fn color_depth_parses() {
        for (val, bpp) in [("8", 32), ("16", 16), ("24", 24), ("32", 32), ("x", 32)] {
            let cfg = RdpConfig {
                color_depth: val.to_string(),
                ..Default::default()
            };
            assert_eq!(cfg.color_depth_bpp(), bpp);
        }
    }

    #[test]
    fn unknown_frontend_only_keys_are_ignored() {
        let cfg: RdpConfig = serde_json::from_value(serde_json::json!({
            "host": "h", "scaleMode": "fit", "autoReconnect": true
        }))
        .unwrap();
        assert_eq!(cfg.host, "h");
    }

    #[test]
    fn domain_deserializes() {
        let cfg: RdpConfig = serde_json::from_value(serde_json::json!({
            "host": "h", "domain": "CORP", "securityMode": "nla"
        }))
        .unwrap();
        assert_eq!(cfg.domain, "CORP");
        assert_eq!(cfg.security(), SecurityMode::Nla);
    }

    #[test]
    fn config_round_trips_through_serde() {
        // RdpConfig crosses the IPC boundary, so Serialize→Deserialize must be
        // lossless for every field the sidecar relies on.
        let cfg = RdpConfig {
            host: "host".to_string(),
            port: 3390,
            username: "user".to_string(),
            password: "secret".to_string(),
            domain: "CORP".to_string(),
            security_mode: "nla".to_string(),
            ignore_cert_errors: true,
            view_only: true,
            resolution_mode: "fixed".to_string(),
            width: Some(1600),
            height: Some(900),
            color_depth: "16".to_string(),
            drive_redirection: true,
            shared_folder_path: "/tmp/share".to_string(),
            drive_name: "Docs".to_string(),
            audio_redirection: true,
            clipboard_file_transfer: true,
            paste_local_files: true,
            clipboard_delayed_render: true,
            monitors: "all".to_string(),
            monitor_count: Some(3),
            monitor_layout: vec![
                MonitorRect {
                    primary: true,
                    ..MonitorRect::new(0, 0, 1024, 768)
                },
                MonitorRect::new(-1280, 0, 1280, 1024),
            ],
            connect_timeout_secs: Some(12),
            tls_server_name: Some("desk.corp".to_string()),
            desktop_scale_percent: Some(200),
        };
        // The sidecar IPC is MessagePack with named fields (#3696 layout included).
        let packed = rmp_serde::to_vec_named(&cfg).unwrap();
        let unpacked: RdpConfig = rmp_serde::from_slice(&packed).unwrap();
        assert_eq!(unpacked, cfg);
        let json = serde_json::to_value(&cfg).unwrap();
        let back: RdpConfig = serde_json::from_value(json).unwrap();
        assert_eq!(back.monitor_layout, cfg.monitor_layout);
        assert_eq!(back.monitor_count, Some(3));
        assert_eq!(back.desktop_size(), (2304, 1024));
        assert_eq!(back.host, "host");
        assert_eq!(back.port, 3390);
        assert_eq!(back.password, "secret");
        assert_eq!(back.domain, "CORP");
        assert_eq!(back.security(), SecurityMode::Nla);
        assert!(back.ignore_cert_errors);
        assert!(back.view_only);
        assert_eq!(back.fixed_size(), Some((1600, 900)));
        assert_eq!(back.color_depth_bpp(), 16);
        assert!(back.drive_redirection);
        assert_eq!(back.shared_folder_path, "/tmp/share");
        assert_eq!(back.drive_label(), "Docs");
        assert!(back.audio_enabled());
        assert!(back.clipboard_file_transfer);
        assert!(back.paste_local_files);
        assert!(back.host_clipboard_files_enabled());
        assert!(back.clipboard_delayed_render);
    }

    #[test]
    fn host_clipboard_files_decoupled_from_shared_folder() {
        // Off by default.
        assert!(!RdpConfig::default().host_clipboard_files_enabled());
        // Enabled with no drive redirection / shared folder at all — the whole
        // point of #1808: pasting locally-copied files does not need a shared
        // folder, so the gate is independent of `clipboard_download_dir`.
        let paste_only = RdpConfig {
            paste_local_files: true,
            ..Default::default()
        };
        assert!(paste_only.host_clipboard_files_enabled());
        assert!(paste_only.clipboard_download_dir().is_none());
        // The shared-folder opt-in does not imply host-clipboard serving, and vice
        // versa — the two flags are independent.
        let dir = tempfile::tempdir().unwrap();
        let share_only = RdpConfig {
            drive_redirection: true,
            shared_folder_path: dir.path().to_string_lossy().into_owned(),
            clipboard_file_transfer: true,
            ..Default::default()
        };
        assert!(!share_only.host_clipboard_files_enabled());
        assert!(share_only.clipboard_download_dir().is_some());
    }

    #[test]
    fn schema_exposes_paste_local_files_toggle_independently() {
        let schema = rdp_settings_schema();
        let group = schema.groups.iter().find(|g| g.key == "rdp").unwrap();
        let field = group
            .fields
            .iter()
            .find(|f| f.key == "pasteLocalFiles")
            .expect("RDP schema must expose pasteLocalFiles");
        assert_eq!(field.default, Some(serde_json::json!(false)));
        // Unlike clipboardFileTransfer, it is NOT hidden behind drive redirection —
        // it needs no shared folder, so it is always visible.
        assert!(
            field.visible_when.is_none(),
            "pasteLocalFiles must be independent of drive redirection"
        );
    }

    #[test]
    fn delayed_render_requires_opt_in_and_shared_folder() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().to_string_lossy().into_owned();
        // Fully opted into file transfer with a valid folder and the flag on.
        let on = RdpConfig {
            drive_redirection: true,
            shared_folder_path: path.clone(),
            clipboard_file_transfer: true,
            clipboard_delayed_render: true,
            ..Default::default()
        };
        assert!(on.clipboard_delayed_render_enabled());
        // Flag on but file transfer off → no fallback folder, so the whole path
        // stays off.
        let no_transfer = RdpConfig {
            drive_redirection: true,
            shared_folder_path: path,
            clipboard_file_transfer: false,
            clipboard_delayed_render: true,
            ..Default::default()
        };
        assert!(!no_transfer.clipboard_delayed_render_enabled());
        // Default is off.
        assert!(!RdpConfig::default().clipboard_delayed_render_enabled());
    }

    #[test]
    fn host_capability_flag_matches_the_build_platform() {
        // Delayed rendering is bound to the OS clipboard on macOS (#1804),
        // Windows (#1814), and Linux (#1815); every other platform keeps the eager
        // shared-folder download (#1765).
        assert_eq!(
            host_supports_clipboard_delayed_render(),
            cfg!(any(target_os = "macos", target_os = "linux", windows))
        );
    }

    #[test]
    fn delayed_render_is_not_a_schema_field() {
        // It reflects a host OS capability set by the host process, not a user
        // preference — so it must not appear in the connection editor schema.
        let schema = rdp_settings_schema();
        let has_field = schema
            .groups
            .iter()
            .flat_map(|g| &g.fields)
            .any(|f| f.key == "clipboardDelayedRender");
        assert!(!has_field, "delayed-render must not be a schema field");
    }

    #[test]
    fn clipboard_download_dir_requires_opt_in_and_shared_folder() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().to_string_lossy().into_owned();
        // Feature off → no destination even with a valid shared folder.
        let off = RdpConfig {
            drive_redirection: true,
            shared_folder_path: path.clone(),
            clipboard_file_transfer: false,
            ..Default::default()
        };
        assert!(off.clipboard_download_dir().is_none());
        // Feature on but drive redirection off → no destination (folder not shared).
        let no_share = RdpConfig {
            drive_redirection: false,
            shared_folder_path: path.clone(),
            clipboard_file_transfer: true,
            ..Default::default()
        };
        assert!(no_share.clipboard_download_dir().is_none());
        // Fully opted in with a valid folder → resolves to the canonical folder.
        let on = RdpConfig {
            drive_redirection: true,
            shared_folder_path: path,
            clipboard_file_transfer: true,
            ..Default::default()
        };
        assert_eq!(
            on.clipboard_download_dir(),
            Some(std::fs::canonicalize(dir.path()).unwrap())
        );
    }

    #[test]
    fn schema_exposes_clipboard_file_transfer_toggle() {
        let schema = rdp_settings_schema();
        let group = schema.groups.iter().find(|g| g.key == "rdp").unwrap();
        let field = group
            .fields
            .iter()
            .find(|f| f.key == "clipboardFileTransfer")
            .expect("RDP schema must expose clipboardFileTransfer");
        assert_eq!(field.default, Some(serde_json::json!(false)));
        // Hidden until drive redirection is enabled.
        assert_eq!(
            field.visible_when.as_ref().map(|c| c.field.as_str()),
            Some("driveRedirection")
        );
    }

    #[test]
    fn audio_redirection_defaults_off() {
        assert!(!RdpConfig::default().audio_enabled());
        let on = RdpConfig {
            audio_redirection: true,
            ..Default::default()
        };
        assert!(on.audio_enabled());
    }

    #[test]
    fn schema_exposes_audio_redirection_toggle() {
        let schema = rdp_settings_schema();
        let group = schema.groups.iter().find(|g| g.key == "rdp").unwrap();
        let audio = group
            .fields
            .iter()
            .find(|f| f.key == "audioRedirection")
            .expect("RDP schema must expose audioRedirection");
        assert_eq!(audio.default, Some(serde_json::json!(false)));
    }

    #[test]
    fn drive_redirection_disabled_or_unset_shares_nothing() {
        // Off by default: no root, nothing exposed.
        assert!(RdpConfig::default().shared_drive_root().is_none());
        // Enabled but no path → still nothing.
        let no_path = RdpConfig {
            drive_redirection: true,
            ..Default::default()
        };
        assert!(no_path.shared_drive_root().is_none());
        // Enabled with a non-existent path → nothing (announces no device).
        let bad_path = RdpConfig {
            drive_redirection: true,
            shared_folder_path: "/no/such/termihub/dir".to_string(),
            ..Default::default()
        };
        assert!(bad_path.shared_drive_root().is_none());
        // Path set but the flag off → still nothing.
        let flag_off = RdpConfig {
            drive_redirection: false,
            shared_folder_path: "/tmp".to_string(),
            ..Default::default()
        };
        assert!(flag_off.shared_drive_root().is_none());
    }

    #[test]
    fn drive_redirection_resolves_an_existing_directory() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = RdpConfig {
            drive_redirection: true,
            shared_folder_path: dir.path().to_string_lossy().into_owned(),
            ..Default::default()
        };
        let root = cfg.shared_drive_root().expect("existing dir must resolve");
        assert_eq!(root, std::fs::canonicalize(dir.path()).unwrap());
        // A file (not a directory) is rejected.
        let file = dir.path().join("f.txt");
        std::fs::write(&file, b"x").unwrap();
        let file_cfg = RdpConfig {
            drive_redirection: true,
            shared_folder_path: file.to_string_lossy().into_owned(),
            ..Default::default()
        };
        assert!(file_cfg.shared_drive_root().is_none());
    }

    #[test]
    fn drive_label_defaults_to_termihub_when_empty() {
        assert_eq!(RdpConfig::default().drive_label(), "termiHub");
        let named = RdpConfig {
            drive_name: "  Projects  ".to_string(),
            ..Default::default()
        };
        assert_eq!(named.drive_label(), "Projects");
    }

    #[test]
    fn schema_exposes_drive_redirection_rows() {
        let schema = rdp_settings_schema();
        let group = schema.groups.iter().find(|g| g.key == "rdp").unwrap();
        for key in ["driveRedirection", "sharedFolderPath", "driveName"] {
            assert!(
                group.fields.iter().any(|f| f.key == key),
                "RDP schema must expose {key}"
            );
        }
        // The path/name rows are hidden until redirection is enabled.
        let path = group
            .fields
            .iter()
            .find(|f| f.key == "sharedFolderPath")
            .unwrap();
        assert_eq!(
            path.visible_when.as_ref().map(|c| c.field.as_str()),
            Some("driveRedirection")
        );
    }

    #[test]
    fn schema_extends_shared_base_with_rdp_group() {
        let schema = rdp_settings_schema();
        let keys: Vec<&str> = schema.groups.iter().map(|g| g.key.as_str()).collect();
        assert_eq!(
            keys,
            vec![
                "connection",
                "sshTunnel",
                "authentication",
                "display",
                "features",
                "rdp",
                "proxy"
            ]
        );
    }

    #[test]
    fn schema_has_domain_field() {
        let schema = rdp_settings_schema();
        let has_domain = schema
            .groups
            .iter()
            .flat_map(|g| &g.fields)
            .any(|f| f.key == "domain");
        assert!(has_domain, "RDP must expose a domain field");
    }

    #[test]
    fn schema_puts_domain_right_under_username() {
        // #6933: the rejected-sign-in hint names the user name and domain, so
        // Domain sits next to Username in Authentication, not in RDP options.
        let schema = rdp_settings_schema();
        let auth = schema
            .groups
            .iter()
            .find(|g| g.key == "authentication")
            .unwrap();
        let keys: Vec<&str> = auth.fields.iter().map(|f| f.key.as_str()).collect();
        assert_eq!(keys, vec!["username", "domain", "password", "savePassword"]);
        let domain = &auth.fields[1];
        assert!(domain.supports_env_expansion);
        assert!(domain
            .description
            .as_deref()
            .unwrap()
            .contains("user@domain"));
        let rdp = schema.groups.iter().find(|g| g.key == "rdp").unwrap();
        assert!(rdp.fields.iter().all(|f| f.key != "domain"));
    }

    #[test]
    fn schema_has_security_mode_and_cert_toggle() {
        let schema = rdp_settings_schema();
        let group = schema.groups.iter().find(|g| g.key == "rdp").unwrap();
        assert!(group.fields.iter().any(|f| f.key == "securityMode"));
        assert!(group.fields.iter().any(|f| f.key == "ignoreCertErrors"));
    }

    #[test]
    fn schema_exposes_unified_connect_timeout() {
        // #4402: same key/label/bounds as the unified field, and the schema
        // default matches the timeout the backend falls back to.
        let schema = rdp_settings_schema();
        let field = schema
            .groups
            .iter()
            .flat_map(|g| &g.fields)
            .find(|f| f.key == crate::connection::CONNECT_TIMEOUT_KEY)
            .expect("RDP schema must expose connectTimeoutSecs");
        assert_eq!(field.key, "connectTimeoutSecs");
        assert_eq!(field.label, "Connect timeout (s)");
        assert!(!field.required);
        assert_eq!(field.default, Some(serde_json::json!(30)));
        match field.field_type {
            FieldType::Number { min, max } => {
                assert_eq!(min, Some(1.0));
                assert_eq!(max, Some(600.0));
            }
            ref other => panic!("expected a number field, got {other:?}"),
        }
    }

    #[test]
    fn schema_port_defaults_to_3389() {
        let schema = rdp_settings_schema();
        let port = schema.groups[0]
            .fields
            .iter()
            .find(|f| f.key == "port")
            .unwrap();
        assert_eq!(port.default, Some(serde_json::json!(3389)));
    }

    #[test]
    fn schema_serializes() {
        let schema = rdp_settings_schema();
        let json = serde_json::to_string(&schema).unwrap();
        let back: SettingsSchema = serde_json::from_str(&json).unwrap();
        assert_eq!(back.groups.len(), 7);
    }

    /// The connect timeout reaches the sidecar from the unified
    /// `connectTimeoutSecs` key (#4320, #4401), with the graphical default and
    /// cap, and a malformed value is treated as unset rather than failing the
    /// whole settings parse.
    #[test]
    fn connect_timeout_reads_the_unified_key_with_default_and_cap() {
        let cfg = RdpConfig::from_settings(serde_json::json!({ "host": "h" })).unwrap();
        assert_eq!(cfg.connect_timeout_secs, None);
        assert_eq!(
            cfg.connect_timeout().as_secs(),
            DEFAULT_CONNECT_TIMEOUT_SECS
        );

        let cfg = RdpConfig::from_settings(serde_json::json!({ "connectTimeoutSecs": 7 })).unwrap();
        assert_eq!(cfg.connect_timeout().as_secs(), 7);

        let cfg =
            RdpConfig::from_settings(serde_json::json!({ "connectTimeoutSecs": 100_000 })).unwrap();
        assert_eq!(cfg.connect_timeout().as_secs(), MAX_CONNECT_TIMEOUT_SECS);

        for bad in [
            serde_json::json!(0),
            serde_json::json!(null),
            serde_json::json!("12"),
            serde_json::json!(2.5),
        ] {
            let cfg =
                RdpConfig::from_settings(serde_json::json!({ "connectTimeoutSecs": bad })).unwrap();
            assert_eq!(
                cfg.connect_timeout().as_secs(),
                DEFAULT_CONNECT_TIMEOUT_SECS,
                "{bad} must fall back to the default"
            );
        }
    }

    /// The connect timeout survives the MessagePack connect payload to the
    /// sidecar (#4401).
    #[tokio::test]
    async fn connect_timeout_round_trips_over_the_sidecar_wire() {
        use crate::backends::rdp_sidecar::protocol::{read_message, write_message, HostMessage};
        for secs in [None, Some(9)] {
            let cfg = RdpConfig {
                connect_timeout_secs: secs,
                ..RdpConfig::default()
            };
            let mut buf = Vec::new();
            write_message(&mut buf, &HostMessage::Connect(Box::new(cfg.clone())))
                .await
                .unwrap();
            match read_message::<_, HostMessage>(&mut buf.as_slice())
                .await
                .unwrap()
            {
                HostMessage::Connect(back) => assert_eq!(back.connect_timeout_secs, secs),
                other => panic!("expected Connect, got {other:?}"),
            }
        }
    }

    /// #4348: RDP moves files with drive redirection and clipboard copy/paste;
    /// it has no `fileTransfer` opt-in, so its tabs hide the side-channel UI.
    #[test]
    fn rdp_schema_offers_no_side_channel_file_transfer() {
        assert!(!crate::connection::schema_offers_file_side_channel(
            &rdp_settings_schema()
        ));
    }

    /// #4865: the SSH Tunnel group mirrors VNC's — same keys, tunnel-gated.
    #[test]
    fn schema_has_the_shared_ssh_tunnel_group() {
        let schema = rdp_settings_schema();
        let group = schema
            .groups
            .iter()
            .find(|g| g.key == "sshTunnel")
            .expect("RDP offers an SSH Tunnel group");
        let vnc = crate::connection::graphical_ssh_tunnel::ssh_tunnel_group("VNC");
        let keys = |g: &SettingsGroup| g.fields.iter().map(|f| f.key.clone()).collect::<Vec<_>>();
        assert_eq!(keys(group), keys(&vnc));
        let toggle = &group.fields[0];
        assert_eq!(toggle.key, "useSshTunnel");
        assert_eq!(toggle.default, Some(serde_json::json!(false)));
        assert!(toggle.description.as_deref().unwrap().contains("RDP"));
    }

    /// #4865: the SSH-tunnel rows are not part of `RdpConfig`, so the gateway
    /// password can never ride the sidecar's connect payload — nor the tunnel
    /// proxy's host, user or password (#4887), nor the direct connection's own
    /// proxy rows (#4899).
    #[test]
    fn ssh_tunnel_rows_never_reach_the_sidecar_payload() {
        let cfg = RdpConfig::from_settings(serde_json::json!({
            "host": "desk", "useSshTunnel": true, "sshHost": "bastion",
            "sshUsername": "arne", "sshPassword": "gateway-secret",
            "sshKeyPath": "~/.ssh/id",
            "sshProxyType": "socks5", "sshProxyHost": "proxy.corp",
            "sshProxyPort": 1080, "sshProxyUsername": "proxy-user",
            "sshProxyPassword": "proxy-secret",
            "proxyType": "http", "proxyHost": "direct-proxy.corp",
            "proxyPort": 3128, "proxyUsername": "direct-user",
            "proxyPassword": "direct-proxy-secret",
        }))
        .unwrap();
        let wire = serde_json::to_string(&cfg).unwrap();
        for leaked in [
            "gateway-secret",
            "bastion",
            "sshKeyPath",
            "proxy-secret",
            "proxy.corp",
            "proxy-user",
            "sshProxy",
            "direct-proxy-secret",
            "direct-proxy.corp",
            "direct-user",
            "proxyType",
            "proxyPassword",
        ] {
            assert!(!wire.contains(leaked), "{leaked}: {wire}");
        }
    }

    #[test]
    fn server_name_prefers_the_tunnel_name_over_the_loopback_host() {
        let mut cfg = RdpConfig {
            host: "127.0.0.1".to_string(),
            ..RdpConfig::default()
        };
        assert_eq!(cfg.server_name(), "127.0.0.1");
        cfg.tls_server_name = Some("  ".to_string());
        assert_eq!(cfg.server_name(), "127.0.0.1", "blank falls back to host");
        cfg.tls_server_name = Some("desk.corp".to_string());
        assert_eq!(cfg.server_name(), "desk.corp");
    }

    /// #4899: the direct Proxy group mirrors VNC's — same keys, a secret
    /// password, shown only with the SSH tunnel off.
    #[test]
    fn schema_proxy_group_shows_only_with_the_tunnel_off() {
        use crate::connection::schema_defaults::is_field_visible;
        let schema = rdp_settings_schema();
        let group = schema.groups.iter().find(|g| g.key == "proxy").unwrap();
        assert!(group.collapsed);
        assert_eq!(group.label, "Proxy");
        let keys: Vec<&str> = group.fields.iter().map(|f| f.key.as_str()).collect();
        assert_eq!(
            keys,
            [
                "proxyType",
                "proxyHost",
                "proxyPort",
                "proxyUsername",
                "proxyPassword"
            ]
        );
        let description = group.fields[0].description.as_deref().unwrap_or("");
        assert!(description.contains("RDP server"), "{description}");
        assert!(crate::connection::secrets::is_secret_field(
            &group.fields[4]
        ));
        let visible = |settings: serde_json::Value| -> usize {
            let settings = settings.as_object().unwrap().clone();
            group
                .fields
                .iter()
                .filter(|f| is_field_visible(f, &settings))
                .count()
        };
        assert_eq!(visible(serde_json::json!({"proxyType": "socks5"})), 5);
        assert_eq!(
            visible(serde_json::json!({"useSshTunnel": false, "proxyType": "socks4"})),
            4
        );
        assert_eq!(
            visible(serde_json::json!({"useSshTunnel": true, "proxyType": "http"})),
            0
        );
    }

    #[test]
    fn desktop_scale_factor_follows_the_client_display_in_dynamic_mode() {
        // #6928: a Retina tab asks the server to scale its UI to 200 %.
        let cfg: RdpConfig =
            serde_json::from_value(serde_json::json!({ "desktopScalePercent": 200 })).unwrap();
        assert_eq!(cfg.desktop_scale_factor(), Some(200));
        assert_eq!(RdpConfig::default().desktop_scale_factor(), None);
    }

    #[test]
    fn desktop_scale_factor_is_clamped_to_the_rdp_range() {
        let with = |percent| RdpConfig {
            desktop_scale_percent: Some(percent),
            ..RdpConfig::default()
        };
        assert_eq!(with(99).desktop_scale_factor(), None);
        assert_eq!(with(100).desktop_scale_factor(), Some(100));
        assert_eq!(with(900).desktop_scale_factor(), Some(500));
    }

    #[test]
    fn desktop_scale_factor_is_not_sent_when_the_tab_does_not_drive_the_size() {
        let fixed = RdpConfig {
            resolution_mode: "fixed".to_string(),
            desktop_scale_percent: Some(200),
            ..RdpConfig::default()
        };
        assert_eq!(fixed.desktop_scale_factor(), None);
        let multi = RdpConfig {
            monitors: "custom".to_string(),
            monitor_count: Some(2),
            desktop_scale_percent: Some(200),
            ..RdpConfig::default()
        };
        assert_eq!(multi.desktop_scale_factor(), None);
    }
}
