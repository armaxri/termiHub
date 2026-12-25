import type { KeyboardEvent } from "react";

/** Which arrow keys move focus: Left/Right in a row, Up/Down in a column. */
export type RovingOrientation = "horizontal" | "vertical";

/** Keys the WAI-ARIA tabs pattern uses to move focus within a tablist. */
const ROVING_KEYS = ["ArrowLeft", "ArrowRight", "Home", "End"];

/**
 * The index roving focus moves to from `current` for `key` in a group of
 * `count` items, wrapping at either end: the previous/next arrow for the
 * group's orientation, Home/End for the first/last. Returns `-1` when the key
 * does not move focus in that orientation (or `current` is out of range).
 *
 * The one roving rule shared by the tab strips and the activity bar (#8594).
 */
export function nextRovingIndex(
  key: string,
  current: number,
  count: number,
  orientation: RovingOrientation = "horizontal"
): number {
  if (current < 0 || current >= count) return -1;
  const [prev, next] =
    orientation === "horizontal" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
  if (key === prev) return (current - 1 + count) % count;
  if (key === next) return (current + 1) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return -1;
}

/**
 * Roving-focus keyboard navigation for a horizontal `role="tablist"` (#2071,
 * shared since #4349). Attach to the tablist's `onKeyDown`: ArrowLeft/Right
 * move focus to the previous/next `role="tab"` (wrapping), Home/End to the
 * first/last. Only focus moves (manual activation) — the tab itself activates
 * on click and Enter/Space (#5182). Returns the index of the tab that had focus when a navigation
 * key was handled, or `-1` when the event was not a roving key from a tab.
 */
export function rovingTabIndexFromKey(e: KeyboardEvent<HTMLElement>): number {
  if (!ROVING_KEYS.includes(e.key)) return -1;
  const tabEls = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'));
  if (tabEls.length === 0) return -1;
  return tabEls.indexOf(document.activeElement as HTMLElement);
}

/**
 * Move focus from tab `current` per the roving key in `e` (see
 * {@link rovingTabIndexFromKey}). Prevents the key's default scroll.
 */
export function focusRovingTab(e: KeyboardEvent<HTMLElement>, current: number): void {
  const tabEls = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'));
  const next = nextRovingIndex(e.key, current, tabEls.length);
  if (next < 0) return;
  e.preventDefault();
  tabEls[next].focus();
}

/**
 * Roving focus over the items `selector` matches inside the key's
 * `currentTarget` (a toolbar such as the activity bar, #8594): the arrow keys
 * for `orientation` move to the previous/next item (wrapping) and Home/End to
 * the first/last. Keys with Ctrl, Cmd or Alt, keys an item already handled
 * (a menu button's ArrowDown opens its menu) and keys from outside the items
 * are left alone. Returns whether focus moved.
 */
export function handleRovingGroupKey(
  e: KeyboardEvent<HTMLElement>,
  selector: string,
  orientation: RovingOrientation
): boolean {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return false;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(selector));
  const next = nextRovingIndex(
    e.key,
    items.indexOf(e.target as HTMLElement),
    items.length,
    orientation
  );
  if (next < 0) return false;
  e.preventDefault();
  items[next].focus();
  return true;
}
