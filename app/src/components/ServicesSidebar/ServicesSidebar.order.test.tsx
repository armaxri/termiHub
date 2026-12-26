/**
 * The Services list in the user's order (#9278): each kind's group moves its
 * rows by the move keys and the menu's Move up / down, the same as every list
 * with a user order, and stores the order through its kind's reorder action.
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
import { chooseInRowMore, openRowMore } from "@/test/sharedRow";
import type { EmbeddedServerConfig } from "@/types/embeddedServer";
import type { TunnelConfig } from "@/types/tunnel";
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
const reorderTunnels = vi.fn(() => Promise.resolve());
const reorderEmbeddedServers = vi.fn(() => Promise.resolve());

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

function moveKey(el: HTMLElement, key: "ArrowUp" | "ArrowDown") {
  act(() => el.focus());
  const event = new KeyboardEvent("keydown", {
    key,
    ctrlKey: true,
    metaKey: true,
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  act(() => void el.dispatchEvent(event));
}

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    reorderTunnels,
    reorderEmbeddedServers,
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

describe("the user's order (#9278)", () => {
  it("shows each group in the order it is stored, not by name", async () => {
    seed([tunnel("z", { name: "Zulu" }), tunnel("a", { name: "Alpha" })]);
    await render();
    expect(shown()).toEqual(["service-group-tunnels", "tunnel-item-z", "tunnel-item-a"]);
  });

  it("moves a tunnel with the move keys, within its group", async () => {
    seed([tunnel("a"), tunnel("b"), tunnel("c")], [server("s")]);
    await render();
    moveKey(q("tunnel-item-a")!, "ArrowDown");
    expect(reorderTunnels).toHaveBeenCalledWith(0, 1);
    // The last tunnel does not move into the file servers.
    moveKey(q("tunnel-item-c")!, "ArrowDown");
    expect(reorderTunnels).toHaveBeenCalledTimes(1);
    expect(reorderEmbeddedServers).not.toHaveBeenCalled();
  });

  it("moves a file server with the row menu's Move up", async () => {
    seed([tunnel("a")], [server("s"), server("t")]);
    await render();
    await chooseInRowMore("server-more-t", "server-more-move-up-t");
    expect(reorderEmbeddedServers).toHaveBeenCalledWith(1, 0);
    expect(reorderTunnels).not.toHaveBeenCalled();
  });

  it("offers no Move up on the first row of a group", async () => {
    seed([tunnel("a"), tunnel("b")]);
    await render();
    await openRowMore("tunnel-more-a");
    expect(q("tunnel-more-move-up-a")?.hasAttribute("data-disabled")).toBe(true);
    await chooseInRowMore("tunnel-more-a", "tunnel-more-move-down-a");
    expect(reorderTunnels).toHaveBeenCalledWith(0, 1);
  });

  it("moves a chained pair as one: the hop has no move of its own", async () => {
    seed([
      tunnel("p", { host: { kind: "agent", agentId: "edge" } }),
      tunnel("h", { companionOf: "p" }),
      tunnel("x"),
    ]);
    await render();
    moveKey(q("tunnel-item-h")!, "ArrowUp");
    expect(reorderTunnels).not.toHaveBeenCalled();
    moveKey(q("tunnel-item-x")!, "ArrowUp");
    // Swapped with the pair's parent, in the full stored order.
    expect(reorderTunnels).toHaveBeenCalledWith(2, 0);
  });
});
