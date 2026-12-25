/**
 * Ctrl/Cmd + wheel and trackpad pinch step a terminal's text size (#8835).
 *
 * - **Modifier wheel**: Cmd + wheel on macOS, Ctrl + wheel on Windows and
 *   Linux. Wheel up (or a pinch out) makes the text bigger, wheel down smaller.
 * - **Pinch**: Chromium-based engines (WebView2, and Chrome in the visual
 *   harness) report a trackpad pinch as a wheel event with `ctrlKey` set, so it
 *   takes the same path on every platform. WebKit (macOS) reports it as
 *   `gesturestart` / `gesturechange` events with a `scale`, handled here too.
 *
 * Each step goes through the same `stepTerminalTextSize` the Cmd/Ctrl + = / -
 * shortcuts use, so the level chip shows and the per-tab size changes the same
 * way. The steps are throttled: wheel deltas add up until they reach
 * {@link WHEEL_ZOOM_STEP_PX}, and two steps are at least
 * {@link WHEEL_ZOOM_MIN_INTERVAL_MS} apart, so a fast flick or a long pinch
 * does not run the size to its limit in a blink.
 *
 * While the program in the terminal has mouse reporting on (tmux, vim with
 * `mouse=a`) the wheel belongs to it, so the gesture is left alone, as for
 * right-click (#3801) and middle-click paste (#6755).
 */
import { clock } from "@/utils/clock";
import type { Platform } from "@/utils/platform";

/** The wheel distance, in pixels, one text size step takes. */
export const WHEEL_ZOOM_STEP_PX = 40;
/** The least time between two text size steps of one gesture. */
export const WHEEL_ZOOM_MIN_INTERVAL_MS = 60;
/** The pinch scale change, as a ratio, one text size step takes. */
export const PINCH_ZOOM_STEP_RATIO = 1.1;

/** Pixels per line and per page, for wheel events not counted in pixels. */
const LINE_PX = 16;
const PAGE_PX = 400;

/** What {@link attachTerminalWheelZoom} needs from the terminal. */
export interface TerminalWheelZoomDeps {
  platform: Platform;
  /** Whether the program in the terminal has turned mouse reporting on. */
  isMouseReportingActive: () => boolean;
  /** Step the terminal's text size by one pixel: `1` bigger, `-1` smaller. */
  step: (delta: 1 | -1) => void;
}

/** The subset of a WebKit `GestureEvent` this module reads. */
interface PinchGestureEvent extends Event {
  scale: number;
}

/** Whether a wheel event asks for zoom rather than scroll on this platform. */
export function isZoomWheel(
  e: Pick<WheelEvent, "ctrlKey" | "metaKey">,
  platform: Platform
): boolean {
  // `ctrlKey` is also how Chromium reports a trackpad pinch, on every platform.
  return platform === "macos" ? e.metaKey || e.ctrlKey : e.ctrlKey;
}

/** A wheel event's vertical distance in pixels. */
function wheelPixels(e: WheelEvent): number {
  if (e.deltaMode === 1) return e.deltaY * LINE_PX;
  if (e.deltaMode === 2) return e.deltaY * PAGE_PX;
  return e.deltaY;
}

/**
 * Listen on the terminal's container for zoom wheels and pinches. The wheel
 * listener runs in the capture phase so it sees the event before xterm's own
 * scroll handler, and stops it there when it zooms. Returns a disposer.
 */
export function attachTerminalWheelZoom(
  el: HTMLElement,
  deps: TerminalWheelZoomDeps
): { dispose: () => void } {
  let pending = 0;
  let lastStepAt = Number.NEGATIVE_INFINITY;
  let pinchScale = 1;

  /** Step once, unless the last step was too recent. */
  const tryStep = (delta: 1 | -1): boolean => {
    const now = clock.now();
    if (now - lastStepAt < WHEEL_ZOOM_MIN_INTERVAL_MS) return false;
    lastStepAt = now;
    deps.step(delta);
    return true;
  };

  const onWheel = (e: WheelEvent) => {
    if (!isZoomWheel(e, deps.platform)) return;
    if (deps.isMouseReportingActive()) return;
    // Neither xterm's scroll nor the web view's own page zoom.
    e.preventDefault();
    e.stopPropagation();
    const px = wheelPixels(e);
    if (px === 0) return;
    // A turn of direction starts over, so the first tick back already counts.
    if (Math.sign(px) !== Math.sign(pending)) pending = 0;
    pending += px;
    if (Math.abs(pending) < WHEEL_ZOOM_STEP_PX) return;
    // Wheel up / pinch out (negative deltaY) is bigger.
    if (tryStep(pending < 0 ? 1 : -1)) pending = 0;
  };

  const onGestureStart = (e: Event) => {
    pinchScale = 1;
    if (deps.isMouseReportingActive()) return;
    e.preventDefault();
  };

  const onGestureChange = (e: Event) => {
    if (deps.isMouseReportingActive()) return;
    e.preventDefault();
    const scale = (e as PinchGestureEvent).scale;
    if (!Number.isFinite(scale) || scale <= 0) return;
    const ratio = scale / pinchScale;
    if (ratio >= PINCH_ZOOM_STEP_RATIO) {
      if (tryStep(1)) pinchScale = scale;
    } else if (ratio <= 1 / PINCH_ZOOM_STEP_RATIO) {
      if (tryStep(-1)) pinchScale = scale;
    }
  };

  el.addEventListener("wheel", onWheel, { capture: true, passive: false });
  el.addEventListener("gesturestart", onGestureStart);
  el.addEventListener("gesturechange", onGestureChange);
  return {
    dispose: () => {
      el.removeEventListener("wheel", onWheel, { capture: true });
      el.removeEventListener("gesturestart", onGestureStart);
      el.removeEventListener("gesturechange", onGestureChange);
    },
  };
}
