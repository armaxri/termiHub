import { useAppStore } from "@/store/appStore";
import { requestRemoteAgentReveal } from "./remoteAgentReveal";
import { revealSidebarView } from "@/services/sidebarFocus";

/**
 * Show the Connections view and reveal the agent's row (expand Remote agents,
 * scroll to it). A Connections view that already shows stays open.
 */
export function showRemoteAgent(agentId: string): void {
  const { layoutConfig, updateLayoutConfig } = useAppStore.getState();
  if (!layoutConfig.sidebarVisible) updateLayoutConfig({ sidebarVisible: true });
  revealSidebarView("connections");
  requestRemoteAgentReveal(agentId);
}
