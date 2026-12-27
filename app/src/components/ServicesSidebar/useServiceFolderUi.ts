import { useEffect, useRef, useState } from "react";
import type React from "react";
import { handleFolderTreeKey } from "@/hooks/folderTreeKeys";
import { useFolderRename } from "@/hooks/useFolderRename";
import { reorderShortcutDelta } from "@/hooks/useListReorder";
import type { ServiceKind } from "@/utils/serviceModel";
import type { ServiceRow } from "@/utils/serviceRows";
import { folderKeyNode } from "./serviceRowNav";
import type { ServiceFolders } from "./useServiceFolders";

/** Where the new-folder input shows. */
export interface CreatingIn {
  kind: ServiceKind;
  parentId: string | null;
}

interface ServiceFolderUiOptions {
  rows: readonly ServiceRow[];
  folderTree: ServiceFolders;
  /** The groups closed now. */
  closed: ReadonlySet<string>;
  toggleGroup: (id: string) => void;
  /** Clear the search and the chip filter, so a new folder shows. */
  clearFilters: () => void;
  /** Focus the row at an index of the list. */
  focusRow: (index: number) => void;
  /** The list's own keys, after the folder keys. */
  onNavKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void;
}

/**
 * The folder wiring of the Services list (#9278): the new-folder input, each
 * group's inline folder name, the shared folder keys and the focus a moved
 * folder keeps.
 */
export function useServiceFolderUi({
  rows,
  folderTree,
  closed,
  toggleGroup,
  clearFilters,
  focusRow,
  onNavKeyDown,
}: ServiceFolderUiOptions) {
  /** Where the new-folder input shows; none while `undefined`. */
  const [creatingIn, setCreatingIn] = useState<CreatingIn | undefined>(undefined);
  // A folder's inline name, the one every folder tree has (#9278).
  const folderIndex = (id: string) =>
    rows.findIndex((row) => row.type === "folder" && row.folder.id === id);
  const tunnelFolderRename = useFolderRename({
    folders: folderTree.folders.tunnel,
    updateFolder: folderTree.actions.tunnel.update,
    getNodeIndex: folderIndex,
    focusRow: (index) => focusRow(index),
  });
  const serverFolderRename = useFolderRename({
    folders: folderTree.folders.fileServer,
    updateFolder: folderTree.actions.fileServer.update,
    getNodeIndex: folderIndex,
    focusRow: (index) => focusRow(index),
  });
  const folderRename = { tunnel: tunnelFolderRename, fileServer: serverFolderRename };
  /** Show the new-folder input in a group (its top, or a folder), opening what holds it. */
  const startNewFolder = (kind: ServiceKind, parentId: string | null = null) => {
    clearFilters();
    if (closed.has(kind)) toggleGroup(kind);
    setCreatingIn({ kind, parentId });
  };
  // A moved folder keeps focus by its id: its rows move with it (#9278).
  const refocusFolderRef = useRef<string | null>(null);
  useEffect(() => {
    const id = refocusFolderRef.current;
    if (id === null) return;
    const index = folderIndex(id);
    if (index < 0) return;
    refocusFolderRef.current = null;
    focusRow(index);
  });
  /** The folder keys of every folder tree, then the list's own (#9278). */
  const onListKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    const index = Number(target.dataset?.rovingIndex);
    const row = target.getAttribute("role") === "treeitem" ? rows[index] : undefined;
    const inFolder = row?.type === "folder" || (row?.type === "service" && Boolean(row.folderId));
    if (row && e.currentTarget.contains(target) && inFolder) {
      const nodes = rows.map(folderKeyNode);
      const toggleFolder = (id: string) => {
        const folder = rows.find((r) => r.type === "folder" && r.folder.id === id);
        if (folder?.type === "folder") folderTree.toggle(folder.kind, id);
      };
      if (handleFolderTreeKey(e, { nodes, index, toggleFolder, focusRow })) return;
      const delta = row.type === "folder" ? reorderShortcutDelta(e) : null;
      if (row.type === "folder" && delta !== null) {
        e.preventDefault();
        e.stopPropagation();
        refocusFolderRef.current = row.folder.id;
        folderTree.moves[row.kind].moveBy(row.folder.id, delta);
        return;
      }
    }
    onNavKeyDown(e);
  };
  return { creatingIn, setCreatingIn, folderRename, startNewFolder, onListKeyDown };
}
