/**
 * #6830: opening a monitor (sidebar row, its menu, a down alert) shows that
 * monitor's checks at the top of the page, with the New monitor form folded
 * behind a button, and asking again for another monitor switches to it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkHttpMonitorList } from "@/services/networkApi";
import { listHttpMonitorChecks } from "@/services/networkHistoryApi";
import type { HttpMonitorState } from "@/types/network";
import { HttpMonitorPanel } from "./HttpMonitorPanel";
import { useMonitorShowRequest } from "./monitorShowRequest";
import { useMonitorEditRequest } from "./monitorEditRequest";
import { withTooltip } from "@/test/tooltip";

vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorStart: vi.fn(() =>
    Promise.resolve({ monitorId: "mon-new", started: true, reason: null })
  ),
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

let container: HTMLDivElement;
let root: Root;

async function flush() {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

const q = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function monitor(id: string, name: string): HttpMonitorState {
  return {
    config: {
      id,
      url: `https://${id}.example/health`,
      intervalMs: 30_000,
      method: "GET",
      expectedStatus: 200,
      timeoutMs: 10_000,
      name,
    },
    running: true,
    paused: false,
    lastResult: null,
  } as unknown as HttpMonitorState;
}

const LIST = [monitor("mon-a", "Shop"), monitor("mon-b", "Billing")];

async function render() {
  vi.mocked(networkHttpMonitorList).mockResolvedValue(LIST);
  await act(async () => {
    root.render(withTooltip(<HttpMonitorPanel />));
  });
  await flush();
}

describe("HttpMonitorPanel — open a monitor (#6830)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    useMonitorShowRequest.getState().clear();
    useMonitorEditRequest.getState().clear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("opens on the asked monitor's checks with the form folded", async () => {
    useMonitorShowRequest.getState().request("mon-b");
    await render();
    expect(q("http-monitor-displayed-title")?.textContent).toContain("Billing");
    expect(listHttpMonitorChecks).toHaveBeenCalledWith("mon-b", expect.any(Number));
    expect(q("http-monitor-editor")).toBeNull();
    expect(q("http-monitor-new")).toBeNull();
    expect(useMonitorShowRequest.getState().showId).toBeNull();
  });

  it("switches to another monitor asked for while open", async () => {
    useMonitorShowRequest.getState().request("mon-a");
    await render();
    expect(q("http-monitor-displayed-title")?.textContent).toContain("Shop");
    act(() => useMonitorShowRequest.getState().request("mon-b"));
    await flush();
    expect(q("http-monitor-displayed-title")?.textContent).toContain("Billing");
  });

  it("New monitor unfolds the form, from the page or the sidebar", async () => {
    useMonitorShowRequest.getState().request("mon-a");
    await render();
    await act(async () => useMonitorShowRequest.getState().requestNew());
    await flush();
    expect(q("http-monitor-page-title")?.textContent).toBe("New monitor");
    // The shown monitor's checks stay below the form.
    expect(q("http-monitor-displayed-title")?.textContent).toContain("Shop");

    act(() => useMonitorShowRequest.getState().request("mon-b"));
    await flush();
    expect(q("http-monitor-editor")).toBeNull();
    act(() => useMonitorShowRequest.getState().requestNew());
    await flush();
    expect(q("http-monitor-page-title")?.textContent).toBe("New monitor");
  });

  it("Edit unfolds the form with the monitor in it", async () => {
    useMonitorShowRequest.getState().request("mon-a");
    await render();
    await act(async () => useMonitorEditRequest.getState().request("mon-b"));
    await flush();
    expect(q("http-monitor-page-title")?.textContent).toBe("Billing");
  });

  it("keeps the form when nothing was asked for", async () => {
    await render();
    expect(q("http-monitor-page-title")?.textContent).toBe("New monitor");
    expect(q("http-monitor-new")).toBeNull();
  });
});
