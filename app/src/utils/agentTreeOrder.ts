/** A saved agent folder or definition: what the tree orders it by. */
interface AgentTreeEntry {
  id: string;
  name: string;
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/**
 * The agent tree's deterministic order (#7496): by name, case-insensitively,
 * then by id, so equal names never swap. The agent sorts its list the same
 * way; the tree sorts again so it never depends on arrival order (an older
 * agent, or an optimistic insert, hands rows over in any order).
 */
export function compareAgentTreeEntries(a: AgentTreeEntry, b: AgentTreeEntry): number {
  return compareText(a.name.toLowerCase(), b.name.toLowerCase()) || compareText(a.id, b.id);
}

/** A sorted copy of `entries` in {@link compareAgentTreeEntries} order. */
export function sortAgentTreeEntries<T extends AgentTreeEntry>(entries: readonly T[]): T[] {
  return [...entries].sort(compareAgentTreeEntries);
}
