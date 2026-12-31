import type { ReactNode } from "react";
import { DeleteMenuItem, MenuItem, MenuSeparator } from "@/components/ui";
import type { FolderMoveTarget } from "@/utils/connectionKeyboardMove";
import { MoveToFolderSubmenu } from "./MoveToFolderSubmenu";

/**
 * One run item of a bulk menu (#9818): "Start 2", "Stop 1 (1 is already
 * stopped)", or a bare "Start" while it acts on none (#9969).
 */
export interface BulkRunItem {
  /** Its test id stem: `<prefix>-<id>`. */
  id: string;
  /** Its words, with the count it acts on. */
  label: string;
  icon: ReactNode;
  onSelect: () => void;
  /** Why it is off (#9023): none of the selection is in a state it acts on; shown under it. */
  disabledReason?: string | null;
}

/** Props of {@link BulkRowMenuItems}. */
export interface BulkRowMenuItemsProps {
  /** How many rows the multi-selection holds (more than one). */
  count: number;
  /** What the rows are, plural: "automations", "workspaces". */
  nouns: string;
  /**
   * What runs the selection (#9818), first in the menu, as Connections puts
   * "Connect N" first: the Services list's Start / Stop / Restart N.
   */
  runItems?: readonly BulkRunItem[];
  /** Every folder by its path, for "Move N to folder"; left out where none fits. */
  folderTargets?: readonly FolderMoveTarget[];
  /** Move the whole selection into a folder (`null` = the top level). */
  onMoveToFolder?: (folderId: string | null) => void;
  /** Ask, then delete the whole selection (the shared delete flow, with Undo). */
  onDelete: () => void;
  /** Test id prefix: `<prefix>-move-folder`, `<prefix>-delete`, `<prefix>-<run id>`. */
  testIdPrefix: string;
}

/**
 * A row's menu while it is part of a multi-selection (#9685), in a foldered
 * list other than Connections: its run items, if any (#9818), then "Move N to
 * folder" and "Delete N <nouns>…", the words Connections uses (#6838). What
 * acts on one item (Edit, Rename, Move up / down) is left out: it would act on
 * one row of the selection. A line parts only groups that are there, so the
 * menu never opens on a lone line (#9818).
 */
export function BulkRowMenuItems({
  count,
  nouns,
  runItems = [],
  folderTargets,
  onMoveToFolder,
  onDelete,
  testIdPrefix,
}: BulkRowMenuItemsProps) {
  const canMove = onMoveToFolder !== undefined && folderTargets !== undefined;
  const runs = runItems.length > 0;
  return (
    <>
      {runItems.map((item) => (
        <MenuItem
          key={item.id}
          icon={item.icon}
          onSelect={item.onSelect}
          disabledReason={item.disabledReason}
          // The reason stands under the label while it is off, as the
          // terminal menu's Copy and Paste say theirs, so a mouse user sees
          // it too (#9969); it is read once, as the description.
          description={item.disabledReason ?? undefined}
          data-testid={`${testIdPrefix}-${item.id}`}
        >
          {item.label}
        </MenuItem>
      ))}
      {runs && canMove && <MenuSeparator />}
      {canMove && (
        <MoveToFolderSubmenu
          label={`Move ${count} to folder`}
          currentFolderId={undefined}
          targets={folderTargets}
          onMove={onMoveToFolder}
          testIdPrefix={`${testIdPrefix}-move-folder`}
        />
      )}
      <DeleteMenuItem
        onSelect={onDelete}
        label={`Delete ${count} ${nouns}…`}
        testId={`${testIdPrefix}-delete`}
        separated={runs || canMove}
      />
    </>
  );
}
