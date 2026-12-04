import React, {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  computeStatusBarCollapse,
  type CollapseResult,
  type CollapseSlot,
  type StatusBarSide,
} from "./statusBarCollapse";

/** A registered status item: where it lives, and the node it renders into. */
interface SlotEntry {
  id: string;
  priority: number;
  side: StatusBarSide;
  label: string;
  /** The node the item renders into; moved between `anchor` and the popover. */
  home: HTMLElement;
  /** Its place in the bar. */
  anchor: HTMLElement;
}

/** What a {@link StatusBarSlot} registers with. */
export interface StatusBarLayoutValue {
  register(entry: SlotEntry): () => void;
}

const LayoutContext = createContext<StatusBarLayoutValue | null>(null);

/** Props for {@link StatusBarLayoutProvider}. */
export interface StatusBarLayoutProviderProps {
  value: StatusBarLayoutValue;
  children: React.ReactNode;
}

/** Lets the {@link StatusBarSlot}s below register with the bar's layout. */
export function StatusBarLayoutProvider({ value, children }: StatusBarLayoutProviderProps) {
  return <LayoutContext.Provider value={value}>{children}</LayoutContext.Provider>;
}

/** A hidden item, as the "+N" popover names it. */
export interface HiddenStatusItem {
  id: string;
  label: string;
}

/** What {@link useStatusBarCollapse} hands the bar. */
export interface StatusBarCollapseState {
  /** For {@link StatusBarLayoutProvider}. */
  layout: StatusBarLayoutValue;
  /** Items the bar had no room for, in bar order. */
  hidden: HiddenStatusItem[];
  /** The popover's list, where hidden items render. */
  overflowListRef: React.RefObject<HTMLDivElement>;
  /** The "+N" button, measured to reserve its room. */
  overflowButtonRef: React.RefObject<HTMLButtonElement>;
}

const COMPACT_CLASS = "status-bar__slot--compact";
/** Room for "+N" before the button was ever measured. */
const DEFAULT_OVERFLOW_WIDTH = 40;

function gapOf(el: Element | null): number {
  if (!el) return 0;
  const gap = parseFloat(getComputedStyle(el).columnGap);
  return Number.isFinite(gap) ? gap : 0;
}

/** What the labels add to an item: their width plus the gap each brings. */
function labelsWidth(home: HTMLElement, compact: boolean): number {
  let width = 0;
  for (const label of Array.from(home.querySelectorAll<HTMLElement>(".status-bar__label"))) {
    const shown = compact ? label.scrollWidth : label.getBoundingClientRect().width;
    width += shown + gapOf(label.parentElement);
  }
  return width;
}

/** Last known widths of an item, with and without its labels. */
interface MeasuredWidths {
  full?: number;
  compact?: number;
}

/** Remembers which layouts overflowed at the current width. */
interface FlipGuard {
  key: string;
  refused: Set<string>;
  applied: CollapseResult | null;
}

function resultKey(result: CollapseResult): string {
  return `${[...result.compact].sort().join(",")}|${[...result.hidden].sort().join(",")}`;
}

/** More hidden, or as many hidden and more icon-only. */
function saferThan(a: CollapseResult, b: CollapseResult): boolean {
  if (a.hidden.length !== b.hidden.length) return a.hidden.length > b.hidden.length;
  return a.compact.length > b.compact.length;
}

/**
 * An item's width with and without its labels. Only the bar shows an item at
 * its true width (the popover may wrap it), so what the bar showed is kept and
 * used while the item is in the popover.
 */
function measureSlot(entry: SlotEntry, cache: Map<string, MeasuredWidths>): CollapseSlot {
  const { home } = entry;
  const width = home.getBoundingClientRect().width;
  const isCompact = home.classList.contains(COMPACT_CLASS);
  const hasLabel = home.querySelector(".status-bar__label") !== null;
  const inBar = home.parentElement === entry.anchor;
  const known = cache.get(entry.id) ?? {};
  let full: number;
  let compact: number;
  if (inBar && !isCompact) {
    full = width;
    compact = width - labelsWidth(home, false);
  } else if (inBar) {
    compact = width;
    full = known.full ?? width + labelsWidth(home, true);
  } else {
    full = known.full ?? Math.max(width, home.scrollWidth);
    compact = known.compact ?? full - labelsWidth(home, false);
  }
  if (inBar) cache.set(entry.id, { full, compact });
  return {
    id: entry.id,
    priority: entry.priority,
    side: entry.side,
    full,
    compact: hasLabel ? compact : null,
  };
}

/**
 * Lay out the status bar's items so none is cut or pushed off (#6390): watch
 * the bar and every item, decide with {@link computeStatusBarCollapse} which
 * show as icons only and which move into the "+N" popover, and move them.
 */
export function useStatusBarCollapse(
  barRef: React.RefObject<HTMLElement>,
  centerRef: React.RefObject<HTMLElement>
): StatusBarCollapseState {
  const entries = useRef(new Map<string, SlotEntry>());
  const widths = useRef(new Map<string, MeasuredWidths>());
  const flips = useRef<FlipGuard>({ key: "", refused: new Set(), applied: null });
  const overflowWidth = useRef(DEFAULT_OVERFLOW_WIDTH);
  const overflowListRef = useRef<HTMLDivElement>(null);
  const overflowButtonRef = useRef<HTMLButtonElement>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const frame = useRef<number | null>(null);
  const [hidden, setHidden] = useState<HiddenStatusItem[]>([]);

  const layout = useCallback(() => {
    frame.current = null;
    const bar = barRef.current;
    if (!bar || bar.clientWidth === 0) return;
    const style = getComputedStyle(bar);
    const available =
      bar.clientWidth -
      (parseFloat(style.paddingLeft) || 0) -
      (parseFloat(style.paddingRight) || 0) -
      (centerRef.current?.getBoundingClientRect().width ?? 0) -
      1;
    const button = overflowButtonRef.current;
    if (button && button.getBoundingClientRect().width > 0) {
      overflowWidth.current = button.getBoundingClientRect().width;
    }

    const all = Array.from(entries.current.values());
    const slots = all
      .filter((entry) => entry.home.childNodes.length > 0)
      .map((entry) => measureSlot(entry, widths.current));
    const gap = gapOf(bar.querySelector(".status-bar__section"));
    const result = computeStatusBarCollapse({
      slots,
      available,
      gap,
      overflowWidth: overflowWidth.current,
    });
    // A layout that overflowed once is not tried again at this width, so the
    // bar settles instead of flipping between two layouts.
    const key = `${bar.clientWidth}|${slots.map((slot) => slot.id).join(",")}`;
    const guard = flips.current;
    if (guard.key !== key) {
      guard.key = key;
      guard.refused.clear();
    }
    const nextKey = resultKey(result);
    if (guard.applied !== null && saferThan(result, guard.applied)) {
      guard.refused.add(resultKey(guard.applied));
    } else if (guard.refused.has(nextKey) && guard.applied !== null) {
      return;
    }
    guard.applied = result;
    const compactIds = new Set(result.compact);
    const hiddenIds = new Set(result.hidden);
    const list = overflowListRef.current;
    const inList: HTMLElement[] = [];
    for (const entry of all) {
      entry.home.classList.toggle(COMPACT_CLASS, compactIds.has(entry.id));
      const target = hiddenIds.has(entry.id) && list ? list : entry.anchor;
      if (target === list) inList.push(entry.home);
      else if (entry.home.parentElement !== target) target.appendChild(entry.home);
    }
    // Move only what is out of place, so a focused item in the popover keeps focus.
    if (list && inList.some((home, i) => list.children[i] !== home)) {
      for (const home of inList) list.appendChild(home);
    }
    const next = all
      .filter((entry) => hiddenIds.has(entry.id))
      .map(({ id, label }) => ({ id, label }));
    setHidden((prev) =>
      prev.length === next.length && prev.every((item, i) => item.id === next[i].id) ? prev : next
    );
  }, [barRef, centerRef]);

  const schedule = useCallback(() => {
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(layout);
  }, [layout]);

  useLayoutEffect(() => {
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(schedule);
    observer.current = ro;
    if (barRef.current) ro.observe(barRef.current);
    for (const entry of entries.current.values()) ro.observe(entry.home);
    schedule();
    return () => {
      ro.disconnect();
      observer.current = null;
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, [barRef, schedule]);

  // "+N" came, went or changed its count: lay out again with its real width.
  useLayoutEffect(() => {
    schedule();
  }, [hidden, schedule]);

  const register = useCallback(
    (entry: SlotEntry) => {
      entries.current.set(entry.id, entry);
      observer.current?.observe(entry.home);
      schedule();
      return () => {
        observer.current?.unobserve(entry.home);
        entries.current.delete(entry.id);
        widths.current.delete(entry.id);
        schedule();
      };
    },
    [schedule]
  );

  const layoutValue = useMemo(() => ({ register }), [register]);
  return { layout: layoutValue, hidden, overflowListRef, overflowButtonRef };
}

/** Props for {@link StatusBarSlot}. */
export interface StatusBarSlotProps {
  /** Stable id, unique in the bar. */
  id: string;
  /** Higher stays in the bar longer (#6390). */
  priority: number;
  /** Which side of the bar it sits on. Defaults to `"left"`. */
  side?: StatusBarSide;
  /** What the "+N" button names it by. */
  label: string;
  children: React.ReactNode;
}

/**
 * One status item's place in the bar (#6390). The item renders into a node
 * of its own, which the layout moves into the "+N" popover when the bar has no
 * room for it — the item keeps its state, menus and handlers wherever it is.
 * A `.status-bar__label` inside the item is what its icon-only form hides.
 */
export function StatusBarSlot({
  id,
  priority,
  side = "left",
  label,
  children,
}: StatusBarSlotProps) {
  const context = useContext(LayoutContext);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const [home] = useState(() => {
    const el = document.createElement("span");
    el.className = "status-bar__slot";
    el.dataset.statusSlot = id;
    return el;
  });

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor) return undefined;
    anchor.appendChild(home);
    const unregister = context?.register({ id, priority, side, label, home, anchor });
    return () => {
      unregister?.();
      home.remove();
    };
  }, [context, home, id, priority, side, label]);

  return (
    <>
      <span ref={anchorRef} className="status-bar__slot-anchor" />
      {createPortal(children, home)}
    </>
  );
}
