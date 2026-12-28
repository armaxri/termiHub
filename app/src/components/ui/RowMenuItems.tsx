import { ArrowDown, ArrowUp, History, Pencil, TextCursorInput, Trash2 } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { ICON_SIZE } from "./iconSize";
import { MenuItem, MenuSeparator } from "./Menu";
import { useRunAfterMenuClose } from "./RowMenu";
import { t } from "@/i18n/catalog";
import { localKeyShortcut } from "@/services/localKeys";
import { reorderShortcutHint } from "@/hooks/useListReorder";

/**
 * The shared items of a row menu (#7908). Every saved-item list builds its
 * menu from these for the actions they name, so an action has the same words,
 * icon, key hint and place in every list:
 *
 * - "Edit…" opens the item's editor (Enter, where Enter does that);
 * - "Rename" renames in place (F2);
 * - "Duplicate" saves a copy;
 * - "Show in History" shows the item's runs;
 * - "Move up" / "Move down" reorder the row (Ctrl/Cmd+Shift+Up/Down, #7906);
 * - "Delete…" comes last, after a separator, in the danger style (Delete).
 *
 * The key hints come from the one keymap (`services/localKeys.ts`).
 */
export interface RowMenuItemProps {
  /** What choosing the item does. */
  onSelect: () => void;
  /** Test hook. */
  testId?: string;
  /**
   * Why the item is off (#9023), or `null` while it is on: it stays reachable
   * by the arrows and says why (an agent reconnecting, #7346).
   */
  disabledReason?: string | null;
  /**
   * The item's words for a multi-selection ("Delete 3 connections…"); the
   * shared word otherwise.
   */
  label?: string;
}

/** "Edit…": opens the item's editor. */
export function EditMenuItem({
  onSelect,
  testId,
  disabledReason,
  label,
  enterOpens = false,
  shortcut,
}: RowMenuItemProps & {
  /** Show Enter as its key: Enter on the row opens the editor too. */
  enterOpens?: boolean;
  /** The key that opens the editor from the row, where it is not Enter (an agent's F2). */
  shortcut?: string;
}) {
  return (
    <MenuItem
      icon={<Pencil size={ICON_SIZE.sm} />}
      onSelect={onSelect}
      disabledReason={disabledReason}
      shortcut={shortcut ?? (enterOpens ? localKeyShortcut("listRow", "activate") : undefined)}
      data-testid={testId}
    >
      {label ?? t("rowMenu.edit")}
    </MenuItem>
  );
}

/** "Rename": turns the row's name into an inline field (F2). */
export function RenameMenuItem({ onSelect, testId, disabledReason }: RowMenuItemProps) {
  // The field opens once the menu has closed, so the menu's focus return
  // never ends the rename.
  const afterClose = useRunAfterMenuClose();
  return (
    <MenuItem
      icon={<TextCursorInput size={ICON_SIZE.sm} />}
      onSelect={() => afterClose(onSelect)}
      disabledReason={disabledReason}
      shortcut={localKeyShortcut("listRow", "rename")}
      data-testid={testId}
    >
      {t("rowMenu.rename")}
    </MenuItem>
  );
}

/** "Duplicate": saves a copy of the item, with the shared duplicate glyph (#8419). */
export function DuplicateMenuItem({
  onSelect,
  testId,
  disabledReason,
  label,
  shortcut,
}: RowMenuItemProps & {
  /** Its key, in a list that duplicates with one (the connection tree's Mod+D). */
  shortcut?: string;
}) {
  return (
    <MenuItem
      icon={<MEANING_ICONS.duplicate size={ICON_SIZE.sm} />}
      onSelect={onSelect}
      disabledReason={disabledReason}
      shortcut={shortcut}
      data-testid={testId}
    >
      {label ?? t("rowMenu.duplicate")}
    </MenuItem>
  );
}

/** "Show in History": the item's runs in the History list. */
export function ShowInHistoryMenuItem({ onSelect, testId, disabledReason }: RowMenuItemProps) {
  return (
    <MenuItem
      icon={<History size={ICON_SIZE.sm} />}
      onSelect={onSelect}
      disabledReason={disabledReason}
      data-testid={testId}
    >
      {t("rowMenu.showInHistory")}
    </MenuItem>
  );
}

/** Props of {@link MoveMenuItems}. */
export interface MoveMenuItemsProps {
  /** Move the row one place up (`-1`) or down (`1`). */
  onMove: (delta: -1 | 1) => void;
  /** Whether it can move up / down (first / last rows cannot). */
  canMoveUp: boolean;
  canMoveDown: boolean;
  /** Test ids of the two items, from their direction. */
  testIdOf: (direction: "up" | "down") => string;
}

/**
 * "Move up" / "Move down": the menu form of the reorder keys (#7906), the same
 * in every list with a user order.
 */
export function MoveMenuItems({ onMove, canMoveUp, canMoveDown, testIdOf }: MoveMenuItemsProps) {
  return (
    <>
      <MenuItem
        icon={<ArrowUp size={ICON_SIZE.sm} />}
        disabled={!canMoveUp}
        onSelect={() => onMove(-1)}
        shortcut={reorderShortcutHint("Up")}
        data-testid={testIdOf("up")}
      >
        {t("rowMenu.moveUp")}
      </MenuItem>
      <MenuItem
        icon={<ArrowDown size={ICON_SIZE.sm} />}
        disabled={!canMoveDown}
        onSelect={() => onMove(1)}
        shortcut={reorderShortcutHint("Down")}
        data-testid={testIdOf("down")}
      >
        {t("rowMenu.moveDown")}
      </MenuItem>
    </>
  );
}

/** What a {@link DeleteMenuItem} deletes, which picks its words. */
export type DeleteMenuItemKind = "item" | "folder" | "historyEntry" | "plugin";

const DELETE_LABELS = {
  item: "rowMenu.delete",
  folder: "rowMenu.deleteFolder",
  historyEntry: "rowMenu.removeFromHistory",
  plugin: "rowMenu.uninstall",
} as const;

/**
 * "Delete…": always the menu's last item, after a separator, in the danger
 * style. It starts the shared delete flow (confirm, then Undo). A history
 * entry is removed, not deleted, and asks nothing: "Remove from history". A
 * plugin is uninstalled, which cannot be undone: "Uninstall…" asks first.
 */
export function DeleteMenuItem({
  onSelect,
  testId,
  disabledReason,
  label,
  kind = "item",
  separated = true,
}: RowMenuItemProps & {
  /**
   * A folder says "Delete folder…", a history entry "Remove from history", a
   * plugin "Uninstall…".
   */
  kind?: DeleteMenuItemKind;
  /**
   * The line above it, default on. Off where nothing comes before it, so a
   * menu never opens on a lone line (#9818).
   */
  separated?: boolean;
}) {
  return (
    <>
      {separated && <MenuSeparator />}
      <MenuItem
        icon={<Trash2 size={ICON_SIZE.sm} />}
        danger
        onSelect={onSelect}
        disabledReason={disabledReason}
        shortcut={localKeyShortcut("listRow", "delete")}
        data-testid={testId}
      >
        {label ?? t(DELETE_LABELS[kind])}
      </MenuItem>
    </>
  );
}
