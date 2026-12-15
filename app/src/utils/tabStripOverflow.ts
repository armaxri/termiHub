/**
 * Geometry for an overflowing tab strip (#6393): which sides have tabs
 * scrolled off (for the edge fades), how many tabs are not fully visible (for
 * the "N more" button), where to scroll so a tab is fully in view, and how a
 * vertical mouse wheel maps to horizontal scrolling. The strip rests at tab
 * boundaries and never shows a tab cut in half (#6403 review).
 *
 * All positions are in the strip's scroll-content coordinates: a tab's `left`
 * is its distance from the start of the scrolled content, not the viewport.
 */

/** A tab's extent along the strip, in scroll-content pixels. */
export interface TabExtent {
  left: number;
  right: number;
  /** The tab's id, to name the tabs not in view (#6410). */
  id?: string;
}

/** The scroll state of the strip's viewport. */
export interface StripViewport {
  scrollLeft: number;
  clientWidth: number;
  scrollWidth: number;
}

/** What the strip shows beside its tabs. */
export interface TabStripOverflow {
  /** The tabs are wider than the strip, so it scrolls. */
  overflowing: boolean;
  /** Tabs are scrolled off the start (left) side. */
  hiddenStart: boolean;
  /** Tabs are scrolled off the end (right) side. */
  hiddenEnd: boolean;
  /** Tabs not wholly inside the viewport. */
  hiddenCount: number;
  /** The ids of those tabs, in strip order: the tab list groups them (#6410). */
  hiddenIds: readonly string[];
}

/** Sub-pixel tolerance: layouts round, so 1px of slack is "fully visible". */
const SLACK = 1;

/**
 * How much of the strip a still-fitting fill may leave unused (#6507): more
 * than a digit of the "N more" label, so `9 more` → `10 more` cannot flip it.
 */
const FILL_HYSTERESIS_PX = 16;

/** Pixels one wheel "line" scrolls when the event reports lines, not pixels. */
export const WHEEL_LINE_PX = 16;

/** No tab is scrolled off, nothing to show. */
export const NO_OVERFLOW: TabStripOverflow = {
  overflowing: false,
  hiddenStart: false,
  hiddenEnd: false,
  hiddenCount: 0,
  hiddenIds: [],
};

/** Derives the strip's overflow state from its viewport and tab extents. */
export function tabStripOverflow(view: StripViewport, tabs: TabExtent[]): TabStripOverflow {
  const overflowing = view.scrollWidth > view.clientWidth + SLACK;
  if (!overflowing) return NO_OVERFLOW;
  const start = view.scrollLeft;
  const end = view.scrollLeft + view.clientWidth;
  const hidden = tabs.filter((t) => t.left < start - SLACK || t.right > end + SLACK);
  return {
    overflowing,
    hiddenStart: view.scrollLeft > SLACK,
    hiddenEnd: view.scrollLeft + view.clientWidth < view.scrollWidth - SLACK,
    hiddenCount: hidden.length,
    hiddenIds: hidden.flatMap((t) => (t.id === undefined ? [] : [t.id])),
  };
}

/** Whether two overflow states render the same. */
export function sameOverflow(a: TabStripOverflow, b: TabStripOverflow): boolean {
  return (
    a.overflowing === b.overflowing &&
    a.hiddenStart === b.hiddenStart &&
    a.hiddenEnd === b.hiddenEnd &&
    a.hiddenCount === b.hiddenCount &&
    a.hiddenIds.join("\n") === b.hiddenIds.join("\n")
  );
}

/**
 * The scroll offset that brings `tab` fully into view, at a tab boundary
 * (#6403 review): a tab off the start is aligned to the start; one off the
 * end becomes the last whole tab, the strip starting at the first tab that
 * lets it fit. A tab already in view stays, the strip resting at the nearest
 * tab start.
 * `tabs` are all the strip's tabs, in order.
 */
export function scrollLeftToReveal(
  view: StripViewport,
  tab: TabExtent,
  tabs: readonly TabExtent[]
): number {
  // Rest at the nearest tab start when the tab is in view from there.
  const snapped = snapScrollLeft(view, tabs);
  if (tab.left >= snapped - SLACK && tab.right <= snapped + view.clientWidth + SLACK) {
    return snapped;
  }
  if (tab.left < snapped - SLACK) return tab.left;
  const first = tabs.find(
    (t) => t.left <= tab.left && tab.right - t.left <= view.clientWidth + SLACK
  );
  return first ? first.left : tab.left;
}

/**
 * How much of each side to hide so no tab shows cut in half (#6403 review):
 * a tab straddling the start or the end of the view is clipped away entirely
 * (and counted as hidden). Nothing is clipped for a tab wider than the view.
 */
export function wholeTabClip(
  view: StripViewport,
  tabs: readonly TabExtent[]
): { left: number; right: number } {
  const start = view.scrollLeft;
  const end = view.scrollLeft + view.clientWidth;
  let left = 0;
  let right = 0;
  for (const t of tabs) {
    if (t.right - t.left > view.clientWidth) continue;
    if (t.left < start - SLACK && t.right > start + SLACK) left = t.right - start;
    if (t.left < end - SLACK && t.right > end + SLACK) right = end - t.left;
  }
  return left + right < view.clientWidth ? { left, right } : { left: 0, right: 0 };
}

/**
 * Room to add after the last tab so the strip can rest with any tab at its
 * start (#6403 review): without it the furthest scroll leaves the first
 * visible tab cut. `0` while the tabs fit.
 */
export function endSpacer(clientWidth: number, tabs: readonly TabExtent[]): number {
  if (tabs.length === 0) return 0;
  const last = tabs[tabs.length - 1].right;
  if (last - tabs[0].left <= clientWidth + SLACK) return 0;
  const first = tabs.find((t) => last - t.left <= clientWidth + SLACK);
  return first ? Math.max(0, first.left + clientWidth - last) : 0;
}

/** The tab start nearest the current offset: where a free scroll comes to rest. */
export function snapScrollLeft(view: StripViewport, tabs: readonly TabExtent[]): number {
  let best = view.scrollLeft;
  let distance = Infinity;
  for (const t of tabs) {
    const d = Math.abs(t.left - view.scrollLeft);
    if (d < distance) {
      best = t.left;
      distance = d;
    }
  }
  return best;
}

/** The next (`dir > 0`) or previous tab start from the current offset. */
export function stepScrollLeft(
  view: StripViewport,
  tabs: readonly TabExtent[],
  dir: number
): number {
  if (dir > 0) {
    const next = tabs.find((t) => t.left > view.scrollLeft + SLACK);
    return next ? next.left : view.scrollLeft;
  }
  const before = tabs.filter((t) => t.left < view.scrollLeft - SLACK);
  return before.length ? before[before.length - 1].left : view.scrollLeft;
}

/**
 * How far a wheel event should scroll the strip sideways, or `null` to leave
 * it to the browser (a horizontal gesture, which already scrolls the strip, or
 * a zero delta). `deltaMode` 1 reports lines, 2 pages.
 */
export function wheelToHorizontal(
  deltaX: number,
  deltaY: number,
  deltaMode: number,
  pageWidth: number
): number | null {
  if (deltaY === 0 || Math.abs(deltaX) >= Math.abs(deltaY)) return null;
  if (deltaMode === 1) return deltaY * WHEEL_LINE_PX;
  if (deltaMode === 2) return deltaY * pageWidth;
  return deltaY;
}

/** The sum of the `n` largest of `values`. */
function largestSum(values: readonly number[], n: number): number {
  if (n <= 0 || values.length === 0) return 0;
  return [...values]
    .sort((a, b) => b - a)
    .slice(0, n)
    .reduce((sum, v) => sum + v, 0);
}

/**
 * The width every tab of a full strip takes so whole tabs fill it (#6410):
 * the strip shows whole tabs only, so tabs at their own minimum left up to a
 * tab's width empty before "N more" while titles were cut short. As many tabs
 * as fit at the widest minimum share the strip evenly instead. `floors` are
 * the tabs' own minimum widths; `0` when there are none. `previous` is the
 * fill the strip has now, kept while it fits and leaves at most
 * `FILL_HYSTERESIS_PX` of the strip unused (#6507).
 *
 * `reserves` are the widths tabs take on top of the fill (#6736): a duplicate
 * counter's slot, so a `(2)` tab is wider than its twin, not cut shorter. The
 * fill leaves room for the widest of them among the tabs it fits.
 */
export function tabFillWidth(
  clientWidth: number,
  floors: readonly number[],
  previous = 0,
  reserves: readonly number[] = []
): number {
  const widest = Math.max(0, ...floors);
  if (widest <= 0 || clientWidth <= 0) return 0;
  let fit = Math.max(1, Math.floor((clientWidth + SLACK) / widest));
  // The counters' slots come on top: fewer tabs fit when they would not.
  while (fit > 1 && fit * widest + largestSum(reserves, fit) > clientWidth + SLACK) fit--;
  // Every tab fits at its minimum: the strip does not overflow.
  if (fit >= floors.length) return 0;
  const room = clientWidth - largestSum(reserves, fit);
  const fill = Math.max(0, Math.floor(room / fit));
  // Hysteresis (#6507): the "N more" label's width follows the hidden count,
  // the strip's width follows the label and the hidden count follows the
  // fill. Re-filling on every pixel the label gives back flipped the strip
  // between two layouts forever (`20 more` ↔ `21 more`, React #185), so a
  // fill that still fits is kept until the strip has grown by more than that.
  if (previous >= widest && previous < fill && room - fit * previous <= FILL_HYSTERESIS_PX) {
    return previous;
  }
  return fill;
}
