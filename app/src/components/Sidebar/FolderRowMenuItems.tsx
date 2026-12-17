import type React from "react";
import { ArrowDownAZ, FolderPlus, Pencil, Plus, Trash2 } from "lucide-react";
import { MenuItem, MenuSeparator } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { localKeyShortcut } from "@/services/localKeys";
import type { TreeFolder } from "@/utils/folderTree";
import { FolderMoveMenuItems, type FolderMoveActions } from "./FolderMoveMenuItems";

/** Props for {@link FolderRowMenuItems}. */
export interface FolderRowMenuItemsProps {
  folder: Pick<TreeFolder, "id" | "parentId">;
  /** The list's "New …" in this folder (e.g. New connection); omit where there is none. */
  newItem?: { label: string; onSelect: () => void; testId: string };
  /** Opens the inline input for a subfolder. */
  onNewSubfolder: () => void;
  /** Starts the inline rename (F2 does the same). */
  onRename: () => void;
  /** Sorts the folder's contents by name (one-shot). */
  onSortByName: () => void;
  /** Starts the shared delete flow: confirm, then Undo (Delete does the same). */
  onDelete: () => void;
  /** Move to folder ▸, Move up, Move down. */
  move: FolderMoveActions;
  /** A list's own items before Rename (Connections: Appearance…). */
  beforeRename?: React.ReactNode;
  /** A list's own items after Sort by name (Connections: Paste). */
  afterSort?: React.ReactNode;
}

/**
 * The folder row's menu, one for every foldered list (#7907): New … and New
 * subfolder, Rename (F2), Sort by name, the moves, and Delete folder. A list
 * adds its own items in the two slots, so the shared ones keep their order and
 * words everywhere.
 */
export function FolderRowMenuItems({
  folder,
  newItem,
  onNewSubfolder,
  onRename,
  onSortByName,
  onDelete,
  move,
  beforeRename,
  afterSort,
}: FolderRowMenuItemsProps) {
  return (
    <>
      {newItem && (
        <MenuItem onSelect={newItem.onSelect} data-testid={newItem.testId}>
          <Plus size={ICON_SIZE.sm} /> {newItem.label}
        </MenuItem>
      )}
      <MenuItem onSelect={onNewSubfolder} data-testid="context-folder-new-subfolder">
        <FolderPlus size={ICON_SIZE.sm} /> New subfolder
      </MenuItem>
      {beforeRename}
      <MenuItem
        onSelect={onRename}
        shortcut={localKeyShortcut("treeRow", "rename")}
        data-testid="context-folder-rename"
      >
        <Pencil size={ICON_SIZE.sm} /> Rename
      </MenuItem>
      <MenuItem onSelect={onSortByName} data-testid="context-folder-sort-by-name">
        <ArrowDownAZ size={ICON_SIZE.sm} /> Sort by name
      </MenuItem>
      {afterSort}
      <MenuSeparator />
      <FolderMoveMenuItems folder={folder} actions={move} />
      <MenuSeparator />
      <MenuItem
        danger
        onSelect={onDelete}
        shortcut={localKeyShortcut("treeRow", "delete")}
        data-testid="context-folder-delete"
      >
        <Trash2 size={ICON_SIZE.sm} /> Delete folder
      </MenuItem>
    </>
  );
}
