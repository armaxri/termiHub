/**
 * Helpers for the Connections tree's multi-selection (#6838).
 */

import { isMac } from "@/utils/platform";
import { isTextFieldTarget } from "@/utils/textFieldTarget";

/** How many names a bulk confirm lists before "+N more". */
export const BULK_NAMES_SHOWN = 5;

/**
 * The size of the multi-selection `id` belongs to, or 0 when the row is not
 * part of one (nothing selected, a single row, or another row's selection).
 */
export function bulkCountFor(selectedIds: ReadonlySet<string>, id: string): number {
  return selectedIds.size > 1 && selectedIds.has(id) ? selectedIds.size : 0;
}

/**
 * The rows a menu action on `id` acts on (#6838, #9685): the selection, in
 * `orderedIds`' order (the list's visible rows), when `id` is part of a
 * multi-selection; else `id` alone. A bulk action never reaches a row the
 * user cannot see as selected.
 */
export function bulkTargets(
  selectedIds: ReadonlySet<string>,
  orderedIds: readonly string[],
  id: string
): string[] {
  if (bulkCountFor(selectedIds, id) === 0) return [id];
  return orderedIds.filter((v) => selectedIds.has(v));
}

/**
 * The names of a bulk action's targets for its confirm: the first
 * {@link BULK_NAMES_SHOWN}, then "+N more". Quoted so a name with a comma
 * still reads as one name.
 */
export function bulkNamesList(names: readonly string[]): string {
  const shown = names.slice(0, BULK_NAMES_SHOWN).map((n) => `“${n}”`);
  const rest = names.length - shown.length;
  return rest > 0 ? `${shown.join(", ")} +${rest} more` : shown.join(", ");
}

/**
 * The connections a multi-selection connects (#8464), in the selection's
 * order (the tree's), each once; an id with no connection (deleted since) is
 * skipped.
 */
export function selectedConnectionsInOrder<T extends { id: string }>(
  ids: readonly string[],
  connections: readonly T[]
): T[] {
  const byId = new Map(connections.map((c) => [c.id, c]));
  const out: T[] = [];
  for (const id of new Set(ids)) {
    const found = byId.get(id);
    if (found) out.push(found);
  }
  return out;
}

/** Whether a key event toggles the focused row (Ctrl/Cmd+Space, APG tree). */
export function isToggleSelectKey(event: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
}): boolean {
  return event.key === " " && (event.ctrlKey || event.metaKey);
}

/** The row delta of a selection-extending Shift+Up/Down, or null. */
export function extendSelectionDelta(event: {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}): -1 | 1 | null {
  if (!event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return null;
  if (event.key === "ArrowDown") return 1;
  if (event.key === "ArrowUp") return -1;
  return null;
}

/** The selection {@link handleSelectionKey} changes: a `useTreeSelection` result. */
export interface SelectionKeyTarget {
  extendTo: (id: string, fromId?: string | null) => void;
  toggleItem: (id: string) => void;
}

/** What {@link handleSelectionKey} acts on. */
export interface SelectionKeyContext<T> {
  /** The list's rows in display order, folders included. */
  items: readonly T[];
  /** The index of the row the key was pressed on. */
  index: number;
  /** The id a row joins the selection by; `null` where it cannot (a folder). */
  idOf: (item: T) => string | null;
  selection: SelectionKeyTarget;
  /** Move focus to the row at an index. */
  focusRow: (index: number) => void;
}

/**
 * The keyboard multi-select keys every sidebar list shares (#6838, #9685,
 * #9723; APG tree): Shift+ArrowUp/Down moves focus to the next row and extends
 * the selection to it, Ctrl/Cmd+Space toggles the focused row. Connections,
 * Automations, Workspaces and Services all call this one helper.
 *
 * @returns `true` when the key was one of them (handled, default prevented).
 */
export function handleSelectionKey<T>(
  event: {
    key: string;
    shiftKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    preventDefault: () => void;
  },
  { items, index, idOf, selection, focusRow }: SelectionKeyContext<T>
): boolean {
  const item = items[index];
  if (item === undefined) return false;
  const extend = extendSelectionDelta(event);
  if (extend !== null) {
    event.preventDefault();
    const next = items[index + extend];
    if (next === undefined) return true;
    focusRow(index + extend);
    const nextId = idOf(next);
    if (nextId !== null) selection.extendTo(nextId, idOf(item));
    return true;
  }
  if (isToggleSelectKey(event)) {
    event.preventDefault();
    const id = idOf(item);
    if (id !== null) selection.toggleItem(id);
    return true;
  }
  return false;
}

/**
 * Whether an Escape that reached a list's row key handler belongs to something
 * else, so it must not clear the list's selection (#9721). Every list (the
 * Connections and agent trees, Automations, Workspaces, Services, the file
 * lists) asks this before its shared roving handler clears on Escape.
 *
 * It belongs to something else when a dialog or menu already handled it
 * (`defaultPrevented`; Radix dismisses that way), when it came from a portal
 * (a dialog or menu rendered under the row in React but outside it in the
 * DOM), or when it was typed in a text field.
 *
 * @param event - The row keydown, with the row (or list) as `currentTarget`.
 * @returns `true` for an Escape the list must leave alone; `false` for any
 *   other key and for an Escape pressed on the list itself.
 */
export function isForeignEscape(event: {
  key: string;
  defaultPrevented: boolean;
  target: EventTarget | null;
  currentTarget: EventTarget | null;
}): boolean {
  if (event.key !== "Escape") return false;
  if (event.defaultPrevented) return true;
  const { target, currentTarget } = event;
  if (!(target instanceof Node) || !(currentTarget instanceof Node)) return true;
  if (!currentTarget.contains(target)) return true;
  // A text field's Escape is its own: the one shared text-field check (#9720).
  // A native <select> closes its own popup on Escape too (#9721).
  return (
    isTextFieldTarget(target) || (target instanceof Element && target.closest("select") !== null)
  );
}

/** A Duplicate / Copy / Paste key on a tree row (#6841). */
export type ConnectionClipboardKey = "duplicate" | "copy" | "paste";

const CLIPBOARD_KEYS: Readonly<Record<string, ConnectionClipboardKey>> = {
  d: "duplicate",
  c: "copy",
  v: "paste",
};

/**
 * Which of Ctrl/Cmd+D (Duplicate), Ctrl/Cmd+C (Copy) and Ctrl/Cmd+V (Paste)
 * a keydown is, or `null` for any other key (Shift or Alt held included).
 */
export function connectionClipboardKey(event: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): ConnectionClipboardKey | null {
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return null;
  return CLIPBOARD_KEYS[event.key.toLowerCase()] ?? null;
}

/** The menu hint for a Ctrl/Cmd+letter shortcut: `⌘D` on macOS, `Ctrl+D` elsewhere. */
export function modKeyHint(letter: string): string {
  return isMac() ? `⌘${letter}` : `Ctrl+${letter}`;
}
