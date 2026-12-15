/**
 * The kept look of starred agent connections (#7237): what the Favorites group
 * shows for a connection saved on a remote agent while that agent is offline,
 * and how it is brought in line once the agent reports its definitions. Pure,
 * so the agents slice can use it without importing the store.
 */
import type { FavoriteConnectionDetails, RemoteAgentDefinition } from "@/types/connection";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";

/** The starred definitions' looks of an agent, keyed by definition id. */
export type FavoriteDetailsMap = Record<string, FavoriteConnectionDetails>;

/** The look of an agent's definition to keep while its agent is offline (#7237). */
export function favoriteDetailsOf(definition: AgentDefinitionInfo): FavoriteConnectionDetails {
  const shell = (definition.config as Record<string, unknown>).shell;
  return {
    name: definition.name,
    sessionType: definition.sessionType,
    ...(typeof shell === "string" && shell !== "" ? { shell } : {}),
    ...(definition.icon ? { icon: definition.icon } : {}),
    ...(definition.iconColor ? { iconColor: definition.iconColor } : {}),
    ...(definition.iconEmoji ? { iconEmoji: definition.iconEmoji } : {}),
  };
}

/** The favorites of an agent after it reported its definitions, or `null` if unchanged. */
export interface AgentFavoritesPatch {
  favoriteConnections: string[];
  favoriteConnectionDetails: FavoriteDetailsMap;
}

/** Whether two looks are the same. */
function sameDetails(
  a: FavoriteConnectionDetails | undefined,
  b: FavoriteConnectionDetails
): boolean {
  return (
    a !== undefined &&
    a.name === b.name &&
    a.sessionType === b.sessionType &&
    a.shell === b.shell &&
    a.icon === b.icon &&
    a.iconColor === b.iconColor &&
    a.iconEmoji === b.iconEmoji
  );
}

/**
 * Bring an agent's favorites in line with the definitions it reported (#7237):
 * a starred id it no longer has is dropped, and each kept one's look is
 * refreshed (a rename, a new icon). `null` when nothing changes.
 */
export function reconcileAgentFavorites(
  agent: Pick<RemoteAgentDefinition, "favoriteConnections" | "favoriteConnectionDetails">,
  definitions: readonly AgentDefinitionInfo[]
): AgentFavoritesPatch | null {
  const starred = agent.favoriteConnections ?? [];
  const cached = agent.favoriteConnectionDetails ?? {};
  const byId = new Map(definitions.map((d) => [d.id, d]));
  const favoriteConnections = starred.filter((id) => byId.has(id));
  const favoriteConnectionDetails: FavoriteDetailsMap = {};
  let changed = favoriteConnections.length !== starred.length;
  for (const id of favoriteConnections) {
    const details = favoriteDetailsOf(byId.get(id) as AgentDefinitionInfo);
    if (!sameDetails(cached[id], details)) changed = true;
    favoriteConnectionDetails[id] = details;
  }
  if (Object.keys(cached).some((id) => !(id in favoriteConnectionDetails))) changed = true;
  return changed ? { favoriteConnections, favoriteConnectionDetails } : null;
}
