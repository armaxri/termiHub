/**
 * Multi-select in the Services list (#9698): the selection Connections,
 * Automations and Workspaces have (#6838, #9685), within one group. Shift/
 * Ctrl/Cmd+click select, the "N selected · Clear" line counts them, and the
 * row menu's bulk Move to folder and Delete act on the whole selection. The
 * store's bulk deletes are stand-ins here; `serviceDeleteUndo.test.ts` pins
 * their one Undo.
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
import { pressEscapeInDialog } from "@/test/escapeInDialog";
import { withTooltip } from "@/test/tooltip";
import { openRowMore } from "@/test/sharedRow";
import type { EmbeddedServerConfig } from "@/types/embeddedServer";
import type { TunnelConfig, TunnelState } from "@/types/tunnel";
import type { ListFolder } from "@/types/generated/ListFolder";
import type { FolderListActions } from "@/store/folderListActions";
import { useSidebarSections } from "@/components/Sidebar/sidebarSections";
import { ServicesSidebar } from "./ServicesSidebar";
import { useServicesView } from "./servicesView";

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

function server(id: string): EmbeddedServerConfig {
  return {
    id,
    name: `Server ${id}`,
    serverType: "http",
    rootDirectory: "/srv/share",
    bindHost: "127.0.0.1",
    port: 8080,
    autoStart: false,
    readOnly: true,
  };
}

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

let container: HTMLDivElement;
let root: Root;
let tunnelFolderActions = folderActions();
const deleteTunnels = vi.fn((_ids: readonly string[]) => Promise.resolve());
const deleteEmbeddedServers = vi.fn((_ids: readonly string[]) => Promise.resolve());
const startTunnel = vi.fn((_id: string) => Promise.resolve());
const stopTunnel = vi.fn((_id: string) => Promise.resolve());
const reconnectTunnel = vi.fn((_id: string) => Promise.resolve());
const startEmbeddedServer = vi.fn((_id: string) => Promise.resolve());

function seed(running: string[] = []) {
  const tunnels = [tunnel("a"), tunnel("b"), tunnel("c")];
  const servers = [server("s"), server("t")];
  useAppStore.setState({
    tunnels,
    tunnelStates: Object.fromEntries(
      tunnels.map(({ id }): [string, TunnelState] => [
        id,
        {
          tunnelId: id,
          status: running.includes(id) ? "connected" : "disconnected",
          stats: STATS,
        },
      ])
    ),
    embeddedServers: servers,
    embeddedServerStates: Object.fromEntries(
      servers.map(({ id }) => [id, { serverId: id, status: "stopped", stats: STATS }])
    ),
    tunnelFolders: [{ id: "f", name: "F f", parentId: null, isExpanded: true }],
  });
}

const render = async () => {
  await act(async () => root.render(withTooltip(<ServicesSidebar />)));
  await flushAsync();
};
const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const selected = () =>
  Array.from(container.querySelectorAll('[role="treeitem"][aria-selected="true"]')).map((el) =>
    el.getAttribute("data-testid")
  );

function click(testId: string, init: MouseEventInit = {}): void {
  const el = q(testId)!;
  act(() => {
    el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, ...init }));
    el.focus();
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
  });
}

function key(el: HTMLElement, init: KeyboardEventInit): void {
  act(() => {
    el.focus();
    el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  tunnelFolderActions = folderActions();
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    tunnelFolderActions,
    embeddedServerFolderActions: folderActions(),
    deleteTunnels,
    deleteEmbeddedServers,
    startTunnel,
    stopTunnel,
    reconnectTunnel,
    startEmbeddedServer,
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

describe("service multi-select (#9698)", () => {
  it("selects a range with Shift+click and toggles with Ctrl/Cmd+click", async () => {
    seed();
    await render();
    click("tunnel-item-a");
    click("tunnel-item-c", { shiftKey: true });
    expect(selected()).toEqual(["tunnel-item-a", "tunnel-item-b", "tunnel-item-c"]);
    expect(q("service-selection-count")!.textContent).toContain("3 selected");
    click("tunnel-item-b", { metaKey: true });
    expect(selected()).toEqual(["tunnel-item-a", "tunnel-item-c"]);
    click("tunnel-item-b", { ctrlKey: true });
    expect(selected()).toEqual(["tunnel-item-a", "tunnel-item-b", "tunnel-item-c"]);
    act(() => q("service-selection-clear")!.click());
    expect(q("service-selection-count")).toBeNull();
  });

  it("never spans both groups: a row of the other group starts a new selection", async () => {
    seed();
    await render();
    click("tunnel-item-b");
    click("tunnel-item-c", { metaKey: true });
    expect(selected()).toEqual(["tunnel-item-b", "tunnel-item-c"]);
    click("server-item-s", { metaKey: true });
    expect(selected()).toEqual(["server-item-s"]);
    click("server-item-t", { shiftKey: true });
    expect(selected()).toEqual(["server-item-s", "server-item-t"]);
    click("tunnel-item-a", { shiftKey: true });
    expect(selected()).toEqual(["tunnel-item-a"]);
    // Ctrl/Cmd+A selects the whole group of the selection, never the other.
    key(q("tunnel-item-a")!, { key: "a", ctrlKey: true });
    expect(selected()).toEqual(["tunnel-item-a", "tunnel-item-b", "tunnel-item-c"]);
  });

  it("deletes the selection after one confirm that names them and what runs", async () => {
    seed(["b"]);
    await render();
    click("tunnel-item-a");
    click("tunnel-item-b", { shiftKey: true });
    await openRowMore("tunnel-more-b");
    expect(q("tunnel-bulk-delete")!.textContent).toContain("Delete 2 tunnels…");
    // Single-row entries are left out of a bulk menu.
    expect(q("tunnel-more-rename-b")).toBeNull();
    act(() => q("tunnel-bulk-delete")!.click());
    const dialog = q("confirm-delete-dialog")!.textContent ?? "";
    expect(dialog).toContain("Delete 2 tunnels?");
    expect(dialog).toContain("“Tunnel a”, “Tunnel b”.");
    expect(dialog).toContain("“Tunnel b” is running. Deleting stops it.");
    // A bulk delete always asks: no "Don't ask again".
    expect(document.querySelector('[data-testid$="dont-ask-again"]')).toBeNull();
    act(() => q("confirm-delete-confirm")!.click());
    await flushAsync();
    expect(deleteTunnels).toHaveBeenCalledWith(["a", "b"]);
    expect(q("service-selection-count")).toBeNull();
  });

  it("Delete on a selected row deletes the whole selection", async () => {
    seed();
    await render();
    click("server-item-s");
    click("server-item-t", { shiftKey: true });
    key(q("server-item-t")!, { key: "Delete" });
    expect(q("confirm-delete-dialog")!.textContent).toContain("Delete 2 file servers?");
    act(() => q("confirm-delete-confirm")!.click());
    await flushAsync();
    expect(deleteEmbeddedServers).toHaveBeenCalledWith(["s", "t"]);
  });

  it("moves the whole selection into a folder of its group from the row menu", async () => {
    seed();
    await render();
    click("tunnel-item-a");
    click("tunnel-item-c", { metaKey: true });
    await openRowMore("tunnel-more-a");
    const trigger = q("tunnel-bulk-move-folder")!;
    expect(trigger.textContent).toContain("Move 2 to folder");
    act(() => trigger.click());
    act(() =>
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))
    );
    act(() => q("tunnel-bulk-move-folder-f")!.click());
    expect(tunnelFolderActions.moveItemsToFolder).toHaveBeenCalledWith(["a", "c"], "f");
    expect(q("service-selection-count")).toBeNull();
  });

  it("keeps the single-row menu for a row outside the selection", async () => {
    seed();
    await render();
    click("tunnel-item-a");
    click("tunnel-item-b", { shiftKey: true });
    await openRowMore("tunnel-more-c");
    expect(q("tunnel-bulk-delete")).toBeNull();
    expect(q("tunnel-more-rename-c")).not.toBeNull();
  });

  it("Escape in the bulk-delete confirm keeps the selection (#9721)", async () => {
    seed();
    await render();
    click("tunnel-item-a");
    click("tunnel-item-c", { shiftKey: true });
    expect(q("service-selection-count")!.textContent).toContain("3 selected");
    key(q("tunnel-item-c")!, { key: "Delete" });
    const dialog = q("confirm-delete-dialog")!;
    expect(dialog.textContent).toContain("Delete 3 tunnels?");
    pressEscapeInDialog(dialog);
    await flushAsync();
    expect(q("confirm-delete-dialog")).toBeNull();
    expect(selected()).toEqual(["tunnel-item-a", "tunnel-item-b", "tunnel-item-c"]);
    expect(q("service-selection-count")!.textContent).toContain("3 selected");
  });

  it("Escape on a list row clears the selection, Escape elsewhere does not (#9721)", async () => {
    seed();
    await render();
    click("tunnel-item-a");
    click("tunnel-item-c", { shiftKey: true });
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(selected()).toEqual(["tunnel-item-a", "tunnel-item-b", "tunnel-item-c"]);
    key(q("tunnel-item-c")!, { key: "Escape" });
    // The bulk is gone; only the focused row stays drawn picked (#8143).
    expect(selected()).toEqual(["tunnel-item-c"]);
    expect(q("service-selection-count")).toBeNull();
  });

  it("announces the count through a region mounted before any selection, and the clear (#9722)", async () => {
    seed();
    await render();
    const region = q("service-selection-announcement");
    expect(region).not.toBeNull();
    expect(region!.textContent).toBe("");
    click("tunnel-item-a");
    click("tunnel-item-b", { shiftKey: true });
    expect(q("service-selection-announcement")).toBe(region);
    expect(region!.textContent).toBe("2 services selected");
    act(() => q("service-selection-clear")!.click());
    expect(q("service-selection-announcement")).toBe(region);
    expect(region!.textContent).toBe("Selection cleared");
  });
});

describe("service multi-select run actions (#9818)", () => {
  const entries = async (moreTestId: string) =>
    (await openRowMore(moreTestId)).map((entry) => entry.trim());

  it("names the count each run item acts on, first in the bulk menu", async () => {
    seed(["b"]);
    await render();
    click("tunnel-item-a");
    click("tunnel-item-c", { shiftKey: true });
    await entries("tunnel-more-a");
    expect(q("tunnel-bulk-start")!.textContent).toContain("Start 2 (1 is already running)");
    expect(q("tunnel-bulk-stop")!.textContent).toContain("Stop 1 (2 are already stopped)");
    expect(q("tunnel-bulk-restart")!.textContent).toContain("Restart 1 (2 are not running)");
    const menu = q("tunnel-bulk-start")!.closest('[role="menu"]')!;
    const first = menu.querySelector('[role="menuitem"], [role="separator"]');
    expect(first!.getAttribute("data-testid")).toBe("tunnel-bulk-start");
  });

  it("starts only the stopped services of the selection", async () => {
    seed(["b"]);
    await render();
    click("tunnel-item-a");
    click("tunnel-item-c", { shiftKey: true });
    await openRowMore("tunnel-more-a");
    act(() => q("tunnel-bulk-start")!.click());
    await flushAsync();
    expect(startTunnel.mock.calls.map(([id]) => id).sort()).toEqual(["a", "c"]);
    expect(stopTunnel).not.toHaveBeenCalled();
  });

  it("starts the selected file servers, in their own group", async () => {
    seed();
    await render();
    click("server-item-s");
    click("server-item-t", { shiftKey: true });
    await openRowMore("server-more-s");
    expect(q("server-bulk-start")!.textContent).toContain("Start 2");
    act(() => q("server-bulk-start")!.click());
    await flushAsync();
    expect(startEmbeddedServer.mock.calls.map(([id]) => id).sort()).toEqual(["s", "t"]);
    expect(startTunnel).not.toHaveBeenCalled();
  });

  it("stops the running ones of the selection after one confirm, as Stop all asks", async () => {
    seed(["a", "b"]);
    await render();
    click("tunnel-item-a");
    click("tunnel-item-c", { shiftKey: true });
    await openRowMore("tunnel-more-a");
    act(() => q("tunnel-bulk-stop")!.click());
    await flushAsync();
    const dialog = q("confirm-service-lifecycle-dialog")!;
    expect(dialog.textContent).toContain("Stop 2 running services?");
    expect(stopTunnel).not.toHaveBeenCalled();
    act(() => q("confirm-service-lifecycle-confirm")!.click());
    await flushAsync();
    expect(stopTunnel.mock.calls.map(([id]) => id).sort()).toEqual(["a", "b"]);
  });

  it("restarts the running ones of the selection after one confirm", async () => {
    seed(["a", "c"]);
    await render();
    click("tunnel-item-a");
    click("tunnel-item-c", { shiftKey: true });
    await openRowMore("tunnel-more-a");
    act(() => q("tunnel-bulk-restart")!.click());
    await flushAsync();
    const dialog = q("confirm-service-lifecycle-dialog")!;
    expect(dialog.textContent).toContain("Restart 2 running services?");
    expect(q("confirm-service-lifecycle-confirm")!.textContent).toContain("Restart 2");
    act(() => q("confirm-service-lifecycle-confirm")!.click());
    await flushAsync();
    expect(reconnectTunnel.mock.calls.map(([id]) => id).sort()).toEqual(["a", "c"]);
    expect(stopTunnel).not.toHaveBeenCalled();
  });

  it("turns off Stop and Restart, saying why, while none of the selection runs", async () => {
    seed();
    await render();
    click("tunnel-item-a");
    click("tunnel-item-b", { shiftKey: true });
    await openRowMore("tunnel-more-a");
    expect(q("tunnel-bulk-stop")!.getAttribute("aria-disabled")).toBe("true");
    expect(q("tunnel-bulk-restart")!.getAttribute("aria-disabled")).toBe("true");
    expect(q("tunnel-bulk-start")!.getAttribute("aria-disabled")).not.toBe("true");
  });

  it("says an unlinked tunnel needs an SSH connection, never 'Start 0' (#9969)", async () => {
    seed(["a"]);
    const states = useAppStore.getState().tunnelStates;
    useAppStore.setState({
      tunnelStates: { ...states, b: { ...states.b, status: "missingConnection" } },
    });
    await render();
    click("tunnel-item-a");
    click("tunnel-item-b", { shiftKey: true });
    await openRowMore("tunnel-more-a");
    const start = q("tunnel-bulk-start")!;
    expect(start.getAttribute("aria-disabled")).toBe("true");
    expect(start.textContent).not.toContain("Start 0");
    expect(start.querySelector(".ui-menu__description")!.textContent).toBe(
      "1 is already running, 1 needs an SSH connection chosen"
    );
  });

  it("Space on a row of the selection starts the stopped ones of the selection", async () => {
    seed(["b"]);
    await render();
    click("tunnel-item-a");
    click("tunnel-item-c", { shiftKey: true });
    key(q("tunnel-item-c")!, { key: " " });
    await flushAsync();
    expect(startTunnel.mock.calls.map(([id]) => id).sort()).toEqual(["a", "c"]);
  });

  it("shows the count line under the header of the selection's group, as Automations does", async () => {
    seed();
    await render();
    click("server-item-s");
    click("server-item-t", { shiftKey: true });
    const line = q("service-selection-count")!;
    const header = q("service-group-file-servers")!;
    const firstRow = q("server-item-s")!;
    expect(header.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.compareDocumentPosition(firstRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The tunnels' header stays above both: the line belongs to the file servers.
    const tunnels = q("service-group-tunnels")!;
    expect(line.compareDocumentPosition(tunnels) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });
});
