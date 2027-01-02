import { t, tf } from "@/i18n/catalog";
import type { RemoteAgentDefinition } from "@/types/connection";
import { deleteMessage } from "@/utils/deleteWording";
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
 * The sentence on the connections saved on the agent (#10132): they live on
 * its host, so they stay there and come back if the same agent is added
 * again. `count` is how many it has, counted while connected; `null` when it
 * cannot be asked. Nothing to say for a counted agent with none.
 */
function savedConnectionsSentence(
  agent: Pick<RemoteAgentDefinition, "connectionState">,
  host: string,
  count: number | null
): string | null {
  if (agent.connectionState === "disconnected" || count === null) {
    return tf("agent.delete.saved.unknown", { host });
  }
  if (count === 0) return null;
  if (count === 1) return tf("agent.delete.saved.one", { host });
  return tf("agent.delete.saved", { count, host });
}

/**
 * What the delete confirm says about deleting a saved remote agent (#5158,
 * #7124, #10132), as sentences without the undo one. It says what stays on
 * the host: background sessions and services keep running there, out of
 * termiHub's reach, the agent stays installed, and the connections saved on
 * it stay there too. While the agent is connected `impact` counts what runs
 * (tunnels count as services, as in the Services view) and `savedConnections`
 * counts its saved connections; a disconnected agent cannot be asked, so both
 * are null. Deleting a connected agent also disconnects it, so it says so.
 */
export function remoteAgentDeleteDetails(
  agent: Pick<RemoteAgentDefinition, "connectionState" | "config">,
  impact: AgentDeleteImpact | null = null,
  savedConnections: number | null = null
): string[] {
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
  const saved = savedConnectionsSentence(agent, host, savedConnections);
  if (saved) parts.push(saved);
  if (agent.connectionState !== "disconnected") parts.push(t("agent.delete.connected"));
  if (agent.connectionState !== "disconnected" && agentDeleteLeavesRunning(impact)) {
    parts.push(t("agent.delete.stopFirst"));
  }
  return parts;
}

/**
 * The whole confirm message: {@link remoteAgentDeleteDetails}, then that the
 * delete can be undone (#10132), as every saved-item delete says.
 */
export function remoteAgentDeleteMessage(
  agent: Pick<RemoteAgentDefinition, "connectionState" | "config">,
  impact: AgentDeleteImpact | null = null,
  savedConnections: number | null = null
): string {
  return deleteMessage(remoteAgentDeleteDetails(agent, impact, savedConnections), true);
}
