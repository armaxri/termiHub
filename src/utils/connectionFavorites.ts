/**
 * Favorite connections (#7230): a saved connection carries its own `favorite`
 * flag; a connection saved on a remote agent is starred in that agent's
 * `favoriteConnections` id list, kept with the saved agent on this computer so
 * it works with every agent version and travels with an export.
 *
 * The pinned Favorites group at the top of the connection tree lists both.
 */
import { useAppStore } from "@/store/appStore";
import { currentAgentsView } from "@/store/agentsBridge";
import { currentConnectionsView } from "@/store/connectionsBridge";
import type { RemoteAgentDefinition, SavedConnection } from "@/types/connection";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";

/** Menu and button label that stars an item. */
export const ADD_TO_FAVORITES = "Add to favorites";
/** Menu and button label that unstars an item. */
export const REMOVE_FROM_FAVORITES = "Remove from favorites";

/** The label of the star toggle for an item that is (or is not) starred. */
export function favoriteToggleLabel(starred: boolean): string {
  return starred ? REMOVE_FROM_FAVORITES : ADD_TO_FAVORITES;
}

/** One row of the Favorites group. */
export type FavoriteEntry =
  | { kind: "saved"; key: string; connection: SavedConnection }
  | {
      kind: "agent";
      key: string;
      agent: RemoteAgentDefinition;
      definition: AgentDefinitionInfo;
    };

/** Whether the agent's definition `definitionId` is starred. */
export function isAgentDefinitionFavorite(
  agent: Pick<RemoteAgentDefinition, "favoriteConnections"> | undefined,
  definitionId: string
): boolean {
  return agent?.favoriteConnections?.includes(definitionId) ?? false;
}

/**
 * The Favorites group's rows: starred saved connections in tree order, then
 * each agent's starred definitions in agent order and the order they were
 * starred. An agent definition is listed only while the agent's definitions are
 * known (they come from the agent once it has connected).
 */
export function favoriteEntries(
  connections: readonly SavedConnection[],
  remoteAgents: readonly RemoteAgentDefinition[],
  agentDefinitions: Readonly<Record<string, readonly AgentDefinitionInfo[]>>,
  includeAgents = true
): FavoriteEntry[] {
  const entries: FavoriteEntry[] = connections
    .filter((connection) => connection.favorite === true)
    .map((connection) => ({ kind: "saved", key: `saved:${connection.id}`, connection }));
  if (!includeAgents) return entries;
  for (const agent of remoteAgents) {
    const starred = agent.favoriteConnections ?? [];
    if (starred.length === 0) continue;
    const definitions = agentDefinitions[agent.id] ?? [];
    for (const id of starred) {
      const definition = definitions.find((d) => d.id === id);
      if (definition) {
        entries.push({ kind: "agent", key: `agent:${agent.id}:${id}`, agent, definition });
      }
    }
  }
  return entries;
}

/** Star or unstar a saved connection. Resolves once it is saved, or on failure. */
export async function toggleConnectionFavorite(connectionId: string): Promise<void> {
  const connection = currentConnectionsView().connections.find((c) => c.id === connectionId);
  if (!connection) return;
  await useAppStore.getState().updateConnection({ ...connection, favorite: !connection.favorite });
}

/** Star or unstar a connection saved on a remote agent. */
export function toggleAgentDefinitionFavorite(agentId: string, definitionId: string): void {
  const agent = currentAgentsView().remoteAgents.find((a) => a.id === agentId);
  if (!agent) return;
  const starred = agent.favoriteConnections ?? [];
  const favoriteConnections = starred.includes(definitionId)
    ? starred.filter((id) => id !== definitionId)
    : [...starred, definitionId];
  useAppStore.getState().updateRemoteAgent({ ...agent, favoriteConnections });
}
