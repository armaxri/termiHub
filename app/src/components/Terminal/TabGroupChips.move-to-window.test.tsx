/**
 * "Move group to window ▸" on a tab-group chip (#8685): the tab menu's own
 * submenu (same builder, same items), listing the open windows read as the
 * menu opens, and moving the whole group through the store.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  listWindows: vi.fn(() => Promise.resolve([{ label: "main" }, { label: "win-2", tabCount: 3 }])),
}));

import { useAppStore } from "@/store/appStore";
import { getLayoutTabGroups } from "@/store/layoutSelectors";
import { TooltipProvider } from "@/components/ui";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";
import { TabGroupChips } from "./TabGroupChips";

let container: HTMLDivElement;
let root: Root;

setupSettingsRegion();

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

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

async function openSubmenu(groupId: string) {
  const chip = container.querySelector<HTMLElement>(`[data-tab-group-id="${groupId}"]`)!;
  await act(async () => {
    chip.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
  await flushAsync();
  const trigger = q("tab-group-ctx-move-window")!;
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  await flushAsync();
}

async function click(testId: string) {
  await act(async () => {
    q(testId)!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await flushAsync();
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

describe("TabGroupChips — Move group to window ▸ (#8685)", () => {
  it("lists New window and the open windows, this one disabled as current", async () => {
    useAppStore.getState().addTabGroup("Ops");
    const ids = getLayoutTabGroups().map((g) => g.id);
    await render();
    await openSubmenu(ids[1]);

    expect(q("tab-group-ctx-move-window")?.textContent).toContain("Move group to window");
    expect(q("tab-group-ctx-move-window-new")?.textContent).toContain("New window");
    const current = q("tab-group-ctx-move-window-main")!;
    expect(current.textContent).toContain("current");
    expect(current.getAttribute("aria-disabled")).toBe("true");
    expect(q("tab-group-ctx-move-window-win-2")?.textContent).toContain("3 tabs");
  });

  it("moves the chip's group to the picked window", async () => {
    const moveTabGroupToWindow = vi.fn(() => Promise.resolve());
    useAppStore.setState({ moveTabGroupToWindow });
    useAppStore.getState().addTabGroup("Ops");
    const ids = getLayoutTabGroups().map((g) => g.id);
    await render();

    await openSubmenu(ids[1]);
    await click("tab-group-ctx-move-window-win-2");
    expect(moveTabGroupToWindow).toHaveBeenCalledWith(ids[1], {
      kind: "existing",
      label: "win-2",
    });

    await openSubmenu(ids[0]);
    await click("tab-group-ctx-move-window-new");
    expect(moveTabGroupToWindow).toHaveBeenLastCalledWith(ids[0], { kind: "new" });
  });
});
