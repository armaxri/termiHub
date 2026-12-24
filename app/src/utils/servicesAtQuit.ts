/**
 * What quitting does to the services (#6028, slice 11, question 2): they stop, on
 * this computer and on agents. termiHub asks only when one of them has
 * connections open right now.
 */
import type { RemoteAgentDefinition } from "@/types/connection";
import type { EmbeddedServerConfig, ServerState } from "@/types/embeddedServer";
import type { TunnelConfig, TunnelState } from "@/types/tunnel";
import type { WindowCloseService } from "@/types/window";
import { hostChoice } from "@/utils/hostChoice";
import { countOf } from "@/utils/joinWords";
import { isServiceActive, serverServiceState, tunnelServiceState } from "@/utils/serviceState";
import { isCompanion } from "@/utils/tunnelChain";

export interface ServicesAtQuitInput {
  tunnels: readonly TunnelConfig[];
  tunnelStates: Readonly<Record<string, TunnelState>>;
  servers: readonly EmbeddedServerConfig[];
  serverStates: Readonly<Record<string, ServerState>>;
  agents: readonly RemoteAgentDefinition[];
}

/**
 * The services that run, with what is open on each, the ones in use first;
 * none when nothing is open.
 */
export function servicesAtQuit(input: ServicesAtQuitInput): WindowCloseService[] {
  const agentOf = (host: TunnelConfig["host"]) => {
    const choice = hostChoice(host);
    if (choice.kind !== "agent") return {};
    const name = input.agents.find((agent) => agent.id === choice.agentId)?.name;
    return { agent: name ?? choice.agentId };
  };
  const rows: WindowCloseService[] = [
    ...input.tunnels.flatMap((tunnel): WindowCloseService[] => {
      const state = input.tunnelStates[tunnel.id];
      if (!isServiceActive(tunnelServiceState(state?.status))) return [];
      const open = state?.stats.activeConnections ?? 0;
      return [
        {
          key: tunnel.id,
          name: tunnel.name,
          ...(tunnel.tunnelType?.type ? { type: tunnel.tunnelType.type } : {}),
          ...(isCompanion(tunnel) ? { hop: true } : {}),
          open,
          ...agentOf(tunnel.host),
        },
      ];
    }),
    ...input.servers.flatMap((server): WindowCloseService[] => {
      const state = input.serverStates[server.id];
      if (!isServiceActive(serverServiceState(state?.status))) return [];
      const open = state?.stats.activeConnections ?? 0;
      return [
        {
          key: server.id,
          name: server.name,
          type: server.serverType,
          open,
          ...agentOf(server.host),
        },
      ];
    }),
  ];
  if (!rows.some((row) => row.open > 0)) return [];
  // What quitting cuts off comes first (#8420): the ones someone uses now.
  // Array.prototype.sort is stable, so the rest keep their order.
  return rows.sort((a, b) => Number(b.open > 0) - Number(a.open > 0));
}

/**
 * "3 services will be stopped, and 2 connections to them will be cut off." The
 * one line that says what quitting does to them, so their rows do not repeat it
 * (#8502).
 */
export function servicesAtQuitSentence(services: readonly WindowCloseService[]): string {
  const open = services.reduce((sum, row) => sum + row.open, 0);
  const stop = `${countOf(services.length, "service")} will be stopped`;
  if (open === 0) return `${stop}.`;
  const them = services.length === 1 ? "it" : "them";
  return `${stop}, and ${countOf(open, "connection")} to ${them} will be cut off.`;
}
