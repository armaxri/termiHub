/**
 * The multi-select keyboard contract (#9723): Connections, Automations,
 * Workspaces and Services select the same way, from one implementation, so one
 * parametrised suite proves it for all four. Shift+Arrow, Ctrl/Cmd+Space,
 * Ctrl/Cmd+A, Escape, Shift+F10 → the bulk menu, Delete on a selected row,
 * focus after the bulk delete and after its Undo, focus after a folder delete
 * and after its Undo (#9734), and a click on the list's empty space. Once
 * the selection is cleared no list draws a row selected (#10009).
 *
 * The arrow-key rule (#10021) holds for Monitors too: in all five lists the
 * plain arrow keys only move focus; Shift+Arrow, Ctrl/Cmd+Space and a click
 * select.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const invoke = vi.fn((..._args: unknown[]) => Promise.resolve([] as unknown));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));
vi.mock("@/utils/frontendLog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/frontendLog")>()),
  frontendLog: vi.fn(),
}));
vi.mock("@/services/embeddedServerApi", () => ({
  listNetworkInterfaces: vi.fn(() => Promise.resolve([])),
  keepEmbeddedServerRunning: vi.fn(() => Promise.resolve()),
}));
vi.mock("./AgentNode", () => ({ AgentNode: () => null }));
vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
  networkHttpMonitorFolders: vi.fn(() => Promise.resolve([])),
  networkHttpMonitorSaveFolders: vi.fn(() => Promise.resolve()),
  networkHttpMonitorDeleteFolder: vi.fn(() => Promise.resolve()),
  networkHttpMonitorMoveToFolder: vi.fn(() => Promise.resolve()),
  networkHttpMonitorReorder: vi.fn(() => Promise.resolve()),
  networkHttpMonitorStop: vi.fn(() => Promise.resolve()),
  networkHttpMonitorPause: vi.fn(() => Promise.resolve()),
  networkHttpMonitorResume: vi.fn(() => Promise.resolve()),
  networkHttpMonitorRemove: vi.fn(() => Promise.resolve()),
  onHttpMonitorCheck: vi.fn(() => Promise.resolve(() => {})),
  onHttpMonitorChanged: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("@/services/networkHistoryApi", () => ({
  listHttpMonitorChecks: vi.fn(() => Promise.resolve([])),
}));
const toastInfo = vi.fn();
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: { ...actual.toast, info: (...args: unknown[]) => toastInfo(...args) },
  };
});

import { useAppStore } from "@/store/appStore";
import { automationLibraryState } from "@/store/slices/automationStoreState";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";
import { withTooltip } from "@/test/tooltip";
import { installResizeObserverMock, type ResizeObserverMock } from "@/test/resizeObserver";
import type { SavedConnection } from "@/types/connection";
import type { Automation } from "@/types/generated/Automation";
import type { TunnelConfig, TunnelState } from "@/types/tunnel";
import type { WorkspaceSummary } from "@/types/workspace";
import type { FolderListActions } from "@/store/folderListActions";
import type { ListFolder } from "@/types/generated/ListFolder";
import { ConnectionList } from "./ConnectionList";
import { AutomationSidebar } from "@/components/AutomationSidebar/AutomationSidebar";
import { useAutomationSections } from "@/components/AutomationSidebar/automationSections";
import { WorkspaceSidebar } from "@/components/WorkspaceSidebar/WorkspaceSidebar";
import { ServicesSidebar } from "@/components/ServicesSidebar/ServicesSidebar";
import { useServicesView } from "@/components/ServicesSidebar/servicesView";
import { useSidebarSections } from "./sidebarSections";
import { NetworkToolsSidebar } from "@/components/NetworkTools/NetworkToolsSidebar";
import { networkHttpMonitorFolders, networkHttpMonitorList } from "@/services/networkApi";
import type { HttpMonitorState } from "@/types/network";

setupConnectionsRegion();
setupSettingsRegion();

const IDS = ["a", "b", "c", "d"] as const;

/** What the contract needs to know about one list. */
interface ListAdapter {
  name: string;
  /**
   * Seed four selectable rows `a`…`d` (in that order) and render the list;
   * with `withFolder`, also an empty top-level folder `f` above them.
   */
  render: (options?: { withFolder?: boolean }) => Promise<void>;
  /** The `data-testid` of row `id`. */
  rowTestId: (id: string) => string;
  /** The `data-testid` of folder `id`'s row. */
  folderTestId: (id: string) => string;
  /** The "N selected" line. */
  countTestId: string;
  /** The bulk menu's noun: "Delete 2 <noun>…". */
  noun: string;
  /** The list's `role="tree"` element, whose empty space clears the selection. */
  tree: () => HTMLElement;
  /** Press the Undo of the last delete. */
  undo: () => void;
  /** Press the Undo of the last folder delete, when it differs from {@link undo}. */
  undoFolder?: () => void;
}

let undoLast: (() => void) | null = null;

/** The Undo of the latest `toast.info` undo offer (the hook's own toast). */
function undoFromToast(): void {
  const calls = toastInfo.mock.calls;
  const call = calls[calls.length - 1] as [string, { action: { onClick: () => void } }];
  call[1].action.onClick();
}

const automation = (id: string): Automation => ({
  id,
  name: `Automation ${id}`,
  tags: [],
  triggers: [],
  createdAt: "",
  updatedAt: "",
  steps: [{ kind: "send-command", command: "true" }],
});
const workspace = (id: string): WorkspaceSummary => ({
  id,
  name: `Workspace ${id}`,
  connectionCount: 1,
});
const connection = (id: string): SavedConnection => ({
  id,
  name: `Connection ${id}`,
  folderId: null,
  config: { type: "local", config: {} } as SavedConnection["config"],
});
const STATS = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };
const tunnel = (id: string): TunnelConfig => ({
  id,
  name: `Tunnel ${id}`,
  sshConnectionId: "conn",
  tunnelType: {
    type: "local",
    config: { localHost: "127.0.0.1", localPort: 5432, remoteHost: "db", remotePort: 5432 },
  },
  autoStart: false,
  reconnectOnDisconnect: false,
});
const listFolder = (id: string): ListFolder => ({
  id,
  name: `Folder ${id}`,
  parentId: null,
  isExpanded: true,
});
/** The folders a list renders: folder `f` when asked for. */
const foldersFor = (options?: { withFolder?: boolean }) =>
  options?.withFolder ? [listFolder("f")] : [];
function folderActions(): FolderListActions<ListFolder> {
  return {
    add: vi.fn(() => Promise.resolve("new")),
    update: vi.fn(),
    toggle: vi.fn(),
    setExpanded: vi.fn(),
    move: vi.fn(),
    sortByName: vi.fn(),
    moveItemsToFolder: vi.fn(),
    remove: vi.fn(() => Promise.resolve()),
  };
}

let root: Root;
const mount = async (ui: React.ReactElement) => {
  await act(async () => root.render(withTooltip(ui)));
  await flushAsync();
};
const byTestId = (testId: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

const ADAPTERS: ListAdapter[] = [
  {
    name: "Connections",
    render: async (options) => {
      const all = IDS.map(connection);
      const folders = foldersFor(options);
      seedSettings({
        version: "1",
        externalConnectionFiles: [],
        powerMonitoringEnabled: false,
        fileBrowserEnabled: false,
        experimentalFeaturesEnabled: false,
      });
      seedConnectionsRegion({ folders, connections: all });
      useAppStore.setState({
        deleteConnectionsWithUndo: vi.fn((ids: readonly string[]) => {
          seedConnectionsRegion({ connections: all.filter((c) => !ids.includes(c.id)) });
          undoLast = () => seedConnectionsRegion({ connections: all });
        }),
        // The store's folder delete, as it removes the folder and offers Undo.
        deleteFolderWithUndo: vi.fn((id: string) => {
          seedConnectionsRegion({ folders: folders.filter((f) => f.id !== id) });
          undoLast = () => seedConnectionsRegion({ folders });
          return Promise.resolve();
        }),
      });
      await mount(<ConnectionList />);
    },
    rowTestId: (id) => `connection-item-${id}`,
    folderTestId: (id) => `folder-toggle-${id}`,
    countTestId: "connection-selection-count",
    noun: "connections",
    tree: () => document.querySelector<HTMLElement>('[data-connection-tree="saved"]')!,
    undo: () => undoLast?.(),
  },
  {
    name: "Automations",
    render: async (options) => {
      useAppStore.setState({
        ...automationLibraryState(IDS.map(automation)),
        automationFolders: foldersFor(options),
        loadAutomationRuns: vi.fn(() => Promise.resolve()),
      });
      useAutomationSections.setState(useAutomationSections.getInitialState());
      seedConnectionsRegion({ connections: [] });
      await mount(<AutomationSidebar />);
    },
    rowTestId: (id) => `automation-item-${id}`,
    folderTestId: (id) => `folder-toggle-${id}`,
    countTestId: "automation-selection-count",
    noun: "automations",
    tree: () => byTestId("automation-list")!,
    undo: undoFromToast,
  },
  {
    name: "Workspaces",
    render: async (options) => {
      useAppStore.setState({
        workspaces: IDS.map(workspace),
        workspaceFolders: foldersFor(options),
      });
      await mount(<WorkspaceSidebar />);
    },
    rowTestId: (id) => `workspace-item-${id}`,
    folderTestId: (id) => `workspace-folder-toggle-${id}`,
    countTestId: "workspace-selection-count",
    noun: "workspaces",
    tree: () => byTestId("workspace-list")!,
    undo: undoFromToast,
  },
  {
    name: "Services",
    render: async (options) => {
      const all = IDS.map(tunnel);
      const states = Object.fromEntries(
        all.map(({ id }): [string, TunnelState] => [
          id,
          { tunnelId: id, status: "disconnected", stats: STATS },
        ])
      );
      useAppStore.setState({
        tunnels: all,
        tunnelStates: states,
        embeddedServers: [],
        embeddedServerStates: {},
        tunnelFolders: foldersFor(options),
        tunnelFolderActions: folderActions(),
        embeddedServerFolderActions: folderActions(),
        // The store's bulk delete, as it hides the rows and offers one Undo.
        deleteTunnels: vi.fn((ids: readonly string[]) => {
          useAppStore.setState({ tunnels: all.filter((t) => !ids.includes(t.id)) });
          undoLast = () => useAppStore.setState({ tunnels: all });
          return Promise.resolve();
        }),
      });
      useServicesView.setState(useServicesView.getInitialState());
      useSidebarSections.setState({ choices: {} });
      seedAgentsRegion({ remoteAgents: [] });
      await mount(<ServicesSidebar />);
    },
    rowTestId: (id) => `tunnel-item-${id}`,
    folderTestId: (id) => `service-folder-toggle-${id}`,
    countTestId: "service-selection-count",
    noun: "tunnels",
    tree: () => byTestId("services-list")!,
    undo: () => undoLast?.(),
    // A folder delete offers its Undo from the shared hook's toast.
    undoFolder: undoFromToast,
  },
];

const httpMonitor = (id: string) =>
  ({
    config: { id, name: `Monitor ${id}`, url: `https://${id}.example/health`, intervalMs: 30_000 },
    running: false,
    paused: false,
    lastResult: null,
    status: "stopped",
  }) as unknown as HttpMonitorState;

/**
 * Monitors (#9935), for the arrow-key rule (#10021). Its delete flows have
 * their own tests (`NetworkToolsSidebar.folders.test.tsx`).
 */
const MONITORS: ListAdapter = {
  name: "Monitors",
  render: async (options) => {
    vi.mocked(networkHttpMonitorList).mockResolvedValue(IDS.map(httpMonitor));
    vi.mocked(networkHttpMonitorFolders).mockResolvedValue(foldersFor(options));
    useAppStore.setState({ openNetworkDiagnosticTab: vi.fn() });
    useSidebarSections.setState({ choices: {} });
    await mount(<NetworkToolsSidebar />);
  },
  rowTestId: (id) => `monitor-row-${id}`,
  folderTestId: (id) => `monitor-folder-toggle-${id}`,
  countTestId: "monitor-selection-count",
  noun: "monitors",
  tree: () => byTestId("network-monitors-list")!,
  undo: undoFromToast,
};

let container: HTMLDivElement;
let ro: ResizeObserverMock;

beforeEach(() => {
  ro = installResizeObserverMock();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  invoke.mockClear();
  toastInfo.mockClear();
  undoLast = null;
  useAppStore.setState(useAppStore.getInitialState());
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  ro.restore();
  useAppStore.setState(useAppStore.getInitialState());
});

/** Wait for the focus watches (real timers) to put focus on `el`. */
async function focusLandsOn(el: () => Element | null): Promise<void> {
  // Inside act: the focus moves update the rows' roving state.
  await act(async () => {
    await vi.waitFor(() => expect(document.activeElement).toBe(el()));
  });
}

describe.each(ADAPTERS)("$name: the multi-select keyboard contract (#9723)", (list) => {
  const row = (id: string) => byTestId(list.rowTestId(id))!;
  const selected = () =>
    IDS.filter((id) => byTestId(list.rowTestId(id))?.getAttribute("aria-selected") === "true");

  function key(el: HTMLElement, init: KeyboardEventInit): void {
    act(() => {
      el.focus();
      el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
    });
  }
  function click(el: HTMLElement, init: MouseEventInit = {}): void {
    act(() => {
      el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, ...init }));
      el.focus();
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
    });
  }
  /** Select b and c, with focus on c. */
  function selectBC(): void {
    click(row("b"));
    key(row("b"), { key: "ArrowDown", shiftKey: true });
  }
  /** Shift+F10 on c, then the bulk Delete. */
  async function bulkDeleteFromMenu(): Promise<void> {
    key(row("c"), { key: "F10", shiftKey: true });
    await flushAsync();
    const entry = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (el) => el.textContent?.includes(`Delete 2 ${list.noun}…`)
    );
    expect(entry, "Shift+F10 shows the bulk Delete").toBeDefined();
    act(() => entry!.click());
    await flushAsync();
  }
  /** Undo from the toast: focus is in the toast, which then closes. */
  function undoFromFocusedToast(undo = list.undo): void {
    const toaster = document.createElement("section");
    toaster.setAttribute("data-sonner-toaster", "");
    const button = document.createElement("button");
    toaster.appendChild(button);
    document.body.appendChild(toaster);
    act(() => button.focus());
    act(() => undo());
    act(() => toaster.remove());
  }
  function confirm(): void {
    const dialog = byTestId("confirm-delete-dialog");
    expect(dialog?.textContent).toContain(`Delete 2 ${list.noun}?`);
    act(() => byTestId("confirm-delete-confirm")!.click());
  }

  it("Shift+ArrowDown extends the selection and moves focus with it", async () => {
    await list.render();
    selectBC();
    expect(selected()).toEqual(["b", "c"]);
    expect(document.activeElement).toBe(row("c"));
    expect(byTestId(list.countTestId)?.textContent).toContain("2 selected");
    key(row("c"), { key: "ArrowUp", shiftKey: true });
    expect(document.activeElement).toBe(row("b"));
  });

  it("Ctrl/Cmd+Space toggles the focused row", async () => {
    await list.render();
    selectBC();
    key(row("a"), { key: " ", ctrlKey: true });
    expect(selected()).toEqual(["a", "b", "c"]);
    key(row("a"), { key: " ", metaKey: true });
    expect(selected()).toEqual(["b", "c"]);
  });

  it("Ctrl/Cmd+A selects every row", async () => {
    await list.render();
    click(row("a"));
    key(row("a"), { key: "a", ctrlKey: true });
    expect(selected()).toEqual([...IDS]);
  });

  it("Escape on a row clears the multi-selection", async () => {
    await list.render();
    selectBC();
    key(row("c"), { key: "Escape" });
    expect(byTestId(list.countTestId)).toBeNull();
    // No row stays drawn selected, the focused one included (#10009).
    expect(selected()).toEqual([]);
  });

  it("a click on the list's empty space clears the selection", async () => {
    await list.render();
    selectBC();
    act(() => {
      list.tree().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(selected()).toEqual([]);
    expect(byTestId(list.countTestId)).toBeNull();
  });

  it("Shift+F10 on a selected row shows the bulk menu, and its Delete moves focus on", async () => {
    await list.render();
    selectBC();
    await bulkDeleteFromMenu();
    confirm();
    await focusLandsOn(() => row("d"));
    expect(byTestId(list.rowTestId("b"))).toBeNull();
    expect(byTestId(list.rowTestId("c"))).toBeNull();
  });

  it("Delete on a selected row deletes the selection; focus goes to the next row, Undo brings it back", async () => {
    await list.render();
    selectBC();
    key(row("c"), { key: "Delete" });
    await flushAsync();
    confirm();
    await focusLandsOn(() => row("d"));
    undoFromFocusedToast();
    await focusLandsOn(() => row("c"));
    expect(byTestId(list.rowTestId("b"))).not.toBeNull();
  });

  it("a delete of the last rows moves focus to the row before them", async () => {
    await list.render();
    click(row("c"));
    key(row("c"), { key: "ArrowDown", shiftKey: true });
    key(row("d"), { key: "Delete" });
    await flushAsync();
    confirm();
    await focusLandsOn(() => row("b"));
  });

  it("Delete on a folder moves focus to the next row; Undo brings it back to the folder (#9734)", async () => {
    await list.render({ withFolder: true });
    const folder = () => byTestId(list.folderTestId("f"));
    expect(folder(), "the folder row renders").not.toBeNull();
    key(folder()!, { key: "Delete" });
    await flushAsync();
    expect(byTestId("confirm-delete-dialog")?.textContent).toContain("Folder f");
    act(() => byTestId("confirm-delete-confirm")!.click());
    await focusLandsOn(() => row("a"));
    expect(folder()).toBeNull();
    undoFromFocusedToast(list.undoFolder);
    await focusLandsOn(folder);
  });
});

describe.each([...ADAPTERS, MONITORS])(
  "$name: the arrow keys move focus and never select (#10021)",
  (list) => {
    const row = (id: string) => byTestId(list.rowTestId(id))!;
    const selected = () =>
      IDS.filter((id) => byTestId(list.rowTestId(id))?.getAttribute("aria-selected") === "true");
    function key(el: HTMLElement, init: KeyboardEventInit): void {
      act(() => {
        el.focus();
        el.dispatchEvent(
          new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })
        );
      });
    }
    function click(el: HTMLElement): void {
      act(() => {
        el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
        el.focus();
        el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
    }

    it("ArrowDown / ArrowUp move focus and keep a single selection as it is", async () => {
      await list.render();
      click(row("b"));
      expect(selected()).toEqual(["b"]);
      key(row("b"), { key: "ArrowDown" });
      expect(document.activeElement).toBe(row("c"));
      expect(selected()).toEqual(["b"]);
      key(row("c"), { key: "ArrowDown" });
      key(row("d"), { key: "ArrowUp" });
      expect(document.activeElement).toBe(row("c"));
      expect(selected()).toEqual(["b"]);
    });

    it("ArrowDown after Escape leaves the selection empty", async () => {
      await list.render();
      click(row("b"));
      key(row("b"), { key: "Escape" });
      key(row("b"), { key: "ArrowDown" });
      expect(document.activeElement).toBe(row("c"));
      expect(selected()).toEqual([]);
      expect(byTestId(list.countTestId)).toBeNull();
    });

    it("an arrow onto a folder keeps the selection", async () => {
      await list.render({ withFolder: true });
      click(row("a"));
      key(row("a"), { key: "ArrowUp" });
      expect(document.activeElement).toBe(byTestId(list.folderTestId("f")));
      expect(selected()).toEqual(["a"]);
    });

    it("Shift+ArrowDown after a plain arrow ranges from the selection's anchor", async () => {
      await list.render();
      click(row("a"));
      key(row("a"), { key: "ArrowDown" });
      key(row("b"), { key: "ArrowDown", shiftKey: true });
      expect(document.activeElement).toBe(row("c"));
      expect(selected()).toEqual(["a", "b", "c"]);
    });

    it("Ctrl+Space selects the row the arrows moved to, once nothing is selected", async () => {
      await list.render();
      click(row("a"));
      key(row("a"), { key: "Escape" });
      key(row("a"), { key: "ArrowDown" });
      key(row("b"), { key: " ", ctrlKey: true });
      expect(selected()).toEqual(["b"]);
    });
  }
);
