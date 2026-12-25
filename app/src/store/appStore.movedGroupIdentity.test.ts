/**
 * A tab group moved to another window keeps its name, color and split layout
 * there (#8697). The source window moves the group; its hand-off records are
 * then hydrated into a fresh store standing in for the destination window.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const openWindow = vi.fn();
const sendHandoffToWindow = vi.fn();
const focusWindow = vi.fn();

vi.mock("@/services/api", () => ({
  sftpOpen: vi.fn(),
  sftpClose: vi.fn(),
  sftpListDir: vi.fn(),
  localListDir: vi.fn(),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
  openWindow: (...args: unknown[]) => openWindow(...args),
  sendHandoffToWindow: (...args: unknown[]) => sendHandoffToWindow(...args),
  focusWindow: (...args: unknown[]) => focusWindow(...args),
  claimSession: vi.fn(() => Promise.resolve(null)),
  releaseSession: vi.fn(() => Promise.resolve(true)),
  takePendingHandoffs: vi.fn(() => Promise.resolve([])),
  listSessionOwners: vi.fn(() => Promise.resolve({})),
}));

import { getCurrentWindow } from "@tauri-apps/api/window";
import type { PanelNode } from "@/types/terminal";
import type { TabHandoffRecord } from "@/types/window";
import { useAppStore } from "./appStore";
import { getAllLeaves } from "@/utils/panelTree";
import { layoutState } from "@/test/layoutState";

const toWin2 = { kind: "existing", label: "win-2" } as const;

function runAsWindow(label: string): void {
  vi.mocked(getCurrentWindow).mockReturnValue({
    label,
    close: vi.fn(() => Promise.resolve()),
  } as unknown as ReturnType<typeof getCurrentWindow>);
}

/** Add live terminal tabs to the shown group's active panel. */
function addTabs(titles: readonly string[]): string[] {
  return titles.map((title) => {
    const id = useAppStore.getState().addTab(title, "local");
    useAppStore.getState().setTabSessionId(id, `sess-${title}`);
    return id;
  });
}

/** Every record the source handed off, in order (a new window's first one included). */
function handedOff(): TabHandoffRecord[] {
  return [
    ...openWindow.mock.calls.map(([r]) => r as TabHandoffRecord),
    ...sendHandoffToWindow.mock.calls.map(([, r]) => r as TabHandoffRecord),
  ];
}

/** The titles of each panel of `root`, in tree order. */
function panelTitles(root: PanelNode): string[][] {
  return getAllLeaves(root).map((l) => l.tabs.map((t) => t.title));
}

/**
 * In the source window: a group "Ops" (color `#e5534b`) split into two panels,
 * ["a", "b"] on the left and ["c"] on the right, next to a "Main" group.
 * Moves it to `target` and returns the records it sent.
 */
async function moveSplitOpsGroup(
  target: Parameters<ReturnType<typeof useAppStore.getState>["moveTabGroupToWindow"]>[1] = toWin2
): Promise<TabHandoffRecord[]> {
  addTabs(["main"]);
  const groupId = useAppStore.getState().addTabGroup("Ops");
  useAppStore.getState().setTabGroupColor(groupId, "#e5534b");
  const [, , c] = addTabs(["a", "b", "c"]);
  const leaf = getAllLeaves(layoutState().rootPanel)[0];
  useAppStore.getState().splitPanelWithTab(c, leaf.id, leaf.id, "right");
  expect(panelTitles(layoutState().rootPanel)).toEqual([["a", "b"], ["c"]]);
  await useAppStore.getState().moveTabGroupToWindow(groupId, target);
  return handedOff();
}

/** Start the store over as the destination window `label`. */
function becomeDestination(label = "win-2"): void {
  useAppStore.setState(useAppStore.getInitialState());
  runAsWindow(label);
}

function hydrateAll(records: readonly TabHandoffRecord[]): void {
  for (const record of records) useAppStore.getState().hydrateHandoffTab(record);
}

describe("a moved tab group keeps its identity (#8697)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
    runAsWindow("main");
    openWindow.mockResolvedValue("win-9");
    sendHandoffToWindow.mockResolvedValue(undefined);
    focusWindow.mockResolvedValue(undefined);
  });

  it("carries the group's name, color and layout on every record", async () => {
    const records = await moveSplitOpsGroup();

    expect(records).toHaveLength(3);
    for (const { tab } of records) {
      expect(tab.moveGroup?.name).toBe("Ops");
      expect(tab.moveGroup?.color).toBe("#e5534b");
      expect(tab.moveGroup?.layout.type).toBe("split");
    }
    expect(new Set(records.map((r) => r.tab.moveGroup?.key)).size).toBe(1);
  });

  it("rebuilds the group with its name, color and split in an existing window", async () => {
    const records = await moveSplitOpsGroup();
    becomeDestination();
    addTabs(["here"]);
    const before = layoutState().tabGroups.map((g) => g.id);

    hydrateAll(records);

    const layout = layoutState();
    expect(layout.tabGroups).toHaveLength(2);
    expect(layout.tabGroups[0].id).toBe(before[0]);
    const moved = layout.tabGroups[1];
    expect(moved.name).toBe("Ops");
    expect(moved.color).toBe("#e5534b");
    // The moved group is the shown one, with the same two panels.
    expect(layout.activeTabGroupId).toBe(moved.id);
    expect(layout.rootPanel.type).toBe("split");
    expect(panelTitles(layout.rootPanel)).toEqual([["a", "b"], ["c"]]);
    // The window's own group keeps its tab.
    expect(panelTitles(layout.tabGroups[0].rootPanel)).toEqual([["here"]]);
  });

  it("replaces the empty group of a window the move opened", async () => {
    const records = await moveSplitOpsGroup({ kind: "new" });
    expect(openWindow).toHaveBeenCalledTimes(1);
    becomeDestination("win-9");

    hydrateAll(records);

    const layout = layoutState();
    expect(layout.tabGroups.map((g) => g.name)).toEqual(["Ops"]);
    expect(layout.tabGroups[0].color).toBe("#e5534b");
    expect(panelTitles(layout.rootPanel)).toEqual([["a", "b"], ["c"]]);
  });

  it("shows only the panels whose tabs arrived, and a Retry fills in the rest", async () => {
    const records = await moveSplitOpsGroup();
    becomeDestination();
    addTabs(["here"]);

    // Only the right panel's tab arrives first.
    hydrateAll(records.filter((r) => r.tab.title === "c"));
    expect(panelTitles(layoutState().rootPanel)).toEqual([["c"]]);

    // The rest, as a Retry of the same move would send them.
    hydrateAll(records.filter((r) => r.tab.title !== "c"));
    const layout = layoutState();
    expect(layout.tabGroups.map((g) => g.name)).toEqual(["Main", "Ops"]);
    expect(panelTitles(layout.rootPanel)).toEqual([["a", "b"], ["c"]]);
  });

  it("keeps the name when the destination already has a group called that", async () => {
    const records = await moveSplitOpsGroup();
    becomeDestination();
    useAppStore.getState().renameTabGroup(layoutState().activeTabGroupId, "Ops");
    addTabs(["here"]);

    hydrateAll(records);

    expect(layoutState().tabGroups.map((g) => g.name)).toEqual(["Ops", "Ops"]);
  });

  it("lands an old record without group metadata in the active panel", async () => {
    const records = await moveSplitOpsGroup();
    becomeDestination();
    addTabs(["here"]);

    hydrateAll(
      records.map(({ tab }) => {
        const { moveGroup: _dropped, ...old } = tab;
        return { tab: old };
      })
    );

    const layout = layoutState();
    expect(layout.tabGroups).toHaveLength(1);
    expect(panelTitles(layout.rootPanel)).toEqual([["here", "a", "b", "c"]]);
  });

  it("sends no group metadata for a panel move or a single-tab move", async () => {
    addTabs(["a", "b"]);
    const [panel] = getAllLeaves(layoutState().rootPanel);
    await useAppStore.getState().movePanelToWindow(panel.id, toWin2);
    addTabs(["single"]);
    const [leaf] = getAllLeaves(layoutState().rootPanel);
    const single = leaf.tabs.find((t) => t.title === "single");
    await useAppStore.getState().moveTabToWindow(single!.id, leaf.id, toWin2);

    const records = handedOff();
    expect(records.map((r) => r.tab.title)).toEqual(["a", "b", "single"]);
    for (const { tab } of records) expect(tab.moveGroup).toBeUndefined();
  });
});
