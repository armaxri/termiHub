import { AgentDefinitionInfo, AgentFolderInfo } from "@/services/api";
import { textFieldsMatchQuery } from "@/utils/searchMatching";

/**
 * Result of filtering a remote-agent connection tree by a search query.
 *
 * Mirrors {@link import("./connectionSearch").ConnectionTreeFilter} for the
 * agent domain: when a query is active, only definitions whose name matches are
 * kept, along with every ancestor folder needed to reveal them. A folder whose
 * own name matches (#6848) is kept with its whole subtree, like a saved folder
 * (#6840). Folders in
 * {@link AgentTreeFilter.visibleFolderIds} are always shown expanded (the
 * "auto-expand matches" behaviour), regardless of their stored `isExpanded`.
 */
export interface AgentTreeFilter {
  /** Normalized (trimmed, lower-cased) query the filter was built from. */
  query: string;
  /**
   * Saved definitions to render: those that match the query themselves plus
   * every definition inside a folder whose name matches (#6848).
   */
  matchingDefinitionIds: Set<string>;
  /** Folders that contain a match (transitively) and should be rendered + expanded. */
  visibleFolderIds: Set<string>;
  /** Folders whose own name matches the query (#6848). */
  matchedFolderIds: Set<string>;
  /**
   * How many rows matched on their own (#6848): matched folders plus
   * definitions whose name or description matches. Rows revealed only because
   * their folder matched are not counted, the same rule as the saved tree's
   * count (#6840).
   */
  matchCount: number;
}

/** Normalize a folder/definition parent reference (`undefined` → `null`). */
function parentOf(value: string | null | undefined): string | null {
  return value ?? null;
}

/**
 * Whether a remote agent matches the (already normalized) query by its own
 * name/label (e.g. `dev0` matching "Dev Agent (dev0)"). Matching is case- and
 * diacritic-insensitive (via {@link textFieldsMatchQuery}) while keeping
 * substring semantics; an empty query matches everything. Used to surface an
 * agent in the Remote Agents search even when none of its saved connections
 * match (#2485).
 */
export function agentNameMatchesQuery(
  agentName: string,
  normalizedQuery: string,
  description?: string
): boolean {
  // The agent's own description (#5770) counts as part of its label.
  return textFieldsMatchQuery(
    description ? [agentName, description] : [agentName],
    normalizedQuery
  );
}

/**
 * Whether an agent definition matches the (already normalized) query by its
 * name or its description (#5769), like a local saved connection. An empty
 * query matches everything.
 *
 * Matching goes through {@link textFieldsMatchQuery} (match-sorter), so it is
 * case- and diacritic-insensitive while keeping substring semantics.
 */
export function agentDefinitionMatchesQuery(
  definition: AgentDefinitionInfo,
  normalizedQuery: string
): boolean {
  return textFieldsMatchQuery(
    definition.description ? [definition.name, definition.description] : [definition.name],
    normalizedQuery
  );
}

/**
 * Build an {@link AgentTreeFilter} for the given query, or `null` when the query
 * is empty (meaning: no filtering, render the full tree with stored expansion
 * state).
 */
export function filterAgentTree(
  query: string,
  folders: AgentFolderInfo[],
  definitions: AgentDefinitionInfo[]
): AgentTreeFilter | null {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return null;

  const matchingDefinitionIds = new Set<string>();
  for (const d of definitions) {
    if (agentDefinitionMatchesQuery(d, normalizedQuery)) matchingDefinitionIds.add(d.id);
  }

  const ownMatches = matchingDefinitionIds.size;

  const childFolders = (parentId: string | null) =>
    folders.filter((f) => parentOf(f.parentId) === parentId);
  const folderDefinitions = (folderId: string | null) =>
    definitions.filter((d) => parentOf(d.folderId) === folderId);

  const matchedFolderIds = new Set<string>();
  const visibleFolderIds = new Set<string>();

  // A folder whose name matches shows everything inside it (#6848), like a
  // saved folder (#6840) and a name-matched agent (#2485).
  function revealSubtree(folder: AgentFolderInfo): void {
    visibleFolderIds.add(folder.id);
    for (const d of folderDefinitions(folder.id)) matchingDefinitionIds.add(d.id);
    childFolders(folder.id).forEach(revealSubtree);
  }

  // Post-order pass: a folder is visible when its own name matches or any of
  // its descendants match.
  function markVisible(folder: AgentFolderInfo): boolean {
    if (textFieldsMatchQuery([folder.name], normalizedQuery)) {
      matchedFolderIds.add(folder.id);
      // Nested matching folders count too, and the whole subtree shows.
      childFolders(folder.id).forEach(markVisible);
      revealSubtree(folder);
      return true;
    }
    let hasMatch = folderDefinitions(folder.id).some((d) => matchingDefinitionIds.has(d.id));
    for (const child of childFolders(folder.id)) {
      if (markVisible(child)) hasMatch = true;
    }
    if (hasMatch) visibleFolderIds.add(folder.id);
    return hasMatch;
  }
  childFolders(null).forEach(markVisible);

  return {
    query: normalizedQuery,
    matchingDefinitionIds,
    visibleFolderIds,
    matchedFolderIds,
    matchCount: matchedFolderIds.size + ownMatches,
  };
}

/**
 * Whether an agent's saved tree holds a match for `filter` (#6848): a
 * definition, or a folder whose name matches.
 */
export function agentTreeHasMatch(filter: AgentTreeFilter | null): boolean {
  return !!filter && (filter.matchingDefinitionIds.size > 0 || filter.matchedFolderIds.size > 0);
}

/**
 * The names of the rows `filter` counts (#9468): its matched folders and the
 * definitions that match on their own, in list order, so one name per
 * {@link AgentTreeFilter.matchCount}. An agent that cannot show its tree
 * (offline) names its matches with these instead of hiding them.
 */
export function agentTreeMatchNames(
  filter: AgentTreeFilter,
  folders: AgentFolderInfo[],
  definitions: AgentDefinitionInfo[]
): string[] {
  const folderNames = folders.filter((f) => filter.matchedFolderIds.has(f.id)).map((f) => f.name);
  const definitionNames = definitions
    .filter((d) => agentDefinitionMatchesQuery(d, filter.query))
    .map((d) => d.name);
  return [...folderNames, ...definitionNames];
}
