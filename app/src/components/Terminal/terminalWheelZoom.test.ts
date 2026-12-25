/**
 * Ctrl/Cmd + wheel and trackpad pinch step the terminal text size (#8835),
 * throttled, and leave the wheel to a program with mouse reporting on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  attachTerminalWheelZoom,
  isZoomWheel,
  WHEEL_ZOOM_MIN_INTERVAL_MS,
  WHEEL_ZOOM_STEP_PX,
} from "./terminalWheelZoom";
import type { Platform } from "@/utils/platform";

let element: HTMLDivElement;
let inner: HTMLDivElement;
let reporting: boolean;
let step: ReturnType<typeof vi.fn<(delta: 1 | -1) => void>>;
let dispose: (() => void) | null;

function setup(platform: Platform) {
  dispose = attachTerminalWheelZoom(element, {
    platform,
    isMouseReportingActive: () => reporting,
    step,
  }).dispose;
}

/** Dispatch a wheel on the inner element (xterm's viewport stands there). */
function wheel(init: WheelEventInit): WheelEvent {
  const e = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
  inner.dispatchEvent(e);
  return e;
}

/** Dispatch a WebKit pinch gesture event with `scale`. */
function gesture(type: "gesturestart" | "gesturechange", scale: number): Event {
  const e = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(e, "scale", { value: scale });
  inner.dispatchEvent(e);
  return e;
}

beforeEach(() => {
  vi.useFakeTimers();
  element = document.createElement("div");
  inner = document.createElement("div");
  element.appendChild(inner);
  document.body.appendChild(element);
  reporting = false;
  step = vi.fn<(delta: 1 | -1) => void>();
  dispose = null;
});

afterEach(() => {
  dispose?.();
  element.remove();
  vi.useRealTimers();
});

describe("isZoomWheel", () => {
  it("takes Cmd (or a pinch's Ctrl) on macOS and Ctrl elsewhere", () => {
    expect(isZoomWheel({ metaKey: true, ctrlKey: false }, "macos")).toBe(true);
    expect(isZoomWheel({ metaKey: false, ctrlKey: true }, "macos")).toBe(true);
    expect(isZoomWheel({ metaKey: false, ctrlKey: false }, "macos")).toBe(false);
    expect(isZoomWheel({ metaKey: false, ctrlKey: true }, "windows")).toBe(true);
    expect(isZoomWheel({ metaKey: true, ctrlKey: false }, "linux")).toBe(false);
  });
});

describe("modifier wheel zoom", () => {
  it("wheel up with Ctrl makes the text bigger, wheel down smaller", () => {
    setup("linux");
    wheel({ ctrlKey: true, deltaY: -100 });
    expect(step).toHaveBeenLastCalledWith(1);
    vi.advanceTimersByTime(WHEEL_ZOOM_MIN_INTERVAL_MS);
    wheel({ ctrlKey: true, deltaY: 100 });
    expect(step).toHaveBeenLastCalledWith(-1);
    expect(step).toHaveBeenCalledTimes(2);
  });

  it("uses Cmd on macOS and stops the event so xterm does not scroll", () => {
    setup("macos");
    const outer = vi.fn();
    element.addEventListener("wheel", outer);
    const e = wheel({ metaKey: true, deltaY: -100 });
    expect(step).toHaveBeenCalledWith(1);
    expect(e.defaultPrevented).toBe(true);
    expect(outer).not.toHaveBeenCalled();
  });

  it("leaves a plain wheel to scrolling", () => {
    setup("windows");
    const e = wheel({ deltaY: -100 });
    expect(step).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it("leaves the wheel to a program with mouse reporting on", () => {
    setup("linux");
    reporting = true;
    const e = wheel({ ctrlKey: true, deltaY: -100 });
    expect(step).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it("adds small pinch deltas up to one step", () => {
    setup("macos");
    const tick = WHEEL_ZOOM_STEP_PX / 4;
    for (let i = 0; i < 3; i++) wheel({ ctrlKey: true, deltaY: -tick });
    expect(step).not.toHaveBeenCalled();
    wheel({ ctrlKey: true, deltaY: -tick });
    expect(step).toHaveBeenCalledOnce();
    expect(step).toHaveBeenCalledWith(1);
  });

  it("throttles a fast flick to one step per interval", () => {
    setup("windows");
    for (let i = 0; i < 10; i++) wheel({ ctrlKey: true, deltaY: -100 });
    expect(step).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(WHEEL_ZOOM_MIN_INTERVAL_MS);
    wheel({ ctrlKey: true, deltaY: -100 });
    expect(step).toHaveBeenCalledTimes(2);
  });

  it("counts line-mode wheels in lines", () => {
    setup("linux");
    wheel({ ctrlKey: true, deltaY: 3, deltaMode: 1 });
    expect(step).toHaveBeenCalledWith(-1);
  });

  it("stops listening once disposed", () => {
    setup("linux");
    dispose!();
    dispose = null;
    wheel({ ctrlKey: true, deltaY: -100 });
    expect(step).not.toHaveBeenCalled();
  });
});

describe("WebKit pinch gestures", () => {
  it("a pinch out steps bigger, a pinch in smaller", () => {
    setup("macos");
    gesture("gesturestart", 1);
    gesture("gesturechange", 1.05);
    expect(step).not.toHaveBeenCalled();
    const e = gesture("gesturechange", 1.2);
    expect(step).toHaveBeenLastCalledWith(1);
    expect(e.defaultPrevented).toBe(true);
    vi.advanceTimersByTime(WHEEL_ZOOM_MIN_INTERVAL_MS);
    gesture("gesturechange", 1.0);
    expect(step).toHaveBeenLastCalledWith(-1);
  });

  it("leaves the gesture alone while mouse reporting is on", () => {
    setup("macos");
    reporting = true;
    gesture("gesturestart", 1);
    gesture("gesturechange", 2);
    expect(step).not.toHaveBeenCalled();
  });
});
