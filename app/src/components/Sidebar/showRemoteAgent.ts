import { useAppStore } from "@/store/appStore";
import { sidebarShown } from "@/store/slices/uiChromeSlice";
import { requestRemoteAgentReveal } from "./remoteAgentReveal";

/**
 * Show the Connections view and reveal the agent's row (expand Remote agents,
 * scroll to it). Selecting the view that already shows would close the
 * sidebar, so that case leaves it alone.
 */
export function showRemoteAgent(agentId: string): void {
  const { sidebarView, layoutConfig, setSidebarView, updateLayoutConfig } = useAppStore.getState();
  const sidebarHidden = !sidebarShown(useAppStore.getState());
  if (!layoutConfig.sidebarVisible) updateLayoutConfig({ sidebarVisible: true });
  if (sidebarView !== "connections" || sidebarHidden) setSidebarView("connections");
  requestRemoteAgentReveal(agentId);
}
