/**
 * Helpers for the Connections tree's multi-selection (#6838).
 */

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
 * The names of a bulk action's targets for its confirm: the first
 * {@link BULK_NAMES_SHOWN}, then "+N more". Quoted so a name with a comma
 * still reads as one name.
 */
export function bulkNamesList(names: readonly string[]): string {
  const shown = names.slice(0, BULK_NAMES_SHOWN).map((n) => `“${n}”`);
  const rest = names.length - shown.length;
  return rest > 0 ? `${shown.join(", ")} +${rest} more` : shown.join(", ");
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
