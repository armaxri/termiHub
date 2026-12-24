/**
 * Component test for the CPU sparkline: mounting with N samples must
 * hand uPlot a series of N points, and a data update must push the new series.
 * uPlot is mocked so the test asserts the data contract without a real canvas.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { MetricSparkline } from "./MetricSparkline";

const ctorData: unknown[] = [];
type ShowFn = (self: { data: unknown[] }, seriesIdx: number) => boolean;
const ctorOpts: { series: { points?: { show?: ShowFn } }[] }[] = [];
const setDataCalls: unknown[] = [];
const setData = vi.fn((d: unknown) => setDataCalls.push(d));
const destroy = vi.fn();
const setSize = vi.fn();

vi.mock("uplot/dist/uPlot.min.css", () => ({}));
vi.mock("uplot", () => ({
  default: vi.fn().mockImplementation(function (this: unknown, opts: unknown, data: unknown) {
    ctorOpts.push(opts as (typeof ctorOpts)[number]);
    ctorData.push(data);
    return { setData, destroy, setSize };
  }),
}));

let container: HTMLDivElement;
let root: Root;

describe("MetricSparkline", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    ctorData.length = 0;
    ctorOpts.length = 0;
    setDataCalls.length = 0;
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("hands uPlot N points for N samples", async () => {
    await act(async () => {
      root.render(<MetricSparkline values={[10, 20, 30, 40, 50]} ariaLabel="CPU history" />);
    });
    const data = ctorData[0] as [number[], (number | null)[]];
    expect(data[0]).toHaveLength(5);
    expect(data[1]).toEqual([10, 20, 30, 40, 50]);
  });

  it("pushes the updated series when values change", async () => {
    await act(async () => {
      root.render(<MetricSparkline values={[1, 2]} ariaLabel="CPU history" />);
    });
    await act(async () => {
      root.render(<MetricSparkline values={[1, 2, 3]} ariaLabel="CPU history" />);
    });
    const latest = setDataCalls[setDataCalls.length - 1] as [number[], (number | null)[]];
    expect(latest[1]).toEqual([1, 2, 3]);
  });

  it("marks a lone sample as a dot, since one point draws no line (#8343)", async () => {
    await act(async () => {
      root.render(<MetricSparkline values={[null, 42]} ariaLabel="Net history" />);
    });
    const show = ctorOpts[0].series[1].points?.show;
    expect(show?.({ data: ctorData[0] as unknown[] }, 1)).toBe(true);
    await act(async () => {
      root.render(<MetricSparkline values={[null, 42, 43]} ariaLabel="Net history" />);
    });
    // The second sample draws the line: the dot goes away on the same chart,
    // decided per draw from the data, without rebuilding it.
    expect(ctorOpts).toHaveLength(1);
    const latest = setDataCalls[setDataCalls.length - 1] as unknown[];
    expect(show?.({ data: latest }, 1)).toBe(false);
  });

  it("exposes an accessible label", async () => {
    await act(async () => {
      root.render(<MetricSparkline values={[1]} ariaLabel="CPU usage history" />);
    });
    const el = container.querySelector(".metric-sparkline");
    expect(el?.getAttribute("aria-label")).toBe("CPU usage history");
    expect(el?.getAttribute("role")).toBe("img");
  });
});
