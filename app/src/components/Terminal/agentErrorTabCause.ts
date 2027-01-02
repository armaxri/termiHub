/**
 * Why an agent's placeholder tab (#9386) shows no session, read live from the
 * agent: still connecting, the agent gone, the agent connected without the
 * tab's connection, or the agent not connected and why. The tab's failure
 * screen, its tab mark and its tooltip all say it from here, in the agent
 * row's words ({@link agentFailureReason}).
 */
import type { AgentsView } from "@/store/agentsBridge";
import type { AgentListLoad } from "@/store/agentListLoad";
import type { AgentErrorMeta } from "@/types/terminal";
import type { TabStatus } from "@/utils/tabStatus";
import { classifyAgentError, type ClassifiedAgentError } from "@/utils/classifyAgentError";
import { connectionStateHeading } from "@/utils/connectionStateCopy";
import { quoteName } from "@/utils/joinWords";
import { agentFailureReason } from "@/components/Sidebar/agentFailureReason";
import { restingConnectHeading, restingConnectPhase } from "./ConnectFailure";

/** Why the placeholder tab shows no session. */
export type AgentErrorTabCause =
  /** The agent is connecting, or connected and its list is on its way. */
  | { kind: "connecting" }
  /** The agent is no longer in the agent list. */
  | { kind: "agent-missing" }
  /** The agent is connected but has no connection with the tab's id. */
  | { kind: "definition-missing" }
  /** The agent is not connected; `error` is why its last connect failed. */
  | { kind: "not-connected"; error: ClassifiedAgentError | null };

/**
 * The cause for `meta` in `view`. `listLoad` is the agent's saved-connection
 * list state (a list on its way is no missing connection); `lastAttempt` is the
 * tab's own failed attempt, newer than the agent's stored `lastError`.
 */
export function agentErrorTabCause(
  meta: Pick<AgentErrorMeta, "agentId" | "definitionId">,
  view: Pick<AgentsView, "remoteAgents"> & Partial<Pick<AgentsView, "agentDefinitions">>,
  listLoad?: AgentListLoad,
  lastAttempt?: ClassifiedAgentError | null
): AgentErrorTabCause {
  const agent = view.remoteAgents.find((a) => a.id === meta.agentId);
  if (!agent) return { kind: "agent-missing" };
  const state = agent.connectionState;
  if (state === "connecting" || state === "reconnecting") return { kind: "connecting" };
  if (state === "connected") {
    const defs = view.agentDefinitions?.[meta.agentId] ?? [];
    // A connection that is there turns the tab live at once (the resolver).
    if (defs.some((d) => d.id === meta.definitionId) || listLoad === "loading") {
      return { kind: "connecting" };
    }
    return { kind: "definition-missing" };
  }
  // Worded by how the agent signs in, as its row words it (#10131).
  const error =
    lastAttempt ?? (agent.lastError ? classifyAgentError(agent.lastError, agent.config) : null);
  return { kind: "not-connected", error };
}

/** The agent's host, as its row names it, or `""` when the agent is gone. */
export function agentHostOf(view: Pick<AgentsView, "remoteAgents">, agentId: string): string {
  return view.remoteAgents.find((a) => a.id === agentId)?.config.host ?? "";
}

/** The one sentence that says why, as the agent's row says it for a failed connect. */
export function agentErrorTabReason(
  cause: AgentErrorTabCause,
  meta: Pick<AgentErrorMeta, "agentName" | "definitionName">,
  host: string
): string {
  const agent = quoteName(meta.agentName);
  switch (cause.kind) {
    case "connecting":
      return `Connecting to ${agent}…`;
    case "agent-missing":
      return `Agent ${agent} was not found.`;
    case "definition-missing":
      return `Connection ${quoteName(meta.definitionName)} was not found on agent ${agent}.`;
    case "not-connected":
      return cause.error
        ? agentFailureReason(cause.error, host).text
        : `Agent ${agent} is not connected.`;
  }
}

/** The failure screen's heading for a resting cause. */
export function agentErrorTabHeading(cause: AgentErrorTabCause): string {
  switch (cause.kind) {
    case "connecting":
      return connectionStateHeading("connecting");
    case "agent-missing":
      return "Agent not found";
    case "definition-missing":
      return "Connection not found";
    case "not-connected": {
      if (!cause.error) return "Agent not connected";
      const { kind } = cause.error;
      return restingConnectHeading(restingConnectPhase(false, kind), kind, "ssh");
    }
  }
}

/** Whether connecting the agent again can bring the tab's session back. */
export function agentErrorTabCanRetry(cause: AgentErrorTabCause): boolean {
  return cause.kind === "not-connected";
}

/** The tab's mark: connecting while the agent connects, else failed (#9386). */
export function agentErrorTabStatus(cause: AgentErrorTabCause): TabStatus {
  return cause.kind === "connecting" ? "connecting" : "failed";
}

/** The mark's name and tooltip: the state, and for a failure why. */
export function agentErrorTabStatusLabel(
  cause: AgentErrorTabCause,
  meta: Pick<AgentErrorMeta, "agentName" | "definitionName">,
  host: string
): string {
  if (cause.kind === "connecting") return connectionStateHeading("connecting");
  return `${connectionStateHeading("failed")}. ${agentErrorTabReason(cause, meta, host)}`;
}
