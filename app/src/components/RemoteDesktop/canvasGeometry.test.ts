import { describe, expect, it } from "vitest";
import {
  canvasLayout,
  displayScalePercent,
  matchWindowSize,
  normalizeDevicePixelRatio,
  toFramebufferPoint,
  type CanvasLayoutInput,
} from "./canvasGeometry";

const REGION = { x: 0, y: 0, width: 1000, height: 500 };

function layout(overrides: Partial<CanvasLayoutInput>) {
  return canvasLayout({
    scaleMode: "fit",
    containerWidth: 500,
    containerHeight: 250,
    devicePixelRatio: 1,
    region: REGION,
    ...overrides,
  });
}

describe("normalizeDevicePixelRatio", () => {
  it("keeps a real ratio and falls back to 1 for missing or nonsense values", () => {
    expect(normalizeDevicePixelRatio(2)).toBe(2);
    expect(normalizeDevicePixelRatio(1.5)).toBe(1.5);
    expect(normalizeDevicePixelRatio(undefined)).toBe(1);
    expect(normalizeDevicePixelRatio(0)).toBe(1);
    expect(normalizeDevicePixelRatio(Number.NaN)).toBe(1);
    expect(normalizeDevicePixelRatio(-2)).toBe(1);
  });
});

describe("canvasLayout", () => {
  describe("fit to tab", () => {
    it("DPR 1: the bitmap is the CSS box, downscaled with smoothing", () => {
      const l = layout({ devicePixelRatio: 1 });
      expect([l.bitmapWidth, l.bitmapHeight]).toEqual([500, 250]);
      expect(l.cssSize).toBeNull();
      expect(l.geometry).toMatchObject({ drawX: 0, drawY: 0, scaleX: 0.5, scaleY: 0.5 });
      expect(l.smoothing).toBe(true);
    });

    it("DPR 2: the bitmap holds device pixels, so a 2x-sized remote is drawn 1:1", () => {
      const l = layout({ devicePixelRatio: 2 });
      expect([l.bitmapWidth, l.bitmapHeight]).toEqual([1000, 500]);
      expect(l.geometry).toMatchObject({ drawX: 0, drawY: 0, scaleX: 1, scaleY: 1 });
      expect(l.smoothing).toBe(false);
    });

    it("DPR 1.5: device-pixel bitmap, letterboxed in device pixels", () => {
      const l = layout({ devicePixelRatio: 1.5, containerWidth: 500, containerHeight: 500 });
      expect([l.bitmapWidth, l.bitmapHeight]).toEqual([750, 750]);
      // s = min(750/1000, 750/500) = 0.75 → 750×375, centered vertically.
      expect(l.geometry).toMatchObject({ drawX: 0, drawY: 187.5, scaleX: 0.75, scaleY: 0.75 });
      expect(l.smoothing).toBe(true);
    });

    it("an exact integer upscale stays crisp (no smoothing)", () => {
      const l = layout({ containerWidth: 2000, containerHeight: 1000 });
      expect(l.geometry.scaleX).toBe(2);
      expect(l.smoothing).toBe(false);
    });
  });

  describe("1:1 pixel", () => {
    it("DPR 1: one remote pixel per CSS pixel", () => {
      const l = layout({ scaleMode: "pixel", devicePixelRatio: 1 });
      expect([l.bitmapWidth, l.bitmapHeight]).toEqual([1000, 500]);
      expect(l.cssSize).toEqual({ width: 1000, height: 500 });
      expect(l.geometry).toMatchObject({ scaleX: 1, scaleY: 1, drawX: 0, drawY: 0 });
      expect(l.smoothing).toBe(false);
    });

    it("DPR 2: one remote pixel per device pixel (half the CSS size)", () => {
      const l = layout({ scaleMode: "pixel", devicePixelRatio: 2 });
      expect([l.bitmapWidth, l.bitmapHeight]).toEqual([1000, 500]);
      expect(l.cssSize).toEqual({ width: 500, height: 250 });
      expect(l.geometry).toMatchObject({ scaleX: 1, scaleY: 1 });
      expect(l.smoothing).toBe(false);
    });

    it("DPR 1.5: one remote pixel per device pixel", () => {
      const l = layout({ scaleMode: "pixel", devicePixelRatio: 1.5 });
      expect([l.bitmapWidth, l.bitmapHeight]).toEqual([1000, 500]);
      expect(l.cssSize?.width).toBeCloseTo(666.667, 2);
      expect(l.cssSize?.height).toBeCloseTo(333.333, 2);
    });
  });

  describe("match window", () => {
    it("DPR 2: a remote already at the device size is drawn 1:1", () => {
      const l = layout({ scaleMode: "match", devicePixelRatio: 2 });
      expect([l.bitmapWidth, l.bitmapHeight]).toEqual([1000, 500]);
      expect(l.geometry).toMatchObject({ scaleX: 1, scaleY: 1 });
      expect(l.smoothing).toBe(false);
    });

    it("DPR 1: stretches the remote to the CSS box until it resizes", () => {
      const l = layout({ scaleMode: "match", devicePixelRatio: 1 });
      expect([l.bitmapWidth, l.bitmapHeight]).toEqual([500, 250]);
      expect(l.geometry).toMatchObject({ scaleX: 0.5, scaleY: 0.5 });
    });
  });

  it("carries the shown region's origin for a monitor viewport", () => {
    const l = layout({ region: { x: 1000, y: 20, width: 1000, height: 500 } });
    expect(l.geometry).toMatchObject({ srcX: 1000, srcY: 20, fbW: 1000, fbH: 500 });
  });
});

describe("toFramebufferPoint", () => {
  it("DPR 1: CSS offset = framebuffer offset at 1:1", () => {
    const { geometry } = layout({ scaleMode: "pixel", devicePixelRatio: 1 });
    expect(toFramebufferPoint(geometry, 10, 20, 1, 1)).toEqual({ x: 10, y: 20 });
  });

  it("DPR 2: one CSS pixel covers two framebuffer pixels at 1:1", () => {
    const { geometry } = layout({ scaleMode: "pixel", devicePixelRatio: 2 });
    expect(toFramebufferPoint(geometry, 10, 20, 2, 2)).toEqual({ x: 20, y: 40 });
  });

  it("DPR 1.5: fit mode reverses the letterbox offset and scale in device pixels", () => {
    const { geometry } = layout({
      devicePixelRatio: 1.5,
      containerWidth: 500,
      containerHeight: 500,
    });
    // CSS (100, 200) → device (150, 300) → fb ((150-0)/0.75, (300-187.5)/0.75).
    expect(toFramebufferPoint(geometry, 100, 200, 1.5, 1.5)).toEqual({ x: 200, y: 150 });
  });

  it("drops a point in the letterbox bars or outside the framebuffer", () => {
    const { geometry } = layout({
      devicePixelRatio: 1.5,
      containerWidth: 500,
      containerHeight: 500,
    });
    expect(toFramebufferPoint(geometry, 100, 10, 1.5, 1.5)).toBeNull();
    expect(toFramebufferPoint(geometry, -1, 200, 1.5, 1.5)).toBeNull();
  });

  it("offsets back into full-framebuffer coordinates for a monitor viewport", () => {
    const { geometry } = layout({
      scaleMode: "pixel",
      devicePixelRatio: 2,
      region: { x: 1000, y: 0, width: 1000, height: 500 },
    });
    expect(toFramebufferPoint(geometry, 10, 20, 2, 2)).toEqual({ x: 1020, y: 40 });
  });
});

describe("matchWindowSize", () => {
  it("DPR 1: the CSS size at 100 %", () => {
    expect(matchWindowSize(1200, 800, 1)).toEqual({
      width: 1200,
      height: 800,
      scalePercent: 100,
    });
  });

  it("DPR 2: the device-pixel size at 200 %", () => {
    expect(matchWindowSize(1200, 800, 2)).toEqual({
      width: 2400,
      height: 1600,
      scalePercent: 200,
    });
  });

  it("DPR 1.5: the rounded device-pixel size at 150 %", () => {
    expect(matchWindowSize(1201, 801, 1.5)).toEqual({
      width: 1802,
      height: 1202,
      scalePercent: 150,
    });
  });
});

describe("displayScalePercent", () => {
  it("maps the ratio to a whole percent within the RDP range", () => {
    expect(displayScalePercent(1)).toBe(100);
    expect(displayScalePercent(1.25)).toBe(125);
    expect(displayScalePercent(2)).toBe(200);
    expect(displayScalePercent(0.5)).toBe(100);
    expect(displayScalePercent(8)).toBe(500);
  });
});
