/**
 * The palette's "Move tab to tab group…" (#9418): a sub-picker listing the
 * window's other tab groups, then "New tab group"; choosing one moves the
 * active tab there. The keybinding action opens the palette on it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { withTooltip } from "@/test/tooltip";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { getActiveTabGroupId, getLayoutTabGroups } from "@/store/layoutSelectors";
import { setupConnectionsRegion } from "@/test/connectionsHarness";
import { seedTwoGroupLayout } from "@/test/openTabsLayout";
import { CONTEXT_COMMANDS } from "@/services/contextCommands";
import { getAllLeaves } from "@/utils/panelTree";
import type { WindowInfo } from "@/types/window";
import { CommandPalette } from "./CommandPalette";
import { clearPaletteRecents } from "./paletteRecents";

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  listWindows: () => Promise.resolve([] as WindowInfo[]),
  collectWindowLayouts: () => Promise.resolve([]),
}));

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function typeInto(value: string) {
  const input = q("command-palette-input") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function press(key: string) {
  act(() => {
    q("command-palette-input")!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

/** The picker's rows, as the list shows them. */
function pickerRows(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      '[role="option"][data-testid^="command-palette-item-move-tab-to-group:"]'
    )
  );
}

async function render() {
  await act(async () => root.render(withTooltip(React.createElement(CommandPalette))));
  await flushAsync();
}

async function openPicker() {
  await render();
  typeInto("move tab to tab group");
  press("Enter");
  await flushAsync();
}

const tabIdsOf = (groupId: string) =>
  getAllLeaves(getLayoutTabGroups().find((g) => g.id === groupId)!.rootPanel).flatMap((l) =>
    l.tabs.map((t) => t.id)
  );

setupConnectionsRegion();

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  clearPaletteRecents();
  useAppStore.setState({ ...useAppStore.getInitialState(), commandPaletteOpen: true });
  seedTwoGroupLayout();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("CommandPalette — Move tab to tab group… (#9418)", () => {
  it("lists the other groups by name, then New tab group", async () => {
    await openPicker();
    expect(q("command-palette-picker")?.textContent).toContain("Move tab to tab group…");
    const rows = pickerRows();
    expect(rows.map((r) => r.dataset.testid)).toEqual([
      "command-palette-item-move-tab-to-group:g-lab",
      "command-palette-item-move-tab-to-group:new",
    ]);
    expect(rows[0].textContent).toContain("Lab");
    expect(rows[1].textContent).toContain("New tab group");
  });

  it("choosing a group moves the active tab there and shows that group", async () => {
    await openPicker();
    act(() => q("command-palette-item-move-tab-to-group:g-lab")!.click());
    await flushAsync();
    expect(tabIdsOf("g-lab")).toEqual(["db", "local"]);
    expect(getActiveTabGroupId()).toBe("g-lab");
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
  });

  it("New tab group moves the active tab into a new group", async () => {
    await openPicker();
    act(() => q("command-palette-item-move-tab-to-group:new")!.click());
    await flushAsync();
    const groups = getLayoutTabGroups();
    expect(groups).toHaveLength(3);
    expect(tabIdsOf(groups[2].id)).toEqual(["local"]);
  });

  it("the keybinding action opens the palette on the picker", async () => {
    useAppStore.setState({ commandPaletteOpen: false });
    expect(CONTEXT_COMMANDS["move-tab-to-tab-group"].isAvailable()).toBe(true);
    act(() => CONTEXT_COMMANDS["move-tab-to-tab-group"].run());
    expect(useAppStore.getState().commandPalettePicker).toBe("move-tab-to-group");
    await render();
    expect(pickerRows()).toHaveLength(2);
  });
});
