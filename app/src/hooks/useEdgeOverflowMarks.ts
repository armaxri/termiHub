import { useCallback, useEffect, useRef } from "react";

/**
 * Which edges of a horizontally scrolling strip have content past them
 * (#6452): `start` when it is scrolled away from its start, `end` when more
 * lies beyond its right edge. A one-pixel slack absorbs sub-pixel widths.
 */
export function edgeOverflow(el: HTMLElement): { start: boolean; end: boolean } {
  return {
    start: el.scrollLeft > 1,
    end: el.scrollLeft + el.clientWidth < el.scrollWidth - 1,
  };
}

/** Set or clear a boolean data attribute, touching the DOM only on change. */
function mark(el: HTMLElement, name: string, on: boolean): void {
  if (on === el.hasAttribute(name)) return;
  if (on) el.setAttribute(name, "");
  else el.removeAttribute(name);
}

/**
 * Mark a horizontally scrolling strip with `data-overflow-start` /
 * `data-overflow-end` while content runs past that edge (#6452), so CSS can
 * fade the edge instead of clipping an item there. Re-measures on resize, on
 * scroll and when the strip's children change. Returns a callback ref.
 */
export function useEdgeOverflowMarks<T extends HTMLElement>(): (el: T | null) => void {
  const cleanup = useRef<(() => void) | null>(null);

  useEffect(() => () => cleanup.current?.(), []);

  return useCallback((el: T | null) => {
    cleanup.current?.();
    cleanup.current = null;
    if (!el) return;
    const update = () => {
      const { start, end } = edgeOverflow(el);
      mark(el, "data-overflow-start", start);
      mark(el, "data-overflow-end", end);
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(update) : null;
    resize?.observe(el);
    for (const child of Array.from(el.children)) resize?.observe(child);
    const mutation =
      typeof MutationObserver === "function"
        ? new MutationObserver(() => {
            for (const child of Array.from(el.children)) resize?.observe(child);
            update();
          })
        : null;
    mutation?.observe(el, { childList: true });
    cleanup.current = () => {
      el.removeEventListener("scroll", update);
      resize?.disconnect();
      mutation?.disconnect();
    };
  }, []);
}
