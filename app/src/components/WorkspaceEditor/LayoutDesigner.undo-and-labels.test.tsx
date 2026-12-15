/**
 * #6679: removing a panel that holds tabs offers Undo, and the split controls
 * use the app's own "Split right" / "Split down" wording.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, useState } from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import type { WorkspaceLayoutNode, WorkspaceLeafNode } from "@/types/workspace";
import { getWorkspaceLeaves } from "@/utils/workspaceLayout";
import { showUndoToast } from "@/utils/undoableDelete";
import { toast } from "@/components/ui";
import { LayoutDesigner } from "./LayoutDesigner";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));
vi.mock("@/utils/undoableDelete", () => ({ showUndoToast: vi.fn(() => "undo-toast") }));

const leaf = (...refs: string[]): WorkspaceLeafNode => ({
  type: "leaf",
  tabs: refs.map((connectionRef) => ({ connectionRef })),
});
const hsplit = (...children: WorkspaceLayoutNode[]): WorkspaceLayoutNode => ({
  type: "split",
  direction: "horizontal",
  children,
});

let container: HTMLDivElement;
let root: Root;
let current: WorkspaceLayoutNode;

/** Holds the layout in state, like the editor does, and records the latest one. */
function Harness({ initial }: { initial: WorkspaceLayoutNode }) {
  const [layout, setLayout] = useState(initial);
  current = layout;
  return <LayoutDesigner layout={layout} onChange={setLayout} />;
}

function render(initial: WorkspaceLayoutNode) {
  act(() => root.render(withTooltip(<Harness initial={initial} />)));
}

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (id: string) => act(() => byTestId(id)!.click());
const refsOf = (node: WorkspaceLayoutNode) =>
  getWorkspaceLeaves(node).map((l) => l.tabs.map((t) => t.connectionRef));
const lastUndo = () => {
  const calls = vi.mocked(showUndoToast).mock.calls;
  return calls[calls.length - 1][1].onUndo;
};

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.mocked(showUndoToast).mockClear();
  vi.spyOn(toast, "dismiss").mockImplementation(() => undefined);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe("LayoutDesigner — panel removal undo (#6679)", () => {
  it("offers Undo for a panel with tabs and restores it", () => {
    render(hsplit(leaf("a"), leaf("b", "c")));
    click("layout-remove-leaf-1");
    expect(refsOf(current)).toEqual([["a"]]);
    expect(showUndoToast).toHaveBeenCalledWith(
      "Removed panel 2 (2 tabs)",
      expect.objectContaining({ testId: "layout-panel-removed-toast" })
    );

    act(() => lastUndo()());
    expect(refsOf(current)).toEqual([["a"], ["b", "c"]]);
  });

  it("removes an empty panel at once, without an Undo offer", () => {
    render(hsplit(leaf("a"), leaf()));
    click("layout-remove-leaf-1");
    expect(refsOf(current)).toEqual([["a"]]);
    expect(showUndoToast).not.toHaveBeenCalled();
  });

  it("withdraws the offer once the layout is edited again, so Undo cannot revert that edit", () => {
    render(hsplit(leaf("a"), leaf("b"), leaf("c")));
    click("layout-remove-leaf-2");
    const undo = lastUndo();
    // A later edit: split the first panel.
    click("layout-leaf-split-h-0");
    expect(toast.dismiss).toHaveBeenCalledWith("undo-toast");
    const afterEdit = current;

    act(() => undo());
    expect(current).toBe(afterEdit);
  });
});

describe("LayoutDesigner — split wording matches the app (#6679)", () => {
  it("labels the panel and container split controls 'Split right' / 'Split down'", () => {
    render(hsplit(leaf("a"), leaf("b")));
    expect(byTestId("layout-leaf-split-h-0")!.getAttribute("aria-label")).toBe("Split right");
    expect(byTestId("layout-leaf-split-v-0")!.getAttribute("aria-label")).toBe("Split down");
    const labels = Array.from(container.querySelectorAll("[aria-label]")).map((el) =>
      el.getAttribute("aria-label")
    );
    expect(labels).not.toContain("Split horizontal");
    expect(labels).not.toContain("Split vertical");
    // The container header carries a pair too.
    expect(labels.filter((l) => l === "Split right")).toHaveLength(3);
  });
});
