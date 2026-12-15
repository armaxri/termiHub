import { describe, it, expect } from "vitest";
import { chipsInView } from "./chipOverflow";

describe("chipsInView (#6491)", () => {
  const base = { gap: 2, moreWidth: 60 };

  it("keeps every chip when they fit", () => {
    expect(chipsInView({ ...base, widths: [40, 100, 100], activeIndex: 0, room: 244 })).toEqual([
      true,
      true,
      true,
    ]);
  });

  it("moves the chips past the room into the menu, leaving room for its button", () => {
    // 40 + 2 + 100 = 142 fits in 300 - 60 - 2 = 238; a third chip (244) does not.
    expect(
      chipsInView({ ...base, widths: [40, 100, 100, 100], activeIndex: 0, room: 300 })
    ).toEqual([true, true, false, false]);
  });

  it("always keeps the active chip, giving up chips before it", () => {
    expect(
      chipsInView({ ...base, widths: [40, 100, 100, 100], activeIndex: 3, room: 300 })
    ).toEqual([true, false, false, true]);
  });

  it("keeps the strip's order without gaps after the first chip that does not fit", () => {
    expect(chipsInView({ ...base, widths: [40, 200, 20, 20], activeIndex: 0, room: 250 })).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });

  it("keeps the active chip even when it alone does not fit", () => {
    expect(chipsInView({ ...base, widths: [400, 100], activeIndex: 0, room: 100 })).toEqual([
      true,
      false,
    ]);
  });

  it("keeps every chip when nothing is measured (no layout)", () => {
    expect(chipsInView({ ...base, widths: [0, 0, 0], activeIndex: 1, room: 0 })).toEqual([
      true,
      true,
      true,
    ]);
  });
});
