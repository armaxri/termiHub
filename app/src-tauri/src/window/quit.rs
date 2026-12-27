//! Explicit-quit coordination (#4296).
//!
//! Closing a window runs the frontend close decision (#1903 / #4314): a window
//! that would lose a non-persistent session or an unsaved editor raises the
//! detach-vs-terminate dialog. An explicit **quit** (Cmd+Q, the app menu's
//! Quit, `AppHandle::exit`) used to bypass that dialog entirely, ending every
//! live session and discarding unsaved editors without asking.
//!
//! This module routes every explicit quit through the same decision:
//!
//! 1. The quit arrives as `RunEvent::ExitRequested { code: Some(_) }`. On macOS,
//!    Cmd+Q / "Quit termiHub" is a custom menu item (`QUIT_MENU_ID`) that calls
//!    `AppHandle::exit(0)`, because the stock predefined Quit item sends
//!    `-[NSApp terminate:]`, which ends the process without ever raising an
//!    `ExitRequested` that could be prevented.
//! 2. [`decide_exit_request`] prevents the exit while windows are open and the
//!    quit is not yet confirmed. [`QuitCoordinator::begin`] records which windows
//!    must answer, and every window gets [`QUIT_REQUESTED_EVENT`].
//! 3. Each window classifies its own tabs with the window-close rules. A window
//!    with nothing to lose answers `quit_window_ready` straight away. A window
//!    that would lose something acknowledges with `quit_window_prompting` and
//!    shows the decision dialog. Its "Quit" answers `quit_window_ready`, and its
//!    "Cancel" calls `cancel_quit`, which aborts the whole quit and sends
//!    [`QUIT_CANCELLED_EVENT`] so other windows drop their dialogs.
//!    One window leads the quit (#9150): the one that was focused when it
//!    began ([`choose_quit_lead`]). It shows the one "Quit termiHub?" dialog;
//!    every other window that would lose something sends its losses to the
//!    lead (window-to-window events, `quit_lead_window` names the lead) and
//!    answers `quit_window_prompting`, then `quit_window_ready` once the user
//!    chose Quit there. So a quit is one decision in one place, not a hidden
//!    dialog per window.
//! 4. When the last pending window is ready, the phase becomes
//!    [`QuitPhase::Confirmed`] and the backend calls `AppHandle::exit(0)` again.
//!    That second `ExitRequested` proceeds.
//!
//! # Bounds (never hang a quit)
//!
//! * **Repeated quit.** A second Cmd+Q while the dialog is open is prevented
//!   ([`ExitDecision::PreventWhilePrompting`]) and only re-sends the request: a
//!   window already showing the quit dialog re-acknowledges it, so it neither
//!   raises a second dialog nor force-quits.
//! * **Unresponsive window.** A window must acknowledge within
//!   [`QUIT_ACK_TIMEOUT`], either ready or prompting. One that does neither (a
//!   hung or crashed webview) stops blocking the quit when the timeout fires
//!   ([`QuitCoordinator::ack_timeout`]), so Cmd+Q never becomes a no-op. A window
//!   that *is* showing the dialog waits for the user, however long that takes.
//! * **Window still loading (#5106).** [`QUIT_REQUESTED_EVENT`] reaches only
//!   listeners that already exist; Tauri does not buffer an event for a webview
//!   that has not subscribed yet. Each window therefore reports
//!   `quit_window_listening` once its listener is registered, and that call
//!   answers whether a quit is already waiting on the window, so a window
//!   opened just before Cmd+Q still answers. A window that was not listening
//!   when the quit began is not dropped at [`QUIT_ACK_TIMEOUT`]: it has until
//!   [`QUIT_LISTENER_TIMEOUT`] ([`QuitCoordinator::listener_timeout`]), so a
//!   slow-loading window that holds a live session (a torn-off tab) is still
//!   asked, while a webview that never loads cannot hang the quit.
//! * **OS shutdown / logout.** These never wait on this flow. On macOS they
//!   arrive as `-[NSApp terminate:]` driven by a quit Apple Event that carries a
//!   `kAEQuitReason`; `decide_should_terminate` lets them terminate at once
//!   (`RunEvent::Exit`). On Windows and Linux the session manager closes the
//!   windows itself and bounds any app that holds a close open. Either way
//!   shutdown proceeds without waiting on a dialog; the synchronous part of the
//!   app teardown still runs from `RunEvent::Exit`.
//!
//! # Restarts the app starts (#8569)
//!
//! "Restart to update" and "Restore and restart" end the app just as a quit
//! does, so they ask the same question first. `request_restart_consent` runs
//! this handshake with a restart [`QuitReason`]: every window gets
//! [`QUIT_REQUESTED_EVENT`], reads the reason (`quit_request_reason`) to word
//! its dialog, and answers ready or cancel exactly as for a quit. When the
//! last window agreed the app does **not** exit here: the consent resolves
//! `true` ([`ReadyOutcome::RestartConsented`]), the phase goes back to
//! [`QuitPhase::Idle`], and the caller installs the update or applies the
//! restore and restarts. A cancel in any window resolves it `false`.
//!
//! # Other macOS quits (#4456)
//!
//! The Dock icon's Quit and AppleScript (`osascript -e 'quit app "termiHub"'`)
//! send `-[NSApp terminate:]` too. tao does not implement
//! `applicationShouldTerminate:`, so `window::macos_terminate` adds it to tao's
//! app delegate at startup. For a user quit it answers `NSTerminateCancel` and
//! calls `AppHandle::exit(0)`, exactly like the custom menu Quit, so the same
//! dialog appears. A system quit (logout, restart, shutdown), a confirmed quit
//! and a quit with no window open terminate at once.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::Duration;

use super::recover;

/// Exit code of an explicit quit (Cmd+Q, the app menu's Quit, the in-app Quit
/// termiHub on Windows and Linux, #7187). Any `Some` code goes through
/// [`decide_exit_request`]; this is the one every quit path uses.
pub const EXPLICIT_QUIT_EXIT_CODE: i32 = 0;

/// Id of the custom "Quit termiHub" (Cmd+Q) menu item that replaces the stock
/// predefined Quit on macOS, so a quit raises a preventable `ExitRequested`.
#[cfg(target_os = "macos")]
pub const QUIT_MENU_ID: &str = "termihub-quit";

/// Id of the custom "Close Window" menu item that replaces the stock predefined
/// Close Window on macOS (#5316). It has **no accelerator**, so Cmd+W belongs
/// to the app's Close Tab shortcut alone; the item still closes the focused
/// window (same `CloseRequested` path as the red title-bar button).
#[cfg(target_os = "macos")]
pub const CLOSE_WINDOW_MENU_ID: &str = "termihub-close-window";

/// Id of the "New Window" item added at the top of the macOS File menu
/// (#8681). It opens an empty window, the same as the app's `new-window`
/// action. It has **no accelerator**: Cmd+Shift+N stays the app's own
/// (configurable) `new-window` shortcut, so a rebound key is not shadowed by a
/// fixed native one.
#[cfg(target_os = "macos")]
pub const NEW_WINDOW_MENU_ID: &str = "termihub-new-window";

/// Whether a top-level menu labelled `label` is the File menu, where New
/// Window goes (#8681). Labels may carry muda's `&` mnemonic markers.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn is_file_menu(label: &str) -> bool {
    label.replace('&', "") == "File"
}

/// How a stock (predefined) item of Tauri's default macOS menu is replaced.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StockReplacement {
    /// Stock Quit (`terminate:`, not preventable) → custom preventable Quit, Cmd+Q.
    Quit,
    /// Stock Close Window (`performClose:`, Cmd+W) → custom Close Window without
    /// an accelerator, so Cmd+W reaches the app's Close Tab binding (#5316).
    CloseWindow,
}

/// Which replacement, if any, a stock menu item with label `label` needs.
///
/// Labels may still carry muda's `&` mnemonic markers (`C&lose Window`), so
/// they are stripped before matching.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn stock_replacement(label: &str) -> Option<StockReplacement> {
    let label = label.replace('&', "");
    if label.starts_with("Quit") {
        Some(StockReplacement::Quit)
    } else if label == "Close Window" {
        Some(StockReplacement::CloseWindow)
    } else {
        None
    }
}

/// Event emitted to every window when an explicit quit needs their decision.
pub const QUIT_REQUESTED_EVENT: &str = "app-quit-requested";

/// Event emitted to every window when a pending quit was cancelled, so any
/// other window still showing the quit dialog closes it.
pub const QUIT_CANCELLED_EVENT: &str = "app-quit-cancelled";

/// How long a window has to acknowledge a quit request (ready or prompting)
/// before it is treated as unresponsive and stops blocking the quit.
pub const QUIT_ACK_TIMEOUT: Duration = Duration::from_secs(5);

/// How long a window that was not yet listening when the quit began (it was
/// still loading) has to register its listener and acknowledge, before it too
/// stops blocking the quit (#5106). Measured from the start of the quit.
pub const QUIT_LISTENER_TIMEOUT: Duration = Duration::from_secs(15);

/// Why the windows are asked (#8569): an explicit quit, or a restart that
/// termiHub starts. A restart is answered like a quit, but the app does not exit
/// when every window agreed; the caller restarts it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum QuitReason {
    /// Cmd+Q, the app menu's Quit, the in-app Quit termiHub.
    #[default]
    Quit,
    /// "Restart to update": install the downloaded update and restart.
    RestartToUpdate,
    /// "Restore and restart": apply a backup restore and restart.
    RestoreAndRestart,
    /// "Undo and restart": undo the last restore and restart.
    UndoRestoreAndRestart,
    /// "Restart termiHub" from the startup recovery dialog (#9370): a store
    /// that could not start this session is retried.
    RestartToRecover,
}

/// Where an explicit quit stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuitPhase {
    /// No quit in progress.
    Idle,
    /// Windows were asked and at least one has not answered yet.
    Prompting,
    /// Every window agreed (or none was open); the next exit proceeds.
    Confirmed,
}

/// What the `RunEvent::ExitRequested` handler must do.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExitDecision {
    /// Let the exit proceed.
    Proceed,
    /// macOS: the last window closed; keep the app alive in the Dock (#1903).
    KeepAliveInDock,
    /// Prevent the exit and ask the windows ([`QUIT_REQUESTED_EVENT`]).
    PreventAndPrompt,
    /// Prevent the exit; a quit prompt is already open. Windows are re-asked,
    /// which a window already showing the dialog answers without a second one.
    PreventWhilePrompting,
}

/// Decide an `ExitRequested`, given its exit `code` (`None` = the last window
/// closed, `Some` = an explicit quit), the platform, how many windows are still
/// open, and the current [`QuitPhase`].
///
/// * A confirmed quit always proceeds, and so does a restart
///   ([`tauri::RESTART_EXIT_CODE`]), which no window can veto.
/// * `code == None`: every window already went through its own close prompt.
///   macOS keeps the app alive in the Dock unless a quit is in progress, in which
///   case closing the last window completes it. Windows and Linux quit.
/// * `code == Some`: with no window open there is nothing to ask about, so it
///   proceeds. Otherwise the first request prompts and a repeat while the prompt
///   is open is swallowed.
pub fn decide_exit_request(
    code: Option<i32>,
    is_macos: bool,
    open_windows: usize,
    phase: QuitPhase,
) -> ExitDecision {
    // A confirmed quit, or a restart (Tauri ignores `prevent_exit` for its
    // restart exit code, so asking the windows would only leave a dangling
    // quit prompt behind, #5647).
    if phase == QuitPhase::Confirmed || code == Some(tauri::RESTART_EXIT_CODE) {
        return ExitDecision::Proceed;
    }
    match code {
        None if is_macos && phase == QuitPhase::Idle => ExitDecision::KeepAliveInDock,
        None => ExitDecision::Proceed,
        Some(_) if open_windows == 0 => ExitDecision::Proceed,
        Some(_) if phase == QuitPhase::Prompting => ExitDecision::PreventWhilePrompting,
        Some(_) => ExitDecision::PreventAndPrompt,
    }
}

/// `kAEQuitReason` values (four-char codes) a system-initiated quit Apple Event
/// carries: logout, restart and shutdown, with or without their confirmation
/// dialog. Any non-zero reason counts as system-initiated (see
/// [`is_system_quit_reason`]); these are listed for documentation and tests.
#[cfg(test)]
const SYSTEM_QUIT_REASONS: [u32; 6] = [
    u32::from_be_bytes(*b"logo"), // kAELogOut
    u32::from_be_bytes(*b"rlgo"), // kAEReallyLogOut
    u32::from_be_bytes(*b"rrst"), // kAEShowRestartDialog
    u32::from_be_bytes(*b"rsdn"), // kAEShowShutdownDialog
    u32::from_be_bytes(*b"rest"), // kAERestart
    u32::from_be_bytes(*b"shut"), // kAEShutDown
];

/// Whether a quit Apple Event's `kAEQuitReason` marks a system-initiated quit.
///
/// A quit from the Dock or from AppleScript carries no reason (`None` or `0`).
/// Logout, restart and shutdown always carry one, so any non-zero reason is
/// treated as system-initiated: such a quit must never wait on a dialog.
#[cfg(any(target_os = "macos", test))]
pub fn is_system_quit_reason(reason: Option<u32>) -> bool {
    reason.is_some_and(|r| r != 0)
}

/// What macOS `applicationShouldTerminate:` must answer (#4456).
#[cfg(any(target_os = "macos", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TerminateDecision {
    /// `NSTerminateNow`: let `-[NSApp terminate:]` end the app.
    TerminateNow,
    /// `NSTerminateCancel`, then raise the same preventable quit the menu Quit
    /// raises (`AppHandle::exit(0)`), so the windows show the quit dialog.
    CancelAndRequestQuit,
}

/// Decide a macOS `-[NSApp terminate:]`, given the quit Apple Event's
/// `kAEQuitReason` (`None` when there is none, or no quit Apple Event at all),
/// how many windows are open, and the current [`QuitPhase`].
///
/// * A system quit (logout, restart, shutdown) terminates at once, even while
///   a quit dialog is open, so it is never blocked.
/// * A confirmed quit terminates.
/// * With no window open there is nothing to ask about, so it terminates.
/// * Otherwise (Dock Quit, AppleScript quit) it is cancelled and routed through
///   the quit decision. A repeat while the dialog is open just re-asks, which
///   [`decide_exit_request`] turns into [`ExitDecision::PreventWhilePrompting`].
#[cfg(any(target_os = "macos", test))]
pub fn decide_should_terminate(
    quit_reason: Option<u32>,
    open_windows: usize,
    phase: QuitPhase,
) -> TerminateDecision {
    if is_system_quit_reason(quit_reason) || phase == QuitPhase::Confirmed || open_windows == 0 {
        TerminateDecision::TerminateNow
    } else {
        TerminateDecision::CancelAndRequestQuit
    }
}

/// Result of [`QuitCoordinator::begin`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BeginOutcome {
    /// Windows must be asked; `generation` identifies this quit attempt for its
    /// acknowledgement timeout.
    Started { generation: u64 },
    /// A quit prompt is already open; do nothing.
    AlreadyPrompting,
    /// Nothing to ask (no window open, or already confirmed); exit now. For a
    /// restart ([`QuitCoordinator::begin_restart`]) the consent was given at
    /// once instead.
    ExitNow,
}

/// Result of a window answering (or disappearing, or timing out).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReadyOutcome {
    /// That was the last pending window; the quit is confirmed, exit now.
    ExitNow,
    /// Other windows still have to answer.
    Waiting,
    /// No quit is in progress; nothing to do.
    NotQuitting,
    /// That was the last pending window of a restart (#8569): its consent
    /// resolved `true` and the phase is idle again. The app does not exit here.
    RestartConsented,
}

#[derive(Debug)]
struct QuitState {
    phase: QuitPhase,
    /// Windows that still have to answer ready.
    pending: HashSet<String>,
    /// Windows that have not acknowledged at all yet (neither ready nor
    /// prompting); dropped from `pending` if the acknowledgement times out.
    unacked: HashSet<String>,
    /// Windows that have registered their [`QUIT_REQUESTED_EVENT`] listener.
    /// Kept across quit attempts; a destroyed window is removed.
    listening: HashSet<String>,
    /// Windows of the current quit that were not listening yet when it began:
    /// they may never have received the request, so only
    /// [`QuitCoordinator::listener_timeout`] drops them (#5106).
    late: HashSet<String>,
    /// Bumped on every new quit attempt so a stale timeout cannot touch a
    /// later attempt.
    generation: u64,
    /// Why the windows of the current attempt are asked (#8569).
    reason: QuitReason,
    /// The waiting `request_restart_consent` of a restart attempt (#8569).
    consent: Option<tokio::sync::oneshot::Sender<bool>>,
    /// The window that shows the one quit dialog of the current attempt
    /// (#9150); `None` while no quit is pending.
    lead: Option<String>,
}

impl QuitState {
    fn reset(&mut self) {
        self.phase = QuitPhase::Idle;
        self.pending.clear();
        self.unacked.clear();
        self.late.clear();
        self.reason = QuitReason::Quit;
        self.lead = None;
        // A restart that is not consented to is refused (#8569).
        if let Some(consent) = self.consent.take() {
            let _ = consent.send(false);
        }
    }

    fn settle(&mut self) -> ReadyOutcome {
        if self.pending.is_empty() && self.reason != QuitReason::Quit {
            // Every window agreed to the restart (#8569): hand the go-ahead to
            // the caller and leave the phase idle, so a restart that then fails
            // does not leave a confirmed quit behind.
            let consent = self.consent.take();
            self.reset();
            if let Some(consent) = consent {
                let _ = consent.send(true);
            }
            return ReadyOutcome::RestartConsented;
        }
        if self.pending.is_empty() {
            self.phase = QuitPhase::Confirmed;
            self.unacked.clear();
            self.late.clear();
            ReadyOutcome::ExitNow
        } else {
            ReadyOutcome::Waiting
        }
    }
}

/// Backend state for the explicit-quit handshake. Managed app state.
#[derive(Debug)]
pub struct QuitCoordinator {
    state: Mutex<QuitState>,
    teardown_done: AtomicBool,
    /// Whether the teardown that was claimed has run to its end, and the
    /// signal the exit waits on (#7304).
    teardown_finished: (Mutex<bool>, Condvar),
}

impl Default for QuitCoordinator {
    fn default() -> Self {
        Self::new()
    }
}

impl QuitCoordinator {
    pub fn new() -> Self {
        Self {
            state: Mutex::new(QuitState {
                phase: QuitPhase::Idle,
                pending: HashSet::new(),
                unacked: HashSet::new(),
                listening: HashSet::new(),
                late: HashSet::new(),
                generation: 0,
                reason: QuitReason::Quit,
                consent: None,
                lead: None,
            }),
            teardown_done: AtomicBool::new(false),
            teardown_finished: (Mutex::new(false), Condvar::new()),
        }
    }

    /// The current phase.
    pub fn phase(&self) -> QuitPhase {
        recover(self.state.lock()).phase
    }

    /// Start a quit that must be answered by the windows labelled `windows`.
    pub fn begin<I>(&self, windows: I) -> BeginOutcome
    where
        I: IntoIterator<Item = String>,
    {
        let mut state = recover(self.state.lock());
        match state.phase {
            QuitPhase::Confirmed => return BeginOutcome::ExitNow,
            QuitPhase::Prompting => return BeginOutcome::AlreadyPrompting,
            QuitPhase::Idle => {}
        }
        let pending: HashSet<String> = windows.into_iter().collect();
        if pending.is_empty() {
            state.phase = QuitPhase::Confirmed;
            return BeginOutcome::ExitNow;
        }
        state.generation += 1;
        state.phase = QuitPhase::Prompting;
        state.late = pending.difference(&state.listening).cloned().collect();
        state.unacked = pending.clone();
        state.pending = pending;
        BeginOutcome::Started {
            generation: state.generation,
        }
    }

    /// Start asking the windows labelled `windows` whether termiHub may restart
    /// for `reason` (#8569). `consent` resolves `true` once every window agreed
    /// and `false` when one cancels. With no window to ask it resolves `true` at
    /// once ([`BeginOutcome::ExitNow`]). While another quit or restart is
    /// waiting for an answer it is dropped, which refuses this restart
    /// ([`BeginOutcome::AlreadyPrompting`]); the caller re-asks the windows.
    pub fn begin_restart<I>(
        &self,
        windows: I,
        reason: QuitReason,
        consent: tokio::sync::oneshot::Sender<bool>,
    ) -> BeginOutcome
    where
        I: IntoIterator<Item = String>,
    {
        let mut state = recover(self.state.lock());
        if state.phase != QuitPhase::Idle {
            return BeginOutcome::AlreadyPrompting;
        }
        let pending: HashSet<String> = windows.into_iter().collect();
        if pending.is_empty() {
            let _ = consent.send(true);
            return BeginOutcome::ExitNow;
        }
        state.generation += 1;
        state.phase = QuitPhase::Prompting;
        state.reason = reason;
        state.consent = Some(consent);
        state.late = pending.difference(&state.listening).cloned().collect();
        state.unacked = pending.clone();
        state.pending = pending;
        BeginOutcome::Started {
            generation: state.generation,
        }
    }

    /// Why the windows are asked right now (#8569): a window words its decision
    /// dialog for a quit or for a restart. [`QuitReason::Quit`] when nothing
    /// is pending.
    pub fn reason(&self) -> QuitReason {
        recover(self.state.lock()).reason
    }

    /// Name the window that shows the one quit dialog of the pending attempt
    /// (#9150). Ignored while no quit or restart is pending.
    pub fn set_lead(&self, lead: Option<String>) {
        let mut state = recover(self.state.lock());
        if state.phase == QuitPhase::Prompting {
            state.lead = lead;
        }
    }

    /// The window that shows the one quit dialog (#9150), or `None` while no
    /// quit or restart waits for an answer.
    pub fn lead(&self) -> Option<String> {
        let state = recover(self.state.lock());
        if state.phase == QuitPhase::Prompting {
            state.lead.clone()
        } else {
            None
        }
    }

    /// The window `label` has registered its [`QUIT_REQUESTED_EVENT`] listener
    /// (#5106). Returns whether a quit is waiting on this window's answer: a
    /// request emitted before the listener existed never reached it, so the
    /// window must answer it now. Answering twice is harmless.
    pub fn window_listening(&self, label: &str) -> bool {
        let mut state = recover(self.state.lock());
        state.listening.insert(label.to_string());
        state.phase == QuitPhase::Prompting && state.pending.contains(label)
    }

    /// The window `label` is showing the quit dialog; it no longer counts as
    /// unresponsive, so the acknowledgement timeout will wait for it.
    pub fn ack_prompting(&self, label: &str) {
        let mut state = recover(self.state.lock());
        if state.phase == QuitPhase::Prompting {
            state.unacked.remove(label);
        }
    }

    /// The window `label` agreed to quit (nothing to lose, or the user chose
    /// "Quit" in its dialog).
    pub fn window_ready(&self, label: &str) -> ReadyOutcome {
        let mut state = recover(self.state.lock());
        if state.phase != QuitPhase::Prompting {
            return ReadyOutcome::NotQuitting;
        }
        state.unacked.remove(label);
        state.pending.remove(label);
        state.settle()
    }

    /// The window `label` was destroyed while a quit was pending: it can no
    /// longer answer, and whatever it held is already gone.
    pub fn window_gone(&self, label: &str) -> ReadyOutcome {
        recover(self.state.lock()).listening.remove(label);
        self.window_ready(label)
    }

    /// [`QUIT_ACK_TIMEOUT`] of quit attempt `generation` elapsed: every window
    /// that was listening when the quit began and never answered stops blocking
    /// the quit. A window that was still loading keeps waiting for
    /// [`Self::listener_timeout`] (#5106).
    pub fn ack_timeout(&self, generation: u64) -> ReadyOutcome {
        self.drop_unacked(generation, false)
    }

    /// [`QUIT_LISTENER_TIMEOUT`] of quit attempt `generation` elapsed: every
    /// window that still has not answered, loading or not, stops blocking the
    /// quit, so a webview that never loads cannot hang it (#5106).
    pub fn listener_timeout(&self, generation: u64) -> ReadyOutcome {
        self.drop_unacked(generation, true)
    }

    fn drop_unacked(&self, generation: u64, include_late: bool) -> ReadyOutcome {
        let mut state = recover(self.state.lock());
        if state.phase != QuitPhase::Prompting || state.generation != generation {
            return ReadyOutcome::NotQuitting;
        }
        let unresponsive: Vec<String> = state
            .unacked
            .iter()
            .filter(|label| include_late || !state.late.contains(*label))
            .cloned()
            .collect();
        for label in &unresponsive {
            state.unacked.remove(label);
            state.pending.remove(label);
        }
        state.settle()
    }

    /// The user cancelled the quit in some window. Returns whether a quit was
    /// actually pending (and so whether other windows need telling).
    pub fn cancel(&self) -> bool {
        let mut state = recover(self.state.lock());
        let was_prompting = state.phase == QuitPhase::Prompting;
        if was_prompting {
            state.reset();
        }
        was_prompting
    }

    /// Confirm the quit without asking any window (a test-harness quit).
    #[cfg(any(test, feature = "test-bridge"))]
    pub fn force_confirm(&self) {
        let mut state = recover(self.state.lock());
        state.phase = QuitPhase::Confirmed;
        state.pending.clear();
        state.unacked.clear();
        state.late.clear();
    }

    /// Claim the one-time app teardown. Returns `true` exactly once, so the
    /// teardown runs once even when both an exit path and `RunEvent::Exit`
    /// reach it.
    pub fn take_teardown(&self) -> bool {
        !self.teardown_done.swap(true, Ordering::SeqCst)
    }

    /// Whether the app teardown was claimed: the app is going away. From then
    /// on what the windows still do must not be persisted (#7304) — the
    /// teardown closes their sessions, and a window reacting to that would
    /// save a session without the tabs the user quit with.
    pub fn teardown_started(&self) -> bool {
        self.teardown_done.load(Ordering::SeqCst)
    }

    /// The teardown ran to its end; wakes [`Self::wait_teardown_finished`].
    pub fn mark_teardown_finished(&self) {
        let (finished, signal) = &self.teardown_finished;
        *recover(finished.lock()) = true;
        signal.notify_all();
    }

    /// Block until the teardown finished or `timeout` passed (#7304). Returns
    /// whether it finished. The teardown runs on the async runtime; the exit
    /// path calls this so the process does not end underneath it. Returns
    /// `true` at once when no teardown was started — there is nothing to wait
    /// for.
    pub fn wait_teardown_finished(&self, timeout: Duration) -> bool {
        if !self.teardown_started() {
            return true;
        }
        let (finished, signal) = &self.teardown_finished;
        let guard = recover(finished.lock());
        let (guard, _) = signal
            .wait_timeout_while(guard, timeout, |done| !*done)
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *guard
    }
}

/// Label of the main window, which leads a quit when no window is focused.
const MAIN_WINDOW_LABEL: &str = "main";

/// Pick the window that shows the one quit dialog (#9150), from every open
/// window's label and whether it is focused: the focused window (the quit
/// started there), else the main window, else the first label in order. `None`
/// when no window is open.
pub fn choose_quit_lead(windows: &[(String, bool)]) -> Option<String> {
    if let Some((label, _)) = windows.iter().find(|(_, focused)| *focused) {
        return Some(label.clone());
    }
    if windows.iter().any(|(label, _)| label == MAIN_WINDOW_LABEL) {
        return Some(MAIN_WINDOW_LABEL.to_string());
    }
    windows.iter().map(|(label, _)| label).min().cloned()
}

/// Every open window's label and whether it is focused, for [`choose_quit_lead`].
fn window_focus_list(app: &tauri::AppHandle) -> Vec<(String, bool)> {
    use tauri::Manager;
    app.webview_windows()
        .into_iter()
        .map(|(label, window)| {
            let focused = window.is_focused().unwrap_or(false);
            (label, focused)
        })
        .collect()
}

/// Send [`QUIT_REQUESTED_EVENT`] again without a new attempt: a window already
/// showing its part of the quit re-acknowledges it, one that lost it (or whose
/// lead window went away, #9150) answers afresh.
fn reask_windows(app: &tauri::AppHandle) {
    use tauri::Emitter;
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = handle.emit(QUIT_REQUESTED_EVENT, ()) {
            tracing::warn!("Failed to emit {QUIT_REQUESTED_EVENT}: {e}");
        }
    });
}

/// A window was destroyed: stop waiting on it, exit when it was the last one a
/// quit waited on, and when it led the quit (#9150) hand the lead to another
/// window and ask again, so the windows that sent it their losses ask there.
pub fn on_window_gone(app: &tauri::AppHandle, label: &str) {
    use tauri::Manager;
    let Some(quit) = app.try_state::<QuitCoordinator>() else {
        return;
    };
    let led = quit.lead().as_deref() == Some(label);
    let outcome = quit.window_gone(label);
    if led && outcome == ReadyOutcome::Waiting {
        let others: Vec<(String, bool)> = window_focus_list(app)
            .into_iter()
            .filter(|(other, _)| other != label)
            .collect();
        quit.set_lead(choose_quit_lead(&others));
        tracing::info!("The window leading the quit closed; asking again (#9150)");
        reask_windows(app);
    }
    finish_if_ready(app, outcome);
}

/// Start (or re-ask for) an explicit quit: ask every open window via
/// [`QUIT_REQUESTED_EVENT`] and arm the acknowledgement timeout.
///
/// Called from the `RunEvent::ExitRequested` handler after it prevented the
/// exit. Emitting must not happen on the event-loop thread (it re-enters a
/// `RefCell` Tauri already holds), so the emit and the timeout run on the async
/// runtime.
pub fn start_quit_flow(app: &tauri::AppHandle) {
    use tauri::Manager;

    let Some(coordinator) = app.try_state::<QuitCoordinator>() else {
        tracing::warn!("Quit coordinator missing; letting the quit proceed (#4296)");
        app.exit(0);
        return;
    };
    let windows = window_focus_list(app);
    let labels: Vec<String> = windows.iter().map(|(label, _)| label.clone()).collect();
    match coordinator.begin(labels) {
        BeginOutcome::AlreadyPrompting => {
            // Re-ask rather than ignore: a window already showing the quit
            // dialog just re-acknowledges it, while one whose dialog went away
            // (e.g. replaced by its own close dialog, then cancelled) answers
            // afresh, so a pending quit can never wedge every later Cmd+Q.
            tracing::info!("Quit already awaiting a decision; re-asking windows (#4296)");
            reask_windows(app);
        }
        BeginOutcome::ExitNow => {
            tracing::info!("Quit needs no decision; exiting (#4296)");
            app.exit(0);
        }
        BeginOutcome::Started { generation } => {
            tracing::info!("Quit requested; asking windows to confirm (#4296)");
            coordinator.set_lead(choose_quit_lead(&windows));
            ask_windows(app, generation);
        }
    }
}

/// Ask a restart's question (#8569): every open window answers it with the
/// quit handshake; `consent` resolves `true` once all agreed, `false` when one
/// cancels or when another quit or restart is already waiting for an answer.
pub fn start_restart_flow(
    app: &tauri::AppHandle,
    reason: QuitReason,
    consent: tokio::sync::oneshot::Sender<bool>,
) {
    use tauri::Manager;

    let Some(coordinator) = app.try_state::<QuitCoordinator>() else {
        tracing::warn!("Quit coordinator missing; restarting without asking (#8569)");
        let _ = consent.send(true);
        return;
    };
    let windows = window_focus_list(app);
    let labels: Vec<String> = windows.iter().map(|(label, _)| label.clone()).collect();
    match coordinator.begin_restart(labels, reason, consent) {
        BeginOutcome::AlreadyPrompting => {
            tracing::info!("A quit or restart already awaits a decision; re-asking (#8569)");
            reask_windows(app);
        }
        BeginOutcome::ExitNow => {
            tracing::info!("Restart needs no decision ({reason:?}, #8569)");
        }
        BeginOutcome::Started { generation } => {
            tracing::info!("Restart requested ({reason:?}); asking windows to confirm (#8569)");
            coordinator.set_lead(choose_quit_lead(&windows));
            ask_windows(app, generation);
        }
    }
}

/// Send [`QUIT_REQUESTED_EVENT`] for quit attempt `generation` and arm its
/// acknowledgement timeouts. A timeout that settles the attempt exits a quit,
/// or gives a restart its consent (#8569).
fn ask_windows(app: &tauri::AppHandle, generation: u64) {
    use tauri::{Emitter, Manager};

    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = handle.emit(QUIT_REQUESTED_EVENT, ()) {
            tracing::warn!("Failed to emit {QUIT_REQUESTED_EVENT}: {e}");
        }
        tokio::time::sleep(QUIT_ACK_TIMEOUT).await;
        let outcome = handle
            .try_state::<QuitCoordinator>()
            .map(|c| c.ack_timeout(generation));
        if outcome == Some(ReadyOutcome::ExitNow) {
            tracing::warn!("Windows did not answer the quit request in time; exiting (#4296)");
            handle.exit(0);
            return;
        }
        if outcome != Some(ReadyOutcome::Waiting) {
            return;
        }
        // A window still loading when the quit began gets longer (#5106).
        tokio::time::sleep(QUIT_LISTENER_TIMEOUT.saturating_sub(QUIT_ACK_TIMEOUT)).await;
        let outcome = handle
            .try_state::<QuitCoordinator>()
            .map(|c| c.listener_timeout(generation));
        if outcome == Some(ReadyOutcome::ExitNow) {
            tracing::warn!("A loading window never answered the quit request; exiting (#5106)");
            handle.exit(0);
        }
    });
}

/// Act on a [`ReadyOutcome`]: exit once the last pending window agreed.
pub fn finish_if_ready(app: &tauri::AppHandle, outcome: ReadyOutcome) {
    if outcome == ReadyOutcome::ExitNow {
        tracing::info!("All windows confirmed the quit; exiting (#4296)");
        app.exit(0);
    }
}

/// Install the macOS app menu with a preventable Quit (Cmd+Q), and its handler.
///
/// Tauri's default macOS menu ends with the predefined Quit item, which sends
/// `-[NSApp terminate:]` and so exits without a preventable `ExitRequested`.
/// This keeps that default menu but swaps the Quit item for a custom one with
/// the same label and accelerator that calls `AppHandle::exit(0)`, which the
/// `ExitRequested` handler routes through the quit decision. Windows and Linux
/// have no default menu bar (Tauri adds none), so the builder is unchanged there.
///
/// The stock File ▸ Close Window and Window ▸ Close Window items both carry a
/// Cmd+W accelerator that competes with the app's Close Tab shortcut (#5316).
/// They are swapped for a custom Close Window without an accelerator.
pub fn install_quit_menu(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    #[cfg(target_os = "macos")]
    {
        builder.menu(build_macos_menu).on_menu_event(|app, event| {
            if event.id() == QUIT_MENU_ID {
                tracing::info!("Quit chosen from the app menu (#4296)");
                app.exit(EXPLICIT_QUIT_EXIT_CODE);
            } else if event.id() == CLOSE_WINDOW_MENU_ID {
                use tauri::Manager;
                let focused = app
                    .webview_windows()
                    .into_values()
                    .find(|w| w.is_focused().unwrap_or(false));
                match focused {
                    Some(window) => {
                        if let Err(err) = window.close() {
                            tracing::warn!("Close Window from the app menu failed: {err}");
                        }
                    }
                    None => tracing::debug!("Close Window chosen with no focused window"),
                }
            } else if event.id() == NEW_WINDOW_MENU_ID {
                tracing::info!("New Window chosen from the app menu (#8681)");
                if let Err(err) = crate::commands::window::open_blank_window(app) {
                    tracing::warn!("New Window from the app menu failed: {err}");
                }
            }
        })
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder
    }
}

/// Tauri's default macOS menu with the predefined Quit replaced by
/// [`QUIT_MENU_ID`], every predefined Close Window replaced by
/// [`CLOSE_WINDOW_MENU_ID`] (no Cmd+W), and [`NEW_WINDOW_MENU_ID`] added at
/// the top of the File menu (#8681). Items that cannot be found are kept as
/// they are.
#[cfg(target_os = "macos")]
fn build_macos_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem};

    let menu = Menu::default(app)?;
    let mut replaced_quit = false;
    let mut added_new_window = false;
    for top in menu.items()? {
        let MenuItemKind::Submenu(submenu) = top else {
            continue;
        };
        if !added_new_window && submenu.text().is_ok_and(|t| is_file_menu(&t)) {
            let new_window =
                MenuItem::with_id(app, NEW_WINDOW_MENU_ID, "New Window", true, None::<&str>)?;
            submenu.insert(&new_window, 0)?;
            submenu.insert(&PredefinedMenuItem::separator(app)?, 1)?;
            added_new_window = true;
        }
        // Walk back to front so removing an item never shifts one not yet visited.
        let items = submenu.items()?;
        for (position, item) in items.iter().enumerate().rev() {
            let MenuItemKind::Predefined(p) = item else {
                continue;
            };
            let Some(kind) = p.text().ok().as_deref().and_then(stock_replacement) else {
                continue;
            };
            let replacement = match kind {
                StockReplacement::Quit => {
                    replaced_quit = true;
                    let label = format!("Quit {}", app.package_info().name);
                    MenuItem::with_id(app, QUIT_MENU_ID, label, true, Some("CmdOrCtrl+Q"))?
                }
                StockReplacement::CloseWindow => MenuItem::with_id(
                    app,
                    CLOSE_WINDOW_MENU_ID,
                    "Close Window",
                    true,
                    None::<&str>,
                )?,
            };
            submenu.remove_at(position)?;
            submenu.insert(&replacement, position)?;
        }
    }
    if !replaced_quit {
        tracing::warn!("Predefined Quit item not found; keeping the stock Quit (#4296)");
    }
    if !added_new_window {
        tracing::warn!("File menu not found; the menu has no New Window (#8681)");
    }
    Ok(menu)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn labels(names: &[&str]) -> Vec<String> {
        names.iter().map(|s| s.to_string()).collect()
    }

    // ── the window that leads a quit (#9150) ─────────────────────────────

    fn focus(windows: &[(&str, bool)]) -> Vec<(String, bool)> {
        windows.iter().map(|(l, f)| (l.to_string(), *f)).collect()
    }

    #[test]
    fn the_focused_window_leads_the_quit() {
        let windows = focus(&[("main", false), ("win-2", true), ("win-3", false)]);
        assert_eq!(choose_quit_lead(&windows).as_deref(), Some("win-2"));
    }

    #[test]
    fn with_no_window_focused_the_main_window_leads() {
        let windows = focus(&[("win-3", false), ("main", false), ("win-2", false)]);
        assert_eq!(choose_quit_lead(&windows).as_deref(), Some("main"));
    }

    #[test]
    fn without_a_main_window_the_first_label_leads() {
        let windows = focus(&[("win-3", false), ("win-2", false)]);
        assert_eq!(choose_quit_lead(&windows).as_deref(), Some("win-2"));
        assert_eq!(choose_quit_lead(&[]), None);
    }

    #[test]
    fn the_lead_is_named_only_while_a_quit_is_pending() {
        let q = QuitCoordinator::new();
        q.set_lead(Some("main".into()));
        assert_eq!(q.lead(), None, "no quit pending: nothing leads");
        assert!(matches!(
            q.begin(labels(&["main", "win-2"])),
            BeginOutcome::Started { .. }
        ));
        q.set_lead(Some("win-2".into()));
        assert_eq!(q.lead().as_deref(), Some("win-2"));
        assert!(q.cancel());
        assert_eq!(q.lead(), None, "a cancelled quit has no lead");
        assert!(matches!(
            q.begin(labels(&["main"])),
            BeginOutcome::Started { .. }
        ));
        assert_eq!(
            q.lead(),
            None,
            "a new attempt does not inherit the old lead"
        );
    }

    #[test]
    fn a_confirmed_quit_has_no_lead() {
        let q = QuitCoordinator::new();
        q.begin(labels(&["main", "win-2"]));
        q.set_lead(Some("main".into()));
        assert_eq!(q.window_ready("main"), ReadyOutcome::Waiting);
        assert_eq!(q.lead().as_deref(), Some("main"));
        assert_eq!(q.window_ready("win-2"), ReadyOutcome::ExitNow);
        assert_eq!(q.lead(), None);
    }

    // ── decide_exit_request ──────────────────────────────────────────────

    #[test]
    fn explicit_quit_with_open_windows_prevents_and_prompts() {
        for is_macos in [true, false] {
            assert_eq!(
                decide_exit_request(Some(0), is_macos, 1, QuitPhase::Idle),
                ExitDecision::PreventAndPrompt
            );
        }
    }

    #[test]
    fn explicit_quit_with_no_windows_exits_at_once() {
        for is_macos in [true, false] {
            assert_eq!(
                decide_exit_request(Some(0), is_macos, 0, QuitPhase::Idle),
                ExitDecision::Proceed
            );
        }
    }

    #[test]
    fn confirmed_quit_goes_through() {
        for code in [None, Some(0)] {
            for is_macos in [true, false] {
                assert_eq!(
                    decide_exit_request(code, is_macos, 3, QuitPhase::Confirmed),
                    ExitDecision::Proceed
                );
            }
        }
    }

    #[test]
    fn a_restart_proceeds_without_asking_the_windows() {
        for phase in [QuitPhase::Idle, QuitPhase::Prompting] {
            for is_macos in [true, false] {
                assert_eq!(
                    decide_exit_request(Some(tauri::RESTART_EXIT_CODE), is_macos, 2, phase),
                    ExitDecision::Proceed
                );
            }
        }
    }

    #[test]
    fn repeat_quit_while_prompting_neither_reprompts_nor_force_quits() {
        assert_eq!(
            decide_exit_request(Some(0), true, 2, QuitPhase::Prompting),
            ExitDecision::PreventWhilePrompting
        );
    }

    #[test]
    fn last_window_close_keeps_macos_alive_and_quits_elsewhere() {
        assert_eq!(
            decide_exit_request(None, true, 0, QuitPhase::Idle),
            ExitDecision::KeepAliveInDock
        );
        assert_eq!(
            decide_exit_request(None, false, 0, QuitPhase::Idle),
            ExitDecision::Proceed
        );
    }

    #[test]
    fn last_window_closing_during_a_quit_completes_it_on_macos() {
        assert_eq!(
            decide_exit_request(None, true, 0, QuitPhase::Prompting),
            ExitDecision::Proceed
        );
    }

    // ── decide_should_terminate (macOS terminate:, #4456) ───────────────

    #[test]
    fn dock_or_applescript_quit_with_windows_is_cancelled_and_prompted() {
        for reason in [None, Some(0)] {
            for phase in [QuitPhase::Idle, QuitPhase::Prompting] {
                assert_eq!(
                    decide_should_terminate(reason, 1, phase),
                    TerminateDecision::CancelAndRequestQuit
                );
            }
        }
    }

    #[test]
    fn system_quit_is_never_blocked() {
        for reason in SYSTEM_QUIT_REASONS {
            for phase in [QuitPhase::Idle, QuitPhase::Prompting, QuitPhase::Confirmed] {
                assert_eq!(
                    decide_should_terminate(Some(reason), 3, phase),
                    TerminateDecision::TerminateNow
                );
            }
        }
    }

    #[test]
    fn unknown_non_zero_reason_counts_as_system() {
        assert!(is_system_quit_reason(Some(u32::from_be_bytes(*b"zzzz"))));
        assert!(!is_system_quit_reason(Some(0)));
        assert!(!is_system_quit_reason(None));
    }

    #[test]
    fn confirmed_quit_terminates() {
        assert_eq!(
            decide_should_terminate(None, 2, QuitPhase::Confirmed),
            TerminateDecision::TerminateNow
        );
    }

    #[test]
    fn user_quit_with_no_windows_terminates() {
        assert_eq!(
            decide_should_terminate(None, 0, QuitPhase::Idle),
            TerminateDecision::TerminateNow
        );
    }

    #[test]
    fn cancelled_terminate_raises_a_prompting_exit_request() {
        // The cancel path calls `AppHandle::exit(0)`; its `ExitRequested` must
        // then prompt (first time) or re-ask (dialog already open).
        assert_eq!(
            decide_exit_request(Some(0), true, 1, QuitPhase::Idle),
            ExitDecision::PreventAndPrompt
        );
        assert_eq!(
            decide_exit_request(Some(0), true, 1, QuitPhase::Prompting),
            ExitDecision::PreventWhilePrompting
        );
    }

    // ── QuitCoordinator ──────────────────────────────────────────────────

    #[test]
    fn begin_with_windows_starts_prompting() {
        let q = QuitCoordinator::new();
        assert!(matches!(
            q.begin(labels(&["main"])),
            BeginOutcome::Started { .. }
        ));
        assert_eq!(q.phase(), QuitPhase::Prompting);
    }

    #[test]
    fn begin_without_windows_confirms_at_once() {
        let q = QuitCoordinator::new();
        assert_eq!(q.begin(Vec::new()), BeginOutcome::ExitNow);
        assert_eq!(q.phase(), QuitPhase::Confirmed);
    }

    #[test]
    fn second_begin_while_prompting_is_swallowed() {
        let q = QuitCoordinator::new();
        q.begin(labels(&["main"]));
        assert_eq!(q.begin(labels(&["main"])), BeginOutcome::AlreadyPrompting);
        assert_eq!(q.phase(), QuitPhase::Prompting);
    }

    #[test]
    fn exits_only_once_every_window_is_ready() {
        let q = QuitCoordinator::new();
        q.begin(labels(&["main", "win-1"]));
        assert_eq!(q.window_ready("main"), ReadyOutcome::Waiting);
        assert_eq!(q.phase(), QuitPhase::Prompting);
        assert_eq!(q.window_ready("win-1"), ReadyOutcome::ExitNow);
        assert_eq!(q.phase(), QuitPhase::Confirmed);
    }

    #[test]
    fn cancel_aborts_the_quit_and_a_later_quit_prompts_again() {
        let q = QuitCoordinator::new();
        q.begin(labels(&["main", "win-1"]));
        q.window_ready("main");
        assert!(q.cancel());
        assert_eq!(q.phase(), QuitPhase::Idle);
        // A late ready from the other window must not resurrect the quit.
        assert_eq!(q.window_ready("win-1"), ReadyOutcome::NotQuitting);
        assert!(matches!(
            q.begin(labels(&["main", "win-1"])),
            BeginOutcome::Started { .. }
        ));
    }

    #[test]
    fn cancel_without_a_pending_quit_reports_false() {
        let q = QuitCoordinator::new();
        assert!(!q.cancel());
    }

    #[test]
    fn destroyed_window_stops_blocking_the_quit() {
        let q = QuitCoordinator::new();
        q.begin(labels(&["main", "win-1"]));
        q.window_ready("main");
        assert_eq!(q.window_gone("win-1"), ReadyOutcome::ExitNow);
    }

    #[test]
    fn ack_timeout_drops_only_unresponsive_windows() {
        let q = QuitCoordinator::new();
        // main shows the dialog; win-1 never answers; win-2 is ready.
        for label in ["main", "win-1", "win-2"] {
            q.window_listening(label);
        }
        let BeginOutcome::Started { generation } = q.begin(labels(&["main", "win-1", "win-2"]))
        else {
            panic!("expected a started quit");
        };
        q.ack_prompting("main");
        q.window_ready("win-2");
        assert_eq!(q.ack_timeout(generation), ReadyOutcome::Waiting);
        // The dialog in main is still awaited.
        assert_eq!(q.phase(), QuitPhase::Prompting);
        assert_eq!(q.window_ready("main"), ReadyOutcome::ExitNow);
    }

    #[test]
    fn ack_timeout_exits_when_no_window_answered() {
        let q = QuitCoordinator::new();
        q.window_listening("main");
        let BeginOutcome::Started { generation } = q.begin(labels(&["main"])) else {
            panic!("expected a started quit");
        };
        assert_eq!(q.ack_timeout(generation), ReadyOutcome::ExitNow);
    }

    #[test]
    fn stale_ack_timeout_does_not_touch_a_later_quit() {
        let q = QuitCoordinator::new();
        let BeginOutcome::Started { generation: first } = q.begin(labels(&["main"])) else {
            panic!("expected a started quit");
        };
        q.cancel();
        q.begin(labels(&["main"]));
        assert_eq!(q.ack_timeout(first), ReadyOutcome::NotQuitting);
        assert_eq!(q.phase(), QuitPhase::Prompting);
    }

    // ── a restart termiHub starts asks first (#8569) ─────────────────────

    fn consent() -> (
        tokio::sync::oneshot::Sender<bool>,
        tokio::sync::oneshot::Receiver<bool>,
    ) {
        tokio::sync::oneshot::channel()
    }

    #[test]
    fn restart_consents_once_every_window_agreed_and_never_exits() {
        let q = QuitCoordinator::new();
        let (tx, mut rx) = consent();
        let outcome = q.begin_restart(labels(&["main", "win-1"]), QuitReason::RestartToUpdate, tx);
        assert!(matches!(outcome, BeginOutcome::Started { .. }));
        assert_eq!(q.reason(), QuitReason::RestartToUpdate);
        assert_eq!(q.window_ready("main"), ReadyOutcome::Waiting);
        assert!(rx.try_recv().is_err(), "no answer before the last window");
        assert_eq!(q.window_ready("win-1"), ReadyOutcome::RestartConsented);
        assert_eq!(rx.try_recv(), Ok(true));
        // Idle again: a restart that then fails leaves no confirmed quit behind.
        assert_eq!(q.phase(), QuitPhase::Idle);
        assert_eq!(q.reason(), QuitReason::Quit);
    }

    #[test]
    fn restart_cancelled_in_any_window_is_refused() {
        let q = QuitCoordinator::new();
        let (tx, mut rx) = consent();
        q.begin_restart(labels(&["main"]), QuitReason::RestoreAndRestart, tx);
        q.ack_prompting("main");
        assert!(q.cancel());
        assert_eq!(rx.try_recv(), Ok(false));
        assert_eq!(q.phase(), QuitPhase::Idle);
        assert_eq!(q.reason(), QuitReason::Quit);
    }

    #[test]
    fn restart_with_no_window_consents_at_once() {
        let q = QuitCoordinator::new();
        let (tx, mut rx) = consent();
        assert_eq!(
            q.begin_restart(Vec::<String>::new(), QuitReason::RestartToUpdate, tx),
            BeginOutcome::ExitNow
        );
        assert_eq!(rx.try_recv(), Ok(true));
        assert_eq!(q.phase(), QuitPhase::Idle);
    }

    #[test]
    fn restart_while_a_quit_waits_is_refused() {
        let q = QuitCoordinator::new();
        q.begin(labels(&["main"]));
        let (tx, mut rx) = consent();
        assert_eq!(
            q.begin_restart(labels(&["main"]), QuitReason::RestartToUpdate, tx),
            BeginOutcome::AlreadyPrompting
        );
        assert!(
            rx.try_recv().is_err(),
            "the dropped sender refuses the restart"
        );
        assert_eq!(q.reason(), QuitReason::Quit);
    }

    #[test]
    fn restart_window_that_never_answers_stops_blocking_it() {
        let q = QuitCoordinator::new();
        q.window_listening("main");
        let (tx, mut rx) = consent();
        let BeginOutcome::Started { generation } =
            q.begin_restart(labels(&["main"]), QuitReason::UndoRestoreAndRestart, tx)
        else {
            panic!("expected Started");
        };
        assert_eq!(q.ack_timeout(generation), ReadyOutcome::RestartConsented);
        assert_eq!(rx.try_recv(), Ok(true));
    }

    #[test]
    fn quit_reason_serializes_camel_case() {
        assert_eq!(
            serde_json::to_string(&QuitReason::RestartToUpdate).unwrap(),
            "\"restartToUpdate\""
        );
        assert_eq!(
            serde_json::from_str::<QuitReason>("\"undoRestoreAndRestart\"").unwrap(),
            QuitReason::UndoRestoreAndRestart
        );
        assert_eq!(
            serde_json::from_str::<QuitReason>("\"restartToRecover\"").unwrap(),
            QuitReason::RestartToRecover
        );
    }

    // ── a window still loading when the quit begins (#5106) ──────────────

    #[test]
    fn window_listening_reports_a_quit_that_waits_on_it() {
        let q = QuitCoordinator::new();
        assert!(!q.window_listening("main"), "no quit in progress");
        q.begin(labels(&["main", "win-1"]));
        // win-1 opened just before Cmd+Q: the request was emitted before its
        // listener existed, so registering must tell it to answer now.
        assert!(q.window_listening("win-1"));
        // Re-registering (a StrictMode remount, a reload) asks again; harmless.
        assert!(q.window_listening("win-1"));
        q.window_ready("win-1");
        assert!(!q.window_listening("win-1"), "it already answered");
    }

    #[test]
    fn ack_timeout_keeps_waiting_for_a_window_that_was_still_loading() {
        let q = QuitCoordinator::new();
        q.window_listening("main");
        let BeginOutcome::Started { generation } = q.begin(labels(&["main", "win-1"])) else {
            panic!("expected a started quit");
        };
        assert_eq!(q.window_ready("main"), ReadyOutcome::Waiting);
        // Before #5106 the ack timeout dropped win-1 here and the app exited,
        // ending win-1's sessions without ever asking it.
        assert_eq!(q.ack_timeout(generation), ReadyOutcome::Waiting);
        assert_eq!(q.phase(), QuitPhase::Prompting);
        // It finishes loading, learns of the quit, and shows its dialog.
        assert!(q.window_listening("win-1"));
        q.ack_prompting("win-1");
        assert_eq!(q.listener_timeout(generation), ReadyOutcome::Waiting);
        assert_eq!(q.window_ready("win-1"), ReadyOutcome::ExitNow);
    }

    #[test]
    fn listener_timeout_drops_a_window_that_never_loads() {
        let q = QuitCoordinator::new();
        q.window_listening("main");
        let BeginOutcome::Started { generation } = q.begin(labels(&["main", "win-1"])) else {
            panic!("expected a started quit");
        };
        q.window_ready("main");
        assert_eq!(q.ack_timeout(generation), ReadyOutcome::Waiting);
        assert_eq!(q.listener_timeout(generation), ReadyOutcome::ExitNow);
    }

    #[test]
    fn listener_timeout_still_waits_on_an_open_dialog() {
        let q = QuitCoordinator::new();
        let BeginOutcome::Started { generation } = q.begin(labels(&["main"])) else {
            panic!("expected a started quit");
        };
        q.window_listening("main");
        q.ack_prompting("main");
        assert_eq!(q.ack_timeout(generation), ReadyOutcome::Waiting);
        assert_eq!(q.listener_timeout(generation), ReadyOutcome::Waiting);
        assert_eq!(q.window_ready("main"), ReadyOutcome::ExitNow);
    }

    #[test]
    fn a_destroyed_window_counts_as_loading_again_if_its_label_returns() {
        let q = QuitCoordinator::new();
        q.window_listening("win-1");
        q.window_gone("win-1");
        let BeginOutcome::Started { generation } = q.begin(labels(&["win-1"])) else {
            panic!("expected a started quit");
        };
        assert_eq!(q.ack_timeout(generation), ReadyOutcome::Waiting);
        assert_eq!(q.listener_timeout(generation), ReadyOutcome::ExitNow);
    }

    #[test]
    fn stale_listener_timeout_does_not_touch_a_later_quit() {
        let q = QuitCoordinator::new();
        let BeginOutcome::Started { generation: first } = q.begin(labels(&["main"])) else {
            panic!("expected a started quit");
        };
        q.cancel();
        q.begin(labels(&["main"]));
        assert_eq!(q.listener_timeout(first), ReadyOutcome::NotQuitting);
        assert_eq!(q.phase(), QuitPhase::Prompting);
    }

    #[test]
    fn force_confirm_lets_the_next_exit_proceed() {
        let q = QuitCoordinator::new();
        q.begin(labels(&["main"]));
        q.force_confirm();
        assert_eq!(
            decide_exit_request(Some(0), true, 1, q.phase()),
            ExitDecision::Proceed
        );
    }

    #[test]
    fn teardown_is_claimed_exactly_once() {
        let q = QuitCoordinator::new();
        assert!(q.take_teardown());
        assert!(!q.take_teardown());
    }

    #[test]
    fn the_exit_has_nothing_to_wait_for_before_a_teardown_started() {
        let q = QuitCoordinator::new();
        assert!(!q.teardown_started());
        assert!(q.wait_teardown_finished(Duration::from_secs(60)));
    }

    #[test]
    fn the_exit_waits_for_a_running_teardown_to_finish() {
        // #7304: the teardown runs on the async runtime; the exit path must not
        // let the process end underneath it.
        let q = std::sync::Arc::new(QuitCoordinator::new());
        assert!(q.take_teardown());
        assert!(q.teardown_started());
        let worker = {
            let q = q.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(50));
                q.mark_teardown_finished();
            })
        };
        let started = std::time::Instant::now();
        assert!(q.wait_teardown_finished(Duration::from_secs(30)));
        assert!(started.elapsed() >= Duration::from_millis(40));
        worker.join().unwrap();
        // Finished stays finished.
        assert!(q.wait_teardown_finished(Duration::ZERO));
    }

    #[test]
    fn a_teardown_that_never_finishes_cannot_hold_the_exit() {
        let q = QuitCoordinator::new();
        assert!(q.take_teardown());
        assert!(!q.wait_teardown_finished(Duration::from_millis(20)));
    }

    // ── is_file_menu (#8681) ─────────────────────────────────────────────

    #[test]
    fn new_window_goes_into_the_file_menu_only() {
        assert!(is_file_menu("File"));
        assert!(is_file_menu("&File"));
        for label in ["Edit", "View", "Window", "Help", "termiHub", "Files"] {
            assert!(!is_file_menu(label), "{label}");
        }
    }

    // ── stock_replacement (#5316) ────────────────────────────────────────

    #[test]
    fn stock_quit_is_replaced_with_the_preventable_quit() {
        assert_eq!(
            stock_replacement("Quit termiHub"),
            Some(StockReplacement::Quit)
        );
        assert_eq!(stock_replacement("&Quit"), Some(StockReplacement::Quit));
    }

    #[test]
    fn stock_close_window_is_replaced_so_cmd_w_stays_with_close_tab() {
        // muda's label, with and without the mnemonic marker it carries in state.
        assert_eq!(
            stock_replacement("C&lose Window"),
            Some(StockReplacement::CloseWindow)
        );
        assert_eq!(
            stock_replacement("Close Window"),
            Some(StockReplacement::CloseWindow)
        );
    }

    #[test]
    fn other_stock_items_are_kept() {
        for label in [
            "Minimize",
            "Zoom",
            "Hide termiHub",
            "About termiHub",
            "Copy",
            "",
        ] {
            assert_eq!(stock_replacement(label), None, "{label}");
        }
    }
}
