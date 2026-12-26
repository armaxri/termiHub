/**
 * Start is unavailable while the tool runs on an agent that is not connected
 * (#8337). A run there fails, so every one of the seven tool panels makes its
 * Start `aria-disabled`, describes it by the run bar's reason and starts
 * nothing when it is pressed anyway; on this computer or a connected agent
 * Start runs as before.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";

import * as networkApi from "@/services/networkApi";
import type { RemoteAgentDefinition } from "@/types/connection";
import type { NetworkTool } from "@/types/terminal";
import { useRunLocationStore } from "@/store/runLocationStore";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { withTooltip } from "@/test/tooltip";
import { DnsLookupPanel } from "./DnsLookupPanel";
import { OpenPortsPanel } from "./OpenPortsPanel";
import { PingPanel } from "./PingPanel";
import { PingSweepPanel } from "./PingSweepPanel";
import { PortScannerPanel } from "./PortScannerPanel";
import { TraceroutePanel } from "./TraceroutePanel";
import { WolPanel } from "./WolPanel";
import { runLocationReasonId } from "./useRunLocationReady";

const unlisten = () => Promise.resolve(() => {});
vi.mock("@/services/networkApi", () => ({
  networkDnsLookup: vi.fn(() => Promise.resolve({ records: [], queryMs: 0 })),
  networkOpenPorts: vi.fn(() => Promise.resolve({ ports: [], partial: null })),
  networkPingStart: vi.fn(() => Promise.resolve("task-1")),
  networkPingStop: vi.fn(() => Promise.resolve()),
  onPingResult: vi.fn(() => unlisten()),
  onPingComplete: vi.fn(() => unlisten()),
  onPingError: vi.fn(() => unlisten()),
  networkPingSweep: vi.fn(() => Promise.resolve("task-1")),
  networkPingSweepCancel: vi.fn(() => Promise.resolve()),
  onSweepResult: vi.fn(() => unlisten()),
  onSweepProgress: vi.fn(() => unlisten()),
  onSweepComplete: vi.fn(() => unlisten()),
  onSweepError: vi.fn(() => unlisten()),
  networkPortScan: vi.fn(() => Promise.resolve("task-1")),
  networkPortScanCancel: vi.fn(() => Promise.resolve()),
  onScanResult: vi.fn(() => unlisten()),
  onScanProgress: vi.fn(() => unlisten()),
  onScanComplete: vi.fn(() => unlisten()),
  onScanError: vi.fn(() => unlisten()),
  networkTraceroute: vi.fn(() => Promise.resolve("task-1")),
  networkTracerouteCancel: vi.fn(() => Promise.resolve()),
  onTracerouteHop: vi.fn(() => unlisten()),
  onTracerouteComplete: vi.fn(() => unlisten()),
  onTracerouteError: vi.fn(() => unlisten()),
  networkWolSend: vi.fn(() => Promise.resolve()),
  networkWolDevicesList: vi.fn(() => Promise.resolve([])),
  networkWolDeviceSave: vi.fn(() => Promise.resolve()),
  networkWolDeviceDelete: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("./LatencyChart", () => ({ LatencyChart: () => null }));

function agent(
  id: string,
  name: string,
  connectionState: RemoteAgentDefinition["connectionState"]
): RemoteAgentDefinition {
  return {
    id,
    name,
    config: {} as RemoteAgentDefinition["config"],
    agentSettings: {} as RemoteAgentDefinition["agentSettings"],
    isExpanded: false,
    connectionState,
  };
}

interface PanelCase {
  tool: NetworkTool;
  start: string;
  render: () => React.ReactElement;
  /** Fill the form so only the run location can block Start. */
  fill?: () => void;
  /** The backend call Start makes. */
  call: () => unknown;
}

/** Type into an input the way React sees it. */
function type(testId: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const PANELS: PanelCase[] = [
  {
    tool: "ping",
    start: "ping-start",
    render: () => <PingPanel prefillHost="example.com" />,
    call: () => networkApi.networkPingStart,
  },
  {
    tool: "traceroute",
    start: "traceroute-run",
    render: () => <TraceroutePanel prefillHost="example.com" />,
    call: () => networkApi.networkTraceroute,
  },
  {
    tool: "port-scanner",
    start: "port-scanner-run",
    render: () => <PortScannerPanel prefillHost="example.com" />,
    call: () => networkApi.networkPortScan,
  },
  {
    tool: "dns-lookup",
    start: "dns-run",
    render: () => <DnsLookupPanel prefillHost="example.com" />,
    call: () => networkApi.networkDnsLookup,
  },
  {
    tool: "ping-sweep",
    start: "ping-sweep-run",
    render: () => <PingSweepPanel prefillHost="192.168.1.0/30" />,
    call: () => networkApi.networkPingSweep,
  },
  {
    tool: "wol",
    start: "wol-send",
    render: () => <WolPanel />,
    fill: () => type("wol-mac", "AA:BB:CC:DD:EE:FF"),
    call: () => networkApi.networkWolSend,
  },
  {
    tool: "open-ports",
    start: "open-ports-refresh",
    render: () => <OpenPortsPanel />,
    call: () => networkApi.networkOpenPorts,
  },
];

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

async function flush() {
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function renderCase(c: PanelCase) {
  await act(async () => {
    root.render(withTooltip(c.render()));
  });
  await flush();
  c.fill?.();
}

async function press(testId: string) {
  await act(async () => {
    q(testId)!.click();
  });
  await flush();
}

setupAgentsRegion();

describe("Start on an agent that is not connected (#8337)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    seedAgentsRegion({
      remoteAgents: [
        agent("up", "build-server", "connected"),
        agent("down", "lab-pi", "disconnected"),
        agent("busy", "edge", "connecting"),
      ],
    });
    useRunLocationStore.setState({ networkToolLocations: {} });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function runOn(tool: NetworkTool, agentId: string) {
    useRunLocationStore.setState({
      networkToolLocations: { [tool]: { kind: "agent", agentId } },
    });
  }

  it.each(PANELS)("$tool: Start is unavailable and starts nothing", async (c) => {
    runOn(c.tool, "down");
    await renderCase(c);
    const start = q(c.start)!;
    expect(start.getAttribute("aria-disabled")).toBe("true");
    // Keyboard-reachable, and its description says why.
    expect((start as HTMLButtonElement).disabled).toBe(false);
    expect(start.getAttribute("aria-describedby")).toBe(runLocationReasonId(c.tool, null));
    await press(c.start);
    expect(c.call()).not.toHaveBeenCalled();
  });

  it.each(PANELS)("$tool: Start waits while the agent is still connecting", async (c) => {
    runOn(c.tool, "busy");
    await renderCase(c);
    expect(q(c.start)!.getAttribute("aria-disabled")).toBe("true");
    await press(c.start);
    expect(c.call()).not.toHaveBeenCalled();
  });

  it.each(PANELS)("$tool: Start runs on a connected agent", async (c) => {
    runOn(c.tool, "up");
    await renderCase(c);
    vi.mocked(c.call() as () => unknown).mockClear();
    const start = q(c.start)!;
    expect(start.hasAttribute("aria-disabled")).toBe(false);
    expect(start.hasAttribute("aria-describedby")).toBe(false);
    await press(c.start);
    expect(c.call()).toHaveBeenCalled();
  });

  it("does not list open ports on its own while the agent is offline", async () => {
    runOn("open-ports", "down");
    await renderCase(PANELS.find((c) => c.tool === "open-ports")!);
    expect(networkApi.networkOpenPorts).not.toHaveBeenCalled();
    // No "Click Refresh" placeholder: the run bar says what to do.
    expect(q("open-ports-placeholder")).toBeNull();
  });

  it("offers no saved device's Wake while the agent is offline", async () => {
    vi.mocked(networkApi.networkWolDevicesList).mockResolvedValueOnce([
      { id: "d1", name: "NAS", mac: "AA:BB:CC:DD:EE:FF", broadcast: "255.255.255.255", port: 9 },
    ]);
    runOn("wol", "down");
    await renderCase(PANELS.find((c) => c.tool === "wol")!);
    const wake = document.querySelector<HTMLElement>('[aria-label="Wake NAS"]')!;
    expect(wake.getAttribute("aria-disabled")).toBe("true");
    await act(async () => wake.click());
    await flush();
    expect(networkApi.networkWolSend).not.toHaveBeenCalled();
  });
});
