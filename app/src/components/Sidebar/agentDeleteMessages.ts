import { t, tf } from "@/i18n/catalog";
import type { RemoteAgentDefinition } from "@/types/connection";
import type { AgentShutdownImpact } from "./agentShutdown";

/** What deleting an agent leaves running on its host, counted while connected. */
export type AgentDeleteImpact = Pick<
  AgentShutdownImpact,
  "backgroundSessions" | "tunnels" | "services"
>;

/** "1 background session" / "2 services". */
function count(n: number, one: string, other: string): string {
  return `${n} ${n === 1 ? one : other}`;
}

/** Whether anything the agent runs keeps running after a plain delete. */
export function agentDeleteLeavesRunning(impact: AgentDeleteImpact | null): boolean {
  return impact !== null && impact.backgroundSessions + impact.tunnels + impact.services > 0;
}

/** The delete confirm's title: "Delete agent “Build Box”?". */
export function remoteAgentDeleteTitle(agent: Pick<RemoteAgentDefinition, "name">): string {
  return tf("agent.delete.title", { agent: agent.name });
}

/**
 * Confirmation message for deleting a saved remote agent (#5158, #7124). It says
 * what stays on the host: background sessions and services keep running there,
 * out of termiHub's reach, and the agent stays installed. While the agent is
 * connected `impact` counts them (tunnels count as services, as in the Services
 * view); a disconnected agent cannot be asked, so `impact` is null. Deleting a
 * connected agent also disconnects it, so the message says so.
 */
export function remoteAgentDeleteMessage(
  agent: Pick<RemoteAgentDefinition, "connectionState" | "config">,
  impact: AgentDeleteImpact | null = null
): string {
  const host = agent.config.host;
  const parts: string[] = [];
  if (agent.connectionState === "disconnected" || impact === null) {
    parts.push(tf("agent.delete.keeps.unknown", { host }));
  } else if (!agentDeleteLeavesRunning(impact)) {
    parts.push(tf("agent.delete.keeps.nothing", { host }));
  } else {
    const services = impact.tunnels + impact.services;
    const what = [
      impact.backgroundSessions > 0
        ? count(impact.backgroundSessions, "background session", "background sessions")
        : null,
      services > 0 ? count(services, "service", "services") : null,
    ].filter((x): x is string => x !== null);
    const single = impact.backgroundSessions + services === 1;
    parts.push(
      tf(single ? "agent.delete.keeps.one" : "agent.delete.keeps", {
        what: what.join(" and "),
        host,
      })
    );
  }
  if (agent.connectionState !== "disconnected") parts.push(t("agent.delete.connected"));
  if (agent.connectionState !== "disconnected" && agentDeleteLeavesRunning(impact)) {
    parts.push(t("agent.delete.stopFirst"));
  }
  parts.push(t("agent.delete.undo"));
  return parts.join(" ");
}

/**
 * Confirmation message for deleting a folder on a remote agent (#5158). The
 * agent moves the folder's connections to its top level.
 */
export function agentFolderDeleteMessage(name: string, connectionCount: number): string {
  const base = `Delete folder “${name}” on this agent?`;
  if (connectionCount === 0) return base;
  const noun = connectionCount === 1 ? "connection" : "connections";
  return `${base} Its ${connectionCount} ${noun} will move to the agent's top level.`;
}
