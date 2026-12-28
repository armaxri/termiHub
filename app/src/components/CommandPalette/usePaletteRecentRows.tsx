import { useCallback, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { Trash2 } from "lucide-react";
import { ConfirmDialog, DeleteMenuItem, MenuItem } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useRunAfterMenuClose } from "@/components/ui/RowMenu";
import { clearHistoryMessage } from "@/components/RecentSessionsSidebar/ClearSessionHistoryDialog";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";
import { clearAllPaletteRecents, removePaletteRecent } from "./paletteRecents";
import type { PaletteEntry, PaletteSection } from "./paletteEntry";

/** What the palette's "Recent" rows offer (#9780). */
export interface PaletteRecentRows {
  /** The keys of the rows listed under "Recent" right now. */
  keys: ReadonlySet<string>;
  /** Remove one row from the list, with Undo: the menu's item and Delete. */
  remove: (entry: PaletteEntry) => void;
  /** A Recent row's one menu: right-click, "…" and Shift+F10 show it. */
  menuOf: (entry: PaletteEntry) => ReactNode;
  /** The clear confirmation; render it once. */
  dialog: ReactElement;
}

/** How the clear confirmation names the picks. */
const PICKS = { one: "recent pick", many: "recent picks" };

/**
 * "Clear history…", as Recent sessions' toolbar names it: it opens the
 * confirmation once the row menu has closed, so the menu's focus return does
 * not race the dialog's.
 */
function ClearHistoryMenuItem({ onSelect, testId }: { onSelect: () => void; testId: string }) {
  const afterClose = useRunAfterMenuClose();
  return (
    <MenuItem
      icon={<Trash2 size={ICON_SIZE.sm} />}
      danger
      onSelect={() => afterClose(onSelect)}
      data-testid={testId}
    >
      Clear history…
    </MenuItem>
  );
}

/**
 * The palette's Recent rows get what Recent sessions' rows have (#9780): one
 * row is removed through the shared delete flow, without asking and with
 * Undo, worded "Remove from history"; the whole list is cleared through the
 * same confirmation wording ("Remove all 5 recent picks? This cannot be
 * undone.", "Clear history").
 */
export function usePaletteRecentRows(sections: readonly PaletteSection[]): PaletteRecentRows {
  const recent = useMemo(
    () => sections.find((section) => section.id === "recent")?.entries ?? [],
    [sections]
  );
  const keys = useMemo(() => new Set(recent.map((entry) => entry.key)), [recent]);
  const [confirmClear, setConfirmClear] = useState(false);

  // The one delete flow (#7909), as Recent sessions' remove: the row going
  // away is the confirmation (#5859), and the toast offers Undo.
  const removal = useUndoableDelete<PaletteEntry>({
    entity: "historyEntry",
    confirm: false,
    describe: (entry) => ({ name: entry.label }),
    removal: {
      removeNow: (entry) => removePaletteRecent(entry.key),
      toastTestId: "palette-recent-remove-undo-toast",
    },
  });
  const remove = removal.request;

  const menuOf = useCallback(
    (entry: PaletteEntry) => (
      <>
        <ClearHistoryMenuItem
          onSelect={() => setConfirmClear(true)}
          testId={`command-palette-recent-menu-clear-${entry.key}`}
        />
        <DeleteMenuItem
          kind="historyEntry"
          onSelect={() => remove(entry)}
          testId={`command-palette-recent-menu-remove-${entry.key}`}
        />
      </>
    ),
    [remove]
  );

  const close = useCallback(() => setConfirmClear(false), []);
  const handleConfirm = useCallback(() => {
    setConfirmClear(false);
    clearAllPaletteRecents();
  }, []);

  const dialog = (
    <ConfirmDialog
      confirmVariant="danger"
      open={confirmClear}
      title="Clear palette history?"
      variant="danger"
      message={clearHistoryMessage(recent.length, PICKS)}
      confirmLabel="Clear history"
      testIdBase="clear-palette-history"
      onConfirm={handleConfirm}
      onCancel={close}
    />
  );

  return { keys, remove, menuOf, dialog };
}
