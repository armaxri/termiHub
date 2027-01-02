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
import { showRemoteAgent } from "./showRemoteAgent";
import { connectionVerb } from "@/utils/connectionStateCopy";
import { requestAgentRowAction } from "./AgentNode/agentRowRequest";
import { agentRowPresentation } from "./AgentNode/agentRowPresentation";

export { showRemoteAgent };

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
 * toast decides, #6248). {@link outcomeSurfaceShowing} reads it too (#9169).
 */
export function connectionsViewShowing(): boolean {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return false;
  const state = useAppStore.getState();
  return (
    state.layoutConfig.sidebarVisible && state.sidebarView === "connections" && sidebarShown(state)
  );
}

/** The nearest ancestor of `el` that scrolls its content vertically, if any. */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === "auto" || overflow === "scroll") return node;
  }
  return null;
}

/**
 * Whether an agent's row is on screen (#10133): the Connections view shows
 * ({@link connectionsViewShowing}), the row is rendered (Remote agents and its
 * folder are expanded, no filter hides it), and its list has not scrolled it
 * out of sight. While it is, the row's reason line says how its connect went
 * and a toast would say it twice, the rule of #9169.
 */
export function agentRowShowing(agentId: string): boolean {
  if (!connectionsViewShowing()) return false;
  if (typeof document === "undefined") return true;
  const header = Array.from(document.querySelectorAll<HTMLElement>("[data-testid]")).find(
    (el) => el.getAttribute("data-testid") === `agent-header-${agentId}`
  );
  if (!header) return false;
  const list = scrollParent(header);
  if (!list) return true;
  const view = list.getBoundingClientRect();
  // A list not laid out (no height) cannot tell: the row counts as shown.
  if (view.height === 0) return true;
  const row = header.getBoundingClientRect();
  return row.bottom > view.top && row.top < view.bottom;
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
 * it with Reconnect, the step that usually helps, and the link "Show agent"
 * (#9167). A new connect clears the mark and the toast; a user Disconnect or
 * Shutdown never toasts.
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
      label: connectionVerb("reconnect"),
      // The row, shown, runs its own Reconnect, the header's deed: the user
      // sees it connect there, with any prompt it asks (#8516).
      onClick: () => requestAgentRowAction(f.agentId, "reconnect"),
      testId: "agent-lost-reconnect",
    },
    link: {
      label: t("agent.lost.show"),
      onClick: () => showRemoteAgent(f.agentId),
      testId: "agent-lost-show",
    },
    testId: "agent-lost-toast",
  });
}
