import { describe, expect, it } from "vitest";
import {
  NO_OVERFLOW,
  WHEEL_LINE_PX,
  endSpacer,
  scrollLeftToReveal,
  snapScrollLeft,
  stepScrollLeft,
  tabFillWidth,
  tabStripOverflow,
  wholeTabClip,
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
    expect(o).toEqual({
      overflowing: true,
      hiddenStart: false,
      hiddenEnd: true,
      hiddenCount: 7,
      hiddenIds: [],
    });
  });

  it("marks both sides in the middle and counts partly visible tabs as hidden", () => {
    const o = tabStripOverflow({ scrollLeft: 300, clientWidth: 400, scrollWidth: 1200 }, strip(10));
    // Visible 300–700: tabs 3, 4 whole; 2 and 5 cut.
    expect(o).toEqual({
      overflowing: true,
      hiddenStart: true,
      hiddenEnd: true,
      hiddenCount: 8,
      hiddenIds: [],
    });
  });

  it("names the tabs not wholly in view, in strip order (#6410)", () => {
    const tabs = strip(6).map((t, i) => ({ ...t, id: `t${i}` }));
    const o = tabStripOverflow({ scrollLeft: 300, clientWidth: 400, scrollWidth: 720 }, tabs);
    // Visible 300–700: tabs 3, 4 whole; 2 and 5 cut.
    expect(o.hiddenIds).toEqual(["t0", "t1", "t2", "t5"]);
  });

  it("marks only the start while scrolled to the end", () => {
    const o = tabStripOverflow({ scrollLeft: 800, clientWidth: 400, scrollWidth: 1200 }, strip(10));
    expect(o.hiddenStart).toBe(true);
    expect(o.hiddenEnd).toBe(false);
  });
});

describe("scrollLeftToReveal (#6393, #6403 review)", () => {
  const view = { scrollLeft: 0, clientWidth: 400, scrollWidth: 1200 };
  const tabs = strip(10);

  it("leaves a fully visible tab where it is", () => {
    expect(scrollLeftToReveal(view, tabs[1], tabs)).toBe(0);
  });

  it("brings a tab off the end in as the last whole tab, at a tab boundary", () => {
    // Tab 5 spans 600–720: the strip starts at tab 3 (360), so 360–720 holds 3, 4, 5.
    expect(scrollLeftToReveal(view, tabs[5], tabs)).toBe(360);
  });

  it("aligns a tab off the start to the start", () => {
    expect(scrollLeftToReveal({ ...view, scrollLeft: 800 }, tabs[3], tabs)).toBe(360);
  });

  it("treats a cut tab as not visible", () => {
    // Tab 3 spans 360–480: cut at 400.
    expect(scrollLeftToReveal(view, tabs[3], tabs)).toBe(120);
  });
});

describe("whole tabs only (#6403 review)", () => {
  it("clips a tab cut by either edge of the view", () => {
    const view = { scrollLeft: 300, clientWidth: 400, scrollWidth: 1200 };
    // Visible 300–700: tab 2 (240–360) cut at the start, tab 5 (600–720) at the end.
    expect(wholeTabClip(view, strip(10))).toEqual({ left: 60, right: 100 });
  });

  it("clips nothing when the view starts and ends at tab boundaries", () => {
    const view = { scrollLeft: 360, clientWidth: 360, scrollWidth: 1200 };
    expect(wholeTabClip(view, strip(10))).toEqual({ left: 0, right: 0 });
  });

  it("adds room after the last tab so the strip can rest at any tab start", () => {
    // 1200px of tabs in 400px: resting at tab 7 (840) needs 840 + 400 = 1240.
    expect(endSpacer(400, strip(10))).toBe(40);
    expect(endSpacer(400, strip(3))).toBe(0);
    expect(endSpacer(360, strip(10))).toBe(0);
  });

  it("comes to rest at the nearest tab start and steps a tab at a time", () => {
    const view = { scrollLeft: 170, clientWidth: 400, scrollWidth: 1200 };
    expect(snapScrollLeft(view, strip(10))).toBe(120);
    expect(stepScrollLeft(view, strip(10), 1)).toBe(240);
    expect(stepScrollLeft(view, strip(10), -1)).toBe(120);
    expect(stepScrollLeft({ ...view, scrollLeft: 0 }, strip(10), -1)).toBe(0);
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

describe("tabFillWidth (#6410)", () => {
  it("shares a full strip evenly among as many tabs as fit at the widest minimum", () => {
    // 422px at 120px tabs: three fit, 62px left over — each takes 140px.
    expect(tabFillWidth(422, [120, 120, 120, 120, 120])).toBe(140);
    // A wider minimum sets how many fit.
    expect(tabFillWidth(422, [120, 150, 120, 120])).toBe(211);
  });

  it("leaves tabs alone when they all fit, or nothing is known", () => {
    expect(tabFillWidth(422, [120, 120, 120])).toBe(0);
    expect(tabFillWidth(422, [])).toBe(0);
    expect(tabFillWidth(0, [120, 120])).toBe(0);
  });

  it("never asks a tab for less than its own minimum", () => {
    const floors = [133, 120, 140, 128, 131, 139];
    expect(tabFillWidth(422, floors)).toBeGreaterThanOrEqual(Math.max(...floors));
    // A tab wider than the strip: one per view.
    expect(tabFillWidth(100, [150, 150])).toBe(100);
  });

  it("leaves room for a duplicate counter's slot on top of the fill (#6736)", () => {
    // 422px at 120px tabs, one with a 20px "(2)" slot: three still fit, and
    // the fill leaves the slot its room, so the three never overrun the strip.
    const fill = tabFillWidth(422, [120, 120, 120, 120, 120], 0, [0, 20, 0, 0, 0]);
    expect(fill).toBe(134);
    expect(3 * fill + 20).toBeLessThanOrEqual(422);
    // Slots that would push a tab out: one tab fewer fits.
    expect(tabFillWidth(380, [120, 120, 120, 120], 0, [20, 20, 0, 0])).toBe(170);
    // Without slots the fill is the one before.
    expect(tabFillWidth(422, [120, 120, 120, 120, 120], 0, [0, 0, 0, 0, 0])).toBe(140);
  });

  describe("keeps the fill it has while that still fits (#6507)", () => {
    // Seven 120px tabs fit an 886–889px strip.
    const floors = Array.from({ length: 27 }, () => 120);

    it("does not flip back when the strip gives back a few pixels", () => {
      // Nightly 47528878439: `21 more` is 3px narrower than `20 more`, so the
      // strip went 886 → 889 → 886 … and the fill 126 → 127 → 126 forever.
      expect(tabFillWidth(886, floors)).toBe(126);
      expect(tabFillWidth(889, floors, 126)).toBe(126);
      expect(tabFillWidth(886, floors, 126)).toBe(126);
    });

    it("settles in one pass from either state of the old flip", () => {
      // Whatever fill a pass leaves, the strip's two widths then keep it.
      for (const [width, previous] of [
        [886, 127],
        [889, 126],
        [889, 0],
      ]) {
        const once = tabFillWidth(width, floors, previous);
        const narrow = tabFillWidth(886, floors, once);
        expect(tabFillWidth(889, floors, narrow)).toBe(narrow);
        expect(tabFillWidth(886, floors, narrow)).toBe(narrow);
      }
    });

    it("re-fills once the strip has grown by more than a digit of the label", () => {
      expect(tabFillWidth(889 + 7 * 3, floors, 126)).toBe(130);
    });

    it("shrinks at once when the fill no longer fits", () => {
      expect(tabFillWidth(880, floors, 127)).toBe(125);
    });

    it("drops a fill below the widest minimum", () => {
      expect(tabFillWidth(889, [...floors, 130], 126)).toBe(148);
    });
  });
});
