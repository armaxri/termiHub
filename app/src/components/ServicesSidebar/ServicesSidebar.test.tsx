/** The Services sidebar (#6028): groups, search, numbers, New, keys, held order. */
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useEditorViews } from "@/components/ServiceEditor/editorView";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

const { connectAgent } = vi.hoisted(() => ({ connectAgent: vi.fn(() => Promise.resolve(true)) }));
vi.mock("@/utils/connectAgent", () => ({ connectAgentWithCredentials: connectAgent }));
const { keepEmbeddedServerRunning } = vi.hoisted(() => ({
  keepEmbeddedServerRunning: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/services/embeddedServerApi", () => ({
  listNetworkInterfaces: vi.fn(() => Promise.resolve([])),
  keepEmbeddedServerRunning,
}));

import { toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { seedConnectionsRegion } from "@/test/connectionsHarness";
import { flushAsync } from "@/test/flushAsync";
import { withTooltip } from "@/test/tooltip";
import type { EmbeddedServerConfig, ServerStatus } from "@/types/embeddedServer";
import type { TunnelConfig, TunnelStatus } from "@/types/tunnel";
import { ServicesSidebar } from "./ServicesSidebar";
import { useServicesView } from "./servicesView";
import { useSidebarSections } from "@/components/Sidebar/sidebarSections";
import { chooseInRowMore, openRowMore, rowMark, rowTip } from "@/test/sharedRow";

const EDGE = { kind: "agent", agentId: "edge" } as const;
const STATS = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };
const AWAY = { error: "why", cause: "agentOffline" } as const;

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
const openTunnelEditorTab = vi.fn();
const openConnectionEditorTab = vi.fn();
const openServerEditorTab = vi.fn();

function seed(
  tunnels: [TunnelConfig, TunnelStatus, object?][],
  servers: [EmbeddedServerConfig, ServerStatus, object?][] = []
) {
  useAppStore.setState({
    tunnels: tunnels.map(([config]) => config),
    tunnelStates: Object.fromEntries(
      tunnels.map(([{ id }, status, more]) => [id, { tunnelId: id, status, stats: STATS, ...more }])
    ),
    embeddedServers: servers.map(([config]) => config),
    embeddedServerStates: Object.fromEntries(
      servers.map(([{ id }, status, more]) => [id, { serverId: id, status, stats: STATS, ...more }])
    ),
  });
}

const render = async () => {
  await act(async () => root.render(withTooltip(<ServicesSidebar />)));
  await flushAsync();
};
const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const click = async (testId: string) => {
  await act(async () => q(testId)!.click());
  await flushAsync();
};
const items = () => Array.from(container.querySelectorAll<HTMLElement>("[role=treeitem]"));
const shown = () => items().map((item) => item.getAttribute("data-testid"));

function key(el: HTMLElement, name: string) {
  const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
  act(() => void el.dispatchEvent(event));
}

async function search(text: string) {
  const input = q("services-search") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function openNew() {
  await act(async () =>
    q("service-new-btn")!.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 })
    )
  );
  await flushAsync();
}

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    openTunnelEditorTab,
    openConnectionEditorTab,
    openServerEditorTab,
  });
  useServicesView.setState(useServicesView.getInitialState());
  useSidebarSections.setState({ choices: {} });
  seedAgentsRegion({ remoteAgents: [{ id: "edge", name: "Edge box", config: {} } as never] });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useAppStore.setState(useAppStore.getInitialState());
});

describe("both kinds in one list", () => {
  it("says how many run once when one group holds every service (#6320)", async () => {
    seed([[tunnel("a"), "disconnected"]], []);
    await render();
    // The group's line says it; the counts above would say it again.
    expect(q("services-counts")).toBeNull();
    expect(q("service-group-tunnels")?.textContent).toBe("SSH tunnels0 of 1 running");
  });

  it("says a problem of one group once in the list (#6320)", async () => {
    seed([[tunnel("a"), "error"]], []);
    await render();
    // Once, in the counts above: pressing it shows only the errors (#6326).
    expect(q("services-counts")?.textContent).toContain("1 error");
    expect(q("service-count-error")).not.toBeNull();
    expect(container.textContent?.split("1 error")).toHaveLength(2);
  });

  it("in two groups with their numbers", async () => {
    seed(
      [
        [tunnel("a"), "connected"],
        [tunnel("b"), "disconnected"],
      ],
      [[server("s"), "running"]]
    );
    await render();
    expect(shown()).toEqual([
      "service-group-tunnels",
      "tunnel-item-a",
      "tunnel-item-b",
      "service-group-file-servers",
      "server-item-s",
    ]);
    expect(q("service-group-tunnels")?.textContent).toBe("SSH tunnels1 of 2 running");
    expect(q("service-group-file-servers")?.textContent).toBe("File servers1 of 1 running");
    // The group lines say how many run; nothing above says it again (#6342).
    expect(q("services-counts")).toBeNull();
    expect(q("services-list")?.getAttribute("role")).toBe("tree");
    expect(items().map((item) => item.getAttribute("aria-level"))).toEqual([
      "1",
      "2",
      "2",
      "1",
      "2",
    ]);
  });

  it("the numbers show only their rows, of both kinds", async () => {
    seed(
      [
        [tunnel("a"), "connected"],
        [tunnel("b"), "error"],
      ],
      [[server("s"), "error"]]
    );
    await render();
    // Only what needs a look: how many run is on the group lines (#6342).
    expect(q("services-counts")?.textContent).toBe("2 errors");
    await click("service-count-error");
    expect(shown()).toEqual([
      "service-group-tunnels",
      "tunnel-item-b",
      "service-group-file-servers",
      "server-item-s",
    ]);
    expect(q("service-count-error")?.getAttribute("aria-pressed")).toBe("true");
    // What is shown, and how to see all again (#6076).
    expect(q("services-shown")?.textContent).toBe("Only errors.Show all");
    expect(q("service-group-tunnels")?.textContent).toContain("1 match");
    await click("service-count-error");
    expect(items()).toHaveLength(5);
    expect(q("services-shown")).toBeNull();
    expect(q("service-count-running")).toBeNull();
  });

  it("a group says its problems, also while it is closed (#6076)", async () => {
    const store = { error: "The store is locked.", cause: "storeLocked" } as const;
    seed(
      [
        [tunnel("a"), "connected"],
        [tunnel("b"), "waiting", store],
        [tunnel("c"), "error"],
        [tunnel("d"), "reconnecting"],
      ],
      [[server("s"), "running"]]
    );
    await render();
    const says = (group: string) =>
      q(`service-group-${group}`)?.querySelector(".sidebar-group-count")?.textContent;
    // The two worst; all of them in the tooltip.
    expect(says("tunnels")).toBe("1 error · 1 reconnecting");
    expect(says("file-servers")).toBe("1 of 1 running");
    // The error count leads with the failure octagon its rows draw, not a dot (#8419).
    const count = q("service-group-tunnels")?.querySelector(".sidebar-group-count__problem--error");
    expect(count?.querySelector('svg[data-icon="failure"]')).not.toBeNull();
    expect(count?.querySelector(".status-dot")).toBeNull();
    await click("service-group-tunnels");
    expect(says("tunnels")).toBe("1 error · 1 reconnecting");
    await act(async () => q("service-group-tunnels")!.focus());
    await flushAsync();
    expect(document.querySelector("[role=tooltip]")?.textContent).toBe(
      "1 of 4 running · 1 error · 1 reconnecting · 1 waiting"
    );
    // A new problem changes the line, and does not open the group.
    await act(async () =>
      useAppStore.setState((s) => ({
        embeddedServerStates: { s: { ...s.embeddedServerStates["s"], status: "error" } },
      }))
    );
    expect(says("file-servers")).toBe("1 error");
    expect(q("tunnel-item-a")).toBeNull();
  });

  it.each([
    ["ssh tunnel", "tunnel"],
    ["ssh -L", "tunnel"],
    ["port forwarding", "tunnel"],
    ["SSH tunnels", "tunnel"],
    ["file server", "server"],
    ["file servers", "server"],
    ["web server", "server"],
    ["browser", "server"],
    ["error", "server"],
    ["stopped", "tunnel"],
  ])("the search for %j finds the %s (#6076)", async (text, kind) => {
    seed([[tunnel("a"), "disconnected"]], [[server("s"), "error"]]);
    await render();
    await search(text);
    expect(items().filter((item) => item.dataset.testid?.includes("-item-"))).toHaveLength(1);
    expect(q(`${kind}-item-${kind === "tunnel" ? "a" : "s"}`)).not.toBeNull();
    // The one count beside the field, as every view's (#8570).
    expect(q("services-search-count")?.textContent).toBe("1 match");
    expect(q("services-shown")).toBeNull();
    expect(q("services-counts")).toBeNull();
  });

  it("shows the text a search matched under the name, when not the name (#8570)", async () => {
    seed([[tunnel("a"), "disconnected"]], [[server("s"), "error"]]);
    await render();
    await search("ssh -L");
    const line = q("search-hit-tunnel-item-a");
    expect(line?.querySelector("mark.search-match")?.textContent?.toLowerCase()).toBe("ssh -l");
    expect(q("tunnel-item-a")?.className).toContain("connection-tree__item--described");
  });

  it("the search goes with a number", async () => {
    seed(
      [
        [tunnel("a"), "error"],
        [tunnel("b"), "error"],
      ],
      [[server("s"), "stopped"]]
    );
    await render();
    await click("service-count-error");
    await search("tunnel b");
    expect(q("services-shown")?.textContent).toBe("Only errors.Show all");
    expect(q("services-search-count")?.textContent).toBe("1 match");
    expect(q("service-group-tunnels")?.textContent).toContain("1 match");
  });

  it("the search finds in both, and says when there is nothing", async () => {
    seed([[tunnel("a"), "disconnected"]], [[server("s"), "stopped"]]);
    await render();
    await search("/srv/share");
    expect(shown()).toEqual(["service-group-file-servers", "server-item-s"]);
    await search("5432");
    expect(shown()).toEqual(["service-group-tunnels", "tunnel-item-a"]);
    await search("zzz");
    // The one no-results state (#7904).
    expect(q("services-none")?.querySelector(".ui-empty__title")?.textContent).toBe(
      "No services match “zzz”."
    );
    // One no-results state in every view: no hint line of its own (#8175).
    expect(q("services-none")?.querySelector(".ui-empty__description")).toBeNull();
    await click("services-search-clear");
    expect(items()).toHaveLength(4);
  });
});

describe("around it (#6028, slice 6)", () => {
  it("opens Open connections from its toolbar", async () => {
    seed([[tunnel("a"), "connected"]]);
    await render();
    await click("services-open-connections");
    expect(useServicesView.getState().openConnections).toBe(true);
    useServicesView.getState().setOpenConnections(false);
  });

  it("takes up a Stop all asked for elsewhere, once", async () => {
    const stopTunnel = vi.fn(() => Promise.resolve());
    useAppStore.setState({ stopTunnel });
    seed([[tunnel("a"), "connected"]]);
    useServicesView.getState().requestStopAll();
    await render();
    expect(stopTunnel).toHaveBeenCalledWith("a");
    expect(useServicesView.getState().stopAllRequested).toBe(false);
    await render();
    expect(stopTunnel).toHaveBeenCalledTimes(1);
  });
});

/** The names of the services the Stop all confirm lists, each in its shared row (#9040). */
function stopAllNames(dialog: Element | null | undefined): (string | null)[] {
  expect(dialog?.querySelectorAll("li")).toHaveLength(0);
  return Array.from(dialog?.querySelectorAll(".oc-row .oc-row__name") ?? []).map(
    (name) => name.textContent
  );
}

describe("Stop all (#6028, slice 11)", () => {
  const stopTunnel = vi.fn(() => Promise.resolve());
  const stopEmbeddedServer = vi.fn(() => Promise.resolve());
  const open = { stats: { ...STATS, activeConnections: 2 } };
  beforeEach(() => useAppStore.setState({ stopTunnel, stopEmbeddedServer }));

  it("stops what runs, starts or waits, and asks first when something is open", async () => {
    seed(
      [
        [tunnel("a"), "connected", open],
        [tunnel("b"), "waiting"],
        [tunnel("off"), "disconnected"],
      ],
      [[server("s"), "running"]]
    );
    await render();
    await click("services-stop-all");
    expect(stopTunnel).not.toHaveBeenCalled();
    // It says how many stop, and lists who it cuts off (#6117, #7875).
    const dialog = q("confirm-service-lifecycle-dialog");
    // One of them waits: the title does not call it running (#8789).
    expect(dialog?.textContent).toContain("Stop 3 services?");
    expect(dialog?.textContent).not.toContain("running services");
    expect(dialog?.textContent).toContain("1 is in use. Stopping cuts off who is connected:");
    // Each in the Quit dialog's row (#9040), never a plain bullet.
    expect(stopAllNames(dialog)).toEqual(["Tunnel a"]);
    expect(
      dialog?.querySelector('[data-testid="confirm-service-lifecycle-service-a"]')
    ).not.toBeNull();
    await click("confirm-service-lifecycle-confirm");
    expect(stopTunnel.mock.calls).toEqual([["a"], ["b"]]);
    expect(stopEmbeddedServer).toHaveBeenCalledWith("s");
  });

  // #8789: the hop is named after its parent, as the Quit dialog names it.
  it("names a hop after its parent, as the Quit dialog does", async () => {
    seed([
      [tunnel("a", { name: "Shop database", host: EDGE }), "connected"],
      [
        tunnel("hop", { name: "Shop database (hop on this computer)", companionOf: "a" }),
        "connected",
        open,
      ],
    ]);
    await render();
    await click("services-stop-all");
    const dialog = q("confirm-service-lifecycle-dialog");
    expect(stopAllNames(dialog)).toEqual(["Shop database (hop on this computer)"]);
    // Its row draws the link of a hop, as the Quit dialog's does (#9040).
    expect(
      dialog?.querySelector('[data-testid="confirm-service-lifecycle-service-hop"]')?.className
    ).toContain("oc-row--indent");
  });

  it("asks even when nobody is connected, once two or more run (#7875)", async () => {
    seed([[tunnel("a"), "connected"]], [[server("s"), "running"]]);
    await render();
    await click("services-stop-all");
    expect(stopTunnel).not.toHaveBeenCalled();
    const dialog = q("confirm-service-lifecycle-dialog");
    expect(dialog?.textContent).toContain("Stop 2 running services?");
    expect(dialog?.textContent).toContain("Nobody is connected to them now.");
    await click("confirm-service-lifecycle-confirm");
    expect(stopTunnel).toHaveBeenCalledWith("a");
    expect(stopEmbeddedServer).toHaveBeenCalledWith("s");
  });

  it("stops one idle service at once, and is off when nothing runs", async () => {
    seed([[tunnel("a"), "connected"]]);
    await render();
    await click("services-stop-all");
    expect(stopTunnel).toHaveBeenCalledWith("a");
    act(() => seed([[tunnel("a"), "disconnected"]]));
    await flushAsync();
    expect(
      q("services-stop-all")?.hasAttribute("disabled") ||
        q("services-stop-all")?.getAttribute("aria-disabled") === "true"
    ).toBe(true);
  });

  it("says when not every one could be stopped", async () => {
    const error = vi.spyOn(toast, "error");
    stopTunnel.mockRejectedValueOnce(new Error("no"));
    seed([[tunnel("a"), "connected"]]);
    await render();
    await click("services-stop-all");
    await flushAsync();
    expect(error).toHaveBeenCalledWith("Not every service could be stopped", { description: "no" });
    error.mockRestore();
  });
});

describe("an offline agent", () => {
  it("is said once, and connected from there", async () => {
    seed([
      [tunnel("a", { host: EDGE }), "notReachable", AWAY],
      [tunnel("b", { host: EDGE }), "waiting", { ...AWAY, error: "Starts until 14:32." }],
    ]);
    await render();
    // Inside its group, not above it (#9279).
    expect(shown()).toEqual([
      "service-group-tunnels",
      "service-agent-tunnel-edge",
      "tunnel-item-a",
      "tunnel-item-b",
    ]);
    // The shared tree row (#8147): its name and the one "Offline" mark; the
    // count and what its services do are its tooltip.
    expect(q("service-agent-tunnel-edge")?.textContent).toBe("Edge boxOffline");
    expect(q("service-agent-tunnel-edge")?.closest(".tree-list-row")).not.toBeNull();
    expect(rowMark("service-agent-tunnel-edge")).toBe("Offline · 2 services");
    expect(rowTip("service-agent-tunnel-edge")).toEqual([
      "Offline · 2 services",
      "Services on this agent may still be running; termiHub cannot check until it connects.",
      "Start when it connects: 1 tunnel",
      "May still run there: 1 tunnel",
    ]);
    expect(q("service-agent-tunnel-edge")?.getAttribute("aria-level")).toBe("2");
    // The icon and size of the same agent in Connections (#8163).
    // It opens and closes as an agent in Connections does: the tree's chevron first.
    const [chevron, icon] = Array.from(q("service-agent-tunnel-edge")!.querySelectorAll("svg"));
    expect(chevron.getAttribute("class")).toContain("connection-tree__chevron");
    expect(q("service-agent-tunnel-edge")?.getAttribute("aria-expanded")).toBe("true");
    expect(icon.getAttribute("class")).toContain("lucide-server");
    expect(icon.getAttribute("width")).toBe(String(ICON_SIZE.sm));
    // Every row says its state (#9279): the offline one "Offline", as a lone
    // offline row does, with why in its accessible name; the waiting one its own.
    expect(q("tunnel-item-a")!.querySelector(".tree-row-mark")?.textContent).toBe("Offline");
    expect(q("tunnel-item-a")?.getAttribute("aria-label")).toBe("Tunnel a, Offline");
    expect(rowMark("tunnel-item-a")).toMatch(/^Offline · /);
    expect(q("tunnel-item-b")!.querySelector(".tree-row-mark")?.textContent).toBe("Waiting");
    // Connect agent is its hover action, as Connect is on a connection.
    expect(q("service-agent-connect-tunnel-edge")?.classList).toContain("connection-tree__connect");
    for (const id of ["a", "b"]) {
      expect(q(`tunnel-machine-${id}`)).toBeNull();
      // A level below the agent's line.
      expect(q(`tunnel-item-${id}`)?.getAttribute("aria-level")).toBe("3");
    }
    // Why it cannot be reached is its own mark's (#9279), and Connect agent its fix.
    expect(q("tunnel-reason-a")).not.toBeNull();
    expect(rowMark("tunnel-item-b")).toContain("Starts until 14:32.");
    await click("service-agent-connect-tunnel-edge");
    expect(connectAgent.mock.calls[0]).toEqual([
      expect.objectContaining({ id: "edge" }),
      expect.anything(),
    ]);
    await openRowMore("tunnel-more-a");
    expect(q("tunnel-connect-agent-a")).not.toBeNull();
  });

  it("counts every row under its line, the ones it did not answer for too (#6778)", async () => {
    seedAgentsRegion({
      remoteAgents: [
        { id: "edge", name: "Edge box", config: {}, connectionState: "disconnected" } as never,
      ],
    });
    const silent = { error: "It did not answer.", cause: "agentSilent" } as const;
    seed([
      [tunnel("a", { host: EDGE }), "notReachable", AWAY],
      [tunnel("b", { host: EDGE }), "notReachable", AWAY],
      [tunnel("c", { host: EDGE }), "notReachable", silent],
    ]);
    await render();
    expect(shown()).toEqual([
      "service-group-tunnels",
      "service-agent-tunnel-edge",
      "tunnel-item-a",
      "tunnel-item-b",
      "tunnel-item-c",
    ]);
    expect(rowMark("service-agent-tunnel-edge")).toBe("Offline · 3 services");
    // Each says "Offline" and why (#9279); none asks to check again.
    for (const id of ["a", "b", "c"]) {
      expect(rowMark(`tunnel-item-${id}`)).toMatch(/^Offline · \S/);
    }
    expect(q("tunnel-check-again-c")).toBeNull();
  });

  it("says services that wait for it start when it connects, like their rows (#6327)", async () => {
    const waits = {
      ...AWAY,
      error: "Starts when its agent connects. Waits until 02:28; after that, start it yourself.",
    };
    seed(
      [[tunnel("a", { host: EDGE }), "waiting", waits]],
      [[server("s", { host: EDGE }), "waiting", waits]]
    );
    await render();
    expect(rowTip("service-agent-tunnel-edge")[1]).toBe("Its services start when it connects.");
    // The row says only what it waits for and until when (#6888).
    expect(rowMark("tunnel-item-a")).toBe("Waiting for agent · until 02:28");
    // Which ones are in the line's tooltip; a keyboard user hears them as the
    // row's description (#7916, #8147). Its line in each group says its own (#9279).
    expect(rowTip("service-agent-tunnel-edge").slice(2)).toEqual([
      "Start when it connects: 1 tunnel",
    ]);
    expect(rowTip("service-agent-fileServer-edge").slice(2)).toEqual([
      "Start when it connects: 1 file server",
    ]);
  });

  it("names in its tooltip which wait and which may still run (#6888)", async () => {
    const waits = {
      ...AWAY,
      error: "Starts when its agent connects. Waits until 02:28; after that, start it yourself.",
    };
    seed([
      [tunnel("a", { host: EDGE }), "waiting", waits],
      [tunnel("b", { host: EDGE }), "notReachable", AWAY],
    ]);
    await render();
    expect(rowTip("service-agent-tunnel-edge").slice(2)).toEqual([
      "Start when it connects: 1 tunnel",
      "May still run there: 1 tunnel",
    ]);
  });

  it("says what Stop does on a row it cannot reach (#6888)", async () => {
    seed([
      [tunnel("a", { host: EDGE }), "notReachable", AWAY],
      [tunnel("b", { host: EDGE }), "notReachable", AWAY],
    ]);
    await render();
    const stop = q("tunnel-stop-a")!;
    // Its name says it, not a bare square (services-1, #7524).
    expect(stop.getAttribute("aria-label")).toBe("Stop when back");
    await act(async () => stop.focus());
    await flushAsync();
    expect(document.querySelector("[role=tooltip]")?.textContent).toBe(
      "Stops it when the agent connects"
    );
  });

  it("is said once for file servers, too, and Enter on its line connects it", async () => {
    seed(
      [],
      [
        [server("s", { host: EDGE }), "notReachable", AWAY],
        [server("t", { host: EDGE }), "notReachable", AWAY],
      ]
    );
    await render();
    expect(shown()).toEqual([
      "service-group-file-servers",
      "service-agent-fileServer-edge",
      "server-item-s",
      "server-item-t",
    ]);
    expect(rowMark("service-agent-fileServer-edge")).toBe("Offline · 2 services");
    expect(q("server-machine-s")).toBeNull();
    // Its row says why, as a lone offline one (#9279).
    expect(q("server-reason-s")).not.toBeNull();
    act(() => q("service-agent-fileServer-edge")!.focus());
    key(q("service-agent-fileServer-edge")!, "Enter");
    await flushAsync();
    expect(connectAgent).toHaveBeenCalledOnce();
  });

  it("stands in each group it has services in, without the part that runs here", async () => {
    seed(
      [
        [tunnel("a", { host: EDGE }), "notReachable", AWAY],
        [tunnel("hop", { companionOf: "a" }), "connected"],
        [tunnel("here"), "connected"],
      ],
      [[server("s", { host: EDGE }), "notReachable", AWAY]]
    );
    await render();
    // The two groups in their fixed order, the agent's line inside each, after
    // the group's own services (#9279).
    expect(shown()).toEqual([
      "service-group-tunnels",
      "tunnel-item-here",
      "service-agent-tunnel-edge",
      "tunnel-item-a",
      "tunnel-item-hop",
      "service-group-file-servers",
      "service-agent-fileServer-edge",
      "server-item-s",
    ]);
    // The part that runs here is not counted on the agent's line.
    expect(rowMark("service-agent-tunnel-edge")).toBe("Offline · 1 service");
    expect(rowMark("service-agent-fileServer-edge")).toBe("Offline · 1 service");
    expect(rowTip("service-agent-tunnel-edge")[1]).toBe(
      "Services on this agent may still be running; termiHub cannot check until it connects."
    );
    // The group's line counts the agent's services in it too.
    expect(q("service-group-tunnels")?.textContent).toContain("1 offline");
    expect(q("tunnel-item-hop")?.getAttribute("aria-level")).toBe("4");
  });

  it("says once what a stop that waits for it will do, and takes them all back", async () => {
    const pending = { ...AWAY, status: "stopping" };
    seed(
      [
        [tunnel("a", { host: EDGE }), "stopping", AWAY],
        [tunnel("b", { host: EDGE }), "stopping", AWAY],
      ],
      [[server("s", { host: EDGE }), "stopping", pending]]
    );
    const keepTunnelRunning = vi.fn(() => Promise.resolve());
    useAppStore.setState({ keepTunnelRunning });
    await render();
    expect(rowTip("service-agent-tunnel-edge")[1]).toBe("Its services stop when it connects.");
    // Keep all running is the line's menu's, after Connect agent (#8147).
    expect(await openRowMore("service-agent-more-tunnel-edge")).toEqual([
      expect.stringMatching(/^Connect agent/),
      "Keep all running",
    ]);
    // Keep running is the row's menu's first entry, not in the run slot (#8114).
    expect(q("tunnel-reason-a")).toBeNull();
    // Nothing happens until its agent is back: "Pending", not a spinner (#8414).
    expect(rowMark("tunnel-item-a")).toMatch(/^Pending · Stops it when the agent connects/);
    expect((await openRowMore("tunnel-more-a"))[0]).toBe("Keep running");
    // Its line in each group takes back what is in that group (#9279).
    await chooseInRowMore("service-agent-more-tunnel-edge", "service-agent-keep-tunnel-edge");
    expect(keepTunnelRunning.mock.calls).toEqual([["a"], ["b"]]);
    expect(keepEmbeddedServerRunning).not.toHaveBeenCalled();
    await chooseInRowMore(
      "service-agent-more-fileServer-edge",
      "service-agent-keep-fileServer-edge"
    );
    expect(keepEmbeddedServerRunning).toHaveBeenCalledWith("s");
  });

  it("does not offer to keep all running while one is not stopping", async () => {
    seed([
      [tunnel("a", { host: EDGE }), "stopping", AWAY],
      [tunnel("b", { host: EDGE }), "notReachable", AWAY],
    ]);
    await render();
    expect(await openRowMore("service-agent-more-tunnel-edge")).toEqual([
      expect.stringMatching(/^Connect agent/),
    ]);
    expect(rowTip("service-agent-tunnel-edge")[1]).toContain("may still be running");
  });

  it("opens and closes as a group does, in both groups at once, and stays so (#9279)", async () => {
    seed(
      [
        [tunnel("a", { host: EDGE }), "notReachable", AWAY],
        [tunnel("b", { host: EDGE }), "waiting", AWAY],
        [tunnel("here"), "connected"],
      ],
      [[server("s", { host: EDGE }), "notReachable", AWAY]]
    );
    await render();
    const line = () => q("service-agent-tunnel-edge")!;
    const open = (testId: string) => q(testId)?.getAttribute("aria-expanded");
    // A click closes it, in each group it stands in.
    await act(async () => line().click());
    expect(open("service-agent-tunnel-edge")).toBe("false");
    expect(open("service-agent-fileServer-edge")).toBe("false");
    expect(shown()).toEqual([
      "service-group-tunnels",
      "tunnel-item-here",
      "service-agent-tunnel-edge",
      "service-group-file-servers",
      "service-agent-fileServer-edge",
    ]);
    // In the one sidebar sections store, under the agent's id.
    expect(useSidebarSections.getState().choices["services.agent.edge"]?.open).toBe(false);
    // The view switched away and back: it stays closed.
    act(() => root.unmount());
    root = createRoot(container);
    await render();
    expect(open("service-agent-tunnel-edge")).toBe("false");
    expect(q("tunnel-item-a")).toBeNull();
    // The tree's keys: ArrowRight opens, ArrowLeft closes; Enter still connects.
    act(() => line().focus());
    key(line(), "ArrowRight");
    expect(open("service-agent-tunnel-edge")).toBe("true");
    expect(q("tunnel-item-a")).not.toBeNull();
    key(line(), "ArrowRight");
    expect(open("service-agent-tunnel-edge")).toBe("true");
    key(line(), "ArrowLeft");
    expect(open("service-agent-tunnel-edge")).toBe("false");
    expect(connectAgent).not.toHaveBeenCalled();
    // A search shows what it finds, also under a closed agent.
    await search("Tunnel b");
    expect(shown()).toContain("tunnel-item-b");
  });

  it("with one service here is said on its row", async () => {
    seed([[tunnel("a", { host: EDGE }), "notReachable", AWAY]]);
    await render();
    expect(shown()).toEqual(["service-group-tunnels", "tunnel-item-a"]);
    expect(rowTip("tunnel-item-a").join("\n")).toContain("Edge box");
    await openRowMore("tunnel-more-a");
    expect(q("tunnel-connect-agent-a")).not.toBeNull();
  });
});

describe("the keys", () => {
  beforeEach(async () => {
    seed([[tunnel("a"), "disconnected"]], [[server("s"), "stopped"]]);
    await render();
  });

  it("has one tab stop and moves over groups and rows", () => {
    expect(items().map((item) => item.tabIndex)).toEqual([0, -1, -1, -1]);
    key(items()[0], "ArrowDown");
    expect(document.activeElement).toBe(q("tunnel-item-a"));
    key(q("tunnel-item-a")!, "ArrowDown");
    expect(document.activeElement).toBe(q("service-group-file-servers"));
    key(q("service-group-file-servers")!, "End");
    expect(document.activeElement).toBe(q("server-item-s"));
  });

  it("Space starts a service through the list's run key, once, and not with a modifier (#9580)", async () => {
    const startTunnel = vi.fn(() => Promise.resolve());
    useAppStore.setState({ startTunnel });
    const row = q("tunnel-item-a")!;
    expect(row.getAttribute("aria-keyshortcuts")!.split(" ")).toContain("Space");
    act(() => row.focus());
    const press = (init: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent("keydown", {
        key: " ",
        bubbles: true,
        cancelable: true,
        ...init,
      });
      act(() => void row.dispatchEvent(event));
      return event;
    };
    expect(press().defaultPrevented).toBe(true);
    await flushAsync();
    expect(startTunnel).toHaveBeenCalledWith("a");
    // Held down, it runs once; with Ctrl, Cmd or Alt it is not the run key.
    press({ repeat: true });
    press({ ctrlKey: true });
    press({ metaKey: true });
    press({ altKey: true });
    await flushAsync();
    expect(startTunnel).toHaveBeenCalledTimes(1);
    // A group header has no run control: Space stays its own (it folds).
    expect(q("service-group-tunnels")!.getAttribute("aria-keyshortcuts") ?? "").not.toContain(
      "Space"
    );
  });

  it("Enter edits a row, of either kind", async () => {
    act(() => q("tunnel-item-a")!.focus());
    key(q("tunnel-item-a")!, "Enter");
    expect(openTunnelEditorTab).toHaveBeenCalledWith("a");
    act(() => q("server-item-s")!.focus());
    key(q("server-item-s")!, "Enter");
    await flushAsync();
    expect(openServerEditorTab).toHaveBeenCalledWith("s");
  });

  it("Activity opens the editor of either kind on Activity, Edit on Settings (slice 9)", async () => {
    await chooseInRowMore("tunnel-more-a", "tunnel-more-activity-a");
    expect(openTunnelEditorTab).toHaveBeenLastCalledWith("a");
    expect(useEditorViews.getState().views.a).toBe("activity");
    await chooseInRowMore("server-more-s", "server-more-activity-s");
    expect(openServerEditorTab).toHaveBeenLastCalledWith("s");
    expect(useEditorViews.getState().views.s).toBe("activity");
    act(() => q("tunnel-item-a")!.focus());
    key(q("tunnel-item-a")!, "Enter");
    expect(useEditorViews.getState().views.a).toBe("settings");
  });

  it("closes and opens a group", () => {
    const group = q("service-group-tunnels")!;
    const open = () => q("service-group-tunnels")!.getAttribute("aria-expanded");
    act(() => group.focus());
    key(group, "ArrowRight");
    expect(open()).toBe("true");
    key(group, "ArrowLeft");
    expect(open()).toBe("false");
    expect(q("tunnel-item-a")).toBeNull();
    key(group, "ArrowLeft");
    expect(open()).toBe("false");
    key(group, "ArrowRight");
    expect(open()).toBe("true");
    key(group, " ");
    expect(open()).toBe("false");
    key(group, "Enter");
    expect(open()).toBe("true");
    act(() => group.click());
    expect(open()).toBe("false");
  });
});

describe("the order (#9278)", () => {
  it("does not change when a service fails: the user's order stays", async () => {
    const list = () => shown().slice(1);
    const at = (status: TunnelStatus) =>
      act(async () =>
        seed([
          [tunnel("a"), "connected"],
          [tunnel("b"), status],
        ])
      );
    await at("connected");
    await render();
    await at("error");
    expect(list()).toEqual(["tunnel-item-a", "tunnel-item-b"]);
  });
});

describe("making one", () => {
  const ENTRIES = [
    "tunnel-local",
    "tunnel-remote",
    "tunnel-dynamic",
    "server-http",
    "server-ftp",
    "server-tftp",
  ];

  it("the New menu asks what it is for", async () => {
    seed([[tunnel("a"), "disconnected"]]);
    await render();
    await openNew();
    const menu = document.querySelector("[role=menu]")!;
    expect(menu.textContent).toContain("Connect through SSH");
    expect(menu.textContent).toContain("Share a folder");
    const labels = Array.from(menu.querySelectorAll("[role=menuitem]")).map((item) => [
      item.getAttribute("data-testid"),
      item.textContent,
    ]);
    // Then a folder of each group (#9278).
    expect(labels.map(([id]) => id)).toEqual(
      [...ENTRIES, "folder-tunnel", "folder-fileServer"].map((id) => `service-new-${id}`)
    );
    expect(labels[0][1]).toContain(
      "Reach something through a serverSuch as a database. SSH tunnel, local (ssh -L)"
    );
  });

  it.each(["local", "remote", "dynamic"])("a %s tunnel opens its editor", async (type) => {
    await render();
    await click(`services-empty-tunnel-${type}`);
    expect(openTunnelEditorTab).toHaveBeenCalledWith(null, { tunnelType: type });
  });

  it.each(["http", "ftp", "tftp"])("a %s server opens its editor", async (type) => {
    await render();
    await click(`services-empty-server-${type}`);
    expect(openServerEditorTab).toHaveBeenCalledWith(null, { serverType: type });
  });

  it("a list without rows says what services are for", async () => {
    await render();
    expect(q("services-empty")?.textContent).toContain("No services yet");
    expect(q("services-empty")?.textContent).toContain("needs a saved SSH connection");
    for (const id of ENTRIES) expect(q(`services-empty-${id}`), id).not.toBeNull();
    expect(q("services-search")).toBeNull();
    await click("services-empty-connection");
    expect(openConnectionEditorTab).toHaveBeenCalledWith("new");
  });

  it("does not ask for an SSH connection when there is one (#6076)", async () => {
    const saved = (type: string) => ({ id: type, name: type, config: { type, config: {} } });
    seedConnectionsRegion({ folders: [], connections: [saved("local")] as never });
    await render();
    expect(q("services-empty-connection")).not.toBeNull();
    act(() => seedConnectionsRegion({ folders: [], connections: [saved("ssh")] as never }));
    await flushAsync();
    expect(q("services-empty-connection")).toBeNull();
    expect(q("services-empty")?.textContent).not.toContain("needs a saved SSH connection");
  });
});
