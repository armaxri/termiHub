/**
 * Favorite connections (#7230): a saved connection carries its own `favorite`
 * flag; a connection saved on a remote agent is starred in that agent's
 * `favoriteConnections` id list, kept with the saved agent on this computer so
 * it works with every agent version and travels with an export.
 *
 * The pinned Favorites group at the top of the connection tree lists both. A
 * starred agent connection also keeps its last known look (name, type, icon) in
 * the agent's `favoriteConnectionDetails` (#7237), so the group lists it while
 * the agent is offline, after a restart and before it connects.
 */
import { useAppStore } from "@/store/appStore";
import { currentAgentsView } from "@/store/agentsBridge";
import { currentConnectionsView } from "@/store/connectionsBridge";
import type {
  FavoriteConnectionDetails,
  RemoteAgentDefinition,
  SavedConnection,
} from "@/types/connection";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";
import { favoriteDetailsOf, type FavoriteDetailsMap } from "@/utils/agentFavoriteDetails";
import { reorderFavorites as storeFavoritesOrder } from "@/services/api";
import { reorderAndPersist } from "@/store/listReorder";
import { mirrorSettingsIntent } from "@/store/settingsBridge";

export {
  favoriteDetailsOf,
  reconcileAgentFavorites,
  type AgentFavoritesPatch,
  type FavoriteDetailsMap,
} from "@/utils/agentFavoriteDetails";

/** Menu and button label that stars an item. */
export const ADD_TO_FAVORITES = "Add to favorites";
/** Menu and button label that unstars an item. */
export const REMOVE_FROM_FAVORITES = "Remove from favorites";

/** The label of the star toggle for an item that is (or is not) starred. */
export function favoriteToggleLabel(starred: boolean): string {
  return starred ? REMOVE_FROM_FAVORITES : ADD_TO_FAVORITES;
}

/**
 * Whether the favorite item of a multi-selection unstars (#7307): only once
 * every selected connection is starred; a mixed selection stars the rest.
 */
export function bulkFavoriteUnstars(connections: readonly Pick<SavedConnection, "favorite">[]) {
  return connections.length > 0 && connections.every((c) => c.favorite === true);
}

/** The favorite item of a multi-selection of `count` connections (#7307). */
export function bulkFavoriteLabel(count: number, unstars: boolean): string {
  return unstars ? `Remove ${count} from favorites` : `Add ${count} to favorites`;
}

/** One row of the Favorites group. */
export type FavoriteEntry =
  | { kind: "saved"; key: string; connection: SavedConnection }
  | {
      kind: "agent";
      key: string;
      agent: RemoteAgentDefinition;
      definitionId: string;
      /** What the row shows: the definition's look, or its cached one (#7237). */
      details: FavoriteConnectionDetails;
      /** The definition, or `null` while the agent has not reported it yet. */
      definition: AgentDefinitionInfo | null;
    };

/** The `config` a {@link ConnectionIcon} draws an agent definition's look from. */
export function favoriteDetailsIconConfig(details: FavoriteConnectionDetails) {
  return {
    type: "remote-session",
    config: { sessionType: details.sessionType, shell: details.shell },
  };
}

/** Whether the agent's definition `definitionId` is starred. */
export function isAgentDefinitionFavorite(
  agent: Pick<RemoteAgentDefinition, "favoriteConnections"> | undefined,
  definitionId: string
): boolean {
  return agent?.favoriteConnections?.includes(definitionId) ?? false;
}

/**
 * The Favorites group's rows in the user's order (#7977): the keys `order`
 * names first, in its order, then the rest — starred saved connections in tree
 * order, then each agent's starred definitions in agent order and the order
 * they were starred — so a new favorite goes last. Once an agent has reported
 * its definitions, a starred one is listed from them (and one it no longer has
 * is not); before that, from the look kept with the saved agent (#7237), so it
 * shows while the agent is offline.
 */
export function favoriteEntries(
  connections: readonly SavedConnection[],
  remoteAgents: readonly RemoteAgentDefinition[],
  agentDefinitions: Readonly<Record<string, readonly AgentDefinitionInfo[]>>,
  includeAgents = true,
  order: readonly string[] = []
): FavoriteEntry[] {
  return inFavoritesOrder(
    unorderedFavoriteEntries(connections, remoteAgents, agentDefinitions, includeAgents),
    order
  );
}

/** `entries` with the keys `order` names first, in its order; the rest keep theirs. */
function inFavoritesOrder(entries: FavoriteEntry[], order: readonly string[]): FavoriteEntry[] {
  if (order.length === 0) return entries;
  const rank = new Map(order.map((key, index) => [key, index]));
  const rankOf = (entry: FavoriteEntry) => rank.get(entry.key) ?? order.length;
  // Array sort is stable: the unnamed rows keep their own order at the end.
  return [...entries].sort((a, b) => rankOf(a) - rankOf(b));
}

/** The Favorites group's rows in their own order: saved ones, then each agent's. */
function unorderedFavoriteEntries(
  connections: readonly SavedConnection[],
  remoteAgents: readonly RemoteAgentDefinition[],
  agentDefinitions: Readonly<Record<string, readonly AgentDefinitionInfo[]>>,
  includeAgents: boolean
): FavoriteEntry[] {
  const entries: FavoriteEntry[] = connections
    .filter((connection) => connection.favorite === true)
    .map((connection) => ({ kind: "saved", key: `saved:${connection.id}`, connection }));
  if (!includeAgents) return entries;
  for (const agent of remoteAgents) {
    const starred = agent.favoriteConnections ?? [];
    if (starred.length === 0) continue;
    const definitions = agentDefinitions[agent.id];
    for (const id of starred) {
      const key = `agent:${agent.id}:${id}`;
      if (definitions) {
        const definition = definitions.find((d) => d.id === id);
        if (definition) {
          entries.push({
            kind: "agent",
            key,
            agent,
            definitionId: id,
            details: favoriteDetailsOf(definition),
            definition,
          });
        }
        continue;
      }
      const details = agent.favoriteConnectionDetails?.[id];
      if (details) {
        entries.push({ kind: "agent", key, agent, definitionId: id, details, definition: null });
      }
    }
  }
  return entries;
}

/** One connection saved on a remote agent, as the "Toggle favorite…" picker lists it. */
export interface AgentFavoriteCandidate {
  key: string;
  agent: RemoteAgentDefinition;
  definitionId: string;
  details: FavoriteConnectionDetails;
  starred: boolean;
}

/**
 * The agent connections the palette's "Toggle favorite…" picker offers
 * (#7237): every definition an agent has reported, and each starred one of an
 * agent that has not, from its kept look, so it can be unstarred offline too.
 */
export function agentFavoriteCandidates(
  remoteAgents: readonly RemoteAgentDefinition[],
  agentDefinitions: Readonly<Record<string, readonly AgentDefinitionInfo[]>>
): AgentFavoriteCandidate[] {
  const candidates: AgentFavoriteCandidate[] = [];
  for (const agent of remoteAgents) {
    const definitions = agentDefinitions[agent.id];
    if (definitions) {
      for (const definition of definitions) {
        candidates.push({
          key: `agent:${agent.id}:${definition.id}`,
          agent,
          definitionId: definition.id,
          details: favoriteDetailsOf(definition),
          starred: isAgentDefinitionFavorite(agent, definition.id),
        });
      }
      continue;
    }
    for (const id of agent.favoriteConnections ?? []) {
      const details = agent.favoriteConnectionDetails?.[id];
      if (details) {
        candidates.push({
          key: `agent:${agent.id}:${id}`,
          agent,
          definitionId: id,
          details,
          starred: true,
        });
      }
    }
  }
  return candidates;
}

/** Star or unstar a saved connection. Resolves once it is saved, or on failure. */
export async function toggleConnectionFavorite(connectionId: string): Promise<void> {
  const connection = currentConnectionsView().connections.find((c) => c.id === connectionId);
  if (!connection) return;
  await useAppStore.getState().updateConnection({ ...connection, favorite: !connection.favorite });
}

/**
 * Star (or unstar) each of `connectionIds` that is not already so (#7307), one
 * after the other so each save starts from the last. Resolves once all are
 * saved; a save that fails says so itself and the rest still go on.
 */
export async function setConnectionsFavorite(
  connectionIds: readonly string[],
  favorite: boolean
): Promise<void> {
  for (const id of connectionIds) {
    const connection = currentConnectionsView().connections.find((c) => c.id === id);
    if (!connection || (connection.favorite === true) === favorite) continue;
    await useAppStore.getState().updateConnection({ ...connection, favorite });
  }
}

/**
 * Star or unstar a connection saved on a remote agent. Starring keeps the
 * definition's look with the saved agent (#7237), so it is listed while the
 * agent is offline; unstarring drops it.
 */
export function toggleAgentDefinitionFavorite(agentId: string, definitionId: string): void {
  const view = currentAgentsView();
  const agent = view.remoteAgents.find((a) => a.id === agentId);
  if (!agent) return;
  const starred = agent.favoriteConnections ?? [];
  const details: FavoriteDetailsMap = { ...agent.favoriteConnectionDetails };
  let favoriteConnections: string[];
  if (starred.includes(definitionId)) {
    favoriteConnections = starred.filter((id) => id !== definitionId);
    delete details[definitionId];
  } else {
    favoriteConnections = [...starred, definitionId];
    const definition = view.agentDefinitions[agentId]?.find((d) => d.id === definitionId);
    if (definition) details[definitionId] = favoriteDetailsOf(definition);
  }
  useAppStore
    .getState()
    .updateRemoteAgent({ ...agent, favoriteConnections, favoriteConnectionDetails: details });
}

/**
 * Move a row of the Favorites group in the user's order (#7977), as every
 * list with a user order does (#7906): the new order shows at once (a patch
 * of the settings' `favoritesOrder`), then is stored; on failure the old one
 * comes back and a toast says why. `entries` are the rows as shown.
 */
export function reorderFavoriteEntries(
  entries: readonly FavoriteEntry[],
  oldIndex: number,
  newIndex: number
): Promise<void> {
  const showOrder = (keys: string[]) =>
    mirrorSettingsIntent("settings.patch", { patch: { favoritesOrder: keys } });
  return reorderAndPersist(
    {
      current: () => entries.map((entry) => ({ id: entry.key })),
      apply: (items) => showOrder(items.map((item) => item.id)),
      persist: storeFavoritesOrder,
      thing: "favorite",
    },
    { oldIndex, newIndex }
  );
}
