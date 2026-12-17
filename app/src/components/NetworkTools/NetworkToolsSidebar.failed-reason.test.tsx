/**
 * #7955: a monitor whose last check failed says why on its row, with the fix
 * ("Edit…") and Start, the way a failed Services row says its reason with
 * its fix and Retry (Rule 7).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkHttpMonitorList, networkHttpMonitorResume } from "@/services/networkApi";
import type { HttpMonitorState } from "@/types/network";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { NetworkToolsSidebar } from "./NetworkToolsSidebar";
import { useMonitorEditRequest } from "./monitorEditRequest";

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

const REFUSED = "Connection refused: nothing is listening on 127.0.0.1:65381";

function monitor(overrides: Partial<HttpMonitorState> = {}): HttpMonitorState {
  return {
    config: {
      id: "mon-1",
      url: "http://127.0.0.1:65381/health",
      intervalMs: 30_000,
      method: "GET",
      expectedStatus: 200,
      timeoutMs: 10_000,
      name: "Shop",
      description: "Shop health",
    },
    running: false,
    paused: false,
    lastResult: {
      monitorId: "mon-1",
      timestampMs: Date.now() - 1_000,
      ok: false,
      statusCode: null,
      latencyMs: null,
      error: REFUSED,
    },
    ...overrides,
  } as HttpMonitorState;
}

let container: HTMLDivElement;
let root: Root;
const openTab = vi.fn();
const flush = () => act(async () => void (await Promise.resolve()));
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function render(list: HttpMonitorState[]) {
  vi.mocked(networkHttpMonitorList).mockResolvedValue(list);
  await act(async () => {
    root.render(withTooltip(<NetworkToolsSidebar />));
  });
  await flush();
}

describe("NetworkToolsSidebar — a failed monitor says why and what next (#7955)", () => {
  beforeEach(() => {
    openTab.mockReset();
    vi.mocked(networkHttpMonitorResume).mockClear();
    useMonitorEditRequest.getState().clear();
    useAppStore.setState({ httpMonitors: [], openNetworkDiagnosticTab: openTab });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("a stopped monitor whose check failed shows the failure on its reason line", async () => {
    await render([monitor()]);
    expect(q("monitor-marker-mon-1")?.textContent).toBe("Stopped, last check failed");
    expect(q("monitor-reason-mon-1")?.textContent).toContain(REFUSED);
  });

  it("offers Edit… as the fix and Start as a quiet word, as a failed service does", async () => {
    await render([monitor()]);
    const edit = q("monitor-step-edit-mon-1");
    const start = q("monitor-step-start-mon-1");
    expect(edit?.textContent).toBe("Edit…");
    expect(start?.textContent).toBe("Start");
    // The Services row's fix-and-Retry control: the fix a button, the run a word.
    expect(edit?.closest(".service-row__control")).not.toBeNull();
    expect(start?.className).toContain("ui-btn--link");
    // Start is said once: not also an unlabelled icon beside it.
    expect(container.querySelector('[aria-label="Resume monitor"]')).toBeNull();
  });

  it("Edit… opens the monitor's form, Start starts it", async () => {
    await render([monitor()]);
    await act(async () => q("monitor-step-edit-mon-1")!.click());
    expect(useMonitorEditRequest.getState().editId).toBe("mon-1");
    expect(openTab).toHaveBeenCalledWith("http-monitor");
    await act(async () => q("monitor-step-start-mon-1")!.click());
    await flush();
    expect(networkHttpMonitorResume).toHaveBeenCalledWith("mon-1");
  });

  it("a running monitor that is down shows why, with Edit…, and no Start", async () => {
    await render([monitor({ running: true })]);
    expect(q("monitor-reason-mon-1")?.textContent).toContain(REFUSED);
    expect(q("monitor-step-edit-mon-1")).not.toBeNull();
    expect(q("monitor-step-start-mon-1")).toBeNull();
  });

  it("an unexpected status says what came back and what was expected", async () => {
    await render([
      monitor({
        lastResult: {
          monitorId: "mon-1",
          timestampMs: Date.now(),
          ok: false,
          statusCode: 503,
          latencyMs: 12,
          error: null,
        },
      } as Partial<HttpMonitorState>),
    ]);
    expect(q("monitor-reason-mon-1")?.textContent).toContain("HTTP 503, expected 200");
  });

  it("a stopped monitor whose check passed has no reason line", async () => {
    await render([
      monitor({
        lastResult: {
          monitorId: "mon-1",
          timestampMs: Date.now(),
          ok: true,
          statusCode: 200,
          latencyMs: 12,
          error: null,
        },
      } as Partial<HttpMonitorState>),
    ]);
    expect(q("monitor-reason-mon-1")).toBeNull();
    expect(q("monitor-step-edit-mon-1")).toBeNull();
  });
});
