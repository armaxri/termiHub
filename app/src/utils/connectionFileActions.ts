/**
 * The files entry points of a saved connection (#7099): "Browse files" and
 * "Open transfer view" on a connection's menu, the File browser's empty
 * state and the command palette all read this one module, so a connection
 * offers files in each place or in none.
 *
 * Both actions reuse an open tab of the connection when there is one, and
 * otherwise connect through the caller's connect flow (the sidebar's guarded
 * connect, which asks before a plain-FTP connection opens) and act on the tab
 * it opens.
 */
import type { ConnectionTypeInfo } from "@/services/api";
import { getComposedLayout, useAppStore } from "@/store/appStore";
import { currentSettingsView } from "@/store/settingsBridge";
import { currentTransfersView } from "@/store/transfersBridge";
import type { SavedConnection } from "@/types/connection";
import type { TerminalTab } from "@/types/terminal";
import { agentFeatureEnabled, type AgentFeatureSource } from "@/utils/agentFeatures";
import { findAgentConnectionType } from "@/utils/agentSessionType";
import { isAgentTunnelledGraphicalType } from "@/utils/agentGraphicalTunnel";
import { resolveFeatureEnabled } from "@/utils/featureFlags";
import { findLeafByTab, getAllLeaves } from "@/utils/panelTree";
import { showSidebarView } from "@/services/sidebarFocus";
import { toast } from "@/components/ui";

/** Types that browse this computer's disk: they have no remote pane to pair (#3558). */
const LOCAL_TYPES = new Set(["local", "wsl"]);

/** How many saved connections the File browser's empty state offers (#7099). */
export const EMPTY_STATE_CONNECTION_LIMIT = 3;

/** What a saved connection's menu offers for files. */
export interface ConnectionFileActions {
  /** "Browse files": the File browser shows the connection's session. */
  browse: boolean;
  /** "Open transfer view": the dual-pane view pairs this computer with it. */
  transfer: boolean;
}

const NO_FILE_ACTIONS: ConnectionFileActions = { browse: false, transfer: false };

/**
 * What a saved connection of `typeId` offers for files: nothing unless its
 * type has the `fileBrowser` capability and browsing is not turned off for it
 * (its own override, else the global setting). A local shell or WSL browses
 * this computer, so it has no transfer view to pair.
 */
export function connectionFileActions(
  typeId: string,
  config: SavedConnection["config"] | undefined,
  types: readonly Pick<ConnectionTypeInfo, "typeId" | "capabilities">[],
  globalFileBrowserEnabled: boolean
): ConnectionFileActions {
  const caps = types.find((t) => t.typeId === typeId)?.capabilities;
  if (!caps?.fileBrowser) return NO_FILE_ACTIONS;
  if (!resolveFeatureEnabled(config, "enableFileBrowser", globalFileBrowserEnabled)) {
    return NO_FILE_ACTIONS;
  }
  return { browse: true, transfer: !LOCAL_TYPES.has(typeId) };
}

/**
 * What a connection saved on an agent offers for files: its session type, in
 * the agent's own registry, must browse files, and the agent's own File
 * browser switch must be on (#9472). A VNC or RDP definition opens a
 * remote-desktop tab on this computer, never a file session.
 */
export function agentDefinitionFileActions(
  sessionType: string,
  agentTypes: ConnectionTypeInfo[],
  globalFileBrowserEnabled: boolean,
  agent?: AgentFeatureSource | null
): ConnectionFileActions {
  if (
    !globalFileBrowserEnabled ||
    !agentFeatureEnabled(agent, "fileBrowser") ||
    isAgentTunnelledGraphicalType(sessionType)
  ) {
    return NO_FILE_ACTIONS;
  }
  const fileBrowser = findAgentConnectionType(agentTypes, sessionType)?.capabilities.fileBrowser;
  return fileBrowser ? { browse: true, transfer: true } : NO_FILE_ACTIONS;
}

/** The saved connections that offer "Browse files", in the given order. */
export function fileCapableConnections(
  connections: readonly SavedConnection[],
  types: readonly Pick<ConnectionTypeInfo, "typeId" | "capabilities">[],
  globalFileBrowserEnabled: boolean
): SavedConnection[] {
  return connections.filter(
    (c) => connectionFileActions(c.config.type, c.config, types, globalFileBrowserEnabled).browse
  );
}

/** Whether `tab` is a live session tab (terminal or browser-only) of something. */
function isSessionTab(tab: TerminalTab): boolean {
  return tab.contentType === "terminal" || tab.contentType === "file-browser";
}

/**
 * The open tab, in this window's active tab group, that `matches` picks: the
 * active one first, then the first in panel order. `null` when none matches.
 */
function findOpenTab(matches: (tab: TerminalTab) => boolean): TerminalTab | null {
  const { rootPanel } = getComposedLayout(useAppStore.getState());
  const tabs = getAllLeaves(rootPanel)
    .flatMap((leaf) => leaf.tabs)
    .filter((tab) => isSessionTab(tab) && matches(tab));
  return tabs.find((tab) => tab.isActive) ?? tabs[0] ?? null;
}

/** The open tab of saved connection `connectionId`, or `null`. */
export function openTabOfConnection(connectionId: string): TerminalTab | null {
  if (!connectionId) return null;
  return findOpenTab((tab) => tab.connectionId === connectionId);
}

/** The open tab of definition `definitionId` saved on agent `agentId`, or `null`. */
export function openTabOfAgentDefinition(
  agentId: string,
  definitionId: string
): TerminalTab | null {
  return findOpenTab((tab) => {
    if (tab.connectionType !== "remote-session") return false;
    const config = tab.config.config as Record<string, unknown>;
    return config.agentId === agentId && config.definitionId === definitionId;
  });
}

/**
 * Opens a tab of the connection and hands its id to `then`; nothing is handed
 * on when the user cancels a prompt or the connect is refused.
 */
export type OpenConnectionTab = (then: (tabId: string) => void) => void;

/** Bring `tab` to the front of its panel. */
function showTab(tab: TerminalTab): void {
  useAppStore.getState().setActiveTab(tab.id, tab.panelId);
}

/**
 * "Browse files" (#7099): show the File browser, then bring the connection's
 * tab to the front, opening one when it has none. The browser follows the
 * active tab, so it lists that session's files once it is up.
 */
export function browseFilesOf(existing: TerminalTab | null, open: OpenConnectionTab): void {
  useAppStore.getState().setSidebarView("files");
  if (existing) showTab(existing);
  else open(() => {});
}

/**
 * Open the File browser on the session of open tab `tabId` (#4078, #9597):
 * bring the tab to the front, since the browser follows the active tab, then
 * show the File browser and move focus into it. A browser that already shows
 * stays open. The next step of a tab with no terminal of its own: a
 * files-only SSH session or a terminal-less connection such as FTP.
 */
export function showFilesOfTab(tabId: string): void {
  const state = useAppStore.getState();
  const { rootPanel, activePanelId } = getComposedLayout(state);
  const leaf = findLeafByTab(rootPanel, tabId);
  if (leaf && (leaf.activeTabId !== tabId || activePanelId !== leaf.id)) {
    state.setActiveTab(tabId, leaf.id);
  }
  showSidebarView("files");
}

/**
 * The transfer view paired with open tab `tabId`'s session (#9597): the tab's
 * own "Open transfer view", for a tab already connected.
 */
export function openTransferViewOfTab(tabId: string): void {
  useAppStore.getState().openTransferViewTab({ remoteTabId: tabId });
}

/**
 * "Open transfer view" (#7099): the dual-pane view with this connection's
 * session in its remote pane, opening a tab first when it has none. The pane
 * waits for the session while it connects.
 */
export function openTransferViewOf(existing: TerminalTab | null, open: OpenConnectionTab): void {
  if (existing) openTransferViewOfTab(existing.id);
  else open(openTransferViewOfTab);
}

/**
 * The palette's "Open transfer view…": the active tab's session in the remote
 * pane when it can back one, else the view's own picker chooses.
 */
export function openTransferViewForActiveTab(): void {
  const state = useAppStore.getState();
  const { rootPanel, activePanelId } = getComposedLayout(state);
  const leaf = getAllLeaves(rootPanel).find((l) => l.id === activePanelId);
  const active = leaf?.tabs.find((t) => t.id === leaf.activeTabId) ?? null;
  const pairable =
    active !== null &&
    isSessionTab(active) &&
    active.sessionId !== null &&
    !LOCAL_TYPES.has(active.connectionType);
  state.openTransferViewTab({ remoteTabId: pairable ? active.id : null });
}

/** The palette's "Show transfers": the docked Transfers panel, or say it is empty. */
export function showTransfers(): void {
  const { queue } = currentTransfersView();
  if (Object.keys(queue).length === 0) {
    // toast-policy: explains-outcome — an empty Transfers panel has nothing to show
    toast.info("No transfers yet. Uploads and downloads are listed here while they run.");
    return;
  }
  useAppStore.getState().setTransferQueueMinimized(false);
}

/** The global "File browser" setting, read once. */
export function globalFileBrowserEnabled(): boolean {
  return currentSettingsView().fileBrowserEnabled;
}
