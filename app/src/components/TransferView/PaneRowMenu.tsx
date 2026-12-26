import { FolderOpen, FolderPlus, Pencil } from "lucide-react";
import { MenuItem, MenuSeparator } from "@/components/ui";
import { useRunAfterMenuClose } from "@/components/ui/RowMenu";
import { DeleteMenuItems } from "@/components/Sidebar/DeleteMenuItems";
import {
  AgentReconnectingMenuNote,
  useAgentChangesBlocked,
  useChangesUnavailableReason,
} from "@/components/Sidebar/AgentReconnectingMenuNote";
import { localKeyShortcut } from "@/services/localKeys";
import {
  FileCopyTextSubmenu,
  ShowInFileManagerItem,
  copyFileText,
  showEntryInFileManager,
} from "@/components/Sidebar/FileEntryMenuRows";
import { getPlatform } from "@/utils/platform";
import { toDisplayPath } from "@/utils/paths";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { PaneSide } from "@/services/paneTransfer";
import type { FileEntry } from "@/types/connection";

/** Why Rename is off for a selection of more than one item. */
export const RENAME_ONE_AT_A_TIME = "Select one item to rename it";

/** Props for {@link PaneRowMenuItems}. */
export interface PaneRowMenuItemsProps {
  side: PaneSide;
  /** The row the menu opened on. */
  entry: FileEntry;
  /** What Delete removes: the selection when the row is in it, else the row. */
  targets: FileEntry[];
  onOpen: (entry: FileEntry) => void;
  onRename: (entry: FileEntry) => void;
  /** Delete `entries`; `permanent` skips the Trash (#8802). */
  onDelete: (entries: FileEntry[], options?: { permanent?: boolean }) => void;
  onNewFolder: () => void;
}

/**
 * A transfer-view row's menu (#6643): its right-click menu and "…" button: the
 * sidebar file menu's actions that make sense beside a transfer — open a
 * folder, show a local entry in the system file manager, "Copy as text ▸ Copy
 * name / Copy path", rename, delete, new folder — with the same labels, icons
 * and keys. The file manager and Copy as text rows are the sidebar's own
 * components (#8390, #8998), so the two menus cannot drift apart. While the pane's
 * session link is down (#8938) the changes are off and the menu's first line
 * says why, as in the sidebar; the off rows stay reachable by the arrows and
 * say it too (#9283).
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
  const blocked = useAgentChangesBlocked();
  const changesReason = useChangesUnavailableReason();
  return (
    <>
      <AgentReconnectingMenuNote blocked={blocked} />
      {entry.isDirectory && (
        <MenuItem onSelect={() => onOpen(entry)} data-testid={`${prefix}-open`}>
          <FolderOpen size={ICON_SIZE.sm} /> Open
        </MenuItem>
      )}
      <ShowInFileManagerItem
        entry={entry}
        local={side === "local"}
        onSelect={() => void showEntryInFileManager(entry)}
        testIdPrefix={prefix}
      />
      {(entry.isDirectory || side === "local") && <MenuSeparator />}
      <FileCopyTextSubmenu
        entry={entry}
        onCopyName={() => void copyFileText("name", entry.name)}
        onCopyPath={() => void copyFileText("path", paneClipboardPath(side, entry.path))}
        testIdPrefix={prefix}
      />
      <MenuSeparator />
      <MenuItem
        disabledReason={changesReason ?? (many ? RENAME_ONE_AT_A_TIME : null)}
        onSelect={() => afterClose(() => onRename(entry))}
        shortcut={localKeyShortcut("transferList", "rename")}
        data-testid={`${prefix}-rename`}
      >
        <Pencil size={ICON_SIZE.sm} /> Rename
      </MenuItem>
      <DeleteMenuItems
        local={side === "local"}
        count={targets.length}
        disabledReason={changesReason}
        onDelete={() => onDelete(targets)}
        onDeletePermanently={() => onDelete(targets, { permanent: true })}
        testIdPrefix={prefix}
      />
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
  // The name field opens once the menu has closed: opened at once, the menu's
  // focus return would end it (#8803).
  const afterClose = useRunAfterMenuClose();
  const changesReason = useChangesUnavailableReason();
  return (
    <MenuItem
      disabledReason={changesReason}
      onSelect={() => afterClose(onNewFolder)}
      data-testid={`transfer-pane-${side}-menu-new-folder`}
    >
      <FolderPlus size={ICON_SIZE.sm} /> New folder
    </MenuItem>
  );
}

/**
 * A path as Copy path hands it on (#7186, #8390): a local Windows path in its
 * native form (`C:\Users`), a remote path verbatim — as the sidebar does.
 */
export function paneClipboardPath(side: PaneSide, path: string): string {
  return toDisplayPath(path, getPlatform(), side === "local" ? "local" : "remote");
}
