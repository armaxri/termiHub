import { FolderOpen, FolderPlus, Pencil, Trash2 } from "lucide-react";
import { MenuItem, MenuSeparator } from "@/components/ui";
import { useRunAfterMenuClose } from "@/components/ui/RowMenu";
import { fileListShortcut } from "@/components/Sidebar/fileListShortcut";
import { localKeyShortcut } from "@/services/localKeys";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { PaneSide } from "@/services/paneTransfer";
import type { FileEntry } from "@/types/connection";

/** Props for {@link PaneRowMenuItems}. */
export interface PaneRowMenuItemsProps {
  side: PaneSide;
  /** The row the menu opened on. */
  entry: FileEntry;
  /** What Delete removes: the selection when the row is in it, else the row. */
  targets: FileEntry[];
  onOpen: (entry: FileEntry) => void;
  onRename: (entry: FileEntry) => void;
  onDelete: (entries: FileEntry[]) => void;
  onNewFolder: () => void;
}

/**
 * A transfer-view row's menu (#6643): its right-click menu and "…" button: the sidebar file menu's tidy-up
 * actions that make sense beside a transfer — open a folder, rename, delete,
 * new folder — with the same labels, icons and keys.
 */
export function PaneRowMenuItems({
  side,
  entry,
  targets,
  onOpen,
  onRename,
  onDelete,
  onNewFolder,
}: PaneRowMenuItemsProps) {
  const prefix = `transfer-pane-${side}-menu`;
  // The rename field opens once the menu has closed, so the menu's focus
  // return never ends it (#7908).
  const afterClose = useRunAfterMenuClose();
  const many = targets.length > 1;
  return (
    <>
      {entry.isDirectory && (
        <MenuItem onSelect={() => onOpen(entry)} data-testid={`${prefix}-open`}>
          <FolderOpen size={ICON_SIZE.sm} /> Open
        </MenuItem>
      )}
      <MenuItem
        disabled={many}
        onSelect={() => afterClose(() => onRename(entry))}
        shortcut={localKeyShortcut("transferList", "rename")}
        data-testid={`${prefix}-rename`}
      >
        <Pencil size={ICON_SIZE.sm} /> Rename
      </MenuItem>
      <MenuItem
        danger
        onSelect={() => onDelete(targets)}
        shortcut={fileListShortcut("delete")}
        data-testid={`${prefix}-delete`}
      >
        <Trash2 size={ICON_SIZE.sm} /> {many ? `Delete ${targets.length} items` : "Delete"}
      </MenuItem>
      <MenuSeparator />
      <PaneNewFolderItem side={side} onNewFolder={onNewFolder} />
    </>
  );
}

/** "New folder" in the current folder; also the menu of the list's empty space. */
export function PaneNewFolderItem({
  side,
  onNewFolder,
}: {
  side: PaneSide;
  onNewFolder: () => void;
}) {
  return (
    <MenuItem onSelect={onNewFolder} data-testid={`transfer-pane-${side}-menu-new-folder`}>
      <FolderPlus size={ICON_SIZE.sm} /> New folder
    </MenuItem>
  );
}
