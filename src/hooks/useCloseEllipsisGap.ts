import { useCallback, useLayoutEffect, useRef } from "react";
import { closeEllipsisGap, onSiblingTailRoom } from "@/utils/ellipsisGap";

/**
 * Every mounted middle-truncation tail, keyed by its head: one shared
 * ResizeObserver re-closes a tail's gap whenever its head's box changes, so a
 * long list costs one observer, not one per row.
 */
const tailsByHead = new Map<Element, Set<HTMLElement>>();
let observer: ResizeObserver | null = null;
let fontsHooked = false;

/** Tails waiting for the next frame's re-measure (#6495). */
const pendingTails = new Set<HTMLElement>();
let frame: number | null = null;

function flushPending(): void {
  frame = null;
  const tails = Array.from(pendingTails);
  pendingTails.clear();
  for (const tail of tails) if (tail.isConnected) closeEllipsisGap(tail);
}

/**
 * Re-measure `tail` on the next animation frame, once however many of its
 * boxes resized (#6495). Never inside the observer's callback: cutting a head
 * at a word's end resizes the label and its container, which this observer
 * also watches and which sit above the tail that fired it. Resizing them in
 * the callback makes the browser drop their notifications and report
 * "ResizeObserver loop completed with undelivered notifications".
 */
function scheduleClose(tail: HTMLElement): void {
  pendingTails.add(tail);
  if (frame !== null) return;
  if (typeof requestAnimationFrame !== "function") {
    flushPending();
    return;
  }
  frame = requestAnimationFrame(flushPending);
}

function sharedObserver(): ResizeObserver | null {
  if (typeof ResizeObserver === "undefined") return null;
  observer ??= new ResizeObserver((entries) => {
    for (const entry of entries) {
      for (const tail of tailsByHead.get(entry.target) ?? []) scheduleClose(tail);
    }
  });
  // A web font loading after the first measure changes every width.
  if (!fontsHooked && typeof document !== "undefined" && document.fonts) {
    fontsHooked = true;
    const again = () => {
      for (const tails of tailsByHead.values()) for (const tail of tails) closeEllipsisGap(tail);
    };
    document.fonts.addEventListener?.("loadingdone", again);
    // Fonts that finished before the first label was measured send no event,
    // and a name cut at a word's end (#6413) sits in boxes they never resize.
    void document.fonts.ready?.then(again);
  }
  return observer;
}

/** Re-close `tail` whenever `el` resizes. */
function watch(el: Element, tail: HTMLElement): void {
  const tails = tailsByHead.get(el);
  if (tails) tails.add(tail);
  else {
    tailsByHead.set(el, new Set([tail]));
    sharedObserver()?.observe(el);
  }
}

/** Stop re-closing `tail` when `el` resizes. */
function unwatch(el: Element, tail: HTMLElement): void {
  const tails = tailsByHead.get(el);
  if (!tails) return;
  tails.delete(tail);
  if (tails.size > 0) return;
  tailsByHead.delete(el);
  observer?.unobserve(el);
}

/**
 * The boxes whose size decides where a tail's head is cut. A gap-closing tail
 * follows its head's box. A name cut at a word's end (`data-cut="word"`,
 * #6413) narrows its head itself, so it follows its tail, the label and the
 * label's container instead: they give the room, and resizing them never
 * loops back.
 */
function watched(tail: HTMLElement): Element[] {
  const head = tail.previousElementSibling;
  if (!head) return [];
  if (tail.dataset.cut !== "word") return [head];
  // The tail's own size changes with the font: a web font added after the
  // first measure sends no event, and the label's box need not change.
  const label = tail.parentElement;
  return [tail, label, label?.parentElement].filter((el): el is HTMLElement => !!el);
}

/**
 * Close the blank space between a middle-truncated label's "…" and its tail
 * (#6405): returns a ref for the tail element, whose previous sibling is the
 * ellipsized head. The tail is shifted back over the space with a transform,
 * re-measured when the head resizes or when `text` (the label) changes. A
 * tail marked `data-cut="word"` has its head cut at a word's end instead
 * (#6413), re-measured when the label or its container resizes.
 * `onSiblingRoom` hears, on each measure, whether a tail marked
 * `data-sibling-tail` leaves its head room for its "…" (#6471).
 */
export function useCloseEllipsisGap(
  text: string,
  onSiblingRoom?: (fits: boolean) => void
): (tail: HTMLElement | null) => void {
  const tailRef = useRef<HTMLElement | null>(null);
  const watchedRef = useRef<Element[]>([]);
  const onSiblingRoomRef = useRef(onSiblingRoom);
  useLayoutEffect(() => {
    onSiblingRoomRef.current = onSiblingRoom;
  }, [onSiblingRoom]);

  const ref = useCallback((tail: HTMLElement | null) => {
    const previous = tailRef.current;
    if (previous) {
      for (const el of watchedRef.current) unwatch(el, previous);
      onSiblingTailRoom(previous, null);
    }
    watchedRef.current = [];
    tailRef.current = tail;
    if (!tail) return;
    onSiblingTailRoom(tail, (fits) => onSiblingRoomRef.current?.(fits));
    watchedRef.current = watched(tail);
    for (const el of watchedRef.current) watch(el, tail);
  }, []);

  // A new label in the same boxes does not resize the head: measure again.
  useLayoutEffect(() => {
    if (tailRef.current) closeEllipsisGap(tailRef.current);
  }, [text]);

  return ref;
}
