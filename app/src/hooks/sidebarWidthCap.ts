/**
 * How wide the sidebar may be drawn in the window it has (#8762). The user's
 * width (200 to 600 px) is kept as stored; the drawn width is capped so the
 * terminal keeps {@link TERMINAL_MIN_WIDTH}. All lengths are layout px: the
 * interface size is CSS zoom on `<html>`, so an 800 px window at 150 % lays
 * out only 533 px.
 */

/**
 * Narrowest the sidebar may be dragged to (px). Raised from 170 in #4709: at
 * 200 every sidebar still fits its toolbar (icon-only / overflow) and its
 * section-header controls, and list names keep a readable share of the row.
 * Mirrored by `--sidebar-min-width` in `variables.css`.
 */
export const SIDEBAR_MIN_WIDTH = 200;
/** Widest the sidebar may be dragged to (px). */
export const SIDEBAR_MAX_WIDTH = 600;
/** The width the terminal keeps beside the sidebar: about 40 columns (layout px). */
export const TERMINAL_MIN_WIDTH = 320;

/** The user's width within the drag limits. */
export function clampStoredSidebarWidth(width: number): number {
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width));
}

/**
 * The widest the sidebar may be drawn: the window's layout width less the
 * fixed parts beside it (activity bar, resize handle) and the terminal's
 * minimum. Never below {@link SIDEBAR_MIN_WIDTH}: in a window too narrow for
 * both, the sidebar keeps its minimum and the terminal gets the rest. An
 * unknown window width (`null`, no layout as in jsdom) caps nothing.
 */
export function maxSidebarWidthFor(layoutWidth: number | null, chromeWidth: number): number {
  if (layoutWidth === null || !(layoutWidth > 0)) return SIDEBAR_MAX_WIDTH;
  const room = Math.floor(layoutWidth - chromeWidth - TERMINAL_MIN_WIDTH);
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, room));
}

/** The width the sidebar is drawn at: the stored width, capped to the window. */
export function displayedSidebarWidth(
  stored: number,
  layoutWidth: number | null,
  chromeWidth: number
): number {
  return Math.min(clampStoredSidebarWidth(stored), maxSidebarWidthFor(layoutWidth, chromeWidth));
}

/**
 * Whether the window is too narrow for the sidebar beside the terminal
 * (#8770): even the sidebar's {@link SIDEBAR_MIN_WIDTH} would leave the
 * terminal under {@link TERMINAL_MIN_WIDTH}. Then the sidebar is not drawn in
 * the row; a view opens as a drawer over the terminal instead. An unknown
 * window width (`null`, no layout as in jsdom) is never narrow.
 */
export function isNarrowWindow(layoutWidth: number | null, chromeWidth: number): boolean {
  if (layoutWidth === null || !(layoutWidth > 0)) return false;
  return layoutWidth - chromeWidth - SIDEBAR_MIN_WIDTH < TERMINAL_MIN_WIDTH;
}
