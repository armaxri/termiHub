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
  LatencyChart: ({ dropLabel, failed }: { dropLabel?: string; failed?: boolean[] }) => (
    <>
      <span data-testid="chart-drop-label">{dropLabel}</span>
      <span data-testid="chart-failed">{failed?.join(",")}</span>
    </>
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

  it("draws each check's Result with the shared state cell (#8437)", async () => {
    await render([
      check(0, true),
      check(1, false),
      { ...check(2, false), statusCode: null, latencyMs: null, error: "Timed out" },
    ]);
    // Newest first: the timeout, the 503, then the OK.
    const result = (i: number) =>
      container.querySelector(`[data-testid="http-monitor-entry-${i}"] .network-result-state`);
    expect(result(0)?.textContent).toBe("Timed out");
    expect(result(1)?.textContent).toBe("Failed: 503");
    expect(result(1)?.getAttribute("data-state")).toBe("failed");
    expect(result(1)?.querySelector("svg")?.classList.contains("lucide-octagon-x")).toBe(true);
    expect(result(2)?.textContent).toBe("OK");
    expect(result(2)?.getAttribute("data-state")).toBe("ok");
    expect(result(2)?.querySelector("svg")?.classList.contains("lucide-circle-check")).toBe(true);
    // The row is not painted red as a whole any more; the cell carries the tone.
    expect(
      container.querySelector('[data-testid="http-monitor-entry-1"]')?.className ?? ""
    ).not.toContain("row--error");
  });

  it("passes each check's failure to the chart", async () => {
    await render([check(0, true), check(1, false)]);
    expect(container.querySelector('[data-testid="chart-failed"]')?.textContent).toBe("false,true");
  });

  it("heads its checks with the monitor's name when the page does not (#9971)", async () => {
    await render([check(0, true)]);
    expect(
      container.querySelector('[data-testid="http-monitor-checks-heading"]')?.textContent
    ).toBe("Checks of Shop");
  });

  it("says only “Checks” when the page title names the monitor (#9971)", async () => {
    await act(async () => {
      root.render(
        <HttpMonitorChecks history={[check(0, true)]} onExport={vi.fn()} title="Shop" pageNamesIt />
      );
    });
    const heading = container.querySelector('[data-testid="http-monitor-checks-heading"]');
    expect(heading?.textContent).toBe("Checks");
    // Screen readers still hear whose checks they are; the eye sees the name once.
    const displayed = container.querySelector('[data-testid="http-monitor-displayed-title"]');
    expect(displayed?.textContent).toBe("Checks of Shop");
    expect(displayed?.querySelector(".ui-visually-hidden")?.textContent).toBe(" of Shop");
  });

  it("names a check without a response in the chart's legend", async () => {
    await render([check(0, true)]);
    expect(container.querySelector('[data-testid="chart-drop-label"]')?.textContent).toBe(
      "No response"
    );
  });
});
