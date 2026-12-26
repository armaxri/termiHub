/**
 * The long network runs say how far along they are (#9210): ping sweep, port
 * check and traceroute each show "N of total" and a progress bar while
 * running, and the port check shows the time left once enough is done.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import {
  onScanProgress,
  onScanResult,
  onSweepProgress,
  onSweepResult,
  onTracerouteHop,
} from "@/services/networkApi";
import { PingSweepPanel } from "./PingSweepPanel";
import { PortScannerPanel } from "./PortScannerPanel";
import { TraceroutePanel } from "./TraceroutePanel";

vi.mock("@/services/networkApi", () => {
  const listen = () => vi.fn(() => Promise.resolve(() => {}));
  return {
    networkPingSweep: vi.fn(() => Promise.resolve("task-1")),
    networkPingSweepCancel: vi.fn(() => Promise.resolve()),
    onSweepResult: listen(),
    onSweepProgress: listen(),
    onSweepComplete: listen(),
    onSweepError: listen(),
    networkPortScan: vi.fn(() => Promise.resolve("task-1")),
    networkPortScanCancel: vi.fn(() => Promise.resolve()),
    onScanResult: listen(),
    onScanProgress: listen(),
    onScanComplete: listen(),
    onScanError: listen(),
    networkTraceroute: vi.fn(() => Promise.resolve("task-1")),
    networkTracerouteCancel: vi.fn(() => Promise.resolve()),
    onTracerouteHop: listen(),
    onTracerouteComplete: listen(),
    onTracerouteError: listen(),
  };
});

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

async function renderAndStart(panel: React.ReactElement, runTestId: string) {
  await act(async () => {
    root.render(panel);
  });
  await act(async () => {
    container.querySelector<HTMLButtonElement>(`[data-testid="${runTestId}"]`)!.click();
  });
  await flush();
}

/** Deliver one event through the first listener registered with `listener`. */
async function emit<T>(listener: unknown, payload: T) {
  const cb = (
    vi.mocked(listener as (cb: (p: T) => void) => unknown).mock.calls[0] as [(p: T) => void]
  )[0];
  await act(async () => {
    cb(payload);
  });
  await flush();
}

const text = (testId: string) =>
  container.querySelector(`[data-testid="${testId}"]`)?.textContent ?? "";
const bar = (testId: string) => container.querySelector(`[data-testid="${testId}"]`);

describe("network run progress (#9210)", () => {
  let now = 1_000_000;

  beforeEach(() => {
    now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("ping sweep shows hosts swept of the total and a filling bar", async () => {
    await renderAndStart(<PingSweepPanel prefillHost="192.168.1.0/24" />, "ping-sweep-run");
    await emit(onSweepProgress, { taskId: "task-1", done: 0, total: 254 });
    await emit(onSweepResult, { taskId: "task-1", host: "192.168.1.1", latencyMs: 1 });
    await emit(onSweepProgress, { taskId: "task-1", done: 37, total: 254 });

    expect(text("ping-sweep-footer")).toContain("Swept 37 of 254 · 1 up");
    const progress = bar("ping-sweep-progress");
    expect(progress?.getAttribute("role")).toBe("progressbar");
    expect(progress?.getAttribute("aria-valuenow")).toBe("37");
    expect(progress?.getAttribute("aria-valuemax")).toBe("254");
  });

  it("ping sweep keeps the old wording when an older agent sends no count", async () => {
    await renderAndStart(<PingSweepPanel prefillHost="192.168.1.0/24" />, "ping-sweep-run");
    await emit(onSweepResult, { taskId: "task-1", host: "192.168.1.1", latencyMs: 1 });

    expect(text("ping-sweep-footer")).toContain("Sweeping… 1 up so far");
    expect(bar("ping-sweep-progress")?.getAttribute("aria-valuenow")).toBeNull();
  });

  it("port check shows probes checked of the total, a bar and the time left", async () => {
    await renderAndStart(
      <PortScannerPanel prefillHost="10.0.0.1" prefillPorts="1-100" />,
      "port-scanner-run"
    );
    await emit(onScanProgress, { taskId: "task-1", done: 0, total: 100 });
    for (let port = 1; port <= 10; port++) {
      now += 1000;
      await emit(onScanResult, {
        taskId: "task-1",
        host: "10.0.0.1",
        port,
        state: port === 22 ? "open" : "closed",
      });
    }

    // 10 of 100 in 10 s: 90 left at 1 s each.
    expect(text("port-scanner-footer")).toContain("Checked 10 of 100 · 0 open · ~1m 30s left");
    const progress = bar("port-scanner-progress");
    expect(progress?.getAttribute("aria-valuenow")).toBe("10");
    expect(progress?.getAttribute("aria-valuemax")).toBe("100");
  });

  it("port check shows no time left before 5% is done", async () => {
    await renderAndStart(
      <PortScannerPanel prefillHost="10.0.0.1" prefillPorts="1-100" />,
      "port-scanner-run"
    );
    now += 1000;
    await emit(onScanResult, { taskId: "task-1", host: "10.0.0.1", port: 1, state: "closed" });

    // The estimate (100 probes) stands in until the backend's total arrives.
    expect(text("port-scanner-footer")).toContain("Checked 1 of 100 · 0 open");
    expect(text("port-scanner-footer")).not.toContain("left");
  });

  it("traceroute shows the hop of the limit and a bar", async () => {
    await renderAndStart(<TraceroutePanel prefillHost="example.com" />, "traceroute-run");
    await emit(onTracerouteHop, {
      taskId: "task-1",
      hop: { hop: 1, ip: "10.0.0.1", hostname: null, rttMs: [1, 1, 1] },
    });

    expect(text("traceroute-footer")).toContain("Tracing… hop 1 of up to 30");
    expect(bar("traceroute-progress")?.getAttribute("role")).toBe("progressbar");
  });
});
