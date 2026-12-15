/**
 * A network tool tab shows its run state on the tab (#7088): running, done
 * (until shown) or failed, with the state in its accessible name.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TabBar } from "./TabBar";
import { TooltipProvider } from "@/components/ui";
import { TerminalTab } from "@/types/terminal";
import { useNetworkToolRunStates } from "@/components/NetworkTools/networkToolRunState";
import { flushAsync } from "@/test/flushAsync";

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

function makeToolTab(id: string): TerminalTab {
  return {
    id,
    sessionId: null,
    title: "Ping: db1",
    connectionType: "local",
    contentType: "network-diagnostic",
    networkDiagnosticMeta: { tool: "ping" },
    config: { type: "local", config: {} },
    panelId: PANEL_ID,
    isActive: false,
  } as TerminalTab;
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

const dotFor = (id: string) =>
  container.querySelector<HTMLElement>(`[data-testid="tab-state-dot-${id}"]`);
const tabFor = (id: string) => container.querySelector<HTMLElement>(`[data-testid="tab-${id}"]`);

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useNetworkToolRunStates.setState({ states: {} });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useNetworkToolRunStates.setState({ states: {} });
});

describe("TabBar — network tool run state (#7088)", () => {
  it("draws no mark before the tool has run", async () => {
    await render([makeToolTab("n1")]);
    expect(dotFor("n1")).toBeNull();
    expect(tabFor("n1")?.getAttribute("aria-label")).toBeNull();
  });

  it.each([
    ["running", "connecting", "Running"],
    ["done", "finished", "Done"],
    ["failed", "failed", "Failed"],
  ] as const)("marks a %s run with the %s mark and says %s", async (state, mark, word) => {
    useNetworkToolRunStates.setState({ states: { n1: state } });
    await render([makeToolTab("n1")]);
    const dot = dotFor("n1")!;
    expect(dot.className).toContain(`tab__state-dot--${mark}`);
    expect(dot.getAttribute("aria-label")).toBe(word);
    expect(tabFor("n1")?.getAttribute("aria-label")).toBe(`Ping: db1, ${word.toLowerCase()}`);
  });

  it("follows the run live: running, then failed", async () => {
    useNetworkToolRunStates.setState({ states: { n1: "running" } });
    await render([makeToolTab("n1")]);
    expect(dotFor("n1")?.className).toContain("tab__state-dot--connecting");
    act(() => useNetworkToolRunStates.getState().setState("n1", "failed"));
    expect(dotFor("n1")?.className).toContain("tab__state-dot--failed");
    act(() => useNetworkToolRunStates.getState().setState("n1", null));
    expect(dotFor("n1")).toBeNull();
  });
});
