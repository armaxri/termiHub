import type { PanelNode, TerminalTab } from "@/types/terminal";
import { getAllLeaves } from "@/utils/panelTree";

/** A persistent session: its connection and the backend session it runs. */
export interface PersistentSessionRef {
  connectionId: string;
  sessionId: string | null;
}

/** What decides which persistent sessions are in view. */
export interface SessionsInViewInput {
  /** The tree of this window's active tab group: the only one on screen. */
  rootPanel: PanelNode;
  /** The tab the zoom overlay shows over every pane, if any. */
  zoomedTabId: string | null;
  /** The backend `session → window` map (#1900). */
  sessionOwners: Readonly<Record<string, string>>;
  /** This window's runtime label. */
  windowLabel: string;
  /**
   * Every tab of this window, across all its tab groups. Defaults to the
   * active group's tabs.
   */
  windowTabs?: readonly TerminalTab[];
  /** The persistent sessions to check against other windows. */
  sessions: readonly PersistentSessionRef[];
}

/** The tabs on screen in this window: the zoomed tab, or each pane's front tab. */
function tabsOnScreen(rootPanel: PanelNode, zoomedTabId: string | null): TerminalTab[] {
  const leaves = getAllLeaves(rootPanel);
  if (zoomedTabId) {
    for (const leaf of leaves) {
      const zoomed = leaf.tabs.find((tab) => tab.id === zoomedTabId);
      if (zoomed) return [zoomed];
    }
  }
  return leaves.flatMap((leaf) => leaf.tabs.filter((tab) => tab.id === leaf.activeTabId));
}

/**
 * The persistent connections with a tab in view (#7558), which the status bar's
 * "∞ N background sessions" chip leaves out.
 *
 * In this window a tab is in view when it is the front tab of a pane in the
 * active tab group, or the zoomed tab while the zoom overlay covers the panes.
 * A tab behind another tab, or in an inactive tab group, is not.
 *
 * Another window's tabs are not in this window's store. A session the backend
 * says another window owns is open there, and that window's own chip speaks
 * for it, so it counts as in view here. Like the transfer scoping (#1964), a
 * tab this window renders for the session wins over the ownership map.
 */
export function persistentConnectionsInView(input: SessionsInViewInput): Set<string> {
  const { rootPanel, zoomedTabId, sessionOwners, windowLabel, sessions } = input;
  const windowTabs = input.windowTabs ?? getAllLeaves(rootPanel).flatMap((leaf) => leaf.tabs);
  const inView = new Set<string>();
  for (const tab of tabsOnScreen(rootPanel, zoomedTabId)) {
    if (tab.persistentConnectionId) inView.add(tab.persistentConnectionId);
  }
  const renderedHere = new Set(
    windowTabs.map((tab) => tab.persistentConnectionId).filter((id): id is string => !!id)
  );
  for (const { connectionId, sessionId } of sessions) {
    if (!sessionId || renderedHere.has(connectionId)) continue;
    const owner = sessionOwners[sessionId];
    if (owner && owner !== windowLabel) inView.add(connectionId);
  }
  return inView;
}
