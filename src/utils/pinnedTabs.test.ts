import { describe, it, expect } from "vitest";
import {
  bulkCloseCounts,
  clampToPinGroup,
  isPinned,
  keepsPinnedHint,
  pinnedCount,
  pinnedGroupCap,
  pinnedGroupCompact,
  pinnedScrollLeftToReveal,
  PINNED_STRIP_SHARE,
} from "./pinnedTabs";

const strip = (...pinned: boolean[]) => pinned.map((p) => (p ? { pinned: true } : {}));

describe("pinnedTabs (#7060)", () => {
  it("counts pinned tabs", () => {
    expect(isPinned({})).toBe(false);
    expect(isPinned({ pinned: true })).toBe(true);
    expect(pinnedCount(strip(true, true, false))).toBe(2);
  });

  it("keeps a pinned tab among the pinned ones and others after them", () => {
    const others = strip(true, true, false, false);
    expect(clampToPinGroup(others, true, 4)).toBe(2);
    expect(clampToPinGroup(others, true, 1)).toBe(1);
    expect(clampToPinGroup(others, false, 0)).toBe(2);
    expect(clampToPinGroup(others, false, 3)).toBe(3);
    expect(clampToPinGroup(others, false, 99)).toBe(4);
  });

  it("works out what each bulk close takes and keeps", () => {
    // [P0, P1, u2, u3, u4] from the first pinned tab.
    expect(bulkCloseCounts(0, 5, 2, true)).toEqual({
      others: { close: 3, keepsPinned: 1 },
      right: { close: 3, keepsPinned: 1 },
      all: { close: 3, keepsPinned: 2 },
    });
    // ...and from the middle unpinned tab.
    expect(bulkCloseCounts(3, 5, 2, false)).toEqual({
      others: { close: 2, keepsPinned: 2 },
      right: { close: 1, keepsPinned: 0 },
      all: { close: 3, keepsPinned: 2 },
    });
    // Nothing pinned: the counts #6161 always had.
    expect(bulkCloseCounts(1, 3, 0, false)).toEqual({
      others: { close: 2, keepsPinned: 0 },
      right: { close: 1, keepsPinned: 0 },
      all: { close: 3, keepsPinned: 0 },
    });
  });

  it("hints only when a pinned tab stays open", () => {
    expect(keepsPinnedHint(0)).toBeNull();
    expect(keepsPinnedHint(2)).toBe("keeps 2 pinned");
  });
});

describe("pinned group in an overflowing strip (#7073)", () => {
  it("leaves room for one unpinned tab, and at least half the strip", () => {
    expect(PINNED_STRIP_SHARE).toBe(0.5);
    expect(pinnedGroupCap(500, 120)).toBe(380);
    expect(pinnedGroupCap(1000, 120)).toBe(880);
    // A narrow strip still gives the pinned tabs half of it.
    expect(pinnedGroupCap(200, 120)).toBe(100);
  });

  it("keeps titles while the pinned tabs fit under the cap", () => {
    expect(pinnedGroupCompact(260, 500, 120)).toBe(false);
    expect(pinnedGroupCompact(380, 500, 120)).toBe(false);
    // Sub-pixel layout does not flip it.
    expect(pinnedGroupCompact(380.4, 500, 120)).toBe(false);
  });

  it("goes icon-only once the pinned tabs need more than the cap", () => {
    expect(pinnedGroupCompact(381, 500, 120)).toBe(true);
    expect(pinnedGroupCompact(900, 1000, 120)).toBe(true);
  });

  it("does nothing before the strip or the group has a size", () => {
    expect(pinnedGroupCompact(500, 0, 120)).toBe(false);
    expect(pinnedGroupCompact(0, 800, 120)).toBe(false);
  });

  it("scrolls the pinned group as little as possible to show a tab whole", () => {
    const view = { scrollLeft: 100, clientWidth: 200 };
    // Already in view: stays.
    expect(pinnedScrollLeftToReveal(view, { left: 120, right: 280 })).toBe(100);
    // Cut at the start: its start comes to the group's start.
    expect(pinnedScrollLeftToReveal(view, { left: 40, right: 140 })).toBe(40);
    // Cut at the end: its end comes to the group's end.
    expect(pinnedScrollLeftToReveal(view, { left: 260, right: 340 })).toBe(140);
    // Wider than the group: its start shows.
    expect(pinnedScrollLeftToReveal(view, { left: 300, right: 600 })).toBe(300);
  });
});
