import { Folder, FolderInput } from "lucide-react";
import { MenuItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { FolderMoveTarget } from "@/utils/connectionKeyboardMove";

/** Props for {@link MoveToFolderSubmenu}. */
export interface MoveToFolderSubmenuProps {
  /** The trigger's words; "Move to folder" by default ("Move 3 to folder" for a selection). */
  label?: string;
  /**
   * The folder the row is in (`null` = the top level), marked "current" and
   * disabled; `undefined` for a selection, which marks none.
   */
  currentFolderId: string | null | undefined;
  /** The folders it can go into, labelled with their paths. */
  targets: readonly FolderMoveTarget[];
  /** Move it into `folderId` (`null` = the top level). */
  onMove: (folderId: string | null) => void;
  /**
   * Why the trigger is off (an agent that is reconnecting refuses moves,
   * #7346), or `null`: it stays reachable and says why (#9023).
   */
  disabledReason?: string | null;
  /** Prefix of the test hooks: `<prefix>`, `<prefix>-submenu`, `<prefix>-root`, `<prefix>-<id>`. */
  testIdPrefix: string;
}

/**
 * The row menu's "Move to folder ▸" (#4528, #6839), one for every foldered
 * list (#7907): Top level, then every folder by its path, the current one
 * marked and disabled.
 */
export function MoveToFolderSubmenu({
  label = "Move to folder",
  currentFolderId,
  targets,
  onMove,
  disabledReason = null,
  testIdPrefix,
}: MoveToFolderSubmenuProps) {
  const atRoot = currentFolderId === null;
  return (
    <MenuSub>
      <MenuSubTrigger disabledReason={disabledReason} data-testid={testIdPrefix}>
        <FolderInput size={ICON_SIZE.sm} /> {label}
      </MenuSubTrigger>
      <MenuSubContent data-testid={`${testIdPrefix}-submenu`}>
        <MenuItem
          disabled={atRoot}
          onSelect={() => onMove(null)}
          data-testid={`${testIdPrefix}-root`}
        >
          <Folder size={ICON_SIZE.sm} /> Top level
          {atRoot && <span className="ui-menu__hint">current</span>}
        </MenuItem>
        {targets.length > 0 && <MenuSeparator />}
        {targets.map((target) => {
          const isCurrent = currentFolderId === target.id;
          return (
            <MenuItem
              key={target.id}
              disabled={isCurrent}
              onSelect={() => onMove(target.id)}
              data-testid={`${testIdPrefix}-${target.id}`}
            >
              <Folder size={ICON_SIZE.sm} /> {target.label}
              {isCurrent && <span className="ui-menu__hint">current</span>}
            </MenuItem>
          );
        })}
      </MenuSubContent>
    </MenuSub>
  );
}
