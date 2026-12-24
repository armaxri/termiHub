/**
 * The HTTP monitor speaks of failed checks, not ping's "Loss" (#8340), and its
 * chart names a check without a response in its legend.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { HttpCheckResult } from "@/types/network";
import { HttpMonitorChecks } from "./HttpMonitorChecks";

vi.mock("./LatencyChart", () => ({
  LatencyChart: ({ dropLabel }: { dropLabel?: string }) => (
    <span data-testid="chart-drop-label">{dropLabel}</span>
  ),
}));

let container: HTMLDivElement;
let root: Root;

const check = (i: number, ok: boolean): HttpCheckResult => ({
  monitorId: "m",
  statusCode: ok ? 200 : 503,
  latencyMs: 40 + i,
  ok,
  timestampMs: 1_700_000_000_000 + i * 30_000,
});

async function render(history: HttpCheckResult[]) {
  await act(async () => {
    root.render(
      <HttpMonitorChecks history={history} intervalMs={30000} onExport={vi.fn()} title="Shop" />
    );
  });
}

describe("HttpMonitorChecks wording", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("counts failed checks with their share, not a loss", async () => {
    await render([0, 1, 2, 3, 4, 5].map((i) => check(i, i < 3)));
    const stats = container.querySelector('[data-testid="http-monitor-stats"]')!.textContent;
    expect(stats).toContain("Checks: 6 · Success: 3 · Failed: 3 (50%)");
    expect(stats).not.toContain("Loss");
  });

  it("keeps one decimal for a share that is not whole", async () => {
    await render([0, 1, 2].map((i) => check(i, i > 0)));
    const stats = container.querySelector('[data-testid="http-monitor-stats"]')!.textContent;
    expect(stats).toContain("Failed: 1 (33.3%)");
  });

  it("names a check without a response in the chart's legend", async () => {
    await render([check(0, true)]);
    expect(container.querySelector('[data-testid="chart-drop-label"]')?.textContent).toBe(
      "No response"
    );
  });
});
