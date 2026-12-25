/**
 * Window-picker helpers for the "Move to window" tab command surface (#1901).
 *
 * The backend window registry (`list_windows`, #1900) reports each open window
 * by its runtime label (`main`, `win-2`, …). These helpers turn that flat
 * label list into the human-readable picker the tab context menu renders: a
 * display name per window, its active tab (#8681) and live tab count (#1910),
 * and a flag marking the window the menu is opened in (shown disabled,
 * "current"). Tabs live in each window's own JS context, so both are sourced
 * from the backend window registry — every window reports its own, which the
 * picker reads back.
 */

import { MAIN_WINDOW_LABEL, windowDisplayName, type WindowInfo } from "@/types/window";

export { windowDisplayName };

/** A window as presented in the "Move to window ▸" picker. */
export interface WindowPickerEntry {
  /** The window's runtime label — the move target address. */
  label: string;
  /** Human-readable name shown in the menu. */
  name: string;
  /** Whether this is the window the picker was opened from (rendered disabled). */
  isCurrent: boolean;
  /**
   * The window's live tab count (#1910), or `null` when it has not been reported
   * yet. Rendered as a "N tabs" / "empty" hint next to the name.
   */
  tabCount: number | null;
  /**
   * The title of the window's active tab (#8681), or `null` when it has none
   * or has not reported yet. Shown as the hint, like the panel picker's.
   */
  activeTabTitle: string | null;
}

/**
 * The short hint shown next to a window in the picker: `null` (unknown, no
 * hint yet) → `null`; `0` → "empty";
 * `1` → "1 tab"; `n` → "n tabs".
 */
export function tabCountHint(tabCount: number | null): string | null {
  if (tabCount == null) return null;
  if (tabCount <= 0) return "empty";
  return tabCount === 1 ? "1 tab" : `${tabCount} tabs`;
}

/**
 * The hint shown after a window's name wherever the user picks a window
 * (#8681): its active tab title, the way "Move to panel ▸" shows each panel's,
 * then its tab count — "build-server · 3 tabs". `null` when neither is known.
 * The "Move to window ▸" submenu and the close dialog's "Move to" select both
 * use it, so the two pickers read the same.
 */
export function windowPickerHint(
  window: Pick<WindowInfo, "tabCount" | "activeTabTitle">
): string | null {
  const parts = [window.activeTabTitle?.trim(), tabCountHint(window.tabCount ?? null)].filter(
    (part): part is string => !!part
  );
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** Numeric sort key for a window label: main first, then `win-N` ascending. */
function labelSortKey(label: string): number {
  if (label === MAIN_WINDOW_LABEL) return -1;
  const match = /^win-(\d+)$/.exec(label);
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

/**
 * Build the ordered picker entries for the "Move to window ▸" submenu from the
 * backend window list and the label of the window the menu was opened in. The
 * current window is included but flagged {@link WindowPickerEntry.isCurrent} so
 * the caller can render it disabled; every other window is a live move target.
 */
export function buildWindowPickerEntries(
  windows: readonly WindowInfo[],
  currentWindowLabel: string | null
): WindowPickerEntry[] {
  return [...windows]
    .sort((a, b) => labelSortKey(a.label) - labelSortKey(b.label))
    .map((w) => ({
      label: w.label,
      name: windowDisplayName(w.label),
      isCurrent: w.label === currentWindowLabel,
      tabCount: w.tabCount ?? null,
      activeTabTitle: w.activeTabTitle?.trim() || null,
    }));
}

/**
 * Whether any window other than the current one is open — i.e. whether moving a
 * tab into an *existing* window is possible. When false the "Move to window ▸"
 * submenu is redundant with "Move to new window" and the caller hides it.
 */
export function hasOtherWindows(windows: WindowInfo[], currentWindowLabel: string | null): boolean {
  return windows.some((w) => w.label !== currentWindowLabel);
}
