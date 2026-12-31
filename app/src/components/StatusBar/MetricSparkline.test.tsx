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
const ctorOpts: {
  series: { stroke?: unknown; points?: { show?: ShowFn; fill?: unknown } }[];
}[] = [];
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
  it("takes the neutral frozen tone instead of the live accent when frozen (#8441)", async () => {
    const tokens: Record<string, string> = {
      "--accent-color": "rgb(0, 0, 255)",
      "--text-secondary": "rgb(128, 128, 128)",
    };
    const styles = vi
      .spyOn(window, "getComputedStyle")
      .mockReturnValue({ getPropertyValue: (name: string) => tokens[name] ?? "" } as never);
    await act(async () => {
      root.render(<MetricSparkline values={[1, 2, 3]} ariaLabel="Net history" />);
    });
    const chart = container.querySelector(".metric-sparkline")!;
    expect(chart.getAttribute("data-frozen")).toBeNull();
    expect(ctorOpts[0].series[1].stroke).toBe("rgb(0, 0, 255)");
    await act(async () => {
      root.render(<MetricSparkline values={[1, 2, 3]} ariaLabel="Net history" frozen />);
    });
    // The tone is structural: the chart is rebuilt with the neutral stroke.
    const frozen = ctorOpts[ctorOpts.length - 1].series[1];
    expect(frozen.stroke).toBe("rgb(128, 128, 128)");
    expect(frozen.points?.fill).toBe("rgb(128, 128, 128)");
    expect(chart.classList.contains("metric-sparkline--frozen")).toBe(true);
    expect(chart.getAttribute("data-frozen")).toBe("true");
    styles.mockRestore();
  });

  it("tones the part of the line over a threshold amber or red (#9937)", async () => {
    const tokens: Record<string, string> = {
      "--accent-color": "rgb(0, 0, 255)",
      "--color-warning": "rgb(200, 150, 0)",
      "--color-error": "rgb(220, 0, 0)",
      "--text-secondary": "rgb(128, 128, 128)",
    };
    const styles = vi
      .spyOn(window, "getComputedStyle")
      .mockReturnValue({ getPropertyValue: (name: string) => tokens[name] ?? "" } as never);
    await act(async () => {
      root.render(
        <MetricSparkline
          values={[50, 97]}
          ariaLabel="Disk history"
          thresholds={{ warning: 90, critical: 95 }}
        />
      );
    });
    const stroke = ctorOpts[0].series[1].stroke;
    expect(typeof stroke).toBe("function");
    const stops: [number, string][] = [];
    const gradient = { addColorStop: (o: number, c: string) => stops.push([o, c]) };
    const createLinearGradient = vi.fn(() => gradient);
    const self = {
      ctx: { createLinearGradient },
      // A 100 px tall plot from y=10: value v sits at 110 - v.
      valToPos: (v: number) => 110 - v,
    };
    expect((stroke as (u: unknown, i: number) => unknown)(self, 1)).toBe(gradient);
    expect(createLinearGradient).toHaveBeenCalledWith(0, 10, 0, 110);
    expect(stops).toEqual([
      [0, "rgb(220, 0, 0)"],
      [0.05, "rgb(220, 0, 0)"],
      [0.05, "rgb(200, 150, 0)"],
      [0.1, "rgb(200, 150, 0)"],
      [0.1, "rgb(0, 0, 255)"],
      [1, "rgb(0, 0, 255)"],
    ]);
    // Frozen numbers keep the one neutral tone, thresholds or not (#8441).
    await act(async () => {
      root.render(
        <MetricSparkline
          values={[50, 97]}
          ariaLabel="Disk history"
          thresholds={{ warning: 90, critical: 95 }}
          frozen
        />
      );
    });
    expect(ctorOpts[ctorOpts.length - 1].series[1].stroke).toBe("rgb(128, 128, 128)");
    styles.mockRestore();
  });
});
