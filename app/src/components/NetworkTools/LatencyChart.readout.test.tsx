/**
 * The latency chart reads like View history (#10074): a header with the
 * latest, peak and average in the UI font, the span the x axis covers, no
 * uPlot cursor legend, and a point's value only while the pointer is on it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import uPlot from "uplot";
import { LatencyChart } from "./LatencyChart";

vi.mock("uplot/dist/uPlot.min.css", () => ({}));
vi.mock("uplot", () => ({
  default: vi.fn().mockImplementation(function () {
    return {
      setData: vi.fn(),
      destroy: vi.fn(),
      setSize: vi.fn(),
      setScale: vi.fn(),
      ctx: { canvas: document.createElement("canvas") },
    };
  }),
}));

let container: HTMLDivElement;
let root: Root;

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/** The options uPlot was last built with. */
function lastOptions(): uPlot.Options {
  const calls = vi.mocked(uPlot).mock.calls;
  return calls[calls.length - 1][0] as uPlot.Options;
}

/** Drive the chart's cursor hook as uPlot would on hover (idx) or leave (null). */
async function pointAt(idx: number | null) {
  const hooks = lastOptions().hooks?.setCursor ?? [];
  expect(hooks.length).toBeGreaterThan(0);
  await act(async () => {
    for (const hook of hooks) hook?.({ cursor: { idx } } as unknown as uPlot);
  });
}

describe("LatencyChart header and read-out (#10074)", () => {
  beforeEach(() => {
    vi.mocked(uPlot).mockClear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("heads the chart with its title and latest · peak · avg", async () => {
    await act(async () => {
      root.render(
        <LatencyChart title="Latency graph" points={[11.8, 14.6, 12.2]} intervalMs={1000} />
      );
    });
    expect(q("latency-chart-title")?.textContent).toBe("Latency graph");
    expect(q("latency-chart-stats")?.textContent).toBe("12.2ms · peak 14.6ms · avg 12.9ms");
    expect(q("latency-chart-span")?.textContent).toBe("Last 3 s · every 1 s");
  });

  it("turns uPlot's always-on cursor legend off", async () => {
    await act(async () => {
      root.render(<LatencyChart points={[10, 12]} intervalMs={1000} />);
    });
    expect(lastOptions().legend?.show).toBe(false);
  });

  it("draws its axis ticks in the UI font, not the monospace one", async () => {
    await act(async () => {
      root.render(<LatencyChart points={[10, 12]} intervalMs={1000} />);
    });
    for (const axis of lastOptions().axes ?? []) {
      expect(String(axis.font)).not.toMatch(/mono/i);
    }
  });

  it("shows a point's value only while pointing at it", async () => {
    await act(async () => {
      root.render(<LatencyChart points={[10, 12.2, 11]} intervalMs={1000} />);
    });
    expect(q("latency-chart-readout")?.textContent).toBe("");
    await pointAt(1);
    expect(q("latency-chart-readout")?.textContent).toBe("Latency 12.2ms · 1 s");
    await pointAt(null);
    expect(q("latency-chart-readout")?.textContent).toBe("");
  });
});
