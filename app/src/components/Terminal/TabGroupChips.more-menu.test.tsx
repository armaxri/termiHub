/**
 * #6491: tab group chips that do not fit even at their narrowest move into an
 * "N more" menu like the tab strip's, so no chip shows with its tail clipped.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";
import { getActiveTabGroupId, getLayoutTabGroups } from "@/store/layoutSelectors";
import { TabGroupChips } from "./TabGroupChips";

let container: HTMLDivElement;
let root: Root;
/** The strip's width in the fake layout. */
let stripWidth = 0;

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

const chips = () =>
  Array.from(container.querySelectorAll<HTMLElement>(".tab-group-chip")).map(
    (c) => c.dataset.tabGroupName
  );
const more = () => container.querySelector<HTMLElement>('[data-testid="tab-group-more"]');

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  stripWidth = 0;
  // A fake layout: every chip 100px, the add button 22px, "N more" 60px.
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
    return this.dataset.testid === "tab-group-chips" ? stripWidth : 0;
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

function addGroups(...names: string[]): string[] {
  const ids: string[] = [];
  act(() => {
    for (const name of names) ids.push(useAppStore.getState().addTabGroup(name));
  });
  return ids;
}

describe("TabGroupChips — overflowing chips move into an 'N more' menu (#6491)", () => {
  it("shows every chip and no menu when they fit", async () => {
    stripWidth = 500;
    addGroups("Ops", "Dev");
    act(() => useAppStore.getState().setActiveTabGroup(getLayoutTabGroups()[0].id));
    await render();
    expect(chips()).toEqual(["Main", "Ops", "Dev"]);
    expect(more()).toBeNull();
  });

  it("moves the chips that do not fit into the menu, named by count", async () => {
    // Room 300 - 22 (add) = 278: four 100px chips do not fit; with "N more"
    // (60) the room for chips is 218, so two stay.
    stripWidth = 300;
    addGroups("Ops", "Dev", "QA");
    act(() => useAppStore.getState().setActiveTabGroup(getLayoutTabGroups()[0].id));
    await render();
    expect(chips()).toEqual(["Main", "Ops"]);
    expect(more()?.textContent).toBe("2 more");
    expect(more()?.getAttribute("aria-label")).toBe("Show all 4 tab groups, 2 not in view");
  });

  it("keeps the active chip in the strip", async () => {
    stripWidth = 300;
    const [, , qa] = addGroups("Ops", "Dev", "QA");
    act(() => useAppStore.getState().setActiveTabGroup(qa));
    await render();
    expect(chips()).toEqual(["Main", "QA"]);
  });

  it("lists the groups out of view first and switches to the picked one", async () => {
    stripWidth = 300;
    const [, dev] = addGroups("Ops", "Dev", "QA");
    act(() => useAppStore.getState().setActiveTabGroup(getLayoutTabGroups()[0].id));
    await render();
    const button = more()!;
    await act(async () => {
      button.focus();
      button.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
      );
    });
    const menu = document.querySelector<HTMLElement>('[data-testid="tab-group-more-menu"]')!;
    expect(menu.getAttribute("aria-label")).toBe("Tab groups");
    const rows = Array.from(menu.querySelectorAll<HTMLElement>("[role=menuitemradio]")).map(
      (r) => r.textContent
    );
    expect(rows).toEqual(["Dev", "QA", "Main", "Ops"]);
    expect(document.querySelector('[data-testid="tab-group-more-hidden-label"]')?.textContent).toBe(
      "2 more"
    );
    await act(async () => {
      document.querySelector<HTMLElement>(`[data-testid="tab-group-more-item-${dev}"]`)!.click();
    });
    await flushAsync();
    expect(getActiveTabGroupId()).toBe(dev);
    expect(chips()).toContain("Dev");
  });

  it("names a cut group name in full in the shared tooltip on hover and keyboard focus", async () => {
    stripWidth = 300;
    const long = "Frankfurt production cluster and the standby in the Amsterdam datacenter";
    const [hiddenId] = addGroups("Ops", `${long} A`, `${long} B`);
    act(() => useAppStore.getState().setActiveTabGroup(hiddenId));
    // Every name's head is clipped: wider than its box.
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (
      this: HTMLElement
    ) {
      return this.classList.contains("ui-truncate__head") ? 500 : 0;
    });
    await render();
    const button = more()!;
    await act(async () => {
      button.focus();
      button.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
      );
    });
    const menu = document.querySelector<HTMLElement>('[data-testid="tab-group-more-menu"]')!;
    // The full name lives in the app's tooltip, not in a native `title`.
    expect(menu.querySelector(".tab-list-menu__title[title]")).toBeNull();
    const row = Array.from(menu.querySelectorAll<HTMLElement>("[role=menuitemradio]")).find((r) =>
      r.textContent?.endsWith(" B")
    )!;
    expect(row.querySelector("[data-full-text-tooltip]")).not.toBeNull();
    const tooltip = () =>
      Array.from(document.querySelectorAll<HTMLElement>(".ui-tooltip__content")).find((t) =>
        t.textContent?.includes(`${long} B`)
      );
    expect(tooltip()).toBeUndefined();
    await flushAsync();
    // The menu also focuses the row under the pointer: hover handles that.
    await act(async () => {
      document.dispatchEvent(new Event("pointermove", { bubbles: true }));
      row.focus();
    });
    await flushAsync();
    expect(tooltip()).toBeUndefined();
    await act(async () => row.blur());
    // A keyboard user moves focus onto row B (the menu's own arrow keys do
    // that; the key press is what marks the focus as the keyboard's).
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      row.focus();
    });
    expect(document.activeElement).toBe(row);
    await flushAsync();
    expect(tooltip()).toBeDefined();
    // Leaving the row hides it again.
    await act(async () => row.blur());
    await flushAsync();
    expect(tooltip()).toBeUndefined();
  });
});
