//! VNC connection settings: the deserialized config plus the schema the shared
//! connection editor renders.
//!
//! The schema is the **shared field base** (#1680) plus VNC-specific groups,
//! layered through the existing schema system — the user sees the same editor as
//! every other graphical type, only the protocol-specific rows differ. This is
//! the additive seam: the VNC backend never edits a hand-written editor switch.

use crate::connection::placeholder::{blank_placeholder, example_placeholder};
use serde::Deserialize;

use crate::config::{JumpHostConfig, SshConfig};
use crate::connection::editor_skeleton::options_group;
use crate::connection::graphical_files::FILE_TRANSFER_VIA_KEY;
use crate::connection::graphical_monitors::{
    deserialize_monitor_count, deserialize_monitor_rects, monitor_fields, resolve_monitor_layout,
    MonitorLayout, MonitorMode, MonitorRect, MONITORS_SINGLE,
};
use crate::connection::graphical_resolution::{
    normalize_fixed_size, server_resolution_fields, DEFAULT_FIXED_HEIGHT, DEFAULT_FIXED_WIDTH,
    RESOLUTION_MODE_DYNAMIC, RESOLUTION_MODE_SERVER,
};
use crate::connection::graphical_ssh_tunnel::{
    deserialize_route_hops, SshTunnelProxy, SshTunnelSettings, ROUTE_ENABLED_VALUE,
    ROUTE_HOST_VALUE,
};
use crate::connection::proxy_settings::{direct_proxy_group, DirectProxy};
use crate::connection::schema::{
    Condition, FieldType, FilePathKind, NoticeSeverity, SelectOption, SettingsField, SettingsGroup,
};
use crate::connection::{is_fixed_mode, shared_field_base, SettingsSchema};

use super::desktop_size::{DesktopSize, ResolutionMode};

/// Default RFB display 0 → port 5900.
pub const VNC_BASE_PORT: u16 = 5900;

/// The default [`VncConfig::quality`]: lossless Tight, no JPEG.
pub const QUALITY_LOSSLESS: &str = "lossless";

/// Tight quality presets: `(value, label, jpeg_quality_level, compress_level)`.
/// Levels are the RFB pseudo-encoding levels `0..=9` (#3464).
const QUALITY_PRESETS: [(&str, &str, u8, u8); 3] = [
    ("high", "High (JPEG, light compression)", 8, 1),
    ("medium", "Medium (JPEG, balanced)", 5, 5),
    ("low", "Low (JPEG, maximum compression)", 2, 9),
];

/// Deserialized VNC connection settings.
///
/// A superset of the shared field base plus the VNC-specific rows. Unknown keys
/// (e.g. frontend-only `scaleMode`, `autoReconnect`) are ignored.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VncConfig {
    /// Target host.
    pub host: String,
    /// Explicit TCP port. Overridden by [`display`](Self::display) when that is set.
    pub port: u16,
    /// Optional VNC display number; when set, the port is `5900 + display`.
    pub display: Option<u16>,
    /// VNC password (classic RFB auth). Empty means "no auth" is attempted.
    /// Also the password for the VeNCrypt `VncAuth`/`Plain` second stages.
    pub password: String,
    /// VNC username (the shared "Username" field). Used only for the VeNCrypt
    /// `Plain` sub-authentication; classic VNC-password auth ignores it.
    pub username: String,
    /// TLS certificate verification for VeNCrypt X509 sub-types: `"system"`
    /// (webpki roots — the default, rejects self-signed), `"insecure"` (accept
    /// any certificate, for self-signed servers), or `"ca"` (verify against
    /// [`tls_ca_path`](Self::tls_ca_path)).
    pub tls_verify: String,
    /// PEM CA bundle path used when [`tls_verify`](Self::tls_verify) is `"ca"`.
    pub tls_ca_path: Option<String>,
    /// TLS server name to verify the VeNCrypt certificate against, when it
    /// differs from [`host`](Self::host). Not an editor field: the desktop sets it
    /// when it dials the server through a loopback port forward (an agent-routed
    /// connection, #3241) so `host` is `127.0.0.1` but the certificate still
    /// names the real server.
    pub tls_server_name: Option<String>,
    /// Suppress all keyboard/mouse input when `true`.
    pub view_only: bool,
    /// Render server-pushed cursor shapes when `true`.
    pub show_remote_cursor: bool,
    /// Preferred framebuffer encoding: `"zrle"` (compressed) or `"raw"`.
    pub preferred_encoding: String,
    /// Pixel format requested from the server: `"32"` (true color, the default)
    /// or `"16"` (RGB565 high color, half the bandwidth). Anything else —
    /// including a stale `"24"` / `"8"` from the former shared select (#3460) —
    /// means 32-bit (#3464).
    pub color_depth: String,
    /// Tight image quality: `"lossless"` (the default — no JPEG, the behavior
    /// before #3464), or `"high"` / `"medium"` / `"low"`, which allow lossy JPEG
    /// sub-rects at a decreasing quality and increasing zlib compression.
    /// Unknown values mean lossless.
    pub quality: String,
    /// Remote resolution (#3463): `"server"` (the default — keep the size the
    /// server chose, the only behavior before #3463), `"dynamic"` (follow the
    /// tab via RFB `SetDesktopSize`) or `"fixed"` (request
    /// [`width`](Self::width) x [`height`](Self::height) once connected).
    /// Unknown values mean `"server"`.
    pub resolution_mode: String,
    /// Fixed desktop width in pixels (fixed resolution mode only).
    pub width: Option<u16>,
    /// Fixed desktop height in pixels (fixed resolution mode only).
    pub height: Option<u16>,
    /// The SSH route's jump hosts, outermost → innermost (`proxyJump`, the
    /// shared Jump host section, #9101). Non-empty means the server is reached
    /// through an SSH local forward on the innermost hop.
    #[serde(alias = "jumpHosts", deserialize_with = "deserialize_route_hops")]
    pub proxy_jump: Vec<JumpHostConfig>,
    /// The old one-hop SSH tunnel's toggle (saved before #9101); the `ssh*`
    /// rows below are that tunnel's. See
    /// [`graphical_ssh_tunnel`](crate::connection::graphical_ssh_tunnel).
    pub use_ssh_tunnel: bool,
    /// SSH gateway host for the tunnel.
    pub ssh_host: String,
    /// SSH gateway port.
    pub ssh_port: u16,
    /// SSH gateway username.
    pub ssh_username: String,
    /// SSH gateway authentication method: `"password"`, `"key"`, or `"agent"`.
    /// Empty is treated as `"password"` for backward compatibility with
    /// connections saved before key/agent auth existed.
    pub ssh_auth_method: String,
    /// Path to the private key file when [`ssh_auth_method`](Self::ssh_auth_method)
    /// is `"key"`.
    pub ssh_key_path: Option<String>,
    /// SSH gateway password. Doubles as the private-key passphrase when the auth
    /// method is `"key"`; ignored for `"agent"`.
    pub ssh_password: String,
    /// Outbound proxy for the SSH tunnel's SSH hop (`sshProxy*` rows, #4887).
    #[serde(flatten)]
    pub ssh_proxy: SshTunnelProxy,
    /// The **Proxy** group's `proxy*` rows (#4897): the VNC server, or with
    /// jump hosts the first jump host (#9101), is dialed through it. With the
    /// old tunnel on, [`ssh_proxy`](Self::ssh_proxy) applies to its SSH hop
    /// instead.
    #[serde(flatten)]
    pub proxy: DirectProxy,
    /// Allow file transfer over the connection's side channel — SFTP on the SSH
    /// tunnel's session, or the hosting agent's file service (#3770, #4191).
    /// Off by default; never honoured in view-only sessions.
    pub file_transfer: bool,
    /// Default destination folder on the file host. Unset means `~/Desktop`
    /// when it exists, else `~`.
    pub file_transfer_dir: Option<String>,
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
}

impl VncConfig {
    /// Parse connection settings, treating an explicit `null` member like a
    /// missing one (#4017): the editor sends `null` for every field the user left
    /// empty, which a plain `String` field would otherwise reject.
    pub fn from_settings(settings: serde_json::Value) -> Result<Self, serde_json::Error> {
        serde_json::from_value(crate::backends::without_null_fields(settings))
    }
}

impl Default for VncConfig {
    fn default() -> Self {
        Self {
            host: String::new(),
            port: VNC_BASE_PORT,
            display: None,
            password: String::new(),
            username: String::new(),
            tls_verify: "system".to_string(),
            tls_ca_path: None,
            tls_server_name: None,
            view_only: false,
            show_remote_cursor: true,
            preferred_encoding: "zrle".to_string(),
            color_depth: "32".to_string(),
            quality: QUALITY_LOSSLESS.to_string(),
            resolution_mode: RESOLUTION_MODE_SERVER.to_string(),
            width: None,
            height: None,
            proxy_jump: Vec::new(),
            use_ssh_tunnel: false,
            ssh_host: String::new(),
            ssh_port: 22,
            ssh_username: String::new(),
            ssh_auth_method: "password".to_string(),
            ssh_key_path: None,
            ssh_password: String::new(),
            ssh_proxy: SshTunnelProxy::default(),
            proxy: DirectProxy::default(),
            file_transfer: false,
            file_transfer_dir: None,
            monitors: MONITORS_SINGLE.to_string(),
            monitor_count: None,
            monitor_layout: Vec::new(),
        }
    }
}

impl VncConfig {
    /// The effective TCP port to reach the VNC server on.
    ///
    /// The display number wins when present (`5900 + display`), realizing the
    /// display↔port interplay on the connect side; otherwise the
    /// explicit port is used.
    pub fn effective_port(&self) -> u16 {
        match self.display {
            Some(d) => VNC_BASE_PORT.saturating_add(d),
            None => self.port,
        }
    }

    /// The remote-resolution mode (#3463). A fixed size is normalized into the
    /// shared 200..=8192 range; anything other than `"dynamic"` / `"fixed"`
    /// keeps the server's size.
    pub fn resolution_mode(&self) -> ResolutionMode {
        let mode = self.resolution_mode.trim();
        if is_fixed_mode(mode) {
            let (width, height) = normalize_fixed_size(
                self.width.unwrap_or(DEFAULT_FIXED_WIDTH),
                self.height.unwrap_or(DEFAULT_FIXED_HEIGHT),
            );
            ResolutionMode::Fixed { width, height }
        } else if mode.eq_ignore_ascii_case(RESOLUTION_MODE_DYNAMIC) {
            ResolutionMode::Dynamic
        } else {
            ResolutionMode::Server
        }
    }

    /// The multi-monitor layout this connection asks for, or `None` for a
    /// single-monitor session (#3696). The custom mode without a stamped layout
    /// uses the fixed size (or the editor's 1920x1080 default) per monitor.
    pub fn multi_monitor_layout(&self) -> Option<MonitorLayout> {
        let per_monitor = match self.resolution_mode() {
            ResolutionMode::Fixed { width, height } => (width, height),
            _ => (DEFAULT_FIXED_WIDTH, DEFAULT_FIXED_HEIGHT),
        };
        resolve_monitor_layout(
            MonitorMode::from_settings(&self.monitors, self.monitor_count),
            &self.monitor_layout,
            per_monitor,
        )
    }

    /// The remote-resolution negotiation state for a new connection: the
    /// resolution mode plus any multi-monitor layout (#3463, #3696).
    pub(super) fn desktop_size(&self) -> DesktopSize {
        DesktopSize::new(self.resolution_mode()).with_monitors(self.multi_monitor_layout())
    }

    /// Whether the raw (uncompressed) encoding was requested in preference to ZRLE.
    pub fn prefers_raw(&self) -> bool {
        self.preferred_encoding.eq_ignore_ascii_case("raw")
    }

    /// The bits per pixel to negotiate: 16 when the user picked 16-bit high
    /// color, otherwise 32 (the default for every other or missing value).
    pub fn color_depth_bpp(&self) -> u8 {
        if self.color_depth.trim() == "16" {
            16
        } else {
            32
        }
    }

    /// The RFB pixel format to request with `SetPixelFormat`.
    pub fn pixel_format(&self) -> vnc::PixelFormat {
        match self.color_depth_bpp() {
            16 => vnc::PixelFormat::rgb565(),
            _ => vnc::PixelFormat::rgba(),
        }
    }

    /// The Tight `(jpeg_quality_level, compress_level)` pseudo-encoding levels
    /// for the chosen quality, or `None` for lossless (no quality hints sent,
    /// so the server never switches to JPEG).
    pub fn tight_levels(&self) -> Option<(u8, u8)> {
        let quality = self.quality.trim();
        QUALITY_PRESETS
            .iter()
            .find(|(value, ..)| value.eq_ignore_ascii_case(quality))
            .map(|&(_, _, jpeg, compress)| (jpeg, compress))
    }

    /// The effective VeNCrypt TLS verification mode, normalized and defaulted to
    /// `"system"` for empty/unknown values.
    pub fn tls_verify_mode(&self) -> &str {
        match self.tls_verify.trim() {
            "insecure" => "insecure",
            "ca" => "ca",
            _ => "system",
        }
    }

    /// The SSH route of this connection, in the shared shape the RDP
    /// connection uses too (#4865, #9101).
    pub fn ssh_tunnel(&self) -> SshTunnelSettings {
        SshTunnelSettings {
            proxy_jump: self.proxy_jump.clone(),
            route_proxy: self.proxy.clone(),
            use_ssh_tunnel: self.use_ssh_tunnel,
            ssh_host: self.ssh_host.clone(),
            ssh_port: self.ssh_port,
            ssh_username: self.ssh_username.clone(),
            ssh_auth_method: self.ssh_auth_method.clone(),
            ssh_key_path: self.ssh_key_path.clone(),
            ssh_password: self.ssh_password.clone(),
            ssh_proxy: self.ssh_proxy.clone(),
        }
    }

    /// Whether the VNC server is reached through SSH: jump hosts (#9101), or
    /// the old tunnel toggle.
    pub fn ssh_tunnel_enabled(&self) -> bool {
        !self.proxy_jump.is_empty() || self.use_ssh_tunnel
    }

    /// The outbound proxy the VNC server itself is dialed through (#4897):
    /// the Proxy group's rows for a direct connection, `None` through SSH
    /// (the proxy then dials the first SSH hop, see [`Self::tunnel_ssh_config`]).
    pub fn direct_proxy(&self) -> Option<&crate::config::SshProxyConfig> {
        if self.ssh_tunnel_enabled() {
            None
        } else {
            self.proxy.0.as_ref()
        }
    }

    /// The effective SSH-tunnel auth method, defaulting to `"password"` when unset
    /// so connections saved before key/agent auth existed still authenticate.
    pub fn ssh_auth_method(&self) -> &str {
        if self.ssh_auth_method.trim().is_empty() {
            "password"
        } else {
            self.ssh_auth_method.as_str()
        }
    }

    /// Build the [`SshConfig`] of the SSH server the forward runs on, with its
    /// outer jump hosts — see [`SshTunnelSettings::ssh_config`].
    pub fn tunnel_ssh_config(&self) -> SshConfig {
        self.ssh_tunnel().ssh_config()
    }

    /// The SSH file side channel's host and account, as `(host, username)`:
    /// the innermost jump host, or the old tunnel's gateway — see
    /// [`SshTunnelSettings::forward_endpoint`] (#9244).
    pub fn file_route_endpoint(&self) -> (String, String) {
        self.ssh_tunnel().forward_endpoint()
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

/// Only shown when TLS verification is set to a custom CA bundle.
fn when_tls_ca() -> Option<Condition> {
    Some(Condition {
        field: "tlsVerify".to_string(),
        equals: serde_json::json!("ca"),
        ..Default::default()
    })
}

fn opt(value: &str, label: &str) -> SelectOption {
    SelectOption {
        value: value.to_string(),
        label: label.to_string(),
        description: None,
    }
}

/// The VNC color-depth select: exactly the pixel formats the client negotiates
/// and renders (see [`VncConfig::pixel_format`]).
fn color_depth_field() -> SettingsField {
    SettingsField {
        default: Some(serde_json::json!("32")),
        description: Some(
            "Pixel format requested from the server. 16-bit halves the bandwidth \
             at the cost of color banding."
                .to_string(),
        ),
        ..field(
            "colorDepth",
            "Color depth",
            FieldType::Select {
                options: vec![
                    opt("32", "32-bit (true color)"),
                    opt("16", "16-bit (high color)"),
                ],
            },
        )
    }
}

/// The Tight image-quality select (see [`VncConfig::tight_levels`]).
fn quality_field() -> SettingsField {
    let mut options = vec![opt(QUALITY_LOSSLESS, "Lossless (no JPEG)")];
    options.extend(
        QUALITY_PRESETS
            .iter()
            .map(|(value, label, ..)| opt(value, label)),
    );
    SettingsField {
        default: Some(serde_json::json!(QUALITY_LOSSLESS)),
        description: Some(
            "Image quality for Tight-capable servers. The JPEG levels trade image \
             quality for bandwidth on photo-like content. Has no effect with the \
             Raw encoding."
                .to_string(),
        ),
        ..field("quality", "Quality", FieldType::Select { options })
    }
}

/// The VNC connection editor schema: the shared field base (with a VNC color
/// depth in its Display group) plus the VNC-specific **VNC Options** and
/// **SSH Tunnel** groups.
pub fn vnc_settings_schema() -> SettingsSchema {
    let mut skeleton = shared_field_base(VNC_BASE_PORT);
    if let Some(display) = skeleton.options.iter_mut().find(|g| g.key == "display") {
        display.fields.push(color_depth_field());
        display.fields.extend(server_resolution_fields());
        display.fields.extend(monitor_fields());
    }

    skeleton.options.push(options_group(
        "vnc",
        "VNC",
        vec![
            SettingsField {
                description: Some(
                    "VNC display number. When set, the port becomes 5900 + display.".to_string(),
                ),
                field_type: FieldType::Number {
                    min: Some(0.0),
                    max: Some(255.0),
                },
                placeholder: example_placeholder("1"),
                ..field("display", "Display number", FieldType::Text)
            },
            SettingsField {
                default: Some(serde_json::json!("zrle")),
                // The frontend says what each encoding means (#6036).
                description: None,
                ..field(
                    "preferredEncoding",
                    "Encoding",
                    FieldType::Select {
                        options: vec![
                            SelectOption {
                                value: "zrle".to_string(),
                                label: "ZRLE (compressed)".to_string(),
                                description: None,
                            },
                            SelectOption {
                                value: "raw".to_string(),
                                label: "Raw (uncompressed)".to_string(),
                                description: None,
                            },
                        ],
                    },
                )
            },
            quality_field(),
            SettingsField {
                default: Some(serde_json::json!(true)),
                description: Some(
                    "Render the remote cursor shape pushed by the server.".to_string(),
                ),
                ..field("showRemoteCursor", "Show remote cursor", FieldType::Boolean)
            },
            SettingsField {
                default: Some(serde_json::json!("system")),
                description: Some(
                    "How to verify the server's TLS certificate when the server \
                     negotiates VeNCrypt (X509). \"System\" trusts public CAs; \
                     \"Accept self-signed\" skips verification (insecure); \"Custom \
                     CA\" verifies against a PEM bundle."
                        .to_string(),
                ),
                ..field(
                    "tlsVerify",
                    "TLS certificate verification",
                    FieldType::Select {
                        options: vec![
                            SelectOption {
                                value: "system".to_string(),
                                label: "System trust store".to_string(),
                                description: None,
                            },
                            SelectOption {
                                value: "insecure".to_string(),
                                label: "Accept self-signed (insecure)".to_string(),
                                description: None,
                            },
                            SelectOption {
                                value: "ca".to_string(),
                                label: "Custom CA bundle".to_string(),
                                description: None,
                            },
                        ],
                    },
                )
            },
            SettingsField {
                supports_tilde_expansion: true,
                supports_env_expansion: true,
                placeholder: example_placeholder("~/.vnc/ca.pem"),
                description: Some(
                    "PEM CA bundle used to verify the VeNCrypt TLS certificate.".to_string(),
                ),
                visible_when: when_tls_ca(),
                ..field(
                    "tlsCaPath",
                    "TLS CA bundle",
                    FieldType::FilePath {
                        kind: FilePathKind::File,
                    },
                )
            },
        ],
    ));

    skeleton.options.push(file_transfer_group());

    // Outbound proxy (#4897), collapsed. The SSH route is the editor's shared
    // Jump host section (#9101), not a schema group.
    skeleton.proxy = Some(direct_proxy_group("VNC"));

    skeleton.into_schema()
}

/// Only shown when `fileTransfer` is enabled.
fn when_file_transfer_enabled() -> Option<Condition> {
    Some(Condition {
        field: "fileTransfer".to_string(),
        equals: serde_json::json!(true),
        ..Default::default()
    })
}

/// Whether the connection goes through jump hosts (#9101): the editor derives
/// [`ROUTE_ENABLED_VALUE`] from its Jump host section. Core never derives it,
/// so here a connection counts as direct.
fn when_tunnel_is(enabled: bool) -> Condition {
    Condition {
        field: ROUTE_ENABLED_VALUE.to_string(),
        equals: serde_json::json!(true),
        negate: !enabled,
        ..Default::default()
    }
}

/// Whether the VNC `host`, as seen from the innermost jump host (the
/// editor-derived [`ROUTE_HOST_VALUE`], #9101), is that same host
/// (loopback or the same name) — the editor-side twin of the per-session
/// `sameHost` verdict (#4198, [`crate::connection::graphical_files::is_same_host`]).
fn when_vnc_host_is_ssh_host(same: bool) -> Condition {
    Condition {
        field: "host".to_string(),
        equals: serde_json::json!(same),
        same_host_as: Some(ROUTE_HOST_VALUE.to_string()),
        ..Default::default()
    }
}

/// Whether the VNC `host` and the linked SSH connection's host
/// (`fileTransferVia.host`, a value the editor derives from the picked saved
/// connection) name the same host as seen from this computer (#4194). Core
/// never derives that value, so here the comparison sees an unset side and
/// counts the hosts as the same.
fn when_vnc_host_is_linked_host(same: bool) -> Condition {
    Condition {
        field: "host".to_string(),
        equals: serde_json::json!(same),
        same_name_as: Some(format!("{FILE_TRANSFER_VIA_KEY}.host")),
        ..Default::default()
    }
}

/// The "File transfer" group (#3770, #4191): the opt-in plus the default
/// folder. Off by default. The notice says where files land;
/// the live route (SSH vs agent host, and whether that is the desktop host) is
/// resolved per session by `remote_desktop_file_channel`. A direct connection
/// may link a saved SSH connection as its route (#4194).
fn file_transfer_group() -> SettingsGroup {
    SettingsGroup {
        collapsed: false,
        key: "fileTransfer".to_string(),
        label: "File transfer".to_string(),
        fields: vec![
            SettingsField {
                default: Some(serde_json::json!(false)),
                description: Some(
                    "Move files over SFTP on the connection's last jump host, or its agent. \
                     VNC itself has no portable file transfer. Not available in \
                     view-only sessions."
                        .to_string(),
                ),
                ..field(
                    "fileTransfer",
                    "Allow file transfer over the side channel",
                    FieldType::Boolean,
                )
            },
            SettingsField {
                placeholder: blank_placeholder("~/Desktop, else the home folder"),
                description: Some(
                    "Folder on the file host that uploads go to. Empty means \
                     ~/Desktop if it exists, else the home folder."
                        .to_string(),
                ),
                visible_when: when_file_transfer_enabled(),
                ..field("fileTransferDir", "Default folder", FieldType::Text)
            },
            SettingsField {
                description: Some(
                    "A direct connection has no side channel of its own: link a saved \
                     SSH connection to move files over SFTP on its host, with its \
                     usual sign-in and host-key check."
                        .to_string(),
                ),
                visible_when: Some(Condition {
                    all_of: vec![when_tunnel_is(false)],
                    ..when_file_transfer_enabled().unwrap_or_default()
                }),
                ..field(
                    FILE_TRANSFER_VIA_KEY,
                    "File transfer via",
                    FieldType::SavedConnection {
                        connection_type: "ssh".to_string(),
                        match_host_field: Some("host".to_string()),
                    },
                )
            },
            SettingsField {
                description: Some(
                    "Files go to the last jump host, the agent host, or — for a \
                     direct connection — the linked SSH connection's host, as that \
                     host's user. If that is not the VNC desktop host, files land \
                     there, not on the desktop."
                        .to_string(),
                ),
                visible_when: Some(Condition {
                    any_of: vec![
                        Condition {
                            all_of: vec![when_vnc_host_is_linked_host(true)],
                            ..when_tunnel_is(false)
                        },
                        Condition {
                            all_of: vec![when_vnc_host_is_ssh_host(true)],
                            ..when_tunnel_is(true)
                        },
                    ],
                    ..when_file_transfer_enabled().unwrap_or_default()
                }),
                ..field(
                    "fileTransferRouteNotice",
                    "",
                    FieldType::Notice {
                        severity: NoticeSeverity::Info,
                    },
                )
            },
            SettingsField {
                description: Some(
                    "Files would go to {{proxyJump.host}}, not to the desktop host {{host}}. \
                     The VNC host is reached through that jump host, so uploads land \
                     there, as its user."
                        .to_string(),
                ),
                visible_when: Some(Condition {
                    all_of: vec![when_tunnel_is(true), when_vnc_host_is_ssh_host(false)],
                    ..when_file_transfer_enabled().unwrap_or_default()
                }),
                ..field(
                    "fileTransferHostWarning",
                    "",
                    FieldType::Notice {
                        severity: NoticeSeverity::Warning,
                    },
                )
            },
            SettingsField {
                description: Some(
                    "Files would go to {{fileTransferVia.host}}, the host of the linked \
                     SSH connection, not to the desktop host {{host}}. Uploads land \
                     there, as that connection's user."
                        .to_string(),
                ),
                visible_when: Some(Condition {
                    all_of: vec![when_tunnel_is(false), when_vnc_host_is_linked_host(false)],
                    ..when_file_transfer_enabled().unwrap_or_default()
                }),
                ..field(
                    "fileTransferViaHostWarning",
                    "",
                    FieldType::Notice {
                        severity: NoticeSeverity::Warning,
                    },
                )
            },
        ],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Regression (#4017): a VNC connection created in the editor carries `null`
    /// for every field left empty (the type-switch reset, #1820). The whole parse
    /// failed with "invalid type: null, expected a string", so no editor-created
    /// VNC connection could open. Nulls must fall back to the field defaults.
    #[test]
    fn from_settings_treats_null_fields_as_unset() {
        let cfg = VncConfig::from_settings(serde_json::json!({
            "host": "127.0.0.1",
            "port": 2501,
            "display": null,
            "password": "testpass",
            "username": null,
            "tlsVerify": null,
            "tlsCaPath": null,
            "sshHost": null,
            "sshUsername": null,
            "sshPassword": null,
            "sshKeyPath": null,
            "sshPort": null,
            "monitorCount": null,
            "useSshTunnel": false,
        }))
        .expect("null fields must not fail the parse");
        assert_eq!(cfg.host, "127.0.0.1");
        assert_eq!(cfg.port, 2501);
        assert_eq!(cfg.password, "testpass");
        assert_eq!(cfg.username, "");
        assert_eq!(cfg.display, None);
        assert_eq!(cfg.tls_verify, VncConfig::default().tls_verify);
        assert_eq!(cfg.ssh_host, "");
        assert_eq!(cfg.ssh_port, VncConfig::default().ssh_port);
        assert_eq!(cfg.monitor_count, None);
    }

    #[test]
    fn defaults_target_display_zero() {
        let cfg = VncConfig::default();
        assert_eq!(cfg.port, 5900);
        assert_eq!(cfg.effective_port(), 5900);
        assert!(cfg.show_remote_cursor);
        assert!(!cfg.prefers_raw());
    }

    // A secret containing `$`, `${VAR}`, and a leading `~` — all valid password
    // characters. If any field were run through shell/env/tilde expansion the
    // `${VAR}` would resolve to the process-environment value (a secret-leak
    // channel) and the leading `~` would become a home path (corruption), so a
    // verbatim round-trip is the guarantee this locks.
    const SECRET_WITH_METACHARS: &str = "~p@$$${TERMIHUB_TEST_SECRET_LEAK}w0rd";

    #[test]
    fn vnc_secret_fields_are_never_shell_expanded() {
        // VncConfig has no `expand()`: neither the RFB `password` nor the SSH
        // tunnel `ssh_password` may ever be env/tilde-expanded. Set the leak var
        // so any accidental `${VAR}` expansion would be caught red-handed.
        temp_env::with_var(
            "TERMIHUB_TEST_SECRET_LEAK",
            Some("leaked-env-value"),
            || {
                let cfg: VncConfig = serde_json::from_value(serde_json::json!({
                    "host": "h",
                    "password": SECRET_WITH_METACHARS,
                    "useSshTunnel": true,
                    "sshHost": "gateway",
                    "sshUsername": "admin",
                    "sshAuthMethod": "password",
                    "sshPassword": SECRET_WITH_METACHARS,
                }))
                .unwrap();
                assert_eq!(
                    cfg.password, SECRET_WITH_METACHARS,
                    "VNC RFB password must be preserved verbatim (no expansion, no env leak)"
                );
                assert_eq!(
                    cfg.ssh_password, SECRET_WITH_METACHARS,
                    "VNC SSH-tunnel password must be preserved verbatim (no expansion, no env leak)"
                );
                // The gateway secret reaches SSH auth via `tunnel_ssh_config()`;
                // that builder must carry it through untouched too.
                assert_eq!(
                    cfg.tunnel_ssh_config().password.as_deref(),
                    Some(SECRET_WITH_METACHARS),
                    "tunnel SSH config must carry the gateway password verbatim"
                );
            },
        );
    }

    #[test]
    fn display_overrides_port() {
        let cfg: VncConfig = serde_json::from_value(serde_json::json!({
            "host": "h", "port": 5999, "display": 3
        }))
        .unwrap();
        assert_eq!(cfg.effective_port(), 5903);
    }

    #[test]
    fn explicit_port_used_without_display() {
        let cfg: VncConfig = serde_json::from_value(serde_json::json!({
            "host": "h", "port": 5905
        }))
        .unwrap();
        assert_eq!(cfg.effective_port(), 5905);
    }

    #[test]
    fn effective_port_saturates() {
        let cfg = VncConfig {
            display: Some(u16::MAX),
            ..Default::default()
        };
        assert_eq!(cfg.effective_port(), u16::MAX);
    }

    #[test]
    fn unknown_frontend_only_keys_are_ignored() {
        let cfg: VncConfig = serde_json::from_value(serde_json::json!({
            "host": "h", "scaleMode": "fit", "autoReconnect": true
        }))
        .unwrap();
        assert_eq!(cfg.host, "h");
    }

    #[test]
    fn raw_encoding_preference_detected() {
        let cfg: VncConfig = serde_json::from_value(serde_json::json!({
            "host": "h", "preferredEncoding": "raw"
        }))
        .unwrap();
        assert!(cfg.prefers_raw());
    }

    #[test]
    fn schema_extends_shared_base_with_vnc_groups() {
        let schema = vnc_settings_schema();
        let keys: Vec<&str> = schema.groups.iter().map(|g| g.key.as_str()).collect();
        // Shared base first, then the protocol-specific groups appended.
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

    // --- VeNCrypt TLS auth (#1714) ---

    #[test]
    fn tls_verify_defaults_to_system() {
        let cfg = VncConfig::default();
        assert_eq!(cfg.tls_verify_mode(), "system");
        assert!(cfg.tls_ca_path.is_none());
        assert_eq!(cfg.username, "");
    }

    #[test]
    fn tls_verify_mode_normalizes_values() {
        let mk = |v: &str| VncConfig {
            tls_verify: v.to_string(),
            ..VncConfig::default()
        };
        assert_eq!(mk("insecure").tls_verify_mode(), "insecure");
        assert_eq!(mk("ca").tls_verify_mode(), "ca");
        assert_eq!(mk("system").tls_verify_mode(), "system");
        // Empty/unknown fall back to the secure default.
        assert_eq!(mk("").tls_verify_mode(), "system");
        assert_eq!(mk("bogus").tls_verify_mode(), "system");
    }

    #[test]
    fn username_deserializes_from_shared_field() {
        // The shared "authentication" group already exposes a username field; VeNCrypt
        // Plain reuses it.
        let cfg: VncConfig = serde_json::from_value(serde_json::json!({
            "host": "h", "username": "alice", "tlsVerify": "insecure"
        }))
        .unwrap();
        assert_eq!(cfg.username, "alice");
        assert_eq!(cfg.tls_verify_mode(), "insecure");
    }

    #[test]
    fn schema_exposes_tls_verify_and_ca_path() {
        let schema = vnc_settings_schema();
        let group = schema.groups.iter().find(|g| g.key == "vnc").unwrap();
        let verify = group.fields.iter().find(|f| f.key == "tlsVerify").unwrap();
        assert_eq!(verify.default, Some(serde_json::json!("system")));
        if let FieldType::Select { options } = &verify.field_type {
            let values: Vec<&str> = options.iter().map(|o| o.value.as_str()).collect();
            assert_eq!(values, vec!["system", "insecure", "ca"]);
        } else {
            panic!("tlsVerify must be a select");
        }
        // The CA path picker only appears for the custom-CA mode.
        let ca = group.fields.iter().find(|f| f.key == "tlsCaPath").unwrap();
        assert!(matches!(
            ca.field_type,
            FieldType::FilePath {
                kind: FilePathKind::File
            }
        ));
        let cond = ca.visible_when.as_ref().unwrap();
        assert_eq!(cond.field, "tlsVerify");
        assert_eq!(cond.equals, serde_json::json!("ca"));
    }

    #[test]
    fn monitors_default_to_single_and_resolve_a_stamped_layout() {
        let cfg: VncConfig = serde_json::from_value(serde_json::json!({ "host": "h" })).unwrap();
        assert!(cfg.multi_monitor_layout().is_none());
        assert!(!cfg.desktop_size().negotiates_layout());

        let cfg: VncConfig = serde_json::from_value(serde_json::json!({
            "host": "h",
            "monitors": "all",
            "monitorLayout": [
                { "x": 0, "y": 0, "width": 1024, "height": 768, "primary": true },
                { "x": 1024, "y": 0, "width": 1024, "height": 768 }
            ]
        }))
        .unwrap();
        assert_eq!(
            cfg.multi_monitor_layout().map(|l| l.desktop_size()),
            Some((2048, 768))
        );
        // The server-default resolution mode still negotiates the layout.
        assert!(cfg.desktop_size().negotiates_layout());
    }

    #[test]
    fn custom_monitors_without_a_layout_use_the_fixed_size() {
        let cfg: VncConfig = serde_json::from_value(serde_json::json!({
            "host": "h",
            "monitors": "custom",
            "monitorCount": 2,
            "resolutionMode": "fixed",
            "width": 1280,
            "height": 720
        }))
        .unwrap();
        assert_eq!(
            cfg.multi_monitor_layout().map(|l| l.desktop_size()),
            Some((2560, 720))
        );
    }

    #[test]
    fn schema_has_no_domain_field() {
        let schema = vnc_settings_schema();
        let has_domain = schema
            .groups
            .iter()
            .flat_map(|g| &g.fields)
            .any(|f| f.key == "domain");
        assert!(!has_domain, "VNC must not expose a domain field");
    }

    #[test]
    fn schema_exposes_server_dynamic_and_fixed_resolution() {
        let schema = vnc_settings_schema();
        let display = schema
            .groups
            .iter()
            .find(|g| g.key == "display")
            .expect("display group");
        let mode = display
            .fields
            .iter()
            .find(|f| f.key == "resolutionMode")
            .expect("VNC exposes a resolution mode (#3463)");
        assert_eq!(mode.default, Some(serde_json::json!("server")));
        let FieldType::Select { options } = &mode.field_type else {
            panic!("resolutionMode must be a select");
        };
        let values: Vec<&str> = options.iter().map(|o| o.value.as_str()).collect();
        assert_eq!(values, vec!["server", "dynamic", "fixed"]);
        for key in ["width", "height"] {
            let f = display.fields.iter().find(|f| f.key == key).unwrap();
            let cond = f.visible_when.as_ref().expect("gated on fixed");
            assert_eq!(cond.equals, serde_json::json!("fixed"));
        }
    }

    #[test]
    fn resolution_mode_defaults_to_server_for_old_configs() {
        // A config saved before #3463 carries no resolution keys at all.
        let cfg: VncConfig = serde_json::from_value(serde_json::json!({ "host": "h" })).unwrap();
        assert_eq!(cfg.resolution_mode(), ResolutionMode::Server);
        assert_eq!(
            VncConfig::default().resolution_mode(),
            ResolutionMode::Server
        );
        for stale in ["", "bogus", "auto"] {
            let cfg = VncConfig {
                resolution_mode: stale.to_string(),
                ..Default::default()
            };
            assert_eq!(cfg.resolution_mode(), ResolutionMode::Server, "{stale:?}");
        }
    }

    #[test]
    fn resolution_mode_parses_dynamic_and_normalized_fixed() {
        let parse = |v: serde_json::Value| {
            serde_json::from_value::<VncConfig>(v)
                .unwrap()
                .resolution_mode()
        };
        assert_eq!(
            parse(serde_json::json!({ "resolutionMode": "Dynamic", "width": 800 })),
            ResolutionMode::Dynamic
        );
        assert_eq!(
            parse(serde_json::json!({ "resolutionMode": "fixed", "width": 1280, "height": 720 })),
            ResolutionMode::Fixed {
                width: 1280,
                height: 720
            }
        );
        // Missing size → the editor's defaults; out-of-range → clamped.
        assert_eq!(
            parse(serde_json::json!({ "resolutionMode": "fixed" })),
            ResolutionMode::Fixed {
                width: 1920,
                height: 1080
            }
        );
        assert_eq!(
            parse(serde_json::json!({ "resolutionMode": "fixed", "width": 10, "height": 9000 })),
            ResolutionMode::Fixed {
                width: 200,
                height: 8192
            }
        );
    }

    #[test]
    fn schema_display_group_offers_only_negotiable_color_depths() {
        let schema = vnc_settings_schema();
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
                "colorDepth",
                "resolutionMode",
                "width",
                "height",
                "monitors",
                "monitorCount"
            ]
        );
        let depth = &display.fields[1];
        assert_eq!(depth.default, Some(serde_json::json!("32")));
        let FieldType::Select { options } = &depth.field_type else {
            panic!("colorDepth must be a select");
        };
        let values: Vec<&str> = options.iter().map(|o| o.value.as_str()).collect();
        assert_eq!(values, vec!["32", "16"]);
        // Every offered value negotiates exactly that depth.
        for opt in options {
            let cfg = VncConfig {
                color_depth: opt.value.clone(),
                ..Default::default()
            };
            assert_eq!(cfg.color_depth_bpp().to_string(), opt.value);
            assert_eq!(cfg.pixel_format().bits_per_pixel.to_string(), opt.value);
        }
    }

    #[test]
    fn color_depth_defaults_to_32_bit_and_tolerates_legacy_values() {
        assert_eq!(VncConfig::default().color_depth_bpp(), 32);
        // A config saved before #3464 has no colorDepth at all.
        let legacy: VncConfig = serde_json::from_value(serde_json::json!({"host": "h"})).unwrap();
        assert_eq!(legacy.color_depth_bpp(), 32);
        let pf = legacy.pixel_format();
        assert_eq!(pf.bits_per_pixel, 32);
        assert_eq!((pf.red_shift, pf.green_shift, pf.blue_shift), (0, 8, 16));
        // Values from the former shared select (#3460) fall back to 32-bit.
        for stale in ["24", "8", "", "bogus"] {
            let cfg: VncConfig =
                serde_json::from_value(serde_json::json!({"host": "h", "colorDepth": stale}))
                    .unwrap();
            assert_eq!(cfg.color_depth_bpp(), 32, "{stale:?}");
        }
        let high: VncConfig =
            serde_json::from_value(serde_json::json!({"host": "h", "colorDepth": "16"})).unwrap();
        let pf = high.pixel_format();
        assert_eq!(pf.bits_per_pixel, 16);
        assert_eq!((pf.red_max, pf.green_max, pf.blue_max), (31, 63, 31));
    }

    #[test]
    fn quality_defaults_to_lossless_and_maps_presets_to_tight_levels() {
        assert_eq!(VncConfig::default().tight_levels(), None);
        let legacy: VncConfig = serde_json::from_value(serde_json::json!({"host": "h"})).unwrap();
        assert_eq!(legacy.quality, QUALITY_LOSSLESS);
        assert_eq!(legacy.tight_levels(), None);
        let mk = |q: &str| VncConfig {
            quality: q.to_string(),
            ..Default::default()
        };
        assert_eq!(mk("high").tight_levels(), Some((8, 1)));
        assert_eq!(mk("medium").tight_levels(), Some((5, 5)));
        assert_eq!(mk("low").tight_levels(), Some((2, 9)));
        assert_eq!(mk("bogus").tight_levels(), None);
        assert_eq!(mk("").tight_levels(), None);
    }

    #[test]
    fn schema_exposes_quality_select_in_vnc_options() {
        let schema = vnc_settings_schema();
        let group = schema.groups.iter().find(|g| g.key == "vnc").unwrap();
        let keys: Vec<&str> = group.fields.iter().map(|f| f.key.as_str()).collect();
        let enc = keys.iter().position(|k| *k == "preferredEncoding").unwrap();
        assert_eq!(keys.get(enc + 1), Some(&"quality"));
        let quality = group.fields.iter().find(|f| f.key == "quality").unwrap();
        assert_eq!(quality.default, Some(serde_json::json!("lossless")));
        let FieldType::Select { options } = &quality.field_type else {
            panic!("quality must be a select");
        };
        let values: Vec<&str> = options.iter().map(|o| o.value.as_str()).collect();
        assert_eq!(values, vec!["lossless", "high", "medium", "low"]);
        for opt in options {
            let cfg = VncConfig {
                quality: opt.value.clone(),
                ..Default::default()
            };
            assert_eq!(cfg.tight_levels().is_none(), opt.value == "lossless");
        }
    }

    #[test]
    fn schema_exposes_unified_connect_timeout() {
        // #4402: same key/label/bounds as the unified field, and the schema
        // default matches the timeout the backend falls back to.
        let schema = vnc_settings_schema();
        let field = schema
            .groups
            .iter()
            .flat_map(|g| &g.fields)
            .find(|f| f.key == crate::connection::CONNECT_TIMEOUT_KEY)
            .expect("VNC schema must expose connectTimeoutSecs");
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
    fn schema_port_defaults_to_5900() {
        let schema = vnc_settings_schema();
        let port = schema.groups[0]
            .fields
            .iter()
            .find(|f| f.key == "port")
            .unwrap();
        assert_eq!(port.default, Some(serde_json::json!(5900)));
    }

    #[test]
    fn file_transfer_defaults_off_and_parses_opt_in() {
        let cfg = VncConfig::from_settings(serde_json::json!({ "host": "h" })).unwrap();
        assert!(!cfg.file_transfer);
        assert_eq!(cfg.file_transfer_dir, None);
        let cfg = VncConfig::from_settings(serde_json::json!({
            "host": "h",
            "fileTransfer": true,
            "fileTransferDir": "~/Uploads",
        }))
        .unwrap();
        assert!(cfg.file_transfer);
        assert_eq!(cfg.file_transfer_dir.as_deref(), Some("~/Uploads"));
    }

    #[test]
    fn schema_has_file_transfer_group_off_by_default() {
        let schema = vnc_settings_schema();
        let keys: Vec<&str> = schema.groups.iter().map(|g| g.key.as_str()).collect();
        let files = keys.iter().position(|k| *k == "fileTransfer").unwrap();
        let group = &schema.groups[files];
        assert_eq!(group.label, "File transfer");
        let toggle = group
            .fields
            .iter()
            .find(|f| f.key == "fileTransfer")
            .unwrap();
        assert!(matches!(toggle.field_type, FieldType::Boolean));
        assert_eq!(toggle.default, Some(serde_json::json!(false)));
        assert!(toggle.visible_when.is_none());
        for key in [
            "fileTransferDir",
            "fileTransferVia",
            "fileTransferRouteNotice",
            "fileTransferHostWarning",
            "fileTransferViaHostWarning",
        ] {
            let f = group.fields.iter().find(|f| f.key == key).unwrap();
            let cond = f.visible_when.as_ref().unwrap();
            assert_eq!(cond.field, "fileTransfer");
            assert_eq!(cond.equals, serde_json::json!(true));
        }
    }

    /// #4198: the File Transfer group shows the info notice, or — exactly when
    /// the SSH tunnel host is not the desktop host — the warning instead.
    #[test]
    fn file_transfer_notice_warns_only_when_files_land_off_the_desktop_host() {
        use crate::connection::schema_defaults::is_field_visible;
        let schema = vnc_settings_schema();
        let group = schema
            .groups
            .iter()
            .find(|g| g.key == "fileTransfer")
            .unwrap();
        let notice = |key: &str| group.fields.iter().find(|f| f.key == key).unwrap();
        let info = notice("fileTransferRouteNotice");
        let warning = notice("fileTransferHostWarning");
        assert!(matches!(
            warning.field_type,
            FieldType::Notice {
                severity: NoticeSeverity::Warning
            }
        ));
        let shown = |settings: serde_json::Value| {
            let map = settings.as_object().unwrap().clone();
            (
                is_field_visible(info, &map),
                is_field_visible(warning, &map),
            )
        };
        let gateway = serde_json::json!({
            "fileTransfer": true, "proxyJump.enabled": true,
            "host": "10.0.4.17", "proxyJump.host": "bastion.corp",
        });
        assert_eq!(shown(gateway), (false, true));
        let loopback = serde_json::json!({
            "fileTransfer": true, "proxyJump.enabled": true,
            "host": "localhost", "proxyJump.host": "bastion.corp",
        });
        assert_eq!(shown(loopback), (true, false));
        let same_name = serde_json::json!({
            "fileTransfer": true, "proxyJump.enabled": true,
            "host": "Desk.Corp", "proxyJump.host": "desk.corp.",
        });
        assert_eq!(shown(same_name), (true, false));
        let no_tunnel = serde_json::json!({
            "fileTransfer": true, "proxyJump.enabled": false,
            "host": "10.0.4.17", "proxyJump.host": "bastion.corp",
        });
        assert_eq!(shown(no_tunnel), (true, false));
        let off = serde_json::json!({
            "fileTransfer": false, "proxyJump.enabled": true,
            "host": "10.0.4.17", "proxyJump.host": "bastion.corp",
        });
        assert_eq!(shown(off), (false, false));
        let warning_text = warning.description.as_deref().unwrap();
        assert!(warning_text.contains("{{proxyJump.host}}") && warning_text.contains("{{host}}"));
    }

    /// #4194: a direct connection (no SSH tunnel) offers a "File transfer via"
    /// picker of saved SSH connections, preselecting one on the VNC host, and
    /// warns when the linked connection's host is not the VNC host. The
    /// linked host reaches the condition as the form-derived
    /// `fileTransferVia.host` value; core never derives it, so the warning stays
    /// hidden here unless the value is supplied.
    #[test]
    fn direct_connection_offers_a_linked_ssh_file_route() {
        use crate::connection::schema_defaults::is_field_visible;
        let schema = vnc_settings_schema();
        let group = schema
            .groups
            .iter()
            .find(|g| g.key == "fileTransfer")
            .unwrap();
        let field = |key: &str| group.fields.iter().find(|f| f.key == key).unwrap();
        let picker = field("fileTransferVia");
        assert_eq!(picker.label, "File transfer via");
        assert!(!picker.required);
        match &picker.field_type {
            FieldType::SavedConnection {
                connection_type,
                match_host_field,
            } => {
                assert_eq!(connection_type, "ssh");
                assert_eq!(match_host_field.as_deref(), Some("host"));
            }
            other => panic!("expected a saved-connection picker, got {other:?}"),
        }
        let warning = field("fileTransferViaHostWarning");
        assert!(matches!(
            warning.field_type,
            FieldType::Notice {
                severity: NoticeSeverity::Warning
            }
        ));
        let shown = |settings: serde_json::Value| {
            let map = settings.as_object().unwrap().clone();
            (
                is_field_visible(picker, &map),
                is_field_visible(warning, &map),
            )
        };
        let mismatch = serde_json::json!({
            "fileTransfer": true, "proxyJump.enabled": false,
            "host": "office-pc", "fileTransferVia": "Lab/Tiger",
            "fileTransferVia.host": "tiger-box",
        });
        let info = field("fileTransferRouteNotice");
        assert!(
            !is_field_visible(info, mismatch.as_object().unwrap()),
            "the warning replaces the info notice"
        );
        assert_eq!(shown(mismatch), (true, true));
        let same = serde_json::json!({
            "fileTransfer": true, "proxyJump.enabled": false,
            "host": "Tiger-Box", "fileTransferVia": "Lab/Tiger",
            "fileTransferVia.host": "tiger-box",
        });
        assert!(is_field_visible(info, same.as_object().unwrap()));
        assert_eq!(shown(same), (true, false));
        let loopback_desktop = serde_json::json!({
            "fileTransfer": true, "proxyJump.enabled": false,
            "host": "localhost", "fileTransferVia": "Lab/Tiger",
            "fileTransferVia.host": "tiger-box",
        });
        assert_eq!(shown(loopback_desktop), (true, true));
        let unlinked = serde_json::json!({
            "fileTransfer": true, "proxyJump.enabled": false, "host": "office-pc",
        });
        assert_eq!(shown(unlinked), (true, false));
        let tunnelled = serde_json::json!({
            "fileTransfer": true, "proxyJump.enabled": true,
            "host": "office-pc", "fileTransferVia": "Lab/Tiger",
            "fileTransferVia.host": "tiger-box",
        });
        assert_eq!(
            shown(tunnelled),
            (false, false),
            "only for direct connections"
        );
        let off = serde_json::json!({
            "fileTransfer": false, "proxyJump.enabled": false,
            "host": "office-pc", "fileTransferVia.host": "tiger-box",
        });
        assert_eq!(shown(off), (false, false));
        let text = warning.description.as_deref().unwrap();
        assert!(text.contains("{{fileTransferVia.host}}") && text.contains("{{host}}"));
    }

    #[test]
    fn tunnel_defaults_to_password_auth() {
        let cfg = VncConfig::default();
        assert_eq!(cfg.ssh_auth_method(), "password");
        let ssh = cfg.tunnel_ssh_config();
        assert_eq!(ssh.auth_method, "password");
        assert!(ssh.key_path.is_none());
    }

    #[test]
    fn empty_auth_method_falls_back_to_password() {
        // Connections saved before key/agent auth existed carry no method.
        let cfg: VncConfig = serde_json::from_value(serde_json::json!({
            "host": "h", "useSshTunnel": true, "sshAuthMethod": ""
        }))
        .unwrap();
        assert_eq!(cfg.ssh_auth_method(), "password");
        assert_eq!(cfg.tunnel_ssh_config().auth_method, "password");
    }

    #[test]
    fn tunnel_key_auth_maps_key_path_and_passphrase() {
        let cfg: VncConfig = serde_json::from_value(serde_json::json!({
            "host": "h",
            "useSshTunnel": true,
            "sshHost": "bastion",
            "sshUsername": "admin",
            "sshAuthMethod": "key",
            "sshKeyPath": "~/.ssh/id_ed25519",
            "sshPassword": "secret-passphrase"
        }))
        .unwrap();
        let ssh = cfg.tunnel_ssh_config();
        assert_eq!(ssh.auth_method, "key");
        assert_eq!(ssh.host, "bastion");
        assert_eq!(ssh.username, "admin");
        assert_eq!(ssh.key_path.as_deref(), Some("~/.ssh/id_ed25519"));
        // The password field carries the key passphrase for "key" auth.
        assert_eq!(ssh.password.as_deref(), Some("secret-passphrase"));
    }

    #[test]
    fn tunnel_proxy_rows_reach_the_ssh_config() {
        // #4887: the SSH hop of the tunnel can go through a proxy.
        let cfg = VncConfig::from_settings(serde_json::json!({
            "host": "h",
            "useSshTunnel": true,
            "sshHost": "bastion",
            "sshProxyType": "http",
            "sshProxyHost": "proxy.corp",
            "sshProxyPort": 3128,
            "sshProxyUsername": "alice",
            "sshProxyPassword": "proxy-pw",
        }))
        .unwrap();
        let proxy = cfg.tunnel_ssh_config().proxy.expect("proxy");
        assert_eq!(proxy.proxy_type, crate::config::SshProxyType::Http);
        assert_eq!(proxy.host, "proxy.corp");
        assert_eq!(proxy.port, 3128);
        assert_eq!(proxy.username.as_deref(), Some("alice"));
        assert_eq!(proxy.password.as_deref(), Some("proxy-pw"));
        assert!(!format!("{cfg:?}").contains("proxy-pw"));
        // Without proxy rows the tunnel dials directly.
        assert!(VncConfig::default().tunnel_ssh_config().proxy.is_none());
        // The tunnel's proxy rows never become the direct proxy.
        assert!(cfg.proxy.0.is_none());
        assert!(cfg.direct_proxy().is_none());
    }

    #[test]
    fn direct_proxy_rows_apply_only_without_the_tunnel() {
        // #4897: a direct connection can go through its own proxy rows.
        let settings = serde_json::json!({
            "host": "h",
            "password": "vnc-pw",
            "proxyType": "socks5",
            "proxyHost": "proxy.corp",
            "proxyPort": null,
            "proxyUsername": "carol",
            "proxyPassword": "direct-proxy-pw",
            "sshProxyType": "http",
            "sshProxyHost": "tunnel-proxy",
        });
        let cfg = VncConfig::from_settings(settings.clone()).unwrap();
        let proxy = cfg.direct_proxy().expect("direct proxy");
        assert_eq!(proxy.proxy_type, crate::config::SshProxyType::Socks5);
        assert_eq!(proxy.host, "proxy.corp");
        assert_eq!(proxy.port, 1080, "a null port falls back to the default");
        assert_eq!(proxy.username.as_deref(), Some("carol"));
        assert_eq!(proxy.password.as_deref(), Some("direct-proxy-pw"));
        // The VNC password and the proxy password stay apart.
        assert_eq!(cfg.password, "vnc-pw");
        assert!(!format!("{cfg:?}").contains("direct-proxy-pw"));
        // The direct rows never reach the tunnel's SSH hop.
        assert_eq!(
            cfg.tunnel_ssh_config().proxy.map(|p| p.host),
            Some("tunnel-proxy".to_string())
        );

        // With the tunnel on, the direct proxy is ignored.
        let mut tunnelled = settings;
        tunnelled["useSshTunnel"] = serde_json::json!(true);
        let cfg = VncConfig::from_settings(tunnelled).unwrap();
        assert!(cfg.proxy.0.is_some());
        assert!(cfg.direct_proxy().is_none());

        // No proxy by default, or for `none`.
        assert!(VncConfig::default().direct_proxy().is_none());
        let none = VncConfig::from_settings(serde_json::json!({
            "host": "h", "proxyType": "none", "proxyHost": "p"
        }))
        .unwrap();
        assert!(none.direct_proxy().is_none());
    }

    #[test]
    fn schema_proxy_group_shows_with_or_without_jump_hosts() {
        use crate::connection::schema_defaults::is_field_visible;
        let schema = vnc_settings_schema();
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
        assert_eq!(visible(serde_json::json!({"proxyType": "none"})), 1);
        assert_eq!(visible(serde_json::json!({"proxyType": "socks4"})), 4);
    }

    #[test]
    fn tunnel_agent_auth_needs_no_key_or_password() {
        let cfg: VncConfig = serde_json::from_value(serde_json::json!({
            "host": "h",
            "useSshTunnel": true,
            "sshAuthMethod": "agent"
        }))
        .unwrap();
        let ssh = cfg.tunnel_ssh_config();
        assert_eq!(ssh.auth_method, "agent");
        assert!(ssh.key_path.is_none());
        assert!(ssh.password.is_none());
    }

    #[test]
    fn tunnel_empty_password_and_key_path_map_to_none() {
        // Empty strings must become None so an unencrypted key isn't treated as
        // passphrase-protected and an empty password isn't sent.
        let cfg = VncConfig {
            use_ssh_tunnel: true,
            ssh_auth_method: "key".to_string(),
            ssh_key_path: Some("  ".to_string()),
            ssh_password: String::new(),
            ..VncConfig::default()
        };
        let ssh = cfg.tunnel_ssh_config();
        assert!(ssh.password.is_none());
        assert!(ssh.key_path.is_none());
    }

    #[test]
    fn schema_serializes() {
        // The whole schema must round-trip through serde for the IPC boundary.
        let schema = vnc_settings_schema();
        let json = serde_json::to_string(&schema).unwrap();
        let back: SettingsSchema = serde_json::from_str(&json).unwrap();
        assert_eq!(back.groups.len(), 8);
    }

    /// #9101: the SSH route is the shared Jump host section, not a schema
    /// group, and no field calls a route an "SSH tunnel".
    #[test]
    fn schema_has_no_ssh_tunnel_group() {
        let schema = vnc_settings_schema();
        assert!(schema.groups.iter().all(|g| g.key != "sshTunnel"));
        for field in schema.groups.iter().flat_map(|g| g.fields.iter()) {
            assert!(!field.key.starts_with("ssh"), "{}", field.key);
            assert!(!field.label.contains("SSH tunnel"), "{}", field.label);
        }
    }

    /// #9101: a jump-host chain is the route; the Proxy rows then dial the
    /// first hop instead of the VNC server.
    #[test]
    fn a_jump_host_chain_routes_the_connection() {
        let cfg = VncConfig::from_settings(serde_json::json!({
            "host": "127.0.0.1",
            "proxyJump": [{ "host": "bastion", "username": "u", "authMethod": "agent" }],
            "proxyType": "socks5", "proxyHost": "p", "proxyPort": 1080,
        }))
        .unwrap();
        assert!(cfg.ssh_tunnel_enabled());
        assert!(cfg.direct_proxy().is_none());
        let ssh = cfg.tunnel_ssh_config();
        assert_eq!(ssh.host, "bastion");
        assert_eq!(ssh.proxy.map(|p| p.host).as_deref(), Some("p"));
    }

    /// #9101: a connection saved with the old one-hop tunnel still connects
    /// the same way.
    #[test]
    fn an_old_tunnel_still_connects_the_same_way() {
        let cfg = VncConfig::from_settings(serde_json::json!({
            "host": "127.0.0.1",
            "useSshTunnel": true, "sshHost": "gw", "sshPort": 2222,
            "sshUsername": "admin", "sshPassword": "pw",
            "proxyType": "http", "proxyHost": "stale",
        }))
        .unwrap();
        assert!(cfg.ssh_tunnel_enabled());
        assert!(cfg.direct_proxy().is_none());
        let ssh = cfg.tunnel_ssh_config();
        assert_eq!((ssh.host.as_str(), ssh.port), ("gw", 2222));
        assert_eq!(ssh.auth_method, "password");
        assert_eq!(ssh.password.as_deref(), Some("pw"));
        assert!(ssh.proxy_jump.is_empty());
        assert!(ssh.proxy.is_none());
    }

    /// #4348: VNC's `fileTransfer` opt-in is what makes the side channel offered.
    #[test]
    fn vnc_schema_offers_side_channel_file_transfer() {
        assert!(crate::connection::schema_offers_file_side_channel(
            &vnc_settings_schema()
        ));
    }
}
