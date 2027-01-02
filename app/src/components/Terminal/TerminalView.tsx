import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { getTabDisplayTitle } from "@/utils/editorTabTitle";
import { X, PanelLeft } from "lucide-react";
import { useTauriListener } from "@/hooks/useTauriListener";
import { useAppStore, getActiveTab } from "@/store/appStore";
import { sidebarShown } from "@/store/slices/uiChromeSlice";
import {
  useActivePanelId,
  useActiveTabGroupId,
  useLayoutRenderTree,
  useLayoutTabGroups,
} from "@/store/layoutSelectors";
import { useBroadcastRoles } from "@/store/useBroadcastRoles";
import { broadcastChipLabel } from "@/utils/broadcastRole";
import { useProjectedWorkflowRun } from "@/store/useProjectedWorkflowRun";
import { activeTerminalRun, stopRunningAutomation } from "@/utils/automationTabBadge";
import { TerminalTab } from "@/types/terminal";
import { getAllLeaves } from "@/utils/panelTree";
import { closePanelGuarded } from "@/utils/tabGroupCloseGuard";
import { mergePanel } from "@/utils/panelMove";
import { requestEvenOutPanels, splitIds } from "@/components/SplitView/evenPanels";
import { Button, Tooltip, toast } from "@/components/ui";
import { TerminalPortalProvider } from "./TerminalRegistry";
import { TerminalCommandBridge } from "./TerminalCommandBridge";
import { Terminal } from "./Terminal";
import { handleAgentStateChange, type AgentStateChangePayload } from "./agentStateHandlers";
import { TabGroupChips } from "./TabGroupChips";
import { TerminalToolbarMore } from "./TerminalToolbarMore";
import { NewTerminalSplitButton } from "./NewTerminalSplitButton";
import { SplitPanelButton } from "./SplitPanelButton";
import { usePanelSplitRefusal } from "@/components/SplitView/usePanelSplitRefusal";
import { isSerialTerminalTab, useSerialLineStore } from "@/services/serialLine";
import { isTelnetTerminalTab, useBreakAgents } from "@/services/sendBreak";
import { RecordingBar } from "@/components/Recording";
import { useRecordingLabel } from "@/components/Recording/useRecordingLabel";
import { EditorAsideBar } from "@/components/AutomationEditor/EditorAsideBar";
import { WaitingRunBar } from "@/components/Automations/WaitingRunBar";
import { RunTargetsDialog } from "@/components/Automations/RunTargetsDialog";
import { BroadcastScopeDialog } from "./BroadcastScopeDialog";
import { SplitView } from "@/components/SplitView";
import { terminalDispatcher } from "@/services/events";
import { TAURI_EVENT } from "@/services/eventNames";
import { sessionLoggingStatus } from "@/services/api";
import { useSessionLoggingStore } from "@/store/sessionLoggingState";
import {
  applySessionLogStatus,
  startSessionLogging,
  stopSessionLogging,
} from "./sessionLoggingActions";
import { useSessionLogWatch } from "./useSessionLogWatch";
import {
  OPEN_BROADCAST_SCOPE_EVENT,
  requestBroadcastScope,
  type OpenBroadcastScopeDetail,
} from "@/utils/broadcastScopeRequest";
import { errorMessage } from "@/utils/errorMessage";
import { frontendWarn } from "@/utils/frontendLog";
import { withActionAccelerator } from "@/services/keybindings";
import { actionTitle } from "@/services/actionLabel";
import { splitActivePanel } from "@/services/panelFocus";
import {
  OPEN_RUN_AUTOMATION_EVENT,
  type OpenRunPickerDetail,
  TOGGLE_SESSION_LOGGING_EVENT,
} from "@/services/contextCommands";
import { tf, type MessageId } from "@/i18n/catalog";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { HiddenStatusBarPill } from "@/components/StatusBar/HiddenStatusBarPill";
import "./TerminalView.css";

/**
 * The in-app test bridge, included ONLY in test/E2E builds.
 *
 * `import.meta.env.VITE_TEST_BRIDGE` is a build-time constant: Vite inlines it,
 * so in a production build (no `VITE_TEST_BRIDGE=1`) this ternary folds to a
 * literal `false ? …: null` and Rollup tree-shakes the guarded dynamic
 * `import()` — the entire `@/testbridge/*` dispatcher is dropped from the
 * shipped bundle rather than merely dormant. The backend `test-bridge` cargo
 * feature gates the same surface out of release binaries; the harness build
 * (`scripts/test-system-py.sh`) sets `VITE_TEST_BRIDGE=1`, which restores it.
 *
 * A runtime `if` would NOT tree-shake — the guard must be this build-time
 * constant around a dynamic import for the module to be statically eliminated.
 */
const LazyTestBridge =
  import.meta.env.VITE_TEST_BRIDGE === "1"
    ? lazy(() => import("@/testbridge/TestBridge").then((m) => ({ default: m.TestBridge })))
    : null;

export function TerminalView() {
  // Initialize the singleton event dispatcher once.
  // No cleanup — the dispatcher is a module-level singleton that persists for
  // the app's lifetime. Per-session subscriptions handle individual terminal
  // lifecycle. Avoiding destroy() here prevents an async race condition under
  // React StrictMode where duplicate Tauri listeners cause doubled output.
  useEffect(() => {
    terminalDispatcher.init();
  }, []);

  // Backend `agent-state-change` events. The handler lives in
  // `agentStateHandlers` so tests drive the real code: it updates
  // the agent's state (sidebar dots) and moves its hosted tabs — resume,
  // session-lost, reconnect, or a clean end after a user Disconnect/Shutdown
  // (#4309). (The `remote-state-change` listener was removed: no backend code
  // emits it — direct-session drops surface via `terminal-exit`, #4344.)
  useTauriListener<AgentStateChangePayload>(
    TAURI_EVENT.agentStateChange,
    handleAgentStateChange,
    "terminal_view"
  );

  const addLocalShellTab = useAppStore((s) => s.addLocalShellTab);
  const rootPanel = useLayoutRenderTree();
  const activePanelId = useActivePanelId();
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const sidebarOn = useAppStore((s) => sidebarShown(s));
  // The window is too narrow for the sidebar beside the terminal (#8770).
  const sidebarNarrow = useAppStore((s) => s.sidebarNarrow);
  const recordingLabel = useRecordingLabel();
  const recording = useAppStore((s) => s.recording);
  const toggleRecording = useAppStore((s) => s.toggleRecording);
  // The toolbar's active/pressed state and its chip label come from the shared
  // broadcast roles (#2242, #9114): the chip names the source on every tab
  // that is not it, where typing is not broadcast.
  const broadcastRoles = useBroadcastRoles();
  const broadcastActive = broadcastRoles.active;
  const stopBroadcast = useAppStore((s) => s.stopBroadcast);
  const automations = useAppStore((s) => s.automations);
  const macroPlayback = useAppStore((s) => s.macroPlayback);
  const runAutomation = useAppStore((s) => s.runAutomation);
  const cancelMacroPlayback = useAppStore((s) => s.cancelMacroPlayback);
  const cancelMacroPlaybackOnTab = useAppStore((s) => s.cancelMacroPlaybackOnTab);
  const cancelWorkflowRun = useAppStore((s) => s.cancelWorkflowRun);
  // The automation the toolbar stops (#8581): the playback that types keys, or
  // the step-by-step run in the active terminal; both stop the one shared way.
  const { workflowRuns } = useProjectedWorkflowRun();
  const activeTabId = useAppStore((s) => getActiveTab(s)?.id ?? null);
  const toggleZoomActiveTab = useAppStore((s) => s.toggleZoomActiveTab);
  const maximized = useAppStore((s) => s.zoomedTabId !== null);
  const toolbarRun = activeTerminalRun(macroPlayback, workflowRuns, activeTabId);
  // Open for one automation (the palette, without a terminal) or to pick one.
  const [runDialog, setRunDialog] = useState<OpenRunPickerDetail | null>(null);
  const runItems = useMemo(
    () =>
      automations
        .filter((a) => runDialog?.automationId === undefined || a.id === runDialog.automationId)
        .map((a) => ({ id: a.id, name: a.name, stepCount: a.steps.length })),
    [automations, runDialog]
  );
  const [broadcastDialogOpen, setBroadcastDialogOpen] = useState(false);
  const [broadcastSourceTabId, setBroadcastSourceTabId] = useState<string | null>(null);
  // Session output logging (#1960): the set of session IDs currently logging to
  // a file. The toolbar toggle drives the active terminal's session; the backend
  // is the source of truth, so the active session's state is synced on change.
  // Shared with the palette, which names the toggle by it (#8734).
  const loggingSessions = useSessionLoggingStore((s) => s.sessions);
  const activeSessionId = useAppStore((s) => {
    const tab = getActiveTab(s);
    return tab && tab.contentType === "terminal" ? (tab.sessionId ?? null) : null;
  });
  // The active tab's serial session, for the "…" menu's serial section (#6753);
  // an agent-hosted one once its agent reported the line levels (#6761).
  const serialLineStates = useSerialLineStore((s) => s.states);
  const activeSerialSessionId = useAppStore((s) => {
    const tab = getActiveTab(s);
    return isSerialTerminalTab(tab, serialLineStates) ? tab.sessionId : null;
  });
  // The active tab's telnet session, for the "…" menu's telnet rows (#9546, #9570);
  // an agent-hosted one while its agent advertises the break (#9568).
  const breakAgents = useBreakAgents();
  const activeTelnetSessionId = useAppStore((s) => {
    const tab = getActiveTab(s);
    return isTelnetTerminalTab(tab, breakAgents) ? tab.sessionId : null;
  });
  // Named by the action (#8735) with its key from the keybinding service, so the
  // hint shows the platform default and any user override (#4374).
  const sidebarToggleTitle = actionTitle("toggle-sidebar");
  // In a narrow window the tooltip says why the sidebar is not in the row (#8770).
  const sidebarToggleTip = sidebarNarrow
    ? `${sidebarToggleTitle}. The window is too narrow, so the sidebar opens over the terminal.`
    : sidebarToggleTitle;
  const allLeaves = getAllLeaves(rootPanel);

  // In a split, the layout icons name the panel they act on, "Close panel 2 of
  // 3" (#7062); with one panel they carry the action's own name.
  const activeIndex = allLeaves.findIndex((leaf) => leaf.id === activePanelId);
  const activePane =
    allLeaves.length > 1 && activeIndex >= 0 ? `${activeIndex + 1} of ${allLeaves.length}` : null;
  const layoutTitle = (named: MessageId, action: string): string =>
    activePane
      ? withActionAccelerator(tf(named, { pane: activePane }), action)
      : actionTitle(action);
  const newTerminalTitle = layoutTitle("terminalToolbar.newTerminal.named", "new-terminal");
  const splitRightTitle = layoutTitle("terminalToolbar.splitRight.named", "split-right");
  const splitDownTitle = layoutTitle("terminalToolbar.splitDown.named", "split-down");
  const splitRightRefusal = usePanelSplitRefusal(activePanelId, "horizontal");
  const splitDownRefusal = usePanelSplitRefusal(activePanelId, "vertical");
  const closePanelTitle = layoutTitle("terminalToolbar.closePanel.named", "close-panel");

  // Keep the toggle's pressed state honest when the active terminal changes:
  // logging may have been started elsewhere (per-connection setting) or stopped
  // by the session ending, so re-query the backend for the active session. A
  // transcript that stops being written is reported by the watch below as it
  // happens (#8817), and here once more only if it began failing unseen.
  useEffect(() => {
    if (!activeSessionId) return;
    let cancelled = false;
    sessionLoggingStatus(activeSessionId)
      .then((status) => {
        if (cancelled) return;
        applySessionLogStatus(activeSessionId, status);
      })
      .catch((err: unknown) => {
        // Only the toolbar's logging indicator may be stale; nothing the user did failed.
        frontendWarn("terminal_view", `session logging status sync failed: ${errorMessage(err)}`);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSessionId]);
  useSessionLogWatch();

  const isActiveSessionLogging = activeSessionId ? loggingSessions.has(activeSessionId) : false;
  // The active session's transcript, so the chip names its file and a failure (#8816, #8817).
  const activeTranscript = useSessionLoggingStore((s) =>
    activeSessionId ? (s.info.get(activeSessionId) ?? null) : null
  );

  const handleNewTerminal = () => {
    addLocalShellTab();
  };

  // Session output logging toggle (#1960): start/stop writing the active
  // terminal's output to a timestamped file on demand.
  const handleToggleLogging = async () => {
    const tab = getActiveTab(useAppStore.getState());
    if (!tab || tab.contentType !== "terminal" || !tab.sessionId) {
      // toast-policy: explains-outcome — nothing starts, and this says why
      toast.info("Focus a terminal to log its output");
      return;
    }
    const sid = tab.sessionId;
    if (loggingSessions.has(sid)) await stopSessionLogging(sid);
    else await startSessionLogging(sid, { tabId: tab.id, name: tab.title });
  };

  // The toggle-session-logging and run-automation shortcuts / palette entries
  // (#5779) reach this view's state through window events. The ref keeps the
  // listener on the latest handler, which closes over the logging set.
  const toggleLoggingRef = useRef(handleToggleLogging);
  toggleLoggingRef.current = handleToggleLogging;
  useEffect(() => {
    const onToggleLogging = () => void toggleLoggingRef.current();
    const onOpenPlayback = (e: Event) =>
      setRunDialog((e as CustomEvent<OpenRunPickerDetail | null>).detail ?? {});
    // The broadcast toggle asks for the scope rather than widening a custom one (#8734).
    const onOpenBroadcastScope = (e: Event) => {
      setBroadcastSourceTabId((e as CustomEvent<OpenBroadcastScopeDetail>).detail.sourceTabId);
      setBroadcastDialogOpen(true);
    };
    window.addEventListener(TOGGLE_SESSION_LOGGING_EVENT, onToggleLogging);
    window.addEventListener(OPEN_RUN_AUTOMATION_EVENT, onOpenPlayback);
    window.addEventListener(OPEN_BROADCAST_SCOPE_EVENT, onOpenBroadcastScope);
    return () => {
      window.removeEventListener(TOGGLE_SESSION_LOGGING_EVENT, onToggleLogging);
      window.removeEventListener(OPEN_RUN_AUTOMATION_EVENT, onOpenPlayback);
      window.removeEventListener(OPEN_BROADCAST_SCOPE_EVENT, onOpenBroadcastScope);
    };
  }, []);

  // Broadcast toggle (#1956): clicking opens the scope-selection dialog (All /
  // Current panel / Custom) rather than starting broadcast directly; a second
  // click while active stops it. The source is the active terminal tab.
  const handleToggleBroadcast = () => {
    if (broadcastActive) {
      stopBroadcast();
      return;
    }
    const source = getActiveTab(useAppStore.getState());
    if (!source || source.contentType !== "terminal") {
      // toast-policy: explains-outcome — nothing starts, and this says why
      toast.info("Focus a terminal to start broadcasting input");
      return;
    }
    requestBroadcastScope(source.id);
  };

  const handleSplitHorizontal = () => {
    splitActivePanel("horizontal");
  };

  const handleSplitVertical = () => {
    splitActivePanel("vertical");
  };

  const handleClosePanel = () => {
    if (!activePanelId || allLeaves.length <= 1) return;
    // Confirms first when the panel holds live sessions or unsaved editors,
    // so removing it never silently discards work.
    closePanelGuarded(activePanelId);
  };

  return (
    <TerminalPortalProvider>
      <TerminalCommandBridge />
      {LazyTestBridge && (
        <Suspense fallback={null}>
          <LazyTestBridge />
        </Suspense>
      )}
      <main className="terminal-view">
        <div className="terminal-view__toolbar">
          <TabGroupChips />
          {/* #5559 / #5756: the layout icons stay visible, each tooltip naming its
              shortcut; session and automation actions live in the "…" menu, and a
              running one shows as a chip beside the icons. #5849: "+" is the
              only plus on the toolbar, the split icons are split-square glyphs
              unlike the sidebar's panel glyph, and the sidebar toggle sits in
              its own group behind a divider and reports its state (aria-pressed). */}
          <div
            className="terminal-view__toolbar-actions"
            data-testid="terminal-view-toolbar-actions"
          >
            <div
              className="terminal-view__toolbar-group"
              role="group"
              aria-label="Layout"
              data-testid="terminal-view-toolbar-layout"
            >
              <NewTerminalSplitButton title={newTerminalTitle} onNewTerminal={handleNewTerminal} />
              <SplitPanelButton
                direction="horizontal"
                title={splitRightTitle}
                disabledReason={splitRightRefusal}
                onSplit={handleSplitHorizontal}
              />
              <SplitPanelButton
                direction="vertical"
                title={splitDownTitle}
                disabledReason={splitDownRefusal}
                onSplit={handleSplitVertical}
              />
              {allLeaves.length > 1 && (
                <Tooltip content={closePanelTitle} side="bottom">
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    icon={<X size={ICON_SIZE.md} />}
                    onClick={handleClosePanel}
                    aria-label={closePanelTitle}
                    data-icon="close-panel"
                    data-testid="terminal-view-close-panel"
                  />
                </Tooltip>
              )}
            </div>
            <span
              className="terminal-view__toolbar-separator"
              role="separator"
              aria-orientation="vertical"
              data-testid="terminal-view-toolbar-sidebar-separator"
            />
            <Tooltip content={sidebarToggleTip} side="bottom">
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                className={sidebarOn ? "terminal-view__toolbar-action--active" : undefined}
                icon={<PanelLeft size={ICON_SIZE.md} />}
                onClick={toggleSidebar}
                aria-label={sidebarToggleTitle}
                aria-pressed={sidebarOn}
                data-narrow={sidebarNarrow || undefined}
                data-icon="sidebar"
                data-testid="terminal-view-toggle-sidebar"
              />
            </Tooltip>
            <span
              className="terminal-view__toolbar-separator"
              role="separator"
              aria-orientation="vertical"
            />
            <TerminalToolbarMore
              onMergePanel={
                activePanelId && allLeaves.length > 1 ? () => mergePanel(activePanelId) : undefined
              }
              onEvenOutPanels={
                allLeaves.length > 1 ? () => requestEvenOutPanels(splitIds(rootPanel)) : undefined
              }
              onToggleMaximize={activeTabId ? toggleZoomActiveTab : undefined}
              maximized={maximized}
              broadcastActive={broadcastActive}
              broadcastLabel={broadcastChipLabel(
                broadcastRoles.roleOf(activeTabId),
                broadcastRoles.sourceTitle
              )}
              onToggleBroadcast={handleToggleBroadcast}
              loggingActive={isActiveSessionLogging}
              loggingTranscript={activeTranscript}
              onToggleLogging={() => void handleToggleLogging()}
              recordingLabel={recordingLabel}
              recording={recording !== null}
              onToggleRecording={toggleRecording}
              run={toolbarRun}
              onRunAutomation={() => setRunDialog({})}
              onStopRun={() =>
                toolbarRun &&
                stopRunningAutomation(
                  { cancelWorkflowRun, cancelMacroPlayback, cancelMacroPlaybackOnTab },
                  toolbarRun.stop
                )
              }
              serialTab={
                activeSerialSessionId && activeTabId
                  ? { id: activeTabId, sessionId: activeSerialSessionId }
                  : null
              }
              telnetTab={
                activeTelnetSessionId && activeTabId
                  ? { id: activeTabId, sessionId: activeTelnetSessionId }
                  : null
              }
            />
            {/* The hidden status bar's fallback (#9500): the missed count and the
                schedules, at the window's top-right corner. */}
            <HiddenStatusBarPill />
          </div>
        </div>
        <RecordingBar />
        <EditorAsideBar />
        <WaitingRunBar />
        <div className="terminal-view__content" role="region" aria-label="Terminal">
          <TerminalHost />
          <SplitView />
        </div>
      </main>
      <RunTargetsDialog
        open={runDialog !== null}
        automations={runItems}
        startOnActive={runDialog?.tabId !== undefined}
        pickTabIds={runDialog?.targetTabIds}
        emptyText="No automations yet. Record what you type in a terminal first."
        onOpenChange={(open) => {
          if (!open) setRunDialog(null);
        }}
        onRun={(id, targetTabIds, { parallel }) =>
          void runAutomation(id, { targetTabIds, parallel })
        }
      />
      <BroadcastScopeDialog
        open={broadcastDialogOpen}
        onOpenChange={setBroadcastDialogOpen}
        sourceTabId={broadcastSourceTabId}
      />
    </TerminalPortalProvider>
  );
}

/**
 * Renders ALL terminal instances across ALL tab groups in a stable location
 * in the React tree. Terminal components create imperative DOM elements that
 * are adopted by TerminalSlot components in panels — this prevents
 * unmount/remount when tabs move between panels or groups, preserving PTY
 * sessions and terminal content.
 *
 * Exported for the layout-scrollback regression suite
 * (`TerminalView.layout-scrollback.test.tsx`), which asserts this keyed list
 * never remounts a surviving terminal across a structural layout op — the
 * render-path guarantee that a tab's live xterm (and its scrollback) survives
 * split / move / merge / group ops.
 */
export function TerminalHost() {
  const rootPanel = useLayoutRenderTree();
  const tabGroups = useLayoutTabGroups();
  const activeTabGroupId = useActiveTabGroupId();

  const { allTabs, onScreenTabIds } = useMemo(() => {
    // Active group: use live rootPanel (always up-to-date)
    const activeTabs = getAllLeaves(rootPanel)
      .flatMap((leaf) => leaf.tabs)
      .filter((tab) => tab.contentType === "terminal");

    // Inactive groups: use saved rootPanel from tabGroups store
    const inactiveTabs = tabGroups
      .filter((g) => g.id !== activeTabGroupId)
      .flatMap((g) => getAllLeaves(g.rootPanel).flatMap((leaf) => leaf.tabs))
      .filter((tab) => tab.contentType === "terminal");

    // Only the active group's panel-active tabs are on screen; saved panels of
    // other groups keep `isActive` but must not hold a WebGL context (#4308).
    const onScreen = new Set(activeTabs.filter((tab) => tab.isActive).map((tab) => tab.id));
    // #4434: a tab held on an unconfirmed imported inline config must not
    // connect, so no Terminal (and no session) exists for it until confirmed.
    const tabs: TerminalTab[] = [...activeTabs, ...inactiveTabs].filter(
      (tab) => !tab.pendingImportedConnection
    );
    return { allTabs: tabs, onScreenTabIds: onScreen };
  }, [rootPanel, tabGroups, activeTabGroupId]);

  return (
    <>
      {allTabs.map((tab) => (
        <Terminal
          key={tab.id}
          tabId={tab.id}
          config={tab.config}
          isVisible={tab.isActive}
          isOnScreen={onScreenTabIds.has(tab.id)}
          existingSessionId={tab.sessionId}
          initialCommand={tab.initialCommand}
          persistentConnectionId={tab.persistentConnectionId}
          spawned={tab.spawned}
          replayScrollbackOnAttach={tab.pendingScrollbackReplay}
          title={getTabDisplayTitle(tab, allTabs)}
        />
      ))}
    </>
  );
}
