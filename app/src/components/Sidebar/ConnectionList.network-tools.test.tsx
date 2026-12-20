/**
 * A saved connection's host opens a network tool (#6833): its context menu has
 * a "Network tools" submenu with Ping, Traceroute, DNS lookup and Port check,
 * each opening the tool prefilled with the host (a port check with the
 * connection's port). An SSH connection also offers New tunnel… (#7089).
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
import { renderToStaticMarkup } from "react-dom/server";
import type { LucideIcon } from "lucide-react";
import { NETWORK_TOOL_ICON } from "@/components/NetworkTools/networkToolIcon";

/** The class attribute `Icon` renders with. */
function iconClassOf(Icon: LucideIcon): string {
  const markup = renderToStaticMarkup(React.createElement(Icon, { size: 16 }));
  return /class="([^"]*)"/.exec(markup)?.[1] ?? "";
}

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
  experimentalFeaturesEnabled: false,
};

function connection(id: string, type: string, settings: Record<string, unknown>): SavedConnection {
  return { id, name: id, folderId: null, config: { type, config: settings } };
}

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;

setupConnectionsRegion();
setupSettingsRegion();

describe("ConnectionList — Network tools submenu (#6833)", () => {
  let container: HTMLDivElement;
  let root: Root;
  const openNetworkDiagnosticTab = vi.fn();
  const openTunnelEditorTab = vi.fn();

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    openNetworkDiagnosticTab.mockClear();
    openTunnelEditorTab.mockClear();
    useAppStore.setState({ openNetworkDiagnosticTab, openTunnelEditorTab });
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

  function openSubmenu(id: string) {
    openMenu(id);
    act(() => q("context-connection-network-tools").click());
  }

  it("lists Ping, Traceroute, DNS lookup and Port check for a connection with a host", async () => {
    await renderWith([connection("db1", "ssh", { host: "db1.example.com", port: 2222 })]);
    openSubmenu("db1");
    const items = Array.from(
      q("context-connection-network-tools-submenu").querySelectorAll('[role="menuitem"]')
    ).map((el) => el.textContent);
    expect(items).toEqual(["Ping…", "Traceroute…", "DNS lookup…", "Port check…"]);
  });

  it("shows each tool's own icon, the one its sidebar launcher shows (#8342)", async () => {
    await renderWith([connection("db1", "ssh", { host: "db1.example.com", port: 2222 })]);
    openSubmenu("db1");
    const icon = (testId: string) => q(testId).querySelector("svg")?.getAttribute("class") ?? "";
    const menu = ["ping", "traceroute", "dns-lookup", "port-check"].map((t) =>
      icon(`context-connection-${t}`)
    );
    expect(menu.every((c) => c.includes("lucide"))).toBe(true);
    expect(new Set(menu).size).toBe(4);
    // The class an icon renders with names the glyph (`lucide lucide-route`).
    const expected = (["ping", "traceroute", "dns-lookup", "port-scanner"] as const).map((tool) =>
      iconClassOf(NETWORK_TOOL_ICON[tool])
    );
    expect(menu).toEqual(expected);
  });

  it("opens the tool prefilled with the connection's host", async () => {
    await renderWith([connection("db1", "ssh", { host: "db1.example.com", port: 2222 })]);
    openSubmenu("db1");
    act(() => q("context-connection-traceroute").click());
    expect(openNetworkDiagnosticTab).toHaveBeenCalledWith(
      "traceroute",
      "db1.example.com",
      "db1",
      undefined
    );
  });

  it("checks the connection's own port", async () => {
    await renderWith([connection("db1", "ssh", { host: "db1.example.com", port: 2222 })]);
    openSubmenu("db1");
    act(() => q("context-connection-port-check").click());
    expect(openNetworkDiagnosticTab).toHaveBeenCalledWith(
      "port-scanner",
      "db1.example.com",
      "db1",
      "2222"
    );
  });

  it("looks up the connection's host name (#7089)", async () => {
    await renderWith([connection("db1", "ssh", { host: "db1.example.com", port: 2222 })]);
    openSubmenu("db1");
    act(() => q("context-connection-dns-lookup").click());
    expect(openNetworkDiagnosticTab).toHaveBeenCalledWith(
      "dns-lookup",
      "db1.example.com",
      "db1",
      undefined
    );
  });

  it("opens a new tunnel through an SSH connection, with it chosen (#7089)", async () => {
    await renderWith([connection("db1", "ssh", { host: "db1.example.com", port: 2222 })]);
    openMenu("db1");
    expect(q("context-connection-new-tunnel").textContent?.trim()).toBe("New tunnel…");
    act(() => q("context-connection-new-tunnel").click());
    expect(openTunnelEditorTab).toHaveBeenCalledWith(null, { sshConnectionId: "db1" });
  });

  it("offers no New tunnel… on a connection that is not SSH", async () => {
    await renderWith([connection("sw1", "telnet", { host: "sw1.example.com", port: 23 })]);
    openMenu("sw1");
    expect(q("context-connection-edit")).not.toBeNull();
    expect(q("context-connection-new-tunnel")).toBeNull();
  });

  it("offers no network tools for a connection without a host", async () => {
    await renderWith([connection("shell", "local", { shell: "zsh" })]);
    openMenu("shell");
    expect(q("context-connection-edit")).not.toBeNull();
    expect(q("context-connection-network-tools")).toBeNull();
  });
});
