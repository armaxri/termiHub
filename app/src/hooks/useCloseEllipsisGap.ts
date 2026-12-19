import { useCallback, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { clock, type TimerHandle } from "@/utils/clock";
import { closeEllipsisGaps, onTailRoom } from "@/utils/ellipsisGap";

/**
 * Every mounted middle-truncation tail, keyed by its head: one shared
 * ResizeObserver re-closes a tail's gap whenever its head's box changes, so a
 * long list costs one observer, not one per row.
 */
const tailsByHead = new Map<Element, Set<HTMLElement>>();
let observer: ResizeObserver | null = null;
let fontsHooked = false;

/** The boxes each mounted tail follows ({@link watched}). */
const watchedByTail = new WeakMap<HTMLElement, Element[]>();

/**
 * The border-box size of each box a tail follows, as it was when the tail
 * was last measured (#6584): a resize notification that reports the same
 * size (the first one after mount, or one for the tail's own cut) changes
 * nothing, so it is not measured again.
 */
const measuredSizes = new WeakMap<HTMLElement, Map<Element, string>>();

/** A box size, to a layout unit (1/64 px). */
function sizeKey(width: number, height: number): string {
  return `${Math.round(width * 64)}x${Math.round(height * 64)}`;
}

/** Tails waiting for the next frame's re-measure (#6495). */
const pendingTails = new Set<HTMLElement>();
let frame: number | null = null;

/** Tails mounted or relabelled in this task, measured together before paint. */
const mountTails = new Set<HTMLElement>();
let mountQueued = false;

/**
 * Labels known to be out of view (#6584). Their tails are not measured while
 * a sidebar is dragged: they wait in {@link deferredTails} until they scroll
 * into view, or until nothing has resized for {@link DEFER_MS}.
 */
const offscreenLabels = new WeakSet<Element>();
const tailsByLabel = new Map<Element, Set<HTMLElement>>();
const deferredTails = new Set<HTMLElement>();
let deferTimer: TimerHandle | null = null;
let viewport: IntersectionObserver | null = null;

/**
 * Word-cut tails by the box around their label (the row), whose class
 * changes when the row is selected (#8114). A selected row shows its actions
 * at rest and its name gives up their slot inside the label, as an empty
 * trailing flex item that resizes no box the cut follows: one shared
 * MutationObserver re-cuts the name when the row's class changes, so a
 * resting selected row keeps no cut too wide for its room. Hover and keyboard
 * focus change no class: nothing is re-cut under the pointer (#6495).
 */
const tailsByRow = new Map<Element, Set<HTMLElement>>();
let rowClasses: MutationObserver | null = null;

/** How long after the last re-measure the labels out of view catch up. */
export const DEFER_MS = 50;

/** Remember the sizes of the boxes `tail` follows: a read-only pass, no reflow of its own. */
function recordSizes(tail: HTMLElement): void {
  const sizes = new Map<Element, string>();
  for (const el of watchedByTail.get(tail) ?? []) {
    const box = el.getBoundingClientRect();
    sizes.set(el, sizeKey(box.width, box.height));
  }
  measuredSizes.set(tail, sizes);
}

/** Measure `tails` in one batch: all layout reads before the writes (#6584). */
function measure(tails: Iterable<HTMLElement>, beforePaint = false): void {
  const live = Array.from(tails).filter((tail) => tail.isConnected);
  if (live.length === 0) return;
  closeEllipsisGaps(live, {
    measured: recordSizes,
    // A label that gives way to a shorter tail (#6471) re-renders before paint.
    notify: beforePaint ? (run) => flushSync(run) : undefined,
  });
}

/** Split `tails` into those in view, and defer the rest (#6584). */
function inView(tails: Iterable<HTMLElement>): HTMLElement[] {
  const visible: HTMLElement[] = [];
  for (const tail of tails) {
    const label = tail.parentElement;
    if (label && offscreenLabels.has(label)) deferredTails.add(tail);
    else visible.push(tail);
  }
  if (deferredTails.size > 0) {
    if (deferTimer !== null) clock.clearTimeout(deferTimer);
    deferTimer = clock.setTimeout(flushDeferred, DEFER_MS);
  }
  return visible;
}

/** Catch up the labels out of view, once nothing has resized for a while. */
function flushDeferred(): void {
  deferTimer = null;
  const tails = Array.from(deferredTails);
  deferredTails.clear();
  measure(tails);
}

function flushPending(): void {
  frame = null;
  const tails = Array.from(pendingTails);
  pendingTails.clear();
  measure(inView(tails));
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

/**
 * Measure `tail` before the next paint, together with every other tail
 * mounted or relabelled in the same task (#6584): a folder of a few hundred
 * rows expanding costs one batch, not a few reflows per row.
 */
function scheduleBeforePaint(tail: HTMLElement): void {
  mountTails.add(tail);
  if (mountQueued) return;
  mountQueued = true;
  queueMicrotask(() => {
    mountQueued = false;
    const tails = Array.from(mountTails);
    mountTails.clear();
    measure(inView(tails), true);
  });
}

/** Whether `entry` reports the size `tail` was last measured with. */
function unchanged(tail: HTMLElement, entry: ResizeObserverEntry): boolean {
  const box = entry.borderBoxSize?.[0];
  if (!box) return false;
  return measuredSizes.get(tail)?.get(entry.target) === sizeKey(box.inlineSize, box.blockSize);
}

function sharedObserver(): ResizeObserver | null {
  if (typeof ResizeObserver === "undefined") return null;
  observer ??= new ResizeObserver((entries) => {
    for (const entry of entries) {
      for (const tail of tailsByHead.get(entry.target) ?? []) {
        if (!unchanged(tail, entry)) scheduleClose(tail);
      }
    }
  });
  // A web font loading after the first measure changes every width.
  if (!fontsHooked && typeof document !== "undefined" && document.fonts) {
    fontsHooked = true;
    const again = () => {
      for (const tails of tailsByHead.values()) for (const tail of tails) scheduleClose(tail);
    };
    document.fonts.addEventListener?.("loadingdone", again);
    // Fonts that finished before the first label was measured send no event,
    // and a name cut at a word's end (#6413) sits in boxes they never resize.
    void document.fonts.ready?.then(again);
  }
  return observer;
}

/**
 * One observer for whether each label is in view (#6584). The sidebar's
 * scroll area clips it too; a margin measures a label just before it shows.
 */
function viewportObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === "undefined") return null;
  const options: IntersectionObserverInit & { scrollMargin?: string } = {
    rootMargin: "200px",
    scrollMargin: "200px",
  };
  viewport ??= new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) {
        offscreenLabels.add(entry.target);
        continue;
      }
      offscreenLabels.delete(entry.target);
      for (const tail of tailsByLabel.get(entry.target) ?? []) {
        if (deferredTails.delete(tail)) scheduleClose(tail);
      }
    }
  }, options);
  return viewport;
}

/** Re-close `tail` whenever `el` resizes. */
function watch(el: Element, tail: HTMLElement): void {
  const tails = tailsByHead.get(el);
  if (tails) tails.add(tail);
  else {
    tailsByHead.set(el, new Set([tail]));
    sharedObserver()?.observe(el, { box: "border-box" });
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

function rowClassObserver(): MutationObserver | null {
  if (typeof MutationObserver === "undefined") return null;
  rowClasses ??= new MutationObserver((records) => {
    for (const record of records) {
      for (const tail of tailsByRow.get(record.target as Element) ?? []) scheduleClose(tail);
    }
  });
  return rowClasses;
}

/**
 * The box whose class says a label's row is selected: the shared row
 * (`ui-row`) around it, else the label's own parent. A row may wrap its name
 * in a tooltip trigger (#8147), whose class never changes (run 50455569215).
 */
function selectionBox(label: Element | null): Element | null {
  return label?.closest(".ui-row") ?? label?.parentElement ?? null;
}

/** Re-cut `tail` whenever the class of `row` (its label's row) changes. */
function watchRow(row: Element, tail: HTMLElement): void {
  const tails = tailsByRow.get(row);
  if (tails) tails.add(tail);
  else {
    tailsByRow.set(row, new Set([tail]));
    rowClassObserver()?.observe(row, { attributes: true, attributeFilter: ["class"] });
  }
}

/**
 * Stop re-cutting `tail` when the class of `row` changes. The row stays
 * observed (a MutationObserver cannot let go of one target alone): a change
 * on a row with no tails left re-cuts nothing, and the browser drops the
 * registration with the row.
 */
function unwatchRow(row: Element, tail: HTMLElement): void {
  const tails = tailsByRow.get(row);
  if (!tails) return;
  tails.delete(tail);
  if (tails.size === 0) tailsByRow.delete(row);
}

/** Follow whether `label` (the tail's) is in view. */
function watchLabel(label: Element, tail: HTMLElement): void {
  const tails = tailsByLabel.get(label);
  if (tails) tails.add(tail);
  else {
    tailsByLabel.set(label, new Set([tail]));
    viewportObserver()?.observe(label);
  }
}

/** Stop following `label` for `tail`. */
function unwatchLabel(label: Element, tail: HTMLElement): void {
  deferredTails.delete(tail);
  const tails = tailsByLabel.get(label);
  if (!tails) return;
  tails.delete(tail);
  if (tails.size > 0) return;
  tailsByLabel.delete(label);
  offscreenLabels.delete(label);
  viewport?.unobserve(label);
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
 * With `tailRoom`, a name that may keep any of several tails (longest first)
 * hears, on each measure, the longest that leaves its head a readable start
 * and "…" (#6471, #6861).
 *
 * Every tail is measured in batches (#6584): those mounted or relabelled
 * together before the next paint, those whose boxes resized on the next
 * frame, and those out of view once they scroll in or the resizing stops.
 */
export function useCloseEllipsisGap(
  text: string,
  tailRoom?: { tails: readonly string[]; onFit: (index: number) => void; parting?: boolean }
): (tail: HTMLElement | null) => void {
  const tailRef = useRef<HTMLElement | null>(null);
  const labelRef = useRef<Element | null>(null);
  const rowRef = useRef<Element | null>(null);
  const tailRoomRef = useRef(tailRoom);
  useLayoutEffect(() => {
    tailRoomRef.current = tailRoom;
  }, [tailRoom]);

  const ref = useCallback((tail: HTMLElement | null) => {
    const previous = tailRef.current;
    if (previous) {
      for (const el of watchedByTail.get(previous) ?? []) unwatch(el, previous);
      if (labelRef.current) unwatchLabel(labelRef.current, previous);
      if (rowRef.current) unwatchRow(rowRef.current, previous);
      watchedByTail.delete(previous);
      measuredSizes.delete(previous);
      onTailRoom(previous, null);
    }
    tailRef.current = tail;
    labelRef.current = tail?.parentElement ?? null;
    rowRef.current = tail?.dataset.cut === "word" ? selectionBox(labelRef.current) : null;
    if (!tail) return;
    onTailRoom(tail, {
      tails: () => tailRoomRef.current?.tails ?? [],
      listener: (index) => tailRoomRef.current?.onFit(index),
      parting: () => tailRoomRef.current?.parting ?? false,
    });
    const boxes = watched(tail);
    watchedByTail.set(tail, boxes);
    for (const el of boxes) watch(el, tail);
    if (labelRef.current) watchLabel(labelRef.current, tail);
    if (rowRef.current) watchRow(rowRef.current, tail);
  }, []);

  // A new label in the same boxes does not resize the head: measure again.
  useLayoutEffect(() => {
    if (tailRef.current) scheduleBeforePaint(tailRef.current);
  }, [text]);

  return ref;
}
