/**
 * The top-notice inset must not write from inside a ResizeObserver delivery (#5948).
 *
 * The inset moves the xterm element's `top`, which `Terminal.tsx` observes with its
 * own ResizeObserver. Writing it synchronously from the notice's observer callback
 * resizes an observed element in the same delivery cycle, and WebKit reports
 * "ResizeObserver loop completed with undelivered notifications". The hook defers
 * the write to the next animation frame and skips no-op writes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  DEFERRED_WRITE_FALLBACK_MS,
  TOP_NOTICE_INSET_VAR,
  useTopNoticeInset,
} from "./topNoticeInset";

type RoCallback = (entries: ResizeObserverEntry[], observer: ResizeObserver) => void;

let roCallbacks: RoCallback[] = [];
let rafQueue: Map<number, FrameRequestCallback>;
let nextRaf = 1;

class FakeResizeObserver {
  constructor(private readonly cb: RoCallback) {
    roCallbacks.push(cb);
  }
  observe() {}
  unobserve() {}
  disconnect() {
    roCallbacks = roCallbacks.filter((c) => c !== this.cb);
  }
}

function deliverResize() {
  for (const cb of [...roCallbacks]) cb([], {} as ResizeObserver);
}

function flushFrames() {
  const frames = [...rafQueue.values()];
  rafQueue.clear();
  for (const f of frames) f(0);
}

let height = 20;

function Notice({ note }: { note?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useTopNoticeInset(ref);
  return <div ref={ref}>{note}</div>;
}

let container: HTMLDivElement;
let root: Root;
/** Set while a test's root is mounted; afterEach unmounts it (#6942). */
let mounted = false;

function renderNotice(note?: string) {
  act(() => {
    root.render(
      <div className="terminal-context-trigger">
        <Notice note={note} />
      </div>
    );
  });
}

function renderInSlot(): {
  host: HTMLElement;
  unmount: () => void;
  rerender: (note: string) => void;
} {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  mounted = true;
  renderNotice();
  const host = container.querySelector<HTMLElement>(".terminal-context-trigger")!;
  return { host, unmount: unmountNotice, rerender: renderNotice };
}

function unmountNotice() {
  if (!mounted) return;
  mounted = false;
  act(() => root.unmount());
}

beforeEach(() => {
  roCallbacks = [];
  rafQueue = new Map();
  nextRaf = 1;
  height = 20;
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    const id = nextRaf++;
    rafQueue.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    rafQueue.delete(id);
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => height);
});

afterEach(() => {
  // Unmount while the rAF stubs are still installed: the hook's cleanup cancels a
  // pending write's frame and its fallback timer. A test that left the notice
  // mounted used to leave a real 50ms timer behind, which fired after jsdom was
  // torn down and threw "cancelAnimationFrame is not defined" (#6942).
  unmountNotice();
  container?.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useTopNoticeInset (#5948)", () => {
  it("publishes the initial height synchronously on mount", () => {
    const { host } = renderInSlot();
    expect(host.style.getPropertyValue(TOP_NOTICE_INSET_VAR)).toBe("20px");
  });

  it("does not write the inset synchronously from the observer callback", () => {
    const { host } = renderInSlot();
    const setProperty = vi.spyOn(host.style, "setProperty");
    height = 44;
    deliverResize();
    expect(setProperty).not.toHaveBeenCalled();
    expect(host.style.getPropertyValue(TOP_NOTICE_INSET_VAR)).toBe("20px");
    flushFrames();
    expect(host.style.getPropertyValue(TOP_NOTICE_INSET_VAR)).toBe("44px");
  });

  it("skips the write when the height is unchanged", () => {
    const { host } = renderInSlot();
    const setProperty = vi.spyOn(host.style, "setProperty");
    deliverResize();
    flushFrames();
    expect(setProperty).not.toHaveBeenCalled();
  });

  it("coalesces several deliveries into one frame", () => {
    renderInSlot();
    height = 30;
    deliverResize();
    deliverResize();
    deliverResize();
    expect(rafQueue.size).toBe(1);
  });

  it("cancels a pending frame and clears the inset on unmount", () => {
    const { host, unmount } = renderInSlot();
    height = 50;
    deliverResize();
    expect(rafQueue.size).toBe(1);
    unmount();
    expect(rafQueue.size).toBe(0);
    expect(host.style.getPropertyValue(TOP_NOTICE_INSET_VAR)).toBe("");
  });
});

describe("useTopNoticeInset keeps up with a notice that grows (#6702)", () => {
  it("re-measures on every commit, so a line added after mount moves the terminal at once", () => {
    // The telnet strip gained its auto-reconnect note after mount: 44px -> 58px.
    height = 44;
    const { host, rerender } = renderInSlot();
    expect(host.style.getPropertyValue(TOP_NOTICE_INSET_VAR)).toBe("44px");
    height = 57.5;
    rerender("Auto-reconnect is off for this connection.");
    // No frame and no timer needed: the commit published it.
    expect(rafQueue.size).toBe(0);
    expect(host.style.getPropertyValue(TOP_NOTICE_INSET_VAR)).toBe("58px");
  });

  it("publishes from a timer when no animation frame comes (occluded WebView)", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { host } = renderInSlot();
      height = 58;
      deliverResize();
      expect(host.style.getPropertyValue(TOP_NOTICE_INSET_VAR)).toBe("20px");
      // Frames are paused: never flush rafQueue.
      vi.advanceTimersByTime(DEFERRED_WRITE_FALLBACK_MS);
      expect(host.style.getPropertyValue(TOP_NOTICE_INSET_VAR)).toBe("58px");
      // The fallback cancelled the frame, so a late frame does not write again.
      expect(rafQueue.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("unmounting with a write pending leaves no timer and no frame behind (#6942)", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { unmount } = renderInSlot();
      height = 40;
      deliverResize();
      expect(vi.getTimerCount()).toBe(1);
      expect(rafQueue.size).toBe(1);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
      expect(rafQueue.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a frame that fires first cancels the timer", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { host } = renderInSlot();
      const setProperty = vi.spyOn(host.style, "setProperty");
      height = 30;
      deliverResize();
      flushFrames();
      expect(setProperty).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
