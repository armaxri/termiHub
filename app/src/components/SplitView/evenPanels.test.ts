import { describe, it, expect, vi, afterEach } from "vitest";
import type { LeafPanel, PanelNode } from "@/types/terminal";
import {
  EVEN_OUT_PANELS_EVENT,
  PANEL_MIN_SIZE,
  evenLayout,
  evenNeighbours,
  RESIZE_PANEL_EVENT,
  panelResizeTarget,
  requestEvenOutPanels,
  requestResizePanel,
  resizeLayout,
  resizeStepPercent,
  splitIds,
} from "./evenPanels";

function leaf(id: string): LeafPanel {
  return { type: "leaf", id, tabs: [], activeTabId: null };
}

describe("evenNeighbours (#7062)", () => {
  it("splits the two panels' combined share in half and keeps the others", () => {
    expect(evenNeighbours({ a: 20, b: 60, c: 20 }, "a", "b")).toEqual({ a: 40, b: 40, c: 20 });
  });

  it("is null when the two are already even", () => {
    expect(evenNeighbours({ a: 50, b: 50.2 }, "a", "b")).toBeNull();
  });

  it("is null when a panel is missing", () => {
    expect(evenNeighbours({ a: 50 }, "a", "b")).toBeNull();
  });
});

describe("evenLayout (#7062)", () => {
  it("gives every panel the same share", () => {
    const even = evenLayout({ a: 10, b: 30, c: 60 })!;
    expect(Object.keys(even)).toEqual(["a", "b", "c"]);
    for (const v of Object.values(even)) expect(v).toBeCloseTo(100 / 3);
  });

  it("is null when already even or empty", () => {
    expect(evenLayout({ a: 50, b: 50 })).toBeNull();
    expect(evenLayout({})).toBeNull();
  });
});

describe("splitIds (#7062)", () => {
  it("lists every split, outermost first, and none for a single leaf", () => {
    const tree: PanelNode = {
      type: "split",
      id: "outer",
      direction: "horizontal",
      children: [
        leaf("a"),
        { type: "split", id: "inner", direction: "vertical", children: [leaf("b"), leaf("c")] },
      ],
    };
    expect(splitIds(tree)).toEqual(["outer", "inner"]);
    expect(splitIds(leaf("a"))).toEqual([]);
  });
});

describe("requestEvenOutPanels (#7062)", () => {
  const listener = vi.fn();
  afterEach(() => {
    window.removeEventListener(EVEN_OUT_PANELS_EVENT, listener);
    listener.mockReset();
  });

  it("dispatches the split ids, and nothing for none", () => {
    window.addEventListener(EVEN_OUT_PANELS_EVENT, listener);
    requestEvenOutPanels([]);
    expect(listener).not.toHaveBeenCalled();
    requestEvenOutPanels(["s"]);
    expect((listener.mock.calls[0][0] as CustomEvent).detail).toEqual({ splitIds: ["s"] });
  });
});

describe("PANEL_MIN_SIZE (#7062)", () => {
  it("is a pixel floor: a tab strip plus terminal room each way", () => {
    expect(PANEL_MIN_SIZE).toEqual({ horizontal: "160px", vertical: "96px" });
  });
});

describe("panelResizeTarget (#8865)", () => {
  // Side by side: a | (b over c).
  const tree: PanelNode = {
    type: "split",
    id: "row",
    direction: "horizontal",
    children: [
      leaf("a"),
      { type: "split", id: "col", direction: "vertical", children: [leaf("b"), leaf("c")] },
    ],
  };

  it("picks the innermost split along the axis, with the child holding the panel", () => {
    expect(panelResizeTarget(tree, "b", "height")).toEqual({ splitId: "col", childId: "b" });
    // Width skips the stacked split and resizes the column b sits in.
    expect(panelResizeTarget(tree, "b", "width")).toEqual({ splitId: "row", childId: "col" });
    expect(panelResizeTarget(tree, "a", "width")).toEqual({ splitId: "row", childId: "a" });
  });

  it("is null without a split along the axis, a lone panel or an unknown panel", () => {
    expect(panelResizeTarget(tree, "a", "height")).toBeNull();
    expect(panelResizeTarget(leaf("solo"), "solo", "width")).toBeNull();
    expect(panelResizeTarget(tree, "missing", "width")).toBeNull();
    expect(panelResizeTarget(tree, null, "width")).toBeNull();
  });
});

describe("resizeLayout (#8865)", () => {
  const order = ["a", "b", "c"];

  it("grows a panel from the next one and leaves the others alone", () => {
    expect(resizeLayout({ a: 20, b: 60, c: 20 }, order, "a", 5, 10)).toEqual({
      a: 25,
      b: 55,
      c: 20,
    });
  });

  it("grows the last panel from the one before it", () => {
    expect(resizeLayout({ a: 20, b: 60, c: 20 }, order, "c", 5, 10)).toEqual({
      a: 20,
      b: 55,
      c: 25,
    });
  });

  it("takes from further panels once the next one is at its floor", () => {
    expect(resizeLayout({ a: 30, b: 12, c: 58 }, order, "c", 5, 10)).toEqual({
      a: 27,
      b: 10,
      c: 63,
    });
  });

  it("shrinks a panel into the next one, and the last into the one before", () => {
    expect(resizeLayout({ a: 20, b: 60, c: 20 }, order, "b", -5, 10)).toEqual({
      a: 20,
      b: 55,
      c: 25,
    });
    expect(resizeLayout({ a: 20, b: 60, c: 20 }, order, "c", -5, 10)).toEqual({
      a: 20,
      b: 65,
      c: 15,
    });
  });

  it("clamps at the floor and is null once nothing can move", () => {
    expect(resizeLayout({ a: 12, b: 88 }, ["a", "b"], "a", -5, 10)).toEqual({ a: 10, b: 90 });
    expect(resizeLayout({ a: 10, b: 90 }, ["a", "b"], "a", -5, 10)).toBeNull();
    expect(resizeLayout({ a: 90, b: 10 }, ["a", "b"], "a", 5, 10)).toBeNull();
  });

  it("is null for an unknown child or a missing size", () => {
    expect(resizeLayout({ a: 50, b: 50 }, ["a", "b"], "z", 5, 10)).toBeNull();
    expect(resizeLayout({ a: 50 }, ["a", "b"], "a", 5, 10)).toBeNull();
  });
});

describe("resizeStepPercent (#8865)", () => {
  it("converts the pixel step and floor to the group's percent", () => {
    const { step, min } = resizeStepPercent(1200, "horizontal");
    expect(step).toBeCloseTo(2, 5);
    expect(min).toBeCloseTo((160 / 1200) * 100, 5);
    expect(resizeStepPercent(960, "vertical").min).toBeCloseTo(10, 5);
  });

  it("falls back to a 5 % step without a size", () => {
    expect(resizeStepPercent(0, "horizontal")).toEqual({ step: 5, min: 0 });
  });
});

describe("requestResizePanel (#8865)", () => {
  it("dispatches the split, child and direction", () => {
    const seen: Event[] = [];
    const listener = (e: Event) => seen.push(e);
    window.addEventListener(RESIZE_PANEL_EVENT, listener);
    requestResizePanel({ splitId: "s", childId: "c" }, true);
    window.removeEventListener(RESIZE_PANEL_EVENT, listener);
    expect(seen).toHaveLength(1);
    expect((seen[0] as CustomEvent).detail).toEqual({ splitId: "s", childId: "c", grow: true });
  });
});
