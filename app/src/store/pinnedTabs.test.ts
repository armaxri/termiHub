import { describe, it, expect, beforeEach, vi } from "vitest";

// #7060: pinned tabs stay first in their panel, moves stop at the pinned
// boundary, the bulk closes skip them, and the palette/shortcut command pins
// and unpins the active tab.

vi.mock("@/services/api", () => ({
  sessionForegroundProgram: vi.fn(() => Promise.resolve(null)),
  closeTerminal: vi.fn(() => Promise.resolve()),
  detachPersistentTab: vi.fn(() => Promise.resolve()),
  sftpOpen: vi.fn(),
  sftpClose: vi.fn(),
  sftpListDir: vi.fn(),
  localListDir: vi.fn(),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
}));

import { useAppStore } from "./appStore";
import { layoutState } from "@/test/layoutState";
import { getAllLeaves } from "@/utils/panelTree";
import { CONTEXT_COMMANDS } from "@/services/contextCommands";
import { resetClosedTabs } from "@/utils/closedTabStack";
import { closeTabsGuarded, tabsToClose } from "@/utils/closeTabs";

function leaf() {
  return getAllLeaves(layoutState().rootPanel)[0];
}
function titles(): string[] {
  return leaf().tabs.map((t) => t.title);
}
function pinnedTitles(): string[] {
  return leaf()
    .tabs.filter((t) => t.pinned)
    .map((t) => t.title);
}
function open(title: string) {
  return useAppStore
    .getState()
    .addTab(title, "local", { type: "local", config: {} }, { contentType: "terminal" });
}
/** Tabs whose shell failed to start: closing them ends no live session. */
function ended(...tabIds: string[]) {
  const errors = { ...useAppStore.getState().terminalSpawnErrors };
  for (const id of tabIds) errors[id] = "failed to start";
  useAppStore.setState({ terminalSpawnErrors: errors });
}
const pin = (id: string, pinned = true) => useAppStore.getState().setTabPinned(id, pinned);

describe("pinned tabs (#7060)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    resetClosedTabs();
  });

  it("moves a pinned tab to the end of the pinned tabs, and back after them when unpinned", () => {
    const ids = ["a", "b", "c", "d"].map((t) => open(t));
    pin(ids[2]);
    expect(titles()).toEqual(["c", "a", "b", "d"]);
    pin(ids[3]);
    expect(titles()).toEqual(["c", "d", "a", "b"]);
    expect(pinnedTitles()).toEqual(["c", "d"]);
    pin(ids[2], false);
    expect(titles()).toEqual(["d", "c", "a", "b"]);
    expect(pinnedTitles()).toEqual(["d"]);
  });

  it("is a no-op when the tab already is in that state", () => {
    const ids = ["a", "b"].map((t) => open(t));
    pin(ids[1], false);
    expect(titles()).toEqual(["a", "b"]);
    pin(ids[1]);
    pin(ids[1]);
    expect(titles()).toEqual(["b", "a"]);
  });

  it("stops a reorder at the pinned boundary, both ways", () => {
    const ids = ["a", "b", "c", "d"].map((t) => open(t));
    pin(ids[0]);
    pin(ids[1]);
    // An unpinned tab dragged to the front lands right after the pinned ones.
    useAppStore.getState().reorderTabs(leaf().id, 3, 0);
    expect(titles()).toEqual(["a", "b", "d", "c"]);
    // A pinned tab dragged to the end stays the last pinned one.
    useAppStore.getState().reorderTabs(leaf().id, 0, 3);
    expect(titles()).toEqual(["b", "a", "d", "c"]);
  });

  it("keeps a pinned tab moved to another panel among that panel's pinned tabs", () => {
    const ids = ["a", "b", "c"].map((t) => open(t));
    pin(ids[0]);
    const from = leaf().id;
    useAppStore.getState().splitPanelWithTab(ids[2], from, from, "right");
    const [left, right] = getAllLeaves(layoutState().rootPanel);
    // "c" is alone on the right; move the pinned "a" there, asking for the end.
    useAppStore.getState().moveTab(ids[0], left.id, right.id, -1);
    const target = getAllLeaves(layoutState().rootPanel).find((l) => l.id === right.id)!;
    expect(target.tabs.map((t) => t.title)).toEqual(["a", "c"]);
    expect(target.tabs[0].pinned).toBe(true);
  });

  it("leaves pinned tabs open on Close others, Close tabs to the right and Close all", () => {
    const ids = ["a", "b", "c", "d"].map((t) => open(t));
    pin(ids[0]);
    pin(ids[1]);
    expect(tabsToClose(leaf(), ids[0], "others").map((t) => t.title)).toEqual(["c", "d"]);
    expect(tabsToClose(leaf(), ids[0], "right").map((t) => t.title)).toEqual(["c", "d"]);
    expect(tabsToClose(leaf(), ids[2], "others").map((t) => t.title)).toEqual(["d"]);
    expect(tabsToClose(leaf(), ids[3], "all").map((t) => t.title)).toEqual(["c", "d"]);
    ended(...ids);
    closeTabsGuarded(leaf().id, tabsToClose(leaf(), ids[2], "all"));
    expect(titles()).toEqual(["a", "b"]);
  });

  it("pins and unpins the active tab from the palette command and its shortcut", () => {
    ["a", "b"].map((t) => open(t));
    const command = CONTEXT_COMMANDS["toggle-pin-tab"];
    expect(command.isAvailable()).toBe(true);
    command.run();
    expect(titles()).toEqual(["b", "a"]);
    expect(pinnedTitles()).toEqual(["b"]);
    command.run();
    expect(pinnedTitles()).toEqual([]);
  });

  it("is not offered without a tab", () => {
    expect(CONTEXT_COMMANDS["toggle-pin-tab"].isAvailable()).toBe(false);
  });
});
