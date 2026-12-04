import { useCallback, useEffect, useLayoutEffect, useState, type RefObject } from "react";
import {
  NO_OVERFLOW,
  sameOverflow,
  scrollLeftToReveal,
  tabStripOverflow,
  wheelToHorizontal,
  type TabExtent,
  type TabStripOverflow,
} from "@/utils/tabStripOverflow";

/** A tab's test id is this prefix plus its tab id (see `Tab`). */
const TAB_TESTID_PREFIX = "tab-";

/** Each `[role=tab]` in the strip, as an extent in scroll-content pixels. */
function tabExtents(scroller: HTMLElement): Map<string, TabExtent> {
  const origin = scroller.getBoundingClientRect().left - scroller.scrollLeft;
  const extents = new Map<string, TabExtent>();
  for (const el of scroller.querySelectorAll<HTMLElement>('[role="tab"][data-testid^="tab-"]')) {
    const r = el.getBoundingClientRect();
    const id = (el.dataset.testid ?? "").slice(TAB_TESTID_PREFIX.length);
    extents.set(id, { left: r.left - origin, right: r.right - origin });
  }
  return extents;
}

/** Props for {@link useTabStripOverflow}. */
interface TabStripOverflowOptions {
  /** The horizontally scrolling element that holds the tabs. */
  scrollerRef: RefObject<HTMLElement | null>;
  /** An edge fade, measured so a revealed tab is never left under one. */
  fadeRef: RefObject<HTMLElement | null>;
  /** The panel's active tab, scrolled fully into view whenever it changes. */
  activeTabId: string | null;
  /** Changes whenever the set or order of tabs changes. */
  tabsKey: string;
}

/**
 * Tracks an overflowing tab strip (#6393): which sides have tabs scrolled off
 * (edge fades), how many tabs are hidden ("N more"), scrolls the active tab
 * into view when it changes (shortcuts, palette, a new tab, the tab list), and
 * turns a vertical mouse wheel over the strip into horizontal scrolling.
 */
export function useTabStripOverflow({
  scrollerRef,
  fadeRef,
  activeTabId,
  tabsKey,
}: TabStripOverflowOptions): TabStripOverflow {
  const [overflow, setOverflow] = useState<TabStripOverflow>(NO_OVERFLOW);

  const measure = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const next = tabStripOverflow(scroller, [...tabExtents(scroller).values()]);
    setOverflow((prev) => (sameOverflow(prev, next) ? prev : next));
  }, [scrollerRef]);

  // Re-measure on scroll and whenever the strip or its tabs resize.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    scroller.addEventListener("scroll", measure, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(scroller);
    if (scroller.firstElementChild) observer?.observe(scroller.firstElementChild);
    return () => {
      scroller.removeEventListener("scroll", measure);
      observer?.disconnect();
    };
  }, [scrollerRef, measure]);

  // A vertical wheel scrolls the strip sideways. React's wheel listener is
  // passive, so this one is native to be allowed to take over the gesture.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const onWheel = (e: WheelEvent) => {
      if (scroller.scrollWidth <= scroller.clientWidth) return;
      const dx = wheelToHorizontal(e.deltaX, e.deltaY, e.deltaMode, scroller.clientWidth);
      if (dx === null) return;
      e.preventDefault();
      scroller.scrollLeft += dx;
    };
    scroller.addEventListener("wheel", onWheel, { passive: false });
    return () => scroller.removeEventListener("wheel", onWheel);
  }, [scrollerRef]);

  // The active tab (and a newly added one, which becomes active) is scrolled
  // fully into view, clear of the edge fades. Layout effect: before paint, so
  // the strip never flashes at its old offset. Also re-run when the strip
  // starts overflowing: the "N more" button that appears then narrows it.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const tab = activeTabId ? tabExtents(scroller).get(activeTabId) : undefined;
    if (tab) {
      const inset = fadeRef.current?.offsetWidth ?? 0;
      const left = scrollLeftToReveal(scroller, tab, inset);
      if (left !== scroller.scrollLeft) scroller.scrollLeft = left;
    }
    measure();
  }, [scrollerRef, fadeRef, activeTabId, tabsKey, measure, overflow.overflowing]);

  return overflow;
}
