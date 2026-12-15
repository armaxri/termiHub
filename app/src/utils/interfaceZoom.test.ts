import { describe, it, expect } from "vitest";
import {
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
