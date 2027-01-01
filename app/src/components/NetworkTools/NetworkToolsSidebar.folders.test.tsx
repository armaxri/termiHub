/**
 * #9935: Monitors has the folders, multi-select and bulk actions Services
 * has, through the same parts: the shared folder rows ("New monitor" in a
 * folder's menu, Move to folder ▸ on a row), the selection count line and the
 * bulk menu with Start / Pause / Stop / Move / Delete N.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import {
  networkHttpMonitorFolders,
  networkHttpMonitorList,
  networkHttpMonitorMoveToFolder,
  networkHttpMonitorPause,
  networkHttpMonitorResume,
  networkHttpMonitorSaveFolders,
  networkHttpMonitorStop,
} from "@/services/networkApi";
import type { HttpMonitorState } from "@/types/network";
import type { ListFolder } from "@/types/generated/ListFolder";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { flushAsync } from "@/test/flushAsync";
import { moveToFolderByKeys } from "@/test/menuMove";
import { openRowMore } from "@/test/sharedRow";
import { typeInto } from "@/test/dirtyDismiss";
import { openMenu } from "@/test/automationRowMenu";
import { useSidebarSections } from "@/components/Sidebar/sidebarSections";
import { NetworkToolsSidebar } from "./NetworkToolsSidebar";
import { useDeletedMonitors } from "./monitorDelete";
import { useMonitorShowRequest } from "./monitorShowRequest";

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
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), fireAndForget: vi.fn() }));

const monitor = (id: string, over: { running?: boolean; folderId?: string } = {}) =>
  ({
    config: {
      id,
      name: id,
      url: `https://${id}.example/health`,
      intervalMs: 30_000,
      ...(over.folderId ? { folderId: over.folderId } : {}),
    },
    running: over.running ?? false,
    paused: false,
    lastResult: null,
    status: over.running ? "running" : "stopped",
  }) as unknown as HttpMonitorState;

const folder = (id: string, name: string, isExpanded = true): ListFolder => ({
  id,
  name,
  parentId: null,
  isExpanded,
});

let container: HTMLDivElement;
let root: Root;
const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const rowOrder = () =>
  Array.from(container.querySelectorAll('[role="treeitem"]')).map((r) =>
    r.getAttribute("data-testid")
  );
const selected = () =>
  Array.from(container.querySelectorAll('[role="treeitem"][aria-selected="true"]')).map((el) =>
    el.getAttribute("data-testid")
  );

function click(testId: string, init: MouseEventInit = {}): void {
  const el = q(testId)!;
  act(() => {
    el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, ...init }));
    el.focus();
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
  });
}

async function render(monitors: HttpMonitorState[], folders: ListFolder[] = []) {
  vi.mocked(networkHttpMonitorList).mockResolvedValue(monitors);
  vi.mocked(networkHttpMonitorFolders).mockResolvedValue(folders);
  await act(async () => root.render(withTooltip(<NetworkToolsSidebar />)));
  await flushAsync();
}

beforeEach(() => {
  vi.clearAllMocks();
  useDeletedMonitors.setState({ ids: [] });
  useSidebarSections.setState({ choices: {} });
  useMonitorShowRequest.getState().clear();
  useAppStore.setState({
    httpMonitors: [],
    httpMonitorFolders: [],
    openNetworkDiagnosticTab: vi.fn(),
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("Monitors folders (#9935)", () => {
  it("shows its folders first, each monitor in its folder, as Services does", async () => {
    await render(
      [monitor("a", { folderId: "prod" }), monitor("b"), monitor("c", { folderId: "lab" })],
      [folder("prod", "Prod"), folder("lab", "Lab", false)]
    );
    expect(rowOrder()).toEqual([
      "monitor-folder-toggle-prod",
      "monitor-row-a",
      "monitor-folder-toggle-lab",
      "monitor-row-b",
    ]);
    // A closed folder says what it holds.
    expect(q("monitor-folder-toggle-lab")!.getAttribute("aria-label")).toContain("1 monitor");
  });

  it("opens and closes a folder, remembering it", async () => {
    await render([monitor("a", { folderId: "prod" })], [folder("prod", "Prod")]);
    click("monitor-folder-toggle-prod");
    await flushAsync();
    expect(networkHttpMonitorSaveFolders).toHaveBeenCalledWith([folder("prod", "Prod", false)]);
    expect(q("monitor-row-a")).toBeNull();
  });

  it("moves a monitor into a folder from its row menu", async () => {
    await render([monitor("a"), monitor("b")], [folder("prod", "Prod")]);
    await openRowMore("monitor-more-a");
    const trigger = q("monitor-menu-folder-a")!;
    expect(trigger.textContent).toContain("Move to folder");
    act(() => trigger.click());
    act(() =>
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))
    );
    act(() => q("monitor-menu-folder-a-prod")!.click());
    await flushAsync();
    expect(networkHttpMonitorMoveToFolder).toHaveBeenCalledWith(["a"], "prod");
  });

  it("makes a new monitor inside a folder from the folder's menu", async () => {
    await render([monitor("a", { folderId: "prod" })], [folder("prod", "Prod")]);
    await openRowMore("monitor-folder-more-prod");
    act(() => q("context-folder-new-monitor")!.click());
    expect(useMonitorShowRequest.getState()).toMatchObject({
      newForm: true,
      newFolderId: "prod",
    });
  });

  it("makes a folder from the toolbar's menu", async () => {
    await render([monitor("a")]);
    openMenu("network-tools-more");
    act(() => q("network-new-monitor-folder")!.click());
    await flushAsync();
    const input = q("inline-folder-name-input") as HTMLInputElement;
    expect(input).not.toBeNull();
    typeInto("inline-folder-name-input", "Prod");
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flushAsync();
    expect(networkHttpMonitorSaveFolders).toHaveBeenCalledWith([
      expect.objectContaining({ name: "Prod", parentId: null, isExpanded: true }),
    ]);
  });
});

describe("Monitors multi-select and bulk actions (#9935)", () => {
  it("selects with Shift/Cmd+click and counts the selection on the shared line", async () => {
    await render([monitor("a"), monitor("b"), monitor("c")]);
    click("monitor-row-a");
    click("monitor-row-c", { shiftKey: true });
    expect(selected()).toEqual(["monitor-row-a", "monitor-row-b", "monitor-row-c"]);
    expect(q("monitor-selection-count")!.textContent).toContain("3 selected");
    click("monitor-row-b", { metaKey: true });
    expect(selected()).toEqual(["monitor-row-a", "monitor-row-c"]);
    act(() => q("monitor-selection-clear")!.click());
    expect(q("monitor-selection-count")).toBeNull();
    // Only a plain click opens a monitor; a Shift or Cmd+click only selects.
    expect(useAppStore.getState().openNetworkDiagnosticTab).toHaveBeenCalledTimes(1);
  });

  it("pauses, stops and starts the selection from its bulk menu", async () => {
    await render([monitor("a", { running: true }), monitor("b", { running: true }), monitor("c")]);
    click("monitor-row-a");
    click("monitor-row-c", { shiftKey: true });
    const items = await openRowMore("monitor-more-a");
    expect(items.join(" | ")).toContain("Pause 2 (1 is not running)");
    expect(q("monitor-menu-rename-a")).toBeNull();
    act(() => q("monitor-bulk-pause")!.click());
    await flushAsync();
    expect(vi.mocked(networkHttpMonitorPause).mock.calls.map(([id]) => id)).toEqual(["a", "b"]);

    await openRowMore("monitor-more-a");
    act(() => q("monitor-bulk-stop")!.click());
    await flushAsync();
    expect(vi.mocked(networkHttpMonitorStop).mock.calls.map(([id]) => id)).toEqual(["a", "b"]);

    await openRowMore("monitor-more-a");
    act(() => q("monitor-bulk-start")!.click());
    await flushAsync();
    expect(vi.mocked(networkHttpMonitorResume).mock.calls.map(([id]) => id)).toEqual(["c"]);
  });

  it("says a monitor needs setting up again, never 'Start 0' (#9969)", async () => {
    const cloud = {
      ...monitor("b"),
      config: { ...monitor("b").config, host: { kind: "cloud", region: "eu" } },
    } as unknown as HttpMonitorState;
    await render([monitor("a", { running: true }), cloud]);
    click("monitor-row-a");
    click("monitor-row-b", { shiftKey: true });
    await openRowMore("monitor-more-a");
    const start = q("monitor-bulk-start")!;
    expect(start.getAttribute("aria-disabled")).toBe("true");
    expect(start.textContent).not.toContain("Start 0");
    expect(start.querySelector(".ui-menu__description")!.textContent).toBe(
      "1 is already running, 1 needs setting up again"
    );
    expect(start.textContent).not.toContain("All of them already run");
  });

  it("moves the selection into a folder", async () => {
    await render([monitor("a"), monitor("b")], [folder("prod", "Prod")]);
    click("monitor-row-a");
    click("monitor-row-b", { shiftKey: true });
    await openRowMore("monitor-more-b");
    const trigger = q("monitor-bulk-move-folder")!;
    expect(trigger.textContent).toContain("Move 2 to folder");
    act(() => trigger.click());
    act(() =>
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))
    );
    act(() => q("monitor-bulk-move-folder-prod")!.click());
    await flushAsync();
    expect(networkHttpMonitorMoveToFolder).toHaveBeenCalledWith(["a", "b"], "prod");
    expect(q("monitor-selection-count")).toBeNull();
  });

  it("deletes the selection after one confirm, with one Undo", async () => {
    await render([monitor("a"), monitor("b"), monitor("c")]);
    click("monitor-row-a");
    click("monitor-row-b", { shiftKey: true });
    await openRowMore("monitor-more-a");
    expect(q("monitor-bulk-delete")!.textContent).toContain("Delete 2 monitors…");
    act(() => q("monitor-bulk-delete")!.click());
    const dialog = q("confirm-delete-dialog")!.textContent ?? "";
    expect(dialog).toContain("Delete 2 monitors?");
    expect(dialog).toContain("“a”, “b”");
    act(() => q("confirm-delete-confirm")!.click());
    await flushAsync();
    expect(useDeletedMonitors.getState().ids).toEqual(["a", "b"]);
    expect(rowOrder()).toEqual(["monitor-row-c"]);
  });
});

describe("Monitors folders — focus after a menu Move to folder (#10020)", () => {
  it("focuses the closed folder a monitor was moved into", async () => {
    await render([monitor("a"), monitor("b")], [folder("prod", "Prod", false)]);

    await moveToFolderByKeys(q("monitor-row-a")!, "monitor-menu-folder-a", "prod");

    expect(networkHttpMonitorMoveToFolder).toHaveBeenCalledWith(["a"], "prod");
    expect(q("monitor-row-a")).toBeNull();
    expect(document.activeElement).toBe(q("monitor-folder-toggle-prod"));
  });

  it("keeps focus on the moved monitor when the folder is open", async () => {
    await render([monitor("a"), monitor("b")], [folder("prod", "Prod")]);

    await moveToFolderByKeys(q("monitor-row-a")!, "monitor-menu-folder-a", "prod");

    expect(q("monitor-row-a")!.getAttribute("aria-level")).toBe("2");
    expect(document.activeElement).toBe(q("monitor-row-a"));
  });
});
