import { describe, it, expect, vi, afterEach } from "vitest";
import type { LeafPanel, PanelNode } from "@/types/terminal";
import {
  EVEN_OUT_PANELS_EVENT,
  PANEL_MIN_SIZE,
  evenLayout,
  evenNeighbours,
  requestEvenOutPanels,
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
