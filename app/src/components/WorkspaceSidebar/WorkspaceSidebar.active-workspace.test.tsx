/**
 * The active workspace (#6523): its sidebar row is marked, and saving offers
 * "Update <name>" beside "Save as new" so a changed layout goes back into it
 * instead of piling up near-duplicates.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import type { WorkspaceSummary } from "@/types/workspace";
import type { LeafPanel, TerminalTab } from "@/types/terminal";

function terminalTab(i: number): TerminalTab {
  return { id: `t${i}`, title: `Terminal ${i}`, contentType: "terminal" } as TerminalTab;
}

function settingsTab(i: number): TerminalTab {
  return { id: `s${i}`, title: "Settings", contentType: "settings" } as TerminalTab;
}

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

const openTabs = vi.fn(() => 3);
// Open Settings tabs beside the terminals: never saved in a workspace (#8953).
const openSettingsTabs = vi.fn(() => 0);
vi.mock("@/store/layoutSelectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/store/layoutSelectors")>();
  return {
    ...actual,
    getAllTabsAcrossGroupTrees: () => [
      ...Array.from({ length: openTabs() }, (_, i) => terminalTab(i)),
      ...Array.from({ length: openSettingsTabs() }, (_, i) => settingsTab(i)),
    ],
  };
});

const toastSuccess = vi.fn();
const toastInfo = vi.fn();
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: {
      ...actual.toast,
      success: (...args: unknown[]) => toastSuccess(...args),
      info: (...args: unknown[]) => toastInfo(...args),
    },
  };
});

import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import type { WorkspaceDefinition } from "@/types/workspace";
import { useSaveCurrentWorkspace } from "./useSaveCurrentWorkspace";
import { setActiveWorkspaceLocal } from "@/services/workspaceSettings";
import { WorkspaceSidebar } from "./WorkspaceSidebar";
import { findActiveWorkspace, updateDropsTabs } from "./activeWorkspace";
import { workspaceRowTooltip } from "./WorkspaceListItem";
import { seedLayoutState } from "@/test/layoutState";

/**
 * One open tab, so "Save current layout" has a layout to save: it is disabled
 * in an empty window (#9152).
 */
function seedOpenTab() {
  const tab = {
    id: "open-1",
    sessionId: null,
    title: "Terminal",
    connectionType: "local",
    contentType: "terminal",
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

const WORKSPACES: WorkspaceSummary[] = [
  { id: "ws-1", name: "sshtest", description: "Lab hosts", connectionCount: 3 },
  { id: "ws-2", name: "Production", connectionCount: 1 },
];

let container: HTMLDivElement;
let root: Root;
const save = vi.fn((name: string, _scope: string, _desc?: string, id?: string) =>
  Promise.resolve({ id: id ?? "ws-new", name, tabCount: 3, skippedTabs: [] as string[] })
);

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function render() {
  act(() => root.render(withTooltip(<WorkspaceSidebar />)));
}

/**
 * The combined save dialog, as the launch confirm's "Save layout first…"
 * opens it: it offers Update beside Save as new.
 */
function CombinedSaveHarness() {
  const flow = useSaveCurrentWorkspace();
  return (
    <>
      <button data-testid="open-combined" onClick={() => flow.openSaveDialog("new-or-update")} />
      {flow.dialogs}
    </>
  );
}

function renderCombined() {
  act(() => root.render(withTooltip(<CombinedSaveHarness />)));
  act(() => q("open-combined")!.click());
}

/** The stored definition of "sshtest" before an update replaces it. */
const PREVIOUS: WorkspaceDefinition = {
  id: "ws-1",
  name: "sshtest",
  description: "Lab hosts",
  tabGroups: [],
};

/** The undo toast an update raised: its message and options. */
function updatedToast(): [string, { action: { onClick: () => void }; link?: unknown }] {
  const call = toastInfo.mock.calls.find(
    (c) => (c[1] as { testId?: string } | undefined)?.testId === "workspace-updated-toast"
  );
  expect(call).toBeDefined();
  return call as unknown as [string, { action: { onClick: () => void }; link?: unknown }];
}

async function flush() {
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
  openTabs.mockReturnValue(3);
  openSettingsTabs.mockReturnValue(0);
  vi.mocked(invoke).mockImplementation(async (cmd: string) => {
    if (cmd === "load_workspace") return PREVIOUS;
    if (cmd === "get_workspaces") return WORKSPACES;
    return undefined;
  });
  useAppStore.setState({
    sidebarView: "connections",
    workspaces: WORKSPACES,
    activeWorkspaceName: null,
    saveCurrentAsWorkspace: save,
  });
  seedOpenTab();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  act(() => setActiveWorkspaceLocal(null));
});

describe("findActiveWorkspace", () => {
  it("prefers the backend's active id, then the store's name", () => {
    expect(findActiveWorkspace(WORKSPACES, "ws-2", "sshtest")?.id).toBe("ws-2");
    expect(findActiveWorkspace(WORKSPACES, null, "sshtest")?.id).toBe("ws-1");
    expect(findActiveWorkspace(WORKSPACES, "gone", "sshtest")?.id).toBe("ws-1");
    expect(findActiveWorkspace(WORKSPACES, null, null)).toBeNull();
    expect(findActiveWorkspace(WORKSPACES, null, "other")).toBeNull();
  });

  it("says an update drops tabs only when fewer are open than saved", () => {
    const terminals = (n: number) => Array.from({ length: n }, (_, i) => terminalTab(i));
    expect(updateDropsTabs(WORKSPACES[0], terminals(2))).toBe(true);
    expect(updateDropsTabs(WORKSPACES[0], terminals(3))).toBe(false);
    expect(updateDropsTabs(WORKSPACES[0], terminals(5))).toBe(false);
  });

  it("counts only the open tabs a workspace saves (#8953)", () => {
    // 2 terminals + a Settings tab: 3 open, but only 2 would be saved.
    expect(updateDropsTabs(WORKSPACES[0], [terminalTab(0), terminalTab(1), settingsTab(0)])).toBe(
      true
    );
  });

  it("puts the active line first in the row tooltip", () => {
    const active = workspaceRowTooltip(WORKSPACES[0], { active: true });
    expect(active[0]).toBe("Active: the open tabs come from this workspace");
    expect(active[active.length - 1]).toBe("Opens 3 tabs");
    expect(workspaceRowTooltip(WORKSPACES[0])).toEqual(active.slice(1));
  });
});

describe("WorkspaceSidebar — active workspace marker (#6523)", () => {
  it("marks no row and offers only a plain save while no workspace is active", () => {
    render();
    expect(q("workspace-item-ws-1")!.getAttribute("aria-current")).toBeNull();
    expect(q("workspace-active-ws-1")).toBeNull();
    expect(q("workspace-update-active-btn")).toBeNull();
    expect(q("workspace-save-current-btn")!.textContent).toContain("Save current");
  });

  it("marks the row of the active workspace by name", () => {
    useAppStore.setState({ activeWorkspaceName: "sshtest" });
    render();
    const row = q("workspace-item-ws-1")!;
    expect(row.getAttribute("aria-current")).toBe("true");
    expect(q("workspace-active-ws-1")!.textContent).toBe("Active");
    expect(q("workspace-item-ws-2")!.getAttribute("aria-current")).toBeNull();
    expect(q("workspace-active-ws-2")).toBeNull();
  });

  it("at rest highlights only the active workspace: the Tab entry row is not selected (#8143)", () => {
    useAppStore.setState({ activeWorkspaceName: "Production" });
    render();
    const first = q("workspace-item-ws-1")!;
    expect(first.tabIndex).toBe(0);
    expect(document.querySelectorAll(".ui-row--selected, [aria-selected=true]")).toHaveLength(0);
    expect(q("workspace-item-ws-2")!.getAttribute("aria-current")).toBe("true");
    // Keyboard focus alone selects nothing, as in Connections (#10009).
    act(() => first.focus());
    expect(first.getAttribute("aria-selected")).toBe("false");
  });

  it("follows the backend's active workspace id", () => {
    render();
    act(() => setActiveWorkspaceLocal({ id: "ws-2", name: "Production" }));
    expect(q("workspace-item-ws-2")!.getAttribute("aria-current")).toBe("true");
    expect(q("workspace-item-ws-1")!.getAttribute("aria-current")).toBeNull();
  });

  it("clears the marker when no workspace is active any more", () => {
    useAppStore.setState({ activeWorkspaceName: "sshtest" });
    render();
    act(() => useAppStore.setState({ activeWorkspaceName: null }));
    expect(q("workspace-item-ws-1")!.getAttribute("aria-current")).toBeNull();
    expect(q("workspace-update-active-btn")).toBeNull();
  });
});

describe("WorkspaceSidebar — Update <name> (#6523)", () => {
  beforeEach(() => {
    useAppStore.setState({ activeWorkspaceName: "sshtest" });
  });

  it("offers Update beside Save as new in the toolbar", () => {
    render();
    const update = q("workspace-update-active-btn")!;
    expect(update.getAttribute("aria-label") ?? update.textContent).toMatch(/Update|sshtest/);
    expect(q("workspace-save-current-btn")!.textContent).toContain("Save as new");
  });

  it("saves back into the active workspace, keeping its id and description", async () => {
    render();
    act(() => q("workspace-update-active-btn")!.click());
    await flush();
    expect(save).toHaveBeenCalledWith("sshtest", "all", "Lab hosts", "ws-1");
    expect(q("confirm-update-workspace-dialog")).toBeNull();
    // The Workspaces list is not on screen: the update's Undo toast links to it.
    const [message, opts] = updatedToast();
    expect(message).toBe("Updated workspace “sshtest” · 3 tabs");
    expect(opts.link).toEqual(expect.objectContaining({ label: "Show" }));
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("offers Undo, which stores the previous definition again (#9417)", async () => {
    render();
    act(() => q("workspace-update-active-btn")!.click());
    await flush();
    expect(invoke).toHaveBeenCalledWith("load_workspace", { workspaceId: "ws-1" });
    expect(invoke).not.toHaveBeenCalledWith("save_workspace", expect.anything());

    const [, opts] = updatedToast();
    await act(async () => {
      opts.action.onClick();
      await Promise.resolve();
    });
    await flush();
    expect(invoke).toHaveBeenCalledWith("save_workspace", { definition: PREVIOUS });
  });

  it("shows the Undo toast even while the Workspaces list is on screen (#9417)", async () => {
    useAppStore.setState({ sidebarView: "workspaces" });
    render();
    act(() => q("workspace-update-active-btn")!.click());
    await flush();
    const [message, opts] = updatedToast();
    expect(message).toBe("Updated workspace “sshtest” · 3 tabs");
    expect(opts.link).toBeUndefined();
  });

  it("saves a new workspace without Undo", async () => {
    render();
    act(() => q("workspace-save-current-btn")!.click());
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const name = q("save-workspace-name") as HTMLInputElement;
    act(() => {
      setter.call(name, "Copy");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => q("save-workspace-confirm")!.click());
    await flush();
    expect(save).toHaveBeenCalledWith("Copy", "all", undefined, undefined);
    const undoOffered = toastInfo.mock.calls.some(
      (c) => (c[1] as { testId?: string } | undefined)?.testId === "workspace-updated-toast"
    );
    expect(undoOffered).toBe(false);
  });

  it("asks first when a Settings tab stands in for a dropped tab (#8953)", async () => {
    openTabs.mockReturnValue(2);
    openSettingsTabs.mockReturnValue(1);
    render();
    act(() => q("workspace-update-active-btn")!.click());
    await flush();
    expect(save).not.toHaveBeenCalled();
    expect(q("confirm-update-workspace-dialog")!.textContent).toContain(
      "“sshtest” holds 3 tabs, but only 2 of the open tabs are saved in a workspace."
    );
  });

  it("asks first when the update would drop tabs from the workspace", async () => {
    openTabs.mockReturnValue(1);
    render();
    act(() => q("workspace-update-active-btn")!.click());
    await flush();
    expect(save).not.toHaveBeenCalled();
    const dialog = q("confirm-update-workspace-dialog")!;
    expect(dialog.textContent).toContain(
      "“sshtest” holds 3 tabs, but only 1 of the open tabs is saved in a workspace."
    );

    act(() => q("confirm-update-workspace-confirm")!.click());
    await flush();
    expect(save).toHaveBeenCalledWith("sshtest", "all", "Lab hosts", "ws-1");
  });

  it("drops nothing when the confirmation is cancelled", async () => {
    openTabs.mockReturnValue(0);
    render();
    act(() => q("workspace-update-active-btn")!.click());
    await flush();
    act(() => q("confirm-update-workspace-cancel")!.click());
    await flush();
    expect(save).not.toHaveBeenCalled();
    expect(q("confirm-update-workspace-dialog")).toBeNull();
  });

  it("Save as new opens a save-as-new dialog: no Update, empty description (#9417)", () => {
    render();
    act(() => q("workspace-save-current-btn")!.click());
    expect(q("save-workspace-dialog")!.textContent).toContain("Save as new workspace");
    expect(q("save-workspace-update")).toBeNull();
    expect((q("save-workspace-description") as HTMLInputElement).value).toBe("");
    expect(q("save-workspace-confirm")!.textContent).toBe("Save");
  });

  it("offers Update in the combined save dialog, next to Save as new", async () => {
    renderCombined();
    expect(q("save-workspace-update")!.textContent).toBe("Update “sshtest”");
    expect(q("save-workspace-confirm")!.textContent).toBe("Save as new");

    act(() => q("save-workspace-update")!.click());
    await flush();
    expect(save).toHaveBeenCalledWith("sshtest", "all", "Lab hosts", "ws-1");
    expect(q("save-workspace-dialog")).toBeNull();
  });

  it("Update from the save dialog saves the edited description (#6558)", async () => {
    renderCombined();
    const desc = q("save-workspace-description") as HTMLInputElement;
    expect(desc.value).toBe("Lab hosts");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(desc, "Lab and staging hosts");
      desc.dispatchEvent(new Event("input", { bubbles: true }));
    });

    act(() => q("save-workspace-update")!.click());
    await flush();
    expect(save).toHaveBeenCalledWith("sshtest", "all", "Lab and staging hosts", "ws-1");
  });

  it("keeps the edited description through the drop-tabs confirmation (#6558)", async () => {
    openTabs.mockReturnValue(1);
    renderCombined();
    const desc = q("save-workspace-description") as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(desc, "Edited");
      desc.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => q("save-workspace-update")!.click());
    await flush();
    expect(save).not.toHaveBeenCalled();

    act(() => q("confirm-update-workspace-confirm")!.click());
    await flush();
    expect(save).toHaveBeenCalledWith("sshtest", "all", "Edited", "ws-1");
  });
});

describe("WorkspaceSidebar — Leave workspace (#8543)", () => {
  async function openRowMenu(id: string): Promise<HTMLElement[]> {
    await act(async () => {
      q(`workspace-item-${id}`)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    await flush();
    return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  }

  it("offers Leave workspace after the active row's own actions only", async () => {
    useAppStore.setState({ activeWorkspaceName: "sshtest" });
    render();
    const items = await openRowMenu("ws-1");
    // The active row shows its tabs instead of launching again (#9152); its
    // saved layout is not known here, so it offers Revert to saved… too.
    expect(items.slice(0, 4).map((el) => el.textContent)).toEqual([
      expect.stringContaining("Show tabs"),
      "Open in new window",
      "Revert to saved…",
      "Leave workspace",
    ]);
    expect(q("workspace-menu-leave-ws-1")).not.toBeNull();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await flush();

    await openRowMenu("ws-2");
    expect(q("workspace-menu-leave-ws-2")).toBeNull();
  });

  it("leaves the workspace from the row menu", async () => {
    const leaveWorkspace = vi.fn(() => Promise.resolve());
    useAppStore.setState({ activeWorkspaceName: "sshtest", leaveWorkspace });
    render();
    await openRowMenu("ws-1");
    await act(async () => q("workspace-menu-leave-ws-1")!.click());
    expect(leaveWorkspace).toHaveBeenCalledTimes(1);
  });
});
