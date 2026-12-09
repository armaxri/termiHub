import { describe, it, expect } from "vitest";
import {
  bulkCloseCounts,
  clampToPinGroup,
  isPinned,
  keepsPinnedHint,
  pinnedCount,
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
