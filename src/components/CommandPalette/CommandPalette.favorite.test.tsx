/**
 * The palette's "Toggle favorite…" (#7230): a sub-picker of the saved
 * connections, starred ones first, that stars or unstars the picked one.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import type { ConnectionTypeInfo } from "@/services/api";
import type { SavedConnection } from "@/types/connection";
import { CommandPalette } from "./CommandPalette";
import { clearPaletteRecents } from "./paletteRecents";

const { connectSpy } = vi.hoisted(() => ({
  connectSpy: vi.fn((_connection: unknown) =>
    Promise.resolve({ status: "opened" as const, tabId: "tab-new", sessionId: null })
  ),
}));
vi.mock("@/hooks/useConnectSavedConnection", () => ({
  useConnectSavedConnection: () => ({ connect: connectSpy }),
}));

function conn(id: string, name: string, kind: string, favorite?: boolean): SavedConnection {
  return {
    id,
    name,
    folderId: null,
    config: { type: kind, config: { host: `${id}.example.com`, authMethod: "agent" } },
    ...(favorite ? { favorite } : {}),
  };
}

function type(typeId: string, fileBrowser: boolean): ConnectionTypeInfo {
  return {
    typeId,
    displayName: typeId.toUpperCase(),
    capabilities: { monitoring: false, fileBrowser, resize: true, persistent: false },
  } as unknown as ConnectionTypeInfo;
}

let container: HTMLDivElement;
let root: Root;
const updateConnection = vi.fn((_c: SavedConnection) => Promise.resolve("id"));

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function typeInto(value: string) {
  const input = q("command-palette-input") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function enter() {
  act(() => {
    q("command-palette-input")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    );
  });
}

async function render(connections: SavedConnection[]) {
  seedConnectionsRegion({ connections });
  await act(async () => root.render(React.createElement(CommandPalette)));
  await flushAsync();
}

setupConnectionsRegion();

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.clearAllMocks();
  clearPaletteRecents();
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    commandPaletteOpen: true,
    updateConnection,
    connectionTypes: [type("ssh", true), type("serial", false)],
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("CommandPalette — Toggle favorite… (#7230)", () => {
  it("lists the saved connections, starred first, with what picking does", async () => {
    await render([conn("web", "Web server", "ssh"), conn("db", "Database", "ssh", true)]);
    typeInto("toggle favorite");
    enter();
    expect(q("command-palette-picker")?.textContent).toContain("Toggle favorite…");
    const items = [...document.querySelectorAll('[data-testid^="command-palette-item-favorite:"]')];
    expect(items.map((i) => i.getAttribute("data-testid"))).toEqual([
      "command-palette-item-favorite:db",
      "command-palette-item-favorite:web",
    ]);
    expect(items[0].textContent).toContain("Remove from favorites");
    expect(items[1].textContent).toContain("Add to favorites");
  });

  it("is found as favourite and star too", async () => {
    await render([conn("web", "Web server", "ssh")]);
    typeInto("favourite");
    expect(q("command-palette-item-command:toggle-favorite")).not.toBeNull();
    typeInto("star");
    expect(q("command-palette-item-command:toggle-favorite")).not.toBeNull();
  });

  it("picking a connection stars it and closes the palette", async () => {
    await render([conn("web", "Web server", "ssh")]);
    typeInto("toggle favorite");
    enter();
    enter();
    await flushAsync();
    expect(updateConnection).toHaveBeenCalledWith(
      expect.objectContaining({ id: "web", favorite: true })
    );
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
  });

  it("is unavailable without a saved connection", async () => {
    await render([]);
    typeInto("toggle favorite");
    const item = q("command-palette-item-command:toggle-favorite");
    expect(item?.getAttribute("aria-disabled")).toBe("true");
    expect(q("command-palette-reason-command:toggle-favorite")?.textContent).toBe(
      "No saved connections"
    );
  });
});
