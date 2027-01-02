/**
 * A long ping keeps every reply (#9809).
 *
 * The latency chart draws only the last {@link PING_CHART_WINDOW} replies, but
 * Export, Copy and the run history get the whole run. When the high memory cap
 * is reached, the footer, the export and the copy say how many replies they
 * hold out of how many were sent.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { save } from "@tauri-apps/plugin-dialog";
import { saveExportFile } from "@/services/api";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { toast } from "@/components/ui";
import { onPingComplete, onPingResult } from "@/services/networkApi";
import { recordNetworkToolRun } from "@/services/networkHistoryApi";
import type { PingResult, NetworkToolRun } from "@/types/network";
import { PingPanel } from "./PingPanel";
import { PING_CHART_WINDOW } from "./pingReplies";

const chartPoints = vi.hoisted(() => ({ last: [] as (number | null)[] }));

vi.mock("@/services/networkApi", () => ({
  networkPingStart: vi.fn(() => Promise.resolve("task-1")),
  networkPingStop: vi.fn(() => Promise.resolve()),
  onPingResult: vi.fn(() => Promise.resolve(() => {})),
  onPingComplete: vi.fn(() => Promise.resolve(() => {})),
  onPingError: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("@/services/networkHistoryApi", () => ({
  recordNetworkToolRun: vi.fn((run: NetworkToolRun) => Promise.resolve(run)),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("./LatencyChart", () => ({
  // The caption is the chart's header title since #10074.
  LatencyChart: ({ points, title }: { points: (number | null)[]; title?: string }) => {
    chartPoints.last = points;
    return <span>{title}</span>;
  },
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }));
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  saveExportFile: vi.fn(),
}));
// A small memory cap so the cap path can be reached in a unit test.
vi.mock("./pingReplies", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./pingReplies")>()),
  MAX_KEPT_PING_REPLIES: 150,
}));

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function reply(seq: number): PingResult {
  return { seq, latencyMs: seq, ttl: 64, timedOut: false, tcpFallback: false };
}

async function start() {
  await act(async () => {
    root.render(<PingPanel prefillHost="example.com" />);
  });
  await act(async () => {
    q("ping-start")!.click();
  });
  await flush();
}

async function emitReplies(n: number) {
  const cb = vi.mocked(onPingResult).mock.calls[0][0];
  await act(async () => {
    for (let seq = 1; seq <= n; seq++) cb({ taskId: "task-1", result: reply(seq) });
  });
  await flush();
}

async function complete(sent: number) {
  const cb = vi.mocked(onPingComplete).mock.calls[0][0];
  await act(async () => {
    cb({
      taskId: "task-1",
      canceled: true,
      stats: {
        sent,
        received: sent,
        lossPercent: 0,
        minMs: 1,
        avgMs: 2,
        maxMs: 3,
        jitterMs: 0,
      },
    });
  });
  await flush();
}

async function exportCsv(): Promise<string> {
  vi.mocked(save).mockResolvedValue("/tmp/ping.csv");
  await act(async () => {
    q("ping-export")!.click();
  });
  await flush();
  return vi.mocked(saveExportFile).mock.calls[0][1] as string;
}

async function copyText(): Promise<string> {
  vi.mocked(writeText).mockResolvedValue(undefined);
  await act(async () => {
    q("ping-copy")!.click();
  });
  await flush();
  return vi.mocked(writeText).mock.calls[0][0];
}

describe("PingPanel — keeps every reply (#9809)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    vi.spyOn(toast, "success").mockImplementation(() => "id");
    chartPoints.last = [];
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it("exports every reply, not only the chart's window", async () => {
    await start();
    await emitReplies(130);

    const lines = (await exportCsv()).trimEnd().split("\n");
    expect(lines[0]).toBe("seq,latency_ms,ttl,timed_out,tcp_fallback");
    expect(lines).toHaveLength(131);
    expect(lines[1]).toBe("1,1,64,false,false");
    expect(lines[130]).toBe("130,130,64,false,false");
  });

  it("copies every reply under the stats", async () => {
    await start();
    await emitReplies(130);

    const lines = (await copyText()).split("\n");
    expect(lines[1]).toBe("Sent: 130 · Received: 130 · Loss: 0.0%");
    const rows = lines.filter((l) => /^\d+\t/.test(l));
    expect(rows).toHaveLength(130);
    expect(rows[0]).toMatch(/^1\t/);
  });

  it("records every reply in the run history", async () => {
    await start();
    await emitReplies(130);
    await complete(130);

    expect(recordNetworkToolRun).toHaveBeenCalledTimes(1);
    const run = vi.mocked(recordNetworkToolRun).mock.calls[0][0];
    expect(run.result?.rows).toHaveLength(130);
    expect(run.result?.totalRows).toBe(130);
  });

  it("draws only the last chart window and says so in the caption", async () => {
    await start();
    await emitReplies(PING_CHART_WINDOW);
    expect(chartPoints.last).toHaveLength(PING_CHART_WINDOW);
    expect(q("ping-chart")!.textContent).not.toMatch(/last/i);

    await emitReplies(10);
    expect(chartPoints.last).toHaveLength(PING_CHART_WINDOW);
    expect(chartPoints.last[PING_CHART_WINDOW - 1]).toBe(10);
    expect(q("ping-chart")!.textContent).toContain(`last ${PING_CHART_WINDOW} replies`);
  });

  it("shows no cap note below the memory cap", async () => {
    await start();
    await emitReplies(150);
    expect(q("ping-truncated")).toBeNull();
    expect((await exportCsv()).startsWith("seq,")).toBe(true);
  });

  it("names the cap in the footer, the export and the copy once it is reached", async () => {
    await start();
    await emitReplies(200);

    expect(q("ping-truncated")!.textContent).toBe("Showing the last 150 of 200 replies");
    const csv = await exportCsv();
    const lines = csv.trimEnd().split("\n");
    expect(lines[0]).toBe("# Showing the last 150 of 200 replies");
    expect(lines[1]).toBe("seq,latency_ms,ttl,timed_out,tcp_fallback");
    expect(lines).toHaveLength(152);
    expect(lines[2]).toBe("51,51,64,false,false");

    const copied = await copyText();
    expect(copied).toContain("Showing the last 150 of 200 replies");
    expect(copied.split("\n").filter((l) => /^\d+\t/.test(l))).toHaveLength(150);
  });

  it("starts a new run with an empty reply list", async () => {
    await start();
    await emitReplies(200);
    await complete(200);
    await act(async () => {
      q("ping-start")!.click();
    });
    await flush();
    expect(q("ping-truncated")).toBeNull();
    expect(q("ping-chart")).toBeNull();
  });
});
