/**
 * The palette's tabs of other windows (#8683): "Open tabs" and "Go to tab…"
 * list them after this window's, named with their window; choosing one asks
 * its window to show it and brings that window to the front. A saved
 * connection open only in another window goes there on Enter, and Alt+Enter
 * still opens another session.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { withTooltip } from "@/test/tooltip";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { seedTwoGroupLayout } from "@/test/openTabsLayout";
import type { SavedConnection } from "@/types/connection";
import type { WindowLayoutReport } from "@/types/generated/WindowLayoutReport";
import { CommandPalette } from "./CommandPalette";
import { clearPaletteRecents } from "./paletteRecents";

const { connectSpy, collectWindowLayouts, focusWindow, emit } = vi.hoisted(() => ({
  connectSpy: vi.fn((_connection: unknown) =>
    Promise.resolve({ status: "opened" as const, tabId: "tab-new", sessionId: null })
  ),
  collectWindowLayouts: vi.fn(() => Promise.resolve([] as WindowLayoutReport[])),
  focusWindow: vi.fn((_label: string) => Promise.resolve()),
  emit: vi.fn((_event: string, _payload?: unknown) => Promise.resolve()),
}));
vi.mock("@/hooks/useConnectSavedConnection", () => ({
  useConnectSavedConnection: () => ({ connect: connectSpy }),
}));
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  collectWindowLayouts: () => collectWindowLayouts(),
  focusWindow: (label: string) => focusWindow(label),
}));
vi.mock("@tauri-apps/api/event", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/event")>()),
  emit: (event: string, payload?: unknown) => emit(event, payload),
}));

function conn(id: string, name: string): SavedConnection {
  return {
    id,
    name,
    folderId: null,
    config: { type: "ssh", config: { host: `${id}.example.com`, authMethod: "agent" } },
  };
}

/** Window 2 holds one tab group with a tab of saved connection `c-free`. */
const WINDOW_2: WindowLayoutReport = {
  label: "win-2",
  activeGroupIndex: 0,
  tabGroups: [{ name: "Ops", layout: { type: "leaf", tabs: [{ connectionRef: "c-free" }] } }],
};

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

function press(key: string, init: KeyboardEventInit = {}) {
  act(() => {
    q("command-palette-input")!.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, ...init })
    );
  });
}

/** Window 2's tab row. */
function window2Row(): HTMLElement {
  const row = tabRows().find((r) => r.textContent?.includes("Window 2"));
  if (!row) throw new Error("no row of Window 2");
  return row;
}

/** The open tab rows, as the list shows them. */
function tabRows(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      '[role="option"][data-testid^="command-palette-item-tab:"]'
    )
  );
}

async function render() {
  await act(async () => root.render(withTooltip(React.createElement(CommandPalette))));
  await flushAsync();
}

/** Enter "Go to tab…", which lists every tab, a saved connection's too (#9224). */
async function enterGoToTab() {
  await render();
  typeInto("go to tab");
  press("Enter");
  await flushAsync();
  expect(q("command-palette-picker")?.textContent).toContain("Go to tab…");
}

const SHOW_STAGING = {
  label: "win-2",
  target: { groupIndex: 0, panelIndex: 0, tabIndex: 0, title: "Staging", connectionId: "c-free" },
};

setupConnectionsRegion();

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.clearAllMocks();
  clearPaletteRecents();
  collectWindowLayouts.mockResolvedValue([
    { label: "main", activeGroupIndex: 0, tabGroups: [] },
    WINDOW_2,
  ]);
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    commandPaletteOpen: true,
    windowLabel: "main",
  });
  seedTwoGroupLayout();
  seedConnectionsRegion({
    connections: [conn("c-db", "Database"), conn("c-free", "Staging")],
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("CommandPalette — tabs of other windows (#8683)", () => {
  it("lists another window's tab after this window's, named with its window", async () => {
    await enterGoToTab();
    const rows = tabRows();
    // This window's own report is not listed twice.
    expect(rows).toHaveLength(5);
    expect(window2Row().textContent).toContain("Staging");
    expect(window2Row().textContent).toContain("Window 2 · Tab");
    // After this window's other tabs; the current tab stays last (#7930).
    expect(rows.indexOf(window2Row())).toBe(3);
  });

  it("choosing it shows the tab in its window and focuses that window", async () => {
    await enterGoToTab();
    act(() => window2Row().click());
    await flushAsync();
    expect(emit).toHaveBeenCalledWith("window-show-tab", SHOW_STAGING);
    expect(focusWindow).toHaveBeenCalledWith("win-2");
    expect(connectSpy).not.toHaveBeenCalled();
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
  });

  it("the root list shows that tab once, as its connection's row (#9224)", async () => {
    await render();
    expect(tabRows().some((r) => r.textContent?.includes("Window 2"))).toBe(false);
    expect(q("command-palette-item-connection:c-free")!.textContent).toContain(
      "Go to open tab · Window 2"
    );
  });

  it("Go to tab… lists it too", async () => {
    await render();
    typeInto("go to tab");
    press("Enter");
    await flushAsync();
    expect(q("command-palette-picker")?.textContent).toContain("Go to tab…");
    expect(tabRows().some((r) => r.textContent?.includes("Window 2"))).toBe(true);
  });

  it("a connection open in another window says so and goes there on Enter", async () => {
    await render();
    const row = q("command-palette-item-connection:c-free")!;
    expect(row.textContent).toContain("Go to open tab · Window 2");
    act(() => row.click());
    await flushAsync();
    expect(emit).toHaveBeenCalledWith("window-show-tab", SHOW_STAGING);
    expect(focusWindow).toHaveBeenCalledWith("win-2");
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it("Alt+click on that connection opens another session instead", async () => {
    await render();
    const row = q("command-palette-item-connection:c-free")!;
    act(() => row.dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true })));
    await flushAsync();
    expect(connectSpy).toHaveBeenCalledWith(expect.objectContaining({ id: "c-free" }));
    expect(emit).not.toHaveBeenCalled();
    expect(focusWindow).not.toHaveBeenCalled();
  });

  it("a connection open here and in another window goes to this window's tab", async () => {
    collectWindowLayouts.mockResolvedValue([
      {
        label: "win-2",
        activeGroupIndex: 0,
        tabGroups: [{ name: "Ops", layout: { type: "leaf", tabs: [{ connectionRef: "c-db" }] } }],
      },
    ]);
    await render();
    expect(q("command-palette-item-connection:c-db")!.textContent).toContain(
      "Go to open tab · Lab"
    );
  });

  it("lists only this window's tabs when the other windows cannot be read", async () => {
    collectWindowLayouts.mockRejectedValue(new Error("no tauri"));
    await enterGoToTab();
    expect(tabRows()).toHaveLength(4);
  });

  it("a connection open only in an unreadable window says nothing of it", async () => {
    collectWindowLayouts.mockRejectedValue(new Error("no tauri"));
    await render();
    expect(q("command-palette-item-connection:c-free")!.textContent).not.toContain("Go to open");
  });
});
