import { describe, it, expect } from "vitest";
import type { LeafPanel, SplitContainer, TerminalTab, PanelNode, TabGroup } from "@/types/terminal";
import {
  createLeafPanel,
  findLeaf,
  findLeafByTab,
  getAllLeaves,
  updateLeaf,
  removeLeaf,
  splitLeaf,
  simplifyTree,
  edgeToSplit,
  findAdjacentLeaf,
  markActiveLeaf,
  normalizeSizes,
  countTabsInTree,
  isWindowEmpty,
  generatePanelId,
} from "./panelTree";
import { generateGroupId } from "@/store/layoutHelpers";

/** Create a minimal tab for testing. */
function makeTab(id: string, panelId: string): TerminalTab {
  return {
    id,
    sessionId: null,
    title: id,
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: { shell: "zsh" } },
    panelId,
    isActive: false,
  };
}

/** Create a leaf with tabs for testing. */
function makeLeaf(id: string, tabIds: string[] = []): LeafPanel {
  const tabs = tabIds.map((tid) => makeTab(tid, id));
  return {
    type: "leaf",
    id,
    tabs,
    activeTabId: tabs.length > 0 ? tabs[0].id : null,
  };
}

/** Create a split container for testing. */
function makeSplit(
  id: string,
  direction: "horizontal" | "vertical",
  children: PanelNode[]
): SplitContainer {
  return { type: "split", id, direction, children };
}

describe("createLeafPanel", () => {
  it("returns a leaf with unique id", () => {
    const leaf = createLeafPanel();
    expect(leaf.type).toBe("leaf");
    expect(leaf.id).toBeTruthy();
    expect(leaf.tabs).toEqual([]);
    expect(leaf.activeTabId).toBeNull();
  });

  it("generates unique ids on successive calls", () => {
    const a = createLeafPanel();
    const b = createLeafPanel();
    expect(a.id).not.toBe(b.id);
  });
});

describe("findLeaf", () => {
  it("finds a single leaf by id", () => {
    const leaf = makeLeaf("leaf-1");
    expect(findLeaf(leaf, "leaf-1")).toBe(leaf);
  });

  it("finds a leaf in a nested split", () => {
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const split = makeSplit("split-1", "horizontal", [leaf1, leaf2]);
    expect(findLeaf(split, "leaf-2")).toBe(leaf2);
  });

  it("returns null for unknown id", () => {
    const leaf = makeLeaf("leaf-1");
    expect(findLeaf(leaf, "unknown")).toBeNull();
  });
});

describe("findLeafByTab", () => {
  it("finds leaf containing a tab", () => {
    const leaf = makeLeaf("leaf-1", ["tab-a", "tab-b"]);
    expect(findLeafByTab(leaf, "tab-b")).toBe(leaf);
  });

  it("returns null for unknown tab", () => {
    const leaf = makeLeaf("leaf-1", ["tab-a"]);
    expect(findLeafByTab(leaf, "tab-unknown")).toBeNull();
  });
});

describe("getAllLeaves", () => {
  it("returns single leaf in array", () => {
    const leaf = makeLeaf("leaf-1");
    expect(getAllLeaves(leaf)).toEqual([leaf]);
  });

  it("returns all leaves from nested tree", () => {
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const leaf3 = makeLeaf("leaf-3");
    const inner = makeSplit("s-inner", "vertical", [leaf2, leaf3]);
    const root = makeSplit("s-root", "horizontal", [leaf1, inner]);

    const leaves = getAllLeaves(root);
    expect(leaves).toHaveLength(3);
    expect(leaves.map((l) => l.id)).toEqual(["leaf-1", "leaf-2", "leaf-3"]);
  });
});

describe("updateLeaf", () => {
  it("updates matching leaf", () => {
    const leaf = makeLeaf("leaf-1", ["tab-1"]);
    const updated = updateLeaf(leaf, "leaf-1", (l) => ({
      ...l,
      activeTabId: "tab-1",
    }));
    expect((updated as LeafPanel).activeTabId).toBe("tab-1");
  });

  it("leaves non-matching leaves unchanged", () => {
    const leaf = makeLeaf("leaf-1");
    const result = updateLeaf(leaf, "other", (l) => ({
      ...l,
      activeTabId: "changed",
    }));
    expect(result).toBe(leaf); // same reference
  });
});

describe("removeLeaf", () => {
  it("returns null when removing root leaf", () => {
    const leaf = makeLeaf("leaf-1");
    expect(removeLeaf(leaf, "leaf-1")).toBeNull();
  });

  it("returns non-matching leaf unchanged", () => {
    const leaf = makeLeaf("leaf-1");
    expect(removeLeaf(leaf, "other")).toBe(leaf);
  });

  it("unwraps single-child parent after removal", () => {
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const split = makeSplit("split-1", "horizontal", [leaf1, leaf2]);

    const result = removeLeaf(split, "leaf-1");
    // Should unwrap to just leaf-2 instead of split with one child
    expect(result).toBe(leaf2);
  });
});

describe("splitLeaf", () => {
  it("wraps leaf in split container with new leaf", () => {
    const existing = makeLeaf("leaf-1");
    const newLeaf = makeLeaf("new-leaf");
    const result = splitLeaf(existing, "leaf-1", newLeaf, "horizontal", "after");

    expect(result.type).toBe("split");
    const split = result as SplitContainer;
    expect(split.direction).toBe("horizontal");
    expect(split.children).toHaveLength(2);
    expect((split.children[0] as LeafPanel).id).toBe("leaf-1");
    expect((split.children[1] as LeafPanel).id).toBe("new-leaf");
  });

  it("inserts before when position is before", () => {
    const existing = makeLeaf("leaf-1");
    const newLeaf = makeLeaf("new-leaf");
    const result = splitLeaf(existing, "leaf-1", newLeaf, "vertical", "before");

    const split = result as SplitContainer;
    expect((split.children[0] as LeafPanel).id).toBe("new-leaf");
    expect((split.children[1] as LeafPanel).id).toBe("leaf-1");
  });

  it("inserts as sibling when directions match", () => {
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const split = makeSplit("split-1", "horizontal", [leaf1, leaf2]);
    const newLeaf = makeLeaf("new-leaf");

    const result = splitLeaf(split, "leaf-1", newLeaf, "horizontal", "after");
    const container = result as SplitContainer;
    expect(container.children).toHaveLength(3);
    expect((container.children[0] as LeafPanel).id).toBe("leaf-1");
    expect((container.children[1] as LeafPanel).id).toBe("new-leaf");
    expect((container.children[2] as LeafPanel).id).toBe("leaf-2");
  });
});

describe("simplifyTree", () => {
  it("returns leaf unchanged", () => {
    const leaf = makeLeaf("leaf-1");
    expect(simplifyTree(leaf)).toBe(leaf);
  });

  it("flattens same-direction nesting", () => {
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const leaf3 = makeLeaf("leaf-3");
    const inner = makeSplit("inner", "horizontal", [leaf2, leaf3]);
    const outer = makeSplit("outer", "horizontal", [leaf1, inner]);

    const result = simplifyTree(outer);
    expect(result.type).toBe("split");
    const split = result as SplitContainer;
    expect(split.children).toHaveLength(3);
  });

  it("unwraps single-child containers", () => {
    const leaf = makeLeaf("leaf-1");
    const split = makeSplit("split-1", "horizontal", [leaf]);
    const result = simplifyTree(split);
    expect(result).toBe(leaf);
  });

  it("keeps sizes length in sync with children when flattening", () => {
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const leaf3 = makeLeaf("leaf-3");
    const inner = makeSplit("inner", "horizontal", [leaf2, leaf3]);
    inner.sizes = [50, 50];
    const outer = makeSplit("outer", "horizontal", [leaf1, inner]);
    outer.sizes = [40, 60];

    const result = simplifyTree(outer) as SplitContainer;
    expect(result.children).toHaveLength(3);
    expect(result.sizes).toBeDefined();
    expect(result.sizes).toHaveLength(3);
    const total = result.sizes!.reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(100);
  });

  it("subdivides the flattened slot by the inner proportions", () => {
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const leaf3 = makeLeaf("leaf-3");
    const inner = makeSplit("inner", "horizontal", [leaf2, leaf3]);
    inner.sizes = [50, 50];
    const outer = makeSplit("outer", "horizontal", [leaf1, inner]);
    outer.sizes = [40, 60];

    const result = simplifyTree(outer) as SplitContainer;
    expect(result.children.map((c) => c.id)).toEqual(["leaf-1", "leaf-2", "leaf-3"]);
    expect(result.sizes![0]).toBeCloseTo(40);
    expect(result.sizes![1]).toBeCloseTo(30);
    expect(result.sizes![2]).toBeCloseTo(30);
  });

  it("subdivides an uneven flattened slot proportionally", () => {
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const leaf3 = makeLeaf("leaf-3");
    const inner = makeSplit("inner", "vertical", [leaf2, leaf3]);
    inner.sizes = [75, 25];
    const outer = makeSplit("outer", "vertical", [leaf1, inner]);
    outer.sizes = [20, 80];

    const result = simplifyTree(outer) as SplitContainer;
    expect(result.sizes![0]).toBeCloseTo(20);
    expect(result.sizes![1]).toBeCloseTo(60); // 80 * 0.75
    expect(result.sizes![2]).toBeCloseTo(20); // 80 * 0.25
  });

  it("does not add sizes when the parent split has none", () => {
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const leaf3 = makeLeaf("leaf-3");
    const inner = makeSplit("inner", "horizontal", [leaf2, leaf3]);
    const outer = makeSplit("outer", "horizontal", [leaf1, inner]);

    const result = simplifyTree(outer) as SplitContainer;
    expect(result.children).toHaveLength(3);
    expect(result.sizes).toBeUndefined();
  });

  it("falls back to equal sizes when the inner split has no sizes", () => {
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const leaf3 = makeLeaf("leaf-3");
    const inner = makeSplit("inner", "horizontal", [leaf2, leaf3]);
    const outer = makeSplit("outer", "horizontal", [leaf1, inner]);
    outer.sizes = [50, 50];

    const result = simplifyTree(outer) as SplitContainer;
    expect(result.sizes).toHaveLength(3);
    expect(result.sizes![0]).toBeCloseTo(50);
    expect(result.sizes![1]).toBeCloseTo(25);
    expect(result.sizes![2]).toBeCloseTo(25);
  });
});

describe("edgeToSplit", () => {
  it("maps left to horizontal/before", () => {
    expect(edgeToSplit("left")).toEqual({ direction: "horizontal", position: "before" });
  });

  it("maps right to horizontal/after", () => {
    expect(edgeToSplit("right")).toEqual({ direction: "horizontal", position: "after" });
  });

  it("maps top to vertical/before", () => {
    expect(edgeToSplit("top")).toEqual({ direction: "vertical", position: "before" });
  });

  it("maps bottom to vertical/after", () => {
    expect(edgeToSplit("bottom")).toEqual({ direction: "vertical", position: "after" });
  });

  it("returns null for center", () => {
    expect(edgeToSplit("center")).toBeNull();
  });
});

describe("findAdjacentLeaf", () => {
  it("returns null for a single leaf", () => {
    const leaf = makeLeaf("leaf-1");
    expect(findAdjacentLeaf(leaf, "leaf-1", "left")).toBeNull();
    expect(findAdjacentLeaf(leaf, "leaf-1", "right")).toBeNull();
    expect(findAdjacentLeaf(leaf, "leaf-1", "up")).toBeNull();
    expect(findAdjacentLeaf(leaf, "leaf-1", "down")).toBeNull();
  });

  it("navigates left/right in a horizontal split", () => {
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const root = makeSplit("s", "horizontal", [leaf1, leaf2]);

    expect(findAdjacentLeaf(root, "leaf-1", "right")).toBe(leaf2);
    expect(findAdjacentLeaf(root, "leaf-2", "left")).toBe(leaf1);
  });

  it("returns null for left/right at the edge of a horizontal split", () => {
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const root = makeSplit("s", "horizontal", [leaf1, leaf2]);

    expect(findAdjacentLeaf(root, "leaf-1", "left")).toBeNull();
    expect(findAdjacentLeaf(root, "leaf-2", "right")).toBeNull();
  });

  it("navigates up/down in a vertical split", () => {
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const root = makeSplit("s", "vertical", [leaf1, leaf2]);

    expect(findAdjacentLeaf(root, "leaf-1", "down")).toBe(leaf2);
    expect(findAdjacentLeaf(root, "leaf-2", "up")).toBe(leaf1);
  });

  it("returns null for up/down in a horizontal split", () => {
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const root = makeSplit("s", "horizontal", [leaf1, leaf2]);

    expect(findAdjacentLeaf(root, "leaf-1", "up")).toBeNull();
    expect(findAdjacentLeaf(root, "leaf-1", "down")).toBeNull();
  });

  it("navigates across nested splits", () => {
    // Layout:
    //   horizontal split
    //     leaf-1
    //     vertical split
    //       leaf-2
    //       leaf-3
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const leaf3 = makeLeaf("leaf-3");
    const innerVertical = makeSplit("v", "vertical", [leaf2, leaf3]);
    const root = makeSplit("h", "horizontal", [leaf1, innerVertical]);

    // leaf-1 → right enters the vertical split at its first child (leaf-2)
    expect(findAdjacentLeaf(root, "leaf-1", "right")).toBe(leaf2);

    // leaf-2 → left exits the vertical split to leaf-1
    expect(findAdjacentLeaf(root, "leaf-2", "left")).toBe(leaf1);

    // leaf-3 → left also exits the vertical split to leaf-1
    expect(findAdjacentLeaf(root, "leaf-3", "left")).toBe(leaf1);

    // leaf-2 → down goes to leaf-3 within the vertical split
    expect(findAdjacentLeaf(root, "leaf-2", "down")).toBe(leaf3);

    // leaf-3 → up goes to leaf-2
    expect(findAdjacentLeaf(root, "leaf-3", "up")).toBe(leaf2);

    // leaf-1 has no neighbor up/down
    expect(findAdjacentLeaf(root, "leaf-1", "up")).toBeNull();
    expect(findAdjacentLeaf(root, "leaf-1", "down")).toBeNull();
  });

  it("enters subtree at correct edge", () => {
    // Layout:
    //   horizontal split
    //     vertical split
    //       leaf-1
    //       leaf-2
    //     leaf-3
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const leaf3 = makeLeaf("leaf-3");
    const innerVertical = makeSplit("v", "vertical", [leaf1, leaf2]);
    const root = makeSplit("h", "horizontal", [innerVertical, leaf3]);

    // leaf-3 → left enters the vertical split, should pick last child (leaf-2)
    expect(findAdjacentLeaf(root, "leaf-3", "left")).toBe(leaf2);
  });

  it("uses lastActiveLeafId when entering a subtree", () => {
    // Layout:
    //   horizontal split
    //     leaf-1
    //     vertical split (lastActiveLeafId = leaf-3)
    //       leaf-2
    //       leaf-3
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const leaf3 = makeLeaf("leaf-3");
    const innerVertical: SplitContainer = {
      ...makeSplit("v", "vertical", [leaf2, leaf3]),
      lastActiveLeafId: "leaf-3",
    };
    const root = makeSplit("h", "horizontal", [leaf1, innerVertical]);

    // leaf-1 → right should prefer leaf-3 (remembered) instead of leaf-2 (edge)
    expect(findAdjacentLeaf(root, "leaf-1", "right")?.id).toBe("leaf-3");
  });

  it("falls back to edge when lastActiveLeafId is stale", () => {
    // Layout:
    //   horizontal split
    //     leaf-1
    //     vertical split (lastActiveLeafId = "removed-leaf" — no longer exists)
    //       leaf-2
    //       leaf-3
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const leaf3 = makeLeaf("leaf-3");
    const innerVertical: SplitContainer = {
      ...makeSplit("v", "vertical", [leaf2, leaf3]),
      lastActiveLeafId: "removed-leaf",
    };
    const root = makeSplit("h", "horizontal", [leaf1, innerVertical]);

    // Should fall back to edge behavior (first child = leaf-2)
    expect(findAdjacentLeaf(root, "leaf-1", "right")?.id).toBe("leaf-2");
  });

  it("uses lastActiveLeafId in deeply nested subtree (3+ levels)", () => {
    // Layout:
    //   horizontal split
    //     leaf-1
    //     vertical split (lastActiveLeafId = leaf-4)
    //       leaf-2
    //       horizontal split (lastActiveLeafId = leaf-4)
    //         leaf-3
    //         leaf-4
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const leaf3 = makeLeaf("leaf-3");
    const leaf4 = makeLeaf("leaf-4");
    const deepSplit: SplitContainer = {
      ...makeSplit("deep-h", "horizontal", [leaf3, leaf4]),
      lastActiveLeafId: "leaf-4",
    };
    const innerVertical: SplitContainer = {
      ...makeSplit("v", "vertical", [leaf2, deepSplit]),
      lastActiveLeafId: "leaf-4",
    };
    const root = makeSplit("h", "horizontal", [leaf1, innerVertical]);

    // leaf-1 → right should reach leaf-4 through remembered paths
    expect(findAdjacentLeaf(root, "leaf-1", "right")?.id).toBe("leaf-4");
  });
});

describe("markActiveLeaf", () => {
  it("marks all ancestor splits with the leaf id", () => {
    // Layout:
    //   horizontal split
    //     leaf-1
    //     vertical split
    //       leaf-2
    //       leaf-3
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const leaf3 = makeLeaf("leaf-3");
    const innerVertical = makeSplit("v", "vertical", [leaf2, leaf3]);
    const root = makeSplit("h", "horizontal", [leaf1, innerVertical]);

    const marked = markActiveLeaf(root, "leaf-3");
    expect(marked.type).toBe("split");
    const markedRoot = marked as SplitContainer;
    // Root contains leaf-3, so it should be marked
    expect(markedRoot.lastActiveLeafId).toBe("leaf-3");
    // Inner vertical contains leaf-3, so it should be marked
    const markedInner = markedRoot.children[1] as SplitContainer;
    expect(markedInner.lastActiveLeafId).toBe("leaf-3");
  });

  it("does not mark splits that do not contain the leaf", () => {
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const leaf3 = makeLeaf("leaf-3");
    const leftSplit = makeSplit("left", "vertical", [leaf1, leaf2]);
    const root = makeSplit("h", "horizontal", [leftSplit, leaf3]);

    const marked = markActiveLeaf(root, "leaf-3");
    const markedRoot = marked as SplitContainer;
    expect(markedRoot.lastActiveLeafId).toBe("leaf-3");
    // Left split does not contain leaf-3
    const markedLeft = markedRoot.children[0] as SplitContainer;
    expect(markedLeft.lastActiveLeafId).toBeUndefined();
  });

  it("returns same reference when leaf is not found", () => {
    const leaf1 = makeLeaf("leaf-1");
    const root = makeSplit("h", "horizontal", [leaf1]);

    const result = markActiveLeaf(root, "nonexistent");
    expect(result).toBe(root);
  });

  it("returns same reference when already marked with same leaf", () => {
    const leaf1 = makeLeaf("leaf-1");
    const root: SplitContainer = {
      ...makeSplit("h", "horizontal", [leaf1]),
      lastActiveLeafId: "leaf-1",
    };

    const result = markActiveLeaf(root, "leaf-1");
    expect(result).toBe(root);
  });

  it("marks correctly in a 3-level deep tree", () => {
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const leaf3 = makeLeaf("leaf-3");
    const leaf4 = makeLeaf("leaf-4");
    const deepSplit = makeSplit("deep", "horizontal", [leaf3, leaf4]);
    const midSplit = makeSplit("mid", "vertical", [leaf2, deepSplit]);
    const root = makeSplit("root", "horizontal", [leaf1, midSplit]);

    const marked = markActiveLeaf(root, "leaf-4");
    const markedRoot = marked as SplitContainer;
    expect(markedRoot.lastActiveLeafId).toBe("leaf-4");

    const markedMid = markedRoot.children[1] as SplitContainer;
    expect(markedMid.lastActiveLeafId).toBe("leaf-4");

    const markedDeep = markedMid.children[1] as SplitContainer;
    expect(markedDeep.lastActiveLeafId).toBe("leaf-4");
  });
});

describe("normalizeSizes", () => {
  it("normalizes sizes to sum to 100", () => {
    const result = normalizeSizes([30, 20, 50]);
    expect(result.reduce((a, b) => a + b, 0)).toBeCloseTo(100);
    expect(result[0]).toBeCloseTo(30);
    expect(result[1]).toBeCloseTo(20);
    expect(result[2]).toBeCloseTo(50);
  });

  it("scales up when sum is less than 100", () => {
    const result = normalizeSizes([10, 10]);
    expect(result[0]).toBeCloseTo(50);
    expect(result[1]).toBeCloseTo(50);
  });

  it("scales down when sum exceeds 100", () => {
    const result = normalizeSizes([100, 100]);
    expect(result[0]).toBeCloseTo(50);
    expect(result[1]).toBeCloseTo(50);
  });

  it("handles zero total by distributing equally", () => {
    const result = normalizeSizes([0, 0, 0]);
    expect(result).toEqual([100 / 3, 100 / 3, 100 / 3]);
  });
});

describe("splitLeaf with sized parent", () => {
  it("halves target size when splitting as sibling in sized split", () => {
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const root: SplitContainer = {
      ...makeSplit("split-1", "horizontal", [leaf1, leaf2]),
      sizes: [60, 40],
    };
    const newLeaf = makeLeaf("new-leaf");
    const result = splitLeaf(root, "leaf-1", newLeaf, "horizontal", "after");
    const container = result as SplitContainer;
    expect(container.children).toHaveLength(3);
    expect(container.sizes).toBeDefined();
    expect(container.sizes![0]).toBeCloseTo(30); // halved from 60
    expect(container.sizes![1]).toBeCloseTo(30); // new leaf gets half of 60
    expect(container.sizes![2]).toBeCloseTo(40); // unchanged
  });

  it("does not add sizes when parent has no sizes", () => {
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const root = makeSplit("split-1", "horizontal", [leaf1, leaf2]);
    const newLeaf = makeLeaf("new-leaf");
    const result = splitLeaf(root, "leaf-1", newLeaf, "horizontal", "after");
    const container = result as SplitContainer;
    expect(container.sizes).toBeUndefined();
  });
});

describe("removeLeaf with sized parent", () => {
  it("redistributes sizes when removing from a sized split", () => {
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const leaf3 = makeLeaf("leaf-3");
    const root: SplitContainer = {
      ...makeSplit("split-1", "horizontal", [leaf1, leaf2, leaf3]),
      sizes: [50, 25, 25],
    };
    const result = removeLeaf(root, "leaf-1");
    expect(result).not.toBeNull();
    const container = result as SplitContainer;
    expect(container.children).toHaveLength(2);
    expect(container.sizes).toBeDefined();
    const total = container.sizes!.reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(100);
  });

  it("collapses to single child when removing from sized 2-child split", () => {
    const leaf1 = makeLeaf("leaf-1");
    const leaf2 = makeLeaf("leaf-2");
    const root: SplitContainer = {
      ...makeSplit("split-1", "horizontal", [leaf1, leaf2]),
      sizes: [70, 30],
    };
    const result = removeLeaf(root, "leaf-1");
    expect(result).toBe(leaf2);
  });
});

describe("removeLeaf gives the freed space to the merge neighbour (#8863)", () => {
  const row = (): SplitContainer => ({
    ...makeSplit("row", "horizontal", [makeLeaf("a"), makeLeaf("b"), makeLeaf("c")]),
    sizes: [60, 20, 20],
  });
  const sizesAfter = (root: PanelNode, leafId: string) =>
    (removeLeaf(root, leafId) as SplitContainer).sizes;

  it("closing the first panel of 60/20/20 grows only the next one", () => {
    expect(sizesAfter(row(), "a")).toEqual([80, 20]);
  });

  it("closing the middle panel of 60/20/20 grows only the one before it", () => {
    expect(sizesAfter(row(), "b")).toEqual([80, 20]);
  });

  it("closing the last panel of 60/20/20 grows only the one before it", () => {
    expect(sizesAfter(row(), "c")).toEqual([60, 40]);
  });

  it("a nested neighbour split takes the whole share in its own slot", () => {
    const inner: SplitContainer = {
      ...makeSplit("inner", "vertical", [makeLeaf("i1"), makeLeaf("i2")]),
      sizes: [50, 50],
    };
    const root: SplitContainer = {
      ...makeSplit("outer", "horizontal", [inner, makeLeaf("x"), makeLeaf("y")]),
      sizes: [30, 30, 40],
    };
    const result = removeLeaf(root, "x") as SplitContainer;
    expect(result.sizes).toEqual([60, 40]);
    expect((result.children[0] as SplitContainer).sizes).toEqual([50, 50]);
  });

  it("removing a leaf inside a nested split leaves the outer sizes alone", () => {
    const inner: SplitContainer = {
      ...makeSplit("inner", "vertical", [makeLeaf("i1"), makeLeaf("i2"), makeLeaf("i3")]),
      sizes: [20, 30, 50],
    };
    const root: SplitContainer = {
      ...makeSplit("outer", "horizontal", [makeLeaf("x"), inner]),
      sizes: [25, 75],
    };
    const result = removeLeaf(root, "i2") as SplitContainer;
    expect(result.sizes).toEqual([25, 75]);
    expect((result.children[1] as SplitContainer).sizes).toEqual([50, 50]);
  });
});

/** Wrap a panel tree in a minimal TabGroup for the empty-window helpers. */
function makeGroup(id: string, rootPanel: PanelNode): TabGroup {
  return { id, name: id, rootPanel, activePanelId: null };
}

describe("countTabsInTree", () => {
  it("counts zero for an empty leaf", () => {
    expect(countTabsInTree(makeLeaf("leaf-1"))).toBe(0);
  });

  it("sums tabs across every leaf in a split tree", () => {
    const tree = makeSplit("split-1", "horizontal", [
      makeLeaf("leaf-1", ["a", "b"]),
      makeLeaf("leaf-2", ["c"]),
    ]);
    expect(countTabsInTree(tree)).toBe(3);
  });
});

describe("isWindowEmpty (#1902)", () => {
  it("is empty when the active group's tree has no tabs and it is the only group", () => {
    const active = makeLeaf("leaf-1");
    const groups = [makeGroup("g1", active)];
    expect(isWindowEmpty(active, groups, "g1")).toBe(true);
  });

  it("is not empty when the active group holds a tab", () => {
    const active = makeLeaf("leaf-1", ["a"]);
    const groups = [makeGroup("g1", active)];
    expect(isWindowEmpty(active, groups, "g1")).toBe(false);
  });

  it("is not empty when an inactive group still holds tabs", () => {
    const active = makeLeaf("leaf-1");
    const inactive = makeLeaf("leaf-2", ["a"]);
    const groups = [makeGroup("g1", active), makeGroup("g2", inactive)];
    expect(isWindowEmpty(active, groups, "g1")).toBe(false);
  });

  it("is empty when every group across the window is empty", () => {
    const active = makeLeaf("leaf-1");
    const groups = [makeGroup("g1", active), makeGroup("g2", makeLeaf("leaf-2"))];
    expect(isWindowEmpty(active, groups, "g1")).toBe(true);
  });

  it("uses the live active tree, not the stale copy stored in tabGroups", () => {
    // The active group's stored rootPanel is stale (empty) but the live tree
    // passed separately holds a tab — the window is not empty.
    const liveActive = makeLeaf("leaf-1", ["a"]);
    const staleStored = makeLeaf("leaf-1");
    const groups = [makeGroup("g1", staleStored)];
    expect(isWindowEmpty(liveActive, groups, "g1")).toBe(false);
  });
});

describe("generated ids (#4372)", () => {
  // Prefixed ULIDs from the shared newId(): 26 Crockford base32 characters.
  it.each([
    ["panel", generatePanelId],
    ["group", generateGroupId],
  ])("%s ids are prefixed ULIDs and unique within one millisecond", (prefix, gen) => {
    const ids = Array.from({ length: 200 }, () => gen());
    for (const id of ids) expect(id).toMatch(new RegExp(`^${prefix}-[0-9A-HJKMNP-TV-Z]{26}$`));
    expect(new Set(ids).size).toBe(ids.length);
  });
});
