import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { useAppStore } from "@/store/appStore";
import { sidebarShown } from "@/store/slices/uiChromeSlice";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { useAgentSetupStatus, type AgentSetupPhase } from "@/store/agentSetupStatus";
import type { RemoteAgentDefinition } from "@/types/connection";
import { agentsBadge, type CountAttention } from "@/utils/attention";
import { nextSeen } from "@/components/ServicesSidebar/servicesAttention";
import { toast } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import { isAgentNotInstalledError } from "./agentFailureReason";
import { requestRemoteAgentReveal } from "./remoteAgentReveal";
import { agentRowPresentation } from "./AgentNode/agentRowPresentation";

interface AgentFailures {
  /**
   * Agents that dropped while connected or reconnecting and stayed down, by id
   * (#7128). A reconnect that gave up also leaves `lastError` on the agent; a
   * drop with no error leaves only this mark.
   */
  dropped: string[];
  /** The failed agents the user already saw in the Connections view. */
  seen: string[];
  setSeen: (seen: string[]) => void;
}

/**
 * Remote agents whose connection failed (#7128): what the status-bar chip, the
 * Connections badge and the lost-agent toast say, outside the agent's own row.
 */
export const useAgentFailures = create<AgentFailures>((set) => ({
  dropped: [],
  seen: [],
  setSeen: (seen) => set({ seen }),
}));

/** Mark `agentId` as dropped: it went down without the user asking. */
function markAgentDropped(agentId: string): void {
  const { dropped } = useAgentFailures.getState();
  if (!dropped.includes(agentId)) useAgentFailures.setState({ dropped: [...dropped, agentId] });
}

/** Forget a drop: the agent connects again, or the user ended it. */
function clearAgentDropped(agentId: string): void {
  const { dropped } = useAgentFailures.getState();
  if (dropped.includes(agentId)) {
    useAgentFailures.setState({ dropped: dropped.filter((id) => id !== agentId) });
  }
}

type AgentLike = Pick<RemoteAgentDefinition, "id" | "connectionState" | "lastError">;

/**
 * Whether the agent's row reads the red "Connection failed" because the
 * connection was lost: a reconnect that gave up (`lastError`) or a drop. Not
 * "Not connected", not "Agent not installed" (#8524) and not a setup's
 * "Installing…" or its outcome. Decided by the row's own model
 * ({@link agentRowPresentation}), so the chip and the row never disagree.
 */
export function isAgentFailed(
  agent: AgentLike,
  dropped: readonly string[],
  setupPhase?: AgentSetupPhase
): boolean {
  const failed = !!agent.lastError || dropped.includes(agent.id);
  const notInstalled = isAgentNotInstalledError(agent.lastError);
  return (
    agentRowPresentation(agent.connectionState, failed, notInstalled, setupPhase).tone ===
    "disconnected"
  );
}

/** The agents whose connection failed, in sidebar order. */
export function failedAgents<T extends AgentLike>(
  agents: readonly T[],
  dropped: readonly string[],
  setupPhases: Readonly<Record<string, AgentSetupPhase>> = {}
): T[] {
  return agents.filter((agent) => isAgentFailed(agent, dropped, setupPhases[agent.id]));
}

/** The remote agents whose connection failed, live. */
export function useFailedAgents(): RemoteAgentDefinition[] {
  const { remoteAgents } = useProjectedAgents();
  const dropped = useAgentFailures((s) => s.dropped);
  const setupPhases = useAgentSetupStatus((s) => s.phases);
  return useMemo(
    () => failedAgents(remoteAgents, dropped, setupPhases),
    [remoteAgents, dropped, setupPhases]
  );
}

/**
 * Whether this window shows the Connections view right now: the sidebar is
 * visible and open on it, and the window is not hidden (as a service's failure
 * toast decides, #6248).
 */
function connectionsViewShowing(): boolean {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return false;
  const state = useAppStore.getState();
  return (
    state.layoutConfig.sidebarVisible && state.sidebarView === "connections" && sidebarShown(state)
  );
}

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

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((key, i) => key === b[i]);

/**
 * The Connections activity-bar badge (#7128): the agents whose connection
 * failed that the user has not seen in the Connections view. It goes when they
 * connect again or the user opens the view, as the Services badge does (#7091).
 */
export function useAgentsAttention(): CountAttention | null {
  const failed = useFailedAgents();
  const viewing = useAppStore((s) => s.sidebarView === "connections" && sidebarShown(s));
  const seen = useAgentFailures((s) => s.seen);
  const setSeen = useAgentFailures((s) => s.setSeen);
  const ids = useMemo(() => failed.map((agent) => agent.id), [failed]);

  useEffect(() => {
    const next = nextSeen(ids, seen, viewing);
    if (!same(next, seen)) setSeen(next);
  }, [ids, seen, viewing, setSeen]);

  return useMemo(
    () => (viewing ? null : agentsBadge(ids.filter((id) => !seen.includes(id)).length)),
    [ids, seen, viewing]
  );
}

/** The id of an agent's lost-connection toast, so a recovery takes it down. */
export function agentLostToastId(agentId: string): string {
  return `agent-lost-${agentId}`;
}

/** What {@link noteAgentFailure} decides from. */
export interface AgentFailureTransition {
  agentId: string;
  name: string;
  previous: RemoteAgentDefinition["connectionState"] | undefined;
  next: RemoteAgentDefinition["connectionState"];
  error: string | undefined;
  userEnd: boolean;
  updatePending: boolean;
}

/**
 * Keep the off-row signs of a failed agent (#7128). An agent that was up or
 * reconnecting and went down without the user asking (a reconnect that gave up,
 * or a drop) is marked failed for the status-bar chip and the Connections
 * badge, and, when this window does not show Connections, a failure toast names
 * it with "Show agent". A new connect clears the mark and the toast; a user
 * Disconnect or Shutdown never toasts.
 */
export function noteAgentFailure(f: AgentFailureTransition): void {
  if (f.next === "connecting" || f.next === "connected") {
    clearAgentDropped(f.agentId);
    toast.dismiss(agentLostToastId(f.agentId));
    return;
  }
  if (f.next !== "disconnected") return;
  const lost = f.previous === "connected" || f.previous === "reconnecting";
  if (f.userEnd || !lost) {
    clearAgentDropped(f.agentId);
    return;
  }
  markAgentDropped(f.agentId);
  if (f.updatePending || connectionsViewShowing()) return;
  toast.failure({
    id: agentLostToastId(f.agentId),
    title: tf("agent.lost.title", { name: f.name }),
    reason: f.error,
    action: {
      label: t("agent.lost.show"),
      onClick: () => showRemoteAgent(f.agentId),
      testId: "agent-lost-show",
    },
    testId: "agent-lost-toast",
  });
}
