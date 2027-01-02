/**
 * A sidebar monitor row reads like a Services row (#8114): where it runs and
 * the whole reason in its tooltip, the state in its one mark, the next step
 * first in its menu, and only the actions that can be done now.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkHttpMonitorList } from "@/services/networkApi";
import type { HttpMonitorState } from "@/types/network";
import { useAppStore } from "@/store/appStore";
import { seedAgentsRegion, setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import { withTooltip } from "@/test/tooltip";
import { openRowMore, rowMark, rowTip } from "@/test/sharedRow";
import { NetworkToolsSidebar } from "./NetworkToolsSidebar";
import { useMonitorEditRequest } from "./monitorEditRequest";

const { connectAgent } = vi.hoisted(() => ({ connectAgent: vi.fn(() => Promise.resolve()) }));
vi.mock("@/hooks/useConnectAgent", () => ({ useConnectAgent: () => connectAgent }));
vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
  networkHttpMonitorStop: vi.fn(() => Promise.resolve()),
  networkHttpMonitorPause: vi.fn(() => Promise.resolve()),
  networkHttpMonitorResume: vi.fn(() => Promise.resolve()),
  networkHttpMonitorRemove: vi.fn(() => Promise.resolve()),
  onHttpMonitorCheck: vi.fn(() => Promise.resolve(() => {})),
  onHttpMonitorChanged: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

setupAgentsRegion();

const OFFLINE =
  "Its agent is not connected. It may still run there; termiHub cannot tell whether it checks.";
const UNREADABLE = "Not started: termiHub cannot read where it runs.";

function monitor(id: string, over: Partial<HttpMonitorState> = {}): HttpMonitorState {
  return {
    config: {
      id,
      url: `https://${id}.example.com/health`,
      intervalMs: 30_000,
      method: "GET",
      expectedStatus: 200,
      timeoutMs: 10_000,
    },
    running: true,
    paused: false,
    ...over,
  };
}

let container: HTMLDivElement;
let root: Root;
const openTab = vi.fn();
const q = (sel: string) => container.querySelector<HTMLElement>(sel);
/** The row's one hover action (#8114): its run control, if any. */
const runLabel = (id: string) =>
  q(`[data-testid="monitor-item-${id}"] .connection-tree__connect`)?.getAttribute("aria-label");
const menuItem = (testId: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

async function render(monitors: HttpMonitorState[]) {
  vi.mocked(networkHttpMonitorList).mockResolvedValue(monitors);
  await act(async () => root.render(withTooltip(<NetworkToolsSidebar />)));
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  useAppStore.setState({ httpMonitors: [], openNetworkDiagnosticTab: openTab });
  seedAgentsRegion({
    remoteAgents: [
      { id: "edge", name: "Edge gateway", config: {}, connectionState: "disconnected" } as never,
    ],
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("a monitor row in the words of Services", () => {
  it("says the machine it runs on", async () => {
    await render([
      monitor("far", {
        status: "running",
        config: { ...monitor("far").config, host: { kind: "agent", agentId: "edge" } } as never,
      }),
    ]);
    expect(rowTip("monitor-row-far")).toContain("Checks from Edge gateway");
    expect(q('[data-testid="monitor-row-far"]')!.textContent).not.toContain("Edge gateway");
  });

  it("not reachable: the state word, the whole reason, Connect agent, and no Resume", async () => {
    const far = monitor("far", {
      status: "notReachable",
      reason: OFFLINE,
      config: { ...monitor("far").config, host: { kind: "agent", agentId: "edge" } } as never,
    });
    await render([far]);
    // About its site, not its agent: "Offline" (round 2).
    expect(rowMark("monitor-row-far")).toMatch(/^Offline/);
    expect(rowMark("monitor-row-far")).toContain(OFFLINE);
    expect(runLabel("far")).toBe("Stop monitor");
    const items = await openRowMore("monitor-more-far");
    expect(items).not.toContain("Resume");
    expect(items).toContain("Connect agent");
    await act(async () => menuItem("monitor-step-connectAgent-far")!.click());
    expect(connectAgent).toHaveBeenCalledWith("edge");
    expect(openTab).not.toHaveBeenCalled();
  });

  it("refused by its offline agent: Offline as the others, its agent named, Connect agent, no Start (#10222)", async () => {
    const onEdge = { ...monitor("far").config, host: { kind: "agent", agentId: "edge" } } as never;
    const refused = monitor("new", {
      running: false,
      status: "error",
      reason: "Not started: its agent is not connected.",
      config: { ...(onEdge as object), id: "new" } as never,
    });
    const far = monitor("far", {
      running: false,
      status: "notReachable",
      reason: OFFLINE,
      config: onEdge,
    });
    await render([refused, far]);
    const mark = q('[data-testid="monitor-marker-new"]')!;
    expect(mark.getAttribute("data-kind")).toBe("agentOffline");
    expect(mark.getAttribute("data-kind")).toBe(
      q('[data-testid="monitor-marker-far"]')!.getAttribute("data-kind")
    );
    expect(rowMark("monitor-row-new")).toBe(
      "Offline: Edge gateway is not connected, so it did not start."
    );
    // No failure line under the row, as under the other offline one.
    expect(q('[data-testid="monitor-row-new"]')!.textContent).not.toContain("Not started");
    expect(runLabel("new")).toBeUndefined();
    const items = await openRowMore("monitor-more-new");
    expect(items).not.toContain("Start");
    expect(items).toContain("Connect agent");
    await act(async () => menuItem("monitor-step-connectAgent-new")!.click());
    expect(connectAgent).toHaveBeenCalledWith("edge");
  });

  it("stopping: nothing to run", async () => {
    await render([monitor("bye", { status: "stopping" })]);
    expect(runLabel("bye")).toBeUndefined();
    expect(q('[data-testid="monitor-more-bye"]')).not.toBeNull();
  });

  it("cannot read where it runs: a next step that opens it", async () => {
    const odd = monitor("odd", {
      running: false,
      status: "error",
      reason: UNREADABLE,
      config: { ...monitor("odd").config, host: { kind: "fromNewerVersion" } } as never,
    });
    await render([odd]);
    expect(rowMark("monitor-row-odd")).toMatch(/^Not started/);
    expect(rowMark("monitor-row-odd")).toContain(UNREADABLE);
    expect(rowTip("monitor-row-odd")).toContain("Checks from Location unknown");
    expect(runLabel("odd")).toBeUndefined();
    const items = await openRowMore("monitor-more-odd");
    expect(items).toContain("Set it up again");
    await act(async () => menuItem("monitor-step-setUpAgain-odd")!.click());
    expect(openTab).toHaveBeenCalled();
    // The page takes it into its form to set it up again (#7955).
    expect(useMonitorEditRequest.getState()).toMatchObject({ editId: "odd", kind: "repair" });
    useMonitorEditRequest.getState().clear();
  });
});
