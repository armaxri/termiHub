/**
 * Key helpers of the one file list (#7911), shared by the File browser and the
 * Transfer panes.
 */

/**
 * Fixed row height in px, matching `.file-list__option` in FileList.css: the
 * lists are virtualized and a uniform height keeps the windowing exact. The
 * two MUST stay in sync.
 */
export const FILE_ROW_HEIGHT = 28;

/** Rows a PageUp / PageDown moves. */
const PAGE = 10;

/**
 * The cursor index after a navigation key, or `null` when `key` does not move
 * the cursor (or the list is empty). Always clamped to the list.
 */
export function nextFileListCursor(key: string, current: number, count: number): number | null {
  if (count === 0) return null;
  const clamp = (i: number) => Math.max(0, Math.min(count - 1, i));
  switch (key) {
    case "ArrowDown":
      return clamp(current + 1);
    case "ArrowUp":
      return clamp(current - 1);
    case "PageDown":
      return clamp(current + PAGE);
    case "PageUp":
      return clamp(current - PAGE);
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

/** Whether `target` is a text field, whose keys are its own and never the list's. */
export function isTextFieldTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el?.closest?.("input, textarea, [contenteditable='true']");
}
