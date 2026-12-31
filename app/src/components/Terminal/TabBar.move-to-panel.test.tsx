/**
 * "Move to panel ▸" in the tab context menu (#6750): lists the group's other
 * panels by place with their active tab, moves the tab there, and is hidden
 * with one panel.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TabBar } from "./TabBar";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { layoutState } from "@/test/layoutState";
import { flushAsync } from "@/test/flushAsync";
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
vi.mock("./RenameDialog", () => ({ RenameDialog: () => null }));

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const leaf = (id: string) => getAllLeaves(layoutState().rootPanel).find((l) => l.id === id)!;

function renderBar(panelId: string) {
  act(() => {
    root.render(
      <TooltipProvider>
        <TabBar panelId={panelId} tabs={leaf(panelId).tabs} />
      </TooltipProvider>
    );
  });
}

async function openMenu(tabId: string) {
  const el = container.querySelector(`[data-testid="tab-${tabId}"]`) as HTMLElement;
  await act(async () => {
    el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
  await flushAsync();
}

async function openSubmenu() {
  // The destinations are in "Move to ▸" (#9916).
  const trigger = q("tab-context-move-to")!;
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  await flushAsync();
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
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("TabBar — Move to panel ▸ (#6750)", () => {
  it("is hidden with one panel", async () => {
    const tabId = useAppStore.getState().addTab("only", "local");
    renderBar(layoutState().activePanelId!);
    await openMenu(tabId);
    if (q("tab-context-move-to")) await openSubmenu();
    expect(q("tab-context-move-new-panel")).toBeNull();
    expect(document.querySelector('[data-testid^="tab-context-move-panel-"]')).toBeNull();
  });

  it("lists the other panel by place with its active tab and moves the tab there", async () => {
    const tabId = useAppStore.getState().addTab("left-tab", "local");
    const leftId = layoutState().activePanelId!;
    act(() => useAppStore.getState().splitPanel("horizontal"));
    const rightId = layoutState().activePanelId!;
    useAppStore.getState().addTab("build", "local", undefined, { panelId: rightId });
    const moveTab = vi.fn();
    useAppStore.setState({ moveTab });

    renderBar(leftId);
    await openMenu(tabId);
    await openSubmenu();
    const item = q(`tab-context-move-panel-${rightId}`)!;
    expect(item.textContent).toContain("Right panel");
    expect(item.textContent).toContain("build");

    await act(async () => {
      item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flushAsync();
    expect(moveTab).toHaveBeenCalledWith(tabId, leftId, rightId, -1);
  });
});
