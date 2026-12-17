import { SavedConnection, ConnectionFolder } from "@/types/connection";
import { connectionConfigHost } from "@/utils/connectionConfigFields";
import { textFieldsMatchQuery } from "@/utils/searchMatching";
import { filterFolderTree } from "@/utils/folderTree";
import type { MatchRange } from "@/utils/textHighlight";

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

/** Fold one character the way match-sorter compares: no diacritics, lower case. */
function foldChar(ch: string): string {
  return ch.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/**
 * Where `normalizedQuery` occurs in `text` (#6840), compared the way
 * {@link textFieldsMatchQuery} compares (case- and diacritic-insensitive), as
 * offsets into the original `text`; `null` when it does not occur or the
 * query is empty. Drives the match highlight in the tree rows.
 */
export function findMatchRange(text: string, normalizedQuery: string): MatchRange | null {
  const query = Array.from(normalizedQuery.trim()).map(foldChar).join("");
  if (!query || !text) return null;
  let folded = "";
  // For each folded UTF-16 unit: the source character's start and end offsets.
  const starts: number[] = [];
  const ends: number[] = [];
  let offset = 0;
  for (const ch of text) {
    const f = foldChar(ch);
    for (let i = 0; i < f.length; i++) {
      starts.push(offset);
      ends.push(offset + ch.length);
    }
    folded += f;
    offset += ch.length;
  }
  const at = folded.indexOf(query);
  if (at < 0) return null;
  return { start: starts[at], end: ends[at + query.length - 1] };
}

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

/** `"1 match"`, `"3 matches"`, `"No matches"`: the filter's count (#6840). */
export function matchCountLabel(count: number): string {
  if (count === 0) return "No matches";
  return count === 1 ? "1 match" : `${count} matches`;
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
