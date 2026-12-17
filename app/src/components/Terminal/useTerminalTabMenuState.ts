import { useAppStore } from "@/store/appStore";
import { useProjectedWorkflowRun } from "@/store/useProjectedWorkflowRun";
import { openRunPicker } from "@/services/contextCommands";
import type { TerminalTab } from "@/types/terminal";
import { runningAutomationOnTab } from "@/utils/automationTabBadge";
import { deriveTabStatus } from "@/utils/tabStatus";
import { tabHasLiveSession } from "@/utils/tabLiveSession";
import { sessionMenuActionFor, type SessionMenuAction } from "./terminalTabMenuItems";
import { useTerminalTabStatusMaps } from "./useTerminalTabStatusMaps";

/** What a terminal tab's menus need to know about its session (#7928). */
export interface TerminalTabMenuState {
  /** The action an ended, dropped or failed session offers; `null` while live. */
  sessionAction: SessionMenuAction | null;
  /** The tab holds a live session, so End session / Disconnect is offered. */
  liveSession: boolean;
  /** An automation types into the tab, so Run automation… is not offered. */
  automationRunning: boolean;
}

/**
 * The session state of one terminal tab for the in-terminal menu (#7928),
 * from the same maps the tab's status mark derives from. Mount it only while
 * the menu is open: it subscribes to the session-lifecycle maps.
 */
export function useTerminalTabMenuState(
  tab: Pick<TerminalTab, "id" | "contentType" | "config" | "persistentConnectionId">
): TerminalTabMenuState {
  const { maps } = useTerminalTabStatusMaps();
  const macroPlayback = useAppStore((s) => s.macroPlayback);
  const { workflowRuns } = useProjectedWorkflowRun();
  const status = deriveTabStatus(maps, tab.id);
  return {
    sessionAction: sessionMenuActionFor(tab, status, !!maps.terminalSessionLost?.[tab.id]),
    liveSession: tabHasLiveSession(tab, maps),
    automationRunning: runningAutomationOnTab(macroPlayback, workflowRuns, tab.id) !== null,
  };
}

/**
 * Run a session menu action (#7928) through the same store actions as the
 * session-end strip: Reconnect and Restart start the session again
 * (`reconnectTerminal`), Start new shell replaces a lost one
 * (`startFreshShellForTab`, #2512).
 */
export function runSessionMenuAction(tabId: string, action: SessionMenuAction): void {
  const state = useAppStore.getState();
  if (action === "new-shell") state.startFreshShellForTab(tabId);
  else state.reconnectTerminal(tabId);
}

/** Open the run picker aimed at this terminal (#7159), which is made active first. */
export function runAutomationIntoTab(tabId: string, panelId: string): void {
  useAppStore.getState().setActiveTab(tabId, panelId);
  openRunPicker(undefined, tabId);
}
