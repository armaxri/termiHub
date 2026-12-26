/**
 * Whether the open tabs still match the active workspace (#8956). After a
 * launch they match; opening a tab a workspace saves makes them differ, which
 * the status bar ("· changed") and the workspace row ("Active · changed") say;
 * Update from the status menu saves them back, and they match again. A
 * Settings tab is never saved in a workspace (#8953), so it changes nothing.
 * While nothing changed, the menu's Update is disabled and says why.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import type { WorkspaceDefinition, WorkspaceSummary } from "@/types/workspace";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn(() => vi.fn()) }));

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  getSettings: vi.fn(() =>
    Promise.resolve({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
    })
  ),
  saveSettings: vi.fn(() => Promise.resolve()),
  reloadExternalConnections: vi.fn(() => Promise.resolve([])),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

const SUMMARY: WorkspaceSummary = { id: "ws-rn", name: "Release night", connectionCount: 1 };
const DEFINITION: WorkspaceDefinition = {
  id: "ws-rn",
  name: "Release night",
  tabGroups: [
    {
      name: "Main",
      layout: {
        type: "leaf",
        tabs: [{ inlineConfig: { type: "local", config: { shell: "zsh" } }, title: "Build" }],
      },
    },
  ],
};
const apiSaveWorkspace = vi.fn((_definition: WorkspaceDefinition) => Promise.resolve());
vi.mock("@/services/workspaceApi", () => ({
  getWorkspaces: vi.fn(() => Promise.resolve([SUMMARY])),
  loadWorkspace: vi.fn(() => Promise.resolve(DEFINITION)),
  saveWorkspace: (definition: WorkspaceDefinition) => apiSaveWorkspace(definition),
  deleteWorkspace: vi.fn(() => Promise.resolve()),
  duplicateWorkspace: vi.fn(() => Promise.resolve("")),
}));

vi.mock("@/services/lastSessionApi", () => ({
  saveLastSession: vi.fn(() => Promise.resolve()),
  loadLastSession: vi.fn(() => Promise.resolve(null)),
  clearLastSession: vi.fn(() => Promise.resolve()),
}));

import { useAppStore } from "@/store/appStore";
import { setActiveWorkspaceLocal } from "@/services/workspaceSettings";
import { setupConnectionsRegion } from "@/test/connectionsHarness";
import { WorkspaceStatus } from "@/components/StatusBar/WorkspaceStatus";
import { WorkspaceSidebar } from "./WorkspaceSidebar";
import { useActiveWorkspaceChanged, type ActiveWorkspaceChange } from "./activeWorkspace";

setupConnectionsRegion();

let container: HTMLDivElement;
let root: Root;
let change: ActiveWorkspaceChange = "unknown";

function Probe() {
  change = useActiveWorkspaceChanged();
  return null;
}

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function render(node: ReactElement) {
  act(() => root.render(withTooltip(node)));
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}

/** Launch "Release night" as the user would, with its backend broadcast. */
async function launch() {
  await act(async () => {
    await useAppStore.getState().launchWorkspace("ws-rn");
  });
  act(() => setActiveWorkspaceLocal({ id: "ws-rn", name: "Release night" }));
  await flush();
}

/** Open the status-bar workspace menu. */
function openStatusMenu() {
  const trigger = q("workspace-status")!;
  act(() => {
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    trigger.click();
  });
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.setState({ workspaces: [SUMMARY] });
  apiSaveWorkspace.mockClear();
  change = "unknown";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  act(() => setActiveWorkspaceLocal(null));
});

describe("active workspace changed state (#8956)", () => {
  it("matches after a launch, differs once a tab is opened", async () => {
    render(<Probe />);
    await launch();
    expect(change).toBe("unchanged");

    act(() => {
      useAppStore.getState().addTab("Logs", "local", { type: "local", config: { shell: "zsh" } });
    });
    expect(change).toBe("changed");
  });

  it("a Settings tab is never saved, so it changes nothing", async () => {
    render(<Probe />);
    await launch();
    act(() => useAppStore.getState().openSettingsTab());
    expect(change).toBe("unchanged");
  });

  it("says changed in the status bar and the row; Update from the menu matches again", async () => {
    render(
      <>
        <Probe />
        <WorkspaceStatus />
        <WorkspaceSidebar />
      </>
    );
    await launch();
    expect(q("workspace-status-changed")).toBeNull();

    act(() => {
      useAppStore.getState().addTab("Logs", "local", { type: "local", config: { shell: "zsh" } });
    });
    expect(q("workspace-status-changed")?.textContent).toBe("· changed");
    const mark = q("workspace-active-ws-rn")!;
    expect(mark.textContent).toBe("Active · changed");
    expect(mark.getAttribute("aria-label")).toMatch(/^Active · changed/);

    openStatusMenu();
    const update = q("workspace-status-update")!;
    expect(update.textContent).toContain("Update “Release night”");
    expect(update.hasAttribute("data-disabled")).toBe(false);
    await act(async () => {
      update.click();
    });
    await flush();

    // The toolbar's flow saved the open tabs into the same workspace.
    expect(apiSaveWorkspace).toHaveBeenCalledTimes(1);
    expect(apiSaveWorkspace.mock.calls[0][0].id).toBe("ws-rn");
    expect(change).toBe("unchanged");
    expect(q("workspace-status-changed")).toBeNull();
    expect(q("workspace-active-ws-rn")!.textContent).toBe("Active");
  });

  it("disables the menu's Update with the reason while nothing changed", async () => {
    render(<WorkspaceStatus />);
    await launch();
    openStatusMenu();
    const update = q("workspace-status-update")!;
    expect(update.hasAttribute("data-disabled")).toBe(true);
    expect(update.textContent).toContain("Matches the saved workspace");
  });
});
