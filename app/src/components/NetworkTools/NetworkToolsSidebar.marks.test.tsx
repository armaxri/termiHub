/**
 * #9039: a monitor row marks its state by the service row's rule. No mark
 * means stopped in both sidebars, up is the green running dot, checking,
 * starting and stopping each say their own word beside the spinner, and an
 * overdue monitor says why under its row at rest, in the warning tone.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkHttpMonitorList } from "@/services/networkApi";
import type { HttpMonitorState } from "@/types/network";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { TreeRowMark } from "@/components/Sidebar/TreeListRow";
import { runStateMark, type RunState } from "@/components/Sidebar/runStateMark";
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

const NOW = Date.now();

function result(ok: boolean, ageMs = 1_000): HttpMonitorState["lastResult"] {
  return {
    monitorId: "m",
    timestampMs: NOW - ageMs,
    ok,
    statusCode: ok ? 200 : 503,
    latencyMs: 12,
    error: null,
  };
}

/** One monitor per state, its id the state's name. */
const MONITORS: Record<string, Partial<HttpMonitorState>> = {
  up: { running: true, lastResult: result(true) },
  stopped: { running: false, lastResult: result(true) },
  checking: { running: true, lastResult: null },
  starting: { running: false, status: "starting", lastResult: null },
  stopping: { running: true, status: "stopping", lastResult: result(true) },
  down: { running: true, lastResult: result(false) },
  overdue: { running: true, lastResult: result(true, 10 * 60_000) },
  offline: { running: false, status: "notReachable", lastResult: null },
};

function monitor(id: string): HttpMonitorState {
  return {
    config: {
      id,
      url: `http://${id}.example/health`,
      intervalMs: 30_000,
      method: "GET",
      expectedStatus: 200,
      timeoutMs: 10_000,
      name: id,
    },
    running: true,
    paused: false,
    lastResult: null,
    ...MONITORS[id],
  } as HttpMonitorState;
}

let container: HTMLDivElement;
let root: Root;
const flush = () => act(async () => void (await Promise.resolve()));
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/** What a mark looks like: its tone, its glyph and its word. */
function look(mark: Element | null | undefined) {
  if (!mark) return null;
  const glyph = mark.querySelector(".ui-spinner")
    ? "spinner"
    : (mark.querySelector("svg[data-icon]")?.getAttribute("data-icon") ??
      [...(mark.querySelector(".status-dot")?.classList ?? [])].join(" "));
  return {
    tone: [...mark.classList].find(
      (c) => c.startsWith("tree-row-mark--") && c !== "tree-row-mark--word"
    ),
    glyph: glyph || null,
    word: mark.querySelector(":scope > span[aria-hidden]")?.textContent ?? null,
  };
}

/** The look of a monitor row's mark, `null` when it has none. */
const monitorLook = (id: string) => look(q(`monitor-row-${id}`)?.querySelector(".tree-row-mark"));

/** The look of the mark a service row draws in `state`. */
function serviceLook(state: RunState) {
  const mark = runStateMark(state, "detail");
  if (!mark) return null;
  const host = document.createElement("div");
  const r = createRoot(host);
  act(() => r.render(withTooltip(<TreeRowMark {...mark} />)));
  const seen = look(host.querySelector(".tree-row-mark"));
  act(() => r.unmount());
  return seen;
}

describe("monitor rows mark states as service rows do (#9039)", () => {
  beforeEach(async () => {
    useMonitorEditRequest.getState().clear();
    useAppStore.setState({ httpMonitors: [] });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.mocked(networkHttpMonitorList).mockResolvedValue(Object.keys(MONITORS).map(monitor));
    await act(async () => {
      root.render(withTooltip(<NetworkToolsSidebar />));
    });
    await flush();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it.each([
    ["up", "running"],
    ["stopped", "stopped"],
    ["starting", "starting"],
    ["stopping", "stopping"],
    ["down", "failed"],
    ["overdue", "failing"],
    ["offline", "offline"],
  ] as const)("a %s monitor shows a %s service's mark", (id, state) => {
    expect(monitorLook(id)).toEqual(serviceLook(state));
  });

  it("up is the green running dot; stopped has no mark", () => {
    expect(monitorLook("up")?.glyph).toContain("status-dot--success");
    expect(monitorLook("stopped")).toBeNull();
  });

  it("checking, starting and stopping each say their own word beside the spinner", () => {
    const words = ["checking", "starting", "stopping"].map((id) => monitorLook(id));
    expect(words.map((w) => w?.glyph)).toEqual(["spinner", "spinner", "spinner"]);
    expect(words.map((w) => w?.word)).toEqual(["Checking", "Starting", "Stopping"]);
  });

  it("an overdue monitor says since when it has not checked, under its row, in the warning tone", () => {
    const line = q("monitor-reason-overdue");
    expect(line).not.toBeNull();
    expect(line?.textContent).toMatch(/^No check since \d{2}:\d{2}\./);
    expect(line?.getAttribute("data-state")).toBe("warning");
    // It runs: nothing to start.
    expect(q("monitor-reason-step-start-overdue")).toBeNull();
  });
});
