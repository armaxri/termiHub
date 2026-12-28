/**
 * The service rows of the Open connections dialog (#6775): built from the
 * shared service model, so they say what the rows in Services say. The name
 * keeps its room, the address and who reaches it are in the Services words,
 * the traffic is whole, and Stop is the neutral Services stop that asks only
 * when someone is connected.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { TooltipProvider } from "@/components/ui";
import { serviceTrafficLine } from "@/utils/serviceTraffic";
import type { EmbeddedServerConfig, ServerState } from "@/types/embeddedServer";
import type { TunnelConfig, TunnelState } from "@/types/tunnel";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
if (!("ResizeObserver" in globalThis)) {
  (globalThis as unknown as { ResizeObserver: typeof ResizeObserverStub }).ResizeObserver =
    ResizeObserverStub;
}
if (!Element.prototype.hasPointerCapture) {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
}

vi.mock("@/services/api", () => ({
  listSessionOwners: vi.fn(() => Promise.resolve({})),
  focusWindow: vi.fn(() => Promise.resolve()),
  listLocalSessions: vi.fn(() => Promise.resolve([])),
  listAgentSessions: vi.fn(() => Promise.resolve([])),
  closeTerminal: vi.fn(() => Promise.resolve()),
  closeAgentSession: vi.fn(() => Promise.resolve()),
  cancelConnecting: vi.fn(() => Promise.resolve(true)),
  xServerStatus: vi.fn(() =>
    Promise.resolve({ state: "absent", platform: "linux", managed: false })
  ),
  xServerStop: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/services/embeddedServerApi", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listNetworkInterfaces: vi.fn(() =>
    Promise.resolve([
      { name: "lo", addr: "127.0.0.1" },
      { name: "en0", addr: "192.168.1.20" },
    ])
  ),
}));

import { OpenConnectionsModal } from "./OpenConnectionsModal";

const AGENT = "Edge gateway in the server room on the second floor";

const STATS = { bytesSent: 2048, bytesReceived: 8192, activeConnections: 0, totalConnections: 3 };

function server(over: Partial<EmbeddedServerConfig> = {}): EmbeddedServerConfig {
  return {
    id: "ftp",
    name: "Scanner inbox",
    serverType: "ftp",
    rootDirectory: "/srv/scans",
    bindHost: "0.0.0.0",
    port: 2121,
    autoStart: false,
    readOnly: true,
    ...over,
  };
}

function serverState(over: Partial<ServerState> = {}): ServerState {
  return { serverId: "ftp", status: "running", stats: { ...STATS }, ...over };
}

function tunnel(over: Partial<TunnelConfig> = {}): TunnelConfig {
  return {
    id: "web",
    name: "Web preview",
    sshConnectionId: "ssh-1",
    tunnelType: {
      type: "local",
      config: {
        localHost: "127.0.0.1",
        localPort: 8080,
        remoteHost: "example.com",
        remotePort: 80,
      },
    },
    autoStart: false,
    reconnectOnDisconnect: false,
    ...over,
  };
}

function tunnelState(over: Partial<TunnelState> = {}): TunnelState {
  return { tunnelId: "web", status: "connected", stats: { ...STATS }, ...over };
}

const q = (sel: string) => document.querySelector(sel);
const row = (testId: string) => q(`[data-testid="${testId}"]`) as HTMLElement;

describe("OpenConnectionsModal — service rows as in Services (#6775)", () => {
  let container: HTMLDivElement;
  let root: Root;
  const stopEmbeddedServer = vi.fn((_id: string) => Promise.resolve());
  const stopTunnel = vi.fn((_id: string) => Promise.resolve());

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    useAppStore.setState({ stopEmbeddedServer, stopTunnel } as never);
    seedAgentsRegion({ remoteAgents: [{ id: "edge", name: AGENT, config: {} } as never] });
    stopEmbeddedServer.mockClear();
    stopTunnel.mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function renderModal() {
    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <OpenConnectionsModal open={true} onOpenChange={() => {}} />
        </TooltipProvider>
      );
    });
    await flushAsync();
  }

  it("names a file server on an agent, with its machine beside its address, not in the name's room", async () => {
    useAppStore.setState({
      embeddedServers: [server({ host: { kind: "agent", agentId: "edge" } } as never)],
      embeddedServerStates: { ftp: serverState() },
    });
    await renderModal();
    const r = row("open-connections-embedded-server-ftp");
    expect(r.querySelector(".oc-row__name")?.textContent).toBe("Scanner inbox");
    // Beside the name only the short kind; the long agent name is on its own line.
    expect(r.querySelector(".oc-row__detail")?.textContent).toBe("FTP");
    const where = r.querySelector('[data-testid="oc-row-where"]')?.textContent ?? "";
    expect(where.startsWith(AGENT)).toBe(true);
    expect(where).not.toContain("0.0.0.0");
    // The detail and the machine name it full in the shared tooltip, never a
    // native title (#9821).
    expect(r.querySelector(".oc-row__detail")?.hasAttribute("data-full-text-tooltip")).toBe(true);
    expect(r.querySelector("[title]")).toBeNull();
  });

  it("says this computer's address and who reaches it, not the raw bind", async () => {
    useAppStore.setState({
      embeddedServers: [server({ serverType: "http", id: "web", name: "Docs", port: 8081 })],
      embeddedServerStates: { web: serverState({ serverId: "web" }) },
    });
    await renderModal();
    await flushAsync();
    const where =
      row("open-connections-embedded-server-web").querySelector('[data-testid="oc-row-where"]')
        ?.textContent ?? "";
    expect(where).toBe("http://192.168.1.20:8081 · anyone on your network");
  });

  it("shows the traffic whole, in the Services words", async () => {
    useAppStore.setState({ tunnels: [tunnel()], tunnelStates: { web: tunnelState() } });
    await renderModal();
    const r = row("open-connections-tunnel-web");
    expect(r.querySelector('[data-testid="oc-row-where"]')?.textContent).toBe(
      "localhost:8080 · only this computer"
    );
    const traffic = r.querySelector('[data-testid="oc-row-traffic"]');
    expect(traffic?.textContent).toBe(serviceTrafficLine(STATS));
    // Cut on screen only, then the shared tooltip has all of it (#9821).
    expect(traffic?.querySelector("[data-full-text-tooltip]")?.textContent).toBe(
      serviceTrafficLine(STATS)
    );
    expect(r.querySelector("[title]")).toBeNull();
    expect(traffic?.textContent).not.toContain("↑");
  });

  it("offers the neutral Services stop, named for the service", async () => {
    useAppStore.setState({
      tunnels: [tunnel()],
      tunnelStates: { web: tunnelState() },
      embeddedServers: [server()],
      embeddedServerStates: { ftp: serverState() },
    });
    await renderModal();
    const stops = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        '[data-testid="open-connections-services-section"] .oc-row__kill'
      )
    );
    expect(stops).toHaveLength(2);
    for (const stop of stops) {
      expect(stop.className).not.toContain("ui-btn--danger");
      expect(stop.className).toContain("ui-btn--secondary");
      expect(stop.textContent).toBe("Stop");
    }
    expect(stops.map((s) => s.getAttribute("aria-label"))).toEqual([
      "Stop Web preview",
      "Stop Scanner inbox",
    ]);
  });

  it("stops at once when nobody is connected", async () => {
    useAppStore.setState({ tunnels: [tunnel()], tunnelStates: { web: tunnelState() } });
    await renderModal();
    await act(async () => {
      (q('[data-testid="open-connections-tunnel-stop-web"]') as HTMLButtonElement).click();
    });
    await flushAsync();
    expect(q('[data-testid="confirm-service-lifecycle-dialog"]')).toBeNull();
    expect(stopTunnel).toHaveBeenCalledWith("web");
  });

  it("asks first when someone is connected, as Services does", async () => {
    useAppStore.setState({
      embeddedServers: [server()],
      embeddedServerStates: {
        ftp: serverState({ stats: { ...STATS, activeConnections: 2 } }),
      },
    });
    await renderModal();
    await act(async () => {
      (q('[data-testid="open-connections-embedded-server-stop-ftp"]') as HTMLButtonElement).click();
    });
    expect(q('[data-testid="confirm-service-lifecycle-dialog"]')).not.toBeNull();
    expect(stopEmbeddedServer).not.toHaveBeenCalled();
    await act(async () => {
      (q('[data-testid="confirm-service-lifecycle-confirm"]') as HTMLButtonElement).click();
    });
    await flushAsync();
    expect(stopEmbeddedServer).toHaveBeenCalledWith("ftp");
  });

  it("lists the services that need a look first, the rest in their order (#8420)", async () => {
    useAppStore.setState({
      tunnels: [
        tunnel(),
        tunnel({ id: "kibana", name: "Kibana" }),
        tunnel({ id: "wiki", name: "Wiki" }),
      ],
      tunnelStates: {
        web: tunnelState(),
        kibana: tunnelState({ tunnelId: "kibana", status: "error", error: "Port in use" }),
        wiki: tunnelState({ tunnelId: "wiki" }),
      },
      embeddedServers: [server()],
      embeddedServerStates: { ftp: serverState() },
    });
    await renderModal();
    const ids = Array.from(
      document.querySelectorAll('[data-testid="open-connections-services-section"] .oc-row')
    ).map((r) => r.getAttribute("data-testid"));
    expect(ids).toEqual([
      "open-connections-tunnel-kibana",
      "open-connections-tunnel-web",
      "open-connections-tunnel-wiki",
      "open-connections-embedded-server-ftp",
    ]);
  });

  it("keeps the address whole beside a long machine name (#8420)", async () => {
    seedAgentsRegion({
      remoteAgents: [
        { id: "edge", name: AGENT, config: {}, connectionState: "connected" } as never,
      ],
    });
    useAppStore.setState({
      tunnels: [tunnel({ host: { kind: "agent", agentId: "edge" } } as never)],
      tunnelStates: { web: tunnelState() },
    });
    await renderModal();
    const where = row("open-connections-tunnel-web").querySelector(
      '[data-testid="oc-row-where"]'
    ) as HTMLElement;
    const address = where.querySelector(".oc-row__info-address");
    expect(address?.textContent).toMatch(/:8080$/);
    // The machine gives way, cut at its end; the address never.
    expect(where.querySelector(".oc-row__info-text")?.textContent).toBe(AGENT);
  });

  it("says an agent's state in the shared state words (#8420)", async () => {
    seedAgentsRegion({
      remoteAgents: [
        { id: "edge", name: AGENT, config: {}, connectionState: "connected" } as never,
      ],
    });
    await renderModal();
    const badge = document.querySelector('.oc-row__state[data-state="connected"]');
    expect(badge?.textContent).toBe("Connected");
  });

  it("says how many rows are out of view (#8420)", async () => {
    useAppStore.setState({ tunnels: [tunnel()], tunnelStates: { web: tunnelState() } });
    await renderModal();
    // jsdom lays nothing out, so nothing is below: the cue stays away.
    expect(q('[data-testid="open-connections-dialog-more-below"]')).toBeNull();
  });
});

describe("OpenConnectionsModal.css — the name keeps its room (#6775)", () => {
  const CSS = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "OpenConnectionsModal.css"),
    "utf8"
  );
  const rule = (selector: string): Map<string, string> => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = CSS.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
    expect(m, `rule ${selector}`).not.toBeNull();
    const decls = new Map<string, string>();
    for (const decl of (m as RegExpMatchArray)[1].split(";")) {
      const idx = decl.indexOf(":");
      if (idx >= 0) decls.set(decl.slice(0, idx).trim(), decl.slice(idx + 1).trim());
    }
    return decls;
  };

  it("never shrinks the name for the detail", () => {
    const name = rule(".oc-row__name");
    expect(name.get("flex")).toBe("0 0 auto");
    expect(name.get("max-width")).toBe("100%");
  });

  it("never cuts or wraps an address; the parts beside it give way (#8420)", () => {
    const address = rule(".oc-row__info-address");
    expect(address.get("flex-shrink")).toBe("0");
    expect(address.get("white-space")).toBe("nowrap");
    expect(rule(".oc-row__info-text").get("text-overflow")).toBe("ellipsis");
  });

  it("lets the detail give way, cut at its end", () => {
    const detail = rule(".oc-row__detail");
    expect(detail.get("flex")).toBe("0 1 auto");
    expect(detail.get("min-width")).toBe("0");
    expect(detail.get("text-overflow")).toBe("ellipsis");
  });

  it("keeps a reason's two lines as the shared cut label (#9821)", () => {
    // The shared label is one line; a reason wraps to its two-line clamp.
    expect(rule(".oc-row__reason.ui-truncate").get("white-space")).toBe("normal");
  });
});
