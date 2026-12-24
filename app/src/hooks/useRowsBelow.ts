import { useLayoutEffect, useState } from "react";

/**
 * How many `rows` of a scrolling list end below its visible area (#6599). The
 * list scrolls, but overlay scrollbars do not show it, so the list's surface
 * says how many rows are out of view ("3 more below", the shared `MoreBelow`).
 * `rows` defaults to the list's own children.
 */
export function countRowsBelow(
  list: Element,
  rows: Iterable<Element> = Array.from(list.children)
): number {
  const bottom = list.getBoundingClientRect().bottom;
  let hidden = 0;
  for (const row of rows) {
    const box = row.getBoundingClientRect();
    if (box.height > 0 && box.bottom > bottom + 1) hidden++;
  }
  return hidden;
}

/**
 * Track {@link countRowsBelow} for `list` as it scrolls, resizes or changes.
 * `rowSelector` picks the rows among its descendants (a dialog body's rows sit
 * in sections); without it the list's children are the rows. `deps` re-measure
 * when the caller's rows change.
 */
export function useRowsBelow(
  list: HTMLElement | null,
  rowSelector?: string,
  deps?: unknown
): number {
  const [hidden, setHidden] = useState(0);
  useLayoutEffect(() => {
    if (!list) {
      setHidden(0);
      return;
    }
    const rows = (): Element[] =>
      Array.from(rowSelector ? list.querySelectorAll(rowSelector) : list.children);
    const sizes =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => measure());
    const observeRows = () => {
      sizes?.disconnect();
      sizes?.observe(list);
      for (const row of rows()) sizes?.observe(row);
    };
    function measure() {
      setHidden(countRowsBelow(list!, rows()));
    }
    const changes =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(() => {
            observeRows();
            measure();
          });
    observeRows();
    measure();
    list.addEventListener("scroll", measure, { passive: true });
    changes?.observe(list, { childList: true, subtree: true });
    return () => {
      list.removeEventListener("scroll", measure);
      sizes?.disconnect();
      changes?.disconnect();
    };
  }, [list, rowSelector, deps]);
  return hidden;
}
