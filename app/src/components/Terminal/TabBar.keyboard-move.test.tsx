/**
 * Keyboard alternatives to dragging a tab (#4329).
 *
 * A focused tab moves left/right with Ctrl/Cmd+Shift+ArrowLeft/Right, and its
 * context menu (reachable with Shift+F10 / the Menu key) offers Move left,
 * Move right and Move to new panel. All of them route through the same store
 * actions the drag-and-drop path uses.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TabBar } from "./TabBar";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { flushAsync } from "@/test/flushAsync";
import { offReasonOf } from "@/test/offReason";
import type { DropEdge, TerminalTab } from "@/types/terminal";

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

const { announce } = vi.hoisted(() => ({ announce: vi.fn() }));
vi.mock("@/services/announcer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/announcer")>()),
  announce,
}));

vi.mock("./ColorPickerDialog", () => ({ ColorPickerDialog: () => null }));
vi.mock("./RenameDialog", () => ({ RenameDialog: () => null }));

const PANEL_ID = "panel-1";

function makeTab(
  id: string,
  isActive: boolean,
  contentType: TerminalTab["contentType"] = "terminal"
): TerminalTab {
  return {
    id,
    sessionId: `sess-${id}`,
    title: `Tab ${id}`,
    connectionType: "ssh",
    contentType,
    config: { type: "ssh", config: {} },
    panelId: PANEL_ID,
    isActive,
  };
}

let container: HTMLDivElement;
let root: Root;
let reorderTabs: ReturnType<typeof vi.fn<(panelId: string, from: number, to: number) => void>>;
let splitPanelWithTab: ReturnType<
  typeof vi.fn<(tabId: string, from: string, to: string, edge: DropEdge) => void>
>;

function render(tabs: TerminalTab[]) {
  act(() => {
    root.render(
      <TooltipProvider>
        <TabBar panelId={PANEL_ID} tabs={tabs} />
      </TooltipProvider>
    );
  });
}

function tabEl(tabId: string): HTMLElement {
  return container.querySelector(`[data-testid="tab-${tabId}"]`) as HTMLElement;
}

function keydown(el: HTMLElement, init: KeyboardEventInit) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  });
}

async function openMenu(tabId: string) {
  await act(async () => {
    tabEl(tabId).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
  await flushAsync();
}

function menuItem(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

/** Open "Move to ▸" (#9916), where the destinations are. */
async function openMoveTo() {
  const trigger = menuItem("tab-context-move-to");
  if (!trigger) return;
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  await flushAsync();
}

async function select(testId: string) {
  const item = menuItem(testId) as HTMLElement;
  await act(async () => {
    item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await flushAsync();
}

const THREE = () => [makeTab("t1", true), makeTab("t2", false), makeTab("t3", false)];

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  reorderTabs = vi.fn<(panelId: string, from: number, to: number) => void>();
  splitPanelWithTab = vi.fn<(tabId: string, from: string, to: string, edge: DropEdge) => void>();
  useAppStore.setState({ terminalSpawnErrors: {}, reorderTabs, splitPanelWithTab });
  announce.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("TabBar — move a tab with the keyboard (#4329)", () => {
  it("Ctrl+Shift+ArrowRight moves the focused tab one place right", () => {
    render(THREE());
    tabEl("t2").focus();
    keydown(tabEl("t2"), { key: "ArrowRight", ctrlKey: true, shiftKey: true });
    expect(reorderTabs).toHaveBeenCalledWith(PANEL_ID, 1, 2);
    // Focus does not roam to a neighbour as a plain arrow would.
    expect(document.activeElement).toBe(tabEl("t2"));
  });

  it("Cmd+Shift+ArrowLeft (macOS) moves the focused tab one place left", () => {
    render(THREE());
    tabEl("t2").focus();
    keydown(tabEl("t2"), { key: "ArrowLeft", metaKey: true, shiftKey: true });
    expect(reorderTabs).toHaveBeenCalledWith(PANEL_ID, 1, 0);
  });

  it("does not move past either end", () => {
    render(THREE());
    tabEl("t1").focus();
    keydown(tabEl("t1"), { key: "ArrowLeft", ctrlKey: true, shiftKey: true });
    tabEl("t3").focus();
    keydown(tabEl("t3"), { key: "ArrowRight", ctrlKey: true, shiftKey: true });
    expect(reorderTabs).not.toHaveBeenCalled();
  });

  it("a plain arrow still only moves focus", () => {
    render(THREE());
    tabEl("t1").focus();
    keydown(tabEl("t1"), { key: "ArrowRight" });
    expect(reorderTabs).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(tabEl("t2"));
  });

  it("context menu offers Move left / Move right that reorder the tab", async () => {
    render(THREE());
    await openMenu("t2");
    await select("tab-context-move-right");
    expect(reorderTabs).toHaveBeenCalledWith(PANEL_ID, 1, 2);
    await openMenu("t2");
    await select("tab-context-move-left");
    expect(reorderTabs).toHaveBeenCalledWith(PANEL_ID, 1, 0);
  });

  it("disables Move left on the first tab and Move right on the last", async () => {
    render(THREE());
    await openMenu("t1");
    expect(menuItem("tab-context-move-left")?.hasAttribute("data-disabled")).toBe(true);
    expect(menuItem("tab-context-move-right")?.hasAttribute("data-disabled")).toBe(false);
  });

  it("keeps the first tab's Move left reachable by the arrows, with its reason (#9752)", async () => {
    render(THREE());
    await openMenu("t1");
    const left = menuItem("tab-context-move-left")!;
    expect(offReasonOf(left)).toBe("Already the first tab");
    // The row above it: ArrowDown lands on Move left instead of skipping it.
    const menu = left.closest('[role="menu"]')!;
    const rows = Array.from(menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')).filter(
      (row) => row.closest('[role="menu"]') === menu
    );
    const above = rows[rows.indexOf(left) - 1];
    act(() => above.focus());
    // Radix moves focus on a zero-delay timer.
    vi.useFakeTimers();
    try {
      act(() => {
        above.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(document.activeElement).toBe(left);
  });

  it("Move to new panel splits the tab out to the right", async () => {
    render(THREE());
    await openMenu("t3");
    await openMoveTo();
    await select("tab-context-move-new-panel");
    expect(splitPanelWithTab).toHaveBeenCalledWith("t3", PANEL_ID, PANEL_ID, "right");
  });

  it("hides Move to new panel when the tab is alone in its panel", async () => {
    render([makeTab("t1", true)]);
    await openMenu("t1");
    await openMoveTo();
    expect(menuItem("tab-context-move-new-panel")).toBeNull();
  });

  it("offers the move commands on non-terminal tabs too", async () => {
    render([makeTab("t1", true), makeTab("s1", false, "settings")]);
    await openMenu("s1");
    await select("tab-context-move-left");
    expect(reorderTabs).toHaveBeenCalledWith(PANEL_ID, 1, 0);
  });
});

describe("TabBar — a tab move is announced (#10274)", () => {
  it("Ctrl+Shift+ArrowRight announces the new position, then that it is already last", () => {
    render(THREE());
    tabEl("t2").focus();
    keydown(tabEl("t2"), { key: "ArrowRight", ctrlKey: true, shiftKey: true });
    expect(announce).toHaveBeenLastCalledWith("Moved Tab t2 to position 3 of 3");
    // The store moved it: the strip now ends with t2.
    render([makeTab("t1", true), makeTab("t3", false), makeTab("t2", false)]);
    tabEl("t2").focus();
    keydown(tabEl("t2"), { key: "ArrowRight", ctrlKey: true, shiftKey: true });
    expect(announce).toHaveBeenLastCalledWith("Tab t2 is already last");
    expect(reorderTabs).toHaveBeenCalledTimes(1);
  });

  it("Ctrl+Shift+ArrowLeft on the first tab announces that it is already first", () => {
    render(THREE());
    tabEl("t1").focus();
    keydown(tabEl("t1"), { key: "ArrowLeft", ctrlKey: true, shiftKey: true });
    expect(announce).toHaveBeenCalledWith("Tab t1 is already first");
    expect(reorderTabs).not.toHaveBeenCalled();
  });

  it("Move left / Move right in the menu announce the new position", async () => {
    render(THREE());
    await openMenu("t2");
    await select("tab-context-move-left");
    expect(announce).toHaveBeenLastCalledWith("Moved Tab t2 to position 1 of 3");
    await openMenu("t2");
    await select("tab-context-move-right");
    expect(announce).toHaveBeenLastCalledWith("Moved Tab t2 to position 3 of 3");
  });
});
