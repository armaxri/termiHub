/**
 * Panel places for "Move to panel ▸" and the merge target of a closing split (#6750).
 */
import { describe, it, expect } from "vitest";
import type { LeafPanel, PanelNode, TerminalTab } from "@/types/terminal";
import { mergeTargetLeaf, panelMoveTargets, panelPlace, placeName } from "./panelTargets";

function tab(id: string): TerminalTab {
  return {
    id,
    sessionId: null,
    title: `t-${id}`,
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "",
    isActive: false,
  };
}

function leaf(id: string, tabIds: string[] = [], active?: string): LeafPanel {
  return {
    type: "leaf",
    id,
    tabs: tabIds.map(tab),
    activeTabId: active ?? tabIds[0] ?? null,
  };
}

function split(
  id: string,
  direction: "horizontal" | "vertical",
  children: PanelNode[],
  sizes?: number[]
): PanelNode {
  return { type: "split", id, direction, children, ...(sizes ? { sizes } : {}) };
}

describe("placeName", () => {
  it("names a box by where its centre sits", () => {
    expect(placeName({ x: 0, y: 0, w: 0.5, h: 1 })).toBe("Left");
    expect(placeName({ x: 0.5, y: 0, w: 0.5, h: 1 })).toBe("Right");
    expect(placeName({ x: 0, y: 0.5, w: 1, h: 0.5 })).toBe("Bottom");
    expect(placeName({ x: 0, y: 0, w: 0.5, h: 0.5 })).toBe("Top left");
    expect(placeName({ x: 0.33, y: 0, w: 0.34, h: 1 })).toBe("Middle");
    expect(placeName({ x: 0, y: 0, w: 1, h: 1 })).toBe("Middle");
  });
});

describe("panelMoveTargets", () => {
  it("is empty with one panel", () => {
    expect(panelMoveTargets(leaf("a", ["1"]), "a")).toEqual([]);
    expect(panelMoveTargets(split("s", "horizontal", [leaf("a"), leaf("b")]), "x")).toEqual([]);
  });

  it("lists the other panels by place with their active tab", () => {
    const root = split("s", "horizontal", [
      leaf("a", ["1"]),
      split("r", "vertical", [leaf("b", ["2", "3"], "3"), leaf("c")]),
    ]);
    expect(panelMoveTargets(root, "a")).toEqual([
      { panelId: "b", place: "Top right", activeTitle: "t-3", direction: "right" },
      { panelId: "c", place: "Bottom right", activeTitle: null },
    ]);
    expect(panelPlace(root, "a")).toBe("Left");
  });

  it("names the direction key that reaches each neighbour (#7173)", () => {
    const root = split("v", "vertical", [
      split("t", "horizontal", [leaf("a"), leaf("b"), leaf("c")]),
      leaf("d"),
    ]);
    const directions = (from: string) =>
      Object.fromEntries(panelMoveTargets(root, from).map((t) => [t.panelId, t.direction]));
    // b's neighbours: a left, c right, d below.
    expect(directions("b")).toEqual({ a: "left", c: "right", d: "down" });
    // From a, c is two steps right: no single key reaches it.
    expect(directions("a")).toEqual({ b: "right", c: undefined, d: "down" });
  });

  it("follows the split sizes", () => {
    const root = split("s", "horizontal", [leaf("a"), leaf("b")], [80, 20]);
    expect(panelPlace(root, "a")).toBe("Left");
    expect(panelPlace(root, "b")).toBe("Right");
  });

  it("falls back to the pane number when two panels share a place", () => {
    const root = split("s", "horizontal", [
      split("l", "vertical", [leaf("a"), leaf("b"), leaf("c")]),
      leaf("d"),
    ]);
    // b touches neither the top nor the bottom, so it is just "Left".
    expect(panelMoveTargets(root, "d").map((t) => t.place)).toEqual([
      "Top left",
      "Left",
      "Bottom left",
    ]);
    const columns = split("s", "horizontal", [leaf("a"), leaf("b")]);
    const stacked = split("v", "vertical", [
      columns,
      split("t", "horizontal", [leaf("c"), leaf("d")]),
    ]);
    expect(panelPlace(stacked, "a")).toBe("Top left");
    const twins = split("s", "vertical", [leaf("a"), leaf("b"), leaf("c"), leaf("d")]);
    expect(panelMoveTargets(twins, "a").map((t) => t.place)).toEqual([
      "Pane 2",
      "Pane 3",
      "Bottom",
    ]);
  });
});

describe("mergeTargetLeaf", () => {
  it("merges into the panel before it, else the one after", () => {
    const root = split("s", "horizontal", [leaf("a"), leaf("b"), leaf("c")]);
    expect(mergeTargetLeaf(root, "b")?.id).toBe("a");
    expect(mergeTargetLeaf(root, "a")?.id).toBe("b");
  });

  it("enters a neighbouring split at its nearest edge, or its last-focused panel", () => {
    const right = split("r", "vertical", [leaf("b"), leaf("c")]);
    const root = split("s", "horizontal", [leaf("a"), right]);
    expect(mergeTargetLeaf(root, "a")?.id).toBe("b");
    const remembered = { ...right, lastActiveLeafId: "c" } as PanelNode;
    expect(mergeTargetLeaf(split("s", "horizontal", [leaf("a"), remembered]), "a")?.id).toBe("c");
  });

  it("finds a nested panel's sibling", () => {
    const root = split("s", "horizontal", [
      leaf("a"),
      split("r", "vertical", [leaf("b"), leaf("c")]),
    ]);
    expect(mergeTargetLeaf(root, "c")?.id).toBe("b");
  });

  it("is null for the only panel", () => {
    expect(mergeTargetLeaf(leaf("a"), "a")).toBeNull();
  });
});
