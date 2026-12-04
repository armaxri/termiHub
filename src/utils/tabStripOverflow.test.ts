import { describe, expect, it } from "vitest";
import {
  NO_OVERFLOW,
  WHEEL_LINE_PX,
  scrollLeftToReveal,
  tabStripOverflow,
  wheelToHorizontal,
  type TabExtent,
} from "./tabStripOverflow";

/** `n` tabs of `w` px laid end to end. */
function strip(n: number, w = 120): TabExtent[] {
  return Array.from({ length: n }, (_, i) => ({ left: i * w, right: (i + 1) * w }));
}

describe("tabStripOverflow (#6393)", () => {
  it("reports nothing while the tabs fit", () => {
    const tabs = strip(3);
    expect(tabStripOverflow({ scrollLeft: 0, clientWidth: 400, scrollWidth: 360 }, tabs)).toEqual(
      NO_OVERFLOW
    );
  });

  it("marks only the end while scrolled to the start", () => {
    const o = tabStripOverflow({ scrollLeft: 0, clientWidth: 400, scrollWidth: 1200 }, strip(10));
    expect(o).toEqual({ overflowing: true, hiddenStart: false, hiddenEnd: true, hiddenCount: 7 });
  });

  it("marks both sides in the middle and counts partly visible tabs as hidden", () => {
    const o = tabStripOverflow({ scrollLeft: 300, clientWidth: 400, scrollWidth: 1200 }, strip(10));
    // Visible 300–700: tabs 3, 4 whole; 2 and 5 cut.
    expect(o).toEqual({ overflowing: true, hiddenStart: true, hiddenEnd: true, hiddenCount: 8 });
  });

  it("marks only the start while scrolled to the end", () => {
    const o = tabStripOverflow({ scrollLeft: 800, clientWidth: 400, scrollWidth: 1200 }, strip(10));
    expect(o.hiddenStart).toBe(true);
    expect(o.hiddenEnd).toBe(false);
  });
});

describe("scrollLeftToReveal (#6393)", () => {
  const view = { scrollLeft: 0, clientWidth: 400, scrollWidth: 1200 };

  it("leaves a fully visible tab where it is", () => {
    expect(scrollLeftToReveal(view, { left: 120, right: 240 }, 24)).toBe(0);
  });

  it("brings a tab off the end in, clear of the end fade", () => {
    expect(scrollLeftToReveal(view, { left: 600, right: 720 }, 24)).toBe(720 - 400 + 24);
  });

  it("brings a tab off the start in, clear of the start fade", () => {
    const at = { ...view, scrollLeft: 800 };
    expect(scrollLeftToReveal(at, { left: 360, right: 480 }, 24)).toBe(336);
  });

  it("clamps to the scroll range for the first and last tabs", () => {
    expect(scrollLeftToReveal({ ...view, scrollLeft: 500 }, { left: 0, right: 120 }, 24)).toBe(0);
    expect(scrollLeftToReveal(view, { left: 1080, right: 1200 }, 24)).toBe(800);
  });

  it("treats a tab under a fade as not yet visible", () => {
    // Right edge at 390: inside the viewport, but under the 24px end fade.
    expect(scrollLeftToReveal(view, { left: 270, right: 390 }, 24)).toBe(14);
  });
});

describe("wheelToHorizontal (#6393)", () => {
  it("maps a vertical wheel to sideways pixels", () => {
    expect(wheelToHorizontal(0, 100, 0, 400)).toBe(100);
    expect(wheelToHorizontal(0, -3, 1, 400)).toBe(-3 * WHEEL_LINE_PX);
    expect(wheelToHorizontal(0, 1, 2, 400)).toBe(400);
  });

  it("leaves horizontal gestures and empty deltas to the browser", () => {
    expect(wheelToHorizontal(50, 10, 0, 400)).toBeNull();
    expect(wheelToHorizontal(0, 0, 0, 400)).toBeNull();
  });
});
