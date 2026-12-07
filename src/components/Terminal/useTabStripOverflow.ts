import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import {
  NO_OVERFLOW,
  endSpacer,
  sameOverflow,
  scrollLeftToReveal,
  snapScrollLeft,
  stepScrollLeft,
  tabFillWidth,
  tabStripOverflow,
  wheelToHorizontal,
  wholeTabClip,
  type StripViewport,
  type TabExtent,
  type TabStripOverflow,
} from "@/utils/tabStripOverflow";
import { clock, type TimerHandle } from "@/utils/clock";

/** How long a free scroll must be quiet before the strip settles on a tab start. */
const SETTLE_MS = 150;

/** Wheel pixels that step the strip by one tab (one mouse-wheel notch is ~100). */
const WHEEL_STEP_PX = 40;

/**
 * What the strip renders from its overflow (#6393, #6403 review). The
 * whole-tab clip is not part of it: it changes with every pixel scrolled, so
 * the hook writes it straight to the scroller (#6586) instead of re-rendering
 * the strip and every tab on each scroll event.
 */
export interface TabStripState extends TabStripOverflow {
  /** Room after the last tab so the strip can rest at any tab start. */
  spacer: number;
  /** The width each tab of a full strip takes so whole tabs fill it (#6410); `0` otherwise. */
  fill: number;
  /** Scroll the active tab fully into view (e.g. when the tab list opens). */
  revealActive: () => void;
}

interface StripGeometry extends TabStripOverflow {
  spacer: number;
  fill: number;
  /** Where the last tab ends: tabs that grow or shrink move the active one. */
  contentEnd: number;
  /** The strip's width: a strip that re-lays out keeps the active tab in view (#6410). */
  clientWidth: number;
}

const NO_GEOMETRY: StripGeometry = {
  ...NO_OVERFLOW,
  spacer: 0,
  fill: 0,
  contentEnd: 0,
  clientWidth: 0,
};

function sameGeometry(a: StripGeometry, b: StripGeometry): boolean {
  return (
    sameOverflow(a, b) &&
    a.fill === b.fill &&
    Math.abs(a.clientWidth - b.clientWidth) < 0.5 &&
    // Sub-pixel layout and whole-pixel scrolling jitter these by under 2px.
    Math.abs(a.spacer - b.spacer) < 2 &&
    Math.abs(a.contentEnd - b.contentEnd) < 2
  );
}

/** A tab's test id is this prefix plus its tab id (see `Tab`). */
const TAB_TESTID_PREFIX = "tab-";

/** Each `[role=tab]` in the strip, as an extent in scroll-content pixels. */
function tabExtents(scroller: HTMLElement): Map<string, TabExtent> {
  const origin = scroller.getBoundingClientRect().left - scroller.scrollLeft;
  const extents = new Map<string, TabExtent>();
  for (const el of scroller.querySelectorAll<HTMLElement>('[role="tab"][data-testid^="tab-"]')) {
    const r = el.getBoundingClientRect();
    const id = (el.dataset.testid ?? "").slice(TAB_TESTID_PREFIX.length);
    extents.set(id, { left: r.left - origin, right: r.right - origin, id });
  }
  return extents;
}

/** The strip's view, its tabs in order, measured without the end spacer. */
function stripView(scroller: HTMLElement): { view: StripViewport; tabs: TabExtent[] } {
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
function exactClientWidth(scroller: HTMLElement): number {
  if (scroller.offsetWidth !== scroller.clientWidth) return scroller.clientWidth;
  const width = scroller.getBoundingClientRect().width;
  return width > 0 ? width : scroller.clientWidth;
}

/** A CSS length custom property of `el` in pixels (`120px` → 120), or `fallback`. */
function cssPx(el: HTMLElement, name: string, fallback: number): number {
  const value = parseFloat(getComputedStyle(el).getPropertyValue(name));
  return Number.isFinite(value) ? value : fallback;
}

/** The tabs' own minimum widths and the counter slots on top of them. */
interface TabFloors {
  floors: number[];
  reserves: number[];
}

/**
 * Each tab's own minimum width, before the strip's fill (#6410): the tab
 * minimum, raised by its title's floor (`data-title-floor`, see `Tab`) up to
 * the tab maximum — the same rule as the tab's inline `min-width`.
 */
function tabFloors(scroller: HTMLElement): TabFloors {
  const min = cssPx(scroller, "--tab-min-width", 0);
  const max = cssPx(scroller, "--tab-max-width", Infinity);
  const tabs = [...scroller.querySelectorAll<HTMLElement>('[role="tab"]')];
  return {
    floors: tabs.map((tab) => {
      const floor = Number(tab.dataset.titleFloor) || 0;
      return Math.max(min, Math.min(floor, max));
    }),
    // A duplicate counter's slot, added on top of the tab's width (#6736).
    reserves: tabs.map((tab) => Number(tab.dataset.titleReserve) || 0),
  };
}

/**
 * Hides `left`/`right` pixels of the scroller so no tab shows cut in half
 * (#6403 review). Written to the element, not rendered (#6586), and only when
 * it changed.
 */
function applyClip(scroller: HTMLElement, clip: { left: number; right: number }): void {
  const value = clip.left || clip.right ? `inset(0 ${clip.right}px 0 ${clip.left}px)` : "";
  if (scroller.style.clipPath !== value) scroller.style.clipPath = value;
}

/**
 * Calls `run` at most once per animation frame (#6586): the first call runs at
 * once, later ones in the same frame are folded into one run on the next frame.
 * Falls back to a 16ms timer where there is no `requestAnimationFrame`.
 */
function frameThrottle(run: () => void): { schedule: () => void; cancel: () => void } {
  const hasFrames = typeof requestAnimationFrame === "function";
  let frame: number | TimerHandle | undefined;
  let dirty = false;
  const request = (cb: () => void) =>
    hasFrames ? requestAnimationFrame(cb) : clock.setTimeout(cb, 16);
  const tick = () => {
    if (!dirty) {
      frame = undefined;
      return;
    }
    dirty = false;
    run();
    frame = request(tick);
  };
  return {
    schedule: () => {
      if (frame !== undefined) {
        dirty = true;
        return;
      }
      run();
      frame = request(tick);
    },
    cancel: () => {
      if (frame === undefined) return;
      if (hasFrames) cancelAnimationFrame(frame as number);
      else clock.clearTimeout(frame as TimerHandle);
      frame = undefined;
      dirty = false;
    },
  };
}

/** Props for {@link useTabStripOverflow}. */
interface TabStripOverflowOptions {
  /** The horizontally scrolling element that holds the tabs. */
  scrollerRef: RefObject<HTMLElement | null>;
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
 *
 * The strip never shows a tab cut in half (#6403 review): it comes to rest at
 * tab starts (a wheel notch steps one tab, a free scroll settles on the
 * nearest), a tab straddling either edge is clipped away and counted in
 * "N more", and room after the last tab lets the strip rest at any tab.
 */
export function useTabStripOverflow({
  scrollerRef,
  activeTabId,
  tabsKey,
}: TabStripOverflowOptions): TabStripState {
  const [geometry, setGeometry] = useState<StripGeometry>(NO_GEOMETRY);
  const pointerDown = useRef(false);
  const pendingReveal = useRef<number | null>(null);
  // The fill last applied: the next one keeps it while it still fits (#6507).
  const fillRef = useRef(0);
  // The tabs' own minimum widths, read on resize and title-floor changes only:
  // scrolling moves the tabs but never resizes them (#6586).
  const floorsRef = useRef<TabFloors | null>(null);

  const measureWith = useCallback(
    (freshFloors: boolean) => {
      const scroller = scrollerRef.current;
      if (!scroller) return;
      const { view, tabs } = stripView(scroller);
      // The clip hides what is really on screen, to the sub-pixel (#6443), and
      // "N more" counts against the same edge (#6694): measured against the
      // rounded `clientWidth`, a tab the clip left whole was counted hidden.
      const exact = { ...view, clientWidth: exactClientWidth(scroller) };
      const overflow = tabStripOverflow(exact, tabs);
      applyClip(scroller, overflow.overflowing ? wholeTabClip(exact, tabs) : { left: 0, right: 0 });
      if (freshFloors || floorsRef.current === null) floorsRef.current = tabFloors(scroller);
      const next: StripGeometry = {
        ...overflow,
        spacer: overflow.overflowing ? endSpacer(view.clientWidth, tabs) : 0,
        fill: overflow.overflowing
          ? tabFillWidth(
              view.clientWidth,
              floorsRef.current.floors,
              fillRef.current,
              floorsRef.current.reserves
            )
          : 0,
        contentEnd: tabs.length ? tabs[tabs.length - 1].right : 0,
        clientWidth: view.clientWidth,
      };
      fillRef.current = next.fill;
      setGeometry((prev) => {
        if (sameGeometry(prev, next)) return prev;
        // Keep the jitter out of the values that re-run the reveal.
        const steady = (a: number, b: number) => (Math.abs(a - b) < 2 ? a : b);
        return {
          ...next,
          spacer: steady(prev.spacer, next.spacer),
          contentEnd: steady(prev.contentEnd, next.contentEnd),
        };
      });
    },
    [scrollerRef]
  );
  const measure = useCallback(() => measureWith(true), [measureWith]);

  // Re-measure on scroll (at most once a frame, #6586) and whenever the strip
  // or its tabs resize; a free scroll (trackpad, scrollbar) settles on the
  // nearest tab start once quiet, unless a drag is still under way.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    let settle: TimerHandle | undefined;
    const scrolled = frameThrottle(() => measureWith(false));
    const onScroll = () => {
      scrolled.schedule();
      clock.clearTimeout(settle);
      settle = clock.setTimeout(() => {
        if (pointerDown.current) return;
        const { view, tabs } = stripView(scroller);
        if (!tabStripOverflow(view, tabs).overflowing) return;
        const left = snapScrollLeft(view, tabs);
        if (Math.abs(left - scroller.scrollLeft) > 0.5) scroller.scrollLeft = left;
      }, SETTLE_MS);
    };
    const down = () => {
      pointerDown.current = true;
      pendingReveal.current = null;
    };
    const up = () => {
      pointerDown.current = false;
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => measure());
    observer?.observe(scroller);
    if (scroller.firstElementChild) observer?.observe(scroller.firstElementChild);
    // A tab whose title floor changes resizes without resizing the list.
    for (const tab of scroller.querySelectorAll('[role="tab"]')) observer?.observe(tab);
    // A floor that falls below the fill leaves the tab's size alone (#6410).
    const floors =
      typeof MutationObserver === "undefined" ? null : new MutationObserver(() => measure());
    floors?.observe(scroller, {
      subtree: true,
      attributeFilter: ["data-title-floor", "data-title-reserve"],
    });
    return () => {
      floors?.disconnect();
      scrolled.cancel();
      clock.clearTimeout(settle);
      scroller.removeEventListener("scroll", onScroll);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      observer?.disconnect();
    };
  }, [scrollerRef, measure, measureWith, tabsKey]);

  // A vertical wheel scrolls the strip sideways. React's wheel listener is
  // passive, so this one is native to be allowed to take over the gesture.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    // Steps a whole tab per notch; small trackpad deltas add up to a step.
    let pending = 0;
    const onWheel = (e: WheelEvent) => {
      if (scroller.scrollWidth <= scroller.clientWidth) return;
      const dx = wheelToHorizontal(e.deltaX, e.deltaY, e.deltaMode, scroller.clientWidth);
      if (dx === null) return;
      e.preventDefault();
      pendingReveal.current = null;
      pending += dx;
      if (Math.abs(pending) < WHEEL_STEP_PX) return;
      const { view, tabs } = stripView(scroller);
      scroller.scrollLeft = stepScrollLeft(view, tabs, Math.sign(pending));
      pending = 0;
    };
    scroller.addEventListener("wheel", onWheel, { passive: false });
    return () => scroller.removeEventListener("wheel", onWheel);
  }, [scrollerRef]);

  // The active tab (and a newly added one, which becomes active) is scrolled
  // fully into view, at a tab boundary. Layout effect: before paint, so the
  // strip never flashes at its old offset. Also re-run whenever the strip
  // re-lays out (#6410): it starts overflowing (the "N more" button that
  // appears then narrows it), it is resized (a window or split resize), or
  // the tabs change width (a title's floor arriving moves the active tab). A
  // reveal the scroll range cuts short waits for the end spacer (below).
  const revealActive = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const { view, tabs } = stripView(scroller);
    const tab = activeTabId ? tabExtents(scroller).get(activeTabId) : undefined;
    if (tab && tabStripOverflow(view, tabs).overflowing) {
      const left = scrollLeftToReveal(view, tab, tabs);
      if (left !== scroller.scrollLeft) scroller.scrollLeft = left;
      // Not reachable until the end spacer is in place: finish it then.
      pendingReveal.current = Math.abs(scroller.scrollLeft - left) > 0.5 ? left : null;
    }
    measure();
  }, [scrollerRef, activeTabId, measure]);

  useLayoutEffect(() => {
    revealActive();
  }, [revealActive, tabsKey, geometry.overflowing, geometry.contentEnd, geometry.clientWidth]);

  // A reveal the scroll range cut short is finished once the strip has grown.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const left = pendingReveal.current;
    if (!scroller || left === null) return;
    scroller.scrollLeft = left;
    if (Math.abs(scroller.scrollLeft - left) <= 0.5) pendingReveal.current = null;
  }, [scrollerRef, geometry]);

  const { contentEnd: _end, clientWidth: _width, ...state } = geometry;
  return { ...state, revealActive };
}
