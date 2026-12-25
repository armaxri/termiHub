/**
 * Double-clicking the tab strip's empty space maximizes the panel's active tab
 * (#8864), as in VS Code; a double-click on a tab still renames it, and a
 * second double-click on the strip has nothing to undo (the maximized view
 * covers it), so it only ever maximizes from here.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TabBar } from "./TabBar";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { layoutState } from "@/test/layoutState";
import { getAllLeaves } from "@/utils/panelTree";

vi.mock("@dnd-kit/sortable", () => ({
  SortableContext: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  horizontalListSortingStrategy: {},
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: () => {},
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}));

vi.mock("./TerminalRegistry", () => ({
  useTerminalRegistry: () => ({
    clearTerminal: vi.fn(),
    saveTerminalToFile: vi.fn().mockResolvedValue(undefined),
    copyTerminalToClipboard: vi.fn().mockResolvedValue(undefined),
    openTerminalInEditor: vi.fn(),
  }),
}));

vi.mock("./ColorPickerDialog", () => ({ ColorPickerDialog: () => null }));

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function renderBar() {
  const leaf = getAllLeaves(layoutState().rootPanel)[0];
  act(() => {
    root.render(
      <TooltipProvider>
        <TabBar panelId={leaf.id} tabs={leaf.tabs} />
      </TooltipProvider>
    );
  });
  return leaf;
}

function doubleClick(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
  });
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("double-click on the tab strip (#8864)", () => {
  it("maximizes the panel's active tab from the strip's empty space", () => {
    useAppStore.getState().addTab("api", "local");
    useAppStore.getState().addTab("db", "local");
    const leaf = renderBar();
    doubleClick(q("tab-bar")!.querySelector('[role="tablist"]')!);
    expect(useAppStore.getState().zoomedTabId).toBe(leaf.activeTabId);
  });

  it("leaves a double-click on a tab to rename, not maximize", () => {
    useAppStore.getState().addTab("api", "local");
    const leaf = renderBar();
    doubleClick(q(`tab-${leaf.activeTabId}`)!);
    expect(useAppStore.getState().zoomedTabId).toBeNull();
  });
});
