import { StateCreator } from "zustand";
import { recordClosedTab, reopenPayloadForTab } from "@/utils/closedTabStack";

import type { AppState } from "../appStore";
import { beginRestoreGuard, collectRestoreCohort } from "../restoreHelpers";
import {
  bestEffortOwnership,
  buildTransferAwareHandoff,
  noteHandoffTabId,
  removeTransferSessionsFromWindow,
  resolveHandoffTransferView,
  UNPAIRED_TRANSFER_VIEW_TITLE,
} from "../windowHelpers";
import {
  currentLayoutSnapshot,
  generateGroupId,
  postLayoutSnapshot,
  removeTabFromLeaf,
  setTabContentEntry,
  tabContentFromGroups,
} from "../layoutHelpers";
import { TerminalTab, TabGroup } from "@/types/terminal";
import type { DropEdge } from "@/types/terminal";
import { toast } from "@/components/ui";
import { moveTabAcrossGroups } from "../crossGroupMove";
import {
  openWindow,
  releaseSession,
  sendHandoffToWindow,
  takePendingWindowRestore,
} from "@/services/api";
import type {
  HandoffTab,
  MoveWindowTarget,
  TabHandoffRecord,
  WindowRestorePayload,
} from "@/types/window";
import { buildTabGroupsFromWorkspace } from "@/utils/workspaceLayout";
import { emptyRestoreOutcome } from "@/utils/workspaceTabKinds";
import { announceSkippedRestoreTabs, shownGroupIndex } from "../restoredLayout";
import { newId } from "@/services/transport/ids";
import { frontendLog } from "@/utils/frontendLog";
import {
  canSplitLeaf,
  createLeafPanel,
  edgeToSplit,
  findLeaf,
  getAllLeaves,
  updateLeaf,
  removeLeaf,
  simplifyTree,
} from "@/utils/panelTree";
import { mirrorLayoutIntent, mirrorLayoutMove } from "@/store/layoutBridge";
import { currentAgentsView } from "@/store/agentsBridge";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { createLayoutCommit } from "./layoutCommit";
import { prunedTabState, prunedTabsState, releaseTabFromSharedRegions } from "../tabTeardown";
import { notifyWorkflowTabClosing, notifyWorkflowTabDeparted } from "../workflowSessionTriggers";
import { errorMessage } from "@/utils/errorMessage";
import { clampToPinGroup, isPinned } from "@/utils/pinnedTabs";
import { quoteName } from "@/utils/joinWords";
import { finishTabMove, describeMoveTarget } from "../tabMoveFeedback";
import { moveAllTabsToWindow } from "../moveAllTabsToWindow";
import {
  deliverCarriedFormDraft,
  stashCarriedBuffer,
  stashCarriedFormDraft,
} from "@/utils/editorBufferRegistry";

/**
 * Tab-groups slice (appStore god-module split via #2881): the
 * workspace-level named panel trees — add / close / rename / color / activate /
 * reorder a group, move a tab into another group — and the three writers that
 * rebuild the tab trees across windows: `moveTabToWindow`, `hydrateHandoffTab`
 * and `receivePendingWindowRestore`.
 *
 * Extracted verbatim from the monolithic root store as a behavior-preserving
 * Zustand slice. Cross-domain calls go through `get()`, so call order is
 * unchanged. The layout commit helpers (`setLayoutLocal`, `setAndReseed`, …) come
 * from {@link createLayoutCommit}, bound to this store's `set` / `get`.
 */
export interface TabGroupsSlice {
  // Tab Groups (workspace-level named panel trees).
  // NOTE (#2562): the layout structure (`tabGroups` / `activeTabGroupId` /
  // `rootPanel` / `activePanelId`) is no longer stored — it is composed on demand
  // from the raw region `layoutView` + `layoutSplitMarks` (see `getComposedLayout`
  // / `useComposedLayout`). Reads go through `layoutSelectors` (components) or
  // `getComposedLayout(state)` (reducers); the region is the sole authority.
  /** Create a new tab group and switch to it. Returns the new group ID. */
  addTabGroup: (name?: string) => string;

  closeTabGroup: (groupId: string) => void;

  renameTabGroup: (groupId: string, name: string) => void;

  setTabGroupColor: (groupId: string, color: string | null) => void;

  setActiveTabGroup: (groupId: string) => void;

  reorderTabGroups: (fromIndex: number, toIndex: number) => void;

  /** Move a tab from the active group into a different tab group. */
  moveTabToGroup: (tabId: string, fromPanelId: string, targetGroupId: string) => void;

  /**
   * Move a tab out of the group a drag started in, after a dwell on a chip
   * switched the view (#6201): into a panel of the visible group (stacked on
   * `center`, split off on an edge), or into another group's first panel.
   * A no-op when the source is the visible group.
   */
  moveTabToGroupPanel: (
    tabId: string,
    fromGroupId: string,
    fromPanelId: string,
    toGroupId: string,
    toPanelId: string | null,
    edge: DropEdge
  ) => void;

  /** Create a new tab group and move a tab from the active group into it atomically. */
  addTabGroupWithTab: (tabId: string, fromPanelId: string) => void;

  // Multi-window ownership (#1900 / #1964 / #3368), hand-off draining,
  // layout reporting (#1925) and the close-with-live-tabs decision (#1903) are
  // provided by WindowManagementSlice (extracted under #2077 via
  // #2881). The tab-tree writers below live in this slice: they reseed the layout
  // region.
  /**
   * Re-parent a session-bearing tab into another window (a brand-new window or
   * an existing one). The backend session keeps running; the source view is
   * disposed and the destination re-attaches with scrollback replay. This is the
   * store seam the "Move to window" UI (#1901) builds on.
   */
  moveTabToWindow: (tabId: string, fromPanelId: string, target: MoveWindowTarget) => Promise<void>;

  /**
   * Hydrate a handed-off tab into this window's active group (destination side).
   * The tab re-attaches to its live backend session and replays scrollback.
   */
  hydrateHandoffTab: (record: TabHandoffRecord) => void;

  /**
   * Merge this window into another one (#8698): hand every tab that can move to
   * `target`, focus it, and close this window when it is a secondary one left
   * without tabs. A part-way failure keeps the rest here with one Retry toast.
   */
  moveAllTabsToWindow: (target: MoveWindowTarget) => Promise<void>;

  /**
   * Drain and hydrate the tab groups a restore-spawned secondary window was
   * seeded with (#1925). A no-op for a window not spawned by a multi-window
   * restore. Rebuilds this window's layout from the saved groups just as the
   * main window rebuilds its own in {@link restoreLastSession}.
   */
  receivePendingWindowRestore: () => Promise<void>;
}

export const createTabGroupsSlice: StateCreator<AppState, [], [], TabGroupsSlice> = (set, get) => {
  const { setLayoutLocal, layoutCoupledRollback, curLayout, setAndReseed } = createLayoutCommit(
    set,
    get
  );
  return {
    addTabGroup: (name) => {
      const newGroupId = generateGroupId();
      const newPanel = createLeafPanel();
      const prev = get();
      const pre = currentLayoutSnapshot(prev);
      let assignedName = name ?? "";
      const next = setLayoutLocal((state) => {
        const groupCount = state.tabGroups.length + 1;
        assignedName = name ?? `Group ${groupCount}`;
        const newGroup: TabGroup = {
          id: newGroupId,
          name: assignedName,
          rootPanel: newPanel,
          activePanelId: newPanel.id,
        };
        // Save current live state into the active group before switching
        const savedGroups = state.tabGroups.map((g) =>
          g.id === state.activeTabGroupId
            ? { ...g, rootPanel: state.rootPanel, activePanelId: state.activePanelId }
            : g
        );
        return {
          tabGroups: [...savedGroups, newGroup],
          activeTabGroupId: newGroupId,
          rootPanel: newPanel,
          activePanelId: newPanel.id,
        };
      });
      // Dispatch the new group to the region via `layout.addGroup`; the mirror
      // composes the result back (#2283 slice E2). The backend assigns its own
      // group id; the overlay carries appStore's until the next reseed.
      mirrorLayoutIntent(
        "layout.addGroup",
        { name: assignedName },
        pre,
        postLayoutSnapshot(prev, next),
        layoutCoupledRollback(prev, next)
      );
      return newGroupId;
    },

    closeTabGroup: (groupId) => {
      const layout = curLayout();
      if (layout.tabGroups.length <= 1) return; // sole group: no-op (backend rejects too)
      const group = layout.tabGroups.find((g) => g.id === groupId);
      if (!group) return;
      // The active group's live tree is `rootPanel`; inactive groups keep theirs.
      const groupRoot = groupId === layout.activeTabGroupId ? layout.rootPanel : group.rootPanel;
      const closingTabs = getAllLeaves(groupRoot).flatMap((l) => l.tabs);
      const closingTabIds = closingTabs.map((t) => t.id);

      // Every tab in the group is closed by the user, so run `closeTab`'s
      // teardown for each (#4453; the unsaved-editor / live-session prompt ran
      // before this, in the caller's guard). The backend session itself is
      // closed once, by each tab's Terminal view unmounting — not here.
      const releasedSessions = new Set<string>();
      const closingTabIdSet = new Set(closingTabIds);
      for (const tab of closingTabs) {
        // Reopen closed tab can bring it back (#6161).
        recordClosedTab(reopenPayloadForTab(tab));
        // Lifecycle record + broadcast membership (#4313).
        releaseTabFromSharedRegions(get, tab.id);
        // On-disconnect workflow triggers (#3791) — checked before the tab
        // leaves the layout.
        notifyWorkflowTabClosing({ get, set }, tab.id, closingTabIdSet);
        // Relinquish backend `session → window` ownership (#1939), once per
        // session, skipping a session mid-move (the destination owns it).
        const sid = tab.sessionId;
        if (sid && !releasedSessions.has(sid) && !get().isSessionMoving(sid)) {
          releasedSessions.add(sid);
          bestEffortOwnership(() => releaseSession(sid));
        }
      }

      const prev = get();
      const pre = currentLayoutSnapshot(prev);
      const next = setLayoutLocal((state) => {
        // Every per-tab map, persistent attachedTabIds, and the session-keyed
        // maps of sessions no surviving tab shows (#4313 / #4453).
        const pruned = prunedTabsState(state, closingTabIds);
        const zoomedTabId =
          state.zoomedTabId !== null && closingTabIds.includes(state.zoomedTabId)
            ? null
            : state.zoomedTabId;
        const newGroups = state.tabGroups.filter((g) => g.id !== groupId);

        if (groupId !== state.activeTabGroupId) {
          // Closing an inactive group — straightforward removal
          return { tabGroups: newGroups, zoomedTabId, ...pruned };
        }

        // Closing the active group — pick adjacent group
        const currentIdx = state.tabGroups.findIndex((g) => g.id === groupId);
        const newActiveIdx = Math.max(0, currentIdx - 1);
        const newActiveGroup = newGroups[newActiveIdx];
        return {
          tabGroups: newGroups,
          activeTabGroupId: newActiveGroup.id,
          rootPanel: newActiveGroup.rootPanel,
          activePanelId: newActiveGroup.activePanelId,
          zoomedTabId,
          ...pruned,
        };
      });
      // Dispatch the close to the region; the mirror composes it back (E2).
      mirrorLayoutIntent(
        "layout.closeGroup",
        { groupId },
        pre,
        postLayoutSnapshot(prev, next),
        layoutCoupledRollback(prev, next)
      );
    },

    renameTabGroup: (groupId, name) => {
      const prev = get();
      const pre = currentLayoutSnapshot(prev);
      const next = setLayoutLocal((state) => ({
        tabGroups: state.tabGroups.map((g) => (g.id === groupId ? { ...g, name } : g)),
      }));
      mirrorLayoutIntent(
        "layout.renameGroup",
        { groupId, name },
        pre,
        postLayoutSnapshot(prev, next),
        layoutCoupledRollback(prev, next)
      );
    },

    setTabGroupColor: (groupId, color) => {
      const prev = get();
      const pre = currentLayoutSnapshot(prev);
      const next = setLayoutLocal((state) => ({
        tabGroups: state.tabGroups.map((g) =>
          g.id === groupId ? { ...g, color: color ?? undefined } : g
        ),
      }));
      // Omit `color` when clearing so the backend's `optional_str` resolves to
      // `None` and drops the accent (matching the local `color ?? undefined`).
      mirrorLayoutIntent(
        "layout.setGroupColor",
        color != null ? { groupId, color } : { groupId },
        pre,
        postLayoutSnapshot(prev, next),
        layoutCoupledRollback(prev, next)
      );
    },

    setActiveTabGroup: (groupId) => {
      if (groupId === curLayout().activeTabGroupId) return; // no-op
      if (!curLayout().tabGroups.some((g) => g.id === groupId)) return; // unknown group
      const prev = get();
      const pre = currentLayoutSnapshot(prev);
      const next = setLayoutLocal((state) => {
        const targetGroup = state.tabGroups.find((g) => g.id === groupId);
        if (!targetGroup) return state;
        // Save current live state into the currently active group
        const savedGroups = state.tabGroups.map((g) =>
          g.id === state.activeTabGroupId
            ? { ...g, rootPanel: state.rootPanel, activePanelId: state.activePanelId }
            : g
        );
        // Follow zoom to the new group's active tab so the overlay never goes stale
        let newZoomedTabId = state.zoomedTabId;
        if (state.zoomedTabId !== null) {
          const newActivePanel = targetGroup.activePanelId
            ? findLeaf(targetGroup.rootPanel, targetGroup.activePanelId)
            : null;
          newZoomedTabId = newActivePanel?.activeTabId ?? null;
        }
        return {
          tabGroups: savedGroups,
          activeTabGroupId: groupId,
          rootPanel: targetGroup.rootPanel,
          activePanelId: targetGroup.activePanelId,
          zoomedTabId: newZoomedTabId,
        };
      });
      // Dispatch the group switch to the region; the mirror composes it back (E2).
      mirrorLayoutIntent(
        "layout.setActiveGroup",
        { groupId },
        pre,
        postLayoutSnapshot(prev, next),
        layoutCoupledRollback(prev, next)
      );
    },

    reorderTabGroups: (fromIndex, toIndex) => {
      const prev = get();
      const pre = currentLayoutSnapshot(prev);
      const next = setLayoutLocal((state) => {
        const groups = [...state.tabGroups];
        const [moved] = groups.splice(fromIndex, 1);
        groups.splice(toIndex, 0, moved);
        return { tabGroups: groups };
      });
      mirrorLayoutIntent(
        "layout.reorderGroups",
        { fromIndex, toIndex },
        pre,
        postLayoutSnapshot(prev, next),
        layoutCoupledRollback(prev, next)
      );
    },

    moveTabToGroupPanel: (tabId, fromGroupId, fromPanelId, toGroupId, toPanelId, edge) => {
      const prev = get();
      const pre = currentLayoutSnapshot(prev);
      const layout = curLayout();
      // The same soft guard as an in-group edge drop.
      if (
        toGroupId === layout.activeTabGroupId &&
        toPanelId !== null &&
        edgeToSplit(edge) &&
        !canSplitLeaf(layout.rootPanel, toPanelId)
      ) {
        toast.error("Pane too small to split further");
        return;
      }
      let moved = false;
      const next = setLayoutLocal((state) => {
        const result = moveTabAcrossGroups(state, {
          tabId,
          fromGroupId,
          fromPanelId,
          toGroupId,
          toPanelId,
          edge,
        });
        if (!result) return state;
        moved = true;
        return result;
      });
      if (!moved) return;
      // One settled-tree replace, as for moveTabToGroup (#2712).
      mirrorLayoutMove(pre, postLayoutSnapshot(prev, next));
      get().refreshBroadcastMembership();
    },

    moveTabToGroup: (tabId, fromPanelId, targetGroupId) => {
      const prev = get();
      const pre = currentLayoutSnapshot(prev);
      const next = setLayoutLocal((state) => {
        if (targetGroupId === state.activeTabGroupId) return state;

        // Find the tab in the active group's live rootPanel
        const sourceLeaf = getAllLeaves(state.rootPanel).find((l) => l.id === fromPanelId);
        if (!sourceLeaf) return state;
        const tab = sourceLeaf.tabs.find((t) => t.id === tabId);
        if (!tab) return state;

        // Remove tab from active group's live rootPanel
        let newRootPanel = updateLeaf(state.rootPanel, fromPanelId, (leaf) =>
          removeTabFromLeaf(leaf, tabId)
        );

        // Clean up empty source panel (if not the sole leaf)
        const updatedSource = findLeaf(newRootPanel, fromPanelId);
        const allLeaves = getAllLeaves(newRootPanel);
        if (updatedSource && updatedSource.tabs.length === 0 && allLeaves.length > 1) {
          const removed = removeLeaf(newRootPanel, fromPanelId);
          newRootPanel = removed ? simplifyTree(removed) : newRootPanel;
        }

        // Find target group and add tab to its first leaf
        const targetGroupIndex = state.tabGroups.findIndex((g) => g.id === targetGroupId);
        if (targetGroupIndex === -1) return state;
        const targetGroup = state.tabGroups[targetGroupIndex];
        const targetLeaves = getAllLeaves(targetGroup.rootPanel);
        const targetLeaf = targetLeaves[0];
        if (!targetLeaf) return state;

        const movedTab: TerminalTab = { ...tab, panelId: targetLeaf.id, isActive: true };
        const newTargetRootPanel = updateLeaf(targetGroup.rootPanel, targetLeaf.id, (leaf) => ({
          ...leaf,
          tabs: [...leaf.tabs.map((t) => ({ ...t, isActive: false })), movedTab],
          activeTabId: movedTab.id,
        }));

        const newTabGroups = state.tabGroups.map((g, i) =>
          i === targetGroupIndex ? { ...g, rootPanel: newTargetRootPanel } : g
        );

        // Update active panel if the source panel was removed
        const newActivePanelId =
          state.activePanelId === fromPanelId
            ? (getAllLeaves(newRootPanel)[0]?.id ?? null)
            : state.activePanelId;

        return {
          rootPanel: newRootPanel,
          tabGroups: newTabGroups,
          activePanelId: newActivePanelId,
        };
      });
      // Commit the cross-group move to the region as a single settled-tree
      // replace (#2712): the emptied source panel is pruned, so pre/post differ
      // in panel geometry; the seed+granular path would emit the pre-prune tree
      // as an intermediate frame (a transient narrow width that corrupts terminal
      // scrollback on macOS/WKWebView). See mirrorLayoutMove.
      mirrorLayoutMove(pre, postLayoutSnapshot(prev, next));
      // Moving a tab across groups changes broadcast membership when the source
      // or a target crosses the group boundary (#1980) — re-resolve so an
      // "all"/"panel" scope drops/adds it in the source's own group.
      get().refreshBroadcastMembership();
    },

    addTabGroupWithTab: (tabId, fromPanelId) => {
      const prev = get();
      const pre = currentLayoutSnapshot(prev);
      const next = setLayoutLocal((state) => {
        // Find the tab in the active group's live rootPanel
        const sourceLeaf = getAllLeaves(state.rootPanel).find((l) => l.id === fromPanelId);
        if (!sourceLeaf) return state;
        const tab = sourceLeaf.tabs.find((t) => t.id === tabId);
        if (!tab) return state;

        // Remove tab from active group's live rootPanel
        let newSourceRootPanel = updateLeaf(state.rootPanel, fromPanelId, (leaf) =>
          removeTabFromLeaf(leaf, tabId)
        );

        // Clean up empty source panel (if not the sole leaf)
        const updatedSource = findLeaf(newSourceRootPanel, fromPanelId);
        const allSourceLeaves = getAllLeaves(newSourceRootPanel);
        if (updatedSource && updatedSource.tabs.length === 0 && allSourceLeaves.length > 1) {
          const removed = removeLeaf(newSourceRootPanel, fromPanelId);
          newSourceRootPanel = removed ? simplifyTree(removed) : newSourceRootPanel;
        }

        // Update active panel if the source panel was removed
        const newActivePanelId =
          state.activePanelId === fromPanelId
            ? (getAllLeaves(newSourceRootPanel)[0]?.id ?? null)
            : state.activePanelId;

        // Save the updated source group state
        const savedGroups = state.tabGroups.map((g) =>
          g.id === state.activeTabGroupId
            ? { ...g, rootPanel: newSourceRootPanel, activePanelId: newActivePanelId }
            : g
        );

        // Create the new group with the moved tab
        const newGroupId = generateGroupId();
        const newPanel = createLeafPanel();
        const movedTab: TerminalTab = { ...tab, panelId: newPanel.id, isActive: true };
        const newGroupRootPanel = updateLeaf(newPanel, newPanel.id, (leaf) => ({
          ...leaf,
          tabs: [movedTab],
          activeTabId: movedTab.id,
        }));
        const groupCount = state.tabGroups.length + 1;
        const newGroup: TabGroup = {
          id: newGroupId,
          name: `Group ${groupCount}`,
          rootPanel: newGroupRootPanel,
          activePanelId: newPanel.id,
        };

        return {
          tabGroups: [...savedGroups, newGroup],
          activeTabGroupId: newGroupId,
          rootPanel: newGroupRootPanel,
          activePanelId: newPanel.id,
        };
      });
      // Commit the "tab to new group" move as a single settled-tree replace
      // (#2712): lifting the tab out of its source panel prunes that panel, so the
      // active group's geometry changes. The seed+granular path would emit the
      // pre-prune tree as an intermediate frame — the transient narrow width that
      // destroys terminal scrollback on macOS/WKWebView. A whole-layout replace
      // carries appStore's group id (the backend keeps it under replaceGroups,
      // rather than minting its own as the granular addGroupWithTab did), so the
      // overlay and authoritative views stay structurally identical.
      mirrorLayoutMove(pre, postLayoutSnapshot(prev, next));
    },

    moveTabToWindow: async (tabId, fromPanelId, target) => {
      // Locate the tab in the active group's live rootPanel.
      const sourceLeaf = getAllLeaves(curLayout().rootPanel).find((l) => l.id === fromPanelId);
      const tab = sourceLeaf?.tabs.find((t) => t.id === tabId);
      if (!tab) return;

      // Release this tab's transfer session ids from the source window's
      // transient `transfers` map so its rows follow ownership (#1951). The
      // Transfer Queue itself is region-authoritative and shared (#2229), so it
      // needs no carrying — the destination already sees the same rows.
      const { record, transferSessionIds } = buildTransferAwareHandoff(
        tab,
        get().tabTerminalOptions[tab.id]
      );
      const sessionId = tab.sessionId;

      // Mark the live session as moving so the source window's Terminal does NOT
      // close the backend session when its view unmounts — the destination
      // window adopts the still-running session.
      if (sessionId) {
        set((state) => ({
          movingSessionIds: state.movingSessionIds.includes(sessionId)
            ? state.movingSessionIds
            : [...state.movingSessionIds, sessionId],
        }));
      }

      // Hand the tab off to the destination window (create it, or queue + nudge).
      try {
        if (target.kind === "new") {
          // A torn-off tab opens its window under the release point (#7059).
          await openWindow(record, undefined, target.at);
        } else {
          await sendHandoffToWindow(target.label, record);
        }
      } catch (err) {
        // Hand-off failed: clear the moving flag so a later close still tears the
        // session down rather than leaking it. The tab stays here, and the
        // shared failure toast says why, with a Retry (#8682).
        if (sessionId) get().clearMovingSession(sessionId);
        frontendLog("multi_window", `move tab to window failed: ${errorMessage(err)}`);
        toast.failure({
          title: `Couldn't move ${quoteName(tab.title)} to ${describeMoveTarget(target)}`,
          reason: err,
          retry: () => void get().moveTabToWindow(tabId, fromPanelId, target),
        });
        return;
      }

      // The old tab id now exists in no window (the destination mints a fresh
      // one), so release it from the shared regions — lifecycle record and
      // broadcast membership — exactly as a close would (#4313).
      // Ownership release and close workflow triggers are deliberately skipped:
      // the session is moving, not closing. Its on-connect records are dropped,
      // though — the old tab id no longer exists here (#4784).
      releaseTabFromSharedRegions(get, tabId);
      notifyWorkflowTabDeparted({ get, set }, tabId);

      // Remove the tab from the source window's tree. The Terminal unmount sees
      // the moving flag and skips closeTerminal, keeping the backend session
      // alive for the destination to re-attach and replay. Non-intent structural
      // writer (#2283 slice E2 / #2562): compute the tree and reseed the region.
      setAndReseed((state) => {
        // Drop every per-tab map entry, persistent attachment and (when no other
        // tab here shows the session) session-keyed entry of the departing tab.
        const pruned = prunedTabState(state, tabId);
        let newRootPanel = updateLeaf(state.rootPanel, fromPanelId, (leaf) =>
          removeTabFromLeaf(leaf, tabId)
        );
        const updatedSource = findLeaf(newRootPanel, fromPanelId);
        const allLeaves = getAllLeaves(newRootPanel);
        if (updatedSource && updatedSource.tabs.length === 0 && allLeaves.length > 1) {
          const removed = removeLeaf(newRootPanel, fromPanelId);
          newRootPanel = removed ? simplifyTree(removed) : newRootPanel;
        }
        const newActivePanelId =
          state.activePanelId === fromPanelId
            ? (getAllLeaves(newRootPanel)[0]?.id ?? null)
            : state.activePanelId;
        const tabGroups = state.tabGroups.map((g) =>
          g.id === state.activeTabGroupId
            ? { ...g, rootPanel: newRootPanel, activePanelId: newActivePanelId }
            : g
        );
        // Drop the moved tab's transient `transfers` rows and mark its sessions
        // released so ongoing broadcast `transfer-progress` events do not
        // re-adopt them into this window's transient map (#1951). The shared
        // Transfer Queue region is unaffected — every window already sees it.
        const transferMoved = removeTransferSessionsFromWindow(state, transferSessionIds);
        return {
          ...pruned,
          rootPanel: newRootPanel,
          tabGroups,
          activePanelId: newActivePanelId,
          ...transferMoved,
        };
      });
      await finishTabMove(get, target);
    },

    moveAllTabsToWindow: (target) => moveAllTabsToWindow({ get, set, setAndReseed }, target),

    hydrateHandoffTab: (record) => {
      const h = record.tab;
      // The existing tab a moved dirty Settings panel merges into (#4760).
      let mergedInto: string | null = null;
      setAndReseed((state) => {
        const leaves = getAllLeaves(state.rootPanel);
        const targetLeaf = leaves[0];
        if (!targetLeaf) return state;
        // A moved tab this window already shows (Settings, the log viewer, a
        // plugin's details, a saved local file) activates the existing tab
        // instead of opening a duplicate (#4501).
        for (const leaf of leaves) {
          const existing = leaf.tabs.find((t) => isSameReopenedTab(t, h));
          if (!existing) continue;
          noteHandoffTabId(h, existing.id);
          if (h.formDraft) mergedInto = existing.id;
          const rootPanel = updateLeaf(state.rootPanel, leaf.id, (l) => ({
            ...l,
            tabs: l.tabs.map((t) => ({ ...t, isActive: t.id === existing.id })),
            activeTabId: existing.id,
          }));
          const tabGroups = state.tabGroups.map((g) =>
            g.id === state.activeTabGroupId ? { ...g, rootPanel } : g
          );
          return {
            rootPanel,
            tabGroups,
            activePanelId: leaf.id,
            // The merged-in unsaved values make the existing tab dirty (#4760).
            ...(mergedInto
              ? { editorDirtyTabs: { ...state.editorDirtyTabs, [existing.id]: true } }
              : {}),
          };
        }
        const newTabId = newId("tab");
        // Map the source id to the new one for this move batch, so a transfer
        // view hydrated after its terminal pairs with the moved copy (#4751).
        noteHandoffTabId(h, newTabId);
        const transferViewMeta = resolveHandoffTransferView(h);
        // A view that lost its terminal no longer names it in its title.
        const lostPairing = !!h.transferViewMeta?.remoteTabId && !transferViewMeta?.remoteTabId;
        // Hand a moved editor's unsaved text to the editor that mounts for the
        // new tab (#4412). It is consumed once, never stored in the tab itself,
        // so it is not persisted and cannot reappear on a later remount.
        if (h.editorBuffer !== undefined) stashCarriedBuffer(newTabId, h.editorBuffer);
        // Likewise a moved form editor's unsaved values (#4500, #4758): the
        // connection, tunnel or workspace editor or the Settings panel mounted
        // for the new tab takes them once.
        if (h.formDraft) stashCarriedFormDraft(newTabId, h.formDraft);

        const newTab: TerminalTab = {
          id: newTabId,
          sessionId: h.sessionId,
          title: lostPairing ? UNPAIRED_TRANSFER_VIEW_TITLE : h.title,
          connectionType: h.connectionType,
          contentType: h.contentType,
          config: h.config,
          panelId: targetLeaf.id,
          isActive: true,
          ...(h.initialCommand ? { initialCommand: h.initialCommand } : {}),
          ...(h.pendingImportedCommand ? { pendingImportedCommand: h.pendingImportedCommand } : {}),
          ...(h.pendingImportedConnection ? { pendingImportedConnection: true } : {}),
          ...(h.pendingConnectionChanged ? { pendingConnectionChanged: true } : {}),
          ...(h.persistentConnectionId ? { persistentConnectionId: h.persistentConnectionId } : {}),
          ...(h.connectionId ? { connectionId: h.connectionId } : {}),
          ...(h.spawned ? { spawned: true } : {}),
          ...(h.pinned ? { pinned: true } : {}),
          // A moved file editor keeps its metadata and any unsaved buffer (#4412).
          ...(h.editorMeta ? { editorMeta: h.editorMeta } : {}),
          // Every other moved tab keeps the metadata it reopens from (#4501).
          ...(h.connectionEditorMeta ? { connectionEditorMeta: h.connectionEditorMeta } : {}),
          ...(h.tunnelEditorMeta ? { tunnelEditorMeta: h.tunnelEditorMeta } : {}),
          ...(h.serverEditorMeta ? { serverEditorMeta: h.serverEditorMeta } : {}),
          ...(h.workspaceEditorMeta ? { workspaceEditorMeta: h.workspaceEditorMeta } : {}),
          ...(h.networkDiagnosticMeta ? { networkDiagnosticMeta: h.networkDiagnosticMeta } : {}),
          ...(h.pluginDetailMeta ? { pluginDetailMeta: h.pluginDetailMeta } : {}),
          ...(h.agentErrorMeta ? { agentErrorMeta: h.agentErrorMeta } : {}),
          ...(h.workspaceAgentRef ? { workspaceAgentRef: h.workspaceAgentRef } : {}),
          // A moved transfer view, re-paired with its moved terminal (#4751).
          ...(transferViewMeta ? { transferViewMeta } : {}),
          // Repaint history from the backend ring buffer once the fresh xterm
          // (re)attaches to the live session.
          ...(h.sessionId ? { pendingScrollbackReplay: true } : {}),
        };

        const newRootPanel = updateLeaf(state.rootPanel, targetLeaf.id, (leaf) => {
          const tabs = leaf.tabs.map((t) => ({ ...t, isActive: false }));
          // A pinned tab lands after the strip's pinned tabs (#7060), others last.
          tabs.splice(clampToPinGroup(tabs, isPinned(newTab), tabs.length), 0, newTab);
          return { ...leaf, tabs, activeTabId: newTab.id };
        });
        const tabGroups = state.tabGroups.map((g) =>
          g.id === state.activeTabGroupId ? { ...g, rootPanel: newRootPanel } : g
        );

        // Un-release the moved tab's session so this window resumes folding its
        // live `transfer-progress` events into the transient `transfers` map
        // (#1951 / #1964). The Transfer Queue itself is region-authoritative and
        // shared (#2229), so nothing is seeded into a per-window queue on hydrate.
        const releasedTransferSessions = h.sessionId
          ? state.releasedTransferSessions.filter((id) => id !== h.sessionId)
          : state.releasedTransferSessions;

        return {
          rootPanel: newRootPanel,
          tabGroups,
          activePanelId: targetLeaf.id,
          releasedTransferSessions,
          // Track the hydrated tab's content in the by-id map (part of #2283).
          tabContent: setTabContentEntry(state.tabContent, newTab),
          // The moved tab keeps its terminal options (#7132).
          ...(h.terminalOptions
            ? {
                tabTerminalOptions: { ...state.tabTerminalOptions, [newTab.id]: h.terminalOptions },
              }
            : {}),
          // A moved editor with unsaved changes is dirty here from the first
          // frame, before its buffer has loaded, so closing this window right
          // away still prompts instead of discarding it (#4412).
          ...(h.editorDirty
            ? { editorDirtyTabs: { ...state.editorDirtyTabs, [newTab.id]: true } }
            : {}),
        };
      });
      // Outside the store update: the mounted Settings panel applies the moved
      // values as an edit of its own, which writes the store again (#4760).
      if (mergedInto && h.formDraft) deliverCarriedFormDraft(mergedInto, h.formDraft);
    },

    receivePendingWindowRestore: async () => {
      let payload: WindowRestorePayload | null;
      try {
        payload = await takePendingWindowRestore();
      } catch (err) {
        frontendLog("multi_window", `takePendingWindowRestore failed: ${errorMessage(err)}`);
        return;
      }
      if (!payload || payload.tabGroups.length === 0) return;
      const state = get();
      // Agents are all disconnected at startup, so agentRef tabs resolve to
      // agent-error tabs rather than silently disappearing (mirrors restore).
      const agentsView = currentAgentsView();
      const agentContext = {
        agents: agentsView.remoteAgents.map((a) => ({
          id: a.id,
          name: a.name,
          connected: a.connectionState === "connected",
        })),
        definitions: agentsView.agentDefinitions,
      };
      const outcome = emptyRestoreOutcome();
      const builtGroups = buildTabGroupsFromWorkspace(
        payload.tabGroups,
        currentConnectionsView().connections,
        state.defaultShell,
        agentContext,
        outcome
      );
      const builtTabCount = builtGroups.reduce(
        (n, g) => n + getAllLeaves(g.rootPanel).reduce((m, leaf) => m + leaf.tabs.length, 0),
        0
      );
      if (builtGroups.length === 0 || builtTabCount === 0) {
        frontendLog(
          "multi_window",
          "receivePendingWindowRestore: seeded groups produced no launchable tabs"
        );
        announceSkippedRestoreTabs(outcome.skipped);
        return;
      }
      // Show the group that was shown in this window (#7057).
      const firstGroup = builtGroups[shownGroupIndex(payload.tabGroups)];
      // #1146: raise the guard before placing the layout so this
      // window's auto-report subscription does not report a mid-hydrate tree.
      beginRestoreGuard(set);
      setAndReseed({
        tabGroups: builtGroups,
        activeTabGroupId: firstGroup.id,
        rootPanel: firstGroup.rootPanel,
        activePanelId: firstGroup.activePanelId,
        // Track every restored tab — including `agent-error` — in the by-id
        // content map so it resolves from `tabContent` (#2539).
        tabContent: tabContentFromGroups(builtGroups),
        tabColors: { ...get().tabColors, ...outcome.tabColors },
        tabTerminalOptions: { ...get().tabTerminalOptions, ...outcome.tabTerminalOptions },
      });
      announceSkippedRestoreTabs(outcome.skipped);
      const { pendingTabIds, preFailedCount } = collectRestoreCohort(builtGroups);
      get().beginRestoreCohort(pendingTabIds, preFailedCount);
    },
  };
};

/**
 * Whether `tab` already shows what the moved, session-less hand-off `h` would
 * reopen (#4501): the one-per-window Settings and log viewer tabs, the same
 * plugin's details, or the same saved local file. Anything carrying a session
 * or unsaved changes gets its own tab, so nothing is merged away, except a
 * Settings panel carrying its pending values as a draft: the draft is merged
 * into the existing Settings tab field by field (#4760).
 */
function isSameReopenedTab(tab: TerminalTab, h: HandoffTab): boolean {
  if (h.sessionId || tab.contentType !== h.contentType) return false;
  if (h.editorDirty && !(h.contentType === "settings" && h.formDraft?.kind === "settings")) {
    return false;
  }
  switch (h.contentType) {
    case "settings":
    case "log-viewer":
      return true;
    case "plugin-detail":
      return !!h.pluginDetailMeta && tab.pluginDetailMeta?.pluginId === h.pluginDetailMeta.pluginId;
    case "editor": {
      const meta = h.editorMeta;
      if (!meta || meta.isRemote || meta.scratch) return false;
      return (
        !!tab.editorMeta &&
        !tab.editorMeta.isRemote &&
        !tab.editorMeta.scratch &&
        tab.editorMeta.filePath === meta.filePath
      );
    }
    default:
      return false;
  }
}
