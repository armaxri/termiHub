import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { pinnedGroupCompact, pinnedSettleScrollLeft } from "@/utils/pinnedTabs";
import {
  NO_OVERFLOW,
  sameOverflow,
  scrollLeftToReveal,
  stepScrollLeft,
  tabStripOverflow,
  wheelToHorizontal,
  wholeTabClip,
  type TabStripOverflow,
} from "@/utils/tabStripOverflow";
import { clock, type TimerHandle } from "@/utils/clock";
import { applyClip, exactClientWidth, stripView } from "./tabStripDom";

/** How long a free scroll must be quiet before the group settles on a tab start. */
const SETTLE_MS = 150;

/** Wheel pixels that step the group by one tab, as in the scrolling strip. */
const WHEEL_STEP_PX = 40;

/** Props for {@link usePinnedTabGroup}. */
interface PinnedTabGroupOptions {
  /** The pinned tabs' group, left of the scrolling strip. */
  groupRef: RefObject<HTMLElement | null>;
  /** The whole strip (pinned group plus scroller), whose width the group shares. */
  stripRef: RefObject<HTMLElement | null>;
  /** The panel's active tab: when pinned, it is kept in view in its group. */
  activeTabId: string | null;
  /** Changes whenever the pinned tabs or their titles change. */
  pinnedKey: string;
}

/** What the pinned group renders. */
export interface PinnedTabGroupState extends TabStripOverflow {
  /** The pinned tabs show icon-only. */
  compact: boolean;
  /** Scroll the active pinned tab fully into view (e.g. when the tab list opens). */
  revealActive: () => void;
}

/**
 * Hides the tab cut by either edge of an over-full group (#7092) and fades the
 * edges with tabs out of view. Written to the element, like the scroller's
 * clip (#6586), so scrolling re-renders nothing; the fade sits just inside the
 * clip (see `.tab-bar__pinned` in TabBar.css).
 */
function applyEdges(group: HTMLElement, clip: { left: number; right: number }): void {
  applyClip(group, clip);
  for (const [name, px] of [
    ["--pinned-clip-left", clip.left],
    ["--pinned-clip-right", clip.right],
  ] as const) {
    const value = px ? `${px}px` : "";
    if (group.style.getPropertyValue(name) !== value) {
      if (value) group.style.setProperty(name, value);
      else group.style.removeProperty(name);
    }
  }
}

/**
 * Pinned tabs stay at the start of the strip while the others scroll (#7073).
 * When they would leave no room for an unpinned tab (and take more than half
 * the strip), they go icon-only
 * (`compact`); their titles stay in the accessibility tree and the tooltip. If
 * even icon-only they do not fit, the group scrolls on its own and keeps the
 * active pinned tab in view.
 *
 * An over-full group behaves like the scrolling strip (#7092): no tab shows
 * cut at either edge (it is clipped away), the edges with tabs out of view
 * fade, a wheel notch steps one tab and a free scroll settles on a tab start,
 * and the tabs out of view are reported for the "N more" count.
 *
 * The width the titled tabs need is measured while they show titles, and only
 * a strip wide enough for that brings them back, so the group never flips back
 * and forth. A change to the pinned tabs measures afresh.
 */
export function usePinnedTabGroup({
  groupRef,
  stripRef,
  activeTabId,
  pinnedKey,
}: PinnedTabGroupOptions): PinnedTabGroupState {
  const [compact, setCompact] = useState(false);
  const [overflow, setOverflow] = useState<TabStripOverflow>(NO_OVERFLOW);
  const compactRef = useRef(false);
  compactRef.current = compact;
  // The width the pinned tabs need with their titles, measured while they show them.
  const fullWidth = useRef(0);
  const lastKey = useRef(pinnedKey);

  // Which tabs are out of view, and the clip that keeps the rest whole.
  const measureEdges = useCallback(() => {
    const group = groupRef.current;
    if (!group) return;
    const { view, tabs } = stripView(group);
    const exact = { ...view, clientWidth: exactClientWidth(group) };
    const next = tabStripOverflow(exact, tabs);
    applyEdges(group, next.overflowing ? wholeTabClip(exact, tabs) : { left: 0, right: 0 });
    setOverflow((prev) => (sameOverflow(prev, next) ? prev : next));
  }, [groupRef]);

  // At a tab start, as the scrolling strip does, so a settle leaves it there.
  const revealActive = useCallback(() => {
    const group = groupRef.current;
    if (!group || !activeTabId) return;
    if (group.scrollWidth <= group.clientWidth) return;
    const { view, tabs } = stripView(group);
    const tab = tabs.find((t) => t.id === activeTabId);
    if (!tab) return;
    const left = scrollLeftToReveal(view, tab, tabs);
    if (Math.abs(left - group.scrollLeft) > 0.5) group.scrollLeft = left;
  }, [groupRef, activeTabId]);

  const measure = useCallback(() => {
    const group = groupRef.current;
    const strip = stripRef.current;
    if (!group || !strip) return;
    if (!compactRef.current) fullWidth.current = group.scrollWidth;
    // Room for one unpinned tab, as `.tab-bar__pinned`'s max-width keeps.
    const reserve = parseFloat(getComputedStyle(strip).getPropertyValue("--tab-min-width")) || 0;
    const next = pinnedGroupCompact(fullWidth.current, strip.clientWidth, reserve);
    if (next !== compactRef.current) {
      compactRef.current = next;
      setCompact(next);
    }
    revealActive();
    measureEdges();
  }, [groupRef, stripRef, revealActive, measureEdges]);

  // Before paint: a new pinned set is measured with its titles first.
  useLayoutEffect(() => {
    if (lastKey.current !== pinnedKey) {
      lastKey.current = pinnedKey;
      if (compactRef.current) {
        compactRef.current = false;
        setCompact(false);
        return;
      }
    }
    measure();
  }, [pinnedKey, compact, measure]);

  useEffect(() => {
    const strip = stripRef.current;
    if (!strip || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(strip);
    return () => observer.disconnect();
  }, [stripRef, measure, pinnedKey]);

  // A scroll re-measures the edges; a free scroll settles on a tab start once
  // quiet, unless a drag is still under way. A vertical wheel steps one tab.
  useEffect(() => {
    const group = groupRef.current;
    if (!group) return;
    let settle: TimerHandle | undefined;
    let pointerDown = false;
    let pending = 0;
    const onScroll = () => {
      measureEdges();
      clock.clearTimeout(settle);
      settle = clock.setTimeout(() => {
        if (pointerDown) return;
        const { view, tabs } = stripView(group);
        const left = pinnedSettleScrollLeft(
          view,
          tabs.map((t) => t.left)
        );
        if (Math.abs(left - group.scrollLeft) > 0.5) group.scrollLeft = left;
      }, SETTLE_MS);
    };
    const onWheel = (e: WheelEvent) => {
      if (group.scrollWidth <= group.clientWidth) return;
      const dx = wheelToHorizontal(e.deltaX, e.deltaY, e.deltaMode, group.clientWidth);
      if (dx === null) return;
      e.preventDefault();
      pending += dx;
      if (Math.abs(pending) < WHEEL_STEP_PX) return;
      const { view, tabs } = stripView(group);
      group.scrollLeft = stepScrollLeft(view, tabs, Math.sign(pending));
      pending = 0;
    };
    const down = () => {
      pointerDown = true;
    };
    const up = () => {
      pointerDown = false;
    };
    group.addEventListener("scroll", onScroll, { passive: true });
    group.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    return () => {
      clock.clearTimeout(settle);
      group.removeEventListener("scroll", onScroll);
      group.removeEventListener("wheel", onWheel);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
    };
  }, [groupRef, measureEdges, pinnedKey]);

  return { ...overflow, compact, revealActive };
}
