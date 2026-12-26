import type { SavedConnection } from "@/types/connection";
import type { SessionHistoryEntry } from "@/types/sessionHistory";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";
import { sessionHistoryTitle } from "@/utils/sessionHistoryTitle";

/** How many saved connections the empty window offers as one-click buttons (#5856). */
export const RECENT_CONNECTION_LIMIT = 5;

/** The saved connections to offer first, and whether any was actually used before. */
export interface RecentConnections {
  /** At most {@link RECENT_CONNECTION_LIMIT} saved connections, most recently used first. */
  connections: SavedConnection[];
  /** True when at least one of them was used before. */
  fromHistory: boolean;
}

/** The session-history key a saved connection's terminals are recorded under. */
function historyKey(connection: SavedConnection): string {
  const type = connection.config.type;
  return `${type}\u0000${sessionHistoryTitle(type, connection.config)}`;
}

/**
 * Pick the saved connections the empty window offers (#5856): those
 * used most recently first, then the rest in sidebar order.
 *
 * A saved connection's recency is its own `lastUsedAt`, which the backend
 * stamps on each successful connect (#5940), so two saved connections to the
 * same `user@host` keep separate times.
 *
 * Connections with no stamp — never used since #5940, or kept in an external
 * file, which a connect never rewrites — fall back to the session history:
 * the newest entry with the same type and display title (`admin@prod-db`).
 * That fallback is skipped for a key that a stamped connection already
 * shares, because every connect also refreshes the history entry: the entry's
 * time belongs to the stamped twin, not to the unstamped one. The order is a
 * hint, never a filter.
 */
export function pickRecentConnections(
  connections: readonly SavedConnection[],
  history: readonly SessionHistoryEntry[],
  limit: number = RECENT_CONNECTION_LIMIT
): RecentConnections {
  const ranked = rankSavedConnections(connections, history);
  ranked.sort(byRecency);
  const picked = ranked.slice(0, Math.max(0, limit));
  return {
    connections: picked.map((r) => r.connection),
    fromHistory: picked.some((r) => r.used > 0),
  };
}

/** A candidate with its last use (0 = never) and its place in the sidebar. */
interface Ranked<T> {
  item: T;
  index: number;
  used: number;
}

/** Most recently used first; ties (and never used) keep their sidebar order. */
function byRecency(a: { used: number; index: number }, b: { used: number; index: number }) {
  return b.used - a.used || a.index - b.index;
}

/** Each saved connection's last use, as {@link pickRecentConnections} explains it. */
function rankSavedConnections(
  connections: readonly SavedConnection[],
  history: readonly SessionHistoryEntry[]
): { connection: SavedConnection; index: number; used: number }[] {
  const historyUsed = new Map<string, number>();
  for (const entry of history) {
    const key = `${entry.connectionType}\u0000${entry.title}`;
    historyUsed.set(key, Math.max(historyUsed.get(key) ?? 0, entry.lastUsed));
  }
  const stampedKeys = new Set(
    connections.filter((c) => (c.lastUsedAt ?? 0) > 0).map((c) => historyKey(c))
  );
  return connections.map((connection, index) => {
    const stamp = connection.lastUsedAt ?? 0;
    if (stamp > 0) return { connection, index, used: stamp };
    const key = historyKey(connection);
    const used = stampedKeys.has(key) ? 0 : (historyUsed.get(key) ?? 0);
    return { connection, index, used };
  });
}

/** One entry the empty window offers: a local saved connection, or one saved on an agent. */
export type RecentEntry<A> =
  | { kind: "saved"; connection: SavedConnection }
  | { kind: "agent"; agentConnection: A };

/** The entries to offer first, and whether any was actually used before. */
export interface RecentEntries<A> {
  /** At most {@link RECENT_CONNECTION_LIMIT} entries, most recently used first. */
  entries: RecentEntry<A>[];
  /** True when at least one of them was used before. */
  fromHistory: boolean;
}

/**
 * Pick what the empty window offers from both saved lists (#9171): the local
 * saved connections, ranked as {@link pickRecentConnections} ranks them, and
 * the connections saved on remote agents, ranked by `lastUsedOf` (the
 * definition's own `lastUsedAt`, which the agent stamps on each session it
 * creates from it, #5940). The most recently used come first; the rest keep
 * the sidebar's order, local connections before the agents' ones.
 */
export function pickRecentEntries<A>(
  connections: readonly SavedConnection[],
  agentConnections: readonly A[],
  lastUsedOf: (agentConnection: A) => number | undefined,
  history: readonly SessionHistoryEntry[],
  limit: number = RECENT_CONNECTION_LIMIT
): RecentEntries<A> {
  const ranked: Ranked<RecentEntry<A>>[] = [
    ...rankSavedConnections(connections, history).map(({ connection, index, used }) => ({
      item: { kind: "saved" as const, connection },
      index,
      used,
    })),
    ...agentConnections.map((agentConnection, i) => ({
      item: { kind: "agent" as const, agentConnection },
      index: connections.length + i,
      used: lastUsedOf(agentConnection) ?? 0,
    })),
  ];
  ranked.sort(byRecency);
  const picked = ranked.slice(0, Math.max(0, limit));
  return {
    entries: picked.map((r) => r.item),
    fromHistory: picked.some((r) => r.used > 0),
  };
}

/** When a connection saved on an agent was last used, from the agent's reported definitions. */
export function agentDefinitionLastUsed(
  agentDefinitions: Readonly<Record<string, readonly AgentDefinitionInfo[]>>,
  agentId: string,
  definitionId: string
): number | undefined {
  return agentDefinitions[agentId]?.find((d) => d.id === definitionId)?.lastUsedAt;
}
