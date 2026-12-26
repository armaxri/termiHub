/**
 * #9001: a pick in a deleted connection's placeholder used to fix only that
 * one tab. Now one pick can fix every placeholder of the same deleted
 * connection, and while a workspace is active the confirmation offers its
 * Update, which saves the picked connection in place of the deleted one.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import type {
  WorkspaceDefinition,
  WorkspaceSummary,
  WorkspaceTabGroupDef,
} from "@/types/workspace";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
  getXtermTheme: vi.fn(() => ({})),
}));

const groups: WorkspaceTabGroupDef[] = [
  {
    name: "Main",
    layout: {
      type: "leaf",
      tabs: [
        { connectionRef: "Prod/old db", title: "prod-db", initialCommand: "make deploy" },
        { connectionRef: "kept" },
      ],
    },
  },
  {
    name: "Second",
    layout: { type: "leaf", tabs: [{ connectionRef: "Prod/old db", title: "prod-db 2" }] },
  },
];
const SUMMARY: WorkspaceSummary = { id: "ws-rn", name: "Release night", connectionCount: 3 };
let definition: WorkspaceDefinition = { id: "ws-rn", name: "Release night", tabGroups: groups };

const apiSaveWorkspace = vi.fn((_d: WorkspaceDefinition) => Promise.resolve());
vi.mock("@/services/workspaceApi", () => ({
  getWorkspaces: vi.fn(() => Promise.resolve([SUMMARY])),
  loadWorkspace: vi.fn(() => Promise.resolve(definition)),
  saveWorkspace: (d: WorkspaceDefinition) => apiSaveWorkspace(d),
  deleteWorkspace: vi.fn(() => Promise.resolve()),
  duplicateWorkspace: vi.fn(() => Promise.resolve("")),
}));
vi.mock("@/services/lastSessionApi", () => ({
  saveLastSession: vi.fn(() => Promise.resolve()),
  loadLastSession: vi.fn(() => Promise.resolve(null)),
  clearLastSession: vi.fn(() => Promise.resolve()),
}));

interface ToastCall {
  message: string;
  opts: { description?: string; action?: { label: string; onClick(): void } };
}
const toastSuccess = vi.fn((..._a: unknown[]) => undefined);
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: { ...actual.toast, success: (...a: unknown[]) => toastSuccess(...a) },
  };
});

import { useAppStore } from "@/store/appStore";
import { setActiveWorkspaceLocal } from "@/services/workspaceSettings";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import { layoutState } from "@/test/layoutState";
import { getAllLeaves } from "@/utils/panelTree";
import { DeletedConnectionTab } from "./DeletedConnectionTab";
import { WorkspaceUpdateHost } from "@/components/WorkspaceSidebar/WorkspaceUpdateHost";
import {
  useActiveWorkspaceChanged,
  type ActiveWorkspaceChange,
} from "@/components/WorkspaceSidebar/activeWorkspace";
import type { SavedConnection } from "@/types/connection";
import type { TerminalTab } from "@/types/terminal";

setupConnectionsRegion();
setupSettingsRegion();
setupAgentsRegion();

const kept: SavedConnection = {
  id: "kept",
  name: "kept",
  folderId: null,
  config: { type: "ssh", config: { host: "kept.example", username: "me" } },
};

let container: HTMLDivElement;
let root: Root;
let change: ActiveWorkspaceChange = "unknown";

function Probe() {
  change = useActiveWorkspaceChanged();
  return null;
}

const allTabs = (): TerminalTab[] => {
  const s = layoutState();
  return [
    ...getAllLeaves(s.rootPanel),
    ...s.tabGroups
      .filter((g) => g.id !== s.activeTabGroupId)
      .flatMap((g) => getAllLeaves(g.rootPanel)),
  ].flatMap((l) => l.tabs);
};
const placeholders = () => allTabs().filter((t) => t.contentType === "agent-error");
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const lastToast = (): ToastCall => {
  const call = toastSuccess.mock.calls[toastSuccess.mock.calls.length - 1] as unknown as [
    string,
    ToastCall["opts"],
  ];
  return { message: call[0], opts: call[1] };
};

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

/** Show the first placeholder and pick "kept" in its picker. */
async function pickKept() {
  const tab = placeholders()[0];
  act(() =>
    root.render(
      withTooltip(
        <>
          <Probe />
          <WorkspaceUpdateHost />
          <DeletedConnectionTab
            tabId={tab.id}
            meta={tab.agentErrorMeta as Parameters<typeof DeletedConnectionTab>[0]["meta"]}
            isVisible
          />
        </>
      )
    )
  );
  act(() => q("deleted-connection-pick-btn")!.click());
  act(() => q("connection-picker-item-kept")!.click());
  await flush();
}

beforeEach(() => {
  vi.clearAllMocks();
  definition = { id: "ws-rn", name: "Release night", tabGroups: groups };
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.setState({ defaultShell: "zsh", workspaces: [SUMMARY] });
  seedSettings({ workspaceImportAllowlist: [] });
  seedConnectionsRegion({ connections: [kept] });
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

describe("picking a replacement for a deleted connection (#9001)", () => {
  it("replace-all swaps every placeholder of the same deleted connection", async () => {
    await launch();
    expect(placeholders()).toHaveLength(2);

    const replaced = useAppStore
      .getState()
      .replaceDeletedConnectionTab(placeholders()[0].id, { connectionRef: "kept" }, { all: true });

    expect(replaced).toHaveLength(2);
    expect(placeholders()).toHaveLength(0);
    const live = allTabs().filter((t) => JSON.stringify(t.config) === JSON.stringify(kept.config));
    expect(live).toHaveLength(3);
  });

  it("one pick fixes all placeholders, then Update saves the picked connection", async () => {
    await launch();
    await pickKept();

    // Only the picked tab changed so far; the confirmation offers the rest.
    expect(placeholders()).toHaveLength(1);
    expect(change).toBe("changed");
    const first = lastToast();
    expect(first.message).toBe("Opened “kept” in place of the deleted connection");
    expect(first.opts.description).toBe(
      "“Release night” keeps the deleted connection until you update it"
    );
    expect(first.opts.action?.label).toBe("Use for all 2 tabs");

    act(() => first.opts.action!.onClick());
    expect(placeholders()).toHaveLength(0);

    const second = lastToast();
    expect(second.message).toBe("Opened “kept” in 2 tabs in place of the deleted connection");
    expect(second.opts.action?.label).toBe("Update “Release night”");

    await act(async () => second.opts.action!.onClick());
    await flush();

    expect(apiSaveWorkspace).toHaveBeenCalledTimes(1);
    const saved = JSON.stringify(apiSaveWorkspace.mock.calls[0][0].tabGroups);
    expect(saved).not.toContain("Prod/old db");
    expect(saved.match(/"connectionRef":"kept"/g)).toHaveLength(3);
    expect(change).toBe("unchanged");
  });

  it("with one placeholder the confirmation offers Update straight away", async () => {
    definition = { ...definition, tabGroups: [groups[0]] };
    useAppStore.setState({ workspaces: [{ ...SUMMARY, connectionCount: 2 }] });
    await launch();
    await pickKept();

    expect(placeholders()).toHaveLength(0);
    expect(change).toBe("changed");
    expect(lastToast().opts.action?.label).toBe("Update “Release night”");
  });

  it("the placeholder says the active workspace keeps the deleted connection", async () => {
    await launch();
    const tab = placeholders()[0];
    act(() =>
      root.render(
        withTooltip(
          <DeletedConnectionTab
            tabId={tab.id}
            meta={tab.agentErrorMeta as Parameters<typeof DeletedConnectionTab>[0]["meta"]}
            isVisible
          />
        )
      )
    );
    expect(q("deleted-connection-workspace-note")?.textContent).toBe(
      "“Release night” keeps the deleted connection until you update it"
    );
  });
});
