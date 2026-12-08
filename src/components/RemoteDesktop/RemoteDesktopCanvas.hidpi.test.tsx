/**
 * HiDPI rendering of the remote-desktop canvas (#6928): the bitmap is sized in
 * device pixels, 1:1 means one remote pixel per device pixel, Match Window asks
 * for the device-pixel size plus the display scale, and pointer positions map
 * back through the device pixel ratio.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { installCanvas2DStub, type CanvasStubHandle } from "@/test/canvasMock";
import { RemoteDesktopCanvas } from "./RemoteDesktopCanvas";
import type { RemoteDesktopFrameHandlers } from "@/services/remoteDesktopFrames";
import type { ScaleMode } from "@/types/remoteDesktop";

let handlers: RemoteDesktopFrameHandlers | null = null;

vi.mock("@/services/remoteDesktopFrames", () => ({
  WIRE_VERSION: 2,
  subscribeRemoteDesktopFrames: vi.fn((_sessionId: string, h: RemoteDesktopFrameHandlers) => {
    handlers = h;
    return Promise.resolve({
      unsubscribe: vi.fn(),
      acceptsJpeg: true,
      disableJpeg: vi.fn(() => Promise.resolve()),
    });
  }),
}));

vi.mock("@/services/api", () => ({
  remoteDesktopRequestFullFrame: vi.fn(() => Promise.resolve()),
}));

let host: HTMLDivElement;
let root: Root;
let canvasStub: CanvasStubHandle;
let rafQueue: FrameRequestCallback[] = [];
let resizeObserverCallback: ResizeObserverCallback | null = null;

/** Pretend the window is on a display with this device pixel ratio. */
function setDevicePixelRatio(ratio: number): void {
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: ratio });
}

function canvasEl(): HTMLCanvasElement {
  const el = host.querySelector<HTMLCanvasElement>('[data-testid="remote-desktop-canvas"]');
  if (!el) throw new Error("canvas not rendered");
  return el;
}

function render(scaleMode: ScaleMode, cssWidth: number, cssHeight: number) {
  const onInput = vi.fn();
  const onResize = vi.fn();
  act(() => {
    root.render(
      <RemoteDesktopCanvas
        sessionId="sess-1"
        scaleMode={scaleMode}
        viewOnly={false}
        onInput={onInput}
        onResize={onResize}
      />
    );
  });
  const surface = host.querySelector<HTMLElement>(".rd-canvas");
  if (!surface) throw new Error("container not rendered");
  Object.defineProperty(surface, "clientWidth", { configurable: true, value: cssWidth });
  Object.defineProperty(surface, "clientHeight", { configurable: true, value: cssHeight });
  return { onInput, onResize };
}

/** Deliver a full frame of `width × height` and run the repaint it schedules. */
function emitFrame(width: number, height: number): void {
  act(() =>
    handlers?.onFrame({
      kind: "frame",
      width,
      height,
      rects: [{ x: 0, y: 0, width, height, data: new Uint8ClampedArray(width * height * 4) }],
    })
  );
  const callbacks = rafQueue;
  rafQueue = [];
  act(() => callbacks.forEach((cb) => cb(performance.now())));
}

function lastDraw(): unknown[] {
  const calls = canvasStub.contextFor(canvasEl()).drawImage.mock.calls;
  return calls[calls.length - 1].slice(1);
}

describe("RemoteDesktopCanvas on HiDPI displays (#6928)", () => {
  beforeEach(() => {
    handlers = null;
    rafQueue = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {});
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: ResizeObserverCallback) {
          resizeObserverCallback = cb;
        }
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      }
    );
    canvasStub = installCanvas2DStub();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    canvasStub.restore();
    vi.unstubAllGlobals();
    setDevicePixelRatio(1);
  });

  it("DPR 2, fit: the bitmap holds device pixels and a 2x remote is drawn 1:1, unsmoothed", () => {
    setDevicePixelRatio(2);
    render("fit", 600, 400);
    emitFrame(1200, 800);
    const canvas = canvasEl();
    expect([canvas.width, canvas.height]).toEqual([1200, 800]);
    expect(lastDraw()).toEqual([0, 0, 1200, 800, 0, 0, 1200, 800]);
    expect(canvasStub.contextFor(canvas).imageSmoothingEnabled).toBe(false);
  });

  it("DPR 1, fit: a downscale is smoothed instead of dropping rows", () => {
    setDevicePixelRatio(1);
    render("fit", 600, 400);
    emitFrame(1200, 800);
    expect([canvasEl().width, canvasEl().height]).toEqual([600, 400]);
    expect(lastDraw()).toEqual([0, 0, 1200, 800, 0, 0, 600, 400]);
    expect(canvasStub.contextFor(canvasEl()).imageSmoothingEnabled).toBe(true);
  });

  it("DPR 2, 1:1: one remote pixel per device pixel, at half the CSS size", () => {
    setDevicePixelRatio(2);
    render("pixel", 300, 200);
    emitFrame(400, 300);
    const canvas = canvasEl();
    expect([canvas.width, canvas.height]).toEqual([400, 300]);
    expect([canvas.style.width, canvas.style.height]).toEqual(["200px", "150px"]);
  });

  it("DPR 2, 1:1: a pointer position maps through the device pixel ratio", () => {
    setDevicePixelRatio(2);
    const { onInput } = render("pixel", 300, 200);
    emitFrame(400, 300);
    act(() => {
      canvasEl().dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, clientX: 10, clientY: 20, buttons: 1 })
      );
    });
    expect(onInput).toHaveBeenCalledWith({ kind: "pointer", x: 20, y: 40, buttons: 1 });
  });

  it.each([
    [1, 600, 400, 100],
    [2, 1200, 800, 200],
    [1.5, 900, 600, 150],
  ])(
    "DPR %s, match window: asks for the device-pixel size at the display scale",
    (ratio, width, height, scalePercent) => {
      vi.useFakeTimers();
      try {
        setDevicePixelRatio(ratio);
        const { onResize } = render("match", 600, 400);
        act(() => resizeObserverCallback?.([], {} as ResizeObserver));
        act(() => {
          vi.advanceTimersByTime(300);
        });
        expect(onResize).toHaveBeenCalledWith(width, height, scalePercent);
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it("re-lays out when the window moves to a display with another ratio", () => {
    const listeners: Array<() => void> = [];
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({
        addEventListener: (_type: string, cb: () => void) => listeners.push(cb),
        removeEventListener: vi.fn(),
      }))
    );
    setDevicePixelRatio(1);
    render("fit", 600, 400);
    emitFrame(1200, 800);
    expect(canvasEl().width).toBe(600);

    setDevicePixelRatio(2);
    act(() => listeners.forEach((cb) => cb()));
    expect([canvasEl().width, canvasEl().height]).toEqual([1200, 800]);
  });
});
