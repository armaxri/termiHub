//! Multi-window foundation (#1900, epic #1899).
//!
//! Backend authority for multi-window state. Separate native windows are
//! separate JavaScript contexts with no shared store, so the backend — which
//! already owns session state keyed by `session_id` — is the natural home for
//! the cross-window coordination the frontend cannot do itself (see
//! `docs/architecture/frontend.md#multiple-windows`).
//!
//! [`WindowManager`] coordinates three things:
//!
//! * **window labelling** — hands out `win-2`, `win-3`, … labels for new
//!   [`tauri::WebviewWindow`]s, reusing the lowest free number (#8681). The
//!   primary window keeps its declared `"main"` label, so the second window is
//!   "Window 2".
//! * the **`session_id → owning_window` ownership map** — the single source of
//!   truth for which window renders a session, so a tab is shown in exactly one
//!   window at a time (the claim/release handshake). Ownership is a single
//!   [`HashMap`] entry per session, which makes *two simultaneous owners*
//!   structurally impossible; a session with no entry is simply *unclaimed*
//!   (the legacy single-window case).
//! * a **pending hand-off queue** per window label — a destination window
//!   drains its queued records on boot (`take_pending_handoffs`), mirroring the
//!   existing [`PendingSpawn`](crate::spawn::handler::PendingSpawn) pattern.
//!
//! # Windows vs tab groups (maintainer decision, #1900 / #1899)
//!
//! "Do windows map onto tab groups?" was an open product question. The chosen
//! model: a **window owns sessions** (via this `session_id → window` map), orthogonal to
//! tab groups — a window's frontend store still holds its own `tabGroups[]`, and
//! the backend neither knows nor cares about groups. The ownership map is kept
//! deliberately session-keyed (not group-keyed) so that if the product later
//! decides "a window owns whole tab groups", that layer can be added on top
//! without reshaping this map.

/// Windows: `ICON_BIG` on every app window for Alt+Tab and the taskbar (#6304).
pub mod big_icon;
/// Title bar theme and background that follow the app theme (#7187).
pub mod chrome;
pub mod events;
/// Screen geometry for finding and placing windows (#7059).
pub mod geometry;
#[cfg(target_os = "macos")]
pub mod macos_terminate;
/// The rect each window had before it was maximized (#7329).
pub mod normal_rect;
pub mod quit;
/// Notice, log and recover a window whose web content process died (#4861, #6373).
pub mod web_content;

use std::collections::{BTreeSet, HashMap};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};

/// Runtime label of the primary application window (mirrors the frontend
/// `MAIN_WINDOW_LABEL`). Used to order the primary window first when assembling a
/// multi-window persisted layout, and to gate the "layout changed" nudge so the
/// main window never nudges itself into a re-save loop (#1925).
pub const MAIN_WINDOW_LABEL: &str = "main";

/// A serialized tab view-model handed from one window to another during a
/// re-parent ("move to window") operation.
///
/// The `tab` payload is an **opaque JSON envelope owned by the frontend** so the
/// tab schema can evolve (child issues #1901–#1905) without touching this
/// backend seam. The backend only ferries it from the source window to the
/// destination window's pending queue.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HandoffRecord {
    /// The frontend `TerminalTab` view-model (title, config, `contentType`,
    /// `sessionId`, placement). Opaque to the backend.
    pub tab: serde_json::Value,
}

/// What the backend knows about a hand-off's destination window (#8682).
///
/// Read from the live window right before a record is queued, so a move to a
/// window that closed after the "Move to window ▸" menu opened is refused
/// rather than queued for a window that will never drain it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HandoffTarget {
    /// A window with the target label still exists.
    pub exists: bool,
    /// The window is shown. The close flow hides a window before it destroys
    /// it, so a hidden window is closing.
    pub visible: bool,
    /// The window is minimized. Some platforms report a minimized window as
    /// not visible, but it is open and takes the tab.
    pub minimized: bool,
}

impl HandoffTarget {
    /// Whether the window can take a moved tab: it exists and is not closing.
    pub fn accepts_handoff(self) -> bool {
        self.exists && (self.visible || self.minimized)
    }
}

/// The error a refused hand-off returns (#8682). The source window keeps the
/// tab and shows this as the failure reason.
pub fn handoff_refused_message(target_label: &str) -> String {
    format!(
        "the window {} is closed or closing",
        termihub_core::util::quote_name::quote_name(&target_label)
    )
}

/// Label prefix of every window after the primary one (`win-2`, `win-3`, …).
pub const SECONDARY_WINDOW_LABEL_PREFIX: &str = "win-";

/// The number the first secondary window gets (#8681): the primary window is
/// window 1, so the second window is "Window 2".
pub const FIRST_SECONDARY_WINDOW_NUMBER: u32 = 2;

/// The `N` of a `win-N` label, or `None` for any other label.
pub fn secondary_window_number(label: &str) -> Option<u32> {
    label
        .strip_prefix(SECONDARY_WINDOW_LABEL_PREFIX)
        .and_then(|n| n.parse().ok())
}

/// The lowest window number from [`FIRST_SECONDARY_WINDOW_NUMBER`] up that is
/// not in `in_use` (#8681).
fn lowest_free_window_number(in_use: &BTreeSet<u32>) -> u32 {
    (FIRST_SECONDARY_WINDOW_NUMBER..)
        .find(|n| !in_use.contains(n))
        .unwrap_or(FIRST_SECONDARY_WINDOW_NUMBER)
}

/// Backend coordinator for windows, session ownership, and tab hand-offs.
#[derive(Default)]
pub struct WindowManager {
    /// The `N` of every `win-N` label handed out and not yet released (#8681).
    /// [`Self::next_label`] takes the lowest free number from 2 up, so the
    /// second window is "Window 2" and a closed window's number is reused.
    labels_in_use: Mutex<BTreeSet<u32>>,
    /// `session_id → owning_window_label`. At most one entry per session.
    ownership: Mutex<HashMap<String, String>>,
    /// `window_label → queued hand-off records` awaiting the window's boot/claim.
    pending: Mutex<HashMap<String, Vec<HandoffRecord>>>,
    /// `window_label → the window's live tab count`, last reported by that
    /// window (#1910). Tabs live in a window's own JS context, so a window
    /// cannot see another window's count; each window reports its own here and
    /// the "Move to Window ▸" picker reads the map to show a per-window "N tabs"
    /// hint sourced from real state rather than a placeholder. Absent until a
    /// window first reports (a freshly-booted window that has not yet reported).
    tab_counts: Mutex<HashMap<String, usize>>,
    /// `window_label → the title of the window's active tab`, last reported by
    /// that window next to its tab count (#8681). The "Move to window" picker
    /// and the close dialog show it as the hint that tells windows apart, the
    /// way the panel picker shows each panel's active tab. Absent while the
    /// window has no tab or has not reported yet.
    active_tab_titles: Mutex<HashMap<String, String>>,
    /// `window_label → the window's last-reported captured layout slice` — the
    /// aggregation authority for multi-window persistence (#1925). Each window's
    /// tab groups live in its own JS context, so the main window cannot see
    /// another window's layout; every window reports its own slice here and the
    /// main window assembles the full last-session / workspace document from
    /// [`Self::collect_layouts`].
    layouts: Mutex<HashMap<String, StoredLayout>>,
    /// Monotonic counter giving each first-seen window a stable collect order so
    /// [`Self::collect_layouts`] returns windows deterministically.
    layout_seq: AtomicU32,
    /// `window_label → tab groups to hydrate on boot` for a window spawned by a
    /// multi-window restore (#1925). Mirrors [`Self::pending`] (hand-offs) but
    /// carries whole tab groups seeded by the restore rather than one moved tab.
    pending_restores: Mutex<HashMap<String, serde_json::Value>>,
    /// The label of the window that last had focus (#8684), so a saved session
    /// records it even while no termiHub window is focused (the app is in the
    /// background). Cleared when that window is destroyed.
    last_focused: Mutex<Option<String>>,
}

/// One window's reported layout slice, held by [`WindowManager`] for the main
/// window to assemble into the full multi-window persisted document (#1925).
#[derive(Debug, Clone)]
struct StoredLayout {
    /// The window's captured `WorkspaceTabGroupDef[]` (opaque frontend JSON).
    tab_groups: serde_json::Value,
    /// Index of the active group within this window's own groups.
    active_group_index: usize,
    /// First-report order, for a deterministic secondary-window ordering.
    order: u32,
}

/// One window's reported layout slice as returned to the frontend for assembly
/// (#1925). The `tab_groups` payload is opaque frontend JSON.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct WindowLayoutReport {
    /// The reporting window's runtime label (`main`, `win-2`, …).
    pub label: String,
    /// That window's captured `WorkspaceTabGroupDef[]` (opaque frontend JSON).
    #[cfg_attr(test, ts(as = "Vec<crate::workspace::config::WorkspaceTabGroupDef>"))]
    pub tab_groups: serde_json::Value,
    /// Index of the active group within this window's own groups.
    pub active_group_index: usize,
    /// The window's live position and size (#7057), filled in by the
    /// `collect_window_layouts` command. `None` when it cannot be read (e.g.
    /// the window is minimized).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub geometry: Option<crate::workspace::config::WorkspaceWindowGeometry>,
    /// This window had focus last (#8684), so the saved session can focus it
    /// again on restore. Only present when true.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub focused: bool,
}

/// Recover a lock guard even if a previous holder panicked. Multi-window
/// coordination must never wedge because one operation poisoned a mutex.
fn recover<T>(result: Result<T, PoisonError<T>>) -> T {
    result.unwrap_or_else(PoisonError::into_inner)
}

// ── Per-OS window-close / quit policy (#1903) ────────────────────────────────
//
// With one window, "window closed" ≈ "app quit". Multi-window breaks that
// identity, so the last-window-close behaviour must follow platform convention
// (see `docs/architecture/frontend.md#multiple-windows`). These are pure,
// `#[cfg]`-gated decisions so the branches are
// unit-testable without a running event loop; `lib.rs` calls them from the
// `RunEvent` handler.

/// Elect the window that saves the last session (#7303).
///
/// The last-session document is written by exactly one window, the *saver*; the
/// others only report their layout slice. The role used to be tied to the label
/// `main`, so once that window was gone (closed while another stayed open, or
/// recreated by a macOS Dock reopen under a `win-N` label) nothing saved the
/// session any more. The role is now elected from the live windows:
///
/// - the window labelled [`MAIN_WINDOW_LABEL`] while it exists;
/// - otherwise the oldest surviving window (lowest `win-N` number, then label
///   order for anything else).
///
/// The rule is a pure function of the live label set, so every window asking at
/// the same time gets the same answer and two windows never both save.
pub fn elect_session_saver<'a>(live_labels: impl IntoIterator<Item = &'a str>) -> Option<String> {
    fn rank(label: &str) -> (u8, u64, &str) {
        if label == MAIN_WINDOW_LABEL {
            return (0, 0, label);
        }
        match label
            .strip_prefix("win-")
            .and_then(|n| n.parse::<u64>().ok())
        {
            Some(n) => (1, n, label),
            None => (2, 0, label),
        }
    }
    live_labels
        .into_iter()
        .min_by(|a, b| rank(a).cmp(&rank(b)))
        .map(str::to_string)
}

/// Whether app-wide teardown (tunnels, embedded/X servers, transfers, SFTP)
/// should run when the **last** window is destroyed.
///
/// - **Windows/Linux**: closing the last window quits the app, so tear down now.
/// - **macOS**: the app stays alive in the Dock (WKWebView convention), so
///   teardown is deferred to an actual quit (see [`quit::decide_exit_request`])
///   rather than run on window close.
pub fn should_teardown_on_last_window() -> bool {
    cfg!(not(target_os = "macos"))
}

// The `ExitRequested` decision (Dock keep-alive, explicit-quit prompt) lives in
// [`quit::decide_exit_request`] (#4296).

// ── Superseded-owner signal ──────────────────────────────────────────────────
//
// Ownership is intentionally single-owner (see [`WindowManager::claim`] /
// [`WindowManager::may_resize`]): when two windows render the same session, the
// last to claim it owns the PTY size and the other window's `resize` calls are
// denied. That denial used to be silent — the user saw a terminal that
// mysteriously would not resize. The pieces below let the claim call site push a
// targeted event to the superseded window so it can *explain* the denial. They
// change no semantics; they only make the transition observable.

/// Payload for the `session-ownership-superseded` event pushed to a window that
/// just lost ownership of a session because another window claimed it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct OwnershipSupersededPayload {
    /// The session whose ownership moved away from the notified window.
    pub session_id: String,
    /// The window label that now owns (and sizes) the session.
    pub new_owner: String,
}

/// Decide whether a [`WindowManager::claim`] that returned `previous` superseded
/// a *different* window, and if so, which window to notify and with what payload.
///
/// Returns `Some((target_label, payload))` only when there was a prior owner and
/// it differs from the new owner — the case where a window silently loses resize
/// rights. Returns `None` when the session had no prior owner (a first claim) or
/// when the same window re-claimed its own session (an idempotent re-claim), so a
/// window is never falsely told it lost a session it still owns.
pub fn superseded_notification(
    previous: Option<String>,
    new_owner: &str,
    session_id: &str,
) -> Option<(String, OwnershipSupersededPayload)> {
    match previous {
        Some(prev) if prev != new_owner => Some((
            prev,
            OwnershipSupersededPayload {
                session_id: session_id.to_string(),
                new_owner: new_owner.to_string(),
            },
        )),
        _ => None,
    }
}

// ── Terminal-output emit targeting ───────────────────────────────────────────
//
// Terminal output is the app's hottest path — every byte of process output
// crosses the webview IPC boundary. It was historically emitted as a *global
// broadcast* to every window ([`AppHandle::emit`]), so in a multi-window setup
// every window received, deserialized, and then discarded output for sessions it
// does not render — wasted IPC/decode plus a minor cross-window byte exposure.
// With the authoritative `session_id → window` ownership map (#1900/#1939) the
// emit can be narrowed to the single window that hosts the session.

/// Where a session's `terminal-output` chunk should be delivered.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OutputEmitTarget {
    /// Deliver only to this window label — the window that owns (renders) the
    /// session per the ownership map.
    Window(String),
    /// Broadcast to every window (the legacy path). Used only when the session
    /// has no owner: a background/spawned session, or the brief pre-claim moment
    /// on open/move. Broadcasting for an unknown host can never route output
    /// *away* from the window that is actually showing it.
    Broadcast,
}

/// Decide where a session's terminal output should go, from its current owner in
/// the ownership map: `Some(owner)` → that window; `None` (unclaimed) → broadcast.
///
/// This mirrors [`WindowManager::may_resize`]'s unclaimed→any-window rule: an
/// unclaimed session is delivered to all windows exactly as before, so targeting
/// can only ever *narrow* delivery once a hosting window is known — it never
/// sends output to the wrong window. The authoritative scrollback a
/// (re)attaching tab renders comes from the backend ring-buffer replay
/// (`session_get_buffer` / agent `MSG_BUFFER_REPLAY`), not from this live tail,
/// so a narrowed live stream cannot lose bytes across a tab move: the destination
/// window replays the full server-side ring buffer on attach.
pub fn output_emit_target(owner: Option<String>) -> OutputEmitTarget {
    match owner {
        Some(label) => OutputEmitTarget::Window(label),
        None => OutputEmitTarget::Broadcast,
    }
}

impl WindowManager {
    /// Create an empty manager (no extra windows, nothing claimed).
    pub fn new() -> Self {
        Self::default()
    }

    /// The [`OutputEmitTarget`] for `session_id`, resolved from the ownership
    /// map. A claimed session targets its owning window; an unclaimed
    /// session broadcasts, preserving the legacy single-window / pre-claim path.
    pub fn output_target(&self, session_id: &str) -> OutputEmitTarget {
        output_emit_target(self.owner_of(session_id))
    }

    /// Allocate a window label: `win-N` with the lowest free `N` from
    /// [`FIRST_SECONDARY_WINDOW_NUMBER`] up (#8681).
    ///
    /// The number stays taken until [`Self::release_label`] frees it, which
    /// the app does when the window is destroyed or fails to build. Two labels
    /// handed out at the same time are therefore always different.
    pub fn next_label(&self) -> String {
        let mut in_use = recover(self.labels_in_use.lock());
        let n = lowest_free_window_number(&in_use);
        in_use.insert(n);
        format!("{SECONDARY_WINDOW_LABEL_PREFIX}{n}")
    }

    /// Free the number of a `win-N` label so a later window can reuse it
    /// (#8681). Any other label (`main`, or one this manager never handed
    /// out) is ignored.
    pub fn release_label(&self, label: &str) {
        if let Some(n) = secondary_window_number(label) {
            recover(self.labels_in_use.lock()).remove(&n);
        }
    }

    // ── Ownership map ────────────────────────────────────────────────────

    /// Grant `session_id` to `window_label` (the *grant* side of the handshake).
    ///
    /// Returns the previous owner, if any. Because ownership is a single map
    /// entry, claiming atomically supersedes any prior owner — there is never a
    /// window in which the session is owned by two windows at once.
    pub fn claim(&self, session_id: &str, window_label: &str) -> Option<String> {
        let mut map = recover(self.ownership.lock());
        map.insert(session_id.to_string(), window_label.to_string())
    }

    /// Release `session_id` **only if** it is currently owned by `window_label`.
    ///
    /// Returns `true` if an entry was removed. A release from a non-owner is a
    /// no-op, so a stale/late window cannot orphan a session that another
    /// window has already claimed.
    pub fn release(&self, session_id: &str, window_label: &str) -> bool {
        let mut map = recover(self.ownership.lock());
        match map.get(session_id) {
            Some(owner) if owner == window_label => {
                map.remove(session_id);
                true
            }
            _ => false,
        }
    }

    /// Drop every ownership entry held by `window_label` (e.g. the window was
    /// destroyed). Returns the session ids that were owned by it.
    pub fn release_all_for_window(&self, window_label: &str) -> Vec<String> {
        let mut map = recover(self.ownership.lock());
        let owned: Vec<String> = map
            .iter()
            .filter(|(_, w)| w.as_str() == window_label)
            .map(|(s, _)| s.clone())
            .collect();
        for s in &owned {
            map.remove(s);
        }
        owned
    }

    /// The window currently rendering `session_id`, if any.
    pub fn owner_of(&self, session_id: &str) -> Option<String> {
        recover(self.ownership.lock()).get(session_id).cloned()
    }

    /// A snapshot of the full `session_id → owning_window_label` map.
    ///
    /// The Open Connections panel reads this once when it opens to stamp each
    /// session row with the window that owns it (#1926). Since #1939 every window
    /// claims the sessions it renders (on open/attach/restore, not only on a
    /// hand-off), so this normally covers every live session; a session still
    /// carries no entry only in the brief window before its rendering tab has
    /// claimed it, and the panel renders no window badge for it until then.
    pub fn all_owners(&self) -> HashMap<String, String> {
        recover(self.ownership.lock()).clone()
    }

    /// Whether `window_label` may issue `resize` for `session_id`.
    ///
    /// `true` when the session is **unclaimed** (legacy single-window: any
    /// window may size it) or owned by exactly this window. This is the guard
    /// that keeps a PTY's single size driven by exactly one window so two
    /// windows never race the backend resize.
    pub fn may_resize(&self, session_id: &str, window_label: &str) -> bool {
        self.may_control(session_id, window_label)
    }

    /// Whether `window_label` may send **input** (keystrokes, paste, broadcast
    /// fan-out) to `session_id` (#3368 single-attach for windows).
    ///
    /// Same rule as [`Self::may_resize`]: an unclaimed session accepts input from
    /// any window (single-window / pre-claim), a claimed one only from its owner.
    /// A window another window has taken the session over from is *evicted* — it
    /// renders the "Taken over by another window" overlay and the backend drops
    /// its input here, so a stale or racing frontend can never type into a
    /// session it no longer controls. Control returns only through an explicit
    /// Reclaim (a new [`Self::claim`]); nothing reclaims automatically.
    pub fn may_send_input(&self, session_id: &str, window_label: &str) -> bool {
        self.may_control(session_id, window_label)
    }

    /// Whether closing `window_label`'s tab may **tear down** `session_id`
    /// (#3401) — close/kill a terminal, disconnect a graphical session.
    ///
    /// Same rule as [`Self::may_send_input`]: an unclaimed session may be torn
    /// down from any window (single-window / pre-claim), a claimed one only from
    /// its owner. A window another window has taken the session over from is
    /// *evicted* and owns nothing, so closing its stale tab only drops that
    /// window's view; the session the owning window is using stays alive.
    pub fn may_close(&self, session_id: &str, window_label: &str) -> bool {
        self.may_control(session_id, window_label)
    }

    /// The single control rule behind [`Self::may_resize`],
    /// [`Self::may_send_input`] and [`Self::may_close`]: unclaimed → any window;
    /// claimed → owner only.
    /// Read under the same lock [`Self::claim`] writes, so a takeover is observed
    /// atomically — there is no moment in which two windows both pass.
    fn may_control(&self, session_id: &str, window_label: &str) -> bool {
        match recover(self.ownership.lock()).get(session_id) {
            None => true,
            Some(owner) => owner == window_label,
        }
    }

    // ── Per-window tab count (#1910) ─────────────────────────────────────

    /// Record `window_label`'s current tab count, as reported by that window.
    ///
    /// Each window owns its own tab set in a separate JS context, so it reports
    /// its count here whenever the count changes; the "Move to Window ▸" picker
    /// in every *other* window reads it back via [`Self::tab_count_of`].
    pub fn set_tab_count(&self, window_label: &str, count: usize) {
        recover(self.tab_counts.lock()).insert(window_label.to_string(), count);
    }

    /// The last tab count reported by `window_label`, or `None` if it has not
    /// reported yet (a window that just booted and has not drawn its tabs).
    pub fn tab_count_of(&self, window_label: &str) -> Option<usize> {
        recover(self.tab_counts.lock()).get(window_label).copied()
    }

    /// Record the title of `window_label`'s active tab (#8681); `None` (or a
    /// blank title) clears it.
    pub fn set_active_tab_title(&self, window_label: &str, title: Option<&str>) {
        let mut titles = recover(self.active_tab_titles.lock());
        match title.map(str::trim).filter(|t| !t.is_empty()) {
            Some(t) => {
                titles.insert(window_label.to_string(), t.to_string());
            }
            None => {
                titles.remove(window_label);
            }
        }
    }

    /// The active tab title last reported by `window_label`, or `None` when it
    /// has no tab or has not reported yet (#8681).
    pub fn active_tab_title_of(&self, window_label: &str) -> Option<String> {
        recover(self.active_tab_titles.lock())
            .get(window_label)
            .cloned()
    }

    /// Forget a window's reported tab count and active tab title (the window
    /// was destroyed), so neither map keeps a stale entry for a window that no
    /// longer exists — nor hands it to a later window that reuses the label.
    pub fn forget_tab_count(&self, window_label: &str) {
        recover(self.tab_counts.lock()).remove(window_label);
        recover(self.active_tab_titles.lock()).remove(window_label);
    }

    // ── Per-window layout aggregation for persistence (#1925) ─────────────

    /// Record `window_label`'s current captured layout slice for the main window
    /// to aggregate into a multi-window persisted document.
    ///
    /// Returns whether the stored slice actually *changed*. The caller uses this
    /// to nudge the main window to re-persist only on a real change — never on a
    /// redundant re-report of an unchanged layout, which would otherwise loop the
    /// main window's re-save.
    pub fn report_layout(
        &self,
        window_label: &str,
        tab_groups: serde_json::Value,
        active_group_index: usize,
    ) -> bool {
        let mut map = recover(self.layouts.lock());
        let changed = match map.get(window_label) {
            Some(existing) => {
                existing.tab_groups != tab_groups
                    || existing.active_group_index != active_group_index
            }
            None => true,
        };
        // Preserve a window's first-seen order across re-reports so the collect
        // order is stable while it stays open.
        let order = map
            .get(window_label)
            .map(|l| l.order)
            .unwrap_or_else(|| self.layout_seq.fetch_add(1, Ordering::SeqCst));
        map.insert(
            window_label.to_string(),
            StoredLayout {
                tab_groups,
                active_group_index,
                order,
            },
        );
        changed
    }

    /// Forget a window's reported layout slice (the window was destroyed) so an
    /// assembled document never carries a window that no longer exists.
    pub fn forget_layout(&self, window_label: &str) {
        recover(self.layouts.lock()).remove(window_label);
        let mut last_focused = recover(self.last_focused.lock());
        if last_focused.as_deref() == Some(window_label) {
            *last_focused = None;
        }
    }

    /// Remember `focused_now` as the window that last had focus (#8684). `None`
    /// (no termiHub window is focused right now) keeps the window remembered
    /// before, so a save made while the app is in the background still records
    /// the window the user worked in.
    pub fn note_focused(&self, focused_now: Option<&str>) {
        if let Some(label) = focused_now {
            *recover(self.last_focused.lock()) = Some(label.to_string());
        }
    }

    /// Every window's reported layout slice, ordered main-window-first then by
    /// first-report order, for the main window to assemble the full document.
    pub fn collect_layouts(&self) -> Vec<WindowLayoutReport> {
        let focused = recover(self.last_focused.lock()).clone();
        let map = recover(self.layouts.lock());
        let mut entries: Vec<(&String, &StoredLayout)> = map.iter().collect();
        entries.sort_by(|(la, a), (lb, b)| {
            let a_main = la.as_str() == MAIN_WINDOW_LABEL;
            let b_main = lb.as_str() == MAIN_WINDOW_LABEL;
            // Main first (a_main "greater"), then by first-report order.
            b_main.cmp(&a_main).then_with(|| a.order.cmp(&b.order))
        });
        entries
            .into_iter()
            .map(|(label, l)| WindowLayoutReport {
                label: label.clone(),
                tab_groups: l.tab_groups.clone(),
                active_group_index: l.active_group_index,
                geometry: None,
                focused: focused.as_deref() == Some(label.as_str()),
            })
            .collect()
    }

    // ── Pending window-restore queue (#1925) ─────────────────────────────

    /// Queue the tab groups a restore-spawned window should hydrate on boot.
    pub fn queue_restore(&self, window_label: &str, groups: serde_json::Value) {
        recover(self.pending_restores.lock()).insert(window_label.to_string(), groups);
    }

    /// Take (and clear) the restore payload queued for `window_label`, if any.
    pub fn take_restore(&self, window_label: &str) -> Option<serde_json::Value> {
        recover(self.pending_restores.lock()).remove(window_label)
    }

    // ── Hand-off queue ───────────────────────────────────────────────────

    /// Queue a hand-off record for `window_label` to drain later.
    pub fn queue_handoff(&self, window_label: &str, record: HandoffRecord) {
        recover(self.pending.lock())
            .entry(window_label.to_string())
            .or_default()
            .push(record);
    }

    /// Take (and clear) all hand-off records queued for `window_label`.
    pub fn take_handoffs(&self, window_label: &str) -> Vec<HandoffRecord> {
        recover(self.pending.lock())
            .remove(window_label)
            .unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The window-close flow (#1903) prevents the OS default close and calls
    /// `getCurrentWindow().destroy()` from the frontend. Under Tauri v2's ACL
    /// that IPC is denied unless the window's capability grants
    /// `core:window:allow-destroy` — and `core:window:default` grants only
    /// read-only queries, not destroy. Without this permission every close is
    /// swallowed and the app can never be quit (#2089). Guard the capability so
    /// the grant cannot silently regress, and make sure it reaches both the
    /// primary `main` window and the multi-window `win-N` labels.
    #[test]
    fn default_capability_allows_window_destroy_for_every_window() {
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../../capabilities/default.json"))
                .expect("capabilities/default.json is valid JSON");

        let permissions: Vec<&str> = capability["permissions"]
            .as_array()
            .expect("capability has a permissions array")
            .iter()
            .filter_map(|p| p.as_str())
            .collect();
        assert!(
            permissions.contains(&"core:window:allow-destroy"),
            "default capability must grant core:window:allow-destroy so the \
             close-window flow can actually close the window (#2089); got {permissions:?}"
        );
        // The close flow hides the window before destroying it, and shows it
        // again if the destroy fails (#6368).
        for needed in ["core:window:allow-hide", "core:window:allow-show"] {
            assert!(
                permissions.contains(&needed),
                "default capability must grant {needed} for the hide-settle-destroy \
                 window teardown (#6368); got {permissions:?}"
            );
        }

        let windows: Vec<&str> = capability["windows"]
            .as_array()
            .expect("capability has a windows array")
            .iter()
            .filter_map(|w| w.as_str())
            .collect();
        assert!(
            windows.contains(&"main"),
            "capability must cover the primary `main` window; got {windows:?}"
        );
        assert!(
            windows.iter().any(|w| *w == "win-*" || *w == "*"),
            "capability must cover secondary `win-N` windows so their \
             close-window flow works too (#2089); got {windows:?}"
        );
    }

    #[test]
    fn only_an_open_window_accepts_a_handoff() {
        let open = HandoffTarget {
            exists: true,
            visible: true,
            minimized: false,
        };
        assert!(open.accepts_handoff());
        assert!(
            HandoffTarget {
                visible: false,
                minimized: true,
                ..open
            }
            .accepts_handoff(),
            "a minimized window is open"
        );
        assert!(
            !HandoffTarget {
                visible: false,
                ..open
            }
            .accepts_handoff(),
            "a hidden window is closing (#8682)"
        );
        assert!(
            !HandoffTarget {
                exists: false,
                ..open
            }
            .accepts_handoff(),
            "a closed window takes no tab (#8682)"
        );
        assert!(handoff_refused_message("win-2").contains("win-2"));
    }

    fn record(session_id: &str) -> HandoffRecord {
        HandoffRecord {
            tab: serde_json::json!({ "sessionId": session_id }),
        }
    }

    #[test]
    fn main_is_the_session_saver_while_it_lives() {
        assert_eq!(
            elect_session_saver(["win-2", "main", "win-1"]).as_deref(),
            Some("main")
        );
    }

    #[test]
    fn the_oldest_window_saves_once_main_is_gone() {
        // #7303: closing `main` while other windows stay open hands the role on.
        assert_eq!(
            elect_session_saver(["win-10", "win-2", "win-3"]).as_deref(),
            Some("win-2")
        );
    }

    #[test]
    fn a_dock_reopened_window_is_the_saver() {
        // #7303: the macOS Dock reopen creates a lone `win-N`; it must save.
        assert_eq!(elect_session_saver(["win-4"]).as_deref(), Some("win-4"));
        assert_eq!(elect_session_saver(std::iter::empty::<&str>()), None);
    }

    #[test]
    fn next_label_starts_at_two_and_is_unique() {
        // #8681: the primary window is window 1, so the second is "Window 2".
        let wm = WindowManager::new();
        assert_eq!(wm.next_label(), "win-2");
        assert_eq!(wm.next_label(), "win-3");
        assert_eq!(wm.next_label(), "win-4");
    }

    #[test]
    fn next_label_reuses_the_lowest_released_number() {
        let wm = WindowManager::new();
        let labels: Vec<String> = (0..4).map(|_| wm.next_label()).collect();
        assert_eq!(labels, ["win-2", "win-3", "win-4", "win-5"]);
        wm.release_label("win-4");
        wm.release_label("win-3");
        assert_eq!(wm.next_label(), "win-3", "the lowest free number first");
        assert_eq!(wm.next_label(), "win-4");
        assert_eq!(wm.next_label(), "win-6", "no gap left, so the next new one");
    }

    #[test]
    fn closing_every_secondary_window_starts_over_at_two() {
        let wm = WindowManager::new();
        let a = wm.next_label();
        let b = wm.next_label();
        wm.release_label(&a);
        wm.release_label(&b);
        assert_eq!(wm.next_label(), "win-2");
    }

    #[test]
    fn releasing_a_foreign_label_changes_nothing() {
        let wm = WindowManager::new();
        assert_eq!(wm.next_label(), "win-2");
        wm.release_label("main");
        wm.release_label("win-x");
        wm.release_label("win-9");
        assert_eq!(wm.next_label(), "win-3");
    }

    #[test]
    fn secondary_window_number_parses_only_win_labels() {
        assert_eq!(secondary_window_number("win-2"), Some(2));
        assert_eq!(secondary_window_number("win-12"), Some(12));
        assert_eq!(secondary_window_number("main"), None);
        assert_eq!(secondary_window_number("win-"), None);
        assert_eq!(secondary_window_number("popout"), None);
    }

    #[test]
    fn claim_records_owner_and_returns_previous() {
        let wm = WindowManager::new();
        assert_eq!(wm.owner_of("s1"), None, "unclaimed session has no owner");
        assert_eq!(wm.claim("s1", "main"), None, "first claim has no previous");
        assert_eq!(wm.owner_of("s1"), Some("main".to_string()));
    }

    #[test]
    fn claim_supersedes_previous_owner_never_two_owners() {
        let wm = WindowManager::new();
        wm.claim("s1", "main");
        // Re-parenting: window win-1 grabs the session.
        let previous = wm.claim("s1", "win-1");
        assert_eq!(previous, Some("main".to_string()));
        // Exactly one owner at all times — the map has a single entry.
        assert_eq!(wm.owner_of("s1"), Some("win-1".to_string()));
    }

    #[test]
    fn claim_release_handshake_never_leaves_zero_owners_mid_move() {
        let wm = WindowManager::new();
        wm.claim("s1", "main");
        // Destination grants first (per the handshake), so the session always
        // has exactly one owner across the move — never zero.
        assert_eq!(wm.owner_of("s1"), Some("main".to_string()));
        wm.claim("s1", "win-1");
        assert_eq!(wm.owner_of("s1"), Some("win-1".to_string()));
        // The source's late release for its old ownership is now a no-op —
        // it does not own the session any more, so it cannot orphan it.
        assert!(!wm.release("s1", "main"));
        assert_eq!(wm.owner_of("s1"), Some("win-1".to_string()));
    }

    #[test]
    fn release_by_owner_clears_but_non_owner_is_noop() {
        let wm = WindowManager::new();
        wm.claim("s1", "win-1");
        assert!(!wm.release("s1", "win-2"), "non-owner release is a no-op");
        assert_eq!(wm.owner_of("s1"), Some("win-1".to_string()));
        assert!(wm.release("s1", "win-1"), "owner release clears");
        assert_eq!(wm.owner_of("s1"), None);
        assert!(!wm.release("s1", "win-1"), "double release is a no-op");
    }

    #[test]
    fn release_all_for_window_drops_only_that_windows_sessions() {
        let wm = WindowManager::new();
        wm.claim("s1", "win-1");
        wm.claim("s2", "win-1");
        wm.claim("s3", "main");
        let mut dropped = wm.release_all_for_window("win-1");
        dropped.sort();
        assert_eq!(dropped, vec!["s1".to_string(), "s2".to_string()]);
        assert_eq!(wm.owner_of("s1"), None);
        assert_eq!(wm.owner_of("s2"), None);
        assert_eq!(wm.owner_of("s3"), Some("main".to_string()));
    }

    #[test]
    fn all_owners_snapshots_the_full_ownership_map() {
        let wm = WindowManager::new();
        assert!(wm.all_owners().is_empty(), "no claims → empty snapshot");
        wm.claim("s1", "win-1");
        wm.claim("s2", "win-1");
        wm.claim("s3", "main");
        let owners = wm.all_owners();
        assert_eq!(owners.len(), 3);
        assert_eq!(owners.get("s1"), Some(&"win-1".to_string()));
        assert_eq!(owners.get("s2"), Some(&"win-1".to_string()));
        assert_eq!(owners.get("s3"), Some(&"main".to_string()));
        // The snapshot is a copy — mutating the manager does not change it.
        wm.release("s1", "win-1");
        assert_eq!(
            owners.get("s1"),
            Some(&"win-1".to_string()),
            "snapshot is detached from later releases"
        );
    }

    #[test]
    fn may_resize_allows_unclaimed_and_owner_only() {
        let wm = WindowManager::new();
        // Unclaimed: any window may size it (legacy single-window behaviour).
        assert!(wm.may_resize("s1", "main"));
        assert!(wm.may_resize("s1", "win-1"));
        // Once claimed, only the owner may size it — no two-window race.
        wm.claim("s1", "win-1");
        assert!(wm.may_resize("s1", "win-1"));
        assert!(!wm.may_resize("s1", "main"));
    }

    #[test]
    fn may_send_input_allows_unclaimed_and_owner_only() {
        // #3368: input follows the same single-owner rule as resize.
        let wm = WindowManager::new();
        assert!(wm.may_send_input("s1", "main"));
        assert!(wm.may_send_input("s1", "win-1"));
        wm.claim("s1", "main");
        assert!(wm.may_send_input("s1", "main"));
        assert!(
            !wm.may_send_input("s1", "win-1"),
            "a non-owning window's input is rejected"
        );
    }

    #[test]
    fn may_close_allows_unclaimed_and_owner_only() {
        // #3401: closing an evicted window's tab must not tear the session down.
        let wm = WindowManager::new();
        assert!(wm.may_close("s1", "main") && wm.may_close("s1", "win-1"));
        wm.claim("s1", "main");
        wm.claim("s1", "win-1");
        assert!(
            !wm.may_close("s1", "main"),
            "evicted main keeps its hands off"
        );
        assert!(wm.may_close("s1", "win-1"), "the owner closes as before");
        wm.release("s1", "win-1");
        assert!(
            wm.may_close("s1", "main"),
            "released → unclaimed → any window"
        );
    }

    #[test]
    fn takeover_then_reclaim_flips_input_control_between_windows() {
        // #3368 two-window flow: A owns → B takes over (A evicted) → A reclaims
        // (B evicted). Exactly one window may send input at every step.
        let wm = WindowManager::new();
        assert_eq!(wm.claim("s1", "main"), None);
        assert!(wm.may_send_input("s1", "main") && !wm.may_send_input("s1", "win-1"));

        let prev = wm.claim("s1", "win-1");
        assert_eq!(prev, Some("main".to_string()), "B's takeover supersedes A");
        assert_eq!(
            superseded_notification(prev, "win-1", "s1").map(|(t, _)| t),
            Some("main".to_string()),
            "A (the evicted window) is the one told it lost the session"
        );
        assert!(!wm.may_send_input("s1", "main"), "evicted A sends no input");
        assert!(wm.may_send_input("s1", "win-1"));

        let prev = wm.claim("s1", "main");
        assert_eq!(prev, Some("win-1".to_string()), "A's Reclaim supersedes B");
        assert!(wm.may_send_input("s1", "main"));
        assert!(!wm.may_send_input("s1", "win-1"), "B is evicted in turn");
    }

    #[test]
    fn concurrent_claim_race_leaves_exactly_one_owner() {
        // #3368: two windows claiming the same session at once must converge on a
        // single owner, and exactly one of them may send input afterwards. Each
        // claim observes the other's (or nobody's) previous ownership — never its
        // own — so the pair of `previous` values is consistent with one ordering.
        for _ in 0..200 {
            let wm = std::sync::Arc::new(WindowManager::new());
            let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
            let handles: Vec<_> = ["main", "win-1"]
                .into_iter()
                .map(|label| {
                    let wm = wm.clone();
                    let barrier = barrier.clone();
                    std::thread::spawn(move || {
                        barrier.wait();
                        wm.claim("s1", label)
                    })
                })
                .collect();
            let prevs: Vec<Option<String>> = handles
                .into_iter()
                .map(|h| h.join().expect("claim thread panicked"))
                .collect();
            let owner = wm.owner_of("s1").expect("the session has an owner");
            let other = if owner == "main" { "win-1" } else { "main" };
            // The winner (last writer) superseded the loser; the loser saw none.
            let (main_prev, win_prev) = (&prevs[0], &prevs[1]);
            if owner == "main" {
                assert_eq!(main_prev.as_deref(), Some("win-1"));
                assert_eq!(win_prev, &None);
            } else {
                assert_eq!(win_prev.as_deref(), Some("main"));
                assert_eq!(main_prev, &None);
            }
            assert!(wm.may_send_input("s1", &owner));
            assert!(!wm.may_send_input("s1", other));
        }
    }

    #[test]
    fn superseded_notification_targets_prior_owner_when_a_different_window_claims() {
        // A different window superseded "main": "main" is the loser to notify, and
        // the payload names the session and the window that now owns (sizes) it.
        let got = superseded_notification(Some("main".to_string()), "win-1", "s1");
        assert_eq!(
            got,
            Some((
                "main".to_string(),
                OwnershipSupersededPayload {
                    session_id: "s1".to_string(),
                    new_owner: "win-1".to_string(),
                }
            )),
            "the prior owner must be told which window took the session"
        );
    }

    #[test]
    fn superseded_notification_is_none_on_a_first_claim() {
        // No prior owner (a session's first claim) → nobody lost it → no signal.
        assert_eq!(superseded_notification(None, "main", "s1"), None);
    }

    #[test]
    fn output_emit_target_maps_owner_to_window_and_none_to_broadcast() {
        // The pure decision — a known owner narrows the emit to that
        // window; no owner falls back to the legacy broadcast.
        assert_eq!(
            output_emit_target(Some("win-2".to_string())),
            OutputEmitTarget::Window("win-2".to_string())
        );
        assert_eq!(output_emit_target(None), OutputEmitTarget::Broadcast);
    }

    #[test]
    fn output_target_broadcasts_for_an_unclaimed_session() {
        // A background/spawned session, or the brief pre-claim moment on
        // open/move, has no owner → broadcast to every window, exactly the legacy
        // path. Output is never routed away from the window rendering it.
        let wm = WindowManager::new();
        assert_eq!(wm.output_target("s1"), OutputEmitTarget::Broadcast);
    }

    #[test]
    fn output_target_is_the_owning_window_once_claimed() {
        let wm = WindowManager::new();
        wm.claim("s1", "win-1");
        assert_eq!(
            wm.output_target("s1"),
            OutputEmitTarget::Window("win-1".to_string()),
            "a claimed session targets only its owning window"
        );
    }

    #[test]
    fn output_target_follows_ownership_across_a_move_then_falls_back() {
        // The emit target tracks the hosting window across a re-parent: the
        // destination grants first, so the target moves atomically to the new
        // owner — output follows the tab to its new window with no wrong-window
        // window. When the owner releases (tab closed/destroyed), it falls back to
        // broadcast rather than targeting a window that no longer renders it.
        let wm = WindowManager::new();
        wm.claim("s1", "main");
        assert_eq!(
            wm.output_target("s1"),
            OutputEmitTarget::Window("main".to_string())
        );
        wm.claim("s1", "win-1");
        assert_eq!(
            wm.output_target("s1"),
            OutputEmitTarget::Window("win-1".to_string()),
            "targeting follows the destination-grants-first claim"
        );
        wm.release("s1", "win-1");
        assert_eq!(
            wm.output_target("s1"),
            OutputEmitTarget::Broadcast,
            "a released session broadcasts rather than targeting a stale window"
        );
    }

    #[test]
    fn superseded_notification_is_none_when_the_same_window_reclaims() {
        // The owning window re-claiming its own session must never tell *itself*
        // it lost the session — that would explain a resize denial that isn't real.
        assert_eq!(
            superseded_notification(Some("win-1".to_string()), "win-1", "s1"),
            None
        );
    }

    #[test]
    fn broadened_claim_keeps_single_window_resize_and_single_owner_on_move() {
        // #1939: every window now claims the sessions it renders, so a session in
        // a lone window is *claimed* (by "main") rather than left unclaimed. This
        // must not change single-window resize gating: the owning window still
        // resizes it.
        let wm = WindowManager::new();
        assert_eq!(
            wm.claim("s1", "main"),
            None,
            "first render claims the session"
        );
        assert!(
            wm.may_resize("s1", "main"),
            "the sole window that rendered (and claimed) the session still resizes it"
        );

        // A move re-parents the session: the destination grants first, so there is
        // never a moment with two owners, and the source's later release is a
        // no-op that cannot orphan the moved session.
        assert_eq!(
            wm.claim("s1", "win-1"),
            Some("main".to_string()),
            "destination supersedes the previous owner atomically"
        );
        assert_eq!(wm.owner_of("s1"), Some("win-1".to_string()));
        assert!(!wm.release("s1", "main"), "stale source release is a no-op");
        assert_eq!(
            wm.owner_of("s1"),
            Some("win-1".to_string()),
            "single-owner invariant holds across the move"
        );
        // Resize gating followed ownership to the destination.
        assert!(wm.may_resize("s1", "win-1"));
        assert!(!wm.may_resize("s1", "main"));

        // Closing the tab in the owning window relinquishes ownership.
        assert!(wm.release("s1", "win-1"), "owner release clears the entry");
        assert_eq!(wm.owner_of("s1"), None);
    }

    #[test]
    fn last_window_teardown_policy_is_per_os() {
        // macOS keeps the app alive on last-window-close, so teardown is
        // deferred; every other platform tears down when the last window goes.
        if cfg!(target_os = "macos") {
            assert!(!should_teardown_on_last_window());
        } else {
            assert!(should_teardown_on_last_window());
        }
    }

    #[test]
    fn tab_count_is_reported_read_back_and_forgotten() {
        let wm = WindowManager::new();
        // Unreported window has no count (freshly booted, tabs not yet drawn).
        assert_eq!(wm.tab_count_of("win-1"), None);

        wm.set_tab_count("win-1", 2);
        wm.set_tab_count("main", 0);
        assert_eq!(wm.tab_count_of("win-1"), Some(2));
        assert_eq!(
            wm.tab_count_of("main"),
            Some(0),
            "zero is 'empty', not absent"
        );

        // A re-report overwrites the previous value.
        wm.set_tab_count("win-1", 5);
        assert_eq!(wm.tab_count_of("win-1"), Some(5));

        // Forgetting a destroyed window drops only its entry.
        wm.forget_tab_count("win-1");
        assert_eq!(wm.tab_count_of("win-1"), None);
        assert_eq!(wm.tab_count_of("main"), Some(0));
    }

    #[test]
    fn active_tab_title_is_reported_cleared_and_forgotten() {
        // #8681: the hint the window pickers show next to each window.
        let wm = WindowManager::new();
        assert_eq!(wm.active_tab_title_of("win-2"), None);
        wm.set_active_tab_title("win-2", Some("  build-server  "));
        assert_eq!(
            wm.active_tab_title_of("win-2").as_deref(),
            Some("build-server")
        );
        wm.set_active_tab_title("win-2", Some("   "));
        assert_eq!(
            wm.active_tab_title_of("win-2"),
            None,
            "a blank title clears"
        );
        wm.set_active_tab_title("win-2", Some("logs"));
        wm.set_active_tab_title("win-2", None);
        assert_eq!(wm.active_tab_title_of("win-2"), None);
        wm.set_active_tab_title("win-2", Some("logs"));
        wm.forget_tab_count("win-2");
        assert_eq!(
            wm.active_tab_title_of("win-2"),
            None,
            "a reused label must not inherit the closed window's title"
        );
    }

    #[test]
    fn report_layout_reports_signals_change_and_forgets() {
        let wm = WindowManager::new();
        let groups = |n: &str| serde_json::json!([{ "name": n }]);

        // First report of a window is always a change.
        assert!(wm.report_layout("main", groups("a"), 0));
        // Re-reporting the identical slice is not a change (prevents re-save loop).
        assert!(!wm.report_layout("main", groups("a"), 0));
        // A different slice — or a different active index — is a change.
        assert!(wm.report_layout("main", groups("b"), 0));
        assert!(wm.report_layout("main", groups("b"), 1));

        // Forgetting a destroyed window drops its slice; a later report is "new".
        wm.forget_layout("main");
        assert!(wm.report_layout("main", groups("b"), 1));
    }

    #[test]
    fn collect_layouts_orders_main_first_then_first_report_order() {
        let wm = WindowManager::new();
        let groups = |n: &str| serde_json::json!([{ "name": n }]);

        // Report secondaries before main to prove main is floated to the front.
        wm.report_layout("win-2", groups("b"), 0);
        wm.report_layout("win-1", groups("c"), 0);
        wm.report_layout("main", groups("a"), 0);

        let collected: Vec<String> = wm.collect_layouts().into_iter().map(|r| r.label).collect();
        // Main first, then secondaries in first-report order (win-2 before win-1).
        assert_eq!(collected, vec!["main", "win-2", "win-1"]);

        // A window keeps its order across re-reports.
        wm.report_layout("win-2", groups("b2"), 0);
        let collected: Vec<String> = wm.collect_layouts().into_iter().map(|r| r.label).collect();
        assert_eq!(collected, vec!["main", "win-2", "win-1"]);
    }

    #[test]
    fn collect_layouts_marks_the_window_that_last_had_focus() {
        let wm = WindowManager::new();
        let groups = |n: &str| serde_json::json!([{ "name": n }]);
        wm.report_layout("main", groups("a"), 0);
        wm.report_layout("win-1", groups("b"), 0);
        let focused = |wm: &WindowManager| -> Vec<String> {
            wm.collect_layouts()
                .into_iter()
                .filter(|r| r.focused)
                .map(|r| r.label)
                .collect()
        };

        // Nothing focused yet: no window is marked.
        assert!(focused(&wm).is_empty());

        wm.note_focused(Some("win-1"));
        assert_eq!(focused(&wm), vec!["win-1"]);

        // The app went to the background: the last focused window stays marked.
        wm.note_focused(None);
        assert_eq!(focused(&wm), vec!["win-1"]);

        // The focused window closed: nothing is marked, the restore falls back
        // to the main window.
        wm.forget_layout("win-1");
        assert!(focused(&wm).is_empty());
    }

    #[test]
    fn pending_restore_is_queued_and_drained_once() {
        let wm = WindowManager::new();
        let payload = serde_json::json!({ "tabGroups": [{ "name": "g" }] });
        assert_eq!(
            wm.take_restore("win-1"),
            None,
            "unseeded window has nothing"
        );

        wm.queue_restore("win-1", payload.clone());
        assert_eq!(wm.take_restore("win-1"), Some(payload));
        // Drained, not copied — a second take is empty.
        assert_eq!(wm.take_restore("win-1"), None);
    }

    #[test]
    fn handoff_queue_is_drained_once_per_window() {
        let wm = WindowManager::new();
        wm.queue_handoff("win-1", record("s1"));
        wm.queue_handoff("win-1", record("s2"));
        wm.queue_handoff("win-2", record("s3"));

        let taken = wm.take_handoffs("win-1");
        assert_eq!(taken.len(), 2);
        // A second drain yields nothing — records are taken, not copied.
        assert!(wm.take_handoffs("win-1").is_empty());
        // A different window's queue is untouched.
        assert_eq!(wm.take_handoffs("win-2").len(), 1);
        // An unknown window simply has an empty queue.
        assert!(wm.take_handoffs("win-99").is_empty());
    }
}
