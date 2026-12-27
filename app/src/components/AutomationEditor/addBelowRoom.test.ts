import { describe, expect, it } from "vitest";
import { addBelowScroll } from "./addBelowRoom";

describe("addBelowScroll", () => {
  const base = { rowTop: 234, gapBottom: 275, bodyTop: 74, bodyBottom: 465 };

  it("does not scroll when the menu fits under the gap", () => {
    expect(addBelowScroll({ ...base, menuHeight: 150 })).toBe(0);
  });

  it("scrolls by what the menu lacks under the gap", () => {
    // Room: 465 - 8 - (275 + 4) = 178.
    expect(addBelowScroll({ ...base, menuHeight: 220 })).toBe(42);
  });

  it("never scrolls the asking row out of view", () => {
    // The row can move up 234 - 74 - 8 = 152 px at most.
    expect(addBelowScroll({ ...base, menuHeight: 600 })).toBe(152);
  });

  it("does not scroll a row that is already at the top", () => {
    expect(addBelowScroll({ ...base, rowTop: 70, menuHeight: 600 })).toBe(0);
  });
});
