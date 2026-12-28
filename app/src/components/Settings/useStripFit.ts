import { useLayoutEffect, useState, type RefObject } from "react";

/**
 * How many of `total` equal-width items fit a strip `available` px wide when
 * the ones that do not fit go into a trailing "More" button of the same width
 * (#6389). All of them when they fit without it; otherwise as many as fit
 * beside the button, so no item is ever partly visible. An unknown width
 * (`available` or `itemWidth` not positive: no layout yet, or the strip is
 * hidden) shows every item. `extra` px (a label) are taken off the room first.
 */
export function fitCount(total: number, available: number, itemWidth: number, extra = 0): number {
  if (available <= 0 || itemWidth <= 0) return total;
  // Half a pixel of slack absorbs sub-pixel rounding of the measured widths.
  if (total * itemWidth + extra <= available + 0.5) return total;
  return Math.max(0, Math.floor((available + 0.5 - extra - itemWidth) / itemWidth));
}

/**
 * The fewest icons a strip keeps beside the active tab's label (#6399). A label
 * that would push more icons than that into More is left out: the icons are
 * still the faster way around, and the label is a convenience.
 */
export const MIN_ICONS_BESIDE_LABEL = 6;

/** Which items a compact strip shows, and which its More menu lists. */
export interface StripLayout {
  /** Whether item `i` shows in the strip. */
  shown: boolean[];
  /** The items the More menu lists, in order; empty when everything shows. */
  menu: number[];
  /** Whether the active item shows its label beside its icon. */
  labelled: boolean;
}

/**
 * Lay out a compact strip of `total` items, `active` being the open one (#6399).
 *
 * As many whole items as fit show in order (see {@link fitCount}). When the
 * active one is not among them it takes the strip's last slot, so the strip
 * always shows where the user is with the same underline as any tab; the menu
 * then lists everything from that slot on, the active one included (ticked),
 * so picking from it does not reshuffle the menu. With no room for a single
 * item the active one stays in the menu and More stands in for it.
 *
 * The active item also shows its label (`labelWidth` px with its gap) when that
 * leaves at least {@link MIN_ICONS_BESIDE_LABEL} items in the strip.
 *
 * With `groupEnds` (the index after each group's last item, ascending) the
 * strip fills by whole groups (#9838): a group is never split between the strip
 * and the menu. An active item from a menu group shows in a spare slot (its
 * group stays whole in the menu); with no spare slot the last shown group moves
 * into the menu to make one. The label shows when at least one whole group and
 * {@link MIN_ICONS_BESIDE_LABEL} items still fit beside it, even if it moves a
 * group into the menu: naming the open page helps more than one more group.
 * Only when not even the first group fits does the strip split item by item.
 */
export function stripLayout(
  total: number,
  active: number,
  available: number,
  itemWidth: number,
  labelWidth: number,
  groupEnds?: readonly number[]
): StripLayout {
  if (available <= 0 || itemWidth <= 0) return placeItems(total, active, total, false);
  if (groupEnds && groupEnds.length > 0) {
    return groupedLayout(total, active, available, itemWidth, labelWidth, groupEnds);
  }
  if (labelWidth > 0 && active >= 0) {
    const slots = fitCount(total, available, itemWidth, labelWidth);
    if (slots >= Math.min(total, MIN_ICONS_BESIDE_LABEL)) {
      return placeItems(total, active, slots, true);
    }
  }
  return placeItems(total, active, fitCount(total, available, itemWidth), false);
}

/** The first `slots` items show; the active one takes the last slot when it is beyond them. */
function placeItems(total: number, active: number, slots: number, labelled: boolean): StripLayout {
  const shown = Array.from({ length: total }, (_, i) => i < slots);
  if (slots >= total) return { shown, menu: [], labelled };
  const promote = active >= slots && slots > 0;
  if (promote) {
    shown[slots - 1] = false;
    shown[active] = true;
  }
  const from = promote ? slots - 1 : slots;
  const menu = Array.from({ length: total - from }, (_, i) => from + i);
  return { shown, menu, labelled: labelled && shown[active] === true };
}

/**
 * How many leading items (a whole number of groups) a strip of `slots` shows,
 * leaving a slot for the active item when it lies beyond them; 0 when not even
 * the first group fits.
 */
function wholeGroupItems(
  total: number,
  active: number,
  slots: number,
  groupEnds: readonly number[]
): number {
  if (slots >= total) return total;
  const fitting = groupEnds.filter((end) => end <= slots);
  let count = fitting[fitting.length - 1] ?? 0;
  if (count > 0 && active >= count && count === slots) count = fitting[fitting.length - 2] ?? 0;
  return count;
}

function groupedLayout(
  total: number,
  active: number,
  available: number,
  itemWidth: number,
  labelWidth: number,
  groupEnds: readonly number[]
): StripLayout {
  const place = (items: number, labelled: boolean): StripLayout => {
    const shown = Array.from({ length: total }, (_, i) => i < items);
    if (items >= total) return { shown, menu: [], labelled };
    if (active >= items) shown[active] = true;
    const menu = Array.from({ length: total - items }, (_, i) => items + i);
    return { shown, menu, labelled };
  };
  if (labelWidth > 0 && active >= 0) {
    const slots = fitCount(total, available, itemWidth, labelWidth);
    const items = wholeGroupItems(total, active, slots, groupEnds);
    if (items > 0 && items >= Math.min(total, MIN_ICONS_BESIDE_LABEL)) return place(items, true);
  }
  const items = wholeGroupItems(total, active, fitCount(total, available, itemWidth), groupEnds);
  // Not even one group fits: split item by item, as without groups.
  if (items === 0) return stripLayout(total, active, available, itemWidth, labelWidth);
  return place(items, false);
}

/**
 * The layout of a compact strip (see {@link stripLayout}).
 *
 * Watches the strip's width with a `ResizeObserver`, takes the item width from
 * a shown, unlabelled `.settings-nav__item` in it (the tabs and the More button
 * share that class and size) and the label width from `labelRef`, a hidden
 * copy of the active label. Without a layout (jsdom) every item fits, unlabelled.
 */
export function useStripLayout(
  stripRef: RefObject<HTMLElement | null>,
  labelRef: RefObject<HTMLElement | null>,
  total: number,
  active: number,
  activeLabel: string | undefined,
  groupEnds?: readonly number[]
): StripLayout {
  const [available, setAvailable] = useState(0);
  const [itemWidth, setItemWidth] = useState(0);
  const [labelWidth, setLabelWidth] = useState(0);

  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip || typeof ResizeObserver === "undefined") return;
    setAvailable(strip.clientWidth);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) setAvailable(entry.contentRect.width);
    });
    observer.observe(strip);
    return () => observer.disconnect();
  }, [stripRef]);

  // Again whenever the strip's width, items or label change: the first widths
  // arrive once the strip is laid out. Equal values do not re-render.
  useLayoutEffect(() => {
    const item = stripRef.current?.querySelector<HTMLElement>(
      ".settings-nav__item:not([hidden]):not(.settings-nav__item--labelled)"
    );
    const width = item?.offsetWidth ?? 0;
    if (width > 0) setItemWidth(width);
    setLabelWidth(activeLabel ? (labelRef.current?.offsetWidth ?? 0) : 0);
  }, [stripRef, labelRef, available, total, activeLabel]);

  return stripLayout(total, active, available, itemWidth, labelWidth, groupEnds);
}
