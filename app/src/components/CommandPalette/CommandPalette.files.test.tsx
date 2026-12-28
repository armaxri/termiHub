/**
 * The palette's files entries (#7099): Open transfer view…, Show transfers,
 * and Browse files on…, whose sub-picker lists the saved connections that
 * browse files.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { withTooltip } from "@/test/tooltip";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { toast } from "@/components/ui";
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

function conn(id: string, name: string, kind: string): SavedConnection {
  return {
    id,
    name,
    folderId: null,
    config: { type: kind, config: { host: `${id}.example.com`, authMethod: "agent" } },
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
const setSidebarView = vi.fn();
const openTransferViewTab = vi.fn();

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
  await act(async () => root.render(withTooltip(React.createElement(CommandPalette))));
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
    setSidebarView,
    openTransferViewTab,
    connectionTypes: [type("ssh", true), type("serial", false)],
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("CommandPalette — files entries (#7099)", () => {
  it("Open transfer view… opens the view with its own picker when no tab can back it", async () => {
    await render([]);
    typeInto("transfer view");
    expect(q("command-palette-item-command:open-transfer-view")).not.toBeNull();
    act(() => q("command-palette-item-command:open-transfer-view")!.click());
    expect(openTransferViewTab).toHaveBeenCalledWith({ remoteTabId: null });
  });

  it("Show transfers says there are none while the queue is empty", async () => {
    const info = vi.spyOn(toast, "info");
    await render([]);
    typeInto("show transfers");
    act(() => q("command-palette-item-command:show-transfers")!.click());
    expect(info).toHaveBeenCalledTimes(1);
  });

  it("Browse files on… lists only the connections that browse files", async () => {
    await render([conn("web", "Web server", "ssh"), conn("tty", "Console", "serial")]);
    typeInto("browse files on");
    enter();
    expect(q("command-palette-picker")?.textContent).toContain("Browse files on…");
    expect(q("command-palette-item-browse-files:web")).not.toBeNull();
    expect(q("command-palette-item-browse-files:tty")).toBeNull();
  });

  it("picking a connection shows the File browser and connects it", async () => {
    await render([conn("web", "Web server", "ssh")]);
    typeInto("browse files on");
    enter();
    enter();
    await flushAsync();
    expect(setSidebarView).toHaveBeenCalledWith("files");
    expect(connectSpy).toHaveBeenCalledWith(expect.objectContaining({ id: "web" }));
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
  });

  it("Browse files on… is unavailable without a connection that browses files", async () => {
    await render([conn("tty", "Console", "serial")]);
    typeInto("browse files on");
    const item = q("command-palette-item-command:browse-files-on");
    expect(item?.getAttribute("aria-disabled")).toBe("true");
    expect(q("command-palette-reason-command:browse-files-on")?.textContent).toBe(
      "Blocked · No saved connection can browse files"
    );
  });
});
