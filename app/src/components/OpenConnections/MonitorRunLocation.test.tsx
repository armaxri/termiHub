/**
 * The system-monitor "Run on" control (#2593) lets a user pick where a monitor
 * runs — This computer (default) or a connected agent — and reconnects the
 * monitor so the streamed samples come from the chosen host. This pins:
 *   - the selector renders on the monitor row, and
 *   - choosing an agent records the vantage and reconnects the monitor
 *     (disconnect → reconnect) forwarding the chosen run-location.
 *
 * The Radix `Select` inside {@link RunLocationSelect} is not interactive under
 * jsdom, so it is mocked to a button that fires `onChange` with the first agent
 * — the wiring under test is the handler, not the primitive.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

import { useRunLocationStore } from "@/store/runLocationStore";
import { useAppStore } from "@/store/appStore";
import type { MonitoringEntry } from "@/types/monitoring";
import { MonitorRunLocation } from "./MonitorRunLocation";

vi.mock("@/store/useProjectedAgents", () => ({
  useProjectedAgents: () => ({ remoteAgents: [{ id: "build", name: "Build box" }] }),
}));

const toastFailure = vi.fn();
vi.mock("@/components/ui", () => ({
  toast: { success: vi.fn(), error: vi.fn(), failure: (f: unknown) => toastFailure(f) },
}));

// Expose the selector's onChange as a click that chooses the first agent.
vi.mock("@/components/RunLocationSelect", () => ({
  RunLocationSelect: ({
    onChange,
    agents,
  }: {
    onChange: (l: { kind: "agent"; agentId: string }) => void;
    agents: { id: string }[];
  }) => (
    <button
      data-testid="mock-select-agent"
      onClick={() => onChange({ kind: "agent", agentId: agents[0].id })}
    >
      pick agent
    </button>
  ),
}));

const entry: MonitoringEntry = {
  key: "sess-1",
  host: "host-a",
  monitorSessionId: "sess-1",
  stats: null,
  loading: false,
  error: null,
  status: "live",
  sampleCount: 3,
  paused: false,
  intervalMs: 2000,
};

let container: HTMLDivElement;
let root: Root;
let connectMonitoring: ReturnType<typeof useAppStore.getState>["connectMonitoring"] &
  ReturnType<typeof vi.fn>;
let disconnectMonitoring: ReturnType<typeof useAppStore.getState>["disconnectMonitoring"] &
  ReturnType<typeof vi.fn>;

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("MonitorRunLocation", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useRunLocationStore.setState({ systemMonitorLocations: {} });
    connectMonitoring = vi.fn(() => Promise.resolve()) as typeof connectMonitoring;
    disconnectMonitoring = vi.fn(() => Promise.resolve()) as typeof disconnectMonitoring;
    useAppStore.setState({ connectMonitoring, disconnectMonitoring });
    toastFailure.mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders the selector", async () => {
    await act(async () => {
      root.render(<MonitorRunLocation entry={entry} />);
    });
    await flush();
    expect(container.querySelector('[data-testid="mock-select-agent"]')).not.toBeNull();
  });

  it("records the agent vantage and reconnects with the chosen host", async () => {
    await act(async () => {
      root.render(<MonitorRunLocation entry={entry} />);
    });
    await flush();

    const btn = container.querySelector<HTMLButtonElement>('[data-testid="mock-select-agent"]')!;
    await act(async () => {
      btn.click();
    });
    await flush();

    // Reconnect: tear down the current subscription, then re-open on the agent.
    expect(disconnectMonitoring).toHaveBeenCalledWith("sess-1");
    expect(connectMonitoring).toHaveBeenCalledWith("sess-1", "host-a", {
      kind: "agent",
      agentId: "build",
    });
    // The chosen vantage is recorded so the selector keeps showing it.
    expect(useRunLocationStore.getState().systemMonitorLocations["sess-1"]).toEqual({
      kind: "agent",
      agentId: "build",
    });
  });

  it("is a no-op when the chosen vantage is unchanged", async () => {
    // Already on the agent the mocked selector fires: re-picking it must not
    // churn a live subscription.
    useRunLocationStore.setState({
      systemMonitorLocations: { "sess-1": { kind: "agent", agentId: "build" } },
    });
    await act(async () => {
      root.render(<MonitorRunLocation entry={entry} />);
    });
    await flush();

    const btn = container.querySelector<HTMLButtonElement>('[data-testid="mock-select-agent"]')!;
    await act(async () => {
      btn.click();
    });
    await flush();

    expect(disconnectMonitoring).not.toHaveBeenCalled();
    expect(connectMonitoring).not.toHaveBeenCalled();
  });

  async function pickAgent() {
    await act(async () => {
      root.render(<MonitorRunLocation entry={entry} />);
    });
    await flush();
    const btn = container.querySelector<HTMLButtonElement>('[data-testid="mock-select-agent"]')!;
    await act(async () => {
      btn.click();
    });
    await flush();
  }

  it("a failed change opens the monitor again where it ran and says so (#9340)", async () => {
    connectMonitoring.mockImplementation((_key: string, _host: string, location: unknown) =>
      location && (location as { kind: string }).kind === "agent"
        ? Promise.reject(new Error("agent gone"))
        : Promise.resolve()
    );
    await pickAgent();

    // Reconnected on the previous vantage, so the rolled-back selector is true.
    expect(connectMonitoring).toHaveBeenLastCalledWith("sess-1", "host-a", {
      kind: "thisComputer",
    });
    expect(useRunLocationStore.getState().systemMonitorLocations["sess-1"]).toEqual({
      kind: "thisComputer",
    });
    expect(toastFailure).toHaveBeenCalledTimes(1);
    expect(toastFailure.mock.calls[0][0]).toMatchObject({
      title: "Couldn't change run location",
      next: "Monitoring still runs where it did.",
    });
  });

  it("says plainly that monitoring stopped when it cannot run where it did either", async () => {
    connectMonitoring.mockImplementation(() => Promise.reject(new Error("host down")));
    await pickAgent();

    expect(connectMonitoring).toHaveBeenCalledTimes(2);
    expect(toastFailure.mock.calls[0][0]).toMatchObject({
      title: "Couldn't change run location",
      next: "Monitoring stopped.",
    });
    expect(typeof (toastFailure.mock.calls[0][0] as { retry?: unknown }).retry).toBe("function");
  });
});
