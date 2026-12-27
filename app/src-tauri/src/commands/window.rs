//! Multi-window Tauri commands (#1900).
//!
//! The frontend seam for the multi-window foundation: create native windows,
//! broker the `session_id → owning_window` ownership handshake, ferry tab
//! hand-off records between windows, and replay a session's scrollback into a
//! freshly re-parented view. See [`crate::window`] for the coordinator.

use serde::Serialize;
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::commands::remote_desktop::release_on_takeover;
use crate::commands::window_drop::{placement_for_drop, ClientPoint, WindowPlacement};
use crate::commands::window_geometry::{
    placement_for_saved, read_window_geometry, seed_restored_geometry,
};
use crate::session::graphical_manager::GraphicalSessionManager;
use crate::session::manager::SessionManager;
use crate::utils::errors::TerminalError;
use crate::window::events::WindowEventSink;
use crate::window::quit::{
    finish_if_ready, start_restart_flow, QuitCoordinator, QuitReason, QUIT_CANCELLED_EVENT,
};
use crate::window::{
    elect_session_saver, handoff_refused_message, superseded_notification, HandoffRecord,
    HandoffTarget, WindowLayoutReport, WindowManager, MAIN_WINDOW_LABEL,
};
use crate::workspace::config::WorkspaceWindowGeometry;

/// A window known to the app, as reported to the frontend window picker.
///
/// The display name is derived from the label by the frontend; the tab count is
/// the value the window last reported via [`report_window_tab_count`] (#1910),
/// so the "Move to Window ▸" picker can show a live "N tabs" / "empty" hint
/// sourced from real per-window state rather than a placeholder.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct WindowInfo {
    /// The window's runtime label (`main`, `win-2`, …).
    pub label: String,
    /// The window's live tab count, or `None` if it has not reported one yet
    /// (a window that just booted and has not drawn its tabs).
    #[cfg_attr(test, ts(optional = nullable))]
    pub tab_count: Option<usize>,
    /// The title of the window's active tab (#8681), or `None` when it has no
    /// tab or has not reported yet. The window pickers show it as a hint.
    #[cfg_attr(test, ts(optional = nullable))]
    pub active_tab_title: Option<String>,
}

/// Open a new native window loading the same frontend bundle.
///
/// If a hand-off record is supplied it is queued for the new window, which
/// drains it on boot via [`take_pending_handoffs`]. Returns the new window's
/// unique label so the caller can address it, once the window exists.
///
/// With a `drop_point` (a tab torn off the calling window, #7059) the new
/// window opens under that point, sized like the calling window and clamped
/// onto the monitor under the point. With a saved `geometry` (a window brought
/// back by a restore, #7057) it opens at that rect, clamped onto a connected
/// monitor. Without either the OS places it.
///
/// # Why this command is `async` (#4024)
///
/// Tauri runs a **synchronous** command on the main thread, inside the
/// WebView2 IPC callback on Windows. Building a `WebviewWindow` there deadlocks
/// WebView2 (documented on `WebviewWindowBuilder::new`): the new webview never
/// finishes initialising and the calling window stops answering. Wrapping the
/// build in `run_on_main_thread` does not help — from the main thread Tauri runs
/// the closure inline. An `async` command runs on the async runtime instead, and
/// `build()` from a non-main thread hands the creation to the event loop and
/// waits for it, which is Windows-safe and still creates the window on the main
/// thread that Linux/GTK and macOS require.
///
/// The guard test `window_creation_is_only_reachable_from_async_commands` (in
/// this module) fails the build if any command that builds a window is sync.
#[tauri::command]
pub async fn open_window(
    app: AppHandle,
    window: WebviewWindow,
    window_manager: State<'_, WindowManager>,
    handoff: Option<HandoffRecord>,
    restore: Option<serde_json::Value>,
    drop_point: Option<ClientPoint>,
    geometry: Option<WorkspaceWindowGeometry>,
) -> Result<String, String> {
    let placement = match (drop_point, geometry.as_ref()) {
        (Some(point), _) => placement_for_drop(&window, point),
        (None, Some(saved)) => placement_for_saved(&window, saved),
        (None, None) => None,
    };
    let label = window_manager.next_label();
    if let Some(record) = handoff {
        window_manager.queue_handoff(&label, record);
    }
    // A restore-spawned window carries the tab groups it should hydrate on boot
    // (#1925), drained via `take_pending_window_restore`.
    if let Some(groups) = restore {
        window_manager.queue_restore(&label, groups);
    }

    let built = match build_app_window(&app, &label, placement) {
        Ok(built) => built,
        Err(e) => {
            tracing::error!("Failed to create window {label}: {e}");
            // Nothing will ever drain the queues of a window that does not exist.
            let _ = window_manager.take_handoffs(&label);
            let _ = window_manager.take_restore(&label);
            window_manager.release_label(&label);
            return Err(format!("Failed to create window {label}: {e}"));
        }
    };
    // The rect a restored window opens at is the one it returns to when it is
    // un-maximized (#7329), also when it is maximized right below.
    if let (None, Some(saved)) = (drop_point, geometry.as_ref()) {
        seed_restored_geometry(&label, &window, saved);
    }
    // A restored window that was maximized opens maximized again (#7057).
    if geometry.is_some_and(|g| g.maximized) {
        if let Err(e) = built.maximize() {
            tracing::warn!("Failed to maximize restored window {label}: {e}");
        }
    }

    // Notify every open window that the window set changed so the status-bar
    // affordance (#1902) can refresh its count. The matching close-side emit
    // lives in the `Destroyed` RunEvent handler in `lib.rs`.
    if let Err(e) = app.windows_changed() {
        tracing::warn!("Failed to emit windows-changed for {label}: {e}");
    }

    Ok(label)
}

/// The new-window policy for every termiHub webview: deny (#7759).
///
/// External links open in the user's browser through `open_external_url`,
/// never in a webview. A `window.open` reaching the webview means something
/// bypassed that path, so it is refused and logged. The main window, created
/// from `tauri.conf.json`, has no handler; wry then refuses new windows on
/// every platform (WebView2 marks the request handled without a window,
/// WKWebView and WebKitGTK create none), which this makes explicit for the
/// windows built here.
pub(crate) fn deny_new_window<R: tauri::Runtime>(url: &tauri::Url) -> NewWindowResponse<R> {
    tracing::warn!(url = %url, "Denied a webview request to open a new window");
    NewWindowResponse::Deny
}

/// Open an empty window from the native side (macOS only): File ▸ New Window
/// (#8681) and a Dock reopen with no window left (#1903).
///
/// The same steps as an [`open_window`] call without a hand-off: take the next
/// label, build the window, free the label again if the build fails, and tell
/// every window the window set changed. macOS runs these handlers on the main
/// thread, where building a window is safe; the Windows WebView2 deadlock
/// (#4024) cannot apply.
#[cfg(target_os = "macos")]
pub(crate) fn open_blank_window(app: &AppHandle) -> Result<String, String> {
    let window_manager = app.state::<WindowManager>();
    let label = window_manager.next_label();
    if let Err(e) = build_app_window(app, &label, None) {
        window_manager.release_label(&label);
        return Err(format!("Failed to create window {label}: {e}"));
    }
    if let Err(e) = app.windows_changed() {
        tracing::warn!("Failed to emit windows-changed for {label}: {e}");
    }
    Ok(label)
}

/// Build a standard termiHub window (same bundle, title and sizes everywhere).
///
/// **Windows:** must not be called from a synchronous command or an event-loop
/// handler — WebView2 deadlocks (#4024). Call it from an `async` command (or a
/// spawned thread/task). The guard test in this module enforces this for every
/// `#[tauri::command]` in the crate.
///
/// `placement` puts the window at a chosen spot and size (see
/// [`WindowPlacement`]); `None` keeps the default 1280×800 at the OS's spot.
pub(crate) fn build_app_window(
    app: &AppHandle,
    label: &str,
    placement: Option<WindowPlacement>,
) -> tauri::Result<WebviewWindow> {
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title("termiHub")
        .min_inner_size(800.0, 600.0);
    let builder = match placement {
        Some(p) => builder.inner_size(p.width, p.height).position(p.x, p.y),
        None => builder.inner_size(1280.0, 800.0),
    };
    // The saved theme's title bar and background from the first frame (#7187,
    // #9053); the window then follows live theme changes itself. On macOS the
    // builder's theme would set the whole app's appearance, so the window gets
    // its own once built.
    let os_dark = app
        .webview_windows()
        .values()
        .find_map(|w| w.theme().ok())
        .is_none_or(|t| t == tauri::Theme::Dark);
    let appearance = crate::window::chrome::appearance_for_new_window(os_dark);
    let builder = builder.background_color(appearance.background);
    #[cfg(not(target_os = "macos"))]
    let builder = builder.theme(appearance.theme);
    let window = builder
        // No webview ever opens a popup (#7759): a `window.open` from page code
        // (e.g. a terminal link activated outside the app's own link flow) is
        // denied here, not turned into an in-app window that loads a remote page.
        .on_new_window(|url, _features| deny_new_window(&url))
        // Same in-memory web data store as the main window in portable mode on
        // macOS (#5764): WKWebView cannot move its data folder.
        .incognito(crate::utils::app_dirs::use_ephemeral_webview_store(
            &crate::utils::portable::detect_app_mode()
                .unwrap_or(crate::utils::portable::AppMode::Installed),
        ))
        .build()?;
    #[cfg(target_os = "macos")]
    if let Err(e) = crate::window::chrome::apply_window_theme(&window, appearance.theme) {
        tracing::warn!("Failed to set the new window's title bar theme: {e}");
    }
    Ok(window)
}

/// Claim `session_id` for the **calling** window (the grant side of the
/// ownership handshake). Returns the previous owner, if any.
#[tauri::command]
pub fn claim_session(
    session_id: String,
    window: WebviewWindow,
    window_manager: State<'_, WindowManager>,
) -> Option<String> {
    let previous = claim_session_for(
        &window_manager,
        window.app_handle(),
        &session_id,
        window.label(),
    );
    let app = window.app_handle();
    // #3402: control of a graphical session moved to this window — release
    // whatever the previous controller still held on the remote (the evicted
    // window can no longer send the key-up / button-up itself). Input this
    // window holds is kept. A terminal session id is a silent no-op.
    if previous.as_deref() != Some(window.label()) {
        if let Some(graphical) = app.try_state::<GraphicalSessionManager>() {
            let graphical = (*graphical).clone();
            let session_id = session_id.clone();
            let new_owner = window.label().to_string();
            tauri::async_runtime::spawn(async move {
                release_on_takeover(&graphical, &session_id, &new_owner).await;
            });
        }
    }
    previous
}

/// The claim handshake behind [`claim_session`], over an injectable sink.
///
/// The map is updated **before** any event fires, so a window that reacts to
/// `session-ownership-changed` by re-reading the owners already sees the claim.
pub(crate) fn claim_session_for(
    window_manager: &WindowManager,
    sink: &dyn WindowEventSink,
    session_id: &str,
    label: &str,
) -> Option<String> {
    let previous = window_manager.claim(session_id, label);
    // Push the ownership change to every window (#1985) so a non-owning window
    // refreshes its `session → window` mirror immediately, instead of only once
    // a `transfer-progress` event happens to flow (which caused a brief flash).
    if let Err(e) = sink.session_ownership_changed() {
        tracing::warn!("Failed to emit session-ownership-changed on claim: {e}");
    }
    // #3368: if this claim superseded a *different* window, tell that
    // window it lost the session. It is now *evicted* for that session — its
    // `resize` and `send_input` are denied (`may_resize` / `may_send_input` →
    // false) and it shows "Taken over by another window" with a Reclaim button.
    // Reclaim is simply this same command issued from the evicted window; nothing
    // claims automatically, so control never ping-pongs between windows.
    if let Some((target, payload)) = superseded_notification(previous.clone(), label, session_id) {
        if let Err(e) = sink.session_ownership_superseded(&target, payload) {
            tracing::warn!("Failed to emit session-ownership-superseded to {target}: {e}");
        }
    }
    previous
}

/// Release `session_id` from the **calling** window. No-op unless the calling
/// window is the current owner. Returns `true` if an entry was removed.
#[tauri::command]
pub fn release_session(
    session_id: String,
    window: WebviewWindow,
    window_manager: State<'_, WindowManager>,
) -> bool {
    release_session_for(
        &window_manager,
        window.app_handle(),
        &session_id,
        window.label(),
    )
}

/// The release behind [`release_session`], over an injectable sink.
pub(crate) fn release_session_for(
    window_manager: &WindowManager,
    sink: &dyn WindowEventSink,
    session_id: &str,
    label: &str,
) -> bool {
    let removed = window_manager.release(session_id, label);
    // Only a real removal changed the map; a non-owner no-op release does not.
    if removed {
        if let Err(e) = sink.session_ownership_changed() {
            tracing::warn!("Failed to emit session-ownership-changed on release: {e}");
        }
    }
    removed
}

/// A snapshot of the full `session_id → owning_window_label` map (#1926).
///
/// The Open Connections panel reads this once when it opens to stamp each
/// session row with an owning-window badge (and a "focus owning window"
/// affordance). Since #1939 every window claims the sessions it renders, so this
/// normally covers every live session — a session lacks an entry only in the
/// brief moment before its rendering tab has claimed it, and its row shows no
/// window badge until then.
#[tauri::command]
pub fn list_session_owners(
    window_manager: State<'_, WindowManager>,
) -> std::collections::HashMap<String, String> {
    window_manager.all_owners()
}

/// Bring the window addressed by `label` to the foreground (#1926).
///
/// The "focus owning window" affordance in the Open Connections panel calls this
/// to surface the window that owns a session. Unminimizes first so a minimized
/// window is restored, then shows and focuses it. A `label` with no live window
/// (it was closed between the panel opening and the click) is a no-op.
#[tauri::command]
pub fn focus_window(app: AppHandle, label: String) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(&label) {
        window.unminimize().map_err(|e| e.to_string())?;
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// List all currently open windows, each with its last-reported tab count.
///
/// The tab count is whatever the owning window last pushed via
/// [`report_window_tab_count`] (#1910); a window that has not reported yet
/// carries `None`, which the picker renders as no hint until its first report.
#[tauri::command]
pub fn list_windows(app: AppHandle, window_manager: State<'_, WindowManager>) -> Vec<WindowInfo> {
    app.webview_windows()
        .into_keys()
        .map(|label| {
            let tab_count = window_manager.tab_count_of(&label);
            let active_tab_title = window_manager.active_tab_title_of(&label);
            WindowInfo {
                label,
                tab_count,
                active_tab_title,
            }
        })
        .collect()
}

/// Record the **calling** window's current tab count and active tab title so
/// other windows' "Move to Window ▸" pickers can show a live "N tabs" hint
/// (#1910) and the active tab that tells the windows apart (#8681).
///
/// The window calls this whenever its tab set changes. Every open window is then
/// nudged with `windows-changed` so an open picker / the status-bar affordance
/// (#1902) refreshes; a window reads the fresh counts back through
/// [`list_windows`].
#[tauri::command]
pub fn report_window_tab_count(
    app: AppHandle,
    window: WebviewWindow,
    count: usize,
    active_tab_title: Option<String>,
    window_manager: State<'_, WindowManager>,
) -> Result<(), String> {
    report_window_tab_count_for(
        &window_manager,
        &app,
        window.label(),
        count,
        active_tab_title.as_deref(),
    )
}

/// The tab-count report behind [`report_window_tab_count`]: record, then nudge.
pub(crate) fn report_window_tab_count_for(
    window_manager: &WindowManager,
    sink: &dyn WindowEventSink,
    label: &str,
    count: usize,
    active_tab_title: Option<&str>,
) -> Result<(), String> {
    window_manager.set_tab_count(label, count);
    window_manager.set_active_tab_title(label, active_tab_title);
    sink.windows_changed()
}

/// Take (and clear) the hand-off records queued for the **calling** window.
///
/// A destination window calls this on boot and on a `window-handoff` nudge to
/// hydrate incoming tabs. Mirrors [`take_pending_spawn`](crate::commands::spawn::take_pending_spawn).
#[tauri::command]
pub fn take_pending_handoffs(
    window: WebviewWindow,
    window_manager: State<'_, WindowManager>,
) -> Vec<HandoffRecord> {
    window_manager.take_handoffs(window.label())
}

/// Whether the **calling** window is the one that saves the last session
/// (#7303).
///
/// Exactly one live window holds the role, elected by
/// [`elect_session_saver`]: `main` while it exists, otherwise the oldest
/// surviving window. A window asks on boot and again on every `windows-changed`
/// nudge, so the role moves on when the saver closes and a window recreated by
/// the macOS Dock reopen saves too.
#[tauri::command]
pub fn is_session_saver(
    app: AppHandle,
    window: WebviewWindow,
    quit: State<'_, QuitCoordinator>,
) -> bool {
    // A confirmed quit destroys the windows one by one. No window may take the
    // role over then, or it would save the session without the windows already
    // gone.
    if quit.phase() == crate::window::quit::QuitPhase::Confirmed {
        return window.label() == MAIN_WINDOW_LABEL;
    }
    session_saver_label(&app).as_deref() == Some(window.label())
}

/// The label of the live window that saves the last session, if any is open.
fn session_saver_label(app: &AppHandle) -> Option<String> {
    let windows = app.webview_windows();
    elect_session_saver(windows.keys().map(String::as_str))
}

/// Report the **calling** window's captured layout slice for multi-window
/// persistence aggregation (#1925).
///
/// Each window's tab groups live in its own JS context, so the saving window
/// cannot see another window's layout. Every window reports its own slice here;
/// the session saver ([`is_session_saver`]) assembles the full last-session /
/// workspace document from [`collect_window_layouts`]. A report from a window
/// that is **not** the saver whose layout actually changed nudges every window
/// with `window-layout-changed` so the saver re-persists. The saver's own
/// reports never nudge — it persists from its own layout subscription — which
/// prevents a self-triggering save loop.
#[tauri::command]
pub fn report_window_layout(
    app: AppHandle,
    window: WebviewWindow,
    tab_groups: serde_json::Value,
    active_group_index: usize,
    window_manager: State<'_, WindowManager>,
) -> Result<(), String> {
    let saver = session_saver_label(&app);
    report_window_layout_for(
        &window_manager,
        &app,
        window.label(),
        saver.as_deref(),
        tab_groups,
        active_group_index,
    )
}

/// The layout report behind [`report_window_layout`]: only a changed layout of
/// a window other than the session saver nudges, so the saver never re-saves
/// itself in a loop. With no saver known the report nudges, so a change is
/// never left unsaved.
pub(crate) fn report_window_layout_for(
    window_manager: &WindowManager,
    sink: &dyn WindowEventSink,
    label: &str,
    saver: Option<&str>,
    tab_groups: serde_json::Value,
    active_group_index: usize,
) -> Result<(), String> {
    let changed = window_manager.report_layout(label, tab_groups, active_group_index);
    if changed && saver != Some(label) {
        sink.window_layout_changed()?;
    }
    Ok(())
}

/// Every open window's reported layout slice, main-window-first, for the main
/// window to assemble the full multi-window persisted document (#1925). Each
/// slice carries its window's live geometry (#7057), read now so a moved or
/// resized window is saved where it is, and marks the window that had focus
/// last (#8684).
#[tauri::command]
pub fn collect_window_layouts(
    app: AppHandle,
    window_manager: State<'_, WindowManager>,
) -> Vec<WindowLayoutReport> {
    // Remember the focused window (#8684) before collecting, so the saved
    // session records which window the user worked in.
    let focused_now = app
        .webview_windows()
        .into_iter()
        .find(|(_, w)| w.is_focused().unwrap_or(false))
        .map(|(label, _)| label);
    window_manager.note_focused(focused_now.as_deref());
    let mut reports = window_manager.collect_layouts();
    for report in &mut reports {
        report.geometry = app
            .get_webview_window(&report.label)
            .and_then(|w| read_window_geometry(&w));
    }
    reports
}

/// Take (and clear) the tab groups the **calling** window should hydrate on boot
/// when it was spawned by a multi-window restore (#1925).
///
/// Mirrors [`take_pending_handoffs`] but carries whole tab groups seeded by the
/// restore rather than a single moved tab. Returns `None` for a window that was
/// not restore-spawned (e.g. the empty-window or move-to-window paths).
#[tauri::command]
pub fn take_pending_window_restore(
    window: WebviewWindow,
    window_manager: State<'_, WindowManager>,
) -> Option<serde_json::Value> {
    window_manager.take_restore(window.label())
}

/// Queue a hand-off record for an already-open window and nudge every window to
/// drain its queue.
///
/// The nudge is a global `window-handoff` event; only the target window has a
/// queued record, so every other window's drain is a cheap no-op. This avoids
/// coupling to per-window event targeting for the foundation.
///
/// A target with no live window, or one that is closing (hidden by the close
/// flow), is refused with an error and nothing is queued (#8682): the source
/// window then keeps the tab instead of handing it to a window that will never
/// drain it.
#[tauri::command]
pub fn send_handoff_to_window(
    app: AppHandle,
    target_label: String,
    handoff: HandoffRecord,
    window_manager: State<'_, WindowManager>,
) -> Result<(), String> {
    let target = match app.get_webview_window(&target_label) {
        Some(window) => HandoffTarget {
            exists: true,
            visible: window.is_visible().unwrap_or(true),
            minimized: window.is_minimized().unwrap_or(false),
        },
        None => HandoffTarget {
            exists: false,
            visible: false,
            minimized: false,
        },
    };
    send_handoff_to_window_for(&window_manager, &app, &target_label, target, handoff)
}

/// The hand-off behind [`send_handoff_to_window`]: a target that cannot take
/// the tab is refused first (#8682); otherwise the record is queued **before**
/// the nudge, so the target's drain on `window-handoff` finds it.
pub(crate) fn send_handoff_to_window_for(
    window_manager: &WindowManager,
    sink: &dyn WindowEventSink,
    target_label: &str,
    target: HandoffTarget,
    handoff: HandoffRecord,
) -> Result<(), String> {
    if !target.accepts_handoff() {
        tracing::info!(window = %target_label, "Refused a hand-off to a closed window (#8682)");
        return Err(handoff_refused_message(target_label));
    }
    window_manager.queue_handoff(target_label, handoff);
    sink.window_handoff()
}

/// Replay a session's ring-buffered scrollback so a freshly-created xterm in a
/// destination window can repaint history after a re-parent.
///
/// Returns the buffered bytes (empty when nothing has been captured yet or the
/// session is unknown) and where they end in the session's output stream
/// (#5990). The bytes cross IPC as a base64 (standard alphabet, padded) string,
/// which the frontend decodes in `app/src/services/api.ts`: the ~4–6x JSON
/// number-array bloat on a buffer that can reach the 1 MiB ring-buffer ceiling
/// is avoided. The backend session is never touched — this is a pure
/// read of the capture buffer.
#[tauri::command]
pub async fn replay_session_scrollback(
    session_id: String,
    manager: State<'_, SessionManager>,
) -> Result<crate::session::output_capture::ScrollbackReplay, TerminalError> {
    Ok(manager.replay_scrollback(&session_id).await)
}

/// Quit termiHub from the gear menu or the command palette (#7187).
///
/// Windows and Linux have no app menu with a Quit, so this is their way to
/// quit every window at once. It takes exactly the path of macOS Cmd+Q
/// (#4296): an explicit `AppHandle::exit`, whose `ExitRequested` the quit
/// coordinator prevents and turns into one decision for all windows.
#[tauri::command]
pub fn request_app_quit(app: AppHandle) {
    tracing::info!("Quit chosen in the app (#7187)");
    request_app_quit_with(|code| app.exit(code));
}

/// The quit behind [`request_app_quit`], with the exit injected for tests.
pub(crate) fn request_app_quit_with(exit: impl FnOnce(i32)) {
    exit(crate::window::quit::EXPLICIT_QUIT_EXIT_CODE);
}

/// Make the **calling** window's native title bar and background follow the
/// app theme (#7187, #9053 on macOS). `color_scheme` is `"dark"` or `"light"`, or absent for
/// the "System" theme (the title bar follows the OS); `background` is the
/// theme's `#rrggbb` background, painted while the window resizes or reloads.
#[tauri::command]
pub fn set_window_appearance(
    window: WebviewWindow,
    color_scheme: Option<String>,
    background: Option<String>,
) -> Result<(), String> {
    let theme = crate::window::chrome::parse_color_scheme(color_scheme.as_deref())?;
    crate::window::chrome::apply_window_theme(&window, theme).map_err(|e| e.to_string())?;
    if let Some(color) = background
        .as_deref()
        .and_then(crate::window::chrome::parse_hex_color)
    {
        window
            .set_background_color(Some(color))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Set the **calling** window's title (#7187), e.g. "build-box — termiHub", so
/// Alt+Tab, the taskbar and the window list tell windows apart.
#[tauri::command]
pub fn set_window_title(window: WebviewWindow, title: String) -> Result<(), String> {
    window.set_title(&title).map_err(|e| e.to_string())
}

/// The **calling** window agrees to a pending explicit quit (#4296): it had
/// nothing to lose, or the user chose "Quit" in its decision dialog. Once every
/// window asked has agreed, the app exits.
#[tauri::command]
pub fn quit_window_ready(app: AppHandle, window: WebviewWindow, quit: State<'_, QuitCoordinator>) {
    let outcome = quit.window_ready(window.label());
    finish_if_ready(&app, outcome);
}

/// The **calling** window has registered its app-quit listener (#5106).
/// Returns whether a quit is already waiting on its answer: the request was
/// emitted before the listener existed, so the window must answer it now.
#[tauri::command]
pub fn quit_window_listening(window: WebviewWindow, quit: State<'_, QuitCoordinator>) -> bool {
    quit.window_listening(window.label())
}

/// The **calling** window is showing the quit decision dialog (#4296), so the
/// quit waits for the user there instead of timing the window out.
#[tauri::command]
pub fn quit_window_prompting(window: WebviewWindow, quit: State<'_, QuitCoordinator>) {
    quit.ack_prompting(window.label());
}

/// Why the windows are asked right now (#8569): `"quit"`, or the restart
/// termiHub wants to make (`"restartToUpdate"`, `"restoreAndRestart"`,
/// `"undoRestoreAndRestart"`). A window words its decision dialog with it.
#[tauri::command]
pub fn quit_request_reason(quit: State<'_, QuitCoordinator>) -> QuitReason {
    quit.reason()
}

/// The window that shows the one quit dialog of the pending quit or restart
/// (#9150): the window that was focused when it began. Every other window
/// sends it what it would lose instead of raising a dialog of its own. `None`
/// while nothing is pending.
#[tauri::command]
pub fn quit_lead_window(quit: State<'_, QuitCoordinator>) -> Option<String> {
    quit.lead()
}

/// Ask every window whether termiHub may restart for `reason` (#8569), with
/// the same decision a quit asks: a window that would end a live session or
/// discard an unsaved editor shows the dialog. Resolves `true` once every
/// window agreed (at once when none would lose anything) and `false` when one
/// cancels or another quit or restart is already waiting for an answer. It
/// never restarts the app itself: the caller does, after a `true`.
#[tauri::command]
pub async fn request_restart_consent(app: AppHandle, reason: QuitReason) -> Result<bool, String> {
    if reason == QuitReason::Quit {
        return Err("A quit is not a restart; use request_app_quit.".to_string());
    }
    let (consent, answer) = tokio::sync::oneshot::channel();
    start_restart_flow(&app, reason, consent);
    Ok(answer.await.unwrap_or(false))
}

/// Restart termiHub after every window agreed (#9370), for the startup
/// recovery dialog's "Restart termiHub": a store that could not start this
/// session is tried again. Call it only after [`request_restart_consent`]
/// resolved `true` for `"restartToRecover"`.
///
/// Relaunches the current executable with this instance's environment and
/// arguments ([`crate::utils::relaunch`]), like the backup-restore restart, so
/// a dev or test instance comes back on its own profile. A relaunch that
/// cannot be started is returned as an error and the app keeps running.
#[tauri::command]
pub fn restart_app(app: AppHandle) -> Result<(), String> {
    tracing::info!("Restarting at the user's request from the recovery dialog");
    crate::utils::relaunch::relaunch_app(&app, &crate::utils::relaunch::OsSpawner).map_err(|e| {
        tracing::error!("Could not relaunch termiHub: {e}");
        format!("termiHub could not restart itself ({e}). Quit and start termiHub again.")
    })
}

/// The user cancelled a pending explicit quit in some window (#4296). The app
/// keeps running and every other window drops its quit dialog.
#[tauri::command]
pub fn cancel_quit(app: AppHandle, quit: State<'_, QuitCoordinator>) {
    cancel_quit_for(&quit, &app);
}

/// The cancel behind [`cancel_quit`]: only a quit that was actually pending
/// tells the other windows to drop their dialogs. Returns whether it was.
pub(crate) fn cancel_quit_for(quit: &QuitCoordinator, sink: &dyn WindowEventSink) -> bool {
    let cancelled = quit.cancel();
    if cancelled {
        tracing::info!("Quit cancelled by the user (#4296)");
        if let Err(e) = sink.quit_cancelled() {
            tracing::warn!("Failed to emit {QUIT_CANCELLED_EVENT}: {e}");
        }
    }
    cancelled
}

/// Quit the app with exit code 0, exactly as an explicit Quit does
/// (`AppHandle::exit`), on the system-test harness's request (#3657).
///
/// The harness normally kills the app process at the end of a suite. A killed
/// process never runs its exit handlers, so an LLVM-instrumented build
/// (`cargo llvm-cov show-env`) never writes its `.profraw` coverage profile.
/// The harness calls this (through the bridge's `exitApp` verb) before the
/// kill whenever it collects backend coverage.
///
/// Test-bridge-only: compiled out of release builds with the rest of
/// the test bridge, and refused unless the app was launched in test-bridge mode.
#[cfg(feature = "test-bridge")]
#[tauri::command]
pub fn test_exit_app(app: AppHandle) -> Result<(), String> {
    exit_app_gated(crate::utils::test_bridge::is_test_bridge_enabled(), || {
        // The harness quit must never wait on the quit decision dialog (#4296).
        if let Some(quit) = app.try_state::<QuitCoordinator>() {
            quit.force_confirm();
        }
        app.exit(0)
    })
}

/// The gate for [`test_exit_app`], split out so it is unit-testable without a
/// running app: `do_exit` is never called unless `bridge_enabled`.
#[cfg(feature = "test-bridge")]
fn exit_app_gated<F: FnOnce()>(bridge_enabled: bool, do_exit: F) -> Result<(), String> {
    if !bridge_enabled {
        return Err("test_exit_app is a test-bridge-only hook".to_string());
    }
    tracing::warn!("TEST-ONLY: exiting the app on the system-test harness's request");
    do_exit();
    Ok(())
}

/// Move the **calling** window's outer top-left corner to `(x, y)` in physical
/// screen pixels, on the system-test harness's request (#7064).
///
/// The tab tear-off grades lay two windows out side by side before a real OS
/// drag, so the release point lies over the window they mean. Production has no
/// such command (the frontend capability does not allow `setPosition`).
///
/// Test-bridge-only: compiled out of release builds with the rest of
/// the test bridge, and refused unless the app was launched in test-bridge mode.
#[cfg(feature = "test-bridge")]
#[tauri::command]
pub fn test_move_window(window: WebviewWindow, x: i32, y: i32) -> Result<(), String> {
    move_window_gated(crate::utils::test_bridge::is_test_bridge_enabled(), || {
        window
            .set_position(tauri::PhysicalPosition::new(x, y))
            .map_err(|e| e.to_string())
    })
}

/// The gate for [`test_move_window`], split out so it is unit-testable without
/// a running app: `do_move` is never called unless `bridge_enabled`.
#[cfg(feature = "test-bridge")]
fn move_window_gated<F: FnOnce() -> Result<(), String>>(
    bridge_enabled: bool,
    do_move: F,
) -> Result<(), String> {
    if !bridge_enabled {
        return Err("test_move_window is a test-bridge-only hook".to_string());
    }
    do_move()
}

#[cfg(test)]
#[path = "window_tests.rs"]
mod window_tests;

#[cfg(all(test, feature = "test-bridge"))]
mod test_exit_app_tests {
    use super::exit_app_gated;
    use std::cell::Cell;

    #[test]
    fn refuses_and_never_exits_when_the_bridge_is_off() {
        let called = Cell::new(false);
        let result = exit_app_gated(false, || called.set(true));
        assert!(result.is_err());
        assert!(!called.get());
    }

    #[test]
    fn move_refuses_and_never_moves_when_the_bridge_is_off() {
        let called = Cell::new(false);
        let result = super::move_window_gated(false, || {
            called.set(true);
            Ok(())
        });
        assert!(result.is_err());
        assert!(!called.get());
    }

    #[test]
    fn move_runs_and_reports_its_error_when_the_bridge_is_on() {
        assert_eq!(super::move_window_gated(true, || Ok(())), Ok(()));
        assert_eq!(
            super::move_window_gated(true, || Err("gone".to_string())),
            Err("gone".to_string())
        );
    }

    #[test]
    fn exits_when_the_bridge_is_on() {
        let called = Cell::new(false);
        assert_eq!(exit_app_gated(true, || called.set(true)), Ok(()));
        assert!(called.get());
    }
}
