/**
 * Closing a split panel hands its space and focus to its merge neighbour (#8863).
 *
 * The neighbour is the panel `mergeTargetLeaf` names (and the Close-panel dialog
 * shows): the one before it in its split, else the one after. Before #8863 the
 * focus jumped to the first (top-left) leaf and the freed space was spread over
 * every sibling. Covers both removal paths in the local reducer: `removePanel`
 * and closing a panel's last tab.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

import { useAppStore } from "./appStore";
import { layoutState, seedLayoutState } from "@/test/layoutState";
import { getAllLeaves } from "@/utils/panelTree";
import type {
  ConnectionConfig,
  LeafPanel,
  PanelNode,
  SplitContainer,
  TerminalTab,
} from "@/types/terminal";

const LOCAL_CONFIG: ConnectionConfig = { type: "local", config: { shell: "zsh" } };

function termTab(id: string, panelId: string): TerminalTab {
  return {
    id,
    sessionId: null,
    title: id,
    connectionType: "local",
    contentType: "terminal",
    config: LOCAL_CONFIG,
    panelId,
    isActive: true,
  } as TerminalTab;
}

/** A leaf holding one tab named `t-<id>`. */
function leaf(id: string): LeafPanel {
  return { type: "leaf", id, tabs: [termTab(`t-${id}`, id)], activeTabId: `t-${id}` };
}

function split(
  id: string,
  direction: "horizontal" | "vertical",
  children: PanelNode[],
  sizes: number[]
): SplitContainer {
  return { type: "split", id, direction, children, sizes };
}

function seed(rootPanel: PanelNode, activePanelId: string): void {
  seedLayoutState({
    rootPanel,
    activePanelId,
    tabGroups: [{ id: "g1", name: "Main", rootPanel, activePanelId }],
    activeTabGroupId: "g1",
  });
}

/** 60/20/20 row: a | b | c. */
const row = () => split("row", "horizontal", [leaf("a"), leaf("b"), leaf("c")], [60, 20, 20]);

/** 2×2 grid: rows top (tl | tr) and bottom (bl | br). */
const grid = () =>
  split(
    "grid",
    "vertical",
    [
      split("top", "horizontal", [leaf("tl"), leaf("tr")], [50, 50]),
      split("bottom", "horizontal", [leaf("bl"), leaf("br")], [30, 70]),
    ],
    [40, 60]
  );

const rootSizes = () => (layoutState().rootPanel as SplitContainer).sizes;
const leafIds = () => getAllLeaves(layoutState().rootPanel).map((l) => l.id);

describe("closing a panel gives its space and focus to the merge neighbour (#8863)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
  });

  it("removePanel on a focused middle panel grows and focuses only the one before it", () => {
    seed(row(), "b");
    useAppStore.getState().removePanel("b");
    expect(leafIds()).toEqual(["a", "c"]);
    expect(rootSizes()).toEqual([80, 20]);
    expect(layoutState().activePanelId).toBe("a");
  });

  it("removePanel on a focused first panel grows and focuses the one after it", () => {
    seed(row(), "a");
    useAppStore.getState().removePanel("a");
    expect(rootSizes()).toEqual([80, 20]);
    expect(layoutState().activePanelId).toBe("b");
  });

  it("removePanel on an unfocused panel keeps focus where it was", () => {
    seed(row(), "c");
    useAppStore.getState().removePanel("b");
    expect(rootSizes()).toEqual([80, 20]);
    expect(layoutState().activePanelId).toBe("c");
  });

  it("removePanel on a focused last panel grows and focuses the one before it, not the first", () => {
    seed(row(), "c");
    useAppStore.getState().removePanel("c");
    expect(rootSizes()).toEqual([60, 40]);
    expect(layoutState().activePanelId).toBe("b");
  });

  it("closing the last tab of a focused last panel does the same", () => {
    seed(row(), "c");
    useAppStore.getState().closeTab("t-c", "c");
    expect(leafIds()).toEqual(["a", "b"]);
    expect(rootSizes()).toEqual([60, 40]);
    expect(layoutState().activePanelId).toBe("b");
  });

  it.each([
    // [closed, focus after, surviving leaves]
    ["tl", "tr", ["tr", "bl", "br"]],
    ["tr", "tl", ["tl", "bl", "br"]],
    ["bl", "br", ["tl", "tr", "br"]],
    ["br", "bl", ["tl", "tr", "bl"]],
  ])("2×2 grid: closing focused %s focuses its row neighbour %s", (closed, focus, survivors) => {
    seed(grid(), closed);
    useAppStore.getState().removePanel(closed);
    expect(layoutState().activePanelId).toBe(focus);
    expect(leafIds()).toEqual(survivors);
    // The row collapses into its neighbour, which keeps the whole row slot.
    expect(rootSizes()).toEqual([40, 60]);
  });

  it("nested splits: closing the focused last tab of a panel next to a split focuses the split's last-focused leaf", () => {
    const inner: SplitContainer = {
      ...split("inner", "vertical", [leaf("i1"), leaf("i2")], [50, 50]),
      lastActiveLeafId: "i2",
    };
    seed(split("outer", "horizontal", [inner, leaf("x"), leaf("y")], [30, 30, 40]), "x");
    useAppStore.getState().closeTab("t-x", "x");
    expect(layoutState().activePanelId).toBe("i2");
    expect(rootSizes()).toEqual([60, 40]);
    expect(leafIds()).toEqual(["i1", "i2", "y"]);
  });
});
