/**
 * "Use as remote agent…" on a saved SSH connection's row menu (#9470): it
 * opens the New remote agent editor copied from the connection. Remote agents
 * are experimental, so the item is there only while they are on.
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
import type { SavedConnection } from "@/types/connection";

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
  fileBrowserEnabled: false,
  experimentalFeaturesEnabled: true,
};

function connection(id: string, type: string, settings: Record<string, unknown>): SavedConnection {
  return { id, name: id, folderId: null, config: { type, config: settings } };
}

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;

setupConnectionsRegion();
setupSettingsRegion();

describe("ConnectionList — Use as remote agent… (#9470)", () => {
  let container: HTMLDivElement;
  let root: Root;
  const openConnectionEditorTab = vi.fn();

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    openConnectionEditorTab.mockClear();
    useAppStore.setState({ openConnectionEditorTab });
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

  it("opens New remote agent copied from the SSH connection", async () => {
    await renderWith([
      connection("build", "ssh", {
        host: "build.example.com",
        port: 2222,
        username: "builder",
        authMethod: "password",
        password: "must-not-copy",
        credentialRef: "cred-1",
      }),
    ]);
    openMenu("build");
    expect(q("context-connection-use-as-agent").textContent?.trim()).toBe("Use as remote agent…");
    act(() => q("context-connection-use-as-agent").click());
    expect(openConnectionEditorTab).toHaveBeenCalledWith("new-remote-agent", null, undefined, {
      type: "remote",
      config: {
        host: "build.example.com",
        port: 2222,
        username: "builder",
        authMethod: "password",
        credentialRef: "cred-1",
      },
      from: { label: "From SSH connection “build”", route: null },
    });
  });

  it("offers it only on SSH connections", async () => {
    await renderWith([connection("sw1", "telnet", { host: "sw1.example.com", port: 23 })]);
    openMenu("sw1");
    expect(q("context-connection-edit")).not.toBeNull();
    expect(q("context-connection-use-as-agent")).toBeNull();
  });

  it("offers it only while remote agents (experimental) are on", async () => {
    seedSettings({ ...baseSettings, experimentalFeaturesEnabled: false });
    await renderWith([connection("build", "ssh", { host: "build.example.com" })]);
    openMenu("build");
    expect(q("context-connection-edit")).not.toBeNull();
    expect(q("context-connection-use-as-agent")).toBeNull();
  });
});
