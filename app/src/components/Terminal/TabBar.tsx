import { useEffect, useMemo, useRef, useState } from "react";
import { closeTabsGuarded, tabsToClose } from "@/utils/closeTabs";
import { SortableContext, horizontalListSortingStrategy } from "@dnd-kit/sortable";
import { useAppStore } from "@/store/appStore";
import {
  useActivePanelId,
  useActiveTabGroupId,
  useLayoutRenderTree,
  useLayoutTabGroups,
} from "@/store/layoutSelectors";
import { useBroadcastRoles } from "@/store/useBroadcastRoles";
import type { BroadcastCue } from "@/utils/broadcastRole";
import { agentListLoad } from "@/store/agentListLoad";
import {
  agentErrorTabCause,
  agentErrorTabStatus,
  agentErrorTabStatusLabel,
  agentHostOf,
} from "./agentErrorTabCause";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { TerminalTab } from "@/types/terminal";
import { focusWindowWithToast } from "@/utils/focusWindowWithToast";
import { useWindowInfo } from "@/hooks/useWindowInfo";
import { useMoveToWindowPicker } from "@/hooks/useMoveToWindowPicker";
import { resolveControllingWindow } from "@/utils/tabOwnership";
import { getAllLeaves } from "@/utils/panelTree";
import { getEditorSessionQualifier, getTabDisplayTitle } from "@/utils/editorTabTitle";
import {
  deriveTabEndKind,
  deriveTabStatus,
  deriveTabStatusLabel,
  remoteDesktopTabEndKind,
  remoteDesktopTabStatus,
  fileBrowserTabEndKind,
  fileBrowserTabStatus,
  type TabStatus,
} from "@/utils/tabStatus";
import type { SessionEndKind } from "./dropCopy";
import { connectionStateWord, graphicalConnectionState } from "@/utils/connectionStateCopy";
import { runningAutomationOnTab, stopRunningAutomation } from "@/utils/automationTabBadge";
import { useProjectedWorkflowRun } from "@/store/useProjectedWorkflowRun";
import { tabHoldsSession } from "@/utils/tabLiveSession";
import { routeDirtyTabClose } from "@/utils/tabCloseGuard";
import { continueTabClose, requestTabClose } from "@/utils/tabCloseFlow";
import { useAgentSetupStatus } from "@/store/agentSetupStatus";
import { useTerminalRegistry } from "./TerminalRegistry";
import { setupOutcomeMarkLabel, withSetupOutcome } from "./AgentSetupTabStrip";
import { StripTab, type StripTabActions } from "./StripTab";
import { TabListMenu } from "./TabListMenu";
import { serviceTabState, useServiceStateMaps } from "./serviceTabState";
import { useTabStripOverflow } from "./useTabStripOverflow";
import { usePinnedTabGroup } from "./usePinnedTabGroup";
import { useTabActivityOf } from "./useTabActivity";
import { useTerminalTabStatusMaps } from "./useTerminalTabStatusMaps";
import { ColorPickerDialog } from "./ColorPickerDialog";
import { UnsavedTabCloseDialog } from "./UnsavedTabCloseDialog";
import { useTabInlineRename } from "./useTabInlineRename";
import type { InlineRename } from "@/hooks/useInlineRename";
import { rovingTabIndexFromKey, focusRovingTab } from "@/utils/rovingTablist";
import { tabListLabel, usePanePosition } from "@/components/SplitView/paneA11y";
import { panelMoveTargets } from "@/utils/panelTargets";
import { moveTabToPanel } from "@/utils/panelMove";
import { announceReorder, announceReorderEnd } from "@/hooks/useListReorder";
import { moveTabToTabGroup, tabGroupMoveTargets, type TabGroupChoice } from "@/utils/tabGroupMove";
import { isPinned, pinnedCount, tabsOutOfView } from "@/utils/pinnedTabs";
import { sessionMenuActionFor } from "./terminalTabMenuItems";
import {
  disconnectTab,
  runAutomationIntoTab,
  runSessionMenuAction,
} from "./useTerminalTabMenuState";
import { useSessionLoggingStore, type SessionLogInfo } from "@/store/sessionLoggingState";
import { stopSessionLogging } from "./sessionLoggingActions";
import "./TabBar.css";

interface TabBarProps {
  panelId: string;
  tabs: TerminalTab[];
  /**
   * The panel's inline tab rename (#7929), shared with the terminal's own
   * menu so its "Rename" edits the tab here. The strip makes its own when omitted.
   */
  renaming?: InlineRename;
}

export function TabBar({ panelId, tabs, renaming: renamingProp }: TabBarProps) {
  const isFocused = useActivePanelId() === panelId;
  const rootPanel = useLayoutRenderTree();
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const closeTab = useAppStore((s) => s.closeTab);
  const tabHorizontalScrolling = useAppStore((s) => s.tabHorizontalScrolling);
  const setTabHorizontalScrolling = useAppStore((s) => s.setTabHorizontalScrolling);
  const tabColors = useAppStore((s) => s.tabColors);
  const setTabColor = useAppStore((s) => s.setTabColor);
  const setTabPinned = useAppStore((s) => s.setTabPinned);
  const toggleZoomTab = useAppStore((s) => s.toggleZoomTab);
  const moveTabToWindow = useAppStore((s) => s.moveTabToWindow);
  const movePanelToWindow = useAppStore((s) => s.movePanelToWindow);
  const reorderTabs = useAppStore((s) => s.reorderTabs);
  const splitPanelWithTab = useAppStore((s) => s.splitPanelWithTab);
  const editorDirtyTabs = useAppStore((s) => s.editorDirtyTabs);
  // The maps each terminal tab's status mark derives from, shared with the
  // agent sidebar's session rows (#7498).
  const { maps: statusMaps, terminalEnds } = useTerminalTabStatusMaps();
  // Output or a bell a tab got while not shown (#8360).
  const activityOf = useTabActivityOf();
  const { terminalExitedTabs, terminalSpawnErrors } = statusMaps;
  // An ended agent setup tab shows its outcome (#5980, #5992).
  const setupTabs = useAgentSetupStatus((s) => s.tabs);
  // An installed agent's setup tab follows the agent's live state (#7622).
  const agentsView = useProjectedAgents();
  const { remoteAgents } = agentsView;
  const agentStateOf = (agentId: string | undefined): string | undefined =>
    agentId ? remoteAgents.find((a) => a.id === agentId)?.connectionState : undefined;
  // Broadcast roles (#1957, #9114): every member shows its role badge, active
  // or not, from the one role decision the ring, chip and status bar share.
  const broadcastRoles = useBroadcastRoles();
  // One "running automation" badge (#5818, slice 5) on every tab a macro or a
  // workflow is typing into. Macro playback state is this window's own, and
  // the strip only renders this window's tabs, so only the window showing a
  // target tab marks it; workflow runs come from the `workflow-run` region.
  const recordedTabId = useAppStore((s) => s.recording?.tabId);
  const stopRecording = useAppStore((s) => s.stopRecording);
  // Every tab whose session logs its output carries the logging mark (#8817).
  const loggingSessions = useSessionLoggingStore((s) => s.sessions);
  const loggingInfo = useSessionLoggingStore((s) => s.info);
  const loggingOf = (tab: TerminalTab): SessionLogInfo | null | undefined =>
    tab.sessionId && loggingSessions.has(tab.sessionId)
      ? (loggingInfo.get(tab.sessionId) ?? null)
      : undefined;
  const macroPlayback = useAppStore((s) => s.macroPlayback);
  const automationWaits = useAppStore((s) => s.automationWaits);
  const cancelMacroPlaybackOnTab = useAppStore((s) => s.cancelMacroPlaybackOnTab);
  const cancelMacroPlayback = useAppStore((s) => s.cancelMacroPlayback);
  const cancelWorkflowRun = useAppStore((s) => s.cancelWorkflowRun);
  const { workflowRuns } = useProjectedWorkflowRun();
  // "Controlled by another window" badge (#2872): a session has a single owning
  // window (backend `session → window` map, mirrored into `sessionOwners` and
  // kept fresh by `session-ownership-changed`). A tab rendering a session this
  // window does not own shows a persistent badge (resize disabled here). Only
  // relevant with more than one window open, so single-window users see no change.
  const sessionOwners = useAppStore((s) => s.sessionOwners);
  const { label: windowLabel, count: windowCount } = useWindowInfo();
  const multiWindow = windowCount > 1;
  // The shared focus helper reports a failure with a Retry toast (#8682).
  const handleFocusOwningWindow = (label: string) => {
    void focusWindowWithToast(label);
  };
  const {
    clearTerminal,
    resetTerminal,
    saveTerminalToFile,
    copyTerminalToClipboard,
    openTerminalInEditor,
    focusTerminal,
  } = useTerminalRegistry();

  const [colorPickerTabId, setColorPickerTabId] = useState<string | null>(null);
  const ownRenaming = useTabInlineRename();
  const renaming = renamingProp ?? ownRenaming;
  // Open native windows for the "Move to window ▸" picker (#1901), read again
  // each time a tab context menu opens.
  const {
    windows,
    currentWindowLabel,
    refreshOnOpen: refreshWindowsOnOpen,
  } = useMoveToWindowPicker();

  // Move a tab to a new or existing window through the #1900 handoff seam.
  const handleMoveTabToWindow = (
    tabId: string,
    target: { kind: "new" } | { kind: "existing"; label: string }
  ) => {
    void moveTabToWindow(tabId, panelId, target);
  };
  // Tab awaiting confirmation in the shared unsaved-changes dialog (fallback for
  // dirty tabs whose editor does not render its own prompt, see `routeDirtyTabClose`).
  const [unsavedCloseTabId, setUnsavedCloseTabId] = useState<string | null>(null);

  // Continue the close once any unsaved-changes gate has cleared, through the
  // close decision every single-tab close path shares (#5189).
  const finishCloseTab = (tabId: string) => {
    const tab = tabs.find((t) => t.id === tabId);
    if (!tab) {
      closeTab(tabId, panelId);
      return;
    }
    continueTabClose(tab, panelId, "pointer");
  };

  const handleCloseTab = (tabId: string) => {
    // The shared single-tab close decision (#4410, #5189), also used by the
    // close-tab shortcut. Self-prompting editors show their own unsaved-changes
    // dialog off pendingCloseRequest; any other dirty tab gets the shared
    // confirm below, and the actual close is deferred to `finishCloseTab`.
    const tab = tabs.find((t) => t.id === tabId);
    if (!tab) {
      if (routeDirtyTabClose({ id: tabId }, panelId) === "clean") closeTab(tabId, panelId);
      else setUnsavedCloseTabId(tabId);
      return;
    }
    if (requestTabClose(tab, panelId, "pointer") === "generic-prompt") {
      setUnsavedCloseTabId(tabId);
    }
  };

  // Editor-tab title disambiguation (#1640) is judged across the whole active
  // tab group, so two same-basename editor tabs are distinguishable even when
  // they live in different split panels.
  const allTabs = useMemo(() => getAllLeaves(rootPanel).flatMap((leaf) => leaf.tabs), [rootPanel]);
  // The group's other panels for "Move to panel ▸" (#6750), shared by every tab.
  const moveTargets = useMemo(() => panelMoveTargets(rootPanel, panelId), [rootPanel, panelId]);
  // The window's other tab groups for "Move to tab group ▸" (#9418), shared too.
  const tabGroups = useLayoutTabGroups();
  const activeTabGroupId = useActiveTabGroupId();
  // Keyed on what the menu shows, so a change inside a group (a tab's title)
  // leaves the memoised tabs alone (#6586).
  const targetsKey = JSON.stringify(tabGroupMoveTargets(tabGroups, activeTabGroupId));
  const tabGroupTargets = useMemo(() => JSON.parse(targetsKey) as TabGroupChoice[], [targetsKey]);

  // Keyboard alternative to dragging a tab (#4329). The moved tab
  // keeps focus: React re-inserts its node, which can blur it, so focus is
  // restored once the reordered strip renders.
  const tabListRef = useRef<HTMLDivElement>(null);
  const refocusTabIdRef = useRef<string | null>(null);
  useEffect(() => {
    const tabId = refocusTabIdRef.current;
    if (!tabId) return;
    refocusTabIdRef.current = null;
    tabListRef.current?.querySelector<HTMLElement>(`[data-testid="tab-${tabId}"]`)?.focus();
  }, [tabs]);

  // Screen readers hear where the tab went, or that it is already at that
  // end (#10274), with the shared reorder wording of every other list.
  const moveTabBy = (tabId: string, delta: -1 | 1) => {
    const from = tabs.findIndex((t) => t.id === tabId);
    if (from === -1) return;
    const name = getTabDisplayTitle(tabs[from], allTabs);
    const to = from + delta;
    if (to < 0 || to >= tabs.length) {
      announceReorderEnd(name, delta < 0 ? "first" : "last");
      return;
    }
    refocusTabIdRef.current = tabId;
    reorderTabs(panelId, from, to);
    announceReorder(name, to + 1, tabs.length);
  };

  // Roving-focus keyboard navigation for the tab strip (#2071). Only the active
  // tab is a Tab stop (`tabIndex=0`); Arrow/Home/End move focus between the
  // `role="tab"` elements, matching the WAI-ARIA tabs pattern with manual
  // activation: Enter/Space on the focused tab activates it (handled in `Tab`,
  // see `activateFromKeyboard`).
  // Ctrl/Cmd+Shift+ArrowLeft/Right instead moves the focused tab itself.
  // Keyboard activation (#5182): select the tab, then hand focus to a terminal
  // tab's content so the user can type straight away. A newly shown terminal
  // also focuses itself once visible; this covers the already-active tab.
  // Non-terminal tabs keep focus on the tab (Tab then moves into the panel).
  const activateFromKeyboard = (tab: TerminalTab) => {
    setActiveTab(tab.id, panelId);
    if (tab.contentType === "terminal") focusTerminal(tab.id);
  };

  const handleTabsKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const current = rovingTabIndexFromKey(e);
    if (current === -1) return;
    const isMove = (e.ctrlKey || e.metaKey) && e.shiftKey;
    if (isMove && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      e.stopPropagation();
      const tabId = tabs[current]?.id;
      if (tabId) moveTabBy(tabId, e.key === "ArrowLeft" ? -1 : 1);
      return;
    }
    focusRovingTab(e, current);
  };

  // A saved tunnel's or file server's state (#6777, #6784), for the tab list.
  const serviceMaps = useServiceStateMaps();

  // A remote-desktop tab's session state (#7112), reported by its pane.
  const remoteDesktopStates = useAppStore((s) => s.remoteDesktopStates);
  // A terminal-less file browser's session state (#9550), reported by its pane.
  const fileBrowserTabStates = useAppStore((s) => s.fileBrowserTabStates);

  // A terminal tab's connection status, a remote-desktop or file-browser tab's
  // session state (#7112, #9550), or a service tab's state, shown by its tab
  // and in the tab list.
  const sessionStatusOf = (tab: TerminalTab): TabStatus | undefined =>
    tab.contentType === "remote-desktop"
      ? remoteDesktopTabStatus(remoteDesktopStates[tab.id])
      : tab.contentType === "file-browser"
        ? fileBrowserTabStatus(fileBrowserTabStates[tab.id])
        : tab.contentType === "terminal"
          ? withSetupOutcome(
              deriveTabStatus(statusMaps, tab.id),
              setupTabs[tab.id],
              terminalEnds[tab.id]?.exit,
              agentStateOf(setupTabs[tab.id]?.agentId)
            )
          : serviceTabState(tab, serviceMaps)?.status;
  // An unavailable agent's placeholder (#9386) is a failed session: the failed
  // mark, or connecting while its agent connects. Its mark says why.
  const agentErrorCauseOf = (tab: TerminalTab) => {
    const meta = tab.agentErrorMeta;
    if (tab.contentType !== "agent-error" || !meta || meta.deletedConnection) return undefined;
    return { meta, cause: agentErrorTabCause(meta, agentsView, agentListLoad(meta.agentId)) };
  };
  const statusOf = (tab: TerminalTab): TabStatus | undefined => {
    const agentError = agentErrorCauseOf(tab);
    return agentError ? agentErrorTabStatus(agentError.cause) : sessionStatusOf(tab);
  };
  // How an ended terminal or remote-desktop tab ended (#8279): its mark draws
  // the icon its pane's "Session ended" draws for the same cause. An agent
  // setup tab's mark follows its setup's outcome instead (#5980).
  const endKindOf = (tab: TerminalTab): SessionEndKind | undefined =>
    tab.contentType === "remote-desktop"
      ? remoteDesktopTabEndKind(remoteDesktopStates[tab.id])
      : tab.contentType === "file-browser"
        ? fileBrowserTabEndKind(fileBrowserTabStates[tab.id])
        : tab.contentType === "terminal" && !setupTabs[tab.id]
          ? deriveTabEndKind(statusMaps, tab.id)
          : undefined;
  // A service tab's state in the service's own words ("Error"), not a terminal's;
  // a remote desktop's in the shared words, so a reconnect reads "Reconnecting".
  const statusLabelOf = (tab: TerminalTab): string | undefined => {
    const agentError = agentErrorCauseOf(tab);
    if (agentError) {
      const { meta, cause } = agentError;
      return agentErrorTabStatusLabel(cause, meta, agentHostOf(agentsView, meta.agentId));
    }
    if (tab.contentType === "remote-desktop") {
      const state = remoteDesktopStates[tab.id];
      return state ? connectionStateWord(graphicalConnectionState(state)) : undefined;
    }
    if (tab.contentType === "file-browser") {
      const state = fileBrowserTabStates[tab.id];
      return state ? connectionStateWord(state) : undefined;
    }
    // A failed agent setup's mark is named by its notice (#8282).
    if (tab.contentType === "terminal" && setupTabs[tab.id]) {
      return setupOutcomeMarkLabel(setupTabs[tab.id], terminalEnds[tab.id]?.exit, statusOf(tab));
    }
    // A crashed plugin's mark is named by its crash strip (#8288).
    if (tab.contentType === "terminal") return deriveTabStatusLabel(statusMaps, tab.id);
    return serviceTabState(tab, serviceMaps)?.word;
  };

  // Overflow affordances (#6393): edge fades, the "N more" tab list, the
  // active tab kept in view, and a vertical wheel scrolling the strip.
  const scrollerRef = useRef<HTMLDivElement>(null);
  const activeTabId = tabs.find((t) => t.isActive)?.id ?? null;
  const displayTitles = useMemo(
    () => tabs.map((tab) => getTabDisplayTitle(tab, allTabs)),
    [tabs, allTabs]
  );
  // The host of each editor tab's remote file, for its tooltip (#9234): the
  // qualifier a title collision shows (#1640).
  const fileHosts = useMemo(
    () =>
      tabs.map((tab) =>
        tab.contentType === "editor" ? getEditorSessionQualifier(tab, allTabs) : undefined
      ),
    [tabs, allTabs]
  );
  // The agent each agent connection editor tab is on, for its tooltip (#10234).
  const editorAgentNames = useMemo(
    () =>
      tabs.map((tab) => {
        const meta = tab.contentType === "connection-editor" ? tab.connectionEditorMeta : null;
        if (!meta?.agentDefinitionId) return undefined;
        return remoteAgents.find((a) => a.id === meta.connectionId)?.name;
      }),
    [tabs, remoteAgents]
  );
  // Each tab's view of the others' titles, worked out once per tab change
  // rather than on every render of the strip (#6586).
  const otherTitles = useMemo(
    () => displayTitles.map((_, index) => displayTitles.filter((_, i) => i !== index).join("\n")),
    [displayTitles]
  );
  // Per-tab objects keep their identity across renders that do not change
  // them, so the memoised tabs are left alone (#6586).
  const automationByTab = useMemo(
    () =>
      new Map(
        tabs.map((tab) => [
          tab.id,
          runningAutomationOnTab(macroPlayback, workflowRuns, tab.id, automationWaits),
        ])
      ),
    [tabs, macroPlayback, workflowRuns, automationWaits]
  );
  // A tab with no broadcast role gets no cue, so it keeps its memoised render.
  const broadcastCues = useMemo(() => {
    const cues = new Map<string, BroadcastCue>();
    for (const tab of tabs) {
      const cue = broadcastRoles.cueOf(tab.id);
      if (cue.role !== "none") cues.set(tab.id, cue);
    }
    return cues;
  }, [tabs, broadcastRoles]);
  const controllerByTab = useMemo(
    () =>
      new Map(
        tabs.map((tab) => [
          tab.id,
          resolveControllingWindow({
            sessionId: tab.sessionId,
            sessionOwners,
            windowLabel,
            multiWindow,
          }),
        ])
      ),
    [tabs, sessionOwners, windowLabel, multiWindow]
  );
  // The tabs' actions, by tab id: one object for the strip's lifetime, which
  // always calls the latest handlers (#6586).
  const latestActions = useRef<StripTabActions | null>(null);
  // Updated each render; actions run from events, after the render committed.
  latestActions.current = {
    activate: (tabId) => setActiveTab(tabId, panelId),
    keyboardActivate: (tabId) => {
      const tab = tabs.find((t) => t.id === tabId);
      if (tab) activateFromKeyboard(tab);
    },
    close: handleCloseTab,
    clear: (tabId) => clearTerminal(tabId),
    reset: (tabId) => resetTerminal(tabId),
    save: (tabId) => saveTerminalToFile(tabId),
    openInEditor: (tabId) => {
      const tab = tabs.find((t) => t.id === tabId);
      if (tab) openTerminalInEditor(tab.id, tab.title);
    },
    copyToClipboard: (tabId) => copyTerminalToClipboard(tabId),
    toggleHorizontalScrolling: (tabId) =>
      setTabHorizontalScrolling(tabId, !(tabHorizontalScrolling[tabId] ?? false)),
    rename: (tabId) => renaming.start(tabId),
    closeOthers: (tabId) => closeTabsGuarded(panelId, tabsToClose({ tabs }, tabId, "others")),
    closeToRight: (tabId) => closeTabsGuarded(panelId, tabsToClose({ tabs }, tabId, "right")),
    closeAll: (tabId) => closeTabsGuarded(panelId, tabsToClose({ tabs }, tabId, "all")),
    togglePinned: (tabId) => {
      const tab = tabs.find((t) => t.id === tabId);
      if (tab) setTabPinned(tabId, !isPinned(tab));
    },
    toggleMaximize: (tabId) => toggleZoomTab(tabId, panelId),
    setColor: setColorPickerTabId,
    disconnect: disconnectTab,
    sessionAction: runSessionMenuAction,
    contextMenuOpenChange: refreshWindowsOnOpen,
    moveToNewWindow: (tabId) => handleMoveTabToWindow(tabId, { kind: "new" }),
    moveToWindow: (tabId, label) => handleMoveTabToWindow(tabId, { kind: "existing", label }),
    movePanelToWindow: (target) => void movePanelToWindow(panelId, target),
    moveBy: moveTabBy,
    moveToNewPanel: (tabId) => splitPanelWithTab(tabId, panelId, panelId, "right"),
    moveToPanel: (tabId, toPanelId) => moveTabToPanel(tabId, panelId, toPanelId),
    moveToTabGroup: (tabId, target) => void moveTabToTabGroup(tabId, panelId, target),
    stopRecording: () => stopRecording(),
    stopLogging: (tabId) => {
      const sessionId = tabs.find((t) => t.id === tabId)?.sessionId;
      if (sessionId) void stopSessionLogging(sessionId);
    },
    stopAutomation: (tabId) => {
      const running = runningAutomationOnTab(macroPlayback, workflowRuns, tabId);
      if (running) {
        stopRunningAutomation(
          { cancelWorkflowRun, cancelMacroPlayback, cancelMacroPlaybackOnTab },
          running.stop,
          tabId
        );
      }
    },
    // Aimed at this tab (#7159): it is made active, and the picker starts on it.
    runAutomation: (tabId) => runAutomationIntoTab(tabId, panelId),
    focusOwningWindow: handleFocusOwningWindow,
  };
  const tabActions = useMemo<StripTabActions>(() => {
    const call =
      <K extends keyof StripTabActions>(key: K) =>
      (...args: Parameters<StripTabActions[K]>) =>
        (latestActions.current?.[key] as (...a: Parameters<StripTabActions[K]>) => void)(...args);
    return {
      activate: call("activate"),
      keyboardActivate: call("keyboardActivate"),
      close: call("close"),
      clear: call("clear"),
      reset: call("reset"),
      save: call("save"),
      openInEditor: call("openInEditor"),
      copyToClipboard: call("copyToClipboard"),
      toggleHorizontalScrolling: call("toggleHorizontalScrolling"),
      rename: call("rename"),
      closeOthers: call("closeOthers"),
      closeToRight: call("closeToRight"),
      closeAll: call("closeAll"),
      togglePinned: call("togglePinned"),
      toggleMaximize: call("toggleMaximize"),
      setColor: call("setColor"),
      disconnect: call("disconnect"),
      sessionAction: call("sessionAction"),
      contextMenuOpenChange: call("contextMenuOpenChange"),
      moveToNewWindow: call("moveToNewWindow"),
      moveToWindow: call("moveToWindow"),
      movePanelToWindow: call("movePanelToWindow"),
      moveBy: call("moveBy"),
      moveToNewPanel: call("moveToNewPanel"),
      moveToPanel: call("moveToPanel"),
      moveToTabGroup: call("moveToTabGroup"),
      stopRecording: call("stopRecording"),
      stopLogging: call("stopLogging"),
      stopAutomation: call("stopAutomation"),
      runAutomation: call("runAutomation"),
      focusOwningWindow: call("focusOwningWindow"),
    };
  }, []);
  // One tab list per pane, each named for its pane when split (#6594).
  const tabListName = tabListLabel(usePanePosition(panelId));
  // Pinned tabs come first in the strip (#7060), and stay put while the
  // others scroll (#7073): they render left of the scroller, in the same
  // tablist, so the tab order for the keyboard and screen readers is unchanged.
  const stripPinnedCount = pinnedCount(tabs);
  const indexed = tabs.map((tab, index) => ({ tab, index }));
  const pinnedTabs = indexed.filter(({ tab }) => isPinned(tab));
  const scrollingTabs = indexed.filter(({ tab }) => !isPinned(tab));
  const overflow = useTabStripOverflow({
    scrollerRef,
    activeTabId,
    tabsKey: tabs.map((t) => (isPinned(t) ? `${t.id}*` : t.id)).join("\n"),
  });
  const pinnedGroupRef = useRef<HTMLDivElement>(null);
  const pinnedGroup = usePinnedTabGroup({
    groupRef: pinnedGroupRef,
    stripRef: tabListRef,
    activeTabId,
    pinnedKey: pinnedTabs.map(({ tab, index }) => `${tab.id}\t${displayTitles[index]}`).join("\n"),
  });
  // "N more" counts the pinned tabs an over-full pinned group scrolls away too (#7092).
  const outOfView = tabsOutOfView(pinnedGroup.hiddenIds, overflow.hiddenIds);
  const revealActive = () => {
    pinnedGroup.revealActive();
    overflow.revealActive();
  };

  const renderTab = ({ tab, index }: { tab: TerminalTab; index: number }) => {
    const status = statusOf(tab);
    return (
      <StripTab
        key={tab.id}
        tab={tab}
        actions={tabActions}
        index={index}
        count={tabs.length}
        pinnedCount={stripPinnedCount}
        liveSession={tabHoldsSession(tab, {
          terminalExitedTabs,
          terminalSpawnErrors,
          remoteDesktopStates,
          fileBrowserTabStates,
        })}
        sessionAction={sessionMenuActionFor(
          tab,
          status,
          !!statusMaps.terminalSessionLost?.[tab.id]
        )}
        horizontalScrolling={tabHorizontalScrolling[tab.id] ?? false}
        isDirty={editorDirtyTabs[tab.id] ?? false}
        tabColor={tabColors[tab.id]}
        windows={windows}
        currentWindowLabel={currentWindowLabel}
        displayTitle={displayTitles[index]}
        otherTitles={otherTitles[index]}
        fileHost={fileHosts[index]}
        editorAgentName={editorAgentNames[index]}
        broadcast={broadcastCues.get(tab.id)}
        isRecording={recordedTabId === tab.id}
        logging={loggingOf(tab)}
        runningAutomation={automationByTab.get(tab.id) ?? null}
        controlledByWindow={controllerByTab.get(tab.id) ?? null}
        status={status}
        endKind={endKindOf(tab)}
        activity={activityOf(tab.id)}
        statusLabel={
          tab.contentType === "remote-desktop" ||
          tab.contentType === "terminal" ||
          tab.contentType === "agent-error"
            ? statusLabelOf(tab)
            : undefined
        }
        moveTargets={moveTargets}
        tabGroupTargets={tabGroupTargets}
        rename={renaming.fieldFor(tab.id, tab.title, tab.autoTitle ?? tab.title)}
      />
    );
  };

  // A double-click on the strip's empty space maximizes the panel's active tab
  // (#8864), as in VS Code; a double-click on a tab still renames it. Only the
  // strip's own DOM counts: React bubbles events out of the dialogs portalled
  // from here (colour picker, unsaved changes) too.
  const handleStripDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target instanceof Element ? e.target : null;
    if (!target || !e.currentTarget.contains(target)) return;
    if (target.closest('[role="tab"], button, input, textarea')) return;
    if (activeTabId) toggleZoomTab(activeTabId, panelId);
  };

  return (
    <div
      className={`tab-bar${isFocused ? " tab-bar--focused" : ""}`}
      data-testid="tab-bar"
      onDoubleClick={handleStripDoubleClick}
    >
      <SortableContext items={tabs.map((t) => t.id)} strategy={horizontalListSortingStrategy}>
        {/* eslint-disable-next-line jsx-a11y/interactive-supports-focus -- a roving-tabindex tablist: focus lives on its tabs (WAI-ARIA APG), and this catches their keys */}
        <div
          className="tab-bar__tablist"
          role="tablist"
          aria-label={tabListName}
          aria-orientation="horizontal"
          onKeyDown={handleTabsKeyDown}
          ref={tabListRef}
        >
          {pinnedTabs.length > 0 && (
            <div
              className={[
                "tab-bar__pinned scrollbar-hidden",
                pinnedGroup.compact && "tab-bar__pinned--compact",
                pinnedGroup.hiddenStart && "tab-bar__pinned--fade-start",
                pinnedGroup.hiddenEnd && "tab-bar__pinned--fade-end",
              ]
                .filter(Boolean)
                .join(" ")}
              ref={pinnedGroupRef}
              data-testid="tab-bar-pinned"
            >
              {pinnedTabs.map(renderTab)}
            </div>
          )}
          <div className="tab-bar__viewport">
            <div
              className="tab-bar__scroller scrollbar-hidden"
              ref={scrollerRef}
              // A full strip's whole tabs share its width (#6410). The whole-tab
              // clip (#6403 review) is written by `useTabStripOverflow` itself, so
              // scrolling re-renders nothing (#6586): never set `clipPath` here.
              style={
                (overflow.fill > 0
                  ? { "--tab-fill-width": `${overflow.fill}px` }
                  : {}) as React.CSSProperties
              }
              data-testid="tab-bar-scroller"
            >
              <div className="tab-bar__tabs">
                {scrollingTabs.map(renderTab)}
                {/* After the last tab, inside the list: the tabs overflow the
                    list's box, so only here does it extend the scroll range. */}
                {overflow.spacer > 0 && (
                  <div
                    className="tab-bar__end-spacer"
                    style={{ width: overflow.spacer }}
                    aria-hidden
                    data-testid="tab-bar-end-spacer"
                  />
                )}
              </div>
            </div>
            <div
              className={`tab-bar__fade tab-bar__fade--start${overflow.hiddenStart ? " tab-bar__fade--shown" : ""}`}
              aria-hidden
              data-testid="tab-bar-fade-start"
            />
            <div
              className={`tab-bar__fade tab-bar__fade--end${overflow.hiddenEnd ? " tab-bar__fade--shown" : ""}`}
              aria-hidden
              data-testid="tab-bar-fade-end"
            />
          </div>
        </div>
      </SortableContext>
      {(overflow.overflowing || pinnedGroup.overflowing) && (
        <TabListMenu
          tabs={tabs}
          activeTabId={activeTabId}
          hiddenCount={outOfView.length}
          hiddenIds={outOfView}
          titleOf={(tab) => getTabDisplayTitle(tab, allTabs)}
          statusOf={statusOf}
          endKindOf={endKindOf}
          statusLabelOf={statusLabelOf}
          activityOf={activityOf}
          onSelect={activateFromKeyboard}
          onOpen={revealActive}
        />
      )}
      <ColorPickerDialog
        open={colorPickerTabId !== null}
        onOpenChange={(open) => {
          if (!open) setColorPickerTabId(null);
        }}
        currentColor={colorPickerTabId ? tabColors[colorPickerTabId] : undefined}
        onColorChange={(color) => {
          if (colorPickerTabId) setTabColor(colorPickerTabId, color);
        }}
      />
      {unsavedCloseTabId !== null && (
        <UnsavedTabCloseDialog
          key={unsavedCloseTabId}
          tab={{
            id: unsavedCloseTabId,
            title: tabs.find((t) => t.id === unsavedCloseTabId)?.title ?? "This tab",
          }}
          onClose={(tabId) => {
            setUnsavedCloseTabId(null);
            finishCloseTab(tabId);
          }}
          onCancel={() => setUnsavedCloseTabId(null)}
        />
      )}
    </div>
  );
}
