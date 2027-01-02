import { useAppStore } from "@/store/appStore";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { revealSidebarView } from "@/services/sidebarFocus";
import type { BackgroundSessionRef } from "@/types/terminal";
import { connectionAncestorFolderIds, revealConnectionRow } from "@/utils/revealConnectionRow";
import { showRemoteAgent } from "./showRemoteAgent";

/**
 * Show where a background session lives in the sidebar (#10158): the agent's
 * row under Remote agents for a session on an agent, else the saved
 * connection's row. Opens the sidebar (in a narrow window, the drawer) when
 * it is closed.
 */
export function showBackgroundSession(session: BackgroundSessionRef): void {
  if (session.agentId) {
    showRemoteAgent(session.agentId);
    return;
  }
  const { layoutConfig, updateLayoutConfig } = useAppStore.getState();
  if (!layoutConfig.sidebarVisible) updateLayoutConfig({ sidebarVisible: true });
  revealSidebarView("connections");
  const { connections, folders } = currentConnectionsView();
  revealConnectionRow(
    session.connectionId,
    connectionAncestorFolderIds(session.connectionId, connections, folders)
  );
}
