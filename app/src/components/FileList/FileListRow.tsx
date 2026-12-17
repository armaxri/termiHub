import { RowMenu, ROW_FOCUS_CLASS, rowActionsClassName, rowClassName } from "@/components/ui";
import type { RowMenuItems } from "@/components/ui/RowMenu";
import type { FileEntry } from "@/types/connection";
import { isContextMenuShortcut, openContextMenuFromKeyboard } from "@/utils/contextMenuKey";
import { reorderRowClassName } from "@/hooks/useListReorder";
import { fileDropClassName, useFileRowDnd } from "./fileListDnd";
import "./FileList.css";

/** Props for {@link FileListRow}. */
export interface FileListRowProps {
  entry: FileEntry;
  /** Offset of the row's virtual slot in the list, in px. */
  top: number;
  selected: boolean;
  /** Whether the row holds the list's roving cursor (tab stop). */
  current: boolean;
  /** Ref callback so the list can move focus to this row's option. */
  rowRef: (el: HTMLButtonElement | null) => void;
  /** The list sits on `--bg-secondary` (the Transfer panes). */
  onSecondary?: boolean;
  /** Test hook of the option. */
  testId: string;
  /** Screen-reader name of the option; the visible text when left out. */
  ariaLabel?: string;
  /** The row's keys (`aria-keyshortcuts`), from the shared table in services/localKeys.ts. */
  ariaKeyShortcuts?: string;
  /** Extra class on the row (the surface's own layout hooks). */
  className?: string;
  /** Extra class on the option. */
  optionClassName?: string;
  onClick: (e: React.MouseEvent) => void;
  /** Right-click: select the row unless it already is (the menu acts on the selection). */
  onContextMenu: () => void;
  onDoubleClick: () => void;
  /** What dragging the row carries. */
  dragEntries: FileEntry[];
  /** The list the row belongs to (a Transfer pane's side). */
  dragOrigin?: string;
  /** The row neither drags nor takes drops (a name that is not valid UTF-8, #7735). */
  dragDisabled?: boolean;
  /** The row's unique address (two names can share a lossy path, #7824). */
  address?: string;
  /** The row's one item list: its right-click menu and its "…" button (#7908). */
  menuItems: RowMenuItems;
  /** Accessible name of the "…" button. */
  menuLabel: string;
  /** Test hook of the "…" button. */
  menuTestId: string;
  /** The row's cells (icon, name, Modified, Size). */
  children: React.ReactNode;
  /** Shown beside the option inside the row (a hover overlay). */
  trailing?: React.ReactNode;
}

/**
 * One row of the one file list (#7911), shared by the File browser and the
 * Transfer panes: a multi-selectable listbox option with roving focus, the
 * shared row look (`ui-row`, #7905), drag source and (for a folder) drop
 * target, and the one row menu (#7908) on right-click, Shift+F10 / the Menu
 * key and its hover "…" button. The cells are the surface's.
 */
export function FileListRow({
  entry,
  top,
  selected,
  current,
  rowRef,
  onSecondary = false,
  testId,
  ariaLabel,
  ariaKeyShortcuts,
  className,
  optionClassName,
  onClick,
  onContextMenu,
  onDoubleClick,
  dragEntries,
  dragOrigin,
  dragDisabled = false,
  address,
  menuItems,
  menuLabel,
  menuTestId,
  children,
  trailing,
}: FileListRowProps) {
  const dnd = useFileRowDnd(entry, dragEntries, {
    origin: dragOrigin,
    disabled: dragDisabled,
    address,
  });
  const rowClass = [
    "file-list__row",
    rowClassName({ selected, onSecondary, reveal: true }),
    // The shared drag look (#7993): the dragged rows dim, a folder row shows
    // whether the drop would land in it or be refused.
    reorderRowClassName({ dragging: dnd.isDragging }),
    fileDropClassName(dnd.highlight),
    className,
  ]
    .filter(Boolean)
    .join(" ");

  /**
   * Keyboard path to the row's actions (#4559): Shift+F10 or the ContextMenu
   * key opens the right-click menu. WKWebView has no Menu key and does not
   * turn Shift+F10 into a `contextmenu` event, so the row synthesizes one.
   */
  const openMenuFromKeyboard = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!isContextMenuShortcut(e)) return;
    e.preventDefault();
    openContextMenuFromKeyboard(e.currentTarget);
  };

  // The slot offset sits on a wrapper, never on the row: dnd-kit measures a
  // droppable without its own transform.
  return (
    <div
      className="file-list__slot"
      role="presentation"
      style={{ transform: `translateY(${top}px)` }}
    >
      <RowMenu
        items={menuItems}
        label={menuLabel}
        buttonTestId={menuTestId}
        buttonClassName={`file-list__menu-reveal ${rowActionsClassName()}`}
        buttonPointerOnly
      >
        {(more) => (
          <div
            ref={dnd.setNodeRef}
            className={rowClass}
            data-drop-highlight={dnd.highlight ?? undefined}
            {...dnd.listeners}
          >
            <button
              ref={rowRef}
              type="button"
              className={[ROW_FOCUS_CLASS, "file-list__option", optionClassName]
                .filter(Boolean)
                .join(" ")}
              // An option of the multi-selectable file listbox (#4349, #4559);
              // the "…" button beside it is hidden from assistive tech and the
              // Tab order, so the listbox only owns options.
              role="option"
              aria-selected={selected}
              aria-label={ariaLabel}
              aria-keyshortcuts={ariaKeyShortcuts}
              tabIndex={current ? 0 : -1}
              onKeyDown={openMenuFromKeyboard}
              onClick={onClick}
              onContextMenu={onContextMenu}
              onDoubleClick={onDoubleClick}
              // Mirrored from the row so the option's test id exposes the drop
              // state (the bridge's dragTo `observe` reads it mid-drag, #4007).
              data-drop-highlight={dnd.highlight ?? undefined}
              data-testid={testId}
            >
              {children}
            </button>
            {trailing}
            <div className="file-list__row-menu">{more}</div>
          </div>
        )}
      </RowMenu>
    </div>
  );
}
