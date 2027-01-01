/**
 * Multi-select in the Workspaces list (#9685): the selection Connections has
 * (#6838). Shift/Ctrl/Cmd+click and Shift+Arrow / Ctrl/Cmd+A select, the
 * "N selected · Clear" line counts them, and the row menu's bulk Move to
 * folder and Delete act on the whole selection; one Undo restores them all.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { pressEscapeInDialog } from "@/test/escapeInDialog";
import { withTooltip } from "@/test/tooltip";
import { installResizeObserverMock, type ResizeObserverMock } from "@/test/resizeObserver";
import type { ListFolder } from "@/types/generated/ListFolder";
import type { WorkspaceSummary } from "@/types/workspace";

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

const selected = () =>
  Array.from(
    document.querySelectorAll('[role="tree"] [role="treeitem"][aria-selected="true"]')
  ).map((el) => el.getAttribute("data-testid")!.replace("workspace-item-", ""));

function click(testId: string, init: MouseEventInit = {}): void {
  const el = q(testId)!;
  act(() => {
    el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, ...init }));
    el.focus();
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
  });
}

function openRowMenu(id: string): void {
  act(() =>
    q(`workspace-more-${id}`)!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
    )
  );
}

function openSubmenu(testId: string): void {
  act(() => q(testId)!.click());
  act(() =>
    q(testId)!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))
  );
}

describe("workspace multi-select (#9685)", () => {
  it("selects a range with Shift+click and toggles with Ctrl/Cmd+click", async () => {
    await render();
    click("workspace-item-a");
    click("workspace-item-c", { shiftKey: true });
    expect(selected()).toEqual(["a", "b", "c"]);
    expect(q("workspace-selection-count")!.textContent).toContain("3 selected");
    click("workspace-item-b", { metaKey: true });
    expect(selected()).toEqual(["a", "c"]);
    click("workspace-item-b", { ctrlKey: true });
    expect(selected()).toEqual(["a", "b", "c"]);
    click("workspace-item-b");
    expect(selected()).toEqual(["b"]);
    expect(q("workspace-selection-count")).toBeNull();
  });

  it("extends with Shift+ArrowUp, toggles with Ctrl+Space and selects all with Ctrl+A", async () => {
    await render();
    click("workspace-item-c");
    key(q("workspace-item-c")!, { key: "ArrowUp", shiftKey: true });
    expect(selected()).toEqual(["b", "c"]);
    expect(document.activeElement).toBe(q("workspace-item-b"));
    key(q("workspace-item-b")!, { key: " ", ctrlKey: true });
    expect(selected()).toEqual(["c"]);
    key(q("workspace-item-b")!, { key: "a", metaKey: true });
    expect(selected()).toEqual(["a", "b", "c"]);
    key(q("workspace-item-b")!, { key: "Escape" });
    expect(q("workspace-selection-count")).toBeNull();
  });

  it("deletes the selection after one confirm that names the count, and Undo restores all", async () => {
    await render();
    click("workspace-item-b");
    click("workspace-item-c", { shiftKey: true });
    openRowMenu("b");
    expect(q("workspace-bulk-delete")!.textContent).toContain("Delete 2 workspaces…");
    expect(q("workspace-rename-b")).toBeNull();
    expect(q("workspace-move-up-b")).toBeNull();
    act(() => q("workspace-bulk-delete")!.click());
    const dialog = q("confirm-delete-dialog")!.textContent ?? "";
    expect(dialog).toContain("Delete 2 workspaces?");
    expect(dialog).toContain("“beta-prod”, “home”.");
    expect(document.querySelector('[data-testid$="dont-ask-again"]')).toBeNull();
    act(() => q("confirm-delete-confirm")!.click());
    expect(rows()).toEqual(["folder:acme", "a"]);
    expect(toastInfo).toHaveBeenCalledWith(
      "Deleted 2 workspaces",
      expect.objectContaining({ testId: "workspace-delete-undo-toast" })
    );
    const [, opts] = toastInfo.mock.calls[0] as [string, { action: { onClick: () => void } }];
    act(() => opts.action.onClick());
    expect(rows()).toEqual(["folder:acme", "a", "b", "c"]);
    await act(() => flushPendingDeletes());
    expect(calls("delete_workspace")).toEqual([]);
  });

  it("Delete on a selected row deletes the whole selection once the Undo window ends", async () => {
    await render();
    click("workspace-item-b");
    click("workspace-item-c", { shiftKey: true });
    key(q("workspace-item-b")!, { key: "Delete" });
    expect(q("confirm-delete-dialog")!.textContent).toContain("Delete 2 workspaces?");
    act(() => q("confirm-delete-confirm")!.click());
    await act(() => flushPendingDeletes());
    expect(calls("delete_workspace")).toEqual([{ workspaceId: "b" }, { workspaceId: "c" }]);
    expect(q("workspace-selection-count")).toBeNull();
  });

  it("moves the whole selection into a folder from the row menu", async () => {
    await render();
    click("workspace-item-b");
    click("workspace-item-c", { metaKey: true });
    openRowMenu("c");
    expect(q("workspace-bulk-move-folder")!.textContent).toContain("Move 2 to folder");
    openSubmenu("workspace-bulk-move-folder");
    act(() => q("workspace-bulk-move-folder-acme")!.click());
    await flushAsync();
    expect(calls("move_workspaces_to_folder")).toEqual([
      { workspaceIds: ["b", "c"], folderId: "acme" },
    ]);
    expect(q("workspace-selection-count")).toBeNull();
  });

  it("Escape in the bulk-delete confirm keeps the selection (#9721)", async () => {
    await render();
    click("workspace-item-a");
    click("workspace-item-c", { shiftKey: true });
    expect(q("workspace-selection-count")!.textContent).toContain("3 selected");
    key(q("workspace-item-c")!, { key: "Delete" });
    const dialog = q("confirm-delete-dialog")!;
    expect(dialog.textContent).toContain("Delete 3 workspaces?");
    pressEscapeInDialog(dialog);
    await flushAsync();
    expect(q("confirm-delete-dialog")).toBeNull();
    expect(selected()).toEqual(["a", "b", "c"]);
    expect(q("workspace-selection-count")!.textContent).toContain("3 selected");
  });

  it("Escape on a list row clears the selection, Escape elsewhere does not (#9721)", async () => {
    await render();
    click("workspace-item-a");
    click("workspace-item-c", { shiftKey: true });
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(selected()).toEqual(["a", "b", "c"]);
    key(q("workspace-item-c")!, { key: "Escape" });
    // The bulk is gone and no row stays drawn selected, as in Connections (#10009).
    expect(selected()).toEqual([]);
    expect(q("workspace-selection-count")).toBeNull();
  });

  it("announces the count through a region mounted before any selection, and the clear (#9722)", async () => {
    await render();
    const region = q("workspace-selection-announcement");
    expect(region).not.toBeNull();
    expect(region!.textContent).toBe("");
    click("workspace-item-a");
    click("workspace-item-b", { shiftKey: true });
    expect(q("workspace-selection-announcement")).toBe(region);
    expect(region!.textContent).toBe("2 workspaces selected");
    act(() => q("workspace-selection-clear")!.click());
    expect(q("workspace-selection-announcement")).toBe(region);
    expect(region!.textContent).toBe("Selection cleared");
  });
});
