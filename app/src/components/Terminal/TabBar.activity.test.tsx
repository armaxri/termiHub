/**
 * A background tab shows its unseen output or bell (#8360): the strip, the
 * tab list's rows and the "N more" button draw the mark, the shown tab never
 * does, and the mark is part of the tab's accessible name.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TabBar } from "./TabBar";
import { TooltipProvider } from "@/components/ui";
import { TerminalTab } from "@/types/terminal";
import { flushAsync } from "@/test/flushAsync";
import { reportTabActivity, resetTabActivityForTest } from "./tabActivity";
import { hiddenActivitySummary } from "./tabOverflowStatus";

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

const PANEL_ID = "panel-1";

function makeTab(id: string, title: string, overrides: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id,
    sessionId: `sess-${id}`,
    title,
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: PANEL_ID,
    isActive: false,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

async function render(tabs: TerminalTab[]) {
  act(() => {
    root.render(
      <TooltipProvider>
        <TabBar panelId={PANEL_ID} tabs={tabs} />
      </TooltipProvider>
    );
  });
  await flushAsync();
}

const markFor = (id: string) =>
  container.querySelector<HTMLElement>(`[data-testid="tab-activity-${id}"]`);

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  resetTabActivityForTest();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetTabActivityForTest();
});

describe("TabBar background activity marks (#8360)", () => {
  const tabs = [makeTab("logs", "logs", { isActive: true }), makeTab("build", "build")];

  it("draws a calm dot on a background tab that printed output", async () => {
    await render(tabs);
    expect(markFor("build")).toBeNull();
    act(() => reportTabActivity("build", "output", { onScreen: false }));
    const mark = markFor("build");
    expect(mark?.dataset.activity).toBe("output");
    expect(mark?.getAttribute("role")).toBe("img");
    expect(mark?.getAttribute("aria-label")).toBe("New output");
    expect(mark?.className).toContain("tab__activity--output");
  });

  it("draws the bell on a background tab that rang, named in the tab", async () => {
    await render(tabs);
    act(() => reportTabActivity("build", "bell", { onScreen: false, title: "build" }));
    expect(markFor("build")?.dataset.activity).toBe("bell");
    const tab = container.querySelector<HTMLElement>('[data-testid="tab-build"]')!;
    // The tab's name is its content: the mark's label is part of it.
    expect(tab.querySelector('[aria-label="Bell rang"]')).not.toBeNull();
  });

  it("never draws the mark on the shown tab", async () => {
    await render(tabs);
    // Reported before the tab became shown, e.g. while it was in the background.
    act(() => reportTabActivity("logs", "output", { onScreen: false }));
    expect(markFor("logs")).toBeNull();
  });

  it("drops the mark once the tab is cleared", async () => {
    await render(tabs);
    act(() => reportTabActivity("build", "output", { onScreen: false }));
    act(() => resetTabActivityForTest());
    expect(markFor("build")).toBeNull();
  });
});

describe("hiddenActivitySummary (#8360)", () => {
  it("counts bells and output, and marks a bell first", () => {
    expect(hiddenActivitySummary([undefined, "output", "bell", "output"])).toEqual({
      words: "1 bell, 2 with new output",
      mark: "bell",
    });
    expect(hiddenActivitySummary(["output"])).toEqual({
      words: "1 with new output",
      mark: "output",
    });
    expect(hiddenActivitySummary([undefined])).toEqual({ words: "", mark: undefined });
  });
});
