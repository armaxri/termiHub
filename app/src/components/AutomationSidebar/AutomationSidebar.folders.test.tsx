/**
 * Automation folders (#7907): the maintainer could group connections in
 * folders but not automations. They get the connection tree's folders, through
 * the one folder tree: New ▸ Folder, inline rename (F2), the remembered
 * collapse state, the folder keys, Move to folder in the row menu, Delete
 * through the shared confirm and Undo, Collapse / Expand all, and a search
 * that shows matches inside their folders.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { withTooltip } from "@/test/tooltip";
import { installResizeObserverMock, type ResizeObserverMock } from "@/test/resizeObserver";
import { openAutomationRowMenu, openMenu } from "@/test/automationRowMenu";
import {
  chooseMenuItem,
  expectOneRowMenu,
  moreButtonOf,
  openMoreMenu,
} from "@/test/rowMenuContract";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationFolder } from "@/types/generated/AutomationFolder";
import { expectFieldKeepsListKeys } from "@/test/folderInputKeys";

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
import { automationLibraryState } from "@/store/slices/automationStoreState";
import { flushPendingDeletes } from "@/utils/undoableDelete";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { AutomationSidebar } from "./AutomationSidebar";
import { useAutomationSections } from "./automationSections";
import { useAutomationEditor } from "@/components/AutomationEditor";

setupConnectionsRegion();

const automation = (id: string, name: string, folderId?: string): Automation => ({
  id,
  name,
  tags: [],
  triggers: [],
  createdAt: "",
  updatedAt: "",
  steps: [{ kind: "send-command", command: "true" }],
  ...(folderId ? { folderId } : {}),
});
const folder = (id: string, name: string, parentId: string | null = null): AutomationFolder => ({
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
      .replace("automation-item-", "")
      .replace("folder-toggle-", "folder:")
  );
const calls = (command: string) =>
  invoke.mock.calls.filter(([cmd]) => cmd === command).map(([, args]) => args);

async function render(
  automations: Automation[] = [
    automation("a", "Alpha", "deploy"),
    automation("b", "Bravo"),
    automation("c", "Charlie"),
  ],
  folders: AutomationFolder[] = [folder("deploy", "Deploy")]
): Promise<void> {
  useAppStore.setState({ ...automationLibraryState(automations), automationFolders: folders });
  await act(async () => root.render(withTooltip(<AutomationSidebar />)));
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
  useAppStore.setState({ loadAutomationRuns: vi.fn(() => Promise.resolve()) });
  useAutomationSections.setState(useAutomationSections.getInitialState());
  seedConnectionsRegion({ connections: [] });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  ro.restore();
});

describe("automation folders (#7907)", () => {
  it("shows folders first, with their automations inside, as connection folders", async () => {
    await render();
    expect(rows()).toEqual(["folder:deploy", "a", "b", "c"]);
    const folderRow = q("folder-toggle-deploy")!;
    expect(folderRow.className).toContain("connection-tree__folder");
    expect(folderRow.getAttribute("aria-expanded")).toBe("true");
    expect(q("automation-item-a")!.getAttribute("aria-level")).toBe("2");
    expect(q("automation-item-b")!.getAttribute("aria-level")).toBe("1");
  });

  it("collapses a folder on click and remembers it", async () => {
    await render();
    act(() => q("folder-toggle-deploy")!.click());
    await flushAsync();
    expect(rows()).toEqual(["folder:deploy", "b", "c"]);
    expect(q("folder-toggle-deploy-count")!.textContent).toBe("1");
    expect(calls("save_automation_folders")).toEqual([
      { folders: [{ ...folder("deploy", "Deploy"), isExpanded: false }] },
    ]);
  });

  it("closes and opens a folder with ArrowLeft / ArrowRight, and goes up from a row", async () => {
    await render();
    key(q("automation-item-a")!, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(q("folder-toggle-deploy"));
    key(q("folder-toggle-deploy")!, { key: "ArrowLeft" });
    await flushAsync();
    expect(rows()).toEqual(["folder:deploy", "b", "c"]);
    key(q("folder-toggle-deploy")!, { key: "ArrowRight" });
    await flushAsync();
    expect(rows()).toEqual(["folder:deploy", "a", "b", "c"]);
  });

  it("creates a folder from New ▸ Folder", async () => {
    await render();
    openMenu("automation-new-btn");
    act(() => q("automation-new-folder")!.click());
    await flushAsync();
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Folder name"]')!;
    typeInto(input, "Ops");
    key(input, { key: "Enter" });
    await flushAsync();
    const saved = calls("save_automation_folders").slice(-1)[0] as { folders: AutomationFolder[] };
    expect(saved.folders.map((f) => f.name)).toEqual(["Deploy", "Ops"]);
  });

  it("keeps every key typed into the new folder's name in the field (#9720)", async () => {
    await render();
    openMenu("automation-new-btn");
    act(() => q("automation-new-folder")!.click());
    await flushAsync();
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Folder name"]')!;
    // "b" and "c" start "Bravo" and "Charlie": the list's type-ahead would jump there.
    expectFieldKeepsListKeys(input, ["b", "c"]);
    typeInto(input, "Bravo folder");
    key(input, { key: "Enter" });
    await flushAsync();
    const saved = calls("save_automation_folders").slice(-1)[0] as { folders: AutomationFolder[] };
    expect(saved.folders.map((f) => f.name)).toEqual(["Deploy", "Bravo folder"]);
  });

  it("refuses a second folder of the same name", async () => {
    await render();
    openMenu("automation-new-btn");
    act(() => q("automation-new-folder")!.click());
    await flushAsync();
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Folder name"]')!;
    typeInto(input, "Deploy");
    key(input, { key: "Enter" });
    expect(calls("save_automation_folders")).toEqual([]);
    expect(document.body.textContent).toContain("“Deploy” already exists here.");
  });

  it("renames a folder in place with F2", async () => {
    await render();
    key(q("folder-toggle-deploy")!, { key: "F2" });
    await flushAsync();
    const input = document.querySelector<HTMLInputElement>(
      'input[aria-label="Rename folder Deploy"]'
    )!;
    typeInto(input, "Release");
    key(input, { key: "Enter" });
    await flushAsync();
    expect(calls("save_automation_folders")).toEqual([
      { folders: [{ ...folder("deploy", "Release") }] },
    ]);
  });

  it("moves an automation into a folder and out again from the row menu", async () => {
    await render();
    openAutomationRowMenu("b");
    expect(q("automation-menu-move-folder-b")).not.toBeNull();
    act(() => q("automation-menu-move-folder-b")!.click());
    act(() =>
      q("automation-menu-move-folder-b")!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })
      )
    );
    act(() => q("automation-menu-move-folder-b-deploy")!.click());
    await flushAsync();
    expect(calls("move_automations_to_folder")).toEqual([
      { automationIds: ["b"], folderId: "deploy" },
    ]);
    expect(rows()).toEqual(["folder:deploy", "a", "b", "c"]);
    expect(q("automation-item-b")!.getAttribute("aria-level")).toBe("2");
  });

  it("deletes a folder through the shared confirm, keeps its automations, and Undo brings it back", async () => {
    await render();
    contextMenu("folder-toggle-deploy");
    act(() => q("context-folder-delete")!.click());
    const dialog = q("confirm-delete-dialog")!.textContent ?? "";
    expect(dialog).toContain("Delete folder “Deploy”?");
    expect(dialog).toContain("Its 1 automation will move to the top level.");
    act(() => q("confirm-delete-confirm")!.click());
    // The folder goes at once; what was in it shows at the top level.
    expect(rows()).toEqual(["a", "b", "c"]);
    const [, opts] = toastInfo.mock.calls[0] as [string, { action: { onClick: () => void } }];
    act(() => opts.action.onClick());
    expect(rows()).toEqual(["folder:deploy", "a", "b", "c"]);
    await act(() => flushPendingDeletes());
    expect(calls("delete_automation_folder")).toEqual([]);
  });

  it("stores a folder delete once the Undo window ends", async () => {
    await render();
    key(q("folder-toggle-deploy")!, { key: "Delete" });
    act(() => q("confirm-delete-confirm")!.click());
    await act(() => flushPendingDeletes());
    expect(calls("delete_automation_folder")).toEqual([{ folderId: "deploy" }]);
  });

  it("collapses and expands every folder from the toolbar's one '…' (#8144)", async () => {
    await render(undefined, [folder("deploy", "Deploy"), folder("nested", "Nested", "deploy")]);
    openMenu("automation-toolbar-overflow");
    act(() => q("automation-list-collapse-all")!.click());
    await flushAsync();
    expect(rows()).toEqual(["folder:deploy", "b", "c"]);
    const saved = calls("save_automation_folders").slice(-1)[0] as { folders: AutomationFolder[] };
    expect(saved.folders.every((f) => !f.isExpanded)).toBe(true);
  });

  it("leaves Collapse / Expand all out of the '…' while there are no folders (#9894)", async () => {
    await render(undefined, []);
    openMenu("automation-toolbar-overflow");
    expect(q("automation-list-collapse-all")).toBeNull();
    expect(q("automation-list-expand-all")).toBeNull();
    expect(q("automation-list-sort-by-name")).not.toBeNull();
  });

  it("shows a match inside its folder while searching, the folder open", async () => {
    await render(undefined, [{ ...folder("deploy", "Deploy"), isExpanded: false }]);
    expect(rows()).toEqual(["folder:deploy", "b", "c"]);
    typeInto(q("automation-search") as HTMLInputElement, "alp");
    expect(rows()).toEqual(["folder:deploy", "a"]);
    expect(calls("save_automation_folders")).toEqual([]);
  });

  it("moves a folder among its siblings with Ctrl+Shift+ArrowDown", async () => {
    await render(undefined, [folder("deploy", "Deploy"), folder("ops", "Ops")]);
    key(q("folder-toggle-deploy")!, { key: "ArrowDown", ctrlKey: true, shiftKey: true });
    await flushAsync();
    expect(rows().slice(0, 2)).toEqual(["folder:ops", "folder:deploy"]);
    expect(document.activeElement).toBe(q("folder-toggle-deploy"));
  });

  it("an empty folder says how to fill it", async () => {
    await render([automation("b", "Bravo")]);
    expect(q("folder-empty-hint-deploy")!.textContent).toContain("Empty — drag automations here");
  });

  it("a folder opens one menu three ways, the shared folder items (#8022)", async () => {
    await render();
    const entries = expectOneRowMenu(q("folder-toggle-deploy")!).map((e) =>
      e.replace(/(F2|Delete)$/, "")
    );
    // The shared folder menu (FolderRowMenuItems), as on a connection folder.
    expect(entries).toEqual([
      "New automation",
      "New subfolder",
      "Rename",
      "Sort by name",
      "---",
      ...entries.slice(entries.indexOf("---") + 1, -1),
      "Delete folder…",
    ]);
  });

  it("makes a new automation inside the folder from its menu's New automation (#9823)", async () => {
    useAutomationEditor.setState({ editing: null, aside: false });
    await render();
    openMoreMenu(q("folder-toggle-deploy")!);
    chooseMenuItem("context-folder-new-automation");
    await flushAsync();
    const editing = useAutomationEditor.getState().editing;
    expect(editing?.isNew).toBe(true);
    expect(editing?.automation.folderId).toBe("deploy");
    expect(editing?.automation.steps).toEqual([]);
    act(() => useAutomationEditor.getState().close());
  });

  it("the folder's … is the tree's: out of the Tab order, beside the row button", async () => {
    await render();
    const more = moreButtonOf(q("folder-toggle-deploy")!);
    expect(more).toBe(q("folder-more-deploy"));
    expect(more.tabIndex).toBe(-1);
    expect(more.getAttribute("aria-hidden")).toBe("true");
    expect(more.className).toContain("connection-tree__more");
    expect(q("folder-toggle-deploy")!.contains(more)).toBe(false);
    expect(more.parentElement!.className).toContain("connection-tree__item-row");
  });

  it("the … menu's Rename starts the same inline rename", async () => {
    await render();
    openMoreMenu(q("folder-toggle-deploy")!);
    chooseMenuItem("context-folder-rename");
    await flushAsync();
    expect(
      document.querySelector<HTMLInputElement>('input[aria-label="Rename folder Deploy"]')
    ).not.toBeNull();
  });
});
