import { describe, it, expect } from "vitest";
import type { LeafPanel, PanelNode } from "@/types/terminal";
import {
  paneLabel,
  panePositions,
  separatorLabel,
  sessionTabId,
  sessionTabPanelId,
  tabListLabel,
  terminalInputLabel,
} from "./paneA11y";

function leaf(id: string): LeafPanel {
  return { type: "leaf", id, tabs: [], activeTabId: null };
}

const tree: PanelNode = {
  type: "split",
  id: "root",
  direction: "horizontal",
  children: [
    leaf("a"),
    { type: "split", id: "inner", direction: "vertical", children: [leaf("b"), leaf("c")] },
  ],
};

describe("pane names (#6594)", () => {
  it("numbers panes in reading order", () => {
    const positions = panePositions(tree);
    expect([...positions.entries()]).toEqual([
      ["a", { index: 0, count: 3 }],
      ["b", { index: 1, count: 3 }],
      ["c", { index: 2, count: 3 }],
    ]);
  });

  it("names a pane of a split and leaves a single pane unnamed", () => {
    expect(paneLabel({ index: 1, count: 3 })).toBe("Pane 2 of 3");
    expect(paneLabel({ index: 0, count: 1 })).toBeNull();
  });

  it("names a tab list per pane, and 'Open sessions' alone", () => {
    expect(tabListLabel({ index: 1, count: 2 })).toBe("Sessions in pane 2");
    expect(tabListLabel({ index: 0, count: 1 })).toBe("Open sessions");
  });

  it("names a handle between two panes by number, else generically", () => {
    const positions = panePositions(tree);
    expect(separatorLabel(leaf("b"), leaf("c"), positions)).toBe("Resize pane 2 and pane 3");
    if (tree.type !== "split") throw new Error("split expected");
    expect(separatorLabel(tree.children[0], tree.children[1], positions)).toBe("Resize panes");
  });

  it("links a tab to its panel by id and names the terminal input", () => {
    expect(sessionTabId("t1")).toBe("session-tab-t1");
    expect(sessionTabPanelId("t1")).toBe("session-tabpanel-t1");
    expect(terminalInputLabel("prod-db")).toBe("Terminal: prod-db");
  });
});
