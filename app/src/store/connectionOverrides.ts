/**
 * Which saved connections keep their own value for a terminal setting (#7894).
 *
 * A saved connection (local or hosted on a remote agent) can set its own font,
 * line height, scrollback, cursor, line ending and horizontal scrolling. Settings lists them
 * so a global change that does not reach those connections is not a surprise.
 */

import { useMemo } from "react";

import type { SavedConnection } from "@/types/connection";
import type { TerminalOptions } from "@/types/terminal";
import type { AgentsView } from "./agentsBridge";
import { useProjectedAgents } from "./useProjectedAgents";
import { useProjectedConnections } from "./useProjectedConnections";

/** The per-connection terminal options that override a global setting. */
export type ConnectionOverridableKey = keyof Pick<
  TerminalOptions,
  | "fontFamily"
  | "fontSize"
  | "lineHeight"
  | "scrollbackBuffer"
  | "cursorStyle"
  | "cursorBlink"
  | "lineEnding"
  | "horizontalScrolling"
>;

/** A connection that sets its own value for a terminal setting. */
export type ConnectionOverride =
  | { kind: "saved"; id: string; name: string }
  | { kind: "agent"; agentId: string; agentName: string; id: string; name: string };

/** Whether `options` set their own `key` (an empty font family means the global one). */
function overrides(options: TerminalOptions | undefined, key: ConnectionOverridableKey): boolean {
  const value = options?.[key];
  return value !== undefined && value !== null && value !== "";
}

/**
 * The saved connections, then the agent-hosted ones in agent order, that set
 * their own `key`.
 */
export function connectionsOverriding(
  key: ConnectionOverridableKey,
  connections: readonly SavedConnection[],
  agents: AgentsView
): ConnectionOverride[] {
  const result: ConnectionOverride[] = connections
    .filter((c) => overrides(c.terminalOptions, key))
    .map((c) => ({ kind: "saved", id: c.id, name: c.name }));
  for (const agent of agents.remoteAgents) {
    for (const d of agents.agentDefinitions[agent.id] ?? []) {
      if (overrides(d.terminalOptions, key)) {
        result.push({
          kind: "agent",
          agentId: agent.id,
          agentName: agent.name,
          id: d.id,
          name: d.name,
        });
      }
    }
  }
  return result;
}

/** {@link connectionsOverriding} over the live connections and agents regions. */
export function useConnectionsOverriding(key: ConnectionOverridableKey): ConnectionOverride[] {
  const { connections } = useProjectedConnections();
  const agents = useProjectedAgents();
  return useMemo(() => connectionsOverriding(key, connections, agents), [key, connections, agents]);
}
