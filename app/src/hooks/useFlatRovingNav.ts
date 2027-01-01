import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { reorderKeyShortcuts, reorderShortcutDelta } from "./useListReorder";
import { useRovingListNav } from "./useRovingListNav";
import { handleTreeRowActionKey, treeRowKeyShortcuts } from "@/utils/treeRowKeys";
import type { TreeSelectionResult } from "./useTreeSelection";
import { handleSelectionKey, isForeignEscape } from "@/components/Sidebar/connectionSelection";

/**
 * Roving-tabindex props for a single row, spread-friendly for the row element.
 * The `ref` is passed separately (React reserves `ref`); everything else can be
 * spread onto the row.
 */
export interface FlatRovingItemProps<E extends HTMLElement> {
  /** Wires the row into the roving-nav focus tracking. */
  ref: (el: E | null) => void;
  /** `0` for the active row, `-1` for the rest (roving-tabindex). */
  tabIndex: number;
  /** Sync the roving active index when the row gains DOM focus (Tab/click). */
  onFocus: () => void;
  /** Tree row semantics — the list container carries `role="tree"`. */
  role: "treeitem";
  /** Flat list, so every row is a top-level tree node. */
  "aria-level": number;
  /** The row's keys for screen readers: Shift+F10, and F2 / Delete / Space where offered. */
  "aria-keyshortcuts": string;
  /** The row's index, so the list's key handler knows which row a key is on. */
  "data-roving-index": number;
}

/**
 * {@link FlatRovingItemProps} plus whether the row is the one the user picked
 * (#8143), for the shared sidebar rows (`TreeListRow`, `AutomationRow`), which
 * draw the selection from it and keep it off the DOM.
 */
export interface FlatRovingRowProps<E extends HTMLElement> extends FlatRovingItemProps<E> {
  /**
   * Whether the row is drawn selected. In a list with a multi-selection it is
   * in the selection (an empty one draws none, as in Connections, #10009);
   * in a single-select list it is the row the user picked (`selectedIndex`).
   */
  selected: boolean;
  /**
   * A press picks the row even where a click does not focus a button (WebKit),
   * so the selection follows the pointer as it does in Connections.
   */
  onPointerDown: () => void;
  /**
   * The row's click, in a list with a multi-selection ({@link FlatListSelection}):
   * Ctrl/Cmd+click toggles the row, Shift+click selects the range, a plain
   * click selects the row alone. Absent in a single-select list.
   */
  onClick?: (event: React.MouseEvent) => void;
}

/**
 * The multi-selection of a foldered list (#9685), the one Connections has
 * (#6838): `useTreeSelection` over the list's selectable rows. With it the list
 * takes Ctrl/Cmd+click, Shift+click, Shift+ArrowUp/Down, Ctrl/Cmd+Space,
 * Ctrl/Cmd+A and Escape the way the Connections tree does.
 */
export interface FlatListSelection<T> {
  /** The list's selection, from `useTreeSelection(selectableIds)`. */
  selection: TreeSelectionResult;
  /** The id `item` joins a selection by, or `null` where it cannot (a folder). */
  idOf: (item: T) => string | null;
}

/**
 * The row keys a flat list offers besides moving and Enter (#7908). They act
 * only while the row itself has focus (never a button or field inside it):
 *
 * - Shift+F10 / the Menu key open the row's menu (always);
 * - F2 starts the inline rename, where the item has a name to change;
 * - Delete / Backspace start the shared delete flow (confirm, then Undo);
 * - Space runs the row's run control, where it has one (#9554).
 */
export interface FlatRowKeyActions<T> {
  /** Start renaming the item in place (F2). Omit where it has no name to change. */
  onRename?: (item: T, index: number, row: HTMLElement) => void;
  /** Start the item's delete flow (Delete / Backspace). Omit where it cannot be deleted. */
  onDelete?: (item: T, index: number, row: HTMLElement) => void;
  /**
   * Run the item's run control (Space, `ROW_RUN_KEY`): whatever its hover
   * action does now — Run / Stop, Switch on / off (#9554). Omit in a list
   * whose rows have none.
   */
  onRun?: (item: T, index: number, row: HTMLElement) => void;
  /**
   * Whether the item has a run control, where only some rows do (a folder has
   * none). Space passes on, and the row does not announce it, where it has not.
   * Defaults to every item when {@link onRun} is given.
   */
  canRun?: (item: T) => boolean;
  /**
   * Move the item one row up (`-1`) or down (`1`): Ctrl/Cmd+Shift+ArrowUp/Down,
   * the shared reorder keys (#7906). Omit in a list without a user order. The
   * moved row keeps focus.
   */
  onMove?: (item: T, delta: -1 | 1) => void;
  /**
   * The list's multi-selection (#9685). Omit in a single-select list. Plain
   * arrow keys then move focus without touching it, as in Connections.
   */
  select?: FlatListSelection<T>;
}

/** Public surface of {@link useFlatRovingNav}. */
export interface FlatRovingNav<E extends HTMLElement> {
  /** Roving-tabindex active index into the items array. */
  activeIndex: number;
  /**
   * The row the user picked (#8143): the active row once a row of the list has
   * had focus (a click, the arrow keys, Tab into the list), else `-1`. The
   * active row alone is only the list's Tab entry point and is not selected.
   */
  selectedIndex: number;
  /**
   * Keyboard handler for the list container that wraps the roving rows. Covers
   * arrow/Home/End movement, Enter to activate, and type-ahead jumping.
   */
  onKeyDown: (e: React.KeyboardEvent) => void;
  /** Roving-tabindex props (ref, tabIndex, onFocus) for the row at `index`. */
  getItemProps: (index: number) => FlatRovingItemProps<E>;
  /**
   * {@link getItemProps} plus `selected` (#8143), for a shared sidebar row that
   * draws the selection. Never spread it onto a DOM element directly.
   */
  getRowProps: (index: number) => FlatRovingRowProps<E>;
  /** Move roving focus to the row at `index` (e.g. back after a rename). */
  focusRow: (index: number) => void;
}

/**
 * Roving-tabindex keyboard navigation for a flat sidebar list (Services,
 * Workspaces, …). A thin adapter over {@link useRovingListNav}: the caller
 * supplies an `onActivate` (Enter / activation) handler and, for a list with a
 * multi-selection, `actions.select` ({@link FlatListSelection}); without it the
 * list is single-select.
 *
 * Wire it up by spreading {@link FlatRovingNav.getItemProps} onto each row and
 * attaching {@link FlatRovingNav.onKeyDown} to the row container. Arrow keys move
 * focus, Enter activates, and printable characters type-ahead by label. The row
 * keys every saved-item list shares (#7908) go through `handleTreeRowActionKey`,
 * as in the trees: Shift+F10 / the Menu key open the row's menu, F2 renames and
 * Delete / Backspace delete, as `actions` offers.
 *
 * @param items - Rows in display order (the single source of order for both the
 *   rendered rows and keyboard navigation).
 * @param getLabel - Extracts the type-ahead label (usually the display name).
 * @param onActivate - Invoked for Enter on the focused row.
 * @param actions - The row's F2 and Delete actions, see {@link FlatRowKeyActions}.
 */
export function useFlatRovingNav<T, E extends HTMLElement = HTMLElement>(
  items: T[],
  getLabel: (item: T) => string,
  onActivate: (item: T, index: number) => void,
  actions: FlatRowKeyActions<T> = {}
): FlatRovingNav<E> {
  const { activeIndex, setActiveIndex, getRowRef, makeKeyDownHandler, focusRow } = useRovingListNav<
    T,
    E
  >(items, getLabel);
  // Whether the user has put focus in the list yet (#8143). Until then the
  // roving row is only the Tab entry point, not a selection.
  const [picked, setPicked] = useState(false);
  // Read at key time, so callers need not memoize their actions.
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const canRename = actions.onRename !== undefined;
  const canDelete = actions.onDelete !== undefined;
  const canMove = actions.onMove !== undefined;
  const hasRun = actions.onRun !== undefined;
  // The row a move left focus for: it keeps focus at its new place once the
  // re-ordered list renders.
  const refocusIndexRef = useRef<number | null>(null);
  useEffect(() => {
    const index = refocusIndexRef.current;
    if (index === null) return;
    refocusIndexRef.current = null;
    focusRow(index);
  }, [items, focusRow]);

  const selection = actions.select?.selection;
  const idOf = actions.select?.idOf;
  // Plain navigation moves focus without touching the multi-selection (APG
  // tree), so the range/single callbacks stay inert; Ctrl/Cmd+A and Escape
  // reach the selection where the list has one (#9685).
  const navKeyDown = useMemo(
    () =>
      makeKeyDownHandler({
        onActivate,
        onNavigateUp: () => {},
        onRename: () => {},
        onSelectAll: selection?.selectAll ?? (() => {}),
        onClearSelection: selection?.clearSelection ?? (() => {}),
        getAnchorIndex: () => -1,
        onSelectRange: () => {},
        // A single selection follows the focus, so a Shift or Ctrl/Cmd range
        // starts from the row the user sees picked; a multi-selection stays.
        onSelectSingle: (item) => {
          const select = actionsRef.current.select;
          if (!select || select.selection.selectedIds.size > 1) return;
          const id = select.idOf(item);
          if (id === null) select.selection.clearSelection();
          else select.selection.selectSingle(id);
        },
      }),
    [makeKeyDownHandler, onActivate, selection?.selectAll, selection?.clearSelection]
  );

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const target = e.target as HTMLElement;
      // A row's menu is portaled out of the list; its keys are its own.
      if (!(e.currentTarget as Node).contains(target)) return;
      // So is an Escape a dialog, menu or field handled (#9721).
      if (isForeignEscape(e)) return;
      const index = Number(target.dataset?.rovingIndex);
      const item = Number.isInteger(index) ? items[index] : undefined;
      if (item !== undefined) {
        const { onRename, onDelete, onRun, canRun } = actionsRef.current;
        const runs = onRun !== undefined && (canRun?.(item) ?? true);
        const handled = handleTreeRowActionKey(
          e as React.KeyboardEvent<HTMLElement>,
          {
            onRename: onRename && ((row) => onRename(item, index, row)),
            onDelete: onDelete && ((row) => onDelete(item, index, row)),
            onRun: runs ? (row) => onRun(item, index, row) : undefined,
          },
          target
        );
        if (handled) return;
        // Keyboard multi-select (#9685): the selection keys every list shares
        // with Connections, from one helper (#9723).
        const select = actionsRef.current.select;
        if (
          select &&
          handleSelectionKey(e, {
            items,
            index,
            idOf: select.idOf,
            selection: select.selection,
            focusRow,
          })
        )
          return;
        const delta = actionsRef.current.onMove ? reorderShortcutDelta(e) : null;
        if (delta !== null) {
          e.preventDefault();
          e.stopPropagation();
          const next = index + delta;
          if (next < 0 || next >= items.length) return;
          refocusIndexRef.current = next;
          actionsRef.current.onMove?.(item, delta);
          return;
        }
      }
      // Backspace is a delete key here, never "go up": a flat list has no parent.
      if (e.key === "Backspace") return;
      // Enter on a button inside a row (its "…", its Edit) is that button's.
      if (e.key === "Enter" && item === undefined && target.closest?.("[data-roving-index]"))
        return;
      navKeyDown(e);
    },
    [items, navKeyDown, focusRow]
  );

  // Whether the row at `index` has a run control, for its aria-keyshortcuts.
  // Read from the ref, so an inline `canRun` does not re-create every row's props.
  const runsAt = useCallback(
    (index: number) => {
      const item = items[index];
      return item !== undefined && (actionsRef.current.canRun?.(item) ?? true);
    },
    [items]
  );

  const getItemProps = useCallback(
    (index: number): FlatRovingItemProps<E> => ({
      ref: getRowRef(index),
      tabIndex: index === activeIndex ? 0 : -1,
      onFocus: () => {
        setActiveIndex(index);
        setPicked(true);
        // A row that cannot be selected (a folder) takes a single selection
        // with it, so only the picked row shows selected (#9685).
        const select = actionsRef.current.select;
        const item = items[index];
        if (select && item !== undefined && select.idOf(item) === null) {
          if (select.selection.selectedIds.size === 1) select.selection.clearSelection();
        }
      },
      role: "treeitem",
      "aria-level": 1,
      "aria-keyshortcuts": [
        treeRowKeyShortcuts({
          rename: canRename,
          delete: canDelete,
          run: hasRun && runsAt(index),
        }),
        canMove ? reorderKeyShortcuts() : "",
      ]
        .filter(Boolean)
        .join(" "),
      "data-roving-index": index,
    }),
    [getRowRef, activeIndex, setActiveIndex, canRename, canDelete, canMove, hasRun, runsAt, items]
  );

  // A selection emptied (Clear, Escape, a bulk move or delete) drops the pick
  // too (#10009): the row pressed before it is no range anchor any more. The
  // row keeps focus and stays the Tab stop; focusing a row picks it again.
  const selectionSize = selection?.selectedIds.size ?? 0;
  const prevSelectionSizeRef = useRef(selectionSize);
  useEffect(() => {
    if (prevSelectionSizeRef.current > 0 && selectionSize === 0) setPicked(false);
    prevSelectionSizeRef.current = selectionSize;
  }, [selectionSize]);

  const selectedIndex = picked ? activeIndex : -1;
  // The row that was picked before a press, for a click that extends from it.
  const pickedBeforePressRef = useRef<T | undefined>(undefined);
  const getRowProps = useCallback(
    (index: number): FlatRovingRowProps<E> => {
      const item = items[index];
      const id = item !== undefined && idOf ? idOf(item) : null;
      const props: FlatRovingRowProps<E> = {
        ...getItemProps(index),
        // A list with a multi-selection draws its rows from the selection
        // alone, as Connections does: an empty one draws none (#10009). The
        // focused row shows by its focus ring. A single-select list draws the
        // picked row (#8143).
        selected: selection
          ? id !== null && selection.selectedIds.has(id)
          : index === selectedIndex,
        onPointerDown: () => {
          pickedBeforePressRef.current = selectedIndex >= 0 ? items[selectedIndex] : undefined;
          setActiveIndex(index);
          setPicked(true);
        },
      };
      if (selection && idOf && id !== null) {
        props.onClick = (event) => {
          const before = pickedBeforePressRef.current;
          const beforeId = before === undefined ? null : idOf(before);
          const toggle = event.ctrlKey || event.metaKey;
          // Nothing selected yet (focus came by Tab): the picked row is the
          // anchor of a range and stays in a toggled selection (#9685).
          if (selection.selectedIds.size === 0 && beforeId !== null && beforeId !== id) {
            if (event.shiftKey && !toggle) return selection.extendTo(id, beforeId);
            if (toggle) selection.selectSingle(beforeId);
          }
          selection.handleItemClick(id, event);
        };
      }
      return props;
    },
    [getItemProps, selectedIndex, setActiveIndex, items, idOf, selection]
  );
  return { activeIndex, selectedIndex, onKeyDown, getItemProps, getRowProps, focusRow };
}
