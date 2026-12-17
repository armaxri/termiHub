import type React from "react";

/** The part of a visible tree row the tree keys read. */
export interface FolderTreeKeyNode {
  id: string;
  kind: string;
  depth: number;
  isExpanded: boolean;
  hasChildren: boolean;
  parentId: string | null;
}

/** What {@link handleFolderTreeKey} does with the keys it handles. */
export interface FolderTreeKeyContext<N extends FolderTreeKeyNode> {
  /** The rendered rows, in order. */
  nodes: readonly N[];
  /** The focused row's index in `nodes`. */
  index: number;
  /** Open or close a folder. */
  toggleFolder: (folderId: string) => void;
  /** Make the row at `index` the roving row and focus it. */
  focusRow: (index: number) => void;
}

/**
 * The folder keys of every foldered tree (#7907, WAI-ARIA APG tree), one
 * implementation for Connections and Automations:
 *
 * - ArrowRight on a closed folder opens it; on an open one it goes to its
 *   first child;
 * - ArrowLeft on an open folder closes it; on any other row it goes to the
 *   folder above it.
 *
 * Returns whether it handled the key; every other key is the caller's (the
 * list's roving navigation, moves, selection).
 */
export function handleFolderTreeKey<N extends FolderTreeKeyNode>(
  event: React.KeyboardEvent,
  { nodes, index, toggleFolder, focusRow }: FolderTreeKeyContext<N>
): boolean {
  const node = nodes[index];
  if (!node || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  const isFolder = node.kind === "folder";
  if (event.key === "ArrowRight") {
    if (!isFolder) return false;
    event.preventDefault();
    if (!node.isExpanded && node.hasChildren) toggleFolder(node.id);
    else if (node.isExpanded) {
      const child = nodes[index + 1];
      if (child && child.depth > node.depth) focusRow(index + 1);
    }
    return true;
  }
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    if (isFolder && node.isExpanded) toggleFolder(node.id);
    else if (node.parentId) {
      const parentIndex = nodes.findIndex((n) => n.id === node.parentId);
      if (parentIndex >= 0) focusRow(parentIndex);
    }
    return true;
  }
  return false;
}
