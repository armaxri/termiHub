import { MoveMenuItems } from "@/components/ui";
import { MoveToFolderSubmenu } from "./MoveToFolderSubmenu";
import { type FolderMoveTarget } from "@/utils/connectionKeyboardMove";
import type { TreeFolder } from "@/utils/folderTree";

/** Keyboard / menu moves for a folder row (#6839); see `moveFolder` in the store. */
export interface FolderMoveActions {
  /** The folders this folder can move into: every one but itself and its subfolders. */
  targetsFor: (folderId: string) => FolderMoveTarget[];
  /** Whether the folder can move one place up (`-1`) or down (`1`) among its siblings. */
  canMoveBy: (folderId: string, delta: -1 | 1) => boolean;
  /** Move the folder one place up or down among its siblings. */
  moveBy: (folderId: string, delta: -1 | 1) => void;
  /** Move the folder into `parentId` (`null` = the top level), last among its siblings. */
  moveTo: (folderId: string, parentId: string | null) => void;
  /** The folder and its subfolders: where a drag of it cannot drop. */
  subtreeIds: (folderId: string) => ReadonlySet<string>;
  /**
   * Why the folder cannot be dropped on the folder `overId` (#6895), or `null`
   * when it can: into itself, a subfolder, or beside a same-named sibling.
   */
  dropRefusal: (folderId: string, overId: string) => string | null;
  /**
   * The list keeps its folders in name order itself (an agent's, #7496), so
   * there is no Move up / Move down (and no Sort by name) to offer.
   */
  nameOrdered?: boolean;
}

/** Props for {@link FolderMoveMenuItems}. */
export interface FolderMoveMenuItemsProps {
  folder: Pick<TreeFolder, "id" | "parentId">;
  actions: FolderMoveActions;
  /** The test hook prefix of the items (`context-folder` by default). */
  testIdPrefix?: string;
  /** Why the list refuses changes now (an agent reconnecting, #7346), or `null`. */
  disabledReason?: string | null;
}

/**
 * The folder menu's Move to folder ▸, Move up and Move down (#6839), matching
 * the connection moves (#4528). The submenu leaves out the folder itself and
 * its subfolders, since a folder cannot go inside itself; its current parent
 * shows as "current".
 */
export function FolderMoveMenuItems({
  folder,
  actions,
  testIdPrefix = "context-folder",
  disabledReason = null,
}: FolderMoveMenuItemsProps) {
  return (
    <>
      <MoveToFolderSubmenu
        currentFolderId={folder.parentId}
        targets={actions.targetsFor(folder.id)}
        onMove={(parentId) => actions.moveTo(folder.id, parentId)}
        disabledReason={disabledReason}
        testIdPrefix={`${testIdPrefix}-move-folder`}
      />
      {!actions.nameOrdered && (
        <MoveMenuItems
          onMove={(delta) => actions.moveBy(folder.id, delta)}
          canMoveUp={!disabledReason && actions.canMoveBy(folder.id, -1)}
          canMoveDown={!disabledReason && actions.canMoveBy(folder.id, 1)}
          testIdOf={(d) => `${testIdPrefix}-move-${d}`}
        />
      )}
    </>
  );
}
