/**
 * Keyboard alternatives to dragging a tab-group chip (#4329).
 *
 * Group order was drag-only. The chip's context menu (Shift+F10 / Menu key on
 * a focused chip) now offers Move left / Move right, which reorder the groups
 * through the same `reorderTabGroups` action as the drag path.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { getLayoutTabGroups } from "@/store/layoutSelectors";
import { TooltipProvider } from "@/components/ui";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";
import { offReasonOf } from "@/test/offReason";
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

async function openMenu(groupId: string) {
  const chip = container.querySelector(`[data-tab-group-id="${groupId}"]`) as HTMLElement;
  await act(async () => {
    chip.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
  await flushAsync();
}

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

async function select(testId: string) {
  const item = q(testId) as HTMLElement;
  await act(async () => {
    item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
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

describe("TabGroupChips — reorder groups without a pointer (#4329)", () => {
  it("Move right / Move left reorder the group via reorderTabGroups", async () => {
    useAppStore.getState().addTabGroup();
    useAppStore.getState().addTabGroup();
    const ids = getLayoutTabGroups().map((g) => g.id);
    const reorderTabGroups = vi.fn();
    useAppStore.setState({ reorderTabGroups });
    await render();

    await openMenu(ids[1]);
    await select("tab-group-ctx-move-right");
    expect(reorderTabGroups).toHaveBeenCalledWith(1, 2);

    await openMenu(ids[1]);
    await select("tab-group-ctx-move-left");
    expect(reorderTabGroups).toHaveBeenCalledWith(1, 0);
  });

  it("disables Move left on the first group and Move right on the last", async () => {
    useAppStore.getState().addTabGroup();
    const ids = getLayoutTabGroups().map((g) => g.id);
    await render();

    await openMenu(ids[0]);
    expect(q("tab-group-ctx-move-left")?.hasAttribute("data-disabled")).toBe(true);
    expect(q("tab-group-ctx-move-right")?.hasAttribute("data-disabled")).toBe(false);
    // Off with a reason (#9752), in the group's words.
    expect(offReasonOf(q("tab-group-ctx-move-left"))).toBe("Already the first group");
  });

  it("says why the last group cannot move right (#9752)", async () => {
    useAppStore.getState().addTabGroup();
    const ids = getLayoutTabGroups().map((g) => g.id);
    await render();

    await openMenu(ids[ids.length - 1]);
    expect(offReasonOf(q("tab-group-ctx-move-right"))).toBe("Already the last group");
    expect(offReasonOf(q("tab-group-ctx-move-left"))).toBeNull();
  });
});
