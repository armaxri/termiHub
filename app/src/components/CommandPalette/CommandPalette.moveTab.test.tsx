/**
 * The palette's "Move tab to window…" (#9476): the same window picker as
 * "Move all tabs to window…"; choosing a window moves the active tab there
 * through the tab menu's `moveTabToWindow` hand-off.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { withTooltip } from "@/test/tooltip";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { setupConnectionsRegion } from "@/test/connectionsHarness";
import { seedTwoGroupLayout } from "@/test/openTabsLayout";
import type { WindowInfo } from "@/types/window";
import { CommandPalette } from "./CommandPalette";
import { clearPaletteRecents } from "./paletteRecents";

const { listWindows } = vi.hoisted(() => ({
  listWindows: vi.fn(() => Promise.resolve([] as WindowInfo[])),
}));
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  listWindows: () => listWindows(),
  collectWindowLayouts: () => Promise.resolve([]),
}));

const WINDOWS: WindowInfo[] = [
  { label: "win-2", tabCount: 0, activeTabTitle: null },
  { label: "main", tabCount: 4, activeTabTitle: "Local shell" },
  { label: "win-3", tabCount: 2, activeTabTitle: "build-server" },
];

let container: HTMLDivElement;
let root: Root;
const moveTabToWindow = vi.fn((_tabId: string, _panelId: string, _target: unknown) =>
  Promise.resolve()
);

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
      '[role="option"][data-testid^="command-palette-item-move-tab:"]'
    )
  );
}

async function openPicker() {
  await act(async () => root.render(withTooltip(React.createElement(CommandPalette))));
  await flushAsync();
  typeInto("move tab to window");
  press("Enter");
  await flushAsync();
}

setupConnectionsRegion();

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.clearAllMocks();
  clearPaletteRecents();
  listWindows.mockResolvedValue(WINDOWS);
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    commandPaletteOpen: true,
    windowLabel: "win-2",
    moveTabToWindow,
  });
  seedTwoGroupLayout();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("CommandPalette — Move tab to window… (#9476)", () => {
  it("lists a new window, then the other windows by name with their hint", async () => {
    await openPicker();
    expect(q("command-palette-picker")?.textContent).toContain("Move tab to window…");
    const rows = pickerRows();
    expect(rows.map((r) => r.dataset.testid)).toEqual([
      "command-palette-item-move-tab:new",
      "command-palette-item-move-tab:main",
      "command-palette-item-move-tab:win-3",
    ]);
    expect(rows[1].textContent).toContain("Main window");
    expect(rows[1].textContent).toContain("Local shell · 4 tabs");
    expect(rows[2].textContent).toContain("build-server · 2 tabs");
  });

  it("choosing a window moves the active tab there, as the tab menu does", async () => {
    await openPicker();
    act(() => q("command-palette-item-move-tab:main")!.click());
    await flushAsync();
    expect(moveTabToWindow).toHaveBeenCalledWith("local", "p-left", {
      kind: "existing",
      label: "main",
    });
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
  });

  it("New window moves the active tab into a new window", async () => {
    await openPicker();
    act(() => q("command-palette-item-move-tab:new")!.click());
    await flushAsync();
    expect(moveTabToWindow).toHaveBeenCalledWith("local", "p-left", { kind: "new" });
  });

  it("opens on its picker from a bound key, as Go to tab… does (#9478)", async () => {
    act(() => useAppStore.getState().openCommandPalettePicker("move-tab"));
    await act(async () => root.render(withTooltip(React.createElement(CommandPalette))));
    await flushAsync();
    expect(q("command-palette-picker")?.textContent).toContain("Move tab to window…");
    expect(pickerRows()).toHaveLength(3);
  });
});
