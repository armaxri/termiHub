/**
 * #10222: a new monitor its offline agent refused opens like any monitor on
 * an offline agent: "Offline" on its header, its agent named, Connect agent as
 * the next step, and its Start held back (aria-disabled, described by that
 * reason) until the agent is connected, as a network tool's Start is (#8337).
 * The saved line and the reason say it in one tone.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import {
  networkHttpMonitorList,
  networkHttpMonitorResume,
  networkHttpMonitorStart,
} from "@/services/networkApi";
import type { HttpMonitorState } from "@/types/network";
import type { RemoteAgentDefinition } from "@/types/connection";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { HttpMonitorPanel } from "./HttpMonitorPanel";
import { useMonitorEditRequest } from "./monitorEditRequest";
import { useMonitorShowRequest } from "./monitorShowRequest";
import { withTooltip } from "@/test/tooltip";

const connectAgent = vi.fn();
vi.mock("@/hooks/useConnectAgent", () => ({ useConnectAgent: () => connectAgent }));
vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorStart: vi.fn(),
  networkHttpMonitorUpdate: vi.fn(() => Promise.resolve()),
  networkHttpMonitorStop: vi.fn(() => Promise.resolve()),
  networkHttpMonitorRemove: vi.fn(() => Promise.resolve()),
  networkHttpMonitorPause: vi.fn(() => Promise.resolve()),
  networkHttpMonitorResume: vi.fn(() => Promise.resolve()),
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
  onHttpMonitorCheck: vi.fn(() => Promise.resolve(() => {})),
  onHttpMonitorChanged: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("@/services/networkHistoryApi", () => ({
  listHttpMonitorChecks: vi.fn(() => Promise.resolve([])),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("./LatencyChart", () => ({ LatencyChart: () => null }));

const REASON = "Not started: its agent is not connected.";

function agent(connectionState: RemoteAgentDefinition["connectionState"]): RemoteAgentDefinition {
  return {
    id: "edge",
    name: "Edge gateway",
    config: {} as RemoteAgentDefinition["config"],
    agentSettings: {} as RemoteAgentDefinition["agentSettings"],
    isExpanded: false,
    connectionState,
  };
}

/** The monitor as the backend lists it after its agent refused the start. */
const refused = {
  config: {
    id: "mon-new",
    url: "https://gateway.edge/health",
    name: "Gateway health",
    intervalMs: 30_000,
    method: "GET",
    expectedStatus: 200,
    timeoutMs: 10_000,
    host: { kind: "agent", agentId: "edge" },
  },
  running: false,
  paused: false,
  status: "error",
  reason: REASON,
  lastResult: null,
} as unknown as HttpMonitorState;

let container: HTMLDivElement;
let root: Root;

async function flush() {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const q = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

async function click(testId: string) {
  await act(async () => {
    q(testId)!.click();
  });
  await flush();
}

setupAgentsRegion();

describe("HttpMonitorPanel — a new monitor its offline agent refused (#10222)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    seedAgentsRegion({ remoteAgents: [agent("disconnected")] });
    useMonitorEditRequest.getState().clear();
    useMonitorShowRequest.getState().clear();
    Element.prototype.scrollIntoView = vi.fn();
    vi.mocked(networkHttpMonitorList).mockResolvedValue([]);
    vi.mocked(networkHttpMonitorStart).mockImplementation(async () => {
      vi.mocked(networkHttpMonitorList).mockResolvedValue([refused]);
      return { monitorId: "mon-new", started: false, reason: REASON };
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function createRefused() {
    await act(async () => {
      root.render(withTooltip(<HttpMonitorPanel />));
    });
    await flush();
    act(() =>
      setInputValue(q("http-monitor-url") as HTMLInputElement, "https://gateway.edge/health")
    );
    await flush();
    await click("http-monitor-start");
  }

  it("reads Offline, as a monitor on an offline agent does", async () => {
    await createRefused();
    expect(q("http-monitor-state")?.getAttribute("data-kind")).toBe("agentOffline");
    expect(q("http-monitor-state")?.textContent).toContain("Offline");
  });

  it("names the agent in the reason, in the offline tone, with Connect agent", async () => {
    await createRefused();
    const reason = q("http-monitor-reason")!;
    expect(reason.textContent).toContain("Edge gateway is not connected, so it did not start.");
    expect(reason.getAttribute("data-state")).toBe("notReachable");
    await click("http-monitor-step-connectAgent");
    expect(connectAgent).toHaveBeenCalledWith("edge");
  });

  it("says the save in the same neutral tone as the reason", async () => {
    await createRefused();
    expect(q("http-monitor-saved")?.getAttribute("data-kind")).toBe("info");
  });

  it("holds Start back, described by the reason, until the agent is connected", async () => {
    await createRefused();
    const start = q("http-monitor-resume")!;
    expect(start.getAttribute("aria-disabled")).toBe("true");
    const reasonId = q("http-monitor-reason")!.id;
    expect(reasonId).not.toBe("");
    expect(start.getAttribute("aria-describedby")?.split(" ")).toContain(reasonId);
    await click("http-monitor-resume");
    expect(networkHttpMonitorResume).not.toHaveBeenCalled();

    // Connected: Not started, and Start runs it there.
    await act(async () => {
      seedAgentsRegion({ remoteAgents: [agent("connected")] });
    });
    await flush();
    expect(q("http-monitor-state")?.getAttribute("data-kind")).toBe("notStarted");
    expect(q("http-monitor-step-connectAgent")).toBeNull();
    expect(q("http-monitor-resume")?.getAttribute("aria-disabled")).not.toBe("true");
    await click("http-monitor-resume");
    expect(networkHttpMonitorResume).toHaveBeenCalledWith("mon-new");
  });
});
