/**
 * The Workspaces sidebar's launch feedback and dead ends (#9276, #9277):
 * - only the launching row is marked; the other rows' Launch says why it is off;
 * - Enter on another row during a launch reaches the store, which refuses it
 *   with a toast instead of dropping it silently;
 * - the empty state offers "Save current layout" only when a tab a workspace
 *   keeps is open, the toolbar's rule;
 * - a workspace whose connections were all deleted is marked before a launch.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { WorkspaceDefinition, WorkspaceSummary } from "@/types/workspace";
import type { LeafPanel, TerminalTab } from "@/types/terminal";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

const definitions: Record<string, WorkspaceDefinition> = {};
vi.mock("@/services/workspaceApi", () => ({
  loadWorkspace: (id: string) =>
    Promise.resolve(definitions[id] ?? { id, name: id, tabGroups: [] }),
}));

const toastInfo = vi.fn();
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return { ...actual, toast: { ...actual.toast, info: (...a: unknown[]) => toastInfo(...a) } };
});

import { WorkspaceSidebar } from "./WorkspaceSidebar";
import { withTooltip, tooltipOf } from "@/test/tooltip";
import { useAppStore } from "@/store/appStore";
import { seedLayoutState } from "@/test/layoutState";
import { setConnectionsViewForTest } from "@/store/connectionsBridge";
import type { SavedConnection } from "@/types/connection";

const WORKSPACES: WorkspaceSummary[] = [
  { id: "ws-1", name: "Alpha", connectionCount: 1 },
  { id: "ws-2", name: "Bravo", connectionCount: 1 },
];

let container: HTMLDivElement;
let root: Root;

const query = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

/** This window holds one tab of `contentType`. */
function seedOneTab(contentType: string) {
  const tab = {
    id: "open-1",
    sessionId: null,
    title: contentType === "settings" ? "Settings" : "Terminal",
    connectionType: "local",
    contentType,
    config: { type: "local", config: {} },
    panelId: "p1",
    isActive: true,
  } as TerminalTab;
  const leaf: LeafPanel = { type: "leaf", id: "p1", tabs: [tab], activeTabId: tab.id };
  seedLayoutState({
    rootPanel: leaf,
    activePanelId: "p1",
    activeTabGroupId: "g1",
    tabGroups: [{ id: "g1", name: "Main", rootPanel: leaf, activePanelId: "p1" }],
  });
}

async function renderSidebar() {
  act(() => root.render(withTooltip(<WorkspaceSidebar />)));
  // Let the row facts load each workspace.
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.clearAllMocks();
  for (const key of Object.keys(definitions)) delete definitions[key];
  setConnectionsViewForTest({ folders: [], connections: [] });
  useAppStore.setState({ workspaces: WORKSPACES, launchingWorkspaceId: null });
  seedOneTab("terminal");
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useAppStore.setState({ launchingWorkspaceId: null });
});

describe("WorkspaceSidebar — launch feedback (#9276)", () => {
  it("marks only the launching row", async () => {
    useAppStore.setState({ launchingWorkspaceId: "ws-2" });
    await renderSidebar();

    expect(query("workspace-launching-ws-2")).not.toBeNull();
    expect(query("workspace-item-ws-2")!.getAttribute("aria-busy")).toBe("true");
    expect(query("workspace-launching-ws-1")).toBeNull();
    expect(query("workspace-item-ws-1")!.hasAttribute("aria-busy")).toBe(false);
    expect(tooltipOf(query("workspace-launch-ws-1"))).toBe("Wait for “Bravo” to finish launching");
  });

  it("refuses Enter on another row during a launch with a toast", async () => {
    useAppStore.setState({ launchingWorkspaceId: "ws-2" });
    await renderSidebar();

    act(() => query("workspace-item-ws-1")!.focus());
    act(() => {
      query("workspace-list")!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      );
    });

    expect(toastInfo).toHaveBeenCalledWith("“Bravo” is still launching", expect.anything());
    expect(useAppStore.getState().launchingWorkspaceId).toBe("ws-2");
  });
});

describe("WorkspaceSidebar — dead ends (#9277)", () => {
  it("offers no Save in the empty state while only a Settings tab is open", async () => {
    useAppStore.setState({ workspaces: [] });
    seedOneTab("settings");
    await renderSidebar();

    expect(query("workspace-empty-save-current-btn")).toBeNull();
    expect(query("workspace-empty-new-btn")!.classList.contains("ui-btn--primary")).toBe(true);
  });

  it("offers Save first in the empty state while a terminal is open", async () => {
    useAppStore.setState({ workspaces: [] });
    await renderSidebar();

    expect(query("workspace-empty-save-current-btn")!.classList.contains("ui-btn--primary")).toBe(
      true
    );
  });

  it("marks a workspace whose connections were all deleted, and not one that opens a tab", async () => {
    definitions["ws-1"] = {
      id: "ws-1",
      name: "Alpha",
      tabGroups: [{ name: "Main", layout: { type: "leaf", tabs: [{ connectionRef: "gone" }] } }],
    };
    definitions["ws-2"] = {
      id: "ws-2",
      name: "Bravo",
      tabGroups: [{ name: "Main", layout: { type: "leaf", tabs: [{ connectionRef: "kept" }] } }],
    };
    setConnectionsViewForTest({
      folders: [],
      connections: [{ id: "kept", name: "Kept" } as SavedConnection],
    });
    await renderSidebar();

    expect(query("workspace-opens-nothing-ws-1")!.getAttribute("aria-label")).toBe(
      "Opens nothing: its connections were deleted"
    );
    expect(query("workspace-opens-nothing-ws-2")).toBeNull();
  });
});
