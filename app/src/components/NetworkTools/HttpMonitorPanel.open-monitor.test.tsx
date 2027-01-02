/**
 * #7955: the sidebar is the one list of monitors. The monitor page lists
 * them no second time; the header of the open monitor holds what can be done
 * with it: Edit, Pause, Start or Resume, Stop, and Delete through the one
 * delete flow (#7909).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import {
  networkHttpMonitorList,
  networkHttpMonitorPause,
  networkHttpMonitorRemove,
  networkHttpMonitorResume,
  networkHttpMonitorStop,
} from "@/services/networkApi";
import type { HttpMonitorState } from "@/types/network";
import { flushPendingDeletes } from "@/utils/undoableDelete";
import { withTooltip } from "@/test/tooltip";
import { chooseOpenMenuItem, openRowMenuByTestId } from "@/test/monitorRowMenu";
import { HttpMonitorPanel } from "./HttpMonitorPanel";
import { useDeletedMonitors } from "./monitorDelete";
import { useMonitorShowRequest } from "./monitorShowRequest";
import { useMonitorEditRequest } from "./monitorEditRequest";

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

function monitor(overrides: Partial<HttpMonitorState> = {}): HttpMonitorState {
  return {
    config: {
      id: "mon-1",
      url: "https://shop.example/health",
      intervalMs: 30_000,
      method: "GET",
      expectedStatus: 200,
      timeoutMs: 10_000,
      name: "Shop",
    },
    running: true,
    paused: false,
    lastResult: null,
    ...overrides,
  } as HttpMonitorState;
}

let container: HTMLDivElement;
let root: Root;
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function flush() {
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function click(id: string) {
  await act(async () => q(id)!.click());
  await flush();
}

/** Render the page with `list` and open its first monitor, as the sidebar does. */
async function openMonitor(list: HttpMonitorState[]) {
  vi.mocked(networkHttpMonitorList).mockResolvedValue(list);
  useMonitorShowRequest.getState().request(list[0].config.id);
  await act(async () => {
    root.render(withTooltip(<HttpMonitorPanel />));
  });
  await flush();
}

describe("HttpMonitorPanel — the open monitor's header (#7955)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useDeletedMonitors.setState({ ids: [] });
    useMonitorShowRequest.getState().clear();
    useMonitorEditRequest.getState().clear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("lists the saved monitors no second time: the sidebar is the one list", async () => {
    await openMonitor([monitor(), monitor({ config: { ...monitor().config, id: "mon-2" } })]);
    expect(q("monitor-row-mon-1")).toBeNull();
    expect(q("monitor-row-mon-2")).toBeNull();
    expect(container.textContent).not.toContain("Show checks");
  });

  it("a running monitor's header offers Edit, Pause, Stop and a '…' with Delete", async () => {
    await openMonitor([monitor()]);
    expect(q("http-monitor-displayed-title")?.textContent).toContain("Shop");
    // The page title names it: the section is only "Checks" (#9971).
    expect(q("http-monitor-page-title")?.textContent).toBe("Shop");
    expect(q("http-monitor-checks-heading")?.textContent).toBe("Checks");
    expect(q("http-monitor-edit")).not.toBeNull();
    expect(q("http-monitor-pause")).not.toBeNull();
    expect(q("http-monitor-stop")).not.toBeNull();
    // Delete… is the "…" menu's (#9934).
    expect(q("http-monitor-more")).not.toBeNull();
    expect(q("http-monitor-resume")).toBeNull();
    await click("http-monitor-pause");
    expect(networkHttpMonitorPause).toHaveBeenCalledWith("mon-1");
    await click("http-monitor-stop");
    expect(networkHttpMonitorStop).toHaveBeenCalledWith("mon-1");
  });

  it("a stopped monitor's header offers Start, not Stop or Pause", async () => {
    await openMonitor([monitor({ running: false })]);
    expect(q("http-monitor-resume")?.textContent).toBe("Start");
    expect(q("http-monitor-stop")).toBeNull();
    expect(q("http-monitor-pause")).toBeNull();
    await click("http-monitor-resume");
    expect(networkHttpMonitorResume).toHaveBeenCalledWith("mon-1");
  });

  it("a paused monitor's header offers Resume", async () => {
    await openMonitor([monitor({ paused: true })]);
    expect(q("http-monitor-resume")?.textContent).toBe("Resume");
  });

  it("Delete asks first, then removes it once the Undo window ends", async () => {
    await openMonitor([monitor({ running: false })]);
    await openRowMenuByTestId("http-monitor-more");
    await chooseOpenMenuItem("http-monitor-delete");
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="confirm-delete-confirm"]')!.click();
    });
    await flush();
    // Its checks leave the page with it.
    expect(q("http-monitor-displayed-title")).toBeNull();
    await act(() => flushPendingDeletes());
    expect(networkHttpMonitorRemove).toHaveBeenCalledWith("mon-1");
  });

  it("says why the open monitor does not check, with its next step", async () => {
    await openMonitor([
      monitor({
        running: false,
        status: "error",
        reason: "Not started: termiHub cannot read where it runs.",
        config: { ...monitor().config, host: { kind: "cloud" } as never },
      } as Partial<HttpMonitorState>),
    ]);
    expect(q("http-monitor-reason")?.textContent).toContain("cannot read where it runs");
    await click("http-monitor-step-setUpAgain");
    expect(q("http-monitor-page-title")?.textContent).toBe("Set up Shop again");
  });
});
