/**
 * Whether the surface that carries an agent outcome is on screen (#9169).
 *
 * A failed setup and a refused update each have a surface that says what
 * happened and offers the next step: the setup tab's strip (and, since #9168,
 * the agent row's "Setup failed" line), and the update strip under the agent's
 * row. While that surface shows, a toast would only repeat its words and its
 * button, so the toast stays quiet; it speaks when the surface is off screen,
 * as the lost-agent toast does (#7128).
 */
import { useAppStore } from "@/store/appStore";
import { useAgentSetupStatus } from "@/store/agentSetupStatus";
import { currentAgentsView } from "@/store/agentsBridge";
import { getComposedLayout } from "@/store/layoutHelpers";
import { findLeafByTab } from "@/utils/panelTree";
import { connectionsViewShowing } from "./agentAttention";

/**
 * The outcome surfaces:
 * - `setup` — a failed setup: the agent's setup tab shows its failed strip,
 *   or the agent's row in the Connections view says "Setup failed";
 * - `update` — a refused update: the agent's row in the Connections view
 *   shows the update strip in its refused state.
 */
export type OutcomeSurface = "setup" | "update";

/** Whether this window is hidden: then nothing in it is on screen. */
function windowHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

/**
 * Whether tab `tabId` is on screen: the active tab of its panel, and, while a
 * panel is maximized, the maximized one.
 */
function tabShowing(tabId: string): boolean {
  const state = useAppStore.getState();
  if (state.zoomedTabId !== null) return state.zoomedTabId === tabId;
  const leaf = findLeafByTab(getComposedLayout(state).rootPanel, tabId);
  return leaf?.activeTabId === tabId;
}

/** Whether the agent's failed setup is on screen, in its setup tab or its row. */
function setupFailureShowing(agentId: string): boolean {
  const { phases, tabs } = useAgentSetupStatus.getState();
  if (phases[agentId] === "failed" && connectionsViewShowing()) return true;
  return Object.entries(tabs).some(
    ([tabId, tab]) => tab.agentId === agentId && tab.progress.kind === "failed" && tabShowing(tabId)
  );
}

/**
 * Whether the agent's update strip shows its refusal: the agent is connected
 * (the strip shows only then), its staged update is not dismissed, and the
 * refusal is of the version the strip offers.
 */
function updateRefusalShowing(agentId: string): boolean {
  if (!connectionsViewShowing()) return false;
  const agent = currentAgentsView()?.remoteAgents.find((a) => a.id === agentId);
  if (agent?.connectionState !== "connected") return false;
  const state = useAppStore.getState();
  const update = state.agentUpdates[agentId];
  if (!update?.staged || state.agentUpdatesDismissed[agentId]) return false;
  return state.agentUpdatesRefused[agentId]?.version === update.availableVersion;
}

/**
 * Whether the surface carrying `agentId`'s `surface` outcome is on screen in
 * this window, so a toast would say it twice (#9169).
 */
export function outcomeSurfaceShowing(surface: OutcomeSurface, agentId: string): boolean {
  if (windowHidden()) return false;
  return surface === "setup" ? setupFailureShowing(agentId) : updateRefusalShowing(agentId);
}
