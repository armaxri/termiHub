import { useLayoutEffect, useRef, type RefObject } from "react";
import { clock, type TimerHandle } from "@/utils/clock";

/**
 * CSS custom property holding the height of the notice pinned to the top of a
 * terminal slot (the view-mode banner or the reconnect strip), `0px` when none.
 * Set on the slot's `.terminal-context-trigger` wrapper; the terminal search bar
 * (a sibling of the slot) reads it so it opens below the notice instead of over
 * its Reconnect / Cancel button (#5823).
 */
export const TOP_NOTICE_INSET_VAR = "--terminal-top-notice-inset";

/**
 * How long a deferred write waits for an animation frame before it runs from a
 * timer instead (#6702). A WebView that is occluded or in the background pauses
 * `requestAnimationFrame`, so a frame-only write never landed: the strip grew a
 * line after mount and the terminal stayed 14px under it.
 */
export const DEFERRED_WRITE_FALLBACK_MS = 50;

/**
 * Run `run` once, after the current ResizeObserver delivery: on the next
 * animation frame, or after {@link DEFERRED_WRITE_FALLBACK_MS} when no frame
 * comes. Whichever fires first cancels the other. Returns a cancel function.
 *
 * Neither path runs inside the observer callback, so a write that resizes an
 * observed element never triggers WebKit's "ResizeObserver loop completed with
 * undelivered notifications" (#5948).
 */
export function scheduleAfterObserver(run: () => void): () => void {
  let frame: number | null = null;
  let timer: TimerHandle | null = null;
  const cancel = () => {
    if (frame !== null) cancelAnimationFrame(frame);
    if (timer !== null) clock.clearTimeout(timer);
    frame = null;
    timer = null;
  };
  const fire = () => {
    cancel();
    run();
  };
  frame = requestAnimationFrame(fire);
  timer = clock.setTimeout(fire, DEFERRED_WRITE_FALLBACK_MS);
  return cancel;
}

/** The element that owns {@link TOP_NOTICE_INSET_VAR} for `notice`'s slot. */
function insetHost(notice: HTMLElement): HTMLElement | null {
  return notice.closest<HTMLElement>(".terminal-context-trigger");
}

/**
 * Publish the height of the top-of-slot notice at `ref` as
 * {@link TOP_NOTICE_INSET_VAR} while it is mounted, tracking wraps and resizes.
 *
 * The inset moves the xterm element's `top`, and `Terminal.tsx` observes that
 * element with its own ResizeObserver. Writing the inset from inside this
 * observer's delivery would resize an observed element in the same cycle and
 * WebKit reports "ResizeObserver loop completed with undelivered notifications"
 * (#5948). So the observer only schedules the write (coalescing bursts, see
 * {@link scheduleAfterObserver}), and unchanged heights are not written at all.
 *
 * Every commit of the notice also re-measures synchronously in a layout effect
 * (#6702): a line the notice gains after mount (the auto-reconnect note) is
 * published before that paint, not one deferred frame later. A layout effect is
 * not an observer delivery, so the write is safe there. The inset only follows
 * the notice's height, and the terminal's re-fit never changes that height, so
 * there is no feedback loop.
 */
export function useTopNoticeInset(ref: RefObject<HTMLElement | null>): void {
  const publishRef = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const notice = ref.current;
    const host = notice ? insetHost(notice) : null;
    if (!notice || !host) return;
    let published: string | null = null;
    let cancelScheduled: (() => void) | null = null;
    const publish = () => {
      cancelScheduled?.();
      cancelScheduled = null;
      const value = `${Math.ceil(notice.offsetHeight)}px`;
      if (value === published) return;
      published = value;
      host.style.setProperty(TOP_NOTICE_INSET_VAR, value);
    };
    const schedule = () => {
      if (cancelScheduled === null) {
        cancelScheduled = scheduleAfterObserver(() => {
          cancelScheduled = null;
          publish();
        });
      }
    };
    // Mount: publish synchronously so the first paint already has the inset.
    publish();
    publishRef.current = publish;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(notice);
    return () => {
      publishRef.current = null;
      observer?.disconnect();
      cancelScheduled?.();
      host.style.removeProperty(TOP_NOTICE_INSET_VAR);
    };
  }, [ref]);
  // Every commit: re-measure (a no-op write is skipped).
  useLayoutEffect(() => {
    publishRef.current?.();
  });
}
