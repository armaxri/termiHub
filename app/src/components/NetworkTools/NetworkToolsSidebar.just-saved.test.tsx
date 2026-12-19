/**
 * The monitor just saved on the monitor page shows the one shared just-saved
 * mark (#8029, #7954) on its sidebar row, and only for a moment.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkHttpMonitorList } from "@/services/networkApi";
import { ROW_JUST_SAVED_MS } from "@/components/ui/rowState";
import { markRowSaved } from "@/store/savedRows";
import type { HttpMonitorState } from "@/types/network";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { NetworkToolsSidebar } from "./NetworkToolsSidebar";

vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
  networkHttpMonitorStop: vi.fn(() => Promise.resolve()),
  networkHttpMonitorPause: vi.fn(() => Promise.resolve()),
  networkHttpMonitorResume: vi.fn(() => Promise.resolve()),
  networkHttpMonitorRemove: vi.fn(() => Promise.resolve()),
  networkHttpMonitorUpdate: vi.fn(() => Promise.resolve()),
  onHttpMonitorCheck: vi.fn(() => Promise.resolve(() => {})),
  onHttpMonitorChanged: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

const NOW = 1_700_000_000_000;

function monitor(id: string, overrides: Partial<HttpMonitorState> = {}): HttpMonitorState {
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
    lastResult: { monitorId: id, statusCode: 200, latencyMs: 42, ok: true, timestampMs: NOW },
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;
const openTab = vi.fn();

async function render(monitors: HttpMonitorState[]) {
  vi.mocked(networkHttpMonitorList).mockResolvedValue(monitors);
  await act(async () => {
    root.render(withTooltip(<NetworkToolsSidebar />));
  });
  await act(async () => {
    await Promise.resolve();
  });
}

const rowOf = (id: string) =>
  container.querySelector<HTMLElement>(`[data-testid="monitor-item-${id}"]`)!;
const marked = (id: string) => rowOf(id).classList.contains("ui-row--just-saved");

describe("NetworkToolsSidebar — the just-saved monitor row (#8029)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    useAppStore.setState({ httpMonitors: [], openNetworkDiagnosticTab: openTab });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("marks the monitor the monitor page saved with the shared mark, then unmarks it", async () => {
    // Not the first row: that one is the selected one, and the mark is its own.
    await render([monitor("web"), monitor("api")]);
    expect(marked("api")).toBe(false);

    act(() => markRowSaved("monitors", "api"));
    expect(marked("api")).toBe(true);
    expect(rowOf("api").getAttribute("data-just-saved")).toBe("true");
    expect(rowOf("api").classList.contains("ui-row--selected")).toBe(false);
    expect(marked("web")).toBe(false);

    act(() => vi.advanceTimersByTime(ROW_JUST_SAVED_MS));
    expect(marked("api")).toBe(false);
  });
});
