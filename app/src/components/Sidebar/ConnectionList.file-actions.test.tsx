/**
 * A saved connection's files (#7099): its menu offers Browse files and Open
 * transfer view when its type browses files. Each connects through the
 * sidebar's guarded connect, then shows the File browser or pairs the opened
 * tab in the transfer view.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { ConnectionList } from "./ConnectionList";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { TooltipProvider } from "@/components/ui";
import type { ConnectionTypeInfo } from "@/services/api";
import type { SavedConnection } from "@/types/connection";

const { connectSavedConnection } = vi.hoisted(() => ({
  connectSavedConnection: vi.fn(() =>
    Promise.resolve({ status: "opened" as const, tabId: "tab-new", sessionId: null })
  ),
}));
vi.mock("@/utils/connectSavedConnection", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/connectSavedConnection")>()),
  connectSavedConnection,
}));
vi.mock("@/services/api", () => ({
  listAvailableShells: vi.fn(() => Promise.resolve([])),
  createTerminal: vi.fn(() => Promise.resolve({ sessionId: "s1" })),
  removeCredential: vi.fn(),
  storeCredential: vi.fn(),
  isSshKeyEncrypted: vi.fn(() => Promise.resolve(false)),
  resolveCredential: vi.fn(() => Promise.resolve(null)),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

const baseSettings = {
  version: "1",
  externalConnectionFiles: [] as [],
  powerMonitoringEnabled: false,
  fileBrowserEnabled: true,
  experimentalFeaturesEnabled: false,
};

function type(typeId: string, fileBrowser: boolean): ConnectionTypeInfo {
  return {
    typeId,
    displayName: typeId,
    capabilities: { monitoring: false, fileBrowser, resize: true, persistent: false },
  } as unknown as ConnectionTypeInfo;
}

function connection(id: string, kind: string, settings: Record<string, unknown> = {}) {
  return { id, name: id, folderId: null, config: { type: kind, config: settings } };
}

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;

setupConnectionsRegion();
setupSettingsRegion();

describe("ConnectionList — Browse files and Open transfer view (#7099)", () => {
  let container: HTMLDivElement;
  let root: Root;
  const setSidebarView = vi.fn();
  const openTransferViewTab = vi.fn();

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
    useAppStore.setState({
      setSidebarView,
      openTransferViewTab,
      connectionTypes: [
        type("ssh", true),
        type("ftp", true),
        type("local", true),
        type("serial", false),
      ],
    });
    seedSettings({ ...baseSettings });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function renderWith(connections: SavedConnection[]) {
    seedConnectionsRegion({ connections });
    await act(async () =>
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(ConnectionList),
        })
      )
    );
    await flushAsync();
  }

  function openMenu(id: string) {
    act(() =>
      q(`connection-item-${id}`).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }))
    );
  }

  it("offers both on a connection whose type browses files", async () => {
    await renderWith([connection("db1", "ssh", { host: "db1.example.com" })]);
    openMenu("db1");
    expect(q("context-connection-browse-files").textContent?.trim()).toBe("Browse files");
    expect(q("context-connection-transfer-view").textContent?.trim()).toBe("Open transfer view");
  });

  it("offers only Browse files on a local shell", async () => {
    await renderWith([connection("sh", "local")]);
    openMenu("sh");
    expect(q("context-connection-browse-files")).not.toBeNull();
    expect(q("context-connection-transfer-view")).toBeNull();
  });

  it("offers neither on a type without a file system, or with browsing off", async () => {
    await renderWith([
      connection("tty", "serial", { port: "/dev/ttyUSB0" }),
      connection("off", "ssh", { host: "h", enableFileBrowser: false }),
    ]);
    openMenu("tty");
    expect(q("context-connection-edit")).not.toBeNull();
    expect(q("context-connection-browse-files")).toBeNull();
    act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    openMenu("off");
    expect(q("context-connection-browse-files")).toBeNull();
    expect(q("context-connection-transfer-view")).toBeNull();
  });

  it("Browse files connects and shows the File browser", async () => {
    await renderWith([connection("db1", "ssh", { host: "db1.example.com" })]);
    openMenu("db1");
    await act(async () => q("context-connection-browse-files").click());
    await flushAsync();
    expect(setSidebarView).toHaveBeenCalledWith("files");
    expect(connectSavedConnection).toHaveBeenCalledWith(expect.objectContaining({ id: "db1" }));
  });

  it("Open transfer view pairs the tab the connect opened", async () => {
    await renderWith([connection("db1", "ssh", { host: "db1.example.com" })]);
    openMenu("db1");
    await act(async () => q("context-connection-transfer-view").click());
    await flushAsync();
    expect(openTransferViewTab).toHaveBeenCalledWith({ remoteTabId: "tab-new" });
  });

  it("warns before a plain-FTP connection and opens nothing when canceled", async () => {
    await renderWith([connection("f1", "ftp", { host: "ftp.example.com" })]);
    openMenu("f1");
    await act(async () => q("context-connection-transfer-view").click());
    await flushAsync();
    expect(q("insecure-ftp-warning")).not.toBeNull();
    expect(connectSavedConnection).not.toHaveBeenCalled();
    expect(openTransferViewTab).not.toHaveBeenCalled();
  });
});
