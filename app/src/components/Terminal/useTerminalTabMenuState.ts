import { useAppStore } from "@/store/appStore";
import { useProjectedWorkflowRun } from "@/store/useProjectedWorkflowRun";
import { openRunPicker } from "@/services/contextCommands";
import type { TerminalTab } from "@/types/terminal";
import { runningAutomationOnTab } from "@/utils/automationTabBadge";
import { deriveTabStatus, remoteDesktopTabStatus } from "@/utils/tabStatus";
import { remoteDesktopControls } from "@/services/remoteDesktopSessionControls";
import { tabHoldsSession } from "@/utils/tabLiveSession";
import {
  runSessionMenuActionWith,
  sessionMenuActionFor,
  type SessionMenuAction,
} from "./terminalTabMenuItems";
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
 * The session state of one tab for the in-terminal and maximized-title menus
 * (#7928), from the same maps the tab's status mark derives from: a
 * terminal's session-lifecycle maps, a remote desktop's reported state
 * (#9542). Mount it only while the menu is open: it subscribes to them.
 */
export function useTerminalTabMenuState(
  tab: Pick<TerminalTab, "id" | "contentType" | "config" | "persistentConnectionId">
): TerminalTabMenuState {
  const { maps } = useTerminalTabStatusMaps();
  const macroPlayback = useAppStore((s) => s.macroPlayback);
  const { workflowRuns } = useProjectedWorkflowRun();
  const remoteDesktopState = useAppStore((s) =>
    tab.contentType === "remote-desktop" ? s.remoteDesktopStates[tab.id] : undefined
  );
  const status =
    tab.contentType === "remote-desktop"
      ? remoteDesktopTabStatus(remoteDesktopState)
      : deriveTabStatus(maps, tab.id);
  return {
    sessionAction: sessionMenuActionFor(tab, status, !!maps.terminalSessionLost?.[tab.id]),
    liveSession: tabHoldsSession(tab, {
      ...maps,
      remoteDesktopStates: { [tab.id]: remoteDesktopState },
    }),
    automationRunning: runningAutomationOnTab(macroPlayback, workflowRuns, tab.id) !== null,
  };
}

/**
 * Run a session menu action (#7928) through the same store actions as the
 * session-end strip: Reconnect and Restart start the session again
 * (`reconnectTerminal`), Start new shell replaces a lost one
 * (`startFreshShellForTab`, #2512). A remote desktop's Reconnect runs its
 * overlay's Reconnect (#9542).
 */
export function runSessionMenuAction(tabId: string, action: SessionMenuAction): void {
  const remoteDesktop = remoteDesktopControls(tabId);
  if (remoteDesktop) {
    remoteDesktop.reconnect();
    return;
  }
  runSessionMenuActionWith(useAppStore.getState(), tabId, action);
}

/**
 * The tab menus' Disconnect / End session (#7077): a terminal's
 * `disconnectTerminal`, a remote desktop's toolbar Disconnect (#9542).
 */
export function disconnectTab(tabId: string): void {
  const remoteDesktop = remoteDesktopControls(tabId);
  if (remoteDesktop) remoteDesktop.disconnect();
  else useAppStore.getState().disconnectTerminal(tabId);
}

/** Open the run picker aimed at this terminal (#7159), which is made active first. */
export function runAutomationIntoTab(tabId: string, panelId: string): void {
  useAppStore.getState().setActiveTab(tabId, panelId);
  openRunPicker(undefined, tabId);
}
