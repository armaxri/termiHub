import { SavedConnection, ConnectionFolder } from "@/types/connection";
import { ConnectionTreeFilter } from "./connectionSearch";
import { flattenFolderTree } from "./folderTree";

/**
 * A single rendered row of the connection tree, flattened into visual order.
 * Drives roving-tabindex keyboard navigation: the array index is the row's
 * position, `depth` its indent level, and `parentId` the row to jump to on
 * ArrowLeft.
 */
export interface VisibleTreeNode {
  id: string;
  kind: "folder" | "connection";
  depth: number;
  /** Folders: effective expansion state. Connections: always `false`. */
  isExpanded: boolean;
  /** Folders: whether any child folder/connection is currently rendered. */
  hasChildren: boolean;
  /** Folder's `parentId`, or a connection's `folderId` (`null` at the root). */
  parentId: string | null;
  /** Present for connection rows only. */
  connection?: SavedConnection;
}

/**
 * Flatten the connection tree into the exact list of rows that are rendered,
 * in top-to-bottom visual order.
 *
 * When `filter` is provided (an active search), only matching connections and
 * their ancestor folders are included, and those folders are treated as
 * expanded regardless of stored state. When `filter` is `null`, the full tree
 * is walked honoring each folder's `isExpanded`.
 */
export function computeVisibleTreeNodes(
  folders: ConnectionFolder[],
  connections: SavedConnection[],
  filter: ConnectionTreeFilter | null
): VisibleTreeNode[] {
  // The one folder tree (#7907): the connection tree's rows are its rows.
  const shared = filter
    ? { visibleFolderIds: filter.visibleFolderIds, matchingItemIds: filter.matchingConnectionIds }
    : null;
  return flattenFolderTree(folders, connections, shared).map((node) => ({
    id: node.id,
    kind: node.kind === "folder" ? "folder" : "connection",
    depth: node.depth,
    isExpanded: node.isExpanded,
    hasChildren: node.hasChildren,
    parentId: node.parentId,
    ...(node.item ? { connection: node.item } : {}),
  }));
}
