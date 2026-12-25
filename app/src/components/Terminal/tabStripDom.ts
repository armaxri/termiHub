/**
 * Reading a scrolling tab strip's geometry from the DOM, shared by the
 * scrolling strip (`useTabStripOverflow`, #6393) and the pinned group
 * (`usePinnedTabGroup`, #7092): the pure rules live in `@/utils/tabStripOverflow`.
 */
import { rectToLayoutScale, toLayoutPx } from "@/utils/interfaceZoom";
import type { StripViewport, TabExtent } from "@/utils/tabStripOverflow";

/** A tab's test id is this prefix plus its tab id (see `Tab`). */
const TAB_TESTID_PREFIX = "tab-";

/**
 * Each `[role=tab]` in the strip, as an extent in scroll-content pixels. In
 * layout px, as `scrollLeft` and `clientWidth` are (#8728): the rects are
 * viewport px, which the interface zoom makes wider.
 */
export function tabExtents(scroller: HTMLElement): Map<string, TabExtent> {
  const scale = rectToLayoutScale();
  const start = scroller.getBoundingClientRect().left;
  const extents = new Map<string, TabExtent>();
  for (const el of scroller.querySelectorAll<HTMLElement>('[role="tab"][data-testid^="tab-"]')) {
    const r = el.getBoundingClientRect();
    const id = (el.dataset.testid ?? "").slice(TAB_TESTID_PREFIX.length);
    extents.set(id, {
      left: toLayoutPx(r.left - start, scale) + scroller.scrollLeft,
      right: toLayoutPx(r.right - start, scale) + scroller.scrollLeft,
      id,
    });
  }
  return extents;
}

/** The strip's view, its tabs in order, measured without the end spacer. */
export function stripView(scroller: HTMLElement): { view: StripViewport; tabs: TabExtent[] } {
  const tabs = [...tabExtents(scroller).values()].sort((a, b) => a.left - b.left);
  const contentEnd = tabs.length ? tabs[tabs.length - 1].right : 0;
  return {
    view: {
      scrollLeft: scroller.scrollLeft,
      clientWidth: scroller.clientWidth,
      scrollWidth: Math.min(scroller.scrollWidth, Math.max(contentEnd, scroller.clientWidth)),
    },
    tabs,
  };
}

/**
 * The scroller's width to the sub-pixel (#6443): `clientWidth` rounds, so a
 * strip 412.47px wide reads 412 and a tab starting at 411 showed a 1.47px
 * sliver that no clip hid. Falls back to `clientWidth` when the scroller has
 * a border or scrollbar (its box is then wider than its content).
 */
export function exactClientWidth(scroller: HTMLElement): number {
  if (scroller.offsetWidth !== scroller.clientWidth) return scroller.clientWidth;
  const width = toLayoutPx(scroller.getBoundingClientRect().width);
  return width > 0 ? width : scroller.clientWidth;
}

/**
 * Hides `left`/`right` pixels of the scroller so no tab shows cut in half
 * (#6403 review). Written to the element, not rendered (#6586), and only when
 * it changed.
 */
export function applyClip(scroller: HTMLElement, clip: { left: number; right: number }): void {
  const value = clip.left || clip.right ? `inset(0 ${clip.right}px 0 ${clip.left}px)` : "";
  if (scroller.style.clipPath !== value) scroller.style.clipPath = value;
}
