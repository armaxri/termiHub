/**
 * The tab-group chip menu is the tab menu's twin (#8362): built from the same
 * pieces, each item shows the tab menu's icon column and, where the action has
 * a key, its hint. The shown group's chip announces itself as current, and
 * Ctrl/Cmd+Shift+Arrow moves a focused chip the way it moves a focused tab.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { getActiveTabGroupId, getLayoutTabGroups } from "@/store/layoutSelectors";
import { TooltipProvider } from "@/components/ui";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";
import * as closeGuard from "@/utils/tabGroupCloseGuard";
import { getActionAccelerator } from "@/services/keybindings";
import { localKeyShortcut } from "@/services/localKeys";
import { TabGroupChips } from "./TabGroupChips";

let container: HTMLDivElement;
let root: Root;

setupSettingsRegion();

async function render() {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <TabGroupChips />
      </TooltipProvider>
    );
  });
  await flushAsync();
}

const chipOf = (groupId: string) =>
  container.querySelector<HTMLElement>(`[data-tab-group-id="${groupId}"]`)!;

async function openMenu(groupId: string) {
  await act(async () => {
    chipOf(groupId).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
  await flushAsync();
}

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const hint = (testId: string) => q(testId)?.querySelector(".ui-menu__shortcut")?.textContent;

function seedGroups(count: number): string[] {
  for (let i = 1; i < count; i++) useAppStore.getState().addTabGroup();
  return getLayoutTabGroups().map((g) => g.id);
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const ITEMS = [
  "tab-group-ctx-rename",
  "tab-group-ctx-new",
  "tab-group-ctx-move-left",
  "tab-group-ctx-move-right",
  "tab-group-ctx-move-window",
  "tab-group-ctx-color",
  "tab-group-ctx-close",
  "tab-group-ctx-close-others",
];

describe("TabGroupChips — the chip menu matches the tab menu (#8362)", () => {
  it("lists rename, new group, moves, colour and close in the tab menu's order", async () => {
    const ids = seedGroups(3);
    await render();
    await openMenu(ids[1]);
    const order = Array.from(
      document.querySelectorAll<HTMLElement>("[role=menu] [data-testid^='tab-group-ctx-']")
    ).map((el) => el.dataset.testid);
    expect(order).toEqual(ITEMS);
  });

  it("gives every item an icon, Close group included", async () => {
    const ids = seedGroups(2);
    await render();
    await openMenu(ids[0]);
    for (const id of ITEMS) {
      expect(q(id)?.querySelector("svg"), `${id} icon`).not.toBeNull();
    }
  });

  it("shows the key of every action that has one", async () => {
    const ids = seedGroups(3);
    await render();
    await openMenu(ids[1]);
    expect(hint("tab-group-ctx-rename")).toBe("F2");
    expect(hint("tab-group-ctx-new")).toBe(getActionAccelerator("new-tab-group"));
    expect(hint("tab-group-ctx-move-left")).toBe(localKeyShortcut("tabGroupChip", "reorder", 0));
    expect(hint("tab-group-ctx-move-right")).toBe(localKeyShortcut("tabGroupChip", "reorder", 1));
    expect(hint("tab-group-ctx-close")).toBe(getActionAccelerator("close-tab-group"));
    // The moves read exactly like the tab menu's.
    expect(hint("tab-group-ctx-move-left")).toBe(localKeyShortcut("tab", "reorder", 0));
    // Set color has no key and invents none.
    expect(hint("tab-group-ctx-color")).toBeUndefined();
    // Close other groups has no binding, as the tab menu's Close others has none.
    expect(hint("tab-group-ctx-close-others")).toBeUndefined();
  });

  it("New tab group opens a group and Close group goes through the guard", async () => {
    const spy = vi.spyOn(closeGuard, "closeTabGroupGuarded").mockImplementation(() => {});
    const ids = seedGroups(2);
    await render();
    await openMenu(ids[0]);
    await act(async () => q("tab-group-ctx-close")!.click());
    expect(spy).toHaveBeenCalledWith(ids[0]);

    await openMenu(ids[0]);
    await act(async () => q("tab-group-ctx-new")!.click());
    await flushAsync();
    expect(getLayoutTabGroups()).toHaveLength(3);
  });

  it("Close other groups goes through the bulk guard, keeping the chip's group (#8382)", async () => {
    const spy = vi.spyOn(closeGuard, "closeOtherTabGroupsGuarded").mockImplementation(() => {});
    const ids = seedGroups(3);
    await render();
    await openMenu(ids[1]);
    await act(async () => q("tab-group-ctx-close-others")!.click());
    expect(spy).toHaveBeenCalledOnce();
    expect(spy).toHaveBeenCalledWith(ids[1]);
  });
});

describe("TabGroupChips — the shown group is announced (#8362)", () => {
  // A tab of the chips' tablist since #9420: selected, as in the tab strip.
  it("marks only the active chip selected, and follows a switch", async () => {
    const ids = seedGroups(3);
    await render();
    const active = getActiveTabGroupId();
    for (const id of ids) {
      expect(chipOf(id).getAttribute("aria-selected")).toBe(String(id === active));
    }
    const other = ids.find((id) => id !== active)!;
    await act(async () => chipOf(other).click());
    await flushAsync();
    expect(chipOf(other).getAttribute("aria-selected")).toBe("true");
    expect(chipOf(active!).getAttribute("aria-selected")).toBe("false");
  });
});

describe("TabGroupChips — Ctrl/Cmd+Shift+Arrow moves a focused chip (#8362)", () => {
  it("reorders through reorderTabGroups, and not past the ends", async () => {
    const ids = seedGroups(3);
    const reorderTabGroups = vi.fn();
    useAppStore.setState({ reorderTabGroups });
    await render();
    const press = (id: string, key: string, mod: { ctrlKey?: boolean; metaKey?: boolean }) =>
      act(() => {
        chipOf(id).dispatchEvent(
          new KeyboardEvent("keydown", { key, shiftKey: true, bubbles: true, ...mod })
        );
      });

    press(ids[1], "ArrowRight", { ctrlKey: true });
    expect(reorderTabGroups).toHaveBeenLastCalledWith(1, 2);
    press(ids[1], "ArrowLeft", { metaKey: true });
    expect(reorderTabGroups).toHaveBeenLastCalledWith(1, 0);

    reorderTabGroups.mockClear();
    press(ids[0], "ArrowLeft", { ctrlKey: true });
    press(ids[2], "ArrowRight", { ctrlKey: true });
    expect(reorderTabGroups).not.toHaveBeenCalled();
  });
});
