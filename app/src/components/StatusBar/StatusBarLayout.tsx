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
import { layoutRectOf } from "@/utils/interfaceZoom";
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
  compactPriority?: number;
  side: StatusBarSide;
  label: string;
  /** The heading it is listed under in the popover, e.g. a host's name (#6415). */
  group?: string;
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
  /** It is in a warning state, so "+N" says so. */
  warning: boolean;
  /** The heading it is listed under in the popover, e.g. a host's name (#6415). */
  group?: string;
}

/**
 * A grouped item still in the bar (#6421): the popover lists it under its
 * heading too, marked "(shown in bar)", so the heading names all of a host's
 * numbers. `home` is the node it renders into, which the copy reads.
 */
export interface ShownGroupedItem {
  id: string;
  label: string;
  group: string;
  home: HTMLElement;
}

/** What {@link useStatusBarCollapse} hands the bar. */
export interface StatusBarCollapseState {
  /** For {@link StatusBarLayoutProvider}. */
  layout: StatusBarLayoutValue;
  /** Items the bar had no room for, in bar order. */
  hidden: HiddenStatusItem[];
  /** The popover's list, where hidden status items render. */
  overflowListRef: React.RefObject<HTMLDivElement>;
  /** The popover's own section for app and build items (the right side). */
  overflowAppListRef: React.RefObject<HTMLDivElement>;
  /** The popover's section for grouped items, under their heading (#6415). */
  overflowGroupListRef: React.RefObject<HTMLDivElement>;
  /** The "+N" button, measured to reserve its room. */
  overflowButtonRef: React.RefObject<HTMLButtonElement>;
  /** Grouped items the bar still shows, in bar order (#6421). */
  shownInGroup: ShownGroupedItem[];
}

const COMPACT_CLASS = "status-bar__slot--compact";
/** Room for "N more" before the button was ever measured (#7484). */
const DEFAULT_OVERFLOW_WIDTH = 64;

function gapOf(el: Element | null): number {
  if (!el) return 0;
  const gap = parseFloat(getComputedStyle(el).columnGap);
  return Number.isFinite(gap) ? gap : 0;
}

const SLOT_SELECTOR = ".status-bar__slot";
/**
 * An item with a warning (a schedule that will not run, services needing a
 * look, a metric past its threshold) stays in the bar until just before the
 * host and session leave it.
 */
const WARNING_HIDE_RANK = 95;
/**
 * A warning keeps its words until just before Disk, Mem and CPU leave; its
 * short form is a warning-coloured icon with a "!" badge.
 */
const WARNING_COMPACT_RANK = 39;
/** The short width of a `.status-bar__label--shrink` label when the CSS gives none. */
const DEFAULT_SHORT_LABEL = 96;

/** Elements of `home` that belong to it, not to a status item nested in it. */
function own<T extends Element>(home: HTMLElement, selector: string): T[] {
  return Array.from(home.querySelectorAll<T>(selector)).filter(
    (el) => el.parentElement?.closest(SLOT_SELECTOR) === home
  );
}

/**
 * An item's width without the status items nested in it (host stats' metrics).
 * Every width here is layout px, the units of the bar's `clientWidth`, so a
 * zoomed bar fills up before items move into "+N" (#8738).
 */
function ownWidth(home: HTMLElement): number {
  let width = layoutRectOf(home).width;
  for (const nested of own<HTMLElement>(home, SLOT_SELECTOR)) {
    const w = layoutRectOf(nested).width;
    if (w > 0) width -= w + gapOf(nested.parentElement?.parentElement ?? null);
  }
  return Math.max(0, width);
}

function shortLabelWidth(label: HTMLElement): number {
  const value = parseFloat(getComputedStyle(label).getPropertyValue("--status-bar-label-short"));
  return Number.isFinite(value) ? value : DEFAULT_SHORT_LABEL;
}

/** The short width of a host name's head (#6415): room for its "…" only. */
const DEFAULT_SHORT_HOST_HEAD = 14;

function shortHostHeadWidth(head: HTMLElement): number {
  const value = parseFloat(getComputedStyle(head).getPropertyValue("--status-bar-host-head-short"));
  return Number.isFinite(value) ? value : DEFAULT_SHORT_HOST_HEAD;
}

/** How much a host name narrows in its short form: its head becomes the "…" (#6415). */
function hostHeadDelta(label: HTMLElement, compact: boolean): number {
  const head = label.querySelector<HTMLElement>(".ui-truncate__head");
  if (!head) return 0;
  const shown = layoutRectOf(head).width;
  // An estimate until the bar has shown it whole: the layout keeps that width.
  if (compact) return Math.max(0, head.scrollWidth - shown);
  return Math.max(0, shown - shortHostHeadWidth(head));
}

/**
 * How much an item's labels change its width between its full and short form,
 * measured in its current form. A shrinking label is cut shorter; any other
 * label goes (it stays for screen readers only).
 */
function labelsDelta(home: HTMLElement, compact: boolean): number {
  let delta = 0;
  for (const label of own<HTMLElement>(home, ".status-bar__label")) {
    const shown = layoutRectOf(label).width;
    if (label.classList.contains("status-bar__label--host")) {
      delta += hostHeadDelta(label, compact);
    } else if (label.classList.contains("status-bar__label--shrink")) {
      delta += compact
        ? Math.max(0, label.scrollWidth - shown)
        : Math.max(0, shown - shortLabelWidth(label));
    } else {
      delta += (compact ? label.scrollWidth : shown) + gapOf(label.parentElement);
    }
  }
  return delta;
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

/** More hidden, or as many hidden and more in their short form. */
function saferThan(a: CollapseResult, b: CollapseResult): boolean {
  if (a.hidden.length !== b.hidden.length) return a.hidden.length > b.hidden.length;
  return a.compact.length > b.compact.length;
}

/**
 * An item's width with and without its labels. Only the bar shows an item at
 * its true width (the popover may wrap it), so what the bar showed is kept and
 * used while the item is in the popover.
 */
/** A measured item, and whether it is in a warning state. */
interface MeasuredSlot extends CollapseSlot {
  warning: boolean;
}

function measureSlot(entry: SlotEntry, cache: Map<string, MeasuredWidths>): MeasuredSlot {
  const { home } = entry;
  const width = ownWidth(home);
  const isCompact = home.classList.contains(COMPACT_CLASS);
  const hasLabel = own(home, ".status-bar__label").length > 0;
  const warning = own(home, "[data-status-warning]").length > 0;
  const inBar = home.parentElement === entry.anchor;
  const known = cache.get(entry.id) ?? {};
  let full: number;
  let compact: number;
  if (inBar && !isCompact) {
    full = width;
    compact = width - labelsDelta(home, false);
  } else if (inBar) {
    compact = width;
    full = known.full ?? width + labelsDelta(home, true);
  } else {
    full = known.full ?? Math.max(width, home.scrollWidth);
    compact = known.compact ?? full - labelsDelta(home, false);
  }
  if (inBar) cache.set(entry.id, { full, compact });
  return {
    id: entry.id,
    priority: warning ? Math.max(entry.priority, WARNING_HIDE_RANK) : entry.priority,
    compactPriority: warning
      ? Math.max(entry.compactPriority ?? entry.priority, WARNING_COMPACT_RANK)
      : entry.compactPriority,
    side: entry.side,
    full,
    compact: hasLabel ? compact : null,
    warning,
  };
}

function isWarned(slot: MeasuredSlot): boolean {
  return slot.warning;
}

/** The items in the order their places sit in the bar. */
function inBarOrder(entries: SlotEntry[]): SlotEntry[] {
  return [...entries].sort((a, b) =>
    a.anchor.compareDocumentPosition(b.anchor) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
  );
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
  const overflowAppListRef = useRef<HTMLDivElement>(null);
  const overflowGroupListRef = useRef<HTMLDivElement>(null);
  const overflowButtonRef = useRef<HTMLButtonElement>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const frame = useRef<number | null>(null);
  const [hidden, setHidden] = useState<HiddenStatusItem[]>([]);
  const [shownInGroup, setShownInGroup] = useState<ShownGroupedItem[]>([]);

  const layout = useCallback(() => {
    frame.current = null;
    const bar = barRef.current;
    if (!bar || bar.clientWidth === 0) return;
    const style = getComputedStyle(bar);
    const available =
      bar.clientWidth -
      (parseFloat(style.paddingLeft) || 0) -
      (parseFloat(style.paddingRight) || 0) -
      (centerRef.current ? layoutRectOf(centerRef.current).width : 0) -
      1;
    const button = overflowButtonRef.current;
    const buttonWidth = button ? layoutRectOf(button).width : 0;
    if (buttonWidth > 0) overflowWidth.current = buttonWidth;

    const all = inBarOrder(Array.from(entries.current.values()));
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
    // A grouped item (a host's metric) goes under its heading (#6415).
    const listOf = (entry: SlotEntry) =>
      entry.group
        ? overflowGroupListRef.current
        : entry.side === "left"
          ? overflowListRef.current
          : overflowAppListRef.current;
    const inList = new Map<HTMLElement, HTMLElement[]>();
    for (const entry of all) {
      entry.home.classList.toggle(COMPACT_CLASS, compactIds.has(entry.id));
      const list = listOf(entry);
      if (hiddenIds.has(entry.id) && list)
        inList.set(list, [...(inList.get(list) ?? []), entry.home]);
      else if (entry.home.parentElement !== entry.anchor) entry.anchor.appendChild(entry.home);
    }
    // Move only what is out of place, so a focused item in the popover keeps focus.
    for (const [list, homes] of inList) {
      if (homes.some((home, i) => list.children[i] !== home)) {
        for (const home of homes) list.appendChild(home);
      }
    }
    const warned = new Set(slots.filter(isWarned).map((slot) => slot.id));
    const next = [...all.filter((e) => e.side === "left"), ...all.filter((e) => e.side === "right")]
      .filter((entry) => hiddenIds.has(entry.id))
      .map(({ id, label, group }) => ({ id, label, group, warning: warned.has(id) }));
    setHidden((prev) =>
      prev.length === next.length &&
      prev.every(
        (item, i) =>
          item.id === next[i].id && item.warning === next[i].warning && item.group === next[i].group
      )
        ? prev
        : next
    );
    const shown = all
      .filter((entry) => entry.group && !hiddenIds.has(entry.id))
      .filter((entry) => entry.home.childNodes.length > 0)
      .map(({ id, label, group, home }) => ({ id, label, group: group ?? "", home }));
    setShownInGroup((prev) =>
      prev.length === shown.length &&
      prev.every((item, i) => item.id === shown[i].id && item.group === shown[i].group)
        ? prev
        : shown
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
  return {
    layout: layoutValue,
    hidden,
    overflowListRef,
    overflowAppListRef,
    overflowGroupListRef,
    overflowButtonRef,
    shownInGroup,
  };
}

/** Props for {@link StatusBarSlot}. */
export interface StatusBarSlotProps {
  /** Stable id, unique in the bar. */
  id: string;
  /** When it moves into the "+N" popover: higher stays in the bar longer (#6390). */
  priority: number;
  /**
   * When it takes its short form (icon only, or a label cut shorter); defaults
   * to `priority`. One fixed order of these ranks decides every width.
   */
  compactPriority?: number;
  /** Which side of the bar it sits on. Defaults to `"left"`. */
  side?: StatusBarSide;
  /** What the "+N" button names it by. */
  label: string;
  /**
   * The heading it is listed under in the "+N" popover, apart from other
   * items: a host's metrics under the host's name (#6415).
   */
  group?: string;
  children: React.ReactNode;
}

/**
 * One status item's place in the bar (#6390). The item renders into a node
 * of its own, which the layout moves into the "+N" popover when the bar has no
 * room for it — the item keeps its state, menus and handlers wherever it is.
 * A `.status-bar__label` inside the item is what its short form hides; a
 * `.status-bar__label--shrink` one is cut shorter with an ellipsis instead. An
 * element with `data-status-warning` raises the item above neutral counts and
 * keeps its words longer.
 */
export function StatusBarSlot({
  id,
  priority,
  compactPriority,
  side = "left",
  label,
  group,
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
    const unregister = context?.register({
      id,
      priority,
      compactPriority,
      side,
      label,
      group,
      home,
      anchor,
    });
    return () => {
      unregister?.();
      home.remove();
    };
  }, [context, home, id, priority, compactPriority, side, label, group]);

  return (
    <>
      <span ref={anchorRef} className="status-bar__slot-anchor" />
      {createPortal(children, home)}
    </>
  );
}
