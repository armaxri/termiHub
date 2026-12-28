/**
 * One stopped outcome for every network tool (#9810).
 *
 * Pressing Stop ends every tool the same way: a neutral "<What> stopped after
 * N <things>" line where the results summary goes, never a red failure. A Stop
 * that fails says so and leaves the run marked running, since on an agent the
 * run may still be going.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, Root } from "react-dom/client";
import {
  networkDnsLookup,
  networkPingStop,
  networkPortScanCancel,
  networkTracerouteCancel,
  onPingComplete,
  onPingResult,
  onScanProgress,
  onScanResult,
  onSweepProgress,
  onTracerouteHop,
} from "@/services/networkApi";
import { withTooltip } from "@/test/tooltip";
import { DnsLookupPanel } from "./DnsLookupPanel";
import { PingPanel } from "./PingPanel";
import { PingSweepPanel } from "./PingSweepPanel";
import { PortScannerPanel } from "./PortScannerPanel";
import { TraceroutePanel } from "./TraceroutePanel";

const noListener = () => Promise.resolve(() => {});

vi.mock("@/services/networkApi", () => ({
  networkDnsLookup: vi.fn(),
  networkPingStart: vi.fn(() => Promise.resolve("task-1")),
  networkPingStop: vi.fn(() => Promise.resolve()),
  onPingResult: vi.fn(() => Promise.resolve(() => {})),
  onPingComplete: vi.fn(() => Promise.resolve(() => {})),
  onPingError: vi.fn(() => Promise.resolve(() => {})),
  networkTraceroute: vi.fn(() => Promise.resolve("task-1")),
  networkTracerouteCancel: vi.fn(() => Promise.resolve()),
  onTracerouteHop: vi.fn(() => Promise.resolve(() => {})),
  onTracerouteComplete: vi.fn(() => Promise.resolve(() => {})),
  onTracerouteError: vi.fn(() => Promise.resolve(() => {})),
  networkPortScan: vi.fn(() => Promise.resolve("task-1")),
  networkPortScanCancel: vi.fn(() => Promise.resolve()),
  onScanResult: vi.fn(() => Promise.resolve(() => {})),
  onScanProgress: vi.fn(() => Promise.resolve(() => {})),
  onScanComplete: vi.fn(() => Promise.resolve(() => {})),
  onScanError: vi.fn(() => Promise.resolve(() => {})),
  networkPingSweep: vi.fn(() => Promise.resolve("task-1")),
  networkPingSweepCancel: vi.fn(() => Promise.resolve()),
  onSweepResult: vi.fn(() => Promise.resolve(() => {})),
  onSweepProgress: vi.fn(() => Promise.resolve(() => {})),
  onSweepComplete: vi.fn(() => Promise.resolve(() => {})),
  onSweepError: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("./LatencyChart", () => ({ LatencyChart: () => null }));

const toastFailure = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/Toast/toast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/Toast/toast")>();
  return { ...actual, toast: { ...actual.toast, failure: toastFailure } };
});

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function render(ui: ReactElement) {
  await act(async () => {
    root.render(withTooltip(ui));
  });
  await flush();
}

async function click(testId: string) {
  const el = container.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
  expect(el, testId).not.toBeNull();
  await act(async () => {
    el!.click();
  });
  await flush();
}

function text(testId: string): string {
  return container.querySelector(`[data-testid="${testId}"]`)?.textContent ?? "";
}

/** No red failure notice anywhere in the panel. */
function expectNoFailure() {
  expect(container.textContent).not.toContain("The tool failed");
  expect(container.querySelector(".network-error__text")).toBeNull();
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.mocked(onScanProgress).mockImplementation(noListener);
  vi.mocked(onSweepProgress).mockImplementation(noListener);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("DNS lookup — Stop (#9810)", () => {
  it("swaps Start for Stop while the lookup runs", async () => {
    vi.mocked(networkDnsLookup).mockReturnValue(new Promise(() => {}));
    await render(<DnsLookupPanel prefillHost="example.com" />);
    await click("dns-run");

    expect(container.querySelector('[data-testid="dns-cancel"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="dns-run"]')).toBeNull();
  });

  it("ends a stopped lookup with a neutral 'Lookup stopped', not a failure", async () => {
    vi.mocked(networkDnsLookup).mockReturnValue(new Promise(() => {}));
    await render(<DnsLookupPanel prefillHost="example.com" />);
    await click("dns-run");
    await click("dns-cancel");

    expect(text("dns-footer")).toBe("Lookup stopped");
    expectNoFailure();
    expect(container.querySelector('[data-testid="dns-run"]')).not.toBeNull();
  });
});

describe("Ping — Stop (#9810)", () => {
  async function startPing() {
    await render(<PingPanel prefillHost="example.com" />);
    await click("ping-start");
    const onResult = vi.mocked(onPingResult).mock.calls[0][0];
    for (const seq of [1, 2, 3]) {
      await act(async () => {
        onResult({
          taskId: "task-1",
          result: { seq, latencyMs: 10, timedOut: false, tcpFallback: false },
        });
      });
    }
    await flush();
  }

  it("says the ping stopped and after how many replies", async () => {
    await startPing();
    await click("ping-stop");
    const onComplete = vi.mocked(onPingComplete).mock.calls[0][0];
    await act(async () => {
      onComplete({
        taskId: "task-1",
        canceled: true,
        stats: {
          sent: 3,
          received: 3,
          lossPercent: 0,
          minMs: 10,
          avgMs: 10,
          maxMs: 10,
          jitterMs: 0,
        },
      });
    });
    await flush();

    expect(text("ping-stopped")).toBe("Ping stopped after 3 replies");
    // A plain line, like the other tools' stopped footer, not an info box (#9813).
    expect(container.querySelector('[data-testid="ping-stopped"]')!.className).not.toContain(
      "network-panel__info"
    );
    expect(container.querySelector('[data-testid="ping-running"]')).toBeNull();
    expectNoFailure();
  });

  it("a failed Stop says so and keeps the ping running", async () => {
    vi.mocked(networkPingStop).mockRejectedValueOnce(new Error("agent unreachable"));
    await startPing();
    await click("ping-stop");

    expect(toastFailure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't stop the ping" })
    );
    expect(container.querySelector('[data-testid="ping-running"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="ping-stopped"]')).toBeNull();

    // Stop again reaches the same task.
    await click("ping-stop");
    expect(networkPingStop).toHaveBeenLastCalledWith("task-1");
    expect(networkPingStop).toHaveBeenCalledTimes(2);
  });
});

describe("Traceroute — Stop (#9810)", () => {
  async function startTrace() {
    await render(<TraceroutePanel prefillHost="example.com" />);
    await click("traceroute-run");
    const onHop = vi.mocked(onTracerouteHop).mock.calls[0][0];
    await act(async () => {
      onHop({ taskId: "task-1", hop: { hop: 1, ip: "1.1.1.1", rttMs: [1, 1, 1] } });
      onHop({ taskId: "task-1", hop: { hop: 2, ip: "1.1.1.2", rttMs: [2, 2, 2] } });
    });
    await flush();
  }

  it("says the trace stopped and after how many hops", async () => {
    await startTrace();
    await click("traceroute-stop");

    expect(text("traceroute-footer")).toBe("Trace stopped after 2 hops");
    expectNoFailure();
  });

  it("a failed Stop says so and keeps the trace running", async () => {
    vi.mocked(networkTracerouteCancel).mockRejectedValueOnce(new Error("agent unreachable"));
    await startTrace();
    await click("traceroute-stop");

    expect(toastFailure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't stop the trace" })
    );
    expect(container.querySelector('[data-testid="traceroute-stop"]')).not.toBeNull();
    expect(text("traceroute-footer")).not.toContain("stopped");
  });
});

describe("Port check — Stop (#9810)", () => {
  it("says the check stopped and after how many ports", async () => {
    await render(<PortScannerPanel prefillHost="example.com" />);
    await click("port-scanner-run");
    const onResult = vi.mocked(onScanResult).mock.calls[0][0];
    await act(async () => {
      onResult({ taskId: "task-1", host: "example.com", port: 22, state: "open" });
      onResult({ taskId: "task-1", host: "example.com", port: 80, state: "closed" });
    });
    await flush();
    await click("port-scanner-stop");

    expect(text("port-scanner-footer")).toBe("Port check stopped after 2 ports");
    expectNoFailure();
  });

  it("a failed Stop says so and keeps the check running", async () => {
    vi.mocked(networkPortScanCancel).mockRejectedValueOnce(new Error("agent unreachable"));
    await render(<PortScannerPanel prefillHost="example.com" />);
    await click("port-scanner-run");
    await click("port-scanner-stop");

    expect(toastFailure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't stop the port check" })
    );
    expect(container.querySelector('[data-testid="port-scanner-stop"]')).not.toBeNull();
  });
});

describe("Ping sweep — Stop (#9810)", () => {
  it("says the sweep stopped and after how many hosts", async () => {
    await render(<PingSweepPanel prefillHost="192.168.1.0/30" />);
    await click("ping-sweep-run");
    const onProgress = vi.mocked(onSweepProgress).mock.calls[0][0];
    await act(async () => {
      onProgress({ taskId: "task-1", done: 1, total: 2 });
    });
    await flush();
    await click("ping-sweep-stop");

    expect(text("ping-sweep-footer")).toBe("Sweep stopped after 1 host");
    expectNoFailure();
  });
});
