import { afterEach, describe, it, expect } from "vitest";
import {
  FLOATING_ZOOM_VAR,
  floatingZoomCompensation,
  layoutRectOf,
  rectToLayoutScale,
  toLayoutPx,
  toViewportPx,
  normalizeInterfaceZoom,
  percentToZoom,
  zoomToPercent,
  zoomToSetting,
} from "./interfaceZoom";

describe("interfaceZoom (#6550)", () => {
  it("clamps into 50–300 % and falls back to 100 % for junk", () => {
    expect(normalizeInterfaceZoom(undefined)).toBe(1);
    expect(normalizeInterfaceZoom(Number.NaN)).toBe(1);
    expect(normalizeInterfaceZoom(-2)).toBe(1);
    expect(normalizeInterfaceZoom(0.1)).toBe(0.5);
    expect(normalizeInterfaceZoom(9)).toBe(3);
    expect(normalizeInterfaceZoom(1.2345)).toBe(1.23);
  });

  it("converts between factors and percentages", () => {
    expect(zoomToPercent(1.1)).toBe(110);
    expect(percentToZoom(125)).toBe(1.25);
    expect(percentToZoom(1000)).toBe(3);
  });

  it("stores nothing at the default so unset means 100 %", () => {
    expect(zoomToSetting(1)).toBeUndefined();
    expect(zoomToSetting(1.5)).toBe(1.5);
  });
});

describe("floatingZoomCompensation (#8722)", () => {
  it("is the zoom where rects come back in viewport px", () => {
    // A 100 px probe under 125 % zoom measures 125 viewport px.
    expect(floatingZoomCompensation(125, 100)).toBe(1.25);
    expect(floatingZoomCompensation(150, 100)).toBe(1.5);
    expect(floatingZoomCompensation(110.00000381, 100)).toBe(1.1);
    expect(floatingZoomCompensation(91, 100)).toBe(0.91);
  });

  it("is 1 where rects stay in layout px, so nothing is undone twice", () => {
    expect(floatingZoomCompensation(100, 100)).toBe(1);
    expect(floatingZoomCompensation(100.05, 100)).toBe(1);
  });

  it("falls back to 1 without a layout (jsdom) or for junk", () => {
    expect(floatingZoomCompensation(0, 100)).toBe(1);
    expect(floatingZoomCompensation(125, 0)).toBe(1);
    expect(floatingZoomCompensation(Number.NaN, 100)).toBe(1);
    expect(floatingZoomCompensation(Number.POSITIVE_INFINITY, 100)).toBe(1);
  });

  it("puts a surface back at the place floating-ui computed", () => {
    // The status-bar menu of #8722 at 125 %: floating-ui places its wrapper at
    // y = 466 viewport px; the zoom scaled that to 582.5, past its trigger.
    const zoom = 1.25;
    const placed = 466;
    const compensation = floatingZoomCompensation(100 * zoom, 100);
    expect(placed * zoom).toBe(582.5);
    expect(placed * zoom * (1 / compensation)).toBeCloseTo(placed, 6);
  });
});

describe("rectToLayoutScale / toLayoutPx (#8728)", () => {
  afterEach(() => {
    document.documentElement.style.removeProperty(FLOATING_ZOOM_VAR);
  });

  it("reads the ratio the zoom hook published, 1 when there is none", () => {
    expect(rectToLayoutScale()).toBe(1);
    document.documentElement.style.setProperty(FLOATING_ZOOM_VAR, "1.25");
    expect(rectToLayoutScale()).toBe(1.25);
  });

  it("treats a junk or non-positive value as 1", () => {
    for (const junk of ["", "abc", "0", "-2"]) {
      document.documentElement.style.setProperty(FLOATING_ZOOM_VAR, junk);
      expect(rectToLayoutScale()).toBe(1);
    }
  });

  it("converts a length with the published ratio by default", () => {
    expect(toLayoutPx(150)).toBe(150);
    document.documentElement.style.setProperty(FLOATING_ZOOM_VAR, "1.5");
    expect(toLayoutPx(150)).toBe(100);
    expect(toViewportPx(100)).toBe(150);
  });

  it("converts a point and a box with an explicit ratio", () => {
    expect(toLayoutPx({ x: 250, y: 125 }, 1.25)).toEqual({ x: 200, y: 100 });
    expect(
      toLayoutPx({ left: 150, top: 75, right: 300, bottom: 150, width: 150, height: 75 }, 1.5)
    ).toEqual({ left: 100, top: 50, right: 200, bottom: 100, width: 100, height: 50 });
    // A box without a size stays without one.
    expect(toLayoutPx({ left: 150, top: 75, right: 300, bottom: 150 }, 1.5)).toEqual({
      left: 100,
      top: 50,
      right: 200,
      bottom: 100,
    });
  });

  it("converts a DOMRect to a plain box", () => {
    const rect = new DOMRect(150, 75, 150, 75);
    expect(toLayoutPx(rect, 1.5)).toEqual({
      left: 100,
      top: 50,
      right: 200,
      bottom: 100,
      width: 100,
      height: 50,
    });
  });

  it("leaves values alone for a junk ratio", () => {
    expect(toLayoutPx(120, 0)).toBe(120);
    expect(toLayoutPx(120, Number.NaN)).toBe(120);
    expect(toViewportPx(120, -1)).toBe(120);
  });

  it("puts a fixed surface back under the pointer at 125 %", () => {
    // A pointer 500 viewport px from the left: written as `left`, the zoom
    // scales the value again, so the surface needs 400 layout px.
    const zoom = 1.25;
    const left = toLayoutPx(500, zoom);
    expect(left * zoom).toBe(500);
  });
});

describe("layoutRectOf (#8738)", () => {
  afterEach(() => {
    document.documentElement.style.removeProperty(FLOATING_ZOOM_VAR);
  });

  const source = (x: number, y: number, w: number, h: number) => ({
    getBoundingClientRect: () => new DOMRect(x, y, w, h),
  });

  it("reads a rect in layout px with the published ratio", () => {
    const el = source(125, 25, 250, 50);
    expect(layoutRectOf(el).width).toBe(250);
    document.documentElement.style.setProperty(FLOATING_ZOOM_VAR, "1.25");
    expect(layoutRectOf(el)).toEqual({
      left: 100,
      top: 20,
      right: 300,
      bottom: 60,
      width: 200,
      height: 40,
    });
  });

  it("converts each field of a partial rect on its own", () => {
    const stub = { getBoundingClientRect: () => ({ width: 90 }) as DOMRect };
    expect(layoutRectOf(stub, 1.5).width).toBe(60);
  });

  it("takes an explicit ratio for many reads in one pass", () => {
    expect(layoutRectOf(source(0, 0, 300, 30), 1.5).width).toBe(200);
  });

  it("makes a rect comparable with a layout width at 150 %", () => {
    // An item 120 layout px wide in a bar 120 layout px wide fits: its rect
    // reads 180 viewport px, which compared raw would not.
    const item = source(0, 0, 180, 20);
    expect(layoutRectOf(item, 1.5).width <= 120).toBe(true);
  });
});
