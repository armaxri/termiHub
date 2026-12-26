//! The RDP session actor: connect (X.224 → TLS → CredSSP/NLA → capabilities),
//! then decode the graphics pipeline and translate input, streaming everything
//! over the sidecar IPC instead of in-process mpsc channels.
//!
//! Ported near-verbatim from the parked #1682 `crates/core/src/backends/rdp/mod.rs`.
//! The only structural change is the seam the whole sidecar exists to move: the
//! parked actor pushed [`FrameUpdate`]/[`CursorUpdate`] onto tokio channels and
//! pulled [`InputEvent`]s off one; here those become framed
//! [`SidecarMessage`]/[`HostMessage`] reads and writes on stdio (`ipc_out` /
//! `ipc_in`). The IronRDP decode/encode logic is unchanged.
//!
//! IronRDP's `ActiveStage` is `!Sync` and the framed transport is single-owner,
//! so the session stays an actor: one task owns the transport, decoded image and
//! active stage, `select!`-ing between server PDUs and host input events.

use anyhow::{anyhow, bail, Context, Result};
use ironrdp_cliprdr::{Client as CliprdrRole, CliprdrSvcMessages};
use ironrdp_connector::connection_activation::{
    ConnectionActivationSequence, ConnectionActivationState,
};
use ironrdp_connector::{
    AudioPlaybackMode, BitmapConfig, ClientConnector, Config as ConnectorConfig, ConnectionResult,
    Credentials, DesktopSize, Sequence as _, ServerName,
};
use ironrdp_core::{MonotonicInstant, WriteBuf};
use ironrdp_displaycontrol::client::DisplayControlClient;
use ironrdp_displaycontrol::pdu::{DeviceScaleFactor, MonitorLayoutEntry};
use ironrdp_graphics::image_processing::PixelFormat;
use ironrdp_pdu::gcc::{
    ClientClusterData, ConnectionType, KeyboardType, RdpVersion, RedirectionFlags,
    RedirectionVersion,
};
use ironrdp_pdu::input::fast_path::FastPathInputEvent;
use ironrdp_pdu::rdp::capability_sets::{
    client_codecs_capabilities, MajorPlatformType, RailSupportLevel,
};
use ironrdp_pdu::rdp::client_info::{PerformanceFlags, TimezoneInfo};
use ironrdp_pdu::rdp::multitransport::MultitransportResponsePdu;
use ironrdp_pdu::rdp::server_redirection::ServerRedirectionPdu;
use ironrdp_rdpdr::Rdpdr;
use ironrdp_rdpsnd::client::{NoopRdpsndBackend, Rdpsnd, RdpsndClientHandler};
use ironrdp_session::image::DecodedImage;
use ironrdp_session::{
    ActiveStage, ActiveStageBuilder, ActiveStageOutput, GracefulDisconnectReason,
};
use ironrdp_tokio::reqwest::ReqwestNetworkClient;
use ironrdp_tokio::{FramedWrite, TokioFramed};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tracing::{debug, info, warn};

use termihub_core::backends::rdp_sidecar::config::{
    clamp_desktop_scale_percent, RdpConfig, SecurityMode,
};
use termihub_core::backends::rdp_sidecar::protocol::{
    write_message, HostMessage, MessageReader, SidecarFailureKind, SidecarMessage,
};
use termihub_core::connection::{
    CursorShape, CursorUpdate, DirtyRect, FrameUpdate, GraphicalState, InputEvent,
    NegotiatedSecurity, MAX_FRAMEBUFFER_DIMENSION,
};

use crate::audio::RdpAudioBackend;
use crate::channel_limits;
use crate::clipboard::{ClipboardEvent, LocalClipboard, SidecarClipboardBackend};
use crate::cliprdr_channel::SidecarCliprdr;
use crate::drive::DriveRedirectBackend;
use crate::failure;
use crate::input;
use crate::redirect;
use crate::resize_gate::{LayoutRequest, ResizeGate};

/// The RDPDR device id used for the single redirected drive (#1757). Any
/// non-zero id works; IRPs the server sends carry it, and IronRDP routes them to
/// our backend.
const DRIVE_DEVICE_ID: u32 = 1;

/// The framed RDP transport after the TLS upgrade.
type RdpFramed = TokioFramed<ironrdp_tls::TlsStream<TcpStream>>;

/// Client name advertised to the RDP server (shown in some server session logs).
const CLIENT_NAME: &str = "termiHub";

/// Map a security mode to IronRDP's `(enable_tls, enable_credssp)` pair, i.e.
/// the protocols the X.224 Connection Request offers (#7108):
///
/// - **Auto** offers TLS and CredSSP, and the server picks.
/// - **NLA** offers CredSSP only, so a server without NLA refuses the
///   connection instead of silently downgrading to TLS, where the password is
///   typed on the remote login screen.
/// - **TLS** offers TLS only.
///
/// Standard RDP Security (RC4) is never offered: IronRDP only implements its
/// unencrypted variant, meant for local named pipes. A server that only speaks
/// it refuses with `SSL_NOT_ALLOWED_BY_SERVER`, reported as
/// `SecurityUnsupported`.
fn security_flags(mode: SecurityMode) -> (bool, bool) {
    match mode {
        SecurityMode::Auto => (true, true),
        SecurityMode::Nla => (false, true),
        SecurityMode::Tls => (true, false),
    }
}

/// Build IronRDP's connector [`Config`](ConnectorConfig) from our settings.
pub(crate) fn build_connector_config(cfg: &RdpConfig) -> Result<ConnectorConfig> {
    let (enable_tls, enable_credssp) = security_flags(cfg.security());

    // 16/24/32 — exactly the depths IronRDP negotiates and decodes; the config
    // already maps anything else (legacy "8", unknown) to 32.
    let color_depth = cfg.color_depth_bpp();
    // The fixed size or the dynamic default; see `desktop_size`.
    let (width, height) = cfg.desktop_size();
    let desktop_scale = cfg.desktop_scale_factor();
    // A multi-monitor session advertises its layout in the Connect Initial's
    // GCC client monitor blocks (#3696, #5141); `desktop_size` above is then
    // the layout's bounding box, as the connector requires.
    let (monitor_layout, monitor_extended_layout) =
        crate::monitors::connector_layout(cfg.multi_monitor_layout().as_ref());
    let codecs = client_codecs_capabilities(&[])
        .map_err(|help| anyhow!("RDP codec setup failed: {help}"))?;

    Ok(ConnectorConfig {
        credentials: Credentials::UsernamePassword {
            username: cfg.username.clone(),
            password: cfg.password.clone(),
        },
        domain: (!cfg.domain.is_empty()).then(|| cfg.domain.clone()),
        enable_tls,
        enable_credssp,
        // IronRDP supports only the unencrypted variant of Standard RDP
        // Security, meant for local named pipes; never over TCP.
        enable_standard_rdp_security: false,
        keyboard_type: KeyboardType::IBM_ENHANCED,
        keyboard_subtype: 0,
        // The host's layout, so a server that follows the client layout types
        // what the keyboard shows (#6929); 0 = unknown.
        keyboard_layout: crate::keyboard_layout::host_keyboard_layout(),
        keyboard_functional_keys_count: 12,
        // What IronRDP's connector hardcoded before it became configurable
        // (ironrdp-connector 0.11, #5117).
        connection_type: ConnectionType::Lan,
        ime_file_name: String::new(),
        dig_product_id: String::new(),
        desktop_size: DesktopSize { width, height },
        monitor_layout,
        monitor_extended_layout,
        // The client display's scale when the tab drives the size (#6928), so a
        // Retina tab gets a sharp desktop whose UI is not tiny; 0 = no scaling.
        desktop_scale_factor: desktop_scale.unwrap_or(0),
        // The wire values the connector sent before these were configurable
        // (#5117): zero physical size and orientation from the desktop size.
        desktop_physical_size: None,
        desktop_orientation: None,
        // Windows accepts only 100, 140 and 180 % here: the plateau the
        // desktop scale reaches, as the Display Control layout sends it.
        device_scale_factor: desktop_scale
            .map(|scale| DeviceScaleFactor::from_desktop_scale_factor(scale).value()),
        // The sidecar sends absolute pointer positions only.
        relative_mouse_input: false,
        bitmap: Some(BitmapConfig {
            color_depth,
            lossy_compression: true,
            codecs,
            // No MS-RDPEGDI drawing orders: the session renders bitmaps and
            // surface commands only, so none are advertised (ironrdp-connector 0.13).
            drawing_orders: false,
        }),
        client_build: 0,
        client_name: CLIENT_NAME.to_string(),
        client_dir: String::new(),
        platform: MajorPlatformType::UNSPECIFIED,
        hardware_id: None,
        license_cache: None,
        enable_server_pointer: true,
        // Ask the server to log on with the supplied credentials (Client Info
        // INFO_AUTOLOGON), as mstsc does whenever a password is given. Without
        // it a TLS-only server — no NLA/CredSSP, e.g. xrdp — ignores the
        // password and shows its interactive login screen (#3609).
        autologon: !cfg.password.is_empty(),
        // When off, IronRDP sets the NO_AUDIO_PLAYBACK client-info flag telling
        // the server to suppress audio; enabling it (opt-in per connection, #1764)
        // lets the server stream to our rdpsnd handler.
        // `audio_playback_mode` below is what the connector reads; this
        // deprecated field is ignored while it is set (ironrdp-connector 0.13).
        #[expect(deprecated, reason = "the field must still be initialized")]
        enable_audio_playback: cfg.audio_enabled(),
        audio_playback_mode: Some(if cfg.audio_enabled() {
            AudioPlaybackMode::Client
        } else {
            AudioPlaybackMode::Disabled
        }),
        // What the connector announced before this became configurable
        // (ironrdp-connector 0.13); relative mouse input would raise it.
        rdp_version: RdpVersion::V5_PLUS,
        request_data: None,
        pointer_software_rendering: false,
        multitransport_flags: None,
        compression_type: None,
        performance_flags: PerformanceFlags::default(),
        timezone_info: TimezoneInfo::default(),
        alternate_shell: String::new(),
        work_dir: String::new(),
        // A full desktop session: no RemoteApp (RAIL) windows.
        remote_application_mode: false,
        rail_support_level: RailSupportLevel::empty(),
        // Audio output only; the sidecar has no microphone redirection.
        enable_audio_capture: false,
        // No EGFX processor is registered, so the Graphics Pipeline must not be
        // advertised (a server would route graphics to an unhandled channel).
        support_dyn_vc_gfx_protocol: false,
    })
}

/// One connect's target (#5137): the configured server, or a server a
/// followed Server Redirection named.
#[derive(Debug, Clone)]
pub(crate) struct Hop {
    /// The address this connect dials.
    address: String,
    /// The port; a redirection names none, so every hop keeps the configured one.
    port: u16,
    /// The server's identity: its addresses (for the loop guard) and the name
    /// TLS SNI and CredSSP use.
    endpoint: redirect::Endpoint,
    /// The name the host keys this server's certificate trust on; `None` for
    /// the connection's own host.
    trust_host: Option<String>,
    /// How the session reached this server, when it is a redirect target
    /// (#8475); `None` for the connection's own host, like `trust_host`.
    via: Option<redirect::Via>,
    /// The redirections followed to reach this connect; 0 for the origin.
    hops: u32,
    /// The redirection being followed: routing token, session, credentials.
    redirect: Option<redirect::Redirect>,
    /// The certificate fingerprint the redirect preflight already accepted.
    trusted_fingerprint: Option<String>,
    /// Whether the sidecar can follow a redirection from here: not through an
    /// SSH tunnel, proxy or agent forward, which reach the original server
    /// only (`tls_server_name` is set for exactly those).
    can_follow: bool,
}

impl Hop {
    /// The first connect, to the configured server.
    pub(crate) fn origin(cfg: &RdpConfig) -> Self {
        Self {
            address: cfg.host.clone(),
            port: cfg.effective_port(),
            endpoint: redirect::Endpoint {
                addresses: vec![cfg.host.clone()],
                server_name: cfg.server_name().to_string(),
            },
            trust_host: None,
            via: None,
            hops: 0,
            redirect: None,
            trusted_fingerprint: None,
            can_follow: cfg.tls_server_name.is_none(),
        }
    }

    /// The connect that follows `redirect` to the admitted address.
    fn redirected(&self, redirect: redirect::Redirect, admitted: redirect::Admitted) -> Self {
        let (trust_host, via) = if redirect.back_to_issuer {
            (self.trust_host.clone(), self.via.clone())
        } else {
            (
                Some(redirect.endpoint.server_name.clone()),
                Some(self.next_via()),
            )
        };
        Self {
            address: admitted.address,
            port: self.port,
            endpoint: redirect.endpoint.clone(),
            trust_host,
            via,
            hops: self.hops + 1,
            redirect: Some(redirect),
            trusted_fingerprint: admitted.trusted_fingerprint,
            can_follow: self.can_follow,
        }
    }

    fn target(&self) -> String {
        format!("{}:{}", self.address, self.port)
    }

    /// How a redirection received on this connect reaches its target: sent
    /// on by this server, as the session's next redirection (#8475).
    fn next_via(&self) -> redirect::Via {
        redirect::Via {
            from: self.endpoint.server_name.clone(),
            hop: self.hops + 1,
        }
    }
}

/// How one connect ended.
// Built once per connect and moved straight out; boxing the active result
// would only add an allocation.
#[allow(clippy::large_enum_variant)]
pub(crate) enum Connected {
    /// The session is active: the negotiated result, the framed transport for
    /// the driver, the connector [`Config`](ConnectorConfig) (needed verbatim
    /// to drive the Deactivation-Reactivation Sequence on dynamic resize,
    /// #1755) and the receiver of the CLIPRDR backend's events (#1756).
    Active(
        ConnectionResult,
        RdpFramed,
        ConnectorConfig,
        std::sync::mpsc::Receiver<ClipboardEvent>,
    ),
    /// The server redirected the connection (#5137).
    Redirected(Box<ServerRedirectionPdu>),
}

/// The connector [`Config`](ConnectorConfig) for `hop`: the configured one,
/// with a followed redirection's username and domain in place of the saved
/// ones when it names them (#5137). The saved password authenticates; a
/// redirection's password cookie rides the Client Info PDU, so it asks for
/// autologon.
pub(crate) fn hop_connector_config(cfg: &RdpConfig, hop: &Hop) -> Result<ConnectorConfig> {
    let mut config = build_connector_config(cfg)?;
    if let Some(redirect) = &hop.redirect {
        if let Some(username) = &redirect.username {
            config.credentials = Credentials::UsernamePassword {
                username: username.clone(),
                password: cfg.password.clone(),
            };
        }
        if let Some(domain) = &redirect.domain {
            config.domain = Some(domain.clone());
        }
        if redirect.password_cookie.is_some() {
            config.autologon = true;
        }
    }
    Ok(config)
}

/// The Client Cluster Data `hop` advertises (MS-RDPBCGR 2.2.1.3.5): redirection
/// support whenever the sidecar can follow one, plus the session a followed
/// redirection reconnects to. `None` through a forward, which cannot follow.
pub(crate) fn hop_cluster_data(hop: &Hop) -> Option<ClientClusterData> {
    if !hop.can_follow {
        return None;
    }
    let (flags, redirected_session_id) = match &hop.redirect {
        Some(redirect) => (
            RedirectionFlags::REDIRECTION_SUPPORTED
                | RedirectionFlags::REDIRECTED_SESSION_FIELD_VALID,
            redirect.session_id,
        ),
        None => (RedirectionFlags::REDIRECTION_SUPPORTED, 0),
    };
    Some(ClientClusterData {
        flags,
        redirection_version: RedirectionVersion::V5,
        redirected_session_id,
    })
}

/// Run the IronRDP connect sequence to `hop` up to an active session (or a
/// redirection): TCP → X.224 → TLS → trust gate → CredSSP/NLA → capability
/// exchange.
pub(crate) async fn connect_session<R, W>(
    cfg: &RdpConfig,
    hop: &Hop,
    host_in: &mut MessageReader<R>,
    ipc_out: &mut W,
) -> Result<Connected>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    // The name TLS SNI and the CredSSP service principal use: the real server
    // even when the address is the loopback end of an SSH tunnel (#4865).
    let server_name = hop.endpoint.server_name.clone();
    // Bound the TCP connect and the X.224 / TLS negotiation by the connect
    // timeout (#4320, #4401): a firewalled host otherwise waits out the OS TCP
    // timeout, and a peer that accepts TCP but never speaks RDP hangs the
    // negotiation forever. The interactive certificate decision is excluded
    // (a human is reading the fingerprint; it has its own bound), and the
    // CredSSP exchange after it gets a fresh deadline.
    let timeout = cfg.connect_timeout();
    let target = hop.target();
    let deadline = tokio::time::Instant::now() + timeout;

    let tcp = within(
        deadline,
        timeout,
        &target,
        dial_tcp(hop.address.as_str(), hop.port),
    )
    .await?
    .with_context(|| format!("RDP TCP connect to {target} failed"))?;
    let client_addr = tcp.local_addr().context("RDP local address failed")?;

    let connector_config = hop_connector_config(cfg, hop)?;
    if let Some(layout) = &connector_config.monitor_layout {
        // The connector sends it only to a server that supports extended
        // client data blocks (#5141).
        debug!(
            monitors = layout.monitors.len(),
            "advertising the client monitor layout (TS_UD_CS_MONITOR)"
        );
    }
    // Register the CLIPRDR static channel (MS-RDPECLIP) so the session can bridge
    // text clipboard both ways (#1756) and, when opted in, download files the
    // remote copies into the shared folder (#1765). The backend translates server
    // callbacks into `ClipboardEvent`s the driver drains once it owns the active
    // stage again; the receiver rides back out with the connection result.
    let (mut clipboard_backend, clipboard_rx) =
        SidecarClipboardBackend::new(cfg.clipboard_download_dir(), cfg.view_only);
    // Opt in to serving files copied to the host OS clipboard, decoupled from the
    // shared folder (#1808): with this on, locally-copied files are advertised and
    // served from their real host paths even without drive redirection.
    clipboard_backend.set_serve_host_clipboard(cfg.host_clipboard_files_enabled());
    // When the host advertised delayed-render support (#1793), surface a remote
    // file copy to the host OS clipboard and fetch bytes on demand instead of
    // eagerly downloading into the shared folder.
    clipboard_backend.set_delayed_render(cfg.clipboard_delayed_render_enabled());
    // Register the Display Control Virtual Channel (MS-RDPEDISP) so the session
    // can request dynamic resolution changes (#1755). It rides the drdynvc
    // static channel; the capabilities callback needs to send nothing, the
    // channel just has to be ready before we encode a resize.
    // Every static channel's reassembly is capped (#7512): the set-wide limit
    // covers CLIPRDR, RDPSND and RDPDR, and the DRDYNVC carrier sets a tighter
    // one of its own. See `channel_limits` for how the values were chosen.
    let mut connector = ClientConnector::new(connector_config.clone(), client_addr);
    channel_limits::bound_static_channels(&mut connector.static_channels);
    let mut connector = connector
        .with_static_channel(SidecarCliprdr::new(Box::new(clipboard_backend)))
        .with_static_channel(
            channel_limits::drdynvc_client()
                .with_dynamic_channel(DisplayControlClient::new(|_caps| Ok(Vec::new()))),
        );

    // The `rdpsnd` (MS-RDPEAUDIO) channel carries audio output (#1764) and is
    // *also* required to be co-advertised whenever `rdpdr` drive redirection is
    // on (MS-RDPEFS talks back to `rdpdr` over it, #1757). So register it when
    // either feature is opted in: a real audio-playing handler when audio is on,
    // otherwise the no-op handler that just satisfies the RDPDR requirement.
    let drive_root = cfg.shared_drive_root();
    if cfg.audio_enabled() || drive_root.is_some() {
        let rdpsnd_handler: Box<dyn RdpsndClientHandler> = if cfg.audio_enabled() {
            debug!("registering rdpsnd audio output redirection");
            Box::new(RdpAudioBackend::new())
        } else {
            Box::new(NoopRdpsndBackend)
        };
        connector = connector.with_static_channel(Rdpsnd::new(rdpsnd_handler));
    }

    // Drive redirection (MS-RDPEFS) is opt-in per connection and serves exactly
    // the one folder the user selected (#1757). When redirection is off, the
    // channel is not registered and nothing on the local filesystem is exposed.
    if let Some(root) = drive_root {
        debug!(root = %root.display(), "registering rdpdr drive redirection");
        let backend = DriveRedirectBackend::new(root);
        connector = connector.with_static_channel(
            Rdpdr::new(Box::new(backend), CLIENT_NAME.to_string())
                .with_drives(Some(vec![(DRIVE_DEVICE_ID, cfg.drive_label())])),
        );
    }

    // A followed redirection (#5137): the broker's routing token goes in the
    // X.224 request, the session in the cluster data and the password cookie
    // in the Client Info PDU. This hop's certificate is gated below before
    // the Client Info or CredSSP goes out; a new server was gated by the
    // preflight before this connect started ([`redirect::admit`]).
    if let Some(cluster) = hop_cluster_data(hop) {
        connector = connector.with_cluster_data(cluster);
    }
    if let Some(redirect) = &hop.redirect {
        if let Some(token) = &redirect.routing_token {
            connector = connector.with_load_balance_info(token.clone());
        }
        if let Some(cookie) = &redirect.password_cookie {
            connector = connector.with_redirection_password_cookie(cookie.clone());
        }
    }

    // 1) X.224 negotiation up to the security-upgrade point.
    let mut framed = TokioFramed::new(tcp);
    let should_upgrade = within(
        deadline,
        timeout,
        &target,
        ironrdp_tokio::connect_begin(&mut framed, &mut connector),
    )
    .await?
    .context("RDP X.224 negotiation failed")?;

    // 2) TLS upgrade. IronRDP's TLS layer accepts the server certificate at the
    //    handshake so CredSSP can bind trust to the server public key; we then
    //    gate on that key ourselves (#1758) rather than accepting blindly.
    let (initial_stream, leftover) = framed.into_inner();
    let (tls_stream, server_cert) = within(
        deadline,
        timeout,
        &target,
        ironrdp_tls::upgrade(initial_stream, server_name.as_str()),
    )
    .await?
    .map_err(failure::TlsUpgradeFailed)?;
    let identity = server_identity(&server_cert)?;
    let server_public_key = ironrdp_tls::extract_tls_server_public_key(&server_cert)
        .ok_or_else(|| anyhow!("could not extract RDP server public key"))?
        .to_vec();

    if redirect::already_trusted(hop.trusted_fingerprint.as_deref(), &identity.fingerprint) {
        debug!(
            fingerprint = %identity.fingerprint,
            "the redirect target presented the certificate its preflight accepted"
        );
    } else {
        let target = TrustTarget {
            host: hop.trust_host.as_deref(),
            via: hop.via.as_ref(),
        };
        trust_gate(cfg, target, &identity, host_in, ipc_out).await?;
    }

    let upgraded = ironrdp_tokio::mark_as_upgraded(should_upgrade, &mut connector);
    let mut framed = TokioFramed::new_with_leftover(tls_stream, leftover);

    // Which protocol the server selected (#9119): in Auto mode a server may
    // pick plain TLS, which skips CredSSP, so the credentials are not checked
    // before the session starts. The host's Test reads this to say so.
    let security = negotiated_security(&connector);
    debug!(?security, "rdp security negotiated");
    write_message(ipc_out, &SidecarMessage::Security(security))
        .await
        .context("failed to write the negotiated security")?;

    // The host is reached and trusted: the logon starts (#6062).
    write_message(
        ipc_out,
        &SidecarMessage::State(GraphicalState::Authenticating),
    )
    .await
    .context("failed to write state")?;

    // 3) CredSSP/NLA + channel join + capability exchange.
    let mut network_client = ReqwestNetworkClient::new();
    let finalized = within(
        tokio::time::Instant::now() + timeout,
        timeout,
        &target,
        crate::nla::connect_finalize(
            upgraded,
            connector,
            &mut framed,
            &mut network_client,
            ServerName::new(server_name),
            server_public_key,
        ),
    )
    .await?
    .context("RDP CredSSP / capability exchange failed")?;

    Ok(match finalized {
        crate::nla::Finalized::Connected(result) => {
            Connected::Active(result, framed, connector_config, clipboard_rx)
        }
        crate::nla::Finalized::Redirected(pdu) => Connected::Redirected(pdu),
    })
}

/// The [`NegotiatedSecurity`] of a connect past its security upgrade (#9119):
/// CredSSP when the server selected it in the X.224 negotiation, else TLS —
/// the connector then goes straight to the session's logon.
pub(crate) fn negotiated_security(connector: &ClientConnector) -> NegotiatedSecurity {
    if connector.should_perform_credssp() {
        NegotiatedSecurity::CredSsp
    } else {
        NegotiatedSecurity::Tls
    }
}

/// The certificate identity of a TLS server certificate: the public-key
/// fingerprint the trust decision keys on, plus best-effort subject and
/// issuer context for the prompt (#1783).
fn server_identity(cert: &x509_cert::Certificate) -> Result<redirect::ServerIdentity> {
    let public_key = ironrdp_tls::extract_tls_server_public_key(cert)
        .ok_or_else(|| anyhow!("could not extract RDP server public key"))?;
    let (subject, issuer) = crate::cert::subject_and_issuer(cert);
    Ok(redirect::ServerIdentity {
        fingerprint: crate::cert::public_key_fingerprint(public_key),
        subject,
        issuer,
    })
}

/// The trust gate (#1758/#1767): accept (only when the user set
/// `ignoreCertErrors`) or ask the host for an interactive accept/reject
/// decision — never a silent blind accept and never a bare hard-fail. The host
/// owns the persisted per-host trust store, so it auto-answers a known-good
/// fingerprint and only bothers the user for an unknown or changed
/// (possible-MITM) one. A redirect target (#5137) is named in `target`, so the
/// host keys trust on that server instead of the configured one, and the
/// prompt says which server sent the session there (#8475).
async fn trust_gate<R, W>(
    cfg: &RdpConfig,
    target: TrustTarget<'_>,
    identity: &redirect::ServerIdentity,
    host_in: &mut MessageReader<R>,
    ipc_out: &mut W,
) -> Result<()>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let fingerprint = &identity.fingerprint;
    match crate::cert::evaluate(cfg.ignore_cert_errors) {
        crate::cert::CertVerdict::Accept => {
            warn!(
                %fingerprint,
                "accepting RDP server certificate without verification (ignoreCertErrors is enabled)"
            );
            Ok(())
        }
        crate::cert::CertVerdict::Prompt => {
            prompt_cert_decision(
                host_in,
                ipc_out,
                CertPromptRequest {
                    fingerprint,
                    subject: identity.subject.clone(),
                    issuer: identity.issuer.clone(),
                    host: target.host.map(str::to_string),
                    via: target.via.cloned(),
                },
            )
            .await
        }
    }
}

/// A clipboard event failure ends the session (the CLIPRDR state can no longer
/// be trusted). Log it — the desktop forwards the line into its log (#4320) —
/// and send the typed [`SidecarMessage::Failure`] first so the desktop records
/// *why* the session ended instead of an unexplained disconnect.
async fn report_clipboard_failure<W>(ipc_out: &mut W, error: &anyhow::Error)
where
    W: AsyncWrite + Unpin,
{
    let message = format!("clipboard event failed; ending the session: {error:#}");
    warn!("{message}");
    let _ = write_message(
        ipc_out,
        &SidecarMessage::Failure {
            kind: SidecarFailureKind::Connect,
            message,
        },
    )
    .await;
}

/// Resolve `address` and open a TCP connection to the first address that
/// accepts, like [`TcpStream::connect`], but with a typed
/// [`failure::TcpDialFailed`] on failure (#5380): a resolver error is a DNS
/// failure, and a connect error keeps its refused / unreachable / timeout
/// category, so the desktop shows the same heading a terminal tab does.
///
/// The connected socket gets core's shared TCP keepalive (#7302). RDP's
/// active loop has no idle timer, so without it a server that vanished
/// (sleep/wake, VPN drop, NAT timeout) left a frozen desktop that stayed
/// "Active"; now the kernel fails the read within the policy's bound and the
/// session ends as an ordinary transport drop that the desktop reconnects.
async fn dial_tcp(
    address: &str,
    port: u16,
) -> std::result::Result<TcpStream, failure::TcpDialFailed> {
    let addrs: Vec<std::net::SocketAddr> = tokio::net::lookup_host((address, port))
        .await
        .map_err(failure::TcpDialFailed::dns)?
        .collect();
    if addrs.is_empty() {
        return Err(failure::TcpDialFailed::dns(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            format!("host '{address}' resolved to no addresses"),
        )));
    }
    let tcp = TcpStream::connect(addrs.as_slice())
        .await
        .map_err(failure::TcpDialFailed::connect)?;
    termihub_core::net::enable_tcp_keepalive(&tcp);
    Ok(tcp)
}

/// Run one connect step against `deadline`, failing with the typed
/// [`failure::ConnectTimedOut`] (#4320, #4401) when it elapses.
async fn within<F: std::future::Future>(
    deadline: tokio::time::Instant,
    timeout: std::time::Duration,
    target: &str,
    step: F,
) -> Result<F::Output> {
    tokio::time::timeout_at(deadline, step).await.map_err(|_| {
        anyhow::Error::new(failure::ConnectTimedOut {
            target: target.to_string(),
            secs: timeout.as_secs(),
        })
    })
}

/// How long the sidecar blocks the connect waiting for the host's interactive
/// certificate decision (#1767) before giving up. Generous: a human may be
/// eyeballing the fingerprint. If the host never answers (e.g. a peer that does
/// not speak the cert-prompt protocol), the connection aborts rather than hangs.
const CERT_DECISION_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(180);

/// Whose certificate the trust gate checks: `host` names a redirect target
/// (#5137) and `via` how the session got there (#8475); both `None` for the
/// connection's own host.
#[derive(Clone, Copy)]
struct TrustTarget<'a> {
    host: Option<&'a str>,
    via: Option<&'a redirect::Via>,
}

/// What a certificate prompt shows the host.
struct CertPromptRequest<'a> {
    fingerprint: &'a str,
    subject: Option<String>,
    issuer: Option<String>,
    /// The redirect target the certificate belongs to (#5137); `None` for the
    /// connection's own host.
    host: Option<String>,
    /// The server that redirected the session to `host`, and which
    /// redirection that was (#8475); `None` for the connection's own host.
    via: Option<redirect::Via>,
}

/// Surface an untrusted server certificate to the host and block on its verdict
/// (#1767). Sends [`SidecarMessage::CertPrompt`] and waits for a
/// [`HostMessage::CertDecision`]; `Ok(())` means proceed, `Err` aborts the
/// connect (user rejected, timed out, or the peer closed the pipe).
async fn prompt_cert_decision<R, W>(
    host_in: &mut MessageReader<R>,
    ipc_out: &mut W,
    request: CertPromptRequest<'_>,
) -> Result<()>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let CertPromptRequest {
        fingerprint,
        subject,
        issuer,
        host,
        via,
    } = request;
    warn!(%fingerprint, ?host, "RDP server certificate is untrusted; asking the host for a decision");
    write_message(
        ipc_out,
        &SidecarMessage::CertPrompt {
            fingerprint: fingerprint.to_string(),
            // Best-effort human-readable context (#1783); the public-key
            // fingerprint above is the identity the trust decision keys on.
            subject,
            issuer,
            host,
            // Context only (#8475): the verdict still keys on `host` and
            // the fingerprint, and nothing is sent to the target before it.
            redirected_from: via.as_ref().map(|via| via.from.clone()),
            redirect_hop: via.map(|via| via.hop),
        },
    )
    .await
    .context("failed to send certificate prompt to host")?;

    // Wait for the decision, tolerating input/resize/clipboard messages that the
    // host may have already queued (its canvas is live): they are meaningless
    // before the session establishes, so drop them and keep waiting. Only a
    // decision, a disconnect, or the timeout ends the wait.
    let deadline = tokio::time::Instant::now() + CERT_DECISION_TIMEOUT;
    loop {
        let msg = tokio::time::timeout_at(deadline, host_in.next::<HostMessage>())
            .await
            .map_err(|_| {
                anyhow::Error::new(failure::CertDecisionTimedOut {
                    secs: CERT_DECISION_TIMEOUT.as_secs(),
                })
            })?
            .context("failed to read the certificate trust decision")?;
        match msg {
            HostMessage::CertDecision { accept: true, .. } => {
                warn!(%fingerprint, "host accepted the untrusted RDP server certificate");
                return Ok(());
            }
            HostMessage::CertDecision { accept: false, .. } => {
                // Typed, so the desktop says "You rejected the certificate"
                // with a Review action, not "Connection failed" (#6590).
                return Err(anyhow::Error::new(failure::CertificateRejected {
                    fingerprint: fingerprint.to_string(),
                }));
            }
            HostMessage::Disconnect => {
                anyhow::bail!("disconnected before the certificate trust decision")
            }
            // Pre-session input/resize/clipboard: no session yet, so discard.
            HostMessage::Connect(_)
            | HostMessage::Input(_)
            | HostMessage::Resize { .. }
            | HostMessage::ResizeScaled { .. }
            | HostMessage::SetClipboard(_)
            | HostMessage::SetClipboardImage(_)
            | HostMessage::SetMonitorLayout(_)
            | HostMessage::FetchClipboardFile { .. } => {
                debug!("ignoring a host message received while awaiting the cert decision");
            }
        }
    }
}

/// Crop the tightly-packed RGBA pixels of an inclusive rectangle out of the
/// decoded framebuffer, clamped to the image bounds. Returns `None` for an empty
/// or out-of-bounds rect.
fn crop_rect(
    image: &DecodedImage,
    left: u16,
    top: u16,
    right: u16,
    bottom: u16,
) -> Option<DirtyRect> {
    let (img_w, img_h) = (image.width(), image.height());
    if left > right || top > bottom || left >= img_w || top >= img_h {
        return None;
    }
    let right = right.min(img_w - 1);
    let bottom = bottom.min(img_h - 1);
    let (x, y) = (left as usize, top as usize);
    let w = (right - left + 1) as usize;
    let h = (bottom - top + 1) as usize;
    let stride = image.stride();
    let data = image.data();
    let mut rgba = Vec::with_capacity(w * h * 4);
    for row in 0..h {
        let off = (y + row) * stride + x * 4;
        rgba.extend_from_slice(&data[off..off + w * 4]);
    }
    Some(DirtyRect {
        x: left as u32,
        y: top as u32,
        width: w as u32,
        height: h as u32,
        data: rgba,
        jpeg: None,
    })
}

/// Outcome of processing a batch of [`ActiveStageOutput`]s.
enum Flow {
    Continue,
    Stop,
    /// The server ended the session gracefully, with this reason (#3390: an
    /// auth `ERRINFO` reason is reported as an authentication failure).
    Terminate(GracefulDisconnectReason),
    /// The server sent a Deactivate All PDU (typically after a Display Control
    /// resize): the driver must run the Deactivation-Reactivation Sequence.
    Reactivate,
    /// The server sent a Server Redirection PDU mid-session (#5117): it wants
    /// the client on another server, which the caller follows (#5137).
    Redirected(Box<ServerRedirectionPdu>),
}

/// Handle the outputs of one `process` / `process_fastpath_input` call: write
/// response frames back on the RDP transport, and emit decoded frames / cursor
/// updates over the sidecar IPC. `cursor` tracks the last pointer position so a
/// cursor-shape update can be positioned.
async fn handle_outputs<T, W>(
    outputs: Vec<ActiveStageOutput>,
    stage: &ActiveStage,
    image: &DecodedImage,
    transport: &mut T,
    ipc_out: &mut W,
    cursor: &mut (u32, u32),
) -> Flow
where
    T: FramedWrite,
    W: AsyncWrite + Unpin,
{
    for output in outputs {
        match output {
            ActiveStageOutput::ResponseFrame(bytes) => {
                if transport.write_all(&bytes).await.is_err() {
                    return Flow::Stop;
                }
            }
            ActiveStageOutput::GraphicsUpdate(rect) => {
                if let Some(dirty) = crop_rect(image, rect.left, rect.top, rect.right, rect.bottom)
                {
                    let update = FrameUpdate {
                        width: image.width() as u32,
                        height: image.height() as u32,
                        rects: vec![dirty],
                    };
                    if write_message(ipc_out, &SidecarMessage::Frame(update))
                        .await
                        .is_err()
                    {
                        return Flow::Stop;
                    }
                }
            }
            ActiveStageOutput::PointerPosition { x, y } => {
                *cursor = (x as u32, y as u32);
                if emit_cursor(ipc_out, *cursor, true, None).await.is_err() {
                    return Flow::Stop;
                }
            }
            ActiveStageOutput::PointerHidden => {
                if emit_cursor(ipc_out, *cursor, false, None).await.is_err() {
                    return Flow::Stop;
                }
            }
            ActiveStageOutput::PointerDefault => {
                if emit_cursor(ipc_out, *cursor, true, None).await.is_err() {
                    return Flow::Stop;
                }
            }
            ActiveStageOutput::PointerBitmap(pointer) => {
                let (w, h) = (pointer.width as u32, pointer.height as u32);
                let shape = (w != 0
                    && h != 0
                    && pointer.bitmap_data.len() == (w as usize) * (h as usize) * 4)
                    .then(|| CursorShape {
                        width: w,
                        height: h,
                        hotspot_x: pointer.hotspot_x as u32,
                        hotspot_y: pointer.hotspot_y as u32,
                        data: pointer.bitmap_data.clone(),
                    });
                let visible = shape.is_some();
                if emit_cursor(ipc_out, *cursor, visible, shape).await.is_err() {
                    return Flow::Stop;
                }
            }
            ActiveStageOutput::Terminate(reason) => {
                debug!(%reason, "rdp session terminated by server");
                return Flow::Terminate(reason);
            }
            ActiveStageOutput::DeactivateAll => {
                // The server tears the capability set down and rebuilds it — the
                // mechanism by which a Display Control resize takes effect. The
                // driver owns both transport halves, so it runs the sequence.
                debug!("rdp server sent deactivate-all; reactivating");
                return Flow::Reactivate;
            }
            ActiveStageOutput::ServerRedirection(redirection) => {
                // A connection broker moving the session to another server. The
                // PDU's `Debug` withholds its password cookie; log the target only.
                warn!(
                    session_id = redirection.session_id,
                    target = %redirect::target_name(&redirection),
                    "rdp server redirected the session"
                );
                return Flow::Redirected(redirection);
            }
            ActiveStageOutput::MultitransportRequest(request) => {
                // The sidecar advertises no multitransport (UDP) support
                // (`multitransport_flags: None`), so a server should not ask; if
                // one does, decline with E_ABORT so it keeps the session on TCP,
                // as IronRDP's connector does during the connection sequence.
                debug!(
                    request_id = request.request_id,
                    requested_protocol = ?request.requested_protocol,
                    "declining an rdp multitransport request"
                );
                let declined = ironrdp_connector::MultitransportResult::Failure(
                    MultitransportResponsePdu::E_ABORT,
                );
                if let Some(response) = declined.response_pdu(request.request_id, false) {
                    match stage.encode_multitransport_response(&response) {
                        Ok(frame) => {
                            if transport.write_all(&frame).await.is_err() {
                                return Flow::Stop;
                            }
                        }
                        Err(e) => warn!(error = %e, "failed to encode the multitransport decline"),
                    }
                }
            }
            // Informational: nothing for the sidecar to do. Logged at debug
            // without their contents where those can be sensitive.
            ActiveStageOutput::SaveSessionInfo { logon_complete } => {
                debug!(logon_complete, "rdp save session info");
            }
            ActiveStageOutput::SessionId(session_id) => {
                debug!(session_id, "rdp remote session id");
            }
            ActiveStageOutput::LogonErrors(errors) => {
                // A logon error or warning notification (MS-RDPBCGR
                // 2.2.10.1.1.4.1.1). A logon the server refuses also ends the
                // session with a Set Error Info, which is what `failure` types.
                info!(?errors, "rdp server reported a logon notification");
            }
            ActiveStageOutput::AutoReconnectCookie(_) => {
                // The sidecar reconnects with a fresh logon, never with the
                // cookie, so it is dropped unread (it is a reconnect credential).
                debug!("rdp auto-reconnect cookie received (unused)");
            }
            ActiveStageOutput::AutoReconnectFailed => {
                // Only answers a reconnect attempt with a cookie, which the
                // sidecar never makes.
                warn!("rdp server reported an auto-reconnect failure the sidecar did not request");
            }
            ActiveStageOutput::AutoDetect(request) => {
                debug!(?request, "rdp network characteristics reported");
            }
            ActiveStageOutput::MonitorLayout(monitors) => {
                // The server's view of the monitor layout; the sidecar drives the
                // layout itself and the frame stream carries the desktop size.
                debug!(
                    monitors = monitors.len(),
                    "rdp server reported its monitor layout"
                );
            }
            // Server notifications that ironrdp-session 0.14 surfaces instead of
            // ending the session or dropping them (#5139). The sidecar does not
            // mirror the remote lock keys, IME state or beeps on the host, so
            // they are only logged.
            ActiveStageOutput::KeyboardIndicators(indicators) => {
                debug!(?indicators, "rdp server set the keyboard indicators");
            }
            ActiveStageOutput::KeyboardImeStatus(status) => {
                debug!(?status, "rdp server set the keyboard IME status");
            }
            ActiveStageOutput::PlaySound(sound) => {
                debug!(?sound, "rdp server asked for a beep (not played)");
            }
            ActiveStageOutput::ServerStatus(status) => {
                info!(?status, "rdp broker reported session status");
            }
            // RemoteApp (RAIL) output: the sidecar runs full desktop sessions,
            // negotiates no Window List support and registers no EGFX channel,
            // so neither is produced. Dropped with a warning if a server sends
            // them anyway.
            ActiveStageOutput::WindowingOrders(orders) => {
                warn!(
                    orders = orders.len(),
                    "rdp windowing orders ignored (no RemoteApp support)"
                );
            }
            ActiveStageOutput::WindowSurfaceUpdates(updates) => {
                warn!(
                    updates = updates.len(),
                    "rdp window surface updates ignored (no RemoteApp support)"
                );
            }
        }
    }
    Flow::Continue
}

/// Emit a [`CursorUpdate`] over the IPC.
async fn emit_cursor<W>(
    ipc_out: &mut W,
    (x, y): (u32, u32),
    visible: bool,
    shape: Option<CursorShape>,
) -> std::io::Result<()>
where
    W: AsyncWrite + Unpin,
{
    write_message(
        ipc_out,
        &SidecarMessage::Cursor(CursorUpdate {
            x,
            y,
            visible,
            shape,
        }),
    )
    .await
}

/// Encode and send a batch of input events on the `path` the server allows,
/// writing the resulting frame(s) on the transport.
async fn send_input_events<T: FramedWrite>(
    stage: &mut ActiveStage,
    image: &mut DecodedImage,
    transport: &mut T,
    events: &[FastPathInputEvent],
    path: input::InputPath,
) -> Flow {
    // Always run the fast-path processing: besides encoding, it moves the
    // pointer IronRDP tracks in the decoded image. On the slow path its
    // fast-path frames are dropped and slow-path PDUs are sent instead (#5138).
    let outputs = match stage.process_fastpath_input(image, events) {
        Ok(o) => o,
        Err(e) => {
            warn!(error = %e, "rdp input encode failed");
            return Flow::Stop;
        }
    };
    let frames = match path {
        input::InputPath::FastPath => outputs
            .into_iter()
            .filter_map(|output| match output {
                ActiveStageOutput::ResponseFrame(bytes) => Some(bytes),
                _ => None,
            })
            .collect(),
        input::InputPath::SlowPath => match input::encode_slow_path(stage, events) {
            Ok(frames) => frames,
            Err(e) => {
                warn!(error = %e, "rdp slow-path input encode failed");
                return Flow::Stop;
            }
        },
    };
    for bytes in frames {
        if transport.write_all(&bytes).await.is_err() {
            return Flow::Stop;
        }
    }
    Flow::Continue
}

/// Connect and run a full RDP session, streaming decoded frames/cursor out over
/// `ipc_out` and applying host input read from `ipc_in`. Emits lifecycle
/// [`SidecarMessage::State`]s at the transitions the host cares about. A
/// Server Redirection — during the connect, a reactivation or mid-session —
/// is followed, guarded ([`redirect`], #5137).
pub async fn run_session<R, W>(cfg: RdpConfig, ipc_in: &mut R, ipc_out: &mut W) -> Result<()>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    // Still dialing: `Authenticating` follows once the host is reached and
    // trusted, in `connect_session` (#6062).

    // One reader for the whole session, across connects and redirect hops, so
    // no buffered host bytes are dropped between them (#4042).
    let mut host_in = MessageReader::new(ipc_in);
    let mut hop = Hop::origin(&cfg);
    let mut guard = redirect::HopGuard::new(&hop.endpoint);

    loop {
        let (result, framed, connector_config, clipboard_rx) =
            match connect_session(&cfg, &hop, &mut host_in, ipc_out).await {
                Ok(Connected::Active(result, framed, config, clipboard_rx)) => {
                    (result, framed, config, clipboard_rx)
                }
                Ok(Connected::Redirected(pdu)) => {
                    hop = match follow(&cfg, &hop, &mut guard, &pdu, &mut host_in, ipc_out).await {
                        Ok(next) => next,
                        Err(e) => return Err(report_fatal(ipc_out, e).await),
                    };
                    continue;
                }
                // Typed auth-vs-connect classification (#3390); `main` then
                // reports the matching `SidecarMessage::Failure`.
                Err(e) => return Err(report_fatal(ipc_out, e).await),
            };

        // The server negotiates the desktop size; refuse an absurd one before
        // `drive` allocates a `width * height * 4` decode image from it.
        if let Err(e) = check_desktop_size(result.desktop_size.width, result.desktop_size.height) {
            let _ = write_message(
                ipc_out,
                &SidecarMessage::State(GraphicalState::ConnectFailed),
            )
            .await;
            return Err(e);
        }

        write_message(ipc_out, &SidecarMessage::State(GraphicalState::Active))
            .await
            .context("failed to write state")?;

        // Watch the shared folder so files added/removed/renamed after connect are
        // re-advertised over CLIPRDR without a reconnect (#1788). Only meaningful when
        // we actually serve local files: file transfer opted in and not view-only.
        // Failure to start the watcher is non-fatal — the session keeps its
        // connect-time offer.
        //
        // The host-clipboard watcher (#1794) is the sibling trigger: it re-advertises
        // when the user copies **files onto the host OS clipboard** mid-session. It is
        // an independent source — either watcher can re-advertise without the other
        // having changed — and, since #1808, has its own gate (the host-clipboard
        // opt-in, not the shared folder): the shared-folder watcher needs a configured
        // folder, the host-clipboard watcher needs the paste-local-files opt-in. A
        // view-only session polls neither. Both are non-fatal to start.
        let (readvertise, host_clip_watch) = if cfg.view_only {
            (None, None)
        } else {
            // The shared-folder watcher (#1788) re-advertises when the sandboxed shared
            // folder's contents change; it needs a configured shared folder.
            let readvertise = cfg
                .clipboard_download_dir()
                .and_then(crate::folder_watch::watch_shared_folder);
            // The host-clipboard watcher (#1794) re-advertises when the user copies
            // files onto the host OS clipboard mid-session. It is gated on the
            // host-clipboard opt-in (#1808), NOT the shared folder — an independent
            // source that serves files from their real host paths, so either watcher
            // can run without the other.
            let host_clip_watch = cfg
                .host_clipboard_files_enabled()
                .then(crate::host_clipboard_watch::watch_host_clipboard);
            (readvertise, host_clip_watch)
        };

        let end = drive(
            result,
            framed,
            connector_config,
            clipboard_rx,
            cfg.view_only,
            readvertise,
            host_clip_watch,
            &mut host_in,
            ipc_out,
        )
        .await;

        // The server moved the session to another server (#5137).
        if let failure::SessionEnd::Redirected(pdu) = &end {
            hop = match follow(&cfg, &hop, &mut guard, pdu, &mut host_in, ipc_out).await {
                Ok(next) => next,
                Err(e) => return Err(report_fatal(ipc_out, e).await),
            };
            continue;
        }

        // A server that ends the session with a credential / privilege `ERRINFO`
        // rejected the logon (#3390): report it as an auth failure, not a clean
        // close, so the desktop does not auto-reconnect into the same rejection.
        if let failure::SessionEnd::Server(reason) = &end {
            if failure::is_auth_disconnect(reason) {
                let _ = write_message(ipc_out, &SidecarMessage::State(GraphicalState::AuthFailed))
                    .await;
                return Err(failure::ServerLogonRejected(reason.description()).into());
            }
        }

        // A server end with a deliberate session-end `ERRINFO` (a remote logoff,
        // an admin disconnect, #4321) and a process / reactivation error with its
        // reason (#4509) are typed, so the desktop shows them instead of
        // auto-reconnecting. A transport drop or a bare server disconnect (a
        // restarting server) reports nothing, so the desktop retries it.
        if let Some((kind, message)) = failure::end_failure(&end) {
            info!(?kind, %message, "rdp session ended");
            let _ = write_message(
                ipc_out,
                &SidecarMessage::State(failure::failure_state(kind)),
            )
            .await;
            let _ = write_message(ipc_out, &SidecarMessage::Failure { kind, message }).await;
        }
        return Ok(());
    }
}

/// Report a fatal connect error's lifecycle state (auth vs connect vs
/// protocol, #3390) and hand the error back for `main` to send as the typed
/// [`SidecarMessage::Failure`].
async fn report_fatal<W>(ipc_out: &mut W, error: anyhow::Error) -> anyhow::Error
where
    W: AsyncWrite + Unpin,
{
    let state = failure::failure_state(failure::classify(&error));
    let _ = write_message(ipc_out, &SidecarMessage::State(state)).await;
    error
}

/// Follow a Server Redirection received on `hop` (#5137): refuse it through a
/// forward, beyond the hop limit or into a loop; otherwise admit the target
/// through the trust gate and return the hop that reconnects to it.
async fn follow<R, W>(
    cfg: &RdpConfig,
    hop: &Hop,
    guard: &mut redirect::HopGuard,
    pdu: &ServerRedirectionPdu,
    host_in: &mut MessageReader<R>,
    ipc_out: &mut W,
) -> Result<Hop>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    const NOT_FOLLOWED: &str = "RDP server redirection not followed";
    if !hop.can_follow {
        return Err(
            anyhow::Error::new(redirect::RedirectRefused::ThroughForward {
                target: redirect::target_name(pdu),
            })
            .context(NOT_FOLLOWED),
        );
    }
    let next = redirect::plan(pdu, &hop.endpoint).context(NOT_FOLLOWED)?;
    guard.admit(&next).context(NOT_FOLLOWED)?;
    info!(
        hop = guard.hops(),
        target = %next.endpoint.server_name,
        back_to_issuer = next.back_to_issuer,
        "following the rdp server redirection"
    );
    let mut preflight = LivePreflight {
        cfg,
        port: hop.port,
        via: hop.next_via(),
        host_in,
        ipc_out,
    };
    let admitted = redirect::admit(&mut preflight, &next)
        .await
        .with_context(|| format!("RDP redirect to {} failed", next.endpoint.server_name))?;
    Ok(hop.redirected(next, admitted))
}

/// The real [`redirect::Preflight`]: probes a redirect target over the
/// network and runs the host's trust gate on its certificate.
struct LivePreflight<'a, R, W> {
    cfg: &'a RdpConfig,
    port: u16,
    /// How the session reaches the target being probed (#8475).
    via: redirect::Via,
    host_in: &'a mut MessageReader<R>,
    ipc_out: &'a mut W,
}

impl<R, W> redirect::Preflight for LivePreflight<'_, R, W>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    async fn probe(
        &mut self,
        address: &str,
        server_name: &str,
    ) -> Result<redirect::ServerIdentity> {
        probe_identity(self.cfg, address, self.port, server_name).await
    }

    async fn trust(
        &mut self,
        server_name: &str,
        identity: &redirect::ServerIdentity,
    ) -> Result<()> {
        let target = TrustTarget {
            host: Some(server_name),
            via: Some(&self.via),
        };
        trust_gate(self.cfg, target, identity, self.host_in, self.ipc_out).await
    }
}

/// The connector [`Config`](ConnectorConfig) of a redirect preflight: the
/// configured security settings with **no** credentials, so the X.224 request
/// carries no `mstshash` username cookie and nothing else names the user.
pub(crate) fn preflight_connector_config(cfg: &RdpConfig) -> Result<ConnectorConfig> {
    let mut config = build_connector_config(cfg)?;
    config.credentials = Credentials::UsernamePassword {
        username: String::new(),
        password: String::new(),
    };
    config.domain = None;
    config.autologon = false;
    Ok(config)
}

/// Dial a redirect target and read its certificate (#5137): TCP, an X.224
/// request with no client data, TLS, then hang up. Nothing that identifies
/// the user — no username cookie, no routing token, no credentials — goes out.
async fn probe_identity(
    cfg: &RdpConfig,
    address: &str,
    port: u16,
    server_name: &str,
) -> Result<redirect::ServerIdentity> {
    let timeout = cfg.connect_timeout();
    let target = format!("{address}:{port}");
    let deadline = tokio::time::Instant::now() + timeout;
    let tcp = within(deadline, timeout, &target, dial_tcp(address, port))
        .await?
        .with_context(|| format!("RDP TCP connect to {target} failed"))?;
    let client_addr = tcp.local_addr().context("RDP local address failed")?;
    let mut connector = ClientConnector::new(preflight_connector_config(cfg)?, client_addr);
    let mut framed = TokioFramed::new(tcp);
    within(
        deadline,
        timeout,
        &target,
        ironrdp_tokio::connect_begin(&mut framed, &mut connector),
    )
    .await?
    .context("RDP X.224 negotiation failed")?;
    let (stream, _) = framed.into_inner();
    let (_tls, cert) = within(
        deadline,
        timeout,
        &target,
        ironrdp_tls::upgrade(stream, server_name),
    )
    .await?
    .map_err(failure::TlsUpgradeFailed)?;
    server_identity(&cert)
}

/// The driver loop: owns the transport, decoded image and active stage;
/// `select!`s between decoding server PDUs, applying host input events, and
/// re-advertising the local file list on a shared-folder change (#1788) or a
/// host-clipboard file-list change (#1794).
///
/// Returns how the session ended (#4321): the server's graceful-disconnect
/// reason when the server ended it (so the caller can tell an auth `ERRINFO`
/// from a deliberate close, #3390), a typed failure for a process or
/// reactivation error (#4509), or [`failure::SessionEnd::Dropped`] for any other
/// end (host disconnect, transport error).
// Each argument is a distinct capability the loop owns (transport halves, config,
// the CLIPRDR event channel, the folder-watch ticks, the IPC endpoints); bundling
// them into a struct would only rename them without reducing coupling.
#[allow(clippy::too_many_arguments)]
async fn drive<R, W>(
    result: ConnectionResult,
    framed: RdpFramed,
    connector_config: ConnectorConfig,
    clipboard_rx: std::sync::mpsc::Receiver<ClipboardEvent>,
    view_only: bool,
    mut readvertise: Option<crate::folder_watch::FolderWatch>,
    mut host_clip_watch: Option<crate::host_clipboard_watch::HostClipboardWatch>,
    host_in: &mut MessageReader<R>,
    ipc_out: &mut W,
) -> failure::SessionEnd
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let size = result.desktop_size;
    // The MCS channel IDs are negotiated once and stay invariant across a
    // Deactivation-Reactivation Sequence, so they seed a fresh reactivation.
    let io_channel_id = result.io_channel_id;
    let user_channel_id = result.user_channel_id;
    // Which PDUs the server allows for a full redraw; renegotiated by every
    // reactivation.
    let mut redraw = RedrawSupport {
        refresh_rect: result.refresh_rect_support,
        suppress_output: result.suppress_output_support,
    };
    // Fast-path or slow-path input, as the server's Input Capability Set allows
    // (#5138); renegotiated by every reactivation.
    let mut input_path = input::InputPath::negotiated(result.input_flags);
    info!(?input_path, input_flags = ?result.input_flags, "rdp input path negotiated");
    let mut image = DecodedImage::new(PixelFormat::RgbA32, size.width, size.height);
    let mut stage = ActiveStageBuilder {
        static_channels: result.static_channels,
        user_channel_id: result.user_channel_id,
        io_channel_id: result.io_channel_id,
        message_channel_id: result.message_channel_id,
        share_id: result.share_id,
        compression_type: result.compression_type,
        enable_server_pointer: result.enable_server_pointer,
        pointer_software_rendering: result.pointer_software_rendering,
    }
    .build();

    // Split the transport so reads live in the `select!` while writes happen in
    // the handlers, avoiding a double mutable borrow of the framed stream.
    let (mut reader, mut writer) = ironrdp_tokio::split_tokio_framed(framed);

    // Size the shared canvas up front; the server paints on the first update.
    if write_message(
        ipc_out,
        &SidecarMessage::Frame(FrameUpdate {
            width: size.width as u32,
            height: size.height as u32,
            rects: Vec::new(),
        }),
    )
    .await
    .is_err()
    {
        return failure::SessionEnd::Dropped;
    }

    // The host read is one `select!` branch among several, so it must be
    // cancel-safe: a plain `read_message` dropped mid-frame (a server PDU won the
    // race) loses the bytes it consumed and desyncs every later frame (#4042).
    // The caller owns the reader across connects and redirect hops, so no
    // buffered host bytes are lost between them.
    let mut end = failure::SessionEnd::Dropped;
    let mut prev_buttons: u8 = 0;
    let mut cursor: (u32, u32) = (0, 0);
    // The latest host clipboard content pushed via `SetClipboard` (text, #1756)
    // or `SetClipboardImage`, served back to the server when it
    // requests our clipboard data. Empty until the host copies something.
    let mut local_clipboard = LocalClipboard::Empty;
    // Host layout requests wait here until the Display Control channel is open,
    // and frame acks are held while one is applied (#4845).
    let mut gate = ResizeGate::default();

    loop {
        let ack_deadline = gate.deadline();
        tokio::select! {
            biased;
            host = host_in.next::<HostMessage>() => {
                let msg = match host {
                    Ok(m) => m,
                    Err(_) => break, // host closed stdin
                };
                match msg {
                    HostMessage::Input(event) => {
                        if view_only {
                            continue;
                        }
                        if let InputEvent::Pointer { x, y, .. } = &event {
                            cursor = (*x, *y);
                        }
                        let events = input::translate(prev_buttons, &event);
                        if let InputEvent::Pointer { buttons, .. } = &event {
                            prev_buttons = *buttons;
                        }
                        if events.is_empty() {
                            continue;
                        }
                        if let Flow::Stop | Flow::Terminate(_) =
                            send_input_events(&mut stage, &mut image, &mut writer, &events, input_path)
                                .await
                        {
                            break;
                        }
                    }
                    HostMessage::Resize { width, height } => {
                        // Ask the server for a new resolution over the Display
                        // Control channel (#1755). The server applies it via a
                        // Deactivation-Reactivation Sequence, handled below.
                        gate.request(size_request(width, height, None));
                        if !send_pending_layout(&mut gate, &mut stage, &image, &mut writer).await {
                            break;
                        }
                    }
                    HostMessage::ResizeScaled {
                        width,
                        height,
                        scale_percent,
                    } => {
                        // The same, with the client's HiDPI scale so the
                        // server scales its UI (#6928).
                        gate.request(size_request(width, height, Some(scale_percent)));
                        if !send_pending_layout(&mut gate, &mut stage, &image, &mut writer).await {
                            break;
                        }
                    }
                    HostMessage::SetMonitorLayout(monitors) => {
                        // A new multi-monitor layout (#3696): one Display
                        // Control PDU with every monitor. The server answers
                        // with a Deactivation-Reactivation to the combined
                        // size, handled below like a resize.
                        gate.request(LayoutRequest::Monitors(monitors));
                        if !send_pending_layout(&mut gate, &mut stage, &image, &mut writer).await {
                            break;
                        }
                    }
                    HostMessage::SetClipboard(text) => {
                        // The host copied text locally; mirror it to the remote
                        // over CLIPRDR (#1756). View-only sessions never push the
                        // local clipboard to the server.
                        if view_only {
                            continue;
                        }
                        local_clipboard = LocalClipboard::Text(text);
                        if advertise_local_clipboard(&mut stage, &mut writer, &local_clipboard)
                            .await
                            .is_err()
                        {
                            break;
                        }
                    }
                    HostMessage::SetClipboardImage(image) => {
                        // The host copied an image locally: advertise
                        // CF_DIB; served on the remote's paste. View-only sessions
                        // never push; an image over the caps is refused here too
                        // (the desktop already checked — the pipe is not trusted).
                        if view_only {
                            continue;
                        }
                        if let Err(violation) = image.validate() {
                            warn!(%violation, "rejected local clipboard image");
                            continue;
                        }
                        local_clipboard = LocalClipboard::image(&image);
                        if advertise_local_clipboard(&mut stage, &mut writer, &local_clipboard)
                            .await
                            .is_err()
                        {
                            break;
                        }
                    }
                    HostMessage::FetchClipboardFile { request_id, index } => {
                        // The host is pasting a remote-copied file locally: drive
                        // the on-demand, chunked CLIPRDR fetch through the backend
                        // (#1793). The backend queues the channel actions as
                        // ClipboardEvents, drained just below.
                        if let Some(cliprdr) = stage.get_svc_processor_mut::<SidecarCliprdr>() {
                            if let Some(backend) =
                                cliprdr.downcast_backend_mut::<SidecarClipboardBackend>()
                            {
                                backend.fetch_remote_file(request_id, index);
                            }
                        }
                        if let Err(e) = drain_clipboard_events(
                            &clipboard_rx,
                            &mut stage,
                            &mut writer,
                            ipc_out,
                            &local_clipboard,
                        )
                        .await
                        {
                            report_clipboard_failure(ipc_out, &e).await;
                            break;
                        }
                    }
                    HostMessage::Disconnect => break,
                    // A duplicate Connect is ignored.
                    other => debug!(?other, "rdp sidecar ignored host message"),
                }
            }
            read = reader.read_pdu() => {
                let (action, payload) = match read {
                    Ok(v) => v,
                    Err(e) => {
                        debug!(error = %e, "rdp transport closed");
                        break;
                    }
                };
                // The arrival time answers the server's continuous bandwidth
                // measurements (MS-RDPBCGR 2.2.14, ironrdp-session 0.12).
                let received_at = reader.last_read_at();
                let outputs = match stage.process(&mut image, action, &payload, received_at) {
                    Ok(o) => o,
                    Err(e) => {
                        // IronRDP's active stage has no case for a server's MCS
                        // Disconnect Provider Ultimatum and reports it as a decode
                        // error. It is the server ending the session (xrdp sends
                        // one, with no Set Error Info, when its login fails), so
                        // end as an ordinary server close, not a protocol error.
                        if let Some(reason) = disconnect_ultimatum_reason(action, &payload) {
                            info!(?reason, "server ended the session (MCS Disconnect Provider Ultimatum)");
                            end = failure::SessionEnd::Server(
                                GracefulDisconnectReason::ServerInitiated,
                            );
                        } else {
                            // The PDU was read whole, so this is the server's data,
                            // not a transport drop: terminal, with its reason (#4509).
                            warn!(error = %e, "rdp process error");
                            end = failure::process_error_end(&e);
                        }
                        break;
                    }
                };
                // IronRDP discards a malformed bitmap or pointer update instead of
                // ending the session (ironrdp-session 0.12) and flags it; ask the
                // server to repaint so the dropped area does not stay stale. While
                // a layout is in flight the reactivation repaints everything.
                if stage.take_bitmap_recovery_request()
                    && !gate.in_flight()
                    && !request_redraw(&stage, &image, redraw, &mut writer).await
                {
                    break;
                }
                // Processing the PDU may have run CLIPRDR backend callbacks, which
                // queue clipboard actions. Now that the active stage is ours again,
                // drain them (#1756) before handling the graphics outputs.
                if let Err(e) = drain_clipboard_events(
                    &clipboard_rx,
                    &mut stage,
                    &mut writer,
                    ipc_out,
                    &local_clipboard,
                )
                .await
                {
                    report_clipboard_failure(ipc_out, &e).await;
                    break;
                }
                // xrdp crashes on a frame ack that lands while it applies a
                // layout: hold them until its reactivation (#4845). Fast-path
                // processing answers with nothing but frame acks.
                let outputs = if gate.in_flight() && action == ironrdp_pdu::Action::FastPath {
                    outputs
                        .into_iter()
                        .filter_map(|output| match output {
                            ActiveStageOutput::ResponseFrame(ack) => {
                                gate.withhold(ack);
                                None
                            }
                            other => Some(other),
                        })
                        .collect()
                } else {
                    outputs
                };
                let flow =
                    handle_outputs(outputs, &stage, &image, &mut writer, ipc_out, &mut cursor).await;
                match flow {
                    Flow::Continue => {
                        // The PDU may have opened the Display Control channel
                        // a waiting layout needs.
                        if !send_pending_layout(&mut gate, &mut stage, &image, &mut writer).await {
                            break;
                        }
                    }
                    Flow::Stop => break,
                    Flow::Terminate(reason) => {
                        end = failure::SessionEnd::Server(reason);
                        break;
                    }
                    Flow::Redirected(redirection) => {
                        end = failure::SessionEnd::Redirected(redirection);
                        break;
                    }
                    Flow::Reactivate => {
                        // Reunite the split halves — the reactivation sequence is a
                        // synchronous request/response that owns the whole transport
                        // — run it, then re-split for the concurrent read/write loop.
                        let framed = ironrdp_tokio::unsplit_tokio_framed(reader, writer);
                        match reactivate_within(
                            REACTIVATION_TIMEOUT,
                            framed,
                            connector_config.clone(),
                            &mut stage,
                            &mut image,
                            io_channel_id,
                            user_channel_id,
                        )
                        .await
                        {
                            Ok((new_framed, new_redraw, new_input_path)) => {
                                redraw = new_redraw;
                                if new_input_path != input_path {
                                    info!(?new_input_path, "rdp input path renegotiated");
                                }
                                input_path = new_input_path;
                                let (r, w) = ironrdp_tokio::split_tokio_framed(new_framed);
                                reader = r;
                                writer = w;
                                gate.reactivated();
                                // The canvas is now a different size; tell the host so
                                // it can resize before the server repaints.
                                if write_message(
                                    ipc_out,
                                    &SidecarMessage::Frame(FrameUpdate {
                                        width: image.width() as u32,
                                        height: image.height() as u32,
                                        rects: Vec::new(),
                                    }),
                                )
                                .await
                                .is_err()
                                {
                                    break;
                                }
                                // Clipboard requests that came in between wait
                                // for no other PDU.
                                if let Err(e) = drain_clipboard_events(
                                    &clipboard_rx,
                                    &mut stage,
                                    &mut writer,
                                    ipc_out,
                                    &local_clipboard,
                                )
                                .await
                                {
                                    report_clipboard_failure(ipc_out, &e).await;
                                    break;
                                }
                                // A layout requested meanwhile goes out now.
                                if !send_pending_layout(&mut gate, &mut stage, &image, &mut writer)
                                    .await
                                {
                                    break;
                                }
                            }
                            Err(e) => match e.downcast::<redirect::RedirectRequested>() {
                                // A redirection instead of a reactivation (#5137).
                                Ok(requested) => {
                                    end = failure::SessionEnd::Redirected(requested.0);
                                    break;
                                }
                                Err(e) => {
                                    warn!(error = format!("{e:#}"), "rdp deactivation-reactivation failed");
                                    end = failure::reactivation_end(&e);
                                    break;
                                }
                            },
                        }
                    }
                }
            }
            // The server never reactivated after a layout (it ignored the
            // request): release the withheld frame acks, then any waiting layout.
            _ = async {
                match ack_deadline {
                    Some(deadline) => tokio::time::sleep_until(deadline).await,
                    None => std::future::pending::<()>().await,
                }
            } => {
                let acks = gate.expire();
                debug!(acks = acks.len(), "no reactivation after a layout request; releasing frame acks");
                let mut failed = false;
                for ack in acks {
                    if writer.write_all(&ack).await.is_err() {
                        failed = true;
                        break;
                    }
                }
                if failed || !send_pending_layout(&mut gate, &mut stage, &image, &mut writer).await {
                    break;
                }
            }
            // The shared folder changed while connected: re-enumerate and
            // re-advertise the local file list so the remote sees the current
            // contents without reconnecting (#1788). The tick is already debounced
            // and rate-bounded by the watcher. When no watcher is running (text- or
            // view-only session), this arm never fires.
            tick = async {
                match readvertise.as_mut() {
                    Some(w) => w.ticks.recv().await,
                    None => std::future::pending::<Option<()>>().await,
                }
            } => {
                match tick {
                    Some(()) => {
                        if readvertise_and_drain(
                            &mut stage,
                            &clipboard_rx,
                            &mut writer,
                            ipc_out,
                            &local_clipboard,
                        )
                        .await
                        .is_err()
                        {
                            break;
                        }
                    }
                    // The watcher task ended (folder gone / watcher dropped); stop
                    // polling it but keep the session alive.
                    None => readvertise = None,
                }
            }
            // The host OS clipboard's file list changed while connected: the user
            // copied files locally mid-session, so re-advertise them over CLIPRDR
            // without waiting for a server-initiated format-list (#1794). This is an
            // independent trigger from the shared-folder watcher above but shares the
            // exact re-advertise pipeline; the tick is rate-bounded by the poll
            // interval. When no watcher is running (text- or view-only session),
            // this arm never fires.
            clip_tick = async {
                match host_clip_watch.as_mut() {
                    Some(w) => w.ticks.recv().await,
                    None => std::future::pending::<Option<()>>().await,
                }
            } => {
                match clip_tick {
                    Some(()) => {
                        if readvertise_and_drain(
                            &mut stage,
                            &clipboard_rx,
                            &mut writer,
                            ipc_out,
                            &local_clipboard,
                        )
                        .await
                        .is_err()
                        {
                            break;
                        }
                    }
                    // The poll task ended (receiver closed); stop polling it but keep
                    // the session alive.
                    None => host_clip_watch = None,
                }
            }
        }
    }
    end
}

/// Re-enumerate and re-advertise the local file offer, then flush the CLIPRDR
/// actions it queued. Shared by the shared-folder-change (#1788) and
/// host-clipboard-change (#1794) triggers. The re-advertise is driven **through the
/// backend** so its offered-file index map is refreshed in lockstep with what it
/// emits — a stale map would misserve a later paste — and the backend re-applies
/// the opt-in + view-only gate, so a session that never offered local files emits
/// nothing here.
async fn readvertise_and_drain<T, W>(
    stage: &mut ActiveStage,
    clipboard_rx: &std::sync::mpsc::Receiver<ClipboardEvent>,
    transport: &mut T,
    ipc_out: &mut W,
    local_clipboard: &LocalClipboard,
) -> Result<()>
where
    T: FramedWrite,
    W: AsyncWrite + Unpin,
{
    if let Some(cliprdr) = stage.get_svc_processor_mut::<SidecarCliprdr>() {
        if let Some(backend) = cliprdr.downcast_backend_mut::<SidecarClipboardBackend>() {
            backend.readvertise_local_files();
        }
    }
    drain_clipboard_events(clipboard_rx, stage, transport, ipc_out, local_clipboard).await
}

/// Refuse a server-negotiated desktop size outside `1..=MAX_FRAMEBUFFER_DIMENSION`
/// **before** a `width * height * 4` [`DecodedImage`] is allocated from it.
///
/// The RDP server picks the final desktop size (a `u16` pair, so up to
/// 65535x65535 = ~17 GB of RGBA). This applies the shared, all-backend bound
/// ([`MAX_FRAMEBUFFER_DIMENSION`]) that the desktop's frame pump also enforces,
/// so the sidecar never allocates a framebuffer the host would
/// reject anyway.
fn check_desktop_size(width: u16, height: u16) -> Result<()> {
    let (w, h) = (u32::from(width), u32::from(height));
    if w == 0 || h == 0 || w > MAX_FRAMEBUFFER_DIMENSION || h > MAX_FRAMEBUFFER_DIMENSION {
        return Err(anyhow!(
            "server desktop size {w}x{h} is outside the supported 1..={MAX_FRAMEBUFFER_DIMENSION} range"
        ));
    }
    Ok(())
}

/// A single-monitor layout request for a host resize: the size clamped to the
/// MS-RDPEDISP range (200..=8192, even width) and the display scale (#6928)
/// limited to the 100..=500 % a server honours (`None` outside it).
fn size_request(width: u16, height: u16, scale_percent: Option<u32>) -> LayoutRequest {
    let (width, height) =
        MonitorLayoutEntry::adjust_display_size(u32::from(width), u32::from(height));
    LayoutRequest::Size {
        width,
        height,
        scale: scale_percent.and_then(clamp_desktop_scale_percent),
    }
}

/// Send the gate's waiting layout when the Display Control channel is open and
/// no other layout is in flight (#4845); otherwise it keeps waiting. A single
/// size the desktop already has is skipped: a server answers it with no
/// reactivation. Returns `false` when the transport failed.
async fn send_pending_layout<T: FramedWrite>(
    gate: &mut ResizeGate,
    stage: &mut ActiveStage,
    image: &DecodedImage,
    transport: &mut T,
) -> bool {
    let Some(layout) = gate.take_sendable() else {
        return true;
    };
    // MS-RDPEDISP 1.3: the client sends layouts only after the server's
    // capabilities PDU. xrdp ignores one that races ahead of it.
    if !display_control_ready(stage) {
        debug!("display control channel not ready yet; layout request deferred");
        gate.defer(layout);
        return true;
    }
    let encoded = match &layout {
        LayoutRequest::Size {
            width,
            height,
            scale,
        } => {
            if (u32::from(image.width()), u32::from(image.height())) == (*width, *height) {
                debug!(width, height, "desktop already has the requested size");
                return true;
            }
            stage
                .encode_resize(*width, *height, *scale, None)
                .map(|r| r.map_err(|e| anyhow!("{e}")))
        }
        LayoutRequest::Monitors(monitors) => crate::monitors::encode_layout(stage, monitors),
    };
    match encoded {
        Some(Ok(frame)) => {
            if transport.write_all(&frame).await.is_err() {
                return false;
            }
            debug!(?layout, "requested display-control layout");
            gate.sent(layout, tokio::time::Instant::now());
        }
        Some(Err(e)) => warn!(error = %e, "failed to encode display-control layout"),
        None => {
            debug!("display control channel not open yet; layout request deferred");
            gate.defer(layout);
        }
    }
    true
}

/// Whether the Display Control channel is open and the server has sent its
/// capabilities, so a monitor layout may be sent.
fn display_control_ready(stage: &mut ActiveStage) -> bool {
    stage.display_control_ready() == Some(true)
}

/// Run the [Deactivation-Reactivation Sequence] after a server Deactivate All
/// PDU (the mechanism by which a Display Control resize takes effect): re-run the
/// capability exchange, then re-point the active stage and decoded image at the
/// new desktop size. Returns the reunited transport for the driver to re-split.
///
/// Generic over the byte stream so the sequence can be exercised against an
/// in-memory scripted server in unit tests; production passes the TLS stream.
///
/// [Deactivation-Reactivation Sequence]: https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpbcgr/dfc234ce-481a-4674-9a5d-2a7bafb14432
async fn reactivate<S>(
    mut framed: TokioFramed<S>,
    connector_config: ConnectorConfig,
    stage: &mut ActiveStage,
    image: &mut DecodedImage,
    io_channel_id: u16,
    user_channel_id: u16,
) -> Result<(TokioFramed<S>, RedrawSupport, input::InputPath)>
where
    S: AsyncRead + AsyncWrite + Send + Sync + Unpin,
{
    let mut activation =
        ConnectionActivationSequence::new(connector_config, io_channel_id, user_channel_id);
    let mut buf = WriteBuf::new();
    loop {
        buf.clear();
        let written = if activation.next_pdu_hint().is_some() {
            let (action, pdu) = framed
                .read_pdu()
                .await
                .context("RDP reactivation read failed")?;
            if !is_io_channel_pdu(action, &pdu, io_channel_id) {
                // The server's virtual channels and fast-path output keep
                // flowing during the sequence (#4845); they are not part of it.
                let received_at = framed.last_read_at();
                route_interleaved_pdu(stage, image, action, &pdu, received_at, &mut framed).await?;
                continue;
            }
            activation.step(&pdu, framed.last_read_at(), &mut buf)
        } else {
            activation.step_no_input(&mut buf)
        }
        .context("RDP reactivation sequence step failed")?;
        if let Some(len) = written.size() {
            framed
                .write_all(&buf.filled()[..len])
                .await
                .context("RDP reactivation write failed")?;
        }
        match activation.connection_activation_state() {
            ConnectionActivationState::Finalized {
                desktop_size,
                share_id,
                enable_server_pointer,
                pointer_software_rendering,
                static_channel_chunk_size,
                refresh_rect_support,
                suppress_output_support,
                input_flags,
                // A desktop session negotiates no Window List or RemoteApp
                // support, and advertises no drawing orders.
                window_support_level: _,
                rail_support_level: _,
                drawing_orders_color_depth: _,
            } => {
                check_desktop_size(desktop_size.width, desktop_size.height)?;
                // The server may reassign the share id, the pointer settings and
                // the static channel chunk size; `reactivate` rebuilds the
                // fast-path processor and re-syncs the x224 processor to match,
                // keeping the bulk decompression history (none is negotiated).
                if !stage.reactivate(
                    io_channel_id,
                    user_channel_id,
                    share_id,
                    enable_server_pointer,
                    pointer_software_rendering,
                    static_channel_chunk_size,
                ) {
                    bail!(
                        "RDP reactivation negotiated an invalid static channel chunk size \
                         ({static_channel_chunk_size})"
                    );
                }
                *image =
                    DecodedImage::new(PixelFormat::RgbA32, desktop_size.width, desktop_size.height);
                debug!(
                    width = desktop_size.width,
                    height = desktop_size.height,
                    "rdp reactivation complete"
                );
                return Ok((
                    framed,
                    RedrawSupport {
                        refresh_rect: refresh_rect_support,
                        suppress_output: suppress_output_support,
                    },
                    input::InputPath::negotiated(input_flags),
                ));
            }
            ConnectionActivationState::Redirected { redirection } => {
                return Err(anyhow::Error::new(redirect::RedirectRequested(redirection)));
            }
            ConnectionActivationState::Consumed
            | ConnectionActivationState::CapabilitiesExchange
            | ConnectionActivationState::ConnectionFinalization { .. } => {}
        }
    }
}

/// Which PDUs the server's General Capability Set allows the client to send to
/// ask for a full redraw (MS-RDPBCGR 2.2.7.1.1).
#[derive(Debug, Clone, Copy)]
struct RedrawSupport {
    refresh_rect: bool,
    suppress_output: bool,
}

/// Ask the server to repaint the whole desktop, with the PDUs it allows (none
/// when it allows neither). Returns `false` when the transport failed.
async fn request_redraw<T: FramedWrite>(
    stage: &ActiveStage,
    image: &DecodedImage,
    redraw: RedrawSupport,
    transport: &mut T,
) -> bool {
    match stage.request_full_redraw(
        image.width(),
        image.height(),
        redraw.refresh_rect,
        redraw.suppress_output,
    ) {
        Ok(frames) => {
            debug!(
                frames = frames.len(),
                "requesting a full redraw after a dropped update"
            );
            for frame in frames {
                if transport.write_all(&frame).await.is_err() {
                    return false;
                }
            }
        }
        Err(e) => warn!(error = %e, "failed to encode a full-redraw request"),
    }
    true
}

/// Whether a PDU read during a reactivation belongs to the sequence: an X.224
/// Send Data Indication on the I/O channel. Fast-path output and the virtual
/// channels' traffic do not.
fn is_io_channel_pdu(action: ironrdp_pdu::Action, frame: &[u8], io_channel_id: u16) -> bool {
    action == ironrdp_pdu::Action::X224
        && ironrdp_pdu::mcs::decode_send_data_indication(frame)
            .is_ok_and(|ctx| ctx.channel_id == io_channel_id)
}

/// Longest a server may take for a reactivation.
const REACTIVATION_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

/// [`reactivate`], given up when the server has not finished it within `limit`.
async fn reactivate_within<S>(
    limit: std::time::Duration,
    framed: TokioFramed<S>,
    connector_config: ConnectorConfig,
    stage: &mut ActiveStage,
    image: &mut DecodedImage,
    io_channel_id: u16,
    user_channel_id: u16,
) -> Result<(TokioFramed<S>, RedrawSupport, input::InputPath)>
where
    S: AsyncRead + AsyncWrite + Send + Sync + Unpin,
{
    let sequence = reactivate(
        framed,
        connector_config,
        stage,
        image,
        io_channel_id,
        user_channel_id,
    );
    // Nothing else is served meanwhile, so a server that goes quiet here would
    // freeze the session (#6030).
    match tokio::time::timeout(limit, sequence).await {
        Ok(reactivated) => reactivated,
        Err(_) => bail!("the server did not finish its reactivation within {limit:?}"),
    }
}

/// Handle a PDU that arrived during a reactivation but is not part of it. A
/// virtual-channel PDU still goes to its channel (CLIPRDR, drdynvc), whose
/// replies are written back; fast-path output is dropped, as the server repaints
/// the rebuilt desktop. A PDU the stage cannot process is logged and skipped,
/// so it does not end the session mid-resize.
async fn route_interleaved_pdu<T: FramedWrite>(
    stage: &mut ActiveStage,
    image: &mut DecodedImage,
    action: ironrdp_pdu::Action,
    frame: &[u8],
    received_at: Option<MonotonicInstant>,
    transport: &mut T,
) -> Result<()> {
    if action == ironrdp_pdu::Action::FastPath {
        debug!("dropping fast-path output received during reactivation");
        return Ok(());
    }
    let outputs = match stage.process(image, action, frame, received_at) {
        Ok(outputs) => outputs,
        Err(e) => {
            debug!(error = %e, "skipping a channel PDU received during reactivation");
            return Ok(());
        }
    };
    for output in outputs {
        if let ActiveStageOutput::ResponseFrame(bytes) = output {
            transport
                .write_all(&bytes)
                .await
                .context("RDP channel reply during reactivation failed")?;
        }
    }
    Ok(())
}

/// Encode a batch of CLIPRDR channel messages against the active stage and write
/// the resulting frame on the RDP transport. Building the messages needs a `&mut`
/// borrow of the channel; encoding only needs `&self`, so callers build first,
/// then hand the owned messages here (#1756).
async fn write_cliprdr_messages<T>(
    stage: &ActiveStage,
    transport: &mut T,
    messages: CliprdrSvcMessages<CliprdrRole>,
) -> Result<()>
where
    T: FramedWrite,
{
    let frame = stage
        .process_svc_processor_messages(SidecarCliprdr::channel_messages(messages))
        .context("failed to encode cliprdr messages")?;
    transport
        .write_all(&frame)
        .await
        .context("failed to write cliprdr frame")?;
    Ok(())
}

/// Advertise the host's current clipboard formats to the server (an empty list
/// when the host clipboard is empty, which still drives the CLIPRDR init
/// handshake to completion). Called both when the channel first requests a format
/// list and whenever the host copies new text (#1756).
async fn advertise_local_clipboard<T>(
    stage: &mut ActiveStage,
    transport: &mut T,
    local_clipboard: &LocalClipboard,
) -> Result<()>
where
    T: FramedWrite,
{
    let formats = local_clipboard.formats();
    let messages = match stage.get_svc_processor_mut::<SidecarCliprdr>() {
        Some(cliprdr) => cliprdr
            .initiate_copy(&formats)
            .context("cliprdr initiate_copy failed")?,
        None => {
            warn!("cliprdr channel unavailable; cannot advertise local clipboard");
            return Ok(());
        }
    };
    write_cliprdr_messages(stage, transport, messages).await
}

/// Drain the CLIPRDR backend's queued [`ClipboardEvent`]s now that the driver
/// owns the active stage again, performing each channel action (advertise / fetch
/// / provide) or forwarding received remote text to the host over IPC (#1756).
async fn drain_clipboard_events<T, W>(
    rx: &std::sync::mpsc::Receiver<ClipboardEvent>,
    stage: &mut ActiveStage,
    transport: &mut T,
    ipc_out: &mut W,
    local_clipboard: &LocalClipboard,
) -> Result<()>
where
    T: FramedWrite,
    W: AsyncWrite + Unpin,
{
    while let Ok(event) = rx.try_recv() {
        match event {
            ClipboardEvent::AdvertiseLocal => {
                advertise_local_clipboard(stage, transport, local_clipboard).await?;
            }
            ClipboardEvent::InitiatePaste(format) => {
                let Some(cliprdr) = stage.get_svc_processor_mut::<SidecarCliprdr>() else {
                    warn!("cliprdr channel unavailable; cannot paste remote clipboard");
                    continue;
                };
                // Refused before the channel is ready: no reason to end the
                // session (#6030).
                let messages = match cliprdr.initiate_paste(format) {
                    Ok(messages) => messages,
                    Err(e) => {
                        warn!(error = %e, "cliprdr initiate_paste failed");
                        continue;
                    }
                };
                write_cliprdr_messages(stage, transport, messages).await?;
            }
            ClipboardEvent::ProvideData(format) => {
                let response = local_clipboard.response(format);
                let Some(cliprdr) = stage.get_svc_processor_mut::<SidecarCliprdr>() else {
                    warn!("cliprdr channel unavailable; cannot serve clipboard data");
                    continue;
                };
                let messages = match cliprdr.submit_format_data(response) {
                    Ok(messages) => messages,
                    Err(e) => {
                        // Asked before the channel is ready: answered then.
                        warn!(error = %e, "cliprdr submit_format_data failed");
                        if let Some(backend) =
                            cliprdr.downcast_backend_mut::<SidecarClipboardBackend>()
                        {
                            backend.answer_when_ready(format);
                        }
                        continue;
                    }
                };
                write_cliprdr_messages(stage, transport, messages).await?;
            }
            ClipboardEvent::RemoteImage(image) => {
                debug!(
                    width = image.width,
                    height = image.height,
                    "forwarding remote clipboard image to host"
                );
                write_message(ipc_out, &SidecarMessage::ClipboardImage(image))
                    .await
                    .context("failed to forward remote clipboard image to host")?;
            }
            ClipboardEvent::RemoteText(text) => {
                debug!(len = text.len(), "forwarding remote clipboard text to host");
                write_message(ipc_out, &SidecarMessage::Clipboard(text))
                    .await
                    .context("failed to forward remote clipboard to host")?;
            }
            ClipboardEvent::RequestFileContents(request) => {
                // Ask the server for a size or byte range of a file the remote
                // copied; the backend writes the bytes into the shared folder
                // when the matching response arrives (#1765).
                // A request the channel refuses (e.g. the server declined file
                // streams) fails just that transfer, never the session (#4004).
                let Some(cliprdr) = stage.get_svc_processor_mut::<SidecarCliprdr>() else {
                    warn!("cliprdr channel unavailable; cannot request file contents");
                    continue;
                };
                match cliprdr.request_file_contents(request) {
                    Ok(messages) => write_cliprdr_messages(stage, transport, messages).await?,
                    Err(e) => {
                        warn!(error = %e, "cliprdr request_file_contents failed");
                        if let Some(backend) =
                            cliprdr.downcast_backend_mut::<SidecarClipboardBackend>()
                        {
                            backend.abort_active_download(&format!(
                                "the server refused the file request: {e}"
                            ));
                        }
                    }
                }
            }
            ClipboardEvent::AdvertiseFiles(files) => {
                // Offer the shared folder's files to the remote so it can paste
                // them (#1778). A server that never negotiated file transfer
                // makes this fail — log and carry on rather than tearing down the
                // session.
                match stage.get_svc_processor_mut::<SidecarCliprdr>() {
                    Some(cliprdr) => match cliprdr.initiate_file_copy(files) {
                        Ok(messages) => write_cliprdr_messages(stage, transport, messages).await?,
                        Err(e) => {
                            warn!(error = %e, "cliprdr initiate_file_copy failed; not offering local files")
                        }
                    },
                    None => warn!("cliprdr channel unavailable; cannot advertise local files"),
                }
            }
            ClipboardEvent::ProvideFileContents(response) => {
                // Serve a size/byte range of a locally offered file the remote is
                // pasting (#1778).
                let Some(cliprdr) = stage.get_svc_processor_mut::<SidecarCliprdr>() else {
                    warn!("cliprdr channel unavailable; cannot serve file contents");
                    continue;
                };
                let messages = match cliprdr.submit_file_contents(response) {
                    Ok(messages) => messages,
                    Err(e) => {
                        warn!(error = %e, "cliprdr submit_file_contents failed");
                        continue;
                    }
                };
                write_cliprdr_messages(stage, transport, messages).await?;
            }
            ClipboardEvent::SurfaceRemoteFiles(files) => {
                // Delayed rendering (#1793): hand the host the sanitized file
                // list so it can offer them for a local paste; no bytes yet.
                debug!(
                    count = files.len(),
                    "surfacing remote clipboard files to host"
                );
                write_message(ipc_out, &SidecarMessage::RemoteClipboardFiles(files))
                    .await
                    .context("failed to surface remote clipboard files to host")?;
            }
            ClipboardEvent::ProvideRemoteFileChunk {
                request_id,
                position,
                data,
                last,
            } => {
                // Stream one chunk of a fetched remote file back to the host
                // (#1793); the host writes it out incrementally.
                write_message(
                    ipc_out,
                    &SidecarMessage::ClipboardFileChunk {
                        request_id,
                        position,
                        data,
                        last,
                    },
                )
                .await
                .context("failed to forward remote clipboard file chunk to host")?;
            }
            ClipboardEvent::RemoteFileError {
                request_id,
                message,
            } => {
                write_message(
                    ipc_out,
                    &SidecarMessage::ClipboardFileError {
                        request_id,
                        message,
                    },
                )
                .await
                .context("failed to forward remote clipboard file error to host")?;
            }
        }
    }
    Ok(())
}

/// The reason of an MCS Disconnect Provider Ultimatum, if `frame` is one.
///
/// It carries no logon semantics: xrdp sends the same `rn-user-requested`
/// ultimatum for a rejected login as for any other end of session, with no Set
/// Error Info PDU before it, so the sidecar cannot tell a wrong password from a
/// logoff here (#3612) — nor from an xrdp service restart (#4529, evidence on
/// [`failure::SERVER_CLOSE_ERROR_INFO`]) — and reports a plain server close.
fn disconnect_ultimatum_reason(
    action: ironrdp_pdu::Action,
    frame: &[u8],
) -> Option<ironrdp_pdu::mcs::DisconnectReason> {
    if action != ironrdp_pdu::Action::X224 {
        return None;
    }
    ironrdp_core::decode::<ironrdp_pdu::x224::X224<ironrdp_pdu::mcs::DisconnectProviderUltimatum>>(
        frame,
    )
    .ok()
    .map(|pdu| pdu.0.reason)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ironrdp_pdu::rdp::headers::{ShareControlHeader, ShareControlPdu, ShareDataPdu};
    use termihub_core::backends::rdp_sidecar::protocol::read_message;

    // ── Drive announce PreferredDosName (#4125) ─────────────────────────

    /// The PreferredDosName bytes of the Device List Announce the sidecar sends
    /// for a drive named `name` (DeviceCount 4 | DeviceType 4 | DeviceId 4 | name 8).
    fn announced_dos_name(name: &str) -> [u8; 8] {
        let mut rdpdr = Rdpdr::new(
            Box::new(ironrdp_rdpdr::NoopRdpdrBackend),
            CLIENT_NAME.to_string(),
        );
        let announce = rdpdr.add_drive(DRIVE_DEVICE_ID, name.to_string());
        let mut buf = vec![0u8; announce.size()];
        announce
            .encode(&mut ironrdp_core::WriteCursor::new(&mut buf))
            .expect("encode the device list announce");
        buf[12..20].try_into().expect("8-byte PreferredDosName")
    }

    /// xrdp names a redirected drive only from the announce's PreferredDosName;
    /// ironrdp-rdpdr fills it with the (truncated) drive name since 0.9.0
    /// (`PreferredDosName::for_drive`; 0.7.0 sent the literal "ignored" and the
    /// vendored fork carried the fix, #4125).
    #[test]
    fn drive_announce_carries_the_drive_name_in_preferred_dos_name() {
        assert_eq!(&announced_dos_name("share"), b"share\0\0\0");
        assert_eq!(&announced_dos_name("termiHub"), b"termiHu\0");
        assert_eq!(&announced_dos_name("Donn\u{e9}es"), b"Donn\0\0\0\0");
        assert_eq!(
            &announced_dos_name("\u{424}\u{430}\u{439}\u{43b}"),
            b"DRIVE\0\0\0"
        );
        assert_ne!(&announced_dos_name("termiHub"), b"ignored\0");
    }

    // ── Unsupported drive IRPs are completed, not fatal (#5118) ─────────

    /// A drive Device I/O Request (MS-RDPEFS 2.2.1.4) laid out as FsInformationClass,
    /// Length, Padding (24 bytes), Buffer, for the sidecar's redirected drive.
    fn drive_information_request(
        major: ironrdp_rdpdr::pdu::efs::MajorFunction,
        class: u32,
        buffer: &[u8],
    ) -> Vec<u8> {
        use ironrdp_rdpdr::pdu::efs::{DeviceIoRequest, MinorFunction};
        use ironrdp_rdpdr::pdu::RdpdrPdu;
        let mut encoded = ironrdp_core::encode_vec(&RdpdrPdu::DeviceIoRequest(DeviceIoRequest {
            device_id: DRIVE_DEVICE_ID,
            file_id: 0,
            completion_id: 9,
            major_function: major,
            minor_function: MinorFunction::from(0u32),
        }))
        .expect("encode the device I/O request");
        encoded.extend_from_slice(&class.to_le_bytes());
        encoded.extend_from_slice(&u32::try_from(buffer.len()).expect("fits").to_le_bytes());
        encoded.extend_from_slice(&[0; 24]);
        encoded.extend_from_slice(buffer);
        encoded
    }

    /// The sidecar's drive channel over a [`DriveRedirectBackend`] serving `dir`,
    /// taken through the RDPDR initialization a server runs (Server Announce,
    /// Client ID Confirm, User Logged On, then the Device Announce Response
    /// accepting the drive). ironrdp-rdpdr 0.9 ignores a drive IRP for a device it
    /// has not announced yet (MS-RDPEFS 3.1.5.2), so the drive tests start here.
    fn announced_drive_rdpdr(dir: &std::path::Path) -> Rdpdr {
        use ironrdp_rdpdr::pdu::efs::{
            NtStatus, ServerDeviceAnnounceResponse, VersionAndIdPdu, VersionAndIdPduKind,
            VERSION_MINOR_12,
        };
        use ironrdp_rdpdr::pdu::RdpdrPdu;
        use ironrdp_svc::SvcProcessor;

        let root = std::fs::canonicalize(dir).expect("canonical root");
        let mut rdpdr = Rdpdr::new(
            Box::new(DriveRedirectBackend::new(root)),
            CLIENT_NAME.to_string(),
        )
        .with_drives(Some(vec![(DRIVE_DEVICE_ID, "share".to_string())]));
        let version = |kind| {
            ironrdp_core::encode_vec(&RdpdrPdu::VersionAndIdPdu(VersionAndIdPdu {
                version_major: 1,
                version_minor: VERSION_MINOR_12,
                client_id: 0x1234,
                kind,
            }))
            .expect("encode the version PDU")
        };
        rdpdr
            .process(&version(VersionAndIdPduKind::ServerAnnounceRequest))
            .expect("server announce");
        rdpdr
            .process(&version(VersionAndIdPduKind::ServerClientIdConfirm))
            .expect("client ID confirm");
        let announced = rdpdr
            .process(&ironrdp_core::encode_vec(&RdpdrPdu::UserLoggedon).expect("encode"))
            .expect("user logged on");
        assert_eq!(announced.len(), 1, "the drive is announced after the logon");
        let accepted = ironrdp_core::encode_vec(&RdpdrPdu::ServerDeviceAnnounceResponse(
            ServerDeviceAnnounceResponse {
                device_id: DRIVE_DEVICE_ID,
                result_code: NtStatus::SUCCESS,
            },
        ))
        .expect("encode the device announce response");
        rdpdr.process(&accepted).expect("device announce response");
        rdpdr
    }

    /// (DeviceId, CompletionId, IoStatus) of an encoded DR_DEVICE_IOCOMPLETION.
    fn completion_header(message: &ironrdp_svc::SvcMessage) -> (Vec<u8>, u32, u32, u32) {
        let encoded = message
            .encode_unframed_pdu()
            .expect("encode the completion");
        let word = |at: usize| u32::from_le_bytes(encoded[at..at + 4].try_into().expect("u32"));
        assert_eq!(
            &encoded[..4],
            &[0x72, 0x44, 0x43, 0x49],
            "DEVICE_IOCOMPLETION"
        );
        let (device_id, completion_id, io_status) = (word(4), word(8), word(12));
        (encoded, device_id, completion_id, io_status)
    }

    /// A Windows host changing the shared folder's volume label sends
    /// IRP_MJ_SET_VOLUME_INFORMATION, which neither ironrdp-rdpdr nor the drive
    /// backend implements. It used to be a decode error that ended the whole session
    /// (#5118); now the sidecar's drive channel answers STATUS_NOT_SUPPORTED and the
    /// next request is still served by the real drive backend.
    #[test]
    fn unsupported_drive_irp_is_completed_and_the_channel_keeps_serving() {
        use ironrdp_rdpdr::pdu::efs::{MajorFunction, NtStatus};
        use ironrdp_svc::SvcProcessor;

        let dir = tempfile::tempdir().expect("temp dir");
        let mut rdpdr = announced_drive_rdpdr(dir.path());

        // FileFsLabelInformation: VolumeLabelLength 4, VolumeLabel "LB"
        let label = [4, 0, 0, 0, b'L', 0, b'B', 0];
        let request = drive_information_request(MajorFunction::SetVolumeInformation, 2, &label);
        let responses = rdpdr
            .process(&request)
            .expect("a set volume information request does not end the session");
        assert_eq!(responses.len(), 1);
        let (encoded, device_id, completion_id, io_status) = completion_header(&responses[0]);
        assert_eq!(device_id, DRIVE_DEVICE_ID);
        assert_eq!(completion_id, 9);
        assert_eq!(NtStatus::from(io_status), NtStatus::NOT_SUPPORTED);
        assert_eq!(encoded.len(), 20);
        assert_eq!(
            &encoded[16..20],
            &8u32.to_le_bytes(),
            "Length echoes the request"
        );

        // FileFsSizeInformation is supported and reaches DriveRedirectBackend.
        let request = drive_information_request(MajorFunction::QueryVolumeInformation, 3, &[]);
        let responses = rdpdr.process(&request).expect("the channel still serves");
        assert_eq!(responses.len(), 1);
        let (_, device_id, _, io_status) = completion_header(&responses[0]);
        assert_eq!(device_id, DRIVE_DEVICE_ID);
        assert_eq!(NtStatus::from(io_status), NtStatus::SUCCESS);
    }

    /// A Windows host flushing a file (`FlushFileBuffers`) or reading or writing its
    /// ACL on the shared folder sends IRP_MJ_FLUSH_BUFFERS / IRP_MJ_QUERY_SECURITY /
    /// IRP_MJ_SET_SECURITY, which ironrdp-rdpdr 0.7.0 did not know: the request failed
    /// to decode and ended the whole session (#5124). Now flush reaches the drive
    /// backend, the drive backend answers the security requests STATUS_NOT_SUPPORTED,
    /// and the vendored fork answers any other MajorFunction STATUS_UNSUCCESSFUL
    /// (upstream 0.9.0 still fails to decode it), and the channel keeps serving.
    #[test]
    fn unknown_major_function_irp_is_completed_and_the_channel_keeps_serving() {
        use ironrdp_rdpdr::pdu::efs::NtStatus;
        use ironrdp_svc::SvcProcessor;

        let raw_request = |major: u32, body: &[u8]| {
            let mut encoded = vec![0x72, 0x44, 0x52, 0x49]; // DEVICE_IOREQUEST
            for field in [DRIVE_DEVICE_ID, 0, 9, major, 0] {
                encoded.extend_from_slice(&field.to_le_bytes());
            }
            encoded.extend_from_slice(body);
            encoded
        };

        let dir = tempfile::tempdir().expect("temp dir");
        let mut rdpdr = announced_drive_rdpdr(dir.path());

        let mut set_security = Vec::new();
        set_security.extend_from_slice(&4u32.to_le_bytes()); // DACL
        set_security.extend_from_slice(&8u32.to_le_bytes()); // Length
        set_security.extend_from_slice(&[0; 24]);
        set_security.extend_from_slice(&[1; 8]);
        let cases: [(u32, Vec<u8>, NtStatus, usize); 4] = [
            // Flush of a handle the backend never opened: the backend answers.
            (0x09, Vec::new(), NtStatus::UNSUCCESSFUL, 16),
            (
                0x14,
                7u32.to_le_bytes().to_vec(),
                NtStatus::NOT_SUPPORTED,
                20,
            ),
            (0x15, set_security, NtStatus::NOT_SUPPORTED, 20),
            (0x42, Vec::new(), NtStatus::UNSUCCESSFUL, 16),
        ];
        for (major, body, status, len) in cases {
            let responses = rdpdr
                .process(&raw_request(major, &body))
                .unwrap_or_else(|e| panic!("MajorFunction {major:#x} ended the session: {e}"));
            assert_eq!(responses.len(), 1, "MajorFunction {major:#x}");
            let (encoded, device_id, completion_id, io_status) = completion_header(&responses[0]);
            assert_eq!(device_id, DRIVE_DEVICE_ID);
            assert_eq!(completion_id, 9);
            assert_eq!(
                NtStatus::from(io_status),
                status,
                "MajorFunction {major:#x}"
            );
            assert_eq!(encoded.len(), len, "MajorFunction {major:#x}");
        }

        // FileFsSizeInformation is supported and reaches DriveRedirectBackend.
        let request = drive_information_request(
            ironrdp_rdpdr::pdu::efs::MajorFunction::QueryVolumeInformation,
            3,
            &[],
        );
        let responses = rdpdr.process(&request).expect("the channel still serves");
        assert_eq!(responses.len(), 1);
        let (_, _, _, io_status) = completion_header(&responses[0]);
        assert_eq!(NtStatus::from(io_status), NtStatus::SUCCESS);
    }

    /// The exact frame xrdp 0.10 sends after `require_credentials` rejects a
    /// wrong password (captured against the `rdp-server` fixture, #3612).
    #[test]
    fn xrdp_disconnect_ultimatum_is_recognised() {
        let frame = [0x03, 0x00, 0x00, 0x09, 0x02, 0xf0, 0x80, 0x21, 0x80];
        assert_eq!(
            disconnect_ultimatum_reason(ironrdp_pdu::Action::X224, &frame),
            Some(ironrdp_pdu::mcs::DisconnectReason::UserRequested)
        );
        assert_eq!(
            disconnect_ultimatum_reason(ironrdp_pdu::Action::FastPath, &frame),
            None
        );
    }

    #[test]
    fn other_x224_frames_are_not_a_disconnect_ultimatum() {
        // An MCS Send Data Indication header (truncated) and garbage.
        let sdi = [
            0x03, 0x00, 0x00, 0x0c, 0x02, 0xf0, 0x80, 0x68, 0x00, 0x01, 0x03, 0xeb,
        ];
        assert_eq!(
            disconnect_ultimatum_reason(ironrdp_pdu::Action::X224, &sdi),
            None
        );
        assert_eq!(
            disconnect_ultimatum_reason(ironrdp_pdu::Action::X224, &[0x03]),
            None
        );
    }

    /// Each option offers exactly what it promises (#7108): NLA offers only
    /// CredSSP, so a TLS-only server refuses instead of downgrading; the removed
    /// legacy value reads as Auto.
    #[test]
    fn security_flags_map_modes() {
        assert_eq!(security_flags(SecurityMode::Auto), (true, true));
        assert_eq!(security_flags(SecurityMode::Nla), (false, true));
        assert_eq!(security_flags(SecurityMode::Tls), (true, false));
        assert_eq!(
            security_flags(SecurityMode::from_value("rdp")),
            (true, true)
        );
    }

    #[test]
    fn connector_config_reflects_settings() {
        let cfg = RdpConfig {
            host: "h".to_string(),
            username: "user".to_string(),
            password: "pw".to_string(),
            domain: "CORP".to_string(),
            security_mode: "nla".to_string(),
            color_depth: "16".to_string(),
            resolution_mode: "fixed".to_string(),
            width: Some(1024),
            height: Some(768),
            ..Default::default()
        };
        let conn = build_connector_config(&cfg).unwrap();
        // NLA offers CredSSP only (#7108), and never Standard RDP Security.
        assert!(!conn.enable_tls);
        assert!(conn.enable_credssp);
        assert!(!conn.enable_standard_rdp_security);
        assert_eq!(conn.domain.as_deref(), Some("CORP"));
        assert_eq!(conn.desktop_size.width, 1024);
        assert_eq!(conn.desktop_size.height, 768);
        assert_eq!(conn.bitmap.as_ref().unwrap().color_depth, 16);
        assert!(matches!(
            conn.credentials,
            Credentials::UsernamePassword { .. }
        ));
    }

    #[test]
    fn connector_config_requests_autologon_only_with_a_password() {
        let with_password = RdpConfig {
            host: "h".to_string(),
            username: "user".to_string(),
            password: "pw".to_string(),
            security_mode: "tls".to_string(),
            ..Default::default()
        };
        assert!(build_connector_config(&with_password).unwrap().autologon);

        let without_password = RdpConfig {
            host: "h".to_string(),
            username: "user".to_string(),
            ..Default::default()
        };
        assert!(!build_connector_config(&without_password).unwrap().autologon);
    }

    #[test]
    fn connector_config_sets_the_ironrdp_0_13_fields_explicitly() {
        let base = RdpConfig {
            host: "h".to_string(),
            username: "user".to_string(),
            ..Default::default()
        };
        let conn = build_connector_config(&base).unwrap();
        // Audio stays off unless the connection opts in (#1764).
        assert_eq!(conn.audio_playback_mode(), AudioPlaybackMode::Disabled);
        // The values the connector used before they became configurable (#5139).
        assert_eq!(conn.rdp_version, RdpVersion::V5_PLUS);
        assert!(!conn.bitmap.as_ref().unwrap().drawing_orders);

        let with_audio = RdpConfig {
            audio_redirection: true,
            ..base
        };
        let conn = build_connector_config(&with_audio).unwrap();
        assert_eq!(conn.audio_playback_mode(), AudioPlaybackMode::Client);
    }

    #[test]
    fn connector_config_passes_24_bit_color_through() {
        let cfg = RdpConfig {
            host: "h".to_string(),
            color_depth: "24".to_string(),
            ..Default::default()
        };
        let conn = build_connector_config(&cfg).unwrap();
        assert_eq!(conn.bitmap.as_ref().unwrap().color_depth, 24);
    }

    #[test]
    fn connector_config_sends_the_client_display_scale() {
        // #6928: a Retina tab asks for 200 %, with the nearest device scale.
        let cfg = RdpConfig {
            host: "h".to_string(),
            desktop_scale_percent: Some(200),
            ..Default::default()
        };
        let conn = build_connector_config(&cfg).unwrap();
        assert_eq!(conn.desktop_scale_factor, 200);
        assert_eq!(conn.device_scale_factor, Some(180));

        let unscaled = build_connector_config(&RdpConfig {
            host: "h".to_string(),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(unscaled.desktop_scale_factor, 0);
        assert_eq!(unscaled.device_scale_factor, None);
    }

    #[test]
    fn a_scaled_resize_carries_the_clamped_display_scale() {
        // #6928: the scale rides the Display Control layout; one out of RDP's
        // range is dropped (below 100 %) or capped (above 500 %).
        assert_eq!(
            size_request(2401, 1600, Some(200)),
            LayoutRequest::Size {
                width: 2400,
                height: 1600,
                scale: Some(200),
            }
        );
        assert_eq!(
            size_request(1280, 800, Some(50)),
            LayoutRequest::Size {
                width: 1280,
                height: 800,
                scale: None,
            }
        );
        assert_eq!(
            size_request(1280, 800, Some(800)),
            LayoutRequest::Size {
                width: 1280,
                height: 800,
                scale: Some(500),
            }
        );
    }

    #[test]
    fn connector_config_dynamic_mode_requests_default_size() {
        // Dynamic mode ignores stale width/height left in the settings: the
        // canvas drives the size via Match Window resizes instead.
        let cfg = RdpConfig {
            host: "h".to_string(),
            resolution_mode: "dynamic".to_string(),
            width: Some(1920),
            height: Some(1080),
            ..Default::default()
        };
        let conn = build_connector_config(&cfg).unwrap();
        assert_eq!(
            (conn.desktop_size.width, conn.desktop_size.height),
            (1280, 800)
        );
    }

    #[test]
    fn connector_config_fixed_mode_normalizes_size() {
        let cfg = RdpConfig {
            host: "h".to_string(),
            resolution_mode: "fixed".to_string(),
            width: Some(1367),
            height: Some(9000),
            ..Default::default()
        };
        let conn = build_connector_config(&cfg).unwrap();
        assert_eq!(
            (conn.desktop_size.width, conn.desktop_size.height),
            (1366, 8192)
        );
    }

    #[test]
    fn connector_config_defaults_color_depth_to_32() {
        let cfg = RdpConfig {
            host: "h".to_string(),
            color_depth: "8".to_string(),
            ..Default::default()
        };
        let conn = build_connector_config(&cfg).unwrap();
        assert_eq!(conn.bitmap.as_ref().unwrap().color_depth, 32);
        assert!(conn.domain.is_none());
    }

    #[test]
    fn resize_dimensions_are_clamped_to_displaycontrol_range() {
        // The resize handler runs requested pixels through
        // `adjust_display_size` before encoding a Display Control monitor
        // layout. MS-RDPEDISP requires an even width and both dimensions within
        // 200..=8192; an out-of-range or odd value would make the server reject
        // the resize, so this guards the exact values we put on the wire.
        assert_eq!(
            MonitorLayoutEntry::adjust_display_size(1920, 1080),
            (1920, 1080)
        );
        // Odd width rounds down to even.
        assert_eq!(
            MonitorLayoutEntry::adjust_display_size(1367, 769),
            (1366, 769)
        );
        // Below the minimum clamps up to 200.
        assert_eq!(MonitorLayoutEntry::adjust_display_size(10, 10), (200, 200));
        // Above the maximum clamps down to 8192.
        assert_eq!(
            MonitorLayoutEntry::adjust_display_size(10000, 9000),
            (8192, 8192)
        );
    }

    #[test]
    fn crop_rect_extracts_region() {
        let image = DecodedImage::new(PixelFormat::RgbA32, 4, 4);
        let rect = crop_rect(&image, 0, 0, 1, 1).unwrap();
        assert_eq!(rect.width, 2);
        assert_eq!(rect.height, 2);
        assert!(rect.is_well_formed());
        assert!(crop_rect(&image, 10, 10, 12, 12).is_none());
        assert!(crop_rect(&image, 2, 2, 1, 1).is_none());
    }

    #[test]
    fn crop_rect_clamps_to_bounds() {
        let image = DecodedImage::new(PixelFormat::RgbA32, 4, 4);
        let rect = crop_rect(&image, 2, 2, 100, 100).unwrap();
        assert_eq!((rect.x, rect.y, rect.width, rect.height), (2, 2, 2, 2));
        assert!(rect.is_well_formed());
    }

    /// The cert prompt must reach the host and an `accept` decision must let the
    /// connect proceed — proven over an in-memory loopback standing in for stdio.
    #[tokio::test]
    async fn cert_prompt_accept_proceeds() {
        let (mut host_out, mut sidecar_in) = tokio::io::duplex(64 * 1024);
        let (mut sidecar_out, mut host_in) = tokio::io::duplex(64 * 1024);

        let sidecar = tokio::spawn(async move {
            prompt_cert_decision(
                &mut MessageReader::new(&mut sidecar_in),
                &mut sidecar_out,
                CertPromptRequest {
                    fingerprint: "sha256:AA:BB",
                    subject: Some("CN=host.example".to_string()),
                    issuer: Some("CN=Acme CA".to_string()),
                    host: Some("rdsh2.example.com".to_string()),
                    via: Some(crate::redirect::Via {
                        from: "broker.example.com".to_string(),
                        hop: 2,
                    }),
                },
            )
            .await
        });

        // Host reads the prompt, then replies "accept". The best-effort
        // subject/issuer context (#1783) must ride along with the fingerprint.
        let prompt = read_message::<_, SidecarMessage>(&mut host_in)
            .await
            .unwrap();
        assert!(matches!(
            prompt,
            SidecarMessage::CertPrompt {
                fingerprint, subject, issuer, host, redirected_from, redirect_hop,
            }
                if fingerprint == "sha256:AA:BB"
                    && host.as_deref() == Some("rdsh2.example.com")
                    && redirected_from.as_deref() == Some("broker.example.com")
                    && redirect_hop == Some(2)
                    && subject.as_deref() == Some("CN=host.example")
                    && issuer.as_deref() == Some("CN=Acme CA")
        ));
        write_message(
            &mut host_out,
            &HostMessage::CertDecision {
                accept: true,
                remember: true,
            },
        )
        .await
        .unwrap();

        sidecar
            .await
            .unwrap()
            .expect("accept must let the connect proceed");
    }

    /// A `reject` decision must abort the connect.
    #[tokio::test]
    async fn cert_prompt_reject_aborts() {
        let (mut host_out, mut sidecar_in) = tokio::io::duplex(64 * 1024);
        let (mut sidecar_out, mut host_in) = tokio::io::duplex(64 * 1024);

        let sidecar = tokio::spawn(async move {
            prompt_cert_decision(
                &mut MessageReader::new(&mut sidecar_in),
                &mut sidecar_out,
                CertPromptRequest {
                    fingerprint: "sha256:CC",
                    subject: None,
                    issuer: None,
                    host: None,
                    via: None,
                },
            )
            .await
        });

        let _ = read_message::<_, SidecarMessage>(&mut host_in)
            .await
            .unwrap();
        write_message(
            &mut host_out,
            &HostMessage::CertDecision {
                accept: false,
                remember: false,
            },
        )
        .await
        .unwrap();

        let err = sidecar.await.unwrap().expect_err("reject must abort");
        assert!(err.to_string().contains("rejected"), "err: {err}");
        // A typed rejection, never a bare connect failure (#6590).
        assert_eq!(
            failure::classify(&err),
            SidecarFailureKind::CertificateRejected
        );
    }

    /// Input/resize messages the host queued before deciding are discarded; the
    /// wait continues until the real decision arrives.
    #[tokio::test]
    async fn cert_prompt_ignores_premature_input_then_accepts() {
        let (mut host_out, mut sidecar_in) = tokio::io::duplex(64 * 1024);
        let (mut sidecar_out, mut host_in) = tokio::io::duplex(64 * 1024);

        let sidecar = tokio::spawn(async move {
            prompt_cert_decision(
                &mut MessageReader::new(&mut sidecar_in),
                &mut sidecar_out,
                CertPromptRequest {
                    fingerprint: "sha256:DD",
                    subject: None,
                    issuer: None,
                    host: None,
                    via: None,
                },
            )
            .await
        });

        let _ = read_message::<_, SidecarMessage>(&mut host_in)
            .await
            .unwrap();
        // A stray pointer event from the live canvas, then the decision.
        write_message(
            &mut host_out,
            &HostMessage::Input(InputEvent::Pointer {
                x: 1,
                y: 2,
                buttons: 0,
            }),
        )
        .await
        .unwrap();
        write_message(
            &mut host_out,
            &HostMessage::CertDecision {
                accept: true,
                remember: false,
            },
        )
        .await
        .unwrap();

        sidecar
            .await
            .unwrap()
            .expect("stray input must be skipped, then accept proceeds");
    }

    #[test]
    fn desktop_size_within_shared_bound_is_accepted() {
        assert!(check_desktop_size(1024, 768).is_ok());
        let max = MAX_FRAMEBUFFER_DIMENSION as u16;
        assert!(check_desktop_size(max, max).is_ok());
    }

    #[test]
    fn hostile_desktop_size_is_refused_before_allocation() {
        let over = MAX_FRAMEBUFFER_DIMENSION as u16 + 1;
        for (w, h) in [
            (over, 768),
            (1024, over),
            (u16::MAX, u16::MAX),
            (0, 768),
            (1024, 0),
        ] {
            assert!(check_desktop_size(w, h).is_err(), "{w}x{h} must be refused");
        }
    }

    // ── Deactivate All + Deactivation-Reactivation Sequence (#3611) ──────

    /// MCS channel ids used by the scripted-server tests below.
    pub(super) const TEST_IO_CHANNEL: u16 = 1003;
    pub(super) const TEST_USER_CHANNEL: u16 = 1007;
    /// MCS user id a server sends from (the MCS server channel id).
    const TEST_SERVER_CHANNEL: u16 = 1002;

    /// xrdp's Server Deactivate All PDU: the bare 6-byte Share Control Header —
    /// `shareID`, `lengthSourceDescriptor` and `sourceDescriptor` omitted
    /// (`xrdp_rdp_send_deactivate`, xrdp 0.10).
    const XRDP_SHORT_DEACTIVATE_ALL: [u8; 6] = [
        0x06, 0x00, // totalLength = 6
        0x16, 0x00, // pduType = PDUTYPE_DEACTIVATEALLPDU | TS_PROTOCOL_VERSION
        0xEA, 0x03, // pduSource = 1002
    ];

    /// The full MS-RDPBCGR 2.2.3.1 form: header + shareID + a 1-byte source
    /// descriptor with its 2-byte length.
    const FULL_DEACTIVATE_ALL: [u8; 13] = [
        0x0D, 0x00, // totalLength = 13
        0x16, 0x00, // pduType
        0xEA, 0x03, // pduSource
        0xDD, 0xCC, 0xBB, 0xAA, // shareID
        0x01, 0x00, // lengthSourceDescriptor = 1
        0x00, // sourceDescriptor
    ];

    /// Wrap `user_data` (a Share Control PDU) the way a server sends it on the
    /// IO channel: TPKT + X.224 Data + MCS Send Data Indication.
    fn server_io_frame(user_data: Vec<u8>) -> Vec<u8> {
        use ironrdp_pdu::mcs::SendDataIndication;
        use ironrdp_pdu::x224::X224;
        ironrdp_core::encode_vec(&X224(SendDataIndication {
            initiator_id: TEST_SERVER_CHANNEL,
            channel_id: TEST_IO_CHANNEL,
            user_data: std::borrow::Cow::Owned(user_data),
        }))
        .unwrap()
    }

    fn server_share_control(share_id: u32, pdu: ShareControlPdu) -> Vec<u8> {
        server_io_frame(
            ironrdp_core::encode_vec(&ShareControlHeader {
                share_control_pdu: pdu,
                pdu_source: TEST_SERVER_CHANNEL,
                share_id,
            })
            .unwrap(),
        )
    }

    fn server_share_data(share_id: u32, pdu: ShareDataPdu) -> Vec<u8> {
        use ironrdp_pdu::rdp::client_info::CompressionType;
        use ironrdp_pdu::rdp::headers::{CompressionFlags, ShareDataHeader, StreamPriority};
        server_share_control(
            share_id,
            ShareControlPdu::Data(ShareDataHeader {
                share_data_pdu: pdu,
                stream_priority: StreamPriority::Medium,
                compression_flags: CompressionFlags::empty(),
                compression_type: CompressionType::K8,
            }),
        )
    }

    pub(super) fn test_active_stage(share_id: u32) -> ActiveStage {
        ActiveStageBuilder {
            static_channels: ironrdp_svc::StaticChannelSet::new(),
            user_channel_id: TEST_USER_CHANNEL,
            io_channel_id: TEST_IO_CHANNEL,
            message_channel_id: None,
            share_id,
            compression_type: None,
            enable_server_pointer: true,
            pointer_software_rendering: true,
        }
        .build()
    }

    pub(super) fn test_connector_config() -> ConnectorConfig {
        build_connector_config(&RdpConfig {
            host: "h".to_string(),
            username: "user".to_string(),
            password: "pw".to_string(),
            security_mode: "tls".to_string(),
            ..Default::default()
        })
        .unwrap()
    }

    #[test]
    fn short_deactivate_all_header_decodes_with_share_id_zero() {
        // ironrdp-pdu 0.9.0 failed this with
        // `NotEnoughBytes { received: 6, expected: 10 }`; fixed upstream in 0.10.0
        // (`d4b728a1d40b`), which the vendored 0.9.0 fork carried (#3611).
        let header: ShareControlHeader =
            ironrdp_core::decode(&XRDP_SHORT_DEACTIVATE_ALL).expect("xrdp's 6-byte PDU");
        assert!(matches!(
            header.share_control_pdu,
            ShareControlPdu::ServerDeactivateAll(_)
        ));
        assert_eq!(header.share_id, 0);
        assert_eq!(header.pdu_source, TEST_SERVER_CHANNEL);
    }

    #[test]
    fn full_deactivate_all_header_decodes_with_its_share_id() {
        let header: ShareControlHeader =
            ironrdp_core::decode(&FULL_DEACTIVATE_ALL).expect("full-form PDU");
        assert!(matches!(
            header.share_control_pdu,
            ShareControlPdu::ServerDeactivateAll(_)
        ));
        assert_eq!(header.share_id, 0xAABB_CCDD);
    }

    #[test]
    fn deactivate_all_with_share_id_but_no_source_descriptor_decodes() {
        // shareID present, the optional length/descriptor pair absent.
        let header: ShareControlHeader =
            ironrdp_core::decode(&FULL_DEACTIVATE_ALL[..10]).expect("10-byte PDU");
        assert!(matches!(
            header.share_control_pdu,
            ShareControlPdu::ServerDeactivateAll(_)
        ));
        assert_eq!(header.share_id, 0xAABB_CCDD);
    }

    #[test]
    fn truncated_share_control_header_is_still_rejected() {
        for len in 0..6 {
            assert!(
                ironrdp_core::decode::<ShareControlHeader>(&XRDP_SHORT_DEACTIVATE_ALL[..len])
                    .is_err(),
                "a {len}-byte Share Control Header must not decode"
            );
        }
    }

    #[tokio::test]
    async fn short_deactivate_all_on_the_io_channel_asks_for_reactivation() {
        for pdu in [&XRDP_SHORT_DEACTIVATE_ALL[..], &FULL_DEACTIVATE_ALL[..]] {
            let mut stage = test_active_stage(0x0001_03EA);
            let mut image = DecodedImage::new(PixelFormat::RgbA32, 1280, 800);
            let outputs = stage
                .process(
                    &mut image,
                    ironrdp_pdu::Action::X224,
                    &server_io_frame(pdu.to_vec()),
                    None,
                )
                .expect("a Deactivate All PDU must not be a session error");
            assert!(
                outputs
                    .iter()
                    .any(|o| matches!(o, ActiveStageOutput::DeactivateAll)),
                "expected DeactivateAll output"
            );

            let (transport, _peer) = tokio::io::duplex(1024);
            let mut transport = TokioFramed::new(transport);
            let mut ipc_out = Vec::new();
            let mut cursor = (0, 0);
            let flow = handle_outputs(
                outputs,
                &stage,
                &image,
                &mut transport,
                &mut ipc_out,
                &mut cursor,
            )
            .await;
            assert!(matches!(flow, Flow::Reactivate));
        }
    }

    /// The ironrdp-session 0.12/0.13 outputs (#5117) are each handled on purpose:
    /// a mid-session Server Redirection ends the session for the caller to follow, a
    /// multitransport request is declined on the wire, and the informational
    /// ones (including the auto-reconnect cookie, a credential) are consumed
    /// without ending the session.
    #[tokio::test]
    async fn new_session_outputs_are_handled_explicitly() {
        use ironrdp_pdu::rdp::headers::{BasicSecurityHeader, BasicSecurityHeaderFlags};
        use ironrdp_pdu::rdp::multitransport::{MultitransportRequestPdu, RequestedProtocol};
        use ironrdp_pdu::rdp::server_redirection::ServerRedirectionPdu;
        use ironrdp_pdu::rdp::session_info::ServerAutoReconnect;
        use tokio::io::AsyncReadExt as _;

        // A multitransport request arrives on the MCS message channel, so the
        // session negotiated one.
        let stage = ActiveStageBuilder {
            static_channels: ironrdp_svc::StaticChannelSet::new(),
            user_channel_id: TEST_USER_CHANNEL,
            io_channel_id: TEST_IO_CHANNEL,
            message_channel_id: Some(TEST_IO_CHANNEL + 1),
            share_id: 0x0001_03EA,
            compression_type: None,
            enable_server_pointer: true,
            pointer_software_rendering: true,
        }
        .build();
        let image = DecodedImage::new(PixelFormat::RgbA32, 1280, 800);
        let (transport, mut peer) = tokio::io::duplex(4096);
        let mut transport = TokioFramed::new(transport);
        let mut ipc_out = Vec::new();
        let mut cursor = (0, 0);

        let informational = vec![
            ActiveStageOutput::SaveSessionInfo {
                logon_complete: true,
            },
            ActiveStageOutput::SessionId(3),
            ActiveStageOutput::AutoReconnectCookie(ServerAutoReconnect {
                logon_id: 3,
                random_bits: [0x5A; 16],
            }),
            ActiveStageOutput::AutoReconnectFailed,
            ActiveStageOutput::MonitorLayout(Vec::new()),
            ActiveStageOutput::WindowingOrders(Vec::new()),
            ActiveStageOutput::WindowSurfaceUpdates(Vec::new()),
        ];
        let flow = handle_outputs(
            informational,
            &stage,
            &image,
            &mut transport,
            &mut ipc_out,
            &mut cursor,
        )
        .await;
        assert!(matches!(flow, Flow::Continue));
        assert!(ipc_out.is_empty(), "nothing reaches the desktop");

        let request = ActiveStageOutput::MultitransportRequest(MultitransportRequestPdu {
            security_header: BasicSecurityHeader {
                flags: BasicSecurityHeaderFlags::TRANSPORT_REQ,
            },
            request_id: 0x77,
            requested_protocol: RequestedProtocol::UdpFecR,
            security_cookie: [0x11; 16],
        });
        let flow = handle_outputs(
            vec![request],
            &stage,
            &image,
            &mut transport,
            &mut ipc_out,
            &mut cursor,
        )
        .await;
        assert!(matches!(flow, Flow::Continue));
        let mut decline = vec![0; 4096];
        let len = tokio::time::timeout(std::time::Duration::from_secs(1), peer.read(&mut decline))
            .await
            .expect("the decline is written")
            .expect("read the decline");
        let decline = &decline[..len];
        // ... | requestId (u32) | hrResponse (u32): E_ABORT = 0x80004004
        assert!(len > 8, "an X.224 frame carrying the response");
        assert_eq!(
            &decline[len - 8..len - 4],
            &0x77u32.to_le_bytes(),
            "requestId"
        );
        assert_eq!(
            &decline[len - 4..],
            &0x8000_4004u32.to_le_bytes(),
            "E_ABORT"
        );

        let redirection = ActiveStageOutput::ServerRedirection(Box::new(ServerRedirectionPdu {
            session_id: 9,
            target_fqdn: Some("rdsh2.example.com".to_owned()),
            password: Some(b"cookie".to_vec()),
            ..ServerRedirectionPdu::default()
        }));
        let flow = handle_outputs(
            vec![redirection],
            &stage,
            &image,
            &mut transport,
            &mut ipc_out,
            &mut cursor,
        )
        .await;
        let Flow::Redirected(redirected) = flow else {
            panic!("a Server Redirection must end the session");
        };
        // Handed on whole, for the caller to follow (#5137).
        assert_eq!(redirected.target_fqdn.as_deref(), Some("rdsh2.example.com"));
        assert_eq!(redirected.session_id, 9);
    }

    /// Script the server half of a Deactivation-Reactivation Sequence: a Demand
    /// Active for the new desktop size under a new share id, then the
    /// finalization PDUs (Synchronize, Cooperate, Granted Control, Font Map).
    /// `interleaved` is written after the Demand Active and after each
    /// finalization PDU, as a server's channel traffic can be (#4845).
    /// `input_flags` adds an Input Capability Set (#5138).
    fn scripted_reactivation(
        share_id: u32,
        width: u16,
        height: u16,
        interleaved: &[u8],
        input_flags: Option<ironrdp_pdu::rdp::capability_sets::InputFlags>,
    ) -> Vec<u8> {
        use ironrdp_pdu::rdp::capability_sets::{
            Bitmap, BitmapDrawingFlags, CapabilitySet, DemandActive, Input, ServerDemandActive,
        };

        let mut capability_sets = vec![CapabilitySet::Bitmap(Bitmap {
            pref_bits_per_pix: 32,
            desktop_width: width,
            desktop_height: height,
            desktop_resize_flag: true,
            drawing_flags: BitmapDrawingFlags::empty(),
        })];
        if let Some(input_flags) = input_flags {
            capability_sets.push(CapabilitySet::Input(Input {
                input_flags,
                // The host's layout, so a server that follows the client layout types
                // what the keyboard shows (#6929); 0 = unknown.
                keyboard_layout: crate::keyboard_layout::host_keyboard_layout(),
                keyboard_type: None,
                keyboard_subtype: 0,
                keyboard_function_key: 0,
                keyboard_ime_filename: String::new(),
            }));
        }
        use ironrdp_pdu::rdp::finalization_messages::{
            ControlAction, ControlPdu, FontPdu, SynchronizePdu,
        };

        let demand_active = ShareControlPdu::ServerDemandActive(ServerDemandActive {
            pdu: DemandActive {
                source_descriptor: "RDP".to_string(),
                capability_sets,
            },
        });
        let mut script = server_share_control(share_id, demand_active);
        script.extend_from_slice(interleaved);
        for pdu in [
            ShareDataPdu::Synchronize(SynchronizePdu {
                target_user_id: TEST_USER_CHANNEL,
            }),
            ShareDataPdu::Control(ControlPdu {
                action: ControlAction::Cooperate,
                grant_id: 0,
                control_id: 0,
            }),
            ShareDataPdu::Control(ControlPdu {
                action: ControlAction::GrantedControl,
                grant_id: TEST_USER_CHANNEL,
                control_id: u32::from(TEST_SERVER_CHANNEL),
            }),
            ShareDataPdu::FontMap(FontPdu::default()),
        ] {
            script.extend(server_share_data(share_id, pdu));
            script.extend_from_slice(interleaved);
        }
        script
    }

    #[tokio::test]
    async fn reactivation_adopts_the_servers_new_desktop_size() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let (client, mut server) = tokio::io::duplex(64 * 1024);
        let script = scripted_reactivation(0x0002_03EA, 1100, 700, &[], None);
        let server_task = tokio::spawn(async move {
            server.write_all(&script).await.unwrap();
            // Collect what the client sends back (Confirm Active + finalization).
            let mut sent = Vec::new();
            let _ = server.read_to_end(&mut sent).await;
            sent
        });

        let mut stage = test_active_stage(0x0001_03EA);
        let mut image = DecodedImage::new(PixelFormat::RgbA32, 1280, 800);
        let framed = reactivate(
            TokioFramed::new(client),
            test_connector_config(),
            &mut stage,
            &mut image,
            TEST_IO_CHANNEL,
            TEST_USER_CHANNEL,
        )
        .await
        .expect("the reactivation sequence must complete");

        assert_eq!((image.width(), image.height()), (1100, 700));

        // The client must have answered the Demand Active with a Confirm Active
        // under the server's new share id, advertising the new desktop size.
        drop(framed);
        let sent = server_task.await.unwrap();
        let first_len = ironrdp_pdu::find_size(&sent).unwrap().unwrap().length;
        let request: ironrdp_pdu::x224::X224<ironrdp_pdu::mcs::SendDataRequest<'_>> =
            ironrdp_core::decode(&sent[..first_len]).unwrap();
        assert_eq!(request.0.channel_id, TEST_IO_CHANNEL);
        let header: ShareControlHeader = ironrdp_core::decode(&request.0.user_data).unwrap();
        assert_eq!(header.share_id, 0x0002_03EA);
        let ShareControlPdu::ClientConfirmActive(confirm) = header.share_control_pdu else {
            panic!("expected a Client Confirm Active PDU");
        };
        let bitmap = confirm
            .pdu
            .capability_sets
            .iter()
            .find_map(|c| match c {
                ironrdp_pdu::rdp::capability_sets::CapabilitySet::Bitmap(b) => Some(b),
                _ => None,
            })
            .expect("Confirm Active carries a Bitmap capability set");
        assert_eq!((bitmap.desktop_width, bitmap.desktop_height), (1100, 700));

        // The rebuilt stage decodes the next short Deactivate All just the same,
        // so a second resize reactivates again.
        let outputs = stage
            .process(
                &mut image,
                ironrdp_pdu::Action::X224,
                &server_io_frame(XRDP_SHORT_DEACTIVATE_ALL.to_vec()),
                None,
            )
            .unwrap();
        assert!(outputs
            .iter()
            .any(|o| matches!(o, ActiveStageOutput::DeactivateAll)));
    }

    /// xrdp keeps its virtual channels (CLIPRDR, drdynvc) and fast-path output
    /// flowing while it reactivates after an early resize. Those PDUs are not
    /// part of the sequence; decoding one as a Share Control PDU ended the
    /// session with "invalid pdu type" (#4845).
    #[tokio::test]
    async fn reactivation_tolerates_interleaved_channel_and_fast_path_pdus() {
        use ironrdp_pdu::mcs::SendDataIndication;
        use ironrdp_pdu::x224::X224;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let mut interleaved = ironrdp_core::encode_vec(&X224(SendDataIndication {
            initiator_id: TEST_SERVER_CHANNEL,
            channel_id: TEST_IO_CHANNEL + 1,
            user_data: std::borrow::Cow::Owned(vec![0x07, 0x00, 0x00, 0x00, 0x00, 0x00]),
        }))
        .unwrap();
        // A fast-path output PDU with no updates.
        interleaved.extend_from_slice(&[0x00, 0x02]);

        let (client, mut server) = tokio::io::duplex(64 * 1024);
        let script = scripted_reactivation(0x0002_03EA, 1100, 700, &interleaved, None);
        let server_task = tokio::spawn(async move {
            server.write_all(&script).await.unwrap();
            let mut sent = Vec::new();
            let _ = server.read_to_end(&mut sent).await;
        });

        let mut stage = test_active_stage(0x0001_03EA);
        let mut image = DecodedImage::new(PixelFormat::RgbA32, 1280, 800);
        let framed = reactivate(
            TokioFramed::new(client),
            test_connector_config(),
            &mut stage,
            &mut image,
            TEST_IO_CHANNEL,
            TEST_USER_CHANNEL,
        )
        .await
        .expect("interleaved channel traffic must not fail the reactivation");
        assert_eq!((image.width(), image.height()), (1100, 700));
        drop(framed);
        server_task.await.unwrap();
    }

    /// Run one scripted reactivation advertising `input_flags` and return the
    /// input path it negotiated (#5138).
    async fn reactivated_input_path(
        stage: &mut ActiveStage,
        input_flags: Option<ironrdp_pdu::rdp::capability_sets::InputFlags>,
    ) -> input::InputPath {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let (client, mut server) = tokio::io::duplex(64 * 1024);
        let script = scripted_reactivation(0x0002_03EA, 1100, 700, &[], input_flags);
        let server_task = tokio::spawn(async move {
            server.write_all(&script).await.unwrap();
            let mut sent = Vec::new();
            let _ = server.read_to_end(&mut sent).await;
        });
        let mut image = DecodedImage::new(PixelFormat::RgbA32, 1280, 800);
        let (framed, _, path) = reactivate(
            TokioFramed::new(client),
            test_connector_config(),
            stage,
            &mut image,
            TEST_IO_CHANNEL,
            TEST_USER_CHANNEL,
        )
        .await
        .expect("the reactivation sequence must complete");
        drop(framed);
        server_task.await.unwrap();
        path
    }

    /// A reactivation renegotiates the input path from the server's new Input
    /// Capability Set: it switches to slow-path input when the fast-path flags
    /// disappear and back when they return (#5138).
    #[tokio::test]
    async fn reactivation_renegotiates_the_input_path() {
        use ironrdp_pdu::rdp::capability_sets::InputFlags;

        let mut stage = test_active_stage(0x0001_03EA);
        let fast = InputFlags::SCANCODES | InputFlags::FASTPATH_INPUT_2;
        assert_eq!(
            reactivated_input_path(&mut stage, Some(fast)).await,
            input::InputPath::FastPath
        );
        assert_eq!(
            reactivated_input_path(&mut stage, Some(InputFlags::SCANCODES)).await,
            input::InputPath::SlowPath
        );
        assert_eq!(
            reactivated_input_path(&mut stage, Some(InputFlags::FASTPATH_INPUT)).await,
            input::InputPath::FastPath
        );
        // A Demand Active without an Input Capability Set allows no fast path.
        assert_eq!(
            reactivated_input_path(&mut stage, None).await,
            input::InputPath::SlowPath
        );
    }

    /// `send_input_events` writes fast-path frames on the fast path and
    /// slow-path Input Event PDUs on the slow path, for the same events (#5138).
    #[tokio::test]
    async fn input_is_sent_on_the_negotiated_path() {
        use tokio::io::AsyncReadExt as _;

        let events = input::translate(
            0,
            &InputEvent::Key {
                code: "KeyA".to_string(),
                pressed: true,
                keysym: None,
            },
        );
        for path in [input::InputPath::FastPath, input::InputPath::SlowPath] {
            let mut stage = test_active_stage(0x0001_03EA);
            let mut image = DecodedImage::new(PixelFormat::RgbA32, 1280, 800);
            let (transport, mut peer) = tokio::io::duplex(4096);
            let mut transport = TokioFramed::new(transport);
            let flow =
                send_input_events(&mut stage, &mut image, &mut transport, &events, path).await;
            assert!(matches!(flow, Flow::Continue));
            drop(transport);
            let mut sent = Vec::new();
            peer.read_to_end(&mut sent).await.unwrap();
            let expected = match path {
                input::InputPath::FastPath => vec![0x04, 0x04, 0x00, 0x1E],
                input::InputPath::SlowPath => {
                    input::encode_slow_path(&stage, &events).unwrap().concat()
                }
            };
            assert_eq!(sent, expected, "{path:?}");
            if path == input::InputPath::SlowPath {
                // A TPKT-framed X.224 PDU, never a fast-path header.
                assert_eq!(&sent[..2], &[0x03, 0x00]);
            }
        }
    }
}

#[cfg(test)]
#[path = "connect_timeout_tests.rs"]
mod connect_timeout_tests;

#[cfg(test)]
#[path = "redirect_hop_tests.rs"]
mod redirect_hop_tests;

#[cfg(test)]
#[path = "redirect_broker_tests.rs"]
mod redirect_broker_tests;

#[cfg(test)]
#[path = "unresponsive_tests.rs"]
mod unresponsive_tests;

#[cfg(test)]
#[path = "negotiated_security_tests.rs"]
mod negotiated_security_tests;
