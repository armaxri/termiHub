import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";
import { flushPendingDeletes } from "@/utils/undoableDelete";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { WorkspaceSidebar } from "./WorkspaceSidebar";
import { withTooltip } from "@/test/tooltip";
import {
  chooseMenuItem,
  expectOneRowMenu,
  keyDown,
  openMoreMenu,
  pressOnRow,
  renameField,
  typeIn,
} from "@/test/rowMenuContract";
import type { WorkspaceDefinition, WorkspaceSummary } from "@/types/workspace";
import { IMPORT_WORKSPACES_ANCHOR } from "@/components/Settings/settingsAnchors";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(vi.fn()),
}));

// Stub the native file dialogs and fs so import/export can be driven from tests.
const dialogSave = vi.fn();
const dialogOpen = vi.fn();
vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: (...args: unknown[]) => dialogSave(...args),
  open: (...args: unknown[]) => dialogOpen(...args),
}));

const fsReadTextFile = vi.fn();
vi.mock("@tauri-apps/plugin-fs", () => ({
  readTextFile: (...args: unknown[]) => fsReadTextFile(...args),
}));

const apiSaveExportFile = vi.fn();
vi.mock("@/services/api", async (orig) => ({
  ...(await orig<typeof import("@/services/api")>()),
  saveExportFile: (...args: unknown[]) => apiSaveExportFile(...args),
}));

const apiExportWorkspaces = vi.fn();
const apiImportWorkspaces = vi.fn();
const apiLoadWorkspace = vi.fn(
  (id: string): Promise<WorkspaceDefinition> =>
    Promise.resolve({ id, name: "Dev Setup", tabGroups: [] })
);
vi.mock("@/services/workspaceApi", () => ({
  loadWorkspace: (id: string) => apiLoadWorkspace(id),
  exportWorkspaces: (...args: unknown[]) => apiExportWorkspaces(...args),
  importWorkspaces: (...args: unknown[]) => apiImportWorkspaces(...args),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(),
}));

const toastSuccess = vi.fn();
/** What a successful save resolves to (#8953). */
function saved(name: string, id = "ws-new", skippedTabs: string[] = []) {
  return { id, name, tabCount: 2, skippedTabs };
}
const toastInfo = vi.fn();
const toastError = vi.fn();

// Keep the real UI primitives (Modal/Button/Input) so the SaveWorkspaceDialog
// still renders, but spy on the toast helper to assert save feedback.
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: {
      ...actual.toast,
      success: (...args: unknown[]) => toastSuccess(...args),
      info: (...args: unknown[]) => toastInfo(...args),
      error: (...args: unknown[]) => toastError(...args),
      failure: (f: ToastFailure) => failureTo(toastError, f),
    },
  };
});

import { useAppStore } from "@/store/appStore";
import { useSavedRows } from "@/store/savedRows";
import { seedLayoutState } from "@/test/layoutState";
import type { LeafPanel, TerminalTab } from "@/types/terminal";

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

/** Choose Delete… in the first workspace's row menu. */
function chooseDelete() {
  openMoreMenu(query("workspace-item-ws-1")!);
  chooseMenuItem("workspace-delete-ws-1");
}

/** Open a toolbar's "…" menu, as a pointer press does. */
function openToolbarMenu(trigger: HTMLElement) {
  act(() => {
    trigger.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 })
    );
  });
}

/** Flush a microtask queue turn so awaited promises settle inside act(). */
async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

/** Open the Save dialog, enter a name, and click the confirm button. */
function openDialogAndConfirm(name: string) {
  act(() => query("workspace-save-current-btn")!.click());
  const nameInput = query("save-workspace-name") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(nameInput, name);
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => (query("save-workspace-confirm") as HTMLButtonElement).click());
}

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

const sampleWorkspaces: WorkspaceSummary[] = [
  { id: "ws-1", name: "Dev Setup", description: "Daily dev layout", connectionCount: 3 },
  { id: "ws-2", name: "Production", connectionCount: 1 },
];

describe("WorkspaceSidebar", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    seedOpenTab();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows empty message when no workspaces", () => {
    useAppStore.setState({ workspaces: [] });

    act(() => {
      root.render(withTooltip(<WorkspaceSidebar />));
    });

    expect(query("workspace-empty-message")).not.toBeNull();
    expect(query("workspace-list")).toBeNull();
  });

  it("renders workspace list when workspaces exist", () => {
    useAppStore.setState({ workspaces: sampleWorkspaces });

    act(() => {
      root.render(withTooltip(<WorkspaceSidebar />));
    });

    expect(query("workspace-empty-message")).toBeNull();
    expect(query("workspace-list")).not.toBeNull();
    expect(query("workspace-item-ws-1")).not.toBeNull();
    expect(query("workspace-item-ws-2")).not.toBeNull();
  });

  it("shows workspace names", () => {
    useAppStore.setState({ workspaces: sampleWorkspaces });

    act(() => {
      root.render(withTooltip(<WorkspaceSidebar />));
    });

    expect(query("workspace-name-ws-1")?.textContent).toBe("Dev Setup");
    expect(query("workspace-name-ws-2")?.textContent).toBe("Production");
  });

  it("marks a workspace whose imported tabs still wait for confirmation (#8545)", async () => {
    apiLoadWorkspace.mockImplementation((id: string) =>
      Promise.resolve({
        id,
        name: id,
        tabGroups:
          id === "ws-2"
            ? [
                {
                  name: "Main",
                  layout: { type: "leaf", tabs: [{ pendingInitialCommand: "make deploy" }] },
                },
              ]
            : [],
      })
    );
    useAppStore.setState({ workspaces: sampleWorkspaces });

    act(() => {
      root.render(withTooltip(<WorkspaceSidebar />));
    });
    await vi.waitFor(async () => {
      await flush();
      expect(query("workspace-held-ws-2")).not.toBeNull();
    });
    expect(query("workspace-held-ws-1")).toBeNull();
    expect(query("workspace-held-ws-2")!.getAttribute("aria-label")).toBe(
      "Blocked · 1 imported command or connection waits for your confirmation"
    );
    apiLoadWorkspace.mockImplementation((id: string) =>
      Promise.resolve({ id, name: "Dev Setup", tabGroups: [] })
    );
  });

  it("has a New Workspace button", () => {
    useAppStore.setState({ workspaces: [] });

    act(() => {
      root.render(withTooltip(<WorkspaceSidebar />));
    });

    expect(query("workspace-new-btn")).not.toBeNull();
  });

  it("keeps Launch on the row and the rest in the one row menu (#7908)", () => {
    useAppStore.setState({ workspaces: [sampleWorkspaces[0]] });

    act(() => {
      root.render(withTooltip(<WorkspaceSidebar />));
    });

    expect(query("workspace-launch-ws-1")).not.toBeNull();
    const entries = expectOneRowMenu(query("workspace-item-ws-1")!);
    expect(
      entries.map((e) => e.replace(/(Enter|F2|Delete|Ctrl\+Shift\+[↑↓]|⌘⇧[↑↓])$/, ""))
    ).toEqual([
      "Launch",
      "Open in new window",
      "---",
      "Edit…",
      "Rename",
      "Duplicate",
      "Move to folder",
      "Move up",
      "Move down",
      "---",
      "Delete…",
    ]);
  });

  it("renames in place with F2 (#7908)", async () => {
    const saveWorkspaceToBackend = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ workspaces: [sampleWorkspaces[0]], saveWorkspaceToBackend });
    act(() => {
      root.render(withTooltip(<WorkspaceSidebar />));
    });
    pressOnRow(query("workspace-item-ws-1")!, "F2");
    typeIn(renameField()!, "Renamed");
    keyDown(renameField()!, "Enter");
    await flush();
    await flush();
    expect(saveWorkspaceToBackend).toHaveBeenCalledWith(
      expect.objectContaining({ id: "ws-1", name: "Renamed" })
    );
  });

  // #8955: a name another workspace has, in any case or with spaces around it,
  // is refused in place with the reason; the workspace's own name is not.
  it.each(["Production", "  production  ", "PRODUCTION"])(
    "refuses renaming to the taken name %j (#8955)",
    async (typed) => {
      const saveWorkspaceToBackend = vi.fn().mockResolvedValue(undefined);
      useAppStore.setState({ workspaces: sampleWorkspaces, saveWorkspaceToBackend });
      act(() => {
        root.render(withTooltip(<WorkspaceSidebar />));
      });
      pressOnRow(query("workspace-item-ws-1")!, "F2");
      typeIn(renameField()!, typed);
      keyDown(renameField()!, "Enter");
      await flush();
      await flush();
      expect(saveWorkspaceToBackend).not.toHaveBeenCalled();
      expect(renameField()).not.toBeNull();
      expect(query("inline-rename-error")?.textContent).toContain(
        `A workspace named “${typed.trim()}” already exists.`
      );
    }
  );

  it("accepts the workspace's own name in another case (#8955)", async () => {
    const saveWorkspaceToBackend = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ workspaces: sampleWorkspaces, saveWorkspaceToBackend });
    act(() => {
      root.render(withTooltip(<WorkspaceSidebar />));
    });
    pressOnRow(query("workspace-item-ws-1")!, "F2");
    typeIn(renameField()!, "dev setup");
    keyDown(renameField()!, "Enter");
    await flush();
    await flush();
    expect(query("inline-rename-error")).toBeNull();
    expect(saveWorkspaceToBackend).toHaveBeenCalledWith(
      expect.objectContaining({ id: "ws-1", name: "dev setup" })
    );
  });

  it("deletes with the Delete key through the shared confirmation (#7908)", () => {
    useAppStore.setState({ workspaces: [sampleWorkspaces[0]] });
    act(() => {
      root.render(withTooltip(<WorkspaceSidebar />));
    });
    pressOnRow(query("workspace-item-ws-1")!, "Delete");
    expect(query("confirm-delete-dialog")).not.toBeNull();
  });

  it("keeps the save dialog open and surfaces an error when the save rejects", async () => {
    const saveCurrentAsWorkspace = vi.fn().mockRejectedValue(new Error("disk full"));
    useAppStore.setState({ workspaces: [], saveCurrentAsWorkspace });

    act(() => {
      root.render(withTooltip(<WorkspaceSidebar />));
    });

    openDialogAndConfirm("My Layout");
    await flush();

    expect(saveCurrentAsWorkspace).toHaveBeenCalledWith("My Layout", "all", undefined, undefined);
    // Dialog must stay open so the user does not falsely believe the save succeeded.
    expect(query("save-workspace-dialog")).not.toBeNull();
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("confirms Save as new with a toast while the Workspaces list is not on screen (#8953)", async () => {
    const saveCurrentAsWorkspace = vi.fn().mockResolvedValue(saved("My Layout"));
    useAppStore.setState({ workspaces: [], saveCurrentAsWorkspace, sidebarView: "connections" });

    act(() => {
      root.render(withTooltip(<WorkspaceSidebar />));
    });

    openDialogAndConfirm("My Layout");
    await flush();

    expect(saveCurrentAsWorkspace).toHaveBeenCalledWith("My Layout", "all", undefined, undefined);
    expect(query("save-workspace-dialog")).toBeNull();
    expect(toastSuccess).toHaveBeenCalledWith(
      "Saved workspace “My Layout” · 2 tabs",
      expect.objectContaining({ link: expect.objectContaining({ label: "Show" }) })
    );
    expect(toastError).not.toHaveBeenCalled();
  });

  it("confirms Save as new with the row mark alone while the Workspaces list shows (#8953)", async () => {
    const saveCurrentAsWorkspace = vi.fn().mockResolvedValue(saved("My Layout"));
    useAppStore.setState({ workspaces: [], saveCurrentAsWorkspace, sidebarView: "workspaces" });

    act(() => {
      root.render(withTooltip(<WorkspaceSidebar />));
    });

    openDialogAndConfirm("My Layout");
    await flush();

    expect(useSavedRows.getState().saved.workspaces?.id).toBe("ws-new");
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("names the Settings tab the save left out (#8953)", async () => {
    const saveCurrentAsWorkspace = vi
      .fn()
      .mockResolvedValue(saved("My Layout", "ws-new", ["Settings"]));
    useAppStore.setState({ workspaces: [], saveCurrentAsWorkspace, sidebarView: "workspaces" });

    act(() => {
      root.render(withTooltip(<WorkspaceSidebar />));
    });

    openDialogAndConfirm("My Layout");
    await flush();

    expect(toastSuccess).toHaveBeenCalledWith(
      "Saved workspace “My Layout” · 2 tabs",
      expect.objectContaining({ description: "“Settings” isn't saved in workspaces" })
    );
  });

  it("prompts to overwrite instead of saving when the name collides with an existing workspace", async () => {
    const saveCurrentAsWorkspace = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ workspaces: sampleWorkspaces, saveCurrentAsWorkspace });

    act(() => {
      root.render(withTooltip(<WorkspaceSidebar />));
    });

    openDialogAndConfirm("Dev Setup");
    await flush();

    // The overwrite prompt appears; nothing has been persisted yet.
    expect(query("confirm-overwrite-workspace-dialog")).not.toBeNull();
    expect(saveCurrentAsWorkspace).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  // #9802: the taken name warns while typing, by the same rule as the Overwrite check.
  it("warns under Name before Save while the name is an existing workspace's", () => {
    useAppStore.setState({ workspaces: sampleWorkspaces });

    act(() => {
      root.render(withTooltip(<WorkspaceSidebar />));
    });

    act(() => query("workspace-save-current-btn")!.click());
    const nameInput = query("save-workspace-name") as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    act(() => {
      setter.call(nameInput, "  dev setup ");
      nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(query("save-workspace-name-taken")?.textContent).toBe(
      "A workspace named “dev setup” exists. Saving will ask to replace it."
    );
  });

  it("detects the collision case-insensitively", async () => {
    const saveCurrentAsWorkspace = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ workspaces: sampleWorkspaces, saveCurrentAsWorkspace });

    act(() => {
      root.render(withTooltip(<WorkspaceSidebar />));
    });

    openDialogAndConfirm("  dev setup  ");
    await flush();

    expect(query("confirm-overwrite-workspace-dialog")).not.toBeNull();
    expect(saveCurrentAsWorkspace).not.toHaveBeenCalled();
  });

  it("overwrites the existing workspace by id when the user confirms the prompt", async () => {
    const saveCurrentAsWorkspace = vi.fn().mockResolvedValue(saved("Dev Setup", "ws-1"));
    useAppStore.setState({
      workspaces: sampleWorkspaces,
      saveCurrentAsWorkspace,
      sidebarView: "workspaces",
    });

    act(() => {
      root.render(withTooltip(<WorkspaceSidebar />));
    });

    openDialogAndConfirm("Dev Setup");
    await flush();

    act(() => (query("confirm-overwrite-workspace-confirm") as HTMLButtonElement).click());
    await flush();

    // Reuses the existing workspace's id (ws-1) — a true update, not a duplicate.
    expect(saveCurrentAsWorkspace).toHaveBeenCalledWith("Dev Setup", "all", undefined, "ws-1");
    expect(query("confirm-overwrite-workspace-dialog")).toBeNull();
    expect(query("save-workspace-dialog")).toBeNull();
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("keeps the save dialog open and saves nothing when the overwrite prompt is cancelled", async () => {
    const saveCurrentAsWorkspace = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ workspaces: sampleWorkspaces, saveCurrentAsWorkspace });

    act(() => {
      root.render(withTooltip(<WorkspaceSidebar />));
    });

    openDialogAndConfirm("Dev Setup");
    await flush();

    act(() => (query("confirm-overwrite-workspace-cancel") as HTMLButtonElement).click());
    await flush();

    expect(saveCurrentAsWorkspace).not.toHaveBeenCalled();
    expect(query("confirm-overwrite-workspace-dialog")).toBeNull();
    // The save dialog stays open so the user can rename and create a distinct workspace.
    expect(query("save-workspace-dialog")).not.toBeNull();
  });

  it("asks for confirmation before deleting and does not delete on click alone", () => {
    const deleteWorkspaceFromBackend = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ workspaces: [sampleWorkspaces[0]], deleteWorkspaceFromBackend });

    act(() => {
      root.render(withTooltip(<WorkspaceSidebar />));
    });

    // No confirm dialog before the delete button is pressed.
    expect(query("confirm-delete-dialog")).toBeNull();

    chooseDelete();

    // Confirm dialog appears; the backend delete has NOT been called yet.
    expect(query("confirm-delete-dialog")).not.toBeNull();
    expect(deleteWorkspaceFromBackend).not.toHaveBeenCalled();
  });

  it("hides the workspace with an Undo toast and deletes it once the window ends (#7909)", async () => {
    const deleteWorkspaceFromBackend = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ workspaces: [sampleWorkspaces[0]], deleteWorkspaceFromBackend });

    act(() => {
      root.render(withTooltip(<WorkspaceSidebar />));
    });

    chooseDelete();
    expect(query("confirm-delete-dialog")!.textContent).toContain(
      `Delete workspace “${sampleWorkspaces[0].name}”?`
    );
    act(() => (query("confirm-delete-confirm") as HTMLButtonElement).click());

    expect(query("workspace-item-ws-1")).toBeNull();
    expect(query("confirm-delete-dialog")).toBeNull();
    expect(toastInfo).toHaveBeenCalledWith(
      `Deleted workspace “${sampleWorkspaces[0].name}”`,
      expect.objectContaining({ testId: "workspace-delete-undo-toast" })
    );
    expect(deleteWorkspaceFromBackend).not.toHaveBeenCalled();
    await act(() => flushPendingDeletes());
    expect(deleteWorkspaceFromBackend).toHaveBeenCalledWith("ws-1");
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("Undo restores a deleted workspace and never deletes it (#7909)", async () => {
    const deleteWorkspaceFromBackend = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ workspaces: [sampleWorkspaces[0]], deleteWorkspaceFromBackend });
    act(() => {
      root.render(withTooltip(<WorkspaceSidebar />));
    });

    chooseDelete();
    act(() => (query("confirm-delete-confirm") as HTMLButtonElement).click());
    const [, opts] = toastInfo.mock.calls[toastInfo.mock.calls.length - 1] as [
      string,
      { action: { onClick(): void } },
    ];
    act(() => opts.action.onClick());

    expect(query("workspace-item-ws-1")).not.toBeNull();
    await act(() => flushPendingDeletes());
    expect(deleteWorkspaceFromBackend).not.toHaveBeenCalled();
  });

  it("does not remove the workspace and surfaces an error when the backend delete rejects", async () => {
    const deleteWorkspaceFromBackend = vi.fn().mockRejectedValue(new Error("lock poisoned"));
    useAppStore.setState({ workspaces: [sampleWorkspaces[0]], deleteWorkspaceFromBackend });

    act(() => {
      root.render(withTooltip(<WorkspaceSidebar />));
    });

    chooseDelete();
    act(() => (query("confirm-delete-confirm") as HTMLButtonElement).click());
    await act(() => flushPendingDeletes());
    await flush();

    expect(deleteWorkspaceFromBackend).toHaveBeenCalledWith("ws-1");
    // The item must remain visible — a failed delete must not silently vanish.
    expect(query("workspace-item-ws-1")).not.toBeNull();
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("links to Settings ▸ Import & migration from its '…' (#8178)", () => {
    const openSettingsTab = vi.fn();
    useAppStore.setState({ workspaces: sampleWorkspaces, openSettingsTab });
    act(() => {
      root.render(withTooltip(<WorkspaceSidebar />));
    });
    // No export or import button in the toolbar any more.
    expect(query("workspace-export-btn")).toBeNull();
    expect(query("workspace-import-btn")).toBeNull();
    openToolbarMenu(query("workspace-toolbar-overflow")!);
    const items = document.querySelectorAll('[role="menuitem"]');
    const entry = query("workspace-import-export-btn");
    expect(entry?.textContent).toBe("Import or export…");
    expect(items[items.length - 1]).toBe(entry);
    act(() => entry!.click());
    expect(openSettingsTab).toHaveBeenCalledWith({
      category: "import",
      section: IMPORT_WORKSPACES_ANCHOR,
    });
  });
});
