/**
 * Multi-select in the Automations list (#9685): the selection Connections has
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
import { openAutomationRowMenu } from "@/test/automationRowMenu";
import { pressEnterOn } from "@/test/keyboardActivate";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationFolder } from "@/types/generated/AutomationFolder";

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

const selected = () =>
  Array.from(
    document.querySelectorAll('[role="tree"] [role="treeitem"][aria-selected="true"]')
  ).map((el) => el.getAttribute("data-testid")!.replace("automation-item-", ""));

function click(testId: string, init: MouseEventInit = {}): void {
  const el = q(testId)!;
  act(() => {
    el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, ...init }));
    el.focus();
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
  });
}

function openSubmenu(testId: string): void {
  act(() => q(testId)!.click());
  act(() =>
    q(testId)!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))
  );
}

describe("automation multi-select (#9685)", () => {
  it("selects a range with Shift+click and toggles with Ctrl/Cmd+click", async () => {
    await render();
    click("automation-item-a");
    click("automation-item-c", { shiftKey: true });
    expect(selected()).toEqual(["a", "b", "c"]);
    expect(q("automation-selection-count")!.textContent).toContain("3 selected");
    click("automation-item-b", { metaKey: true });
    expect(selected()).toEqual(["a", "c"]);
    click("automation-item-b", { ctrlKey: true });
    expect(selected()).toEqual(["a", "b", "c"]);
    // A plain click selects the row alone; the count line goes.
    click("automation-item-b");
    expect(selected()).toEqual(["b"]);
    expect(q("automation-selection-count")).toBeNull();
  });

  it("extends with Shift+ArrowDown, toggles with Ctrl+Space and selects all with Ctrl+A", async () => {
    await render();
    click("automation-item-a");
    key(q("automation-item-a")!, { key: "ArrowDown", shiftKey: true });
    expect(selected()).toEqual(["a", "b"]);
    expect(document.activeElement).toBe(q("automation-item-b"));
    key(q("automation-item-b")!, { key: "ArrowDown", shiftKey: true });
    expect(selected()).toEqual(["a", "b", "c"]);
    key(q("automation-item-c")!, { key: " ", ctrlKey: true });
    expect(selected()).toEqual(["a", "b"]);
    key(q("automation-item-c")!, { key: "a", ctrlKey: true });
    // Folders never join a selection.
    expect(selected()).toEqual(["a", "b", "c"]);
    act(() => q("automation-selection-clear")!.click());
    expect(q("automation-selection-count")).toBeNull();
  });

  it("deletes the selection after one confirm that names the count, and Undo restores all", async () => {
    await render();
    click("automation-item-b");
    click("automation-item-c", { shiftKey: true });
    openAutomationRowMenu("c");
    expect(q("automation-bulk-delete")!.textContent).toContain("Delete 2 automations…");
    // Single-item entries are left out of a bulk menu.
    expect(q("automation-menu-rename-c")).toBeNull();
    expect(q("automation-menu-move-up-c")).toBeNull();
    act(() => q("automation-bulk-delete")!.click());
    const dialog = q("confirm-delete-dialog")!.textContent ?? "";
    expect(dialog).toContain("Delete 2 automations?");
    expect(dialog).toContain("“Bravo”, “Charlie”.");
    // A bulk delete always asks: no "Don't ask again".
    expect(document.querySelector('[data-testid$="dont-ask-again"]')).toBeNull();
    act(() => q("confirm-delete-confirm")!.click());
    expect(rows()).toEqual(["folder:deploy", "a"]);
    expect(toastInfo).toHaveBeenCalledWith(
      "Deleted 2 automations",
      expect.objectContaining({ testId: "automation-delete-undo-toast" })
    );
    const [, opts] = toastInfo.mock.calls[0] as [string, { action: { onClick: () => void } }];
    act(() => opts.action.onClick());
    expect(rows()).toEqual(["folder:deploy", "a", "b", "c"]);
    await act(() => flushPendingDeletes());
    expect(calls("delete_automation")).toEqual([]);
  });

  it("Delete on a selected row deletes the whole selection once the Undo window ends", async () => {
    await render();
    click("automation-item-b");
    click("automation-item-c", { shiftKey: true });
    key(q("automation-item-c")!, { key: "Delete" });
    expect(q("confirm-delete-dialog")!.textContent).toContain("Delete 2 automations?");
    act(() => q("confirm-delete-confirm")!.click());
    await act(() => flushPendingDeletes());
    expect(calls("delete_automation")).toEqual([{ automationId: "b" }, { automationId: "c" }]);
    expect(q("automation-selection-count")).toBeNull();
  });

  it("moves the whole selection into a folder from the row menu", async () => {
    await render();
    click("automation-item-b");
    click("automation-item-c", { metaKey: true });
    openAutomationRowMenu("b");
    expect(q("automation-bulk-move-folder")!.textContent).toContain("Move 2 to folder");
    openSubmenu("automation-bulk-move-folder");
    act(() => q("automation-bulk-move-folder-deploy")!.click());
    await flushAsync();
    expect(calls("move_automations_to_folder")).toEqual([
      { automationIds: ["b", "c"], folderId: "deploy" },
    ]);
    expect(q("automation-selection-count")).toBeNull();
  });

  it("keeps the single-row menu for a row outside the selection", async () => {
    await render();
    click("automation-item-b");
    click("automation-item-c", { shiftKey: true });
    openAutomationRowMenu("a");
    expect(q("automation-bulk-delete")).toBeNull();
    expect(q("automation-menu-delete-a")).not.toBeNull();
  });

  it("Escape in the bulk-delete confirm keeps the selection (#9721)", async () => {
    await render();
    click("automation-item-a");
    click("automation-item-c", { shiftKey: true });
    expect(q("automation-selection-count")!.textContent).toContain("3 selected");
    key(q("automation-item-c")!, { key: "Delete" });
    const dialog = q("confirm-delete-dialog")!;
    expect(dialog.textContent).toContain("Delete 3 automations?");
    pressEscapeInDialog(dialog);
    await flushAsync();
    expect(q("confirm-delete-dialog")).toBeNull();
    expect(selected()).toEqual(["a", "b", "c"]);
    expect(q("automation-selection-count")!.textContent).toContain("3 selected");
  });

  it("Escape on a list row clears the selection, Escape elsewhere does not (#9721)", async () => {
    await render();
    click("automation-item-a");
    click("automation-item-c", { shiftKey: true });
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(selected()).toEqual(["a", "b", "c"]);
    key(q("automation-item-c")!, { key: "Escape" });
    // The bulk is gone and no row stays drawn selected, as in Connections (#10009).
    expect(selected()).toEqual([]);
    expect(q("automation-selection-count")).toBeNull();
  });

  it("announces the count through a region mounted before any selection, and the clear (#9722)", async () => {
    await render();
    const region = q("automation-selection-announcement");
    expect(region).not.toBeNull();
    expect(region!.textContent).toBe("");
    click("automation-item-a");
    expect(region!.textContent).toBe("");
    click("automation-item-b", { shiftKey: true });
    expect(q("automation-selection-announcement")).toBe(region);
    expect(region!.textContent).toBe("2 automations selected");
    act(() => q("automation-selection-clear")!.click());
    expect(q("automation-selection-announcement")).toBe(region);
    expect(region!.textContent).toBe("Selection cleared");
  });

  it("a keyboard Clear puts focus back on the last focused row of the list (#10019)", async () => {
    await render();
    click("automation-item-b");
    key(q("automation-item-b")!, { key: "ArrowDown", shiftKey: true });
    expect(selected()).toEqual(["b", "c"]);
    expect(document.activeElement).toBe(q("automation-item-c"));
    pressEnterOn(q("automation-selection-clear")!);
    expect(q("automation-selection-count")).toBeNull();
    const active = document.activeElement as HTMLElement;
    expect(q("automation-list")!.contains(active)).toBe(true);
    expect(active.getAttribute("role")).toBe("treeitem");
    expect(active).toBe(q("automation-item-c"));
    expect(active.tabIndex).toBe(0);
  });
});
