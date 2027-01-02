//! Tauri commands for the graphical remote-desktop layer.
//!
//! Protocol-blind on purpose: these five commands drive *any* graphical backend
//! (the mock, VNC #1681, RDP #1682) through the
//! [`GraphicalSessionManager`](crate::session::graphical_manager::GraphicalSessionManager).
//! They emit `remote-desktop-clipboard` / `-state` events via the manager's
//! event sink (`tauri::AppHandle`); frames and cursor updates stream as binary
//! messages over the channel a tab opens with
//! [`remote_desktop_subscribe_frames`] (#4291).

//!
//! # Window ownership (#3388 single-attach for windows)
//!
//! A graphical session is controlled by exactly one window — the same
//! `session → window` map ([`WindowManager`]) that gates terminal input and
//! resize (#3368). Every command that *drives* the session or *reads its
//! content* is gated here, in the command layer, with
//! [`WindowManager::may_send_input`] / [`WindowManager::may_resize`]:
//!
//! - **input** (key / pointer / wheel) and **resize** from a non-owning window
//!   are dropped (`Ok(())`, like `commands::session::send_input`);
//! - **clipboard** is gated in *both* directions — a non-owner can neither push
//!   text or an image to the remote nor read the remote clipboard (text, image or
//!   surfaced files; the image commands live in `remote_desktop_image`);
//! - the **file side channel** (#4384) — resolving the route (and supplying its
//!   linked secret), uploading, and opening the File Browser on it — is refused
//!   for a non-owner with [`TerminalError::SessionHeldByPeer`].
//!
//! An unclaimed session accepts every window (single-window / pre-claim). The
//! evicted window shows "Taken over by another window" + Reclaim; nothing
//! reclaims automatically. Frame / cursor messages and clipboard events reach only
//! the owner (see `graphical_manager`'s `emit_owner_scoped`), so an evicted
//! canvas freezes on its last frame until Reclaim requests a full frame.

use serde_json::Value;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{Manager, State};
use tracing::debug;

use termihub_core::connection::{InputEvent, RemoteClipboardFile};

use std::sync::Arc;

use crate::session::graphical_file_channel::{AgentFiles, RemoteDesktopFileChannel};
use crate::session::graphical_manager::{
    GraphicalEventSink, GraphicalSessionManager, RemoteDesktopCertPromptEvent,
};
use crate::session::graphical_supervisor::RequestedSize;
use crate::session::graphical_upload::{
    place, plan_local, resolve_dest_dir, start_uploads, AgentHostFiles, AgentRequests,
    RemoteDesktopUploadStarted, UploadCarrier,
};
use crate::session::remote_desktop_frames::{FrameSink, RemoteDesktopFrameChannels, WIRE_VERSION};
use crate::terminal::agent_manager::AgentRpcClient;
use crate::utils::errors::TerminalError;
use crate::window::WindowManager;

/// The graphical operation being ownership-gated (#3388), for the rule and log.
#[derive(Debug, Clone, Copy)]
pub(crate) enum GatedOp {
    Input,
    Resize,
    ClipboardSend,
    ClipboardRead,
    /// The file side channel: route, upload, browse (#4384).
    Files,
}

/// Whether `window_label` controls `session_id` (unclaimed → any window;
/// claimed → owner only), logging the drop when it does not.
pub(crate) fn window_controls(
    window_manager: &WindowManager,
    session_id: &str,
    window_label: &str,
    op: GatedOp,
) -> bool {
    let allowed = match op {
        GatedOp::Resize => window_manager.may_resize(session_id, window_label),
        // Clipboard is session input/content: same single-owner rule as input.
        // The file side channel moves bytes to and from the session's host:
        // the same single-owner rule as input (#4384).
        GatedOp::Input | GatedOp::ClipboardSend | GatedOp::ClipboardRead | GatedOp::Files => {
            window_manager.may_send_input(session_id, window_label)
        }
    };
    if !allowed {
        debug!(
            session_id,
            window = window_label,
            op = ?op,
            "Dropping graphical command from non-owning (evicted) window (#3388)"
        );
    }
    allowed
}

/// The ownership gate of the file side-channel commands (#4384): `Ok` when
/// `window_label` controls `session_id` (or nobody has claimed it), else the
/// typed refusal a stale (taken-over) window gets.
pub(crate) fn require_files_control(
    window_manager: &WindowManager,
    session_id: &str,
    window_label: &str,
) -> Result<(), TerminalError> {
    if window_controls(window_manager, session_id, window_label, GatedOp::Files) {
        Ok(())
    } else {
        Err(TerminalError::SessionHeldByPeer(
            "Another window controls this session".to_string(),
        ))
    }
}

/// Ownership-gated input forward. Returns whether the event was forwarded
/// (`false` = dropped because another window controls the session).
pub(crate) async fn gated_send_input(
    manager: &GraphicalSessionManager,
    window_manager: &WindowManager,
    window_label: &str,
    session_id: &str,
    event: InputEvent,
) -> Result<bool, TerminalError> {
    if !window_controls(window_manager, session_id, window_label, GatedOp::Input) {
        return Ok(false);
    }
    manager
        .send_input_from(session_id, Some(window_label), event)
        .await?;
    Ok(true)
}

/// Ownership-gated release-all (#3402): synthesise key-up / button-up for
/// everything held on the remote. Sent by the controlling window when its
/// canvas or window loses focus. Returns the number of release events sent
/// (0 when dropped for a non-owner, or when nothing was held).
pub(crate) async fn gated_release_input(
    manager: &GraphicalSessionManager,
    window_manager: &WindowManager,
    window_label: &str,
    session_id: &str,
) -> Result<usize, TerminalError> {
    if !window_controls(window_manager, session_id, window_label, GatedOp::Input) {
        return Ok(0);
    }
    manager.release_held_input(session_id, None).await
}

/// Release what the *previous* controller left held on a graphical session's
/// remote once `new_owner` has claimed it (#3402). The evicted window can no
/// longer send (its input is gated off), so the backend releases on its behalf;
/// input `new_owner` itself holds is kept. A non-graphical (terminal) session id
/// is a silent no-op. Returns the number of release events sent.
pub(crate) async fn release_on_takeover(
    manager: &GraphicalSessionManager,
    session_id: &str,
    new_owner: &str,
) -> usize {
    match manager
        .release_held_input(session_id, Some(new_owner))
        .await
    {
        Ok(released) => {
            if released > 0 {
                debug!(
                    session_id,
                    new_owner, released, "released held graphical input on takeover (#3402)"
                );
            }
            released
        }
        // Not a graphical session (the claim was for a terminal): nothing held.
        Err(_) => 0,
    }
}

/// Ownership-gated resize. Returns whether the resize was forwarded.
pub(crate) async fn gated_resize(
    manager: &GraphicalSessionManager,
    window_manager: &WindowManager,
    window_label: &str,
    session_id: &str,
    size: RequestedSize,
    sink: impl GraphicalEventSink,
) -> Result<bool, TerminalError> {
    if !window_controls(window_manager, session_id, window_label, GatedOp::Resize) {
        return Ok(false);
    }
    manager
        .resize(
            session_id,
            size.width,
            size.height,
            size.scale_percent,
            sink,
        )
        .await?;
    Ok(true)
}

/// Ownership-gated local → remote clipboard push. Returns whether it was sent.
pub(crate) async fn gated_send_clipboard(
    manager: &GraphicalSessionManager,
    window_manager: &WindowManager,
    window_label: &str,
    session_id: &str,
    text: String,
    sink: impl GraphicalEventSink,
) -> Result<bool, TerminalError> {
    if !window_controls(
        window_manager,
        session_id,
        window_label,
        GatedOp::ClipboardSend,
    ) {
        return Ok(false);
    }
    manager.send_clipboard(session_id, text, sink).await?;
    Ok(true)
}

/// Ownership-gated remote clipboard read: a non-owning window reads `None`.
pub(crate) async fn gated_get_clipboard(
    manager: &GraphicalSessionManager,
    window_manager: &WindowManager,
    window_label: &str,
    session_id: &str,
) -> Result<Option<String>, TerminalError> {
    if !window_controls(
        window_manager,
        session_id,
        window_label,
        GatedOp::ClipboardRead,
    ) {
        return Ok(None);
    }
    manager.get_clipboard(session_id).await
}

/// Ownership-gated listing of the remote's copied files: empty for a non-owner.
pub(crate) async fn gated_remote_clipboard_files(
    manager: &GraphicalSessionManager,
    window_manager: &WindowManager,
    window_label: &str,
    session_id: &str,
) -> Result<Vec<RemoteClipboardFile>, TerminalError> {
    if !window_controls(
        window_manager,
        session_id,
        window_label,
        GatedOp::ClipboardRead,
    ) {
        return Ok(Vec::new());
    }
    manager.remote_clipboard_files(session_id).await
}

/// Open a graphical remote-desktop session. Returns the new session id.
///
/// A connection hosted under an agent (its settings carry `agentId`, #3241)
/// runs its VNC/RDP backend here and tunnels the TCP transport through the
/// agent's port forwarding; any other connection dials directly.
///
/// `saved_connection_id` names the saved connection the tab was opened from
/// (#4205): the session is bound to it, so its file side-channel transfers are
/// persisted and — after a restart — resume once a session of the same
/// connection is active again. Absent for an unsaved connection.
///
/// The connect is bounded by the connection's connect timeout (#4298). When
/// `connect_id` is given, [`remote_desktop_cancel_connect`] with the same id
/// aborts it while it is still connecting.
// Tauri command: the argument list is the IPC surface (typed params + injected
// State), so it cannot be collapsed into a struct without losing the command
// binding — the arity lint does not apply here.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn remote_desktop_connect(
    type_id: String,
    mut settings: Value,
    saved_connection_id: Option<String>,
    connect_id: Option<String>,
    app_handle: tauri::AppHandle,
    manager: State<'_, GraphicalSessionManager>,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
    conn_manager: State<'_, crate::connection::manager::ConnectionManager>,
) -> Result<String, TerminalError> {
    // A saved connection's schema secrets other than `password` — e.g. an
    // inline jump host's password — live in the credential store (#4289), and
    // its saved-connection jump hosts must reach core as inline hops (#940,
    // #9101). Resolving from the saved connection as the root does both and
    // refuses a hop that references the connection itself.
    let root = saved_connection_id.as_deref().filter(|id| !id.is_empty());
    conn_manager
        .resolve_jump_host_refs(&mut settings, root)
        .map_err(|e| TerminalError::ConnectionFailed(e.to_string()))?;
    let agents = Some(agent_manager.inner().clone());
    let session_id = manager
        .connect_routed(
            &type_id,
            settings,
            agents,
            connect_id.as_deref(),
            app_handle.clone(),
        )
        .await?;
    // Remember the saved connection (#4205): a side-channel transfer records
    // it, and the transfers a restart cut off wait for a session of it.
    if let Some(connection_id) = saved_connection_id.filter(|id| !id.is_empty()) {
        manager
            .bind_saved_connection(&session_id, &connection_id)
            .await;
        // A successful connect stamps the saved connection's last use (#5940).
        let stamp_app = app_handle.clone();
        let stamp_id = connection_id.clone();
        tauri::async_runtime::spawn_blocking(move || {
            crate::commands::connection::record_connection_used(&stamp_app, &stamp_id);
        });
        crate::files::transfer::relaunch_auto::spawn_resume_waiting(
            &app_handle,
            crate::files::transfer::relaunch_auto::WaitTrigger::GraphicalSessionActive(
                connection_id,
            ),
        );
    }
    Ok(session_id)
}

/// Cancel a still-connecting graphical session by the `connect_id` its
/// [`remote_desktop_connect`] carried (#4298): the connect aborts promptly and
/// fails with "Connection cancelled". Returns whether a connect with that id
/// was in flight (a connect that already finished is not affected).
#[tauri::command]
pub fn remote_desktop_cancel_connect(
    connect_id: String,
    manager: State<'_, GraphicalSessionManager>,
) -> bool {
    let found = manager.cancel_connecting(&connect_id);
    debug!(connect_id, found, "Cancel connecting graphical session");
    found
}

/// Skip the rest of a graphical session's auto-reconnect backoff and re-dial
/// now (#9388): the reconnecting tab's Retry now. A no-op while no backoff
/// wait is running.
#[tauri::command]
pub async fn remote_desktop_retry_reconnect_now(
    session_id: String,
    manager: State<'_, GraphicalSessionManager>,
) -> Result<(), TerminalError> {
    debug!(session_id, "Retry graphical reconnect now");
    manager.retry_reconnect_now(&session_id).await
}

/// Resolve a graphical session's file-transfer side channel: the route (SFTP
/// on the VNC SSH tunnel, or
/// the hosting agent's `connection.files.*`), `user@host`, and the default
/// folder — or a typed reason there is none. Backend-enforced: an opted-out
/// connection answers `unavailable`/`disabled`, a view-only one
/// `unavailable`/`viewOnly`, a direct one `unavailable`/`noRoute`.
///
/// `linked_secret` is the password or key passphrase the user just entered in
/// the password prompt for a linked SSH route that asked for it (#4265,
/// `needsSecret`); it is kept in memory for the session only. When it makes
/// the route ready, transfers a restart cut off that wait for this connection
/// are resumed.
///
/// Ownership-gated (#4384): refused for a window another window has taken the
/// session over from, so a stale window can neither probe the route nor supply
/// its secret.
#[tauri::command]
pub async fn remote_desktop_file_channel(
    session_id: String,
    linked_secret: Option<String>,
    app_handle: tauri::AppHandle,
    window: tauri::WebviewWindow,
    manager: State<'_, GraphicalSessionManager>,
    window_manager: State<'_, WindowManager>,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
) -> Result<RemoteDesktopFileChannel, TerminalError> {
    require_files_control(&window_manager, &session_id, window.label())?;
    let agents: Arc<dyn AgentFiles> = Arc::new(agent_manager.inner().clone());
    let supplied = linked_secret.filter(|s| !s.is_empty());
    let supplied_any = supplied.is_some();
    if let Some(secret) = supplied {
        manager.supply_linked_secret(&session_id, secret).await?;
    }
    let channel = manager.file_channel(&session_id, Some(agents)).await?;
    if supplied_any && matches!(channel, RemoteDesktopFileChannel::Ready { .. }) {
        if let Some(connection_id) = manager.saved_connection_of(&session_id).await {
            crate::files::transfer::relaunch_auto::spawn_resume_waiting(
                &app_handle,
                crate::files::transfer::relaunch_auto::WaitTrigger::GraphicalSessionActive(
                    connection_id,
                ),
            );
        }
    }
    Ok(channel)
}

/// Upload local files and folders to a graphical session's file side channel
/// — the drop overlay's
/// and the Files popover's action.
///
/// Resolves the route like [`remote_desktop_file_channel`] and refuses unless
/// it is `ready` (backend-enforced: off, view-only, no route or a degraded
/// carrier never moves bytes). Then places every item in `dest` (default: the
/// session's default folder) with "keep both" naming, creates dropped folders
/// recursively without following links, and starts one Transfers-queue upload
/// per file, keyed by the graphical session id. Returns immediately with what
/// was queued; progress arrives as `transfer-progress` events.
///
/// Ownership-gated (#4384): refused for a non-owning (taken-over) window.
// Tauri command: the argument list is the IPC surface (typed params + injected
// State), so it cannot be collapsed into a struct.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn remote_desktop_upload(
    session_id: String,
    local_paths: Vec<String>,
    dest: Option<String>,
    window: tauri::WebviewWindow,
    manager: State<'_, GraphicalSessionManager>,
    window_manager: State<'_, WindowManager>,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
    registry: State<'_, crate::files::transfer::TransferRegistry>,
    app_handle: tauri::AppHandle,
) -> Result<RemoteDesktopUploadStarted, TerminalError> {
    require_files_control(&window_manager, &session_id, window.label())?;
    debug!(
        session_id,
        count = local_paths.len(),
        "Remote desktop upload"
    );
    let rpc: Arc<dyn AgentRpcClient> = agent_manager.inner().clone();
    let agents: Arc<dyn AgentFiles> = Arc::new(rpc.clone());
    let (channel, ssh) = manager
        .file_channel_with_session(&session_id, Some(agents))
        .await?;
    let requests: Arc<dyn AgentRequests> = Arc::new(rpc);
    let (carrier, side_channel, default_dir) = upload_carrier(channel, ssh, requests).await?;
    let host = side_channel.host.clone();
    let plan = tokio::task::spawn_blocking(move || plan_local(&local_paths))
        .await
        .map_err(|e| TerminalError::InternalError(format!("upload planning failed: {e}")))?;
    let destination = carrier.destination();
    let dest_dir = resolve_dest_dir(destination.as_ref(), dest.as_deref(), &default_dir)
        .await
        .map_err(|e| carrier.error(format!("Cannot upload to {host}: {e}")))?;
    let placement = place(destination.as_ref(), &dest_dir, plan).await;
    // Persisted with the side channel's identity when the session came from a
    // saved connection, so an upload cut off by quitting resumes (#4205).
    let persist = app_handle.try_state::<crate::files::transfer::TransferPersistenceManager>();
    let target = crate::files::transfer::relaunch_graphical::side_channel_target(
        manager.saved_connection_of(&session_id).await.as_deref(),
        &side_channel,
        &carrier,
    );
    let persist = persist.as_deref().zip(target.as_ref());
    let sink = crate::files::transfer::app_progress_sink(app_handle.clone());
    let transfers = start_uploads(
        &carrier,
        &session_id,
        placement.files,
        &registry,
        &sink,
        persist,
    );
    Ok(RemoteDesktopUploadStarted {
        dest_dir,
        host,
        transfers,
        folders: placement.folders,
        skipped: placement.skipped,
    })
}

/// The carrier, side channel and default folder of a `ready` channel, or the
/// user-facing reason files are refused (uploads, and browsing since #4193).
pub(crate) async fn upload_carrier(
    channel: RemoteDesktopFileChannel,
    ssh: Option<crate::session::graphical_file_channel::SideChannelSsh>,
    agents: Arc<dyn AgentRequests>,
) -> Result<
    (
        UploadCarrier,
        termihub_core::connection::FileSideChannel,
        String,
    ),
    TerminalError,
> {
    let (channel, agent_id, default_dir) = match channel {
        RemoteDesktopFileChannel::Ready {
            channel,
            agent_id,
            default_dir,
        } => (channel, agent_id, default_dir),
        RemoteDesktopFileChannel::Degraded {
            message, channel, ..
        } => return Err(carrier_error(channel.kind, message)),
        RemoteDesktopFileChannel::Unavailable { reason } => {
            return Err(TerminalError::RemoteError(unavailable_message(reason)))
        }
    };
    let carrier = match (channel.kind, agent_id, ssh) {
        (termihub_core::connection::FileSideChannelKind::Agent, Some(agent_id), _) => {
            UploadCarrier::Agent(Arc::new(AgentHostFiles::new(agent_id, agents)))
        }
        (termihub_core::connection::FileSideChannelKind::Ssh, _, Some(ssh)) => {
            let browser = ssh.sftp_browser().await.map_err(|e| {
                TerminalError::SftpError(format!("SFTP is not enabled on {} ({e})", channel.host))
            })?;
            UploadCarrier::Sftp(Arc::new(browser))
        }
        _ => {
            return Err(TerminalError::RemoteError(format!(
                "The file route to {} is not connected",
                channel.host
            )))
        }
    };
    Ok((carrier, channel, default_dir))
}

/// An upload error worded by its carrier: `SFTP error: …` for the SSH route,
/// `Remote agent error: …` for the agent route.
fn carrier_error(
    kind: termihub_core::connection::FileSideChannelKind,
    message: String,
) -> TerminalError {
    match kind {
        termihub_core::connection::FileSideChannelKind::Ssh => TerminalError::SftpError(message),
        termihub_core::connection::FileSideChannelKind::Agent => {
            TerminalError::RemoteError(message)
        }
    }
}

/// Why uploads are refused for an `unavailable` channel.
pub(crate) fn unavailable_message(
    reason: termihub_core::connection::FileChannelUnavailable,
) -> String {
    use termihub_core::connection::FileChannelUnavailable as Reason;
    match reason {
        Reason::Disabled => "File transfer is turned off for this connection",
        Reason::ViewOnly => "File transfer is not available in a view-only session",
        Reason::NoRoute => "File transfer needs an SSH tunnel, an agent or a linked SSH connection",
        Reason::NotOffered => "This connection type has no side-channel file transfer",
    }
    .to_string()
}

/// Request a new session resolution in pixels (Match Window / dynamic resize).
#[tauri::command]
///
/// `scale_percent` is the client's display scale (200 on a Retina screen); an
/// RDP server scales its UI by it (#6928).
///
/// Ownership-gated (#3388): dropped unless the calling window controls the session.
#[allow(clippy::too_many_arguments)] // The arguments of the IPC call.
pub async fn remote_desktop_resize(
    session_id: String,
    width: u16,
    height: u16,
    scale_percent: Option<u32>,
    app_handle: tauri::AppHandle,
    window: tauri::WebviewWindow,
    manager: State<'_, GraphicalSessionManager>,
    window_manager: State<'_, WindowManager>,
) -> Result<(), TerminalError> {
    gated_resize(
        &manager,
        &window_manager,
        window.label(),
        &session_id,
        RequestedSize {
            width,
            height,
            scale_percent,
        },
        app_handle,
    )
    .await
    .map(|_| ())
}

/// The certificate prompt a session is waiting on, if any (#4004).
///
/// The `remote-desktop-cert-prompt` event can fire before a freshly connected
/// tab has subscribed to it; the tab calls this once it listens so it never
/// misses the prompt (the session would otherwise wait on a verdict forever).
#[tauri::command]
pub async fn remote_desktop_pending_cert_prompt(
    session_id: String,
    manager: State<'_, GraphicalSessionManager>,
) -> Result<Option<RemoteDesktopCertPromptEvent>, TerminalError> {
    manager.pending_cert_prompt(&session_id).await
}

/// Ask the backend to re-emit a full framebuffer frame.
///
/// Invoked when a graphical tab is moved into another window (#1904): the
/// destination canvas is blank until the next full frame, so this forces a
/// prompt repaint. The frame flows out on the session's binary frame channel.
#[tauri::command]
pub async fn remote_desktop_request_full_frame(
    session_id: String,
    manager: State<'_, GraphicalSessionManager>,
) -> Result<(), TerminalError> {
    manager.request_full_frame(&session_id).await
}

/// Open the binary frame channel for a session in the calling window (#4291).
///
/// Frame updates and cursor updates arrive on `channel` as `ArrayBuffer`s in
/// the wire format of
/// [`remote_desktop_frames`](crate::session::remote_desktop_frames). Delivery is
/// owner-scoped like every other content event (#3388). Returns the
/// subscription id for [`remote_desktop_unsubscribe_frames`].
///
/// `wire_version` is the frame format the webview decodes; anything but
/// [`WIRE_VERSION`] (including a webview too old to send it) is refused, so a
/// frontend/backend skew surfaces as an error instead of garbage on the canvas.
/// `accept_jpeg` opts in to JPEG pass-through (#4424).
#[tauri::command]
pub fn remote_desktop_subscribe_frames(
    session_id: String,
    channel: Channel<InvokeResponseBody>,
    wire_version: Option<u8>,
    accept_jpeg: Option<bool>,
    window: tauri::WebviewWindow,
    channels: State<'_, RemoteDesktopFrameChannels>,
) -> Result<u64, String> {
    check_wire_version(wire_version)?;
    let sink: FrameSink =
        Arc::new(move |bytes| channel.send(InvokeResponseBody::Raw(bytes)).is_ok());
    Ok(channels.subscribe(
        &session_id,
        window.label(),
        accept_jpeg.unwrap_or(false),
        sink,
    ))
}

/// Refuse a frame subscription whose webview decodes another wire version.
fn check_wire_version(wire_version: Option<u8>) -> Result<(), String> {
    match wire_version {
        Some(v) if v == WIRE_VERSION => Ok(()),
        other => Err(format!(
            "remote-desktop frame wire version mismatch: webview decodes {}, backend sends \
             {WIRE_VERSION}; frontend and backend builds differ",
            other.map_or_else(|| "1 (unversioned)".to_string(), |v| v.to_string())
        )),
    }
}

/// Switch a frame subscription between JPEG pass-through and RGBA (#4424).
///
/// The webview turns JPEG off when it cannot decode a rect (no
/// `createImageBitmap`, or a decode error) and then requests a full frame, which
/// arrives as RGBA.
#[tauri::command]
pub fn remote_desktop_set_frame_jpeg(
    session_id: String,
    subscription_id: u64,
    accept_jpeg: bool,
    channels: State<'_, RemoteDesktopFrameChannels>,
) -> bool {
    channels.set_accept_jpeg(&session_id, subscription_id, accept_jpeg)
}

/// Close a frame channel opened by [`remote_desktop_subscribe_frames`].
#[tauri::command]
pub fn remote_desktop_unsubscribe_frames(
    session_id: String,
    subscription_id: u64,
    channels: State<'_, RemoteDesktopFrameChannels>,
) {
    channels.unsubscribe(&session_id, subscription_id);
}

/// Forward a protocol-agnostic input event (key / pointer / wheel).
///
/// Ownership-gated (#3388): input from a window another window has taken the
/// session over from is dropped, so an evicted window never drives the desktop.
#[tauri::command]
pub async fn remote_desktop_send_input(
    session_id: String,
    event: InputEvent,
    window: tauri::WebviewWindow,
    manager: State<'_, GraphicalSessionManager>,
    window_manager: State<'_, WindowManager>,
) -> Result<(), TerminalError> {
    gated_send_input(
        &manager,
        &window_manager,
        window.label(),
        &session_id,
        event,
    )
    .await
    .map(|_| ())
}

/// Release every key / mouse button held on the remote (#3402).
///
/// Invoked by the controlling window when its canvas or window loses focus or
/// is hidden, so a key-up the canvas never saw cannot leave a key stuck.
/// Ownership-gated: a non-owning window cannot release the owner's input.
#[tauri::command]
pub async fn remote_desktop_release_input(
    session_id: String,
    window: tauri::WebviewWindow,
    manager: State<'_, GraphicalSessionManager>,
    window_manager: State<'_, WindowManager>,
) -> Result<(), TerminalError> {
    gated_release_input(&manager, &window_manager, window.label(), &session_id)
        .await
        .map(|_| ())
}

/// Push local clipboard text to the remote.
///
/// Ownership-gated (#3388): dropped unless the calling window controls the
/// session. Returns whether it was sent, so the frontend never reports a
/// dropped send as delivered (#6927).
#[tauri::command]
pub async fn remote_desktop_send_clipboard(
    session_id: String,
    text: String,
    app_handle: tauri::AppHandle,
    window: tauri::WebviewWindow,
    manager: State<'_, GraphicalSessionManager>,
    window_manager: State<'_, WindowManager>,
) -> Result<bool, TerminalError> {
    gated_send_clipboard(
        &manager,
        &window_manager,
        window.label(),
        &session_id,
        text,
        app_handle,
    )
    .await
}

/// Read the remote clipboard text, if any.
///
/// Ownership-gated (#3388): a non-owning window reads `None` — the remote
/// clipboard is session content and only the controlling window may see it.
#[tauri::command]
pub async fn remote_desktop_get_clipboard(
    session_id: String,
    window: tauri::WebviewWindow,
    manager: State<'_, GraphicalSessionManager>,
    window_manager: State<'_, WindowManager>,
) -> Result<Option<String>, TerminalError> {
    gated_get_clipboard(&manager, &window_manager, window.label(), &session_id).await
}

/// List the files the remote most recently copied to its clipboard, surfaced for
/// a local paste with delayed rendering (#1804).
///
/// Empty on any platform without an OS-clipboard delayed-render binding (the
/// sidecar keeps eagerly downloading into the shared folder there), or when the
/// remote copied text/an image/nothing. The bytes are fetched later, only when
/// the user actually pastes — see [`remote_desktop_bind_clipboard_files`].
/// Ownership-gated (#3388): empty for a non-owning window.
#[tauri::command]
pub async fn remote_desktop_remote_clipboard_files(
    session_id: String,
    window: tauri::WebviewWindow,
    manager: State<'_, GraphicalSessionManager>,
    window_manager: State<'_, WindowManager>,
) -> Result<Vec<RemoteClipboardFile>, TerminalError> {
    gated_remote_clipboard_files(&manager, &window_manager, window.label(), &session_id).await
}

/// Bind the remote-copied clipboard files onto the host OS clipboard so they can
/// be pasted into any local app (#1804). Returns the number of files bound.
///
/// The bytes are **not** fetched here: this installs a delayed-render promise on
/// the OS clipboard, and each file's bytes are streamed from the remote via
/// [`GraphicalSessionManager::fetch_remote_clipboard_file`] only when the user
/// actually pastes (on macOS, the `NSPasteboard` `provideDataForType:` callback).
/// Returns `0` when the remote copied no pasteable files, and errors on a
/// platform without a native binding. Ownership-gated (#3388): a non-owning
/// window binds nothing (`0`), so it can never pull the remote's files.
#[tauri::command]
pub async fn remote_desktop_bind_clipboard_files(
    session_id: String,
    app_handle: tauri::AppHandle,
    window: tauri::WebviewWindow,
    manager: State<'_, GraphicalSessionManager>,
    window_manager: State<'_, WindowManager>,
) -> Result<usize, TerminalError> {
    // Only regular files carry bytes to fetch; directories are surfaced only so a
    // copied tree can be rebuilt and are not offered to the OS clipboard here.
    let files: Vec<RemoteClipboardFile> =
        gated_remote_clipboard_files(&manager, &window_manager, window.label(), &session_id)
            .await?
            .into_iter()
            .filter(|f| !f.is_dir)
            .collect();
    if files.is_empty() {
        return Ok(0);
    }

    #[cfg(any(target_os = "macos", target_os = "linux", windows))]
    {
        let count = files.len();
        #[cfg(target_os = "macos")]
        crate::macos_clipboard::bind_remote_clipboard_files(
            &app_handle,
            (*manager).clone(),
            session_id,
            files,
        )
        .map_err(|e| TerminalError::InternalError(e.to_string()))?;
        #[cfg(target_os = "linux")]
        crate::linux_clipboard::bind_remote_clipboard_files(
            &app_handle,
            (*manager).clone(),
            session_id,
            files,
        )
        .map_err(|e| TerminalError::InternalError(e.to_string()))?;
        #[cfg(windows)]
        crate::windows_clipboard::bind_remote_clipboard_files(
            &app_handle,
            (*manager).clone(),
            session_id,
            files,
        )
        .map_err(|e| TerminalError::InternalError(e.to_string()))?;
        Ok(count)
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
    {
        // No native OS-clipboard binding on this platform: with delayed rendering
        // off, `remote_clipboard_files` is already empty and we returned above, so
        // reaching here means a caller invoked the command anyway. Report rather
        // than silently succeed. (`app_handle`/`session_id` are binding-only inputs.)
        let _ = (&app_handle, &session_id);
        Err(TerminalError::InternalError(
            "pasting remote clipboard files to the host OS clipboard is not supported on this \
             platform yet"
                .to_string(),
        ))
    }
}

/// Deliver the user's verdict for an interactive certificate-trust prompt
/// (#1767): `accept` proceeds with the untrusted server certificate, `remember`
/// persists its fingerprint so the host is trusted on future connects.
#[tauri::command]
pub async fn remote_desktop_cert_decision(
    session_id: String,
    accept: bool,
    remember: bool,
    manager: State<'_, GraphicalSessionManager>,
) -> Result<(), TerminalError> {
    manager.cert_decision(&session_id, accept, remember).await
}

/// One remembered RDP host and the certificate fingerprints trusted for it,
/// for the trust-management settings UI (#1784).
#[derive(Debug, Clone, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct RdpTrustedHost {
    /// Host key (`host:port`) as stored in the trust store.
    pub host: String,
    /// SHA-256 public-key fingerprints trusted for this host.
    pub fingerprints: Vec<String>,
    /// The same certificates, in the same order, with the subject and the
    /// date each was trusted when termiHub recorded them (#8656).
    pub keys: Vec<RdpTrustedCert>,
}

/// One trusted RDP certificate with its details (#8656). Also what
/// [`rdp_trust_restore`] takes back (#10126).
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct RdpTrustedCert {
    /// SHA-256 public-key fingerprint.
    pub fingerprint: String,
    /// The certificate subject; `null` when the server sent none or the
    /// certificate was remembered before termiHub recorded it.
    pub subject: Option<String>,
    /// When the certificate was trusted (RFC 3339 UTC); `null` for a
    /// certificate remembered before termiHub recorded it.
    pub added_at: Option<String>,
}

/// List every remembered RDP host and its trusted certificate fingerprints
/// (#1784), so the settings UI can show what "Accept for host" has persisted.
#[tauri::command]
pub async fn rdp_trust_list(
    manager: State<'_, GraphicalSessionManager>,
) -> Result<Vec<RdpTrustedHost>, TerminalError> {
    Ok(manager
        .trust_store()
        .trusted_certs()
        .into_iter()
        .map(|(host, certs)| RdpTrustedHost {
            host,
            fingerprints: certs.iter().map(|c| c.fingerprint.clone()).collect(),
            keys: certs
                .into_iter()
                .map(|c| RdpTrustedCert {
                    fingerprint: c.fingerprint,
                    subject: c.subject,
                    added_at: c.added_at,
                })
                .collect(),
        })
        .collect())
}

/// Forget remembered RDP certificate trust (#1784). With `fingerprint` set,
/// forgets just that fingerprint (dropping the host once its last one is gone);
/// without it, forgets the whole host. Either way the next connect re-prompts.
/// Returns whether anything was removed.
#[tauri::command]
pub async fn rdp_trust_forget(
    host: String,
    fingerprint: Option<String>,
    manager: State<'_, GraphicalSessionManager>,
) -> Result<bool, TerminalError> {
    let store = manager.trust_store();
    Ok(match fingerprint {
        Some(fp) => store.forget_fingerprint(&host, &fp),
        None => store.forget_host(&host),
    })
}

/// Put forgotten RDP certificates back for `host`, with their subject and
/// original trusted-on date (#10126): the Undo of a forget on Settings ▸
/// Trusted hosts. Certificates already trusted are left as they are. Returns
/// whether anything was added.
#[tauri::command]
pub async fn rdp_trust_restore(
    host: String,
    keys: Vec<RdpTrustedCert>,
    manager: State<'_, GraphicalSessionManager>,
) -> Result<bool, TerminalError> {
    let certs: Vec<crate::session::rdp_trust_store::TrustedCert> = keys
        .into_iter()
        .map(|c| crate::session::rdp_trust_store::TrustedCert {
            fingerprint: c.fingerprint,
            subject: c.subject,
            added_at: c.added_at,
        })
        .collect();
    Ok(manager.trust_store().restore_certs(&host, &certs))
}

/// Disconnect a graphical session and release its resources.
///
/// Only the controlling window tears the session down (#3401): the call from a
/// window another window has taken the session over from (its tab shows "Taken
/// over by another window") is a stale view closing, so it is a no-op and the
/// owning window keeps its live desktop. See [`WindowManager::may_close`].
#[tauri::command]
pub async fn remote_desktop_disconnect(
    session_id: String,
    window: tauri::WebviewWindow,
    app_handle: tauri::AppHandle,
    manager: State<'_, GraphicalSessionManager>,
    window_manager: State<'_, WindowManager>,
    registry: State<'_, crate::files::transfer::TransferRegistry>,
    sessions: State<'_, crate::session::manager::SessionManager>,
) -> Result<(), TerminalError> {
    let closed = gated_disconnect(
        &manager,
        &window_manager,
        window.label(),
        &session_id,
        app_handle,
    )
    .await?;
    if closed {
        // The side channel open for browsing closes with the session (#4193);
        // the manager's own disconnect drops it too (#4384).
        sessions.side_channels.remove(&session_id);
        // Closing the session cancels its queued side-channel uploads (#4192).
        let cancelled =
            crate::session::graphical_upload::cancel_session_transfers(&registry, &session_id);
        if cancelled > 0 {
            debug!(
                session_id,
                cancelled, "Cancelled graphical session transfers"
            );
        }
    }
    Ok(())
}

/// The owner-gated body of [`remote_desktop_disconnect`] (#3401). Returns
/// whether the session was disconnected (`false` = kept for the owning window).
pub(crate) async fn gated_disconnect(
    manager: &GraphicalSessionManager,
    window_manager: &WindowManager,
    window_label: &str,
    session_id: &str,
    sink: impl GraphicalEventSink,
) -> Result<bool, TerminalError> {
    if !window_manager.may_close(session_id, window_label) {
        tracing::info!(
            session_id,
            window = window_label,
            "Graphical tab closed in a non-owning window; keeping the session (#3401)"
        );
        return Ok(false);
    }
    manager.disconnect(session_id, sink).await.map(|()| true)
}

#[cfg(test)]
mod wire_version_tests {
    use super::*;

    /// #4424: a frontend/backend skew refuses the subscription loudly.
    #[test]
    fn subscription_requires_the_matching_wire_version() {
        assert!(check_wire_version(Some(WIRE_VERSION)).is_ok());
        let old = check_wire_version(None).unwrap_err();
        assert!(
            old.contains("mismatch") && old.contains("unversioned"),
            "{old}"
        );
        let skew = check_wire_version(Some(WIRE_VERSION + 1)).unwrap_err();
        assert!(skew.contains(&(WIRE_VERSION + 1).to_string()), "{skew}");
    }
}

#[cfg(all(test, feature = "mock-remote-desktop"))]
#[path = "remote_desktop_close_tests.rs"]
mod close_tests;

#[cfg(all(test, feature = "mock-remote-desktop"))]
mod tests {
    //! Window-ownership gates on the graphical commands (#3388), driven through
    //! the same `gated_*` helpers the Tauri commands call, against the mock
    //! remote-desktop backend (no Tauri runtime needed).
    use super::*;
    use std::sync::{Arc, Mutex as StdMutex};

    use crate::session::graphical_manager::{
        RemoteDesktopCertPromptEvent, RemoteDesktopClipboardEvent, RemoteDesktopCursorEvent,
        RemoteDesktopFrameEvent, RemoteDesktopStateEvent,
    };
    use crate::session::rdp_trust_store::RdpTrustStore;
    use crate::window::OutputEmitTarget;

    /// A resize request without a display scale.
    fn size(width: u16, height: u16) -> RequestedSize {
        RequestedSize {
            width,
            height,
            scale_percent: None,
        }
    }

    #[derive(Clone, Default)]
    struct Sink {
        states: Arc<StdMutex<usize>>,
        clipboards: Arc<StdMutex<Vec<String>>>,
    }

    impl GraphicalEventSink for Sink {
        fn emit_frame(&self, _: &RemoteDesktopFrameEvent) {}
        fn emit_cursor(&self, _: &RemoteDesktopCursorEvent) {}
        fn emit_clipboard(&self, event: &RemoteDesktopClipboardEvent) {
            self.clipboards
                .lock()
                .expect("clipboard log")
                .push(event.text.clone());
        }
        fn emit_state(&self, _: &RemoteDesktopStateEvent) {
            *self.states.lock().expect("state count") += 1;
        }
        fn emit_cert_prompt(&self, _: &RemoteDesktopCertPromptEvent) {}
    }

    async fn connected() -> (GraphicalSessionManager, Sink, String) {
        let registry = Arc::new(crate::session::registry::build_desktop_registry());
        let mgr = GraphicalSessionManager::new(registry, Arc::new(RdpTrustStore::in_memory()));
        let sink = Sink::default();
        let sid = mgr
            .connect("mock-remote-desktop", serde_json::json!({}), sink.clone())
            .await
            .expect("connect");
        (mgr, sink, sid)
    }

    fn key() -> InputEvent {
        InputEvent::Key {
            code: "KeyA".to_string(),
            pressed: true,
            keysym: None,
        }
    }

    #[tokio::test]
    async fn non_owner_input_resize_and_clipboard_are_rejected() {
        let (mgr, sink, sid) = connected().await;
        let wm = WindowManager::new();
        wm.claim(&sid, "main");

        // Input: owner forwards, the evicted window is dropped.
        assert!(gated_send_input(&mgr, &wm, "main", &sid, key())
            .await
            .expect("owner input"));
        assert!(
            !gated_send_input(&mgr, &wm, "win-1", &sid, key())
                .await
                .expect("non-owner input"),
            "a non-owning window's graphical input is dropped"
        );

        // Resize: a dropped resize never reaches the backend (no Resizing state).
        let before = *sink.states.lock().expect("states");
        assert!(
            !gated_resize(&mgr, &wm, "win-1", &sid, size(800, 600), sink.clone())
                .await
                .expect("non-owner resize"),
            "a non-owning window's resize is dropped"
        );
        assert_eq!(
            *sink.states.lock().expect("states"),
            before,
            "a dropped resize emits no lifecycle state"
        );
        assert!(
            gated_resize(&mgr, &wm, "main", &sid, size(800, 600), sink.clone())
                .await
                .expect("owner resize")
        );

        // Clipboard push: only the owner's text lands on the remote.
        assert!(
            gated_send_clipboard(&mgr, &wm, "main", &sid, "owner".into(), sink.clone())
                .await
                .expect("owner clipboard")
        );
        assert!(
            !gated_send_clipboard(&mgr, &wm, "win-1", &sid, "intruder".into(), sink.clone())
                .await
                .expect("non-owner clipboard"),
            "a non-owning window cannot push clipboard text"
        );
        assert_eq!(
            *sink.clipboards.lock().expect("clipboards"),
            vec!["owner".to_string()],
            "the dropped push is not echoed either"
        );

        // Clipboard read: the owner sees the remote clipboard, the non-owner does not.
        assert_eq!(
            gated_get_clipboard(&mgr, &wm, "main", &sid)
                .await
                .expect("owner read"),
            Some("owner".to_string())
        );
        assert_eq!(
            gated_get_clipboard(&mgr, &wm, "win-1", &sid)
                .await
                .expect("non-owner read"),
            None,
            "a non-owning window cannot read the remote clipboard"
        );
        assert!(gated_remote_clipboard_files(&mgr, &wm, "win-1", &sid)
            .await
            .expect("non-owner files")
            .is_empty());

        mgr.disconnect(&sid, sink).await.expect("disconnect");
    }

    #[tokio::test]
    async fn non_owner_file_side_channel_commands_are_refused() {
        // #4384: route / upload / browse share the input gate. A taken-over
        // window is refused with the typed held-by-peer error; the owner and
        // an unclaimed session pass.
        let (mgr, sink, sid) = connected().await;
        let wm = WindowManager::new();
        for label in ["main", "win-1"] {
            assert!(require_files_control(&wm, &sid, label).is_ok());
        }
        wm.claim(&sid, "main");
        wm.claim(&sid, "win-1");
        assert!(require_files_control(&wm, &sid, "win-1").is_ok());
        assert!(
            matches!(
                require_files_control(&wm, &sid, "main"),
                Err(TerminalError::SessionHeldByPeer(_))
            ),
            "the evicted window cannot reach the side channel"
        );
        mgr.disconnect(&sid, sink).await.expect("disconnect");
    }

    #[tokio::test]
    async fn unclaimed_graphical_session_accepts_any_window() {
        // Single-window / pre-claim: no owner → every window may drive it.
        let (mgr, sink, sid) = connected().await;
        let wm = WindowManager::new();
        for label in ["main", "win-1"] {
            assert!(gated_send_input(&mgr, &wm, label, &sid, key())
                .await
                .expect("input"));
            assert!(
                gated_resize(&mgr, &wm, label, &sid, size(640, 480), sink.clone())
                    .await
                    .expect("resize")
            );
        }
        assert_eq!(wm.output_target(&sid), OutputEmitTarget::Broadcast);
        mgr.disconnect(&sid, sink).await.expect("disconnect");
    }

    #[tokio::test]
    async fn two_window_claim_flip_moves_graphical_control_and_frames() {
        // A owns → B takes over (A evicted) → A reclaims (B evicted). At every
        // step exactly one window drives the session and receives its frames.
        let (mgr, sink, sid) = connected().await;
        let wm = WindowManager::new();

        let steps = [("main", "win-1"), ("win-1", "main"), ("main", "win-1")];
        for (owner, evicted) in steps {
            wm.claim(&sid, owner);
            assert!(gated_send_input(&mgr, &wm, owner, &sid, key())
                .await
                .expect("owner input"));
            assert!(!gated_send_input(&mgr, &wm, evicted, &sid, key())
                .await
                .expect("evicted input"));
            assert!(
                !gated_send_clipboard(&mgr, &wm, evicted, &sid, "x".into(), sink.clone())
                    .await
                    .expect("evicted clipboard")
            );
            assert_eq!(
                wm.output_target(&sid),
                OutputEmitTarget::Window(owner.to_string()),
                "frames / cursor / clipboard are emitted only to the controlling window"
            );
        }
        mgr.disconnect(&sid, sink).await.expect("disconnect");
    }
}
