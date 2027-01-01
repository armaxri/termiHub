/**
 * Workspace folders (#9419): Workspaces was the one curated list without
 * folders. It gets them through the one folder tree, as Automations and
 * Services have them: "…" ▸ New folder, inline rename (F2), the remembered
 * collapse state, the folder keys, Move to folder in the row menu, Delete
 * through the shared confirm and Undo, Collapse / Expand all, a search that
 * shows matches inside their folders, and the "contains the active" cue.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { moveToFolderByKeys } from "@/test/menuMove";
import { withTooltip } from "@/test/tooltip";
import { installResizeObserverMock, type ResizeObserverMock } from "@/test/resizeObserver";
import { chooseMenuItem, expectOneRowMenu, openMoreMenu } from "@/test/rowMenuContract";
import { expectFieldKeepsListKeys } from "@/test/folderInputKeys";
import type { ListFolder } from "@/types/generated/ListFolder";
import type { WorkspaceSummary } from "@/types/workspace";
import type { LeafPanel, TerminalTab } from "@/types/terminal";
import { seedLayoutState } from "@/test/layoutState";

const invoke = vi.fn((..._args: unknown[]) => Promise.resolve([] as unknown));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));
const toastInfo = vi.fn();
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: { ...actual.toast, info: (...args: unknown[]) => toastInfo(...args) },
  };
});

import { useAppStore } from "@/store/appStore";
import { flushPendingDeletes } from "@/utils/undoableDelete";
import { WorkspaceSidebar } from "./WorkspaceSidebar";

const workspace = (id: string, name: string, folderId?: string): WorkspaceSummary => ({
  id,
  name,
  connectionCount: 1,
  ...(folderId ? { folderId } : {}),
});
const folder = (id: string, name: string, parentId: string | null = null): ListFolder => ({
  id,
  name,
  parentId,
  isExpanded: true,
});

/** One open tab, so the open layout can be saved (#9152). */
function seedOpenTab(): void {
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

let container: HTMLDivElement;
let root: Root;
let ro: ResizeObserverMock;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const rows = () =>
  Array.from(document.querySelectorAll('[role="tree"] [role="treeitem"]')).map((el) =>
    el
      .getAttribute("data-testid")!
      .replace("workspace-item-", "")
      .replace("workspace-folder-toggle-", "folder:")
  );
const calls = (command: string) =>
  invoke.mock.calls.filter(([cmd]) => cmd === command).map(([, args]) => args);

async function render(
  workspaces: WorkspaceSummary[] = [
    workspace("a", "acme-prod", "acme"),
    workspace("b", "beta-prod"),
    workspace("c", "home"),
  ],
  folders: ListFolder[] = [folder("acme", "Acme")]
): Promise<void> {
  useAppStore.setState({ workspaces, workspaceFolders: folders });
  await act(async () => root.render(withTooltip(<WorkspaceSidebar />)));
  await flushAsync();
}

function key(el: HTMLElement, init: KeyboardEventInit): void {
  act(() => {
    el.focus();
    el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
  });
}

function contextMenu(testId: string): void {
  act(() => q(testId)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })));
}

function openMenu(testId: string): void {
  const trigger = q(testId)!;
  act(() => {
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    trigger.click();
  });
}

function typeInto(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  ro = installResizeObserverMock();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  invoke.mockClear();
  toastInfo.mockClear();
  useAppStore.setState(useAppStore.getInitialState());
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  ro.restore();
});

describe("workspace folders (#9419)", () => {
  it("shows folders first, with their workspaces inside, as the other lists' folders", async () => {
    await render();
    expect(rows()).toEqual(["folder:acme", "a", "b", "c"]);
    const folderRow = q("workspace-folder-toggle-acme")!;
    expect(folderRow.className).toContain("connection-tree__folder");
    expect(folderRow.getAttribute("aria-expanded")).toBe("true");
    expect(q("workspace-item-a")!.getAttribute("aria-level")).toBe("2");
    expect(q("workspace-item-b")!.getAttribute("aria-level")).toBe("1");
  });

  it("collapses a folder on click and remembers it", async () => {
    await render();
    act(() => q("workspace-folder-toggle-acme")!.click());
    await flushAsync();
    expect(rows()).toEqual(["folder:acme", "b", "c"]);
    expect(q("workspace-folder-toggle-acme-count")!.textContent).toBe("1");
    expect(calls("save_workspace_folders")).toEqual([
      { folders: [{ ...folder("acme", "Acme"), isExpanded: false }] },
    ]);
  });

  it("closes and opens a folder with ArrowLeft / ArrowRight, and goes up from a row", async () => {
    await render();
    key(q("workspace-item-a")!, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(q("workspace-folder-toggle-acme"));
    key(q("workspace-folder-toggle-acme")!, { key: "ArrowLeft" });
    await flushAsync();
    expect(rows()).toEqual(["folder:acme", "b", "c"]);
    key(q("workspace-folder-toggle-acme")!, { key: "ArrowRight" });
    await flushAsync();
    expect(rows()).toEqual(["folder:acme", "a", "b", "c"]);
  });

  it("creates a folder from the toolbar's '…' ▸ New folder", async () => {
    await render();
    openMenu("workspace-toolbar-overflow");
    act(() => q("workspace-new-folder")!.click());
    await flushAsync();
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Folder name"]')!;
    typeInto(input, "Beta");
    key(input, { key: "Enter" });
    await flushAsync();
    const saved = calls("save_workspace_folders").slice(-1)[0] as { folders: ListFolder[] };
    expect(saved.folders.map((f) => f.name)).toEqual(["Acme", "Beta"]);
  });

  it("keeps every key typed into the new folder's name in the field (#9720)", async () => {
    await render();
    openMenu("workspace-toolbar-overflow");
    act(() => q("workspace-new-folder")!.click());
    await flushAsync();
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Folder name"]')!;
    // "b" and "h" start "beta-prod" and "home": the list's type-ahead would jump there.
    expectFieldKeepsListKeys(input, ["b", "h"]);
    typeInto(input, "beta-folder");
    key(input, { key: "Enter" });
    await flushAsync();
    const saved = calls("save_workspace_folders").slice(-1)[0] as { folders: ListFolder[] };
    expect(saved.folders.map((f) => f.name)).toEqual(["Acme", "beta-folder"]);
  });

  it("refuses a second folder of the same name", async () => {
    await render();
    openMenu("workspace-toolbar-overflow");
    act(() => q("workspace-new-folder")!.click());
    await flushAsync();
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Folder name"]')!;
    typeInto(input, "Acme");
    key(input, { key: "Enter" });
    expect(calls("save_workspace_folders")).toEqual([]);
    expect(document.body.textContent).toContain("“Acme” already exists here.");
  });

  it("renames a folder in place with F2", async () => {
    await render();
    key(q("workspace-folder-toggle-acme")!, { key: "F2" });
    await flushAsync();
    const input = document.querySelector<HTMLInputElement>(
      'input[aria-label="Rename folder Acme"]'
    )!;
    typeInto(input, "Acme Corp");
    key(input, { key: "Enter" });
    await flushAsync();
    expect(calls("save_workspace_folders")).toEqual([
      { folders: [{ ...folder("acme", "Acme Corp") }] },
    ]);
  });

  it("moves a workspace into a folder from the row menu's Move to folder ▸", async () => {
    await render();
    contextMenu("workspace-item-b");
    act(() => q("workspace-menu-move-folder-b")!.click());
    act(() =>
      q("workspace-menu-move-folder-b")!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })
      )
    );
    act(() => q("workspace-menu-move-folder-b-acme")!.click());
    await flushAsync();
    expect(calls("move_workspaces_to_folder")).toEqual([{ workspaceIds: ["b"], folderId: "acme" }]);
    expect(rows()).toEqual(["folder:acme", "a", "b", "c"]);
    expect(q("workspace-item-b")!.getAttribute("aria-level")).toBe("2");
  });

  it("deletes a folder through the shared confirm, keeps its workspaces, and Undo brings it back", async () => {
    await render();
    contextMenu("workspace-folder-toggle-acme");
    act(() => q("context-folder-delete")!.click());
    const dialog = q("confirm-delete-dialog")!.textContent ?? "";
    expect(dialog).toContain("Delete folder “Acme”?");
    expect(dialog).toContain("Its 1 workspace will move to the top level.");
    act(() => q("confirm-delete-confirm")!.click());
    expect(rows()).toEqual(["a", "b", "c"]);
    const [, opts] = toastInfo.mock.calls[0] as [string, { action: { onClick: () => void } }];
    act(() => opts.action.onClick());
    expect(rows()).toEqual(["folder:acme", "a", "b", "c"]);
    await act(() => flushPendingDeletes());
    expect(calls("delete_workspace_folder")).toEqual([]);
  });

  it("stores a folder delete, from the Delete key, once the Undo window ends", async () => {
    await render();
    key(q("workspace-folder-toggle-acme")!, { key: "Delete" });
    act(() => q("confirm-delete-confirm")!.click());
    await act(() => flushPendingDeletes());
    expect(calls("delete_workspace_folder")).toEqual([{ folderId: "acme" }]);
  });

  it("collapses every folder from the toolbar's '…'", async () => {
    await render(undefined, [folder("acme", "Acme"), folder("prod", "Prod", "acme")]);
    openMenu("workspace-toolbar-overflow");
    act(() => q("workspace-list-collapse-all")!.click());
    await flushAsync();
    expect(rows()).toEqual(["folder:acme", "b", "c"]);
    const saved = calls("save_workspace_folders").slice(-1)[0] as { folders: ListFolder[] };
    expect(saved.folders.every((f) => !f.isExpanded)).toBe(true);
  });

  it("leaves Collapse / Expand all out of the '…' while there are no folders (#9894)", async () => {
    await render(undefined, []);
    openMenu("workspace-toolbar-overflow");
    expect(q("workspace-list-collapse-all")).toBeNull();
    expect(q("workspace-list-expand-all")).toBeNull();
    expect(q("workspace-new-folder")).not.toBeNull();
    expect(q("workspace-list-sort-by-name")).not.toBeNull();
  });

  it("shows a match inside a closed folder while searching, the folder open", async () => {
    await render(undefined, [{ ...folder("acme", "Acme"), isExpanded: false }]);
    expect(rows()).toEqual(["folder:acme", "b", "c"]);
    typeInto(q("workspace-search") as HTMLInputElement, "acme-p");
    expect(rows()).toEqual(["folder:acme", "a"]);
    expect(calls("save_workspace_folders")).toEqual([]);
  });

  it("moves a folder among its siblings with Ctrl+Shift+ArrowDown", async () => {
    await render(undefined, [folder("acme", "Acme"), folder("beta", "Beta")]);
    key(q("workspace-folder-toggle-acme")!, { key: "ArrowDown", ctrlKey: true, shiftKey: true });
    await flushAsync();
    expect(rows().slice(0, 2)).toEqual(["folder:beta", "folder:acme"]);
    expect(document.activeElement).toBe(q("workspace-folder-toggle-acme"));
  });

  it("an empty folder says how to fill it", async () => {
    await render([workspace("b", "beta-prod")]);
    expect(q("folder-empty-hint-acme")!.textContent).toContain("Empty — drag workspaces here");
  });

  it("a folder opens the shared folder menu", async () => {
    seedOpenTab();
    await render();
    const entries = expectOneRowMenu(q("workspace-folder-toggle-acme")!).map((e) =>
      e.replace(/(F2|Delete)$/, "")
    );
    expect(entries.slice(0, 4)).toEqual([
      "Save current layout here",
      "New subfolder",
      "Rename",
      "Sort by name",
    ]);
    expect(entries[entries.length - 1]).toBe("Delete folder…");
  });

  it("saves the open layout as a new workspace inside the folder from its menu (#9823)", async () => {
    const save = vi.fn(() =>
      Promise.resolve({ id: "ws-new", name: "Lab", tabCount: 0, skippedTabs: [] })
    );
    const moveItemsToFolder = vi.fn();
    useAppStore.setState({
      saveCurrentAsWorkspace: save,
      workspaceFolderActions: {
        ...useAppStore.getState().workspaceFolderActions,
        moveItemsToFolder,
      },
    });
    seedOpenTab();
    await render();
    openMoreMenu(q("workspace-folder-toggle-acme")!);
    chooseMenuItem("context-folder-save-layout-here");
    await flushAsync();
    // A new workspace only: there is nothing to update in a folder.
    expect(q("save-workspace-update")).toBeNull();
    typeInto(q("save-workspace-name") as HTMLInputElement, "Lab");
    act(() => q("save-workspace-confirm")!.click());
    await flushAsync();
    expect(save).toHaveBeenCalledWith("Lab", "all", undefined, undefined);
    expect(moveItemsToFolder).toHaveBeenCalledWith(["ws-new"], "acme");
  });

  it("a folder's save is off in an empty window, as the toolbar's is (#9823)", async () => {
    await render();
    openMoreMenu(q("workspace-folder-toggle-acme")!);
    expect(q("context-folder-save-layout-here")!.getAttribute("aria-disabled")).toBe("true");
  });

  it("an overwrite from a folder's save keeps the workspace where it is (#9823)", async () => {
    const save = vi.fn(() =>
      Promise.resolve({ id: "c", name: "home", tabCount: 0, skippedTabs: [] })
    );
    const moveItemsToFolder = vi.fn();
    useAppStore.setState({
      saveCurrentAsWorkspace: save,
      workspaceFolderActions: {
        ...useAppStore.getState().workspaceFolderActions,
        moveItemsToFolder,
      },
    });
    seedOpenTab();
    await render();
    openMoreMenu(q("workspace-folder-toggle-acme")!);
    chooseMenuItem("context-folder-save-layout-here");
    await flushAsync();
    typeInto(q("save-workspace-name") as HTMLInputElement, "home");
    act(() => q("save-workspace-confirm")!.click());
    await flushAsync();
    act(() => q("confirm-overwrite-workspace-confirm")!.click());
    await flushAsync();
    expect(save).toHaveBeenCalledWith("home", "all", undefined, "c");
    expect(moveItemsToFolder).not.toHaveBeenCalled();
  });

  it("a closed folder holding the active workspace shows the shared cue; the mark stays on its row", async () => {
    useAppStore.setState({ activeWorkspaceName: "acme-prod" });
    await render(undefined, [{ ...folder("acme", "Acme"), isExpanded: false }]);
    const row = q("workspace-folder-toggle-acme")!;
    expect(row.className).toContain("connection-tree__folder--contains-active");
    expect(row.getAttribute("aria-label")).toContain("Contains the active workspace");
    // The stored state is left alone: the folder stays closed.
    expect(calls("save_workspace_folders")).toEqual([]);
    act(() => row.click());
    await flushAsync();
    expect(q("workspace-active-a")).not.toBeNull();
    expect(
      q("workspace-folder-toggle-acme")!.className.includes("--contains-active"),
      "open, the row itself carries the mark"
    ).toBe(false);
  });

  it("launches a workspace from inside its folder with Enter", async () => {
    const requestLaunchWorkspace = vi.fn();
    useAppStore.setState({ requestLaunchWorkspace });
    await render();
    const press = (k: string) =>
      act(() => {
        q("workspace-list")!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
      });
    // The folder row first, then its workspace.
    press("ArrowDown");
    press("Enter");
    expect(requestLaunchWorkspace).toHaveBeenCalledWith("a");
  });
});

describe("workspace folders — focus after a menu Move to folder (#10020)", () => {
  it("focuses the closed folder a workspace was moved into", async () => {
    await render(undefined, [{ ...folder("acme", "Acme"), isExpanded: false }]);

    await moveToFolderByKeys(q("workspace-item-b")!, "workspace-menu-move-folder-b", "acme");

    expect(q("workspace-item-b")).toBeNull();
    expect(document.activeElement).toBe(q("workspace-folder-toggle-acme"));
  });

  it("keeps focus on the moved workspace when the folder is open", async () => {
    await render();

    await moveToFolderByKeys(q("workspace-item-b")!, "workspace-menu-move-folder-b", "acme");

    expect(q("workspace-item-b")!.getAttribute("aria-level")).toBe("2");
    expect(document.activeElement).toBe(q("workspace-item-b"));
  });
});
