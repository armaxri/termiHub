import { Folder, FolderInput, type LucideIcon } from "lucide-react";
import { MenuItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useRowMenuOpener } from "@/components/ui/RowMenu";
import { useMoveFocus } from "@/hooks/useDropFocus";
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
  /** The first entry's words; "Top level" by default (an automation step's list says "Steps"). */
  rootLabel?: string;
  /** The glyph of each entry; a folder by default. */
  itemIcon?: LucideIcon;
  /** The glyph of the trigger; a folder with an arrow by default. */
  triggerIcon?: LucideIcon;
  /** Prefix of the test hooks: `<prefix>`, `<prefix>-submenu`, `<prefix>-root`, `<prefix>-<id>`. */
  testIdPrefix: string;
}

/**
 * The row menu's "Move to folder ▸" (#4528, #6839), one for every foldered
 * list (#7907): Top level, then every folder by its path, the current one
 * marked and disabled. An automation step's "Move to ▸" (#9306) is the same
 * submenu over the automation's step lists.
 *
 * A move keeps focus in the list the way a drop does (#10020, #7991): on the
 * moved row when it still shows, else on the folder it went into, else on
 * the list's roving row. It is the keyboard alternative to the drag (WCAG
 * 2.5.7), so both share one rule and one implementation (`useDropFocus`).
 */
export function MoveToFolderSubmenu({
  label = "Move to folder",
  currentFolderId,
  targets,
  onMove,
  disabledReason = null,
  rootLabel = "Top level",
  itemIcon: ItemIcon = Folder,
  triggerIcon: TriggerIcon = FolderInput,
  testIdPrefix,
}: MoveToFolderSubmenuProps) {
  const atRoot = currentFolderId === null;
  const opener = useRowMenuOpener();
  const moveFocus = useMoveFocus();
  const move = (folderId: string | null) => {
    moveFocus?.onMenuMove(opener(), folderId);
    onMove(folderId);
  };
  return (
    <MenuSub>
      <MenuSubTrigger disabledReason={disabledReason} data-testid={testIdPrefix}>
        <TriggerIcon size={ICON_SIZE.sm} /> {label}
      </MenuSubTrigger>
      <MenuSubContent data-testid={`${testIdPrefix}-submenu`}>
        <MenuItem
          disabled={atRoot}
          onSelect={() => move(null)}
          data-testid={`${testIdPrefix}-root`}
        >
          <ItemIcon size={ICON_SIZE.sm} /> {rootLabel}
          {atRoot && <span className="ui-menu__hint">current</span>}
        </MenuItem>
        {targets.length > 0 && <MenuSeparator />}
        {targets.map((target) => {
          const isCurrent = currentFolderId === target.id;
          return (
            <MenuItem
              key={target.id}
              disabled={isCurrent}
              onSelect={() => move(target.id)}
              data-testid={`${testIdPrefix}-${target.id}`}
            >
              <ItemIcon size={ICON_SIZE.sm} /> {target.label}
              {isCurrent && <span className="ui-menu__hint">current</span>}
            </MenuItem>
          );
        })}
      </MenuSubContent>
    </MenuSub>
  );
}
