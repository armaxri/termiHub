/**
 * When the connection editor drops its side nav for the compact one-column
 * layout (#8765).
 *
 * The cut-off follows readable field width, not the window size: with the
 * side nav showing, the form column (the editor minus the nav and the
 * content's padding) must keep at least {@link MIN_READABLE_FORM_WIDTH_PX}.
 * Below that the nav moves into a category row above a full-width form.
 *
 * All values are layout px, the units a ResizeObserver reports inside the
 * zoomed root, so the rule holds at every interface zoom.
 */

/** The side nav's width; mirrors `--settings-nav-width` in variables.css. */
export const EDITOR_NAV_WIDTH_PX = 180;

/** `.connection-editor__content`'s horizontal padding (2 x `--spacing-lg`). */
export const EDITOR_CONTENT_PADDING_PX = 2 * 16;

/** The narrowest form column that keeps hosts, key paths and help text readable. */
export const MIN_READABLE_FORM_WIDTH_PX = 380;

/** Editor widths below this use the compact one-column layout (592 px). */
export const COMPACT_EDITOR_BELOW_PX =
  EDITOR_NAV_WIDTH_PX + EDITOR_CONTENT_PADDING_PX + MIN_READABLE_FORM_WIDTH_PX;

/**
 * Whether an editor `width` px wide uses the compact layout. `null` (not
 * measured yet, or no layout engine as in jsdom) keeps the wide layout.
 */
export function isCompactEditorWidth(width: number | null): boolean {
  return width !== null && width < COMPACT_EDITOR_BELOW_PX;
}

/**
 * Footers at most this wide (its content box, layout px) give any status line
 * its own full-width row above the buttons (#6702): beside them "Still needed:
 * a na…" was cut off, the very reason Save is off.
 */
export const NARROW_FOOTER_MAX_PX = 640;

/**
 * Whether a footer `width` px wide is narrow (#6702, #9671). `null` (not
 * measured yet, or jsdom) keeps the wide, one-row footer.
 */
export function isNarrowFooterWidth(width: number | null): boolean {
  return width !== null && width <= NARROW_FOOTER_MAX_PX;
}
