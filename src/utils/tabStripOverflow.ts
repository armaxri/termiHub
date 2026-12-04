/**
 * Geometry for an overflowing tab strip (#6393): which sides have tabs
 * scrolled off (for the edge fades), how many tabs are not fully visible (for
 * the "N more" button), where to scroll so a tab is fully in view, and how a
 * vertical mouse wheel maps to horizontal scrolling.
 *
 * All positions are in the strip's scroll-content coordinates: a tab's `left`
 * is its distance from the start of the scrolled content, not the viewport.
 */

/** A tab's extent along the strip, in scroll-content pixels. */
export interface TabExtent {
  left: number;
  right: number;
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
}

/** Sub-pixel tolerance: layouts round, so 1px of slack is "fully visible". */
const SLACK = 1;

/** Pixels one wheel "line" scrolls when the event reports lines, not pixels. */
export const WHEEL_LINE_PX = 16;

/** No tab is scrolled off, nothing to show. */
export const NO_OVERFLOW: TabStripOverflow = {
  overflowing: false,
  hiddenStart: false,
  hiddenEnd: false,
  hiddenCount: 0,
};

/** Derives the strip's overflow state from its viewport and tab extents. */
export function tabStripOverflow(view: StripViewport, tabs: TabExtent[]): TabStripOverflow {
  const overflowing = view.scrollWidth > view.clientWidth + SLACK;
  if (!overflowing) return NO_OVERFLOW;
  const start = view.scrollLeft;
  const end = view.scrollLeft + view.clientWidth;
  const hiddenCount = tabs.filter((t) => t.left < start - SLACK || t.right > end + SLACK).length;
  return {
    overflowing,
    hiddenStart: view.scrollLeft > SLACK,
    hiddenEnd: view.scrollLeft + view.clientWidth < view.scrollWidth - SLACK,
    hiddenCount,
  };
}

/** Whether two overflow states render the same. */
export function sameOverflow(a: TabStripOverflow, b: TabStripOverflow): boolean {
  return (
    a.overflowing === b.overflowing &&
    a.hiddenStart === b.hiddenStart &&
    a.hiddenEnd === b.hiddenEnd &&
    a.hiddenCount === b.hiddenCount
  );
}

/**
 * The scroll offset that brings `tab` fully into view, keeping `inset` pixels
 * clear at each edge so the tab never sits under an edge fade. Returns the
 * current offset when the tab is already visible, and clamps to the scrollable
 * range (the first and last tabs need no inset where there is nothing beyond).
 */
export function scrollLeftToReveal(view: StripViewport, tab: TabExtent, inset: number): number {
  const max = Math.max(0, view.scrollWidth - view.clientWidth);
  const clamp = (v: number) => Math.min(max, Math.max(0, v));
  const start = view.scrollLeft + inset;
  const end = view.scrollLeft + view.clientWidth - inset;
  if (tab.left >= start - SLACK && tab.right <= end + SLACK) return view.scrollLeft;
  // A tab wider than the clear area aligns its start, so its title shows.
  if (tab.left < start - SLACK || tab.right - tab.left > view.clientWidth - 2 * inset) {
    return clamp(tab.left - inset);
  }
  return clamp(tab.right - view.clientWidth + inset);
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
