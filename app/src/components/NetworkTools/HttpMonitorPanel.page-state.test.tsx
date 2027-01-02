/**
 * The monitor page (#9093, #9094): its header says the open monitor's state in
 * its sidebar row's words, Start is named Start, Edit never throws a draft
 * away, the repair form is headed for what it does, and the page has neither
 * a second empty state nor a Refresh with no visible effect.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkHttpMonitorList, networkHttpMonitorStart } from "@/services/networkApi";
import type { HttpMonitorState } from "@/types/network";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { HttpMonitorPanel } from "./HttpMonitorPanel";
import { useMonitorEditRequest } from "./monitorEditRequest";
import { useMonitorShowRequest } from "./monitorShowRequest";

vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorStart: vi.fn(() =>
    Promise.resolve({ monitorId: "new-1", started: true, reason: null })
  ),
  networkHttpMonitorStop: vi.fn(() => Promise.resolve()),
  networkHttpMonitorRemove: vi.fn(() => Promise.resolve()),
  networkHttpMonitorPause: vi.fn(() => Promise.resolve()),
  networkHttpMonitorResume: vi.fn(() => Promise.resolve()),
  networkHttpMonitorUpdate: vi.fn(() => Promise.resolve()),
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
  onHttpMonitorCheck: vi.fn(() => Promise.resolve(() => {})),
  onHttpMonitorChanged: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("@/services/networkHistoryApi", () => ({
  listHttpMonitorChecks: vi.fn(() => Promise.resolve([])),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("./LatencyChart", () => ({ LatencyChart: () => null }));

function monitor(over: Partial<HttpMonitorState> = {}): HttpMonitorState {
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
    running: false,
    paused: false,
    ...over,
  };
}

let container: HTMLDivElement;
let root: Root;
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const input = (id: string) => q(id) as HTMLInputElement;

async function flush() {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function click(id: string) {
  await act(async () => {
    (q(id) as HTMLButtonElement).click();
  });
  await flush();
}

function setInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

async function render(list: HttpMonitorState[]) {
  vi.mocked(networkHttpMonitorList).mockResolvedValue(list);
  await act(async () => root.render(withTooltip(<HttpMonitorPanel />)));
  await flush();
}

async function openMonitor(list: HttpMonitorState[], id = "mon-1") {
  await render(list);
  await act(async () => useMonitorShowRequest.getState().request(id));
  await flush();
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.clearAllMocks();
  useAppStore.setState({ httpMonitors: [] });
  useMonitorEditRequest.getState().clear();
  useMonitorShowRequest.getState().clear();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("the monitor page's header states (#9093)", () => {
  it("says a stopped monitor is Stopped, the word of its row", async () => {
    await openMonitor([monitor()]);
    const state = q("http-monitor-state");
    expect(state?.getAttribute("data-kind")).toBe("stopped");
    expect(state?.textContent).toBe("Stopped");
  });

  it("says a running one is Up beside the row's green dot", async () => {
    await openMonitor([
      monitor({
        running: true,
        lastResult: { monitorId: "mon-1", timestampMs: Date.now(), ok: true, statusCode: 200 },
      }),
    ]);
    expect(q("http-monitor-state")?.getAttribute("data-kind")).toBe("up");
    expect(q("http-monitor-state-word")?.textContent).toBe("Up");
    expect(q("http-monitor-state-mark")).not.toBeNull();
  });

  it("says a paused one is Paused, once", async () => {
    await openMonitor([monitor({ running: true, paused: true })]);
    expect(q("http-monitor-state")?.textContent).toBe("Paused");
  });

  it("follows the live list the sidebar keeps current", async () => {
    await openMonitor([monitor({ running: true })]);
    expect(q("http-monitor-state")?.getAttribute("data-kind")).toBe("checking");
    await act(async () =>
      useAppStore.setState({
        httpMonitors: [
          monitor({
            running: true,
            lastResult: { monitorId: "mon-1", timestampMs: Date.now(), ok: false, error: "x" },
          }),
        ],
      })
    );
    expect(q("http-monitor-state")?.getAttribute("data-kind")).toBe("down");
    expect(q("http-monitor-state-word")?.textContent).toBe("Down");
  });
});

describe("Start is named for what it shows (#9093, WCAG 2.5.3)", () => {
  it("names a stopped one's Start 'Start monitoring …'", async () => {
    await openMonitor([monitor()]);
    const start = q("http-monitor-resume")!;
    expect(start.textContent).toBe("Start");
    expect(start.getAttribute("aria-label")).toBe("Start monitoring Shop");
  });

  it("names a paused one's Resume 'Resume monitoring …'", async () => {
    await openMonitor([monitor({ running: true, paused: true })]);
    const resume = q("http-monitor-resume")!;
    expect(resume.textContent).toBe("Resume");
    expect(resume.getAttribute("aria-label")).toBe("Resume monitoring Shop");
  });
});

describe("Edit never throws a draft away (#9093)", () => {
  it("leaves out Edit while that monitor is in the form, and keeps the typed change", async () => {
    await openMonitor([monitor()]);
    await click("http-monitor-edit");
    expect(q("http-monitor-page-title")?.textContent).toBe("Shop");
    act(() => setInputValue(input("http-monitor-name"), "Shop front"));
    await flush();
    // The header offers no Edit that would reload the form.
    expect(q("http-monitor-edit")).toBeNull();
    expect(input("http-monitor-name").value).toBe("Shop front");
    // Leaving the form brings Edit back.
    await click("http-monitor-edit-cancel");
    expect(q("http-monitor-edit")).not.toBeNull();
  });
});

describe("the page has one heading per state and no leftovers (#9094)", () => {
  it("heads the repair form 'Set up <name> again', the page 'HTTP monitor'", async () => {
    await render([
      monitor({
        status: "error",
        reason: "Not started: termiHub cannot read where it runs.",
        config: { ...monitor().config, host: { kind: "cloud" } as never },
      } as Partial<HttpMonitorState>),
    ]);
    await act(async () => useMonitorEditRequest.getState().request("mon-1", "repair"));
    await flush();
    expect(q("http-monitor-page-title")?.textContent).toBe("Set up Shop again");
    expect(q("http-monitor-page-subtitle")?.textContent).toBe("HTTP monitor");
  });

  it("shows no empty state of its own with no monitors, the sidebar's being the one", async () => {
    await render([]);
    expect(q("http-monitor-editor")).not.toBeNull();
    expect(q("http-monitor-empty")).toBeNull();
    expect(container.textContent).not.toContain("No monitors yet");
  });

  it("shows no empty state under a failed save either", async () => {
    vi.mocked(networkHttpMonitorStart).mockRejectedValueOnce(new Error("boom"));
    await render([]);
    act(() => setInputValue(input("http-monitor-url"), "https://example.com"));
    await flush();
    await click("http-monitor-start");
    expect(q("http-monitor-error")).not.toBeNull();
    expect(container.textContent).not.toContain("Enter a URL above");
  });

  it("has no Refresh for a list it does not show", async () => {
    await openMonitor([monitor()]);
    expect(container.querySelector('[aria-label="Refresh monitor list"]')).toBeNull();
    expect(container.textContent).not.toContain("Refresh");
  });
});
