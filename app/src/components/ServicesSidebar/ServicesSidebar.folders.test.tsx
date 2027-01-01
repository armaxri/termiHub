/**
 * The folders of the Services list (#9278): each kind's group has its own,
 * drawn and worked by the one folder tree's pieces, as Automations' and
 * Connections' are. The store's folder actions are stand-ins here; the slices'
 * own tests store them.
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
import { moveToFolderByKeys } from "@/test/menuMove";
import { withTooltip } from "@/test/tooltip";
import type { EmbeddedServerConfig } from "@/types/embeddedServer";
import type { TunnelConfig } from "@/types/tunnel";
import { useSidebarSections } from "@/components/Sidebar/sidebarSections";
import { ServicesSidebar } from "./ServicesSidebar";
import { useServicesView } from "./servicesView";
import { openMenu } from "@/test/automationRowMenu";
import { openRowMore } from "@/test/sharedRow";
import { flushPendingDeletes } from "@/utils/undoableDelete";
import type { ListFolder } from "@/types/generated/ListFolder";
import type { FolderListActions } from "@/store/folderListActions";
import { expectFieldKeepsListKeys } from "@/test/folderInputKeys";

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

function server(id: string, over: Partial<EmbeddedServerConfig> = {}): EmbeddedServerConfig {
  return {
    id,
    name: `Server ${id}`,
    serverType: "http",
    rootDirectory: "/srv/share",
    bindHost: "127.0.0.1",
    port: 8080,
    autoStart: false,
    readOnly: true,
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

function seed(tunnels: TunnelConfig[], servers: EmbeddedServerConfig[] = [], extra: object = {}) {
  useAppStore.setState({
    tunnels,
    tunnelStates: Object.fromEntries(
      tunnels.map(({ id }) => [id, { tunnelId: id, status: "disconnected", stats: STATS }])
    ),
    embeddedServers: servers,
    embeddedServerStates: Object.fromEntries(
      servers.map(({ id }) => [id, { serverId: id, status: "stopped", stats: STATS }])
    ),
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

function key(el: HTMLElement, init: KeyboardEventInit): void {
  act(() => {
    el.focus();
    el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  });
}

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

describe("each group's folders (#9278)", () => {
  it("come first in their group, a service inside one level deeper", async () => {
    seed([tunnel("in", { folderId: "f" }), tunnel("top")], [server("s")], {
      tunnelFolders: [folder("f")],
      embeddedServerFolders: [folder("g")],
    });
    await render();
    expect(shown()).toEqual([
      "service-group-tunnels",
      "service-folder-toggle-f",
      "tunnel-item-in",
      "tunnel-item-top",
      "service-group-file-servers",
      "service-folder-toggle-g",
      "server-item-s",
    ]);
    expect(q("service-folder-toggle-f")!.className).toContain("connection-tree__folder");
    expect(q("service-folder-toggle-f")!.getAttribute("aria-level")).toBe("2");
    expect(q("tunnel-item-in")!.getAttribute("aria-level")).toBe("3");
    // An empty folder says how to fill it, as every folder does.
    expect(container.textContent).toContain("Empty — drag file servers here.");
  });

  it("a closed folder hides its services and says how many it holds", async () => {
    seed([tunnel("in", { folderId: "f" }), tunnel("top")], [], {
      tunnelFolders: [folder("f", null, false)],
    });
    await render();
    expect(shown()).toEqual([
      "service-group-tunnels",
      "service-folder-toggle-f",
      "tunnel-item-top",
    ]);
    expect(q("service-folder-toggle-f-count")!.textContent).toBe("1");
    act(() => q("service-folder-toggle-f")!.click());
    expect(tunnelFolderActions.toggle).toHaveBeenCalledWith("f");
  });

  it("goes up to its folder with ArrowLeft and closes it with ArrowLeft again", async () => {
    seed([tunnel("in", { folderId: "f" })], [], { tunnelFolders: [folder("f")] });
    await render();
    key(q("tunnel-item-in")!, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(q("service-folder-toggle-f"));
    key(q("service-folder-toggle-f")!, { key: "ArrowLeft" });
    expect(tunnelFolderActions.toggle).toHaveBeenCalledWith("f");
  });

  it("creates a folder of a group from New ▸ Folder for …", async () => {
    seed([tunnel("a")], [server("s")]);
    await render();
    openMenu("service-new-btn");
    act(() => q("service-new-folder-fileServer")!.click());
    await flushAsync();
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Folder name"]')!;
    typeInto(input, "Shares");
    key(input, { key: "Enter" });
    await flushAsync();
    expect(serverFolderActions.add).toHaveBeenCalledWith("Shares", null);
    expect(tunnelFolderActions.add).not.toHaveBeenCalled();
  });

  it("keeps every key typed into the new folder's name in the field (#9720)", async () => {
    seed([tunnel("a")], [server("s")]);
    await render();
    openMenu("service-new-btn");
    act(() => q("service-new-folder-fileServer")!.click());
    await flushAsync();
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Folder name"]')!;
    // "t" and "s" start "Tunnel a" and "Server s": the list's type-ahead would jump there.
    expectFieldKeepsListKeys(input, ["t", "s"]);
    typeInto(input, "Server shares");
    key(input, { key: "Enter" });
    await flushAsync();
    expect(serverFolderActions.add).toHaveBeenCalledWith("Server shares", null);
  });

  it("makes a new tunnel inside a tunnel folder from its menu's New tunnel ▸ (#9823)", async () => {
    const openTunnelEditorTab = vi.fn();
    seed([tunnel("a")], [], { tunnelFolders: [folder("f")], openTunnelEditorTab });
    await render();
    const items = await openRowMore("service-folder-more-f");
    // First, as in a connection folder's menu.
    expect(items[0]).toBe("New tunnel");
    const trigger = q("context-folder-new-tunnel")!;
    act(() => trigger.click());
    act(() =>
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))
    );
    // The same kinds as the toolbar's New ▾ for the group.
    expect(q("context-folder-new-tunnel-remote")).not.toBeNull();
    expect(q("context-folder-new-tunnel-dynamic")).not.toBeNull();
    expect(q("context-folder-new-server-http")).toBeNull();
    act(() => q("context-folder-new-tunnel-local")!.click());
    expect(openTunnelEditorTab).toHaveBeenCalledWith(null, { tunnelType: "local", folderId: "f" });
  });

  it("makes a new file server inside a file-server folder from its menu (#9823)", async () => {
    const openServerEditorTab = vi.fn();
    seed([], [server("s")], { embeddedServerFolders: [folder("g")], openServerEditorTab });
    await render();
    const items = await openRowMore("service-folder-more-g");
    expect(items[0]).toBe("New file server");
    const trigger = q("context-folder-new-file-server")!;
    act(() => trigger.click());
    act(() =>
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))
    );
    expect(q("context-folder-new-tunnel-local")).toBeNull();
    act(() => q("context-folder-new-server-ftp")!.click());
    expect(openServerEditorTab).toHaveBeenCalledWith(null, { serverType: "ftp", folderId: "g" });
  });

  it("renames a folder in place with F2", async () => {
    seed([tunnel("a")], [], { tunnelFolders: [folder("f")] });
    await render();
    key(q("service-folder-toggle-f")!, { key: "F2" });
    await flushAsync();
    const input = document.querySelector<HTMLInputElement>(
      'input[aria-label="Rename folder F f"]'
    )!;
    typeInto(input, "Lab");
    key(input, { key: "Enter" });
    await flushAsync();
    expect(tunnelFolderActions.update).toHaveBeenCalledWith({ ...folder("f"), name: "Lab" });
  });

  it("moves a service into a folder of its group from the row menu", async () => {
    seed([tunnel("a"), tunnel("b", { folderId: "f" })], [], { tunnelFolders: [folder("f")] });
    await render();
    await openRowMore("tunnel-more-a");
    const trigger = q("tunnel-more-move-folder-a")!;
    act(() => trigger.click());
    act(() =>
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))
    );
    act(() => q("tunnel-more-move-folder-a-f")!.click());
    expect(tunnelFolderActions.moveItemsToFolder).toHaveBeenCalledWith(["a"], "f");
  });

  it("deletes a folder through the shared confirm, once its Undo has passed", async () => {
    seed([tunnel("in", { folderId: "f" })], [], { tunnelFolders: [folder("f")] });
    await render();
    key(q("service-folder-toggle-f")!, { key: "Delete" });
    const dialog = q("confirm-delete-dialog")!.textContent ?? "";
    expect(dialog).toContain("Delete folder “F f”?");
    expect(dialog).toContain("Its 1 tunnel will move to the top level.");
    act(() => q("confirm-delete-confirm")!.click());
    // Gone at once; what it held shows at the group's top.
    expect(shown()).toEqual(["service-group-tunnels", "tunnel-item-in"]);
    await act(() => flushPendingDeletes());
    expect(tunnelFolderActions.remove).toHaveBeenCalledWith("f");
  });

  it("collapses every folder of both groups from the toolbar's one '…'", async () => {
    seed([tunnel("a")], [server("s")], {
      tunnelFolders: [folder("f")],
      embeddedServerFolders: [folder("g")],
    });
    await render();
    openMenu("services-more");
    act(() => q("services-list-collapse-all")!.click());
    expect(tunnelFolderActions.setExpanded).toHaveBeenCalledWith(["f"], false);
    expect(serverFolderActions.setExpanded).toHaveBeenCalledWith(["g"], false);
  });

  it("leaves Collapse / Expand all out of the '…' while no group has a folder (#9894)", async () => {
    seed([tunnel("a")], [server("s")]);
    await render();
    openMenu("services-more");
    expect(q("services-list-collapse-all")).toBeNull();
    expect(q("services-list-expand-all")).toBeNull();
    expect(q("services-list-sort-by-name")).not.toBeNull();
  });

  it("shows a match inside its closed folder while searching, and stores nothing", async () => {
    seed([tunnel("in", { folderId: "f", name: "Shop db" }), tunnel("top")], [], {
      tunnelFolders: [folder("f", null, false)],
    });
    await render();
    const search =
      q("services-search")!.querySelector("input") ?? (q("services-search") as HTMLInputElement);
    typeInto(search as HTMLInputElement, "shop");
    expect(shown()).toEqual(["service-group-tunnels", "service-folder-toggle-f", "tunnel-item-in"]);
    expect(tunnelFolderActions.toggle).not.toHaveBeenCalled();
  });
});

describe("each group's folders — focus after a menu Move to folder (#10020)", () => {
  /** The store's move, which the mocked folder actions leave out. */
  function movesTunnels(): void {
    tunnelFolderActions.moveItemsToFolder.mockImplementation((ids: string[], to: string | null) =>
      useAppStore.setState((s) => ({
        tunnels: s.tunnels.map((t) =>
          ids.includes(t.id) ? { ...t, folderId: to ?? undefined } : t
        ),
      }))
    );
  }

  it("focuses the closed folder a service was moved into", async () => {
    seed([tunnel("a"), tunnel("b")], [], { tunnelFolders: [folder("f", null, false)] });
    movesTunnels();
    await render();

    await moveToFolderByKeys(q("tunnel-item-a")!, "tunnel-ctx-move-folder-a", "f");

    expect(tunnelFolderActions.moveItemsToFolder).toHaveBeenCalledWith(["a"], "f");
    expect(q("tunnel-item-a")).toBeNull();
    expect(document.activeElement).toBe(q("service-folder-toggle-f"));
  });

  it("keeps focus on the moved service when the folder is open", async () => {
    seed([tunnel("a"), tunnel("b")], [], { tunnelFolders: [folder("f")] });
    movesTunnels();
    await render();

    await moveToFolderByKeys(q("tunnel-item-a")!, "tunnel-ctx-move-folder-a", "f");

    expect(document.activeElement).toBe(q("tunnel-item-a"));
  });
});
