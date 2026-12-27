/**
 * The tab-group chips are a roving tablist, like the tab strip below them
 * (#9420): one Tab stop (the shown group's chip), Arrow/Home/End move focus
 * between the chips in view, and each chip announces itself as a selected or
 * unselected tab of the "Tab groups" list.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { getActiveTabGroupId, getLayoutTabGroups } from "@/store/layoutSelectors";
import { TooltipProvider } from "@/components/ui";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";
import { checkA11y } from "@/test/axe";
import { getByRole, queryAllByRole } from "@/test/accessibleRoles";
import * as closeGuard from "@/utils/tabGroupCloseGuard";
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

function seedGroups(count: number): string[] {
  act(() => {
    for (let i = 1; i < count; i++) useAppStore.getState().addTabGroup();
  });
  return getLayoutTabGroups().map((g) => g.id);
}

function press(key: string, init: KeyboardEventInit = {}) {
  const target = document.activeElement as HTMLElement;
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })
    );
  });
}

function focusChip(id: string) {
  act(() => chipOf(id).focus());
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

describe("TabGroupChips — roles (#9420)", () => {
  it("puts the chips in a 'Tab groups' tablist, each a tab named by its group", async () => {
    const ids = seedGroups(3);
    await render();
    const list = getByRole("tablist", "Tab groups", container);
    expect(list.getAttribute("aria-orientation")).toBe("horizontal");
    const tabs = queryAllByRole("tab", undefined, list);
    expect(tabs).toEqual(ids.map(chipOf));
    const [first] = getLayoutTabGroups();
    expect(getByRole("tab", first.name, list)).toBe(chipOf(first.id));
  });

  it("marks only the shown group's chip selected, and follows a switch", async () => {
    const ids = seedGroups(3);
    await render();
    const active = getActiveTabGroupId()!;
    for (const id of ids) {
      expect(chipOf(id).getAttribute("aria-selected")).toBe(String(id === active));
    }
    const other = ids.find((id) => id !== active)!;
    await act(async () => chipOf(other).click());
    await flushAsync();
    expect(chipOf(other).getAttribute("aria-selected")).toBe("true");
    expect(chipOf(active).getAttribute("aria-selected")).toBe("false");
  });

  it("keeps the add control outside the tablist, as its own Tab stop", async () => {
    seedGroups(3);
    await render();
    const list = getByRole("tablist", "Tab groups", container);
    const add = container.querySelector<HTMLElement>('[data-testid="tab-group-add"]')!;
    expect(list.contains(add)).toBe(false);
    expect(add.tabIndex).toBe(0);
  });

  it("has no axe violations with three groups", async () => {
    seedGroups(3);
    await render();
    expect(await checkA11y(container)).toHaveNoViolations();
  });
});

describe("TabGroupChips — one Tab stop (#9420)", () => {
  it("makes only the shown group's chip a Tab stop", async () => {
    const ids = seedGroups(4);
    await render();
    const active = getActiveTabGroupId();
    for (const id of ids) {
      expect(chipOf(id).tabIndex).toBe(id === active ? 0 : -1);
    }
  });
});

describe("TabGroupChips — Arrow, Home and End move focus (#9420)", () => {
  it("moves right and left, wrapping at either end", async () => {
    const ids = seedGroups(3);
    await render();
    focusChip(ids[0]);
    press("ArrowRight");
    expect(document.activeElement).toBe(chipOf(ids[1]));
    press("ArrowRight");
    expect(document.activeElement).toBe(chipOf(ids[2]));
    press("ArrowRight");
    expect(document.activeElement).toBe(chipOf(ids[0]));
    press("ArrowLeft");
    expect(document.activeElement).toBe(chipOf(ids[2]));
  });

  it("moves to the first and last chip with Home and End", async () => {
    const ids = seedGroups(4);
    await render();
    focusChip(ids[1]);
    press("End");
    expect(document.activeElement).toBe(chipOf(ids[3]));
    press("Home");
    expect(document.activeElement).toBe(chipOf(ids[0]));
  });

  it("only moves focus: the shown group stays until Enter/click (manual activation)", async () => {
    const ids = seedGroups(3);
    await render();
    const active = getActiveTabGroupId();
    focusChip(ids[0]);
    press("ArrowRight");
    expect(getActiveTabGroupId()).toBe(active);
  });

  it("still moves the group with Ctrl/Cmd+Shift+Arrow, without moving focus", async () => {
    const ids = seedGroups(3);
    const reorderTabGroups = vi.fn();
    useAppStore.setState({ reorderTabGroups });
    await render();
    focusChip(ids[1]);
    press("ArrowRight", { ctrlKey: true, shiftKey: true });
    expect(reorderTabGroups).toHaveBeenCalledWith(1, 2);
    expect(document.activeElement).toBe(chipOf(ids[1]));
  });

  it("still closes the focused chip's group with Delete", async () => {
    const spy = vi.spyOn(closeGuard, "closeTabGroupGuarded").mockImplementation(() => {});
    const ids = seedGroups(3);
    await render();
    focusChip(ids[2]);
    press("Delete");
    expect(spy).toHaveBeenCalledWith(ids[2]);
  });
});

describe("TabGroupChips — chips in 'N more' are skipped (#9420)", () => {
  it("moves only between the chips in view", async () => {
    // A fake layout (as the "N more" tests): chips 100px, add 22px, more 60px,
    // in a 300px strip, so two of four chips stay in view.
    const original = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement
    ) {
      const width = this.classList.contains("tab-group-chip")
        ? 100
        : this.classList.contains("tab-group-chips__add")
          ? 22
          : this.classList.contains("tab-group-chips__more")
            ? 60
            : original.call(this).width;
      return { width, height: 20, left: 0, right: width, top: 0, bottom: 20 } as DOMRect;
    });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
      this: HTMLElement
    ) {
      return this.dataset.testid === "tab-group-chips" ? 300 : 0;
    });
    const ids = seedGroups(4);
    act(() => useAppStore.getState().setActiveTabGroup(ids[0]));
    await render();
    const list = getByRole("tablist", "Tab groups", container);
    expect(queryAllByRole("tab", undefined, list)).toEqual([chipOf(ids[0]), chipOf(ids[1])]);
    focusChip(ids[1]);
    press("ArrowRight");
    expect(document.activeElement).toBe(chipOf(ids[0]));
    press("End");
    expect(document.activeElement).toBe(chipOf(ids[1]));
    const more = container.querySelector<HTMLElement>('[data-testid="tab-group-more"]')!;
    expect(list.contains(more)).toBe(false);
  });
});
