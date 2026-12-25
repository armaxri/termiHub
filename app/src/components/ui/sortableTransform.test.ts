import { afterEach, describe, expect, it } from "vitest";
import { FLOATING_ZOOM_VAR } from "@/utils/interfaceZoom";
import { sortableTransform } from "./sortableTransform";

describe("sortableTransform (#8738)", () => {
  afterEach(() => {
    document.documentElement.style.removeProperty(FLOATING_ZOOM_VAR);
  });

  it("is no transform for no transform", () => {
    expect(sortableTransform(null)).toBeUndefined();
  });

  it("writes dnd-kit's transform as-is at 100 %", () => {
    expect(sortableTransform({ x: 120, y: 0, scaleX: 1, scaleY: 1 })).toBe(
      "translate3d(120px, 0px, 0) scaleX(1) scaleY(1)"
    );
  });

  it("shifts a neighbour by one slot in layout px at 125 % and 150 %", () => {
    // A tab 100 layout px wide measures 125 / 150 viewport px: the neighbour
    // must move by 100 layout px, which the zoom draws as one tab width.
    document.documentElement.style.setProperty(FLOATING_ZOOM_VAR, "1.25");
    expect(sortableTransform({ x: 125, y: -25, scaleX: 1, scaleY: 1 })).toBe(
      "translate3d(100px, -20px, 0) scaleX(1) scaleY(1)"
    );
    expect(sortableTransform({ x: 150, y: 0, scaleX: 1, scaleY: 1 }, 1.5)).toBe(
      "translate3d(100px, 0px, 0) scaleX(1) scaleY(1)"
    );
  });

  it("keeps the scales, which are ratios", () => {
    expect(sortableTransform({ x: 0, y: 30, scaleX: 0.5, scaleY: 2 }, 1.5)).toBe(
      "translate3d(0px, 20px, 0) scaleX(0.5) scaleY(2)"
    );
  });

  it("ignores a junk ratio", () => {
    expect(sortableTransform({ x: 80, y: 0, scaleX: 1, scaleY: 1 }, 0)).toBe(
      "translate3d(80px, 0px, 0) scaleX(1) scaleY(1)"
    );
  });
});
