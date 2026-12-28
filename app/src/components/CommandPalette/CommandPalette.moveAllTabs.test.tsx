/**
 * The palette's "Move all tabs to window…" (#8698): a sub-picker listing a new
 * window, then the other open windows by name and hint; choosing one moves
 * every tab of this window there.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { withTooltip } from "@/test/tooltip";
import React, { act } from "react";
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
const moveAllTabsToWindow = vi.fn((_target: unknown) => Promise.resolve());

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
      '[role="option"][data-testid^="command-palette-item-move-all-tabs:"]'
    )
  );
}

async function openPicker() {
  await act(async () => root.render(withTooltip(React.createElement(CommandPalette))));
  await flushAsync();
  typeInto("move all tabs");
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
    moveAllTabsToWindow,
  });
  seedTwoGroupLayout();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("CommandPalette — Move all tabs to window… (#8698)", () => {
  it("lists a new window, then the other windows by name with their hint", async () => {
    await openPicker();
    expect(q("command-palette-picker")?.textContent).toContain("Move all tabs to window…");
    const rows = pickerRows();
    expect(rows.map((r) => r.dataset.testid)).toEqual([
      "command-palette-item-move-all-tabs:new",
      "command-palette-item-move-all-tabs:main",
      "command-palette-item-move-all-tabs:win-3",
    ]);
    expect(rows[1].textContent).toContain("Main window");
    expect(rows[1].textContent).toContain("Local shell · 4 tabs");
    expect(rows[2].textContent).toContain("Window 3");
    expect(rows[2].textContent).toContain("build-server · 2 tabs");
  });

  it("choosing a window moves every tab there", async () => {
    await openPicker();
    act(() => q("command-palette-item-move-all-tabs:main")!.click());
    await flushAsync();
    expect(moveAllTabsToWindow).toHaveBeenCalledWith({ kind: "existing", label: "main" });
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
  });

  it("New window moves every tab into a new window", async () => {
    await openPicker();
    act(() => q("command-palette-item-move-all-tabs:new")!.click());
    await flushAsync();
    expect(moveAllTabsToWindow).toHaveBeenCalledWith({ kind: "new" });
  });

  it("offers a new window only when the windows cannot be read", async () => {
    listWindows.mockRejectedValue(new Error("no tauri"));
    await openPicker();
    expect(pickerRows().map((r) => r.dataset.testid)).toEqual([
      "command-palette-item-move-all-tabs:new",
    ]);
  });
});
