/**
 * #9386: an unavailable agent's placeholder tab shows the failed mark beside
 * its connection icon, like any failed session, and its mark and tooltip say
 * why. While its agent connects it shows the connecting mark. A deleted
 * connection's placeholder keeps its own broken-link glyph and no mark.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TabBar } from "./TabBar";
import { TooltipProvider } from "@/components/ui";
import { EMPTY_AGENTS_VIEW, setAgentsViewForTest, type AgentsView } from "@/store/agentsBridge";
import type { TerminalTab } from "@/types/terminal";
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

function placeholder(id: string, deleted = false): TerminalTab {
  return {
    id,
    sessionId: null,
    title: "Deploy shell",
    connectionType: "remote-session",
    contentType: "agent-error",
    config: { type: "remote-session", config: {} },
    panelId: PANEL_ID,
    isActive: true,
    agentErrorMeta: {
      agentId: deleted ? "" : "agent-1",
      agentName: deleted ? "" : "Build box",
      definitionId: "def-1",
      definitionName: "Deploy shell",
      error: "Agent “Build box” is not connected.",
      ...(deleted ? { deletedConnection: { connectionRef: "gone" } } : {}),
    },
  };
}

function agents(connectionState: string, lastError: string | null = null): AgentsView {
  return {
    ...EMPTY_AGENTS_VIEW,
    remoteAgents: [
      {
        id: "agent-1",
        name: "Build box",
        config: { host: "agent-down.example.com", port: 22, username: "u", authMethod: "key" },
        connectionState,
        lastError,
      } as never,
    ],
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

function byTestId(id: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${id}"]`);
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setAgentsViewForTest(EMPTY_AGENTS_VIEW);
});

describe("TabBar — an unavailable agent's placeholder tab (#9386)", () => {
  it("shows the failed mark, named with why, and keeps the connection icon", async () => {
    setAgentsViewForTest(agents("disconnected"));
    await render([placeholder("t1")]);
    const dot = byTestId("tab-state-dot-t1");
    expect(dot?.className).toContain("tab__state-dot--failed");
    expect(dot?.getAttribute("aria-label")).toBe(
      "Connection failed. Agent “Build box” is not connected."
    );
    // No placeholder glyph of its own: the connection icon, as any failed session.
    expect(byTestId("tab-icon-t1")).toBeNull();
    expect(byTestId("tab-t1")?.getAttribute("data-tooltip")).toContain(
      "Connection failed. Agent “Build box” is not connected."
    );
  });

  it("says a gone agent was not found", async () => {
    setAgentsViewForTest(EMPTY_AGENTS_VIEW);
    await render([placeholder("t1")]);
    expect(byTestId("tab-state-dot-t1")?.getAttribute("aria-label")).toBe(
      "Connection failed. Agent “Build box” was not found."
    );
  });

  it("shows the connecting mark while its agent connects", async () => {
    setAgentsViewForTest(agents("connecting"));
    await render([placeholder("t1")]);
    expect(byTestId("tab-state-dot-t1")?.className).toContain("tab__state-dot--connecting");
  });

  it("leaves a deleted connection's placeholder its own glyph and no mark", async () => {
    await render([placeholder("t1", true)]);
    expect(byTestId("tab-state-dot-t1")).toBeNull();
    expect(byTestId("tab-icon-t1")).not.toBeNull();
  });
});
