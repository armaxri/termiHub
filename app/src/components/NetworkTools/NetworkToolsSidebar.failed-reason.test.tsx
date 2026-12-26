/**
 * #7955, #8114: a monitor whose last check failed says why in its row's one
 * mark, with Edit… and Start in its menu and Start on hover, the way a failed
 * Services row says its reason with its fix and Retry (Rule 7).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkHttpMonitorList, networkHttpMonitorResume } from "@/services/networkApi";
import type { HttpMonitorState } from "@/types/network";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { chooseInRowMore, openRowMore, rowMark } from "@/test/sharedRow";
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

  it("a stopped monitor whose check failed says the failure in its mark", async () => {
    await render([monitor()]);
    const said = rowMark("monitor-row-mon-1") ?? "";
    expect(said.startsWith("Stopped, last check failed")).toBe(true);
    expect(said).toContain(REFUSED);
  });

  it("offers Start on hover and Edit… and Start in its menu, as a failed service does", async () => {
    await render([monitor()]);
    expect(q("monitor-start-mon-1")?.getAttribute("aria-label")).toBe("Start Shop");
    // Start is said once on the row: not also a Resume beside it.
    expect(container.querySelector('[aria-label="Resume monitor"]')).toBeNull();
    const items = await openRowMore("monitor-more-mon-1");
    expect(items).toContain("Edit…");
    expect(items.some((item) => item.startsWith("Start"))).toBe(true);
  });

  it("Edit… opens the monitor's form, Start starts it", async () => {
    await render([monitor()]);
    await chooseInRowMore("monitor-more-mon-1", "monitor-menu-edit-mon-1");
    expect(useMonitorEditRequest.getState().editId).toBe("mon-1");
    expect(openTab).toHaveBeenCalledWith("http-monitor");
    await act(async () => q("monitor-start-mon-1")!.click());
    await flush();
    expect(networkHttpMonitorResume).toHaveBeenCalledWith("mon-1");
  });

  it("a running monitor that is down says why, with Edit…, and no Start", async () => {
    await render([monitor({ running: true })]);
    expect(rowMark("monitor-row-mon-1")).toContain(REFUSED);
    await openRowMore("monitor-more-mon-1");
    expect(q("monitor-start-mon-1")).toBeNull();
    expect(document.querySelector('[data-testid="monitor-menu-edit-mon-1"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="monitor-menu-start-mon-1"]')).toBeNull();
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
    expect(rowMark("monitor-row-mon-1")).toContain("HTTP 503, expected 200");
  });

  it("shows the reason, Edit… and Start under a stopped failed row at rest (#8333)", async () => {
    await render([monitor()]);
    const line = q("monitor-reason-mon-1");
    expect(line?.textContent).toContain(REFUSED);
    expect(line?.getAttribute("data-state")).toBe("error");
    // The shared failed-row line, the one a failed agent's row draws.
    expect(line?.className).toContain("agent-node__reason");
    expect(q("monitor-reason-step-edit-mon-1")?.textContent).toBe("Edit…");
    expect(q("monitor-reason-step-start-mon-1")?.textContent).toBe("Start");
    await act(async () => q("monitor-reason-step-start-mon-1")!.click());
    await flush();
    expect(networkHttpMonitorResume).toHaveBeenCalledWith("mon-1");
    await act(async () => q("monitor-reason-step-edit-mon-1")!.click());
    expect(useMonitorEditRequest.getState().editId).toBe("mon-1");
  });

  it("a down row says its reason and Edit…, but no Start (#8333)", async () => {
    await render([monitor({ running: true })]);
    expect(q("monitor-reason-mon-1")?.textContent).toContain(REFUSED);
    expect(q("monitor-reason-step-edit-mon-1")).not.toBeNull();
    expect(q("monitor-reason-step-start-mon-1")).toBeNull();
  });

  it("down, stopped after a failure and stopped each look their own way (#8333)", async () => {
    const passed = {
      monitorId: "mon-3",
      timestampMs: Date.now(),
      ok: true,
      statusCode: 200,
      latencyMs: 12,
      error: null,
    };
    const ids = (m: HttpMonitorState, id: string): HttpMonitorState =>
      ({ ...m, config: { ...m.config, id, name: id } }) as HttpMonitorState;
    await render([
      ids(monitor({ running: true }), "down"),
      ids(monitor(), "failed"),
      ids(monitor({ lastResult: passed } as Partial<HttpMonitorState>), "stopped"),
    ]);
    const look = (id: string) => {
      const mark = q(`monitor-marker-${id}`);
      if (!mark) return null;
      return {
        tone: [...mark.classList].find((c) => /^tree-row-mark--(error|muted)$/.test(c)),
        glyph: mark.querySelector("svg")?.getAttribute("data-icon") ?? null,
        word: mark.querySelector("span")?.textContent ?? null,
      };
    };
    expect(look("down")).toEqual({ tone: "tree-row-mark--error", glyph: "failure", word: null });
    expect(look("failed")).toEqual({
      tone: "tree-row-mark--error",
      glyph: "failure",
      word: "Stopped",
    });
    // Stopped by the user: no mark, as a stopped service (#9039).
    expect(look("stopped")).toBeNull();
    // Only the failed ones say why under the row.
    expect(q("monitor-reason-stopped")).toBeNull();
  });

  it("a stopped monitor whose check passed says no failure", async () => {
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
    // No mark, as a stopped service (#9039), and nothing under the row.
    expect(rowMark("monitor-row-mon-1")).toBeNull();
    expect(q("monitor-reason-mon-1")).toBeNull();
  });
});
