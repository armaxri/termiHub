import { useCallback, useLayoutEffect, useRef } from "react";
import { closeEllipsisGap } from "@/utils/ellipsisGap";

/**
 * Every mounted middle-truncation tail, keyed by its head: one shared
 * ResizeObserver re-closes a tail's gap whenever its head's box changes, so a
 * long list costs one observer, not one per row.
 */
const tailsByHead = new Map<Element, HTMLElement>();
let observer: ResizeObserver | null = null;
let fontsHooked = false;

function sharedObserver(): ResizeObserver | null {
  if (typeof ResizeObserver === "undefined") return null;
  observer ??= new ResizeObserver((entries) => {
    for (const entry of entries) {
      const tail = tailsByHead.get(entry.target);
      if (tail) closeEllipsisGap(tail);
    }
  });
  // A web font loading after the first measure changes every width.
  if (!fontsHooked && typeof document !== "undefined" && document.fonts) {
    fontsHooked = true;
    document.fonts.addEventListener?.("loadingdone", () => {
      for (const tail of tailsByHead.values()) closeEllipsisGap(tail);
    });
  }
  return observer;
}

/**
 * Close the blank space between a middle-truncated label's "…" and its tail
 * (#6405): returns a ref for the tail element, whose previous sibling is the
 * ellipsized head. The tail is shifted back over the space with a transform,
 * re-measured when the head resizes or when `text` (the label) changes.
 */
export function useCloseEllipsisGap(text: string): (tail: HTMLElement | null) => void {
  const tailRef = useRef<HTMLElement | null>(null);
  const headRef = useRef<Element | null>(null);

  const ref = useCallback((tail: HTMLElement | null) => {
    if (headRef.current) {
      tailsByHead.delete(headRef.current);
      observer?.unobserve(headRef.current);
      headRef.current = null;
    }
    tailRef.current = tail;
    const head = tail?.previousElementSibling;
    if (!tail || !head) return;
    headRef.current = head;
    tailsByHead.set(head, tail);
    sharedObserver()?.observe(head);
  }, []);

  // A new label in the same boxes does not resize the head: measure again.
  useLayoutEffect(() => {
    if (tailRef.current) closeEllipsisGap(tailRef.current);
  }, [text]);

  return ref;
}
