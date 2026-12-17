import { describe, expect, it } from "vitest";
import {
  clampIntoBounds,
  dropZoneLabel,
  DRAG_CHIP_WINDOW_MARGIN,
  keepDragChipInWindow,
  type DropZone,
} from "./tabDragPreview";

describe("dropZoneLabel", () => {
  it.each<[DropZone, string]>([
    ["left", "Split left"],
    ["right", "Split right"],
    ["top", "Split up"],
    ["bottom", "Split down"],
    ["center", "Move here"],
  ])("names what a drop on %s does", (zone, label) => {
    expect(dropZoneLabel(zone)).toBe(label);
  });
});

describe("clampIntoBounds", () => {
  const bounds = { top: 0, left: 0, width: 800, height: 600 };
  const chip = { top: 10, left: 100, width: 150, height: 30 };

  it("leaves a chip that stays inside alone", () => {
    expect(clampIntoBounds({ x: 50, y: 40 }, chip, bounds)).toEqual({ x: 50, y: 40 });
  });

  it("stops the chip at the right edge", () => {
    // 100 + 600 + 150 = 850 > 800: the chip's right edge is held at 800.
    expect(clampIntoBounds({ x: 600, y: 0 }, chip, bounds)).toEqual({ x: 550, y: 0 });
  });

  it("stops the chip at the bottom edge", () => {
    expect(clampIntoBounds({ x: 0, y: 700 }, chip, bounds)).toEqual({ x: 0, y: 560 });
  });

  it("stops the chip at the left and top edges", () => {
    expect(clampIntoBounds({ x: -300, y: -50 }, chip, bounds)).toEqual({ x: -100, y: -10 });
  });

  it("keeps the margin free on every side", () => {
    expect(clampIntoBounds({ x: 600, y: 700 }, chip, bounds, 4)).toEqual({ x: 546, y: 556 });
    expect(clampIntoBounds({ x: -300, y: -50 }, chip, bounds, 4)).toEqual({ x: -96, y: -6 });
  });

  it("pins a chip wider than the bounds to the left edge", () => {
    const wide = { top: 0, left: 0, width: 900, height: 30 };
    expect(clampIntoBounds({ x: 10, y: 0 }, wide, bounds).x).toBe(0);
  });
});

describe("keepDragChipInWindow", () => {
  const base = {
    activatorEvent: null,
    active: null,
    activeNodeRect: null,
    containerNodeRect: null,
    over: null,
    overlayNodeRect: null,
    scrollableAncestors: [],
    scrollableAncestorRects: [],
  };
  const rect = (left: number, top: number, width: number, height: number) => ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  });

  it("clamps the chip into the window, keeping the scale", () => {
    const out = keepDragChipInWindow({
      ...base,
      transform: { x: 900, y: 900, scaleX: 1, scaleY: 1 },
      draggingNodeRect: rect(100, 10, 150, 30),
      windowRect: rect(0, 0, 1000, 700),
    });
    expect(out).toEqual({
      x: 1000 - DRAG_CHIP_WINDOW_MARGIN - 250,
      y: 700 - DRAG_CHIP_WINDOW_MARGIN - 40,
      scaleX: 1,
      scaleY: 1,
    });
  });

  it("passes the transform through before dnd-kit has measured", () => {
    const transform = { x: 5, y: 6, scaleX: 1, scaleY: 1 };
    expect(
      keepDragChipInWindow({ ...base, transform, draggingNodeRect: null, windowRect: null })
    ).toBe(transform);
  });
});
