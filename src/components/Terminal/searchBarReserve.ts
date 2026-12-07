import { useLayoutEffect, type RefObject } from "react";

/**
 * CSS custom property holding the room the open terminal search bar takes at
 * the top of its terminal slot (#6621): the bar's height plus the gap above and
 * below it, `0px` (unset) while the bar is closed. Set on the slot's
 * `.terminal-context-trigger` wrapper, next to the top-notice inset; the
 * terminal element starts below both, so the bar never covers the first rows
 * (and the first match) at a small window size.
 */
export const SEARCH_BAR_RESERVE_VAR = "--terminal-search-reserve";

/**
 * Publish the height of the open search bar at `ref` as
 * {@link SEARCH_BAR_RESERVE_VAR} while `open`, tracking wraps and resizes.
 *
 * Like `useTopNoticeInset` (#5948), the observer only schedules the write for
 * the next animation frame, because the reserve moves the terminal element,
 * which the terminal observes itself; unchanged heights are not written.
 */
export function useSearchBarReserve(ref: RefObject<HTMLElement | null>, open: boolean): void {
  useLayoutEffect(() => {
    const bar = ref.current;
    const host = bar?.closest<HTMLElement>(".terminal-context-trigger") ?? null;
    if (!open || !bar || !host) return;
    let published: string | null = null;
    let frame: number | null = null;
    const publish = () => {
      frame = null;
      // The bar sits one --spacing-xs below the notice; leave as much below it.
      const value = `calc(${Math.ceil(bar.offsetHeight)}px + 2 * var(--spacing-xs))`;
      if (value === published) return;
      published = value;
      host.style.setProperty(SEARCH_BAR_RESERVE_VAR, value);
    };
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(publish);
    };
    publish();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(bar);
    return () => {
      observer?.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
      host.style.removeProperty(SEARCH_BAR_RESERVE_VAR);
    };
  }, [ref, open]);
}
