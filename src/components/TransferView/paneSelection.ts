/**
 * Keyboard cursor and range-selection helpers for a transfer-view pane
 * (PROD-007, #3558).
 */

import type { FileEntry } from "@/types/connection";
import type { PaneSide } from "@/services/paneTransfer";

/** Rows a PageUp / PageDown moves. */
const PAGE = 10;

/**
 * The cursor index after a navigation key, or `null` when `key` does not move
 * the cursor (or the list is empty). Always clamped to the list.
 */
export function nextPaneCursor(key: string, current: number, count: number): number | null {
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

/** The paths of the entries between `from` and `to`, inclusive. */
export function rangeSelection(entries: FileEntry[], from: number, to: number): Set<string> {
  const [lo, hi] = from <= to ? [from, to] : [to, from];
  return new Set(entries.slice(lo, hi + 1).map((e) => e.path));
}

/** The modifier fields {@link paneSwitchTarget} reads, so it works on DOM and React events. */
export interface PaneSwitchKeyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/**
 * Which pane a key in a pane's list asks to move to (#7175), or `null`: plain
 * ← goes to the local (left) pane, plain → to the remote (right) one. The list
 * is a single column, so the bare arrows are free; every modified arrow belongs
 * to something else (Back / Forward, Focus panel, tab reordering, workspace
 * switching), so those are left alone. A key pointing at the pane itself is `null`.
 */
export function paneSwitchTarget(e: PaneSwitchKeyEvent, from: PaneSide): PaneSide | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return null;
  const to: PaneSide | null =
    e.key === "ArrowLeft" ? "local" : e.key === "ArrowRight" ? "remote" : null;
  return to === from ? null : to;
}
