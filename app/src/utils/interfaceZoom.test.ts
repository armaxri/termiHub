import { describe, it, expect } from "vitest";
import {
  floatingZoomCompensation,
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
