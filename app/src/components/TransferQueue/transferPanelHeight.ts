/**
 * How tall the Transfers panel's list may be (#10046). The stylesheet's old
 * fixed cap, `clamp(132px, 26vh, 184px)` (#8311), is the default height and the
 * floor; the user may drag the panel up to about half the window, so the
 * terminal above keeps the other half. All lengths are layout px.
 */

/** The old cap's lower end: the list's floor in a short window. */
export const TRANSFER_LIST_FLOOR = 132;
/** The old cap's upper end. */
export const TRANSFER_LIST_DEFAULT_MAX = 184;
/** The old cap's window share (26vh). */
const DEFAULT_WINDOW_SHARE = 0.26;
/** The share of the window the whole panel may take. */
const MAX_WINDOW_SHARE = 0.5;
/**
 * The panel's own chrome around the list: the resize edge, the header, the
 * footer with its buttons, and the borders.
 */
export const TRANSFER_PANEL_CHROME = 72;
/** The tallest list when the window height is unknown (no layout, as in jsdom). */
export const TRANSFER_LIST_CEILING = 600;
/** Layout px one arrow-key press moves the panel's edge: one row. */
export const TRANSFER_LIST_KEYBOARD_STEP = 30;

const known = (h: number | null): h is number => h !== null && h > 0;

/** The old cap in this window: the default height and the floor. */
export function defaultTransferListHeight(windowHeight: number | null): number {
  if (!known(windowHeight)) return TRANSFER_LIST_DEFAULT_MAX;
  return Math.min(
    TRANSFER_LIST_DEFAULT_MAX,
    Math.max(TRANSFER_LIST_FLOOR, Math.round(windowHeight * DEFAULT_WINDOW_SHARE))
  );
}

/** The tallest list: the panel at about half the window, never below the default. */
export function maxTransferListHeight(windowHeight: number | null): number {
  if (!known(windowHeight)) return TRANSFER_LIST_CEILING;
  const room = Math.floor(windowHeight * MAX_WINDOW_SHARE) - TRANSFER_PANEL_CHROME;
  return Math.max(defaultTransferListHeight(windowHeight), room);
}

/**
 * The height the list is drawn at: the default until the user sizes it
 * (`stored` is `null`), otherwise the user's height within the floor and the
 * window's cap. The stored height is kept, so it comes back as the window grows.
 */
export function displayedTransferListHeight(
  stored: number | null,
  windowHeight: number | null
): number {
  const min = defaultTransferListHeight(windowHeight);
  if (stored === null) return min;
  return Math.min(maxTransferListHeight(windowHeight), Math.max(min, stored));
}

/**
 * A double-click on the edge switches between the default height and the
 * maximum: a panel at its maximum goes back to the default, any other opens up.
 */
export function nextTransferListHeightOnDoubleClick(
  stored: number | null,
  windowHeight: number | null
): number | null {
  const max = maxTransferListHeight(windowHeight);
  return displayedTransferListHeight(stored, windowHeight) >= max ? null : max;
}
