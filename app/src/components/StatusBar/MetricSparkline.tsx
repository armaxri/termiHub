import { useMemo } from "react";
import type uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { cssVar, useUplot } from "@/components/charts/uplot";
import { buildSparklineData, isLoneSample } from "./metricSparklineData";

interface MetricSparklineProps {
  /** Series values (oldest first). `null` entries render as gaps. */
  values: (number | null)[];
  /** Y-axis lower bound (defaults to 0, e.g. a percentage floor). */
  min?: number;
  /** Y-axis upper bound (defaults to 100, e.g. a percentage ceiling). */
  max?: number;
  /** Sparkline height in pixels. */
  height?: number;
  /** Sparkline width in pixels. */
  width?: number;
  /** Accessible label for the chart (it carries no axis text of its own). */
  ariaLabel: string;
  /**
   * The numbers are frozen (stale, reconnecting, paused, offline; #8441): the
   * line takes the neutral tone the frozen usage bars use (`--text-secondary`,
   * like `.ui-progress--neutral`), so a frozen rate never reads as live.
   */
  frozen?: boolean;
}

/** Diameter (px) of the dot that marks a lone sample (#8343). */
const LONE_POINT_SIZE = 6;

/** Default sparkline dimensions — compact enough for a status-bar dropdown. */
const SPARK_HEIGHT = 32;
const SPARK_WIDTH = 176;

/**
 * Compact, axis-less uPlot sparkline for a single metric series.
 *
 * A trimmed sibling of {@link import("../NetworkTools/LatencyChart").LatencyChart}:
 * no axes, legend, cursor, or hover read-out — just the line against a fixed
 * `[min, max]` range so a status-bar dropdown or the monitoring panel can show a
 * metric's history at a glance. A lone sample draws as a dot, since a line needs
 * two points (#8343). Both share the uPlot lifecycle glue via
 * {@link useUplot}. Colours resolve from design tokens (no hard-coded hex).
 * uPlot renders a single static frame per data update with no transition, so
 * there is no motion to gate for `prefers-reduced-motion`.
 */
export function MetricSparkline({
  values,
  min = 0,
  max = 100,
  height = SPARK_HEIGHT,
  width = SPARK_WIDTH,
  ariaLabel,
  frozen = false,
}: MetricSparklineProps) {
  const chart = useMemo(() => buildSparklineData(values), [values]);

  const makeOptions = (container: HTMLDivElement): uPlot.Options => {
    const styles = getComputedStyle(container);
    // Frozen numbers drop the live accent, the same neutral the bars take (#8441).
    const stroke = cssVar(styles, frozen ? "--text-secondary" : "--accent-color");
    return {
      width: container.clientWidth || width,
      height,
      padding: [2, 2, 2, 2],
      cursor: { show: false },
      legend: { show: false },
      scales: { x: { time: false }, y: { range: [min, max] } },
      axes: [{ show: false }, { show: false }],
      series: [
        {},
        {
          stroke,
          width: 1.5,
          spanGaps: false,
          // One reading has no line to draw (#8343): mark it as a dot instead of
          // blank. Decided per draw from the data, so a data update that adds
          // the second sample never rebuilds the chart.
          points: {
            show: (self, seriesIdx) => isLoneSample(self.data[seriesIdx]),
            size: LONE_POINT_SIZE,
            stroke,
            fill: stroke,
          },
        },
      ],
    };
  };

  const containerRef = useUplot({
    data: chart.data,
    makeOptions,
    // Recreate on structural options (range / height / tone); useUplot adds the theme.
    recreateDeps: [min, max, height, width, frozen],
  });

  return (
    <div
      ref={containerRef}
      className={`metric-sparkline${frozen ? " metric-sparkline--frozen" : ""}`}
      data-frozen={frozen ? "true" : undefined}
      role="img"
      aria-label={ariaLabel}
      style={{ height }}
    />
  );
}
