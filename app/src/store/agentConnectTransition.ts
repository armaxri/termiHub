/**
 * Whether an agent's "connected" event starts a new connect in this window
 * (#7483).
 *
 * The once-per-connect list refresh, and the row's "Loading connections…" line
 * with it (#7453), run on the transition into "connected". The region cannot tell
 * that transition: the backend folds the new status into the `agents` region
 * before it emits the `agent-state-change` event, and the two reach the window on
 * different channels, so the region often reads "connected" already when the
 * event lands. This keeps the last state each agent's events brought to this
 * window instead, so every connect path counts: the sidebar's Connect, the setup
 * strip's Connect, a favorite, a restore and an auto-reconnect alike.
 */

import type { RemoteAgentDefinition } from "@/types/connection";

type AgentConnectionState = RemoteAgentDefinition["connectionState"];

/** The last state an `agent-state-change` event brought, by agent id. */
const lastEventState = new Map<string, AgentConnectionState>();

/**
 * Record an agent's state event and say whether it is the transition into
 * "connected". `regionPrevious` is the region's state before this event: when
 * either it or this window's last event was not "connected", the agent just
 * connected. Only a repeat "connected" event, with both already "connected", is
 * not a new connect.
 */
export function takeAgentConnectTransition(
  agentId: string,
  next: AgentConnectionState,
  regionPrevious: AgentConnectionState | undefined
): boolean {
  const previousEvent = lastEventState.get(agentId);
  lastEventState.set(agentId, next);
  if (next !== "connected") return false;
  return previousEvent !== "connected" || regionPrevious !== "connected";
}

/** Forget every agent's last event (tests only). */
export function resetAgentConnectTransitionsForTest(): void {
  lastEventState.clear();
}
