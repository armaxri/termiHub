import { SavedConnection, ConnectionFolder } from "@/types/connection";
import { connectionConfigHost } from "@/utils/connectionConfigFields";
import { textFieldsMatchQuery } from "@/utils/searchMatching";
import { filterFolderTree } from "@/utils/folderTree";

/**
 * Result of filtering a connection tree by a search query.
 *
 * When a query is active, only connections whose name, description or host
 * matches are kept, along with every ancestor folder needed to reveal them. A
 * folder whose own name matches (#6840) is kept with its whole subtree: every
 * folder and connection inside it renders. Folders in
 * {@link ConnectionTreeFilter.visibleFolderIds} are always shown expanded (the
 * "auto-expand matches" behaviour), regardless of their stored `isExpanded`.
 */
export interface ConnectionTreeFilter {
  /** Normalized (trimmed, lower-cased) query the filter was built from. */
  query: string;
  /**
   * Connections to render: those that match the query themselves plus every
   * connection inside a folder whose name matches (#6840).
   */
  matchingConnectionIds: Set<string>;
  /** Folders that contain a match (transitively) and should be rendered + expanded. */
  visibleFolderIds: Set<string>;
  /** Folders whose own name matches the query (#6840). */
  matchedFolderIds: Set<string>;
  /**
   * How many rows matched on their own (#6840): matched folders plus
   * connections whose name, description or host matches. Rows revealed only
   * because their folder matched are not counted.
   */
  matchCount: number;
}

/** Which field of a connection a query matched (#6840). */
export type ConnectionMatchField = "name" | "description" | "host";

/**
 * The first field of `connection` the (normalized) query matches, in row
 * order: name, then description, then host (#6840). `null` for an empty query
 * or no match. A row matched on its description or host shows that field
 * under its name, so the hit is understandable.
 */
export function connectionMatchField(
  connection: SavedConnection,
  normalizedQuery: string
): ConnectionMatchField | null {
  if (!normalizedQuery) return null;
  if (textFieldsMatchQuery([connection.name], normalizedQuery)) return "name";
  if (connection.description && textFieldsMatchQuery([connection.description], normalizedQuery))
    return "description";
  const host = connectionHost(connection);
  if (host && textFieldsMatchQuery([host], normalizedQuery)) return "host";
  return null;
}

/** Extract the connection's host, if its config declares one. */
function connectionHost(connection: SavedConnection): string {
  return connectionConfigHost(connection.config);
}

/**
 * Whether a connection matches the (already normalized) query by name, its
 * description (#5757) or host.
 * An empty query matches everything.
 *
 * Matching goes through {@link textFieldsMatchQuery} (match-sorter), so it is
 * case- and diacritic-insensitive while keeping substring semantics.
 */
export function connectionMatchesQuery(
  connection: SavedConnection,
  normalizedQuery: string
): boolean {
  return textFieldsMatchQuery(
    [connection.name, connection.description ?? "", connectionHost(connection)],
    normalizedQuery
  );
}

/**
 * Build a {@link ConnectionTreeFilter} for the given query, or `null` when the
 * query is empty (meaning: no filtering, render the full tree with stored
 * expansion state).
 *
 * The "top hit" (first match in visual order) is not computed here — callers
 * derive it from the flattened, filter-aware visible-node list
 * ({@link computeVisibleTreeNodes}), which already encodes render order.
 */
export function filterConnectionTree(
  query: string,
  folders: ConnectionFolder[],
  connections: SavedConnection[]
): ConnectionTreeFilter | null {
  // The one folder tree's search (#7907), with connection words.
  const filter = filterFolderTree(query, folders, connections, connectionMatchesQuery);
  if (!filter) return null;
  const { matchingItemIds, ...rest } = filter;
  return { ...rest, matchingConnectionIds: matchingItemIds };
}
