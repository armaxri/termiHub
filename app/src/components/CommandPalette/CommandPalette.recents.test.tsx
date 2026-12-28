/**
 * The palette's "Recent" part is kept in settings (#6676): it survives a
 * restart, every window shares it, and a pick prunes deleted targets.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { currentSettingsView } from "@/store/settingsBridge";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import type { SavedConnection } from "@/types/connection";
import { CommandPalette } from "./CommandPalette";
import { clearPaletteRecents, removePaletteRecent } from "./paletteRecents";
import { withTooltip } from "@/test/tooltip";

vi.mock("@/hooks/useConnectSavedConnection", () => ({
  useConnectSavedConnection: () => ({ connect: vi.fn(() => Promise.resolve()) }),
}));

function sshConn(id: string, name: string): SavedConnection {
  return {
    id,
    name,
    folderId: null,
    config: { type: "ssh", config: { host: `${id}.example.com`, username: "u" } },
  };
}

let container: HTMLDivElement;
let root: Root;

async function mount() {
  root = createRoot(container);
  await act(async () => {
    // The app root's tooltip provider: a Recent row's "…" has a tooltip (#9780).
    root.render(withTooltip(React.createElement(CommandPalette)));
  });
  await flushAsync();
}

async function setOpen(open: boolean) {
  await act(async () => {
    useAppStore.setState({ commandPaletteOpen: open });
  });
  await flushAsync();
}

async function pick(query: string) {
  const input = document.querySelector<HTMLInputElement>('[data-testid="command-palette-input"]')!;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, query);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await flushAsync();
}

function recentKeys(): (string | undefined)[] {
  return Array.from(
    document.querySelectorAll(
      '[data-testid="command-palette-section-recent"] + [role="group"] [role="option"]'
    ),
    (el) => el.getAttribute("data-testid")?.replace("command-palette-item-", "")
  );
}

setupConnectionsRegion();
setupSettingsRegion();

beforeEach(async () => {
  container = document.createElement("div");
  document.body.appendChild(container);
  clearPaletteRecents();
  useAppStore.setState({ ...useAppStore.getInitialState(), commandPaletteOpen: true });
  seedConnectionsRegion({
    connections: [sshConn("c1", "Production Server"), sshConn("c2", "Staging Box")],
  });
  await mount();
});

afterEach(async () => {
  await flushAsync();
  act(() => root.unmount());
  container.remove();
});

describe("CommandPalette recents (#6676)", () => {
  it("saves a pick in settings and lists it again after a restart", async () => {
    await pick("staging");
    expect(currentSettingsView().paletteRecents).toEqual(["connection:c2"]);

    // A fresh start: nothing in memory, only the stored list.
    act(() => root.unmount());
    clearPaletteRecents();
    useAppStore.setState({ commandPaletteOpen: true });
    await mount();
    expect(recentKeys()).toEqual(["connection:c2"]);
  });

  it("shows the list another window saved, without what no longer exists", async () => {
    await setOpen(false);
    seedSettings({ paletteRecents: ["connection:gone", "connection:c1"] });
    await setOpen(true);
    expect(recentKeys()).toEqual(["connection:c1"]);
  });

  it("drops deleted targets from the saved list on the next pick", async () => {
    seedSettings({ paletteRecents: ["connection:gone", "command:not-here", "connection:c1"] });
    await pick("staging");
    // A command not listed right now stays; a deleted connection goes.
    expect(currentSettingsView().paletteRecents).toEqual([
      "connection:c2",
      "command:not-here",
      "connection:c1",
    ]);
  });

  it("keeps at most five", async () => {
    seedSettings({
      paletteRecents: ["command:a", "command:b", "command:c", "command:d", "command:e"],
    });
    await pick("staging");
    expect(currentSettingsView().paletteRecents).toEqual([
      "connection:c2",
      "command:a",
      "command:b",
      "command:c",
      "command:d",
    ]);
  });
});

function recentRow(key: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(
    `[data-testid="command-palette-section-recent"] + [role="group"] [data-testid="command-palette-item-${key}"]`
  );
  if (!el) throw new Error(`no Recent row ${key}`);
  return el;
}

function openRowMenu(row: HTMLElement) {
  act(() => {
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  });
}

function byTestId(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
}

function key(k: string, init: KeyboardEventInit = {}) {
  const input = document.querySelector<HTMLInputElement>('[data-testid="command-palette-input"]')!;
  act(() => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, ...init }));
  });
}

describe("CommandPalette recents: remove and clear (#9780)", () => {
  beforeEach(async () => {
    await setOpen(false);
    seedSettings({ paletteRecents: ["connection:c2", "connection:c1"] });
    await setOpen(true);
  });

  it("gives a Recent row the shared row menu, with Recent sessions' words", () => {
    openRowMenu(recentRow("connection:c2"));
    // The shared item names its key too: "Remove from history  Delete".
    expect(byTestId("command-palette-recent-menu-remove-connection:c2")?.textContent).toContain(
      "Remove from history"
    );
    expect(byTestId("command-palette-recent-menu-clear-connection:c2")?.textContent).toBe(
      "Clear history…"
    );
  });

  it("gives only Recent rows the menu", () => {
    const others = document.querySelectorAll(
      '[role="option"]:not([data-testid^="command-palette-item-connection:c"]) [data-testid^="command-palette-recent-more-"]'
    );
    expect(others).toHaveLength(0);
    expect(byTestId("command-palette-recent-more-connection:c1")).not.toBeNull();
  });

  it("removes one entry from the menu, saved in settings", async () => {
    openRowMenu(recentRow("connection:c2"));
    act(() => byTestId("command-palette-recent-menu-remove-connection:c2")!.click());
    await flushAsync();
    expect(recentKeys()).toEqual(["connection:c1"]);
    expect(currentSettingsView().paletteRecents).toEqual(["connection:c1"]);
  });

  it("removes the highlighted Recent row on Delete", async () => {
    // The highlight starts on the first Recent row.
    key("Delete");
    await flushAsync();
    expect(recentKeys()).toEqual(["connection:c1"]);
    expect(currentSettingsView().paletteRecents).toEqual(["connection:c1"]);
  });

  it("leaves a row outside Recent alone on Delete", async () => {
    key("ArrowDown");
    key("ArrowDown");
    key("Delete");
    await flushAsync();
    expect(currentSettingsView().paletteRecents).toEqual(["connection:c2", "connection:c1"]);
  });

  it("opens the highlighted Recent row's menu on Shift+F10", () => {
    key("F10", { shiftKey: true });
    expect(byTestId("command-palette-recent-menu-remove-connection:c2")).not.toBeNull();
  });

  it("asks before clearing, then clears the list", async () => {
    openRowMenu(recentRow("connection:c1"));
    act(() => byTestId("command-palette-recent-menu-clear-connection:c1")!.click());
    await flushAsync();
    const confirm = byTestId("clear-palette-history-confirm");
    expect(confirm).not.toBeNull();
    expect(document.body.textContent).toContain(
      "Remove all 2 recent picks? This cannot be undone."
    );
    expect(currentSettingsView().paletteRecents).toEqual(["connection:c2", "connection:c1"]);
    act(() => confirm!.click());
    await flushAsync();
    expect(currentSettingsView().paletteRecents).toEqual([]);
    expect(byTestId("command-palette-section-recent")).toBeNull();
  });

  it("Undo puts a removed entry back in its place", async () => {
    const undo = removePaletteRecent("connection:c2");
    await flushAsync();
    expect(currentSettingsView().paletteRecents).toEqual(["connection:c1"]);
    undo();
    await flushAsync();
    expect(currentSettingsView().paletteRecents).toEqual(["connection:c2", "connection:c1"]);
    expect(recentKeys()).toEqual(["connection:c2", "connection:c1"]);
  });
});
