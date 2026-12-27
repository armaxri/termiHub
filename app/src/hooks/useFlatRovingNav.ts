import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { reorderKeyShortcuts, reorderShortcutDelta } from "./useListReorder";
import { useRovingListNav } from "./useRovingListNav";
import { handleTreeRowActionKey, treeRowKeyShortcuts } from "@/utils/treeRowKeys";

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
  /** The user picked this row: it is the list's selection (`selectedIndex`). */
  selected: boolean;
  /**
   * A press picks the row even where a click does not focus a button (WebKit),
   * so the selection follows the pointer as it does in Connections.
   */
  onPointerDown: () => void;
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
 * Roving-tabindex keyboard navigation for a **flat, single-select** sidebar
 * list (Tunnels, Workspaces, …). A thin adapter over {@link useRovingListNav}
 * that fills in the multi-select/tree callbacks with no-ops so the caller only
 * has to supply an `onActivate` (Enter / activation) handler.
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

  // A flat single-select list uses none of the tree/multi-select callbacks;
  // only Enter activation is meaningful here.
  const navKeyDown = useMemo(
    () =>
      makeKeyDownHandler({
        onActivate,
        onNavigateUp: () => {},
        onRename: () => {},
        onSelectAll: () => {},
        onClearSelection: () => {},
        getAnchorIndex: () => -1,
        onSelectRange: () => {},
        onSelectSingle: () => {},
      }),
    [makeKeyDownHandler, onActivate]
  );

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const target = e.target as HTMLElement;
      // A row's menu is portaled out of the list; its keys are its own.
      if (!(e.currentTarget as Node).contains(target)) return;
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
    [items, navKeyDown]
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
    [getRowRef, activeIndex, setActiveIndex, canRename, canDelete, canMove, hasRun, runsAt]
  );

  const selectedIndex = picked ? activeIndex : -1;
  const getRowProps = useCallback(
    (index: number): FlatRovingRowProps<E> => ({
      ...getItemProps(index),
      selected: index === selectedIndex,
      onPointerDown: () => {
        setActiveIndex(index);
        setPicked(true);
      },
    }),
    [getItemProps, selectedIndex, setActiveIndex]
  );
  return { activeIndex, selectedIndex, onKeyDown, getItemProps, getRowProps, focusRow };
}
