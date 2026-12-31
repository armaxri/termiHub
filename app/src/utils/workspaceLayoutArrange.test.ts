/**
 * #9947: the layout designer arranges and repairs a saved layout in place: a
 * tab moves within its panel or to another one, and a tab whose connection was
 * deleted takes a picked connection while keeping its title and settings.
 */
import { describe, it, expect } from "vitest";
import type {
  WorkspaceLayoutNode,
  WorkspaceLeafNode,
  WorkspaceSplitNode,
  WorkspaceTabDef,
} from "@/types/workspace";
import { getWorkspaceLeaves } from "./workspaceLayout";
import {
  keyMoveTarget,
  moveTabInLayout,
  replaceTabConnection,
  repointTab,
} from "./workspaceLayoutArrange";

function tab(ref: string): WorkspaceTabDef {
  return { connectionRef: ref };
}

function leaf(...tabs: WorkspaceTabDef[]): WorkspaceLeafNode {
  return { type: "leaf", tabs };
}

function hsplit(...children: WorkspaceLayoutNode[]): WorkspaceSplitNode {
  return { type: "split", direction: "horizontal", children };
}

/** Each panel's tabs, by their connection ids. */
function refs(node: WorkspaceLayoutNode): (string | undefined)[][] {
  return getWorkspaceLeaves(node).map((l) => l.tabs.map((t) => t.connectionRef));
}

describe("moveTabInLayout (#9947)", () => {
  it("reorders a tab within its panel", () => {
    const node = leaf(tab("a"), tab("b"), tab("c"));
    expect(refs(moveTabInLayout(node, { leaf: 0, tab: 0 }, { leaf: 0, tab: 2 }))).toEqual([
      ["b", "c", "a"],
    ]);
    expect(refs(moveTabInLayout(node, { leaf: 0, tab: 2 }, { leaf: 0, tab: 0 }))).toEqual([
      ["c", "a", "b"],
    ]);
  });

  it("moves a tab to another panel, at the given place", () => {
    const node = hsplit(leaf(tab("a"), tab("b")), leaf(tab("c"), tab("d")));
    expect(refs(moveTabInLayout(node, { leaf: 0, tab: 1 }, { leaf: 1, tab: 1 }))).toEqual([
      ["a"],
      ["c", "b", "d"],
    ]);
  });

  it("appends to the other panel when the place is past its end, or it is empty", () => {
    const node = hsplit(leaf(tab("a"), tab("b")), leaf());
    expect(refs(moveTabInLayout(node, { leaf: 0, tab: 0 }, { leaf: 1, tab: 9 }))).toEqual([
      ["b"],
      ["a"],
    ]);
  });

  it("keeps the tab itself, with every setting", () => {
    const moved: WorkspaceTabDef = { connectionRef: "a", title: "A", color: "#ff0000" };
    const node = hsplit(leaf(moved), leaf(tab("b")));
    const result = moveTabInLayout(node, { leaf: 0, tab: 0 }, { leaf: 1, tab: 0 });
    expect(getWorkspaceLeaves(result)[1].tabs[0]).toBe(moved);
  });

  it("leaves the layout as it is for a move to the same place or an unknown slot", () => {
    const node = hsplit(leaf(tab("a")), leaf(tab("b")));
    expect(moveTabInLayout(node, { leaf: 0, tab: 0 }, { leaf: 0, tab: 0 })).toBe(node);
    expect(moveTabInLayout(node, { leaf: 0, tab: 5 }, { leaf: 1, tab: 0 })).toBe(node);
    expect(moveTabInLayout(node, { leaf: 0, tab: 0 }, { leaf: 4, tab: 0 })).toBe(node);
  });

  it("keeps the split's sizes and direction", () => {
    const node: WorkspaceSplitNode = { ...hsplit(leaf(tab("a")), leaf()), sizes: [30, 70] };
    const result = moveTabInLayout(node, { leaf: 0, tab: 0 }, { leaf: 1, tab: 0 });
    expect(result).toMatchObject({ type: "split", direction: "horizontal", sizes: [30, 70] });
  });
});

describe("keyMoveTarget (#9947)", () => {
  const node = hsplit(leaf(tab("a"), tab("b")), leaf(), leaf(tab("c")));

  it("swaps with the neighbour in the panel", () => {
    expect(keyMoveTarget(node, { leaf: 0, tab: 0 }, 1)).toEqual({ leaf: 0, tab: 1 });
    expect(keyMoveTarget(node, { leaf: 0, tab: 1 }, -1)).toEqual({ leaf: 0, tab: 0 });
  });

  it("moves past the panel's end to the start of the next panel", () => {
    expect(keyMoveTarget(node, { leaf: 0, tab: 1 }, 1)).toEqual({ leaf: 1, tab: 0 });
  });

  it("moves past the panel's start to the end of the panel before", () => {
    expect(keyMoveTarget(node, { leaf: 2, tab: 0 }, -1)).toEqual({ leaf: 1, tab: 0 });
    const twoPanels = hsplit(leaf(tab("a"), tab("b")), leaf(tab("c")));
    expect(keyMoveTarget(twoPanels, { leaf: 1, tab: 0 }, -1)).toEqual({ leaf: 0, tab: 2 });
  });

  it("goes nowhere from the first tab of the first panel or the last of the last", () => {
    expect(keyMoveTarget(node, { leaf: 0, tab: 0 }, -1)).toBeNull();
    expect(keyMoveTarget(node, { leaf: 2, tab: 0 }, 1)).toBeNull();
  });
});

describe("repointTab / replaceTabConnection (#9947)", () => {
  const gone: WorkspaceTabDef = {
    connectionRef: "Gone/old db",
    title: "old db",
    color: "#00ff00",
    pinned: true,
    kind: "file-browser",
    initialCommand: "psql",
    pendingInitialCommand: "rm -rf /tmp/x",
    backgroundSession: true,
  };

  it("swaps the connection and keeps the title and settings", () => {
    const next = repointTab(gone, { connectionRef: "Work/New db", title: "New db" });
    expect(next).toEqual({
      connectionRef: "Work/New db",
      title: "old db",
      color: "#00ff00",
      pinned: true,
      kind: "file-browser",
    });
  });

  it("drops the command, written for the connection that is gone, as the open tab's pick does", () => {
    const next = repointTab(gone, { connectionRef: "Work/New db" });
    expect(next.initialCommand).toBeUndefined();
    expect(next.pendingInitialCommand).toBeUndefined();
    expect(next.backgroundSession).toBeUndefined();
  });

  it("takes an agent or inline pick, and the pick's title when the tab had none", () => {
    const untitled: WorkspaceTabDef = { connectionRef: "Gone/x" };
    expect(
      repointTab(untitled, { agentRef: { agentId: "a1", definitionId: "d1" }, title: "Shell" })
    ).toEqual({ agentRef: { agentId: "a1", definitionId: "d1" }, title: "Shell" });
    expect(
      repointTab(untitled, { inlineConfig: { type: "local", config: {} }, title: "Local shell" })
    ).toEqual({ inlineConfig: { type: "local", config: {} }, title: "Local shell" });
  });

  it("replaces the tab in its panel only", () => {
    const node = hsplit(leaf(tab("a")), leaf(tab("b"), gone));
    const result = replaceTabConnection(node, { leaf: 1, tab: 1 }, { connectionRef: "Work/New" });
    expect(refs(result)).toEqual([["a"], ["b", "Work/New"]]);
    expect(getWorkspaceLeaves(result)[0]).toBe(getWorkspaceLeaves(node)[0]);
  });

  it("leaves the layout as it is for an unknown slot", () => {
    const node = leaf(tab("a"));
    expect(replaceTabConnection(node, { leaf: 0, tab: 3 }, { connectionRef: "x" })).toBe(node);
  });
});
