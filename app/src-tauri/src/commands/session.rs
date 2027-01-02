//! Type-agnostic session commands using the unified [`ConnectionType`] trait.
//!
//! Replaces the old `terminal.rs` commands with a single `create_connection`
//! entry point and uniform I/O commands. File browsing and monitoring are
//! accessed through the session's connection capabilities.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{Manager, State};
use tracing::{debug, info};

use termihub_core::connection::ConnectionTypeInfo;
use termihub_core::files::{FileEntry, ReplacePreview};
use termihub_core::monitoring::{KillSignal, ProcessError, ProcessListQuery, ProcessListing};
use termihub_core::session::shell_start::ShellProgramProblem;

use crate::connection::manager::ConnectionManager;
use crate::files::sftp::{ElevatedWriteResult, Writability};
use crate::files::transfer::{
    self, TransferDirection, TransferPersistenceManager, TransferRegistry,
};
use crate::session::graphical_manager::{GraphicalSessionManager, RemoteDesktopCertPromptEvent};
use crate::session::graphical_probe::{
    CertReview, CertReviewRequest, CertReviewer, ProbeCertReviews, TestConnectionOutcome,
};
use crate::session::input_log::{describe_input, input_bytes_logged};
use crate::session::line_ending::LineEnding;
use crate::session::manager::{SessionInfo, SessionLogStatus, SessionManager, SessionOrigin};
use crate::session::prompt_connection_name::with_prompt_connection_name;
use crate::session::ssh_keyboard_interactive::SshKeyboardInteractivePrompter;
use crate::session_projection::projection::fold_session_transition;
use crate::system_monitor_projection::projection::fold_monitor_transition;
use crate::utils::blocking_probe::run_blocking_probe;
use crate::utils::errors::TerminalError;
use crate::utils::fs::file_name_of;
use crate::utils::shell_detect;
use crate::window::WindowManager;
use crate::workspace::manager::WorkspaceManager;
use crate::workspace::settings::apply_session_defaults;

/// Create a new connection session.
///
/// For local connections, pass `type_id` (e.g., "local", "ssh", "serial")
/// and `settings` (JSON matching the type's settings schema). For remote
/// (agent-mediated) connections, also pass `agent_id`.
///
/// `spawned` marks the session as opened via the CLI/context-menu spawn path
/// (#1446, #1466) — a container with no saved connection id. It is recorded on
/// the backend session so the Open Connections panel groups it under "Spawned
/// Containers" from this authoritative marker, which survives the tab close that
/// would otherwise strip the frontend-only `spawned` tab flag. Defaults to
/// `false` when the frontend omits it (normal local/agent connections).
///
/// `resilient_reconnect` carries the client's `isResilientReconnectTab`
/// determination for the owning tab (#2439, part of #2205). Recorded on the
/// session's tab binding so a **genuine drop** observed at the `terminal-exit`
/// source can be folded server-side as `session.reconnect` (resilient) vs
/// `session.dropped` (non-resilient) — converging with the client's
/// `setTerminalExited` classification. Defaults to `false`.
///
/// `unattended` marks a connect with nobody at the keyboard — a scheduled run
/// connecting a saved target (#3527). It must never prompt: an untrusted host
/// key or a keyboard-interactive round fails fast with the typed
/// `host_key_untrusted` / `interaction_required` code instead of asking. An
/// agent-hosted connect carries the flag to the agent, which then never relays
/// a prompt (#3877); an agent older than protocol 0.23.0 cannot honor it and is
/// refused with the `agent_outdated` code. Defaults to `false`.
///
/// `saved_connection_id` names the saved connection the session is opened for
/// (#3876), absent for an unsaved configuration. The session is bound to it so
/// a transfer on the session can be relaunched after the session is gone —
/// through a session reopened for the same connection, or with the connection's
/// secret re-sourced from the credential store. The id only, never a secret.
// Tauri command: the argument list is the IPC surface (typed params + injected
// State), so it cannot be collapsed into a struct without losing the command
// binding — the arity lint does not apply here.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn create_connection(
    type_id: String,
    mut settings: Value,
    agent_id: Option<String>,
    connect_id: Option<String>,
    spawned: Option<bool>,
    resilient_reconnect: Option<bool>,
    unattended: Option<bool>,
    saved_connection_id: Option<String>,
    window: tauri::WebviewWindow,
    app_handle: tauri::AppHandle,
    manager: State<'_, SessionManager>,
    conn_manager: State<'_, ConnectionManager>,
) -> Result<String, TerminalError> {
    let unattended = unattended.unwrap_or(false);
    info!(type_id, agent_id = ?agent_id, spawned = ?spawned, unattended, "Creating connection");
    // A saved connection's schema secrets other than `password` (e.g. an inline
    // jump-host hop's password) live in the credential store, not in the
    // settings the frontend loaded (#4289).
    if let Some(id) = saved_connection_id.as_deref().filter(|id| !id.is_empty()) {
        conn_manager.restore_saved_secrets(&mut settings, id);
    }
    // Expand any saved-connection jump-host references to inline hops before the
    // settings reach core (which only connects with inline hops) — #940.
    conn_manager
        .resolve_jump_host_refs(&mut settings, None)
        .map_err(|e| TerminalError::ConnectionFailed(e.to_string()))?;

    // Per-workspace session defaults: a new direct local shell picks
    // up the active workspace's default working directory and extra environment
    // variables, with the connection's own values winning. Only new sessions are
    // affected — a live session is never re-spawned by a workspace switch.
    let active_workspace = app_handle
        .try_state::<WorkspaceManager>()
        .and_then(|mgr| mgr.active_settings());
    apply_session_defaults(
        &type_id,
        agent_id.as_deref(),
        active_workspace.as_ref(),
        &mut settings,
    );

    // Server-authority fold (#2431): make the *initial* connect's lifecycle
    // server-authoritative in the shared `session-lifecycle` region, keyed by the
    // frontend tab id this attempt carries in its `connect_id`. Only the initial
    // attempt (`retryCount == 0`) is folded here; a client retry (`retryCount > 0`)
    // is not. Automatic reconnect never comes through this command: the backend redrive
    // (`session_projection::redrive::AppReconnectRedrive`, driven by the
    // `ReconnectTimerDriver`, #2203/#2454) is the sole reconnect authority — the
    // client reconnect engine was deleted (#2558) — and it folds each attempt's
    // `connected` / `reconnectFailed` outcome (and the give-up) at the source.
    //
    // The failure arm is *not* folded here — a **genuine, non-cancelled, initial
    // direct** connect failure is folded inside `manager.create_connection`
    // (#2439, `EventEmitter::fold_connect_failed`), where the cancel token is
    // visible so a Stop is not misread as a failure. An **agent** connect failure
    // is not folded there either: agent-hosted tabs recover through the backend
    // agent park/retry + new-sessionId re-attach (#2476, #2560).
    let initial_tab_id = initial_connect_tab_id(connect_id.as_deref());
    if let Some(tab_id) = &initial_tab_id {
        fold_session_transition(&app_handle, |store| store.connect(tab_id));
    }
    // Where this session comes from — its saved connection (#3876) and, for an
    // agent-hosted session, its agent and saved definition (#4114) — for the
    // session-opened side effects below.
    let origin = SessionOrigin::new(
        saved_connection_id.as_deref(),
        agent_id.as_deref(),
        &settings,
    );

    // A host-key prompt of this connect — or of the session's own later SFTP,
    // monitoring or process login, which has no tab — names the saved
    // connection (#5943). A terminal tab's own title still wins on the
    // frontend.
    let prompt_name = saved_connection_id
        .as_deref()
        .filter(|id| !id.is_empty())
        .and_then(|id| conn_manager.saved_connection_name(id));
    let connect = with_prompt_connection_name(
        prompt_name.as_deref(),
        manager.create_connection(
            &type_id,
            settings,
            agent_id.as_deref(),
            connect_id.as_deref(),
            spawned.unwrap_or(false),
            resilient_reconnect.unwrap_or(false),
            app_handle.clone(),
        ),
    );
    let result = if unattended {
        termihub_core::backends::ssh::unattended::run_unattended(connect).await
    } else {
        connect.await
    };

    // A session that finished starting after its window closed or the app quit
    // was confirmed has no one left to use it: the user already agreed to end
    // it (#5112). Close it at once rather than leave it running unowned.
    if let Ok(session_id) = &result {
        let window_open = app_handle.get_webview_window(window.label()).is_some();
        let quit_confirmed = app_handle
            .try_state::<crate::window::quit::QuitCoordinator>()
            .is_some_and(|quit| quit.phase() == crate::window::quit::QuitPhase::Confirmed);
        if let Some(reason) = late_session_reason(window_open, quit_confirmed) {
            info!(
                session_id = %session_id,
                window = window.label(),
                reason,
                "Closing a session that finished starting after it was ended (#5112)"
            );
            if let Err(e) = manager.close_session(session_id).await {
                tracing::warn!(session_id = %session_id, "Failed to close late session: {e}");
            }
            return Err(TerminalError::ConnectionFailed(reason.to_string()));
        }
    }

    if let (Some(tab_id), Ok(session_id)) = (&initial_tab_id, &result) {
        // Also propagate the backend session id into the shared region (#2457):
        // the region is keyed by tab id, so carrying the current backend session
        // id lets the frontend re-attach terminal I/O to a backend-chosen id after
        // a server-side reconnect redrive (#2454) mints a new one. On the initial
        // connect the frontend already learns this id from the return value, so
        // this only matters after a server-side reconnect redrive mints a new id
        // for a resilient tab.
        fold_session_transition(&app_handle, |store| {
            store.connected(tab_id);
            store.set_backend_session_id(tab_id, Some(session_id.clone()));
        });
    }
    // Remember which saved connection this session was opened for (#3876) and
    // resume the transfers waiting for it or its agent (#3883, #4114). The
    // session layer does both, so the backend reconnect redrive re-creating
    // this tab's session does the same (#4301).
    if let Ok(session_id) = &result {
        manager.on_session_opened(session_id, &origin).await;
    }
    result
}

/// Why a session that just finished starting must be closed at once (#5112):
/// its window was closed, or the app quit was confirmed, while the connection
/// was still starting. `None` keeps the session.
fn late_session_reason(window_open: bool, quit_confirmed: bool) -> Option<&'static str> {
    if quit_confirmed {
        Some("termiHub is quitting")
    } else if !window_open {
        Some("its window was closed")
    } else {
        None
    }
}

/// The frontend `tab_id` to fold an *initial*-connect lifecycle edge for, parsed
/// from a `connect_id` of the form `${tabId}:${retryCount}` (#2431).
///
/// Returns `Some(tab_id)` only for the initial attempt (`retryCount == 0`).
/// Reconnect attempts (`retryCount > 0`) and any `connect_id` not carrying the
/// tab-id form (e.g. the internal agent-setup session, which passes `None`) yield
/// `None`: automatic reconnect edges are folded at the source by the backend
/// redrive (`session_projection::redrive`), not by this fold.
fn initial_connect_tab_id(connect_id: Option<&str>) -> Option<String> {
    let (tab_id, retry) = connect_id?.rsplit_once(':')?;
    (retry == "0" && !tab_id.is_empty()).then(|| tab_id.to_string())
}

/// Test (validate) a connection configuration **without saving it or leaving a
/// live session**.
///
/// Mirrors [`create_connection`]'s setup — resolving saved jump-host references
/// and routing local vs agent (`agent_id`) connections — but only establishes
/// the connection to verify it, then tears it down immediately. Nothing is
/// persisted and no session is registered. A hung test can be aborted with
/// [`cancel_connecting`] using the same `connect_id` (#952).
///
/// Returns a [`TestConnectionOutcome`] on a successful (and torn-down)
/// connection — for RDP the security the server negotiated (#9119) — or a typed
/// [`TerminalError`] whose stable machine code classifies the failure for the
/// frontend — `auth_failed` (credentials rejected), `unreachable` (host
/// unreachable / transport / timeout), or another category — via
/// [`TerminalError::from_session_spawn`].
///
/// `review_cert` (#4510): when `true` and a `connect_id` is given, an RDP
/// certificate the trust store does not already trust is put to the calling
/// window as a [`CONNECTION_TEST_CERT_PROMPT_EVENT`] (the remote-desktop cert
/// prompt shape, `session_id` = `connect_id`), answered through
/// [`test_connection_cert_decision`]. Otherwise — every unattended caller — the
/// probe stays non-interactive and reports the certificate as not trusted.
///
/// `connection_name` (#5943) is the name the editor shows for the connection
/// under test; an SSH host-key prompt the test raises names it. Optional.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn test_connection(
    type_id: String,
    mut settings: Value,
    agent_id: Option<String>,
    connect_id: Option<String>,
    review_cert: Option<bool>,
    connection_name: Option<String>,
    window: tauri::WebviewWindow,
    manager: State<'_, SessionManager>,
    conn_manager: State<'_, ConnectionManager>,
    graphical: State<'_, GraphicalSessionManager>,
    cert_reviews: State<'_, ProbeCertReviews>,
) -> Result<TestConnectionOutcome, TerminalError> {
    info!(type_id, agent_id = ?agent_id, "Testing connection");
    // Expand any saved-connection jump-host references to inline hops before the
    // settings reach core, exactly as create_connection does (#940).
    conn_manager
        .resolve_jump_host_refs(&mut settings, None)
        .map_err(|e| TerminalError::ConnectionFailed(e.to_string()))?;

    // An RDP probe auto-accepts an already-trusted certificate (#4320); any
    // other is reviewed by the user only for an interactive Test (#4510).
    let reviewer = match (review_cert, connect_id.as_deref()) {
        (Some(true), Some(cid)) => Some(WindowCertReviewer {
            window: &window,
            connect_id: cid,
            reviews: cert_reviews.inner(),
        }),
        _ => None,
    };
    with_prompt_connection_name(
        connection_name.as_deref(),
        manager.test_connection(
            &type_id,
            settings,
            agent_id.as_deref(),
            connect_id.as_deref(),
            Some(graphical.trust_store().as_ref()),
            reviewer.as_ref().map(|r| r as &dyn CertReviewer),
        ),
    )
    .await
    .map_err(TerminalError::from_session_spawn)
}

/// Event asking the window running an interactive Test connection to review an
/// untrusted RDP certificate (#4510). Its payload is a
/// [`RemoteDesktopCertPromptEvent`] whose `session_id` is the test's
/// `connect_id`.
pub const CONNECTION_TEST_CERT_PROMPT_EVENT: &str = "connection-test-cert-prompt";

/// Puts a Test connection's untrusted certificate to the window that started
/// the test, and waits for its verdict via [`test_connection_cert_decision`].
struct WindowCertReviewer<'a> {
    window: &'a tauri::WebviewWindow,
    connect_id: &'a str,
    reviews: &'a ProbeCertReviews,
}

#[async_trait::async_trait]
impl CertReviewer for WindowCertReviewer<'_> {
    async fn review(&self, request: CertReviewRequest) -> Option<CertReview> {
        use tauri::Emitter;
        // Register before emitting so an instant answer always finds it.
        let mut pending = self.reviews.register(self.connect_id);
        let event = RemoteDesktopCertPromptEvent {
            session_id: self.connect_id.to_string(),
            host: request.host,
            fingerprint: request.fingerprint,
            subject: request.subject,
            issuer: request.issuer,
            changed: request.changed,
            previous_fingerprints: request.previous_fingerprints,
            redirected_from: request.redirected_from,
            redirect_hop: request.redirect_hop,
        };
        if let Err(e) = self.window.app_handle().emit_to(
            tauri::EventTarget::labeled(self.window.label()),
            CONNECTION_TEST_CERT_PROMPT_EVENT,
            &event,
        ) {
            tracing::warn!(error = %e, "failed to emit the test-connection certificate prompt");
            return None;
        }
        pending.verdict().await
    }
}

/// Deliver the user's verdict on a Test connection's certificate prompt
/// (#4510). `accept` lets the probe continue to the credential check;
/// `remember` also trusts the certificate for the host, through the same trust
/// store a real connect uses. Returns whether the test was still waiting for it
/// (a late answer after the review timed out or the test was cancelled is
/// ignored).
#[tauri::command]
pub fn test_connection_cert_decision(
    connect_id: String,
    accept: bool,
    remember: bool,
    cert_reviews: State<'_, ProbeCertReviews>,
) -> bool {
    info!(
        connect_id,
        accept, remember, "Test connection certificate decision"
    );
    cert_reviews.decide(&connect_id, CertReview { accept, remember })
}

/// Cancel an in-flight (still connecting) session by its `connect_id`.
///
/// Fires the cancellation token registered by [`create_connection`] so a Stop /
/// tab-close while a session is connecting aborts the handshake promptly instead
/// of waiting out the connect timeout (#952). No-op if the connect already
/// finished. Returns whether a connecting session was found.
///
/// Any SSH keyboard-interactive (OTP) prompt the connect is waiting on — direct
/// or relayed by an agent — is cancelled too (#3437): its dialog closes, the
/// auth resolves as cancelled (an agent is answered `responses: null`), and the
/// connect aborts at once instead of waiting out the prompt timeout. Prompts of
/// other connects are untouched.
#[tauri::command]
pub fn cancel_connecting(
    connect_id: String,
    manager: State<'_, SessionManager>,
    prompter: State<'_, std::sync::Arc<SshKeyboardInteractivePrompter>>,
) -> Result<bool, TerminalError> {
    info!(connect_id, "Cancelling connecting session");
    let found = manager.cancel_connecting(&connect_id);
    let prompts = prompter.cancel_owned_by(&connect_id);
    if prompts > 0 {
        info!(
            connect_id,
            prompts, "Cancelled SSH keyboard-interactive prompts"
        );
    }
    Ok(found)
}

/// Get the list of available connection types with their schemas.
#[tauri::command]
pub fn get_connection_types(manager: State<'_, SessionManager>) -> Vec<ConnectionTypeInfo> {
    manager.available_types()
}

/// Re-detect what the form of `type_id` lists — the installed WSL
/// distributions, the local shells — and return the updated connection types
/// (#6991). Detection runs programs, so it runs off the main thread.
#[tauri::command]
pub async fn rescan_connection_type(
    type_id: String,
    manager: State<'_, SessionManager>,
) -> Result<Vec<ConnectionTypeInfo>, TerminalError> {
    let manager = manager.inner().clone();
    let refreshed = tauri::async_runtime::spawn_blocking(move || {
        manager.refresh_type_schema(&type_id);
        manager.available_types()
    })
    .await
    .map_err(|e| TerminalError::InternalError(format!("rescan failed: {e}")))?;
    Ok(refreshed)
}

/// Send input data to a session.
///
/// Multi-window single-attach (#3368): only the window that controls a
/// session may type into it. Input from a window another window has taken the
/// session over from (it shows "Taken over by another window" + Reclaim) is
/// dropped here, so the backend — not just the UI — enforces that an evicted
/// window never writes to the session. An unclaimed session accepts input from
/// any window, exactly like [`resize_terminal`].
#[tauri::command]
pub async fn send_input(
    session_id: String,
    data: String,
    window: tauri::WebviewWindow,
    manager: State<'_, SessionManager>,
    window_manager: State<'_, WindowManager>,
) -> Result<(), TerminalError> {
    if !window_manager.may_send_input(&session_id, window.label()) {
        debug!(
            session_id,
            window = window.label(),
            "Dropping input from non-owning (evicted) window (#3368)"
        );
        return Ok(());
    }
    // The byte count always, the bytes themselves only under the test bridge
    // (#6361): enough to tell whether a line the shell lost part of was
    // written whole.
    debug!(
        session_id,
        len = data.len(),
        bytes = %describe_input(data.as_bytes(), input_bytes_logged()),
        "Sending input"
    );
    manager.send_input(&session_id, data.as_bytes()).await
}

/// Set the line ending applied to a session's interactive input (Enter / paste).
///
/// `line_ending` is `"cr"`, `"lf"`, or `"crlf"`; unknown values fall back to LF.
#[tauri::command]
pub async fn set_session_line_ending(
    session_id: String,
    line_ending: String,
    manager: State<'_, SessionManager>,
) -> Result<(), TerminalError> {
    debug!(session_id, line_ending, "Setting session line ending");
    manager
        .set_session_line_ending(&session_id, LineEnding::from_opt_str(Some(&line_ending)))
        .await;
    Ok(())
}

/// **Send now** for an initial command held because the shell never announced
/// its prompt (#5509). Types the command once; returns whether one was held
/// (`false` when it was already sent, so a second click sends nothing).
#[tauri::command]
pub async fn send_held_initial_command(
    session_id: String,
    manager: State<'_, SessionManager>,
) -> Result<bool, TerminalError> {
    Ok(manager.send_held_initial_command(&session_id))
}

/// Pause or resume a session's output stream (#4307).
///
/// The terminal sends `paused = true` once xterm.js has too many unparsed
/// bytes (the write-callback high watermark) and `paused = false` once it has
/// drained below the low watermark. While paused the backend stops reading the
/// session's output, so the PTY backpressures the program; input still flows.
#[tauri::command]
pub async fn set_terminal_output_paused(
    session_id: String,
    paused: bool,
    manager: State<'_, SessionManager>,
) -> Result<(), TerminalError> {
    debug!(session_id, paused, "Setting terminal output flow");
    manager.set_output_flow(&session_id, paused).await;
    Ok(())
}

/// Resize a session's terminal.
///
/// Multi-window resize ownership (#1900): a PTY has exactly one size, so only the
/// window currently displaying a session may drive its resize. An **unclaimed**
/// session (the single-window case, or before any move) resizes from any window;
/// once a session is owned, a resize from a non-owning window is ignored so two
/// windows never race the backend size.
#[tauri::command]
pub async fn resize_terminal(
    session_id: String,
    cols: u16,
    rows: u16,
    window: tauri::WebviewWindow,
    manager: State<'_, SessionManager>,
    window_manager: State<'_, WindowManager>,
) -> Result<(), TerminalError> {
    if !window_manager.may_resize(&session_id, window.label()) {
        debug!(
            session_id,
            window = window.label(),
            "Ignoring resize from non-owning window (#1900)"
        );
        return Ok(());
    }
    debug!(session_id, cols, rows, "Resizing terminal");
    manager.resize(&session_id, cols, rows).await
}

/// Close a session.
///
/// `intentional` marks a **user-initiated kill** (the Open Connections panel's
/// kill actions, which the frontend also tags via `markSessionKilled`) — as
/// opposed to a tab close or resource-cleanup close. It is the kill-intent signal
/// plumbed to the backend for the server-authoritative `session-lifecycle`
/// migration (#2439, part of #2205): with it the backend can classify a
/// terminal's end as *killed* rather than *dropped*, and fold the graceful
/// `session.disconnect` transition server-side (see below). Defaults to `false`
/// when the frontend omits it (a normal, non-kill close).
///
/// **Only the controlling window tears a session down (#3401).** A tab close
/// (non-intentional) from a window that does not own the session — it was taken
/// over by another window and shows "Taken over by another window" — only drops
/// that window's view: the session the owning window is using stays alive. Of an
/// agent session another *desktop* took over (the tab is `Evicted`), a tab close
/// releases this desktop's local view without sending `connection.close`. See
/// [`tab_close_disposition`]; the owner's close is unchanged.
#[tauri::command]
pub async fn close_terminal(
    session_id: String,
    intentional: Option<bool>,
    window: tauri::WebviewWindow,
    app_handle: tauri::AppHandle,
    manager: State<'_, SessionManager>,
    window_manager: State<'_, WindowManager>,
) -> Result<(), TerminalError> {
    let intentional = intentional.unwrap_or(false);
    let agent_evicted = manager
        .tab_id_for(&session_id)
        .is_some_and(|tab_id| crate::terminal::agent_manager::is_evicted_tab(&app_handle, &tab_id));
    let disposition = tab_close_disposition(
        intentional,
        window_manager.may_close(&session_id, window.label()),
        agent_evicted,
    );
    if disposition != TabCloseDisposition::Close {
        info!(
            session_id,
            window = window.label(),
            ?disposition,
            "Tab closed in a window that does not control the session; keeping it (#3401)"
        );
        return close_session_with_disposition(&manager, &session_id, disposition).await;
    }
    info!(session_id, intentional, "Closing session");

    // Server-authority fold (#2439, part of #2205): a user-initiated kill is the
    // one exit the backend can classify *before* the session ends — the frontend
    // tagged it `intentional`. Resolve the frontend tab id through the identity
    // bridge (#2431) **before** the close clears the mapping, so the fold can
    // address the tab-id-keyed region. Only the **convergent** kill edge is folded
    // here: the client mirrors a `killed` exit as `session.disconnect`, so folding
    // `disconnect` server-side is a benign convergent double-write (like the
    // initial connect's `connect`/`connected` fold in `create_connection`).
    //
    // The genuine-drop → `session.dropped` fold is deliberately **not** done here:
    // for a resilient-reconnect tab the client resolves an unexpected drop to
    // `session.reconnect` (not `dropped`), and the backend cannot yet distinguish a
    // resilient tab (that signal is step 2, #2439). Folding `dropped` for all
    // non-killed drops would therefore conflict with the client's `reconnect` on
    // the ventilator hot path, so it waits for the resilient-reconnect signal.
    let killed_tab_id = killed_disconnect_tab_id(intentional, manager.tab_id_for(&session_id));
    let result = manager.close_session(&session_id).await;
    // The desktop side is gone even when the agent did not confirm the close
    // (#7410): the kill still folds; the error tells the caller the session may
    // still run on the host.
    if let Some(tab_id) = &killed_tab_id {
        fold_session_transition(&app_handle, |store| store.disconnect(tab_id));
    }
    result
}

/// What closing a terminal tab does to its backend session (#3401).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TabCloseDisposition {
    /// Close/kill the session — the caller controls it (today's semantics).
    Close,
    /// Another window of this app owns the session: drop only the caller's
    /// view. The window owns nothing, so nothing on the backend is released.
    KeepForOwningWindow,
    /// Another desktop took the agent session over (`Evicted`): release this
    /// desktop's local view without sending `connection.close`.
    ReleaseEvictedView,
}

/// Decide what a `close_terminal` does to the session (#3401).
///
/// An **intentional** close is a user kill (Open Connections panel) and always
/// closes. A tab close from a window that may not control the session
/// ([`WindowManager::may_close`]) keeps it for the owning window; a tab close of
/// an agent session another desktop evicted this one from releases only the
/// local view. Otherwise the caller owns the session and closes it as before.
pub(crate) fn tab_close_disposition(
    intentional: bool,
    window_may_close: bool,
    agent_evicted: bool,
) -> TabCloseDisposition {
    if intentional {
        TabCloseDisposition::Close
    } else if !window_may_close {
        TabCloseDisposition::KeepForOwningWindow
    } else if agent_evicted {
        TabCloseDisposition::ReleaseEvictedView
    } else {
        TabCloseDisposition::Close
    }
}

/// Apply a [`TabCloseDisposition`] to a session (#3401).
pub(crate) async fn close_session_with_disposition(
    manager: &SessionManager,
    session_id: &str,
    disposition: TabCloseDisposition,
) -> Result<(), TerminalError> {
    match disposition {
        TabCloseDisposition::Close => manager.close_session(session_id).await,
        TabCloseDisposition::KeepForOwningWindow => Ok(()),
        TabCloseDisposition::ReleaseEvictedView => {
            manager.release_evicted_session(session_id).await
        }
    }
}

/// Explicit **Reclaim** of a tab whose agent session another desktop took over
/// (single-attach). Sends a takeover attach so this desktop controls the
/// session again (the other desktop is evicted in turn), then folds the tab's
/// region entry `Evicted → Connected`. On failure the tab stays `Evicted` and the
/// error is returned for the frontend to surface; nothing retries automatically.
#[tauri::command]
pub async fn reclaim_session(
    tab_id: String,
    app_handle: tauri::AppHandle,
    manager: State<'_, SessionManager>,
) -> Result<(), TerminalError> {
    info!(tab_id, "Reclaiming session taken over by another desktop");
    manager.reclaim_session(&tab_id).await?;
    crate::session_projection::projection::fold_agent_session_reclaimed(&app_handle, &tab_id);
    Ok(())
}

/// The frontend `tab_id` to fold a `session.disconnect` for when a session is
/// closed, or `None` when no fold should happen (#2439).
///
/// Returns `Some(tab_id)` only for an **intentional** (user-kill) close of a
/// session that carries a tab mapping. A non-intentional close (tab close,
/// cleanup) or a session with no tab (`tab_id` is `None`) yields `None`: those
/// ends are either owned by the client mirror or have no region entry to address.
fn killed_disconnect_tab_id(intentional: bool, tab_id: Option<String>) -> Option<String> {
    intentional.then_some(tab_id).flatten()
}

/// List all active local sessions.
#[tauri::command]
pub async fn list_local_sessions(
    manager: State<'_, SessionManager>,
) -> Result<Vec<SessionInfo>, TerminalError> {
    Ok(manager.list_sessions().await)
}

/// List available shells on this platform.
#[tauri::command]
pub fn list_available_shells() -> Vec<String> {
    shell_detect::detect_available_shells()
}

/// List the installed WSL distributions for the local shell pickers (#8845):
/// listed, none installed, or unreadable with a reason (#8848). `wsl.exe` can
/// take seconds to answer, so it runs off the main thread.
#[tauri::command]
pub async fn list_wsl_distributions() -> shell_detect::WslDistributionListing {
    run_blocking_probe(
        "wsl distributions",
        shell_detect::WslDistributionListing::Unreadable {
            reason: "the WSL listing stopped unexpectedly".to_string(),
        },
        shell_detect::list_wsl_distributions,
    )
    .await
}

/// Detect the user's default shell on this platform.
#[tauri::command]
pub fn get_default_shell() -> Option<String> {
    shell_detect::detect_default_shell()
}

/// The wire name of a [`ShellProgramProblem`], as the frontend's
/// `ShellPathProblem` names it.
fn shell_path_problem_name(problem: ShellProgramProblem) -> &'static str {
    match problem {
        ShellProgramProblem::NotFound => "notFound",
        ShellProgramProblem::IsDirectory => "isDirectory",
        ShellProgramProblem::NotExecutable => "notExecutable",
    }
}

/// Why a custom shell path cannot be started, or `None` when it can (#7896).
///
/// Settings ▸ Default shell ▸ Other shell… checks its path with this, the same
/// check a local-shell connection's `customShellPath` gets when it connects.
#[tauri::command]
pub async fn check_custom_shell_path(path: String) -> Option<&'static str> {
    tauri::async_runtime::spawn_blocking(move || {
        termihub_core::backends::local_shell::check_custom_shell_path(&path)
            .err()
            .map(shell_path_problem_name)
    })
    .await
    .unwrap_or(None)
}

/// The Linux `/dev` prefixes the user enabled, or `None` when none were saved
/// (all built-in prefixes apply).
fn enabled_serial_prefixes(conn_manager: &ConnectionManager) -> Option<Vec<String>> {
    conn_manager
        .get_settings()
        .serial_port_scan_prefixes
        .map(|prefixes| {
            prefixes
                .into_iter()
                .filter(|p| p.enabled)
                .map(|p| p.prefix)
                .collect()
        })
}

/// List available serial ports, respecting the user-configured prefix set.
///
/// When no prefix list has been saved, all built-in prefixes are used. The
/// result is in natural order (`COM3 < COM10`, #5066) and is the full
/// enumeration (a macOS `tty.*` twin included), so a configured port is
/// found as long as it exists. The enumeration runs on the blocking pool
/// rather than the main thread.
#[tauri::command]
pub async fn list_serial_ports(
    conn_manager: State<'_, ConnectionManager>,
) -> Result<Vec<String>, TerminalError> {
    let enabled = enabled_serial_prefixes(&conn_manager);
    tauri::async_runtime::spawn_blocking(move || match enabled {
        Some(prefixes) => {
            let enabled: Vec<&str> = prefixes.iter().map(String::as_str).collect();
            termihub_core::session::serial::list_serial_ports_with_enabled_prefixes(&enabled)
        }
        None => termihub_core::session::serial::list_serial_ports(),
    })
    .await
    .map_err(|e| TerminalError::InternalError(format!("Serial port enumeration failed: {e}")))
}

/// List the serial ports to offer in the Port field and on a "port not
/// found" screen, with the device behind each (#6932): one `cu.*` entry per
/// macOS device, no Bluetooth or debug consoles, and the device's name,
/// maker and USB ids where the OS reports them. The serial editor polls this
/// every ~1.5 s while it is visible, so it runs on the blocking pool.
#[tauri::command]
pub async fn list_serial_port_infos(
    conn_manager: State<'_, ConnectionManager>,
) -> Result<Vec<termihub_core::session::serial_port_info::SerialPortInfo>, TerminalError> {
    let enabled = enabled_serial_prefixes(&conn_manager);
    tauri::async_runtime::spawn_blocking(move || match enabled {
        Some(prefixes) => {
            let enabled: Vec<&str> = prefixes.iter().map(String::as_str).collect();
            termihub_core::session::serial::list_serial_port_infos_with_enabled_prefixes(&enabled)
        }
        None => termihub_core::session::serial::list_serial_port_infos(),
    })
    .await
    .map_err(|e| TerminalError::InternalError(format!("Serial port enumeration failed: {e}")))
}

/// Check if Docker is available on the local system.
///
/// `docker info` can take tens of seconds while the daemon starts, so it runs
/// off the main thread, which would otherwise freeze every IPC call (#6423).
#[tauri::command]
pub async fn check_docker_available() -> bool {
    run_blocking_probe(
        "docker info",
        false,
        crate::utils::docker_detect::is_docker_available,
    )
    .await
}

/// Parse the Docker connection's `runtime` setting (`auto` / `docker` /
/// `podman`) exactly as the backend does: absent or unknown falls back to
/// [`ContainerRuntime::Auto`](termihub_core::config::ContainerRuntime::Auto).
fn parse_container_runtime(runtime: Option<&str>) -> termihub_core::config::ContainerRuntime {
    runtime
        .and_then(|s| serde_json::from_value(serde_json::json!(s)).ok())
        .unwrap_or_default()
}

/// Human-readable listing error: unwrap the core's `SpawnFailed` wrapper so
/// the picker shows the runtime's own explanation (e.g. "daemon unreachable").
fn container_list_error(err: termihub_core::errors::SessionError) -> String {
    match err {
        termihub_core::errors::SessionError::SpawnFailed(msg) => msg,
        other => other.to_string(),
    }
}

/// List the containers (running first, then stopped) of the selected local
/// container runtime, for the Docker connection editor's container picker.
/// `runtime` is the connection's `runtime` setting; the endpoint
/// is resolved exactly as a connect would resolve it.
#[tauri::command]
pub async fn list_docker_containers(
    runtime: Option<String>,
) -> Result<Vec<termihub_core::backends::docker::ContainerInfo>, String> {
    let runtime = parse_container_runtime(runtime.as_deref());
    termihub_core::backends::docker::list_containers(&runtime)
        .await
        .map_err(container_list_error)
}

/// Check if Podman is available on the local system.
///
/// Runs off the main thread like [`check_docker_available`] (#6423).
#[tauri::command]
pub async fn check_podman_available() -> bool {
    run_blocking_probe(
        "podman info",
        false,
        crate::utils::docker_detect::is_podman_available,
    )
    .await
}

/// Validate an SSH key file path and return a user-facing hint.
#[tauri::command]
pub async fn validate_ssh_key(path: String) -> crate::utils::ssh_key_validate::SshKeyValidation {
    tauri::async_runtime::spawn_blocking(move || {
        crate::utils::ssh_key_validate::validate_ssh_key(&path)
    })
    .await
    .unwrap_or_else(|_| crate::utils::ssh_key_validate::SshKeyValidation {
        status: crate::utils::ssh_key_validate::ValidationStatus::Error,
        message: "Validation task failed.".to_string(),
        key_type: String::new(),
    })
}

/// Whether an SSH private key file is passphrase-encrypted (#885).
///
/// Lets the connect paths decide whether to prompt for a key passphrase based
/// on the key's actual encryption instead of the "Save password" flag. On any
/// read error the caller should treat the result as "uncertain" and prompt.
#[tauri::command]
pub async fn is_ssh_key_encrypted(path: String) -> Result<bool, TerminalError> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::utils::ssh_key_validate::is_ssh_key_encrypted(&path)
    })
    .await
    .map_err(|e| TerminalError::InternalError(format!("Encryption-detection task failed: {e}")))?
    .map_err(TerminalError::InternalError)
}

// --- Session-based file browsing commands ---

/// List directory contents via a session's file browser capability.
#[tauri::command]
pub async fn session_list_files(
    session_id: String,
    path: String,
    manager: State<'_, SessionManager>,
) -> Result<Vec<FileEntry>, TerminalError> {
    debug!(session_id, path, "Session file list");
    manager.list_files(&session_id, &path).await
}

/// One page of a session directory listing, as the frontend reads it
/// (#7747): the page's entries and the cursor of the next page, `null` when
/// this page ends the folder.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileListPage {
    pub entries: Vec<FileEntry>,
    pub next_cursor: Option<String>,
}

/// List one page of a directory via a session's file browser capability
/// (#7747). `cursor` is the previous page's `nextCursor` (omit it for the
/// first page); `limit` caps the page's entries at 1 to 50,000. A folder over
/// the 50,000-entry bound of `session_list_files` lists in full by following
/// `nextCursor` until it is `null`.
#[tauri::command]
pub async fn session_list_files_page(
    session_id: String,
    path: String,
    cursor: Option<String>,
    limit: Option<u32>,
    manager: State<'_, SessionManager>,
) -> Result<FileListPage, TerminalError> {
    debug!(session_id, path, ?cursor, "Session file list page");
    let page = manager
        .list_files_page(&session_id, &path, cursor.as_deref(), limit)
        .await?;
    Ok(FileListPage {
        entries: page.entries,
        next_cursor: page.next_cursor,
    })
}

/// Encode raw file bytes as a base64 (standard alphabet, padded) string for the
/// IPC boundary.
///
/// Remote file bytes used to cross IPC as serde's default JSON number-array for
/// `Vec<u8>` (one array element per byte, ~4x wire bloat plus a per-byte JS
/// array allocation), which worsened memory/CPU and the large-file OOM risk on
/// [`session_read_file`] / [`session_write_file`]. base64 mirrors the terminal
/// output hot path (#2072). Byte-for-byte faithful for all values 0x00–0xFF;
/// empty input encodes to the empty string. Paired with `base64ToBytes` in
/// `app/src/services/events.ts`.
pub(crate) fn encode_file_bytes(bytes: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// Decode a base64 (standard alphabet, padded) file-bytes string received over
/// IPC back to the exact raw bytes. Exact inverse of [`encode_file_bytes`] and
/// of `bytesToBase64` in `app/src/services/events.ts`.
fn decode_file_bytes(data: &str) -> Result<Vec<u8>, TerminalError> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|e| TerminalError::EditorError(format!("invalid base64 file data: {e}")))
}

/// Read a file via a session's file browser capability.
///
/// Returns the file bytes base64-encoded (see [`encode_file_bytes`]); the
/// frontend decodes them in `app/src/services/api.ts`.
#[tauri::command]
pub async fn session_read_file(
    session_id: String,
    path: String,
    manager: State<'_, SessionManager>,
) -> Result<String, TerminalError> {
    debug!(session_id, path, "Session file read");
    let bytes = manager.read_file(&session_id, &path).await?;
    Ok(encode_file_bytes(&bytes))
}

/// Get metadata for a single file via a session's file browser capability.
///
/// Backs the editor's remote external-change detection (#1627): the frontend
/// re-stats the open file on an interval and compares `modified`/`size`.
#[tauri::command]
pub async fn session_stat(
    session_id: String,
    path: String,
    manager: State<'_, SessionManager>,
) -> Result<FileEntry, TerminalError> {
    debug!(session_id, path, "Session file stat");
    manager.stat_file(&session_id, &path).await
}

/// Write a file via a session's file browser capability.
///
/// `data` is the file bytes base64-encoded by the frontend; it is
/// decoded back to raw bytes before the write (see [`decode_file_bytes`]).
///
/// `overwrite` is `true` when the write may replace an existing file: an
/// editor saving the file it opened, or a Replace the user confirmed
/// (#7743). Otherwise an existing `path` is refused as already existing and
/// left as it is — the byte-based leg of a session-to-session copy.
#[tauri::command]
pub async fn session_write_file(
    session_id: String,
    path: String,
    data: String,
    overwrite: Option<bool>,
    manager: State<'_, SessionManager>,
) -> Result<(), TerminalError> {
    debug!(session_id, path, overwrite, "Session file write");
    let bytes = decode_file_bytes(&data)?;
    if !overwrite.unwrap_or(false) {
        ensure_remote_destination_free(&manager, &session_id, &path).await?;
    }
    manager.write_file(&session_id, &path, &bytes).await
}

/// Copy a local file to a session through its file browser capability.
///
/// The byte-based (remote agent) upload leg of the local ↔ session copy engine
/// (`app/src/services/paneTransfer.ts`). The backend reads the local file itself,
/// so the bytes never cross IPC and the webview needs no fs-plugin access to
/// arbitrary local paths (#3115).
///
/// `overwrite` is `true` only once the user confirmed replacing an existing
/// file (#7734); otherwise an existing `remote_path` is refused as already
/// existing and left as it is.
#[tauri::command]
pub async fn session_upload_local_file(
    session_id: String,
    local_path: String,
    remote_path: String,
    overwrite: Option<bool>,
    manager: State<'_, SessionManager>,
) -> Result<(), TerminalError> {
    debug!(
        session_id,
        local_path, remote_path, overwrite, "Session upload from local file"
    );
    if !overwrite.unwrap_or(false) {
        ensure_remote_destination_free(&manager, &session_id, &remote_path).await?;
    }
    let path = local_path.clone();
    let bytes = tokio::task::spawn_blocking(move || crate::files::local::read_file_bytes(&path))
        .await
        .map_err(|e| TerminalError::InternalError(e.to_string()))??;
    manager.write_file(&session_id, &remote_path, &bytes).await
}

/// Refuse a download whose local destination leaves its folder (#7293): the
/// second line of defence behind the frontend's check of every remote name.
/// See [`termihub_core::files::entry_name::check_download_destination`].
pub(crate) fn ensure_download_destination(local_path: &str) -> Result<(), TerminalError> {
    termihub_core::files::entry_name::check_download_destination(local_path).map_err(|refusal| {
        TerminalError::InvalidParams(format!("Refused to write {local_path}: {refusal}"))
    })
}

/// Copy a session file to the local disk through its file browser capability.
///
/// The byte-based (remote agent) download leg of the local ↔ session copy
/// engine; the backend writes the local file itself (see
/// [`session_upload_local_file`], #3115).
///
/// `overwrite` is `true` only once the user confirmed replacing an existing
/// file (#7734); otherwise an existing `local_path` — also one spelled in
/// another case in a folder that does not tell names apart by case — is
/// refused as already existing and left as it is.
#[tauri::command]
pub async fn session_download_to_local_file(
    session_id: String,
    remote_path: String,
    local_path: String,
    overwrite: Option<bool>,
    manager: State<'_, SessionManager>,
) -> Result<(), TerminalError> {
    debug!(
        session_id,
        remote_path, local_path, overwrite, "Session download to local file"
    );
    ensure_download_destination(&local_path)?;
    let overwrite = overwrite.unwrap_or(false);
    if !overwrite {
        ensure_local_destination_free(&local_path).await?;
    }
    let bytes = manager.read_file(&session_id, &remote_path).await?;
    tokio::task::spawn_blocking(move || {
        if overwrite {
            crate::files::local::write_file_bytes(&local_path, &bytes)
        } else {
            crate::files::local::write_new_file_bytes(&local_path, &bytes)
        }
    })
    .await
    .map_err(|e| TerminalError::InternalError(e.to_string()))?
}

/// Refuse a download onto a local file that is there (#7734): the user did
/// not confirm replacing it.
pub(crate) async fn ensure_local_destination_free(local_path: &str) -> Result<(), TerminalError> {
    let path = termihub_core::files::raw_path::fs_path(local_path).map_err(TerminalError::Io)?;
    termihub_core::files::partial::ensure_absent(&path)
        .await
        .map_err(|e| no_clobber_error(&termihub_core::files::raw_path::display_path(local_path), e))
}

/// Refuse an upload onto a session file that is there (#7734): the user did
/// not confirm replacing it. The session's own `stat` answers, so a server
/// that compares names without case (Windows OpenSSH) refuses a name spelled
/// in another case too. A failed `stat` is no refusal; the upload's own
/// final step checks again.
pub(crate) async fn ensure_remote_destination_free(
    manager: &SessionManager,
    session_id: &str,
    remote_path: &str,
) -> Result<(), TerminalError> {
    match manager.stat_file(session_id, remote_path).await {
        Ok(_) => Err(already_exists(format!(
            "{remote_path}: already exists; it was not replaced"
        ))),
        Err(_) => Ok(()),
    }
}

/// A transfer refused because its destination exists (#7734), typed so the
/// file browser re-opens its Replace prompt.
fn already_exists(message: String) -> TerminalError {
    TerminalError::FileOperation {
        backend: "Transfer",
        kind: termihub_core::errors::FileErrorKind::AlreadyExists,
        message,
    }
}

/// Map a failed local no-clobber check to its error: an existing file is
/// typed as already existing.
pub(crate) fn no_clobber_error(path: &str, e: std::io::Error) -> TerminalError {
    if e.kind() == std::io::ErrorKind::AlreadyExists {
        already_exists(e.to_string())
    } else {
        TerminalError::InvalidParams(format!("Could not check {path}: {e}"))
    }
}

/// Delete a file via a session's file browser capability.
#[tauri::command]
pub async fn session_delete_file(
    session_id: String,
    path: String,
    manager: State<'_, SessionManager>,
) -> Result<(), TerminalError> {
    debug!(session_id, path, "Session file delete");
    manager.delete_file(&session_id, &path).await
}

/// Rename a file via a session's file browser capability.
#[tauri::command]
pub async fn session_rename_file(
    session_id: String,
    old_path: String,
    new_path: String,
    manager: State<'_, SessionManager>,
) -> Result<(), TerminalError> {
    debug!(session_id, old_path, new_path, "Session file rename");
    manager.rename_file(&session_id, &old_path, &new_path).await
}

/// Create a directory via a session's file browser capability.
#[tauri::command]
pub async fn session_mkdir(
    session_id: String,
    path: String,
    manager: State<'_, SessionManager>,
) -> Result<(), TerminalError> {
    debug!(session_id, path, "Session mkdir");
    manager.mkdir_file(&session_id, &path).await
}

/// Change the permission bits (chmod) of a file via a session's file browser
/// capability.
///
/// `mode` is the low 12 bits of a Unix mode (e.g. `0o755`). Only SFTP-backed
/// (SSH) and local sessions support this; byte-based backends (FTP, Docker)
/// return a "not supported" error rather than crashing.
#[tauri::command]
pub async fn session_set_permissions(
    session_id: String,
    path: String,
    mode: u32,
    manager: State<'_, SessionManager>,
) -> Result<(), TerminalError> {
    debug!(session_id, path, mode, "Session set permissions");
    manager.set_file_permissions(&session_id, &path, mode).await
}

/// Change the owner/group (chown) of a file via a session's file browser
/// capability.
///
/// A `null` uid/gid leaves that side unchanged. Only SFTP-backed (SSH) sessions
/// support this; byte-based backends (FTP, Docker) return a "not supported" error.
#[tauri::command]
pub async fn session_set_owner(
    session_id: String,
    path: String,
    uid: Option<u32>,
    gid: Option<u32>,
    manager: State<'_, SessionManager>,
) -> Result<(), TerminalError> {
    debug!(session_id, path, uid, gid, "Session set owner");
    manager.set_file_owner(&session_id, &path, uid, gid).await
}

/// Create a symbolic link at `link_path` pointing at `target` via a session's
/// file browser capability.
///
/// Only SFTP-backed (SSH) sessions support this; byte-based backends (FTP,
/// Docker) return a "not supported" error.
#[tauri::command]
pub async fn session_create_symlink(
    session_id: String,
    target: String,
    link_path: String,
    manager: State<'_, SessionManager>,
) -> Result<(), TerminalError> {
    debug!(session_id, target, link_path, "Session create symlink");
    manager
        .create_file_symlink(&session_id, &target, &link_path)
        .await
}

/// Copy `src` → `dest` within a session's backend (same-backend copy) via its
/// file browser capability.
///
/// Only SFTP-backed (SSH) and local sessions support this; byte-based backends
/// (FTP, Docker) return a "not supported" error. Cross-backend / remote↔remote
/// copy is handled by the transfer subsystem, not this command.
#[tauri::command]
pub async fn session_copy(
    session_id: String,
    src: String,
    dest: String,
    manager: State<'_, SessionManager>,
) -> Result<(), TerminalError> {
    debug!(session_id, src, dest, "Session copy");
    manager.copy_file(&session_id, &src, &dest).await
}

/// Refuse a paste of a file onto itself, or of a folder into its own
/// subtree, before the frontend writes anything (#5330). Both paths are
/// resolved on the backend, so a symlink alias or a respelled path is caught
/// where the frontend's textual check is not.
///
/// `session_id` is the destination session. A paste from **another**
/// session names it as `src_session_id` (#5355): when both sessions reach
/// one filesystem (one agent host, one server as one user, one container),
/// each path resolves on its own session and the same refusal applies;
/// sessions on different hosts are never refused.
#[tauri::command]
pub async fn session_check_paste(
    session_id: String,
    src: String,
    dest: String,
    src_session_id: Option<String>,
    manager: State<'_, SessionManager>,
) -> Result<(), TerminalError> {
    debug!(
        session_id,
        ?src_session_id,
        src,
        dest,
        "Session paste check"
    );
    match src_session_id {
        Some(src_session) if src_session != session_id => {
            manager
                .ensure_paste_across_allowed(&src_session, &session_id, &src, &dest)
                .await
        }
        _ => manager.ensure_paste_allowed(&session_id, &src, &dest).await,
    }
}

// --- Session-scoped SFTP advanced operations & transfers (#2312) ---
//
// Session-path mirrors of the standalone `sftp_*` commands, routed through the
// session's `ConnectionType` file browser rather than a separate `SftpManager`
// session. They only succeed for an SFTP-backed (SSH) session; other backends
// return a "not supported" error. Part of the #2307 convergence (step A):
// additive, so the standalone `sftp_*` path keeps working unchanged.

/// Resolve a remote path to its canonical absolute form via a session's SFTP
/// realpath.
///
/// Passing `"."` yields the session's home directory, avoiding a `/home/<user>`
/// guess (mirror of `sftp_realpath`, #2312).
#[tauri::command]
pub async fn session_realpath(
    session_id: String,
    path: String,
    manager: State<'_, SessionManager>,
) -> Result<String, TerminalError> {
    debug!(session_id, path, "Session SFTP realpath");
    manager.session_realpath(&session_id, &path).await
}

/// Authoritatively check whether a remote file is writable by the connecting
/// user, via a non-destructive SFTP write-open probe on a session (mirror of
/// `sftp_check_writable`, #2312).
#[tauri::command]
pub async fn session_check_writable(
    session_id: String,
    remote_path: String,
    manager: State<'_, SessionManager>,
) -> Result<Writability, TerminalError> {
    debug!(session_id, "Session SFTP check writable");
    manager
        .session_check_writable(&session_id, &remote_path)
        .await
}

/// Write a string to a remote file with `sudo`-elevated privileges over a
/// session's SFTP connection.
///
/// Returns a typed [`ElevatedWriteResult`] (`success` / `incorrectPassword` /
/// `other`) rather than erroring on an authorization failure, so the caller can
/// re-prompt. The temp upload is always cleaned up and the password is never
/// logged (mirror of `sftp_write_file_content_elevated`, #2312).
#[tauri::command]
pub async fn session_write_file_elevated(
    session_id: String,
    remote_path: String,
    content: String,
    sudo_password: String,
    manager: State<'_, SessionManager>,
) -> Result<ElevatedWriteResult, TerminalError> {
    // Do not log `sudo_password`.
    debug!(session_id, remote_path, "Session SFTP elevated write");
    manager
        .session_write_file_elevated(&session_id, &remote_path, &content, &sudo_password)
        .await
}

/// Report which attribute operations — chmod, chown and symlink creation — a
/// session's file browser performs (#4353).
///
/// Resolved per session from its file browser: all three for an SSH (SFTP)
/// session, a Unix local filesystem, and an agent-hosted SSH or local session;
/// none for Docker, FTP or WSL. The file browser shows its permission, owner
/// and symlink actions only for what this reports.
#[tauri::command]
pub async fn session_file_capabilities(
    session_id: String,
    manager: State<'_, SessionManager>,
) -> Result<termihub_core::files::FileAttributeOps, TerminalError> {
    manager.session_file_capabilities(&session_id).await
}

/// Report whether a session's SFTP connection can open an exec channel (i.e. run
/// remote commands such as `sudo`).
///
/// Returns `true` for a normal SSH+shell connection and `false` for an
/// SFTP-only / relayed connection, letting the editor know whether elevated
/// writes are possible (mirror of `sftp_has_exec_capability`, #2312).
#[tauri::command]
pub async fn session_has_exec_capability(
    session_id: String,
    manager: State<'_, SessionManager>,
) -> Result<bool, TerminalError> {
    manager.session_has_exec_capability(&session_id).await
}

/// The concrete executor backing a session-based queued transfer, resolved from
/// the live session so credentials never cross into the frontend.
enum SessionTransferTarget {
    /// SFTP-backed session (SSH): runs on a cloned browser that shares the SFTP
    /// connection, driving a dedicated per-transfer channel.
    Sftp(std::sync::Arc<termihub_core::backends::ssh::SftpFileBrowser>),
    /// FTP-backed session: runs on its own connection built from the
    /// server-resolved [`FtpConfig`](termihub_core::config::FtpConfig).
    #[cfg(feature = "ftp")]
    Ftp(termihub_core::config::FtpConfig),
    /// Docker-backed session: streams through its own `docker exec` per attempt
    /// (#3567).
    Docker(termihub_core::backends::docker::DockerTransferTarget),
    /// Agent-hosted session: offset-addressed slices over the agent's
    /// `connection.files.read_range` / `write_range`, one request per chunk
    /// (#3587).
    Ranged(std::sync::Arc<crate::session::remote_proxy::RemoteFileBrowserProxy>),
    /// A graphical session's agent side channel (#4193): offset-addressed
    /// slices over the hosting agent's host-level `connection.files.*` (no
    /// `connectionId`).
    AgentHost(std::sync::Arc<crate::session::graphical_upload::AgentHostFiles>),
}

/// Resolve how a session's queued transfer should run: SFTP (dedicated channel),
/// FTP (server-resolved settings, credentials never leaving the backend),
/// Docker (a streaming `docker exec` per attempt), or — for an agent-hosted
/// session — ranged slices over the agent (#3587).
///
/// Tries the SFTP browser first (the fast, unchanged path), then the FTP config,
/// then the Docker target, then the agent's ranged slices. A backend that
/// supports none of them (an agent too old for ranged slices, or an
/// agent-hosted backend without them) surfaces the SFTP "not supported" error,
/// so the queue path stays reserved for backends that can actually drive it.
async fn resolve_session_transfer_target(
    manager: &SessionManager,
    session_id: &str,
) -> Result<SessionTransferTarget, TerminalError> {
    let sftp_err = match manager.sftp_transfer_browser(session_id).await {
        Ok(browser) => return Ok(SessionTransferTarget::Sftp(browser)),
        Err(e) => e,
    };
    #[cfg(feature = "ftp")]
    if let Ok(config) = manager.ftp_transfer_config(session_id).await {
        return Ok(SessionTransferTarget::Ftp(config));
    }
    if let Ok(target) = manager.docker_transfer_target(session_id).await {
        return Ok(SessionTransferTarget::Docker(target));
    }
    // A graphical session's agent side channel opened for browsing (#4193);
    // its SSH side channel already resolved as SFTP above.
    if let Some(files) = manager
        .side_channels
        .get(session_id)
        .and_then(|carrier| carrier.agent())
    {
        return Ok(SessionTransferTarget::AgentHost(files));
    }
    match manager.ranged_transfer_target(session_id).await {
        Ok(proxy) => Ok(SessionTransferTarget::Ranged(proxy)),
        // None of the queue-capable backends: preserve the SFTP
        // "not supported" error shape the callers expect.
        Err(_) => Err(sftp_err),
    }
}

/// Spawn the background executor for a resolved transfer target, driving the
/// shared [`TransferHandle`] the same way for SFTP, FTP and Docker.
fn spawn_session_transfer(
    target: SessionTransferTarget,
    direction: TransferDirection,
    remote_path: String,
    local_path: String,
    handle: std::sync::Arc<transfer::registry::TransferHandle>,
    registry: TransferRegistry,
    sink: transfer::ProgressSink,
) {
    match target {
        SessionTransferTarget::Sftp(browser) => {
            tauri::async_runtime::spawn(async move {
                transfer::sftp::run_sftp_transfer(
                    browser,
                    direction,
                    remote_path,
                    local_path,
                    handle,
                    registry,
                    sink,
                    transfer::sftp::DEFAULT_RESUME_MODE,
                    0,
                )
                .await;
            });
        }
        #[cfg(feature = "ftp")]
        SessionTransferTarget::Ftp(config) => {
            use termihub_core::backends::ftp::FtpDirection;
            let ftp_direction = match direction {
                TransferDirection::Download => FtpDirection::Download,
                TransferDirection::Upload => FtpDirection::Upload,
            };
            tauri::async_runtime::spawn(async move {
                transfer::ftp::run_ftp_transfer(
                    config,
                    ftp_direction,
                    remote_path,
                    local_path,
                    handle,
                    registry,
                    sink,
                    0,
                )
                .await;
            });
        }
        SessionTransferTarget::Ranged(proxy) => {
            tauri::async_runtime::spawn(async move {
                termihub_core::files::transfer::ranged::run_ranged_transfer(
                    proxy,
                    direction,
                    remote_path,
                    local_path,
                    handle,
                    registry,
                    sink,
                    0,
                )
                .await;
            });
        }
        SessionTransferTarget::AgentHost(files) => {
            tauri::async_runtime::spawn(async move {
                termihub_core::files::transfer::ranged::run_ranged_transfer(
                    files,
                    direction,
                    remote_path,
                    local_path,
                    handle,
                    registry,
                    sink,
                    0,
                )
                .await;
            });
        }
        SessionTransferTarget::Docker(target) => {
            tauri::async_runtime::spawn(async move {
                transfer::docker::run_docker_transfer(
                    target,
                    direction,
                    remote_path,
                    local_path,
                    handle,
                    registry,
                    sink,
                    0,
                )
                .await;
            });
        }
    }
}

/// Enqueue a session-based queued transfer, persist its metadata, and spawn its
/// background executor, returning the `transfer_id` immediately.
///
/// The shared body of [`session_download`] / [`session_upload`]: it resolves the
/// SFTP / FTP / Docker executor up front (so an unsupported / unreachable session errors
/// here rather than silently on the queue), enqueues on the rich queue model,
/// records durable metadata (paths and references only — never credentials),
/// and hands off to [`spawn_session_transfer`]. The copy does not
/// hold the session lock, so listing / navigating stays live during the transfer
/// (#1245), and the generic `transfer_pause`/`resume`/`retry` commands apply.
#[allow(clippy::too_many_arguments)]
async fn start_session_transfer(
    session_id: String,
    remote_path: String,
    local_path: String,
    direction: TransferDirection,
    overwrite: bool,
    manager: State<'_, SessionManager>,
    registry: State<'_, TransferRegistry>,
    app_handle: tauri::AppHandle,
) -> Result<String, TerminalError> {
    let target = resolve_session_transfer_target(&manager, &session_id).await?;
    // A folder is refused before anything is enqueued or written (#3944).
    manager
        .ensure_transfer_source_is_file(&session_id, direction, &remote_path, &local_path)
        .await?;
    // So is a destination the user did not confirm replacing (#7734); the
    // executor checks again at its final move, for one that appears meanwhile.
    if !overwrite {
        match direction {
            TransferDirection::Download => ensure_local_destination_free(&local_path).await?,
            TransferDirection::Upload => {
                ensure_remote_destination_free(&manager, &session_id, &remote_path).await?;
            }
        }
    }

    let transfer_id = uuid::Uuid::new_v4().to_string();
    let file_name = file_name_of(&remote_path);
    let handle = registry.enqueue(
        &transfer_id,
        &session_id,
        direction,
        &file_name,
        &remote_path,
        0,
    );
    handle.set_no_clobber(!overwrite);
    // A download into a drag-out staging directory is not persisted (#3629):
    // the directory is deleted at quit, so the row could never be resumed.
    let staging = crate::files::drag_out::is_staging_download(
        app_handle
            .try_state::<crate::files::drag_out::DragOutStaging>()
            .as_deref(),
        direction == TransferDirection::Download,
        &local_path,
    );
    // A graphical session's side-channel transfer (#4193) is persisted only
    // with the side channel's identity (#4205): its tunnel or agent route dies
    // with the session, so a relaunch waits for a session of the same saved
    // VNC connection. One of an unsaved connection is not persisted.
    let side_channel = manager.side_channels.get(&session_id).is_some();
    let graphical = manager.side_channels.target(&session_id);
    if let Some(pm) = app_handle
        .try_state::<TransferPersistenceManager>()
        .filter(|_| !staging && (!side_channel || graphical.is_some()))
    {
        pm.record_registration(
            &transfer_id,
            &session_id,
            direction,
            &file_name,
            &remote_path,
            Some(local_path.clone()),
            0,
        );
        if !overwrite {
            pm.record_no_clobber(&transfer_id);
        }
        // A side-channel transfer records the side channel's identity
        // (#4205); a Docker transfer its container identity, so a relaunch
        // after a restart can re-attach to the same container (#3585).
        match (&target, graphical) {
            (_, Some(graphical)) => pm.record_graphical_target(&transfer_id, graphical),
            (SessionTransferTarget::Docker(docker), None) => {
                pm.record_docker_target(&transfer_id, docker.container_id());
            }
            // An agent-hosted transfer records its session's identity (agent,
            // agent-side session, saved definition — never a secret), so a
            // relaunch after a restart finds the session once the agent is
            // reconnected (#4114).
            (SessionTransferTarget::Ranged(proxy), None) => {
                pm.record_agent_target(&transfer_id, proxy.agent_session_identity().to_persisted());
            }
            _ => {
                // An SFTP/FTP transfer records the saved connection behind its
                // session, so a relaunch after a restart can re-source its secret
                // from the credential store (#3876).
                crate::files::transfer::relaunch_session::record_saved_connection(
                    &pm,
                    &manager,
                    &transfer_id,
                    &session_id,
                );
            }
        }
    }
    let registry = (*registry).clone();
    let sink = transfer::app_progress_sink(app_handle);
    spawn_session_transfer(
        target,
        direction,
        remote_path,
        local_path,
        handle,
        registry,
        sink,
    );
    Ok(transfer_id)
}

/// Start a download (remote → local) over a session's file connection.
///
/// Enqueues a `transfer_id` on the **rich** transfer-queue model and runs it in
/// the background on its own channel/connection, returning the id immediately —
/// the copy does not hold the session lock, so listing / navigating the same
/// session stays live during the transfer (#1245). Progress and completion are
/// reported via `transfer-progress` events. Supports SFTP (dedicated channel),
/// FTP (server-resolved settings, credentials never crossing into the
/// frontend) and Docker (streaming `docker exec`, #3567);
/// pause/resume/retry work via the generic `transfer_*` commands, with
/// byte-verified offset resume for SFTP and Docker.
///
/// `overwrite` is `true` only once the user confirmed replacing an existing
/// file (#7734). Otherwise an existing `local_path` is refused as already
/// existing before anything is enqueued, and the
/// transfer — retried or relaunched — never moves its download over a file
/// that appeared meanwhile.
#[tauri::command]
pub async fn session_download(
    session_id: String,
    remote_path: String,
    local_path: String,
    overwrite: Option<bool>,
    manager: State<'_, SessionManager>,
    registry: State<'_, TransferRegistry>,
    app_handle: tauri::AppHandle,
) -> Result<String, TerminalError> {
    debug!(
        session_id,
        remote_path, local_path, overwrite, "Session download"
    );
    ensure_download_destination(&local_path)?;
    start_session_transfer(
        session_id,
        remote_path,
        local_path,
        TransferDirection::Download,
        overwrite.unwrap_or(false),
        manager,
        registry,
        app_handle,
    )
    .await
}

/// Start an upload (local → remote) over a session's file connection.
///
/// Enqueues a `transfer_id` on the rich transfer-queue model and runs it in the
/// background on its own channel/connection, returning the id immediately
/// (#1245). Mirrors [`session_download`]: SFTP uses a dedicated channel, FTP a
/// server-resolved connection (credentials never leaving the backend)
/// and Docker a streaming `docker exec` (#3567).
///
/// `overwrite` as for [`session_download`] (#7734), for the session's
/// `remote_path`.
#[tauri::command]
pub async fn session_upload(
    session_id: String,
    local_path: String,
    remote_path: String,
    overwrite: Option<bool>,
    manager: State<'_, SessionManager>,
    registry: State<'_, TransferRegistry>,
    app_handle: tauri::AppHandle,
) -> Result<String, TerminalError> {
    debug!(
        session_id,
        local_path, remote_path, overwrite, "Session upload"
    );
    start_session_transfer(
        session_id,
        remote_path,
        local_path,
        TransferDirection::Upload,
        overwrite.unwrap_or(false),
        manager,
        registry,
        app_handle,
    )
    .await
}

/// How long the conflict question waits for a replace preview (#9214)
/// before it asks without one.
const REPLACE_PREVIEW_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// Tell, without changing anything, how an upload over the existing
/// `remote_path` of a session would write it (#9214): `inPlace` when the
/// upload can only write the file itself (FTP whose rename does not replace,
/// SFTP without `posix-rename@openssh.com`, a link or hard-link destination,
/// an agent that cannot replace in one step), so a stopped upload leaves it
/// incomplete. The conflict question asks it before "Upload and replace".
///
/// `unknown` whenever it cannot tell: a session with no queued-transfer
/// backend, a preview that fails, or one that takes longer than
/// [`REPLACE_PREVIEW_TIMEOUT`]. Never fails.
#[tauri::command]
pub async fn session_upload_replace_preview(
    session_id: String,
    remote_path: String,
    manager: State<'_, SessionManager>,
) -> Result<ReplacePreview, TerminalError> {
    let Ok(target) = resolve_session_transfer_target(&manager, &session_id).await else {
        return Ok(ReplacePreview::Unknown);
    };
    let preview = tokio::time::timeout(
        REPLACE_PREVIEW_TIMEOUT,
        replace_preview(&target, &remote_path),
    )
    .await
    .unwrap_or(ReplacePreview::Unknown);
    debug!(session_id, remote_path, ?preview, "Upload replace preview");
    Ok(preview)
}

/// The side-effect-free replace preview of a resolved transfer target
/// (#9214).
async fn replace_preview(target: &SessionTransferTarget, remote_path: &str) -> ReplacePreview {
    use termihub_core::files::transfer::ranged::preview_write;
    match target {
        SessionTransferTarget::Sftp(browser) => browser.preview_replace(remote_path).await,
        #[cfg(feature = "ftp")]
        SessionTransferTarget::Ftp(config) => termihub_core::backends::ftp::preview_upload(config),
        SessionTransferTarget::Docker(target) => target.preview_upload(remote_path).await,
        SessionTransferTarget::Ranged(proxy) => preview_write(proxy.as_ref(), remote_path).await,
        SessionTransferTarget::AgentHost(files) => preview_write(files.as_ref(), remote_path).await,
    }
}

/// Report whether a session can drive the rich transfer-queue model — i.e.
/// whether [`session_download`] / [`session_upload`] will register a tracked,
/// pausable/resumable transfer for it rather than the frontend's blocking
/// byte-based fallback.
///
/// Returns `true` for an SFTP-backed (SSH), FTP-backed or Docker-backed session,
/// and for an agent-hosted session whose agent and backend serve ranged slices
/// (#3587); `false` for a byte-based backend (an older agent, or an
/// agent-hosted backend without ranged access) or an unknown session. The
/// frontend uses this to route transfers through the queue, leaving the rest
/// on the byte-based path (#3567).
#[tauri::command]
pub async fn session_supports_transfer_queue(
    session_id: String,
    manager: State<'_, SessionManager>,
) -> Result<bool, TerminalError> {
    Ok(resolve_session_transfer_target(&manager, &session_id)
        .await
        .is_ok())
}

/// Report whether a session's files take a name that is not valid UTF-8 by its
/// bytes (#7853): `true` for an agent-hosted local session (the agent host's own
/// filesystem, whose agent decodes raw addresses), an SFTP session (#7825) and
/// an agent-hosted SSH session on an agent that advertises `sshRawPaths`
/// (#7946); `false` for FTP, Docker and WSL, which decode names lossily or as
/// text, and for an unknown session. The copy engines keep such a name on an
/// upload or a copy from another session only when this is `true`, and skip
/// and report it otherwise.
#[tauri::command]
pub async fn session_keeps_raw_names(
    session_id: String,
    manager: State<'_, SessionManager>,
) -> Result<bool, TerminalError> {
    manager.session_keeps_raw_names(&session_id).await
}

/// Open a remote file in VS Code over a session's SFTP connection: download,
/// open with `--wait`, re-upload on close.
///
/// Session-path mirror of the standalone `vscode_open_remote` — the one
/// `sftp_*`-only command #2312 left without a session equivalent — so an SSH tab
/// can edit a remote file in VS Code straight from its `ConnectionType` session,
/// with no separate `SftpManager` session. Resolves the owned
/// `Arc<SftpFileBrowser>` from the session path and reuses the exact shared
/// download → edit → re-upload flow. Only succeeds for an SFTP-backed session;
/// other backends return a "not supported" error. Completes the step-A backend
/// parity of the #2307 convergence.
#[tauri::command]
pub async fn session_vscode_open_remote(
    session_id: String,
    remote_path: String,
    manager: State<'_, SessionManager>,
    app_handle: tauri::AppHandle,
) -> Result<(), TerminalError> {
    debug!(session_id, remote_path, "Session SFTP open in VS Code");
    let browser = manager.sftp_transfer_browser(&session_id).await?;
    crate::commands::files::open_remote_in_vscode(browser, remote_path, app_handle).await
}

// --- Session-based monitoring commands ---

/// Capabilities of an active session exposed to the frontend.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionCapabilities {
    pub monitoring: bool,
    pub file_browser: bool,
    /// Whether the session can list / terminate processes. Gates the
    /// frontend process table and its kill action.
    pub processes: bool,
}

/// Whether a program in the session now reads a line with its echo off: a
/// password or a code (#6014). `null` when the backend cannot tell, as for a
/// remote session or on Windows; the frontend then reads the prompt's words.
#[tauri::command]
pub async fn session_input_hidden(
    session_id: String,
    manager: State<'_, SessionManager>,
) -> Result<Option<bool>, TerminalError> {
    Ok(manager.session_hidden_input(&session_id).await)
}

/// What runs in the foreground of a local shell's terminal (#6804): the shell
/// itself at its prompt (`isShell`) or the program it runs, by name. `null`
/// when the backend cannot tell (remote sessions, Windows); the close confirm
/// then still asks.
#[tauri::command]
pub async fn session_foreground_program(
    session_id: String,
    manager: State<'_, SessionManager>,
) -> Result<Option<termihub_core::connection::ForegroundProgram>, TerminalError> {
    Ok(manager.session_foreground_program(&session_id).await)
}

/// Return the capabilities of an active session.
#[tauri::command]
pub async fn session_get_capabilities(
    session_id: String,
    manager: State<'_, SessionManager>,
) -> Result<SessionCapabilities, TerminalError> {
    let caps = manager
        .session_capabilities(&session_id)
        .await
        .ok_or_else(|| TerminalError::SessionNotFound(session_id.clone()))?;
    Ok(SessionCapabilities {
        monitoring: caps.monitoring,
        file_browser: caps.file_browser,
        processes: crate::session::process_ops::supports_processes(&manager, &session_id).await,
    })
}

/// List the top processes for a session.
///
/// Read-only: returns the top processes by the query's sort key (CPU or
/// memory), after its optional name / user / pid filter, capped by the core
/// `MAX_PROCESSES` (#9208). The listing says which key ranked it and the cap,
/// so the panel can state "Top 50 by memory". `query` is optional: absent is
/// the top by CPU, unfiltered. Runs on whichever backend owns the session — a
/// local shell via `sysinfo`, or SSH / Docker / WSL via a single `ps` exec —
/// and, for an agent-hosted session, forwards to the agent. A backend with no
/// process capability yields [`ProcessError::NotSupported`].
#[tauri::command]
pub async fn list_processes(
    session_id: String,
    query: Option<ProcessListQuery>,
    manager: State<'_, SessionManager>,
) -> Result<ProcessListing, ProcessError> {
    crate::session::process_ops::list_processes(&manager, &session_id, &query.unwrap_or_default())
        .await
}

/// The cipher, MAC, key exchange and host-key algorithm an SSH session's
/// transport negotiated (#5896), for the status bar's "Connection security"
/// popover, which asks when it opens. `null` for an unknown or non-SSH
/// session and an agent-hosted one on an agent that predates it — the
/// popover then says only "Encrypted (SSH)".
#[tauri::command]
pub async fn get_ssh_algorithms(
    session_id: String,
    manager: State<'_, SessionManager>,
) -> Result<Option<termihub_core::connection::SshNegotiatedAlgorithms>, TerminalError> {
    Ok(manager.ssh_algorithms(&session_id).await)
}

/// The starting directory a local shell could not use and where it started
/// instead (#6757), for the strip above the terminal that offers to edit the
/// connection. `null` when the shell started where it was asked to, for other
/// session types and for an agent-hosted shell on an agent that predates it.
#[tauri::command]
pub async fn get_directory_fallback(
    session_id: String,
    manager: State<'_, SessionManager>,
) -> Result<Option<termihub_core::connection::DirectoryFallback>, TerminalError> {
    Ok(manager.directory_fallback(&session_id).await)
}

/// ModemManager may take the first bytes of a serial session's port right
/// after it opened (#7497), for the note above the terminal. `null` when
/// nothing may probe the port, for other session types and for an
/// agent-hosted port on an agent older than protocol 0.62.0.
#[tauri::command]
pub async fn get_serial_advisory(
    session_id: String,
    manager: State<'_, SessionManager>,
) -> Result<Option<termihub_core::connection::SerialPortAdvisory>, TerminalError> {
    Ok(manager.serial_advisory(&session_id).await)
}

/// What became of SSH agent forwarding for a direct SSH session (#6966): the
/// tab shows a notice when it was skipped for want of a local agent, and the
/// SSH chip's tooltip says "Agent forwarded" while it is requested. `null`
/// when forwarding is off, for an unknown session and for other session types.
#[tauri::command]
pub async fn get_ssh_agent_forwarding(
    session_id: String,
    manager: State<'_, SessionManager>,
) -> Result<Option<termihub_core::connection::SshAgentForwarding>, TerminalError> {
    Ok(manager.ssh_agent_forwarding(&session_id).await)
}

/// The DTR / RTS levels of a serial session (#6753), direct or on an agent
/// (#6761), for the serial rows of the terminal menus. `null` for an unknown
/// session, any other connection type, and an agent that cannot tell (older
/// than protocol 0.49.0, or the port is being reopened), which hides the rows.
#[tauri::command]
pub async fn get_serial_line_state(
    session_id: String,
    manager: State<'_, SessionManager>,
) -> Result<Option<termihub_core::connection::SerialLineState>, TerminalError> {
    let Some(line) = manager.serial_line(&session_id).await else {
        return Ok(None);
    };
    Ok(line.line_state().await.ok())
}

/// Read the DSR / CTS / CD / RI input lines of a direct serial session from
/// the device (#6770). Unlike [`get_serial_line_state`] this is a measurement:
/// on an adapter wired DTR→DSR and RTS→CTS the system tests assert the output
/// levels through it. `null` for an unknown session, any other connection type
/// and an agent-hosted serial session. Waits out a running BREAK or DTR pulse.
#[tauri::command]
pub async fn get_serial_input_lines(
    session_id: String,
    manager: State<'_, SessionManager>,
) -> Result<Option<termihub_core::connection::SerialInputLines>, TerminalError> {
    let Some(control) = manager.serial_line_control(&session_id).await else {
        return Ok(None);
    };
    control
        .read_inputs()
        .await
        .map(Some)
        .map_err(serial_line_error)
}

/// Send a BREAK, set DTR or RTS, or pulse DTR on a serial session (#6753),
/// direct or on an agent (#6761), returning the line levels afterwards. A
/// BREAK or pulse resolves once the line is restored.
#[tauri::command]
pub async fn serial_line_control(
    session_id: String,
    action: termihub_core::connection::SerialLineAction,
    manager: State<'_, SessionManager>,
) -> Result<termihub_core::connection::SerialLineState, TerminalError> {
    let line = manager
        .serial_line(&session_id)
        .await
        .ok_or_else(|| TerminalError::SessionNotFound(session_id.clone()))?;
    line.apply_action(action).await.map_err(serial_line_error)
}

/// Send a telnet command on a telnet session: a break (`IAC BRK`, RFC 854,
/// #9546), which a console server passes on to its serial port as a BREAK, or
/// an Are You There (`IAC AYT`, #9570). Works on a direct telnet session and
/// on one hosted on an agent that advertises `telnetCommands` (#9568). Fails
/// for an unknown session, any other session type and a telnet session on an
/// older agent.
#[tauri::command]
pub async fn send_telnet_command(
    session_id: String,
    command: termihub_core::connection::TelnetCommand,
    manager: State<'_, SessionManager>,
) -> Result<(), TerminalError> {
    manager.send_telnet_command(&session_id, command).await
}

/// A refused line action is the caller's mistake; a port failure is I/O.
fn serial_line_error(err: termihub_core::connection::SerialLineError) -> TerminalError {
    use termihub_core::connection::SerialLineError;
    match err {
        SerialLineError::Io(e) => TerminalError::Io(e),
        SerialLineError::Remote(message) => TerminalError::RemoteError(message),
        other => TerminalError::InvalidParams(other.to_string()),
    }
}

/// Terminate a process in a session.
///
/// Destructive. `signal` is limited to SIGTERM / SIGKILL and is delivered to the
/// **exact** `pid` — never a name-matched sweep. The frontend gates this behind a
/// mandatory confirm modal; this command is the backend of that action. Every
/// failure surfaces as a typed [`ProcessError`] — a missing process, a
/// permission refusal, or an unsupported backend are all reported honestly,
/// never silently swallowed.
#[tauri::command]
pub async fn kill_process(
    session_id: String,
    pid: u32,
    signal: KillSignal,
    manager: State<'_, SessionManager>,
) -> Result<(), ProcessError> {
    info!(session_id, pid, ?signal, "Killing process");
    crate::session::process_ops::kill_process(&manager, &session_id, pid, signal).await
}

/// Start session-based monitoring, folding stats into the system-monitor region.
///
/// `interval_ms` sets the collection cadence for this monitor; when omitted the
/// provider's default interval is used (#1233).
#[tauri::command]
pub async fn session_monitoring_open(
    session_id: String,
    host: Option<String>,
    interval_ms: Option<u64>,
    run_location: Option<crate::run_location::RunLocation>,
    app_handle: tauri::AppHandle,
    manager: State<'_, SessionManager>,
) -> Result<(), TerminalError> {
    let run_location = run_location.unwrap_or_default();
    info!(session_id, interval_ms = ?interval_ms, ?run_location, "Starting session monitoring");
    // Server-authority (#2224): the server now owns monitor entry creation. Fold
    // `open` at the source with the UI-only `host` label the client threads
    // through, so the `connecting` entry appears in the shared `SystemMonitorStore`
    // (and its `system-monitors` region) before the possibly-slow provider
    // subscription, priming any cached stats. The connect outcome then settles the
    // same entry `opened`/`openFailed`. The region is now authoritative — the
    // frontend no longer creates the entry client-side.
    fold_monitor_transition(&app_handle, |store| {
        store.open(&session_id, host.clone(), interval_ms);
    });
    match manager
        .start_session_monitoring(&session_id, interval_ms, run_location, app_handle.clone())
        .await
    {
        Ok(()) => {
            fold_monitor_transition(&app_handle, |store| store.opened(&session_id));
            Ok(())
        }
        Err(e) => {
            fold_monitor_transition(&app_handle, |store| {
                store.open_failed(&session_id, Some(e.to_string()));
            });
            Err(e)
        }
    }
}

/// Stop session-based monitoring.
#[tauri::command]
pub async fn session_monitoring_close(
    session_id: String,
    app_handle: tauri::AppHandle,
    manager: State<'_, SessionManager>,
) -> Result<(), TerminalError> {
    info!(session_id, "Stopping session monitoring");
    let result = manager.stop_session_monitoring(&session_id).await;
    // Server-authority fold (#2376): drop the entry from the shared store at the
    // source (retaining the stats cache, as the store's `close` does). Additive —
    // the client `monitor.close` mirror stays in place.
    fold_monitor_transition(&app_handle, |store| store.close(&session_id));
    result
}

/// Pause or resume a session monitor's collection loop (#1233).
#[tauri::command]
pub async fn session_monitoring_set_paused(
    session_id: String,
    paused: bool,
    app_handle: tauri::AppHandle,
    manager: State<'_, SessionManager>,
) -> Result<(), TerminalError> {
    info!(session_id, paused, "Setting session monitoring paused");
    manager
        .set_session_monitoring_paused(&session_id, paused)
        .await?;
    // Server-authority fold (#2376): mirror the pause/resume into the shared store
    // at the source (additive; the collector loop also emits the authoritative
    // `Paused`/`Live` status, folded by the push task).
    fold_monitor_transition(&app_handle, |store| store.set_paused(&session_id, paused));
    Ok(())
}

/// Change a session monitor's refresh interval (#1233).
#[tauri::command]
pub async fn session_monitoring_set_interval(
    session_id: String,
    interval_ms: u64,
    app_handle: tauri::AppHandle,
    manager: State<'_, SessionManager>,
) -> Result<(), TerminalError> {
    info!(
        session_id,
        interval_ms, "Setting session monitoring interval"
    );
    manager
        .set_session_monitoring_interval(&session_id, interval_ms)
        .await?;
    // Server-authority fold (#2376): mirror the new cadence into the shared store
    // at the source (additive).
    fold_monitor_transition(&app_handle, |store| {
        store.set_interval(&session_id, interval_ms)
    });
    Ok(())
}

/// Cancel a session monitor's in-flight connect / collect (#1233).
#[tauri::command]
pub async fn session_monitoring_cancel(
    session_id: String,
    app_handle: tauri::AppHandle,
    manager: State<'_, SessionManager>,
) -> Result<(), TerminalError> {
    info!(session_id, "Cancelling session monitoring connect");
    let result = manager.cancel_session_monitoring(&session_id).await;
    // Server-authority fold (#2376): a cancel tears the monitor down (the frontend
    // `cancelMonitoring` disconnects), so drop the entry from the shared store at
    // the source. Additive — the client teardown's `monitor.close` mirror stays.
    fold_monitor_transition(&app_handle, |store| store.close(&session_id));
    result
}

// --- Session output logging commands (#1960) ---

/// Start writing a session's output to a file.
///
/// `path` is the destination; when omitted a new `<name>-<timestamp>.log`
/// under the platform log directory's `sessions` subfolder is used, after that
/// folder is swept with the retention limits from the settings (#7761).
/// `name` is the tab's title (or the saved connection's name), so the file is
/// called what the user calls the terminal; without it the session's built
/// title is used. A default transcript never shares a file with another
/// session (#10232). `timestamps` prefixes each line with a wall-clock stamp.
/// Returns the resolved transcript path.
#[tauri::command]
pub async fn session_logging_start(
    session_id: String,
    path: Option<String>,
    timestamps: Option<bool>,
    name: Option<String>,
    manager: State<'_, SessionManager>,
    conn_manager: State<'_, ConnectionManager>,
) -> Result<String, TerminalError> {
    info!(session_id, timestamps = ?timestamps, "Starting session logging");
    let retention = crate::session::session_log::retention_policy(&conn_manager.get_settings());
    let resolved = manager
        .start_session_logging(
            &session_id,
            path.map(std::path::PathBuf::from),
            name.as_deref(),
            timestamps.unwrap_or(false),
            &retention,
        )
        .await?;
    Ok(resolved.to_string_lossy().into_owned())
}

/// Stop writing a session's output to a file.
///
/// Returns the transcript path if logging was active, else `null`.
#[tauri::command]
pub fn session_logging_stop(
    session_id: String,
    manager: State<'_, SessionManager>,
) -> Option<String> {
    info!(session_id, "Stopping session logging");
    manager
        .stop_session_logging(&session_id)
        .map(|p| p.to_string_lossy().into_owned())
}

/// Current logging status for a session, or `null` when not logging.
#[tauri::command]
pub fn session_logging_status(
    session_id: String,
    manager: State<'_, SessionManager>,
) -> Option<SessionLogStatus> {
    manager.session_logging_status(&session_id)
}

// --- Persistent session commands ---

/// Start a persistent session for a saved connection.
///
/// Creates the backend process and registers it in the persistent session
/// registry. Returns the new session ID. Idempotent: if the connection is
/// already running, the existing session ID is returned.
#[tauri::command]
pub async fn start_persistent_session(
    connection_id: String,
    type_id: String,
    mut settings: Value,
    agent_id: Option<String>,
    app_handle: tauri::AppHandle,
    manager: State<'_, SessionManager>,
    conn_manager: State<'_, ConnectionManager>,
) -> Result<String, TerminalError> {
    info!(connection_id, type_id, agent_id = ?agent_id, "Starting persistent session");
    prepare_persistent_settings(&conn_manager, &connection_id, &mut settings)?;
    manager
        .start_persistent_session(
            &connection_id,
            &type_id,
            settings,
            agent_id.as_deref(),
            app_handle,
        )
        .await
}

/// Complete the settings of saved connection `connection_id` for a persistent
/// session's connect, as `create_connection` does for a regular session: put
/// back the schema field secrets stored for it (#4289, #4454) and expand its
/// saved-connection jump-host references to inline hops (#940).
///
/// Passing `connection_id` as the root does both: `resolve_jump_host_refs`
/// restores the root's saved secrets first, and seeds the visited set with it
/// so a hop that references its own connection is rejected as circular.
fn prepare_persistent_settings(
    conn_manager: &ConnectionManager,
    connection_id: &str,
    settings: &mut Value,
) -> Result<(), TerminalError> {
    conn_manager
        .resolve_jump_host_refs(settings, Some(connection_id))
        .map_err(|e| TerminalError::ConnectionFailed(e.to_string()))
}

/// Adopt an already-running agent session into the persistent registry.
///
/// Use when the frontend discovers a surviving agent session (e.g. via the
/// sidebar's Active Sessions list) and wants to re-attach to it with
/// scrollback replay. The agent's session is linked to the desktop's
/// `connectionId` without spawning a new backend session.
#[tauri::command]
pub async fn adopt_persistent_session(
    connection_id: String,
    agent_id: String,
    agent_session_id: String,
    app_handle: tauri::AppHandle,
    manager: State<'_, SessionManager>,
) -> Result<String, TerminalError> {
    info!(
        connection_id,
        agent_id, agent_session_id, "Adopting persistent session"
    );
    manager
        .adopt_persistent_session(&connection_id, &agent_id, &agent_session_id, app_handle)
        .await
}

/// Stop a persistent session for a saved connection.
///
/// Closes the backend process and removes the persistent registry entry.
/// All attached tabs receive the `terminal-exit` event and transition to
/// the disconnected state. No-op if the session is not registered.
#[tauri::command]
pub async fn stop_persistent_session(
    connection_id: String,
    app_handle: tauri::AppHandle,
    manager: State<'_, SessionManager>,
) -> Result<(), TerminalError> {
    info!(connection_id, "Stopping persistent session");
    manager
        .stop_persistent_session(&connection_id, app_handle)
        .await
}

/// Register `tab_id` as attached to the persistent session for `connection_id`.
///
/// Returns an error if the session is no longer alive (the frontend should
/// transition the connection state to `error` and let the user restart).
#[tauri::command]
pub async fn attach_persistent_tab(
    connection_id: String,
    tab_id: String,
    app_handle: tauri::AppHandle,
    manager: State<'_, SessionManager>,
) -> Result<u32, TerminalError> {
    debug!(connection_id, tab_id, "Attaching tab to persistent session");
    let attach = manager
        .attach_persistent_tab(&connection_id, &tab_id, app_handle.clone())
        .await?;
    if attach.held_by_peer {
        // #3404: another desktop holds the session — the tab rests in
        // the explicit `Evicted` state with Reclaim, not an attach error.
        crate::session_projection::projection::fold_agent_session_held_by_peer(
            &app_handle,
            &tab_id,
            Some(attach.session_id.clone()),
            true,
        );
    }
    Ok(attach.count)
}

/// Unregister `tab_id` from its persistent session, keeping the backend process alive.
///
/// The caller must pass `session_id` (not `connection_id`) so the backend can
/// locate the record without requiring a full connection lookup.
#[tauri::command]
pub async fn detach_persistent_tab(
    session_id: String,
    tab_id: String,
    app_handle: tauri::AppHandle,
    manager: State<'_, SessionManager>,
) -> Result<u32, TerminalError> {
    debug!(session_id, tab_id, "Detaching tab from persistent session");
    manager
        .detach_persistent_tab(&session_id, &tab_id, app_handle)
        .await
}

/// The scrollback of an agent-hosted session, for a repaint: what this desktop
/// captured, extended back with the agent's own buffer (`session.getBuffer`),
/// and where it ends in the session's output stream (#5990).
///
/// The bytes cross IPC as a base64 (standard alphabet, padded) string, which the
/// frontend decodes in `app/src/services/api.ts`: the ~4–6x JSON number-array bloat
/// on a buffer that can reach the 1 MiB ring-buffer ceiling is avoided.
#[tauri::command]
pub async fn get_agent_session_buffer(
    session_id: String,
    manager: State<'_, SessionManager>,
) -> Result<crate::session::output_capture::ScrollbackReplay, TerminalError> {
    manager.get_remote_session_buffer(&session_id).await
}

/// The agent's own session id of each agent-hosted session among the desktop
/// `session_ids`, keyed by desktop session id (#5960), so the sidebar can mark
/// the agent's "Active sessions" rows an open tab shows. A tab a user agent
/// Disconnect ended has no desktop session; for each such `tab_ids` entry the
/// agent session it still shows is added, keyed by tab id (#7452).
#[tauri::command]
pub async fn agent_session_ids(
    session_ids: Vec<String>,
    tab_ids: Option<Vec<String>>,
    manager: State<'_, SessionManager>,
) -> Result<std::collections::HashMap<String, String>, TerminalError> {
    let mut ids = manager.agent_session_ids(&session_ids).await;
    ids.extend(manager.parked_agent_session_ids(tab_ids.as_deref().unwrap_or_default()));
    Ok(ids)
}

/// Whether the connect that opened `session_id` resumed the tab's own agent
/// session after a user agent Disconnect, rather than starting a new one
/// (#5953). One-shot: the tab asks once, right after its reconnect, to repaint
/// the session's own scrollback and say "session resumed".
#[tauri::command]
pub fn take_resumed_agent_session(session_id: String, manager: State<'_, SessionManager>) -> bool {
    manager.take_resumed_session(&session_id)
}

#[cfg(test)]
mod tests {
    use super::{
        container_list_error, decode_file_bytes, encode_file_bytes, initial_connect_tab_id,
        killed_disconnect_tab_id, late_session_reason, parse_container_runtime,
        prepare_persistent_settings, shell_path_problem_name,
    };
    use termihub_core::config::ContainerRuntime;
    use termihub_core::errors::SessionError;
    use termihub_core::session::shell_start::ShellProgramProblem;

    /// The names the frontend's `ShellPathProblem` union expects (#7896).
    #[test]
    fn shell_path_problems_have_their_wire_names() {
        assert_eq!(
            shell_path_problem_name(ShellProgramProblem::NotFound),
            "notFound"
        );
        assert_eq!(
            shell_path_problem_name(ShellProgramProblem::IsDirectory),
            "isDirectory"
        );
        assert_eq!(
            shell_path_problem_name(ShellProgramProblem::NotExecutable),
            "notExecutable"
        );
    }

    #[test]
    fn container_runtime_parses_like_the_backend() {
        assert_eq!(parse_container_runtime(None), ContainerRuntime::Auto);
        assert_eq!(
            parse_container_runtime(Some("auto")),
            ContainerRuntime::Auto
        );
        assert_eq!(
            parse_container_runtime(Some("docker")),
            ContainerRuntime::Docker
        );
        assert_eq!(
            parse_container_runtime(Some("podman")),
            ContainerRuntime::Podman
        );
        assert_eq!(
            parse_container_runtime(Some("bogus")),
            ContainerRuntime::Auto
        );
    }

    #[test]
    fn container_list_error_unwraps_spawn_failed() {
        assert_eq!(
            container_list_error(SessionError::SpawnFailed("daemon unreachable".into())),
            "daemon unreachable"
        );
        assert_eq!(
            container_list_error(SessionError::AuthFailed),
            SessionError::AuthFailed.to_string()
        );
    }

    /// File bytes cross IPC as base64: `session_read_file` returns
    /// base64 and `session_write_file` accepts base64. The encode/decode pair
    /// must round-trip arbitrary bytes — including high bytes (>127) and
    /// non-UTF8 sequences — byte-for-byte, or file contents corrupt on save.
    #[test]
    fn file_bytes_base64_round_trip_is_byte_exact() {
        let cases: Vec<Vec<u8>> = vec![
            Vec::new(),                              // empty file → ""
            b"hello world".to_vec(),                 // plain ASCII
            "héllo — 日本語 🎉".as_bytes().to_vec(), // UTF-8 multi-byte
            vec![0x00, 0x7f, 0x80, 0xfe, 0xff],      // boundary + high bytes
            vec![0xff, 0xfe, 0xc0, 0xc1, 0x80],      // invalid-as-UTF8 bytes
            (0u16..=255).map(|b| b as u8).collect(), // every byte value
        ];

        for bytes in cases {
            let encoded = encode_file_bytes(&bytes);
            // Wire form is a compact base64 string, not a JSON number-array.
            assert!(encoded.is_ascii(), "base64 must be ASCII");
            let decoded = decode_file_bytes(&encoded).expect("valid base64 must decode");
            assert_eq!(
                decoded, bytes,
                "file-bytes base64 round-trip must be byte-exact"
            );
        }
    }

    /// Malformed base64 on the write path is surfaced as an error, never a panic
    /// or a silently truncated write.
    #[test]
    fn decode_file_bytes_rejects_invalid_base64() {
        assert!(decode_file_bytes("not valid base64!!!").is_err());
    }

    #[test]
    fn killed_disconnect_folds_only_for_an_intentional_kill_with_a_tab() {
        // Intentional kill of a tab-bearing session → fold disconnect for that tab.
        assert_eq!(
            killed_disconnect_tab_id(true, Some("tab-1".to_string())),
            Some("tab-1".to_string())
        );
        // Non-intentional close (tab close / cleanup) → never fold, even with a tab.
        assert_eq!(
            killed_disconnect_tab_id(false, Some("tab-1".to_string())),
            None
        );
        // Intentional kill of a session with no tab mapping → nothing to address.
        assert_eq!(killed_disconnect_tab_id(true, None), None);
        // Non-intentional close of a tabless session → None.
        assert_eq!(killed_disconnect_tab_id(false, None), None);
    }

    /// After the Phase-2 retype, `is_ssh_key_encrypted`
    /// funnels the inner detector's `String` errors (and the spawn-blocking
    /// `JoinError`) into `TerminalError::InternalError`. The command must still
    /// surface the exact human text it produced before — only gaining the typed
    /// `Internal error:` prefix and the machine-classifiable `internal_error`
    /// code that the structured IPC envelope (#3168) carries.
    #[test]
    fn is_ssh_key_encrypted_errors_map_to_internal_error_preserving_text() {
        use super::TerminalError;

        // The inner detector surfaces messages like "Cannot read key file: …".
        let inner = TerminalError::InternalError("Cannot read key file: no such file".to_string());
        let value: serde_json::Value =
            serde_json::from_str(&serde_json::to_string(&inner).expect("serialize"))
                .expect("valid JSON envelope");
        assert_eq!(value["code"], "internal_error");
        assert_eq!(
            value["message"],
            "Internal error: Cannot read key file: no such file"
        );

        // The spawn-blocking JoinError arm keeps its "Encryption-detection task
        // failed: …" wording under the same typed prefix + code.
        let join =
            TerminalError::InternalError("Encryption-detection task failed: panicked".to_string());
        let value: serde_json::Value =
            serde_json::from_str(&serde_json::to_string(&join).expect("serialize"))
                .expect("valid JSON envelope");
        assert_eq!(value["code"], "internal_error");
        assert_eq!(
            value["message"],
            "Internal error: Encryption-detection task failed: panicked"
        );
    }

    /// `get_agent_session_buffer` now propagates the `SessionManager`'s typed
    /// `TerminalError` directly (dropping the old `.map_err(|e| e.to_string())`),
    /// so a missing session keeps its "Session not found: …" text while now also
    /// carrying the stable `session_not_found` code instead of an opaque string.
    #[test]
    fn get_agent_session_buffer_missing_session_keeps_text_and_gains_code() {
        use super::TerminalError;

        let err = TerminalError::SessionNotFound("sess-42".to_string());
        let value: serde_json::Value =
            serde_json::from_str(&serde_json::to_string(&err).expect("serialize"))
                .expect("valid JSON envelope");
        assert_eq!(value["code"], "session_not_found");
        assert_eq!(value["message"], "Session not found: sess-42");
    }

    #[test]
    fn late_session_is_closed_only_after_its_window_or_the_app_is_gone() {
        assert_eq!(late_session_reason(true, false), None);
        assert_eq!(
            late_session_reason(false, false),
            Some("its window was closed")
        );
        assert_eq!(
            late_session_reason(true, true),
            Some("termiHub is quitting")
        );
        assert_eq!(
            late_session_reason(false, true),
            Some("termiHub is quitting")
        );
    }

    #[test]
    fn initial_connect_tab_id_folds_only_the_initial_attempt() {
        // Initial attempt (retry 0) of a tab-bearing connect → fold that tab.
        assert_eq!(
            initial_connect_tab_id(Some("tab-1:0")),
            Some("tab-1".to_string())
        );
        // A reconnect attempt (retry > 0) is owned by the client + backend timer.
        assert_eq!(initial_connect_tab_id(Some("tab-1:2")), None);
        // No connect_id (e.g. internal agent-setup session) → None.
        assert_eq!(initial_connect_tab_id(None), None);
        // A connect_id not carrying the tab-id:retry form → None.
        assert_eq!(initial_connect_tab_id(Some("no-colon")), None);
    }

    /// A persistent session of a saved connection connects with the field
    /// secrets stored for it (#4454) — here an inline jump-host hop's password,
    /// which lives only in the credential store, not in the loaded settings.
    #[test]
    fn persistent_session_settings_restore_saved_field_secrets() {
        use crate::connection::config::SavedConnection;
        use crate::connection::manager::ConnectionManager;
        use crate::connection::recording_credential_store::RecordingStore;
        use crate::terminal::backend::ConnectionConfig;
        use serde_json::json;
        use std::sync::Arc;

        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(RecordingStore::default());
        let mgr = ConnectionManager::new_for_test(dir.path(), store).unwrap();
        let id = mgr
            .save_connection(SavedConnection {
                favorite: false,
                extra: Default::default(),
                icon: None,
                icon_color: None,
                icon_emoji: None,
                description: None,
                last_used_at: None,
                id: "Target".to_string(),
                name: "Target".to_string(),
                config: ConnectionConfig {
                    type_id: "ssh".to_string(),
                    settings: json!({ "host": "target", "username": "me", "authMethod": "key",
                        "proxyJump": [{ "host": "bastion", "username": "ops",
                                        "authMethod": "password", "password": "hop-pw" }] }),
                },
                folder_id: None,
                terminal_options: None,
                source_file: None,
            })
            .unwrap();
        let loaded = mgr
            .get_all()
            .unwrap()
            .connections
            .into_iter()
            .find(|c| c.id == id)
            .unwrap();
        let mut settings = loaded.config.settings;
        assert!(settings["proxyJump"][0].get("password").is_none());

        prepare_persistent_settings(&mgr, &id, &mut settings).unwrap();

        assert_eq!(settings["proxyJump"][0]["password"], "hop-pw");
    }

    /// The download commands refuse a destination that walks out of its
    /// folder (#7293), and accept an ordinary file inside it.
    #[test]
    fn download_destination_is_contained() {
        let dir = tempfile::tempdir().expect("tempdir");
        let escape = dir.path().join("a").join("..").join("..").join("x.txt");
        assert!(matches!(
            super::ensure_download_destination(&escape.to_string_lossy()),
            Err(crate::utils::errors::TerminalError::InvalidParams(_))
        ));
        let fine = dir.path().join("x.txt");
        assert!(super::ensure_download_destination(&fine.to_string_lossy()).is_ok());
    }
}
