import { useCallback, useRef, useState } from "react";

/** Fallback of `--activity-bar-width`, one item's length along the bar. */
const ITEM_SIZE_FALLBACK = 48;

/**
 * The bar's length along its items (its height, or its width when
 * horizontal) and one item's length, in layout px: a ResizeObserver size and
 * a computed length are layout px under the interface zoom. `null` until the
 * first observation, and where there is no layout (jsdom), so every item shows.
 */
export function useBarLength(horizontal: boolean): {
  ref: (node: HTMLElement | null) => void;
  length: number | null;
  itemSize: number;
} {
  const [length, setLength] = useState<number | null>(null);
  const [itemSize, setItemSize] = useState(ITEM_SIZE_FALLBACK);
  const observerRef = useRef<ResizeObserver | null>(null);
  const ref = useCallback(
    (node: HTMLElement | null) => {
      observerRef.current?.disconnect();
      observerRef.current = null;
      if (!node || typeof ResizeObserver === "undefined") return;
      const size = Number.parseFloat(
        getComputedStyle(node).getPropertyValue("--activity-bar-width")
      );
      setItemSize(Number.isFinite(size) && size > 0 ? size : ITEM_SIZE_FALLBACK);
      const observer = new ResizeObserver((entries) => {
        const rect = entries[entries.length - 1]?.contentRect;
        if (!rect) return;
        const next = horizontal ? rect.width : rect.height;
        setLength((prev) => (prev === next ? prev : next));
      });
      observer.observe(node);
      observerRef.current = observer;
    },
    [horizontal]
  );
  return { ref, length, itemSize };
}
