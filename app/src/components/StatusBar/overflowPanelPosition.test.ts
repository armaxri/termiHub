/**
 * #6415: the "+N" popover keeps an 8px margin from the bar's edges and points
 * a caret at the middle of "+N", wherever the popover itself had to move.
 */
import { describe, expect, it } from "vitest";
import { OVERFLOW_PANEL_MARGIN, overflowPanelPosition } from "./overflowPanelPosition";

describe("overflowPanelPosition (#6415)", () => {
  it("starts at +N when there is room, the caret over its middle", () => {
    const at = overflowPanelPosition({
      buttonLeft: 300,
      buttonWidth: 30,
      panelWidth: 200,
      barWidth: 1280,
    });
    expect(at.left).toBe(300);
    expect(at.caret).toBe(15);
  });

  it("keeps 8px from the right edge, the caret still on +N", () => {
    const at = overflowPanelPosition({
      buttonLeft: 1100,
      buttonWidth: 30,
      panelWidth: 200,
      barWidth: 1280,
    });
    expect(OVERFLOW_PANEL_MARGIN).toBe(8);
    expect(at.left).toBe(1280 - 200 - 8);
    expect(at.left + at.caret).toBe(1115);
  });

  it("keeps 8px from the left edge", () => {
    const at = overflowPanelPosition({
      buttonLeft: 4,
      buttonWidth: 40,
      panelWidth: 200,
      barWidth: 400,
    });
    expect(at.left).toBe(8);
    expect(at.left + at.caret).toBe(24);
  });

  it("keeps the caret on the popover's body, clear of its rounded corners", () => {
    const at = overflowPanelPosition({
      buttonLeft: 1260,
      buttonWidth: 30,
      panelWidth: 200,
      barWidth: 1280,
    });
    expect(at.caret).toBeLessThanOrEqual(200 - 12);
    expect(at.caret).toBeGreaterThanOrEqual(12);
  });
});
