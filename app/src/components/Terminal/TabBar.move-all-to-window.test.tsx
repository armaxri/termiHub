/**
 * "Move panel to window ▸" in the tab menu (#8685): the tab menu's "Move to
 * window ▸" submenu again, for every tab of the panel. A lone tab does not
 * offer it: its own "Move to window" already moves the whole panel.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  listWindows: vi.fn(() => Promise.resolve([{ label: "main" }, { label: "win-2" }])),
}));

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

import { TabBar } from "./TabBar";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { layoutState } from "@/test/layoutState";
import { flushAsync } from "@/test/flushAsync";
import { getAllLeaves } from "@/utils/panelTree";

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function renderBar(panelId: string) {
  const leaf = getAllLeaves(layoutState().rootPanel).find((l) => l.id === panelId)!;
  act(() => {
    root.render(
      <TooltipProvider>
        <TabBar panelId={panelId} tabs={leaf.tabs} />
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

async function openSubmenu(testId: string) {
  const trigger = q(testId)!;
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

describe("TabBar — Move panel to window ▸ (#8685)", () => {
  it("is not offered on a lone tab", async () => {
    const tabId = useAppStore.getState().addTab("only", "local");
    renderBar(layoutState().activePanelId!);
    await openMenu(tabId);
    if (q("tab-context-move-to")) await openSubmenu("tab-context-move-to");
    expect(q("tab-context-move-all-window")).toBeNull();
  });

  it("uses the same submenu items as Move to window and moves the whole panel", async () => {
    const first = useAppStore.getState().addTab("one", "local");
    useAppStore.getState().addTab("two", "local");
    const panelId = layoutState().activePanelId!;
    const movePanelToWindow = vi.fn(() => Promise.resolve());
    useAppStore.setState({ movePanelToWindow });

    renderBar(panelId);
    await openMenu(first);
    // A row of "Move to ▸" (#9916), named for the panel, apart from the
    // whole-window "Move all tabs to window" (#9421, #9476).
    await openSubmenu("tab-context-move-to");
    expect(q("tab-context-move-all-window")?.textContent?.trim()).toBe("Whole panel to window");
    await openSubmenu("tab-context-move-all-window");
    expect(q("tab-context-move-all-window-new")?.textContent).toContain("New window");
    expect(q("tab-context-move-all-window-main")?.textContent).toContain("current");

    await act(async () => {
      q("tab-context-move-all-window-win-2")!.dispatchEvent(
        new MouseEvent("click", { bubbles: true })
      );
    });
    await flushAsync();
    expect(movePanelToWindow).toHaveBeenCalledWith(panelId, { kind: "existing", label: "win-2" });
  });
});
