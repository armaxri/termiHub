/**
 * Showing one service (#10148): `showService` opens Services, clears what hides
 * the row, opens its group and folders and focuses it, as `showRemoteAgent`
 * shows an agent. The status-bar chip uses it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/services/embeddedServerApi", () => ({
  listNetworkInterfaces: vi.fn(() => Promise.resolve([])),
  keepEmbeddedServerRunning: vi.fn(() => Promise.resolve()),
}));

import { useAppStore } from "@/store/appStore";
import { seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";
import { withTooltip } from "@/test/tooltip";
import type { TunnelConfig, TunnelState } from "@/types/tunnel";
import { useSidebarSections } from "@/components/Sidebar/sidebarSections";
import { ServicesSidebar } from "./ServicesSidebar";
import { showService } from "./showService";
import { useServicesView } from "./servicesView";
import type { ListFolder } from "@/types/generated/ListFolder";
import type { FolderListActions } from "@/store/folderListActions";

const STATS = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };

function tunnel(id: string, over: Partial<TunnelConfig> = {}): TunnelConfig {
  return {
    id,
    name: `Tunnel ${id}`,
    sshConnectionId: "conn",
    tunnelType: {
      type: "local",
      config: { localHost: "127.0.0.1", localPort: 5432, remoteHost: "db", remotePort: 5432 },
    },
    autoStart: false,
    reconnectOnDisconnect: false,
    ...over,
  };
}

let container: HTMLDivElement;
let root: Root;
function folderActions() {
  return {
    add: vi.fn(() => Promise.resolve("new")),
    update: vi.fn(),
    toggle: vi.fn(),
    setExpanded: vi.fn(),
    move: vi.fn(),
    sortByName: vi.fn(),
    moveItemsToFolder: vi.fn(),
    remove: vi.fn(() => Promise.resolve()),
  } satisfies FolderListActions<ListFolder>;
}
let tunnelFolderActions = folderActions();
let serverFolderActions = folderActions();
const folder = (id: string, parentId: string | null = null, isExpanded = true): ListFolder => ({
  id,
  name: `F ${id}`,
  parentId,
  isExpanded,
});

/** The tunnels, `failed` in error and the rest stopped. */
function seed(tunnels: TunnelConfig[], failed: string, extra: object = {}) {
  useAppStore.setState({
    tunnels,
    tunnelStates: Object.fromEntries(
      tunnels.map(({ id }): [string, TunnelState] =>
        id === failed
          ? [id, { tunnelId: id, status: "error", error: "refused", stats: STATS }]
          : [id, { tunnelId: id, status: "disconnected", stats: STATS }]
      )
    ),
    embeddedServers: [],
    embeddedServerStates: {},
    ...extra,
  });
}

const render = async () => {
  await act(async () => root.render(withTooltip(<ServicesSidebar />)));
  await flushAsync();
};
const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const shown = () =>
  Array.from(container.querySelectorAll<HTMLElement>("[role=treeitem]")).map((item) =>
    item.getAttribute("data-testid")
  );

function typeInto(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  tunnelFolderActions = folderActions();
  serverFolderActions = folderActions();
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    tunnelFolderActions,
    embeddedServerFolderActions: serverFolderActions,
  });
  useServicesView.setState(useServicesView.getInitialState());
  useSidebarSections.setState({ choices: {} });
  seedAgentsRegion({ remoteAgents: [] });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useAppStore.setState(useAppStore.getInitialState());
});

function storeSetExpanded(): void {
  tunnelFolderActions.setExpanded.mockImplementation((ids: string[], isExpanded: boolean) => {
    useAppStore.setState((s) => ({
      tunnelFolders: (s.tunnelFolders ?? []).map((f) =>
        ids.includes(f.id) ? { ...f, isExpanded } : f
      ),
    }));
  });
}

describe("showService (#10148)", () => {
  it("opens the folders, clears the search and focuses the row", async () => {
    storeSetExpanded();
    seed([tunnel("ok"), tunnel("bad", { folderId: "inner" })], "bad", {
      tunnelFolders: [folder("outer", null, false), folder("inner", "outer", false)],
    });
    await render();
    const search =
      q("services-search")!.querySelector("input") ?? (q("services-search") as HTMLInputElement);
    typeInto(search, "Tunnel ok");
    expect(shown()).not.toContain("tunnel-item-bad");

    await act(async () => showService("bad"));
    await flushAsync();

    expect(search.value).toBe("");
    expect(tunnelFolderActions.setExpanded).toHaveBeenCalledWith(["outer", "inner"], true);
    expect(shown()).toContain("tunnel-item-bad");
    expect(document.activeElement?.closest('[data-testid="tunnel-item-bad"]')).not.toBeNull();
  });

  it("opens a closed group", async () => {
    seed([tunnel("bad")], "bad");
    useSidebarSections.getState().setOpen("services.group.tunnel", false);
    await render();
    expect(shown()).not.toContain("tunnel-item-bad");

    await act(async () => showService("bad"));
    await flushAsync();

    expect(shown()).toContain("tunnel-item-bad");
    expect(document.activeElement?.closest('[data-testid="tunnel-item-bad"]')).not.toBeNull();
  });

  it("waits for the Services view to show when asked from elsewhere", async () => {
    seed([tunnel("bad", { folderId: "f" })], "bad", { tunnelFolders: [folder("f", null, false)] });
    storeSetExpanded();
    showService("bad");
    expect(useAppStore.getState().sidebarView).toBe("services");

    await render();

    expect(document.activeElement?.closest('[data-testid="tunnel-item-bad"]')).not.toBeNull();
  });
});
