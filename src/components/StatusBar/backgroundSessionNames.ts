import { compareNames } from "@/utils/locale";

/** A saved connection or agent definition: its id and its name. */
export interface NamedItem {
  id: string;
  name: string;
}

/**
 * The names of the background sessions `connectionIds` (#7498), sorted, for
 * the status bar chip's tooltip. A local persistent connection is keyed by its
 * saved connection's id, an agent-hosted one by `<agentId>:<definitionId>`.
 * A session whose connection is not known (yet) is left out: the chip's count
 * still says how many run.
 */
export function backgroundSessionNames(
  connectionIds: readonly string[],
  connections: readonly NamedItem[],
  agentDefinitions: Readonly<Record<string, readonly NamedItem[]>>
): string[] {
  const names = new Map<string, string>();
  for (const connection of connections) names.set(connection.id, connection.name);
  for (const [agentId, definitions] of Object.entries(agentDefinitions))
    for (const definition of definitions) names.set(`${agentId}:${definition.id}`, definition.name);
  return connectionIds
    .map((id) => names.get(id))
    .filter((name): name is string => !!name)
    .sort(compareNames);
}
