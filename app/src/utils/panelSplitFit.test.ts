/**
 * The per-direction, pixel-based split check (#9034): a panel splits a way
 * only when both halves keep the split view's pixel floor along that axis.
 */
import { describe, it, expect, beforeEach } from "vitest";
import type { LeafPanel, PanelNode } from "@/types/terminal";
import {
  canSplitPanel,
  canSplitRenderedPanel,
  minSplittableExtent,
  sizeFitsSplit,
  splitRefusalReason,
  usePanelSizeStore,
} from "./panelSplitFit";

function leaf(id: string): LeafPanel {
  return { type: "leaf", id, tabs: [], activeTabId: null };
}

/** A narrow panel beside a wide one: 5 % of the window's area. */
const narrowBeside: PanelNode = {
  type: "split",
  id: "r",
  direction: "horizontal",
  children: [leaf("wide"), leaf("narrow")],
  sizes: [95, 5],
};

describe("sizeFitsSplit", () => {
  it("refuses Split right for a too-narrow panel but allows Split down when it is tall", () => {
    const tallNarrow = { width: 200, height: 900 };
    expect(sizeFitsSplit(tallNarrow, "horizontal")).toBe(false);
    expect(sizeFitsSplit(tallNarrow, "vertical")).toBe(true);
  });

  it("refuses Split down for a too-short panel but allows Split right when it is wide", () => {
    const wideShort = { width: 1200, height: 150 };
    expect(sizeFitsSplit(wideShort, "horizontal")).toBe(true);
    expect(sizeFitsSplit(wideShort, "vertical")).toBe(false);
  });

  it("splits exactly at the floor and not one pixel below it", () => {
    const right = minSplittableExtent("horizontal");
    expect(sizeFitsSplit({ width: right, height: 900 }, "horizontal")).toBe(true);
    expect(sizeFitsSplit({ width: right - 1, height: 900 }, "horizontal")).toBe(false);
    const down = minSplittableExtent("vertical");
    expect(sizeFitsSplit({ width: 900, height: down }, "vertical")).toBe(true);
    expect(sizeFitsSplit({ width: 900, height: down - 1 }, "vertical")).toBe(false);
  });
});

describe("canSplitPanel", () => {
  it("ignores the area share once the panel is measured", () => {
    // 5 % of the area would refuse every direction; 1000 px of height does not.
    expect(canSplitPanel(narrowBeside, "narrow", "vertical", { width: 200, height: 1000 })).toBe(
      true
    );
    expect(canSplitPanel(narrowBeside, "narrow", "horizontal", { width: 200, height: 1000 })).toBe(
      false
    );
  });

  it("treats a large window and a small one differently", () => {
    const solo = leaf("solo");
    expect(canSplitPanel(solo, "solo", "horizontal", { width: 1600, height: 1000 })).toBe(true);
    expect(canSplitPanel(solo, "solo", "horizontal", { width: 300, height: 1000 })).toBe(false);
  });

  it("falls back to the area share for a panel that is not rendered", () => {
    expect(canSplitPanel(narrowBeside, "narrow", "vertical", undefined)).toBe(false);
    expect(canSplitPanel(narrowBeside, "wide", "vertical", undefined)).toBe(true);
  });

  it("refuses a panel that is not in the layout", () => {
    expect(canSplitPanel(narrowBeside, "gone", "vertical", { width: 900, height: 900 })).toBe(
      false
    );
  });
});

describe("canSplitRenderedPanel", () => {
  beforeEach(() => usePanelSizeStore.setState({ sizes: {} }));

  it("reads the size the split view reported", () => {
    usePanelSizeStore.getState().setSize("narrow", { width: 200, height: 1000 });
    expect(canSplitRenderedPanel(narrowBeside, "narrow", "horizontal")).toBe(false);
    expect(canSplitRenderedPanel(narrowBeside, "narrow", "vertical")).toBe(true);
    usePanelSizeStore.getState().clearSize("narrow");
    expect(canSplitRenderedPanel(narrowBeside, "narrow", "vertical")).toBe(false);
  });
});

describe("splitRefusalReason", () => {
  it("names the panel and the direction", () => {
    expect(splitRefusalReason("horizontal")).toBe("This panel is too narrow to split right");
    expect(splitRefusalReason("vertical")).toBe("This panel is too short to split down");
  });
});
