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

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

const openTabs = vi.fn(() => 3);
vi.mock("@/store/layoutSelectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/store/layoutSelectors")>();
  return {
    ...actual,
    getAllTabsAcrossGroupTrees: () => Array.from({ length: openTabs() }, (_, i) => ({ id: i })),
  };
});

const toastSuccess = vi.fn();
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: { ...actual.toast, success: (...args: unknown[]) => toastSuccess(...args) },
  };
});

import { useAppStore } from "@/store/appStore";
import { setActiveWorkspaceLocal } from "@/services/workspaceSettings";
import { WorkspaceSidebar } from "./WorkspaceSidebar";
import { findActiveWorkspace, updateDropsTabs } from "./activeWorkspace";
import { workspaceRowTooltip } from "./WorkspaceListItem";

const WORKSPACES: WorkspaceSummary[] = [
  { id: "ws-1", name: "sshtest", description: "Lab hosts", connectionCount: 3 },
  { id: "ws-2", name: "Production", connectionCount: 1 },
];

let container: HTMLDivElement;
let root: Root;
const save = vi.fn(() => Promise.resolve());

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function render() {
  act(() => root.render(withTooltip(<WorkspaceSidebar />)));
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
  useAppStore.setState({
    workspaces: WORKSPACES,
    activeWorkspaceName: null,
    saveCurrentAsWorkspace: save,
  });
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
    expect(updateDropsTabs(WORKSPACES[0], 2)).toBe(true);
    expect(updateDropsTabs(WORKSPACES[0], 3)).toBe(false);
    expect(updateDropsTabs(WORKSPACES[0], 5)).toBe(false);
  });

  it("puts the active line first in the row tooltip", () => {
    const active = workspaceRowTooltip(WORKSPACES[0], true);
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
    // Keyboard focus picks it.
    act(() => first.focus());
    expect(first.getAttribute("aria-selected")).toBe("true");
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
    expect(toastSuccess).toHaveBeenCalledWith("Updated workspace “sshtest”");
  });

  it("asks first when the update would drop tabs from the workspace", async () => {
    openTabs.mockReturnValue(1);
    render();
    act(() => q("workspace-update-active-btn")!.click());
    await flush();
    expect(save).not.toHaveBeenCalled();
    const dialog = q("confirm-update-workspace-dialog")!;
    expect(dialog.textContent).toContain("“sshtest” holds 3 tabs, but only 1 is open.");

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

  it("offers Update in the save dialog, next to Save as new", async () => {
    render();
    act(() => q("workspace-save-current-btn")!.click());
    expect(q("save-workspace-update")!.textContent).toBe("Update “sshtest”");
    expect(q("save-workspace-confirm")!.textContent).toBe("Save as new");

    act(() => q("save-workspace-update")!.click());
    await flush();
    expect(save).toHaveBeenCalledWith("sshtest", "all", "Lab hosts", "ws-1");
    expect(q("save-workspace-dialog")).toBeNull();
  });

  it("Update from the save dialog saves the edited description (#6558)", async () => {
    render();
    act(() => q("workspace-save-current-btn")!.click());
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
    render();
    act(() => q("workspace-save-current-btn")!.click());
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

  it("offers Leave workspace right after Launch on the active row only", async () => {
    useAppStore.setState({ activeWorkspaceName: "sshtest" });
    render();
    const items = await openRowMenu("ws-1");
    expect(items.slice(0, 2).map((el) => el.textContent)).toEqual([
      expect.stringContaining("Launch"),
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
