import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * Whether a group's buttons fit side by side in `width` px: each button's own
 * width plus the gaps between them (#9863).
 */
export function buttonsFitOneRow(widths: number[], gap: number, width: number): boolean {
  if (width <= 0) return true;
  const needed = widths.reduce((sum, w) => sum + w, 0) + gap * Math.max(0, widths.length - 1);
  return needed <= width + 0.5;
}

/** An element's content width: its box less its side padding. */
function contentWidth(el: HTMLElement): number {
  const style = getComputedStyle(el);
  return (
    el.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0)
  );
}

/**
 * One button group, one row or one column, never a wrap that leaves a button
 * alone on a second line (#9863, #10104). The group is laid out as a row while
 * its buttons fit its parent's content width side by side, and stacked as one
 * column when they do not; the hook measures and the caller's CSS turns
 * `data-stacked` into the column.
 *
 * `key` names what sets the buttons' widths (their labels), so the group is
 * measured again when it changes. The widths a row measured are kept for that
 * key, so a column that stretches its buttons to one width does not read as
 * wider than the row would be.
 *
 * Returns the ref callback for the group element and whether it is stacked.
 */
export function useOneRowOrStack(key: string): [(el: HTMLElement | null) => void, boolean] {
  const [groupEl, setGroupEl] = useState<HTMLElement | null>(null);
  const [stacked, setStacked] = useState(false);
  const stackedRef = useRef(false);
  // The parent width the resize observer last reported, for a layout that
  // cannot measure it itself.
  const parentWidthRef = useRef(0);
  // The buttons' widths as a row last measured them, and for which key.
  const rowWidthsRef = useRef<{ key: string; widths: number[] } | null>(null);
  const keyRef = useRef(key);
  keyRef.current = key;

  // Reads refs only, so it stays one function for the component's life.
  const decide = useCallback((group: HTMLElement, width: number) => {
    const live = Array.from(group.children).map((child) => (child as HTMLElement).offsetWidth);
    const cached = rowWidthsRef.current;
    let widths = live;
    if (!stackedRef.current) {
      rowWidthsRef.current = { key: keyRef.current, widths: live };
    } else if (cached && cached.key === keyRef.current && cached.widths.length === live.length) {
      widths = cached.widths;
    }
    const gap = parseFloat(getComputedStyle(group).columnGap) || 0;
    const next = !buttonsFitOneRow(widths, gap, width);
    stackedRef.current = next;
    setStacked(next);
  }, []);

  useLayoutEffect(() => {
    const parent = groupEl?.parentElement;
    if (!groupEl || !parent) return;
    decide(groupEl, contentWidth(parent) || parentWidthRef.current);
    // The key is what asks for a new measurement: the labels set the widths.
  }, [groupEl, key, decide]);

  useEffect(() => {
    const parent = groupEl?.parentElement;
    if (!groupEl || !parent || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[entries.length - 1]?.contentRect.width ?? contentWidth(parent);
      parentWidthRef.current = width;
      decide(groupEl, width);
    });
    observer.observe(parent);
    return () => observer.disconnect();
  }, [groupEl, decide]);

  return [setGroupEl, stacked];
}
