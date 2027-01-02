import { useCallback, useLayoutEffect, useRef } from "react";
import { useFlatRovingNav, type FlatRovingItemProps } from "@/hooks/useFlatRovingNav";
import { isFocusLost } from "@/utils/focusGuard";
import { isContextMenuShortcut, openContextMenuFromKeyboard } from "@/utils/contextMenuKey";
import {
  captureNeighborFocus,
  rescueFocusAfterRemoval,
  type FocusTarget,
} from "@/utils/treeRowKeys";

/** A transfer list's rows: each carries the roving index of `useFlatRovingNav`. */
const ROW = "[data-roving-index]";

/** The keyboard props one transfer row spreads, see {@link useTransferRowsKeyboard}. */
export type TransferRowNavProps = FlatRovingItemProps<HTMLDivElement>;

/** What {@link useTransferRowsKeyboard} gives the list. */
export interface TransferRowsKeyboard {
  /** The list element's ref (it is the scope focus stays in). */
  listRef: (element: HTMLDivElement | null) => void;
  /** The list element's key handler. */
  onKeyDown: (e: React.KeyboardEvent) => void;
  /** The list element's focus handler: notes where focus is. */
  onFocus: () => void;
  /** The roving props of the row at `index`. */
  rowProps: (index: number) => TransferRowNavProps;
}

/** Where focus was in the list, so a removal can hand it on. */
interface Watched {
  /** The focused element: the row, or one of its controls. */
  el: Element;
  /** The row's neighbour once the row is gone (the row while it stays). */
  target: FocusTarget;
  /** The focused control's place in its row, or `-1` for the row itself. */
  control: number;
}

/**
 * A row's own controls in their order: its buttons and the failure reason when
 * it takes focus — never those of a folder row's file rows nested inside it.
 * The row menu's "…" is pointer-only (#10183): Shift+F10 is its keyboard path.
 */
function rowControls(row: Element): HTMLElement[] {
  return Array.from(row.querySelectorAll<HTMLElement>("button, [tabindex]")).filter(
    (el) => el !== row && el.closest(ROW) === row && !el.hasAttribute("data-row-menu-button")
  );
}

/**
 * Shift+F10 / the Menu key on a focused row (#10183): open the row's menu.
 * The menu's trigger is the drawn row inside the tree item (a folder row's
 * own, never one of its files'), so the key opens it there. Returns whether
 * the key was the row's.
 */
function handleRowMenuKey(e: React.KeyboardEvent): boolean {
  const target = e.target as HTMLElement;
  if (!isContextMenuShortcut(e) || !target.matches?.(ROW)) return false;
  const drawn = target.querySelector<HTMLElement>(':scope > [data-testid="transfer-row"]');
  if (!drawn) return false;
  e.preventDefault();
  e.stopPropagation();
  openContextMenuFromKeyboard(drawn);
  return true;
}

/** Whether `e` carries a modifier: those chords are never the row's. */
function hasModifier(e: React.KeyboardEvent): boolean {
  return e.altKey || e.ctrlKey || e.metaKey || e.shiftKey;
}

/**
 * Left / Right inside a row (#9404): from the row to its first control, along
 * its controls, and from the first control back to the row. Returns whether
 * the key is the row's own and the list must leave it alone: every key on a
 * control except Up / Down, which move to the next row as on the row itself.
 */
function handleRowControlKey(e: React.KeyboardEvent): boolean {
  const target = e.target as HTMLElement;
  const row = target.closest?.(ROW);
  if (!row || !(e.currentTarget as Node).contains(row)) return false;
  if (target === row) {
    if (e.key !== "ArrowRight" || hasModifier(e)) return false;
    const first = rowControls(row)[0];
    if (first) {
      e.preventDefault();
      first.focus();
    }
    return true;
  }
  if (e.key === "ArrowUp" || e.key === "ArrowDown") return false;
  if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && !hasModifier(e)) {
    e.preventDefault();
    const controls = rowControls(row);
    const at = controls.indexOf(target);
    const next = e.key === "ArrowRight" ? controls[at + 1] : (controls[at - 1] ?? row);
    (next as HTMLElement | undefined)?.focus();
  }
  return true;
}

/** Record where focus is in `list`, or `null` when it is elsewhere. */
function watchFocus(list: HTMLElement | null): Watched | null {
  const active = document.activeElement;
  if (!list || !active || !list.contains(active)) return null;
  const row = active.closest<HTMLElement>(ROW);
  if (!row) return null;
  return {
    el: active,
    target: captureNeighborFocus(row, ROW, list),
    control: active === row ? -1 : rowControls(row).indexOf(active as HTMLElement),
  };
}

/**
 * Hand focus on when the focused part of the list is gone (#9404): a removed
 * row passes it to the row now in its place (the next, else the last), the
 * way the sidebar trees do, and keeps watching while a confirm closes; a
 * control that went away (Pause turned Resume) passes it to the control now
 * in its place in the same row, else the row.
 */
function handOnFocus(watched: Watched): void {
  const dest = watched.target();
  if (dest === watched.target.row) {
    if (!isFocusLost()) return;
    const controls = rowControls(dest);
    const control =
      watched.control >= 0 ? controls[Math.min(watched.control, controls.length - 1)] : null;
    (control ?? dest).focus();
    return;
  }
  if (isFocusLost()) dest?.focus();
  rescueFocusAfterRemoval(watched.target);
}

/**
 * The keyboard model of a transfer list (#9404), the one the sidebar lists
 * use: the list is one tab stop (`useFlatRovingNav`), Up / Down / Home / End
 * and type-ahead move between rows, Enter activates a row (a folder row opens
 * or closes its files), and Left / Right reach the row's own controls, which
 * stay out of the Tab order. When the focused row or control goes away, focus
 * stays in the list instead of dropping to the page.
 *
 * @param items - The rows in display order, a folder row's open files included.
 * @param getLabel - The type-ahead label of an item.
 * @param onActivate - Enter on a row.
 * @param listRefOut - Also receives the list element.
 */
export function useTransferRowsKeyboard<T>(
  items: T[],
  getLabel: (item: T) => string,
  onActivate: (item: T, index: number) => void,
  listRefOut?: (element: HTMLDivElement | null) => void
): TransferRowsKeyboard {
  const nav = useFlatRovingNav<T, HTMLDivElement>(items, getLabel, onActivate);
  const list = useRef<HTMLDivElement | null>(null);
  const watched = useRef<Watched | null>(null);

  const listRef = useCallback(
    (element: HTMLDivElement | null) => {
      list.current = element;
      listRefOut?.(element);
    },
    [listRefOut]
  );

  // After every render: hand focus on if this render removed what held it,
  // then note where it is now. A watch survives while focus is away (a
  // confirm dialog opened from Remove), as long as what it watched remains.
  useLayoutEffect(() => {
    const prev = watched.current;
    if (prev && !prev.el.isConnected) {
      watched.current = null;
      handOnFocus(prev);
    }
    watched.current = watchFocus(list.current) ?? (prev?.el.isConnected ? prev : null);
  });

  const onFocus = useCallback(() => {
    watched.current = watchFocus(list.current);
  }, []);

  const { onKeyDown: navKeyDown, getItemProps } = nav;
  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (handleRowMenuKey(e) || handleRowControlKey(e)) return;
      navKeyDown(e);
    },
    [navKeyDown]
  );

  const rowProps = useCallback(
    (index: number): TransferRowNavProps => {
      // A row's menu key is Shift+F10 (#10183); it has no rename or delete key.
      return { ...getItemProps(index), "aria-keyshortcuts": "Shift+F10" };
    },
    [getItemProps]
  );

  return { listRef, onKeyDown, onFocus, rowProps };
}
