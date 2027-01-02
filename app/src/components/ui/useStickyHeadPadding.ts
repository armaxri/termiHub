import { useLayoutEffect } from "react";

/** The class that gives a scroller its top scroll padding (ui.css, #10273). */
export const STICKY_HEAD_SCROLL_CLASS = "ui-scroll--sticky-head";

/** The custom property the class reads: the room the pinned header takes. */
export const STICKY_HEAD_HEIGHT_VAR = "--sticky-head-height";

/** The nearest ancestor of `el` that scrolls vertically, if any. */
export function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") return node;
  }
  return null;
}

/**
 * How far down from the scroller's top edge a pinned `head` reaches: its
 * height, moved by its sticky `top` and by the scroller's top padding, which a
 * sticky box keeps clear of. Never less than the head's own height.
 */
export function stickyHeadReach(head: HTMLElement, scroller: HTMLElement): number {
  const top = parseFloat(getComputedStyle(head).top) || 0;
  const padding = parseFloat(getComputedStyle(scroller).paddingTop) || 0;
  return head.offsetHeight + Math.max(0, top + padding);
}

/**
 * Keeps keyboard focus clear of a pinned header (WCAG 2.4.11, #10273).
 *
 * A header pinned with `position: sticky` covers the top of its scroller. When
 * focus moves up, the browser scrolls the focused control to that top edge,
 * right under the header. This hook gives the header's scroller the shared
 * `ui-scroll--sticky-head` class and keeps its `--sticky-head-height` at the
 * room the header takes, so focus scrolling and `scrollIntoView` stop below it.
 *
 * `host` is the pinned element, or an element around it when `headSelector`
 * names the pinned element (or one the same height) inside it. Pass it from a
 * callback ref, so a header that mounts later (in a portal) is found. The class
 * and the property go when the host unmounts.
 */
export function useStickyHeadPadding(host: HTMLElement | null, headSelector?: string): void {
  useLayoutEffect(() => {
    const head = host && headSelector ? host.querySelector<HTMLElement>(headSelector) : host;
    if (!head) return;
    const scroller = scrollParent(head);
    if (!scroller) return;
    const measure = () => {
      scroller.style.setProperty(STICKY_HEAD_HEIGHT_VAR, `${stickyHeadReach(head, scroller)}px`);
    };
    scroller.classList.add(STICKY_HEAD_SCROLL_CLASS);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(head);
    return () => {
      observer?.disconnect();
      scroller.classList.remove(STICKY_HEAD_SCROLL_CLASS);
      scroller.style.removeProperty(STICKY_HEAD_HEIGHT_VAR);
    };
  }, [host, headSelector]);
}
