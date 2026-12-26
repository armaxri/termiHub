import type React from "react";
import { ArrowDownAZ, FolderPlus, Plus } from "lucide-react";
import { DeleteMenuItem, MenuItem, MenuSeparator, RenameMenuItem } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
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
  /**
   * Sorts the folder's contents by name (one-shot). Omitted where the list
   * keeps name order itself (an agent's, #7496).
   */
  onSortByName?: () => void;
  /** Starts the shared delete flow: confirm, then Undo (Delete does the same). */
  onDelete: () => void;
  /** Move to folder ▸, Move up, Move down. */
  move: FolderMoveActions;
  /** A list's own items before Rename (Connections: Appearance…). */
  beforeRename?: React.ReactNode;
  /** A list's own items after Sort by name (Connections: Paste). */
  afterSort?: React.ReactNode;
  /**
   * Why the list refuses changes now (an agent reconnecting, #7346), or `null`:
   * every item shows, off with that reason (#9023), still reachable by the
   * arrows; the list says it above them too.
   */
  disabledReason?: string | null;
  /**
   * The test hook prefix: `<prefix>-new-subfolder`, `-rename`, `-sort-by-name`,
   * `-move-folder`, `-move-up`/`-down`, `-delete`. `context-folder` by default.
   */
  testIdPrefix?: string;
}

/**
 * The folder row's menu, one for every foldered list (#7907): New … and New
 * subfolder, Rename (F2), Sort by name, the moves, and Delete folder… (the
 * shared row-menu items, #7966). A list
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
  disabledReason = null,
  testIdPrefix = "context-folder",
}: FolderRowMenuItemsProps) {
  return (
    <>
      {newItem && (
        <MenuItem
          disabledReason={disabledReason}
          onSelect={newItem.onSelect}
          data-testid={newItem.testId}
        >
          <Plus size={ICON_SIZE.sm} /> {newItem.label}
        </MenuItem>
      )}
      <MenuItem
        disabledReason={disabledReason}
        onSelect={onNewSubfolder}
        data-testid={`${testIdPrefix}-new-subfolder`}
      >
        <FolderPlus size={ICON_SIZE.sm} /> New subfolder
      </MenuItem>
      {beforeRename}
      <RenameMenuItem
        disabledReason={disabledReason}
        onSelect={onRename}
        testId={`${testIdPrefix}-rename`}
      />
      {onSortByName && (
        <MenuItem
          disabledReason={disabledReason}
          onSelect={onSortByName}
          data-testid={`${testIdPrefix}-sort-by-name`}
        >
          <ArrowDownAZ size={ICON_SIZE.sm} /> Sort by name
        </MenuItem>
      )}
      {afterSort}
      <MenuSeparator />
      <FolderMoveMenuItems
        folder={folder}
        actions={move}
        testIdPrefix={testIdPrefix}
        disabledReason={disabledReason}
      />
      {/* The shared "Delete folder…", after its own separator (#7966). */}
      <DeleteMenuItem
        kind="folder"
        disabledReason={disabledReason}
        onSelect={onDelete}
        testId={`${testIdPrefix}-delete`}
      />
    </>
  );
}
