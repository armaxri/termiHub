import { DeleteMenuItem } from "@/components/ui";
import type { FolderMoveTarget } from "@/utils/connectionKeyboardMove";
import { MoveToFolderSubmenu } from "./MoveToFolderSubmenu";

/** Props of {@link BulkRowMenuItems}. */
export interface BulkRowMenuItemsProps {
  /** How many rows the multi-selection holds (more than one). */
  count: number;
  /** What the rows are, plural: "automations", "workspaces". */
  nouns: string;
  /** Every folder by its path, for "Move N to folder"; left out where none fits. */
  folderTargets?: readonly FolderMoveTarget[];
  /** Move the whole selection into a folder (`null` = the top level). */
  onMoveToFolder?: (folderId: string | null) => void;
  /** Ask, then delete the whole selection (the shared delete flow, with Undo). */
  onDelete: () => void;
  /** Test id prefix: `<prefix>-move-folder`, `<prefix>-delete`. */
  testIdPrefix: string;
}

/**
 * A row's menu while it is part of a multi-selection (#9685), in a foldered
 * list other than Connections: "Move N to folder" and "Delete N <nouns>…", the
 * words Connections uses (#6838). What acts on one item (Run, Edit, Rename,
 * Move up / down) is left out: it would act on one row of the selection.
 */
export function BulkRowMenuItems({
  count,
  nouns,
  folderTargets,
  onMoveToFolder,
  onDelete,
  testIdPrefix,
}: BulkRowMenuItemsProps) {
  return (
    <>
      {onMoveToFolder && folderTargets && (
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
      />
    </>
  );
}
