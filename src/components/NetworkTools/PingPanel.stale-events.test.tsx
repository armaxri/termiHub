/**
 * Regression tests for #6362: a run must only react to its own task's events.
 *
 * Until `networkPingStart` answers, the new run does not know its task id. A
 * late `network-ping-complete` / `-error` from an earlier ping (e.g. the
 * canceled-complete of the run the user just stopped) can arrive in that
 * window. It must not end the new run, while the new task's own early events
 * (emitted before the id round-trips back) must still be applied.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkPingStart, onPingComplete, onPingError, onPingResult } from "@/services/networkApi";
import type { PingResult, PingStats } from "@/types/network";
import { PingPanel } from "./PingPanel";

vi.mock("@/services/networkApi", () => ({
  networkPingStart: vi.fn(),
  networkPingStop: vi.fn(() => Promise.resolve()),
  onPingResult: vi.fn(() => Promise.resolve(() => {})),
  onPingComplete: vi.fn(() => Promise.resolve(() => {})),
  onPingError: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("./LatencyChart", () => ({ LatencyChart: () => null }));

const STATS: PingStats = {
  sent: 3,
  received: 3,
  lossPercent: 0,
  minMs: 1,
  avgMs: 1,
  maxMs: 1,
  jitterMs: 0,
};

function reply(seq: number): PingResult {
  return { seq, latencyMs: 1, ttl: 64, timedOut: false, tcpFallback: false };
}

let container: HTMLDivElement;
let root: Root;
let resolveStart: (id: string) => void = () => {};

const q = (id: string) => container.querySelector(`[data-testid="${id}"]`);
const lastCb = <T,>(mock: { mock: { calls: T[][] } }): T =>
  mock.mock.calls[mock.mock.calls.length - 1][0];

/** Render the panel and click Start, leaving `networkPingStart` pending. */
async function startPendingRun() {
  await act(async () => {
    root.render(<PingPanel prefillHost="127.0.0.1" />);
  });
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[data-testid="ping-start"]')!.click();
  });
  // Let the three listener attaches settle so networkPingStart is in flight.
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
  expect(networkPingStart).toHaveBeenCalledTimes(1);
}

describe("PingPanel — events from another task while the id is pending (#6362)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.mocked(networkPingStart).mockImplementation(
      () => new Promise<string>((r) => (resolveStart = r))
    );
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("an earlier task's complete event does not end the new run", async () => {
    await startPendingRun();

    await act(async () => {
      lastCb(vi.mocked(onPingComplete))({ taskId: "old-task", stats: STATS, canceled: true });
    });
    await act(async () => {
      resolveStart("new-task");
    });

    // Still running: Stop is shown, Start is not.
    expect(q("ping-stop")).not.toBeNull();
    expect(q("ping-start")).toBeNull();

    // The new task's own events still drive the panel.
    await act(async () => {
      lastCb(vi.mocked(onPingResult))({ taskId: "new-task", result: reply(1) });
    });
    expect(q("ping-chart")).not.toBeNull();
    expect(q("ping-stop")).not.toBeNull();
  });

  it("an earlier task's error event does not end the new run", async () => {
    await startPendingRun();

    await act(async () => {
      lastCb(vi.mocked(onPingError))({ taskId: "old-task", error: "stale failure" });
    });
    await act(async () => {
      resolveStart("new-task");
    });

    expect(q("ping-stop")).not.toBeNull();
    expect(container.textContent).not.toContain("stale failure");
  });

  it("an earlier task's results are not drawn into the new run", async () => {
    await startPendingRun();

    await act(async () => {
      lastCb(vi.mocked(onPingResult))({ taskId: "old-task", result: reply(7) });
    });
    await act(async () => {
      resolveStart("new-task");
    });

    expect(q("ping-chart")).toBeNull();
    expect(q("ping-stop")).not.toBeNull();
  });

  it("applies the new task's own early events once its id is known", async () => {
    await startPendingRun();

    // The backend can emit before the start command's id round-trips back.
    await act(async () => {
      lastCb(vi.mocked(onPingResult))({ taskId: "new-task", result: reply(1) });
      lastCb(vi.mocked(onPingError))({ taskId: "new-task", error: "DNS resolution failed" });
    });
    await act(async () => {
      resolveStart("new-task");
    });

    expect(q("ping-start")).not.toBeNull();
    expect(q("ping-stop")).toBeNull();
    expect(container.textContent).toContain("DNS resolution failed");
  });
});
