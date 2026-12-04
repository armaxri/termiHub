/** Room kept between the "+N" popover and the bar's edges, in px (#6415). */
export const OVERFLOW_PANEL_MARGIN = 8;

/** How far the caret stays from the popover's ends, clear of its rounded corners. */
const CARET_INSET = 12;

/** What {@link overflowPanelPosition} places, in px relative to the bar. */
export interface OverflowPanelGeometry {
  buttonLeft: number;
  buttonWidth: number;
  panelWidth: number;
  barWidth: number;
}

/** Where the popover starts, and where on it the caret points (from its left). */
export interface OverflowPanelPosition {
  left: number;
  caret: number;
}

/**
 * The "+N" popover's place (#6415): above "+N", at least
 * {@link OVERFLOW_PANEL_MARGIN} from the bar's edges, with its caret over the
 * middle of "+N" however far the popover itself had to move.
 */
export function overflowPanelPosition({
  buttonLeft,
  buttonWidth,
  panelWidth,
  barWidth,
}: OverflowPanelGeometry): OverflowPanelPosition {
  const right = barWidth - panelWidth - OVERFLOW_PANEL_MARGIN;
  const left = Math.max(OVERFLOW_PANEL_MARGIN, Math.min(buttonLeft, right));
  const middle = buttonLeft + buttonWidth / 2 - left;
  const caret = Math.max(CARET_INSET, Math.min(middle, panelWidth - CARET_INSET));
  return { left, caret };
}
