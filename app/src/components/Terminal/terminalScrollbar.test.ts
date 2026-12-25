import { afterEach, describe, it, expect, vi } from "vitest";
import { FLOATING_ZOOM_VAR } from "@/utils/interfaceZoom";
import type { Terminal as XTerm } from "@xterm/xterm";
import {
  computeThumbGeometry,
  dragOffsetToLine,
  createTerminalScrollbar,
  MIN_THUMB_PX,
} from "./terminalScrollbar";

describe("computeThumbGeometry", () => {
  it("hides the thumb when there is no scrollback", () => {
    const geo = computeThumbGeometry({
      viewportY: 0,
      baseY: 0,
      rows: 24,
      trackHeightPx: 240,
    });
    expect(geo.visible).toBe(false);
  });

  it("sizes the thumb proportionally to the visible fraction", () => {
    // 24 visible rows out of 24 + 24 = 48 total → half the track.
    const geo = computeThumbGeometry({
      viewportY: 0,
      baseY: 24,
      rows: 24,
      trackHeightPx: 240,
    });
    expect(geo.visible).toBe(true);
    expect(geo.thumbHeightPx).toBeCloseTo(120, 5);
    expect(geo.thumbTopPx).toBe(0);
  });

  it("pins the thumb to the bottom when scrolled fully down", () => {
    const geo = computeThumbGeometry({
      viewportY: 24,
      baseY: 24,
      rows: 24,
      trackHeightPx: 240,
    });
    // thumb height 120 → max top is 240 - 120 = 120.
    expect(geo.thumbTopPx).toBeCloseTo(120, 5);
  });

  it("places the thumb mid-track at a mid scroll position", () => {
    const geo = computeThumbGeometry({
      viewportY: 12,
      baseY: 24,
      rows: 24,
      trackHeightPx: 240,
    });
    expect(geo.thumbTopPx).toBeCloseTo(60, 5);
  });

  it("never renders a thumb smaller than the minimum, even with huge scrollback", () => {
    const geo = computeThumbGeometry({
      viewportY: 0,
      baseY: 100000,
      rows: 24,
      trackHeightPx: 240,
    });
    expect(geo.thumbHeightPx).toBe(MIN_THUMB_PX);
    expect(geo.visible).toBe(true);
  });

  it("clamps the thumb height to the track height", () => {
    const geo = computeThumbGeometry({
      viewportY: 0,
      baseY: 1,
      rows: 1000,
      trackHeightPx: 240,
    });
    expect(geo.thumbHeightPx).toBeLessThanOrEqual(240);
  });
});

describe("dragOffsetToLine", () => {
  it("maps the top of the track to line 0", () => {
    const line = dragOffsetToLine({
      dragTopPx: 0,
      trackHeightPx: 240,
      thumbHeightPx: 120,
      baseY: 24,
    });
    expect(line).toBe(0);
  });

  it("maps the bottom of the travel range to baseY", () => {
    const line = dragOffsetToLine({
      dragTopPx: 120, // trackHeight - thumbHeight
      trackHeightPx: 240,
      thumbHeightPx: 120,
      baseY: 24,
    });
    expect(line).toBe(24);
  });

  it("clamps out-of-range drag offsets", () => {
    expect(
      dragOffsetToLine({
        dragTopPx: -50,
        trackHeightPx: 240,
        thumbHeightPx: 120,
        baseY: 24,
      })
    ).toBe(0);
    expect(
      dragOffsetToLine({
        dragTopPx: 9999,
        trackHeightPx: 240,
        thumbHeightPx: 120,
        baseY: 24,
      })
    ).toBe(24);
  });

  it("round-trips geometry → drag offset → line", () => {
    const baseY = 80;
    const rows = 24;
    const trackHeightPx = 300;
    for (const viewportY of [0, 10, 40, 60, 80]) {
      const geo = computeThumbGeometry({ viewportY, baseY, rows, trackHeightPx });
      const line = dragOffsetToLine({
        dragTopPx: geo.thumbTopPx,
        trackHeightPx,
        thumbHeightPx: geo.thumbHeightPx,
        baseY,
      });
      expect(line).toBe(viewportY);
    }
  });
});

describe("createTerminalScrollbar thumb visibility during drag", () => {
  /** Minimal xterm stub exposing only the API the scrollbar touches. */
  function fakeXterm(): XTerm {
    const noopDisposable = { dispose: () => {} };
    return {
      rows: 24,
      buffer: { active: { viewportY: 0, baseY: 24 } },
      onScroll: () => noopDisposable,
      onResize: () => noopDisposable,
      onWriteParsed: () => noopDisposable,
      scrollToLine: () => {},
      scrollLines: () => {},
    } as unknown as XTerm;
  }

  /** Build a gutter+thumb wired to a scrollbar controller, mounted in the DOM. */
  function mountScrollbar() {
    const gutter = document.createElement("div");
    const thumb = document.createElement("div");
    thumb.className = "terminal-vscroll-thumb";
    gutter.appendChild(thumb);
    document.body.appendChild(gutter);
    const controller = createTerminalScrollbar({ xterm: fakeXterm(), gutter, thumb });
    return { gutter, thumb, controller };
  }

  const isDragging = (thumb: HTMLElement): boolean =>
    thumb.classList.contains("terminal-vscroll-thumb--dragging");

  it("marks the thumb as dragging on pointerdown and clears it on pointerup", () => {
    const { gutter, thumb, controller } = mountScrollbar();

    // A drag keeps the thumb pinned visible even if the pointer later leaves
    // the terminal (which would otherwise drop the :hover reveal).
    thumb.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientY: 10 }));
    expect(isDragging(thumb)).toBe(true);

    window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientY: 40 }));
    expect(isDragging(thumb)).toBe(false);

    controller.dispose();
    gutter.remove();
  });

  it("clears the dragging flag on dispose (torn down mid-drag)", () => {
    const { gutter, thumb, controller } = mountScrollbar();

    thumb.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientY: 10 }));
    expect(isDragging(thumb)).toBe(true);

    controller.dispose();
    expect(isDragging(thumb)).toBe(false);

    gutter.remove();
  });
});

describe("createTerminalScrollbar under the interface zoom (#8728)", () => {
  afterEach(() => {
    document.documentElement.style.removeProperty(FLOATING_ZOOM_VAR);
  });

  /** A 240px track over 48 lines (24 rows): the thumb is 120px, travelling 120px. */
  function mount(
    scrollToLine: (line: number) => void,
    scrollLines: (n: number) => void,
    viewportY = 0
  ) {
    const disposable = { dispose: () => {} };
    const xterm = {
      rows: 24,
      buffer: { active: { viewportY, baseY: 24 } },
      onScroll: () => disposable,
      onResize: () => disposable,
      onWriteParsed: () => disposable,
      scrollToLine,
      scrollLines,
    } as unknown as XTerm;
    const gutter = document.createElement("div");
    const thumb = document.createElement("div");
    gutter.appendChild(thumb);
    document.body.appendChild(gutter);
    Object.defineProperty(gutter, "clientHeight", { configurable: true, value: 240 });
    gutter.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
    const controller = createTerminalScrollbar({ xterm, gutter, thumb });
    return { gutter, thumb, controller };
  }

  it("moves the thumb as far as the pointer, not the zoom times that", () => {
    document.documentElement.style.setProperty(FLOATING_ZOOM_VAR, "1.5");
    const lines: number[] = [];
    const { gutter, thumb, controller } = mount(
      (line) => lines.push(line),
      () => {}
    );
    thumb.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientY: 110 }));
    // 60 viewport px are 40 layout px at 150 %: a third of the 120px travel.
    window.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientY: 170 }));
    expect(lines).toEqual([8]);
    window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientY: 170 }));
    controller.dispose();
    gutter.remove();
  });

  it("pages toward a track click measured in layout px", () => {
    document.documentElement.style.setProperty(FLOATING_ZOOM_VAR, "2");
    const paged: number[] = [];
    const { gutter, controller } = mount(
      () => {},
      (n) => paged.push(n),
      24
    );
    // Scrolled to the bottom, the thumb spans 120..240 layout px. 200 viewport
    // px below the track's top are 100 layout px at 200 %: above the thumb.
    gutter.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientY: 300 }));
    expect(paged).toEqual([-24]);
    controller.dispose();
    gutter.remove();
  });
});

describe("createTerminalScrollbar under an output flood (#6074)", () => {
  it("renders the thumb once per frame however many lines scroll", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    try {
      let scrolled: () => void = () => {};
      const disposable = { dispose: () => {} };
      const active = { viewportY: 0, baseY: 0 };
      const xterm = {
        rows: 24,
        buffer: { active },
        onScroll: (cb: () => void) => {
          scrolled = cb;
          return disposable;
        },
        onResize: () => disposable,
        onWriteParsed: () => disposable,
      } as unknown as XTerm;
      const gutter = document.createElement("div");
      let layoutReads = 0;
      Object.defineProperty(gutter, "clientHeight", {
        get: () => {
          layoutReads += 1;
          return 240;
        },
      });
      const thumb = document.createElement("div");
      const controller = createTerminalScrollbar({ xterm, gutter, thumb });
      layoutReads = 0;

      for (let line = 1; line <= 1000; line++) {
        active.baseY = active.viewportY = line;
        scrolled();
      }
      expect(layoutReads).toBe(0);
      expect(frames).toHaveLength(1);

      frames[0](0);
      expect(layoutReads).toBe(1);
      expect(thumb.style.display).toBe("block");

      scrolled();
      expect(frames).toHaveLength(2);
      controller.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
