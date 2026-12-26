import type { ConnectionFolder, SavedConnection } from "@/types/connection";
import { connectionMatchesQuery } from "@/utils/connectionSearch";
import { filterFolderTree, flattenFolderTree, folderPath } from "@/utils/folderTree";

/** The connections of one folder, as a picker shows them under a heading. */
export interface ConnectionFolderGroup<C extends SavedConnection = SavedConnection> {
  /** The folder the connections sit in directly. */
  folderId: string;
  /** The folder's path from the top, e.g. `Work / Dev`. */
  label: string;
  connections: C[];
}

/** What a connection picker lists: top-level connections, then one group per folder. */
export interface ConnectionsByFolder<C extends SavedConnection = SavedConnection> {
  /** Connections at the top level (or in a folder that no longer exists). */
  ungrouped: C[];
  /** One group per folder that holds a listed connection, in the sidebar's order. */
  groups: ConnectionFolderGroup<C>[];
}

/**
 * The saved connections a picker lists for a search (#9305), grouped by the
 * folder they sit in. Both connection pickers (the workspace editor's "Add
 * connection" and the automation / schedule multi-picker) group through it,
 * so they search and order the same way, and the same way as the
 * Connections sidebar:
 *
 * - a connection matches on its name, description or host;
 * - a folder whose own name matches brings every connection inside it;
 * - folders come in the sidebar's tree order (depth first), each labelled
 *   with its whole path so two "prod" folders under different parents differ;
 * - a connection whose folder is gone is at the top level, so it never hides.
 *
 * An empty query lists everything, whatever the folders' stored expansion.
 */
export function groupConnectionsByFolder<C extends SavedConnection>(
  folders: readonly ConnectionFolder[],
  connections: readonly C[],
  query: string
): ConnectionsByFolder<C> {
  const filter = filterFolderTree(query, folders, connections, connectionMatchesQuery) ?? {
    visibleFolderIds: new Set(folders.map((f) => f.id)),
    matchingItemIds: new Set(connections.map((c) => c.id)),
  };
  const ungrouped: C[] = [];
  const byFolder = new Map<string, C[]>();
  for (const node of flattenFolderTree(folders, connections, filter)) {
    if (node.kind !== "item" || !node.item) continue;
    if (node.parentId === null) {
      ungrouped.push(node.item);
    } else {
      const list = byFolder.get(node.parentId) ?? [];
      list.push(node.item);
      byFolder.set(node.parentId, list);
    }
  }
  const groups = [...byFolder].map(([folderId, list]) => ({
    folderId,
    label: folderPath(folders, folderId),
    connections: list,
  }));
  return { ungrouped, groups };
}
