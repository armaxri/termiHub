import { useMemo, useRef } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { cssVar, useUplot } from "@/components/charts/uplot";
import { formatLatencyMs } from "@/utils/formatters";
import {
  buildLatencyChartData,
  computeLatencyTicks,
  computeYMax,
  formatLatencyTicks,
  latencyLegend,
} from "./latencyChartData";

interface LatencyChartProps {
  /** Array of latency values (ms). Null entries represent timeouts/drops. */
  points: (number | null)[];
  /** Sampling interval (ms). When set, the x axis is labelled in elapsed seconds. */
  intervalMs?: number;
  /** Chart height in pixels. */
  height?: number;
  /** What the line measures, named in the legend (default `Latency`, #6895). */
  valueLabel?: string;
  /**
   * What a dashed drop marker means, named in the legend once the chart has a
   * drop (default `Lost reply`; the HTTP monitor says `Failed check`, #8340).
   */
  dropLabel?: string;
}

const CHART_HEIGHT = 120;
/** Axis tick-label font size (px). */
const AXIS_FONT_PX = 13;

/**
 * uPlot plugin that draws a dashed vertical marker at every dropped/timed-out
 * sample so packet loss is visible even where the latency line has a gap.
 */
function dropMarkersPlugin(getDrops: () => number[], color: string): uPlot.Plugin {
  return {
    hooks: {
      draw: (u) => {
        const drops = getDrops();
        if (drops.length === 0) return;
        const { ctx } = u;
        const top = u.bbox.top;
        const bottom = u.bbox.top + u.bbox.height;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.5;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        for (const xVal of drops) {
          const cx = Math.round(u.valToPos(xVal, "x", true));
          ctx.beginPath();
          ctx.moveTo(cx, top);
          ctx.lineTo(cx, bottom);
          ctx.stroke();
        }
        ctx.restore();
      },
    },
  };
}

/**
 * uPlot plugin that keeps the legend read-out populated with the most recent
 * sample whenever the cursor isn't hovering the chart, so both series always
 * show a value instead of going blank.
 */
function latestValuePlugin(): uPlot.Plugin {
  const showLatest = (u: uPlot) => {
    const n = u.data[0]?.length ?? 0;
    if (n > 0) u.setLegend({ idx: n - 1 }, false);
  };
  return {
    hooks: {
      setData: showLatest,
      setCursor: (u) => {
        if (u.cursor.idx == null) showLatest(u);
      },
    },
  };
}

/**
 * Real-time latency line chart backed by uPlot, with a zero-baselined ms y axis,
 * an elapsed-time x axis, hover read-out, and drop markers for timeouts.
 */
export function LatencyChart({
  points,
  intervalMs,
  height = CHART_HEIGHT,
  valueLabel = "Latency",
  dropLabel = "Lost reply",
}: LatencyChartProps) {
  // Latest drops, read by the plugin closure without recreating the chart.
  const dropsRef = useRef<number[]>([]);
  // Y bound currently on screen, so the axis shrinks with hysteresis instead of
  // flapping between two nice bounds as values jitter (#4734).
  const yMaxRef = useRef<number | undefined>(undefined);

  const chart = useMemo(() => buildLatencyChartData(points, intervalMs), [points, intervalMs]);

  const makeOptions = (container: HTMLDivElement): uPlot.Options => {
    const styles = getComputedStyle(container);
    const accent = cssVar(styles, "--accent-color");
    const axisText = cssVar(styles, "--text-secondary");
    // Canvas can't resolve CSS var() in a font string, so build a concrete one.
    const fontFamily = cssVar(styles, "--font-mono", "monospace");
    const grid = cssVar(styles, "--border-primary");
    const dropColor = cssVar(styles, "--color-error");

    const timeAxis = intervalMs != null;
    const legend = latencyLegend(timeAxis, valueLabel);
    const yMax = computeYMax(chart.peak, yMaxRef.current);
    yMaxRef.current = yMax;
    const axisBase = {
      stroke: axisText,
      grid: { stroke: grid, width: 1 },
      ticks: { stroke: grid, width: 1 },
      font: `${AXIS_FONT_PX}px ${fontFamily}`,
    };
    return {
      width: container.clientWidth || 300,
      height,
      // [top, right, bottom, left] gap between the canvas edge and the axes so
      // the first/last tick labels never sit under the container border.
      padding: [12, 18, 8, 12],
      cursor: { y: false, points: { size: 5 } },
      legend: { show: true },
      scales: { x: { time: false }, y: { range: [chart.yMin, yMax] } },
      axes: [
        {
          ...axisBase,
          size: 30,
          values: (_u, splits) => splits.map((v) => (timeAxis ? `${v}s` : `${v}`)),
        },
        {
          ...axisBase,
          // Wide enough for labels like "0.25ms" / "1,000ms".
          size: 58,
          // Nice ticks from 0 to the bound, so sub-ms axes read 0.1/0.2/… (#4734).
          splits: (_u, _axisIdx, _min, max) => computeLatencyTicks(max),
          values: (_u, splits) => formatLatencyTicks(splits),
        },
      ],
      series: [
        { label: legend.x.label, value: (_u, v) => legend.x.value(v) },
        {
          label: legend.y.label,
          stroke: accent,
          width: 1.5,
          spanGaps: false,
          points: { show: true, size: 4, stroke: accent, fill: accent },
          value: (_u, v) => formatLatencyMs(v),
        },
      ],
      plugins: [dropMarkersPlugin(() => dropsRef.current, dropColor), latestValuePlugin()],
    };
  };

  const containerRef = useUplot({
    data: chart.data,
    makeOptions,
    // Recreate on structural options (axis mode / height); useUplot adds the theme.
    recreateDeps: [intervalMs, height, valueLabel],
    canvasTestId: "latency-chart-canvas", // sampled by the theme grades (#4930)
    onUpdate: (plot) => {
      // Refresh drop positions before setData triggers the plugin's redraw.
      dropsRef.current = chart.drops;
      const yMax = computeYMax(chart.peak, yMaxRef.current);
      yMaxRef.current = yMax;
      plot.setScale("y", { min: chart.yMin, max: yMax });
    },
  });

  // The chart box holds the uPlot host and, once there is a drop, the legend
  // entry that explains the dashed marker (#8340). uPlot owns its host's DOM,
  // so the entry sits beside it rather than inside uPlot's own legend.
  return (
    <div className="latency-chart">
      <div ref={containerRef} className="latency-chart__plot" />
      {chart.drops.length > 0 && (
        <div className="latency-chart__drop-key" data-testid="latency-chart-drop-key">
          <span className="latency-chart__drop-swatch" aria-hidden="true" />
          {dropLabel}
        </div>
      )}
    </div>
  );
}
