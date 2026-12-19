// @vitest-environment node
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { STATUS_ICON } from "./tabStatusIcons";

describe("tab status glyphs (#8214)", () => {
  it("draws a failed tab with the shared failure glyph", () => {
    expect(STATUS_ICON.failed).toBe(MEANING_ICONS.failure);
  });

  it("never draws the warning triangle for a tab status", () => {
    const warning = Object.entries(STATUS_ICON).filter(([, g]) => g === MEANING_ICONS.warning);
    expect(warning).toEqual([]);
  });
});
