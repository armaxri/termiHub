// @vitest-environment node
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { STATUS_ICON } from "./tabStatusIcons";

describe("tab status glyphs (#8214)", () => {
  it("draws a failed tab with the shared failure glyph", () => {
    expect(STATUS_ICON.failed).toBe(MEANING_ICONS.failure);
  });

  it("draws the warning triangle only for a service that runs but does not work (#8414)", () => {
    const warning = Object.entries(STATUS_ICON)
      .filter(([, g]) => g === MEANING_ICONS.warning)
      .map(([status]) => status);
    // A warning, never a failure: a failed tab keeps the octagon.
    expect(warning).toEqual(["degraded"]);
  });
});
