/**
 * Regression test from the HTTP monitor audit (#1147).
 *
 * Stopping a monitor previously updated component state but surfaced no
 * feedback — a successful stop was silent and a failed stop only set an inline
 * error string (violating design-system rule 4: every action gives feedback).
 * These tests pin that a stop raises no toast on success, and that a failed
 * stop says so under the monitor's header with its own heading and a Retry
 * (#8434), not with a toast on top.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ToastFailure } from "@/components/ui";
import { failureTo } from "@/test/toastFailure";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkHttpMonitorStop, networkHttpMonitorList } from "@/services/networkApi";
import type { HttpMonitorState } from "@/types/network";
import { toast } from "@/components/ui";
import { HttpMonitorPanel } from "./HttpMonitorPanel";
import { useMonitorShowRequest } from "./monitorShowRequest";
import { withTooltip } from "@/test/tooltip";

vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorStart: vi.fn(() =>
    Promise.resolve({ monitorId: "mon-1", started: true, reason: null })
  ),
  networkHttpMonitorStop: vi.fn(() => Promise.resolve()),
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
  onHttpMonitorCheck: vi.fn(() => Promise.resolve(() => {})),
  onHttpMonitorChanged: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: {
      success: vi.fn(),
      error: vi.fn(),
      failure: (f: ToastFailure) => failureTo(toast.error, f),
    },
  };
});

/** The stop failure notice: its own heading, the raw text, a Retry, no toast. */
function expectStopFailure() {
  const notice = container.querySelector('[data-testid="http-monitor-error"]');
  expect(notice?.getAttribute("data-action")).toBe("stop");
  expect(notice?.querySelector(".network-error__heading")?.textContent).toBe(
    "The monitor could not be stopped"
  );
  expect(notice?.querySelector(".network-error__text")?.textContent).toBe("boom");
  expect(notice?.querySelector('[data-testid="http-monitor-error-retry"]')).not.toBeNull();
  // It sits under the open monitor's header, where Stop was pressed.
  expect(notice?.closest('[data-testid="http-monitor-editor"]')).toBeNull();
  expect(toast.error).not.toHaveBeenCalled();
  expect(toast.success).not.toHaveBeenCalled();
}

// LatencyChart draws to a canvas jsdom can't back; stub it out.
vi.mock("./LatencyChart", () => ({ LatencyChart: () => null }));

function makeMonitor(id: string): HttpMonitorState {
  return {
    config: {
      id,
      url: "https://example.com",
      intervalMs: 30_000,
      method: "GET",
      expectedStatus: 200,
      timeoutMs: 10_000,
    },
    running: true,
    paused: false,
  };
}

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

/** Set a React-controlled input's value via the native setter so onChange fires. */
function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function startActiveMonitor() {
  await act(async () => {
    setInputValue(
      container.querySelector<HTMLInputElement>('[data-testid="http-monitor-url"]')!,
      "https://example.com"
    );
  });
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[data-testid="http-monitor-start"]')!.click();
  });
  await flush();
}

describe("HttpMonitorPanel — stop feedback (#1147 gap #10)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("raises no toast when the active monitor stops (#5859)", async () => {
    await act(async () => {
      root.render(withTooltip(<HttpMonitorPanel />));
    });
    await flush();
    await startActiveMonitor();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="http-monitor-stop"]')!.click();
    });
    await flush();

    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("says the active monitor could not be stopped, with Retry (#8434)", async () => {
    vi.mocked(networkHttpMonitorStop).mockRejectedValueOnce(new Error("boom"));
    await act(async () => {
      root.render(withTooltip(<HttpMonitorPanel />));
    });
    await flush();
    await startActiveMonitor();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="http-monitor-stop"]')!.click();
    });
    await flush();

    expectStopFailure();
  });

  it("no longer says 'started' once the saved monitor is stopped (#6696)", async () => {
    vi.mocked(networkHttpMonitorList).mockResolvedValue([makeMonitor("mon-1")]);
    await act(async () => {
      root.render(withTooltip(<HttpMonitorPanel />));
    });
    await flush();
    await startActiveMonitor();
    const saved = () => container.querySelector('[data-testid="http-monitor-saved"]')?.textContent;
    expect(saved()).toContain("Saved and started");

    vi.mocked(networkHttpMonitorList).mockResolvedValue([
      { ...makeMonitor("mon-1"), running: false },
    ]);
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="http-monitor-stop"]')!.click();
    });
    await flush();

    expect(saved()).toContain("It has stopped since.");
    expect(saved()).not.toContain("started “");
  });

  it("raises no toast when stopping a listed running monitor (#5859)", async () => {
    vi.mocked(networkHttpMonitorList).mockResolvedValue([makeMonitor("mon-2")]);
    // Opened from its sidebar row: its header holds Stop (#7955).
    useMonitorShowRequest.getState().request("mon-2");
    await act(async () => {
      root.render(withTooltip(<HttpMonitorPanel />));
    });
    await flush();

    const stopBtn = container.querySelector<HTMLButtonElement>(
      '[aria-label="Stop monitoring https://example.com"]'
    );
    expect(stopBtn).not.toBeNull();
    await act(async () => {
      stopBtn!.click();
    });
    await flush();

    expect(toast.success).not.toHaveBeenCalled();
  });

  it("says a listed running monitor could not be stopped, with Retry (#8434)", async () => {
    vi.mocked(networkHttpMonitorList).mockResolvedValue([makeMonitor("mon-2")]);
    // Opened from its sidebar row: its header holds Stop (#7955).
    useMonitorShowRequest.getState().request("mon-2");
    vi.mocked(networkHttpMonitorStop).mockRejectedValueOnce(new Error("boom"));
    await act(async () => {
      root.render(withTooltip(<HttpMonitorPanel />));
    });
    await flush();

    const stopBtn = container.querySelector<HTMLButtonElement>(
      '[aria-label="Stop monitoring https://example.com"]'
    );
    await act(async () => {
      stopBtn!.click();
    });
    await flush();

    expectStopFailure();
  });
});
