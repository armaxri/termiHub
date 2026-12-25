import { debounceWrite } from "@/utils/debouncedWrites";
import { StateCreator } from "zustand";

import type { AppState } from "../appStore";
import {
  buildTransferAwareHandoff,
  canCarryEditorBuffer,
  canMoveTabWithoutSession,
  currentWindowLabel,
  pairBatchHandoffRecord,
  pruneForeignTransfers,
  readTabFormDraft,
  transferViewMovesUnpaired,
} from "../windowHelpers";
import { newId } from "@/services/transport/ids";
import { collectWindowTabs, getComposedLayout, withComposedLayout } from "../layoutHelpers";
import {
  dirtyEditorTabs,
  tabCommandActivity,
  tabSessionLiveness,
  type TabSessionLiveness,
} from "@/utils/tabLiveSession";
import { currentSessionView, effectiveExitedMap } from "@/store/sessionBridge";
import { probeTabsActivity } from "@/utils/foregroundProbe";
import { resolveCloseConfirm } from "@/utils/closeConfirm";
import { currentSettingsView } from "@/store/settingsBridge";
import { LAST_SESSION_SAVE_DEBOUNCE_MS } from "../restoreHelpers";
import {
  cancelConnecting as apiCancelConnecting,
  closeTerminal as apiCloseTerminal,
  detachPersistentTab as apiDetachPersistentTab,
  openWindow,
  sendHandoffToWindow,
  claimSession,
  listSessionOwners,
  takePendingHandoffs,
  reportWindowLayout,
} from "@/services/api";
import type {
  MoveWindowTarget,
  TabHandoffRecord,
  WindowInfo,
  WindowCloseDirtyEditor,
  WindowCloseOtherTab,
  WindowCloseRequest,
  QuitReason,
} from "@/types/window";
import type { TerminalTab } from "@/types/terminal";
import {
  classifyWindowCloseSessions,
  windowCloseEndsOnlyIdleSessions,
  windowCloseWouldLoseData,
} from "@/utils/windowClose";
import { resolveWindowEviction } from "@/utils/tabOwnership";
import { captureAllTabGroups } from "@/utils/workspaceLayout";
import { currentWorkflowRunView } from "@/store/workflowRunBridge";
import { macroTargetLabel } from "./macroRunHistory";
import { currentAgentsView } from "@/store/agentsBridge";
import { servicesAtQuit } from "@/utils/servicesAtQuit";
import { isMac } from "@/utils/platform";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { toast } from "@/components/ui";
import { errorMessage } from "@/utils/errorMessage";
import { frontendError, frontendLog, frontendWarn } from "@/utils/frontendLog";
import { clock } from "@/utils/clock";
import { quoteName } from "@/utils/joinWords";

/** Debounce timer for reporting a secondary window's layout slice (#1925). */

/**
 * Window-management slice (appStore god-module split via #2881):
 * the multi-window session-ownership mirror (#1900 / #1964 / #3368), draining
 * queued tab hand-offs, reporting this window's layout to the aggregation
 * authority (#1925), opening a new window (#1902), and the close-with-live-tabs
 * classification and outcomes (#1903).
 *
 * Extracted verbatim from the monolithic root store as a behavior-preserving
 * Zustand slice. The only textual change is that the root-local `curLayout()`
 * closure is spelled out as its definition, `getComposedLayout(get())`.
 * Cross-domain calls (`hydrateHandoffTab`, `endWindowSessions`,
 * `clearMovingSession`, `refreshSessionOwners`) go through `get()`, so call order
 * is unchanged. The three actions that rewrite the tab trees (`moveTabToWindow`,
 * `hydrateHandoffTab` and `receivePendingWindowRestore`) live in TabGroupsSlice:
 * they commit through the `setAndReseed` layout reseed (#2562), which belongs to
 * the core tabs/layout domain.
 */
export interface WindowManagementSlice {
  // ── Multi-window foundation (#1900) ──
  /**
   * Session ids currently being re-parented to another window. While a session
   * is in this set, the source window's {@link Terminal} must NOT close the
   * backend session on unmount — the destination window is adopting it. The flag
   * is consumed once by the source's deferred close.
   */
  movingSessionIds: string[];
  /**
   * Session ids whose Transfer Queue rows this window handed off to another
   * window (#1951). While a session id is in this set, this window's transfer
   * folds ({@link applyTransferProgress}, {@link applyTransferProgressToQueue})
   * ignore its broadcast `transfer-progress` events, so a moved-away transfer is
   * not re-adopted into the source window's queue. Cleared for a session when it
   * is hydrated back in ({@link hydrateHandoffTab}) or a new local transfer is
   * seeded for it ({@link seedTransferQueue}).
   */
  releasedTransferSessions: string[];
  /**
   * This window's runtime label (`main`, `win-1`, …), captured once at store
   * creation. Used to scope transfer folds to the owning window (#1964): a
   * broadcast `transfer-progress` event is folded only when this window owns the
   * transfer's session. Falls back to {@link MAIN_WINDOW_LABEL} outside Tauri.
   */
  windowLabel: string;
  /**
   * Local mirror of the backend `session_id → owning_window` map (#1900),
   * refreshed while transfers are active (#1964). Gates the transfer folds
   * ({@link applyTransferProgress}, {@link applyTransferProgressToQueue}) so a
   * transfer is shown only in the window that owns its session — even without a
   * tab move (which #1951 already handled via {@link releasedTransferSessions}).
   * A session absent from the map is unclaimed (background/spawned, or not yet
   * claimed) and folds everywhere as a safe fallback.
   */
  sessionOwners: Record<string, string>;
  /**
   * Replace {@link sessionOwners} with a fresh snapshot and drop any transient
   * {@link transfers} / persistent {@link transferQueue} rows for sessions now
   * owned by a *different* window (#1964). Rows for sessions this window renders
   * locally are always kept, so a stale snapshot can never evict a live row.
   */
  setSessionOwners: (owners: Record<string, string>) => void;
  /**
   * Refetch the backend ownership map into {@link sessionOwners} (#1964).
   * Best-effort (a failed refetch keeps the previous map). Callers that fire it
   * on high-frequency events (e.g. `transfer-progress`) should coalesce — see
   * {@link useTransferEvents}.
   */
  refreshSessionOwners: () => Promise<void>;
  /**
   * Whether *this* window is evicted from `sessionId` (#3368): another window
   * has taken the session over, so this window must send it no input or resize
   * until the user explicitly reclaims it. Resolved from {@link sessionOwners}
   * via `resolveWindowEviction` (unclaimed / owned here / mid-move → `false`).
   */
  isSessionWindowEvicted: (sessionId: string | null | undefined) => boolean;
  /**
   * Explicit **Reclaim** of a session another window took over (#3368): claim it
   * for this window (the backend supersedes the other window atomically and that
   * window folds to its Evicted overlay in turn), then refresh the ownership
   * mirror so this window leaves the evicted state immediately. Never called
   * automatically — only from the overlay's Reclaim button — so control cannot
   * ping-pong between windows. Resolves `true` on success.
   */
  reclaimWindowSession: (sessionId: string) => Promise<boolean>;
  /** Whether a session is mid-move (read by the source Terminal's unmount cleanup). */
  isSessionMoving: (sessionId: string) => boolean;
  /** Clear a session's moving flag once the source has released its view. */
  clearMovingSession: (sessionId: string) => void;
  /** Drain and hydrate any hand-off records queued for this window. */
  receivePendingHandoffs: () => Promise<void>;
  /**
   * Report this (secondary) window's captured layout slice to the backend
   * aggregation authority (#1925) so the main window can persist a document that
   * spans every window. Debounced via {@link scheduleWindowLayoutReport}.
   */
  reportOwnWindowLayout: () => Promise<void>;
  /** Debounced trigger for {@link reportOwnWindowLayout} on a layout change. */
  scheduleWindowLayoutReport: () => void;
  /**
   * Open a brand-new, empty native window (no hand-off) — the top-level "New
   * Window" command (#1902). The window boots into the empty-window CTA state.
   * Failures are surfaced as a recoverable toast rather than thrown.
   */
  openNewWindow: () => Promise<void>;

  /**
   * Pending close-with-live-tabs decision (#1903). Non-null while the
   * detach-vs-terminate dialog is open for this window; set by
   * {@link prepareWindowClose} and cleared when the dialog resolves.
   */
  pendingWindowClose: WindowCloseRequest | null;
  /** Set or clear the pending close-with-live-tabs decision (#1903). */
  setPendingWindowClose: (request: WindowCloseRequest | null) => void;
  /**
   * Tabs whose connection is still starting (#5112): tab id → the connect id of
   * its in-flight `create_connection`. Set and cleared by the {@link Terminal}
   * around each create. The close and quit decisions list these tabs as
   * starting connections that will be ended.
   */
  startingConnects: Record<string, string>;
  /** Record (`connectId`) or clear (`null`) a tab's in-flight create (#5112). */
  setConnectStarting: (tabId: string, connectId: string | null) => void;
  /**
   * Set once this window's sessions are being ended for a confirmed window
   * close (#5112). A create that resolves from then on is closed at once by the
   * {@link Terminal} instead of becoming a live session nobody owns.
   */
  windowSessionsEnding: boolean;
  /**
   * Assess this window's owned live sessions when the OS requests its close
   * (#1903) and pick the next step:
   *
   * - `"proceed"` — nothing would be lost: the window is empty, or every live
   *   session is persistent/agent and is detached here (kept running) with a
   *   toast. Also when the close-confirm choice is "Only when a program is
   *   running" and every session the close ends is known to sit idle at its
   *   prompt (#6805); those end here. The caller may destroy the window.
   * - `"prompt"` — at least one non-persistent session would be terminated, or
   *   an editor tab holds unsaved changes, so the decision dialog is
   *   raised ({@link pendingWindowClose}); the caller
   *   must NOT destroy the window — the dialog resolves it.
   */
  prepareWindowClose: (otherWindows: WindowInfo[]) => Promise<"proceed" | "prompt">;
  /**
   * Assess this window when the app is asked to quit (#4296), using the same
   * classification as {@link prepareWindowClose}:
   *
   * - `"ready"` — nothing would be lost (no live session, or only persistent /
   *   agent ones, which keep running), so this window agrees to the quit.
   * - `"prompt"` — a non-persistent session or an unsaved editor would be lost,
   *   so the decision dialog is raised in quit mode ({@link pendingWindowClose}).
   *
   * `ownsServices`: this window asks about the services that have connections open
   * (#6028), so that a quit asks once, not in every window.
   *
   * `reason`: a restart termiHub starts (#8569) asks the same question, and
   * the dialog is worded for it.
   *
   * Unlike a window close, nothing is detached or ended here: another window
   * may still cancel the quit, and the app exit itself ends the sessions.
   */
  prepareAppQuit: (ownsServices?: boolean, reason?: QuitReason) => "ready" | "prompt";
  /**
   * End this window's connections that are still starting (#5112), for a
   * window that is about to close: from now on a create that resolves is closed
   * at once, every in-flight create is cancelled, and this waits (bounded by
   * {@link STARTING_CONNECT_SETTLE_MS}) until they have settled. The backend
   * closes one that finishes only after the window is gone.
   */
  endStartingConnects: () => Promise<void>;
  /**
   * Destructive close outcome (#1903): detach every persistent/agent session
   * and terminate every non-persistent one owned by this window. Connections
   * still starting are ended through {@link endStartingConnects} (#5112).
   */
  endWindowSessions: () => Promise<void>;
  /**
   * Safe close outcome (#1903): re-parent every owned live session tab into
   * another window so nothing is lost, reusing the #1900 hand-off seam. Dirty
   * file editors move too, carrying their unsaved buffer (#4412); dirty
   * connection, tunnel and workspace editors and an unsaved Settings panel
   * carry their form draft without typed secrets (#4500, #4758); and so does
   * every other tab a hand-off can describe, such as saved file editors,
   * Settings or the log viewer (#4501, {@link canMoveTabWithoutSession}). A
   * transfer view stays paired with its terminal when that terminal moves too,
   * and reopens unpaired otherwise (#4751).
   * Rejects, moving nothing, only while a dirty editor cannot be read (it is
   * not mounted to hand over its unsaved state).
   */
  moveWindowSessionsToWindow: (target: MoveWindowTarget) => Promise<void>;
}

/**
 * The window-close dialog rows for this window's unsaved editors,
 * each flagged with whether "Move tabs" can carry its unsaved state (#4412,
 * #4500) and, for a form editor, which typed secrets stay behind.
 */
function dirtyEditorRows(
  tabs: TerminalTab[],
  editorDirty: Readonly<Record<string, boolean>>
): WindowCloseDirtyEditor[] {
  return dirtyEditorTabs(tabs, editorDirty).map((tab) => {
    const clearedSecrets = readTabFormDraft(tab)?.clearedSecrets;
    return {
      tabId: tab.id,
      title: tab.title,
      movable: canCarryEditorBuffer(tab),
      ...(clearedSecrets && clearedSecrets.length > 0 ? { clearedSecrets } : {}),
    };
  });
}

/**
 * The tabs "Move tabs" hands to the destination window, in hand-off order:
 * session tabs first, so a remote editor's backing session (and a transfer
 * view's terminal, #4751) is already in the destination when the tab that
 * needs it arrives, then every other tab the destination can reopen, dirty
 * file editors included (#4501).
 */
function windowMoveTabs(windowTabs: TerminalTab[]): TerminalTab[] {
  return [
    ...windowTabs.filter((tab) => tab.sessionId),
    ...windowTabs.filter(canMoveTabWithoutSession),
  ];
}

/**
 * The window-close dialog rows for this window's tabs that have neither a live
 * session nor unsaved changes (#4501), each flagged with whether "Move tabs"
 * reopens it in the destination window and, for a transfer view whose terminal
 * stays behind, that it reopens unpaired (#4751).
 */
function otherTabRows(
  tabs: TerminalTab[],
  editorDirty: Readonly<Record<string, boolean>>
): WindowCloseOtherTab[] {
  const movingTabIds = new Set(windowMoveTabs(tabs).map((tab) => tab.id));
  return tabs
    .filter((tab) => !tab.sessionId && editorDirty[tab.id] !== true)
    .map((tab) => {
      const movable = canMoveTabWithoutSession(tab);
      return {
        tabId: tab.id,
        title: tab.title,
        contentType: tab.contentType,
        movable,
        ...(movable && transferViewMovesUnpaired(tab, movingTabIds) ? { unpaired: true } : {}),
      };
    });
}

/** `recording` for a {@link WindowCloseRequest}, omitted when nothing would be lost. */
function recordingField(state: AppState): Pick<WindowCloseRequest, "recording"> {
  const { recording, recordedTake } = state;
  if (recording && (recording.keys > 0 || !recordedTake)) {
    // Nothing typed yet is nothing to lose, unless an editor waits hidden for it.
    if (recording.keys === 0 && recording.intoEditor === null) return {};
    return { recording: { tabTitle: recording.tabTitle, keys: recording.keys } };
  }
  return recordedTake
    ? { recording: { tabTitle: recordedTake.tabTitle, keys: recordedTake.chunks.length } }
    : {};
}

/** `runs` for a {@link WindowCloseRequest}, omitted when no automation runs here. */
function runsField(state: AppState): Pick<WindowCloseRequest, "runs"> {
  const { macroPlayback } = state;
  const runs = [
    ...currentWorkflowRunView().runs.map((run) => ({
      key: run.runId,
      name: run.workflowName,
      tabTitle: run.label || macroTargetLabel(state, run.tabId),
      ...(state.automationWaits.some((w) => w.runId === run.runId) ? { waiting: true } : {}),
    })),
    ...(macroPlayback ? (macroPlayback.targetTabIds ?? [macroPlayback.tabId]) : []).map(
      (tabId) => ({
        key: tabId,
        name: macroPlayback?.macroName ?? "",
        tabTitle: macroTargetLabel(state, tabId),
      })
    ),
  ];
  return runs.length > 0 ? { runs } : {};
}

/**
 * `services` for a {@link WindowCloseRequest} (#6028, question 2): what stops with
 * the app, when one of them has connections open now.
 */
function servicesField(state: AppState): Pick<WindowCloseRequest, "services"> {
  const services = servicesAtQuit({
    tunnels: state.tunnels,
    tunnelStates: state.tunnelStates,
    servers: state.embeddedServers,
    serverStates: state.embeddedServerStates,
    agents: currentAgentsView().remoteAgents,
  });
  return services.length > 0 ? { services } : {};
}

/** `otherTabs` for a {@link WindowCloseRequest}, omitted when there are none. */
function otherTabsField(
  tabs: TerminalTab[],
  editorDirty: Readonly<Record<string, boolean>>
): Pick<WindowCloseRequest, "otherTabs"> {
  const otherTabs = otherTabRows(tabs, editorDirty);
  return otherTabs.length > 0 ? { otherTabs } : {};
}

/**
 * How long a window close waits for its still-starting connections to settle
 * after cancelling them (#5112). The backend closes a session that finishes
 * starting after its window is gone, so this bound only keeps the window open
 * long enough for the clean, frontend-side close.
 */
export const STARTING_CONNECT_SETTLE_MS = 3000;

/** This window's tabs whose connection is still starting (#5112). */
function startingTabIds(state: AppState): Set<string> {
  return new Set(Object.keys(state.startingConnects));
}

/**
 * The one close rule (#8643) over the store's current maps, for the window
 * close rows: a direct link that is reconnecting ends nothing, an agent
 * session that is reconnecting may still run there.
 */
function windowTabLiveness(state: AppState): (tab: TerminalTab) => TabSessionLiveness {
  const sessions = currentSessionView();
  const maps = {
    terminalExitedTabs: effectiveExitedMap(sessions),
    terminalSpawnErrors: state.terminalSpawnErrors,
    sessions,
  };
  return (tab) => tabSessionLiveness(tab, maps);
}

/**
 * Resolve once no create is in flight any more, or after `timeoutMs` (#5112).
 * Polls the store: a create settles when its {@link Terminal} clears it.
 */
async function waitForStartingConnects(get: () => AppState, timeoutMs: number): Promise<void> {
  const deadline = clock.now() + timeoutMs;
  while (Object.keys(get().startingConnects).length > 0 && clock.now() < deadline) {
    await new Promise((resolve) => clock.setTimeout(resolve, 50));
  }
}

/** What {@link handOffWindowTabs} handed to the destination window. */
export interface WindowTabsHandOff {
  /** The tabs the destination received, in hand-off order. */
  moved: TerminalTab[];
  /** Every tab the hand-off tried to move: {@link moved}, then those it did not reach. */
  attempted: TerminalTab[];
  /** The moved tabs' transfer session ids (#1951), released from this window's map. */
  transferSessionIds: string[];
  /** Every session the hand-off marked as moving, moved or not. */
  sessionIds: string[];
  /** The destination's label, once known; a new window's label once it opened. */
  label: string | null;
  /** Why the hand-off stopped before the last tab; `null` when every tab arrived. */
  error: unknown;
}

/**
 * Hand every tab of this window that can move to `target` (#1903, #8698): the
 * close dialog's "Move tabs" and "Move all tabs to window ▸" both go through
 * it. Session tabs go first, so a remote editor's backing session (and a
 * transfer view's terminal, #4751) is already in the destination when the tab
 * that needs it arrives. The tabs stay in this window's tree; the caller
 * either closes the window or removes the moved ones.
 *
 * Rejects, moving nothing, while a dirty editor cannot be read. A failed send
 * does not reject: the result says which tabs arrived and why the rest did not.
 * The moving flags of the tabs that did not arrive stay set for the caller to
 * clear, since only it knows whether the window survives.
 */
export async function handOffWindowTabs(
  get: () => AppState,
  set: Parameters<StateCreator<AppState>>[0],
  target: MoveWindowTarget
): Promise<WindowTabsHandOff> {
  const windowTabs = collectWindowTabs(get());
  const dirty = dirtyEditorTabs(windowTabs, get().editorDirtyTabs);
  // An editor whose unsaved state cannot travel blocks the whole move: moving
  // the rest and closing the window would discard it silently (#4412).
  const stuck = dirty.filter((tab) => !canCarryEditorBuffer(tab));
  if (stuck.length > 0) {
    throw new Error(
      `Save or discard ${stuck.map((tab) => quoteName(tab.title)).join(", ")} before moving tabs`
    );
  }
  const tabs = windowMoveTabs(windowTabs);
  const none: WindowTabsHandOff = {
    moved: [],
    attempted: tabs,
    transferSessionIds: [],
    sessionIds: [],
    label: target.kind === "existing" ? target.label : null,
    error: null,
  };
  if (tabs.length === 0) return none;

  // Build a hand-off record per tab before anything else happens. Each
  // record holds its editor buffer by value, so the source window's teardown
  // (#4313) dropping the editor's state cannot reach the moved copy (#4412).
  // The Transfer Queue is region-authoritative and shared (#2229), so no queue
  // rows are carried — the destination window already sees them.
  // Every record names its source tab and this move's batch, so the
  // destination can re-pair a transfer view with its moved terminal (#4751).
  const batchId = newId("move");
  const movingTabIds = new Set(tabs.map((tab) => tab.id));
  const handoffs = tabs.map((tab) => {
    const built = buildTransferAwareHandoff(tab, get().tabTerminalOptions[tab.id]);
    return {
      tab,
      transferSessionIds: built.transferSessionIds,
      record: pairBatchHandoffRecord(built.record, tab.id, batchId, movingTabIds),
    };
  });

  // Mark every session as moving up front so a source Terminal unmounting
  // during the window teardown does NOT tear down the backend session — the
  // destination window adopts each still-running session (#1900 seam).
  const sessionIds = tabs.flatMap((tab) => (tab.sessionId ? [tab.sessionId] : []));
  set((state) => ({
    movingSessionIds: Array.from(new Set([...state.movingSessionIds, ...sessionIds])),
  }));
  const result: WindowTabsHandOff = { ...none, sessionIds };
  try {
    for (const handoff of handoffs) {
      if (result.label === null) {
        // Create the destination window seeded with the first tab; the rest
        // are queued for it to drain on boot / on the nudge.
        result.label = await openWindow(handoff.record);
      } else {
        await sendHandoffToWindow(result.label, handoff.record);
      }
      result.moved.push(handoff.tab);
      result.transferSessionIds.push(...handoff.transferSessionIds);
    }
  } catch (err) {
    result.error = err;
  }
  return result;
}

export const createWindowManagementSlice: StateCreator<AppState, [], [], WindowManagementSlice> = (
  set,
  get
) => ({
  // ── Multi-window foundation (#1900) ──
  movingSessionIds: [],
  releasedTransferSessions: [],
  windowLabel: currentWindowLabel(),
  sessionOwners: {},
  setSessionOwners: (owners) =>
    set((state) => ({
      sessionOwners: owners,
      ...pruneForeignTransfers(withComposedLayout(state), owners),
    })),
  refreshSessionOwners: async () => {
    try {
      get().setSessionOwners(await listSessionOwners());
    } catch (err) {
      // Ownership is advisory (see `bestEffortOwnership`): a failed refetch must
      // never disrupt the transfer UI — the stale map keeps the previous scoping.
      // It is still a real IPC failure, so it reaches the Log Viewer.
      frontendWarn("window_management", `refresh session owners failed: ${errorMessage(err)}`);
    }
  },
  isSessionMoving: (sessionId) => get().movingSessionIds.includes(sessionId),
  isSessionWindowEvicted: (sessionId) => {
    const state = get();
    return (
      resolveWindowEviction({
        sessionId,
        sessionOwners: state.sessionOwners,
        windowLabel: state.windowLabel,
        moving: !!sessionId && state.movingSessionIds.includes(sessionId),
      }) !== null
    );
  },
  reclaimWindowSession: async (sessionId) => {
    try {
      await claimSession(sessionId);
    } catch (err) {
      frontendLog("multi_window", `Failed to reclaim session ${sessionId}: ${errorMessage(err)}`);
      toast.failure({ title: `Couldn't reclaim the session`, reason: err });
      return false;
    }
    // Leave the evicted state at once rather than waiting for the
    // `session-ownership-changed` round-trip, then converge on the backend map.
    set((state) => ({
      sessionOwners: { ...state.sessionOwners, [sessionId]: state.windowLabel },
    }));
    await get().refreshSessionOwners();
    return true;
  },
  clearMovingSession: (sessionId) =>
    set((state) => ({
      movingSessionIds: state.movingSessionIds.filter((id) => id !== sessionId),
    })),

  receivePendingHandoffs: async () => {
    let records: TabHandoffRecord[];
    try {
      records = await takePendingHandoffs();
    } catch (err) {
      frontendLog("multi_window", `takePendingHandoffs failed: ${errorMessage(err)}`);
      return;
    }
    for (const record of records) {
      // Claim ownership for this window so the backend `session → window` map
      // points here (single-owner invariant + resize gating).
      if (record.tab.sessionId) {
        try {
          await claimSession(record.tab.sessionId);
        } catch (err) {
          frontendLog("multi_window", `claimSession failed: ${errorMessage(err)}`);
        }
      }
      get().hydrateHandoffTab(record);
    }
  },

  reportOwnWindowLayout: async () => {
    const layout = getComposedLayout(get());
    const tabGroups = captureAllTabGroups(
      layout.tabGroups,
      layout.activeTabGroupId,
      layout.rootPanel,
      currentConnectionsView().connections,
      { tabColors: get().tabColors, activePanelId: layout.activePanelId }
    );
    const activeGroupIndex = Math.max(
      0,
      layout.tabGroups.findIndex((g) => g.id === layout.activeTabGroupId)
    );
    try {
      await reportWindowLayout(tabGroups, activeGroupIndex);
    } catch (err) {
      frontendLog("multi_window", `reportWindowLayout failed: ${errorMessage(err)}`);
    }
  },

  scheduleWindowLayoutReport: () => {
    // While a restore/hydrate is settling, the layout tree is mid-flight; a
    // report now would push a transient slice to the aggregation authority and
    // nudge the main window to persist it (#1146). Hold until settled.
    if (get().restoreInProgress) return;
    debounceWrite("window-layout", LAST_SESSION_SAVE_DEBOUNCE_MS, () =>
      get().reportOwnWindowLayout()
    );
  },

  openNewWindow: async () => {
    // No hand-off record: the new window boots empty and shows the
    // empty-window CTA (#1902). Window creation is a fast native op, so no
    // pending toast — only a recoverable error toast if it fails.
    try {
      await openWindow();
    } catch (err) {
      frontendLog("multi_window", `openNewWindow failed: ${errorMessage(err)}`);
      toast.failure({
        title: "Couldn't open a new window",
        reason: err,
        retry: () => void get().openNewWindow(),
      });
    }
  },

  // ── Close-with-live-tabs decision surface (#1903) ────────────────────
  pendingWindowClose: null,
  setPendingWindowClose: (request) => set({ pendingWindowClose: request }),
  startingConnects: {},
  setConnectStarting: (tabId, connectId) =>
    set((state) => {
      if (connectId !== null) {
        return { startingConnects: { ...state.startingConnects, [tabId]: connectId } };
      }
      if (!(tabId in state.startingConnects)) return {};
      const { [tabId]: _settled, ...rest } = state.startingConnects;
      return { startingConnects: rest };
    }),
  windowSessionsEnding: false,

  prepareWindowClose: async (otherWindows) => {
    const tabs = collectWindowTabs(get());
    const starting = startingTabIds(get());
    // What runs in each session the close would end (#6805): the shell's marks,
    // else the local foreground probe (#6804), bounded by its timeout.
    const livenessOf = windowTabLiveness(get());
    const probed = await probeTabsActivity(
      tabs.filter((tab) => livenessOf(tab) === "live" && !starting.has(tab.id))
    );
    const sessions = classifyWindowCloseSessions(
      tabs,
      starting,
      (tabId) => tabCommandActivity(tabId, probed),
      // The re-read after the probe: a session may have dropped meanwhile.
      windowTabLiveness(get())
    );
    // Unsaved editors carry no session, so the session classification never
    // sees them; a dirty editor alone must still stop the close.
    const dirtyEditors = dirtyEditorRows(tabs, get().editorDirtyTabs);
    // A starting connection is already a session row (#5112), not an other tab.
    const otherTabs = otherTabsField(
      tabs.filter((tab) => !starting.has(tab.id)),
      get().editorDirtyTabs
    );
    // A recording lives in this window only: closing it must ask too (#5818).
    const recording = recordingField(get());
    // So does a run: it types from this window and stops with it (#6026).
    const runs = runsField(get());
    // On Windows and Linux the last window ends the app, and its services (#6028).
    const services = otherWindows.length === 0 && !isMac() ? servicesField(get()) : {};
    if (dirtyEditors.length > 0 || recording.recording || runs.runs || services.services) {
      set({
        pendingWindowClose: {
          sessions,
          otherWindows,
          ...(dirtyEditors.length > 0 ? { dirtyEditors } : {}),
          ...otherTabs,
          ...recording,
          ...runs,
          ...services,
        },
      });
      return "prompt";
    }
    if (sessions.length === 0) {
      // Nothing a close would end — nothing to decide, just close. A link
      // that is reconnecting ends nothing (#8643) but may still hold a backend
      // id: tear it down quietly, as a confirmed close would.
      await get().endWindowSessions();
      return "proceed";
    }
    if (!windowCloseWouldLoseData(sessions)) {
      // Every owned session detaches cleanly — no data is lost, so close with
      // just a toast instead of a dialog.
      await get().endWindowSessions();
      // toast-policy: explains-outcome — the window closes, the sessions keep running elsewhere
      toast.success(
        `${sessions.length} session${sessions.length === 1 ? "" : "s"} detached — still running`
      );
      return "proceed";
    }
    if (
      resolveCloseConfirm(currentSettingsView()) === "running" &&
      windowCloseEndsOnlyIdleSessions(sessions)
    ) {
      // Every session the close ends sits idle at its prompt: under "Only when
      // a program is running" the window closes like a group of idle tabs
      // does (#6805). Unknown activity never gets here.
      await get().endWindowSessions();
      return "proceed";
    }
    // At least one non-persistent session would be terminated — raise the
    // detach-vs-terminate decision surface.
    set({ pendingWindowClose: { sessions, otherWindows, ...otherTabs } });
    return "prompt";
  },

  prepareAppQuit: (ownsServices = true, reason = "quit") => {
    const tabs = collectWindowTabs(get());
    // Asked about once, in the window that owns them (#6028).
    const services = ownsServices ? servicesField(get()) : {};
    // The quit decides synchronously, so only the shells' marks name what runs.
    const sessions = classifyWindowCloseSessions(
      tabs,
      startingTabIds(get()),
      (tabId) => tabCommandActivity(tabId),
      windowTabLiveness(get())
    );
    const dirtyEditors = dirtyEditorRows(tabs, get().editorDirtyTabs);
    const recording = recordingField(get());
    const runs = runsField(get());
    if (
      dirtyEditors.length === 0 &&
      !recording.recording &&
      !runs.runs &&
      !services.services &&
      !windowCloseWouldLoseData(sessions)
    ) {
      return "ready";
    }
    set({
      pendingWindowClose: {
        sessions,
        otherWindows: [],
        mode: reason,
        ...(dirtyEditors.length > 0 ? { dirtyEditors } : {}),
        ...recording,
        ...runs,
        ...services,
      },
    });
    return "prompt";
  },

  endStartingConnects: async () => {
    // From here on a create that resolves is closed at once (#5112).
    set({ windowSessionsEnding: true });
    const starting = Object.entries(get().startingConnects);
    if (starting.length === 0) return;
    for (const [tabId, connectId] of starting) {
      frontendLog("multi_window", `Ending the connection still starting in tab ${tabId}`);
      apiCancelConnecting(connectId).catch((err: unknown) => {
        frontendWarn(
          "multi_window",
          `Cancelling the starting connect ${connectId} failed: ${errorMessage(err)}`
        );
      });
    }
    await waitForStartingConnects(get, STARTING_CONNECT_SETTLE_MS);
  },

  endWindowSessions: async () => {
    const settled = get().endStartingConnects();
    const tabs = collectWindowTabs(get()).filter((tab) => tab.sessionId);
    await Promise.all(
      tabs.map((tab) => {
        const sessionId = tab.sessionId as string;
        // Bulk window-session teardown: surface a failed detach/close at ERROR
        // (a leaked session), LogViewer-only with no per-item toast.
        const teardown = tab.persistentConnectionId
          ? apiDetachPersistentTab(sessionId, tab.id)
          : apiCloseTerminal(sessionId);
        return teardown.catch((err: unknown) => {
          frontendError(
            "workspace",
            `Failed to tear down session ${sessionId} on window close: ${errorMessage(err)}`
          );
        });
      })
    );
    await settled;
  },

  moveWindowSessionsToWindow: async (target) => {
    const result = await handOffWindowTabs(get, set, target);
    if (result.error === null) return;
    // Hand-off failed: clear the moving flags so a later close still tears the
    // sessions down rather than leaking them.
    for (const sessionId of result.sessionIds) get().clearMovingSession(sessionId);
    frontendLog("multi_window", `move window sessions failed: ${errorMessage(result.error)}`);
    throw result.error;
  },
});
