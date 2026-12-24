import { describe, it, expect } from "vitest";
import {
  bulkCloseCounts,
  clampToPinGroup,
  isPinned,
  keepsPinnedHint,
  pinnedCount,
  pinnedGroupCap,
  pinnedGroupCompact,
  pinnedSettleScrollLeft,
  pinnedTabStem,
  tabsOutOfView,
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
});

describe("over-full pinned group (#7092)", () => {
  // Ten 40px icons in a 150px group: tab starts every 40px, scroll end at 250.
  const starts = Array.from({ length: 10 }, (_, i) => i * 40);
  const at = (scrollLeft: number) => ({ scrollLeft, clientWidth: 150, scrollWidth: 400 });

  it("settles a free scroll on the nearest tab start", () => {
    expect(pinnedSettleScrollLeft(at(55), starts)).toBe(40);
    expect(pinnedSettleScrollLeft(at(65), starts)).toBe(80);
    expect(pinnedSettleScrollLeft(at(120), starts)).toBe(120);
  });

  it("leaves a group scrolled to its end there, its last tab whole", () => {
    expect(pinnedSettleScrollLeft(at(250), starts)).toBe(250);
    expect(pinnedSettleScrollLeft(at(249.5), starts)).toBe(249.5);
  });

  it("never settles past the scroll end", () => {
    expect(pinnedSettleScrollLeft(at(235), starts)).toBe(240);
    // Scroll end at 235: 230 is nearest the start at 240, out of reach.
    expect(pinnedSettleScrollLeft({ ...at(230), scrollWidth: 385 }, starts)).toBe(235);
  });

  it("does nothing while the group fits", () => {
    expect(
      pinnedSettleScrollLeft({ scrollLeft: 0, clientWidth: 400, scrollWidth: 400 }, starts)
    ).toBe(0);
  });

  it("counts the pinned tabs out of view first, then the unpinned ones", () => {
    const unpinned = ["u1", "u2"];
    expect(tabsOutOfView([], unpinned)).toBe(unpinned);
    expect(tabsOutOfView(["p0", "p1"], unpinned)).toEqual(["p0", "p1", "u1", "u2"]);
    expect(tabsOutOfView(["p0"], [])).toEqual(["p0"]);
  });
});

describe("pinnedTabStem (#8364)", () => {
  it("keeps the start of a name no other tab shares", () => {
    expect(pinnedTabStem("api", ["build", "logs"])).toBe("api");
    expect(pinnedTabStem("build", ["api"])).toBe("bui");
    expect(pinnedTabStem("DB", ["api"])).toBe("DB");
  });

  it("adds the start of the last part when another tab starts the same way", () => {
    expect(pinnedTabStem("db-primary", ["db-replica"])).toBe("db…pr");
    expect(pinnedTabStem("prod web", ["prod db"])).toBe("pro…we");
    expect(pinnedTabStem("prod web", ["prod wed"])).toBe("pro…web");
  });

  it("keeps a trailing number whole", () => {
    expect(pinnedTabStem("pinned-12", ["pinned-1", "pinned-2"])).toBe("pin…12");
    expect(pinnedTabStem("node3", ["node4"])).toBe("node…3");
  });

  it("tells one-word names apart by a longer start, then their end", () => {
    expect(pinnedTabStem("metrics", ["meteor"])).toBe("metri");
    expect(pinnedTabStem("monitoring", ["monitor"])).toBe("mon…ng");
  });

  it("keeps a twin's duplicate counter", () => {
    expect(pinnedTabStem("bash (2)", ["bash"])).toBe("bas 2");
    expect(pinnedTabStem("bash", ["bash (2)"])).toBe("bas");
  });

  it("is case-insensitive about shared starts", () => {
    expect(pinnedTabStem("Prod-a", ["prod-b"])).toBe("Pro…a");
  });
});
