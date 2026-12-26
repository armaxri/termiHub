/**
 * Stop all in the Services section of Open connections (#7875): the same
 * confirm as the Services menu, with the count in the title and the in-use
 * services as a list, asked whenever two or more run.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { TooltipProvider } from "@/components/ui";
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

describe("OpenConnectionsModal — Stop all services (#7875)", () => {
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

  async function pressStopAll() {
    await act(async () => {
      (
        q('[data-testid="open-connections-services-section"] .oc-section__kill-all') as HTMLElement
      ).click();
    });
    await flushAsync();
  }

  it("asks with the count in the title, even when nobody is connected", async () => {
    useAppStore.setState({
      tunnels: [tunnel()],
      tunnelStates: { web: tunnelState() },
      embeddedServers: [server()],
      embeddedServerStates: { ftp: serverState() },
    });
    await renderModal();
    await pressStopAll();
    const dialog = q('[data-testid="confirm-service-lifecycle-dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("Stop 2 running services?");
    expect(dialog?.textContent).toContain("Nobody is connected to them now.");
    expect(stopTunnel).not.toHaveBeenCalled();
    await act(async () => {
      (q('[data-testid="confirm-service-lifecycle-confirm"]') as HTMLButtonElement).click();
    });
    await flushAsync();
    expect(stopTunnel).toHaveBeenCalledWith("web");
    expect(stopEmbeddedServer).toHaveBeenCalledWith("ftp");
  });

  it("lists the services in use, marking the one on an agent", async () => {
    useAppStore.setState({
      tunnels: [tunnel()],
      tunnelStates: { web: tunnelState({ stats: { ...STATS, activeConnections: 1 } }) },
      embeddedServers: [server({ host: { kind: "agent", agentId: "edge" } } as never)],
      embeddedServerStates: { ftp: serverState({ stats: { ...STATS, activeConnections: 2 } }) },
    });
    await renderModal();
    await pressStopAll();
    // Each in the Quit dialog's row (#9040), never a plain bullet.
    const dialog = q('[data-testid="confirm-service-lifecycle-dialog"]');
    expect(dialog?.querySelectorAll("li")).toHaveLength(0);
    const rows = Array.from(dialog?.querySelectorAll(".oc-row") ?? []);
    expect(rows.map((row) => row.querySelector(".oc-row__name")?.textContent)).toEqual([
      "Web preview",
      "Scanner inbox",
    ]);
    expect(rows[1].textContent).toContain(AGENT);
    expect(q('[data-testid="confirm-service-lifecycle-dialog"]')?.textContent).toContain(
      "2 are in use."
    );
  });

  it("no longer uses the generic section confirm for services", async () => {
    useAppStore.setState({
      tunnels: [tunnel()],
      tunnelStates: { web: tunnelState() },
      embeddedServers: [server()],
      embeddedServerStates: { ftp: serverState() },
    });
    await renderModal();
    await pressStopAll();
    expect(q('[data-testid="open-connections-services-section-confirm"]')).toBeNull();
  });
});
