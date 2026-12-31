import { useEffect, useRef, useState } from "react";
import type React from "react";
import { handleFolderTreeKey } from "@/hooks/folderTreeKeys";
import { useFolderRename } from "@/hooks/useFolderRename";
import { reorderShortcutDelta } from "@/hooks/useListReorder";
import {
  MONITOR_GROUP,
  monitorKeyNode,
  useMonitorFolderRequest,
  type MonitorFolders,
  type MonitorListRow,
} from "./monitorFolders";

interface MonitorFolderUiOptions {
  rows: readonly MonitorListRow[];
  folderTree: MonitorFolders;
  /** Clear the chip filter, so a new folder shows. */
  clearFilter: () => void;
  /** Focus the row at an index of the list. */
  focusRow: (index: number) => void;
  /** The list's own keys, after the folder keys. */
  onNavKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void;
}

/**
 * The folder wiring of the Monitors list (#9935), as Services wires its
 * folders (#9278): the new-folder input, the inline folder name, the shared
 * folder keys and the focus a moved folder keeps.
 */
export function useMonitorFolderUi({
  rows,
  folderTree,
  clearFilter,
  focusRow,
  onNavKeyDown,
}: MonitorFolderUiOptions) {
  /** The folder the new-folder input shows in (`null` = the top); none while `undefined`. */
  const [creatingIn, setCreatingIn] = useState<string | null | undefined>(undefined);
  const folderIndex = (id: string) =>
    rows.findIndex((row) => row.type === "folder" && row.folder.id === id);
  const folderRename = useFolderRename({
    folders: folderTree.folders[MONITOR_GROUP],
    updateFolder: folderTree.actions[MONITOR_GROUP].update,
    getNodeIndex: folderIndex,
    focusRow: (index) => focusRow(index),
  });

  // The toolbar's New folder asks for the input at the top.
  const newFolder = useMonitorFolderRequest((s) => s.newFolder);
  useEffect(() => {
    if (!newFolder) return;
    useMonitorFolderRequest.getState().clear();
    clearFilter();
    setCreatingIn(null);
  }, [newFolder, clearFilter]);

  // A moved folder keeps focus by its id: its rows move with it.
  const refocusFolderRef = useRef<string | null>(null);
  useEffect(() => {
    const id = refocusFolderRef.current;
    if (id === null) return;
    const index = folderIndex(id);
    if (index < 0) return;
    refocusFolderRef.current = null;
    focusRow(index);
  });

  /** The folder keys of every folder tree, then the list's own. */
  const onListKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    const index = Number(target.dataset?.rovingIndex);
    const row = target.getAttribute("role") === "treeitem" ? rows[index] : undefined;
    const inFolder = row?.type === "folder" || (row?.type === "item" && row.folderId !== null);
    if (row && e.currentTarget.contains(target) && inFolder) {
      const nodes = rows.map(monitorKeyNode);
      const toggleFolder = (id: string) => folderTree.toggle(MONITOR_GROUP, id);
      if (handleFolderTreeKey(e, { nodes, index, toggleFolder, focusRow })) return;
      const delta = row.type === "folder" ? reorderShortcutDelta(e) : null;
      if (row.type === "folder" && delta !== null) {
        e.preventDefault();
        e.stopPropagation();
        refocusFolderRef.current = row.folder.id;
        folderTree.moves[MONITOR_GROUP].moveBy(row.folder.id, delta);
        return;
      }
    }
    onNavKeyDown(e);
  };
  return { creatingIn, setCreatingIn, folderRename, onListKeyDown };
}
