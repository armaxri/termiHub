import { ArrowDown, ArrowUp, Folder, FolderInput } from "lucide-react";
import { MenuItem, MenuSub, MenuSubContent, MenuSubTrigger, MenuSeparator } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { moveShortcutHint, type FolderMoveTarget } from "@/utils/connectionKeyboardMove";
import type { ConnectionFolder } from "@/types/connection";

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
}

/** Props for {@link FolderMoveMenuItems}. */
export interface FolderMoveMenuItemsProps {
  folder: ConnectionFolder;
  actions: FolderMoveActions;
}

/**
 * The folder menu's Move to folder ▸, Move up and Move down (#6839), matching
 * the connection moves (#4528). The submenu leaves out the folder itself and
 * its subfolders, since a folder cannot go inside itself; its current parent
 * shows as "current".
 */
export function FolderMoveMenuItems({ folder, actions }: FolderMoveMenuItemsProps) {
  const atRoot = folder.parentId === null;
  const targets = actions.targetsFor(folder.id);
  return (
    <>
      <MenuSub>
        <MenuSubTrigger data-testid="context-folder-move-folder">
          <FolderInput size={ICON_SIZE.sm} /> Move to folder
        </MenuSubTrigger>
        <MenuSubContent data-testid="context-folder-move-folder-submenu">
          <MenuItem
            disabled={atRoot}
            onSelect={() => actions.moveTo(folder.id, null)}
            data-testid="context-folder-move-folder-root"
          >
            <Folder size={ICON_SIZE.sm} /> Top level
            {atRoot && <span className="ui-menu__hint">current</span>}
          </MenuItem>
          {targets.length > 0 && <MenuSeparator />}
          {targets.map((target) => {
            const isCurrent = folder.parentId === target.id;
            return (
              <MenuItem
                key={target.id}
                disabled={isCurrent}
                onSelect={() => actions.moveTo(folder.id, target.id)}
                data-testid={`context-folder-move-folder-${target.id}`}
              >
                <Folder size={ICON_SIZE.sm} /> {target.label}
                {isCurrent && <span className="ui-menu__hint">current</span>}
              </MenuItem>
            );
          })}
        </MenuSubContent>
      </MenuSub>
      <MenuItem
        disabled={!actions.canMoveBy(folder.id, -1)}
        onSelect={() => actions.moveBy(folder.id, -1)}
        data-testid="context-folder-move-up"
      >
        <ArrowUp size={ICON_SIZE.sm} /> Move up
        <span className="ui-menu__hint">{moveShortcutHint("Up")}</span>
      </MenuItem>
      <MenuItem
        disabled={!actions.canMoveBy(folder.id, 1)}
        onSelect={() => actions.moveBy(folder.id, 1)}
        data-testid="context-folder-move-down"
      >
        <ArrowDown size={ICON_SIZE.sm} /> Move down
        <span className="ui-menu__hint">{moveShortcutHint("Down")}</span>
      </MenuItem>
    </>
  );
}
