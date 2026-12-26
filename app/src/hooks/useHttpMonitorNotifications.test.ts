import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, createElement } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/services/networkApi", () => ({
  onHttpMonitorCheck: vi.fn(),
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
  onHttpMonitorChanged: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("@/components/ui", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

import { networkHttpMonitorList, onHttpMonitorCheck } from "@/services/networkApi";
import { toast } from "@/components/ui";
import type { HttpCheckResult, HttpMonitorState } from "@/types/network";
import { useAppStore } from "@/store/appStore";
import { useMonitorDownAlerts } from "@/components/NetworkTools/monitorDownAlerts";
import { useMonitorShowRequest } from "@/components/NetworkTools/monitorShowRequest";
import { useHttpMonitorNotifications } from "./useHttpMonitorNotifications";

const mockOnCheck = vi.mocked(onHttpMonitorCheck);
const mockToast = vi.mocked(toast);

function HookConsumer() {
  useHttpMonitorNotifications();
  return null;
}

function monitor(id: string, name?: string): HttpMonitorState {
  return {
    config: { id, url: `https://${id}.example/health`, intervalMs: 30_000, name },
    running: true,
    paused: false,
    lastResult: null,
  } as unknown as HttpMonitorState;
}

function makeResult(overrides: Partial<HttpCheckResult> = {}): HttpCheckResult {
  return {
    monitorId: "mon-1",
    statusCode: 200,
    latencyMs: 12,
    ok: true,
    timestampMs: Date.now(),
    ...overrides,
  };
}

describe("useHttpMonitorNotifications", () => {
  let container: HTMLDivElement;
  let root: Root;
  let checkHandler: ((result: HttpCheckResult) => void) | undefined;
  const unlisten = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({
      httpMonitors: [monitor("mon-1", "Shop front page"), monitor("mon-2")],
      openNetworkDiagnosticTab: vi.fn(),
    });
    useMonitorDownAlerts.setState({ downIds: [] });
    useMonitorShowRequest.getState().clear();
    mockOnCheck.mockImplementation((cb) => {
      checkHandler = cb;
      return Promise.resolve(unlisten);
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function mount() {
    await act(async () => {
      root.render(createElement(HookConsumer));
    });
  }

  function emit(result: HttpCheckResult) {
    act(() => {
      checkHandler?.(result);
    });
  }

  /** Let the async naming settle, so the toast has fired. */
  async function settle() {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it("registers the check listener on mount", async () => {
    await mount();
    expect(mockOnCheck).toHaveBeenCalledTimes(1);
  });

  it("does not toast on a passing first result (the baseline)", async () => {
    await mount();
    emit(makeResult({ ok: true }));
    await settle();
    expect(mockToast.error).not.toHaveBeenCalled();
    expect(mockToast.success).not.toHaveBeenCalled();
  });

  it("alerts once on a failing first result, naming the monitor (#6829)", async () => {
    await mount();
    emit(makeResult({ ok: false, statusCode: 503 }));
    emit(makeResult({ ok: false, statusCode: 503 }));
    await settle();
    expect(mockToast.error).toHaveBeenCalledTimes(1);
    expect(mockToast.error.mock.calls[0][0]).toBe("Shop front page is down: HTTP 503");
    expect(useMonitorDownAlerts.getState().downIds).toEqual(["mon-1"]);
  });

  it("names an unnamed monitor by its URL without the scheme", async () => {
    await mount();
    emit(makeResult({ monitorId: "mon-2", ok: false, error: "connection refused" }));
    await settle();
    expect(mockToast.error.mock.calls[0][0]).toBe(
      "mon-2.example/health is down: connection refused"
    );
  });

  it("loads the monitor list to name a monitor it does not know yet", async () => {
    useAppStore.setState({ httpMonitors: [] });
    vi.mocked(networkHttpMonitorList).mockResolvedValue([monitor("mon-1", "Billing")]);
    await mount();
    emit(makeResult({ ok: false, statusCode: 500 }));
    await settle();
    await settle();
    expect(mockToast.error.mock.calls[0][0]).toBe("Billing is down: HTTP 500");
  });

  it("offers the link Show monitor (#9226), which shows that monitor and clears its marker", async () => {
    await mount();
    emit(makeResult({ ok: false, statusCode: 503 }));
    await settle();
    const opts = mockToast.error.mock.calls[0][1];
    expect(opts?.action).toBeUndefined();
    expect(opts?.link?.label).toBe("Show monitor");
    act(() => opts?.link?.onClick());
    expect(useMonitorShowRequest.getState().showId).toBe("mon-1");
    expect(useAppStore.getState().openNetworkDiagnosticTab).toHaveBeenCalledWith("http-monitor");
    expect(useMonitorDownAlerts.getState().downIds).toEqual([]);
  });

  it("clears the marker and replaces the alert when the monitor recovers", async () => {
    await mount();
    emit(makeResult({ ok: false, statusCode: 503 }));
    emit(makeResult({ ok: true, statusCode: 200 }));
    await settle();
    expect(useMonitorDownAlerts.getState().downIds).toEqual([]);
    expect(mockToast.success.mock.calls[0][0]).toBe("Shop front page is up again: HTTP 200");
    expect(mockToast.success.mock.calls[0][1]?.id).toBe(mockToast.error.mock.calls[0][1]?.id);
  });

  it("fires a down toast exactly once on an ok -> !ok edge", async () => {
    await mount();
    emit(makeResult({ ok: true }));
    emit(makeResult({ ok: false, error: "500 Internal Server Error" }));
    await settle();

    expect(mockToast.error).toHaveBeenCalledTimes(1);
    expect(mockToast.success).not.toHaveBeenCalled();
  });

  it("does not re-fire the down toast while steady-state down", async () => {
    await mount();
    emit(makeResult({ ok: true }));
    emit(makeResult({ ok: false, error: "down" }));
    emit(makeResult({ ok: false, error: "down" }));
    emit(makeResult({ ok: false, error: "down" }));
    await settle();

    expect(mockToast.error).toHaveBeenCalledTimes(1);
  });

  it("fires a recovery toast exactly once on a !ok -> ok edge", async () => {
    await mount();
    emit(makeResult({ ok: true }));
    emit(makeResult({ ok: false, error: "down" }));
    mockToast.success.mockClear();
    emit(makeResult({ ok: true, statusCode: 200 }));
    await settle();

    expect(mockToast.success).toHaveBeenCalledTimes(1);
  });

  it("does not re-fire on steady-state up", async () => {
    await mount();
    emit(makeResult({ ok: true }));
    emit(makeResult({ ok: true }));
    emit(makeResult({ ok: true }));

    expect(mockToast.success).not.toHaveBeenCalled();
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  it("tracks previous ok independently per monitor id", async () => {
    await mount();
    // mon-1 establishes up, then goes down.
    emit(makeResult({ monitorId: "mon-1", ok: true }));
    // mon-2 is down from its first result (one alert), then recovers.
    emit(makeResult({ monitorId: "mon-2", ok: false, error: "down" }));
    await settle();
    expect(mockToast.error).toHaveBeenCalledTimes(1);

    emit(makeResult({ monitorId: "mon-1", ok: false, error: "down" }));
    await settle();
    expect(mockToast.error).toHaveBeenCalledTimes(2);

    emit(makeResult({ monitorId: "mon-2", ok: true }));
    await settle();
    expect(mockToast.success).toHaveBeenCalledTimes(1);
  });

  it("unsubscribes the listener on unmount", async () => {
    await mount();
    act(() => root.unmount());
    root = createRoot(container);
    expect(unlisten).toHaveBeenCalledTimes(1);
  });
});
