/**
 * The service rows of the Open connections dialog on one grid (#9040): each
 * kind of button has its column, so the lead step, Activity and the run
 * control line up from row to row; the lead step is the one bordered button,
 * "Connect agent" on an offline row; a problem's reason is the line under the
 * name; and a chip carries its meaning's glyph.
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

describe("OpenConnectionsModal — service rows on one grid (#9040)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    seedAgentsRegion({
      remoteAgents: [
        { id: "edge", name: AGENT, config: {}, connectionState: "disconnected" } as never,
      ],
    });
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

  /** A failing tunnel, a running one, and a file server whose agent is offline. */
  function seedMix() {
    useAppStore.setState({
      tunnels: [tunnel(), tunnel({ id: "kibana", name: "Kibana" })],
      tunnelStates: {
        web: tunnelState(),
        kibana: tunnelState({
          tunnelId: "kibana",
          status: "error",
          error: "Build Box refused the sign-in.",
          cause: "connection",
        } as never),
      },
      embeddedServers: [server({ host: { kind: "agent", agentId: "edge" } } as never)],
      embeddedServerStates: {
        ftp: serverState({
          status: "notReachable",
          error: "Its agent is not connected. It may still run there; termiHub cannot tell.",
          cause: "agentOffline",
        } as never),
      },
    });
  }

  const serviceRows = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        '[data-testid="open-connections-services-section"] .oc-row'
      )
    );

  it("puts every service row on one shared grid, with the same columns", async () => {
    seedMix();
    await renderModal();
    const rows = serviceRows();
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      expect(r.parentElement?.classList).toContain("oc-service-grid");
      expect(r.classList).toContain("oc-row--grid");
      // Name, chip, lead step, Activity, run control: each kind in its column,
      // whatever the row offers (an empty cell keeps the column).
      const cells = Array.from(r.children)
        // The state chip is the shared badge; its column hook names it.
        .map((child) =>
          child.classList.contains("oc-row__state")
            ? "oc-row__state"
            : child.className.split(" ")[0]
        )
        .filter((name) => name !== "oc-row__main" && name !== "oc-row__more");
      expect(cells).toEqual([
        "oc-row__icon",
        "oc-row__title",
        "oc-row__state",
        "oc-row__lead",
        "oc-row__activity",
        "oc-row__run",
      ]);
    }
  });

  it("keeps Activity in its column and Stop or Retry in the run column", async () => {
    seedMix();
    await renderModal();
    for (const r of serviceRows()) {
      const activity = r.querySelector('[data-testid="oc-row-activity"]');
      expect(activity?.textContent).toBe("Activity");
      const run = r.querySelector('[data-testid="oc-row-run"]');
      expect(run?.textContent).toMatch(/^(Stop|Stop when back|Retry)$/);
      expect(r.querySelector('[data-testid="oc-row-lead"]')?.textContent).not.toContain("Activity");
    }
  });

  it("lines the columns up in CSS: every row is a subgrid of the section's grid", () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "OpenConnectionsModal.css"),
      "utf8"
    );
    expect(css).toMatch(/\.oc-service-grid\s*\{[^}]*display:\s*grid/);
    expect(css).toMatch(/\.oc-row--grid\s*\{[^}]*grid-template-columns:\s*subgrid/);
  });

  it("makes Connect agent the one bordered button of an offline row", async () => {
    seedMix();
    await renderModal();
    const r = row("open-connections-embedded-server-ftp");
    const lead = r.querySelector('[data-testid="oc-row-lead"] .ui-btn');
    expect(lead?.textContent).toBe("Connect agent");
    expect(lead?.className).toContain("ui-btn--secondary");
    const stop = r.querySelector('[data-testid="oc-row-run"] .oc-row__kill');
    expect(stop?.textContent).toBe("Stop when back");
    expect(stop?.className).toContain("ui-btn--ghost");
    expect(r.querySelectorAll(".ui-btn--secondary")).toHaveLength(1);
  });

  it("says a problem's reason as the line under the name, before the address", async () => {
    seedMix();
    await renderModal();
    const r = row("open-connections-embedded-server-ftp");
    const below = r.querySelector(".oc-row__below") as HTMLElement;
    const first = below.firstElementChild as HTMLElement;
    expect(first.getAttribute("data-testid")).toBe("oc-row-reason");
    expect(first.textContent).toContain("Its agent is not connected");
    expect(below.querySelector('[data-testid="oc-row-where"]')).not.toBeNull();
  });

  it("gives an Error chip the crossed octagon of its row, as Failing has its triangle", async () => {
    seedMix();
    await renderModal();
    const chip = row("open-connections-tunnel-kibana").querySelector(".oc-row__state");
    expect(chip?.textContent).toBe("Error");
    expect(chip?.querySelector('[data-icon="failure"]')).not.toBeNull();
    // Offline says its word only, as its row in Services does.
    const offline = row("open-connections-embedded-server-ftp").querySelector(".oc-row__state");
    expect(offline?.querySelector("svg")).toBeNull();
  });
});
