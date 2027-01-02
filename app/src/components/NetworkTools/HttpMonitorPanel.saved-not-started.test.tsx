/**
 * #10199: a new monitor whose agent refuses the start is saved and listed all
 * the same. The page says so and opens the saved monitor with the refusal,
 * like a tunnel that fails to start in Services. "The new monitor could not be
 * saved" and its Retry, which made a copy on every press, are gone from it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import {
  networkHttpMonitorList,
  networkHttpMonitorResume,
  networkHttpMonitorStart,
} from "@/services/networkApi";
import type { HttpMonitorState } from "@/types/network";
import { HttpMonitorPanel } from "./HttpMonitorPanel";
import { useMonitorEditRequest } from "./monitorEditRequest";
import { useMonitorShowRequest } from "./monitorShowRequest";
import { withTooltip } from "@/test/tooltip";

vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorStart: vi.fn(),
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

const REASON = "Not started: its agent is not connected.";

let container: HTMLDivElement;
let root: Root;

async function flush() {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const q = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

async function click(testId: string) {
  await act(async () => {
    (q(testId) as HTMLButtonElement).click();
  });
  await flush();
}

/** The monitor as the backend lists it after the refused start. */
const refused = {
  config: {
    id: "mon-new",
    url: "https://example.com",
    intervalMs: 30_000,
    method: "GET",
    expectedStatus: 200,
    timeoutMs: 10_000,
  },
  running: false,
  paused: false,
  status: "error",
  reason: REASON,
  lastResult: null,
} as unknown as HttpMonitorState;

describe("HttpMonitorPanel — saved, but not started (#10199)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    useMonitorEditRequest.getState().clear();
    useMonitorShowRequest.getState().clear();
    Element.prototype.scrollIntoView = vi.fn();
    vi.mocked(networkHttpMonitorList).mockResolvedValue([]);
    vi.mocked(networkHttpMonitorStart).mockImplementation(async () => {
      // Saved and listed before the agent refused it.
      vi.mocked(networkHttpMonitorList).mockResolvedValue([refused]);
      return { monitorId: "mon-new", started: false, reason: REASON };
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function createRefused() {
    await act(async () => {
      root.render(withTooltip(<HttpMonitorPanel />));
    });
    await flush();
    act(() => setInputValue(q("http-monitor-url") as HTMLInputElement, "https://example.com"));
    await flush();
    await click("http-monitor-start");
  }

  it("opens the saved monitor with the refusal instead of 'could not be saved'", async () => {
    await createRefused();

    expect(networkHttpMonitorStart).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain("could not be saved");
    expect(q("http-monitor-error-retry")).toBeNull();
    // The saved monitor is open, the form folded behind New monitor.
    expect(q("http-monitor-url")).toBeNull();
    expect(q("http-monitor-displayed-title")).not.toBeNull();
    expect(q("http-monitor-reason")?.textContent).toContain(REASON);
    // The line says it was saved, not that it runs, and not as a success.
    const line = q("http-monitor-saved");
    expect(line?.textContent).toContain("Saved “https://example.com”, but not started.");
    expect(line?.getAttribute("data-kind")).toBe("warning");
  });

  it("starts the saved monitor again rather than creating a copy", async () => {
    await createRefused();

    await click("http-monitor-resume");
    expect(networkHttpMonitorResume).toHaveBeenCalledWith("mon-new");
    expect(networkHttpMonitorStart).toHaveBeenCalledTimes(1);
  });

  it("keeps Retry for a create that saved nothing", async () => {
    vi.mocked(networkHttpMonitorStart).mockRejectedValueOnce("disk full");
    await act(async () => {
      root.render(withTooltip(<HttpMonitorPanel />));
    });
    await flush();
    act(() => setInputValue(q("http-monitor-url") as HTMLInputElement, "https://example.com"));
    await flush();
    await click("http-monitor-start");

    expect(q("http-monitor-error")?.textContent).toContain("The new monitor could not be saved");
    expect(q("http-monitor-error-retry")).not.toBeNull();
  });
});
