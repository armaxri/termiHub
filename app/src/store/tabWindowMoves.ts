/**
 * Moving several tabs to another window at once (#8685): a whole tab group, a
 * whole panel, or any set of tabs. It uses the close dialog's batch hand-off
 * (`buildHandoffBatch` / `sendHandoffBatch`, shared with
 * `moveWindowSessionsToWindow`) and the single-tab move's source-side
 * departure and ending (`finishTabMove`, #8682):
 *
 * - every tab the destination took leaves this window;
 * - the tabs it did not take stay, and one failure toast says how many, with a
 *   Retry for just those;
 * - the destination is focused, and a secondary window the move emptied closes.
 */
import type { StateCreator } from "zustand";
import { toast } from "@/components/ui";
import { canMoveTabToWindow } from "@/components/Terminal/tabMenuCapabilities";
import type { PanelNode, TerminalTab } from "@/types/terminal";
import type { HandoffGroup, MoveWindowTarget } from "@/types/window";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { quoteName } from "@/utils/joinWords";
import { findLeaf, getAllLeaves, removeLeaf, simplifyTree, updateLeaf } from "@/utils/panelTree";
import type { AppState } from "./appStore";
import { buildHandoffBatch, sendHandoffBatch } from "./handoffBatch";
import { removeTabFromLeaf } from "./layoutHelpers";
import { describeMovedGroup, newGroupMoveKey } from "./movedGroupHandoff";
import type { LayoutCommit } from "./slices/layoutCommit";
import { describeMoveTarget, finishTabMove } from "./tabMoveFeedback";
import { prunedTabsState, releaseTabFromSharedRegions } from "./tabTeardown";
import { canCarryEditorBuffer, removeTransferSessionsFromWindow } from "./windowHelpers";
import { notifyWorkflowTabDeparted } from "./workflowSessionTriggers";

type StoreSet = Parameters<StateCreator<AppState>>[0];

/** A tab that left this window for another one. */
export interface TabDeparture {
  tabId: string;
  /** The panel it left. */
  panelId: string;
  /** The tab group that panel belongs to. */
  groupId: string;
  /** Its transfer session ids, dropped from this window's transient map (#1951). */
  transferSessionIds: string[];
}

/** A tab of this window, where it is. */
interface LocatedTab {
  tab: TerminalTab;
  panelId: string;
  groupId: string;
}

/** The multi-tab window moves a store slice offers (#8685). */
export interface TabWindowMoves {
  /** Take tabs that went to another window out of this window's trees. */
  departTabs: (departures: readonly TabDeparture[]) => void;
  /** Move the tabs `tabIds`, wherever they are in this window, to `target`. */
  moveTabsToWindow: (tabIds: readonly string[], target: MoveWindowTarget) => Promise<void>;
  /** Move every tab of the panel `panelId` (of the shown group) to `target`. */
  movePanelToWindow: (panelId: string, target: MoveWindowTarget) => Promise<void>;
  /**
   * Move every tab of the group `groupId` to `target`. The emptied group is
   * closed, unless it is the window's only group.
   */
  moveTabGroupToWindow: (groupId: string, target: MoveWindowTarget) => Promise<void>;
}

/** Remove `tabIds` from the panels of `root`; a panel left empty goes when it has siblings. */
function removeTabsFromTree(
  root: PanelNode,
  removals: readonly { tabId: string; panelId: string }[]
): PanelNode {
  let next = root;
  for (const { tabId, panelId } of removals) {
    next = updateLeaf(next, panelId, (leaf) => removeTabFromLeaf(leaf, tabId));
    const leaf = findLeaf(next, panelId);
    if (leaf && leaf.tabs.length === 0 && getAllLeaves(next).length > 1) {
      const removed = removeLeaf(next, panelId);
      next = removed ? simplifyTree(removed) : next;
    }
  }
  return next;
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

/** Bind the multi-tab window moves to a slice's `set` / `get` and layout commit. */
export function createTabWindowMoves(
  set: StoreSet,
  get: () => AppState,
  { curLayout, setAndReseed }: Pick<LayoutCommit, "curLayout" | "setAndReseed">
): TabWindowMoves {
  /** Every tab of this window among `tabIds`, in tree order. */
  const locate = (tabIds: readonly string[]): LocatedTab[] => {
    const wanted = new Set(tabIds);
    const layout = curLayout();
    return layout.tabGroups.flatMap((group) => {
      const root = group.id === layout.activeTabGroupId ? layout.rootPanel : group.rootPanel;
      return getAllLeaves(root).flatMap((leaf) =>
        leaf.tabs
          .filter((tab) => wanted.has(tab.id))
          .map((tab) => ({ tab, panelId: leaf.id, groupId: group.id }))
      );
    });
  };

  const departTabs: TabWindowMoves["departTabs"] = (departures) => {
    if (departures.length === 0) return;
    // The old tab ids now exist in no window (the destination mints fresh
    // ones), so release them from the shared regions as a close would (#4313).
    // Ownership release and close triggers are skipped: the sessions are
    // moving, not closing. Their on-connect records go, though (#4784).
    for (const { tabId } of departures) {
      releaseTabFromSharedRegions(get, tabId);
      notifyWorkflowTabDeparted({ get, set }, tabId);
    }
    // Non-intent structural writer (#2283 slice E2 / #2562): compute the trees
    // and reseed the region. The Terminal unmount sees the moving flag and
    // keeps the backend session for the destination.
    setAndReseed((state) => {
      const pruned = prunedTabsState(
        state,
        departures.map((d) => d.tabId)
      );
      const leftPanels = new Set(departures.map((d) => d.panelId));
      let rootPanel = state.rootPanel;
      let activePanelId = state.activePanelId;
      const tabGroups = state.tabGroups.map((group) => {
        const removals = departures.filter((d) => d.groupId === group.id);
        if (removals.length === 0) return group;
        const isShown = group.id === state.activeTabGroupId;
        const root = removeTabsFromTree(isShown ? state.rootPanel : group.rootPanel, removals);
        const groupActive = isShown ? state.activePanelId : group.activePanelId;
        const nextActive =
          groupActive !== null && leftPanels.has(groupActive)
            ? (getAllLeaves(root)[0]?.id ?? null)
            : groupActive;
        if (isShown) {
          rootPanel = root;
          activePanelId = nextActive;
        }
        return { ...group, rootPanel: root, activePanelId: nextActive };
      });
      // Drop the moved tabs' transient `transfers` rows (#1951); the shared
      // Transfer Queue region is unaffected — every window already sees it.
      const transferMoved = removeTransferSessionsFromWindow(
        state,
        departures.flatMap((d) => d.transferSessionIds)
      );
      return { ...pruned, rootPanel, tabGroups, activePanelId, ...transferMoved };
    });
  };

  /**
   * Hand `located` to `target`. `beforeFinish` runs once some tab moved, just
   * before the shared ending focuses the destination. A whole-group move
   * passes its `group`; its Retry keeps it, so the rest joins that group.
   */
  const handOff = async (
    located: readonly LocatedTab[],
    target: MoveWindowTarget,
    beforeFinish?: () => void,
    group?: HandoffGroup
  ): Promise<void> => {
    const dirty = get().editorDirtyTabs;
    const stuck = located
      .map((l) => l.tab)
      .filter((tab) => dirty[tab.id] === true && !canCarryEditorBuffer(tab));
    const movable = located.filter(
      ({ tab }) => canMoveTabToWindow(tab) && !stuck.some((s) => s.id === tab.id)
    );
    // Session tabs first, so a remote editor's backing session (and a
    // transfer view's terminal, #4751) is in the destination before it.
    const ordered = [
      ...movable.filter((l) => l.tab.sessionId),
      ...movable.filter((l) => !l.tab.sessionId),
    ];
    const batch = buildHandoffBatch(
      ordered.map((l) => l.tab),
      get().tabTerminalOptions,
      group
    );
    const sessionIds = ordered.flatMap((l) => (l.tab.sessionId ? [l.tab.sessionId] : []));
    // Moving sessions survive their source view unmounting (#1900 seam).
    set((state) => ({
      movingSessionIds: Array.from(new Set([...state.movingSessionIds, ...sessionIds])),
    }));
    const result = await sendHandoffBatch(
      batch.map((e) => e.record),
      target
    );
    const unsent = ordered.slice(result.sent);
    for (const { tab } of unsent) {
      if (tab.sessionId) get().clearMovingSession(tab.sessionId);
    }
    if (result.error !== undefined) {
      frontendLog("multi_window", `move tabs to window failed: ${errorMessage(result.error)}`);
    }
    departTabs(
      ordered.slice(0, result.sent).map((l, i) => ({
        tabId: l.tab.id,
        panelId: l.panelId,
        groupId: l.groupId,
        transferSessionIds: batch[i].transferSessionIds,
      }))
    );

    const sentIds = new Set(ordered.slice(0, result.sent).map((l) => l.tab.id));
    const stayed = located.filter((l) => !sentIds.has(l.tab.id)).map((l) => l.tab.id);
    if (stayed.length > 0) {
      // A new window that opened is where the rest goes on a retry.
      const retryTarget: MoveWindowTarget =
        result.label !== null ? { kind: "existing", label: result.label } : target;
      const partial = result.sent > 0;
      toast.failure({
        title: partial
          ? `Couldn't move ${stayed.length} of ${tabCount(located.length)} to ${describeMoveTarget(target)}`
          : `Couldn't move ${tabCount(stayed.length)} to ${describeMoveTarget(target)}`,
        reason: result.error ?? stayReason(stuck),
        retry: () => void retryTabs(stayed, retryTarget, group),
      });
    }
    if (result.sent === 0) return;
    beforeFinish?.();
    await finishTabMove(get, target);
  };

  /** Move the tabs `tabIds` again, into the moved `group` when they belong to one. */
  const retryTabs = async (
    tabIds: readonly string[],
    target: MoveWindowTarget,
    group?: HandoffGroup
  ): Promise<void> => {
    const located = locate(tabIds);
    if (located.length > 0) await handOff(located, target, undefined, group);
  };

  const moveTabsToWindow: TabWindowMoves["moveTabsToWindow"] = (tabIds, target) =>
    retryTabs(tabIds, target);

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
    await handOff(
      located,
      target,
      () => {
        // The whole group left: its now-empty chip goes too (not the only group).
        const now = curLayout();
        const left = now.tabGroups.find((g) => g.id === groupId);
        if (!left || now.tabGroups.length <= 1) return;
        const leftRoot = groupId === now.activeTabGroupId ? now.rootPanel : left.rootPanel;
        if (getAllLeaves(leftRoot).every((leaf) => leaf.tabs.length === 0)) {
          get().closeTabGroup(groupId);
        }
      },
      moved
    );
  };

  return { departTabs, moveTabsToWindow, movePanelToWindow, moveTabGroupToWindow };
}
