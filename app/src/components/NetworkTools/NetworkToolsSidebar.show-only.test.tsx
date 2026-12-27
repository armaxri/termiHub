/**
 * #9344: Monitors answers "which of mine are broken?" as Services does. The
 * shared "Show only" chips above the list count the monitors that need a
 * look, by the state word their rows show; pressing one shows only those
 * rows, pressing it again (or Show all) shows all. The header names the
 * problems in the group-line style, also while it is closed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkHttpMonitorList } from "@/services/networkApi";
import type { HttpMonitorState } from "@/types/network";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { useSidebarSections } from "@/components/Sidebar/sidebarSections";
import { NetworkToolsSidebar } from "./NetworkToolsSidebar";
import { useMonitorEditRequest } from "./monitorEditRequest";
import { monitorRowMarker } from "./monitorRow";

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

/** Monitors in mixed states, each id saying its state. */
const MONITORS: Record<string, Partial<HttpMonitorState>> = {
  up: { running: true, lastResult: result(true) },
  "down-a": { running: true, lastResult: result(false) },
  "down-b": { running: true, lastResult: result(false) },
  overdue: { running: true, lastResult: result(true, 10 * 60_000) },
  paused: { running: true, paused: true, lastResult: result(true) },
  stopped: { running: false, lastResult: result(true) },
  failed: { running: false, lastResult: result(false) },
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
const click = (el: HTMLElement | null) => act(() => el!.click());

/** The monitor rows the list shows, by id. */
const rows = () =>
  Array.from(container.querySelectorAll<HTMLElement>('[data-testid^="monitor-row-"]'))
    .map((row) => row.dataset.testid!.replace(/^monitor-row-/, ""))
    .filter((id) => id in MONITORS);

/** The chips, as their words. */
const chips = () =>
  Array.from(q("network-monitors-counts")?.querySelectorAll("button") ?? []).map(
    (b) => b.textContent
  );

function type(value: string) {
  const input = q("network-tools-search") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("Monitors' Show only counts (#9344)", () => {
  beforeEach(async () => {
    useMonitorEditRequest.getState().clear();
    useSidebarSections.setState({ choices: {} });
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
    useSidebarSections.setState({ choices: {} });
  });

  it("counts the problems only, the most urgent first, with the shared chips", () => {
    expect(q("network-monitors-counts")?.classList.contains("ui-show-only")).toBe(true);
    expect(q("network-monitors-counts")?.getAttribute("aria-label")).toBe("Show only");
    // Up, paused and stopped by the user need no look.
    expect(chips()).toEqual(["2 down", "1 failed", "1 overdue", "1 offline"]);
  });

  it("each chip's count matches the rows whose mark says that state", () => {
    const monitors = Object.keys(MONITORS).map(monitor);
    for (const [chipId, kind] of [
      ["down", "down"],
      ["lastCheckFailed", "lastCheckFailed"],
      ["overdue", "overdue"],
      ["agentOffline", "agentOffline"],
    ]) {
      const n = monitors.filter((m) => monitorRowMarker(m, NOW).kind === kind).length;
      expect(q(`monitor-count-${chipId}`)?.textContent).toMatch(new RegExp(`^${n} `));
    }
  });

  it("a chip shows only its rows, says so, and pressing it again shows all", () => {
    expect(rows()).toHaveLength(8);
    click(q("monitor-count-down"));
    expect(rows()).toEqual(["down-a", "down-b"]);
    expect(q("monitor-count-down")?.getAttribute("aria-pressed")).toBe("true");
    expect(q("network-monitors-shown")?.textContent).toContain("Only monitors that are down.");
    click(q("monitor-count-down"));
    expect(rows()).toHaveLength(8);
    expect(q("network-monitors-shown")).toBeNull();
  });

  it("Show all shows every monitor again", () => {
    click(q("monitor-count-overdue"));
    expect(rows()).toEqual(["overdue"]);
    click(q("network-monitors-show-all"));
    expect(rows()).toHaveLength(8);
  });

  it("the header names the problems while closed, in the group-line style", () => {
    // Open, the chips under it say them: the line does not repeat them.
    expect(q("network-monitors-problems")).toBeNull();
    click(q("network-monitors-toggle"));
    const line = q("network-monitors-problems");
    expect(line?.textContent).toBe("2 down · 1 failed");
    // The failure glyph and red, as a Services group's error count.
    const down = line?.querySelector('[data-count-id="down"]');
    expect(down?.classList.contains("sidebar-group-count__problem--error")).toBe(true);
    expect(down?.querySelector("svg[data-icon]")).not.toBeNull();
    expect(q("network-monitors-header")?.classList.contains("sidebar-group-line")).toBe(true);
  });

  it("a search shows its matches, not the counts", () => {
    type("down");
    expect(q("network-monitors-counts")).toBeNull();
  });
});
