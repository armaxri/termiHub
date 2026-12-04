import { useLayoutEffect, useState, type RefObject } from "react";

/**
 * How many of `total` equal-width items fit a strip `available` px wide when
 * the ones that do not fit go into a trailing "More" button of the same width
 * (#6389). All of them when they fit without it; otherwise as many as fit
 * beside the button, so no item is ever partly visible. An unknown width
 * (`available` or `itemWidth` not positive: no layout yet, or the strip is
 * hidden) shows every item.
 */
export function fitCount(total: number, available: number, itemWidth: number): number {
  if (available <= 0 || itemWidth <= 0) return total;
  // Half a pixel of slack absorbs sub-pixel rounding of the measured widths.
  if (total * itemWidth <= available + 0.5) return total;
  return Math.max(0, Math.floor((available + 0.5 - itemWidth) / itemWidth));
}

/**
 * The number of a compact strip's items that fit it whole (see {@link fitCount}).
 *
 * Watches the strip's width with a `ResizeObserver` and takes the item width
 * from the first shown `.settings-nav__item` in it (the tabs and the More
 * button share that class and size). Without a layout (jsdom) every item fits.
 */
export function useStripFit(stripRef: RefObject<HTMLElement | null>, total: number): number {
  const [available, setAvailable] = useState(0);
  const [itemWidth, setItemWidth] = useState(0);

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

  // Again whenever the strip's width or item count changes: the first width
  // arrives once the strip is laid out. Equal values do not re-render.
  useLayoutEffect(() => {
    const item = stripRef.current?.querySelector<HTMLElement>(".settings-nav__item:not([hidden])");
    const width = item?.offsetWidth ?? 0;
    if (width > 0) setItemWidth(width);
  }, [stripRef, available, total]);

  return fitCount(total, available, itemWidth);
}
