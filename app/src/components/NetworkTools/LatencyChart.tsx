import { useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { cssVar, useUplot } from "@/components/charts/uplot";
import { ChartHeader } from "@/components/charts/ChartHeader";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import {
  buildLatencyChartData,
  computeLatencyTicks,
  computeYMax,
  formatLatencyTicks,
  latencyPointReadout,
  latencySpan,
  latencyStats,
} from "./latencyChartData";

interface LatencyChartProps {
  /** Array of latency values (ms). Null entries represent timeouts/drops. */
  points: (number | null)[];
  /** Sampling interval (ms). When set, the x axis is labelled in elapsed seconds. */
  intervalMs?: number;
  /** Chart height in pixels. */
  height?: number;
  /**
   * What the chart shows, on its header line over the plot (#10074); defaults
   * to {@link valueLabel}.
   */
  title?: ReactNode;
  /** What the line measures, named in the read-out (default `Latency`, #6895). */
  valueLabel?: string;
  /**
   * What a dashed drop marker means, named in the legend once the chart has a
   * drop (default `Lost reply`; the HTTP monitor says `Failed check`, #8340).
   */
  dropLabel?: string;
  /**
   * Per-sample failure flags, aligned with `points` (#8437). A failed sample
   * that still has a value (an HTTP check that answered 503) is marked with the
   * failure octagon instead of looking like a good one.
   */
  failed?: readonly boolean[];
  /** What the failure octagon means, named in the legend once there is one. */
  failedLabel?: string;
}

const CHART_HEIGHT = 120;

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

/** Radius (CSS px) of the failure octagon drawn on a failed sample. */
const FAILURE_MARK_RADIUS = 5;

/**
 * Trace an octagon centred on (cx, cy) with circumradius r, flat side up, like
 * the failure glyph (`MEANING_ICONS.failure`, the crossed octagon).
 */
function traceOctagon(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  ctx.beginPath();
  for (let k = 0; k < 8; k++) {
    const angle = Math.PI / 8 + (k * Math.PI) / 4;
    const px = cx + r * Math.cos(angle);
    const py = cy + r * Math.sin(angle);
    if (k === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

/**
 * uPlot plugin that draws the failure octagon with its cross on every sample
 * that has a value but failed (#8437), so a down monitor's chart does not look
 * healthy. The shape, not only the colour, sets it apart from a good point
 * (WCAG 1.4.1); the knockout fill hides the good point underneath.
 */
function failureMarkersPlugin(
  getFailures: () => { x: number; y: number }[],
  color: string,
  knockout: string
): uPlot.Plugin {
  return {
    hooks: {
      draw: (u) => {
        const failures = getFailures();
        if (failures.length === 0) return;
        const { ctx } = u;
        const ratio = uPlot.pxRatio ?? 1;
        const r = FAILURE_MARK_RADIUS * ratio;
        const arm = r * 0.4;
        ctx.save();
        ctx.lineWidth = 1.5 * ratio;
        ctx.strokeStyle = color;
        ctx.fillStyle = knockout;
        ctx.setLineDash([]);
        for (const { x, y } of failures) {
          const cx = Math.round(u.valToPos(x, "x", true));
          const cy = Math.round(u.valToPos(y, "y", true));
          traceOctagon(ctx, cx, cy, r);
          ctx.fill();
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(cx - arm, cy - arm);
          ctx.lineTo(cx + arm, cy + arm);
          ctx.moveTo(cx + arm, cy - arm);
          ctx.lineTo(cx - arm, cy + arm);
          ctx.stroke();
        }
        ctx.restore();
      },
    },
  };
}

/**
 * Real-time latency line chart backed by uPlot, with a zero-baselined ms y axis,
 * an elapsed-time x axis and drop markers for timeouts. It reads like
 * Monitoring ▸ View history (#10074): the shared header gives the latest, peak
 * and average, the span line says what the x axis covers, and a point's value
 * shows only while the pointer is on it. Everything is in the UI font.
 */
export function LatencyChart({
  points,
  intervalMs,
  height = CHART_HEIGHT,
  title,
  valueLabel = "Latency",
  dropLabel = "Lost reply",
  failed,
  failedLabel = "Failed",
}: LatencyChartProps) {
  // Latest drops and failures, read by the plugin closures without recreating
  // the chart: they change with every sample, so they stay out of recreateDeps.
  const dropsRef = useRef<number[]>([]);
  const failuresRef = useRef<{ x: number; y: number }[]>([]);
  // Y bound currently on screen, so the axis shrinks with hysteresis instead of
  // flapping between two nice bounds as values jitter (#4734).
  const yMaxRef = useRef<number | undefined>(undefined);
  // The sample under the pointer; null at rest, so nothing is read out then.
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const chart = useMemo(
    () => buildLatencyChartData(points, intervalMs, failed),
    [points, intervalMs, failed]
  );

  const makeOptions = (container: HTMLDivElement): uPlot.Options => {
    const styles = getComputedStyle(container);
    const accent = cssVar(styles, "--accent-color");
    const axisText = cssVar(styles, "--text-secondary");
    // Canvas can't resolve CSS var() in a font string, so build a concrete one:
    // the UI font at View history's axis size (#10074).
    const fontFamily = cssVar(styles, "--font-family", "sans-serif");
    const fontSize = cssVar(styles, "--font-size-xs", "11px");
    const grid = cssVar(styles, "--border-primary");
    const dropColor = cssVar(styles, "--color-error");
    // The chart box's own background, so a failure mark covers its good point.
    const chartBg = cssVar(styles, "--bg-tertiary");

    const timeAxis = intervalMs != null;
    const yMax = computeYMax(chart.peak, yMaxRef.current);
    yMaxRef.current = yMax;
    const axisBase = {
      stroke: axisText,
      grid: { stroke: grid, width: 1 },
      ticks: { stroke: grid, width: 1 },
      font: `${fontSize} ${fontFamily}`,
    };
    return {
      width: container.clientWidth || 300,
      height,
      // [top, right, bottom, left] gap between the canvas edge and the axes so
      // the first/last tick labels never sit under the container border.
      padding: [12, 18, 8, 12],
      cursor: { y: false, points: { size: 5 } },
      // No always-on cursor legend (#10074): the read-out under the plot says
      // a point's value only while it is pointed at.
      legend: { show: false },
      hooks: { setCursor: [(u) => setHoverIdx(u.cursor.idx ?? null)] },
      scales: { x: { time: false }, y: { range: [chart.yMin, yMax] } },
      axes: [
        {
          ...axisBase,
          size: 30,
          values: (_u, splits) => splits.map((v) => (timeAxis ? `${v} s` : `${v}`)),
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
        {},
        {
          label: valueLabel,
          stroke: accent,
          width: 1.5,
          spanGaps: false,
          points: { show: true, size: 4, stroke: accent, fill: accent },
        },
      ],
      plugins: [
        dropMarkersPlugin(() => dropsRef.current, dropColor),
        failureMarkersPlugin(() => failuresRef.current, dropColor, chartBg),
      ],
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
      failuresRef.current = chart.failures;
      const yMax = computeYMax(chart.peak, yMaxRef.current);
      yMaxRef.current = yMax;
      plot.setScale("y", { min: chart.yMin, max: yMax });
    },
  });

  // The shared header over the box; the box holds the uPlot host and, once
  // there is a drop or a failed sample, the keys that explain the dashed marker
  // (#8340) and the failure octagon (#8437); the footer says the span and,
  // only while pointing, one point's value (#10074).
  const hasDrops = chart.drops.length > 0;
  const failedCount = chart.failures.length;
  const readout = latencyPointReadout(points, hoverIdx, {
    intervalMs,
    valueLabel,
    failed,
    failedLabel,
  });
  return (
    <div className="latency-chart-frame">
      <ChartHeader
        label={title ?? valueLabel}
        stats={latencyStats(points)}
        labelTestId="latency-chart-title"
        statsTestId="latency-chart-stats"
      />
      <div className="latency-chart">
        <div ref={containerRef} className="latency-chart__plot" />
        {(hasDrops || failedCount > 0) && (
          <div className="latency-chart__keys">
            {failedCount > 0 && (
              <div
                className="latency-chart__key latency-chart__failed-key"
                data-testid="latency-chart-failed-key"
                data-count={failedCount}
              >
                <MEANING_ICONS.failure
                  size={ICON_SIZE.sm}
                  aria-hidden="true"
                  className={`latency-chart__failed-swatch ${MEANING_TONE_CLASS.failure}`}
                />
                {failedLabel}
              </div>
            )}
            {hasDrops && (
              <div
                className="latency-chart__key latency-chart__drop-key"
                data-testid="latency-chart-drop-key"
              >
                <span className="latency-chart__drop-swatch" aria-hidden="true" />
                {dropLabel}
              </div>
            )}
          </div>
        )}
      </div>
      <div className="latency-chart__footer">
        <span data-testid="latency-chart-span">{latencySpan(points.length, intervalMs)}</span>
        <span className="chart-readout" data-testid="latency-chart-readout">
          {readout}
        </span>
      </div>
    </div>
  );
}
