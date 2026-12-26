/**
 * Moving tabs to another window (#8685, #8698): a whole tab group, a whole
 * panel, every tab of this window, or any set of tabs. It uses the batch
 * hand-off (`buildHandoffBatch` / `sendHandoffBatch`, shared with the close
 * dialog's `moveWindowSessionsToWindow`), the source-side departure every
 * window move shares (`departTabs` over `layoutWithoutTabs`, the single-tab
 * move included) and the single-tab move's ending (`finishTabMove`, #8682):
 *
 * - every tab the destination took leaves this window;
 * - the tabs it did not take stay, and one failure toast says how many, with a
 *   Retry for just those, aimed at a new window that already took the first;
 * - once every tab arrived, the destination is focused, and a secondary window
 *   the move emptied closes; the main window never closes this way.
 */
import type { StateCreator } from "zustand";
import { toast } from "@/components/ui";
import { canMoveTabToWindow } from "@/components/Terminal/tabMenuCapabilities";
import type { TerminalTab } from "@/types/terminal";
import type { HandoffGroup, MoveWindowTarget } from "@/types/window";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { quoteName } from "@/utils/joinWords";
import { findLeaf, getAllLeaves } from "@/utils/panelTree";
import type { AppState } from "./appStore";
import { layoutWithoutTabs, type DepartedTabsOptions } from "./departedTabsLayout";
import { buildHandoffBatch, sendHandoffBatch } from "./handoffBatch";
import { describeMovedGroup, newGroupMoveKey } from "./movedGroupHandoff";
import type { LayoutCommit } from "./slices/layoutCommit";
import { describeMoveTarget, finishTabMove } from "./tabMoveFeedback";
import { prunedTabsState, releaseTabFromSharedRegions } from "./tabTeardown";
import { stopAutomationsOnTabs } from "./stopTabAutomations";
import { canCarryEditorBuffer, removeTransferSessionsFromWindow } from "./windowHelpers";
import { notifyWorkflowTabDeparted } from "./workflowSessionTriggers";

type StoreSet = Parameters<StateCreator<AppState>>[0];

/** A tab that left this window for another one. */
export interface TabDeparture {
  tabId: string;
  /** Its transfer session ids, dropped from this window's transient map (#1951). */
  transferSessionIds: string[];
}

/** The window moves a store slice offers (#8685, #8698). */
export interface TabWindowMoves {
  /** Take tabs that went to another window out of this window's tab groups. */
  departTabs: (departures: readonly TabDeparture[], options?: DepartedTabsOptions) => void;
  /** Move the tabs `tabIds`, wherever they are in this window, to `target`. */
  moveTabsToWindow: (tabIds: readonly string[], target: MoveWindowTarget) => Promise<void>;
  /** Move every tab of the panel `panelId` (of the shown group) to `target`. */
  movePanelToWindow: (panelId: string, target: MoveWindowTarget) => Promise<void>;
  /**
   * Move every tab of the group `groupId` to `target`. The emptied group is
   * closed, unless it is the window's only group.
   */
  moveTabGroupToWindow: (groupId: string, target: MoveWindowTarget) => Promise<void>;
  /**
   * Merge this window into `target` (#8698): every tab that can move goes, and
   * the groups it empties close; the window's last group stays.
   */
  moveAllTabsToWindow: (target: MoveWindowTarget) => Promise<void>;
}

/** "1 tab", "3 tabs". */
function tabCount(n: number): string {
  return n === 1 ? "1 tab" : `${n} tabs`;
}

/** Why tabs stayed when the hand-off itself refused nothing. */
function stayReason(stuck: readonly TerminalTab[]): Error {
  if (stuck.length > 0) {
    return new Error(`Save or discard ${stuck.map((t) => quoteName(t.title)).join(", ")} first`);
  }
  return new Error("This kind of tab can't move to another window");
}

/** Bind the window moves to a slice's `set` / `get` and layout commit. */
export function createTabWindowMoves(
  set: StoreSet,
  get: () => AppState,
  { curLayout, setAndReseed }: Pick<LayoutCommit, "curLayout" | "setAndReseed">
): TabWindowMoves {
  /** Every tab of this window, across its groups, in tree order. */
  const windowTabs = (): TerminalTab[] => {
    const layout = curLayout();
    return layout.tabGroups.flatMap((group) => {
      const root = group.id === layout.activeTabGroupId ? layout.rootPanel : group.rootPanel;
      return getAllLeaves(root).flatMap((leaf) => leaf.tabs);
    });
  };

  /** Every tab of this window among `tabIds`, in tree order. */
  const locate = (tabIds: readonly string[]): TerminalTab[] => {
    const wanted = new Set(tabIds);
    return windowTabs().filter((tab) => wanted.has(tab.id));
  };

  const departTabs: TabWindowMoves["departTabs"] = (departures, options) => {
    if (departures.length === 0) return;
    // The old tab ids now exist in no window (the destination mints fresh
    // ones), so release them from the shared regions as a close would (#4313).
    // Ownership release and close triggers are skipped: the sessions are
    // moving, not closing. Their on-connect records go, though (#4784).
    for (const { tabId } of departures) {
      releaseTabFromSharedRegions(get, tabId);
      notifyWorkflowTabDeparted({ get, set }, tabId);
    }
    const departed = new Set(departures.map((d) => d.tabId));
    // Non-intent structural writer (#2283 slice E2 / #2562): compute the trees
    // and reseed the region. The Terminal unmount sees the moving flag and
    // keeps the backend session for the destination.
    setAndReseed((state) => ({
      ...prunedTabsState(state, [...departed]),
      ...layoutWithoutTabs(state, departed, options),
      zoomedTabId:
        state.zoomedTabId !== null && departed.has(state.zoomedTabId) ? null : state.zoomedTabId,
      // Drop the moved tabs' transient `transfers` rows (#1951); the shared
      // Transfer Queue region is unaffected — every window already sees it.
      ...removeTransferSessionsFromWindow(
        state,
        departures.flatMap((d) => d.transferSessionIds)
      ),
    }));
  };

  /**
   * Hand `located` to `target`, then depart the tabs that arrived. A
   * whole-group move passes its `group`; its Retry keeps it, so the rest joins
   * that group in the destination (#8697).
   */
  const handOff = async (
    located: readonly TerminalTab[],
    target: MoveWindowTarget,
    options?: DepartedTabsOptions,
    group?: HandoffGroup
  ): Promise<void> => {
    const dirty = get().editorDirtyTabs;
    const stuck = located.filter((tab) => dirty[tab.id] === true && !canCarryEditorBuffer(tab));
    const movable = located.filter(
      (tab) => canMoveTabToWindow(tab) && !stuck.some((s) => s.id === tab.id)
    );
    // Session tabs first, so a remote editor's backing session (and a
    // transfer view's terminal, #4751) is in the destination before it.
    const ordered = [
      ...movable.filter((tab) => tab.sessionId),
      ...movable.filter((tab) => !tab.sessionId),
    ];
    // A run types from this window into its terminal, which goes with the tab
    // and stops taking this window's input once the destination has it: the
    // run stops first, saying the tab moved, instead of failing (#9028).
    stopAutomationsOnTabs(get, ordered, "moved");
    const batch = buildHandoffBatch(ordered, get().tabTerminalOptions, group);
    const sessionIds = ordered.flatMap((tab) => (tab.sessionId ? [tab.sessionId] : []));
    // Moving sessions survive their source view unmounting (#1900 seam).
    set((state) => ({
      movingSessionIds: Array.from(new Set([...state.movingSessionIds, ...sessionIds])),
    }));
    const result = await sendHandoffBatch(
      batch.map((e) => e.record),
      target
    );
    for (const tab of ordered.slice(result.sent)) {
      if (tab.sessionId) get().clearMovingSession(tab.sessionId);
    }
    if (result.error !== undefined) {
      frontendLog("multi_window", `move tabs to window failed: ${errorMessage(result.error)}`);
    }
    departTabs(
      batch.slice(0, result.sent).map((e) => ({
        tabId: e.tab.id,
        transferSessionIds: e.transferSessionIds,
      })),
      options
    );

    const sentIds = new Set(ordered.slice(0, result.sent).map((tab) => tab.id));
    const stayed = located.filter((tab) => !sentIds.has(tab.id)).map((tab) => tab.id);
    if (stayed.length > 0) {
      // A new window that opened already holds the first tabs: Retry fills it.
      const retryTarget: MoveWindowTarget =
        result.label !== null ? { kind: "existing", label: result.label } : target;
      const partial = result.sent > 0;
      toast.failure({
        title: partial
          ? `Couldn't move ${stayed.length} of ${tabCount(located.length)} to ${describeMoveTarget(retryTarget)}`
          : `Couldn't move ${tabCount(stayed.length)} to ${describeMoveTarget(retryTarget)}`,
        reason: result.error ?? stayReason(stuck),
        retry: () => void handOff(locate(stayed), retryTarget, options, group),
      });
      // The window keeps tabs and shows the toast: it keeps the focus too.
      return;
    }
    if (result.sent > 0) await finishTabMove(get, target);
  };

  const moveTabsToWindow: TabWindowMoves["moveTabsToWindow"] = async (tabIds, target) => {
    const located = locate(tabIds);
    if (located.length > 0) await handOff(located, target);
  };

  const movePanelToWindow: TabWindowMoves["movePanelToWindow"] = async (panelId, target) => {
    const leaf = findLeaf(curLayout().rootPanel, panelId);
    if (leaf)
      await moveTabsToWindow(
        leaf.tabs.map((t) => t.id),
        target
      );
  };

  const moveTabGroupToWindow: TabWindowMoves["moveTabGroupToWindow"] = async (groupId, target) => {
    const layout = curLayout();
    const group = layout.tabGroups.find((g) => g.id === groupId);
    if (!group) return;
    const root = groupId === layout.activeTabGroupId ? layout.rootPanel : group.rootPanel;
    const located = locate(getAllLeaves(root).flatMap((leaf) => leaf.tabs.map((t) => t.id)));
    if (located.length === 0) return;
    // The destination rebuilds the group with its name, color and layout (#8697).
    const activePanelId =
      groupId === layout.activeTabGroupId ? layout.activePanelId : group.activePanelId;
    const moved = describeMovedGroup(group, root, activePanelId, newGroupMoveKey());
    // The whole group leaves: its emptied chip goes too (not the only group).
    await handOff(located, target, { dropEmptiedGroups: true }, moved);
  };

  const moveAllTabsToWindow: TabWindowMoves["moveAllTabsToWindow"] = async (target) => {
    // Tabs that cannot travel stay here without a failure: the user asked for
    // every tab that can move.
    const located = windowTabs().filter(canMoveTabToWindow);
    if (located.length > 0) await handOff(located, target, { dropEmptiedGroups: true });
  };

  return {
    departTabs,
    moveTabsToWindow,
    movePanelToWindow,
    moveTabGroupToWindow,
    moveAllTabsToWindow,
  };
}
