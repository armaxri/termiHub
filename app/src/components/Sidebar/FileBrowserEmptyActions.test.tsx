/**
 * The empty File browser's ways in (#7099): New terminal, Browse this
 * computer, and up to three saved connections that browse files, most
 * recently used first.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { SidebarPrimaryElsewhere, TooltipProvider } from "@/components/ui";
import type { ConnectionTypeInfo } from "@/services/api";
import type { SavedConnection } from "@/types/connection";
import { FileBrowserEmptyActions } from "./FileBrowserEmptyActions";

const { connectSpy } = vi.hoisted(() => ({
  connectSpy: vi.fn((_connection: unknown) =>
    Promise.resolve({ status: "opened" as const, tabId: "tab-new", sessionId: null })
  ),
}));
vi.mock("@/hooks/useConnectSavedConnection", () => ({
  useConnectSavedConnection: () => ({ connect: connectSpy }),
}));

function conn(id: string, kind: string, lastUsedAt?: number): SavedConnection {
  return {
    id,
    name: id,
    folderId: null,
    lastUsedAt,
    config: { type: kind, config: { host: `${id}.example.com` } },
  } as SavedConnection;
}

function type(typeId: string, fileBrowser: boolean): ConnectionTypeInfo {
  return {
    typeId,
    displayName: typeId,
    capabilities: { monitoring: false, fileBrowser, resize: true, persistent: false },
  } as unknown as ConnectionTypeInfo;
}

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

setupConnectionsRegion();

describe("FileBrowserEmptyActions (#7099)", () => {
  let container: HTMLDivElement;
  let root: Root;
  const addLocalShellTab = vi.fn();
  const setFileBrowserMode = vi.fn();
  const setSidebarView = vi.fn();

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      addLocalShellTab,
      setFileBrowserMode,
      setSidebarView,
      sessionHistory: [],
      connectionTypes: [type("ssh", true), type("ftp", true), type("serial", false)],
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render(connections: SavedConnection[], primaryElsewhere = false) {
    seedConnectionsRegion({ connections });
    await act(async () =>
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(SidebarPrimaryElsewhere, {
            when: primaryElsewhere,
            children: React.createElement(FileBrowserEmptyActions),
          }),
        })
      )
    );
    await flushAsync();
  }

  it("keeps New terminal and adds Browse this computer", async () => {
    await render([]);
    act(() => q("file-browser-placeholder-new-terminal")!.click());
    expect(addLocalShellTab).toHaveBeenCalledTimes(1);
    act(() => q("file-browser-placeholder-browse-local")!.click());
    expect(setFileBrowserMode).toHaveBeenCalledWith("local");
    expect(q("file-browser-placeholder-connections")).toBeNull();
  });

  it("shows New terminal as secondary while the window holds the primary (#9989)", async () => {
    await render([]);
    expect(q("file-browser-placeholder-new-terminal")!.classList).toContain("ui-btn--primary");
    await render([], true);
    expect(q("file-browser-placeholder-new-terminal")!.classList).toContain("ui-btn--secondary");
    expect(container.querySelectorAll(".ui-btn--primary")).toHaveLength(0);
  });

  it("lists up to three file-capable connections, most recently used first", async () => {
    await render([
      conn("old", "ssh", 100),
      conn("tty", "serial", 900),
      conn("new", "ssh", 500),
      conn("files", "ftp", 300),
      conn("never", "ssh"),
    ]);
    const rows = Array.from(
      q("file-browser-placeholder-connections")!.querySelectorAll("button")
    ).map((b) => b.getAttribute("data-testid"));
    expect(rows).toEqual([
      "file-browser-placeholder-connection-new",
      "file-browser-placeholder-connection-files",
      "file-browser-placeholder-connection-old",
    ]);
    expect(q("file-browser-placeholder-connections")!.textContent).toContain("Recent connections");
  });

  it("a connection row shows the File browser and connects it", async () => {
    await render([conn("web", "ssh")]);
    await act(async () => q("file-browser-placeholder-connection-web")!.click());
    await flushAsync();
    expect(setSidebarView).toHaveBeenCalledWith("files");
    expect(connectSpy).toHaveBeenCalledWith(expect.objectContaining({ id: "web" }));
  });
});
