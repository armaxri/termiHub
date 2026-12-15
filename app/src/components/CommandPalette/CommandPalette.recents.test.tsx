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
import { clearPaletteRecents } from "./paletteRecents";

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
    root.render(React.createElement(CommandPalette));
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
